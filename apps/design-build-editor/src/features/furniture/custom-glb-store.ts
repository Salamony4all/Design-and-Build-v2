// features/furniture/custom-glb-store.ts
// Client-side Supabase Storage + Postgres bridge for the "Upload GLB" workflow.
// Allows signed-in users to enrich the shared 3D GLB library (`furniture-glb` bucket +
// `public.custom_glb_models` table) and optionally link uploaded GLBs onto existing
// `catalog_products` brand items so Design & Build + BOQ Flow v2 both render them live.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { authClient, authConfigured, currentUser } from '../auth/auth-session';
import { registerManagedGlbBlob } from './plan-furniture';
import type { MatchProduct } from './match-products';
import type { PlanPieceLike } from './pascal-catalog-map';
import {
  resolveCustomGlbForPiece as resolveCustomGlbFromPool,
  type WorkspaceLibraryCategory,
  type WorkspaceLibraryItem,
} from './workspace-library-catalog';

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_KEY = (
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  ''
).trim();

const BUCKET = 'furniture-glb';
const MAX_GLB_BYTES = 25 * 1024 * 1024; // 25 MB (matches bucket limit)
const GLB_MAGIC_LE = 0x46546c67; // 'glTF'

export interface InspectedGlbResult {
  fileBytes: number;
  dimensionsM: [number, number, number];
  meshCount: number;
  thumbnailDataUrl: string | null;
  thumbnailBlob: Blob | null;
}

export interface CatalogProductLinkCandidate {
  id: string;
  brand: string;
  model: string;
  itemType: string | null;
}

export interface UploadCustomGlbInput {
  family?: string;
  file: File;
  name: string;
  brand: string;
  category: WorkspaceLibraryCategory;
  subtype?: string;
  seats?: number;
  dimensionsM: [number, number, number];
  tags?: string[];
  summary?: string;
  thumbnailBlob?: Blob | null;
  thumbnailDataUrl?: string | null;
  catalogProductId?: string | null;
}

interface CustomGlbRow {
  id: string;
  slug: string;
  name: string;
  short_label: string;
  brand: string;
  category: string;
  kind: string;
  subtype: string;
  width_m: number;
  height_m: number;
  depth_m: number;
  seats: number | null;
  summary: string;
  tags: string[] | null;
  glb_url: string;
  thumbnail_url: string | null;
  catalog_product_id?: string | null;
}

const VALID_CATEGORIES = new Set<WorkspaceLibraryCategory>([
  'narbutas',
  'workstations',
  'meeting',
  'cubicles',
  'beddings',
  'lounges',
  'retail',
  'kiosks',
  'support',
  'custom',
]);

let cachedCustomModels: WorkspaceLibraryItem[] = [];
const localSessionModels: WorkspaceLibraryItem[] = [];
const listeners = new Set<(items: WorkspaceLibraryItem[]) => void>();

function notifyListeners() {
  const merged = mergeCustomLists(cachedCustomModels, localSessionModels);
  for (const fn of listeners) {
    try {
      fn(merged);
    } catch {
      /* isolate subscriber errors */
    }
  }
}

function mergeCustomLists(
  remote: readonly WorkspaceLibraryItem[],
  local: readonly WorkspaceLibraryItem[],
): WorkspaceLibraryItem[] {
  const seen = new Set<string>();
  const out: WorkspaceLibraryItem[] = [];
  for (const item of [...local, ...remote]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function getCachedCustomGlbModels(): WorkspaceLibraryItem[] {
  return mergeCustomLists(cachedCustomModels, localSessionModels);
}

export function onCustomGlbModelsChange(fn: (items: WorkspaceLibraryItem[]) => void): () => void {
  listeners.add(fn);
  fn(getCachedCustomGlbModels());
  return () => {
    listeners.delete(fn);
  };
}

function rowToLibraryItem(row: CustomGlbRow): WorkspaceLibraryItem {
  const cat = VALID_CATEGORIES.has(row.category as WorkspaceLibraryCategory)
    ? (row.category as WorkspaceLibraryCategory)
    : 'custom';
  const w = Math.max(0.15, Number(row.width_m) || 1.0);
  const h = Math.max(0.15, Number(row.height_m) || 0.9);
  const d = Math.max(0.15, Number(row.depth_m) || 0.8);
  const tags = Array.isArray(row.tags) ? row.tags.filter(Boolean) : [];
  if (row.brand && !tags.some((t) => t.toLowerCase() === row.brand.toLowerCase())) {
    tags.push(row.brand.toLowerCase());
  }
  return {
    id: `db-glb-${row.slug}`,
    customModelId: row.id,
    family: tags.find(t => t.startsWith('family:'))?.slice(7),
    ...(row.catalog_product_id ? { catalogProductId: row.catalog_product_id } : {}),
    name: row.name,
    shortLabel: row.short_label || row.name.slice(0, 26),
    category: cat,
    brand: row.brand || 'Custom',
    kind: row.kind || 'furniture',
    subtype: row.subtype || 'custom',
    dimensionsM: [
      Math.round(w * 1000) / 1000,
      Math.round(h * 1000) / 1000,
      Math.round(d * 1000) / 1000,
    ],
    ...(row.seats && row.seats > 0 ? { seats: row.seats } : {}),
    summary: row.summary || `${row.brand || 'Custom'} 3D GLB model uploaded to shared library.`,
    directGlbUrl: row.glb_url,
    ...(row.thumbnail_url ? { directThumbUrl: row.thumbnail_url } : {}),
    tags: [...new Set(['uploaded', 'glb', ...tags])],
  };
}

/** Validates a `.glb` file binary header and auto-measures its 3D bounding box + preview snapshot. */
export async function inspectGlbFile(file: File): Promise<InspectedGlbResult> {
  if (!file) throw new Error('No file selected.');
  if (file.size < 28) throw new Error('File is too small to be a valid GLB model.');
  if (file.size > MAX_GLB_BYTES) {
    throw new Error(`GLB exceeds 25 MB limit (${(file.size / 1024 / 1024).toFixed(1)} MB).`);
  }
  const buf = await file.arrayBuffer();
  const view = new DataView(buf);
  if (view.getUint32(0, true) !== GLB_MAGIC_LE) {
    throw new Error('Invalid GLB file — binary header must start with "glTF". Export as binary .glb.');
  }

  let dimensionsM: [number, number, number] = [1.2, 0.9, 0.8];
  let meshCount = 0;
  let thumbnailDataUrl: string | null = null;
  let thumbnailBlob: Blob | null = null;

  try {
    const manager = new THREE.LoadingManager();
    manager.setURLModifier(url => {
      if (!/^(blob:|data:)/i.test(url)) throw Error('GLB must embed all linked files.');
      return url;
    });
    const loader = new GLTFLoader(manager);
    const gltf = await loader.parseAsync(buf, '');
    const root = gltf.scene || gltf.scenes?.[0];
    if (root) {
      root.updateMatrixWorld(true);
      root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) meshCount++;
      });
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      if (Number.isFinite(size.x) && size.x > 0.01 && size.y > 0.01 && size.z > 0.01) {
        // Auto-convert millimeter-exported GLBs (> 25 units) gracefully into meters for display
        const maxDim = Math.max(size.x, size.y, size.z);
        const unitScale = maxDim > 25 ? 0.001 : 1;
        dimensionsM = [
          Math.max(0.15, Math.round(size.x * unitScale * 1000) / 1000),
          Math.max(0.15, Math.round(size.y * unitScale * 1000) / 1000),
          Math.max(0.15, Math.round(size.z * unitScale * 1000) / 1000),
        ];
      }

      // Render a crisp 192×192 offscreen studio thumbnail when browser WebGL is available
      if (typeof document !== 'undefined') {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 192;
          canvas.height = 192;
          const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
          renderer.setSize(192, 192, false);
          renderer.setClearColor(0xf1f5f9, 1);
          const scene = new THREE.Scene();
          scene.add(new THREE.AmbientLight(0xffffff, 1.35));
          const key = new THREE.DirectionalLight(0xfff7ed, 1.45);
          key.position.set(4, 6, 5);
          scene.add(key);
          const fill = new THREE.DirectionalLight(0xdbeafe, 0.65);
          fill.position.set(-4, 3, -3);
          scene.add(fill);

          const center = box.getCenter(new THREE.Vector3());
          const radius = Math.max(0.2, box.getBoundingSphere(new THREE.Sphere()).radius);
          const pivot = new THREE.Group();
          root.position.sub(center);
          pivot.add(root);
          scene.add(pivot);

          const camera = new THREE.PerspectiveCamera(35, 1, 0.01, radius * 20);
          const dist = radius * 2.65;
          camera.position.set(dist * 0.72, dist * 0.52, dist * 0.85);
          camera.lookAt(0, 0, 0);
          renderer.render(scene, camera);

          thumbnailDataUrl = canvas.toDataURL('image/png');
          thumbnailBlob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob((b) => resolve(b), 'image/png'),
          );
          renderer.dispose();
        } catch {
          // Non-fatal: SVG fallback icon will be used
        }
      }
    }
  } catch {
    throw Error('Cannot read GLB geometry. Please export a self-contained model.');
  }

  if (!meshCount) throw Error('No mesh geometry found.');
  return {
    fileBytes: file.size,
    dimensionsM,
    meshCount,
    thumbnailDataUrl,
    thumbnailBlob,
  };
}

let fetchedOnce = false;
let inflightFetch: Promise<WorkspaceLibraryItem[]> | null = null;

/** Fetches all shared custom/brand GLB models saved in Supabase (`public.custom_glb_models`). */
export async function fetchCustomGlbModels(): Promise<WorkspaceLibraryItem[]> {
  if (!SUPABASE_URL || !SUPABASE_KEY) return getCachedCustomGlbModels();
  if (inflightFetch) return inflightFetch;
  inflightFetch = (async () => {
    try {
      const res = await fetch(
        `${SUPABASE_URL}/rest/v1/custom_glb_models?select=id,slug,name,short_label,brand,category,kind,subtype,width_m,height_m,depth_m,seats,summary,tags,glb_url,thumbnail_url,catalog_product_id&order=created_at.desc,slug.asc&limit=1000`,
        {
          headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${SUPABASE_KEY}`,
          },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!res.ok) return getCachedCustomGlbModels();
      const rows = (await res.json()) as CustomGlbRow[];
      if (Array.isArray(rows)) {
        cachedCustomModels = rows.map(rowToLibraryItem);
        fetchedOnce = true;
        notifyListeners();
      }
    } catch {
      // Network offline — return existing cache
    } finally {
      inflightFetch = null;
    }
    return getCachedCustomGlbModels();
  })();
  return inflightFetch;
}

/**
 * Ensures `public.custom_glb_models` is hydrated at least once (with a fast timeout so PDF
 * extraction is never delayed when offline or when Supabase is unconfigured).
 */
export async function ensureCustomGlbModelsLoaded(timeoutMs = 2200): Promise<WorkspaceLibraryItem[]> {
  if (fetchedOnce || !SUPABASE_URL || !SUPABASE_KEY) return getCachedCustomGlbModels();
  return Promise.race([
    fetchCustomGlbModels(),
    new Promise<WorkspaceLibraryItem[]>((resolve) =>
      setTimeout(() => resolve(getCachedCustomGlbModels()), timeoutMs),
    ),
  ]);
}

/**
 * Resolves the highest-priority user-uploaded / Supabase-backed `.glb` model for an extracted
 * floor-plan piece (and optional BOQ matched product), defaulting to the hydrated store cache.
 */
export function resolveCustomGlbForPiece(
  piece: PlanPieceLike & { room?: string; label?: string },
  product?: MatchProduct,
  candidates?: readonly WorkspaceLibraryItem[],
): WorkspaceLibraryItem | null {
  return resolveCustomGlbFromPool(piece, product, candidates ?? getCachedCustomGlbModels());
}

const DEFAULT_BRANDS = [
  'NARBUTAS',
  'M&W',
  'Ottimo Furniture',
  'Arper',
  'B&T Design',
  'Teknion ME',
  'Nurus',
  'Rim',
  'HADID',
  'FREZZA',
  'Ofifran',
  'Sedus Stoll',
  'Dauphin',
  'Raha',
  'Cloud Nine by Raha',
  'Danube Home',
  'Home Centre',
  'Custom',
];

let cachedBrands: string[] | null = null;

/** Fetches the real brand list from Supabase `catalog_brands` for the Upload GLB dropdown. */
export async function fetchAvailableBrandNames(): Promise<string[]> {
  if (cachedBrands) return cachedBrands;
  if (!SUPABASE_URL || !SUPABASE_KEY) return DEFAULT_BRANDS;
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/catalog_brands?select=name&order=name.asc&limit=100`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
        },
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (res.ok) {
      const rows = (await res.json()) as Array<{ name?: string }>;
      const names = rows
        .map((r) => String(r?.name ?? '').trim())
        .filter(Boolean);
      if (names.length > 0) {
        const merged = [...new Set([...names, 'Custom'])];
        cachedBrands = merged;
        return merged;
      }
    }
  } catch {
    // Fallback to curated default brand list
  }
  return DEFAULT_BRANDS;
}

/** Searches `catalog_products` so an uploaded GLB can optionally enrich an existing BOQ v2 brand model. */
export async function searchCatalogProductsForLinking(
  brand: string,
  query: string,
): Promise<CatalogProductLinkCandidate[]> {
  const q = query.trim();
  if (!SUPABASE_URL || !SUPABASE_KEY || q.length < 2) return [];
  try {
    const cleanQ = q.replace(/[%*,()]/g, ' ').trim();
    const url = `${SUPABASE_URL}/rest/v1/catalog_products?select=id,model,item_type,catalog_brands!inner(name)&model=ilike.*${encodeURIComponent(cleanQ)}*${
      brand && brand !== 'Custom' ? `&catalog_brands.name=eq.${encodeURIComponent(brand)}` : ''
    }&limit=12`;
    const res = await fetch(url, {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return [];
    const rows = (await res.json()) as Array<{
      id: string;
      model: string;
      item_type?: string | null;
      catalog_brands?: { name?: string } | Array<{ name?: string }>;
    }>;
    return rows.map((r) => {
      const bName = Array.isArray(r.catalog_brands)
        ? r.catalog_brands[0]?.name
        : r.catalog_brands?.name;
      return {
        id: r.id,
        brand: bName || brand || 'Brand',
        model: r.model,
        itemType: r.item_type ?? null,
      };
    });
  } catch {
    return [];
  }
}

function slugify(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'model'
  );
}

/**
 * Uploads a validated `.glb` model (+ optional preview thumbnail) to Supabase Storage (`furniture-glb`)
 * and persists it into `public.custom_glb_models` (plus optionally links it to `catalog_products`).
 * When the user is not signed in, registers the GLB locally for instant scene placement and marks `persisted: false`.
 */
export async function uploadCustomGlbModel(
  input: UploadCustomGlbInput,
): Promise<{ item: WorkspaceLibraryItem; persisted: boolean; linkedCatalogProduct: boolean }> {
  const cleanName = input.name.trim() || input.file.name.replace(/\.glb$/i, '') || 'Uploaded 3D Model';
  const shortLabel = cleanName.slice(0, 26);
  const brand = input.brand.trim() || 'Custom';
  const family = input.family?.trim().slice(0,80);
  const slug = [slugify(brand),slugify(family || input.category),slugify(cleanName),crypto.randomUUID()].join('-');
  const [w, h, d] = input.dimensionsM;
  const baseTags = [
    brand.toLowerCase(),
    ...(family ? ['family:' + family] : []),
    input.category,
    ...(input.subtype ? [input.subtype.toLowerCase()] : []),
    ...(input.tags ?? []),
  ].filter(Boolean);

  // If Supabase auth is configured & user is signed in, persist cleanly to Supabase Storage + DB
  if (authConfigured()) {
    try {
      const sb = await authClient();
      const { data: sessionData } = await sb.auth.getSession();
      const user = sessionData?.session?.user ?? currentUser();
      if (user) {
        const glbPath = `models/${slug}.glb`;
        const { error: upErr } = await sb.storage.from(BUCKET).upload(glbPath, input.file, {
          contentType: 'model/gltf-binary',
          cacheControl: '31536000',
          upsert: false,
        });
        if (upErr) throw new Error(`Storage upload failed: ${upErr.message}`);

        const { data: pubGlb } = sb.storage.from(BUCKET).getPublicUrl(glbPath);
        const glbUrl = pubGlb.publicUrl;

        let thumbUrl: string | null = null;
        if (input.thumbnailBlob) {
          const thumbPath = `thumbs/${slug}.png`;
          const { error: thumbErr } = await sb.storage.from(BUCKET).upload(thumbPath, input.thumbnailBlob, {
            contentType: 'image/png',
            cacheControl: '31536000',
            upsert: false,
          });
          if (!thumbErr) {
            thumbUrl = sb.storage.from(BUCKET).getPublicUrl(thumbPath).data.publicUrl;
          }
        }

        const { data: inserted, error: insErr } = await sb
          .from('custom_glb_models')
          .insert({
            slug,
            name: cleanName,
            short_label: shortLabel,
            brand,
            category: input.category,
            kind: 'furniture',
            subtype: input.subtype?.trim() || input.category,
            width_m: w,
            height_m: h,
            depth_m: d,
            seats: input.seats && input.seats > 0 ? Math.round(input.seats) : null,
            summary: input.summary?.trim() || `${brand} 3D GLB model (${w.toFixed(2)}×${d.toFixed(2)}×${h.toFixed(2)} m).`,
            tags: [...new Set(baseTags)],
            glb_url: glbUrl,
            thumbnail_url: thumbUrl,
            file_bytes: input.file.size,
            catalog_product_id: input.catalogProductId || null,
            uploaded_by: user.id,
          })
          .select('id,slug,name,short_label,brand,category,kind,subtype,width_m,height_m,depth_m,seats,summary,tags,glb_url,thumbnail_url,catalog_product_id')
          .single();

        if (insErr || !inserted) {
          await sb.storage.from(BUCKET).remove([glbPath, ...(thumbUrl ? ['thumbs/' + slug + '.png'] : [])]);
          throw new Error(`DB save failed: ${insErr?.message || 'unknown error'}`);
        }

        let linkedCatalogProduct = false;
        if (input.catalogProductId) {
          const { error: rpcErr } = await sb.rpc('link_custom_glb_to_catalog_product', {
            p_product_id: input.catalogProductId,
            p_glb_url: glbUrl,
          });
          linkedCatalogProduct = !rpcErr;
        }

        const item = rowToLibraryItem(inserted as CustomGlbRow);
        cachedCustomModels = [item, ...cachedCustomModels.filter((m) => m.id !== item.id)];
        notifyListeners();
        return { item, persisted: true, linkedCatalogProduct };
      }
    } catch (err) {
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  // Signed-out fallback: register locally in browser memory so user can still place immediately
  const rawBytes = await input.file.arrayBuffer();
  const blobUrl = registerManagedGlbBlob(rawBytes);
  const localItem: WorkspaceLibraryItem = {
    id: `local-glb-${slug}`,
    family,
    ...(input.catalogProductId ? { catalogProductId: input.catalogProductId } : {}),
    name: cleanName,
    shortLabel,
    category: input.category,
    brand,
    kind: 'furniture',
    subtype: input.subtype?.trim() || input.category,
    dimensionsM: [w, h, d],
    ...(input.seats && input.seats > 0 ? { seats: Math.round(input.seats) } : {}),
    summary: input.summary?.trim() || `${brand} local session GLB (sign in to persist to shared DB).`,
    directGlbUrl: blobUrl,
    ...(input.thumbnailDataUrl ? { directThumbUrl: input.thumbnailDataUrl } : {}),
    tags: [...new Set(['uploaded', 'glb', 'local', ...baseTags])],
  };
  localSessionModels.unshift(localItem);
  notifyListeners();
  return { item: localItem, persisted: false, linkedCatalogProduct: false };
}
