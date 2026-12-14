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
  return PROCEDURAL_THUMB_BY_SUBTYPE[item.subtype] ?? WORKSPACE_THUMB_SVG;
}
