// packages/export-services/src/shop-drawings/fabrication-types.ts
// Shared fabrication, Sculta parametric assembly, 2D HLR projection,
// working cutting-list, and stock-nesting contracts.

export interface ScultaParamSpec {
  name: string;
  label: string;
  default: number;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  description?: string;
  line?: number;
  drifted?: boolean;
}

export interface FabricationEdgeBanding {
  /** Edge banding thickness (mm) on Length edge 1 (front / exposed). */
  L1?: number;
  /** Edge banding thickness (mm) on Length edge 2 (back). */
  L2?: number;
  /** Edge banding thickness (mm) on Width edge 1 (left / top). */
  W1?: number;
  /** Edge banding thickness (mm) on Width edge 2 (right / bottom). */
  W2?: number;
  /** Edge-band material / finish code (e.g. "ABS 2mm Oak" or "Veneer 0.5mm"). */
  material?: string;
}

export interface FabricationCncOp {
  kind: 'bore' | 'miter' | 'cutout' | 'groove' | 'curved';
  label: string;
  xMm?: number;
  yMm?: number;
  diameterMm?: number;
  depthMm?: number;
  widthMm?: number;
  heightMm?: number;
  angleDeg?: number;
  radiusMm?: number;
  face?: string;
}

export type FabricationPartRole =
  | 'carcass'
  | 'fronts'
  | 'worktop'
  | 'battens'
  | 'sheet'
  | 'linear'
  | 'upholstery'
  | 'metal'
  | 'glass'
  | 'hardware'
  | 'plinth'
  | 'decor';

export interface FabricationPartSpec {
  /** Short balloon tag keyed 1:1 to J-10x drawings and Excel cut list (e.g. "P01"). */
  partTag: string;
  name: string;
  group: string;
  role: FabricationPartRole;
  materialCode: string;
  materialName: string;
  qty: number;
  /** Finished dimensions [Length, Width, Thickness] in mm (sorted in part-local OBB frame). */
  finishedMm: [number, number, number];
  /** Net saw-cut dimensions [Length, Width, Thickness] in mm after edge-banding deductions. */
  cutMm: [number, number, number];
  /** Modeled centerline of one strip, before quantity and schedule rounding. */
  linearLengthMm?: number;
  edgeBanding: FabricationEdgeBanding;
  /** When true, 2D sheet nesting locks rotation to preserve wood/veneer grain direction. */
  grainLock: boolean;
  grainAxis?: 'L' | 'W' | 'H' | 'N';
  volumeMm3: number;
  surfaceAreaMm2: number;
  /** World/assembly-local bounding box (mm) in Z-up CAD frame. */
  bboxMinMm: [number, number, number];
  bboxMaxMm: [number, number, number];
  cncOps: FabricationCncOp[];
  isCurved: boolean;
  watertight: boolean;
  /** True when the piece comes from Tier-2 procedural heuristics rather than a verified B-Rep solid. */
  schematic?: boolean;
  notes?: string;
}

export interface FabricationContact {
  a: string;
  b: string;
  kind: 'Intersecting' | 'FlushContact' | 'NearGap' | 'Disjoint';
  minDistanceMm: number;
  allowedJoint?: boolean;
}

export interface ProjectedEdge2D {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  hidden: boolean;
  partTag?: string;
  layer?: string;
}

export interface ProjectedCutLoop2D {
  points: { x: number; y: number }[];
  partTag?: string;
  materialCode?: string;
  hatchPattern?: 'ANSI31' | 'ANSI37' | 'SOLID';
}

export interface ProjectedPartAnchor2D {
  partTag: string;
  label: string;
  plan?: { x: number; y: number };
  front?: { x: number; y: number };
  side?: { x: number; y: number };
}

export interface AssemblyProjectedViews {
  /** Plan (X-Y, looking -Z), coordinates in assembly-local mm with minX=0, minY=0. */
  plan: ProjectedEdge2D[];
  /** Front elevation (X-Z, looking +Y), coordinates in assembly-local mm with minX=0, z=0 at base. */
  front: ProjectedEdge2D[];
  /** Side elevation (Y-Z, looking -X), coordinates in assembly-local mm with minY=0, z=0 at base. */
  side: ProjectedEdge2D[];
  /** True cross-section loops sliced through assembly mid-depth (Front/Side section). */
  sectionLoops?: ProjectedCutLoop2D[];
  /** Balloon anchor positions for P01..Pn callouts on each view. */
  anchors?: ProjectedPartAnchor2D[];
}

export interface ScultaLintFinding {
  severity: 'warn' | 'info';
  code: string;
  part: string;
  message: string;
}

export interface StructureAddonMountMeta {
  face: 'front' | 'back' | 'top' | 'surround';
  offsetXmm: number;
  offsetYmm: number;
  offsetZmm: number;
}

export type CanopySupportStyle = 'posts_rails' | 'sweeping_ribs';

export interface StructureAddonMetadata {
  hostId: string;
  design: {
    kind: 'canopy' | 'shell';
    params: Record<string, number>;
    supportStyle?: CanopySupportStyle;
    platformHeightMm?: number;
    platformLed?: boolean;
  };
  mount: StructureAddonMountMeta;
}

export interface FabricationInstanceSpec {
  /** Unique physical part identifier within the compiled assembly (e.g. "rib_0", "rib_1"). */
  instanceId: string;
  /** Exact top-level script assignment target in Sculta-Pipe source (e.g. "rib_0"). */
  scriptTarget: string;
  /** Normalized group base name (e.g. "rib"). */
  baseName: string;
  /** Linked balloon tag of the grouped FabricationPartSpec row (e.g. "P03"). */
  partTag: string;
  group: string;
  materialCode: string;
  bboxMinMm: [number, number, number];
  bboxMaxMm: [number, number, number];
  sizeMm: [number, number, number];
  watertight: boolean;
  /** True when reachable from floor, host wall, mounted backing, or explicit declared support. */
  supported: boolean;
  supportReason?: string;
}

export interface FabricationAssemblyManifest {
  assemblyId: string;
  nodeId?: string;
  /** Content hash identifying the unique design revision (shared across identical placements). */
  designRevision?: string;
  /** Number of physical placements of this design in the project cutting list (default 1). */
  placementCount?: number;
  name: string;
  category: 'booth' | 'kiosk' | 'stand' | 'installation' | 'joinery' | 'wall-addon' | 'furniture' | 'ceiling-feature';
  templateId?: string;
  boqRef?: string;
  hostWallId?: string;
  /** Overall assembly extents [W, D, H] in mm. */
  overallMm: [number, number, number];
  /** Grouped fabrication cut-list rows (merged by identical material/dimensions/ops). */
  parts: FabricationPartSpec[];
  /** Unmerged physical part instances preserving individual IDs, script targets, bounds, and support status. */
  instances?: FabricationInstanceSpec[];
  /** Physical instance IDs that failed structural support-path verification. */
  unsupportedParts?: string[];
  contacts: FabricationContact[];
  clashCount: number;
  warnings: string[];
  /** True when Sculta Layer-A geometric lint reported zero findings/clashes. */
  lintClean?: boolean;
  /** Structured Layer-A craftsmanship/contact findings from the Sculta worker. */
  lintFindings?: ScultaLintFinding[];
  /** True when a Sculta boolean fell back to approximate mesh evaluation. */
  booleanApproximate?: boolean;
  /** Watertight, clash-free and no outstanding workshop review warnings. */
  verified: boolean;
  /** Origin tier: 'sculta' (exact B-Rep), 'parametric-ts' (built-in exact boxes), 'schematic' (Tier-2 estimate). */
  sourceEngine: 'sculta-worker' | 'sculta-cli' | 'parametric-ts' | 'schematic';
  projectedViews?: AssemblyProjectedViews;
}

export interface HostWallContextMm {
  wallId: string;
  side: 'interior' | 'exterior' | 'both';
  /** True mounted-face length in mm (developed arc length on curved walls, straight length on flat walls). */
  wallLengthMm: number;
  /** Straight chord length in mm between wall start and end (equals wallLengthMm when straight). */
  chordLengthMm?: number;
  /** Centerline circular arc radius in mm when curved. */
  arcRadiusMm?: number;
  wallHeightMm: number;
  wallThicknessMm: number;
  curveOffsetMm?: number;
  openingsMm: {
    id?: string;
    kind: 'door' | 'window';
    u0: number;
    u1: number;
    z0: number;
    z1: number;
  }[];
}

export interface ScultaAssemblyMetadata {
  /** Normalized photo geometry used to regenerate parts when dimensions change. */
  photoWall?: Record<string, unknown>;
  engineVersion: string;
  templateId?: string;
  sourceScript: string;
  params: Record<string, number>;
  paramSchema: ScultaParamSpec[];
  hostWallContext?: HostWallContextMm;
  manifest: FabricationAssemblyManifest;
  previewPngDataUrl?: string;
  /** User-uploaded inspiration / shop reference photo or sketch for wall addons, gypsum embeddings, kiosks & booths. */
  referenceImageDataUrl?: string;
  referenceImageTitle?: string;
  /** Tight normalized [uMin, vMin, uMax, vMax] crop of the feature itself inside the reference photo (excludes ceiling/floor/side walls). */
  referenceCropUV?: [number, number, number, number];
  /** Whether the reference photo is UV-skinned onto the 3D Sculta model surfaces in the viewport. */
  referenceSkinEnabled?: boolean;
  /** Optional 3D sculpted bas-relief heightfield config (organic swirl, flowing waves, dune ripples, etc.). */
  basReliefSpec?: Record<string, unknown>;
  /** Optional 3-axis CNC grayscale relief heightmap PNG (base64, extracted via Depth Anything V2 Small). */
  cncHeightmapPngBase64?: string;
  /** Back-plane offset (mm) from GLB origin to mounting plane touching wall face (exact even after curved-wall bending). */
  wallMountBackOffsetMm?: number;
  /** Effective mounted wall face curvature radius (mm) when conformally bent to a curved wall. */
  curvedWallRadiusMm?: number;
  /** True when the 3D Sculta script was synthesized dynamically by Vision/LLM AI rather than a static template fallback. */
  aiSynthesized?: boolean;
  /** Short human-readable summary of how the model was synthesized or adapted. */
  aiNote?: string;
  /** Deterministic revision hash binding cached GLB/STEP/SVG exports to this exact geometry state. */
  geometryRevision?: string;
  /** Revision hash of the cached stepBase64 / blueprintSvg artifacts. */
  artifactRevision?: string;
  /** True when post-CAD mesh deformation (curved-wall bending or bas-relief displacement) makes flat STEP/SVG invalid. */
  deformedMeshOnly?: boolean;
  /** Content hash of overridden or loaded binary GLB meshes (`hybrid-1to1`, `1to1`, skinned `clean-cad`), binding `geometryRevision` and IndexedDB GLB caching to the exact visual mesh. */
  meshOverrideHash?: string;
  /** Original named GLBs for Sculta load() calls. Shared inputs are stored once per assembly. */
  sourceAssets?: Record<string, string>;
  stepBase64?: string;
  /** Optional 3-view orthographic SVG blueprint generated natively by Sculta (`includeSvg: true`). */
  blueprintSvg?: string;
  /** True when Sculta Layer-A geometric lint reported zero issues. */
  lintClean?: boolean;
  /** Structured Layer-A lint findings forwarded from the Sculta worker. */
  lintFindings?: ScultaLintFinding[];
  /** True when Sculta reported an approximate boolean fallback during compilation. */
  booleanApproximate?: boolean;
}

export interface WorkshopStandards {
  /** Standard board sheet dimensions [Length, Width] in mm (default 2440 x 1220). */
  sheetSizeMm: [number, number];
  /** Saw blade kerf allowance in mm (default 4). */
  kerfMm: number;
  /** Perimeter sheet trim allowance in mm (default 15). */
  sheetTrimMm: number;
  /** Standard linear stock length in mm (default 3000). */
  linearStockMm: number;
  /** Default edge-banding thickness (mm) when an exposed edge is auto-detected. */
  defaultEdgeBandMm: number;
  /** Deduct edge-banding thickness from saw-cut size (default true). */
  deductEdgeBanding: boolean;
}

export const DEFAULT_WORKSHOP_STANDARDS: WorkshopStandards = {
  sheetSizeMm: [2440, 1220],
  kerfMm: 4,
  sheetTrimMm: 15,
  linearStockMm: 3000,
  defaultEdgeBandMm: 2.0,
  deductEdgeBanding: true,
};

export interface SheetPlacement {
  sheetIndex: number;
  assemblyId: string;
  partTag: string;
  partName: string;
  xMm: number;
  yMm: number;
  wMm: number;
  hMm: number;
  rotated: boolean;
}

/** A required cut with no allocation in the rectangular stock plan. */
export interface UnnestedSheetPart {
  assemblyId: string;
  partTag: string;
  partName: string;
  materialCode: string;
  thicknessMm: number;
  lengthMm: number;
  widthMm: number;
  qty: number;
  reason: string;
}

export interface SheetMaterialNesting {
  materialCode: string;
  materialName: string;
  thicknessMm: number;
  sheetSizeMm: [number, number];
  sheetsRequired: number;
  partCount: number;
  netAreaM2: number;
  grossAreaM2: number;
  utilizationPct: number;
  wastePct: number;
  placements: SheetPlacement[];
  unnested: UnnestedSheetPart[];
}

export interface LinearBarCut {
  barIndex: number;
  stockLengthMm: number;
  usedMm: number;
  offcutMm: number;
  cuts: { assemblyId: string; partTag: string; partName: string; lengthMm: number }[];
}

export interface LinearMaterialNesting {
  materialCode: string;
  materialName: string;
  sectionMm: [number, number];
  stockLengthMm: number;
  barsRequired: number;
  /** Net cut demand including cuts still needing an approved splice or longer stock. */
  totalLinearM: number;
  /** Length of the standard stock actually allocated to packable cuts. */
  stockLinearM: number;
  /** Waste on allocated bars only. Null if no bars could be allocated. */
  wastePct: number | null;
  oversizeCuts: LinearBarCut['cuts'];
  bars: LinearBarCut[];
}

export interface SurfaceMaterialTakeoff {
  materialCode: string;
  materialName: string;
  role: FabricationPartRole;
  partCount: number;
  netAreaM2: number;
  grossAreaM2: number;
}

export interface HardwareScheduleRow {
  assemblyId: string;
  assemblyName: string;
  code: string;
  description: string;
  qty: number;
  unit: 'Nos' | 'lm' | 'Set';
  notes?: string;
}

export interface ProjectCuttingListReport {
  standards: WorkshopStandards;
  generatedAt: string;
  assemblies: FabricationAssemblyManifest[];
  totalParts: number;
  totalClashes: number;
  sheetNesting: SheetMaterialNesting[];
  unnestedSheetParts: UnnestedSheetPart[];
  linearNesting: LinearMaterialNesting[];
  surfaceTakeoffs: SurfaceMaterialTakeoff[];
  hardwareSchedule: HardwareScheduleRow[];
}

/** Optional snapshot of client-side architectural features (canopies, wall cladding, artworks). */
export interface ArchitecturalFeatureSnapshot {
  ceilings?: {
    id: string;
    kind: string;
    shape: string;
    style: string;
    centerM: { x: number; y: number };
    widthM: number;
    depthM: number;
    radiusM?: number;
    wallTopM: number;
    dropM: number;
    label: string;
    code?: string;
    colourName?: string;
  }[];
  wallCladdings?: {
    productId: string;
    wallIds: string[];
    curved: boolean;
    style: string;
    label: string;
    code?: string;
    colourName?: string;
  }[];
  wallArtworks?: {
    productId: string;
    wallIds: string[];
    style: string;
    label: string;
    code?: string;
    widthM: number;
    heightM: number;
    frameName?: string;
  }[];
  glazingExecutions?: {
    productId?: string;
    wallIds: string[];
    curved: boolean;
    style: string;
    label: string;
    frameName?: string;
  }[];
}
