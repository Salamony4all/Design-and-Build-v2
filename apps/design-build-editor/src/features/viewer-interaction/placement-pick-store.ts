// features/viewer-interaction/placement-pick-store.ts
// Lightweight shared store coordinating interactive 3D placement point picking
// across ViewerToolbar (+ New Model: Library, Import 3D, AI Booth),
// SelectionActionBarDOM (Move in Standard mode), and the 3D R3F overlay.

import { create } from 'zustand';
import type { WorkspaceLibraryItem } from '../furniture/workspace-library-catalog';

export interface PickedPlacementPoint {
  xM: number;
  yM: number;
  zM: number;
  wallId?: string;
  wallSide?: 'front' | 'back';
  wallLengthMm?: number;
  wallHeightMm?: number;
  label: string;
}

export type PlacementPickTarget =
  | { kind: 'library-item'; item: WorkspaceLibraryItem }
  | { kind: 'booth-anchor'; autoBuildAfterPick?: boolean }
  | { kind: 'move-node'; nodeId: string; label: string; footprintM?: [number, number] };

export interface BoothDraftState {
  prompt: string;
  refImg: { dataUrl: string; title: string } | null;
  lastBuilt: {
    boothGroupId: string;
    spec: unknown;
    modelUsed: string | null;
    summary: string;
  } | null;
}

export interface PlacementPickState {
  active: boolean;
  target: PlacementPickTarget | null;
  hoverPoint: PickedPlacementPoint | null;
  rotationDeg: number;
  pickedBoothPoint: PickedPlacementPoint | null;
  /** Incremented whenever a booth-anchor pick finishes so ViewerToolbar reopens AI Booth. */
  boothPickVersion: number;
  /** Incremented whenever "+ New Model" opens fresh so AI Booth resets cleanly. */
  boothResetVersion: number;
  /** True when the user clicked Analyze & Build without a spot and just picked one. */
  pendingBoothAutoBuild: boolean;
  /** Persisted AI Booth form draft so picking a 3D spot never clears the uploaded photo. */
  boothDraft: BoothDraftState;

  startPick: (target: PlacementPickTarget) => void;
  setHoverPoint: (pt: PickedPlacementPoint | null) => void;
  rotateStep: (deltaDeg?: number) => void;
  confirmBoothPoint: (pt: PickedPlacementPoint, autoBuild?: boolean) => void;
  consumePendingBoothAutoBuild: () => void;
  clearBoothPoint: () => void;
  setBoothDraft: (patch: Partial<BoothDraftState>) => void;
  resetBoothSession: () => void;
  cancelPick: () => void;
}

export const usePlacementPickStore = create<PlacementPickState>((set) => ({
  active: false,
  target: null,
  hoverPoint: null,
  rotationDeg: 0,
  pickedBoothPoint: null,
  boothPickVersion: 0,
  boothResetVersion: 0,
  pendingBoothAutoBuild: false,
  boothDraft: { prompt: '', refImg: null, lastBuilt: null },

  startPick: (target) =>
    set({
      active: true,
      target,
      hoverPoint: null,
      rotationDeg: 0,
    }),

  setHoverPoint: (hoverPoint) => set({ hoverPoint }),

  rotateStep: (deltaDeg = 90) =>
    set((s) => ({
      rotationDeg: (((s.rotationDeg + deltaDeg) % 360) + 360) % 360,
    })),

  confirmBoothPoint: (pt, autoBuild = false) =>
    set((s) => ({
      active: false,
      target: null,
      hoverPoint: null,
      pickedBoothPoint: pt,
      boothPickVersion: s.boothPickVersion + 1,
      pendingBoothAutoBuild: autoBuild,
    })),

  consumePendingBoothAutoBuild: () => set({ pendingBoothAutoBuild: false }),

  clearBoothPoint: () => set({ pickedBoothPoint: null, pendingBoothAutoBuild: false }),

  setBoothDraft: (patch) =>
    set((s) => ({
      boothDraft: { ...s.boothDraft, ...patch },
    })),

  resetBoothSession: () =>
    set((s) => ({
      active: false,
      target: null,
      hoverPoint: null,
      pickedBoothPoint: null,
      pendingBoothAutoBuild: false,
      boothDraft: { prompt: '', refImg: null, lastBuilt: null },
      boothResetVersion: s.boothResetVersion + 1,
    })),

  cancelPick: () =>
    set({
      active: false,
      target: null,
      hoverPoint: null,
      rotationDeg: 0,
    }),
}));
