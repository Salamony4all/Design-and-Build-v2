'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Crosshair,
  Download,
  Image as ImageIcon,
  Loader2,
  MapPin,
  Maximize2,
  MinusCircle,
  Play,
  Sparkles,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import {
  inspectBoothPlacementContext,
  removeBoothFromScene,
  runBoothDesignCheckAndDevelop,
  runProgressiveScultaBoothBuild,
  runProgressiveScultaPolish,
  type ProgressiveResumeCheckpoint,
  type ProgressiveStageProgress,
  type SceneAnchorContext,
} from './booth-builder-client';
import { exportSelectedItem3D, type Item3DExportFormat } from './model-3d-export';
import { BoothSideBySideModal } from './BoothProcessInspector';
import { readBoothProcessFromNode } from './booth-process-state';
import { getPascalStores } from 'design-build-simplified-viewer-shell';
import { resizeReferenceImageFile } from './wall-image';
import { usePlacementPickStore } from '../viewer-interaction/placement-pick-store';
import type { BuilderCapsuleProgress } from './BoothDeterministicStudio';

interface BoothJsonStudioProps {
  onBuilt?: (result: { scultaItemIds: string[]; boothGroupId: string }) => void;
  onInvalidate?: () => void;
  /** Activates 3D canvas placement-point picking and closes the popover until clicked. */
  onRequestPickPoint?: (autoBuildAfterPick?: boolean) => void;
  onProgressChange?: (progress: BuilderCapsuleProgress) => void;
}

interface LastFreeScultaBuilt {
  boothGroupId: string;
  nodeId: string;
  title: string;
  sourceScript: string;
  previewPngBase64?: string;
  modelUsed: string | null;
  summary: string;
  anchor?: SceneAnchorContext;
}

interface PreviewModalState {
  title: string;
  cadPngDataUrl?: string;
  refImageDataUrl?: string;
  summary?: string;
  compareMode: 'split' | 'cad';
}

/**
 * Progressive Free-Sculta Vision-CAD Studio:
 *   Pick 3D Spot -> Upload ANY Photo (+ optional notes) ->
 *   Streams live stage-by-stage into Pascal 3D:
 *     Plan -> Slab -> (No Walls | Wall 1..4) -> Overhead -> Wall Detailing -> Items -> Lighting & Signage
 *   Every stage updates the 3D model and status checklist in real time!
 */
export function BoothJsonStudio({ onBuilt, onInvalidate, onRequestPickPoint, onProgressChange }: BoothJsonStudioProps) {
  const pickedBoothPoint = usePlacementPickStore((s) => s.pickedBoothPoint);
  const boothResetVersion = usePlacementPickStore((s) => s.boothResetVersion);
  const pendingBoothAutoBuild = usePlacementPickStore((s) => s.pendingBoothAutoBuild);
  const consumePendingBoothAutoBuild = usePlacementPickStore((s) => s.consumePendingBoothAutoBuild);
  const clearBoothPoint = usePlacementPickStore((s) => s.clearBoothPoint);
  const boothDraft = usePlacementPickStore((s) => s.boothDraft);
  const setBoothDraft = usePlacementPickStore((s) => s.setBoothDraft);

  const prompt = boothDraft.prompt;
  const refImg = boothDraft.refImg;
  const lastBuilt = (boothDraft.lastBuilt as LastFreeScultaBuilt | null) ?? null;

  const [busy, setBusy] = useState(false);
  const [stepText, setStepText] = useState<string | null>(null);
  const [stageProgress, setStageProgress] = useState<ProgressiveStageProgress[]>([]);
  const [livePreviewPng, setLivePreviewPng] = useState<string | null>(null);
  const [planTitle, setPlanTitle] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [previewModal, setPreviewModal] = useState<PreviewModalState | null>(null);
  const [resumeCheckpoint, setResumeCheckpoint] = useState<ProgressiveResumeCheckpoint | null>(null);
  const [exportBusy, setExportBusy] = useState<Item3DExportFormat | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const refInput = useRef<HTMLInputElement | null>(null);
  const prevResetRef = useRef(boothResetVersion);

  useEffect(() => {
    if (!onProgressChange) return;
    if (!busy && !error && !stepText) return;
    const total = stageProgress.length;
    const completed = stageProgress.filter((s) => s.status === 'done' || s.status === 'skipped').length;
    const pct = total > 0 ? Math.min(98, Math.round((completed / total) * 100)) : busy ? undefined : 100;
    onProgressChange({
      busy,
      source: 'ai',
      message: error || stepText || (lastBuilt ? `Built ${lastBuilt.title}` : 'Ready'),
      progressPct: busy ? pct : 100,
      done: !busy && !error && Boolean(lastBuilt),
      error: error || null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, stepText, stageProgress, error, lastBuilt]);

  const anchor = useMemo(
    () => inspectBoothPlacementContext(pickedBoothPoint),
    [pickedBoothPoint, lastBuilt],
  );

  // Reset all transient stage UI cleanly whenever "+ New Model" starts a fresh session
  useEffect(() => {
    if (boothResetVersion !== prevResetRef.current) {
      prevResetRef.current = boothResetVersion;
      abortRef.current?.abort();
      setBusy(false);
      setStepText(null);
      setStageProgress([]);
      setLivePreviewPng(null);
      setPlanTitle(null);
      setError(null);
      setWarnings([]);
      setPreviewModal(null);
      setResumeCheckpoint(null);
    }
  }, [boothResetVersion]);

  // Close enlarged thumbnail preview modal on Escape
  useEffect(() => {
    if (!previewModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewModal(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewModal]);

  // Auto-run right after the user clicks a 3D placement spot when triggered from the build button
  useEffect(() => {
    if (pendingBoothAutoBuild && pickedBoothPoint && !busy && (refImg || prompt.trim())) {
      consumePendingBoothAutoBuild();
      void handleProgressiveBuild(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingBoothAutoBuild, pickedBoothPoint]);

  async function handleProgressiveBuild(skipPointPrompt = false, resumeFrom?: ProgressiveResumeCheckpoint | null) {
    if (!resumeFrom && !refImg && !prompt.trim()) return;

    const liveAnchor = resumeFrom
      ? resumeFrom.anchor
      : inspectBoothPlacementContext(usePlacementPickStore.getState().pickedBoothPoint);
    if (!resumeFrom && !skipPointPrompt && liveAnchor.mode === 'open-floor' && onRequestPickPoint) {
      onRequestPickPoint(true);
      return;
    }

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setBusy(true);
    setError(null);
    setWarnings([]);
    if (!resumeFrom) {
      setResumeCheckpoint(null);
      setStageProgress([]);
      setLivePreviewPng(null);
      setPlanTitle(null);
      setStepText('Inspecting photo & planning progressive stages…');
    } else {
      setPlanTitle(resumeFrom.plan.title);
      setStepText(`Resuming "${resumeFrom.plan.title}" from stage ${Math.min(resumeFrom.nextStageIndex + 1, resumeFrom.stages.length)}…`);
    }

    let clearedPin = Boolean(resumeFrom?.liveNodeId);
    try {
      const built = await runProgressiveScultaBoothBuild({
        prompt: prompt.trim() || undefined,
        referenceImageDataUrl: refImg?.dataUrl,
        referenceImageTitle: refImg?.title,
        anchor: liveAnchor,
        resumeFrom: resumeFrom ?? undefined,
        signal: ac.signal,
        onStatus: (msg) => setStepText(msg),
        onCheckpoint: (cp) => setResumeCheckpoint(cp),
        onPlanReady: (plan, progress) => {
          setPlanTitle(plan.title);
          setStageProgress(progress);
        },
        onStagesUpdate: (progress, previewPng) => {
          setStageProgress(progress);
          if (previewPng) setLivePreviewPng(previewPng);
        },
        onStageNodeReady: (partial) => {
          // Remove the 3D teal placement pin the moment the booth materializes in the scene!
          if (!clearedPin) {
            clearedPin = true;
            clearBoothPoint();
          }
          const dimsLabel = `${(partial.overallMm[0] / 1000).toFixed(1)}×${(partial.overallMm[1] / 1000).toFixed(1)}×${(partial.overallMm[2] / 1000).toFixed(1)} m`;
          const partialSummary: LastFreeScultaBuilt = {
            boothGroupId: partial.boothGroupId,
            nodeId: partial.nodeId,
            title: partial.title,
            sourceScript: partial.sourceScript,
            previewPngBase64: partial.previewPngBase64,
            modelUsed: partial.modelUsed,
            summary: `${dimsLabel} · ${partial.partCount} CAD parts · ${partial.stagesCompleted}/${partial.totalStages} stages · ${partial.clashCount === 0 ? '0 Clash' : `${partial.clashCount} overlap`}`,
            anchor: liveAnchor,
          };
          setBoothDraft({ lastBuilt: partialSummary as unknown as typeof boothDraft.lastBuilt });
          onBuilt?.({ scultaItemIds: [partial.nodeId], boothGroupId: partial.boothGroupId });
        },
        onInvalidate,
      });

      if (!clearedPin) clearBoothPoint();
      setResumeCheckpoint(null);
      setWarnings(built.warnings);
      const dimsLabel = `${(built.overallMm[0] / 1000).toFixed(1)}×${(built.overallMm[1] / 1000).toFixed(1)}×${(built.overallMm[2] / 1000).toFixed(1)} m`;
      const partsSummary = `${dimsLabel} · ${built.partCount} CAD parts · ${built.stagesCompleted}/${built.totalStages} stages · ${built.clashCount === 0 ? '0 Clash' : `${built.clashCount} overlap`}`;

      const builtSummary: LastFreeScultaBuilt = {
        boothGroupId: built.boothGroupId,
        nodeId: built.nodeId,
        title: built.title,
        sourceScript: built.sourceScript,
        previewPngBase64: built.previewPngBase64,
        modelUsed: built.modelUsed,
        summary: partsSummary,
        anchor: liveAnchor,
      };
      setBoothDraft({ prompt: '', lastBuilt: builtSummary as unknown as typeof boothDraft.lastBuilt });
      setStepText(null);
      onBuilt?.({ scultaItemIds: [built.nodeId], boothGroupId: built.boothGroupId });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStepText('Paused mid-flight (stages built so far remain in 3D — click Resume to continue).');
      } else {
        setError(err instanceof Error ? err.message : 'Progressive booth build failed.');
        setStepText(null);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleExportBuilt3D(format: Item3DExportFormat) {
    if (!lastBuilt || exportBusy) return;
    setExportBusy(format);
    setError(null);
    try {
      const res = await exportSelectedItem3D(lastBuilt.nodeId, format);
      setStepText(`Downloaded ${res.filename}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Export .${format.toUpperCase()} failed.`);
    } finally {
      setExportBusy(null);
    }
  }

  async function handleRefineExisting() {
    if (!lastBuilt || (!refImg && !prompt.trim())) return;
    // ALWAYS read live scene node before refining so manual BoothEditStudio changes are never clobbered!
    const liveNodes = getPascalStores().useScene.getState().nodes as Record<string, Record<string, unknown> | undefined>;
    const liveNode = liveNodes[lastBuilt.nodeId];
    if (!liveNode) {
      setError('This booth is no longer in the 3D scene. Start a new build instead.');
      return;
    }
    const liveSculta = (liveNode.metadata as { scultaAssembly?: { sourceScript?: string; previewPngDataUrl?: string } } | undefined)?.scultaAssembly;
    const liveScript = liveSculta?.sourceScript || lastBuilt.sourceScript;
    const livePreview =
      liveSculta?.previewPngDataUrl?.replace(/^data:image\/[^;]+;base64,/, '') ??
      lastBuilt.previewPngBase64 ??
      null;

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setBusy(true);
    setError(null);
    setWarnings([]);
    setStepText(
      prompt.trim()
        ? 'Refining 3D CAD model with your notes…'
        : 'Comparing live 4-view render against photo for 1:1 replica refinement…',
    );

    try {
      const refineAnchor =
        lastBuilt.anchor ?? inspectBoothPlacementContext(usePlacementPickStore.getState().pickedBoothPoint);
      const polished = await runProgressiveScultaPolish({
        existingNodeId: lastBuilt.nodeId,
        boothGroupId: lastBuilt.boothGroupId,
        title: lastBuilt.title,
        currentScript: liveScript,
        currentPreviewPngBase64: livePreview,
        referenceImageDataUrl: refImg?.dataUrl,
        referenceImageTitle: refImg?.title,
        prompt: prompt.trim() || undefined,
        anchor: refineAnchor,
        preferredModel: lastBuilt.modelUsed,
        signal: ac.signal,
        onStatus: (msg) => setStepText(msg),
        onInvalidate,
      });

      clearBoothPoint();
      setWarnings(polished.warnings);
      const dimsLabel = `${(polished.overallMm[0] / 1000).toFixed(1)}×${(polished.overallMm[1] / 1000).toFixed(1)}×${(polished.overallMm[2] / 1000).toFixed(1)} m`;
      const partsSummary = `${dimsLabel} · ${polished.partCount} CAD parts · 1:1 Refined · ${polished.clashCount === 0 ? '0 Clash' : `${polished.clashCount} overlap`}`;

      const updated: LastFreeScultaBuilt = {
        boothGroupId: polished.boothGroupId,
        nodeId: polished.nodeId,
        title: polished.title,
        sourceScript: polished.sourceScript,
        previewPngBase64: polished.previewPngBase64,
        modelUsed: polished.modelUsed,
        summary: partsSummary,
        anchor: refineAnchor,
      };
      if (polished.previewPngBase64) setLivePreviewPng(polished.previewPngBase64);
      setBoothDraft({ prompt: '', lastBuilt: updated as unknown as typeof boothDraft.lastBuilt });
      setStepText(null);
      onBuilt?.({ scultaItemIds: [polished.nodeId], boothGroupId: polished.boothGroupId });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStepText('Refinement cancelled.');
      } else {
        setError(err instanceof Error ? err.message : '1:1 Refinement failed.');
        setStepText(null);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleDesignCheckLoop() {
    if (!lastBuilt || busy) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setBusy(true);
    setError(null);
    setWarnings([]);
    setStepText('Running Design Check & Developing Loop against photo…');
    try {
      const res = await runBoothDesignCheckAndDevelop({
        existingNodeId: lastBuilt.nodeId,
        maxRounds: 1,
        prompt: prompt.trim() || undefined,
        signal: ac.signal,
        onStatus: (msg) => setStepText(msg),
        onInvalidate,
      });
      if (res.previewPngBase64) setLivePreviewPng(res.previewPngBase64);
      const scoreBadge =
        res.scored && res.latestScore !== null
          ? `Design ${res.latestScore}/100${res.passed ? ' ✓' : res.visualPassed && !res.fabricationReady ? ' (Clash Review)' : ''}`
          : 'Unscored (Geometry Check)';
      const updated: LastFreeScultaBuilt = {
        ...lastBuilt,
        sourceScript: res.sourceScript,
        previewPngBase64: res.previewPngBase64 ?? lastBuilt.previewPngBase64,
        summary: `${res.partCount} CAD parts · ${scoreBadge} · ${res.clashCount === 0 ? '0 Clash' : `${res.clashCount} overlap`}`,
      };
      setBoothDraft({ prompt: '', lastBuilt: updated as unknown as typeof boothDraft.lastBuilt });
      setStepText(
        res.passed
          ? `Design Check & Fabrication Passed · ${scoreBadge}`
          : res.developed
            ? `Design Check & Dev Loop completed · ${scoreBadge}`
            : `Design Check completed · ${scoreBadge}`,
      );
      onBuilt?.({ scultaItemIds: [lastBuilt.nodeId], boothGroupId: lastBuilt.boothGroupId });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStepText('Design Check & Dev Loop cancelled.');
      } else {
        setError(err instanceof Error ? err.message : 'Design Check & Dev Loop failed.');
        setStepText(null);
      }
    } finally {
      setBusy(false);
    }
  }

  function handleRemoveLastBooth() {
    if (!lastBuilt || busy) return;
    removeBoothFromScene(lastBuilt.boothGroupId, onInvalidate);
    setBoothDraft({ lastBuilt: null });
    setResumeCheckpoint(null);
    setStageProgress([]);
    setLivePreviewPng(null);
    setWarnings([]);
    setStepText('Removed booth from current model.');
  }

  const remainingResumeStages = useMemo(() => {
    if (!resumeCheckpoint) return 0;
    const remStages = resumeCheckpoint.stages
      .slice(resumeCheckpoint.nextStageIndex)
      .filter((s) => !s.skipBuild).length;
    return remStages > 0 ? remStages : 1; // 1 = polish/finalize pass remaining
  }, [resumeCheckpoint]);

  const hasExactAnchor = anchor.mode === 'picked-point' || anchor.mode === 'selected-wall';

  return (
    <section aria-label="AI Booth Builder" style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
      {/* Live 3D Placement Point Picker Bar */}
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
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {anchor.label}
          </span>
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          {onRequestPickPoint && (
            <button
              type="button"
              className="db-wall-chip"
              disabled={busy}
              onClick={() => onRequestPickPoint(false)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 10,
                fontWeight: 600,
                padding: '3px 7px',
              }}
            >
              <Crosshair size={11} />
              {hasExactAnchor ? 'Repick' : 'Pick Spot'}
            </button>
          )}
          {pickedBoothPoint && (
            <button
              type="button"
              aria-label="Clear pinned placement spot"
              disabled={busy}
              onClick={() => clearBoothPoint()}
              style={{
                border: 'none',
                background: 'transparent',
                color: '#64748b',
                cursor: 'pointer',
                padding: 2,
                display: 'inline-flex',
              }}
            >
              <X size={12} />
            </button>
          )}
        </span>
      </div>

      {/* Step 1: Reference Photo Upload */}
      <div>
        <div style={{ fontSize: 10.5, fontWeight: 600, color: '#334155', marginBottom: 5 }}>
          1. Reference Photo or Sketch
        </div>
        {refImg ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 9,
              padding: 7,
              borderRadius: 8,
              border: '1px solid #cbd5e1',
              background: '#f8fafc',
            }}
          >
            <button
              type="button"
              onClick={() =>
                setPreviewModal({
                  title: refImg.title,
                  refImageDataUrl: refImg.dataUrl,
                  cadPngDataUrl: livePreviewPng
                    ? `data:image/png;base64,${livePreviewPng}`
                    : lastBuilt?.previewPngBase64
                      ? `data:image/png;base64,${lastBuilt.previewPngBase64}`
                      : undefined,
                  summary: lastBuilt?.summary,
                  compareMode: livePreviewPng || lastBuilt?.previewPngBase64 ? 'split' : 'cad',
                })
              }
              title="Click to inspect full-size reference preview"
              style={{
                padding: 0,
                border: 'none',
                background: 'transparent',
                cursor: 'zoom-in',
                position: 'relative',
                flexShrink: 0,
                borderRadius: 6,
                overflow: 'hidden',
              }}
            >
              <img
                src={refImg.dataUrl}
                alt={refImg.title}
                style={{ width: 54, height: 42, objectFit: 'cover', borderRadius: 6, border: '1px solid #e2e8f0', display: 'block' }}
              />
            </button>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  color: '#0f172a',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {refImg.title}
              </div>
              <div style={{ fontSize: 10, color: '#64748b' }}>Progressive Sculta CAD · Streams live stage-by-stage</div>
            </div>
            <button
              type="button"
              className="db-wall-chip"
              disabled={busy}
              onClick={() => refInput.current?.click()}
            >
              Change
            </button>
            <button
              type="button"
              aria-label="Remove reference photo"
              disabled={busy}
              onClick={() => setBoothDraft({ refImg: null })}
              style={{
                border: 'none',
                background: 'transparent',
                color: '#64748b',
                cursor: 'pointer',
                padding: 3,
                display: 'inline-flex',
              }}
            >
              <X size={13} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => refInput.current?.click()}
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
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#1d4ed8' }}>
              <Upload size={14} /> Upload Any Booth / Architecture Photo
            </span>
            <span style={{ fontSize: 10, fontWeight: 400, color: '#64748b' }}>
              Progressive build: Slab → Walls (or Open) → Overhead → Detailing → Items → Lighting
            </span>
          </button>
        )}
        <input
          ref={refInput}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            try {
              const resized = await resizeReferenceImageFile(f);
              setBoothDraft({ refImg: resized });
              setError(null);
            } catch {
              setError('Could not read the selected image.');
            }
          }}
        />
      </div>

      {/* Step 2: Optional Brief / Refinement Instructions */}
      <div>
        <div style={{ fontSize: 10.5, fontWeight: 600, color: '#334155', marginBottom: 4 }}>
          2. {lastBuilt ? 'Refine Sculpted Model or Build New' : 'Dimensions & Design Notes (Optional)'}
        </div>
        <textarea
          aria-label="Booth design brief"
          rows={2}
          value={prompt}
          disabled={busy}
          onChange={(e) => setBoothDraft({ prompt: e.target.value })}
          placeholder={
            lastBuilt
              ? 'e.g. Make the arch taller, smooth the clay walls, add more lighting details…'
              : 'e.g. Match the photo proportions, keep front open, add warm backlit accents…'
          }
          style={{
            width: '100%',
            fontSize: 11,
            padding: '7px 9px',
            borderRadius: 7,
            border: '1px solid #cbd5e1',
            background: '#ffffff',
            color: '#0f172a',
            resize: 'vertical',
            boxSizing: 'border-box',
          }}
        />
      </div>

      {/* Real-Time Progressive Build Stream Checklist */}
      {(busy || stageProgress.length > 0) && (
        <div
          role="status"
          aria-live="polite"
          style={{
            padding: '8px 9px',
            borderRadius: 8,
            border: '1px solid rgba(59,130,246,0.22)',
            background: '#f8fafc',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            {livePreviewPng && (
              <button
                type="button"
                onClick={() =>
                  setPreviewModal({
                    title: planTitle || lastBuilt?.title || 'Progressive 4-View CAD Preview',
                    cadPngDataUrl: `data:image/png;base64,${livePreviewPng}`,
                    refImageDataUrl: refImg?.dataUrl,
                    summary: lastBuilt?.summary,
                    compareMode: refImg?.dataUrl ? 'split' : 'cad',
                  })
                }
                title="Click to open large 4-view CAD preview"
                style={{
                  position: 'relative',
                  padding: 0,
                  border: '1px solid #cbd5e1',
                  borderRadius: 6,
                  overflow: 'hidden',
                  background: '#fff',
                  cursor: 'zoom-in',
                  flexShrink: 0,
                }}
              >
                <img
                  src={`data:image/png;base64,${livePreviewPng}`}
                  alt="Live progressive 4-view render"
                  style={{ width: 52, height: 52, objectFit: 'cover', display: 'block' }}
                />
                <span
                  style={{
                    position: 'absolute',
                    right: 2,
                    bottom: 2,
                    background: 'rgba(15,23,42,0.72)',
                    color: '#fff',
                    borderRadius: 4,
                    padding: 2,
                    display: 'inline-flex',
                  }}
                >
                  <Maximize2 size={9} />
                </span>
              </button>
            )}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 5 }}>
                {busy ? (
                  <Loader2 size={12} className="animate-spin" style={{ color: '#2563eb', flexShrink: 0 }} />
                ) : (
                  <ImageIcon size={12} style={{ color: '#0f766e', flexShrink: 0 }} />
                )}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {planTitle || 'Progressive Sculta Build'}
                </span>
              </div>
              {stepText && (
                <div style={{ fontSize: 10, color: '#2563eb', marginTop: 2 }}>{stepText}</div>
              )}
            </div>
          </div>

          {stageProgress.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              {stageProgress.map((st) => {
                const icon =
                  st.status === 'done' ? (
                    <CheckCircle2 size={12} color="#0f766e" style={{ flexShrink: 0 }} />
                  ) : st.status === 'running' ? (
                    <Loader2 size={12} className="animate-spin" color="#2563eb" style={{ flexShrink: 0 }} />
                  ) : st.status === 'skipped' ? (
                    <MinusCircle size={12} color="#64748b" style={{ flexShrink: 0 }} />
                  ) : st.status === 'failed' ? (
                    <XCircle size={12} color="#b91c1c" style={{ flexShrink: 0 }} />
                  ) : (
                    <Circle size={11} color="#94a3b8" style={{ flexShrink: 0 }} />
                  );
                return (
                  <div
                    key={st.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      fontSize: 10,
                      padding: '2px 4px',
                      borderRadius: 4,
                      background: st.status === 'running' ? 'rgba(59,130,246,0.09)' : 'transparent',
                      color:
                        st.status === 'done'
                          ? '#0f172a'
                          : st.status === 'running'
                            ? '#1d4ed8'
                            : st.status === 'failed'
                              ? '#b91c1c'
                              : '#64748b',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                      {icon}
                      <span
                        style={{
                          fontWeight: st.status === 'running' || st.status === 'done' ? 600 : 400,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={st.title}
                      >
                        {st.shortLabel}
                      </span>
                    </span>
                    {st.detail && (
                      <span
                        style={{
                          fontSize: 9.5,
                          color: st.status === 'failed' ? '#b91c1c' : '#64748b',
                          maxWidth: 155,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                        title={st.detail}
                      >
                        {st.detail}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {!busy && stepText && stageProgress.length === 0 && (
        <div
          role="status"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 10.5,
            color: '#0f766e',
            background: 'rgba(15,118,110,0.08)',
            padding: '6px 8px',
            borderRadius: 6,
          }}
        >
          <ImageIcon size={12} />
          <span>{stepText}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 6,
            fontSize: 10.5,
            color: '#b91c1c',
            background: 'rgba(220,38,38,0.08)',
            border: '1px solid rgba(220,38,38,0.2)',
            padding: '7px 8px',
            borderRadius: 6,
            lineHeight: 1.4,
          }}
        >
          <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{error}</span>
        </div>
      )}

      {warnings.length > 0 && !busy && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          {warnings.slice(0, 3).map((w, i) => (
            <div
              key={i}
              style={{
                fontSize: 10,
                color: '#92400e',
                background: 'rgba(217,119,6,0.08)',
                padding: '4px 7px',
                borderRadius: 5,
              }}
            >
              {w}
            </div>
          ))}
        </div>
      )}

      {/* Primary Unified Action */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {resumeCheckpoint && !busy && (
          <button
            type="button"
            className="db-wall-btn"
            style={{
              flex: '1 1 100%',
              justifyContent: 'center',
              padding: '8px 12px',
              fontSize: 11.5,
              background: '#0f766e',
              color: '#ffffff',
            }}
            onClick={() => void handleProgressiveBuild(true, resumeCheckpoint)}
          >
            <Play size={13} />
            {resumeCheckpoint.phase === 'finalize'
              ? 'Retry Final STEP / SVG Export'
              : resumeCheckpoint.phase === 'design-check'
                ? `Resume Design Check #${resumeCheckpoint.devRound}`
                : resumeCheckpoint.phase === 'develop'
                  ? `Resume Develop Loop #${resumeCheckpoint.devRound}`
                  : `Resume Build (${remainingResumeStages} ${remainingResumeStages === 1 ? 'stage left' : 'stages left'})`}
          </button>
        )}
        <button
          type="button"
          className="db-wall-btn"
          style={{ flex: 1, justifyContent: 'center', padding: '8px 12px', fontSize: 11.5 }}
          disabled={busy || (!refImg && !prompt.trim())}
          onClick={() => void handleProgressiveBuild(false, null)}
        >
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
          {busy
            ? 'Building Live Stage-by-Stage…'
            : hasExactAnchor
              ? 'Build Progressively at Spot'
              : 'Pick Spot & Build Progressively'}
        </button>
        {lastBuilt && !busy && (prompt.trim() || refImg) && (
          <>
            <button
              type="button"
              className="db-wall-chip"
              style={{
                padding: '7px 9px',
                fontWeight: 600,
                color: '#0369a1',
                borderColor: 'rgba(14,165,233,0.35)',
                background: 'rgba(14,165,233,0.08)',
                whiteSpace: 'nowrap',
              }}
              title="Run Vision Design Check (score 0-100 vs photo) and an automatic Developing Loop to build missing features & fix overlaps"
              onClick={() => void handleDesignCheckLoop()}
            >
              Check &amp; Dev
            </button>
            <button
              type="button"
              className="db-wall-chip"
              style={{
                padding: '7px 9px',
                fontWeight: 600,
                color: '#0f766e',
                borderColor: 'rgba(15,118,110,0.35)',
                background: 'rgba(15,118,110,0.08)',
                whiteSpace: 'nowrap',
              }}
              title="Compare the 3D model against the reference photo and refine toward a 1:1 replica (image only or with notes)"
              onClick={() => void handleRefineExisting()}
            >
              {prompt.trim() ? 'Refine' : 'Refine 1:1'}
            </button>
          </>
        )}
        {busy && (
          <button
            type="button"
            className="db-wall-chip"
            onClick={() => abortRef.current?.abort()}
          >
            Stop
          </button>
        )}
      </div>

      {/* Built Model Summary Card */}
      {lastBuilt && !busy && (
        <div
          style={{
            padding: '8px 9px',
            borderRadius: 8,
            border: '1px solid rgba(15,118,110,0.25)',
            background: 'rgba(15,118,110,0.06)',
            display: 'flex',
            gap: 8,
            alignItems: 'center',
          }}
        >
          {lastBuilt.previewPngBase64 && (
            <button
              type="button"
              onClick={() =>
                setPreviewModal({
                  title: lastBuilt.title,
                  cadPngDataUrl: `data:image/png;base64,${lastBuilt.previewPngBase64}`,
                  refImageDataUrl: refImg?.dataUrl,
                  summary: lastBuilt.summary,
                  compareMode: refImg?.dataUrl ? 'split' : 'cad',
                })
              }
              title="Click to open large 4-view CAD preview & side-by-side photo comparison"
              style={{
                position: 'relative',
                padding: 0,
                border: '1px solid rgba(15,118,110,0.28)',
                borderRadius: 6,
                overflow: 'hidden',
                background: '#fff',
                cursor: 'zoom-in',
                flexShrink: 0,
              }}
            >
              <img
                src={`data:image/png;base64,${lastBuilt.previewPngBase64}`}
                alt="Compiled 4-view Sculta CAD preview"
                style={{ width: 60, height: 60, objectFit: 'cover', display: 'block' }}
              />
              <span
                style={{
                  position: 'absolute',
                  right: 2,
                  bottom: 2,
                  background: 'rgba(15,23,42,0.75)',
                  color: '#fff',
                  borderRadius: 4,
                  padding: 2,
                  display: 'inline-flex',
                }}
              >
                <Maximize2 size={10} />
              </span>
            </button>
          )}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 11,
                  fontWeight: 700,
                  color: '#0f766e',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                <CheckCircle2 size={13} style={{ flexShrink: 0 }} /> {lastBuilt.title}
              </span>
              <button
                type="button"
                className="db-wall-chip"
                disabled={busy}
                onClick={handleRemoveLastBooth}
                title="Remove only this booth from the current model"
                style={{ color: '#b91c1c', borderColor: 'rgba(185,28,28,0.25)', flexShrink: 0 }}
              >
                <Trash2 size={10} /> Remove
              </button>
            </div>
            <div style={{ fontSize: 10.5, color: '#334155' }}>{lastBuilt.summary}</div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 2 }}>
              {(['glb', 'step', 'obj'] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  className="db-wall-chip"
                  disabled={busy || exportBusy !== null}
                  onClick={() => void handleExportBuilt3D(fmt)}
                  style={{ fontSize: 9.5, padding: '2px 6px' }}
                  title={`Export this 3D booth as .${fmt.toUpperCase()}`}
                >
                  {exportBusy === fmt ? <Loader2 size={9} className="animate-spin" /> : <Download size={9} />}
                  .{fmt.toUpperCase()}
                </button>
              ))}
            </div>
            <div style={{ fontSize: 10, color: '#64748b' }}>
              {lastBuilt.modelUsed ? `Progressive Sculta by ${lastBuilt.modelUsed}` : 'Progressive Sculta'} · Click thumbnail to enlarge, select in 3D → Edit to stretch points.
            </div>
          </div>
        </div>
      )}

      {/* Enlarged 4-View CAD, Reference Photo, Processed Stages & Edit Log Modal */}
      {previewModal && (() => {
        const builtNode = lastBuilt
          ? (getPascalStores().useScene.getState().nodes as Record<string, Record<string, unknown> | undefined>)[lastBuilt.nodeId]
          : undefined;
        const persistedProc = readBoothProcessFromNode(builtNode);
        return (
          <BoothSideBySideModal
            title={previewModal.title}
            summary={previewModal.summary}
            refImageDataUrl={previewModal.refImageDataUrl}
            cadPngDataUrl={previewModal.cadPngDataUrl}
            stages={stageProgress.length > 0 ? stageProgress : persistedProc?.stages}
            designChecks={persistedProc?.designChecks}
            editHistory={persistedProc?.editHistory}
            nodeId={lastBuilt?.nodeId}
            initialMode={previewModal.compareMode}
            onClose={() => setPreviewModal(null)}
          />
        );
      })()}
    </section>
  );
}
