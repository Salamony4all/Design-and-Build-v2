// apps/design-build-editor/src/features/sculta/BoothEditStudio.tsx
// Interactive 2D Plan & Elevation Booth Editor (same interactive workflow as
// WallDesignCanvas): stretch overall booth dimensions, drag/stretch/delete
// individual parts, AND drag straight or curved control vertices directly on
// the 2D canvas — then recompile instantaneously in Sculta (0 AI credits!).

'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  Download,
  Loader2,
  Maximize2,
  Move,
  RotateCcw,
  Scissors,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { FabricationPartSpec, ScultaAssemblyMetadata } from 'design-build-export-services';
import {
  editBoothPartInScript,
  extractEditableBoothCurves,
  stretchBoothEnvelopeInScript,
  updateBoothCurvePoint,
  type EditableBoothCurve,
} from './booth-geometry-edit';
import { recompileScultaItemNode } from './compile-sculta-client';
import { recordBoothEditOnNode } from './booth-builder-client';
import { exportSelectedItem3D, type Item3DExportFormat } from './model-3d-export';

type ViewAxis = 'plan' | 'front';
type HandleId = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

interface Rect2D {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

interface DragState {
  kind: 'envelope' | 'part-move' | 'part-resize' | 'curve-point';
  handle?: HandleId;
  partName?: string;
  curveIndex?: number;
  pointIndex?: number;
  startClientX: number;
  startClientY: number;
  startRect?: Rect2D;
  startPoint?: [number, number] | [number, number, number];
}

function partRectForView(part: FabricationPartSpec, view: ViewAxis): Rect2D {
  const [minX, minY, minZ] = part.bboxMinMm;
  const [maxX, maxY, maxZ] = part.bboxMaxMm;
  if (view === 'plan') {
    return { x0: minX, x1: maxX, y0: minY, y1: maxY };
  }
  return { x0: minX, x1: maxX, y0: minZ, y1: maxZ };
}

function partColorHex(part: FabricationPartSpec): string {
  const name = `${part.name} ${part.materialCode}`.toLowerCase();
  if (/led|glow|cove|emissive|neon|light/.test(name)) return '#f59e0b';
  if (/wood|oak|walnut|slat|screen|timber/.test(name)) return '#9a6b3e';
  if (/olive|cactus|plant|foliage|tree|green/.test(name)) return '#4d7c4f';
  if (/glass/.test(name)) return '#7dd3fc';
  if (/plinth|floor|slab|carpet/.test(name)) return '#c7b8a3';
  if (/roof|canopy|ovh|oculus/.test(name)) return '#dfd5c6';
  return '#cfc2af';
}

export function BoothEditStudio({
  itemId,
  sculta,
  nodeName,
  onClose,
  onInvalidate,
}: {
  itemId: string;
  sculta: ScultaAssemblyMetadata;
  nodeName: string;
  onClose: () => void;
  onInvalidate?: () => void;
}) {
  const [view, setView] = useState<ViewAxis>('plan');
  const [script, setScript] = useState<string>(sculta.sourceScript);
  const [history, setHistory] = useState<Array<{ script: string; pendingEdits: string[] }>>([]);
  const [pendingEdits, setPendingEdits] = useState<string[]>([]);
  const [selectedPart, setSelectedPart] = useState<string | null>(null);
  const [pointMode, setPointMode] = useState(false);
  const [activeCurveIdx, setActiveCurveIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState<Item3DExportFormat | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Local interactive preview overrides before committing to Sculta recompile
  const [previewEnvScale, setPreviewEnvScale] = useState<[number, number, number]>([1, 1, 1]);
  const [previewPartDelta, setPreviewPartDelta] = useState<Record<string, { dx: number; dy: number; sx: number; sy: number }>>({});

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const parts = sculta.manifest.parts;
  const curves = useMemo(() => extractEditableBoothCurves(script), [script]);
  const activeCurve: EditableBoothCurve | undefined = curves[activeCurveIdx] ?? curves[0];

  // Overall bounds across all compiled parts
  const envBounds = useMemo(() => {
    let minX = -2500, maxX = 2500, minY = -2000, maxY = 2000, minZ = 0, maxZ = 3400;
    if (parts.length > 0) {
      minX = Math.min(...parts.map((p) => p.bboxMinMm[0]));
      maxX = Math.max(...parts.map((p) => p.bboxMaxMm[0]));
      minY = Math.min(...parts.map((p) => p.bboxMinMm[1]));
      maxY = Math.max(...parts.map((p) => p.bboxMaxMm[1]));
      minZ = Math.min(...parts.map((p) => p.bboxMinMm[2]));
      maxZ = Math.max(...parts.map((p) => p.bboxMaxMm[2]));
    }
    return { minX, maxX, minY, maxY, minZ, maxZ };
  }, [parts]);

  const envRect: Rect2D = useMemo(() => {
    if (view === 'plan') {
      return {
        x0: envBounds.minX * previewEnvScale[0],
        x1: envBounds.maxX * previewEnvScale[0],
        y0: envBounds.minY * previewEnvScale[1],
        y1: envBounds.maxY * previewEnvScale[1],
      };
    }
    return {
      x0: envBounds.minX * previewEnvScale[0],
      x1: envBounds.maxX * previewEnvScale[0],
      y0: envBounds.minZ * previewEnvScale[2],
      y1: envBounds.maxZ * previewEnvScale[2],
    };
  }, [envBounds, previewEnvScale, view]);

  const spanX = Math.max(1200, envBounds.maxX - envBounds.minX);
  const spanY = Math.max(1200, view === 'plan' ? envBounds.maxY - envBounds.minY : envBounds.maxZ - envBounds.minZ);
  const padMm = Math.max(600, Math.round(Math.max(spanX, spanY) * 0.22));
  const vbMinX = envBounds.minX - padMm;
  const vbW = spanX + padMm * 2;
  const vbH = spanY + padMm * 2;
  const vbMaxY = (view === 'plan' ? envBounds.maxY : envBounds.maxZ) + padMm;

  // Map CAD mm (x, y-up) -> SVG coords (sx, sy-down)
  const toSvgX = (xMm: number) => xMm;
  const toSvgY = (yMm: number) => vbMaxY - yMm;

  const clientToMmDelta = (dxPx: number, dyPx: number): [number, number] => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return [0, 0];
    const scaleX = vbW / rect.width;
    const scaleY = vbH / rect.height;
    const scale = Math.max(scaleX, scaleY);
    return [dxPx * scale, -dyPx * scale];
  };

  const pushScript = (nextScript: string, note: string, editSummary?: string) => {
    setHistory((h) => [...h.slice(-24), { script, pendingEdits }]);
    if (editSummary) {
      setPendingEdits((prev) => [...prev, editSummary]);
    }
    setScript(nextScript);
    setStatus(note);
    setError(null);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const [dxMm, dyMm] = clientToMmDelta(e.clientX - d.startClientX, e.clientY - d.startClientY);

    if (d.kind === 'envelope' && d.startRect && d.handle) {
      const baseW = Math.max(200, d.startRect.x1 - d.startRect.x0);
      const baseH = Math.max(200, d.startRect.y1 - d.startRect.y0);
      let sx = 1;
      let sy = 1;
      if (d.handle.includes('e')) sx = Math.max(0.35, Math.min(2.6, (baseW + dxMm * 2) / baseW));
      if (d.handle.includes('w')) sx = Math.max(0.35, Math.min(2.6, (baseW - dxMm * 2) / baseW));
      if (d.handle.includes('n')) sy = Math.max(0.35, Math.min(2.6, (baseH + dyMm * 2) / baseH));
      if (d.handle.includes('s')) sy = Math.max(0.35, Math.min(2.6, (baseH - dyMm * 2) / baseH));
      setPreviewEnvScale(view === 'plan' ? [sx, sy, 1] : [sx, 1, sy]);
      return;
    }

    if (d.kind === 'part-move' && d.partName) {
      setPreviewPartDelta((prev) => ({
        ...prev,
        [d.partName!]: { dx: dxMm, dy: dyMm, sx: 1, sy: 1 },
      }));
      return;
    }

    if (d.kind === 'part-resize' && d.partName && d.startRect && d.handle) {
      const baseW = Math.max(40, d.startRect.x1 - d.startRect.x0);
      const baseH = Math.max(40, d.startRect.y1 - d.startRect.y0);
      let sx = 1;
      let sy = 1;
      if (d.handle.includes('e')) sx = Math.max(0.25, Math.min(3.0, (baseW + dxMm * 2) / baseW));
      if (d.handle.includes('w')) sx = Math.max(0.25, Math.min(3.0, (baseW - dxMm * 2) / baseW));
      if (d.handle.includes('n')) sy = Math.max(0.25, Math.min(3.0, (baseH + dyMm * 2) / baseH));
      if (d.handle.includes('s')) sy = Math.max(0.25, Math.min(3.0, (baseH - dyMm * 2) / baseH));
      setPreviewPartDelta((prev) => ({
        ...prev,
        [d.partName!]: { dx: 0, dy: 0, sx, sy },
      }));
      return;
    }

    if (d.kind === 'curve-point' && d.startPoint && d.curveIndex !== undefined && d.pointIndex !== undefined) {
      const curve = curves[d.curveIndex];
      if (!curve) return;
      const nextPt: [number, number] | [number, number, number] =
        curve.kind === 'curve3d'
          ? view === 'plan'
            ? [d.startPoint[0] + dxMm, d.startPoint[1] + dyMm, (d.startPoint as [number, number, number])[2]]
            : [d.startPoint[0] + dxMm, d.startPoint[1], (d.startPoint as [number, number, number])[2] + dyMm]
          : [d.startPoint[0] + dxMm, d.startPoint[1] + dyMm];
      const nextScript = updateBoothCurvePoint(script, curve, d.pointIndex, nextPt);
      setScript(nextScript);
      setStatus(`Moved point #${d.pointIndex + 1} on ${curve.label} — click Apply to update 3D`);
    }
  };

  const handlePointerUp = () => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;

    if (d.kind === 'envelope') {
      const [sx, sy, sz] = previewEnvScale;
      setPreviewEnvScale([1, 1, 1]);
      if (Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01 || Math.abs(sz - 1) > 0.01) {
        const next = stretchBoothEnvelopeInScript(
          script,
          parts.map((p) => p.name),
          sx,
          sy,
          sz,
        );
        const editSummary = `Stretched booth (${Math.round(sx * 100)}% W · ${Math.round(sy * 100)}% D · ${Math.round(sz * 100)}% H)`;
        pushScript(next, `${editSummary} — click Apply`, editSummary);
      }
      return;
    }

    if ((d.kind === 'part-move' || d.kind === 'part-resize') && d.partName) {
      const delta = previewPartDelta[d.partName];
      setPreviewPartDelta({});
      const partObj = parts.find((p) => p.name === d.partName);
      if (!delta || !partObj) return;
      const cx = (partObj.bboxMinMm[0] + partObj.bboxMaxMm[0]) / 2;
      const cy = (partObj.bboxMinMm[1] + partObj.bboxMaxMm[1]) / 2;
      const cz = (partObj.bboxMinMm[2] + partObj.bboxMaxMm[2]) / 2;
      if (d.kind === 'part-move' && (Math.abs(delta.dx) > 4 || Math.abs(delta.dy) > 4)) {
        const moveMm: [number, number, number] =
          view === 'plan' ? [delta.dx, delta.dy, 0] : [delta.dx, 0, delta.dy];
        const next = editBoothPartInScript(script, d.partName, { moveMm });
        const editSummary = `Moved ${d.partName} (${Math.round(moveMm[0])}, ${Math.round(moveMm[1])}, ${Math.round(moveMm[2])} mm)`;
        pushScript(next, `${editSummary} — click Apply`, editSummary);
      } else if (d.kind === 'part-resize' && (Math.abs(delta.sx - 1) > 0.01 || Math.abs(delta.sy - 1) > 0.01)) {
        const scale: [number, number, number] =
          view === 'plan' ? [delta.sx, delta.sy, 1] : [delta.sx, 1, delta.sy];
        const next = editBoothPartInScript(script, d.partName, { scale, pivotMm: [cx, cy, cz] });
        const editSummary = `Stretched ${d.partName} (${Math.round(scale[0] * 100)}% × ${Math.round(scale[1] * 100)}% × ${Math.round(scale[2] * 100)}%)`;
        pushScript(next, `${editSummary} — click Apply`, editSummary);
      }
      return;
    }

    if (d.kind === 'curve-point' && d.curveIndex !== undefined && d.pointIndex !== undefined) {
      const curve = curves[d.curveIndex];
      if (curve) {
        const pt = curve.points[d.pointIndex];
        const ptLabel = pt ? `(${pt.map((n) => Math.round(n)).join(', ')} mm)` : '';
        setPendingEdits((prev) => [...prev, `Adjusted point #${d.pointIndex! + 1} on ${curve.label} ${ptLabel}`.trim()]);
      }
    }
  };

  async function applyChangesTo3D() {
    setBusy(true);
    setError(null);
    setStatus('Recompiling edited booth in Sculta v0.4.6 (0 AI credits)…');
    try {
      const res = await recompileScultaItemNode(itemId, {
        script,
        onInvalidate,
      });
      if (!res) throw new Error('Booth node is no longer available.');
      const editsToRecord = pendingEdits.length > 0 ? [...pendingEdits] : ['Updated booth 3D geometry'];
      recordBoothEditOnNode(
        itemId,
        {
          kind: 'geometry-edit',
          summary:
            editsToRecord.length === 1
              ? editsToRecord[0]!
              : `Applied ${editsToRecord.length} geometry edits (${editsToRecord[0]})`,
          details: editsToRecord,
          partCount: res.manifest.parts.length,
          clashCount: res.manifest.clashCount,
        },
        { previewPngBase64: res.previewPngBase64 ?? null },
      );
      setPendingEdits([]);
      setStatus(`Updated in 3D (${res.manifest.parts.length} parts · ${res.manifest.clashCount === 0 ? '0 clash' : `${res.manifest.clashCount} overlap`})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Recompile failed — click Undo to revert last edit.');
      setStatus(null);
    } finally {
      setBusy(false);
    }
  }

  async function handleExport(fmt: Item3DExportFormat) {
    setExportBusy(fmt);
    setError(null);
    try {
      const res = await exportSelectedItem3D(itemId, fmt);
      setStatus(`Exported ${res.filename}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Export ${fmt.toUpperCase()} failed.`);
    } finally {
      setExportBusy(null);
    }
  }

  const handleSize = Math.max(48, Math.round(vbW * 0.018));
  const selectedPartObj = selectedPart ? parts.find((p) => p.name === selectedPart) : undefined;
  const activeHandles: Array<{ id: HandleId; x: number; y: number; cursor: string }> = (() => {
    const r = selectedPartObj ? partRectForView(selectedPartObj, view) : envRect;
    const mx = (r.x0 + r.x1) / 2;
    const my = (r.y0 + r.y1) / 2;
    return [
      { id: 'nw', x: r.x0, y: r.y1, cursor: 'nwse-resize' },
      { id: 'n', x: mx, y: r.y1, cursor: 'ns-resize' },
      { id: 'ne', x: r.x1, y: r.y1, cursor: 'nesw-resize' },
      { id: 'e', x: r.x1, y: my, cursor: 'ew-resize' },
      { id: 'se', x: r.x1, y: r.y0, cursor: 'nwse-resize' },
      { id: 's', x: mx, y: r.y0, cursor: 'ns-resize' },
      { id: 'sw', x: r.x0, y: r.y0, cursor: 'nesw-resize' },
      { id: 'w', x: r.x0, y: my, cursor: 'ew-resize' },
    ];
  })();

  const liveW = Math.round((envBounds.maxX - envBounds.minX) * previewEnvScale[0]);
  const liveD = Math.round((envBounds.maxY - envBounds.minY) * previewEnvScale[1]);
  const liveH = Math.round((envBounds.maxZ - envBounds.minZ) * previewEnvScale[2]);

  return (
    <section
      className="db-feature-expanded"
      aria-label="Interactive Booth Geometry Editor"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: '#0f172a', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <Maximize2 size={13} /> Edit Booth Geometry · {nodeName}
        </div>
        <button type="button" className="db-icon-btn" onClick={onClose} aria-label="Close Booth Editor">
          <X size={15} />
        </button>
      </div>

      {/* View & Edit Mode Toolbar */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
        <button
          type="button"
          className={`db-wall-chip ${view === 'plan' ? 'on' : ''}`}
          onClick={() => setView('plan')}
        >
          Top Plan (W×D)
        </button>
        <button
          type="button"
          className={`db-wall-chip ${view === 'front' ? 'on' : ''}`}
          onClick={() => setView('front')}
        >
          Front Elevation (W×H)
        </button>
        <button
          type="button"
          className={`db-wall-chip ${!pointMode ? 'on' : ''}`}
          onClick={() => setPointMode(false)}
          title="Select & stretch whole booth or individual parts"
        >
          <Move size={11} /> Stretch / Move
        </button>
        <button
          type="button"
          className={`db-wall-chip ${pointMode ? 'on' : ''}`}
          disabled={curves.length === 0}
          onClick={() => {
            setPointMode(true);
            setSelectedPart(null);
          }}
          title={curves.length ? `Drag ${curves.length} straight/curved control polygon(s)` : 'No explicit vertex arrays in this script'}
        >
          <Scissors size={11} /> Edit Points ({curves.length})
        </button>
        {history.length > 0 && (
          <button
            type="button"
            className="db-wall-chip"
            disabled={busy}
            onClick={() => {
              const prev = history[history.length - 1]!;
              setHistory((h) => h.slice(0, -1));
              setScript(prev.script);
              setPendingEdits(prev.pendingEdits);
              setStatus('Undid last geometry change.');
            }}
          >
            <Undo2 size={11} /> Undo
          </button>
        )}
      </div>

      {pointMode && curves.length > 0 && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11 }}>
          <span style={{ color: '#475569', fontWeight: 600 }}>Curve / Outline:</span>
          <select
            value={activeCurveIdx}
            onChange={(e) => setActiveCurveIdx(Number(e.target.value))}
            style={{ flex: 1, fontSize: 11, padding: '3px 6px', borderRadius: 6, border: '1px solid #cbd5e1' }}
          >
            {curves.map((c, idx) => (
              <option key={c.id} value={idx}>
                {c.label} · {c.points.length} pts ({c.kind === 'curve3d' ? '3D curve' : '2D outline'})
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Interactive 2D Millimeter SVG Canvas */}
      <div
        style={{
          border: '1px solid #cbd5e1',
          borderRadius: 10,
          background: '#f8fafc',
          overflow: 'hidden',
          position: 'relative',
        }}
      >
        <svg
          ref={svgRef}
          viewBox={`${vbMinX} 0 ${vbW} ${vbH}`}
          style={{ width: '100%', height: 290, display: 'block', touchAction: 'none', userSelect: 'none' }}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) setSelectedPart(null);
          }}
        >
          {/* Subtle millimeter reference grid */}
          <rect x={vbMinX} y={0} width={vbW} height={vbH} fill="#f8fafc" />
          <line
            x1={toSvgX(0)}
            y1={0}
            x2={toSvgX(0)}
            y2={vbH}
            stroke="#cbd5e1"
            strokeDasharray="60 60"
            strokeWidth={Math.max(8, vbW * 0.002)}
          />
          {view === 'front' && (
            <line
              x1={vbMinX}
              y1={toSvgY(0)}
              x2={vbMinX + vbW}
              y2={toSvgY(0)}
              stroke="#64748b"
              strokeWidth={Math.max(12, vbW * 0.003)}
            />
          )}

          {/* Outer Envelope Outline */}
          <rect
            x={toSvgX(envRect.x0)}
            y={toSvgY(envRect.y1)}
            width={Math.max(10, envRect.x1 - envRect.x0)}
            height={Math.max(10, envRect.y1 - envRect.y0)}
            fill="rgba(37, 99, 235, 0.03)"
            stroke="#2563eb"
            strokeDasharray="80 50"
            strokeWidth={Math.max(12, vbW * 0.003)}
            pointerEvents="none"
          />

          {/* Individual Booth Parts */}
          {parts.map((pt) => {
            const rawR = partRectForView(pt, view);
            const delta = previewPartDelta[pt.name];
            const cx = (rawR.x0 + rawR.x1) / 2;
            const cy = (rawR.y0 + rawR.y1) / 2;
            const hw = ((rawR.x1 - rawR.x0) / 2) * (delta?.sx ?? 1);
            const hh = ((rawR.y1 - rawR.y0) / 2) * (delta?.sy ?? 1);
            const r: Rect2D = {
              x0: (cx - hw + (delta?.dx ?? 0)) * previewEnvScale[0],
              x1: (cx + hw + (delta?.dx ?? 0)) * previewEnvScale[0],
              y0: (cy - hh + (delta?.dy ?? 0)) * (view === 'plan' ? previewEnvScale[1] : previewEnvScale[2]),
              y1: (cy + hh + (delta?.dy ?? 0)) * (view === 'plan' ? previewEnvScale[1] : previewEnvScale[2]),
            };
            const isSel = selectedPart === pt.name;
            return (
              <g
                key={pt.partTag}
                style={{ cursor: pointMode ? 'default' : 'grab' }}
                onPointerDown={(e) => {
                  if (pointMode) return;
                  e.stopPropagation();
                  (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                  setSelectedPart(pt.name);
                  dragRef.current = {
                    kind: 'part-move',
                    partName: pt.name,
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    startRect: rawR,
                  };
                }}
              >
                <rect
                  x={toSvgX(r.x0)}
                  y={toSvgY(r.y1)}
                  width={Math.max(20, r.x1 - r.x0)}
                  height={Math.max(20, r.y1 - r.y0)}
                  fill={partColorHex(pt)}
                  fillOpacity={isSel ? 0.88 : 0.58}
                  stroke={isSel ? '#1d4ed8' : '#334155'}
                  strokeWidth={Math.max(isSel ? 22 : 10, vbW * (isSel ? 0.005 : 0.002))}
                >
                  <title>{`${pt.name} (${Math.round(pt.bboxMaxMm[0] - pt.bboxMinMm[0])}×${Math.round(pt.bboxMaxMm[1] - pt.bboxMinMm[1])}×${Math.round(pt.bboxMaxMm[2] - pt.bboxMinMm[2])} mm)`}</title>
                </rect>
              </g>
            );
          })}

          {/* Stretch / Resize Handles (Envelope or Selected Part) */}
          {!pointMode &&
            activeHandles.map((h) => (
              <rect
                key={h.id}
                x={toSvgX(h.x) - handleSize / 2}
                y={toSvgY(h.y) - handleSize / 2}
                width={handleSize}
                height={handleSize}
                rx={handleSize * 0.2}
                fill={selectedPartObj ? '#2563eb' : '#0f766e'}
                stroke="#ffffff"
                strokeWidth={handleSize * 0.16}
                style={{ cursor: h.cursor }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                  dragRef.current = {
                    kind: selectedPartObj ? 'part-resize' : 'envelope',
                    handle: h.id,
                    partName: selectedPartObj?.name,
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    startRect: selectedPartObj ? partRectForView(selectedPartObj, view) : envRect,
                  };
                }}
              />
            ))}

          {/* Direct Straight / Curved Control Point Handles (Point Edit Mode) */}
          {pointMode && activeCurve && (
            <g>
              <polyline
                fill={activeCurve.kind === 'polygon2d' ? 'rgba(37, 99, 235, 0.14)' : 'none'}
                stroke="#2563eb"
                strokeWidth={Math.max(18, vbW * 0.004)}
                points={activeCurve.points
                  .map((pt) => {
                    const px = pt[0];
                    const py =
                      activeCurve.kind === 'curve3d'
                        ? view === 'plan'
                          ? pt[1]
                          : (pt as [number, number, number])[2]
                        : pt[1];
                    return `${toSvgX(px)},${toSvgY(py)}`;
                  })
                  .join(' ')}
              />
              {activeCurve.points.map((pt, idx) => {
                const px = pt[0];
                const py =
                  activeCurve.kind === 'curve3d'
                    ? view === 'plan'
                      ? pt[1]
                      : (pt as [number, number, number])[2]
                    : pt[1];
                return (
                  <circle
                    key={idx}
                    cx={toSvgX(px)}
                    cy={toSvgY(py)}
                    r={handleSize * 0.65}
                    fill="#ffffff"
                    stroke="#1d4ed8"
                    strokeWidth={handleSize * 0.22}
                    style={{ cursor: 'move' }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                      setHistory((h) => [...h.slice(-24), { script, pendingEdits }]);
                      dragRef.current = {
                        kind: 'curve-point',
                        curveIndex: curves.indexOf(activeCurve),
                        pointIndex: idx,
                        startClientX: e.clientX,
                        startClientY: e.clientY,
                        startPoint: [...pt] as [number, number] | [number, number, number],
                      };
                    }}
                  >
                    <title>{`Point #${idx + 1} (${Math.round(px)}, ${Math.round(py)} mm) — drag to reshape`}</title>
                  </circle>
                );
              })}
            </g>
          )}
        </svg>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '5px 8px',
            fontSize: 10,
            color: '#475569',
            borderTop: '1px solid #e2e8f0',
            background: '#ffffff',
          }}
        >
          <span>
            {liveW} × {liveD} × {liveH} mm · {selectedPartObj ? `Selected: ${selectedPartObj.name}` : 'Drag teal handles to stretch booth or click a part'}
          </span>
          {selectedPartObj && (
            <button
              type="button"
              className="db-wall-chip"
              disabled={busy}
              style={{ color: '#b91c1c', borderColor: 'rgba(185,28,28,0.3)', padding: '2px 6px' }}
              onClick={() => {
                const next = editBoothPartInScript(script, selectedPartObj.name, { deletePart: true });
                const editSummary = `Deleted part ${selectedPartObj.name}`;
                pushScript(next, `${editSummary} — click Apply`, editSummary);
                setSelectedPart(null);
              }}
            >
              <Trash2 size={10} /> Delete Part
            </button>
          )}
        </div>
      </div>

      {error && (
        <div style={{ fontSize: 10.5, color: '#b91c1c', background: 'rgba(220,38,38,0.08)', padding: '6px 8px', borderRadius: 6 }}>
          {error}
        </div>
      )}
      {status && !error && (
        <div style={{ fontSize: 10.5, color: '#0f766e', background: 'rgba(15,118,110,0.08)', padding: '5px 8px', borderRadius: 6 }}>
          {status}
        </div>
      )}

      {/* Apply + Direct 3D File Exports */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <button
          type="button"
          className="db-wall-btn"
          disabled={busy || script === sculta.sourceScript}
          onClick={() => void applyChangesTo3D()}
          style={{ flex: 1, justifyContent: 'center', padding: '7px 10px' }}
        >
          {busy ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
          {busy ? 'Recompiling…' : 'Apply Edits to 3D (Free)'}
        </button>
        {(['glb', 'step', 'obj', 'stl'] as const).map((fmt) => (
          <button
            key={fmt}
            type="button"
            className="db-wall-chip"
            disabled={busy || exportBusy !== null}
            onClick={() => void handleExport(fmt)}
            title={`Download this 3D booth as .${fmt.toUpperCase()}`}
          >
            {exportBusy === fmt ? <Loader2 size={10} className="animate-spin" /> : <Download size={10} />}
            .{fmt.toUpperCase()}
          </button>
        ))}
      </div>
    </section>
  );
}
