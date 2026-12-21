'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Crosshair,
  Image as ImageIcon,
  Loader2,
  MapPin,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { BoothSpec } from './booth-spec';
import {
  buildBoothInCurrentScene,
  generateBoothSpecViaApi,
  inspectBoothPlacementContext,
  removeBoothFromScene,
  type BuildBoothInSceneResult,
} from './booth-builder-client';
import { resizeReferenceImageFile } from './wall-image';
import { usePlacementPickStore } from '../viewer-interaction/placement-pick-store';

interface BoothJsonStudioProps {
  onBuilt?: (result: BuildBoothInSceneResult) => void;
  onInvalidate?: () => void;
  /** Activates 3D canvas placement-point picking and closes the popover until clicked. */
  onRequestPickPoint?: (autoBuildAfterPick?: boolean) => void;
}

/**
 * Unified AI Booth & CAD Builder:
 *   Pick 3D Placement Spot -> Upload Reference Photo (+ optional brief) -> Vision AI -> Deterministic Sculta + Pascal Build
 * Appends directly into the currently open 3D model at the user's chosen point
 * (never replaces the building, never uses mocks, never dumps raw JSON in UI).
 */
export function BoothJsonStudio({ onBuilt, onInvalidate, onRequestPickPoint }: BoothJsonStudioProps) {
  const pickedBoothPoint = usePlacementPickStore((s) => s.pickedBoothPoint);
  const pendingBoothAutoBuild = usePlacementPickStore((s) => s.pendingBoothAutoBuild);
  const consumePendingBoothAutoBuild = usePlacementPickStore((s) => s.consumePendingBoothAutoBuild);
  const clearBoothPoint = usePlacementPickStore((s) => s.clearBoothPoint);
  const boothDraft = usePlacementPickStore((s) => s.boothDraft);
  const setBoothDraft = usePlacementPickStore((s) => s.setBoothDraft);

  const prompt = boothDraft.prompt;
  const refImg = boothDraft.refImg;
  const lastBuilt = boothDraft.lastBuilt as {
    boothGroupId: string;
    spec: BoothSpec;
    modelUsed: string | null;
    summary: string;
  } | null;

  const [busy, setBusy] = useState(false);
  const [stepText, setStepText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  const abortRef = useRef<AbortController | null>(null);
  const refInput = useRef<HTMLInputElement | null>(null);

  const anchor = useMemo(
    () => inspectBoothPlacementContext(pickedBoothPoint),
    [pickedBoothPoint, lastBuilt],
  );

  // If user clicked "Analyze & Build" before picking a point, auto-run right after they pick the 3D point
  useEffect(() => {
    if (pendingBoothAutoBuild && pickedBoothPoint && !busy && (refImg || prompt.trim())) {
      consumePendingBoothAutoBuild();
      void handleAnalyzeAndBuild(false, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingBoothAutoBuild, pickedBoothPoint]);

  async function handleAnalyzeAndBuild(refineExisting: boolean, skipPointPrompt = false) {
    if (!refImg && !prompt.trim()) return;

    const liveAnchor = inspectBoothPlacementContext(usePlacementPickStore.getState().pickedBoothPoint);
    // If placing a brand-new booth into an existing building and neither a 3D point
    // nor a host wall has been chosen yet, activate the 3D point picker first!
    if (
      !refineExisting &&
      !skipPointPrompt &&
      liveAnchor.mode === 'open-floor' &&
      onRequestPickPoint
    ) {
      onRequestPickPoint(true);
      return;
    }

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setBusy(true);
    setError(null);
    setWarnings([]);

    try {
      setStepText(
        refineExisting
          ? '1/3 Refining booth architecture with Vision AI…'
          : refImg
            ? '1/3 Analyzing reference photo with Vision AI…'
            : '1/3 Planning booth architecture with AI…',
      );

      const aiRes = await generateBoothSpecViaApi({
        prompt: prompt.trim() || undefined,
        referenceImageDataUrl: refImg?.dataUrl,
        currentSpec: refineExisting && lastBuilt ? lastBuilt.spec : null,
        sceneAnchor: liveAnchor,
        signal: ac.signal,
      });

      setStepText('2/3 Building booth elements at pinned location…');
      const built = await buildBoothInCurrentScene(aiRes.spec, {
        anchor: liveAnchor,
        replaceBoothGroupId: refineExisting && lastBuilt ? lastBuilt.boothGroupId : null,
        onProgress: (msg) => setStepText(msg),
        onInvalidate,
        signal: ac.signal,
      });

      const allWarnings = [...aiRes.warnings, ...built.warnings];
      setWarnings(allWarnings);
      const dimsLabel = `${(built.spec.footprintMm.width / 1000).toFixed(1)}×${(built.spec.footprintMm.depth / 1000).toFixed(1)}×${(built.spec.footprintMm.height / 1000).toFixed(1)} m`;
      const partsSummary = [
        dimsLabel,
        built.addedWallCount ? `${built.addedWallCount} wall${built.addedWallCount > 1 ? 's' : ''}` : null,
        built.addedDoorCount ? `${built.addedDoorCount} door` : null,
        built.addedFurnitureCount ? `${built.addedFurnitureCount} furniture` : null,
        `${built.scultaItemIds.length} Sculta CAD ${built.scultaItemIds.length === 1 ? 'assembly' : 'assemblies'}`,
      ]
        .filter(Boolean)
        .join(' · ');

      setBoothDraft({
        prompt: '',
        lastBuilt: {
          boothGroupId: built.boothGroupId,
          spec: built.spec,
          modelUsed: aiRes.modelUsed,
          summary: partsSummary,
        },
      });
      setStepText(null);
      onBuilt?.(built);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStepText('Cancelled.');
      } else {
        setError(err instanceof Error ? err.message : 'Booth generation failed.');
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
    setWarnings([]);
    setStepText('Removed booth from current model.');
  }

  const hasExactAnchor = anchor.mode === 'picked-point' || anchor.mode === 'selected-wall';

  return (
    <section aria-label="AI Booth Builder" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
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
            <img
              src={refImg.dataUrl}
              alt={refImg.title}
              style={{ width: 56, height: 44, objectFit: 'cover', borderRadius: 6, border: '1px solid #e2e8f0' }}
            />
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
              <div style={{ fontSize: 10, color: '#64748b' }}>Ready for Vision AI → Sculta + Pascal</div>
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
              padding: '13px 10px',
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
              <Upload size={14} /> Upload Booth / Installation Photo
            </span>
            <span style={{ fontSize: 10, fontWeight: 400, color: '#64748b' }}>
              JPEG, PNG, or WebP · AI decomposes roof, portals, screens, plinths, counters &amp; layout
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
          2. {lastBuilt ? 'Refine Booth or Describe New Booth' : 'Dimensions & Notes (Optional)'}
        </div>
        <textarea
          aria-label="Booth design brief"
          rows={2}
          value={prompt}
          disabled={busy}
          onChange={(e) => setBoothDraft({ prompt: e.target.value })}
          placeholder={
            lastBuilt
              ? 'e.g. Make it 7m wide, add a back-left storage room, enlarge the oculus…'
              : 'e.g. 6×5m pavilion matching the photo with sculpted counter, slat screens & seating…'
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

      {/* Live progress / error / warnings */}
      {stepText && (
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
          {busy ? <Loader2 size={12} className="animate-spin" style={{ flexShrink: 0 }} /> : <ImageIcon size={12} />}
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

      {warnings.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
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
      <div style={{ display: 'flex', gap: 6 }}>
        <button
          type="button"
          className="db-wall-btn"
          style={{ flex: 1, justifyContent: 'center', padding: '8px 12px', fontSize: 11.5 }}
          disabled={busy || (!refImg && !prompt.trim())}
          onClick={() => void handleAnalyzeAndBuild(false)}
        >
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
          {busy
            ? 'Building in Current Model…'
            : hasExactAnchor
              ? 'Analyze & Build at Pinned Spot'
              : 'Pick Spot & Build Booth'}
        </button>
        {lastBuilt && !busy && (prompt.trim() || refImg) && (
          <button
            type="button"
            className="db-wall-chip"
            style={{ padding: '7px 10px', fontWeight: 600 }}
            title="Update only this booth in-place without affecting the rest of the building"
            onClick={() => void handleAnalyzeAndBuild(true, true)}
          >
            Refine
          </button>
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

      {/* Built Booth Summary Card */}
      {lastBuilt && (
        <div
          style={{
            padding: '8px 9px',
            borderRadius: 8,
            border: '1px solid rgba(15,118,110,0.25)',
            background: 'rgba(15,118,110,0.06)',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, fontWeight: 700, color: '#0f766e' }}>
              <CheckCircle2 size={13} /> {lastBuilt.spec.title}
            </span>
            <button
              type="button"
              className="db-wall-chip"
              disabled={busy}
              onClick={handleRemoveLastBooth}
              title="Remove only this booth from the current model"
              style={{ color: '#b91c1c', borderColor: 'rgba(185,28,28,0.25)' }}
            >
              <Trash2 size={10} /> Remove
            </button>
          </div>
          <div style={{ fontSize: 10.5, color: '#334155' }}>{lastBuilt.summary}</div>
          <div style={{ fontSize: 10, color: '#64748b' }}>
            {lastBuilt.modelUsed ? `Analyzed by ${lastBuilt.modelUsed}` : 'Built'} · Click &amp; drag any element directly in 3D to reposition.
          </div>
        </div>
      )}
    </section>
  );
}
