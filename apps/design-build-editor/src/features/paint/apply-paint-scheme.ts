/**
 * Paints the model's walls with the room paint scheme. Uses the same wall finish
 * as a hand-picked paint, so the walls show the colour in 3D and the render prompt
 * names it for the walls in view. Walls the user finished by hand, glass and clad
 * walls are left alone.
 */
import { getPascalStores } from 'design-build-simplified-viewer-shell';
import {
  applyManualWallTreatment,
  isGlassWall,
  type ManualWallTreatment,
  type WallLikeNode,
} from '../furniture/architectural-features';
import { planPaintScheme, type PaintPiece, type PaintWall, type WallPaint } from './paint-scheme';

function sceneWalls(): WallLikeNode[] {
  try {
    const stores = getPascalStores() as unknown as { useScene?: { getState: () => { nodes?: Record<string, WallLikeNode> } } };
    return Object.values(stores.useScene?.getState()?.nodes ?? {}).filter(
      (n): n is WallLikeNode => !!n && n.type === 'wall' && n.visible !== false && Array.isArray(n.start) && Array.isArray(n.end),
    );
  } catch {
    return [];
  }
}

/** Walls that hold a window (windows are their walls' children in the scene). */
function windowWalls(): Set<string> {
  try {
    const stores = getPascalStores() as unknown as { useScene?: { getState: () => { nodes?: Record<string, { type?: string; parentId?: string | null } | undefined> } } };
    const out = new Set<string>();
    for (const n of Object.values(stores.useScene?.getState()?.nodes ?? {})) if (n?.type === 'window' && n.parentId) out.add(n.parentId);
    return out;
  } catch {
    return new Set();
  }
}

const isHandFinished = (w: WallLikeNode) => {
  const t = w.metadata?.manualWallTreatment as ManualWallTreatment | undefined;
  if (t?.paintAuto) return false;
  return (!!t && Object.keys(t).length > 0) || !!w.metadata?.architecturalTreatment;
};

export function applyRoomPaintScheme(pieces: readonly PaintPiece[]): WallPaint[] {
  const nodes = sceneWalls();
  if (!nodes.length) return [];
  const glazed = windowWalls();
  const walls: PaintWall[] = nodes.map((w) => ({
    id: w.id,
    start: w.start!,
    end: w.end!,
    skip: isGlassWall(w) || isHandFinished(w) || !!w.metadata?.podId || !!w.metadata?.workstationDivider,
    curved: Math.abs(w.curveOffset ?? 0) > 0.02,
    ...(glazed.has(w.id) ? { windows: true } : {}),
  }));
  const plan = planPaintScheme(pieces, walls);
  // One call per colour and role keeps undo to a few steps.
  const groups = new Map<string, WallPaint[]>();
  for (const p of plan) {
    const key = `${p.colour.hex}|${p.colour.sheen}|${p.role}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  for (const list of groups.values()) {
    const { colour, role } = list[0];
    applyManualWallTreatment(
      list.map((p) => p.wallId),
      { surfaceMode: 'paint', paintHex: colour.hex, primaryHex: colour.hex, paintSheen: colour.sheen, side: 'both', paintRole: role, paintAuto: true },
    );
  }
  return plan;
}
