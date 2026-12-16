import * as THREE from 'three';

export const FLOOR_OPTIONS = [
  { id: 'oak', label: 'Natural oak', colourHex: '#bc9d79', description: 'Matte oak boards, aligned fine grain, subtle plank variation and tight flush joints' },
  { id: 'carpet', label: 'Woven carpet', colourHex: '#858786', description: 'Warm grey low-pile contract carpet, fine woven loops and subtle quarter-turn tile shading' },
  { id: 'stone', label: 'Honed limestone', colourHex: '#c7bca9', description: 'Honed beige limestone, fine mineral flecks, tonal clouds, narrow matching joints and a soft satin sheen' },
  { id: 'model', label: 'As modelled', colourHex: '', description: '' },
] as const;
export type FloorFinish = typeof FLOOR_OPTIONS[number]['id'];
export function isFloorFinish(value: unknown): value is FloorFinish {
  return FLOOR_OPTIONS.some(f => f.id === value);
}

type Finish = Exclude<FloorFinish, 'model'> | 'ceiling';
const repeatM = 2.4;

/** Repeatable reference materials for the beauty pass. Fine relief comes from the
 * same map as the colour so that even a low-cost edit sees the grain and scale. */
function surfaceMap(finish: Finish) {
  const n = 512;
  const data = new Uint8Array(n * n * 4);
  const tone = finish === 'ceiling' ? '#ebe9e3' : FLOOR_OPTIONS.find(f => f.id === finish)!.colourHex;
  const base = [1, 3, 5].map(i => parseInt(tone.slice(i, i + 2), 16));
  const tau = Math.PI * 2;
  const wave = (t: number) => Math.sin(tau * t);
  let seed = 74389;
  const noise = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296) - 0.5;
  for (let y = 0; y < n; y++) {
    const v = y / n;
    for (let x = 0; x < n; x++) {
      const u = x / n;
      let level: number;
      if (finish === 'oak') {
        const board = Math.floor(v * 12);
        const along = (u * 2 + board * 0.381) % 1;
        const across = v * 12 - board;
        const grain = across + 0.028 * wave(u + board) + 0.009 * wave(3 * u + v * 4);
        level = 9 * wave(board * 0.37 + Math.floor(u * 2 + (board * 0.381) % 1) * 0.2)
          + 4 * wave(grain * 6) + 3 * wave(grain * 19) + 6 * noise();
        if (across < 0.022 || along < 0.003) level -= 19;
      } else if (finish === 'carpet') {
        const turn = (Math.floor(u * 4) + Math.floor(v * 4)) % 2;
        const thread = turn ? u : v;
        level = 24 * noise() + 5 * wave(192 * thread) + 4 * wave(57 * thread) + (turn ? 3 : -3);
      } else if (finish === 'stone') {
        const drift = 0.12 * wave(2 * u + v) + 0.06 * wave(u - 4 * v);
        level = 6 * wave(3 * u - 2 * v + drift) + 3 * wave(u + 7 * v + drift) + 10 * noise();
        if (x % 128 === 0 || y % 128 === 0) level -= 16;
      } else {
        // Soft reflected light and acoustic plaster, without suggesting fixtures.
        level = 6 * noise() + 5 * wave(u) * wave(v) + 2 * wave(u + v);
      }
      const i = (y * n + x) * 4;
      for (let c = 0; c < 3; c++) data[i + c] = Math.round(THREE.MathUtils.clamp(base[c] + level, 0, 255));
      data[i + 3] = 255;
    }
  }
  const map = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.generateMipmaps = true;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.anisotropy = 4;
  map.needsUpdate = true;
  return map;
}

export function captureCeilingMaterial(width: number, depth: number) {
  const map = surfaceMap('ceiling');
  map.repeat.set(width / repeatM, depth / repeatM);
  return new THREE.MeshStandardMaterial({
    map, roughness: 0.94, metalness: 0, side: THREE.DoubleSide,
    emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.47,
  });
}

/** Feather both contact passes to zero at their rectangular boundaries. */
export function contactShadowMap() {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / (size - 1) * 2 - 1, v = y / (size - 1) * 2 - 1;
    const i = (y * size + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = 255;
    data[i + 3] = Math.round(255 * Math.max(0, 1 - u * u - v * v) ** 2);
  }
  const map = new THREE.DataTexture(data, size, size);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export interface SurfaceNode {
  id: string;
  type: string;
  visible?: boolean;
  material?: unknown;
  materialPreset?: string;
  slots?: { surface?: unknown };
  metadata?: { manualSlabTreatment?: unknown };
}

/** Apply a floor finish only to the actual imported slab. Preserve its outline,
 * openings, elevation and transforms. Pascal's default imported floor is parquet. */
export function stageFloor(
  finish: FloorFinish,
  nodes: readonly SurfaceNode[],
  registry: ReadonlyMap<string, THREE.Object3D>,
  assignedSlabs: ReadonlySet<string>,
) {
  const swaps: { mesh: THREE.Mesh; geometry: THREE.BufferGeometry; material: THREE.Mesh['material'] }[] = [];
  let material: THREE.MeshStandardMaterial | undefined;
  const restore = () => {
    for (const item of swaps.splice(0)) {
      item.mesh.geometry.dispose();
      item.mesh.geometry = item.geometry;
      item.mesh.material = item.material;
    }
    material?.map?.dispose();
    material?.dispose();
    material = undefined;
  };
  const preset = FLOOR_OPTIONS.find(f => f.id === finish);
  if (!preset || finish === 'model') return { restore };
  try {
    for (const slab of nodes) {
      if (slab.type !== 'slab' || slab.visible === false || assignedSlabs.has(slab.id)
          || slab.metadata?.manualSlabTreatment || slab.material || slab.slots?.surface
          || (slab.materialPreset && slab.materialPreset !== 'parquet')) continue;
      const root = registry.get(slab.id);
      if (!root?.visible) continue;
      // Pascal 0.9 separates the top from its side trim. Older viewers expose
      // a single registered mesh. Never paint the hosted items or the sides.
      let mesh: THREE.Mesh | undefined;
      root.traverseVisible(child => {
        if ((child as THREE.Mesh).isMesh && child.userData.slotId === 'surface') mesh = child as THREE.Mesh;
      });
      if (!mesh && (root as THREE.Mesh).isMesh && !root.userData.slotId) mesh = root as THREE.Mesh;
      if (!mesh?.visible || !mesh.isMesh || Array.isArray(mesh.material) || !mesh.material.visible) continue;
      const position = mesh.geometry.getAttribute('position');
      if (!position?.count) continue;
      if (!material) {
        const map = surfaceMap(finish);
        material = new THREE.MeshStandardMaterial({
          map, bumpMap: map, bumpScale: finish === 'carpet' ? 0.014 : 0.006,
          roughness: finish === 'carpet' ? 0.96 : finish === 'stone' ? 0.5 : 0.68,
          metalness: 0, side: THREE.FrontSide,
        });
      }
      // World coordinates keep the pattern continuous across adjacent slabs.
      mesh.updateWorldMatrix(true, false);
      const uv = new Float32Array(position.count * 2);
      const p = new THREE.Vector3();
      for (let i = 0; i < position.count; i++) {
        p.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
        uv[i * 2] = p.x / repeatM;
        uv[i * 2 + 1] = p.z / repeatM;
      }
      const geometry = mesh.geometry.clone();
      geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      swaps.push({ mesh, geometry: mesh.geometry, material: mesh.material });
      mesh.geometry = geometry;
      mesh.material = material;
    }
    return { restore, preset: swaps.length ? preset : undefined };
  } catch (error) {
    restore();
    throw error;
  }
}
