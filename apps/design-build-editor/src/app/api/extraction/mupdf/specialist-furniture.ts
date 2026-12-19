import type { FurniturePiece, FurnitureText, MuVector } from 'design-build-extraction-mupdf';

type Pt = { x: number; y: number };
type SpecialistPiece = FurniturePiece & { libraryModelId?: string; rowPath?: Pt[] };
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a: Pt, b: Pt) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const anchor = (t: FurnitureText) => ({ x: t.x + t.w / 2, y: t.y + t.h / 2 });
const centre = ([x, y, r, b]: number[]) => ({ x: (x + r) / 2, y: (y + b) / 2 });
const round = (x: number) => Math.round(x * 1000) / 1000;

function block(
  v: MuVector,
  m: number,
  libraryModelId: string,
  kind: FurniturePiece['kind'],
  subtype: FurniturePiece['subtype'],
  center: Pt,
  widthM: number,
  depthM: number,
  heightM: number,
  angle: number,
  label: string,
): SpecialistPiece {
  const outline = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([i, j]) => ({
    x: center.x + (i * widthM * Math.cos(angle) - j * depthM * Math.sin(angle)) / (2 * m),
    y: center.y + (i * widthM * Math.sin(angle) + j * depthM * Math.cos(angle)) / (2 * m),
  }));
  return {
    id: 'fit_' + v.id,
    typeId: '',
    vectorIds: [v.id],
    libraryModelId,
    label,
    center,
    outline,
    family: 'furniture',
    kind,
    subtype,
    layer: v.layer ?? '',
    sourceMode: 'layer',
    shape: 'rect',
    widthM: round(widthM),
    depthM: round(depthM),
    heightM,
    angle,
    areaM2: round(widthM * depthM),
    metrics: { busy: 0, fill: 1, solidity: 1, circularity: 0, corners: 4, bandM: 0 },
  };
}

// Use the codes as family hints only. A tag, leader or legend cannot generate a
// piece without a matching full-size furniture outline on the drawing.
function readingAreas(vectors: MuVector[], texts: FurnitureText[], m: number) {
  const labels = texts.filter((t) => /^(FF-(TB|LB|DE)|FU-CH)-/i.test(t.text));
  if (
    !labels.some((t) => /^FF-(TB|LB)-/i.test(t.text)) ||
    !texts.some((t) => /^(FU-CH-|FF-LB-)|library|collection/i.test(t.text))
  )
    return [];
  const boxes: MuVector[] = [],
    edges: MuVector[] = [];
  for (const v of vectors) {
    if (
      !/(^|[-_])(FRN|FURT|FURN|FURNITURE)([-_]|$)/i.test(v.layer ?? '') ||
      /IDEN|ANNO|TEXT|TAG|HATCH/i.test(v.layer ?? '') ||
      v.commands.length < 4 ||
      v.points.length > 5
    )
      continue;
    const [x, y, r, b] = v.bounds;
    const w = Math.max(r - x, b - y) * m,
      d = Math.min(r - x, b - y) * m;
    if (w >= 0.34 && w <= 0.55 && d >= 0.09 && d <= 0.24) edges.push(v);
    if (w < 2.45 || w > 4.8 || d < 0.42 || d > 1.85 || v.points.length < 4) continue;
    const corners = new Set(v.points.map((p) => [p.x, p.y].join(',')));
    if (
      corners.size === 4 &&
      v.points.every((p) => (p.x === x || p.x === r) && (p.y === y || p.y === b))
    )
      boxes.push(v);
  }
  const out: SpecialistPiece[] = [];
  for (const v of boxes) {
    const [x, y, r, b] = v.bounds,
      c = centre(v.bounds);
    const vertical = r - x < b - y;
    const w = Math.max(r - x, b - y) * m,
      d = Math.min(r - x, b - y) * m;
    const angle = vertical ? Math.PI / 2 : 0;
    const local = (p: Pt) => [
      ((vertical ? p.y : p.x) - (vertical ? c.y : c.x)) * m,
      ((vertical ? p.x : p.y) - (vertical ? c.x : c.y)) * m,
    ];
    const tag = labels.find((t) => {
      const [along, across] = local(anchor(t));
      return (
        Math.abs(along) < w * 0.46 &&
        Math.abs(across) < d / 2 + 0.28 &&
        (d >= 0.95 ? /^FF-TB-/i : d >= 0.63 ? /^FF-LB-/i : /^FF-DE-/i).test(t.text)
      );
    });
    if (!tag || out.some((o) => dist(o.center, c) * m < 0.25)) continue;
    if (/^FF-LB-/i.test(tag.text)) {
      out.push(block(v, m, 'library-stacks', 'storage', 'shelving', c, w, d, 1.5, angle, tag.text));
      continue;
    }
    const counter = d < 0.95;
    const seats: SpecialistPiece[] = [];
    for (const e of edges) {
      const [l, t, right, bottom] = e.bounds;
      if (right - l < bottom - t !== vertical) continue;
      const [u, a] = local(centre(e.bounds));
      if (Math.abs(u) > w / 2 - 0.18 || Math.abs(Math.abs(a) - d / 2 - 0.08) > 0.06) continue;
      const offset = (Math.sign(a) * (d / 2 + 0.3)) / m;
      const p = vertical
        ? { x: c.x + offset, y: c.y + u / m }
        : { x: c.x + u / m, y: c.y + offset };
      if (seats.some((s) => dist(s.center, p) * m < 0.48)) continue;
      const seat = block(
        e,
        m,
        'library-chair',
        'seat',
        'chair',
        p,
        0.6,
        0.56,
        0.82,
        angle,
        'Reading chair',
      );
      seat.facing = vertical ? (a > 0 ? Math.PI : 0) : (-Math.sign(a) * Math.PI) / 2;
      seats.push(seat);
    }
    const desk = block(
      v,
      m,
      counter
        ? w < 3.5
          ? 'library-counter-3'
          : 'library-counter-4'
        : d > 1.27
          ? 'library-reference-table'
          : 'library-study-table',
      counter ? 'desk' : 'table',
      counter ? 'desk' : 'dining-table',
      c,
      w,
      d,
      0.76,
      angle,
      tag.text,
    );
    if (counter)
      desk.facing = seats.length
        ? seats[0].facing! + Math.PI
        : vertical
          ? anchor(tag).x < c.x
            ? Math.PI
            : 0
          : (Math.sign(anchor(tag).y - c.y) * Math.PI) / 2;
    out.push(desk, ...seats);
  }
  return out;
}

// Densely aligned, independently detected chairs near hall labels. Keep each
// measured centre, including staggered rows and breaks for aisles.
function fixedSeats(pieces: FurniturePiece[], halls: Pt[], m: number, vectors: MuVector[]) {
  const seats = pieces.filter(
    (p) =>
      p.kind === 'seat' &&
      p.subtype === 'chair' &&
      p.widthM >= 0.43 &&
      p.widthM <= 0.75 &&
      p.depthM >= 0.36 &&
      p.depthM <= 0.68 &&
      halls.some((h) => dist(h, p.center) * m < 20),
  );
  const fixed = new Map<string, SpecialistPiece>();
  // Several long parallel lines at one edge describe the folded back.
  // Index these per metre so a large auditorium needs no full scan per chair.
  const strokes = new Map<string, Pt[]>();
  for (const v of vectors) {
    if (v.commands.length !== 2 || !/furn|seat/i.test(v.layer ?? '')) continue;
    const [x, y, r, b] = v.bounds;
    if ((r - x) * m < 0.34 || (r - x) * m > 0.65 || (b - y) * m > 0.025) continue;
    const p = centre(v.bounds),
      key = Math.floor(p.x * m) + '/' + Math.floor(p.y * m);
    if (!strokes.has(key)) strokes.set(key, []);
    strokes.get(key)!.push(p);
  }
  function backVote(seat: FurniturePiece) {
    let score = 0;
    const x = Math.floor(seat.center.x * m),
      y = Math.floor(seat.center.y * m);
    for (let i = x - 1; i <= x + 1; i++)
      for (let j = y - 1; j <= y + 1; j++) {
        for (const p of strokes.get(i + '/' + j) ?? []) {
          const dy = (p.y - seat.center.y) * m;
          if (
            Math.abs(p.x - seat.center.x) * m < 0.06 &&
            Math.abs(dy) > 0.16 &&
            Math.abs(dy) < 0.34
          )
            score -= Math.sign(dy);
        }
      }
    return score;
  }
  for (const vertical of [false, true]) {
    const u = (p: Pt) => (vertical ? p.y : p.x) * m;
    const v = (p: Pt) => (vertical ? p.x : p.y) * m;
    const rows: FurniturePiece[][] = [];
    for (const seat of seats.slice().sort((a, b) => v(a.center) - v(b.center))) {
      const row = rows.at(-1);
      if (row && v(seat.center) - v(row[0].center) < 0.085) row.push(seat);
      else rows.push([seat]);
    }
    for (const row of rows) {
      row.sort((a, b) => u(a.center) - u(b.center));
      for (let i = 0; i < row.length; ) {
        let j = i + 1,
          pitch = 0.63;
        while (j < row.length) {
          const gap = u(row[j].center) - u(row[j - 1].center);
          if (gap < 0.43 || gap > 0.72) break;
          pitch = Math.min(pitch, gap);
          j++;
        }
        const start = row[i].center,
          end = row[j - 1].center;
        if (
          j - i >= 5 &&
          rows.some((other) => {
            const gap = Math.abs(v(other[0].center) - v(start));
            return (
              gap > 0.72 &&
              gap < 1.4 &&
              other.filter((s) => u(s.center) >= u(start) - 0.4 && u(s.center) <= u(end) + 0.4)
                .length >= 5
            );
          })
        ) {
          const center = mid(start, end);
          const h = halls.reduce((a, b) => (dist(a, center) < dist(b, center) ? a : b));
          const vote = vertical ? 0 : row.slice(i, j).reduce((sum, s) => sum + backVote(s), 0);
          const forward = Math.abs(vote) >= j - i ? vote > 0 : h.y >= center.y;
          const facing = vertical
            ? h.x < center.x
              ? Math.PI
              : 0
            : forward
              ? Math.PI / 2
              : -Math.PI / 2;
          for (const seat of row.slice(i, j))
            fixed.set(seat.id, {
              ...seat,
              libraryModelId: 'auditorium-seat',
              label: seat.label || 'Auditorium seat',
              angle: vertical ? Math.PI / 2 : 0,
              facing,
              facingBy: undefined,
              widthM: round(pitch - 0.005),
              depthM: 0.64,
              heightM: 0.98,
            });
        }
        i = j;
      }
    }
  }
  return fixed;
}

// One inventory item per curved strip. The drawings describe folded rows,
// not individual seat quantities. Keep the sampled path to follow the fan.
function curvedRows(vectors: MuVector[], texts: FurnitureText[], m: number) {
  const stages = texts.filter((t) => /^(stage|sc[eè]ne)$/i.test(t.text)).map(anchor);
  if (!stages.length) return [];
  const traces: { v: MuVector; path: Pt[]; c: Pt; span: number }[] = [];
  for (const v of vectors) {
    if (
      !/(^|[-_])(FURN|FURNITURE|SEATING)$/i.test(v.layer ?? '') ||
      !v.commands.length ||
      v.points.length < 12 ||
      v.points.length > 220 ||
      v.commands.some((c) => c.op !== 'M' && c.op !== 'L')
    )
      continue;
    const path = v.points[0].x < v.points.at(-1)!.x ? v.points : v.points.slice().reverse();
    const start = path[0],
      end = path.at(-1)!;
    const span = dist(start, end) * m;
    // A five-seat return can be as short as 2.5 m. The paired edge and
    // repeated row pitch below distinguish it from an isolated short rail.
    if (
      span < 2.5 ||
      span > 18 ||
      (end.x - start.x) * m < 0.85 * span ||
      path.some((p, i) => i && p.x < path[i - 1].x)
    )
      continue;
    const c = path[Math.floor(path.length / 2)];
    if (!stages.some((s) => s.y > c.y && dist(s, c) * m < 35)) continue;
    traces.push({ v, path, c: centre(v.bounds), span });
  }
  const rows: SpecialistPiece[] = [];
  for (const { v, path, c, span } of traces.sort((a, b) => a.c.y - b.c.y)) {
    const back = path[0],
      end = path.at(-1)!;
    // Both ends of the front edge must track the back edge, with at least
    // one other parallel row at plausible row pitch.
    const parallel = traces.filter(
      (q) =>
        q.v !== v &&
        Math.abs(q.span - span) < 0.55 &&
        Math.abs(q.c.x - c.x) * m < 0.7 &&
        Math.abs(q.c.y - c.y) * m < 1.3,
    );
    if (
      !parallel.some((q) => {
        const a = dist(q.path[0], back) * m,
          b = dist(q.path.at(-1)!, end) * m;
        return q.c.y > c.y && a > 0.19 && a < 0.36 && b > 0.19 && b < 0.36;
      }) ||
      !parallel.some((q) => Math.abs(q.c.y - c.y) * m > 0.75) ||
      rows.some((r) => dist(r.center, c) * m < 0.52)
    )
      continue;
    const angle = Math.atan2(end.y - back.y, end.x - back.x);
    const row = block(
      v,
      m,
      'auditorium-row-3',
      'seat',
      'bench',
      c,
      span,
      0.64,
      0.98,
      angle,
      'Auditorium row · indicative seating',
    );
    row.shape = 'curved';
    row.rowPath = path.map((p) => ({
      x: p.x - (0.22 * Math.sin(angle)) / m,
      y: p.y + (0.22 * Math.cos(angle)) / m,
    }));
    row.outline = [
      ...row.rowPath.map((p) => ({ ...p, y: p.y - 0.32 / m })),
      ...row.rowPath
        .slice()
        .reverse()
        .map((p) => ({ ...p, y: p.y + 0.32 / m })),
    ];
    row.center = centre([v.bounds[0], v.bounds[1] + 0.22 / m, v.bounds[2], v.bounds[3] + 0.22 / m]);
    rows.push(row);
  }
  return rows.length >= 3 ? rows : [];
}

// A narrow storage run between benches has much the same outline as a desk.
// Require an FF&E cupboard code and a depth matching one or two cabinet faces.
// For labels outside the symbol, require matching tags at opposite ends.
function officeStorage(pieces: FurniturePiece[], texts: FurnitureText[], m: number) {
  const cupboard = /^FF-CPL(40|60)H?-/i;
  const tags = texts.filter((t) => cupboard.test(t.text));
  if (!tags.length) return pieces;
  let changed = false;
  const corrected = pieces.map((p) => {
    if (p.subtype !== 'workstation' || p.depthM > 1.25 || p.aiCheck || p.sourceMode !== 'layer')
      return p;
    const byEnd = new Map<string, number>();
    for (const t of tags) {
      const depth = Number(cupboard.exec(t.text)![1]) / 100;
      if (Math.min(Math.abs(p.depthM - depth), Math.abs(p.depthM - 2 * depth)) > 0.055) continue;
      if (p.label !== t.text) {
        const c = anchor(t),
          dx = (c.x - p.center.x) * m,
          dy = (c.y - p.center.y) * m;
        const u = dx * Math.cos(p.angle) + dy * Math.sin(p.angle);
        const v = dy * Math.cos(p.angle) - dx * Math.sin(p.angle);
        if (Math.abs(v) > p.depthM / 2 || Math.abs(Math.abs(u) - p.widthM / 2) > 0.7) continue;
        if (byEnd.get(t.text) !== -Math.sign(u)) {
          byEnd.set(t.text, Math.sign(u));
          continue;
        }
      }
      changed = true;
      return {
        ...p,
        kind: 'storage',
        subtype: 'cabinet',
        label: t.text,
        heightM: 0.8,
        facing: undefined,
        facingBy: undefined,
      } satisfies FurniturePiece;
    }
    return p;
  });
  return changed ? corrected : pieces;
}

export function specialistFurniture(
  initial: FurniturePiece[],
  vectors: MuVector[],
  texts: FurnitureText[],
  m: number,
  within?: [number, number, number, number],
): SpecialistPiece[] {
  const pieces = officeStorage(initial, texts, m);
  const halls = texts
    .filter((t) => /\b(auditorium|lecture hall|theatre|theater|parter(?:re)?)\b/i.test(t.text))
    .map(anchor);
  const library = readingAreas(vectors, texts, m);
  const rows = halls.length ? curvedRows(vectors, texts, m) : [];
  const extra = [...library, ...rows].filter(
    ({ center: { x, y } }) =>
      !within || (x >= within[0] && x <= within[2] && y >= within[1] && y <= within[3]),
  );
  const fixed = halls.length
    ? fixedSeats(pieces, halls, m, vectors)
    : new Map<string, SpecialistPiece>();
  if (!extra.length && !fixed.size) return pieces;
  // Replace generic guesses at the same anchor rather than stacking assets.
  // The generic table recovery looks for opposing rows. A dense seating
  // bank can trigger it even when there is no table ink in the drawing.
  const keep = pieces.filter((p) => {
    if (p.layer === 'CHAIR-RING-RECOVERY' && fixed.size) {
      let inside = 0;
      for (const s of fixed.values()) {
        const dx = (s.center.x - p.center.x) * m,
          dy = (s.center.y - p.center.y) * m;
        if (
          Math.abs(dx * Math.cos(p.angle) + dy * Math.sin(p.angle)) < p.widthM / 2 &&
          Math.abs(dy * Math.cos(p.angle) - dx * Math.sin(p.angle)) < p.depthM / 2 &&
          ++inside >= 3
        )
          return false;
      }
    }
    return !extra.some((q) => {
      const dx = (p.center.x - q.center.x) * m,
        dy = (p.center.y - q.center.y) * m;
      if (q.rowPath)
        return q.layer === p.layer && q.rowPath.some((pt) => dist(pt, p.center) * m < 0.42);
      return (
        Math.abs(dx * Math.cos(q.angle) + dy * Math.sin(q.angle)) < q.widthM / 2 &&
        Math.abs(dy * Math.cos(q.angle) - dx * Math.sin(q.angle)) < q.depthM / 2
      );
    });
  });
  return [...keep.map((p) => fixed.get(p.id) ?? p), ...extra];
}
