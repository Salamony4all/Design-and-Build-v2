import { describe, expect, it } from 'vitest';
import {
  buildProjectCuttingList,
  extractFabricationManifestFromSculta,
  type ScultaCompilePartPayload,
  type ScultaRawContact,
} from '../src/shop-drawings/cutting-list';

function panel(name: string, z: number, x = 0, y = 250): ScultaCompilePartPayload {
  return {
    name,
    invariants: {
      bbox_min: [x, y, z], bbox_max: [x + 800, y + 400, z + 18],
      size: [800, 400, 18], volume: 800 * 400 * 18, surface_area: 683200,
      watertight: true, non_manifold_edges: 0, verts: 8, faces: 12,
    },
  };
}

function manifest(
  parts: ScultaCompilePartPayload[], contacts: ScultaRawContact[] = [], sourceScript = '',
  category: 'booth' | 'wall-addon' = 'booth',
) {
  return extractFabricationManifestFromSculta({
    assemblyId: 'unit', name: 'Fixture', sourceEngine: 'sculta-worker',
    category, parts, contacts, sourceScript,
  });
}

const flush = (a: string, b: string): ScultaRawContact => ({ a, b, kind: 'FlushContact', min_distance: 0 });

describe('physical instance audit', () => {
  it('groups identical cuts without losing the disconnected roof or either edit target after reload', () => {
    const m = manifest([panel('rib_0', 0), panel('rib_1', 2800)]);
    expect(m.parts).toHaveLength(1);
    expect(m.parts[0]).toMatchObject({ qty: 2, partTag: 'P01' });
    expect(m.instances).toMatchObject([
      { instanceId: 'rib_0', scriptTarget: 'rib_0', partTag: 'P01', supported: true, bboxMinMm: [0, 250, 0] },
      { instanceId: 'rib_1', scriptTarget: 'rib_1', partTag: 'P01', supported: false, bboxMinMm: [0, 250, 2800] },
    ]);
    expect(m.verified).toBe(false);
    const saved = JSON.parse(JSON.stringify(m));
    const report = buildProjectCuttingList([saved]);
    expect(report.assemblies[0]).toMatchObject({ verified: false, unsupportedParts: ['rib_1'] });
    expect(report.assemblies[0]!.warnings.join(' ')).toMatch(/floating part rib_1/);
    expect(report.totalParts).toBe(2);
  });

  it('does not treat one part, a 10 mm air gap, a near-gap, or overlapping curved bounds as a support', () => {
    expect(manifest([panel('roof', 2800)]).verified).toBe(false);
    expect(manifest([panel('deck', 0), panel('roof', 28)]).unsupportedParts).toEqual(['roof']);
    expect(manifest([panel('deck', 0), panel('roof', 19)], [
      { a: 'deck', b: 'roof', kind: 'NearGap', min_distance: 1 },
    ]).unsupportedParts).toEqual(['roof']);
    const arch = panel('arch', 0);
    arch.invariants.bbox_max[2] = 3000;
    arch.invariants.size[2] = 3000;
    expect(manifest([arch, panel('insert', 2500)]).unsupportedParts).toEqual(['insert']);
  });

  it('grounds exact box faces and propagates real CAD contacts from explicit suspension only', () => {
    const stack = manifest([panel('deck', 0), panel('lower', 18), panel('upper', 36)]);
    expect(stack.instances!.every(i => i.supported)).toBe(true);
    const elevated = [panel('frame', 2800), panel('roof', 2818)];
    const contacts = [flush('frame', 'roof')];
    expect(manifest(elevated, contacts, '# @part frame | support=none').unsupportedParts).toEqual(['frame', 'roof']);
    const hung = manifest(elevated, contacts, '# @part frame | support=suspended');
    expect(hung.verified).toBe(true);
    expect(hung.instances).toMatchObject([
      { supportReason: 'annotated:suspended' }, { supportReason: 'contact-path' },
    ]);
  });

  it('requires a supported backing even for a medallion and accepts real wall and branch contact', () => {
    const parts = [
      panel('medallion_disk', 800, 0, -400), panel('branch_0', 800, 0, -800), panel('leaf_0', 800, 0, -1200),
    ];
    const contacts = [flush('medallion_disk', 'branch_0'), flush('branch_0', 'leaf_0')];
    expect(manifest(parts, contacts, '', 'wall-addon').verified).toBe(true);
    expect(manifest(parts, contacts.slice(0, 1), '', 'wall-addon').unsupportedParts).toEqual(['leaf_0']);
    const floatingDisk = panel('medallion_disk', 800, 0, -420);
    expect(manifest([floatingDisk, ...parts.slice(1)], contacts, '', 'wall-addon').unsupportedParts)
      .toEqual(['medallion_disk', 'branch_0', 'leaf_0']);
  });

  it('keeps repeated raw names distinct and refuses to invent support paths from ambiguous contacts', () => {
    const m = manifest([panel('floor', 0), panel('rib', 18), panel('rib', 2800)], [flush('floor', 'rib')]);
    expect(m.instances!.map(p => p.instanceId)).toEqual(['floor', 'rib', 'rib#2']);
    expect(m.unsupportedParts).toContain('rib#2');
    expect(m.verified).toBe(false);
  });

  it('reconciles saved instance failures even if legacy summary flags were lost', () => {
    const m = manifest([panel('floor', 0), panel('roof', 2800)]);
    const saved = { ...m, verified: true, warnings: [], unsupportedParts: undefined };
    const asm = buildProjectCuttingList([saved]).assemblies[0]!;
    expect(asm.verified).toBe(false);
    expect(asm.unsupportedParts).toEqual(['roof']);
    expect(asm.warnings.join(' ')).toMatch(/roof/);
  });

  it('checks per-design cuts against actual physical instances before multiplying placements', () => {
    const m = { ...manifest([panel('rib_0', 0), panel('rib_1', 0, 1000)]), placementCount: 3 };
    const report = buildProjectCuttingList([m]);
    expect(report.totalParts).toBe(6);
    expect(report.assemblies[0]!.verified).toBe(true);
    expect(m.parts[0]!.qty).toBe(2);
    const undercount = buildProjectCuttingList([{ ...m, parts: [{ ...m.parts[0]!, qty: 1 }] }]);
    expect(undercount.assemblies[0]!.warnings.join(' ')).toMatch(/quantity mismatch/);
    expect(undercount.assemblies[0]!.verified).toBe(false);
    const duplicate = buildProjectCuttingList([{ ...m, instances: [m.instances![0]!, m.instances![0]!] }]);
    expect(duplicate.assemblies[0]!.warnings.join(' ')).toMatch(/Duplicate physical part ID/);
    expect(duplicate.assemblies[0]!.verified).toBe(false);
  });
});
