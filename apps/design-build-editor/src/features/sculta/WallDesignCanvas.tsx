'use client';

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type KeyboardEvent } from 'react';
import { Magnet, Maximize2, Minimize2, Redo2, Undo2, Move, Minus, Plus, Scan, RotateCcw } from 'lucide-react';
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
  host: HostWallContextMm;
  value: WallDraft;
  disabled?: boolean;
  onChange: (next: WallDraft) => void;
};
type Gesture = {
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
  const left = b.x, right = width - b.x - b.w;
  const top = b.y, bottom = height - b.y - b.h;
  return Math.max(left, right) >= Math.max(top, bottom)
    ? { x: left > right ? b.x - gap : b.x + b.w + gap, y }
    : { x, y: top > bottom ? b.y - gap : b.y + b.h + gap };
}

export function WallDesignCanvas({ host, value, disabled = false, onChange }: Props) {
  const { wallLengthMm: W, wallHeightMm: H } = host;
  const hostKey = JSON.stringify(host);
  const svg = useRef<SVGSVGElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [snap, setSnap] = useState(true);
  const [outlines, setOutlines] = useState(false);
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
  const margin = Math.max(W, H) * 0.078;
  const view = [-margin, -margin, W + 2 * margin, H + 2 * margin].join(' ');
  useLayoutEffect(() => {
    const el = svg.current;
    if (expanded) dialog.current?.showModal();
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

  let cad: CanvasCad | undefined,
    problem = '';
  try {
    cad = photoWallCad(photo, host, params, true);
  } catch (error) {
    problem = error instanceof Error ? error.message : 'Cannot fit this design.';
  }
  const parts = cad ? wallParts(photo, host, cad) : [];
  const selected =
    selection === undefined
      ? (parts.find((p) => p.slats) ?? parts.at(-1))
      : parts.find((p) => p.id === selection);
  const box = selected?.box;
  const grip = box && moveGrip(box, W, H, scale);
  const slats = selected?.slats ? cad?.paramSchema.find((s) => s.name === selected.slats) : undefined;
  const { rectangles = [], profiles = [], holes = [], disc, discCandidate } = cad?.elevation ?? {};
  const reliefBox = parts.find((p) => p.id === 'relief')?.box;
  const hidden =
    selected?.panelIndex !== undefined && !rectangles.some((r) => r.panelIndex === selected.panelIndex);
  const isBlocked = !!discCandidate && !disc;
  if (cad?.empty) problem = 'No features fit. Move the pattern clear of the openings.';
  else if (isBlocked) problem = 'The disc crosses an opening. Move it clear or it will be omitted.';
  else if (hidden) problem = 'This panel is covered. Drag its centre handle to reposition it.';

  function commit(next: WallDraft) {
    if (disabled || next === value) return;
    setPast((p) => keepLast(p, value));
    setFuture([]);
    onChange(next);
  }
  function history(redo: boolean) {
    if (disabled || gesture.current) return;
    const items = redo ? future : past,
      next = items.at(-1);
    if (!next) return;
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
    if (disabled || !e.isPrimary || e.button !== 0 || !cad || gesture.current) return;
    const target = (e.target as Element).closest('[data-part]');
    const part = parts.find((p) => p.id === target?.getAttribute('data-part'));
    e.stopPropagation();
    setSelection(part?.id ?? '');
    const matrix = e.currentTarget.getScreenCTM();
    if (!part || !matrix) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    const handle = (target?.getAttribute('data-handle') ?? 'move') as Handle;
    gesture.current = {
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
      setPreview(undefined);
      setGuides({});
      return;
    }
    const delta = new DOMPoint(dx, dy, 0, 0).matrixTransform(g.inverse);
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
    const g = gesture.current;
    if (!g || g.pointerId !== e.pointerId) return;
    drag(e.clientX, e.clientY, e.shiftKey, e.altKey);
    cancel();
    if (g.hostKey === hostKey && g.base === value) commit(g.last);
  }
  function keys(e: KeyboardEvent<HTMLElement>) {
    e.stopPropagation();
    if (e.key === 'Escape') {
      if (gesture.current) {
        e.preventDefault();
        cancel();
      } else if (expanded) {
        e.preventDefault();
        setExpanded(false);
      } else setSelection('');
      return;
    }
    if (disabled || gesture.current) return;
    if (e.ctrlKey || e.metaKey) {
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
            onClick={() => commit(initial.current)}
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
            setSelection(e.target.value);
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
      <svg
        ref={svg}
        className={styles.stage}
        role="group"
        aria-label={`${host.side === 'exterior' ? 'Back' : 'Front'} face, ${W} by ${H} millimetres. Drag to move, use handles to resize or arrow keys to nudge.`}
        tabIndex={0}
        viewBox={view}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={end}
        onPointerLeave={() => setHover('')}
        onPointerCancel={cancel}
        onLostPointerCapture={(e) => {
          if (gesture.current?.pointerId === e.pointerId) cancel();
        }}
      >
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
        <rect width={W} height={H} fill={paint(photo.backing)} />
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
              data-part="sweep"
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
        {box && selected && grip && (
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
          {problem ||
            (preview && box
              ? `Left ${Math.round(box.x)} mm · Top ${Math.round(box.y)} mm`
              : 'Drag to move · Pull handles to resize · Shift keeps proportions')}
        </span>
        <small>
          {cad?.notes.join(' · ')}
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
