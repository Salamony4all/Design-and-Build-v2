// features/viewer-interaction/DirectElementDrag3D.tsx
// Enables direct left-click, hold & drag manipulation for ANY Pascal element
// directly inside the 3D viewport (items, Sculta CAD assemblies, walls, doors,
// windows, columns, guides, fences, roofs, stairs, and selected slabs).
//
// - Dragging on empty space or unselected slabs leaves OrbitControls untouched.
// - Holding Alt + left-drag always orbits the camera even over full-screen walls.
// - Holding Shift while dragging snaps translation to 100 mm (0.10 m) increments.
// - Entire drag commits as ONE clean Undo step in zundo temporal history.

'use client';

import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import { type AnyNodeId, sceneRegistry, useScene } from '@pascal-app/core';
import { useViewer } from '@pascal-app/viewer';
import { useEditor } from '@pascal-app/editor';
import {
  pickSceneNodeAtPoint,
  type WallLike,
} from './wall-selection-helper';
import { notifySceneMutated } from './scene-history';
import { usePlacementPickStore } from './placement-pick-store';
import {
  computeDragPatches,
  computeRestorePatches,
  createDragSessionPlan,
  isNodeDirectlyDraggable,
  type DragSessionPlan,
  type NodeLike,
} from './direct-element-drag';

const DRAG_THRESHOLD_PX = 5;

type TemporalHandle = {
  getState: () => { pause?: () => void; resume?: () => void; isTracking?: boolean };
};

function getTemporal(): TemporalHandle | undefined {
  return (useScene as unknown as { temporal?: TemporalHandle }).temporal;
}

function applyPatchesToScene(
  patches: ReturnType<typeof computeDragPatches>,
  invalidate: () => void,
) {
  const sceneStore = useScene.getState();
  const dirty = new Set<string>();
  for (const p of patches) {
    sceneStore.updateNode(p.id as AnyNodeId, p.data as never);
    for (const d of p.dirtyIds) dirty.add(d);
  }
  for (const d of dirty) {
    sceneStore.markDirty?.(d as AnyNodeId);
  }
  invalidate();
}

export function DirectElementDrag3D() {
  const { gl, scene, camera, controls, invalidate } = useThree();
  const stateRef = useRef({ scene, camera, controls, invalidate });
  stateRef.current = { scene, camera, controls, invalidate };

  useEffect(() => {
    const canvas = gl.domElement;
    const raycaster = new THREE.Raycaster();
    const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hitVec = new THREE.Vector3();

    let session: {
      pointerId: number;
      downX: number;
      downY: number;
      startWorld: THREE.Vector3;
      plan: DragSessionPlan;
      hasDragged: boolean;
      lastDx: number;
      lastDz: number;
      lastWorld: [number, number, number];
      lastShift: boolean;
      prevControlsEnabled: boolean | null;
      temporalPaused: boolean;
    } | null = null;

    const toNdc = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return {
        x: ((clientX - rect.left) / rect.width) * 2 - 1,
        y: -((clientY - rect.top) / rect.height) * 2 + 1,
      };
    };

    const intersectDragPlane = (clientX: number, clientY: number, planeY: number): THREE.Vector3 | null => {
      const ndc = toNdc(clientX, clientY);
      if (!ndc) return null;
      dragPlane.constant = -planeY;
      raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), stateRef.current.camera);
      const ok = raycaster.ray.intersectPlane(dragPlane, hitVec);
      return ok ? hitVec.clone() : null;
    };

    const cleanupSession = (commitFinal: boolean) => {
      if (!session) return;
      const s = session;
      session = null;

      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);

      const ctl = stateRef.current.controls as { enabled?: boolean } | null | undefined;
      if (ctl && s.prevControlsEnabled !== null) {
        ctl.enabled = s.prevControlsEnabled;
      }
      canvas.style.cursor = '';

      if (s.hasDragged) {
        const temporal = getTemporal()?.getState();
        if (commitFinal) {
          // Restore start state while paused, resume history, then commit final pose ONCE
          const restore = computeRestorePatches(s.plan);
          applyPatchesToScene(restore, stateRef.current.invalidate);
          if (s.temporalPaused) temporal?.resume?.();
          const finalPatches = computeDragPatches(
            s.plan,
            s.lastDx,
            s.lastDz,
            s.lastWorld,
            useScene.getState().nodes as unknown as Record<string, NodeLike | undefined>,
            { snapM: s.lastShift ? 0.1 : 0, markUserModified: true },
          );
          applyPatchesToScene(finalPatches, stateRef.current.invalidate);
          notifySceneMutated();
        } else {
          // Cancelled (e.g. Esc or pointercancel): revert cleanly
          const restore = computeRestorePatches(s.plan);
          applyPatchesToScene(restore, stateRef.current.invalidate);
          if (s.temporalPaused) temporal?.resume?.();
          notifySceneMutated();
        }
        // Keep inputDragging briefly so EditorSelectionManager ignores the release click
        window.setTimeout(() => {
          useViewer.setState({ inputDragging: false });
        }, 45);
      } else if (s.temporalPaused) {
        getTemporal()?.getState()?.resume?.();
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!session || e.pointerId !== session.pointerId) return;
      const movedPx = Math.hypot(e.clientX - session.downX, e.clientY - session.downY);

      if (!session.hasDragged) {
        if (movedPx < DRAG_THRESHOLD_PX) return;
        session.hasDragged = true;
        useViewer.setState({ inputDragging: true });
        canvas.style.cursor = 'grabbing';

        // Ensure the dragged element(s) are selected
        const curSel = useViewer.getState().selection.selectedIds;
        if (!curSel.includes(session.plan.primaryId)) {
          useViewer.getState().setSelection({ selectedIds: [session.plan.primaryId] });
        }

        // Pause temporal snapshots while streaming live drag frames
        const temporal = getTemporal()?.getState();
        if (temporal && temporal.isTracking !== false && typeof temporal.pause === 'function') {
          temporal.pause();
          session.temporalPaused = true;
        }
      }

      const pt = intersectDragPlane(e.clientX, e.clientY, session.plan.dragPlaneY);
      if (!pt) return;

      const dx = pt.x - session.startWorld.x;
      const dz = pt.z - session.startWorld.z;
      session.lastDx = dx;
      session.lastDz = dz;
      session.lastWorld = [pt.x, pt.y, pt.z];
      session.lastShift = e.shiftKey;

      const patches = computeDragPatches(
        session.plan,
        dx,
        dz,
        session.lastWorld,
        useScene.getState().nodes as unknown as Record<string, NodeLike | undefined>,
        { snapM: e.shiftKey ? 0.1 : 0, markUserModified: false },
      );
      applyPatchesToScene(patches, stateRef.current.invalidate);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!session || e.pointerId !== session.pointerId) return;
      cleanupSession(true);
    };

    const onPointerCancel = (e: PointerEvent) => {
      if (!session || e.pointerId !== session.pointerId) return;
      cleanupSession(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && session?.hasDragged) {
        e.preventDefault();
        cleanupSession(false);
      }
    };

    const onPointerDownCapture = (e: PointerEvent) => {
      // Only primary mouse/touch button; Alt+drag always orbits camera
      if (e.button !== 0 || e.altKey) return;
      if (usePlacementPickStore.getState().active) return;
      if ((window as unknown as { __dbWalkModeActive?: boolean }).__dbWalkModeActive) return;

      const ed = useEditor.getState();
      if ((ed.mode === 'build' && ed.tool) || ed.mode === 'delete') return;

      const ndc = toNdc(e.clientX, e.clientY);
      if (!ndc) return;

      const nodes = useScene.getState().nodes as unknown as Record<string, NodeLike | undefined>;
      const picked = pickSceneNodeAtPoint({
        ndcX: ndc.x,
        ndcY: ndc.y,
        camera: stateRef.current.camera,
        scene: stateRef.current.scene,
        nodes: nodes as Record<string, WallLike | undefined>,
        registryNodes: sceneRegistry.nodes,
      });
      if (!picked) return;

      const selectedIds = useViewer.getState().selection.selectedIds;
      if (!isNodeDirectlyDraggable(picked.node as unknown as NodeLike, selectedIds)) return;

      const plan = createDragSessionPlan(picked.node.id, selectedIds, nodes);
      if (!plan) return;

      const startWorld = intersectDragPlane(e.clientX, e.clientY, plan.dragPlaneY);
      if (!startWorld) return;

      // Temporarily pause OrbitControls BEFORE it handles this pointerdown
      // so holding & dragging an element moves the element rather than orbiting.
      const ctl = stateRef.current.controls as { enabled?: boolean } | null | undefined;
      const prevControlsEnabled = ctl && typeof ctl.enabled === 'boolean' ? ctl.enabled : null;
      if (ctl) ctl.enabled = false;

      session = {
        pointerId: e.pointerId,
        downX: e.clientX,
        downY: e.clientY,
        startWorld,
        plan,
        hasDragged: false,
        lastDx: 0,
        lastDz: 0,
        lastWorld: [startWorld.x, startWorld.y, startWorld.z],
        lastShift: e.shiftKey,
        prevControlsEnabled,
        temporalPaused: false,
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
    };

    canvas.addEventListener('pointerdown', onPointerDownCapture, { capture: true });
    window.addEventListener('keydown', onKeyDown);

    return () => {
      cleanupSession(false);
      canvas.removeEventListener('pointerdown', onPointerDownCapture, { capture: true });
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [gl]);

  return null;
}
