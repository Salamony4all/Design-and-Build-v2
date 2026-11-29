/**
 * Wash basins taken for WCs.
 *
 * A WC's pan stands out from the wall about 0.6 m with its cistern (about 0.5 m hung on the
 * wall), its long side square to the wall. A basin is wider than it is deep: its long side
 * lies along the wall. So a "WC" no longer than 0.58 m whose long side stands along a wall,
 * and whose ends do not, is a basin (a row of wall-hung basins in a washroom reads as WCs
 * otherwise: round bowls with taps, much like a pan seen from above).
 */
import type { Vec2 } from './vector-device';

export interface SanitaryPiece {
  kind: string;
  subtype?: string;
  center: Vec2;
  /** Direction of the long side, page radians. */
  angle: number;
  widthM: number;
  depthM: number;
}

export interface SanitaryWall { a: Vec2; b: Vec2; t?: number }

/** Longest a WC's footprint can be and still be a basin's. */
const BASIN_MAX_M = 0.58;

/** Indices of the pieces called WCs that are wash basins. */
export function basinsTakenForWcs(pieces: readonly SanitaryPiece[], walls: readonly SanitaryWall[], mPerPt: number): number[] {
  const pt = (m: number) => m / mPerPt;
  const faces: { a: Vec2; ux: number; uy: number; len: number }[] = [];
  for (const w of walls) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (!(L > 0)) continue;
    const ux = (w.b.x - w.a.x) / L, uy = (w.b.y - w.a.y) / L, half = (w.t ?? 0) / 2;
    for (const k of half > 0 ? [1, -1] : [0]) faces.push({ a: { x: w.a.x - uy * half * k, y: w.a.y + ux * half * k }, ux, uy, len: L });
  }
  // Is the side through p, running along (dx, dy), against a wall face?
  const against = (p: Vec2, dx: number, dy: number) => faces.some((f) => {
    if (Math.abs(dx * f.uy - dy * f.ux) > 0.17) return false;
    const s = (p.x - f.a.x) * f.ux + (p.y - f.a.y) * f.uy;
    if (s < -pt(0.05) || s > f.len + pt(0.05)) return false;
    return Math.abs((p.x - f.a.x) * -f.uy + (p.y - f.a.y) * f.ux) <= pt(0.12);
  });
  const out: number[] = [];
  pieces.forEach((p, i) => {
    if (p.kind !== 'sanitary' || p.subtype !== 'wc') return;
    if (Math.max(p.widthM, p.depthM) > BASIN_MAX_M) return;
    const ux = Math.cos(p.angle), uy = Math.sin(p.angle), nx = -uy, ny = ux;
    const hw = pt(p.widthM) / 2, hd = pt(p.depthM) / 2;
    const longSide = [1, -1].some((k) => against({ x: p.center.x + nx * hd * k, y: p.center.y + ny * hd * k }, ux, uy));
    const end = [1, -1].some((k) => against({ x: p.center.x + ux * hw * k, y: p.center.y + uy * hw * k }, nx, ny));
    if (longSide && !end) out.push(i);
  });
  return out;
}
