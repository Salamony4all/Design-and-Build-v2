import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  buildProgressiveStageList,
  detectFloatingParts,
  detectOutOfBoundsParts,
  formatClashReport,
  formatExistingPartsTable,
  normalizeProgressiveBuildPlan,
  sanitizeScultaPipeCode,
} from './booth-progressive';
import { callBoothAi, extractJsonObject } from './booth-ai-provider';
import { POST as postStage } from '../../app/api/models/booth/stage/route';
import { usePlacementPickStore } from '../viewer-interaction/placement-pick-store';

async function readNdjsonEvents(res: Response): Promise<Array<Record<string, unknown>>> {
  const txt = await res.text();
  return txt
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

async function isLiveScultaWorkerReachable(): Promise<boolean> {
  try {
    const res = await fetch('http://127.0.0.1:8788/health', { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

describe('booth-progressive stage planner & guardrails', () => {
  it('emits an explicit No Walls skip step for open islands with zero perimeter walls', () => {
    const plan = normalizeProgressiveBuildPlan({
      title: 'Open Island Expo Stand',
      overallMm: { W: 8000, D: 6000, H: 5200 },
      floor: { mode: 'flat-carpet', heightMm: 22, description: 'Beige carpet floor' },
      walls: [],
      overhead: {
        mode: 'hanging-rings',
        title: 'Suspended Brand Rings',
        description: 'Three concentric hanging circular rings at Z=3400..5200 mm',
      },
      wallDetails: [],
      items: [
        { id: 'itm_1', title: 'Curved Counters', description: 'Two front reception counters' },
      ],
      lightingAndSignage: 'Glowing brand titles on hanging drums',
    });

    const steps = buildProgressiveStageList(plan);
    expect(steps.map((s) => s.shortLabel)).toEqual([
      'Slab (Floor Carpet)',
      'No Walls',
      'Overhead',
      'Items & Joinery',
      'Lighting & Signs',
    ]);
    const noWallsStep = steps.find((s) => s.id === 'no-walls');
    expect(noWallsStep?.skipBuild).toBe(true);
    const slabStep = steps.find((s) => s.id === 'slab');
    expect(slabStep?.skipBuild).toBeUndefined();
    expect(plan.floor.heightMm).toBe(22);
  });

  it('emits Wall 1..3 + Overhead + Wall Detailing + Items + Lighting for enclosed pavilions', () => {
    const plan = normalizeProgressiveBuildPlan({
      title: 'Sculpted Pavilion',
      overallMm: { W: 6400, D: 5000, H: 3400 },
      floor: { mode: 'raised-organic-plinth', heightMm: 120, description: 'Rounded plaster plinth with cove LED' },
      walls: [
        { id: 'w1', title: 'Left Sculpted Pier', locationHint: '-X left edge', description: 'Organic curved pier' },
        { id: 'w2', title: 'Back Feature Wall', locationHint: '+Y back edge', description: 'Curved plaster backdrop' },
        { id: 'w3', title: 'Right Arched Portal', locationHint: '+X right edge', description: 'Lit arch frame' },
      ],
      overhead: {
        mode: 'solid-organic-roof',
        title: 'Organic Canopy with Oculus',
        description: 'Freeform roof slab with 1500 mm circular skylight opening',
      },
      wallDetails: [
        { id: 'd1', title: 'Timber Slat Screen', description: 'Vertical warm timber slats' },
        { id: 'd2', title: 'Backlit Emblem', description: 'Circular lit relief on back wall' },
      ],
      items: [
        { id: 'i1', title: 'Sculpted Counter', description: 'Organic plaster desk' },
      ],
      lightingAndSignage: '3D illuminated fascia brand letters on front upper rim',
    });

    const steps = buildProgressiveStageList(plan);
    expect(steps.map((s) => s.shortLabel)).toEqual([
      'Slab (Organic Plinth)',
      'Wall 1',
      'Wall 2',
      'Wall 3',
      'Overhead',
      'Wall Detailing',
      'Items & Joinery',
      'Lighting & Signs',
    ]);
    expect(steps.every((s) => !s.skipBuild)).toBe(true);
  });

  it('flags newly added stray out-of-bounds parts while ignoring existing parts', () => {
    const parts = [
      { name: 'floor_slab', bboxMm: { min: [-3000, -2500, 0] as [number, number, number], max: [3000, 2500, 120] as [number, number, number] } },
      { name: 'stray_letters', bboxMm: { min: [-4900, -4800, 0] as [number, number, number], max: [-4200, -4600, 250] as [number, number, number] } },
      { name: 'wall_back', bboxMm: { min: [-2800, 2100, 120] as [number, number, number], max: [2800, 2400, 3200] as [number, number, number] } },
    ];
    const table = formatExistingPartsTable(parts);
    expect(table).toContain('floor_slab: X[-3000..3000] Y[-2500..2500] Z[0..120] mm');

    const issues = detectOutOfBoundsParts(
      parts,
      { W: 6000, D: 5000, H: 3400 },
      new Set(['floor_slab']),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('stray_letters');
  });
});

describe('POST /api/models/booth/stage live NDJSON streaming & OOB auto-repair', () => {
  const originalFetch = globalThis.fetch;
  const prevWorkerUrl = process.env.SCULTA_WORKER_URL;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (prevWorkerUrl === undefined) delete process.env.SCULTA_WORKER_URL;
    else process.env.SCULTA_WORKER_URL = prevWorkerUrl;
    vi.restoreAllMocks();
  });

  it('streams plan -> slab -> wall_1 with live Sculta v0.4.6 compile and stray-part auto-repair', async () => {
    const liveOk = await isLiveScultaWorkerReachable();
    if (!liveOk) {
      console.warn('Skipping live Sculta worker streaming test because 127.0.0.1:8788 is offline');
      return;
    }

    process.env.SCULTA_WORKER_URL = 'http://127.0.0.1:8788';
    const providerHeader = Buffer.from(
      JSON.stringify({
        providerId: 'test-gemini',
        providerType: 'gemini',
        apiKey: 'AIzaTestStreamingMockKey12345',
        modelId: 'gemini-2.5-flash',
      }),
      'utf8',
    ).toString('base64');

    const aiResponses = [
      // 1. Plan JSON
      JSON.stringify({
        title: 'Test Progressive Pavilion',
        overallMm: { W: 5000, D: 4000, H: 3200 },
        floor: { mode: 'raised-rect-plinth', heightMm: 100, description: 'Bevelled raised deck' },
        walls: [
          {
            id: 'wall_1',
            title: 'Back Clay Wall',
            locationHint: '+Y back edge',
            description: 'Curved matte plaster wall',
          },
        ],
        overhead: { mode: 'none', title: 'Open Top', description: '' },
        wallDetails: [],
        items: [],
        lightingAndSignage: null,
      }),
      // 2. Stage 1 (Slab) Sculta-Pipe script
      [
        '# @assembly type=booth | division=06-Architectural-Joinery | title=Test Progressive Pavilion',
        'units("mm")',
        'W = 5000',
        'D = 4000',
        'H = 3200',
        '# @part floor_slab | role=plinth | grain=N | edge=ALL | material=PLASTER_BEIGE',
        'floor_slab = box(W, D, 100) | bevel("top_rim", 20, segs=2) | align(z, min, 0) | mat("PLASTER_BEIGE", color=(0.86, 0.80, 0.72), roughness=0.7)',
      ].join('\n'),
      // 3. Stage 2 (Wall 1) Attempt 1 — INTENTIONALLY places wall far out of bounds at Y = -6000 mm!
      [
        '# @part w1_back | role=carcass | grain=N | edge=ALL | material=PLASTER_BEIGE',
        'w1_back = box(4400, 260, 3000) | bevel("vertical", 40, segs=2) | move(0, -6000, 0) | align(z, min, 100) | mat("PLASTER_BEIGE", color=(0.85, 0.79, 0.71), roughness=0.75)',
      ].join('\n'),
      // 4. Stage 2 (Wall 1) Repair Attempt 2 — re-anchors wall cleanly inside envelope at Y = +1750 mm!
      [
        '# @part w1_back | role=carcass | grain=N | edge=ALL | material=PLASTER_BEIGE',
        'w1_back = box(4400, 260, 3000) | bevel("vertical", 40, segs=2) | move(0, 1750, 0) | align(z, min, 100) | mat("PLASTER_BEIGE", color=(0.85, 0.79, 0.71), roughness=0.75)',
      ].join('\n'),
    ];
    let aiCallIdx = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('generativelanguage.googleapis.com')) {
        const text = aiResponses[aiCallIdx++] ?? '';
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    // Step A: Plan stage
    const planReq = new NextRequest('http://localhost:3003/api/models/booth/stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-db-provider': providerHeader },
      body: JSON.stringify({
        stageKind: 'plan',
        prompt: '5x4m plaster pavilion with raised plinth and curved back wall',
      }),
    });
    const planRes = await postStage(planReq);
    expect(planRes.status).toBe(200);
    const planEvents = await readNdjsonEvents(planRes);
    expect(planEvents.some((e) => e.type === 'status')).toBe(true);
    const planEv = planEvents.find((e) => e.type === 'plan') as
      | { plan: Record<string, unknown>; stages: Array<{ id: string; shortLabel: string; title: string; instruction: string }> }
      | undefined;
    expect(planEv).toBeDefined();
    expect(planEv!.stages.map((s) => s.shortLabel)).toEqual(['Slab (Raised Deck)', 'Wall 1']);

    // Step B: Stage 1 (Slab)
    const slabStage = planEv!.stages[0]!;
    const slabReq = new NextRequest('http://localhost:3003/api/models/booth/stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-db-provider': providerHeader },
      body: JSON.stringify({
        stageKind: 'build-stage',
        stageId: slabStage.id,
        stageShortLabel: slabStage.shortLabel,
        stageTitle: slabStage.title,
        stageInstruction: slabStage.instruction,
        plan: planEv!.plan,
        isFirstBuildStage: true,
        isFinalStage: false,
      }),
    });
    const slabEvents = await readNdjsonEvents(await postStage(slabReq));
    const slabCompiledEv = slabEvents.find((e) => e.type === 'compiled') as
      | {
          script: string;
          compiled: {
            glbBase64: string;
            previewPngBase64?: string;
            manifest: {
              parts: Array<{ name: string; bboxMinMm: [number, number, number]; bboxMaxMm: [number, number, number] }>;
              clashCount: number;
            };
          };
        }
      | undefined;
    expect(slabCompiledEv).toBeDefined();
    expect(slabCompiledEv!.compiled.glbBase64.length).toBeGreaterThan(200);
    expect(slabCompiledEv!.compiled.previewPngBase64?.length).toBeGreaterThan(200);
    expect(slabCompiledEv!.compiled.manifest.parts.map((p) => p.name)).toContain('floor_slab');
    expect(slabCompiledEv!.compiled.manifest.clashCount).toBe(0);

    // Step C: Stage 2 (Wall 1 — triggers real OOB auto-repair + final STEP/SVG export!)
    const wallStage = planEv!.stages[1]!;
    const wallReq = new NextRequest('http://localhost:3003/api/models/booth/stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-db-provider': providerHeader },
      body: JSON.stringify({
        stageKind: 'build-stage',
        stageId: wallStage.id,
        stageShortLabel: wallStage.shortLabel,
        stageTitle: wallStage.title,
        stageInstruction: wallStage.instruction,
        plan: planEv!.plan,
        currentScript: slabCompiledEv!.script,
        currentPreviewPngBase64: slabCompiledEv!.compiled.previewPngBase64,
        existingParts: slabCompiledEv!.compiled.manifest.parts.map((p) => ({
          name: p.name,
          bboxMinMm: p.bboxMinMm,
          bboxMaxMm: p.bboxMaxMm,
        })),
        prevClashCount: 0,
        isFirstBuildStage: false,
        isFinalStage: true,
      }),
    });
    const wallEvents = await readNdjsonEvents(await postStage(wallReq));
    // Verify real-time streaming emitted the re-anchoring status!
    expect(
      wallEvents.some(
        (e) => e.type === 'status' && typeof e.message === 'string' && /re-anchoring stray part/i.test(e.message),
      ),
    ).toBe(true);

    const wallCompiledEv = wallEvents.find((e) => e.type === 'compiled') as
      | {
          repairsUsed: number;
          warnings: string[];
          compiled: {
            glbBase64: string;
            stepBase64?: string;
            svg?: string;
            manifest: {
              parts: Array<{ name: string; bboxMinMm: [number, number, number]; bboxMaxMm: [number, number, number] }>;
              clashCount: number;
            };
          };
        }
      | undefined;
    expect(wallCompiledEv).toBeDefined();
    expect(wallCompiledEv!.repairsUsed).toBe(1);
    expect(wallCompiledEv!.warnings).toEqual([]);
    expect(wallCompiledEv!.compiled.manifest.parts.length).toBe(2);
    expect(wallCompiledEv!.compiled.manifest.clashCount).toBe(0);
    expect(wallCompiledEv!.compiled.stepBase64?.length).toBeGreaterThan(200);
    expect(wallCompiledEv!.compiled.svg).toContain('<svg');
    // Confirm wall was actually re-anchored at Y ≈ +1750 inside envelope!
    const wallPart = wallCompiledEv!.compiled.manifest.parts.find((p) => p.name === 'w1_back');
    expect(wallPart?.bboxMinMm[1]).toBeGreaterThan(1500);
    expect(wallPart?.bboxMaxMm[1]).toBeLessThan(2000);
  });

  it('sanitizes organic Pythonisms (math.cos/sin/pi, // comments, import math) and compiles live in Sculta v0.4.6', async () => {
    const rawLlmOrganic = [
      'import math',
      '// Organic Mind Spirit style plinth + sweeping curve rib',
      'units("mm")',
      '_pts = [(2200*math.cos(2*math.pi*i/24), 1600*math.sin(2*math.pi*i/24)) for i in range(24)] // ellipse',
      'floor_slab = extrude2d(_pts, 0, 110) | bevel("top_rim", 20, segs=2) | group("booth//main") | mat("PLASTER", color=(0.88,0.85,0.80))',
      'lgt_sign = text3d("BOOTH // 1015!", height=180, depth=24) | align(z, min, 2600) | mat("LED", color=(0.2,0.5,1.0), emissive=(0.1,0.4,1.0))',
    ].join('\n');

    const cleaned = sanitizeScultaPipeCode(rawLlmOrganic);
    expect(cleaned).not.toContain('import math');
    expect(cleaned).not.toContain('math.cos');
    expect(cleaned).not.toContain('math.sin');
    expect(cleaned).not.toContain('math.pi');
    expect(cleaned).toContain('# Organic Mind Spirit');
    expect(cleaned).toContain('# ellipse');
    // Regular string literal containing // remains untouched, while text3d strips unsupported glyphs!
    expect(cleaned).toContain('group("booth//main")');
    expect(cleaned).toContain('text3d("BOOTH 1015"');

    const liveOk = await isLiveScultaWorkerReachable();
    if (!liveOk) return;

    const resp = await originalFetch('http://127.0.0.1:8788/v1/compile-assembly', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: cleaned, unit: 'mm', includePng: false, includeStep: false }),
    });
    const compiled = (await resp.json()) as { ok: boolean; parts?: Array<{ name: string }>; error?: string };
    expect(compiled.ok, compiled.error).toBe(true);
    expect(compiled.parts?.map((p) => p.name)).toContain('floor_slab');
  });

  it('honors user-selected model (e.g. helium) first, retries transient 503, and never calls dead gemini-2.0-flash', async () => {
    const calledUrls: string[] = [];
    let attempt = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calledUrls.push(url);
      attempt++;
      if (attempt === 1) {
        return new Response(JSON.stringify({ error: { code: 503, message: 'High demand' } }), { status: 503 });
      }
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: 'floor_slab = box(4000, 3000, 100)' }] } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const res = await callBoothAi(
      {
        providerType: 'gemini',
        apiKey: 'AIzaTestHeliumKey12345',
        modelId: 'gemini-3.5-helium',
        modelCandidates: ['gemini-2.0-flash', 'gemini-2.5-flash'],
      },
      'sys',
      'user',
      [],
      { requireScultaCode: true },
    );

    expect(res.modelUsed).toBe('gemini-3.5-helium');
    expect(res.text).toContain('box(4000, 3000, 100)');
    expect(calledUrls.length).toBe(2);
    expect(calledUrls[0]).toContain('gemini-3.5-helium');
    expect(calledUrls[1]).toContain('gemini-3.5-helium');
    expect(calledUrls.some((u) => u.includes('gemini-2.0-flash'))).toBe(false);
  });

  it('resets booth draft & clears 3D placement pin cleanly on resetBoothSession', () => {
    const store = usePlacementPickStore.getState();
    store.confirmBoothPoint({ xM: 10, yM: 0, zM: 12, label: 'Pinned point (10.00 m, 12.00 m)' });
    store.setBoothDraft({
      prompt: 'old prompt',
      refImg: { dataUrl: 'data:image/jpeg;base64,abc', title: 'old.jpg' },
      lastBuilt: { boothGroupId: 'b1', spec: null, modelUsed: 'gemini-2.5-flash', summary: 'old' },
    });
    const beforeReset = usePlacementPickStore.getState().boothResetVersion;

    usePlacementPickStore.getState().resetBoothSession();
    const after = usePlacementPickStore.getState();
    expect(after.pickedBoothPoint).toBeNull();
    expect(after.boothDraft).toEqual({ prompt: '', refImg: null, lastBuilt: null });
    expect(after.boothResetVersion).toBe(beforeReset + 1);
  });

  it('extracts JSON objects even with // comments, trailing commas, and fences while preserving URLs inside strings', () => {
    const messy = [
      '```json',
      '{',
      '  // Plan comment',
      '  "title": "Pavilion // Main",',
      '  "overallMm": { "W": 6000, "D": 5000, "H": 3400, },',
      '  "walls": [],',
      '}',
      '```',
    ].join('\n');
    const obj = extractJsonObject(messy);
    expect(obj).not.toBeNull();
    expect(obj?.title).toBe('Pavilion // Main');
    expect((obj?.overallMm as { W: number }).W).toBe(6000);
  });

  it('auto-synthesizes load-bearing walls when a solid organic roof has walls=[] so roofs never float', () => {
    const plan = normalizeProgressiveBuildPlan({
      title: 'Organic Shell Pavilion',
      overallMm: { W: 5500, D: 4500, H: 3500 },
      floor: { mode: 'raised-organic-plinth', heightMm: 110, description: 'Organic plinth' },
      walls: [],
      overhead: { mode: 'solid-organic-roof', title: 'Organic Roof with Oculus', description: 'Curved roof slab' },
      wallDetails: [],
      items: [],
    });
    expect(plan.walls.length).toBeGreaterThanOrEqual(2);
    const steps = buildProgressiveStageList(plan);
    expect(steps.some((s) => s.id === 'no-walls')).toBe(false);
    expect(steps.map((s) => s.shortLabel)).toContain('Wall 1');
    expect(steps.map((s) => s.shortLabel)).toContain('Wall 2');
  });

  it('detects floating unsupported roofs via contact graph and clears once bridged by a floor-to-roof wall', () => {
    const floatingScene = [
      { name: 'floor_slab', bboxMinMm: [-2500, -2000, 0] as [number, number, number], bboxMaxMm: [2500, 2000, 110] as [number, number, number] },
      { name: 'ovh_roof', bboxMinMm: [-2500, -2000, 3000] as [number, number, number], bboxMaxMm: [2500, 2000, 3300] as [number, number, number] },
    ];
    const floating = detectFloatingParts(floatingScene, [], 110, false);
    expect(floating).toHaveLength(1);
    expect(floating[0]).toContain('ovh_roof');

    const supportedScene = [
      ...floatingScene,
      { name: 'w1_shell', bboxMinMm: [-2400, 1700, 110] as [number, number, number], bboxMaxMm: [2400, 2000, 3000] as [number, number, number] },
    ];
    expect(detectFloatingParts(supportedScene, [], 110, false)).toEqual([]);

    const clashes = formatClashReport(
      [{ code: 'PART_INTERSECTION', part: 'itm_tree', message: 'overlaps floor_slab' }],
      [{ a: 'itm_tree', b: 'floor_slab', kind: 'Intersecting' }],
    );
    expect(clashes.length).toBe(2);
    expect(clashes.join('\n')).toContain('floor_slab <-> itm_tree');
  });

  it('falls back from busy helium to strongest discovered/pro model BEFORE flash and streams status notes', async () => {
    const calledModels: string[] = [];
    const statusMessages: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const m = url.match(/models\/([^:]+):generateContent/);
      const modelName = m ? decodeURIComponent(m[1]!) : 'unknown';
      calledModels.push(modelName);
      if (modelName === 'gemini-4-helium') {
        return new Response(JSON.stringify({ error: { code: 503, message: 'High demand' } }), { status: 503 });
      }
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: 'floor_slab = box(4000, 3000, 100)' }] } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const res = await callBoothAi(
      {
        providerType: 'gemini',
        apiKey: 'AIzaTestFallbackOrder123',
        modelId: 'gemini-4-helium',
        modelCandidates: ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-4-hydrogen', 'gemini-2.5-pro'],
      },
      'sys',
      'user',
      [],
      { requireScultaCode: true, onStatus: (msg) => statusMessages.push(msg) },
    );

    // Retried helium once (2 calls), then picked gemini-4-hydrogen (NOT gemini-2.5-flash!)
    expect(calledModels).toEqual(['gemini-4-helium', 'gemini-4-helium', 'gemini-4-hydrogen']);
    expect(res.modelUsed).toBe('gemini-4-hydrogen');
    expect(statusMessages.some((s) => /trying gemini-4-hydrogen/i.test(s))).toBe(true);
  });

  it('streams design-check -> develop loop with flattened ribbed canopy list-concat compiled live in Sculta v0.4.6', async () => {
    if (!(await isLiveScultaWorkerReachable())) return;
    process.env.SCULTA_WORKER_URL = 'http://127.0.0.1:8788';

    let submittedCode = '';
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('127.0.0.1:8788')) {
        submittedCode = JSON.parse(String(init?.body)).code;
        return realFetch(input, init);
      }

      const body = JSON.parse(String(init?.body ?? '{}')) as { contents?: Array<{ parts?: Array<{ text?: string }> }> };
      const text = body.contents?.[0]?.parts?.map((p) => p.text ?? '').join('\n') ?? '';

      if (text.includes('DESIGN CHECK ROUND')) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        score: 62,
                        passed: false,
                        verdict: 'Floor slab exists, but sweeping curved wave canopy ribs are missing.',
                        matchedFeatures: ['floor_slab'],
                        missingFeatures: ['Sweeping curved timber wave canopy ribs'],
                        geometryFixes: ['Seat rib arches flush on floor_slab at Z=120 mm'],
                        nextDevelopmentBrief: 'Add curved ribbed wave canopy fins spanning Z=120..3600 mm.',
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      // Developing Loop returns a script using Python-style `_outer + _inner[::-1]` list concat!
      const devScript = [
        'units("mm")',
        'W = 6000',
        'D = 5000',
        'H = 3800',
        'floor_slab = box(W, D, 120) | align(z, min, 0) | color(0.84, 0.80, 0.72)',
        '_outer = [(-2000 + 4000*i/10, 3000 + 500*sin(pi*i/10)) for i in range(11)]',
        '_inner = [(-2000 + 4000*i/10, 2800 + 500*sin(pi*i/10)) for i in range(11)]',
        'ovh_rib_1 = extrude2d(_outer + _inner[::-1], -40, 40) | rot(90, 0, 0) | color(0.76, 0.62, 0.46)',
        'w1_post_l = box(220, 220, 2880) | move(-1950, 0, 0) | align(z, min, 120) | color(0.76, 0.62, 0.46)',
        'w1_post_r = box(220, 220, 2880) | move(1950, 0, 0) | align(z, min, 120) | color(0.76, 0.62, 0.46)',
      ].join('\n');
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: devScript }] } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const providerHeader = Buffer.from(
      JSON.stringify({ providerType: 'gemini', apiKey: 'AIzaTestDevLoop123', modelId: 'gemini-4-hydrogen' }),
    ).toString('base64');

    const plan = normalizeProgressiveBuildPlan({
      title: 'Organic Ribbed Wave Canopy',
      overallMm: { W: 6000, D: 5000, H: 3800 },
      floor: { mode: 'raised-rect-plinth', heightMm: 120, description: 'Raised plinth' },
      walls: [{ id: 'w1', title: 'Support Piers', locationHint: 'left & right', description: 'Posts' }],
      overhead: { mode: 'ribbed-canopy', title: 'Wave Ribs', description: 'Curved timber fins' },
      wallDetails: [],
      items: [],
    });

    // 1. Run Design Check #1
    const checkReq = new NextRequest('http://localhost/api/models/booth/stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-db-provider': providerHeader },
      body: JSON.stringify({
        stageKind: 'design-check',
        round: 1,
        referenceImageDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ioAAAAASUVORK5CYII=',
        currentPreviewPngBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ioAAAAASUVORK5CYII=',
        plan,
        existingParts: [{ name: 'floor_slab', bboxMinMm: [-3000, -2500, 0], bboxMaxMm: [3000, 2500, 120] }],
        prevClashCount: 0,
      }),
    });
    const checkEvents = await readNdjsonEvents(await postStage(checkReq));
    const checkEv = checkEvents.find((e) => e.type === 'design-check') as { check?: { score: number; passed: boolean; missingFeatures: string[] } } | undefined;
    expect(checkEv?.check?.score).toBe(62);
    expect(checkEv?.check?.passed).toBe(false);
    expect(checkEv?.check?.missingFeatures).toContain('Sweeping curved timber wave canopy ribs');

    // 2. Run Developing Loop #1 driven by Design Check #1
    const devReq = new NextRequest('http://localhost/api/models/booth/stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-db-provider': providerHeader },
      body: JSON.stringify({
        stageKind: 'develop',
        round: 1,
        plan,
        designCheck: {
          score: 62,
          passed: false,
          verdict: 'Missing wave canopy ribs.',
          matchedFeatures: ['floor_slab'],
          missingFeatures: ['Sweeping curved timber wave canopy ribs'],
          geometryFixes: ['Seat rib arches flush on floor_slab'],
          nextDevelopmentBrief: 'Add curved ribbed wave canopy fins.',
        },
        currentScript: 'units("mm")\nfloor_slab = box(6000, 5000, 120) | align(z, min, 0)',
        existingParts: [{ name: 'floor_slab', bboxMinMm: [-3000, -2500, 0], bboxMaxMm: [3000, 2500, 120] }],
        prevClashCount: 0,
      }),
    });
    const devEvents = await readNdjsonEvents(await postStage(devReq));
    const compiledEv = devEvents.find((e) => e.type === 'compiled') as {
      script?: string;
      compiled?: { manifest?: { parts?: Array<{ name: string }> } };
    } | undefined;
    expect(compiledEv?.compiled?.manifest?.parts?.length).toBe(4);
    expect(compiledEv?.compiled?.manifest?.parts?.some((p) => p.name.startsWith('ovh_rib'))).toBe(true);
    expect(compiledEv?.script).toContain('_outer + _inner[::-1]');
    expect(submittedCode).toContain('ovh_rib_1 = extrude2d(');
    expect(submittedCode).not.toContain('_outer + _inner');
  });
});
