import { describe, expect, it } from 'vitest';
import type { FabricationInstanceSpec, FabricationPartSpec } from 'design-build-export-services';
import { tryEditBoothPartInScript } from './booth-geometry-edit';
import { fitHybridEnvelope } from './hybrid-dimension-lock';

type Vec3 = [number, number, number];
function instance(id: string, min: Vec3, max: Vec3): FabricationInstanceSpec {
  return {
    instanceId: id, scriptTarget: id, baseName: id, partTag: id, materialCode: 'plaster', group: 'booth',
    bboxMinMm: min, bboxMaxMm: max, sizeMm: max.map((n,i) => n - min[i]!) as Vec3,
    supported: true, watertight: true,
  };
}
const floor = instance('floor_top', [-2000, -1500, 0], [2000, 1500, 90]);
const roof = instance('roof', [-2000, -1510, 90], [2010, 1500, 3100]);
const column = instance('pillar', [300, -100, 90], [500, 100, 3100]);
const manifest = { parts: [], instances: [floor, roof, column] };
const target = { W: 4010, D: 3010, H: 3100 };
const source = [
  'floor_top = box(4000,3000,90)',
  '_asset = load("canopy.glb") | remesh(voxel_size=24)',
  'roof = _asset | bisect(normal=(0,0,-1), offset=-90)',
  'pillar = cyl(100,3010) | move(400,0,90)',
].join('\n');

describe('Hybrid structural envelope after compilation', () => {
  it('maintains the floor datum, transports furniture and keeps a round post and independent mesh', () => {
    const furniture = [{ id: 'f', slug: 'chair', xMm: 5, yMm: -5, zMm: 90, yawDeg: 35, scale: 1 }];
    const result = fitHybridEnvelope(source, manifest, { W: 4210.5, D: 3010, H: 3401 }, 90, furniture);
    if (!result.ok) throw Error(result.error);
    expect(result.changed).toBe(true);
    expect(result.script).toContain('floor_top = box(4000,3000,90) | scale(1.05, 1, 1) | move(-5.25, 5, 0)');
    expect(result.script).toContain('offset=-90) | scale(1.05, 1, 1.1) | move(-5.25, 5, -9)');
    expect(result.script).toContain('move(400,0,90) | scale(1, 1, 1.1) | move(14.75, 5, -9)');
    expect(result.furniture).toEqual([{ ...furniture[0], xMm: 0, yMm: 0 }]);
    expect(furniture[0]!.xMm).toBe(5);
    expect(tryEditBoothPartInScript(result.script, 'roof', { moveMm: [150, 0, 0] }).ok).toBe(true);
  });

  it('never rounds away a significant correction on a large span or changes the cutter in place', () => {
    const original = 'frame = box(16000,1000,3000)\nbar = box(100,100,500) | cut(frame)';
    const parts = { parts: [], instances: [
      instance('frame', [-8000, -500, 0], [8000, 500, 3000]),
      instance('bar', [-100, -200, 90], [0, -100, 590]),
    ] };
    const result = fitHybridEnvelope(original, parts, { W: 15999.5, D: 1000, H: 3000 }, 90);
    if (!result.ok) throw Error(result.error);
    expect(result.script).toContain('scale(0.99996875, 1, 1)');
    expect(result.script).toContain('_saved_cut_0 = box(16000,1000,3000)\n');
    expect(result.script).toContain('cut(_saved_cut_0)');
  });

  it('does no work on a second pass or on negligible floating point noise', () => {
    expect(fitHybridEnvelope(source, manifest, { ...target, H: 3100.001 }, 90))
      .toEqual({ ok: true, changed: false, script: source, furniture: [] });
  });

  it('accepts individual legacy part bounds but never silently drops absent instances', () => {
    const parts = manifest.instances.map(p => ({
      ...p, name: p.scriptTarget, qty: 1,
    })) as unknown as FabricationPartSpec[];
    const altered = { ...target, H: 3401 };
    expect(fitHybridEnvelope(source, { parts }, altered, 90))
      .toEqual(fitHybridEnvelope(source, manifest, altered, 90));
    expect(fitHybridEnvelope(source, { parts, instances: [floor, roof] }, target, 90).ok).toBe(false);
    expect(fitHybridEnvelope(source.replace('pillar =', 'other ='), manifest, target, 90).ok).toBe(false);
  });

  it('rejects missing targets, grouped legacy rows, incomplete or invalid bounds', () => {
    const altered = { ...target, W: 4100 };
    expect(fitHybridEnvelope(source, { parts: [] }, altered, 90).ok).toBe(false);
    expect(fitHybridEnvelope(source, { parts: [{ ...floor, name: 'floor_top', qty: 2 } as unknown as FabricationPartSpec] }, altered, 90).ok).toBe(false);
    expect(fitHybridEnvelope(source, { parts: [], instances: [floor, { ...roof, bboxMaxMm: [1, Infinity, 3] }] }, altered, 90).ok).toBe(false);
    expect(fitHybridEnvelope(source, { parts: [], instances: [floor, { ...roof, scriptTarget: 'absent' }] }, altered, 90).ok).toBe(false);
  });
});
