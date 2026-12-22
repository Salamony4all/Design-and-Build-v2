import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  buildProgressiveStageList,
  detectOutOfBoundsParts,
  formatExistingPartsTable,
  normalizeProgressiveBuildPlan,
} from './booth-progressive';
import { POST as postStage } from '../../app/api/models/booth/stage/route';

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
});
