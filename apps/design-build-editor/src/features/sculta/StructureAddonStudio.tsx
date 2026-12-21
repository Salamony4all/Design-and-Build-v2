'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Camera, CheckCircle2, Loader2, RotateCcw } from 'lucide-react';
import type { FabricationAssemblyManifest, ScultaLintFinding } from 'design-build-export-services';
import { compileStructurePreview, saveStructureAddon } from './compile-sculta-client';
import { structureCad, type StructureKind } from './structure-cad';
import { estimateStructureFromPhoto } from './structure-fit-client';
import {
  previewStructureMount,
  structureHostSize,
  type StructureAddon,
  type StructureMount,
} from './structure-mount';
import { useWallDone, type WallDoneRef } from './wall-edit-session';
import { WALL_IMAGE_ACCEPT } from './wall-image';
import styles from './StructureAddonStudio.module.css';

type PreviewView = 'front' | 'side' | 'top';
type PhotoFitMode = 'selected' | 'auto';
type PreviewStatus =
  | { state: 'idle' }
  | { state: 'loading' }
  | {
      state: 'ready';
      parts: number;
      clashes: number;
      verified: boolean;
      engine: string;
      overallMm: [number, number, number];
      booleanApproximate: boolean;
      lintFindings: ScultaLintFinding[];
      warnings: string[];
    }
  | { state: 'error'; message: string };

const MIN_CLEAR_HEADROOM_MM = 2100;
const SHARED_PARAM_KEYS = ['W', 'D', 'H', 'WAVE', 'PEAK', 'RADIUS', 'LED'] as const;

function defaultParamsForHost(
  nodes: Record<string, Record<string, unknown> | undefined>,
  hostId: string,
  kind: StructureKind,
  face: StructureMount['face'],
): Record<string, number> {
  const host = nodes[hostId];
  const wallSide: 'front' | 'back' = face === 'back' ? 'back' : 'front';
  const size = structureHostSize(nodes, hostId, wallSide);
  if (!size) return structureCad({ kind, params: {} }).params;

  if (host?.type === 'wall') {
    return structureCad({
      kind,
      params: {
        W: Math.round(Math.min(12000, Math.max(800, size.width * 0.7))),
        H: Math.round(Math.min(6000, Math.max(650, size.height))),
        D: 1800,
      },
    }).params;
  }

  return structureCad({
    kind,
    params: {
      W: Math.round(Math.min(12000, Math.max(800, size.width + 600))),
      H: Math.round(Math.min(6000, Math.max(650, Math.max(size.height + 900, 2400)))),
      D: Math.round(Math.min(6000, Math.max(300, Math.max(size.depth + 400, 1400)))),
    },
  }).params;
}

export function StructureAddonStudio({
  hostId,
  itemId,
  initialAddon,
  initialFace,
  nodes,
  done,
  onInvalidate,
  onCancel,
  onSaved,
  headerSlot,
  savedManifest,
}: {
  hostId: string;
  itemId?: string;
  initialAddon?: StructureAddon;
  initialFace?: StructureMount['face'];
  nodes: Record<string, Record<string, unknown> | undefined>;
  done?: WallDoneRef;
  onInvalidate?: () => void;
  onCancel?: () => void;
  onSaved?: (nodeId: string) => void;
  headerSlot?: ReactNode;
  savedManifest?: FabricationAssemblyManifest;
}) {
  const host = nodes[hostId];
  const isWallHost = host?.type === 'wall';
  const initialMount: StructureMount = initialAddon?.mount ?? {
    face: isWallHost && initialFace !== 'back' ? 'front' : (initialFace ?? 'front'),
    offsetXmm: 0,
    offsetYmm: 0,
    offsetZmm: 0,
  };

  const [kind, setKind] = useState<StructureKind>(() => initialAddon?.design.kind ?? 'canopy');
  const [photoFitMode, setPhotoFitMode] = useState<PhotoFitMode>('selected');
  const [mount, setMount] = useState<StructureMount>(() => ({ ...initialMount }));
  const [params, setParams] = useState<Record<string, number>>(() =>
    initialAddon
      ? { ...initialAddon.design.params }
      : defaultParamsForHost(nodes, hostId, 'canopy', initialMount.face),
  );
  const [view, setView] = useState<PreviewView>('front');
  const [preview, setPreview] = useState<PreviewStatus>({ state: 'idle' });
  const [saving, setSaving] = useState(false);
  const [estimating, setEstimating] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);

  const fileRef = useRef<HTMLInputElement>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const saveAbortRef = useRef<AbortController | null>(null);
  const estimateAbortRef = useRef<AbortController | null>(null);
  const lastVerifiedScriptRef = useRef<string>('');

  useLayoutEffect(() => {
    return () => {
      previewAbortRef.current?.abort();
      saveAbortRef.current?.abort();
      estimateAbortRef.current?.abort();
    };
  }, []);

  const cad = useMemo(() => structureCad({ kind, params }), [kind, params]);

  const placement = useMemo(
    () => previewStructureMount(nodes, hostId, { kind, params: cad.params }, mount, itemId),
    [nodes, hostId, kind, cad.params, mount, itemId],
  );

  // Debounced live 3D CAD verification via compileStructurePreview with strict AbortSignal cancellation.
  useEffect(() => {
    if (placement.errors.length > 0 || saving) {
      previewAbortRef.current?.abort();
      previewAbortRef.current = null;
      return;
    }
    if (lastVerifiedScriptRef.current === cad.script) return;

    const controller = new AbortController();
    previewAbortRef.current?.abort();
    previewAbortRef.current = controller;

    const timer = window.setTimeout(() => {
      if (controller.signal.aborted) return;
      setPreview({ state: 'loading' });
      void compileStructurePreview({ kind, params: cad.params }, { signal: controller.signal })
        .then((compiled) => {
          if (controller.signal.aborted) return;
          lastVerifiedScriptRef.current = cad.script;
          setPreview({
            state: 'ready',
            parts: compiled.manifest.parts.reduce((acc, p) => acc + p.qty, 0),
            clashes: compiled.manifest.clashCount,
            verified: Boolean(compiled.manifest.verified),
            engine: compiled.engine,
            overallMm: compiled.manifest.overallMm,
            booleanApproximate: Boolean(compiled.booleanApproximate || compiled.manifest.booleanApproximate),
            lintFindings: compiled.lintFindings ?? compiled.manifest.lintFindings ?? [],
            warnings: compiled.manifest.warnings ?? [],
          });
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          setPreview({
            state: 'error',
            message: err instanceof Error ? err.message : 'Preview verification unavailable.',
          });
        });
    }, 350);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [cad.script, kind, cad.params, placement.errors.length, saving]);

  function handleKindChange(nextKind: StructureKind) {
    if (nextKind === kind) return;
    const preserved: Record<string, number> = {};
    for (const key of SHARED_PARAM_KEYS) {
      if (Number.isFinite(cad.params[key])) preserved[key] = cad.params[key];
    }
    setKind(nextKind);
    setParams(structureCad({ kind: nextKind, params: preserved }).params);
    setDirty(true);
    setNote('');
    setError('');
  }

  function updateParam(name: string, value: number) {
    if (!Number.isFinite(value)) return;
    setParams((prev) => ({ ...prev, [name]: value }));
    setDirty(true);
    setError('');
  }

  function updateOffset(axis: 'offsetXmm' | 'offsetYmm' | 'offsetZmm', value: number) {
    if (!Number.isFinite(value)) return;
    setMount((prev) => ({ ...prev, [axis]: Math.round(value) }));
    setDirty(true);
    setError('');
  }

  function resetRibOffsets() {
    setParams((prev) => {
      const next = { ...prev };
      for (const rib of cad.ribs) delete next[rib.name];
      return next;
    });
    setDirty(true);
  }

  async function handleEstimateFromPhoto(file?: File) {
    if (!file || saving) return;
    estimateAbortRef.current?.abort();
    const controller = new AbortController();
    estimateAbortRef.current = controller;
    setEstimating(true);
    setError('');
    setNote('');
    try {
      // Keep metric scale strictly anchored to the current host/editable dimensions.
      // Respect the explicit user mode (Canopy/Shell) unless Auto-detect is chosen.
      const scale = { width: cad.params.W, height: cad.params.H, depth: cad.params.D };
      const preferred: 'auto' | StructureKind = photoFitMode === 'auto' ? 'auto' : kind;
      const fit = await estimateStructureFromPhoto(file, preferred, scale, controller.signal);
      if (controller.signal.aborted) return;
      const nextParams = structureCad({ kind: fit.kind, params: fit.params }).params;
      setKind(fit.kind);
      setParams(nextParams);
      setDirty(true);
      setNote(
        `Estimated ${fit.kind === 'canopy' ? 'Parametric Ribbed Canopy' : 'Biomorphic Monolithic Shell'} from photo (${fit.coverage}% edge-column coverage). All millimeter controls remain editable.`,
      );
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : 'Could not estimate parameters from this photo.');
    } finally {
      if (estimateAbortRef.current === controller) estimateAbortRef.current = null;
      if (!controller.signal.aborted) setEstimating(false);
    }
  }

  const canSave = !saving && !estimating && placement.errors.length === 0;

  async function handleSave(close?: () => void) {
    if (!canSave) return;
    previewAbortRef.current?.abort();
    saveAbortRef.current?.abort();
    const controller = new AbortController();
    saveAbortRef.current = controller;
    setSaving(true);
    setError('');
    try {
      const { nodeId } = await saveStructureAddon({
        hostId,
        itemId,
        design: { kind, params: cad.params },
        mount,
        signal: controller.signal,
        isCurrent: () => !controller.signal.aborted,
        onInvalidate,
      });
      if (controller.signal.aborted) return;
      lastVerifiedScriptRef.current = cad.script;
      setDirty(false);
      setNote(itemId ? 'Structure add-on updated.' : 'Structure add-on attached.');
      onSaved?.(nodeId);
      close?.();
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : 'Could not save structure add-on.');
    } finally {
      if (saveAbortRef.current === controller) saveAbortRef.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  useWallDone(
    done,
    dirty && (canSave || saving)
      ? async (close) => {
          if (saving) return;
          await handleSave(close);
        }
      : undefined,
  );

  if (!host) {
    return (
      <section className={styles.studio} aria-label="Structure Add-on Studio">
        {headerSlot}
        <p className={styles.error} role="alert">
          The host wall or item is no longer available. Select a host to attach a structure.
        </p>
      </section>
    );
  }

  const W = cad.params.W;
  const D = cad.params.D;
  const H = cad.params.H;
  const viewW = view === 'side' ? D : W;
  const viewH = view === 'top' ? D : H;
  const padX = Math.max(40, viewW * 0.06);
  const padY = Math.max(40, viewH * 0.06);
  const activePaths = cad.paths[view];
  const hasRibOverrides = cad.ribs.some((r) => r.value !== 0);
  const totalSavedPieces = savedManifest?.parts.reduce((acc, p) => acc + p.qty, 0) ?? 0;
  const lowHeadroomWarning =
    kind === 'canopy' && typeof cad.headroomMm === 'number' && cad.headroomMm < MIN_CLEAR_HEADROOM_MM
      ? `Low clear headroom (${Math.round(cad.headroomMm)} mm < ${MIN_CLEAR_HEADROOM_MM} mm minimum). Increase Height or reduce Wave, Radius, or Rib thickness.`
      : null;

  const previewWarnings: string[] = [];
  if (lowHeadroomWarning) previewWarnings.push(lowHeadroomWarning);
  for (const w of placement.warnings) {
    if (!previewWarnings.includes(w)) previewWarnings.push(w);
  }
  if (preview.state === 'ready') {
    for (const w of preview.warnings) {
      if (!previewWarnings.includes(w)) previewWarnings.push(w);
    }
    if (preview.warnings.length === 0) {
      if (preview.booleanApproximate) {
        previewWarnings.push(
          'CAD boolean used an approximate fallback; review geometry or adjust thickness/profile before fabrication.',
        );
      }
      for (const f of preview.lintFindings) {
        if (f.severity !== 'warn') continue;
        const msg = `CAD lint (${f.part || f.code}): ${f.message}`;
        if (!previewWarnings.includes(msg)) previewWarnings.push(msg);
      }
    }
  }
  const previewNeedsReview =
    preview.state === 'ready' && (preview.clashes > 0 || !preview.verified || previewWarnings.length > 0);
  const reviewWarningCount = Math.max(previewWarnings.length, preview.state === 'ready' && !preview.verified ? 1 : 0);

  return (
    <section className={styles.studio} aria-label="Parametric Structure Add-on Studio">
      {headerSlot}
      <div className={styles.header}>
        <strong>{itemId ? 'Edit Structure Add-on' : 'Attach Structure Add-on'}</strong>
        {preview.state === 'loading' && (
          <span className={`${styles.badge} ${styles.badgeMuted}`}>
            <Loader2 size={11} className="animate-spin" /> Checking 3D…
          </span>
        )}
        {preview.state === 'ready' && (
          <span className={`${styles.badge} ${previewNeedsReview ? styles.badgeWarn : ''}`}>
            {!previewNeedsReview ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}
            {preview.clashes > 0
              ? `${preview.clashes} Clash${preview.clashes === 1 ? '' : 'es'}`
              : previewNeedsReview
                ? `Review required (${reviewWarningCount} ${reviewWarningCount === 1 ? 'warning' : 'warnings'})`
                : `3D Verified · ${preview.parts} pcs`}
          </span>
        )}
        {preview.state === 'error' && (
          <span className={`${styles.badge} ${styles.badgeWarn}`} title={preview.message}>
            <AlertTriangle size={11} /> Worker check failed
          </span>
        )}
      </div>

      <div className={styles.previewCard}>
        <div className={styles.viewBar}>
          <div className={styles.viewTabs} role="group" aria-label="Orthographic preview">
            {(['front', 'side', 'top'] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setView(v)}
              >
                {v === 'front' ? 'Front' : v === 'side' ? 'Side' : 'Top'}
              </button>
            ))}
          </div>
          <span style={{ fontSize: 10.5, color: '#475569' }}>
            {W} × {D} × {H} mm
          </span>
        </div>
        <svg
          className={styles.svg}
          viewBox={`${-padX} ${-padY} ${viewW + padX * 2} ${viewH + padY * 2}`}
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label={`${kind === 'canopy' ? 'Parametric Ribbed Canopy' : 'Biomorphic Monolithic Shell'} ${view} orthographic preview`}
        >
          <rect
            x={0}
            y={0}
            width={viewW}
            height={viewH}
            fill="none"
            stroke="#cbd5e1"
            strokeDasharray="32 24"
            vectorEffect="non-scaling-stroke"
          />
          {activePaths.map((poly, idx) => (
            <polygon
              key={idx}
              points={poly.map(([x, y]) => `${x},${y}`).join(' ')}
              fill={kind === 'canopy' ? 'rgba(186, 122, 71, 0.22)' : 'rgba(148, 163, 184, 0.22)'}
              stroke={kind === 'canopy' ? '#925425' : '#334155'}
              strokeWidth={1.2}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        <div className={styles.dims}>
          <span>{view === 'front' ? `Width ${W} mm` : view === 'side' ? `Projection ${D} mm` : `Width ${W} mm`}</span>
          <span>
            {view === 'top'
              ? `Projection ${D} mm`
              : kind === 'canopy' && typeof cad.headroomMm === 'number'
                ? `Height ${H} mm · Clear ${Math.round(cad.headroomMm)} mm`
                : `Height ${H} mm`}
          </span>
        </div>
      </div>

      <fieldset disabled={saving || estimating}>
        <label className={styles.field}>
          Design type
          <select
            aria-label="Structure design type"
            value={kind}
            onChange={(e) => handleKindChange(e.target.value as StructureKind)}
          >
            <option value="canopy">Parametric Ribbed Canopy</option>
            <option value="shell">Biomorphic Monolithic Shell</option>
          </select>
        </label>

        <label className={styles.field}>
          Mount on {isWallHost ? 'wall face' : 'host item'}
          <select
            aria-label="Host attachment face"
            value={mount.face}
            onChange={(e) => {
              setMount((prev) => ({ ...prev, face: e.target.value as StructureMount['face'] }));
              setDirty(true);
              setError('');
            }}
          >
            <option value="front">Front face</option>
            <option value="back">Back face</option>
            {!isWallHost && <option value="top">Top surface</option>}
            {!isWallHost && <option value="surround">Surround host</option>}
          </select>
        </label>

        <div className={styles.offsets}>
          <label className={styles.offsetCell}>
            Offset X (mm)
            <input
              type="number"
              step={10}
              value={mount.offsetXmm}
              onChange={(e) => updateOffset('offsetXmm', Number(e.target.value))}
            />
          </label>
          <label className={styles.offsetCell}>
            Offset Y (mm)
            <input
              type="number"
              step={10}
              value={mount.offsetYmm}
              onChange={(e) => updateOffset('offsetYmm', Number(e.target.value))}
            />
          </label>
          <label className={styles.offsetCell}>
            Offset Z (mm)
            <input
              type="number"
              step={10}
              value={mount.offsetZmm}
              onChange={(e) => updateOffset('offsetZmm', Number(e.target.value))}
            />
          </label>
        </div>

        <div className={styles.photoRow}>
          <input
            ref={fileRef}
            type="file"
            accept={WALL_IMAGE_ACCEPT}
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              void handleEstimateFromPhoto(file);
            }}
          />
          <select
            aria-label="Photo estimation mode"
            className={styles.photoModeSelect}
            value={photoFitMode}
            onChange={(e) => setPhotoFitMode(e.target.value as PhotoFitMode)}
          >
            <option value="selected">Keep {kind === 'canopy' ? 'Canopy' : 'Shell'}</option>
            <option value="auto">Auto-detect</option>
          </select>
          <button
            type="button"
            className={styles.secondaryBtn}
            style={{ flex: 1 }}
            onClick={() => fileRef.current?.click()}
          >
            {estimating ? <Loader2 size={12} className="animate-spin" /> : <Camera size={12} />}
            {estimating ? 'Estimating…' : 'Estimate from Photo'}
          </button>
        </div>

        <div className={styles.paramList}>
          {cad.paramSchema.map((spec) => {
            if (spec.name === 'LED') {
              return (
                <label key={spec.name} className={styles.toggle}>
                  <input
                    type="checkbox"
                    checked={spec.value === 1}
                    onChange={(e) => updateParam('LED', e.target.checked ? 1 : 0)}
                  />
                  Warm LED lighting (2700K)
                </label>
              );
            }
            if (spec.name === 'RING_LED') {
              if ((cad.params.OCULUS ?? 0) < 20) return null;
              const disabled = spec.max === 0;
              return (
                <label key={spec.name} className={styles.toggle} style={disabled ? { opacity: 0.55 } : undefined}>
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={!disabled && spec.value === 1}
                    onChange={(e) => updateParam('RING_LED', e.target.checked ? 1 : 0)}
                  />
                  Luminous oculus ring LED{disabled ? ' (enable Warm LED)' : ''}
                </label>
              );
            }
            if (spec.name === 'SUPPORT') {
              return (
                <label key={spec.name} className={styles.field}>
                  Post layout
                  <select
                    aria-label="Post layout"
                    value={spec.value}
                    onChange={(e) => updateParam('SUPPORT', Number(e.target.value))}
                  >
                    <option value={2}>Both sides</option>
                    <option value={0}>Left posts only</option>
                    <option value={1}>Right posts only</option>
                  </select>
                </label>
              );
            }
            const unitStr = spec.unit ? ` (${spec.unit})` : '';
            return (
              <label key={spec.name} className={styles.paramRow}>
                <span className={styles.paramLabel} title={`${spec.label}${unitStr}`}>
                  {spec.label}
                  {unitStr}
                </span>
                <input
                  type="range"
                  min={spec.min}
                  max={spec.max}
                  step={spec.step}
                  value={spec.value}
                  onChange={(e) => updateParam(spec.name, Number(e.target.value))}
                />
                <input
                  type="number"
                  min={spec.min}
                  max={spec.max}
                  step={spec.step}
                  value={spec.value}
                  aria-label={`${spec.label}${unitStr}`}
                  onChange={(e) => updateParam(spec.name, Number(e.target.value))}
                />
              </label>
            );
          })}
        </div>

        {kind === 'canopy' && cad.ribs.length > 0 && (
          <details className={styles.details}>
            <summary>
              Per-rib bow offsets ({cad.ribs.length} ribs{hasRibOverrides ? ' · customized' : ''})
            </summary>
            <div className={styles.ribGrid}>
              {cad.ribs.map((rib, idx) => (
                <label key={rib.name} className={styles.paramRow}>
                  <span className={styles.paramLabel}>Rib {idx + 1} (mm)</span>
                  <input
                    type="range"
                    min={rib.min}
                    max={rib.max}
                    step={1}
                    value={rib.value}
                    onChange={(e) => updateParam(rib.name, Number(e.target.value))}
                  />
                  <input
                    type="number"
                    min={rib.min}
                    max={rib.max}
                    step={1}
                    value={rib.value}
                    aria-label={`Rib ${idx + 1} bow offset mm`}
                    onChange={(e) => updateParam(rib.name, Number(e.target.value))}
                  />
                </label>
              ))}
            </div>
            {hasRibOverrides && (
              <button
                type="button"
                className={styles.secondaryBtn}
                style={{ marginTop: 6, width: '100%' }}
                onClick={resetRibOffsets}
              >
                <RotateCcw size={11} /> Reset rib offsets
              </button>
            )}
          </details>
        )}
      </fieldset>

      {savedManifest && (
        <details className={styles.details}>
          <summary>
            Working Cut List ({savedManifest.parts.length} rows · {totalSavedPieces} pcs)
          </summary>
          <div className={styles.cutList}>
            {savedManifest.parts.slice(0, 12).map((pt) => (
              <div key={pt.partTag} className={styles.cutRow}>
                <span style={{ fontWeight: 600, color: '#0f172a' }}>
                  {pt.partTag} {pt.name}
                </span>
                <span style={{ color: '#334155', whiteSpace: 'nowrap' }}>
                  {pt.qty}× {Math.round(pt.cutMm[0])}×{Math.round(pt.cutMm[1])}×{Math.round(pt.cutMm[2])}
                </span>
              </div>
            ))}
            {savedManifest.parts.length > 12 && (
              <div style={{ color: '#64748b', marginTop: 3 }}>
                +{savedManifest.parts.length - 12} more parts in Cutting List Excel &amp; J-10x sheets
              </div>
            )}
          </div>
        </details>
      )}

      {placement.errors.map((msg, i) => (
        <p key={`err-${i}`} className={styles.error} role="alert">
          {msg}
        </p>
      ))}
      {previewWarnings.slice(0, 5).map((msg, i) => (
        <p key={`warn-${i}`} className={styles.warn}>
          {msg}
        </p>
      ))}
      {previewWarnings.length > 5 && (
        <p className={styles.warn}>+{previewWarnings.length - 5} more workshop review warnings in fabrication exports.</p>
      )}
      {note && <p className={styles.info}>{note}</p>}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}

      <div className={styles.actions}>
        <button
          type="button"
          className={styles.primaryBtn}
          disabled={!canSave}
          onClick={() => void handleSave()}
        >
          {saving ? <Loader2 size={13} className="animate-spin" /> : null}
          {saving ? 'Building 3D CAD…' : itemId ? 'Save Structure' : 'Apply Structure'}
        </button>
        {onCancel && (
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => {
              previewAbortRef.current?.abort();
              saveAbortRef.current?.abort();
              estimateAbortRef.current?.abort();
              onCancel();
            }}
          >
            Cancel
          </button>
        )}
      </div>
    </section>
  );
}
