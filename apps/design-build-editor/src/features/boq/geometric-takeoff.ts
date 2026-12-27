// features/boq/geometric-takeoff.ts
// Computes pure 3D geometric surface takeoffs from the live Pascal scene graph
// (walls, curved arcs, glass partitions, floor slabs, doors, windows, furniture).
// Always honors the pilot-window exclusion predicate (`isPilotCommercialExcluded`).

import { isPilotCommercialExcluded } from '../window-pilot/install-pilot-windows';
import type { PlanFurniture } from '../furniture/plan-furniture';
import {
  analyzeEnclosedFloorGeometry,
  buildBotanicalFeatureWallBoqRows,
  buildStructureAddonBoqRows,
  type DetectedRoom,
  type EnclosedColumnInput,
  type EnclosedDoorInput,
  type EnclosedItemInput,
  type EnclosedWallInput,
  type FeatureWallBoqRow,
  type StructureAddonBoqRow,
} from 'design-build-export-services';

export interface GeometricTakeoff {
  netFloorAreaM2: number;
  ceilingAreaM2: number;
  /** Gross enclosed building footprint (net internal + solid wall footprints), when walls form closed spaces. */
  grossEnclosedAreaM2?: number;
  /** Deducted solid wall & column footprint area (m²). */
  wallFootprintAreaM2?: number;
  /** Wet-room (WC/washroom/pantry) net internal floor area (m²). */
  wetFloorAreaM2?: number;
  /** Dry-room net internal floor area (m²). */
  dryFloorAreaM2?: number;
  /** Raw slab polygon / bounding ROI area before net deductions (m²). */
  slabBoxAreaM2?: number;
  /** Number of Pascal floor slabs measured across the session. */
  slabCount?: number;
  /** Additional open/plaza slab area outside enclosed walls (m²). */
  openSlabAreaM2?: number;
  /** Total floor/plinth area contributed by custom built 3D booths/pavilions in the session (m²). */
  boothFloorAreaM2?: number;
  /** Count of enclosed rooms detected by 2D wall-enclosure analysis. */
  roomCount?: number;
  /** How floor/ceiling areas were measured. */
  measurementMethod?: 'enclosed-rooms' | 'slab-polygon' | 'envelope-fallback';
  /** Detected enclosed rooms (for audit & shop-drawing room tags). */
  rooms?: DetectedRoom[];
  solidWallLengthLm: number;
  solidWallGrossAreaM2: number;
  solidWallNetPaintAreaM2: number;
  curvedSolidWallLengthLm: number;
  curvedSolidWallAreaM2: number;
  glassPartitionLengthLm: number;
  glassPartitionAreaM2: number;
  skirtingLengthLm: number;
  wallsTotalCount: number;
  doors: {
    total: number;
    single: number;
    double: number;
    podGlass: number;
    totalWidthLm: number;
    totalAreaM2: number;
  };
  windows: {
    total: number;
    totalWidthLm: number;
    totalAreaM2: number;
  };
  columnsCount: number;
  furnitureTotalCount: number;
  sanitaryCounts: {
    wc: number;
    basin: number;
    shower: number;
    bathtub: number;
    urinal: number;
  };
  furnitureGroups: {
    typeId: string;
    kind: string;
    subtype?: string;
    shape: string;
    count: number;
    widthM: number;
    depthM: number;
    isJoinery: boolean;
  }[];
  /** Deterministic Division 2 BOQ rows for saved Sculta Structure Add-ons (Canopy / Shell). */
  structureAddonBoq?: StructureAddonBoqRow[];
  /** Deterministic Division 2 BOQ rows for saved Sculta Medallion / Botanical Feature Walls. */
  featureWallAddonBoq?: FeatureWallBoqRow[];
  /** Deterministic Division 2 BOQ rows for completed custom AI/Sculta built booths & pavilions in the session. */
  customBoothBoq?: StandaloneBoqRow[];
  /** Non-contracted provisional rows for paused or in-progress AI booth builds (excluded from final pricing). */
  provisionalBoothBoq?: StandaloneBoqRow[];
}

export interface StandaloneBoqRow {
  id: string;
  sn: string;
  code: string;
  division: 'furniture' | 'joinery' | 'fitout';
  category: string;
  brand: string;
  model: string;
  description: string;
  qty: number;
  unit: string;
  rate: number;
  amount: number;
  basis: string;
  finishes: { role: string; code: string; name: string; hex: string }[];
  dimensionsMm?: string;
  leadTimeDays?: number;
  /**
   * What this line counts in the model, for the annotated plan: `type:<typeId>` for drawn
   * furniture types, `sub:<subtype>` for sanitary fittings (wc, basin, shower, bathtub, urinal).
   */
  tagKeys?: string[];
  /** Where the line's product and price come from when not the takeoff (BOQ Flow's match). */
  source?: string;
}

const r2 = (v: number): number => Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;
const nVal = (v: unknown, fb = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
};

function arcWallLengthM(chordLen: number, sagitta: number): number {
  const absS = Math.abs(sagitta);
  if (!(chordLen > 0) || absS < 1e-4) return chordLen;
  const half = chordLen / 2;
  const R = (half * half + absS * absS) / (2 * absS);
  const theta = 2 * Math.asin(Math.min(1, half / R));
  return Math.max(chordLen, R * theta);
}

function shoelaceArea(pts: readonly [number, number][]): number {
  if (!Array.isArray(pts) || pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    sum += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  }
  return Math.abs(sum) / 2;
}

export function computeSceneGeometricTakeoff(
  rawNodes: Record<string, unknown> | undefined | null,
  planFurniture?: PlanFurniture | null,
): GeometricTakeoff {
  const nodes = Object.values(rawNodes ?? {}).filter((n): n is Record<string, unknown> => Boolean(n && typeof n === 'object' && !isPilotCommercialExcluded(n)));

  let wallsTotalCount = 0;
  let solidWallLengthLm = 0;
  let solidWallGrossAreaM2 = 0;
  let curvedSolidWallLengthLm = 0;
  let curvedSolidWallAreaM2 = 0;
  let glassPartitionLengthLm = 0;
  let glassPartitionAreaM2 = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  let slabAreaM2 = 0;
  let slabCount = 0;
  let hasUserEditedSlab = false;
  let doorsTotal = 0;
  let doorsSingle = 0;
  let doorsDouble = 0;
  let doorsPodGlass = 0;
  let doorsWidthLm = 0;
  let doorsAreaM2 = 0;

  let windowsTotal = 0;
  let windowsWidthLm = 0;
  let windowsAreaM2 = 0;

  let columnsCount = 0;
  let wcCount = 0;
  let basinCount = 0;
  let showerCount = 0;
  let bathtubCount = 0;
  let urinalCount = 0;

  const nodeMap = new Map<string, Record<string, unknown>>();
  for (const nd of nodes) {
    if (typeof nd.id === 'string' && nd.id) nodeMap.set(nd.id, nd as unknown as Record<string, unknown>);
  }
  const wallTypes = new Map<string, { glass: boolean }>();
  const wallRecords: Array<
    EnclosedWallInput & {
      len: number;
      h: number;
      isCurved: boolean;
      isInternalHint: boolean;
    }
  > = [];
  const wallMap = new Map<string, { ax: number; az: number; bx: number; bz: number }>();
  const rawDoorNodes: Array<{
    parentId?: string;
    t?: number;
    position?: number[];
    width: number;
    height: number;
  }> = [];
  const columnInputs: EnclosedColumnInput[] = [];
  const itemInputs: EnclosedItemInput[] = [];

  for (const n of nodes) {
    if (n.type === 'slab' && Array.isArray(n.polygon)) {
      const poly = (n.polygon as unknown[])
        .filter((p): p is [number, number] => Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
        .map((p) => [Number(p[0]), Number(p[1])] as [number, number]);
      let thisArea = shoelaceArea(poly);
      if (Array.isArray(n.holes)) {
        for (const rawHole of n.holes as unknown[]) {
          if (!Array.isArray(rawHole)) continue;
          const hole = rawHole
            .filter((p): p is [number, number] => Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
            .map((p) => [Number(p[0]), Number(p[1])] as [number, number]);
          thisArea = Math.max(0, thisArea - shoelaceArea(hole));
        }
      }
      if (thisArea > 0.05) {
        slabAreaM2 += thisArea;
        slabCount++;
        const sMeta = (n.metadata && typeof n.metadata === 'object' ? (n.metadata as Record<string, unknown>) : {});
        if (sMeta.userEdited || sMeta.userModified || sMeta.manualSlabTreatment || sMeta.boothGroupId) {
          hasUserEditedSlab = true;
        }
      }
      continue;
    }

    if (n.type === 'wall') {
      // This extracted line is part of the workstation package, including its screen.
      if ((n.metadata as { workstationDivider?: boolean } | undefined)?.workstationDivider) continue;
      const start = Array.isArray(n.start) ? n.start : null;
      const end = Array.isArray(n.end) ? n.end : null;
      if (!start || !end) continue;
      const ax = nVal(start[0]);
      const az = nVal(start[1]);
      const bx = nVal(end[0]);
      const bz = nVal(end[1]);
      minX = Math.min(minX, ax, bx);
      maxX = Math.max(maxX, ax, bx);
      minZ = Math.min(minZ, az, bz);
      maxZ = Math.max(maxZ, az, bz);

      const chord = Math.hypot(bx - ax, bz - az);
      if (!(chord > 0.02)) continue;
      const sagitta = nVal(n.curveOffset, 0);
      const len = arcWallLengthM(chord, sagitta);
      const h = Math.max(2.0, nVal(n.height, 3.0));
      const thickness = Math.max(0.04, Math.min(1.2, nVal(n.thickness, 0.2)));
      const mat = (n.material && typeof n.material === 'object' ? (n.material as Record<string, unknown>) : null);
      const meta = (n.metadata && typeof n.metadata === 'object' ? (n.metadata as Record<string, unknown>) : {});
      const isGlass = mat?.preset === 'glass' || String(meta.wallClassification || '') === 'GLASS_PARTITION';
      const isCurved = Math.abs(sagitta) > 1e-4;
      const isInternal = /internal|partition|completion/i.test(String(meta.wallClassification || n.name || ''));
      const wid = String(n.id || `w_${wallsTotalCount + 1}`);

      wallsTotalCount++;
      wallTypes.set(wid, { glass: isGlass });
      wallMap.set(wid, { ax, az, bx, bz });
      wallRecords.push({
        id: wid,
        ax,
        az,
        bx,
        bz,
        thickness,
        sagitta,
        glass: isGlass,
        len,
        h,
        isCurved,
        isInternalHint: isInternal,
      });

      if (isGlass) {
        glassPartitionLengthLm += len;
        glassPartitionAreaM2 += len * h;
      } else {
        solidWallLengthLm += len;
        if (isCurved) curvedSolidWallLengthLm += len;
      }
      continue;
    }

    if (n.type === 'door') {
      const meta = (n.metadata && typeof n.metadata === 'object' ? (n.metadata as Record<string, unknown>) : {});
      const w = Math.max(0.6, nVal(n.width ?? (Array.isArray(n.size) ? n.size[0] : undefined) ?? meta.widthM, 0.9));
      const h = Math.max(1.8, nVal(n.height ?? (Array.isArray(n.size) ? n.size[1] : undefined), 2.1));
      const dType = String(n.doorType ?? meta.doorType ?? '');
      const segs = Array.isArray(n.segments) ? (n.segments as { type?: unknown }[]) : [];
      const allGlassSegs = segs.length > 0 && segs.every((s) => s?.type === 'glass');
      const hostId = typeof n.parentId === 'string' ? n.parentId : typeof n.wallId === 'string' ? n.wallId : undefined;
      const hostWallNode = hostId ? nodeMap.get(hostId) : undefined;
      const hostMat = hostWallNode?.material && typeof hostWallNode.material === 'object' ? (hostWallNode.material as Record<string, unknown>) : null;
      const hostMeta = hostWallNode?.metadata && typeof hostWallNode.metadata === 'object' ? (hostWallNode.metadata as Record<string, unknown>) : {};
      const hostIsGlass = hostMat?.preset === 'glass' || String(hostMeta.wallClassification || '') === 'GLASS_PARTITION' || hostMeta.glass === true;
      doorsTotal++;
      doorsWidthLm += w;
      doorsAreaM2 += w * h;
      if (/pod|glass/i.test(dType) || meta.glazed === true || meta.hostedOnGlassPartition === true || allGlassSegs || hostIsGlass) doorsPodGlass++;
      else if (w >= 1.35 || /double/i.test(dType)) doorsDouble++;
      else doorsSingle++;
      rawDoorNodes.push({
        parentId: typeof n.parentId === 'string' ? n.parentId : undefined,
        t: typeof n.t === 'number' ? n.t : undefined,
        position: Array.isArray(n.position) ? (n.position as number[]) : undefined,
        width: w,
        height: h,
      });
      continue;
    }

    if (n.type === 'window') {
      const meta = (n.metadata && typeof n.metadata === 'object' ? (n.metadata as Record<string, unknown>) : {});
      const w = Math.max(0.4, nVal(n.width ?? (Array.isArray(n.size) ? n.size[0] : undefined) ?? meta.widthM, 1.2));
      const h = Math.max(0.4, nVal(n.height ?? (Array.isArray(n.size) ? n.size[1] : undefined), 1.2));
      windowsTotal++;
      windowsWidthLm += w;
      windowsAreaM2 += w * h;
      continue;
    }

    if (n.type === 'column') {
      columnsCount++;
      const pos = Array.isArray(n.position) ? n.position : null;
      const sz = Array.isArray(n.size) ? n.size : null;
      if (pos && pos.length >= 3) {
        columnInputs.push({
          cx: nVal(pos[0]),
          cz: nVal(pos[2]),
          w: Math.max(0.15, nVal(sz?.[0], 0.4)),
          d: Math.max(0.15, nVal(sz?.[2] ?? sz?.[0], 0.4)),
        });
      }
    }
  }

  // Resolve door world coordinates so exterior flood-fill bridges doorways even on split walls
  const doorInputs: EnclosedDoorInput[] = [];
  for (const d of rawDoorNodes) {
    const host = d.parentId ? wallMap.get(d.parentId) : undefined;
    if (host) {
      const dx = host.bx - host.ax;
      const dz = host.bz - host.az;
      const wLen = Math.hypot(dx, dz);
      if (wLen > 0.05) {
        let frac = 0.5;
        if (typeof d.t === 'number' && Number.isFinite(d.t)) {
          frac = Math.max(0, Math.min(1, d.t));
        } else if (d.position && Number.isFinite(Number(d.position[0]))) {
          frac = Math.max(0, Math.min(1, Number(d.position[0]) / wLen));
        }
        doorInputs.push({
          cx: host.ax + dx * frac,
          cz: host.az + dz * frac,
          angleRad: Math.atan2(dz, dx),
          width: d.width,
        });
      }
    }
  }

  // Collect item positions for wet/dry room classification
  const itemNodes = nodes.filter((n) => n.type === 'item' && (n.metadata as Record<string, unknown> | undefined)?.source === 'plan-furniture');
  for (const item of itemNodes) {
    const pos = Array.isArray(item.position) ? item.position : null;
    const meta = (item.metadata ?? {}) as Record<string, unknown>;
    if (pos && pos.length >= 3 && Number.isFinite(Number(pos[0])) && Number.isFinite(Number(pos[2]))) {
      itemInputs.push({
        x: Number(pos[0]),
        z: Number(pos[2]),
        kind: String(meta.kind || 'unknown'),
        subtype: typeof meta.subtype === 'string' ? meta.subtype : undefined,
      });
    }
  }

  // Run true 2D enclosed-room analysis over the finalized 3D wall graph
  const enclosed = analyzeEnclosedFloorGeometry({
    walls: wallRecords,
    doors: doorInputs,
    columns: columnInputs,
    items: itemInputs,
  });

  // Floor & ceiling area:
  // 1. When walls form enclosed rooms, start from exact Net Internal Room Area (excluding
  //    H-shaped exterior courtyards and solid wall footprints).
  // 2. Account properly for ALL Pascal slabs in the session: if the user expanded the floor
  //    slab beyond the building's wall envelope (e.g. plaza / exhibition hall floor), edited
  //    slab geometry, or added extra slabs in the session, include the open slab area beyond
  //    the enclosed wall bounding box without breaking tight H-shape ROI slab tests.
  // 3. Measure every custom AI/Sculta built booth/pavilion's floor/plinth area in the
  //    session (excluding Track 1 structureAddon platforms already counted by FAB-PLT).
  let netFloorAreaM2 = slabAreaM2;
  let ceilingAreaM2 = slabAreaM2;
  let openSlabAreaM2 = 0;
  let measurementMethod: GeometricTakeoff['measurementMethod'] = slabAreaM2 > 1 ? 'slab-polygon' : 'envelope-fallback';
  const wallBboxAreaM2 =
    Number.isFinite(minX) && maxX > minX && maxZ > minZ ? (maxX - minX) * (maxZ - minZ) : 0;

  if (enclosed.hasEnclosedSpace) {
    netFloorAreaM2 = enclosed.netInternalFloorAreaM2;
    ceilingAreaM2 = enclosed.netInternalFloorAreaM2;
    measurementMethod = 'enclosed-rooms';
    const extraBeyondWallBox =
      slabAreaM2 > 0 && wallBboxAreaM2 > 0
        ? Math.max(0, slabAreaM2 - wallBboxAreaM2)
        : 0;
    if (extraBeyondWallBox > 1.0 || slabCount > 1 || (hasUserEditedSlab && slabAreaM2 > enclosed.grossEnclosedAreaM2 + 1)) {
      openSlabAreaM2 =
        extraBeyondWallBox > 1.0
          ? extraBeyondWallBox
          : Math.max(0, slabAreaM2 - enclosed.grossEnclosedAreaM2);
      netFloorAreaM2 += openSlabAreaM2;
    }
  } else if (!(netFloorAreaM2 > 1) && wallBboxAreaM2 > 0) {
    netFloorAreaM2 = wallBboxAreaM2 * 0.85;
    ceilingAreaM2 = netFloorAreaM2;
    measurementMethod = 'envelope-fallback';
  }

  // Measure custom built AI/Sculta booths & pavilions in the session (strictly booth owners:
  // `subtype === 'free-sculta-booth'` or `kind === 'booth'` — NEVER ordinary child modules sharing a boothGroupId).
  // Paused / in-progress booths are separated into `provisionalBoothBoq` so incomplete builds never inflate final pricing.
  let boothFloorAreaM2 = 0;
  // Legacy BoothSpec installs the floor as a separate module. One deck can
  // support several modules, whereas two placed full booths each own a floor.
  const moduleDecks = new Map<string, number>();
  const groupsWithBoothOwner = new Set<string>();
  const customBoothBoq: StandaloneBoqRow[] = [];
  const provisionalBoothBoq: StandaloneBoqRow[] = [];
  for (const n of nodes) {
    if (n.type !== 'item') continue;
    const meta = (n.metadata && typeof n.metadata === 'object' ? (n.metadata as Record<string, unknown>) : {});
    if (meta.structureAddon || n.visible === false || meta.hidden === true || meta.isGuide === true) continue;
    const sculta = meta.scultaAssembly as
      | {
          photoWall?: unknown;
          manifest?: {
            name?: string;
            overallMm?: [number, number, number];
            parts?: Array<{
              name: string;
              role?: string;
              qty?: number;
              bboxMinMm?: [number, number, number];
              bboxMaxMm?: [number, number, number];
            }>;
            instances?: Array<{
              instanceId: string;
              baseName: string;
              bboxMinMm?: [number, number, number];
              bboxMaxMm?: [number, number, number];
            }>;
          };
        }
      | undefined;
    if (!sculta?.manifest || sculta.photoWall) continue;
    const isBoothOwner =
      meta.subtype === 'free-sculta-booth' ||
      meta.kind === 'booth';
    const group = typeof meta.boothGroupId === 'string' ? meta.boothGroupId : '';
    if (!isBoothOwner && !group) continue;
    if (isBoothOwner && group) groupsWithBoothOwner.add(group);

    const boothProc = meta.boothProcess as
      | {
          status?: 'building' | 'paused' | 'completed';
          stagesCompleted?: number;
          totalStages?: number;
          plan?: { floor?: { mode?: string; heightMm?: number } };
        }
      | undefined;
    const isIncomplete = boothProc?.status === 'paused' || boothProc?.status === 'building';
    const floorMode =
      boothProc?.plan?.floor?.mode ??
      (typeof meta.floorMode === 'string' ? meta.floorMode : undefined);
    const floorHeightMm = boothProc?.plan?.floor?.heightMm;

    const m = sculta.manifest;
    const parts = Array.isArray(m.parts) ? m.parts : [];
    const partCount = m.instances?.length || parts.reduce((sum, p) => sum + (p.qty ?? 1), 0);
    // A counter kick or column plinth is not a deck. Prefer the widest actual
    // walking surface, without charging a recessed core or the entire canopy.
    const deckName = /^(?:floor_slab|floor_deck|platform_deck|booth_floor|base_slab|carpet|pavilion_(?:plinth_)?deck|base_platform|deck_platform|slab_deck|island_floor_deck)(?:_\d+)?$/i;
    const areaM2 = floorMode === 'none' || floorHeightMm === 0 ? 0 : parts.reduce((max, part) => {
      if (!deckName.test(part.name) && !(isBoothOwner && /^plinth$/i.test(part.name))) return max;
      if (!part.bboxMinMm || !part.bboxMaxMm) return max;
      const dx = Math.abs(part.bboxMaxMm[0] - part.bboxMinMm[0]) / 1000;
      const dy = Math.abs(part.bboxMaxMm[1] - part.bboxMinMm[1]) / 1000;
      return Number.isFinite(dx * dy) ? Math.max(max, dx * dy) : max;
    }, 0);
    if (!isBoothOwner) {
      if (!isIncomplete && areaM2 > 0.25) moduleDecks.set(group, Math.max(moduleDecks.get(group) ?? 0, areaM2));
      continue;
    }

    const [wMm = 4000, dMm = 3000, hMm = 3000] = m.overallMm ?? [];
    const title = String(n.name || meta.boothTitle || m.name || 'Custom Sculpted Booth');
    const footprintM2 = r2(Math.max(1, areaM2 || (wMm * dMm) / 1e6));
    const estRate = Math.max(1800, Math.round((footprintM2 * 380) / 50) * 50);

    if (isIncomplete) {
      const statusLabel = boothProc?.status === 'paused' ? 'PAUSED' : 'IN PROGRESS';
      provisionalBoothBoq.push({
        id: `prov_FAB-BTH_${String(n.id || provisionalBoothBoq.length + 1)}`,
        sn: '',
        code: 'FAB-BTH-PROV',
        division: 'joinery',
        category: 'Provisional / Incomplete Builds (Excluded from Final BOQ)',
        brand: 'Custom Sculta CAD',
        model: `${title} [${statusLabel}]`,
        description: `PROVISIONAL (excluded from final contracted pricing — build ${statusLabel.toLowerCase()} at ${boothProc?.stagesCompleted ?? 0}/${boothProc?.totalStages ?? 0} stages): "${title}" (${Math.round(wMm)} × ${Math.round(dMm)} × ${Math.round(hMm)} mm, ${partCount} CAD parts). Resume & complete build to include in contracted BOQ.`,
        qty: 1,
        unit: 'Set',
        rate: estRate,
        amount: estRate,
        basis: `Provisional estimate only — excluded from final contracted pricing until build completes`,
        dimensionsMm: `${Math.round(wMm)}x${Math.round(dMm)}x${Math.round(hMm)}mm`,
        leadTimeDays: 28,
        finishes: [
          { role: 'Status', code: statusLabel, name: 'Resume build before contracting', hex: '#D97706' },
        ],
        tagKeys: [`node:${String(n.id || '')}`],
      });
      continue;
    }

    if (areaM2 > 0.25) boothFloorAreaM2 += areaM2;

    customBoothBoq.push({
      id: `std_FAB-BTH_${String(n.id || customBoothBoq.length + 1)}`,
      sn: '',
      code: 'FAB-BTH',
      division: 'joinery',
      category: 'Custom Joinery & Fabrication',
      brand: 'Custom Sculta CAD',
      model: title,
      description: `Bespoke 3D fabricated exhibition pavilion / booth "${title}" (${Math.round(wMm)} × ${Math.round(dMm)} × ${Math.round(hMm)} mm, ${partCount} CAD parts, ${footprintM2} m² footprint${floorMode === 'none' ? ', no booth flooring' : ''}) complete with structural shell, joinery, lighting and signage.`,
      qty: 1,
      unit: 'Set',
      rate: estRate,
      amount: estRate,
      basis: `Measured from compiled 3D Sculta booth (${Math.round(wMm)}×${Math.round(dMm)}×${Math.round(hMm)} mm · ${partCount} parts${areaM2 > 0.25 ? ` · ${r2(areaM2)} m² floor plinth` : ' · no floor deck'})`,
      dimensionsMm: `${Math.round(wMm)}x${Math.round(dMm)}x${Math.round(hMm)}mm`,
      leadTimeDays: 28,
      finishes: [
        { role: 'Primary Shell', code: 'Sculpted Finish', name: 'Bespoke architectural finish', hex: '#D8CFC2' },
        { role: 'Lighting / Accents', code: 'LED 2700K/RGB', name: 'Integrated architectural LED', hex: '#FDE68A' },
      ],
      tagKeys: [`node:${String(n.id || '')}`],
    });
  }

  for (const [group, area] of moduleDecks) {
    if (!groupsWithBoothOwner.has(group)) boothFloorAreaM2 += area;
  }
  if (!(slabAreaM2 > 1) && !enclosed.hasEnclosedSpace && boothFloorAreaM2 > 0.25) {
    netFloorAreaM2 = boothFloorAreaM2;
    ceilingAreaM2 = boothFloorAreaM2;
    measurementMethod = 'slab-polygon';
  }

  // Compute exact interior-face wall paint & skirting when enclosed room geometry is known
  let rawSkirtingLm = 0;
  for (const w of wallRecords) {
    if (w.glass) continue;
    let faceMult: number;
    if (enclosed.hasEnclosedSpace) {
      const detectedFaces = enclosed.wallInteriorFaces.get(w.id);
      faceMult = detectedFaces !== undefined ? detectedFaces : w.isInternalHint ? 2 : 1;
    } else {
      faceMult = w.isInternalHint ? 2 : 1.5;
    }
    const area = w.len * w.h * faceMult;
    solidWallGrossAreaM2 += area;
    if (w.isCurved) curvedSolidWallAreaM2 += area;
    rawSkirtingLm += w.len * faceMult;
  }

  // Deduct door and window areas accurately per host wall face count
  let doorPaintDeduction = 0;
  let doorSkirtDeduction = 0;
  if (enclosed.hasEnclosedSpace) {
    for (const d of rawDoorNodes) {
      const faces = d.parentId ? (enclosed.wallInteriorFaces.get(d.parentId) ?? 2) : 2;
      const mult = faces === 0 ? 1 : faces;
      doorPaintDeduction += d.width * d.height * mult;
      doorSkirtDeduction += d.width * mult;
    }
  } else {
    doorPaintDeduction = doorsAreaM2 * 1.5;
    doorSkirtDeduction = doorsWidthLm * 2;
  }

  const solidWallNetPaintAreaM2 = Math.max(0, solidWallGrossAreaM2 - doorPaintDeduction - windowsAreaM2);
  const skirtingLengthLm = enclosed.hasEnclosedSpace
    ? Math.max(0, rawSkirtingLm - doorSkirtDeduction)
    : Math.max(0, solidWallLengthLm * 1.4 - doorsWidthLm * 2);

  // Furniture groups from installed items or extracted PlanFurniture
  const groups = new Map<string, GeometricTakeoff['furnitureGroups'][number]>();

  const registerPiece = (
    typeId: string,
    kind: string,
    subtype: string | undefined,
    shape: string,
    widthM: number,
    depthM: number,
  ) => {
    const key = `${typeId}|${kind}|${subtype || ''}`;
    if (kind === 'sanitary' || SANITARY_SUBTYPES.has(subtype || '')) {
      const fitting = sanitaryFitting(subtype);
      if (fitting === 'wc') wcCount++;
      else if (fitting === 'shower') showerCount++;
      else if (fitting === 'bathtub') bathtubCount++;
      else if (fitting === 'urinal') urinalCount++;
      else basinCount++;
    }

    const isJoinery = isJoineryPiece(kind, subtype, shape, widthM);

    const g = groups.get(key);
    if (!g) {
      groups.set(key, {
        typeId,
        kind,
        subtype,
        shape,
        count: 1,
        widthM: r2(widthM),
        depthM: r2(depthM),
        isJoinery,
      });
    } else {
      g.count += 1;
    }
  };

  if (itemNodes.length > 0) {
    for (const item of itemNodes) {
      const meta = (item.metadata ?? {}) as Record<string, unknown>;
      const sizeM = Array.isArray(meta.sizeM) ? meta.sizeM : [0.8, 0.8];
      registerPiece(
        String(meta.typeId || item.id || 'item'),
        String(meta.kind || 'unknown'),
        typeof meta.subtype === 'string' ? meta.subtype : undefined,
        String(meta.shape || 'rect'),
        nVal(sizeM[0], 0.8),
        nVal(sizeM[1], 0.8),
      );
    }
  } else if (planFurniture?.pieces?.length) {
    for (const p of planFurniture.pieces) {
      registerPiece(p.typeId || p.id, p.kind, p.subtype, p.shape || 'rect', p.widthM || 0.8, p.depthM || 0.8);
    }
  }

  const furnitureGroups = [...groups.values()].sort((a, b) => b.count - a.count);
  const furnitureTotalCount = furnitureGroups.reduce((s, g) => s + g.count, 0);
  const structureAddonBoq = buildStructureAddonBoqRows(rawNodes);
  const featureWallAddonBoq = buildBotanicalFeatureWallBoqRows(rawNodes);

  return {
    netFloorAreaM2: r2(netFloorAreaM2),
    ceilingAreaM2: r2(ceilingAreaM2),
    ...(enclosed.hasEnclosedSpace
      ? {
          grossEnclosedAreaM2: r2(enclosed.grossEnclosedAreaM2),
          wallFootprintAreaM2: r2(enclosed.wallFootprintAreaM2),
          wetFloorAreaM2: r2(enclosed.wetFloorAreaM2),
          dryFloorAreaM2: r2(enclosed.dryFloorAreaM2),
          roomCount: enclosed.rooms.length,
          rooms: enclosed.rooms,
        }
      : {}),
    ...(slabAreaM2 > 0 ? { slabBoxAreaM2: r2(slabAreaM2), slabCount } : {}),
    ...(openSlabAreaM2 > 0 ? { openSlabAreaM2: r2(openSlabAreaM2) } : {}),
    ...(boothFloorAreaM2 > 0 ? { boothFloorAreaM2: r2(boothFloorAreaM2) } : {}),
    measurementMethod,
    solidWallLengthLm: r2(solidWallLengthLm),
    solidWallGrossAreaM2: r2(solidWallGrossAreaM2),
    solidWallNetPaintAreaM2: r2(solidWallNetPaintAreaM2),
    curvedSolidWallLengthLm: r2(curvedSolidWallLengthLm),
    curvedSolidWallAreaM2: r2(curvedSolidWallAreaM2),
    glassPartitionLengthLm: r2(glassPartitionLengthLm),
    glassPartitionAreaM2: r2(glassPartitionAreaM2),
    skirtingLengthLm: r2(skirtingLengthLm),
    wallsTotalCount,
    doors: {
      total: doorsTotal,
      single: doorsSingle,
      double: doorsDouble,
      podGlass: doorsPodGlass,
      totalWidthLm: r2(doorsWidthLm),
      totalAreaM2: r2(doorsAreaM2),
    },
    windows: {
      total: windowsTotal,
      totalWidthLm: r2(windowsWidthLm),
      totalAreaM2: r2(windowsAreaM2),
    },
    columnsCount,
    furnitureTotalCount,
    sanitaryCounts: {
      wc: wcCount,
      basin: basinCount,
      shower: showerCount,
      bathtub: bathtubCount,
      urinal: urinalCount,
    },
    furnitureGroups,
    ...(structureAddonBoq.length ? { structureAddonBoq } : {}),
    ...(featureWallAddonBoq.length ? { featureWallAddonBoq } : {}),
    ...(customBoothBoq.length ? { customBoothBoq } : {}),
    ...(provisionalBoothBoq.length ? { provisionalBoothBoq } : {}),
  };
}

// ------------------------------------------------------------------ Item rules
// One table says what each drawn piece is in a BOQ: its name, finishes, whether it is
// bespoke joinery, its place in the list and an indicative budget rate. The rates are
// planning figures for a standalone package (no supplier prices yet), not quotations.

type FinishSet = StandaloneBoqRow['finishes'];

const FINISHES: Record<string, FinishSet> = {
  upholstered: [
    { role: 'Upholstery', code: 'Warm Stone #253', name: 'Commercial contract fabric', hex: '#B8B2A6' },
    { role: 'Frame / Base', code: 'RAL 7021', name: 'Anthracite steel', hex: '#2E3234' },
  ],
  banquette: [
    { role: 'Upholstery', code: 'Warm Stone #253', name: 'Commercial contract fabric', hex: '#B8B2A6' },
    { role: 'Plinth & Frame', code: 'Natural Oak Veneer', name: 'Crown cut oak', hex: '#C6A478' },
  ],
  table: [
    { role: 'Top', code: 'Natural Oak Veneer', name: 'Crown cut oak', hex: '#C6A478' },
    { role: 'Base', code: 'RAL 7021', name: 'Anthracite steel', hex: '#2E3234' },
  ],
  bed: [
    { role: 'Headboard', code: 'Warm Stone #253', name: 'Commercial contract fabric', hex: '#B8B2A6' },
    { role: 'Base & Legs', code: 'Natural Oak', name: 'Solid oak', hex: '#C6A478' },
  ],
  storage: [
    { role: 'Carcass & Doors', code: 'Light Oak Laminate', name: 'Matt HPL', hex: '#D9C4A3' },
    { role: 'Handles', code: 'Brushed Stainless', name: 'Stainless steel', hex: '#B7BDC4' },
  ],
  joinery: [
    { role: 'Primary Surface', code: 'Natural Oak Veneer', name: 'Crown cut oak', hex: '#C6A478' },
    { role: 'Accent / Plinth', code: 'RAL 9005', name: 'Matt black steel', hex: '#191A1C' },
  ],
  counter: [
    { role: 'Worktop', code: 'Quartz White', name: 'Engineered quartz', hex: '#EDEBE6' },
    { role: 'Fronts', code: 'Natural Oak Veneer', name: 'Crown cut oak', hex: '#C6A478' },
  ],
  slats: [
    { role: 'Slats', code: 'Natural Oak Veneer', name: 'Crown cut oak', hex: '#C6A478' },
    { role: 'Fixings', code: 'RAL 9005', name: 'Matt black steel', hex: '#191A1C' },
  ],
  plant: [
    { role: 'Planter', code: 'Charcoal Fibreglass', name: 'Matt finish', hex: '#3A3D40' },
    { role: 'Planting', code: 'Preserved Foliage', name: 'Low maintenance', hex: '#5B7A4A' },
  ],
  av: [
    { role: 'Display', code: 'Black Bezel', name: 'Commercial LED panel', hex: '#111214' },
    { role: 'Bracket', code: 'Black Steel', name: 'Low-profile wall mount', hex: '#2A2C2F' },
  ],
  steel: [{ role: 'Body', code: 'AISI 304', name: 'Satin stainless steel', hex: '#C9CED3' }],
  art: [
    { role: 'Artwork', code: 'Framed Print', name: 'To be selected', hex: '#D6D3CE' },
    { role: 'Frame', code: 'RAL 9005', name: 'Matt black', hex: '#191A1C' },
  ],
  standard: [{ role: 'Finish', code: 'Manufacturer Standard', name: 'To be confirmed', hex: '#94A3B8' }],
};

interface ItemSpec {
  name: string | ((w: number, d: number, round: boolean) => string);
  finish: keyof typeof FINISHES;
  /** Indicative budget rate for one piece of the given size (metres). */
  rate: (w: number, d: number) => number;
  joinery?: boolean;
  /** Place within its division (lower first). */
  order: number;
  code: string;
}

const round5 = (v: number): number => Math.round(v / 5) * 5;
const fixed = (v: number) => (): number => v;
const perM = (r: number, min: number) => (w: number): number => Math.max(min, round5(r * w));
const perM2 = (r: number, base: number, min: number) => (w: number, d: number): number => Math.max(min, round5(base + r * w * d));

const sofaName = (w: number): string => {
  const seats = Math.max(2, Math.round((w - 0.25) / 0.62));
  return seats >= 5 ? 'Large Sofa' : `${seats}-Seat Sofa`;
};
const roundable = (name: string) => (_w: number, _d: number, round: boolean): string => (round ? `Round ${name}` : name);

const SPECS: Record<string, ItemSpec> = {
  // seating
  sofa: { name: sofaName, finish: 'upholstered', rate: perM(260, 420), order: 10, code: 'FFE-SOFA' },
  'l-sofa': { name: 'L-Shaped Modular Sofa', finish: 'upholstered', rate: fixed(1350), order: 10, code: 'FFE-SOFA' },
  armchair: { name: 'Lounge Armchair', finish: 'upholstered', rate: fixed(190), order: 11, code: 'FFE-SEAT' },
  'task-chair': { name: 'Task Chair', finish: 'upholstered', rate: fixed(140), order: 12, code: 'FFE-SEAT' },
  'dining-chair': { name: 'Dining Chair', finish: 'upholstered', rate: fixed(70), order: 13, code: 'FFE-SEAT' },
  chair: { name: 'Side Chair', finish: 'upholstered', rate: fixed(75), order: 14, code: 'FFE-SEAT' },
  stool: { name: 'Bar Stool', finish: 'upholstered', rate: fixed(60), order: 15, code: 'FFE-SEAT' },
  bench: { name: 'Bench Seat', finish: 'upholstered', rate: perM(220, 260), order: 16, code: 'FFE-SEAT' },
  // tables
  'dining-table': { name: roundable('Dining Table'), finish: 'table', rate: perM2(180, 120, 220), order: 20, code: 'FFE-TABL' },
  'meeting-table': { name: roundable('Meeting Table'), finish: 'table', rate: perM2(260, 150, 450), order: 21, code: 'FFE-TABL' },
  'coffee-table': { name: roundable('Coffee Table'), finish: 'table', rate: perM2(90, 110, 140), order: 22, code: 'FFE-TABL' },
  'side-table': { name: roundable('Side Table'), finish: 'table', rate: fixed(85), order: 23, code: 'FFE-SIDE' },
  'bedside-table': { name: 'Bedside Table', finish: 'storage', rate: fixed(80), order: 24, code: 'FFE-SIDE' },
  // desks
  desk: { name: 'Office Desk', finish: 'table', rate: perM(140, 220), order: 30, code: 'FFE-DESK' },
  workstation: { name: 'Workstation Desk', finish: 'table', rate: perM(150, 260), order: 31, code: 'FFE-DESK' },
  pedestal: { name: 'Mobile Pedestal', finish: 'storage', rate: fixed(110), order: 32, code: 'FFE-STOR' },
  // beds
  'single-bed': { name: 'Single Bed', finish: 'bed', rate: fixed(240), order: 40, code: 'FFE-BED' },
  'double-bed': { name: 'Double Bed', finish: 'bed', rate: fixed(420), order: 41, code: 'FFE-BED' },
  // storage
  wardrobe: { name: 'Wardrobe', finish: 'storage', rate: perM(320, 260), order: 50, code: 'FFE-STOR' },
  cabinet: { name: 'Storage Cabinet', finish: 'storage', rate: perM(280, 200), order: 51, code: 'FFE-STOR' },
  credenza: { name: 'Credenza', finish: 'storage', rate: perM(240, 220), order: 52, code: 'FFE-STOR' },
  shelving: { name: 'Shelving Unit', finish: 'storage', rate: perM(160, 140), order: 53, code: 'FFE-STOR' },
  // everything else that stands loose
  plant: { name: 'Floor Planter with Foliage', finish: 'plant', rate: (w, d) => (Math.max(w, d) > 1.0 ? 160 : 85), order: 60, code: 'FFE-PLNT' },
  'wall-art': { name: 'Wall Art', finish: 'art', rate: fixed(90), order: 61, code: 'FFE-ART' },
  appliance: { name: 'Appliance', finish: 'standard', rate: fixed(300), order: 70, code: 'FFE-APPL' },
  equipment: { name: 'Equipment Item', finish: 'standard', rate: fixed(250), order: 71, code: 'FFE-EQUI' },
  'ss-worktop': { name: 'Stainless Steel Wall Worktop', finish: 'steel', rate: perM(260, 300), order: 72, code: 'FFE-KITC' },
  'prep-table': { name: 'Stainless Steel Prep Table', finish: 'steel', rate: fixed(240), order: 73, code: 'FFE-KITC' },
  'cooking-range': { name: 'Commercial Cooking Range', finish: 'steel', rate: fixed(1600), order: 74, code: 'FFE-KITC' },
  'sink-unit': { name: 'Stainless Steel Sink Unit', finish: 'steel', rate: fixed(380), order: 75, code: 'FFE-KITC' },
  refrigeration: { name: 'Commercial Refrigeration Unit', finish: 'steel', rate: fixed(1200), order: 76, code: 'FFE-KITC' },
  'extract-hood': { name: 'Kitchen Extract Hood', finish: 'steel', rate: perM(950, 950), order: 77, code: 'FFE-KITC' },
  // bespoke joinery
  'reception-counter': { name: 'Reception Counter', finish: 'counter', rate: perM(650, 1200), joinery: true, order: 10, code: 'FAB-CTR' },
  'bar-counter': { name: 'Bar Counter', finish: 'counter', rate: perM(550, 1000), joinery: true, order: 11, code: 'FAB-CTR' },
  'retail-kiosk': { name: 'Retail Kiosk', finish: 'joinery', rate: fixed(1800), joinery: true, order: 20, code: 'FAB-KSK' },
  'curved-sofa': { name: 'Curved Banquette Seating', finish: 'banquette', rate: perM(520, 900), joinery: true, order: 30, code: 'FAB-BNQ' },
  banquette: { name: 'Fixed Banquette Seating', finish: 'banquette', rate: perM(420, 600), joinery: true, order: 31, code: 'FAB-BNQ' },
  booth: { name: 'Seating Booth', finish: 'banquette', rate: fixed(1400), joinery: true, order: 32, code: 'FAB-BNQ' },
  'slat-screen': { name: 'Decorative Slat Screen', finish: 'slats', rate: perM(280, 400), joinery: true, order: 40, code: 'FAB-SCR' },
  'feature-screen': { name: 'Feature Screen', finish: 'slats', rate: perM(280, 400), joinery: true, order: 41, code: 'FAB-SCR' },
  'feature-column': { name: 'Feature Column Cladding', finish: 'joinery', rate: fixed(1200), joinery: true, order: 42, code: 'FAB-COL' },
  'kitchen-counter': { name: 'Kitchen Counter Run', finish: 'counter', rate: perM(300, 450), joinery: true, order: 50, code: 'FAB-KIT' },
  island: { name: 'Kitchen Island', finish: 'counter', rate: fixed(1300), joinery: true, order: 51, code: 'FAB-KIT' },
  joinery: { name: 'Bespoke Joinery Unit', finish: 'joinery', rate: perM(480, 480), joinery: true, order: 70, code: 'FAB-JOIN' },
};

/** Pieces read without a subtype fall back to their kind. */
const KIND_SPECS: Record<string, ItemSpec> = {
  seat: SPECS.chair,
  sofa: SPECS.sofa,
  table: { name: roundable('Table'), finish: 'table', rate: perM2(180, 120, 200), order: 25, code: 'FFE-TABL' },
  'side-table': SPECS['side-table'],
  desk: SPECS.desk,
  bed: { name: 'Bed', finish: 'bed', rate: fixed(300), order: 42, code: 'FFE-BED' },
  storage: { name: 'Storage Unit', finish: 'storage', rate: perM(260, 200), order: 54, code: 'FFE-STOR' },
  plant: SPECS.plant,
  joinery: SPECS.joinery,
  equipment: SPECS.equipment,
};

const FALLBACK_SPEC: ItemSpec = { name: 'Furniture Item', finish: 'standard', rate: fixed(150), order: 90, code: 'FFE-MISC' };

/** A screen wider than this is a partition or feature screen, not one display. */
const SCREEN_MAX_DISPLAY_M = 2.3;
/** Built-in runs: storage or desks longer than this are joinery. */
const BUILT_IN_RUN_M = 2.4;

const SANITARY_SUBTYPES = new Set(['wc', 'basin', 'shower', 'bathtub', 'urinal']);

function sanitaryFitting(subtype: string | undefined): 'wc' | 'basin' | 'shower' | 'bathtub' | 'urinal' {
  if (subtype === 'wc' || /\bwc\b/i.test(subtype || '')) return 'wc';
  if (subtype === 'shower' || subtype === 'bathtub' || subtype === 'urinal') return subtype;
  return 'basin';
}

function isScreen(kind: string, subtype?: string): boolean {
  return subtype === 'screen' || (kind === 'screen' && !subtype);
}

/** Bespoke joinery: counters, kiosks, banquettes, screens, built-in runs. Beds and tables never. */
export function isJoineryPiece(kind: string, subtype: string | undefined, shape: string, widthM: number): boolean {
  if (kind === 'joinery') return true;
  if (isScreen(kind, subtype)) return widthM > SCREEN_MAX_DISPLAY_M;
  const spec = subtype ? SPECS[subtype] : undefined;
  if (spec?.joinery) return true;
  if ((kind === 'storage' || kind === 'desk') && widthM > BUILT_IN_RUN_M) return true;
  if (!spec && kind === 'sofa' && shape === 'curved') return true;
  return false;
}

/** Nominal 16:9 display size (inches) from its drawn width. */
export function displayInches(widthM: number): number {
  const raw = widthM / 0.02214;
  const sizes = [32, 43, 50, 55, 65, 75, 85, 98];
  return sizes.reduce((best, s) => (Math.abs(s - raw) < Math.abs(best - raw) ? s : best), sizes[0]);
}

const DISPLAY_RATES: Record<number, number> = { 32: 160, 43: 200, 50: 230, 55: 280, 65: 380, 75: 560, 85: 780, 98: 1600 };

interface ResolvedItem {
  spec: ItemSpec;
  division: StandaloneBoqRow['division'];
  /** Same key, near-identical size: one BOQ line. */
  key: string;
  display?: number;
}

function resolveItem(g: GeometricTakeoff['furnitureGroups'][number]): ResolvedItem {
  if (isScreen(g.kind, g.subtype)) {
    if (g.widthM > SCREEN_MAX_DISPLAY_M) return { spec: SPECS['feature-screen'], division: 'joinery', key: 'joinery|feature-screen' };
    const inches = displayInches(g.widthM);
    const spec: ItemSpec = {
      name: `Wall-Mounted Display, ${inches}"`,
      finish: 'av',
      rate: fixed(DISPLAY_RATES[inches] ?? 380),
      order: 90,
      code: 'MEP-AV-01',
    };
    return { spec, division: 'fitout', key: `fitout|display|${inches}`, display: inches };
  }
  const cornerDesk = g.kind === 'desk' && g.subtype === 'desk' && g.shape === 'l-shape';
  const base = cornerDesk
    ? { ...SPECS.desk, name: 'L-Shaped Office Desk' }
    : (g.subtype && SPECS[g.subtype]) || KIND_SPECS[g.kind] || FALLBACK_SPEC;
  const joinery = isJoineryPiece(g.kind, g.subtype, g.shape, g.widthM);
  const division: StandaloneBoqRow['division'] = joinery ? 'joinery' : 'furniture';
  // A loose piece built in as a run (a 3 m credenza, a long desk) becomes joinery under its own name.
  const spec: ItemSpec = joinery && !base.joinery
    ? {
        ...base,
        name: typeof base.name === 'string' ? `Built-in ${base.name}` : base.name,
        finish: base.finish === 'storage' ? 'joinery' : base.finish,
        joinery: true,
        order: 60 + (base.order % 10),
        code: 'FAB-JOIN',
      }
    : base;
  const isRound = g.shape === 'round' || g.shape === 'circle';
  const subject = cornerDesk ? 'l-desk' : g.subtype || g.kind;
  const roundTag = typeof spec.name === 'function' && isRound ? '|round' : '';
  return { spec, division, key: `${division}|${subject}${roundTag}` };
}

const mm = (m: number): number => Math.round(m * 1000);

function sizeText(c: { minW: number; maxW: number; minD: number; maxD: number }, round: boolean): string {
  const span = (a: number, b: number) => (mm(b) - mm(a) >= 30 ? `${mm(a)}–${mm(b)}` : `${mm((a + b) / 2)}`);
  if (round && Math.abs(c.maxW - c.maxD) < 0.05 && Math.abs(c.minW - c.minD) < 0.05) return `Ø ${span(c.minW, c.maxW)} mm`;
  return `~${span(c.minW, c.maxW)} × ${span(c.minD, c.maxD)} mm`;
}

const DIVISION_INDEX: Record<StandaloneBoqRow['division'], number> = { furniture: 1, joinery: 2, fitout: 3 };

/**
 * Generates a standalone measured BOQ (Furniture, Custom Joinery, and Fit-Out surfaces)
 * from the 3D scene takeoff when Design & Build is used outside BOQFLOW.
 *
 * Pieces of one kind whose sizes differ by no more than 10% (or 80 mm) share a line;
 * lines are ordered by kind within each division and numbered 1.01, 1.02 … 2.01 … 3.01.
 */
export function synthesizeStandaloneBoqFromTakeoff(takeoff: GeometricTakeoff): StandaloneBoqRow[] {
  interface Cluster {
    item: ResolvedItem;
    count: number;
    sumW: number;
    sumD: number;
    minW: number;
    maxW: number;
    minD: number;
    maxD: number;
    round: boolean;
    typeIds: Set<string>;
  }
  const clusters: Cluster[] = [];
  const within = (v: number, mean: number) => Math.abs(v - mean) <= Math.max(0.08, 0.1 * mean);

  const groups = takeoff.furnitureGroups
    .filter((g) => g.kind !== 'sanitary' && !SANITARY_SUBTYPES.has(g.subtype || ''))
    .slice()
    .sort((a, b) => b.count - a.count || b.widthM * b.depthM - a.widthM * a.depthM);

  for (const g of groups) {
    const item = resolveItem(g);
    let best: Cluster | null = null;
    let bestDist = Infinity;
    for (const c of clusters) {
      if (c.item.key !== item.key) continue;
      const mw = c.sumW / c.count;
      const md = c.sumD / c.count;
      if (!within(g.widthM, mw) || !within(g.depthM, md)) continue;
      const dist = Math.abs(g.widthM - mw) + Math.abs(g.depthM - md);
      if (dist < bestDist) {
        best = c;
        bestDist = dist;
      }
    }
    // A curved chair back does not imply a circular seat or a diameter.
    const round = (g.shape === 'round' || g.shape === 'circle') && g.subtype !== 'armchair';
    if (!best) {
      clusters.push({
        item,
        count: g.count,
        sumW: g.widthM * g.count,
        sumD: g.depthM * g.count,
        minW: g.widthM,
        maxW: g.widthM,
        minD: g.depthM,
        maxD: g.depthM,
        round,
        typeIds: new Set([g.typeId]),
      });
      continue;
    }
    best.count += g.count;
    best.sumW += g.widthM * g.count;
    best.sumD += g.depthM * g.count;
    best.minW = Math.min(best.minW, g.widthM);
    best.maxW = Math.max(best.maxW, g.widthM);
    best.minD = Math.min(best.minD, g.depthM);
    best.maxD = Math.max(best.maxD, g.depthM);
    best.round = best.round && round;
    best.typeIds.add(g.typeId);
  }

  // Order: division, then the item's place in the list, then the larger size first.
  clusters.sort((a, b) =>
    DIVISION_INDEX[a.item.division] - DIVISION_INDEX[b.item.division]
    || a.item.spec.order - b.item.spec.order
    || (b.sumW * b.sumD) / (b.count * b.count) - (a.sumW * a.sumD) / (a.count * a.count));

  const rows: StandaloneBoqRow[] = [];
  for (const c of clusters) {
    const { spec, division } = c.item;
    const w = c.sumW / c.count;
    const d = c.sumD / c.count;
    const label = typeof spec.name === 'function' ? spec.name(w, d, c.round) : spec.name;
    const rate = spec.rate(w, d);
    const isAv = division === 'fitout';
    const size = sizeText(c, c.round);
    rows.push({
      id: `std_${spec.code}_${[...c.typeIds][0]}`,
      sn: '',
      code: spec.code,
      division,
      category: division === 'joinery' ? 'Custom Joinery & Fabrication' : isAv ? 'Electrical & Mechanical (MEP)' : 'Loose Furniture & FF&E',
      brand: division === 'joinery' ? 'Custom Fabrication' : isAv ? 'AV Supplier' : 'Contract Specification',
      model: label,
      description: `${label}, ${size}`,
      qty: c.count,
      unit: 'Nos',
      rate,
      amount: r2(c.count * rate),
      basis: `${c.count} measured in the 3D model (${size.replace(/^~/, '')})`,
      dimensionsMm: `${mm(w)}x${mm(d)}mm`,
      leadTimeDays: division === 'joinery' ? 21 : 14,
      finishes: FINISHES[spec.finish].map((f) => ({ ...f })),
      tagKeys: [...c.typeIds].map((id) => `type:${id}`),
    });
  }

  // Append deterministic Division 2 rows for saved Structure Add-ons (Canopy & Shell),
  // Botanical / Medallion Feature Walls, and custom AI/Sculta built Booths without duplicating parent walls or items.
  for (const sRow of [...(takeoff.structureAddonBoq ?? []), ...(takeoff.featureWallAddonBoq ?? [])]) {
    rows.push({
      id: sRow.id,
      sn: '',
      code: sRow.code,
      division: 'joinery',
      category: sRow.category,
      brand: sRow.brand,
      model: sRow.model,
      description: sRow.description,
      qty: sRow.qty,
      unit: sRow.unit,
      rate: sRow.rate,
      amount: sRow.amount,
      basis: sRow.basis,
      dimensionsMm: sRow.dimensionsMm,
      leadTimeDays: sRow.leadTimeDays,
      finishes: sRow.finishes.map((f) => ({ ...f })),
      tagKeys: [...sRow.tagKeys],
    });
  }
  for (const bRow of takeoff.customBoothBoq ?? []) {
    rows.push({ ...bRow, finishes: bRow.finishes.map((f) => ({ ...f })), tagKeys: [...(bRow.tagKeys ?? [])] });
  }

  // Division 3: Architectural Fit-Out & MEP Measured Surfaces
  const avRows = rows.filter((r) => r.division === 'fitout');
  const furnitureRows = rows.filter((r) => r.division !== 'fitout');
  const fitout: StandaloneBoqRow[] = [];
  const addFitout = (
    code: string,
    model: string,
    category: string,
    description: string,
    qty: number,
    unit: string,
    rate: number,
    basis: string,
    finishes: StandaloneBoqRow['finishes'],
    brand = 'GCC Contract Standard',
    tagKeys?: string[],
  ) => {
    if (!(qty > 0)) return;
    fitout.push({
      id: `std_${code}`,
      sn: '',
      code,
      division: 'fitout',
      category,
      brand,
      model: `${code} — ${model}`,
      description,
      qty: r2(qty),
      unit,
      rate,
      amount: r2(qty * rate),
      basis,
      leadTimeDays: 10,
      finishes,
      ...(tagKeys ? { tagKeys } : {}),
    });
  };

  addFitout(
    'MOB 01',
    'Site Mobilization, Permits & CAR Insurance',
    'Preliminaries & Site Works',
    'Project mobilization, authority/mall work permits, Contractor All Risk (CAR) insurance, safety signage & final handback deep cleaning.',
    1,
    'LS',
    650,
    '1 lot for the measured floor plate',
    [{ role: 'HSE / Sign-Off', code: 'CAR + HSE', name: 'Approved Compliance Pack', hex: '#475569' }],
    'GCC Contract Standard',
  );
  const floorBasis =
    takeoff.measurementMethod === 'enclosed-rooms' && takeoff.grossEnclosedAreaM2
      ? takeoff.openSlabAreaM2 && takeoff.openSlabAreaM2 > 0
        ? `Net internal ${r2(takeoff.netFloorAreaM2 - takeoff.openSlabAreaM2)} m² (${takeoff.roomCount ?? 1} enclosed spaces) + ${takeoff.openSlabAreaM2} m² open/additional slab area across ${takeoff.slabCount ?? 1} slab(s) = ${takeoff.netFloorAreaM2} m²`
        : `Net internal ${takeoff.netFloorAreaM2} m² across ${takeoff.roomCount ?? 1} enclosed spaces (gross ${takeoff.grossEnclosedAreaM2} m² less ${takeoff.wallFootprintAreaM2 ?? 0} m² wall footprint; excl. exterior recesses)`
      : `3D slab area ${takeoff.netFloorAreaM2} m²${takeoff.slabCount && takeoff.slabCount > 1 ? ` across ${takeoff.slabCount} slabs` : ''}`;
  const hasHostSlabOrRooms = (takeoff.slabBoxAreaM2 ?? 0) > 1 || takeoff.measurementMethod === 'enclosed-rooms';
  const boothFloorM2 = takeoff.boothFloorAreaM2 ?? 0;
  if (hasHostSlabOrRooms || boothFloorM2 <= 0.25) {
    addFitout(
      'FL-POR-01',
      'Commercial Porcelain / Carpet Floor Finish',
      'Floor Finishes',
      'Supply and installation of RAK Ceramics 600x600mm porcelain / Interface carpet tile floor finish over Mapei cementitious self-leveling screed across measured net floor slab area.',
      takeoff.netFloorAreaM2,
      'Sqm',
      18,
      floorBasis,
      [
        { role: 'Field Tile / Carpet', code: 'RAK Atlas Warm', name: 'Warm Limestone Matt', hex: '#D8CFC2' },
        { role: 'Grout / Trim', code: 'RAL 7035', name: 'Light Grey Epox', hex: '#CBD0D3' },
      ],
      'RAK Ceramics',
    );
  }
  if (boothFloorM2 > 0.25) {
    addFitout(
      'FL-BTH-01',
      'Custom Exhibition Booth Raised Plinth / Carpet Flooring',
      'Floor Finishes',
      'Supply and installation of raised architectural plinth / exhibition floor finish across custom 3D built booth(s) in this session, complete with leveling sub-frame and edge trim.',
      boothFloorM2,
      'Sqm',
      28,
      `Measured across custom built 3D booth plinth(s) in session (${boothFloorM2} m²)`,
      [
        { role: 'Plinth Surface', code: 'Exhibition Deck', name: 'Raised plinth / commercial carpet', hex: '#D8CFC2' },
      ],
      'Custom Fabrication',
    );
  }
  addFitout(
    'CL-GYP-01',
    'Suspended Gypsum Board Ceiling System',
    'Ceiling Works',
    '12.5mm moisture-resistant Knauf concealed MF grid suspended ceiling with shadow-gap angle, jointing & Jotun matte white emulsion.',
    takeoff.ceilingAreaM2,
    'Sqm',
    14,
    takeoff.measurementMethod === 'enclosed-rooms'
      ? `Net reflected ceiling ${takeoff.ceilingAreaM2} m² across ${takeoff.roomCount ?? 1} enclosed spaces`
      : `Reflected ceiling ${takeoff.ceilingAreaM2} m²`,
    [{ role: 'Ceiling Board', code: 'Knauf GKB 12.5', name: 'Matte Pure White', hex: '#F5F5F3' }],
    'Knauf',
  );
  addFitout(
    'FN-PNT-01',
    'Interior Wall Skim Coat & Emulsion Paint',
    'Wall Finishes & Painting',
    'Jotun Fenomastic alkali primer, 2 coats gypsum skim putty and 2 finish coats washable matt emulsion on internal solid & curved wall surfaces.',
    takeoff.solidWallNetPaintAreaM2,
    'Sqm',
    5.5,
    takeoff.measurementMethod === 'enclosed-rooms'
      ? `${takeoff.solidWallLengthLm} lm solid walls measured per interior face (1× perimeter, 2× partitions), less openings`
      : `${takeoff.solidWallLengthLm} lm of solid walls, less openings`,
    [{ role: 'Wall Paint', code: 'Jotun 9918', name: 'Classic White Matt', hex: '#F2F1EC' }],
    'Jotun',
  );
  addFitout(
    'PT-GLS-01',
    'Acoustic Tempered Glass Partitions & Curved Pods',
    'Glazing & Partitions',
    '12mm Guardian clear toughened acoustic glazing & curved pod panels in Optima anodized aluminum low-profile head and sill channels.',
    takeoff.glassPartitionAreaM2,
    'Sqm',
    68,
    `${takeoff.glassPartitionLengthLm} lm of glass walls`,
    [
      { role: 'Glazing', code: 'Clear Low-Iron', name: '12mm Tempered Clear', hex: '#CFE8EC' },
      { role: 'Track Frame', code: 'RAL 9005', name: 'Anodized Matte Black', hex: '#18191B' },
    ],
    'Guardian Glass / Optima',
  );
  addFitout(
    'FN-SKT-01',
    'Architectural Flush Skirting (100mm)',
    'Floor Finishes',
    '100mm Gulf Extrusions anodized aluminum / porcelain skirting along solid wall perimeters excluding door openings.',
    takeoff.skirtingLengthLm,
    'Lm',
    4.5,
    `${takeoff.skirtingLengthLm} lm of wall perimeter, less doors`,
    [{ role: 'Skirting Profile', code: 'ALU-BLK-100', name: 'Brushed Anthracite', hex: '#2B2F36' }],
    'Gulf Extrusions',
  );
  addFitout(
    'DR-SWG-01',
    'Flush Acoustic Timber / Glass Doors & Ironmongery',
    'Doors & Ironmongery',
    'Full-height acoustic doors with Egger HPL/oak veneer, seals, stainless lever handles, concealed hinges and Dormakaba overhead door closers.',
    takeoff.doors.total,
    'Nos',
    220,
    `${takeoff.doors.total} doors in the model${takeoff.doors.podGlass ? ` (${takeoff.doors.podGlass} glass or pod doors)` : ''}`,
    [
      { role: 'Door Leaf', code: 'Natural Oak', name: 'Crown Oak Veneer', hex: '#C8A679' },
      { role: 'Hardware', code: 'Dormakaba SS', name: 'Brushed Stainless Steel', hex: '#B7BDC4' },
    ],
    'Dormakaba',
  );
  const ceramic = { role: 'Ceramic', code: 'Duravit White', name: 'Alpine Ceramic', hex: '#F7F7F5' };
  const chrome = { role: 'Brassware', code: 'Grohe Chrome', name: 'StarLight Chrome', hex: '#C8CDD2' };
  const san = takeoff.sanitaryCounts;
  addFitout(
    'MEP-SAN-02',
    'Commercial Wall-Hung WC Suites',
    'Sanitary & Plumbing',
    'Duravit wall-hung rimless ceramic WC pan, Geberit concealed cistern frame and brushed flush plate in wet rooms.',
    san.wc,
    'Nos',
    240,
    `${san.wc} WCs in the model`,
    [ceramic],
    'Duravit / Geberit',
    ['sub:wc'],
  );
  addFitout(
    'MEP-SAN-03',
    'Wash Basins & Chrome Mixers',
    'Sanitary & Plumbing',
    'Duravit vitreous china wash basin, wall-hung or counter-mounted as drawn, with Grohe chrome mono mixer, bottle trap & angle valves.',
    san.basin,
    'Nos',
    165,
    `${san.basin} wash basins in the model`,
    [ceramic, chrome],
    'Duravit / Grohe',
    ['sub:basin'],
  );
  addFitout(
    'MEP-SAN-04',
    'Shower Sets & Enclosures',
    'Sanitary & Plumbing',
    'Thermostatic concealed shower valve with overhead and hand shower, linear floor drain and 8mm clear tempered glass screen.',
    san.shower ?? 0,
    'Nos',
    320,
    `${san.shower ?? 0} showers in the model`,
    [chrome, { role: 'Screen', code: 'Clear Tempered 8mm', name: 'Frameless glass', hex: '#CFE8EC' }],
    'Grohe',
    ['sub:shower'],
  );
  addFitout(
    'MEP-SAN-05',
    'Bathtubs & Bath Mixers',
    'Sanitary & Plumbing',
    'Built-in acrylic bathtub with panel, thermostatic bath-shower mixer, waste and overflow.',
    san.bathtub ?? 0,
    'Nos',
    480,
    `${san.bathtub ?? 0} bathtubs in the model`,
    [{ role: 'Bath', code: 'White Acrylic', name: 'Gloss white', hex: '#F7F7F5' }, chrome],
    'Duravit / Grohe',
    ['sub:bathtub'],
  );
  addFitout(
    'MEP-SAN-06',
    'Wall-Hung Urinals',
    'Sanitary & Plumbing',
    'Vitreous china wall-hung urinal with concealed flush valve and divider screens where drawn.',
    san.urinal ?? 0,
    'Nos',
    210,
    `${san.urinal ?? 0} urinals in the model`,
    [ceramic],
    'Duravit / Geberit',
    ['sub:urinal'],
  );

  const all = [...furnitureRows, ...fitout, ...avRows];
  const counters: Record<string, number> = {};
  for (const row of all) {
    const div = DIVISION_INDEX[row.division];
    counters[div] = (counters[div] ?? 0) + 1;
    row.sn = `${div}.${String(counters[div]).padStart(2, '0')}`;
  }
  return all;
}
