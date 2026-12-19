// features/furniture/free-models.ts
// Free 3D models found on the web for pieces the built-in library has no model for. The
// plan fitter is also used for BOQ Flow product GLBs, so those keep their own source and
// licence metadata rather than being labelled as Poly Haven assets.

export interface FreeModel {
  provider: string;
  id: string;
  name: string;
  license: string;
  authors: string[];
  pageUrl: string;
  /** glTF with its shape only (textures removed, one neutral finish). */
  src: string;
  /** Natural size in metres [width, height, depth]. */
  dimensionsM: [number, number, number];
}

export interface FreeModelCandidate { id: string; name: string; categories: string[]; tags?: string[] }

/** Words to look for, best first, for each piece name the reader gives. */
export const FREE_MODEL_TERMS: Record<string, string[]> = {
  'meeting-table': ['dining table', 'table'],
  'dining-table': ['dining table', 'table'],
  'coffee-table': ['coffee table'],
  'side-table': ['nightstand', 'side table', 'console'],
  'bedside-table': ['nightstand'],
  desk: ['office desk', 'desk'],
  'l-desk': ['office desk', 'desk'],
  workstation: ['office desk', 'desk'],
  cabinet: ['cabinet', 'commode'],
  wardrobe: ['wardrobe', 'cabinet', 'commode'],
  credenza: ['console', 'commode', 'cabinet'],
  pedestal: ['drawer cabinet', 'drawer'],
  shelving: ['shelves', 'shelf'],
  bench: ['bench'],
  stool: ['stool'],
  'task-chair': ['office chair', 'arm chair'],
  'dining-chair': ['dining chair', 'chair'],
  chair: ['chair'],
  armchair: ['arm chair', 'armchair', 'lounge chair'],
  sofa: ['sofa'],
  'l-sofa': ['sofa'],
  plant: ['potted plant', 'plant'],
  'single-bed': ['bed'],
  'double-bed': ['bed'],
  'cooking-range': ['stove'],
};

const FURNITURE_CATS = new Set(['furniture', 'seating', 'table', 'shelves', 'bed', 'appliances', 'office', 'plants']);
const words = (s: string) => s.toLowerCase().replace(/[_-]+/g, ' ').replace(/\d+/g, ' ').replace(/\s+/g, ' ').trim();

/** Score of one model for a piece name; 0 when it is not a fit. */
export function scoreFreeModel(m: FreeModelCandidate, subtype: string): number {
  const terms = FREE_MODEL_TERMS[subtype];
  if (!terms) return 0;
  if (!m.categories.some((c) => FURNITURE_CATS.has(c.toLowerCase()))) return 0;
  const name = ` ${words(m.name || m.id)} `;
  const tags = ` ${(m.tags ?? []).map(words).join(' ')} `;
  let best = 0;
  terms.forEach((t, i) => {
    const rank = terms.length - i;
    if (name.includes(` ${t} `) || name.includes(` ${t.replace(/ /g, '')} `)) best = Math.max(best, 10 * rank);
    else if (t.split(' ').every((w) => name.includes(` ${w} `))) best = Math.max(best, 7 * rank);
    else if (tags.includes(` ${t} `)) best = Math.max(best, 3 * rank);
  });
  // chairs are not tables and tables are not chairs, whatever the tags say
  if (/table|desk|nightstand|console|cabinet|commode|shelf|shelves|bed|stove/.test(subtype + ' ' + terms.join(' ')) && /\b(chair|stool|sofa)\b/.test(name)) best = 0;
  if (/chair|stool|sofa/.test(subtype) && /\b(table|desk)\b/.test(name)) best = 0;
  return best;
}

export function pickFreeModel(list: FreeModelCandidate[], subtype: string): FreeModelCandidate | null {
  let top: FreeModelCandidate | null = null, topScore = 0;
  for (const m of list) {
    const s = scoreFreeModel(m, subtype);
    if (s > topScore || (s === topScore && s > 0 && top && m.id < top.id)) { top = m; topScore = s; }
  }
  return top;
}

/**
 * A glTF with its shape only: images, textures and samplers removed, every part given one
 * neutral finish, and buffers pointing at their absolute address.
 */
export function shapeOnlyGltf(gltf: any, baseUrl: string): any {
  const out = { ...gltf };
  delete out.images; delete out.textures; delete out.samplers;
  // one light, matte, neutral finish (as the built-in stand-ins); the render takes its look
  // from the product photo or the paint scheme, not from the model
  out.materials = [{ name: 'neutral', pbrMetallicRoughness: { baseColorFactor: [0.85, 0.83, 0.8, 1], metallicFactor: 0, roughnessFactor: 0.8 } }];
  out.meshes = (gltf.meshes ?? []).map((m: any) => ({ ...m, primitives: (m.primitives ?? []).map((p: any) => ({ ...p, material: 0 })) }));
  out.buffers = (gltf.buffers ?? []).map((b: any) => ({ ...b, uri: b.uri && !/^(data:|https?:)/.test(b.uri) ? new URL(b.uri, baseUrl).toString() : b.uri }));
  if (Array.isArray(out.extensionsUsed)) out.extensionsUsed = out.extensionsUsed.filter((e: string) => !/texture|material/i.test(e));
  if (Array.isArray(out.extensionsRequired)) out.extensionsRequired = out.extensionsRequired.filter((e: string) => !/texture|material/i.test(e));
  return out;
}

/**
 * Self-contained GLB 2.0 binary packer (neutral matte finish + inline BIN buffer, no external URLs)
 * so external 3D Viewers and CORS iframes load every furniture model from one `.glb` request.
 */
export function packShapeOnlyGlb(gltf: any, binBytes: Uint8Array): Uint8Array {
  const out = { ...gltf };
  delete out.images;
  delete out.textures;
  delete out.samplers;
  out.asset = { version: '2.0', ...(out.asset && typeof out.asset === 'object' ? out.asset : {}) };
  out.materials = [{ name: 'neutral', pbrMetallicRoughness: { baseColorFactor: [0.85, 0.83, 0.8, 1], metallicFactor: 0, roughnessFactor: 0.8 } }];
  out.meshes = (gltf?.meshes ?? []).map((m: any) => ({ ...m, primitives: (m.primitives ?? []).map((p: any) => ({ ...p, material: 0 })) }));
  out.buffers = [{ byteLength: binBytes.byteLength }];
  if (Array.isArray(out.extensionsUsed)) out.extensionsUsed = out.extensionsUsed.filter((e: string) => !/texture|material/i.test(e));
  if (Array.isArray(out.extensionsRequired)) out.extensionsRequired = out.extensionsRequired.filter((e: string) => !/texture|material/i.test(e));

  const jsonBytes = new TextEncoder().encode(JSON.stringify(out));
  const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
  const jsonChunkLen = jsonBytes.byteLength + jsonPad;
  const binPad = (4 - (binBytes.byteLength % 4)) % 4;
  const binChunkLen = binBytes.byteLength + binPad;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binChunkLen;

  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);
  view.setUint32(0, 0x46546C67, true); // 'glTF'
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);

  let offset = 12;
  view.setUint32(offset, jsonChunkLen, true);
  view.setUint32(offset + 4, 0x4E4F534A, true); // 'JSON'
  offset += 8;
  buf.set(jsonBytes, offset);
  for (let i = 0; i < jsonPad; i++) buf[offset + jsonBytes.byteLength + i] = 0x20;
  offset += jsonChunkLen;

  view.setUint32(offset, binChunkLen, true);
  view.setUint32(offset + 4, 0x004E4942, true); // 'BIN\0'
  offset += 8;
  buf.set(binBytes, offset);
  return buf;
}

/** Pieces the built-in library has no model for; they look for a free one. */
export const FREE_MODEL_GAPS = new Set(['meeting-table', 'cabinet', 'pedestal', 'bench']);

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** The model sized to the piece's outline and turned to its front, as an item asset. */
export function fitFreeModel(
  piece: { kind?: string; subtype?: string; widthM: number; depthM: number; heightM?: number; angle: number; facing?: number },
  model: FreeModel,
): { asset: Record<string, unknown>; rotationY: number } {
  const [natW, natH, natD] = model.dimensionsM;
  const swap = natD > natW * 1.15 && piece.widthM >= piece.depthM;
  // A plan's 450 mm seat height excludes the backrest. Keep individual chairs
  // proportional even when the symbol shows only the cushion or a tucked chair.
  const chair = piece.kind === 'seat' && (!piece.subtype || /chair|stool/.test(piece.subtype));
  const uniform = chair ? clamp(
    piece.heightM && piece.heightM > 0.65
      ? piece.heightM / Math.max(natH, 0.1)
      : Math.max(piece.widthM, piece.depthM) / Math.max(natW, natD, 0.1),
    0.85, 1.2,
  ) : undefined;
  const rw = uniform ?? clamp((swap ? piece.depthM : piece.widthM) / Math.max(natW, 0.1), 0.2, 3);
  const rd = uniform ?? clamp((swap ? piece.widthM : piece.depthM) / Math.max(natD, 0.1), 0.2, 3);
  const rh = uniform ?? (piece.heightM && piece.heightM > 0.2 ? clamp(piece.heightM / Math.max(natH, 0.1), 0.25, 2.5) : 1);
  const hasFacing = typeof piece.facing === 'number' && Number.isFinite(piece.facing);
  const rotationY = r3(hasFacing ? Math.PI / 2 - (piece.facing as number) : -piece.angle + (swap ? Math.PI / 2 : 0));
  return {
    rotationY,
    asset: {
      id: `free-${model.id}`,
      category: 'furniture',
      name: model.name,
      src: model.src,
      thumbnail: `https://cdn.polyhaven.com/asset_img/thumbs/${model.id}.png?width=256`,
      dimensions: [r3(natW * rw), r3(natH * rh), r3(natD * rd)],
      offset: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [r3(rw), r3(rh), r3(rd)],
    },
  };
}
