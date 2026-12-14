// apps/design-build-editor/src/features/cad-import/cad-import.ts
// Native AutoCAD `.dwg` & `.dxf` upload bridge for Design & Build.
//
// Architecture (100% Vercel-safe):
//   1. Binary `.dwg` (AC10xx) & ASCII `.dxf` -> remote `CADCRAFT_WORKER_URL/import`
//      (uses `storytold/cadcraft` v0.21.0 to inspect layers/layouts/$INSUNITS/viewports,
//      hide pure title-block/border/viewport layers, and plot exact-scale vector PDFs).
//   2. Off-Vercel self-hosted fallback: optional `CADCRAFT_CLI_PATH` / `CADCRAFT_CLI_AUTO=1`
//      (never executes native binaries on `process.env.VERCEL`).
//   3. Pure-TypeScript serverless fallback for ASCII `.dxf`: parses `$INSUNITS`, strips
//      title-block/border CAD layers, and renders a crisp exact-scale `1:N` vector PDF via
//      `jsPDF` directly inside Next.js serverless even when no worker URL is configured.

import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { jsPDF } from 'jspdf';
import { classifyArchitecturalLayer } from 'design-build-extraction-mupdf';

const execFileAsync = promisify(execFile);

const MM_PER_PT_1_TO_1 = 25.4 / 72;
const NICE_SCALES = [10, 20, 25, 40, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000];

const INSUNITS_MAP: Record<number, { units: string; unitToMm: number }> = {
  1: { units: 'in', unitToMm: 25.4 },
  2: { units: 'ft', unitToMm: 304.8 },
  4: { units: 'mm', unitToMm: 1.0 },
  5: { units: 'cm', unitToMm: 10.0 },
  6: { units: 'm', unitToMm: 1000.0 },
};

export const TITLE_BLOCK_LAYER_RE =
  /^(?:[A-Z0-9]{1,4}[-_.])?(?:TTLB|TBLOCK|TITLE(?:[-_ ]?BLOCK)?|TITLEBLOCK|BORDER|SHEET[-_ ]?(?:BORDER|FRAME|NOTES|DATA|TITLE)|FRAME|TB(?:[-_.]|$)|CARTOUCHE|VIEWPORT|VPORT|DEFPOINTS|NPLT|NOPLOT|NONPLOT|XREF[-_ ]?TB|STAMP|LOGO|REV(?:ISION)?(?:[-_ ]?(?:TBL|TABLE|CLOUD))?|KEY[-_ ]?PLAN|LEGEND[-_ ]?(?:BOX|FRAME|BORDER)|NOTES[-_ ]?(?:BOX|FRAME))$/i;

const TITLE_BLOCK_SUBSTRING_RE =
  /(?:^|[-_. ])(?:ttlb|tblock|title[-_ ]?block|titleblock|cartouche|defpoints|viewport|vport|noplot|nplt|sheet[-_ ]?border|sheet[-_ ]?frame|rev[-_ ]?table|key[-_ ]?plan)(?:$|[-_. ])/i;

export type DetectedInputFormat = 'pdf' | 'dwg' | 'dxf' | 'unknown';

export interface CadGlazingSegment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  mx: number;
  my: number;
  curved: boolean;
  layer: string;
}

export interface CadSemanticBlock {
  /** Projected center in MuPDF PDF point coordinates (top-down Y). */
  cx: number;
  cy: number;
  /** Physical dimensions in metres (exact from CAD block extents * scale * unitToMm, or semantic defaults). */
  widthM: number;
  depthM: number;
  /** Rotation in radians (CCW in CAD Model Space). */
  angleRad: number;
  /** True when widthM/depthM came directly from the CAD BLOCK geometry extents. */
  hasExtents: boolean;
  blockName: string;
  layer: string;
  category: 'sanitary' | 'furniture' | 'column';
  kind: string;
  subtype: string;
  label: string;
}

export interface CadSheetInfo {
  page: number;
  layout: string;
  title: string;
  scaleDenominator: number | null;
  scaleMmPerPt: number | null;
  isPlanLikely: boolean;
  rankScore?: number;
}

export interface CadImportResult {
  ok: true;
  engine: 'cadcraft-worker' | 'cadcraft-cli' | 'builtin-dxf-vector';
  sourceFormat: 'dwg' | 'dxf';
  dwgHeader: string | null;
  units: string;
  insunits: number;
  unitToMm: number;
  hiddenTitleBlockLayers: string[];
  hiddenMepLayers: string[];
  hiddenRcpLayers: string[];
  glazingLayers: string[];
  wallLayers: string[];
  cadGlazingSegments: CadGlazingSegment[];
  cadBlocks: CadSemanticBlock[];
  detectedModelBorder: boolean;
  allLayerCount: number;
  hasPaperSpaceLayouts: boolean;
  sheets: CadSheetInfo[];
  suggestedPage: number;
  selectedSheet: CadSheetInfo | null;
  pdfBytes: Uint8Array;
  elapsedMs: number;
}

export interface CadImportOptions {
  mode: 'pages' | 'extract';
  chosenPage?: number;
  layout?: string;
  stripTitleBlocks?: boolean;
}

export function isTitleBlockLayerName(name: string): boolean {
  const s = String(name || '').trim();
  if (!s || s === '0') return false;
  return TITLE_BLOCK_LAYER_RE.test(s) || TITLE_BLOCK_SUBSTRING_RE.test(s);
}

/**
 * Inspects file magic bytes and optional filename extension to classify
 * uploaded architectural drawings into `%PDF`, binary AutoCAD `.dwg` (`AC10xx`),
 * or ASCII `.dxf`.
 */
export function detectCadFileFormat(bytes: Uint8Array, fileName = ''): DetectedInputFormat {
  if (!bytes || bytes.length < 4) return 'unknown';
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    return 'pdf';
  }
  if (bytes.length >= 6) {
    const head6 = Buffer.from(bytes.subarray(0, 6)).toString('latin1');
    if (/^AC10\d\d$/.test(head6)) return 'dwg';
  }
  if (/\.dwg$/i.test(fileName)) return 'dwg';

  // ASCII DXF starts with group `0` + `SECTION` (or comment `999`) within the first 512 bytes
  const sample = Buffer.from(bytes.subarray(0, Math.min(512, bytes.length))).toString('utf8');
  if (/\bSECTION\b/.test(sample) && (/\bHEADER\b|\bTABLES\b|\bENTITIES\b|\bBLOCKS\b/.test(sample) || /^\s*(?:0|999)\r?\n/.test(sample))) {
    return 'dxf';
  }
  if (/\.dxf$/i.test(fileName)) return 'dxf';
  return 'unknown';
}

export function isCadFileName(fileName: string): boolean {
  return /\.(dwg|dxf)$/i.test(String(fileName || '').trim());
}

// ---------------------------------------------------------------------------
// Pure-TypeScript Serverless DXF -> Exact-Scale Vector PDF Fallback
// ---------------------------------------------------------------------------

const NON_SEMANTIC_BLOCK_RE =
  /^(?:\*|[a-z]\$c[0-9a-f]+|dim|arrow|tick|dot|north|grid|axis|bubble|tag|callout|title|ttlb|border|stamp|logo|rev|scale|note|legend|section|elev|hatch|xref|ref)/i;

const CAD_BLOCK_RULES: ReadonlyArray<{
  re: RegExp;
  category: 'sanitary' | 'furniture' | 'column';
  kind: string;
  subtype: string;
  label: string;
  defW: number;
  defD: number;
}> = [
  { re: /(?:^|[-_. ])(?:wc|w\.c|toilet|commode|water[-_ ]?closet|bidet|wc[-_ ]?wall|wc[-_ ]?floor)(?:$|[-_. 0-9])|座便|马桶|inodoro|مرحاض/i, category: 'sanitary', kind: 'sanitary', subtype: 'wc', label: 'Wall-Hung WC', defW: 0.42, defD: 0.62 },
  { re: /(?:^|[-_. ])(?:urinal)(?:$|[-_. 0-9])|小便/i, category: 'sanitary', kind: 'sanitary', subtype: 'urinal', label: 'Urinal', defW: 0.38, defD: 0.36 },
  { re: /(?:^|[-_. ])(?:wash[-_ ]?basin|hand[-_ ]?basin|basin|lavatory|vanity[-_ ]?sink|whb|sink)(?:$|[-_. 0-9])|洗手|台盆|lavabo/i, category: 'sanitary', kind: 'sanitary', subtype: 'basin', label: 'Wash Basin', defW: 0.55, defD: 0.45 },
  { re: /(?:^|[-_. ])(?:bath[-_ ]?tub|bathtub|jacuzzi|whirlpool)(?:$|[-_. 0-9])|浴缸|ba[ñn]era/i, category: 'sanitary', kind: 'sanitary', subtype: 'bathtub', label: 'Bathtub', defW: 1.7, defD: 0.78 },
  { re: /(?:^|[-_. ])(?:shower(?:[-_ ]?(?:tray|stall|enclosure|cubicle))?)(?:$|[-_. 0-9])|淋浴|ducha/i, category: 'sanitary', kind: 'sanitary', subtype: 'shower', label: 'Shower Enclosure', defW: 0.95, defD: 0.95 },
  { re: /(?:^|[-_. ])(?:king[-_ ]?bed|queen[-_ ]?bed|double[-_ ]?bed|master[-_ ]?bed)(?:$|[-_. 0-9])|双人床/i, category: 'furniture', kind: 'bed', subtype: 'double-bed', label: 'Double Bed', defW: 1.8, defD: 2.05 },
  { re: /(?:^|[-_. ])(?:single[-_ ]?bed|twin[-_ ]?bed|bunk[-_ ]?bed|bed)(?:$|[-_. 0-9])|单人床|cama/i, category: 'furniture', kind: 'bed', subtype: 'single-bed', label: 'Single Bed', defW: 1.0, defD: 2.05 },
  { re: /(?:^|[-_. ])(?:bedside|night[-_ ]?stand|night[-_ ]?table)(?:$|[-_. 0-9])|床头柜/i, category: 'furniture', kind: 'table', subtype: 'bedside-table', label: 'Bedside Table', defW: 0.52, defD: 0.48 },
  { re: /(?:^|[-_. ])(?:banquette|booth[-_ ]?seat)(?:$|[-_. 0-9])/i, category: 'furniture', kind: 'sofa', subtype: 'banquette', label: 'Built-in Banquette', defW: 2.0, defD: 0.75 },
  { re: /(?:^|[-_. ])(?:sofa|couch|settee|loveseat|sectional)(?:$|[-_. 0-9])|沙发/i, category: 'furniture', kind: 'sofa', subtype: 'sofa', label: 'Lounge Sofa', defW: 1.8, defD: 0.85 },
  { re: /(?:^|[-_. ])(?:arm[-_ ]?chair|lounge[-_ ]?chair|easy[-_ ]?chair|club[-_ ]?chair)(?:$|[-_. 0-9])/i, category: 'furniture', kind: 'seat', subtype: 'armchair', label: 'Lounge Armchair', defW: 0.85, defD: 0.82 },
  { re: /(?:^|[-_. ])(?:bar[-_ ]?stool|stool)(?:$|[-_. 0-9])|吧椅/i, category: 'furniture', kind: 'seat', subtype: 'stool', label: 'Bar Stool', defW: 0.42, defD: 0.42 },
  { re: /(?:^|[-_. ])(?:chair|office[-_ ]?chair|task[-_ ]?chair|dining[-_ ]?chair|exec[-_ ]?chair)(?:$|[-_. 0-9])|椅|silla/i, category: 'furniture', kind: 'seat', subtype: 'chair', label: 'Chair', defW: 0.58, defD: 0.58 },
  { re: /(?:^|[-_. ])(?:wardrobe|closet|armoire)(?:$|[-_. 0-9])|衣柜/i, category: 'furniture', kind: 'storage', subtype: 'wardrobe', label: 'Wardrobe', defW: 1.2, defD: 0.6 },
  { re: /(?:^|[-_. ])(?:credenza|sideboard|cabinet|cupboard|locker|filing|bookcase|shelv)(?:$|[-_. 0-9])|书柜|文件柜/i, category: 'furniture', kind: 'storage', subtype: 'credenza', label: 'Storage Credenza', defW: 1.4, defD: 0.5 },
  { re: /(?:^|[-_. ])(?:reception(?:[-_ ]?(?:desk|counter))?|service[-_ ]?counter|bar[-_ ]?counter)(?:$|[-_. 0-9])|前台/i, category: 'furniture', kind: 'desk', subtype: 'reception-counter', label: 'Reception Counter', defW: 2.4, defD: 0.8 },
  { re: /(?:^|[-_. ])(?:conference|meeting[-_ ]?tab|board[-_ ]?room[-_ ]?tab)(?:$|[-_. 0-9])|会议桌/i, category: 'furniture', kind: 'table', subtype: 'meeting-table', label: 'Meeting Table', defW: 2.8, defD: 1.2 },
  { re: /(?:^|[-_. ])(?:dining[-_ ]?tab)(?:$|[-_. 0-9])|餐桌/i, category: 'furniture', kind: 'table', subtype: 'dining-table', label: 'Dining Table', defW: 1.6, defD: 0.9 },
  { re: /(?:^|[-_. ])(?:coffee[-_ ]?tab|tea[-_ ]?tab|side[-_ ]?tab)(?:$|[-_. 0-9])|茶几/i, category: 'furniture', kind: 'table', subtype: 'coffee-table', label: 'Coffee Table', defW: 0.85, defD: 0.65 },
  { re: /(?:^|[-_. ])(?:desk|workstation|exec[-_ ]?desk|office[-_ ]?desk)(?:$|[-_. 0-9])|办公桌|escritorio/i, category: 'furniture', kind: 'desk', subtype: 'desk', label: 'Workstation Desk', defW: 1.6, defD: 0.8 },
  { re: /(?:^|[-_. ])(?:tv|television|monitor|display[-_ ]?screen)(?:$|[-_. 0-9])|电视/i, category: 'furniture', kind: 'screen', subtype: 'screen', label: 'Wall-Mounted Display', defW: 1.45, defD: 0.15 },
  { re: /(?:^|[-_. ])(?:kitchen|cooktop|stove|range|fridge|refrigerator|pantry[-_ ]?unit)(?:$|[-_. 0-9])|炉灶|冰箱/i, category: 'furniture', kind: 'fixture', subtype: 'kitchen-unit', label: 'Kitchen Unit', defW: 1.2, defD: 0.65 },
  { re: /(?:^|[-_. ])(?:col(?:umn)?|pillar|stanchion)(?:$|[-_. 0-9])|柱/i, category: 'column', kind: 'column', subtype: 'column', label: 'Structural Column', defW: 0.45, defD: 0.45 },
];

export function classifyCadBlockName(blockName: string, layer = '') {
  const name = String(blockName || '').trim();
  if (!name || name.length < 2 || NON_SEMANTIC_BLOCK_RE.test(name)) return null;
  const layCat = classifyArchitecturalLayer(layer);
  if (layCat === 'titleBlock' || layCat === 'mep' || layCat === 'rcp') return null;
  for (const rule of CAD_BLOCK_RULES) {
    if (rule.re.test(name)) {
      if (rule.category === 'column' && /(?:furn|text|anno|dim|grid|axis|door|wind)/i.test(layer)) continue;
      return rule;
    }
  }
  return null;
}

interface DxfEntityLite {
  type: string;
  layer: string;
  paperSpace: number;
  flags: number;
  blockName?: string;
  x10?: number;
  y20?: number;
  x11?: number;
  y21?: number;
  x12?: number;
  y22?: number;
  x13?: number;
  y23?: number;
  f40?: number;
  f41?: number;
  f42?: number;
  f50?: number;
  f51?: number;
  pts: Array<{ x: number; y: number; bulge?: number }>;
  text?: string;
}

interface RawFallbackBlock {
  wx: number;
  wy: number;
  widthM: number;
  depthM: number;
  angleRad: number;
  hasExtents: boolean;
  blockName: string;
  layer: string;
  category: 'sanitary' | 'furniture' | 'column';
  kind: string;
  subtype: string;
  label: string;
}

interface ParsedDxfFallback {
  insunits: number;
  units: string;
  unitToMm: number;
  hiddenTitleBlockLayers: string[];
  hiddenMepLayers: string[];
  hiddenRcpLayers: string[];
  glazingLayers: string[];
  wallLayers: string[];
  allLayerCount: number;
  detectedModelBorder: boolean;
  entities: DxfEntityLite[];
  rawBlocks: RawFallbackBlock[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export function parseDxfEntitiesForFallback(dxfText: string): ParsedDxfFallback {
  const lines = String(dxfText || '').split(/\r?\n/);
  let section = '';
  let inHeaderVar = '';
  let insunits = 0;
  let lunits = 0;
  let cur: (DxfEntityLite & { pendingX?: number }) | null = null;
  let inBlock = false;
  let curBlockName = '';
  const blockDefs = new Map<string, { baseX: number; baseY: number; minX: number; minY: number; maxX: number; maxY: number; hasPts: boolean }>();
  const rawEntities: DxfEntityLite[] = [];
  const rawInserts: Array<{ blockName: string; layer: string; ix: number; iy: number; sx: number; sy: number; rotDeg: number }> = [];
  const layerCounts = new Map<string, number>();

  const flush = () => {
    if (!cur) return;
    if (inBlock && curBlockName && !curBlockName.startsWith('*')) {
      let def = blockDefs.get(curBlockName);
      if (!def) {
        def = { baseX: 0, baseY: 0, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, hasPts: false };
        blockDefs.set(curBlockName, def);
      }
      const addPt = (px?: number, py?: number) => {
        if (!Number.isFinite(px) || !Number.isFinite(py)) return;
        if (px! < def!.minX) def!.minX = px!;
        if (py! < def!.minY) def!.minY = py!;
        if (px! > def!.maxX) def!.maxX = px!;
        if (py! > def!.maxY) def!.maxY = py!;
        def!.hasPts = true;
      };
      if (cur.pts.length) {
        for (const p of cur.pts) addPt(p.x, p.y);
      } else if (Number.isFinite(cur.x10) && Number.isFinite(cur.y20)) {
        const r = cur.type === 'CIRCLE' || cur.type === 'ARC' ? Math.abs(cur.f40 || 0) : 0;
        addPt(cur.x10! - r, cur.y20! - r);
        addPt(cur.x10! + r, cur.y20! + r);
        addPt(cur.x11, cur.y21);
      }
      cur = null;
      return;
    }
    if (!inBlock && cur.paperSpace !== 1) {
      rawEntities.push(cur);
      layerCounts.set(cur.layer, (layerCounts.get(cur.layer) ?? 0) + 1);
      if (cur.type === 'INSERT' && cur.blockName && Number.isFinite(cur.x10) && Number.isFinite(cur.y20)) {
        rawInserts.push({
          blockName: cur.blockName,
          layer: cur.layer,
          ix: cur.x10!,
          iy: cur.y20!,
          sx: Number.isFinite(cur.f41) && Math.abs(cur.f41!) > 1e-4 ? cur.f41! : 1,
          sy: Number.isFinite(cur.f42) && Math.abs(cur.f42!) > 1e-4 ? cur.f42! : 1,
          rotDeg: Number.isFinite(cur.f50) ? cur.f50! : 0,
        });
      }
    }
    cur = null;
  };

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i]!.trim(), 10);
    const val = lines[i + 1] ?? '';
    const vTrim = val.trim();

    if (code === 0 && vTrim === 'SECTION') {
      flush();
      if (i + 3 < lines.length && parseInt(lines[i + 2]!.trim(), 10) === 2) {
        section = (lines[i + 3] || '').trim().toUpperCase();
        i += 2;
      }
      continue;
    }
    if (code === 0 && vTrim === 'ENDSEC') {
      flush();
      section = '';
      inBlock = false;
      curBlockName = '';
      continue;
    }
    if (section === 'HEADER') {
      if (code === 9) inHeaderVar = vTrim;
      else if (code === 70) {
        if (inHeaderVar === '$INSUNITS') insunits = parseInt(vTrim, 10) || 0;
        else if (inHeaderVar === '$LUNITS') lunits = parseInt(vTrim, 10) || 0;
        inHeaderVar = '';
      }
      continue;
    }
    if (section === 'BLOCKS') {
      if (code === 0 && vTrim === 'BLOCK') {
        flush();
        inBlock = true;
        curBlockName = '';
        continue;
      }
      if (code === 0 && vTrim === 'ENDBLK') {
        flush();
        inBlock = false;
        curBlockName = '';
        continue;
      }
      if (inBlock && !cur) {
        if (code === 2) {
          curBlockName = vTrim;
          if (curBlockName && !curBlockName.startsWith('*') && !blockDefs.has(curBlockName)) {
            blockDefs.set(curBlockName, { baseX: 0, baseY: 0, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, hasPts: false });
          }
          continue;
        }
        if (curBlockName && !curBlockName.startsWith('*')) {
          const def = blockDefs.get(curBlockName);
          if (def && code === 10) def.baseX = parseFloat(vTrim) || 0;
          else if (def && code === 20) def.baseY = parseFloat(vTrim) || 0;
        }
      }
    }
    if (section !== 'ENTITIES' && !(section === 'BLOCKS' && inBlock && curBlockName && !curBlockName.startsWith('*'))) continue;

    if (code === 0) {
      flush();
      cur = { type: vTrim.toUpperCase(), layer: '0', paperSpace: 0, flags: 0, pts: [] };
      continue;
    }
    if (!cur) continue;
    if (code === 2 && cur.type === 'INSERT') cur.blockName = vTrim;
    else if (code === 8) cur.layer = vTrim || '0';
    else if (code === 67) cur.paperSpace = parseInt(vTrim, 10) || 0;
    else if (code === 70) cur.flags = parseInt(vTrim, 10) || 0;
    else if (code === 1) cur.text = val;
    else if (code === 10) {
      const n = parseFloat(vTrim);
      if (cur.type === 'LWPOLYLINE') cur.pendingX = n;
      else cur.x10 = n;
    } else if (code === 20) {
      const n = parseFloat(vTrim);
      if (cur.type === 'LWPOLYLINE') {
        if (Number.isFinite(cur.pendingX) && Number.isFinite(n)) {
          cur.pts.push({ x: cur.pendingX!, y: n });
        }
        cur.pendingX = undefined;
      } else cur.y20 = n;
    } else if (code === 42) {
      if (cur.type === 'LWPOLYLINE' && cur.pts.length > 0) {
        cur.pts[cur.pts.length - 1]!.bulge = parseFloat(vTrim) || 0;
      } else if (cur.type === 'INSERT') {
        cur.f42 = parseFloat(vTrim);
      }
    } else if (code === 11) cur.x11 = parseFloat(vTrim);
    else if (code === 21) cur.y21 = parseFloat(vTrim);
    else if (code === 12) cur.x12 = parseFloat(vTrim);
    else if (code === 22) cur.y22 = parseFloat(vTrim);
    else if (code === 13) cur.x13 = parseFloat(vTrim);
    else if (code === 23) cur.y23 = parseFloat(vTrim);
    else if (code === 40) cur.f40 = parseFloat(vTrim);
    else if (code === 41) cur.f41 = parseFloat(vTrim);
    else if (code === 50) cur.f50 = parseFloat(vTrim);
    else if (code === 51) cur.f51 = parseFloat(vTrim);
  }
  flush();

  const totalModel = rawEntities.length;
  const hiddenTitleBlockLayers: string[] = [];
  const hiddenMepLayers: string[] = [];
  const hiddenRcpLayers: string[] = [];
  const glazingLayers: string[] = [];
  const wallLayers: string[] = [];
  for (const [layer, count] of layerCounts.entries()) {
    if (!layer || layer === '0') continue;
    const cat = classifyArchitecturalLayer(layer);
    const share = totalModel > 0 ? count / totalModel : 0;
    if (cat === 'titleBlock' && share < 0.35) hiddenTitleBlockLayers.push(layer);
    else if (cat === 'mep' && share < 0.35) hiddenMepLayers.push(layer);
    else if (cat === 'rcp' && share < 0.35) hiddenRcpLayers.push(layer);
    else if (cat === 'glazing') glazingLayers.push(layer);
    else if (cat === 'wall') wallLayers.push(layer);
  }
  const hiddenSet = new Set([...hiddenTitleBlockLayers, ...hiddenMepLayers, ...hiddenRcpLayers].map((l) => l.toLowerCase()));
  const kept = rawEntities.filter((e) => !hiddenSet.has(e.layer.toLowerCase()));
  const active = kept.length > 0 ? kept : rawEntities;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x?: number, y?: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x! < minX) minX = x!;
    if (y! < minY) minY = y!;
    if (x! > maxX) maxX = x!;
    if (y! > maxY) maxY = y!;
  };
  for (const e of active) {
    if (e.pts.length) {
      for (const p of e.pts) grow(p.x, p.y);
    } else if (e.type === 'CIRCLE' || e.type === 'ARC') {
      const r = Math.abs(e.f40 || 0);
      grow((e.x10 ?? 0) - r, (e.y20 ?? 0) - r);
      grow((e.x10 ?? 0) + r, (e.y20 ?? 0) + r);
    } else {
      grow(e.x10, e.y20);
      grow(e.x11, e.y21);
      grow(e.x12, e.y22);
      grow(e.x13, e.y23);
    }
  }
  if (!Number.isFinite(minX)) {
    minX = 0; minY = 0; maxX = 10000; maxY = 10000;
  }

  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const maxSpan = Math.max(spanX, spanY);

  let detectedModelBorder = false;
  for (const e of active) {
    if (e.type === 'LWPOLYLINE' && (e.flags & 1) && e.pts.length >= 4 && e.pts.length <= 6) {
      const xs = e.pts.map((p) => p.x);
      const ys = e.pts.map((p) => p.y);
      const w = Math.max(...xs) - Math.min(...xs);
      const h = Math.max(...ys) - Math.min(...ys);
      if (w >= 0.88 * spanX && h >= 0.88 * spanY) {
        detectedModelBorder = true;
        break;
      }
    }
  }

  let units = 'mm';
  let unitToMm = 1.0;
  if (INSUNITS_MAP[insunits]) {
    units = INSUNITS_MAP[insunits]!.units;
    unitToMm = INSUNITS_MAP[insunits]!.unitToMm;
  } else if (lunits === 4 || lunits === 3) {
    units = 'in';
    unitToMm = 25.4;
  } else if (maxSpan <= 250) {
    units = 'm';
    unitToMm = 1000.0;
  } else if (maxSpan <= 1200) {
    units = 'cm';
    unitToMm = 10.0;
  }

  const rawBlocks: RawFallbackBlock[] = [];
  for (const ins of rawInserts) {
    if (hiddenSet.has(ins.layer.toLowerCase())) continue;
    const sem = classifyCadBlockName(ins.blockName, ins.layer);
    if (!sem) continue;
    const def = blockDefs.get(ins.blockName);
    const rad = (ins.rotDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    let wx = ins.ix;
    let wy = ins.iy;
    let widthM = sem.defW;
    let depthM = sem.defD;
    let hasExtents = false;
    if (def && def.hasPts && Number.isFinite(def.minX) && Number.isFinite(def.maxX)) {
      const localCx = (def.minX + def.maxX) * 0.5 - def.baseX;
      const localCy = (def.minY + def.maxY) * 0.5 - def.baseY;
      wx = ins.ix + localCx * ins.sx * cos - localCy * ins.sy * sin;
      wy = ins.iy + localCx * ins.sx * sin + localCy * ins.sy * cos;
      const rawW = (def.maxX - def.minX) * Math.abs(ins.sx) * (unitToMm / 1000);
      const rawD = (def.maxY - def.minY) * Math.abs(ins.sy) * (unitToMm / 1000);
      if (rawW >= 0.12 && rawW <= 12 && rawD >= 0.12 && rawD <= 12) {
        widthM = Math.round(rawW * 1000) / 1000;
        depthM = Math.round(rawD * 1000) / 1000;
        hasExtents = true;
      }
    }
    if (hasExtents && sem.category === 'column' && (widthM > 2.0 || depthM > 2.0)) continue;
    if (hasExtents && sem.category !== 'column' && (widthM > 8.0 || depthM > 8.0)) continue;
    rawBlocks.push({
      wx,
      wy,
      widthM,
      depthM,
      angleRad: Math.round(rad * 10000) / 10000,
      hasExtents,
      blockName: ins.blockName.slice(0, 64),
      layer: ins.layer,
      category: sem.category,
      kind: sem.kind,
      subtype: sem.subtype,
      label: sem.label,
    });
  }

  return {
    insunits,
    units,
    unitToMm,
    hiddenTitleBlockLayers,
    hiddenMepLayers,
    hiddenRcpLayers,
    glazingLayers,
    wallLayers,
    allLayerCount: layerCounts.size,
    detectedModelBorder,
    entities: active,
    rawBlocks,
    bounds: { minX, minY, maxX, maxY },
  };
}

/**
 * Pure-TS serverless fallback: renders an ASCII `.dxf` directly into an exact-scale
 * `1:N` ISO A1 landscape vector PDF (no native binary required on Vercel).
 */
export function renderDxfToVectorPdfFallback(dxfText: string): CadImportResult {
  const started = Date.now();
  const parsed = parseDxfEntitiesForFallback(dxfText);
  const { minX, minY, maxX, maxY } = parsed.bounds;
  const widthMm = Math.max(100, (maxX - minX) * parsed.unitToMm);
  const heightMm = Math.max(100, (maxY - minY) * parsed.unitToMm);

  const pageW = 841; // ISO A1 landscape mm
  const pageH = 594;
  const usableW = 760;
  const usableH = 530;
  const rawScale = Math.max(widthMm / usableW, heightMm / usableH, 10);
  const scaleDenom = NICE_SCALES.find((n) => n >= rawScale) ?? Math.ceil(rawScale / 100) * 100;
  const scaleMmPerPt = +(scaleDenom * MM_PER_PT_1_TO_1).toFixed(4);
  const mmPerCadUnit = parsed.unitToMm / scaleDenom;

  const drawW = (maxX - minX) * mmPerCadUnit;
  const drawH = (maxY - minY) * mmPerCadUnit;
  const offX = (pageW - drawW) * 0.5;
  const offY = (pageH - drawH) * 0.5;
  const tx = (x: number) => offX + (x - minX) * mmPerCadUnit;
  const ty = (y: number) => pageH - (offY + (y - minY) * mmPerCadUnit);

  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: [pageW, pageH] });
  pdf.setDrawColor(15, 23, 42);
  pdf.setFillColor(15, 23, 42);
  pdf.setLineWidth(0.22);

  for (const e of parsed.entities) {
    if (e.type === 'LINE' && Number.isFinite(e.x10) && Number.isFinite(e.y20) && Number.isFinite(e.x11) && Number.isFinite(e.y21)) {
      pdf.line(tx(e.x10!), ty(e.y20!), tx(e.x11!), ty(e.y21!));
    } else if (e.type === 'LWPOLYLINE' && e.pts.length >= 2) {
      const closed = Boolean(e.flags & 1);
      const count = closed ? e.pts.length : e.pts.length - 1;
      for (let i = 0; i < count; i++) {
        const p0 = e.pts[i]!;
        const p1 = e.pts[(i + 1) % e.pts.length]!;
        const bulge = p0.bulge ?? 0;
        if (Math.abs(bulge) > 1e-4) {
          const chord = Math.hypot(p1.x - p0.x, p1.y - p0.y);
          if (chord > 1e-4) {
            const theta = 4 * Math.atan(bulge);
            const radius = chord / (2 * Math.sin(Math.abs(theta) / 2));
            const mx = (p0.x + p1.x) * 0.5;
            const my = (p0.y + p1.y) * 0.5;
            const ux = (p1.x - p0.x) / chord;
            const uy = (p1.y - p0.y) / chord;
            const h = radius * Math.cos(theta / 2) * (bulge >= 0 ? 1 : -1);
            const cx = mx - uy * h;
            const cy = my + ux * h;
            const a0 = Math.atan2(p0.y - cy, p0.x - cx);
            const steps = 16;
            let prev = p0;
            for (let s = 1; s <= steps; s++) {
              const ang = a0 + (theta * s) / steps;
              const nxt = s === steps ? p1 : { x: cx + Math.cos(ang) * radius, y: cy + Math.sin(ang) * radius };
              pdf.line(tx(prev.x), ty(prev.y), tx(nxt.x), ty(nxt.y));
              prev = nxt;
            }
            continue;
          }
        }
        pdf.line(tx(p0.x), ty(p0.y), tx(p1.x), ty(p1.y));
      }
    } else if (e.type === 'CIRCLE' && Number.isFinite(e.x10) && Number.isFinite(e.y20) && Number.isFinite(e.f40) && e.f40! > 0) {
      pdf.circle(tx(e.x10!), ty(e.y20!), e.f40! * mmPerCadUnit, 'S');
    } else if (e.type === 'ARC' && Number.isFinite(e.x10) && Number.isFinite(e.y20) && Number.isFinite(e.f40) && e.f40! > 0) {
      const a0 = ((e.f50 ?? 0) * Math.PI) / 180;
      let a1 = ((e.f51 ?? 360) * Math.PI) / 180;
      if (a1 <= a0) a1 += Math.PI * 2;
      const steps = 18;
      for (let s = 0; s < steps; s++) {
        const t0 = a0 + ((a1 - a0) * s) / steps;
        const t1 = a0 + ((a1 - a0) * (s + 1)) / steps;
        pdf.line(
          tx(e.x10! + Math.cos(t0) * e.f40!),
          ty(e.y20! + Math.sin(t0) * e.f40!),
          tx(e.x10! + Math.cos(t1) * e.f40!),
          ty(e.y20! + Math.sin(t1) * e.f40!),
        );
      }
    } else if (e.type === 'SOLID' && Number.isFinite(e.x10) && Number.isFinite(e.y20) && Number.isFinite(e.x11) && Number.isFinite(e.y21) && Number.isFinite(e.x12) && Number.isFinite(e.y22)) {
      const p0 = { x: tx(e.x10!), y: ty(e.y20!) };
      const p1 = { x: tx(e.x11!), y: ty(e.y21!) };
      // DXF SOLID swaps vertices 3 & 4 for bow-tie ordering
      const has4 = Number.isFinite(e.x13) && Number.isFinite(e.y23);
      const p2 = has4 ? { x: tx(e.x13!), y: ty(e.y23!) } : { x: tx(e.x12!), y: ty(e.y22!) };
      const p3 = { x: tx(e.x12!), y: ty(e.y22!) };
      const segs: [number, number][] = has4
        ? [[p1.x - p0.x, p1.y - p0.y], [p2.x - p1.x, p2.y - p1.y], [p3.x - p2.x, p3.y - p2.y], [p0.x - p3.x, p0.y - p3.y]]
        : [[p1.x - p0.x, p1.y - p0.y], [p3.x - p1.x, p3.y - p1.y], [p0.x - p3.x, p0.y - p3.y]];
      pdf.lines(segs, p0.x, p0.y, [1, 1], 'F', true);
    } else if ((e.type === 'TEXT' || e.type === 'MTEXT') && e.text && Number.isFinite(e.x10) && Number.isFinite(e.y20)) {
      const clean = e.text.replace(/\\P/gi, ' ').replace(/\\[A-Za-z][^;]*;/g, '').replace(/[{}]/g, '').trim();
      if (clean && clean.length <= 64) {
        const pt = Math.max(4, Math.min(12, ((e.f40 ?? 120) * mmPerCadUnit) * 2.835));
        pdf.setFontSize(pt);
        pdf.text(clean, tx(e.x10!), ty(e.y20!));
      }
    }
  }

  const ab = pdf.output('arraybuffer');
  const sheet: CadSheetInfo = {
    page: 1,
    layout: 'Model',
    title: `Model Space (${(widthMm / 1000).toFixed(1)} × ${(heightMm / 1000).toFixed(1)} m, 1:${scaleDenom})`,
    scaleDenominator: scaleDenom,
    scaleMmPerPt,
    isPlanLikely: true,
    rankScore: 20,
  };

  const PT_PER_MM = 72 / 25.4;
  const glazSet = new Set(parsed.glazingLayers.map((l) => l.toLowerCase()));
  const cadGlazingSegments: CadGlazingSegment[] = [];
  if (glazSet.size > 0) {
    for (const e of parsed.entities) {
      if (!glazSet.has(e.layer.toLowerCase())) continue;
      if (e.type === 'LINE' && Number.isFinite(e.x10) && Number.isFinite(e.y20) && Number.isFinite(e.x11) && Number.isFinite(e.y21)) {
        const ax = +(tx(e.x10!) * PT_PER_MM).toFixed(2);
        const ay = +(ty(e.y20!) * PT_PER_MM).toFixed(2);
        const bx = +(tx(e.x11!) * PT_PER_MM).toFixed(2);
        const by = +(ty(e.y21!) * PT_PER_MM).toFixed(2);
        cadGlazingSegments.push({ ax, ay, bx, by, mx: +((ax + bx) * 0.5).toFixed(2), my: +((ay + by) * 0.5).toFixed(2), curved: false, layer: e.layer });
      }
      if (cadGlazingSegments.length >= 2000) break;
    }
  }
  const cadBlocks: CadSemanticBlock[] = parsed.rawBlocks.slice(0, 1500).map((b) => ({
    cx: +(tx(b.wx) * PT_PER_MM).toFixed(2),
    cy: +(ty(b.wy) * PT_PER_MM).toFixed(2),
    widthM: b.widthM,
    depthM: b.depthM,
    angleRad: b.angleRad,
    hasExtents: b.hasExtents,
    blockName: b.blockName,
    layer: b.layer,
    category: b.category,
    kind: b.kind,
    subtype: b.subtype,
    label: b.label,
  }));

  return {
    ok: true,
    engine: 'builtin-dxf-vector',
    sourceFormat: 'dxf',
    dwgHeader: null,
    units: parsed.units,
    insunits: parsed.insunits,
    unitToMm: parsed.unitToMm,
    hiddenTitleBlockLayers: parsed.hiddenTitleBlockLayers,
    hiddenMepLayers: parsed.hiddenMepLayers,
    hiddenRcpLayers: parsed.hiddenRcpLayers,
    glazingLayers: parsed.glazingLayers,
    wallLayers: parsed.wallLayers,
    cadGlazingSegments,
    cadBlocks,
    detectedModelBorder: parsed.detectedModelBorder,
    allLayerCount: parsed.allLayerCount,
    hasPaperSpaceLayouts: false,
    sheets: [sheet],
    suggestedPage: 1,
    selectedSheet: sheet,
    pdfBytes: new Uint8Array(ab),
    elapsedMs: Date.now() - started,
  };
}

function resolveLocalCadcraftCli(): string | null {
  if (process.env.VERCEL) return null;
  const fromEnv = process.env.CADCRAFT_CLI_PATH?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  if (process.env.CADCRAFT_CLI_AUTO !== '1') return null;
  const binName = process.platform === 'win32' ? 'cadcraft-cli.exe' : 'cadcraft-cli';
  for (const dir of [path.join(os.homedir(), '.cargo', 'bin'), '/usr/local/bin', '/usr/bin', path.join(process.cwd(), 'bin')]) {
    const candidate = path.join(dir, binName);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Converts an uploaded native AutoCAD `.dwg` or `.dxf` into a clean, title-block-filtered,
 * exact-scale vector PDF ready for our MuPDF geometric extraction pipeline.
 */
export async function convertCadFileToPdf(
  bytes: Uint8Array,
  fileName: string,
  options: CadImportOptions,
): Promise<CadImportResult> {
  const format = detectCadFileFormat(bytes, fileName);
  if (format !== 'dwg' && format !== 'dxf') {
    throw new Error('File is neither a valid AutoCAD .dwg nor .dxf drawing.');
  }

  // 1. Primary path: isolated CADCraft worker (`CADCRAFT_WORKER_URL/import`) — Vercel-safe!
  const workerUrl = process.env.CADCRAFT_WORKER_URL?.trim();
  if (workerUrl) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = process.env.CADCRAFT_WORKER_TOKEN?.trim();
    if (token) headers.Authorization = `Bearer ${token}`;

    const upstream = await fetch(`${workerUrl.replace(/\/+$/, '')}/import`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        fileBase64: Buffer.from(bytes).toString('base64'),
        fileName,
        mode: options.mode,
        ...(typeof options.chosenPage === 'number' && options.chosenPage >= 1 ? { pageIndex: options.chosenPage } : {}),
        ...(options.layout ? { layout: options.layout } : {}),
        stripTitleBlocks: options.stripTitleBlocks !== false,
      }),
      signal: AbortSignal.timeout(60_000),
    });

    if (upstream.ok) {
      const data = (await upstream.json()) as {
        ok?: boolean;
        error?: string;
        sourceFormat?: 'dwg' | 'dxf';
        dwgHeader?: string | null;
        units?: string;
        insunits?: number;
        unitToMm?: number;
        hiddenTitleBlockLayers?: string[];
        hiddenMepLayers?: string[];
        hiddenRcpLayers?: string[];
        glazingLayers?: string[];
        wallLayers?: string[];
        cadGlazingSegments?: CadGlazingSegment[];
        cadBlocks?: CadSemanticBlock[];
        detectedModelBorder?: boolean;
        allLayerCount?: number;
        hasPaperSpaceLayouts?: boolean;
        sheets?: CadSheetInfo[];
        suggestedPage?: number;
        selectedSheet?: CadSheetInfo | null;
        pdfBase64?: string;
        elapsedMs?: number;
      };
      if (data.ok && data.pdfBase64) {
        return {
          ok: true,
          engine: 'cadcraft-worker',
          sourceFormat: data.sourceFormat ?? format,
          dwgHeader: data.dwgHeader ?? null,
          units: data.units ?? 'mm',
          insunits: data.insunits ?? 4,
          unitToMm: data.unitToMm ?? 1,
          hiddenTitleBlockLayers: data.hiddenTitleBlockLayers ?? [],
          hiddenMepLayers: data.hiddenMepLayers ?? [],
          hiddenRcpLayers: data.hiddenRcpLayers ?? [],
          glazingLayers: data.glazingLayers ?? [],
          wallLayers: data.wallLayers ?? [],
          cadGlazingSegments: Array.isArray(data.cadGlazingSegments) ? data.cadGlazingSegments : [],
          cadBlocks: Array.isArray(data.cadBlocks) ? data.cadBlocks : [],
          detectedModelBorder: Boolean(data.detectedModelBorder),
          allLayerCount: data.allLayerCount ?? 0,
          hasPaperSpaceLayouts: Boolean(data.hasPaperSpaceLayouts),
          sheets: Array.isArray(data.sheets) ? data.sheets : [],
          suggestedPage: data.suggestedPage ?? 1,
          selectedSheet: data.selectedSheet ?? null,
          pdfBytes: new Uint8Array(Buffer.from(data.pdfBase64, 'base64')),
          elapsedMs: data.elapsedMs ?? 0,
        };
      }
      console.warn('[CadImport] CADCraft worker import rejected:', data.error || 'empty PDF');
    } else {
      const errText = await upstream.text().catch(() => '');
      console.warn(`[CadImport] CADCraft worker HTTP ${upstream.status}: ${errText.slice(0, 240)}`);
    }
  }

  // 2. Optional self-hosted local cadcraft-cli fallback (strictly disabled on Vercel)
  const localCli = resolveLocalCadcraftCli();
  if (localCli) {
    const started = Date.now();
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'db-cad-import-'));
    try {
      const inPath = path.join(tmpDir, `input.${format}`);
      const dxfPath = path.join(tmpDir, 'normalized.dxf');
      const outPdf = path.join(tmpDir, 'out.pdf');
      await writeFile(inPath, bytes);
      await execFileAsync(localCli, ['run', inPath, '--cmd', `saveas ${JSON.stringify({ path: dxfPath, version: 2018 })}`], {
        cwd: tmpDir,
        timeout: 45_000,
        maxBuffer: 16 * 1024 * 1024,
      });
      const normDxf = existsSync(dxfPath) ? await readFile(dxfPath, 'utf8') : '';
      const parsed = parseDxfEntitiesForFallback(normDxf);
      const { minX, minY, maxX, maxY } = parsed.bounds;
      const wMm = Math.max(100, (maxX - minX) * parsed.unitToMm);
      const hMm = Math.max(100, (maxY - minY) * parsed.unitToMm);
      const rawScale = Math.max(wMm / 760, hMm / 530, 10);
      const scaleDenom = NICE_SCALES.find((n) => n >= rawScale) ?? Math.ceil(rawScale / 100) * 100;
      const scaleMmPerPt = +(scaleDenom * MM_PER_PT_1_TO_1).toFixed(4);
      const hideLayers =
        options.stripTitleBlocks !== false
          ? [...parsed.hiddenTitleBlockLayers, ...parsed.hiddenMepLayers, ...parsed.hiddenRcpLayers]
          : [];
      const cmds = [
        ...hideLayers.map((name) => ['--cmd', `layer.set ${JSON.stringify({ name, on: false, plot: false })}`]),
        [
          '--cmd',
          `plot ${JSON.stringify({
            path: outPdf,
            layout: 'Model',
            device: 'CADCraft PDF',
            paper: 'ISO A1 (594.00 x 841.00 MM)',
            landscape: true,
            plotArea: 'window',
            window: [[minX, minY], [maxX, maxY]],
            fit: false,
            scale: parsed.unitToMm / scaleDenom,
            center: true,
            lineweights: true,
          })}`,
        ],
      ].flat();
      await execFileAsync(localCli, ['run', inPath, ...cmds], { cwd: tmpDir, timeout: 45_000, maxBuffer: 16 * 1024 * 1024 });
      if (existsSync(outPdf)) {
        const pdfBytes = new Uint8Array(await readFile(outPdf));
        const sheet: CadSheetInfo = {
          page: 1,
          layout: 'Model',
          title: `Model Space (${(wMm / 1000).toFixed(1)} × ${(hMm / 1000).toFixed(1)} m, 1:${scaleDenom})`,
          scaleDenominator: scaleDenom,
          scaleMmPerPt,
          isPlanLikely: true,
        };
        const PT_PER_MM = 72 / 25.4;
        const winCx = (minX + maxX) * 0.5;
        const winCy = (minY + maxY) * 0.5;
        const mmPerModel = parsed.unitToMm / scaleDenom;
        const toPdfPt = (x: number, y: number) => {
          const pxMm = 841 * 0.5 + (x - winCx) * mmPerModel;
          const pyMm = 594 * 0.5 + (y - winCy) * mmPerModel;
          return { x: +(pxMm * PT_PER_MM).toFixed(2), y: +((594 - pyMm) * PT_PER_MM).toFixed(2) };
        };
        const localCadBlocks: CadSemanticBlock[] = parsed.rawBlocks.slice(0, 1500).map((b) => {
          const pt = toPdfPt(b.wx, b.wy);
          return {
            cx: pt.x,
            cy: pt.y,
            widthM: b.widthM,
            depthM: b.depthM,
            angleRad: b.angleRad,
            hasExtents: b.hasExtents,
            blockName: b.blockName,
            layer: b.layer,
            category: b.category,
            kind: b.kind,
            subtype: b.subtype,
            label: b.label,
          };
        });
        return {
          ok: true,
          engine: 'cadcraft-cli',
          sourceFormat: format,
          dwgHeader: format === 'dwg' ? Buffer.from(bytes.subarray(0, 6)).toString('latin1') : null,
          units: parsed.units,
          insunits: parsed.insunits,
          unitToMm: parsed.unitToMm,
          hiddenTitleBlockLayers: parsed.hiddenTitleBlockLayers,
          hiddenMepLayers: parsed.hiddenMepLayers,
          hiddenRcpLayers: parsed.hiddenRcpLayers,
          glazingLayers: parsed.glazingLayers,
          wallLayers: parsed.wallLayers,
          cadGlazingSegments: [],
          cadBlocks: localCadBlocks,
          detectedModelBorder: parsed.detectedModelBorder,
          allLayerCount: parsed.allLayerCount,
          hasPaperSpaceLayouts: false,
          sheets: [sheet],
          suggestedPage: 1,
          selectedSheet: sheet,
          pdfBytes,
          elapsedMs: Date.now() - started,
        };
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // 3. Pure-TS serverless fallback for ASCII `.dxf` (zero binaries!)
  if (format === 'dxf') {
    return renderDxfToVectorPdfFallback(Buffer.from(bytes).toString('utf8'));
  }

  throw new Error(
    'Binary .dwg import requires CADCRAFT_WORKER_URL to be configured. Upload a .dxf or vector .pdf, or connect the CADCraft worker.',
  );
}
