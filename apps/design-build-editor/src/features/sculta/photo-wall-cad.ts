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
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const rgb = (color: Rgb01) => '(' + color.map((v) => v.toFixed(3)).join(', ') + ')';
const plaster = 'GYPSUM_BOARD_15MM';
const oak = 'SOLID_OAK_BATTEN';
const light = 'LED_WARM_2700K';
const warm: Rgb01 = [1, 0.89, 0.64];
type Point = [number, number];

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
  // The elevation consumes the exact opening cuts, lattice and curve used for the CAD script.
  const rectangles: (RectXZMm & { color: Rgb01; panelIndex?: number })[] = [];
  const profiles: { points: Point[]; color: Rgb01 }[] = [];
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
  for (const r of solids) {
    rectangles.push({ ...r, color: photo.backing });
    part('backing', 'sheet', plaster, photo.backing, box(r, 0, 15));
  }
  let front = 15;
  let relief: BasReliefDisplacementSpec | undefined;
  if (photo.relief) {
    const { color, ...grid } = photo.relief;
    const depth = knob('reliefDepth', 'Carving depth', 44, 5, 85);
    const reliefSolids = photo.reliefBox
      ? subtractOpeningsFromRect(wallRect(photo.reliefBox), holes, 30, 30)
      : solids;
    for (const r of reliefSolids) part('relief_panel', 'sheet', plaster, color, box(r, 15, 32));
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
      panels = 0,
      totalBattens = 0;
    // Preserve parameter numbering even when a resized bay falls below the minimum size.
    const raised = new Set(photo.panelOrder);
    const order = [...photo.panels.map((_, i) => i).filter((i) => !raised.has(i)), ...raised];
    const bays = photo.panels.map((panel) => wallRect(panel, gap / 2));
    const usable = (r: RectXZMm) => r.x1 - r.x0 >= 30 && r.z1 - r.z0 >= 30;
    for (const [panelIndex, panel] of photo.panels.entries()) {
      const bounds = bays[panelIndex];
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
      for (const r of subtractOpeningsFromRect(bounds, [...holes, ...masks], 25, 25)) {
        part('panel', 'sheet', panel.slats ? 'MDF_OAK_VEN_18MM' : plaster, base, box(r, 15, d));
        rectangles.push({ ...r, panelIndex, color: base });
        panels++;
        front = Math.max(front, 15 + d);
        if (!count) continue;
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
          rectangles.push({ ...r, panelIndex, x0: x - width / 2, x1: x + width / 2, color: panel.color });
        }
        const name = 'fluted_slat_' + ++seq;
        const proto = box({ ...r, x0: -width / 2, x1: width / 2 }, 15 + d, slatD);
        script.push(
          `# @part ${name} | role=battens | grain=L | edge=NONE | material=${oak}`,
          `_${name} = ${proto} | mat("${oak}", color=${rgb(panel.color)})`,
          `inst(_${name}, at=[(${mm(bounds.x0 + (first + 0.5) * pitch)} + i * ${pitch.toFixed(5)}, 0, 0) for i in range(${last - first + 1})], group="wall/flutes", name="${name}")`,
        );
        front = Math.max(front, 15 + d + slatD);
      }
    }
    notes.push(`${panels} panels`);
    if (slats) notes.push(`${slats} fluted ${slats === 1 ? 'bay' : 'bays'}`);
  }

  let sweepEnds: PhotoWall['sweepEnds'];
  const sweep = photo.sweep;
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
    holes.forEach((r, i) => script.push(`_void_${i} = ${box(r, -100, 800)}`));
    const cuts = holes.map((_, i) => ` | cut(_void_${i})`).join('');
    const extrude = (pts: Point[], back: number, thickness: number) => {
      const polygon = cleanPolygonCCW(pts);
      if (polygon.length < 3) throw new Error('Sweep is too narrow to fit. Adjust the wall crop.');
      return `extrude2d([${polygon.map(([x, z]) => '(' + mm(x) + ', ' + mm(z) + ')').join(', ')}], 0, ${thickness}) | rot(90, 0, 0) | move(0, ${-mm(back)}, 0)${cuts}`;
    };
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
    }
    notes.push('Fitted sweep');
  }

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
        part(
          'medallion_disk',
          'decor',
          plaster,
          color,
          `cyl(${r}, ${d}, axis="y") | move(${cx}, 0, ${cz}) | align(y, max, ${-mm(front)})`,
        );
        disc = { cx, cz, r, color };
        notes.push('Circular medallion');
      }
    } else notes.push('Disc omitted at wall edge');
  }
  const empty = seq === solids.length;
  if (empty && !allowEmptyPreview)
    throw new Error('No features fit the clear wall. Try another crop or wall.');
  return {
    script: script.join('\n'),
    paramSchema,
    params,
    relief,
    notes,
    empty,
    elevation: { rectangles, profiles, holes, disc, discCandidate, sweepEnds, pitches },
  };
}
