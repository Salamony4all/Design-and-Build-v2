import { specialistLayout } from './specialist-layout';
import { meetingLayout } from './meeting-tables';
import { clearMeetingChairs } from './meeting-clearance';
import { deskKit, fitNovaBase, hasReturn } from './desk-kit';
// features/furniture/plan-furniture.ts
// Furniture read from geometric drawing layers or normalized AI candidates becomes
// Pascal items. Each piece is a simple stand-in built from its own traced footprint,
// so the 3D space is furnished exactly where and as big as the plan draws it: seats
// and sofas as upholstered blocks, tables as a top on a stem, plants as a pot and
// foliage, screens as a panel. A piece whose front the drawing shows (facing) gets
// it in 3D too: a raised back on seats and sofas, a headboard on beds, a modesty
// panel and end panels on desks, so it reads the right way round in the model and in
// renders. Products chosen in BOQ Flow are then attached to the pieces they match
// (name, brand, model, picture) and tinted per product.

import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { ItemNode } from '@pascal-app/core';
import type { AnyNode } from '@pascal-app/core';
import { getPascalStores } from 'design-build-simplified-viewer-shell';
import { uid } from '@/harness/ai-scene-install/helpers';
import { matchProducts, productHeight, type MatchProduct, type MatchResult } from './match-products';
import { PRODUCT_COLOURS, productLabel, setProductRefs, type ProductColour } from './product-refs';
import {
  PAD_TOP_M,
  buildCustomFurnitureGroup,
  disposeObject3D,
  recipeSignature,
  type CustomModelRecipe,
  type CustomModelSubPart,
  type MaterialFinishPreset,
} from './custom-model-builder';
import { disposeProductCutouts, hasProductPhoto, loadProductCutouts } from './product-cards';
import { resolvePascalCatalogAsset } from './pascal-catalog-map';
import {
  fitCommercialGlbEntry,
  planCommercialModularBays,
  resolveCommercialEntryFromGlbUrl,
  resolveCommercialGlbAsset,
} from './commercial-glb-catalog';
import { FREE_MODEL_GAPS, fitFreeModel, type FreeModel } from './free-models';
import {
  resolveModernWorkstationSpec,
  type ModernWorkstationSpec,
} from './workspace-library-catalog';
export { resolveModernWorkstationSpec, type ModernWorkstationSpec };
import { resolveWorkstationDividers, workstationPanels } from './workstation-dividers';
import { applyRoomPaintScheme } from '../paint/apply-paint-scheme';
import { BACK, SIDE, depthAlong, edgeBands } from './stand-in-bands';
import {
  applyArchitecturalFeaturesToScene,
  installDefaultArchitecturalFeatures,
  type ArchitecturalZoneInput,
} from './architectural-features';

export interface PlanFurniturePiece {
  libraryModelId?: string;
  rowPathM?: {x:number; y:number}[];
  id: string;
  typeId: string;
  layer: string;
  family: string;
  kind: string;
  subtype?: string;
  room?: string;
  roomId?: string;
  roomLabel?: string;
  sourceMode?: 'layer' | 'broad';
  confidence?: number;
  clusterCount?: number;
  customModel?: boolean;
  shape: string;
  widthM: number;
  depthM: number;
  heightM: number;
  areaM2: number;
  angle: number;
  label?: string;
  /**
   * Which way the piece faces, from its back to its front, as an angle in the plan
   * frame (x, y = Pascal z): the open side of a seat or sofa, the user's side of a
   * desk, the foot of a bed. Absent where the drawing does not tell.
   */
  facing?: number;
  /** Source of the front direction, including measured cupboard door swings. */
  facingBy?: string;
  cadConflicts?: {blockName:string; subtype:string}[];
  /** Pascal plan metres: x, and y = Pascal z. */
  centerM: { x: number; y: number };
  outlineM: { x: number; y: number }[];
  subParts?: CustomModelSubPart[];
}

export type PlanArchitecturalZone = ArchitecturalZoneInput;

export interface PlanFurniture {
  pieces: PlanFurniturePiece[];
  types?: { id: string; kind: string; subtype?: string; sourceMode?: 'layer' | 'broad'; customModel?: boolean; shape: string; widthM: number; depthM: number; count: number }[];
  zones?: PlanArchitecturalZone[];
  layers?: string[];
}

type AiPlanFurnitureInput = {
  furniture?: Array<{
    id: string;
    familyId: string;
    positionM: { x: number; y: number };
    rotationDeg: number;
    widthM: number;
    depthM: number;
    heightM: number;
    provenance?: { confidence?: number };
  }>;
  furnitureFamilies?: Array<{ familyId: string; label: string; defaultHeightM?: number; category?: string }>;
  providerEvidence?: Record<string, unknown>;
};

function aiPieceKind(text: string, category = ''): string {
  const t = `${text} ${category}`.toLowerCase();
  const c = category.toLowerCase();
  if (/\b(phone[- ]?booth|focus[- ]?pod|meeting[- ]?pod)\b/.test(t)) return 'joinery';
  if (/\b(sofas?|settees?|couches?|loveseats?|benches|bench|banquettes?|booths?|chaises?)\b/.test(t)) return 'sofa';
  if (/\b(chairs?|seats?|stools?|armchairs?|poufs?|ottomans?|recliners?)\b/.test(t)) return 'seat';
  if (/\b(side[- ]?table|coffee table|occasional table)\b/.test(t)) return 'side-table';
  if (/\b(tables?|desks?|workstations?|cubicles?|counters?|reception)\b/.test(t)) return /\b(desks?|workstations?|cubicles?|counters?|reception)\b/.test(t) ? 'desk' : 'table';
  if (/\b(beds?|bunks?|headboards?)\b/.test(t)) return 'bed';
  if (/\b(cabinet|credenza|sideboard|shelf|shelving|rack|wardrobe|locker|cupboard|drawer|filing|archive|storage)\b/.test(t)) return 'storage';
  if (/\b(plant|planter|tree|greenery)\b/.test(t)) return 'plant';
  if (/\b(screen|display|monitor|television|whiteboard|wall art|artwork)\b/.test(t)) return 'screen';
  if (/\b(wc|toilets?|basins?|urinals?|showers?|baths?|vanities|sanitary)\b/.test(t)) return 'sanitary';
  if (/\b(equipment|appliance|fridge|refrigerator|oven|printer|copier)\b/.test(t)) return 'equipment';
  if (/\b(joinery|millwork|kiosk|island|built[- ]in)\b/.test(t)) return 'joinery';
  if (c === 'bed') return 'bed';
  if (c === 'sanitary') return 'sanitary';
  if (c === 'seating') return 'seat';
  if (c === 'storage') return 'storage';
  if (c === 'appliance') return 'equipment';
  return 'unknown';
}

function aiPieceSubtype(text: string): string | undefined {
  const t = text.toLowerCase().replace(/[_-]+/g, ' ');
  if (/\bretail kiosk\b/.test(t)) return 'retail-kiosk';
  if (/\bphone booth|focus pod\b/.test(t)) return 'phone-booth';
  if (/\bmeeting pod|huddle pod\b/.test(t)) return 'meeting-pod';
  if (/\breception (counter|desk)\b/.test(t)) return 'reception-counter';
  if (/\b(pantry|refreshment|bar) counter\b/.test(t)) return 'bar-counter';
  if (/\bkitchen counter\b/.test(t)) return 'kitchen-counter';
  if (/\b(l desk|corner desk|corner cubicle)\b/.test(t)) return 'l-desk';
  if (/\b(workstation|cubicle|desk cluster|bench desk)\b/.test(t)) return 'workstation';
  if (/\b(executive desk|office desk|desk)\b/.test(t)) return 'desk';
  if (/\b(island|kitchen island)\b/.test(t)) return 'island';
  if (/\bslat screen\b/.test(t)) return 'slat-screen';
  if (/\bbooth\b/.test(t)) return 'booth';
  if (/\bbanquette\b/.test(t)) return 'banquette';
  if (/\bl sofa\b/.test(t)) return 'l-sofa';
  if (/\b(wc|toilets?)\b/.test(t)) return 'wc';
  if (/\b(basins?|lavatories|vanities)\b/.test(t)) return 'basin';
  if (/\bshowers?\b/.test(t)) return 'shower';
  if (/\bbathtub|bath tub\b/.test(t)) return 'bathtub';
  if (/\burinal\b/.test(t)) return 'urinal';
  if (/\b(task|office|operator|staff|conference) chair\b/.test(t)) return 'task-chair';
  if (/\b(visitor|guest|cantilever) chair\b/.test(t)) return 'visitor-chair';
  if (/\b(dining|meeting|cafe) chair\b/.test(t)) return 'dining-chair';
  if (/\barmchair|lounge chair|recliner\b/.test(t)) return 'armchair';
  if (/\b(bar )?stool\b/.test(t)) return 'stool';
  if (/\bcoffee table\b/.test(t)) return 'coffee-table';
  if (/\b(meeting|conference|boardroom) table\b/.test(t)) return 'meeting-table';
  if (/\b(dining|canteen|cafe) table\b/.test(t)) return 'dining-table';
  if (/\bside table\b/.test(t)) return 'side-table';
  if (/\b(wardrobe|closet|armoire)\b/.test(t)) return 'wardrobe';
  if (/\bcredenza|sideboard\b/.test(t)) return 'credenza';
  if (/\bfiling cabinet|pedestal\b/.test(t)) return 'pedestal';
  if (/\b(server|lan) (rack|cabinet)\b|\bserver rack\b/.test(t)) return 'server-rack';
  if (/\b(archive|store|storage) rack\b/.test(t)) return 'storage-rack';
  if (/\b(shelf|shelving|bookcase|rack)\b/.test(t)) return 'shelving';
  if (/\b(single|twin) bed\b/.test(t)) return 'single-bed';
  if (/\b(double|queen|king) bed\b/.test(t)) return 'double-bed';
  if (/\bsofa|settee|couch\b/.test(t)) return 'sofa';
  if (/\b(printer|copier|photocopier|mfp|scanner)\b/.test(t)) return 'printer';
  if (/\bshredder\b/.test(t)) return 'shredder';
  if (/\b(tv|television|tv screen|display screen)\b/.test(t)) return 'tv';
  if (/\bwhiteboard\b/.test(t)) return 'whiteboard';
  if (/\bprojector\b/.test(t)) return 'projector';
  if (/\b(fridge|refrigerator)\b/.test(t)) return 'refrigeration';
  if (/\bmicrowave\b/.test(t)) return 'microwave';
  if (/\b(coffee|espresso) (machine|maker)\b/.test(t)) return 'coffee-machine';
  if (/\b(fire extinguisher|extinguisher)\b/.test(t)) return 'fire-extinguisher';
  if (/\b(waste bin|trash bin|trash can|dustbin)\b/.test(t)) return 'trash-bin';
  if (/\bplant|planter\b/.test(t)) return 'plant';
  if (/\bscreen|partition\b/.test(t)) return 'screen';
  return undefined;
}

function aiZoneForPoint(evidence: Record<string, unknown> | undefined, x: number, y: number): string | undefined {
  const zones = Array.isArray(evidence?.zones) ? evidence.zones as Array<Record<string, unknown>> : [];
  for (const zone of zones) {
    const boundary = Array.isArray(zone.boundary) ? zone.boundary as unknown[] : [];
    const points = boundary.map((p) => Array.isArray(p) && p.length >= 2 ? [Number(p[0]), Number(p[1])] as const : null)
      .filter((p): p is readonly [number, number] => !!p && Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (points.length < 3) continue;
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [xi, yi] = points[i];
      const [xj, yj] = points[j];
      if (((yi > y) !== (yj > y)) && x < ((xj - xi) * (y - yi)) / ((yj - yi) || Number.EPSILON) + xi) inside = !inside;
    }
    if (inside) {
      const name = typeof zone.name === 'string' ? zone.name.trim() : '';
      return /\b(w\.?c\.?|toilets?|restrooms?|washrooms?|bathrooms?|lavatories?)\b/i.test(name) ? 'wc' : (name || undefined);
    }
  }
  return undefined;
}

/** Convert image-model furniture records into the same spatial contract used by the geometric BOQ path. */
export function planFurnitureFromAi(result: AiPlanFurnitureInput): PlanFurniture {
  const families = new Map((result.furnitureFamilies ?? []).map((f) => [f.familyId, f]));
  const evidence = result.providerEvidence;
  const pieces: PlanFurniturePiece[] = [];
  for (const item of result.furniture ?? []) {
    const familyId = String(item.familyId ?? 'catalog:unknown');
    const family = families.get(familyId);
    const familySlug = familyId.replace(/^catalog:/, '').replace(/[^a-z0-9-]/gi, '-').toLowerCase() || 'unknown';
    const label = family?.label || familySlug.replace(/-/g, ' ');
    const semanticText = `${familySlug} ${label}`;
    const widthM = Number(item.widthM);
    const depthM = Number(item.depthM);
    const heightM = Number(item.heightM ?? family?.defaultHeightM ?? 0.8);
    const x = Number(item.positionM?.x);
    const y = Number(item.positionM?.y);
    const angle = (Number(item.rotationDeg) || 0) * Math.PI / 180;
    if (![widthM, depthM, heightM, x, y, angle].every(Number.isFinite) || widthM <= 0 || depthM <= 0 || heightM <= 0 || widthM > 20 || depthM > 20 || heightM > 8) continue;

    const kind = aiPieceKind(semanticText, family?.category);
    const subtype = aiPieceSubtype(semanticText);
    const room = aiZoneForPoint(evidence, x, y);
    const shape = /\b(round|circular|oval)\b/i.test(semanticText) ? 'round'
      : /\b(curved|crescent|arc)\b/i.test(semanticText) ? 'curved'
        : /\bl[- ]?shaped\b/i.test(semanticText) ? 'l-shape' : 'rectangular';
    const typeSlug = `${familySlug.slice(0, 12)}-${Math.round(widthM * 100)}x${Math.round(depthM * 100)}-${(room ?? 'any').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 6)}`;
    const typeId = `ai-${typeSlug}`.slice(0, 40).replace(/-+$/g, '');
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const outlineM = [[-widthM / 2, -depthM / 2], [widthM / 2, -depthM / 2], [widthM / 2, depthM / 2], [-widthM / 2, depthM / 2]].map(([lx, ly]) => ({
      x: x + lx * cos - ly * sin,
      y: y + lx * sin + ly * cos,
    }));
    const customModel = kind === 'joinery' || ['retail-kiosk', 'bar-counter', 'reception-counter', 'kitchen-counter', 'island', 'booth', 'banquette', 'slat-screen'].includes(subtype ?? '');
    pieces.push({
      id: item.id,
      typeId,
      layer: 'ai-furniture',
      family: familySlug,
      kind,
      ...(subtype ? { subtype } : {}),
      ...(room ? { room } : {}),
      confidence: item.provenance?.confidence,
      customModel,
      shape,
      widthM,
      depthM,
      heightM,
      areaM2: widthM * depthM,
      angle,
      centerM: { x, y },
      outlineM,
      label,
    });
  }
  const groups = new Map<string, PlanFurniturePiece[]>();
  for (const piece of pieces) {
    const group = groups.get(piece.typeId) ?? [];
    group.push(piece);
    groups.set(piece.typeId, group);
  }
  return {
    pieces,
    types: [...groups.entries()].map(([id, group]) => ({
      id,
      kind: group[0].kind,
      ...(group[0].subtype ? { subtype: group[0].subtype } : {}),
      customModel: group[0].customModel,
      shape: group[0].shape,
      widthM: group[0].widthM,
      depthM: group[0].depthM,
      count: group.length,
    })),
    layers: ['ai-furniture'],
  };
}

export const PLAN_FURNITURE_SOURCE = 'plan-furniture';

const KIND_LABEL: Record<string, string> = {
  seat: 'Chair',
  sofa: 'Sofa',
  table: 'Table',
  'side-table': 'Side table',
  desk: 'Desk',
  bed: 'Bed',
  storage: 'Storage',
  plant: 'Plant',
  screen: 'Screen',
  sanitary: 'Sanitary fitting',
  equipment: 'Equipment',
  joinery: 'Joinery',
  unknown: 'Furniture',
};

const SUBTYPE_LABEL: Record<string, string> = {
  chair: 'Chair',
  armchair: 'Armchair',
  stool: 'Stool',
  sofa: 'Sofa',
  'l-sofa': 'L-shaped sofa',
  'curved-sofa': 'Curved sofa',
  bench: 'Bench',
  'dining-table': 'Dining table',
  'meeting-table': 'Meeting table',
  'coffee-table': 'Coffee table',
  'side-table': 'Side table',
  desk: 'Desk',
  'reception-counter': 'Reception counter',
  'retail-kiosk': 'Retail display kiosk',
  'bar-counter': 'Refreshment bar counter',
  'feature-column': 'Fluted feature column',
  'slat-screen': 'Architectural slat screen',
  booth: 'Acoustic dining booth',
  banquette: 'Built-in banquette',
  'wall-art': 'Framed wall artwork',
  'single-bed': 'Single bed',
  'double-bed': 'Double bed',
  cabinet: 'Cabinet',
  wardrobe: 'Wardrobe',
  credenza: 'Credenza',
  'kitchen-counter': 'Kitchen counter',
  island: 'Kitchen island',
  shelving: 'Shelving',
  joinery: 'Joinery',
  wc: 'WC',
  basin: 'Basin',
  shower: 'Shower',
  bathtub: 'Bathtub',
  urinal: 'Urinal',
  plant: 'Plant',
  screen: 'Screen',
  appliance: 'Appliance',
  equipment: 'Equipment',
  'task-chair': 'Task chair',
  'dining-chair': 'Dining chair',
  'bedside-table': 'Bedside table',
  pedestal: 'Desk pedestal',
  workstation: 'Workstation bench',
  'cubicle-pod': 'Acoustic cubicle pod',
  'cubicle-single': 'Acoustic privacy cubicle',
  'phone-booth': 'Acoustic phone booth',
  'meeting-pod': 'Acoustic huddle pod',
  'boardroom-table': 'Executive boardroom table',
  'ss-worktop': 'Stainless steel worktop',
  'prep-table': 'Stainless steel prep table',
  'cooking-range': 'Cooking range',
  'sink-unit': 'Stainless steel sink unit',
  refrigeration: 'Refrigeration',
  'extract-hood': 'Extract hood',
};

/** Commercial kitchen stations are stainless steel unless a product says otherwise. */
const STAINLESS_SUBTYPES = new Set(['ss-worktop', 'prep-table', 'sink-unit', 'cooking-range', 'refrigeration', 'extract-hood']);

const THUMB = 'data:image/svg+xml;base64,' + (typeof btoa === 'function'
  ? btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" rx="2" fill="#d9d4cc"/></svg>')
  : '');

export function inferMaterialPreset(product?: Pick<MatchProduct, 'description' | 'category' | 'finishes'>): MaterialFinishPreset | undefined {
  if (!product) return undefined;
  const hay = `${product.description ?? ''} ${product.category ?? ''} ${(product.finishes ?? []).map((f) => `${f.role} ${f.name}`).join(' ')}`.toLowerCase();
  if (/flut|slat|reed/.test(hay) && /wood|oak|walnut|ash|timber/.test(hay)) return 'fluted-wood';
  if (/marble|calacatta|carrara|travertine/.test(hay)) return 'marble';
  if (/terrazzo|ceppo/.test(hay)) return 'terrazzo';
  if (/stone|quartz|silestone|dekton|corian/.test(hay)) return 'stone';
  if (/boucle/.test(hay)) return 'boucle';
  if (/velvet/.test(hay)) return 'velvet';
  if (/leather|aniline/.test(hay)) return 'leather';
  if (/lacquer|fenix|nano/.test(hay)) return 'matte-lacquer';
  if (/oak|walnut|timber|wood|veneer/.test(hay)) return 'wood';
  if (/brass|bronze|pvd|stainless|brushed/.test(hay)) return 'brushed-metal';
  return undefined;
}

export function toCustomModelRecipe(
  p: PlanFurniturePiece,
  tint?: string,
  opts: {
    pad?: boolean;
    heightM?: number;
    accentTint?: string;
    tertiaryTint?: string;
    subtype?: string;
    materialPreset?: MaterialFinishPreset;
    glassDoors?: boolean;
    kit?: CustomModelRecipe["kit"];
    hideMonitors?: boolean;
  } = {},
): CustomModelRecipe {
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const sub = opts.subtype ?? p.subtype;
  const materialPreset = opts.materialPreset ?? (sub && STAINLESS_SUBTYPES.has(sub) ? 'brushed-metal' : undefined);
  return {
    v: 1,
    kind: p.kind,
    ...(sub ? { subtype: sub } : {}),
    shape: p.shape,
    widthM: r3(p.widthM),
    depthM: r3(p.depthM),
    heightM: r3(opts.heightM ?? p.heightM ?? 0.75),
    angle: r3(p.angle),
    ...(typeof p.facing === 'number' && Number.isFinite(p.facing) ? { facing: r3(p.facing) } : {}),
    centerM: { x: r3(p.centerM.x), y: r3(p.centerM.y) },
    outlineM: p.outlineM.map((q) => ({ x: r3(q.x), y: r3(q.y) })),
    ...(p.subParts?.length
      ? {
          subParts: p.subParts.map((sp) => ({
            role: sp.role,
            outlineM: sp.outlineM.map((q) => ({ x: r3(q.x), y: r3(q.y) })),
            ...(sp.dashed ? { dashed: true } : {}),
          })),
        }
      : {}),
    ...(tint ? { tint } : {}),
    ...(opts.accentTint ? { accentTint: opts.accentTint } : {}),
    ...(opts.tertiaryTint ? { tertiaryTint: opts.tertiaryTint } : {}),
    ...(materialPreset ? { materialPreset } : {}),
    ...(opts.glassDoors ? { glassDoors: true } : {}),
    ...(opts.kit ? { kit: opts.kit } : {}),
    ...(opts.hideMonitors ? { hideMonitors: true } : {}),
    ...(opts.pad ? { pad: true } : {}),
  };
}

/**
 * A stand-in for one piece, centred on its footprint centre, standing on y = 0. With
 * `pad`, only a thin pad in the product's colour: the product's photo stands on it.
 */
export function buildPieceObject(p: PlanFurniturePiece, tint?: string, opts: { pad?: boolean; heightM?: number } = {}): THREE.Group {
  return buildCustomFurnitureGroup(toCustomModelRecipe(p, tint, opts));
}

const exporter = new GLTFExporter();
// Stand-ins are kept as in-memory models (blob: URLs); identical ones are built once.
const mountedNovaBases = new Map<string, string>();
const assetBySignature = new Map<string, Promise<string>>();
const ownBlobUrls = new Set<string>();

/**
 * Pascal's item renderer only loads models by https URL: it puts its CDN in front of
 * anything else, so a blob: URL arrives as "https://<cdn>/blob:…". For the stand-ins
 * made here (and only those), fetch the blob itself.
 */
function ensureBlobFetch(): void {
  if (typeof window === 'undefined') return;
  const w = window as unknown as { fetch: typeof fetch; __dbPlanBlobFetch?: boolean };
  if (w.__dbPlanBlobFetch) return;
  w.__dbPlanBlobFetch = true;
  const original = w.fetch.bind(window);
  w.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const m = url.match(/^https?:\/\/[^/]+\/(blob:.+)$/);
    if (m && ownBlobUrls.has(m[1])) return original(m[1], init);
    return original(input as RequestInfo, init);
  }) as typeof fetch;
}

/** Registers raw binary GLB bytes as a Pascal-safe managed `blob:` URL. */
export function registerManagedGlbBlob(bytes: Uint8Array | ArrayBuffer): string {
  ensureBlobFetch();
  const part: BlobPart =
    bytes instanceof Uint8Array
      ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      : bytes;
  const blobUrl = URL.createObjectURL(new Blob([part], { type: 'model/gltf-binary' }));
  ownBlobUrls.add(blobUrl);
  return blobUrl;
}

/** True when `url` is a live managed GLB `blob:` URL from this session. */
export function isManagedGlbBlob(url: string): boolean {
  return Boolean(url) && ownBlobUrls.has(url);
}

export async function swapDeskReturn(id: string) {
  const node = scene().nodes[id];
  const meta = node?.metadata as Record<string, unknown> | undefined;
  const spec = meta?.geometrySpec as CustomModelRecipe | undefined;
  if (!node || !spec || !hasReturn(spec)) return;
  const returnStyle = spec.kit?.returnStyle === 'flush' ? 'cabinet' : 'flush';
  const recipe: CustomModelRecipe = { ...spec, kit: { ...(spec.kit ?? deskKit('')), returnStyle } };
  const src = await recipeModelUrl(recipe);
  const current = scene().nodes[id];
  if (!current || (current.metadata as Record<string, unknown>)?.geometrySpec !== spec) return;
  const group = buildCustomFurnitureGroup(recipe);
  try {
    scene().updateNode(id, {
      asset: { ...(current.asset as Record<string,unknown>), src, dimensions: boxOf(group) },
      metadata: { ...(current.metadata as Record<string,unknown>), geometrySpec: recipe, returnOverride: returnStyle,
        workstationPanels: workstationPanels(group, recipe.centerM) },
    });
  } finally { disposeObject3D(group); }
}

function recipeModelUrl(recipe: CustomModelRecipe): Promise<string> {
  const key = recipeSignature(recipe);
  let url = assetBySignature.get(key);
  if (!url) {
    url = (async () => {
      ensureBlobFetch();
      const obj = buildCustomFurnitureGroup(recipe);
      try {
        const baseCode = await fitNovaBase(obj, recipe);
        const out = (await exporter.parseAsync(obj, { binary: true })) as ArrayBuffer;
        const blobUrl = URL.createObjectURL(new Blob([out], { type: 'model/gltf-binary' }));
        if (baseCode) mountedNovaBases.set(blobUrl, baseCode);
        ownBlobUrls.add(blobUrl);
        return blobUrl;
      } finally {
        disposeObject3D(obj);
      }
    })();
    url.catch(() => assetBySignature.delete(key));
    assetBySignature.set(key, url);
  }
  return url;
}

function modelUrl(p: PlanFurniturePiece, tint?: string, pad = false, heightM?: number): Promise<string> {
  return recipeModelUrl(toCustomModelRecipe(p, tint, { pad, heightM }));
}

/** Revoke all generated stand-in GLB blob URLs and clear the in-memory signature cache. */
export function disposePlanFurnitureAssets(): void {
  for (const url of ownBlobUrls) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* noop */
    }
  }
  ownBlobUrls.clear();
  mountedNovaBases.clear();
  assetBySignature.clear();
}

function boxOf(obj: THREE.Object3D): [number, number, number] {
  try {
    const b = new THREE.Box3().setFromObject(obj);
    const s = b.getSize(new THREE.Vector3());
    return [Math.max(0.01, s.x), Math.max(0.01, s.y), Math.max(0.01, s.z)];
  } finally {
    disposeObject3D(obj);
  }
}

type SceneState = {
  nodes: Record<string, Record<string, unknown>>;
  createNodes: (ops: { node: unknown; parentId?: string }[]) => void;
  deleteNodes: (ids: string[]) => void;
  updateNode: (id: string, data: unknown) => void;
};

const scene = () => getPascalStores().useScene.getState() as unknown as SceneState;

/** Items installed from the drawing, by piece id. */
export function planFurnitureNodes(): Map<string, { id: string; node: Record<string, unknown> }> {
  const out = new Map<string, { id: string; node: Record<string, unknown> }>();
  for (const [id, node] of Object.entries(scene().nodes ?? {})) {
    const meta = node?.metadata as Record<string, unknown> | undefined;
    if (node?.type === 'item' && meta?.source === PLAN_FURNITURE_SOURCE && typeof meta.pieceId === 'string') out.set(meta.pieceId, { id, node });
  }
  return out;
}

export function removePlanFurniture(): void {
  const ids = [...planFurnitureNodes().values()].map((n) => n.id);
  if (ids.length) scene().deleteNodes(ids);
}

function levelId(): string | null {
  const nodes = scene().nodes ?? {};
  for (const n of Object.values(nodes)) if (n?.type === 'wall' && typeof n.parentId === 'string') return n.parentId;
  for (const [id, n] of Object.entries(nodes)) if (n?.type === 'level') return id;
  return null;
}

/** All installed nodes belonging to one drawn piece (including tiled modular bays). */
function planNodesForPiece(pieceId: string): { id: string; node: Record<string, unknown> }[] {
  const out: { id: string; node: Record<string, unknown> }[] = [];
  for (const [id, node] of Object.entries(scene().nodes ?? {})) {
    const meta = node?.metadata as Record<string, unknown> | undefined;
    if (node?.type !== 'item' || meta?.source !== PLAN_FURNITURE_SOURCE) continue;
    if (meta.pieceId === pieceId || meta.parentPieceId === pieceId) out.push({ id, node });
  }
  return out;
}

function planFurnitureName(piece: PlanFurniturePiece): string {
  if (piece.subtype === 'desk' && piece.shape === 'l-shape') return 'L-Shaped Office Desk';
  if (piece.label && piece.kind === 'screen') return piece.label;
  return (piece.subtype ? SUBTYPE_LABEL[piece.subtype] : undefined) ?? KIND_LABEL[piece.kind] ?? 'Furniture';
}

// A traced desk is locked against generic catalogue replacements, but the
// workstation builder itself respects the measured arms and handedness.
function tracedDesk(p: PlanFurniturePiece) {
  return p.kind === 'desk' && p.shape === 'l-shape' && p.customModel &&
    !ARCHITECTURAL_LOCK_SUBTYPES.has(p.subtype ?? '');
}

function facingMetadata(p: PlanFurniturePiece) {
  return typeof p.facing === 'number' && Number.isFinite(p.facing)
    ? { facing: p.facing, ...(p.facingBy ? { facingBy: p.facingBy } : {}) }
    : {};
}

function containsEquipment(outline: PlanFurniturePiece['outlineM'], x: number, z: number) {
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[i], b = outline[j];
    if ((a.y > z) !== (b.y > z) && x < (b.x-a.x)*(z-a.y)/(b.y-a.y)+a.x) inside = !inside;
  }
  return inside;
}

const skippedDesks = new WeakSet<PlanFurniturePiece>();

async function workstationNode(p: PlanFurniturePiece, modernWs: ModernWorkstationSpec, parentId: string) {
  const recipe = toCustomModelRecipe(p, modernWs.tint, {
    subtype: modernWs.subtype,
    heightM: modernWs.heightM,
    accentTint: modernWs.accentTint,
    tertiaryTint: modernWs.tertiaryTint,
    materialPreset: modernWs.materialPreset,
    kit: deskKit(p.label || ''),
    hideMonitors: modernWs.hideMonitors,
  });
  const model = buildCustomFurnitureGroup(recipe);
  const panels = workstationPanels(model, p.centerM);
  const [w, h, d] = boxOf(model);
  const src = await recipeModelUrl(recipe);
  const id = uid('item');
  const baseCode = mountedNovaBases.get(src);
  const wsName =
    modernWs.subtype === 'workstation-linear'
      ? 'Linear Workstation Train'
      : modernWs.subtype === 'workstation'
        ? 'Back-to-Back Workstation Train'
        : modernWs.subtype === 'workstation-l-modern'
          ? 'L-Shaped Architectural Workstation'
          : 'Modern Workstation Bay';
  return ItemNode.parse({
    id,
    name: wsName,
    parentId,
    position: [p.centerM.x, 0, p.centerM.y],
    rotation: [0, 0, 0],
    asset: {
      id: `plan-${p.id}`,
      category: 'furniture',
      name: wsName,
      thumbnail: THUMB,
      src,
      dimensions: [w, h, d],
      offset: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    },
    metadata: {
      source: PLAN_FURNITURE_SOURCE,
      pieceId: p.id,
      typeId: p.typeId,
      kind: p.kind,
      subtype: p.subtype || 'workstation',
      ...(p.room ? { room: p.room } : {}),
      ...(p.sourceMode ? { sourceMode: p.sourceMode } : {}),
      shape: p.shape,
      layer: p.layer,
      sizeM: [p.widthM, p.depthM],
      ...(p.customModel ? { customModel: true } : {}),
      ...(isArchitectural3DLockedPiece(p) ? { architecturalLock: true } : {}),
      geometrySpec: recipe,
      workstationPanels: panels,
      modelSource: {
        provider: baseCode ? 'NARBUTAS' : 'Design & Build Architectural Studio',
        id: baseCode || modernWs.subtype,
        license: baseCode ? 'custom-upload' : 'internal',
        purpose: 'modern-workstation',
      },
      ...facingMetadata(p),
    },
  } as never) as AnyNode;
}

function meetingNode(p: PlanFurniturePiece, meeting: NonNullable<ReturnType<typeof meetingLayout>>, parentId: string, i: number) {
  const [width,,depth] = meeting.asset.dimensions;
  const offset = (i - (meeting.count-1)/2) * width;
  return ItemNode.parse({
    id: uid('item'), name: meeting.item.name, parentId,
    position: [p.centerM.x + offset*Math.cos(meeting.rotationY), 0, p.centerM.y - offset*Math.sin(meeting.rotationY)],
    rotation: [0,meeting.rotationY,0],
    asset: { ...meeting.asset, thumbnail: THUMB },
    metadata: {
      source: PLAN_FURNITURE_SOURCE, pieceId: i ? p.id + '__bay_' + i : p.id,
      ...(meeting.count > 1 ? {parentPieceId:p.id, tiledBayIndex:i, tiledBayCount:meeting.count} : {}),
      typeId:p.typeId, kind:p.kind, subtype:'meeting-table',
      ...(p.room ? { room: p.room } : {}),
      ...(p.sourceMode ? { sourceMode: p.sourceMode } : {}),
      shape:meeting.item.tags.includes('round') ? 'round' : p.shape, layer:p.layer, sizeM:[width,depth],
      catalogId:meeting.item.id, libraryId:meeting.item.id, modelSource:meeting.source,
    },
  } as never);
}

/** Put the drawing's furniture in the model (replacing any from an earlier plan). */
export async function installPlanFurniture(f: PlanFurniture, opts: { kinds?: Set<string>; isCurrent?: () => boolean; deferDividers?: boolean } = {}): Promise<{ installed: number }> {
  if (opts.isCurrent && !opts.isCurrent()) return { installed: 0 };
  const parentId = levelId();
  if (!parentId) return { installed: 0 };
  if (!f?.pieces?.length) {
    removePlanFurniture();
    return { installed: 0 };
  }

  // Pre-hydrate shared Supabase custom_glb_models so user-uploaded GLBs take priority during import
  let customGlbResolver: typeof import('./custom-glb-store') | null = null;
  let customGlbItems: import('./workspace-library-catalog').WorkspaceLibraryItem[] = [];
  try {
    customGlbResolver = await import('./custom-glb-store');
    customGlbItems = await customGlbResolver.ensureCustomGlbModelsLoaded(2000);
  } catch {
    customGlbItems = [];
  }

  const ops: { node: AnyNode; parentId: string }[] = [];
  for (const p of f.pieces) {
    if (opts.kinds && !opts.kinds.has(p.kind)) continue;
    if (!p.outlineM || p.outlineM.length < 3) continue;
    try {
      const archLocked = isArchitectural3DLockedPiece(p);
      const name = planFurnitureName(p);

      const specialist = specialistLayout(p);
      if (specialist.length) {
        specialist.forEach(({asset,position,rotation},i) => {
          const node = ItemNode.parse({
            id:uid('item'), parentId, name:p.rowPathM ? 'Auditorium row · indicative seating' : asset.name,
            position,rotation,asset,
            metadata:{
              source:PLAN_FURNITURE_SOURCE, pieceId:i ? p.id+'__bay_'+i : p.id,
              ...(specialist.length>1 ? {parentPieceId:p.id,tiledBayIndex:i,tiledBayCount:specialist.length} : {}),
              typeId:p.typeId,kind:p.kind,subtype:p.subtype,shape:p.shape,layer:p.layer,
              libraryId:asset.id,catalogId:asset.id,sizeM:[asset.dimensions[0],asset.dimensions[2]],
              modelSource:{provider:'Design & Build',id:asset.id,src:asset.src,purpose:'specialist-layout'},
              ...facingMetadata(p),
            },
          } as never) as AnyNode;
          ops.push({node,parentId});
        });
        continue;
      }

      // 0. User-uploaded / Supabase custom_glb_models take top automatic priority when matched
      const meeting = !archLocked ? meetingLayout(p, undefined, f.pieces) : null;
      if (meeting) {
        for (let i = 0; i < meeting.count; i++) {
          const node = meetingNode(p, meeting, parentId, i);
          ops.push({ node, parentId });
        }
        continue;
      }
      const modernWs = !archLocked || tracedDesk(p) ? resolveModernWorkstationSpec(p, f.pieces) : null;
      const uploadedGlb = !modernWs && !archLocked && customGlbResolver && customGlbItems.length > 0
        ? customGlbResolver.resolveCustomGlbForPiece(p, undefined, customGlbItems)
        : null;
      if (uploadedGlb?.directGlbUrl) {
        const fitted = fitFreeModel(
          { kind: p.kind, subtype: p.subtype, widthM: p.widthM, depthM: p.depthM, heightM: p.heightM, angle: p.angle, facing: p.facing },
          {
            provider: uploadedGlb.brand || 'Custom GLB',
            id: uploadedGlb.id,
            name: uploadedGlb.name,
            license: 'custom-upload',
            authors: [],
            pageUrl: uploadedGlb.directGlbUrl,
            src: uploadedGlb.directGlbUrl,
            dimensionsM: uploadedGlb.dimensionsM,
          },
        );
        const id = uid('item');
        const node = ItemNode.parse({
          id,
          name: uploadedGlb.name || name,
          parentId,
          position: [p.centerM.x, 0, p.centerM.y],
          rotation: [0, fitted.rotationY, 0],
          asset: {
            ...fitted.asset,
            name: uploadedGlb.name || name,
            thumbnail: uploadedGlb.directThumbUrl ?? THUMB,
          },
          metadata: {
            source: PLAN_FURNITURE_SOURCE,
            pieceId: p.id,
            typeId: p.typeId,
            kind: p.kind,
            ...(p.subtype ? { subtype: p.subtype } : {}),
            ...(p.room ? { room: p.room } : {}),
            ...(p.sourceMode ? { sourceMode: p.sourceMode } : {}),
            shape: p.shape,
            layer: p.layer,
            sizeM: [p.widthM, p.depthM],
            catalogId: uploadedGlb.customModelId || uploadedGlb.id,
            libraryId: uploadedGlb.id,
            modelSource: {
              provider: uploadedGlb.brand || 'Custom GLB',
              id: uploadedGlb.id,
              license: 'custom-upload',
              src: uploadedGlb.directGlbUrl,
              purpose: 'custom-glb-auto-priority',
            },
            ...facingMetadata(p),
          },
        } as never) as AnyNode;
        ops.push({ node, parentId });
        continue;
      }

      if (modernWs) {
        const node = await workstationNode(p, modernWs, parentId);
        skippedDesks.delete(p);
        ops.push({ node, parentId });
        continue;
      }

      // 1. Modular bay tiling for long boardroom tables, printer stations & straight modular kitchen runs
      const modularBays = planCommercialModularBays(p);
      if (modularBays && modularBays.length > 0) {
        for (const bay of modularBays) {
          const id = uid('item');
          const bayPieceId = bay.bayIndex === 0 ? p.id : `${p.id}__bay_${bay.bayIndex}`;
          const node = ItemNode.parse({
            id,
            name,
            parentId,
            position: [bay.centerM.x, 0, bay.centerM.y],
            rotation: [0, bay.match.rotationY, 0],
            asset: { ...bay.match.asset, name },
            metadata: {
              source: PLAN_FURNITURE_SOURCE,
              pieceId: bayPieceId,
              parentPieceId: p.id,
              tiledBayIndex: bay.bayIndex,
              tiledBayCount: bay.bayCount,
              typeId: p.typeId,
              kind: p.kind,
              ...(p.subtype ? { subtype: p.subtype } : {}),
              ...(p.room ? { room: p.room } : {}),
              ...(p.sourceMode ? { sourceMode: p.sourceMode } : {}),
              shape: p.shape,
              layer: p.layer,
              sizeM: [bay.widthM, bay.depthM],
              catalogId: bay.match.slug,
              modelSource: {
                provider: bay.match.entry.sourceProvider,
                id: bay.match.slug,
                license: bay.match.entry.license,
                attribution: bay.match.entry.attribution,
              },
              ...(archLocked ? { architecturalLock: true } : {}),
              ...facingMetadata(p),
            },
          } as never) as AnyNode;
          ops.push({ node, parentId });
        }
        continue;
      }

      // 2. Curated commercial GLB catalog (P1 office, P2 hotel, P3 kitchen, P4 custom/statement)
      // Keep hinged wardrobes on the measured footprint. The sliding-door
      // catalog model has a minimum width that can exceed a single bed bay.
      const allowGlbWhileLocked =
        (p.subtype === 'wardrobe' && p.facingBy !== 'door-swing' && p.shape !== 'curved' && !p.subParts?.length) ||
        (p.subtype === 'banquette' && p.shape === 'l-shape');
      const commercialMatch = !archLocked || allowGlbWhileLocked ? resolveCommercialGlbAsset(p) : null;
      // 3. Built-in Pascal fallback (sanitary fixtures & fridges)
      const pascalMatch = !commercialMatch && !archLocked ? resolvePascalCatalogAsset(p) : null;

      const id = uid('item');
      let itemAsset: Record<string, unknown>;
      let rotation: [number, number, number] = [0, 0, 0];
      let geometrySpec: CustomModelRecipe | undefined;
      let catalogId: string | undefined;
      let modelSource: Record<string, unknown> | undefined;
      if (commercialMatch) {
        itemAsset = { ...commercialMatch.asset, name } as unknown as Record<string, unknown>;
        rotation = [0, commercialMatch.rotationY, 0];
        catalogId = commercialMatch.slug;
        modelSource = {
          provider: commercialMatch.entry.sourceProvider,
          id: commercialMatch.slug,
          license: commercialMatch.entry.license,
          attribution: commercialMatch.entry.attribution,
        };
      } else if (pascalMatch) {
        itemAsset = pascalMatch.asset as unknown as Record<string, unknown>;
        rotation = [0, pascalMatch.rotationY, 0];
        catalogId = pascalMatch.catalogId;
      } else {
        const recipe = toCustomModelRecipe(p);
        const [w, h, d] = boxOf(buildCustomFurnitureGroup(recipe));
        const src = await recipeModelUrl(recipe);
        itemAsset = { id: `plan-${p.id}`, category: 'furniture', name, thumbnail: THUMB, src, dimensions: [w, h, d], offset: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
        geometrySpec = recipe;
      }
      const node = ItemNode.parse({
        id,
        name,
        parentId,
        position: [p.centerM.x, 0, p.centerM.y],
        rotation,
        asset: itemAsset,
        metadata: {
          source: PLAN_FURNITURE_SOURCE,
          pieceId: p.id,
          typeId: p.typeId,
          kind: p.kind,
          ...(p.subtype ? { subtype: p.subtype } : {}),
          ...(p.room ? { room: p.room } : {}),
          ...(p.sourceMode ? { sourceMode: p.sourceMode } : {}),
          ...(p.customModel ? { customModel: true } : {}),
          shape: p.shape,
          layer: p.layer,
          sizeM: [p.widthM, p.depthM],
          ...(catalogId ? { catalogId } : {}),
          ...(modelSource ? { modelSource } : {}),
          ...(geometrySpec ? { geometrySpec } : {}),
          ...(archLocked ? { architecturalLock: true } : {}),
          // Plan angle of the piece's front (the item stands unturned, so it is the item's own).
          ...facingMetadata(p),
        },
      } as never) as AnyNode;
      ops.push({ node, parentId });
    } catch (e) {
      if (p.kind === 'desk') skippedDesks.add(p);
      console.warn('[plan-furniture] skipped piece', p.id, e);
    }
  }
  if ((opts.isCurrent && !opts.isCurrent()) || parentId !== levelId()) return { installed: 0 };
  removePlanFurniture();
  if (ops.length) scene().createNodes(ops);
  clearMeetingChairs(scene());
  if (!opts.deferDividers) syncWorkstationDividers(f);
  installDefaultArchitecturalFeatures(f.zones);
  // Room paint scheme: base colour per room, one feature wall where the room has a focus
  try {
    applyRoomPaintScheme(f.pieces);
  } catch (e) {
    console.warn('[plan-furniture] paint scheme skipped', e);
  }
  // Pieces the built-in library has no model for look for a free one (not awaited)
  void fillWithFreeModels(f, opts.isCurrent);
  return { installed: ops.length };
}

/** Keep the originating extraction record, but show each desk screen only once. */
export function syncWorkstationDividers(f: PlanFurniture) {
  const level = levelId();
  if (!level) return;
  const st = scene();
  // Projects already open in the editor may predate the saved screen measurements.
  // Reconstruct only their procedural desks, without replacing the user's models.
  for (const { id, node } of planFurnitureNodes().values()) {
    const meta = node.metadata as Record<string, unknown>;
    const recipe = meta.geometrySpec as CustomModelRecipe | undefined;
    if (node.parentId !== level || meta.workstationPanels || !recipe?.subtype?.startsWith('workstation')) continue;
    const model = buildCustomFurnitureGroup(recipe);
    try {
      st.updateNode(id, { metadata: { ...meta, workstationPanels: workstationPanels(model, recipe.centerM) } });
    } finally {
      disposeObject3D(model);
    }
  }
  resolveWorkstationDividers(scene().nodes, f.pieces, level, (id, patch) => st.updateNode(id, patch));
}

const freeModelBySubtype = new Map<string, Promise<FreeModel | null>>();
function freeModelFor(subtype: string): Promise<FreeModel | null> {
  let p = freeModelBySubtype.get(subtype);
  if (!p) {
    p = fetch(`/api/models/find?subtype=${encodeURIComponent(subtype)}`)
      .then((r) => (r.ok ? r.json() : { model: null }))
      .then((j) => (j?.model ?? null) as FreeModel | null)
      .catch(() => null);
    freeModelBySubtype.set(subtype, p);
  }
  return p;
}

/**
 * Gives pieces the built-in library has no model for a free (CC0) model from the web, sized to
 * their outline. A piece that has since been matched to a BOQ product is left alone: the
 * product leads. The model's source, licence and authors are kept in the piece's metadata.
 */
async function fillWithFreeModels(f: PlanFurniture, isCurrent?: () => boolean): Promise<void> {
  const wanted = f.pieces.filter((p) => p.subtype && FREE_MODEL_GAPS.has(p.subtype) && !isArchitectural3DLockedPiece(p) && p.widthM <= 2.6);
  if (!wanted.length) return;
  for (const piece of wanted) {
    const model = await freeModelFor(piece.subtype as string);
    if (isCurrent && !isCurrent()) return;
    if (!model) continue;
    const hit = planFurnitureNodes().get(piece.id);
    if (!hit) continue;
    const meta = { ...(hit.node.metadata as Record<string, unknown>) };
    if (meta.product || meta.catalogId) continue;
    const fit = fitFreeModel(piece, model);
    meta.modelSource = { provider: model.provider, id: model.id, license: model.license, authors: model.authors, pageUrl: model.pageUrl };
    delete meta.geometrySpec;
    scene().updateNode(hit.id, { asset: { ...fit.asset, name: (hit.node as { name?: string }).name ?? model.name }, rotation: [0, fit.rotationY, 0], metadata: meta } as never);
  }
}

/** Rebuild ephemeral blob: GLBs for any ItemNode carrying a saved `geometrySpec` or `scultaAssembly` (e.g. after Scene JSON reload). */
export async function rehydratePlanFurnitureModels(): Promise<number> {
  let rebuilt = 0;
  for (const [, hit] of planFurnitureNodes()) {
    const asset = (hit.node.asset ?? {}) as Record<string, unknown>;
    const meta = (hit.node.metadata ?? {}) as Record<string, unknown>;
    const spec = meta.geometrySpec as CustomModelRecipe | undefined;
    if (!spec || spec.v !== 1) continue;
    const src = typeof asset.src === 'string' ? asset.src : '';
    if (src.startsWith('blob:') && ownBlobUrls.has(src)) continue;
    try {
      const freshSrc = await recipeModelUrl(spec);
      const dims = boxOf(buildCustomFurnitureGroup(spec));
      scene().updateNode(hit.id, { asset: { ...asset, src: freshSrc, dimensions: dims } });
      rebuilt++;
    } catch {
      /* skip unrebuildable spec */
    }
  }
  // Also rehydrate any persisted Sculta parametric assemblies (floor items or wall addons)
  for (const [id, node] of Object.entries(scene().nodes ?? {})) {
    if (node?.type !== 'item') continue;
    const asset = (node.asset ?? {}) as Record<string, unknown>;
    const meta = (node.metadata ?? {}) as Record<string, unknown>;
    const sculta = meta.scultaAssembly as Record<string, unknown> | undefined;
    if (!sculta || (typeof sculta.sourceScript !== 'string' && typeof sculta.templateId !== 'string')) continue;
    const src = typeof asset.src === 'string' ? asset.src : '';
    if (src.startsWith('blob:') && ownBlobUrls.has(src)) continue;
    try {
      const { rehydrateScultaItemNode } = await import('../sculta/compile-sculta-client');
      const ok = await rehydrateScultaItemNode(id, node);
      if (ok) rebuilt++;
    } catch {
      /* skip unrebuildable sculta node */
    }
  }
  clearMeetingChairs(scene());
  return rebuilt;
}

const ARCHITECTURAL_LOCK_SUBTYPES = new Set([
  'retail-kiosk',
  'bar-counter',
  'reception-counter',
  'kitchen-counter',
  'island',
  'booth',
  'banquette',
  'wardrobe',
  'wall-art',
  'feature-column',
  'slat-screen',
]);

/**
 * True for bespoke architectural joinery, free-standing kiosks, feature columns, and
 * full-height slat privacy screens whose 3D procedural geometry must NEVER be flattened
 * to a 3 cm 2D photo cutout pad and whose silhouette edges stay locked in Image 2.
 */
export function isArchitectural3DLockedPiece(
  piece: Pick<PlanFurniturePiece, 'kind' | 'subtype' | 'customModel' | 'heightM'> & { shape?: string },
): boolean {
  if (piece.kind === 'joinery') return true;
  if (piece.kind === 'desk' && piece.shape === 'l-shape' && piece.customModel) return true;
  if (piece.subtype && ARCHITECTURAL_LOCK_SUBTYPES.has(piece.subtype)) return true;
  if (piece.kind === 'screen' && ((piece.heightM ?? 0) >= 1.6 || piece.customModel === true)) return true;
  return false;
}

export interface FurnishResult {
  match: MatchResult;
  placed: number;
  /** Products shown by their own photo in the model. */
  withPhotos: number;
  linkedModels: number;
  productReview: { id: string; label: string; linked: boolean; finishes: string[]; colour: string }[];
  /** Architectural Fit-Out / Fabrication product ids bound onto walls, glazing, or ceilings. */
  handledArchitecturalIds?: string[];
}

const isSwatchCardUrl = (url?: string): boolean => /\/fitout-v2\/|\/fabrication\//i.test(url || '');

/**
 * Attach BOQ Flow's products to the drawn pieces they match: a supplied product GLB is
 * fitted to the plan footprint and facing, while its catalogue photo stays the render reference;
 * bespoke 3D-locked architectural pieces (kiosks, counters, slat screens, feature columns)
 * ALWAYS keep full 3D procedural geometry (`pad: false`) while passing any photo as a design
 * reference; Fit-Out & Fabrication wall/glazing/ceiling items bind directly to scene walls
 * and overhead ceiling assemblies.
 */
export async function applyProducts(f: PlanFurniture, products: MatchProduct[], opts: { openingsPending?: () => boolean } = {}): Promise<FurnishResult> {
  const archResult = applyArchitecturalFeaturesToScene(f.zones, products);
  const match = matchProducts(f.pieces, products);
  const installed = planFurnitureNodes();
  // Rebuild failed placements without resetting the rest of an edited scene.
  // Older scenes have no failure log, so require a legacy desk and orphaned equipment.
  const level = levelId();
  const legacy = f.pieces.some(p => {
    const meta = installed.get(p.id)?.node.metadata as Record<string, unknown> | undefined;
    const spec = meta?.geometrySpec as CustomModelRecipe | undefined;
    return tracedDesk(p) && meta?.architecturalLock && spec && !spec.kit && !meta.libraryId;
  });
  if (level && (legacy || f.pieces.some(p => skippedDesks.has(p)))) {
    const equipment = f.pieces.filter(p => p.kind === 'equipment' || /monitor|keyboard|desktop|laptop/i.test(p.label ?? ''))
      .map(p => installed.get(p.id)?.node)
      .filter(n => n?.parentId === level && n?.visible !== false)
      .map(n => n?.position).filter((pos): pos is number[] => Array.isArray(pos) && pos.length === 3);
    for (const p of f.pieces) {
      if (p.kind !== 'desk' || !p.outlineM || p.outlineM.length < 3 ||
          installed.has(p.id) || planNodesForPiece(p.id).length) continue;
      const ws = resolveModernWorkstationSpec(p, f.pieces);
      const hasEquipment = equipment.some(([x,,z]) => containsEquipment(p.outlineM, x, z));
      if (!ws || (!skippedDesks.has(p) && !(legacy && hasEquipment))) continue;
      try {
        const node = await workstationNode(p, { ...ws, hideMonitors: ws.hideMonitors || hasEquipment }, level);
        if (level !== levelId() || planNodesForPiece(p.id).length) continue;
        scene().createNodes([{ node, parentId: level }]);
        skippedDesks.delete(p);
      } catch (error) {
        skippedDesks.add(p);
        console.warn('[plan-furniture] could not restore desk', p.id, error);
      }
    }
  }
  let customGlbResolver: typeof import('./custom-glb-store') | null = null;
  let customGlbItems: import('./workspace-library-catalog').WorkspaceLibraryItem[] = [];
  try {
    customGlbResolver = await import('./custom-glb-store');
    customGlbItems = await customGlbResolver.ensureCustomGlbModelsLoaded(2000);
  } catch {
    customGlbItems = [];
  }
  const byId = new Map(products.map((p) => [p.id, p]));
  const placedLines = match.products.filter((m) => m.placed > 0 && byId.has(m.productId)).sort((a, b) => b.placed - a.placed);
  const colourOf = new Map<string, ProductColour>(placedLines.map((m, i) => [m.productId, PRODUCT_COLOURS[i % PRODUCT_COLOURS.length]]));
  const lockedProductIds = new Set<string>();
  for (const piece of f.pieces) {
    if (!isArchitectural3DLockedPiece(piece)) continue;
    const pid = match.byPiece[piece.id];
    if (pid) lockedProductIds.add(pid);
  }
  setProductRefs([
    ...placedLines.map((m) => {
      const p = byId.get(m.productId)!;
      return { id: p.id, label: productLabel(p), description: p.description, imageUrl: p.imageUrl, colour: colourOf.get(p.id)!, finishes: p.finishes };
    }),
    ...archResult.architecturalRefs,
  ]);
  // Real product photos take priority for loose furniture cutouts; 3D-locked architectural pieces and finish swatches stay 3D.
  disposeProductCutouts();
  await loadProductCutouts(
    placedLines.map((m) => {
      const p = byId.get(m.productId);
      const url = p?.imageUrl;
      const allPiecesForProductAre3DLocked = m.typeIds.length > 0 && lockedProductIds.has(m.productId) && f.pieces.filter((pc) => match.byPiece[pc.id] === m.productId).every(isArchitectural3DLockedPiece);
      return {
        id: m.productId,
        imageUrl: url && !isSwatchCardUrl(url) && !allPiecesForProductAre3DLocked ? url : undefined,
      };
    }),
  );
  const photoProducts = new Set<string>();
  const linkedModels = new Set<string>();
  let placed = 0;
  for (const piece of f.pieces) {
    const pieceHits = planNodesForPiece(piece.id);
    const hit = pieceHits[0] ?? installed.get(piece.id);
    if (!hit) continue;
    const productId = match.byPiece[piece.id];
    const product = productId ? byId.get(productId) : undefined;
    const archLocked = isArchitectural3DLockedPiece(piece);
    const meta = { ...(hit.node.metadata as Record<string, unknown>) };

    const supplied = product?.modelGlbUrl;
    const generic = !supplied || resolveCommercialEntryFromGlbUrl(supplied) || /\/(?:api\/models|items\/commercial)\//i.test(supplied);
    // Keep measured hall banks and reading furniture when Furnish has
    // only a generic dining, bench or office substitute.
    if (piece.libraryModelId && (generic || piece.rowPathM) &&
        (meta.modelSource as {purpose?:string})?.purpose === 'specialist-layout') {
      if (product) placed++;
      for (const node of pieceHits) {
        const metadata = {...node.node.metadata as Record<string,unknown>};
        if (product) metadata.product = {id:product.id,description:product.description,
          brand:product.brand,model:product.model,finishes:product.finishes,productSpecificModel:false};
        else delete metadata.product;
        scene().updateNode(node.id,{metadata});
      }
      continue;
    }
    const meeting = !archLocked && generic ? meetingLayout(piece, product, f.pieces) : null;
    const tiled = typeof meta.tiledBayIndex === 'number';
    // Upgrade legacy commercial bays even when Furnish has no product for the row.
    if (meeting && (tiled || meeting.count > 1)) {
      const parentId = hit.node.parentId;
      if (typeof parentId !== 'string' || pieceHits.some(b =>
        (b.node.metadata as {modelSource?:{purpose?:string}})?.modelSource?.purpose === 'user-library-swap')) continue;
      const index = (node: Record<string,unknown>) =>
        (node.metadata as {tiledBayIndex?:number}).tiledBayIndex ?? 0;
      const bays = [...pieceHits].sort((a,b) => index(a.node) - index(b.node));
      const name = product ? productLabel(product) : meeting.item.name;
      const replacements = Array.from({length:meeting.count}, (_,i) => {
        const node = meetingNode(piece,meeting,parentId,i);
        const metadata = { ...(node.metadata as Record<string,unknown>),
          ...(product ? { product: { id:product.id, description:product.description,
            ...(product.finishes ? {finishes:product.finishes} : {}), productSpecificModel:meeting.exact } } : {}) };
        return { ...node, name, metadata };
      });
      for (const [i,node] of replacements.entries()) {
        const prior = bays[i];
        if (prior) {
          const { name, position, rotation, asset, metadata } = node;
          scene().updateNode(prior.id, { name, asset, metadata,
            ...(bays.length !== meeting.count ? { position, rotation } : {}) });
        } else scene().createNodes([{node,parentId}]);
      }
      if (bays.length > meeting.count) scene().deleteNodes(bays.slice(meeting.count).map(b=>b.id));
      if (product) placed++;
      if (product && meeting.exact) linkedModels.add(product.id);
      continue;
    }

    // Tiled modular bays (workstation benches & straight modular kitchen runs): keep shared modular
    // bay GLBs and sync product metadata/variant across all sibling bays without collapsing to 1 mesh.
    if (pieceHits.length > 1 || typeof meta.tiledBayIndex === 'number') {
      const upgradedBays = product ? planCommercialModularBays(piece, product) : null;
      const name = product ? productLabel(product) : planFurnitureName(piece);
      const colour = product ? colourOf.get(product.id) : undefined;
      const tint = product?.finishes?.[0]?.hex;
      const imageUrl = product?.imageUrl && /^https?:\/\/|^data:image\//i.test(product.imageUrl) ? product.imageUrl : undefined;
      if (product) placed++;
      pieceHits.forEach((bayHit, idx) => {
        const bayMeta = { ...(bayHit.node.metadata as Record<string, unknown>) };
        const baySpec = upgradedBays?.[idx];
        const nextAsset = baySpec ? { ...baySpec.match.asset, name } : { ...(bayHit.node.asset as Record<string, unknown>), name };
        const nextRot = baySpec ? [0, baySpec.match.rotationY, 0] : bayHit.node.rotation;
        if (product) {
          bayMeta.product = {
            id: product.id,
            description: product.description,
            brand: product.brand,
            model: product.model,
            imageUrl,
            ...(product.modelGlbUrl && /^https?:\/\//i.test(product.modelGlbUrl) ? { modelGlbUrl: product.modelGlbUrl } : {}),
            tint,
            colour: colour?.name,
            photo: false,
            architecturalLock: archLocked,
            ...(product.finishes?.length ? { finishes: product.finishes } : {}),
          };
        } else {
          delete bayMeta.product;
        }
        scene().updateNode(bayHit.id, { name, rotation: nextRot, metadata: bayMeta, asset: nextAsset });
      });
      continue;
    }

    // a curated commercial or free model found for an unmatched piece stays until a product is matched to it
    if (!product && meta.modelSource && !meta.product && (!meeting || meta.libraryId) && (!tracedDesk(piece) || meta.libraryId)) continue;
    delete meta.modelSource;
    delete meta.workstationPanels;
    if (archLocked) meta.architecturalLock = true;
    let asset = { ...(hit.node.asset as Record<string, unknown>) };
    let rotation = Array.isArray(hit.node.rotation) ? [...(hit.node.rotation as [number, number, number])] : [0, 0, 0];
    const colour = product ? colourOf.get(product.id) : undefined;
    const primaryFinishHex = product?.finishes?.[0]?.hex;
    const accentFinishHex = product?.finishes?.[1]?.hex;
    const tertiaryFinishHex = product?.finishes?.[2]?.hex;
    const tint = primaryFinishHex;
    const heightM = product ? productHeight(product.description, product.dims) : undefined;
    const effectiveSubtype =
      product?.subtype && (!piece.subtype || ['sofa', 'bench', 'cabinet', 'credenza', 'joinery', 'table', 'dining-table', 'meeting-table', 'screen'].includes(piece.subtype))
        ? product.subtype
        : piece.subtype;
    const effArchLocked = archLocked || isArchitectural3DLockedPiece({ ...piece, subtype: effectiveSubtype });
    if (effArchLocked) meta.architecturalLock = true;
    const glbUrl = !effArchLocked && product?.modelGlbUrl && /^https?:\/\//i.test(product.modelGlbUrl)
      ? product.modelGlbUrl
      : undefined;
    // A type-bound BOQ line keeps the 3D symbol when only a reference picture exists.
    // Photo cards must never obscure a GLB in the live viewer.
    const localCommercialEntry = glbUrl ? resolveCommercialEntryFromGlbUrl(glbUrl) : null;
    const genericDesk = localCommercialEntry && ['workstation-bay-oak', 'l-desk-corner-oak', 'l-desk-corner-black'].includes(localCommercialEntry.slug);
    const workstation = tracedDesk(piece) || (!effArchLocked && (!glbUrl || genericDesk))
      ? resolveModernWorkstationSpec({ ...piece, subtype: effectiveSubtype }, f.pieces, product) : null;

    const photo = !meeting && !workstation && !!product && !product.typeIds?.length && !glbUrl && !effArchLocked && hasProductPhoto(product.id);
    const commercialFallbackMatch = !photo && !glbUrl && !effArchLocked
      ? resolveCommercialGlbAsset({ ...piece, subtype: effectiveSubtype }, product)
      : null;
    const pascalMatch = !photo && !glbUrl && !effArchLocked && !commercialFallbackMatch
      ? resolvePascalCatalogAsset(piece, product)
      : null;
    const materialPreset = inferMaterialPreset(product);
    const glassDoors = !!product && /\b(glass\s*door|smoked\s*glass|fluted\s*glass|vitrine)\b/i.test(product.description);
    const name = product ? productLabel(product) : planFurnitureName(piece);
    const uploadedGlbMatch =
      !effArchLocked && product && customGlbResolver && customGlbItems.length > 0
        ? customGlbResolver.resolveCustomGlbForPiece({ ...piece, subtype: effectiveSubtype }, product, customGlbItems)
        : null;
    const modernWs = workstation;
    let productSpecificModel = false;
    if (uploadedGlbMatch?.directGlbUrl && product && ((!modernWs && !meeting) || uploadedGlbMatch.catalogProductId === product.id)) {
      const imageUrl = product.imageUrl && /^https?:\/\/|^data:image\//i.test(product.imageUrl)
        ? product.imageUrl
        : undefined;
      const fitted = fitFreeModel(
        { widthM: piece.widthM, depthM: piece.depthM, heightM, angle: piece.angle, facing: piece.facing },
        {
          provider: uploadedGlbMatch.brand || 'Custom GLB',
          id: uploadedGlbMatch.id,
          name,
          license: 'custom-upload',
          authors: [],
          pageUrl: uploadedGlbMatch.directGlbUrl,
          src: uploadedGlbMatch.directGlbUrl,
          dimensionsM: uploadedGlbMatch.dimensionsM,
        },
      );
      asset = {
        ...fitted.asset,
        name,
        thumbnail: imageUrl ?? uploadedGlbMatch.directThumbUrl ?? THUMB,
      };
      rotation = [0, fitted.rotationY, 0];
      productSpecificModel = uploadedGlbMatch.catalogProductId === product.id;
      if (productSpecificModel) linkedModels.add(product.id);
      meta.catalogId = uploadedGlbMatch.customModelId || uploadedGlbMatch.id;
      meta.libraryId = uploadedGlbMatch.id;
      meta.modelSource = {
        provider: uploadedGlbMatch.brand || 'Custom GLB',
        id: uploadedGlbMatch.id,
        license: 'custom-upload',
        src: uploadedGlbMatch.directGlbUrl,
        purpose: 'custom-glb-auto-priority',
      };
      delete meta.geometrySpec;
    } else if (meeting) {
      asset = { ...meeting.asset, name, thumbnail: product?.imageUrl || THUMB };
      rotation = [0,meeting.rotationY,0];
      meta.subtype = 'meeting-table';
      meta.shape = meeting.item.tags.includes('round') ? 'round' : piece.shape;
      meta.catalogId = meeting.item.id;
      meta.libraryId = meeting.item.id;
      meta.modelSource = meeting.source;
      productSpecificModel = meeting.exact;
      if (product && productSpecificModel) linkedModels.add(product.id);
      delete meta.geometrySpec;
    } else if (modernWs) {
      const imageUrl = product?.imageUrl && /^https?:\/\/|^data:image\//i.test(product.imageUrl) ? product.imageUrl : undefined;
      const recipe = toCustomModelRecipe(piece, modernWs.tint, {
        subtype: modernWs.subtype,
        heightM: modernWs.heightM,
        accentTint: modernWs.accentTint,
        tertiaryTint: modernWs.tertiaryTint,
        materialPreset: modernWs.materialPreset,
        kit: { ...deskKit([product?.model, product?.description, piece.label].join(' ')),
          ...(meta.returnOverride === 'flush' || meta.returnOverride === 'cabinet' ? { returnStyle: meta.returnOverride } : {}) },
        hideMonitors: modernWs.hideMonitors,
      });
      const model = buildCustomFurnitureGroup(recipe);
      meta.workstationPanels = workstationPanels(model, piece.centerM);
      const dims = boxOf(model);
      const src = await recipeModelUrl(recipe);
      asset = {
        id: `plan-${piece.id}`,
        category: 'furniture',
        name,
        thumbnail: imageUrl ?? THUMB,
        src,
        dimensions: dims,
        offset: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      };
      rotation = [0, 0, 0];
      meta.geometrySpec = recipe;
      const baseCode = mountedNovaBases.get(src);
      if (product && baseCode && recipe.kit?.code === baseCode.replace(/^nova-/, '')) linkedModels.add(product.id);
      meta.modelSource = {
        provider: baseCode ? 'NARBUTAS' : 'Design & Build Architectural Studio',
        id: baseCode || modernWs.subtype,
        license: baseCode ? 'custom-upload' : 'internal',
        purpose: 'modern-workstation',
      };
      delete meta.catalogId;
    } else if (glbUrl && product) {
      const imageUrl = product.imageUrl && /^https?:\/\/|^data:image\//i.test(product.imageUrl) ? product.imageUrl : undefined;
      if (localCommercialEntry) {
        // Re-check if the piece/product has a better shape/tier/room match in our commercial pack
        const smartPick = resolveCommercialGlbAsset({ ...piece, subtype: effectiveSubtype }, product)
          ?? fitCommercialGlbEntry({ ...piece, subtype: effectiveSubtype, ...(heightM ? { heightM } : {}) }, localCommercialEntry, product);
        asset = {
          ...smartPick.asset,
          name,
          thumbnail: imageUrl ?? smartPick.asset.thumbnail,
        };
        rotation = [0, smartPick.rotationY, 0];
        meta.catalogId = smartPick.slug;
        meta.modelSource = {
          provider: smartPick.entry.sourceProvider,
          id: smartPick.slug,
          license: smartPick.entry.license,
          attribution: smartPick.entry.attribution,
          src: smartPick.asset.src,
          purpose: 'commercial-pbr-match',
        };
        delete meta.geometrySpec;
      } else {
        const proxy = /\/(?:api\/models|items\/commercial)\//i.test(glbUrl);
        productSpecificModel = !proxy;
        if (productSpecificModel) linkedModels.add(product.id);
        const dimsM: [number, number, number] = product.modelGlbDimensionsM ?? [
          Math.max(0.2, piece.widthM),
          Math.max(0.2, heightM ?? 0.85),
          Math.max(0.2, piece.depthM),
        ];
        const fitted = fitFreeModel(
          { widthM: piece.widthM, depthM: piece.depthM, heightM, angle: piece.angle, facing: piece.facing },
          {
            provider: proxy ? 'BOQ Flow library' : 'Manufacturer product',
            id: product.id,
            name,
            license: proxy ? 'catalogue' : 'manufacturer',
            authors: [],
            pageUrl: glbUrl,
            src: glbUrl,
            dimensionsM: dimsM,
          },
        );
        asset = {
          ...fitted.asset,
          name,
          thumbnail: imageUrl ?? THUMB,
        };
        rotation = [0, fitted.rotationY, 0];
        meta.modelSource = {
          provider: proxy ? 'BOQ Flow library' : 'Manufacturer product',
          license: proxy ? 'catalogue' : 'manufacturer',
          src: glbUrl,
          purpose: 'plan-location-and-facing',
        };
        delete meta.geometrySpec;
        delete meta.catalogId;
      }
    } else if (photo && product) {
      photoProducts.add(product.id);
      // The product photo card stays at the plan anchor and follows its orientation.
      const recipe = toCustomModelRecipe(piece, tint, { pad: true, subtype: effectiveSubtype, ...(heightM ? { heightM } : {}) });
      try {
        const dims = boxOf(buildCustomFurnitureGroup(recipe));
        const src = await recipeModelUrl(recipe);
        asset = {
          id: `plan-${piece.id}`,
          category: 'furniture',
          name,
          thumbnail: THUMB,
          src,
          dimensions: dims,
          offset: [0, 0, 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
        };
        rotation = [0, 0, 0];
        meta.geometrySpec = recipe;
        delete meta.catalogId;
      } catch {
        asset.name = name;
      }
    } else if (commercialFallbackMatch) {
      asset = { ...commercialFallbackMatch.asset, name };
      rotation = [0, commercialFallbackMatch.rotationY, 0];
      meta.catalogId = commercialFallbackMatch.slug;
      meta.modelSource = {
        provider: commercialFallbackMatch.entry.sourceProvider,
        id: commercialFallbackMatch.slug,
        license: commercialFallbackMatch.entry.license,
        attribution: commercialFallbackMatch.entry.attribution,
      };
      delete meta.geometrySpec;
    } else if (pascalMatch) {
      asset = { ...pascalMatch.asset, name };
      rotation = [0, pascalMatch.rotationY, 0];
      meta.catalogId = pascalMatch.catalogId;
      delete meta.geometrySpec;
    } else {
      const recipe = toCustomModelRecipe(piece, tint, {
        pad: false,
        subtype: effectiveSubtype,
        ...(heightM ? { heightM } : {}),
        ...(accentFinishHex ? { accentTint: accentFinishHex } : {}),
        ...(tertiaryFinishHex ? { tertiaryTint: tertiaryFinishHex } : {}),
        ...(materialPreset ? { materialPreset } : {}),
        ...(glassDoors ? { glassDoors: true } : {}),
      });
      try {
        asset = {
          id: `plan-${piece.id}`,
          category: 'furniture',
          name,
          thumbnail: THUMB,
          src: await recipeModelUrl(recipe),
          dimensions: boxOf(buildCustomFurnitureGroup(recipe)),
          offset: [0, 0, 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
        };
        rotation = [0, 0, 0];
        meta.geometrySpec = recipe;
        delete meta.catalogId;
      } catch {
        // keep existing stand-in
      }
      asset.name = name;
    }
    if (product) {
      placed++;
      const imageUrl = product.imageUrl && (/^https?:\/\/|^data:image\//i.test(product.imageUrl)) ? product.imageUrl : undefined;
      meta.initialRotationY = rotation[1] ?? 0;
      meta.product = {
        id: product.id,
        productSpecificModel,
        description: product.description,
        brand: product.brand,
        model: product.model,
        imageUrl,
        ...(product.modelGlbUrl && /^https?:\/\//i.test(product.modelGlbUrl) ? { modelGlbUrl: product.modelGlbUrl } : {}),
        tint,
        colour: colour?.name,
        photo: photo && !uploadedGlbMatch,
        architecturalLock: archLocked,
        ...(product.finishes?.length ? { finishes: product.finishes } : {}),
        ...(heightM ? { heightM } : {}),
      };
    } else {
      delete meta.initialRotationY;
      delete meta.product;
    }
    scene().updateNode(hit.id, { name, rotation, metadata: meta, asset });
  }
  clearMeetingChairs(scene());
  if (!opts.openingsPending?.()) syncWorkstationDividers(f);
  return {
    match,
    placed,
    withPhotos: photoProducts.size,
    linkedModels: linkedModels.size,
    productReview: [...colourOf].map(([id, colour]) => {
      const p = byId.get(id)!;
      return { id, label: productLabel(p), linked: linkedModels.has(id), colour: colour.hex,
        finishes: (p.finishes ?? []).map(f => [f.role, f.name, f.code].filter(Boolean).join(' ')) };
    }),
    handledArchitecturalIds: [...archResult.handledProductIds],
  };
}
