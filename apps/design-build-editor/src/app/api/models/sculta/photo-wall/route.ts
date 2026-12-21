import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  compileScultaServerRequest,
  tryExtractDepthReliefHeightmap,
} from '../../../../../features/sculta/compile-sculta-server';
import { photoWallCad } from '../../../../../features/sculta/photo-wall-cad';
import {
  photoWallSchema,
  type PhotoWall,
  type TraceDetailMode,
} from '../../../../../features/sculta/photo-wall-fit';
import { fitTracedWall, type FitMode } from '../../../../../features/sculta/fit-traces';
import { traceRgbaWithVtracer } from '../../../../../features/sculta/vtracer-node';

export const runtime = 'nodejs';
export const maxDuration = 90;

const mm = z.number().finite();
const image = z
  .string()
  .max(3800000)
  .regex(/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/]+=*$/i);
const requestSchema = z.object({
  assemblyId: z.string().min(1).max(160),
  hostWall: z.object({
    wallId: z.string(),
    side: z.enum(['interior', 'exterior', 'both']),
    wallLengthMm: mm.min(400).max(20000),
    wallHeightMm: mm.min(400).max(8000),
    wallThicknessMm: mm.positive(),
    chordLengthMm: mm.optional(),
    arcRadiusMm: mm.optional(),
    curveOffsetMm: mm.optional(),
    openingsMm: z
      .array(
        z.object({
          id: z.string().optional(),
          kind: z.enum(['door', 'window']),
          u0: mm,
          u1: mm,
          z0: mm,
          z1: mm,
        }),
      )
      .max(40),
  }),
  referenceImageDataUrl: image.optional(),
  photoWall: photoWallSchema.optional(),
  params: z.record(mm).optional(),
  includeStep: z.boolean().optional(),
  previewOnly: z.boolean().optional(),
  fitMode: z.enum(['auto', 'trace', 'panels', 'fine', 'ultra']).optional(),
  traceDetail: z.enum(['standard', 'fine', 'ultra']).optional(),
  keepAspect: z.boolean().optional(),
  applyReferenceSkin: z.boolean().optional(),
});

const failure = (error: string, status = 422) => NextResponse.json({ ok: false, error }, { status });

async function readPhoto(
  dataUrl: string,
  mode: FitMode,
  wallAspect: number,
  keepAspect: boolean,
  traceDetail?: TraceDetailMode,
): Promise<PhotoWall> {
  const grid = await tryExtractDepthReliefHeightmap(dataUrl, undefined, true);
  if (!grid?.photo)
    throw new Error(
      'Photo-to-Parametric CAD requires the updated Depth worker. Check its connection and version.',
    );
  const { width: w, height: h, rgbBase64 } = grid.photo;
  const bytes = Buffer.from(grid.dataBase64, 'base64');
  const rgb = Buffer.from(rgbBase64, 'base64');
  if (
    ![w, h, grid.width, grid.height].every((n) => Number.isInteger(n) && n >= 64 && n <= 768) ||
    bytes.length !== 2 * grid.width * grid.height ||
    rgb.length !== 3 * w * h
  ) {
    throw new Error('Invalid depth or color grid. Use a larger, tightly cropped wall photo.');
  }
  // Align the relative depth and the original color crop in the same image space.
  const depth = new Float32Array(w * h);
  let dark = 255,
    bright = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const ix = Math.floor(((x + 0.5) * grid.width) / w),
        iy = Math.floor(((y + 0.5) * grid.height) / h);
      const i = y * w + x;
      depth[i] = bytes.readUInt16LE(2 * (iy * grid.width + ix)) / 65535;
      const intensity = (rgb[3 * i] + rgb[3 * i + 1] + rgb[3 * i + 2]) / 3;
      dark = Math.min(dark, intensity);
      bright = Math.max(bright, intensity);
    }
  if (bright - dark < 12)
    throw new Error('No visible wall detail. Try a clearer reference with more contrast.');
  const detail: TraceDetailMode =
    traceDetail ?? (mode === 'fine' || mode === 'ultra' ? mode : 'standard');
  const fit = fitTracedWall(
    { width: w, height: h, rgb, depth },
    grid.photo.traces,
    mode,
    wallAspect,
    keepAspect,
    {
      detail,
      traceRgba: detail === 'fine' || detail === 'ultra' ? traceRgbaWithVtracer : undefined,
    },
  );
  if (!fit.panels.length && !fit.circle && !fit.sweep && !fit.shapes?.length) {
    if (!grid.cncHeightmapPngBase64)
      throw new Error('No distinct architectural features found. Try cropping closer.');
    if (keepAspect) {
      const width = Math.min(1, w / h / wallAspect),
        height = Math.min(1, (wallAspect * h) / w);
      fit.referenceBox = fit.reliefBox = {
        left: (1 - width) / 2,
        top: (1 - height) / 2,
        right: (1 + width) / 2,
        bottom: (1 + height) / 2,
      };
    }
    fit.relief = {
      color: fit.backing,
      width: grid.width,
      height: grid.height,
      sourceAspect: grid.sourceAspect,
      dataBase64: grid.dataBase64,
      cncHeightmapPngBase64: grid.cncHeightmapPngBase64,
    };
  }
  return photoWallSchema.parse(fit);
}

export async function POST(req: Request) {
  const parsed = requestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return failure('Invalid photo or wall geometry. Use a JPEG, PNG or WebP wall crop under 2.8 MB.', 400);
  const { assemblyId, hostWall, referenceImageDataUrl, photoWall, params, includeStep, applyReferenceSkin } =
    parsed.data;
  if (!photoWall && !referenceImageDataUrl) return failure('Choose a wall reference photo.', 400);
  if (
    !parsed.data.previewOnly &&
    !process.env.SCULTA_WORKER_URL?.trim() &&
    (!process.env.SCULTA_CLI_PATH || process.env.VERCEL)
  )
    return failure('Connect the Sculta CAD worker to build a photo wall.', 503);
  try {
    const fit =
      photoWall ??
      (await readPhoto(
        referenceImageDataUrl!,
        parsed.data.fitMode ?? 'auto',
        hostWall.wallLengthMm / hostWall.wallHeightMm,
        !!parsed.data.keepAspect,
        parsed.data.traceDetail,
      ));
    if (
      fit.relief &&
      (fit.panels.length ||
        fit.shapes?.length ||
        fit.sweep ||
        fit.circle ||
        Buffer.from(fit.relief.dataBase64, 'base64').length !== 2 * fit.relief.width * fit.relief.height)
    ) {
      return failure('Invalid saved relief geometry.');
    }
    // The editor fits once, then uses the same normalized recipe for local edits and Apply.
    if (parsed.data.previewOnly) return NextResponse.json({ ok: true, photoWall: fit });
    const cad = photoWallCad(fit, hostWall, params);
    if (cad.script.length > 65536)
      return failure('Too many separate parts. Select a smaller portion of the reference.');
    const curved = Math.abs(hostWall.curveOffsetMm ?? 0) >= 15;
    const compiled = await compileScultaServerRequest(
      {
        assemblyId,
        hostWall,
        script: cad.script,
        name: 'Photo wall',
        category: 'wall-addon',
        basRelief: cad.relief,
        includePng: false,
        // The worker exports STEP before mesh displacement or wall bending.
        includeStep: !!includeStep && !curved && !cad.relief,
        referenceSkin:
          applyReferenceSkin && referenceImageDataUrl
            ? { imageDataUrl: referenceImageDataUrl, projection: 'planar-front' }
            : null,
      },
      { requireSculta: true },
    );
    if (compiled.manifest.clashCount)
      return failure('The fitted parts intersect. Adjust the crop or dimensions and try again.');
    if ((curved && !compiled.curvedWallRadiusMm) || (cad.relief && !compiled.basReliefSpec))
      return failure('The model could not conform to this wall.');
    const notes = cad.notes;
    if (curved || cad.relief) notes.push('Mesh only after deformation');
    // Projected views are already embedded in the manifest.
    const result = {
      ...compiled,
      projectedViews: undefined,
      photoWall: fit,
      params: cad.params,
      paramSchema: cad.paramSchema,
      aiSynthesized: false,
      aiNote: '',
    };
    if (result.stepBase64 && JSON.stringify(result).length > 4250000) {
      result.stepBase64 = null;
      notes.push('STEP omitted due to size');
    }
    result.aiNote = notes.join(' · ') + '. Check estimated dimensions and finishes before fabrication.';
    if (Buffer.byteLength(JSON.stringify(result)) > 4400000)
      return failure('This model is too large. Try a smaller crop or fewer parts.');
    return NextResponse.json(result);
  } catch (err) {
    return failure(
      err instanceof Error && !(err instanceof z.ZodError)
        ? err.message
        : 'Could not fit this image. Crop tightly around the wall and try again.',
    );
  }
}
