// apps/design-build-editor/src/features/sculta/compile-sculta-client.ts
// Client-side bridge for compiling, generating, installing, live-updating, and
// rehydrating Sculta parametric models (booths, custom furniture, elevation wall
// addons & decorative addons) as persisted Pascal ItemNodes.

import { ItemNode, WallNode } from '@pascal-app/core';
import { partFrame, wallSection, wallTypes, worldPlan, type NativeWall } from './booth-rebuild';
import type { EditableBoothPart } from './booth-geometry-edit';
import type { AnyNode } from '@pascal-app/core';
import { getPascalStores } from 'design-build-simplified-viewer-shell';
import {
  applyScultaParamOverrides,
  type HostWallContextMm,
  type ScultaAssemblyMetadata,
} from 'design-build-export-services';
import { uid } from '@/harness/ai-scene-install/helpers';
import { providerRequestHeaders } from '../providers/browser-provider-store';
import { getActiveArchitecturalFeatures } from '../furniture/architectural-features';
import { COMMERCIAL_GLB_BY_SLUG } from '../furniture/commercial-glb-catalog';
import { registerManagedGlbBlob } from '../furniture/plan-furniture';
import type { BoothLibraryFurnitureItem } from './clean-cad-booth';
import { makeBoothEditId, type PersistedBoothProcess } from './booth-process-state';
import { structureCad, type StructureDesign } from './structure-cad';
import { previewStructureMount, type StructureAddon } from './structure-mount';
import { photoWallSchema } from './photo-wall-fit';
import { photoWallCad } from './photo-wall-cad';
import { base64ToUint8 } from './glb-box-builder';
import {
  computeScultaGeometryRevision,
  currentGeometryRevision,
  hasCurrentCadArtifacts,
  hasExternalMeshLoad,
  hashGlbOverrideBase64,
  isDeformedMeshOnlySculta,
  isExactCadEngine,
  resolveScultaSourceAssets,
} from './geometry-revision';
import { loadCachedScultaGlb, matchesScultaGlb, saveCachedScultaGlb } from './sculta-glb-cache';
import { appendBoothEditEntry, readBoothProcessFromNode } from './booth-process-state';
import type { ReferenceSkinOptions } from './glb-wall-bend';
import type { BasReliefDisplacementSpec } from './spec-to-sculta';
import {
  extractSceneDesignContext,
  type SceneDesignContext,
} from './scene-context';
import {
  extractHostWallContext,
  type ExtractedHostWallGeometry,
} from './wall-context';
import {
  compileFallbackParametricAssembly,
  getScultaTemplateEntry,
  matchingScultaTemplate,
  matchPromptToScultaTemplate,
  type ScultaCompiledAssemblyResult,
  type ScultaTemplateId,
} from './sculta-templates';

export { extractSceneDesignContext, type SceneDesignContext };
export { extractHostWallContext, type ExtractedHostWallGeometry };

export { resizeReferenceImageFile } from './wall-image';

type SceneLike = {
  nodes: Record<string, Record<string, unknown>>;
  createNodes: (ops: { node: unknown; parentId?: string }[]) => void;
  updateNode: (id: string, data: unknown) => void;
  deleteNodes: (ids: string[]) => void;
};

function getScene(): SceneLike {
  return getPascalStores().useScene.getState() as unknown as SceneLike;
}

function resolveActiveLevelId(nodes: Record<string, Record<string, unknown>>, fallbackParentId?: string): string | null {
  if (fallbackParentId && nodes[fallbackParentId]?.type === 'level') return fallbackParentId;
  for (const n of Object.values(nodes)) {
    if (n?.type === 'wall' && typeof n.parentId === 'string') return n.parentId;
  }
  for (const [id, n] of Object.entries(nodes)) {
    if (n?.type === 'level') return id;
  }
  return null;
}

export async function compileScultaViaApi(payload: {
  assemblyId: string;
  assets?: Record<string, string>;
  allowSelfIntersection?: boolean;
  photoCad?: boolean;
  photoWall?: Record<string, unknown>;
  name?: string;
  category?: 'booth' | 'kiosk' | 'stand' | 'installation' | 'joinery' | 'wall-addon' | 'furniture' | 'ceiling-feature';
  templateId?: ScultaTemplateId;
  script?: string;
  params?: Record<string, number>;
  hostWall?: HostWallContextMm | null;
  referenceSkin?: ReferenceSkinOptions | null;
  basRelief?: BasReliefDisplacementSpec | null;
  referenceImageDataUrl?: string;
  includeStep?: boolean;
  includeSvg?: boolean;
  includePng?: boolean;
  boqRef?: string;
}): Promise<ScultaCompiledAssemblyResult> {
  if (payload.photoCad || payload.photoWall) {
    // Reuse the normalized fit on every subsequent edit. Never replace a
    // saved photo wall with the generic template when a worker is unavailable.
    const res = await fetch('/api/models/sculta/photo-wall', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assemblyId: payload.assemblyId,
        hostWall: payload.hostWall,
        photoWall: payload.photoWall,
        keepAspect: true,
        params: payload.params,
        includeStep: payload.includeStep,
        applyReferenceSkin: !!payload.referenceSkin,
        referenceImageDataUrl: payload.photoWall && !payload.referenceSkin ? undefined : payload.referenceImageDataUrl,
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok || !data.photoWall || !data.glbBase64 || !data.manifest || data.engine === 'parametric-ts') {
      throw new Error(data?.error || `Photo wall could not be built (HTTP ${res.status}). Try a smaller, clearer wall crop.`);
    }
    return data;
  }
  const requireSculta = !!payload.script?.trim() || !payload.templateId;
  try {
    const res = await fetch('/api/models/sculta', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, requireSculta }),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok && data.glbBase64 && data.manifest &&
        (isExactCadEngine(data.engine) || (!requireSculta && data.templateId === payload.templateId))) {
      return data;
    }
    if (requireSculta) throw new Error(data?.error || 'Custom scripts require a Sculta CAD worker. No substitute was installed.');
  } catch (error) {
    if (requireSculta) throw error;
  }
  return compileFallbackParametricAssembly(payload);
}

export async function generateScultaViaApi(payload: {
  prompt?: string;
  assemblyId?: string;
  placement?: 'floor' | 'wall-side';
  hostWall?: HostWallContextMm | null;
  sceneContext?: SceneDesignContext | null;
  baseScript?: string;
  referenceImageDataUrl?: string;
  referenceImageTitle?: string;
  applyReferenceSkin?: boolean;
  forceDepthRelief?: boolean;
  includeStep?: boolean;
}): Promise<ScultaCompiledAssemblyResult> {
  const assemblyId = payload.assemblyId || uid('sculta');
  try {
    let aiHeaders: Record<string, string> = {};
    try {
      if (!payload.forceDepthRelief) aiHeaders = providerRequestHeaders('extraction');
    } catch {
      aiHeaders = {};
    }
    const res = await fetch('/api/models/sculta/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...aiHeaders },
      body: JSON.stringify({ ...payload, assemblyId }),
    });
    if (payload.forceDepthRelief) {
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data.glbBase64 || !data.manifest || !data.basReliefSpec?.heightmapEngine) {
        throw new Error(data?.error || 'Carving failed. Check the Depth and Sculta workers and retry.');
      }
      return data;
    }
    if (res.ok) {
      const data = (await res.json()) as ScultaCompiledAssemblyResult;
      if (payload.baseScript && (!isExactCadEngine(data.engine) || data.templateId)) {
        throw new Error('The edit returned a template. The existing assembly was kept.');
      }
      if (data?.ok && data.glbBase64 && data.manifest) {
        return data;
      }
    }
  } catch (error) {
    if (payload.forceDepthRelief || payload.baseScript) throw error;
    // Fallback to matched template
  }
  if (payload.baseScript) throw new Error('Sculta could not refine the existing assembly.');
  const matched = matchPromptToScultaTemplate(payload.prompt || payload.referenceImageTitle || '', payload.placement);
  const fallback = compileFallbackParametricAssembly({
    assemblyId,
    name: (payload.prompt || payload.referenceImageTitle || '').slice(0, 48).trim() || getScultaTemplateEntry(matched)?.name,
    templateId: matched,
    hostWall: payload.hostWall,
  });
  return {
    ...fallback,
    aiSynthesized: false,
    aiNote: 'Offline fallback template used (server unreachable).',
  };
}

/** Strips all `undefined` keys recursively so Pascal's strict `JsonValue` Zod metadata schema always passes. */
function sanitizeJsonMetadata<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function buildAssemblyMetadata(
  compiled: ScultaCompiledAssemblyResult,
  hostWall?: HostWallContextMm | null,
  refImage?: { dataUrl?: string; title?: string },
  extra?: { meshOverrideHash?: string; forceDeformedMeshOnly?: boolean },
): ScultaAssemblyMetadata {
  const manifest = {
    ...compiled.manifest,
    projectedViews: compiled.projectedViews ?? compiled.manifest.projectedViews,
  };
  const deformedMeshOnly =
    Boolean(extra?.forceDeformedMeshOnly) ||
    isDeformedMeshOnlySculta({
      ...compiled,
      sourceScript: compiled.script,
      meshOverrideHash: extra?.meshOverrideHash,
      hostWallContext: hostWall ?? undefined,
    });
  const geometryRevision = computeScultaGeometryRevision({
    sourceScript: compiled.script,
    params: compiled.params,
    engine: compiled.engine,
    curvedWallRadiusMm: compiled.curvedWallRadiusMm,
    basReliefSpec: compiled.basReliefSpec,
    hostWallContext: hostWall ?? null,
    meshOverrideHash: extra?.meshOverrideHash,
  });
  manifest.designRevision = geometryRevision;
  const exact = !deformedMeshOnly && isExactCadEngine(compiled.engine) &&
    (!compiled.geometryRevision || compiled.geometryRevision === geometryRevision) &&
    (!compiled.artifactRevision || compiled.artifactRevision === geometryRevision);
  const safeStep = exact ? compiled.stepBase64 : undefined;
  const safeSvg = exact ? compiled.svg : undefined;
  const artifactRevision = safeStep || safeSvg ? geometryRevision : undefined;

  const raw: ScultaAssemblyMetadata = {
    ...(compiled.photoWall ? { photoWall: compiled.photoWall } : {}),
    engineVersion: compiled.engine === 'sculta-worker' ? 'sculta-0.4.6' : compiled.engine,
    ...(compiled.templateId ? { templateId: compiled.templateId } : {}),
    sourceScript: compiled.script,
    params: compiled.params,
    paramSchema: compiled.paramSchema,
    ...(compiled.sourceAssets ? { sourceAssets: compiled.sourceAssets } : {}),
    ...(hostWall ? { hostWallContext: hostWall } : {}),
    manifest,
    ...(compiled.previewPngBase64 ? { previewPngDataUrl: `data:image/png;base64,${compiled.previewPngBase64}` } : {}),
    ...(refImage?.dataUrl ? { referenceImageDataUrl: refImage.dataUrl } : {}),
    ...(refImage?.title ? { referenceImageTitle: refImage.title } : {}),
    ...(compiled.referenceCropUV ? { referenceCropUV: compiled.referenceCropUV } : {}),
    ...(typeof compiled.referenceSkinApplied === 'boolean'
      ? { referenceSkinEnabled: compiled.referenceSkinApplied }
      : {}),
    ...(compiled.basReliefSpec ? { basReliefSpec: compiled.basReliefSpec } : {}),
    ...(compiled.cncHeightmapPngBase64 ? { cncHeightmapPngBase64: compiled.cncHeightmapPngBase64 } : {}),
    ...(typeof compiled.wallMountBackOffsetMm === 'number' && Number.isFinite(compiled.wallMountBackOffsetMm)
      ? { wallMountBackOffsetMm: compiled.wallMountBackOffsetMm }
      : {}),
    ...(typeof compiled.curvedWallRadiusMm === 'number' && Number.isFinite(compiled.curvedWallRadiusMm)
      ? { curvedWallRadiusMm: compiled.curvedWallRadiusMm }
      : {}),
    ...(typeof compiled.aiSynthesized === 'boolean' ? { aiSynthesized: compiled.aiSynthesized } : {}),
    ...(compiled.aiNote ? { aiNote: compiled.aiNote } : {}),
    geometryRevision,
    ...(artifactRevision ? { artifactRevision } : {}),
    ...(deformedMeshOnly ? { deformedMeshOnly: true } : {}),
    ...(extra?.meshOverrideHash ? { meshOverrideHash: extra.meshOverrideHash } : {}),
    ...(safeStep ? { stepBase64: safeStep } : {}),
    ...(safeSvg ? { blueprintSvg: safeSvg } : {}),
    ...(typeof compiled.lintClean === 'boolean' ? { lintClean: compiled.lintClean } : {}),
    ...(compiled.lintFindings?.length ? { lintFindings: compiled.lintFindings } : {}),
    ...(compiled.booleanApproximate ? { booleanApproximate: true } : {}),
  };
  return sanitizeJsonMetadata(raw);
}

function dimensionsMFromManifest(compiled: ScultaCompiledAssemblyResult): [number, number, number] {
  const [wMm, dMm, hMm] = compiled.manifest.overallMm;
  return [
    Math.max(0.05, Number((wMm / 1000).toFixed(4))),
    Math.max(0.05, Number((hMm / 1000).toFixed(4))),
    Math.max(0.05, Number((dMm / 1000).toFixed(4))),
  ];
}

function wallMountHeightM(compiled: ScultaCompiledAssemblyResult): number {
  // Pascal renders the original GLB coordinates. Floating photo features
  // already carry their floor elevation, even without a full wall sheet.
  if (compiled.photoWall?.preservePaint) return 0;
  const mm = compiled.params.MOUNT_Z;
  return Number.isFinite(mm) ? Math.max(0, mm / 1000) : 0;
}

function computeWallMountedPose(
  wallGeom: NonNullable<ReturnType<typeof extractHostWallContext>>,
  side: 'front' | 'back',
  depthM: number,
  mountZM: number,
  wallMountBackOffsetMm?: number,
): { position: [number, number, number]; rotation: [number, number, number] } {
  const sgn = side === 'front' ? 1 : -1;
  // Use exact unbent back-plane offset when available so curved wall addons (and
  // AI scripts with arbitrary Y centering) seat cleanly on the wall arc midpoint.
  // Curved Pascal walls are tessellated into 24 polygonal chord facets, so give
  // curved walls 12 mm furring clearance (vs 4 mm on flat walls) to prevent any
  // chord-vs-arc z-fighting speckles.
  const backOffsetM =
    typeof wallMountBackOffsetMm === 'number' && Number.isFinite(wallMountBackOffsetMm)
      ? wallMountBackOffsetMm / 1000
      : depthM / 2;
  const clearanceM = wallGeom.isCurved ? 0.012 : 0.004;
  const faceDist = wallGeom.halfThicknessM + backOffsetM + clearanceM;
  const x = wallGeom.midX + wallGeom.nx * faceDist * sgn;
  const z = wallGeom.midZ + wallGeom.nz * faceDist * sgn;
  const rotY = sgn === 1 ? -wallGeom.angle : -wallGeom.angle + Math.PI;
  return {
    position: [Number(x.toFixed(4)), Number(mountZM.toFixed(4)), Number(z.toFixed(4))],
    rotation: [0, Number(rotY.toFixed(5)), 0],
  };
}

/**
 * Compiles and installs an opening-aware Sculta parametric wall addon or
 * decorative elevation addon directly onto a host Pascal WallNode.
 */
export async function installScultaWallAddon(opts: {
  wallId: string;
  photoCad?: boolean;
  photoWall?: Record<string, unknown>;
  expectedWall?: string;
  isCurrent?: () => boolean;
  templateId?: ScultaTemplateId;
  script?: string;
  prompt?: string;
  locationDescription?: string;
  referenceImageDataUrl?: string;
  referenceImageTitle?: string;
  forceDepthRelief?: boolean;
  side?: 'front' | 'back';
  params?: Record<string, number>;
  includeSvg?: boolean;
  name?: string;
  onInvalidate?: () => void;
}): Promise<{ nodeId: string; compiled: ScultaCompiledAssemblyResult } | null> {
  const scene = getScene();
  const nodes = scene.nodes ?? {};
  const side: 'front' | 'back' = opts.side ?? 'front';
  const wallGeom = extractHostWallContext(opts.wallId, nodes, side);
  if (!wallGeom) return null;
  const revision = JSON.stringify(wallGeom);
  if (opts.expectedWall && revision !== opts.expectedWall) throw new Error('Wall changed. Check the preview again.');

  const levelId = resolveActiveLevelId(nodes, wallGeom.parentId);
  if (!levelId) return null;

  const usePhoto = !!(opts.photoCad || opts.photoWall);
  const sceneContext = usePhoto ? undefined : extractSceneDesignContext(nodes, {
    hostWall: wallGeom.context,
    wallMidM: [wallGeom.midX, wallGeom.midZ],
    archFeatures: getActiveArchitecturalFeatures(),
    locationDescription: opts.locationDescription,
  });

  const nodeId = uid('item');
  const compiled = usePhoto
    ? await compileScultaViaApi({
        assemblyId: nodeId,
        photoCad: true,
        photoWall: opts.photoWall,
        referenceImageDataUrl: opts.referenceImageDataUrl,
        params: opts.params,
        hostWall: wallGeom.context,
        includeStep: true,
      })
    : opts.prompt || opts.referenceImageDataUrl
      ? await generateScultaViaApi({
          assemblyId: nodeId,
          prompt: opts.prompt,
          placement: 'wall-side',
          hostWall: wallGeom.context,
          sceneContext,
          referenceImageDataUrl: opts.referenceImageDataUrl,
          referenceImageTitle: opts.referenceImageTitle,
          applyReferenceSkin: false,
          forceDepthRelief: opts.forceDepthRelief === true,
          includeStep: true,
        })
      : opts.script
        ? await compileScultaViaApi({
            assemblyId: nodeId,
            name: opts.name,
            script: opts.script,
            params: opts.params,
            hostWall: wallGeom.context,
            includeStep: true,
            includeSvg: opts.includeSvg ?? true,
          })
        : await compileScultaViaApi({
            assemblyId: nodeId,
            name: opts.name,
            templateId: opts.templateId ?? 'wall-fluted-slats',
            params: opts.params,
            hostWall: wallGeom.context,
            includeStep: true,
            includeSvg: opts.includeSvg,
            includePng: true,
          });

  if (opts.isCurrent && !opts.isCurrent()) return null;
  if (revision !== JSON.stringify(extractHostWallContext(opts.wallId, getScene().nodes, side))) {
    throw new Error('Wall or openings changed while building. Check the new preview and apply again.');
  }
  const glbBytes = base64ToUint8(compiled.glbBase64);
  const src = registerManagedGlbBlob(glbBytes);
  const dimsM = dimensionsMFromManifest(compiled);
  const mountZM = wallMountHeightM(compiled);
  const pose = computeWallMountedPose(wallGeom, side, dimsM[2], mountZM, compiled.wallMountBackOffsetMm);
  const displayName = opts.name || compiled.manifest.name || 'Wall Addon';
  const scultaMeta = buildAssemblyMetadata(compiled, wallGeom.context, {
    dataUrl: opts.referenceImageDataUrl,
    title: opts.referenceImageTitle,
  });

  const parsed = ItemNode.parse({
    id: nodeId,
    name: displayName,
    parentId: levelId,
    position: pose.position,
    rotation: pose.rotation,
    wallId: opts.wallId,
    wallT: 0.5,
    side,
    asset: {
      id: `sculta-${compiled.templateId ?? 'custom'}`,
      category: 'decor',
      name: displayName,
      thumbnail: '',
      src,
      dimensions: dimsM,
      attachTo: 'wall-side',
      rotation: [0, 0, 0],
    },
    metadata: {
      source: 'sculta-parametric',
      pieceId: nodeId,
      kind: 'joinery',
      subtype: compiled.templateId ?? 'wall-addon',
      customModel: true,
      scultaAssembly: scultaMeta,
    },
  });

  scene.createNodes([{ node: parsed as AnyNode, parentId: levelId }]);
  opts.onInvalidate?.();
  return { nodeId, compiled };
}

/**
 * Compiles and installs (or upgrades an existing ItemNode into) a floor-standing
 * Sculta parametric model (booth, reception counter, island, wardrobe, or AI bespoke model).
 */
export async function installScultaFloorAssembly(opts: {
  templateId?: ScultaTemplateId;
  script?: string;
  category?: 'booth' | 'kiosk' | 'stand' | 'installation' | 'joinery' | 'wall-addon' | 'furniture' | 'ceiling-feature';
  kind?: 'joinery' | 'booth';
  subtype?: string;
  boothGroupId?: string;
  floorMode?: string;
  prompt?: string;
  locationDescription?: string;
  referenceImageDataUrl?: string;
  referenceImageTitle?: string;
  params?: Record<string, number>;
  includeSvg?: boolean;
  name?: string;
  position?: [number, number, number];
  rotationY?: number;
  replaceNodeId?: string;
  overrideGlbBase64?: string;
  overridePreviewPngBase64?: string;
  overrideOverallMm?: [number, number, number];
  precompiled?: ScultaCompiledAssemblyResult;
  stageLog?: Array<{
    stage: string;
    label: string;
    partCount: number;
    clashCount: number;
    verified: boolean;
    note?: string;
  }>;
  engineLabel?: string;
  onInvalidate?: () => void;
}): Promise<{ nodeId: string; compiled: ScultaCompiledAssemblyResult } | null> {
  const scene = getScene();
  const nodes = scene.nodes ?? {};
  const existing = opts.replaceNodeId ? nodes[opts.replaceNodeId] : undefined;
  const levelId = resolveActiveLevelId(nodes, typeof existing?.parentId === 'string' ? existing.parentId : undefined);
  if (!levelId) return null;

  const sceneContext = extractSceneDesignContext(nodes, {
    targetNodeId: opts.replaceNodeId,
    archFeatures: getActiveArchitecturalFeatures(),
    locationDescription: opts.locationDescription,
  });

  const nodeId = existing ? opts.replaceNodeId! : uid('item');
  const resolvedKind = opts.kind ?? 'joinery';
  const compiled = opts.precompiled
    ? opts.precompiled
    : opts.script
      ? await compileScultaViaApi({
          assemblyId: nodeId,
          name: opts.name,
          category: opts.category ?? (resolvedKind === 'booth' ? 'booth' : undefined),
          script: opts.script,
          params: opts.params,
          includeStep: true,
          includeSvg: opts.includeSvg ?? true,
        })
    : opts.prompt || opts.referenceImageDataUrl
      ? await generateScultaViaApi({
          assemblyId: nodeId,
          prompt: opts.prompt,
          placement: 'floor',
          sceneContext,
          referenceImageDataUrl: opts.referenceImageDataUrl,
          referenceImageTitle: opts.referenceImageTitle,
          applyReferenceSkin: false,
          includeStep: true,
        })
      : await compileScultaViaApi({
          assemblyId: nodeId,
          name: opts.name,
          category: opts.category ?? (resolvedKind === 'booth' ? 'booth' : undefined),
          templateId: opts.templateId ?? 'exhibition-booth',
          params: opts.params,
          includeStep: true,
          includeSvg: opts.includeSvg,
          includePng: true,
        });

  const effectiveGlbBase64 = opts.overrideGlbBase64 ?? compiled.glbBase64;
  const isMeshBacked = Boolean(opts.overrideGlbBase64) || hasExternalMeshLoad(compiled.script);
  const meshOverrideHash = isMeshBacked ? hashGlbOverrideBase64(effectiveGlbBase64) : undefined;
  const glbBytes = base64ToUint8(effectiveGlbBase64);
  const src = registerManagedGlbBlob(glbBytes);
  const sourceAssets = hasExternalMeshLoad(compiled.script)
    ? resolveScultaSourceAssets(compiled.script, compiled.sourceAssets)
    : null;
  const effectiveCompiled: ScultaCompiledAssemblyResult = {
    ...compiled,
    sourceAssets: sourceAssets ?? undefined,
    previewPngBase64: opts.overridePreviewPngBase64 ?? compiled.previewPngBase64,
  };
  const dimsM: [number, number, number] = opts.overrideOverallMm
    ? [
        Math.max(0.05, Number((opts.overrideOverallMm[0] / 1000).toFixed(4))),
        Math.max(0.05, Number((opts.overrideOverallMm[2] / 1000).toFixed(4))),
        Math.max(0.05, Number((opts.overrideOverallMm[1] / 1000).toFixed(4))),
      ]
    : dimensionsMFromManifest(compiled);
  const displayName = opts.name || compiled.manifest.name || 'Parametric Joinery';
  const scultaMeta = buildAssemblyMetadata(
    effectiveCompiled,
    null,
    {
      dataUrl: opts.referenceImageDataUrl,
      title: opts.referenceImageTitle,
    },
    isMeshBacked ? { meshOverrideHash, forceDeformedMeshOnly: true } : undefined,
  );
  if (scultaMeta.deformedMeshOnly && scultaMeta.geometryRevision) {
    void saveCachedScultaGlb(scultaMeta.geometryRevision, glbBytes);
  }
  const resolvedSubtype =
    opts.subtype ??
    compiled.templateId ??
    (resolvedKind === 'booth' ? 'free-sculta-booth' : 'custom-joinery');
  const boothMeta =
    resolvedKind === 'booth'
      ? {
          placementId: nodeId,
          boothGroupId: opts.boothGroupId ?? nodeId,
          boothTitle: displayName,
          floorMode: opts.floorMode ?? 'raised-rect-plinth',
        }
      : {};

  const nowIso = new Date().toISOString();
  const buildModel = opts.engineLabel ?? (scultaMeta.deformedMeshOnly ? 'Booth mesh' : 'Staged Clay CAD');
  const partCount = compiled.manifest.instances?.length ??
    compiled.manifest.parts.reduce((sum, part) => sum + (part.qty ?? 1), 0);
  const clashCount = compiled.manifest.clashCount;
  const persistedProcess: PersistedBoothProcess | undefined =
    opts.stageLog && opts.stageLog.length > 0
      ? {
          version: 1,
          boothGroupId: opts.boothGroupId ?? nodeId,
          title: displayName,
          status: 'completed',
          modelUsed: buildModel,
          exportStatus: scultaMeta.deformedMeshOnly ? 'mesh-only' :
            hasCurrentCadArtifacts(scultaMeta) && scultaMeta.stepBase64 && scultaMeta.blueprintSvg ? 'complete' : 'missing-step-svg',
          referenceImageDataUrl: opts.referenceImageDataUrl,
          referenceImageTitle: opts.referenceImageTitle,
          previewPngDataUrl: effectiveCompiled.previewPngBase64
            ? `data:image/png;base64,${effectiveCompiled.previewPngBase64}`
            : undefined,
          stages: opts.stageLog.map((s) => ({
            id: s.stage,
            shortLabel: s.label,
            title: s.label,
            status: 'done' as const,
            detail: s.note,
            partCount: s.partCount,
            clashCount: s.clashCount,
          })),
          stagesCompleted: opts.stageLog.length,
          totalStages: opts.stageLog.length,
          warnings: compiled.manifest.warnings ?? [],
          editHistory: [
            {
              id: makeBoothEditId('build'),
              at: nowIso,
              kind: 'build',
              summary: `Built ${scultaMeta.deformedMeshOnly ? 'booth mesh' : 'booth'} (${partCount} ${partCount === 1 ? 'part' : 'parts'} · ${clashCount} ${clashCount === 1 ? 'clash' : 'clashes'})`,
              partCount,
              clashCount,
              modelUsed: buildModel,
            },
          ],
          createdAt: nowIso,
          updatedAt: nowIso,
        }
      : undefined;

  if (existing) {
    const prevAsset = (existing.asset ?? {}) as Record<string, unknown>;
    const prevMeta = (existing.metadata ?? {}) as Record<string, unknown>;
    scene.updateNode(nodeId, {
      name: displayName,
      asset: {
        ...prevAsset,
        id: `sculta-${compiled.templateId ?? 'custom'}`,
        name: displayName,
        src,
        dimensions: dimsM,
      },
      metadata: {
        ...prevMeta,
        customModel: true,
        kind: resolvedKind,
        subtype: opts.subtype ?? compiled.templateId ?? prevMeta.subtype ?? (resolvedKind === 'booth' ? 'free-sculta-booth' : 'custom-joinery'),
        ...boothMeta,
        scultaAssembly: scultaMeta,
        ...(persistedProcess ? { boothProcess: persistedProcess } : {}),
      },
    });
  } else {
    // Default position: centroid of walls if none supplied
    let pos: [number, number, number] = opts.position ?? [0, 0, 0];
    if (!opts.position) {
      let sx = 0, sz = 0, n = 0;
      for (const nd of Object.values(nodes)) {
        if (nd?.type === 'wall' && Array.isArray(nd.start) && Array.isArray(nd.end)) {
          sx += (Number(nd.start[0]) + Number(nd.end[0])) / 2;
          sz += (Number(nd.start[1]) + Number(nd.end[1])) / 2;
          n++;
        }
      }
      if (n > 0) pos = [Number((sx / n).toFixed(3)), 0, Number((sz / n).toFixed(3))];
    }
    const parsed = ItemNode.parse({
      id: nodeId,
      name: displayName,
      parentId: levelId,
      position: pos,
      rotation: [0, opts.rotationY ?? 0, 0],
      asset: {
        id: `sculta-${compiled.templateId ?? 'custom'}`,
        category: 'furniture',
        name: displayName,
        thumbnail: '',
        src,
        dimensions: dimsM,
        rotation: [0, 0, 0],
      },
      metadata: {
        source: 'sculta-parametric',
        pieceId: nodeId,
        kind: resolvedKind,
        subtype: resolvedSubtype,
        customModel: true,
        ...boothMeta,
        scultaAssembly: scultaMeta,
        ...(persistedProcess ? { boothProcess: persistedProcess } : {}),
      },
    });
    scene.createNodes([{ node: parsed as AnyNode, parentId: levelId }]);
  }

  opts.onInvalidate?.();
  return { nodeId, compiled };
}

function structureMetadata(node?: Record<string, unknown>): StructureAddon | undefined {
  const meta = node?.metadata as { structureAddon?: StructureAddon; scultaAssembly?: unknown } | undefined;
  const addon = meta?.structureAddon;
  if (node?.type !== 'item' || !meta?.scultaAssembly || !addon?.mount || typeof addon.hostId !== 'string'
    || !addon.design?.params || !['canopy', 'shell'].includes(addon.design.kind)) return;
  return addon;
}

export function getStructureAddon(itemId: string) {
  const addon = structureMetadata(getScene().nodes[itemId]);
  return addon ? sanitizeJsonMetadata(addon) : undefined;
}

async function compileStructure(
  design: StructureDesign,
  assemblyId: string,
  preview: boolean,
  preferred = 12,
  signal?: AbortSignal,
  category: 'wall-addon' | 'joinery' = 'joinery',
): Promise<ScultaCompiledAssemblyResult & { trimSegments: number }> {
  if (design.kind !== 'canopy' && design.kind !== 'shell') throw new Error('Unknown structure type.');
  // Change only the edge tessellation if a shell hits a CAD tolerance issue.
  // Retry the previously successful resolution first on reload.
  const resolutions = design.kind === 'shell' ? [12, 11, 9, 13] : [12];
  if (resolutions.includes(preferred)) resolutions.unshift(preferred);
  for (const trimSegments of new Set(resolutions)) {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('Structure compilation aborted.', 'AbortError');
    }
    const { script, params, paramSchema } = structureCad(design, trimSegments);
    const response = await fetch('/api/models/sculta', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assemblyId,
        script,
        params,
        category,
        name: design.kind === 'shell' ? 'Sculpted shell' : 'Slatted canopy',
        includeStep: !preview,
        includePng: !preview,
        includeSvg: !preview,
      }),
    });
    const result = await response.json().catch(() => null);
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('Structure compilation aborted.', 'AbortError');
    }
    // Never accept the generic parametric fallback for a custom script.
    if (
      response.ok &&
      result?.ok &&
      result.glbBase64 &&
      result.manifest &&
      ['sculta-worker', 'sculta-cli'].includes(result.engine)
    ) {
      return { ...result, script, params, paramSchema, trimSegments };
    }
    const reason = String(result?.workerError || result?.error || '');
    if (design.kind === 'shell' && /WT\s*=\s*(?:BAD|OPEN)|(?:not|non)[ -]?watertight/i.test(reason)) continue;
    throw new Error(
      'The Sculta compiler could not build this structure. Check the CAD worker and retry.' +
        (reason ? ' ' + reason.slice(0, 240) : ''),
    );
  }
  throw new Error('The shell could not be made watertight. Adjust the profile or thickness and try again.');
}

export function compileStructurePreview(design: StructureDesign, options?: { signal?: AbortSignal }) {
  return compileStructure(design, 'structure-preview', true, 12, options?.signal);
}

type StructureSave = StructureAddon & {
  itemId?: string;
  signal?: AbortSignal;
  onInvalidate?: () => void;
  isCurrent?: () => boolean;
};

async function writeStructure(opts: StructureSave) {
  const { hostId, itemId } = opts;
  const scene = getScene();
  const { nodes } = scene;
  const host = nodes[hostId];
  const nodeId = itemId ?? uid('item');
  const existing = nodes[nodeId];
  if (!host || nodeId === hostId || (itemId ? structureMetadata(existing)?.hostId !== hostId : !!existing))
    throw new Error('Select the original host and its structure again.');
  const mount = { ...opts.mount };
  const resolvedCad = structureCad(opts.design);
  const design: StructureDesign = {
    kind: opts.design.kind,
    params: resolvedCad.params,
    ...(resolvedCad.supportStyle ? { supportStyle: resolvedCad.supportStyle } : {}),
    ...(resolvedCad.platformHeightMm > 0 ? { platformHeightMm: resolvedCad.platformHeightMm } : {}),
    ...(resolvedCad.platformLed ? { platformLed: true } : {}),
  };
  const placement = previewStructureMount(nodes, hostId, design, mount, itemId);
  if (placement.errors.length) throw new Error(placement.errors[0]);
  const wall = host.type === 'wall';
  const wallSide: 'front' | 'back' = mount.face === 'back' ? 'back' : 'front';
  const parentId = wall ? String(host.parentId) : hostId;
  if (existing && existing.parentId !== parentId) throw new Error('The attachment moved. Reopen its editor.');
  if (opts.isCurrent && !opts.isCurrent()) return null;
  const initialWallRevision = wall ? JSON.stringify(extractHostWallContext(hostId, nodes, wallSide)) : '';
  const preferred = (existing?.metadata as { structureSegments?: number } | undefined)?.structureSegments;
  const compiled = await compileStructure(design, nodeId, false, preferred, opts.signal, wall ? 'wall-addon' : 'joinery');
  const latest = getScene().nodes;
  if (opts.isCurrent && !opts.isCurrent()) return null;
  const latestWall = wall ? extractHostWallContext(hostId, latest, wallSide) : null;
  if (
    latest[nodeId] !== existing ||
    latest[hostId] !== host ||
    (wall && (!latestWall || initialWallRevision !== JSON.stringify(latestWall)))
  )
    throw new Error('The structure or host changed. Check the placement and try again.');
  const src = registerManagedGlbBlob(base64ToUint8(compiled.glbBase64));
  const name = existing?.name ?? compiled.manifest.name ?? 'Structure';
  const rawWallT = latestWall
    ? 0.5 + ((wallSide === 'back' ? -1 : 1) * mount.offsetXmm) / latestWall.context.wallLengthMm
    : 0.5;
  const wallT = Math.max(0, Math.min(1, rawWallT));
  const attachment = wall ? { wallId: hostId, side: wallSide, wallT } : {};
  const patch = {
    ...attachment,
    position: placement.position,
    rotation: placement.rotation,
    asset: {
      ...(existing?.asset as object),
      id: 'sculta-' + design.kind,
      category: 'decor',
      name,
      thumbnail: '',
      src,
      dimensions: dimensionsMFromManifest(compiled),
      ...(wall ? { attachTo: 'wall-side' } : {}),
    },
    metadata: {
      ...(existing?.metadata as object),
      source: 'sculta-parametric',
      pieceId: nodeId,
      kind: 'joinery',
      subtype: design.kind,
      customModel: true,
      structureSegments: compiled.trimSegments,
      structureAddon: {
        hostId,
        mount,
        design: {
          kind: design.kind,
          params: compiled.params,
          ...(design.supportStyle ? { supportStyle: design.supportStyle } : {}),
          ...(design.platformHeightMm ? { platformHeightMm: design.platformHeightMm } : {}),
          ...(design.platformLed ? { platformLed: true } : {}),
        },
      },
      // These structures mount tangent to the host. Their CAD has never been wall-bent.
      scultaAssembly: buildAssemblyMetadata(compiled),
    },
  };
  if (existing) scene.updateNode(nodeId, patch);
  else scene.createNodes([{ node: ItemNode.parse({ id: nodeId, parentId, name, ...patch }), parentId }]);
  opts.onInvalidate?.();
  return { nodeId, compiled };
}

export async function saveStructureAddon(opts: StructureSave) {
  const saved = await writeStructure(opts);
  if (!saved) throw new Error('Structure save cancelled.');
  return { nodeId: saved.nodeId };
}

function currentHost(node: Record<string, unknown>, prev: ScultaAssemblyMetadata, nodes: SceneLike['nodes']) {
  const wallId = typeof node.wallId === 'string' ? node.wallId : prev.hostWallContext?.wallId;
  const side = node.side === 'back' || prev.hostWallContext?.side === 'exterior' ? 'back' : 'front';
  const freshWall = wallId ? extractHostWallContext(wallId, nodes, side) : null;
  if (wallId && !freshWall) throw new Error('The host wall is missing. Select a wall and build again.');
  return { wallId, side, freshWall } as const;
}

export function openSavedPhotoWall(nodeId: string) {
  const { nodes } = getScene();
  const node = nodes[nodeId];
  const prev = (node?.metadata as { scultaAssembly?: ScultaAssemblyMetadata })?.scultaAssembly;
  if (!prev?.photoWall) throw new Error('Select a saved photo wall.');
  const { freshWall } = currentHost(node, prev, nodes);
  if (!freshWall) throw new Error('The host wall is missing.');
  const parsed = photoWallSchema.safeParse(prev.photoWall);
  if (!parsed.success) throw new Error('This wall recipe cannot be edited.');
  return {
    node,
    host: freshWall.context,
    revision: JSON.stringify(freshWall),
    draft: { photo: parsed.data, params: { ...prev.params } },
    reference:prev.referenceImageDataUrl,
  };
}

/**
 * Recompiles an existing Sculta parametric ItemNode in place when parameters,
 * raw script, or an AI refinement prompt changes.
 */
export async function recompileScultaItemNode(
  nodeId: string,
  updates: {
    replacement?: PascalReplacement;
    photoWall?: Record<string, unknown>;
    expectedNode?: Record<string, unknown>;
    expectedWall?: string;
    isCurrent?: () => boolean;
    params?: Record<string, number>;
    script?: string;
    prompt?: string;
    locationDescription?: string;
    referenceImageDataUrl?: string;
    referenceImageTitle?: string;
    applyReferenceSkin?: boolean;
    onInvalidate?: () => void;
  },
): Promise<ScultaCompiledAssemblyResult | null> {
  const scene = getScene();
  const nodes = scene.nodes ?? {};
  const node = nodes[nodeId];
  if (!node || node.type !== 'item') return null;

  const meta = (node.metadata ?? {}) as Record<string, unknown>;
  const prev = meta.scultaAssembly as ScultaAssemblyMetadata | undefined;
  if (!prev) return null;

  const replacement = updates.replacement;
  if (replacement && (replacement.sourceScript !== prev.sourceScript || !updates.script ||
      !/^[A-Za-z_]\w*$/.test(replacement.part.scriptTarget) ||
      new RegExp('^\\s*'+replacement.part.scriptTarget+'\\s*=', 'm').test(updates.script))) {
    throw Error('Reopen the booth and select an applied component before converting it.');
  }
  const wasHybrid = hasExternalMeshLoad(prev.sourceScript);
  const needsAssets = hasExternalMeshLoad(updates.script ?? prev.sourceScript);
  const assets = needsAssets ? resolveScultaSourceAssets(updates.script ?? prev.sourceScript, prev.sourceAssets) : undefined;
  if ((wasHybrid || needsAssets) && (
    !updates.script?.trim() || updates.prompt || updates.referenceImageDataUrl ||
    updates.photoWall || updates.applyReferenceSkin !== undefined || assets === null
  )) {
    throw new Error(
      'Hybrid edits require the original binary mesh assets. Use Edit Parts on a booth saved with its source meshes.',
    );
  }

  const structure = structureMetadata(node);
  if (structure) {
    if (updates.script || updates.photoWall || updates.prompt || updates.referenceImageDataUrl || updates.applyReferenceSkin !== undefined)
      throw new Error('Edit this attachment using the structure controls.');
    if (updates.expectedNode && updates.expectedNode !== node) throw new Error('The structure changed. Reopen the editor.');
    const design = { kind: structure.design.kind, params: { ...structure.design.params, ...updates.params } };
    const saved = await writeStructure({ ...structure, design, itemId: nodeId, isCurrent: updates.isCurrent, onInvalidate: updates.onInvalidate });
    return saved?.compiled ?? null;
  }
  const { wallId, side, freshWall } = currentHost(node, prev, nodes);
  const revision = JSON.stringify(freshWall);
  if ((updates.expectedNode && updates.expectedNode !== node) ||
      (updates.expectedWall && updates.expectedWall !== revision)) {
    throw new Error('The assembly or wall changed. Cancel and reopen the canvas.');
  }
  const photoWall = updates.photoWall ? photoWallSchema.parse(updates.photoWall) : undefined;
  if (photoWall) {
    if (!prev.photoWall || !freshWall || updates.referenceImageDataUrl !== undefined) {
      throw new Error('Canvas edits require an existing photo wall and its host.');
    }
    photoWallCad(photoWall, freshWall.context, updates.params);
  }
  // The canvas removes obsolete overrides when features are resized or deleted.
  const mergedParams = photoWall ? updates.params ?? {} : { ...prev.params, ...updates.params };
  const hostWall = freshWall?.context ?? prev.hostWallContext ?? null;
  const nextRefUrl = updates.referenceImageDataUrl !== undefined ? updates.referenceImageDataUrl : prev.referenceImageDataUrl;
  const nextRefTitle = updates.referenceImageTitle !== undefined ? updates.referenceImageTitle : prev.referenceImageTitle;
  const wantSkin =
    updates.applyReferenceSkin !== undefined
      ? updates.applyReferenceSkin
      : prev.referenceSkinEnabled === true && Boolean(nextRefUrl);

  let compiled: ScultaCompiledAssemblyResult;
  if (prev.photoWall && updates.referenceImageDataUrl) {
    compiled = await compileScultaViaApi({
      assemblyId: nodeId,
      photoCad: true,
      referenceImageDataUrl: updates.referenceImageDataUrl,
      referenceSkin: wantSkin ? { imageDataUrl: updates.referenceImageDataUrl, projection: 'planar-front' } : null,
      hostWall,
      includeStep: true,
    });
  } else if (!prev.photoWall && (updates.prompt || updates.referenceImageDataUrl)) {
    const sceneContext = extractSceneDesignContext(nodes, {
      targetNodeId: nodeId,
      hostWall,
      wallMidM: freshWall ? [freshWall.midX, freshWall.midZ] : undefined,
      archFeatures: getActiveArchitecturalFeatures(),
      locationDescription: updates.locationDescription,
    });
    compiled = await generateScultaViaApi({
      assemblyId: nodeId,
      prompt: updates.prompt,
      placement: hostWall ? 'wall-side' : 'floor',
      hostWall,
      sceneContext,
      baseScript: prev.sourceScript,
      referenceImageDataUrl: nextRefUrl,
      referenceImageTitle: nextRefTitle,
      applyReferenceSkin: wantSkin,
      includeStep: true,
    });
  } else {
    const templateId = updates.script ? undefined : matchingScultaTemplate(prev);
    const nextScript = updates.script ?? (!prev.photoWall && !templateId && prev.sourceScript ? applyScultaParamOverrides(prev.sourceScript, mergedParams).script : undefined);
    const isCyl = !hostWall && /revolve\(|sculpted_core|tulip/i.test(nextScript ?? prev.sourceScript ?? '');
    const refSkin: ReferenceSkinOptions | null =
      wantSkin && nextRefUrl
        ? {
            imageDataUrl: nextRefUrl,
            cropUV: prev.referenceCropUV,
            projection: isCyl ? 'cylindrical' : 'planar-front',
          }
        : null;
    compiled = await compileScultaViaApi({
      assemblyId: nodeId,
      photoWall: photoWall ?? prev.photoWall,
      ...(assets ? { assets, allowSelfIntersection: true, category: 'booth' as const } : {}),
      name: typeof node.name === 'string' ? node.name : prev.manifest?.name,
      templateId,
      script: nextScript,
      params: updates.script ? updates.params : mergedParams,
      hostWall,
      referenceSkin: refSkin,
      basRelief: (prev.basReliefSpec as BasReliefDisplacementSpec | undefined) ?? null,
      referenceImageDataUrl: assets ? undefined : nextRefUrl,
      includeStep: !assets,
      includeSvg: !assets && Boolean(updates.script || prev.blueprintSvg),
      includePng: true,
      boqRef: prev.manifest?.boqRef,
    });
    // Keep the inputs for Undo even when the last mesh was removed, but only
    // send the assets actually loaded by each script to the compiler.
    if (prev.sourceAssets && updates.script) compiled = { ...compiled, sourceAssets: prev.sourceAssets };
    if ((assets || replacement) && (compiled.engine !== 'sculta-worker' || compiled.script.trim() !== nextScript?.trim())) {
      throw new Error('Sculta could not rebuild the selected parts from their original meshes.');
    }
  }

  const latest = getScene().nodes;
  if (updates.isCurrent && !updates.isCurrent()) return null;
  if (latest[nodeId] !== node || (wallId && revision !== JSON.stringify(extractHostWallContext(wallId, latest, side)))) {
    throw new Error('The wall or assembly changed. Check your selection and try again.');
  }
  const glbBytes = base64ToUint8(compiled.glbBase64);
  const src = registerManagedGlbBlob(glbBytes);
  const dimsM = dimensionsMFromManifest(compiled);
  const prevAsset = (node.asset ?? {}) as Record<string, unknown>;
  const nextMeta: ScultaAssemblyMetadata = buildAssemblyMetadata(compiled, hostWall, {
    dataUrl: nextRefUrl,
    title: nextRefTitle,
  }, assets ? { meshOverrideHash: hashGlbOverrideBase64(compiled.glbBase64), forceDeformedMeshOnly: true } : undefined);
  if (assets && nextMeta.geometryRevision) {
    void saveCachedScultaGlb(nextMeta.geometryRevision, glbBytes);
  }

  const existingProcess = readBoothProcessFromNode(node);
  let nextBoothProcess = existingProcess;
  if (existingProcess) {
    const previewUrl = compiled.previewPngBase64
      ? `data:image/png;base64,${compiled.previewPngBase64}`
      : undefined;
    if (updates.params && Object.keys(updates.params).length > 0 && !updates.script) {
      const changed = Object.entries(updates.params)
        .filter(([k, v]) => prev.params?.[k] !== v)
        .map(([k, v]) => `${k}=${v}`);
      if (changed.length > 0) {
        nextBoothProcess = appendBoothEditEntry(
          existingProcess,
          {
            kind: 'param-edit',
            summary: `Updated dimensions (${changed.slice(0, 4).join(', ')})`,
            details: changed,
            partCount: compiled.manifest.parts.length,
            clashCount: compiled.manifest.clashCount,
          },
          { previewPngDataUrl: previewUrl },
        );
      }
    } else if (updates.prompt) {
      nextBoothProcess = appendBoothEditEntry(
        existingProcess,
        {
          kind: 'ai-refine',
          summary: `AI refined: "${updates.prompt.trim().slice(0, 120)}"`,
          partCount: compiled.manifest.parts.length,
          clashCount: compiled.manifest.clashCount,
        },
        { previewPngDataUrl: previewUrl },
      );
    } else if (previewUrl) {
      nextBoothProcess = {
        ...existingProcess,
        previewPngDataUrl: previewUrl,
        updatedAt: new Date().toISOString(),
      };
    }
    nextBoothProcess = {
      ...nextBoothProcess!,
      revision: (existingProcess.revision ?? 1) + 1,
      exportStatus: nextMeta.deformedMeshOnly ? 'mesh-only' :
        hasCurrentCadArtifacts(nextMeta) && nextMeta.stepBase64 && nextMeta.blueprintSvg ? 'complete' : 'missing-step-svg',
      previewPngDataUrl: previewUrl,
    };
  }

  const patch: Record<string, unknown> = {
    asset: {
      ...prevAsset,
      src,
      ...(compiled.previewPngBase64
        ? { thumbnail: `data:image/png;base64,${compiled.previewPngBase64}` }
        : {}),
      dimensions: dimsM,
    },
    metadata: {
      ...meta,
      scultaAssembly: nextMeta,
      ...(nextBoothProcess ? { boothProcess: JSON.parse(JSON.stringify(nextBoothProcess)) } : {}),
    },
  };

  // Re-seat flush on wall face when depth, curve, or MOUNT_Z changed
  if (freshWall) {
    const mountZM = wallMountHeightM(compiled);
    const pose = computeWallMountedPose(freshWall, side, dimsM[2], mountZM, compiled.wallMountBackOffsetMm);
    patch.position = pose.position;
    patch.rotation = pose.rotation;
  }

  const created = replacement ? installReplacement(nodeId, node, replacement) : [];
  try {
    scene.updateNode(nodeId, patch);
  } catch (err) {
    if (created.length) scene.deleteNodes(created);
    throw err;
  }
  (scene as unknown as { markDirty?: (id: string) => void }).markDirty?.(nodeId);
  updates.onInvalidate?.();
  return compiled;
}

/** Recover the saved mesh without mutating its part manifest, preview, or edit history. */
export async function recoverScultaMeshGlb(
  nodeId: string,
  sculta: ScultaAssemblyMetadata,
): Promise<Uint8Array | null> {
  const revision = currentGeometryRevision(sculta);
  if (sculta.geometryRevision && sculta.geometryRevision !== revision) return null;
  const cached = await loadCachedScultaGlb(revision);
  if (cached && matchesScultaGlb(cached, sculta.meshOverrideHash)) return cached;

  // IndexedDB can be empty after a browser change. Only the original inputs
  // can replay a Hybrid edit. Never remesh the already finished GLB.
  if (!sculta.meshOverrideHash || !hasExternalMeshLoad(sculta.sourceScript)) return null;
  const assets = resolveScultaSourceAssets(sculta.sourceScript, sculta.sourceAssets);
  if (!assets) return null;
  const compiled = await compileScultaViaApi({
    assemblyId: nodeId,
    name: sculta.manifest?.name,
    category: 'booth',
    script: sculta.sourceScript,
    assets,
    allowSelfIntersection: true,
    includePng: false,
    includeStep: false,
    includeSvg: false,
  });
  const bytes = base64ToUint8(compiled.glbBase64);
  if (compiled.engine !== 'sculta-worker' || compiled.script?.trim() !== sculta.sourceScript.trim() ||
      hashGlbOverrideBase64(compiled.glbBase64) !== sculta.meshOverrideHash || !matchesScultaGlb(bytes)) {
    throw new Error('The rebuilt mesh does not match the saved model revision.');
  }
  void saveCachedScultaGlb(revision, bytes);
  return bytes;
}

/** Rebuilds an ephemeral GLB blob URL for a persisted Sculta ItemNode after reload. */
export async function rehydrateScultaItemNode(
  nodeId: string,
  node: Record<string, unknown>,
): Promise<boolean> {
  const meta = (node.metadata ?? {}) as Record<string, unknown>;
  const sculta = meta.scultaAssembly as ScultaAssemblyMetadata | undefined;
  if (!sculta) return false;
  const structure = structureMetadata(node);
  if (structure) {
    const current = getScene().nodes[nodeId];
    if (JSON.stringify(structureMetadata(current)) !== JSON.stringify(structure)) return false;
    return !!(await writeStructure({ ...structure, itemId: nodeId }));
  }
  const needsCachedGlb = hasExternalMeshLoad(sculta.sourceScript) || Boolean(sculta.meshOverrideHash);
  if (needsCachedGlb) {
    const expectedRev = currentGeometryRevision(sculta);
    const bytes = await recoverScultaMeshGlb(nodeId, sculta);
    if (!bytes) return false;
    const latest = getScene().nodes[nodeId];
    const latestMeta = latest?.metadata as { scultaAssembly?: ScultaAssemblyMetadata } | undefined;
    if (
      !latestMeta?.scultaAssembly ||
      currentGeometryRevision(latestMeta.scultaAssembly) !== expectedRev
    ) {
      return false;
    }
    const src = registerManagedGlbBlob(bytes);
    const prevAsset = (latest.asset ?? {}) as Record<string, unknown>;
    getScene().updateNode(nodeId, { asset: { ...prevAsset, src } });
    return true;
  }
  const isCyl = !sculta.hostWallContext && /revolve\(|sculpted_core|tulip/i.test(sculta.sourceScript ?? '');
  const refSkin: ReferenceSkinOptions | null =
    sculta.referenceImageDataUrl && sculta.referenceSkinEnabled === true
      ? {
          imageDataUrl: sculta.referenceImageDataUrl,
          cropUV: sculta.referenceCropUV,
          projection: isCyl ? 'cylindrical' : 'planar-front',
        }
      : null;
  const templateId = matchingScultaTemplate(sculta);
  let res: ScultaCompiledAssemblyResult;
  try {
    res = await compileScultaViaApi({
      assemblyId: nodeId,
      photoWall: sculta.photoWall,
      name: typeof node.name === 'string' ? node.name : sculta.manifest?.name,
      templateId,
      script: templateId ? undefined : sculta.sourceScript,
      params: sculta.params,
      hostWall: sculta.hostWallContext ?? null,
      referenceSkin: refSkin,
      basRelief: (sculta.basReliefSpec as BasReliefDisplacementSpec | undefined) ?? null,
      referenceImageDataUrl: sculta.referenceImageDataUrl,
      includeStep: Boolean(sculta.stepBase64),
      includeSvg: Boolean(sculta.blueprintSvg),
      includePng: true,
    });
  } catch (err) {
    if (/\bload\s*\(/.test(sculta.sourceScript ?? '')) {
      return false;
    }
    throw err;
  }
  const latest = getScene().nodes[nodeId];
  const latestMeta = latest?.metadata as { scultaAssembly?: ScultaAssemblyMetadata } | undefined;
  if (!latestMeta?.scultaAssembly ||
      currentGeometryRevision(latestMeta.scultaAssembly) !== currentGeometryRevision(sculta)) return false;
  if (isDeformedMeshOnlySculta(sculta) && !isDeformedMeshOnlySculta(res)) {
    throw new Error('Sculta did not restore the saved curved or relief surface.');
  }
  const src = registerManagedGlbBlob(base64ToUint8(res.glbBase64));
  const dimsM = dimensionsMFromManifest(res);
  const prevAsset = (latest.asset ?? {}) as Record<string, unknown>;
  const rehydratedMeta = buildAssemblyMetadata(
    {
      ...res,
      aiSynthesized: sculta.aiSynthesized ?? res.aiSynthesized,
      aiNote: sculta.aiNote ?? res.aiNote,
    },
    sculta.hostWallContext ?? null,
    {
      dataUrl: sculta.referenceImageDataUrl,
      title: sculta.referenceImageTitle,
    },
  );
  getScene().updateNode(nodeId, {
    asset: { ...prevAsset, src, dimensions: dimsM },
    metadata: {
      ...latestMeta,
      scultaAssembly: rehydratedMeta,
    },
  });
  return true;
}

/**
 * Installs selectable, movable, swappable CC-BY-4.0 commercial furniture GLBs
 * alongside a clean CAD booth, converting booth-local Sculta Z-up mm coords into
 * Pascal world Y-up meters.
 */
export function installBoothLibraryFurniture(opts: {
  boothGroupId: string;
  boothPosition: [number, number, number];
  boothRotationY: number;
  floorHeightMm?: number;
  items: BoothLibraryFurnitureItem[];
  onInvalidate?: () => void;
}): string[] {
  if (!opts.items.length) return [];
  const scene = getScene();
  const nodes = scene.nodes ?? {};
  const parent = nodes[opts.boothGroupId]?.parentId;
  const levelId = resolveActiveLevelId(nodes, typeof parent === 'string' ? parent : undefined);
  if (!levelId) return [];

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const createdIds: string[] = [];
  const ops: Array<{ node: AnyNode; parentId: string }> = [];

  for (const item of opts.items) {
    const entry = COMMERCIAL_GLB_BY_SLUG.get(item.slug);
    if (!entry) continue;
    const scale = Math.max(0.4, Math.min(2.0, Number(item.scale) || 1));
    // Sculta Z-up mm (x, y, z) -> glTF/Pascal local Y-up meters (x/1000, z/1000, -y/1000)
    const [wx, wz] = worldPlan([item.xMm, item.yMm], opts.boothPosition, opts.boothRotationY);
    const ly = (item.zMm ?? opts.floorHeightMm ?? 90) / 1000;
    const wy = Number((opts.boothPosition[1] + ly).toFixed(4));
    const rotY = Number((opts.boothRotationY + (item.yawDeg * Math.PI) / 180).toFixed(5));
    const nodeId = uid('item');
    const dims: [number, number, number] = [
      Number((entry.dimensionsM[0] * scale).toFixed(4)),
      Number((entry.dimensionsM[1] * scale).toFixed(4)),
      Number((entry.dimensionsM[2] * scale).toFixed(4)),
    ];
    const absSrc = entry.src.startsWith('http') ? entry.src : `${origin}${entry.src}`;
    const absThumb = entry.thumbnail && !entry.thumbnail.startsWith('http') ? `${origin}${entry.thumbnail}` : entry.thumbnail;
    ops.push({
      parentId: levelId,
      node: ItemNode.parse({
        id: nodeId,
        name: entry.name,
        parentId: levelId,
        position: [wx, wy, wz],
        rotation: [0, rotY, 0],
        asset: {
          id: entry.id || entry.slug,
          category: 'furniture',
          name: entry.name,
          thumbnail: absThumb || '',
          src: absSrc,
          dimensions: dims,
          scale: [scale, scale, scale],
          rotation: [0, 0, 0],
        },
        metadata: {
          source: 'booth-library-furniture',
          pieceId: nodeId,
          boothGroupId: opts.boothGroupId,
          commercialSlug: entry.slug,
          kind: 'furniture',
          subtype: entry.subtypes[0] ?? 'furniture',
        },
      }) as AnyNode,
    });
    createdIds.push(nodeId);
  }

  if (ops.length > 0) {
    scene.createNodes(ops);
    opts.onInvalidate?.();
  }
  return createdIds;
}

export type PascalReplacement = {
  sourceScript: string;
  part: EditableBoothPart;
  target: { wall: NativeWall; rise: number; thickness: number } | { slug: string; yawDeg: number };
};

function installReplacement(id: string, node: Record<string, unknown>, replacement: PascalReplacement) {
  const { part, target } = replacement;
  const scene = getScene();
  const level = node.parentId;
  if (typeof level !== 'string' || scene.nodes[level]?.type !== 'level') throw Error('Place the booth on a level first.');
  const pos = node.position as [number, number, number];
  const rot = (node.rotation ?? [0,0,0]) as number[];
  if (!pos || rot[0] || rot[2] || (node.scale as number[] | undefined)?.some(s => s !== 1)) {
    throw Error('Apply the booth scale and keep it upright before converting a part.');
  }
  const yaw = rot[1] ?? 0;
  const {length,depth,z,Z,point,center,alongX} = partFrame(part);
  if ('slug' in target) {
    const entry = COMMERCIAL_GLB_BY_SLUG.get(target.slug);
    if (!entry) throw Error('The catalog entry is unavailable.');
    const [w,h] = entry.dimensionsM;
    const scale = Math.min(2, length/(1000*w),(Z-z)/(1000*h));
    if (scale < .4) throw Error('The selected area is too small for this item.');
    const ids = installBoothLibraryFurniture({
      boothGroupId:id, boothPosition:pos, boothRotationY:yaw,
      items:[{id:part.scriptTarget, slug:target.slug,xMm:center[0],yMm:center[1],zMm:z,
        yawDeg:target.yawDeg+(alongX?0:90),scale}],
    });
    if (!ids.length) throw Error('Could not place this catalog item.');
    return ids;
  }
  // Pascal walls start at level elevation. Keep suspended bands in Sculta.
  if (Math.abs(pos[1]) > .001 || z < -1 || z > 601 || Z-z < 300) throw Error('Only floor-standing components can become level walls.');
  const curved = target.wall === 'arc' || target.wall === 'curvedGlass';
  const glass = target.wall === 'glass' || target.wall === 'curvedGlass';
  const {chord,offset,thickness} = wallSection(length,depth,curved?target.rise:0,target.thickness);
  if (curved && Math.abs(offset) <= Math.min(30,Math.max(5,chord*.005))) {
    throw Error('Increase the bend so Pascal retains the curved wall.');
  }
  const base = curved ? target.rise/2-offset : 0;
  const wall = WallNode.parse({
    id:uid('wall'),parentId:level,name:wallTypes[target.wall],
    start:worldPlan(point(-chord/2,base),pos,yaw),end:worldPlan(point(chord/2,base),pos,yaw),
    curveOffset:-offset/1000,thickness:thickness/1000,height:Z/1000,
    ...(glass ? {material:{preset:'glass'}} : {materialPreset:'white'}),
    metadata:{source:'hybrid-booth-wall',boothGroupId:id,physicalWallId:id+'_'+part.scriptTarget,
      wallClassification:glass?'GLASS_PARTITION':curved?'CURVED_WALL':'WALL'},
  });
  scene.createNodes([{node:wall,parentId:level}]);
  return [wall.id];
}
