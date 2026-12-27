import { photoWallSchema, type PhotoWall, type WallShape } from './photo-wall-fit';
import type { DeterministicExtract } from './deterministic-extract';

function shapeFromOutline(
  outline: DeterministicExtract['silhouette'],
  depth: number,
): WallShape {
  return {
    points: outline.points,
    color: outline.color,
    depth,
  };
}

/** Convert recovered outlines into the existing photo-wall CAD recipe. */
export function deterministicWallRecipe(
  extract: DeterministicExtract,
  wallAspect: number,
  keepAspect = true,
): PhotoWall {
  const shapes: WallShape[] = [
    shapeFromOutline(extract.silhouette, Math.max(0.16, extract.silhouette.depth * 0.55)),
    ...extract.details.map((detail) => shapeFromOutline(detail, Math.max(0.28, detail.depth))),
  ];
  const photoAspect = extract.width / extract.height;
  const recipe: PhotoWall = {
    version: 1,
    preservePaint: true,
    backing: extract.backing,
    panels: [],
    shapes,
  };
  if (keepAspect) {
    const width = Math.min(1, photoAspect / wallAspect);
    const height = Math.min(1, wallAspect / photoAspect);
    recipe.referenceBox = {
      left: (1 - width) / 2,
      top: (1 - height) / 2,
      right: (1 + width) / 2,
      bottom: (1 + height) / 2,
    };
  }
  return photoWallSchema.parse(recipe);
}
