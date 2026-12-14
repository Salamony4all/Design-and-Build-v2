// apps/design-build-editor/src/features/door-pilot/door-type-map.ts
// Maps extracted CAD/MuPDF/AI door classifications and architectural opening widths
// onto Pascal's native multi-leaf DoorNode properties (`doorType`, `leafCount`,
// `segments`, `contentPadding`) so double, French, sliding, and folding doors
// render with authentic multi-leaf geometry, twin center handles, and outer hinges.

export type PascalDoorType = 'hinged' | 'double' | 'french' | 'sliding' | 'folding';

/** Architectural width threshold (m) above which a hinged door is a 2-leaf double door. */
export const DOUBLE_DOOR_WIDTH_THRESHOLD_M = 1.32;

export interface DoorSegmentDef {
  type: 'panel' | 'glass' | 'empty';
  heightRatio: number;
  columnRatios: number[];
  dividerThickness: number;
  panelDepth: number;
  panelInset: number;
}

export interface PascalDoorRenderConfig {
  doorType: PascalDoorType;
  leafCount: 1 | 2 | 4;
  contentPadding: [number, number];
  segments: DoorSegmentDef[];
  frameThickness?: number;
  frameDepth?: number;
  threshold?: boolean;
  glazed?: boolean;
  slots?: Record<string, string>;
}

/** Sleek dark anodized aluminum frame + chrome hardware for architectural glass partition doors. */
export const GLASS_PARTITION_DOOR_SLOTS: Readonly<Record<string, string>> = {
  frame: 'library:preset-nearblack',
  panel: 'library:preset-nearblack',
  hardware: 'library:metal-chrome',
};

export const GLASS_PARTITION_FRAME_THICKNESS_M = 0.028;
export const GLASS_PARTITION_FRAME_DEPTH_M = 0.055;
export const GLASS_PARTITION_CONTENT_PADDING: [number, number] = [0.022, 0.022];

/**
 * Returns true when a Pascal WallNode (or raw extracted wall record) represents a
 * glass partition / glazed pod wall. Wooden or opaque solid panel doors must NEVER
 * be mounted on these walls — only frameless / slim-aluminum full-height glass doors.
 */
export function isGlassWallNode(wallNode: Record<string, unknown> | null | undefined): boolean {
  if (!wallNode || typeof wallNode !== 'object') return false;
  if (wallNode.glass === true) return true;
  if (wallNode.materialPreset === 'glass') return true;
  const mat = wallNode.material as { preset?: unknown; type?: unknown } | undefined;
  if (mat?.preset === 'glass' || mat?.type === 'glass') return true;
  const intMat = wallNode.interiorMaterial as { preset?: unknown } | undefined;
  const extMat = wallNode.exteriorMaterial as { preset?: unknown } | undefined;
  if (intMat?.preset === 'glass' || extMat?.preset === 'glass') return true;
  const meta = wallNode.metadata as Record<string, unknown> | undefined;
  if (meta) {
    if (meta.glass === true) return true;
    const cls = String(meta.wallClassification ?? '').toUpperCase();
    if (cls === 'GLASS_PARTITION' || cls === 'POD_GLAZING') return true;
    const manual = meta.manualWallTreatment as { surfaceMode?: unknown } | undefined;
    if (manual?.surfaceMode === 'clear-glass' || manual?.surfaceMode === 'fluted-glass') return true;
    const arch = meta.architecturalTreatment as { role?: unknown } | undefined;
    if (arch?.role === 'glazing-partition') return true;
  }
  return false;
}

export function isFullGlassDoorNode(doorNode: Record<string, unknown> | null | undefined): boolean {
  if (!doorNode || typeof doorNode !== 'object') return false;
  const segs = Array.isArray(doorNode.segments) ? (doorNode.segments as { type?: unknown }[]) : [];
  if (segs.length === 0) return false;
  return segs.every((s) => s?.type === 'glass');
}

export const DOUBLE_PANEL_SEGMENTS: DoorSegmentDef[] = [
  {
    type: 'panel',
    heightRatio: 0.42,
    columnRatios: [1],
    dividerThickness: 0.03,
    panelDepth: 0.014,
    panelInset: 0.055,
  },
  {
    type: 'panel',
    heightRatio: 0.58,
    columnRatios: [1],
    dividerThickness: 0.03,
    panelDepth: 0.014,
    panelInset: 0.055,
  },
];

export const FRENCH_GLASS_SEGMENTS: DoorSegmentDef[] = [
  {
    type: 'glass',
    heightRatio: 0.72,
    columnRatios: [1],
    dividerThickness: 0.03,
    panelDepth: 0.01,
    panelInset: 0.04,
  },
  {
    type: 'panel',
    heightRatio: 0.28,
    columnRatios: [1],
    dividerThickness: 0.03,
    panelDepth: 0.012,
    panelInset: 0.05,
  },
];

export const FULL_GLASS_SEGMENTS: DoorSegmentDef[] = [
  {
    type: 'glass',
    heightRatio: 1,
    columnRatios: [1],
    dividerThickness: 0.03,
    panelDepth: 0.01,
    panelInset: 0.04,
  },
];

export const SINGLE_PANEL_SEGMENTS: DoorSegmentDef[] = [
  {
    type: 'panel',
    heightRatio: 0.4,
    columnRatios: [1],
    dividerThickness: 0.03,
    panelDepth: 0.01,
    panelInset: 0.04,
  },
  {
    type: 'panel',
    heightRatio: 0.6,
    columnRatios: [1],
    dividerThickness: 0.03,
    panelDepth: 0.01,
    panelInset: 0.04,
  },
];

export function resolvePascalDoorRenderConfig(opts: {
  rawDoorType?: string | null;
  widthM?: number | null;
  glazed?: boolean;
  hostedOnGlassPartition?: boolean;
}): PascalDoorRenderConfig {
  const raw = String(opts.rawDoorType ?? '').trim().toLowerCase();
  const widthM = typeof opts.widthM === 'number' && Number.isFinite(opts.widthM) ? opts.widthM : 0.9;
  const onGlass = opts.hostedOnGlassPartition === true;
  const glazed = onGlass || opts.glazed === true || /glass|glazed/.test(raw);
  const glassFinish = onGlass
    ? {
        frameThickness: GLASS_PARTITION_FRAME_THICKNESS_M,
        frameDepth: GLASS_PARTITION_FRAME_DEPTH_M,
        threshold: false,
        glazed: true,
        slots: { ...GLASS_PARTITION_DOOR_SLOTS },
      }
    : glazed
      ? { glazed: true }
      : {};

  if (/sliding|pocket|barn/.test(raw)) {
    return {
      doorType: 'sliding',
      leafCount: 2,
      contentPadding: onGlass ? GLASS_PARTITION_CONTENT_PADDING : [0.045, 0.045],
      segments: glazed ? FULL_GLASS_SEGMENTS : FRENCH_GLASS_SEGMENTS,
      ...glassFinish,
    };
  }
  if (/folding|bi[- ]?fold/.test(raw)) {
    return {
      doorType: 'folding',
      leafCount: widthM >= 1.6 ? 4 : 2,
      contentPadding: onGlass ? GLASS_PARTITION_CONTENT_PADDING : [0.045, 0.045],
      segments: onGlass ? FULL_GLASS_SEGMENTS : glazed ? FRENCH_GLASS_SEGMENTS : DOUBLE_PANEL_SEGMENTS,
      ...glassFinish,
    };
  }
  if (/french/.test(raw)) {
    return {
      doorType: 'french',
      leafCount: 2,
      contentPadding: onGlass ? GLASS_PARTITION_CONTENT_PADDING : [0.055, 0.05],
      segments: onGlass ? FULL_GLASS_SEGMENTS : FRENCH_GLASS_SEGMENTS,
      ...glassFinish,
    };
  }
  const isDouble =
    /double|pair|twin|2[- ]?leaf|two[- ]?leaf/.test(raw) || widthM >= DOUBLE_DOOR_WIDTH_THRESHOLD_M;
  if (isDouble) {
    return {
      doorType: glazed ? 'french' : 'double',
      leafCount: 2,
      contentPadding: onGlass ? GLASS_PARTITION_CONTENT_PADDING : [0.055, 0.05],
      segments: glazed ? FULL_GLASS_SEGMENTS : DOUBLE_PANEL_SEGMENTS,
      ...glassFinish,
    };
  }
  return {
    doorType: 'hinged',
    leafCount: 1,
    contentPadding: onGlass ? GLASS_PARTITION_CONTENT_PADDING : [0.04, 0.04],
    segments: glazed ? FULL_GLASS_SEGMENTS : SINGLE_PANEL_SEGMENTS,
    ...glassFinish,
  };
}

/**
 * Upgrades any already-loaded Pascal `DoorNode`:
 *  1) Any door hosted on a glass partition wall is ALWAYS converted to a sleek full-height
 *     glass door (slim anodized frame, full glass leaf, zero opaque wooden panels).
 *  2) Any door whose extracted type was double OR whose architectural width >= 1.32 m is
 *     upgraded from single-leaf (`hinged`) to Pascal's native symmetrical 2-leaf `double`/`french`.
 * Marks upgraded nodes dirty so `DoorSystem` re-renders immediately.
 */
export function upgradeWideDoorsInScene(scene: {
  nodes?: Record<string, Record<string, unknown>>;
  updateNode?: (id: string, patch: Record<string, unknown>) => void;
  dirtyNodes?: Set<string>;
}): number {
  const nodes = scene.nodes;
  if (!nodes || typeof scene.updateNode !== 'function') return 0;
  let upgraded = 0;
  for (const [id, node] of Object.entries(nodes)) {
    if (!node || node.type !== 'door') continue;
    if (node.openingKind === 'opening') continue;
    const currentType = typeof node.doorType === 'string' ? node.doorType : 'hinged';
    const meta = (node.metadata ?? {}) as Record<string, unknown>;
    const parentWallId =
      typeof node.parentId === 'string'
        ? node.parentId
        : typeof node.wallId === 'string'
          ? node.wallId
          : undefined;
    const parentWall = parentWallId ? nodes[parentWallId] : undefined;
    const hostIsGlass = isGlassWallNode(parentWall);

    const widthM = typeof node.width === 'number' && Number.isFinite(node.width) ? node.width : 0.9;
    const rawExtracted =
      typeof meta.extractedDoorType === 'string'
        ? meta.extractedDoorType
        : typeof meta.doorType === 'string'
          ? meta.doorType
          : typeof node.name === 'string'
            ? node.name
            : '';
    const alreadyFullGlass = isFullGlassDoorNode(node);

    // 1. Glass partition enforcement: NEVER allow opaque wooden/panel doors on a glass partition.
    if (hostIsGlass) {
      const currentSlots = (node.slots ?? {}) as Record<string, unknown>;
      const hasGlassFrame =
        alreadyFullGlass &&
        typeof node.frameThickness === 'number' &&
        node.frameThickness <= 0.035 &&
        Boolean(currentSlots.frame) &&
        meta.hostedOnGlassPartition === true;
      const needsWidthUpgrade =
        currentType === 'hinged' &&
        meta.userEditedDoorType !== true &&
        (/double|pair|twin|2[- ]?leaf|two[- ]?leaf/i.test(rawExtracted) || widthM >= DOUBLE_DOOR_WIDTH_THRESHOLD_M);
      if (!hasGlassFrame || needsWidthUpgrade) {
        const effectiveRawType =
          currentType === 'sliding' || currentType === 'folding'
            ? currentType
            : currentType === 'double' || currentType === 'french'
              ? 'double'
              : rawExtracted;
        const cfg = resolvePascalDoorRenderConfig({
          rawDoorType: effectiveRawType,
          widthM,
          glazed: true,
          hostedOnGlassPartition: true,
        });
        scene.updateNode(id, {
          doorType: cfg.doorType,
          leafCount: cfg.leafCount,
          contentPadding: cfg.contentPadding,
          segments: cfg.segments,
          frameThickness: cfg.frameThickness ?? GLASS_PARTITION_FRAME_THICKNESS_M,
          frameDepth: cfg.frameDepth ?? GLASS_PARTITION_FRAME_DEPTH_M,
          threshold: false,
          slots: { ...GLASS_PARTITION_DOOR_SLOTS },
          handle: true,
          handleHeight: typeof node.handleHeight === 'number' ? node.handleHeight : 1.05,
          metadata: {
            ...meta,
            glazed: true,
            hostedOnGlassPartition: true,
            doorMaterial: 'glass',
          },
        });
        scene.dirtyNodes?.add(id);
        if (parentWallId) scene.dirtyNodes?.add(parentWallId);
        upgraded++;
      }
      continue;
    }

    // 2. Standard solid-wall wide-door auto-upgrade (respects manual user edits).
    if (currentType !== 'hinged') continue;
    if (meta.userEditedDoorType === true) continue;

    const cfg = resolvePascalDoorRenderConfig({ rawDoorType: rawExtracted, widthM, glazed: alreadyFullGlass });
    if (cfg.doorType === 'hinged') continue;

    scene.updateNode(id, {
      doorType: cfg.doorType,
      leafCount: cfg.leafCount,
      contentPadding: cfg.contentPadding,
      segments: cfg.segments,
      handle: true,
      handleHeight: typeof node.handleHeight === 'number' ? node.handleHeight : 1.05,
    });
    scene.dirtyNodes?.add(id);
    upgraded++;
  }
  return upgraded;
}
