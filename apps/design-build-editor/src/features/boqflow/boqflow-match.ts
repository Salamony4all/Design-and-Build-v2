// features/boqflow/boqflow-match.ts
// Design & Build's BOQ matched to real brand products and prices by BOQ Flow, with the matcher
// BOQ Flow runs on its own tables (its multi-budget batch): each furniture line is searched in
// the brand database in the chosen budget tier and BOQ Flow's AI picks one product per line;
// fit-out lines come from its fit-out catalogue, bespoke joinery from its fabrication catalogue
// with a rate worked out from the size. The request carries the signed-in user's token and their
// own Gemini key when they keep one (BOQ Flow counts calls on its own keys per user per day).
// The helpers are pure and tested; `matchWithBoqFlow` is the one request.

import type { StandaloneBoqRow } from '../boq/geometric-takeoff';

export type BudgetTier = 'budgetary' | 'mid' | 'high';

export const BUDGET_TIERS: { tier: BudgetTier; label: string }[] = [
  { tier: 'budgetary', label: 'Budget' },
  { tier: 'mid', label: 'Mid' },
  { tier: 'high', label: 'High' },
];

export const tierLabel = (tier: BudgetTier): string => BUDGET_TIERS.find((t) => t.tier === tier)?.label ?? 'Mid';

/** BOQ Flow's address (its API answers any origin). */
export const BOQFLOW_ORIGIN = ((process.env.NEXT_PUBLIC_BOQFLOW_URL || '').trim() || 'https://boqv-2.vercel.app').replace(/\/+$/, '');

/** A product as BOQ Flow's matcher returns it (the fields used here). */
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
  category?: string;
}

export interface BoqFlowLineMatch {
  rowId: string;
  tier: BudgetTier;
  /** supabase-hybrid-batch (brand database), fitout-catalog-v2, fabrication-catalog */
  source: string;
  product: BoqFlowProduct;
}

/** One line in the form BOQ Flow's batch matcher takes. */
export interface BatchRow {
  id: string;
  description: string;
  qty: number;
  unit: string;
  scope: 'Furniture' | 'Custom Fabrication' | 'Fitout';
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

/** The lines BOQ Flow can match, in its batch form. */
export function batchRows(rows: readonly StandaloneBoqRow[]): BatchRow[] {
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
      out.push({ id: r.id, description: r.description.slice(0, 320), qty: r.qty, unit, scope: r.division === 'joinery' ? 'Custom Fabrication' : 'Furniture' });
    }
  }
  return out;
}

/** The usable match for a line from BOQ Flow's answer, or null. */
export function readMatch(rowId: string, tier: BudgetTier, entry: unknown): BoqFlowLineMatch | null {
  const e = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
  const p = e?.product && typeof e.product === 'object' ? (e.product as Record<string, unknown>) : null;
  if (!e || e.status !== 'success' || !p) return null;
  const model = text(p.model) || text(p.name);
  if (!model) return null;
  const price = Number(p.price);
  const product: BoqFlowProduct = {
    ...(typeof p.productId === 'string' && UUID.test(p.productId) ? { productId: p.productId } : {}),
    ...(text(p.brand) ? { brand: text(p.brand) } : {}),
    ...(text(p.manufacturer) ? { manufacturer: text(p.manufacturer) } : {}),
    model,
    ...(text(p.name) ? { name: text(p.name) } : {}),
    ...(text(p.code, 40) ? { code: text(p.code, 40) } : {}),
    ...(text(p.description, 600) ? { description: text(p.description, 600) } : {}),
    ...(text(p.imageUrl, 2000) && /^https:\/\//i.test(String(p.imageUrl)) ? { imageUrl: text(p.imageUrl, 2000) } : {}),
    ...(Number.isFinite(price) && price > 0 ? { price } : {}),
    ...(text(p.currency, 8) ? { currency: text(p.currency, 8)!.toUpperCase() } : {}),
    ...(text(p.priceSource, 60) ? { priceSource: text(p.priceSource, 60) } : {}),
    ...(text(p.productUrl, 2000) && /^https?:\/\//i.test(String(p.productUrl)) ? { productUrl: text(p.productUrl, 2000) } : {}),
    ...(text(p.subCategory) || text(p.mainCategory) ? { category: text(p.subCategory) || text(p.mainCategory) } : {}),
  };
  return { rowId, tier, source: text(e.source, 60) ?? '', product };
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
  const tier = tierLabel(match.tier).toLowerCase();
  // A benchmark price is in OMR whatever the catalogue entry's own currency says.
  const from = p.priceSource === 'category_benchmark' ? 'OMR' : p.currency || 'OMR';
  const quoted = convertPrice(p.price, from, currency);
  const rate = quoted && (!ESTIMATES.has(p.priceSource ?? '') || believable(quoted, row.rate)) ? quoted : null;
  const priced = rate ? { rate, amount: Math.round(rate * row.qty * 100) / 100 } : {};
  const priceNote = rate
    ? `; ${PRICE_NOTE[p.priceSource ?? ''] ?? 'catalogue price'}${from !== String(currency || 'OMR').toUpperCase() ? ` (${from} at a fixed rate)` : ''}`
    : quoted
      ? `; the takeoff's rate for the measured size kept (${PRICE_NOTE[p.priceSource ?? ''] ?? 'the estimate'} of ${quoted} ${String(currency || 'OMR').toUpperCase()} did not fit it)`
      : '';
  if (row.division === 'fitout') {
    // The same catalogue entry as the takeoff's (by its code): the line stays, the tier's rate comes in.
    if (!p.code || p.code.toUpperCase() !== String(row.code).toUpperCase()) return row;
    return { ...row, ...priced, source: `BOQ Flow fit-out catalogue ${p.code}, ${tier} tier${priceNote}` };
  }
  const brand = row.division === 'joinery' ? p.brand || 'Custom Fabrication' : p.brand || row.brand;
  return {
    ...row,
    brand,
    model: cleanModel(p.model || p.name || row.model) || row.model,
    ...priced,
    source: `Matched by BOQ Flow (${tier} tier)${priceNote}`,
  };
}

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
    out.push({
      // the brand database's id when there is one: the documents then fetch its picture by it
      id: p.productId && UUID.test(p.productId) ? p.productId : `boqflow-${row.id}`,
      description: row.description,
      qty: row.qty,
      ...(p.category ? { category: p.category } : {}),
      brand: row.division === 'joinery' ? p.brand || 'Custom Fabrication' : p.brand,
      model: cleanModel(p.model || p.name || ''),
      ...(picture ? { imageUrl: picture } : {}),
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

export interface MatchOptions {
  tier: BudgetTier;
  /** The signed-in user's access token (the same accounts in both apps). */
  token: string;
  /** The user's own Gemini key, when they keep one. */
  geminiKey?: string;
  onProgress?: (done: number, total: number) => void;
  /** Lines per request and requests at a time (BOQ Flow's own screens send 10). */
  chunk?: number;
  parallel?: number;
  fetchImpl?: typeof fetch;
}

/** Matches the lines in BOQ Flow, ten to a request, two requests at a time. */
export async function matchWithBoqFlow(rows: readonly BatchRow[], opts: MatchOptions): Promise<Map<string, BoqFlowLineMatch>> {
  const out = new Map<string, BoqFlowLineMatch>();
  const size = Math.max(1, opts.chunk ?? 10);
  const parallel = Math.max(1, opts.parallel ?? 2);
  const doFetch = opts.fetchImpl ?? fetch;
  const chunks: BatchRow[][] = [];
  for (let i = 0; i < rows.length; i += size) chunks.push(rows.slice(i, i + size));
  let done = 0;
  const failures: BoqFlowError[] = [];

  const run = async (slice: BatchRow[]) => {
    let res: Response;
    try {
      res = await doFetch(`${BOQFLOW_ORIGIN}/api/multi-budget/match-batch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opts.token}`,
          'x-ai-provider': 'google',
          ...(opts.geminiKey ? { 'x-google-api-key': opts.geminiKey } : {}),
        },
        body: JSON.stringify({ rows: slice, tiers: [opts.tier], brandsByTier: {}, providerModel: null }),
        signal: AbortSignal.timeout(120_000),
      });
    } catch {
      failures.push(new BoqFlowError('BOQ Flow could not be reached.', 'failed'));
      return;
    }
    if (res.status === 401) throw new BoqFlowError('Sign in to match products with BOQ Flow (the same account as BOQ Flow).', 'sign-in');
    if (res.status === 429) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new BoqFlowError(body.error || "BOQ Flow's AI calls for today are used up; add your own Gemini key in AI Studio.", 'limit');
    }
    if (!res.ok) {
      failures.push(new BoqFlowError(`BOQ Flow could not match some lines (error ${res.status}).`, 'failed'));
      return;
    }
    const data = (await res.json().catch(() => null)) as { results?: Record<string, Record<string, unknown>> } | null;
    for (const row of slice) {
      const m = readMatch(row.id, opts.tier, data?.results?.[row.id]?.[opts.tier]);
      if (m) out.set(row.id, m);
    }
    done += slice.length;
    opts.onProgress?.(done, rows.length);
  };

  for (let i = 0; i < chunks.length; i += parallel) {
    await Promise.all(chunks.slice(i, i + parallel).map(run));
  }
  if (!out.size && failures.length) throw failures[0];
  return out;
}
