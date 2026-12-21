import { sampleShape, validShape } from './wall-shape';
import { shapeSlats, swapAxes } from './wall-shape-cad';
import {
  cleanAndSimplifyPolygon,
  discPolygonMm,
  enforceMinStemWidthMm,
  polygonIntersectsDiscMm,
  polygonsOverlapMm,
  unionPolygonsMm,
} from './polygon-clean';
import type { HostWallContextMm, ScultaParamSpec } from 'design-build-export-services';
import {
  cleanPolygonCCW,
  resolveLocalOpeningsMm,
  subtractOpeningsFromRect,
  type BasReliefDisplacementSpec,
  type RectXZMm,
  type Rgb01,
} from './spec-to-sculta';
import type { PhotoBox, PhotoWall } from './photo-wall-fit';

const mm = (n: number) => Math.round(n * 10) / 10;
const mmStr = (n: number) => {
  const v = mm(n);
  return Object.is(v, -0) ? '0' : String(v);
};
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const rgb = (color: Rgb01) => '(' + color.map((v) => v.toFixed(3)).join(', ') + ')';
const rgbCompact = (color: Rgb01) =>
  '(' + color.map((v) => Number(v.toFixed(2)).toString()).join(',') + ')';
const plaster = 'GYPSUM_BOARD_15MM';
const oak = 'SOLID_OAK_BATTEN';
const light = 'LED_WARM_2700K';
const warm: Rgb01 = [1, 0.89, 0.64];
type Point = [number, number];

interface Face extends RectXZMm {
  outline: Point[];
  front: number;
}
const rectOutline = ({ x0, x1, z0, z1 }: RectXZMm): Point[] =>
  [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
function boundsOf(outline: Point[]): RectXZMm {
  const xs = outline.map(([x]) => x), zs = outline.map(([, z]) => z);
  return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
}
function boxesOverlap(a: RectXZMm, b: RectXZMm) {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.z0 < b.z1 && a.z1 > b.z0;
}

/** Deterministic byte-budget ceiling safely below Sculta's 65,536-char script cap. */
export const PHOTO_WALL_SCRIPT_BUDGET_CHARS = 58_000;
const MIN_BOTANICAL_STEM_MM = 2.0;

// Clean and simplify organic contours via Clipper2 so every emitted outline
// stays strictly non-self-intersecting, CCW, <= 48 points, and 0.1 mm precise
// without falsely rejecting valid thin curves.
function detailOutline(
  shape: NonNullable<PhotoWall['shapes']>[number],
  W: number,
  H: number,
  maxPoints = 48,
): Point[] {
  const raw = sampleShape(shape).map(([x, y]): Point => [mm((x - 0.5) * W), mm((1 - y) * H)]);
  const cleaned =
    cleanAndSimplifyPolygon(raw, {
      maxPoints,
      minArea: 0.4,
      minEdge: 0.1,
      tolerance: 0.25,
      decimalPlaces: 1,
    }) ??
    enforceMinStemWidthMm(raw, MIN_BOTANICAL_STEM_MM, maxPoints);
  if (!cleaned || cleaned.length < 3) {
    throw new Error('A fine shape is too small to build here. Enlarge it or remove the detail.');
  }
  if (shape.kind === 'branch') {
    const guarded = enforceMinStemWidthMm(cleaned, MIN_BOTANICAL_STEM_MM, maxPoints);
    if (guarded && guarded.length >= 3) return guarded;
  }
  return cleaned;
}

// Piecewise cubic Bézier with shared tangents at every knot. Clamp handles
// to their local interval to suppress overshoot at a crest or inflection.
export function smoothBoundary(values: number[]) {
  const last = values.length - 1;
  const tangent = (i: number) => {
    const a = values[i] - values[Math.max(0, i - 1)],
      b = values[Math.min(last, i + 1)] - values[i];
    return a * b > 0 ? (2 * a * b) / (a + b) : 0;
  };
  return Array.from({ length: 4 * last + 1 }, (_, k) => {
    const i = Math.min(last - 1, Math.floor(k / 4)),
      t = k / 4 - i,
      u = 1 - t;
    const a = values[i],
      b = values[i + 1];
    return (
      u * u * u * a +
      3 * u * u * t * (a + tangent(i) / 3) +
      3 * u * t * t * (b - tangent(i + 1) / 3) +
      t * t * t * b
    );
  });
}

export function photoWallCad(
  photo: PhotoWall,
  host: HostWallContextMm,
  input: Record<string, number> = {},
  allowEmptyPreview = false,
) {
  const W = host.wallLengthMm,
    H = host.wallHeightMm;
  const holes = resolveLocalOpeningsMm(W, H, host, 30);
  const script = ['# @assembly type=wall-addon | division=09-Finishes-Wall-Addon', 'units("mm")'];
  const params: Record<string, number> = {};
  const paramSchema: ScultaParamSpec[] = [];
  const notes: string[] = [];
  const warnings: string[] = [];
  // The elevation consumes the exact opening cuts, lattice and curve used for the CAD script.
  const rectangles: (RectXZMm & { color: Rgb01; panelIndex?: number })[] = [];
  const profiles: { points: Point[]; color: Rgb01; shapeIndex?: number }[] = [];
  const details: typeof profiles = [];
  const pitches: Record<string, number> = {};
  let discCandidate: { cx: number; cz: number; r: number } | undefined;
  let disc: { cx: number; cz: number; r: number; color: Rgb01 } | undefined;
  function knob(name: string, label: string, initial: number, min: number, max: number, unit = 'mm') {
    const def = clamp(Math.round(initial), min, max);
    const value = clamp(Math.round(input[name] ?? def), min, max);
    paramSchema.push({ name, label, default: def, value, min, max, step: 1, unit });
    return (params[name] = value);
  }
  let seq = 0;
  function part(prefix: string, role: string, material: string, color: Rgb01, geometry: string) {
    const name = prefix + '_' + ++seq;
    script.push(
      `# @part ${name} | role=${role} | grain=N | edge=NONE | material=${material}`,
      `${name} = ${geometry} | mat("${material}", color=${rgb(color)}) | group("wall/${prefix}")`,
    );
  }
  const full = { x0: -W / 2, x1: W / 2, z0: 0, z1: H };
  const wallRect = (b: PhotoBox, inset = 0): RectXZMm => ({
    x0: (b.left - 0.5) * W + inset,
    x1: (b.right - 0.5) * W - inset,
    z0: (1 - b.bottom) * H + inset,
    z1: (1 - b.top) * H - inset,
  });
  const box = (r: RectXZMm, back: number, d: number) =>
    `box(${mm(r.x1 - r.x0)}, ${mm(d)}, ${mm(r.z1 - r.z0)}) | move(${mm((r.x0 + r.x1) / 2)}, 0, 0) | align(y, max, ${-mm(back)}) | align(z, min, ${mm(r.z0)})`;
  const solids = subtractOpeningsFromRect(full, holes, 30, 30);
  if (!solids.length) throw new Error('No clear wall area remains around the openings.');
  const backingDepth = photo.preservePaint ? 0 : 15;
  // A slat on the far side of the wall cannot carry a disc or a stem.
  // Store the occupied faces so each detail can seat on its own local surface.
  const faces: Face[] = [];
  const addFace = (outline: Point[], front: number) => {
    if (photo.circle || photo.shapes?.some((s) => s.kind)) {
      faces.push({ ...boundsOf(outline), outline, front: mm(front) });
    }
  };
  const mountingPlane = (outline: Point[]) => {
    const bounds = boundsOf(outline);
    let highest = backingDepth;
    for (const face of faces) {
      if (face.front > highest && boxesOverlap(bounds, face) && polygonsOverlapMm(outline, face.outline, holes)) {
        highest = face.front;
      }
    }
    return highest;
  };
  if (backingDepth)
    for (const r of solids) {
      rectangles.push({ ...r, color: photo.backing });
      part('backing', 'sheet', plaster, photo.backing, box(r, 0, backingDepth));
    }
  const backingCount = seq;
  let front = backingDepth,
    totalBattens = 0;
  let relief: BasReliefDisplacementSpec | undefined;
  if (photo.relief) {
    const { color, ...grid } = photo.relief;
    const depth = knob('reliefDepth', 'Carving depth', 44, 5, 85);
    const reliefSolids = photo.reliefBox
      ? subtractOpeningsFromRect(wallRect(photo.reliefBox), holes, 30, 30)
      : solids;
    for (const r of reliefSolids) part('relief_panel', 'sheet', plaster, color, box(r, backingDepth, 32));
    relief = {
      ...(photo.reliefBox && { bounds: photo.reliefBox }),
      pattern: 'organic-swirl',
      vortexCentersUV: [],
      waveFrequency: 4,
      waveAngleDeg: 0,
      reliefDepthMm: depth,
      horizontalSeams: false,
      referenceAspectRatio: grid.sourceAspect,
      heightmap: { ...grid, encoding: 'u16-le', engine: 'depth-anything-v2-small' },
    };
    notes.push('Continuous relief from relative depth');
  }

  if (photo.panels.length) {
    const gap = knob('gap', 'Panel joints', 6, 1, 24);
    const projection = knob('projection', 'Panel projection', 32, 4, 90);
    const slatD = photo.panels.some((p) => p.slats) ? knob('slatDepth', 'Slat depth', 24, 6, 60) : 0;
    let slats = 0,
      panels = 0;
    // Preserve parameter numbering even when a resized bay falls below the minimum size.
    const raised = new Set(photo.panelOrder);
    const order = [...photo.panels.map((_, i) => i).filter((i) => !raised.has(i)), ...raised];
    const bays = photo.panels.map((panel) => wallRect(panel, gap / 2));
    const usable = (r: RectXZMm) => r.x1 - r.x0 >= 30 && r.z1 - r.z0 >= 30;
    for (const [panelIndex, panel] of photo.panels.entries()) {
      const horizontal = panel.horizontal && panel.slats > 0;
      // Work in lattice coordinates so cuts and intact battens share the same pitch.
      const orient = <T extends RectXZMm>(r: T) => (horizontal ? swapAxes(r) : r);
      const bounds = orient(bays[panelIndex]);
      const d = mm(12 + projection * (0.2 + 0.8 * panel.depth));
      const span = bounds.x1 - bounds.x0;
      if (panel.slats) slats++;
      if (!usable(bounds)) continue;
      const count = panel.slats
        ? knob(
            'slats' + slats,
            'Slats in bay ' + slats,
            panel.slats,
            1,
            Math.min(160, Math.floor(span / 12)),
            'pcs',
          )
        : 0;
      const pitch = count ? span / count : 0;
      if (count) pitches['slats' + slats] = pitch;
      const base = panel.slats ? (panel.color.map((c) => c * 0.46) as Rgb01) : panel.color;
      // Expand each higher face by one joint before cutting the panel and its lattice.
      const masks = order
        .slice(order.indexOf(panelIndex) + 1)
        .filter((i) => bays[i] && usable(bays[i]))
        .map((i) => ({ ...wallRect(photo.panels[i], -gap / 2), kind: 'window' as const, id: 'panel-' + i }));
      const cuts = [...holes, ...masks].map(orient);
      const sheets = subtractOpeningsFromRect(bounds, cuts, 25, 25);
      for (const r of sheets) {
        part(
          'panel',
          'sheet',
          panel.slats ? 'MDF_OAK_VEN_18MM' : plaster,
          base,
          box(orient(r), backingDepth, d),
        );
        rectangles.push({ ...orient(r), panelIndex, color: base });
        addFace(rectOutline(orient(r)), backingDepth + d);
        panels++;
        front = Math.max(front, backingDepth + d);
      }
      if (!count) continue;
      // Keep side pieces even when a door head cuts through a horizontal row.
      // Snap each obstruction to the gaps around all rows that it intersects.
      const runs = horizontal
        ? subtractOpeningsFromRect(
            bounds,
            cuts
              .map((c) => ({
                ...c,
                x0: bounds.x0 + Math.floor((c.x0 - bounds.x0) / pitch + 0.22) * pitch,
                x1: bounds.x0 + Math.ceil((c.x1 - bounds.x0) / pitch - 0.22) * pitch,
              }))
              .filter((c) => c.x1 > c.x0),
            1,
            25,
          )
        : sheets;
      for (const r of runs) {
        // Use the same lattice above and below an opening. Keep only whole slats.
        const width = mm(pitch * 0.56);
        const first = Math.ceil((r.x0 + width / 2 - bounds.x0) / pitch - 0.5);
        const last = Math.floor((r.x1 - width / 2 - bounds.x0) / pitch - 0.5);
        if (last < first) continue;
        totalBattens += last - first + 1;
        if (totalBattens > 480)
          throw new Error('Too many individual slats. Reduce the slat count or use a tighter crop.');
        for (let i = first; i <= last; i++) {
          const x = bounds.x0 + (i + 0.5) * pitch;
          addFace(rectOutline(orient({ ...r, x0: x - width / 2, x1: x + width / 2 })), backingDepth + d + slatD);
          rectangles.push({
            ...orient({ ...r, x0: x - width / 2, x1: x + width / 2 }),
            panelIndex,
            color: panel.color,
          });
        }
        const name = 'fluted_slat_' + ++seq;
        const proto = box(orient({ ...r, x0: -width / 2, x1: width / 2 }), backingDepth + d, slatD);
        const offset = `${mm(bounds.x0 + (first + 0.5) * pitch)} + i * ${pitch.toFixed(5)}`;
        const position = horizontal ? `0, 0, ${offset}` : `${offset}, 0, 0`;
        script.push(
          `# @part ${name} | role=battens | grain=L | edge=NONE | material=${oak}`,
          `_${name} = ${proto} | mat("${oak}", color=${rgb(panel.color)})`,
          `inst(_${name}, at=[(${position}) for i in range(${last - first + 1})], group="wall/flutes", name="${name}")`,
        );
        front = Math.max(front, backingDepth + d + slatD);
      }
    }
    notes.push(`${panels} panels`);
    if (slats) notes.push(`${slats} fluted ${slats === 1 ? 'bay' : 'bays'}`);
  }

  let sweepEnds: PhotoWall['sweepEnds'];
  const sweep = photo.sweep;
  if (sweep || photo.shapes?.length)
    holes.forEach((r, i) => script.push(`_void_${i} = ${box(r, -100, 800)}`));
  const cuts = holes.map((_, i) => ` | cut(_void_${i})`).join('');
  const extrude = (pts: Point[], back: number, thickness: number, validated = false) => {
    const polygon = validated ? pts : cleanPolygonCCW(pts);
    if (polygon.length < 3) throw new Error('Sweep is too narrow to fit. Adjust the wall crop.');
    return `extrude2d([${polygon.map(([x, z]) => '(' + mm(x) + ', ' + mm(z) + ')').join(', ')}], 0, ${thickness}) | rot(90, 0, 0) | move(0, ${-mm(back)}, 0)${cuts}`;
  };
  if (sweep) {
    const d = knob('sweepDepth', 'Sweep depth', 24 + 36 * sweep.depth, 12, 85);
    const scale = knob('curve', 'Curve amplitude', 100, 10, 180, '%') / 100;
    const led = knob('led', 'LED width', sweep.led ? 16 : 0, 0, 32);
    if (led > 0 && led < 6) throw new Error('Use at least 6 mm for the LED or set it to 0 to turn it off.');
    const near = knob('side', 'Reverse sweep', 0, 0, 1, '') ? !sweep.nearStart : sweep.nearStart;
    const axis = sweep.horizontal ? H : W;
    const center = sweep.samples.reduce((s, v) => s + v, 0) / sweep.samples.length;
    const samples = smoothBoundary(sweep.samples).map((p) =>
      clamp(center + (p - center) * scale, 40 / axis, 1 - 40 / axis),
    );
    // Stop the sweep at the neighboring fluted bay, keeping both banks visible.
    const low = Math.min(...samples) - (led + 8) / axis,
      high = Math.max(...samples) + (led + 8) / axis;
    const banks = photo.panels.filter((p) => p.slats > 0);
    sweepEnds = {
      near: Math.min(
        low,
        photo.sweepEnds?.near ??
          Math.max(0, ...banks.map((p) => (sweep.horizontal ? p.bottom : p.right)).filter((b) => b <= low)),
      ),
      far: Math.max(
        high,
        photo.sweepEnds?.far ??
          Math.min(1, ...banks.map((p) => (sweep.horizontal ? p.top : p.left)).filter((b) => b >= high)),
      ),
    };
    const end = near ? sweepEnds.near : sweepEnds.far;
    const target = photo.sweepBox;
    const lo = Math.min(end, ...samples);
    const hi = Math.max(end, ...samples);
    const point = (i: number, value: number): Point => {
      const along = i / (samples.length - 1);
      const t = sweep.start + (sweep.end - sweep.start) * along;
      const across = (value - lo) / (hi - lo);
      const x = target
        ? target.left + (target.right - target.left) * (sweep.horizontal ? along : across)
        : sweep.horizontal
          ? t
          : value;
      const y = target
        ? target.top + (target.bottom - target.top) * (sweep.horizontal ? across : along)
        : sweep.horizontal
          ? value
          : t;
      return [mm((x - 0.5) * W), mm((1 - y) * H)];
    };
    const boundary = samples.map((v, i) => point(i, v));
    const outline = [...boundary, point(samples.length - 1, end), point(0, end)];
    profiles.push({ points: outline, color: sweep.color });
    part('gypsum_sweep', 'sheet', plaster, sweep.color, extrude(outline, front, d));
    front += d;
    addFace(outline, front);
    if (led > 0) {
      const extent = target
        ? sweep.horizontal
          ? target.bottom - target.top
          : target.right - target.left
        : hi - lo;
      const shift = ((near ? -1 : 1) * led * (hi - lo)) / (axis * extent);
      const offset = samples.map((v, i) => point(i, clamp(v + shift, lo, hi)));
      const cove = [...boundary, ...offset.reverse()];
      profiles.push({ points: cove, color: warm });
      part('curved_cove_led', 'hardware', light, warm, extrude(cove, front, 6));
      front += 6;
      addFace(cove, front);
    }
    notes.push('Fitted sweep');
  }

  if (photo.shapes?.length) {
    const base = Math.max(front, relief ? backingDepth + 32 + relief.reliefDepthMm : backingDepth);
    const layers: (RectXZMm & { front: number })[] = [];
    for (const [shapeIndex, shape] of photo.shapes.entries()) {
      if(shape.kind)continue;
      if (!validShape(shape)) throw new Error('Invalid shape. Check for crossing edges or duplicate points.');
      const outline = sampleShape(shape).map(([x, y]): Point => [mm((x - 0.5) * W), mm((1 - y) * H)]);
      const area = outline.reduce((sum, [x, y], i) => {
        const [u, v] = outline[(i + 1) % outline.length];
        if (x === u && y === v) throw new Error('Shape points are too close together.');
        return sum + x * v - y * u;
      }, 0);
      if (Math.abs(area) < 100) throw new Error('Shape is too small to extrude.');
      if (area < 0) outline.reverse();
      const xs = outline.map((p) => p[0]),
        zs = outline.map((p) => p[1]);
      const x0 = Math.min(...xs),
        x1 = Math.max(...xs),
        z0 = Math.min(...zs),
        z1 = Math.max(...zs);
      if (holes.some((h) => h.x0 <= x0 && h.x1 >= x1 && h.z0 <= z0 && h.z1 >= z1)) {
        notes.push(`Shape ${shapeIndex + 1} omitted at opening`);
        continue;
      }
      const back = Math.max(
        base,
        ...layers.filter((r) => r.x0 < x1 && r.x1 > x0 && r.z0 < z1 && r.z1 > z0).map((r) => r.front),
      );
      const d = Math.round(8 + 20 * shape.depth);
      const span = shape.horizontal ? z1 - z0 : x1 - x0;
      const start = shape.horizontal ? z0 : x0;
      const lattice = shape.horizontal ? outline.map(([x, z]): Point => [z, x]) : outline;
      const openings = shape.horizontal ? holes.map(swapAxes) : holes;
      const count = Math.min(shape.slats ?? 0, 160, Math.floor(span / 12));
      const color = count ? (shape.color.map((c) => c * 0.46) as Rgb01) : shape.color;
      profiles.push({ points: outline, color, shapeIndex });
      part(
        'custom_face',
        'sheet',
        count ? 'MDF_OAK_VEN_18MM' : plaster,
        color,
        extrude(outline, back, d, true),
      );
      let face = back + d;
      addFace(outline, face);
      const pitch = count ? span / count : 0;
      for (let i = 0; i < count; i++) {
        const center = mm(start + (i + 0.5) * pitch),
          halfWidth = mm(0.28 * pitch),
          left = mm(center - halfWidth),
          right = mm(center + halfWidth);
        for (const strip of shapeSlats(lattice, left, right, openings)) {
          const r = shape.horizontal ? swapAxes(strip) : strip;
          if (++totalBattens > 480) throw new Error('Too many individual slats. Reduce the slat count.');
          profiles.push({
            points: [
              [r.x0, r.z0],
              [r.x1, r.z0],
              [r.x1, r.z1],
              [r.x0, r.z1],
            ],
            color: shape.color,
            shapeIndex,
          });
          part('custom_slat', 'battens', oak, shape.color, box(r, back + d, 14));
          addFace(rectOutline(r), back + d + 14);
          face = back + d + 14;
        }
      }
      if (face > 400)
        throw new Error('Overlapping shapes project beyond 400 mm. Reduce their depth or overlap.');
      layers.push({ x0, x1, z0, z1, front: face });
      front = Math.max(front, face);
    }
    if(layers.length)notes.push(`${layers.length} custom shapes`);
  }
  let discFront = front;
  if (photo.circle) {
    const { x, y, rx, ry, color, depth } = photo.circle;
    const cx = mm((x - 0.5) * W),
      cz = mm((1 - y) * H);
    const limit = Math.floor(Math.min(W / 2 - Math.abs(cx), cz, H - cz) - 4);
    if (limit >= 50) {
      const r = knob('diameter', 'Disc diameter', 2 * Math.min(rx * W, ry * H), 100, 2 * limit) / 2;
      discCandidate = { cx, cz, r };
      const blocked = holes.some(
        (o) => Math.hypot(cx - clamp(cx, o.x0, o.x1), cz - clamp(cz, o.z0, o.z1)) < r + 2,
      );
      if (blocked) notes.push('Disc omitted at opening');
      else {
        const d = knob('discDepth', 'Disc depth', 14 + 28 * depth, 6, 75);
        const discBack = mountingPlane(discPolygonMm({ cx, cz, r }));
        part(
          'medallion_disk',
          'decor',
          plaster,
          color,
          `cyl(${r}, ${d}, axis="y") | move(${cx}, 0, ${cz}) | align(y, max, ${-discBack})`,
        );
        disc = { cx, cz, r, color };
        // Track the medallion's front plane separately instead of shifting `front`
        // globally so non-overlapping organic shapes remain flush on the host wall.
        discFront = mm(discBack + d);
        notes.push('Circular medallion');
      }
    } else notes.push('Disc omitted at wall edge');
  }
  // Organic appliqués mount onto the medallion disc ONLY when they actually
  // intersect it (via Clipper2 `intersect`); non-overlapping shapes stay flush
  // on the host wall. Overlapping projections stagger in depth to prevent clashes.
  const botanical = photo.shapes?.flatMap((shape, i) => (shape.kind ? [{ shape, i }] : [])) ?? [];
  if (botanical.length) {
    const depth = knob('motifDepth', 'Organic detail depth', 5, 1, 15);
    interface BotanicalItem {
      kind: 'branch' | 'leaf';
      motif?: number;
      outline: Point[];
      color: Rgb01;
      hostBack: number;
      thickness: number;
    }

    const botanicalBack = (outline: Point[]) => {
      const onDisc = disc && polygonIntersectsDiscMm(outline, disc);
      return Math.max(onDisc ? discFront : 0, mountingPlane(outline));
    };
    const items: BotanicalItem[] = [];
    for (const { shape, i } of botanical) {
      if (!validShape(shape)) throw new Error('A detail outline crosses itself.');
      const outline = detailOutline(shape, W, H);
      const bounds = boundsOf(outline);
      if (holes.some((r) => boxesOverlap(bounds, r)) && !polygonsOverlapMm(outline, outline, holes)) continue;
      const hostBack = botanicalBack(outline);
      const thickness = Math.max(1, Math.round(depth * (0.6 + 0.4 * shape.depth)));
      items.push({
        kind: shape.kind!,
        motif: shape.motif,
        outline,
        color: shape.color,
        hostBack,
        thickness,
      });
      // Always preserve individual branches and leaves in UI elevation state.
      details.push({ points: outline, color: shape.color, shapeIndex: i });
    }

    const formatBotanicalLines = (
      entries: {
        kind: 'branch' | 'leaf';
        outline: Point[];
        color: Rgb01;
        hostBack: number;
        thickness: number;
      }[],
      startSeq: number,
    ) => {
      const lines: string[] = [];
      const layers: (Face & { supported: boolean })[] = [];
      const unsupported: string[] = [];
      let localSeq = startSeq;
      for (const entry of entries) {
        const bounds = boundsOf(entry.outline);
        const intersects = (r: RectXZMm) => boxesOverlap(bounds, r);
        // AABB is just a broad-phase filter. Only shared solid area after
        // cutting the wall openings can carry a piece onto a higher plane.
        const contacts = layers.filter((layer) =>
          intersects(layer) && polygonsOverlapMm(entry.outline, layer.outline, holes),
        );
        const back = mm(Math.max(entry.hostBack, ...contacts.map((layer) => layer.front)));
        if (back + entry.thickness > 400) {
          throw new Error('Reduce the depth or overlap of the organic details.');
        }
        const mask = holes.map((r, j) => (intersects(r) ? `|cut(_void_${j})` : '')).join('');
        const coords = entry.outline.map(([x, z]) => `(${mmStr(x)},${mmStr(z)})`).join(',');
        const name = `${entry.kind}_${++localSeq}`;
        const supported = back === entry.hostBack || contacts.some((layer) => layer.front === back && layer.supported);
        if (!supported) unsupported.push(name);
        lines.push(
          `# @part ${name} | role=decor | grain=N | edge=NONE | material=ALU_BRONZE_PVD`,
          `${name}=extrude2d([${coords}],0,${entry.thickness})|rot(90,0,0)|move(0,${mmStr(-back)},0)${mask}|mat("ALU_BRONZE_PVD",color=${rgbCompact(entry.color)})|group("wall/${entry.kind}")`,
        );
        layers.push({ ...bounds, outline: entry.outline, front: mm(back + entry.thickness), supported });
      }
      return { lines, endSeq: localSeq, unsupported };
    };

    const baseLen = script.join('\n').length + 1;
    const measureEntries = (entries: Parameters<typeof formatBotanicalLines>[0]) => {
      const built = formatBotanicalLines(entries, seq);
      return {
        ...built,
        totalChars: baseLen + built.lines.join('\n').length,
      };
    };

    let cadEntries = items.map(({ kind, outline, color, hostBack, thickness }) => ({
      kind,
      outline,
      color,
      hostBack,
      thickness,
    }));
    let rendered = measureEntries(cadEntries);

    // Guard against Sculta's 65,536-char script cap (target <= 58,000 chars):
    // Pass 1: Union overlapping same-depth trunk/branch polygons via Clipper2
    // during CAD compilation (keeping individual leaves selectable in UI state).
    if (rendered.totalChars > PHOTO_WALL_SCRIPT_BUDGET_CHARS) {
      const branchBuckets = new Map<string, BotanicalItem[]>();
      const leafEntries: typeof cadEntries = [];
      for (const item of items) {
        if (item.kind === 'branch') {
          const key = `${item.motif ?? 'u'}|${item.hostBack}|${item.thickness}`;
          const list = branchBuckets.get(key) ?? [];
          list.push(item);
          branchBuckets.set(key, list);
        } else {
          leafEntries.push({
            kind: item.kind,
            outline: item.outline,
            color: item.color,
            hostBack: item.hostBack,
            thickness: item.thickness,
          });
        }
      }
      const mergedBranches: typeof cadEntries = [];
      for (const bucket of branchBuckets.values()) {
        if (bucket.length === 1) {
          const b = bucket[0];
          mergedBranches.push({
            kind: 'branch',
            outline: b.outline,
            color: b.color,
            hostBack: b.hostBack,
            thickness: b.thickness,
          });
        } else {
          const merged = unionPolygonsMm(
            bucket.map((b) => b.outline),
            { maxPoints: 44, minAreaMm2: 0.4, decimalPlaces: 1, toleranceMm: 0.35 },
          );
          const rep = bucket[0];
          for (const poly of merged) {
            mergedBranches.push({
              kind: 'branch',
              outline: poly,
              color: rep.color,
              hostBack: botanicalBack(poly),
              thickness: rep.thickness,
            });
          }
        }
      }
      cadEntries = [...mergedBranches, ...leafEntries];
      rendered = measureEntries(cadEntries);
    }

    // Pass 2: Progressively tighten CAD vertex counts while keeping simple CCW contours.
    for (const maxPts of [24, 16, 12]) {
      if (rendered.totalChars <= PHOTO_WALL_SCRIPT_BUDGET_CHARS) break;
      cadEntries = cadEntries.map((entry) => {
        if (entry.outline.length <= maxPts) return entry;
        const simplified = cleanAndSimplifyPolygon(entry.outline, {
          maxPoints: maxPts,
          minArea: 0.4,
          minEdge: 0.1,
          tolerance: 0.45,
          decimalPlaces: 1,
        });
        return simplified ? { ...entry, outline: simplified, hostBack: botanicalBack(simplified) } : entry;
      });
      rendered = measureEntries(cadEntries);
    }

    // Pass 3: Hard budget guard — if still above 58 KB, keep branches + largest leaves
    // that fit safely under the budget and emit an explicit warning.
    if (rendered.totalChars > PHOTO_WALL_SCRIPT_BUDGET_CHARS) {
      const polyArea = (pts: Point[]) =>
        Math.abs(
          pts.reduce((sum, [x, z], idx) => {
            const [u, v] = pts[(idx + 1) % pts.length];
            return sum + x * v - z * u;
          }, 0) * 0.5,
        );
      const prioritized = cadEntries.slice().sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'branch' ? -1 : 1;
        return polyArea(b.outline) - polyArea(a.outline);
      });
      const kept: typeof cadEntries = [];
      let runningChars = baseLen;
      for (const entry of prioritized) {
        const probe = formatBotanicalLines([entry], seq + kept.length);
        const addLen = probe.lines.join('\n').length + 1;
        if (runningChars + addLen > PHOTO_WALL_SCRIPT_BUDGET_CHARS) continue;
        kept.push(entry);
        runningChars += addLen;
      }
      const omitted = prioritized.length - kept.length;
      if (omitted > 0) {
        const msg = `Organic motif compacted to stay within 64 KB CAD budget (${omitted} minor details omitted).`;
        warnings.push(msg);
        notes.push(msg);
      }
      rendered = measureEntries(kept);
    }

    script.push(...rendered.lines);
    for (const name of rendered.unsupported) warnings.push(`Floating botanical part ${name} has no backing contact.`);
    seq = rendered.endSeq;
    notes.push(`${details.length} organic details`);
  }
  const empty = seq === backingCount;
  if (empty && !allowEmptyPreview)
    throw new Error('No features fit the clear wall. Try another crop or wall.');
  return {
    script: script.join('\n'),
    paramSchema,
    params,
    relief,
    notes,
    warnings,
    empty,
    elevation: { rectangles, profiles, details, holes, disc, discCandidate, sweepEnds, pitches },
  };
}
