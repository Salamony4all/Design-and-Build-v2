import { describe, expect, it } from 'vitest';
import {
  computeDragPatches,
  computeRestorePatches,
  createDragSessionPlan,
  isNodeDirectlyDraggable,
  type NodeLike,
} from './direct-element-drag';

describe('direct-element-drag (click-hold-drag for any Pascal element)', () => {
  const sampleNodes: Record<string, NodeLike> = {
    wall_1: {
      id: 'wall_1',
      type: 'wall',
      start: [0, 0],
      end: [6, 0],
      height: 3,
      children: ['door_1'],
    },
    door_1: {
      id: 'door_1',
      type: 'door',
      parentId: 'wall_1',
      position: [2.0, 1.05, 0],
      width: 0.9,
      height: 2.1,
    },
    item_1: {
      id: 'item_1',
      type: 'item',
      parentId: 'level_1',
      position: [3.2, 0.1, 2.4],
    },
    item_wall_sculta: {
      id: 'item_wall_sculta',
      type: 'item',
      parentId: 'level_1',
      wallId: 'wall_1',
      position: [3.0, 0, 0.4],
    },
    slab_1: {
      id: 'slab_1',
      type: 'slab',
      polygon: [
        [0, 0],
        [6, 0],
        [6, 4],
        [0, 4],
      ],
    },
  };

  it('allows immediate dragging for architectural & furniture elements while preserving camera orbit on unselected slabs', () => {
    expect(isNodeDirectlyDraggable(sampleNodes.item_1, [])).toBe(true);
    expect(isNodeDirectlyDraggable(sampleNodes.wall_1, [])).toBe(true);
    expect(isNodeDirectlyDraggable(sampleNodes.door_1, [])).toBe(true);
    expect(isNodeDirectlyDraggable(sampleNodes.slab_1, [])).toBe(false);
    expect(isNodeDirectlyDraggable(sampleNodes.slab_1, ['slab_1'])).toBe(true);
  });

  it('translates items freely on XZ while preserving deck elevation Y and supports 100mm Shift snap', () => {
    const plan = createDragSessionPlan('item_1', ['item_1'], sampleNodes)!;
    expect(plan.dragPlaneY).toBeCloseTo(0.1, 4);

    const freePatches = computeDragPatches(plan, 1.234, -0.567, [4.434, 0.1, 1.833], sampleNodes);
    expect(freePatches).toHaveLength(1);
    expect(freePatches[0]?.data.position).toEqual([4.434, 0.1, 1.833]);

    const snappedPatches = computeDragPatches(plan, 1.234, -0.567, [4.434, 0.1, 1.833], sampleNodes, {
      snapM: 0.1,
      markUserModified: true,
    });
    expect(snappedPatches[0]?.data.position).toEqual([4.4, 0.1, 1.8]);
    expect((snappedPatches[0]?.data.metadata as Record<string, unknown>)?.userModified).toBe(true);

    const restore = computeRestorePatches(plan);
    expect(restore[0]?.data.position).toEqual([3.2, 0.1, 2.4]);
  });

  it('slides doors and windows along their parent wall tangent and clamps inside wall endpoints', () => {
    const plan = createDragSessionPlan('door_1', ['door_1'], sampleNodes)!;
    // Slide +10m along +X (past 6m wall end) -> must clamp cleanly inside [0.51..5.49]
    const clamped = computeDragPatches(plan, 10, 2.5, [12, 1.05, 2.5], sampleNodes);
    expect(clamped).toHaveLength(1);
    const pos = clamped[0]!.data.position as [number, number, number];
    expect(pos[0]).toBeLessThanOrEqual(5.5);
    expect(pos[0]).toBeGreaterThanOrEqual(5.4);
    expect(pos[1]).toBe(1.05);
    expect(clamped[0]!.dirtyIds).toEqual(['door_1', 'wall_1']);
  });

  it('translates walls together with their wall-mounted Sculta items', () => {
    const plan = createDragSessionPlan('wall_1', ['wall_1'], sampleNodes)!;
    expect(plan.attachedItemSnapshots.map((s) => s.id)).toEqual(['item_wall_sculta']);

    const patches = computeDragPatches(plan, 1.5, -2.0, [1.5, 0, -2.0], sampleNodes);
    const wallPatch = patches.find((p) => p.id === 'wall_1');
    const attachedPatch = patches.find((p) => p.id === 'item_wall_sculta');
    expect(wallPatch?.data.start).toEqual([1.5, -2]);
    expect(wallPatch?.data.end).toEqual([7.5, -2]);
    expect(attachedPatch?.data.position).toEqual([4.5, 0, -1.6]);
  });

  it('translates selected slabs cleanly across XZ', () => {
    const plan = createDragSessionPlan('slab_1', ['slab_1'], sampleNodes)!;
    const patches = computeDragPatches(plan, 2.0, 1.0, [2, 0, 1], sampleNodes);
    expect(patches[0]?.data.polygon).toEqual([
      [2, 1],
      [8, 1],
      [8, 5],
      [2, 5],
    ]);
  });
});
