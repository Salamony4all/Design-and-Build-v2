// apps/design-build-editor/src/features/sculta/BoothProcessInspector.tsx
// Reusable Side-by-Side Comparison Modal + Per-Booth Build Process & Edit History
// Inspector shown whenever the user selects any AI-built booth in the 3D scene
// (even after creating additional booths or switching selections).

'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Clock,
  Download,
  History,
  Loader2,
  Maximize2,
  MinusCircle,
  Play,
  ShieldCheck,
  Sparkles,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';
import { useScene } from '@pascal-app/core';
import type { ScultaAssemblyMetadata } from 'design-build-export-services';
import {
  countRemainingBoothStages,
  readBoothProcessFromNode,
  type BoothDesignCheckRecord,
  type BoothEditLogEntry,
  type BoothStageProgressRecord,
  type PersistedBoothProcess,
} from './booth-process-state';
import {
  reconstructResumeCheckpointFromNode,
  runBoothDesignCheckAndDevelop,
  runProgressiveScultaBoothBuild,
  runProgressiveScultaPolish,
} from './booth-builder-client';
import { exportSelectedItem3D, type Item3DExportFormat } from './model-3d-export';
import { hasExternalMeshLoad, isDeformedMeshOnlySculta } from './geometry-revision';

export interface BoothSideBySideModalProps {
  title: string;
  summary?: string;
  refImageDataUrl?: string;
  cadPngDataUrl?: string;
  stages?: BoothStageProgressRecord[];
  designChecks?: BoothDesignCheckRecord[];
  editHistory?: BoothEditLogEntry[];
  nodeId?: string;
  meshOnlyDeformed?: boolean;
  initialMode?: 'split' | 'cad';
  onClose: () => void;
}

function formatEditTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function editKindBadge(kind: BoothEditLogEntry['kind']): { label: string; bg: string; fg: string } {
  switch (kind) {
    case 'design-check':
      return { label: 'Design Check', bg: 'rgba(14,165,233,0.14)', fg: '#0369a1' };
    case 'develop':
      return { label: 'Dev Loop', bg: 'rgba(16,185,129,0.14)', fg: '#047857' };
    case 'geometry-edit':
      return { label: 'Geometry Edit', bg: 'rgba(37,99,235,0.12)', fg: '#1d4ed8' };
    case 'polish':
      return { label: '1:1 Polish', bg: 'rgba(15,118,110,0.12)', fg: '#0f766e' };
    case 'resume':
      return { label: 'Resumed', bg: 'rgba(217,119,6,0.14)', fg: '#b45309' };
    case 'param-edit':
      return { label: 'Dimensions', bg: 'rgba(124,58,237,0.12)', fg: '#6d28d9' };
    case 'ai-refine':
      return { label: 'AI Refine', bg: 'rgba(15,118,110,0.12)', fg: '#0f766e' };
    default:
      return { label: 'AI Build', bg: 'rgba(100,116,139,0.12)', fg: '#334155' };
  }
}

function StageStatusIcon({ status }: { status: BoothStageProgressRecord['status'] }) {
  if (status === 'done') return <CheckCircle2 size={11} color="#0f766e" style={{ flexShrink: 0 }} />;
  if (status === 'running') return <Loader2 size={11} className="animate-spin" color="#2563eb" style={{ flexShrink: 0 }} />;
  if (status === 'skipped') return <MinusCircle size={11} color="#64748b" style={{ flexShrink: 0 }} />;
  if (status === 'failed') return <XCircle size={11} color="#b91c1c" style={{ flexShrink: 0 }} />;
  return <Circle size={10} color="#94a3b8" style={{ flexShrink: 0 }} />;
}

/**
 * Full-screen Side-by-Side Comparison Modal showing:
 *   - Reference Photo ↔ 4-View Sculta CAD Render (Iso / Top / Front / Side)
 *   - Processed stage checklist & edit history log for THIS specific booth
 *   - One-click .GLB / .STEP / .OBJ / .PNG downloads
 */
export function BoothSideBySideModal({
  title,
  summary,
  refImageDataUrl,
  cadPngDataUrl,
  stages,
  designChecks,
  editHistory,
  nodeId,
  meshOnlyDeformed,
  initialMode,
  onClose,
}: BoothSideBySideModalProps) {
  const [compareMode, setCompareMode] = useState<'split' | 'cad'>(
    initialMode ?? (refImageDataUrl && cadPngDataUrl ? 'split' : 'cad'),
  );
  const [exportBusy, setExportBusy] = useState<Item3DExportFormat | null>(null);
  const [exportErr, setExportErr] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleExport = async (fmt: Item3DExportFormat) => {
    if (!nodeId || exportBusy) return;
    setExportBusy(fmt);
    setExportErr(null);
    try {
      await exportSelectedItem3D(nodeId, fmt);
    } catch (err) {
      setExportErr(err instanceof Error ? err.message : `Export .${fmt.toUpperCase()} failed.`);
    } finally {
      setExportBusy(null);
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${title} Side-by-Side Process Preview`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(15, 23, 42, 0.72)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        style={{
          width: 'min(1060px, 95vw)',
          maxHeight: '92vh',
          background: '#ffffff',
          borderRadius: 14,
          boxShadow: '0 24px 64px rgba(15, 23, 42, 0.4)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '12px 16px',
            borderBottom: '1px solid #e2e8f0',
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: '#0f172a' }}>{title}</div>
            {summary && (
              <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>{summary}</div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
            {refImageDataUrl && cadPngDataUrl && (
              <div
                style={{
                  display: 'inline-flex',
                  borderRadius: 7,
                  border: '1px solid #cbd5e1',
                  overflow: 'hidden',
                  fontSize: 11,
                }}
              >
                <button
                  type="button"
                  onClick={() => setCompareMode('split')}
                  style={{
                    padding: '5px 9px',
                    border: 'none',
                    cursor: 'pointer',
                    fontWeight: 600,
                    background: compareMode === 'split' ? '#0f172a' : '#fff',
                    color: compareMode === 'split' ? '#fff' : '#334155',
                  }}
                >
                  Side-by-Side
                </button>
                <button
                  type="button"
                  onClick={() => setCompareMode('cad')}
                  style={{
                    padding: '5px 9px',
                    border: 'none',
                    cursor: 'pointer',
                    fontWeight: 600,
                    background: compareMode === 'cad' ? '#0f172a' : '#fff',
                    color: compareMode === 'cad' ? '#fff' : '#334155',
                  }}
                >
                  4-View CAD
                </button>
              </div>
            )}
            {nodeId &&
              (['glb', 'step', 'obj'] as const).map((fmt) => {
                const blocked = fmt === 'step' && Boolean(meshOnlyDeformed);
                return (
                  <button
                    key={fmt}
                    type="button"
                    disabled={exportBusy !== null || blocked}
                    onClick={() => void handleExport(fmt)}
                    title={
                      blocked
                        ? 'Unavailable for curved, bas-relief, sculpted, or photo-skinned mesh-only assemblies — export .GLB or .OBJ instead'
                        : `Download this 3D booth as .${fmt.toUpperCase()}`
                    }
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '5px 9px',
                      borderRadius: 7,
                      border: '1px solid #cbd5e1',
                      background: '#f8fafc',
                      color: '#0f172a',
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: blocked ? 'not-allowed' : 'pointer',
                      ...(blocked ? { opacity: 0.45 } : {}),
                    }}
                  >
                    {exportBusy === fmt ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                    .{fmt.toUpperCase()}
                  </button>
                );
              })}
            {cadPngDataUrl && (
              <a
                href={cadPngDataUrl}
                download={`${title.replace(/[^a-z0-9_-]+/gi, '_')}_4view.png`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '5px 9px',
                  borderRadius: 7,
                  border: '1px solid #cbd5e1',
                  background: '#f8fafc',
                  color: '#0f172a',
                  fontSize: 11,
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                <Download size={12} /> PNG
              </a>
            )}
            <button
              type="button"
              aria-label="Close preview"
              onClick={onClose}
              style={{
                border: 'none',
                background: '#f1f5f9',
                color: '#0f172a',
                borderRadius: 7,
                width: 30,
                height: 30,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Body: Side-by-Side Images + Process Stages & Edit Details */}
        <div style={{ padding: 16, overflowY: 'auto', background: '#f8fafc', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {exportErr && (
            <div style={{ fontSize: 11, color: '#b91c1c', background: 'rgba(220,38,38,0.08)', padding: '6px 10px', borderRadius: 7 }}>
              {exportErr}
            </div>
          )}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns:
                compareMode === 'split' && refImageDataUrl && cadPngDataUrl ? '1fr 1fr' : '1fr',
              gap: 14,
              alignItems: 'center',
            }}
          >
            {refImageDataUrl && (compareMode === 'split' || !cadPngDataUrl) && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase' }}>
                  Reference Photo
                </div>
                <img
                  src={refImageDataUrl}
                  alt="Reference photo"
                  style={{
                    width: '100%',
                    maxHeight: '56vh',
                    objectFit: 'contain',
                    borderRadius: 10,
                    border: '1px solid #e2e8f0',
                    background: '#0f172a',
                  }}
                />
              </div>
            )}
            {cadPngDataUrl && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase' }}>
                  4-View Sculta CAD Render (Iso / Top / Front / Side)
                </div>
                <img
                  src={cadPngDataUrl}
                  alt="4-View Sculta CAD render"
                  style={{
                    width: '100%',
                    maxHeight: '56vh',
                    objectFit: 'contain',
                    borderRadius: 10,
                    border: '1px solid #e2e8f0',
                    background: '#ffffff',
                  }}
                />
              </div>
            )}
          </div>

          {designChecks && designChecks.length > 0 && (() => {
            const latest = designChecks[designChecks.length - 1]!;
            const trail = designChecks
              .map((d) => (d.scored !== false && d.score !== null ? `${d.score}%` : 'Unscored'))
              .join(' → ');
            const badgeText = latest.passed
              ? `Score: ${trail} ✓ Passed`
              : latest.scored === false || latest.score === null
                ? 'Visual Unscored · Geometry Only'
                : latest.visualPassed && latest.fabricationReady === false
                  ? `Visual ${latest.score}% · Fabrication Review`
                  : `Score: ${trail} · Developing`;
            return (
              <div
                style={{
                  background: '#ffffff',
                  border: `1px solid ${latest.passed ? 'rgba(15,118,110,0.3)' : 'rgba(217,119,6,0.35)'}`,
                  borderRadius: 10,
                  padding: '10px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: '#0f172a', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <ShieldCheck size={13} color={latest.passed ? '#0f766e' : '#b45309'} />
                    Design Check &amp; Developing Loop ({designChecks.length} check{designChecks.length === 1 ? '' : 's'})
                  </span>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 99,
                      background: latest.passed ? 'rgba(15,118,110,0.12)' : 'rgba(217,119,6,0.15)',
                      color: latest.passed ? '#0f766e' : '#92400e',
                    }}
                  >
                    {badgeText}
                  </span>
                </div>
                <div style={{ fontSize: 11, color: '#334155' }}>{latest.verdict}</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8, fontSize: 10.5 }}>
                  {latest.matchedFeatures.length > 0 && (
                    <div>
                      <div style={{ fontWeight: 700, color: '#0f766e', marginBottom: 2 }}>Matched Features</div>
                      <ul style={{ margin: '0 0 0 14px', padding: 0, color: '#334155' }}>
                        {latest.matchedFeatures.map((m, i) => <li key={i}>{m}</li>)}
                      </ul>
                    </div>
                  )}
                  {latest.missingFeatures.length > 0 && (
                    <div>
                      <div style={{ fontWeight: 700, color: '#b45309', marginBottom: 2 }}>Remaining Gaps</div>
                      <ul style={{ margin: '0 0 0 14px', padding: 0, color: '#334155' }}>
                        {latest.missingFeatures.map((m, i) => <li key={i}>{m}</li>)}
                      </ul>
                    </div>
                  )}
                  {latest.geometryFixes.length > 0 && (
                    <div>
                      <div style={{ fontWeight: 700, color: '#1d4ed8', marginBottom: 2 }}>Geometry / Clash Notes</div>
                      <ul style={{ margin: '0 0 0 14px', padding: 0, color: '#334155' }}>
                        {latest.geometryFixes.map((m, i) => <li key={i}>{m}</li>)}
                      </ul>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {((stages && stages.length > 0) || (editHistory && editHistory.length > 0)) && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  stages?.length && editHistory?.length ? '1fr 1fr' : '1fr',
                gap: 12,
              }}
            >
              {stages && stages.length > 0 && (
                <div
                  style={{
                    background: '#ffffff',
                    border: '1px solid #e2e8f0',
                    borderRadius: 10,
                    padding: '10px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                  }}
                >
                  <div style={{ fontSize: 11, fontWeight: 700, color: '#0f172a' }}>
                    Processed Build Stages ({stages.filter((s) => s.status === 'done').length}/{stages.filter((s) => s.status !== 'skipped').length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    {stages.map((st) => (
                      <div
                        key={st.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          fontSize: 11,
                          padding: '2px 0',
                          borderBottom: '1px solid #f1f5f9',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#0f172a', fontWeight: 500 }}>
                          <StageStatusIcon status={st.status} />
                          {st.shortLabel}
                        </span>
                        {st.detail && (
                          <span style={{ fontSize: 10, color: st.status === 'failed' ? '#b91c1c' : '#64748b' }}>
                            {st.detail}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {editHistory && editHistory.length > 0 && (
                <div
                  style={{
                    background: '#ffffff',
                    border: '1px solid #e2e8f0',
                    borderRadius: 10,
                    padding: '10px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ fontSize: 11, fontWeight: 700, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 5 }}>
                    <History size={12} /> Build &amp; Editing Details ({editHistory.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 200, overflowY: 'auto' }}>
                    {[...editHistory].reverse().map((ev) => {
                      const badge = editKindBadge(ev.kind);
                      return (
                        <div
                          key={ev.id}
                          style={{
                            fontSize: 10.5,
                            padding: '5px 7px',
                            borderRadius: 7,
                            background: '#f8fafc',
                            border: '1px solid #e2e8f0',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 2 }}>
                            <span
                              style={{
                                fontSize: 9.5,
                                fontWeight: 700,
                                padding: '1px 6px',
                                borderRadius: 99,
                                background: badge.bg,
                                color: badge.fg,
                              }}
                            >
                              {badge.label}
                            </span>
                            <span style={{ fontSize: 9.5, color: '#64748b' }}>
                              {formatEditTimestamp(ev.at)}
                              {typeof ev.partCount === 'number'
                                ? ` · ${ev.partCount} parts${typeof ev.clashCount === 'number' ? ` · ${ev.clashCount === 0 ? '0 clash' : `${ev.clashCount} overlap`}` : ''}`
                                : ''}
                            </span>
                          </div>
                          <div style={{ color: '#0f172a', fontWeight: 500 }}>{ev.summary}</div>
                          {ev.details && ev.details.length > 0 && (
                            <ul style={{ margin: '3px 0 0 14px', padding: 0, color: '#475569', fontSize: 10 }}>
                              {ev.details.map((d, idx) => (
                                <li key={idx}>{d}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Compact & interactive per-booth Process Inspector shown inside
 * SelectionPropertiesPanel whenever ANY AI-built booth is selected in 3D.
 * Displays its saved Side-by-Side thumbnails, processed stage checklist,
 * full editing history, and direct Resume / Refine 1:1 / Edit Geometry triggers.
 */
export function BoothProcessInspector({
  itemId,
  compact = false,
  onOpenGeometryEditor,
  onInvalidate,
}: {
  itemId: string;
  compact?: boolean;
  onOpenGeometryEditor?: () => void;
  onInvalidate?: () => void;
}) {
  const nodes = useScene((s) => s.nodes) as unknown as Record<string, Record<string, unknown> | undefined>;
  const node = nodes[itemId];
  const proc: PersistedBoothProcess | null = readBoothProcessFromNode(node);
  const meta = (node?.metadata ?? {}) as Record<string, unknown>;
  const sculta = meta.scultaAssembly as ScultaAssemblyMetadata | undefined;

  const [modalOpen, setModalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [liveStatus, setLiveStatus] = useState<string | null>(null);
  const [liveStages, setLiveStages] = useState<BoothStageProgressRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refineNote, setRefineNote] = useState('');

  useEffect(() => {
    setModalOpen(false);
    setBusy(false);
    setLiveStatus(null);
    setLiveStages(null);
    setError(null);
    setRefineNote('');
  }, [itemId]);

  if (!node || !proc) return null;

  const isHybridMeshOnly = hasExternalMeshLoad(sculta?.sourceScript);
  const meshOnlyDeformed = isDeformedMeshOnlySculta(sculta);
  const stages = liveStages ?? proc.stages;
  const remaining = countRemainingBoothStages(proc);
  const m = sculta?.manifest;
  const dimsLabel = m
    ? `${(m.overallMm[0] / 1000).toFixed(1)}×${(m.overallMm[1] / 1000).toFixed(1)}×${(m.overallMm[2] / 1000).toFixed(1)} m · ${m.parts.length} parts · ${m.clashCount === 0 ? '0 Clash' : `${m.clashCount} overlap`}`
    : undefined;
  const manualEditCount = proc.editHistory.filter((e) => e.kind !== 'build').length;
  const designChecks = proc.designChecks ?? [];
  const latestCheck = designChecks.length > 0 ? designChecks[designChecks.length - 1] : null;
  const scoredChecks = designChecks.filter((d) => d.scored !== false && d.score !== null);
  const scoreTrail = scoredChecks.length > 0 ? scoredChecks.map((d) => `${d.score}`).join('→') : null;

  async function handleDesignCheckAndDevelop() {
    if (!node || !sculta?.sourceScript || busy || isHybridMeshOnly) return;
    setBusy(true);
    setError(null);
    setLiveStatus('Running Design Check & Developing Loop on selected booth…');
    try {
      const res = await runBoothDesignCheckAndDevelop({
        existingNodeId: itemId,
        maxRounds: 1,
        prompt: refineNote.trim() || undefined,
        onStatus: (msg) => setLiveStatus(msg),
        onInvalidate,
      });
      setRefineNote('');
      const scoreTxt = res.scored && res.latestScore !== null ? `${res.latestScore}/100` : 'Unscored';
      setLiveStatus(
        res.passed
          ? `Design & Fabrication Passed · Score ${scoreTxt} ✓`
          : res.developed
            ? `Design Check & Dev Loop done · ${scoreTxt} (${res.partCount} parts · ${res.clashCount === 0 ? '0 clash' : `${res.clashCount} overlap`})`
            : `Design Check completed · ${scoreTxt} (${res.fabricationReady ? 'Geometry OK' : 'Fabrication Review'})`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Design Check & Develop failed.');
      setLiveStatus(null);
    } finally {
      setBusy(false);
    }
  }

  async function handleResumeSelectedBooth() {
    if (!node || busy) return;
    const checkpoint = reconstructResumeCheckpointFromNode(itemId, node);
    if (!checkpoint) {
      setError('No paused stage checkpoint available to resume.');
      return;
    }
    setBusy(true);
    setError(null);
    setLiveStatus(`Resuming "${proc!.title}"…`);
    try {
      await runProgressiveScultaBoothBuild({
        anchor: checkpoint.anchor,
        resumeFrom: checkpoint,
        onStatus: (msg) => setLiveStatus(msg),
        onStagesUpdate: (nextStages) => setLiveStages(nextStages),
        onInvalidate,
      });
      setLiveStatus('Resumed & completed all remaining stages.');
      setLiveStages(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Resume failed.');
      setLiveStatus(null);
    } finally {
      setBusy(false);
    }
  }

  async function handleRefine1to1() {
    if (!node || !sculta?.sourceScript || busy || isHybridMeshOnly) return;
    setBusy(true);
    setError(null);
    setLiveStatus(
      refineNote.trim()
        ? 'Refining selected booth with your notes…'
        : 'Comparing selected booth 4-view render against reference photo for 1:1 polish…',
    );
    try {
      const pos = Array.isArray(node.position) ? (node.position as number[]) : [0, 0, 0];
      await runProgressiveScultaPolish({
        existingNodeId: itemId,
        boothGroupId: proc!.boothGroupId,
        title: proc!.title,
        currentScript: sculta.sourceScript,
        currentPreviewPngBase64: proc!.previewPngDataUrl?.replace(/^data:image\/[^;]+;base64,/, '') ?? null,
        referenceImageDataUrl: proc!.referenceImageDataUrl,
        referenceImageTitle: proc!.referenceImageTitle,
        prompt: refineNote.trim() || undefined,
        anchor: proc!.resumeState?.anchor ?? {
          mode: 'picked-point',
          label: 'Selected booth position',
          ceilingHeightMm: 3600,
          availableFloorMm: [10000, 10000],
          centerM: [Number(pos[0]) || 0, Number(pos[2]) || 0],
          existingWallCount: 0,
          hasSlab: true,
        },
        onStatus: (msg) => setLiveStatus(msg),
        onInvalidate,
      });
      setRefineNote('');
      setLiveStatus('1:1 refinement applied to this booth.');
    } catch (err) {
      setError(err instanceof Error ? err.message : '1:1 Refinement failed.');
      setLiveStatus(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      style={{
        marginTop: 6,
        marginBottom: 6,
        padding: '7px 8px',
        borderRadius: 8,
        border: `1px solid ${proc.status === 'paused' ? 'rgba(217,119,6,0.35)' : 'rgba(15,118,110,0.24)'}`,
        background: proc.status === 'paused' ? 'rgba(254,243,199,0.38)' : 'rgba(248,250,252,0.92)',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      {/* Header status */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <span style={{ fontSize: 10.5, fontWeight: 700, color: '#0f172a', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Sparkles size={11} color={proc.status === 'paused' ? '#b45309' : '#0f766e'} />
          AI Build Process
        </span>
        <span
          style={{
            fontSize: 9.5,
            fontWeight: 700,
            padding: '1px 6px',
            borderRadius: 99,
            background:
              proc.status === 'paused'
                ? 'rgba(217,119,6,0.18)'
                : latestCheck
                  ? latestCheck.passed
                    ? 'rgba(15,118,110,0.14)'
                    : 'rgba(14,165,233,0.14)'
                  : 'rgba(15,118,110,0.12)',
            color:
              proc.status === 'paused'
                ? '#92400e'
                : latestCheck && !latestCheck.passed
                  ? '#0369a1'
                  : '#0f766e',
          }}
        >
          {proc.status === 'paused'
            ? proc.resumeState?.phase === 'finalize'
              ? 'STEP/SVG Pending'
              : `Paused · ${remaining} left`
            : scoreTrail
              ? `Design ${scoreTrail}/100${latestCheck?.passed ? ' ✓' : latestCheck?.visualPassed && latestCheck?.fabricationReady === false ? ' · Review' : ''}`
              : latestCheck && (latestCheck.scored === false || latestCheck.score === null)
                ? 'Unscored (Geometry)'
                : `${proc.stagesCompleted}/${Math.max(1, proc.totalStages)} stages`}
          {manualEditCount > 0 ? ` · ${manualEditCount} edit${manualEditCount === 1 ? '' : 's'}` : ''}
        </span>
      </div>

      {/* Side-by-Side Visual Thumbnails (Reference Photo <-> 4-View CAD) */}
      {(proc.referenceImageDataUrl || proc.previewPngDataUrl) && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns:
              proc.referenceImageDataUrl && proc.previewPngDataUrl ? '1fr 1fr' : '1fr',
            gap: 6,
          }}
        >
          {proc.referenceImageDataUrl && (
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              title="Click to open large Side-by-Side comparison & full process details"
              style={{
                padding: 0,
                border: '1px solid #cbd5e1',
                borderRadius: 6,
                overflow: 'hidden',
                background: '#0f172a',
                cursor: 'zoom-in',
                position: 'relative',
              }}
            >
              <img
                src={proc.referenceImageDataUrl}
                alt="Booth reference photo"
                style={{ width: '100%', height: 64, objectFit: 'cover', display: 'block' }}
              />
              <span
                style={{
                  position: 'absolute',
                  left: 3,
                  bottom: 3,
                  fontSize: 8.5,
                  fontWeight: 700,
                  background: 'rgba(15,23,42,0.78)',
                  color: '#fff',
                  padding: '1px 4px',
                  borderRadius: 3,
                }}
              >
                Photo
              </span>
            </button>
          )}
          {proc.previewPngDataUrl && (
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              title="Click to open large Side-by-Side comparison & full process details"
              style={{
                padding: 0,
                border: '1px solid #cbd5e1',
                borderRadius: 6,
                overflow: 'hidden',
                background: '#ffffff',
                cursor: 'zoom-in',
                position: 'relative',
              }}
            >
              <img
                src={proc.previewPngDataUrl}
                alt="4-View Sculta CAD render"
                style={{ width: '100%', height: 64, objectFit: 'cover', display: 'block' }}
              />
              <span
                style={{
                  position: 'absolute',
                  left: 3,
                  bottom: 3,
                  fontSize: 8.5,
                  fontWeight: 700,
                  background: 'rgba(15,23,42,0.78)',
                  color: '#fff',
                  padding: '1px 4px',
                  borderRadius: 3,
                }}
              >
                4-View CAD
              </span>
              <span
                style={{
                  position: 'absolute',
                  right: 3,
                  bottom: 3,
                  background: 'rgba(15,23,42,0.78)',
                  color: '#fff',
                  borderRadius: 3,
                  padding: 2,
                  display: 'inline-flex',
                }}
              >
                <Maximize2 size={9} />
              </span>
            </button>
          )}
        </div>
      )}

      {/* Design Check Summary */}
      {latestCheck && (
        <details open={!compact && !latestCheck.passed}>
          <summary style={{ fontSize: 10, fontWeight: 600, color: latestCheck.passed ? '#0f766e' : '#0369a1', cursor: 'pointer' }}>
            Design Check #{latestCheck.round}:{' '}
            {latestCheck.scored === false || latestCheck.score === null
              ? 'Unscored (Geometry Only)'
              : `${latestCheck.score}/100`}{' '}
            {latestCheck.passed
              ? '✓ Passed'
              : latestCheck.visualPassed && latestCheck.fabricationReady === false
                ? '· Fabrication Review'
                : '· Needs Dev'}
          </summary>
          <div style={{ fontSize: 9.5, color: '#334155', marginTop: 3, display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div>{latestCheck.verdict}</div>
            {latestCheck.missingFeatures.length > 0 && (
              <div style={{ color: '#92400e' }}>
                <strong>Gaps:</strong> {latestCheck.missingFeatures.slice(0, 3).join(' · ')}
              </div>
            )}
            {latestCheck.geometryFixes.length > 0 && (
              <div style={{ color: '#1d4ed8' }}>
                <strong>Fixes:</strong> {latestCheck.geometryFixes.slice(0, 2).join(' · ')}
              </div>
            )}
          </div>
        </details>
      )}

      {/* Stage Checklist (always visible; compact shows collapsible details or inline summary) */}
      {stages.length > 0 && (
        <details open={!compact || proc.status === 'paused' || busy}>
          <summary style={{ fontSize: 10, fontWeight: 600, color: '#334155', cursor: 'pointer' }}>
            Processed Stages ({stages.filter((s) => s.status === 'done').length}/{stages.filter((s) => s.status !== 'skipped').length})
            {proc.modelUsed ? ` · ${proc.modelUsed}` : ''}
          </summary>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 4 }}>
            {stages.map((st) => (
              <div
                key={st.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  fontSize: 9.5,
                  padding: '1.5px 3px',
                  borderRadius: 4,
                  background: st.status === 'running' ? 'rgba(59,130,246,0.1)' : 'transparent',
                  color:
                    st.status === 'done'
                      ? '#0f172a'
                      : st.status === 'failed'
                        ? '#b91c1c'
                        : '#64748b',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                  <StageStatusIcon status={st.status} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: st.status === 'done' ? 600 : 400 }}>
                    {st.shortLabel}
                  </span>
                </span>
                {st.detail && (
                  <span
                    style={{
                      fontSize: 9,
                      maxWidth: 120,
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
            ))}
          </div>
        </details>
      )}

      {/* Editing History & Details */}
      {proc.editHistory.length > 0 && (
        <details open={!compact || manualEditCount > 0}>
          <summary style={{ fontSize: 10, fontWeight: 600, color: '#334155', cursor: 'pointer', display: 'list-item' }}>
            Editing &amp; Process Log ({proc.editHistory.length})
          </summary>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4, maxHeight: 130, overflowY: 'auto' }}>
            {[...proc.editHistory].reverse().slice(0, 8).map((ev) => {
              const badge = editKindBadge(ev.kind);
              return (
                <div
                  key={ev.id}
                  style={{
                    fontSize: 9.5,
                    padding: '4px 6px',
                    borderRadius: 5,
                    background: '#ffffff',
                    border: '1px solid rgba(148,163,184,0.28)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, marginBottom: 1 }}>
                    <span
                      style={{
                        fontSize: 8.5,
                        fontWeight: 700,
                        padding: '0.5px 5px',
                        borderRadius: 99,
                        background: badge.bg,
                        color: badge.fg,
                      }}
                    >
                      {badge.label}
                    </span>
                    <span style={{ fontSize: 8.5, color: '#64748b', display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                      <Clock size={8} /> {formatEditTimestamp(ev.at)}
                    </span>
                  </div>
                  <div style={{ color: '#0f172a', fontWeight: 500, lineHeight: 1.3 }}>{ev.summary}</div>
                  {ev.details && ev.details.length > 0 && (
                    <div style={{ color: '#475569', fontSize: 9, marginTop: 2, lineHeight: 1.3 }}>
                      {ev.details.slice(0, 3).join(' · ')}
                      {ev.details.length > 3 ? ` (+${ev.details.length - 3} more)` : ''}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </details>
      )}

      {/* Live status & errors */}
      {liveStatus && (
        <div style={{ fontSize: 10, color: '#1d4ed8', display: 'flex', alignItems: 'center', gap: 4 }}>
          {busy && <Loader2 size={10} className="animate-spin" />}
          <span>{liveStatus}</span>
        </div>
      )}
      {error && (
        <div style={{ fontSize: 10, color: '#b91c1c', display: 'flex', alignItems: 'flex-start', gap: 4 }}>
          <AlertTriangle size={11} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{error}</span>
        </div>
      )}

      {/* Action Strip: Side-by-Side + Resume (if paused) + Refine 1:1 + Edit Geometry */}
      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="db-wall-chip"
          disabled={busy}
          onClick={() => setModalOpen(true)}
          style={{ fontSize: 10, padding: '3px 7px' }}
        >
          <Maximize2 size={10} /> Side-by-Side
        </button>
        {proc.status === 'paused' && proc.resumeState && (
          <button
            type="button"
            className="db-wall-btn"
            disabled={busy}
            onClick={() => void handleResumeSelectedBooth()}
            style={{ fontSize: 10, padding: '3px 8px', background: '#0f766e', color: '#fff' }}
          >
            {busy ? <Loader2 size={10} className="animate-spin" /> : <Play size={10} />}
            {proc.resumeState.phase === 'finalize' ? 'Retry Finalize' : `Resume (${remaining})`}
          </button>
        )}
        {sculta?.sourceScript && (
          <button
            type="button"
            className="db-wall-chip"
            disabled={busy || isHybridMeshOnly}
            onClick={() => void handleDesignCheckAndDevelop()}
            style={{
              fontSize: 10,
              padding: '3px 7px',
              color: '#0369a1',
              borderColor: 'rgba(14,165,233,0.35)',
              ...(isHybridMeshOnly ? { opacity: 0.45, cursor: 'not-allowed' } : {}),
            }}
            title={
              isHybridMeshOnly
                ? 'Unavailable for Hybrid 1:1 sculpted binary mesh booths — rebuild with Staged Clay CAD or AI Booth for script-based Design Check & Develop'
                : 'Run Vision Design Check (score vs photo) and an automatic Developing Loop to close gaps'
            }
          >
            {busy ? <Loader2 size={10} className="animate-spin" /> : <ShieldCheck size={10} />}
            Design Check &amp; Dev
          </button>
        )}
        {!compact && proc.referenceImageDataUrl && sculta?.sourceScript && (
          <button
            type="button"
            className="db-wall-chip"
            disabled={busy || isHybridMeshOnly}
            onClick={() => void handleRefine1to1()}
            style={{
              fontSize: 10,
              padding: '3px 7px',
              color: '#0f766e',
              borderColor: 'rgba(15,118,110,0.32)',
              ...(isHybridMeshOnly ? { opacity: 0.45, cursor: 'not-allowed' } : {}),
            }}
            title={
              isHybridMeshOnly
                ? 'Unavailable for Hybrid 1:1 sculpted binary mesh booths — rebuild with Staged Clay CAD or AI Booth for 1:1 script polish'
                : "Compare this booth's 4-view render against its saved reference photo for 1:1 replica polish"
            }
          >
            <Wand2 size={10} /> Refine 1:1
          </button>
        )}
        {onOpenGeometryEditor && (
          <button
            type="button"
            className="db-wall-chip on"
            disabled={busy}
            onClick={onOpenGeometryEditor}
            style={{ fontSize: 10, padding: '3px 7px' }}
          >
            {isHybridMeshOnly ? (sculta?.sourceAssets ? 'Edit Parts / Export' : 'Inspect Parts / Export') : 'Edit Points / Stretch'}
          </button>
        )}
      </div>

      {/* Optional quick refine note inside expanded studio */}
      {!compact && sculta?.sourceScript && !isHybridMeshOnly && (
        <div style={{ display: 'flex', gap: 4 }}>
          <input
            type="text"
            value={refineNote}
            disabled={busy}
            onChange={(e) => setRefineNote(e.target.value)}
            placeholder="Optional polish note for this booth…"
            style={{
              flex: 1,
              fontSize: 10,
              padding: '4px 6px',
              borderRadius: 5,
              border: '1px solid #cbd5e1',
              background: '#ffffff',
              color: '#0f172a',
            }}
          />
          {refineNote.trim() && (
            <button
              type="button"
              className="db-wall-btn"
              disabled={busy}
              onClick={() => void handleRefine1to1()}
              style={{ fontSize: 10, padding: '3px 8px' }}
            >
              Apply Note
            </button>
          )}
        </div>
      )}

      {modalOpen && (
        <BoothSideBySideModal
          title={proc.title}
          summary={dimsLabel}
          refImageDataUrl={proc.referenceImageDataUrl}
          cadPngDataUrl={proc.previewPngDataUrl}
          stages={stages}
          designChecks={designChecks}
          editHistory={proc.editHistory}
          nodeId={itemId}
          meshOnlyDeformed={meshOnlyDeformed}
          onClose={() => setModalOpen(false)}
        />
      )}
    </div>
  );
}
