import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import {
  buildCadcraftLayoutCommands,
  buildShopDrawingDocument,
  writeShopDrawingsDxf,
} from 'design-build-export-services';
import { POST as shopDrawingsPost } from '../../app/api/export/shop-drawings/route';
import { renderShopDrawingsVectorPdfBlob } from './shop-drawing-pdf';

const SAMPLE_NODES: Record<string, unknown> = {
  slab_1: {
    id: 'slab_1',
    type: 'slab',
    polygon: [
      [0, 0],
      [8, 0],
      [8, -6],
      [0, -6],
    ],
    elevation: 0,
    thickness: 0.2,
  },
  w_south: { id: 'w_south', type: 'wall', start: [0, 0], end: [8, 0], thickness: 0.2, height: 3.0 },
  w_east: { id: 'w_east', type: 'wall', start: [8, 0], end: [8, -6], thickness: 0.2, height: 3.0 },
  w_north: { id: 'w_north', type: 'wall', start: [8, -6], end: [0, -6], thickness: 0.2, height: 3.0 },
  w_west: { id: 'w_west', type: 'wall', start: [0, -6], end: [0, 0], thickness: 0.2, height: 3.0 },
  w_glass: {
    id: 'w_glass',
    type: 'wall',
    start: [4, 0],
    end: [4, -4],
    thickness: 0.08,
    height: 3.0,
    material: { preset: 'glass' },
  },
  door_1: {
    id: 'door_1',
    type: 'door',
    parentId: 'w_south',
    t: 0.25,
    width: 1.0,
    height: 2.1,
  },
  win_1: {
    id: 'win_1',
    type: 'window',
    parentId: 'w_east',
    t: 0.5,
    width: 1.8,
    height: 1.2,
    sillHeight: 0.9,
  },
  col_1: {
    id: 'col_1',
    type: 'column',
    position: [4, 0, -4.2],
    size: [0.4, 3.0, 0.4],
  },
  desk_1: {
    id: 'desk_1',
    type: 'item',
    name: 'Executive Reception Counter',
    position: [2.2, 0, -2.5],
    rotation: [0, 0, 0],
    metadata: {
      source: 'plan-furniture',
      kind: 'joinery',
      subtype: 'reception-counter',
      typeId: 'joinery-rec-1',
      sizeM: [2.4, 0.8],
      customModel: true,
      product: { model: 'Bespoke Reception Counter', heightM: 1.1 },
    },
  },
};

describe('Shop Drawing CAD Engine (Plans, Elevations, Sections, DXF, CADCraft, Vector PDF)', () => {
  it('builds a full multi-sheet architectural + joinery document from Pascal nodes', () => {
    const doc = buildShopDrawingDocument(SAMPLE_NODES, {
      projectMeta: { projectName: 'Oman Flagship HQ', clientName: 'Muscat Corp', company: 'Design & Build' },
      boqTags: [
        {
          sn: '12',
          code: 'JN-REC-01',
          division: 'joinery',
          model: 'Bespoke Reception Counter',
          qty: 1,
          unit: 'Nos',
          tagKeys: ['type:joinery-rec-1'],
        },
      ],
    });

    expect(doc.summary.walls).toBe(5);
    expect(doc.summary.doors).toBe(1);
    expect(doc.summary.windows).toBe(1);
    expect(doc.summary.columns).toBe(1);
    expect(doc.summary.furniture).toBe(1);
    expect(doc.sheets.map((s) => s.sheetNumber)).toEqual([
      'A-101',
      'A-102',
      'A-103',
      'A-201',
      'A-202',
      'A-301',
      'J-101',
    ]);
    expect(doc.modelEntities.some((e) => e.kind === 'hatch' && e.pattern === 'ANSI31')).toBe(true);
    expect(doc.modelEntities.some((e) => e.kind === 'dimLinear')).toBe(true);
    expect(doc.modelEntities.some((e) => e.kind === 'text' && e.text.includes('#12'))).toBe(true);
  });

  it('serializes a standards-compliant AC1015 DXF and valid Paper Space CADCraft command script', () => {
    const doc = buildShopDrawingDocument(SAMPLE_NODES);
    const dxf = writeShopDrawingsDxf(doc);

    expect(dxf).toContain('$ACADVER\n  1\nAC1015');
    expect(dxf).toContain('A-WALL');
    expect(dxf).toContain('A-SECT-CUT');
    expect(dxf).toContain('LWPOLYLINE');
    expect(dxf).toContain('DIMENSION');
    expect(dxf).toContain('HATCH');
    expect(dxf).toContain('EOF');

    const { commands } = buildCadcraftLayoutCommands(doc, {
      dwgPath: 'out.dwg',
      pdfPath: 'out.pdf',
    });
    expect(commands.some((c) => c.command === 'layout.new' && c.params.name === 'A-101')).toBe(true);
    expect(commands.some((c) => c.command === 'layout.delete' && c.params.name === 'Layout1')).toBe(true);
    expect(commands.some((c) => c.command === 'viewport.set' && c.params.locked === true)).toBe(true);
    expect(commands.some((c) => c.command === 'saveas' && c.params.version === '2018')).toBe(true);
    expect(commands.some((c) => c.command === 'exportpdf')).toBe(true);
  });

  it('maps @pascal-app/core wall-local opening position [localX, centerY, 0] onto vertical/angled host walls', () => {
    const doc = buildShopDrawingDocument({
      w_vert: { id: 'w_vert', type: 'wall', start: [8, 0], end: [8, 6], thickness: 0.2, height: 3.0 },
      win_vert: { id: 'win_vert', type: 'window', parentId: 'w_vert', position: [3.0, 1.5, 0], width: 2.0, height: 1.4, sillHeight: 0.9 },
    });
    const sheet101 = doc.sheets[0]!;
    const winTag = doc.modelEntities.find(
      (e) =>
        e.kind === 'text' &&
        e.text.startsWith('W-') &&
        e.position.x >= sheet101.modelBounds.minX &&
        e.position.x <= sheet101.modelBounds.maxX &&
        e.position.y >= sheet101.modelBounds.minY &&
        e.position.y <= sheet101.modelBounds.maxY,
    );
    expect(winTag).toBeDefined();
    // Window sits on the vertical wall midpoint horizontally near wall X (sheet center X) & Y (sheet center Y)
    if (winTag && winTag.kind === 'text') {
      expect(Math.abs(winTag.position.y - sheet101.viewport.modelCenter.y)).toBeLessThan(600);
    }
  });

  it('renders a non-empty multi-page ISO A3 vector PDF via built-in plotter', async () => {
    const doc = buildShopDrawingDocument(SAMPLE_NODES, {
      projectMeta: { projectName: 'Oman Flagship HQ' },
    });
    const pdfBlob = renderShopDrawingsVectorPdfBlob(doc);
    const bytes = new Uint8Array(await pdfBlob.arrayBuffer());
    const header = new TextDecoder().decode(bytes.slice(0, 8));
    expect(header).toBe('%PDF-1.3');
    expect(bytes.length).toBeGreaterThan(5000);
  });
});

describe('FF&E tagging, size callouts and the sheet rail', () => {
  it('tags every untagged furniture piece with a unique FF-n and sizes large pieces', () => {
    const doc = buildShopDrawingDocument(SAMPLE_NODES, { projectMeta: { projectName: 'FF&E Tags' } });
    const texts = doc.modelEntities
      .filter((e) => e.kind === 'text' && e.layer === 'A-ANNO-TAGS')
      .map((e) => (e as { text: string }).text);
    const ff = texts.filter((t) => /^FF-\d{2}$/.test(t));
    expect(ff.length).toBeGreaterThan(0);
    expect(new Set(ff).size).toBe(ff.length);
    // desk_1 is 2400 x 800 mm (min dimension >= 800) so it also gets a size callout
    expect(texts).toContain('2400x800');
    // annotations must survive the DXF writer
    expect(writeShopDrawingsDxf(doc)).toContain('FF-01');
  });

  it('gives the FF&E sheet its own overall dimension strings', () => {
    const doc = buildShopDrawingDocument(SAMPLE_NODES, { projectMeta: { projectName: 'FF&E Dims' } });
    const sheet102 = doc.sheets.find((s) => s.sheetNumber.endsWith('102'))!;
    const dims = doc.modelEntities.filter(
      (e) =>
        e.kind === 'dimLinear' &&
        e.layer === 'A-ANNO-DIMS' &&
        e.p1.x >= sheet102.modelBounds.minX &&
        e.p1.x <= sheet102.modelBounds.maxX &&
        e.p1.y >= sheet102.modelBounds.minY &&
        e.p1.y <= sheet102.modelBounds.maxY,
    );
    expect(dims.length).toBeGreaterThanOrEqual(4);
  });

  it('tags door and window openings on the elevation sheets', () => {
    const doc = buildShopDrawingDocument(SAMPLE_NODES, { projectMeta: { projectName: 'Elev Tags' } });
    const elevSheets = doc.sheets.filter((s) => /-20[12]$/.test(s.sheetNumber));
    const tags = new Set<string>();
    for (const s of elevSheets) {
      for (const e of doc.modelEntities) {
        if (e.kind !== 'text' || e.layer !== 'A-ANNO-TAGS') continue;
        if (e.position.x < s.modelBounds.minX || e.position.x > s.modelBounds.maxX) continue;
        if (e.position.y < s.modelBounds.minY || e.position.y > s.modelBounds.maxY) continue;
        if (/^(DR|WN)-\d+$/.test(e.text)) tags.add(e.text);
      }
    }
    expect(tags.size).toBeGreaterThan(0);
  });

  it('draws the sheet rail (sheet data, scale bar, legend, notes) on every page', async () => {
    const doc = buildShopDrawingDocument(SAMPLE_NODES, { projectMeta: { projectName: 'Rail Test' } });
    const pdf = renderShopDrawingsVectorPdfBlob(doc);
    const text = Buffer.from(await pdf.arrayBuffer()).toString('latin1');
    for (const needle of ['SHEET DATA', 'SCALE BAR', 'LEGEND', 'NOTES', 'FF&E PIECES', 'DIMENSIONS']) {
      expect(text).toContain(needle);
    }
    // furniture and joinery outlines are filled with a light tint on the plot
    // (the same tints are used by the legend swatches)
    expect(text).toContain('0.99 0.96 0.92 rg'); // A-FURN fill
    expect(text).toContain('0.91 0.94 0.98 rg'); // A-MILL fill
    expect((text.match(/\/Type\s*\/Page[^s]/g) ?? []).length).toBeGreaterThanOrEqual(6);
  });

  it('keeps the scale bar inside the rail at 1:75 and 1:20 (sub-metre segments)', async () => {
    const doc = buildShopDrawingDocument(SAMPLE_NODES, { projectMeta: { projectName: 'Scale Bar' } });
    expect(doc.sheets.some((s) => s.scaleDenominator > 50)).toBe(true);
    const text = Buffer.from(await renderShopDrawingsVectorPdfBlob(doc).arrayBuffer()).toString('latin1');
    // dark scale-bar segments: fill colour 15/23/42 then a rectangle; none may be wider than the 98 mm rail (278 pt)
    const widths = [...text.matchAll(/0\.06 0\.09 0\.16 rg\s+[-\d.]+ [-\d.]+ ([-\d.]+) [-\d.]+ re/g)].map((m) => Math.abs(Number(m[1])));
    expect(widths.length).toBeGreaterThan(0);
    for (const w of widths) expect(w).toBeLessThan(60);
  });

  it('draws a tiled piece once: one tag and the overall size, and a printer on its stand is not joinery', () => {
    const item = (id: string, x: number, w: number, h: number, meta: Record<string, unknown>) => ({
      id, type: 'item', name: 'x', position: [x, 0, -4], rotation: [0, 0, 0],
      asset: { dimensions: [w, h, 1.2] },
      metadata: { source: 'plan-furniture', sizeM: [w, 1.2], ...meta },
    });
    const nodes: Record<string, unknown> = {
      ...SAMPLE_NODES,
      t0: item('t0', 3.0, 2.33, 0.74, { kind: 'table', subtype: 'meeting-table', typeId: 'T', parentPieceId: 'fp_89', tiledBayIndex: 0, tiledBayCount: 3 }),
      t1: item('t1', 5.33, 2.33, 0.74, { kind: 'table', subtype: 'meeting-table', typeId: 'T', parentPieceId: 'fp_89', tiledBayIndex: 1, tiledBayCount: 3 }),
      t2: item('t2', 7.66, 2.33, 0.74, { kind: 'table', subtype: 'meeting-table', typeId: 'T', parentPieceId: 'fp_89', tiledBayIndex: 2, tiledBayCount: 3 }),
      p0: item('p0', 9.0, 1.08, 0.78, { kind: 'storage', subtype: 'credenza', typeId: 'P', parentPieceId: 'fp_5', tiledBayIndex: 0, tiledBayCount: 2 }),
      p1: item('p1', 9.0, 0.58, 0.2, { kind: 'equipment', subtype: 'equipment', typeId: 'P', parentPieceId: 'fp_5', tiledBayIndex: 1, tiledBayCount: 2 }),
    };
    const before = buildShopDrawingDocument(SAMPLE_NODES, { projectMeta: { projectName: 'a' } });
    const after = buildShopDrawingDocument(nodes, { projectMeta: { projectName: 'b' } });
    // two pieces added (the table and the printer), not five
    expect(after.summary.furniture - before.summary.furniture).toBe(2);
    expect(after.summary.joineryDetails).toBe(before.summary.joineryDetails);
    const dxf = writeShopDrawingsDxf(after);
    expect(dxf).toContain('6990x1200');
  });
});

describe('LIVE storytold/cadcraft v0.21.0 worker -> Native R2018 .dwg + Paper Space .dxf + Vector .pdf', () => {
  let server: http.Server | null = null;
  const prevUrl = process.env.CADCRAFT_WORKER_URL;
  const prevToken = process.env.CADCRAFT_WORKER_TOKEN;

  afterAll(async () => {
    if (prevUrl === undefined) delete process.env.CADCRAFT_WORKER_URL;
    else process.env.CADCRAFT_WORKER_URL = prevUrl;
    if (prevToken === undefined) delete process.env.CADCRAFT_WORKER_TOKEN;
    else process.env.CADCRAFT_WORKER_TOKEN = prevToken;
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  it('compiles multi-sheet DXF via cadcraft-worker into native AC1032 .dwg, Paper-Space .dxf, and merged multi-page vector PDF', async () => {
    const workerModulePath = path.resolve(process.cwd(), '../../tools/cadcraft-worker/server.mjs');
    const mod = (await import(pathToFileURL(workerModulePath).href)) as {
      createCadcraftWorkerServer: () => http.Server;
      resolveCadcraftCli: () => string;
    };
    server = mod.createCadcraftWorkerServer();
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const workerBase = `http://127.0.0.1:${port}`;

    // Verify health endpoint first; skip cleanly only if cadcraft-cli binary is unavailable in CI
    const healthRes = await fetch(`${workerBase}/health`);
    if (healthRes.status !== 200) {
      console.warn('[CADCraft E2E] cadcraft-cli unavailable; skipping live worker assertion.');
      return;
    }
    const health = (await healthRes.json()) as { status: string; cadcraftVersion: string };
    expect(health.status).toBe('ok');
    expect(health.cadcraftVersion).toContain('cadcraft-cli');

    process.env.CADCRAFT_WORKER_URL = workerBase;
    delete process.env.CADCRAFT_WORKER_TOKEN;

    const req = new NextRequest('http://localhost/api/export/shop-drawings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodes: SAMPLE_NODES,
        projectMeta: {
          projectName: 'Oman Flagship HQ',
          clientName: 'Muscat Corp',
          company: 'Design & Build',
        },
        useCadcraftPdf: true,
      }),
    });

    const res = await shopDrawingsPost(req);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      engine: string;
      cadcraftVersion: string | null;
      dwgHeader: string | null;
      cadcraftInfo: {
        layouts: string[];
        entityCount: number;
        layerCount: number;
        readNotes: string[];
        skippedCount: number;
      } | null;
      sheets: { sheetNumber: string }[];
      dxfText: string;
      dwgBase64: string | null;
      pdfBase64: string | null;
    };

    expect(data.engine).toBe('cadcraft-worker');
    expect(data.cadcraftVersion).toContain('cadcraft-cli');
    expect(data.dwgHeader).toBe('AC1032');
    expect(data.dwgBase64).toBeTruthy();

    // Verify real binary AutoCAD R2018 DWG payload
    const dwgBuf = Buffer.from(data.dwgBase64!, 'base64');
    expect(dwgBuf.subarray(0, 6).toString('latin1')).toBe('AC1032');
    expect(dwgBuf.byteLength).toBeGreaterThan(10_000);

    // Verify all A3 Paper Space layouts created & stale Layout1/Layout2 cleaned up with 0 skipped entities
    expect(data.cadcraftInfo).not.toBeNull();
    expect(data.cadcraftInfo!.skippedCount).toBe(0);
    expect(data.cadcraftInfo!.entityCount).toBeGreaterThan(20);
    expect(data.cadcraftInfo!.layouts).not.toContain('Layout1');
    expect(data.cadcraftInfo!.layouts).not.toContain('Layout2');
    for (const sheet of data.sheets) {
      expect(data.cadcraftInfo!.layouts).toContain(sheet.sheetNumber);
    }

    // Verify DXF was upgraded to Paper Space with real VIEWPORT entities
    expect(data.dxfText).toContain('VIEWPORT');
    expect(data.dxfText).toContain('A-101');

    // Verify merged multi-page vector PDF published from CADCraft Paper Space layouts
    expect(data.pdfBase64).toBeTruthy();
    const pdfBuf = Buffer.from(data.pdfBase64!, 'base64');
    expect(pdfBuf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdfBuf.byteLength).toBeGreaterThan(5_000);
  }, 60_000);
});
