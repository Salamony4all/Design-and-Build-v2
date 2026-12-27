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
import type { ScultaAssemblyMetadata } from 'design-build-export-services';
import {
  boothPartTransform,
  extractEditableBoothCurves,
  previewBoothTransform,
  resolveBoothEditParts,
  tryEditBoothPartInScript,
  tryStretchBoothEnvelopeInScript,
  updateBoothCurvePoint,
  type EditableBoothCurve,
  type EditableBoothPart,
  type PartTransform,
} from './booth-geometry-edit';
import { hasExternalMeshLoad, isDeformedMeshOnlySculta, resolveScultaSourceAssets } from './geometry-revision';
import { recompileScultaItemNode, type PascalReplacement } from './compile-sculta-client';
import { rebuildSolid, solidTypes, wallTypes, type NativeWall, type SolidKind } from './booth-rebuild';
import { COMMERCIAL_GLB_BY_SLUG } from '../furniture/commercial-glb-catalog';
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

function partRectForView(part: EditableBoothPart, view: ViewAxis): Rect2D {
  const [minX, minY, minZ] = part.bboxMinMm;
  const [maxX, maxY, maxZ] = part.bboxMaxMm;
  if (view === 'plan') {
    return { x0: minX, x1: maxX, y0: minY, y1: maxY };
  }
  return { x0: minX, x1: maxX, y0: minZ, y1: maxZ };
}

function partColorHex(part: EditableBoothPart): string {
  const name = `${part.instanceId} ${part.materialCode}`.toLowerCase();
  if (/led|glow|cove|emissive|neon|light/.test(name)) return '#f59e0b';
  if (/wood|oak|walnut|slat|screen|timber/.test(name)) return '#9a6b3e';
  if (/olive|cactus|plant|foliage|tree|green/.test(name)) return '#4d7c4f';
  if (/glass/.test(name)) return '#7dd3fc';
  if (/plinth|floor|slab|carpet/.test(name)) return '#c7b8a3';
  if (/roof|canopy|ovh|oculus/.test(name)) return '#dfd5c6';
  return '#cfc2af';
}

function RebuildControls({ part, busy, canConvert, convert, rebuild }: {
  part: EditableBoothPart;
  busy: boolean;
  canConvert: boolean;
  convert: (target: PascalReplacement['target']) => void;
  rebuild: (kind: SolidKind, thickness: number, rise: number, count: number) => void;
}) {
  const depth = Math.floor(Math.min(part.bboxMaxMm[0]-part.bboxMinMm[0],part.bboxMaxMm[1]-part.bboxMinMm[1]));
  const [choice,setChoice] = useState('cad/wall');
  const [thickness,setThickness] = useState(Math.min(depth,100));
  const [rise,setRise] = useState(Math.floor(depth/2));
  const [count,setCount] = useState(6);
  const [yaw,setYaw] = useState(0);
  const [mode,kind] = choice.split('/') as [string,string];
  const arc = kind === 'arc' || kind === 'curvedGlass';
  const repeated = kind === 'panels' || kind === 'fins';
  const catalog = mode === 'item';
  function numberField(title:string, value:number, change:(n:number)=>void) {
    return <label>{title} <input type="number" style={{width:66}} value={value} onChange={e=>change(Number(e.target.value))}/></label>;
  }
  return <details style={{fontSize:11,padding:6,background:'#f1f5f9',borderRadius:6}}>
    <summary style={{cursor:'pointer',fontWeight:600}}>Rebuild selected component</summary>
    <fieldset disabled={busy} style={{display:'flex',alignItems:'center',flexWrap:'wrap',gap:6,border:0,padding:4}}>
      <select aria-label="Rebuild method" style={{maxWidth:'100%'}} value={choice} onChange={e=>{
        setChoice(e.target.value);
        const type=e.target.value.split('/')[1]!;
        setThickness(Math.max(1,Math.min(/glass/i.test(type)?12:100,Math.floor(depth/3))));
      }}>
        <optgroup label="Sculta solids">{Object.entries(solidTypes).map(([id,name])=><option key={id} value={'cad/'+id}>{name}</option>)}</optgroup>
        <optgroup label="Pascal level walls">{Object.entries(wallTypes).map(([id,name])=><option key={id} value={'native/'+id}>Pascal · {name}</option>)}</optgroup>
        <optgroup label="Pascal catalog">{Array.from(COMMERCIAL_GLB_BY_SLUG.values()).sort((a,b)=>a.name.localeCompare(b.name)).map(e=><option key={e.slug} value={'item/'+e.slug}>{e.name}</option>)}</optgroup>
      </select>
      {catalog ? numberField('Turn °',yaw,setYaw) : repeated ? numberField('Pieces',count,setCount)
        : kind !== 'counter' && numberField(kind==='frame'?'Frame mm':'Thickness mm',thickness,setThickness)}
      {arc && numberField('Bend ±mm',rise,setRise)}
      {mode === 'cad' ? <>
        <span>Uses the selected bounds. Review the plan before applying.</span>
        <button type="button" className="db-wall-chip" onClick={()=>rebuild(kind as SolidKind,thickness,rise,count)}>Preview rebuild</button>
      </> : <>
        <span>{canConvert ? 'Replaces this part with a separate scene node. Export it with the scene. This clears the booth edit undo list.' : 'Apply pending edits first and keep at least one part in the booth.'}</span>
        <button type="button" className="db-wall-chip" disabled={!canConvert}
          onClick={()=>convert(catalog ? {slug:kind,yawDeg:yaw} : {wall:kind as NativeWall,thickness,rise})}>Replace in 3D</button>
      </>}
    </fieldset>
  </details>;
}

function PartDimensions({ part, busy, onChange }: {
  part: EditableBoothPart;
  busy: boolean;
  onChange: (transform: PartTransform) => void;
}) {
  const field = (name: string, label: string, initial: number, min?: number) => (
    <label key={name} style={{ display: 'grid', gap: 2, minWidth: 0 }}>
      {label}
      <input
        name={name} type="number" required min={min} step="any" defaultValue={initial}
        style={{ width: '100%', minWidth: 0, boxSizing: 'border-box', padding: '4px 5px', fontSize: 11, border: '1px solid #cbd5e1', borderRadius: 5 }}
      />
    </label>
  );
  return (
    <form
      aria-label="Selected part dimensions and offsets"
      onSubmit={e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const value = (name: string) => Number(data.get(name));
        onChange(boothPartTransform(
          part,
          [value('width'), value('depth'), value('height')],
          [value('dx'), value('dy'), value('dz')],
          value('angle'),
        ));
      }}
    >
      <fieldset disabled={busy} style={{ margin: 0, padding: 7, border: '1px solid #dbe3eb', borderRadius: 7, color: '#475569', fontSize: 10.5 }}>
        <legend>Part size and offsets in mm</legend>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,minmax(0,1fr))', gap: 6 }}>
          {(['width', 'depth', 'height'] as const).map((name, i) => field(
            name, ['Width', 'Depth', 'Height'][i]!,
            Math.round((part.bboxMaxMm[i]! - part.bboxMinMm[i]!) * 10) / 10, 0.1,
          ))}
          {field('dx', 'Move X', 0)}
          {field('dy', 'Move Y', 0)}
          {field('dz', 'Move Z', 0)}
          {field('angle', 'Turn (°)', 0)}
          <button type="submit" className="db-wall-chip" style={{ gridColumn: 'span 2', alignSelf: 'end', justifyContent: 'center' }}>
            Update part preview
          </button>
        </div>
      </fieldset>
    </form>
  );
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
  const baseScript = useRef(sculta.sourceScript);
  const activeItem = useRef<string | null>(itemId);
  React.useEffect(() => {
    activeItem.current = itemId;
    return () => { activeItem.current = null; };
  }, [itemId]);
  const [parts, setParts] = useState(() => resolveBoothEditParts(sculta.manifest));
  const [history, setHistory] = useState<Array<{ script: string; pendingEdits: string[]; parts: EditableBoothPart[] }>>([]);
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

  const meshOnlyDeformed = useMemo(() => isDeformedMeshOnlySculta(sculta), [sculta]);
  const hasLoadedMeshAssets = useMemo(() => hasExternalMeshLoad(sculta.sourceScript), [sculta.sourceScript]);
  const missingSourceAssets = useMemo(
    () => hasLoadedMeshAssets && !resolveScultaSourceAssets(sculta.sourceScript, sculta.sourceAssets),
    [hasLoadedMeshAssets, sculta.sourceScript, sculta.sourceAssets],
  );
  const hasMeshOverrideOnly = useMemo(
    () => Boolean(sculta.meshOverrideHash) && !hasLoadedMeshAssets,
    [sculta.meshOverrideHash, hasLoadedMeshAssets],
  );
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

  const pushScript = (nextScript: string, editSummary: string, nextParts: EditableBoothPart[]) => {
    setHistory((h) => [...h.slice(-24), { script, pendingEdits, parts }]);
    setPendingEdits((prev) => [...prev, editSummary]);
    setParts(nextParts);
    setScript(nextScript);
    setStatus(`${editSummary} — click Apply`);
    setError(null);
  };

  const transformPart = (part: EditableBoothPart, op: PartTransform) => {
    const res = tryEditBoothPartInScript(script, part.scriptTarget, op);
    if (!res.ok) {
      setError(res.error ?? 'Could not transform this part.');
      return;
    }
    const next = previewBoothTransform(part, op);
    const size = next.bboxMaxMm.map((n, i) => Math.round(n - next.bboxMinMm[i]!));
    const edit = [
      `Updated ${part.instanceId}`,
      op.scale?.some(n => n !== 1) ? `${size.join(' × ')} mm` : '',
      op.moveMm?.some(n => n !== 0) ? `moved (${op.moveMm.join(', ')}) mm` : '',
      op.rotateDeg ? `turned ${op.rotateDeg}°` : '',
    ].filter(Boolean).join(' · ');
    pushScript(res.script, edit, parts.map(p => p === part ? next : p));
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
        const res = tryStretchBoothEnvelopeInScript(
          script,
          parts.map((p) => p.scriptTarget),
          sx,
          sy,
          sz,
        );
        if (!res.ok) {
          setError(res.error ?? 'Could not stretch booth parts in script.');
          return;
        }
        const editSummary = `Stretched booth (${Math.round(sx * 100)}% W · ${Math.round(sy * 100)}% D · ${Math.round(sz * 100)}% H)`;
        pushScript(res.script, editSummary, parts.map(p => previewBoothTransform(p, { scale: [sx, sy, sz] })));
      }
      return;
    }

    if ((d.kind === 'part-move' || d.kind === 'part-resize') && d.partName) {
      const delta = previewPartDelta[d.partName];
      setPreviewPartDelta({});
      const partObj = parts.find((p) => p.instanceId === d.partName);
      if (!delta || !partObj) return;
      const cx = (partObj.bboxMinMm[0] + partObj.bboxMaxMm[0]) / 2;
      const cy = (partObj.bboxMinMm[1] + partObj.bboxMaxMm[1]) / 2;
      const cz = (partObj.bboxMinMm[2] + partObj.bboxMaxMm[2]) / 2;
      if (d.kind === 'part-move' && (Math.abs(delta.dx) > 4 || Math.abs(delta.dy) > 4)) {
        const moveMm: [number, number, number] =
          view === 'plan' ? [delta.dx, delta.dy, 0] : [delta.dx, 0, delta.dy];
        transformPart(partObj, { moveMm });
      } else if (d.kind === 'part-resize' && (Math.abs(delta.sx - 1) > 0.01 || Math.abs(delta.sy - 1) > 0.01)) {
        const scale: [number, number, number] =
          view === 'plan' ? [delta.sx, delta.sy, 1] : [delta.sx, 1, delta.sy];
        transformPart(partObj, { scale, pivotMm: [cx, cy, cz] });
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

  async function applyChangesTo3D(replacement?: PascalReplacement) {
    if (baseScript.current !== sculta.sourceScript) {
      setError('This booth changed while you were editing. Reopen the booth editor to use the latest geometry.');
      return;
    }
    setBusy(true);
    setError(null);
    setStatus('Recompiling edited booth in Sculta v0.4.6 (0 AI credits)…');
    try {
      const removal = replacement && tryEditBoothPartInScript(script,replacement.part.scriptTarget,{deletePart:true});
      if (removal && !removal.ok) throw Error(removal.error);
      const res = await recompileScultaItemNode(itemId, {
        script: removal ? removal.script : script,
        replacement,
        isCurrent: () => activeItem.current === itemId,
        onInvalidate,
      });
      if (!res) throw new Error('Booth node is no longer available.');
      const partCount = res.manifest.instances?.length ?? res.manifest.parts.reduce((sum, p) => sum + p.qty, 0);
      const editsToRecord = replacement
        ? ['Converted '+replacement.part.instanceId+' to a separate Pascal '+('wall' in replacement.target ? wallTypes[replacement.target.wall] : replacement.target.slug)]
        : pendingEdits.length > 0 ? [...pendingEdits] : ['Updated booth 3D geometry'];
      recordBoothEditOnNode(
        itemId,
        {
          kind: 'geometry-edit',
          summary:
            editsToRecord.length === 1
              ? editsToRecord[0]!
              : `Applied ${editsToRecord.length} geometry edits (${editsToRecord[0]})`,
          details: editsToRecord,
          partCount,
          clashCount: res.manifest.clashCount,
        },
        { previewPngBase64: res.previewPngBase64 ?? null },
      );
      baseScript.current = res.script;
      setScript(res.script);
      setParts(resolveBoothEditParts(res.manifest));
      if (replacement) {
        setHistory([]);
        setSelectedPart(null);
      }
      setPendingEdits([]);
      setStatus(`${replacement ? 'Created a separate Pascal node. ' : ''}Updated in 3D (${partCount} parts · ${res.manifest.clashCount} clashes · ${res.manifest.warnings.length} warnings)`);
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
  const selectedPartObj = selectedPart ? parts.find((p) => p.instanceId === selectedPart) : undefined;
  const deck = parts.find(p => p.scriptTarget === 'floor_top')?.bboxMaxMm[2];
  // Keep an overlapping rib selectable from the menu and bring it forward for dragging.
  const drawParts = selectedPartObj ? [...parts.filter(p => p !== selectedPartObj), selectedPartObj] : parts;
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

      {hasLoadedMeshAssets && (
        <div
          role="note"
          style={{
            fontSize: 10.5,
            color: '#92400e',
            background: 'rgba(245,158,11,0.12)',
            border: '1px solid rgba(245,158,11,0.35)',
            borderRadius: 7,
            padding: '6px 8px',
            lineHeight: 1.35,
          }}
        >
          {missingSourceAssets
            ? 'This older booth has no original mesh inputs. Rebuild it from the photo to enable part editing.'
            : 'Move, size or turn each part independently. Edit Points changes explicit CAD outlines. Apply rebuilds the model from the original meshes.'}
          {' '}Export as <strong>GLB, OBJ or STL</strong>.
        </div>
      )}
      {hasMeshOverrideOnly && (
        <div
          role="note"
          style={{
            fontSize: 10.5,
            color: '#1e40af',
            background: 'rgba(59,130,246,0.10)',
            border: '1px solid rgba(59,130,246,0.28)',
            borderRadius: 7,
            padding: '6px 8px',
            lineHeight: 1.35,
          }}
        >
          This model displays an overridden photo-textured or decal-skinned mesh. Applying edits recompiles the underlying parametric B-Rep without the photo skin or decals.
        </div>
      )}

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
          disabled={busy || missingSourceAssets || curves.length === 0}
          onClick={() => {
            setPointMode(true);
            setSelectedPart(null);
          }}
          title={
            missingSourceAssets
              ? 'This booth is missing the original mesh inputs'
              : curves.length
                ? `Drag ${curves.length} straight/curved control polygon(s)`
                : 'No explicit vertex arrays in this script'
          }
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
              setParts(prev.parts);
              setSelectedPart(null);
              setError(null);
              const restored = prev.script === baseScript.current;
              setPendingEdits(restored ? [] : prev.pendingEdits.length ? prev.pendingEdits : ['Reverted previous geometry']);
              setStatus(restored ? 'Restored the applied geometry.' : 'Undid the last change. Click Apply to update 3D.');
            }}
          >
            <Undo2 size={11} /> Undo
          </button>
        )}
      </div>

      {!pointMode && (
        <select
          aria-label="Select physical booth part"
          value={selectedPartObj?.instanceId ?? ''}
          disabled={busy}
          onChange={e => { setSelectedPart(e.target.value || null); setError(null); }}
          style={{ fontSize: 11, padding: '4px 6px', borderRadius: 6, border: '1px solid #cbd5e1' }}
        >
          <option value="">Whole booth · {parts.length} parts</option>
          {parts.map(part => (
            <option key={part.instanceId} value={part.instanceId}>
              {part.partTag} · {part.instanceId}{part.supported === false ? ' · Unsupported' : ''}
              {!part.scriptTarget ? ' · Shared target' : ''}
            </option>
          ))}
        </select>
      )}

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
          style={{ width: '100%', height: 290, display: 'block', touchAction: 'none', userSelect: 'none', pointerEvents: busy ? 'none' : 'auto' }}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) setSelectedPart(null);
          }}
        >
          {/* Subtle millimeter reference grid */}
          <rect x={vbMinX} y={0} width={vbW} height={vbH} fill="#f8fafc" pointerEvents="none" />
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

          {/* Individual Booth Parts (physical unmerged instances) */}
          {drawParts.map((pt) => {
            const rawR = partRectForView(pt, view);
            const delta = previewPartDelta[pt.instanceId];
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
            const isSel = selectedPart === pt.instanceId;
            return (
              <g
                key={pt.instanceId}
                style={{ cursor: pointMode ? 'default' : missingSourceAssets || !pt.scriptTarget ? 'pointer' : 'grab' }}
                onPointerDown={(e) => {
                  if (pointMode) return;
                  e.stopPropagation();
                  setSelectedPart(pt.instanceId);
                  if (missingSourceAssets || !pt.scriptTarget) return;
                  svgRef.current?.setPointerCapture?.(e.pointerId);
                  dragRef.current = {
                    kind: 'part-move',
                    partName: pt.instanceId,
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
                  stroke={isSel ? '#1d4ed8' : pt.supported === false ? '#d97706' : '#334155'}
                  strokeDasharray={pt.supported === false ? '60 40' : undefined}
                  strokeWidth={Math.max(isSel ? 22 : 10, vbW * (isSel ? 0.005 : 0.002))}
                >
                  <title>{`${pt.instanceId} [${pt.partTag}] (${Math.round(pt.bboxMaxMm[0] - pt.bboxMinMm[0])}×${Math.round(pt.bboxMaxMm[1] - pt.bboxMinMm[1])}×${Math.round(pt.bboxMaxMm[2] - pt.bboxMinMm[2])} mm)${pt.supported === false ? ' — UNSUPPORTED / FLOATING' : ''}`}</title>
                </rect>
              </g>
            );
          })}

          {/* Stretch / Resize Handles (Envelope or Selected Part) */}
          {!pointMode &&
            !missingSourceAssets &&
            (!selectedPartObj || selectedPartObj.scriptTarget) &&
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
                    partName: selectedPartObj?.instanceId,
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
                      setHistory((h) => [...h.slice(-24), { script, pendingEdits, parts }]);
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
            {liveW} × {liveD} × {liveH} mm ·{' '}
            {selectedPartObj
              ? `Selected ${selectedPartObj.instanceId}${selectedPartObj.supported === false ? ' (Unsupported)' : ''}`
              : missingSourceAssets
                ? 'Select a part to inspect its dimensions'
                : 'Drag teal handles to stretch booth or click a part'}
          </span>
          {selectedPartObj && (
            <button
              type="button"
              className="db-wall-chip"
              disabled={busy || missingSourceAssets || !selectedPartObj.scriptTarget || parts.length < 2}
              title={
                missingSourceAssets
                  ? 'This booth is missing the original mesh inputs'
                  : parts.length < 2
                    ? 'Remove the booth from the scene to delete its last part'
                    : 'Delete this part'
              }
              style={{ color: '#b91c1c', borderColor: 'rgba(185,28,28,0.3)', padding: '2px 6px' }}
              onClick={() => {
                const res = tryEditBoothPartInScript(script, selectedPartObj.scriptTarget, { deletePart: true });
                if (!res.ok) {
                  setError(res.error ?? `Part "${selectedPartObj.instanceId}" could not be deleted.`);
                  return;
                }
                const editSummary = `Deleted part ${selectedPartObj.instanceId}`;
                pushScript(res.script, editSummary, parts.filter(p => p !== selectedPartObj));
                setSelectedPart(null);
              }}
            >
              <Trash2 size={10} /> Delete Part
            </button>
          )}
        </div>
      </div>

      {!pointMode && !missingSourceAssets && !hasMeshOverrideOnly && selectedPartObj?.scriptTarget &&
        deck !== undefined && selectedPartObj.bboxMinMm[2] > deck + .5 && (
        <button type="button" className="db-wall-chip" disabled={busy}
          onClick={()=>transformPart(selectedPartObj,{ moveMm:[0,0,deck-selectedPartObj.bboxMinMm[2]] })}>
          Seat on deck · lower {Math.round(selectedPartObj.bboxMinMm[2]-deck)} mm
        </button>
      )}
      {!pointMode && !missingSourceAssets && selectedPartObj?.scriptTarget && (
        !hasMeshOverrideOnly && !['floor_plinth','floor_top'].includes(selectedPartObj.scriptTarget) &&
        <RebuildControls key={selectedPartObj.instanceId} part={selectedPartObj} busy={busy}
          canConvert={parts.length > 1 && script === baseScript.current}
          convert={target=>void applyChangesTo3D({sourceScript:script,part:selectedPartObj,target})}
          rebuild={(kind, thickness, rise, count)=>{
            try {
              const next = rebuildSolid(script,selectedPartObj,kind,thickness,rise,count);
              pushScript(next.script, 'Rebuilt '+selectedPartObj.instanceId+' as '+solidTypes[kind],
                parts.flatMap(p=>p===selectedPartObj ? next.parts : [p]));
              setSelectedPart(next.parts[0]!.instanceId);
            } catch(e) { setError(e instanceof Error ? e.message : 'Cannot rebuild component.'); }
          }}/>
      )}
      {!pointMode && !missingSourceAssets && selectedPartObj?.scriptTarget && (
        <PartDimensions
          key={`${selectedPartObj.instanceId}:${script.length}:${selectedPartObj.bboxMinMm}:${selectedPartObj.bboxMaxMm}`}
          part={selectedPartObj}
          busy={busy}
          onChange={op => transformPart(selectedPartObj, op)}
        />
      )}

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
          disabled={busy || missingSourceAssets || !script.trim() || script === sculta.sourceScript}
          onClick={() => void applyChangesTo3D()}
          style={{ flex: 1, justifyContent: 'center', padding: '7px 10px' }}
          title={
            missingSourceAssets
              ? 'This booth is missing the original mesh inputs'
              : undefined
          }
        >
          {busy ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
          {busy ? 'Recompiling…' : missingSourceAssets ? 'Missing source meshes' : 'Apply Edits to 3D (Free)'}
        </button>
        {(['glb', 'step', 'obj', 'stl'] as const).map((fmt) => {
          const disabledStep = fmt === 'step' && meshOnlyDeformed;
          return (
            <button
              key={fmt}
              type="button"
              className="db-wall-chip"
              disabled={busy || exportBusy !== null || disabledStep || script !== sculta.sourceScript}
              onClick={() => void handleExport(fmt)}
              title={
                script !== sculta.sourceScript ? 'Apply your edits to 3D before exporting' : disabledStep
                  ? 'Mesh-only curved, bas-relief, sculpted, or photo-skinned assembly — STEP export disabled; export GLB/OBJ/STL instead'
                  : `Download this 3D booth as .${fmt.toUpperCase()}`
              }
            >
              {exportBusy === fmt ? <Loader2 size={10} className="animate-spin" /> : <Download size={10} />}
              .{fmt.toUpperCase()}
            </button>
          );
        })}
      </div>
    </section>
  );
}
