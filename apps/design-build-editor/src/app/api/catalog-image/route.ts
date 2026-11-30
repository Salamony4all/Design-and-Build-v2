// GET ?id=<catalog product id>: the picture of a BOQ Flow brand product, served from this
// app so the export documents can draw it (most brand pictures live on the brands' own sites,
// which do not let other sites read them). The address comes from the brand database, never
// from the request; only plain raster pictures are passed on.
import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BYTES = 4 * 1024 * 1024;
const RASTER = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);

/** Public web addresses only: no local or private hosts, even after a redirect. */
function publicUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') ||
      /^(0|10|127)\./.test(h) || /^169\.254\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
      h === '::1' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h)
    ) return null;
    return u;
  } catch {
    return null;
  }
}

/** The body, read up to the size limit (null past it). */
async function readCapped(r: Response): Promise<ArrayBuffer | null> {
  if (!r.body) return null;
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  if (!size) return null;
  const buffer = new ArrayBuffer(size);
  const out = new Uint8Array(buffer);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return buffer;
}

async function fetchPicture(start: URL): Promise<{ body: ArrayBuffer; type: string } | null> {
  let url: URL | null = start;
  for (let hop = 0; url && hop < 4; hop++) {
    const r: Response = await fetch(url, {
      redirect: 'manual',
      headers: { accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8', 'user-agent': 'Mozilla/5.0 (compatible; DesignBuildExport/1.0)' },
      signal: AbortSignal.timeout(10_000),
    });
    if (r.status >= 300 && r.status < 400) {
      url = publicUrl(new URL(r.headers.get('location') || '', url).toString());
      continue;
    }
    const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!r.ok || !RASTER.has(type) || Number(r.headers.get('content-length') || 0) > MAX_BYTES) {
      await r.body?.cancel().catch(() => {});
      return null;
    }
    const body = await readCapped(r);
    return body ? { body, type: type === 'image/jpg' ? 'image/jpeg' : type } : null;
  }
  return null;
}

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id') || '';
  if (!UUID.test(id)) return NextResponse.json({ error: 'bad id' }, { status: 400 });
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();
  if (!base || !key) return NextResponse.json({ error: 'brand catalogue not configured' }, { status: 503 });
  let rows: { image_url?: string | null; source_image_url?: string | null }[] = [];
  try {
    const r = await fetch(`${base}/rest/v1/catalog_products?id=eq.${id}&select=image_url,source_image_url`, {
      headers: { apikey: key, authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(8_000),
    });
    if (!r.ok) return NextResponse.json({ error: 'catalogue unavailable' }, { status: 502 });
    rows = await r.json();
  } catch {
    return NextResponse.json({ error: 'catalogue unavailable' }, { status: 502 });
  }
  for (const candidate of [rows[0]?.image_url, rows[0]?.source_image_url]) {
    const url = publicUrl(candidate);
    if (!url) continue;
    try {
      const picture = await fetchPicture(url);
      if (picture) {
        return new NextResponse(picture.body, {
          headers: {
            'content-type': picture.type,
            'cache-control': 'public, max-age=86400, s-maxage=604800',
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; sandbox",
          },
        });
      }
    } catch {
      // try the next address
    }
  }
  return NextResponse.json({ error: 'no picture' }, { status: 404 });
}
