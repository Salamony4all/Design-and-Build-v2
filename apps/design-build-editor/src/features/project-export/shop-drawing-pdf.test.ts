import { describe, expect, it } from 'vitest';
import { buildShopDrawingDocument, writeShopDrawingsDxf } from 'design-build-export-services';
import {
  clipSegmentToPolygon,
  hatchSegmentsForLoop,
  renderShopDrawingsVectorPdfBlob,
} from './shop-drawing-pdf';
import {
  buildSettingsExportPayload,
  createDefaultProjectSettings,
  importSettingsFromJson,
  mergeBoqFlowSettings,
} from '../project-settings/project-settings-store';

const WALL = (id: string, x1: number, y1: number, x2: number, y2: number) => ({
  id,
  type: 'wall',
  start: [x1, y1],
  end: [x2, y2],
  thickness: 0.2,
  height: 3.2,
});

const FOUR_WALLS: Record<string, unknown> = {
  w_s: WALL('w_s', 0, 0, 12, 0),
  w_e: WALL('w_e', 12, 0, 12, -9),
  w_n: WALL('w_n', 12, -9, 0, -9),
  w_w: WALL('w_w', 0, -9, 0, 0),
  d_1: { id: 'd_1', type: 'door', parentId: 'w_s', t: 0.3, width: 1.0, height: 2.1 },
};

const rect = (x: number, y: number, w: number, h: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

describe('clipSegmentToPolygon', () => {
  const square = rect(0, 0, 100, 100);

  it('clips a crossing segment to the chord', () => {
    const r = clipSegmentToPolygon({ x: -10, y: 50 }, { x: 110, y: 50 }, square);
    expect(r).not.toBeNull();
    const xs = [r![0].x, r![1].x].sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(0, 6);
    expect(xs[1]).toBeCloseTo(100, 6);
    expect(r![0].y).toBeCloseTo(50, 6);
    expect(r![1].y).toBeCloseTo(50, 6);
  });

  it('clips a diagonal from a corner', () => {
    const r = clipSegmentToPolygon({ x: -10, y: -10 }, { x: 110, y: 110 }, square);
    expect(r).not.toBeNull();
    expect(r![0].x).toBeCloseTo(0, 6);
    expect(r![1].x).toBeCloseTo(100, 6);
    expect(r![1].y).toBeCloseTo(100, 6);
  });

  it('returns null when the segment misses', () => {
    expect(clipSegmentToPolygon({ x: -10, y: 500 }, { x: 110, y: 500 }, square)).toBeNull();
  });

  it('handles a clockwise loop the same as a counter-clockwise one', () => {
    const cw = [...square].reverse();
    const a = clipSegmentToPolygon({ x: -10, y: 50 }, { x: 110, y: 50 }, square);
    const b = clipSegmentToPolygon({ x: -10, y: 50 }, { x: 110, y: 50 }, cw);
    expect(b).not.toBeNull();
    expect(b![0].x).toBeCloseTo(a![0].x, 6);
    expect(b![1].x).toBeCloseTo(a![1].x, 6);
  });
});

describe('hatchSegmentsForLoop', () => {
  const loop = rect(0, 0, 160, 2.67);

  it('fills a long thin loop with parallel clipped lines', () => {
    const segs = hatchSegmentsForLoop(loop, 'ANSI31', 1, 45);
    expect(segs.length).toBeGreaterThan(100);
    for (const s of segs) {
      expect(s.a.x).toBeGreaterThanOrEqual(0);
      expect(s.b.x).toBeLessThanOrEqual(160 + 1e-6);
      expect(s.a.y).toBeGreaterThanOrEqual(-1e-9);
      expect(s.b.y).toBeLessThanOrEqual(2.67 + 1e-9);
    }
  });

  it('is independent of where the loop sits on the sheet', () => {
    const moved = loop.map((p) => ({ x: p.x + 130, y: p.y + 192.67 }));
    expect(hatchSegmentsForLoop(moved, 'ANSI31', 1, 45)).toHaveLength(hatchSegmentsForLoop(loop, 'ANSI31', 1, 45).length);
  });

  it('spawns two families for ANSI37', () => {
    const one = hatchSegmentsForLoop(loop, 'ANSI31', 1, 45).length;
    const both = hatchSegmentsForLoop(loop, 'ANSI37', 1, 45).length;
    expect(both).toBeGreaterThan(one * 1.8);
  });

  it('orients with the requested angle', () => {
    expect(hatchSegmentsForLoop(loop, 'ANSI31', 1, 90).length).toBeGreaterThan(159);
    const horiz = hatchSegmentsForLoop(loop, 'ANSI31', 1, 0);
    expect(horiz.length).toBeGreaterThan(2);
    for (const s of horiz) expect(Math.abs(s.a.y - s.b.y)).toBeLessThan(1e-9);
  });

  it('returns nothing for degenerate input', () => {
    expect(hatchSegmentsForLoop(loop.slice(0, 2), 'ANSI31', 1, 45)).toEqual([]);
    expect(hatchSegmentsForLoop(loop, 'ANSI31', 0, 45)).toEqual([]);
  });
});

describe('built-in PDF plotter', () => {
  const pdfText = async (nodes: Record<string, unknown>) => {
    const doc = buildShopDrawingDocument(nodes, { projectMeta: { projectName: 'Hatch Test' } });
    const blob = renderShopDrawingsVectorPdfBlob(doc);
    return Buffer.from(await blob.arrayBuffer()).toString('latin1');
  };

  it('draws pattern hatches as clipped lines, not a flat fill', async () => {
    const text = await pdfText(FOUR_WALLS);
    // The old code filled every non-solid hatch with this flat grey; the
    // viewport border uses the same RGB as a stroke, so only the fill
    // operator (lowercase rg) counts here.
    expect(text).not.toMatch(/0\.89 0\.91 0\.94 rg/);
    // Slate hatch stroke is present...
    expect(text).toMatch(/0\.39\d* 0\.45\d* 0\.55\d* RG/);
    // ...and there are many more line operators than an unfilled sheet has.
    const lineOps = (text.match(/\bl\b/g) ?? []).length;
    expect(lineOps).toBeGreaterThan(300);
  });

  it('still emits a multi-page A3 PDF with the same sheet count', async () => {
    const text = await pdfText(FOUR_WALLS);
    expect(text).toContain('%PDF-1.3');
    expect((text.match(/\/Type\s*\/Page[^s]/g) ?? []).length).toBeGreaterThanOrEqual(6);
  });

  it('stamps right-hand architectural side title block with Company Logo, Client Logo & BOQ v2 metadata', async () => {
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNQTX6tmvyaQVDJQlDJAgAfkAO9WxezRQAAAABJRU5ErkJggg==';
    const doc = buildShopDrawingDocument(FOUR_WALLS, {
      projectMeta: {
        projectName: 'Muscat VIP FBO Lounge',
        projectNumber: 'PRJ-2026-FBO-01',
        clientName: 'Oman Airports Management',
        company: 'Alshaya Enterprises LLC',
        companyWebsite: 'www.alshayaenterprises.com',
        contractor: 'Alshaya Contracting LLC',
        consultant: 'AECOM Middle East',
        locationZone: 'Muscat Intl Airport — Level 2',
        projectManager: 'Eng. Mohamed Zain',
        siteEngineer: 'Eng. Ahmed Al-Rashid',
        originatorName: 'Sarah Mansour',
        clientRepName: 'Khalid Al-Harthy',
        issueStatus: 'FOR CONSTRUCTION',
        revision: 'Rev 02',
        date: '2026-12-14',
        companyLogo: tinyPng,
        clientLogo: tinyPng,
        accentColor: '#1D4ED8',
      },
    });
    const blob = renderShopDrawingsVectorPdfBlob(doc);
    const text = Buffer.from(await blob.arrayBuffer()).toString('latin1');
    for (const needle of [
      'DESIGN & BUILD / PREPARED BY',
      'CLIENT / EMPLOYER',
      'PRJ-2026-FBO-01',
      'Alshaya Enterprises LLC',
      'Oman Airports Management',
      'Eng. Mohamed Zain',
      'FOR CONSTRUCTION',
      'REVISION DESCRIPTION',
      'DRAWING NUMBER',
      'Rev 02',
    ]) {
      expect(text).toContain(needle);
    }
    // Embedded raster XObjects for Company Logo + Client Logo
    expect(text).toContain('/Subtype /Image');
  });
});

describe('Project Settings store BOQ v2 import/export parity', () => {
  it('merges BOQ v2 project + brand payloads and round-trips JSON export/import cleanly', () => {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const merged = mergeBoqFlowSettings(createDefaultProjectSettings(), {
      brand: {
        company: 'Alshaya Enterprises LLC',
        website: 'www.alshayaenterprises.com',
        logo: png,
        logoWhite: png,
        logoIsLight: false,
        accentColor: '#1E40AF',
      },
      project: {
        projectName: 'VIP Airport Lounge',
        projectNumber: 'PRJ-99',
        clientName: 'Oman Airports',
        clientLogo: png,
        locationZone: 'Muscat Terminal 1',
        contractor: 'Alshaya Contracting',
        consultant: 'AECOM',
        includeConsultant: false,
        masReference: 'MAS-009',
        revision: 'Rev 03',
      },
    });
    expect(merged.company).toBe('Alshaya Enterprises LLC');
    expect(merged.companyLogo).toBe(png);
    expect(merged.clientLogo).toBe(png);
    expect(merged.includeConsultant).toBe(false);
    expect(merged.masReference).toBe('MAS-009');
    expect(merged.syncedFromBoqFlowAt).toBeTruthy();

    const json = buildSettingsExportPayload(merged);
    const reimported = importSettingsFromJson(json, createDefaultProjectSettings());
    expect(reimported.projectName).toBe('VIP Airport Lounge');
    expect(reimported.projectNumber).toBe('PRJ-99');
    expect(reimported.companyLogo).toBe(png);
    expect(reimported.clientLogo).toBe(png);
    expect(reimported.includeConsultant).toBe(false);
    expect(reimported.revision).toBe('Rev 03');
  });
});

describe('DXF dimension blocks', () => {
  it('gives every DIMENSION a resolvable geometry block', () => {
    const doc = buildShopDrawingDocument(FOUR_WALLS, { projectMeta: { projectName: 'DXF Blocks' } });
    const dxf = writeShopDrawingsDxf(doc);
    const lines = dxf.split('\n');
    const pairs: [string, string][] = [];
    for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1].trim()]);

    const blocks = new Set<string>();
    const dimBlocks: string[] = [];
    let section = '';
    for (let i = 0; i < pairs.length; i++) {
      const [code, value] = pairs[i]!;
      if (code === '0' && value === 'SECTION') {
        section = pairs[i + 1]![1];
        continue;
      }
      if (code === '0' && value === 'BLOCK' && section === 'BLOCKS') {
        // BLOCK name follows as 2, after the base point codes; the next 2 is the name.
        let j = i + 1;
        while (j < pairs.length && !(pairs[j]![0] === '2' && pairs[j - 1]![0] === '2')) j++;
        // The block name is the first 2 after AcDbBlockBegin.
        let k = i;
        while (k < pairs.length && !(pairs[k]![0] === '100' && pairs[k]![1] === 'AcDbBlockBegin')) k++;
        if (pairs[k + 1]?.[0] === '2') blocks.add(pairs[k + 1]![1]);
        continue;
      }
      if (code === '0' && value === 'DIMENSION' && section === 'ENTITIES') {
        let k = i;
        while (k < pairs.length && pairs[k]![0] !== '2') k++;
        if (pairs[k]?.[0] === '2') dimBlocks.push(pairs[k]![1]);
      }
    }

    expect(dimBlocks.length).toBeGreaterThan(0);
    for (const name of dimBlocks) {
      expect(blocks.has(name)).toBe(true);
      expect(name.startsWith('*D')).toBe(true);
    }
    // One anonymous block per dimension, and no dimension was skipped.
    expect(doc.modelEntities.filter((e) => e.kind === 'dimLinear').length).toBe(dimBlocks.length);
  });
});