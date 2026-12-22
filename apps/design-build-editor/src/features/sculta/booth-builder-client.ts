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
import {
  detectFloatingParts,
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

  const scultaMeta: ScultaAssemblyMetadata = JSON.parse(
    JSON.stringify({
      engineVersion: 'sculta-0.4.6',
      sourceScript: compiled.script,
      params: compiled.params,
      paramSchema: compiled.paramSchema,
      manifest: {
        ...compiled.manifest,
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
      ...(compiled.stepBase64 ? { stepBase64: compiled.stepBase64 } : {}),
      ...(compiled.svg ? { blueprintSvg: compiled.svg } : {}),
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
  nextStageIndex: number;
  failedStagesSummary: string[];
  usedModels: string[];
  anchor: SceneAnchorContext;
  referenceImageDataUrl?: string;
  referenceImageTitle?: string;
  prompt?: string;
}

function isQuotaOrBillingStop(msg: string | null | undefined): boolean {
  if (!msg) return false;
  return /spending cap|spend cap|quota|billing|credit|limit exceeded|insufficient|resource_exhausted|\b429\b|invalid api key|unauthorized/i.test(
    msg,
  );
}

type StageStreamEvent =
  | { type: 'status'; message: string }
  | { type: 'plan'; plan: ProgressiveBuildPlan; stages: ProgressiveStageStep[]; modelUsed: string | null }
  | { type: 'design-check'; check: BoothDesignCheckResult }
  | {
      type: 'compiled';
      stageId: string;
      script: string;
      compiled: ScultaCompiledAssemblyResult;
      repairsUsed: number;
      warnings: string[];
      modelUsed: string | null;
    }
  | { type: 'error'; message: string };

async function callBoothStageStream(
  payload: Record<string, unknown>,
  onEvent: (ev: StageStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const aiHeaders = resolveAiHeaders();
  const res = await fetch('/api/models/booth/stage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...aiHeaders },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.body) {
    const txt = await res.text().catch(() => '');
    throw new Error(txt || `Streaming stage request failed (HTTP ${res.status}).`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const flushLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let ev: StageStreamEvent | null = null;
    try {
      ev = JSON.parse(trimmed) as StageStreamEvent;
    } catch {
      return;
    }
    if (ev) onEvent(ev);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      flushLine(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf('\n');
    }
  }
  if (buffer.trim()) flushLine(buffer);
}

/**
 * Creates or hot-swaps a progressive Free-Sculta booth ItemNode directly inside
 * the active Pascal 3D scene so each completed stage materializes live on canvas.
 */
function upsertProgressiveScultaBoothNode(opts: {
  existingNodeId: string | null;
  boothGroupId: string;
  title: string;
  compiled: ScultaCompiledAssemblyResult;
  modelUsed: string | null;
  anchor: SceneAnchorContext;
  referenceImageDataUrl?: string;
  referenceImageTitle?: string;
  boothProcess?: PersistedBoothProcess;
  onInvalidate?: () => void;
}): string {
  const store = getSceneStore() as SceneStoreLike & { markDirty?: (id: string) => void };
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

  const scultaMeta: ScultaAssemblyMetadata = JSON.parse(
    JSON.stringify({
      engineVersion: 'sculta-0.4.6',
      sourceScript: compiled.script,
      params: compiled.params,
      paramSchema: compiled.paramSchema,
      manifest: {
        ...compiled.manifest,
        projectedViews: compiled.projectedViews ?? compiled.manifest.projectedViews,
      },
      ...(compiled.previewPngBase64
        ? { previewPngDataUrl: `data:image/png;base64,${compiled.previewPngBase64}` }
        : {}),
      ...(opts.referenceImageDataUrl ? { referenceImageDataUrl: opts.referenceImageDataUrl } : {}),
      ...(opts.referenceImageTitle ? { referenceImageTitle: opts.referenceImageTitle } : {}),
      aiSynthesized: true,
      aiNote: `Progressive Free Sculta CAD by ${opts.modelUsed ?? 'AI'}`,
      ...(compiled.stepBase64 ? { stepBase64: compiled.stepBase64 } : {}),
      ...(compiled.svg ? { blueprintSvg: compiled.svg } : {}),
      ...(typeof compiled.lintClean === 'boolean' ? { lintClean: compiled.lintClean } : {}),
      ...(compiled.lintFindings?.length ? { lintFindings: compiled.lintFindings } : {}),
      ...(compiled.booleanApproximate ? { booleanApproximate: true } : {}),
    }),
  ) as ScultaAssemblyMetadata;

  if (opts.existingNodeId && store.nodes[opts.existingNodeId]) {
    const existing = store.nodes[opts.existingNodeId]!;
    const prevAsset = (existing.asset ?? {}) as Record<string, unknown>;
    const prevMeta = (existing.metadata ?? {}) as Record<string, unknown>;
    store.updateNode(opts.existingNodeId, {
      name: opts.title,
      position,
      rotation,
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
        ...(opts.boothProcess
          ? { boothProcess: JSON.parse(JSON.stringify(opts.boothProcess)) }
          : {}),
      },
    });
    store.markDirty?.(opts.existingNodeId);
    notifySceneMutated();
    opts.onInvalidate?.();
    return opts.existingNodeId;
  }

  const nodeId = uid('item');
  const parsedNode = ItemNode.parse({
    id: nodeId,
    name: opts.title,
    parentId: levelId,
    position,
    rotation,
    ...(hostWallId ? { wallId: hostWallId } : {}),
    asset: {
      id: `sculta-free-${nodeId}`,
      category: 'furniture',
      name: opts.title,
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
      boothGroupId: opts.boothGroupId,
      boothTitle: opts.title,
      scultaAssembly: scultaMeta,
      ...(opts.boothProcess
        ? { boothProcess: JSON.parse(JSON.stringify(opts.boothProcess)) }
        : {}),
    },
  });

  store.createNodes([{ node: parsedNode as AnyNode, parentId: levelId }]);
  store.markDirty?.(nodeId);
  notifySceneMutated();
  opts.onInvalidate?.();
  return nodeId;
}

/**
 * Persists an updated `PersistedBoothProcess` snapshot onto an existing Pascal
 * booth node (without replacing its 3D mesh) so mid-flight pauses, stage updates,
 * and manual geometry edits always stay attached to THAT specific booth.
 */
function writeBoothProcessToNode(nodeId: string | null, process: PersistedBoothProcess): void {
  if (!nodeId) return;
  const store = getSceneStore();
  const nd = store.nodes[nodeId];
  if (!nd) return;
  const prevMeta = (nd.metadata ?? {}) as Record<string, unknown>;
  store.updateNode(nodeId, {
    metadata: {
      ...prevMeta,
      boothProcess: JSON.parse(JSON.stringify(process)),
    },
  });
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
  const previewPngBase64 =
    sculta?.previewPngDataUrl?.replace(/^data:image\/[^;]+;base64,/, '') ??
    proc.previewPngDataUrl?.replace(/^data:image\/[^;]+;base64,/, '');

  const latestCompiled: ScultaCompiledAssemblyResult | null = sculta?.manifest
    ? {
        ok: true,
        engine: 'sculta-worker',
        elapsedMs: 0,
        script: sculta.sourceScript,
        params: sculta.params ?? {},
        paramSchema: sculta.paramSchema ?? [],
        glbBase64: '',
        stepBase64: sculta.stepBase64 ?? null,
        previewPngBase64: previewPngBase64 ?? null,
        ...(sculta.blueprintSvg ? { svg: sculta.blueprintSvg } : {}),
        manifest: sculta.manifest,
        projectedViews: sculta.manifest.projectedViews ?? ({} as ScultaCompiledAssemblyResult['projectedViews']),
        warnings: proc.warnings ?? [],
        ...(typeof sculta.lintClean === 'boolean' ? { lintClean: sculta.lintClean } : {}),
        ...(sculta.lintFindings ? { lintFindings: sculta.lintFindings } : {}),
      }
    : null;

  return {
    plan: rs.plan,
    stages: rs.stages,
    progress: proc.stages.map((s) => ({ ...s })),
    boothGroupId: proc.boothGroupId,
    liveNodeId: nodeId,
    currentScript: sculta?.sourceScript ?? '',
    latestCompiled,
    hasFinalStepSvg: rs.hasFinalStepSvg,
    stagesCompleted: proc.stagesCompleted,
    nextStageIndex: rs.nextStageIndex,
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

  const resume = opts.resumeFrom ?? null;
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
  let planError: string | null = null;

  if (!resume) {
    await callBoothStageStream(
      {
        stageKind: 'plan',
        prompt: activePrompt,
        referenceImageDataUrl: activeRefUrl,
        sceneAnchor: sceneAnchorPayload,
      },
      (ev) => {
        if (ev.type === 'status') opts.onStatus?.(ev.message);
        else if (ev.type === 'plan') {
          plan = ev.plan;
          stages = ev.stages;
          if (ev.modelUsed) usedModels.add(ev.modelUsed);
        } else if (ev.type === 'error') {
          planError = ev.message;
        }
      },
      opts.signal,
    );

    if (planError || !plan) {
      throw new Error(planError || 'Could not create progressive build plan.');
    }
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
  if (buildableIndices.length === 0) {
    throw new Error('Build plan contained no buildable architectural stages.');
  }
  const lastBuildableIdx = buildableIndices[buildableIndices.length - 1]!;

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
        hasFinalStepSvg: resume.hasFinalStepSvg,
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
  const warnings: string[] = [];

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
            nextStageIndex,
            failedStagesSummary: [...failedStagesSummary],
            usedModels: Array.from(usedModels),
            hasFinalStepSvg: buildState.hasFinalStepSvg,
            anchor: activeAnchor,
          };
    const previewB64 = buildState.latestCompiled?.previewPngBase64;
    return {
      version: 1,
      boothGroupId,
      title: resolvedPlan.title,
      status,
      modelUsed: summarizeModels(),
      ...(activePrompt ? { prompt: activePrompt } : {}),
      ...(activeRefUrl ? { referenceImageDataUrl: activeRefUrl } : {}),
      ...(activeRefTitle ? { referenceImageTitle: activeRefTitle } : {}),
      ...(previewB64
        ? { previewPngDataUrl: `data:image/png;base64,${previewB64}` }
        : existingProcessOnNode?.previewPngDataUrl
          ? { previewPngDataUrl: existingProcessOnNode.previewPngDataUrl }
          : {}),
      plan: resolvedPlan,
      stages: progress.map((p) => ({ ...p })),
      stagesCompleted: buildState.stagesCompleted,
      totalStages: buildableIndices.length,
      warnings: [...warnings],
      resumeState,
      designChecks: [...designChecks],
      editHistory: [...editHistory],
      createdAt: processCreatedAt,
      updatedAt: new Date().toISOString(),
    };
  };

  const emitCheckpoint = (
    nextStageIndex: number,
    persistedStatus: PersistedBoothProcess['status'] = 'building',
  ) => {
    const cp: ProgressiveResumeCheckpoint = {
      plan: resolvedPlan,
      stages,
      progress: progress.map((p) => ({ ...p })),
      boothGroupId,
      liveNodeId: buildState.liveNodeId,
      currentScript: buildState.currentScript,
      latestCompiled: buildState.latestCompiled,
      hasFinalStepSvg: buildState.hasFinalStepSvg,
      stagesCompleted: buildState.stagesCompleted,
      nextStageIndex,
      failedStagesSummary: [...failedStagesSummary],
      usedModels: Array.from(usedModels),
      anchor: activeAnchor,
      referenceImageDataUrl: activeRefUrl,
      referenceImageTitle: activeRefTitle,
      prompt: activePrompt,
    };
    opts.onCheckpoint?.(cp);
    if (buildState.liveNodeId) {
      writeBoothProcessToNode(buildState.liveNodeId, buildPersistedProcess(persistedStatus, nextStageIndex));
    }
  };

  if (resume && buildState.latestCompiled?.previewPngBase64) {
    opts.onStagesUpdate?.([...progress], buildState.latestCompiled.previewPngBase64);
  }

  const startStageIndex = resume ? Math.max(0, Math.min(stages.length, resume.nextStageIndex)) : 0;

  for (let i = startStageIndex; i < stages.length; i++) {
    if (opts.signal?.aborted) {
      emitCheckpoint(i, 'paused');
      opts.signal.throwIfAborted();
    }
    const st = stages[i]!;
    if (st.skipBuild) continue;

    progress[i] = { ...progress[i]!, status: 'running', detail: 'Starting…' };
    opts.onStagesUpdate?.([...progress], buildState.latestCompiled?.previewPngBase64 ?? undefined);
    emitCheckpoint(i);

    const isFirstBuildStage = !buildState.currentScript.trim();
    const isFinalStage = i === lastBuildableIdx;
    const existingParts = (buildState.latestCompiled?.manifest.parts ?? []).map((p) => ({
      name: p.name,
      bboxMinMm: p.bboxMinMm,
      bboxMaxMm: p.bboxMaxMm,
    }));

    const stageRes: {
      compiled: ScultaCompiledAssemblyResult | null;
      script: string;
      err: string | null;
      warnings: string[];
    } = {
      compiled: null,
      script: '',
      err: null,
      warnings: [],
    };

    try {
      await callBoothStageStream(
        {
          stageKind: 'build-stage',
          stageId: st.id,
          stageShortLabel: st.shortLabel,
          stageTitle: st.title,
          stageInstruction: st.instruction,
          plan: resolvedPlan,
          currentScript: buildState.currentScript || undefined,
          currentPreviewPngBase64: buildState.latestCompiled?.previewPngBase64 ?? undefined,
          existingParts,
          prevClashCount: buildState.latestCompiled?.manifest.clashCount ?? 0,
          referenceImageDataUrl: activeRefUrl,
          prompt: activePrompt,
          sceneAnchor: sceneAnchorPayload,
          isFirstBuildStage,
          isFinalStage,
          // NEVER lock subsequent stages to a fallback model from Stage 0 — let EVERY stage try user's primary model first!
        },
        (ev) => {
          if (ev.type === 'status') {
            progress[i] = { ...progress[i]!, status: 'running', detail: ev.message };
            opts.onStatus?.(ev.message);
            opts.onStagesUpdate?.([...progress], buildState.latestCompiled?.previewPngBase64 ?? undefined);
          } else if (ev.type === 'compiled') {
            stageRes.compiled = ev.compiled;
            stageRes.script = ev.script;
            stageRes.warnings = ev.warnings ?? [];
            if (ev.modelUsed) usedModels.add(ev.modelUsed);
          } else if (ev.type === 'error') {
            stageRes.err = ev.message;
          }
        },
        opts.signal,
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        progress[i] = { ...progress[i]!, status: 'pending', detail: 'Paused — click Resume' };
        editHistory.push({
          id: makeBoothEditId('build'),
          at: new Date().toISOString(),
          kind: resume ? 'resume' : 'build',
          summary: `Paused mid-flight before ${st.shortLabel} (${buildState.stagesCompleted}/${buildableIndices.length} stages saved)`,
          partCount: buildState.latestCompiled?.manifest.parts.length,
          clashCount: buildState.latestCompiled?.manifest.clashCount,
          modelUsed: summarizeModels(),
        });
        opts.onStagesUpdate?.([...progress], buildState.latestCompiled?.previewPngBase64 ?? undefined);
        emitCheckpoint(i, 'paused');
        throw err;
      }
      stageRes.err = err instanceof Error ? err.message : 'Stage request failed.';
    }

    if (stageRes.compiled && stageRes.script) {
      const sc = stageRes.compiled;
      buildState.currentScript = stageRes.script;
      buildState.latestCompiled = sc;
      if (isFinalStage && sc.stepBase64) {
        buildState.hasFinalStepSvg = true;
      }
      buildState.stagesCompleted++;
      warnings.push(...stageRes.warnings);

      progress[i] = {
        ...progress[i]!,
        status: 'done',
        partCount: sc.manifest.parts.length,
        clashCount: sc.manifest.clashCount,
        detail: `${sc.manifest.parts.length} parts · ${sc.manifest.clashCount === 0 ? '0 clash' : `${sc.manifest.clashCount} overlap`}`,
      };

      // Update live 3D Pascal viewport immediately after THIS stage compiles!
      buildState.liveNodeId = upsertProgressiveScultaBoothNode({
        existingNodeId: buildState.liveNodeId,
        boothGroupId,
        title: resolvedPlan.title,
        compiled: sc,
        modelUsed: summarizeModels(),
        anchor: activeAnchor,
        referenceImageDataUrl: activeRefUrl,
        referenceImageTitle: activeRefTitle,
        boothProcess: buildPersistedProcess('building', i + 1),
        onInvalidate: opts.onInvalidate,
      });
      opts.onStageNodeReady?.({
        nodeId: buildState.liveNodeId,
        boothGroupId,
        title: resolvedPlan.title,
        modelUsed: summarizeModels(),
        overallMm: sc.manifest.overallMm,
        partCount: sc.manifest.parts.length,
        clashCount: sc.manifest.clashCount,
        sourceScript: buildState.currentScript,
        previewPngBase64: sc.previewPngBase64 ?? undefined,
        stagesCompleted: buildState.stagesCompleted,
        totalStages: buildableIndices.length,
      });
      opts.onStagesUpdate?.([...progress], sc.previewPngBase64 ?? undefined);
      emitCheckpoint(i + 1, 'building');
    } else {
      const msg = stageRes.err || `Skipped ${st.shortLabel}`;
      if (isQuotaOrBillingStop(msg)) {
        progress[i] = { ...progress[i]!, status: 'failed', detail: 'Paused (API limit / cap)' };
        editHistory.push({
          id: makeBoothEditId('build'),
          at: new Date().toISOString(),
          kind: resume ? 'resume' : 'build',
          summary: `Paused at ${st.shortLabel} due to API spending cap / quota (${buildState.stagesCompleted}/${buildableIndices.length} stages built)`,
          partCount: buildState.latestCompiled?.manifest.parts.length,
          clashCount: buildState.latestCompiled?.manifest.clashCount,
          modelUsed: summarizeModels(),
        });
        opts.onStagesUpdate?.([...progress], buildState.latestCompiled?.previewPngBase64 ?? undefined);
        emitCheckpoint(i, 'paused');
        const remainingCount = stages.slice(i).filter((s) => !s.skipBuild).length;
        throw new Error(
          `Build paused at "${st.shortLabel}" (${remainingCount} stage${remainingCount === 1 ? '' : 's'} left): ${msg}. Your completed 3D parts are saved — update your API key/limit in AI Studio and click Resume.`,
        );
      }
      progress[i] = { ...progress[i]!, status: 'failed', detail: msg.slice(0, 90) };
      warnings.push(`${st.shortLabel}: ${msg}`);
      failedStagesSummary.push(`${st.title}: ${st.instruction.slice(0, 140)}`);
      opts.onStagesUpdate?.([...progress], buildState.latestCompiled?.previewPngBase64 ?? undefined);
      emitCheckpoint(i + 1, 'building');
    }
  }

  if (!buildState.latestCompiled || !buildState.liveNodeId || !buildState.currentScript) {
    throw new Error(warnings[0] || 'Progressive build could not compile any stage in Sculta.');
  }

  // ---- Automatic Design Check & Developing Loop (up to 2 bounded iterations) ----
  // Evaluates the built 4-view CAD render against the reference photo + clash/grounding invariants.
  // If score < 84, major features are missing, or floating/clash issues remain, runs a targeted
  // Developing Loop pass and re-checks until passed or max rounds reached.
  const preCheckFloating = detectFloatingParts(
    buildState.latestCompiled.manifest.parts,
    buildState.latestCompiled.manifest.contacts ?? [],
    resolvedPlan.floor.heightMm,
    resolvedPlan.overhead.mode === 'hanging-rings',
  );
  if (
    activeRefUrl ||
    failedStagesSummary.length > 0 ||
    preCheckFloating.length > 0 ||
    buildState.latestCompiled.manifest.clashCount > 0
  ) {
    const MAX_DEV_ROUNDS = 2;
    const upsertProgressRow = (row: ProgressiveStageProgress): number => {
      const idx = progress.findIndex((p) => p.id === row.id);
      if (idx >= 0) {
        progress[idx] = row;
        return idx;
      }
      progress.push(row);
      return progress.length - 1;
    };

    for (let round = 1; round <= MAX_DEV_ROUNDS + 1; round++) {
      const checkRowIdx = upsertProgressRow({
        id: `design_check_${round}`,
        shortLabel: `Design Check #${round}`,
        title: `Visual & Structural Design Check #${round}`,
        status: 'running',
        detail: 'Inspecting 4-view CAD vs reference photo…',
      });
      opts.onStagesUpdate?.([...progress], buildState.latestCompiled.previewPngBase64 ?? undefined);
      emitCheckpoint(stages.length, 'building');

      const checkRes: { check: BoothDesignCheckResult | null; err: string | null } = {
        check: null,
        err: null,
      };
      try {
        await callBoothStageStream(
          {
            stageKind: 'design-check',
            round,
            plan: resolvedPlan,
            currentPreviewPngBase64: buildState.latestCompiled.previewPngBase64 ?? undefined,
            existingParts: buildState.latestCompiled.manifest.parts.map((p) => ({
              name: p.name,
              bboxMinMm: p.bboxMinMm,
              bboxMaxMm: p.bboxMaxMm,
            })),
            existingLintFindings: (buildState.latestCompiled.lintFindings ?? []).slice(0, 40),
            existingContacts: (buildState.latestCompiled.manifest.contacts ?? []).slice(0, 120),
            prevClashCount: buildState.latestCompiled.manifest.clashCount,
            failedStagesSummary: round === 1 ? failedStagesSummary : [],
            referenceImageDataUrl: activeRefUrl,
            prompt: activePrompt,
          },
          (ev) => {
            if (ev.type === 'status') {
              progress[checkRowIdx] = { ...progress[checkRowIdx]!, status: 'running', detail: ev.message };
              opts.onStatus?.(ev.message);
              opts.onStagesUpdate?.([...progress], buildState.latestCompiled?.previewPngBase64 ?? undefined);
            } else if (ev.type === 'design-check') {
              checkRes.check = ev.check;
              if (ev.check.modelUsed) usedModels.add(ev.check.modelUsed);
            } else if (ev.type === 'error') {
              checkRes.err = ev.message;
            }
          },
          opts.signal,
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          progress[checkRowIdx] = { ...progress[checkRowIdx]!, status: 'pending', detail: 'Paused — click Resume' };
          opts.onStagesUpdate?.([...progress], buildState.latestCompiled?.previewPngBase64 ?? undefined);
          emitCheckpoint(stages.length, 'paused');
          throw err;
        }
        checkRes.err = err instanceof Error ? err.message : 'Design check skipped.';
      }

      if (isQuotaOrBillingStop(checkRes.err)) {
        progress[checkRowIdx] = { ...progress[checkRowIdx]!, status: 'failed', detail: 'Paused (API limit / cap)' };
        opts.onStagesUpdate?.([...progress], buildState.latestCompiled.previewPngBase64 ?? undefined);
        emitCheckpoint(stages.length, 'paused');
        throw new Error(
          `Design Check #${round} paused due to API limit: ${checkRes.err}. Your built booth is saved — update your key/limit in AI Studio and click Resume.`,
        );
      }

      const check = checkRes.check;
      if (!check) {
        progress[checkRowIdx] = { ...progress[checkRowIdx]!, status: 'skipped', detail: 'Check skipped' };
        opts.onStagesUpdate?.([...progress], buildState.latestCompiled.previewPngBase64 ?? undefined);
        break;
      }

      const checkRec: BoothDesignCheckRecord = {
        round,
        at: new Date().toISOString(),
        score: check.score,
        passed: check.passed,
        verdict: check.verdict,
        matchedFeatures: check.matchedFeatures,
        missingFeatures: check.missingFeatures,
        geometryFixes: check.geometryFixes,
        nextDevelopmentBrief: check.nextDevelopmentBrief,
        partCount: check.partCount,
        clashCount: check.clashCount,
        floatingCount: check.floatingCount,
        modelUsed: check.modelUsed,
      };
      designChecks.push(checkRec);
      editHistory.push({
        id: makeBoothEditId('design-check'),
        at: checkRec.at,
        kind: 'design-check',
        summary: `Design Check #${round}: ${check.score}/100 ${check.passed ? '(Passed)' : '(Needs Development)'} — ${check.verdict}`,
        details: [
          ...(check.missingFeatures.length ? [`Missing: ${check.missingFeatures.slice(0, 3).join('; ')}`] : []),
          ...(check.geometryFixes.length ? [`Fixes: ${check.geometryFixes.slice(0, 3).join('; ')}`] : []),
        ],
        partCount: check.partCount,
        clashCount: check.clashCount,
        modelUsed: check.modelUsed,
      });

      progress[checkRowIdx] = {
        ...progress[checkRowIdx]!,
        status: 'done',
        partCount: check.partCount,
        clashCount: check.clashCount,
        detail: `${check.score}/100 · ${check.passed ? 'Passed ✓' : `${check.missingFeatures.length} missing · ${check.geometryFixes.length} fixes`}`,
      };
      writeBoothProcessToNode(buildState.liveNodeId, buildPersistedProcess('building', stages.length));
      opts.onStagesUpdate?.([...progress], buildState.latestCompiled.previewPngBase64 ?? undefined);

      // Exit loop cleanly when Design Check passes OR we completed our final post-dev verification
      if (check.passed || round > MAX_DEV_ROUNDS) {
        break;
      }

      // ---- Run Developing Loop #round driven by Design Check #round findings ----
      const devRowIdx = upsertProgressRow({
        id: `develop_${round}`,
        shortLabel: `Develop Loop #${round}`,
        title: `Developing Loop #${round} (Closing Design Check gaps)`,
        status: 'running',
        detail: check.missingFeatures[0]
          ? `Building: ${check.missingFeatures[0].slice(0, 60)}…`
          : 'Refining proportions & separating overlaps…',
      });
      opts.onStagesUpdate?.([...progress], buildState.latestCompiled.previewPngBase64 ?? undefined);

      const devRes: { compiled: ScultaCompiledAssemblyResult | null; script: string; err: string | null } = {
        compiled: null,
        script: '',
        err: null,
      };
      try {
        await callBoothStageStream(
          {
            stageKind: 'develop',
            round,
            plan: resolvedPlan,
            designCheck: {
              score: check.score,
              passed: check.passed,
              verdict: check.verdict,
              matchedFeatures: check.matchedFeatures,
              missingFeatures: check.missingFeatures,
              geometryFixes: check.geometryFixes,
              nextDevelopmentBrief: check.nextDevelopmentBrief,
            },
            currentScript: buildState.currentScript,
            currentPreviewPngBase64: buildState.latestCompiled.previewPngBase64 ?? undefined,
            existingParts: buildState.latestCompiled.manifest.parts.map((p) => ({
              name: p.name,
              bboxMinMm: p.bboxMinMm,
              bboxMaxMm: p.bboxMaxMm,
            })),
            existingLintFindings: (buildState.latestCompiled.lintFindings ?? []).slice(0, 40),
            existingContacts: (buildState.latestCompiled.manifest.contacts ?? []).slice(0, 120),
            prevClashCount: buildState.latestCompiled.manifest.clashCount,
            referenceImageDataUrl: activeRefUrl,
            prompt: activePrompt,
          },
          (ev) => {
            if (ev.type === 'status') {
              progress[devRowIdx] = { ...progress[devRowIdx]!, status: 'running', detail: ev.message };
              opts.onStatus?.(ev.message);
              opts.onStagesUpdate?.([...progress], buildState.latestCompiled?.previewPngBase64 ?? undefined);
            } else if (ev.type === 'compiled') {
              devRes.compiled = ev.compiled;
              devRes.script = ev.script;
              if (ev.modelUsed) usedModels.add(ev.modelUsed);
            } else if (ev.type === 'error') {
              devRes.err = ev.message;
            }
          },
          opts.signal,
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          progress[devRowIdx] = { ...progress[devRowIdx]!, status: 'pending', detail: 'Paused — click Resume' };
          opts.onStagesUpdate?.([...progress], buildState.latestCompiled?.previewPngBase64 ?? undefined);
          emitCheckpoint(stages.length, 'paused');
          throw err;
        }
        devRes.err = err instanceof Error ? err.message : 'Developing pass skipped.';
      }

      if (devRes.compiled && devRes.script) {
        const sc = devRes.compiled;
        buildState.currentScript = devRes.script;
        buildState.latestCompiled = sc;
        if (sc.stepBase64) buildState.hasFinalStepSvg = true;
        progress[devRowIdx] = {
          ...progress[devRowIdx]!,
          status: 'done',
          partCount: sc.manifest.parts.length,
          clashCount: sc.manifest.clashCount,
          detail: `${sc.manifest.parts.length} parts · ${sc.manifest.clashCount === 0 ? '0 clash' : `${sc.manifest.clashCount} overlap`}`,
        };
        editHistory.push({
          id: makeBoothEditId('develop'),
          at: new Date().toISOString(),
          kind: 'develop',
          summary: `Developing Loop #${round} applied (${sc.manifest.parts.length} parts · ${sc.manifest.clashCount === 0 ? '0 clash' : `${sc.manifest.clashCount} overlap`})`,
          details: [...check.missingFeatures.slice(0, 3), ...check.geometryFixes.slice(0, 3)],
          partCount: sc.manifest.parts.length,
          clashCount: sc.manifest.clashCount,
          modelUsed: summarizeModels(),
        });
        buildState.liveNodeId = upsertProgressiveScultaBoothNode({
          existingNodeId: buildState.liveNodeId,
          boothGroupId,
          title: resolvedPlan.title,
          compiled: sc,
          modelUsed: summarizeModels(),
          anchor: activeAnchor,
          referenceImageDataUrl: activeRefUrl,
          referenceImageTitle: activeRefTitle,
          boothProcess: buildPersistedProcess('building', stages.length),
          onInvalidate: opts.onInvalidate,
        });
        opts.onStageNodeReady?.({
          nodeId: buildState.liveNodeId,
          boothGroupId,
          title: resolvedPlan.title,
          modelUsed: summarizeModels(),
          overallMm: sc.manifest.overallMm,
          partCount: sc.manifest.parts.length,
          clashCount: sc.manifest.clashCount,
          sourceScript: buildState.currentScript,
          previewPngBase64: sc.previewPngBase64 ?? undefined,
          stagesCompleted: buildState.stagesCompleted,
          totalStages: buildableIndices.length,
        });
        opts.onStagesUpdate?.([...progress], sc.previewPngBase64 ?? undefined);
      } else if (isQuotaOrBillingStop(devRes.err)) {
        progress[devRowIdx] = { ...progress[devRowIdx]!, status: 'failed', detail: 'Paused (API limit / cap)' };
        opts.onStagesUpdate?.([...progress], buildState.latestCompiled.previewPngBase64 ?? undefined);
        emitCheckpoint(stages.length, 'paused');
        throw new Error(
          `Developing Loop #${round} paused due to API limit: ${devRes.err}. Your built booth is saved — update your API key/limit in AI Studio and click Resume.`,
        );
      } else {
        progress[devRowIdx] = {
          ...progress[devRowIdx]!,
          status: 'skipped',
          detail: 'Kept current best build',
        };
        opts.onStagesUpdate?.([...progress], buildState.latestCompiled.previewPngBase64 ?? undefined);
        break;
      }
    }
  }

  // Record final build / resume completion summary & persist clean completed boothProcess on the node
  editHistory.push({
    id: makeBoothEditId(resume ? 'resume' : 'build'),
    at: new Date().toISOString(),
    kind: resume ? 'resume' : 'build',
    summary: resume
      ? `Resumed & completed ${buildState.stagesCompleted}/${buildableIndices.length} stages (${buildState.latestCompiled.manifest.parts.length} parts)`
      : `Progressive AI build completed (${buildState.stagesCompleted}/${buildableIndices.length} stages · ${buildState.latestCompiled.manifest.parts.length} parts)`,
    partCount: buildState.latestCompiled.manifest.parts.length,
    clashCount: buildState.latestCompiled.manifest.clashCount,
    modelUsed: summarizeModels(),
  });

  // Ensure final STEP AP214 & 3-view SVG blueprint exist if last buildable stage failed
  if (!buildState.hasFinalStepSvg) {
    try {
      opts.onStatus?.('Generating final STEP & 3-view SVG blueprint…');
      await callBoothStageStream(
        {
          stageKind: 'finalize',
          plan: resolvedPlan,
          currentScript: buildState.currentScript,
        },
        (ev) => {
          if (ev.type === 'status') opts.onStatus?.(ev.message);
          else if (ev.type === 'compiled') {
            buildState.latestCompiled = ev.compiled;
            buildState.liveNodeId = upsertProgressiveScultaBoothNode({
              existingNodeId: buildState.liveNodeId,
              boothGroupId,
              title: resolvedPlan.title,
              compiled: ev.compiled,
              modelUsed: summarizeModels(),
              anchor: activeAnchor,
              referenceImageDataUrl: activeRefUrl,
              referenceImageTitle: activeRefTitle,
              boothProcess: buildPersistedProcess('completed', stages.length),
              onInvalidate: opts.onInvalidate,
            });
          }
        },
        opts.signal,
      );
    } catch {
      // Non-fatal: keep live GLB model already installed
    }
  }

  // Persist completed booth process cleanly on the node & clear resume checkpoint
  writeBoothProcessToNode(buildState.liveNodeId, buildPersistedProcess('completed', stages.length));
  opts.onCheckpoint?.(null);

  const finalCompiled = buildState.latestCompiled;
  return {
    boothGroupId,
    nodeId: buildState.liveNodeId,
    title: resolvedPlan.title,
    modelUsed: summarizeModels(),
    overallMm: finalCompiled.manifest.overallMm,
    partCount: finalCompiled.manifest.parts.length,
    clashCount: finalCompiled.manifest.clashCount,
    sourceScript: buildState.currentScript,
    previewPngBase64: finalCompiled.previewPngBase64 ?? undefined,
    stagesCompleted: buildState.stagesCompleted,
    totalStages: buildableIndices.length,
    warnings,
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
  const existingParts = (prevMeta?.manifest?.parts ?? []).map((p) => ({
    name: p.name,
    bboxMinMm: p.bboxMinMm,
    bboxMaxMm: p.bboxMaxMm,
  }));
  const existingLintFindings = (prevMeta?.lintFindings ?? []).slice(0, 40);
  const existingContacts = (prevMeta?.manifest?.contacts ?? []).slice(0, 120);
  const prevClashCount = prevMeta?.manifest?.clashCount ?? 0;

  const res: {
    compiled: ScultaCompiledAssemblyResult | null;
    script: string;
    modelUsed: string | null;
    err: string | null;
  } = {
    compiled: null,
    script: '',
    modelUsed: null,
    err: null,
  };

  await callBoothStageStream(
    {
      stageKind: 'polish',
      plan: {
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
      currentScript: opts.currentScript,
      currentPreviewPngBase64: opts.currentPreviewPngBase64 ?? undefined,
      existingParts,
      existingLintFindings,
      existingContacts,
      prevClashCount,
      referenceImageDataUrl: opts.referenceImageDataUrl,
      prompt: opts.prompt,
      // Do NOT pass preferredModel from an earlier fallback — always try user's currently configured AI Studio model first!
    },
    (ev) => {
      if (ev.type === 'status') opts.onStatus?.(ev.message);
      else if (ev.type === 'compiled') {
        res.compiled = ev.compiled;
        res.script = ev.script;
        if (ev.modelUsed) res.modelUsed = ev.modelUsed;
      } else if (ev.type === 'error') {
        res.err = ev.message;
      }
    },
    opts.signal,
  );

  if (!res.compiled || !res.script) {
    throw new Error(res.err || '1:1 visual replica refinement failed.');
  }

  const prevProcess = readBoothProcessFromNode(existingNode);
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

  const nodeId = upsertProgressiveScultaBoothNode({
    existingNodeId: existingNode ? opts.existingNodeId : null,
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

  return {
    boothGroupId: opts.boothGroupId,
    nodeId,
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
  latestScore: number;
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

  let proc = readBoothProcessFromNode(node);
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

  let curScript = sculta.sourceScript;
  let curPreviewB64 =
    sculta.previewPngDataUrl?.replace(/^data:image\/[^;]+;base64,/, '') ??
    proc.previewPngDataUrl?.replace(/^data:image\/[^;]+;base64,/, '') ??
    undefined;
  let curParts = sculta.manifest.parts;
  let curLint = sculta.lintFindings ?? [];
  let curContacts = sculta.manifest.contacts ?? [];
  let curClashCount = sculta.manifest.clashCount;

  const startRound = (proc.designChecks?.length ?? 0) + 1;
  const maxDevRounds = Math.max(1, Math.min(2, opts.maxRounds ?? 1));
  const newChecks: BoothDesignCheckRecord[] = [];
  let developed = false;

  for (let iter = 0; iter <= maxDevRounds; iter++) {
    opts.signal?.throwIfAborted();
    const roundNum = startRound + iter;
    opts.onStatus?.(`Running Design Check #${roundNum}…`);

    let checkResult: BoothDesignCheckResult | null = null;
    let checkErr: string | null = null;
    await callBoothStageStream(
      {
        stageKind: 'design-check',
        round: roundNum,
        plan,
        currentPreviewPngBase64: curPreviewB64,
        existingParts: curParts.map((p) => ({
          name: p.name,
          bboxMinMm: p.bboxMinMm,
          bboxMaxMm: p.bboxMaxMm,
        })),
        existingLintFindings: curLint.slice(0, 40),
        existingContacts: curContacts.slice(0, 120),
        prevClashCount: curClashCount,
        referenceImageDataUrl: proc.referenceImageDataUrl,
        prompt: opts.prompt?.trim() || proc.prompt,
      },
      (ev) => {
        if (ev.type === 'status') opts.onStatus?.(ev.message);
        else if (ev.type === 'design-check') checkResult = ev.check;
        else if (ev.type === 'error') checkErr = ev.message;
      },
      opts.signal,
    );

    if (!checkResult) {
      throw new Error(checkErr || `Design Check #${roundNum} failed.`);
    }
    const c = checkResult as BoothDesignCheckResult;
    const rec: BoothDesignCheckRecord = {
      round: roundNum,
      at: new Date().toISOString(),
      score: c.score,
      passed: c.passed,
      verdict: c.verdict,
      matchedFeatures: c.matchedFeatures,
      missingFeatures: c.missingFeatures,
      geometryFixes: c.geometryFixes,
      nextDevelopmentBrief: c.nextDevelopmentBrief,
      partCount: c.partCount,
      clashCount: c.clashCount,
      floatingCount: c.floatingCount,
      modelUsed: c.modelUsed,
    };
    newChecks.push(rec);
    opts.onCheckComplete?.(rec);

    const nextChecks = [...(proc.designChecks ?? []), rec];
    proc = appendBoothEditEntry(
      proc,
      {
        kind: 'design-check',
        summary: `Design Check #${roundNum}: ${c.score}/100 ${c.passed ? '(Passed)' : '(Needs Development)'} — ${c.verdict}`,
        details: [
          ...(c.missingFeatures.length ? [`Missing: ${c.missingFeatures.slice(0, 3).join('; ')}`] : []),
          ...(c.geometryFixes.length ? [`Fixes: ${c.geometryFixes.slice(0, 3).join('; ')}`] : []),
        ],
        partCount: c.partCount,
        clashCount: c.clashCount,
        modelUsed: c.modelUsed,
      },
      { designChecks: nextChecks },
    );
    writeBoothProcessToNode(opts.existingNodeId, proc);

    if (c.passed || iter >= maxDevRounds) {
      break;
    }

    opts.onStatus?.(`Developing Loop #${roundNum}: fixing gaps from Design Check (${c.score}/100)…`);
    const devRes: { compiled: ScultaCompiledAssemblyResult | null; script: string; modelUsed: string | null; err: string | null } = {
      compiled: null,
      script: '',
      modelUsed: null,
      err: null,
    };
    await callBoothStageStream(
      {
        stageKind: 'develop',
        round: roundNum,
        plan,
        designCheck: {
          score: c.score,
          passed: c.passed,
          verdict: c.verdict,
          matchedFeatures: c.matchedFeatures,
          missingFeatures: c.missingFeatures,
          geometryFixes: c.geometryFixes,
          nextDevelopmentBrief: c.nextDevelopmentBrief,
        },
        currentScript: curScript,
        currentPreviewPngBase64: curPreviewB64,
        existingParts: curParts.map((p) => ({
          name: p.name,
          bboxMinMm: p.bboxMinMm,
          bboxMaxMm: p.bboxMaxMm,
        })),
        existingLintFindings: curLint.slice(0, 40),
        existingContacts: curContacts.slice(0, 120),
        prevClashCount: curClashCount,
        referenceImageDataUrl: proc.referenceImageDataUrl,
        prompt: opts.prompt?.trim() || proc.prompt,
      },
      (ev) => {
        if (ev.type === 'status') opts.onStatus?.(ev.message);
        else if (ev.type === 'compiled') {
          devRes.compiled = ev.compiled;
          devRes.script = ev.script;
          if (ev.modelUsed) devRes.modelUsed = ev.modelUsed;
        } else if (ev.type === 'error') {
          devRes.err = ev.message;
        }
      },
      opts.signal,
    );

    if (!devRes.compiled || !devRes.script) {
      throw new Error(devRes.err || `Developing Loop #${roundNum} could not compile.`);
    }

    developed = true;
    curScript = devRes.script;
    curPreviewB64 = devRes.compiled.previewPngBase64 ?? curPreviewB64;
    curParts = devRes.compiled.manifest.parts;
    curLint = devRes.compiled.lintFindings ?? [];
    curContacts = devRes.compiled.manifest.contacts ?? [];
    curClashCount = devRes.compiled.manifest.clashCount;

    proc = appendBoothEditEntry(
      proc,
      {
        kind: 'develop',
        summary: `Developing Loop #${roundNum} applied (${curParts.length} parts · ${curClashCount === 0 ? '0 clash' : `${curClashCount} overlap`})`,
        details: [...c.missingFeatures.slice(0, 3), ...c.geometryFixes.slice(0, 3)],
        partCount: curParts.length,
        clashCount: curClashCount,
        modelUsed: devRes.modelUsed,
      },
      {
        ...(curPreviewB64 ? { previewPngDataUrl: `data:image/png;base64,${curPreviewB64}` } : {}),
        designChecks: proc.designChecks,
      },
    );

    upsertProgressiveScultaBoothNode({
      existingNodeId: opts.existingNodeId,
      boothGroupId: proc.boothGroupId,
      title: proc.title,
      compiled: devRes.compiled,
      modelUsed: devRes.modelUsed ?? proc.modelUsed,
      anchor,
      referenceImageDataUrl: proc.referenceImageDataUrl,
      referenceImageTitle: proc.referenceImageTitle,
      boothProcess: proc,
      onInvalidate: opts.onInvalidate,
    });
  }

  const lastCheck = newChecks[newChecks.length - 1]!;
  return {
    checks: newChecks,
    developed,
    latestScore: lastCheck.score,
    passed: lastCheck.passed,
    partCount: curParts.length,
    clashCount: curClashCount,
    sourceScript: curScript,
    previewPngBase64: curPreviewB64,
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
