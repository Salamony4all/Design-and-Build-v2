import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshBasicMaterial } from 'three';
import { expect, it } from 'vitest';
import { auditPlacement } from './placement-audit';
import type { PlanFurniturePiece } from './plan-furniture';

const piece: PlanFurniturePiece = {
  id: 'a',
  typeId: 'desk',
  layer: 'FFE',
  family: 'furniture',
  kind: 'desk',
  shape: 'rect',
  widthM: 2,
  depthM: 1,
  heightM: 0.7,
  areaM2: 2,
  angle: 0,
  centerM: { x: 4, y: 3 },
  outlineM: [
    { x: 3, y: 2.5 },
    { x: 5, y: 2.5 },
    { x: 5, y: 3.5 },
    { x: 3, y: 3.5 },
  ],
};
const plan = { pieces: [piece] };
const node = { type: 'item', parentId: 'level', metadata: { pieceId: 'a', source: 'plan-furniture' } };
it('shows when a BOQ assignment still uses a generic library mesh', () => {
  const read = (productSpecificModel: boolean) =>
    auditPlacement(
      plan,
      {
        a: {
          ...node,
          metadata: {
            ...node.metadata,
            catalogId: 'office-desk',
            product: { brand: 'Maker', model: 'Desk 1', productSpecificModel },
          },
        },
      },
      new Map(),
    ).rows[0].model;
  expect(read(false)).toContain('Substitute · office-desk');
  expect(read(true)).toContain('Maker Desk 1 · Linked 3D model');
});
it('flags a round table even when both dimensions match the square in the drawing', () => {
  const table = new Group();
  table.position.set(4, 0, 3);
  table.add(new Mesh(new CylinderGeometry(1, 1, 0.5, 32), new MeshBasicMaterial()));
  const square = {
    ...piece,
    kind: 'table',
    depthM: 2,
    outlineM: piece.outlineM.map((p) => ({ x: p.x, y: 3 + (p.y - 3) * 2 })),
  };
  expect(auditPlacement({ pieces: [square] }, { a: node }, new Map([['a', table]])).rows[0].status).toBe('Shape');
});
function model(width = 2, x = 4) {
  const root = new Group(),
    geometry = new Group();
  geometry.add(new Mesh(new BoxGeometry(width, 0.7, 1), new MeshBasicMaterial()));
  root.add(geometry);
  root.position.set(x, 0, 3);
  return root;
}
it('measures visible geometry in plan coordinates, including swaps and a transformed level', () => {
  const level = new Group();
  level.position.set(9, 2, 6);
  level.rotation.y = 1.7;
  const desk = model();
  level.add(desk);
  const card = new Mesh(new BoxGeometry(20, 1, 1));
  card.userData.dbProductCardMesh = true;
  desk.children[0].add(card);
  const registry = new Map([
    ['level', level],
    ['model', desk],
  ]);
  const read = () => auditPlacement(plan, { model: node }, registry).rows[0];
  expect(read().status).toBe('Fits');
  desk.rotation.y = Math.PI / 2;
  expect(read().status).toBe('Rotation');
  desk.position.x += 0.6;
  expect(read().offset).toBeCloseTo(0.6);
  expect(read().status).toBe('Offset');
  desk.position.x = 4;
  desk.rotation.y = 0;
  desk.scale.x = 1.5;
  expect(read().status).toBe('Size');
  desk.userData.itemModelSettled = false;
  expect(read().status).toBe('Unverified');
});
it('keeps missing, placeholder, duplicate and unrelated objects separate', () => {
  expect(auditPlacement(plan, {}, new Map()).rows[0].status).toBe('Missing');
  const placeholder = new Group();
  placeholder.add(new Mesh(new BoxGeometry(2, 1, 1)));
  expect(auditPlacement(plan, { a: node }, new Map([['a', placeholder]])).rows[0].status).toBe('Unverified');
  const report = auditPlacement(
    plan,
    { a: node, b: node, c: { ...node, metadata: { ...node.metadata, pieceId: 'c' } }, d: { type: 'item' } },
    new Map(),
  );
  expect(report.extras).toBe(1);
  expect(report.rows[0].status).toBe('Duplicate');
});
it('checks modular bays against one source outline and notices a missing bay', () => {
  const bay = (i: number) => ({
    ...node,
    metadata: { ...node.metadata, parentPieceId: 'a', pieceId: 'bay' + i, tiledBayCount: 2, tiledBayIndex: i },
  });
  const registry = new Map([
    ['a', model(1, 3.5)],
    ['b', model(1, 4.5)],
  ]);
  expect(auditPlacement(plan, { a: bay(0), b: bay(1) }, registry).rows[0].status).toBe('Fits');
  expect(auditPlacement(plan, { b: bay(1) }, registry).rows[0].status).toBe('Incomplete');
});
