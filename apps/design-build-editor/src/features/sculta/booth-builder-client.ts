// apps/design-build-editor/src/features/sculta/booth-builder-client.ts
// Unified client orchestrator for AI Booth & CAD building INSIDE the currently
// open Pascal 3D model (never wiping or replacing the user's existing building).
//
// Pipeline:
//   1. Inspect live scene anchor (selected wall OR open floor of active level)
//   2. Send reference photo + optional brief + live host scale to `/api/models/booth/generate`
//      using the user's configured AI Studio provider (`extraction` or `chat` slot)
//   3. Append booth partition walls, storage door, deck-elevated furniture, and
//      compiled Sculta CAD assemblies directly into the active Pascal level with
//      a shared `metadata.boothGroupId` for non-destructive refine/remove.

import { BuildingNode, LevelNode, SiteNode } from '@pascal-app/core';
import type { AnyNode } from '@pascal-app/core';
import type { DoorContract, WallContract } from 'design-build-extraction-contracts';
import { getPascalStores } from 'design-build-simplified-viewer-shell';
import {
  buildRuntimeWallMap,
  installDoors,
  installFurniture,
  installSlab,
  installWalls,
  uid,
  type SceneInstallContext,
} from '@/harness/ai-scene-install';
import {
  PROVIDER_HEADER,
  loadBrowserRegistry,
  providerRequestHeaders,
} from '../providers/browser-provider-store';
import {
  compileBoothScultaPlan,
  compileBoothSpecToPascalExtraction,
  parseAndNormalizeBoothSpec,
  type BoothSpec,
  type BoothWallRole,
} from './booth-spec';
import {
  extractHostWallContext,
  installScultaFloorAssembly,
  installScultaWallAddon,
  saveStructureAddon,
} from './compile-sculta-client';
import { base64ToUint8 } from './glb-box-builder';
import { registerManagedGlbBlob } from '../furniture/plan-furniture';
import type { ScultaCompiledAssemblyResult } from './sculta-templates';
import type { ScultaAssemblyMetadata } from 'design-build-export-services';
import { ItemNode } from '@pascal-app/core';
import { notifySceneMutated } from '../viewer-interaction/scene-history';
import { exportStatus, nextCheckPhase, runStage, stageGeometry, summarizeCheck } from './booth-stage-runner';
import {
  type BoothDesignCheckResult,
  type ProgressiveBuildPlan,
  type ProgressiveStageStep,
} from './booth-progressive';
import {
  appendBoothEditEntry,
  makeBoothEditId,
  readBoothProcessFromNode,
  type BoothDesignCheckRecord,
  type BoothEditLogEntry,
  type PersistedBoothProcess,
  type PersistedBoothResumeState,
} from './booth-process-state';
import {
  computeScultaGeometryRevision,
  hasCurrentCadArtifacts,
  hasExternalMeshLoad,
  isDeformedMeshOnlySculta,
} from './geometry-revision';

import type { PickedPlacementPoint } from '../viewer-interaction/placement-pick-store';

export interface SceneAnchorContext {
  mode: 'picked-point' | 'selected-wall' | 'open-floor';
  label: string;
  selectedWallId?: string;
  selectedWallSide?: 'front' | 'back';
  selectedWallLengthMm?: number;
  selectedWallHeightMm?: number;
  ceilingHeightMm: number;
  availableFloorMm: [number, number];
  centerM: [number, number];
  existingWallCount: number;
  hasSlab: boolean;
}

export interface BoothGenerateResponse {
  ok: true;
  engine: 'ai-json';
  modelUsed: string | null;
  spec: BoothSpec;
  summary: {
    footprintMm: { width: number; depth: number; height: number };
    boothType: string;
    wallCount: number;
    doorCount: number;
    furnitureCount: number;
    scultaCount: number;
  };
  warnings: string[];
}

export interface BuildBoothInSceneResult {
  boothGroupId: string;
  spec: BoothSpec;
  anchorMode: 'picked-point' | 'selected-wall' | 'open-floor';
  addedWallCount: number;
  addedDoorCount: number;
  addedFurnitureCount: number;
  scultaItemIds: string[];
  allCreatedNodeIds: string[];
  warnings: string[];
}

type SceneStoreLike = {
  nodes: Record<string, Record<string, unknown>>;
  createNodes: (ops: { node: unknown; parentId?: string }[]) => void;
  updateNode: (id: string, data: Record<string, unknown>) => void;
  updateNodes?: (updates: { id: string; data: Record<string, unknown> }[]) => void;
  deleteNodes: (ids: string[]) => void;
  setScene?: (nodes: Record<string, unknown>, rootIds: string[]) => void;
};

function getSceneStore(): SceneStoreLike {
  return getPascalStores().useScene.getState() as unknown as SceneStoreLike;
}

function getSelectedNodeIds(): string[] {
  try {
    const stores = getPascalStores() as unknown as {
      useViewer?: { getState: () => { selection?: { selectedIds?: string[] } } };
    };
    return stores.useViewer?.getState()?.selection?.selectedIds ?? [];
  } catch {
    return [];
  }
}

/**
 * Resolves the user's configured AI Studio headers, checking `extraction`, `chat`,
 * and `render` slots, and finally any enabled browser-stored provider carrying a key.
 */
function resolveAiHeaders(): Record<string, string> {
  // Always enrich the x-db-provider payload with the provider's live discovered customModels
  // as ranked fallback candidates so a transient 503 on the primary model falls back cleanly
  // to the user's other strong live models (instead of dropping straight to a weak default!).
  const enrichWithBackupModels = (headers: Record<string, string>): Record<string, string> => {
    const raw = headers[PROVIDER_HEADER];
    if (!raw) return headers;
    try {
      const parsed = JSON.parse(atob(raw)) as {
        providerId?: string;
        modelId?: string;
        modelCandidates?: string[];
      };
      if (parsed.providerId) {
        const reg = loadBrowserRegistry();
        const prov = reg.providers.find((p) => p.id === parsed.providerId);
        if (prov?.customModels?.length) {
          const merged = Array.from(new Set([...(parsed.modelCandidates ?? []), ...prov.customModels])).slice(0, 12);
          const next = { ...parsed, modelCandidates: merged };
          const bytes = new TextEncoder().encode(JSON.stringify(next));
          let bin = '';
          for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
          return { ...headers, [PROVIDER_HEADER]: btoa(bin) };
        }
      }
    } catch {
      // leave header as-is
    }
    return headers;
  };

  for (const slot of ['extraction', 'chat', 'render'] as const) {
    try {
      const h = providerRequestHeaders(slot);
      if (h && Object.keys(h).length > 0) return enrichWithBackupModels(h);
    } catch {
      // try next slot
    }
  }
  try {
    const reg = loadBrowserRegistry();
    const prov = reg.providers.find(
      (p) =>
        p.enabled &&
        p.parameters.some((param) => param.key === 'apiKey' && param.value.trim().length > 0),
    );
    if (prov) {
      const apiKey = prov.parameters.find((param) => param.key === 'apiKey')?.value.trim() ?? '';
      const payload = {
        providerId: prov.id,
        providerType: prov.providerType,
        ...(prov.baseUrl ? { baseUrl: prov.baseUrl } : {}),
        ...(prov.customModels?.length ? { modelCandidates: prov.customModels.slice(0, 12) } : {}),
        apiKey,
        label: prov.label,
      };
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
      return { [PROVIDER_HEADER]: btoa(bin) };
    }
  } catch {
    // server registry / env fallback will still run on /api/models/booth/generate
  }
  return {};
}

/**
 * Inspects the currently open Pascal 3D model so the booth anchors cleanly
 * inside it (either flush to the selected wall or centered on the open floor).
 */
export function inspectBoothPlacementContext(
  pickedPoint?: PickedPlacementPoint | null,
): SceneAnchorContext {
  const nodes = getSceneStore().nodes ?? {};
  const selectedIds = getSelectedNodeIds();

  let wallCount = 0;
  let hasSlab = false;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const heights: number[] = [];

  for (const nd of Object.values(nodes)) {
    if (!nd) continue;
    if (nd.type === 'slab') {
      hasSlab = true;
      const poly = nd.polygon as [number, number][] | undefined;
      if (Array.isArray(poly)) {
        for (const pt of poly) {
          if (Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
            minX = Math.min(minX, pt[0]);
            maxX = Math.max(maxX, pt[0]);
            minZ = Math.min(minZ, pt[1]);
            maxZ = Math.max(maxZ, pt[1]);
          }
        }
      }
    } else if (nd.type === 'wall') {
      wallCount++;
      const s = nd.start as [number, number] | undefined;
      const e = nd.end as [number, number] | undefined;
      if (Array.isArray(s) && Array.isArray(e)) {
        minX = Math.min(minX, s[0], e[0]);
        maxX = Math.max(maxX, s[0], e[0]);
        minZ = Math.min(minZ, s[1], e[1]);
        maxZ = Math.max(maxZ, s[1], e[1]);
      }
      if (typeof nd.height === 'number' && Number.isFinite(nd.height) && nd.height >= 2) {
        heights.push(nd.height * 1000);
      }
    }
  }

  heights.sort((a, b) => a - b);
  const ceilingHeightMm = heights.length ? Math.round(heights[Math.floor(heights.length / 2)]!) : 3200;
  const hasBounds = Number.isFinite(minX) && Number.isFinite(maxX) && maxX > minX && maxZ > minZ;
  const centerM: [number, number] = hasBounds ? [(minX + maxX) / 2, (minZ + maxZ) / 2] : [0, 0];
  const availableFloorMm: [number, number] = hasBounds
    ? [Math.max(3000, Math.round((maxX - minX) * 1000)), Math.max(3000, Math.round((maxZ - minZ) * 1000))]
    : [10000, 8000];

  // 1. User explicitly clicked a 3D placement point or wall on the canvas
  if (pickedPoint) {
    if (pickedPoint.wallId && nodes[pickedPoint.wallId]?.type === 'wall') {
      const side = pickedPoint.wallSide ?? 'front';
      const geom = extractHostWallContext(pickedPoint.wallId, nodes, side);
      if (geom) {
        return {
          mode: 'selected-wall',
          label: pickedPoint.label,
          selectedWallId: pickedPoint.wallId,
          selectedWallSide: side,
          selectedWallLengthMm: geom.context.wallLengthMm,
          selectedWallHeightMm: geom.context.wallHeightMm,
          ceilingHeightMm: geom.context.wallHeightMm,
          availableFloorMm,
          centerM: [geom.midX, geom.midZ],
          existingWallCount: wallCount,
          hasSlab,
        };
      }
    }
    return {
      mode: 'picked-point',
      label: pickedPoint.label,
      ceilingHeightMm,
      availableFloorMm,
      centerM: [pickedPoint.xM, pickedPoint.zM],
      existingWallCount: wallCount,
      hasSlab,
    };
  }

  // 2. If the user already has a single wall selected in the 3D scene, anchor against it
  if (selectedIds.length === 1) {
    const selId = selectedIds[0]!;
    const selNode = nodes[selId];
    if (selNode?.type === 'wall') {
      const geom = extractHostWallContext(selId, nodes, 'front');
      if (geom) {
        const lenM = (geom.context.wallLengthMm / 1000).toFixed(2);
        const hM = (geom.context.wallHeightMm / 1000).toFixed(2);
        return {
          mode: 'selected-wall',
          label: `Selected wall (${lenM} × ${hM} m)`,
          selectedWallId: selId,
          selectedWallSide: 'front',
          selectedWallLengthMm: geom.context.wallLengthMm,
          selectedWallHeightMm: geom.context.wallHeightMm,
          ceilingHeightMm: geom.context.wallHeightMm,
          availableFloorMm,
          centerM: [geom.midX, geom.midZ],
          existingWallCount: wallCount,
          hasSlab,
        };
      }
    }
  }

  return {
    mode: 'open-floor',
    label:
      wallCount > 0
        ? `Pick a placement point in 3D (${wallCount} existing walls)`
        : 'Pick a placement point on the floor to build',
    ceilingHeightMm,
    availableFloorMm,
    centerM,
    existingWallCount: wallCount,
    hasSlab,
  };
}

export interface FreeScultaGenerateResponse {
  ok: true;
  engine: 'free-sculta';
  modelUsed: string | null;
  title: string;
  repairsUsed: number;
  visualCritiqueApplied: boolean;
  compiled: ScultaCompiledAssemblyResult;
  warnings: string[];
}

export interface InstallFreeScultaBoothResult {
  boothGroupId: string;
  nodeId: string;
  title: string;
  anchorMode: 'picked-point' | 'selected-wall' | 'open-floor';
  overallMm: [number, number, number];
  partCount: number;
  clashCount: number;
  sourceScript: string;
  previewPngBase64?: string;
  warnings: string[];
}

export async function generateFreeScultaBoothViaApi(opts: {
  prompt?: string;
  referenceImageDataUrl?: string;
  currentScript?: string | null;
  currentPreviewPngBase64?: string | null;
  sceneAnchor?: SceneAnchorContext;
  enableVisualCritique?: boolean;
  signal?: AbortSignal;
}): Promise<FreeScultaGenerateResponse> {
  const aiHeaders = resolveAiHeaders();

  const res = await fetch('/api/models/booth/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...aiHeaders },
    body: JSON.stringify({
      prompt: opts.prompt,
      referenceImageDataUrl: opts.referenceImageDataUrl,
      currentScript: opts.currentScript ?? undefined,
      currentPreviewPngBase64: opts.currentPreviewPngBase64 ?? undefined,
      enableVisualCritique: opts.enableVisualCritique ?? true,
      sceneAnchor: opts.sceneAnchor
        ? {
            mode: opts.sceneAnchor.mode,
            ceilingHeightMm: opts.sceneAnchor.ceilingHeightMm,
            selectedWallLengthMm: opts.sceneAnchor.selectedWallLengthMm,
            selectedWallHeightMm: opts.sceneAnchor.selectedWallHeightMm,
            availableFloorMm: opts.sceneAnchor.availableFloorMm,
          }
        : undefined,
    }),
    signal: opts.signal,
  });

  const data = (await res.json().catch(() => null)) as
    | (FreeScultaGenerateResponse & { error?: string })
    | { ok: false; error?: string }
    | null;
  if (!res.ok || !data?.ok || !('compiled' in data)) {
    throw new Error(
      (data && 'error' in data && data.error) ||
        `AI Sculta booth build failed (HTTP ${res.status}). Check your key in AI Studio.`,
    );
  }
  return data;
}

/**
 * Installs a compiled free-form Sculta-Pipe booth assembly directly into the
 * currently open Pascal level at the user's pinned 3D point or selected wall,
 * preserving the entire existing building and keeping full GLB/STEP/SVG/BOQ metadata.
 */
export function installFreeScultaBoothInScene(
  generated: FreeScultaGenerateResponse,
  opts: {
    anchor?: SceneAnchorContext;
    replaceBoothGroupId?: string | null;
    referenceImageDataUrl?: string;
    referenceImageTitle?: string;
    onInvalidate?: () => void;
  } = {},
): InstallFreeScultaBoothResult {
  const store = getSceneStore();
  if (opts.replaceBoothGroupId) {
    removeBoothFromScene(opts.replaceBoothGroupId, opts.onInvalidate);
  }

  const anchor = opts.anchor ?? inspectBoothPlacementContext();
  const levelId = ensureActiveLevelId(store);
  const boothGroupId = opts.replaceBoothGroupId ?? uid('booth');
  const nodeId = uid('item');
  const compiled = generated.compiled;

  const glbBytes = base64ToUint8(compiled.glbBase64);
  const src = registerManagedGlbBlob(glbBytes);
  const [wMm, dMm, hMm] = compiled.manifest.overallMm;
  const dimsM: [number, number, number] = [
    Math.max(0.1, Number((wMm / 1000).toFixed(4))),
    Math.max(0.1, Number((hMm / 1000).toFixed(4))),
    Math.max(0.1, Number((dMm / 1000).toFixed(4))),
  ];

  // Default freestanding placement at the exact pinned 3D floor spot (or workspace center)
  let position: [number, number, number] = [
    Number(anchor.centerM[0].toFixed(4)),
    0,
    Number(anchor.centerM[1].toFixed(4)),
  ];
  let rotation: [number, number, number] = [0, 0, 0];
  let anchorMode: 'picked-point' | 'selected-wall' | 'open-floor' = anchor.mode;
  let hostWallId: string | undefined;

  if (anchor.mode === 'selected-wall' && anchor.selectedWallId) {
    const side = anchor.selectedWallSide ?? 'front';
    const wallGeom = extractHostWallContext(anchor.selectedWallId, getSceneStore().nodes, side);
    if (wallGeom) {
      const sgn = side === 'back' ? -1 : 1;
      const distFromWallCenter = wallGeom.halfThicknessM + dimsM[2] / 2 + 0.006;
      position = [
        Number((wallGeom.midX + wallGeom.nx * distFromWallCenter * sgn).toFixed(4)),
        0,
        Number((wallGeom.midZ + wallGeom.nz * distFromWallCenter * sgn).toFixed(4)),
      ];
      rotation = [0, Number((sgn === 1 ? -wallGeom.angle : -wallGeom.angle + Math.PI).toFixed(5)), 0];
      hostWallId = anchor.selectedWallId;
      anchorMode = 'selected-wall';
    }
  }

  const geometryRevision =
    compiled.geometryRevision ??
    computeScultaGeometryRevision({
      sourceScript: compiled.script,
      params: compiled.params,
      engine: compiled.engine,
    });
  const deformedMeshOnly = Boolean(compiled.deformedMeshOnly);
  const artifactRevision =
    !deformedMeshOnly && (compiled.stepBase64 || compiled.svg) &&
    (!compiled.artifactRevision || compiled.artifactRevision === geometryRevision) ? geometryRevision : undefined;

  const scultaMeta: ScultaAssemblyMetadata = JSON.parse(
    JSON.stringify({
      engineVersion: 'sculta-0.4.6',
      sourceScript: compiled.script,
      params: compiled.params,
      paramSchema: compiled.paramSchema,
      geometryRevision,
      ...(artifactRevision ? { artifactRevision } : {}),
      ...(deformedMeshOnly ? { deformedMeshOnly: true } : {}),
      manifest: {
        ...compiled.manifest,
        assemblyId: nodeId,
        nodeId,
        designRevision: geometryRevision,
        projectedViews: compiled.projectedViews ?? compiled.manifest.projectedViews,
      },
      ...(compiled.previewPngBase64
        ? { previewPngDataUrl: `data:image/png;base64,${compiled.previewPngBase64}` }
        : {}),
      ...(opts.referenceImageDataUrl ? { referenceImageDataUrl: opts.referenceImageDataUrl } : {}),
      ...(opts.referenceImageTitle ? { referenceImageTitle: opts.referenceImageTitle } : {}),
      aiSynthesized: true,
      aiNote: generated.visualCritiqueApplied
        ? `Free Sculta CAD by ${generated.modelUsed ?? 'AI'} (4-view visually verified)`
        : `Free Sculta CAD by ${generated.modelUsed ?? 'AI'}`,
      ...(!deformedMeshOnly && compiled.stepBase64 ? { stepBase64: compiled.stepBase64 } : {}),
      ...(!deformedMeshOnly && compiled.svg ? { blueprintSvg: compiled.svg } : {}),
      ...(typeof compiled.lintClean === 'boolean' ? { lintClean: compiled.lintClean } : {}),
      ...(compiled.lintFindings?.length ? { lintFindings: compiled.lintFindings } : {}),
      ...(compiled.booleanApproximate ? { booleanApproximate: true } : {}),
    }),
  ) as ScultaAssemblyMetadata;

  const displayName = generated.title || compiled.manifest.name || 'AI Sculpted Booth';
  const parsedNode = ItemNode.parse({
    id: nodeId,
    name: displayName,
    parentId: levelId,
    position,
    rotation,
    ...(hostWallId ? { wallId: hostWallId } : {}),
    asset: {
      id: `sculta-free-${nodeId}`,
      category: 'furniture',
      name: displayName,
      thumbnail: compiled.previewPngBase64 ? `data:image/png;base64,${compiled.previewPngBase64}` : '',
      src,
      dimensions: dimsM,
      rotation: [0, 0, 0],
    },
    metadata: {
      source: 'sculta-parametric',
      pieceId: nodeId,
      kind: 'booth',
      subtype: 'free-sculta-booth',
      customModel: true,
      boothGroupId,
      boothTitle: displayName,
      scultaAssembly: scultaMeta,
    },
  });

  store.createNodes([{ node: parsedNode as AnyNode, parentId: levelId }]);
  opts.onInvalidate?.();

  return {
    boothGroupId,
    nodeId,
    title: displayName,
    anchorMode,
    overallMm: compiled.manifest.overallMm,
    partCount: compiled.manifest.parts.length,
    clashCount: compiled.manifest.clashCount,
    sourceScript: compiled.script,
    previewPngBase64: compiled.previewPngBase64 ?? undefined,
    warnings: generated.warnings,
  };
}

// ------------------------------------------------------------------ Progressive Realtime Streaming Builder

export type ProgressiveStageStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed';

export interface ProgressiveStageProgress {
  id: string;
  shortLabel: string;
  title: string;
  status: ProgressiveStageStatus;
  detail?: string;
  partCount?: number;
  clashCount?: number;
}

export interface ProgressiveBoothBuildResult {
  boothGroupId: string;
  nodeId: string;
  title: string;
  modelUsed: string | null;
  overallMm: [number, number, number];
  partCount: number;
  clashCount: number;
  sourceScript: string;
  previewPngBase64?: string;
  stagesCompleted: number;
  totalStages: number;
  warnings: string[];
}

export type ProgressiveBuildPhase = 'stages' | 'design-check' | 'develop' | 'finalize';

export interface ProgressiveResumeCheckpoint {
  plan: ProgressiveBuildPlan;
  stages: ProgressiveStageStep[];
  progress: ProgressiveStageProgress[];
  boothGroupId: string;
  liveNodeId: string | null;
  currentScript: string;
  latestCompiled: ScultaCompiledAssemblyResult | null;
  hasFinalStepSvg: boolean;
  stagesCompleted: number;
  phase: ProgressiveBuildPhase;
  nextStageIndex: number;
  maxDevRounds?: number;
  revision?: number;
  geometryKey?: string;
  devRound: number;
  exportStatus?: 'complete' | 'missing-step-svg' | 'mesh-only';
  failedStagesSummary: string[];
  usedModels: string[];
  anchor: SceneAnchorContext;
  referenceImageDataUrl?: string;
  referenceImageTitle?: string;
  prompt?: string;
}

function geometryKey(node?: Record<string, unknown> | null) {
  const assembly = (node?.metadata as { scultaAssembly?: ScultaAssemblyMetadata })?.scultaAssembly;
  return assembly ? computeScultaGeometryRevision({
    sourceScript: assembly.sourceScript, params: assembly.params, engine: assembly.geometryRevision,
  }) : undefined;
}

function staleBuild(): never {
  throw new Error('This booth changed or was deleted during the request. The newer scene was preserved.');
}

/**
 * Pure concurrency/lifecycle guard for async booth updates:
 * - Blocks recreating a deleted node when `mustExist` is true.
 * - Rejects stale results after edits, undo or a competing build.
 */
export function canCommitBoothNodeUpdate(
  liveNode: Record<string, unknown> | undefined | null,
  opts: { mustExist?: boolean; expectedRevision?: number; expectedKey?: string },
): { ok: boolean; reason?: 'deleted' | 'stale-revision'; liveRevision: number } {
  if (!liveNode) {
    return opts.mustExist
      ? { ok: false, reason: 'deleted', liveRevision: 0 }
      : { ok: true, liveRevision: 0 };
  }
  const liveRevision = readBoothProcessFromNode(liveNode)?.revision ?? 1;
  if ((opts.expectedRevision !== undefined && liveRevision !== opts.expectedRevision) ||
      (opts.expectedKey !== undefined && geometryKey(liveNode) !== opts.expectedKey)) {
    return { ok: false, reason: 'stale-revision', liveRevision };
  }
  return { ok: true, liveRevision };
}


/**
 * Creates or hot-swaps a progressive Free-Sculta booth ItemNode directly inside
 * the active Pascal 3D scene so each completed stage materializes live on canvas.
 * Preserves user-dragged position/rotation on existing nodes, and respects
 * `mustExist` / `expectedRevision` so async completions NEVER recreate deleted
 * nodes or clobber newer manual edits.
 */
function upsertProgressiveScultaBoothNode(opts: {
  existingNodeId: string | null;
  mustExist?: boolean;
  expectedRevision?: number;
  expectedKey?: string;
  boothGroupId: string;
  title: string;
  compiled: ScultaCompiledAssemblyResult;
  modelUsed: string | null;
  anchor: SceneAnchorContext;
  referenceImageDataUrl?: string;
  referenceImageTitle?: string;
  boothProcess?: PersistedBoothProcess;
  onInvalidate?: () => void;
}): { nodeId: string; revision: number } | null {
  const store = getSceneStore() as SceneStoreLike & { markDirty?: (id: string) => void };
  const existing = opts.existingNodeId ? store.nodes[opts.existingNodeId] : undefined;
  const guard = canCommitBoothNodeUpdate(existing, {
    mustExist: opts.mustExist ?? Boolean(opts.existingNodeId),
    expectedRevision: opts.expectedRevision,
    expectedKey: opts.expectedKey,
  });
  if (!guard.ok) {
    return null;
  }

  const levelId = ensureActiveLevelId(store);
  const compiled = opts.compiled;

  const glbBytes = base64ToUint8(compiled.glbBase64);
  const src = registerManagedGlbBlob(glbBytes);
  const [wMm, dMm, hMm] = compiled.manifest.overallMm;
  const dimsM: [number, number, number] = [
    Math.max(0.1, Number((wMm / 1000).toFixed(4))),
    Math.max(0.1, Number((hMm / 1000).toFixed(4))),
    Math.max(0.1, Number((dMm / 1000).toFixed(4))),
  ];

  let position: [number, number, number] = [
    Number(opts.anchor.centerM[0].toFixed(4)),
    0,
    Number(opts.anchor.centerM[1].toFixed(4)),
  ];
  let rotation: [number, number, number] = [0, 0, 0];
  let hostWallId: string | undefined;

  if (opts.anchor.mode === 'selected-wall' && opts.anchor.selectedWallId) {
    const side = opts.anchor.selectedWallSide ?? 'front';
    const wallGeom = extractHostWallContext(opts.anchor.selectedWallId, getSceneStore().nodes, side);
    if (wallGeom) {
      const sgn = side === 'back' ? -1 : 1;
      const distFromWallCenter = wallGeom.halfThicknessM + dimsM[2] / 2 + 0.006;
      position = [
        Number((wallGeom.midX + wallGeom.nx * distFromWallCenter * sgn).toFixed(4)),
        0,
        Number((wallGeom.midZ + wallGeom.nz * distFromWallCenter * sgn).toFixed(4)),
      ];
      rotation = [0, Number((sgn === 1 ? -wallGeom.angle : -wallGeom.angle + Math.PI).toFixed(5)), 0];
      hostWallId = opts.anchor.selectedWallId;
    }
  }

  const targetNodeId = existing && opts.existingNodeId ? opts.existingNodeId : uid('item');
  const geometryRevision =
    compiled.geometryRevision ??
    computeScultaGeometryRevision({
      sourceScript: compiled.script,
      params: compiled.params,
      engine: compiled.engine,
    });
  const deformedMeshOnly = Boolean(compiled.deformedMeshOnly);
  const artifactRevision =
    !deformedMeshOnly && (compiled.stepBase64 || compiled.svg) &&
    (!compiled.artifactRevision || compiled.artifactRevision === geometryRevision) ? geometryRevision : undefined;

  const scultaMeta: ScultaAssemblyMetadata = JSON.parse(
    JSON.stringify({
      engineVersion: 'sculta-0.4.6',
      sourceScript: compiled.script,
      params: compiled.params,
      paramSchema: compiled.paramSchema,
      geometryRevision,
      ...(artifactRevision ? { artifactRevision } : {}),
      ...(deformedMeshOnly ? { deformedMeshOnly: true } : {}),
      manifest: {
        ...compiled.manifest,
        assemblyId: targetNodeId,
        nodeId: targetNodeId,
        designRevision: geometryRevision,
        projectedViews: compiled.projectedViews ?? compiled.manifest.projectedViews,
      },
      ...(compiled.previewPngBase64
        ? { previewPngDataUrl: `data:image/png;base64,${compiled.previewPngBase64}` }
        : {}),
      ...(opts.referenceImageDataUrl ? { referenceImageDataUrl: opts.referenceImageDataUrl } : {}),
      ...(opts.referenceImageTitle ? { referenceImageTitle: opts.referenceImageTitle } : {}),
      aiSynthesized: true,
      aiNote: `Progressive Free Sculta CAD by ${opts.modelUsed ?? 'AI'}`,
      ...(!deformedMeshOnly && compiled.stepBase64 ? { stepBase64: compiled.stepBase64 } : {}),
      ...(!deformedMeshOnly && compiled.svg ? { blueprintSvg: compiled.svg } : {}),
      ...(typeof compiled.lintClean === 'boolean' ? { lintClean: compiled.lintClean } : {}),
      ...(compiled.lintFindings?.length ? { lintFindings: compiled.lintFindings } : {}),
      ...(compiled.booleanApproximate ? { booleanApproximate: true } : {}),
    }),
  ) as ScultaAssemblyMetadata;

  const nextRevision = Math.max(guard.liveRevision + 1, opts.boothProcess?.revision ?? 1);
  const stampedProcess = opts.boothProcess
    ? {
        ...JSON.parse(JSON.stringify(opts.boothProcess)),
        revision: nextRevision,
        exportStatus: exportStatus(compiled),
      }
    : undefined;

  if (existing && opts.existingNodeId) {
    const prevAsset = (existing.asset ?? {}) as Record<string, unknown>;
    const prevMeta = (existing.metadata ?? {}) as Record<string, unknown>;
    // ALWAYS preserve the user's live position & rotation on an existing node!
    const preservedPos =
      Array.isArray(existing.position) && existing.position.length === 3
        ? (existing.position as [number, number, number])
        : position;
    const preservedRot =
      Array.isArray(existing.rotation) && existing.rotation.length === 3
        ? (existing.rotation as [number, number, number])
        : rotation;
    store.updateNode(opts.existingNodeId, {
      name: opts.title,
      position: preservedPos,
      rotation: preservedRot,
      asset: {
        ...prevAsset,
        name: opts.title,
        src,
        thumbnail: compiled.previewPngBase64 ? `data:image/png;base64,${compiled.previewPngBase64}` : '',
        dimensions: dimsM,
      },
      metadata: {
        ...prevMeta,
        boothGroupId: opts.boothGroupId,
        boothTitle: opts.title,
        scultaAssembly: scultaMeta,
        ...(stampedProcess ? { boothProcess: stampedProcess } : {}),
      },
    });
    store.markDirty?.(opts.existingNodeId);
    notifySceneMutated();
    opts.onInvalidate?.();
    return { nodeId: opts.existingNodeId, revision: nextRevision };
  }

  const parsedNode = ItemNode.parse({
    id: targetNodeId,
    name: opts.title,
    parentId: levelId,
    position,
    rotation,
    ...(hostWallId ? { wallId: hostWallId } : {}),
    asset: {
      id: `sculta-free-${targetNodeId}`,
      category: 'furniture',
      name: opts.title,
      thumbnail: compiled.previewPngBase64 ? `data:image/png;base64,${compiled.previewPngBase64}` : '',
      src,
      dimensions: dimsM,
      rotation: [0, 0, 0],
    },
    metadata: {
      source: 'sculta-parametric',
      pieceId: targetNodeId,
      placementId: targetNodeId,
      kind: 'booth',
      subtype: 'free-sculta-booth',
      customModel: true,
      boothGroupId: opts.boothGroupId,
      boothTitle: opts.title,
      scultaAssembly: scultaMeta,
      ...(stampedProcess ? { boothProcess: stampedProcess } : {}),
    },
  });

  store.createNodes([{ node: parsedNode as AnyNode, parentId: levelId }]);
  store.markDirty?.(targetNodeId);
  notifySceneMutated();
  opts.onInvalidate?.();
  return { nodeId: targetNodeId, revision: nextRevision };
}

/**
 * Persists an updated `PersistedBoothProcess` snapshot onto an existing Pascal
 * booth node (without replacing its 3D mesh) with revision protection so stale
 * async updates cannot overwrite newer manual edits or recreate deleted nodes.
 */
function writeBoothProcessToNode(
  nodeId: string | null,
  process: PersistedBoothProcess,
  opts?: { expectedRevision?: number; expectedKey?: string },
): number | null {
  if (!nodeId) return null;
  const store = getSceneStore();
  const nd = store.nodes[nodeId];
  const guard = canCommitBoothNodeUpdate(nd, {
    mustExist: true,
    expectedRevision: opts?.expectedRevision,
    expectedKey: opts?.expectedKey,
  });
  if (!guard.ok || !nd) return null;
  const nextRevision = Math.max(guard.liveRevision + 1, process.revision ?? 1);
  const prevMeta = (nd.metadata ?? {}) as Record<string, unknown>;
  store.updateNode(nodeId, {
    metadata: {
      ...prevMeta,
      boothProcess: {
        ...JSON.parse(JSON.stringify(process)),
        revision: nextRevision,
      },
    },
  });
  return nextRevision;
}

/**
 * Appends a structured edit log entry (e.g., from BoothEditStudio point drag /
 * envelope stretch) onto the selected booth's persisted `metadata.boothProcess`.
 */
export function recordBoothEditOnNode(
  nodeId: string,
  entry: Omit<BoothEditLogEntry, 'id' | 'at'>,
  opts?: { previewPngBase64?: string | null },
): PersistedBoothProcess | null {
  const store = getSceneStore();
  const nd = store.nodes[nodeId];
  if (!nd) return null;
  const existing = readBoothProcessFromNode(nd);
  if (!existing) return null;
  const updated = appendBoothEditEntry(existing, entry, {
    ...(opts?.previewPngBase64
      ? { previewPngDataUrl: `data:image/png;base64,${opts.previewPngBase64}` }
      : {}),
  });
  writeBoothProcessToNode(nodeId, updated);
  return updated;
}

/**
 * Reconstructs a `ProgressiveResumeCheckpoint` directly from a paused booth's
 * persisted `metadata.boothProcess` + `metadata.scultaAssembly`, allowing the
 * user to resume ANY paused booth even after creating other booths in the scene.
 */
export function reconstructResumeCheckpointFromNode(
  nodeId: string,
  node: Record<string, unknown> | undefined | null,
): ProgressiveResumeCheckpoint | null {
  if (!node) return null;
  const proc = readBoothProcessFromNode(node);
  const rs = proc?.resumeState;
  if (!proc || !rs) return null;
  const meta = (node.metadata ?? {}) as { scultaAssembly?: ScultaAssemblyMetadata };
  const sculta = meta.scultaAssembly;
  const previewPngBase64 = sculta?.previewPngDataUrl?.split(',')[1];
  const key = geometryKey(node);
  const edited = rs.geometryKey !== undefined && key !== rs.geometryKey;
  const artifactsMatch = hasCurrentCadArtifacts(sculta);
  const latestCompiled: ScultaCompiledAssemblyResult | null = sculta?.manifest
    ? {
        ok: true,
        engine: 'sculta-worker',
        elapsedMs: 0,
        script: sculta.sourceScript,
        params: sculta.params ?? {},
        paramSchema: sculta.paramSchema ?? [],
        glbBase64: '',
        stepBase64: artifactsMatch ? sculta.stepBase64 ?? null : null,
        previewPngBase64: previewPngBase64 ?? null,
        deformedMeshOnly: isDeformedMeshOnlySculta(sculta),
        ...(artifactsMatch && sculta.blueprintSvg ? { svg: sculta.blueprintSvg } : {}),
        manifest: sculta.manifest,
        projectedViews: sculta.manifest.projectedViews ?? ({} as ScultaCompiledAssemblyResult['projectedViews']),
        warnings: proc.warnings ?? [],
        ...(typeof sculta.lintClean === 'boolean' ? { lintClean: sculta.lintClean } : {}),
        ...(sculta.lintFindings ? { lintFindings: sculta.lintFindings } : {}),
      }
    : null;

  const inferredPhase: ProgressiveBuildPhase =
    rs.phase ??
    (rs.nextStageIndex < rs.stages.length
      ? 'stages'
      : rs.hasFinalStepSvg
        ? 'design-check'
        : 'finalize');

  return {
    plan: rs.plan,
    stages: rs.stages,
    progress: proc.stages.map((s) => ({ ...s })),
    boothGroupId: proc.boothGroupId,
    liveNodeId: nodeId,
    currentScript: sculta?.sourceScript ?? '',
    latestCompiled,
    hasFinalStepSvg: exportStatus(latestCompiled) === 'complete',
    stagesCompleted: proc.stagesCompleted,
    revision: proc.revision ?? 1,
    geometryKey: key,
    phase: edited && inferredPhase !== 'stages' ? 'design-check' : inferredPhase,
    nextStageIndex: rs.nextStageIndex,
    devRound: edited ? 1 : rs.devRound ?? 1,
    maxDevRounds: rs.maxDevRounds,
    exportStatus: exportStatus(latestCompiled),
    failedStagesSummary: [...rs.failedStagesSummary],
    usedModels: [...rs.usedModels],
    anchor: rs.anchor,
    referenceImageDataUrl: proc.referenceImageDataUrl,
    referenceImageTitle: proc.referenceImageTitle,
    prompt: proc.prompt,
  };
}

/**
 * Runs the full real-time progressive Free-Sculta build:
 *   Plan -> Slab -> (No Walls | Wall 1..4) -> Overhead -> Wall Detailing -> Items -> Lighting & Signage
 * Streams status updates in real time and updates the live 3D Pascal viewport
 * after EVERY single stage completes.
 */
export async function runProgressiveScultaBoothBuild(opts: {
  prompt?: string;
  referenceImageDataUrl?: string;
  referenceImageTitle?: string;
  anchor: SceneAnchorContext;
  replaceBoothGroupId?: string | null;
  resumeFrom?: ProgressiveResumeCheckpoint | null;
  signal?: AbortSignal;
  onStatus?: (message: string) => void;
  onPlanReady?: (plan: ProgressiveBuildPlan, progress: ProgressiveStageProgress[]) => void;
  onStagesUpdate?: (progress: ProgressiveStageProgress[], latestPreviewPng?: string) => void;
  onCheckpoint?: (checkpoint: ProgressiveResumeCheckpoint | null) => void;
  onCheckComplete?: (check: BoothDesignCheckRecord) => void;
  onStageNodeReady?: (partial: {
    nodeId: string;
    boothGroupId: string;
    title: string;
    modelUsed: string | null;
    overallMm: [number, number, number];
    partCount: number;
    clashCount: number;
    sourceScript: string;
    previewPngBase64?: string;
    stagesCompleted: number;
    totalStages: number;
  }) => void;
  onInvalidate?: () => void;
}): Promise<ProgressiveBoothBuildResult> {
  opts.signal?.throwIfAborted();

  const requested = opts.resumeFrom;
  const live = requested?.liveNodeId ? getSceneStore().nodes[requested.liveNodeId] : undefined;
  if (requested?.liveNodeId && !live) staleBuild();
  // Prefer persisted geometry and the current process after a manual edit or page reload.
  const resume = (requested?.liveNodeId && reconstructResumeCheckpointFromNode(requested.liveNodeId, live))
    || requested || null;
  if (requested?.liveNodeId && resume === requested &&
      !canCommitBoothNodeUpdate(live, { mustExist: true, expectedRevision: requested.revision,
        expectedKey: requested.geometryKey }).ok) staleBuild();
  const activeAnchor = resume ? resume.anchor : opts.anchor;
  const activeRefUrl = resume ? (resume.referenceImageDataUrl ?? opts.referenceImageDataUrl) : opts.referenceImageDataUrl;
  const activeRefTitle = resume ? (resume.referenceImageTitle ?? opts.referenceImageTitle) : opts.referenceImageTitle;
  const activePrompt = resume ? (opts.prompt?.trim() || resume.prompt) : opts.prompt;

  if (!resume && opts.replaceBoothGroupId) {
    removeBoothFromScene(opts.replaceBoothGroupId, opts.onInvalidate);
  }

  const sceneAnchorPayload = {
    mode: activeAnchor.mode,
    ceilingHeightMm: activeAnchor.ceilingHeightMm,
    selectedWallLengthMm: activeAnchor.selectedWallLengthMm,
    selectedWallHeightMm: activeAnchor.selectedWallHeightMm,
    availableFloorMm: activeAnchor.availableFloorMm,
  };

  // ---- Stage 0: Visual Architectural Plan (skipped when resuming mid-flight) ----
  let plan: ProgressiveBuildPlan | null = resume ? resume.plan : null;
  let stages: ProgressiveStageStep[] = resume ? resume.stages : [];
  const usedModels = new Set<string>(resume ? resume.usedModels : []);
  const summarizeModels = (): string | null =>
    usedModels.size > 0 ? Array.from(usedModels).join(' + ') : null;
  if (!resume) {
    const ev = await runStage('plan', {
      stageKind: 'plan', prompt: activePrompt, referenceImageDataUrl: activeRefUrl,
      sceneAnchor: sceneAnchorPayload,
    }, resolveAiHeaders(), opts.onStatus, opts.signal);
    plan = ev.plan;
    stages = ev.stages;
    if (ev.modelUsed) usedModels.add(ev.modelUsed);
  }
  const resolvedPlan = plan as ProgressiveBuildPlan;

  const progress: ProgressiveStageProgress[] = resume
    ? resume.progress.map((p, idx) =>
        idx >= resume.nextStageIndex && p.status === 'failed'
          ? { ...p, status: 'pending', detail: undefined }
          : { ...p },
      )
    : stages.map((st) => ({
        id: st.id,
        shortLabel: st.shortLabel,
        title: st.title,
        status: st.skipBuild ? 'skipped' : 'pending',
        detail: st.skipBuild ? st.title : undefined,
      }));
  opts.onPlanReady?.(resolvedPlan, [...progress]);

  const buildableIndices = stages
    .map((st, i) => (st.skipBuild ? -1 : i))
    .filter((i) => i >= 0);
  if (!buildableIndices.length && (!resume || resume.phase === 'stages')) {
    throw new Error('Build plan contained no buildable architectural stages.');
  }
  const lastBuildableIdx = buildableIndices[buildableIndices.length - 1]!;
  const totalStages = buildableIndices.length || readBoothProcessFromNode(live)?.totalStages || 0;
  let revision = resume?.revision;
  let key = resume?.geometryKey;
  let phase: ProgressiveBuildPhase = resume?.phase ?? 'stages';
  let devRound = resume?.devRound ?? 1;
  const maxDevRounds = resume?.maxDevRounds ?? 2;

  const boothGroupId = resume ? resume.boothGroupId : opts.replaceBoothGroupId ?? uid('booth');
  const buildState: {
    liveNodeId: string | null;
    currentScript: string;
    latestCompiled: ScultaCompiledAssemblyResult | null;
    hasFinalStepSvg: boolean;
    stagesCompleted: number;
  } = resume
    ? {
        liveNodeId: resume.liveNodeId,
        currentScript: resume.currentScript,
        latestCompiled: resume.latestCompiled,
        hasFinalStepSvg: exportStatus(resume.latestCompiled) === 'complete',
        stagesCompleted: resume.stagesCompleted,
      }
    : {
        liveNodeId: null,
        currentScript: '',
        latestCompiled: null,
        hasFinalStepSvg: false,
        stagesCompleted: 0,
      };
  const failedStagesSummary: string[] = resume ? [...resume.failedStagesSummary] : [];
  const warnings: string[] = [...(readBoothProcessFromNode(live)?.warnings ?? [])];

  const existingProcessOnNode =
    resume && buildState.liveNodeId
      ? readBoothProcessFromNode(getSceneStore().nodes[buildState.liveNodeId])
      : null;
  const processCreatedAt = existingProcessOnNode?.createdAt ?? new Date().toISOString();
  const editHistory: BoothEditLogEntry[] = existingProcessOnNode
    ? [...existingProcessOnNode.editHistory]
    : [];
  const designChecks: BoothDesignCheckRecord[] = existingProcessOnNode?.designChecks
    ? [...existingProcessOnNode.designChecks]
    : [];

  const buildPersistedProcess = (
    status: PersistedBoothProcess['status'],
    nextStageIndex: number,
  ): PersistedBoothProcess => {
    const resumeState: PersistedBoothResumeState | null =
      status === 'completed'
        ? null
        : {
            plan: resolvedPlan,
            stages,
            nextStageIndex, phase, devRound, maxDevRounds, geometryKey: key,
            failedStagesSummary: [...failedStagesSummary],
            usedModels: Array.from(usedModels),
            hasFinalStepSvg: buildState.hasFinalStepSvg,
            anchor: activeAnchor,
          };
    const previewB64 = buildState.latestCompiled?.previewPngBase64;
    return {
      version: 1,
      boothGroupId,
      exportStatus: exportStatus(buildState.latestCompiled),
      title: resolvedPlan.title,
      status,
      modelUsed: summarizeModels(),
      ...(activePrompt ? { prompt: activePrompt } : {}),
      ...(activeRefUrl ? { referenceImageDataUrl: activeRefUrl } : {}),
      ...(activeRefTitle ? { referenceImageTitle: activeRefTitle } : {}),
      ...(previewB64
        ? { previewPngDataUrl: `data:image/png;base64,${previewB64}` }
          : {}),
      plan: resolvedPlan,
      stages: progress.map((p) => ({ ...p })),
      stagesCompleted: buildState.stagesCompleted,
      totalStages,
      warnings: [...warnings],
      resumeState,
      designChecks: designChecks.slice(-12),
      editHistory: editHistory.slice(-40),
      createdAt: processCreatedAt,
      updatedAt: new Date().toISOString(),
    };
  };

  function emitCheckpoint(nextStageIndex: number, status: 'paused' | 'building' = 'building') {
    if (buildState.liveNodeId) {
      const updated = writeBoothProcessToNode(buildState.liveNodeId,
        buildPersistedProcess(status, nextStageIndex), { expectedRevision: revision, expectedKey: key });
      if (updated === null) staleBuild();
      revision = updated;
    }
    opts.onCheckpoint?.({
      plan: resolvedPlan, stages, progress: progress.map(p => ({ ...p })), boothGroupId,
      ...buildState, nextStageIndex, phase, devRound, maxDevRounds, revision, geometryKey: key,
      exportStatus: exportStatus(buildState.latestCompiled),
      failedStagesSummary: [...failedStagesSummary], usedModels: Array.from(usedModels),
      anchor: activeAnchor, referenceImageDataUrl: activeRefUrl, referenceImageTitle: activeRefTitle,
      prompt: activePrompt,
    });
  }

  function showProgress() {
    opts.onStagesUpdate?.([...progress], buildState.latestCompiled?.previewPngBase64 ?? undefined);
  }

  function progressRow(id: string, title: string) {
    let index = progress.findIndex(row => row.id === id);
    if (index === -1) index = progress.length;
    progress[index] = { id, title, shortLabel: title, status: 'running' };
    return index;
  }

  function acceptGeometry(
    sc: ScultaCompiledAssemblyResult,
    nextState: { nextStageIndex: number; stagesCompleted: number; phase: ProgressiveBuildPhase; devRound: number },
  ) {
    opts.signal?.throwIfAborted();
    if (!sc.ok || !sc.glbBase64 || !sc.script.trim()) throw new Error('No valid compiled assembly returned.');
    const previous = buildState.liveNodeId;
    const stamp = buildPersistedProcess('building', nextState.nextStageIndex);
    stamp.stagesCompleted = nextState.stagesCompleted;
    const complete = exportStatus(sc) === 'complete';
    if (stamp.resumeState) {
      stamp.resumeState.phase = nextState.phase;
      stamp.resumeState.devRound = nextState.devRound;
      stamp.resumeState.hasFinalStepSvg = complete;
      stamp.resumeState.geometryKey = computeScultaGeometryRevision({
        sourceScript: sc.script, params: sc.params, engine: sc.geometryRevision ??
          computeScultaGeometryRevision({ sourceScript: sc.script, params: sc.params, engine: sc.engine }),
      });
    }
    stamp.previewPngDataUrl = sc.previewPngBase64 ? 'data:image/png;base64,' + sc.previewPngBase64 : undefined;
    const accepted = upsertProgressiveScultaBoothNode({
      existingNodeId: previous, expectedRevision: revision, expectedKey: key,
      boothGroupId, title: resolvedPlan.title, compiled: sc, modelUsed: summarizeModels(),
      anchor: activeAnchor, referenceImageDataUrl: activeRefUrl, referenceImageTitle: activeRefTitle,
      boothProcess: stamp, onInvalidate: opts.onInvalidate,
    });
    if (!accepted) staleBuild();
    buildState.liveNodeId = accepted.nodeId;
    revision = accepted.revision;
    key = stamp.resumeState?.geometryKey;
    buildState.currentScript = sc.script;
    buildState.latestCompiled = sc;
    buildState.hasFinalStepSvg = complete;
    buildState.stagesCompleted = nextState.stagesCompleted;
    next = nextState.nextStageIndex;
    phase = nextState.phase;
    devRound = nextState.devRound;
    opts.onStageNodeReady?.({
      nodeId: accepted.nodeId, boothGroupId, title: resolvedPlan.title, modelUsed: summarizeModels(),
      overallMm: sc.manifest.overallMm, partCount: sc.manifest.instances?.length ?? sc.manifest.parts.length,
      clashCount: sc.manifest.clashCount, sourceScript: sc.script,
      previewPngBase64: sc.previewPngBase64 ?? undefined, stagesCompleted: buildState.stagesCompleted, totalStages,
    });
  }

  function geometryPayload() {
    return {
      plan: resolvedPlan, ...stageGeometry(buildState.latestCompiled),
      currentPreviewPngBase64: buildState.latestCompiled?.previewPngBase64 ?? undefined,
      referenceImageDataUrl: activeRefUrl, prompt: activePrompt,
    };
  }

  let next = resume?.nextStageIndex ?? 0;
  let row = -1;
  const status = (message: string) => {
    if (row >= 0) progress[row] = { ...progress[row]!, detail: message };
    opts.onStatus?.(message);
    showProgress();
  };
  try {
    while (phase === 'stages' && next < stages.length) {
      const st = stages[next]!;
      if (st.skipBuild) { next++; continue; }
      row = next;
      progress[row] = { ...progress[row]!, status: 'running', detail: 'Starting…' };
      showProgress();
      emitCheckpoint(next);
      const ev = await runStage('compiled', {
        ...geometryPayload(), stageKind: 'build-stage', stageId: st.id,
        stageShortLabel: st.shortLabel, stageTitle: st.title, stageInstruction: st.instruction,
        currentScript: buildState.currentScript || undefined, sceneAnchor: sceneAnchorPayload,
        isFirstBuildStage: !buildState.currentScript.trim(), isFinalStage: next === lastBuildableIdx,
      }, resolveAiHeaders(), status, opts.signal);
      if (ev.modelUsed) usedModels.add(ev.modelUsed);
      const m = ev.compiled.manifest;
      const partCount = m.instances?.length ?? m.parts.length;
      progress[row] = { ...progress[row]!, status: 'done', partCount, clashCount: m.clashCount,
        detail: `${partCount} parts · ${m.clashCount} clashes` };
      warnings.push(...(ev.warnings ?? []));
      acceptGeometry(ev.compiled, {
        nextStageIndex: next + 1,
        stagesCompleted: buildState.stagesCompleted + 1,
        phase,
        devRound,
      });
      emitCheckpoint(next);
      showProgress();
    }
    if (!buildState.latestCompiled || !buildState.liveNodeId) throw new Error('No compiled booth to check.');
    if (phase === 'stages') phase = 'design-check';

    while (phase !== 'finalize') {
      const last = designChecks[designChecks.length - 1];
      const round = (last?.round ?? 0) + 1;
      if (phase === 'design-check' || !last) {
        phase = 'design-check';
        row = progressRow(`design_check_${round}`, `Design Check #${round}`);
        emitCheckpoint(next);
        showProgress();
        const { check } = await runStage('design-check', {
          ...geometryPayload(), stageKind: 'design-check', round, attempt: devRound,
          failedStagesSummary: devRound === 1 ? failedStagesSummary : [],
        }, resolveAiHeaders(), status, opts.signal);
        if (check.modelUsed) usedModels.add(check.modelUsed);
        const record = { ...check, round, at: new Date().toISOString() };
        designChecks.push(record);
        const detail = summarizeCheck(record);
        progress[row] = { ...progress[row]!, status: 'done', partCount: check.partCount,
          clashCount: check.clashCount, detail };
        editHistory.push({ id: makeBoothEditId('design-check'), at: record.at, kind: 'design-check',
          summary: `Design Check #${round} · ${detail} — ${record.verdict}`,
          partCount: check.partCount, clashCount: check.clashCount, modelUsed: check.modelUsed });
        phase = nextCheckPhase(record, devRound, maxDevRounds);
        emitCheckpoint(next);
        opts.onCheckComplete?.(record);
        showProgress();
        continue;
      }
      row = progressRow(`develop_${last.round}`, `Develop Loop #${last.round}`);
      emitCheckpoint(next);
      showProgress();
      const ev = await runStage('compiled', {
        ...geometryPayload(), stageKind: 'develop', round: last.round, attempt: devRound,
        currentScript: buildState.currentScript,
        designCheck: { ...last, missingFeatures: last.missingFeatures.slice(0, 8).map(s => s.slice(0, 220)),
          geometryFixes: last.geometryFixes.slice(0, 8).map(s => s.slice(0, 240)) },
      }, resolveAiHeaders(), status, opts.signal);
      if (ev.modelUsed) usedModels.add(ev.modelUsed);
      const m = ev.compiled.manifest;
      const partCount = m.instances?.length ?? m.parts.length;
      progress[row] = { ...progress[row]!, status: 'done', partCount, clashCount: m.clashCount,
        detail: `${partCount} parts · ${m.clashCount} clashes` };
      editHistory.push({ id: makeBoothEditId('develop'), at: new Date().toISOString(), kind: 'develop',
        summary: `Developing Loop #${last.round} applied`, partCount, clashCount: m.clashCount,
        modelUsed: ev.modelUsed });
      warnings.push(...(ev.warnings ?? []));
      acceptGeometry(ev.compiled, {
        nextStageIndex: next,
        stagesCompleted: buildState.stagesCompleted,
        phase: 'design-check',
        devRound: devRound + 1,
      });
      emitCheckpoint(next);
      showProgress();
    }

    opts.signal?.throwIfAborted();
    if (exportStatus(buildState.latestCompiled) === 'missing-step-svg') {
      row = progressRow('finalize', 'STEP and SVG');
      emitCheckpoint(next);
      showProgress();
      const ev = await runStage('compiled', {
        stageKind: 'finalize', plan: resolvedPlan, currentScript: buildState.currentScript,
        params: buildState.latestCompiled.params,
      }, {}, status, opts.signal);
      if (ev.compiled.script.trim() !== buildState.currentScript.trim() ||
          exportStatus(ev.compiled) !== 'complete') {
        throw new Error('Final STEP or SVG missing for the current geometry. Retry Finalize.');
      }
      progress[row] = { ...progress[row]!, status: 'done', detail: 'STEP and SVG ready' };
      acceptGeometry(ev.compiled, {
        nextStageIndex: next,
        stagesCompleted: buildState.stagesCompleted,
        phase,
        devRound,
      });
      showProgress();
    }
    opts.signal?.throwIfAborted();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (row >= 0) progress[row] = { ...progress[row]!, status: opts.signal?.aborted ? 'pending' : 'failed',
      detail: opts.signal?.aborted ? 'Paused' : message };
    emitCheckpoint(next, 'paused');
    showProgress();
    throw error;
  }

  const finalCompiled = buildState.latestCompiled;
  const partCount = finalCompiled.manifest.instances?.length ?? finalCompiled.manifest.parts.length;
  editHistory.push({
    id: makeBoothEditId('build'), at: new Date().toISOString(), kind: resume ? 'resume' : 'build',
    summary: `Completed ${buildState.stagesCompleted}/${totalStages} stages · ${partCount} parts`,
    partCount, clashCount: finalCompiled.manifest.clashCount, modelUsed: summarizeModels(),
  });
  if (writeBoothProcessToNode(buildState.liveNodeId, buildPersistedProcess('completed', next),
    { expectedRevision: revision, expectedKey: key }) === null) staleBuild();
  opts.onCheckpoint?.(null);
  return {
    boothGroupId, nodeId: buildState.liveNodeId, title: resolvedPlan.title, modelUsed: summarizeModels(),
    overallMm: finalCompiled.manifest.overallMm, partCount,
    clashCount: finalCompiled.manifest.clashCount, sourceScript: buildState.currentScript,
    previewPngBase64: finalCompiled.previewPngBase64 ?? undefined,
    stagesCompleted: buildState.stagesCompleted, totalStages, warnings,
  };
}

/**
 * Runs a dedicated 1:1 Image-Only Visual Replica Refinement on an already-built
 * Sculta booth, streaming live status and hot-swapping the existing 3D ItemNode in place!
 */
export async function runProgressiveScultaPolish(opts: {
  existingNodeId: string;
  boothGroupId: string;
  title: string;
  currentScript: string;
  currentPreviewPngBase64?: string | null;
  referenceImageDataUrl?: string;
  referenceImageTitle?: string;
  prompt?: string;
  anchor: SceneAnchorContext;
  preferredModel?: string | null;
  signal?: AbortSignal;
  onStatus?: (message: string) => void;
  onInvalidate?: () => void;
}): Promise<InstallFreeScultaBoothResult & { modelUsed: string | null }> {
  opts.signal?.throwIfAborted();
  const store = getSceneStore();
  const existingNode = store.nodes[opts.existingNodeId];
  const prevMeta = (existingNode?.metadata as { scultaAssembly?: ScultaAssemblyMetadata } | undefined)?.scultaAssembly;
  if (!existingNode || !prevMeta?.sourceScript || !prevMeta.manifest) staleBuild();
  if (hasExternalMeshLoad(prevMeta.sourceScript)) {
    throw new Error(
      'Hybrid 1:1 sculpted booths use binary mesh assets and cannot be AI-polished from script in place. Rebuild with Staged Clay CAD or AI Booth for script refinement.',
    );
  }
  const prevProcess = readBoothProcessFromNode(existingNode);
  const expectedKey = geometryKey(existingNode);
  const res = await runStage('compiled', {
      stageKind: 'polish',
      plan: prevProcess?.plan ?? {
        title: opts.title,
        overallMm: {
          W: prevMeta?.manifest?.overallMm?.[0] ?? 5600,
          D: prevMeta?.manifest?.overallMm?.[1] ?? 4400,
          H: prevMeta?.manifest?.overallMm?.[2] ?? 3200,
        },
        floor: { mode: 'raised-organic-plinth', heightMm: 100, description: 'Floor base' },
        walls: [],
        overhead: { mode: 'none', title: 'Top', description: '' },
        wallDetails: [],
        items: [],
      },
      currentScript: prevMeta.sourceScript,
      currentPreviewPngBase64: prevMeta.previewPngDataUrl?.split(',')[1],
      ...stageGeometry(prevMeta),
      referenceImageDataUrl: opts.referenceImageDataUrl ?? prevMeta.referenceImageDataUrl,
      prompt: opts.prompt,
    }, resolveAiHeaders(), opts.onStatus, opts.signal);
  opts.signal?.throwIfAborted();
  const nextStages = prevProcess ? prevProcess.stages.map((s) => ({ ...s })) : [];
  const polishStageIdx = nextStages.findIndex((s) => s.id === 'visual_polish');
  const polishRecord: ProgressiveStageProgress = {
    id: 'visual_polish',
    shortLabel: '1:1 Replica Polish',
    title: '1:1 Visual Replica & Clash Polish',
    status: 'done',
    partCount: res.compiled.manifest.parts.length,
    clashCount: res.compiled.manifest.clashCount,
    detail: `${res.compiled.manifest.parts.length} parts · ${res.compiled.manifest.clashCount === 0 ? '0 clash' : `${res.compiled.manifest.clashCount} overlap`}`,
  };
  if (polishStageIdx >= 0) nextStages[polishStageIdx] = polishRecord;
  else nextStages.push(polishRecord);

  const nextProcess: PersistedBoothProcess = prevProcess
    ? appendBoothEditEntry(
        prevProcess,
        {
          kind: 'polish',
          summary: opts.prompt?.trim()
            ? `Refined with note: "${opts.prompt.trim().slice(0, 120)}"`
            : '1:1 visual replica polish against reference photo',
          partCount: res.compiled.manifest.parts.length,
          clashCount: res.compiled.manifest.clashCount,
          modelUsed: res.modelUsed,
        },
        {
          ...(res.compiled.previewPngBase64
            ? { previewPngDataUrl: `data:image/png;base64,${res.compiled.previewPngBase64}` }
            : {}),
          stages: nextStages,
          modelUsed: res.modelUsed ?? prevProcess.modelUsed,
        },
      )
    : {
        version: 1,
        boothGroupId: opts.boothGroupId,
        title: opts.title,
        status: 'completed',
        modelUsed: res.modelUsed,
        ...(opts.referenceImageDataUrl ? { referenceImageDataUrl: opts.referenceImageDataUrl } : {}),
        ...(opts.referenceImageTitle ? { referenceImageTitle: opts.referenceImageTitle } : {}),
        ...(res.compiled.previewPngBase64
          ? { previewPngDataUrl: `data:image/png;base64,${res.compiled.previewPngBase64}` }
          : {}),
        stages: nextStages,
        stagesCompleted: 1,
        totalStages: 1,
        warnings: [],
        resumeState: null,
        editHistory: [
          {
            id: makeBoothEditId('polish'),
            at: new Date().toISOString(),
            kind: 'polish',
            summary: opts.prompt?.trim()
              ? `Refined with note: "${opts.prompt.trim().slice(0, 120)}"`
              : '1:1 visual replica polish against reference photo',
            partCount: res.compiled.manifest.parts.length,
            clashCount: res.compiled.manifest.clashCount,
            modelUsed: res.modelUsed,
          },
        ],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

  const accepted = upsertProgressiveScultaBoothNode({
    existingNodeId: opts.existingNodeId, mustExist: true, expectedKey,
    expectedRevision: prevProcess?.revision ?? 1,
    boothGroupId: opts.boothGroupId,
    title: opts.title,
    compiled: res.compiled,
    modelUsed: res.modelUsed,
    anchor: opts.anchor,
    referenceImageDataUrl: opts.referenceImageDataUrl,
    referenceImageTitle: opts.referenceImageTitle,
    boothProcess: nextProcess,
    onInvalidate: opts.onInvalidate,
  });
  if (!accepted) staleBuild();

  return {
    boothGroupId: opts.boothGroupId,
    nodeId: accepted.nodeId,
    title: opts.title,
    anchorMode: opts.anchor.mode,
    overallMm: res.compiled.manifest.overallMm,
    partCount: res.compiled.manifest.parts.length,
    clashCount: res.compiled.manifest.clashCount,
    sourceScript: res.script,
    previewPngBase64: res.compiled.previewPngBase64 ?? undefined,
    modelUsed: res.modelUsed,
    warnings: [],
  };
}

/**
 * Runs an on-demand **Design Check → Developing Loop** cycle directly on ANY
 * selected built booth (checking 4-view render vs reference photo, applying up to
 * `maxRounds` targeted CAD developments if score < 84 or gaps remain, and recording
 * every Design Check score & development round onto `node.metadata.boothProcess`).
 */
export async function runBoothDesignCheckAndDevelop(opts: {
  existingNodeId: string;
  maxRounds?: number;
  prompt?: string;
  signal?: AbortSignal;
  onStatus?: (message: string) => void;
  onCheckComplete?: (check: BoothDesignCheckRecord) => void;
  onInvalidate?: () => void;
}): Promise<{
  checks: BoothDesignCheckRecord[];
  developed: boolean;
  latestScore: number | null;
  scored: boolean;
  visualPassed: boolean;
  fabricationReady: boolean;
  passed: boolean;
  partCount: number;
  clashCount: number;
  sourceScript: string;
  previewPngBase64?: string;
}> {
  opts.signal?.throwIfAborted();
  const store = getSceneStore();
  const node = store.nodes[opts.existingNodeId];
  if (!node) throw new Error('Selected booth is no longer in the scene.');

  const meta = (node.metadata ?? {}) as { scultaAssembly?: ScultaAssemblyMetadata };
  const sculta = meta.scultaAssembly;
  if (!sculta?.sourceScript || !sculta.manifest) {
    throw new Error('Selected item has no editable Sculta script.');
  }
  if (hasExternalMeshLoad(sculta.sourceScript)) {
    throw new Error(
      'Hybrid 1:1 sculpted booths use binary mesh assets and cannot run the script-based Design Check & Developing Loop. Rebuild with Staged Clay CAD or AI Booth for script refinement.',
    );
  }

  const proc = readBoothProcessFromNode(node);
  if (!proc) throw new Error('Could not read booth process metadata.');

  const pos = Array.isArray(node.position) ? (node.position as number[]) : [0, 0, 0];
  const anchor: SceneAnchorContext = proc.resumeState?.anchor ?? {
    mode: 'picked-point',
    label: 'Selected booth position',
    ceilingHeightMm: sculta.manifest.overallMm[2] || 3600,
    availableFloorMm: [12000, 12000],
    centerM: [Number(pos[0]) || 0, Number(pos[2]) || 0],
    existingWallCount: 0,
    hasSlab: true,
  };
  const plan: ProgressiveBuildPlan = proc.plan ?? {
    title: proc.title,
    overallMm: {
      W: Math.round(sculta.manifest.overallMm[0] || 6000),
      D: Math.round(sculta.manifest.overallMm[1] || 5000),
      H: Math.round(sculta.manifest.overallMm[2] || 3600),
    },
    floor: { mode: 'raised-rect-plinth', heightMm: 100, description: 'Booth floor' },
    walls: [],
    overhead: { mode: 'none', title: 'Top', description: '' },
    wallDetails: [],
    items: [],
  };

  if (proc.resumeState) throw new Error('Resume the paused build before starting a new check.');
  const maxDevRounds = Math.max(0, Math.min(2, Math.floor(opts.maxRounds ?? 1)));
  const checkpoint = reconstructResumeCheckpointFromNode(opts.existingNodeId, {
    ...node, metadata: { ...meta, boothProcess: { ...proc, resumeState: {
      plan, anchor, stages: [], phase: 'design-check', devRound: 1, maxDevRounds, nextStageIndex: 0,
      hasFinalStepSvg: false, usedModels: proc.modelUsed ? [proc.modelUsed] : [], failedStagesSummary: [],
    } } },
  });
  if (!checkpoint) throw new Error('Could not prepare the selected booth for review.');
  const checks: BoothDesignCheckRecord[] = [];
  const result = await runProgressiveScultaBoothBuild({
    anchor, resumeFrom: checkpoint, prompt: opts.prompt,
    signal: opts.signal, onStatus: opts.onStatus, onInvalidate: opts.onInvalidate,
    onCheckComplete: check => { checks.push(check); opts.onCheckComplete?.(check); },
  });
  const latest = checks.at(-1);
  if (!latest) throw new Error('No design check returned.');
  return {
    checks, developed: checks.length > 1, latestScore: latest.score, scored: !!latest.scored,
    visualPassed: !!latest.visualPassed, fabricationReady: !!latest.fabricationReady,
    passed: latest.passed, partCount: result.partCount, clashCount: result.clashCount,
    sourceScript: result.sourceScript, previewPngBase64: result.previewPngBase64,
  };
}

export async function generateBoothSpecViaApi(opts: {
  prompt?: string;
  referenceImageDataUrl?: string;
  currentSpec?: BoothSpec | null;
  sceneAnchor?: SceneAnchorContext;
  signal?: AbortSignal;
}): Promise<BoothGenerateResponse> {
  const aiHeaders = resolveAiHeaders();

  const res = await fetch('/api/models/booth/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...aiHeaders },
    body: JSON.stringify({
      prompt: opts.prompt,
      referenceImageDataUrl: opts.referenceImageDataUrl,
      currentSpec: opts.currentSpec ?? undefined,
      sceneAnchor: opts.sceneAnchor
        ? {
            mode: opts.sceneAnchor.mode,
            ceilingHeightMm: opts.sceneAnchor.ceilingHeightMm,
            selectedWallLengthMm: opts.sceneAnchor.selectedWallLengthMm,
            selectedWallHeightMm: opts.sceneAnchor.selectedWallHeightMm,
            availableFloorMm: opts.sceneAnchor.availableFloorMm,
          }
        : undefined,
    }),
    signal: opts.signal,
  });

  const data = (await res.json().catch(() => null)) as
    | (BoothGenerateResponse & { error?: string })
    | { ok: false; error?: string }
    | null;
  if (!res.ok || !data?.ok || !('spec' in data)) {
    throw new Error(
      (data && 'error' in data && data.error) ||
        `AI booth analysis failed (HTTP ${res.status}). Check your key in AI Studio.`,
    );
  }
  return {
    ...data,
    spec: parseAndNormalizeBoothSpec(data.spec),
  };
}

/**
 * Deletes ONLY the nodes belonging to a previously added booth group without
 * touching any walls, doors, windows, slabs, or furniture of the host building.
 */
export function removeBoothFromScene(boothGroupId: string, onInvalidate?: () => void): number {
  const store = getSceneStore();
  const nodes = store.nodes ?? {};
  const toDelete: string[] = [];
  for (const [id, nd] of Object.entries(nodes)) {
    const meta = (nd?.metadata ?? {}) as Record<string, unknown>;
    if (meta.boothGroupId === boothGroupId) toDelete.push(id);
  }
  if (toDelete.length > 0) {
    store.deleteNodes(toDelete);
    onInvalidate?.();
  }
  return toDelete.length;
}

function ensureActiveLevelId(store: SceneStoreLike): string {
  const nodes = store.nodes ?? {};
  for (const nd of Object.values(nodes)) {
    if (nd?.type === 'wall' && typeof nd.parentId === 'string' && nodes[nd.parentId]?.type === 'level') {
      return nd.parentId;
    }
  }
  for (const [id, nd] of Object.entries(nodes)) {
    if (nd?.type === 'level') return id;
  }
  // Empty workspace fallback: initialize minimal site -> building -> level cleanly
  const siteId = uid('site');
  const buildingId = uid('building');
  const levelId = uid('level');
  const site = SiteNode.parse({ id: siteId, name: 'Site', parentId: null });
  const building = BuildingNode.parse({ id: buildingId, name: 'Building 1', parentId: siteId });
  const level = LevelNode.parse({ id: levelId, name: 'Level 1', parentId: buildingId });
  if (store.setScene) {
    store.setScene(
      {
        [siteId]: { ...site, children: [buildingId] },
        [buildingId]: { ...building, children: [levelId] },
        [levelId]: { ...level, children: [] },
      },
      [siteId],
    );
  } else {
    store.createNodes([
      { node: site as AnyNode },
      { node: building as AnyNode, parentId: siteId },
      { node: level as AnyNode, parentId: buildingId },
    ]);
  }
  return levelId;
}

/**
 * Appends a validated `BoothSpec` directly INSIDE the currently open Pascal 3D
 * model (preserving all existing walls, slabs, openings, and furniture), then
 * compiles and mounts every Sculta CAD assembly with Policy (A) precision.
 */
export async function buildBoothInCurrentScene(
  rawSpec: BoothSpec,
  opts: {
    anchor?: SceneAnchorContext;
    replaceBoothGroupId?: string | null;
    onProgress?: (msg: string) => void;
    onInvalidate?: () => void;
    signal?: AbortSignal;
  } = {},
): Promise<BuildBoothInSceneResult> {
  opts.signal?.throwIfAborted();
  const store = getSceneStore();

  // If refining an existing booth, cleanly replace ONLY that booth's nodes
  if (opts.replaceBoothGroupId) {
    removeBoothFromScene(opts.replaceBoothGroupId, opts.onInvalidate);
  }

  const anchor = opts.anchor ?? inspectBoothPlacementContext();
  const levelId = ensureActiveLevelId(store);
  const boothGroupId = opts.replaceBoothGroupId ?? uid('booth');

  // Only clamp booth height to wall height when explicitly anchoring flush against a selected wall!
  // On freestanding picked points (open exhibition floor/plaza), preserve full architectural height
  // up to 6500 mm so double-height hanging expo signage rings & tall canopies keep true proportions.
  const preSpec: BoothSpec =
    anchor.mode === 'selected-wall' && anchor.selectedWallLengthMm
      ? {
          ...rawSpec,
          footprintMm: {
            width: Math.min(rawSpec.footprintMm.width, Math.max(2500, Math.round(anchor.selectedWallLengthMm))),
            depth: rawSpec.footprintMm.depth,
            height: Math.min(
              rawSpec.footprintMm.height,
              Math.max(2400, Math.round(anchor.selectedWallHeightMm ?? anchor.ceilingHeightMm)),
            ),
          },
        }
      : rawSpec;

  const { spec, extraction, wallRoleToId, furnitureElevationsM, normalizationNotes } =
    compileBoothSpecToPascalExtraction(preSpec);
  const warnings: string[] = [...normalizationNotes];

  // Compute local-to-world 2D transform placing the booth INSIDE the existing model
  const W_m = spec.footprintMm.width / 1000;
  const D_m = spec.footprintMm.depth / 1000;
  let originX = anchor.centerM[0] - W_m / 2;
  let originZ = anchor.centerM[1] - D_m / 2;
  let cosA = 1;
  let sinA = 0;
  let nx = 0;
  let nz = 1;
  let wallAngleRad = 0;
  let reusedBackWallId: string | null = null;

  if (anchor.mode === 'selected-wall' && anchor.selectedWallId) {
    const side = anchor.selectedWallSide ?? 'front';
    const wallGeom = extractHostWallContext(anchor.selectedWallId, getSceneStore().nodes, side);
    if (wallGeom) {
      const sgn = side === 'back' ? -1 : 1;
      wallAngleRad = side === 'back' ? wallGeom.angle + Math.PI : wallGeom.angle;
      cosA = Math.cos(wallAngleRad);
      sinA = Math.sin(wallAngleRad);
      nx = wallGeom.nx * sgn;
      nz = wallGeom.nz * sgn;
      // Flush against the selected wall's face, centered along its span
      originX = wallGeom.midX - (W_m / 2) * cosA + nx * wallGeom.halfThicknessM;
      originZ = wallGeom.midZ - (W_m / 2) * sinA + nz * wallGeom.halfThicknessM;
      reusedBackWallId = anchor.selectedWallId;
    }
  }

  const toWorld = (lx: number, ly: number): { x: number; y: number } => ({
    x: Number((originX + lx * cosA + ly * nx).toFixed(4)),
    y: Number((originZ + lx * sinA + ly * nz).toFixed(4)),
  });
  const wallAngleDeg = (wallAngleRad * 180) / Math.PI;
  const toWorldRotDeg = (localDeg: number) => Math.round((((localDeg - wallAngleDeg) % 360) + 360) % 360);

  opts.onProgress?.(
    `Placing booth layout inside current model (${(W_m).toFixed(1)}×${(D_m).toFixed(1)} m)…`,
  );

  // Build SceneInstallContext targeting the EXISTING active levelId (strictly append-only)
  const installCtx: SceneInstallContext = {
    get nodes() {
      return getSceneStore().nodes as Record<string, unknown>;
    },
    createNodes: (ops) => getSceneStore().createNodes(ops as { node: unknown; parentId?: string }[]),
    levelId,
  };

  const tagMeta = { boothGroupId, boothTitle: spec.title };
  const allCreatedNodeIds: string[] = [];

  // 1. Only add a floor slab if the existing level has NO slab yet (empty scratch workspace)
  if (!anchor.hasSlab && extraction.slab) {
    const beforeSlabIds = new Set(
      Object.entries(getSceneStore().nodes)
        .filter(([, n]) => n?.type === 'slab')
        .map(([id]) => id),
    );
    const worldSlab = {
      ...extraction.slab,
      polygonM: extraction.slab.polygonM.map((p) => toWorld(p.x, p.y)),
    };
    installSlab(installCtx, worldSlab, [], tagMeta);
    for (const [id, n] of Object.entries(getSceneStore().nodes)) {
      if (n?.type === 'slab' && !beforeSlabIds.has(id)) allCreatedNodeIds.push(id);
    }
  }

  // 2. Append booth partition walls (skipping duplicate back wall when anchored to an existing selected wall!)
  const wallsToCreate: WallContract[] = extraction.walls
    .filter((w) => !(reusedBackWallId && w.id === wallRoleToId['back']))
    .map((w) => ({
      ...w,
      id: `${boothGroupId}_${w.id}`,
      startM: toWorld(w.startM.x, w.startM.y),
      endM: toWorld(w.endM.x, w.endM.y),
    }));

  const wallInstall = installWalls(installCtx, wallsToCreate, tagMeta);
  const runtimeWallIdBySemantic = new Map<string, string>();
  for (const entry of wallInstall.entries) {
    runtimeWallIdBySemantic.set(entry.semanticWallId, entry.runtimeWallId);
    allCreatedNodeIds.push(entry.runtimeWallId);
  }

  // Map booth wall roles ('back', 'left', 'right', 'spine') -> live Pascal WallNode IDs
  const liveWallIdByRole: Partial<Record<BoothWallRole, string>> = {};
  for (const [role, semId] of Object.entries(wallRoleToId)) {
    if (role === 'back' && reusedBackWallId) {
      liveWallIdByRole.back = reusedBackWallId;
    } else {
      const prefixed = `${boothGroupId}_${semId}`;
      const runtimeId = runtimeWallIdBySemantic.get(prefixed);
      if (runtimeId) liveWallIdByRole[role as BoothWallRole] = runtimeId;
    }
  }

  // 3. Append booth storage door(s) onto the newly created booth partition walls
  let addedDoorCount = 0;
  if (extraction.doors.length > 0 && wallsToCreate.length > 0) {
    const worldDoors: DoorContract[] = extraction.doors.map((d) => ({
      ...d,
      id: `${boothGroupId}_${d.id}`,
      wallId: `${boothGroupId}_${d.wallId}`,
      startM: toWorld(d.startM.x, d.startM.y),
      endM: toWorld(d.endM.x, d.endM.y),
    }));
    const wallMap = buildRuntimeWallMap(boothGroupId, wallInstall, wallsToCreate);
    const doorLedger = installDoors(installCtx, worldDoors, tagMeta, wallMap);
    addedDoorCount = doorLedger.installed;
  }

  // 4. Append booth furniture into the existing level + apply Policy (A) deck-aware elevation
  const beforeItemIds = new Set(
    Object.entries(getSceneStore().nodes)
      .filter(([, n]) => n?.type === 'item')
      .map(([id]) => id),
  );
  const worldFurniture = extraction.furniture.map((f) => ({
    ...f,
    id: `${boothGroupId}_${f.id}`,
    positionM: toWorld(f.positionM.x, f.positionM.y),
    rotationDeg: toWorldRotDeg(f.rotationDeg),
  }));
  const addedFurnitureCount = installFurniture(installCtx, worldFurniture, {
    progressive: false,
    metaExtras: tagMeta,
  });

  // Apply Policy (A) vertical deck elevation to newly installed booth furniture nodes
  const afterNodes = getSceneStore().nodes;
  for (const [nodeId, nd] of Object.entries(afterNodes)) {
    if (nd?.type !== 'item' || beforeItemIds.has(nodeId)) continue;
    allCreatedNodeIds.push(nodeId);
    const meta = (nd.metadata ?? {}) as Record<string, unknown>;
    const srcId = typeof meta.sourceRecordId === 'string' ? meta.sourceRecordId : '';
    const origId = srcId.startsWith(`${boothGroupId}_`) ? srcId.slice(boothGroupId.length + 1) : srcId;
    const elevM = furnitureElevationsM[origId];
    if (typeof elevM === 'number' && elevM > 0 && Array.isArray(nd.position) && nd.position.length >= 3) {
      getSceneStore().updateNode(nodeId, {
        position: [Number(nd.position[0]) || 0, elevM, Number(nd.position[2]) || 0],
      });
    }
  }

  // 5. Compile & mount every Sculta CAD assembly cleanly inside the existing scene
  const liveNodes = getSceneStore().nodes;
  const liveHostCtxByRole: Partial<Record<BoothWallRole, NonNullable<ReturnType<typeof extractHostWallContext>>['context']>> = {};
  for (const [role, liveId] of Object.entries(liveWallIdByRole)) {
    if (!liveId) continue;
    const geom = extractHostWallContext(liveId, liveNodes, 'front');
    if (geom) liveHostCtxByRole[role as BoothWallRole] = geom.context;
  }

  const scultaTasks = compileBoothScultaPlan(spec, liveHostCtxByRole);
  const scultaItemIds: string[] = [];

  const tagCreatedScultaNode = (nodeId: string) => {
    const nd = getSceneStore().nodes[nodeId];
    if (!nd) return;
    const prevMeta = (nd.metadata ?? {}) as Record<string, unknown>;
    getSceneStore().updateNode(nodeId, { metadata: { ...prevMeta, ...tagMeta } });
  };

  for (let i = 0; i < scultaTasks.length; i++) {
    opts.signal?.throwIfAborted();
    const task = scultaTasks[i]!;
    opts.onProgress?.(`Compiling Sculta CAD (${i + 1}/${scultaTasks.length}): ${task.label}…`);

    try {
      if (task.kind === 'structure-addon') {
        const hostWallId =
          liveWallIdByRole[task.hostWallRole] ??
          reusedBackWallId ??
          Object.values(liveWallIdByRole)[0];
        if (!hostWallId) {
          warnings.push(`Skipped "${task.label}": no host wall available.`);
          continue;
        }
        const saved = await saveStructureAddon({
          hostId: hostWallId,
          design: task.design,
          mount: {
            face: task.side,
            offsetXmm: task.offsetXmm,
            offsetYmm: 0,
            offsetZmm: 0,
          },
          onInvalidate: opts.onInvalidate,
          signal: opts.signal,
        });
        tagCreatedScultaNode(saved.nodeId);
        scultaItemIds.push(saved.nodeId);
        allCreatedNodeIds.push(saved.nodeId);
      } else if (task.kind === 'floor-unit' || task.kind === 'cad-module') {
        const wPos = toWorld(task.positionM[0], task.positionM[2]);
        const worldRotY = task.rotationY - wallAngleRad;
        const res = await installScultaFloorAssembly({
          name: task.label,
          script: task.script,
          position: [wPos.x, task.positionM[1], wPos.y],
          rotationY: worldRotY,
          includeSvg: true,
          onInvalidate: opts.onInvalidate,
        });
        if (res?.nodeId) {
          tagCreatedScultaNode(res.nodeId);
          scultaItemIds.push(res.nodeId);
          allCreatedNodeIds.push(res.nodeId);
        }
      } else if (task.kind === 'wall-feature') {
        const hostWallId =
          liveWallIdByRole[task.hostWallRole] ??
          reusedBackWallId ??
          Object.values(liveWallIdByRole)[0];
        if (!hostWallId) {
          warnings.push(`Skipped "${task.label}": no host wall available.`);
          continue;
        }
        const res = await installScultaWallAddon({
          wallId: hostWallId,
          side: task.side,
          name: task.label,
          script: task.script,
          includeSvg: true,
          onInvalidate: opts.onInvalidate,
        });
        if (res?.nodeId) {
          tagCreatedScultaNode(res.nodeId);
          scultaItemIds.push(res.nodeId);
          allCreatedNodeIds.push(res.nodeId);
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      warnings.push(`"${task.label}" failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  opts.onInvalidate?.();
  return {
    boothGroupId,
    spec,
    anchorMode: reusedBackWallId ? 'selected-wall' : anchor.mode,
    addedWallCount: wallInstall.installed,
    addedDoorCount,
    addedFurnitureCount,
    scultaItemIds,
    allCreatedNodeIds,
    warnings,
  };
}
