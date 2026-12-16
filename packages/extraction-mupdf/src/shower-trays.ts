import type { Bounds, MuVector, Vec2 } from './vector-device';
import type { FurniturePiece, FurnitureText } from './furniture-blocks';

// Four slopes drawn from the tray corners to the edges of a drain. The SH label
// can sit just outside the tray. A door swing, a diagonal hatch or text alone
// cannot supply these four measured corners.
export function labelledShowerTrays(
  vectors: readonly MuVector[],
  texts: readonly FurnitureText[],
  m: number,
  claimed?: ReadonlySet<string>,
  within?: Bounds | null,
) {
  const labels = texts.filter((t) => /^(sh\.?|shwr|shower)$/i.test(t.text.trim()));
  const trays: FurniturePiece[] = [];
  if (!labels.length || !(m > 0)) return trays;
  type Slope = { id: string; a: Vec2; b: Vec2 };
  const slopes: Slope[] = [];
  for (const v of vectors) {
    if (
      v.sourceRootId ||
      v.operation !== 'stroke-path' ||
      v.subpaths?.length !== 1 ||
      v.subpaths[0].length !== 2 ||
      v.dashes?.length ||
      claimed?.has(v.id.split(':')[0])
    )
      continue;
    const [a, b] = v.subpaths[0];
    const w = Math.abs(a.x - b.x) * m,
      d = Math.abs(a.y - b.y) * m;
    if (Math.min(w, d) < 0.075 || Math.max(w, d) > 1.35) continue;
    slopes.push({ id: v.id, a, b });
  }
  const same = (a: number, b: number) => Math.abs(a - b) * m < 0.02;
  for (const t of labels) {
    const x = t.x + t.w / 2,
      y = t.y + t.h / 2;
    const local = slopes.filter((s) => Math.abs(s.a.x - x) * m < 2 && Math.abs(s.a.y - y) * m < 2);
    if (local.length > 300) continue;
    const corners: Record<string, Slope>[] = [{}, {}, {}, {}];
    for (const s of local)
      for (const [a, b] of [
        [s.a, s.b],
        [s.b, s.a],
      ]) {
        const k = (a.x < b.x ? 0 : 1) + (a.y < b.y ? 0 : 2);
        corners[k][[a.x, a.y, b.x, b.y].join(',')] = { id: s.id, a, b };
      }
    const [tl, tr, bl, br] = corners.map((c) => Object.values(c));
    for (const left of tl)
      for (const right of tr) {
        const w = (right.a.x - left.a.x) * m;
        if (
          w < 0.65 ||
          w > 1.8 ||
          !same(left.a.y, right.a.y) ||
          !same(left.b.y, right.b.y) ||
          (right.b.x - left.b.x) * m < 0.04 ||
          (right.b.x - left.b.x) * m > 0.25
        )
          continue;
        for (const low of bl) {
          const d = (low.a.y - left.a.y) * m;
          if (
            d < 0.65 ||
            d > 1.8 ||
            !same(low.a.x, left.a.x) ||
            !same(low.b.x, left.b.x) ||
            (low.b.y - left.b.y) * m < 0.04 ||
            (low.b.y - left.b.y) * m > 0.25
          )
            continue;
          const last = br.find(
            (q) =>
              same(q.a.x, right.a.x) && same(q.a.y, low.a.y) && same(q.b.x, right.b.x) && same(q.b.y, low.b.y),
          );
          if (!last) continue;
          const center = { x: (left.a.x + right.a.x) / 2, y: (left.a.y + low.a.y) / 2 };
          if (
            Math.hypot(center.x - x, center.y - y) * m > Math.max(w, d) * 0.94 ||
            (within &&
              (center.x < within[0] || center.y < within[1] || center.x > within[2] || center.y > within[3])) ||
            trays.some((p) => Math.hypot(p.center.x - center.x, p.center.y - center.y) * m < 0.45)
          )
            continue;
          const vectorIds = [left.id, right.id, low.id, last.id];
          if (new Set(vectorIds).size !== 4) continue;
          trays.push({
            id: '',
            typeId: '',
            kind: 'sanitary',
            subtype: 'shower',
            family: 'sanitary',
            room: 'wc',
            sourceMode: 'broad',
            layer: 'SHOWER-TRAY',
            shape: 'rect',
            outline: [left.a, right.a, last.a, low.a],
            center,
            vectorIds,
            widthM: Math.max(w, d),
            depthM: Math.min(w, d),
            heightM: 2.05,
            areaM2: w * d,
            angle: w >= d ? 0 : Math.PI / 2,
            label: t.text,
            confidence: 0.97,
            furnitureP: 0.97,
            metrics: {
              busy: 0,
              fill: 1,
              solidity: 1,
              circularity: (Math.PI * w * d) / (w + d) ** 2,
              corners: 4,
              bandM: 0,
            },
          });
        }
      }
  }
  return trays;
}
