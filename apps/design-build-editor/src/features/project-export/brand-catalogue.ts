// features/project-export/brand-catalogue.ts
// Pictures (and, for loose furniture, the product) for each BOQ line from BOQ Flow's brand
// database, read with the public key: fit-out lines by their code (fitout_catalog), bespoke
// joinery by its kind and shape (fabrication_catalog), loose furniture by a text search of the
// brand products (catalog_products, through match_products_hybrid) checked against the item:
// the product's own words must name it, a round table takes a round product (a chair, stool or
// sofa drawn as a circle is only the drawing's symbol: a round product is preferred, not needed)
// and a straight line no L-shaped one, and a line with no such product keeps its own picture.
// The choice is pure and tested; the reads fail quietly (the documents keep their other pictures).

import type { StandaloneBoqRow } from '../boq/geometric-takeoff';

/** What a line counts in the model: its kind, shape and size (from its first piece). */
export interface LineTrait {
  kind: string;
  subtype?: string;
  shape: string;
  widthM: number;
  depthM: number;
}

/** A brand product as match_products_hybrid returns it. */
export interface CatalogueProduct {
  product_id: string;
  brand_name: string;
  model: string;
  main_category?: string | null;
  sub_category?: string | null;
  description?: string | null;
  image_url?: string | null;
  official_url?: string | null;
  verified?: boolean | null;
  hybrid_score?: number | null;
  /** What BOQ Flow's catalogue says the product is, in these same item names (task-chair, double-bed …). */
  item_type?: string | null;
  /** Its top's shape when the catalogue knows it (round, oval, l …). */
  item_shape?: string | null;
}

export interface FabricationItem {
  sku_code: string;
  name: string;
  image_url?: string | null;
  active?: boolean | null;
}

export interface FitoutItem {
  code: string;
  name: string;
  image_url?: string | null;
}

export type CataloguePick =
  | { kind: 'product'; brand: string; model: string; productId: string; note: string }
  | { kind: 'reference'; url: string; note: string };

interface ProductQuery {
  q: string;
  /** Each must be said by the product's own words (its name, sub-category and the lead of its catalogue description). */
  must: RegExp[];
  /** Nothing there may say this. */
  not?: RegExp;
}

const OUTDOOR = 'outdoor|garden|outside|terrace|kids?\\b|child|junior|school|classroom';
const not = (words: string) => new RegExp(words, 'i');
/** Garden, terrace and school pieces: never for these interiors, whatever item they are. */
const OUTSIDE_USE = not(OUTDOOR);

/** Loose furniture: what to search the brand products for, and how to tell a right answer. */
export const PRODUCT_QUERIES: Record<string, ProductQuery> = {
  armchair: { q: 'lounge armchair', must: [/\barm ?chairs?\b|lounge chairs?|easy chair|club chair|bergere|tub chair|fauteuil/i], not: not(`${OUTDOOR}|table|stool|bench|sofa`) },
  sofa: { q: 'sofa', must: [/\bsofas?\b|settee|loveseat/i], not: not(`${OUTDOOR}|corner|sectional|modular|\\bbed\\b|table|chair`) },
  'l-sofa': { q: 'corner sofa', must: [/\bsofas?\b|settee|sectional/i, /corner|sectional|modular|\bl[- ]?shaped?\b/i], not: not(`${OUTDOOR}|table|chair|\\bbed\\b`) },
  chair: { q: 'side chair', must: [/\bchairs?\b/i], not: not(`${OUTDOOR}|arm ?chair|lounge|office|task|executive|operative|swivel|stool|conference|visitor|table|bench|sofa`) },
  'dining-chair': { q: 'dining chair', must: [/\bchairs?\b/i], not: not(`${OUTDOOR}|arm ?chair|lounge|office|task|executive|operative|swivel|stool|table|bench|sofa`) },
  'task-chair': { q: 'task chair', must: [/task|operative|office chair|work chair|staff chair|swivel|ergonomic/i], not: not(`${OUTDOOR}|stool|table|desk`) },
  stool: { q: 'bar stool', must: [/\bstools?\b/i], not: not(`${OUTDOOR}|step|table`) },
  bench: { q: 'bench seat', must: [/\bbench(es)?\b/i], not: not(`${OUTDOOR}|work ?bench|benching|workstation|\\blab\\b|desk|table`) },
  'dining-table': { q: 'dining table', must: [/\btables?\b/i], not: not(`${OUTDOOR}|coffee|side|bed ?side|night|conference|meeting|desk|folding|student|teacher|training|low table|high table|bar table|console|chair|stool|bench`) },
  'meeting-table': { q: 'meeting table', must: [/\btables?\b/i, /meeting|conference|boardroom/i], not: not(`${OUTDOOR}|chair|stool|coffee|side table`) },
  'coffee-table': { q: 'coffee table', must: [/coffee|lounge table|low table|cocktail table/i], not: not(`${OUTDOOR}|chair|sofa`) },
  'side-table': { q: 'side table', must: [/side[ -]?tables?|occasional|end table|service table/i], not: not(`${OUTDOOR}|chair|sofa|bed ?side`) },
  'bedside-table': { q: 'bedside table', must: [/bed ?side|night ?stand|night table/i], not: not(`${OUTDOOR}|lamp|light`) },
  desk: { q: 'office desk', must: [/\bdesks?\b|writing table|office table/i], not: not(`${OUTDOOR}|reception|student|teacher|training|accessor|pedestal|chair|storage|screen`) },
  workstation: { q: 'workstation', must: [/workstation|benching/i], not: not(`${OUTDOOR}|accessor|screen|cable|chair`) },
  pedestal: { q: 'mobile pedestal', must: [/pedestal/i], not: not(`${OUTDOOR}|table\\b`) },
  'single-bed': { q: 'single bed', must: [/\b(beds?|divans?)\b/i], not: not(`${OUTDOOR}|bunk|sofa ?bed|double|queen|king|bed ?side|locker|cabinet|table|night|linen|bedding`) },
  'double-bed': { q: 'double bed', must: [/\b(beds?|divans?)\b/i], not: not(`${OUTDOOR}|bunk|single|sofa ?bed|bed ?side|locker|cabinet|table|night|linen|bedding`) },
  wardrobe: { q: 'wardrobe', must: [/wardrobe|closet|armoire/i], not: not(`${OUTDOOR}|locker`) },
  cabinet: { q: 'storage cabinet', must: [/cabinet|cupboard/i], not: not(`${OUTDOOR}|filing|lateral|locker|kitchen|first aid|wardrobe|bed ?side`) },
  credenza: { q: 'credenza', must: [/credenza|sideboard/i], not: not(OUTDOOR) },
  shelving: { q: 'bookcase shelving', must: [/shel(f|ves|ving)|bookcase/i], not: not(`${OUTDOOR}|bracket|accessor`) },
  plant: { q: 'planter', must: [/planter|plant pot|plant box/i] },
};

const ROUND = /\bround\b|circular|\bdiameter\b|Ø/i;
const L_SHAPED = /\bl[- ]?shaped?\b|\bcorner\b/i;

/**
 * Items whose drawn shape is the product's own: a round table is a round table. Seating drawn as
 * a circle (a lounge chair, a stool) is the drawing's symbol for it, so any product of the item
 * fits and a rounded one is only preferred.
 */
const SHAPED_ITEMS = new Set(['dining-table', 'meeting-table', 'coffee-table', 'side-table', 'plant']);
/** A product's words that suit seating drawn as a circle (a tub or rounded lounge chair). */
const ROUNDISH = /\bround(ed)?\b|circular|\btub\b|\boval\b|360/i;
const drawnRound = (trait: LineTrait): boolean => trait.shape === 'round' || trait.shape === 'circle';

/** Items the catalogue files under another name that are the same thing (a side chair is a dining chair). */
const SAME_ITEM: Record<string, string[]> = { chair: ['chair', 'dining-chair'], 'dining-chair': ['dining-chair', 'chair'] };

/** The catalogue item tags that are the line's item. */
export const itemKindsFor = (subtype: string): string[] => SAME_ITEM[subtype] ?? [subtype];

/** Words that make one right answer better than another (a two-seat sofa). */
function preferFor(row: StandaloneBoqRow): RegExp | null {
  const seats = /(\d)-Seat Sofa/.exec(row.model);
  if (seats) return new RegExp(`\\b${seats[1]}[ -]?(seat|seater|places?)\\b|${['', 'one', 'two', 'three', 'four'][Number(seats[1])] ?? '#'}[ -]?(seat|seater)`, 'i');
  if (/Large Sofa/.test(row.model)) return /\b(3|4|three|four)[ -]?(seat|seater)/i;
  return null;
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

/**
 * The brand product that is the item, or null: it has a picture, its name, categories or the
 * lead of its catalogue description ("Dining tables. …") say what the item is and nothing there
 * says otherwise, a round table's product is round and a straight line's is not L-shaped. Then
 * the best search match, a named seat count, a rounded seat for seating drawn round and checked
 * entries first, AI-suggested ones last.
 */
export function pickProduct(products: readonly CatalogueProduct[], trait: LineTrait, row: StandaloneBoqRow): CatalogueProduct | null {
  const query = trait.subtype ? PRODUCT_QUERIES[trait.subtype] : undefined;
  if (!query) return null;
  const prefer = preferFor(row);
  const roundSeat = drawnRound(trait) && !SHAPED_ITEMS.has(trait.subtype ?? '');
  let best: CatalogueProduct | null = null;
  let bestScore = -Infinity;
  const kinds = itemKindsFor(trait.subtype ?? '');
  for (const p of products) {
    if (!p.image_url || !p.product_id) continue;
    const words = { model: p.model, category: p.sub_category ?? undefined, description: p.description ?? undefined, hints: urlHints(p.official_url), itemShape: p.item_shape ?? undefined };
    // a product the catalogue tags as the item needs only the right shape (and to be for indoors); an untagged one, its own words
    const tagged = !!p.item_type && kinds.includes(p.item_type);
    if (p.item_type && !tagged) continue;
    if (!(tagged ? taggedFits(words, trait) : fits(words, query, trait))) continue;
    const description = p.description ?? '';
    const text = `${p.model} ${description}`;
    const score =
      (p.hybrid_score ?? 0) +
      (prefer?.test(text) ? 0.3 : 0) +
      (roundSeat && ROUNDISH.test(text) ? 0.2 : 0) +
      (p.verified ? 0.05 : 0) -
      (/AI Suggested/i.test(description) ? 0.2 : 0);
    if (score > bestScore) {
      best = p;
      bestScore = score;
    }
  }
  return best;
}

/**
 * A product's own words against a line's rule: the item named, nothing contrary (in its words or
 * the `hints`, such as its page address), a round table for a round one, straight for straight.
 */
function fits(p: { model: string; category?: string; description?: string; hints?: string; itemShape?: string }, query: ProductQuery, trait: LineTrait): boolean {
  const description = p.description ?? '';
  const words = `${p.model} ${p.category ?? ''} ${description.split('.')[0]}`;
  if (!query.must.every((m) => m.test(words)) || query.not?.test(`${words} ${p.hints ?? ''}`)) return false;
  return shapeFits(p, trait);
}

/** A product tagged as the line's item: for indoors, and of the drawn shape. */
function taggedFits(p: { model: string; category?: string; description?: string; hints?: string; itemShape?: string }, trait: LineTrait): boolean {
  const words = `${p.model} ${p.category ?? ''} ${(p.description ?? '').split('.')[0]} ${p.hints ?? ''}`;
  return !OUTSIDE_USE.test(words) && shapeFits(p, trait);
}

/** A round table takes a round product; a straight line no L-shaped one (by its words or the catalogue's shape tag). */
function shapeFits(p: { model: string; description?: string; itemShape?: string }, trait: LineTrait): boolean {
  const round = drawnRound(trait) && SHAPED_ITEMS.has(trait.subtype ?? '');
  if ((trait.shape === 'rect' || trait.shape === 'rectangular') && SHAPED_ITEMS.has(trait.subtype ?? '') &&
      (p.itemShape === 'round' || /\b(round|circular)\b/i.test(p.model))) return false;
  const lShaped = trait.shape === 'l-shape' || trait.subtype === 'l-sofa';
  if (round && p.itemShape !== 'round' && !ROUND.test(`${p.model} ${p.description ?? ''}`)) return false;
  if (!lShaped && (p.itemShape === 'l' || L_SHAPED.test(p.model))) return false;
  return true;
}

/**
 * True when a product (BOQ Flow's match for a line) is the line's item. BOQ Flow tags its catalogue
 * with these same item names and keeps to the drawn item: when it says it matched the item
 * (`itemFit`), only the shape and that it is not a garden or school piece are checked here. An answer without it is checked by the rules
 * `pickProduct` uses (the product's own words). Lines of a kind with no rule pass.
 */
export function productFitsLine(
  product: { model: string; category?: string; description?: string; productUrl?: string; itemShape?: string },
  trait: LineTrait | undefined,
  itemFit?: 'exact' | 'near',
): boolean {
  const query = trait?.subtype ? PRODUCT_QUERIES[trait.subtype] : undefined;
  if (!trait || !query) return true;
  if (itemFit) return taggedFits({ ...product, hints: urlHints(product.productUrl) }, trait);
  return fits({ ...product, hints: urlHints(product.productUrl) }, query, trait);
}

/** The words of a product page's address, which often say what the name does not ("…-sofa-garden-outside-steel"). */
function urlHints(url: string | null | undefined): string {
  try {
    return url ? new URL(url).pathname.replace(/[-_/.]+/g, ' ') : '';
  } catch {
    return '';
  }
}

/** Bespoke joinery: the fabrication catalogue's entry for the item's kind and shape. */
export function fabricationSkuFor(trait: LineTrait): string | null {
  const s = trait.subtype ?? '';
  const shape = trait.shape;
  if (s === 'curved-sofa') return 'FAB-BNQ-03';
  if (s === 'banquette' || s === 'booth') return shape === 'l-shape' ? 'FAB-BNQ-02' : 'FAB-BNQ-01';
  if (s === 'reception-counter') return shape === 'curved' ? 'FAB-REC-01' : shape === 'l-shape' ? 'FAB-REC-03' : 'FAB-REC-02';
  if (s === 'slat-screen' || s === 'feature-screen' || (trait.kind === 'screen' && !s)) return 'FAB-FTR-01';
  if (s === 'kitchen-counter') return 'FAB-PAN-01';
  if (s === 'island' || s === 'bar-counter') return 'FAB-TBL-03';
  if (['credenza', 'cabinet', 'storage', 'wardrobe', 'shelving'].includes(s) || trait.kind === 'storage') return 'FAB-JNY-01';
  return null;
}

/** BOQ Flow keeps the same codes as the takeoff's fit-out lines ("MEP-SAN-03 — …"). */
export function fitoutCodeOf(row: StandaloneBoqRow): string {
  return String(row.code ?? '').trim();
}

/** Its card images carry labels and a caption band under the picture: keep the picture above them. */
export const CARD_PICTURE_SHARE = 0.65;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a brand-database product id. */
export const isCatalogueId = (id: string): boolean => UUID.test(id);

/** A brand product's picture, fetched by the app (src/app/api/catalog-image/route.ts). */
export const catalogueImageUrl = (id: string): string => `/api/catalog-image?id=${encodeURIComponent(id)}`;

interface Config {
  url: string;
  key: string;
}

function config(): Config | null {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();
  return url && key ? { url, key } : null;
}

async function rest<T>(cfg: Config, path: string, init?: RequestInit): Promise<T | null> {
  try {
    const r = await fetch(`${cfg.url}/rest/v1/${path}`, {
      ...init,
      headers: { apikey: cfg.key, Authorization: `Bearer ${cfg.key}`, 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
      signal: AbortSignal.timeout(8000),
    });
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

/**
 * Fills in the brand-database id of matched products that came without one (BOQ Flow's older
 * cached matches), found by their picture's address, so their pictures load through the app.
 */
export async function resolveCatalogueIds(matches: ReadonlyMap<string, { product: { productId?: string; imageUrl?: string } }>): Promise<void> {
  const cfg = config();
  if (!cfg) return;
  const missing = [...matches.values()].filter((m) => !m.product.productId && m.product.imageUrl && !/\.supabase\.co\/storage\//i.test(m.product.imageUrl));
  const urls = [...new Set(missing.map((m) => m.product.imageUrl as string))].slice(0, 80);
  const idOf = new Map<string, string>();
  await Promise.all(
    urls.map(async (url) => {
      const rows = await rest<{ id: string }[]>(cfg, `catalog_products?select=id&image_url=eq.${encodeURIComponent(url)}&limit=1`);
      if (rows?.[0]?.id && isCatalogueId(rows[0].id)) idOf.set(url, rows[0].id);
    }),
  );
  for (const m of missing) {
    const id = idOf.get(m.product.imageUrl as string);
    if (id) m.product.productId = id;
  }
}

/**
 * The VE response can carry an older category proxy even when an exact product
 * has since acquired a model. Only look up validated product IDs in the same
 * public catalogue used by the brand picker. Never transfer a proxy's scale.
 */
export async function resolveCatalogueModels(matches: ReadonlyMap<string, { product: {
  productId?: string; modelGlbUrl?: string; modelGlbDimensionsM?: [number, number, number];
} }>): Promise<void> {
  const cfg = config();
  if (!cfg) return;
  const missing = [...matches.values()].map(m => m.product).filter(p =>
    p.productId && isCatalogueId(p.productId) && (!p.modelGlbUrl || /\/(?:api\/models|items\/commercial)\//i.test(p.modelGlbUrl)));
  const ids = [...new Set(missing.map(p => p.productId!))];
  const models = new Map<string, string>();
  for (let start = 0; start < ids.length; start += 40) {
    const batch = ids.slice(start, start + 40);
    const rows = await rest<{ id: string; model_glb_url?: string }[]>(cfg,
      `catalog_products?select=id,model_glb_url&id=in.(${batch.join(',')})`);
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const url = row?.model_glb_url;
      if (typeof url !== 'string' || !batch.includes(row.id) || !/^https:\/\/[^?#]+\.glb(?:[?#]|$)/i.test(url) ||
          /\/(?:api\/models|items\/commercial)\//i.test(url)) continue;
      models.set(row.id, url);
    }
  }
  for (const product of missing) {
    const url = models.get(product.productId!);
    if (!url) continue;
    product.modelGlbUrl = url;
    delete product.modelGlbDimensionsM;
  }
}

/** A brand of BOQ Flow's brand database and the budget tier BOQ Flow files it under. */
export interface CatalogueBrand {
  name: string;
  tier: 'budgetary' | 'mid' | 'high';
}

let brandList: Promise<CatalogueBrand[]> | null = null;

/** The brand database's verified brands, by name (for the brand pickers); empty without Supabase settings. */
export function loadCatalogueBrands(): Promise<CatalogueBrand[]> {
  const cfg = config();
  if (!cfg) return Promise.resolve([]);
  if (!brandList) {
    brandList = rest<{ name?: string; budget_tier?: string }[]>(cfg, 'catalog_brands?select=name,budget_tier&status=eq.verified&order=name.asc').then((rows) => {
      if (!rows) brandList = null; // tried again next time
      const out: CatalogueBrand[] = [];
      for (const r of rows ?? []) {
        const name = String(r.name ?? '').trim();
        if (!name || /fitout/i.test(name)) continue;
        const t = String(r.budget_tier ?? '').toLowerCase();
        out.push({ name, tier: t === 'budgetary' || t === 'high' ? t : 'mid' });
      }
      return out;
    });
  }
  return brandList;
}

const searches = new Map<string, Promise<CatalogueProduct[]>>();

/** The brand products for a search, only of the given item tags when given. */
function searchProducts(cfg: Config, q: string, kinds?: string[]): Promise<CatalogueProduct[]> {
  const key = `${q}|${kinds?.join(',') ?? ''}`;
  let job = searches.get(key);
  if (!job) {
    job = rest<CatalogueProduct[]>(cfg, 'rpc/match_products_hybrid', {
      method: 'POST',
      body: JSON.stringify({ query_text: q, match_count: 20, ...(kinds?.length ? { filter_item_types: kinds } : {}) }),
    }).then((rows) => {
      if (!rows) searches.delete(key); // a failed search is tried again next time
      return rows ?? [];
    });
    searches.set(key, job);
  }
  return job;
}

/**
 * Each line's pick from the brand database, by ref. Lines in `skip` (a BOQ Flow product is
 * already placed on them) are left out. Nothing when the app has no Supabase settings.
 */
export async function brandCatalogue(
  rows: readonly StandaloneBoqRow[],
  traits: ReadonlyMap<string, LineTrait>,
  skip: ReadonlySet<string> = new Set(),
): Promise<Map<string, CataloguePick>> {
  const out = new Map<string, CataloguePick>();
  const cfg = config();
  if (!cfg) return out;

  const fitoutRows = rows.filter((r) => r.division === 'fitout' && !skip.has(r.sn));
  const codes = [...new Set(fitoutRows.map(fitoutCodeOf).filter(Boolean))];
  const joineryRows = rows.filter((r) => r.division === 'joinery' && !skip.has(r.sn));
  const furnitureRows = rows.filter((r) => r.division === 'furniture' && !skip.has(r.sn));

  const furniture = Promise.all(
    furnitureRows.map(async (row) => {
      const trait = traits.get(row.sn);
      const query = trait?.subtype ? PRODUCT_QUERIES[trait.subtype] : undefined;
      if (!trait || !query) return;
      const prefer = trait.shape === 'round' || trait.shape === 'circle' ? `round ${query.q}` : query.q;
      // only products the catalogue tags as the drawn item
      const kinds = itemKindsFor(trait.subtype ?? '');
      const found = pickProduct(await searchProducts(cfg, prefer, kinds), trait, row) ?? (prefer !== query.q ? pickProduct(await searchProducts(cfg, query.q, kinds), trait, row) : null);
      if (!found) return;
      out.set(row.sn, {
        kind: 'product',
        brand: found.brand_name,
        model: cleanModel(found.model),
        productId: found.product_id,
        note: 'Proposed from the BOQ Flow brand catalogue by item type; confirm or replace before ordering',
      });
    }),
  );
  const [fitout, fabrication] = await Promise.all([
    codes.length
      ? rest<FitoutItem[]>(cfg, `fitout_catalog?select=code,name,image_url&code=in.(${encodeURIComponent(codes.map((c) => `"${c.replace(/"/g, '')}"`).join(','))})`)
      : Promise.resolve([] as FitoutItem[]),
    joineryRows.length
      ? rest<FabricationItem[]>(cfg, 'fabrication_catalog?select=sku_code,name,image_url,active&active=is.true')
      : Promise.resolve([] as FabricationItem[]),
  ]);

  const fitoutByCode = new Map((fitout ?? []).filter((f) => f.image_url).map((f) => [f.code, f]));
  for (const row of fitoutRows) {
    const f = fitoutByCode.get(fitoutCodeOf(row));
    if (f?.image_url) out.set(row.sn, { kind: 'reference', url: f.image_url, note: `BOQ Flow fit-out catalogue: ${f.code} ${f.name}` });
  }

  const fabBySku = new Map((fabrication ?? []).filter((f) => f.image_url).map((f) => [f.sku_code, f]));
  for (const row of joineryRows) {
    const trait = traits.get(row.sn);
    const sku = trait ? fabricationSkuFor(trait) : null;
    const f = sku ? fabBySku.get(sku) : undefined;
    if (f?.image_url) out.set(row.sn, { kind: 'reference', url: f.image_url, note: `BOQ Flow fabrication catalogue reference: ${f.sku_code} ${f.name}` });
  }

  await furniture;
  return out;
}
