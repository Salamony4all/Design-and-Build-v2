// apps/design-build-editor/src/features/sculta/compile-sculta-server.ts
// Server-side Sculta compilation pipeline (Vercel-safe & GPLv3-isolated):
//   1. Remote HTTP Sculta worker (`SCULTA_WORKER_URL`) -> full multi-part GLB,
//      STEP AP214, exact CAD features (bores/miters), lint contacts, 3/4 PNG.
//   2. Optional local `SCULTA_CLI_PATH` (self-hosted Node/Docker only; never Vercel).
//   3. Built-in pure-TS parametric fallback compiler (always succeeds offline/serverless).

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import {
  applyScultaParamOverrides,
  buildAssemblyProjectedViews,
  buildProjectedViewsFromParts,
  extractFabricationManifestFromSculta,
  extractScultaParamSchema,
  parseGlbMeshesMm,
  type FabricationAssemblyManifest,
  type HostWallContextMm,
  type ScultaCompilePartPayload,
  type ScultaLintFinding,
  type ScultaRawContact,
  type WorkshopStandards,
} from 'design-build-export-services';
import {
  buildScultaTemplateScript,
  compileFallbackParametricAssembly,
  getScultaTemplateEntry,
  resolveTemplateParams,
  type ScultaCompiledAssemblyResult,
  type ScultaTemplateId,
} from './sculta-templates';
import { base64ToUint8, uint8ToBase64 } from './glb-box-builder';
import {
  annotateManifestForCurvedWall,
  bendGlbToCurvedWall,
  enhanceScultaGlbMaterials,
  type ReferenceSkinOptions,
} from './glb-wall-bend';
import { computeScultaGeometryRevision, isDeformedMeshOnlySculta } from './geometry-revision';
import { flattenScultaListExpressions } from './sculta-list-flatten';
import type { BasReliefDisplacementSpec, BasReliefHeightmapGrid } from './spec-to-sculta';

/**
 * Calls the isolated Depth Anything V2 Small (`vits`, Apache-2.0) worker when
 * `DEPTH_WORKER_URL` is configured, extracting a deterministic plane-detrended
 * 16-bit carved relief heightfield directly from the uploaded reference photo.
 */
export async function tryExtractDepthReliefHeightmap(
  imageDataUrl: string | undefined,
  cropUV?: [number, number, number, number],
  photoCad = false,
  signal?: AbortSignal,
  options?: { detrendPlane?: boolean; rawDepth?: boolean },
): Promise<(BasReliefHeightmapGrid & { photo?: { width: number; height: number; rgbBase64: string; traces?: unknown } }) | null> {
  const workerUrl = process.env.DEPTH_WORKER_URL?.trim();
  if (!workerUrl || !imageDataUrl) return null;
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = process.env.DEPTH_WORKER_TOKEN?.trim();
    if (token) headers.Authorization = `Bearer ${token}`;
    const upstream = await fetch(`${workerUrl.replace(/\/+$/, '')}/v1/extract-relief`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        imageDataUrl,
        cropUV,
        gridSize: 160,
        photoCad,
        detrendPlane: options?.detrendPlane ?? true,
        rawDepth: options?.rawDepth ?? false,
        localContrast: 0.42,
      }),
      signal: workerSignal(signal),
    });
    if (!upstream.ok) return null;
    const data = (await upstream.json()) as {
      ok?: boolean;
      width?: number;
      height?: number;
      encoding?: 'u16-le';
      sourceAspect?: number;
      dataBase64?: string;
      engine?: string;
      cncHeightmapPngBase64?: string;
      photo?: { width: number; height: number; rgbBase64: string };
    };
    if (!data.ok || !data.dataBase64 || !data.width || !data.height) return null;
    return {
      width: data.width,
      height: data.height,
      encoding: 'u16-le',
      sourceAspect: Number(data.sourceAspect) || data.width / data.height,
      dataBase64: data.dataBase64,
      engine: data.engine || 'depth-anything-v2-small',
      cncHeightmapPngBase64: data.cncHeightmapPngBase64,
      ...(photoCad && data.photo ? { photo: data.photo } : {}),
    };
  } catch (err) {
    signal?.throwIfAborted();
    console.warn('[Sculta] Depth Anything V2 worker fallback:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

const execFileAsync = promisify(execFile);

function workerSignal(signal?: AbortSignal, timeoutMs = 30_000) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeout]);
  const controller = new AbortController();
  for (const s of [signal, timeout]) {
    if (s.aborted) {
      controller.abort(s.reason);
      return controller.signal;
    }
    s.addEventListener('abort', () => controller.abort(s.reason), { once: true });
  }
  return controller.signal;
}

/** A worker evaluation diagnostic is repairable. Transport and authorization failures are not. */
export class ScultaScriptRejected extends Error {}

export interface ScultaCompileRequestPayload {
  assemblyId?: string;
  name?: string;
  category?: FabricationAssemblyManifest['category'];
  templateId?: ScultaTemplateId;
  script?: string;
  assets?: Record<string, string>;
  params?: Record<string, number>;
  hostWall?: HostWallContextMm | null;
  referenceSkin?: ReferenceSkinOptions | null;
  basRelief?: BasReliefDisplacementSpec | null;
  /** Optional reference photo data URL used to hydrate deterministic Depth Anything V2 relief heightmaps on recompile/rehydrate. */
  referenceImageDataUrl?: string;
  boqRef?: string;
  includeStep?: boolean;
  includePng?: boolean;
  includeSvg?: boolean;
  pngView?: 'quad' | 'front' | 'back' | 'right' | 'left' | 'top' | 'iso';
  pngSize?: number;
  strict?: boolean;
  allowSelfIntersection?: boolean;
  /** When true, refuse built-in parametric template substitution if Sculta worker/CLI is offline or fails. */
  requireSculta?: boolean;
  standards?: Partial<WorkshopStandards>;
}

interface WorkerResponse {
  ok: boolean;
  engine?: string;
  elapsedMs?: number;
  error?: string;
  booleanApproximate?: boolean;
  glbBase64?: string | null;
  stepBase64?: string | null;
  previewPngBase64?: string | null;
  svg?: string | null;
  parts?: ScultaCompilePartPayload[];
  contacts?: ScultaRawContact[];
  warnings?: string[];
  lintClean?: boolean;
  lintFindings?: ScultaLintFinding[];
}

function isServerlessRuntime(): boolean {
  return Boolean(process.env.VERCEL);
}

function resolveLocalScultaCli(): string | null {
  if (isServerlessRuntime()) return null;
  const fromEnv = process.env.SCULTA_CLI_PATH?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  if (process.env.SCULTA_CLI_AUTO !== '1') return null;
  const binName = process.platform === 'win32' ? 'sculta.exe' : 'sculta';
  for (const dir of ['/usr/local/bin', '/usr/bin', path.join(process.cwd(), 'bin')]) {
    const candidate = path.join(dir, binName);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function inferCategory(
  req: ScultaCompileRequestPayload,
  templateId?: ScultaTemplateId,
): FabricationAssemblyManifest['category'] {
  if (req.category) return req.category;
  const entry = templateId ? getScultaTemplateEntry(templateId) : undefined;
  if (entry) return entry.category;
  if (req.hostWall) return 'wall-addon';
  return 'joinery';
}

function buildViewsFromGlbOrParts(
  glbBase64: string,
  manifest: FabricationAssemblyManifest,
) {
  try {
    const buf = Buffer.from(glbBase64, 'base64');
    const meshes = parseGlbMeshesMm(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    if (meshes.length > 0) {
      return buildAssemblyProjectedViews(meshes, manifest.parts);
    }
  } catch {
    // Fallback to part AABB projections if GLB mesh parsing hits an unsupported encoding
  }
  return buildProjectedViewsFromParts(manifest.parts);
}

function applyHostWallSurfaceConformance(
  glbBase64: string,
  manifest: FabricationAssemblyManifest,
  hostWall?: HostWallContextMm | null,
  referenceSkin?: ReferenceSkinOptions | null,
  basRelief?: BasReliefDisplacementSpec | null,
): {
  glbBase64: string;
  projectedViews: ReturnType<typeof buildViewsFromGlbOrParts>;
  wallMountBackOffsetMm?: number;
  curvedWallRadiusMm?: number;
  referenceCropUV?: [number, number, number, number];
  referenceSkinApplied?: boolean;
  basReliefSpec?: Record<string, unknown>;
  cncHeightmapPngBase64?: string;
} {
  const rawBytes = base64ToUint8(glbBase64);
  const bent = bendGlbToCurvedWall(rawBytes, hostWall, referenceSkin, basRelief);
  const finalBytes =
    bent.bent || bent.skinned || bent.sculptedRelief ? bent.glbBytes : enhanceScultaGlbMaterials(rawBytes);
  const finalBase64 = uint8ToBase64(finalBytes);
  if (bent.bent) {
    annotateManifestForCurvedWall(manifest, bent.radiusMm, bent.concave);
  }
  if (bent.sculptedRelief && basRelief) {
    const isPhotoDepth = Boolean(basRelief.heightmap?.dataBase64);
    const reliefSourceLabel = isPhotoDepth ? 'Depth Anything V2 photo heightmap' : basRelief.pattern;
    for (const part of manifest.parts) {
      if (/^relief[\s_]panel/i.test(part.name) || /bas_relief/i.test(part.group ?? '')) {
        part.isCurved = true;
        if (!part.cncOps.some((op) => op.label.includes('3D CNC'))) {
          part.cncOps.push({
            kind: 'curved',
            label: `3D CNC Relief (${reliefSourceLabel}, ${Math.round(basRelief.reliefDepthMm)}mm)`,
            depthMm: Math.round(basRelief.reliefDepthMm),
          });
        }
        const reliefNote = `3D CNC sculpted ${reliefSourceLabel} relief (${Math.round(basRelief.reliefDepthMm)} mm depth)`;
        part.notes = part.notes ? `${part.notes}; ${reliefNote}` : reliefNote;
      }
    }
    // Update overall assembly depth to reflect sculpted relief amplitude
    manifest.overallMm[1] = Math.round(manifest.overallMm[1] + basRelief.reliefDepthMm);
  }
  const projectedViews = buildViewsFromGlbOrParts(finalBase64, manifest);
  const compactReliefSpec =
    bent.sculptedRelief && basRelief
      ? {
          pattern: basRelief.pattern,
          vortexCentersUV: basRelief.vortexCentersUV,
          waveFrequency: basRelief.waveFrequency,
          waveAngleDeg: basRelief.waveAngleDeg,
          reliefDepthMm: basRelief.reliefDepthMm,
          horizontalSeams: basRelief.horizontalSeams,
          ...(basRelief.bounds ? { bounds: basRelief.bounds } : {}),
          ...(basRelief.referenceAspectRatio ? { referenceAspectRatio: basRelief.referenceAspectRatio } : {}),
          ...(basRelief.reliefCropUV ? { reliefCropUV: basRelief.reliefCropUV } : {}),
          ...(basRelief.heightmap
            ? {
                heightmapEngine: basRelief.heightmap.engine ?? 'depth-anything-v2-small',
                heightmapRevision: computeScultaGeometryRevision({ sourceScript: basRelief.heightmap.dataBase64 }),
                heightmapGrid: [basRelief.heightmap.width, basRelief.heightmap.height],
                heightmapAspect: basRelief.heightmap.sourceAspect,
              }
            : {}),
        }
      : undefined;
  return {
    glbBase64: finalBase64,
    projectedViews,
    wallMountBackOffsetMm: hostWall ? bent.mountBackOffsetMm : undefined,
    curvedWallRadiusMm: bent.bent ? bent.radiusMm : undefined,
    referenceCropUV: bent.skinned ? referenceSkin?.cropUV : undefined,
    referenceSkinApplied: bent.skinned,
    basReliefSpec: compactReliefSpec,
    cncHeightmapPngBase64: bent.sculptedRelief ? basRelief?.heightmap?.cncHeightmapPngBase64 : undefined,
  };
}

/**
 * Compiles a Sculta script or template through the configured engine chain:
 * `SCULTA_WORKER_URL` -> optional local `SCULTA_CLI_PATH` -> built-in parametric fallback.
 */
export async function compileScultaServerRequest(
  req: ScultaCompileRequestPayload,
  options: { requireSculta?: boolean; signal?: AbortSignal } = {},
): Promise<ScultaCompiledAssemblyResult & { workerError?: string }> {
  options.signal?.throwIfAborted();
  const started = Date.now();
  const assemblyId = req.assemblyId?.trim() || `sculta_${Date.now().toString(36)}`;
  // An edited script takes precedence over any original template identifier.
  const templateId = req.script?.trim() ? undefined : req.templateId;
  const entry = templateId ? getScultaTemplateEntry(templateId) : undefined;
  if (templateId && !entry) throw new Error('Unknown Sculta template.');
  const resolvedParams = templateId
    ? resolveTemplateParams(templateId, req.params, req.hostWall)
    : { ...(req.params ?? {}) };

  let sourceScript = '';
  if (typeof req.script === 'string' && req.script.trim().length > 0) {
    // Avoid reformatting assignments on export or rehydrate when no value changed.
    const changed: Record<string, number> = {};
    if (req.params) {
      for (const spec of extractScultaParamSchema(req.script)) {
        const value = req.params[spec.name];
        if (Number.isFinite(value) && value !== spec.value) changed[spec.name] = value;
      }
    }
    sourceScript = Object.keys(changed).length ? applyScultaParamOverrides(req.script, changed).script : req.script;
  } else if (templateId) {
    sourceScript = buildScultaTemplateScript(templateId, resolvedParams, req.hostWall);
  } else {
    throw new Error('Provide a Sculta script or choose a template.');
  }

  const displayName = req.name?.trim() || entry?.name || 'Parametric Assembly';
  const category = inferCategory(req, templateId);
  let workerError: string | undefined;
  let rejected = false;

  // Hydrate deterministic Depth Anything V2 heightmap on recompile / rehydrate if not already attached
  let resolvedBasRelief = req.basRelief ?? null;
  if (resolvedBasRelief && !resolvedBasRelief.heightmap && req.referenceImageDataUrl) {
    const hm = await tryExtractDepthReliefHeightmap(
      req.referenceImageDataUrl,
      resolvedBasRelief.reliefCropUV ?? req.referenceSkin?.cropUV,
      false,
      options.signal,
    );
    if (hm) {
      resolvedBasRelief = { ...resolvedBasRelief, heightmap: hm };
    }
  }

  const requireSculta = Boolean(options.requireSculta || req.requireSculta || !templateId);
  // Flatten Python-style list concatenations at compile time ONLY so the user's
  // editable parametric `sourceScript` stays intact for future W/D/H slider edits!
  const compileCode = flattenScultaListExpressions(sourceScript);
  const paramSchema = extractScultaParamSchema(sourceScript);
  const mergedParams: Record<string, number> = { ...resolvedParams };
  for (const sp of paramSchema) mergedParams[sp.name] = sp.value;

  function revisionFor(
    manifest: FabricationAssemblyManifest,
    adapted: ReturnType<typeof applyHostWallSurfaceConformance>,
    hasArtifacts: boolean,
  ) {
    const geometryRevision = computeScultaGeometryRevision({
      sourceScript,
      params: mergedParams,
      engine: manifest.sourceEngine,
      curvedWallRadiusMm: adapted.curvedWallRadiusMm,
      basReliefSpec: adapted.basReliefSpec,
      hostWallContext: req.hostWall,
    });
    manifest.designRevision = geometryRevision;
    const hasAssets = Boolean(req.assets && Object.keys(req.assets).length > 0);
    const deformedMeshOnly =
      hasAssets ||
      isDeformedMeshOnlySculta({
        sourceScript,
        curvedWallRadiusMm: adapted.curvedWallRadiusMm,
        basReliefSpec: adapted.basReliefSpec,
        hostWallContext: req.hostWall ?? undefined,
      });
    return {
      geometryRevision,
      deformedMeshOnly,
      artifactRevision: !deformedMeshOnly && hasArtifacts ? geometryRevision : undefined,
    };
  }

  // 1. Remote isolated GPLv3 Sculta HTTP worker (`SCULTA_WORKER_URL`)
  const workerUrl = process.env.SCULTA_WORKER_URL?.trim();
  if (workerUrl) {
    try {
      const token = process.env.SCULTA_WORKER_TOKEN?.trim();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;

      const hasAssets = Boolean(req.assets && Object.keys(req.assets).length > 0);
      const upstream = await fetch(`${workerUrl.replace(/\/+$/, '')}/v1/compile-assembly`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          code: compileCode,
          unit: 'mm',
          strict: req.strict === true,
          ...(req.allowSelfIntersection ? { allowSelfIntersection: true } : {}),
          includeStep: req.includeStep === true,
          includePng: req.includePng !== false,
          includeSvg: req.includeSvg === true,
          includeFeatures: true,
          includeLint: true,
          pngView: req.pngView ?? 'iso',
          pngSize: req.pngSize ?? 448,
          ...(hasAssets ? { assets: req.assets } : {}),
        }),
        signal: workerSignal(options.signal, hasAssets ? 60_000 : 30_000),
      });

      const data = (await upstream.json()) as WorkerResponse;
      options.signal?.throwIfAborted();
      if (upstream.ok && data.ok && data.glbBase64 && Array.isArray(data.parts) && data.parts.length > 0) {
        const lintFindings = Array.isArray(data.lintFindings) ? data.lintFindings : [];
        const booleanApproximate = Boolean(data.booleanApproximate);
        const lintClean = typeof data.lintClean === 'boolean' ? data.lintClean : lintFindings.length === 0;
        const manifest = extractFabricationManifestFromSculta({
          assemblyId,
          name: displayName,
          category,
          templateId,
          boqRef: req.boqRef,
          hostWallId: req.hostWall?.wallId,
          sourceScript,
          sourceEngine: 'sculta-worker',
          parts: data.parts,
          contacts: data.contacts ?? [],
          warnings: data.warnings ?? [],
          lintClean,
          lintFindings,
          booleanApproximate,
          standards: req.standards,
        });
        const adapted = applyHostWallSurfaceConformance(
          data.glbBase64,
          manifest,
          req.hostWall,
          req.referenceSkin,
          resolvedBasRelief,
        );
        const projectedViews = adapted.projectedViews;
        manifest.projectedViews = projectedViews;
        const revision = revisionFor(manifest, adapted, !!(data.stepBase64 || (req.includeSvg && data.svg)));
        // Post-CAD mesh deformation invalidates pre-deformation flat STEP/SVG exports.
        const safeStepBase64 = revision.deformedMeshOnly ? null : (data.stepBase64 ?? null);
        const safeSvg = revision.deformedMeshOnly ? null : (data.svg ?? null);

        return {
          ok: true,
          engine: 'sculta-worker',
          elapsedMs: Date.now() - started,
          templateId,
          script: sourceScript,
          params: mergedParams,
          paramSchema: paramSchema.length > 0 ? paramSchema : (entry?.paramSpecs ?? []),
          glbBase64: adapted.glbBase64,
          stepBase64: safeStepBase64,
          previewPngBase64: data.previewPngBase64 ?? null,
          ...(req.includeSvg ? { svg: safeSvg } : {}),
          manifest,
          projectedViews,
          warnings: manifest.warnings,
          lintClean,
          lintFindings,
          booleanApproximate,
          ...revision,
          wallMountBackOffsetMm: adapted.wallMountBackOffsetMm,
          curvedWallRadiusMm: adapted.curvedWallRadiusMm,
          referenceCropUV: adapted.referenceCropUV,
          referenceSkinApplied: adapted.referenceSkinApplied,
          basReliefSpec: adapted.basReliefSpec,
          ...(adapted.cncHeightmapPngBase64 ? { cncHeightmapPngBase64: adapted.cncHeightmapPngBase64 } : {}),
        };
      }
      workerError = data.error || `Sculta worker HTTP ${upstream.status}`;
      // Older workers reported thrown parser errors as HTTP 500.
      rejected = data.ok === false && (upstream.status === 422 ||
        (upstream.status === 500 && /^line \d+:/i.test(workerError)));
      console.warn('[Sculta] CAD worker rejected request', workerError);
    } catch (err) {
      options.signal?.throwIfAborted();
      workerError = err instanceof Error ? err.message : String(err);
      console.warn('[Sculta] Remote worker unreachable; falling back:', workerError);
    }
  }

  // 2. Optional self-hosted local Sculta CLI (never executed on Vercel)
  const localCli = resolveLocalScultaCli();
  if (!localCli && process.env.VERCEL && process.env.SCULTA_CLI_PATH?.trim()) {
    console.warn('[Sculta] Local SCULTA_CLI_PATH skipped on Vercel (set SCULTA_WORKER_URL for remote Sculta compilation)');
  }
  if (localCli) {
    const cliDir = await mkdtemp(path.join(os.tmpdir(), 'db-sculta-'));
    try {
      const scriptPath = path.join(cliDir, 'assembly.sculta');
      const glbPath = path.join(cliDir, 'assembly.glb');
      const stepPath = path.join(cliDir, 'assembly.step');
      const pngPath = path.join(cliDir, 'preview.png');
      await writeFile(scriptPath, compileCode, 'utf8');

      const args = ['eval', scriptPath, '--unit', 'mm', '--scene', '--out', glbPath];
      if (req.includeStep) args.push('--out', stepPath);
      if (req.includePng !== false) args.push('--render', pngPath);

      await execFileAsync(localCli, args, { cwd: cliDir, timeout: 30_000, maxBuffer: 16 * 1024 * 1024, signal: options.signal });

      if (existsSync(glbPath)) {
        const glbBuf = await readFile(glbPath);
        const glbBase64 = glbBuf.toString('base64');
        const stepBase64 = req.includeStep && existsSync(stepPath) ? (await readFile(stepPath)).toString('base64') : null;
        const previewPngBase64 = existsSync(pngPath) ? (await readFile(pngPath)).toString('base64') : null;

        const meshes = parseGlbMeshesMm(new Uint8Array(glbBuf.buffer, glbBuf.byteOffset, glbBuf.byteLength));
        const parts: ScultaCompilePartPayload[] = meshes.map((m) => {
          let minX = Infinity, minY = Infinity, minZ = Infinity;
          let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
          for (const v of m.verts) {
            if (v.x < minX) minX = v.x;
            if (v.y < minY) minY = v.y;
            if (v.z < minZ) minZ = v.z;
            if (v.x > maxX) maxX = v.x;
            if (v.y > maxY) maxY = v.y;
            if (v.z > maxZ) maxZ = v.z;
          }
          const sx = Math.max(1, maxX - minX);
          const sy = Math.max(1, maxY - minY);
          const sz = Math.max(1, maxZ - minZ);
          return {
            name: m.name,
            group: m.group,
            invariants: {
              verts: m.verts.length,
              faces: m.tris.length,
              watertight: true,
              non_manifold_edges: 0,
              volume: sx * sy * sz,
              surface_area: 2 * (sx * sy + sy * sz + sz * sx),
              bbox_min: [minX, minY, minZ],
              bbox_max: [maxX, maxY, maxZ],
              size: [sx, sy, sz],
            },
          };
        });

        if (parts.length > 0) {
          const manifest = extractFabricationManifestFromSculta({
            assemblyId,
            name: displayName,
            category,
            templateId,
            boqRef: req.boqRef,
            hostWallId: req.hostWall?.wallId,
            sourceScript,
            sourceEngine: 'sculta-cli',
            parts,
            standards: req.standards,
          });
          const adapted = applyHostWallSurfaceConformance(
            glbBase64,
            manifest,
            req.hostWall,
            req.referenceSkin,
            resolvedBasRelief,
          );
          const projectedViews = adapted.projectedViews;
          manifest.projectedViews = projectedViews;
          options.signal?.throwIfAborted();
          const revision = revisionFor(manifest, adapted, !!stepBase64);
          return {
            ok: true,
            engine: 'sculta-cli',
            elapsedMs: Date.now() - started,
            templateId,
            script: sourceScript,
            params: mergedParams,
            paramSchema: paramSchema.length > 0 ? paramSchema : (entry?.paramSpecs ?? []),
            glbBase64: adapted.glbBase64,
            stepBase64: revision.deformedMeshOnly ? null : stepBase64,
            ...revision,
            previewPngBase64,
            manifest,
            projectedViews,
            warnings: manifest.warnings,
            wallMountBackOffsetMm: adapted.wallMountBackOffsetMm,
            curvedWallRadiusMm: adapted.curvedWallRadiusMm,
            referenceCropUV: adapted.referenceCropUV,
            referenceSkinApplied: adapted.referenceSkinApplied,
            basReliefSpec: adapted.basReliefSpec,
          };
        }
      }
    } catch (err) {
      options.signal?.throwIfAborted();
      workerError = workerError || (err instanceof Error ? err.message : String(err));
      console.warn('[Sculta] Local CLI failed; falling back:', err instanceof Error ? err.message : String(err));
    } finally {
      await rm(cliDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  if (requireSculta || !templateId) {
    if (rejected && workerError) throw new ScultaScriptRejected(workerError);
    throw new Error(
      workerError
        ? `Sculta CAD worker could not compile this custom model: ${workerError}`
        : 'Sculta CAD worker is unavailable. Custom scripts cannot fall back to a substitute template.',
    );
  }
  // 3. Built-in pure-TS parametric fallback (ONLY for explicitly requested templates when Sculta is offline)
  const fallback = compileFallbackParametricAssembly({
    assemblyId,
    name: displayName,
    templateId,
    params: resolvedParams,
    hostWall: req.hostWall,
    referenceSkin: req.referenceSkin,
    boqRef: req.boqRef,
    standards: req.standards,
  });

  return {
    ...fallback,
    warnings: workerError
      ? [...fallback.warnings, `Compiled with built-in parametric fallback (${workerError}).`]
      : fallback.warnings,
    workerError,
  };
}
