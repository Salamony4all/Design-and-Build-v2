// apps/design-build-editor/src/features/sculta/booth-process-state.ts
// Persistent per-booth AI build process, stage checklist, side-by-side visual
// comparison metadata, resume snapshot, and edit history stored directly inside
// each built Pascal ItemNode's `metadata.boothProcess`.
// Pure TypeScript — safe in both client components and Node/Vitest tests.

import type { ScultaAssemblyMetadata } from 'design-build-export-services';
import type { ProgressiveBuildPlan, ProgressiveStageStep } from './booth-progressive';

export type BoothStageStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed';

export interface BoothStageProgressRecord {
  id: string;
  shortLabel: string;
  title: string;
  status: BoothStageStatus;
  detail?: string;
  partCount?: number;
  clashCount?: number;
}

export type BoothEditLogKind =
  | 'build'
  | 'resume'
  | 'design-check'
  | 'develop'
  | 'polish'
  | 'geometry-edit'
  | 'param-edit'
  | 'ai-refine';

export interface BoothDesignCheckRecord {
  round: number;
  at: string;
  /** True ONLY when both Reference Photo + 4-view render were scored by validated AI output. */
  scored?: boolean;
  /** Visual likeness score (0..100), or null when unscored (geometry-only check). */
  score: number | null;
  visualPassed?: boolean;
  fabricationReady?: boolean;
  passed: boolean;
  verdict: string;
  matchedFeatures: string[];
  missingFeatures: string[];
  geometryFixes: string[];
  nextDevelopmentBrief?: string;
  partCount: number;
  clashCount: number;
  floatingCount: number;
  workshopWarningCount?: number;
  modelUsed?: string | null;
}

export interface BoothEditLogEntry {
  id: string;
  at: string;
  kind: BoothEditLogKind;
  summary: string;
  details?: string[];
  partCount?: number;
  clashCount?: number;
  modelUsed?: string | null;
}

export interface PersistedBoothAnchor {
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

export interface PersistedBoothResumeState {
  plan: ProgressiveBuildPlan;
  stages: ProgressiveStageStep[];
  /** Exact resumed execution phase so Resume only runs unfinished work. */
  phase?: 'stages' | 'design-check' | 'develop' | 'finalize';
  nextStageIndex: number;
  devRound?: number;
  maxDevRounds?: number;
  geometryKey?: string;
  failedStagesSummary: string[];
  usedModels: string[];
  hasFinalStepSvg: boolean;
  anchor: PersistedBoothAnchor;
}

export interface PersistedBoothProcess {
  version: 1;
  boothGroupId: string;
  /** Monotonically incremented on every accepted geometry or process mutation to block stale async overwrites. */
  revision?: number;
  /** Status of STEP/SVG fabrication artifacts on the latest revision. */
  exportStatus?: 'complete' | 'missing-step-svg' | 'mesh-only';
  title: string;
  status: 'building' | 'paused' | 'completed';
  modelUsed: string | null;
  prompt?: string;
  referenceImageDataUrl?: string;
  referenceImageTitle?: string;
  previewPngDataUrl?: string;
  plan?: ProgressiveBuildPlan;
  stages: BoothStageProgressRecord[];
  stagesCompleted: number;
  totalStages: number;
  warnings: string[];
  resumeState?: PersistedBoothResumeState | null;
  designChecks?: BoothDesignCheckRecord[];
  editHistory: BoothEditLogEntry[];
  createdAt: string;
  updatedAt: string;
}

const MAX_EDIT_HISTORY = 40;

export function makeBoothEditId(prefix = 'edit'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Reads the persisted AI build process & edit history from a Pascal node.
 * Falls back gracefully for legacy AI-built Sculta booths that already carry
 * `scultaAssembly` reference/preview images so side-by-side & edits always work.
 */
export function readBoothProcessFromNode(
  node: Record<string, unknown> | undefined | null,
): PersistedBoothProcess | null {
  if (!node || typeof node !== 'object') return null;
  const meta = (node.metadata ?? {}) as Record<string, unknown>;
  const sculta = meta.scultaAssembly as ScultaAssemblyMetadata | undefined;
  const raw = meta.boothProcess as PersistedBoothProcess | undefined;

  if (raw && raw.version === 1 && Array.isArray(raw.stages)) {
    return {
      ...raw,
      referenceImageDataUrl: raw.referenceImageDataUrl || sculta?.referenceImageDataUrl,
      referenceImageTitle: raw.referenceImageTitle || sculta?.referenceImageTitle,
      previewPngDataUrl: raw.previewPngDataUrl || sculta?.previewPngDataUrl,
      editHistory: Array.isArray(raw.editHistory) ? raw.editHistory : [],
      // Pre-audit scores could be synthetic, even after billing failures.
      designChecks: (raw.designChecks ?? []).map(c => c.scored === undefined
        ? { ...c, scored: false, score: null, passed: false, visualPassed: false,
            fabricationReady: false, verdict: 'Legacy result. Run a new design check.' }
        : c),
      warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
    };
  }

  // Graceful fallback for previously built AI booths / custom floor assemblies
  if (
    sculta?.manifest &&
    !sculta.photoWall &&
    (meta.subtype === 'free-sculta-booth' ||
      meta.kind === 'booth' ||
      sculta.aiSynthesized ||
      Boolean(sculta.referenceImageDataUrl && sculta.previewPngDataUrl))
  ) {
    const now = new Date().toISOString();
    const title = String(meta.boothTitle || node.name || sculta.manifest.name || 'AI Built Booth');
    const partsCount = sculta.manifest.parts.length;
    const clashCount = sculta.manifest.clashCount;
    return {
      version: 1,
      boothGroupId: String(meta.boothGroupId || node.id || 'booth'),
      title,
      status: 'completed',
      modelUsed: sculta.aiNote ?? null,
      referenceImageDataUrl: sculta.referenceImageDataUrl,
      referenceImageTitle: sculta.referenceImageTitle,
      previewPngDataUrl: sculta.previewPngDataUrl,
      stages: [
        {
          id: 'initial_build',
          shortLabel: 'AI CAD Build',
          title: 'Sculpted 3D CAD Assembly',
          status: 'done',
          partCount: partsCount,
          clashCount,
          detail: `${partsCount} parts · ${clashCount === 0 ? '0 clash' : `${clashCount} overlap`}`,
        },
      ],
      stagesCompleted: 1,
      totalStages: 1,
      warnings: [],
      resumeState: null,
      editHistory: [
        {
          id: 'initial',
          at: now,
          kind: 'build',
          summary: sculta.aiNote || 'Built 3D CAD booth from reference',
          partCount: partsCount,
          clashCount,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
  }

  return null;
}

/**
 * Pure helper that appends a new edit log entry to a booth's persisted process
 * (and updates preview image / timestamps cleanly without mutating the input).
 */
export function appendBoothEditEntry(
  prev: PersistedBoothProcess,
  entry: Omit<BoothEditLogEntry, 'id' | 'at'> & { id?: string; at?: string },
  opts?: {
    previewPngDataUrl?: string;
    status?: PersistedBoothProcess['status'];
    stages?: BoothStageProgressRecord[];
    stagesCompleted?: number;
    totalStages?: number;
    modelUsed?: string | null;
    warnings?: string[];
    resumeState?: PersistedBoothResumeState | null;
    designChecks?: BoothDesignCheckRecord[];
  },
): PersistedBoothProcess {
  const now = entry.at ?? new Date().toISOString();
  const nextEntry: BoothEditLogEntry = {
    id: entry.id ?? makeBoothEditId(entry.kind),
    at: now,
    kind: entry.kind,
    summary: entry.summary,
    ...(entry.details?.length ? { details: entry.details.slice(0, 12) } : {}),
    ...(typeof entry.partCount === 'number' ? { partCount: entry.partCount } : {}),
    ...(typeof entry.clashCount === 'number' ? { clashCount: entry.clashCount } : {}),
    ...(entry.modelUsed !== undefined ? { modelUsed: entry.modelUsed } : {}),
  };

  return {
    ...prev,
    ...(opts?.previewPngDataUrl ? { previewPngDataUrl: opts.previewPngDataUrl } : {}),
    ...(opts?.status ? { status: opts.status } : {}),
    ...(opts?.stages ? { stages: opts.stages.map((s) => ({ ...s })) } : {}),
    ...(typeof opts?.stagesCompleted === 'number' ? { stagesCompleted: opts.stagesCompleted } : {}),
    ...(typeof opts?.totalStages === 'number' ? { totalStages: opts.totalStages } : {}),
    ...(opts?.modelUsed !== undefined ? { modelUsed: opts.modelUsed } : {}),
    ...(opts?.warnings ? { warnings: [...opts.warnings] } : {}),
    ...(opts?.resumeState !== undefined ? { resumeState: opts.resumeState } : {}),
    ...(opts?.designChecks ? { designChecks: opts.designChecks.slice(-12) } : {}),
    editHistory: [...prev.editHistory, nextEntry].slice(-MAX_EDIT_HISTORY),
    revision: (prev.revision ?? 1) + 1,
    updatedAt: now,
  };
}

/** Counts remaining buildable stages (or 1 if only final polish remains) for a paused booth. */
export function countRemainingBoothStages(process: PersistedBoothProcess | null | undefined): number {
  if (!process?.resumeState) return 0;
  const rem = process.resumeState.stages
    .slice(process.resumeState.nextStageIndex)
    .filter((s) => !s.skipBuild).length;
  return rem > 0 ? rem : 1;
}
