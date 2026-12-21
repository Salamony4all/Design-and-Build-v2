import { clearMeetingChairs } from './meeting-clearance';
import { fitNovaBase } from './desk-kit';
// features/furniture/workspace-library.ts
// Browser runtime installer & Pascal AssetInput resolver for the expanded
// Workspace 3D Models Library (`workspace-library-catalog.ts`).

import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { ItemNode, type AnyNode, type AssetInput } from '@pascal-app/core';
import { getPascalStores } from 'design-build-simplified-viewer-shell';
import { uid } from '@/harness/ai-scene-install/helpers';
import {
  COMMERCIAL_GLB_BY_SLUG,
  resolveCommercialAssetUrl,
} from './commercial-glb-catalog';
import {
  buildCustomFurnitureGroup,
  disposeObject3D,
  recipeSignature,
  type CustomModelRecipe,
} from './custom-model-builder';
import {
  PLAN_FURNITURE_SOURCE,
  registerManagedGlbBlob,
} from './plan-furniture';
import {
  libraryAssetUrl,
  PRELOAD_PRIORITY_GLB_SLUGS,
  WORKSPACE_LIBRARY_BY_ID,
  WORKSPACE_LIBRARY_CATEGORIES,
  WORKSPACE_MODEL_LIBRARY,
  buildWorkspaceLibraryRecipe,
  findMatchingSceneItemIds,
  getWorkspaceLibraryThumbnail,
  type WorkspaceLibraryCategory,
  type WorkspaceLibraryCategoryMeta,
  type WorkspaceLibraryItem,
} from './workspace-library-catalog';

export {
  PRELOAD_PRIORITY_GLB_SLUGS,
  WORKSPACE_LIBRARY_BY_ID,
  WORKSPACE_LIBRARY_CATEGORIES,
  WORKSPACE_MODEL_LIBRARY,
  buildWorkspaceLibraryRecipe,
  findMatchingSceneItemIds,
  getWorkspaceLibraryThumbnail,
  type WorkspaceLibraryCategory,
  type WorkspaceLibraryCategoryMeta,
  type WorkspaceLibraryItem,
};

let preloadedOnce = false;

/**
 * Gently pre-warms the browser HTTP cache with high-frequency commercial PBR GLBs
 * (NARBUTAS workstations & chairs, beddings, lounges, shelving) on idle slices
 * so 1-click model placement is near-instant without impacting main-thread INP.
 */
export function preloadImportantCommercialGlbs(): void {
  if (preloadedOnce || typeof window === 'undefined' || typeof fetch !== 'function') return;
  preloadedOnce = true;

  const urls = PRELOAD_PRIORITY_GLB_SLUGS
    .map((slug) => COMMERCIAL_GLB_BY_SLUG.get(slug))
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
    .map((entry) => resolveCommercialAssetUrl(entry.src, entry.cdnSrc));

  const scheduleIdle = (cb: () => void) => {
    const w = window as unknown as { requestIdleCallback?: (fn: () => void, opts?: { timeout: number }) => void };
    if (typeof w.requestIdleCallback === 'function') {
      w.requestIdleCallback(cb, { timeout: 4000 });
    } else {
      window.setTimeout(cb, 650);
    }
  };

  let cursor = 0;
  const nextBatch = () => {
    const batch = urls.slice(cursor, cursor + 3);
    cursor += 3;
    if (batch.length === 0) return;
    Promise.allSettled(
      batch.map((url) => fetch(url, { cache: 'force-cache', credentials: 'same-origin' })),
    ).finally(() => {
      if (cursor < urls.length) scheduleIdle(nextBatch);
    });
  };
  scheduleIdle(nextBatch);
}

const proceduralExporter = new GLTFExporter();
const proceduralBlobCache = new Map<string, Promise<string>>();

/**
 * Resolves a workspace library entry into a ready-to-place Pascal `AssetInput`
 * (either a verified commercial GLB URL or a cached procedural GLB `blob:` URL).
 */
export async function resolveWorkspaceLibraryAsset(
  item: WorkspaceLibraryItem,
  originOverride?: string,
): Promise<{ asset: AssetInput; geometrySpec?: CustomModelRecipe; catalogId?: string }> {
  // 1. User-uploaded or Supabase-backed direct GLB URL
  if (item.directGlbUrl) {
    const asset: AssetInput = {
      id: item.id,
      category: 'furniture',
      tags: ['floor', ...item.tags],
      name: item.name,
      src: libraryAssetUrl(item.directGlbUrl, originOverride),
      thumbnail: getWorkspaceLibraryThumbnail(item, originOverride),
      dimensions: [...item.dimensionsM],
      offset: [0, item.offsetY ?? 0, 0],
      rotation: [0, 0, 0],
      scale: item.scaleOverride ? [...item.scaleOverride] : [1, 1, 1],
    };
    // A published set still needs its recipe for the cabinet / flush return switch.
    const code = item.tags.find(t => t.startsWith('code:'))?.slice(5);
    if (code && item.tags.includes('pack:narbutas-v1') && item.tags.includes('role:assembly')) {
      const preset = WORKSPACE_LIBRARY_BY_ID.get(code.replace(/-flush$/, ''));
      const geometrySpec = buildWorkspaceLibraryRecipe(preset ?? {
        ...item, procedural: { shape: item.subtype === 'workstation-l-modern' ? 'l-shape' : 'rect',
          tint: '#c6a478', accentTint: '#363b42', tertiaryTint: '#a69f93' },
      });
      if (geometrySpec.kit && code.endsWith('-flush')) geometrySpec.kit.returnStyle = 'flush';
      return { asset, geometrySpec, catalogId: item.customModelId || item.id };
    }
    return { asset, catalogId: item.customModelId || item.id };
  }

  // 2. Verified commercial PBR GLB from the preloaded commercial catalog
  if (item.commercialSlug) {
    const entry = COMMERCIAL_GLB_BY_SLUG.get(item.commercialSlug);
    if (entry) {
      const [natW, natH, natD] = entry.dimensionsM;
      const [tw, th, td] = item.dimensionsM;
      const sx = item.scaleOverride?.[0] ?? Math.max(0.65, Math.min(1.5, tw / Math.max(0.2, natW)));
      const sy = item.scaleOverride?.[1] ?? Math.max(0.75, Math.min(1.3, th / Math.max(0.2, natH)));
      const sz = item.scaleOverride?.[2] ?? Math.max(0.65, Math.min(1.5, td / Math.max(0.2, natD)));
      const src = resolveCommercialAssetUrl(entry.src, entry.cdnSrc, originOverride);
      const thumbnail = resolveCommercialAssetUrl(entry.thumbnail, entry.cdnThumbnail, originOverride);
      const asset: AssetInput = {
        id: item.id,
        category: 'furniture',
        tags: ['floor', ...item.tags],
        name: item.name,
        src,
        thumbnail,
        dimensions: [
          Math.round(natW * sx * 1000) / 1000,
          Math.round(natH * sy * 1000) / 1000,
          Math.round(natD * sz * 1000) / 1000,
        ],
        offset: [0, item.offsetY ?? 0, 0],
        rotation: [0, 0, 0],
        scale: [
          Math.round(sx * 1000) / 1000,
          Math.round(sy * 1000) / 1000,
          Math.round(sz * 1000) / 1000,
        ],
      };
      return { asset, catalogId: entry.slug };
    }
  }

  const recipe = buildWorkspaceLibraryRecipe(item);
  const sig = recipeSignature(recipe);
  let urlPromise = proceduralBlobCache.get(sig);
  if (!urlPromise) {
    urlPromise = (async () => {
      const group = buildCustomFurnitureGroup(recipe);
      try {
        await fitNovaBase(group, recipe);
        const glb = (await proceduralExporter.parseAsync(group, { binary: true })) as ArrayBuffer;
        return registerManagedGlbBlob(glb);
      } finally {
        disposeObject3D(group);
      }
    })();
    urlPromise.catch(() => proceduralBlobCache.delete(sig));
    proceduralBlobCache.set(sig, urlPromise);
  }
  const src = await urlPromise;
  const asset: AssetInput = {
    id: item.id,
    category: 'furniture',
    tags: ['floor', ...item.tags],
    name: item.name,
    src,
    thumbnail: getWorkspaceLibraryThumbnail(item, originOverride),
    dimensions: [...item.dimensionsM],
    offset: [0, item.offsetY ?? 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
  };
  return { asset, geometrySpec: recipe };
}

function findPlacementPoint(nodes: Record<string, Record<string, unknown>>): { levelId: string; x: number; z: number } | null {
  let levelId: string | null = null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const occupied: Array<[number, number]> = [];

  for (const [id, n] of Object.entries(nodes)) {
    if (!n) continue;
    if (n.type === 'wall' && typeof n.parentId === 'string') {
      if (!levelId) levelId = n.parentId;
      const s = Array.isArray(n.start) ? (n.start as number[]) : null;
      const e = Array.isArray(n.end) ? (n.end as number[]) : null;
      if (s && e && s.length >= 2 && e.length >= 2) {
        minX = Math.min(minX, s[0]!, e[0]!);
        maxX = Math.max(maxX, s[0]!, e[0]!);
        minZ = Math.min(minZ, s[1]!, e[1]!);
        maxZ = Math.max(maxZ, s[1]!, e[1]!);
      }
    } else if (n.type === 'level' && !levelId) {
      levelId = id;
    } else if (n.type === 'item' && Array.isArray(n.position) && n.position.length >= 3) {
      occupied.push([Number(n.position[0]) || 0, Number(n.position[2]) || 0]);
    }
  }
  if (!levelId) return null;
  let cx = Number.isFinite(minX) && Number.isFinite(maxX) ? (minX + maxX) / 2 : 0;
  let cz = Number.isFinite(minZ) && Number.isFinite(maxZ) ? (minZ + maxZ) / 2 : 0;

  // Gently stagger newly placed items in a spiral if another item sits within 0.65m of center
  for (let step = 0; step < 16; step++) {
    const rad = step === 0 ? 0 : 0.9 + Math.floor((step - 1) / 4) * 0.9;
    const ang = ((step - 1) % 4) * (Math.PI / 2) + Math.PI / 4;
    const tx = cx + (step === 0 ? 0 : Math.cos(ang) * rad);
    const tz = cz + (step === 0 ? 0 : Math.sin(ang) * rad);
    if (!occupied.some(([ox, oz]) => Math.hypot(ox - tx, oz - tz) < 0.65)) {
      cx = tx;
      cz = tz;
      break;
    }
  }
  return { levelId, x: Math.round(cx * 1000) / 1000, z: Math.round(cz * 1000) / 1000 };
}

/**
 * Instantly installs a Workspace Library 3D model onto the active floor level as a persisted
 * Pascal ItemNode, ready to drag, rotate, render, and export to BOQ/shop drawings.
 */
export async function installWorkspaceLibraryModel(
  modelIdOrItem: string | WorkspaceLibraryItem,
  positionOverride?: [number, number],
  rotationY = 0,
): Promise<{ nodeId: string; item: WorkspaceLibraryItem } | null> {
  const item =
    typeof modelIdOrItem === 'string'
      ? WORKSPACE_LIBRARY_BY_ID.get(modelIdOrItem)
      : modelIdOrItem;
  if (!item) return null;

  const scene = getPascalStores().useScene.getState() as unknown as {
    nodes: Record<string, Record<string, unknown>>;
    createNodes: (ops: { node: unknown; parentId?: string }[]) => void;
  };
  const spot = findPlacementPoint(scene.nodes ?? {});
  if (!spot) return null;

  const { asset, geometrySpec, catalogId } = await resolveWorkspaceLibraryAsset(item);
  const nodeId = uid('item');
  const px = positionOverride ? positionOverride[0] : spot.x;
  const pz = positionOverride ? positionOverride[1] : spot.z;

  const node = ItemNode.parse({
    id: nodeId,
    name: item.name,
    parentId: spot.levelId,
    position: [px, 0, pz],
    rotation: [0, rotationY, 0],
    asset,
    metadata: {
      source: PLAN_FURNITURE_SOURCE,
      pieceId: `ws_${nodeId}`,
      libraryId: item.id,
      libraryCategory: item.category,
      kind: item.kind,
      subtype: item.subtype,
      room: item.category === 'meeting' ? 'meeting' : 'office',
      shape: item.tags.includes('round') ? 'round' : item.procedural?.shape ?? 'rect',
      sizeM: [item.dimensionsM[0], item.dimensionsM[2]],
      ...(item.seats ? { seats: item.seats } : {}),
      ...(catalogId ? { catalogId } : {}),
      ...(geometrySpec ? { geometrySpec } : {}),
    },
  } as never) as AnyNode;

  scene.createNodes([{ node, parentId: spot.levelId }]);
  clearMeetingChairs(getPascalStores().useScene.getState() as unknown as Parameters<typeof clearMeetingChairs>[0], new Set([nodeId]));
  return { nodeId, item };
}

/** Counts how many items in the current scene share the same furniture group as `nodeId`. */
export function countMatchingSceneItems(nodeId: string): number {
  try {
    const scene = getPascalStores().useScene.getState() as unknown as {
      nodes?: Record<string, Record<string, unknown>>;
    };
    return findMatchingSceneItemIds(scene.nodes ?? {}, nodeId).length;
  } catch {
    return 1;
  }
}

/**
 * Replaces an existing 3D furniture ItemNode (and optionally every matching sibling bay/piece
 * across the floor plan) in-place with any curated 101+ Library model or Uploaded GLB,
 * preserving position, room heading/facing, and any attached BOQ Flow product reference.
 */
export async function swapSceneItemWithLibraryModel(
  nodeId: string,
  modelIdOrItem: string | WorkspaceLibraryItem,
  opts: { applyToMatching?: boolean; onInvalidate?: () => void } = {},
): Promise<{ swappedIds: string[]; item: WorkspaceLibraryItem } | null> {
  const item =
    typeof modelIdOrItem === 'string'
      ? WORKSPACE_LIBRARY_BY_ID.get(modelIdOrItem)
      : modelIdOrItem;
  if (!item) return null;

  const scene = getPascalStores().useScene.getState() as unknown as {
    nodes: Record<string, Record<string, unknown>>;
    updateNode: (id: string, data: Record<string, unknown>) => void;
    dirtyNodes?: Set<string>;
  };
  const nodes = scene.nodes ?? {};
  const targetIds = opts.applyToMatching
    ? findMatchingSceneItemIds(nodes, nodeId)
    : nodes[nodeId]?.type === 'item'
      ? [nodeId]
      : [];
  if (targetIds.length === 0) return null;

  const { asset, geometrySpec, catalogId } = await resolveWorkspaceLibraryAsset(item);
  const swappedIds: string[] = [];

  for (const id of targetIds) {
    const existing = nodes[id];
    if (!existing || existing.type !== 'item') continue;
    const prevMeta = { ...((existing.metadata ?? {}) as Record<string, unknown>) };
    const prevRot = Array.isArray(existing.rotation)
      ? ([Number(existing.rotation[0]) || 0, Number(existing.rotation[1]) || 0, Number(existing.rotation[2]) || 0] as [number, number, number])
      : ([0, 0, 0] as [number, number, number]);

    // If the previous item baked its facing inside a procedural geometrySpec (rotationY === 0),
    // carry that room facing forward onto the replacement's node rotationY so it stays aligned!
    let nextRot: [number, number, number] = prevRot;
    if (
      Math.abs(prevRot[1]) < 0.001 &&
      prevMeta.geometrySpec &&
      typeof prevMeta.facing === 'number' &&
      Number.isFinite(prevMeta.facing)
    ) {
      nextRot = [0, Math.round((Math.PI / 2 - (prevMeta.facing as number)) * 1000) / 1000, 0];
    }

    const nextMeta: Record<string, unknown> = {
      ...prevMeta,
      shape: item.tags.includes('round') ? 'round' : item.procedural?.shape ?? 'rect',
      source: typeof prevMeta.source === 'string' ? prevMeta.source : PLAN_FURNITURE_SOURCE,
      libraryId: item.id,
      libraryCategory: item.category,
      kind: item.kind,
      subtype: item.subtype,
      sizeM: [item.dimensionsM[0], item.dimensionsM[2]],
      ...(item.seats ? { seats: item.seats } : {}),
      modelSource: {
        provider: item.brand || 'Design & Build Library',
        id: item.id,
        license: item.directGlbUrl ? 'custom-upload' : 'library',
        ...(item.directGlbUrl ? { src: item.directGlbUrl } : {}),
        purpose: 'user-library-swap',
      },
    };
    if (catalogId) nextMeta.catalogId = catalogId;
    else delete nextMeta.catalogId;
    if (geometrySpec) nextMeta.geometrySpec = geometrySpec;
    else delete nextMeta.geometrySpec;
    delete nextMeta.scultaAssembly;

    scene.updateNode(id, {
      name: item.name,
      rotation: nextRot,
      asset,
      metadata: nextMeta,
    });
    scene.dirtyNodes?.add(id);
    swappedIds.push(id);
  }

  clearMeetingChairs(getPascalStores().useScene.getState() as unknown as Parameters<typeof clearMeetingChairs>[0], new Set(swappedIds));
  opts.onInvalidate?.();
  return { swappedIds, item };
}
