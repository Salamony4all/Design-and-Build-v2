// features/project-settings/ProjectSettingsDrawer.tsx
// Slide-over Project Settings & Branding Drawer for Design & Build.
// Mirrors BOQ v2's ProjectSettingsPanel + Company Branding logo uploaders,
// live title-block preview, and BOQ v2 JSON import/export.

'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Building2,
  Check,
  Download,
  FileUp,
  Image as ImageIcon,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import {
  buildSettingsExportPayload,
  clearProjectSettingsStorage,
  computeProjectSettingsMeta,
  importSettingsFromJson,
  normalizeProjectSettings,
  processUploadedLogoFile,
  type ProjectSettingsState,
} from './project-settings-store';
import styles from './ProjectSettingsDrawer.module.css';

export type ProjectSettingsTabId = 'branding' | 'core' | 'stakeholders' | 'submittals' | 'presets' | 'all';

interface FieldSpec {
  key: keyof ProjectSettingsState;
  label: string;
  placeholder?: string;
  type?: 'text' | 'date' | 'number' | 'color' | 'select' | 'company-logo' | 'client-logo';
  span?: 1 | 2;
  requiredHint?: boolean;
  toggleKey?: 'includeContractor' | 'includeConsultant';
  step?: string;
  min?: string;
  max?: string;
  options?: string[];
}

interface SectionSpec {
  id: Exclude<ProjectSettingsTabId, 'all'>;
  label: string;
  title: string;
  subtitle: string;
  fields: FieldSpec[];
}

const SECTIONS: SectionSpec[] = [
  {
    id: 'branding',
    label: 'Branding & Logos',
    title: 'Company & Client Branding',
    subtitle: 'Stamped into Shop Drawing side title blocks, Submittals, BOQ, Mood Board & Presentations',
    fields: [
      { key: 'company', label: 'Company / Studio Name', placeholder: 'e.g. Alshaya Enterprises LLC', span: 2, requiredHint: true },
      { key: 'companyWebsite', label: 'Company Website', placeholder: 'e.g. www.company.com' },
      { key: 'currency', label: 'Currency', placeholder: 'OMR / AED / SAR / USD' },
      { key: 'companyLogo', label: 'Company Logo (Title Block Top)', type: 'company-logo', span: 2 },
      { key: 'clientLogo', label: 'Client Logo (Title Block & Submittals)', type: 'client-logo', span: 2 },
      { key: 'accentColor', label: 'Primary Accent Color', type: 'color' },
      {
        key: 'issueStatus',
        label: 'Drawing Issue Status',
        type: 'select',
        options: ['FOR APPROVAL', 'FOR CONSTRUCTION', 'FOR TENDER', 'PRELIMINARY', 'AS-BUILT'],
      },
    ],
  },
  {
    id: 'core',
    label: 'Core',
    title: 'Core Project Identity',
    subtitle: 'Appears on every Shop Drawing title block, Offer, BOQ, Presentation & Submittal header',
    fields: [
      { key: 'projectName', label: 'Project Name', placeholder: 'e.g. Muscat VIP Lounge Fit-Out', span: 2, requiredHint: true },
      { key: 'projectNumber', label: 'Project / Tender No.', placeholder: 'e.g. PRJ-2026-001' },
      { key: 'revision', label: 'Revision', placeholder: 'e.g. Rev 00' },
      { key: 'clientName', label: 'Client / Owner', placeholder: 'e.g. Oman Airports Management', span: 2, requiredHint: true },
      { key: 'locationZone', label: 'Location / Zone', placeholder: 'e.g. Muscat, Terminal 1 – Level 2', span: 2 },
      { key: 'issueDate', label: 'Issue Date', type: 'date' },
      { key: 'vatPercent', label: 'VAT %', placeholder: 'e.g. 5', type: 'number', step: '0.5', min: '0', max: '100' },
    ],
  },
  {
    id: 'stakeholders',
    label: 'Stakeholders',
    title: 'Parties & Signatories',
    subtitle: 'Shown in Shop Drawing title block sign-off grid, MAS/MIR/WIR, Delivery Notes & Project Plans',
    fields: [
      { key: 'contractor', label: 'Main Contractor', placeholder: 'e.g. Alshaya Enterprises Contracting', span: 2, toggleKey: 'includeContractor' },
      { key: 'consultant', label: 'Consultant', placeholder: 'e.g. AECOM Middle East', span: 2, toggleKey: 'includeConsultant' },
      { key: 'projectManager', label: 'Project Manager', placeholder: 'e.g. Eng. Mohamed Zain' },
      { key: 'siteEngineer', label: 'Site Engineer', placeholder: 'e.g. Eng. Ahmed Al-Rashid' },
      { key: 'originatorName', label: 'Drawn / Originated By', placeholder: 'e.g. Eng. Sarah Mansour' },
      { key: 'originatorDesignation', label: 'Originator Designation', placeholder: 'e.g. Senior Interior Architect' },
      { key: 'clientRepName', label: 'Checked / Client Rep', placeholder: 'e.g. Khalid Al-Harthy' },
      { key: 'clientRepDesignation', label: 'Client Rep Designation', placeholder: 'e.g. Project Director' },
    ],
  },
  {
    id: 'submittals',
    label: 'Submittals',
    title: 'Document Codes & Schedule',
    subtitle: 'Reference codes stamped onto generated MAS, MIR, WIR, Delivery Note & Programme files',
    fields: [
      { key: 'masReference', label: 'MAS Reference', placeholder: 'e.g. MAS-001' },
      { key: 'mirReference', label: 'MIR Reference', placeholder: 'e.g. MIR-001' },
      { key: 'wirReference', label: 'WIR Reference', placeholder: 'e.g. WIR-001' },
      { key: 'dnReference', label: 'Delivery Note Ref', placeholder: 'e.g. DN-001' },
      { key: 'contractDurationDays', label: 'Contract Duration (Days)', placeholder: 'Auto-scaled if blank (e.g. 60)', type: 'number', min: '1', span: 2 },
    ],
  },
  {
    id: 'presets',
    label: 'Presets',
    title: 'BOQ & Brand Defaults',
    subtitle: 'Optional defaults pre-filled on submittal schedules when a line has none',
    fields: [
      { key: 'brand', label: 'Default Brand', placeholder: 'e.g. NARBUTAS' },
      { key: 'brandOrigin', label: 'Brand / Origin', placeholder: 'e.g. Europe / Lithuania' },
      { key: 'unitOfMeasure', label: 'Default Unit of Measure', placeholder: 'e.g. Nos, Set, PCS', span: 2 },
    ],
  },
];

export interface ProjectSettingsDrawerProps {
  isOpen: boolean;
  initialTab?: ProjectSettingsTabId;
  settings: ProjectSettingsState;
  onSave: (next: ProjectSettingsState) => void;
  onClose: () => void;
}

export function ProjectSettingsDrawer({
  isOpen,
  initialTab = 'branding',
  settings,
  onSave,
  onClose,
}: ProjectSettingsDrawerProps) {
  const [local, setLocal] = useState<ProjectSettingsState>(() => normalizeProjectSettings(settings));
  const [activeTab, setActiveTab] = useState<ProjectSettingsTabId>(initialTab);
  const [saved, setSaved] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [draggingKey, setDraggingKey] = useState<'companyLogo' | 'clientLogo' | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const companyLogoInputRef = useRef<HTMLInputElement>(null);
  const clientLogoInputRef = useRef<HTMLInputElement>(null);
  const jsonImportInputRef = useRef<HTMLInputElement>(null);
  const saveTimerRef = useRef<number | null>(null);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (isOpen) {
      setLocal(normalizeProjectSettings(settings));
      setActiveTab(initialTab);
      setSaved(false);
      setConfirmReset(false);
      setFeedback(null);
    }
  }, [isOpen, settings, initialTab]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      if (resetTimerRef.current) window.clearTimeout(resetTimerRef.current);
    };
  }, []);

  const handleSave = (shouldClose = true) => {
    const normalized = normalizeProjectSettings(local);
    onSave(normalized);
    setSaved(true);
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      setSaved(false);
      if (shouldClose) onClose();
    }, shouldClose ? 480 : 1600);
  };

  // Escape closes, Ctrl/Cmd+Enter saves & closes
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        handleSave(true);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  });

  const handleChange = <K extends keyof ProjectSettingsState>(key: K, value: ProjectSettingsState[K]) => {
    setSaved(false);
    setLocal((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'locationZone') next.projectLocation = String(value);
      return next;
    });
  };

  const handleLogoUpload = async (target: 'companyLogo' | 'clientLogo', file?: File | null) => {
    if (!file) return;
    try {
      const processed = await processUploadedLogoFile(file);
      setSaved(false);
      setFeedback(null);
      setLocal((prev) =>
        target === 'companyLogo'
          ? {
              ...prev,
              companyLogo: processed.dataUrl,
              companyLogoWhite: processed.whiteDataUrl,
              companyLogoIsLight: processed.isLight,
              companyLogoWidth: processed.width,
              companyLogoHeight: processed.height,
            }
          : {
              ...prev,
              clientLogo: processed.dataUrl,
              clientLogoWidth: processed.width,
              clientLogoHeight: processed.height,
            },
      );
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Logo upload failed.' });
    }
  };

  const handleJsonImport = (file?: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const merged = importSettingsFromJson(String(reader.result || ''), local);
        setLocal(merged);
        setSaved(false);
        setFeedback({ kind: 'ok', text: 'Imported project settings & logos from BOQ v2 JSON. Click Save to apply.' });
      } catch (err) {
        setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Could not parse JSON file.' });
      }
    };
    reader.readAsText(file);
  };

  const handleJsonExport = () => {
    const json = buildSettingsExportPayload(normalizeProjectSettings(local));
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const slug = (local.projectName || local.company || 'project').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'project';
    a.href = url;
    a.download = `${slug}_Project_Settings.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1200);
    setFeedback({ kind: 'ok', text: 'Exported portable settings + logos JSON.' });
  };

  const handleReset = () => {
    if (!confirmReset) {
      setConfirmReset(true);
      if (resetTimerRef.current) window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = window.setTimeout(() => setConfirmReset(false), 3500);
      return;
    }
    const fresh = clearProjectSettingsStorage();
    setLocal(fresh);
    onSave(fresh);
    setConfirmReset(false);
    setFeedback({ kind: 'ok', text: 'Project settings reset to defaults.' });
  };

  const isDirty = useMemo(() => JSON.stringify(normalizeProjectSettings(local)) !== JSON.stringify(normalizeProjectSettings(settings)), [local, settings]);
  const summary = useMemo(() => computeProjectSettingsMeta(local), [local]);

  const tabCounts = useMemo(() => {
    const counts: Record<string, { filled: number; total: number }> = {};
    for (const sec of SECTIONS) {
      const filled = sec.fields.filter((f) => String(local[f.key] ?? '').trim().length > 0).length;
      counts[sec.id] = { filled, total: sec.fields.length };
    }
    return counts;
  }, [local]);

  if (!isOpen) return null;

  const visibleSections = activeTab === 'all' ? SECTIONS : SECTIONS.filter((s) => s.id === activeTab);

  const renderLogoUploader = (target: 'companyLogo' | 'clientLogo') => {
    const isCompany = target === 'companyLogo';
    const currentUrl = isCompany ? local.companyLogo : local.clientLogo;
    const isLight = isCompany ? local.companyLogoIsLight : false;
    const w = isCompany ? local.companyLogoWidth : local.clientLogoWidth;
    const h = isCompany ? local.companyLogoHeight : local.clientLogoHeight;
    const inputRef = isCompany ? companyLogoInputRef : clientLogoInputRef;

    return (
      <div
        className={`${styles.logoDropzone} ${draggingKey === target ? styles.logoDropzoneDragging : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDraggingKey(target);
        }}
        onDragLeave={() => setDraggingKey((cur) => (cur === target ? null : cur))}
        onDrop={(e) => {
          e.preventDefault();
          setDraggingKey(null);
          void handleLogoUpload(target, e.dataTransfer?.files?.[0]);
        }}
      >
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          className={styles.hiddenFileInput}
          onChange={(e) => {
            void handleLogoUpload(target, e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        {currentUrl ? (
          <div className={styles.logoPreviewRow}>
            <div className={`${styles.imagePreview} ${isLight ? styles.imagePreviewDark : ''}`}>
              <img src={currentUrl} alt={isCompany ? 'Company logo preview' : 'Client logo preview'} />
            </div>
            <div className={styles.logoPreviewActions}>
              <span className={styles.logoStatusText}>
                {isCompany ? 'Company logo ready' : 'Client logo ready'}
                {isLight ? ' (light logo · auto dark badge)' : ''}
              </span>
              {w && h ? <span className={styles.logoMetaSub}>{w} × {h} px · PNG transparency preserved</span> : null}
              <div className={styles.logoBtnGroup}>
                <button type="button" className={styles.logoActionBtn} onClick={() => inputRef.current?.click()}>
                  Replace
                </button>
                <button
                  type="button"
                  className={`${styles.logoActionBtn} ${styles.logoRemoveBtn}`}
                  onClick={() => {
                    if (isCompany) {
                      setLocal((prev) => ({
                        ...prev,
                        companyLogo: '',
                        companyLogoWhite: '',
                        companyLogoIsLight: false,
                        companyLogoWidth: undefined,
                        companyLogoHeight: undefined,
                      }));
                    } else {
                      setLocal((prev) => ({
                        ...prev,
                        clientLogo: '',
                        clientLogoWidth: undefined,
                        clientLogoHeight: undefined,
                      }));
                    }
                    setSaved(false);
                  }}
                >
                  Remove
                </button>
              </div>
            </div>
          </div>
        ) : (
          <button type="button" className={styles.logoUploadTrigger} onClick={() => inputRef.current?.click()}>
            <Upload size={16} />
            <span>Click or drop {isCompany ? 'company' : 'client'} logo (PNG, JPG, WebP, SVG)</span>
          </button>
        )}
      </div>
    );
  };

  const drawerNode = (
    <>
      <div className={styles.backdrop} onClick={onClose} aria-hidden />
      <aside className={styles.drawer} role="dialog" aria-modal="true" aria-label="Project Settings & Branding">
        {/* Header */}
        <div className={styles.drawerHeader}>
          <div className={styles.headerTitleGroup}>
            <div className={styles.headerIcon}>
              <Building2 size={19} />
            </div>
            <div className={styles.headerText}>
              <h2>Project Settings &amp; Branding</h2>
              <p>Title block details, company &amp; client logos, synced across all exports</p>
            </div>
          </div>
          <div className={styles.headerRight}>
            {local.syncedFromBoqFlowAt && (
              <span className={styles.syncBadge} title={`Synced from BOQ v2 at ${local.syncedFromBoqFlowAt}`}>
                <Check size={11} />
                BOQ v2 Synced
              </span>
            )}
            <button type="button" className={styles.closeBtn} onClick={onClose} aria-label="Close project settings">
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Live Dual-Logo Title Block Preview Card */}
        <div className={styles.previewCard}>
          <div className={styles.previewTopRow}>
            <div className={styles.previewLogoSlot}>
              {local.companyLogo ? (
                <div className={`${styles.previewLogoThumb} ${local.companyLogoIsLight ? styles.previewLogoThumbDark : ''}`} title={local.company || 'Company Logo'}>
                  <img src={local.companyLogo} alt="Company Logo" />
                </div>
              ) : (
                <button type="button" className={styles.previewLogoPlaceholder} onClick={() => setActiveTab('branding')}>
                  <ImageIcon size={11} />
                  + Company Logo
                </button>
              )}
              <span className={styles.previewDividerX}>×</span>
              {local.clientLogo ? (
                <div className={styles.previewLogoThumb} title={local.clientName || 'Client Logo'}>
                  <img src={local.clientLogo} alt="Client Logo" />
                </div>
              ) : (
                <button type="button" className={styles.previewLogoPlaceholder} onClick={() => setActiveTab('branding')}>
                  <ImageIcon size={11} />
                  + Client Logo
                </button>
              )}
            </div>
            <span className={styles.previewChip}>{local.revision || 'Rev 00'}</span>
          </div>

          <div className={styles.previewMeta}>
            <div>
              <div className={`${styles.previewTitle} ${!local.projectName.trim() ? styles.previewTitleEmpty : ''}`}>
                {local.projectName.trim() || 'Untitled Design & Build Project'}
              </div>
              <div className={styles.previewSub}>
                <span>{local.company.trim() || 'Studio'}</span>
                {local.clientName.trim() && <span>· Client: {local.clientName.trim()}</span>}
                {local.projectNumber.trim() && <span>· {local.projectNumber.trim()}</span>}
                {local.locationZone.trim() && <span>· {local.locationZone.trim()}</span>}
              </div>
            </div>
          </div>

          <div className={styles.progressRow}>
            <div className={styles.progressTrack}>
              <div className={styles.progressFill} style={{ width: `${summary.pct}%` }} />
            </div>
            <span className={styles.progressLabel}>
              {summary.pct}% complete ({summary.filled}/{summary.total})
            </span>
          </div>
        </div>

        {/* BOQ v2 Import / Export Bar */}
        <div className={styles.syncToolbar}>
          <div className={styles.syncToolbarHint}>
            <strong>BOQ v2 Sync:</strong> Auto-imports when opened from BOQ v2, or transfer via JSON.
          </div>
          <div className={styles.syncToolbarActions}>
            <input
              ref={jsonImportInputRef}
              type="file"
              accept="application/json,.json"
              className={styles.hiddenFileInput}
              onChange={(e) => {
                handleJsonImport(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className={styles.toolbarBtn}
              onClick={() => jsonImportInputRef.current?.click()}
              title="Import project settings & logos exported from BOQ v2"
            >
              <FileUp size={12} />
              Import BOQ v2
            </button>
            <button
              type="button"
              className={styles.toolbarBtn}
              onClick={handleJsonExport}
              title="Export these project details & logos as a reusable JSON file"
            >
              <Download size={12} />
              Export JSON
            </button>
          </div>
        </div>

        {feedback && (
          <div className={`${styles.importFeedback} ${feedback.kind === 'ok' ? styles.importFeedbackOk : styles.importFeedbackErr}`}>
            {feedback.text}
          </div>
        )}

        {/* Section Tabs */}
        <div className={styles.tabBar} role="tablist">
          {SECTIONS.map((sec) => {
            const c = tabCounts[sec.id];
            return (
              <button
                key={sec.id}
                type="button"
                role="tab"
                aria-selected={activeTab === sec.id}
                className={`${styles.tabBtn} ${activeTab === sec.id ? styles.tabBtnActive : ''}`}
                onClick={() => setActiveTab(sec.id)}
              >
                <span>{sec.label}</span>
                {c && <span className={styles.tabCount}>{c.filled}/{c.total}</span>}
              </button>
            );
          })}
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'all'}
            className={`${styles.tabBtn} ${activeTab === 'all' ? styles.tabBtnActive : ''}`}
            onClick={() => setActiveTab('all')}
          >
            All
          </button>
        </div>

        {/* Scrollable Fields */}
        <div className={styles.drawerBody}>
          {visibleSections.map((section) => (
            <section key={section.id} className={styles.section}>
              <div className={styles.sectionHead}>
                <h3>{section.title}</h3>
                <p>{section.subtitle}</p>
              </div>
              <div className={styles.fieldGrid}>
                {section.fields.map((field) => {
                  const isToggledOff = field.toggleKey ? local[field.toggleKey] === false : false;
                  const val = local[field.key];
                  return (
                    <div
                      key={String(field.key)}
                      className={`${styles.fieldGroup} ${field.span === 2 ? styles.fieldSpan2 : ''} ${isToggledOff ? styles.fieldGroupDisabled : ''}`}
                    >
                      <div className={styles.fieldHeader}>
                        <label className={styles.fieldLabel} htmlFor={`db-prj-${String(field.key)}`}>
                          <span>{field.label}</span>
                          {field.requiredHint && !String(val ?? '').trim() && (
                            <span className={styles.recommendedTag}>Recommended</span>
                          )}
                        </label>
                        {field.toggleKey && (
                          <button
                            type="button"
                            className={`${styles.toggleBtn} ${isToggledOff ? styles.toggleBtnAdd : styles.toggleBtnRemove}`}
                            onClick={() => handleChange(field.toggleKey!, isToggledOff)}
                            title={isToggledOff ? 'Include in generated drawings & documents' : 'Hide from generated drawings & documents'}
                          >
                            {isToggledOff ? '+ Include' : '× Hide'}
                          </button>
                        )}
                      </div>

                      {field.type === 'company-logo' ? (
                        renderLogoUploader('companyLogo')
                      ) : field.type === 'client-logo' ? (
                        renderLogoUploader('clientLogo')
                      ) : field.type === 'color' ? (
                        <div className={styles.colorRow}>
                          <input
                            id={`db-prj-${String(field.key)}`}
                            type="color"
                            className={styles.colorSwatch}
                            value={String(val || '#2563EB')}
                            onChange={(e) => handleChange(field.key, e.target.value as never)}
                          />
                          <input
                            type="text"
                            className={styles.fieldInput}
                            value={String(val || '#2563EB')}
                            onChange={(e) => handleChange(field.key, e.target.value as never)}
                            placeholder="#2563EB"
                          />
                        </div>
                      ) : field.type === 'select' ? (
                        <select
                          id={`db-prj-${String(field.key)}`}
                          className={styles.fieldSelect}
                          value={String(val || '')}
                          onChange={(e) => handleChange(field.key, e.target.value as never)}
                        >
                          {(field.options || []).map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          id={`db-prj-${String(field.key)}`}
                          type={field.type || 'text'}
                          step={field.step}
                          min={field.min}
                          max={field.max}
                          className={styles.fieldInput}
                          value={String(val ?? '')}
                          onChange={(e) => handleChange(field.key, e.target.value as never)}
                          placeholder={field.placeholder}
                          disabled={isToggledOff}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>

        {/* Footer */}
        <div className={styles.drawerFooter}>
          <button
            type="button"
            className={`${styles.resetBtn} ${confirmReset ? styles.resetBtnConfirm : ''}`}
            onClick={handleReset}
            title={confirmReset ? 'Click again to clear all project fields & logos' : 'Reset all project fields'}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <RotateCcw size={13} />
              {confirmReset ? 'Confirm Clear?' : 'Reset'}
            </span>
          </button>

          <div className={styles.footerRight}>
            {isDirty && !saved && <span className={styles.unsavedPill}>Unsaved</span>}
            <button
              type="button"
              className={`${styles.saveBtn} ${saved ? styles.saveBtnSuccess : ''}`}
              onClick={() => handleSave(true)}
              title="Save project details & close (Ctrl+Enter)"
            >
              {saved ? '✓ Saved' : 'Save Project Details'}
            </button>
          </div>
        </div>
      </aside>
    </>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(drawerNode, document.body);
  }
  return drawerNode;
}
