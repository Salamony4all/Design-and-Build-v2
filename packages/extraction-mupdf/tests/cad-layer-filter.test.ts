import { describe, expect, it } from 'vitest';
import {
  classifyArchitecturalLayer,
  extractOcgGlazingSegments,
  filterVectorsForStructuralExtraction,
  tagWallsFromOcgGlazing,
  type MuVector,
  type PurePhysicalWall,
} from '../src/index';

function mkVec(id: string, layer: string | undefined, a: [number, number], b: [number, number]): MuVector {
  const pts = [{ x: a[0], y: a[1] }, { x: b[0], y: b[1] }];
  return {
    id,
    operation: 'stroke-path',
    commands: [{ op: 'M', x: a[0], y: a[1] }, { op: 'L', x: b[0], y: b[1] }],
    points: pts,
    subpaths: [pts],
    bounds: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])],
    ...(layer !== undefined ? { layer } : {}),
  };
}

describe('Broad-use PDF OCG / CAD architectural layer classifier & filter', () => {
  it('classifies multilingual Title Block, MEP, RCP, Glazing, Wall, and protected layers accurately', () => {
    // Title block / border / non-plot
    expect(classifyArchitecturalLayer('A-TTLB')).toBe('titleBlock');
    expect(classifyArchitecturalLayer('Defpoints')).toBe('titleBlock');
    expect(classifyArchitecturalLayer('图签')).toBe('titleBlock');
    expect(classifyArchitecturalLayer('CAJETIN')).toBe('titleBlock');
    expect(classifyArchitecturalLayer('Schriftfeld')).toBe('titleBlock');

    // MEP services
    expect(classifyArchitecturalLayer('M-DUCT')).toBe('mep');
    expect(classifyArchitecturalLayer('E-POWR')).toBe('mep');
    expect(classifyArchitecturalLayer('HVAC_SUPPLY')).toBe('mep');
    expect(classifyArchitecturalLayer('FIRE_SPRINKLER')).toBe('mep');
    expect(classifyArchitecturalLayer('给水')).toBe('mep');

    // RCP / ceiling
    expect(classifyArchitecturalLayer('A-CLNG')).toBe('rcp');
    expect(classifyArchitecturalLayer('Reflected_Ceiling_Plan')).toBe('rcp');
    expect(classifyArchitecturalLayer('吊顶')).toBe('rcp');

    // Glazing
    expect(classifyArchitecturalLayer('A-WALL-GLAZ')).toBe('glazing');
    expect(classifyArchitecturalLayer('CURTAIN_WALL')).toBe('glazing');
    expect(classifyArchitecturalLayer('3T_GLASS')).toBe('glazing');
    expect(classifyArchitecturalLayer('玻璃')).toBe('glazing');

    // Architectural walls & protected layers
    expect(classifyArchitecturalLayer('A-WALL')).toBe('wall');
    expect(classifyArchitecturalLayer('剪力墙')).toBe('wall');
    // Protected architectural words must NEVER be misclassified as MEP
    expect(classifyArchitecturalLayer('M-WALL-PART')).toBe('wall');
    expect(classifyArchitecturalLayer('E-DOOR-ACCESS')).toBe('generic');
    expect(classifyArchitecturalLayer('0')).toBe('generic');
    expect(classifyArchitecturalLayer(undefined)).toBe('generic');
  });

  it('passes flattened PDFs (0 or 1 distinct layer) through completely untouched', () => {
    const flat: MuVector[] = [];
    for (let i = 0; i < 40; i++) flat.push(mkVec(`v${i}`, undefined, [0, i * 5], [100, i * 5]));
    const res = filterVectorsForStructuralExtraction(flat);
    expect(res.vectors).toBe(flat);
    expect(res.filteredLayers).toEqual([]);
    expect(res.filteredVectorCount).toBe(0);
  });

  it('strips pure Title Block, MEP, and RCP OCG layers while keeping architectural walls/doors/glazing', () => {
    const vecs: MuVector[] = [];
    for (let i = 0; i < 40; i++) vecs.push(mkVec(`w${i}`, 'A-WALL', [10, i * 5], [200, i * 5]));
    for (let i = 0; i < 10; i++) vecs.push(mkVec(`d${i}`, 'A-DOOR', [20, i * 5], [40, i * 5]));
    for (let i = 0; i < 6; i++) vecs.push(mkVec(`g${i}`, 'A-WALL-GLAZ', [50, i * 10], [150, i * 10]));
    for (let i = 0; i < 5; i++) vecs.push(mkVec(`tb${i}`, 'A-TTLB', [0, i * 2], [800, i * 2]));
    for (let i = 0; i < 8; i++) vecs.push(mkVec(`m${i}`, 'M-DUCT', [30, i * 8], [180, i * 8]));
    for (let i = 0; i < 6; i++) vecs.push(mkVec(`r${i}`, 'A-CLNG', [15, i * 12], [190, i * 12]));

    const res = filterVectorsForStructuralExtraction(vecs);
    expect(res.filteredLayers.sort()).toEqual(['A-CLNG', 'A-TTLB', 'M-DUCT']);
    expect(res.glazingLayers).toEqual(['A-WALL-GLAZ']);
    expect(res.filteredVectorCount).toBe(19);
    expect(res.vectors.length).toBe(56);
    expect(res.vectors.some((v) => v.layer === 'M-DUCT' || v.layer === 'A-CLNG' || v.layer === 'A-TTLB')).toBe(false);
    expect(res.vectors.some((v) => v.layer === 'A-WALL')).toBe(true);
  });

  it('aborts filtering via 35% share safety guard if a whole drawing was drafted on an MEP-named layer', () => {
    const vecs: MuVector[] = [];
    for (let i = 0; i < 50; i++) vecs.push(mkVec(`m${i}`, 'M-HVAC', [10, i * 5], [200, i * 5]));
    for (let i = 0; i < 10; i++) vecs.push(mkVec(`w${i}`, 'A-WALL', [10, i * 5], [100, i * 5]));

    const res = filterVectorsForStructuralExtraction(vecs);
    expect(res.filteredLayers).toEqual([]);
    expect(res.vectors.length).toBe(60);
  });

  it('tags thin walls aligned with PDF OCG glazing segments as glass while protecting thick solid poché walls', () => {
    const vecs: MuVector[] = [
      mkVec('g1', 'A-WALL-GLAZ', [100, 50], [300, 50]),
      mkVec('g2', 'A-WALL-GLAZ', [100, 200], [300, 200]),
    ];
    const segs = extractOcgGlazingSegments(vecs, ['A-WALL-GLAZ']);
    expect(segs.length).toBe(2);

    // Scale = 20 mm/pt -> 1 pt = 20 mm; 3 pt = 60 mm glass frame; 15 pt = 300 mm solid concrete wall
    const makeWall = (id: string, y: number, thickness: number, evidenceType: 'parallel-face' | 'filled-rect'): PurePhysicalWall => ({
      id,
      physicalWallId: id,
      evidenceType,
      sourceRootIds: [],
      sourceSubpathIds: [],
      sourceStrokeIds: [],
      centerline: { a: { x: 100, y }, b: { x: 300, y } },
      thickness,
      length: 200,
      orientation: 0,
      orientationRadians: 0,
      orientationClass: 'horizontal',
      confidence: 0.9,
      evidence: [],
      verdict: 'accepted',
      networkConnectivity: 2,
      perimeterContribution: false,
      genuinelyFloating: false,
      fusedCandidateIds: [id],
      evidenceTypes: [evidenceType],
      positiveEvidence: [],
      negativeEvidence: [],
    });

    const glassPart = makeWall('w_glass', 50, 3, 'parallel-face');
    const thickSolid = makeWall('w_solid', 200, 15, 'filled-rect');
    const marked = tagWallsFromOcgGlazing([glassPart, thickSolid], segs, 20);
    expect(marked).toBe(1);
    expect(glassPart.glass).toBe(true);
    expect(glassPart.glassSource).toBe('cad-layer');
    expect(glassPart.positiveEvidence).toContain('ocg-glazing-layer');
    expect(thickSolid.glass).toBeUndefined();
  });
});
