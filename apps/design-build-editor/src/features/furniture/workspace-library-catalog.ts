import { auditoriumLibrary } from './auditorium-library';
import { additionalWorkspaces } from './additional-workspaces';
import publishedPaths from './published-models.json';
import { publishedModelUrl } from './published-models';
import { meetingLibrary } from './meeting-tables';
import { deskKit, novaParts } from './desk-kit';
// features/furniture/workspace-library-catalog.ts
// Pure, framework-free catalog of curated commercial Workspace 3D Models covering
// Meeting Rooms, Workstations, Acoustic Cubicles & Pods, and Support & Storage.

import {
  COMMERCIAL_GLB_BY_SLUG,
  resolveCommercialAssetUrl,
} from './commercial-glb-catalog';
import type { CustomModelRecipe, MaterialFinishPreset } from './custom-model-builder';
import type { MatchProduct } from './match-products';
import type { PlanPieceLike } from './pascal-catalog-map';

// Pascal treats root-relative model paths as paths on its own external CDN.
export function libraryAssetUrl(src: string, origin?: string) {
  const base = origin ?? (typeof window !== 'undefined' ? window.location.origin : undefined);
  return base && /^https?:\/\//.test(base) && src.startsWith('/items/')
    ? new URL(src, base).href : src;
}

export type WorkspaceLibraryCategory =
  | 'narbutas'
  | 'workstations'
  | 'auditorium'
  | 'meeting'
  | 'cubicles'
  | 'beddings'
  | 'lounges'
  | 'retail'
  | 'kiosks'
  | 'support'
  | 'custom';

export interface WorkspaceLibraryCategoryMeta {
  id: WorkspaceLibraryCategory;
  label: string;
}

export const WORKSPACE_LIBRARY_CATEGORIES: readonly WorkspaceLibraryCategoryMeta[] = [
  { id: 'narbutas', label: 'NARBUTAS' },
  { id: 'workstations', label: 'Workstations' },
  { id: 'auditorium', label: 'Auditorium' },
  { id: 'meeting', label: 'Meeting Rooms' },
  { id: 'cubicles', label: 'Cubicles & Pods' },
  { id: 'beddings', label: 'Beddings & Hotel' },
  { id: 'lounges', label: 'Lounges' },
  { id: 'retail', label: 'Retail & Fashion' },
  { id: 'kiosks', label: 'Kiosks & Booths' },
  { id: 'support', label: 'Support & Storage' },
  { id: 'custom', label: 'Uploaded GLBs' },
];

/** Priority commercial PBR GLB slugs preloaded gently on idle for instant 1-click placement. */
export const PRELOAD_PRIORITY_GLB_SLUGS: readonly string[] = [
  // NARBUTAS & Office Workstations / Chairs
  'workstation-bay-oak',
  'workstation-sitstand',
  'desk-executive-oak',
  'task-chair-mesh',
  'executive-chair-leather',
  'conference-chair-ribbed',
  'visitor-chair-mesh',
  'meeting-table-rect-2m',
  // Lounges & Soft Seating
  'lounge-armchair-boucle',
  'lounge-armchair-curved',
  'lounge-sofa-3seat-dark',
  'l-sofa-sectional-corner',
  'coffee-table-marble-gold',
  // Hospitality & Beddings
  'hotel-bed-king-tufted',
  'hotel-bed-queen-tufted',
  'hotel-bed-single-oak',
  'hotel-nightstand-walnut',
  'hotel-wardrobe-sliding',
  // Retail / Storage / Reception
  'shelving-steel-oak',
  'credenza-modern-white-oak',
  'banquette-corner-l',
];

export interface WorkspaceLibraryItem {
  family?: string;
  id: string;
  name: string;
  shortLabel: string;
  category: WorkspaceLibraryCategory;
  /** Brand family tag (e.g. 'NARBUTAS', 'M&W', 'Ottimo', 'Raha', 'B&T Design', 'Custom'). */
  brand?: string;
  kind: string;
  subtype: string;
  dimensionsM: [number, number, number];
  summary: string;
  seats?: number;
  /** Verified commercial PBR GLB slug from `public/items/commercial/manifest.json`. */
  commercialSlug?: string;
  /** Direct remote/Supabase Storage GLB URL for user-uploaded or brand-enriched GLB models. */
  directGlbUrl?: string;
  /** Direct remote/Supabase Storage thumbnail URL for user-uploaded GLB models. */
  directThumbUrl?: string;
  /** Optional database UUID when backed by `public.custom_glb_models`. */
  customModelId?: string;
  /** Optional linked `catalog_products.id` UUID when enriched via Upload GLB. */
  catalogProductId?: string;
  /** Optional scale override when adapting a commercial GLB to a specific workspace size. */
  scaleOverride?: [number, number, number];
  /** Optional vertical mount height (e.g. 1.15 m for wall-mounted TVs & whiteboards). */
  offsetY?: number;
  /** When set, builds high-detail procedural architectural geometry via `custom-model-builder`. */
  procedural?: {
    shape: 'rect' | 'round' | 'l-shape';
    tint?: string;
    accentTint?: string;
    tertiaryTint?: string;
    materialPreset?: CustomModelRecipe['materialPreset'];
  };
  tags: string[];
}

export const WORKSPACE_MODEL_LIBRARY: readonly WorkspaceLibraryItem[] = [
  ...additionalWorkspaces,
  ...auditoriumLibrary,
  ...(process.env.NODE_ENV === 'development' ? meetingLibrary : []),
  ...(['A','U','O','Wood'] as const).flatMap(family =>
    [[1.4,.7], [1.6,.8], [1.6,1.64], [3.2,1.64], [4.8,1.64], [1.6,1.6], [3.2,2.8]].map(([w,d], i): WorkspaceLibraryItem => {
      const corner = i === 5;
      const label = 'NOVA ' + family + (corner ? ' desk + low cabinet return' : i === 6 ? ' bench with side returns and low cabinets' : ' bench') + ' ' + Math.round(w*1000) + ' × ' + Math.round(d*1000);
      return {
        id: 'nova-set-' + family + '-' + i, name: label, shortLabel: label,
        brand: 'NARBUTAS', category: 'workstations', kind: 'desk',
        subtype: corner ? 'workstation-l-modern' : d < 1 ? 'workstation-bay-single' : 'workstation',
        dimensionsM: [w,1.12,d], procedural: { shape: corner ? 'l-shape' : 'rect', tint: '#c6a478', accentTint: '#363b42', tertiaryTint: '#a69f93' },
        summary: corner || i === 6 ? 'Low DQF 141 storage returns. Select the set to switch to flush returns.' :
          'Generated set with flip tops, modesty, acoustic panels and mobile storage. NOVA A base when dimensions match.',
        tags: ['bench','workstation','nova',family,corner ? 'return' : 'panel'],
      };
    })),
  ...(process.env.NODE_ENV === 'development' ? novaParts.map(([code,w,d,description]): WorkspaceLibraryItem => {
    const component = /^DN[CDE]/.test(code);
    const corner = /^DN[LR]/.test(code);
    return {
      id: 'nova-' + code, name: 'NOVA A ' + code + ' ' + description, shortLabel: code + ' · ' + w + '×' + d,
      brand: 'NARBUTAS', category: 'narbutas', kind: 'desk',
      subtype: corner ? 'workstation-l-modern' : d < 1100 ? (w > 2200 ? 'workstation-linear' : 'workstation-bay-single') : 'workstation',
      dimensionsM: [w/1000,component ? .74 : 1.12,d/1000],
      ...(component ? { directGlbUrl: publishedModelUrl(code) } : {}),
      procedural: { shape: corner ? 'l-shape' : 'rect', tint: '#c6a478', accentTint: '#363b42', tertiaryTint: '#a69f93' },
      summary: component ? description : description + ' · assembled set with generated accessories',
      tags: ['narbutas','nova',code,description],
    };
  }) : []),
  ...['left','right'].map((side): WorkspaceLibraryItem => ({
    id: 'nova-service-' + side, name: 'NOVA A ' + side + ' low cabinet return with power and side panel',
    shortLabel: 'Return · ' + side, category: 'workstations', brand: 'NARBUTAS',
    kind: 'desk', subtype: 'workstation-l-modern', dimensionsM: [1.8,1.12,1.6],
    summary: 'Low service cabinet, modesty, powered flip top and desk screens.',
    procedural: { shape: 'l-shape', tint: '#c6a478', accentTint: '#363b42', tertiaryTint: '#a69f93' },
    tags: ['nova','return','side unit','power',side],
  })),
  ...(process.env.NODE_ENV === 'development' ? ([
    ['Desk-1600',1.6,.74,.8], ['Desk-1800',1.8,.742,.8], ['Corner',1.6,.742,1.601],
    ['Bench-4',2.8,1.038,1.636], ['Return-and-screen',1.315,.74,.725],
  ] as const).map(([name,w,h,d]): WorkspaceLibraryItem => ({
    id: 'skp-nova-' + name, name: 'SketchUp NOVA ' + name, shortLabel: name,
    category: 'narbutas', kind: 'desk', subtype: 'desk', dimensionsM: [w,h,d],
    directGlbUrl: publishedModelUrl('SketchUp-' + name), summary: 'SketchUp reference model, original materials.',
    tags: ['nova','sketchup','reference',name],
  })) : []),
  // ── NARBUTAS Signature Collection (Preloaded Workstations, Chairs, Lounges & Pods) ──
  {
    id: 'nb-nova-u-4pax',
    name: 'NARBUTAS NOVA U Bench Workstation (4-Pax)',
    shortLabel: 'NOVA U 4-Pax Bench',
    category: 'narbutas',
    brand: 'NARBUTAS',
    kind: 'desk',
    subtype: 'workstation',
    dimensionsM: [2.85, 1.24, 1.56],
    seats: 4,
    summary: 'NARBUTAS NOVA U 4-seat back-to-back benching workstation with U-loop steel legs, acoustic PET spine & pedestals.',
    procedural: { shape: 'rect', tint: '#d4b895', accentTint: '#f1f3f5', tertiaryTint: '#808e9b', materialPreset: 'wood' },
    tags: ['narbutas', 'nova', 'nova-u', 'workstation', 'bench', 'back-to-back', '4-pax'],
  },
  {
    id: 'nb-nova-u-6pax',
    name: 'NARBUTAS NOVA U Bench System (6-Pax)',
    shortLabel: 'NOVA U 6-Pax Bench',
    category: 'narbutas',
    brand: 'NARBUTAS',
    kind: 'desk',
    subtype: 'workstation',
    dimensionsM: [4.25, 1.24, 1.56],
    seats: 6,
    summary: 'NARBUTAS NOVA U 6-seat open-office bench workstation system with Modus acoustic screens & power cable trays.',
    procedural: { shape: 'rect', tint: '#d4b895', accentTint: '#f1f3f5', tertiaryTint: '#808e9b', materialPreset: 'wood' },
    tags: ['narbutas', 'nova', 'nova-u', 'workstation', 'bench', 'back-to-back', '6-pax'],
  },
  {
    id: 'nb-zedo-bench-4pax',
    name: 'NARBUTAS Zedo Bench Desk (4-Pax)',
    shortLabel: 'Zedo 4-Pax Bench',
    category: 'narbutas',
    brand: 'NARBUTAS',
    kind: 'desk',
    subtype: 'workstation-glass',
    dimensionsM: [2.85, 1.26, 1.56],
    seats: 4,
    summary: 'NARBUTAS Zedo minimalist bench desking system with glazed acoustic divider spine & slender white metal legs.',
    procedural: { shape: 'rect', tint: '#cfa97e', accentTint: '#e5e9ee', tertiaryTint: '#b8d7e4', materialPreset: 'wood' },
    tags: ['narbutas', 'zedo', 'workstation', 'bench', 'glass', '4-pax'],
  },
  {
    id: 'nb-nova-wood-desk',
    name: 'NARBUTAS NOVA Wood Single Workstation',
    shortLabel: 'NOVA Wood Desk',
    category: 'narbutas',
    brand: 'NARBUTAS',
    kind: 'desk',
    subtype: 'workstation-bay-single', dimensionsM: [1.6, 1.12, 0.8], seats: 1, procedural: { shape: 'rect' },
    summary: 'NARBUTAS NOVA Wood solid ash-leg architectural office desk (generated set).',
    tags: ['narbutas', 'nova-wood', 'desk', 'workstation', 'oak'],
  },
  {
    id: 'nb-active-sitstand',
    name: 'NARBUTAS Active / Motion Sit-Stand Desk',
    shortLabel: 'Active Sit-Stand',
    category: 'narbutas',
    brand: 'NARBUTAS',
    kind: 'desk',
    subtype: 'workstation',
    dimensionsM: [1.6, 0.78, 0.8],
    seats: 1,
    commercialSlug: 'workstation-sitstand',
    summary: 'NARBUTAS Active / Motion electric height-adjustable sit-stand workstation (preloaded PBR GLB).',
    tags: ['narbutas', 'active', 'motion', 'sit-stand', 'workstation', 'desk'],
  },
  {
    id: 'nb-bactive-dual-sitstand',
    name: 'NARBUTAS B-Active Dual Sit-Stand Bench (4-Pax)',
    shortLabel: 'B-Active 4-Pax S&S',
    category: 'narbutas',
    brand: 'NARBUTAS',
    kind: 'desk',
    subtype: 'workstation-sitstand',
    dimensionsM: [2.85, 1.28, 1.6],
    seats: 4,
    summary: 'NARBUTAS B-Active 4-seat back-to-back motorized sit-stand benching train with central cable beam.',
    procedural: { shape: 'rect', tint: '#d7bc9a', accentTint: '#2f3540', tertiaryTint: '#8591a0', materialPreset: 'wood' },
    tags: ['narbutas', 'b-active', 'sit-stand', 'workstation', 'bench', '4-pax'],
  },
  {
    id: 'nb-dchair-task',
    name: 'NARBUTAS D-Chair Task Chair',
    shortLabel: 'D-Chair Task',
    category: 'narbutas',
    brand: 'NARBUTAS',
    kind: 'seat',
    subtype: 'task-chair',
    dimensionsM: [0.64, 1.02, 0.64],
    commercialSlug: 'task-chair-mesh',
    summary: 'NARBUTAS D-Chair breathable ergonomic mesh swivel task chair (preloaded PBR GLB).',
    tags: ['narbutas', 'd-chair', 'chair', 'task-chair', 'mesh'],
  },
  {
    id: 'nb-ofy-task',
    name: 'NARBUTAS OFY / SURF Ergonomic Task Chair',
    shortLabel: 'OFY / SURF Chair',
    category: 'narbutas',
    brand: 'NARBUTAS',
    kind: 'seat',
    subtype: 'task-chair',
    dimensionsM: [0.62, 0.98, 0.62],
    commercialSlug: 'task-chair-mesh-compact',
    summary: 'NARBUTAS OFY & SURF lightweight ergonomic mesh workstation task chair (preloaded PBR GLB).',
    tags: ['narbutas', 'ofy', 'surf', 'chair', 'task-chair', 'ergonomic'],
  },
  {
    id: 'nb-sandie-exec',
    name: 'NARBUTAS Sandie / North Cape Executive Chair',
    shortLabel: 'Sandie Exec Chair',
    category: 'narbutas',
    brand: 'NARBUTAS',
    kind: 'seat',
    subtype: 'task-chair',
    dimensionsM: [0.68, 1.15, 0.68],
    commercialSlug: 'executive-chair-leather',
    summary: 'NARBUTAS Sandie & North Cape high-back stitched leather executive chair (preloaded PBR GLB).',
    tags: ['narbutas', 'sandie', 'north-cape', 'executive', 'chair'],
  },
  {
    id: 'nb-wind-conference',
    name: 'NARBUTAS WIND Conference & Visitor Chair',
    shortLabel: 'WIND Visitor Chair',
    category: 'narbutas',
    brand: 'NARBUTAS',
    kind: 'seat',
    subtype: 'visitor-chair',
    dimensionsM: [0.6, 0.9, 0.6],
    commercialSlug: 'conference-chair-ribbed',
    summary: 'NARBUTAS WIND conference & meeting room swivel/visitor chair (preloaded PBR GLB).',
    tags: ['narbutas', 'wind', 'conference', 'visitor', 'chair'],
  },
  {
    id: 'nb-twist-sit-lounge',
    name: 'NARBUTAS TWIST&SIT Soft Lounge Armchair',
    shortLabel: 'TWIST&SIT Lounge',
    category: 'narbutas',
    brand: 'NARBUTAS',
    kind: 'seat',
    subtype: 'armchair',
    dimensionsM: [0.76, 0.82, 0.74],
    commercialSlug: 'lounge-armchair-boucle',
    summary: 'NARBUTAS TWIST&SIT Soft upholstered one-seater lounge armchair (preloaded PBR GLB).',
    tags: ['narbutas', 'twist-sit', 'vegas', 'lounge', 'armchair'],
  },
  {
    id: 'nb-silent-room-m',
    name: 'NARBUTAS Silent Room M Acoustic Booth',
    shortLabel: 'Silent Room M',
    category: 'narbutas',
    brand: 'NARBUTAS',
    kind: 'joinery',
    subtype: 'meeting-pod',
    dimensionsM: [2.15, 2.22, 1.55],
    seats: 4,
    summary: 'NARBUTAS Silent Room M soundproof acoustic office pod with twin banquettes & table.',
    procedural: { shape: 'rect', tint: '#63717d', accentTint: '#2a2e35', tertiaryTint: '#949fa9', materialPreset: 'boucle' },
    tags: ['narbutas', 'silent-room', 'sonus', 'acoustic', 'booth', 'pod'],
  },

  // ── Meeting Rooms ──────────────────────────────────────────────────────────
  {
    id: 'ws-boardroom-20pax',
    name: '20-Pax Executive Boardroom Table',
    shortLabel: '20-Pax Boardroom',
    category: 'meeting',
    kind: 'table',
    subtype: 'boardroom-table',
    dimensionsM: [5.6, 0.75, 1.55],
    seats: 20,
    summary: 'Walnut veneer boardroom table with 4 recessed AV/power grommet boxes & triple blade pedestals.',
    procedural: { shape: 'rect', tint: '#8e6945', accentTint: '#2b3038', materialPreset: 'wood' },
    tags: ['meeting', 'boardroom', 'conference', 'table', '20-pax'],
  },
  {
    id: 'ws-boardroom-12pax',
    name: '12-Pax Conference Table',
    shortLabel: '12-Pax Conference',
    category: 'meeting',
    kind: 'table',
    subtype: 'boardroom-table',
    dimensionsM: [3.8, 0.75, 1.35],
    seats: 12,
    summary: 'Oak conference table with dual recessed power boxes & dark steel pedestals.',
    procedural: { shape: 'rect', tint: '#b89066', accentTint: '#2f343c', materialPreset: 'wood' },
    tags: ['meeting', 'conference', 'table', '12-pax'],
  },
  {
    id: 'ws-meeting-6pax',
    name: '6-Pax Meeting Table',
    shortLabel: '6-Pax Meeting',
    category: 'meeting',
    kind: 'table',
    subtype: 'meeting-table',
    dimensionsM: [2.2, 0.75, 1.1],
    seats: 6,
    commercialSlug: 'meeting-table-rect-2m',
    summary: 'Modern oak rectangular 6-seat meeting room table.',
    tags: ['meeting', 'table', '6-pax'],
  },
  {
    id: 'ws-huddle-round',
    name: '4-Pax Round Huddle Table',
    shortLabel: 'Round Huddle',
    category: 'meeting',
    kind: 'table',
    subtype: 'meeting-table',
    dimensionsM: [1.2, 0.75, 1.2],
    seats: 4,
    commercialSlug: 'meeting-table-round',
    summary: 'Compact circular collaboration table for breakout & huddle rooms.',
    tags: ['meeting', 'huddle', 'round', 'table'],
  },
  {
    id: 'ws-conference-chair',
    name: 'Ribbed Conference Chair',
    shortLabel: 'Conference Chair',
    category: 'meeting',
    kind: 'seat',
    subtype: 'task-chair',
    dimensionsM: [0.62, 0.94, 0.62],
    commercialSlug: 'conference-chair-ribbed',
    summary: 'Executive chrome-frame ribbed leather conference chair.',
    tags: ['meeting', 'chair', 'seating'],
  },
  {
    id: 'ws-meeting-credenza',
    name: 'Boardroom AV Credenza',
    shortLabel: 'AV Credenza',
    category: 'meeting',
    kind: 'storage',
    subtype: 'credenza',
    dimensionsM: [1.8, 0.78, 0.48],
    commercialSlug: 'credenza-modern-white-oak',
    summary: 'Low-profile white & oak boardroom sideboard for AV gear & catering.',
    tags: ['meeting', 'credenza', 'storage'],
  },
  {
    id: 'ws-av-display-65',
    name: '65" Conference Wall Display',
    shortLabel: '65" Wall TV',
    category: 'meeting',
    kind: 'screen',
    subtype: 'tv',
    dimensionsM: [1.46, 0.86, 0.08],
    commercialSlug: 'tv-display-65',
    offsetY: 1.15,
    summary: 'Wall-mounted 65-inch 4K video-conferencing display.',
    tags: ['meeting', 'av', 'tv', 'screen'],
  },
  {
    id: 'ws-glass-whiteboard',
    name: 'Wall Presentation Whiteboard',
    shortLabel: 'Whiteboard',
    category: 'meeting',
    kind: 'screen',
    subtype: 'whiteboard',
    dimensionsM: [1.8, 1.1, 0.05],
    commercialSlug: 'whiteboard-wall-mounted',
    offsetY: 1.1,
    summary: 'Magnetic glass dry-erase presentation board for meeting rooms.',
    tags: ['meeting', 'whiteboard', 'presentation'],
  },
  {
    id: 'ws-training-fliptop',
    name: 'Modular Flip-Top Training Table',
    shortLabel: 'Flip-Top Training',
    category: 'meeting',
    kind: 'desk',
    subtype: 'training-table',
    dimensionsM: [1.5, 0.75, 0.7],
    seats: 2,
    summary: 'Folding castor-base modular training & seminar table with modesty panel (NARBUTAS Flip-Top / M&W Benny / Y-Series).',
    procedural: { shape: 'rect', tint: '#d4b48f', accentTint: '#333942', tertiaryTint: '#94a0ad', materialPreset: 'wood' },
    tags: ['meeting', 'training', 'folding', 'flip-top', 'narbutas', 'mw'],
  },

  // ── Workstations (Linear Single-Line & Back-to-Back Trains) ────────────────
  {
    id: 'ws-linear-2pax',
    name: '2-Pax Linear Single-Line Workstation Train',
    shortLabel: '2-Pax Linear Train',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation-linear',
    dimensionsM: [2.85, 1.24, 0.78],
    seats: 2,
    summary: '2-seat single-side linear workstation run with acoustic back screen, bay divider & pedestals (Ottimo Single Line / M&W SL).',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#333942', tertiaryTint: '#8b96a3', materialPreset: 'wood' },
    tags: ['workstation', 'linear', 'single-line', 'train', '2-pax', 'ottimo', 'mw'],
  },
  {
    id: 'ws-linear-3pax',
    name: '3-Pax Linear Single-Line Workstation Train',
    shortLabel: '3-Pax Linear Train',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation-linear',
    dimensionsM: [4.25, 1.24, 0.78],
    seats: 3,
    summary: '3-seat continuous single-line workstation row along walls or perimeter glazing with PET acoustic screens.',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#333942', tertiaryTint: '#8b96a3', materialPreset: 'wood' },
    tags: ['workstation', 'linear', 'single-line', 'train', '3-pax'],
  },
  {
    id: 'ws-linear-4pax',
    name: '4-Pax Linear Single-Line Workstation Train',
    shortLabel: '4-Pax Linear Train',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation-linear',
    dimensionsM: [5.65, 1.24, 0.78],
    seats: 4,
    summary: '4-seat full-run linear workstation train with shared steel portal frames, desk dividers, monitors & pedestals.',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#333942', tertiaryTint: '#8b96a3', materialPreset: 'wood' },
    tags: ['workstation', 'linear', 'single-line', 'train', '4-pax'],
  },
  {
    id: 'ws-bench-2pax',
    name: '2-Pax Back-to-Back Workstation Train',
    shortLabel: '2-Pax Back-to-Back',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation',
    dimensionsM: [1.48, 1.24, 1.52],
    seats: 2,
    summary: 'Compact 2-person face-to-face workstation bay with acoustic desk screen & pedestals (Ottimo / M&W / Nurus Double).',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#333942', tertiaryTint: '#8b96a3', materialPreset: 'wood' },
    tags: ['workstation', 'bench', 'back-to-back', 'face-to-face', 'train', '2-pax'],
  },
  {
    id: 'ws-bench-4pax',
    name: '4-Pax Back-to-Back Workstation Train',
    shortLabel: '4-Pax Back-to-Back',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation',
    dimensionsM: [2.85, 1.24, 1.56],
    seats: 4,
    summary: '4-seat back-to-back benching train with central PET acoustic spine, monitors & rolling pedestals (NARBUTAS NOVA U / Ottimo / M&W VL).',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#333942', tertiaryTint: '#8b96a3', materialPreset: 'wood' },
    tags: ['workstation', 'bench', 'back-to-back', 'face-to-face', 'train', '4-pax', 'open-office', 'narbutas'],
  },
  {
    id: 'ws-bench-6pax',
    name: '6-Pax Back-to-Back Workstation Train',
    shortLabel: '6-Pax Back-to-Back',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation',
    dimensionsM: [4.25, 1.24, 1.56],
    seats: 6,
    summary: '6-seat open-office back-to-back train with acoustic divider spine, 6 monitors & pedestals (Ottimo Cluster 6 / Nurus U-too Six Fold).',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#333942', tertiaryTint: '#8b96a3', materialPreset: 'wood' },
    tags: ['workstation', 'bench', 'back-to-back', 'face-to-face', 'train', '6-pax', 'open-office'],
  },
  {
    id: 'ws-bench-8pax',
    name: '8-Pax Back-to-Back Workstation Train',
    shortLabel: '8-Pax Back-to-Back',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation',
    dimensionsM: [5.65, 1.24, 1.56],
    seats: 8,
    summary: '8-seat long open-office back-to-back benching train (Ottimo Cluster of 8 Face to Face / NARBUTAS NOVA U Bench System).',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#333942', tertiaryTint: '#8b96a3', materialPreset: 'wood' },
    tags: ['workstation', 'bench', 'back-to-back', 'face-to-face', 'train', '8-pax', 'open-office', 'ottimo', 'narbutas'],
  },
  {
    id: 'ws-bench-4pax-glass',
    name: '4-Pax Back-to-Back with Glass Divider',
    shortLabel: '4-Pax Glass Train',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation-glass',
    dimensionsM: [2.85, 1.26, 1.56],
    seats: 4,
    summary: '4-seat back-to-back train with frosted tempered glass spine & aluminum clamps (Ottimo 4 Pax Face To Face With Glass).',
    procedural: { shape: 'rect', tint: '#d4b28a', accentTint: '#e2e6eb', tertiaryTint: '#b8d7e4', materialPreset: 'wood' },
    tags: ['workstation', 'bench', 'back-to-back', 'glass', 'train', '4-pax', 'ottimo'],
  },
  {
    id: 'ws-bench-6pax-glass',
    name: '6-Pax Back-to-Back with Glass Divider',
    shortLabel: '6-Pax Glass Train',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation-glass',
    dimensionsM: [4.25, 1.26, 1.56],
    seats: 6,
    summary: '6-seat face-to-face workstation train with continuous frosted glass divider spine & white steel portal legs.',
    procedural: { shape: 'rect', tint: '#d4b28a', accentTint: '#e2e6eb', tertiaryTint: '#b8d7e4', materialPreset: 'wood' },
    tags: ['workstation', 'bench', 'back-to-back', 'glass', 'train', '6-pax'],
  },
  {
    id: 'ws-bench-4pax-credenza',
    name: '4-Pax Back-to-Back with Side Credenza',
    shortLabel: '4-Pax w/ Credenza',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation-credenza',
    dimensionsM: [3.4, 1.24, 1.56],
    seats: 4,
    summary: '4-seat back-to-back workstation train with integrated end credenza storage cabinet (Ottimo 4 Pax w/ Credenza / M&W Fixed Pedestal).',
    procedural: { shape: 'rect', tint: '#c59d72', accentTint: '#333942', tertiaryTint: '#8b96a3', materialPreset: 'wood' },
    tags: ['workstation', 'bench', 'back-to-back', 'credenza', 'train', '4-pax', 'ottimo', 'mw'],
  },
  {
    id: 'ws-bench-4pax-sitstand',
    name: '4-Pax Dual Sit-Stand Bench Train',
    shortLabel: '4-Pax Sit-Stand',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation-sitstand',
    dimensionsM: [2.85, 1.28, 1.6],
    seats: 4,
    summary: '4-seat back-to-back electric sit-stand bench with telescopic column legs & central cable trough (M&W Double Sit-to-Stand / NARBUTAS Active).',
    procedural: { shape: 'rect', tint: '#d4b48f', accentTint: '#2f3540', tertiaryTint: '#8591a0', materialPreset: 'wood' },
    tags: ['workstation', 'bench', 'back-to-back', 'sit-stand', 'electric', 'train', '4-pax', 'narbutas', 'mw'],
  },
  {
    id: 'ws-callcenter-4pax',
    name: '4-Pax High-Privacy Call Center Train',
    shortLabel: '4-Pax Call Center',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation-callcenter',
    dimensionsM: [2.85, 1.38, 1.58],
    seats: 4,
    summary: '4-seat back-to-back call-center train with full acoustic spine & per-seat side privacy wings (M&W C Call Center / T8 1350H).',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#323842', tertiaryTint: '#7f8c9a', materialPreset: 'wood' },
    tags: ['workstation', 'call-center', 'back-to-back', 'privacy', 'train', '4-pax', 'mw'],
  },
  {
    id: 'ws-callcenter-6pax',
    name: '6-Pax High-Privacy Call Center Train',
    shortLabel: '6-Pax Call Center',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation-callcenter',
    dimensionsM: [4.25, 1.38, 1.58],
    seats: 6,
    summary: '6-seat modular call-center workstation train with full acoustic divider wings separating every desk bay (M&W T8/T10).',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#323842', tertiaryTint: '#7f8c9a', materialPreset: 'wood' },
    tags: ['workstation', 'call-center', 'back-to-back', 'privacy', 'train', '6-pax', 'mw'],
  },
  {
    id: 'ws-single-oak',
    name: 'Single Oak Workstation Bay',
    shortLabel: 'Single Desk Bay',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation',
    dimensionsM: [1.45, 0.75, 0.75],
    seats: 1,
    commercialSlug: 'workstation-bay-oak',
    summary: 'Individual oak & white steel office workstation with monitor & keyboard.',
    tags: ['workstation', 'desk', 'single'],
  },
  {
    id: 'ws-sitstand',
    name: 'Sit-Stand Electric Desk',
    shortLabel: 'Sit-Stand Desk',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation',
    dimensionsM: [1.5, 0.78, 0.78],
    seats: 1,
    commercialSlug: 'workstation-sitstand',
    summary: 'Motorized height-adjustable ergonomic standing desk.',
    tags: ['workstation', 'sit-stand', 'ergonomic'],
  },
  {
    id: 'ws-exec-desk',
    name: 'Executive Office Desk (Oak)',
    shortLabel: 'Executive Desk',
    category: 'workstations',
    kind: 'desk',
    subtype: 'desk',
    dimensionsM: [1.85, 0.76, 0.9],
    seats: 1,
    commercialSlug: 'desk-executive-oak',
    summary: 'Manager & director single-office oak executive desk.',
    tags: ['workstation', 'executive', 'single-office'],
  },
  {
    id: 'ws-exec-return',
    name: 'Executive L-Desk with Side Return',
    shortLabel: 'Executive L-Desk',
    category: 'workstations',
    kind: 'desk',
    subtype: 'l-desk',
    dimensionsM: [2.0, 0.76, 1.65],
    seats: 1,
    commercialSlug: 'l-desk-executive-return',
    summary: 'C-suite executive desk with integrated side return credenza.',
    tags: ['workstation', 'executive', 'l-desk'],
  },
  {
    id: 'ws-task-chair',
    name: 'Ergonomic Mesh Task Chair',
    shortLabel: 'Mesh Task Chair',
    category: 'workstations',
    kind: 'seat',
    subtype: 'task-chair',
    dimensionsM: [0.64, 1.02, 0.64],
    commercialSlug: 'task-chair-mesh',
    summary: 'Breathable black mesh swivel ergonomic workstation chair.',
    tags: ['workstation', 'chair', 'mesh'],
  },
  {
    id: 'ws-exec-chair',
    name: 'Executive Leather High-Back Chair',
    shortLabel: 'Executive Chair',
    category: 'workstations',
    kind: 'seat',
    subtype: 'task-chair',
    dimensionsM: [0.68, 1.15, 0.68],
    commercialSlug: 'executive-chair-leather',
    summary: 'High-back stitched leather manager & director chair.',
    tags: ['workstation', 'executive', 'chair'],
  },

  // ── Cubicles & Pods (Shaped Clusters + S/M/L/XL Acoustic Pods) ─────────────
  {
    id: 'ws-cluster-2pax-t',
    name: '2-Pax T-Shape L-Desk Cluster',
    shortLabel: '2-Pax T-Cluster',
    category: 'cubicles',
    kind: 'desk',
    subtype: 'workstation-t-shape',
    dimensionsM: [2.85, 1.24, 1.65],
    seats: 2,
    summary: '2-person twin L-desk workstation sharing a central T-shaped acoustic return spine (Ottimo Cluster 2 T-Shape).',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#323842', tertiaryTint: '#8894a2', materialPreset: 'wood' },
    tags: ['cubicle', 'cluster', 't-shape', 'l-desk', '2-pax', 'ottimo'],
  },
  {
    id: 'ws-cluster-2pax-u',
    name: '2-Pax U-Shape L-Desk Cluster',
    shortLabel: '2-Pax U-Cluster',
    category: 'cubicles',
    kind: 'desk',
    subtype: 'workstation-u-shape',
    dimensionsM: [2.85, 1.24, 1.65],
    seats: 2,
    summary: '2-person U-shaped L-desk workstation cluster with outer privacy side panels & returns (Ottimo Cluster 2 U-Shape).',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#323842', tertiaryTint: '#8894a2', materialPreset: 'wood' },
    tags: ['cubicle', 'cluster', 'u-shape', 'l-desk', '2-pax', 'ottimo'],
  },
  {
    id: 'ws-cluster-3pax-120',
    name: '3-Pax 120° Y-Shape Workstation Pod',
    shortLabel: '3-Pax 120° Y-Pod',
    category: 'cubicles',
    kind: 'desk',
    subtype: 'workstation-120',
    dimensionsM: [2.6, 1.26, 2.35],
    seats: 3,
    summary: '3-seat 120-degree radial Y-cluster workstation with 3-way PET acoustic divider hub, monitors & pedestals (M&W 120 Degree Combination).',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#323842', tertiaryTint: '#7f8c9a', materialPreset: 'wood' },
    tags: ['cubicle', 'cluster', '120', 'y-shape', 'radial', '3-pax', 'mw'],
  },
  {
    id: 'ws-cubicle-4pod',
    name: '4-Seat Acoustic Cubicle Pod (+ Shape)',
    shortLabel: '4-Seat Plus Pod',
    category: 'cubicles',
    kind: 'desk',
    subtype: 'cubicle-pod',
    dimensionsM: [3.2, 1.26, 3.2],
    seats: 4,
    summary: '4-person cross-partitioned (+) felt acoustic cubicle cluster with L-desks, monitors & pedestals (Ottimo + Shape / M&W X-Shape).',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#323842', tertiaryTint: '#8a95a2', materialPreset: 'wood' },
    tags: ['cubicle', 'pod', 'plus', 'x-shape', '4-pax', 'acoustic', 'ottimo', 'mw'],
  },
  {
    id: 'ws-cluster-4pax-plus',
    name: '4-Pax High-Border X-Shape Cubicle (1340H)',
    shortLabel: '4-Pax X-Cubicle',
    category: 'cubicles',
    kind: 'desk',
    subtype: 'cubicle-pod',
    dimensionsM: [3.3, 1.34, 3.3],
    seats: 4,
    summary: '4-seat tall-screen walnut & charcoal cross-partition cubicle cluster (Ottimo L Shape 4 Pax With Border / M&W T10).',
    procedural: { shape: 'rect', tint: '#9e7754', accentTint: '#262b33', tertiaryTint: '#5c6672', materialPreset: 'wood' },
    tags: ['cubicle', 'cluster', 'x-shape', 'plus', 'border', '4-pax', 'mw', 'ottimo'],
  },
  {
    id: 'ws-cubicle-single-pod',
    name: 'Single Acoustic Privacy Cubicle',
    shortLabel: 'Privacy Cubicle',
    category: 'cubicles',
    kind: 'desk',
    subtype: 'cubicle-single',
    dimensionsM: [1.75, 1.34, 1.65],
    seats: 1,
    summary: '3-sided high-privacy PET acoustic felt cubicle with oak worktop, monitor & pedestal (M&W T8 Independent Space).',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#323842', tertiaryTint: '#85909d', materialPreset: 'wood' },
    tags: ['cubicle', 'privacy', 'single', 'acoustic', 'mw'],
  },
  {
    id: 'ws-phone-booth',
    name: 'Acoustic Focus / Phone Booth (Size S)',
    shortLabel: 'Phone Booth (S)',
    category: 'cubicles',
    kind: 'joinery',
    subtype: 'phone-booth',
    dimensionsM: [1.15, 2.25, 1.15],
    seats: 1,
    summary: 'Soundproof timber-slat solo focus booth with clear glass door, writing ledge, stool & LED (M&W Office Pod S).',
    procedural: { shape: 'rect', tint: '#8f6949', accentTint: '#2a2e35', tertiaryTint: '#5f6b75', materialPreset: 'fluted-wood' },
    tags: ['pod', 'phone-booth', 'focus', 'acoustic', 'mw'],
  },
  {
    id: 'ws-meeting-pod-2pax',
    name: '2-Pax Acoustic Meeting Pod (Size M)',
    shortLabel: '2-Pax Pod (M)',
    category: 'cubicles',
    kind: 'joinery',
    subtype: 'meeting-pod',
    dimensionsM: [1.65, 2.2, 1.35],
    seats: 2,
    summary: 'Compact 2-person acoustic pod with facing upholstered booths & center table for 1-on-1 calls (M&W Office Pod M).',
    procedural: { shape: 'rect', tint: '#62707c', accentTint: '#2a2e35', tertiaryTint: '#949fa9', materialPreset: 'boucle' },
    tags: ['pod', 'meeting-pod', '2-pax', 'acoustic', 'mw'],
  },
  {
    id: 'ws-meeting-pod-4pax',
    name: '4-Pax Acoustic Huddle Pod (Size L)',
    shortLabel: '4-Pax Pod (L)',
    category: 'cubicles',
    kind: 'joinery',
    subtype: 'meeting-pod',
    dimensionsM: [2.2, 2.15, 1.75],
    seats: 4,
    summary: 'Semi-enclosed acoustic collaboration booth with twin banquettes, oak table & AV screen (M&W Office Pod L).',
    procedural: { shape: 'rect', tint: '#5f6b75', accentTint: '#2a2e35', tertiaryTint: '#8d97a1', materialPreset: 'boucle' },
    tags: ['pod', 'meeting-pod', 'huddle', '4-pax', 'acoustic', 'mw'],
  },
  {
    id: 'ws-meeting-pod-6pax',
    name: '6-Pax Acoustic Meeting Booth (Size XL)',
    shortLabel: '6-Pax Pod (XL)',
    category: 'cubicles',
    kind: 'joinery',
    subtype: 'meeting-pod',
    dimensionsM: [2.75, 2.25, 2.1],
    seats: 6,
    summary: 'Full 6-seat enclosed acoustic meeting room booth with twin 3-seat sofas, conference table & display (M&W Office Pod XL).',
    procedural: { shape: 'rect', tint: '#54616d', accentTint: '#252a31', tertiaryTint: '#8894a0', materialPreset: 'boucle' },
    tags: ['pod', 'meeting-pod', '6-pax', 'booth', 'acoustic', 'mw'],
  },

  // ── Support & Storage ──────────────────────────────────────────────────────
  {
    id: 'ws-reception-fluted',
    name: 'Fluted Oak Reception Counter',
    shortLabel: 'Reception Desk',
    category: 'support',
    kind: 'desk',
    subtype: 'reception-counter',
    dimensionsM: [2.5, 1.09, 0.8],
    summary: 'Architectural fluted-oak lobby reception desk with raised quartz transaction counter.',
    procedural: { shape: 'rect', tint: '#9a714c', accentTint: '#2e3238', tertiaryTint: '#ece7df', materialPreset: 'fluted-wood' },
    tags: ['support', 'reception', 'lobby', 'counter'],
  },
  {
    id: 'ws-pantry-bar',
    name: 'Pantry / Coffee Bar Counter',
    shortLabel: 'Pantry Counter',
    category: 'support',
    kind: 'joinery',
    subtype: 'bar-counter',
    dimensionsM: [2.4, 0.96, 0.68],
    summary: 'Office refreshment & pantry counter with slatted front apron & stone worktop.',
    procedural: { shape: 'rect', tint: '#7c563a', accentTint: '#2e3238', tertiaryTint: '#e5dfd6', materialPreset: 'fluted-wood' },
    tags: ['support', 'pantry', 'refreshment', 'counter'],
  },
  {
    id: 'ws-archive-rack',
    name: 'Document Room Archive Rack',
    shortLabel: 'Archive Rack',
    category: 'support',
    kind: 'storage',
    subtype: 'storage-rack',
    dimensionsM: [1.5, 2.0, 0.55],
    commercialSlug: 'storage-rack-archive',
    summary: 'Heavy-duty multi-tier archive shelving bay for document & store rooms.',
    tags: ['support', 'storage', 'archive', 'document-room'],
  },
  {
    id: 'ws-shelving-oak',
    name: 'Steel & Oak Office Shelving',
    shortLabel: 'Office Shelving',
    category: 'support',
    kind: 'storage',
    subtype: 'shelving',
    dimensionsM: [1.2, 1.9, 0.42],
    commercialSlug: 'shelving-steel-oak',
    summary: 'Open architectural steel-frame & oak library shelving unit.',
    tags: ['support', 'storage', 'shelving'],
  },
  {
    id: 'ws-server-rack',
    name: '42U LAN / IT Server Rack',
    shortLabel: 'LAN Server Rack',
    category: 'support',
    kind: 'storage',
    subtype: 'server-rack',
    dimensionsM: [0.8, 2.05, 1.0],
    commercialSlug: 'server-rack-lan',
    summary: 'Perforated steel 42U IT network & server cabinet for LAN rooms.',
    tags: ['support', 'lan', 'server', 'it'],
  },
  {
    id: 'ws-printer-station',
    name: 'Multifunction Office Printer (MFP)',
    shortLabel: 'Office Printer',
    category: 'support',
    kind: 'equipment',
    subtype: 'printer',
    dimensionsM: [0.68, 0.85, 0.62],
    commercialSlug: 'office-printer-mfp',
    summary: 'Shared A3/A4 commercial multifunction printer & scanner unit.',
    tags: ['support', 'printer', 'copy-area'],
  },
  {
    id: 'ws-pedestal-mobile',
    name: 'Under-Desk Mobile Pedestal',
    shortLabel: 'Mobile Pedestal',
    category: 'support',
    kind: 'storage',
    subtype: 'pedestal',
    dimensionsM: [0.44, 0.62, 0.54],
    commercialSlug: 'pedestal-mobile-rolling',
    summary: '3-drawer lockable rolling under-desk file pedestal.',
    tags: ['support', 'storage', 'pedestal'],
  },
  {
    id: 'ws-lounge-sofa',
    name: 'Breakout 3-Seat Lounge Sofa',
    shortLabel: 'Breakout Sofa',
    category: 'support',
    kind: 'sofa',
    subtype: 'sofa',
    dimensionsM: [2.2, 0.82, 0.92],
    seats: 3,
    commercialSlug: 'lounge-sofa-3seat-dark',
    summary: 'Contemporary dark upholstered sofa for reception & refreshment areas.',
    tags: ['support', 'lounge', 'sofa', 'waiting'],
  },
  {
    id: 'ws-visitor-chair',
    name: 'Cantilever Visitor Chair',
    shortLabel: 'Visitor Chair',
    category: 'support',
    kind: 'seat',
    subtype: 'visitor-chair',
    dimensionsM: [0.58, 0.86, 0.6],
    commercialSlug: 'visitor-chair-mesh',
    summary: 'Sled-base guest chair for single offices & waiting areas.',
    tags: ['support', 'chair', 'visitor'],
  },

  // ── Beddings & Hotel Suites (Preloaded Hospitality PBR GLBs) ───────────────
  {
    id: 'bed-king-tufted',
    name: 'King Tufted Hospitality Bed',
    shortLabel: 'King Tufted Bed',
    category: 'beddings',
    brand: 'Raha / Cloud Nine',
    kind: 'bed',
    subtype: 'double-bed',
    dimensionsM: [2.05, 1.18, 2.2],
    seats: 2,
    commercialSlug: 'hotel-bed-king-tufted',
    summary: 'Luxury upholstered king-size hotel suite bed with tufted headboard & layered bedding.',
    tags: ['bedding', 'bed', 'king', 'hotel', 'suite', 'raha', 'cloud-nine'],
  },
  {
    id: 'bed-queen-tufted',
    name: 'Queen Tufted Hospitality Bed',
    shortLabel: 'Queen Tufted Bed',
    category: 'beddings',
    brand: 'Raha',
    kind: 'bed',
    subtype: 'double-bed',
    dimensionsM: [1.75, 1.15, 2.15],
    seats: 2,
    commercialSlug: 'hotel-bed-queen-tufted',
    summary: 'Queen-size upholstered hospitality bed with plush duvet & accent pillows.',
    tags: ['bedding', 'bed', 'queen', 'hotel', 'raha'],
  },
  {
    id: 'bed-king-brass',
    name: 'King Brass Statement Suite Bed',
    shortLabel: 'King Brass Bed',
    category: 'beddings',
    brand: 'Cloud Nine',
    kind: 'bed',
    subtype: 'double-bed',
    dimensionsM: [2.1, 1.25, 2.25],
    seats: 2,
    commercialSlug: 'hotel-bed-king-brass',
    summary: 'Five-star hotel master suite bed with brushed brass frame detail.',
    tags: ['bedding', 'bed', 'king', 'brass', 'luxury', 'hotel'],
  },
  {
    id: 'bed-single-oak',
    name: 'Single Oak Staff / Twin Hotel Bed',
    shortLabel: 'Single Oak Bed',
    category: 'beddings',
    brand: 'HADID / Danube',
    kind: 'bed',
    subtype: 'single-bed',
    dimensionsM: [1.05, 0.95, 2.08],
    seats: 1,
    commercialSlug: 'hotel-bed-single-oak',
    summary: 'Commercial single oak bed for twin rooms, dormitories & residences.',
    tags: ['bedding', 'bed', 'single', 'twin', 'oak', 'hadid'],
  },
  {
    id: 'bed-single-grey',
    name: 'Single Upholstered Grey Bed',
    shortLabel: 'Single Grey Bed',
    category: 'beddings',
    brand: 'Danube Home',
    kind: 'bed',
    subtype: 'single-bed',
    dimensionsM: [1.05, 1.0, 2.08],
    seats: 1,
    commercialSlug: 'hotel-bed-single-grey',
    summary: 'Contemporary grey fabric single bed with upholstered headboard.',
    tags: ['bedding', 'bed', 'single', 'grey', 'danube'],
  },
  {
    id: 'bed-nightstand-walnut',
    name: 'Walnut Bedside Nightstand',
    shortLabel: 'Bedside Nightstand',
    category: 'beddings',
    brand: 'Danube Home',
    kind: 'storage',
    subtype: 'bedside-table',
    dimensionsM: [0.55, 0.56, 0.48],
    commercialSlug: 'hotel-nightstand-walnut',
    summary: 'Walnut bedside table with soft-close drawer for guestrooms & suites.',
    tags: ['bedding', 'nightstand', 'bedside', 'hotel', 'walnut'],
  },
  {
    id: 'bed-wardrobe-sliding',
    name: 'Sliding Door Guestroom Wardrobe',
    shortLabel: 'Sliding Wardrobe',
    category: 'beddings',
    brand: 'Home Centre',
    kind: 'storage',
    subtype: 'wardrobe',
    dimensionsM: [1.8, 2.2, 0.62],
    commercialSlug: 'hotel-wardrobe-sliding',
    summary: 'Full-height modern sliding wardrobe for bedrooms & hospitality suites.',
    tags: ['bedding', 'wardrobe', 'closet', 'sliding', 'hotel'],
  },
  {
    id: 'bed-wardrobe-mirrored',
    name: 'Mirrored Suite Wardrobe',
    shortLabel: 'Mirrored Wardrobe',
    category: 'beddings',
    brand: 'Home Centre',
    kind: 'storage',
    subtype: 'wardrobe',
    dimensionsM: [1.8, 2.2, 0.62],
    commercialSlug: 'hotel-wardrobe-mirrored',
    summary: 'Full-length mirrored sliding wardrobe for luxury bedrooms.',
    tags: ['bedding', 'wardrobe', 'mirrored', 'hotel'],
  },
  {
    id: 'bed-dresser-walnut',
    name: 'Walnut Suite Dresser & Vanity',
    shortLabel: 'Walnut Dresser',
    category: 'beddings',
    kind: 'storage',
    subtype: 'dresser',
    dimensionsM: [1.35, 0.82, 0.52],
    commercialSlug: 'hotel-dresser-walnut',
    summary: 'Walnut 6-drawer bedroom chest & luggage dresser.',
    tags: ['bedding', 'dresser', 'cabinet', 'walnut', 'hotel'],
  },
  {
    id: 'bed-bench-tufted',
    name: 'Tufted Bed-End Ottoman Bench',
    shortLabel: 'Bed-End Bench',
    category: 'beddings',
    kind: 'seat',
    subtype: 'bench',
    dimensionsM: [1.45, 0.48, 0.52],
    seats: 2,
    commercialSlug: 'hotel-bench-tufted',
    summary: 'Upholstered tufted bed-end bench for hotel rooms & dressing areas.',
    tags: ['bedding', 'bench', 'ottoman', 'hotel'],
  },
  {
    id: 'bed-floor-lamp-brass',
    name: 'Brushed Brass Reading Floor Lamp',
    shortLabel: 'Brass Floor Lamp',
    category: 'beddings',
    kind: 'lighting',
    subtype: 'lamp',
    dimensionsM: [0.42, 1.65, 0.42],
    commercialSlug: 'hotel-floor-lamp-brass',
    summary: 'Warm ambient hospitality standing lamp in brushed brass.',
    tags: ['bedding', 'lamp', 'lighting', 'brass', 'hotel'],
  },
  {
    id: 'bed-mirror-gold',
    name: 'Gold Geometric Wall Mirror',
    shortLabel: 'Gold Wall Mirror',
    category: 'beddings',
    kind: 'decor',
    subtype: 'mirror',
    dimensionsM: [0.9, 1.2, 0.05],
    offsetY: 1.0,
    commercialSlug: 'hotel-mirror-gold-geo',
    summary: 'Architectural brass-framed vanity & entry wall mirror.',
    tags: ['bedding', 'mirror', 'gold', 'decor', 'hotel'],
  },

  // ── Lounges & Breakout Soft Seating (Preloaded Commercial PBR GLBs) ────────
  {
    id: 'lng-sofa-ecru',
    name: '3-Seat Ecru Linen Lounge Sofa',
    shortLabel: '3-Seat Ecru Sofa',
    category: 'lounges',
    brand: 'B&T Design / Arper',
    kind: 'sofa',
    subtype: 'sofa',
    dimensionsM: [2.25, 0.82, 0.94],
    seats: 3,
    commercialSlug: 'lounge-sofa-3seat-ecru',
    summary: 'Warm ecru upholstered 3-seat sofa for lobbies, VIP waiting & lounges.',
    tags: ['lounge', 'sofa', '3-seat', 'ecru', 'lobby', 'bt-design'],
  },
  {
    id: 'lng-sofa-leather',
    name: 'Executive Cognac Leather Sofa',
    shortLabel: 'Leather Sofa',
    category: 'lounges',
    brand: 'Ofifran',
    kind: 'sofa',
    subtype: 'sofa',
    dimensionsM: [2.2, 0.82, 0.92],
    seats: 3,
    commercialSlug: 'lounge-sofa-leather',
    summary: 'Stitched full-grain leather 3-seat executive lounge sofa.',
    tags: ['lounge', 'sofa', 'leather', 'executive'],
  },
  {
    id: 'lng-sofa-l-corner',
    name: 'Corner L-Shape Sectional Sofa',
    shortLabel: 'L-Sectional Sofa',
    category: 'lounges',
    brand: 'B&T Design',
    kind: 'sofa',
    subtype: 'l-sofa',
    dimensionsM: [2.8, 0.82, 2.15],
    seats: 5,
    commercialSlug: 'l-sofa-sectional-corner',
    summary: 'Modular corner L-shaped lounge sectional for breakout zones & VIP lounges.',
    tags: ['lounge', 'sofa', 'l-sofa', 'sectional', 'corner'],
  },
  {
    id: 'lng-sofa-u-shape',
    name: 'U-Shape Hospitality Lounge Sectional',
    shortLabel: 'U-Shape Lounge',
    category: 'lounges',
    kind: 'sofa',
    subtype: 'l-sofa',
    dimensionsM: [3.4, 0.82, 2.3],
    seats: 7,
    commercialSlug: 'u-sofa-lounge',
    summary: 'Large U-shaped modular lounge seating for executive suites & hotel lobbies.',
    tags: ['lounge', 'sofa', 'u-shape', 'sectional', 'lobby'],
  },
  {
    id: 'lng-armchair-boucle',
    name: 'Warm Bouclé Lounge Armchair',
    shortLabel: 'Bouclé Armchair',
    category: 'lounges',
    brand: 'Arper / NARBUTAS',
    kind: 'seat',
    subtype: 'armchair',
    dimensionsM: [0.82, 0.8, 0.82],
    seats: 1,
    commercialSlug: 'lounge-armchair-boucle',
    summary: 'Textured bouclé club armchair for reception lobbies & lounge groupings.',
    tags: ['lounge', 'armchair', 'boucle', 'chair', 'arper'],
  },
  {
    id: 'lng-armchair-curved',
    name: 'Curved Tub Lounge Armchair',
    shortLabel: 'Curved Lounge Chair',
    category: 'lounges',
    brand: 'Arper / B&T Design',
    kind: 'seat',
    subtype: 'armchair',
    dimensionsM: [0.78, 0.78, 0.76],
    seats: 1,
    commercialSlug: 'lounge-armchair-curved',
    summary: 'Sculptural rounded tub lounge chair for collaboration & hospitality corners.',
    tags: ['lounge', 'armchair', 'curved', 'tub'],
  },
  {
    id: 'lng-armchair-emerald',
    name: 'Emerald Statement Velvet Lounge',
    shortLabel: 'Emerald Lounge',
    category: 'lounges',
    kind: 'seat',
    subtype: 'armchair',
    dimensionsM: [0.85, 0.82, 0.84],
    seats: 1,
    commercialSlug: 'statement-lounge-emerald',
    summary: 'Statement emerald velvet accent armchair for luxury lobbies & boutiques.',
    tags: ['lounge', 'armchair', 'emerald', 'velvet', 'statement'],
  },
  {
    id: 'lng-coffee-marble',
    name: 'Marble & Brushed Gold Coffee Table',
    shortLabel: 'Marble Coffee Table',
    category: 'lounges',
    kind: 'table',
    subtype: 'coffee-table',
    dimensionsM: [1.2, 0.42, 0.72],
    commercialSlug: 'coffee-table-marble-gold',
    summary: 'Calacatta marble top lounge coffee table on brushed brass frame.',
    tags: ['lounge', 'coffee-table', 'marble', 'gold'],
  },
  {
    id: 'lng-coffee-round-glass',
    name: 'Round Glass & Steel Coffee Table',
    shortLabel: 'Round Glass Table',
    category: 'lounges',
    kind: 'table',
    subtype: 'coffee-table',
    dimensionsM: [0.85, 0.42, 0.85],
    commercialSlug: 'coffee-table-round-glass',
    summary: 'Circular tempered-glass coffee table for waiting rooms & huddle lounges.',
    tags: ['lounge', 'coffee-table', 'round', 'glass'],
  },
  {
    id: 'lng-pouf-charcoal',
    name: 'Round Acoustic Lounge Pouf',
    shortLabel: 'Lounge Pouf',
    category: 'lounges',
    brand: 'B&T Design',
    kind: 'seat',
    subtype: 'pouf',
    dimensionsM: [0.65, 0.44, 0.65],
    seats: 1,
    commercialSlug: 'pouf-round-charcoal',
    summary: 'Compact circular upholstered ottoman pouf for flexible breakout seating.',
    tags: ['lounge', 'pouf', 'ottoman', 'breakout'],
  },
  {
    id: 'lng-plant-tropical',
    name: 'Architectural Tropical Planter',
    shortLabel: 'Tropical Planter',
    category: 'lounges',
    kind: 'decor',
    subtype: 'plant',
    dimensionsM: [0.65, 1.55, 0.65],
    commercialSlug: 'statement-plant-tropical',
    summary: 'Indoor biophilic statement tree in architectural matte planter.',
    tags: ['lounge', 'plant', 'planter', 'biophilic', 'decor'],
  },
  {
    id: 'lng-chandelier-linear',
    name: 'Linear Architectural Pendant Chandelier',
    shortLabel: 'Linear Chandelier',
    category: 'lounges',
    kind: 'lighting',
    subtype: 'lamp',
    dimensionsM: [1.6, 0.55, 0.35],
    offsetY: 2.35,
    commercialSlug: 'statement-chandelier-linear',
    summary: 'Suspended linear designer pendant light for lounges, reception & boardrooms.',
    tags: ['lounge', 'chandelier', 'lighting', 'pendant'],
  },

  // ── Retail & Fashion Shop Fixtures (Clothing Rails, Shelves, Vitrines, POS) ──
  {
    id: 'ret-fashion-rail',
    name: 'Fashion Boutique Double Clothing Rail',
    shortLabel: 'Clothing Rail',
    category: 'retail',
    kind: 'joinery',
    subtype: 'fashion-clothing-rail',
    dimensionsM: [1.6, 1.65, 0.65],
    summary: 'Brushed brass boutique double garment rack on stone plinth with hung clothing silhouettes.',
    procedural: { shape: 'rect', tint: '#d8cfc4', accentTint: '#b5925b', tertiaryTint: '#ebe6de', materialPreset: 'brushed-metal' },
    tags: ['retail', 'fashion', 'clothing', 'rack', 'rail', 'boutique', 'garment', 'shop'],
  },
  {
    id: 'ret-fashion-wall-bay',
    name: 'Fashion Wall Clothing Bay & Shelving',
    shortLabel: 'Fashion Wall Bay',
    category: 'retail',
    kind: 'joinery',
    subtype: 'fashion-wall-bay',
    dimensionsM: [2.4, 2.4, 0.55],
    summary: 'Backlit apparel wall fixture with brass hanging rod, hung garments, upper folded shelves & lower drawers.',
    procedural: { shape: 'rect', tint: '#9e7754', accentTint: '#b5925b', tertiaryTint: '#efeae2', materialPreset: 'wood' },
    tags: ['retail', 'fashion', 'clothing', 'wall-unit', 'shelving', 'boutique', 'shop'],
  },
  {
    id: 'ret-fashion-folding-table',
    name: 'Center-Floor Apparel Folding Table',
    shortLabel: 'Apparel Table',
    category: 'retail',
    kind: 'table',
    subtype: 'retail-display-table',
    dimensionsM: [1.8, 0.88, 1.0],
    summary: '2-tier nested fashion shop merchandising table with stone top, riser & folded clothing stacks.',
    procedural: { shape: 'rect', tint: '#a7835f', accentTint: '#b5925b', tertiaryTint: '#ede8df', materialPreset: 'stone' },
    tags: ['retail', 'fashion', 'clothing', 'display-table', 'folding', 'boutique'],
  },
  {
    id: 'ret-mannequin-podium',
    name: 'Boutique Mannequin Display Podium',
    shortLabel: 'Mannequin Podium',
    category: 'retail',
    kind: 'joinery',
    subtype: 'fashion-mannequin-podium',
    dimensionsM: [1.35, 2.3, 0.9],
    summary: 'Sculpted travertine display plinth with backlit arch backdrop & twin boutique mannequin figures.',
    procedural: { shape: 'rect', tint: '#e4ddd3', accentTint: '#b5925b', tertiaryTint: '#f0ece5', materialPreset: 'stone' },
    tags: ['retail', 'fashion', 'mannequin', 'podium', 'display', 'boutique', 'window'],
  },
  {
    id: 'ret-fitting-room',
    name: 'Fashion Boutique Fitting Room',
    shortLabel: 'Fitting Room',
    category: 'retail',
    kind: 'joinery',
    subtype: 'fitting-room',
    dimensionsM: [1.5, 2.3, 1.4],
    summary: '3-sided boutique changing room enclosure with full-height mirror, velvet drape & bench.',
    procedural: { shape: 'rect', tint: '#dfd8ce', accentTint: '#b5925b', tertiaryTint: '#ece6dd', materialPreset: 'wood' },
    tags: ['retail', 'fashion', 'fitting-room', 'changing-room', 'boutique'],
  },
  {
    id: 'ret-glass-vitrine',
    name: 'Illuminated Glass Vitrine Showcase',
    shortLabel: 'Glass Vitrine',
    category: 'retail',
    kind: 'joinery',
    subtype: 'glass-vitrine',
    dimensionsM: [1.2, 1.35, 0.6],
    summary: 'Museum-grade bronze & walnut display vitrine with clear glass cube & warm internal LED bar.',
    procedural: { shape: 'rect', tint: '#7c5a3e', accentTint: '#b5925b', tertiaryTint: '#ede8df', materialPreset: 'wood' },
    tags: ['retail', 'display', 'vitrine', 'showcase', 'glass', 'jewellery', 'perfume', 'shop'],
  },
  {
    id: 'ret-jewellery-tower',
    name: 'High Jewellery / Perfume Display Tower',
    shortLabel: 'Display Tower',
    category: 'retail',
    kind: 'joinery',
    subtype: 'glass-vitrine',
    dimensionsM: [0.65, 2.05, 0.65],
    summary: 'Tall slender illuminated glass showcase tower for watches, perfumes, eyewear & luxury goods.',
    procedural: { shape: 'rect', tint: '#383e46', accentTint: '#b5925b', tertiaryTint: '#ebe6dd', materialPreset: 'brushed-metal' },
    tags: ['retail', 'display', 'tower', 'vitrine', 'perfume', 'jewellery', 'luxury'],
  },
  {
    id: 'ret-wall-shelving',
    name: 'Retail Wall Display Shelving Unit',
    shortLabel: 'Shop Wall Shelves',
    category: 'retail',
    kind: 'storage',
    subtype: 'retail-wall-shelving',
    dimensionsM: [2.0, 2.25, 0.48],
    summary: '4-tier illuminated commercial shop wall shelving bay with lower cabinet & branded header fascia.',
    procedural: { shape: 'rect', tint: '#c5a07a', accentTint: '#2b313a', tertiaryTint: '#ece8e0', materialPreset: 'wood' },
    tags: ['retail', 'display', 'shelves', 'shelving', 'shop', 'wall-unit', 'pharmacy'],
  },
  {
    id: 'ret-gondola-aisle',
    name: 'Double-Sided Shop Display Gondola',
    shortLabel: 'Display Gondola',
    category: 'retail',
    kind: 'storage',
    subtype: 'retail-gondola',
    dimensionsM: [2.4, 1.6, 0.95],
    summary: 'Center-aisle double-sided retail shelving gondola for boutiques, cosmetics, supermarkets & pharmacies.',
    procedural: { shape: 'rect', tint: '#d4cfc7', accentTint: '#2e343d', tertiaryTint: '#f1eee8', materialPreset: 'stone' },
    tags: ['retail', 'gondola', 'shelves', 'shelving', 'display', 'aisle', 'shop'],
  },
  {
    id: 'ret-checkout-counter',
    name: 'Retail Cashwrap / POS Checkout Counter',
    shortLabel: 'Checkout Counter',
    category: 'retail',
    kind: 'desk',
    subtype: 'retail-checkout',
    dimensionsM: [2.2, 1.05, 0.72],
    summary: 'Commercial shop cashwrap counter with stone top, POS screen & glass impulse display cube.',
    procedural: { shape: 'rect', tint: '#8e6948', accentTint: '#2e333b', tertiaryTint: '#ece7df', materialPreset: 'wood' },
    tags: ['retail', 'checkout', 'cashwrap', 'pos', 'counter', 'shop'],
  },

  // ── Kiosks & Exhibition Display Booths ─────────────────────────────────────
  {
    id: 'ksk-mall-kiosk',
    name: 'Commercial Mall Retail Kiosk (4-Sided)',
    shortLabel: 'Mall Retail Kiosk',
    category: 'kiosks',
    kind: 'joinery',
    subtype: 'mall-kiosk',
    dimensionsM: [3.0, 2.45, 2.4],
    summary: '4-sided shopping mall kiosk with raised deck, fluted counter, glass vitrine, corner columns & LED lightbox canopy.',
    procedural: { shape: 'rect', tint: '#9a714c', accentTint: '#2a3038', tertiaryTint: '#ece7df', materialPreset: 'wood' },
    tags: ['kiosk', 'mall', 'retail', 'booth', 'display', 'counter'],
  },
  {
    id: 'ksk-exhibition-3x3',
    name: 'Exhibition Display Booth (3×3m)',
    shortLabel: 'Expo Booth 3×3m',
    category: 'kiosks',
    kind: 'joinery',
    subtype: 'exhibition-booth',
    dimensionsM: [3.0, 2.65, 3.0],
    summary: '3×3m trade-show display booth with raised platform, L-backdrop walls, backlit fascia, AV screen & reception podium.',
    procedural: { shape: 'rect', tint: '#9c7550', accentTint: '#232933', tertiaryTint: '#f0ece5', materialPreset: 'wood' },
    tags: ['booth', 'exhibition', 'display-booth', 'trade-show', 'stand', 'pavilion'],
  },
  {
    id: 'ksk-exhibition-island',
    name: 'Island Exhibition Pavilion (4.5×3.6m)',
    shortLabel: 'Expo Pavilion 4.5m',
    category: 'kiosks',
    kind: 'joinery',
    subtype: 'exhibition-booth',
    dimensionsM: [4.5, 3.0, 3.6],
    summary: 'Large flagship exhibition island stand with illuminated overhead fascia, feature wall, AV display & reception counter.',
    procedural: { shape: 'rect', tint: '#8b6442', accentTint: '#1f252e', tertiaryTint: '#ede8e0', materialPreset: 'wood' },
    tags: ['booth', 'exhibition', 'display-booth', 'island', 'pavilion', 'stand'],
  },
  {
    id: 'ksk-popup-counter',
    name: 'Pop-Up Brand Promo Display Stand',
    shortLabel: 'Pop-Up Display Stand',
    category: 'kiosks',
    kind: 'joinery',
    subtype: 'exhibition-booth',
    dimensionsM: [2.0, 2.35, 1.35],
    summary: 'Compact branded promotion stand with backlit wall backdrop, TV display & front demonstration podium.',
    procedural: { shape: 'rect', tint: '#a8815a', accentTint: '#2b313a', tertiaryTint: '#f2eee7', materialPreset: 'wood' },
    tags: ['kiosk', 'booth', 'display-stand', 'popup', 'promo', 'brand'],
  },
  {
    id: 'ksk-banquette-corner',
    name: 'Corner Hospitality Banquette Booth',
    shortLabel: 'Corner Banquette',
    category: 'kiosks',
    kind: 'sofa',
    subtype: 'banquette',
    dimensionsM: [2.2, 1.05, 1.8],
    seats: 5,
    commercialSlug: 'banquette-corner-l',
    summary: 'L-shaped restaurant, cafe & hospitality banquette booth (preloaded PBR GLB).',
    tags: ['booth', 'banquette', 'cafe', 'restaurant', 'hospitality'],
  },
  {
    id: 'ksk-bar-table-walnut',
    name: 'High Walnut Café / Tasting Bar Table',
    shortLabel: 'High Bar Table',
    category: 'kiosks',
    kind: 'table',
    subtype: 'bar-table',
    dimensionsM: [1.6, 1.05, 0.7],
    seats: 4,
    commercialSlug: 'bar-table-walnut',
    summary: 'High-top walnut standing bar & tasting table for kiosks, cafes & breakout zones (preloaded PBR GLB).',
    tags: ['kiosk', 'bar-table', 'cafe', 'tasting', 'walnut'],
  },
];

export const WORKSPACE_LIBRARY_BY_ID = new Map<string, WorkspaceLibraryItem>(
  WORKSPACE_MODEL_LIBRARY.map((m) => [m.id, m]),
);

function svgDataUri(inner: string): string {
  const raw = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="10" fill="#eef2f6"/>${inner}</svg>`;
  return typeof btoa === 'function' ? `data:image/svg+xml;base64,${btoa(raw)}` : `data:image/svg+xml;utf8,${encodeURIComponent(raw)}`;
}

export const WORKSPACE_THUMB_SVG = svgDataUri(
  '<rect x="10" y="14" width="28" height="14" rx="2.5" fill="#c7a078"/><rect x="13" y="28" width="4" height="8" rx="1" fill="#334155"/><rect x="31" y="28" width="4" height="8" rx="1" fill="#334155"/>',
);

const PROCEDURAL_THUMB_BY_SUBTYPE: Readonly<Record<string, string>> = {
  'workstation-linear': svgDataUri(
    '<rect x="6" y="15" width="36" height="3" rx="1" fill="#64748b"/><rect x="6" y="18" width="11" height="12" rx="1.5" fill="#cca77e"/><rect x="18.5" y="18" width="11" height="12" rx="1.5" fill="#cca77e"/><rect x="31" y="18" width="11" height="12" rx="1.5" fill="#cca77e"/><circle cx="11.5" cy="34" r="2.6" fill="#334155"/><circle cx="24" cy="34" r="2.6" fill="#334155"/><circle cx="36.5" cy="34" r="2.6" fill="#334155"/>',
  ),
  workstation: svgDataUri(
    '<rect x="6" y="11" width="17" height="11" rx="1.5" fill="#cca77e"/><rect x="25" y="11" width="17" height="11" rx="1.5" fill="#cca77e"/><rect x="6" y="22.5" width="36" height="3" rx="1" fill="#64748b"/><rect x="6" y="26" width="17" height="11" rx="1.5" fill="#cca77e"/><rect x="25" y="26" width="17" height="11" rx="1.5" fill="#cca77e"/>',
  ),
  'workstation-glass': svgDataUri(
    '<rect x="6" y="11" width="17" height="11" rx="1.5" fill="#d4b28a"/><rect x="25" y="11" width="17" height="11" rx="1.5" fill="#d4b28a"/><rect x="6" y="22.5" width="36" height="3" rx="1" fill="#38bdf8"/><rect x="6" y="26" width="17" height="11" rx="1.5" fill="#d4b28a"/><rect x="25" y="26" width="17" height="11" rx="1.5" fill="#d4b28a"/>',
  ),
  'workstation-credenza': svgDataUri(
    '<rect x="5" y="11" width="28" height="11" rx="1.5" fill="#c59d72"/><rect x="5" y="22.5" width="28" height="3" rx="1" fill="#64748b"/><rect x="5" y="26" width="28" height="11" rx="1.5" fill="#c59d72"/><rect x="35" y="11" width="8" height="26" rx="1.5" fill="#94a3b8"/>',
  ),
  'workstation-sitstand': svgDataUri(
    '<rect x="6" y="11" width="17" height="11" rx="1.5" fill="#d4b48f"/><rect x="25" y="11" width="17" height="11" rx="1.5" fill="#d4b48f"/><rect x="6" y="22.5" width="36" height="3" rx="1" fill="#2563eb"/><rect x="6" y="26" width="17" height="11" rx="1.5" fill="#d4b48f"/><rect x="25" y="26" width="17" height="11" rx="1.5" fill="#d4b48f"/>',
  ),
  'workstation-callcenter': svgDataUri(
    '<rect x="6" y="11" width="36" height="26" rx="2" fill="none" stroke="#475569" stroke-width="2.2"/><line x1="6" y1="24" x2="42" y2="24" stroke="#475569" stroke-width="2.2"/><line x1="24" y1="11" x2="24" y2="37" stroke="#475569" stroke-width="2.2"/><rect x="8.5" y="13.5" width="13" height="8" rx="1" fill="#cca77e"/><rect x="26.5" y="13.5" width="13" height="8" rx="1" fill="#cca77e"/><rect x="8.5" y="26.5" width="13" height="8" rx="1" fill="#cca77e"/><rect x="26.5" y="26.5" width="13" height="8" rx="1" fill="#cca77e"/>',
  ),
  'workstation-t-shape': svgDataUri(
    '<rect x="7" y="10" width="34" height="10" rx="1.5" fill="#cca77e"/><rect x="17" y="20" width="14" height="18" rx="1.5" fill="#cca77e"/><line x1="7" y1="10" x2="41" y2="10" stroke="#475569" stroke-width="2.5"/><line x1="24" y1="10" x2="24" y2="38" stroke="#475569" stroke-width="2.5"/>',
  ),
  'workstation-u-shape': svgDataUri(
    '<rect x="7" y="10" width="34" height="10" rx="1.5" fill="#cca77e"/><rect x="7" y="20" width="10" height="18" rx="1.5" fill="#cca77e"/><rect x="31" y="20" width="10" height="18" rx="1.5" fill="#cca77e"/><path d="M7 38 V10 H41 V38" fill="none" stroke="#475569" stroke-width="2.4"/>',
  ),
  'workstation-120': svgDataUri(
    '<line x1="24" y1="24" x2="24" y2="7" stroke="#475569" stroke-width="2.6"/><line x1="24" y1="24" x2="39" y2="33" stroke="#475569" stroke-width="2.6"/><line x1="24" y1="24" x2="9" y2="33" stroke="#475569" stroke-width="2.6"/><circle cx="24" cy="14" r="3.8" fill="#cca77e"/><circle cx="33" cy="30" r="3.8" fill="#cca77e"/><circle cx="15" cy="30" r="3.8" fill="#cca77e"/><circle cx="24" cy="24" r="3" fill="#334155"/>',
  ),
  'cubicle-pod': svgDataUri(
    '<rect x="8" y="8" width="14" height="14" rx="1.5" fill="#cca77e"/><rect x="26" y="8" width="14" height="14" rx="1.5" fill="#cca77e"/><rect x="8" y="26" width="14" height="14" rx="1.5" fill="#cca77e"/><rect x="26" y="26" width="14" height="14" rx="1.5" fill="#cca77e"/><line x1="6" y1="24" x2="42" y2="24" stroke="#334155" stroke-width="2.6"/><line x1="24" y1="6" x2="24" y2="42" stroke="#334155" stroke-width="2.6"/>',
  ),
  'cubicle-single': svgDataUri(
    '<path d="M10 38 V10 H38 V38" fill="none" stroke="#475569" stroke-width="3"/><rect x="13" y="13" width="22" height="12" rx="1.5" fill="#cca77e"/><circle cx="24" cy="31" r="3.5" fill="#334155"/>',
  ),
  'phone-booth': svgDataUri(
    '<rect x="12" y="9" width="24" height="30" rx="3" fill="#8f6949"/><rect x="16" y="13" width="16" height="22" rx="1.5" fill="#bae6fd"/>',
  ),
  'meeting-pod': svgDataUri(
    '<rect x="8" y="10" width="32" height="28" rx="4" fill="#5f6b75"/><rect x="11" y="14" width="6" height="20" rx="1.5" fill="#cbd5e1"/><rect x="31" y="14" width="6" height="20" rx="1.5" fill="#cbd5e1"/><rect x="19" y="15" width="10" height="18" rx="1.5" fill="#cca77e"/>',
  ),
  'boardroom-table': svgDataUri(
    '<rect x="7" y="15" width="34" height="18" rx="4" fill="#8e6945"/><rect x="13" y="22.5" width="6" height="3" rx="0.8" fill="#cbd5e1"/><rect x="29" y="22.5" width="6" height="3" rx="0.8" fill="#cbd5e1"/>',
  ),
  'training-table': svgDataUri(
    '<rect x="8" y="15" width="32" height="14" rx="2" fill="#d4b48f"/><circle cx="13" cy="33" r="2.2" fill="#334155"/><circle cx="35" cy="33" r="2.2" fill="#334155"/>',
  ),
  'fashion-clothing-rail': svgDataUri(
    '<rect x="8" y="34" width="32" height="5" rx="2" fill="#cbd5e1"/><line x1="11" y1="34" x2="11" y2="12" stroke="#b5925b" stroke-width="2.4"/><line x1="37" y1="34" x2="37" y2="12" stroke="#b5925b" stroke-width="2.4"/><line x1="10" y1="12" x2="38" y2="12" stroke="#b5925b" stroke-width="2.6"/><rect x="14" y="14" width="4" height="14" rx="1" fill="#9e8b7a"/><rect x="20" y="14" width="4" height="15" rx="1" fill="#334155"/><rect x="26" y="14" width="4" height="14" rx="1" fill="#c7b8a8"/><rect x="32" y="14" width="3.5" height="13" rx="1" fill="#64748b"/>',
  ),
  'fashion-wall-bay': svgDataUri(
    '<rect x="7" y="8" width="34" height="32" rx="2.5" fill="#9e7754"/><rect x="10" y="11" width="28" height="20" rx="1.5" fill="#f1ece4"/><line x1="12" y1="17" x2="36" y2="17" stroke="#b5925b" stroke-width="2"/><rect x="14" y="18" width="3.5" height="10" fill="#64748b"/><rect x="20" y="18" width="3.5" height="10" fill="#9e8b7a"/><rect x="26" y="18" width="3.5" height="10" fill="#334155"/><rect x="10" y="33" width="28" height="5" rx="1" fill="#7c5a3e"/>',
  ),
  'retail-display-table': svgDataUri(
    '<rect x="8" y="15" width="32" height="18" rx="2.5" fill="#e2dcd3" stroke="#b5925b" stroke-width="1.8"/><rect x="12" y="19" width="7" height="6" rx="1" fill="#9e8b7a"/><rect x="21" y="18" width="8" height="7" rx="1" fill="#334155"/><rect x="31" y="20" width="6" height="5" rx="1" fill="#c7b8a8"/>',
  ),
  'fashion-mannequin-podium': svgDataUri(
    '<rect x="10" y="33" width="28" height="7" rx="2" fill="#e2dcd3" stroke="#b5925b" stroke-width="1.6"/><circle cx="19" cy="14" r="2.8" fill="#64748b"/><rect x="16" y="18" width="6" height="11" rx="2" fill="#94a3b8"/><circle cx="29" cy="14" r="2.8" fill="#64748b"/><rect x="26" y="18" width="6" height="11" rx="2" fill="#94a3b8"/>',
  ),
  'fitting-room': svgDataUri(
    '<path d="M10 38 V10 H38 V38" fill="none" stroke="#64748b" stroke-width="3"/><rect x="17" y="12" width="14" height="3" rx="1" fill="#bae6fd"/><rect x="11" y="32" width="12" height="5" rx="1" fill="#8b6f5c"/>',
  ),
  'glass-vitrine': svgDataUri(
    '<rect x="12" y="25" width="24" height="15" rx="2" fill="#7c5a3e"/><rect x="12" y="9" width="24" height="16" rx="2" fill="#bae6fd" stroke="#b5925b" stroke-width="2"/><line x1="16" y1="12" x2="32" y2="12" stroke="#fbbf24" stroke-width="2"/>',
  ),
  'retail-wall-shelving': svgDataUri(
    '<rect x="8" y="8" width="32" height="6" rx="1.5" fill="#2b313a"/><rect x="8" y="14" width="32" height="26" rx="1.5" fill="#ece8e0" stroke="#94a3b8" stroke-width="1.5"/><line x1="10" y1="21" x2="38" y2="21" stroke="#b89066" stroke-width="2.4"/><line x1="10" y1="28" x2="38" y2="28" stroke="#b89066" stroke-width="2.4"/><line x1="10" y1="35" x2="38" y2="35" stroke="#b89066" stroke-width="2.4"/>',
  ),
  'retail-gondola': svgDataUri(
    '<rect x="7" y="12" width="34" height="24" rx="2.5" fill="#e2dcd3" stroke="#475569" stroke-width="1.8"/><line x1="7" y1="24" x2="41" y2="24" stroke="#334155" stroke-width="3"/><rect x="11" y="15" width="26" height="5" rx="1" fill="#cbd5e1"/><rect x="11" y="28" width="26" height="5" rx="1" fill="#cbd5e1"/>',
  ),
  'retail-checkout': svgDataUri(
    '<rect x="7" y="16" width="34" height="17" rx="2.5" fill="#8e6948"/><rect x="11" y="19" width="9" height="6" rx="1" fill="#1e293b"/><rect x="28" y="19" width="10" height="8" rx="1.5" fill="#bae6fd"/>',
  ),
  'exhibition-booth': svgDataUri(
    '<rect x="7" y="8" width="34" height="32" rx="3" fill="#475569"/><path d="M9 36 V10 H39" fill="none" stroke="#f1ece4" stroke-width="4"/><rect x="23" y="25" width="13" height="8" rx="1.5" fill="#b89066"/><line x1="10" y1="14" x2="38" y2="14" stroke="#fbbf24" stroke-width="2.2"/>',
  ),
  'mall-kiosk': svgDataUri(
    '<rect x="7" y="9" width="34" height="30" rx="3" fill="#d8d2c8" stroke="#2a3038" stroke-width="2.4"/><rect x="11" y="13" width="26" height="22" rx="2" fill="none" stroke="#9a714c" stroke-width="4.5"/><rect x="17" y="30" width="14" height="5" rx="1" fill="#bae6fd"/>',
  ),
};

/** Build the procedural `CustomModelRecipe` for a procedural workspace library item. */
export function buildWorkspaceLibraryRecipe(item: WorkspaceLibraryItem): CustomModelRecipe {
  const [w, h, d] = item.dimensionsM;
  const hw = w / 2;
  const hd = d / 2;
  const outlineM =
    item.procedural?.shape === 'round'
      ? Array.from({ length: 24 }, (_, k) => ({
          x: Math.cos((k / 24) * Math.PI * 2) * hw,
          y: Math.sin((k / 24) * Math.PI * 2) * hd,
        }))
      : [
          { x: -hw, y: -hd },
          { x: hw, y: -hd },
          { x: hw, y: hd },
          { x: -hw, y: hd },
        ];
  return {
    v: 1,
    kind: item.kind,
    subtype: item.subtype,
    ...(item.kind === "desk" ? { kit: deskKit(item.name) } : {}),
    shape: item.procedural?.shape ?? 'rect',
    widthM: w,
    depthM: d,
    heightM: h,
    angle: 0,
    centerM: { x: 0, y: 0 },
    outlineM,
    ...(item.procedural?.tint ? { tint: item.procedural.tint } : {}),
    ...(item.procedural?.accentTint ? { accentTint: item.procedural.accentTint } : {}),
    ...(item.procedural?.tertiaryTint ? { tertiaryTint: item.procedural.tertiaryTint } : {}),
    ...(item.procedural?.materialPreset ? { materialPreset: item.procedural.materialPreset } : {}),
  };
}

// Keep the generated kit and the bare chassis distinct. A published assembly
// replaces its procedural preset, and a direct GLB replaces its local reference.
export function workspaceCatalogue(uploads: readonly WorkspaceLibraryItem[]) {
  const urls = new Set(uploads.map(m => m.directGlbUrl).filter(Boolean));
  const presets = new Set(uploads.filter(m => m.tags.includes('pack:narbutas-v1'))
    .map(m => m.tags.find(t => t.startsWith('code:'))?.slice(5)));
  const builtins = WORKSPACE_MODEL_LIBRARY.filter(m =>
    !presets.has(m.id) && !(m.directGlbUrl && urls.has(m.directGlbUrl)));
  const priority = (m: WorkspaceLibraryItem) =>
    m.category === 'narbutas' && m.kind === 'seat' ? 0 :
    m.tags.includes('role:base') || m.tags.includes('role:component') ? 2 : 1;
  return [...uploads, ...builtins].sort((a,b) => priority(a) - priority(b));
}

export function filterWorkspaceCatalogue(items: readonly WorkspaceLibraryItem[],
  category: WorkspaceLibraryCategory | 'all', query: string, family = '') {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter(item => {
    if (family && item.family !== family) return false;
    if (category === 'custom' ? !item.tags.includes('uploaded') :
        category !== 'all' && item.category !== category) return false;
    if (!terms.length) return true;
    const text = [item.name,item.shortLabel,item.brand,item.family,item.subtype,item.summary,...item.tags]
      .join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  });
}

const packPreviews = new Map(Object.keys(publishedPaths).map(code =>
  [publishedModelUrl(code), '/model-previews/pack-' + code + '.webp']));

/** Prefer the upload's own image, then previews rendered from the model geometry. */
export function getWorkspaceLibraryThumbnail(item: WorkspaceLibraryItem, originOverride?: string): string {
  if (item.directThumbUrl) {
    return item.directThumbUrl;
  }
  if (item.commercialSlug) {
    const entry = COMMERCIAL_GLB_BY_SLUG.get(item.commercialSlug);
    if (entry?.thumbnail) {
      return resolveCommercialAssetUrl(entry.thumbnail, entry.cdnThumbnail, originOverride);
    }
  }
  const preview = item.directGlbUrl && packPreviews.get(item.directGlbUrl);
  if (preview) return preview;
  if (item.procedural && WORKSPACE_LIBRARY_BY_ID.has(item.id)) return '/model-previews/' + item.id + '.webp';
  return PROCEDURAL_THUMB_BY_SUBTYPE[item.subtype] ?? WORKSPACE_THUMB_SVG;
}

const ARCH_LOCK_SUBTYPES = new Set([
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

function inferWorkstationMaterialPreset(
  product?: Pick<MatchProduct, 'description' | 'category' | 'finishes'>,
): MaterialFinishPreset | undefined {
  if (!product) return undefined;
  const hay = `${product.description ?? ''} ${product.category ?? ''} ${(product.finishes ?? []).map((f) => `${f.role} ${f.name}`).join(' ')}`.toLowerCase();
  if (/flut|slat|reed/.test(hay) && /wood|oak|walnut|ash|timber/.test(hay)) return 'fluted-wood';
  if (/marble|calacatta|carrara|travertine/.test(hay)) return 'marble';
  if (/stone|quartz|silestone|dekton|corian/.test(hay)) return 'stone';
  if (/lacquer|fenix|nano/.test(hay)) return 'matte-lacquer';
  if (/oak|walnut|timber|wood|veneer/.test(hay)) return 'wood';
  if (/brass|bronze|pvd|stainless|brushed/.test(hay)) return 'brushed-metal';
  return undefined;
}

export interface ModernWorkstationSpec {
  subtype:
    | 'workstation'
    | 'workstation-linear'
    | 'workstation-glass'
    | 'workstation-credenza'
    | 'workstation-sitstand'
    | 'workstation-callcenter'
    | 'workstation-l-modern'
    | 'workstation-bay-single';
  tint: string;
  accentTint: string;
  tertiaryTint: string;
  materialPreset: MaterialFinishPreset;
  heightM: number;
  hideMonitors: boolean;
}

/**
 * Pure resolver that upgrades auto-extracted office workstations (linear trains,
 * back-to-back benches, L-shaped cubicles with integrated return credenza, and
 * U-loop steel-leg single bays) with automatic duplicate-monitor suppression.
 */
export function resolveModernWorkstationSpec(
  piece: {
    id: string;
    kind: string;
    subtype?: string;
    shape: string;
    widthM: number;
    depthM: number;
    heightM?: number;
    customModel?: boolean;
    room?: string;
    label?: string;
    centerM: { x: number; y: number };
  },
  allPieces: readonly { id: string; kind: string; label?: string; centerM: { x: number; y: number } }[],
  product?: MatchProduct,
): ModernWorkstationSpec | null {
  if (piece.kind === 'joinery' || (piece.subtype && ARCH_LOCK_SUBTYPES.has(piece.subtype))) return null;
  const sub = (product?.subtype || piece.subtype || '').toLowerCase().trim();
  const shape = (piece.shape === 'l-shape' ? piece.shape : product?.shape || piece.shape || '').toLowerCase().trim();
  if (shape === 'curved' || shape === 'round') return null;

  const isDeskLike =
    piece.kind === 'desk' ||
    sub === 'workstation' ||
    sub === 'l-desk' ||
    sub === 'desk' ||
    sub.startsWith('workstation-');
  if (!isDeskLike) return null;
  if (sub === 'reception-counter' || sub === 'retail-kiosk' || sub === 'bar-counter' || sub === 'kitchen-counter') {
    return null;
  }

  const hay = `${product?.brand ?? ''} ${product?.model ?? ''} ${product?.description ?? ''} ${piece.label ?? ''} ${piece.room ?? ''}`.toLowerCase();
  const returnDesk = shape === 'l-shape' || sub === 'l-desk' || piece.subtype === 'l-desk' ||
    /\b(side return|desk with return|l[- ]shaped desk|dn[lr]\d\w{2}-a)\b/.test(hay);
  const bench = /\b(bench|back[- ]to[- ]back|2[- ](?:desk|pax)|d2s\w{3}-a|dns16\w-a)\b/.test(hay);
  if (!returnDesk && /\b(executive|director|ceo|president|chairman|boardroom)\b/.test(hay) && !/\b(workstation|benching|cubicle|open\s*office|nova\s*u|zedo)\b/.test(hay)) {
    return null;
  }


  const longLen = Math.max(piece.widthM, piece.depthM);
  const shortLen = Math.min(piece.widthM, piece.depthM);

  const hasNearbyMonitor = allPieces.some((other) => {
    if (other.id === piece.id) return false;
    const isMon = other.kind === 'equipment' || /\b(monitor|desktop|pc|laptop|computer)\b/i.test(other.label ?? '');
    if (!isMon) return false;
    const distM = Math.hypot(other.centerM.x - piece.centerM.x, other.centerM.y - piece.centerM.y);
    return distM <= longLen * 0.65 + 0.25;
  });

  // A screen-only schedule must never recolour a desktop.
  const slots = product?.finishes ?? [];
  const top = slots.find(f => /top|surface|veneer/i.test(f.role));
  const frame = slots.find(f => /base|frame|legs|structure/i.test(f.role));
  const screen = slots.find(f => /screen|divider|acoustic|felt|partition/i.test(f.role));
  const named = top || frame || screen;
  const primaryHex = (named ? top : slots[0])?.hex || '#d4b895';
  const frameHex = (named ? frame : slots[1])?.hex;
  const screenHex = (named ? screen : slots[2])?.hex;
  const accentHex = frameHex || '#363b42';
  const tertiaryHex = screenHex || '#a69f93';
  const materialPreset = inferWorkstationMaterialPreset(product) ?? 'wood';

  if ((bench || sub === 'workstation') && deskKit(hay).returns && longLen >= 2.4 && shortLen >= 2.3 && shape !== 'l-shape') {
    return { subtype: 'workstation', tint: primaryHex, accentTint: accentHex, tertiaryTint: tertiaryHex,
      materialPreset, heightM: 1.12, hideMonitors: hasNearbyMonitor };
  }
  if (!returnDesk && longLen > 2.2 && shortLen >= 0.55 && shortLen <= 2.45) {
    if (/\b(glass|zedo)\b/.test(hay)) {
      return {
        subtype: 'workstation-glass',
        tint: primaryHex,
        accentTint: accentHex,
        tertiaryTint: screenHex || '#b8d7e4',
        materialPreset,
        heightM: 1.24,
        hideMonitors: hasNearbyMonitor,
      };
    }
    if (/\b(sit[- ]?stand|height[- ]?adjust|standing|active|motion)\b/.test(hay)) {
      return {
        subtype: 'workstation-sitstand',
        tint: primaryHex,
        accentTint: accentHex,
        tertiaryTint: tertiaryHex,
        materialPreset,
        heightM: 1.24,
        hideMonitors: hasNearbyMonitor,
      };
    }
    if (/\b(credenza|side\s*storage|fixed\s*pedestal)\b/.test(hay)) {
      return {
        subtype: 'workstation-credenza',
        tint: primaryHex,
        accentTint: accentHex,
        tertiaryTint: tertiaryHex,
        materialPreset,
        heightM: 1.24,
        hideMonitors: hasNearbyMonitor,
      };
    }
    if (/\b(call[- ]?center|booth\s*train|cubicle\s*train)\b/.test(hay)) {
      return {
        subtype: 'workstation-callcenter',
        tint: primaryHex,
        accentTint: accentHex,
        tertiaryTint: tertiaryHex,
        materialPreset,
        heightM: 1.36,
        hideMonitors: hasNearbyMonitor,
      };
    }
    return {
      subtype: shortLen < 1.18 ? 'workstation-linear' : 'workstation',
      tint: primaryHex,
      accentTint: accentHex,
      tertiaryTint: tertiaryHex,
      materialPreset,
      heightM: 1.24,
      hideMonitors: hasNearbyMonitor,
    };
  }

  const isReturnDesk = returnDesk ||
    (!bench && longLen >= 1.35 && longLen <= 2.15 && shortLen >= 1.25 && shortLen <= 2.15);
  if (isReturnDesk) {
    return {
      subtype: 'workstation-l-modern',
      tint: primaryHex,
      accentTint: accentHex,
      tertiaryTint: tertiaryHex,
      materialPreset,
      heightM: 1.1,
      hideMonitors: hasNearbyMonitor,
    };
  }

  if (shortLen >= 1.18 && bench) {
    return { subtype: 'workstation', tint: primaryHex, accentTint: accentHex, tertiaryTint: tertiaryHex,
      materialPreset, heightM: 1.12, hideMonitors: hasNearbyMonitor };
  }
  if (
    longLen >= 1.0 &&
    longLen <= 2.25 &&
    shortLen >= 0.52 &&
    shortLen <= 1.24 &&
    !/\b(sit[- ]?stand|height[- ]?adjust|standing)\b/.test(hay)
  ) {
    return {
      subtype: 'workstation-bay-single',
      tint: primaryHex,
      accentTint: accentHex,
      tertiaryTint: tertiaryHex,
      materialPreset,
      heightM: 1.1,
      hideMonitors: hasNearbyMonitor,
    };
  }

  return null;
}

function normalizeMatchToken(raw?: string): string {
  return (raw ?? '').toLowerCase().trim().replace(/[\s_]+/g, '-');
}

const CUSTOM_GLB_SUBTYPE_GROUPS: readonly (readonly string[])[] = [
  ['workstation', 'workstation-bay-single', 'workstation-linear', 'workstation-glass', 'workstation-credenza', 'workstation-sitstand', 'workstation-callcenter', 'desk'],
  ['l-desk', 'workstation-l-modern', 'workstation-t-shape', 'workstation-u-shape'],
  ['task-chair', 'chair', 'office-chair'],
  ['visitor-chair', 'dining-chair', 'conference-chair'],
  ['armchair', 'lounge-chair'],
  ['sofa', 'l-sofa', 'u-sofa'],
  ['single-bed', 'twin-bed'],
  ['double-bed', 'queen-bed', 'king-bed', 'bed'],
  ['meeting-table', 'boardroom-table', 'conference-table'],
  ['retail-kiosk', 'kiosk', 'expo-booth', 'display-booth', 'kiosks'],
  ['shelving', 'retail-shelving', 'retail-gondola', 'clothing-rail', 'fashion-wall-bay', 'retail'],
];

function customGlbSubtypesCompatible(
  pieceSub: string,
  itemSub: string,
  itemCategory: string,
  itemTags: readonly string[],
): boolean {
  if (!pieceSub) return false;
  if (pieceSub === itemSub) return true;
  const tagSet = new Set(itemTags.map(normalizeMatchToken));
  if (tagSet.has(pieceSub)) return true;
  for (const grp of CUSTOM_GLB_SUBTYPE_GROUPS) {
    if (grp.includes(pieceSub) && (grp.includes(itemSub) || grp.includes(itemCategory))) {
      return true;
    }
  }
  return false;
}

/**
 * Pure priority matcher for user-uploaded / Supabase `custom_glb_models`:
 *   1. Exact `catalogProductId` link
 *   2. Matching BOQ `product.brand` + compatible subtype & metric footprint
 *   3. Direct uploaded subtype match with aspect guard (0.52..1.95x)
 */
export function resolveCustomGlbForPiece(
  piece: PlanPieceLike & { room?: string; label?: string },
  product: MatchProduct | undefined,
  candidates: readonly WorkspaceLibraryItem[],
): WorkspaceLibraryItem | null {
  const pool = candidates.filter((m) => Boolean(m.directGlbUrl));
  if (pool.length === 0) return null;

  if (product?.id) {
    const exactLink = pool.find((m) => m.catalogProductId && m.catalogProductId === product.id);
    if (exactLink) return exactLink;
    // A fuzzy subtype match must never supersede a supplied manufacturer model.
    if (product.modelGlbUrl && /^https?:\/\//i.test(product.modelGlbUrl) &&
        !/\/(?:api\/models|items\/commercial)\//i.test(product.modelGlbUrl)) return null;
  }

  const pieceSub = normalizeMatchToken(product?.subtype || piece.subtype || piece.kind);
  const prodBrand = normalizeMatchToken(product?.brand);
  const planLong = Math.max(piece.widthM, piece.depthM, 0.2);
  const planShort = Math.max(0.2, Math.min(piece.widthM, piece.depthM));

  let best: WorkspaceLibraryItem | null = null;
  let bestScore = -Infinity;

  for (const item of pool) {
    // The published pack uses shape, handedness and configuration-aware matchers.
    if (item.tags.includes('pack:narbutas-v1')) continue;
    const itemSub = normalizeMatchToken(item.subtype);
    const itemCat = normalizeMatchToken(item.category);
    const itemBrand = normalizeMatchToken(item.brand);

    if (prodBrand && itemBrand && itemBrand !== 'custom' && itemBrand !== prodBrand) continue;
    const exactSub = Boolean(pieceSub && itemSub === pieceSub);
    const compatSub = exactSub || customGlbSubtypesCompatible(pieceSub, itemSub, itemCat, item.tags);
    if (!compatSub) continue;

    const [iw, , id] = item.dimensionsM;
    const itemLong = Math.max(iw, id, 0.2);
    const itemShort = Math.max(0.2, Math.min(iw, id));
    const ratioLong = planLong / itemLong;
    const ratioShort = planShort / itemShort;
    if (ratioLong < 0.52 || ratioLong > 1.95 || ratioShort < 0.52 || ratioShort > 1.95) continue;

    let score = exactSub ? 30 : 18;
    if (item.family && product?.model) {
      const family = normalizeMatchToken(item.family);
      if (('-' + normalizeMatchToken(product.model) + '-').includes('-' + family + '-')) score += 40;
    }
    if (prodBrand && itemBrand && prodBrand === itemBrand) {
      score += 24;
      // Match complete model tokens (NOVA U must not match NOVA UNO).
      const model = normalizeMatchToken(product?.model);
      if (model.length >= 3 && ('-' + normalizeMatchToken(item.name) + '-').includes('-' + model + '-')) score += 20;
    }

    const errLong = Math.abs(planLong - itemLong) / Math.max(planLong, itemLong);
    const errShort = Math.abs(planShort - itemShort) / Math.max(planShort, itemShort);
    score -= 12 * Math.min(1, errLong + errShort * 0.6);

    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  return bestScore >= 12 ? best : null;
}

/**
 * Pure sibling matcher for 1-click batch "Swap Model": matches all ItemNodes in the scene
 * sharing `typeId`, `libraryId`, or same `kind` + `subtype` within ±35% footprint.
 */
export function findMatchingSceneItemIds(
  nodes: Record<string, Record<string, unknown> | undefined>,
  targetId: string,
): string[] {
  const target = nodes[targetId];
  if (!target || target.type !== 'item') return [];
  const tMeta = (target.metadata ?? {}) as Record<string, unknown>;
  const tTypeId = typeof tMeta.typeId === 'string' && tMeta.typeId.trim() ? tMeta.typeId.trim() : null;
  const tLibId = typeof tMeta.libraryId === 'string' && tMeta.libraryId.trim() ? tMeta.libraryId.trim() : null;
  const tKind = typeof tMeta.kind === 'string' ? tMeta.kind.trim().toLowerCase() : '';
  const tSub = typeof tMeta.subtype === 'string' ? tMeta.subtype.trim().toLowerCase() : '';
  const tSize = Array.isArray(tMeta.sizeM) && tMeta.sizeM.length >= 2
    ? [Math.max(0.1, Number(tMeta.sizeM[0]) || 0.8), Math.max(0.1, Number(tMeta.sizeM[1]) || 0.8)]
    : null;
  const tLong = tSize ? Math.max(tSize[0], tSize[1]) : null;
  const tShort = tSize ? Math.min(tSize[0], tSize[1]) : null;

  const matched: string[] = [targetId];
  for (const [id, nd] of Object.entries(nodes)) {
    if (id === targetId || !nd || nd.type !== 'item') continue;
    const m = (nd.metadata ?? {}) as Record<string, unknown>;
    if (tTypeId && m.typeId === tTypeId) {
      matched.push(id);
      continue;
    }
    if (tLibId && m.libraryId === tLibId) {
      matched.push(id);
      continue;
    }
    const mKind = typeof m.kind === 'string' ? m.kind.trim().toLowerCase() : '';
    const mSub = typeof m.subtype === 'string' ? m.subtype.trim().toLowerCase() : '';
    if (tKind && tSub && mKind === tKind && mSub === tSub) {
      if (tLong && tShort && Array.isArray(m.sizeM) && m.sizeM.length >= 2) {
        const mLong = Math.max(0.1, Number(m.sizeM[0]) || 0.8, Number(m.sizeM[1]) || 0.8);
        const mShort = Math.max(0.1, Math.min(Number(m.sizeM[0]) || 0.8, Number(m.sizeM[1]) || 0.8));
        if (Math.abs(mLong - tLong) / Math.max(mLong, tLong) <= 0.35 && Math.abs(mShort - tShort) / Math.max(mShort, tShort) <= 0.35) {
          matched.push(id);
        }
      } else {
        matched.push(id);
      }
    }
  }
  return matched;
}
