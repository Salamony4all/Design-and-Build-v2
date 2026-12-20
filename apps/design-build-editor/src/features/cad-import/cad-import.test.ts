// apps/design-build-editor/src/features/cad-import/cad-import.test.ts
// Comprehensive unit + live E2E tests for native AutoCAD `.dwg` and `.dxf` upload:
//   1. Magic-byte / extension detection & title-block CAD layer classification
//   2. Pure-TS serverless `.dxf` fallback (no worker needed on Vercel)
//   3. Model-Space-only binary `.dwg` with BOTH layered (`A-TTLB`) AND unlayered (`Layer 0`)
//      outer sheet border + detached right-hand title-block/notes box -> zero false walls!
//   4. Live real production binary `.dwg` uploads (Muscat Airport FBO Lounge + Oman Saipem Office)
//      through `/api/extraction/pages` and `/api/extraction/mupdf?furniture=on`

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  classifyCadBlockName,
  detectCadFileFormat,
  isTitleBlockLayerName,
  parseDxfEntitiesForFallback,
  renderDxfToVectorPdfFallback,
  type CadSemanticBlock,
} from './cad-import';
import { fuseCadBlocksIntoColumns, fuseCadBlocksIntoFurniture } from './cad-semantic-fusion';
import { extractPureWallResult } from 'design-build-extraction-mupdf';

const SCRATCH_E2E_EXPORTS =
  'C:\\Users\\Salam\\.gemini\\antigravity\\brain\\59a455a2-0e29-4171-bb49-40fb3b660a9e\\scratch\\e2e\\exports';

/** Builds a clean Model-Space architectural DXF (in mm) with real double-line walls,
 *  a door swing, a layered title block (`A-TTLB`), AND an unlayered Layer `0` outer border
 *  + detached right-hand double-line notes/title-block box to test both CAD-layer and
 *  geometric border/title-block rejection! */
function buildModelSpaceDxfWithBordersAndTitleBlock(): string {
  const out: string[] = [];
  const p = (code: number, val: string | number) => {
    out.push(String(code), String(val));
  };
  const line = (layer: string, x1: number, y1: number, x2: number, y2: number) => {
    p(0, 'LINE'); p(8, layer);
    p(10, x1); p(20, y1); p(30, 0);
    p(11, x2); p(21, y2); p(31, 0);
  };
  const rect = (layer: string, x0: number, y0: number, x1: number, y1: number) => {
    line(layer, x0, y0, x1, y0);
    line(layer, x1, y0, x1, y1);
    line(layer, x1, y1, x0, y1);
    line(layer, x0, y1, x0, y0);
  };
  const doubleWallH = (layer: string, x0: number, x1: number, y: number, t: number) => {
    line(layer, x0, y - t / 2, x1, y - t / 2);
    line(layer, x0, y + t / 2, x1, y + t / 2);
  };
  const doubleWallV = (layer: string, x: number, y0: number, y1: number, t: number) => {
    line(layer, x - t / 2, y0, x - t / 2, y1);
    line(layer, x + t / 2, y0, x + t / 2, y1);
  };

  p(0, 'SECTION'); p(2, 'HEADER');
  p(9, '$ACADVER'); p(1, 'AC1027');
  p(9, '$INSUNITS'); p(70, 4); // mm
  p(0, 'ENDSEC');

  p(0, 'SECTION'); p(2, 'ENTITIES');

  // 1. Real architectural building: 12000 x 8000 mm office suite, 200 mm double-line walls + interior partition + door
  const ox = 2500;
  const oy = 2500;
  const bw = 12000;
  const bh = 8000;
  const t = 200;
  // Perimeter walls (with 900 mm door gap on south wall at ox+5500..ox+6400)
  doubleWallH('A-WALL', ox, ox + 5500, oy, t);
  doubleWallH('A-WALL', ox + 6400, ox + bw, oy, t);
  doubleWallH('A-WALL', ox, ox + bw, oy + bh, t);
  doubleWallV('A-WALL', ox, oy, oy + bh, t);
  doubleWallV('A-WALL', ox + bw, oy, oy + bh, t);
  // Interior partition dividing two rooms (with 900 mm door gap)
  doubleWallV('A-WALL', ox + 6000, oy, oy + 3200, 150);
  doubleWallV('A-WALL', ox + 6000, oy + 4100, oy + bh, 150);
  // Second interior cross partition
  doubleWallH('A-WALL', ox + 6000, ox + bw, oy + 4500, 150);

  // Door leaf + quarter-circle swing arc at south entry (ox+5500..ox+6400)
  line('A-DOOR', ox + 5500, oy, ox + 5500, oy + 900);
  p(0, 'ARC'); p(8, 'A-DOOR');
  p(10, ox + 5500); p(20, oy); p(30, 0);
  p(40, 900); p(50, 0); p(51, 90);
  // Interior door leaf + swing arc at partition gap (oy+3200..oy+4100)
  line('A-DOOR', ox + 6000, oy + 3200, ox + 6900, oy + 3200);
  p(0, 'ARC'); p(8, 'A-DOOR');
  p(10, ox + 6000); p(20, oy + 3200); p(30, 0);
  p(40, 900); p(50, 0); p(51, 90);

  // 2. Layered title block & border on `A-TTLB` (must be hidden cleanly by CAD layer filter!)
  rect('A-TTLB', 0, 0, 21000, 14000);
  rect('A-TTLB', 180, 180, 20820, 13820);
  rect('A-TTLB', 16200, 180, 20820, 4200);

  // 3. Unlayered Layer `0` outer double-line sheet border + detached right-hand double-line notes box
  //    (tests geometric border + detached title-block filtering in `wall-general.ts`!)
  rect('0', 400, 400, 20600, 13600);
  rect('0', 600, 600, 20400, 13400);
  // Detached right-hand notes rail (double-line 180 mm band hugging right edge, 0 doors)
  rect('0', 18200, 5000, 20000, 12800);
  rect('0', 18380, 5180, 19820, 12620);

  p(0, 'ENDSEC');
  p(0, 'EOF');
  return out.join('\n') + '\n';
}

describe('Native AutoCAD DWG & DXF Upload Pipeline', () => {
  it('classifies PDF, binary DWG (AC10xx), and ASCII DXF formats accurately and protects Layer 0 from title-block hiding', () => {
    expect(detectCadFileFormat(Buffer.from('%PDF-1.7\n'), 'plan.pdf')).toBe('pdf');
    expect(detectCadFileFormat(Buffer.from('AC1032\0\0\0\0'), 'plan.dwg')).toBe('dwg');
    expect(detectCadFileFormat(Buffer.from('AC1027\0\0\0\0'), 'unknown.bin')).toBe('dwg');
    expect(detectCadFileFormat(Buffer.from('  0\nSECTION\n  2\nHEADER\n'), 'plan.dxf')).toBe('dxf');

    // Pure title-block / border / viewport layers ARE flagged
    expect(isTitleBlockLayerName('A-TTLB')).toBe(true);
    expect(isTitleBlockLayerName('A-VIEWPORT')).toBe(true);
    expect(isTitleBlockLayerName('Defpoints')).toBe(true);
    expect(isTitleBlockLayerName('TITLEBLOCK')).toBe(true);
    expect(isTitleBlockLayerName('XREF-TB')).toBe(true);
    expect(isTitleBlockLayerName('SHEET-BORDER')).toBe(true);

    // Architectural & generic layers are NEVER falsely hidden
    expect(isTitleBlockLayerName('0')).toBe(false);
    expect(isTitleBlockLayerName('A-WALL')).toBe(false);
    expect(isTitleBlockLayerName('A-DOOR')).toBe(false);
    expect(isTitleBlockLayerName('A-FURN')).toBe(false);
    expect(isTitleBlockLayerName('A-COLS')).toBe(false);
  });

  it('converts Model-Space DXF via pure-TS serverless fallback (no worker), hides title-block layers, and extracts clean walls without border/title-block leakage', () => {
    const dxf = buildModelSpaceDxfWithBordersAndTitleBlock();
    const parsed = parseDxfEntitiesForFallback(dxf);
    expect(parsed.units).toBe('mm');
    expect(parsed.insunits).toBe(4);
    expect(parsed.hiddenTitleBlockLayers).toContain('A-TTLB');
    expect(parsed.hiddenTitleBlockLayers).not.toContain('A-WALL');
    expect(parsed.hiddenTitleBlockLayers).not.toContain('0');

    const res = renderDxfToVectorPdfFallback(dxf);
    expect(res.ok).toBe(true);
    expect(res.engine).toBe('builtin-dxf-vector');
    expect(Buffer.from(res.pdfBytes.subarray(0, 5)).toString('latin1')).toBe('%PDF-');
    expect(res.selectedSheet?.scaleMmPerPt).toBeGreaterThan(5);

    // Run MuPDF wall extraction with authoritative CAD scale and verify borders + detached right-hand notes box are excluded!
    const pure = extractPureWallResult(
      res.pdfBytes,
      0,
      undefined,
      undefined,
      false,
      undefined,
      res.selectedSheet!.scaleMmPerPt!,
    );
    expect(pure.scaleSource).toBe('cad-exact');
    expect(pure.scaleMmPerPt).toBeCloseTo(res.selectedSheet!.scaleMmPerPt!, 3);
    expect(pure.accepted.length).toBeGreaterThanOrEqual(5);

    // Building real extent is 12.0 m x 8.0 m (NOT 20.6 m x 13.6 m outer border, NOT 18.2..20.0 m detached notes rail!)
    const roiW_m = ((pure.activeBuildingRegionMupdf[2] - pure.activeBuildingRegionMupdf[0]) * pure.scaleMmPerPt) / 1000;
    const roiH_m = ((pure.activeBuildingRegionMupdf[3] - pure.activeBuildingRegionMupdf[1]) * pure.scaleMmPerPt) / 1000;
    expect(roiW_m).toBeGreaterThan(10.5);
    expect(roiW_m).toBeLessThan(13.5);
    expect(roiH_m).toBeGreaterThan(6.8);
    expect(roiH_m).toBeLessThan(9.2);
  });

  it('round-trips a Model-Space binary AC1032 .dwg with unlayered border + detached title block through live CADCraft worker + /api/extraction/mupdf', async () => {
    const workerHealth = await fetch('http://127.0.0.1:8789/health').then((r) => r.ok).catch(() => false);
    const appUp = await fetch('http://localhost:3003/').then((r) => r.ok).catch(() => false);
    if (!workerHealth || !appUp) {
      console.warn('[cad-import.test] skipping live Model-Space DWG test (worker or app offline)');
      return;
    }

    // Compile the Model-Space DXF into a real binary AC1032 .dwg via cadcraft-worker
    const dxf = buildModelSpaceDxfWithBordersAndTitleBlock();
    const compRes = await fetch('http://127.0.0.1:8789/compile', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dxfText: dxf, commands: [], includeDxf: false, includePdf: false }),
    });
    expect(compRes.status).toBe(200);
    const comp = (await compRes.json()) as { ok: boolean; dwgBase64?: string; dwgHeader?: string };
    expect(comp.ok).toBe(true);
    expect(comp.dwgHeader).toBe('AC1032');
    const dwgBytes = Buffer.from(comp.dwgBase64!, 'base64');

    // Upload the binary .dwg directly to /api/extraction/mupdf!
    const exRes = await fetch('http://localhost:3003/api/extraction/mupdf?furniture=on', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-file-name': 'model_space_office.dwg' },
      body: dwgBytes,
    });
    expect(exRes.status).toBe(200);
    const ex = (await exRes.json()) as {
      ok: boolean;
      cadImport?: { sourceFormat: string; dwgHeader: string; units: string; hiddenTitleBlockLayers: string[]; selectedLayout: string };
      result?: { walls: Array<{ startM: { x: number; y: number }; endM: { x: number; y: number } }> };
      acceptedDoors?: unknown[];
    };
    expect(ex.ok).toBe(true);
    expect(ex.cadImport?.sourceFormat).toBe('dwg');
    expect(ex.cadImport?.dwgHeader).toBe('AC1032');
    expect(ex.cadImport?.units).toBe('mm');
    expect(ex.cadImport?.selectedLayout).toBe('Model');
    expect(ex.cadImport?.hiddenTitleBlockLayers).toContain('A-TTLB');
    expect((ex.result?.walls?.length ?? 0)).toBeGreaterThanOrEqual(5);

    // Verify outer Layer-0 sheet border (20.6 m) and detached right-hand notes rail were BOTH excluded!
    const xs = ex.result!.walls.flatMap((w) => [w.startM.x, w.endM.x]);
    const ys = ex.result!.walls.flatMap((w) => [w.startM.y, w.endM.y]);
    const spanX = Math.max(...xs) - Math.min(...xs);
    const spanY = Math.max(...ys) - Math.min(...ys);
    expect(spanX).toBeGreaterThan(10.5);
    expect(spanX).toBeLessThan(13.5);
    expect(spanY).toBeGreaterThan(6.8);
    expect(spanY).toBeLessThan(9.2);
  }, 60_000);

  it('extracts BOTH real production multi-layout binary .dwg files (Muscat FBO Lounge + Oman Saipem Office) via /api/extraction/pages and /api/extraction/mupdf', async () => {
    const fboDwg = path.join(SCRATCH_E2E_EXPORTS, 'fbo_lounge', 'Shop_Drawings_Model.dwg');
    const omanDwg = path.join(SCRATCH_E2E_EXPORTS, 'oman_office', 'Shop_Drawings_Model.dwg');
    const appUp = await fetch('http://localhost:3003/').then((r) => r.ok).catch(() => false);
    if (!appUp || !existsSync(fboDwg) || !existsSync(omanDwg)) {
      console.warn('[cad-import.test] skipping real DWG E2E (app offline or DWG scratch missing)');
      return;
    }

    for (const [slug, dwgPath, expectedMinWalls, expectedMinFurn] of [
      ['fbo_lounge', fboDwg, 120, 40],
      ['oman_office', omanDwg, 100, 20],
    ] as const) {
      const bytes = readFileSync(dwgPath);

      // 1. /api/extraction/pages -> verifies multi-layout DWG sheet listing + A-102 Furniture Plan auto-suggestion!
      const pgRes = await fetch('http://localhost:3003/api/extraction/pages', {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'x-file-name': `${slug}.dwg` },
        body: bytes,
      });
      expect(pgRes.status).toBe(200);
      const pg = (await pgRes.json()) as {
        pageCount: number;
        suggested: number;
        pages: Array<{ page: number; title: string; likely: boolean; thumbnail: string }>;
        cadImport?: { sourceFormat: string; hiddenTitleBlockLayers: string[] };
      };
      expect(pg.pageCount).toBeGreaterThanOrEqual(13);
      expect(pg.cadImport?.sourceFormat).toBe('dwg');
      expect(pg.cadImport?.hiddenTitleBlockLayers).toContain('A-TTLB');
      // Both A-101 and A-102 are marked likely plans; A-102 (FF&E / Furniture Layout) is suggested!
      expect(pg.pages[0]?.likely).toBe(true);
      expect(pg.pages[1]?.likely).toBe(true);
      expect(pg.pages[1]?.title).toMatch(/FURNITURE|FF&E|LAYOUT/i);
      expect(pg.suggested).toBe(2);
      // Elevations & joinery sheets are cleanly ruled out!
      expect(pg.pages.find((x) => /A-201/.test(x.title))?.likely).toBe(false);

      // 2. /api/extraction/mupdf?furniture=on -> extracts walls, curved walls, doors, columns, AND furniture!
      const exRes = await fetch('http://localhost:3003/api/extraction/mupdf?furniture=on', {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'x-file-name': `${slug}.dwg` },
        body: bytes,
      });
      expect(exRes.status).toBe(200);
      const ex = (await exRes.json()) as {
        ok: boolean;
        cadImport?: {
          selectedLayout: string;
          scaleDenominator: number;
          hiddenTitleBlockLayers: string[];
          glazingLayers?: string[];
          cadGlazingCount?: number;
        };
        coordinateFrame?: { scaleMmPerPt: number };
        result?: { walls: Array<{ glass?: boolean; metadata?: { glass?: boolean } }> };
        curvedWalls?: Array<{ kind?: string }>;
        acceptedDoors?: unknown[];
        furniture?: { pieces: unknown[] };
      };
      expect(ex.ok).toBe(true);
      expect(ex.cadImport?.selectedLayout).toBe('A-102');
      expect(ex.cadImport?.hiddenTitleBlockLayers).toContain('A-TTLB');
      expect((ex.result?.walls?.length ?? 0)).toBeGreaterThanOrEqual(expectedMinWalls);
      expect((ex.furniture?.pieces?.length ?? 0)).toBeGreaterThanOrEqual(expectedMinFurn);
      const glassStraight = (ex.result?.walls ?? []).filter((w) => w.glass || w.metadata?.glass).length;
      const glassCurved = (ex.curvedWalls ?? []).filter((c) => c.kind === 'glass').length;
      if (slug === 'fbo_lounge') {
        expect(ex.cadImport?.glazingLayers).toContain('A-WALL-GLAZ');
        expect(glassStraight).toBeGreaterThanOrEqual(4);
        expect(glassCurved).toBeGreaterThanOrEqual(10);
      }
      console.info(
        `[DWG-E2E ${slug}] layout=${ex.cadImport?.selectedLayout} scale=1:${ex.cadImport?.scaleDenominator} walls=${ex.result?.walls?.length} glassStraight=${glassStraight} curved=${ex.curvedWalls?.length ?? 0} glassCurved=${glassCurved} doors=${ex.acceptedDoors?.length ?? 0} furn=${ex.furniture?.pieces?.length ?? 0}`,
      );
    }
  }, 120_000);

  it('extracts real downloaded web architectural .dwg files (imperial + metric, multi-thickness walls, MEP & RCP filtering, international borders)', async () => {
    const webDir =
      'C:\\Users\\Salam\\.gemini\\antigravity\\brain\\59a455a2-0e29-4171-bb49-40fb3b660a9e\\scratch\\real-web-dwgs';
    const appUp = await fetch('http://localhost:3003/').then((r) => r.ok).catch(() => false);
    if (!appUp || !existsSync(path.join(webDir, 'packt_floor_plan.dwg'))) {
      console.warn('[cad-import.test] skipping real web DWG suite (app offline or files missing)');
      return;
    }

    const cases = [
      { file: 'packt_floor_plan.dwg', units: 'in', minWalls: 16, minDoors: 4, minDistinctThick: 2, minHiddenMep: 0, minHiddenRcp: 0 },
      { file: 'autodesk_wall_base.dwg', units: 'in', minWalls: 50, minDoors: 4, minDistinctThick: 3, minHiddenMep: 0, minHiddenRcp: 5 },
      { file: 'commercial_office_lab07.dwg', units: 'in', minWalls: 30, minDoors: 2, minDistinctThick: 2, minHiddenMep: 3, minHiddenRcp: 0 },
      { file: 'detailed_interior_fitout.dwg', units: 'mm', minWalls: 200, minDoors: 25, minDistinctThick: 4, minHiddenMep: 15, minHiddenRcp: 0 },
    ];

    for (const tc of cases) {
      const p = path.join(webDir, tc.file);
      if (!existsSync(p)) continue;
      const bytes = readFileSync(p);
      const res = await fetch('http://localhost:3003/api/extraction/mupdf?furniture=on', {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(tc.file) },
        body: bytes,
      });
      expect(res.status).toBe(200);
      const ex = (await res.json()) as {
        ok: boolean;
        cadImport?: { units: string; hiddenMepLayers?: string[]; hiddenRcpLayers?: string[]; scaleDenominator?: number };
        result?: { walls: Array<{ thicknessM?: number }> };
        acceptedDoors?: unknown[];
      };
      expect(ex.ok).toBe(true);
      expect(ex.cadImport?.units).toBe(tc.units);
      expect(ex.result?.walls?.length ?? 0).toBeGreaterThanOrEqual(tc.minWalls);
      expect(ex.acceptedDoors?.length ?? 0).toBeGreaterThanOrEqual(tc.minDoors);
      expect(ex.cadImport?.hiddenMepLayers?.length ?? 0).toBeGreaterThanOrEqual(tc.minHiddenMep);
      expect(ex.cadImport?.hiddenRcpLayers?.length ?? 0).toBeGreaterThanOrEqual(tc.minHiddenRcp);
      const thickBins = new Set((ex.result?.walls ?? []).map((w) => Math.round(((w.thicknessM || 0) * 1000) / 20) * 20));
      expect(thickBins.size).toBeGreaterThanOrEqual(tc.minDistinctThick);
      console.info(
        `[WEB-DWG ${tc.file}] units=${ex.cadImport?.units} scale=1:${ex.cadImport?.scaleDenominator} walls=${ex.result?.walls?.length} thickBins=${thickBins.size} doors=${ex.acceptedDoors?.length} mepHidden=${ex.cadImport?.hiddenMepLayers?.length} rcpHidden=${ex.cadImport?.hiddenRcpLayers?.length}`,
      );
    }
  }, 120_000);

  it('extracts native CAD BLOCK/INSERT semantics (sanitary, beds, desks, columns) + MEP/RCP filtering + glazing segments in serverless DXF import', async () => {
    const out: string[] = [];
    const p = (code: number, val: string | number) => { out.push(String(code), String(val)); };
    const line = (layer: string, x1: number, y1: number, x2: number, y2: number) => {
      p(0, 'LINE'); p(8, layer); p(10, x1); p(20, y1); p(11, x2); p(21, y2);
    };
    p(0, 'SECTION'); p(2, 'HEADER'); p(9, '$INSUNITS'); p(70, 4); p(0, 'ENDSEC');

    // BLOCKS section with explicit local extents
    p(0, 'SECTION'); p(2, 'BLOCKS');
    // WC block (400 x 600 mm)
    p(0, 'BLOCK'); p(2, 'WC_WALL_HUNG'); p(10, 0); p(20, 0);
    line('0', -200, -300, 200, -300); line('0', 200, -300, 200, 300); line('0', 200, 300, -200, 300);
    p(0, 'ENDBLK');
    // Single bed block (1000 x 2050 mm)
    p(0, 'BLOCK'); p(2, 'SINGLE_BED_01'); p(10, 0); p(20, 0);
    line('0', 0, 0, 1000, 0); line('0', 1000, 0, 1000, 2050); line('0', 0, 2050, 0, 0);
    p(0, 'ENDBLK');
    // Column block (450 x 450 mm)
    p(0, 'BLOCK'); p(2, 'COL_450'); p(10, 0); p(20, 0);
    line('0', -225, -225, 225, 225);
    p(0, 'ENDBLK');
    // Non-semantic annotation block (must be ignored!)
    p(0, 'BLOCK'); p(2, 'NORTH_ARROW'); p(10, 0); p(20, 0);
    line('0', 0, 0, 500, 500);
    p(0, 'ENDBLK');
    p(0, 'ENDSEC');

    // ENTITIES section
    p(0, 'SECTION'); p(2, 'ENTITIES');
    // 10 x 8 m room walls (enough entities so MEP/RCP stay < 35%)
    for (let i = 0; i < 8; i++) line('A-WALL', i * 1000, 0, (i + 1) * 1000, 0);
    line('A-WALL', 10000, 0, 10000, 8000);
    line('A-WALL', 10000, 8000, 0, 8000);
    line('A-WALL', 0, 8000, 0, 0);
    line('A-WALL-GLAZ', 2000, 4000, 8000, 4000);
    line('M-DUCT', 500, 500, 9500, 500);
    line('A-CLNG', 500, 1000, 9500, 1000);
    // Semantic INSERTs
    p(0, 'INSERT'); p(8, 'A-SANITARY'); p(2, 'WC_WALL_HUNG'); p(10, 1500); p(20, 1200); p(41, 1); p(42, 1); p(50, 90);
    p(0, 'INSERT'); p(8, 'A-FURN'); p(2, 'SINGLE_BED_01'); p(10, 6000); p(20, 2000); p(41, 1); p(42, 1); p(50, 0);
    p(0, 'INSERT'); p(8, 'S-COLS'); p(2, 'COL_450'); p(10, 5000); p(20, 4000); p(41, 1); p(42, 1); p(50, 0);
    p(0, 'INSERT'); p(8, 'A-ANNO'); p(2, 'NORTH_ARROW'); p(10, 9000); p(20, 7000);
    p(0, 'ENDSEC'); p(0, 'EOF');
    const dxf = out.join('\n') + '\n';

    expect(classifyCadBlockName('WC_WALL_HUNG', 'A-SANITARY')?.subtype).toBe('wc');
    expect(classifyCadBlockName('NORTH_ARROW', 'A-ANNO')).toBeNull();
    expect(classifyCadBlockName('A$C9F21A', '0')).toBeNull();

    const res = renderDxfToVectorPdfFallback(dxf);
    expect(res.hiddenMepLayers).toContain('M-DUCT');
    expect(res.hiddenRcpLayers).toContain('A-CLNG');
    expect(res.glazingLayers).toContain('A-WALL-GLAZ');
    expect(res.cadGlazingSegments.length).toBeGreaterThanOrEqual(1);
    expect(res.cadBlocks.length).toBe(3);

    const wc = res.cadBlocks.find((b) => b.subtype === 'wc');
    const bed = res.cadBlocks.find((b) => b.subtype === 'single-bed');
    const col = res.cadBlocks.find((b) => b.category === 'column');
    expect(wc).toMatchObject({ kind: 'sanitary', widthM: 0.4, depthM: 0.6, hasExtents: true });
    expect(bed).toMatchObject({ kind: 'bed', widthM: 1.0, depthM: 2.05, hasExtents: true });
    expect(col).toMatchObject({ category: 'column', widthM: 0.45, depthM: 0.45, hasExtents: true });

    // Also verify the worker's `analyzeDxfForImport` + `projectCadBlocksForSheet` produce identical semantics!
    const workerAnalyzerUrl = new URL('../../../../../tools/cadcraft-worker/dxf-import-analyzer.mjs', import.meta.url).href;
    const workerMod = (await import(workerAnalyzerUrl)) as {
      analyzeDxfForImport: (txt: string) => { cadBlocksRaw: unknown[]; sheets: unknown[]; unitToMm: number };
      projectCadBlocksForSheet: (raw: unknown[], sheet: unknown, unitToMm: number) => CadSemanticBlock[];
    };
    const wAnalysis = workerMod.analyzeDxfForImport(dxf);
    expect(wAnalysis.cadBlocksRaw.length).toBe(3);
    const projected = workerMod.projectCadBlocksForSheet(wAnalysis.cadBlocksRaw, wAnalysis.sheets[0], wAnalysis.unitToMm);
    expect(projected.length).toBe(3);
    expect(projected.map((b) => b.subtype).sort()).toEqual(['column', 'single-bed', 'wc']);
  });

  it('fuses native CAD blocks into furniture & columns: relabels generic detections, recovers missed fixtures, protects AI-verified pieces, and ignores out-of-building symbols', () => {
    // Identity projection for simple metre-level test (1 pt = 1 m)
    const toPascal = (x: number, y: number): [number, number] => [x, y];
    const bounds = { minX: 0, minY: 0, maxX: 12, maxY: 8 };

    const existingPieces = [
      // Generic fixture at (2, 2) -> should be upgraded to Wall-Hung WC!
      { id: 'p1', typeId: 't_gen', kind: 'fixture', subtype: 'generic', label: 'Fixture', centerM: { x: 2.05, y: 1.98 }, widthM: 0.45, depthM: 0.65, outlineM: [] },
      // Already AI-verified armchair at (6, 4) -> must NEVER be overwritten!
      { id: 'p2', typeId: 't_ai', kind: 'seat', subtype: 'armchair', label: 'VIP Lounge Chair', aiCheck: { verdict: 'ok' }, centerM: { x: 6, y: 4 }, widthM: 0.85, depthM: 0.8, outlineM: [] },
    ];
    const cadBlocks: CadSemanticBlock[] = [
      { cx: 2, cy: 2, widthM: 0.42, depthM: 0.62, angleRad: 0, hasExtents: true, blockName: 'WC_01', layer: 'A-SAN', category: 'sanitary', kind: 'sanitary', subtype: 'wc', label: 'Wall-Hung WC' },
      { cx: 6, cy: 4, widthM: 0.58, depthM: 0.58, angleRad: 0, hasExtents: true, blockName: 'CHAIR_STD', layer: 'A-FURN', category: 'furniture', kind: 'seat', subtype: 'chair', label: 'Chair' },
      // Missed basin at (3.2, 2.0) inside building -> should be recovered!
      { cx: 3.2, cy: 2.0, widthM: 0.55, depthM: 0.45, angleRad: Math.PI / 2, hasExtents: true, blockName: 'WHB_BASIN', layer: 'A-SAN', category: 'sanitary', kind: 'sanitary', subtype: 'basin', label: 'Wash Basin' },
      // Stray WC outside building in legend at (22, 4) -> must be ignored!
      { cx: 22, cy: 4, widthM: 0.42, depthM: 0.62, angleRad: 0, hasExtents: true, blockName: 'WC_LEGEND', layer: 'A-SAN', category: 'sanitary', kind: 'sanitary', subtype: 'wc', label: 'Wall-Hung WC' },
      // Column blocks: one overlapping existing column at (5, 5), one missed at (9, 5)
      { cx: 5, cy: 5, widthM: 0.4, depthM: 0.4, angleRad: 0, hasExtents: true, blockName: 'COL_400', layer: 'S-COLS', category: 'column', kind: 'column', subtype: 'column', label: 'Structural Column' },
      { cx: 9, cy: 5, widthM: 0.45, depthM: 0.45, angleRad: 0, hasExtents: true, blockName: 'COL_450', layer: 'S-COLS', category: 'column', kind: 'column', subtype: 'column', label: 'Structural Column' },
    ];

    const fused = fuseCadBlocksIntoFurniture({
      pieces: existingPieces,
      types: [],
      layers: ['A-FURN'],
      cadBlocks,
      toPascal,
      buildingBounds: bounds,
    });
    expect(fused.stats).toEqual({ relabelledCount: 1, recoveredCount: 1 });
    expect(fused.pieces.length).toBe(3);
    expect(fused.pieces.find((p) => p.id === 'p1')).toMatchObject({ kind: 'sanitary', subtype: 'wc', label: 'Wall-Hung WC', cadBlockName: 'WC_01' });
    expect(fused.pieces.find((p) => p.id === 'p2')).toMatchObject({ subtype: 'armchair', label: 'VIP Lounge Chair' });
    const recoveredBasin = fused.pieces.find((p) => p.sourceMode === 'cad-block');
    expect(recoveredBasin).toMatchObject({ kind: 'sanitary', subtype: 'basin', widthM: 0.55, depthM: 0.45 });
    expect(recoveredBasin.outlineM.length).toBe(4);
    expect(fused.types.some((t) => t.subtype === 'basin' && t.count === 1)).toBe(true);

    const existingCols = [{ columnId: 'col-001', centrePdf: { x: 5.05, y: 5.02 }, widthM: 0.4, depthM: 0.4 }];
    const colFused = fuseCadBlocksIntoColumns({
      columns: existingCols,
      cadBlocks,
      toPascal,
      buildingBounds: bounds,
      scaleMmPerPt: 1000,
      sourceHash: 'abc123',
    });
    expect(colFused.recoveredColumns).toBe(1);
    expect(colFused.columns.length).toBe(2);
    expect(colFused.columns[1]).toMatchObject({ footprintType: 'RECTANGULAR', widthM: 0.45, depthM: 0.45 });
  });
});

describe('CAD furniture footprint matching', () => {
  const wardrobe = {
    id: 'cab', kind: 'storage', subtype: 'wardrobe', centerM: { x: 2, y: 2 },
    widthM: 0.894, depthM: 0.6, facing: Math.PI / 2, facingBy: 'door-swing',
  };
  const bed: CadSemanticBlock = {
    cx: 2, cy: 2.86, widthM: 2, depthM: 0.9, angleRad: 0, hasExtents: true,
    blockName: 'BED_SINGLE', layer: 'A-FURN', category: 'furniture', kind: 'bed',
    subtype: 'single-bed', label: 'Single bed',
  };
  const fuse = (pieces: object[], cadBlocks: CadSemanticBlock[]) => fuseCadBlocksIntoFurniture({
    pieces, cadBlocks, types: [], layers: [], toPascal: (x, y) => [x, y],
    buildingBounds: { minX: 0, minY: 0, maxX: 10, maxY: 8 },
  });

  it.each([false, true])('recovers a separate bed once, reversed=%s', reverse => {
    const inserts = [bed, bed, { ...bed, cy: 2.87 }];
    const result = fuse([wardrobe], reverse ? inserts.reverse() : inserts);
    expect(result.stats).toEqual({ relabelledCount: 0, recoveredCount: 1 });
    expect(result.pieces).toHaveLength(2);
    expect(result.pieces[0]).toEqual(wardrobe);
    expect(result.pieces[1]).toMatchObject({ subtype: 'single-bed', centerM: { x: 2, y: 2.86 } });
  });

  it('separates rotated footprints whose axis-aligned bounds overlap', () => {
    const offset = 0.86 / Math.sqrt(2);
    const result = fuse([{ ...wardrobe, angle: -Math.PI / 4 }],
      [{ ...bed, angleRad: Math.PI / 4, cx: 2 + offset, cy: 2 + offset }]);
    expect(result.pieces).toHaveLength(2);
    expect(result.pieces[1].angle).toBeCloseTo(-Math.PI / 4);
  });

  it('retains distinct narrow inserts inside the old duplicate radius', () => {
    const narrow = { ...bed, kind: 'storage', subtype: 'cabinet', blockName: 'CAB',
      widthM: 0.22, depthM: 0.6 };
    const result = fuse([], [narrow, { ...narrow, cx: 2.26 }]);
    expect(result.pieces).toHaveLength(2);
    expect(result.stats.recoveredCount).toBe(2);
  });

  it('keeps a competing label and footprint for review without double placement', () => {
    const conflict = { ...bed, cy: 2 };
    const result = fuse([wardrobe], [conflict, conflict]);
    expect(result.pieces).toHaveLength(1);
    expect(result.pieces[0]).toMatchObject({ ...wardrobe, cadConflicts: [{ blockName: 'BED_SINGLE' }] });
    expect(result.pieces[0].cadConflicts[0].outlineM).toHaveLength(4);
  });

  it.each([false, true])('prefers a compatible fixture and respects locks, reversed=%s', reverse => {
    const generic = { id: 'free', kind: 'fixture', subtype: 'generic', widthM: 2, depthM: 0.9, centerM: { x: 2, y: 2.1 } };
    const locked = { ...generic, id: 'manual', userLocked: true, centerM: wardrobe.centerM };
    const pieces = [locked, generic, wardrobe];
    const result = fuse(reverse ? pieces.reverse() : pieces, [{ ...bed, cy: 2 }]);
    expect(result.pieces.find(p => p.id === 'free').kind).toBe('bed');
    expect(result.pieces.find(p => p.id === 'manual')).toEqual(locked);
    const protectedResult = fuse([locked], [{ ...bed, cy: 2 }]);
    expect(protectedResult.pieces).toHaveLength(1);
    expect(protectedResult.pieces[0]).toMatchObject(locked);
  });
});
