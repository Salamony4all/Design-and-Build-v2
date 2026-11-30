// features/project-export/ExportRail.tsx
// Full standalone Export Suite & Post-Build Geometric BOQ Control Rail.
'use client';
import React, { useState } from 'react';
import {
  CalendarRange,
  ClipboardCheck,
  Cuboid,
  Download,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Palette,
  Presentation,
  Ruler,
  ScanSearch,
  Sofa,
  Sparkles,
  X,
} from 'lucide-react';
import { isPilotCommercialExcluded } from '@/features/window-pilot/install-pilot-windows';
import type { GeometricTakeoff, StandaloneBoqRow } from '@/features/boq/geometric-takeoff';
import type { ProjectPlanMetaInput } from '@/features/project-export/dynamic-project-planner';
import type { StandaloneExportKind } from '@/features/project-export/standalone-export-suite';
import { BUDGET_TIERS, tierLabel, type BudgetTier } from '@/features/boqflow/boqflow-match';

/** Where BOQ Flow's matching of this BOQ stands. */
export interface BoqFlowMatchState {
  busy: boolean;
  tier: BudgetTier;
  done?: number;
  total?: number;
  /** Lines BOQ Flow matched, of `total` sent. */
  matched?: number;
  /** Products put on the model's pieces. */
  placed?: number;
  /** Matches left out because the product was not the line's item. */
  declined?: number;
  error?: string | null;
}

type ExportOption = { label: StandaloneExportKind; name: string; badge?: string; Icon: typeof Download };

/** The suite in four groups; `label` is the export kind, `name` what the user reads. */
const GROUPS: { title: string; options: ExportOption[] }[] = [
  {
    title: 'Cost',
    options: [
      { label: 'BOQ Excel', name: 'BOQ', badge: 'Excel', Icon: FileSpreadsheet },
      { label: 'BOQ Summary', name: 'BOQ summary', badge: 'PDF', Icon: FileText },
    ],
  },
  {
    title: 'Site and programme',
    options: [
      { label: 'Submittals (MAS/MIR/WIR/DN)', name: 'Submittals (MAS, MIR, WIR, DN)', badge: 'ZIP', Icon: ClipboardCheck },
      { label: 'Project Plan (.xlsx)', name: 'Project plan', badge: 'Excel, 10 sheets', Icon: CalendarRange },
      { label: 'MS Project (.xml)', name: 'MS Project schedule', badge: 'XML', Icon: CalendarRange },
    ],
  },
  {
    title: 'Design',
    options: [
      { label: 'Design & Build Presentation', name: 'Presentation', badge: 'PowerPoint + PDF', Icon: Presentation },
      { label: 'Mood Board', name: 'Mood board', badge: 'A3 PDF', Icon: Palette },
      { label: 'FF&E Schedule', name: 'FF&E schedule', badge: 'Excel', Icon: Sofa },
      { label: 'Photorealistic Renders', name: 'Renders', badge: 'PNG', Icon: ImageIcon },
    ],
  },
  {
    title: 'Drawings and model',
    options: [
      { label: 'Drawing Package', name: 'Drawing package', badge: 'ZIP', Icon: Ruler },
      { label: 'Scene JSON', name: '3D model', badge: 'Scene JSON', Icon: Cuboid },
      { label: 'Extraction Audit', name: 'Extraction audit', badge: '3D takeoff', Icon: ScanSearch },
    ],
  },
];

/** Enforce pilot exclusion on any node list before export/BOQ/schedule. */
export function filterCommercialNodes(nodes: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [id, node] of Object.entries(nodes)) {
    if (node && !isPilotCommercialExcluded(node)) out[id] = node;
  }
  return out;
}

export interface ExportRailProps {
  visible: boolean;
  onExport: (kind: StandaloneExportKind) => Promise<void> | void;
  onClose?: () => void;
  disabled?: boolean;
  projectMeta?: ProjectPlanMetaInput & { company?: string };
  onProjectMetaChange?: (next: ProjectPlanMetaInput & { company?: string }) => void;
  takeoff?: GeometricTakeoff | null;
  boqRows?: StandaloneBoqRow[];
  onBoqRowChange?: (id: string, patch: { qty?: number; rate?: number }) => void;
  exportStatus?: string | null;
  exportError?: string | null;
  busy?: boolean;
  /** Real products and prices for the BOQ from BOQ Flow, in the chosen budget. */
  boqFlow?: BoqFlowMatchState;
  onBoqFlowMatch?: (tier: BudgetTier) => void;
}

export function ExportRail({
  visible,
  onExport,
  onClose,
  disabled,
  projectMeta,
  onProjectMetaChange,
  takeoff,
  boqRows = [],
  onBoqRowChange,
  exportStatus,
  exportError,
  busy,
  boqFlow,
  onBoqFlowMatch,
}: ExportRailProps) {
  const [showTakeoff, setShowTakeoff] = useState(false);
  const [tier, setTier] = useState<BudgetTier>(boqFlow?.tier ?? 'mid');
  // Project details start open until the project has a name.
  const [detailsOpen, setDetailsOpen] = useState(() => !projectMeta?.projectName);

  if (!visible) return null;

  const meta = projectMeta || {};
  const setMeta = (patch: Partial<ProjectPlanMetaInput & { company?: string }>) => {
    onProjectMetaChange?.({ ...meta, ...patch });
  };
  const netTotal = boqRows.reduce((s, r) => s + Number(r.qty || 0) * Number(r.rate || 0), 0);

  return (
    <aside className={`db-export glass ${showTakeoff ? 'is-wide' : ''}`} aria-label="Export suite">
      <div className="db-export-head">
        <div>
          <h4>Export suite</h4>
          <p className="db-export__sub">Download any file, or the whole package as one ZIP.</p>
        </div>
        {onClose && (
          <button type="button" className="db-export__close" onClick={onClose} aria-label="Close the export suite">
            <X size={16} />
          </button>
        )}
      </div>

      <button
        type="button"
        className="db-export__zip"
        onClick={() => void onExport('Full Design & Build Package')}
        disabled={disabled || busy}
      >
        {busy ? <Loader2 size={16} className="db-spin" aria-hidden /> : <Download size={16} aria-hidden />}
        <span>{busy ? 'Preparing the package…' : 'Download everything (ZIP)'}</span>
      </button>
      {exportStatus && <p className="db-export__status" role="status">{exportStatus}</p>}
      {exportError && <p className="db-export__error" role="alert">{exportError}</p>}

      {/* Standalone Project & Branding Quick Fields */}
      {onProjectMetaChange && (
        <details className="db-export__details" open={detailsOpen} onToggle={(e) => setDetailsOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary>Project details{meta.projectName ? `: ${meta.projectName}` : ''}</summary>
        <div style={{ display: 'grid', gap: 5, padding: 8, borderRadius: 10, background: 'rgba(248,250,252,0.8)', border: '1px solid var(--line)' }}>
          <input
            type="text"
            value={meta.projectName || ''}
            onChange={(e) => setMeta({ projectName: e.target.value })}
            placeholder="Project Name"
            style={{ width: '100%', padding: '5px 8px', fontSize: 11.5, borderRadius: 7, border: '1px solid var(--line-strong)', background: '#fff' }}
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
            <input
              type="text"
              value={meta.clientName || ''}
              onChange={(e) => setMeta({ clientName: e.target.value })}
              placeholder="Client Name"
              style={{ width: '100%', padding: '5px 8px', fontSize: 11, borderRadius: 7, border: '1px solid var(--line-strong)', background: '#fff' }}
            />
            <input
              type="text"
              value={meta.company || ''}
              onChange={(e) => setMeta({ company: e.target.value })}
              placeholder="Company / Contractor"
              style={{ width: '100%', padding: '5px 8px', fontSize: 11, borderRadius: 7, border: '1px solid var(--line-strong)', background: '#fff' }}
            />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 78px 66px', gap: 5 }}>
            <input
              type="text"
              value={meta.locationZone || ''}
              onChange={(e) => setMeta({ locationZone: e.target.value })}
              placeholder="Location"
              style={{ width: '100%', padding: '5px 8px', fontSize: 11, borderRadius: 7, border: '1px solid var(--line-strong)', background: '#fff' }}
            />
            <input
              type="number"
              min={15}
              max={720}
              value={meta.contractDurationDays ?? ''}
              onChange={(e) => setMeta({ contractDurationDays: e.target.value ? Number(e.target.value) : undefined })}
              placeholder="Auto Days"
              title="Contract duration in days (blank = auto scale)"
              style={{ width: '100%', padding: '5px 6px', fontSize: 11, borderRadius: 7, border: '1px solid var(--line-strong)', background: '#fff' }}
            />
            <input
              type="text"
              value={meta.currency || 'OMR'}
              onChange={(e) => setMeta({ currency: e.target.value })}
              placeholder="OMR"
              style={{ width: '100%', padding: '5px 6px', fontSize: 11, borderRadius: 7, border: '1px solid var(--line-strong)', background: '#fff' }}
            />
          </div>
        </div>
        </details>
      )}

      {/* Post-Build 3D Geometric Takeoff Summary & Inline BOQ Editor */}
      {takeoff && (
        <div style={{ marginBottom: 10, padding: 8, borderRadius: 10, background: 'rgba(239,246,255,0.85)', border: '1px solid rgba(37,99,235,0.2)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, fontWeight: 700, color: '#0f172a' }}>
            <span>3D Pure Takeoff ({takeoff.netFloorAreaM2.toFixed(1)} m²)</span>
            <button
              type="button"
              onClick={() => setShowTakeoff((v) => !v)}
              style={{ width: 'auto', margin: 0, padding: '2px 7px', fontSize: 10.5 }}
            >
              {showTakeoff ? 'Hide BOQ' : `Edit BOQ (${boqRows.length})`}
            </button>
          </div>
          <div style={{ fontSize: 10.5, color: '#475569', marginTop: 4 }}>
            Wall paint {takeoff.solidWallNetPaintAreaM2.toFixed(1)} m² · Glass {takeoff.glassPartitionAreaM2.toFixed(1)} m² · {takeoff.doors.total} doors · Net {meta.currency || 'OMR'} {netTotal.toLocaleString('en-US', { maximumFractionDigits: 0 })}
          </div>
          {showTakeoff && boqRows.length > 0 && (
            <div style={{ maxHeight: 210, overflowY: 'auto', marginTop: 8, background: '#fff', borderRadius: 8, border: '1px solid var(--line)', padding: 6 }}>
              {boqRows.map((row) => (
                <div key={row.id} style={{ display: 'grid', gridTemplateColumns: '1fr 54px 64px', gap: 4, alignItems: 'center', padding: '4px 0', borderBottom: '1px solid #f1f5f9', fontSize: 10.5 }}>
                  <div>
                    <div style={{ fontWeight: 700, color: '#0f172a' }}>{row.code} · {row.brand}</div>
                    <div style={{ color: '#64748b', fontSize: 9.5 }}>{row.description.slice(0, 48)}</div>
                  </div>
                  <input
                    type="number"
                    min={0}
                    step="0.5"
                    value={row.qty}
                    onChange={(e) => onBoqRowChange?.(row.id, { qty: Number(e.target.value) || 0 })}
                    title={`Qty (${row.unit})`}
                    style={{ width: '100%', padding: '3px 4px', fontSize: 10.5, borderRadius: 5, border: '1px solid #cbd5e1', textAlign: 'right' }}
                  />
                  <input
                    type="number"
                    min={0}
                    step="1"
                    value={row.rate}
                    onChange={(e) => onBoqRowChange?.(row.id, { rate: Number(e.target.value) || 0 })}
                    title={`Rate (${meta.currency || 'OMR'})`}
                    style={{ width: '100%', padding: '3px 4px', fontSize: 10.5, borderRadius: 5, border: '1px solid #cbd5e1', textAlign: 'right' }}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Real products and prices from BOQ Flow's brand database, the same matching as BOQ Flow's own tables */}
      {onBoqFlowMatch && (
        <div style={{ marginBottom: 10, padding: 8, borderRadius: 10, background: 'rgba(240,253,244,0.9)', border: '1px solid rgba(22,163,74,0.25)' }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#0f172a' }}>Real products from BOQ Flow</div>
          <div style={{ fontSize: 10.5, color: '#475569', marginTop: 3 }}>
            Brand, model, picture and price for each line, matched by BOQ Flow in the budget you choose; the model is furnished with them.
          </div>
          <div role="radiogroup" aria-label="Budget" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4, marginTop: 6 }}>
            {BUDGET_TIERS.map((t) => (
              <button
                key={t.tier}
                type="button"
                role="radio"
                aria-checked={tier === t.tier}
                onClick={() => setTier(t.tier)}
                disabled={boqFlow?.busy}
                style={{
                  width: 'auto',
                  margin: 0,
                  padding: '3px 0',
                  fontSize: 10.5,
                  fontWeight: tier === t.tier ? 700 : 500,
                  borderRadius: 7,
                  border: `1px solid ${tier === t.tier ? '#16a34a' : '#cbd5e1'}`,
                  background: tier === t.tier ? '#dcfce7' : '#fff',
                  color: '#0f172a',
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => onBoqFlowMatch(tier)}
            disabled={disabled || busy || boqFlow?.busy}
            style={{ width: '100%', margin: '6px 0 0', padding: '5px 8px', fontSize: 11, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
          >
            {boqFlow?.busy ? <Loader2 size={14} className="db-spin" aria-hidden /> : <Sparkles size={14} aria-hidden />}
            <span>
              {boqFlow?.busy
                ? `Matching ${boqFlow.done ?? 0} of ${boqFlow.total ?? '…'} lines…`
                : boqFlow?.matched != null
                  ? 'Match again'
                  : 'Match with BOQ Flow'}
            </span>
          </button>
          {boqFlow?.error ? (
            <p role="alert" style={{ margin: '5px 0 0', fontSize: 10.5, color: '#b91c1c' }}>{boqFlow.error}</p>
          ) : boqFlow?.matched != null && !boqFlow.busy ? (
            <p role="status" style={{ margin: '5px 0 0', fontSize: 10.5, color: '#166534' }}>
              {boqFlow.matched} of {boqFlow.total ?? boqFlow.matched} lines matched ({tierLabel(boqFlow.tier)}) · {boqFlow.placed ?? 0} products on the model
              {boqFlow.declined ? ` · ${boqFlow.declined} left out (not the item; the catalogue proposes one)` : ''}
            </p>
          ) : null}
        </div>
      )}

      {GROUPS.map((g) => (
        <div key={g.title} className="db-export__group">
          <h5>{g.title}</h5>
          {g.options.map((o) => (
            <button
              key={o.label}
              type="button"
              className="db-export__item"
              onClick={() => void onExport(o.label)}
              disabled={disabled || busy}
            >
              <o.Icon size={15} aria-hidden />
              <span className="db-export__name">{o.name}</span>
              {o.badge && <span className="db-export__badge">{o.badge}</span>}
            </button>
          ))}
        </div>
      ))}
    </aside>
  );
}
