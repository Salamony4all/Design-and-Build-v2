'use client';

import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import type { PhotoBox } from './photo-wall-fit';
import type { Box } from './wall-transform';

type Camera = { x: number; y: number; zoom: number };
type Point = { x: number; y: number };
type Pointer = PointerEvent<SVGSVGElement>;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

// Zoom is relative to the padded full wall. Keep the same viewBox aspect
// throughout so SVG letterboxing never changes the cursor's anchor.
export function wallViewport(W: number, H: number) {
  const margin = Math.max(W, H) * 0.078;
  const width = W + 2 * margin;
  const height = H + 2 * margin;
  const full = { x: W / 2, y: H / 2, zoom: 1 };
  function bound({ x, y, zoom }: Camera): Camera {
    const z = clamp(zoom, 1, 48);
    return {
      x: clamp(x, W / (2 * z), W - W / (2 * z)),
      y: clamp(y, H / (2 * z), H - H / (2 * z)),
      zoom: z,
    };
  }
  function zoomAt(camera: Camera, factor: number, anchor: Point = camera) {
    const zoom = clamp(camera.zoom * factor, 1, 48);
    const ratio = camera.zoom / zoom;
    return bound({
      x: anchor.x + (camera.x - anchor.x) * ratio,
      y: anchor.y + (camera.y - anchor.y) * ratio,
      zoom,
    });
  }
  function target(box: Box, aspect: number) {
    const visibleWidth = Math.max(width, height * aspect);
    const padding = Math.max(box.w, box.h) * 0.12;
    return bound({
      x: box.x + box.w / 2,
      y: box.y + box.h / 2,
      zoom: Math.min(visibleWidth / (box.w + padding), visibleWidth / aspect / (box.h + padding)),
    });
  }
  function display({ x, y, zoom }: Camera) {
    const w = W / zoom,
      h = H / zoom,
      m = margin / zoom;
    const focus = zoom > 1 ? { x: x - w / 2, y: y - h / 2, w, h } : undefined;
    const view = [x - w / 2 - m, y - h / 2 - m, w + 2 * m, h + 2 * m].join(' ');
    return { focus, view, margin: m, percent: Math.round(zoom * 100) };
  }
  return { full, bound, zoomAt, target, display };
}

type Drag = { id: number; x: number; y: number; scale: number; start: Camera };

export function useWallViewport(
  svg: RefObject<SVGSVGElement | null>,
  W: number,
  H: number,
  referenceBox: PhotoBox | undefined,
  busy: boolean,
) {
  const viewport = wallViewport(W, H);
  const [panMode, setPanMode] = useState(false);
  const [position, setPosition] = useState<Camera>();
  const drag = useRef<Drag | null>(null);
  const space = useRef(false);
  const ref = referenceBox && {
    x: W * referenceBox.left,
    y: H * referenceBox.top,
    w: W * (referenceBox.right - referenceBox.left),
    h: H * (referenceBox.bottom - referenceBox.top),
  };
  const camera = position ?? viewport.full;
  function zoomTo(box = ref) {
    const el = svg.current;
    if (!el || !box || !el.clientHeight) return setPosition(viewport.full);
    setPosition(viewport.target(box, el.clientWidth / el.clientHeight));
  }
  function fit() {
    drag.current = null;
    setPanMode(false);
    setPosition(viewport.full);
  }
  useLayoutEffect(() => {
    const el = svg.current;
    drag.current = null;
    if (ref && el?.clientHeight && el.clientWidth) {
      const initial = viewport.target(ref, el.clientWidth / el.clientHeight);
      if (initial.zoom >= 1.5) return setPosition(initial);
    }
    setPosition(viewport.full);
  }, [W, H, ref?.x, ref?.y, ref?.w, ref?.h]);

  // Expanding the editor replaces its SVG. Bind native, non-passive wheel
  // handling to the currently mounted node, including inside the dialog.
  useLayoutEffect(() => {
    const el = svg.current;
    if (!el) return;
    function wheel(e: WheelEvent) {
      const matrix = el?.getScreenCTM();
      if (!matrix || busy || drag.current || !e.deltaY) return;
      e.preventDefault();
      e.stopPropagation();
      const anchor = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      const factor = Math.exp(-clamp(delta, -300, 300) * 0.002);
      setPosition((prev) => viewport.zoomAt(prev ?? viewport.full, factor, anchor));
    }
    function key(e: KeyboardEvent) {
      if (e.code !== 'Space') return;
      if (e.type === 'keyup') return release();
      if (e.target !== el && e.target !== document.body && !el?.matches(':hover')) return;
      if (
        e.target instanceof HTMLElement &&
        e.target.closest('input, textarea, select, button, [contenteditable]')
      )
        return;
      space.current = true;
      if (e.target === el || el?.matches(':hover')) e.preventDefault();
    }
    function release() {
      space.current = false;
    }
    el.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('keydown', key, true);
    window.addEventListener('keyup', key);
    window.addEventListener('blur', release);
    return () => {
      el.removeEventListener('wheel', wheel);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('keyup', key);
      window.removeEventListener('blur', release);
    };
  });

  function panStart(e: Pointer) {
    if (drag.current) return true;
    if (busy || !(e.button === 1 || (e.button === 0 && (space.current || panMode)))) return false;
    const scale = e.currentTarget.getScreenCTM()?.a;
    if (!scale) return false;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, scale, start: camera };
    return true;
  }
  function panMove(e: Pointer) {
    const d = drag.current;
    if (!d) return false;
    if (d.id === e.pointerId) {
      setPosition(
        viewport.bound({
          x: d.start.x - (e.clientX - d.x) / d.scale,
          y: d.start.y - (e.clientY - d.y) / d.scale,
          zoom: d.start.zoom,
        }),
      );
    }
    return true;
  }
  function panEnd(e: Pointer) {
    if (drag.current?.id !== e.pointerId) return false;
    drag.current = null;
    return true;
  }
  function zoomBy(factor: number) {
    setPosition((prev) => viewport.zoomAt(prev ?? viewport.full, factor));
  }
  return { ...viewport.display(camera), zoomBy, zoomTo, fit, panMode, setPanMode, panStart, panMove, panEnd };
}
