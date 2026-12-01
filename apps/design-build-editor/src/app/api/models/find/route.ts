// GET ?subtype=desk : a free (CC0) model for a piece name, from Poly Haven. See free-models.ts.
import { NextRequest, NextResponse } from 'next/server';
import { FREE_MODEL_TERMS, pickFreeModel, type FreeModel, type FreeModelCandidate } from '@/features/furniture/free-models';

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
