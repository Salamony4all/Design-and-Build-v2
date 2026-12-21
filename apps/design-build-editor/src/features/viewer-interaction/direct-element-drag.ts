// features/viewer-interaction/direct-element-drag.ts
// Pure, testable geometry & node-update helpers for direct click-hold-and-drag
// of ANY Pascal element (items, Sculta assemblies, walls, doors, windows,
// columns, guides, fences, roofs, stairs, and selected slabs).

export interface NodeLike {
  id: string;
  type: string;
  parentId?: string | null;
  position?: [number, number, number] | number[];
  rotation?: [number, number, number] | number[];
  start?: [number, number] | number[];
  end?: [number, number] | number[];
  polygon?: [number, number][];
  width?: number;
  height?: number;
  wallId?: string | null;
  side?: string;
  children?: string[];
  metadata?: Record<string, unknown>;
}

export interface NodeDragSnapshot {
  id: string;
  type: string;
  parentId?: string | null;
  position?: [number, number, number];
  start?: [number, number];
  end?: [number, number];
  polygon?: [number, number][];
  width?: number;
  wallId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface DragSessionPlan {
  primaryId: string;
  dragPlaneY: number;
  snapshots: NodeDragSnapshot[];
  /** Hosted wall-mounted items that move along when their parent wall is dragged. */
  attachedItemSnapshots: NodeDragSnapshot[];
}

export interface DragPatchEntry {
  id: string;
  data: Record<string, unknown>;
  dirtyIds: string[];
}

export const IMMEDIATELY_DRAGGABLE_TYPES = new Set([
  'item',
  'wall',
  'door',
  'window',
  'column',
  'guide',
  'fence',
  'stair',
  'roof',
]);

/**
 * Returns true if clicking and dragging `node` should directly move it rather
 * than orbiting the camera. Slabs require being selected first so dragging on
 * empty floor space still orbits the camera naturally.
 */
export function isNodeDirectlyDraggable(
  node: NodeLike | undefined | null,
  selectedIds: readonly string[],
): boolean {
  if (!node) return false;
  if (IMMEDIATELY_DRAGGABLE_TYPES.has(node.type)) return true;
  if (node.type === 'slab' && selectedIds.includes(node.id)) return true;
  return false;
}

const r4 = (v: number) => Math.round(v * 10000) / 10000;

function snapStep(v: number, stepM: number): number {
  if (stepM <= 0) return r4(v);
  return r4(Math.round(v / stepM) * stepM);
}

function toVec3(v?: number[]): [number, number, number] | undefined {
  if (!Array.isArray(v) || v.length < 3) return undefined;
  return [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0];
}

function toVec2(v?: number[]): [number, number] | undefined {
  if (!Array.isArray(v) || v.length < 2) return undefined;
  return [Number(v[0]) || 0, Number(v[1]) || 0];
}

function snapshotNode(nd: NodeLike): NodeDragSnapshot {
  return {
    id: nd.id,
    type: nd.type,
    parentId: nd.parentId,
    position: toVec3(nd.position),
    start: toVec2(nd.start),
    end: toVec2(nd.end),
    polygon: Array.isArray(nd.polygon) ? nd.polygon.map(([x, z]) => [Number(x) || 0, Number(z) || 0]) : undefined,
    width: typeof nd.width === 'number' ? nd.width : undefined,
    wallId: nd.wallId,
    metadata: nd.metadata ? { ...nd.metadata } : undefined,
  };
}

/**
 * Builds the immutable start-of-drag snapshot for the clicked node (or entire
 * multi-selection when the clicked node is part of a multi-selection).
 */
export function createDragSessionPlan(
  primaryId: string,
  selectedIds: readonly string[],
  nodes: Record<string, NodeLike | undefined>,
): DragSessionPlan | null {
  const primary = nodes[primaryId];
  if (!isNodeDirectlyDraggable(primary, selectedIds) || !primary) return null;

  const targetIds =
    selectedIds.length > 1 && selectedIds.includes(primaryId)
      ? selectedIds.filter((id) => isNodeDirectlyDraggable(nodes[id], selectedIds))
      : [primaryId];

  const targetSet = new Set(targetIds);
  const snapshots: NodeDragSnapshot[] = [];
  const draggedWallIds = new Set<string>();

  for (const id of targetIds) {
    const nd = nodes[id];
    if (!nd) continue;
    snapshots.push(snapshotNode(nd));
    if (nd.type === 'wall') draggedWallIds.add(id);
  }
  if (snapshots.length === 0) return null;

  // Carry wall-mounted Sculta/decor items cleanly along when dragging their host wall
  const attachedItemSnapshots: NodeDragSnapshot[] = [];
  if (draggedWallIds.size > 0) {
    for (const nd of Object.values(nodes)) {
      if (!nd || nd.type !== 'item' || targetSet.has(nd.id)) continue;
      if (typeof nd.wallId === 'string' && draggedWallIds.has(nd.wallId)) {
        attachedItemSnapshots.push(snapshotNode(nd));
      }
    }
  }

  let dragPlaneY = 0;
  if (primary.type === 'item' || primary.type === 'column' || primary.type === 'guide') {
    const p = toVec3(primary.position);
    dragPlaneY = p ? p[1] : 0;
  } else if (primary.type === 'door' || primary.type === 'window') {
    const p = toVec3(primary.position);
    dragPlaneY = p ? Math.max(0.2, p[1]) : 1.1;
  }

  return { primaryId, dragPlaneY, snapshots, attachedItemSnapshots };
}

/**
 * Computes exact scene updates for all dragged elements given a world-space
 * translation `(dx, dz)` and current pointer world point `pointerWorld`.
 */
export function computeDragPatches(
  plan: DragSessionPlan,
  rawDx: number,
  rawDz: number,
  pointerWorld: [number, number, number],
  nodes: Record<string, NodeLike | undefined>,
  opts: { snapM?: number; markUserModified?: boolean } = {},
): DragPatchEntry[] {
  const step = opts.snapM ?? 0;
  const dx = snapStep(rawDx, step);
  const dz = snapStep(rawDz, step);
  const patches: DragPatchEntry[] = [];

  const applyMeta = (snap: NodeDragSnapshot): Record<string, unknown> | undefined => {
    if (!opts.markUserModified) return undefined;
    return {
      ...(snap.metadata ?? {}),
      userModified: true,
      modifiedAt: Date.now(),
    };
  };

  for (const snap of plan.snapshots) {
    if (snap.type === 'door' || snap.type === 'window') {
      const hostWall = snap.parentId ? nodes[snap.parentId] : undefined;
      if (hostWall?.type === 'wall' && Array.isArray(hostWall.start) && Array.isArray(hostWall.end) && snap.position) {
        const ax = Number(hostWall.start[0]) || 0;
        const az = Number(hostWall.start[1]) || 0;
        const bx = Number(hostWall.end[0]) || 0;
        const bz = Number(hostWall.end[1]) || 0;
        const wallLen = Math.hypot(bx - ax, bz - az);
        if (wallLen >= 0.2) {
          const tx = (bx - ax) / wallLen;
          const tz = (bz - az) / wallLen;
          // Project world displacement onto wall tangent so dragging smoothly slides along the host wall
          const deltaAlong = dx * tx + dz * tz;
          const halfW = (snap.width ?? (snap.type === 'window' ? 1.2 : 0.9)) / 2;
          const margin = Math.min(0.06, Math.max(0.01, wallLen / 2 - halfW));
          const minAlong = Math.min(wallLen / 2, halfW + margin);
          const maxAlong = Math.max(minAlong, wallLen - halfW - margin);
          const rawAlong = snap.position[0] + deltaAlong;
          const clampedAlong = Math.max(minAlong, Math.min(maxAlong, step > 0 ? snapStep(rawAlong, step) : r4(rawAlong)));
          const meta = applyMeta(snap);
          patches.push({
            id: snap.id,
            data: {
              position: [r4(clampedAlong), snap.position[1], snap.position[2]],
              ...(meta ? { metadata: meta } : {}),
            },
            dirtyIds: [snap.id, hostWall.id],
          });
          continue;
        }
      }
      // Fallback if unhosted
      if (snap.position) {
        patches.push({
          id: snap.id,
          data: { position: [r4(snap.position[0] + dx), snap.position[1], r4(snap.position[2] + dz)] },
          dirtyIds: [snap.id],
        });
      }
      continue;
    }

    if ((snap.type === 'wall' || snap.type === 'fence') && snap.start && snap.end) {
      const meta = applyMeta(snap);
      patches.push({
        id: snap.id,
        data: {
          start: [r4(snap.start[0] + dx), r4(snap.start[1] + dz)],
          end: [r4(snap.end[0] + dx), r4(snap.end[1] + dz)],
          ...(meta ? { metadata: meta } : {}),
        },
        dirtyIds: [snap.id],
      });
      continue;
    }

    if (snap.type === 'slab' && snap.polygon?.length) {
      const meta = applyMeta(snap);
      patches.push({
        id: snap.id,
        data: {
          polygon: snap.polygon.map(([px, pz]) => [r4(px + dx), r4(pz + dz)] as [number, number]),
          ...(meta ? { metadata: meta } : {}),
        },
        dirtyIds: [snap.id],
      });
      continue;
    }

    if (snap.position) {
      const meta = applyMeta(snap);
      // Free world XZ translation (preserves elevation Y, e.g., on raised booth decks)
      const nextPos: [number, number, number] = [
        r4(snap.position[0] + dx),
        snap.position[1],
        r4(snap.position[2] + dz),
      ];
      // Avoid unused warning while keeping signature ready for wall-snap extensions
      void pointerWorld;
      patches.push({
        id: snap.id,
        data: {
          position: nextPos,
          ...(meta ? { metadata: meta } : {}),
        },
        dirtyIds: [snap.id],
      });
    }
  }

  for (const att of plan.attachedItemSnapshots) {
    if (!att.position) continue;
    patches.push({
      id: att.id,
      data: {
        position: [r4(att.position[0] + dx), att.position[1], r4(att.position[2] + dz)],
      },
      dirtyIds: [att.id],
    });
  }

  return patches;
}

/** Rebuilds initial restore patches (used to create ONE clean Undo transaction at drag end). */
export function computeRestorePatches(plan: DragSessionPlan): DragPatchEntry[] {
  const out: DragPatchEntry[] = [];
  for (const snap of [...plan.snapshots, ...plan.attachedItemSnapshots]) {
    if ((snap.type === 'wall' || snap.type === 'fence') && snap.start && snap.end) {
      out.push({ id: snap.id, data: { start: [...snap.start], end: [...snap.end] }, dirtyIds: [snap.id] });
    } else if (snap.type === 'slab' && snap.polygon) {
      out.push({ id: snap.id, data: { polygon: snap.polygon.map(([x, z]) => [x, z]) }, dirtyIds: [snap.id] });
    } else if (snap.position) {
      out.push({
        id: snap.id,
        data: { position: [...snap.position] },
        dirtyIds: snap.parentId && (snap.type === 'door' || snap.type === 'window') ? [snap.id, snap.parentId] : [snap.id],
      });
    }
  }
  return out;
}
