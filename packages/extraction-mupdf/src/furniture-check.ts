/**
 * The AI check of the furniture a drawing's linework gives: the geometry proposes, a vision
 * model names.
 *
 * The readers find where each piece stands, how big it is and which way it faces. What they
 * get wrong is what a piece is (bedside tables read as dining tables, wash basins as WCs),
 * and on drawings without furniture layers they drop symbols the trained model doubts. Here
 * each type of piece (identical pieces get one answer) and each doubted symbol is shown to a
 * vision model as a crop of the drawing with the piece outlined in red, with its measured
 * size and the reader's guess. The model only names: position, size and turn stay the
 * geometry's, and a name changes only on a confident answer.
 *
 * Pure functions: what to ask, the crop boxes, the prompt, reading the answer and applying
 * it. Rendering the crops and calling the model are the caller's (the extraction route).
 *
 * Coordinates are MuPDF page points (y down), as in furniture-blocks.ts.
 */
import type { Bounds, Vec2 } from './vector-device';
import {
  KIND_HEIGHT,
  groupFurnitureTypes,
  type BroadPieceRow,
  type FurnitureFamily,
  type FurnitureKind,
  type FurniturePiece,
  type FurnitureType,
} from './furniture-blocks';
import type { FurnitureSubtype } from './furniture-symbols';

/** The kind each named subtype belongs to (as the readers pair them). */
export const SUBTYPE_KIND: Record<FurnitureSubtype, FurnitureKind> = {
  chair: 'seat',
  armchair: 'seat',
  stool: 'seat',
  'task-chair': 'seat',
  'dining-chair': 'seat',
  bench: 'seat',
  sofa: 'sofa',
  'l-sofa': 'sofa',
  'curved-sofa': 'sofa',
  banquette: 'sofa',
  booth: 'sofa',
  'dining-table': 'table',
  'meeting-table': 'table',
  'coffee-table': 'table',
  'side-table': 'side-table',
  'bedside-table': 'side-table',
  desk: 'desk',
  workstation: 'desk',
  'reception-counter': 'desk',
  'retail-kiosk': 'desk',
  'single-bed': 'bed',
  'double-bed': 'bed',
  cabinet: 'storage',
  wardrobe: 'storage',
  credenza: 'storage',
  shelving: 'storage',
  pedestal: 'storage',
  'kitchen-counter': 'joinery',
  island: 'joinery',
  'bar-counter': 'joinery',
  joinery: 'joinery',
  'feature-column': 'joinery',
  wc: 'sanitary',
  basin: 'sanitary',
  shower: 'sanitary',
  bathtub: 'sanitary',
  urinal: 'sanitary',
  plant: 'plant',
  screen: 'screen',
  'slat-screen': 'screen',
  'wall-art': 'screen',
  appliance: 'equipment',
  equipment: 'equipment',
  'ss-worktop': 'equipment',
  'prep-table': 'equipment',
  'cooking-range': 'equipment',
  'sink-unit': 'equipment',
  refrigeration: 'equipment',
  'extract-hood': 'equipment',
};

/** Changes when the questions or the rules for applying answers change (kept reads are told apart by it). */
export const FURNITURE_CHECK_VERSION = 4;

export type CheckLabel = FurnitureSubtype | 'not-furniture' | 'unsure';

export const CHECK_LABELS: readonly CheckLabel[] = [...(Object.keys(SUBTYPE_KIND) as FurnitureSubtype[]), 'not-furniture', 'unsure'];

const LABEL_SET = new Set<string>(CHECK_LABELS);

/**
 * Kinds a doubted symbol may be added as. Built-in parts, screens, plants and columns are
 * left out: on the test drawings what the model took for them among doubted symbols was as
 * often a column, a wall end or a duct.
 */
export const ADDABLE_KINDS: ReadonlySet<FurnitureKind> = new Set<FurnitureKind>(['seat', 'sofa', 'table', 'side-table', 'desk', 'bed', 'storage', 'sanitary', 'equipment']);

/** The family a furniture layer of that kind would have given. */
export function familyOfKind(kind: FurnitureKind): FurnitureFamily {
  return kind === 'sanitary' ? 'sanitary' : kind === 'plant' ? 'plant' : kind === 'equipment' ? 'equipment' : kind === 'joinery' ? 'joinery' : 'furniture';
}

export interface CheckView {
  outline: Vec2[];
  center: Vec2;
}

/** One question to the model: a type of piece, or a group of doubted symbols. */
export interface CheckCandidate {
  id: string;
  /** A piece the readers kept (all of its type share the answer), or symbols they dropped. */
  source: 'kept' | 'dropped';
  /** Kept: the pieces of the type. */
  pieceIds: string[];
  /** Dropped: the doubted symbols (same size and shape). */
  rows: BroadPieceRow[];
  /** One or two copies to show (page points). */
  views: CheckView[];
  widthM: number;
  depthM: number;
  shape: string;
  /** The readers' name (kept), or null (dropped). */
  kind: FurnitureKind | null;
  subtype?: FurnitureSubtype;
  room?: string;
  label?: string;
  /** Read from a furniture layer. */
  layered: boolean;
  /** The readers' confidence (kept) or the trained model's furniture probability (dropped). */
  confidence: number;
  count: number;
}

export interface FurnitureCheckConfig {
  /** Questions in one request. */
  maxCandidates: number;
  /** Of which groups of doubted symbols, at most. */
  maxDropped: number;
  /** The trained model's least furniture probability for a doubted symbol to be asked about. */
  minDroppedP: number;
  /** Least answer confidence to rename a type to another kind (a chair that is a basin). */
  rename: number;
  /**
   * ... to another name of the same kind (a wardrobe called a cabinet, a sofa a booth): the
   * readers' name there often comes from the room around the piece, which a crop shows less of.
   */
  renameSameKind: number;
  /** ... to name a piece the readers could not name (an unknown custom item). */
  nameUnknown: number;
  /** ... to remove a type read from the linework. */
  remove: number;
  /** ... to remove a type read from a furniture layer. */
  removeLayered: number;
  /** ... to add doubted symbols (only of the kinds in ADDABLE_KINDS). */
  add: number;
  /** Reader confidence at which a type is never removed. */
  keepSure: number;
  /** Doubted symbols asked about: longest side within these, metres. */
  minPieceM: number;
  maxPieceM: number;
}

export const FURNITURE_CHECK_DEFAULTS: FurnitureCheckConfig = {
  maxCandidates: 40,
  maxDropped: 12,
  minDroppedP: 0.2,
  rename: 0.75,
  renameSameKind: 0.9,
  nameUnknown: 0.6,
  remove: 0.85,
  removeLayered: 0.95,
  add: 0.85,
  keepSure: 0.97,
  minPieceM: 0.3,
  maxPieceM: 4.5,
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};
const d2 = (a: Vec2, b: Vec2) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const mostCommon = (xs: (string | undefined)[]) => {
  const n = new Map<string, number>();
  for (const x of xs) if (x) n.set(x, (n.get(x) ?? 0) + 1);
  let best: string | undefined;
  let bn = 0;
  for (const [k, v] of n) if (v > bn) { best = k; bn = v; }
  return best;
};

/** A typical copy (nearest the median size) and, from three copies, the one farthest from it. */
function pickViews<T extends { center: Vec2; outline: Vec2[]; widthM: number; depthM: number }>(members: T[]): T[] {
  const mw = median(members.map((m) => m.widthM));
  const md = median(members.map((m) => m.depthM));
  const off = (m: T) => Math.abs(m.widthM - mw) + Math.abs(m.depthM - md);
  const first = members.reduce((a, b) => (off(b) < off(a) ? b : a));
  if (members.length < 3) return [first];
  const far = members.reduce((a, b) => (d2(b.center, first.center) > d2(a.center, first.center) ? b : a));
  return far === first ? [first] : [first, far];
}

/**
 * What to ask: one question per type of kept piece, and one per group of doubted symbols
 * (on drawings read without furniture layers), the readers' least sure first.
 */
export function pickCheckCandidates(
  pieces: FurniturePiece[],
  dropped: BroadPieceRow[] = [],
  cfg: FurnitureCheckConfig = FURNITURE_CHECK_DEFAULTS,
): CheckCandidate[] {
  const byType = new Map<string, FurniturePiece[]>();
  for (const p of pieces) {
    const k = p.typeId || p.id;
    const list = byType.get(k);
    if (list) list.push(p);
    else byType.set(k, [p]);
  }
  const kept: Omit<CheckCandidate, 'id'>[] = [...byType.values()].map((members) => {
    const views = pickViews(members);
    const first = views[0];
    return {
      source: 'kept',
      pieceIds: members.map((m) => m.id),
      rows: [],
      views: views.map((v) => ({ outline: v.outline, center: v.center })),
      widthM: first.widthM,
      depthM: first.depthM,
      shape: first.shape,
      kind: first.kind,
      ...(first.subtype ? { subtype: first.subtype } : {}),
      ...(mostCommon(members.map((m) => m.room)) ? { room: mostCommon(members.map((m) => m.room)) } : {}),
      ...((first.label ?? members.find((m) => m.label)?.label) ? { label: first.label ?? members.find((m) => m.label)?.label } : {}),
      layered: first.sourceMode === 'layer',
      confidence: members.reduce((s, m) => s + (m.confidence ?? 0.5), 0) / members.length,
      count: members.length,
    };
  });

  const doubted = dropped.filter((r) => {
    const long = Math.max(r.widthM, r.depthM);
    return !r.decision && !r.verdict.rejected && !r.thin && r.verdict.p >= cfg.minDroppedP
      && long >= cfg.minPieceM && long <= cfg.maxPieceM && Math.min(r.widthM, r.depthM) >= 0.15;
  });
  const groups = new Map<string, BroadPieceRow[]>();
  for (const r of doubted) {
    const k = `${r.shape}:${Math.round(r.widthM / 0.05)}:${Math.round(r.depthM / 0.05)}`;
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  }
  const droppedCands: Omit<CheckCandidate, 'id'>[] = [...groups.values()].map((rows) => {
    const views = pickViews(rows);
    const best = rows.reduce((a, b) => (b.verdict.p > a.verdict.p ? b : a));
    return {
      source: 'dropped',
      pieceIds: [],
      rows,
      views: views.map((v) => ({ outline: v.outline, center: v.center })),
      widthM: views[0].widthM,
      depthM: views[0].depthM,
      shape: views[0].shape,
      kind: null,
      ...(rows.find((r) => r.label)?.label ? { label: rows.find((r) => r.label)!.label } : {}),
      layered: false,
      confidence: best.verdict.p,
      count: rows.length,
    };
  });

  // The readers' least sure types with the most copies first; unnamed custom items early.
  const need = (c: Omit<CheckCandidate, 'id'>) => (1 - c.confidence) * Math.log2(1 + c.count) + (c.kind === 'unknown' ? 1 : 0) + (c.layered ? 0 : 0.2);
  kept.sort((a, b) => need(b) - need(a));
  droppedCands.sort((a, b) => b.confidence * Math.log2(1 + b.count) - a.confidence * Math.log2(1 + a.count));
  const takeDropped = droppedCands.slice(0, Math.min(cfg.maxDropped, cfg.maxCandidates));
  const takeKept = kept.slice(0, cfg.maxCandidates - takeDropped.length);
  return [...takeKept, ...takeDropped].map((c, i) => ({ ...c, id: `c${i + 1}` }));
}

export interface CropOptions {
  /** Context around the piece: at least this many metres... */
  marginM: number;
  /** ...or this share of its longest side. */
  marginFrac: number;
  /** The crop's side, metres. */
  minSideM: number;
  maxSideM: number;
}

export const CROP_DEFAULTS: CropOptions = { marginM: 0.8, marginFrac: 0.6, minSideM: 2.4, maxSideM: 9 };

/** A square box round one copy, with the room around it for context (page points). */
export function checkCropRect(view: CheckView, mPerPt: number, opts: CropOptions = CROP_DEFAULTS): Bounds {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of view.outline) {
    if (q.x < x0) x0 = q.x;
    if (q.x > x1) x1 = q.x;
    if (q.y < y0) y0 = q.y;
    if (q.y > y1) y1 = q.y;
  }
  if (!Number.isFinite(x0)) { x0 = x1 = view.center.x; y0 = y1 = view.center.y; }
  const sizeM = Math.max(x1 - x0, y1 - y0) * mPerPt;
  const marginM = Math.max(opts.marginM, opts.marginFrac * sizeM);
  const sideM = Math.min(Math.max(sizeM + 2 * marginM, opts.minSideM), Math.max(opts.maxSideM, sizeM + 0.4));
  const half = sideM / mPerPt / 2;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  return [cx - half, cy - half, cx + half, cy + half];
}

const LABEL_GUIDE = [
  '- beds: single-bed (one sleeper, about 0.9 to 1.2 m wide), double-bed (two pillows, 1.35 m wide or more)',
  '- bedroom and storage: bedside-table (small box at the head of a bed), wardrobe (deep cupboard, often a hanging rail or doors), cabinet, credenza (low sideboard), shelving, pedestal (drawer unit under a desk)',
  '- seats: chair, armchair, task-chair (office swivel chair), dining-chair, stool, bench, sofa, l-sofa, curved-sofa, banquette (built-in bench seat), booth',
  '- tables: dining-table, meeting-table, coffee-table, side-table',
  '- work: desk, workstation (desk in a run of office desks), reception-counter, retail-kiosk',
  '- kitchens: kitchen-counter (run of base units, often with a sink and hob), island, bar-counter, appliance (fridge, washing machine, cooker), sink-unit, cooking-range, refrigeration, prep-table, ss-worktop (stainless steel worktop), extract-hood, equipment (other commercial kitchen equipment)',
  '- sanitary: wc (toilet: an oval or rounded bowl with a cistern or tank at its back), basin (wash basin: a bowl with a tap, alone or set in a counter; also a cleaner\'s or mop sink), shower (tray: a square or rectangle with a drain point or a cross), bathtub, urinal',
  '- other: plant, screen (free-standing screen or room divider), slat-screen, joinery (other built-in unit), feature-column, wall-art',
].join('\n');

const shapeWord = (s: string) => (s === 'round' ? 'round' : s === 'l-shape' ? 'L-shaped' : s === 'curved' ? 'curved' : s === 'rect' ? 'rectangular' : 'irregular');

/**
 * The question: what each red outline is, from the labels the readers know. Asked twice,
 * once with the readers' name for each piece (`guess`) and once without: the name helps the
 * model keep a right one and anchors it on a wrong one, so a change is made only where the
 * two answers agree (combineCheckVerdicts).
 */
export function furnitureCheckPrompt(cands: CheckCandidate[], opts: { guess?: boolean } = {}): string {
  const lines = cands.map((c) => {
    const views = c.views.length > 1 ? ' (two copies, side by side)' : '';
    const copies = c.count > 1 ? `, ${c.count} copies on the sheet` : '';
    const room = c.room ? `, in a ${c.room} area` : '';
    const text = c.label ? `, text "${c.label.replace(/["\\\n]/g, ' ').slice(0, 40)}" beside it` : '';
    const guess = !opts.guess
      ? ''
      : c.source === 'dropped'
        ? '; the reader doubts it is furniture'
        : c.kind === 'unknown' ? '; the reader could not name it' : `; the reader's guess, often wrong: ${c.subtype ?? c.kind}`;
    return `${c.id}${views}: ${c.widthM.toFixed(2)} x ${c.depthM.toFixed(2)} m, ${shapeWord(c.shape)}${copies}${room}${text}${guess}.`;
  });
  return [
    'You check furniture symbols read from an architectural floor plan (CAD linework seen from above).',
    'Each image shows one candidate outlined in RED, with the drawing around it for context. When an image has two panels, they show two copies of the same symbol: give one answer for both.',
    'For each candidate, pick the label that fits the RED outline best:',
    LABEL_GUIDE,
    'Use "not-furniture" for anything else: walls, partitions, door leaves and swings, stairs, ramps, columns, shafts, ducts and risers, lift cars, dimension lines, text or tag boxes, hatching, rugs and floor patterns, room outlines, north arrows, title-block items. Use "unsure" when the drawing does not tell.',
    'Each size was measured on the drawing and is reliable. Judge from the symbol itself (pillows, a cistern behind a bowl, cushions, chairs round a table, a hanging rail, a sink and hob in a counter), its size, the room and any text beside it.',
    'Candidates:',
    ...lines,
    'Answer with JSON only, one item per candidate, confidence from 0 to 1: {"items":[{"id":"c1","label":"single-bed","confidence":0.9}]}',
  ].join('\n');
}

const SYNONYMS: Record<string, CheckLabel> = {
  toilet: 'wc',
  'water-closet': 'wc',
  'toilet-pan': 'wc',
  sink: 'basin',
  'wash-basin': 'basin',
  washbasin: 'basin',
  lavatory: 'basin',
  'hand-basin': 'basin',
  vanity: 'basin',
  tub: 'bathtub',
  bath: 'bathtub',
  nightstand: 'bedside-table',
  'night-stand': 'bedside-table',
  'bed-side-table': 'bedside-table',
  closet: 'wardrobe',
  cupboard: 'cabinet',
  'office-chair': 'task-chair',
  couch: 'sofa',
  fridge: 'appliance',
  refrigerator: 'appliance',
  'washing-machine': 'appliance',
  none: 'not-furniture',
  'not-a-furniture': 'not-furniture',
  'non-furniture': 'not-furniture',
  unknown: 'unsure',
  uncertain: 'unsure',
};

/** A label as the readers write it, or 'unsure'. */
export function normalizeCheckLabel(raw: unknown): CheckLabel {
  const s = String(raw ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (LABEL_SET.has(s)) return s as CheckLabel;
  if (SYNONYMS[s]) return SYNONYMS[s];
  return 'unsure';
}

export interface CheckVerdict {
  id: string;
  label: CheckLabel;
  confidence: number;
}

/** The model's answer, read leniently: the JSON in the text, known ids once each. */
export function parseFurnitureCheck(text: string, ids: readonly string[]): CheckVerdict[] {
  const t = String(text ?? '').replace(/```(?:json)?/gi, '').trim();
  const tries = [t, t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1), t.slice(t.indexOf('['), t.lastIndexOf(']') + 1)];
  let data: unknown = null;
  for (const s of tries) {
    if (!s) continue;
    try {
      data = JSON.parse(s);
      break;
    } catch {
      /* the next form */
    }
  }
  const items: unknown[] = Array.isArray(data) ? data : Array.isArray((data as { items?: unknown[] } | null)?.items) ? (data as { items: unknown[] }).items : [];
  const known = new Set(ids);
  const seen = new Set<string>();
  const out: CheckVerdict[] = [];
  for (const it of items) {
    const o = (it ?? {}) as { id?: unknown; label?: unknown; confidence?: unknown };
    const id = String(o.id ?? '').trim();
    if (!known.has(id) || seen.has(id)) continue;
    let c = Number(o.confidence);
    if (!Number.isFinite(c)) c = 0.5;
    if (c > 1 && c <= 100) c /= 100;
    c = Math.max(0, Math.min(1, c));
    out.push({ id, label: normalizeCheckLabel(o.label), confidence: Math.round(c * 100) / 100 });
    seen.add(id);
  }
  return out;
}

/**
 * One answer per question from the two askings: a change stands only where both back it.
 * The same name stands. Two names of one kind keep the readers' name if it is one of them;
 * otherwise they give the answer made with the readers' guess when they move the piece to
 * another kind (both see a cooker where the readers saw a sofa), and no change when the
 * readers' kind is theirs too, or for sanitary ware (a shower against a bathtub is worth
 * no guess). The confidence is the lower of the two. A question either asking left out, or
 * where one says "unsure", gets no change.
 */
export function combineCheckVerdicts(cands: CheckCandidate[], withGuess: CheckVerdict[], blind: CheckVerdict[]): CheckVerdict[] {
  const a = new Map(withGuess.map((v) => [v.id, v]));
  const b = new Map(blind.map((v) => [v.id, v]));
  const out: CheckVerdict[] = [];
  for (const c of cands) {
    const x = a.get(c.id);
    const y = b.get(c.id);
    if (!x || !y) continue;
    const confidence = Math.min(x.confidence, y.confidence);
    if (x.label === 'unsure' || y.label === 'unsure') {
      out.push({ id: c.id, label: 'unsure', confidence: 0 });
    } else if (x.label === y.label) {
      out.push({ id: c.id, label: x.label, confidence });
    } else {
      const kx = x.label === 'not-furniture' ? null : SUBTYPE_KIND[x.label];
      const ky = y.label === 'not-furniture' ? null : SUBTYPE_KIND[y.label];
      if (kx && kx === ky) {
        if (c.subtype && (x.label === c.subtype || y.label === c.subtype)) out.push({ id: c.id, label: c.subtype, confidence });
        else if (kx === 'sanitary' || kx === c.kind) out.push({ id: c.id, label: 'unsure', confidence: 0 });
        else out.push({ id: c.id, label: x.label, confidence });
      } else {
        out.push({ id: c.id, label: 'unsure', confidence: 0 });
      }
    }
  }
  return out;
}

export interface CheckChange {
  id: string;
  action: 'renamed' | 'named' | 'removed' | 'added';
  from?: string;
  to?: string;
  count: number;
  confidence: number;
}

export interface CheckOutcome {
  pieces: FurniturePiece[];
  types: FurnitureType[];
  changes: CheckChange[];
}

function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function polygonArea(poly: Vec2[]): number {
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) s += poly[j].x * poly[i].y - poly[i].x * poly[j].y;
  return Math.abs(s) / 2;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * The answers applied: types renamed (or named, when the readers could not), types that
 * are not furniture removed, doubted symbols added. Each changed piece carries `aiCheck`.
 * The pieces' places, sizes and turns are kept; types are grouped again.
 */
export function applyFurnitureCheck(
  pieces: FurniturePiece[],
  cands: CheckCandidate[],
  verdicts: CheckVerdict[],
  mPerPt: number,
  cfg: FurnitureCheckConfig = FURNITURE_CHECK_DEFAULTS,
): CheckOutcome {
  const answer = new Map(verdicts.map((v) => [v.id, v]));
  const removed = new Set<string>();
  const renamed = new Map<string, { label: FurnitureSubtype; confidence: number; was: string }>();
  const added: FurniturePiece[] = [];
  const changes: CheckChange[] = [];
  const keptPieces = pieces;

  for (const c of cands) {
    const v = answer.get(c.id);
    if (!v || v.label === 'unsure') continue;
    if (c.source === 'kept') {
      const was = c.subtype ?? c.kind ?? '';
      if (v.label === 'not-furniture') {
        if (v.confidence >= (c.layered ? cfg.removeLayered : cfg.remove) && c.confidence < cfg.keepSure) {
          for (const id of c.pieceIds) removed.add(id);
          changes.push({ id: c.id, action: 'removed', from: was, count: c.count, confidence: v.confidence });
        }
        continue;
      }
      if (v.label === c.subtype) continue;
      const kind = SUBTYPE_KIND[v.label];
      const refining = !c.subtype && kind === c.kind;
      const need = c.kind === 'unknown' ? cfg.nameUnknown : c.subtype && kind === c.kind ? cfg.renameSameKind : cfg.rename;
      if (v.confidence < need) continue;
      for (const id of c.pieceIds) renamed.set(id, { label: v.label, confidence: v.confidence, was });
      changes.push({ id: c.id, action: c.kind === 'unknown' || refining ? 'named' : 'renamed', from: was, to: v.label, count: c.count, confidence: v.confidence });
      continue;
    }
    // Doubted symbols the model names with confidence become pieces, unless a kept piece holds them.
    if (v.label === 'not-furniture' || v.confidence < cfg.add) continue;
    const kind = SUBTYPE_KIND[v.label];
    if (!ADDABLE_KINDS.has(kind)) continue;
    let n = 0;
    for (const row of c.rows) {
      const inside = keptPieces.some((p) => !removed.has(p.id) && (pointInPolygon(row.center, p.outline) || pointInPolygon(p.center, row.outline)))
        || added.some((p) => pointInPolygon(row.center, p.outline));
      if (inside) continue;
      added.push({
        id: '',
        typeId: '',
        layer: row.pen,
        family: familyOfKind(kind),
        kind,
        subtype: v.label,
        sourceMode: 'broad',
        confidence: v.confidence,
        furnitureP: Math.round(row.verdict.p * 100) / 100,
        customModel: false,
        shape: row.shape,
        outline: row.outline,
        center: row.center,
        widthM: r3(row.widthM),
        depthM: r3(row.depthM),
        angle: row.angle,
        areaM2: r3(polygonArea(row.outline) * mPerPt * mPerPt),
        heightM: KIND_HEIGHT[kind],
        ...(row.label ? { label: row.label } : {}),
        vectorIds: row.vectorIds,
        metrics: { busy: 0, fill: 0, solidity: 0, circularity: 0, corners: 0, bandM: 0 },
        aiCheck: { label: v.label, confidence: v.confidence, added: true },
      });
      n++;
    }
    if (n) changes.push({ id: c.id, action: 'added', to: v.label, count: n, confidence: v.confidence });
  }

  const out: FurniturePiece[] = [];
  for (const p of keptPieces) {
    if (removed.has(p.id)) continue;
    const r = renamed.get(p.id);
    if (!r) {
      out.push(p);
      continue;
    }
    const kind = SUBTYPE_KIND[r.label];
    out.push({
      ...p,
      kind,
      subtype: r.label,
      family: familyOfKind(kind),
      heightM: kind === p.kind ? p.heightM : KIND_HEIGHT[kind],
      customModel: false,
      confidence: r.confidence,
      aiCheck: { label: r.label, confidence: r.confidence, ...(r.was ? { was: r.was } : {}) },
    });
  }
  added.forEach((p, i) => {
    p.id = `fa_${i + 1}`;
    out.push(p);
  });
  const types = groupFurnitureTypes(out);
  return { pieces: out, types, changes };
}
