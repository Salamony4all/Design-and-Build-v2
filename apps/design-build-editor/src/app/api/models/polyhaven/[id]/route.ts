// GET: a Poly Haven model's glTF with its shape only (free-models.ts shapeOnlyGltf); its
// geometry buffer is fetched by the viewer straight from Poly Haven's CDN.
import { NextRequest, NextResponse } from 'next/server';
import { shapeOnlyGltf } from '@/features/furniture/free-models';

export const runtime = 'nodejs';

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!/^[A-Za-z0-9_-]{2,80}$/.test(id)) return NextResponse.json({ error: 'bad id' }, { status: 400 });
  try {
    const files = await (await fetch(`https://api.polyhaven.com/files/${id}`, { signal: AbortSignal.timeout(15_000) })).json();
    const url: string | undefined = files?.gltf?.['1k']?.gltf?.url;
    if (!url || !/^https:\/\/dl\.polyhaven\.org\//.test(url)) return NextResponse.json({ error: 'no glTF for this model' }, { status: 404 });
    const gltf = await (await fetch(url, { signal: AbortSignal.timeout(15_000) })).json();
    return new NextResponse(JSON.stringify(shapeOnlyGltf(gltf, url)), {
      headers: { 'content-type': 'model/gltf+json', 'cache-control': 'public, max-age=86400, s-maxage=604800' },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
