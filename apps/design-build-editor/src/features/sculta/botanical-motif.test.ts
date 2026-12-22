import { describe, expect, it } from 'vitest';
import type { HostWallContextMm } from 'design-build-export-services';
import {
  MAX_CUSTOM_SHAPES,
  MAX_WALL_SHAPES,
  fitPhotoWall,
  type PhotoSamples,
  type PhotoWall,
  type WallShape,
} from './photo-wall-fit';
import { fitTracedWall } from './fit-traces';
import { traceRgbaWithVtracer } from './vtracer-node';
import { photoWallCad } from './photo-wall-cad';
import { editPart, transformBox, wallParts, type WallDraft } from './wall-transform';
import { deletePart } from './delete-wall-part';
import { copyElement, pasteElement } from './wall-clipboard';
import { setOutline } from './edit-outline';
import { validShape } from './wall-shape';

const hostWall: HostWallContextMm = {
  wallId: 'wall_motif',
  side: 'interior',
  wallLengthMm: 4000,
  wallHeightMm: 3000,
  wallThicknessMm: 200,
  openingsMm: [],
};

function makeLeaf(cx: number, cy: number, rx = 0.015, ry = 0.012, motif?: number): WallShape {
  return {
    kind: 'leaf',
    ...(motif !== undefined ? { motif } : {}),
    points: [
      [cx - rx, cy],
      [cx, cy - ry],
      [cx + rx, cy],
      [cx, cy + ry],
    ],
    color: [0.58, 0.44, 0.27],
    depth: 0.5,
  };
}

function makeBranch(cx: number, cy: number, w = 0.012, h = 0.08, motif?: number): WallShape {
  return {
    kind: 'branch',
    ...(motif !== undefined ? { motif } : {}),
    points: [
      [cx - w / 2, cy - h / 2],
      [cx + w / 2, cy - h / 2],
      [cx + w / 2, cy + h / 2],
      [cx - w / 2, cy + h / 2],
    ],
    color: [0.48, 0.36, 0.22],
    depth: 0.65,
  };
}

function makeRegularShape(cx: number, cy: number, half = 0.03): WallShape {
  return {
    points: [
      [cx - half, cy - half],
      [cx + half, cy - half],
      [cx + half, cy + half],
      [cx - half, cy + half],
    ],
    color: [0.75, 0.72, 0.68],
    depth: 0.4,
  };
}

/**
 * Renders a crisp high-resolution 512x384 synthetic wall with a circular plaster
 * medallion containing a dark bronze tree trunk/branch + 6 small individual leaves
 * (each leaf is ~0.07% of image area — far below the old 0.4% cutoff).
 */
function synthesizeMedallionBotanicalPhoto(): PhotoSamples {
  const width = 512;
  const height = 384;
  const rgb = new Uint8Array(width * height * 3);
  const depth = new Float32Array(width * height);

  const cx = width * 0.5;
  const cy = height * 0.5;
  const discR = 135;

  const paintPx = (x: number, y: number, r: number, g: number, b: number, d: number) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const i = y * width + x;
    rgb[i * 3] = r;
    rgb[i * 3 + 1] = g;
    rgb[i * 3 + 2] = b;
    depth[i] = d;
  };

  // Wall background (warm greige) + raised bright cream circular medallion
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dist = Math.hypot(x - cx, y - cy);
      if (dist <= discR) {
        paintPx(x, y, 238, 232, 222, 0.55);
      } else {
        paintPx(x, y, 168, 162, 152, 0.25);
      }
    }
  }

  // Dark bronze elongated trunk/branch inside the medallion
  for (let y = Math.round(cy - 88); y <= Math.round(cy + 88); y++) {
    const curveX = cx + Math.sin((y - cy) / 48) * 14;
    for (let x = Math.round(curveX - 4); x <= Math.round(curveX + 4); x++) {
      paintPx(x, y, 76, 56, 32, 0.78);
    }
  }

  // 6 separated small bronze leaves around the trunk (each ~16x10 px -> ~0.06% of 512x384!)
  const leaves: [number, number, number, number][] = [
    [cx - 38, cy - 58, 9, 6],
    [cx + 42, cy - 52, 9, 6],
    [cx - 46, cy - 12, 10, 6],
    [cx + 48, cy - 8, 10, 6],
    [cx - 36, cy + 36, 9, 6],
    [cx + 40, cy + 40, 9, 6],
  ];
  for (const [lx, ly, rx, ry] of leaves) {
    for (let y = Math.floor(ly - ry - 1); y <= Math.ceil(ly + ry + 1); y++) {
      for (let x = Math.floor(lx - rx - 1); x <= Math.ceil(lx + rx + 1); x++) {
        const u = (x - lx) / rx;
        const v = (y - ly) / ry;
        if (u * u + v * v <= 1) {
          paintPx(x, y, 88, 66, 38, 0.85);
        }
      }
    }
  }

  return { width, height, rgb, depth };
}

describe('Botanical & motif wall workflow (vtracer Fine mode + 6 audited bug fixes)', () => {
  it('preserves branches and sub-0.4% leaves in Fine mode with @visioncortex/vtracer and shares motif ID', () => {
    const img = synthesizeMedallionBotanicalPhoto();

    // Standard mode stays fast and does not emit fine organic botanical shapes
    const std = fitPhotoWall(img, { detail: 'standard' });
    expect(std.circle).toBeDefined();
    expect((std.shapes ?? []).filter((s) => s.kind).length).toBe(0);

    // Fine mode runs real @visioncortex/vtracer at full resolution without 223x223 downsampling
    const fine = fitPhotoWall(img, { detail: 'fine', traceRgba: traceRgbaWithVtracer });
    expect(fine.circle).toBeDefined();
    const organic = (fine.shapes ?? []).filter((s) => s.kind === 'branch' || s.kind === 'leaf');
    const branches = organic.filter((s) => s.kind === 'branch');
    const leaves = organic.filter((s) => s.kind === 'leaf');

    expect(branches.length).toBeGreaterThanOrEqual(1);
    expect(leaves.length).toBeGreaterThanOrEqual(4);
    // Every traced contour satisfies the 48-point wall-shape contract and shares a motif group ID
    const motifs = new Set(organic.map((s) => s.motif));
    expect(motifs.size).toBe(1);
    for (const s of organic) {
      expect(s.points.length).toBeGreaterThanOrEqual(3);
      expect(s.points.length).toBeLessThanOrEqual(48);
      expect(validShape(s)).toBe(true);
    }

    // Also verify fitTracedWall in 'fine' mode preserves both medallion disc & organic motif
    const traced = fitTracedWall(img, [], 'fine', 4000 / 3000, true, {
      traceRgba: traceRgbaWithVtracer,
    });
    expect(traced.circle).toBeDefined();
    expect((traced.shapes ?? []).filter((s) => s.kind).length).toBeGreaterThanOrEqual(5);
  });

  it('prevents motif group dragging from self-snapping to its own member shapes and numbers regular shapes independently', () => {
    // Place the motif away from wall centerlines (W/2, H/2) so only member boxes are nearby
    const photo: PhotoWall = {
      version: 1,
      preservePaint: true,
      backing: [0.92, 0.9, 0.86],
      panels: [],
      shapes: [
        makeBranch(0.3, 0.35, 0.015, 0.12, 0),
        makeLeaf(0.33, 0.31, 0.015, 0.012, 0),
        makeLeaf(0.27, 0.37, 0.015, 0.012, 0),
        makeRegularShape(0.8, 0.55, 0.04),
        makeRegularShape(0.8, 0.78, 0.04),
      ],
    };
    const cad = photoWallCad(photo, hostWall, {}, true);
    const parts = wallParts(photo, hostWall, cad);

    // Regular custom shapes use a dedicated counter (Shape 1, Shape 2 — not Shape 4, Shape 5)
    const customLabels = parts.filter((p) => p.id.startsWith('shape-') && !p.kind).map((p) => p.label);
    expect(customLabels).toEqual(['Shape 1', 'Shape 2']);

    // Dragging motif-0 by dx = 12 mm, dy = 8 mm with snapMm = 40 must NOT snap back to its own members!
    const motifGroup = parts.find((p) => p.id === 'motif-0')!;
    expect(motifGroup).toBeDefined();
    expect(motifGroup.members).toEqual([0, 1, 2]);
    const moved = transformBox(motifGroup, hostWall, 'move', 12, 8, {
      others: parts,
      snapMm: 40,
    });
    expect(moved.box.x).toBeCloseTo(motifGroup.box.x + 12, 1);
    expect(moved.box.y).toBeCloseTo(motifGroup.box.y + 8, 1);
  });

  it('clamps organic branch, leaf, and motif group shrink strictly above validShape 1e-6 area floor', () => {
    const photo: PhotoWall = {
      version: 1,
      preservePaint: true,
      backing: [0.92, 0.9, 0.86],
      panels: [],
      shapes: [
        makeBranch(0.5, 0.5, 0.008, 0.08, 0),
        makeLeaf(0.54, 0.47, 0.01, 0.008, 0),
      ],
    };
    const draft: WallDraft = { photo, params: { motifDepth: 5 } };
    const cad = photoWallCad(photo, hostWall, draft.params, true);
    const parts = wallParts(photo, hostWall, cad);

    for (const partId of ['shape-0', 'shape-1', 'motif-0']) {
      const part = parts.find((p) => p.id === partId)!;
      for (const handle of ['se', 'e', 's'] as const) {
        const shrunk = transformBox(part, hostWall, handle, -800, -800, {
          proportional: handle === 'se',
        });
        const next = editPart(draft, hostWall, cad, part, shrunk.box);
        for (const s of next.photo.shapes ?? []) {
          expect(validShape(s)).toBe(true);
        }
      }
    }
  });

  it('isolates motif IDs when pasting a single copied branch/leaf while grouping whole-motif copies freshly', () => {
    const photo: PhotoWall = {
      version: 1,
      preservePaint: true,
      backing: [0.92, 0.9, 0.86],
      panels: [],
      shapes: [makeBranch(0.3, 0.5, 0.015, 0.1, 0), makeLeaf(0.33, 0.48, 0.015, 0.012, 0)],
    };
    const draft: WallDraft = { photo, params: { motifDepth: 5 } };
    const cad = photoWallCad(photo, hostWall, draft.params, true);
    const parts = wallParts(photo, hostWall, cad);

    // Copy single leaf (shape-1, motif: 0) and paste onto wall with existing motif 0
    const leafPart = parts.find((p) => p.id === 'shape-1')!;
    const copiedLeaf = copyElement(draft, leafPart, hostWall, cad)!;
    expect(copiedLeaf.kind).toBe('shape');
    const pastedSingle = pasteElement(draft, copiedLeaf, hostWall, 80);
    const addedLeaf = pastedSingle.draft.photo.shapes![2]!;
    expect(addedLeaf.kind).toBe('leaf');
    expect(addedLeaf.motif).toBeUndefined();
    expect(pastedSingle.id).toBe('shape-2');

    // Original motif-0 group must still contain ONLY indices [0, 1]
    const partsAfterSingle = wallParts(pastedSingle.draft.photo, hostWall, cad);
    expect(partsAfterSingle.find((p) => p.id === 'motif-0')!.members).toEqual([0, 1]);

    // Copy entire motif-0 group -> pasted copy gets fresh motif: 1
    const motifPart = parts.find((p) => p.id === 'motif-0')!;
    const copiedGroup = copyElement(draft, motifPart, hostWall, cad)!;
    expect(copiedGroup.kind).toBe('group');
    const pastedGroup = pasteElement(draft, copiedGroup, hostWall, 120);
    expect(pastedGroup.id).toBe('motif-1');
    expect(pastedGroup.draft.photo.shapes![2]!.motif).toBe(1);
    expect(pastedGroup.draft.photo.shapes![3]!.motif).toBe(1);
  });

  it('removes params.motifDepth when the last organic shape or motif group is deleted', () => {
    const photo: PhotoWall = {
      version: 1,
      preservePaint: true,
      backing: [0.92, 0.9, 0.86],
      panels: [],
      shapes: [
        makeBranch(0.4, 0.5, 0.015, 0.1, 0),
        makeLeaf(0.44, 0.5, 0.015, 0.012, 0),
        makeRegularShape(0.8, 0.5, 0.04),
      ],
    };
    const draft: WallDraft = { photo, params: { motifDepth: 7 } };
    const cad = photoWallCad(photo, hostWall, draft.params, true);
    const parts = wallParts(photo, hostWall, cad);

    // Deleting one leaf while branch remains keeps motifDepth
    const afterOne = deletePart(draft, parts.find((p) => p.id === 'shape-1')!);
    expect(afterOne.params.motifDepth).toBe(7);

    // Deleting the remaining branch clears motifDepth
    const cad2 = photoWallCad(afterOne.photo, hostWall, afterOne.params, true);
    const parts2 = wallParts(afterOne.photo, hostWall, cad2);
    const afterLast = deletePart(afterOne, parts2.find((p) => p.id === 'shape-0')!);
    expect(afterLast.params.motifDepth).toBeUndefined();
    expect(afterLast.photo.shapes?.length).toBe(1);

    // Deleting the entire motif group at once also clears motifDepth
    const afterGroup = deletePart(draft, parts.find((p) => p.id === 'motif-0')!);
    expect(afterGroup.params.motifDepth).toBeUndefined();
    expect(afterGroup.photo.shapes?.length).toBe(1);
  });

  it('enforces independent 36 custom-shape cap vs 144 total MAX_WALL_SHAPES cap across edit-outline and wall-clipboard', () => {
    // 40 organic leaves + 0 regular shapes + 1 panel: regular shape conversion MUST succeed!
    const fortyLeaves: WallShape[] = Array.from({ length: 40 }, (_, i) =>
      makeLeaf(0.15 + (i % 10) * 0.07, 0.15 + Math.floor(i / 10) * 0.12, 0.012, 0.01, 0),
    );
    const wallWith40Leaves: PhotoWall = {
      version: 1,
      preservePaint: true,
      backing: [0.92, 0.9, 0.86],
      panels: [{ left: 0.05, right: 0.14, top: 0.1, bottom: 0.9, color: [0.7, 0.65, 0.6], depth: 0.4, slats: 0 }],
      shapes: fortyLeaves,
    };
    const draft40: WallDraft = { photo: wallWith40Leaves, params: {} };
    const cad40 = photoWallCad(wallWith40Leaves, hostWall, {}, true);
    const parts40 = wallParts(wallWith40Leaves, hostWall, cad40);
    const panelPart = parts40.find((p) => p.id === 'panel-0')!;
    const converted = setOutline(draft40, panelPart, cad40, makeRegularShape(0.1, 0.5, 0.03));
    expect(converted).toBeDefined();
    expect(converted!.draft.photo.shapes!.length).toBe(41);

    // 36 regular custom shapes + 1 panel: converting another regular shape via setOutline MUST fail (36 cap)
    const thirtySixRegular: WallShape[] = Array.from({ length: MAX_CUSTOM_SHAPES }, (_, i) =>
      makeRegularShape(0.1 + (i % 9) * 0.09, 0.1 + Math.floor(i / 9) * 0.2, 0.025),
    );
    const wallWith36Regular: PhotoWall = {
      version: 1,
      preservePaint: true,
      backing: [0.92, 0.9, 0.86],
      panels: [{ left: 0.88, right: 0.96, top: 0.1, bottom: 0.9, color: [0.7, 0.65, 0.6], depth: 0.4, slats: 0 }],
      shapes: thirtySixRegular,
    };
    const draft36: WallDraft = { photo: wallWith36Regular, params: {} };
    const cad36 = photoWallCad(wallWith36Regular, hostWall, {}, true);
    const parts36 = wallParts(wallWith36Regular, hostWall, cad36);
    expect(setOutline(draft36, parts36.find((p) => p.id === 'panel-0')!, cad36, makeRegularShape(0.92, 0.5, 0.02))).toBeUndefined();

    // Pasting another regular shape throws at 36, while pasting a botanical leaf still succeeds
    expect(() =>
      pasteElement(draft36, { width: 4000, height: 3000, kind: 'shape', shape: makeRegularShape(0.5, 0.5, 0.02) }, hostWall),
    ).toThrow(/36 custom shapes/);
    const pastedLeaf = pasteElement(
      draft36,
      { width: 4000, height: 3000, kind: 'shape', shape: makeLeaf(0.5, 0.5, 0.015, 0.012) },
      hostWall,
    );
    expect(pastedLeaf.draft.photo.shapes!.length).toBe(37);

    // Total 144 MAX_WALL_SHAPES cap blocks further botanical pastes cleanly
    const full144: WallShape[] = Array.from({ length: MAX_WALL_SHAPES }, (_, i) =>
      makeLeaf(0.08 + (i % 12) * 0.07, 0.08 + Math.floor(i / 12) * 0.07, 0.01, 0.008, 0),
    );
    const draft144: WallDraft = {
      photo: { version: 1, preservePaint: true, backing: [0.92, 0.9, 0.86], panels: [], shapes: full144 },
      params: {},
    };
    expect(() =>
      pasteElement(draft144, { width: 4000, height: 3000, kind: 'shape', shape: makeLeaf(0.5, 0.5) }, hostWall),
    ).toThrow(/wall detail limit/);
  });

  it('auto-upgrades sparse circular medallions in Auto mode to vtracer fine organic shapes and preserves chromatic gold motifs', () => {
    const img = synthesizeMedallionBotanicalPhoto();
    // Auto mode with zero coarse traces MUST NOT return a blank circular disc!
    const autoFit = fitTracedWall(img, [], 'auto', 4000 / 3000, true, {
      traceRgba: traceRgbaWithVtracer,
    });
    expect(autoFit.circle).toBeDefined();
    const organic = (autoFit.shapes ?? []).filter((s) => s.kind === 'branch' || s.kind === 'leaf');
    expect(organic.length).toBeGreaterThanOrEqual(4);

    // Warm gold motif on bright neutral cream disc (similar luminance, strong chroma diff)
    const goldImg = synthesizeMedallionBotanicalPhoto();
    const cx = goldImg.width * 0.5;
    const cy = goldImg.height * 0.5;
    for (let y = 0; y < goldImg.height; y++) {
      for (let x = 0; x < goldImg.width; x++) {
        const i = y * goldImg.width + x;
        const r = goldImg.rgb[i * 3]!;
        const g = goldImg.rgb[i * 3 + 1]!;
        const b = goldImg.rgb[i * 3 + 2]!;
        // Recolor the dark bronze tree pixels to bright warm gold (high luminance ~200, high chroma)
        if (Math.hypot(x - cx, y - cy) < 120 && r < 110 && g < 90 && b < 60) {
          goldImg.rgb[i * 3] = 228;
          goldImg.rgb[i * 3 + 1] = 186;
          goldImg.rgb[i * 3 + 2] = 92;
        }
      }
    }
    const goldAuto = fitTracedWall(goldImg, [], 'auto', 4000 / 3000, true, {
      traceRgba: traceRgbaWithVtracer,
    });
    expect(goldAuto.circle).toBeDefined();
    expect((goldAuto.shapes ?? []).length).toBeGreaterThanOrEqual(4);
  });
});
