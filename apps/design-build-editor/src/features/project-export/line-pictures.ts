// features/project-export/line-pictures.ts
// Each BOQ line's picture and product, from the model's pieces it counts (the tags on the
// annotated plan): the BOQ Flow product placed on them (brand, model, finishes, photo),
// else the 3D model's own view, else the piece's drawn outline. Pure here; the documents
// load and draw the pictures (and add the brand catalogue's, see brand-catalogue.ts).

import type { StandaloneBoqRow } from '../boq/geometric-takeoff';
import { itemKeys } from './annotated-plan';
import { CARD_PICTURE_SHARE, catalogueImageUrl, isCatalogueId, type LineTrait } from './brand-catalogue';

const CARD_PICTURE = /\/(fitout-v2|fabrication)\//i;

type AnyNode = Record<string, unknown>;

export interface PlacedProduct {
  id: string;
  brand?: string;
  model?: string;
  description?: string;
  imageUrl?: string;
  finishes?: StandaloneBoqRow['finishes'];
}

export type PictureSource =
  /** photo: the product placed in BOQ Flow; proposed: a brand product proposed for the line; model: the 3D model's view. */
  | { kind: 'photo' | 'proposed' | 'model'; url: string }
  /** A catalogue picture of the line's kind; `keepTop` keeps that share of a captioned card. */
  | { kind: 'reference'; url: string; keepTop?: number }
  | { kind: 'outline'; outline: [number, number][] };

const text = (v: unknown): string | undefined => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return s || undefined;
};

/** The model's pieces each BOQ line counts, by ref. */
export function piecesByRef(nodes: Record<string, unknown>, rows: readonly StandaloneBoqRow[]): Map<string, AnyNode[]> {
  const refOf = new Map<string, string>();
  for (const row of rows) for (const k of row.tagKeys ?? []) if (!refOf.has(k)) refOf.set(k, row.sn);
  const out = new Map<string, AnyNode[]>();
  for (const n of Object.values(nodes ?? {})) {
    if (!n || typeof n !== 'object') continue;
    const node = n as AnyNode;
    const meta = node.metadata && typeof node.metadata === 'object' ? (node.metadata as AnyNode) : null;
    if (node.type !== 'item' || meta?.source !== 'plan-furniture') continue;
    const sn = itemKeys(meta).map((k) => refOf.get(k)).find(Boolean);
    if (!sn) continue;
    const list = out.get(sn) ?? [];
    list.push(node);
    out.set(sn, list);
  }
  return out;
}

function finishesOf(raw: unknown): StandaloneBoqRow['finishes'] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .filter((f): f is AnyNode => Boolean(f && typeof f === 'object'))
    .map((f) => ({
      role: text(f.role) ?? 'Finish',
      code: text(f.code) ?? text(f.name) ?? '',
      name: text(f.name) ?? '',
      hex: typeof f.hex === 'string' && /^#[0-9a-f]{6}$/i.test(f.hex) ? f.hex : '#94A3B8',
    }))
    .filter((f) => f.code || f.name);
  return list.length ? list : undefined;
}

/** The BOQ Flow product placed on a line's pieces: the one on at least half of them. */
export function placedProduct(pieces: readonly AnyNode[]): PlacedProduct | null {
  const byId = new Map<string, { product: AnyNode; count: number }>();
  for (const p of pieces) {
    const meta = p.metadata && typeof p.metadata === 'object' ? (p.metadata as AnyNode) : null;
    const product = meta?.product && typeof meta.product === 'object' ? (meta.product as AnyNode) : null;
    const id = text(product?.id);
    if (!product || !id) continue;
    const entry = byId.get(id) ?? { product, count: 0 };
    entry.count++;
    byId.set(id, entry);
  }
  const best = [...byId.entries()].sort((a, b) => b[1].count - a[1].count)[0];
  if (!best || best[1].count * 2 < pieces.length) return null;
  const p = best[1].product;
  const imageUrl = text(p.imageUrl);
  return {
    id: best[0],
    brand: text(p.brand),
    model: text(p.model),
    description: text(p.description),
    imageUrl: imageUrl && /^(https:\/\/|data:image\/)/i.test(imageUrl) ? imageUrl : undefined,
    finishes: finishesOf(p.finishes),
  };
}

/** A piece built from its drawn outline: the outline around its centre, in metres. */
function outlineOf(node: AnyNode): [number, number][] | null {
  const meta = node.metadata && typeof node.metadata === 'object' ? (node.metadata as AnyNode) : null;
  const spec = meta?.geometrySpec && typeof meta.geometrySpec === 'object' ? (meta.geometrySpec as AnyNode) : null;
  const raw = Array.isArray(spec?.outlineM) ? (spec!.outlineM as unknown[]) : [];
  const pts = raw
    .map((q) => (q && typeof q === 'object' ? [Number((q as AnyNode).x), Number((q as AnyNode).y)] : [NaN, NaN]))
    .filter((q): q is [number, number] => Number.isFinite(q[0]) && Number.isFinite(q[1]));
  if (pts.length < 3) return null;
  const c = spec?.centerM && typeof spec.centerM === 'object' ? (spec.centerM as AnyNode) : null;
  const cx = Number.isFinite(Number(c?.x)) ? Number(c?.x) : pts.reduce((s, q) => s + q[0], 0) / pts.length;
  const cy = Number.isFinite(Number(c?.y)) ? Number(c?.y) : pts.reduce((s, q) => s + q[1], 0) / pts.length;
  return pts.map(([x, y]) => [x - cx, y - cy]);
}

/** A round table drawn from above: catalogue tables are square-cornered, so their view would mislead. */
function roundTableOutline(node: AnyNode): [number, number][] | null {
  const meta = node.metadata && typeof node.metadata === 'object' ? (node.metadata as AnyNode) : null;
  if (!meta || (meta.shape !== 'round' && meta.shape !== 'circle')) return null;
  const kind = String(meta.kind ?? '');
  const subtype = String(meta.subtype ?? '');
  if (kind !== 'table' && kind !== 'side-table' && !/table/.test(subtype)) return null;
  const size = Array.isArray(meta.sizeM) ? (meta.sizeM as unknown[]) : [];
  const rx = Number(size[0]) / 2;
  const ry = Number(size[1] ?? size[0]) / 2;
  if (!(rx > 0) || !(ry > 0)) return null;
  return Array.from({ length: 48 }, (_, i): [number, number] => {
    const a = (i / 48) * Math.PI * 2;
    return [rx * Math.cos(a), ry * Math.sin(a)];
  });
}

/** Where a line's picture can come from, best first: the product's photo, the model's view, the outline. */
export function pictureSources(pieces: readonly AnyNode[], product: PlacedProduct | null): PictureSource[] {
  const out: PictureSource[] = [];
  // A brand-database product: its picture through the app first (most brand sites do not let a page read their images).
  if (product && isCatalogueId(product.id)) out.push({ kind: 'photo', url: catalogueImageUrl(product.id) });
  // BOQ Flow's fit-out and fabrication cards carry labels and a caption under the picture.
  if (product?.imageUrl && CARD_PICTURE.test(product.imageUrl)) out.push({ kind: 'reference', url: product.imageUrl, keepTop: CARD_PICTURE_SHARE });
  else if (product?.imageUrl) out.push({ kind: 'photo', url: product.imageUrl });
  const round = pieces.map(roundTableOutline).find(Boolean);
  if (round) out.push({ kind: 'outline', outline: round });
  for (const p of pieces) {
    const thumb = text((p.asset as AnyNode | undefined)?.thumbnail);
    // Catalogue models carry a picture of themselves; built pieces only a placeholder (data:).
    if (thumb && /^https:\/\//i.test(thumb)) {
      out.push({ kind: 'model', url: thumb });
      break;
    }
  }
  for (const p of pieces) {
    const outline = outlineOf(p);
    if (outline) {
      out.push({ kind: 'outline', outline });
      break;
    }
  }
  return out;
}

/** What a line counts: its first piece's kind, subtype, shape and measured size. */
function traitOf(pieces: readonly AnyNode[]): LineTrait | null {
  const meta = pieces[0]?.metadata && typeof pieces[0].metadata === 'object' ? (pieces[0].metadata as AnyNode) : null;
  if (!meta) return null;
  const size = Array.isArray(meta.sizeM) ? (meta.sizeM as unknown[]) : [];
  return {
    kind: String(meta.kind ?? ''),
    ...(typeof meta.subtype === 'string' && meta.subtype ? { subtype: meta.subtype } : {}),
    shape: String(meta.shape ?? 'rect'),
    widthM: Number(size[0]) || 0,
    depthM: Number(size[1]) || 0,
  };
}

/** The lines with the brand, model and finishes of the product placed on them, and where each line's picture comes from. */
export function linesWithProducts(
  nodes: Record<string, unknown>,
  rows: readonly StandaloneBoqRow[],
): {
  rows: StandaloneBoqRow[];
  pictures: Map<string, PictureSource[]>;
  products: Map<string, PlacedProduct>;
  traits: Map<string, LineTrait>;
} {
  const pieces = piecesByRef(nodes, rows);
  const pictures = new Map<string, PictureSource[]>();
  const products = new Map<string, PlacedProduct>();
  const traits = new Map<string, LineTrait>();
  const out = rows.map((row) => {
    const list = pieces.get(row.sn) ?? [];
    const trait = traitOf(list);
    if (trait) traits.set(row.sn, trait);
    const product = placedProduct(list);
    pictures.set(row.sn, pictureSources(list, product));
    if (!product) return row;
    products.set(row.sn, product);
    return {
      ...row,
      brand: product.brand || row.brand,
      model: product.model || row.model,
      finishes: product.finishes ?? row.finishes,
    };
  });
  return { rows: out, pictures, products, traits };
}
