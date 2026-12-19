import { describe, expect, it } from 'vitest';
import { fitFreeModel, packShapeOnlyGlb, pickFreeModel, scoreFreeModel, shapeOnlyGltf, type FreeModel } from './free-models';

const list = [
  { id: 'dining_table', name: 'Dining Table', categories: ['furniture', 'table'] },
  { id: 'dining_chair_02', name: 'Dining Chair 02', categories: ['furniture', 'seating'] },
  { id: 'drawer_cabinet', name: 'Drawer Cabinet', categories: ['furniture'] },
  { id: 'painted_wooden_bench', name: 'Painted Wooden Bench', categories: ['furniture', 'seating'] },
  { id: 'chinese_cabinet', name: 'Chinese Cabinet', categories: ['shelves', 'furniture'] },
  { id: 'adjustable_wrench', name: 'Adjustable Wrench', categories: ['tools'] },
];

describe('free models', () => {
  it('picks the model whose name says what the piece is', () => {
    expect(pickFreeModel(list, 'meeting-table')?.id).toBe('dining_table');
    expect(pickFreeModel(list, 'pedestal')?.id).toBe('drawer_cabinet');
    expect(pickFreeModel(list, 'bench')?.id).toBe('painted_wooden_bench');
    expect(pickFreeModel(list, 'cabinet')?.id).toBe('chinese_cabinet');
  });
  it('never gives a chair to a table or a table to a chair, nor anything outside furniture', () => {
    expect(scoreFreeModel({ id: 'dining_chair_02', name: 'Dining Chair 02', categories: ['furniture'] }, 'dining-table')).toBe(0);
    expect(scoreFreeModel({ id: 'dining_table', name: 'Dining Table', categories: ['furniture'] }, 'dining-chair')).toBe(0);
    expect(scoreFreeModel({ id: 'x', name: 'Table Saw', categories: ['tools'] }, 'dining-table')).toBe(0);
    expect(pickFreeModel(list, 'nonsense')).toBeNull();
  });
  it('keeps the shape with one neutral finish and points buffers at their absolute address', () => {
    const g = { asset: {}, images: [{}], textures: [{}], samplers: [{}], materials: [{}], meshes: [{ primitives: [{ attributes: {}, material: 0 }] }], buffers: [{ uri: 'x.bin', byteLength: 4 }] };
    const out = shapeOnlyGltf(g, 'https://dl.polyhaven.org/file/a/b/x.gltf');
    expect(out.images).toBeUndefined(); expect(out.textures).toBeUndefined();
    expect(out.materials).toHaveLength(1);
    expect(out.meshes[0].primitives[0].material).toBe(0);
    expect(out.buffers[0].uri).toBe('https://dl.polyhaven.org/file/a/b/x.bin');
  });
  it('sizes the model to the outline and keeps where it came from', () => {
    const m: FreeModel = { provider: 'Poly Haven', id: 'dining_table', name: 'Dining Table', license: 'CC0', authors: ['A'], pageUrl: 'https://polyhaven.com/a/dining_table', src: '/api/models/polyhaven/dining_table', dimensionsM: [2, 0.76, 1] };
    const { asset, rotationY } = fitFreeModel({ widthM: 2.4, depthM: 1.2, angle: 0 }, m);
    expect(asset.dimensions).toEqual([2.4, 0.76, 1.2]);
    expect(asset.scale).toEqual([1.2, 1, 1.2]);
    expect(rotationY).toBeCloseTo(0);
    // a tall chest found for a desk pedestal is cut down to the pedestal's height
    const chest: FreeModel = { ...m, id: 'drawer_cabinet', dimensionsM: [1.14, 1.88, 0.49] };
    const ped = fitFreeModel({ widthM: 0.42, depthM: 0.58, heightM: 0.6, angle: 0 }, chest);
    expect((ped.asset.dimensions as number[])[1]).toBeCloseTo(0.6, 2);
  });
  it('keeps the entire task chair proportional when the plan reports only seat height', () => {
    const model: FreeModel = { provider: 'Custom GLB', id: 'chair', name: 'Chair', license: 'custom-upload',
      authors: [], pageUrl: '/chair.glb', src: '/chair.glb', dimensionsM: [0.723, 1.021, 0.674] };
    const chair = { kind: 'seat', subtype: 'task-chair', widthM: 0.787, depthM: 0.627, heightM: 0.45, angle: 0 };
    const { asset } = fitFreeModel(chair, model);
    expect(asset.scale).toEqual([1.089, 1.089, 1.089]);
    expect(fitFreeModel({ ...chair, heightM: 1.021 }, model).asset.scale).toEqual([1, 1, 1]);
  });
  it('packs a valid self-contained GLB 2.0 binary with embedded BIN chunk and no external URI', () => {
    const g = { asset: { version: '2.0' }, images: [{}], textures: [{}], samplers: [{}], materials: [{}], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }], buffers: [{ uri: 'x.bin', byteLength: 5 }] };
    const glb = packShapeOnlyGlb(g, new Uint8Array([1, 2, 3, 4, 5]));
    const view = new DataView(glb.buffer);
    expect(view.getUint32(0, true)).toBe(0x46546C67); // glTF
    expect(view.getUint32(4, true)).toBe(2);
    expect(view.getUint32(8, true)).toBe(glb.byteLength);
    const jsonLen = view.getUint32(12, true);
    expect(view.getUint32(16, true)).toBe(0x4E4F534A); // JSON
    const parsed = JSON.parse(new TextDecoder().decode(glb.slice(20, 20 + jsonLen)).trim());
    expect(parsed.images).toBeUndefined();
    expect(parsed.buffers).toEqual([{ byteLength: 5 }]);
    expect(view.getUint32(20 + jsonLen + 4, true)).toBe(0x004E4942); // BIN\0
  });
});
