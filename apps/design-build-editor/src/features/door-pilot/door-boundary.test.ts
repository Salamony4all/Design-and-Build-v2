import { describe, it, expect } from 'vitest';
import { DoorNode } from '@pascal-app/core';
import {
  selectDoorInstallerInput,
  selectEligibleDoors,
  isInstallationEligible,
  type BoundaryDoorManifest,
  type RuntimeWallMap,
} from './door-boundary';
import {
  GLASS_PARTITION_FRAME_THICKNESS_M,
  isFullGlassDoorNode,
  isGlassWallNode,
  resolvePascalDoorRenderConfig,
  upgradeWideDoorsInScene,
} from './door-type-map';

/**
 * Regression fixture modelling the exact CODE_06 route response shape after the
 * 25-door restore: 25 accepted (mix of ANNOTATION_ASSISTED_GEOMETRY_VERIFIED and
 * ANNOTATION_ASSISTED_REVIEW_REQUIRED, none self-flagged), 11 review records with
 * reason AUDIT_GRANULARITY_CONFLICT that *reference* accepted assemblies via
 * relatedAcceptedAssemblyId, 202 diagnostic review candidates, and 63 rejected.
 *
 * The critical invariant: a candidate review record that references an accepted
 * assembly must NOT cause that accepted door to be dropped from the installer.
 */
function buildFixture() {
  const accepted: BoundaryDoorManifest['accepted'] = [];
  // 25 accepted doors across 25 distinct physical walls.
  for (let i = 0; i < 25; i += 1) {
    accepted.push({
      doorAssemblyId: `door-${String(i).padStart(3, '0')}`,
      selectedPhysicalWallId: `wall-${i}`,
      wallLocalInterval: { startM: 0.5 + (i % 3) * 0.2, endM: 0.9 + (i % 3) * 0.2 },
      widthM: 0.9,
      // None are self-flagged non-installable -> all 25 eligible.
      automaticInstallationAllowed: true,
      evidenceMode: i % 2 === 0 ? 'ANNOTATION_ASSISTED_GEOMETRY_VERIFIED' : 'ANNOTATION_ASSISTED_REVIEW_REQUIRED',
    });
  }

  const review: BoundaryDoorManifest['review'] = [];
  // 11 AUDIT_GRANULARITY_CONFLICT records that reference accepted assemblies.
  for (let i = 0; i < 11; i += 1) {
    review.push({
      doorAssemblyId: `review-audit-${i}`,
      reviewReason: 'AUDIT_GRANULARITY_CONFLICT',
      automaticInstallationAllowed: false,
      relatedAcceptedAssemblyId: `door-${i}`,
    });
  }
  // 202 diagnostic review candidates (no relatedAcceptedAssemblyId).
  for (let i = 0; i < 202; i += 1) {
    review.push({
      doorAssemblyId: `review-diag-${i}`,
      reviewReason: 'EXTRACTION_CANDIDATE',
      automaticInstallationAllowed: false,
    });
  }

  const rejected = Array.from({ length: 63 }, (_, i) => ({ doorAssemblyId: `rej-${i}` }));

  return { accepted, review, rejected } as BoundaryDoorManifest;
}

function buildWallMap(accepted: BoundaryDoorManifest['accepted']): RuntimeWallMap {
  const map: RuntimeWallMap = {};
  for (const d of accepted ?? []) {
    const wid = d.selectedPhysicalWallId;
    if (wid !== undefined) {
      map[wid] = { liveNodeId: `live-${wid}`, type: 'wall' };
    }
  }
  return map;
}

describe('door route-to-installer boundary (25-door restore)', () => {
  const manifest = buildFixture();
  const wallMap = buildWallMap(manifest.accepted);

  it('preserves all 25 accepted doors through the boundary', () => {
    const res = selectDoorInstallerInput(manifest, wallMap);
    expect(res.accepted).toBe(25);
    expect(res.installationEligible).toBe(25);
    expect(res.mapped).toBe(25);
    expect(res.failedMapping).toBe(0);
    expect(res.installerInput).toBe(25);
  });

  it('does not exclude a door merely because a review record references it', () => {
    // door-000..door-010 are referenced by the 11 AUDIT_GRANULARITY_CONFLICT records.
    const eligibleIds = selectEligibleDoors(manifest).map((d) => d.doorAssemblyId);
    for (let i = 0; i < 11; i += 1) {
      expect(eligibleIds).toContain(`door-${String(i).padStart(3, '0')}`);
    }
    expect(eligibleIds).toHaveLength(25);
  });

  it('excludes only doors self-flagged non-installable', () => {
    expect(isInstallationEligible({ doorAssemblyId: 'a', automaticInstallationAllowed: false })).toBe(false);
    expect(isInstallationEligible({ doorAssemblyId: 'a', automaticInstallationAllowed: true })).toBe(true);
    expect(isInstallationEligible({ doorAssemblyId: 'a' })).toBe(true); // undefined => eligible
  });

  it('keeps review-only records out of the installer input', () => {
    const res = selectDoorInstallerInput(manifest, wallMap);
    // No installer door id may match a review id.
    const reviewIds = new Set((manifest.review ?? []).map((r) => r.doorAssemblyId));
    for (const d of res.installerDoors) {
      expect(reviewIds.has(d.doorAssemblyId)).toBe(false);
    }
    // The 11 audit references + 202 diagnostics + 63 rejected never appear.
    expect(res.installerInput).not.toBe(11 + 202 + 63);
    expect(res.installerInput).toBe(25);
  });

  it('fails explicitly (and only) when a runtime host is missing', () => {
    const partialMap: RuntimeWallMap = {};
    // Only the first 20 walls exist in the runtime map.
    for (const d of manifest.accepted ?? []) {
      const wid = d.selectedPhysicalWallId;
      if (wid !== undefined && Number(d.doorAssemblyId.split('-')[1]) < 20) {
        partialMap[wid] = { liveNodeId: `live-${wid}`, type: 'wall' };
      }
    }
    const res = selectDoorInstallerInput(manifest, partialMap);
    expect(res.mapped).toBe(20);
    expect(res.failedMapping).toBe(5);
    expect(res.failureReasons).toHaveLength(5);
    expect(res.failureReasons.every((f) => f.reason === 'MISSING_RUNTIME_HOST')).toBe(true);
    // No record disappears without a reason: eligible count is still 25.
    expect(res.installationEligible).toBe(25);
  });

  it('rejects duplicate accepted ids explicitly when no runtime host exists', () => {
    const dupManifest: BoundaryDoorManifest = {
      accepted: [
        { doorAssemblyId: 'door-000', selectedPhysicalWallId: 'wall-0' },
        { doorAssemblyId: 'door-000', selectedPhysicalWallId: 'wall-0' },
      ],
    };
    // No wall map -> both fail mapping; the duplication is visible in failureReasons.
    const res = selectDoorInstallerInput(dupManifest, {});
    expect(res.installationEligible).toBe(2);
    expect(res.failedMapping).toBe(2);
    expect(res.failureReasons.filter((f) => f.doorAssemblyId === 'door-000')).toHaveLength(2);
  });

  it('produces a coherent, lossless boundary (no unexplained record loss)', () => {
    const res = selectDoorInstallerInput(manifest, wallMap);
    // eligible (25) == mapped (25) + failedMapping (0) by construction.
    expect(res.installationEligible).toBe(res.mapped + res.failedMapping);
    expect(res.failureReasons).toHaveLength(res.failedMapping);
  });
});

describe('Pascal native double-door mapping & auto-upgrade', () => {
  it('maps DOUBLE_SWING and wide doors (>= 1.32m) to native Pascal 2-leaf double/french DoorNodes', () => {
    const dblCfg = resolvePascalDoorRenderConfig({ rawDoorType: 'DOUBLE_SWING', widthM: 1.9 });
    expect(dblCfg.doorType).toBe('double');
    expect(dblCfg.leafCount).toBe(2);

    const parsedDouble = DoorNode.parse({
      id: 'door_double_test',
      name: 'Double Door',
      parentId: 'wall_1',
      wallId: 'wall_1',
      width: 1.9,
      height: 2.1,
      doorType: dblCfg.doorType,
      leafCount: dblCfg.leafCount,
      contentPadding: dblCfg.contentPadding,
      segments: dblCfg.segments,
      position: [1.15, 1.05, 0],
      rotation: [0, 0, 0],
    });
    expect(parsedDouble.doorType).toBe('double');
    expect(parsedDouble.leafCount).toBe(2);

    expect(resolvePascalDoorRenderConfig({ rawDoorType: 'SINGLE_SWING', widthM: 1.8 }).doorType).toBe('double');
    expect(resolvePascalDoorRenderConfig({ rawDoorType: 'DOUBLE_SWING', widthM: 1.8, glazed: true }).doorType).toBe('french');
    expect(resolvePascalDoorRenderConfig({ rawDoorType: 'SLIDING', widthM: 1.6 }).doorType).toBe('sliding');
    const singleCfg = resolvePascalDoorRenderConfig({ rawDoorType: 'SINGLE_SWING', widthM: 0.9 });
    expect(singleCfg.doorType).toBe('hinged');
    expect(singleCfg.leafCount).toBe(1);
  });

  it('upgrades existing wide hinged doors in loaded scenes while respecting manual user edits', () => {
    const nodes: Record<string, Record<string, unknown>> = {
      d_wide: { id: 'd_wide', type: 'door', width: 1.9, height: 2.1, doorType: 'hinged', leafCount: 1, metadata: {} },
      d_single: { id: 'd_single', type: 'door', width: 0.9, height: 2.1, doorType: 'hinged', leafCount: 1, metadata: {} },
      d_manual: { id: 'd_manual', type: 'door', width: 1.6, height: 2.1, doorType: 'hinged', leafCount: 1, metadata: { userEditedDoorType: true } },
    };
    const dirtyNodes = new Set<string>();
    const upgraded = upgradeWideDoorsInScene({
      nodes,
      dirtyNodes,
      updateNode: (id, patch) => {
        nodes[id] = { ...nodes[id], ...patch };
      },
    });
    expect(upgraded).toBe(1);
    expect(nodes.d_wide!.doorType).toBe('double');
    expect(nodes.d_wide!.leafCount).toBe(2);
    expect(dirtyNodes.has('d_wide')).toBe(true);
    expect(nodes.d_single!.doorType).toBe('hinged');
    expect(nodes.d_manual!.doorType).toBe('hinged');
  });

  it('prevents solid wooden/panel doors on glass partitions across config resolution and scene upgrade', () => {
    expect(isGlassWallNode({ material: { preset: 'glass' } })).toBe(true);
    expect(isGlassWallNode({ metadata: { wallClassification: 'GLASS_PARTITION' } })).toBe(true);
    expect(isGlassWallNode({ metadata: { manualWallTreatment: { surfaceMode: 'clear-glass' } } })).toBe(true);
    expect(isGlassWallNode({ metadata: { manualWallTreatment: { surfaceMode: 'fluted-glass' } } })).toBe(true);
    expect(isGlassWallNode({ materialPreset: 'white', metadata: {} })).toBe(false);

    // Every door type hosted on a glass partition must use full-height glass segments & slim aluminum frame
    for (const raw of ['SINGLE_SWING', 'DOUBLE_SWING', 'FRENCH', 'SLIDING', 'FOLDING']) {
      const cfg = resolvePascalDoorRenderConfig({
        rawDoorType: raw,
        widthM: raw === 'DOUBLE_SWING' ? 1.8 : 0.95,
        hostedOnGlassPartition: true,
      });
      expect(cfg.segments.length).toBeGreaterThan(0);
      expect(cfg.segments.every((s) => s.type === 'glass')).toBe(true);
      expect(cfg.frameThickness).toBe(GLASS_PARTITION_FRAME_THICKNESS_M);
      expect(cfg.threshold).toBe(false);
      expect(cfg.slots?.frame).toBe('library:preset-nearblack');
    }

    // Upgrading an already-loaded scene with wooden doors mounted on glass partitions enforces glass doors
    const nodes: Record<string, Record<string, unknown>> = {
      w_glass: { id: 'w_glass', type: 'wall', material: { preset: 'glass' }, metadata: { wallClassification: 'GLASS_PARTITION' } },
      w_solid: { id: 'w_solid', type: 'wall', materialPreset: 'white', metadata: {} },
      d_on_glass: {
        id: 'd_on_glass',
        type: 'door',
        parentId: 'w_glass',
        wallId: 'w_glass',
        width: 0.9,
        height: 2.1,
        doorType: 'hinged',
        frameThickness: 0.05,
        segments: [{ type: 'panel', heightRatio: 1, columnRatios: [1], dividerThickness: 0.03, panelDepth: 0.01, panelInset: 0.04 }],
        metadata: { userEditedDoorType: true },
      },
      d_on_solid: {
        id: 'd_on_solid',
        type: 'door',
        parentId: 'w_solid',
        wallId: 'w_solid',
        width: 0.9,
        height: 2.1,
        doorType: 'hinged',
        frameThickness: 0.05,
        segments: [{ type: 'panel', heightRatio: 1, columnRatios: [1], dividerThickness: 0.03, panelDepth: 0.01, panelInset: 0.04 }],
        metadata: {},
      },
    };
    const dirtyNodes = new Set<string>();
    const upgraded = upgradeWideDoorsInScene({
      nodes,
      dirtyNodes,
      updateNode: (id, patch) => {
        nodes[id] = { ...nodes[id], ...patch };
      },
    });
    expect(upgraded).toBe(1);
    expect(isFullGlassDoorNode(nodes.d_on_glass)).toBe(true);
    expect(nodes.d_on_glass!.frameThickness).toBe(GLASS_PARTITION_FRAME_THICKNESS_M);
    expect(nodes.d_on_glass!.threshold).toBe(false);
    expect((nodes.d_on_glass!.metadata as Record<string, unknown>).hostedOnGlassPartition).toBe(true);
    expect(dirtyNodes.has('d_on_glass')).toBe(true);
    // Solid wall door remains untouched solid panel
    expect(isFullGlassDoorNode(nodes.d_on_solid)).toBe(false);
  });
});
