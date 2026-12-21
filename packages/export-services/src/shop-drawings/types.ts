// packages/export-services/src/shop-drawings/types.ts
// Neutral CAD Shop-Drawing Intermediate Representation (IR).
// Coordinates are always in real-world millimetres (mm) in Model Space,
// and sheet millimetres (mm) on ISO Paper Space layouts.

export interface Point2D {
  x: number;
  y: number;
}

export interface BoundingBox2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CadLayerDef {
  name: string;
  /** AutoCAD ACI colour index (1..255). */
  colorIndex: number;
  /** Lineweight in 1/100 mm (e.g. 13, 18, 25, 35, 50). */
  lineweightMm100: number;
  lineType?: 'CONTINUOUS' | 'DASHED' | 'CENTER' | 'DOT';
  plot?: boolean;
}

export interface CadLineEntity {
  kind: 'line';
  layer: string;
  a: Point2D;
  b: Point2D;
  space?: 'model' | string;
}

export interface CadPolylineVertex {
  x: number;
  y: number;
  /** DXF bulge = tan(includedAngle / 4); 0 for straight segments. */
  bulge?: number;
}

export interface CadPolylineEntity {
  kind: 'polyline';
  layer: string;
  vertices: CadPolylineVertex[];
  closed?: boolean;
  space?: 'model' | string;
}

export interface CadArcEntity {
  kind: 'arc';
  layer: string;
  center: Point2D;
  radius: number;
  /** Degrees, counter-clockwise from +X. */
  startAngleDeg: number;
  endAngleDeg: number;
  space?: 'model' | string;
}

export interface CadCircleEntity {
  kind: 'circle';
  layer: string;
  center: Point2D;
  radius: number;
  space?: 'model' | string;
}

export interface CadTextEntity {
  kind: 'text';
  layer: string;
  position: Point2D;
  height: number;
  text: string;
  rotationDeg?: number;
  hAlign?: 'left' | 'center' | 'right';
  vAlign?: 'baseline' | 'middle' | 'top';
  space?: 'model' | string;
}

export interface CadHatchEntity {
  kind: 'hatch';
  layer: string;
  pattern: 'SOLID' | 'ANSI31' | 'ANSI37';
  loops: Point2D[][];
  patternScale?: number;
  patternAngleDeg?: number;
  space?: 'model' | string;
}

export interface CadDimLinearEntity {
  kind: 'dimLinear';
  layer: string;
  p1: Point2D;
  p2: Point2D;
  /** Point lying on the dimension line itself. */
  dimLinePoint: Point2D;
  /** Optional explicit text override (otherwise formatted in mm). */
  textOverride?: string;
  space?: 'model' | string;
}

export interface CadBlockInsertEntity {
  kind: 'insert';
  layer: string;
  blockName: string;
  position: Point2D;
  scaleX?: number;
  scaleY?: number;
  rotationDeg?: number;
  space?: 'model' | string;
}

export type CadEntity =
  | CadLineEntity
  | CadPolylineEntity
  | CadArcEntity
  | CadCircleEntity
  | CadTextEntity
  | CadHatchEntity
  | CadDimLinearEntity
  | CadBlockInsertEntity;

export interface CadBlockDef {
  name: string;
  basePoint: Point2D;
  entities: CadEntity[];
  /** Anonymous block (70 = 1). Dimension geometry blocks must be anonymous. */
  anonymous?: boolean;
}

export interface CadSheetViewport {
  /** Paper-space centre (mm). */
  paperCenter: Point2D;
  /** Paper-space width & height (mm). */
  paperWidth: number;
  paperHeight: number;
  /** Model-space target centre (mm). */
  modelCenter: Point2D;
  /** Scale denominator (e.g. 50 for 1:50, 100 for 1:100, 20 for 1:20). */
  scaleDenominator: number;
  /** Layers frozen inside this viewport only. */
  frozenLayers: string[];
}

import type {
  ArchitecturalFeatureSnapshot,
  FabricationAssemblyManifest,
  ProjectCuttingListReport,
  WorkshopStandards,
} from './fabrication-types';
import type { StructureAddonBoqRow } from './structure-addon-export';

export type {
  ArchitecturalFeatureSnapshot,
  FabricationAssemblyManifest,
  ProjectCuttingListReport,
  StructureAddonBoqRow,
  WorkshopStandards,
};

export interface CadSheetSpec {
  /** Layout tab / sheet number (e.g. "A-101"). */
  sheetNumber: string;
  title: string;
  discipline:
    | 'Architectural'
    | 'FF&E'
    | 'RCP'
    | 'Elevations'
    | 'InteriorElevations'
    | 'Sections'
    | 'Joinery'
    | 'CuttingList';
  paper: 'A3' | 'A1';
  widthMm: number;
  heightMm: number;
  /** Bounding box of this view inside Model Space (mm). */
  modelBounds: BoundingBox2D;
  /** Architectural plot ratio denominator (e.g. 50 -> "1:50"). */
  scaleDenominator: number;
  viewport: CadSheetViewport;
  /** Layers visible for this sheet (all others frozen on this sheet). */
  visibleLayers: string[];
  /** Optional rich metadata for plotter rail accuracy & J-10x iso insets. */
  sheetMeta?: {
    ffePieceCount?: number;
    assemblyId?: string;
    previewPngDataUrl?: string;
    clashCount?: number;
    warningCount?: number;
    verified?: boolean;
    netFloorAreaM2?: number;
    roomCount?: number;
    lightPointCount?: number;
    soffitMm?: number;
  };
}

export interface ShopDrawingProjectMeta {
  projectName?: string;
  projectNumber?: string;
  clientName?: string;
  company?: string;
  companyWebsite?: string;
  contractor?: string;
  consultant?: string;
  includeContractor?: boolean;
  includeConsultant?: boolean;
  locationZone?: string;
  projectManager?: string;
  siteEngineer?: string;
  originatorName?: string;
  originatorDesignation?: string;
  clientRepName?: string;
  clientRepDesignation?: string;
  issueStatus?: string;
  revision?: string;
  date?: string;
  drawingPrefix?: string;
  /** Inline PNG/JPEG data URLs for the architectural side title block. */
  companyLogo?: string;
  companyLogoWhite?: string;
  companyLogoIsLight?: boolean;
  companyLogoWidth?: number;
  companyLogoHeight?: number;
  clientLogo?: string;
  clientLogoWidth?: number;
  clientLogoHeight?: number;
  accentColor?: string;
}

export interface ShopDrawingResolvedMeta extends ShopDrawingProjectMeta {
  projectName: string;
  clientName: string;
  company: string;
  consultant: string;
  revision: string;
  date: string;
  drawingPrefix: string;
}

export interface ShopDrawingBoqTag {
  sn: string;
  code: string;
  division: 'furniture' | 'joinery' | 'fitout';
  brand?: string;
  model: string;
  qty: number;
  unit: string;
  dimensionsMm?: string;
  finishes?: { role: string; code: string; name: string; hex: string }[];
  tagKeys?: string[];
}

export interface ShopDrawingDocument {
  meta: ShopDrawingResolvedMeta;
  layers: CadLayerDef[];
  blocks: CadBlockDef[];
  modelEntities: CadEntity[];
  sheets: CadSheetSpec[];
  summary: {
    walls: number;
    doors: number;
    windows: number;
    columns: number;
    furniture: number;
    joineryDetails: number;
    interiorElevations?: number;
    fabricationParts?: number;
    sheetCount: number;
  };
  fabricationAssemblies?: FabricationAssemblyManifest[];
  cuttingList?: ProjectCuttingListReport;
  structureBoq?: StructureAddonBoqRow[];
}

export type ShopDrawingEngineBackend = 'cadcraft-cli' | 'builtin-vector';

export interface ShopDrawingExportResult {
  document: ShopDrawingDocument;
  dxfText: string;
  cadcraftScript: string;
  cadcraftCommands: { command: string; params: Record<string, unknown> }[];
}
