import { describe, expect, it } from 'vitest';
import type { HostWallContextMm } from 'design-build-export-services';
import {
  CNC_KERF_CLEARANCE_MM,
  MAX_SHAPE_POINTS,
  cleanAndSimplifyPolygon,
  cleanNormalizedOutline,
  cleanPolygonPaths,
  enforceMinStemWidthMm,
  inflatePolygons,
  isSimplePolygon,
  polygonIntersectsDiscMm,
  signedArea,
  unionPolygonsMm,
  type Point2D,
} from './polygon-clean';
import { PHOTO_WALL_SCRIPT_BUDGET_CHARS, photoWallCad } from './photo-wall-cad';
import type { PhotoWall, WallShape } from './photo-wall-fit';
import { validShape } from './wall-shape';

const hostWall: HostWallContextMm = {
  wallId: 'wall_botanical',
  side: 'interior',
  wallLengthMm: 4000,
  wallHeightMm: 3000,
  wallThicknessMm: 200,
  openingsMm: [],
};

function makeCircleNorm(cx: number, cy: number, rx: number, ry: number, count: number): [number, number][] {
  return Array.from({ length: count }, (_, i) => {
    const a = (i * 2 * Math.PI) / count;
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)] as [number, number];
  });
}

describe('polygon-clean (clipper2-ts repair, simplification & boolean ops)', () => {
  it('repairs self-intersecting bowtie, degenerate spike, and reversed CW winding into simple CCW contours', () => {
    // Figure-8 / bowtie self-intersection
    const bowtie: Point2D[] = [
      [0, 0],
      [100, 100],
      [100, 0],
      [0, 100],
    ];
    const repaired = cleanPolygonPaths([bowtie], { minArea: 1, decimalPlaces: 2 });
    expect(repaired.length).toBe(2);
    for (const poly of repaired) {
      expect(isSimplePolygon(poly, 1)).toBe(true);
      expect(signedArea(poly)).toBeGreaterThan(0);
    }

    // Reversed CW square with a degenerate zero-area spike sticking out
    const spikedCW: Point2D[] = [
      [0, 0],
      [0, 100],
      [50, 100],
      [50, 140], // spike out
      [50, 100], // spike back
      [100, 100],
      [100, 0],
    ];
    const cleaned = cleanAndSimplifyPolygon(spikedCW, { minArea: 1, decimalPlaces: 1 });
    expect(cleaned).not.toBeNull();
    expect(isSimplePolygon(cleaned!, 1)).toBe(true);
    expect(signedArea(cleaned!)).toBeGreaterThan(0);
    expect(Math.abs(signedArea(cleaned!) - 10000)).toBeLessThan(1);
    expect(cleaned!.length).toBe(4);
  });

  it('simplifies dense 120-vertex organic contours to <= 48 strictly non-self-intersecting points passing validShape', () => {
    // Dense wavy leaf with 120 vertices (exceeds 48-point wall-shape contract)
    const denseWave: [number, number][] = Array.from({ length: 120 }, (_, i) => {
      const t = (i * 2 * Math.PI) / 120;
      const r = 0.06 + 0.014 * Math.sin(5 * t) + 0.006 * Math.cos(9 * t);
      return [0.5 + r * Math.cos(t), 0.5 + r * 0.65 * Math.sin(t)];
    });

    const cleaned = cleanNormalizedOutline(denseWave, { maxPoints: MAX_SHAPE_POINTS });
    expect(cleaned).not.toBeNull();
    expect(cleaned!.points.length).toBeGreaterThanOrEqual(3);
    expect(cleaned!.points.length).toBeLessThanOrEqual(48);
    expect(validShape({ points: cleaned!.points })).toBe(true);
    expect(isSimplePolygon(cleaned!.points, 1e-6, 1e-5)).toBe(true);
  });

  it('provides deterministic inflatePolygons for CNC kerf clearance (+0.2 mm) and thin-stem width guards', () => {
    const square: Point2D[] = [
      [0, 0],
      [20, 0],
      [20, 20],
      [0, 20],
    ];
    const kerfed = inflatePolygons([square], CNC_KERF_CLEARANCE_MM, { decimalPlaces: 2 });
    expect(kerfed.length).toBe(1);
    expect(signedArea(kerfed[0]!)).toBeGreaterThan(signedArea(square));
    // Expected area increase ~ perimeter * delta + pi * delta^2 = 80*0.2 + 0.125 = 16.125 mm^2
    expect(signedArea(kerfed[0]!) - signedArea(square)).toBeCloseTo(16.1, 0);

    // Very thin 0.6 mm stem expanded to >= 2.0 mm manufacturable thickness
    const thinStem: Point2D[] = [
      [0, 0],
      [80, 0],
      [80, 0.6],
      [0, 0.6],
    ];
    const widened = enforceMinStemWidthMm(thinStem, 2.0, 48);
    expect(widened).not.toBeNull();
    expect(widened!.length).toBeLessThanOrEqual(48);
    expect(signedArea(widened!)).toBeGreaterThan(signedArea(thinStem) * 2);
  });

  it('mounts only disc-overlapping organic shapes onto the medallion front face while keeping off-disc shapes flush on host wall', () => {
    // Wall 4000x3000 mm, preservePaint=true -> backing front = 0 mm
    // Medallion centered at (0.3, 0.5) => cx = -800 mm, cz = 1500 mm, r = 600 mm, discDepth = 30 mm
    const disc = { cx: -800, cz: 1500, r: 600 };
    const onDiscLeaf: WallShape = {
      kind: 'leaf',
      motif: 0,
      points: makeCircleNorm(0.3, 0.5, 0.02, 0.02, 10),
      color: [0.58, 0.45, 0.28],
      depth: 0.5,
    };
    const offDiscLeaf: WallShape = {
      kind: 'leaf',
      motif: 1,
      points: makeCircleNorm(0.82, 0.5, 0.02, 0.02, 10),
      color: [0.58, 0.45, 0.28],
      depth: 0.5,
    };

    const onDiscMm = onDiscLeaf.points.map(([x, y]): Point2D => [(x - 0.5) * 4000, (1 - y) * 3000]);
    const offDiscMm = offDiscLeaf.points.map(([x, y]): Point2D => [(x - 0.5) * 4000, (1 - y) * 3000]);
    expect(polygonIntersectsDiscMm(onDiscMm, disc)).toBe(true);
    expect(polygonIntersectsDiscMm(offDiscMm, disc)).toBe(false);

    const photo: PhotoWall = {
      version: 1,
      preservePaint: true,
      backing: [0.92, 0.9, 0.86],
      panels: [],
      circle: { x: 0.3, y: 0.5, rx: 0.15, ry: 0.2, color: [0.9, 0.88, 0.84], depth: 0.5 },
      shapes: [onDiscLeaf, offDiscLeaf],
    };

    const cad = photoWallCad(photo, hostWall, { diameter: 1200, discDepth: 30, motifDepth: 6 });
    const leafLines = cad.script.split('\n').filter((line) => /^leaf_\d+=/.test(line));
    expect(leafLines.length).toBe(2);
    // First leaf overlaps disc -> mounted at y = -30 (front of 30 mm disc)
    expect(leafLines[0]).toContain('move(0,-30,0)');
    // Second leaf is far away from disc -> flush on host wall at y = 0 (NOT floated at -30!)
    expect(leafLines[1]).toContain('move(0,0,0)');
  });

  it('enforces the <= 58,000 char script budget guard on dense 120-shape botanical motifs while preserving UI details', () => {
    const shapes: WallShape[] = [];
    // 20 overlapping branches + 100 high-vertex leaves (44 vertices each)
    for (let i = 0; i < 20; i++) {
      const cx = 0.25 + (i % 5) * 0.04;
      const cy = 0.3 + Math.floor(i / 5) * 0.08;
      shapes.push({
        kind: 'branch',
        motif: 0,
        points: makeCircleNorm(cx, cy, 0.032, 0.012, 44),
        color: [0.55, 0.42, 0.25],
        depth: 0.6,
      });
    }
    for (let i = 0; i < 100; i++) {
      const col = i % 10;
      const row = Math.floor(i / 10);
      const cx = 0.12 + col * 0.075;
      const cy = 0.12 + row * 0.075;
      shapes.push({
        kind: 'leaf',
        motif: 0,
        points: makeCircleNorm(cx, cy, 0.014, 0.01, 44),
        color: [0.62, 0.48, 0.3],
        depth: 0.5,
      });
    }

    const photo: PhotoWall = {
      version: 1,
      preservePaint: true,
      backing: [0.92, 0.9, 0.86],
      panels: [],
      shapes,
    };

    // Also verify unionPolygonsMm directly merges overlapping branch segments
    const overlapBranches: Point2D[][] = [
      [
        [0, 0],
        [100, 0],
        [100, 12],
        [0, 12],
      ],
      [
        [80, -10],
        [160, -10],
        [160, 20],
        [80, 20],
      ],
    ];
    const merged = unionPolygonsMm(overlapBranches);
    expect(merged.length).toBe(1);
    expect(signedArea(merged[0]!)).toBeGreaterThan(2800);

    const cad = photoWallCad(photo, hostWall, { motifDepth: 5 });
    expect(cad.script.length).toBeLessThanOrEqual(PHOTO_WALL_SCRIPT_BUDGET_CHARS);
    expect(cad.script.length).toBeLessThan(65_536);
    // Individual UI details remain preserved for canvas selection even when CAD merges/compacts
    expect(cad.elevation.details.length).toBe(120);
  });

  it('uses exact Clipper2 polygon intersection (not AABB overlap) when stacking botanical layers so non-overlapping leaves never float', () => {
    // Diagonal branch spanning from bottom-left (0.35, 0.65) to top-right (0.55, 0.35)
    // Its AABB covers x=[0.34..0.56], y=[0.34..0.66], including the top-left corner (0.37, 0.38)
    // where a leaf sits INSIDE the branch's AABB without actually touching the branch polygon!
    const diagonalBranch: WallShape = {
      kind: 'branch',
      motif: 0,
      points: [
        [0.35, 0.65],
        [0.365, 0.65],
        [0.555, 0.35],
        [0.54, 0.35],
      ],
      color: [0.48, 0.36, 0.22],
      depth: 0.6,
    };
    // Leaf inside the branch's AABB (top-left corner), clearly separated from the diagonal polygon
    const separateLeafInAabb: WallShape = {
      kind: 'leaf',
      motif: 0,
      points: makeCircleNorm(0.375, 0.385, 0.012, 0.01, 10),
      color: [0.58, 0.44, 0.27],
      depth: 0.5,
    };
    // Leaf truly overlapping the diagonal branch near its midpoint (0.45, 0.50)
    const overlappingLeaf: WallShape = {
      kind: 'leaf',
      motif: 0,
      points: makeCircleNorm(0.455, 0.5, 0.016, 0.012, 10),
      color: [0.58, 0.44, 0.27],
      depth: 0.5,
    };

    const photo: PhotoWall = {
      version: 1,
      preservePaint: true,
      backing: [0.92, 0.9, 0.86],
      panels: [],
      circle: { x: 0.45, y: 0.5, rx: 0.2, ry: 0.26, color: [0.9, 0.88, 0.84], depth: 0.5 },
      shapes: [diagonalBranch, separateLeafInAabb, overlappingLeaf],
    };

    const cad = photoWallCad(photo, hostWall, { diameter: 1400, discDepth: 26, motifDepth: 6 });
    const leafLines = cad.script.split('\n').filter((line) => /^leaf_\d+=/.test(line));
    expect(leafLines.length).toBe(2);
    // Non-overlapping leaf inside branch AABB MUST mount flush on disc (y = -26), NOT floated on branch!
    expect(leafLines[0]).toContain('move(0,-26,0)');
    // Truly overlapping leaf mounts cleanly atop the 5 mm branch (depth=0.6 -> round(6 * 0.84) = 5) at y = -31
    expect(leafLines[1]).toContain('move(0,-31,0)');
  });
});
