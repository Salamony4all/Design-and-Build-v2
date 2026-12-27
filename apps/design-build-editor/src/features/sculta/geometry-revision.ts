// apps/design-build-editor/src/features/sculta/geometry-revision.ts
// Deterministic, zero-dependency revision fingerprint binding GLB, STEP, and SVG
// artifacts to the exact compiled Sculta source, parameters, deformation state,
// and CAD engine — preventing stale, flat, or substitute downloads.

import type { HostWallContextMm, ScultaAssemblyMetadata } from 'design-build-export-services';

function fnv1a64Hex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch ^ ((i & 0xff) + 1);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/** Returns true when a Sculta source script references external binary mesh assets via `load(...)`. */
export function hasExternalMeshLoad(sourceScript?: string | null): boolean {
  return typeof sourceScript === 'string' && /\bload\s*\(/.test(sourceScript);
}

/** Only replay literal, named inputs from this assembly. Never feed its compiled output back into remesh(). */
export function resolveScultaSourceAssets(
  script: string,
  sources?: Record<string, string>,
): Record<string, string> | null {
  const required = new Map<string, string>();
  for (const match of script.matchAll(/\bload\s*\(\s*(?:(["'])([A-Za-z0-9._-]{1,64})\1\s*\))?/g)) {
    const name = match[2];
    if (!name || !sources || !Object.prototype.hasOwnProperty.call(sources, name)) return null;
    const value = sources[name];
    if (typeof value !== 'string' || !value.length) return null;
    required.set(name, value);
  }
  return Object.fromEntries(required);
}

/** Fast deterministic content hash for overridden or loaded binary GLB meshes. */
export function hashGlbOverrideBase64(glbBase64: string): string {
  return `glb_${glbBase64.length}_${fnv1a64Hex(glbBase64)}`;
}

export function isDeformedMeshOnlySculta(
  meta?: Partial<
    Pick<
      ScultaAssemblyMetadata,
      'deformedMeshOnly' | 'curvedWallRadiusMm' | 'basReliefSpec' | 'hostWallContext' | 'sourceScript' | 'meshOverrideHash'
    >
  > | null,
): boolean {
  if (!meta) return false;
  if (meta.deformedMeshOnly) return true;
  if (hasExternalMeshLoad(meta.sourceScript)) return true;
  if (typeof meta.meshOverrideHash === 'string' && meta.meshOverrideHash.trim().length > 0) return true;
  if (typeof meta.curvedWallRadiusMm === 'number' && Number.isFinite(meta.curvedWallRadiusMm) && meta.curvedWallRadiusMm > 0) {
    return true;
  }
  if (meta.basReliefSpec && typeof meta.basReliefSpec === 'object') return true;
  if (meta.hostWallContext && Math.abs(meta.hostWallContext.curveOffsetMm ?? 0) >= 15) return true;
  return false;
}

export function computeScultaGeometryRevision(input: {
  sourceScript?: string;
  params?: Record<string, number>;
  engine?: string;
  curvedWallRadiusMm?: number;
  basReliefSpec?: Record<string, unknown>;
  hostWallContext?: HostWallContextMm | null;
  meshOverrideHash?: string;
}): string {
  const sortedParams = Object.keys(input.params ?? {}).sort().map((k) => [k, input.params![k]]);
  const payloadObj: Record<string, unknown> = {
    s: (input.sourceScript ?? '').trim(),
    p: sortedParams,
    e: input.engine ?? '',
    c: input.curvedWallRadiusMm ?? 0,
    r: input.basReliefSpec ?? null,
    w: input.hostWallContext
      ? [
          input.hostWallContext.wallLengthMm,
          input.hostWallContext.wallHeightMm,
          input.hostWallContext.curveOffsetMm ?? 0,
          input.hostWallContext.chordLengthMm,
          input.hostWallContext.arcRadiusMm,
          input.hostWallContext.wallThicknessMm,
          input.hostWallContext.side,
        ]
      : null,
  };
  if (input.meshOverrideHash) {
    payloadObj.m = input.meshOverrideHash;
  }
  const payload = JSON.stringify(payloadObj);
  return `rev_${fnv1a64Hex(payload)}`;
}

export function isExactCadEngine(engine?: string | null): boolean {
  return engine === 'sculta-worker' || engine === 'sculta-cli';
}

/** Derive the expected revision from live inputs, never from the cache being checked. */
export function currentGeometryRevision(meta: Partial<ScultaAssemblyMetadata>): string {
  return computeScultaGeometryRevision({
    ...meta,
    engine: meta.manifest?.sourceEngine ?? meta.engineVersion,
  });
}

/** Old saves with no provenance must rebuild their CAD before it can be exported. */
export function hasCurrentCadArtifacts(meta?: Partial<ScultaAssemblyMetadata>): boolean {
  return !!meta?.sourceScript && !!meta.artifactRevision && !isDeformedMeshOnlySculta(meta) &&
    isExactCadEngine(meta.manifest?.sourceEngine) &&
    meta.artifactRevision === meta.geometryRevision &&
    meta.geometryRevision === currentGeometryRevision(meta);
}

/**
 * Deep-clones an ItemNode's metadata for Duplicate so every physical placement
 * owns a unique `pieceId`, `placementId`, `boothGroupId`, and `manifest.assemblyId`
 * while preserving the shared `designRevision` (so identical duplicates share 1
 * shop-drawing sheet with `×2` multiplied cutting-list / nesting / LED quantities).
 */
export function cloneItemMetadataForDuplicate(
  rawMeta: unknown,
  originalNodeId: string,
  newNodeId: string,
): Record<string, unknown> {
  const cloned: Record<string, unknown> =
    rawMeta && typeof rawMeta === 'object'
      ? (JSON.parse(JSON.stringify(rawMeta)) as Record<string, unknown>)
      : {};

  cloned.isNew = true;
  cloned.source = cloned.source === 'sculta-parametric' ? 'sculta-parametric' : 'manual-pro';
  cloned.creationMethod = 'manual-pro';
  cloned.duplicatedFromNodeId = originalNodeId;
  cloned.sourceRecordId = null;
  cloned.pieceId = newNodeId;
  cloned.placementId = newNodeId;

  if (typeof cloned.boothGroupId === 'string' && cloned.boothGroupId) {
    const newBoothGroupId = `booth_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    cloned.boothGroupId = newBoothGroupId;
    if (cloned.boothProcess && typeof cloned.boothProcess === 'object') {
      (cloned.boothProcess as Record<string, unknown>).boothGroupId = newBoothGroupId;
    }
  }

  if (cloned.scultaAssembly && typeof cloned.scultaAssembly === 'object') {
    const sculta = cloned.scultaAssembly as Partial<ScultaAssemblyMetadata> & {
      manifest?: {
        assemblyId?: string;
        nodeId?: string;
        designRevision?: string;
      };
    };
    const sharedDesignRevision = sculta.sourceScript ? currentGeometryRevision(sculta) : sculta.manifest?.designRevision;
    // A duplicate may share the drawing identity. It cannot authenticate an old export.
    if (!hasCurrentCadArtifacts(sculta)) {
      delete sculta.stepBase64;
      delete sculta.blueprintSvg;
      delete sculta.artifactRevision;
    }
    if (!sculta.geometryRevision && sharedDesignRevision) sculta.geometryRevision = sharedDesignRevision;
    if (sculta.manifest && typeof sculta.manifest === 'object') {
      if (sharedDesignRevision) sculta.manifest.designRevision = sharedDesignRevision;
      sculta.manifest.assemblyId = newNodeId;
      sculta.manifest.nodeId = newNodeId;
    }
  }

  return cloned;
}
