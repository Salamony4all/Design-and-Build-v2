// apps/design-build-editor/src/features/sculta/scene-context.ts
// Pure-TypeScript scene, site-nature, scale, palette, and selected-item context
// extractor for Vision-AI -> Sculta CAD synthesis. Keeps zero Three.js/DOM
// imports so it runs identically on client, server routes, and Vitest.

import type { HostWallContextMm, ScultaAssemblyMetadata } from 'design-build-export-services';

export interface ArchitecturalSnapshotLike {
  ceilings?: {
    label: string;
    shape?: string;
    style?: string;
    widthM?: number;
    depthM?: number;
    dropM?: number;
    centerM?: { x: number; y: number };
    finishes?: readonly { name: string; hex?: string }[];
  }[];
  wallCladdings?: {
    label: string;
    style?: string;
    curved?: boolean;
    colourHex?: string;
    finishes?: readonly { name: string; hex?: string }[];
  }[];
  glazingExecutions?: {
    label: string;
    style?: string;
    curved?: boolean;
    frameName?: string;
  }[];
  slabFinishes?: {
    label: string;
    description?: string;
    colourHex?: string;
  }[];
}

export interface SceneDesignContext {
  /** Selected item being replaced or refined (if any). */
  selectedItem?: {
    id: string;
    name: string;
    kind?: string;
    subtype?: string;
    /** Current physical footprint & height [W, D, H] in mm. */
    dimensionsMm: [number, number, number];
    /** Current world position [x, y, z] in m. */
    positionM: [number, number, number];
    /** True when the item spans full floor-to-ceiling height (e.g. column, feature gate, portal). */
    spansCeilingHeight: boolean;
  };
  /** Architectural scale of the active floor level. */
  spaceScale: {
    ceilingHeightMm: number;
    footprintMm?: [number, number];
    wallCount: number;
    curvedWallCount: number;
  };
  /** Inferred site & space typology (e.g. luxury retail atrium, hotel lobby, exhibition hall). */
  siteNature: string;
  /** Optional user-typed location or functional note. */
  locationDescription?: string;
  /** Dominant material & finish cues from the active model. */
  paletteHints: string[];
  /** Nearby items, ceilings, and architectural features around the target location. */
  nearbyElements: string[];
  /** Host wall curvature / flatness summary when wall-mounted. */
  surfaceNote?: string;
}

function readNum(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function readVec3(v: unknown): [number, number, number] {
  if (Array.isArray(v) && v.length >= 3) {
    return [readNum(v[0], 0), readNum(v[1], 0), readNum(v[2], 0)];
  }
  return [0, 0, 0];
}

function median(values: number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/**
 * Extracts rich architectural context from live Pascal scene nodes (and active
 * architectural features) so Vision AI generates bespoke Sculta CAD assemblies
 * that match the real space scale, ceiling height, site typology, palette, and
 * host wall geometry.
 */
export function extractSceneDesignContext(
  nodes: Record<string, Record<string, unknown> | undefined>,
  opts?: {
    targetNodeId?: string;
    hostWall?: HostWallContextMm | null;
    wallMidM?: [number, number];
    archFeatures?: ArchitecturalSnapshotLike | null;
    locationDescription?: string;
  },
): SceneDesignContext {
  const wallHeightsM: number[] = [];
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let wallCount = 0;
  let curvedWallCount = 0;
  const zoneNames: string[] = [];
  const itemNames: string[] = [];

  for (const node of Object.values(nodes)) {
    if (!node) continue;
    const t = String(node.type ?? '');
    if (t === 'wall') {
      wallCount++;
      const h = readNum(node.height, 3.0);
      if (h >= 0.5 && h <= 12) wallHeightsM.push(h);
      if (Math.abs(readNum(node.curveOffset, 0)) >= 0.015) curvedWallCount++;
      const s = node.start as number[] | undefined;
      const e = node.end as number[] | undefined;
      if (Array.isArray(s) && s.length >= 2) {
        if (s[0]! < minX) minX = s[0]!;
        if (s[0]! > maxX) maxX = s[0]!;
        if (s[1]! < minZ) minZ = s[1]!;
        if (s[1]! > maxZ) maxZ = s[1]!;
      }
      if (Array.isArray(e) && e.length >= 2) {
        if (e[0]! < minX) minX = e[0]!;
        if (e[0]! > maxX) maxX = e[0]!;
        if (e[1]! < minZ) minZ = e[1]!;
        if (e[1]! > maxZ) maxZ = e[1]!;
      }
    } else if (t === 'zone') {
      const nm = typeof node.name === 'string' ? node.name.trim() : '';
      if (nm && !/^zone/i.test(nm)) zoneNames.push(nm);
    } else if (t === 'item' || t === 'column') {
      const nm = typeof node.name === 'string' ? node.name.trim() : '';
      if (nm) itemNames.push(nm);
    }
  }

  const ceilingHeightMm = Math.round(
    (opts?.hostWall?.wallHeightMm ? opts.hostWall.wallHeightMm / 1000 : median(wallHeightsM, 3.0)) * 1000,
  );
  const footprintMm: [number, number] | undefined =
    Number.isFinite(minX) && Number.isFinite(maxX) && maxX - minX > 0.5 && maxZ - minZ > 0.5
      ? [Math.round((maxX - minX) * 1000), Math.round((maxZ - minZ) * 1000)]
      : undefined;

  // Selected item inspection (when replacing/refining an existing item/column)
  let selectedItem: SceneDesignContext['selectedItem'];
  let anchorXZ: [number, number] | null = opts?.wallMidM ?? null;

  if (opts?.targetNodeId && nodes[opts.targetNodeId]) {
    const target = nodes[opts.targetNodeId]!;
    const meta = (target.metadata ?? {}) as Record<string, unknown>;
    const asset = (target.asset ?? {}) as Record<string, unknown>;
    const sculta = meta.scultaAssembly as ScultaAssemblyMetadata | undefined;
    const pos = readVec3(target.position);
    anchorXZ = [pos[0], pos[2]];

    let dimsMm: [number, number, number] = [1200, 800, 1200];
    if (sculta?.manifest?.overallMm) {
      const [w, d, h] = sculta.manifest.overallMm;
      dimsMm = [Math.round(w), Math.round(d), Math.round(h)];
    } else if (Array.isArray(asset.dimensions) && asset.dimensions.length >= 3) {
      // Pascal asset.dimensions is [W, H, D] in metres!
      const sc = Array.isArray(target.scale) && target.scale.length >= 3 ? (target.scale as number[]) : [1, 1, 1];
      const asc = Array.isArray(asset.scale) && asset.scale.length >= 3 ? (asset.scale as number[]) : [1, 1, 1];
      const wM = readNum(asset.dimensions[0], 1) * Math.abs(readNum(sc[0], 1)) * Math.abs(readNum(asc[0], 1));
      const hM = readNum(asset.dimensions[1], 1) * Math.abs(readNum(sc[1], 1)) * Math.abs(readNum(asc[1], 1));
      const dM = readNum(asset.dimensions[2], 1) * Math.abs(readNum(sc[2], 1)) * Math.abs(readNum(asc[2], 1));
      dimsMm = [
        Math.max(100, Math.round(wM * 1000)),
        Math.max(100, Math.round(dM * 1000)),
        Math.max(100, Math.round(hM * 1000)),
      ];
    } else if (target.type === 'column') {
      const wM = readNum(target.width, readNum(target.radius, 0.35) * 2);
      const dM = readNum(target.depth, wM);
      const hM = readNum(target.height, ceilingHeightMm / 1000);
      dimsMm = [Math.round(wM * 1000), Math.round(dM * 1000), Math.round(hM * 1000)];
    }

    const name =
      (typeof target.name === 'string' && target.name.trim()) ||
      (typeof asset.name === 'string' && asset.name.trim()) ||
      String(target.type ?? 'Item');
    const kind = typeof meta.kind === 'string' ? meta.kind : undefined;
    const subtype = typeof meta.subtype === 'string' ? meta.subtype : undefined;
    const spansCeilingHeight =
      dimsMm[2] >= ceilingHeightMm * 0.8 ||
      /\b(column|pillar|pier|floor[- ]?to[- ]?ceiling|full[- ]?height|gate|arch|portal|canopy support|totem)\b/i.test(
        `${name} ${kind ?? ''} ${subtype ?? ''}`,
      );

    selectedItem = {
      id: opts.targetNodeId,
      name,
      kind,
      subtype,
      dimensionsMm: dimsMm,
      positionM: pos,
      spansCeilingHeight,
    };
  }

  if (!anchorXZ && Number.isFinite(minX) && Number.isFinite(maxX)) {
    anchorXZ = [(minX + maxX) / 2, (minZ + maxZ) / 2];
  }

  // Nearby elements within ~5m of anchor
  const nearbyCounts = new Map<string, number>();
  const nearbyElements: string[] = [];
  if (anchorXZ) {
    const [ax, az] = anchorXZ;
    for (const [id, node] of Object.entries(nodes)) {
      if (!node || id === opts?.targetNodeId) continue;
      if (node.type !== 'item' && node.type !== 'column') continue;
      const p = readVec3(node.position);
      const dist = Math.hypot(p[0] - ax, p[2] - az);
      if (dist <= 5.2) {
        const nm = (typeof node.name === 'string' && node.name.trim()) || String(node.type);
        nearbyCounts.set(nm, (nearbyCounts.get(nm) ?? 0) + 1);
      }
    }
    for (const [nm, count] of [...nearbyCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)) {
      nearbyElements.push(count > 1 ? `${count}× ${nm}` : nm);
    }
  }

  // Architectural features (ceilings, glazing, claddings, floors)
  const arch = opts?.archFeatures;
  const paletteSet = new Set<string>();
  const siteTokens = new Set<string>();

  if (arch?.ceilings?.length) {
    for (const c of arch.ceilings) {
      const dist = anchorXZ && c.centerM ? Math.hypot(c.centerM.x - anchorXZ[0], c.centerM.y - anchorXZ[1]) : 0;
      const sizeStr = c.widthM ? ` (${c.shape === 'circular' ? 'Ø' : ''}${c.widthM.toFixed(1)}m)` : '';
      if (!anchorXZ || dist <= 6.5) {
        nearbyElements.unshift(`Overhead ${c.label}${sizeStr}`);
      }
      siteTokens.add(c.label);
      for (const f of c.finishes ?? []) {
        if (f.name) paletteSet.add(f.name);
      }
    }
  }
  if (arch?.glazingExecutions?.length) {
    for (const g of arch.glazingExecutions) {
      siteTokens.add(g.curved ? `curved ${g.label}` : g.label);
      if (g.frameName) paletteSet.add(`${g.frameName} architectural mullions`);
    }
  }
  if (arch?.wallCladdings?.length) {
    for (const w of arch.wallCladdings) {
      if (w.label) paletteSet.add(w.label);
      for (const f of w.finishes ?? []) {
        if (f.name) paletteSet.add(f.name);
      }
    }
  }
  if (arch?.slabFinishes?.length) {
    for (const s of arch.slabFinishes) {
      if (s.label) paletteSet.add(`${s.label} flooring`);
    }
  }

  // Infer rich site nature from zones + item mix + architectural features
  const allCorpus = [...zoneNames, ...itemNames, ...siteTokens].join(' ').toLowerCase();
  const inferredTypes: string[] = [];
  if (/\b(duty free|retail|boutique|vitrine|showcase|display counter|shop|store|perfume|jewelry)\b/.test(allCorpus)) {
    inferredTypes.push('Luxury Retail / Duty Free Commercial Atrium');
  }
  if (/\b(lobby|lounge|reception|vip|concierge|hotel)\b/.test(allCorpus)) {
    inferredTypes.push('Hospitality Lobby & VIP Lounge');
  }
  if (/\b(exhibition|expo|pavilion|booth|gallery|showroom)\b/.test(allCorpus)) {
    inferredTypes.push('Exhibition Showroom / Pavilion');
  }
  if (/\b(office|meeting|boardroom|workstation|desk)\b/.test(allCorpus)) {
    inferredTypes.push('Contemporary Executive Office');
  }
  if (/\b(living|bedroom|villa|kitchen|dining|residential)\b/.test(allCorpus)) {
    inferredTypes.push('Bespoke Luxury Residential Interior');
  }
  if (inferredTypes.length === 0) {
    inferredTypes.push(curvedWallCount >= 2 ? 'Contemporary Curved Architectural Commercial Interior' : 'Contemporary Architectural Interior');
  }
  const uniqueZones = [...new Set(zoneNames)].slice(0, 5);
  const siteNature = [
    inferredTypes.join(' / '),
    uniqueZones.length > 0 ? `zones: ${uniqueZones.join(', ')}` : '',
    curvedWallCount > 0 ? `${curvedWallCount} curved architectural walls` : '',
  ]
    .filter(Boolean)
    .join(' — ');

  if (paletteSet.size === 0) {
    if (/\b(walnut|oak|wood|timber|slat|fluted)\b/.test(allCorpus)) paletteSet.add('warm walnut/oak timber');
    if (/\b(bronze|brass|gold|champagne)\b/.test(allCorpus)) paletteSet.add('brushed bronze PVD');
    if (/\b(marble|travertine|stone|gypsum|plaster)\b/.test(allCorpus)) paletteSet.add('warm off-white plaster & stone');
    if (/\b(glass|glazing|vitrine)\b/.test(allCorpus)) paletteSet.add('clear/tinted architectural glass');
  }

  // Host wall curvature note
  let surfaceNote: string | undefined;
  if (opts?.hostWall) {
    const hw = opts.hostWall;
    const isCurved = typeof hw.curveOffsetMm === 'number' && Math.abs(hw.curveOffsetMm) >= 15;
    if (isCurved) {
      const sgn = hw.side === 'exterior' ? -1 : 1;
      const concave = hw.curveOffsetMm! * sgn > 0;
      const rApprox = hw.arcRadiusMm
        ? Math.round(concave ? hw.arcRadiusMm - hw.wallThicknessMm / 2 : hw.arcRadiusMm + hw.wallThicknessMm / 2)
        : Math.round(hw.wallLengthMm);
      surfaceNote = `Curved ${concave ? 'concave' : 'convex'} wall face (R=${rApprox} mm, developed arc length ${hw.wallLengthMm} mm × height ${hw.wallHeightMm} mm). Author geometry cleanly in flat coordinates spanning X in [-W/2, +W/2] with W=${hw.wallLengthMm} mm and back face at Y=+D/2; the CAD pipeline conformally bends all wide panels smoothly along R=${rApprox} mm to hug the curved wall flush.`;
    } else {
      surfaceNote = `Straight flat elevation wall (${hw.wallLengthMm} mm wide × ${hw.wallHeightMm} mm tall). Keep geometry planar and crisp with back face flush at Y=+D/2.`;
    }
  }

  return {
    selectedItem,
    spaceScale: {
      ceilingHeightMm,
      footprintMm,
      wallCount,
      curvedWallCount,
    },
    siteNature,
    locationDescription: opts?.locationDescription?.trim() || undefined,
    paletteHints: [...paletteSet].slice(0, 8),
    nearbyElements: nearbyElements.slice(0, 8),
    surfaceNote,
  };
}

/** Formats `SceneDesignContext` into a structured architectural brief for Vision-AI CAD synthesis. */
export function formatSceneContextForPrompt(ctx: SceneDesignContext): string {
  const lines: string[] = [];
  lines.push('--- LIVE ARCHITECTURAL SITE & SCALE CONTEXT ---');
  lines.push(`Site nature: ${ctx.siteNature}`);
  lines.push(
    `Space scale: ceiling height = ${ctx.spaceScale.ceilingHeightMm} mm` +
      (ctx.spaceScale.footprintMm
        ? `, floorplan span = ${(ctx.spaceScale.footprintMm[0] / 1000).toFixed(1)}m × ${(ctx.spaceScale.footprintMm[1] / 1000).toFixed(1)}m`
        : '') +
      ` (${ctx.spaceScale.wallCount} walls, ${ctx.spaceScale.curvedWallCount} curved).`,
  );
  if (ctx.selectedItem) {
    const [w, d, h] = ctx.selectedItem.dimensionsMm;
    lines.push(
      `Selected item being replaced/transformed: "${ctx.selectedItem.name}"` +
        (ctx.selectedItem.subtype ? ` [${ctx.selectedItem.subtype}]` : '') +
        `, current footprint & height = ${w} × ${d} × ${h} mm (W × D × H).`,
    );
    if (ctx.selectedItem.spansCeilingHeight) {
      lines.push(
        `CRITICAL HEIGHT SCALE: This element spans FULL FLOOR-TO-CEILING height (~${Math.max(h, ctx.spaceScale.ceilingHeightMm)} mm). Keep total H ≈ ${ctx.spaceScale.ceilingHeightMm} mm (floor z=0 to ceiling/canopy z=${ctx.spaceScale.ceilingHeightMm}) — NEVER shrink a full-height column, gate, portal, or feature installation down to counter height!`,
      );
    } else {
      lines.push(
        `Target scale guidance: stay harmonious with the selected item footprint (${w}×${d} mm) and ceiling clearance (${ctx.spaceScale.ceilingHeightMm} mm) unless the user prompt explicitly requests different dimensions.`,
      );
    }
  }
  if (ctx.locationDescription) {
    lines.push(`Placement / location note: ${ctx.locationDescription}`);
  }
  if (ctx.surfaceNote) {
    lines.push(`Host surface geometry: ${ctx.surfaceNote}`);
  }
  if (ctx.nearbyElements.length > 0) {
    lines.push(`Surrounding elements within 5m: ${ctx.nearbyElements.join('; ')}.`);
  }
  if (ctx.paletteHints.length > 0) {
    lines.push(`Existing space material & finish palette (harmonize look & feel): ${ctx.paletteHints.join(', ')}.`);
  }
  return lines.join('\n');
}
