import type { HybridScultaPipelineResult } from './hybrid-sculta-booth';

interface Quality {
  verified: boolean;
  clashes: number;
  unsupported: number;
  omitted: number;
  items: number;
  fit?: { score: number; silhouetteIoU: number; edgeErrorPx: number } | null;
}

export function assemblyQuality(result: HybridScultaPipelineResult): Quality {
  return {
    verified: result.verified,
    clashes: result.clashCount,
    unsupported: result.compiled.manifest.unsupportedParts?.length ?? 0,
    omitted: result.omittedPartIds.length,
    items: result.furniture.length,
    fit: result.fit,
  };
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
