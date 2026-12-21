// Thin, Vercel-safe proxy to the isolated Depth Anything V2 Small worker
// (`DEPTH_WORKER_URL`). Returns `{ ok: true, available: false }` gracefully
// whenever the worker is unconfigured or unreachable so Structure Add-on photo
// estimation falls back cleanly to RGB-only mode without blocking the user.

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { tryExtractDepthReliefHeightmap } from '../../../../../features/sculta/compile-sculta-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const requestSchema = z.object({
  imageDataUrl: z
    .string()
    .max(3_800_000)
    .regex(/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/]+=*$/i),
});

export async function POST(req: Request) {
  const parsed = requestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ ok: false, available: false, error: 'Invalid image data URL.' }, { status: 400 });
  }
  if (!process.env.DEPTH_WORKER_URL?.trim()) {
    return NextResponse.json({ ok: true, available: false });
  }
  try {
    const grid = await tryExtractDepthReliefHeightmap(parsed.data.imageDataUrl, undefined, false);
    if (!grid?.dataBase64 || !grid.width || !grid.height) {
      return NextResponse.json({ ok: true, available: false });
    }
    return NextResponse.json({
      ok: true,
      available: true,
      width: grid.width,
      height: grid.height,
      encoding: grid.encoding,
      dataBase64: grid.dataBase64,
      engine: grid.engine ?? 'depth-anything-v2-small',
    });
  } catch {
    return NextResponse.json({ ok: true, available: false });
  }
}
