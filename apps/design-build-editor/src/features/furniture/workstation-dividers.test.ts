import { expect, it, vi } from 'vitest';
import { buildCustomFurnitureGroup, disposeObject3D } from './custom-model-builder';
import { resolveWorkstationDividers, workstationPanels } from './workstation-dividers';
import { computeSceneGeometricTakeoff } from '../boq/geometric-takeoff';

vi.mock('design-build-simplified-viewer-shell', () => ({ getPascalStores: vi.fn() }));

// Four rotated corner desks with a single CAD partition running between the two rows.
function fixture() {
  const point = (u: number, v: number) => ({
    x: 12 + u * 0.8 - v * 0.6, y: 9 + u * 0.6 + v * 0.8,
  });
  const pos = (u: number, v: number) => Object.values(point(u, v));
  const wall = {
    id: 'w', parentId: 'level', type: 'wall', start: pos(0, 0), end: pos(3.28, 0),
    height: 3, thickness: 0.05, metadata: { physicalWallId: 'cad-1' },
  };
  const nodes: Record<string, Record<string, unknown>> = { w: wall };
  const desks = [1, -1].flatMap(side => [0, 1].map(i => {
    const p = (u: number, v: number) => point(u + i * 1.64, side * (v + 0.025));
    const centerM = p(0.82, 0.82);
    const outlineM = [p(0, 0), p(1.64, 0), p(1.64, 0.72), p(0.7, 0.72), p(0.7, 1.64), p(0, 1.64)];
    const id = 'desk' + side + '-' + i;
    const model = buildCustomFurnitureGroup({
      v: 1, kind: 'desk', shape: 'l-shape', subtype: 'workstation-l-modern', centerM, outlineM,
      widthM: 1.64, depthM: 1.64, heightM: 1.1, angle: Math.atan2(0.6, 0.8), tertiaryTint: '#7d8b99',
    });
    const panels = workstationPanels(model, centerM);
    disposeObject3D(model);
    expect(panels).toHaveLength(2);
    nodes[id] = {
      id, type: 'item', parentId: 'level',
      metadata: { source: 'plan-furniture', pieceId: id, workstationPanels: panels },
    };
    return { id, kind: 'desk', subtype: 'workstation', centerM, outlineM };
  }));
  const apply = () => resolveWorkstationDividers(nodes, desks, 'level', (id, patch) => Object.assign(nodes[id], patch));
  return { nodes, apply, pos, desks };
}

it('uses the installed felt panels once and excludes the redundant CAD line from wall quantities', () => {
  const { nodes, apply } = fixture();
  apply();
  apply();
  expect(nodes.w).toMatchObject({ visible: false, metadata: { physicalWallId: 'cad-1', workstationDivider: true } });
  expect(computeSceneGeometricTakeoff(nodes)).toMatchObject({ wallsTotalCount: 0, solidWallLengthLm: 0 });
  // A different BOQ product without integral panels still needs the drawn screen.
  for (const item of Object.values(nodes)) if (item.type === 'item') delete (item.metadata as Record<string, unknown>).workstationPanels;
  apply();
  expect(nodes.w).toMatchObject({ visible: true, height: 1.1, material: { properties: { color: '#7d8b99', roughness: 0.9 } } });
});

it.each(['glass', 'perimeter', 'window', 'door', 'thick', 'manual finish', 'connected ends', 'offset desks', 'another level'])(
  'leaves a genuine wall alone with %s', reason => {
    const { nodes, apply, pos } = fixture();
    const w = nodes.w;
    const meta = w.metadata as Record<string, unknown>;
    if (reason === 'glass') meta.wallClassification = 'GLASS_PARTITION';
    if (reason === 'perimeter') meta.perimeter = true;
    if (reason === 'window' || reason === 'door') nodes.opening = { type: reason, parentId: w.id };
    if (reason === 'thick') w.thickness = 0.12;
    if (reason === 'manual finish') meta.manualWallTreatment = { surfaceMode: 'paint' };
    if (reason === 'connected ends') for (const u of [0, 3.28]) {
      nodes['struct' + u] = { type: 'wall', parentId: 'level', start: pos(u, -3), end: pos(u, 3), thickness: 0.15 };
    }
    if (reason === 'offset desks') Object.assign(w, { start: pos(0, 0.35), end: pos(3.28, 0.35) });
    if (reason === 'another level') w.parentId = 'elsewhere';
    const before = structuredClone(w);
    apply();
    expect(w).toEqual(before);
  },
);
