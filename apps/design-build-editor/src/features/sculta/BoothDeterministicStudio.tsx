'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, MapPin, Upload } from 'lucide-react';
import { inspectBoothPlacementContext } from './booth-builder-client';
import {
  compileScultaViaApi,
  installBoothLibraryFurniture,
  installScultaFloorAssembly,
} from './compile-sculta-client';
import type { BoothLibraryFurnitureItem } from './clean-cad-booth';
import type { HybridFit } from './reconstruct-3d-client';
import type { ScultaCompiledAssemblyResult } from './sculta-templates';
import { decodeReferenceRgb } from './decode-reference-rgb';
import { verifyAndRefineDeterministicBooth } from './deterministic-booth-refiner';
import type { BoothReconstructionSpec, BoothTopologyMode } from './deterministic-booth-scene';
import type { DivineEyeEvaluation } from './divine-eye';
import { providerRequestHeaders } from '../providers/browser-provider-store';
import { extractHostWallContext } from './wall-context';
import { resizeReferenceImageFile } from './wall-image';
import { getPascalStores } from 'design-build-simplified-viewer-shell';
import { usePlacementPickStore } from '../viewer-interaction/placement-pick-store';
import { selectNodes } from '../viewer-interaction/selection-context';

const DRAFT_KEY = 'db-booth-deterministic-draft';
type FidelityModeKey = 'hybrid-1to1' | 'staged-clay' | 'clean-cad' | '1to1' | 'parametric';

type Draft = {
  photo?: { dataUrl: string; title: string };
  widthMm: number;
  depthMm: number;
  heightMm: number;
  topology?: BoothTopologyMode;
  autoScale?: boolean;
  allowCloudFallback?: boolean;
  fidelityMode?: 'auto' | FidelityModeKey;
};

const METHOD_CARDS: Array<{
  key: FidelityModeKey;
  title: string;
  shortLabel: string;
  desc: string;
  badge?: string;
  expectedEngine: string;
}> = [
  {
    key: 'hybrid-1to1',
    title: 'Hybrid 1:1 Sculta',
    shortLabel: 'Hybrid 1:1',
    desc: 'Editable CAD profiles and sculpted shells with photo comparison',
    badge: 'LATEST',
    expectedEngine: 'hybrid-sculta-1to1',
  },
  {
    key: 'staged-clay',
    title: 'Staged Clay CAD',
    shortLabel: 'Staged Clay',
    desc: '5-step pure parametric shop-drawing B-Rep',
    expectedEngine: 'staged-clay-cad',
  },
  {
    key: 'clean-cad',
    title: 'Studio PBR + Decals',
    shortLabel: 'Studio PBR',
    desc: 'Parametric B-Rep + wood PBR + flat signage',
    expectedEngine: 'hunyuan3d-to-sculta-cad',
  },
  {
    key: '1to1',
    title: '1:1 Photo Mesh',
    shortLabel: '1:1 Photo',
    desc: 'Raw Hunyuan3D UV-textured 3D paint GLB',
    expectedEngine: 'hunyuan3d-2.0-turbo',
  },
  {
    key: 'parametric',
    title: 'Fast Parametric',
    shortLabel: 'Parametric',
    desc: 'MoGe-2 point-cloud B-Rep (no Hunyuan3D)',
    expectedEngine: 'moge2-3d-vector-extractor',
  },
];

const COMPARE_MODE_KEYS: FidelityModeKey[] = ['hybrid-1to1', 'staged-clay', 'clean-cad', '1to1'];

interface CompareCardItem {
  hybridFit?: HybridFit;
  omittedCount?: number;
  needsReview?: boolean;
  mode: FidelityModeKey;
  label: string;
  ok: boolean;
  engine: string;
  engineLabel: string;
  partCount: number;
  clashCount: number;
  swapCount: number;
  elapsedMs: number;
  previewPngBase64?: string | null;
  nodeId?: string;
  error?: string;
}

const TOPOLOGY_OPTIONS: Array<{ value: BoothTopologyMode; label: string }> = [
  { value: 'auto', label: 'Auto Detect' },
  { value: 'open-island', label: 'Open Island' },
  { value: 'canopy-pavilion', label: 'Canopy Pavilion' },
  { value: 'sculpted-shell', label: 'Sculpted Shell' },
  { value: 'inline-alcove', label: 'Inline Booth' },
];

const TOPOLOGY_LABEL: Record<string, string> = {
  'open-island': 'Open Island',
  'canopy-pavilion': 'Canopy Pavilion',
  'sculpted-pavilion': 'Sculpted Pavilion',
  'sculpted-shell': 'Sculpted Shell',
  'inline-alcove': 'Inline Booth',
  'silhouette-shell': 'Silhouette Shell',
};

function readDraft(): Draft {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (!raw) return { widthMm: 4000, depthMm: 3000, heightMm: 2800, topology: 'auto', autoScale: true, allowCloudFallback: false, fidelityMode: 'hybrid-1to1' };
    const parsed = JSON.parse(raw) as Draft;
    const rawMode = parsed.fidelityMode;
    const validModes = new Set<string>(['hybrid-1to1', 'staged-clay', 'clean-cad', '1to1', 'parametric']);
    const migratedMode: FidelityModeKey =
      rawMode && validModes.has(rawMode) ? (rawMode as FidelityModeKey) : 'hybrid-1to1';
    return {
      photo: parsed.photo?.dataUrl ? parsed.photo : undefined,
      widthMm: Number(parsed.widthMm) || 4000,
      depthMm: Number(parsed.depthMm) || 3000,
      heightMm: Number(parsed.heightMm) || 2800,
      topology: parsed.topology || 'auto',
      autoScale: parsed.autoScale !== false,
      allowCloudFallback: parsed.allowCloudFallback === true,
      fidelityMode: migratedMode,
    };
  } catch {
    return { widthMm: 4000, depthMm: 3000, heightMm: 2800, topology: 'auto', autoScale: true, allowCloudFallback: false, fidelityMode: 'hybrid-1to1' };
  }
}

function writeDraft(draft: Draft) {
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Ignore quota errors; the current session can still build from memory.
  }
}

export interface BuilderCapsuleProgress {
  busy: boolean;
  source: 'cad' | 'ai';
  message: string;
  progressPct?: number;
  done?: boolean;
  error?: string | null;
}

export function BoothDeterministicStudio({
  onBuilt,
  onInvalidate,
  onRequestPickPoint,
  onProgressChange,
}: {
  onBuilt?: (result: { scultaItemIds: string[]; boothGroupId: string }) => void;
  onInvalidate?: () => void;
  onRequestPickPoint?: (autoBuildAfterPick?: boolean) => void;
  onProgressChange?: (progress: BuilderCapsuleProgress) => void;
}) {
  const pickedBoothPoint = usePlacementPickStore((s) => s.pickedBoothPoint);
  const pendingBoothAutoBuild = usePlacementPickStore((s) => s.pendingBoothAutoBuild);
  const consumePendingBoothAutoBuild = usePlacementPickStore((s) => s.consumePendingBoothAutoBuild);
  const clearBoothPoint = usePlacementPickStore((s) => s.clearBoothPoint);
  const boothResetVersion = usePlacementPickStore((s) => s.boothResetVersion);
  const deterministicDraftPhoto = usePlacementPickStore((s) => s.deterministicDraftPhoto);
  const initial = readDraft();
  const [photo, setPhoto] = useState<{ dataUrl: string; title: string } | undefined>(initial.photo);
  const [widthMm, setWidthMm] = useState(initial.widthMm);
  const [depthMm, setDepthMm] = useState(initial.depthMm);
  const [heightMm, setHeightMm] = useState(initial.heightMm);
  const [topology, setTopology] = useState<BoothTopologyMode>(initial.topology ?? 'auto');
  const [autoScale, setAutoScale] = useState<boolean>(initial.autoScale !== false);
  const [allowCloudFallback, setAllowCloudFallback] = useState<boolean>(initial.allowCloudFallback === true);
  const [fidelityMode, setFidelityMode] = useState<FidelityModeKey>(
    initial.fidelityMode && initial.fidelityMode !== 'auto' ? initial.fidelityMode : 'hybrid-1to1',
  );
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const [lastRunSummary, setLastRunSummary] = useState<{
    requestedMode: FidelityModeKey;
    requestedTitle: string;
    actualEngine: string;
    actualLabel: string;
    partCount: number;
    clashCount: number;
    swapCount: number;
    fellBack: boolean;
    hybridFit?: HybridFit | null;
  } | null>(null);
  const [compareResults, setCompareResults] = useState<CompareCardItem[]>([]);
  const pendingCompareRef = useRef(false);
  const [scorecard, setScorecard] = useState<{
    topology: string;
    partCount: number;
    clashCount: number;
    evaluation: DivineEyeEvaluation;
    refined: boolean;
    pipelineEngine?: {
      blueprintEngine?: string;
      blueprintModel?: string;
      metric3DEngine?: string;
      measuredPartCount?: number;
      totalModules?: number;
    };
    sizeMm?: { W: number; D: number; H: number };
  } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const resetSeen = useRef(boothResetVersion);
  const anchor = useMemo(() => inspectBoothPlacementContext(pickedBoothPoint), [pickedBoothPoint]);
  const hasExactAnchor = anchor.mode === 'picked-point' || anchor.mode === 'selected-wall';

  useEffect(() => {
    return () => {
      abort.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!deterministicDraftPhoto) return;
    setPhoto(deterministicDraftPhoto);
    setNotes([]);
    setError('');
    usePlacementPickStore.getState().consumeDeterministicDraftPhoto();
  }, [deterministicDraftPhoto]);

  useEffect(() => {
    writeDraft({ photo, widthMm, depthMm, heightMm, topology, autoScale, allowCloudFallback, fidelityMode });
  }, [photo, widthMm, depthMm, heightMm, topology, autoScale, allowCloudFallback, fidelityMode]);

  useEffect(() => {
    if (boothResetVersion === resetSeen.current) return;
    resetSeen.current = boothResetVersion;
    abort.current?.abort();
    setBusy(false);
    setStatus('');
    setError('');
    setNotes([]);
    setScorecard(null);
    setLastRunSummary(null);
    setCompareResults([]);
    pendingCompareRef.current = false;
    setPhoto(undefined);
    setWidthMm(4000);
    setDepthMm(3000);
    setHeightMm(2800);
    setTopology('auto');
    setAutoScale(true);
    setFidelityMode('hybrid-1to1');
    setAllowCloudFallback(false);
    try {
      sessionStorage.removeItem(DRAFT_KEY);
    } catch {
      // Ignore storage access errors.
    }
  }, [boothResetVersion]);

  useEffect(() => {
    if (pendingBoothAutoBuild && pickedBoothPoint && photo && !busy) {
      consumePendingBoothAutoBuild();
      if (pendingCompareRef.current) {
        pendingCompareRef.current = false;
        void compareAll(true);
      } else {
        void build(true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingBoothAutoBuild, pickedBoothPoint]);

  async function read(image?: File) {
    if (!image) return;
    setError('');
    try {
      const resized = await resizeReferenceImageFile(image, 1600, 0.9);
      setPhoto(resized);
      setNotes([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read the selected image.');
    }
  }

  async function build(skipPointPrompt = false) {
    if (!photo || busy) return;
    if (!skipPointPrompt && anchor.mode === 'open-floor' && onRequestPickPoint) {
      onRequestPickPoint(true);
      return;
    }
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    const updateProgress = (message: string, progressPct?: number) => {
      setStatus(message);
      onProgressChange?.({ busy: true, source: 'cad', message, progressPct, done: false, error: null });
    };

    setBusy(true);
    setError('');
    setScorecard(null);
    setLastRunSummary(null);
    updateProgress(`Running ${METHOD_CARDS.find((c) => c.key === fidelityMode)?.title ?? fidelityMode}…`, 6);
    try {
      const rgb = await decodeReferenceRgb(photo.dataUrl);
      let aiHeaders: Record<string, string> = {};
      if (allowCloudFallback) {
        try {
          aiHeaders = providerRequestHeaders('extraction');
        } catch {
          aiHeaders = {};
        }
      }
      const res = await fetch('/api/models/sculta/deterministic', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', ...aiHeaders },
        body: JSON.stringify({
          mode: 'booth',
          stream: true,
          referenceImageDataUrl: photo.dataUrl,
          rgb,
          booth: { widthMm, depthMm, heightMm },
          topology,
          autoScale,
          allowCloudFallback,
          fidelityMode,
          previewOnly: true,
        }),
      });
      const contentType = res.headers.get('content-type') || '';
      let data: Record<string, any> | null = null;
      if (contentType.includes('application/x-ndjson') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            const ev = JSON.parse(trimmed) as {
              type?: string;
              message?: string;
              progressPct?: number;
              payload?: Record<string, any>;
              error?: string;
            };
            if (ev.type === 'status' && ev.message) {
              updateProgress(ev.message, ev.progressPct);
            } else if (ev.type === 'result' && ev.payload) {
              data = ev.payload;
            } else if (ev.type === 'error') {
              throw new Error(ev.error || 'Could not recover booth geometry.');
            }
          }
        }
        if (buf.trim()) {
          const ev = JSON.parse(buf.trim()) as {
            type?: string;
            payload?: Record<string, any>;
            error?: string;
          };
          if (ev.type === 'result' && ev.payload) data = ev.payload;
          else if (ev.type === 'error') throw new Error(ev.error || 'Could not recover booth geometry.');
        }
      } else {
        data = await res.json().catch(() => null);
      }
      if (!res.ok || !data?.ok || typeof data.script !== 'string') {
        throw new Error(data?.error || 'Could not recover a closed booth outline.');
      }
      if (controller.signal.aborted) return;
      if (autoScale && data.params) {
        if (Number.isFinite(data.params.W)) setWidthMm(Math.round(data.params.W));
        if (Number.isFinite(data.params.D)) setDepthMm(Math.round(data.params.D));
        if (Number.isFinite(data.params.H)) setHeightMm(Math.round(data.params.H));
      }
      const initialNotes = Array.isArray(data.notes) ? (data.notes as string[]) : [];
      setNotes(initialNotes);

      let chosenScript = data.script as string;
      let chosenSpec = data.sceneSpec as BoothReconstructionSpec | undefined;
      const pipelineEngine = data.pipelineEngine as
        | {
            blueprintEngine?: string;
            blueprintModel?: string;
            metric3DEngine?: string;
            measuredPartCount?: number;
            totalModules?: number;
          }
        | undefined;
      const hasNeural3d = typeof data.neural3dGlbBase64 === 'string' && data.neural3dGlbBase64.length > 64;
      const precompiledAssembly = data.precompiledAssembly as ScultaCompiledAssemblyResult | undefined;
      let evalResult: DivineEyeEvaluation | null = null;
      let wasRefined = false;

      if (chosenSpec && chosenSpec.topology !== 'silhouette-shell' && !hasNeural3d && !precompiledAssembly) {
        updateProgress('Compiling parametric CAD…', 88);
        const previewCompiled = await compileScultaViaApi({
          assemblyId: `det_preview_${Date.now().toString(36)}`,
          name: 'CAD Accuracy Preview',
          category: 'booth',
          script: chosenScript,
          includeStep: false,
          includeSvg: false,
          includePng: false,
        }).catch(() => null);

        if (previewCompiled?.ok && previewCompiled.glbBase64 && !controller.signal.aborted) {
          updateProgress('Verifying via Divine Eye…', 93);
          const refined = await verifyAndRefineDeterministicBooth({
            referenceImageDataUrl: photo.dataUrl,
            rgbPayload: rgb,
            size: {
              widthMm: Number(data.params?.W) || widthMm,
              depthMm: Number(data.params?.D) || depthMm,
              heightMm: Number(data.params?.H) || heightMm,
            },
            topology,
            initialScript: chosenScript,
            initialSceneSpec: chosenSpec,
            initialGlbBase64: previewCompiled.glbBase64,
            initialNotes,
            // CRITICAL: never re-run Ollama/MoGe-2 mutation retries on Vision-CAD builds!
            skipRefinementMutations: Boolean(pipelineEngine?.blueprintEngine),
            signal: controller.signal,
            onStatus: (m) => updateProgress(m, 95),
          });
          if (!pipelineEngine?.blueprintEngine) {
            chosenScript = refined.script;
            chosenSpec = refined.sceneSpec;
            wasRefined = refined.refined;
            setNotes(refined.notes);
          }
          evalResult = refined.evaluation;
        }
      }

      if (controller.signal.aborted) return;
      updateProgress('Installing booth components…', 97);
      const liveAnchor = inspectBoothPlacementContext(usePlacementPickStore.getState().pickedBoothPoint);
      const name = photo.title.replace(/\.[^.]+$/, '') || 'Deterministic Booth';
      let position: [number, number, number] = [liveAnchor.centerM[0], 0, liveAnchor.centerM[1]];
      let rotationY = 0;
      if (liveAnchor.mode === 'selected-wall' && liveAnchor.selectedWallId) {
        const side = liveAnchor.selectedWallSide ?? 'front';
        const sceneNodes = getPascalStores().useScene.getState().nodes as unknown as Record<string, Record<string, unknown>>;
        const wallGeom = extractHostWallContext(liveAnchor.selectedWallId, sceneNodes, side);
        if (wallGeom) {
          const sgn = side === 'back' ? -1 : 1;
          const distFromWallCenter = wallGeom.halfThicknessM + depthMm / 2000 + 0.006;
          position = [
            Number((wallGeom.midX + wallGeom.nx * distFromWallCenter * sgn).toFixed(4)),
            0,
            Number((wallGeom.midZ + wallGeom.nz * distFromWallCenter * sgn).toFixed(4)),
          ];
          rotationY = Number((sgn === 1 ? -wallGeom.angle : -wallGeom.angle + Math.PI).toFixed(5));
        }
      }
      const overrideGlbBase64 = hasNeural3d ? (data.neural3dGlbBase64 as string) : undefined;
      const overridePreviewPngBase64 =
        hasNeural3d && typeof data.neural3dPreviewPngBase64 === 'string'
          ? (data.neural3dPreviewPngBase64 as string)
          : undefined;
      const overrideOverallMm: [number, number, number] | undefined =
        hasNeural3d && data.params
          ? [Number(data.params.W), Number(data.params.D), Number(data.params.H)]
          : undefined;
      const stageLog = Array.isArray(data.stageLog)
        ? (data.stageLog as Array<{
            stage: string;
            label: string;
            partCount: number;
            clashCount: number;
            verified: boolean;
            note?: string;
          }>)
        : undefined;
      let installed = null;
      try {
        installed = await installScultaFloorAssembly({
          script: chosenScript,
          name,
          kind: 'booth',
          subtype: 'free-sculta-booth',
          category: 'booth',
          position,
          rotationY,
          referenceImageDataUrl: photo.dataUrl,
          referenceImageTitle: photo.title,
          overrideGlbBase64,
          overridePreviewPngBase64,
          overrideOverallMm,
          precompiled: precompiledAssembly,
          stageLog,
          engineLabel: pipelineEngine?.blueprintModel,
          onInvalidate,
        });
      } catch (first) {
        if (precompiledAssembly || typeof data.scriptWithoutOpenings !== 'string' || data.scriptWithoutOpenings === chosenScript) throw first;
        setNotes((prev) => [...prev, 'Opening cuts were unstable, so the front shell was built closed.']);
        installed = await installScultaFloorAssembly({
          script: data.scriptWithoutOpenings,
          name,
          kind: 'booth',
          subtype: 'free-sculta-booth',
          category: 'booth',
          position,
          rotationY,
          referenceImageDataUrl: photo.dataUrl,
          referenceImageTitle: photo.title,
          overrideGlbBase64,
          overridePreviewPngBase64,
          overrideOverallMm,
          stageLog,
          engineLabel: pipelineEngine?.blueprintModel,
          onInvalidate,
        });
      }
      if (!installed) throw new Error('The floor is unavailable. Pick a placement spot and try again.');
      const libraryItems = Array.isArray(data.libraryFurniture)
        ? (data.libraryFurniture as BoothLibraryFurnitureItem[])
        : [];
      const isCleanCad =
        pipelineEngine?.blueprintEngine === 'hybrid-sculta-1to1' ||
        pipelineEngine?.blueprintEngine === 'hunyuan3d-to-sculta-cad' ||
        pipelineEngine?.blueprintEngine === 'staged-clay-cad';
      const libraryIds =
        (isCleanCad || !hasNeural3d) && libraryItems.length > 0
          ? installBoothLibraryFurniture({
              boothGroupId: installed.nodeId,
              boothPosition: position,
              boothRotationY: rotationY,
              floorHeightMm: chosenSpec?.floorSlabHeightMm ?? 90,
              items: libraryItems,
              onInvalidate,
            })
          : [];
      const physicalPartCount =
        installed.compiled.manifest.instances?.length ||
        installed.compiled.manifest.parts.reduce((sum, p) => sum + (p.qty ?? 1), 0);
      if (evalResult && chosenSpec) {
        setScorecard({
          topology: chosenSpec.topology,
          partCount: physicalPartCount,
          clashCount: installed.compiled.manifest.clashCount,
          evaluation: evalResult,
          refined: wasRefined,
          pipelineEngine,
          sizeMm: chosenSpec.sizeMm,
        });
      }
      const reqCard = METHOD_CARDS.find((c) => c.key === fidelityMode);
      const actualEngine = pipelineEngine?.blueprintEngine ?? 'heuristic';
      const actualLabel = pipelineEngine?.blueprintModel ?? actualEngine;
      const hybridFit =
        data.hybridFit && typeof data.hybridFit === 'object' && data.hybridFit.ok === true
          ? (data.hybridFit as HybridFit)
          : null;
      setLastRunSummary({
        requestedMode: fidelityMode,
        requestedTitle: reqCard?.title ?? fidelityMode,
        actualEngine,
        actualLabel,
        partCount: physicalPartCount,
        clashCount: installed.compiled.manifest.clashCount,
        swapCount: libraryIds.length,
        fellBack: Boolean(reqCard && actualEngine !== reqCard.expectedEngine),
        hybridFit,
      });
      const dimsLabel = chosenSpec
        ? ` · ${(chosenSpec.sizeMm.W / 1000).toFixed(1)}×${(chosenSpec.sizeMm.D / 1000).toFixed(1)}×${(chosenSpec.sizeMm.H / 1000).toFixed(1)} m`
        : '';
      const furnLabel = libraryIds.length > 0 ? ` + ${libraryIds.length} furniture` : '';
      onProgressChange?.({
        busy: false,
        source: 'cad',
        message: hasNeural3d
          ? `Built 1:1 3D Booth${dimsLabel}`
          : `Built ${physicalPartCount} parts${furnLabel} · ${installed.compiled.manifest.clashCount} clash${dimsLabel}`,
        progressPct: 100,
        done: true,
        error: null,
      });
      clearBoothPoint();
      selectNodes([installed.nodeId]);
      onBuilt?.({ scultaItemIds: [installed.nodeId, ...libraryIds], boothGroupId: installed.nodeId });
    } catch (e) {
      if (!controller.signal.aborted) {
        const msg = e instanceof Error ? e.message : 'Build failed.';
        setError(msg);
        onProgressChange?.({ busy: false, source: 'cad', message: msg, done: false, error: msg });
      }
    } finally {
      if (abort.current === controller) abort.current = null;
      if (!controller.signal.aborted) {
        setBusy(false);
        setStatus('');
      }
    }
  }

  async function compareAll(skipPointPrompt = false) {
    if (!photo || busy) return;
    if (!skipPointPrompt && anchor.mode === 'open-floor' && onRequestPickPoint) {
      pendingCompareRef.current = true;
      onRequestPickPoint(true);
      return;
    }
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    const updateProgress = (message: string, progressPct?: number) => {
      setStatus(message);
      onProgressChange?.({ busy: true, source: 'cad', message, progressPct, done: false, error: null });
    };

    setBusy(true);
    setError('');
    setScorecard(null);
    setLastRunSummary(null);
    setCompareResults([]);
    updateProgress('Preparing 4-way side-by-side comparison…', 5);
    try {
      const rgb = await decodeReferenceRgb(photo.dataUrl);
      let aiHeaders: Record<string, string> = {};
      if (allowCloudFallback) {
        try {
          aiHeaders = providerRequestHeaders('extraction');
        } catch {
          aiHeaders = {};
        }
      }
      const res = await fetch('/api/models/sculta/deterministic', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', ...aiHeaders },
        body: JSON.stringify({
          mode: 'booth',
          stream: true,
          referenceImageDataUrl: photo.dataUrl,
          rgb,
          booth: { widthMm, depthMm, heightMm },
          topology,
          autoScale,
          allowCloudFallback,
          compareModes: COMPARE_MODE_KEYS,
          previewOnly: true,
        }),
      });
      const contentType = res.headers.get('content-type') || '';
      let data: Record<string, any> | null = null;
      if (contentType.includes('application/x-ndjson') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            const ev = JSON.parse(trimmed) as {
              type?: string;
              message?: string;
              progressPct?: number;
              payload?: Record<string, any>;
              error?: string;
            };
            if (ev.type === 'status' && ev.message) updateProgress(ev.message, ev.progressPct);
            else if (ev.type === 'result' && ev.payload) data = ev.payload;
            else if (ev.type === 'error') throw new Error(ev.error || 'Comparison failed.');
          }
        }
        if (buf.trim()) {
          const ev = JSON.parse(buf.trim()) as { type?: string; payload?: Record<string, any>; error?: string };
          if (ev.type === 'result' && ev.payload) data = ev.payload;
          else if (ev.type === 'error') throw new Error(ev.error || 'Comparison failed.');
        }
      } else {
        data = await res.json().catch(() => null);
      }
      if (!res.ok || !data?.ok || !Array.isArray(data.compareResults)) {
        throw new Error(data?.error || 'Could not run side-by-side comparison.');
      }
      if (controller.signal.aborted) return;

      const liveAnchor = inspectBoothPlacementContext(usePlacementPickStore.getState().pickedBoothPoint);
      const baseTitle = photo.title.replace(/\.[^.]+$/, '') || 'Booth';
      const overallW = Number(data.overallMm?.W) || widthMm;
      const spacingM = Math.max(overallW / 1000 + 1.8, 5.5);
      const allIds: string[] = [];
      const cardResults: CompareCardItem[] = [];
      let slotIdx = 0;

      for (const raw of data.compareResults as Array<Record<string, any>>) {
        const mKey = raw.mode as FidelityModeKey;
        const cardMeta = METHOD_CARDS.find((c) => c.key === mKey);
        const item: CompareCardItem = {
          mode: mKey,
          hybridFit: raw.payload?.hybridFit?.ok ? raw.payload.hybridFit : undefined,
          omittedCount: raw.payload?.omittedPartIds?.length,
          needsReview: raw.payload?.pipelineEngine?.verified === false,
          label: String(raw.label || cardMeta?.title || mKey),
          ok: Boolean(raw.ok),
          engine: String(raw.engine || 'error'),
          engineLabel: String(raw.engineLabel || 'Failed'),
          partCount: Number(raw.partCount || 0),
          clashCount: Number(raw.clashCount || 0),
          swapCount: Number(raw.swapCount || 0),
          elapsedMs: Number(raw.elapsedMs || 0),
          previewPngBase64: typeof raw.previewPngBase64 === 'string' ? raw.previewPngBase64 : null,
          error: typeof raw.error === 'string' ? raw.error : undefined,
        };
        if (raw.ok && raw.payload && typeof raw.payload.script === 'string') {
          const pl = raw.payload as Record<string, any>;
          const offsetX = (slotIdx - 1.5) * spacingM;
          const pos: [number, number, number] = [
            Number((liveAnchor.centerM[0] + offsetX).toFixed(4)),
            0,
            Number(liveAnchor.centerM[1].toFixed(4)),
          ];
          slotIdx++;
          const hasNeural3d = typeof pl.neural3dGlbBase64 === 'string' && pl.neural3dGlbBase64.length > 64;
          const precompiled = pl.precompiledAssembly as ScultaCompiledAssemblyResult | undefined;
          const pe = pl.pipelineEngine as { blueprintEngine?: string; blueprintModel?: string } | undefined;
          const chosenSpec = pl.sceneSpec as BoothReconstructionSpec | undefined;
          try {
            const installed = await installScultaFloorAssembly({
              script: pl.script,
              name: `[${cardMeta?.shortLabel ?? item.label}] ${baseTitle}`,
              kind: 'booth',
              subtype: 'free-sculta-booth',
              category: 'booth',
              position: pos,
              rotationY: 0,
              referenceImageDataUrl: photo.dataUrl,
              referenceImageTitle: photo.title,
              overrideGlbBase64: hasNeural3d ? pl.neural3dGlbBase64 : undefined,
              overridePreviewPngBase64: hasNeural3d ? pl.neural3dPreviewPngBase64 : undefined,
              overrideOverallMm:
                hasNeural3d && pl.params
                  ? [Number(pl.params.W), Number(pl.params.D), Number(pl.params.H)]
                  : undefined,
              precompiled,
              stageLog: Array.isArray(pl.stageLog) ? pl.stageLog : undefined,
              engineLabel: pe?.blueprintModel,
              onInvalidate,
            });
            if (installed) {
              item.nodeId = installed.nodeId;
              allIds.push(installed.nodeId);
              const libItems = Array.isArray(pl.libraryFurniture)
                ? (pl.libraryFurniture as BoothLibraryFurnitureItem[])
                : [];
              const isSwappable =
                pe?.blueprintEngine === 'hybrid-sculta-1to1' ||
                pe?.blueprintEngine === 'hunyuan3d-to-sculta-cad' ||
                pe?.blueprintEngine === 'staged-clay-cad';
              if (isSwappable && libItems.length > 0) {
                const furnIds = installBoothLibraryFurniture({
                  boothGroupId: installed.nodeId,
                  boothPosition: pos,
                  boothRotationY: 0,
                  floorHeightMm: chosenSpec?.floorSlabHeightMm ?? 90,
                  items: libItems,
                  onInvalidate,
                });
                allIds.push(...furnIds);
                item.swapCount = furnIds.length;
              }
            }
          } catch (installErr) {
            item.ok = false;
            item.error = installErr instanceof Error ? installErr.message : 'Install failed';
          }
        }
        cardResults.push(item);
      }

      setCompareResults(cardResults);
      const okCount = cardResults.filter((c) => c.ok && c.nodeId).length;
      setNotes([`Installed ${okCount}/${cardResults.length} methods side-by-side on the floor. Click any card below to select.`]);
      onProgressChange?.({
        busy: false,
        source: 'cad',
        message: `Compared ${okCount}/${cardResults.length} methods side-by-side`,
        progressPct: 100,
        done: true,
        error: null,
      });
      clearBoothPoint();
      if (allIds.length > 0) {
        selectNodes([allIds[0]!]);
        onBuilt?.({ scultaItemIds: allIds, boothGroupId: allIds[0]! });
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        const msg = e instanceof Error ? e.message : 'Comparison failed.';
        setError(msg);
        onProgressChange?.({ busy: false, source: 'cad', message: msg, done: false, error: msg });
      }
    } finally {
      if (abort.current === controller) abort.current = null;
      if (!controller.signal.aborted) {
        setBusy(false);
        setStatus('');
      }
    }
  }

  return (
    <section aria-label="Booth Deterministic Builder" style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '6px 8px',
          borderRadius: 7,
          background: hasExactAnchor ? 'rgba(15,118,110,0.09)' : 'rgba(59,130,246,0.08)',
          border: `1px solid ${hasExactAnchor ? 'rgba(15,118,110,0.24)' : 'rgba(59,130,246,0.24)'}`,
          fontSize: 10.5,
          color: hasExactAnchor ? '#0f766e' : '#1d4ed8',
          fontWeight: 600,
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
          <MapPin size={12} style={{ flexShrink: 0 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{anchor.label}</span>
        </span>
        {onRequestPickPoint && (
          <button
            type="button"
            className="db-wall-chip"
            disabled={busy}
            onClick={() => onRequestPickPoint(false)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, fontWeight: 600, padding: '3px 7px' }}
          >
            <Crosshair size={11} />
            {hasExactAnchor ? 'Repick' : 'Pick Spot'}
          </button>
        )}
      </div>
      <p style={{ margin: 0, fontSize: 11, color: '#475569', lineHeight: 1.4 }}>
        Surveys architectural parts with local Vision, measures real 3D geometry &amp; colors via MoGe-2 + SAM 2.1, then
        constraint-solves clash-free Sculta CAD.
      </p>
      <input
        hidden
        ref={file}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={(e) => {
          void read(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <button
        type="button"
        disabled={busy}
        onClick={() => file.current?.click()}
        style={{
          width: '100%',
          padding: '12px 10px',
          borderRadius: 8,
          border: '1.5px dashed #cbd5e1',
          background: '#f8fafc',
          color: '#334155',
          cursor: 'pointer',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 4,
          fontSize: 11,
          fontWeight: 600,
        }}
      >
        {photo ? (
          <img src={photo.dataUrl} alt={photo.title} style={{ width: '100%', maxHeight: 140, objectFit: 'contain' }} />
        ) : (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#1d4ed8' }}>
            <Upload size={14} /> Upload booth photo
          </span>
        )}
        <span style={{ fontSize: 10, fontWeight: 400, color: '#64748b' }}>
          Leave a little background around the booth so the outline can close.
        </span>
      </button>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div style={{ fontSize: 10.5, color: '#334155', fontWeight: 700 }}>Method / Pipeline</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 4 }}>
          {METHOD_CARDS.map((card) => {
            const active = fidelityMode === card.key;
            return (
              <button
                key={card.key}
                type="button"
                disabled={busy}
                onClick={() => setFidelityMode(card.key)}
                style={{
                  textAlign: 'left',
                  padding: '6px 8px',
                  borderRadius: 7,
                  border: active ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                  background: active ? 'rgba(37,99,235,0.07)' : '#fff',
                  cursor: busy ? 'default' : 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 1.5,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: active ? '#1d4ed8' : '#0f172a' }}>
                    {card.title}
                  </span>
                  {card.badge && (
                    <span
                      style={{
                        fontSize: 8.5,
                        fontWeight: 800,
                        letterSpacing: 0.4,
                        padding: '1px 5px',
                        borderRadius: 999,
                        background: '#0f766e',
                        color: '#fff',
                      }}
                    >
                      {card.badge}
                    </span>
                  )}
                </div>
                <span style={{ fontSize: 9.5, color: '#64748b', lineHeight: 1.25 }}>{card.desc}</span>
              </button>
            );
          })}
        </div>
      </div>
      <label style={{ fontSize: 10.5, color: '#334155', fontWeight: 600 }}>
        Layout / Topology
        <select
          aria-label="Layout Topology"
          value={topology}
          disabled={busy}
          onChange={(e) => setTopology(e.target.value as BoothTopologyMode)}
          style={{
            width: '100%',
            marginTop: 3,
            fontSize: 11,
            padding: '5px 6px',
            borderRadius: 6,
            border: '1px solid #cbd5e1',
            background: '#fff',
          }}
        >
          {TOPOLOGY_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, color: '#334155', fontWeight: 600 }}>
        <input
          type="checkbox"
          checked={autoScale}
          disabled={busy}
          onChange={(e) => setAutoScale(e.target.checked)}
        />
        Auto scale from 3D (MoGe-2 + blueprint)
      </label>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: '#475569', fontWeight: 500 }}>
        <input
          type="checkbox"
          checked={allowCloudFallback}
          disabled={busy}
          onChange={(e) => setAllowCloudFallback(e.target.checked)}
        />
        Allow cloud AI fallback if local GPU worker is offline
      </label>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6, opacity: autoScale ? 0.65 : 1 }}>
        {(
          [
            ['Width', widthMm, setWidthMm, 1600, 16000],
            ['Depth', depthMm, setDepthMm, 1400, 14000],
            ['Height', heightMm, setHeightMm, 2200, 6500],
          ] as const
        ).map(([label, value, setValue, min, max]) => (
          <label key={label} style={{ fontSize: 10.5, color: '#334155', fontWeight: 600 }}>
            {label} mm
            <input
              type="number"
              min={min}
              max={max}
              step={50}
              value={value}
              disabled={busy}
              onChange={(e) => setValue(Number(e.target.value))}
              style={{ width: '100%', marginTop: 3, fontSize: 11, padding: '5px 6px', borderRadius: 6, border: '1px solid #cbd5e1' }}
            />
          </label>
        ))}
      </div>
      {scorecard && (
        <div
          aria-label="Divine Eye CAD Accuracy Scorecard"
          style={{
            padding: '8px 9px',
            borderRadius: 8,
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            fontSize: 10.5,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontWeight: 700, color: '#0f172a' }}>
              {TOPOLOGY_LABEL[scorecard.topology] ?? scorecard.topology} · {scorecard.partCount} parts ·{' '}
              <span style={{ color: scorecard.clashCount === 0 ? '#0f766e' : '#b91c1c' }}>
                {scorecard.clashCount === 0 ? 'Clash-Free' : `${scorecard.clashCount} clash`}
              </span>
            </span>
            <span
              style={{
                fontWeight: 700,
                padding: '1px 6px',
                borderRadius: 999,
                background:
                  scorecard.evaluation.overallScore >= 72
                    ? 'rgba(16,185,129,0.14)'
                    : 'rgba(245,158,11,0.14)',
                color: scorecard.evaluation.overallScore >= 72 ? '#047857' : '#b45309',
              }}
            >
              {Math.round(scorecard.evaluation.overallScore)}/100
              {scorecard.refined ? ' · Refined' : ''}
            </span>
          </div>
          {scorecard.pipelineEngine && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, fontSize: 9.5 }}>
              {scorecard.pipelineEngine.blueprintModel && (
                <span style={{ padding: '1px 5px', borderRadius: 4, background: 'rgba(59,130,246,0.1)', color: '#1d4ed8', fontWeight: 600 }}>
                  {scorecard.pipelineEngine.blueprintModel}
                </span>
              )}
              {scorecard.pipelineEngine.metric3DEngine === 'moge2+sam2.1' && (
                <span style={{ padding: '1px 5px', borderRadius: 4, background: 'rgba(15,118,110,0.12)', color: '#0f766e', fontWeight: 600 }}>
                  MoGe-2 + SAM 2.1 ({scorecard.pipelineEngine.measuredPartCount}/{scorecard.pipelineEngine.totalModules})
                </span>
              )}
              {scorecard.sizeMm && (
                <span style={{ padding: '1px 5px', borderRadius: 4, background: '#e2e8f0', color: '#334155', fontWeight: 600 }}>
                  {scorecard.sizeMm.W}×{scorecard.sizeMm.D}×{scorecard.sizeMm.H} mm
                </span>
              )}
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4, textAlign: 'center', fontSize: 9.5 }}>
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 5, padding: '3px 2px' }}>
              <div style={{ color: '#64748b' }}>Silhouette</div>
              <div style={{ fontWeight: 700 }}>{Math.round(scorecard.evaluation.silhouetteIoU * 100)}%</div>
            </div>
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 5, padding: '3px 2px' }}>
              <div style={{ color: '#64748b' }}>Structure</div>
              <div style={{ fontWeight: 700 }}>{Math.round(scorecard.evaluation.hogObjectness * 100)}%</div>
            </div>
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 5, padding: '3px 2px' }}>
              <div style={{ color: '#64748b' }}>Color/Bands</div>
              <div style={{ fontWeight: 700 }}>{Math.round(scorecard.evaluation.interiorScore * 100)}%</div>
            </div>
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 5, padding: '3px 2px' }}>
              <div style={{ color: '#64748b' }}>3D Volume</div>
              <div style={{ fontWeight: 700, color: scorecard.evaluation.orbitNonDegenerate ? '#0f766e' : '#b91c1c' }}>
                {scorecard.evaluation.orbitNonDegenerate ? 'Pass' : 'Flat'}
              </div>
            </div>
          </div>
        </div>
      )}
      {lastRunSummary && (
        <div
          aria-label="Actual Executed Engine Summary"
          style={{
            padding: '7px 8px',
            borderRadius: 7,
            background: lastRunSummary.fellBack ? 'rgba(245,158,11,0.10)' : 'rgba(15,118,110,0.08)',
            border: `1px solid ${lastRunSummary.fellBack ? 'rgba(245,158,11,0.35)' : 'rgba(15,118,110,0.28)'}`,
            fontSize: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontWeight: 700, color: lastRunSummary.fellBack ? '#b45309' : '#0f766e' }}>
              {lastRunSummary.fellBack ? 'Fallback Used' : 'Executed'} · {lastRunSummary.actualEngine}
            </span>
            <span style={{ color: '#475569', fontWeight: 600 }}>
              {lastRunSummary.partCount}p · {lastRunSummary.clashCount}c · {lastRunSummary.swapCount} swap
            </span>
          </div>
          <div style={{ color: '#475569' }}>
            Requested: <b>{lastRunSummary.requestedTitle}</b> → Ran: <b>{lastRunSummary.actualLabel}</b>
          </div>
          {lastRunSummary.hybridFit && (
            <div style={{ color: '#0f766e', fontWeight: 600 }}>
              Structural fit {Math.round(lastRunSummary.hybridFit.score * 100)}% · Silhouette overlap{' '}
              {Math.round(lastRunSummary.hybridFit.silhouetteIoU * 100)}% · Edge{' '}
              {lastRunSummary.hybridFit.edgeErrorPx.toFixed(1)} px
              {lastRunSummary.hybridFit.openingCount > 0
                ? ` · ${Math.round((1 - lastRunSummary.hybridFit.blockedOpeningFraction) * 100)}% of estimated opening area clear`
                : ''}
            </div>
          )}
        </div>
      )}
      {compareResults.length > 0 && (
        <div
          aria-label="Side-by-Side Comparison Grid"
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 6,
          }}
        >
          {compareResults.map((c) => (
            <button
              key={c.mode}
              type="button"
              disabled={!c.nodeId}
              onClick={() => {
                if (c.nodeId) selectNodes([c.nodeId]);
              }}
              style={{
                textAlign: 'left',
                padding: 5,
                borderRadius: 7,
                border: c.ok ? '1px solid #cbd5e1' : '1px solid #fca5a5',
                background: '#fff',
                cursor: c.nodeId ? 'pointer' : 'default',
                display: 'flex',
                flexDirection: 'column',
                gap: 3,
              }}
            >
              {c.previewPngBase64 ? (
                <img
                  src={`data:image/png;base64,${c.previewPngBase64}`}
                  alt={c.label}
                  style={{ width: '100%', height: 78, objectFit: 'contain', background: '#f8fafc', borderRadius: 4 }}
                />
              ) : (
                <div
                  style={{
                    width: '100%',
                    height: 78,
                    borderRadius: 4,
                    background: '#f1f5f9',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 9.5,
                    color: '#64748b',
                    padding: 4,
                    textAlign: 'center',
                  }}
                >
                  {c.error || 'No preview'}
                </div>
              )}
              <div style={{ fontSize: 10, fontWeight: 700, color: '#0f172a' }}>{c.label}</div>
              <div style={{ fontSize: 9, color: c.ok ? '#0f766e' : '#b91c1c', fontWeight: 600 }}>
                {c.engine} · {(c.elapsedMs / 1000).toFixed(1)}s
              </div>
              <div style={{ fontSize: 9, color: '#475569' }}>
                {c.partCount}p · {c.clashCount}c · {c.swapCount} swap
              </div>
              {c.hybridFit && <small>{Math.round(c.hybridFit.silhouetteIoU * 100)}% overlap · {c.hybridFit.edgeErrorPx.toFixed(1)} px edge error</small>}
              {!!c.omittedCount && <small style={{ color: '#92400e' }}>{c.omittedCount} omitted during repair</small>}
              {c.needsReview && <small style={{ color: '#92400e' }}>Assembly needs review</small>}
            </button>
          ))}
        </div>
      )}
      {notes.length > 0 && (
        <small style={{ color: '#475569', lineHeight: 1.35 }}>{notes.join(' ')}</small>
      )}
      {error && (
        <p role="alert" style={{ margin: 0, fontSize: 11, color: '#b91c1c' }}>
          {error}
        </p>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="db-btn"
            disabled={!photo || busy}
            onClick={() => void build()}
            style={{ fontWeight: 700, flex: 1 }}
          >
            {status || `Build ${METHOD_CARDS.find((c) => c.key === fidelityMode)?.shortLabel ?? 'Booth'}`}
          </button>
          {busy && (
            <button
              type="button"
              className="db-wall-chip"
              onClick={() => {
                abort.current?.abort();
                setBusy(false);
                setStatus('');
                onProgressChange?.({ busy: false, source: 'cad', message: 'Canceled', done: false, error: null });
              }}
            >
              Cancel
            </button>
          )}
        </div>
        <button
          type="button"
          className="db-wall-chip"
          disabled={!photo || busy}
          onClick={() => void compareAll()}
          style={{ width: '100%', fontWeight: 700, fontSize: 11, padding: '6px 8px', justifyContent: 'center' }}
        >
          Compare 4 Side-by-Side
        </button>
      </div>
    </section>
  );
}
