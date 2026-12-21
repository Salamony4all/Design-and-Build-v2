// apps/design-build-editor/src/features/sculta/booth-builder-client.ts
// Client orchestrator for the experimental AI Booth Builder (JSON -> Pascal + Sculta).
// Calls `/api/models/booth/generate` for AI/deterministic `BoothSpec` JSON, then
// deterministically builds the Pascal room (slab, walls, storage room, doors, furniture)
// and compiles/mounts every Sculta canopy, shell, counter, and feature wall.

import type { ExtractionResult } from 'design-build-extraction-contracts';
import { getPascalStores } from 'design-build-simplified-viewer-shell';
import { resolveHostWall } from '@/harness/ai-scene-install/helpers';
import { providerRequestHeaders } from '../providers/browser-provider-store';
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

export interface BoothGenerateResponse {
  ok: true;
  engine: 'ai-json' | 'deterministic-brief';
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

export async function generateBoothSpecViaApi(opts: {
  prompt?: string;
  referenceImageDataUrl?: string;
  currentSpec?: BoothSpec | null;
  preferDeterministic?: boolean;
  signal?: AbortSignal;
}): Promise<BoothGenerateResponse> {
  let aiHeaders: Record<string, string> = {};
  try {
    if (!opts.preferDeterministic) aiHeaders = providerRequestHeaders('extraction');
  } catch {
    aiHeaders = {};
  }

  const res = await fetch('/api/models/booth/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...aiHeaders },
    body: JSON.stringify({
      prompt: opts.prompt,
      referenceImageDataUrl: opts.referenceImageDataUrl,
      currentSpec: opts.currentSpec ?? undefined,
      preferDeterministic: opts.preferDeterministic === true,
    }),
    signal: opts.signal,
  });
  const data = (await res.json().catch(() => null)) as
    | (BoothGenerateResponse & { error?: string })
    | { ok: false; error?: string }
    | null;
  if (!res.ok || !data?.ok || !('spec' in data)) {
    throw new Error((data && 'error' in data && data.error) || `Booth JSON generation failed (HTTP ${res.status}).`);
  }
  return {
    ...data,
    spec: parseAndNormalizeBoothSpec(data.spec),
  };
}

export interface BuildBoothResult {
  spec: BoothSpec;
  wallCount: number;
  doorCount: number;
  furnitureCount: number;
  scultaItemIds: string[];
  warnings: string[];
}

async function waitForSceneWalls(expectedMinWalls: number, timeoutMs = 10_000): Promise<Record<string, Record<string, unknown>>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const nodes = (getPascalStores().useScene.getState().nodes ?? {}) as Record<string, Record<string, unknown>>;
    const wallCount = Object.values(nodes).filter((n) => n?.type === 'wall').length;
    if (wallCount >= expectedMinWalls) return nodes;
    await new Promise((r) => setTimeout(r, 120));
  }
  return (getPascalStores().useScene.getState().nodes ?? {}) as Record<string, Record<string, unknown>>;
}

function findLiveWallId(
  nodes: Record<string, Record<string, unknown>>,
  semanticWallId: string | undefined,
): string | null {
  if (semanticWallId) {
    const exact = resolveHostWall(nodes, semanticWallId);
    if (exact) return exact;
  }
  for (const [id, nd] of Object.entries(nodes)) {
    if (nd?.type === 'wall') return id;
  }
  return null;
}

/**
 * Installs a validated `BoothSpec` JSON into the live Pascal 3D scene and
 * compiles/mounts all declared Sculta parametric assemblies.
 */
export async function buildBoothFromSpecInScene(
  rawSpec: BoothSpec,
  opts: {
    installPascalExtraction: (extraction: ExtractionResult, fileName: string) => Promise<void>;
    onProgress?: (msg: string) => void;
    onInvalidate?: () => void;
    signal?: AbortSignal;
  },
): Promise<BuildBoothResult> {
  opts.signal?.throwIfAborted();
  const { spec, extraction, wallRoleToId, furnitureElevationsM, normalizationNotes } =
    compileBoothSpecToPascalExtraction(rawSpec);
  const warnings: string[] = [...normalizationNotes];

  opts.onProgress?.(`Building Pascal booth (${(spec.footprintMm.width / 1000).toFixed(1)}×${(spec.footprintMm.depth / 1000).toFixed(1)} m, ${extraction.walls.length} walls)…`);
  const slug = spec.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'exhibition-booth';
  await opts.installPascalExtraction(extraction, `${slug}.json`);
  opts.signal?.throwIfAborted();

  // Let Pascal commit its WallNodes so Sculta wall anchors resolve exact live IDs
  const liveNodes = await waitForSceneWalls(Math.max(1, extraction.walls.length));

  // Apply Policy (A) deck-aware vertical elevation to Pascal furniture sitting inside a raised Sculta deck
  const sceneStore = getPascalStores().useScene.getState() as unknown as {
    nodes?: Record<string, Record<string, unknown>>;
    updateNode?: (id: string, patch: Record<string, unknown>) => void;
  };
  if (sceneStore.updateNode) {
    for (const [nodeId, nd] of Object.entries(liveNodes)) {
      if (nd?.type !== 'item') continue;
      const meta = (nd.metadata ?? {}) as Record<string, unknown>;
      const srcId = typeof meta.sourceRecordId === 'string' ? meta.sourceRecordId : undefined;
      const elevM = srcId ? furnitureElevationsM[srcId] : undefined;
      if (typeof elevM === 'number' && elevM > 0 && Array.isArray(nd.position) && nd.position.length >= 3) {
        sceneStore.updateNode(nodeId, {
          position: [Number(nd.position[0]) || 0, elevM, Number(nd.position[2]) || 0],
        });
      }
    }
  }

  // Build live hostWall contexts for wall-feature compilation
  const liveWallIdByRole: Partial<Record<BoothWallRole, string>> = {};
  const liveHostCtxByRole: Partial<Record<BoothWallRole, NonNullable<ReturnType<typeof extractHostWallContext>>['context']>> = {};
  for (const [role, semanticId] of Object.entries(wallRoleToId)) {
    const liveId = findLiveWallId(liveNodes, semanticId);
    if (liveId) {
      liveWallIdByRole[role as BoothWallRole] = liveId;
      const geom = extractHostWallContext(liveId, liveNodes, 'front');
      if (geom) liveHostCtxByRole[role as BoothWallRole] = geom.context;
    }
  }

  const scultaTasks = compileBoothScultaPlan(spec, liveHostCtxByRole);
  const scultaItemIds: string[] = [];

  for (let i = 0; i < scultaTasks.length; i++) {
    opts.signal?.throwIfAborted();
    const task = scultaTasks[i]!;
    opts.onProgress?.(`Compiling Sculta ${i + 1}/${scultaTasks.length}: ${task.label}…`);

    try {
      if (task.kind === 'structure-addon') {
        const hostWallId = liveWallIdByRole[task.hostWallRole] ?? findLiveWallId(liveNodes, undefined);
        if (!hostWallId) {
          warnings.push(`Skipped "${task.label}": no host wall available for role "${task.hostWallRole}".`);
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
        scultaItemIds.push(saved.nodeId);
      } else if (task.kind === 'floor-unit') {
        // Preserves deck-aware vertical positionM[1] (toM(platformHeightMm) when on deck, 0 when off deck)
        const res = await installScultaFloorAssembly({
          name: task.label,
          script: task.script,
          position: [task.positionM[0], task.positionM[1], task.positionM[2]],
          rotationY: task.rotationY,
          includeSvg: true,
          onInvalidate: opts.onInvalidate,
        });
        if (res?.nodeId) scultaItemIds.push(res.nodeId);
      } else if (task.kind === 'wall-feature') {
        const hostWallId = liveWallIdByRole[task.hostWallRole] ?? findLiveWallId(liveNodes, undefined);
        if (!hostWallId) {
          warnings.push(`Skipped "${task.label}": no host wall available for role "${task.hostWallRole}".`);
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
        if (res?.nodeId) scultaItemIds.push(res.nodeId);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      warnings.push(`"${task.label}" failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  opts.onInvalidate?.();
  return {
    spec,
    wallCount: extraction.walls.length,
    doorCount: extraction.doors.length,
    furnitureCount: extraction.furniture.length,
    scultaItemIds,
    warnings,
  };
}
