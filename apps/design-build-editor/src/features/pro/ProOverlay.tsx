// features/pro/ProOverlay.tsx
//
// PASCAL PRO OVERLAY MODE — High-Fidelity Official Pascal Integration
//
// Milestone A & B:
//   1. Single-node click selection in 3D synced with Outliner & official PanelManager Inspector.
//   2. Bidirectional Outliner with category grouping, live search, row auto-scroll, and frame-selection.
//   3. Official Parametric Inspector (PanelManager) with live sliders, dimensions, and materials.
//   4. Official ItemCatalog connected to useEditor state and live ToolManager placement.
//   5. Keyboard shortcuts (Escape to clear/cancel, Delete to remove, Ctrl/Cmd-Z Undo, Ctrl/Cmd-Y Redo).

//   6. Build dock: Pascal's tools (walls, floors, ceilings, columns, stairs, roofs,
//      fences, doors, windows, rooms, furniture) with their own icons, labels and
//      a one-line "how to" for the active tool. "Start from scratch" opens with
//      the Wall tool ready. On phones the panel becomes a sheet and the dock a
//      scrolling row.

'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useScene, type AnyNodeId, type AnyNode } from '@pascal-app/core';
import { useViewer } from '@pascal-app/viewer';
import {
  FloatingLevelSelector,
  ItemsPanel,
  useEditor,
} from '@pascal-app/editor';
import { Check, ListTree, PanelLeftClose, Ruler, Sparkles, Trash2, X } from 'lucide-react';
import { performSafeDelete } from './safeDelete';
import { SafeInspector, ProPanelErrorBoundary } from './SafeInspector';
import { ViewerToolbar } from '@/features/viewer-interaction/ViewerToolbar';
import { SelectionPropertiesPanel } from '@/features/viewer-interaction/SelectionPropertiesPanel';
import { usePlacementPickStore } from '@/features/viewer-interaction/placement-pick-store';
import { useWorkspaceCatalogue } from '../furniture/use-workspace-catalogue';
import {
  WORKSPACE_LIBRARY_CATEGORIES,
  getWorkspaceLibraryThumbnail,
  installWorkspaceLibraryModel,
  resolveWorkspaceLibraryAsset,
  type WorkspaceLibraryCategory,
} from '@/features/furniture/workspace-library';


export type BuildToolId =
  | 'wall'
  | 'slab'
  | 'ceiling'
  | 'column'
  | 'stair'
  | 'roof'
  | 'fence'
  | 'door'
  | 'window'
  | 'zone'
  | 'item';

interface Props {
  onReturn: () => void;
  onFitProject: () => void;
  onFitSelection: () => void;
  onTopView: () => void;
  onResetView: () => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onTurnLeft?: () => void;
  onTurnRight?: () => void;
  viewMode?: '3d' | 'top';
  /** Tool to have ready when the editor opens (Start from scratch: 'wall'). */
  startTool?: BuildToolId | null;
  /** Called once the start tool is armed, so reopening the editor does not re-arm it. */
  onStartToolUsed?: () => void;
  /** Invalidates the R3F canvas after custom model / wall studio mutations. */
  onInvalidate?: () => void;
}

interface BuildTool {
  id: BuildToolId;
  label: string;
  icon: string;
  hint: string;
  group: 'structure' | 'openings' | 'spaces' | 'furnish';
}

// Pascal's own tool icons (public/icons, the same set its editor uses).
export const BUILD_TOOLS: BuildTool[] = [
  { id: 'wall', label: 'Wall', icon: '/icons/wall.webp', group: 'structure', hint: 'Click to start a wall, then click at each corner. Double-click or press Esc to stop.' },
  { id: 'slab', label: 'Floor', icon: '/icons/floor.webp', group: 'structure', hint: 'Click each corner of the floor. Click the first corner again, double-click or press Enter to finish.' },
  { id: 'ceiling', label: 'Ceiling', icon: '/icons/ceiling.webp', group: 'structure', hint: 'Click each corner of the ceiling. Click the first corner again, double-click or press Enter to finish.' },
  { id: 'column', label: 'Column', icon: '/icons/column.webp', group: 'structure', hint: 'Click where the column goes.' },
  { id: 'stair', label: 'Stairs', icon: '/icons/stairs.webp', group: 'structure', hint: 'Click where the stairs go, then size them in the properties panel.' },
  { id: 'roof', label: 'Roof', icon: '/icons/roof.webp', group: 'structure', hint: 'Click one corner of the roof, then the opposite corner.' },
  { id: 'fence', label: 'Fence', icon: '/icons/fence.webp', group: 'structure', hint: 'Click to start a fence, click again to end each run. Press Esc to stop.' },
  { id: 'door', label: 'Door', icon: '/icons/door.webp', group: 'openings', hint: 'Point at a wall and click to place a door.' },
  { id: 'window', label: 'Window', icon: '/icons/window.webp', group: 'openings', hint: 'Point at a wall and click to place a window.' },
  { id: 'zone', label: 'Room', icon: '/icons/zone.webp', group: 'spaces', hint: 'Click each corner of the room. Click the first corner again or double-click to finish.' },
  { id: 'item', label: 'Furniture', icon: '/icons/couch.webp', group: 'furnish', hint: 'Pick a piece in the Catalog, then click in the model to place it.' },
];

// Pascal's tools place onto the selected level (doors and windows only take a
// wall on that level). Escape / Delete elsewhere reset the whole selection, so
// the overlay remembers the last level and puts it back.
let lastLevel: { buildingId: string; levelId: string } | null = null;

/** Selects a building and level if none is selected (the last one used, else the first). */
export function ensureLevelSelected(): void {
  const viewer = useViewer.getState();
  const sel = viewer.selection;
  if (sel.buildingId && sel.levelId) return;
  const nodes = useScene.getState().nodes as unknown as Record<string, AnyNode | undefined>;
  let buildingId: string | null = null;
  let levelId: string | null = null;
  if (lastLevel && nodes[lastLevel.buildingId] && nodes[lastLevel.levelId]) {
    ({ buildingId, levelId } = lastLevel);
  } else {
    const all = Object.values(nodes).filter(Boolean) as AnyNode[];
    const building = (sel.buildingId && nodes[sel.buildingId]) || all.find((n) => n.type === 'building');
    const level = building ? all.find((n) => n.type === 'level' && n.parentId === building.id) : undefined;
    if (building && level) {
      buildingId = building.id;
      levelId = level.id;
    }
  }
  if (!buildingId || !levelId) return;
  viewer.setSelection({
    buildingId: buildingId as `building_${string}`,
    levelId: levelId as `level_${string}`,
    selectedIds: sel.selectedIds,
  });
}

/** Puts Pascal's editor store into build mode with the given tool. */
export function armBuildTool(id: BuildToolId): void {
  const ed = useEditor.getState();
  ensureLevelSelected();
  ed.setMovingNode(null);
  if (id === 'item') {
    ed.setPhase('furnish');
    ed.setMode('build');
    ed.setTool('item');
    if (!ed.catalogCategory) ed.setCatalogCategory('furniture');
    return;
  }
  ed.setPhase('structure');
  if (id === 'zone') {
    if (ed.structureLayer !== 'zones') ed.setStructureLayer('zones');
    ed.setMode('build');
    ed.setTool('zone');
    return;
  }
  if (ed.structureLayer !== 'elements') ed.setStructureLayer('elements');
  ed.setMode('build');
  ed.setTool(id);
}

/** Back to plain selection. */
export function armSelect(): void {
  const ed = useEditor.getState();
  ed.setMode('select');
  ed.setTool(null);
  ed.setMovingNode(null);
}

/** Hint text for touch screens ("Click" becomes "Tap"). */
export function touchHint(hint: string): string {
  return hint.replace(/Double-click/g, 'Double-tap').replace(/double-click/g, 'double-tap').replace(/Click/g, 'Tap').replace(/click/g, 'tap');
}

function useMedia(query: string): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let mq: MediaQueryList | null = null;
    try {
      mq = window.matchMedia(query);
    } catch {
      return;
    }
    const update = () => setOn(!!mq?.matches);
    update();
    mq.addEventListener?.('change', update);
    return () => mq?.removeEventListener?.('change', update);
  }, [query]);
  return on;
}

function BuildDock({ onFurniture, touch }: { onFurniture: () => void; touch: boolean }) {
  const mode = useEditor((s) => s.mode);
  const tool = useEditor((s) => s.tool);
  const selectedCount = useViewer((s) => s.selection.selectedIds.length);
  const activeId = mode === 'build' ? tool : mode === 'select' ? 'select' : null;
  const active = BUILD_TOOLS.find((t) => t.id === activeId) ?? null;

  const pick = (t: BuildTool) => {
    if (activeId === t.id) {
      armSelect();
      return;
    }
    armBuildTool(t.id);
    if (t.id === 'item') onFurniture();
  };

  const deleteSelection = () => {
    for (const id of useViewer.getState().selection.selectedIds) performSafeDelete(id);
  };

  let lastGroup: BuildTool['group'] | null = null;
  return (
    <>
      {active && (
        <div className="pro-tool-hint" role="status" aria-live="polite">
          <img src={active.icon} alt="" width={20} height={20} />
          <span>{touch ? touchHint(active.hint) : active.hint}</span>
          <button type="button" className="pro-tool-hint__done" onClick={armSelect} title="Stop using this tool (Esc)">
            <Check size={14} aria-hidden /> Done
          </button>
        </div>
      )}
      <div className="pro-build-dock" role="toolbar" aria-label="Build tools">
        <button
          type="button"
          className={`pro-build-tool ${activeId === 'select' ? 'is-active' : ''}`}
          onClick={armSelect}
          aria-pressed={activeId === 'select'}
          title="Select (Esc)"
        >
          <img src="/icons/select.webp" alt="" width={26} height={26} />
          <span>Select</span>
        </button>
        {BUILD_TOOLS.map((t) => {
          const sep = lastGroup !== t.group;
          lastGroup = t.group;
          return (
            <React.Fragment key={t.id}>
              {sep && <span className="pro-build-dock__sep" aria-hidden />}
              <button
                type="button"
                className={`pro-build-tool ${activeId === t.id ? 'is-active' : ''}`}
                onClick={() => pick(t)}
                aria-pressed={activeId === t.id}
                title={t.label}
              >
                <img src={t.icon} alt="" width={26} height={26} />
                <span>{t.label}</span>
              </button>
            </React.Fragment>
          );
        })}
        <span className="pro-build-dock__sep" aria-hidden />
        <button
          type="button"
          className="pro-build-tool pro-build-tool--danger"
          onClick={deleteSelection}
          disabled={selectedCount === 0}
          title={selectedCount === 0 ? 'Select something to delete it' : 'Delete the selection (Del)'}
        >
          <Trash2 size={22} aria-hidden />
          <span>Delete</span>
        </button>
      </div>
    </>
  );
}

const INSPECTABLE = new Set([
  'wall',
  'window',
  'door',
  'item',
  'guide',
  'slab',
  'room',
  'column',
  'roof',
  'roof-segment',
  'floor',
  'ceiling',
  'furniture',
  'fence',
  'stair',
  'stair-segment',
]);

const TYPE_ICONS: Record<string, string> = {
  wall: '🧱',
  window: '🪟',
  door: '🚪',
  column: '🏛️',
  slab: '⬛',
  guide: '📐',
  item: '🛋️',
  furniture: '🪑',
  ceiling: '⬜',
  roof: '🏠',
  stair: '🪜',
  level: '🏢',
  building: '🏗️',
};


export function getSelectionDiagnostics() {
  const selection = useViewer.getState().selection;
  const selectedNodeId = selection.selectedIds[0] ?? null;
  const node = selectedNodeId ? useScene.getState().nodes[selectedNodeId as AnyNodeId] : null;
  return {
    selectedNodeId,
    selectedNodeType: node?.type ?? null,
    selectionSource: 'useViewer',
    ViewerHighlighted: selection.selectedIds.length > 0,
    OutlinerHighlighted: selection.selectedIds.length > 0,
    InspectorUpdated: !!(selectedNodeId && node),
  };
}

function HierarchyTab({
  onPicked,
  onFitSelection,
}: {
  onPicked?: (id: AnyNodeId) => void;
  onFitSelection?: () => void;
}) {
  const nodes = useScene((s) => s.nodes);
  const selectedIds = useViewer((s) => s.selection.selectedIds);
  const selectedId = selectedIds[0] ?? null;
  const setSelection = useViewer((s) => s.setSelection);
  const [filterQuery, setFilterQuery] = useState('');
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});

  const toggleCategory = (cat: string) => {
    setCollapsedCategories((prev) => ({ ...prev, [cat]: !prev[cat] }));
  };

  const groupedItems = useMemo(() => {
    const all = Object.values(nodes as Record<string, AnyNode>).filter(
      (n) => n && INSPECTABLE.has(n.type ?? ''),
    );

    const query = filterQuery.trim().toLowerCase();
    const filtered = query
      ? all.filter((n) => {
          const name = String(n.name ?? n.id).toLowerCase();
          const type = String(n.type ?? '').toLowerCase();
          return name.includes(query) || type.includes(query) || n.id.toLowerCase().includes(query);
        })
      : all;

    const groups: Record<string, AnyNode[]> = {};
    for (const item of filtered) {
      const t = item.type ?? 'other';
      if (!groups[t]) groups[t] = [];
      groups[t].push(item);
    }
    return groups;
  }, [nodes, filterQuery]);

  // Auto-scroll active row into view when selection changes
  useEffect(() => {
    if (selectedId) {
      const el = document.querySelector(`.pro-hierarchy__row[data-node-id="${selectedId}"]`);
      if (el) {
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }, [selectedId]);

  const select = (node: AnyNode) => {
    const id = node.id as AnyNodeId;
    let buildingId: string | null = null;
    let levelId: string | null = null;
    let zoneId: string | null = null;

    let currentId: string | null = (node.parentId as string) ?? null;
    const allNodes: Record<string, AnyNode | undefined> = (useScene.getState().nodes ?? {}) as Record<
      string,
      AnyNode | undefined
    >;
    while (currentId) {
      const parentNode: AnyNode | undefined = allNodes[currentId];
      if (!parentNode) break;
      if (parentNode.type === 'building') {
        buildingId = parentNode.id;
        break;
      }
      if (parentNode.type === 'level') levelId = parentNode.id;
      if (parentNode.type === 'zone') zoneId = parentNode.id;
      currentId = (parentNode.parentId as string) ?? null;
    }

    setSelection({
      selectedIds: [id],
      buildingId: buildingId as `building_${string}` | null,
      levelId: levelId as `level_${string}` | null,
      zoneId: zoneId as `zone_${string}` | null,
    });
    onPicked?.(id);
  };

  const totalCount = useMemo(() => {
    return Object.values(groupedItems).reduce((sum, g) => sum + g.length, 0);
  }, [groupedItems]);

  return (
    <div className="pro-hierarchy-content">
      <div className="pro-search-box">
        <input
          type="text"
          placeholder="Filter nodes (e.g. Wall 12, Door, Window)…"
          value={filterQuery}
          onChange={(e) => setFilterQuery(e.target.value)}
          className="pro-search-input"
        />
        {filterQuery && (
          <button className="pro-search-clear" onClick={() => setFilterQuery('')}>
            ✕
          </button>
        )}
      </div>

      <div className="pro-hierarchy__scroll no-scrollbar">
        {totalCount === 0 && (
          <div className="pro-hierarchy__empty">
            {filterQuery ? 'No nodes matching filter' : 'No inspectable nodes in scene'}
          </div>
        )}

        {Object.entries(groupedItems).map(([type, items]) => {
          const icon = TYPE_ICONS[type] ?? '📦';
          const isCollapsed = !!collapsedCategories[type];
          return (
            <div key={type} className="pro-category-group">
              <button
                className="pro-category-header"
                onClick={() => toggleCategory(type)}
                type="button"
              >
                <span className="pro-category-arrow">{isCollapsed ? '▶' : '▼'}</span>
                <span className="pro-category-icon">{icon}</span>
                <span className="pro-category-title">{type.toUpperCase()}</span>
                <span className="pro-category-badge">{items.length}</span>
              </button>

              {!isCollapsed && (
                <div className="pro-category-list">
                  {items.map((n) => {
                    const id = n.id as AnyNodeId;
                    const active = selectedIds.includes(id);
                    return (
                      <div
                        key={id}
                        data-node-id={id}
                        className={'pro-hierarchy__row' + (active ? ' is-active' : '')}
                        onClick={() => select(n)}
                        onDoubleClick={() => {
                          select(n);
                          onFitSelection?.();
                        }}
                      >
                        <span className="pro-hierarchy__name">{n.name ?? id}</span>
                        {(n as any).thickness ? (
                          <span className="pro-hierarchy__meta">
                            {Number((n as any).thickness).toFixed(2)}m
                          </span>
                        ) : (n as any).data?.thickness ? (
                          <span className="pro-hierarchy__meta">
                            {Number((n as any).data.thickness).toFixed(2)}m
                          </span>
                        ) : null}
                        {active && onFitSelection && (
                          <button
                            className="pro-hierarchy__focus-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              select(n);
                              onFitSelection();
                            }}
                            title="Frame in 3D"
                            type="button"
                          >
                            🎯
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CatalogTab() {
  const [sourceTab, setSourceTab] = useState<'workspace' | 'pascal'>('workspace');
  const [wsCategory, setWsCategory] = useState<'all' | WorkspaceLibraryCategory>('all');
  const [wsQuery, setWsQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const { items: allModels, filtered, family, setFamily, familyOptions } = useWorkspaceCatalogue(wsCategory, wsQuery);

  const handleArmOrPlace = async (itemId: string) => {
    const item = allModels.find((m) => m.id === itemId);
    if (!item) return;
    setBusyId(itemId);
    try {
      const { asset } = await resolveWorkspaceLibraryAsset(item);
      const ed = useEditor.getState() as unknown as {
        setPhase?: (p: string) => void;
        setMode?: (m: string) => void;
        setTool?: (t: string | null) => void;
        setSelectedItem?: (a: unknown) => void;
      };
      if (typeof ed.setSelectedItem === 'function') {
        ensureLevelSelected();
        ed.setPhase?.('furnish');
        ed.setMode?.('build');
        ed.setTool?.('item');
        ed.setSelectedItem(asset);
      } else {
        await installWorkspaceLibraryModel(item);
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="pro-catalog-wrapper no-scrollbar max-h-[calc(100vh-200px)] overflow-y-auto">
      <div style={{ padding: '8px 10px 6px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#94a3b8' }}>
          Build Custom 3D Model
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
          <button
            type="button"
            onClick={() => {
              armSelect();
              usePlacementPickStore.getState().requestOpenModelStudio('ai-booth');
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              padding: '5px 7px',
              borderRadius: 6,
              border: '1px solid rgba(129,140,248,0.35)',
              background: 'rgba(79,70,229,0.2)',
              color: '#c7d2fe',
              fontSize: 10.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Sparkles size={11} aria-hidden /> AI Booth
          </button>
          <button
            type="button"
            onClick={() => {
              armSelect();
              usePlacementPickStore.getState().requestOpenModelStudio('booth-deterministic');
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              padding: '5px 7px',
              borderRadius: 6,
              border: '1px solid rgba(45,212,191,0.35)',
              background: 'rgba(15,118,110,0.22)',
              color: '#99f6e4',
              fontSize: 10.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Ruler size={11} aria-hidden /> CAD Accuracy
          </button>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 4, padding: '8px 10px 6px', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
        <button
          type="button"
          onClick={() => setSourceTab('workspace')}
          style={{
            flex: 1,
            padding: '5px 8px',
            borderRadius: 6,
            border: 'none',
            fontSize: 11,
            fontWeight: 600,
            cursor: 'pointer',
            background: sourceTab === 'workspace' ? 'rgba(59,130,246,0.22)' : 'rgba(255,255,255,0.05)',
            color: sourceTab === 'workspace' ? '#93c5fd' : '#cbd5e1',
          }}
        >
          Library ({allModels.length})
        </button>
        <button
          type="button"
          onClick={() => setSourceTab('pascal')}
          style={{
            flex: 1,
            padding: '5px 8px',
            borderRadius: 6,
            border: 'none',
            fontSize: 11,
            fontWeight: 600,
            cursor: 'pointer',
            background: sourceTab === 'pascal' ? 'rgba(59,130,246,0.22)' : 'rgba(255,255,255,0.05)',
            color: sourceTab === 'pascal' ? '#93c5fd' : '#cbd5e1',
          }}
        >
          General Catalog
        </button>
      </div>

      {sourceTab === 'workspace' ? (
        <div style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <input
            type="text"
            value={wsQuery}
            onChange={(e) => setWsQuery(e.target.value)}
            placeholder="Filter meeting, workstation, cubicle, pod..."
            className="pro-search-input"
            style={{ width: '100%' }}
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            <button
              type="button"
              onClick={() => setWsCategory('all')}
              style={{
                padding: '3px 7px',
                borderRadius: 5,
                border: 'none',
                fontSize: 10,
                fontWeight: 600,
                cursor: 'pointer',
                background: wsCategory === 'all' ? '#3b82f6' : 'rgba(255,255,255,0.08)',
                color: wsCategory === 'all' ? '#ffffff' : '#cbd5e1',
              }}
            >
              All
            </button>
            {WORKSPACE_LIBRARY_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setWsCategory(cat.id)}
                style={{
                  padding: '3px 7px',
                  borderRadius: 5,
                  border: 'none',
                  fontSize: 10,
                  fontWeight: 600,
                  cursor: 'pointer',
                  background: wsCategory === cat.id ? '#3b82f6' : 'rgba(255,255,255,0.08)',
                  color: wsCategory === cat.id ? '#ffffff' : '#cbd5e1',
                }}
              >
                {cat.label}
              </button>
            ))}
          </div>
          {familyOptions.length > 0 && (
            <select aria-label="Filter library by product family" value={family} onChange={e => setFamily(e.target.value)} className="pro-search-input">
              <option value="">All families</option>
              {familyOptions.map(f => <option key={f} value={f}>{f}</option>)}
            </select>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            {filtered.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={busyId === item.id}
                title={`${item.name} — ${item.summary}. Click to place on floor plan.`}
                onClick={() => handleArmOrPlace(item.id)}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  padding: 6,
                  borderRadius: 7,
                  border: '1px solid rgba(255,255,255,0.1)',
                  background: 'rgba(255,255,255,0.04)',
                  color: '#f1f5f9',
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <img
                  loading="lazy" decoding="async" src={getWorkspaceLibraryThumbnail(item)}
                  alt=""
                  width={44}
                  height={44}
                  style={{
                    width: '100%',
                    height: 54,
                    objectFit: 'contain',
                    borderRadius: 5,
                    background: 'rgba(255,255,255,0.06)',
                  }}
                />
                <div style={{ fontSize: 10.5, fontWeight: 600, lineHeight: 1.2 }}>{item.shortLabel}</div>
                <div style={{ fontSize: 9.5, color: '#94a3b8' }}>
                  {item.dimensionsM[0].toFixed(1)}×{item.dimensionsM[2].toFixed(1)}m
                  {item.seats ? ` · ${item.seats}p` : ''}
                </div>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <ItemsPanel showSourceFilter={false} showTagFilters={false} />
      )}
    </div>
  );
}

export function ProOverlay({ onReturn, onFitProject, onFitSelection, onTopView, onResetView, onZoomIn, onZoomOut, onTurnLeft, onTurnRight, viewMode, startTool, onStartToolUsed, onInvalidate }: Props) {
  const [entered, setEntered] = useState(false);
  const [activeTab, setActiveTab] = useState<'hierarchy' | 'catalog'>('hierarchy');
  const phone = useMedia('(max-width: 720px)');
  const touch = useMedia('(pointer: coarse)');
  // The Outliner / Catalog panel: open on larger screens, a sheet on phones.
  const [panelOpen, setPanelOpen] = useState<boolean | null>(null);
  const showPanel = panelOpen ?? !phone;

  const openCatalog = useCallback(() => {
    setActiveTab('catalog');
    setPanelOpen(true);
  }, []);

  // The view re-centres in the space the panel leaves (page.tsx 'db:layout').
  useEffect(() => {
    const t = window.setTimeout(() => window.dispatchEvent(new Event('db:layout')), 60);
    return () => window.clearTimeout(t);
  }, [showPanel]);

  // On a phone the Catalog sheet covers the model: close it once a piece is
  // picked, so it can be placed.
  const pickedItem = useEditor((s) => (s as unknown as { selectedItem?: { id?: string } | null }).selectedItem ?? null);
  useEffect(() => {
    if (phone && pickedItem) setPanelOpen(false);
  }, [phone, pickedItem]);

  const selectedIds = useViewer((s) => s.selection.selectedIds);
  const selectedId = selectedIds[0];
  const nodes = useScene((s) => s.nodes) as unknown as Record<string, AnyNode | undefined>;
  const selectedNodes = selectedIds.map((id) => nodes[id]).filter(Boolean) as AnyNode[];
  const selectedNode = selectedId ? nodes[selectedId] : null;
  const hasInspectableSelection = !!(
    selectedId &&
    selectedNode &&
    INSPECTABLE.has(selectedNode.type ?? '')
  );
  const hasEditableStudioSelection =
    selectedNodes.length > 0 &&
    (selectedNodes.every((n) => n.type === 'wall') ||
      selectedNodes.every((n) => n.type === 'slab') ||
      (selectedNodes.length === 1 && (selectedNodes[0]!.type === 'item' || selectedNodes[0]!.type === 'door')));

  useEffect(() => {
    const r = requestAnimationFrame(() => setEntered(true));
    // Ensure PRO starts in clean select mode (not build or move)
    useEditor.getState().setMode('select');
    useEditor.getState().setTool(null);
    useEditor.getState().setMovingNode(null);
    // Keep a level selected while editing (see ensureLevelSelected).
    const sel0 = useViewer.getState().selection;
    if (sel0.buildingId && sel0.levelId) lastLevel = { buildingId: sel0.buildingId, levelId: sel0.levelId };
    const unsubLevel = useViewer.subscribe((s, prev) => {
      const sel = s.selection;
      if (sel.buildingId && sel.levelId) {
        lastLevel = { buildingId: sel.buildingId, levelId: sel.levelId };
      } else if (prev.selection.levelId && !sel.levelId) {
        queueMicrotask(ensureLevelSelected);
      }
    });
    // Start from scratch: the first tool is ready to use.
    if (startTool) {
      armBuildTool(startTool);
      onStartToolUsed?.();
    }
    return () => {
      unsubLevel();
      cancelAnimationFrame(r);
      useEditor.getState().setMode('select');
      useEditor.getState().setTool(null);
      useEditor.getState().setMovingNode(null);
      try {
        const vs = useViewer.getState() as { setCameraDragging?: (d: boolean) => void; setInputDragging?: (d: boolean) => void };
        vs.setCameraDragging?.(false);
        vs.setInputDragging?.(false);
      } catch {
        /* viewer store unavailable */
      }
    };
  }, []);

  // Global Escape & Delete keyboard handling
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (usePlacementPickStore.getState().active) {
          usePlacementPickStore.getState().cancelPick();
          return;
        }
        if (document.querySelector('[role="dialog"]')) return;
        useViewer.getState().setSelection({ selectedIds: [] });
        useEditor.getState().setMode('select');
        useEditor.getState().setTool(null);
        useEditor.getState().setMovingNode(null);
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        // Only if not actively typing in an input / select / contentEditable
        const el = e.target as HTMLElement | null;
        const tag = el?.tagName?.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || el?.isContentEditable) return;

        const currentSelectedIds = useViewer.getState().selection.selectedIds;
        if (currentSelectedIds.length > 0) {
          e.preventDefault();
          for (const id of currentSelectedIds) {
            performSafeDelete(id);
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <div
      className={'pascal-pro-root pro-overlay' + (entered ? ' is-entered' : '') + (showPanel ? ' has-panel' : '')}
      data-pascal-pro-overlay
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 20 }}
    >
      {!showPanel && (
        <button
          type="button"
          className="pro-panel-toggle"
          style={{ pointerEvents: 'auto' }}
          onClick={() => setPanelOpen(true)}
          title="Show the Outliner and the Catalog"
        >
          <ListTree size={16} aria-hidden />
          <span>Outliner</span>
        </button>
      )}

      {/* LEFT — High-Fidelity Side Panel (Hierarchy + Item Catalog) */}
      {showPanel && (
      <div className="pro-overlay__left" style={{ pointerEvents: 'auto' }}>
        <div className="pro-panel-shell">
          <div className="pro-panel-header">
            <div className="pro-panel-tabs">
              <button
                className={'pro-tab-btn' + (activeTab === 'hierarchy' ? ' is-active' : '')}
                onClick={() => setActiveTab('hierarchy')}
                type="button"
              >
                📂 Outliner
              </button>
              <button
                className={'pro-tab-btn' + (activeTab === 'catalog' ? ' is-active' : '')}
                onClick={() => setActiveTab('catalog')}
                type="button"
              >
                📦 Catalog
              </button>
              <button
                type="button"
                className="pro-panel-close"
                onClick={() => setPanelOpen(false)}
                aria-label="Hide the panel"
                title="Hide the panel"
              >
                {phone ? <X size={16} /> : <PanelLeftClose size={16} />}
              </button>
            </div>
          </div>

          <div className="pro-panel-body">
            <ProPanelErrorBoundary fallback={() => <div className="p-4 text-xs text-amber-400">Outliner unavailable</div>}>
              {activeTab === 'hierarchy' ? (
                <HierarchyTab onFitSelection={onFitSelection} />
              ) : (
                <div className="pro-catalog-wrapper no-scrollbar">
                  <CatalogTab />
                </div>
              )}
            </ProPanelErrorBoundary>
          </div>
        </div>
      </div>
      )}

      {/* BOTTOM — Pascal's build tools, with a one-line how-to for the active one */}
      <div className="pro-overlay__dock">
        <BuildDock onFurniture={openCatalog} touch={touch} />
      </div>

      {/* TOP FLOATING CONTROLS — Level Switcher & Horizontal Action Toolbar */}
      <div className="pro-overlay__top-controls" style={{ pointerEvents: 'auto' }}>
        <FloatingLevelSelector />
      </div>

      <div className="pro-overlay__top-toolbar" style={{ pointerEvents: 'auto' }}>
        <ViewerToolbar
          onFitProject={onFitProject}
          onFitSelection={onFitSelection}
          onTopView={onTopView}
          onResetView={onResetView}
          onZoomIn={onZoomIn}
          onZoomOut={onZoomOut}
          onTurnLeft={onTurnLeft}
          onTurnRight={onTurnRight}
          viewMode={viewMode}
          proEnabled
          mode="pro"
          onToggleMode={onReturn}
          onInvalidate={onInvalidate}
          orientation="horizontal"
        />
      </div>

      {/* TOP-RIGHT — Wall/Model Studio Editor for editable elements, Compact Inspector otherwise */}
      {(hasEditableStudioSelection || hasInspectableSelection) && (
        <div
          className="pro-overlay__compact-properties"
          style={{
            position: 'absolute',
            top: '68px',
            right: '16px',
            pointerEvents: 'auto',
            zIndex: 25,
          }}
        >
          {hasEditableStudioSelection ? (
            <ProPanelErrorBoundary fallback={() => <SafeInspector />}>
              <SelectionPropertiesPanel
                embedded
                onZoomTo={onFitSelection}
                onInvalidate={onInvalidate}
              />
            </ProPanelErrorBoundary>
          ) : (
            <SafeInspector />
          )}
        </div>
      )}
    </div>
  );
}

