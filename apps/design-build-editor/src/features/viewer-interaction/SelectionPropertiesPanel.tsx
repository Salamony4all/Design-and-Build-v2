// features/viewer-interaction/SelectionPropertiesPanel.tsx
// What is selected: a short card with the element's name and size, a "Zoom
// to it" action and the technical details folded away. Hides when nothing is
// selected. Reads Pascal selection (read-only bridge) — never mutates the scene.

'use client';
import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Box,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Layers,
  Link2,
  Loader2,
  Maximize2,
  MoveHorizontal,
  Paintbrush,
  PenLine,
  RotateCcw,
  Scan,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Wand2,
  AlertTriangle,
  X,
} from 'lucide-react';
import { useScene } from '@pascal-app/core';
import type { ScultaAssemblyMetadata } from 'design-build-export-services';
import { useWallDone, wallEditRequests, type WallDoneRef } from '../sculta/wall-edit-session';
import { SavedPhotoWallEditor } from '../sculta/SavedPhotoWallEditor';
import { BoothEditStudio } from '../sculta/BoothEditStudio';
import { BoothProcessInspector } from '../sculta/BoothProcessInspector';
import { hasExternalMeshLoad, isDeformedMeshOnlySculta } from '../sculta/geometry-revision';
import { exportSelectedItem3D, type Item3DExportFormat } from '../sculta/model-3d-export';
import { FeatureWallStudio } from '../sculta/FeatureWallStudio';
import { StructureAddonStudio } from '../sculta/StructureAddonStudio';
import { WALL_IMAGE_ACCEPT } from '../sculta/wall-image';
import { PhotoWallCrop } from '../sculta/PhotoWallCrop';
import {
  SCULTA_TEMPLATE_CATALOG,
  type ScultaTemplateId,
} from '../sculta/sculta-templates';
import {
  getStructureAddon,
  installScultaFloorAssembly,
  recompileScultaItemNode,
  resizeReferenceImageFile,
} from '../sculta/compile-sculta-client';
import {
  GLASS_PARTITION_DOOR_SLOTS,
  GLASS_PARTITION_FRAME_DEPTH_M,
  GLASS_PARTITION_FRAME_THICKNESS_M,
  isGlassWallNode,
  resolvePascalDoorRenderConfig,
  upgradeWideDoorsInScene,
  type PascalDoorType,
} from '../door-pilot/door-type-map';
import { useSelectionActionStore } from '../pro/selection-action-store';
import { useSelectionInfo, clearSelection, selectNodes, type SelectedNodeInfo } from './selection-context';
import {
  findConnectedWallIds,
  getLastClickedWall,
  subscribeLastClickedWall,
  type LastClickedWallInfo,
  type WallLike,
} from './wall-selection-helper';
import {
  SLAB_CLADDING_PRESETS,
  SLAB_PAINT_PRESETS,
  WALL_CLADDING_PRESETS,
  WALL_DECOR_PRESETS,
  WALL_PAINT_PRESETS,
  applyManualSlabTreatment,
  applyManualWallTreatment,
  clearManualSlabTreatment,
  clearManualWallTreatment,
  closeWallGapsAndExtend,
  getManualSlabTreatment,
  getManualWallTreatment,
  updateSlabPropertiesLive,
  updateWallPropertiesLive,
  type ManualSlabTreatment,
  type ManualWallTreatment,
} from '../furniture/architectural-features';
import { useWorkspaceCatalogue } from '../furniture/use-workspace-catalogue';
import {
  WORKSPACE_LIBRARY_CATEGORIES,
  countMatchingSceneItems,
  getWorkspaceLibraryThumbnail,
  swapSceneItemWithLibraryModel,
  type WorkspaceLibraryCategory,
  type WorkspaceLibraryItem,
} from '../furniture/workspace-library';


let preserveStudioOnNextSelection = false;

const TYPE_LABEL: Record<string, string> = {
  wall: 'Wall',
  door: 'Door',
  window: 'Window',
  slab: 'Floor slab',
  column: 'Column',
  item: 'Furniture',
  building: 'Building',
  level: 'Floor level',
  site: 'Site',
  guide: 'Plan drawing',
  stair: 'Stair',
  roof: 'Roof',
  zone: 'Room',
};

const PROP_LABEL: Record<string, string> = {
  lengthM: 'Length',
  heightM: 'Height',
  thicknessM: 'Thickness',
  widthM: 'Width',
  depthM: 'Depth',
  elevationM: 'Elevation',
  sillHeightM: 'Sill height',
  areaM2: 'Area',
  name: 'Name',
};

const label = (type: string) => TYPE_LABEL[type] ?? type.charAt(0).toUpperCase() + type.slice(1);

/** "3 walls", "18 pieces of furniture". */
const countOf = (type: string, n: number) =>
  type === 'item' ? `${n} ${n === 1 ? 'piece' : 'pieces'} of furniture` : `${n} ${label(type).toLowerCase()}${n > 1 ? 's' : ''}`;

function formatValue(key: string, v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    if (/m2$/i.test(key)) return `${v.toFixed(1)} m²`;
    if (/rot|deg/i.test(key)) return `${Math.round(v)}°`;
    return `${v.toFixed(2)} m`;
  }
  if (typeof v === 'object') return null;
  return String(v);
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="db-prop-row"><span className="k">{k}</span><span className="v">{v}</span></div>;
}

const GLASS_FRAME_PRESETS = [
  { id: 'charcoal', label: 'Charcoal', hex: '#2f3237' },
  { id: 'bronze', label: 'Bronze', hex: '#8a6d46' },
  { id: 'silver', label: 'Silver', hex: '#b7bec4' },
] as const;

function WallCladdingDecorSection({
  done,
  wallIds,
  onInvalidate,
}: {
  done?: WallDoneRef;
  wallIds: string[];
  onInvalidate?: () => void;
}) {
  const [, setRev] = useState(0);
  const [tabOverride, setTabOverride] = useState<'paint' | 'cladding' | 'glass' | null>(null);
  const [lastClicked, setLastClicked] = useState<LastClickedWallInfo | null>(() => getLastClickedWall());
  const [section,setSection] = useState(wallIds.length===1?'feature':'dimensions');
  const [shortcut,setShortcut] = useState(0);
  const artFileRef = useRef<HTMLInputElement | null>(null);
  const nodes = useScene((s) => s.nodes) as unknown as Record<string, WallLike | undefined>;
  const wallSelectionKey = wallIds.join(',');

  useEffect(() => {
    setTabOverride(null);
  }, [wallSelectionKey]);

  useEffect(() => {
    setLastClicked(getLastClickedWall());
    return subscribeLastClickedWall(() => setLastClicked(getLastClickedWall()));
  }, []);

  const primaryWall = wallIds.length ? nodes[wallIds[0]] : undefined;
  const resolveWallSide = (clicked: 'interior' | 'exterior' | null): 'front' | 'back' => {
    if (!clicked) return 'front';
    if (primaryWall?.frontSide === clicked) return 'front';
    if (primaryWall?.backSide === clicked) return 'back';
    return clicked === 'exterior' ? 'back' : 'front';
  };
  const mountedSide = resolveWallSide(lastClicked && wallIds[0] === lastClicked.wallId ? lastClicked.side : null);
  const edit = <div className="db-wall-section">
    <label>Edit
      <select value={section} onChange={e=>setSection(e.target.value)}>
        {wallIds.length === 1 && <option value="feature">Feature wall</option>}
        {wallIds.length === 1 && <option value="structure">Canopy &amp; shell add-on</option>}
        <option value="dimensions">Dimensions</option>
        <option value="surface">Surface &amp; glass</option>
        <option value="trim">Trim &amp; lighting</option>
        <option value="art">Artwork</option>
      </select>
    </label>
    {section!=='feature' && section!=='structure' && (wallIds.length===1
      ? <button type="button" className="db-btn-quiet" onClick={()=>{setSection('feature');setShortcut(v=>v+1)}}><Upload size={14}/> Build from photo</button>
      : <small>Select one wall to build from a photo.</small>)}
  </div>;
  const current: ManualWallTreatment = wallIds.length ? getManualWallTreatment(wallIds[0]) : {};
  const claddingPreset = current.claddingPreset ?? 'none';
  const side = current.side ?? 'both';
  const decorKind = current.decorKind ?? 'none';
  const presetSpec = WALL_CLADDING_PRESETS.find((p) => p.id === claddingPreset) ?? WALL_CLADDING_PRESETS[0];
  const derivedTab: 'paint' | 'cladding' | 'glass' =
    current.surfaceMode === 'clear-glass' || current.surfaceMode === 'fluted-glass'
      ? 'glass'
      : current.surfaceMode === 'cladding' || claddingPreset !== 'none'
        ? 'cladding'
        : 'paint';
  const activeTab = tabOverride ?? derivedTab;
  const paintHex = current.paintHex || WALL_PAINT_PRESETS[0].hex;
  const paintSheen = current.paintSheen ?? 'matte';
  const colorHex = current.primaryHex || presetSpec.primaryHex;
  const glassFrameHex = current.accentHex || '#2f3237';
  const glassMode = current.surfaceMode === 'fluted-glass' ? 'fluted-glass' : 'clear-glass';
  const liveHeight = typeof primaryWall?.height === 'number' && Number.isFinite(primaryWall.height) ? primaryWall.height : 3.0;
  const liveThickness =
    typeof primaryWall?.thickness === 'number' && Number.isFinite(primaryWall.thickness) ? primaryWall.thickness : 0.2;
  const allHidden = wallIds.length > 0 && wallIds.every((id) => nodes[id]?.visible === false);
  const connectedIds = findConnectedWallIds(wallIds, nodes);
  const activeClickedFace = lastClicked && wallIds.includes(lastClicked.wallId) ? lastClicked.side : null;
  const hasTreatment =
    Boolean(current.surfaceMode) ||
    claddingPreset !== 'none' ||
    Boolean(current.skirting || current.crown || current.chairRail || current.ledCove) ||
    decorKind !== 'none';

  const applyPatch = (patch: Partial<ManualWallTreatment>) => {
    applyManualWallTreatment(wallIds, patch, onInvalidate);
    setRev((r) => r + 1);
  };

  const handleReset = () => {
    clearManualWallTreatment(wallIds, onInvalidate);
    setTabOverride(null);
    setRev((r) => r + 1);
  };

  const handleSelectConnected = () => {
    const chain = findConnectedWallIds(wallIds, nodes);
    if (chain.length > 0) {
      preserveStudioOnNextSelection = true;
      selectNodes(chain);
    }
  };

  const handleToggleVisible = () => {
    updateWallPropertiesLive(wallIds, { visible: allHidden }, onInvalidate);
    setRev((r) => r + 1);
  };

  const handleArtworkFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        applyPatch({
          decorKind:
            decorKind === 'sculptural-relief' || decorKind === 'triptych-gallery'
              ? decorKind
              : 'framed-canvas',
          decorImageUrl: reader.result,
          decorTitle: file.name.replace(/\.[^.]+$/, ''),
        });
      }
    };
    reader.readAsDataURL(file);
  };

  const supportsArtUpload =
    decorKind === 'framed-canvas' || decorKind === 'sculptural-relief' || decorKind === 'triptych-gallery';

  return (
    <section className="db-wall-studio" aria-label="Wall Cladding and Decor">
      <div className="db-wall-studio__head">
        <span><Layers size={13} /> Wall Studio</span>
        <div className="db-wall-head-actions">
          {connectedIds.length > wallIds.length && (
            <button
              type="button"
              className="db-wall-btn"
              onClick={handleSelectConnected}
              title={`Select connected wall run (${connectedIds.length} walls)`}
            >
              <Link2 size={11} /> + Connected ({connectedIds.length})
            </button>
          )}
          <button
            type="button"
            className="db-wall-btn"
            onClick={() => {
              closeWallGapsAndExtend(wallIds, onInvalidate);
              setRev((r) => r + 1);
            }}
            title="Auto-close gaps or extend wall ends to nearest wall"
          >
            <MoveHorizontal size={11} /> Close gaps
          </button>
          <button
            type="button"
            className={`db-wall-btn ${allHidden ? 'off' : ''}`}
            onClick={handleToggleVisible}
            title={allHidden ? 'Show selected wall(s)' : 'Hide selected wall(s)'}
          >
            {allHidden ? <Eye size={11} /> : <EyeOff size={11} />} {allHidden ? 'Show' : 'Hide'}
          </button>
          {hasTreatment && (
            <button
              type="button"
              className="db-wall-reset"
              onClick={handleReset}
              title="Clear wall paint, cladding, trim and decor"
            >
              <RotateCcw size={11} /> Reset
            </button>
          )}
        </div>
      </div>

      {section!=='feature' && section!=='structure' && edit}
      {section==='feature' && wallIds.length===1 && <FeatureWallStudio done={done} wallPaint={current.paintHex} wallId={wallIds[0]} nodes={nodes as unknown as Record<string, Record<string,unknown>>}
        initialSide={mountedSide} onInvalidate={onInvalidate} edit={edit} active={section==='feature'} shortcut={shortcut}/>}
      {section==='structure' && wallIds.length===1 && (
        <StructureAddonStudio
          hostId={wallIds[0]}
          initialFace={mountedSide}
          nodes={nodes as unknown as Record<string, Record<string, unknown> | undefined>}
          done={done}
          headerSlot={edit}
          onInvalidate={onInvalidate}
          onSaved={(nodeId) => selectNodes([nodeId])}
          onCancel={() => setSection('feature')}
        />
      )}
      {section==='surface' && <>
      {activeClickedFace && (
        <div className="db-wall-face-pill">
          <span>Clicked face: {activeClickedFace === 'interior' ? 'Interior' : 'Exterior'}</span>
          {side !== activeClickedFace && (
            <button
              type="button"
              className="db-wall-btn"
              onClick={() => applyPatch({ side: activeClickedFace })}
            >
              Apply to {activeClickedFace === 'interior' ? 'Int' : 'Ext'}
            </button>
          )}
        </div>
      )}

      <div className="db-wall-tabs" role="tablist" aria-label="Wall surface mode">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'paint'}
          className={activeTab === 'paint' ? 'on' : ''}
          onClick={() => setTabOverride('paint')}
        >
          <Paintbrush size={11} /> Paint
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'cladding'}
          className={activeTab === 'cladding' ? 'on' : ''}
          onClick={() => setTabOverride('cladding')}
        >
          <Layers size={11} /> Cladding
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'glass'}
          className={activeTab === 'glass' ? 'on' : ''}
          onClick={() => setTabOverride('glass')}
        >
          Glass
        </button>
      </div>

      {activeTab === 'paint' && (
        <>
          <div className="db-wall-label">Paint Colour</div>
          <div className="db-wall-swatches">
            {WALL_PAINT_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`db-wall-chip ${current.surfaceMode === 'paint' && paintHex.toLowerCase() === p.hex.toLowerCase() ? 'on' : ''}`}
                onClick={() => applyPatch({ surfaceMode: 'paint', paintHex: p.hex, primaryHex: p.hex })}
              >
                <span className="db-wall-dot" style={{ background: p.hex }} />
                <span>{p.label}</span>
              </button>
            ))}
          </div>

          <div className="db-wall-row">
            <div className="db-wall-seg" role="group" aria-label="Wall face side">
              {(['both', 'interior', 'exterior'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  className={side === s ? 'on' : ''}
                  onClick={() => applyPatch({ side: s })}
                >
                  {s === 'both' ? 'Both' : s === 'interior' ? 'Int' : 'Ext'}
                </button>
              ))}
            </div>
            <div className="db-wall-seg" role="group" aria-label="Paint sheen">
              {(['matte', 'satin'] as const).map((sh) => (
                <button
                  key={sh}
                  type="button"
                  className={paintSheen === sh ? 'on' : ''}
                  onClick={() => applyPatch({ surfaceMode: 'paint', paintHex, paintSheen: sh })}
                >
                  {sh === 'matte' ? 'Matte' : 'Satin'}
                </button>
              ))}
            </div>
            <label className="db-wall-color" title="Custom paint colour">
              <input
                type="color"
                value={/^#[0-9a-f]{6}$/i.test(paintHex) ? paintHex : '#f2efe9'}
                onChange={(e) => applyPatch({ surfaceMode: 'paint', paintHex: e.target.value, primaryHex: e.target.value })}
                aria-label="Custom wall paint color"
              />
            </label>
          </div>
        </>
      )}

      {activeTab === 'cladding' && (
        <>
          <div className="db-wall-label">Cladding Finish</div>
          <div className="db-wall-swatches">
            {WALL_CLADDING_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`db-wall-chip ${claddingPreset === p.id && activeTab === 'cladding' ? 'on' : ''}`}
                onClick={() =>
                  applyPatch({
                    surfaceMode: p.id === 'none' ? undefined : 'cladding',
                    claddingPreset: p.id,
                    primaryHex: p.primaryHex,
                    accentHex: p.accentHex,
                  })
                }
              >
                <span className="db-wall-dot" style={{ background: p.primaryHex }} />
                <span>{p.label}</span>
              </button>
            ))}
          </div>

          <div className="db-wall-row">
            <div className="db-wall-seg" role="group" aria-label="Wall face side">
              {(['both', 'interior', 'exterior'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  className={side === s ? 'on' : ''}
                  onClick={() => applyPatch({ side: s })}
                >
                  {s === 'both' ? 'Both' : s === 'interior' ? 'Int' : 'Ext'}
                </button>
              ))}
            </div>
            <label className="db-wall-color" title="Custom finish tint">
              <input
                type="color"
                value={/^#[0-9a-f]{6}$/i.test(colorHex) ? colorHex : '#c29d6e'}
                onChange={(e) => applyPatch({ primaryHex: e.target.value })}
                aria-label="Wall finish color"
              />
              <span>Tint</span>
            </label>
          </div>
        </>
      )}

      {activeTab === 'glass' && (
        <>
          <div className="db-wall-label">Glazed Partition Conversion</div>
          <div className="db-wall-toggles">
            <button
              type="button"
              className={`db-wall-chip ${current.surfaceMode === 'clear-glass' ? 'on' : ''}`}
              onClick={() => applyPatch({ surfaceMode: 'clear-glass', accentHex: glassFrameHex })}
            >
              Clear Glass
            </button>
            <button
              type="button"
              className={`db-wall-chip ${current.surfaceMode === 'fluted-glass' ? 'on' : ''}`}
              onClick={() => applyPatch({ surfaceMode: 'fluted-glass', accentHex: glassFrameHex })}
            >
              Fluted Glass
            </button>
          </div>
          <div className="db-wall-label">Mullion Frame Finish</div>
          <div className="db-wall-toggles">
            {GLASS_FRAME_PRESETS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={`db-wall-chip ${glassFrameHex.toLowerCase() === f.hex.toLowerCase() && (current.surfaceMode === 'clear-glass' || current.surfaceMode === 'fluted-glass') ? 'on' : ''}`}
                onClick={() => applyPatch({ surfaceMode: glassMode, accentHex: f.hex })}
              >
                <span className="db-wall-dot" style={{ background: f.hex }} />
                <span>{f.label}</span>
              </button>
            ))}
          </div>
        </>
      )}

      </>}
      {section==='dimensions' && <>
      <div className="db-wall-label">Dimensions (Live 3D)</div>
      <div className="db-wall-sliders">
        <label className="db-wall-slider">
          <span>Height</span>
          <input
            type="range"
            min={0.5}
            max={6.0}
            step={0.05}
            value={liveHeight}
            onChange={(e) => updateWallPropertiesLive(wallIds, { height: Number(e.target.value) }, onInvalidate)}
            aria-label="Wall height in meters"
          />
          <input
            type="number"
            min={0.5}
            max={6.0}
            step={0.05}
            value={Number(liveHeight.toFixed(2))}
            onChange={(e) => updateWallPropertiesLive(wallIds, { height: Number(e.target.value) }, onInvalidate)}
            aria-label="Wall height numeric input"
          />
        </label>
        <label className="db-wall-slider">
          <span>Thickness</span>
          <input
            type="range"
            min={0.02}
            max={0.6}
            step={0.002}
            value={liveThickness}
            onChange={(e) => updateWallPropertiesLive(wallIds, { thickness: Number(e.target.value) }, onInvalidate)}
            aria-label="Wall thickness in meters"
          />
          <input
            type="number"
            min={0.02}
            max={0.6}
            step={0.002}
            value={Number(liveThickness.toFixed(3))}
            onChange={(e) => updateWallPropertiesLive(wallIds, { thickness: Number(e.target.value) }, onInvalidate)}
            aria-label="Wall thickness numeric input"
          />
        </label>
      </div>

      </>}
      {section==='trim' && <>
      <div className="db-wall-label">Mouldings &amp; LED Grazing</div>
      <div className="db-wall-toggles">
        <button
          type="button"
          className={`db-wall-chip ${current.skirting ? 'on' : ''}`}
          onClick={() => applyPatch({ skirting: !current.skirting })}
        >
          Skirting
        </button>
        <button
          type="button"
          className={`db-wall-chip ${current.crown ? 'on' : ''}`}
          onClick={() => applyPatch({ crown: !current.crown })}
        >
          Crown Cove
        </button>
        <button
          type="button"
          className={`db-wall-chip ${current.chairRail ? 'on' : ''}`}
          onClick={() => applyPatch({ chairRail: !current.chairRail })}
        >
          Dado Rail
        </button>
        <button
          type="button"
          className={`db-wall-chip ${current.ledCove ? 'on' : ''}`}
          onClick={() => applyPatch({ ledCove: !current.ledCove })}
        >
          <Sparkles size={11} /> LED Grazing
        </button>
      </div>

      </>}
      {section==='art' && <>
      <div className="db-wall-label">Wall Decor &amp; Artwork</div>
      <div className="db-wall-swatches">
        {WALL_DECOR_PRESETS.map((d) => (
          <button
            key={d.id}
            type="button"
            className={`db-wall-chip ${decorKind === d.id ? 'on' : ''}`}
            onClick={() => applyPatch({ decorKind: d.id })}
          >
            {d.label}
          </button>
        ))}
      </div>

      {supportsArtUpload && (
        <div className="db-wall-upload">
          <button
            type="button"
            className="db-btn-quiet"
            onClick={() => artFileRef.current?.click()}
          >
            <Upload size={12} /> {current.decorImageUrl ? 'Replace Art Image' : 'Upload Artwork Photo'}
          </button>
          {current.decorImageUrl && (
            <div className="db-wall-art-preview">
              <img src={current.decorImageUrl} alt={current.decorTitle || 'Wall artwork'} />
              <span>{current.decorTitle || 'Custom Art'}</span>
              <button
                type="button"
                className="db-wall-reset"
                onClick={() => applyPatch({ decorImageUrl: undefined, decorTitle: undefined })}
              >
                Clear
              </button>
            </div>
          )}
          <input
            ref={artFileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            hidden
            onChange={handleArtworkFile}
          />
        </div>
      )}

      </>}
    </section>
  );
}

function SlabFinishesSection({
  slabIds,
  onInvalidate,
}: {
  slabIds: string[];
  onInvalidate?: () => void;
}) {
  const [, setRev] = useState(0);
  const [tabOverride, setTabOverride] = useState<'paint' | 'cladding' | null>(null);
  const nodes = useScene((s) => s.nodes) as unknown as Record<
    string,
    { elevation?: number; visible?: boolean; materialPreset?: string } | undefined
  >;
  const slabKey = slabIds.join(',');

  useEffect(() => {
    setTabOverride(null);
  }, [slabKey]);

  const primarySlab = slabIds.length ? nodes[slabIds[0]] : undefined;
  const current: ManualSlabTreatment = slabIds.length ? getManualSlabTreatment(slabIds[0]) : {};
  const derivedTab: 'paint' | 'cladding' = current.surfaceMode === 'paint' ? 'paint' : 'cladding';
  const activeTab = tabOverride ?? derivedTab;
  const claddingPreset = current.claddingPreset ?? 'parquet';
  const presetSpec =
    SLAB_CLADDING_PRESETS.find((p) => p.id === claddingPreset) ?? SLAB_CLADDING_PRESETS[0];
  const paintHex = current.paintHex || SLAB_PAINT_PRESETS[0].hex;
  const paintSheen = current.paintSheen ?? 'satin';
  const claddingColor = current.primaryHex || presetSpec.hex;
  const liveElevation =
    typeof primarySlab?.elevation === 'number' && Number.isFinite(primarySlab.elevation)
      ? primarySlab.elevation
      : 0.05;
  const allHidden = slabIds.length > 0 && slabIds.every((id) => nodes[id]?.visible === false);
  const hasTreatment = Boolean(current.surfaceMode || current.claddingPreset);

  const applyPatch = (patch: Partial<ManualSlabTreatment>) => {
    applyManualSlabTreatment(slabIds, patch, onInvalidate);
    setRev((r) => r + 1);
  };

  const handleReset = () => {
    clearManualSlabTreatment(slabIds, onInvalidate);
    setTabOverride(null);
    setRev((r) => r + 1);
  };

  return (
    <section className="db-wall-studio" aria-label="Floor Studio">
      <div className="db-wall-studio__head">
        <span><Layers size={13} /> Floor Studio</span>
        <div className="db-wall-head-actions">
          <button
            type="button"
            className={`db-wall-btn ${allHidden ? 'off' : ''}`}
            onClick={() => {
              updateSlabPropertiesLive(slabIds, { visible: allHidden }, onInvalidate);
              setRev((r) => r + 1);
            }}
            title={allHidden ? 'Show selected slab(s)' : 'Hide selected slab(s)'}
          >
            {allHidden ? <Eye size={11} /> : <EyeOff size={11} />} {allHidden ? 'Show' : 'Hide'}
          </button>
          {hasTreatment && (
            <button
              type="button"
              className="db-wall-reset"
              onClick={handleReset}
              title="Reset slab finish to classic parquet"
            >
              <RotateCcw size={11} /> Reset
            </button>
          )}
        </div>
      </div>

      <div className="db-wall-tabs" role="tablist" aria-label="Floor surface mode">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'paint'}
          className={activeTab === 'paint' ? 'on' : ''}
          onClick={() => setTabOverride('paint')}
        >
          <Paintbrush size={11} /> Paint / Screed
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'cladding'}
          className={activeTab === 'cladding' ? 'on' : ''}
          onClick={() => setTabOverride('cladding')}
        >
          <Layers size={11} /> Flooring
        </button>
      </div>

      {activeTab === 'paint' && (
        <>
          <div className="db-wall-label">Floor Screed / Coating</div>
          <div className="db-wall-swatches">
            {SLAB_PAINT_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`db-wall-chip ${current.surfaceMode === 'paint' && paintHex.toLowerCase() === p.hex.toLowerCase() ? 'on' : ''}`}
                onClick={() => applyPatch({ surfaceMode: 'paint', paintHex: p.hex, primaryHex: p.hex })}
              >
                <span className="db-wall-dot" style={{ background: p.hex }} />
                <span>{p.label}</span>
              </button>
            ))}
          </div>
          <div className="db-wall-row">
            <div className="db-wall-seg" role="group" aria-label="Floor finish sheen">
              {(['matte', 'satin', 'polished'] as const).map((sh) => (
                <button
                  key={sh}
                  type="button"
                  className={paintSheen === sh ? 'on' : ''}
                  onClick={() => applyPatch({ surfaceMode: 'paint', paintHex, paintSheen: sh })}
                >
                  {sh === 'polished' ? 'Polished' : sh === 'satin' ? 'Satin' : 'Matte'}
                </button>
              ))}
            </div>
            <label className="db-wall-color" title="Custom floor colour">
              <input
                type="color"
                value={/^#[0-9a-f]{6}$/i.test(paintHex) ? paintHex : '#e3ded6'}
                onChange={(e) => applyPatch({ surfaceMode: 'paint', paintHex: e.target.value, primaryHex: e.target.value })}
                aria-label="Custom floor colour"
              />
            </label>
          </div>
        </>
      )}

      {activeTab === 'cladding' && (
        <>
          <div className="db-wall-label">Flooring Finish</div>
          <div className="db-wall-swatches">
            {SLAB_CLADDING_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`db-wall-chip ${current.surfaceMode !== 'paint' && claddingPreset === p.id ? 'on' : ''}`}
                onClick={() => applyPatch({ surfaceMode: 'cladding', claddingPreset: p.id, primaryHex: p.hex })}
              >
                <span className="db-wall-dot" style={{ background: p.hex }} />
                <span>{p.label}</span>
              </button>
            ))}
          </div>
          <div className="db-wall-row">
            <label className="db-wall-color" title="Custom floor tint">
              <input
                type="color"
                value={/^#[0-9a-f]{6}$/i.test(claddingColor) ? claddingColor : '#c69d6b'}
                onChange={(e) => applyPatch({ surfaceMode: 'cladding', primaryHex: e.target.value })}
                aria-label="Floor finish tint"
              />
              <span>Tint</span>
            </label>
          </div>
        </>
      )}

      <div className="db-wall-label">Elevation (Live 3D)</div>
      <div className="db-wall-sliders">
        <label className="db-wall-slider">
          <span>Elevation</span>
          <input
            type="range"
            min={-0.5}
            max={1.0}
            step={0.01}
            value={liveElevation}
            onChange={(e) => updateSlabPropertiesLive(slabIds, { elevation: Number(e.target.value) }, onInvalidate)}
            aria-label="Slab elevation in meters"
          />
          <input
            type="number"
            min={-0.5}
            max={1.0}
            step={0.01}
            value={Number(liveElevation.toFixed(2))}
            onChange={(e) => updateSlabPropertiesLive(slabIds, { elevation: Number(e.target.value) }, onInvalidate)}
            aria-label="Slab elevation numeric input"
          />
        </label>
      </div>
      <div className="db-wall-label" style={{ marginTop: 8 }}>Place Standalone Booth / Kiosk / Stand / Joinery</div>
      <div className="db-wall-swatches">
        {SCULTA_TEMPLATE_CATALOG.filter((t) => t.placement === 'floor').map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            className="db-wall-chip"
            title={tpl.description}
            onClick={async () => {
              const res = await installScultaFloorAssembly({
                templateId: tpl.id,
                onInvalidate,
              });
              if (res) {
                selectNodes([res.nodeId]);
              }
            }}
          >
            <Box size={11} /> + {tpl.shortLabel}
          </button>
        ))}
      </div>
    </section>
  );
}

function ScultaItemStudioSection({
  done,
  itemId,
  onInvalidate,
}: {
  done: WallDoneRef;
  itemId: string;
  onInvalidate?: () => void;
}) {
  const nodes = useScene((s) => s.nodes) as unknown as Record<string, Record<string, unknown> | undefined>;
  const node = nodes[itemId];
  const meta = (node?.metadata ?? {}) as Record<string, unknown>;
  const sculta = meta.scultaAssembly as ScultaAssemblyMetadata | undefined;
  const structureAddon = node ? getStructureAddon(itemId) : undefined;

  const [draftParams, setDraftParams] = useState<Record<string, number>>(() => ({ ...(sculta?.params ?? {}) }));
  const [showSliders, setShowSliders] = useState(false);
  const [addStructure, setAddStructure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [refImage, setRefImage] = useState<{ dataUrl: string; title: string; file?: File } | null>(() =>
    sculta?.referenceImageDataUrl
      ? { dataUrl: sculta.referenceImageDataUrl, title: sculta.referenceImageTitle || 'Reference' }
      : null,
  );
  const [status, setStatus] = useState<string | null>(null);
  const refInputRef = useRef<HTMLInputElement | null>(null);

  const [requests] = useState(wallEditRequests);
  React.useLayoutEffect(() => requests.cancel, [requests]);
  const [pending, setPending] = useState<'params' | 'reference' | null>(null);
  const [canvasItem, setCanvasItem] = useState<string | null>(null);
  const [boothCanvasItem, setBoothCanvasItem] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState<Item3DExportFormat | null>(null);
  const scultaKey = sculta?.sourceScript ? `${sculta.sourceScript.length}:${JSON.stringify(sculta.params)}` : '';
  useEffect(() => {
    setShowSliders(false);
    setAddStructure(false);
    setCanvasItem(null);
    setBoothCanvasItem(null);
  }, [itemId]);
  function discard() {
    requests.cancel();
    setBusy(false);
    resetDraft();
  }
  function resetDraft() {
    setPending(null);
    setPrompt('');
    setDraftParams({ ...(sculta?.params ?? {}) });
    setRefImage(
      sculta?.referenceImageDataUrl
        ? { dataUrl: sculta.referenceImageDataUrl, title: sculta.referenceImageTitle || 'Reference' }
        : null,
    );
    setStatus(null);
  }
  React.useLayoutEffect(resetDraft, [itemId, scultaKey, sculta?.referenceImageDataUrl, sculta?.photoWall]);

  useWallDone(done, !structureAddon && !addStructure && !canvasItem && !boothCanvasItem && sculta && (pending || busy) ? async (close) => {
    if (busy || !pending) return;
    await commit(pending, close);
  } : undefined);

  function editDimension(name: string, value: number) {
    if (pending === 'reference') discard();
    setPending('params');
    setDraftParams(prev => ({ ...prev, [name]: value }));
  }

  function replaceReference(next: NonNullable<typeof refImage>) {
    setDraftParams({ ...(sculta?.params ?? {}) });
    setRefImage(next);
    setPending(sculta?.photoWall ? 'reference' : null);
    setStatus(null);
  }

  if (!node) return null;

  const handleRefFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const request = requests.begin();
    if (!request) return;
    setBusy(true);
    try {
      const resized = await resizeReferenceImageFile(file);
      if (request.isCurrent()) replaceReference(resized);
    } catch (err) {
      if (request.isCurrent()) setStatus(err instanceof Error ? err.message : 'Could not read reference image');
    } finally {
      if (request.isCurrent()) setBusy(false);
      request.finish();
    }
  };

  async function commit(kind: 'params' | 'reference' | 'skin', close?: () => void) {
    if (!sculta || (kind === 'reference' && sculta.photoWall && !refImage)) return;
    const request = requests.begin();
    if (!request) return;
    setBusy(true);
    setStatus(kind === 'reference' && sculta.photoWall ? 'Fitting a new photo wall...' : 'Updating...');
    try {
      const changes = kind === 'params' ? { params: draftParams }
        : kind === 'skin' ? { applyReferenceSkin: !sculta.referenceSkinEnabled }
        : {
            prompt: prompt.trim() || undefined,
            referenceImageDataUrl: refImage?.dataUrl,
            referenceImageTitle: refImage?.title,
          };
      const result = await recompileScultaItemNode(itemId, {
        ...changes, expectedNode: node, isCurrent: request.isCurrent, onInvalidate,
      });
      if (!request.isCurrent()) return;
      if (!result) throw new Error('The assembly is no longer available.');
      setPending(null);
      setPrompt('');
      setStatus(result.aiNote || `Updated (${result.manifest.parts.length} cut rows, ${result.engine})`);
      close?.();
    } catch (err) {
      if (request.isCurrent()) setStatus(err instanceof Error ? err.message : 'Recompile failed');
    } finally {
      if (request.isCurrent()) setBusy(false);
      request.finish();
    }
  }

  if (structureAddon) {
    return (
      <section className="db-wall-studio" aria-label="Parametric Structure Add-on">
        <StructureAddonStudio
          key={`${itemId}:${structureAddon.hostId}`}
          itemId={itemId}
          hostId={structureAddon.hostId}
          initialAddon={structureAddon}
          nodes={nodes}
          done={done}
          onInvalidate={onInvalidate}
          savedManifest={sculta?.manifest}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', marginTop: 8, paddingTop: 6, borderTop: '1px solid rgba(148,163,184,0.22)' }}>
          <span style={{ fontSize: 10, fontWeight: 600, color: '#64748b', marginRight: 2 }}>Export 3D:</span>
          {(['glb', 'step', 'obj', 'stl', 'svg'] as const).map((fmt) => (
            <button
              key={fmt}
              type="button"
              className="db-wall-chip"
              disabled={exportBusy !== null}
              onClick={async () => {
                setExportBusy(fmt);
                setStatus(null);
                try {
                  const res = await exportSelectedItem3D(itemId, fmt);
                  setStatus(`Downloaded ${res.filename}`);
                } catch (err) {
                  setStatus(err instanceof Error ? err.message : `Export .${fmt.toUpperCase()} failed`);
                } finally {
                  setExportBusy(null);
                }
              }}
              style={{ fontSize: 10, padding: '2px 6px' }}
              title={`Download this 3D structure as .${fmt.toUpperCase()}`}
            >
              {exportBusy === fmt ? <Loader2 size={10} className="animate-spin" /> : <Download size={10} />}
              .{fmt.toUpperCase()}
            </button>
          ))}
        </div>
        {status && <div style={{ fontSize: 11, color: '#0f766e', marginTop: 4 }}>{status}</div>}
      </section>
    );
  }

  if (addStructure) {
    return (
      <section className="db-wall-studio" aria-label="Attach Parametric Structure Add-on">
        <StructureAddonStudio
          hostId={itemId}
          nodes={nodes}
          done={done}
          onInvalidate={onInvalidate}
          onCancel={() => setAddStructure(false)}
          onSaved={(nodeId) => {
            setAddStructure(false);
            selectNodes([nodeId]);
          }}
        />
      </section>
    );
  }

  if (canvasItem === itemId && sculta?.photoWall) {
    const hostId = typeof node.wallId === 'string' ? node.wallId : sculta.hostWallContext?.wallId;
    return <SavedPhotoWallEditor done={done} wallPaint={hostId ? getManualWallTreatment(hostId).paintHex : undefined} itemId={itemId} onInvalidate={onInvalidate} onClose={() => setCanvasItem(null)} />;
  }

  if (boothCanvasItem === itemId && sculta?.manifest && !sculta.photoWall) {
    return (
      <BoothEditStudio
        itemId={itemId}
        sculta={sculta}
        nodeName={typeof node.name === 'string' && node.name.trim() ? node.name : '3D Booth'}
        onClose={() => setBoothCanvasItem(null)}
        onInvalidate={onInvalidate}
      />
    );
  }

  const handleExport3D = async (format: Item3DExportFormat) => {
    setExportBusy(format);
    setStatus(null);
    try {
      const res = await exportSelectedItem3D(itemId, format);
      setStatus(`Downloaded ${res.filename}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : `Export .${format.toUpperCase()} failed`);
    } finally {
      setExportBusy(null);
    }
  };

  if (sculta?.manifest) {
    const m = sculta.manifest;
    const totalPieces = m.parts.reduce((acc, p) => acc + p.qty, 0);
    const [wMm, dMm, hMm] = m.overallMm;
    const isHybridMeshOnly = hasExternalMeshLoad(sculta.sourceScript);
    return (
      <section className="db-wall-studio" aria-label="Parametric Fabrication Studio">
        <div className="db-wall-studio__head">
          <span><SlidersHorizontal size={13} /> Parametric Studio</span>
          <span
            style={{
              fontSize: 10,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              color: m.verified ? '#0f766e' : '#b45309',
            }}
          >
            {m.verified ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}
            {m.verified
              ? 'Verified'
              : m.clashCount > 0
                ? `${m.clashCount} Clash`
                : m.unsupportedParts?.length
                  ? `${m.unsupportedParts.length} Unsupported`
                  : 'Review Required'}
          </span>
        </div>

        <div style={{ fontSize: 11, color: '#475569', marginBottom: 4 }}>
          <strong>{Math.round(wMm)} × {Math.round(dMm)} × {Math.round(hMm)} mm</strong> · {m.parts.length} cut rows ({totalPieces} pcs)
          {sculta.curvedWallRadiusMm ? ` · Curved R=${(sculta.curvedWallRadiusMm / 1000).toFixed(2)}m` : ''}
        </div>
        {!sculta.photoWall && (
          <BoothProcessInspector
            itemId={itemId}
            onOpenGeometryEditor={() => {
              discard();
              setBoothCanvasItem(itemId);
            }}
            onInvalidate={onInvalidate}
          />
        )}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
          {sculta.photoWall ? (
            <button type="button" className="db-wall-chip" disabled={busy} onClick={() => { discard(); setCanvasItem(itemId); }}>
              Edit on canvas
            </button>
          ) : (
            <>
              <button
                type="button"
                className="db-wall-chip on"
                disabled={busy}
                onClick={() => { discard(); setBoothCanvasItem(itemId); }}
                title={
                  isHybridMeshOnly && !sculta.sourceAssets
                    ? 'Original meshes unavailable. Inspect parts or export GLB, OBJ or STL.'
                    : 'Move, resize, rotate or delete individual parts and adjust CAD outlines'
                }
              >
                <Maximize2 size={11} /> {isHybridMeshOnly ? (sculta.sourceAssets ? 'Edit Parts / Export' : 'Inspect Parts / Export') : 'Edit Geometry (Points / Stretch)'}
              </button>
              <button type="button" className="db-wall-chip" disabled={busy} onClick={() => { discard(); setAddStructure(true); }}>
                <Layers size={11} /> Attach Canopy / Shell
              </button>
            </>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', marginBottom: 6 }}>
          <span style={{ fontSize: 10, fontWeight: 600, color: '#64748b', marginRight: 2 }}>Export 3D:</span>
          {(['glb', 'step', 'obj', 'stl', 'svg'] as const).map((fmt) => {
            const cadBlocked = (fmt === 'step' || fmt === 'svg') && isDeformedMeshOnlySculta(sculta);
            return (
              <button
                key={fmt}
                type="button"
                className="db-wall-chip"
                disabled={busy || exportBusy !== null || cadBlocked}
                onClick={() => void handleExport3D(fmt)}
                style={{ fontSize: 10, padding: '2px 6px', ...(cadBlocked ? { opacity: 0.45, cursor: 'not-allowed' } : {}) }}
                title={
                  cadBlocked
                    ? 'Unavailable for curved, bas-relief, sculpted, or photo-skinned mesh-only assemblies — export .GLB, .OBJ, or .STL for the exact surface'
                    : `Download this 3D model as .${fmt.toUpperCase()}`
                }
              >
                {exportBusy === fmt ? <Loader2 size={10} className="animate-spin" /> : <Download size={10} />}
                .{fmt.toUpperCase()}
              </button>
            );
          })}
        </div>
        {sculta.aiNote && (
          <div
            style={{
              fontSize: 10,
              color: sculta.aiSynthesized || sculta.photoWall ? '#0f766e' : '#92400e',
              background: sculta.aiSynthesized || sculta.photoWall ? 'rgba(15,118,110,0.08)' : 'rgba(217,119,6,0.08)',
              borderRadius: 5,
              padding: '3px 6px',
              marginBottom: 6,
            }}
          >
            {sculta.aiNote}
          </div>
        )}

        {sculta.referenceImageDataUrl && (
          <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
            <button
              type="button"
              className={`db-wall-chip ${sculta.referenceSkinEnabled === true ? 'on' : ''}`}
              disabled={busy || isHybridMeshOnly}
              style={{ flex: 1, justifyContent: 'center', ...(isHybridMeshOnly ? { opacity: 0.5, cursor: 'not-allowed' } : {}) }}
              title={
                isHybridMeshOnly
                  ? 'Use Edit Parts to change Hybrid geometry'
                  : 'Optional: project the uploaded image directly onto the 3D surface (best for clean murals/marble slabs without foreground furniture)'
              }
              onClick={() => commit('skin')}
            >
              <Sparkles size={11} /> {sculta.referenceSkinEnabled === true ? 'Photo Skin: On (Mural)' : 'Photo Skin: Off (3D CAD)'}
            </button>
          </div>
        )}

        {sculta.paramSchema && sculta.paramSchema.length > 0 && (
          <div style={{ marginBottom: 6 }}>
            <button
              type="button"
              className={`db-wall-chip ${showSliders ? 'on' : ''}`}
              onClick={() => setShowSliders((v) => !v)}
              style={{ width: '100%', justifyContent: 'space-between', display: 'flex', alignItems: 'center' }}
            >
              <span><SlidersHorizontal size={11} /> {showSliders ? 'Hide Dimension Sliders' : `Adjust Dimensions (${sculta.paramSchema.length})`}</span>
              <span style={{ fontSize: 10, opacity: 0.7 }}>{showSliders ? '▲' : '▼'}</span>
            </button>
            {showSliders && (
              <div className="db-wall-sliders" style={{ marginTop: 6 }}>
                {sculta.paramSchema.map((spec) => {
                  const val = draftParams[spec.name] ?? spec.value;
                  const unitStr = spec.unit ? ` (${spec.unit})` : '';
                  return (
                    <label
                      key={spec.name}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'minmax(88px, 1fr) 1fr 56px',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 11,
                      }}
                    >
                      <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={`${spec.label}${unitStr}`}>
                        {spec.label}{unitStr}
                      </span>
                      <input
                        type="range"
                        min={spec.min}
                        max={spec.max}
                        step={spec.step}
                        value={val}
                        disabled={busy || isHybridMeshOnly}
                        onChange={(e) => editDimension(spec.name, Number(e.target.value))}
                      />
                      <input
                        type="number"
                        min={spec.min}
                        max={spec.max}
                        step={spec.step}
                        value={val}
                        disabled={busy || isHybridMeshOnly}
                        style={{ width: 56, fontSize: 11, padding: '2px 4px' }}
                        onChange={(e) => {
                          const nv = Number(e.target.value);
                          if (!Number.isFinite(nv)) return;
                          editDimension(spec.name, nv);
                        }}
                      />
                    </label>
                  );
                })}
                <button
                  type="button"
                  className="db-wall-btn"
                  disabled={busy || isHybridMeshOnly}
                  title={isHybridMeshOnly ? 'Use Edit Parts to change Hybrid geometry' : undefined}
                  onClick={() => commit('params')}
                  style={{ marginTop: 4 }}
                >
                  {busy ? <Loader2 size={11} className="animate-spin" /> : <RotateCcw size={11} />} Apply Dimensions
                </button>
              </div>
            )}
          </div>
        )}

        <details style={{ marginTop: 6 }}>
          <summary style={{ fontSize: 11, fontWeight: 600, cursor: 'pointer', color: '#334155' }}>
            Working Cut List ({m.parts.length} rows · {totalPieces} pcs)
          </summary>
          <div style={{ maxHeight: 132, overflowY: 'auto', fontSize: 10, border: '1px solid rgba(148,163,184,0.28)', borderRadius: 6, padding: 6, marginTop: 4, background: 'rgba(248,250,252,0.85)' }}>
            {m.parts.slice(0, 10).map((pt) => (
              <div key={pt.partTag} style={{ display: 'flex', justifyContent: 'space-between', gap: 6, padding: '2px 0', borderBottom: '1px solid rgba(226,232,240,0.7)' }}>
                <span style={{ fontWeight: 600, color: '#0f172a' }}>{pt.partTag} {pt.name}</span>
                <span style={{ color: '#334155', whiteSpace: 'nowrap' }}>
                  {pt.qty}× {Math.round(pt.cutMm[0])}×{Math.round(pt.cutMm[1])}×{Math.round(pt.cutMm[2])}
                  {pt.cncOps.length > 0 ? ` · ${pt.cncOps[0]!.label}` : ''}
                </span>
              </div>
            ))}
            {m.parts.length > 10 && (
              <div style={{ color: '#64748b', marginTop: 3 }}>+{m.parts.length - 10} more parts in Cutting List Excel &amp; J-10x sheets</div>
            )}
          </div>
        </details>

        {sculta.photoWall && <p style={{fontSize:12}}>Adjust dimensions to keep the current fit. Rebuilding from a new photo resets dimension overrides.</p>}
        <div className="db-wall-upload" style={{ marginTop: 8 }}>
          <button
            type="button"
            className="db-btn-quiet"
            disabled={busy}
            onClick={() => refInputRef.current?.click()}
          >
            <Upload size={12} /> {refImage ? 'Replace Reference Photo' : 'Upload Reference Photo / Sketch'}
          </button>
          {refImage && (
            <div className="db-wall-art-preview">
              <img src={refImage.dataUrl} alt={refImage.title} />
              <span>{refImage.title}</span>
              <button type="button" className="db-wall-reset" onClick={() => { discard(); setRefImage(null); }}>Clear</button>
            </div>
          )}
          <input ref={refInputRef} type="file" accept={WALL_IMAGE_ACCEPT} hidden onChange={handleRefFile} />
          {sculta.photoWall && refImage && (
            <PhotoWallCrop src={refImage.dataUrl} file={refImage.file} disabled={busy}
              onApply={(dataUrl) => { replaceReference({ title: refImage.title, dataUrl }); }} />
          )}
        </div>

        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6 }}>
          {!sculta.photoWall && <input
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={
              isHybridMeshOnly
                ? 'Hybrid 1:1 binary mesh is read-only for AI script refine…'
                : 'AI refine or match reference photo...'
            }
            disabled={busy || isHybridMeshOnly}
            title={
              isHybridMeshOnly
                ? 'Hybrid 1:1 sculpted binary meshes cannot be AI-refined from script in place. Rebuild with Staged Clay CAD or AI Booth for script refinement.'
                : undefined
            }
            style={{
              flex: 1,
              fontSize: 11,
              padding: '5px 8px',
              borderRadius: 6,
              border: '1px solid rgba(148,163,184,0.35)',
              background: 'rgba(255,255,255,0.85)',
              color: '#0f172a',
              ...(isHybridMeshOnly ? { opacity: 0.55, cursor: 'not-allowed' } : {}),
            }}
          />}
          <button
            type="button"
            className="db-wall-btn"
            disabled={busy || isHybridMeshOnly || (!refImage && (!!sculta.photoWall || !prompt.trim()))}
            title={
              isHybridMeshOnly
                ? 'Hybrid 1:1 sculpted binary meshes cannot be AI-refined from script in place. Rebuild with Staged Clay CAD or AI Booth for script refinement.'
                : undefined
            }
            onClick={() => commit('reference')}
          >
            {busy ? <Loader2 size={11} className="animate-spin" /> : <Wand2 size={11} />} {sculta.photoWall ? 'Rebuild from photo' : 'Refine'}
          </button>
        </div>
        {(pending || busy) && <button type="button" className="db-wall-chip" onClick={discard}>Cancel</button>}
        {status && <div style={{ fontSize: 11, color: '#0f766e', marginTop: 4 }}>{status}</div>}
      </section>
    );
  }

  // Regular / legacy ItemNode: allow 1-click upgrade to standalone booth / kiosk / stand / joinery or build from reference photo
  const itemAssetDims = Array.isArray((node.asset as Record<string, unknown> | undefined)?.dimensions)
    ? ((node.asset as Record<string, unknown>).dimensions as number[])
    : null;
  const itemNameStr = (typeof node.name === 'string' && node.name.trim()) || 'Selected Item';
  return (
    <section className="db-wall-studio" aria-label="Upgrade to Parametric Joinery">
      <div className="db-wall-studio__head">
        <span><Box size={13} /> Standalone Booth / Kiosk / Joinery</span>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6 }}>
        <button
          type="button"
          className="db-wall-chip"
          disabled={busy}
          title="Attach a parametric ribbed canopy or biomorphic monolithic shell non-destructively to this item"
          onClick={() => setAddStructure(true)}
        >
          <Layers size={11} /> Attach Canopy / Shell Add-on
        </button>
        {(['glb', 'obj'] as const).map((fmt) => (
          <button
            key={fmt}
            type="button"
            className="db-wall-chip"
            disabled={busy || exportBusy !== null}
            onClick={() => void handleExport3D(fmt)}
            style={{ fontSize: 10, padding: '2px 6px' }}
            title={`Download this 3D item as .${fmt.toUpperCase()}`}
          >
            {exportBusy === fmt ? <Loader2 size={10} className="animate-spin" /> : <Download size={10} />}
            .{fmt.toUpperCase()}
          </button>
        ))}
      </div>
      {itemAssetDims && itemAssetDims.length >= 3 && (
        <div
          style={{
            fontSize: 10.5,
            color: '#334155',
            background: 'rgba(148,163,184,0.12)',
            borderRadius: 6,
            padding: '4px 7px',
            marginBottom: 6,
          }}
        >
          Context: <strong>{itemNameStr}</strong> · {itemAssetDims[0]!.toFixed(2)}×{itemAssetDims[2]!.toFixed(2)}×{itemAssetDims[1]!.toFixed(2)}m (AI matches space scale &amp; palette)
        </div>
      )}
      <div className="db-wall-label">Convert to Fabrication-Ready 3D Model</div>
      <div className="db-wall-swatches">
        {SCULTA_TEMPLATE_CATALOG.filter((t) => t.placement === 'floor').map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            className="db-wall-chip"
            disabled={busy}
            title={tpl.description}
            onClick={async () => {
              setBusy(true);
              setStatus(null);
              try {
                await installScultaFloorAssembly({
                  replaceNodeId: itemId,
                  templateId: tpl.id as ScultaTemplateId,
                  referenceImageDataUrl: refImage?.dataUrl,
                  referenceImageTitle: refImage?.title,
                  onInvalidate,
                });
              } catch (err) {
                setStatus(err instanceof Error ? err.message : 'Upgrade failed');
              } finally {
                setBusy(false);
              }
            }}
          >
            {tpl.shortLabel}
          </button>
        ))}
      </div>
      <div className="db-wall-upload" style={{ marginTop: 6 }}>
        <button
          type="button"
          className="db-btn-quiet"
          disabled={busy}
          onClick={() => refInputRef.current?.click()}
        >
          <Upload size={12} /> {refImage ? 'Replace Reference Photo' : 'Upload Reference Photo / Sketch'}
        </button>
        {refImage && (
          <div className="db-wall-art-preview">
            <img src={refImage.dataUrl} alt={refImage.title} />
            <span>{refImage.title}</span>
            <button type="button" className="db-wall-reset" onClick={() => setRefImage(null)}>Clear</button>
          </div>
        )}
        <input ref={refInputRef} type="file" accept={WALL_IMAGE_ACCEPT} hidden onChange={handleRefFile} />
      </div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6 }}>
        <input
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe booth, kiosk, display stand or installation..."
          disabled={busy}
          style={{
            flex: 1,
            fontSize: 11,
            padding: '5px 8px',
            borderRadius: 6,
            border: '1px solid rgba(148,163,184,0.35)',
            background: 'rgba(255,255,255,0.85)',
            color: '#0f172a',
          }}
        />
        <button
          type="button"
          className="db-wall-btn"
          disabled={busy || (!prompt.trim() && !refImage)}
          onClick={async () => {
            setBusy(true);
            setStatus(refImage ? 'Analyzing reference photo, site scale & palette...' : 'Modeling dynamically with AI + Sculta...');
            try {
              const res = await installScultaFloorAssembly({
                replaceNodeId: itemId,
                prompt: prompt.trim() || undefined,
                referenceImageDataUrl: refImage?.dataUrl,
                referenceImageTitle: refImage?.title,
                onInvalidate,
              });
              setPrompt('');
              if (res?.compiled.aiNote) setStatus(res.compiled.aiNote);
            } catch (err) {
              setStatus(err instanceof Error ? err.message : 'Build failed');
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? <Loader2 size={11} className="animate-spin" /> : <Wand2 size={11} />} Build
        </button>
      </div>
      {status && <div style={{ fontSize: 11, color: '#b45309', marginTop: 4 }}>{status}</div>}
    </section>
  );
}

function defaultSwapCategory(node?: Record<string, unknown>): WorkspaceLibraryCategory | 'all' {
  const meta = (node?.metadata ?? {}) as Record<string, unknown>;
  const libraryId = String(meta.libraryId ?? meta.catalogId ?? '');
  if (libraryId.startsWith('auditorium-')) return 'auditorium';
  if (/^(library-|workspace-bay|archive-shelf)/.test(libraryId)) return 'workstations';
  const hay = `${meta.kind ?? ''} ${meta.subtype ?? ''} ${node?.name ?? ''}`.toLowerCase();
  if (/workstation|desk|cubicle|task-chair|office/.test(hay)) return 'narbutas';
  if (/bed|nightstand|wardrobe|dresser|hotel/.test(hay)) return 'beddings';
  if (/sofa|armchair|lounge|pouf|coffee-table/.test(hay)) return 'lounges';
  if (/meeting|boardroom|conference|training/.test(hay)) return 'meeting';
  if (/retail|clothing|fashion|mannequin|fitting|vitrine|gondola|shelving|pos/.test(hay)) return 'retail';
  if (/kiosk|expo|booth|pavilion|banquette/.test(hay)) return 'kiosks';
  return 'all';
}

function ItemSwapModelSection({
  itemId,
  onInvalidate,
}: {
  itemId: string;
  onInvalidate?: () => void;
}) {
  const nodes = useScene((s) => s.nodes) as unknown as Record<string, Record<string, unknown> | undefined>;
  const node = nodes[itemId];
  const [cat, setCat] = useState<WorkspaceLibraryCategory | 'all'>(() => defaultSwapCategory(node));
  const [query, setQuery] = useState('');
  const [applyToMatching, setApplyToMatching] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const { uploads: customModels, items: allItems, filtered, family, setFamily, familyOptions } =
    useWorkspaceCatalogue(cat, query);

  useEffect(() => {
    setCat(defaultSwapCategory(nodes[itemId]));
    setFamily('');
    setQuery('');
    setStatus(null);
    setApplyToMatching(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId]);

  if (!node || node.type !== 'item') return null;

  const matchCount = countMatchingSceneItems(itemId);

  const handleSwap = async (item: WorkspaceLibraryItem) => {
    setBusyId(item.id);
    setStatus(null);
    try {
      const res = await swapSceneItemWithLibraryModel(itemId, item, {
        applyToMatching,
        onInvalidate,
      });
      if (res) {
        const n = res.swappedIds.length;
        setStatus(`Swapped ${n === 1 ? 'piece' : `${n} matching pieces`} → ${item.shortLabel}`);
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Swap failed');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="db-wall-studio" aria-label="Swap 3D Model from Library">
      <div className="db-wall-studio__head">
        <span><ArrowLeftRight size={13} /> Swap 3D Model ({allItems.length})</span>
      </div>
      {matchCount > 1 && (
        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11,
            color: '#1e293b',
            background: 'rgba(99, 102, 241, 0.08)',
            border: '1px solid rgba(99, 102, 241, 0.22)',
            borderRadius: 7,
            padding: '5px 8px',
            marginBottom: 6,
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={applyToMatching}
            onChange={(e) => setApplyToMatching(e.target.checked)}
          />
          <span>Apply to all <strong>{matchCount}</strong> matching pieces on this plan</span>
        </label>
      )}
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search NARBUTAS, linear train, chair, kiosk, GLB..."
        style={{
          width: '100%',
          fontSize: 11,
          padding: '5px 8px',
          borderRadius: 6,
          border: '1px solid rgba(148,163,184,0.35)',
          background: 'rgba(255,255,255,0.9)',
          color: '#0f172a',
          marginBottom: 6,
        }}
      />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
        <button
          type="button"
          className={`db-wall-chip ${cat === 'all' ? 'on' : ''}`}
          onClick={() => setCat('all')}
        >
          All
        </button>
        {WORKSPACE_LIBRARY_CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            className={`db-wall-chip ${cat === c.id ? 'on' : ''}`}
            onClick={() => setCat(c.id)}
          >
            {c.id === 'custom' ? `Uploaded GLBs (${customModels.length})` : c.label}
          </button>
        ))}
      </div>
      {familyOptions.length > 0 && (
        <select aria-label="Filter swaps by product family" value={family} onChange={e => setFamily(e.target.value)}
          style={{ fontSize: 12, padding: '4px 6px', marginBottom: 6, maxWidth: '100%' }}>
          <option value="">All families</option>
          {familyOptions.map(f => <option key={f} value={f}>{f}</option>)}
        </select>
      )}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gap: 5,
          maxHeight: 290,
          overflowY: 'auto',
          paddingRight: 2,
        }}
      >
        {filtered.map((item) => {
          const thumb = getWorkspaceLibraryThumbnail(item);
          const isBusy = busyId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              disabled={busyId !== null}
              onClick={() => void handleSwap(item)}
              title={`${item.name} (${item.dimensionsM[0].toFixed(2)}×${item.dimensionsM[2].toFixed(2)}m)`}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                gap: 2,
                padding: '6px 7px',
                borderRadius: 7,
                border: '1px solid rgba(148,163,184,0.32)',
                background: isBusy ? 'rgba(99,102,241,0.12)' : 'rgba(255,255,255,0.88)',
                cursor: busyId ? 'wait' : 'pointer',
                textAlign: 'left',
              }}
            >
              <div style={{ display: 'grid', gap: 4, width: '100%', gridTemplateColumns: 'minmax(0, 1fr)' }}>
                <img
                  loading="lazy" decoding="async" src={thumb}
                  alt=""
                  style={{ width: '100%', height: 68, borderRadius: 5, objectFit: 'contain', background: '#f1f5f9', flexShrink: 0 }}
                />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 10.5, fontWeight: 600, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {isBusy ? 'Swapping...' : item.shortLabel}
                  </div>
                  <div style={{ fontSize: 9.5, color: '#64748b', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {item.brand ? `${item.brand} · ` : ''}{item.dimensionsM[0].toFixed(1)}×{item.dimensionsM[2].toFixed(1)}m
                  </div>
                </div>
              </div>
            </button>
          );
        })}
        {filtered.length === 0 && (
          <div style={{ gridColumn: '1 / -1', fontSize: 11, color: '#64748b', textAlign: 'center', padding: '12px 4px' }}>
            {cat === 'custom' ? 'No uploaded GLBs yet — use + New Model → Upload GLB.' : 'No matching models found.'}
          </div>
        )}
      </div>
      {status && <div style={{ fontSize: 11, color: '#0f766e', marginTop: 6, fontWeight: 500 }}>{status}</div>}
    </section>
  );
}

function ScultaCompactSummary({
  itemId,
  onInvalidate,
}: {
  itemId: string;
  onInvalidate?: () => void;
}) {
  const nodes = useScene((s) => s.nodes) as unknown as Record<string, Record<string, unknown> | undefined>;
  const node = nodes[itemId];
  const meta = (node?.metadata ?? {}) as Record<string, unknown>;
  const sculta = meta.scultaAssembly as ScultaAssemblyMetadata | undefined;
  const addon = node ? getStructureAddon(itemId) : undefined;
  const m = sculta?.manifest;
  if (!m) return null;
  const [wMm, dMm, hMm] = m.overallMm;
  const pcs = m.parts.reduce((s, p) => s + p.qty, 0);
  return (
    <>
      {addon && (
        <Row
          k="Structure"
          v={`${addon.design.kind === 'canopy' ? 'Ribbed Canopy' : 'Monolithic Shell'} (${addon.mount.face})`}
        />
      )}
      <Row k="Dimensions" v={`${Math.round(wMm)} × ${Math.round(dMm)} × ${Math.round(hMm)} mm`} />
      <Row k="Cut List" v={`${m.parts.length} rows (${pcs} pcs) · ${m.verified ? 'Clash-Free' : `${m.clashCount} Clash`}`} />
      {!addon && !sculta?.photoWall && (
        <BoothProcessInspector itemId={itemId} compact onInvalidate={onInvalidate} />
      )}
    </>
  );
}

function DoorStudioSection({
  doorId,
  onInvalidate,
}: {
  doorId: string;
  onInvalidate?: () => void;
}) {
  const nodes = useScene((s) => s.nodes) as unknown as Record<string, Record<string, unknown> | undefined>;
  const door = nodes[doorId];
  if (!door || door.type !== 'door') return null;

  const currentType = (typeof door.doorType === 'string' ? door.doorType : 'hinged') as PascalDoorType;
  const hostWallId = typeof door.parentId === 'string' ? door.parentId : typeof door.wallId === 'string' ? door.wallId : undefined;
  const hostWall = hostWallId ? nodes[hostWallId] : undefined;
  const hostIsGlass = isGlassWallNode(hostWall);
  const widthM = typeof door.width === 'number' && Number.isFinite(door.width) ? door.width : 0.9;
  const heightM = typeof door.height === 'number' && Number.isFinite(door.height) ? door.height : 2.1;
  const isSliding = currentType === 'sliding';
  const swingDeg = isSliding
    ? Math.round((typeof door.operationState === 'number' ? door.operationState : 0) * 100)
    : Math.round(((typeof door.swingAngle === 'number' ? door.swingAngle : 0) * 180) / Math.PI);

  const applyDoorPatch = (patch: Record<string, unknown>) => {
    const st = useScene.getState() as unknown as {
      updateNode: (id: string, data: Record<string, unknown>) => void;
      dirtyNodes?: Set<string>;
    };
    st.updateNode(doorId, patch);
    st.dirtyNodes?.add(doorId);
    if (typeof door.parentId === 'string') st.dirtyNodes?.add(door.parentId);
    onInvalidate?.();
  };

  const setDoorStyle = (target: 'hinged' | 'double' | 'french' | 'sliding') => {
    const effectiveTarget = hostIsGlass && target === 'double' ? 'french' : target;
    const cfg = resolvePascalDoorRenderConfig({
      rawDoorType: effectiveTarget === 'hinged' ? 'single' : effectiveTarget,
      widthM: effectiveTarget === 'hinged' ? 0.9 : Math.max(1.5, widthM),
      glazed: hostIsGlass || effectiveTarget === 'french',
      hostedOnGlassPartition: hostIsGlass,
    });
    const prevMeta = (door.metadata ?? {}) as Record<string, unknown>;
    applyDoorPatch({
      doorType: cfg.doorType,
      leafCount: cfg.leafCount,
      contentPadding: cfg.contentPadding,
      segments: cfg.segments,
      ...(hostIsGlass
        ? {
            frameThickness: cfg.frameThickness ?? GLASS_PARTITION_FRAME_THICKNESS_M,
            frameDepth: cfg.frameDepth ?? GLASS_PARTITION_FRAME_DEPTH_M,
            threshold: false,
            slots: { ...GLASS_PARTITION_DOOR_SLOTS },
          }
        : {}),
      handle: true,
      metadata: {
        ...prevMeta,
        userEditedDoorType: true,
        ...(hostIsGlass ? { glazed: true, hostedOnGlassPartition: true, doorMaterial: 'glass' } : {}),
      },
    });
  };

  return (
    <section className="db-wall-studio" aria-label="Door Studio">
      <div className="db-wall-studio__head">
        <span><Layers size={13} /> Door Studio</span>
        <span style={{ fontSize: 10, color: hostIsGlass ? '#0284c7' : '#64748b' }}>
          {hostIsGlass
            ? currentType === 'french' || currentType === 'double'
              ? '2-Leaf Glass'
              : currentType === 'sliding'
                ? 'Sliding Glass'
                : 'Single Glass'
            : currentType === 'double'
              ? '2-Leaf Double'
              : currentType === 'french'
                ? '2-Leaf French'
                : currentType === 'sliding'
                  ? 'Sliding'
                  : 'Single Leaf'}
        </span>
      </div>
      {hostIsGlass && (
        <div
          style={{
            fontSize: 10.5,
            lineHeight: 1.35,
            color: '#0369a1',
            background: 'rgba(14,165,233,0.1)',
            border: '1px solid rgba(14,165,233,0.28)',
            borderRadius: 6,
            padding: '5px 8px',
            marginBottom: 6,
          }}
        >
          Glass partition wall — solid wooden door leaves are disabled; full-height glass door is enforced.
        </div>
      )}
      <div className="db-wall-label">{hostIsGlass ? 'Glass Door Style' : 'Door Leaf Style'}</div>
      <div className="db-wall-swatches">
        {(
          hostIsGlass
            ? ([
                ['hinged', 'Single Glass'],
                ['french', 'Double Glass'],
                ['sliding', 'Sliding Glass'],
              ] as const)
            : ([
                ['hinged', 'Single'],
                ['double', 'Double'],
                ['french', 'French Glass'],
                ['sliding', 'Sliding'],
              ] as const)
        ).map(([id, text]) => (
          <button
            key={id}
            type="button"
            className={`db-wall-chip ${currentType === id || (hostIsGlass && id === 'french' && currentType === 'double') ? 'on' : ''}`}
            onClick={() => setDoorStyle(id)}
          >
            {text}
          </button>
        ))}
      </div>
      <div className="db-wall-label">Dimensions &amp; Opening (Live 3D)</div>
      <div className="db-wall-sliders">
        <label>
          <span>Width</span>
          <input
            type="range"
            min={0.6}
            max={2.8}
            step={0.05}
            value={Number(widthM.toFixed(2))}
            onChange={(e) => applyDoorPatch({ width: Number(e.target.value) })}
          />
          <input
            type="number"
            min={0.5}
            max={3.6}
            step={0.05}
            value={Number(widthM.toFixed(2))}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v) && v >= 0.5 && v <= 3.6) applyDoorPatch({ width: v });
            }}
            aria-label="Door width in meters"
          />
        </label>
        <label>
          <span>Height</span>
          <input
            type="range"
            min={1.8}
            max={2.8}
            step={0.05}
            value={Number(heightM.toFixed(2))}
            onChange={(e) => {
              const h = Number(e.target.value);
              const pos = Array.isArray(door.position) ? [...(door.position as number[])] : [0, h / 2, 0];
              pos[1] = Number((h / 2).toFixed(4));
              applyDoorPatch({ height: h, position: pos });
            }}
          />
          <input
            type="number"
            min={1.6}
            max={3.0}
            step={0.05}
            value={Number(heightM.toFixed(2))}
            onChange={(e) => {
              const h = Number(e.target.value);
              if (!Number.isFinite(h) || h < 1.6 || h > 3.0) return;
              const pos = Array.isArray(door.position) ? [...(door.position as number[])] : [0, h / 2, 0];
              pos[1] = Number((h / 2).toFixed(4));
              applyDoorPatch({ height: h, position: pos });
            }}
            aria-label="Door height in meters"
          />
        </label>
        <label>
          <span>{isSliding ? 'Slide %' : 'Open °'}</span>
          <input
            type="range"
            min={0}
            max={isSliding ? 100 : 90}
            step={5}
            value={swingDeg}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (isSliding) applyDoorPatch({ operationState: v / 100 });
              else applyDoorPatch({ swingAngle: (v * Math.PI) / 180 });
            }}
          />
          <span style={{ fontSize: 11, textAlign: 'right', color: '#334155' }}>
            {isSliding ? `${swingDeg}%` : `${swingDeg}°`}
          </span>
        </label>
      </div>
    </section>
  );
}

export function SelectionPropertiesPanel({
  onZoomTo,
  onInvalidate,
  embedded = false,
}: {
  onZoomTo?: () => void;
  onInvalidate?: () => void;
  embedded?: boolean;
}) {
  const { selected } = useSelectionInfo();
  const done: WallDoneRef = useRef(null);
  const studioExpanded = useSelectionActionStore((s) => s.studioExpanded);
  const setStudioExpanded = useSelectionActionStore((s) => s.setStudioExpanded);
  const [swapExpanded, setSwapExpanded] = useState(false);
  const selectedIdsKey = selected.map((s) => s.nodeId).join(',');

  // Automatically upgrade any wide/double DoorNodes (width >= 1.32m or extracted DOUBLE_SWING)
  // AND any DoorNode hosted on a glass partition (enforcing full-height glass door leaf + slim frame)
  const doorGlassSyncKey = useScene((s) => {
    let doors = 0;
    let glassWalls = 0;
    for (const nd of Object.values(s.nodes as Record<string, Record<string, unknown>>)) {
      if (nd?.type === 'door') doors++;
      else if (nd?.type === 'wall' && isGlassWallNode(nd)) glassWalls++;
    }
    return `${doors}:${glassWalls}`;
  });
  useEffect(() => {
    if (doorGlassSyncKey.startsWith('0:')) return;
    const st = useScene.getState() as unknown as {
      nodes?: Record<string, Record<string, unknown>>;
      updateNode?: (id: string, patch: Record<string, unknown>) => void;
      dirtyNodes?: Set<string>;
    };
    const count = upgradeWideDoorsInScene(st);
    if (count > 0) onInvalidate?.();
  }, [doorGlassSyncKey, onInvalidate]);

  useEffect(() => {
    if (preserveStudioOnNextSelection) {
      preserveStudioOnNextSelection = false;
      return;
    }
    setStudioExpanded(false);
    setSwapExpanded(false);
  }, [selectedIdsKey, setStudioExpanded]);

  if (selected.length === 0) return null;
  const wallIds = selected.every((s) => s.nodeType === 'wall') ? selected.map((s) => s.nodeId) : [];
  const slabIds = selected.every((s) => s.nodeType === 'slab') ? selected.map((s) => s.nodeId) : [];
  const itemIds = selected.length === 1 && selected[0].nodeType === 'item' ? [selected[0].nodeId] : [];
  const doorIds = selected.length === 1 && selected[0].nodeType === 'door' ? [selected[0].nodeId] : [];
  const canEditFinishes = wallIds.length > 0 || slabIds.length > 0 || itemIds.length > 0 || doorIds.length > 0;

  if (selected.length > 1) {
    const byType: Record<string, number> = {};
    for (const s of selected) byType[s.nodeType] = (byType[s.nodeType] ?? 0) + 1;
    // Pieces of one product (BOQ Flow's legend selects them): name the product.
    const names = new Set(selected.map((s) => (s.nodeType === 'item' ? String(s.editableProperties.name ?? '') : '')));
    const product = names.size === 1 ? [...names][0] : '';
    return (
      <aside className={`db-props glass${embedded ? ' is-pro-embedded' : ''}${embedded && studioExpanded ? ' is-studio-open' : ''}`} aria-label="Selection">
        <div className="db-props__head">
          <div>
            <h3>{product || `${selected.length} elements`}</h3>
            <p>{product ? `${selected.length} pieces in the model` : Object.entries(byType).map(([t, n]) => countOf(t, n)).join(', ')}</p>
          </div>
          <button type="button" className="db-icon-btn" onClick={clearSelection} aria-label="Clear the selection"><X size={16} /></button>
        </div>
        {studioExpanded && wallIds.length > 0 && <WallCladdingDecorSection done={done} key={wallIds.join(',')} wallIds={wallIds} onInvalidate={onInvalidate} />}
        {studioExpanded && slabIds.length > 0 && <SlabFinishesSection slabIds={slabIds} onInvalidate={onInvalidate} />}
        {(canEditFinishes || onZoomTo) && (
          <div className="db-props__actions">
            {canEditFinishes && (
              <button
                type="button"
                className={`db-btn-quiet db-btn-edit ${studioExpanded ? 'on' : ''}`}
                onClick={() => setStudioExpanded(!studioExpanded)}
              >
                <PenLine size={14} /> {studioExpanded ? 'Done' : 'Edit'}
              </button>
            )}
            {onZoomTo && (
              <button type="button" className="db-btn-quiet" onClick={onZoomTo}><Scan size={14} /> Zoom to them</button>
            )}
          </div>
        )}
      </aside>
    );
  }

  const w: SelectedNodeInfo = selected[0];
  const main: [string, string][] = [];
  const extra: [string, string][] = [];
  for (const [k, v] of Object.entries(w.editableProperties)) {
    const text = formatValue(k, v);
    if (text === null) continue;
    if (PROP_LABEL[k]) main.push([PROP_LABEL[k], text]);
    else extra.push([k, text]);
  }
  const lengthText = main.find(([k]) => k === 'Length')?.[1];
  const badge = w.reviewStatus === 'approved' ? 'ok' : w.reviewStatus === 'review' ? 'review' : w.reviewStatus === 'invalid' ? 'invalid' : 'unset';
  const status = w.reviewStatus === 'approved' ? 'Checked' : w.reviewStatus === 'review' ? 'Needs review' : w.reviewStatus === 'invalid' ? 'Problem' : null;

  return (
    <aside className={`db-props glass${embedded ? ' is-pro-embedded' : ''}${embedded && (studioExpanded || swapExpanded) ? ' is-studio-open' : ''}`} aria-label="Selection">
      <div className="db-props__head">
        <div>
          <h3>{label(w.nodeType)}</h3>
          <p>
            {lengthText ? `${lengthText} long` : 'Selected'}
            {status && <span className={`db-badge ${badge}`}>{status}</span>}
          </p>
        </div>
        <button type="button" className="db-icon-btn" onClick={clearSelection} aria-label="Clear the selection"><X size={16} /></button>
      </div>
      {main
        .filter(
          ([k]) =>
            k !== 'Length' &&
            (!studioExpanded || wallIds.length !== 1 || (k !== 'Height' && k !== 'Thickness')) &&
            (!studioExpanded || slabIds.length !== 1 || k !== 'Elevation'),
        )
        .map(([k, v]) => <Row key={k} k={k} v={v} />)}
      {!studioExpanded && !swapExpanded && itemIds.length === 1 && <ScultaCompactSummary itemId={itemIds[0]} onInvalidate={onInvalidate} />}
      {studioExpanded && wallIds.length === 1 && <WallCladdingDecorSection done={done} key={wallIds.join(',')} wallIds={wallIds} onInvalidate={onInvalidate} />}
      {studioExpanded && slabIds.length === 1 && <SlabFinishesSection slabIds={slabIds} onInvalidate={onInvalidate} />}
      {studioExpanded && itemIds.length === 1 && <ScultaItemStudioSection done={done} key={itemIds[0]} itemId={itemIds[0]} onInvalidate={onInvalidate} />}
      {swapExpanded && itemIds.length === 1 && <ItemSwapModelSection itemId={itemIds[0]} onInvalidate={onInvalidate} />}
      {studioExpanded && doorIds.length === 1 && <DoorStudioSection doorId={doorIds[0]} onInvalidate={onInvalidate} />}
      {(canEditFinishes || onZoomTo) && (
        <div className="db-props__actions">
          {itemIds.length === 1 && !getStructureAddon(itemIds[0]) && (
            <button
              type="button"
              className={`db-btn-quiet db-btn-edit ${swapExpanded ? 'on' : ''}`}
              onClick={() => {
                const next = !swapExpanded;
                setSwapExpanded(next);
                if (next) setStudioExpanded(false);
              }}
              title="Swap this furniture piece (or all matching pieces) with any Library or Uploaded GLB model"
            >
              <ArrowLeftRight size={14} /> {swapExpanded ? 'Done' : 'Swap'}
            </button>
          )}
          {canEditFinishes && (
            <button
              type="button"
              className={`db-btn-quiet db-btn-edit ${studioExpanded ? 'on' : ''}`}
              onClick={() => {
                if (studioExpanded && done.current) {
                  void done.current(() => setStudioExpanded(false));
                  return;
                }
                const next = !studioExpanded;
                setStudioExpanded(next);
                if (next) setSwapExpanded(false);
              }}
            >
              <PenLine size={14} /> {studioExpanded ? 'Done' : 'Edit'}
            </button>
          )}
          {onZoomTo && (
            <button type="button" className="db-btn-quiet" onClick={onZoomTo}><Scan size={14} /> Zoom to it</button>
          )}
        </div>
      )}
      <details className="db-props__details">
        <summary>Details</summary>
        <Row k="ID" v={w.nodeId} />
        <Row k="Type" v={w.nodeType} />
        {w.semanticId && <Row k="Semantic ID" v={w.semanticId} />}
        {w.sourceRecordId && <Row k="Source record" v={w.sourceRecordId} />}
        {w.extractionMethod && <Row k="Read by" v={w.extractionMethod} />}
        {w.confidence !== undefined && <Row k="Confidence" v={`${(w.confidence * 100).toFixed(0)}%`} />}
        {w.physicalWallId && <Row k="Physical wall" v={w.physicalWallId} />}
        {w.sourcePrimitives && <Row k="Drawing lines" v={String(w.sourcePrimitives.length)} />}
        {extra.map(([k, v]) => <Row key={k} k={k} v={v} />)}
      </details>
    </aside>
  );
}
