// features/project-export/annotated-plan.ts
// The annotated plan of the export package: the model's walls and furniture drawn from
// above, each piece tagged with the BOQ line that counts it, with a key to the BOQ beside.
// planLayout() is the geometry (pure, tested); renderAnnotatedPlanPng() draws it.

import type { StandaloneBoqRow } from '../boq/geometric-takeoff';

export interface PlanWall {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** Quadratic control point for a curved wall (same as a or b's midpoint when straight). */
  cx: number;
  cy: number;
  curved: boolean;
  glass: boolean;
  thicknessPx: number;
}

export interface PlanItem {
  x: number;
  y: number;
  wPx: number;
  dPx: number;
  /** Canvas rotation (radians, clockwise on screen). */
  angle: number;
  round: boolean;
  /** The drawn outline (canvas px) of a piece built from it: bespoke joinery, curved seating. */
  outline?: [number, number][];
  /** Where the piece's tag sits: inside its outline. */
  tagX: number;
  tagY: number;
  ref: string | null;
  division: StandaloneBoqRow['division'] | null;
}

export interface PlanKeyEntry {
  ref: string;
  label: string;
  qty: number;
  unit: string;
  onPlan: number;
  division: StandaloneBoqRow['division'];
}

export interface PlanLayout {
  width: number;
  height: number;
  /** Pixels per metre on the drawing. */
  scale: number;
  /** Top-left of the drawing area on the canvas. */
  originX: number;
  originY: number;
  walls: PlanWall[];
  items: PlanItem[];
  key: PlanKeyEntry[];
}

export interface PlanLayoutOptions {
  /** Long side of the drawing area in pixels. */
  drawingPx?: number;
  keyWidthPx?: number;
  headerPx?: number;
  footerPx?: number;
  marginPx?: number;
}

type AnyNode = Record<string, unknown>;

/** Where the first line of the key sits, and how far apart its lines are. */
const KEY_TOP = 188;
const KEY_WIDTH = 760;
const keyLineHeight = (lines: number): number => (lines > 60 ? 19 : 26);

const num = (v: unknown, fb = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
};

const SANITARY = new Set(['wc', 'basin', 'shower', 'bathtub', 'urinal']);

/** What a piece is counted under in the BOQ: its drawn type, and its kind for a sanitary fitting. */
export function itemKeys(meta: AnyNode): string[] {
  const keys: string[] = [];
  if (meta.typeId) keys.push(`type:${String(meta.typeId)}`);
  const sub = typeof meta.subtype === 'string' ? meta.subtype : '';
  if (meta.kind === 'sanitary' || SANITARY.has(sub)) keys.push(`sub:${SANITARY.has(sub) ? sub : 'basin'}`);
  return keys;
}

/** A piece built from its drawn outline (a custom model): the outline in world metres. */
function customOutline(meta: AnyNode): { pts: [number, number][]; cx: number; cy: number } | null {
  if (meta.customModel !== true) return null;
  const spec = meta.geometrySpec && typeof meta.geometrySpec === 'object' ? (meta.geometrySpec as AnyNode) : null;
  const raw = Array.isArray(spec?.outlineM) ? (spec!.outlineM as unknown[]) : [];
  const pts = raw
    .map((p) => (p && typeof p === 'object' ? [Number((p as AnyNode).x), Number((p as AnyNode).y)] : [NaN, NaN]))
    .filter((p): p is [number, number] => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (pts.length < 3) return null;
  const c = spec?.centerM && typeof spec.centerM === 'object' ? (spec.centerM as AnyNode) : null;
  const cx = Number(c?.x);
  const cy = Number(c?.y);
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  return { pts, cx, cy };
}

function insidePolygon(x: number, y: number, poly: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi) inside = !inside;
  }
  return inside;
}

function edgeDistance(x: number, y: number, poly: readonly [number, number][]): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j];
    const [bx, by] = poly[i];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1e-12)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return best;
}

/** A point well inside a polygon (a crescent's centre lies outside it): the roomiest of the midpoints between its corners. */
function labelPoint(poly: readonly [number, number][], fallback: [number, number]): [number, number] {
  let best = fallback;
  let room = insidePolygon(fallback[0], fallback[1], poly) ? edgeDistance(fallback[0], fallback[1], poly) : -1;
  for (let i = 0; i < poly.length; i++) {
    for (let j = i + 1; j < poly.length; j++) {
      const x = (poly[i][0] + poly[j][0]) / 2;
      const y = (poly[i][1] + poly[j][1]) / 2;
      if (!insidePolygon(x, y, poly)) continue;
      const r = edgeDistance(x, y, poly);
      if (r > room) {
        room = r;
        best = [x, y];
      }
    }
  }
  return best;
}

function rotationY(node: AnyNode): number {
  const r = node.rotation;
  if (Array.isArray(r)) return num(r[1]);
  return num(r);
}

/** The geometry of the annotated plan: walls, tagged pieces and the key, in canvas pixels. */
export function planLayout(nodes: Record<string, unknown>, rows: readonly StandaloneBoqRow[], opts: PlanLayoutOptions = {}): PlanLayout | null {
  const drawingPx = opts.drawingPx ?? 2600;
  const keyWidth = opts.keyWidthPx ?? KEY_WIDTH;
  const header = opts.headerPx ?? 120;
  const footer = opts.footerPx ?? 80;
  const margin = opts.marginPx ?? 40;

  const list = Object.values(nodes ?? {}).filter((n): n is AnyNode => Boolean(n && typeof n === 'object'));
  const rawWalls = list
    .filter((n) => n.type === 'wall' && Array.isArray(n.start) && Array.isArray(n.end))
    .map((n) => {
      const s = n.start as unknown[];
      const e = n.end as unknown[];
      const mat = n.material && typeof n.material === 'object' ? (n.material as AnyNode) : null;
      const meta = n.metadata && typeof n.metadata === 'object' ? (n.metadata as AnyNode) : {};
      return {
        ax: num(s[0]), ay: num(s[1]), bx: num(e[0]), by: num(e[1]),
        sag: num(n.curveOffset),
        thickness: Math.max(0.05, num(n.thickness, 0.15)),
        glass: mat?.preset === 'glass' || String(meta.wallClassification || '') === 'GLASS_PARTITION',
      };
    })
    .filter((w) => Math.hypot(w.bx - w.ax, w.by - w.ay) > 0.02);
  if (!rawWalls.length) return null;

  const rawItems = list
    .filter((n) => n.type === 'item' && (n.metadata as AnyNode | undefined)?.source === 'plan-furniture' && Array.isArray(n.position))
    .map((n) => {
      const meta = (n.metadata ?? {}) as AnyNode;
      const pos = n.position as unknown[];
      const size = Array.isArray(meta.sizeM) ? (meta.sizeM as unknown[]) : [0.6, 0.6];
      let w = Math.max(0.1, num(size[0], 0.6));
      let d = Math.max(0.1, num(size[1], 0.6));
      // The measured size lists the long side first; the model may build the piece with its
      // long side along its own depth (a catalogue bed, a WC). Its asset's footprint
      // (dimensions: width, height, depth) says which way round the piece stands.
      const dims = (n.asset as AnyNode | undefined)?.dimensions;
      if (Array.isArray(dims) && num(dims[0]) > 0 && num(dims[2]) > 0) {
        const dx = num(dims[0]);
        const dz = num(dims[2]);
        if (Math.abs(dx - d) + Math.abs(dz - w) < Math.abs(dx - w) + Math.abs(dz - d)) [w, d] = [d, w];
      }
      // A custom model is built from its outline around the outline's centre, then placed and
      // turned like any piece: draw the outline where the piece now stands.
      const ry = rotationY(n);
      const custom = customOutline(meta);
      const outline = custom
        ? custom.pts.map(([px0, py0]): [number, number] => {
            const dx = px0 - custom.cx;
            const dy = py0 - custom.cy;
            const a = -ry;
            return [num(pos[0]) + dx * Math.cos(a) - dy * Math.sin(a), num(pos[2]) + dx * Math.sin(a) + dy * Math.cos(a)];
          })
        : null;
      return {
        x: num(pos[0]), y: num(pos[2]),
        w, d,
        outline,
        ry,
        round: meta.shape === 'round' || meta.shape === 'circle',
        keys: itemKeys(meta),
      };
    });

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x: number, y: number) => {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  };
  for (const w of rawWalls) { grow(w.ax, w.ay); grow(w.bx, w.by); }
  for (const it of rawItems) {
    if (it.outline) for (const [x, y] of it.outline) grow(x, y);
    else { const r = Math.max(it.w, it.d) / 2; grow(it.x - r, it.y - r); grow(it.x + r, it.y + r); }
  }
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const scale = Math.min(140, drawingPx / Math.max(spanX, spanY));
  const drawW = spanX * scale;
  const drawH = spanY * scale;
  const originX = margin;
  const originY = header + margin;
  const px = (x: number) => originX + (x - minX) * scale;
  const py = (y: number) => originY + (y - minY) * scale;

  const walls: PlanWall[] = rawWalls.map((w) => {
    const ax = px(w.ax), ay = py(w.ay), bx = px(w.bx), by = py(w.by);
    const mx = (ax + bx) / 2, my = (ay + by) / 2;
    const len = Math.hypot(bx - ax, by - ay) || 1;
    // Pascal bends a wall away from its left-hand normal (-dy, dx) for a positive curveOffset
    // (packages/core wall-curve.ts: the arc's centre sits on that side). A quadratic curve
    // passes through the arc's apex when its control point is twice the sagitta out.
    const nx = -(by - ay) / len, ny = (bx - ax) / len;
    const curved = Math.abs(w.sag) > 1e-4;
    return {
      ax, ay, bx, by,
      cx: curved ? mx - nx * 2 * w.sag * scale : mx,
      cy: curved ? my - ny * 2 * w.sag * scale : my,
      curved,
      glass: w.glass,
      thicknessPx: Math.max(2, w.thickness * scale * (w.glass ? 0.6 : 1)),
    };
  });

  const refOf = new Map<string, StandaloneBoqRow>();
  for (const row of rows) for (const k of row.tagKeys ?? []) if (!refOf.has(k)) refOf.set(k, row);

  const onPlan = new Map<string, number>();
  const items: PlanItem[] = rawItems.map((it) => {
    const row = it.keys.map((k) => refOf.get(k)).find(Boolean) ?? null;
    if (row) onPlan.set(row.sn, (onPlan.get(row.sn) ?? 0) + 1);
    const x = px(it.x);
    const y = py(it.y);
    const outline = it.outline?.map(([ox, oy]): [number, number] => [px(ox), py(oy)]);
    const [tagX, tagY] = outline ? labelPoint(outline, [x, y]) : [x, y];
    return {
      x, y,
      wPx: it.w * scale, dPx: it.d * scale,
      // three.js turns +x towards -z for a positive Y rotation: anticlockwise on a plan drawn y-down.
      angle: -it.ry,
      round: it.round,
      ...(outline ? { outline } : {}),
      tagX, tagY,
      ref: row?.sn ?? null,
      division: row?.division ?? null,
    };
  });

  const key: PlanKeyEntry[] = rows
    .filter((r) => onPlan.has(r.sn))
    .map((r) => ({ ref: r.sn, label: r.model.replace(/^[A-Z]{2,4}[- ][A-Z0-9-]+ — /, ''), qty: r.qty, unit: r.unit, onPlan: onPlan.get(r.sn) ?? 0, division: r.division }));

  return {
    width: Math.round(originX + drawW + margin + keyWidth),
    // Tall enough for the drawing and for every line of the key beside it (when there is one).
    height: Math.round(Math.max(originY + drawH + margin + footer, keyWidth > 0 ? KEY_TOP + key.length * keyLineHeight(key.length) + 40 : 0)),
    scale,
    originX,
    originY,
    walls,
    items,
    key,
  };
}

const DIVISION_COLOURS: Record<string, { fill: string; stroke: string }> = {
  furniture: { fill: '#DBEAFE', stroke: '#2563EB' },
  joinery: { fill: '#EDE9FE', stroke: '#7C3AED' },
  fitout: { fill: '#CCFBF1', stroke: '#0D9488' },
  none: { fill: '#F1F5F9', stroke: '#94A3B8' },
};

export interface AnnotatedPlanMeta {
  title: string;
  date: string;
  company?: string;
  client?: string;
  projectNumber?: string;
  locationZone?: string;
  revision?: string;
  accentColor?: string;
  companyLogoImg?: HTMLImageElement | null;
  companyLogoIsLight?: boolean;
  clientLogoImg?: HTMLImageElement | null;
}

/**
 * Draws the annotated plan; undefined when the model has no walls or no canvas is available.
 * `forSlide` draws the plan alone (no title bar, no key), for a slide that sets the key as text.
 */
export function renderAnnotatedPlanPng(
  nodes: Record<string, unknown>,
  rows: readonly StandaloneBoqRow[],
  meta: AnnotatedPlanMeta,
  opts: { forSlide?: boolean } = {},
): string | undefined {
  const slide = opts.forSlide === true;
  const lay = planLayout(nodes, rows, slide ? { keyWidthPx: 0, headerPx: 0 } : {});
  if (!lay || typeof document === 'undefined') return undefined;
  const canvas = document.createElement('canvas');
  canvas.width = lay.width;
  canvas.height = lay.height;
  const g = canvas.getContext('2d');
  if (!g) return undefined;

  g.fillStyle = '#FFFFFF';
  g.fillRect(0, 0, lay.width, lay.height);

  // Title header with Company Logo (left) & Client Logo (right)
  if (!slide) {
    const accent = meta.accentColor && /^#[0-9a-f]{6}$/i.test(meta.accentColor) ? meta.accentColor : '#2563EB';
    g.fillStyle = '#0F172A';
    g.fillRect(0, 0, lay.width, 86);
    g.fillStyle = accent;
    g.fillRect(0, 86, lay.width, 4);

    let leftX = 36;
    if (meta.companyLogoImg && meta.companyLogoImg.naturalWidth > 0) {
      const boxW = 190;
      const boxH = 56;
      const s = Math.min(boxW / meta.companyLogoImg.naturalWidth, boxH / meta.companyLogoImg.naturalHeight);
      const dw = meta.companyLogoImg.naturalWidth * s;
      const dh = meta.companyLogoImg.naturalHeight * s;
      const bx = leftX;
      const by = (86 - dh) / 2;
      if (!meta.companyLogoIsLight) {
        g.fillStyle = 'rgba(255,255,255,0.96)';
        g.fillRect(bx - 8, 12, dw + 16, 62);
      }
      g.drawImage(meta.companyLogoImg, bx, by, dw, dh);
      leftX = bx + dw + 28;
    }

    let rightEdge = lay.width - 36;
    if (meta.clientLogoImg && meta.clientLogoImg.naturalWidth > 0) {
      const boxW = 176;
      const boxH = 52;
      const s = Math.min(boxW / meta.clientLogoImg.naturalWidth, boxH / meta.clientLogoImg.naturalHeight);
      const dw = meta.clientLogoImg.naturalWidth * s;
      const dh = meta.clientLogoImg.naturalHeight * s;
      const bx = rightEdge - dw - 8;
      const by = (86 - dh) / 2;
      g.fillStyle = 'rgba(255,255,255,0.96)';
      g.fillRect(bx - 8, 12, dw + 16, 62);
      g.drawImage(meta.clientLogoImg, bx, by, dw, dh);
      rightEdge = bx - 26;
    }

    g.fillStyle = '#FFFFFF';
    g.font = 'bold 28px Arial, sans-serif';
    g.fillText('ANNOTATED PLAN — FURNITURE KEYED TO THE BOQ', leftX, 40);
    g.fillStyle = '#CBD5E1';
    g.font = '18px Arial, sans-serif';
    const subParts = [
      meta.title,
      meta.projectNumber || '',
      meta.client ? `Client: ${meta.client}` : '',
      meta.locationZone || '',
      meta.revision || '',
      meta.date,
    ].filter(Boolean);
    let sub = subParts.join('  ·  ');
    const maxSubW = Math.max(240, rightEdge - leftX);
    while (sub.length > 16 && g.measureText(sub).width > maxSubW) {
      sub = `${sub.slice(0, -2).trimEnd()}…`;
    }
    g.fillText(sub, leftX, 68);
  }

  // Walls
  g.lineCap = 'round';
  for (const w of lay.walls) {
    g.strokeStyle = w.glass ? '#38BDF8' : '#334155';
    g.lineWidth = w.thicknessPx;
    g.beginPath();
    g.moveTo(w.ax, w.ay);
    if (w.curved) g.quadraticCurveTo(w.cx, w.cy, w.bx, w.by);
    else g.lineTo(w.bx, w.by);
    g.stroke();
  }

  // Pieces
  const tagFont = Math.round(Math.max(13, Math.min(20, lay.scale * 0.3)));
  for (const it of lay.items) {
    const col = DIVISION_COLOURS[it.division ?? 'none'];
    g.save();
    g.fillStyle = col.fill;
    g.strokeStyle = col.stroke;
    g.lineWidth = 2;
    g.lineJoin = 'round';
    g.beginPath();
    if (it.outline) {
      it.outline.forEach(([ox, oy], k) => (k ? g.lineTo(ox, oy) : g.moveTo(ox, oy)));
      g.closePath();
    } else {
      g.translate(it.x, it.y);
      g.rotate(it.angle);
      if (it.round) g.ellipse(0, 0, it.wPx / 2, it.dPx / 2, 0, 0, Math.PI * 2);
      else g.rect(-it.wPx / 2, -it.dPx / 2, it.wPx, it.dPx);
    }
    g.fill();
    g.stroke();
    g.restore();
  }
  // Tags on top of every piece, upright
  g.font = `bold ${tagFont}px Arial, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (const it of lay.items) {
    if (!it.ref) continue;
    const col = DIVISION_COLOURS[it.division ?? 'none'];
    const tw = g.measureText(it.ref).width + 10;
    const th = tagFont + 6;
    g.fillStyle = '#FFFFFF';
    g.strokeStyle = col.stroke;
    g.lineWidth = 1.5;
    g.beginPath();
    g.rect(it.tagX - tw / 2, it.tagY - th / 2, tw, th);
    g.fill();
    g.stroke();
    g.fillStyle = '#0F172A';
    g.fillText(it.ref, it.tagX, it.tagY + 1);
  }
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';

  // Scale bar
  const barM = lay.scale * 10 < 600 ? 10 : 5;
  const by = lay.height - 40;
  g.fillStyle = '#0F172A';
  g.fillRect(lay.originX, by, barM * lay.scale, 8);
  g.font = '18px Arial, sans-serif';
  g.fillText(`${barM} m`, lay.originX + barM * lay.scale + 12, by + 9);

  if (slide) return canvas.toDataURL('image/png');

  // Key
  const kx = lay.width - KEY_WIDTH + 10;
  let ky = 130;
  g.fillStyle = '#0F172A';
  g.font = 'bold 24px Arial, sans-serif';
  g.fillText('Key to the BOQ', kx, ky);
  ky += 14;
  g.fillStyle = '#64748B';
  g.font = '16px Arial, sans-serif';
  g.fillText('Tag = BOQ ref (Detailed_BOQ.xlsx). Qty in brackets: pieces drawn here.', kx, ky + 16);
  ky = KEY_TOP;
  const lineH = keyLineHeight(lay.key.length);
  g.font = `${lay.key.length > 60 ? 14 : 18}px Arial, sans-serif`;
  for (const k of lay.key) {
    const col = DIVISION_COLOURS[k.division];
    g.fillStyle = col.fill;
    g.strokeStyle = col.stroke;
    g.fillRect(kx, ky - lineH * 0.6, 14, 14);
    g.strokeRect(kx, ky - lineH * 0.6, 14, 14);
    g.fillStyle = '#0F172A';
    const text = `${k.ref}  ${k.label}  ×${k.qty}${k.onPlan !== k.qty ? ` (${k.onPlan})` : ''}`;
    g.fillText(text.length > 62 ? `${text.slice(0, 61)}…` : text, kx + 24, ky);
    ky += lineH;
  }

  // Side Key Title Block Stamp at bottom of the Key Rail
  if (meta.company || meta.client || meta.projectNumber) {
    const boxY = Math.max(ky + 20, lay.height - 108);
    if (boxY + 86 <= lay.height - 10) {
      g.fillStyle = '#F8FAFC';
      g.strokeStyle = '#CBD5E1';
      g.lineWidth = 2;
      g.fillRect(kx, boxY, KEY_WIDTH - 36, 82);
      g.strokeRect(kx, boxY, KEY_WIDTH - 36, 82);
      g.fillStyle = '#0F172A';
      g.font = 'bold 16px Arial, sans-serif';
      g.fillText(`${meta.company || 'Design & Build Studio'}${meta.projectNumber ? `  ·  ${meta.projectNumber}` : ''}`, kx + 14, boxY + 26);
      g.fillStyle = '#475569';
      g.font = '15px Arial, sans-serif';
      const line2 = [meta.client ? `Client: ${meta.client}` : '', meta.locationZone || ''].filter(Boolean).join('  ·  ');
      g.fillText(line2 || meta.title, kx + 14, boxY + 50);
      g.fillStyle = '#64748B';
      g.font = '13px Arial, sans-serif';
      g.fillText(`Rev: ${meta.revision || 'Rev 00'}  ·  Issued: ${meta.date}`, kx + 14, boxY + 71);
    }
  }

  return canvas.toDataURL('image/png');
}
