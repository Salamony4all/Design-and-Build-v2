// features/viewer-interaction/ViewerToolbar.tsx
// Floating view toolbar over the official Pascal viewer: 3D / Top views,
// zoom, turning around the model, the plan drawing, history and the PRO
// editor. In PRO it also carries Pascal's drawing tools. Mouse and touch
// navigation stay with the official OrbitControls.

'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useViewer } from '@pascal-app/viewer';
import { hasReturn } from '../furniture/desk-kit';
import type { CustomModelRecipe } from '../furniture/custom-model-builder';
import { convertModel, families, modelTypes, suggestModel } from '../furniture/model-import';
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
  const selectedDeskId = useViewer(s => s.selection?.selectedIds?.length === 1 ? s.selection.selectedIds[0] : undefined);
  const deskSpec = useScene(s => selectedDeskId
    ? (s.nodes[selectedDeskId as keyof typeof s.nodes]?.metadata as { geometrySpec?: CustomModelRecipe } | undefined)?.geometrySpec : undefined);
  const [swappingReturn,setSwappingReturn] = useState(false);
  const [returnError,setReturnError] = useState(false);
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

  // Enriched Supabase GLB catalog + "Import 3D" form state
  const [customGlbModels, setCustomGlbModels] = useState<WorkspaceLibraryItem[]>([]);
  const [brandNames, setBrandNames] = useState<string[]>(['NARBUTAS', 'M&W', 'Ottimo Furniture', 'Arper', 'B&T Design', 'Teknion ME', 'Raha', 'Custom']);
  const [modelUnit, setModelUnit] = useState('auto');
  const [glbFile, setGlbFile] = useState<File | null>(null);
  const [glbInspect, setGlbInspect] = useState<InspectedGlbResult | null>(null);
  const [glbName, setGlbName] = useState('');
  const [glbFamily,setGlbFamily] = useState('');
  const [glbSubtype,setGlbSubtype] = useState('');
  const [familyFilter,setFamilyFilter] = useState('');
  const [placeAfterSave,setPlaceAfterSave] = useState(true);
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
    () => {
      const published = new Set(customGlbModels.filter(m => m.tags.includes('pack:narbutas-v1'))
        .map(m => m.tags.find(t => t.startsWith('code:'))?.slice(5)));
      return [...customGlbModels, ...WORKSPACE_MODEL_LIBRARY.filter(m =>
        !published.has(m.id) && !published.has(m.id.replace(/^meeting-/, '').replace(/^skp-nova-/, 'SketchUp-')))];
    },
    [customGlbModels],
  );

  const filteredWorkspaceItems = useMemo(() => {
    const q = wsQuery.trim().toLowerCase();
    return allLibraryItems.filter((item) => {
      if (familyFilter && item.family !== familyFilter) return false;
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
  }, [allLibraryItems, wsCategory, wsQuery, familyFilter]);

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

      {selectedDeskId && hasReturn(deskSpec) && (
        <button type="button" className="db-toolbar__text" disabled={swappingReturn}
          title="Change the selected workstation return, keeping its size and position"
          onClick={async () => {
            setSwappingReturn(true);
            setReturnError(false);
            try {
              const { swapDeskReturn } = await import('../furniture/plan-furniture');
              await swapDeskReturn(selectedDeskId);
            } catch { setReturnError(true); }
            finally { setSwappingReturn(false); }
          }}>
          {swappingReturn ? 'Updating…' : returnError ? 'Retry return swap' :
            deskSpec?.kit?.returnStyle === 'flush' ? 'Use low cabinet' : 'Use flush return'}
        </button>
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
              <div className="db-model-popover glass" style={{maxHeight:"min(72dvh, 730px)",overflowY:"auto"}}>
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
                    Import 3D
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
                        title="Import a GLB, SKP, 3DS, OBJ or STL model to enrich your shared brand GLB database"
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
                        <Upload size={11} /> + Import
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
                    {customGlbModels.some(m => m.family) && (
                      <select aria-label="Filter by product family" value={familyFilter} onChange={e=>setFamilyFilter(e.target.value)}>
                        <option value="">All families</option>
                        {[...new Set(customGlbModels.map(m=>m.family).filter(Boolean))].sort().map(f=><option key={f}>{f}</option>)}
                      </select>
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
                              {item.family && item.family + ' · '}{item.dimensionsM[0].toFixed(1)}×{item.dimensionsM[2].toFixed(1)}m
                              {item.seats ? ` · ${item.seats}p` : ''}
                            </span>
                          </div>
                        </button>
                      ))}
                      {filteredWorkspaceItems.length === 0 && (
                        <div style={{ gridColumn: '1 / -1', fontSize: 11.5, color: '#64748b', padding: '14px 8px', textAlign: 'center' }}>
                          {wsCategory === 'custom'
                            ? 'No uploaded GLB models yet. Click "+ Import" to upload one to your database.'
                            : 'No matching models found. Try another keyword or import a model.'}
                        </div>
                      )}
                    </div>
                  </div>
                ) : addTab === 'upload-glb' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <div style={{ fontSize: 11, color: '#475569', lineHeight: 1.35 }}>
                      Choose GLB, SKP, 3DS, OBJ, STL or a ZIP with one source model and its textures. Conversion runs in your browser. Saving publishes the GLB to the shared library. Source and GLB must each fit 25 MB.
                    </div>
                    <label>3DS / OBJ / STL source units <select value={modelUnit} onChange={e => setModelUnit(e.target.value)}>
                      {['auto','mm','cm','m','in'].map(u => <option key={u}>{u}</option>)}
                    </select></label>
                    <button
                      type="button"
                      className="db-btn-quiet"
                      disabled={glbUploadBusy}
                      onClick={() => glbFileInput.current?.click()}
                      style={{ width: '100%', height: 'auto', padding: '7px 10px', justifyContent: 'center' }}
                    >
                      <Upload size={12} /> {glbFile ? `${glbFile.name} (${(glbFile.size / 1024 / 1024).toFixed(2)} MB)` : 'Choose 3D model'}
                    </button>
                    <input
                      ref={glbFileInput}
                      type="file"
                      accept=".glb,.skp,.3ds,.stl,.obj,.zip,model/gltf-binary"
                      hidden
                      onChange={async (e) => {
                        let file = e.target.files?.[0];
                        e.target.value = '';
                        if (!file) return;
                        setGlbUploadBusy(true);
                        setAddStatus('Inspecting GLB geometry & dimensions...');
                        try {
                          setGlbFile(null);
                          setGlbInspect(null);
                          setGlbLinkQuery('');
                          setGlbLinkProduct(null);
                          const suggestion = suggestModel(file.name);
                          setGlbFamily(suggestion.family);
                          setGlbSubtype(suggestion.subtype);
                          setGlbCategory(suggestion.category);
                          setGlbBrand(suggestion.family ? 'NARBUTAS' : 'Custom');
                          setAddStatus('Preparing model in your browser…');
                          file = await convertModel(file,modelUnit);
                          const info = await inspectGlbFile(file);
                          setGlbFile(file);
                          setGlbInspect(info);
                          const pretty = file.name.replace(/\.glb$/i, '').replace(/[_-]+/g, ' ').trim();
                          setGlbName(pretty);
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

                    {glbFile && <button type="button" className="db-btn-quiet" disabled={glbUploadBusy} onClick={() => {
                      const href = URL.createObjectURL(glbFile);
                      const link = document.createElement('a');
                      link.href = href;
                      link.download = glbFile.name;
                      link.click();
                      setTimeout(() => URL.revokeObjectURL(href), 30000);
                    }}>Download GLB locally</button>}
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
                        aria-label="Manufacturer" value={glbBrand}
                        onChange={(e) => {setGlbBrand(e.target.value);setGlbLinkProduct(null);setGlbLinkQuery('');}}
                        disabled={glbUploadBusy}
                        style={{ fontSize: 11, padding: '5px 7px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', color: '#0f172a' }}
                      >
                        {[...new Set([glbBrand,...brandNames])].map((b) => (
                          <option key={b} value={b}>{b}</option>
                        ))}
                      </select>
                      <select
                        aria-label="Category" value={glbCategory}
                        onChange={(e) => {
                          const cat = e.target.value as WorkspaceLibraryCategory;
                          setGlbCategory(cat);
                          setGlbSubtype(modelTypes[cat]?.[0] || '');
                        }}
                        disabled={glbUploadBusy}
                        style={{ fontSize: 11, padding: '5px 7px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', color: '#0f172a' }}
                      >
                        {WORKSPACE_LIBRARY_CATEGORIES.map((c) => (
                          <option key={c.id} value={c.id}>{c.label}</option>
                        ))}
                      </select>
                      <label style={{fontSize:11}}>Product family
                        <input list="model-families" style={{width:'100%',boxSizing:'border-box'}} placeholder="Required · choose or type" required maxLength={80}
                          value={glbFamily} onChange={e=>setGlbFamily(e.target.value)} disabled={glbUploadBusy} />
                        <datalist id="model-families">{[...new Set([...families,...customGlbModels.map(m=>m.family).filter(Boolean)])].map(f=><option key={f} value={f}/>)}</datalist>
                      </label>
                      <label style={{fontSize:11}}>Model type
                        <input list="model-subtypes" style={{width:'100%',boxSizing:'border-box'}} value={glbSubtype}
                          onChange={e=>setGlbSubtype(e.target.value)} placeholder="e.g. meeting-table" disabled={glbUploadBusy} />
                        <datalist id="model-subtypes">{(modelTypes[glbCategory] || []).map(t=><option key={t} value={t}/>)}</datalist>
                      </label>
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
                        disabled={glbUploadBusy || !glbFile || !glbFamily.trim()}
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
                              family: glbFamily.trim(),
                              subtype: glbSubtype.trim(),
                              dimensionsM: dims,
                              thumbnailBlob: glbInspect?.thumbnailBlob,
                              thumbnailDataUrl: glbInspect?.thumbnailDataUrl,
                              catalogProductId: glbLinkProduct?.id ?? null,
                            });
                            const status = res.persisted
                              ? 'Saved to ' + (res.item.family || res.item.category) + (glbLinkProduct ? res.linkedCatalogProduct ? ' · BOQ linked' : ' · BOQ link failed' : '')
                              : 'Session only. Sign in for shared saves.';
                            setAddStatus(status);
                            setFamilyFilter('');
                            setWsCategory(res.item.category);
                            setWsQuery('');
                            if (placeAfterSave || !res.persisted) {
                              try {
                                const placed = await installWorkspaceLibraryModel(res.item);
                                if (placed) selectNodes([placed.nodeId]);
                                else setAddStatus(status + ' Open a plan to place it.');
                              } catch { setAddStatus(status + ' Placement failed. Retry from the library.'); }
                            }
                            setGlbFile(null);
                            setGlbInspect(null);
                            setGlbName('');
                            setGlbLinkQuery('');
                            setGlbLinkProduct(null);
                            setAddTab('workspace');
                          } catch (err) {
                            setAddStatus(err instanceof Error ? err.message : 'GLB upload failed');
                          } finally {
                            setGlbUploadBusy(false);
                          }
                        }}
                      >
                        {glbUploadBusy ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
                        {currentUser() ? placeAfterSave ? 'Save & place' : 'Save to library' : 'Place locally'}
                      </button>
                      {glbFile && !glbFamily.trim() && <small>Choose or type a product family to continue.</small>}
                      {currentUser() && <label style={{fontSize:11}}><input type="checkbox" checked={placeAfterSave} onChange={e=>setPlaceAfterSave(e.target.checked)} /> Place after saving</label>}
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
