import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  compileScultaServerRequest,
  ScultaScriptRejected,
  tryExtractDepthReliefHeightmap,
} from '../../../../../features/sculta/compile-sculta-server';
import { extractDeterministicOutlines } from '../../../../../features/sculta/deterministic-extract';
import { deterministicWallRecipe } from '../../../../../features/sculta/deterministic-wall';
import {
  compileBoothReconstructionToSculta,
  deterministicBoothCad,
} from '../../../../../features/sculta/deterministic-booth-cad';
import { analyzeBoothSceneFromPhoto } from '../../../../../features/sculta/deterministic-booth-scene';
import { extractCadBlueprintFromPhoto } from '../../../../../features/sculta/cad-blueprint';
import {
  fuseBlueprintWithMetric3D,
  requestMetric3DMeasurements,
  solveCadBlueprintConstraints,
  verifyAndRepairSolvedBlueprint,
} from '../../../../../features/sculta/cad-constraint-solver';
import {
  requestMeasuredGeometryExtraction,
  solveMeasuredGeometryConnectivity,
  verifyAndRepairMeasuredGeometry,
} from '../../../../../features/sculta/measured-geometry-to-sculta';
import {
  requestNeural3DBoothReconstruction,
  requestHybridFit,
  requestSkinCadGlb,
} from '../../../../../features/sculta/reconstruct-3d-client';
import { verifyAndRepairCleanCadAssembly } from '../../../../../features/sculta/clean-cad-booth';
import { runStagedClayCadPipeline } from '../../../../../features/sculta/staged-clay-booth';
import { assemblyQuality, preferComponents, preferSemantic } from '../../../../../features/sculta/hybrid-selection';
import { runHybridScultaBoothPipeline } from '../../../../../features/sculta/hybrid-sculta-booth';
import { resolveScultaSourceAssets } from '../../../../../features/sculta/geometry-revision';
import { resolveBoothAiProvider } from '../../../../../features/sculta/booth-ai-provider';
import { readRequestProvider } from '../../../../../features/providers/request-provider';
import { decodeDataUrlPngRgb } from '../../../../../features/sculta/decode-png-rgb';

export const runtime = 'nodejs';
export const maxDuration = 180;

const mm = z.number().finite();
const image = z
  .string()
  .max(3800000)
  .regex(/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/]+=*$/i);
const rgbPayload = z.object({
  width: z.number().int().min(32).max(1600),
  height: z.number().int().min(32).max(1600),
  rgbBase64: z.string().min(32).max(10_500_000),
});
const requestSchema = z.object({
  mode: z.enum(['wall', 'booth']),
  referenceImageDataUrl: image.optional(),
  rgb: rgbPayload.optional(),
  previewOnly: z.boolean().optional(),
  keepAspect: z.boolean().optional(),
  autoScale: z.boolean().optional(),
  allowCloudFallback: z.boolean().optional(),
  stream: z.boolean().optional(),
  engineMode: z.enum(['auto', 'vision-cad', 'heuristic']).optional(),
  fidelityMode: z.enum(['auto', 'hybrid-1to1', 'staged-clay', 'clean-cad', '1to1', 'parametric']).optional(),
  compareModes: z
    .array(z.enum(['hybrid-1to1', 'staged-clay', 'clean-cad', '1to1', 'parametric']))
    .min(2)
    .max(5)
    .optional(),
  topology: z
    .enum([
      'auto',
      'open-island',
      'canopy-pavilion',
      'sculpted-pavilion',
      'sculpted-shell',
      'inline-alcove',
      'silhouette-shell',
    ])
    .optional(),
  tuning: z
    .object({
      overheadScale: mm.min(0.6).max(1.4).optional(),
      wallHeightScale: mm.min(0.6).max(1.2).optional(),
      counterSpread: mm.min(0.6).max(1.4).optional(),
      ringElevationFrac: mm.min(0.55).max(0.85).optional(),
    })
    .optional(),
  hostWall: z
    .object({
      wallLengthMm: mm.min(400).max(20000),
      wallHeightMm: mm.min(400).max(8000),
    })
    .optional(),
  booth: z
    .object({
      widthMm: mm.min(1600).max(16000),
      depthMm: mm.min(1400).max(14000),
      heightMm: mm.min(2200).max(6500),
    })
    .optional(),
});

const failure = (error: string, status = 422) => NextResponse.json({ ok: false, error }, { status });

function rgbFromPayload(rgb: z.infer<typeof rgbPayload>): Uint8Array {
  const bytes = Buffer.from(rgb.rgbBase64, 'base64');
  if (bytes.length !== rgb.width * rgb.height * 3) {
    throw new Error('Photo pixels are incomplete. Reload the photo and try again.');
  }
  return new Uint8Array(bytes);
}

async function readPhoto(
  opts: {
    mode: 'wall' | 'booth';
    rgb?: z.infer<typeof rgbPayload>;
    referenceImageDataUrl?: string;
  },
  signal?: AbortSignal,
): Promise<{ width: number; height: number; rgb: Uint8Array; depth?: Float32Array; usedRawDepth: boolean }> {
  let width = 0,
    height = 0,
    rgb: Uint8Array | undefined;
  if (opts.rgb) {
    width = opts.rgb.width;
    height = opts.rgb.height;
    rgb = rgbFromPayload(opts.rgb);
  } else if (opts.referenceImageDataUrl?.startsWith('data:image/png')) {
    const decoded = decodeDataUrlPngRgb(opts.referenceImageDataUrl);
    width = decoded.width;
    height = decoded.height;
    rgb = decoded.rgb;
  }

  let depth: Float32Array | undefined;
  let usedRawDepth = false;
  if (opts.referenceImageDataUrl) {
    const isBooth = opts.mode === 'booth';
    const grid = await tryExtractDepthReliefHeightmap(
      opts.referenceImageDataUrl,
      undefined,
      true,
      signal,
      { detrendPlane: !isBooth, rawDepth: isBooth },
    );
    if (grid?.photo) {
      const { width: w, height: h, rgbBase64 } = grid.photo;
      const photoRgb = Buffer.from(rgbBase64, 'base64');
      if (
        Number.isInteger(w) &&
        Number.isInteger(h) &&
        w >= 32 &&
        h >= 32 &&
        photoRgb.length === 3 * w * h
      ) {
        if (!rgb) {
          width = w;
          height = h;
          rgb = new Uint8Array(photoRgb);
        }
        const bytes = Buffer.from(grid.dataBase64, 'base64');
        if (bytes.length === 2 * grid.width * grid.height) {
          depth = new Float32Array(width * height);
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              const ix = Math.floor(((x + 0.5) * grid.width) / width);
              const iy = Math.floor(((y + 0.5) * grid.height) / height);
              depth[y * width + x] = bytes.readUInt16LE(2 * (iy * grid.width + ix)) / 65535;
            }
          }
          usedRawDepth = isBooth;
        }
      }
    }
  }

  if (!rgb) {
    throw new Error('Could not read the photo pixels. Reload the photo and try again.');
  }
  return { width, height, rgb, depth, usedRawDepth };
}

export async function POST(req: Request) {
  const parsed = requestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return failure('Invalid photo or size. Use a JPEG, PNG or WebP under 2.8 MB.', 400);
  }
  const body = parsed.data;
  if (!body.rgb && !body.referenceImageDataUrl) return failure('Choose a reference photo.', 400);
  if (body.mode === 'wall' && !body.hostWall) return failure('Select a wall before extracting outlines.', 400);

  const runDeterministic = async (
    onStatus?: (message: string, progressPct?: number) => void,
  ): Promise<{ ok: true; payload: Record<string, unknown> } | { ok: false; error: string; status: number }> => {
    let lastPct = 0;
    const reportStatus = (message: string, progressPct?: number) => {
      if (typeof progressPct === 'number' && Number.isFinite(progressPct)) {
        const clamped = Math.max(lastPct, Math.min(100, Math.round(progressPct)));
        lastPct = clamped;
        onStatus?.(message, clamped);
      } else {
        onStatus?.(message, lastPct > 0 ? lastPct : undefined);
      }
    };
    const makeScultaVerificationChecker = (
      prefix: string,
      name: string,
    ) => {
      return async (scriptToCheck: string) => {
        try {
          const res = await compileScultaServerRequest(
            {
              assemblyId: `${prefix}_${Date.now().toString(36)}`,
              name,
              category: 'booth',
              script: scriptToCheck,
              includeStep: false,
              includeSvg: false,
              includePng: false,
            },
            { requireSculta: false, signal: req.signal },
          );
          if (res.engine !== 'sculta-worker') return null;
          return {
            ok: Boolean(res.ok),
            clashCount: res.manifest?.clashCount ?? 0,
            verified: res.manifest?.verified,
            parts: (res.manifest?.parts ?? []).map((p) => ({
              name: p.name,
              bboxMinMm: p.bboxMinMm,
              bboxMaxMm: p.bboxMaxMm,
            })),
            contacts: (res.manifest?.contacts ?? []).map((c) => ({
              a: c.a,
              b: c.b,
              kind: c.kind,
              allowedJoint: (c as { allowedJoint?: boolean }).allowedJoint,
            })),
            unsupportedParts: res.manifest?.unsupportedParts,
            error: res.workerError,
          };
        } catch (err) {
          if (err instanceof ScultaScriptRejected) {
            return {
              ok: false,
              clashCount: 0,
              verified: false,
              parts: [],
              contacts: [],
              error: err.message,
            };
          }
          return null;
        }
      };
    };

    try {
      const photo = await readPhoto(body, req.signal);
      if (body.mode === 'wall') {
        const extract = extractDeterministicOutlines({
          width: photo.width,
          height: photo.height,
          rgb: photo.rgb,
          depth: photo.depth,
          mode: 'wall',
        });
        const photoWall = deterministicWallRecipe(
          extract,
          body.hostWall!.wallLengthMm / body.hostWall!.wallHeightMm,
          body.keepAspect !== false,
        );
        return {
          ok: true,
          payload: {
            ok: true,
            photoWall,
            extract,
            notes: extract.notes,
            usedDepth: extract.usedDepth,
          },
        };
      }

      const size = body.booth ?? { widthMm: 4000, depthMm: 3000, heightMm: 2800 };
      const shouldTryVisionCad =
        body.engineMode === 'vision-cad' ||
        (body.engineMode !== 'heuristic' &&
          body.topology !== 'silhouette-shell' &&
          Boolean(body.referenceImageDataUrl) &&
          process.env.VITEST !== 'true');

      if (shouldTryVisionCad && body.referenceImageDataUrl) {
        type FidelityKey = 'hybrid-1to1' | 'staged-clay' | 'clean-cad' | '1to1' | 'parametric';
        const MODE_LABEL: Record<FidelityKey, string> = {
          'hybrid-1to1': 'Hybrid 1:1 Sculta',
          'staged-clay': 'Staged Clay CAD',
          'clean-cad': 'Studio PBR + Decals',
          '1to1': '1:1 Photo Mesh',
          parametric: 'Fast Parametric',
        };
        const effectiveMode: FidelityKey =
          !body.fidelityMode || body.fidelityMode === 'auto' ? 'hybrid-1to1' : body.fidelityMode;
        const modesToRun: FidelityKey[] =
          body.compareModes && body.compareModes.length > 0 ? body.compareModes : [effectiveMode];
        const isCompare = Boolean(body.compareModes && body.compareModes.length > 0);
        const needsNeural3d = modesToRun.some((m) => m !== 'parametric');
        const needsCad = modesToRun.some((m) => m === 'staged-clay' || m === 'clean-cad');
        const needsHybrid = modesToRun.includes('hybrid-1to1');

        const makeCompanionPlinth = (overall: { W: number; D: number; H: number }) => {
          const hw = Math.round(overall.W / 2);
          const hd = Math.round(overall.D / 2);
          const script = [
            `W = ${Math.round(overall.W)}`,
            `D = ${Math.round(overall.D)}`,
            `H = ${Math.round(overall.H)}`,
            `floor_plinth = extrude2d([(${-hw},${-hd}),(${hw},${-hd}),(${hw},${hd}),(${-hw},${hd})], 0, 90) | mat("plaster", color=[0.80,0.79,0.77]) | group("booth/slab")`,
          ].join('\n');
          const sceneSpec = {
            topology: 'sculpted-shell' as const,
            topologyConfidence: 0.85,
            cameraYawDeg: 0,
            sizeMm: { W: Math.round(overall.W), D: Math.round(overall.D), H: Math.round(overall.H) },
            floorSlabHeightMm: 90,
            openAirMidFrac: 0.35,
            overheadDetachedFrac: 0,
            paletteBands: {
              overhead: [0.85, 0.84, 0.81] as [number, number, number],
              mid: [0.91, 0.90, 0.88] as [number, number, number],
              lower: [0.72, 0.71, 0.68] as [number, number, number],
              floor: [0.80, 0.79, 0.77] as [number, number, number],
            },
            components: [],
            usedRawDepth: true,
            clutteredBackground: false,
            notes: ['Companion floor plinth generated from calibrated 3D dimensions.'],
            promptEvidenceSummary: `1:1 Photo Mesh · ${Math.round(overall.W)}×${Math.round(overall.D)}×${Math.round(overall.H)} mm`,
          };
          return { script, sceneSpec };
        };

        // 1. Lightweight MoGe-2 3D vector extraction (scale hint + cudaName only — NO eager B-Rep compiles!)
        reportStatus('Extracting 3D point cloud & normals (MoGe-2 CUDA)…', isCompare ? 10 : 15);
        const measured = await requestMeasuredGeometryExtraction(body.referenceImageDataUrl, req.signal);
        type CheckedMeasured = Awaited<ReturnType<typeof verifyAndRepairMeasuredGeometry>>;
        let checkedMPromise: Promise<CheckedMeasured | null> | null = null;
        const getCheckedMeasured = (progressPct: number): Promise<CheckedMeasured | null> => {
          if (checkedMPromise) return checkedMPromise;
          checkedMPromise = (async () => {
            if (!measured) return null;
            reportStatus('Fitting contours, arches, canopy & ribs…', progressPct);
            const connected = solveMeasuredGeometryConnectivity(measured);
            const verified = await verifyAndRepairMeasuredGeometry(
              connected,
              makeScultaVerificationChecker('moge_check', 'Measured 3D Booth'),
              { maxPasses: 3, onStatus: (msg) => reportStatus(msg, progressPct) },
            );
            return verified.compiled.partOwners.size < 2 ? null : verified;
          })();
          return checkedMPromise;
        };

        const reconstruct = (semanticPrepass: boolean) =>
            requestNeural3DBoothReconstruction(body.referenceImageDataUrl!, req.signal, {
                semanticPrepass,
                ...(measured?.overallMm ? { overallMm: measured.overallMm } : {}),
                ...(needsHybrid && measured ? { cameraHint: {
                  fovHDeg: measured.fovHDeg,
                  cameraPitchDeg: measured.cameraPitchDeg,
                  cameraYawDeg: measured.cameraYawDeg,
                } } : {}),
                ...(needsHybrid && body.booth && body.autoScale === false ? {
                  lockedMm: { W: size.widthMm, D: size.depthMm, H: size.heightMm },
                } : {}),
                extractCad: needsCad && semanticPrepass,
                extractHybrid: needsHybrid,
              });
        if (needsNeural3d) reportStatus('Synthesizing 360° 3D scaffold (Hunyuan3D-2.0-Turbo)…', isCompare ? 30 : 38);
        const neural3d = needsNeural3d ? await reconstruct(true) : null;

        // Only compile MoGe-2 B-Rep eagerly if Hunyuan3D is offline and we must fall back to MoGe-2.
        const checkedMFallback: CheckedMeasured | null =
          !neural3d && measured ? await getCheckedMeasured(isCompare ? 42 : 52) : null;

        const buildSingleFidelityMode = async (
          mode: FidelityKey,
          progressBase: number,
          includeThumb: boolean,
        ): Promise<{ ok: true; payload: Record<string, unknown>; previewPngBase64?: string } | { ok: false; error: string }> => {
          if (mode === 'hybrid-1to1') {
            if (!neural3d || (!neural3d.hybridScultaCad && !neural3d.componentCad)) {
              return { ok: false, error: 'Hybrid 1:1 decomposition unavailable (local GPU worker returned no hybrid payload).' };
            }
            let lockFailure = '';
            const compileCandidate = (source: NonNullable<Awaited<ReturnType<typeof reconstruct>>>) =>
              runHybridScultaBoothPipeline(
              source.hybridScultaCad!,
              async (scriptToCompile, assets) => {
                try {
                  const usedAssets = resolveScultaSourceAssets(scriptToCompile, assets);
                  const hasUsedAssets = Boolean(usedAssets && Object.keys(usedAssets).length > 0);
                  const res = await compileScultaServerRequest(
                    {
                      assemblyId: `hybrid_1to1_${Date.now().toString(36)}`,
                      name: 'Hybrid 1:1 Sculta Booth',
                      category: 'booth',
                      script: scriptToCompile,
                      ...(hasUsedAssets ? { assets: usedAssets! } : {}),
                      allowSelfIntersection: true,
                      includeStep: false,
                      includeSvg: false,
                      includePng: true,
                      pngView: isCompare ? 'iso' : 'quad',
                      pngSize: isCompare ? 360 : 512,
                    },
                    { requireSculta: false, signal: req.signal },
                  );
                  if (res.engine !== 'sculta-worker') return null;
                  return res;
                } catch (err) {
                  if (err instanceof ScultaScriptRejected) {
                    return { ok: false as const, workerError: err.message };
                  }
                  return null;
                }
              },
              {
                maxPasses: 6, onProgress: (msg) => reportStatus(msg, progressBase),
                cameraYawDeg: source.bestYawDeg ?? measured?.cameraYawDeg,
                lockedMm: body.booth && body.autoScale === false
                  ? { W: size.widthMm, D: size.depthMm, H: size.heightMm } : undefined,
                onLockFailure: reason => { lockFailure = reason; },
                evaluateFit: source.hybridFitReference
                  ? (glb) => requestHybridFit(glb, source.hybridFitReference!, req.signal)
                  : undefined,
              },
            );
            const components = neural3d.componentCad && neural3d.componentFitReference ? {
              ...neural3d,
              hybridScultaCad: neural3d.componentCad,
              hybridFitReference: neural3d.componentFitReference,
              bestYawDeg: Number((neural3d.componentFitReference.camera as { yawDeg?: number })?.yawDeg ?? 0),
            } : null;
            if (components) reportStatus('Fitting separate Sculta panels and Pascal items…', progressBase);
            const direct = components ? await compileCandidate(components) : null;
            let selected = neural3d;
            let hybrid = neural3d.hybridScultaCad ? await compileCandidate(neural3d) : null;
            const masks = neural3d.semanticInput;
            if (masks && (masks.peoplePixels || masks.seatPixels) && !req.signal.aborted) {
              reportStatus('Checking the assembly against the unmasked photo…', progressBase);
              const control = await reconstruct(false);
              if (control?.hybridScultaCad && !req.signal.aborted) {
                const original = await compileCandidate(control);
                if (original?.compiled.ok && original.compiled.glbBase64 &&
                    (!hybrid?.compiled.ok || !hybrid.compiled.glbBase64 ||
                     !preferSemantic(assemblyQuality(original), assemblyQuality(hybrid)))) {
                  selected = control;
                  hybrid = original;
                  hybrid.notes.push('Kept the unmasked reconstruction after checking photo fit and component integrity.');
                }
              }
            }
            if (components && direct?.compiled.ok && direct.compiled.glbBase64 &&
                (!hybrid?.compiled.ok || !hybrid.compiled.glbBase64 ||
                 preferComponents(assemblyQuality(hybrid), assemblyQuality(direct)))) {
              selected = components;
              hybrid = direct;
              hybrid.notes.push('Built independent Sculta components and Pascal placements from registered photo depth.');
            }
            if (!hybrid || !hybrid.compiled.ok || !hybrid.compiled.glbBase64) {
              if (lockFailure) return { ok: false, error: lockFailure };
              return { ok: false, error: 'Hybrid 1:1 Sculta compilation failed on all repair passes.' };
            }
            const usedSourceAssets = resolveScultaSourceAssets(hybrid.script, selected.hybridScultaCad!.assets);
            const hasUsedSourceAssets = Boolean(usedSourceAssets && Object.keys(usedSourceAssets).length > 0);
            return {
              ok: true,
              previewPngBase64: hybrid.compiled.previewPngBase64 ?? undefined,
              payload: {
                ok: true,
                script: hybrid.script,
                scriptWithoutOpenings: hybrid.script,
                params: hybrid.params,
                sceneSpec: hybrid.sceneSpec,
                precompiledAssembly: {
                  ...hybrid.compiled,
                  ...(hasUsedSourceAssets ? { sourceAssets: usedSourceAssets! } : {}),
                },
                hybridFit: hybrid.fit,
                omittedPartIds: hybrid.omittedPartIds,
                libraryFurniture: hybrid.furniture,
                stageLog: hybrid.stageLog,
                neural3dMeta: {
                  engine: selected.engine,
                  triangleCount: selected.triangleCount,
                  vertexCount: selected.vertexCount,
                  silhouetteIoU: hybrid.fit?.silhouetteIoU,
                  scaffoldSilhouetteIoU: selected.silhouetteIoU,
                  bestYawDeg: selected.bestYawDeg,
                  elapsedMs: selected.elapsedMs,
                  decalsApplied: 0,
                },
                pipelineEngine: {
                  blueprintEngine: 'hybrid-sculta-1to1',
                  blueprintModel: selected === components
                    ? 'Hybrid 1:1 · depth-fitted components'
                    : 'Hybrid 1:1 · fitted CAD and editable meshes',
                  metric3DEngine: 'moge2+rembg+hunyuan3d-2.0+sam2.1+sculta-mesh',
                  cudaName: measured?.cudaName ?? null,
                  measuredPartCount: hybrid.totalParts,
                  totalModules: hybrid.totalParts,
                  repairsApplied: hybrid.repairsApplied,
                  verified: hybrid.verified,
                  clashCount: hybrid.clashCount,
                  overheadKind: hybrid.sceneSpec.topology,
                },
                notes: hybrid.notes,
                usedDepth: true,
                usedRawDepth: true,
              },
            };
          }

          if (mode === 'staged-clay') {
            if (!neural3d?.stagedClayCad) {
              return { ok: false, error: 'Staged Clay CAD extraction unavailable for this photo.' };
            }
            const staged = await runStagedClayCadPipeline(
              neural3d.stagedClayCad,
              makeScultaVerificationChecker('clay_check', 'Staged Clay CAD Booth'),
              { onProgress: (msg) => reportStatus(msg, progressBase) },
            );
            let thumbPng: string | undefined;
            if (includeThumb) {
              try {
                const prev = await compileScultaServerRequest(
                  {
                    assemblyId: `clay_thumb_${Date.now().toString(36)}`,
                    name: 'Staged Clay Preview',
                    category: 'booth',
                    script: staged.script,
                    includeStep: false,
                    includeSvg: false,
                    includePng: true,
                    pngView: 'iso',
                    pngSize: 320,
                  },
                  { requireSculta: false, signal: req.signal },
                );
                if (prev.ok && prev.previewPngBase64) thumbPng = prev.previewPngBase64;
              } catch {
                thumbPng = undefined;
              }
            }
            return {
              ok: true,
              previewPngBase64: thumbPng,
              payload: {
                ok: true,
                script: staged.script,
                scriptWithoutOpenings: staged.scriptWithoutOpenings,
                params: staged.params,
                sceneSpec: staged.sceneSpec,
                libraryFurniture: staged.furniture,
                stageLog: staged.stageLog,
                neural3dMeta: {
                  engine: neural3d.engine,
                  triangleCount: neural3d.triangleCount,
                  vertexCount: neural3d.vertexCount,
                  silhouetteIoU: neural3d.silhouetteIoU,
                  bestYawDeg: neural3d.bestYawDeg,
                  elapsedMs: neural3d.elapsedMs,
                  decalsApplied: 0,
                },
                pipelineEngine: {
                  blueprintEngine: 'staged-clay-cad',
                  blueprintModel: 'Staged Clay CAD (5-Step Shop-Drawing)',
                  metric3DEngine: 'moge2+rembg+hunyuan3d-2.0+staged-clay',
                  cudaName: measured?.cudaName ?? null,
                  measuredPartCount: staged.totalParts,
                  totalModules: staged.totalParts,
                  repairsApplied: 0,
                  verified: staged.verified,
                  clashCount: staged.clashCount,
                  overheadKind: staged.sceneSpec.topology,
                },
                notes: staged.notes,
                usedDepth: true,
                usedRawDepth: true,
              },
            };
          }

          if (mode === 'clean-cad') {
            if (!neural3d?.cadAssembly || neural3d.cadAssembly.parts.length < 2) {
              return { ok: false, error: 'Studio PBR + Decals CAD extraction unavailable for this photo.' };
            }
            const checkedClean = await verifyAndRepairCleanCadAssembly(
              neural3d.cadAssembly,
              makeScultaVerificationChecker('ccad_check', 'Clean CAD Booth'),
              { maxPasses: 2, onStatus: (msg) => reportStatus(msg, progressBase) },
            );
            let skinnedGlb: { glbBase64: string; previewPngBase64?: string; decalsApplied?: number } | null = null;
            let fallbackThumbPng: string | undefined;
            try {
              const baseCompiled = await compileScultaServerRequest(
                {
                  assemblyId: `ccad_skin_${Date.now().toString(36)}`,
                  name: 'Clean CAD Booth',
                  category: 'booth',
                  script: checkedClean.compiled.script,
                  includeStep: false,
                  includeSvg: false,
                  includePng: includeThumb,
                  pngView: 'iso',
                  pngSize: 320,
                },
                { requireSculta: false, signal: req.signal },
              );
              if (baseCompiled.ok && baseCompiled.previewPngBase64) {
                fallbackThumbPng = baseCompiled.previewPngBase64;
              }
              if (baseCompiled.ok && baseCompiled.glbBase64) {
                skinnedGlb = await requestSkinCadGlb(
                  { glbBase64: baseCompiled.glbBase64, decals: checkedClean.compiled.decals },
                  req.signal,
                );
              }
            } catch {
              skinnedGlb = null;
            }
            return {
              ok: true,
              previewPngBase64: skinnedGlb?.previewPngBase64 ?? fallbackThumbPng,
              payload: {
                ok: true,
                script: checkedClean.compiled.script,
                scriptWithoutOpenings: checkedClean.compiled.scriptWithoutOpenings,
                params: checkedClean.compiled.params,
                sceneSpec: checkedClean.compiled.sceneSpec,
                libraryFurniture: checkedClean.compiled.furniture,
                ...(skinnedGlb
                  ? {
                      neural3dGlbBase64: skinnedGlb.glbBase64,
                      neural3dPreviewPngBase64: skinnedGlb.previewPngBase64,
                    }
                  : {}),
                neural3dMeta: {
                  engine: neural3d.engine,
                  triangleCount: neural3d.triangleCount,
                  vertexCount: neural3d.vertexCount,
                  silhouetteIoU: neural3d.silhouetteIoU,
                  bestYawDeg: neural3d.bestYawDeg,
                  elapsedMs: neural3d.elapsedMs,
                  decalsApplied: skinnedGlb?.decalsApplied ?? 0,
                },
                pipelineEngine: {
                  blueprintEngine: 'hunyuan3d-to-sculta-cad',
                  blueprintModel: skinnedGlb
                    ? 'Hunyuan3D → Sculta PBR + Decals + Library'
                    : 'Hunyuan3D-2.0-Turbo → Sculta B-Rep + Library',
                  metric3DEngine: 'moge2+rembg+hunyuan3d-2.0+cad',
                  cudaName: measured?.cudaName ?? null,
                  measuredPartCount: checkedClean.compiled.partOwners.size,
                  totalModules: checkedClean.compiled.partOwners.size,
                  repairsApplied: checkedClean.repairsApplied,
                  verified: checkedClean.verified,
                  clashCount: checkedClean.clashCount,
                  overheadKind: checkedClean.compiled.sceneSpec.topology,
                },
                notes: [
                  ...checkedClean.compiled.notes,
                  ...(skinnedGlb
                    ? [`Applied studio wood-grain PBR + ${skinnedGlb.decalsApplied ?? 0} flat signage/screen decal(s).`]
                    : []),
                  ...(checkedClean.repairsApplied > 0
                    ? [`CAD gate auto-resolved ${checkedClean.repairsApplied} clash(es) -> ${checkedClean.clashCount} clash(es).`]
                    : []),
                ],
                usedDepth: true,
                usedRawDepth: true,
              },
            };
          }

          if (mode === '1to1') {
            if (!neural3d) {
              return { ok: false, error: '1:1 Photo Mesh unavailable (Hunyuan3D worker offline).' };
            }
            const checkedM = await getCheckedMeasured(progressBase);
            const companion = checkedM?.compiled ?? { ...makeCompanionPlinth(neural3d.overallMm), scriptWithoutOpenings: makeCompanionPlinth(neural3d.overallMm).script, partOwners: new Map([['floor_plinth', 'slab']]), notes: [] };
            return {
              ok: true,
              previewPngBase64: neural3d.previewPngBase64,
              payload: {
                ok: true,
                script: companion.script,
                scriptWithoutOpenings: companion.scriptWithoutOpenings,
                params: { ...neural3d.overallMm },
                sceneSpec: { ...companion.sceneSpec, sizeMm: { ...neural3d.overallMm } },
                neural3dGlbBase64: neural3d.glbBase64,
                neural3dPreviewPngBase64: neural3d.previewPngBase64,
                neural3dMeta: {
                  engine: neural3d.engine,
                  triangleCount: neural3d.triangleCount,
                  vertexCount: neural3d.vertexCount,
                  silhouetteIoU: neural3d.silhouetteIoU,
                  bestYawDeg: neural3d.bestYawDeg,
                  elapsedMs: neural3d.elapsedMs,
                },
                pipelineEngine: {
                  blueprintEngine: neural3d.engine,
                  blueprintModel: 'Hunyuan3D-2.0-Turbo (1:1)',
                  metric3DEngine: 'moge2+rembg+hunyuan3d-2.0',
                  cudaName: measured?.cudaName ?? null,
                  measuredPartCount: checkedM?.compiled.partOwners.size ?? 1,
                  totalModules: checkedM?.compiled.partOwners.size ?? 1,
                  repairsApplied: checkedM?.repairsApplied ?? 0,
                  verified: checkedM?.verified ?? true,
                  clashCount: checkedM?.clashCount ?? 0,
                  overheadKind: checkedM?.geometry.overhead.kind ?? 'sculpted-shell',
                },
                notes: [
                  `1:1 360° reconstruction via ${neural3d.engine} (${Math.round(neural3d.triangleCount / 1000)}k tris, ${neural3d.overallMm.W}×${neural3d.overallMm.D}×${neural3d.overallMm.H} mm, IoU ${Math.round((neural3d.silhouetteIoU ?? 0) * 100)}%).`,
                  ...(checkedM
                    ? ['Companion clash-free Sculta B-Rep massing cut-list attached (mesh-only UV GLB).']
                    : ['Companion floor plinth attached (MoGe-2 geometry unavailable).']),
                ],
                usedDepth: true,
                usedRawDepth: true,
              },
            };
          }

          // mode === 'parametric'
          const checkedM = await getCheckedMeasured(progressBase);
          if (!checkedM) {
            return { ok: false, error: 'Fast Parametric (MoGe-2) could not extract enough parts from this image.' };
          }
          return {
            ok: true,
            payload: {
              ok: true,
              script: checkedM.compiled.script,
              scriptWithoutOpenings: checkedM.compiled.scriptWithoutOpenings,
              params: checkedM.compiled.params,
              sceneSpec: checkedM.compiled.sceneSpec,
              pipelineEngine: {
                blueprintEngine: 'moge2-3d-vector-extractor',
                blueprintModel: 'microsoft/moge-2-vits-normal',
                metric3DEngine: 'moge2-normals',
                cudaName: measured?.cudaName ?? null,
                measuredPartCount: checkedM.compiled.partOwners.size,
                totalModules:
                  checkedM.geometry.structures.length + (checkedM.geometry.overhead.kind === 'none' ? 0 : 1),
                repairsApplied: checkedM.repairsApplied,
                verified: checkedM.verified,
                clashCount: checkedM.clashCount,
                overheadKind: checkedM.geometry.overhead.kind,
              },
              notes: [
                ...(checkedM.repairsApplied > 0
                  ? [`B-Rep gate auto-resolved ${checkedM.repairsApplied} issue(s) -> ${checkedM.clashCount} clash(es).`]
                  : []),
                ...checkedM.compiled.notes,
              ],
              usedDepth: true,
              usedRawDepth: true,
            },
          };
        };

        // 3. Side-by-side comparison mode (single shared MoGe-2 + Hunyuan3D pass!)
        if (isCompare && (neural3d || checkedMFallback)) {
          const compareResults: Array<Record<string, unknown>> = [];
          for (let i = 0; i < modesToRun.length; i++) {
            const m = modesToRun[i]!;
            const pct = Math.round(45 + ((i + 0.5) / modesToRun.length) * 48);
            reportStatus(`Comparing ${i + 1}/${modesToRun.length}: ${MODE_LABEL[m]}…`, pct);
            const tMode0 = Date.now();
            const res = await buildSingleFidelityMode(m, pct, true);
            const elapsedMs = Date.now() - tMode0;
            if (res.ok) {
              const pe = (res.payload.pipelineEngine ?? {}) as Record<string, unknown>;
              const furn = Array.isArray(res.payload.libraryFurniture) ? res.payload.libraryFurniture : [];
              compareResults.push({
                mode: m,
                label: MODE_LABEL[m],
                ok: true,
                engine: String(pe.blueprintEngine ?? m),
                engineLabel: String(pe.blueprintModel ?? MODE_LABEL[m]),
                partCount: Number(pe.measuredPartCount ?? 0),
                clashCount: Number(pe.clashCount ?? 0),
                swapCount: furn.length,
                elapsedMs,
                previewPngBase64: res.previewPngBase64 ?? null,
                payload: res.payload,
              });
            } else {
              compareResults.push({
                mode: m,
                label: MODE_LABEL[m],
                ok: false,
                engine: 'error',
                engineLabel: 'Failed',
                partCount: 0,
                clashCount: 0,
                swapCount: 0,
                elapsedMs,
                error: res.error,
              });
            }
          }
          return {
            ok: true,
            payload: {
              ok: true,
              compareResults,
              overallMm: neural3d?.overallMm ?? checkedMFallback?.compiled.params ?? size,
            },
          };
        }

        // 4. Single explicit mode dispatch — NEVER fall into old VLM Blueprint when neural3d exists!
        if (!isCompare && (neural3d || checkedMFallback)) {
          const single = await buildSingleFidelityMode(effectiveMode, 76, false);
          if (single.ok) {
            return { ok: true, payload: single.payload };
          }
          // If the user explicitly asked for a neural mode and neural3d succeeded, surface the real error
          if (neural3d && effectiveMode !== 'parametric') {
            return { ok: false, error: single.error, status: 422 };
          }
          // If MoGe-2 succeeded but hybrid failed because worker returned no neural3d, return MoGe-2 parametric honestly
          if (checkedMFallback && effectiveMode === 'parametric') {
            return { ok: false, error: single.error, status: 422 };
          }
        }

        // 5. Fallback ONLY when BOTH MoGe-2 AND Hunyuan3D local GPU workers are offline (e.g. cloud / Vercel)
        reportStatus('Connecting to Vision surveyor…', 8);
        const allowCloud = body.allowCloudFallback === true;
        const cloudProvider = allowCloud ? resolveBoothAiProvider(readRequestProvider(req as any)) : null;
        const bpRes = await extractCadBlueprintFromPhoto({
          imageDataUrl: body.referenceImageDataUrl,
          topologyHint: body.topology,
          cloudProvider,
          allowCloudFallback: allowCloud,
          onProgress: (msg, pct) => reportStatus(msg, pct),
          signal: req.signal,
        });
        if (bpRes.ok && bpRes.blueprint) {
          reportStatus(
            `Measuring ${bpRes.blueprint.modules.length} parts in 3D (MoGe-2 + SAM 2.1 CUDA)…`,
            68,
          );
          const meas3d = await requestMetric3DMeasurements(
            body.referenceImageDataUrl,
            bpRes.blueprint,
            req.signal,
          );
          reportStatus('Solving CAD constraints & compiling Sculta B-Rep…', 82);
          const fused = fuseBlueprintWithMetric3D(bpRes.blueprint, meas3d, {
            userSizeMm: size,
            autoScale: body.autoScale !== false,
          });
          const solved = solveCadBlueprintConstraints(fused);
          const checked = await verifyAndRepairSolvedBlueprint(
            solved,
            makeScultaVerificationChecker('vcad_check', solved.title),
            { maxPasses: 3, onStatus: (msg) => reportStatus(msg, 88) },
          );
          const cad = checked.cad;
          return {
            ok: true,
            payload: {
              ok: true,
              script: cad.script,
              scriptWithoutOpenings: cad.scriptWithoutOpenings,
              params: cad.params,
              sceneSpec: cad.sceneSpec,
              blueprint: bpRes.blueprint,
              pipelineEngine: {
                blueprintEngine: bpRes.engine,
                blueprintModel: bpRes.modelUsed,
                metric3DEngine: meas3d?.ok ? 'moge2+sam2.1' : 'none',
                cudaName: meas3d?.cudaName ?? null,
                measuredPartCount: checked.solved.measuredPartCount,
                totalModules: checked.solved.modules.length,
                repairsApplied: checked.repairsApplied,
                verified: checked.verified,
                clashCount: checked.clashCount,
              },
              notes: [
                `Blueprint extracted via ${bpRes.modelUsed ?? bpRes.engine} (${bpRes.elapsedMs} ms).`,
                ...(checked.repairsApplied > 0
                  ? [`B-Rep gate auto-resolved ${checked.repairsApplied} issue(s) -> ${checked.clashCount} clash(es).`]
                  : []),
                ...cad.notes,
              ],
              usedDepth: Boolean(meas3d?.ok),
              usedRawDepth: Boolean(meas3d?.ok),
            },
          };
        }
        if (body.engineMode === 'vision-cad') {
          return {
            ok: false,
            error: bpRes.error || 'Local Vision-CAD blueprint extraction failed.',
            status: 503,
          };
        }
      }

      reportStatus('Analyzing 3D depth & topology…', 35);
      const sceneSpec = analyzeBoothSceneFromPhoto({
        width: photo.width,
        height: photo.height,
        rgb: photo.rgb,
        depth: photo.depth,
        usedRawDepth: photo.usedRawDepth,
        size,
        topologyOverride: body.topology === 'sculpted-pavilion' ? 'sculpted-shell' : body.topology,
        tuning: body.tuning,
      });

      if (sceneSpec.topology === 'silhouette-shell') {
        const extract = extractDeterministicOutlines({
          width: photo.width,
          height: photo.height,
          rgb: photo.rgb,
          depth: photo.depth,
          mode: 'booth',
        });
        const cad = deterministicBoothCad(extract, size);
        return {
          ok: true,
          payload: {
            ok: true,
            script: cad.script,
            scriptWithoutOpenings: cad.scriptWithoutOpenings,
            params: cad.params,
            extract,
            sceneSpec,
            notes: cad.notes,
            usedDepth: extract.usedDepth,
            usedRawDepth: photo.usedRawDepth,
          },
        };
      }

      reportStatus('Compiling parametric CAD…', 75);
      const cad = compileBoothReconstructionToSculta(sceneSpec);
      return {
        ok: true,
        payload: {
          ok: true,
          script: cad.script,
          scriptWithoutOpenings: cad.scriptWithoutOpenings,
          params: cad.params,
          sceneSpec,
          notes: cad.notes,
          usedDepth: Boolean(photo.depth),
          usedRawDepth: photo.usedRawDepth,
        },
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Could not recover outlines from this photo.',
        status: 422,
      };
    }
  };

  if (body.mode === 'booth' && body.stream === true) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const emit = (event: Record<string, unknown>) => {
          try {
            controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
          } catch {
            // Client disconnected
          }
        };
        const result = await runDeterministic((message, progressPct) => {
          emit({ type: 'status', message, progressPct });
        });
        if (result.ok) {
          emit({ type: 'result', payload: result.payload });
        } else {
          emit({ type: 'error', error: result.error, status: result.status });
        }
        try {
          controller.close();
        } catch {
          // ignore
        }
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  const result = await runDeterministic();
  if (!result.ok) return failure(result.error, result.status);
  return NextResponse.json(result.payload);
}
