type Scene = {
  nodes: Record<string, Record<string, unknown>>;
  updateNode: (id: string, patch: Record<string, unknown>) => void;
};

type Footprint = {
  id: string; level: string; x: number; y: number; z: number;
  angle: number; halfWidth: number; halfDepth: number; round: boolean;
};

const gap = .045;

// Asset dimensions already include the fitted GLB scale. The scene node can
// have an additional user scale. Work in the table's local X/Z plane.
function footprint(id: string, node: Record<string, unknown>): Footprint | null {
  const pos = node.position;
  const dims = (node.asset as { dimensions?: number[] })?.dimensions;
  if (!Array.isArray(pos) || !dims || typeof node.parentId !== 'string') return null;
  const scale = Array.isArray(node.scale) ? node.scale : [1,1,1];
  const w = Math.abs(dims[0]*scale[0]), d = Math.abs(dims[2]*scale[2]);
  const angle = Array.isArray(node.rotation) ? -node.rotation[1] : 0;
  if (!(w > 0 && d > 0) || ![...pos,w,d,angle].every(Number.isFinite)) return null;
  return { id, level: node.parentId, x:pos[0], y:pos[1], z:pos[2], angle,
    halfWidth:w/2, halfDepth:d/2, round:false };
}

function project(chair: Footprint, angle: number) {
  const delta = chair.angle-angle;
  return Math.abs(Math.cos(delta))*chair.halfWidth + Math.abs(Math.sin(delta))*chair.halfDepth;
}

function pushOut(chair: Footprint, table: Footprint) {
  if (chair.level !== table.level || Math.abs(chair.y-table.y) > .2) return;
  const dx = chair.x-table.x, dz = chair.z-table.z;
  const c = Math.cos(table.angle), s = Math.sin(table.angle);
  const u = dx*c + dz*s, v = dz*c - dx*s;
  let angle: number, distance: number;
  if (table.round) {
    angle = Math.atan2(dz,dx);
    const radius = Math.hypot(table.halfWidth*Math.cos(angle-table.angle), table.halfDepth*Math.sin(angle-table.angle));
    distance = radius + project(chair,angle) + gap - Math.hypot(dx,dz);
  } else {
    const across = table.halfWidth + project(chair,table.angle) + gap - Math.abs(u);
    const along = table.halfDepth + project(chair,table.angle+Math.PI/2) + gap - Math.abs(v);
    distance = Math.min(across,along);
    angle = table.angle + (across < along ? (u < 0 ? Math.PI : 0) : (v < 0 ? -Math.PI/2 : Math.PI/2));
  }
  if (distance <= .0001) return;
  chair.x += Math.cos(angle)*distance;
  chair.z += Math.sin(angle)*distance;
}

export function clearMeetingChairs(scene: Scene, changedIds?: ReadonlySet<string>) {
  const chairs: Footprint[] = [];
  const tables = new Map<string, Footprint>();
  const changedTables = new Set<string>();
  for (const [id,node] of Object.entries(scene.nodes)) {
    if (node.type !== 'item' || node.visible === false) continue;
    const meta = node.metadata as {kind?:string; subtype?:string; shape?:string; parentPieceId?:string;
      tiledBayCount?:number; tiledBayIndex?:number; modelSource?:{purpose?:string}};
    if (!meta) continue;
    const table = /^(meeting|boardroom|conference)-table$/.test(meta.subtype ?? '') ||
      meta.modelSource?.purpose === 'meeting-table';
    if (!table && !(/chair/.test(meta.subtype ?? '') ||
        (meta.kind === 'seat' && !/bench|stool|sofa|pouf/.test(meta.subtype ?? '')))) continue;
    const f = footprint(id,node);
    if (!f) continue;
    if (!table) { chairs.push(f); continue; }
    f.round = meta.shape === 'round';
    // Internal module seams are never exposed edges for seating.
    const key = meta.parentPieceId ? f.level + '/' + meta.parentPieceId : id;
    if (changedIds?.has(id)) changedTables.add(key);
    if (tables.has(key)) continue;
    if (meta.tiledBayCount && meta.tiledBayIndex !== undefined) {
      const offset = (meta.tiledBayCount - 1 - 2*meta.tiledBayIndex)*f.halfWidth;
      f.x += offset*Math.cos(f.angle);
      f.z += offset*Math.sin(f.angle);
      f.halfWidth *= meta.tiledBayCount;
    }
    tables.set(key,f);
  }
  for (const chair of chairs) {
    const {x,z} = chair;
    for (const [key,table] of tables) {
      if (changedIds && !changedIds.has(chair.id) && !changedTables.has(key)) continue;
      pushOut(chair,table);
    }
    if (x !== chair.x || z !== chair.z) scene.updateNode(chair.id,{position:[chair.x,chair.y,chair.z]});
  }
}
