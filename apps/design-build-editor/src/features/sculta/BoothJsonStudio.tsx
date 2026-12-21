'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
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

interface BoothJsonStudioProps {
  onBuilt?: (result: BuildBoothInSceneResult) => void;
  onInvalidate?: () => void;
}

/**
 * Unified AI Booth & CAD Builder:
 *   Upload Reference Photo (+ optional brief) -> Vision AI -> Deterministic Sculta + Pascal Build
 * Appends directly into the currently open 3D model (never replaces the user's building)
 * and keeps BoothSpec JSON strictly internal so designers see a clean, focused UX.
 */
export function BoothJsonStudio({ onBuilt, onInvalidate }: BoothJsonStudioProps) {
  const [prompt, setPrompt] = useState('');
  const [refImg, setRefImg] = useState<{ dataUrl: string; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [stepText, setStepText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [lastBuilt, setLastBuilt] = useState<{
    boothGroupId: string;
    spec: BoothSpec;
    modelUsed: string | null;
    summary: string;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const refInput = useRef<HTMLInputElement | null>(null);

  const anchor = useMemo(() => inspectBoothPlacementContext(), [lastBuilt]);

  async function handleAnalyzeAndBuild(refineExisting: boolean) {
    if (!refImg && !prompt.trim()) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setBusy(true);
    setError(null);
    setWarnings([]);

    try {
      const liveAnchor = inspectBoothPlacementContext();
      setStepText(
        refineExisting
          ? '1/3 Refining booth design with AI…'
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

      setStepText('2/3 Adding booth walls & layout into current model…');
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
        built.addedWallCount ? `${built.addedWallCount} partition wall${built.addedWallCount > 1 ? 's' : ''}` : null,
        built.addedDoorCount ? `${built.addedDoorCount} door` : null,
        built.addedFurnitureCount ? `${built.addedFurnitureCount} furniture` : null,
        `${built.scultaItemIds.length} Sculta CAD ${built.scultaItemIds.length === 1 ? 'assembly' : 'assemblies'}`,
      ]
        .filter(Boolean)
        .join(' · ');

      setLastBuilt({
        boothGroupId: built.boothGroupId,
        spec: built.spec,
        modelUsed: aiRes.modelUsed,
        summary: partsSummary,
      });
      setPrompt('');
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
    setLastBuilt(null);
    setWarnings([]);
    setStepText('Removed booth from current model.');
  }

  return (
    <section aria-label="AI Booth Builder" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* Live host-model placement indicator */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '6px 8px',
          borderRadius: 7,
          background: anchor.mode === 'selected-wall' ? 'rgba(15,118,110,0.09)' : 'rgba(59,130,246,0.08)',
          border: `1px solid ${anchor.mode === 'selected-wall' ? 'rgba(15,118,110,0.22)' : 'rgba(59,130,246,0.20)'}`,
          fontSize: 10.5,
          color: anchor.mode === 'selected-wall' ? '#0f766e' : '#1d4ed8',
          fontWeight: 600,
        }}
      >
        <MapPin size={12} style={{ flexShrink: 0 }} />
        <span>{anchor.label}</span>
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
              <div style={{ fontSize: 10, color: '#64748b' }}>Ready for AI Vision → Sculta + Pascal</div>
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
              onClick={() => setRefImg(null)}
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
              JPEG, PNG, or WebP · AI extracts structure, joinery, materials &amp; layout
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
              setRefImg(resized);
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
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={
            lastBuilt
              ? 'e.g. Make it 7m wide, add a back-left storage room, switch counter to warm walnut…'
              : 'e.g. 6×4m corner booth matching the photo, add reception counter and seating…'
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
          {busy ? 'Building in Current Model…' : 'Analyze & Build Booth in Scene'}
        </button>
        {lastBuilt && !busy && (prompt.trim() || refImg) && (
          <button
            type="button"
            className="db-wall-chip"
            style={{ padding: '7px 10px', fontWeight: 600 }}
            title="Update only this booth in-place without affecting the rest of the building"
            onClick={() => void handleAnalyzeAndBuild(true)}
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

      {/* Built Booth Summary Card (no raw JSON!) */}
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
            {lastBuilt.modelUsed ? `Analyzed by ${lastBuilt.modelUsed}` : 'Built'} · Click any canopy, shell, or counter in 3D to fine-tune mm parameters or export shop drawings.
          </div>
        </div>
      )}
    </section>
  );
}
