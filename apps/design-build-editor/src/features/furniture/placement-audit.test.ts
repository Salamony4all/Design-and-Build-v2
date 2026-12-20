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
  expect(auditPlacement({ pieces: [square] }, { a: node }, new Map([['a', table]])).rows[0].status).toBe(
    'Shape',
  );
});
function model(width = 2, x = 4) {
  const root = new Group(),
    geometry = new Group();
  geometry.add(new Mesh(new BoxGeometry(width, 0.7, 1), new MeshBasicMaterial()));
  root.add(geometry);
  root.position.set(x, 0, 3);
  return root;
}
it('assigns an enclosed shaft to just one face and reports contrary CAD evidence', () => {
  const polygon: [number, number][] = [
    [2, 2],
    [6, 2],
    [6, 4],
    [2, 4],
  ];
  const conflict = { ...piece, cadConflicts: [{ blockName: 'A_bed', subtype: 'bed' }] };
  const result = auditPlacement({ pieces: [conflict] }, { a: node }, new Map([['a', model()]]), [
    {
      levelId: 'level',
      polygon: [
        [0, 0],
        [10, 0],
        [10, 8],
        [0, 8],
      ],
      holes: [polygon],
    },
    { levelId: 'level', polygon },
  ]);
  expect(result.rows[0].roomChecked).toBe(true);
  expect(result.rows[0].conflicts).toEqual(['CAD suggests bed (A_bed)']);
  expect(result.verified).toBe(0);
});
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
    metadata: {
      ...node.metadata,
      parentPieceId: 'a',
      pieceId: 'bay' + i,
      tiledBayCount: 2,
      tiledBayIndex: i,
    },
  });
  const registry = new Map([
    ['a', model(1, 3.5)],
    ['b', model(1, 4.5)],
  ]);
  expect(auditPlacement(plan, { a: bay(0), b: bay(1) }, registry).rows[0].status).toBe('Fits');
  expect(auditPlacement(plan, { b: bay(1) }, registry).rows[0].status).toBe('Incomplete');
});

function desk(y = 0) {
  const root = new Group();
  root.position.set(4, y + 0.35, 3);
  const group = new Group();
  group.add(new Mesh(new BoxGeometry(2, 0.7, 1), new MeshBasicMaterial()));
  root.add(group);
  return root;
}
const face = {
  levelId: 'level',
  polygon: [
    [0, 0],
    [8, 0],
    [8, 8],
    [0, 8],
  ] as [number, number][],
};
it('distinguishes verified rooms from inferred faces and checks generated fronts independently', () => {
  const root = desk();
  const nodes = { a: { ...node, metadata: { ...node.metadata, geometrySpec: { facing: 0 } } } };
  const read = (room = face) =>
    auditPlacement({ pieces: [{ ...piece, facing: 0 }] }, nodes, new Map([['a', root]]), [room]);
  expect(read().verified).toBe(1);
  expect(read({ ...face, ...{ inferred: true } }).verified).toBe(0);
  expect(
    read({
      ...face,
      polygon: [
        [0, 0],
        [4.5, 0],
        [4.5, 8],
        [0, 8],
      ],
    }).rows[0].conflicts,
  ).toContain('Outside room');
  root.rotation.y = Math.PI;
  expect(read().rows[0]).toMatchObject({ status: 'Fits', conflicts: ['Facing'] });
});
it('permits flush contact and separates hinged sweep from wall and overhead items', () => {
  const wall = { type: 'wall', parentId: 'level', start: [0, 2.4], end: [8, 2.4], thickness: 0.2, height: 3 };
  const door = { type: 'door', parentId: 'wall', position: [4, 1, 0], width: 1, height: 2 };
  const read = (y = 0) =>
    auditPlacement(plan, { a: node, wall, door }, new Map([['a', desk(y)]])).rows[0].conflicts;
  expect(read()).toEqual(['Door swing door']);
  expect(read(2.2)).toEqual([]);
  Object.assign(door, { swingDirection: 'outward' });
  expect(read()).toEqual([]);
  wall.thickness = 0.4;
  expect(read()).toEqual(['Wall wall']);
});
it('reports only furniture sharing a level and height interval', () => {
  const b = { ...node, metadata: { ...node.metadata, pieceId: 'b' } };
  const read = (y: number) =>
    auditPlacement(
      { pieces: [piece, { ...piece, id: 'b' }] },
      { a: node, b },
      new Map([
        ['a', desk()],
        ['b', desk(y)],
      ]),
    ).rows[0].conflicts;
  expect(read(0)).toEqual(['Furniture b']);
  expect(read(1)).toEqual([]);
});
it('checks generated wardrobe leaf travel separately from its closed footprint', () => {
  const facing = Math.PI / 2;
  const a = { ...node, metadata: { ...node.metadata, geometrySpec: { subtype: 'wardrobe', facing } } };
  const column = { type: 'column', parentId: 'level', position: [4.7, 1.5, 3.7], width: 0.1, depth: 0.1 };
  const result = auditPlacement({ pieces: [{ ...piece, facing }] }, { a, column }, new Map([['a', desk()]]));
  expect(result.rows[0].conflicts).toEqual(['Wardrobe swing · Column column']);
});
