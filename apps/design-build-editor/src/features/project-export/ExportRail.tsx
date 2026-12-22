// features/project-export/ExportRail.tsx
// Standalone file downloads. Product selection lives in Furnish.
'use client';
import React from 'react';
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
  X,
} from 'lucide-react';
import { isPilotCommercialExcluded } from '@/features/window-pilot/install-pilot-windows';
import type { ProjectPlanMetaInput } from '@/features/project-export/dynamic-project-planner';
import type { StandaloneExportKind } from '@/features/project-export/standalone-export-suite';
import type { ProjectSettingsState } from '@/features/project-settings/project-settings-store';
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
      { label: '3D Model (.glb)', name: '3D model', badge: 'GLB', Icon: Cuboid },
      { label: '3D Model (.obj)', name: '3D model (OBJ)', badge: 'OBJ', Icon: Cuboid },
      { label: '3D Model (.stl)', name: '3D model (STL)', badge: 'STL', Icon: Cuboid },
      { label: 'Scene JSON', name: 'Scene data', badge: 'JSON', Icon: Cuboid },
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
  exportStatus?: string | null;
  exportError?: string | null;
  busy?: boolean;
}

export function ExportRail({
  visible,
  onExport,
  onClose,
  disabled,
  exportStatus,
  exportError,
  busy,
}: ExportRailProps) {
  if (!visible) return null;

  return (
    <aside className="db-export glass" aria-label="Export suite">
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
