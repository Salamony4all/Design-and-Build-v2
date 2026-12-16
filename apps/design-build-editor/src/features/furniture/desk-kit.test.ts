import published from './published-models.json';
import { describe, expect, it } from 'vitest';
import { Box3, Vector3 } from 'three';
import { deskKit, novaParts, publishedAssembly } from './desk-kit';
import { buildCustomFurnitureGroup, recipeSignature } from './custom-model-builder';
import { buildWorkspaceLibraryRecipe, WORKSPACE_LIBRARY_BY_ID, resolveModernWorkstationSpec } from './workspace-library-catalog';

describe('bench sets', () => {
  it('publishes each assembly under its frame family and includes every NOVA A part', () => {
    for (const [key, path] of Object.entries(published)) {
      const family = key.match(/^nova-set-([A-Za-z]+)-/)?.[1];
      if (family) expect(path).toContain('/nova-' + family.toLowerCase() + '/');
    }
    for (const [code] of novaParts) expect(published).toHaveProperty(code);
  });
  it('keeps optional product codes out of JSON scene metadata when absent', () => {
    for (const name of ['NOVA O bench with side returns', 'NOVA U', 'DNA160-A']) {
      const kit = deskKit(name);
      expect(kit).toStrictEqual(JSON.parse(JSON.stringify(kit)));
    }
  });
  it('uses configured assemblies and leaves nonstandard CAD details intact', () => {
    for (const id of ['nova-set-U-6','nova-set-A-6','nova-set-O-3','nova-set-Wood-3','nova-service-left','nova-service-right']) {
      const recipe = buildWorkspaceLibraryRecipe(WORKSPACE_LIBRARY_BY_ID.get(id)!);
      const match = (r: typeof recipe) => publishedAssembly(r, r.widthM, r.depthM);
      expect(match(recipe)).toBe(id);
      expect(match({...recipe,hideMonitors:true})).toBeUndefined();
      expect(match({...recipe,widthM:2.65})).toBeUndefined();
      if (id === 'nova-set-U-6' || id.startsWith('nova-service'))
        expect(match({...recipe,kit:{...recipe.kit!,returnStyle:'flush'}})).toBe(id+'-flush');
    }
  });
  it('keeps the four chassis distinct and removes legacy L cubicles', () => {
    const keys = new Set<string>();
    for (const family of ['A','U','O','Wood']) {
      const recipe = buildWorkspaceLibraryRecipe(WORKSPACE_LIBRARY_BY_ID.get('nova-set-' + family + '-3')!);
      keys.add(recipeSignature(recipe));
      const group = buildCustomFurnitureGroup(recipe);
      expect(group.getObjectByName('frame-' + family)).toBeDefined();
      expect(group.getObjectsByProperty('name','mobile-pedestal')).toHaveLength(4);
      expect(group.getObjectsByProperty('name','flip-top')).toHaveLength(4);
      expect(group.getObjectByName('power-module')).toBeUndefined();
      const size = new Box3().setFromObject(group).getSize(new Vector3());
      expect(size.x).toBeLessThanOrEqual(3.21);
      expect(size.z).toBeLessThanOrEqual(1.65);
    }
    expect(keys.size).toBe(4);
    expect(WORKSPACE_LIBRARY_BY_ID.has('ws-cubicle-l-oak')).toBe(false);
    expect(WORKSPACE_LIBRARY_BY_ID.has('ws-cubicle-l-dark')).toBe(false);
    expect(new Set(novaParts.map(p => p[0])).size).toBe(106);
  });
  it('allows four individual returns inside the bench footprint', () => {
    const recipe = buildWorkspaceLibraryRecipe(WORKSPACE_LIBRARY_BY_ID.get('nova-set-O-6')!);
    const group = buildCustomFurnitureGroup(recipe);
    const cabinets = group.getObjectsByProperty('name','service-unit');
    expect(cabinets).toHaveLength(4);
    expect(group.getObjectByName('side-return')).toBeUndefined();
    expect(group.getObjectByName('mobile-pedestal')).toBeUndefined();
    for (const unit of cabinets) {
      const box = new Box3().setFromObject(unit);
      expect(box.max.y).toBeCloseTo(.57);
      expect(box.getSize(new Vector3()).x).toBeCloseTo(.35);
    }
    const flush = buildCustomFurnitureGroup({...recipe, kit: {...recipe.kit!,returnStyle:'flush'}});
    expect(flush.getObjectsByProperty('name','side-return')).toHaveLength(4);
    expect(new Box3().setFromObject(group).getSize(new Vector3()).z).toBeCloseTo(2.8,1);
  });
  it('matches a long CAD return ahead of a straight product and preserves accessories', () => {
    const desk = { id:'p',kind:'desk',shape:'l-shape',widthM:2.5,depthM:1.6,centerM:{x:0,y:0} };
    expect(resolveModernWorkstationSpec(desk, [], {id:'n',description:'Desk',qty:1,shape:'rect'})?.subtype).toBe('workstation-l-modern');
    const recipe = buildWorkspaceLibraryRecipe(WORKSPACE_LIBRARY_BY_ID.get('nova-service-left')!);
    const group = buildCustomFurnitureGroup(recipe);
    for (const name of ['modesty','service-unit','DQF-141','power-module']) expect(group.getObjectByName(name),name).toBeDefined();
    expect(group.getObjectByName('side-return')).toBeUndefined();
    const flush = buildCustomFurnitureGroup({...recipe,kit:{...recipe.kit!, returnStyle:'flush'}});
    expect(flush.getObjectByName('side-return')).toBeDefined();
    expect(flush.getObjectByName('DQF-141')).toBeUndefined();
    expect(deskKit('NOVA O without power').power).toBe(false);
    expect(deskKit('NOVA A DNA160-A').code).toBe('DNA160-A');
  });
});
