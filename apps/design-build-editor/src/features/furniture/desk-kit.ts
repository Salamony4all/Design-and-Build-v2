import { publishedModelUrl } from './published-models';
import * as THREE from 'three';
import type { CustomModelRecipe } from './custom-model-builder';
import data from './nova-a.json';

export const novaParts = data as [string, number, number, string][];
export type DeskKit = {
  family: 'A' | 'U' | 'O' | 'Wood';
  code?: string;
  power?: boolean;
  sidePanel?: boolean;
  returns?: boolean;
  returnStyle?: 'cabinet' | 'flush';
  service?: boolean;
  left?: boolean;
};

export function deskKit(text: string): DeskKit {
  const code = text.toUpperCase().match(/\bD[A-Z0-9]{5}-A\b/)?.[0];
  const family = text.match(/\bnova[\s-]*(wood|a|u|o)\b/i)?.[1].toUpperCase();
  return {
    family: family === 'WOOD' ? 'Wood' : family === 'U' || family === 'O' ? family : 'A',
    ...(code ? { code } : {}),
    power: /\b(power|electrification|socket|usb|outlet)\b/i.test(text) && !/\b(no|without) (power|electrification|sockets?)\b/i.test(text),
    returns: /\b(side returns?|bench(?:es)? with sides|service units?|side units?|side cabinets?|dqf[ -]?141)\b/i.test(text),
    returnStyle: /\b(flush|same[- ]level|same[- ]height)\b/i.test(text) ? 'flush' : 'cabinet',
    sidePanel: /side (screen|partition|panel)|privacy wing/i.test(text),
    service: /service unit|side unit|credenza/i.test(text),
    left: code ? code.startsWith('DNL') : /\bleft\b|\bLH\b/i.test(text),
  };
}

export function hasReturn(recipe?: CustomModelRecipe) {
  return !!recipe && (recipe.subtype === 'workstation-l-modern' || recipe.subtype === 'workstation-credenza' ||
    (recipe.subtype?.startsWith('workstation') && (recipe.kit?.returns || recipe.kit?.service)));
}

const cache = new Map<string, Promise<THREE.Group>>();
async function loadBase(code: string) {
  let model = cache.get(code);
  if (!model) {
    model = import('three/examples/jsm/loaders/GLTFLoader.js').then(async ({ GLTFLoader }) =>
      (await new GLTFLoader().loadAsync(publishedModelUrl(code))).scene);
    cache.set(code, model);
    model.catch(() => cache.delete(code));
  }
  return model;
}

// Only use a complete preset if its accessories and footprint match the drawing.
export function publishedAssembly(recipe: CustomModelRecipe, width: number, depth: number) {
  const kit = recipe.kit;
  if (!kit || recipe.hideMonitors || recipe.subParts?.length || recipe.outlineM.length > 4 ||
      (recipe.materialPreset && recipe.materialPreset !== 'wood')) return;
  const fits = (w: number, d: number) => Math.abs(width-w) < .012 && Math.abs(depth-d) < .012;
  const flush = kit.returnStyle === 'flush';
  if (kit.power || kit.sidePanel) {
    if (kit.power && kit.sidePanel && !kit.code && kit.family === 'A' &&
        recipe.subtype === 'workstation-l-modern' && fits(1.8,1.6))
      return 'nova-service-' + (kit.left ? 'left' : 'right') + (flush ? '-flush' : '');
    return;
  }
  if (recipe.subtype === 'workstation-l-modern' && kit.family === 'A' && !flush && fits(1.6,1.2)) {
    const id = kit.left ? 'DNL160-A' : 'DNR160-A';
    if (!kit.code || kit.code === id) return 'nova-' + id;
  }
  if (recipe.subtype === 'workstation' && hasReturn(recipe) && fits(3.2,2.8) && !kit.code &&
      (!flush || kit.family === 'U')) return 'nova-set-' + kit.family + '-6' + (flush ? '-flush' : '');
  if (hasReturn(recipe)) return;
  if (recipe.subtype === 'workstation' && fits(3.2,1.64)) {
    if (kit.family !== 'A' && !kit.code) return 'nova-set-' + kit.family + '-3';
    if (kit.family === 'A' && (!kit.code || kit.code === 'DNS322-A')) return 'nova-DNS322-A';
  }
  if (recipe.subtype === 'workstation-bay-single' && fits(1.6,.8) && kit.family === 'A' &&
      (!kit.code || kit.code === 'DNA160-A')) return 'nova-DNA160-A';
}

export async function fitNovaBase(root: THREE.Group, recipe: CustomModelRecipe) {
  const base = root.getObjectByName('desk-chassis');
  const holder = base?.parent;
  if (!base || !holder || !recipe.kit) return;
  const { width, depth } = base.userData;
  const assembly = publishedAssembly(recipe, width, depth);
  if (assembly) {
    try {
      const model = (await loadBase(assembly)).clone(true);
      // Preserve the CAD holder rotation, but the preset already includes any mirroring.
      model.traverse(node => {
        if (!(node instanceof THREE.Mesh)) return;
        node.geometry = node.geometry.clone();
        const material = node.material = node.material.clone();
        const hex = material.color.getHexString();
        if (hex === 'c6a478' && recipe.tint) material.color.set(recipe.tint);
        if (hex === '363b42' && recipe.accentTint) material.color.set(recipe.accentTint);
        if (hex === 'a69f93' && recipe.tertiaryTint) material.color.set(recipe.tertiaryTint);
      });
      holder.scale.x = 1;
      for (const child of holder.children) child.visible = false;
      holder.add(model);
      return assembly;
    } catch {
      // Fall back to a matching chassis or the already generated furniture.
    }
  }
  if (recipe.kit.family !== 'A') return;
  if (recipe.subtype === 'workstation-l-modern' && recipe.kit.returnStyle !== 'flush') return;
  const crescent = recipe.subtype === 'workstation-l-modern' && /^DN[LR]/.test(recipe.kit.code || '');
  if (recipe.kit.returns || recipe.kit.service || (!crescent && !['workstation','workstation-bay-single','workstation-linear'].includes(recipe.subtype ?? ''))) return;
  const code = recipe.kit.code;
  const part = novaParts.find(([id,w,d,desc]) =>
    (code ? id === code : /^(DNA160|DNA162|DNA164|DNS322|DNS323|DNS162|DNS163|DNS32A|D2S160)-A$/.test(id)) &&
    (crescent || !/crescent|supplementary|return table|end desk/i.test(desc)) &&
    Math.abs(width - w/1000) < .012 && Math.abs(depth - d/1000) < .012);
  if (!part) return;
  try {
    const model = (await loadBase(part[0])).clone(true);
    model.name = part[0];
    if (crescent && recipe.kit.left) model.scale.x = -1;
    model.scale.set(model.scale.x*width*1000/part[1],1,depth*1000/part[2]);
    model.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return;
      node.geometry = node.geometry.clone();
      node.material = node.material.clone();
      node.material.color.set(node.material.name === 'Top' ? recipe.tint || '#c9ac86' : recipe.accentTint || '#373b3f');
    });
    holder.add(model);
    base.visible = false;
    return part[0];
  } catch {
    // Keep the procedural chassis if Storage is unavailable.
    return;
  }
}
