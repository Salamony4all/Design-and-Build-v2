// features/conversation/Composer.tsx — start-screen cards and the bottom prompt bar.
'use client';
import React, { useRef, useState } from 'react';
import { Plus, Sparkles, ArrowUp, X, FileText, Image as ImageIcon, Upload, PenLine, Box, Download, FileSpreadsheet, ClipboardCheck, CalendarRange, Sofa, Ruler, Stamp, ArrowRight, CheckCircle2 } from 'lucide-react';
import type { AttachmentRef } from 'design-build-conversation-core';
import { attachmentRepository } from './attachment-repository';
import renderStyles from '@/features/render/RenderStudio.module.css';

export interface ComposerProps {
  compact?: boolean;
  onSend: (text: string, attachments: AttachmentRef[]) => void;
  onStartImport?: () => void;
  onStartPro?: () => void;
  /** Launch 3D studio on the Build from Image pipeline (AI Vision or CAD Accuracy). */
  onStartBuildFromImage?: (pipeline: 'ai' | 'deterministic', imageFile?: File) => void;
  /** Build a 3D model from an attached drawing. */
  onExtract?: (source: AttachmentRef, method?: 'geometric' | 'ai') => void;
  method?: 'geometric' | 'ai';
  onMethod?: (m: 'geometric' | 'ai') => void;
  /** A build or render is running. */
  busy?: boolean;
  onOpenSettings?: () => void;
  aiExtractionControls?: React.ReactNode;
  aiReady?: boolean;
  /** Precise reads: the user's AI key checks the furniture names (shown once a provider is set up). */
  furnitureCheck?: boolean;
  extendedReview?: boolean;
  onExtendedReview?: (on: boolean) => void;
  onFurnitureCheck?: (on: boolean) => void;
  open?: boolean;
  onToggleOpen?: () => void;
  /** Kept for compatibility; snapshots are taken by the render panel now. */
  onTakeSnapshot?: () => Promise<AttachmentRef | AttachmentRef[] | null>;
  /** Opens the photoreal render panel (set once a model is built). */
  onQuickRender?: () => void;
  onFurnish?: () => void;
  /** Opens the export suite (set once a model is built). */
  onOpenExport?: () => void;
  furnitureReview?: React.ReactNode;
  /** Project branding & logos summary surfaced on the start screen. */
  projectBranding?: {
    projectName?: string;
    companyName?: string;
    companyLogo?: string | null;
    companyLogoIsLight?: boolean;
    clientLogo?: string | null;
    clientLogoIsLight?: boolean;
    hasBasics?: boolean;
    onOpenBranding?: () => void;
  };
}

/** What the export suite hands over (shown on the start screen). */
export const EXPORT_SUITE_ITEMS: { label: string; detail: string; Icon: typeof Download }[] = [
  { label: 'ISO A3 Drawings', detail: 'R2018 DWG · DXF · Vector PDF', Icon: Ruler },
  { label: 'Net-Area BOQ', detail: 'Enclosed takeoff · Excel + PDF', Icon: FileSpreadsheet },
  { label: 'Photoreal Renders', detail: 'AI studio views · 3D walk', Icon: Sparkles },
  { label: 'Submittals', detail: 'MAS · MIR · WIR · Delivery', Icon: ClipboardCheck },
  { label: 'FF&E & Joinery', detail: 'Schedules · mood board · cuts', Icon: Sofa },
  { label: 'Programme', detail: 'Gantt Excel · MS Project XML', Icon: CalendarRange },
];

function fmtSize(bytes?: number): string {
  if (!bytes && bytes !== 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const isCadFile = (f: File) => /\.(dwg|dxf)$/i.test(f.name) || /acad|dwg|dxf/i.test(f.type);
const isVectorDrawingFile = (f: File) => f.type.includes('pdf') || /\.pdf$/i.test(f.name) || isCadFile(f);

export function Composer(props: ComposerProps) {
  const [text, setText] = useState('');
  const [pending, setPending] = useState<AttachmentRef[]>([]);
  const [drag, setDrag] = useState(false);
  const [imgDrag, setImgDrag] = useState(false);
  const [imgPipeline, setImgPipeline] = useState<'ai' | 'deterministic'>('deterministic');
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const imgFileRef = useRef<HTMLInputElement>(null);
  const pendingImgPipeRef = useRef<'ai' | 'deterministic'>('deterministic');
  const method = props.method ?? 'geometric';

  const toRefs = (files: File[]): AttachmentRef[] => files.map((f) => {
    const vectorDrawing = isVectorDrawingFile(f);
    const cad = isCadFile(f);
    const id = crypto.randomUUID();
    attachmentRepository.put(id, f);
    return {
      id,
      kind: vectorDrawing ? 'pdf' : 'image',
      name: f.name,
      byteSize: f.size,
      mime: f.type || (cad ? 'application/acad' : vectorDrawing ? 'application/pdf' : 'application/octet-stream'),
    };
  });

  /** Images can only be read by AI; switch and say so. */
  const methodFor = (ref: AttachmentRef): 'geometric' | 'ai' => {
    if (ref.kind === 'pdf') return method;
    if (method !== 'ai') {
      setNotice('Images are read with AI, so AI is selected.');
      props.onMethod?.('ai');
    }
    return 'ai';
  };

  const addFiles = (files: File[]) => {
    setNotice(null);
    const added = toRefs(files);
    if (!props.compact && added.length > 0 && props.onExtract) {
      // Start screen: building starts as soon as a drawing is chosen.
      const target = added[0];
      const m = methodFor(target);
      if (m === 'ai' && props.aiReady === false) {
        setPending((p) => [...p, ...added]);
        setNotice('Connect an AI provider first (AI Studio, top right), then press Build.');
        return;
      }
      props.onExtract(target, m);
      return;
    }
    setPending((p) => [...p, ...added]);
  };

  const removeAttachment = (id: string) => {
    attachmentRepository.remove(id);
    setPending((p) => p.filter((x) => x.id !== id));
  };

  const drawing = pending.find((a) => a.kind === 'pdf') ?? pending[0];

  const buildFromPending = () => {
    if (!drawing || !props.onExtract || props.busy) return;
    props.onExtract(drawing, methodFor(drawing));
    setPending([]);
    setText('');
  };

  const handleSend = () => {
    if (drawing && props.onExtract) { buildFromPending(); return; }
    if (text.trim()) {
      props.onSend(text.trim(), []);
      setText('');
    }
  };

  // ---- Bottom prompt bar ----
  if (props.compact) {
    const canSubmit = (!!drawing && !props.busy) || !!text.trim();
    const placeholder = drawing
      ? 'Press Build to make a 3D model of this plan'
      : props.onQuickRender
        ? 'Describe a render, e.g. golden hour with oak floors'
        : 'Upload a plan with + to start';
    return (
      <div className="db-gemini-composer-container">
        {pending.length > 0 && (
          <div className="db-gemini-pending-chips">
            {pending.map((a) => (
              <div key={a.id} className="db-gemini-attach-chip">
                {a.kind === 'pdf' ? <FileText size={14} aria-hidden /> : <ImageIcon size={14} aria-hidden />}
                <span className="db-gemini-attach-name">{a.name}</span>
                <span className="db-gemini-attach-size">{fmtSize(a.byteSize)}</span>
                <button type="button" className="db-gemini-chip-remove" onClick={() => removeAttachment(a.id)} aria-label={`Remove ${a.name}`}>
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="db-gemini-pill-bar">
          <button
            type="button"
            className="db-gemini-add-btn"
            onClick={() => fileRef.current?.click()}
            title="Upload a new plan (PDF, DWG, DXF, or image)"
            aria-label="Upload a new plan"
          >
            <Plus size={17} />
          </button>
          <input
            ref={fileRef}
            type="file"
            hidden
            accept="application/pdf,.pdf,.dwg,.dxf,image/png,image/jpeg,.png,.jpg,.jpeg"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              if (files.length > 0) addFiles(files.slice(0, 1));
              e.target.value = '';
            }}
          />

          {props.onQuickRender && !drawing && (
            <button
              type="button"
              className={renderStyles.composerRenderBtn}
              onClick={props.onQuickRender}
              title="Photoreal render of this exact 3D view: walls, doors and windows stay locked"
              aria-label="Photoreal render of this 3D view"
            >
              <Sparkles size={14} aria-hidden />
              <span>Render</span>
            </button>
          )}

          {props.onFurnish && !drawing && (
            <button
              type="button"
              className={`${renderStyles.composerRenderBtn} ${renderStyles.composerFurnishBtn}`}
              onClick={props.onFurnish}
              title="Furnish with BOQ Flow Auto Detect and compare budgets"
              aria-label="Furnish"
            >
              <Sofa size={15} aria-hidden />
              <span>Furnish</span>
            </button>
          )}
          {!drawing && props.furnitureReview}
          {props.onOpenExport && !drawing && (
            <button
              type="button"
              className="db-gemini-export-btn"
              onClick={props.onOpenExport}
              title="Export suite: BOQ, submittals, programme, presentation, FF&E, drawings and the 3D model"
              aria-label="Open the export suite"
            >
              <Download size={14} aria-hidden />
              <span>Export</span>
            </button>
          )}

          <input
            type="text"
            className="db-gemini-input"
            aria-label="Message"
            placeholder={placeholder}
            value={text}
            disabled={!!drawing}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSend();
              }
            }}
          />

          {drawing ? (
            <button
              type="button"
              className="db-gemini-build-btn"
              onClick={buildFromPending}
              disabled={props.busy}
              title="Build a 3D model from this plan (replaces the current model)"
            >
              <Box size={15} aria-hidden />
              <span>Build</span>
            </button>
          ) : (
            <button
              type="button"
              className={`db-gemini-send-btn ${canSubmit ? 'is-active' : ''}`}
              aria-label="Send"
              onClick={handleSend}
              disabled={!canSubmit}
              title="Send (Enter)"
            >
              <ArrowUp size={17} />
            </button>
          )}
        </div>
        {notice && <p className="db-composer-notice" role="status">{notice}</p>}
      </div>
    );
  }

  // ---- Studio Start Screen: Asymmetric Dropzone + PRO & Branding Stack + Handover Suite ----
  const branding = props.projectBranding;
  const hasLogos = Boolean(branding?.companyLogo || branding?.clientLogo);
  const formatTags = method === 'geometric' ? ['DWG', 'DXF', 'PDF'] : ['PDF', 'DWG', 'DXF', 'PNG', 'JPG'];

  return (
    <div className="db-studio-hub">
      <div className="db-studio-grid">
        {/* Primary Hero Dropzone */}
        <div
          className={`db-studio-drop ${drag ? 'is-drag' : ''}`}
          onClick={() => fileRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            const files = Array.from(e.dataTransfer.files);
            if (files.length > 0) addFiles(files.slice(0, 1));
          }}
        >
          <input
            ref={fileRef}
            type="file"
            hidden
            accept={method === 'geometric' ? 'application/pdf,.pdf,.dwg,.dxf' : 'application/pdf,.pdf,.dwg,.dxf,image/png,image/jpeg,.png,.jpg,.jpeg'}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              if (files.length > 0) addFiles(files.slice(0, 1));
              e.target.value = '';
            }}
          />

          <div className="db-studio-drop__top">
            <div className="db-studio-drop__icon">
              <Upload size={22} strokeWidth={2} />
            </div>
            <div className="db-studio-formats" aria-label="Supported file formats">
              {formatTags.map((ext) => (
                <span key={ext} className="db-studio-format-tag">{ext}</span>
              ))}
            </div>
          </div>

          <div className="db-studio-drop__copy" role="button" tabIndex={0} aria-label="Upload a floor plan"
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileRef.current?.click(); }
            }}>
            <h2>{drag ? 'Release to build your 3D model' : 'Upload an architectural floor plan'}</h2>
            <p>
              Drop a drawing here or click to browse. Native CAD layers, blocks, doors, windows,
              and room areas are traced straight into 3D.
            </p>
          </div>

          <div className="db-studio-drop__controls" onClick={(e) => e.stopPropagation()}>
            <div className="db-method-pill" role="radiogroup" aria-label="How to read the plan">
              <button
                type="button"
                role="radio"
                aria-checked={method === 'geometric'}
                className={`db-method-pill__btn ${method === 'geometric' ? 'is-active' : ''}`}
                onClick={(e) => { e.stopPropagation(); setNotice(null); props.onMethod?.('geometric'); }}
              >
                Precise CAD
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={method === 'ai'}
                className={`db-method-pill__btn ${method === 'ai' ? 'is-active' : ''}`}
                onClick={(e) => { e.stopPropagation(); setNotice(null); props.onMethod?.('ai'); }}
              >
                AI Vision
              </button>
            </div>
            {method === 'ai' && props.aiExtractionControls && (
              <div className="db-landing-card__ai-controls">{props.aiExtractionControls}</div>
            )}
            {method === 'geometric' && props.aiReady && props.onFurnitureCheck && (
              <div style={{ display: 'grid', gap: 4 }}>
                <label className="db-landing-card__check">
                  <input
                    type="checkbox"
                    checked={!!props.furnitureCheck}
                    onChange={(e) => props.onFurnitureCheck?.(e.target.checked)}
                  />
                  <span>AI identifies rooms and furniture</span>
                </label>
                {props.furnitureCheck && props.onExtendedReview && (
                  <label className="db-landing-card__check">
                    <input type="checkbox" checked={!!props.extendedReview}
                      onChange={e => props.onExtendedReview?.(e.target.checked)} />
                    <span>Review more symbols (extra AI usage)</span>
                  </label>
                )}
              </div>
            )}
          </div>

          <div className="db-studio-drop__foot" onClick={(e) => e.stopPropagation()}>
            <span className="db-studio-drop__hint">
              {method === 'geometric'
                ? props.aiReady && props.furnitureCheck && props.onFurnitureCheck
                  ? props.extendedReview
                    ? 'Up to 20 batches with two AI reads each. Large plans may take longer.'
                    : 'AI reads high-contrast room views and matches items to measured symbols.'
                  : 'Exact vector geometry & native CAD blocks — no AI key required.'
                : 'Reads scanned PDFs & floor-plan images using your AI key.'}
            </span>
            <button
              type="button"
              className="db-studio-sample-btn"
              onClick={() => props.onStartImport?.()}
            >
              Try sample plan <ArrowRight size={13} aria-hidden />
            </button>
          </div>
        </div>

        {/* Right Column: Secondary Studio Actions */}
        <div className="db-studio-side">
          {props.onStartBuildFromImage && (
            <div
              className={`db-studio-card db-studio-card--image ${imgDrag ? 'is-drag' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setImgDrag(true);
              }}
              onDragLeave={() => setImgDrag(false)}
              onDrop={(e) => {
                e.preventDefault();
                setImgDrag(false);
                const dropped = Array.from(e.dataTransfer.files).find((f) =>
                  /^image\/(jpeg|jpg|png|webp)$/i.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name),
                );
                if (dropped) props.onStartBuildFromImage?.(imgPipeline, dropped);
              }}
              aria-label="Build 3D model from image"
            >
              <input
                ref={imgFileRef}
                type="file"
                hidden
                accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  e.target.value = '';
                  if (chosen) props.onStartBuildFromImage?.(pendingImgPipeRef.current, chosen);
                }}
              />
              <div className="db-studio-card__head">
                <div className="db-studio-card__icon db-studio-card__icon--teal">
                  <ImageIcon size={18} strokeWidth={2} />
                </div>
                <span className="db-studio-pill db-studio-pill--teal">Photo → 3D CAD</span>
              </div>
              <h3>Build from Image</h3>
              <p>
                Turn a booth, kiosk, or display photo into 3D CAD — choose local 3D Vision CAD or Cloud AI Vision.
              </p>
              <div className="db-studio-card__actions">
                <button
                  type="button"
                  className="db-studio-pipe-btn is-cad"
                  onClick={() => {
                    setImgPipeline('deterministic');
                    pendingImgPipeRef.current = 'deterministic';
                    props.onStartBuildFromImage?.('deterministic');
                  }}
                >
                  <Ruler size={13} aria-hidden />
                  <span>CAD Accuracy</span>
                </button>
                <button
                  type="button"
                  className="db-studio-pipe-btn is-ai"
                  onClick={() => {
                    setImgPipeline('ai');
                    pendingImgPipeRef.current = 'ai';
                    props.onStartBuildFromImage?.('ai');
                  }}
                >
                  <Sparkles size={13} aria-hidden />
                  <span>AI Vision</span>
                </button>
              </div>
              <button
                type="button"
                className="db-studio-img-browse"
                onClick={() => {
                  pendingImgPipeRef.current = imgPipeline;
                  imgFileRef.current?.click();
                }}
              >
                <Upload size={12} aria-hidden />
                <span>{imgDrag ? 'Drop image to build' : 'Browse or drop photo'}</span>
              </button>
            </div>
          )}

          <div
            className="db-studio-card db-studio-card--pro"
            onClick={() => props.onStartPro?.()}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onStartPro?.(); } }}
            role="button"
            tabIndex={0}
            aria-label="Start from scratch in the PRO editor"
          >
            <div className="db-studio-card__head">
              <div className="db-studio-card__icon db-studio-card__icon--ink">
                <PenLine size={18} strokeWidth={2} />
              </div>
              <span className="db-studio-pill">3D PRO Studio</span>
            </div>
            <h3>Start from scratch</h3>
            <p>Draft walls, glass partitions, openings, and custom joinery directly in the 3D editor.</p>
            <span className="db-studio-card__cta">
              Open studio editor <ArrowRight size={14} aria-hidden />
            </span>
          </div>

          <div
            className="db-studio-card db-studio-card--brand"
            onClick={() => branding?.onOpenBranding?.()}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); branding?.onOpenBranding?.(); } }}
            role="button"
            tabIndex={0}
            aria-label="Configure project details and logos"
          >
            <div className="db-studio-card__head">
              <div className="db-studio-card__icon db-studio-card__icon--blue">
                <Stamp size={18} strokeWidth={2} />
              </div>
              <span className={`db-studio-status ${hasLogos || branding?.hasBasics ? 'is-ready' : ''}`}>
                {hasLogos || branding?.hasBasics ? (
                  <>
                    <CheckCircle2 size={12} aria-hidden /> Ready
                  </>
                ) : (
                  'BOQ v2 Sync'
                )}
              </span>
            </div>
            <h3>
              {branding?.projectName?.trim()
                ? branding.projectName.trim()
                : 'Project & title block branding'}
            </h3>
            <p>
              {hasLogos
                ? 'Company & Client logos stamped across ISO A3 drawings, BOQ, submittals & programme.'
                : 'Add Company & Client logos and project details — or import directly from BOQ Flow v2.'}
            </p>
            {hasLogos ? (
              <div className="db-studio-brand-logos">
                {branding?.companyLogo && (
                  <span className={`db-studio-logo-chip ${branding.companyLogoIsLight ? 'is-dark' : ''}`}>
                    <img src={branding.companyLogo} alt="Company logo" />
                  </span>
                )}
                {branding?.clientLogo && (
                  <span className={`db-studio-logo-chip ${branding.clientLogoIsLight ? 'is-dark' : ''}`}>
                    <img src={branding.clientLogo} alt="Client logo" />
                  </span>
                )}
                <span className="db-studio-card__cta">
                  Edit <ArrowRight size={13} aria-hidden />
                </span>
              </div>
            ) : (
              <span className="db-studio-card__cta">
                Configure logos &amp; title block <ArrowRight size={14} aria-hidden />
              </span>
            )}
          </div>
        </div>
      </div>

      {pending.length > 0 && (
        <div className="db-landing-pending">
          <div className="db-attachments">
            {pending.map((a) => (
              <span className="db-attach-chip" key={a.id}>
                <FileText size={13} aria-hidden /> {a.name}
                <span className="kind">{fmtSize(a.byteSize)}</span>
                <button aria-label={`Remove ${a.name}`} onClick={() => removeAttachment(a.id)}>×</button>
              </span>
            ))}
          </div>
          <button
            className="db-btn-primary"
            onClick={buildFromPending}
            disabled={!drawing || props.busy || (method === 'ai' && props.aiReady === false)}
          >
            {props.busy ? 'Building…' : 'Build 3D model'}
          </button>
        </div>
      )}

      {notice && <p className="db-composer-notice" role="status">{notice}</p>}

      <section className="db-studio-suite" aria-label="Full handover export suite">
        <div className="db-studio-suite__bar">
          <div className="db-studio-suite__title">
            <Download size={14} strokeWidth={2.2} aria-hidden />
            <span>Full handover package</span>
          </div>
          <span className="db-studio-suite__meta">Download individually or as one branded ZIP</span>
        </div>
        <ul className="db-studio-suite__grid">
          {EXPORT_SUITE_ITEMS.map(({ label, detail, Icon }) => (
            <li key={label}>
              <span className="db-studio-suite__ic" aria-hidden><Icon size={15} strokeWidth={1.9} /></span>
              <span className="db-studio-suite__txt">
                <b>{label}</b>
                <small>{detail}</small>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export default Composer;
