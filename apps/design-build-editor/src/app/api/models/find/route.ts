// GET ?subtype=desk : resolves from the curated commercial CC-BY-4.0 GLB library first,
// falling back to Poly Haven CC0 only when no commercial asset exists for the subtype.
import { NextRequest, NextResponse } from 'next/server';
import { FREE_MODEL_TERMS, pickFreeModel, type FreeModel, type FreeModelCandidate } from '@/features/furniture/free-models';
import { pickCommercialGlbEntry, resolveCommercialAssetUrl } from '@/features/furniture/commercial-glb-catalog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const API = 'https://api.polyhaven.com';
const DAY = 24 * 3600_000;
let listCache: { at: number; list: FreeModelCandidate[] } | null = null;
const found = new Map<string, { at: number; model: FreeModel | null }>();

async function getJson(url: string): Promise<any> {
  const r = await fetch(url, { headers: { 'user-agent': 'DesignBuild/1.0 (+https://design-and-build-v2.vercel.app)' }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.json();
}

async function modelList(): Promise<FreeModelCandidate[]> {
  if (listCache && Date.now() - listCache.at < DAY) return listCache.list;
  const all = await getJson(`${API}/assets?t=models`);
  const list = Object.entries(all as Record<string, any>).map(([id, a]) => ({ id, name: String(a?.name ?? id), categories: a?.categories ?? [], tags: a?.tags ?? [] }));
  listCache = { at: Date.now(), list };
  return list;
}

export async function GET(req: NextRequest) {
  const subtype = String(req.nextUrl.searchParams.get('subtype') ?? '');
  const shape = String(req.nextUrl.searchParams.get('shape') ?? 'rectangular');
  const room = req.nextUrl.searchParams.get('room') || undefined;

  // 1. Instant zero-latency commercial PBR catalog hit
  const commercial = pickCommercialGlbEntry({
    kind: 'furniture',
    subtype,
    shape,
    widthM: 1.4,
    depthM: 0.8,
    angle: 0,
    ...(room ? { room } : {}),
  });
  if (commercial) {
    const model: FreeModel = {
      provider: commercial.sourceProvider,
      id: commercial.slug,
      name: commercial.name,
      license: commercial.license,
      authors: [commercial.attribution],
      pageUrl: commercial.sourceUrl,
      src: resolveCommercialAssetUrl(commercial.src, commercial.cdnSrc, req.nextUrl.origin),
      dimensionsM: commercial.dimensionsM,
    };
    return NextResponse.json({ model });
  }

  if (!FREE_MODEL_TERMS[subtype]) return NextResponse.json({ model: null, reason: 'no search words for this piece' });
  const hit = found.get(subtype);
  if (hit && Date.now() - hit.at < DAY) return NextResponse.json({ model: hit.model });
  try {
    const pick = pickFreeModel(await modelList(), subtype);
    let model: FreeModel | null = null;
    if (pick) {
      const info = await getJson(`${API}/info/${encodeURIComponent(pick.id)}`);
      const dims = Array.isArray(info?.dimensions) ? info.dimensions.map((v: number) => Number(v) / 1000) : null;
      if (dims && dims.length === 3 && dims.every((v: number) => v > 0.05 && v < 6)) {
        // Poly Haven gives Blender's x (width), y (depth), z (height); the viewer wants [w, h, d]
        model = {
          provider: 'Poly Haven',
          id: pick.id,
          name: pick.name,
          license: 'CC0',
          authors: Object.keys(info?.authors ?? {}),
          pageUrl: `https://polyhaven.com/a/${pick.id}`,
          // absolute: the viewer sends relative model paths to the Pascal CDN
          src: `${req.nextUrl.origin}/api/models/polyhaven/${encodeURIComponent(pick.id)}.glb`,
          dimensionsM: [dims[0], dims[2], dims[1]],
        };
      }
    }
    found.set(subtype, { at: Date.now(), model });
    return NextResponse.json({ model });
  } catch (e) {
    return NextResponse.json({ model: null, reason: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
