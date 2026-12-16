// features/furniture/commercial-glb-catalog.ts
// Variant-aware commercial 3D furniture GLB resolver & modular bay tiler backed by the
// visually-verified CC-BY-4.0 asset pack (`public/items/commercial/manifest.json`).
//
// Zero runtime proxy latency: resolves subtype × shape × sizeBand × room/sector × budgetTier
// locally in <1 ms and returns an absolute URL so @pascal-app/viewer loads directly from
// same-origin `/items/commercial/...` (or NEXT_PUBLIC_COMMERCIAL_GLB_CDN_URL) rather than
// redirecting relative paths to editor.pascal.app.

import type { AssetInput } from '@pascal-app/core';
import manifestJson from '../../../public/items/commercial/manifest.json';
import type { MatchProduct } from './match-products';
import type { PlanPieceLike } from './pascal-catalog-map';

export interface CommercialGlbEntry {
  id: string;
  slug: string;
  name: string;
  priorityGroup: 'P1-office' | 'P2-hotel' | 'P3-kitchen' | 'P4-custom-statement' | string;
  subtypes: string[];
  shapes: string[];
  sizeBand: string;
  sectors: string[];
  budgetTiers: string[];
  tileableBay?: boolean;
  src: string;
  thumbnail: string;
  cdnSrc?: string;
  cdnThumbnail?: string;
  dimensionsM: [number, number, number];
  facingAxis: string;
  fileBytes: number;
  triangles: number;
  extensions: string[];
  sourceProvider: string;
  sourceId: string;
  sourceUrl: string;
  license: string;
  attribution: string;
}

export interface CommercialGlbMatch {
  slug: string;
  entry: CommercialGlbEntry;
  asset: AssetInput;
  rotationY: number;
}

export interface ModularBayPlacement {
  bayIndex: number;
  bayCount: number;
  centerM: { x: number; y: number };
  widthM: number;
  depthM: number;
  match: CommercialGlbMatch;
}

export const COMMERCIAL_GLB_MODELS: readonly CommercialGlbEntry[] = (
  manifestJson as unknown as { models: CommercialGlbEntry[] }
).models;

export const COMMERCIAL_GLB_BY_SLUG = new Map<string, CommercialGlbEntry>(
  COMMERCIAL_GLB_MODELS.map((m) => [m.slug, m]),
);

/**
 * Transparent upgrade map for legacy Poly Haven IDs stored in older Supabase catalog rows
 * or scene snapshots — automatically routes outdated antique/rustic proxies to modern
 * visually-verified commercial GLBs with zero latency.
 */
export const LEGACY_POLYHAVEN_UPGRADE_MAP: Readonly<Record<string, string>> = {
  modern_arm_chair_01: 'task-chair-mesh',
  mid_century_lounge_chair: 'lounge-armchair-boucle',
  dining_chair_02: 'hotel-dining-chair-leather',
  bar_chair_round_01: 'hotel-bar-stool-charcoal',
  painted_wooden_bench: 'hotel-bench-tufted',
  Ottoman_01: 'pouf-round-charcoal',
  Sofa_01: 'lounge-sofa-3seat-dark',
  metal_office_desk: 'workstation-bay-oak',
  dining_table: 'meeting-table-rect-2m',
  round_wooden_table_01: 'meeting-table-round',
  modern_coffee_table_01: 'coffee-table-walnut',
  coffee_table_round_01: 'coffee-table-round-glass',
  side_table_01: 'side-table-marble',
  ClassicConsole_01: 'bar-table-walnut',
  ClassicNightstand_01: 'hotel-nightstand-walnut',
  vintage_day_bed: 'hotel-bed-single-oak',
  GothicBed_01: 'hotel-bed-king-tufted',
  modern_wooden_cabinet: 'credenza-modern-white-oak',
  chinese_commode: 'hotel-dresser-walnut',
  drawer_cabinet: 'pedestal-mobile-rolling',
  steel_frame_shelves_01: 'shelving-steel-oak',
  pachira_aquatica_01: 'statement-plant-tropical',
  modern_ceiling_lamp_01: 'statement-chandelier-linear',
  ornate_mirror_01: 'hotel-mirror-black',
  chinese_screen_panels: 'whiteboard-mobile',
};

/**
 * Hardened brand-aware commercial GLB resolver: maps real products from the shared
 * Supabase brands DB (NARBUTAS, M&W, Ottimo, Arper, B&T Design, Nurus, Teknion ME,
 * Raha, Cloud Nine, Danube Home, Home Centre, HADID, FREZZA, Ofifran, Dauphin, Sedus)
 * directly to a verified commercial PBR GLB slug with zero legacy Poly Haven fallbacks.
 */
export function resolveBrandModelToCommercialSlug(
  brand = '',
  model = '',
  subtype = '',
  shape = '',
): string | null {
  const hay = `${brand} ${model} ${subtype} ${shape}`.toLowerCase();
  // NARBUTAS signature series
  if (/narbutas|\bnova\s*u\b|\bnova\s*wood\b|\bzedo\b|\bd[- ]?chair\b|\bofy\b|\bsandie\b|\bsurf\b|\bt[ -]?easy\b|\btwist\s*&?\s*sit\b|\bsilent\s*room\b|\bsonus\b/.test(hay)) {
    if (/sit[- ]?stand|active|motion|b[- ]?active|q[- ]?active/.test(hay)) return 'workstation-sitstand';
    if (/nova|zedo|workstation|bench\s*desk/.test(hay) && !/meeting|conference|chair|lounge/.test(hay)) return 'workstation-bay-oak';
    if (/sandie.*exec|north\s*cape|d[- ]?chair.*exec|executive.*chair/.test(hay)) return 'executive-chair-leather';
    if (/ofy|surf/.test(hay)) return 'task-chair-mesh-compact';
    if (/d[- ]?chair|task.*chair|swivel/.test(hay)) return 'task-chair-mesh';
    if (/wind|polytone|ciff|moon|eva|conference.*chair/.test(hay)) return 'conference-chair-ribbed';
    if (/twist.*sit|vegas|kopa|danae|tula|salida|lounge/.test(hay)) return 'lounge-armchair-boucle';
    if (/flip[- ]?top|forum|nova.*meeting|zedo.*meeting|meeting.*table/.test(hay)) return 'meeting-table-rect-2m';
    if (/silent\s*room|sonus|booth|pod/.test(hay)) return 'banquette-corner-l';
    if (/domino.*reception|choice.*cabinet/.test(hay)) return 'credenza-modern-white-oak';
  }
  // Hospitality & Beddings brands (Raha, Cloud Nine, Danube Home, Home Centre, HADID)
  if (/bed|mattress|raha|cloud\s*nine/.test(hay) && !/bedside|nightstand/.test(hay)) {
    if (/single|twin|bunk/.test(hay)) return /grey|gray|fabric|tuft/.test(hay) ? 'hotel-bed-single-grey' : 'hotel-bed-single-oak';
    if (/brass|gold|royal/.test(hay)) return 'hotel-bed-king-brass';
    if (/queen|160|150/.test(hay)) return 'hotel-bed-queen-tufted';
    return 'hotel-bed-king-tufted';
  }
  if (/nightstand|bedside/.test(hay)) return 'hotel-nightstand-walnut';
  if (/wardrobe|closet/.test(hay)) return /mirror/.test(hay) ? 'hotel-wardrobe-mirrored' : 'hotel-wardrobe-sliding';
  if (/dresser|chest/.test(hay)) return 'hotel-dresser-walnut';
  // Workstations & Desks (Ottimo, M&W, Nurus, Ofifran, FREZZA, Teknion)
  if (/sit[- ]?stand|height[- ]?adjust/.test(hay)) return 'workstation-sitstand';
  if (/l[- ]?desk|l[- ]?shape.*desk|corner.*desk|return/.test(hay)) {
    return /executive|director|manager/.test(hay) ? 'l-desk-executive-return' : /black|dark|charcoal/.test(hay) ? 'l-desk-corner-black' : 'l-desk-corner-oak';
  }
  if (/workstation|benching|face\s*to\s*face|single\s*line|cluster/.test(hay)) return 'workstation-bay-oak';
  if (/executive.*desk|manager.*table|directional/.test(hay)) return 'desk-executive-oak';
  // Seating & Lounges
  if (/u[- ]?sofa|u[- ]?shape.*sofa/.test(hay)) return 'u-sofa-lounge';
  if (/l[- ]?sofa|sectional|corner.*sofa/.test(hay)) return /chaise/.test(hay) ? 'l-sofa-chaise-right' : 'l-sofa-sectional-corner';
  if (/\bsofa\b|settee|loveseat/.test(hay)) return /leather/.test(hay) ? 'lounge-sofa-leather' : /ecru|cream|white|ivory/.test(hay) ? 'lounge-sofa-3seat-ecru' : 'lounge-sofa-3seat-dark';
  if (/armchair|lounge\s*chair/.test(hay)) return /emerald/.test(hay) ? 'statement-lounge-emerald' : /velvet/.test(hay) ? 'lounge-armchair-velvet' : /round|curved|tub/.test(hay) ? 'lounge-armchair-curved' : 'lounge-armchair-boucle';
  if (/pouf|ottoman/.test(hay)) return /square|cream/.test(hay) ? 'pouf-square-cream' : 'pouf-round-charcoal';
  if (/executive.*chair|high[- ]?back/.test(hay)) return 'executive-chair-leather';
  if (/task.*chair|office.*chair|operator|ergonomic.*chair/.test(hay)) return 'task-chair-mesh';
  if (/conference.*chair/.test(hay)) return 'conference-chair-ribbed';
  if (/visitor.*chair|training.*chair|sled/.test(hay)) return 'visitor-chair-mesh';
  // Retail / Shelving / Storage / Tables
  if (/coffee.*table/.test(hay)) return /round|glass/.test(hay) ? 'coffee-table-round-glass' : /marble|gold/.test(hay) ? 'coffee-table-marble-gold' : 'coffee-table-walnut';
  if (/meeting.*table|boardroom|conference.*table/.test(hay)) return /round|circular/.test(hay) ? 'meeting-table-round' : /boardroom|long|large/.test(hay) ? 'meeting-table-rect-long' : 'meeting-table-rect-2m';
  if (/shelv|bookcase|gondola|display.*rack/.test(hay)) return /walnut|dark/.test(hay) ? 'shelving-steel-walnut' : 'shelving-steel-oak';
  if (/archive|filing|locker|storage.*rack/.test(hay)) return 'storage-rack-archive';
  if (/pedestal/.test(hay)) return 'pedestal-mobile-rolling';
  if (/credenza|sideboard|reception/.test(hay)) return 'credenza-modern-white-oak';
  return null;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Resolve a commercial GLB or thumbnail path to an absolute URL that @pascal-app/viewer
 * loads directly (avoiding its relative-path fallback to https://editor.pascal.app).
 */
export function resolveCommercialAssetUrl(
  relativePath: string,
  cdnUrl?: string,
  originOverride?: string,
): string {
  if (cdnUrl && /^https?:\/\//i.test(cdnUrl)) return cdnUrl;
  const cdnBase = (
    typeof process !== 'undefined' ? process.env?.NEXT_PUBLIC_COMMERCIAL_GLB_CDN_URL || '' : ''
  )
    .trim()
    .replace(/\/+$/, '');
  if (cdnBase && /^https?:\/\//i.test(cdnBase)) {
    const cleanRel = relativePath.replace(/^\/items\/commercial\//, '').replace(/^\/+/, '');
    return `${cdnBase}/${cleanRel}`;
  }
  const clean = relativePath.startsWith('/') ? relativePath : `/${relativePath}`;
  if (originOverride && /^https?:\/\//i.test(originOverride)) {
    return `${originOverride.replace(/\/+$/, '')}${clean}`;
  }
  if (typeof window !== 'undefined' && window.location?.origin && /^https?:\/\//i.test(window.location.origin)) {
    return `${window.location.origin}${clean}`;
  }
  return clean;
}

/**
 * If a BOQ Flow `modelGlbUrl` points to `/api/models/glb/<id>.glb` and `<id>` matches
 * either a commercial slug or a legacy Poly Haven proxy, return the verified local/CDN
 * commercial entry so the browser loads it instantaneously with full PBR materials.
 */
export function resolveCommercialEntryFromGlbUrl(glbUrl?: string): CommercialGlbEntry | null {
  if (!glbUrl) return null;
  const m = glbUrl.match(/\/(?:api\/models\/glb|items\/commercial)\/([^/?#]+?)(?:\/model)?\.glb(?:[?#]|$)/i);
  if (!m) return null;
  const rawId = decodeURIComponent(m[1]);
  const direct = COMMERCIAL_GLB_BY_SLUG.get(rawId);
  if (direct) return direct;
  const upgradedSlug = LEGACY_POLYHAVEN_UPGRADE_MAP[rawId];
  return upgradedSlug ? (COMMERCIAL_GLB_BY_SLUG.get(upgradedSlug) ?? null) : null;
}

function normalizeShape(shape?: string, text = ''): string {
  const s = (shape || '').toLowerCase();
  if (s === 'round' || s === 'circle' || /\b(round|circular|ø|dia\.?)\b/i.test(text)) return 'round';
  if (s === 'oval' || /\boval|elliptical\b/i.test(text)) return 'oval';
  if (s === 'curved' || /\bcurved|crescent|barrel|arc\b/i.test(text)) return 'curved';
  if (s === 'l-shape' || s === 'l' || /\bl[- ]?shape|corner|with\s+(?:side\s+)?return\b/i.test(text)) return 'l-shape';
  if (/\bu[- ]?shape|u[- ]?sectional\b/i.test(text)) return 'u-shape';
  return 'rectangular';
}

function inferSector(room?: string, text = ''): 'office' | 'hotel' | 'kitchen' | null {
  const hay = `${room ?? ''} ${text}`.toLowerCase();
  if (/\b(kitchen|kitchenette|pantry|scullery|chef|cook|galley|catering|coffee\s*point)\b/.test(hay)) return 'kitchen';
  if (/\b(hotel|suite|guest\s*room|bedroom|master\s*bed|lobby|restaurant|cafe|caf[eé]|bistro|bar|lounge\s*bar|resort|hospitality|raha|cloud\s*nine|minotti|poliform)\b/.test(hay)) {
    return 'hotel';
  }
  if (/\b(office|workstation|boardroom|conference|meeting|executive|workspace|open\s*plan|staff|reception|study|narbutas|teknion|sedus|nurus|steelcase|herman\s*miller|arper|frezza|las)\b/.test(hay)) {
    return 'office';
  }
  return null;
}

function inferTier(text = ''): 'budgetary' | 'mid' | 'high' | null {
  const t = text.toLowerCase();
  if (/\b(luxury|5[- ]?star|7[- ]?star|executive|presidential|marble|brass|gold|velvet|leather|fluted|tufted|chandelier|minotti|poliform|arper|herman\s*miller|steelcase|cloud\s*nine)\b/.test(t)) {
    return 'high';
  }
  if (/\b(budget|economy|basic|compact|student|hostel|standard)\b/.test(t)) {
    return 'budgetary';
  }
  return 'mid';
}

function inferEffectiveSubtype(piece: PlanPieceLike & { room?: string }, product?: MatchProduct): string | null {
  const room = (piece.room ?? '').toLowerCase();
  const explicitText = `${product?.brand ?? ''} ${product?.model ?? ''} ${product?.description ?? ''} ${piece.label ?? ''}`.toLowerCase();
  const text = `${explicitText} ${room}`;
  const sub = (product?.subtype || piece.subtype || '').toLowerCase().trim();
  const shape = normalizeShape(product?.shape || piece.shape, text);
  const maxHoriz = Math.max(piece.widthM, piece.depthM);

  // Room-context guards: match both normalized MuPDF room tokens (`office`, `meeting`)
  // and full plan room names (`OPEN OFFICE CUBICLES`, `MEETING ROOM-1`, `PRINTER AREA`, `LAN ROOM`).
  if (/\b(printer|print\s*area|copy\s*room|repro)\b/.test(room) || /\b(office\s*printer|printer\s*area)\b/.test(explicitText)) {
    if (piece.kind !== 'seat' && piece.kind !== 'sanitary' && piece.kind !== 'plant' && piece.kind !== 'joinery') {
      return maxHoriz <= 1.5 ? 'printer' : 'credenza';
    }
  }
  if (/\b(lan\s*room|server\s*room|it\s*room|comms\s*room|mdf|idf)\b/.test(room)) {
    if (piece.kind === 'storage' || piece.kind === 'equipment' || sub === 'cabinet' || sub === 'rack') {
      return 'server-rack';
    }
  }
  if (/\b(document\s*room|archive|store\b|storage\s*room)\b/.test(room)) {
    if (piece.kind === 'storage' || sub === 'cabinet' || sub === 'shelving') {
      return 'storage-rack';
    }
  }
  if (room === 'meeting' || /\b(meeting\s*room|conference|boardroom)\b/.test(room)) {
    if (piece.kind === 'seat' && sub !== 'stool' && sub !== 'bench' && maxHoriz <= 0.92) {
      return 'task-chair'; // scored with room='meeting' -> conference-chair-ribbed
    }
  }
  if (room === 'office' || /\b(open\s*office|cubicle|workstation|single\s*office|personal\s*office|staff\s*office)\b/.test(room)) {
    if (piece.kind === 'seat' && (sub === 'armchair' || sub === 'chair' || sub === 'dining-chair') && maxHoriz <= 0.88) {
      return /\b(single\s*office|personal\s*office)\b/.test(`${room} ${explicitText}`) ? 'visitor-chair' : 'task-chair';
    }
  }

  // Square / corner L-shaped office cubicle bays (1.35..2.05m x 1.35..2.05m) map to l-desk-corner-oak
  const minHoriz = Math.min(piece.widthM, piece.depthM);
  if ((sub === 'workstation' || sub === 'desk') && maxHoriz >= 1.35 && maxHoriz <= 2.1 && minHoriz >= 1.25 && minHoriz <= 2.1) {
    return 'l-desk';
  }

  if (sub === 'desk' && shape === 'l-shape') return 'l-desk';
  if (sub === 'sofa' && shape === 'l-shape') return 'l-sofa';

  // Strict explicit-intent gating for equipment & appliance: never fall back to random microwaves/monitors/racks
  if (sub === 'equipment' || sub === 'appliance') {
    if (/\b(tv\s*screen|television|65["']?|55["']?|75["']?|smart\s*tv)\b/.test(explicitText)) return 'tv';
    if (/\b(desktop\s*monitor|monitor\s*&\s*keyboard|computer|desktop\s*pc|workstation\s*pc)\b/.test(explicitText)) return 'computer';
    if (/\b(printer|copier|photocopier|mfp|scanner|plotter)\b/.test(text)) return 'printer';
    if (/\bshredder\b/.test(explicitText)) return 'shredder';
    if (/\b(server|lan\s*room|network\s*rack|rack\s*cabinet|ups\s*rack)\b/.test(text)) return 'server-rack';
    if (/\b(fridge|refrigerator|freezer)\b/.test(explicitText)) return 'refrigeration';
    if (/\bmicrowave\b/.test(explicitText)) return 'microwave';
    if (/\b(coffee|espresso)\b/.test(explicitText)) return 'coffee-machine';
    if (/\bmonitor\b/.test(explicitText)) return 'monitor';
    if (/\blaptop\b/.test(explicitText)) return 'laptop';
    if (/\b(extinguisher|fire\s*safety)\b/.test(explicitText)) return 'fire-extinguisher';
    if (/\b(trash|waste\s*bin|dustbin)\b/.test(explicitText)) return 'trash-bin';
    if (/\b(range|stove|cooktop|oven)\b/.test(explicitText)) return 'cooking-range';
    if (/\bsink\b/.test(explicitText)) return 'sink-unit';
    return null;
  }

  // Strict explicit-intent gating for screen: generic partitions/dividers stay custom geometry,
  // only explicit TVs, whiteboards, projectors, or framed art load AV/art GLBs.
  if (sub === 'screen') {
    if (/\b(tv|television|tv\s*screen|65["']?|55["']?|75["']?|smart\s*tv|display\s*screen|digital\s*signage)\b/.test(explicitText)) return 'tv';
    if (/\b(whiteboard|dry\s*erase|marker\s*board)\b/.test(explicitText)) return 'whiteboard';
    if (/\bprojector\b/.test(explicitText)) return 'projector';
    if (/\b(art|artwork|painting|canvas|gallery)\b/.test(explicitText)) return 'wall-art';
    return null;
  }
  if (sub) return sub;

  switch (piece.kind) {
    case 'seat':
      if (/\b(visitor|guest|cantilever)\b/.test(text)) return 'visitor-chair';
      if (/\b(task|office|swivel|ergonomic|mesh|executive)\b/.test(text)) return 'task-chair';
      if (/\b(bar|counter)\s*stool|\bstool\b/.test(text)) return 'stool';
      if (/\b(armchair|lounge|club|barrel|accent)\b/.test(text)) return 'armchair';
      if (/\b(bench)\b/.test(text)) return 'bench';
      return 'dining-chair';
    case 'sofa':
      if (shape === 'l-shape') return 'l-sofa';
      if (/\bpouf|ottoman\b/.test(text)) return 'pouf';
      return 'sofa';
    case 'desk':
      return shape === 'l-shape' ? 'l-desk' : 'desk';
    case 'table':
      if (/\bcoffee|cocktail|low\b/.test(text) || (piece.heightM && piece.heightM <= 0.52)) return 'coffee-table';
      if (/\bmeeting|conference|boardroom\b/.test(text)) return 'meeting-table';
      if (/\bbar|pub|high\b/.test(text) || (piece.heightM && piece.heightM >= 0.92)) return 'bar-table';
      return 'dining-table';
    case 'side-table':
      return /\bnight|bedside\b/.test(text) ? 'bedside-table' : 'side-table';
    case 'bed':
      return Math.min(piece.widthM, piece.depthM) <= 1.28 ? 'single-bed' : 'double-bed';
    case 'storage':
      if (/\b(server|lan|network\s*rack)\b/.test(text)) return 'server-rack';
      if (/\b(archive|document\s*room|store\s*rack|wire\s*rack|heavy\s*duty\s*rack)\b/.test(text)) return 'storage-rack';
      if (/\bwardrobe|closet|armoire\b/.test(text)) return 'wardrobe';
      if (/\bpedestal|filing\b/.test(text)) return 'pedestal';
      if (/\bshelf|shelving|bookcase|rack\b/.test(text)) return 'shelving';
      if (/\bdresser|chest\b/.test(text)) return 'dresser';
      if (/\bcredenza|sideboard\b/.test(text)) return 'credenza';
      return 'cabinet';
    case 'screen':
      if (/\b(tv|television|tv\s*screen|65["']?|55["']?|75["']?|display\s*screen)\b/.test(explicitText)) return 'tv';
      if (/\b(whiteboard|dry\s*erase)\b/.test(explicitText)) return 'whiteboard';
      if (/\bprojector\b/.test(explicitText)) return 'projector';
      if (/\b(art|artwork|painting|canvas)\b/.test(explicitText)) return 'wall-art';
      return null;
    case 'equipment':
      if (/\b(printer|copier|photocopier|mfp|scanner)\b/.test(text)) return 'printer';
      if (/\bshredder\b/.test(explicitText)) return 'shredder';
      if (/\b(server|lan|network\s*rack)\b/.test(text)) return 'server-rack';
      if (/\b(fridge|refrigerator)\b/.test(explicitText)) return 'refrigeration';
      if (/\bmicrowave\b/.test(explicitText)) return 'microwave';
      if (/\b(coffee|espresso)\b/.test(explicitText)) return 'coffee-machine';
      if (/\bmonitor\b/.test(explicitText)) return 'monitor';
      if (/\blaptop\b/.test(explicitText)) return 'laptop';
      if (/\b(computer|desktop\s*pc)\b/.test(explicitText)) return 'computer';
      if (/\bextinguisher\b/.test(explicitText)) return 'fire-extinguisher';
      if (/\b(trash|waste|bin)\b/.test(explicitText)) return 'trash-bin';
      if (/\b(range|stove|oven)\b/.test(explicitText)) return 'cooking-range';
      if (/\bsink\b/.test(explicitText)) return 'sink-unit';
      return null;
    case 'plant':
      return 'plant';
    default:
      return null;
  }
}

/** Subtypes that should keep bespoke CAD-outline custom geometry (no matching open GLB yet). */
const BESPOKE_NON_GLB_SUBTYPES = new Set([
  'curved-sofa',
  'reception-counter',
  'retail-kiosk',
  'island',
  'slat-screen',
  'feature-column',
  'ss-worktop',
  'prep-table',
  'extract-hood',
  'wc',
  'shower',
  'bathtub',
  'urinal',
]);

/**
 * Score and pick the single best-matching commercial GLB from the 68-model manifest.
 */
export function pickCommercialGlbEntry(
  piece: PlanPieceLike & { room?: string },
  product?: MatchProduct,
): CommercialGlbEntry | null {
  const subtype = inferEffectiveSubtype(piece, product);
  if (!subtype || BESPOKE_NON_GLB_SUBTYPES.has(subtype)) return null;
  if (piece.kind === 'sanitary' && subtype !== 'sink-unit') return null;

  // Keep long bespoke banquettes or non-L booths as custom geometry unless L-corner banquette
  if (subtype === 'banquette' && normalizeShape(piece.shape, piece.label) !== 'l-shape') return null;
  if (subtype === 'booth' && normalizeShape(piece.shape, piece.label) !== 'l-shape') return null;
  // Single desk/workstation fits up to 2.2m; larger clusters use planCommercialModularBays()
  if (subtype === 'workstation' && Math.max(piece.widthM, piece.depthM) > 2.2) return null;

  const text = `${product?.brand ?? ''} ${product?.model ?? ''} ${product?.description ?? ''} ${piece.label ?? ''} ${piece.room ?? ''}`.toLowerCase();
  const shape = normalizeShape(product?.shape || piece.shape, text);
  const sector = inferSector(piece.room, text);
  const tier = inferTier(text);

  const candidates = COMMERCIAL_GLB_MODELS.filter((m) => {
    // Prevent specialized IT/AV/pantry models (server rack, microwave, monitors, printers) from
    // matching generic 'cabinet', 'equipment', 'appliance', or 'screen' pieces unintentionally.
    if (subtype === 'cabinet' && m.slug === 'server-rack-lan') return false;
    if (subtype === 'coffee-table' && (shape === 'round' || shape === 'rectangular') && !m.shapes.includes(shape)) return false;
    return m.subtypes.includes(subtype);
  });
  if (!candidates.length) return null;

  let best: CommercialGlbEntry | null = null;
  let bestScore = -Infinity;

  for (const m of candidates) {
    let score = 0;

    // 1. Primary subtype specificity (first subtype listed on the model is its exact purpose)
    if (m.subtypes[0] === subtype) score += 20;
    else score += 10;

    // 2. Shape fidelity (critical for L-desks, L-sofas, round tables, curved chairs)
    if (m.shapes.includes(shape)) score += 16;
    else if (shape === 'l-shape' || shape === 'round' || shape === 'u-shape') score -= 14;

    // 3. Sector / room alignment (office vs hotel vs kitchen)
    if (sector) {
      if (m.sectors[0] === sector) score += 10;
      else if (m.sectors.includes(sector)) score += 5;
    }

    // 4. Budget / style tier alignment
    if (tier && m.budgetTiers.includes(tier)) score += 4;

    // 5. Semantic keyword alignment (executive, leather, velvet, marble, brass, fluted, king/queen, chandelier, floor/table lamp)
    const slugWords = `${m.slug} ${m.name}`.toLowerCase();
    if (/\b(executive|manager|director|ceo)\b/.test(text)) {
      if (m.sizeBand === 'executive' || /\bexecutive\b/.test(m.slug)) score += 12;
      else if (/\b(executive|leather|return|marble)\b/.test(slugWords)) score += 5;
    }
    if (/\b(high[- ]?back)\b/.test(text) && /high[- ]?back/i.test(m.name)) score += 6;
    if (/\b(conference|boardroom|meeting)\b/.test(text)) {
      if (m.sizeBand === 'conference' || /\b(conference|ribbed|meeting)\b/.test(m.slug)) score += 12;
      else if (/\b(conference|ribbed|meeting)\b/.test(slugWords)) score += 6;
    } else if (subtype === 'task-chair' && m.slug === 'task-chair-mesh' && !/\b(executive|manager|director|ceo|leather)\b/.test(text)) {
      score += 6;
    }
    if (/\b(sit[- ]?stand|height[- ]?adjustable|standing)\b/.test(text) && /sitstand/.test(m.slug)) score += 12;
    if (/\b(mesh|ergonomic|task)\b/.test(text) && /mesh/.test(m.slug)) score += 8;
    if (/\b(leather)\b/.test(text)) {
      if (/leather/.test(m.slug)) score += 8;
      else if (/leather/.test(slugWords)) score += 4;
    }
    if (/\b(velvet|emerald)\b/.test(text) && /velvet/.test(slugWords)) score += 6;
    if (/\b(marble|gold|brass)\b/.test(text) && /\b(marble|gold|brass)\b/.test(slugWords)) score += 7;
    if (/\b(fluted|slat|reeded)\b/.test(text) && /fluted/.test(slugWords)) score += 8;
    if (/\b(mirror)\b/.test(text) && /mirrored/.test(m.slug)) score += 6;
    if (/\b(king|master|suite)\b/.test(text) && /king/.test(m.slug)) score += 7;
    if (/\b(queen)\b/.test(text) && /queen/.test(m.slug)) score += 7;
    if (/\b(chandelier|pendant|island\s*light)\b/.test(text) && /chandelier/.test(m.slug)) score += 12;
    if (/\b(floor\s*lamp|standing\s*lamp)\b/.test(text) && /floor-lamp/.test(m.slug)) score += 12;
    if (/\b(table\s*lamp|bedside\s*lamp)\b/.test(text) && /table-lamp/.test(m.slug)) score += 12;
    if (/\b(counter\s*stool)\b/.test(text) && /counter-stool/.test(m.slug)) score += 8;
    if (/\b(bar\s*stool)\b/.test(text) && /bar-stool/.test(m.slug)) score += 8;
    if (/\b(u[- ]?shape|u[- ]?sectional)\b/.test(text) && /u-sofa/.test(m.slug)) score += 12;
    if (/\b(printer|copier|mfp|scanner)\b/.test(text) && /printer/.test(m.slug)) score += 14;
    if (/\bshredder\b/.test(text) && /shredder/.test(m.slug)) score += 14;
    if (/\b(tv|television|65|75|tv\s*screen)\b/.test(text) && /tv-display-65/.test(m.slug)) score += 12;
    if (/\b(stand|55)\b/.test(text) && /tv-display-stand/.test(m.slug)) score += 8;
    if (/\b(server|lan\s*room|network\s*rack)\b/.test(text) && /server-rack/.test(m.slug)) score += 14;
    if (/\b(archive|document\s*room|heavy)\b/.test(text) && /storage-rack-archive/.test(m.slug)) score += 12;
    if (/\b(store|wire\s*rack|pantry\s*rack)\b/.test(text) && /storage-rack-black/.test(m.slug)) score += 10;
    if (/\b(mobile|rolling|wheel)\b/.test(text) && /whiteboard-mobile/.test(m.slug)) score += 10;
    if (/\b(wall|mounted)\b/.test(text) && /whiteboard-wall/.test(m.slug)) score += 10;
    if (/\b(espresso|cafe|barista|commercial)\b/.test(text) && /coffee-machine-commercial/.test(m.slug)) score += 10;
    if (/\b(drip|compact|maker)\b/.test(text) && /coffee-maker-pantry/.test(m.slug)) score += 8;
    if (/\b(visitor|guest|cantilever)\b/.test(text) && /visitor-chair/.test(m.slug)) score += 12;
    if (/\b(ultrawide|curved)\b/.test(text) && /monitor-ultrawide/.test(m.slug)) score += 10;
    if (subtype === 'l-desk' && m.slug === 'l-desk-corner-oak' && !/\b(black|dark|executive|return)\b/.test(text)) score += 3;

    // 6. Natural metric footprint closeness (avoids stretching small models onto large footprints)
    const [natW, , natD] = m.dimensionsM;
    const natMax = Math.max(natW, natD, 0.2);
    const natMin = Math.min(natW, natD, 0.2);
    const planMax = Math.max(piece.widthM, piece.depthM, 0.2);
    const planMin = Math.min(piece.widthM, piece.depthM, 0.2);
    const errMax = Math.abs(natMax - planMax) / Math.max(natMax, planMax);
    const errMin = Math.abs(natMin - planMin) / Math.max(natMin, planMin);
    score -= 10 * Math.min(1, errMax + errMin * 0.6);

    if (score > bestScore || (score === bestScore && best && m.fileBytes < best.fileBytes)) {
      best = m;
      bestScore = score;
    }
  }

  return best;
}

/**
 * Fit a verified commercial GLB cleanly to a drawing piece's footprint and canonical facing,
 * with aspect-safe clamping so chairs, beds, stools, and sculptural pieces never warp.
 */
export function fitCommercialGlbEntry(
  piece: PlanPieceLike,
  entry: CommercialGlbEntry,
  product?: MatchProduct,
  originOverride?: string,
): CommercialGlbMatch {
  const [natW, natH, natD] = entry.dimensionsM;
  const targetW = Math.max(0.2, piece.widthM);
  const targetD = Math.max(0.2, piece.depthM);
  const targetH = product?.dims?.h && product.dims.h > 0.2 ? product.dims.h : piece.heightM || natH;

  const isFixedNativeSize =
    entry.slug === 'tv-display-65' ||
    entry.slug === 'desktop-pc-set' ||
    entry.slug === 'monitor-ultrawide' ||
    entry.slug === 'laptop-modern';
  const isProportional =
    piece.kind === 'seat' ||
    piece.kind === 'plant' ||
    entry.subtypes.includes('lamp') ||
    entry.subtypes.includes('pouf') ||
    entry.subtypes.includes('stool') ||
    entry.slug === 'office-printer-mfp';

  const swapHoriz = natD > natW * 1.15 && targetW >= targetD;
  let rw: number;
  let rh: number;
  let rd: number;

  // MuPDF defaults seat/sofa/bed heightM to seat/mattress height (0.45-0.55m), NOT full backrest height (~0.95-1.4m).
  const hasExplicitFullHeight = Boolean(product?.dims?.h && product.dims.h > 0.2) || (piece.heightM ?? 0) > 0.65;

  if (isFixedNativeSize) {
    // TV viewing-angle cones (1.92x1.32m) and desktop PC icons keep true native architectural dimensions
    rw = 1;
    rh = 1;
    rd = 1;
  } else if (isProportional) {
    const planMax = Math.max(targetW, targetD);
    const natMax = Math.max(natW, natD, 0.2);
    const u = clamp(planMax / natMax, 0.85, 1.2);
    rw = u;
    rd = u;
    rh = hasExplicitFullHeight ? clamp(targetH / Math.max(natH, 0.2), 0.85, 1.2) : u;
  } else {
    const rawW = (swapHoriz ? targetD : targetW) / Math.max(natW, 0.2);
    const rawD = (swapHoriz ? targetW : targetD) / Math.max(natD, 0.2);
    // Guard against extreme distortion on sofas, beds & corner L-desks
    const maxRatio = piece.kind === 'bed' || piece.kind === 'sofa' || entry.slug.startsWith('l-desk-') ? 1.38 : 1.75;
    const minRatio = piece.kind === 'bed' || piece.kind === 'sofa' || entry.slug.startsWith('l-desk-') ? 0.72 : 0.55;
    rw = clamp(rawW, minRatio, maxRatio);
    rd = clamp(rawD, minRatio, maxRatio);
    rh =
      (piece.kind === 'sofa' || piece.kind === 'bed') && !hasExplicitFullHeight
        ? 1
        : clamp(targetH / Math.max(natH, 0.2), 0.78, 1.3);
  }

  const hasFacing = typeof piece.facing === 'number' && Number.isFinite(piece.facing);
  const rotationY = hasFacing
    ? Math.PI / 2 - (piece.facing as number)
    : -piece.angle + (swapHoriz ? Math.PI / 2 : 0);

  const src = resolveCommercialAssetUrl(entry.src, entry.cdnSrc, originOverride);
  const thumb =
    product?.imageUrl && /^https?:\/\//i.test(product.imageUrl)
      ? product.imageUrl
      : resolveCommercialAssetUrl(entry.thumbnail, entry.cdnThumbnail, originOverride);

  // Realistic vertical mounting offset for wall-mounted & countertop items so TVs, mirrors,
  // wall art, and wall whiteboards mount at architectural eye-level instead of sitting on the floor.
  let offsetY = 0;
  if (
    entry.slug === 'tv-display-65' ||
    entry.slug === 'whiteboard-wall-mounted' ||
    entry.slug.startsWith('statement-wall-art-') ||
    entry.slug.startsWith('hotel-mirror-')
  ) {
    offsetY = 1.15;
  } else if (
    entry.slug === 'monitor-ultrawide' ||
    entry.slug === 'desktop-pc-set' ||
    entry.slug === 'laptop-modern' ||
    entry.slug === 'office-printer-mfp' ||
    entry.slug === 'microwave-pantry-black' ||
    entry.slug === 'coffee-machine-commercial' ||
    entry.slug === 'coffee-maker-pantry'
  ) {
    offsetY = 0.75;
  } else if (entry.slug.startsWith('statement-chandelier-')) {
    offsetY = 2.05;
  }

  return {
    slug: entry.slug,
    entry,
    rotationY: r3(rotationY),
    asset: {
      id: entry.id,
      category: 'furniture',
      name: entry.name,
      src,
      thumbnail: thumb,
      dimensions: [r3(natW * rw), r3(natH * rh), r3(natD * rd)],
      offset: [0, offsetY, 0],
      rotation: [0, 0, 0],
      scale: [r3(rw), r3(rh), r3(rd)],
    },
  };
}

/**
 * Resolve a drawing piece to a scaled, oriented commercial PBR `.glb` asset.
 */
export function resolveCommercialGlbAsset(
  piece: PlanPieceLike & { room?: string },
  product?: MatchProduct,
  originOverride?: string,
): CommercialGlbMatch | null {
  const entry = pickCommercialGlbEntry(piece, product);
  if (!entry) return null;
  return fitCommercialGlbEntry(piece, entry, product, originOverride);
}

/**
 * Modular bay tiling for large multi-seat office workstation benches (> 2.2 m wide or
 * back-to-back > 1.15 m deep) and straight modular kitchen cabinet runs (> 2.0 m wide).
 *
 * Instead of stretching one monolithic GLB across 4.8 m or falling back to a plain box,
 * emits properly spaced bay placements that ALL share a single cached GLB URL (1 GPU buffer).
 */
export function planCommercialModularBays(
  piece: PlanPieceLike & { centerM: { x: number; y: number }; room?: string },
  product?: MatchProduct,
  originOverride?: string,
): ModularBayPlacement[] | null {
  const sub = (product?.subtype || piece.subtype || '').toLowerCase();
  const shape = normalizeShape(product?.shape || piece.shape, piece.label);
  const widthIsLong = piece.widthM >= piece.depthM;
  const longLen = widthIsLong ? piece.widthM : piece.depthM;
  const shortLen = widthIsLong ? piece.depthM : piece.widthM;
  const longAngle = widthIsLong ? piece.angle : piece.angle + Math.PI / 2;
  const textBlob = `${product?.brand ?? ''} ${product?.model ?? ''} ${product?.description ?? ''} ${piece.label ?? ''}`;

  // 0. Floor-standing Office Printer Station (cabinet base at y=0 + MFP printer seated cleanly on top)
  if (
    piece.kind === 'equipment' &&
    /\b(printer|copier|mfp|multifunction)\b/i.test(textBlob) &&
    longLen >= 0.72 &&
    shortLen >= 0.45
  ) {
    const baseEntry = COMMERCIAL_GLB_BY_SLUG.get('credenza-modern-white-oak') ?? null;
    const printerEntry = COMMERCIAL_GLB_BY_SLUG.get('office-printer-mfp') ?? null;
    if (baseEntry && printerEntry) {
      const baseMatch = fitCommercialGlbEntry(
        {
          ...piece,
          kind: 'storage',
          subtype: 'credenza',
          angle: longAngle,
          widthM: longLen,
          depthM: shortLen,
          heightM: 0.78,
        },
        baseEntry,
        product,
        originOverride,
      );
      const topY = r3(baseMatch.asset.dimensions?.[1] ?? 0.78);
      const printerMatch = fitCommercialGlbEntry(
        {
          ...piece,
          angle: longAngle,
          widthM: Math.min(longLen * 0.75, 0.70),
          depthM: Math.min(shortLen * 0.78, 0.55),
          heightM: 0.24,
        },
        printerEntry,
        product,
        originOverride,
      );
      printerMatch.asset = { ...printerMatch.asset, offset: [0, topY, 0] };
      return [
        {
          bayIndex: 0,
          bayCount: 2,
          centerM: { x: r3(piece.centerM.x), y: r3(piece.centerM.y) },
          widthM: r3(longLen),
          depthM: r3(shortLen),
          match: baseMatch,
        },
        {
          bayIndex: 1,
          bayCount: 2,
          centerM: { x: r3(piece.centerM.x), y: r3(piece.centerM.y) },
          widthM: r3(printerMatch.asset.dimensions?.[0] ?? Math.min(longLen * 0.75, 0.70)),
          depthM: r3(printerMatch.asset.dimensions?.[2] ?? Math.min(shortLen * 0.78, 0.55)),
          match: printerMatch,
        },
      ];
    }
  }

  // 3. Long Boardroom / Conference Table Run (> 2.8 m, including rounded-end / boat-shaped boardroom tables)
  if (
    (sub === 'meeting-table' || sub === 'dining-table') &&
    shape !== 'round' &&
    longLen > 2.8 &&
    shortLen >= 0.8 &&
    shortLen <= 2.2 &&
    longLen / Math.max(shortLen, 0.2) >= 2.0
  ) {
    const tableEntry = COMMERCIAL_GLB_BY_SLUG.get('meeting-table-rect-long') ?? null;
    if (tableEntry) {
      const cols = Math.max(2, Math.min(6, Math.round(longLen / tableEntry.dimensionsM[0])));
      const bayW = longLen / cols;
      const ux = Math.cos(longAngle);
      const uz = Math.sin(longAngle);
      const placements: ModularBayPlacement[] = [];
      for (let c = 0; c < cols; c++) {
        const colOffset = -longLen / 2 + (c + 0.5) * bayW;
        const cx = r3(piece.centerM.x + ux * colOffset);
        const cy = r3(piece.centerM.y + uz * colOffset);
        const { facing: _omitFacing, ...symPiece } = piece;
        const match = fitCommercialGlbEntry(
          {
            ...symPiece,
            angle: longAngle,
            widthM: bayW,
            depthM: shortLen,
            heightM: piece.heightM || 0.75,
          },
          tableEntry,
          product,
          originOverride,
        );
        placements.push({
          bayIndex: c,
          bayCount: cols,
          centerM: { x: cx, y: cy },
          widthM: r3(bayW),
          depthM: r3(shortLen),
          match,
        });
      }
      return placements;
    }
  }

  // Allow l-shape/free workstation clusters >= 2.3m long (e.g. 3.22 x 1.64m 4-pax benches) to tile cleanly
  if (shape === 'curved' || shape === 'round') return null;
  if (shape === 'l-shape' && sub !== 'workstation') return null;

  // 1. Multi-person Office Workstation Bench (> 2.2 m long; single 1.4-2.0m square cubicles use l-desk-corner-oak)
  if (sub === 'workstation' && longLen > 2.2) {
    const bayEntry =
      COMMERCIAL_GLB_BY_SLUG.get(
        /\bsit[- ]?stand|standing\b/i.test(`${product?.description ?? ''} ${piece.label ?? ''}`)
          ? 'workstation-sitstand'
          : 'workstation-bay-oak',
      ) ?? null;
    if (!bayEntry) return null;

    const rows = shortLen >= 1.18 ? 2 : 1;
    const cols = Math.max(1, Math.min(8, Math.round(longLen / 1.45)));
    if (rows === 1 && cols === 1) return null;

    const bayW = longLen / cols;
    const bayD = shortLen / rows;
    const ux = Math.cos(longAngle);
    const uz = Math.sin(longAngle);
    const vx = -uz;
    const vz = ux;

    const placements: ModularBayPlacement[] = [];
    const total = rows * cols;
    let bayIndex = 0;

    for (let r = 0; r < rows; r++) {
      const rowOffset = rows === 2 ? (r === 0 ? -bayD / 2 : bayD / 2) : 0;
      // Back-to-back rows face outward along ±v
      const rowFacing = rows === 2 ? (r === 0 ? longAngle - Math.PI / 2 : longAngle + Math.PI / 2) : piece.facing;
      for (let c = 0; c < cols; c++) {
        const colOffset = -longLen / 2 + (c + 0.5) * bayW;
        const cx = r3(piece.centerM.x + ux * colOffset + vx * rowOffset);
        const cy = r3(piece.centerM.y + uz * colOffset + vz * rowOffset);
        const match = fitCommercialGlbEntry(
          {
            ...piece,
            angle: longAngle,
            widthM: bayW,
            depthM: bayD,
            heightM: piece.heightM || 0.75,
            ...(typeof rowFacing === 'number' ? { facing: rowFacing } : {}),
          },
          bayEntry,
          product,
          originOverride,
        );
        placements.push({
          bayIndex: bayIndex++,
          bayCount: total,
          centerM: { x: cx, y: cy },
          widthM: r3(bayW),
          depthM: r3(bayD),
          match,
        });
      }
    }
    return placements;
  }

  // 2. Straight Modular Branded Kitchen Cabinet Run (when no CAD cutouts/overheads require custom extrusion)
  if ((sub === 'kitchen-counter' || sub === 'kitchen') && !piece.subParts?.length && longLen >= 1.2 && shortLen <= 0.85) {
    const text = `${product?.brand ?? ''} ${product?.model ?? ''} ${product?.description ?? ''} ${piece.label ?? ''}`.toLowerCase();
    const isFluted = /\b(flut|slat|reed|oak|walnut|wood|timber)\b/.test(text);
    const isDark = /\b(dark|espresso|charcoal|black|walnut)\b/.test(text);
    const preferredSlug = isFluted
      ? longLen >= 2.2
        ? 'kitchen-cabinet-fluted-1200'
        : 'kitchen-cabinet-fluted-800'
      : isDark
        ? 'kitchen-cabinet-dark-oak'
        : 'kitchen-cabinet-handleless';
    const modEntry = COMMERCIAL_GLB_BY_SLUG.get(preferredSlug) ?? null;
    if (!modEntry) return null;

    const targetBayLen = modEntry.dimensionsM[0];
    const cols = Math.max(1, Math.min(8, Math.round(longLen / Math.max(0.8, targetBayLen))));
    const bayW = longLen / cols;
    const ux = Math.cos(longAngle);
    const uz = Math.sin(longAngle);
    const placements: ModularBayPlacement[] = [];

    for (let c = 0; c < cols; c++) {
      const colOffset = -longLen / 2 + (c + 0.5) * bayW;
      const cx = r3(piece.centerM.x + ux * colOffset);
      const cy = r3(piece.centerM.y + uz * colOffset);
      const match = fitCommercialGlbEntry(
        {
          ...piece,
          angle: longAngle,
          widthM: bayW,
          depthM: shortLen,
          heightM: piece.heightM || 0.9,
        },
        modEntry,
        product,
        originOverride,
      );
      placements.push({
        bayIndex: c,
        bayCount: cols,
        centerM: { x: cx, y: cy },
        widthM: r3(bayW),
        depthM: r3(shortLen),
        match,
      });
    }
    return placements;
  }

  return null;
}
