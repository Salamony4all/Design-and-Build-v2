import { extractHostWallContext } from './wall-context';
import { structureCad, type StructureDesign } from './structure-cad';

export type StructureMount = {
  face: 'front' | 'back' | 'top' | 'surround';
  offsetXmm: number;
  offsetYmm: number;
  offsetZmm: number;
};

export type StructureAddon = { hostId: string; design: StructureDesign; mount: StructureMount };

type Nodes = Record<string, unknown>;
type Node = Record<string, unknown>;
type Vec = [number, number, number];
type Pose = { position: Vec; rotation: Vec };
type Box = { x: number; z: number; y: number; yaw: number; width: number; depth: number; height: number };

function isStructureAddonNode(node: Node): boolean {
  const addon = (node.metadata as { structureAddon?: StructureAddon } | undefined)?.structureAddon;
  return (
    node.type === 'item' &&
    Boolean(addon?.mount) &&
    typeof addon?.hostId === 'string' &&
    Boolean(addon?.design?.params) &&
    (addon?.design?.kind === 'canopy' || addon?.design?.kind === 'shell')
  );
}

export function structureHostSize(nodes: Nodes, hostId: string, side: 'front' | 'back' = 'front') {
  const host = nodes[hostId] as Node | undefined;
  if (host?.type === 'wall') {
    const wall = extractHostWallContext(hostId, nodes as Record<string, Node>, side);
    if (!wall) return;
    const { wallLengthMm: width, wallHeightMm: height, wallThicknessMm: depth } = wall.context;
    return { width, height, depth };
  }
  if (host?.type !== 'item') return;
  const dims = (host.asset as Node | undefined)?.dimensions;
  if (!Array.isArray(dims)) return;
  const scale = Array.isArray(host.scale) ? host.scale : [1, 1, 1];
  const [width, height, depth] = [0, 1, 2].map((i) => Math.abs(scale[i]) * dims[i] * 1000);
  if ([width, height, depth].every((n) => Number.isFinite(n) && n > 0)) return { width, height, depth };
}

// Pascal children inherit the item's position and yaw. Its corrective asset
// scale affects only the mesh. Compare upright footprints in level coordinates.
function toLevel(nodes: Nodes, parent: unknown, box: Box) {
  const visited = new Set<string>();
  while (typeof parent === 'string') {
    const p = nodes[parent] as Node | undefined;
    if (p?.type !== 'item' || visited.has(parent)) break;
    visited.add(parent);
    const [x, y, z] = Array.isArray(p.position) ? p.position : [0, 0, 0];
    const yaw = Array.isArray(p.rotation) ? p.rotation[1] : 0;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    box = {
      ...box,
      yaw: box.yaw + yaw,
      y: y + box.y,
      x: x + c * box.x + s * box.z,
      z: z - s * box.x + c * box.z,
    };
    parent = p.parentId;
  }
  return { ...box, level: parent };
}

function overlaps(a: Box, b: Box) {
  if (a.y >= b.y + b.height || b.y >= a.y + a.height) return false;
  const radius = (box: Box, axis: number) =>
    (Math.abs(Math.cos(axis - box.yaw)) * box.width + Math.abs(Math.sin(axis - box.yaw)) * box.depth) / 2;
  return [a.yaw, b.yaw, a.yaw + Math.PI / 2, b.yaw + Math.PI / 2].every(
    (axis) =>
      Math.abs((b.x - a.x) * Math.cos(axis) - (b.z - a.z) * Math.sin(axis)) <
      radius(a, axis) + radius(b, axis) - 0.001,
  );
}

export function previewStructureMount(
  nodes: Nodes,
  hostId: string,
  design: StructureDesign,
  mount: StructureMount,
  itemId?: string,
) {
  const errors: string[] = [];
  const warnings: string[] = [];
  const pose: Pose = { position: [0, 0, 0], rotation: [0, 0, 0] };
  const result = { errors, warnings, ...pose };
  const host = nodes[hostId] as Node | undefined;
  const { face, offsetXmm: dx, offsetYmm: dy, offsetZmm: dz } = mount;
  const wallSide: 'front' | 'back' = face === 'back' ? 'back' : 'front';
  const size = structureHostSize(nodes, hostId, wallSide);
  const { W: rawW, D: rawD, H: rawH } = design.params;

  if (!host || !size || hostId === itemId) {
    errors.push('Select an existing wall or item with valid dimensions.');
  }
  if (![rawW, rawD, rawH].every((v) => Number.isFinite(v) && v > 0) || ![dx, dy, dz].every(Number.isFinite)) {
    errors.push('Enter valid dimensions and offsets.');
  }
  const side = face === 'front' || face === 'back';
  if (!side && (host?.type === 'wall' || (face !== 'top' && face !== 'surround'))) {
    errors.push('Choose a valid mounting face.');
  }
  if (design.kind !== 'canopy' && design.kind !== 'shell') {
    errors.push('Unknown structure type.');
  }
  if (!host || !size || errors.length) return result;

  // Resolve full clamped CAD defaults so clearance checks match the real 3D geometry.
  const cadResolved = structureCad(design);
  const resolved = cadResolved.params;
  const W = resolved.W;
  const D = resolved.D;
  const H = resolved.H;
  const T = resolved.T;
  const wave = resolved.WAVE;
  const radius = resolved.RADIUS;
  const platformH = cadResolved.platformHeightMm;

  const sign = face === 'back' ? -1 : 1;
  let x = (sign * dx) / 1000;
  let y = dy / 1000;
  let z = side ? (sign * (size.depth / 2 + dz)) / 1000 : (dz - D / 2) / 1000;
  let yaw = face === 'back' ? Math.PI : 0;
  let parent = hostId;

  if (side && dz < 0) warnings.push('The structure extends into its host.');

  if (host.type === 'wall') {
    const wall = extractHostWallContext(hostId, nodes as Record<string, Node>, wallSide)!;
    parent = wall.parentId ?? '';
    if (nodes[parent] == null) errors.push('The wall has no parent level.');
    if (wall.isCurved) {
      warnings.push('The rigid structure sits tangent to the curved wall. Check the end clearances.');
    }
    if (Math.abs(dx) + W / 2 > size.width / 2 || dy + H > size.height || dy < 0) {
      warnings.push('The structure extends past the wall boundary.');
    }
    const center = size.width / 2 + sign * dx;
    for (const op of wall.context.openingsMm) {
      if (center - W / 2 < op.u1 && center + W / 2 > op.u0 && dy < op.z1 && dy + H > op.z0) {
        warnings.push('Check clearance around the ' + op.kind + ' within the structure footprint.');
      }
    }
    const distance = sign * (wall.halfThicknessM + dz / 1000);
    x = wall.midX + x * Math.cos(wall.angle) + wall.nx * distance;
    z = wall.midZ + ((sign * dx) / 1000) * Math.sin(wall.angle) + wall.nz * distance;
    yaw -= wall.angle;
  } else if (face === 'top') {
    const surface = (host.asset as { surface?: { height?: number } }).surface?.height;
    y += typeof surface === 'number' ? surface * (Array.isArray(host.scale) ? host.scale[1] : 1) : size.height / 1000;
    if (Math.abs(dx) + W / 2 > size.width / 2 || Math.abs(dz) + D / 2 > size.depth / 2) {
      warnings.push('The structure overhangs the top of the item.');
    }
    if (dy < 0) warnings.push('The structure starts below the supporting surface.');
  } else if (face === 'surround') {
    let depthTooTight = D < size.depth + 2 * Math.abs(dz);
    let widthTooTight = false;
    let heightTooTight = false;

    if (design.kind === 'canopy') {
      if (cadResolved.supportStyle === 'sweeping_ribs') {
        const stemD = Math.min(Math.max(Math.round(T * 1.8), 110), Math.floor(D * 0.22));
        depthTooTight = D - stemD < size.depth + 2 * Math.abs(dz);
        widthTooTight = Math.abs(dx) + size.width / 2 > W / 2;
        heightTooTight = dy + (cadResolved.headroomMm ?? H) < size.height;
      } else {
        const support = resolved.SUPPORT ?? 2;
        const post = Math.min(T * 2, Math.floor(D * 0.23), Math.floor(W * 0.16));
        const rise = Math.min(radius * 0.6, H * 0.18);
        const railClearance = H - rise - wave - 2 * T - platformH;
        const leftPost = support !== 1 ? post : 0;
        const rightPost = support !== 0 ? post : 0;
        widthTooTight =
          dx - W / 2 + leftPost > -size.width / 2 || dx + W / 2 - rightPost < size.width / 2;
        heightTooTight = dy + railClearance < size.height;
      }
    } else {
      const innerHalf = W / 2 - T;
      const maxAbsX = Math.max(Math.abs(-size.width / 2 - dx), Math.abs(size.width / 2 - dx));
      widthTooTight = maxAbsX > innerHalf;
      const a = Math.max(0, innerHalf - radius);
      const trough = H - wave - T - platformH;
      const shoulderDrop =
        !widthTooTight && maxAbsX > a
          ? radius - Math.sqrt(Math.max(0, radius * radius - (maxAbsX - a) ** 2))
          : 0;
      heightTooTight = dy + trough - shoulderDrop < size.height;
    }

    if (widthTooTight || depthTooTight || heightTooTight) {
      warnings.push(
        'The host may not fit inside the structure. Check the supports and overhead clearance.',
      );
    }
  }

  result.position = [x, y, z];
  result.rotation = [0, yaw, 0];

  // The script projects forward from Z=0. The bounding box centre is D/2
  // ahead of the pivot. These are advisory envelopes, including empty spans.
  if (![x, y, z, yaw].every(Number.isFinite)) {
    errors.push('The host has an invalid transform.');
    return result;
  }

  const envelope = toLevel(nodes, parent, {
    x: x + (Math.sin(yaw) * D) / 2000,
    y,
    z: z + (Math.cos(yaw) * D) / 2000,
    width: W / 1000,
    depth: D / 1000,
    height: H / 1000,
    yaw,
  });

  for (const [id, raw] of Object.entries(nodes)) {
    const other = raw as Node;
    if (id === hostId || id === itemId || !other || other.visible === false) continue;
    // Avoid scanning every opening on every wall when only its bounds matter.
    const candidate = other.type === 'wall' ? { [id]: other } : nodes;
    const dims = structureHostSize(candidate, id);
    if (!dims) continue;
    const wall = other.type === 'wall' ? extractHostWallContext(id, candidate as Record<string, Node>) : null;
    const [ox, oy, oz] = Array.isArray(other.position) ? other.position : [0, 0, 0];
    const otherYaw = wall ? -wall.angle : Array.isArray(other.rotation) ? other.rotation[1] : 0;
    const isOtherStructure = isStructureAddonNode(other);
    const shiftX = isOtherStructure ? (Math.sin(otherYaw) * dims.depth) / 2000 : 0;
    const shiftZ = isOtherStructure ? (Math.cos(otherYaw) * dims.depth) / 2000 : 0;
    const box = toLevel(nodes, other.parentId, {
      x: (wall?.midX ?? ox) + shiftX,
      y: oy,
      z: (wall?.midZ ?? oz) + shiftZ,
      yaw: otherYaw,
      width: dims.width / 1000,
      depth: dims.depth / 1000,
      height: dims.height / 1000,
    });
    if (envelope.level === box.level && overlaps(envelope, box)) {
      warnings.push('Possible overlap with ' + (other.name || id) + '.');
    }
  }

  return result;
}
