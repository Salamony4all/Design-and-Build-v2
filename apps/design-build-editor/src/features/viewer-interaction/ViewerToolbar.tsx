// features/viewer-interaction/ViewerToolbar.tsx
// Floating view toolbar over the official Pascal viewer: 3D / Top views,
// zoom, turning around the model, the plan drawing, history and the PRO
// editor. In PRO it also carries Pascal's drawing tools. Mouse and touch
// navigation stay with the official OrbitControls.

'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useViewer } from '@pascal-app/viewer';
import { useScene } from '@pascal-app/core';
import { performGlobalRedo, performGlobalUndo, useSceneHistoryState } from './scene-history';
import { selectNodes } from './selection-context';
import { SCULTA_TEMPLATE_CATALOG } from '../sculta/sculta-templates';
import { installScultaFloorAssembly, resizeReferenceImageFile } from '../sculta/compile-sculta-client';
import { authConfigured, currentUser, openSignIn } from '../auth/auth-session';
import {
  fetchAvailableBrandNames,
  fetchCustomGlbModels,
  inspectGlbFile,
  onCustomGlbModelsChange,
  searchCatalogProductsForLinking,
  uploadCustomGlbModel,
  type CatalogProductLinkCandidate,
  type InspectedGlbResult,
} from '../furniture/custom-glb-store';
import {
  WORKSPACE_LIBRARY_CATEGORIES,
  WORKSPACE_MODEL_LIBRARY,
  getWorkspaceLibraryThumbnail,
  installWorkspaceLibraryModel,
  preloadImportantCommercialGlbs,
  type WorkspaceLibraryCategory,
  type WorkspaceLibraryItem,
} from '../furniture/workspace-library';
import {
  Box,
  Footprints,
  Layers,
  Loader2,
  PenLine,
  Plus,
  Redo2,
  RotateCcwSquare,
  RotateCwSquare,
  Scan,
  Undo2,
  Upload,
  View,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

interface Props {
  /** 3D view of the whole model (pressing it again re-centres). */
  onFitProject: () => void;
  onFitSelection: () => void;
  /** Top view of the whole plan. */
  onTopView: () => void;
  onResetView?: () => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onTurnLeft?: () => void;
  onTurnRight?: () => void;
  /** Walk inside the model at eye height (shown when given). */
  onWalk?: () => void;
  /** Walk mode: step through the lens presets. */
  onLensStep?: () => void;
  /** Walk mode: current lens, 35 mm-equivalent. */
  lensMm?: number;
  viewMode?: '3d' | 'top' | 'walk';
  proEnabled?: boolean;
  mode?: 'standard' | 'pro';
  onToggleMode?: () => void;
  orientation?: 'vertical' | 'horizontal';
}

function ToolButton(p: { label: string; onClick?: () => void; on?: boolean; disabled?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={p.label}
      aria-label={p.label}
      aria-pressed={p.on}
      disabled={p.disabled}
      className={[p.on ? 'on' : '', p.disabled ? 'is-disabled' : '', p.className ?? ''].join(' ').trim()}
      onClick={p.onClick}
    >
      {p.children}
    </button>
  );
}

export function ViewerToolbar({
  onFitProject,
  onFitSelection,
  onTopView,
  onZoomIn,
  onZoomOut,
  onTurnLeft,
  onTurnRight,
  onWalk,
  onLensStep,
  lensMm,
  viewMode = '3d',
  proEnabled,
  mode,
  onToggleMode,
  orientation = 'vertical',
}: Props) {
  const cameraMode = useViewer((s) => s.cameraMode);
  const setCameraMode = useViewer((s) => s.setCameraMode);
  const showGuides = useViewer((s) => s.showGuides);
  const setShowGuides = useViewer((s) => s.setShowGuides);
  const selectedCount = useViewer((s) => s.selection?.selectedIds?.length ?? 0);

  const { canUndo, canRedo } = useSceneHistoryState();
  const isPro = mode === 'pro';
  const [addOpen, setAddOpen] = useState(false);
  const [addTab, setAddTab] = useState<'workspace' | 'upload-glb' | 'sculta'>('workspace');
  const [wsCategory, setWsCategory] = useState<'all' | WorkspaceLibraryCategory>('all');
  const [wsQuery, setWsQuery] = useState('');
  const [addBusy, setAddBusy] = useState(false);
  const [addPrompt, setAddPrompt] = useState('');
  const [addRefImg, setAddRefImg] = useState<{ dataUrl: string; title: string } | null>(null);
  const [addStatus, setAddStatus] = useState<string | null>(null);
  const addRefInput = useRef<HTMLInputElement | null>(null);

  // Enriched Supabase GLB catalog + "Upload GLB" form state
  const [customGlbModels, setCustomGlbModels] = useState<WorkspaceLibraryItem[]>([]);
  const [brandNames, setBrandNames] = useState<string[]>(['NARBUTAS', 'M&W', 'Ottimo Furniture', 'Arper', 'B&T Design', 'Teknion ME', 'Raha', 'Custom']);
  const [glbFile, setGlbFile] = useState<File | null>(null);
  const [glbInspect, setGlbInspect] = useState<InspectedGlbResult | null>(null);
  const [glbName, setGlbName] = useState('');
  const [glbBrand, setGlbBrand] = useState('NARBUTAS');
  const [glbCategory, setGlbCategory] = useState<WorkspaceLibraryCategory>('narbutas');
  const [glbDimW, setGlbDimW] = useState('1.4');
  const [glbDimH, setGlbDimH] = useState('0.9');
  const [glbDimD, setGlbDimD] = useState('0.8');
  const [glbLinkQuery, setGlbLinkQuery] = useState('');
  const [glbLinkCandidates, setGlbLinkCandidates] = useState<CatalogProductLinkCandidate[]>([]);
  const [glbLinkProduct, setGlbLinkProduct] = useState<CatalogProductLinkCandidate | null>(null);
  const [glbUploadBusy, setGlbUploadBusy] = useState(false);
  const glbFileInput = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    preloadImportantCommercialGlbs();
    const unsub = onCustomGlbModelsChange(setCustomGlbModels);
    void fetchCustomGlbModels();
    return unsub;
  }, []);

  useEffect(() => {
    if (!addOpen) return;
    void fetchCustomGlbModels();
    if (addTab === 'upload-glb') {
      void fetchAvailableBrandNames().then(setBrandNames);
    }
  }, [addOpen, addTab]);

  useEffect(() => {
    if (addTab !== 'upload-glb' || glbLinkQuery.trim().length < 2) {
      setGlbLinkCandidates([]);
      return;
    }
    let alive = true;
    const t = window.setTimeout(() => {
      void searchCatalogProductsForLinking(glbBrand, glbLinkQuery).then((rows) => {
        if (alive) setGlbLinkCandidates(rows);
      });
    }, 220);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [addTab, glbBrand, glbLinkQuery]);

  const allLibraryItems = useMemo(
    () => [...customGlbModels, ...WORKSPACE_MODEL_LIBRARY],
    [customGlbModels],
  );

  const filteredWorkspaceItems = useMemo(() => {
    const q = wsQuery.trim().toLowerCase();
    return allLibraryItems.filter((item) => {
      if (wsCategory === 'custom') {
        if (!item.directGlbUrl) return false;
      } else if (wsCategory !== 'all' && item.category !== wsCategory) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.shortLabel.toLowerCase().includes(q) ||
        (item.brand ? item.brand.toLowerCase().includes(q) : false) ||
        item.summary.toLowerCase().includes(q) ||
        item.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [allLibraryItems, wsCategory, wsQuery]);

  // In PRO the drawing tools live in the editor's build dock (ProOverlay), with
  // labels; this bar keeps the views, history and the way out.
  return (
    <div
      className={`db-toolbar glass ${orientation === 'horizontal' ? 'is-horizontal' : ''} ${isPro ? 'db-toolbar--pro' : 'db-toolbar--main'}`}
      role="toolbar"
      aria-label="View controls"
    >
      <div className="db-seg" role="radiogroup" aria-label="View">
        <button
          type="button"
          role="radio"
          aria-checked={viewMode === '3d'}
          className={viewMode === '3d' ? 'on' : ''}
          onClick={onFitProject}
          title={viewMode === '3d' ? 'Show the whole model again (H)' : '3D view of the whole model (H)'}
        >
          3D
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={viewMode === 'top'}
          className={viewMode === 'top' ? 'on' : ''}
          onClick={onTopView}
          title="Top view of the whole plan (T)"
        >
          Top
        </button>
        {onWalk && (
          <button
            type="button"
            role="radio"
            aria-checked={viewMode === 'walk'}
            className={`db-seg__walk ${viewMode === 'walk' ? 'on' : ''}`}
            onClick={onWalk}
            title={viewMode === 'walk' ? 'Stand here again, level (V)' : 'Walk inside at eye height, with a wide lens (V)'}
          >
            <Footprints size={14} aria-hidden />
            <span>Walk</span>
          </button>
        )}
      </div>

      {onZoomOut && onZoomIn && viewMode !== 'walk' && (
        <>
          <div className="sep db-tb-zoom" />
          <ToolButton label="Zoom out (−)" onClick={onZoomOut} className="db-tb-zoom"><ZoomOut size={18} /></ToolButton>
          <ToolButton label="Zoom in (+)" onClick={onZoomIn} className="db-tb-zoom"><ZoomIn size={18} /></ToolButton>
        </>
      )}

      {onZoomOut && onZoomIn && viewMode === 'walk' && (
        <>
          <div className="sep" />
          <ToolButton label="Wider lens (−)" onClick={onZoomOut}><ZoomOut size={18} /></ToolButton>
          <button
            type="button"
            className="db-lens-chip"
            onClick={onLensStep}
            title="Lens (35 mm equivalent). Tap for 14 / 18 / 24 / 35 mm, or pinch the view."
            aria-label={`Lens ${Math.round(lensMm ?? 18)} millimetres`}
          >
            {Math.round(lensMm ?? 18)}<small>mm</small>
          </button>
          <ToolButton label="Narrower lens (+)" onClick={onZoomIn}><ZoomIn size={18} /></ToolButton>
        </>
      )}

      {onTurnLeft && onTurnRight && viewMode !== 'walk' && (
        <>
          <div className="sep db-tb-turn" />
          <ToolButton label="Turn left (Q)" onClick={onTurnLeft} className="db-tb-turn"><RotateCcwSquare size={18} /></ToolButton>
          <ToolButton label="Turn right (E)" onClick={onTurnRight} className="db-tb-turn"><RotateCwSquare size={18} /></ToolButton>
        </>
      )}

      {selectedCount > 0 && (
        <ToolButton label="Zoom to the selection (F)" onClick={onFitSelection} className="db-tb-scan"><Scan size={18} /></ToolButton>
      )}
      {isPro && (
        <ToolButton
          label={cameraMode === 'orthographic' ? 'Switch to perspective' : 'Switch to orthographic'}
          on={cameraMode === 'orthographic'}
          onClick={() => setCameraMode(cameraMode === 'perspective' ? 'orthographic' : 'perspective')}
          className="db-tb-ortho"
        ><View size={17} /></ToolButton>
      )}

      <div className="sep" />
      <ToolButton label={showGuides ? 'Hide the plan drawing' : 'Show the plan drawing'} on={showGuides} onClick={() => setShowGuides(!showGuides)}>
        <Layers size={17} />
      </ToolButton>

      <div className="db-tb-group db-tb-desk">
        <div className="sep" />
        <ToolButton label="Undo (Ctrl+Z)" disabled={!canUndo} onClick={() => performGlobalUndo()}><Undo2 size={17} /></ToolButton>
        <ToolButton label="Redo (Ctrl+Y)" disabled={!canRedo} onClick={() => performGlobalRedo()}><Redo2 size={17} /></ToolButton>
      </div>

      {!isPro && (
        <>
          <div className="sep" />
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className={`db-toolbar__text ${addOpen ? 'on' : ''}`}
              title="Add 3D Workspace Models (Meeting Rooms, Workstations, Cubicles, Pods) or fabricate a custom model with Sculta"
              onClick={() => setAddOpen((v) => !v)}
            >
              <Plus size={15} />
              <span>New Model</span>
            </button>
            {addOpen && (
              <div className="db-model-popover glass">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 9 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Box size={14} /> 3D Models Library &amp; Custom Builder
                  </span>
                  <button type="button" className="db-model-popover__close" onClick={() => setAddOpen(false)} aria-label="Close new model picker">
                    <X size={14} />
                  </button>
                </div>

                <div className="db-model-popover__tabs">
                  <button
                    type="button"
                    className={`db-model-popover__tab ${addTab === 'workspace' ? 'is-active' : ''}`}
                    onClick={() => setAddTab('workspace')}
                  >
                    Library ({allLibraryItems.length})
                  </button>
                  <button
                    type="button"
                    className={`db-model-popover__tab ${addTab === 'upload-glb' ? 'is-active' : ''}`}
                    onClick={() => setAddTab('upload-glb')}
                  >
                    Upload GLB
                  </button>
                  <button
                    type="button"
                    className={`db-model-popover__tab ${addTab === 'sculta' ? 'is-active' : ''}`}
                    onClick={() => setAddTab('sculta')}
                  >
                    Sculta AI
                  </button>
                </div>

                {addTab === 'workspace' ? (
                  <div>
                    <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                      <input
                        type="text"
                        value={wsQuery}
                        onChange={(e) => setWsQuery(e.target.value)}
                        placeholder="Search NARBUTAS, linear train, bed, fashion, kiosk..."
                        style={{
                          flex: 1,
                          fontSize: 11.5,
                          padding: '6px 9px',
                          borderRadius: 7,
                          border: '1px solid #cbd5e1',
                          background: '#ffffff',
                          color: '#0f172a',
                          boxSizing: 'border-box',
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => setAddTab('upload-glb')}
                        title="Upload a .glb 3D model to enrich your shared brand GLB database"
                        style={{
                          width: 'auto',
                          height: 'auto',
                          padding: '5px 9px',
                          borderRadius: 7,
                          border: '1px solid rgba(59,130,246,0.35)',
                          background: 'rgba(59,130,246,0.08)',
                          color: '#1d4ed8',
                          fontSize: 11,
                          fontWeight: 600,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          whiteSpace: 'nowrap',
                          cursor: 'pointer',
                        }}
                      >
                        <Upload size={11} /> + GLB
                      </button>
                    </div>
                    <div className="db-model-popover__pills">
                      <button
                        type="button"
                        className={`db-model-popover__pill ${wsCategory === 'all' ? 'is-active' : ''}`}
                        onClick={() => setWsCategory('all')}
                      >
                        All ({allLibraryItems.length})
                      </button>
                      {WORKSPACE_LIBRARY_CATEGORIES.map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          className={`db-model-popover__pill ${wsCategory === cat.id ? 'is-active' : ''}`}
                          onClick={() => setWsCategory(cat.id)}
                        >
                          {cat.id === 'custom' ? `${cat.label} (${customGlbModels.length})` : cat.label}
                        </button>
                      ))}
                    </div>
                    {addStatus && (
                      <div style={{ fontSize: 11, color: '#0f766e', marginBottom: 7 }}>{addStatus}</div>
                    )}
                    <div className="db-model-popover__grid">
                      {filteredWorkspaceItems.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className="db-model-popover__card"
                          disabled={addBusy}
                          title={item.summary}
                          onClick={async () => {
                            setAddBusy(true);
                            setAddStatus(`Placing ${item.shortLabel}...`);
                            try {
                              const res = await installWorkspaceLibraryModel(item);
                              if (res) {
                                selectNodes([res.nodeId]);
                                setAddStatus(null);
                                setAddOpen(false);
                              } else {
                                setAddStatus('Open or upload a floor plan first to place models.');
                              }
                            } catch (err) {
                              setAddStatus(err instanceof Error ? err.message : 'Placement failed');
                            } finally {
                              setAddBusy(false);
                            }
                          }}
                        >
                          <img
                            src={getWorkspaceLibraryThumbnail(item)}
                            alt=""
                            width={38}
                            height={38}
                            className="db-model-popover__card-thumb"
                          />
                          <div className="db-model-popover__card-info">
                            <span className="db-model-popover__card-title">{item.shortLabel}</span>
                            <span className="db-model-popover__card-meta">
                              {item.brand ? `${item.brand} · ` : ''}
                              {item.dimensionsM[0].toFixed(1)}×{item.dimensionsM[2].toFixed(1)}m
                              {item.seats ? ` · ${item.seats}p` : ''}
                            </span>
                          </div>
                        </button>
                      ))}
                      {filteredWorkspaceItems.length === 0 && (
                        <div style={{ gridColumn: '1 / -1', fontSize: 11.5, color: '#64748b', padding: '14px 8px', textAlign: 'center' }}>
                          {wsCategory === 'custom'
                            ? 'No uploaded GLB models yet. Click "+ GLB" to upload one to your database.'
                            : 'No matching models found. Try another keyword or upload a custom .glb.'}
                        </div>
                      )}
                    </div>
                  </div>
                ) : addTab === 'upload-glb' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <div style={{ fontSize: 11, color: '#475569', lineHeight: 1.35 }}>
                      Upload a binary <code>.glb</code> model (up to 25 MB) to save it to your shared Supabase <b>furniture-glb</b> library and optionally link it to a BOQ v2 brand product.
                    </div>
                    <button
                      type="button"
                      className="db-btn-quiet"
                      disabled={glbUploadBusy}
                      onClick={() => glbFileInput.current?.click()}
                      style={{ width: '100%', height: 'auto', padding: '7px 10px', justifyContent: 'center' }}
                    >
                      <Upload size={12} /> {glbFile ? `${glbFile.name} (${(glbFile.size / 1024 / 1024).toFixed(2)} MB)` : 'Choose .glb 3D Model File'}
                    </button>
                    <input
                      ref={glbFileInput}
                      type="file"
                      accept=".glb,model/gltf-binary"
                      hidden
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (!file) return;
                        setGlbUploadBusy(true);
                        setAddStatus('Inspecting GLB geometry & dimensions...');
                        try {
                          const info = await inspectGlbFile(file);
                          setGlbFile(file);
                          setGlbInspect(info);
                          const pretty = file.name.replace(/\.glb$/i, '').replace(/[_-]+/g, ' ').trim();
                          setGlbName((prev) => prev || pretty);
                          setGlbDimW(String(info.dimensionsM[0]));
                          setGlbDimH(String(info.dimensionsM[1]));
                          setGlbDimD(String(info.dimensionsM[2]));
                          setAddStatus(`Ready: ${info.meshCount || 1} meshes · ${info.dimensionsM[0]}×${info.dimensionsM[2]}×${info.dimensionsM[1]}m`);
                        } catch (err) {
                          setGlbFile(null);
                          setGlbInspect(null);
                          setAddStatus(err instanceof Error ? err.message : 'Invalid GLB file');
                        } finally {
                          setGlbUploadBusy(false);
                        }
                      }}
                    />

                    {glbInspect && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 7px', borderRadius: 7, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                        {glbInspect.thumbnailDataUrl && (
                          <img
                            src={glbInspect.thumbnailDataUrl}
                            alt="GLB preview"
                            style={{ width: 44, height: 44, borderRadius: 6, objectFit: 'cover', border: '1px solid #cbd5e1' }}
                          />
                        )}
                        <div style={{ fontSize: 10.5, color: '#334155', lineHeight: 1.35 }}>
                          <div><b>{glbInspect.meshCount || 1}</b> meshes · {(glbInspect.fileBytes / 1024).toFixed(0)} KB</div>
                          <div>Auto-measured: {glbInspect.dimensionsM[0]}W × {glbInspect.dimensionsM[2]}D × {glbInspect.dimensionsM[1]}H m</div>
                        </div>
                      </div>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <input
                        type="text"
                        value={glbName}
                        onChange={(e) => setGlbName(e.target.value)}
                        placeholder="Model Name (e.g. NOVA U 4-Pax)"
                        disabled={glbUploadBusy}
                        style={{ gridColumn: '1 / -1', fontSize: 11.5, padding: '5px 8px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', color: '#0f172a' }}
                      />
                      <select
                        value={glbBrand}
                        onChange={(e) => setGlbBrand(e.target.value)}
                        disabled={glbUploadBusy}
                        style={{ fontSize: 11, padding: '5px 7px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', color: '#0f172a' }}
                      >
                        {brandNames.map((b) => (
                          <option key={b} value={b}>{b}</option>
                        ))}
                      </select>
                      <select
                        value={glbCategory}
                        onChange={(e) => setGlbCategory(e.target.value as WorkspaceLibraryCategory)}
                        disabled={glbUploadBusy}
                        style={{ fontSize: 11, padding: '5px 7px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', color: '#0f172a' }}
                      >
                        {WORKSPACE_LIBRARY_CATEGORIES.map((c) => (
                          <option key={c.id} value={c.id}>{c.label}</option>
                        ))}
                      </select>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 5 }}>
                      <label style={{ fontSize: 10, color: '#64748b' }}>
                        Width (m)
                        <input
                          type="number"
                          step="0.05"
                          min="0.15"
                          value={glbDimW}
                          onChange={(e) => setGlbDimW(e.target.value)}
                          style={{ width: '100%', fontSize: 11, padding: '4px 6px', borderRadius: 5, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                        />
                      </label>
                      <label style={{ fontSize: 10, color: '#64748b' }}>
                        Depth (m)
                        <input
                          type="number"
                          step="0.05"
                          min="0.15"
                          value={glbDimD}
                          onChange={(e) => setGlbDimD(e.target.value)}
                          style={{ width: '100%', fontSize: 11, padding: '4px 6px', borderRadius: 5, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                        />
                      </label>
                      <label style={{ fontSize: 10, color: '#64748b' }}>
                        Height (m)
                        <input
                          type="number"
                          step="0.05"
                          min="0.15"
                          value={glbDimH}
                          onChange={(e) => setGlbDimH(e.target.value)}
                          style={{ width: '100%', fontSize: 11, padding: '4px 6px', borderRadius: 5, border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                        />
                      </label>
                    </div>

                    <div>
                      <input
                        type="text"
                        value={glbLinkQuery}
                        onChange={(e) => {
                          setGlbLinkQuery(e.target.value);
                          setGlbLinkProduct(null);
                        }}
                        placeholder={`Optional: link to ${glbBrand} product in BOQ v2 DB...`}
                        disabled={glbUploadBusy}
                        style={{ width: '100%', fontSize: 11, padding: '5px 8px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', color: '#0f172a', boxSizing: 'border-box' }}
                      />
                      {glbLinkProduct && (
                        <div style={{ fontSize: 10.5, color: '#0f766e', marginTop: 3 }}>
                          Linked to DB product: <b>{glbLinkProduct.brand} — {glbLinkProduct.model}</b>
                        </div>
                      )}
                      {!glbLinkProduct && glbLinkCandidates.length > 0 && (
                        <div style={{ maxHeight: 88, overflowY: 'auto', marginTop: 3, border: '1px solid #e2e8f0', borderRadius: 6, background: '#fff' }}>
                          {glbLinkCandidates.map((cand) => (
                            <button
                              key={cand.id}
                              type="button"
                              onClick={() => {
                                setGlbLinkProduct(cand);
                                setGlbLinkQuery(cand.model);
                                setGlbLinkCandidates([]);
                              }}
                              style={{
                                width: '100%',
                                height: 'auto',
                                textAlign: 'left',
                                justifyContent: 'flex-start',
                                padding: '4px 7px',
                                fontSize: 10.5,
                                color: '#1e293b',
                                borderBottom: '1px solid #f1f5f9',
                                borderRadius: 0,
                              }}
                            >
                              {cand.brand} · {cand.model}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {addStatus && (
                      <div style={{ fontSize: 11, color: '#0f766e' }}>{addStatus}</div>
                    )}

                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="db-wall-btn"
                        disabled={glbUploadBusy || !glbFile}
                        style={{ flex: 1, height: 'auto', padding: '7px 10px', justifyContent: 'center' }}
                        onClick={async () => {
                          if (!glbFile) return;
                          setGlbUploadBusy(true);
                          setAddStatus('Uploading GLB to library...');
                          try {
                            const dims: [number, number, number] = [
                              Math.max(0.15, Number(glbDimW) || 1.2),
                              Math.max(0.15, Number(glbDimH) || 0.9),
                              Math.max(0.15, Number(glbDimD) || 0.8),
                            ];
                            const res = await uploadCustomGlbModel({
                              file: glbFile,
                              name: glbName.trim() || glbFile.name.replace(/\.glb$/i, ''),
                              brand: glbBrand,
                              category: glbCategory,
                              dimensionsM: dims,
                              thumbnailBlob: glbInspect?.thumbnailBlob,
                              thumbnailDataUrl: glbInspect?.thumbnailDataUrl,
                              catalogProductId: glbLinkProduct?.id ?? null,
                            });
                            const placed = await installWorkspaceLibraryModel(res.item);
                            if (placed) selectNodes([placed.nodeId]);
                            setAddStatus(
                              res.persisted
                                ? `Saved to Supabase DB${res.linkedCatalogProduct ? ' & linked to BOQ product' : ''} and placed in scene!`
                                : 'Placed locally (sign in to persist to shared Supabase DB).',
                            );
                            setGlbFile(null);
                            setGlbInspect(null);
                            setGlbName('');
                            setGlbLinkQuery('');
                            setGlbLinkProduct(null);
                            if (placed) setAddOpen(false);
                          } catch (err) {
                            setAddStatus(err instanceof Error ? err.message : 'GLB upload failed');
                          } finally {
                            setGlbUploadBusy(false);
                          }
                        }}
                      >
                        {glbUploadBusy ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
                        {currentUser() ? 'Upload to DB & Place' : 'Place Locally'}
                      </button>
                      {authConfigured() && !currentUser() && (
                        <button
                          type="button"
                          onClick={() => openSignIn('Sign in to save uploaded GLB models into your shared Supabase catalog.')}
                          style={{
                            width: 'auto',
                            height: 'auto',
                            padding: '6px 9px',
                            borderRadius: 7,
                            border: '1px solid #cbd5e1',
                            background: '#fff',
                            color: '#1e293b',
                            fontSize: 11,
                            fontWeight: 600,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          Sign in
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div>
                    <div style={{ fontSize: 10.5, fontWeight: 600, color: '#334155', marginBottom: 4 }}>
                      1. Reference Photo (Booth, Kiosk, Stand or Custom Item)
                    </div>
                    <div style={{ marginBottom: 8 }}>
                      <button
                        type="button"
                        className="db-btn-quiet"
                        disabled={addBusy}
                        onClick={() => addRefInput.current?.click()}
                        style={{ width: '100%', justifyContent: 'center' }}
                      >
                        <Upload size={12} /> {addRefImg ? `Ref: ${addRefImg.title}` : 'Upload Reference Image / Sketch'}
                      </button>
                      {addRefImg && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 5 }}>
                          <img
                            src={addRefImg.dataUrl}
                            alt={addRefImg.title}
                            style={{ width: 42, height: 42, objectFit: 'cover', borderRadius: 6, border: '1px solid rgba(148,163,184,0.4)' }}
                          />
                          <span style={{ fontSize: 10.5, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {addRefImg.title}
                          </span>
                          <button type="button" className="db-wall-reset" onClick={() => setAddRefImg(null)}>Clear</button>
                        </div>
                      )}
                      <input
                        ref={addRefInput}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        hidden
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          if (!file) return;
                          try {
                            const resized = await resizeReferenceImageFile(file);
                            setAddRefImg(resized);
                            setAddStatus(null);
                          } catch {
                            setAddStatus('Could not read reference image');
                          }
                        }}
                      />
                    </div>
                    <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
                      <input
                        type="text"
                        value={addPrompt}
                        onChange={(e) => setAddPrompt(e.target.value)}
                        placeholder="Describe stand, kiosk, ribbed booth or size (e.g. 4x3m)..."
                        disabled={addBusy}
                        style={{
                          flex: 1,
                          fontSize: 11,
                          padding: '5px 8px',
                          borderRadius: 6,
                          border: '1px solid rgba(148,163,184,0.35)',
                          background: '#ffffff',
                          color: '#0f172a',
                        }}
                      />
                      <button
                        type="button"
                        className="db-wall-btn"
                        disabled={addBusy || (!addPrompt.trim() && !addRefImg)}
                        onClick={async () => {
                          setAddBusy(true);
                          setAddStatus(addRefImg ? 'Analyzing photo & space scale with AI + Sculta...' : 'Building custom 3D model...');
                          try {
                            const res = await installScultaFloorAssembly({
                              prompt: addPrompt.trim() || undefined,
                              referenceImageDataUrl: addRefImg?.dataUrl,
                              referenceImageTitle: addRefImg?.title,
                            });
                            if (res) {
                              setAddPrompt('');
                              setAddRefImg(null);
                              setAddStatus(null);
                              selectNodes([res.nodeId]);
                              setAddOpen(false);
                            }
                          } catch (err) {
                            setAddStatus(err instanceof Error ? err.message : 'Build failed');
                          } finally {
                            setAddBusy(false);
                          }
                        }}
                      >
                        {addBusy ? <Loader2 size={11} className="animate-spin" /> : <Wand2 size={11} />} Build
                      </button>
                    </div>
                    {addStatus && (
                      <div style={{ fontSize: 10.5, color: '#0f766e', marginBottom: 8 }}>{addStatus}</div>
                    )}

                    <div style={{ fontSize: 10.5, fontWeight: 600, color: '#475569', marginBottom: 5 }}>
                      2. Or Start from Fabrication Template (Shop Drawing Ready)
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {SCULTA_TEMPLATE_CATALOG.filter((t) => t.placement === 'floor').map((tpl) => (
                        <button
                          key={tpl.id}
                          type="button"
                          className="db-wall-chip"
                          disabled={addBusy}
                          title={tpl.description}
                          onClick={async () => {
                            setAddBusy(true);
                            try {
                              const res = await installScultaFloorAssembly({
                                templateId: tpl.id,
                                referenceImageDataUrl: addRefImg?.dataUrl,
                                referenceImageTitle: addRefImg?.title,
                              });
                              if (res) {
                                setAddRefImg(null);
                                selectNodes([res.nodeId]);
                                setAddOpen(false);
                              }
                            } finally {
                              setAddBusy(false);
                            }
                          }}
                        >
                          {tpl.shortLabel}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {proEnabled && (
        <>
          <div className="sep" />
          <button
            type="button"
            className={`db-toolbar__text ${isPro ? 'on' : ''}`}
            title={isPro ? 'Leave the PRO editor' : 'Edit the model in the PRO editor'}
            onClick={onToggleMode}
          >
            <PenLine size={15} />
            <span>{isPro ? 'Done' : 'Edit'}</span>
          </button>
        </>
      )}
    </div>
  );
}
