import * as THREE from 'three';
import type { PlanFurniturePiece } from './plan-furniture';
import { buildWallSurfaceMaterialPatch, isGlassWall, type WallLikeNode } from './architectural-features';

type Point = { x: number; y: number };
type Span = { a: Point; b: Point };
type Panel = Span & { color: string; top: number };
type Desk = Pick<PlanFurniturePiece, 'id' | 'kind' | 'subtype' | 'roomLabel' | 'centerM' | 'outlineM'>;
type SceneNode = WallLikeNode & { parentId?: string; wallId?: string };

/** Record the real panel runs before the generated workstation is exported to GLB.
 * Mesh transforms include the handedness of corner desks and the rotation of bench rows. */
export function workstationPanels(model: THREE.Object3D, center: Point): Panel[] {
  const panels: Panel[] = [];
  model.updateMatrixWorld(true);
  model.traverse(obj => {
    const mesh = obj as THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
    if (!mesh.isMesh || mesh.material?.name !== 'workstation-acoustic-felt' || mesh.geometry.type !== 'BoxGeometry') return;
    const { width, height, depth } = mesh.geometry.parameters;
    const top = new THREE.Vector3(0, height / 2, 0).applyMatrix4(mesh.matrixWorld).y;
    if (top < 0.9) return; // Under-desk modesty panel
    const end = (k: number) => {
      const p = new THREE.Vector3(width > depth ? k * width : 0, 0, depth > width ? k * depth : 0).applyMatrix4(mesh.matrixWorld);
      return { x: center.x + p.x, y: center.y + p.z };
    };
    panels.push({ a: end(-0.5), b: end(0.5), top, color: '#' + mesh.material.color.getHexString() });
  });
  return panels;
}

type Interval = [number, number];
function covered(runs: Interval[]) {
  let total = 0, right = 0;
  for (const [lo, hi] of runs.sort((a, b) => a[0] - b[0])) {
    total += Math.max(0, hi - Math.max(right, lo));
    right = Math.max(right, hi);
  }
  return total;
}

/** Wall extraction runs first. Only resolve the thin lines once the corresponding
 * desk outlines, installed models and opening hosts are known. Keep source ids for
 * the drawing audit and never count a bundled panel as building work. */
export function resolveWorkstationDividers(
  nodes: Record<string, Record<string, unknown>>,
  pieces: readonly Desk[],
  level: string,
  update: (id: string, patch: Record<string, unknown>) => void,
) {
  const all = Object.values(nodes) as unknown as SceneNode[];
  const hosts = new Set(all.filter(n => n.type === 'door' || n.type === 'window').flatMap(n => [n.parentId, n.wallId]));
  const walls = all.filter(n => n.type === 'wall' && n.parentId === level && n.start && n.end);
  const installed = new Map(all.filter(n => n.type === 'item' && n.visible !== false && n.parentId === level &&
    n.metadata?.source === 'plan-furniture').map(n => [n.metadata?.pieceId, n.metadata]));
  const desks = pieces.filter(p => installed.has(p.id) && (p.kind === 'desk' || p.subtype === 'workstation') &&
    !/counter|kiosk/.test(p.subtype ?? '') && p.outlineM?.length >= 3);
  if (!desks.length) return;
  const structural = walls.filter(w => (w.thickness ?? 1) > 0.065 || isGlassWall(w) || hosts.has(w.id) || w.metadata?.perimeter);
  const anchored = ([x, y]: [number, number]) => structural.some(w => {
    const [ax, ay] = w.start!, [bx, by] = w.end!;
    const dx = bx - ax, dy = by - ay;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - ax - dx * t, y - ay - dy * t) <= (w.thickness ?? 0.12) / 2 + 0.06;
  });
  for (const wall of walls) {
    const meta = wall.metadata ?? {};
    const autoPaint = (meta.manualWallTreatment as { paintAuto?: boolean } | undefined)?.paintAuto;
    if (!meta.physicalWallId || meta.perimeter || meta.perimeterContribution || meta.podId || meta.glass ||
        isGlassWall(wall) || hosts.has(wall.id) || wall.children?.length || wall.curveOffset ||
        (meta.wallClassification && !meta.workstationDivider) || (wall.visible === false && !meta.workstationDivider) ||
        (!autoPaint && (meta.manualWallTreatment || meta.architecturalTreatment)) ||
        !(wall.thickness && wall.thickness > 0 && wall.thickness <= 0.065)) continue;
    const [x, y] = wall.start!, [bx, by] = wall.end!;
    const length = Math.hypot(bx - x, by - y);
    if (length < 0.6 || length > 5.8 || (anchored(wall.start!) && anchored(wall.end!))) continue;
    const dx = (bx - x) / length, dy = (by - y) / length;
    const across = (p: Point) => (p.y - y) * dx - (p.x - x) * dy;
    const along = (p: Point) => (p.x - x) * dx + (p.y - y) * dy;
    const interval = (a: Point, b: Point): Interval | null => {
      if (Math.max(Math.abs(across(a)), Math.abs(across(b))) > 0.12) return null;
      const u = along(a), v = along(b);
      if (Math.abs(across(a) - across(b)) > 0.08 * Math.abs(u - v)) return null;
      const lo = Math.max(0, Math.min(u, v)), hi = Math.min(length, Math.max(u, v));
      return hi - lo >= 0.3 ? [lo, hi] : null;
    };
    const edges: Interval[] = [], screens: Interval[] = [];
    const neighbors = new Set<string>();
    let left = false, right = false, workstation = false;
    let panel: Panel | undefined;
    for (const desk of desks) {
      const item = installed.get(desk.id);
      let touches = false;
      for (const p of (item?.workstationPanels as Panel[] | undefined) ?? []) {
        const run = interval(p.a, p.b);
        if (!run) continue;
        screens.push(run);
        panel ??= p;
        touches = true;
      }
      desk.outlineM.forEach((a, i, pts) => {
        const run = interval(a, pts[(i + 1) % pts.length]);
        if (run) { edges.push(run); touches = true; }
      });
      if (!touches) continue;
      neighbors.add(desk.id);
      left ||= across(desk.centerM) < -0.15;
      right ||= across(desk.centerM) > 0.15;
      workstation ||= /workstation|cubicle|open office/i.test([desk.subtype, desk.roomLabel].join(' '));
    }
    // Two desks merely close to a real wall are insufficient. Require sustained
    // parallel overlap and either opposing desks or a row of built-in screens.
    const duplicate = covered(screens) >= length * 0.8;
    const sharedRun = neighbors.size >= 2 && (duplicate || (workstation && left && right && covered(edges) >= length * 0.75));
    const singleRun = neighbors.size === 1 && workstation && duplicate && !anchored(wall.start!) && !anchored(wall.end!);
    if (!meta.workstationDivider && !sharedRun && !singleRun) continue;
    const height = panel?.top ?? 1.1;
    const color = panel?.color ?? '#7d8b99';
    if (meta.workstationDivider && !autoPaint && wall.visible === !duplicate && wall.height === height &&
        wall.material?.properties?.color === color) continue;
    const metadata: Record<string, unknown> = { ...meta, workstationDivider: true, wallClassification: 'WORKSTATION_DIVIDER' };
    if (autoPaint) {
      delete metadata.manualWallTreatment;
      delete metadata.architecturalTreatment;
    }
    update(wall.id, {
      name: 'Workstation acoustic divider',
      visible: !duplicate,
      height,
      metadata,
      ...buildWallSurfaceMaterialPatch(wall, 'both', {
        preset: 'custom',
        properties: { color, roughness: 0.9, metalness: 0, side: 'double' },
      }),
    });
  }
}
