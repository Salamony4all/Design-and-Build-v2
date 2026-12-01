// GET: a Poly Haven model packaged as a self-contained binary GLB (`model/gltf-binary`)
// by default (or legacy `?format=gltf` JSON via `shapeOnlyGltf`).
import { NextRequest, NextResponse } from 'next/server';
import { packShapeOnlyGlb, shapeOnlyGltf } from '@/features/furniture/free-models';

export const runtime = 'nodejs';

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const isGlbReq = /\.glb$/i.test(id);
  const cleanId = id.replace(/\.glb$/i, '');
  if (!/^[A-Za-z0-9_-]{2,80}$/.test(cleanId)) return NextResponse.json({ error: 'bad id' }, { status: 400 });
  try {
    const files = await (await fetch(`https://api.polyhaven.com/files/${cleanId}`, { signal: AbortSignal.timeout(15_000) })).json();
    const url: string | undefined = files?.gltf?.['1k']?.gltf?.url;
    if (!url || !/^https:\/\/dl\.polyhaven\.org\//.test(url)) return NextResponse.json({ error: 'no glTF for this model' }, { status: 404 });
    const gltf = await (await fetch(url, { signal: AbortSignal.timeout(15_000) })).json();
    if (!isGlbReq && req.nextUrl.searchParams.get('format') === 'gltf') {
      return new NextResponse(JSON.stringify(shapeOnlyGltf(gltf, url)), {
        headers: {
          'content-type': 'model/gltf+json',
          'access-control-allow-origin': '*',
          'cache-control': 'public, max-age=86400, s-maxage=604800',
        },
      });
    }
    const rawUri = gltf?.buffers?.[0]?.uri;
    const binUrl = rawUri ? new URL(String(rawUri), url).toString() : '';
    if (!/^https:\/\/dl\.polyhaven\.org\//.test(binUrl)) {
      return NextResponse.json({ error: 'no external Poly Haven buffer for GLB pack' }, { status: 404 });
    }
    const binRes = await fetch(binUrl, { signal: AbortSignal.timeout(20_000) });
    if (!binRes.ok) return NextResponse.json({ error: `buffer fetch ${binRes.status}` }, { status: 502 });
    const binBytes = new Uint8Array(await binRes.arrayBuffer());
    const glb = packShapeOnlyGlb(gltf, binBytes);
    return new NextResponse(Buffer.from(glb), {
      headers: {
        'content-type': 'model/gltf-binary',
        'access-control-allow-origin': '*',
        'cache-control': 'public, max-age=86400, s-maxage=604800',
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
