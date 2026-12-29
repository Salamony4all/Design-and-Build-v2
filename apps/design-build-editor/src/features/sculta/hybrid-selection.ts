import type { HybridScultaPipelineResult } from './hybrid-sculta-booth';

interface Quality {
  verified: boolean;
  slenderTrimOnly?: boolean;
  clashes: number;
  unsupported: number;
  omitted: number;
  items: number;
  fit?: { score: number; silhouetteIoU: number; edgeErrorPx: number; blockedOpeningFraction?: number } | null;
}

export function assemblyQuality(result: HybridScultaPipelineResult): Quality {
  const warnings = result.compiled.manifest.warnings ?? [];
  return {
    verified: result.verified,
    slenderTrimOnly: warnings.length > 0 && warnings.every(w => /^CAD lint \(batten_\d+\): extreme aspect ratio/.test(w)),
    clashes: result.clashCount,
    unsupported: result.compiled.manifest.unsupportedParts?.length ?? 0,
    omitted: result.omittedPartIds.length,
    items: result.furniture.length,
    fit: result.fit,
  };
}

/** Prefer clean independent components when the measured shape is retained. */
export function preferComponents(original: Quality, parts: Quality): boolean {
  if (parts.clashes || parts.unsupported || parts.omitted || !parts.fit) return false;
  if (!parts.verified && (original.verified || !parts.slenderTrimOnly)) return false;
  if (!original.fit) return false;
  const overlap = parts.fit.silhouetteIoU - original.fit.silhouetteIoU;
  const gain = parts.fit.score - original.fit.score;
  const edgeRatio = parts.fit.edgeErrorPx / Math.max(.01, original.fit.edgeErrorPx);
  // Guard against blank walls, overfilled apertures and lost seating groups.
  if (parts.items * 2 < original.items || edgeRatio > 1.12) return false;
  // Restoring a photographed opening can lower overlap when people stand in it.
  const cleared = (original.fit.blockedOpeningFraction ?? 0) - (parts.fit.blockedOpeningFraction ?? 0);
  if (cleared > .4 && edgeRatio < 1 && gain > .05 && overlap >= -.08) return true;
  if (overlap < -.05) return false;
  return gain >= -.012 && (overlap >= -.015 || edgeRatio < .92 || !original.verified);
}

/** Compare the two full assemblies. Large occlusions can change inferred camera pose. */
export function preferSemantic(original: Quality, candidate: Quality): boolean {
  if (candidate.clashes > original.clashes || candidate.unsupported > original.unsupported ||
      (original.verified && !candidate.verified)) return false;
  if (!original.fit || !candidate.fit) return !original.fit && !!candidate.fit;
  const overlap = candidate.fit.silhouetteIoU - original.fit.silhouetteIoU;
  const edgeGain = 1 - candidate.fit.edgeErrorPx / Math.max(.01, original.fit.edgeErrorPx);
  if (overlap < -.03 || edgeGain < -.10 || candidate.omitted > original.omitted) return false;
  // A missing furniture group can look like a smoother, better-fitting wall.
  if (candidate.items * 2 < original.items && overlap < .04) return false;
  return candidate.fit.score >= original.fit.score ||
    (candidate.items > original.items && edgeGain >= .15 && overlap >= -.03);
}
