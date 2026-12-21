// features/viewer-interaction/PlacementPointPicker3D.tsx
// Interactive 3D floor/wall point picker for "+ New Model" (Library, Import 3D,
// AI Booth) and Standard-mode Move. Renders a crisp 3D reticle + footprint
// preview on OVERLAY_LAYER (invisible to photoreal renders) while still allowing
// orbit/pan/zoom navigation so the user can inspect the scene before clicking.

'use client';

import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import { type AnyNodeId, sceneRegistry, useScene } from '@pascal-app/core';
import { useViewer } from '@pascal-app/viewer';
import { installWorkspaceLibraryModel } from '../furniture/workspace-library';
import { extractHostWallContext } from '../sculta/wall-context';
import {
  detectClickedWallSide,
  pickSceneNodeAtPoint,
  type WallLike,
} from './wall-selection-helper';
import { notifySceneMutated } from './scene-history';
import { selectNodes } from './selection-context';
import {
  usePlacementPickStore,
  type PickedPlacementPoint,
} from './placement-pick-store';

const OVERLAY_LAYER = 1;
const FLOOR_PLANE = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

const r3 = (v: number) => Math.round(v * 1000) / 1000;

export function PlacementPointPicker3D() {
  const { gl, scene, camera, invalidate } = useThree();
  const active = usePlacementPickStore((s) => s.active);
  const target = usePlacementPickStore((s) => s.target);
  const hoverPoint = usePlacementPickStore((s) => s.hoverPoint);
  const rotationDeg = usePlacementPickStore((s) => s.rotationDeg);
  const pickedBoothPoint = usePlacementPickStore((s) => s.pickedBoothPoint);

  const threeRef = useRef({ scene, camera, invalidate });
  threeRef.current = { scene, camera, invalidate };

  useEffect(() => {
    invalidate();
  }, [active, hoverPoint, rotationDeg, pickedBoothPoint, invalidate]);

  useEffect(() => {
    if (!active) return;

    const canvas = gl.domElement;
    const raycaster = new THREE.Raycaster();
    const hitVec = new THREE.Vector3();
    let downPos: { x: number; y: number; t: number } | null = null;
    let rafId = 0;

    canvas.style.cursor = 'crosshair';

    const samplePointAtClient = (clientX: number, clientY: number): PickedPlacementPoint | null => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
      const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;

      const curTarget = usePlacementPickStore.getState().target;
      const nodes = useScene.getState().nodes as unknown as Record<string, Record<string, unknown>>;

      // For AI Booth anchor picking, allow clicking either a wall (to anchor flush) or any open floor spot
      if (curTarget?.kind === 'booth-anchor') {
        const picked = pickSceneNodeAtPoint({
          ndcX,
          ndcY,
          camera: threeRef.current.camera,
          scene: threeRef.current.scene,
          nodes: nodes as unknown as Record<string, WallLike | undefined>,
          registryNodes: sceneRegistry.nodes,
        });
        if (picked?.node.type === 'wall') {
          const semSide = detectClickedWallSide(picked.node, threeRef.current.camera.position, picked.point);
          const wallSide: 'front' | 'back' = semSide === 'exterior' ? 'back' : 'front';
          const geom = extractHostWallContext(picked.node.id, nodes, wallSide);
          if (geom) {
            const lenM = (geom.context.wallLengthMm / 1000).toFixed(2);
            const hM = (geom.context.wallHeightMm / 1000).toFixed(2);
            return {
              xM: r3(geom.midX),
              yM: 0,
              zM: r3(geom.midZ),
              wallId: picked.node.id,
              wallSide,
              wallLengthMm: geom.context.wallLengthMm,
              wallHeightMm: geom.context.wallHeightMm,
              label: `Anchored to wall (${lenM} × ${hM} m, ${wallSide})`,
            };
          }
        }
      }

      raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), threeRef.current.camera);
      if (!raycaster.ray.intersectPlane(FLOOR_PLANE, hitVec)) return null;
      const xM = r3(hitVec.x);
      const zM = r3(hitVec.z);
      return {
        xM,
        yM: 0,
        zM,
        label: `Pinned point (${xM.toFixed(2)} m, ${zM.toFixed(2)} m)`,
      };
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.buttons !== 0) return;
      const cx = e.clientX;
      const cy = e.clientY;
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        const pt = samplePointAtClient(cx, cy);
        usePlacementPickStore.getState().setHoverPoint(pt);
      });
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      downPos = { x: e.clientX, y: e.clientY, t: performance.now() };
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.button !== 0 || !downPos) return;
      const d = downPos;
      downPos = null;
      // Allow normal orbit drags (> 6px) without triggering placement!
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6 || performance.now() - d.t > 500) return;

      e.stopPropagation();
      const pt = samplePointAtClient(e.clientX, e.clientY);
      if (!pt) return;

      const store = usePlacementPickStore.getState();
      const curTarget = store.target;
      const rotRad = (store.rotationDeg * Math.PI) / 180;
      if (!curTarget) return;

      if (curTarget.kind === 'library-item') {
        const keepPlacing = e.shiftKey;
        if (!keepPlacing) store.cancelPick();
        void installWorkspaceLibraryModel(curTarget.item, [pt.xM, pt.zM], rotRad).then((placed) => {
          if (placed) {
            selectNodes([placed.nodeId]);
            notifySceneMutated();
            threeRef.current.invalidate();
          }
        });
      } else if (curTarget.kind === 'booth-anchor') {
        store.confirmBoothPoint(pt, Boolean(curTarget.autoBuildAfterPick));
      } else if (curTarget.kind === 'move-node') {
        const sceneStore = useScene.getState();
        const nd = sceneStore.nodes[curTarget.nodeId as AnyNodeId] as
          | {
              type?: string;
              position?: [number, number, number];
              start?: [number, number];
              end?: [number, number];
              polygon?: [number, number][];
              metadata?: Record<string, unknown>;
            }
          | undefined;
        if (nd) {
          if (nd.type === 'wall' && Array.isArray(nd.start) && Array.isArray(nd.end)) {
            const mx = (nd.start[0] + nd.end[0]) / 2;
            const mz = (nd.start[1] + nd.end[1]) / 2;
            const dx = pt.xM - mx;
            const dz = pt.zM - mz;
            sceneStore.updateNode(curTarget.nodeId as AnyNodeId, {
              start: [r3(nd.start[0] + dx), r3(nd.start[1] + dz)],
              end: [r3(nd.end[0] + dx), r3(nd.end[1] + dz)],
            } as never);
          } else if (nd.type === 'slab' && Array.isArray(nd.polygon) && nd.polygon.length > 0) {
            let cx = 0;
            let cz = 0;
            for (const [px, pz] of nd.polygon) {
              cx += px;
              cz += pz;
            }
            cx /= nd.polygon.length;
            cz /= nd.polygon.length;
            const dx = pt.xM - cx;
            const dz = pt.zM - cz;
            sceneStore.updateNode(curTarget.nodeId as AnyNodeId, {
              polygon: nd.polygon.map(([px, pz]) => [r3(px + dx), r3(pz + dz)]),
            } as never);
          } else if (Array.isArray(nd.position)) {
            sceneStore.updateNode(curTarget.nodeId as AnyNodeId, {
              position: [pt.xM, nd.position[1] ?? 0, pt.zM],
              metadata: {
                ...(nd.metadata ?? {}),
                userModified: true,
                modifiedAt: Date.now(),
              },
            } as never);
          }
          sceneStore.markDirty?.(curTarget.nodeId as AnyNodeId);
          useViewer.getState().setSelection({ selectedIds: [curTarget.nodeId] });
          notifySceneMutated();
        }
        store.cancelPick();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        usePlacementPickStore.getState().cancelPick();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        usePlacementPickStore.getState().rotateStep(90);
      }
    };

    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerdown', onPointerDown, { capture: true });
    canvas.addEventListener('pointerup', onPointerUp, { capture: true });
    window.addEventListener('keydown', onKeyDown);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      canvas.style.cursor = '';
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerdown', onPointerDown, { capture: true });
      canvas.removeEventListener('pointerup', onPointerUp, { capture: true });
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [active, gl]);

  // Determine preview footprint dimensions [W, D] in meters
  let footW = 1.2;
  let footD = 1.2;
  if (target?.kind === 'library-item') {
    footW = Math.max(0.3, target.item.dimensionsM[0] || 1.2);
    footD = Math.max(0.3, target.item.dimensionsM[2] || 1.0);
  } else if (target?.kind === 'booth-anchor') {
    footW = 5.0;
    footD = 4.0;
  } else if (target?.kind === 'move-node' && target.footprintM) {
    footW = Math.max(0.4, target.footprintM[0]);
    footD = Math.max(0.4, target.footprintM[1]);
  }

  const rotRad = (rotationDeg * Math.PI) / 180;

  return (
    <group name="db-placement-picker-overlay" layers={OVERLAY_LAYER}>
      {/* Active hover placement reticle & footprint ghost */}
      {active && hoverPoint && (
        <group
          position={[hoverPoint.xM, 0.03, hoverPoint.zM]}
          rotation={[0, rotRad, 0]}
          layers={OVERLAY_LAYER}
        >
          {/* Outer beacon ring */}
          <mesh rotation={[-Math.PI / 2, 0, 0]} layers={OVERLAY_LAYER}>
            <ringGeometry args={[0.28, 0.38, 36]} />
            <meshBasicMaterial
              color={hoverPoint.wallId ? '#0f766e' : '#2563eb'}
              transparent
              opacity={0.9}
              depthTest={false}
              side={THREE.DoubleSide}
            />
          </mesh>
          {/* Center dot */}
          <mesh rotation={[-Math.PI / 2, 0, 0]} layers={OVERLAY_LAYER}>
            <circleGeometry args={[0.1, 24]} />
            <meshBasicMaterial
              color={hoverPoint.wallId ? '#14b8a6' : '#3b82f6'}
              transparent
              opacity={0.95}
              depthTest={false}
              side={THREE.DoubleSide}
            />
          </mesh>
          {/* Footprint ghost */}
          {!hoverPoint.wallId && (
            <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.005, 0]} layers={OVERLAY_LAYER}>
              <planeGeometry args={[footW, footD]} />
              <meshBasicMaterial
                color="#3b82f6"
                transparent
                opacity={0.16}
                depthTest={false}
                side={THREE.DoubleSide}
              />
            </mesh>
          )}
          {/* Vertical beacon stem */}
          <mesh position={[0, 0.45, 0]} layers={OVERLAY_LAYER}>
            <cylinderGeometry args={[0.025, 0.025, 0.9, 12]} />
            <meshBasicMaterial
              color={hoverPoint.wallId ? '#0f766e' : '#2563eb'}
              transparent
              opacity={0.85}
              depthTest={false}
            />
          </mesh>
        </group>
      )}

      {/* Persistent pinned AI Booth anchor marker when not currently picking */}
      {!active && pickedBoothPoint && (
        <group position={[pickedBoothPoint.xM, 0.035, pickedBoothPoint.zM]} layers={OVERLAY_LAYER}>
          <mesh rotation={[-Math.PI / 2, 0, 0]} layers={OVERLAY_LAYER}>
            <ringGeometry args={[0.24, 0.34, 32]} />
            <meshBasicMaterial color="#0f766e" transparent opacity={0.88} depthTest={false} side={THREE.DoubleSide} />
          </mesh>
          <mesh position={[0, 0.55, 0]} layers={OVERLAY_LAYER}>
            <cylinderGeometry args={[0.025, 0.025, 1.1, 12]} />
            <meshBasicMaterial color="#0f766e" transparent opacity={0.82} depthTest={false} />
          </mesh>
          <mesh position={[0, 1.15, 0]} layers={OVERLAY_LAYER}>
            <sphereGeometry args={[0.09, 16, 16]} />
            <meshBasicMaterial color="#14b8a6" transparent opacity={0.95} depthTest={false} />
          </mesh>
        </group>
      )}
    </group>
  );
}
