import type { ScultaParamSpec } from 'design-build-export-services';

export type StructureKind = 'canopy' | 'shell';
export type StructureDesign = { kind: StructureKind; params: Record<string, number> };

type Point = [number, number];
type Path = Point[];

const mm = (n: number) => Math.round(n * 10) / 10;
const rect = (x: number, y: number, w: number, h: number): Path => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
const sample = (n: number, fn: (u: number) => Point): Path =>
  Array.from({ length: n + 1 }, (_, i) => fn(i / n));
const extrude = (points: Path, d: number) =>
  `extrude2d([${points.map(([x, y]) => `(${mm(x)},${mm(y)})`).join(',')}],0,${mm(d)})`;

const wood = 'GLULAM_OAK';
const light = 'LED_WARM_2700K';
const white = 'SOLID_SURFACE_IVORY';

function oculusRingLengthMm(diameter: number, roof: Path) {
  const radius = diameter / 2 + 5;
  const points = sample(256, (u) => [
    radius * Math.cos(2 * Math.PI * u),
    radius * Math.sin(2 * Math.PI * u),
  ]);
  const level = (x: number) => {
    const i = roof.findIndex(([u]) => u >= x);
    const [x0, z0] = roof[i - 1];
    const [x1, z1] = roof[i];
    return z0 + ((x - x0) / (x1 - x0)) * (z1 - z0);
  };
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    length += Math.hypot(x1 - x0, y1 - y0, level(x1) - level(x0));
  }
  return mm(length);
}

export function structureCad({ kind, params: input }: StructureDesign, trimSegments = 12) {
  const ribs: { name: string; min: number; max: number; value: number; x: number; y: number }[] = [];
  const params: Record<string, number> = {};
  const paramSchema: ScultaParamSpec[] = [];
  const paths: { front: Path[]; side: Path[]; top: Path[] } = { front: [], side: [], top: [] };
  const lines = [
    '# @assembly type=wall-addon | division=06-Wood-Plastics-Composites',
    'units("mm")',
  ];

  function knob(name: string, label: string, initial: number, min: number, max: number, unit = 'mm') {
    const maxInt = Math.floor(max);
    const clamp = (v: number) => Math.min(maxInt, Math.max(min, Math.round(v)));
    const value = clamp(Number.isFinite(input[name]) ? input[name] : initial);
    paramSchema.push({ name, label, default: clamp(initial), min, max: maxInt, unit, value, step: 1 });
    return (params[name] = value);
  }

  const W = knob('W', 'Width', 4800, 800, 12000);
  const D = knob('D', 'Projection', 2200, 300, 6000);
  const H = knob('H', 'Height', 3000, 650, 6000);
  const canopy = kind === 'canopy';
  const T = canopy
    ? knob('T', 'Rib thickness', 48, 18, Math.min(160, W / 6, D / 4, H / 6))
    : knob('T', 'Shell thickness', 260, 60, Math.min(500, W * 0.24, H * 0.26));
  const wave = knob('WAVE', 'Wave amplitude', canopy ? 320 : 220, 0, Math.min(800, H * 0.32));
  const peak = knob('PEAK', 'Peak position', 55, 5, 95, '%') / 100;
  const radius = knob(
    'RADIUS',
    'Shoulder radius',
    480,
    40,
    canopy ? Math.min(1200, D / 2) : Math.min(1200, (W - 2 * T) * 0.38, (H - T - wave) * 0.7),
  );
  const led = knob('LED', 'Warm lighting', 1, 0, 1, '');

  function part(name: string, role: string, material: string, geometry: string, lengthMm?: number) {
    const finish =
      material === wood
        ? 'color=(0.73,0.48,0.28)'
        : material === light
          ? 'color=(1,0.88,0.58),emissive=(1,0.74,0.38),emissive_strength=3'
          : 'color=(0.94,0.92,0.87)';
    lines.push(
      `# @part ${name} | role=${role} | grain=${material === wood ? 'L' : 'N'} | edge=NONE | material=${material}` +
        (lengthMm ? ` | lengthMm=${lengthMm}` : ''),
      `${name} = ${geometry}|mat("${material}",${finish})|group("${kind}/${role}")`,
    );
  }

  const crest = (u: number) => (1 - Math.cos(Math.PI * (u < peak ? u / peak : (1 - u) / (1 - peak)))) / 2;
  const elevation = (p: Path): Path => p.map(([x, z]) => [x + W / 2, H - z]);

  let headroomMm: number | undefined;
  if (canopy) {
    const n = knob('RIBS', 'Rib count', 20, 4, Math.min(64, (W + 8) / (T + 8)), 'pcs');
    const support = knob('SUPPORT', 'Post layout', 2, 0, 2, '');
    const post = Math.min(T * 2, Math.floor(D * 0.23), Math.floor(W * 0.16));
    const rise = Math.min(radius * 0.6, H * 0.18);
    const railTop = mm(H - rise - wave - T);
    const upright = mm(railTop - T);
    headroomMm = upright;

    function block(
      name: string,
      role: string,
      x: number,
      y: number,
      z: number,
      w: number,
      d: number,
      h: number,
    ) {
      part(
        name,
        role,
        role === 'hardware' ? light : wood,
        `box(${w},${d},${h}) | move(${mm(x + w / 2 - W / 2)},${mm(-y - d / 2)},${mm(z + h / 2)})`,
      );
      paths.front.push(rect(x, H - z - h, w, h));
      paths.side.push(rect(y, H - z - h, d, h));
      paths.top.push(rect(x, y, w, d));
    }

    for (const [i, y] of [0, D - post].entries()) {
      block('rail_' + i, 'rail', 0, y, upright, W, post, T);
      if (support !== 1) block('left_post_' + i, 'post', 0, y, 0, post, post, upright);
      if (support !== 0) block('right_post_' + i, 'post', W - post, y, 0, post, post, upright);
    }

    const heights = Array.from({ length: n }, (_, i) => crest(i / (n - 1)));
    const max = Math.max(...heights);

    for (let i = 0; i < n; i++) {
      const x = mm((i * (W - T)) / (n - 1));
      const normal = mm(H - railTop - T - wave * (1 - heights[i] / max));
      const name = 'rib' + (i + 1);
      const min = Math.ceil(10 - normal);
      const limit = Math.floor(mm(H - railTop - T - normal));
      const value = (params[name] = Math.max(
        min,
        Math.min(limit, Number.isFinite(input[name]) ? Math.round(input[name]) : 0),
      ));
      const bow = mm(normal + value);
      ribs.push({ name, min, max: limit, value, x: x + T / 2, y: mm(H - railTop - bow - T) });

      // Flat bearing pads at both ends keep the curved ribs seated on the rails.
      const lower: Path = [
        [-D, railTop],
        ...sample(8, (u) => [-D + post + (D - 2 * post) * u, mm(railTop + bow * Math.sin(Math.PI * u) ** 2)]),
        [0, railTop],
      ];
      const profile: Path = [...lower, ...lower.slice().reverse().map(([y, z]): Point => [y, z + T])];
      part('rib_' + i, 'rib', wood, `${extrude(profile, T)}|rot(90,0,0)|rot(0,0,90)|move(${mm(x - W / 2)},0,0)`);
      paths.front.push(rect(x, H - railTop - bow - T, T, bow + T));
      paths.top.push(rect(x, 0, T, D));
      paths.side.push(profile.map(([y, z]) => [-y, H - z]));

      if (led) {
        const run = lower.slice(3, -3);
        const strip: Path = [...run.map(([y, z]): Point => [y, z - 7]), ...run.reverse()];
        part(
          'led_' + i,
          'hardware',
          light,
          `${extrude(strip, 12)}|rot(90,0,0)|rot(0,0,90)|move(${mm(x + (T - 12) / 2 - W / 2)},0,0)`,
        );
        paths.side.push(strip.map(([y, z]) => [-y, H - z]));
      }
    }
  } else {
    const r = radius;
    const a = W / 2 - T - r;
    const shoulder = H - wave - T - r;

    // Concentric returns meet the sinusoidal crown with horizontal tangents.
    const roof = (offset: number): Path => {
      const arc = (side: number) =>
        sample(12, (u) => {
          const angle = Math.PI * (side < 0 ? 1 - u / 2 : (1 - u) / 2);
          return [side * a + (r + offset) * Math.cos(angle), shoulder + (r + offset) * Math.sin(angle)];
        });
      const middle = sample(8, (u) => [-a + 2 * a * peak * u, H - wave - T + offset + wave * crest(peak * u)]);
      const end = sample(8, (u) => [
        -a + 2 * a * (peak + (1 - peak) * u),
        H - wave - T + offset + wave * crest(peak + (1 - peak) * u),
      ]);
      return [...arc(-1), ...middle.slice(1), ...end.slice(1), ...arc(1).slice(1)];
    };

    const outline: Path = [[-W / 2, 0], [-W / 2 + T, 0], ...roof(0), [W / 2 - T, 0], [W / 2, 0], ...roof(T).reverse()];
    const taper = Math.min(D * 0.28, wave);
    const depth = (u: number) => D - taper * (1 - crest(u));
    const edge = sample(trimSegments, (u) => [W * (u * peak - 0.5), -depth(u * peak)]).concat(
      sample(trimSegments, (u) => [
        W * (peak + u * (1 - peak) - 0.5),
        -depth(peak + u * (1 - peak)),
      ]).slice(1),
    );
    const section = extrude(outline, D + (taper ? 20 : 0)) + ' | rot(90,0,0)';

    if (taper) {
      const cutter: Path = [
        [-W / 2 - 20, 20],
        [W / 2 + 20, 20],
        [W / 2 + 20, -depth(1)],
        ...edge.slice(1, -1).reverse(),
        [-W / 2 - 20, -depth(0)],
      ];
      lines.push(`_front_trim = ${extrude(cutter.reverse(), H + 40)} | move(0,0,-20)`);
    }

    const opening = knob('OCULUS', 'Skylight diameter', 0, 0, Math.min(a * 1.5, D * 0.3));
    const bore = opening >= 20;
    const ring = knob('RING_LED', 'Luminous oculus ring', 0, 0, bore && led ? 1 : 0, '');
    const cy = mm(D * 0.31);
    if (bore) {
      lines.push(`_skylight = cyl(${opening / 2},${H + 40}) | move(0,${-cy},${H / 2})`);
    }
    part(
      'continuous_shell',
      'shell',
      white,
      section + (taper ? ' | intersect(_front_trim)' : '') + (bore ? ' | cut(_skylight)' : ''),
    );

    paths.front.push(elevation(outline));
    paths.top.push([[0, 0], ...edge.map(([x, y]): Point => [x + W / 2, -y]), [W, 0]]);
    paths.side.push(rect(0, 0, D, H));
    if (bore) {
      paths.top.push(
        sample(32, (u) => [
          W / 2 + (opening / 2) * Math.cos(u * Math.PI * 2),
          cy + (opening / 2) * Math.sin(u * Math.PI * 2),
        ]),
      );
    }
    if (led) {
      // Seat the entire rear edge on the soffit and retain the original -7 mm centerline.
      const strip: Path = [...roof(-14), ...roof(0).reverse()];
      const setBack = mm(depth(0) - 60);
      part('cove_led', 'hardware', light, extrude(strip, 16) + ` | rot(90,0,0) | move(0,${-setBack},0)`);
      paths.front.push(elevation(strip));
      paths.side.push(rect(setBack - 16, T, 16, H - T - shoulder));
    }
    if (ring) {
      // Clip a 10 mm-wide annulus to the same faceted soffit as the shell.
      // A flat washer would float on one side and cut the roof on the other.
      const outer = opening / 2 + 10;
      const seat: Path = [...roof(-10), ...roof(0).reverse()];
      lines.push(`_ring_seat = ${extrude(seat, D)} | rot(90,0,0)`);
      part(
        'oculus_ring_led', 'hardware', light,
        `cyl(${outer},${H + 40}) | move(0,${-cy},${H / 2}) | cut(_skylight) | intersect(_ring_seat)`,
        oculusRingLengthMm(opening, roof(0)),
      );
      paths.top.push(sample(32, (u) => [
        W / 2 + outer * Math.cos(2 * Math.PI * u),
        cy + outer * Math.sin(2 * Math.PI * u),
      ]));
    }
  }

  return { script: lines.join('\n'), params, paramSchema, paths, ribs, headroomMm };
}
