'use client';

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type KeyboardEvent,
} from 'react';
import {
  Magnet,
  Maximize2,
  Minimize2,
  Redo2,
  Undo2,
  Move,
  Minus,
  Plus,
  Scan,
  RotateCcw,
  Trash2,
  PenTool,
  Image as PhotoIcon,
  ZoomIn,
  ZoomOut,
  Hand,
  Focus,
  Copy,
  CopyPlus,
  ClipboardPaste,
} from 'lucide-react';
import { useWallViewport } from './wall-viewport';
import { copyElement, pasteElement, type CopiedElement } from './wall-clipboard';
import { deletePart } from './delete-wall-part';
import { partOutline, movePoint, setOutline } from './edit-outline';
import { shapePoint, sampleShape, validShape, type Vertex } from './wall-shape';
import { MAX_CUSTOM_SHAPES, MAX_WALL_SHAPES, type WallShape } from './photo-wall-fit';
import type { HostWallContextMm } from 'design-build-export-services';
import { photoWallCad } from './photo-wall-cad';
import {
  editPart,
  transformBox,
  wallParts,
  type Box,
  type CanvasCad,
  type Handle,
  type Part,
  type WallDraft,
} from './wall-transform';
import styles from './WallDesignCanvas.module.css';

type Props = {
  wallPaint?: string;
  reference?: string;
  host: HostWallContextMm;
  value: WallDraft;
  disabled?: boolean;
  onChange: (next: WallDraft) => void;
};
type Gesture = {
  point?: number;
  outline?: WallShape;
  nextId?: string;
  pointerId: number;
  fromX: number;
  fromY: number;
  inverse: DOMMatrix;
  part: Part;
  handle: Handle;
  base: WallDraft;
  cad: CanvasCad;
  parts: Part[];
  last: WallDraft;
  hostKey: string;
};
const handles: [Handle, number, number][] = [
  ['nw', 0, 0],
  ['ne', 1, 0],
  ['sw', 0, 1],
  ['se', 1, 1],
  ['n', 0.5, 0],
  ['s', 0.5, 1],
  ['e', 1, 0.5],
  ['w', 0, 0.5],
];
const paint = (rgb: number[]) => 'rgb(' + rgb.map((v) => Math.round(v * 255)).join(',') + ')';
const size = (b: Box) => `${Math.round(b.w)} × ${Math.round(b.h)} mm`;
const keepLast = (items: WallDraft[], item: WallDraft) => [...items.slice(-49), item];
const unchanged = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.w - b.w) + Math.abs(a.h - b.h) < 0.1;

// Keep the move target separate from the resize handles even on a tiny panel.
function moveGrip(b: Box, width: number, height: number, scale: number) {
  const x = b.x + b.w / 2;
  const y = b.y + b.h / 2;
  if (Math.min(b.w, b.h) > 46 * scale) return { x, y };
  const gap = 26 * scale;
  const left = b.x,
    right = width - b.x - b.w;
  const top = b.y,
    bottom = height - b.y - b.h;
  return Math.max(left, right) >= Math.max(top, bottom)
    ? { x: left > right ? b.x - gap : b.x + b.w + gap, y }
    : { x, y: top > bottom ? b.y - gap : b.y + b.h + gap };
}

export function WallDesignCanvas({ host, value, disabled = false, onChange, reference, wallPaint }: Props) {
  const { wallLengthMm: W, wallHeightMm: H } = host;
  const hostKey = JSON.stringify(host);
  const svg = useRef<SVGSVGElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [snap, setSnap] = useState(true);
  const [outlines, setOutlines] = useState(false);
  const [showPhoto, setShowPhoto] = useState(false);
  const [clipboard, setClipboard] = useState<CopiedElement>();
  const pasteCount = useRef(0);
  const [pointMode, setPointMode] = useState(false);
  const [point, setPoint] = useState<number>();
  const [drawing, setDrawing] = useState<Vertex[]>();
  const [notice, setNotice] = useState('');
  const [selection, setSelection] = useState<string>();
  const [hover, setHover] = useState('');
  const [scale, setScale] = useState(1);
  const [past, setPast] = useState<WallDraft[]>([]);
  const [future, setFuture] = useState<WallDraft[]>([]);
  const [preview, setPreview] = useState<WallDraft>();
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({});
  const gesture = useRef<Gesture | null>(null);
  const raf = useRef(0);
  const initial = useRef(value);
  const draft = preview ?? value;
  const { photo, params } = draft;
  const {
    focus,
    margin,
    view,
    zoomBy,
    zoomTo,
    fit,
    percent,
    panMode,
    setPanMode,
    panStart,
    panMove,
    panEnd,
  } = useWallViewport(svg, W, H, photo.referenceBox, !!preview);
  useLayoutEffect(() => {
    const el = svg.current;
    if (expanded && !dialog.current?.open) dialog.current?.showModal();
    if (!el) return;
    const update = () => setScale(1 / (el.getScreenCTM()?.a || 1));
    update();
    const resize = new ResizeObserver(update);
    resize.observe(el);
    return () => resize.disconnect();
  }, [expanded, view]);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  useEffect(() => {
    if (gesture.current && (disabled || gesture.current.hostKey !== hostKey)) cancel();
  }, [hostKey, disabled]);

  // Camera and hover changes do not change geometry or part numbering.
  const { cad, parts, issue } = useMemo(() => {
    try {
      const cad = photoWallCad(photo, host, params, true);
      return { cad, parts: wallParts(photo, host, cad), issue: '' };
    } catch (error) {
      return {
        cad: undefined,
        parts: [],
        issue: error instanceof Error ? error.message : 'Cannot fit this design.',
      };
    }
  }, [photo, host, params]);
  let problem = issue;
  const activeId = (preview && gesture.current?.nextId) || selection;
  const selected =
    activeId === undefined
      ? (parts.find((p) => p.slats) ?? parts.at(-1))
      : parts.find((p) => p.id === activeId);
  const outline = selected && cad ? partOutline(draft, selected, host, cad) : undefined;
  const editing = pointMode && !!outline && !drawing;
  const activePoint = editing && point != null && outline.points[point] ? point : undefined;
  const frame = photo.referenceBox ?? { left: 0, top: 0, right: 1, bottom: 1 };
  const crop = photo.sourceCrop ?? { left: 0, top: 0, right: 1, bottom: 1 };
  const box = selected?.box;
  const grip = box && moveGrip(box, W, H, scale);
  const slats = selected?.slats ? cad?.paramSchema.find((s) => s.name === selected.slats) : undefined;
  const { rectangles = [], profiles = [], details = [], holes = [], disc, discCandidate } = cad?.elevation ?? {};
  const allShapes = photo.shapes ?? [];
  const regularShapeCount = allShapes.filter((s) => !s.kind).length;
  const canDrawRegularShape =
    !photo.relief && regularShapeCount < MAX_CUSTOM_SHAPES && allShapes.length < MAX_WALL_SHAPES;
  // Determine whether clicking a member of a motif group drills into the
  // individual branch/leaf (when that group or a sibling is already selected)
  // or selects the whole motif group first.
  const selectedMotifId = (() => {
    if (!selected) return undefined;
    if (selected.id.startsWith('motif-')) return Number(selected.id.slice(6));
    if (selected.id.startsWith('shape-')) {
      return photo.shapes?.[Number(selected.id.slice(6))]?.motif;
    }
    return undefined;
  })();
  const detailPartId = (shapeIndex?: number) => {
    if (shapeIndex == null) return undefined;
    const motif = photo.shapes?.[shapeIndex]?.motif;
    if (motif === undefined) return 'shape-' + shapeIndex;
    return selectedMotifId === motif ? 'shape-' + shapeIndex : 'motif-' + motif;
  };
  const reliefBox = parts.find((p) => p.id === 'relief')?.box;
  const hidden =
    selected?.panelIndex !== undefined && !rectangles.some((r) => r.panelIndex === selected.panelIndex);
  const isBlocked = !!discCandidate && !disc;
  if (!parts.length && cad) problem = 'No elements left. Draw an outline, reset the layout or undo.';
  else if (cad?.empty) problem = 'No features fit. Move the pattern clear of the openings.';
  else if (isBlocked) problem = 'The disc crosses an opening. Move it clear or it will be omitted.';
  else if (hidden) problem = 'This panel is covered. Drag its centre handle to reposition it.';

  function commit(next: WallDraft) {
    if (disabled || next === value) return;
    setPast((p) => keepLast(p, value));
    setFuture([]);
    setNotice('');
    onChange(next);
  }
  function select(id?: string) {
    setSelection(id);
    setPoint(undefined);
    setPointMode(false);
    setDrawing(undefined);
    setNotice('');
  }
  function transfer(action: 'copy' | 'paste' | 'duplicate') {
    if (disabled || drawing || !cad || gesture.current) return;
    svg.current?.focus({ preventScroll: true });
    const item = action === 'paste' ? clipboard : selected && copyElement(value, selected, host, cad);
    if (!item) {
      setNotice(action === 'paste' ? 'Copy an element first.' : 'Select a panel, disc or outline to copy.');
      return;
    }
    if (action === 'copy') {
      pasteCount.current = 0;
      setClipboard(item);
      setNotice('Copied. Press Ctrl+V to paste on this wall.');
      return;
    }
    try {
      const n = action === 'paste' ? pasteCount.current + 1 : 1;
      const next = pasteElement(value, item, host, 60 * n);
      if (action === 'paste') pasteCount.current = n;
      commit(next.draft);
      select(next.id);
      setPanMode(false);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Cannot place this copy.');
    }
  }
  function removeElement() {
    if (!selected || disabled || gesture.current) return;
    const next = deletePart(value, selected);
    if (next.photo.sweep && cad && selected.panelIndex !== undefined)
      next.photo.sweepEnds = cad.elevation.sweepEnds;
    select('');
    commit(next);
  }
  function updateOutline(shape: WallShape, index?: number) {
    if (!selected || !cad || disabled) return;
    const next = setOutline(value, selected, cad, shape);
    if (!next) {
      setNotice('Keep edges separate and the outline inside the wall.');
      return;
    }
    setSelection(next.id);
    setPoint(index);
    commit(next.draft);
    svg.current?.focus({ preventScroll: true });
  }
  function changePoint(action: 'remove' | 'toggle' | 'add', index = activePoint) {
    if (!outline || index == null) return;
    const points = outline.points.slice(),
      smooth = outline.smooth?.slice() ?? points.map(() => false);
    if (action === 'remove') {
      if (points.length <= 3) {
        setNotice('A closed outline needs at least three points.');
        return;
      }
      points.splice(index, 1);
      smooth.splice(index, 1);
    } else if (action === 'add') {
      if (points.length >= 48) {
        setNotice('An outline can have up to 48 points.');
        return;
      }
      points.splice(index + 1, 0, shapePoint(outline, index, 0.5));
      smooth.splice(index + 1, 0, smooth[index] && smooth[(index + 1) % smooth.length]);
    } else smooth[index] = !smooth[index];
    updateOutline(
      { ...outline, points, smooth },
      action === 'remove' ? undefined : action === 'add' ? index + 1 : index,
    );
  }
  function finishDrawing() {
    if (!drawing || disabled) return;
    const currentShapes = value.photo.shapes ?? [];
    if (
      currentShapes.length >= MAX_WALL_SHAPES ||
      currentShapes.filter((s) => !s.kind).length >= MAX_CUSTOM_SHAPES
    ) {
      setNotice('A wall can have at most 36 custom shapes.');
      return;
    }
    const shape: WallShape = { points: drawing, depth: 0.5, color: [0.74, 0.59, 0.44] };
    if (!validShape(shape)) {
      setNotice('Place at least three points without crossing edges.');
      return;
    }
    const shapes = [...currentShapes, shape];
    select('shape-' + (shapes.length - 1));
    setPointMode(true);
    commit({ ...value, photo: { ...value.photo, shapes } });
  }
  function history(redo: boolean) {
    if (disabled || gesture.current) return;
    const items = redo ? future : past,
      next = items.at(-1);
    if (!next) return;
    select();
    (redo ? setFuture : setPast)(items.slice(0, -1));
    (redo ? setPast : setFuture)((p) => keepLast(p, value));
    onChange(next);
  }
  function cancel() {
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    gesture.current = null;
    setPreview(undefined);
    setGuides({});
  }
  function down(e: PointerEvent<SVGSVGElement>) {
    if (!gesture.current && panStart(e)) return;
    if (disabled || !e.isPrimary || e.button !== 0 || !cad || gesture.current) return;
    const target = (e.target as Element).closest('[data-part]');
    const part = parts.find((p) => p.id === target?.getAttribute('data-part'));
    e.stopPropagation();
    const matrix = e.currentTarget.getScreenCTM();
    if (drawing && matrix) {
      e.preventDefault();
      e.currentTarget.focus({ preventScroll: true });
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
      if (p.x < 0 || p.y < 0 || p.x > W || p.y > H || drawing.length >= 48) return;
      if (drawing.length >= 3 && Math.hypot(p.x - drawing[0][0] * W, p.y - drawing[0][1] * H) < 10 * scale) {
        finishDrawing();
        return;
      }
      setNotice('');
      setDrawing([...drawing, [p.x / W, p.y / H]]);
      return;
    }
    const knot = target?.getAttribute('data-knot');
    if (editing && target?.hasAttribute('data-split')) {
      e.preventDefault();
      changePoint('add', Number(target.getAttribute('data-split')));
      return;
    }
    if (knot == null) select(part?.id ?? '');
    else setPoint(Number(knot));
    if (!part || !matrix) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    const handle = (target?.getAttribute('data-handle') ?? 'move') as Handle;
    gesture.current = {
      point: knot == null ? undefined : Number(knot),
      outline,
      part,
      handle,
      base: value,
      cad,
      parts,
      fromX: e.clientX,
      fromY: e.clientY,
      pointerId: e.pointerId,
      inverse: matrix.inverse(),
      last: value,
      hostKey,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    setHover('');
  }
  function drag(x: number, y: number, shift: boolean, alt: boolean) {
    const g = gesture.current;
    if (!g || disabled || g.hostKey !== hostKey) return;
    const dx = x - g.fromX,
      dy = y - g.fromY;
    if (Math.hypot(dx, dy) < 2) {
      g.last = g.base;
      g.nextId = undefined;
      setPreview(undefined);
      setGuides({});
      return;
    }
    const delta = new DOMPoint(dx, dy, 0, 0).matrixTransform(g.inverse);
    if (g.point != null && g.outline) {
      const shape = movePoint(g.outline, g.point, delta.x / W, delta.y / H);
      const next = setOutline(g.base, g.part, g.cad, shape);
      if (!next) {
        setNotice('Edges cannot cross.');
        return;
      }
      setNotice('');
      g.last = next.draft;
      g.nextId = next.id;
      setPreview(g.last);
      return;
    }
    const result = transformBox(g.part, host, g.handle, delta.x, delta.y, {
      proportional: shift,
      others: g.parts,
      snapMm: snap && !alt ? Math.min(45, 5 * scale) : 0,
    });
    const b = g.part.box,
      n = result.box;
    g.last = unchanged(b, n) ? g.base : editPart(g.base, host, g.cad, g.part, n);
    setPreview(g.last);
    setGuides(result.guides);
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    if (panMove(e)) return;
    const g = gesture.current;
    if (!g) {
      const id = (e.target as Element).closest('[data-part]')?.getAttribute('data-part') ?? '';
      if (id !== hover) setHover(id);
      return;
    }
    if (e.pointerId !== g.pointerId) return;
    const { clientX, clientY, shiftKey, altKey } = e;
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => drag(clientX, clientY, shiftKey, altKey));
  }
  function end(e: PointerEvent<SVGSVGElement>) {
    if (panEnd(e)) return;
    const g = gesture.current;
    if (!g || g.pointerId !== e.pointerId) return;
    drag(e.clientX, e.clientY, e.shiftKey, e.altKey);
    cancel();
    if (g.hostKey === hostKey && g.base === value) {
      if (g.nextId) setSelection(g.nextId);
      commit(g.last);
    }
  }
  function keys(e: KeyboardEvent<HTMLElement>) {
    e.stopPropagation();
    if (e.key === 'Escape') {
      if (gesture.current) {
        e.preventDefault();
        cancel();
      } else if (panMode) {
        e.preventDefault();
        setPanMode(false);
      } else if (pointMode || drawing) {
        e.preventDefault();
        select(selected?.id ?? '');
      } else if (expanded) {
        e.preventDefault();
        setExpanded(false);
      } else setSelection('');
      return;
    }
    if (disabled || gesture.current) return;
    if (!e.ctrlKey && !e.metaKey && ['+', '=', '-', '0'].includes(e.key)) {
      e.preventDefault();
      if (e.key === '0') fit();
      else zoomBy(e.key === '-' ? 1 / 1.35 : 1.35);
      return;
    }
    if (drawing) {
      if (e.key === 'Enter' && e.target === svg.current) {
        e.preventDefault();
        finishDrawing();
      }
      if (['Delete', 'Backspace'].includes(e.key) || ((e.metaKey || e.ctrlKey) && e.key === 'z')) {
        e.preventDefault();
        setDrawing(drawing.slice(0, -1));
      }
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (activePoint != null) changePoint('remove');
      else if (!pointMode) removeElement();
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      const key = e.key.toLowerCase();
      if (['c', 'v', 'd'].includes(key) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        if (!e.repeat) transfer(key === 'c' ? 'copy' : key === 'v' ? 'paste' : 'duplicate');
        return;
      }
      if (['z', 'y'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        history(e.shiftKey || e.key.toLowerCase() === 'y');
      }
      return;
    }
    if (e.target !== svg.current || !e.key.startsWith('Arrow') || !selected || !cad) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    const dx = (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')) * step;
    const dy = (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')) * step;
    if (activePoint != null && outline) {
      updateOutline(movePoint(outline, activePoint, dx / W, dy / H), activePoint);
      return;
    }
    const next = transformBox(selected, host, e.altKey ? (dx ? 'e' : 's') : 'move', dx, dy);
    if (!unchanged(selected.box, next.box)) commit(editPart(value, host, cad, selected, next.box));
  }

  const content = (
    <div className={styles.canvas} onKeyDown={keys} onPointerDown={(e) => e.stopPropagation()}>
      <header>
        <strong>Wall elevation</strong>
        <div className={styles.tools}>
          <button
            type="button"
            aria-label="Undo wall edit"
            title="Undo (Ctrl+Z)"
            disabled={disabled || !past.length}
            onClick={() => history(false)}
          >
            <Undo2 />
          </button>
          <button
            type="button"
            aria-label="Redo wall edit"
            title="Redo (Ctrl+Shift+Z)"
            disabled={disabled || !future.length}
            onClick={() => history(true)}
          >
            <Redo2 />
          </button>
          <button
            type="button"
            aria-label="Reset layout"
            title="Reset layout"
            disabled={disabled || value === initial.current}
            onClick={() => {
              select();
              commit(initial.current);
            }}
          >
            <RotateCcw />
          </button>
          <button
            type="button"
            title="Snap edges and centres. Hold Alt to bypass"
            aria-pressed={snap}
            onClick={() => setSnap(!snap)}
          >
            <Magnet />
            Snap
          </button>
          <button
            type="button"
            title="Show bounding boxes"
            aria-label="Show bounding boxes"
            aria-pressed={outlines}
            onClick={() => setOutlines(!outlines)}
          >
            <Scan />
          </button>
          {reference && (
            <button
              type="button"
              aria-label="Overlay reference"
              title="Overlay reference photo"
              aria-pressed={showPhoto}
              onClick={() => setShowPhoto(!showPhoto)}
            >
              <PhotoIcon />
            </button>
          )}
          <button
            type="button"
            aria-label="Pan wall"
            title="Pan (Space + drag or middle mouse)"
            aria-pressed={panMode}
            onClick={() => setPanMode(!panMode)}
          >
            <Hand />
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            title="Zoom out (-)"
            onClick={() => zoomBy(1 / 1.35)}
            disabled={!focus}
          >
            <ZoomOut />
          </button>
          <button
            type="button"
            aria-label="Show entire wall"
            title="Fit wall (0)"
            className={styles.percent}
            onClick={fit}
          >
            {percent}%
          </button>
          <button type="button" aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoomBy(1.35)}>
            <ZoomIn />
          </button>
          <button
            type="button"
            aria-label="Zoom to artwork"
            title={box ? 'Zoom to selected element' : 'Zoom to reference area'}
            onClick={() => zoomTo(box)}
          >
            <Focus />
          </button>
          <button
            type="button"
            title={expanded ? 'Return to inspector' : 'Expand canvas'}
            aria-label={expanded ? 'Return to inspector' : 'Expand canvas'}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </button>
        </div>
      </header>
      <div className={styles.row}>
        <select
          aria-label="Wall element"
          value={selected?.id ?? ''}
          disabled={disabled}
          onChange={(e) => {
            select(e.target.value);
            if (focus && e.target.value) zoomTo(parts.find((p) => p.id === e.target.value)?.box);
            svg.current?.focus({ preventScroll: true });
          }}
        >
          <option value="">Select an element</option>
          {parts.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        {selected && box && <output>{size(box)}</output>}
        {slats && (
          <div className={styles.tools}>
            <button
              aria-label="Remove a slat"
              type="button"
              disabled={disabled || slats.value <= slats.min}
              onClick={() => commit({ ...value, params: { ...params, [slats.name]: slats.value - 1 } })}
            >
              <Minus />
            </button>
            <span>{slats.value} slats</span>
            <button
              aria-label="Add a slat"
              type="button"
              disabled={disabled || slats.value >= slats.max}
              onClick={() => commit({ ...value, params: { ...params, [slats.name]: slats.value + 1 } })}
            >
              <Plus />
            </button>
          </div>
        )}
      </div>
      <div className={styles.row}>
        <div className={styles.tools}>
          {drawing ? (
            <>
              <button type="button" disabled={disabled || drawing.length < 3} onClick={finishDrawing}>
                Close outline
              </button>
              <button
                type="button"
                disabled={!drawing.length}
                onClick={() => setDrawing(drawing.slice(0, -1))}
              >
                Undo point
              </button>
              <button type="button" onClick={() => select('')}>
                Cancel drawing
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={disabled || !canDrawRegularShape}
                onClick={() => {
                  select('');
                  setPanMode(false);
                  setDrawing([]);
                  if (reference) setShowPhoto(true);
                  svg.current?.focus({ preventScroll: true });
                }}
              >
                <PenTool /> Draw outline
              </button>
              <button
                type="button"
                disabled={disabled || !outline}
                aria-pressed={!!editing}
                onClick={() => {
                  setPointMode(!pointMode);
                  setPanMode(false);
                  setPoint(undefined);
                  setNotice('');
                  svg.current?.focus({ preventScroll: true });
                }}
              >
                {editing ? 'Done editing points' : 'Edit points'}
              </button>
              {editing && (
                <>
                  <button
                    type="button"
                    disabled={disabled || activePoint == null}
                    onClick={() => changePoint('toggle')}
                  >
                    {activePoint != null && outline.smooth?.[activePoint] ? 'Make corner' : 'Smooth point'}
                  </button>
                  <button
                    type="button"
                    disabled={disabled || activePoint == null || outline.points.length <= 3}
                    onClick={() => changePoint('remove')}
                  >
                    Remove point
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={!selected || disabled || selected.id === 'relief'}
                title="Copy (Ctrl+C)"
                aria-label="Copy element"
                onClick={() => transfer('copy')}
              >
                <Copy />
              </button>
              <button
                type="button"
                disabled={!clipboard || disabled}
                title="Paste (Ctrl+V)"
                aria-label="Paste element"
                onClick={() => transfer('paste')}
              >
                <ClipboardPaste />
              </button>
              <button
                type="button"
                disabled={!selected || disabled || selected.id === 'relief'}
                title="Duplicate (Ctrl+D)"
                aria-label="Duplicate element"
                onClick={() => transfer('duplicate')}
              >
                <CopyPlus /> Duplicate
              </button>
              <button
                type="button"
                className={styles.remove}
                disabled={!selected || disabled}
                onClick={removeElement}
                aria-label="Delete element"
                title="Delete selected element"
              >
                <Trash2 /> Delete
              </button>
            </>
          )}
        </div>
      </div>
      <svg
        ref={svg}
        className={styles.stage + (panMode ? ' ' + styles.pan : drawing ? ' ' + styles.drawing : '')}
        role="group"
        aria-label={`${host.side === 'exterior' ? 'Back' : 'Front'} face, ${W} by ${H} millimetres. Drag to move, use handles to resize or arrow keys to nudge.`}
        tabIndex={0}
        viewBox={view}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={end}
        onPointerLeave={() => setHover('')}
        onPointerCancel={(e) => {
          panEnd(e);
          cancel();
        }}
        onLostPointerCapture={(e) => {
          panEnd(e);
          if (gesture.current?.pointerId === e.pointerId) cancel();
        }}
      >
        {!focus && (
          <g
            fill="#475569"
            pointerEvents="none"
            fontSize={Math.min(12 * scale, margin * 0.43)}
            textAnchor="middle"
          >
            <text x={W / 2} y={-margin * 0.38}>
              {W.toLocaleString()} mm
            </text>
            <text transform={`translate(${W + margin * 0.57},${H / 2}) rotate(-90)`}>
              {H.toLocaleString()} mm
            </text>
            <text x={W / 2} y={H + margin * 0.7}>
              {host.side === 'exterior' ? 'Back' : 'Front'} face
            </text>
          </g>
        )}
        <rect
          width={W}
          height={H}
          fill={photo.preservePaint ? wallPaint || '#f4f2ed' : paint(photo.backing)}
        />
        <g transform={`translate(${W / 2},${H}) scale(1,-1)`}>
          {rectangles.map((r, i) => (
            <rect
              key={i}
              data-part={r.panelIndex === undefined ? undefined : 'panel-' + r.panelIndex}
              x={r.x0}
              y={r.z0}
              width={r.x1 - r.x0}
              height={r.z1 - r.z0}
              fill={paint(r.color)}
              stroke="#00000020"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {profiles.map((s, i) => (
            <polygon
              key={i}
              data-part={s.shapeIndex == null ? 'sweep' : 'shape-' + s.shapeIndex}
              points={s.points.join(' ')}
              fill={paint(s.color)}
              stroke="#44352240"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {disc && (
            <circle
              data-part="disc"
              cx={disc.cx}
              cy={disc.cz}
              r={disc.r}
              stroke="#bd9c69"
              strokeWidth={2 * scale}
              fill={paint(disc.color)}
            />
          )}
          {details.map((d, i) => {
            const targetId = detailPartId(d.shapeIndex);
            const isMemberSelected =
              d.shapeIndex != null &&
              (selected?.id === 'shape-' + d.shapeIndex || selected?.members?.includes(d.shapeIndex));
            return (
              <polygon
                key={`detail-${d.shapeIndex ?? i}`}
                data-part={targetId}
                data-detail-shape={d.shapeIndex != null ? 'shape-' + d.shapeIndex : undefined}
                points={d.points.join(' ')}
                fill={paint(d.color)}
                stroke={isMemberSelected ? '#2059e8' : '#5e4324'}
                strokeWidth={isMemberSelected ? 1.8 : 1}
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </g>
        {reliefBox && photo.relief && (
          <image
            data-part="relief"
            href={'data:image/png;base64,' + photo.relief.cncHeightmapPngBase64}
            x={reliefBox.x}
            y={reliefBox.y}
            width={reliefBox.w}
            height={reliefBox.h}
            preserveAspectRatio="none"
          />
        )}
        {reference && showPhoto && (
          <svg
            x={frame.left * W}
            y={frame.top * H}
            width={(frame.right - frame.left) * W}
            height={(frame.bottom - frame.top) * H}
            viewBox={[crop.left, crop.top, crop.right - crop.left, crop.bottom - crop.top].join(' ')}
            overflow="hidden"
            opacity={drawing ? 0.82 : 0.48}
            preserveAspectRatio="none"
            pointerEvents="none"
          >
            <image href={reference} width="1" height="1" preserveAspectRatio="none" />
          </svg>
        )}
        {holes.map((r, i) => (
          <rect
            key={i}
            x={r.x0 + W / 2}
            y={H - r.z1}
            width={r.x1 - r.x0}
            height={r.z1 - r.z0}
            fill="#edf5fc"
            stroke="#627991"
            strokeDasharray={4 * scale}
            vectorEffect="non-scaling-stroke"
          >
            <title>{r.kind} clearance</title>
          </rect>
        ))}
        {isBlocked && (
          <circle
            data-part="disc"
            cx={discCandidate.cx + W / 2}
            cy={H - discCandidate.cz}
            r={discCandidate.r}
            fill="#ef444420"
            stroke="#c63c2c"
            strokeWidth={scale * 1.5}
            strokeDasharray={5 * scale}
          />
        )}
        <g pointerEvents="none" fill="none">
          <rect width={W} height={H} stroke="#516784" strokeWidth={scale} />
          {parts
            .filter((p) => p.id !== selected?.id && (outlines || p.id === hover))
            .map(({ id, box: b }) => (
              <rect
                key={id}
                x={b.x}
                y={b.y}
                width={b.w}
                height={b.h}
                fill={id === hover ? '#4383ff22' : 'none'}
                stroke={id === hover ? '#1762fb' : '#eef6ff'}
                strokeDasharray={4 * scale}
                strokeWidth={1.5 * scale}
              />
            ))}
          {guides.x != null && <path d={`M${guides.x} 0v${H}`} stroke="#d03f81" strokeWidth={scale} />}
          {guides.y != null && <path d={`M0 ${guides.y}h${W}`} stroke="#d03f81" strokeWidth={scale} />}
        </g>
        {drawing && (
          <g pointerEvents="none">
            <polyline
              points={drawing.map(([x, y]) => [x * W, y * H]).join(' ')}
              stroke="#2059e8"
              strokeWidth={scale * 2}
              fill="#2059e821"
            />
            {drawing.map(([x, y], i) => (
              <circle
                key={i}
                cx={x * W}
                cy={y * H}
                r={(i === 0 ? 7 : 4) * scale}
                stroke="white"
                strokeWidth={scale * 1.5}
                fill="#2059e8"
              />
            ))}
          </g>
        )}
        {editing && selected && (
          <g data-point-editor={selected.id}>
            <polygon
              points={sampleShape(outline)
                .map(([u, v]) => [u * W, v * H])
                .join(' ')}
              fill="none"
              stroke="#2059e8"
              strokeWidth={scale * 2}
              pointerEvents="none"
            />
            {outline.points.map(([u, v], i) => {
              const [x, y] = shapePoint(outline, i, 0.5);
              const next = outline.points[(i + 1) % outline.points.length];
              if (
                Math.hypot((next[0] - u) * W, (next[1] - v) * H) < 36 * scale ||
                outline.points.length >= 48
              )
                return null;
              return (
                <g
                  key={i}
                  data-part={selected.id}
                  data-split={i}
                  style={{ cursor: 'copy' }}
                  transform={`translate(${x * W},${y * H}) scale(${scale})`}
                >
                  <title>Insert point</title>
                  <circle r="8" fill="white" stroke="#2059e8" strokeWidth="1.5" />
                  <path d="M-4 0h8M0 -4v8" stroke="#2059e8" strokeWidth="1.5" />
                </g>
              );
            })}
            {outline.points.map(([u, v], i) => (
              <g
                key={i}
                data-part={selected.id}
                data-knot={i}
                transform={`translate(${u * W},${v * H}) scale(${scale})`}
              >
                <title>{(outline.smooth?.[i] ? 'Smooth point ' : 'Corner ') + (i + 1)}</title>
                <circle r="10" fill="transparent" />
                <rect
                  x="-5.5"
                  y="-5.5"
                  width="11"
                  height="11"
                  rx={outline.smooth?.[i] ? 6 : 1}
                  fill={activePoint === i ? '#1646ba' : 'white'}
                  stroke="#2059e8"
                  strokeWidth="2"
                />
              </g>
            ))}
          </g>
        )}
        {box && selected && grip && !editing && (
          <g data-selection={selected.id}>
            <rect
              data-part={selected.id}
              x={box.x}
              y={box.y}
              width={box.w}
              height={box.h}
              fill="none"
              stroke="#2059e8"
              strokeWidth={2 * scale}
            />
            <line
              x1={Math.max(box.x, Math.min(box.x + box.w, grip.x))}
              y1={Math.max(box.y, Math.min(box.y + box.h, grip.y))}
              x2={grip.x}
              y2={grip.y}
              stroke="#2059e8"
              strokeWidth={1.5 * scale}
              pointerEvents="none"
            />
            <g
              data-part={selected.id}
              data-handle="move"
              transform={`translate(${grip.x},${grip.y}) scale(${scale})`}
            >
              <circle r="12" fill="#2457d9" stroke="white" strokeWidth={1.5} />
              <Move x="-7" y="-7" width="14" height="14" stroke="white" pointerEvents="none" />
            </g>
            {handles.map(([name, u, v]) => {
              if ((u === 0.5 && box.w < 38 * scale) || (v === 0.5 && box.h < 38 * scale)) return null;
              return (
                <g
                  key={name}
                  data-part={selected.id}
                  data-handle={name}
                  style={{ cursor: name + '-resize' }}
                  transform={`translate(${box.x + u * box.w},${box.y + v * box.h}) scale(${scale})`}
                >
                  <rect
                    x={-10 + (u - 0.5) * Math.max(0, 20 - box.w / scale)}
                    y={-10 + (v - 0.5) * Math.max(0, 20 - box.h / scale)}
                    width="20"
                    height="20"
                    fill="transparent"
                  />
                  <rect
                    x="-4.5"
                    y="-4.5"
                    width="9"
                    height="9"
                    rx={name.length === 2 ? 2 : 4.5}
                    fill="white"
                    pointerEvents="none"
                    stroke="#2059e8"
                    strokeWidth="1.8"
                  />
                </g>
              );
            })}
          </g>
        )}
      </svg>
      <footer>
        <span role="status" className={problem ? styles.warning : undefined}>
          {notice ||
            (panMode && 'Drag to pan · Esc returns to editing · 0 fits the wall') ||
            (drawing ? 'Click to place points · Click the first point to close · Esc cancels' : problem) ||
            (editing ? 'Drag points · + inserts a point · Select a point to smooth or remove it' : '') ||
            (preview && box
              ? `Left ${Math.round(box.x)} mm · Top ${Math.round(box.y)} mm`
              : 'Drag to move · Shift keeps proportions · Scroll to zoom · Space + drag to pan')}
        </span>
        <small>
          {editing && !selected?.id.startsWith('shape-')
            ? 'Changing a point converts this element to a custom face' +
              (selected?.id === 'sweep' && cad?.params.led ? ' without the LED strip.' : '.')
            : cad?.notes.join(' · ')}
          {holes.length > 0 && ` · ${holes.length} opening masks`}
        </small>
      </footer>
    </div>
  );
  return expanded ? (
    <dialog
      aria-label="Expanded wall canvas"
      ref={dialog}
      className={styles.dialog}
      onCancel={() => setExpanded(false)}
    >
      {content}
    </dialog>
  ) : (
    content
  );
}
