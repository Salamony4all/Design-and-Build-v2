// features/project-export/ExportRail.tsx
// Full standalone Export Suite & Post-Build Geometric BOQ Control Rail.
'use client';
import React, { useState } from 'react';
import {
  Building2,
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
  X,
} from 'lucide-react';
import { isPilotCommercialExcluded } from '@/features/window-pilot/install-pilot-windows';
import type { GeometricTakeoff, StandaloneBoqRow } from '@/features/boq/geometric-takeoff';
import type { ProjectPlanMetaInput } from '@/features/project-export/dynamic-project-planner';
import type { StandaloneExportKind } from '@/features/project-export/standalone-export-suite';
import type { ProjectSettingsState } from '@/features/project-settings/project-settings-store';
import type { ProjectSettingsTabId } from '@/features/project-settings/ProjectSettingsDrawer';
import type { BrandsByTier, MatchOption, VeChoice } from '@/features/boqflow/boqflow-match';
import { BoqFlowCard, type BoqFlowMatchState } from '@/features/boqflow/BoqFlowCard';

export type { BoqFlowMatchState } from '@/features/boqflow/BoqFlowCard';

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
      { label: 'Shop Drawings (CAD/PDF)', name: 'Shop drawings', badge: 'DWG / DXF / PDF', Icon: Ruler },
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

export type ExportProjectMeta = Omit<Partial<ProjectSettingsState>, 'vatPercent' | 'contractDurationDays'> &
  ProjectPlanMetaInput & { company?: string };

export interface ExportRailProps {
  visible: boolean;
  onExport: (kind: StandaloneExportKind) => Promise<void> | void;
  onClose?: () => void;
  disabled?: boolean;
  projectMeta?: ExportProjectMeta;
  onProjectMetaChange?: (next: ExportProjectMeta) => void;
  onOpenProjectSettings?: (tab?: ProjectSettingsTabId) => void;
  takeoff?: GeometricTakeoff | null;
  boqRows?: StandaloneBoqRow[];
  onBoqRowChange?: (id: string, patch: { qty?: number; rate?: number }) => void;
  exportStatus?: string | null;
  exportError?: string | null;
  busy?: boolean;
  /** Real products and prices for the BOQ from BOQ Flow: three budgets and Value Engineered. */
  boqFlow?: BoqFlowMatchState;
  /** Each matched option's BOQ total before VAT. */
  boqFlowTotals?: Partial<Record<MatchOption, number>>;
  onBoqFlowMatchBudgets?: (brandsByTier: BrandsByTier) => void;
  onBoqFlowValueEngineer?: (choice: VeChoice) => void;
  onBoqFlowSelect?: (option: MatchOption) => void;
}

export function ExportRail({
  visible,
  onExport,
  onClose,
  disabled,
  projectMeta,
  onProjectMetaChange,
  onOpenProjectSettings,
  takeoff,
  boqRows = [],
  onBoqRowChange,
  exportStatus,
  exportError,
  busy,
  boqFlow,
  boqFlowTotals,
  onBoqFlowMatchBudgets,
  onBoqFlowValueEngineer,
  onBoqFlowSelect,
}: ExportRailProps) {
  const [showTakeoff, setShowTakeoff] = useState(false);
  // Project details start open until the project has a name.
  const [detailsOpen, setDetailsOpen] = useState(() => !projectMeta?.projectName);

  if (!visible) return null;

  const meta = projectMeta || {};
  const setMeta = (patch: Partial<ExportProjectMeta>) => {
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

      {/* Project Branding & Title Block Card (opens full Project Settings Drawer) */}
      {(onOpenProjectSettings || onProjectMetaChange) && (
        <div
          style={{
            marginBottom: 10,
            padding: 10,
            borderRadius: 11,
            background: 'linear-gradient(180deg, rgba(248,250,252,0.95) 0%, rgba(255,255,255,0.98) 100%)',
            border: '1px solid var(--line-strong)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 7 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              {meta.companyLogo ? (
                <div
                  style={{
                    height: 24,
                    maxWidth: 74,
                    padding: '2px 5px',
                    borderRadius: 5,
                    background: meta.companyLogoIsLight ? '#0f172a' : '#ffffff',
                    border: '1px solid #e2e8f0',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                  title={meta.company || 'Company Logo'}
                >
                  <img src={meta.companyLogo} alt="" style={{ maxHeight: 19, maxWidth: 64, objectFit: 'contain' }} />
                </div>
              ) : (
                <Building2 size={14} style={{ color: '#2563eb', flexShrink: 0 }} />
              )}
              {meta.clientLogo && (
                <div
                  style={{
                    height: 24,
                    maxWidth: 74,
                    padding: '2px 5px',
                    borderRadius: 5,
                    background: '#ffffff',
                    border: '1px solid #e2e8f0',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                  title={meta.clientName || 'Client Logo'}
                >
                  <img src={meta.clientLogo} alt="" style={{ maxHeight: 19, maxWidth: 64, objectFit: 'contain' }} />
                </div>
              )}
            </div>
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '2px 6px',
                borderRadius: 999,
                background: meta.companyLogo && meta.clientLogo ? '#dcfce7' : '#eff6ff',
                color: meta.companyLogo && meta.clientLogo ? '#166534' : '#1d4ed8',
                whiteSpace: 'nowrap',
              }}
            >
              {meta.revision || 'Rev 00'}
            </span>
          </div>

          <div style={{ fontSize: 12, fontWeight: 700, color: '#0f172a', lineHeight: 1.25 }}>
            {meta.projectName || 'Set project name & title block'}
          </div>
          <div style={{ fontSize: 10.5, color: '#64748b', marginTop: 2, lineHeight: 1.35 }}>
            {[
              meta.company || 'Design & Build Studio',
              meta.clientName ? `Client: ${meta.clientName}` : '',
              meta.projectNumber ? meta.projectNumber : '',
              meta.currency || 'OMR',
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>

          {onOpenProjectSettings ? (
            <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
              <button
                type="button"
                onClick={() => onOpenProjectSettings('core')}
                style={{
                  flex: 1,
                  padding: '5px 8px',
                  fontSize: 11,
                  fontWeight: 700,
                  borderRadius: 7,
                  border: '1px solid #bfdbfe',
                  background: '#eff6ff',
                  color: '#1d4ed8',
                  cursor: 'pointer',
                }}
              >
                Project Details
              </button>
              <button
                type="button"
                onClick={() => onOpenProjectSettings('branding')}
                style={{
                  flex: 1,
                  padding: '5px 8px',
                  fontSize: 11,
                  fontWeight: 700,
                  borderRadius: 7,
                  border: '1px solid #cbd5e1',
                  background: '#ffffff',
                  color: '#1e293b',
                  cursor: 'pointer',
                }}
              >
                {meta.companyLogo || meta.clientLogo ? 'Edit Logos' : '+ Add Logos'}
              </button>
            </div>
          ) : (
            <details className="db-export__details" open={detailsOpen} onToggle={(e) => setDetailsOpen((e.currentTarget as HTMLDetailsElement).open)}>
              <summary>Quick project details</summary>
              <div style={{ display: 'grid', gap: 5, marginTop: 6 }}>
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
              </div>
            </details>
          )}
        </div>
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

      {/* Real products and prices from BOQ Flow: its three budgets and its Value Engineer, the same matchers as BOQ Flow's own tables */}
      {boqFlow && onBoqFlowMatchBudgets && onBoqFlowValueEngineer && onBoqFlowSelect && (
        <BoqFlowCard
          anchorId="db-boqflow-matching"
          state={boqFlow}
          // the ticked option's total is the BOQ shown here, with the user's own edits as they type
          totals={{ ...(boqFlowTotals ?? {}), ...(boqFlow.results[boqFlow.active] ? { [boqFlow.active]: netTotal } : {}) }}
          currency={meta.currency || 'OMR'}
          disabled={disabled || busy}
          onMatchBudgets={onBoqFlowMatchBudgets}
          onValueEngineer={onBoqFlowValueEngineer}
          onSelect={onBoqFlowSelect}
        />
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
