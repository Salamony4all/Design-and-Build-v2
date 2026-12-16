// features/boqflow/boqflow-match.ts
// Design & Build's BOQ matched to real brand products and prices by BOQ Flow, with the matchers
// BOQ Flow runs on its own tables:
// - the three budgets (its multi-budget batch): each furniture line is searched among the brands
//   of each tier in the brand database (or only the brand chosen for that tier) and BOQ Flow's AI
//   picks one product per line and tier; fit-out lines come from its fit-out catalogue at the
//   tier's rate, bespoke joinery from its fabrication catalogue with a rate worked out from the size;
// - Value Engineered (its Value Engineer, as its 1-Click Auto Detect): a line that names a brand
//   keeps it and its model; the others take BOQ Flow's partner brand for their category; or one
//   brand for all furniture, or a brand per category, as BOQ Flow's own manual overrides.
// Requests carry the signed-in user's token and their own Gemini key when they keep one (BOQ Flow
// counts calls on its own keys per user per day). The helpers are pure and tested;
// `matchWithBoqFlow` and `valueEngineerWithBoqFlow` are the requests.

import type { StandaloneBoqRow } from '../boq/geometric-takeoff';
import type { LineTrait } from '../project-export/brand-catalogue';

/** Manufacturer reference pages for sourcing. These URLs are never treated as GLBs. */
export function manufacturerReference(label: string): string | undefined {
  if (!/\bnarbutas\b/i.test(label)) return;
  const base = 'https://www.narbutas.com/products/';
  const nova = /\bnova[ -]+([uo])\b/i.exec(label);
  if (nova) return base + 'desks-tables/bench-desks/nova-' + nova[1].toLowerCase() + '-bench/';
  if (/\bcombus\b/i.test(label)) return base + 'desks-tables/conference-walls/combus-shelving-system/';
  if (/\bmodus\b/i.test(label)) return base + 'acoustic-solutions/acoustic-desk-screens/modus-screen/';
  if (/\buni\b/i.test(label)) return base + 'storage/';
  if (/\bmotion\b/i.test(label)) return base + 'desks-tables/';
  return base;
}

export type BudgetTier = 'budgetary' | 'mid' | 'high';

/** The three budgets and BOQ Flow's Value Engineered option. */
export type MatchOption = BudgetTier | 've';

export const BUDGET_TIERS: { tier: BudgetTier; label: string }[] = [
  { tier: 'budgetary', label: 'Budget' },
  { tier: 'mid', label: 'Mid' },
  { tier: 'high', label: 'High' },
];

export const tierLabel = (tier: BudgetTier): string => BUDGET_TIERS.find((t) => t.tier === tier)?.label ?? 'Mid';

export const optionLabel = (option: MatchOption): string => (option === 've' ? 'Value Engineered' : tierLabel(option));

/** BOQ Flow's address (its API answers any origin). */
export const BOQFLOW_ORIGIN = ((process.env.NEXT_PUBLIC_BOQFLOW_URL || '').trim() || 'https://boqv-2.vercel.app').replace(/\/+$/, '');

/** A product as BOQ Flow's matchers return it (the fields used here). */
export interface BoqFlowProduct {
  productId?: string;
  brand?: string;
  manufacturer?: string;
  model?: string;
  name?: string;
  code?: string;
  description?: string;
  imageUrl?: string;
  price?: number;
  currency?: string;
  priceSource?: string;
  productUrl?: string;
  finishes?: StandaloneBoqRow["finishes"];
  modelGlbUrl?: string;
  modelGlbDimensionsM?: [number, number, number];
  category?: string;
  /** What BOQ Flow's catalogue says the product is, in Design & Build's item names (task-chair, double-bed …). */
  itemType?: string;
  /** Its top's shape when the catalogue knows it (round, oval, l …). */
  itemShape?: string;
}

/**
 * How the Value Engineer chose a line's brand: the brand the line names, a model BOQ Flow's AI
 * detected for the line, BOQ Flow's partner brand for its category (its default for lines that
 * name no brand), or the brand the user chose.
 */
export type VeLane = 'branded' | 'detected' | 'partner' | 'chosen';

export interface BoqFlowLineMatch {
  rowId: string;
  option: MatchOption;
  /** supabase-hybrid-batch (brand database), fitout-catalog-v2, fabrication-catalog, the Value Engineer's lanes */
  source: string;
  product: BoqFlowProduct;
  /** Value Engineered only: how the brand was chosen. */
  lane?: VeLane;
  /**
   * BOQ Flow matched the line's item: 'exact' (the line's own item) or 'near' (the closest item its
   * catalogue has, as in a visitor chair for a task chair when the tier has no task chair).
   */
  itemFit?: 'exact' | 'near';
  /** BOQ Flow's own words on a closest alternative ("Closest alternative: no mid task chair in the catalogue"). */
  note?: string;
}

/** One line in the form BOQ Flow's matchers take. */
export interface BatchRow {
  id: string;
  description: string;
  qty: number;
  unit: string;
  scope: 'Furniture' | 'Custom Fabrication' | 'Fitout';
  /** Loose furniture: the item drawn, in the item names BOQ Flow's catalogue is tagged with. */
  itemType?: string;
  /** The drawn top's shape when it matters (round, oval, curved, l). */
  itemShape?: string;
  /** The seats the drawing gives (a 3-seat sofa). */
  seats?: number;
}

/**
 * Design & Build's furniture items that BOQ Flow's catalogue is tagged with (the same names in
 * both apps), so BOQ Flow searches only products of the drawn item.
 */
export const SHARED_ITEM_TYPES: ReadonlySet<string> = new Set([
  'armchair', 'sofa', 'l-sofa', 'curved-sofa', 'chair', 'dining-chair', 'task-chair', 'stool', 'bench',
  'dining-table', 'meeting-table', 'coffee-table', 'side-table', 'bedside-table', 'desk', 'l-desk', 'workstation',
  'pedestal', 'single-bed', 'double-bed', 'wardrobe', 'cabinet', 'credenza', 'shelving', 'plant',
]);

const SHAPE_WORD: Record<string, string> = { round: 'round', circle: 'round', oval: 'oval', curved: 'curved', 'l-shape': 'l' };

/** What a furniture line tells BOQ Flow about its item: the drawn item, its shape and its seats. */
export function lineItemFields(row: StandaloneBoqRow, trait: LineTrait | undefined): Pick<BatchRow, 'itemType' | 'itemShape' | 'seats'> {
  const out: Pick<BatchRow, 'itemType' | 'itemShape' | 'seats'> = {};
  const type = trait?.subtype && SHARED_ITEM_TYPES.has(trait.subtype) ? trait.subtype : undefined;
  if (!type) return out;
  // a desk drawn as an L is an L-shaped desk (a desk with its return) in BOQ Flow's catalogue
  out.itemType = type === 'desk' && trait?.shape === 'l-shape' ? 'l-desk' : type;
  const shape = trait ? SHAPE_WORD[trait.shape] : undefined;
  if (shape) out.itemShape = shape;
  const seats = /(\d+)[- ](?:seat|seater|person|pax)\b/i.exec(row.model);
  if (seats && Number(seats[1]) > 0) out.seats = Number(seats[1]);
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STORAGE_PICTURE = /^https:\/\/[a-z0-9-]+\.supabase\.co\/storage\/v1\/object\/public\//i;

const text = (v: unknown, max = 400): string | undefined => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return s ? s.slice(0, max) : undefined;
};

/** Site set-up and other preliminaries are not products. */
const isPreliminary = (row: StandaloneBoqRow): boolean => /^MOB\b/i.test(String(row.code ?? '')) || /mobili[sz]ation|preliminar/i.test(row.model);

/** A piece the drawing does not name ("Equipment Item"): nothing to match it by. */
const isUnnamed = (row: StandaloneBoqRow): boolean => /^(equipment|furniture|joinery)\s+(item|unit)$/i.test(row.model.trim());

/**
 * Bespoke joinery: what BOQ Flow's fabrication entry must be called for the line's item (its
 * fabrication search can return a locker wall for a kiosk). Items not listed take any entry.
 */
const JOINERY_NAMES: [RegExp, RegExp][] = [
  [/kiosk/i, /kiosk|island|counter|stand\b/i],
  [/reception/i, /reception|counter|desk/i],
  [/banquette|booth/i, /banquette|booth|seating/i],
  [/column|cladding/i, /column|cladding|fluted|slat|feature wall/i],
  [/screen|slat|partition/i, /slat|fluted|screen|feature wall|partition|panel/i],
  [/credenza|storage|cabinet|wardrobe|shel/i, /credenza|cabinet|storage|unit|shelv|wardrobe|locker/i],
  [/island|bar counter|kitchen|pantry/i, /island|counter|pantry|kitchen|bar/i],
  [/table/i, /table/i],
];

/** True when BOQ Flow's fabrication entry is the joinery line's item. */
export function joineryFits(row: StandaloneBoqRow, product: BoqFlowProduct): boolean {
  const name = `${product.model ?? ''} ${product.name ?? ''}`;
  for (const [item, entry] of JOINERY_NAMES) if (item.test(row.model)) return entry.test(name);
  return true;
}

/**
 * The lines BOQ Flow can match, in its batch form. With the lines' drawn traits, loose furniture
 * also says its item, shape and seats, and BOQ Flow keeps to that item.
 */
export function batchRows(rows: readonly StandaloneBoqRow[], traits?: ReadonlyMap<string, LineTrait>): BatchRow[] {
  const out: BatchRow[] = [];
  for (const r of rows) {
    if (!(Number(r.qty) > 0) || isUnnamed(r)) continue;
    const unit = r.unit || 'Nos';
    if (r.division === 'fitout') {
      if (isPreliminary(r)) continue;
      // the code leads, so BOQ Flow's fit-out search finds the same catalogue entry
      const name = r.model.replace(/^[A-Z]{2,4}(?:[- ][A-Z0-9]+)+\s*—\s*/, '');
      out.push({ id: r.id, description: `${r.code} ${name}. ${r.description}`.slice(0, 320), qty: r.qty, unit, scope: 'Fitout' });
    } else {
      const scope = r.division === 'joinery' ? 'Custom Fabrication' : 'Furniture';
      const item = scope === 'Furniture' ? lineItemFields(r, traits?.get(r.sn)) : {};
      out.push({ id: r.id, description: r.description.slice(0, 320), qty: r.qty, unit, scope, ...item });
    }
  }
  return out;
}

/**
 * BOQ Flow sends some pictures through its own image proxy; the picture's own address is the one
 * the brand database knows (and the one the app's picture route fetches by product id).
 */
export function unproxied(url: string): string {
  const m = /\/api\/image-proxy\?(?:[^#]*&)?url=([^&#]+)/i.exec(url);
  if (!m) return url;
  try {
    const inner = decodeURIComponent(m[1]);
    return /^https:\/\//i.test(inner) ? inner : url;
  } catch {
    return url;
  }
}

/** The usable match for a line from BOQ Flow's answer, or null. */
export function readMatch(rowId: string, option: MatchOption, entry: unknown): BoqFlowLineMatch | null {
  const e = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
  const p = e?.product && typeof e.product === 'object' ? (e.product as Record<string, unknown>) : null;
  if (!e || e.status !== 'success' || !p) return null;
  const model = text(p.model) || text(p.name);
  if (!model) return null;
  const price = Number(p.price);
  const picture = text(p.imageUrl, 2000) ? unproxied(text(p.imageUrl, 2000)!) : undefined;
  const productId = p.productId ?? p.product_id ?? p.id;
  const modelUrl = text(p.modelGlbUrl, 2000) || text(p.model_glb_url, 2000);
  // Only a selected set of named material slots, never a list of available colours.
  const finishes = Array.isArray(p.finishes) ? p.finishes.slice(0, 12).flatMap(f => {
    const role = text(f?.role, 40);
    const name = text(f?.name, 80);
    const hex = text(f?.hex, 12);
    return role && name && hex && /^#[0-9a-f]{6}$/i.test(hex)
      ? [{ role, name, hex, code: text(f?.code, 40) || '' }] : [];
  }) : [];
  const product: BoqFlowProduct = {
    ...(finishes.length ? { finishes } : {}),
    ...(typeof productId === 'string' && UUID.test(productId) ? { productId } : {}),
    ...(text(p.brand) ? { brand: text(p.brand) } : {}),
    ...(text(p.manufacturer) ? { manufacturer: text(p.manufacturer) } : {}),
    model,
    ...(text(p.name) ? { name: text(p.name) } : {}),
    ...(text(p.code, 40) ? { code: text(p.code, 40) } : {}),
    ...(text(p.description, 600) ? { description: text(p.description, 600) } : {}),
    ...(picture && /^https:\/\//i.test(picture) ? { imageUrl: picture } : {}),
    ...(Number.isFinite(price) && price > 0 ? { price } : {}),
    ...(text(p.currency, 8) ? { currency: text(p.currency, 8)!.toUpperCase() } : {}),
    ...(text(p.priceSource, 60) ? { priceSource: text(p.priceSource, 60) } : {}),
    ...(text(p.productUrl, 2000) && /^https?:\/\//i.test(String(p.productUrl)) ? { productUrl: text(p.productUrl, 2000) } : {}),
    ...(modelUrl && /^https?:\/\//i.test(modelUrl) ? { modelGlbUrl: modelUrl } : {}),
    ...(Array.isArray(p.modelGlbDimensionsM) && p.modelGlbDimensionsM.length === 3 && p.modelGlbDimensionsM.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0.05 && n < 30)
      ? { modelGlbDimensionsM: [p.modelGlbDimensionsM[0], p.modelGlbDimensionsM[1], p.modelGlbDimensionsM[2]] as [number, number, number] }
      : {}),
    ...(text(p.subCategory) || text(p.mainCategory) ? { category: text(p.subCategory) || text(p.mainCategory) } : {}),
    ...(text(p.itemType, 40) ? { itemType: text(p.itemType, 40) } : {}),
    ...(text(p.itemShape, 20) ? { itemShape: text(p.itemShape, 20) } : {}),
  };
  const itemFit = e.itemFit === 'exact' || e.itemFit === 'near' ? e.itemFit : undefined;
  // a closest alternative says so: the Value Engineer in its own note, the batch at the head of its reasoning
  const note = itemFit === 'near' ? text(e.matchNote, 160) || text(String(p.logic ?? '').split('. ')[0], 160) : undefined;
  return { rowId, option, source: text(e.source, 60) ?? '', product, ...(itemFit ? { itemFit } : {}), ...(note ? { note } : {}) };
}

/**
 * OMR to one unit of each currency, fixed (the Gulf pegs, and the euro and pound as of
 * November 2026), so a quote reads in the project's currency.
 */
export const OMR_PER: Readonly<Record<string, number>> = {
  OMR: 1,
  USD: 0.3845,
  AED: 0.1047,
  SAR: 0.1025,
  QAR: 0.1056,
  BHD: 1.0226,
  KWD: 1.25,
  EUR: 0.43,
  GBP: 0.5,
};

/** An amount in another currency, or null when either currency is unknown. */
export function convertPrice(amount: number | undefined, from: string | undefined, to: string | undefined): number | null {
  const f = OMR_PER[String(from || 'OMR').toUpperCase()];
  const t = OMR_PER[String(to || 'OMR').toUpperCase()];
  if (!f || !t || !(Number(amount) > 0)) return null;
  return Math.round(((Number(amount) * f) / t) * 100) / 100;
}

/** "Arcos - Lounge armchair #1462883" → "Arcos Lounge armchair". */
export function cleanModel(model: string): string {
  return String(model ?? '')
    .replace(/\s*\|.*$/, '')
    .replace(/\s*#\d+\s*$/, '')
    .replace(/\s+[-–—]+\s*|\s*[-–—]+\s+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const PRICE_NOTE: Record<string, string> = {
  category_benchmark: "BOQ Flow's market benchmark price",
  parametric_fabrication: "BOQ Flow's fabrication rate for the size",
  fitout_catalog_3tier: "BOQ Flow's fit-out rate",
};

const LANE_NOTE: Record<VeLane, string> = {
  branded: 'the brand the line names',
  detected: "the model BOQ Flow's AI detected",
  partner: "BOQ Flow's partner brand for the category",
  chosen: 'the brand chosen',
};

/**
 * BOQ Flow's estimates (a category benchmark, a fabrication rate worked out from the size) do not
 * know the measured piece: an L sofa of 3.4 m takes a sofa's benchmark, a 3 m slatted screen a
 * rate for its plan footprint. Such an estimate replaces the takeoff's size-based rate only within
 * a third to three times of it; a brand's listed price always does.
 */
const ESTIMATES = new Set(['category_benchmark', 'parametric_fabrication']);
const believable = (estimate: number, takeoff: number): boolean => !(takeoff > 0) || (estimate >= takeoff / 3 && estimate <= takeoff * 3);

/** The line as BOQ Flow matched it: the product's brand and model and its price in the project's currency. */
export function applyMatch(row: StandaloneBoqRow, match: BoqFlowLineMatch, currency: string): StandaloneBoqRow {
  const p = match.product;
  const ve = match.option === 've';
  // A benchmark price is in OMR whatever the catalogue entry's own currency says.
  const from = p.priceSource === 'category_benchmark' ? 'OMR' : p.currency || 'OMR';
  const quoted = convertPrice(p.price, from, currency);
  const rate = quoted && (!ESTIMATES.has(p.priceSource ?? '') || believable(quoted, row.rate)) ? quoted : null;
  const priced = rate ? { rate, amount: Math.round(rate * row.qty * 100) / 100 } : {};
  const priceNote = rate
    ? `; ${PRICE_NOTE[p.priceSource ?? ''] ?? 'catalogue price'}${from !== String(currency || 'OMR').toUpperCase() ? ` (${from} at a fixed rate)` : ''}`
    : quoted
      ? `; the takeoff's rate for the measured size kept (${PRICE_NOTE[p.priceSource ?? ''] ?? 'the estimate'} of ${quoted} ${String(currency || 'OMR').toUpperCase()} did not fit it)`
      : ve
        ? "; no listed price, the takeoff's rate kept"
        : '';
  if (row.division === 'fitout') {
    // The same catalogue entry as the takeoff's (by its code): the line stays, the option's rate comes in.
    if (!p.code || p.code.toUpperCase() !== String(row.code).toUpperCase()) return row;
    const how = ve ? 'value engineered' : `${tierLabel(match.option as BudgetTier).toLowerCase()} tier`;
    return { ...row, ...priced, source: `BOQ Flow fit-out catalogue ${p.code}, ${how}${priceNote}` };
  }
  const brand = row.division === 'joinery' ? p.brand || 'Custom Fabrication' : p.brand || row.brand;
  const near = match.itemFit === 'near' ? `; ${match.note ? match.note.charAt(0).toLowerCase() + match.note.slice(1) : 'closest alternative to the item'}` : '';
  // a ready set says what it holds ("ready set: 1 × desk, 1 × side return, 1 × pedestal, 1 × power block")
  const set = /^\s*ready set:/i.test(p.description ?? '') ? `; ready set: ${(p.description ?? '').replace(/^\s*ready set:\s*/i, '').split('. ')[0]}` : '';
  const how = ve
    ? `Value engineered by BOQ Flow${row.division === 'joinery' ? ' (fabrication catalogue)' : match.lane ? ` (${LANE_NOTE[match.lane]})` : ''}`
    : `Matched by BOQ Flow (${tierLabel(match.option as BudgetTier).toLowerCase()} tier)`;
  return {
    ...row,
    brand,
    model: cleanModel(p.model || p.name || row.model) || row.model,
    ...priced,
    source: `${how}${near}${set}${priceNote}`,
  };
}

/** The BOQ's total before VAT. */
export const netTotal = (rows: readonly StandaloneBoqRow[]): number =>
  Math.round(rows.reduce((s, r) => s + Number(r.qty || 0) * Number(r.rate || 0), 0) * 100) / 100;

/** Where the model and the documents can read a matched product's picture. */
export function pictureUrl(p: BoqFlowProduct, origin: string): string | undefined {
  if (p.productId && UUID.test(p.productId)) return `${origin.replace(/\/+$/, '')}/api/catalog-image?id=${encodeURIComponent(p.productId)}`;
  if (p.imageUrl && STORAGE_PICTURE.test(p.imageUrl)) return p.imageUrl;
  return undefined;
}

/** A product to put on the model's pieces (the furnishing input). */
export interface FurnishProduct {
  id: string;
  description: string;
  qty: number;
  category?: string;
  brand?: string;
  model?: string;
  imageUrl?: string;
  finishes?: StandaloneBoqRow["finishes"];
  modelGlbUrl?: string;
  modelGlbDimensionsM?: [number, number, number];
  /** The drawn furniture types the line counts: the product goes on exactly these pieces. */
  typeIds: string[];
}

/** The matched products for the model: each on the drawn types its BOQ line counts. */
export function furnishProducts(rows: readonly StandaloneBoqRow[], matches: ReadonlyMap<string, BoqFlowLineMatch>, origin: string): FurnishProduct[] {
  const out: FurnishProduct[] = [];
  for (const row of rows) {
    if (row.division === 'fitout') continue;
    const m = matches.get(row.id);
    if (!m) continue;
    const typeIds = (row.tagKeys ?? []).filter((k) => k.startsWith('type:')).map((k) => k.slice(5)).filter(Boolean);
    if (!typeIds.length) continue;
    const p = m.product;
    const picture = pictureUrl(p, origin);
    const finishes = p.finishes?.length ? p.finishes : row.finishes;
    out.push({
      // the brand database's id when there is one: the documents then fetch its picture by it
      id: p.productId && UUID.test(p.productId) ? p.productId : `boqflow-${row.id}`,
      description: row.description,
      qty: row.qty,
      ...(p.category ? { category: p.category } : {}),
      brand: row.division === 'joinery' ? p.brand || 'Custom Fabrication' : p.brand,
      model: cleanModel(p.model || p.name || ''),
      ...(picture ? { imageUrl: picture } : {}),
      ...(finishes?.length ? { finishes } : {}),
      ...(p.modelGlbUrl ? { modelGlbUrl: p.modelGlbUrl } : {}),
      ...(p.modelGlbDimensionsM ? { modelGlbDimensionsM: p.modelGlbDimensionsM } : {}),
      typeIds,
    });
  }
  return out;
}

export type BoqFlowErrorCode = 'sign-in' | 'limit' | 'failed';

export class BoqFlowError extends Error {
  constructor(message: string, readonly code: BoqFlowErrorCode) {
    super(message);
    this.name = 'BoqFlowError';
  }
}

const headersFor = (token: string, geminiKey?: string, aiHeaders?: Record<string, string>): Record<string, string> => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${token}`,
  'x-ai-provider': 'google',
  ...(geminiKey ? { 'x-google-api-key': geminiKey } : {}),
  ...(aiHeaders ?? {}),
});

/** 401 and 429 stop the whole run; other failures are counted and the rest goes on. */
async function refuse(res: Response): Promise<void> {
  if (res.status === 401) throw new BoqFlowError('Sign in to match products with BOQ Flow (the same account as BOQ Flow).', 'sign-in');
  if (res.status === 429) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new BoqFlowError(body.error || "BOQ Flow's AI calls for today are used up; add your own Gemini key in AI Studio.", 'limit');
  }
}

/** Brands chosen per budget: an empty or missing list means any brand of that tier. */
export type BrandsByTier = Partial<Record<BudgetTier, string[]>>;

export interface MatchOptions {
  /** The budgets to match (all three by default). */
  tiers?: BudgetTier[];
  /** Brands to search in each tier (BOQ Flow searches only these; none chosen: every brand of the tier). */
  brandsByTier?: BrandsByTier;
  /** The signed-in user's access token (the same accounts in both apps). */
  token: string;
  /** The user's own Gemini key, when they keep one. */
  geminiKey?: string;
  /** Active AI provider headers (Gemini, Anthropic Claude, or OpenRouter). */
  aiHeaders?: Record<string, string>;
  onProgress?: (done: number, total: number) => void;
  /** Lines per request and requests at a time (BOQ Flow's own screens send 10). */
  chunk?: number;
  parallel?: number;
  fetchImpl?: typeof fetch;
}

/** The budgets' matches, by tier and line, ten lines to a request, two requests at a time. */
export async function matchWithBoqFlow(rows: readonly BatchRow[], opts: MatchOptions): Promise<Map<BudgetTier, Map<string, BoqFlowLineMatch>>> {
  const tiers: BudgetTier[] = opts.tiers?.length ? [...new Set(opts.tiers)] : BUDGET_TIERS.map((t) => t.tier);
  const out = new Map<BudgetTier, Map<string, BoqFlowLineMatch>>(tiers.map((t) => [t, new Map()]));
  const brandsByTier: BrandsByTier = {};
  for (const t of tiers) {
    const list = [...new Set((opts.brandsByTier?.[t] ?? []).map((b) => b.trim()).filter(Boolean))];
    if (list.length) brandsByTier[t] = list;
  }
  const size = Math.max(1, opts.chunk ?? 10);
  const parallel = Math.max(1, opts.parallel ?? 2);
  const doFetch = opts.fetchImpl ?? fetch;
  const chunks: BatchRow[][] = [];
  for (let i = 0; i < rows.length; i += size) chunks.push(rows.slice(i, i + size));
  let done = 0;
  let found = 0;
  const failures: BoqFlowError[] = [];

  const run = async (slice: BatchRow[]) => {
    let res: Response;
    try {
      res = await doFetch(`${BOQFLOW_ORIGIN}/api/multi-budget/match-batch`, {
        method: 'POST',
        headers: headersFor(opts.token, opts.geminiKey, opts.aiHeaders),
        body: JSON.stringify({ rows: slice, tiers, brandsByTier, providerModel: null }),
        signal: AbortSignal.timeout(150_000),
      });
    } catch {
      failures.push(new BoqFlowError('BOQ Flow could not be reached.', 'failed'));
      return;
    }
    await refuse(res);
    if (!res.ok) {
      failures.push(new BoqFlowError(`BOQ Flow could not match some lines (error ${res.status}).`, 'failed'));
      return;
    }
    const data = (await res.json().catch(() => null)) as { results?: Record<string, Record<string, unknown>> } | null;
    for (const row of slice) {
      for (const tier of tiers) {
        const m = readMatch(row.id, tier, data?.results?.[row.id]?.[tier]);
        if (m) {
          out.get(tier)!.set(row.id, m);
          found++;
        }
      }
    }
    done += slice.length;
    opts.onProgress?.(done, rows.length);
  };

  for (let i = 0; i < chunks.length; i += parallel) {
    await Promise.all(chunks.slice(i, i + parallel).map(run));
  }
  if (!found && failures.length) throw failures[0];
  return out;
}

// ── Value Engineered (BOQ Flow's Value Engineer) ──

export type VeMode = 'auto' | 'brand' | 'category';
export type VeCategory = 'desking' | 'seating' | 'softSeating' | 'beds' | 'accessories';

/** BOQ Flow's Value Engineer categories, aligned with BOQ Flow's UI. */
export const VE_CATEGORIES: { key: VeCategory; label: string; hint: string }[] = [
  { key: 'desking', label: 'Desking', hint: 'Desks, workstations and tables' },
  { key: 'seating', label: 'Seating', hint: 'Task, meeting, dining and side chairs, stools' },
  { key: 'softSeating', label: 'Soft Seating', hint: 'Sofas, lounge seating, armchairs, ottomans' },
  { key: 'beds', label: 'Beds & Bedroom', hint: 'Single, twin, queen and king beds, divans, mattresses' },
  { key: 'accessories', label: 'Accessories', hint: 'Lighting, acoustic pods, planters, rugs' },
];

/** The brand choice for Value Engineered: BOQ Flow's 1-Click Auto Detect, or its manual overrides. */
export interface VeChoice {
  mode: VeMode;
  /** One brand for all furniture (mode 'brand'). */
  brand?: string;
  /** A brand per category (mode 'category'); a category left empty is auto detected. */
  categoryBrands?: Partial<Record<VeCategory, string>>;
}

/** The Value Engineer category of a furniture line, or null (storage and the like: auto detected). */
export function veCategoryOf(description: string): VeCategory | null {
  const d = ` ${description.toLowerCase()} `;
  if (/\b(sofas?|settees?|couch|lounge|arm ?chairs?|ottomans?|poufs?|pouffes?|banquettes?|day ?beds?)\b/.test(d)) return 'softSeating';
  if (/\b(beds?|divans?|mattress(es)?|headboards?|bunks?|cots?|night ?stands?|bed ?sides?)\b/.test(d)) return 'beds';
  if (/\b(desks?|desking|workstations?|tables?|benching)\b/.test(d)) return 'desking';
  if (/\b(chairs?|stools?|seating|seats?)\b/.test(d)) return 'seating';
  if (/\b(lamps?|light(ing|s)?|pendants?|acoustic|pods?|planters?|plants?|rugs?|mirrors?|artworks?|accessor(y|ies)|electrification)\b/.test(d)) return 'accessories';
  return null;
}

export interface VeRequest {
  path: '/api/ve-match-auto' | '/api/ve-match';
  body: Record<string, unknown>;
  /** A brand the user chose decided the line. */
  chosen: boolean;
}

/**
 * What BOQ Flow's Value Engineer is asked for a line. Fit-out and bespoke joinery always go to
 * its auto detection (its fit-out and fabrication catalogues); loose furniture takes the brand
 * chosen for all furniture or for its category, else is auto detected.
 */
export function veRequest(row: BatchRow, choice: VeChoice): VeRequest {
  const base = {
    description: row.description,
    qty: row.qty,
    unit: row.unit,
    scope: row.scope,
    ...(row.itemType ? { itemType: row.itemType } : {}),
    ...(row.itemShape ? { itemShape: row.itemShape } : {}),
    ...(row.seats ? { seats: row.seats } : {}),
  };
  if (row.scope === 'Furniture') {
    if (choice.mode === 'brand' && choice.brand?.trim()) {
      return { path: '/api/ve-match', body: { ...base, brand: choice.brand.trim() }, chosen: true };
    }
    if (choice.mode === 'category') {
      const cat = veCategoryOf(row.description);
      const brand = cat ? choice.categoryBrands?.[cat]?.trim() : '';
      if (cat && brand) {
        const label = VE_CATEGORIES.find((c) => c.key === cat)!.label;
        return { path: '/api/ve-match', body: { ...base, brand, category: label }, chosen: true };
      }
    }
  }
  return { path: '/api/ve-match-auto', body: base, chosen: false };
}

/** How the Value Engineer's answer chose the brand (fit-out and fabrication have none). */
export function veLane(source: string, chosen: boolean, row: BatchRow, brand?: string): VeLane | undefined {
  if (row.scope !== 'Furniture') return undefined;
  if (chosen) return 'chosen';
  if (/^(category-priority|ve-alternative)|amazon|noon|marketplace/i.test(source)) return 'partner';
  const named = (brand ?? '').trim().toLowerCase();
  return named.length > 1 && row.description.toLowerCase().includes(named) ? 'branded' : 'detected';
}

export interface VeOptions {
  token: string;
  geminiKey?: string;
  aiHeaders?: Record<string, string>;
  onProgress?: (done: number, total: number) => void;
  /** Lines in flight at a time (each is one request to BOQ Flow's Value Engineer). */
  parallel?: number;
  fetchImpl?: typeof fetch;
}

/** The Value Engineered matches, one request per line, a few at a time. */
export async function valueEngineerWithBoqFlow(rows: readonly BatchRow[], choice: VeChoice, opts: VeOptions): Promise<Map<string, BoqFlowLineMatch>> {
  const out = new Map<string, BoqFlowLineMatch>();
  const doFetch = opts.fetchImpl ?? fetch;
  const failures: BoqFlowError[] = [];
  // a sign-in or daily-limit answer stops the run (no more lines are sent)
  const halt: { error: BoqFlowError | null } = { error: null };
  let next = 0;
  let done = 0;

  const one = async (row: BatchRow) => {
    const req = veRequest(row, choice);
    let res: Response;
    try {
      res = await doFetch(`${BOQFLOW_ORIGIN}${req.path}`, {
        method: 'POST',
        headers: headersFor(opts.token, opts.geminiKey, opts.aiHeaders),
        body: JSON.stringify({ ...req.body, providerModel: null }),
        signal: AbortSignal.timeout(100_000),
      });
    } catch {
      failures.push(new BoqFlowError('BOQ Flow could not be reached.', 'failed'));
      return;
    }
    await refuse(res);
    if (!res.ok) {
      failures.push(new BoqFlowError(`BOQ Flow could not value engineer some lines (error ${res.status}).`, 'failed'));
      return;
    }
    const data = await res.json().catch(() => null);
    const m = readMatch(row.id, 've', data);
    if (!m) return;
    const lane = veLane(m.source, req.chosen, row, m.product.brand);
    out.set(row.id, lane ? { ...m, lane } : m);
  };

  const worker = async () => {
    while (!halt.error && next < rows.length) {
      const row = rows[next++];
      try {
        await one(row);
      } catch (e) {
        halt.error = e instanceof BoqFlowError ? e : new BoqFlowError(String(e), 'failed');
        return;
      }
      done++;
      opts.onProgress?.(done, rows.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.parallel ?? 4, rows.length)) }, worker));
  if (halt.error) throw halt.error;
  if (!out.size && failures.length) throw failures[0];
  return out;
}
