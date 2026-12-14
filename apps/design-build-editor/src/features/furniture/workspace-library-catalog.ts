// features/furniture/workspace-library-catalog.ts
// Pure, framework-free catalog of curated commercial Workspace 3D Models covering
// Meeting Rooms, Workstations, Acoustic Cubicles & Pods, and Support & Storage.

import {
  COMMERCIAL_GLB_BY_SLUG,
  resolveCommercialAssetUrl,
} from './commercial-glb-catalog';
import type { CustomModelRecipe } from './custom-model-builder';

export type WorkspaceLibraryCategory = 'meeting' | 'workstations' | 'cubicles' | 'support';

export interface WorkspaceLibraryCategoryMeta {
  id: WorkspaceLibraryCategory;
  label: string;
}

export const WORKSPACE_LIBRARY_CATEGORIES: readonly WorkspaceLibraryCategoryMeta[] = [
  { id: 'meeting', label: 'Meeting Rooms' },
  { id: 'workstations', label: 'Workstations' },
  { id: 'cubicles', label: 'Cubicles & Pods' },
  { id: 'support', label: 'Support & Storage' },
];

export interface WorkspaceLibraryItem {
  id: string;
  name: string;
  shortLabel: string;
  category: WorkspaceLibraryCategory;
  kind: string;
  subtype: string;
  dimensionsM: [number, number, number];
  summary: string;
  seats?: number;
  /** Verified commercial PBR GLB slug from `public/items/commercial/manifest.json`. */
  commercialSlug?: string;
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

  // ── Workstations ───────────────────────────────────────────────────────────
  {
    id: 'ws-bench-4pax',
    name: '4-Pax Back-to-Back Bench Cluster',
    shortLabel: '4-Pax Bench',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation',
    dimensionsM: [2.85, 1.24, 1.56],
    seats: 4,
    summary: '4-seat back-to-back oak benching desk with central PET acoustic spine, monitors & rolling pedestals.',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#333942', tertiaryTint: '#8b96a3', materialPreset: 'wood' },
    tags: ['workstation', 'bench', '4-pax', 'open-office'],
  },
  {
    id: 'ws-bench-6pax',
    name: '6-Pax Back-to-Back Bench Cluster',
    shortLabel: '6-Pax Bench',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation',
    dimensionsM: [4.25, 1.24, 1.56],
    seats: 6,
    summary: '6-seat open-office benching cluster with acoustic divider spine, 6 monitors & mobile pedestals.',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#333942', tertiaryTint: '#8b96a3', materialPreset: 'wood' },
    tags: ['workstation', 'bench', '6-pax', 'open-office'],
  },
  {
    id: 'ws-bench-2pax',
    name: '2-Pax Face-to-Face Workstation',
    shortLabel: '2-Pax Bench',
    category: 'workstations',
    kind: 'desk',
    subtype: 'workstation',
    dimensionsM: [1.48, 1.24, 1.52],
    seats: 2,
    summary: 'Compact 2-person face-to-face workstation bay with acoustic desk screen & pedestals.',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#333942', tertiaryTint: '#8b96a3', materialPreset: 'wood' },
    tags: ['workstation', 'bench', '2-pax'],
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

  // ── Cubicles & Pods ────────────────────────────────────────────────────────
  {
    id: 'ws-cubicle-4pod',
    name: '4-Seat Acoustic Cubicle Pod',
    shortLabel: '4-Seat Cubicle Pod',
    category: 'cubicles',
    kind: 'desk',
    subtype: 'cubicle-pod',
    dimensionsM: [3.2, 1.26, 3.2],
    seats: 4,
    summary: '4-person cross-partitioned felt acoustic cubicle cluster with L-desks, monitors & pedestals.',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#323842', tertiaryTint: '#8a95a2', materialPreset: 'wood' },
    tags: ['cubicle', 'pod', '4-pax', 'acoustic'],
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
    summary: '3-sided high-privacy PET acoustic felt cubicle with oak worktop, monitor & pedestal.',
    procedural: { shape: 'rect', tint: '#cca77e', accentTint: '#323842', tertiaryTint: '#85909d', materialPreset: 'wood' },
    tags: ['cubicle', 'privacy', 'single', 'acoustic'],
  },
  {
    id: 'ws-cubicle-l-oak',
    name: 'L-Shaped Corner Cubicle (Oak)',
    shortLabel: 'L-Cubicle Oak',
    category: 'cubicles',
    kind: 'desk',
    subtype: 'l-desk',
    dimensionsM: [1.65, 0.76, 1.6],
    seats: 1,
    commercialSlug: 'l-desk-corner-oak',
    summary: 'Modular corner L-shaped oak cubicle desk for open-plan bays.',
    tags: ['cubicle', 'l-desk', 'corner', 'oak'],
  },
  {
    id: 'ws-cubicle-l-dark',
    name: 'L-Shaped Corner Cubicle (Charcoal)',
    shortLabel: 'L-Cubicle Dark',
    category: 'cubicles',
    kind: 'desk',
    subtype: 'l-desk',
    dimensionsM: [1.65, 0.76, 1.6],
    seats: 1,
    commercialSlug: 'l-desk-corner-black',
    summary: 'Corner L-shaped workstation desk in charcoal & brushed steel.',
    tags: ['cubicle', 'l-desk', 'corner', 'dark'],
  },
  {
    id: 'ws-phone-booth',
    name: 'Acoustic Focus / Phone Booth',
    shortLabel: 'Phone Booth',
    category: 'cubicles',
    kind: 'joinery',
    subtype: 'phone-booth',
    dimensionsM: [1.15, 2.25, 1.15],
    seats: 1,
    summary: 'Soundproof timber-slat solo focus booth with clear glass door, writing ledge, stool & LED.',
    procedural: { shape: 'rect', tint: '#8f6949', accentTint: '#2a2e35', tertiaryTint: '#5f6b75', materialPreset: 'fluted-wood' },
    tags: ['pod', 'phone-booth', 'focus', 'acoustic'],
  },
  {
    id: 'ws-meeting-pod-4pax',
    name: '4-Pax Acoustic Huddle Pod',
    shortLabel: '4-Pax Huddle Pod',
    category: 'cubicles',
    kind: 'joinery',
    subtype: 'meeting-pod',
    dimensionsM: [2.2, 2.15, 1.75],
    seats: 4,
    summary: 'Semi-enclosed acoustic collaboration booth with twin banquettes, oak table & AV screen.',
    procedural: { shape: 'rect', tint: '#5f6b75', accentTint: '#2a2e35', tertiaryTint: '#8d97a1', materialPreset: 'boucle' },
    tags: ['pod', 'meeting-pod', 'huddle', 'acoustic'],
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
];

export const WORKSPACE_LIBRARY_BY_ID = new Map<string, WorkspaceLibraryItem>(
  WORKSPACE_MODEL_LIBRARY.map((m) => [m.id, m]),
);

export const WORKSPACE_THUMB_SVG =
  'data:image/svg+xml;base64,' +
  (typeof btoa === 'function'
    ? btoa(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="10" fill="#eef2f6"/><rect x="10" y="14" width="28" height="14" rx="2.5" fill="#c7a078"/><rect x="13" y="28" width="4" height="8" rx="1" fill="#334155"/><rect x="31" y="28" width="4" height="8" rx="1" fill="#334155"/></svg>',
      )
    : '');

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

/** Thumbnail URL for UI cards (verified commercial WebP preview or crisp architectural SVG icon). */
export function getWorkspaceLibraryThumbnail(item: WorkspaceLibraryItem, originOverride?: string): string {
  if (item.commercialSlug) {
    const entry = COMMERCIAL_GLB_BY_SLUG.get(item.commercialSlug);
    if (entry?.thumbnail) {
      return resolveCommercialAssetUrl(entry.thumbnail, entry.cdnThumbnail, originOverride);
    }
  }
  return WORKSPACE_THUMB_SVG;
}
