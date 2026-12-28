"""
Step-by-Step Subtractive Staged Clay CAD Extractor (Solid-Voxel + Height-Map Edition).

Decomposes a metric 360° Hunyuan3D mesh into clean, un-textured architectural
shop-drawing stages using a 50 mm 3D SOLID voxel grid (`scipy.ndimage` closing +
area-capped per-slice contour fill) and vectorized contiguous height maps:

  Stage 1 — slab      : Clean floor plinth + auto-detected mesh floor top
  Stage 2 — walls     : Solid walls, portal/window walls, vertical slat screens,
                        columns, AND mid-height partitions / island cores at
                        their exact measured heights (beam-snapped on stepped canopies)
  Stage 3 — openings  : Wall-plane elevation slicing for floor doors, arches &
                        interior windows (plus organic roof skylight recovery)
  Stage 4 — overhead  : 5-typology roof/gantry/wave/fascia/rings + exact 3D rib masks
  Stage 5 — items     : Extracted purely from clean solid 3D residual height map
                        (polygon/box counters, kiosks, polygon/box planters,
                        wall-anchored TVs & commercial library furniture placements)

Pure geometry (clay CAD shop-drawing accuracy). Zero noisy photo colors or UV decals.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np
import trimesh
from scipy import ndimage

from mesh_to_cad import (
    _box_points_filter,
    _clamp,
    _decompose_mask_to_boxes,
    _extract_skylight_hole,
    _mask_to_ccw_poly_mm,
    _merge_collinear_walls,
    _r1,
    _smooth_grid_z,
)


def _build_solid_occ(
    occ: np.ndarray,
    vox: float,
) -> Tuple[np.ndarray, int]:
    """
    Converts a 1-voxel hollow surface occupancy grid into a solid occupancy grid
    without accidentally filling enclosed interior rooms:
      1. Fast 3D binary closing (3x3x3) seals 1-voxel surface gaps.
      2. Auto-detects true floor footprint area & floor top slice (<= 420 mm).
      3. Per Z-slice above floor, fills ONLY closed 2D contours whose area is
         <= 0.32 * fl_area_px (counters, kiosks, planters, towers, walls).
    Returns (solid_occ, floor_top_zi).
    """
    nz, ny, nx = occ.shape
    closed = ndimage.binary_closing(occ, structure=np.ones((3, 3, 3), dtype=bool))
    k_floor = max(2, min(nz, int(math.ceil(420.0 / vox))))
    fl_union = closed[:k_floor].any(axis=0)
    fl_area_px = max(1, int(fl_union.sum()))

    # Auto-detect real mesh floor top: highest slice <= 420 mm with >= 48% floor footprint coverage
    floor_top_zi = min(nz - 1, max(1, int(round(90.0 / vox))))
    for zi in range(1, k_floor):
        if int(closed[zi].sum()) >= 0.48 * fl_area_px:
            floor_top_zi = zi

    max_contour_area = 0.32 * float(fl_area_px)
    solid = closed.copy()
    for zi in range(nz):
        sl_u8 = solid[zi].astype(np.uint8)
        if sl_u8.sum() < 4:
            continue
        cnts, _ = cv2.findContours(sl_u8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if not cnts:
            continue
        filled = sl_u8.copy()
        changed = False
        for c in cnts:
            area_c = cv2.contourArea(c)
            if 2.0 <= area_c <= max_contour_area:
                cv2.drawContours(filled, [c], -1, 1, thickness=-1)
                changed = True
        if changed:
            solid[zi] = filled > 0
    return solid, floor_top_zi


def _contiguous_height_map(
    vol: np.ndarray,
    z_start_i: int,
    vox: float,
    max_gap_cells: int = 3,
) -> np.ndarray:
    """
    Vectorized upward contiguous walk from `z_start_i` stopping after
    `max_gap_cells` consecutive air voxels (e.g. 150 mm at vox=50 mm).
    Prevents counters, kiosks, planters, and mid-height partitions from
    ever jumping upward to overhanging roofs or suspended rings.
    """
    nz, ny, nx = vol.shape
    z0 = max(0, min(nz - 1, int(z_start_i)))
    z_init_end = min(nz, z0 + 3)
    active = vol[z0:z_init_end].any(axis=0)
    gap = np.zeros((ny, nx), dtype=np.int32)
    top_i = np.where(active, z0, 0)
    for zi in range(z0, nz):
        hit = vol[zi] & active
        top_i = np.where(hit, zi, top_i)
        gap = np.where(hit, 0, np.where(active, gap + 1, gap))
        active = active & (gap < max_gap_cells)
    return np.where(top_i > 0, (top_i + 1) * vox, 0.0).astype(np.float32)


def _beam_ceiling_for_box(
    box_mm: List[float],
    canopy_beams: List[Tuple[List[float], int]],
    fallback_z: int,
    pad_mm: float = 40.0,
) -> int:
    """
    If `box_mm` overlaps any stepped canopy beam in XY, returns the lowest
    overlapping beam's `zBottomMm`. Otherwise returns `fallback_z`.
    """
    x0, y0, x1, y1 = box_mm
    best: Optional[int] = None
    for b, b_zbot in canopy_beams:
        if x1 + pad_mm > b[0] and x0 - pad_mm < b[2] and y1 + pad_mm > b[1] and y0 - pad_mm < b[3]:
            if best is None or b_zbot < best:
                best = int(b_zbot)
    return best if best is not None else int(fallback_z)


def _header_aware_merge_walls(
    boxes: List[List[float]],
    occ: np.ndarray,
    z_mm: np.ndarray,
    x0_mm: float,
    y0_mm: float,
    vox: float,
    H: float,
    z_canopy_bot: float,
    max_axis_offset: float = 300.0,
    base_max_gap: float = 520.0,
    portal_max_gap: float = 1950.0,
) -> List[List[float]]:
    """
    Merges collinear wall segments into continuous walls. Allows larger gaps
    (up to `portal_max_gap`) when upper header / lintel / canopy voxels bridge
    across the gap — so Stage 3 wall-plane slicing carves real doors, arches
    and wide portal bays instead of leaving broken stub piers.
    """
    cur = _merge_collinear_walls(boxes, max_axis_offset=max_axis_offset, max_gap=base_max_gap)
    nz, ny, nx = occ.shape
    h_lo = max(1200.0, 0.56 * H)
    h_hi = max(h_lo + 160.0, min(H - 60.0, z_canopy_bot + 320.0))
    h_mask = (z_mm >= h_lo) & (z_mm <= h_hi)
    if h_mask.sum() < 2:
        return cur
    hdr_2d = occ[h_mask].any(axis=0).astype(np.float32)

    changed = True
    while changed and len(cur) > 1:
        changed = False
        for i in range(len(cur)):
            for j in range(i + 1, len(cur)):
                a, b = cur[i], cur[j]
                aw, ad = a[2] - a[0], a[3] - a[1]
                bw, bd = b[2] - b[0], b[3] - b[1]
                a_h = aw >= ad * 1.3
                b_h = bw >= bd * 1.3
                a_v = ad >= aw * 1.3
                b_v = bd >= bw * 1.3
                if a_h and b_h:
                    acy, bcy = 0.5 * (a[1] + a[3]), 0.5 * (b[1] + b[3])
                    if abs(acy - bcy) > max_axis_offset:
                        continue
                    g0, g1 = min(a[2], b[2]), max(a[0], b[0])
                    gap = g1 - g0
                    if gap < 0 or gap > portal_max_gap:
                        continue
                    cy = 0.5 * (acy + bcy)
                    c0 = int(np.clip(math.floor((g0 - x0_mm) / vox), 0, nx - 1))
                    c1 = int(np.clip(math.ceil((g1 - x0_mm) / vox), c0 + 1, nx))
                    r0 = int(np.clip(math.floor((cy - 200.0 - y0_mm) / vox), 0, ny - 1))
                    r1 = int(np.clip(math.ceil((cy + 200.0 - y0_mm) / vox), r0 + 1, ny))
                    if gap <= base_max_gap or float(hdr_2d[r0:r1, c0:c1].mean()) >= 0.16:
                        ht = _clamp(0.5 * max(ad, bd), 70.0, 130.0)
                        cur[i] = [_r1(min(a[0], b[0])), _r1(cy - ht), _r1(max(a[2], b[2])), _r1(cy + ht)]
                        cur.pop(j)
                        changed = True
                        break
                elif a_v and b_v:
                    acx, bcx = 0.5 * (a[0] + a[2]), 0.5 * (b[0] + b[2])
                    if abs(acx - bcx) > max_axis_offset:
                        continue
                    g0, g1 = min(a[3], b[3]), max(a[1], b[1])
                    gap = g1 - g0
                    if gap < 0 or gap > portal_max_gap:
                        continue
                    cx = 0.5 * (acx + bcx)
                    r0 = int(np.clip(math.floor((g0 - y0_mm) / vox), 0, ny - 1))
                    r1 = int(np.clip(math.ceil((g1 - y0_mm) / vox), r0 + 1, ny))
                    c0 = int(np.clip(math.floor((cx - 200.0 - x0_mm) / vox), 0, nx - 1))
                    c1 = int(np.clip(math.ceil((cx + 200.0 - x0_mm) / vox), c0 + 1, nx))
                    if gap <= base_max_gap or float(hdr_2d[r0:r1, c0:c1].mean()) >= 0.16:
                        ht = _clamp(0.5 * max(aw, bw), 70.0, 130.0)
                        cur[i] = [_r1(cx - ht), _r1(min(a[1], b[1])), _r1(cx + ht), _r1(max(a[3], b[3]))]
                        cur.pop(j)
                        changed = True
                        break
            if changed:
                break
    return cur


def _wall_axis_frame(box_mm: List[float]) -> Tuple[float, float, float, float, float, float, float, float]:
    """
    Returns (cx, cy, length, thickness, ux, uy, yaw_deg, sign) where (ux, uy) is unit axis
    along the wall's length and (nx, ny) = (-uy, ux) is the wall outward normal.
    """
    x0, y0, x1, y1 = box_mm
    bw, bd = x1 - x0, y1 - y0
    cx, cy = 0.5 * (x0 + x1), 0.5 * (y0 + y1)
    if bw >= bd:
        return cx, cy, bw, bd, 1.0, 0.0, 0.0, 1.0
    return cx, cy, bd, bw, 0.0, 1.0, 90.0, -1.0


def _slice_openings_in_wall(
    S: np.ndarray,
    wall: Dict[str, Any],
    floor_h: float,
    z_top_wall: float,
    cell_mm: float = 50.0,
) -> List[Dict[str, Any]]:
    """
    Slices the full 3D point cloud S through a single planar wall box (+/- 180 mm normal),
    builds a 2D elevation occupancy grid elev[z, u], and detects genuine architectural
    voids: floor-touching `door` / `arch` openings and framed interior `window` openings.
    """
    if wall.get("geometry") != "box" or "boxMm" not in wall:
        return []
    box = wall["boxMm"]
    cx, cy, length, _thick, ux, uy, _yaw, _ = _wall_axis_frame(box)
    wall_h = z_top_wall - floor_h
    if length < 1200.0 or wall_h < 1800.0:
        return []

    nx_v, ny_v = -uy, ux
    dx = S[:, 0] - cx
    dy = S[:, 1] - cy
    u_local = dx * ux + dy * uy
    n_local = dx * nx_v + dy * ny_v
    sel = (
        (np.abs(n_local) <= 180.0)
        & (np.abs(u_local) <= length * 0.5 + 20.0)
        & (S[:, 2] >= floor_h - 20.0)
        & (S[:, 2] <= z_top_wall + 20.0)
    )
    pts = S[sel]
    if len(pts) < 80:
        return []

    nu = max(12, int(round(length / cell_mm)))
    nz = max(12, int(round(wall_h / cell_mm)))
    u_mm = u_local[sel] + length * 0.5
    z_rel = pts[:, 2] - floor_h
    iu = np.clip((u_mm / length * (nu - 1)).astype(np.int32), 0, nu - 1)
    iz = np.clip((z_rel / wall_h * (nz - 1)).astype(np.int32), 0, nz - 1)

    elev = np.zeros((nz, nu), dtype=np.uint8)
    elev[iz, iu] = 1
    # Close tiny 3x3 scan pinholes so sparse mesh areas don't create bogus windows
    elev = cv2.morphologyEx(elev, cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))

    solid_frac = float(elev.mean())
    if solid_frac < 0.20 or solid_frac > 0.96:
        return []

    col_has = elev.any(axis=0)
    occ_cols = np.where(col_has)[0]
    if len(occ_cols) < 8:
        return []
    c_start, c_end = int(occ_cols[0]), int(occ_cols[-1])

    void_mask = (elev == 0).astype(np.uint8)
    void_mask[:, :c_start] = 0
    void_mask[:, c_end + 1 :] = 0

    num_c, lbl, stats, _ = cv2.connectedComponentsWithStats(void_mask, connectivity=4)
    raw_openings: List[Dict[str, Any]] = []
    min_pier_cells = max(3, int(round(180.0 / cell_mm)))
    min_lintel_cells = max(3, int(round(180.0 / cell_mm)))

    for cid in range(1, num_c):
        c0 = int(stats[cid, cv2.CC_STAT_LEFT])
        r0 = int(stats[cid, cv2.CC_STAT_TOP])
        cw_c = int(stats[cid, cv2.CC_STAT_WIDTH])
        ch_c = int(stats[cid, cv2.CC_STAT_HEIGHT])
        c1 = c0 + cw_c
        r1 = r0 + ch_c
        w_mm = cw_c * cell_mm
        h_mm = ch_c * cell_mm
        if w_mm < 500.0 or h_mm < 650.0:
            continue
        if w_mm > length * 0.78:
            continue

        left_solid = elev[r0:r1, max(0, c0 - min_pier_cells) : c0].mean() if c0 >= min_pier_cells else 0.0
        right_solid = elev[r0:r1, c1 : min(nu, c1 + min_pier_cells)].mean() if c1 + min_pier_cells <= nu else 0.0
        top_solid = elev[r1 : min(nz, r1 + min_lintel_cells), c0:c1].mean() if r1 + min_lintel_cells <= nz else 0.0
        if left_solid < 0.20 or right_solid < 0.20 or top_solid < 0.20:
            continue

        u0_mm = _clamp(c0 * (length / nu), 120.0, length - 620.0)
        u1_mm = _clamp(c1 * (length / nu), u0_mm + 500.0, length - 120.0)
        z_bot_mm = r0 * (wall_h / nz)
        z_top_mm = r1 * (wall_h / nz)

        is_floor_touch = z_bot_mm <= 160.0
        comp_m = lbl == cid
        if is_floor_touch:
            z_bot_out = 0.0
            z_top_out = _clamp(z_top_mm, 1450.0, wall_h - 140.0)
            if z_top_out < 1400.0:
                continue
            col_max_z = np.zeros(cw_c, dtype=np.float32)
            for lc in range(cw_c):
                rs = np.where(comp_m[:, c0 + lc])[0]
                col_max_z[lc] = float(rs.max() + 1) * (wall_h / nz) if len(rs) else z_bot_out
            mid_lo = int(round(cw_c * 0.40))
            mid_hi = max(mid_lo + 1, int(round(cw_c * 0.60)))
            sh_l = float(col_max_z[min(cw_c - 1, int(round(cw_c * 0.12)))])
            sh_r = float(col_max_z[min(cw_c - 1, int(round(cw_c * 0.88)))])
            z_mid = float(np.max(col_max_z[mid_lo:mid_hi]))
            arch_rise = z_mid - 0.5 * (sh_l + sh_r)
            if arch_rise >= 130.0 and z_mid <= wall_h - 120.0:
                kind = "arch"
                z_top_out = _clamp(z_mid, 1500.0, wall_h - 120.0)
                arch_rise_out = _clamp(arch_rise, 130.0, min((u1_mm - u0_mm) * 0.5, z_top_out - 600.0))
            else:
                kind = "door"
                arch_rise_out = 0.0
        else:
            if z_bot_mm < 110.0 or z_top_mm > wall_h - 110.0:
                continue
            kind = "window"
            z_bot_out = _clamp(z_bot_mm, 120.0, wall_h - 760.0)
            z_top_out = _clamp(z_top_mm, z_bot_out + 520.0, wall_h - 120.0)
            if z_top_out - z_bot_out < 520.0:
                continue
            arch_rise_out = 0.0

        raw_openings.append({
            "wallId": wall["id"],
            "kind": kind,
            "u0Mm": int(round(u0_mm)),
            "u1Mm": int(round(u1_mm)),
            "zBotMm": int(round(z_bot_out)),
            "zTopMm": int(round(z_top_out)),
            "archRiseMm": int(round(arch_rise_out)),
            "_area": (u1_mm - u0_mm) * (z_top_out - z_bot_out),
        })

    raw_openings.sort(key=lambda o: o["_area"], reverse=True)
    kept: List[Dict[str, Any]] = []
    for cand in raw_openings:
        if len(kept) >= 3:
            break
        if any(not (cand["u1Mm"] + 140 <= k["u0Mm"] or cand["u0Mm"] >= k["u1Mm"] + 140) for k in kept):
            continue
        cand.pop("_area", None)
        kept.append(cand)
    kept.sort(key=lambda o: o["u0Mm"])
    return kept


def _zero_wall_in_volume(
    vol: np.ndarray,
    wp: Dict[str, Any],
    x0_mm: float,
    y0_mm: float,
    vox: float,
    z_mm: np.ndarray,
) -> None:
    """Zeroes a Stage 2 wall/slat/column footprint (+/- 50 mm XY) strictly up to its zTopMm + 50 mm."""
    nz, ny, nx = vol.shape
    mask_2d = np.zeros((ny, nx), dtype=np.uint8)
    if wp.get("geometry") == "box" and "boxMm" in wp:
        bx0, by0, bx1, by1 = wp["boxMm"]
        c0 = int(np.clip(math.floor((bx0 - x0_mm) / vox), 0, nx - 1))
        c1 = int(np.clip(math.ceil((bx1 - x0_mm) / vox), 0, nx))
        r0 = int(np.clip(math.floor((by0 - y0_mm) / vox), 0, ny - 1))
        r1 = int(np.clip(math.ceil((by1 - y0_mm) / vox), 0, ny))
        mask_2d[r0:r1, c0:c1] = 1
    elif wp.get("geometry") == "polygon" and "polygonMm" in wp:
        poly_px = np.array(
            [[(p[0] - x0_mm) / vox, (p[1] - y0_mm) / vox] for p in wp["polygonMm"]],
            dtype=np.int32,
        )
        cv2.fillPoly(mask_2d, [poly_px], 1)
    else:
        return
    dil = cv2.dilate(mask_2d, np.ones((3, 3), dtype=np.uint8)) > 0  # +/- 50 mm
    z_lim = float(wp.get("zTopMm", z_mm[-1])) + 50.0
    z_idx_end = int(np.clip(np.searchsorted(z_mm, z_lim, side="right"), 0, nz))
    vol[:z_idx_end, dil] = False


def _mark_wall_xy(
    mask_u8: np.ndarray,
    wp: Dict[str, Any],
    x0_mm: float,
    y0_mm: float,
    vox: float,
) -> None:
    """Marks a Stage 2 wall/slat/column XY footprint onto a uint8 plan mask."""
    ny, nx = mask_u8.shape
    if wp.get("geometry") == "box" and "boxMm" in wp:
        bx0, by0, bx1, by1 = wp["boxMm"]
        c0 = int(np.clip(math.floor((bx0 - x0_mm) / vox), 0, nx - 1))
        c1 = int(np.clip(math.ceil((bx1 - x0_mm) / vox), 0, nx))
        r0 = int(np.clip(math.floor((by0 - y0_mm) / vox), 0, ny - 1))
        r1 = int(np.clip(math.ceil((by1 - y0_mm) / vox), 0, ny))
        mask_u8[r0:r1, c0:c1] = 1
    elif wp.get("geometry") == "polygon" and "polygonMm" in wp:
        poly_px = np.array(
            [[(p[0] - x0_mm) / vox, (p[1] - y0_mm) / vox] for p in wp["polygonMm"]],
            dtype=np.int32,
        )
        cv2.fillPoly(mask_u8, [poly_px], 1)


def _extract_manhattan_signed_plane_slabs(
    fn_s: np.ndarray,
    fc_s: np.ndarray,
    area_s: np.ndarray,
    occ: np.ndarray,
    z_mm: np.ndarray,
    x0_mm: float,
    y0_mm: float,
    vox: float,
    W: float,
    D: float,
    H: float,
    floor_h: float,
    s_min_xy: Tuple[float, float],
    s_max_xy: Tuple[float, float],
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Extracts exact axis-aligned walls, counters, and overhead bridges directly
    from signed triangle face-normal plane pairs (`-n` / `+n`), eliminating sparse
    point-cloud dropout on large Manhattan booths (e.g. user_booth, archelo, fts_1015).

    Returns (plane_walls, plane_counters, plane_canopy_bridges).
    """
    nz, ny, nx = occ.shape
    plane_walls: List[Dict[str, Any]] = []
    plane_counters: List[Dict[str, Any]] = []
    plane_canopy_bridges: List[Dict[str, Any]] = []

    up_mask = (fn_s[:, 2] > 0.80) & (area_s > 20.0)
    up_fc = fc_s[up_mask]
    up_area_m2 = area_s[up_mask] / 1e6

    # Collect paired slabs per axis for back-face snapping of single-sided credenzas
    paired_wall_records: List[Tuple[int, float, float, float, float, float]] = []

    def _box_for_axis(axis_i: int, c0: float, c1: float, u0: float, u1: float) -> List[float]:
        if axis_i == 0:
            return [_r1(c0), _r1(u0), _r1(c1), _r1(u1)]
        return [_r1(u0), _r1(c0), _r1(u1), _r1(c1)]

    def _is_wide_slab_capped(axis_i: int, c0: float, c1: float, u0: float, u1: float, z_lo: float, z_hi: float) -> bool:
        box = _box_for_axis(axis_i, c0, c1, u0, u1)
        thick = max(1.0, c1 - c0)
        ov_l = max(1.0, u1 - u0)
        cap_area_needed = 0.40 * (thick * ov_l) / 1e6
        if len(up_fc) > 0:
            in_cap = (
                (up_fc[:, 0] >= box[0])
                & (up_fc[:, 0] <= box[2])
                & (up_fc[:, 1] >= box[1])
                & (up_fc[:, 1] <= box[3])
                & (up_fc[:, 2] >= max(z_lo, z_hi - 320.0))
                & (up_fc[:, 2] <= z_hi + 220.0)
            )
            if float(up_area_m2[in_cap].sum()) >= cap_area_needed:
                return True
        cx0 = int(np.clip(math.floor((box[0] - x0_mm) / vox), 0, nx - 1))
        cx1 = int(np.clip(math.ceil((box[2] - x0_mm) / vox), cx0 + 1, nx))
        cy0 = int(np.clip(math.floor((box[1] - y0_mm) / vox), 0, ny - 1))
        cy1 = int(np.clip(math.ceil((box[3] - y0_mm) / vox), cy0 + 1, ny))
        cz0 = int(np.clip(np.searchsorted(z_mm, max(floor_h, z_lo)), 0, nz - 1))
        cz1 = int(np.clip(np.searchsorted(z_mm, z_hi, side="right"), cz0 + 1, nz))
        return float(occ[cz0:cz1, cy0:cy1, cx0:cx1].mean()) >= 0.08

    for axis_i in (0, 1):
        other_i = 1 - axis_i
        lo = float(s_min_xy[axis_i])
        hi = float(s_max_xy[axis_i])
        nb = max(10, int(round((hi - lo) / 60.0)))
        planes: List[Dict[str, Any]] = []
        for sgn in (-1, 1):
            m = (
                ((fn_s[:, axis_i] * sgn) > 0.82)
                & (np.abs(fn_s[:, 2]) < 0.25)
                & (fc_s[:, 2] >= 200.0)
                & (area_s > 20.0)
            )
            if int(m.sum()) < 15:
                continue
            hist, edges = np.histogram(fc_s[m, axis_i], bins=nb, range=(lo, hi), weights=area_s[m] / 1e6)
            i = 0
            while i < len(hist):
                if hist[i] >= 0.35:
                    j = i
                    while j + 1 < len(hist) and hist[j + 1] >= 0.20:
                        j += 1
                    a_sum = float(hist[i : j + 1].sum())
                    if a_sum >= 1.80:
                        c_lo, c_hi = float(edges[i]), float(edges[j + 1])
                        sel = m & (fc_s[:, axis_i] >= c_lo - 40.0) & (fc_s[:, axis_i] <= c_hi + 40.0)
                        c_med = float(np.average(fc_s[sel, axis_i], weights=area_s[sel]))
                        u_lo, u_hi = np.percentile(fc_s[sel, other_i], [2, 98])
                        z_lo, z_hi = np.percentile(fc_s[sel, 2], [3, 97])
                        planes.append({
                            "c": c_med,
                            "sgn": sgn,
                            "u0": float(u_lo),
                            "u1": float(u_hi),
                            "z0": float(z_lo),
                            "z1": float(z_hi),
                            "area": a_sum,
                            "used": False,
                        })
                    i = j + 1
                else:
                    i += 1
        planes.sort(key=lambda p: p["c"])

        # Pair each `-1` plane with nearest unmatched `+1` plane (60..1250 mm thick)
        for p_idx, p0 in enumerate(planes):
            if p0["used"] or p0["sgn"] != -1:
                continue
            L0 = max(1.0, p0["u1"] - p0["u0"])
            best_j: Optional[int] = None
            best_dist = 1e9
            for q_idx in range(p_idx + 1, len(planes)):
                p1 = planes[q_idx]
                if p1["used"] or p1["sgn"] != 1:
                    continue
                dist = p1["c"] - p0["c"]
                if dist < 60.0 or dist > 1250.0:
                    if dist > 1250.0:
                        break
                    continue
                L1 = max(1.0, p1["u1"] - p1["u0"])
                u_ov = min(p0["u1"], p1["u1"]) - max(p0["u0"], p1["u0"])
                if u_ov < 0.45 * min(L0, L1):
                    continue
                if dist > 450.0:
                    u0_c, u1_c = max(p0["u0"], p1["u0"]), min(p0["u1"], p1["u1"])
                    if not _is_wide_slab_capped(axis_i, p0["c"], p1["c"], u0_c, u1_c, min(p0["z0"], p1["z0"]), max(p0["z1"], p1["z1"])):
                        continue
                if dist < best_dist:
                    best_dist = dist
                    best_j = q_idx
            if best_j is None:
                continue
            p1 = planes[best_j]
            p0["used"] = True
            p1["used"] = True
            c0, c1 = p0["c"], p1["c"]
            u0_m, u1_m = min(p0["u0"], p1["u0"]), max(p0["u1"], p1["u1"])
            z_bot, z_top = min(p0["z0"], p1["z0"]), max(p0["z1"], p1["z1"])
            if u1_m - u0_m < 450.0:
                continue
            box = _box_for_axis(axis_i, c0, c1, u0_m, u1_m)
            if z_top >= 1750.0 and z_bot <= 750.0:
                zt_out = int(round(_clamp(z_top, floor_h + 1200.0, H)))
                plane_walls.append({
                    "boxMm": box,
                    "zBottomMm": int(floor_h),
                    "zTopMm": zt_out,
                    "axis": axis_i,
                    "c0": c0,
                    "c1": c1,
                    "u0": u0_m,
                    "u1": u1_m,
                    "area": p0["area"] + p1["area"],
                })
                paired_wall_records.append((axis_i, c0, c1, u0_m, u1_m, float(zt_out)))
            elif z_bot >= 0.62 * H and z_top >= 0.78 * H:
                plane_canopy_bridges.append({
                    "boxMm": box,
                    "zBottomMm": int(round(z_bot)),
                    "zTopMm": int(round(_clamp(z_top, z_bot + 220.0, H))),
                })
            elif 550.0 <= z_top <= 1550.0 and z_bot <= 500.0:
                plane_counters.append({
                    "boxMm": box,
                    "zBottomMm": int(floor_h),
                    "zTopMm": int(round(_clamp(z_top, floor_h + 760.0, floor_h + 1200.0))),
                })

        # Handle strong unmatched single planes (a_sum >= 1.5 m²)
        for p in planes:
            if p["used"] or p["area"] < 1.5:
                continue
            c = p["c"]
            sgn = p["sgn"]
            u0_m, u1_m = p["u0"], p["u1"]
            z_bot, z_top = p["z0"], p["z1"]
            if u1_m - u0_m < 450.0:
                continue
            if 550.0 <= z_top <= 1550.0 and z_bot <= 500.0:
                # Single-sided credenza: snap back face flush to nearest taller wall behind -sgn
                c0, c1 = (c, c + 480.0) if sgn == -1 else (c - 480.0, c)
                best_gap = 1e9
                for w_ax, wc0, wc1, wu0, wu1, wz_top in paired_wall_records:
                    if w_ax != axis_i or wz_top < z_top + 450.0:
                        continue
                    u_ov = min(u1_m, wu1) - max(u0_m, wu0)
                    if u_ov < 0.35 * (u1_m - u0_m):
                        continue
                    if sgn == -1:
                        gap = wc0 - c
                        if 150.0 <= gap <= 650.0 and gap < best_gap:
                            best_gap = gap
                            c0, c1 = c, wc0 - 4.0
                    else:
                        gap = c - wc1
                        if 150.0 <= gap <= 650.0 and gap < best_gap:
                            best_gap = gap
                            c0, c1 = wc1 + 4.0, c
                if c1 - c0 >= 140.0:
                    plane_counters.append({
                        "boxMm": _box_for_axis(axis_i, c0, c1, u0_m, u1_m),
                        "zBottomMm": int(floor_h),
                        "zTopMm": int(round(_clamp(z_top, floor_h + 760.0, floor_h + 1200.0))),
                    })
            elif z_top >= 1750.0 and z_bot <= 750.0 and p["area"] >= 3.2:
                c0, c1 = (c, c + 200.0) if sgn == -1 else (c - 200.0, c)
                zt_out = int(round(_clamp(z_top, floor_h + 1200.0, H)))
                plane_walls.append({
                    "boxMm": _box_for_axis(axis_i, c0, c1, u0_m, u1_m),
                    "zBottomMm": int(floor_h),
                    "zTopMm": zt_out,
                    "axis": axis_i,
                    "c0": c0,
                    "c1": c1,
                    "u0": u0_m,
                    "u1": u1_m,
                    "area": p["area"],
                })

    plane_walls.sort(key=lambda w: w["area"], reverse=True)
    return plane_walls[:10], plane_counters[:6], plane_canopy_bridges[:4]


def extract_staged_clay_cad_from_mesh(
    mesh: trimesh.Trimesh,
    crop_rgb: np.ndarray,
    crop_alpha: np.ndarray,
    proj_params: Dict[str, Any],
    overall_mm: Dict[str, Any],
) -> Dict[str, Any]:
    """
    Executes the 5-stage solid-voxel subtractive clay CAD reverse-engineering
    pipeline on a metric Hunyuan3D mesh (glTF Y-up meters).
    """
    V = np.asarray(mesh.vertices, dtype=np.float64)
    F = np.asarray(mesh.faces, dtype=np.int32)
    p0, p1, p2 = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    cr = np.cross(p1 - p0, p2 - p0)
    area = 0.5 * np.linalg.norm(cr, axis=1)
    fn = cr / np.maximum(1e-9, np.linalg.norm(cr, axis=1, keepdims=True))

    vert = (np.abs(fn[:, 1]) < 0.25) & (area > 1e-6)
    if vert.sum() >= 20:
        ang = np.degrees(np.arctan2(fn[vert, 0], fn[vert, 2])) % 90.0
        hist, _ = np.histogram(ang, bins=90, range=(0, 90), weights=area[vert])
        dom_ang = float(np.argmax(hist))
        d_ang = np.minimum(np.abs(ang - dom_ang), 90.0 - np.abs(ang - dom_ang))
        ortho_frac = float(area[vert][d_ang <= 12.0].sum() / max(1e-6, area[vert].sum()))
    else:
        dom_ang, ortho_frac = 0.0, 0.5
    archetype = "manhattan" if ortho_frac >= 0.56 else "organic"

    # Build Sculta-frame vertices Vs (mm) and dense 220k surface sample cloud S
    Vs = np.column_stack([V[:, 0] * 1000.0, -V[:, 2] * 1000.0, V[:, 1] * 1000.0])
    pts_g, _ = trimesh.sample.sample_surface(mesh, 220000, seed=42)
    S = np.column_stack([pts_g[:, 0] * 1000.0, -pts_g[:, 2] * 1000.0, pts_g[:, 1] * 1000.0])

    # Derotate diagonal Manhattan booths around Z so walls align cleanly to X/Y axes
    derot_deg = 0.0
    if archetype == "manhattan":
        rot_cand = dom_ang if dom_ang <= 45.0 else dom_ang - 90.0
        if abs(rot_cand) >= 4.0:
            derot_deg = -rot_cand
            rad = math.radians(derot_deg)
            ca, sa = math.cos(rad), math.sin(rad)
            Rz = np.array([[ca, -sa], [sa, ca]], dtype=np.float64)
            Vs[:, :2] = Vs[:, :2] @ Rz.T
            S[:, :2] = S[:, :2] @ Rz.T

    smin = S.min(axis=0)
    smax = S.max(axis=0)
    cx0 = 0.5 * (smin[0] + smax[0])
    cy0 = 0.5 * (smin[1] + smax[1])
    z_shift = smin[2]
    Vs[:, 0] -= cx0
    Vs[:, 1] -= cy0
    Vs[:, 2] -= z_shift
    S[:, 0] -= cx0
    S[:, 1] -= cy0
    S[:, 2] -= z_shift

    # Exact Sculta-frame triangle normals, centroids & areas (mm²)
    p0s, p1s, p2s = Vs[F[:, 0]], Vs[F[:, 1]], Vs[F[:, 2]]
    cr_s = np.cross(p1s - p0s, p2s - p0s)
    cr_norm_s = np.linalg.norm(cr_s, axis=1)
    area_s = 0.5 * cr_norm_s
    fn_s = cr_s / np.maximum(1e-9, cr_norm_s[:, None])
    fc_s = (p0s + p1s + p2s) / 3.0

    ext = S.max(axis=0) - S.min(axis=0)
    W = float(max(1600.0, ext[0]))
    D = float(max(1400.0, ext[1]))
    H = float(max(2200.0, ext[2]))

    # 50 mm 3D voxel occupancy grid + fast solid voxelization
    vox = 50.0
    x0_mm = float(S[:, 0].min()) - vox
    y0_mm = float(S[:, 1].min()) - vox
    z0_mm = 0.0
    nx = int(np.ceil((ext[0] + 2 * vox) / vox)) + 1
    ny = int(np.ceil((ext[1] + 2 * vox) / vox)) + 1
    nz = int(np.ceil((ext[2] + vox) / vox)) + 1
    ix = np.clip(((S[:, 0] - x0_mm) / vox).astype(np.int32), 0, nx - 1)
    iy = np.clip(((S[:, 1] - y0_mm) / vox).astype(np.int32), 0, ny - 1)
    iz = np.clip(((S[:, 2] - z0_mm) / vox).astype(np.int32), 0, nz - 1)
    occ = np.zeros((nz, ny, nx), dtype=bool)
    occ[iz, iy, ix] = True
    z_mm = np.arange(nz, dtype=np.float32) * vox

    solid_occ, floor_top_zi = _build_solid_occ(occ, vox)
    z_start_above_floor = min(nz - 1, max(int(round(180.0 / vox)), floor_top_zi + 2))

    # Projection helper for slat-frequency & foliage/skylight detection only (NOT colors)
    ch, cw = crop_rgb.shape[:2]
    R_p = np.asarray(proj_params["R"], dtype=np.float32)
    center_p = np.asarray(proj_params["center"], dtype=np.float32)
    span_p = float(proj_params["span"])
    d_cam = float(proj_params["d_cam"])
    rx0, rx1 = float(proj_params["rx0"]), float(proj_params["rx1"])
    ry0, ry1 = float(proj_params["ry0"]), float(proj_params["ry1"])
    dx_p = max(1e-5, rx1 - rx0)
    dy_p = max(1e-5, ry1 - ry0)

    def _project_uv(pts_sculta: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
        xy = pts_sculta[:, :2]
        if abs(derot_deg) > 1e-3:
            irad = math.radians(-derot_deg)
            ica, isa = math.cos(irad), math.sin(irad)
            xy = xy @ np.array([[ica, -isa], [isa, ica]], dtype=np.float64).T
        gx = (xy[:, 0] + cx0) / 1000.0
        gy = (pts_sculta[:, 2] + z_shift) / 1000.0
        gz = -(xy[:, 1] + cy0) / 1000.0
        G = np.column_stack([gx, gy, gz]).astype(np.float32)
        Vr = (G - center_p[None, :]) @ R_p.T
        zc = np.maximum(0.4 * span_p, d_cam - Vr[:, 2])
        u01 = (Vr[:, 0] / zc - rx0) / dx_p
        v01 = (Vr[:, 1] / zc - ry0) / dy_p
        return u01, v01

    def _green_point_mask(pts_sculta: np.ndarray) -> np.ndarray:
        if len(pts_sculta) == 0:
            return np.zeros((0,), dtype=bool)
        u01, v01 = _project_uv(pts_sculta)
        ok = (u01 >= 0.01) & (u01 <= 0.99) & (v01 >= 0.01) & (v01 <= 0.99)
        out = np.zeros(len(pts_sculta), dtype=bool)
        if not ok.any():
            return out
        tx = np.clip((u01[ok] * (cw - 1)).astype(np.int32), 0, cw - 1)
        ty = np.clip(((1.0 - v01[ok]) * (ch - 1)).astype(np.int32), 0, ch - 1)
        a_ok = crop_alpha[ty, tx] > 140
        px = crop_rgb[ty, tx].astype(np.int16)
        green = a_ok & (px[:, 1] > px[:, 0] + 12) & (px[:, 1] > px[:, 2] + 12) & (px[:, 1] > 42)
        out[ok] = green
        return out

    def _measure_green_fraction(pts_sculta: np.ndarray) -> float:
        if len(pts_sculta) < 16:
            return 0.0
        if len(pts_sculta) > 3000:
            pts_sculta = pts_sculta[:: max(1, len(pts_sculta) // 3000)]
        u01, v01 = _project_uv(pts_sculta)
        ok = (u01 >= 0.01) & (u01 <= 0.99) & (v01 >= 0.01) & (v01 <= 0.99)
        if ok.sum() < 10:
            return 0.0
        tx = np.clip((u01[ok] * (cw - 1)).astype(np.int32), 0, cw - 1)
        ty = np.clip(((1.0 - v01[ok]) * (ch - 1)).astype(np.int32), 0, ch - 1)
        a_ok = crop_alpha[ty, tx] > 140
        if a_ok.sum() < 10:
            return 0.0
        px = crop_rgb[ty[a_ok], tx[a_ok]].astype(np.int16)
        green = (px[:, 1] > px[:, 0] + 12) & (px[:, 1] > px[:, 2] + 12) & (px[:, 1] > 42)
        return float(green.mean())

    def _measure_vertical_slat_score(pts_sculta: np.ndarray) -> float:
        if len(pts_sculta) < 30:
            return 0.0
        if len(pts_sculta) > 4000:
            pts_sculta = pts_sculta[:: max(1, len(pts_sculta) // 4000)]
        u01, v01 = _project_uv(pts_sculta)
        ok = (u01 >= 0.02) & (u01 <= 0.98) & (v01 >= 0.02) & (v01 <= 0.98)
        if ok.sum() < 20:
            return 0.0
        x0 = int(np.clip(np.percentile(u01[ok], 10) * cw, 0, cw - 2))
        x1 = int(np.clip(np.percentile(u01[ok], 90) * cw, x0 + 1, cw))
        y0 = int(np.clip((1.0 - np.percentile(v01[ok], 90)) * ch, 0, ch - 2))
        y1 = int(np.clip((1.0 - np.percentile(v01[ok], 10)) * ch, y0 + 1, ch))
        if x1 - x0 < 24 or y1 - y0 < 36:
            return 0.0
        patch = cv2.cvtColor(crop_rgb[y0:y1, x0:x1], cv2.COLOR_RGB2GRAY)
        gx = np.abs(cv2.Sobel(patch, cv2.CV_32F, 1, 0, ksize=3))
        gy = np.abs(cv2.Sobel(patch, cv2.CV_32F, 0, 1, ksize=3))
        ratio = float(gx.mean()) / (float(gy.mean()) + 1e-4)
        mid = patch[int(patch.shape[0] * 0.25) : int(patch.shape[0] * 0.75), :].mean(axis=0)
        mid = mid - float(mid.mean())
        crossings = int(np.sum((mid[:-1] * mid[1:]) < 0))
        if ratio >= 1.55 and float(mid.std()) >= 12.0 and crossings >= 6:
            return min(1.0, (ratio - 1.0) * 0.6 + crossings / 40.0)
        return 0.0

    # =========================================================================
    # STAGE 1 — SLAB (upward floor triangles + contour fill + fallback guard)
    # =========================================================================
    floor_h = 90.0
    fl_tri_mask = np.zeros((ny, nx), dtype=np.uint8)
    fl_face_idx = np.where((fn_s[:, 2] > 0.80) & (fc_s[:, 2] <= 260.0))[0]
    if len(fl_face_idx) > 0:
        tri_xy = Vs[F[fl_face_idx], :2]
        tri_px = np.empty_like(tri_xy, dtype=np.int32)
        tri_px[..., 0] = np.clip(((tri_xy[..., 0] - x0_mm) / vox).astype(np.int32), 0, nx - 1)
        tri_px[..., 1] = np.clip(((tri_xy[..., 1] - y0_mm) / vox).astype(np.int32), 0, ny - 1)
        cv2.fillPoly(fl_tri_mask, list(tri_px), 1)

    fl_raw = np.maximum(fl_tri_mask, occ[z_mm <= 220.0].any(axis=0).astype(np.uint8))
    fl_closed = cv2.morphologyEx(fl_raw, cv2.MORPH_CLOSE, np.ones((9, 9), dtype=np.uint8))
    cnts_f, _ = cv2.findContours(fl_closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if cnts_f:
        cv2.drawContours(fl_closed, cnts_f, -1, 1, thickness=-1)
    # Keep ONLY largest connected component; gentle open(3x3) ONLY for Manhattan booths
    nfc, fl_lbl_c, fl_st_c, _ = cv2.connectedComponentsWithStats(fl_closed)
    fl_mask = fl_closed
    if nfc > 2:
        best_cid = 1 + int(np.argmax(fl_st_c[1:, cv2.CC_STAT_AREA]))
        fl_mask = (fl_lbl_c == best_cid).astype(np.uint8)
    if archetype == "manhattan":
        fl_op = cv2.morphologyEx(fl_mask, cv2.MORPH_OPEN, np.ones((3, 3), dtype=np.uint8))
        if int(fl_op.sum()) >= 16:
            nfc2, fl_lbl2, fl_st2, _ = cv2.connectedComponentsWithStats(fl_op)
            if nfc2 > 2:
                best2 = 1 + int(np.argmax(fl_st2[1:, cv2.CC_STAT_AREA]))
                fl_op = (fl_lbl2 == best2).astype(np.uint8)
            fl_mask = fl_op

    ys_f, xs_f = np.where(fl_mask > 0)
    fl_poly: List[List[float]] = []
    if len(xs_f) >= 8:
        fx0, fx1 = float(x0_mm + xs_f.min() * vox), float(x0_mm + (xs_f.max() + 1) * vox)
        fy0, fy1 = float(y0_mm + ys_f.min() * vox), float(y0_mm + (ys_f.max() + 1) * vox)
        rect_fill = float(len(xs_f)) / max(
            1.0, float((xs_f.max() - xs_f.min() + 1) * (ys_f.max() - ys_f.min() + 1))
        )
        if archetype == "manhattan" and rect_fill >= 0.62:
            fl_poly = [[_r1(fx0), _r1(fy0)], [_r1(fx1), _r1(fy0)], [_r1(fx1), _r1(fy1)], [_r1(fx0), _r1(fy1)]]
        else:
            fl_poly = _mask_to_ccw_poly_mm(fl_mask, x0_mm, y0_mm, vox, eps_mm=200.0, max_pts=24)

    def _poly_area_abs(pts: List[List[float]]) -> float:
        if len(pts) < 3:
            return 0.0
        return abs(
            0.5
            * sum(
                pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1]
                for i in range(len(pts))
            )
        )

    if len(fl_poly) < 3 or _poly_area_abs(fl_poly) < 0.35 * W * D:
        px0, px1 = np.percentile(S[:, 0], [1, 99])
        py0, py1 = np.percentile(S[:, 1], [1, 99])
        fl_poly = [[_r1(px0), _r1(py0)], [_r1(px1), _r1(py0)], [_r1(px1), _r1(py1)], [_r1(px0), _r1(py1)]]
    fl_xs = [p[0] for p in fl_poly]
    fl_ys = [p[1] for p in fl_poly]
    fl_bbox = [min(fl_xs), min(fl_ys), max(fl_xs), max(fl_ys)]
    slab_stage = {"polygonMm": fl_poly, "heightMm": int(floor_h)}

    # Signed face-normal plane slabs for Manhattan booths (computed early to stop canopy wall-theft!)
    plane_walls: List[Dict[str, Any]] = []
    plane_counters: List[Dict[str, Any]] = []
    plane_canopy_bridges: List[Dict[str, Any]] = []
    if archetype == "manhattan":
        s_min_xy = (float(S[:, 0].min()), float(S[:, 1].min()))
        s_max_xy = (float(S[:, 0].max()), float(S[:, 1].max()))
        plane_walls, plane_counters, plane_canopy_bridges = _extract_manhattan_signed_plane_slabs(
            fn_s, fc_s, area_s, occ, z_mm, x0_mm, y0_mm, vox, W, D, H, floor_h, s_min_xy, s_max_xy
        )

    # =========================================================================
    # STAGE 4 PRE-DATUM — OVERHEAD TYPOLOGY (gives exact z_canopy_bot datum)
    # =========================================================================
    top_pts = S[S[:, 2] >= 0.62 * H]
    roof_ptp = 0.0
    if len(top_pts) >= 40:
        rgx = np.clip(((top_pts[:, 0] - S[:, 0].min()) / max(1.0, W) * 32).astype(np.int32), 0, 31)
        rgy = np.clip(((top_pts[:, 1] - S[:, 1].min()) / max(1.0, D) * 32).astype(np.int32), 0, 31)
        zmax = np.full((32, 32), np.nan, dtype=np.float32)
        for tx_i, ty_i, tz_v in zip(rgx, rgy, top_pts[:, 2]):
            if np.isnan(zmax[ty_i, tx_i]) or tz_v > zmax[ty_i, tx_i]:
                zmax[ty_i, tx_i] = tz_v
        vz = zmax[np.isfinite(zmax)]
        if len(vz) > 20:
            roof_ptp = float(np.percentile(vz, 95) - np.percentile(vz, 10))

    top22 = S[S[:, 2] >= 0.78 * H]
    g_top = np.zeros((48, 48), dtype=np.uint8)
    if len(top22) >= 20:
        tgx = np.clip(((top22[:, 0] - S[:, 0].min()) / max(1.0, W) * 48).astype(np.int32), 0, 47)
        tgy = np.clip(((top22[:, 1] - S[:, 1].min()) / max(1.0, D) * 48).astype(np.int32), 0, 47)
        g_top[tgy, tgx] = 1
        g_top = cv2.dilate(g_top, np.ones((3, 3), dtype=np.uint8))
    st_front = float(g_top[:8, :].any(axis=0).mean())
    st_back = float(g_top[-8:, :].any(axis=0).mean())
    st_left = float(g_top[:, :8].any(axis=1).mean())
    st_right = float(g_top[:, -8:].any(axis=1).mean())
    ctr_fill = float(g_top[10:-10, 10:-10].mean())

    overhead_parts: List[Dict[str, Any]] = []
    wall_parts: List[Dict[str, Any]] = []
    canopy_beams_for_snap: List[Tuple[List[float], int]] = []
    z_canopy_bot = round(H - _clamp(0.14 * H, 320.0, 560.0))
    is_gantry = False
    is_stepped = False
    rib_profiles: List[Tuple[float, List[List[float]]]] = []

    # Case 1: 4-Sided Hollow Truss Gantry (AIXAM)
    if archetype == "manhattan" and ctr_fill < 0.14 and sum(v >= 0.68 for v in (st_back, st_front, st_left, st_right)) >= 3:
        is_gantry = True
        beam_h = round(_clamp(0.08 * H, 240.0, 420.0))
        z_g_top = round(H)
        z_g_bot = z_g_top - beam_h
        z_canopy_bot = z_g_bot
        if len(top22) >= 20:
            gx0 = float(np.percentile(top22[:, 0], 1))
            gx1 = float(np.percentile(top22[:, 0], 99))
            gy0 = float(np.percentile(top22[:, 1], 1))
            gy1 = float(np.percentile(top22[:, 1], 99))
        else:
            gx0, gy0, gx1, gy1 = fl_bbox
        bw = round(_clamp(0.032 * max(W, D), 200.0, 340.0))
        g_beams = [
            [gx0, gy1 - bw, gx1, gy1],
            [gx0, gy0, gx1, gy0 + bw],
            [gx0, gy0 + bw, gx0 + bw, gy1 - bw],
            [gx1 - bw, gy0 + bw, gx1, gy1 - bw],
        ]
        for bi, b in enumerate(g_beams):
            bb = [_r1(v) for v in b]
            overhead_parts.append({
                "id": f"canopy_{bi + 1}",
                "role": "canopy",
                "geometry": "box",
                "boxMm": bb,
                "zBottomMm": int(z_g_bot),
                "zTopMm": int(z_g_top),
            })
            canopy_beams_for_snap.append((bb, int(z_g_bot)))
        posts = [
            [gx0, gy0, gx0 + bw, gy0 + bw],
            [gx1 - bw, gy0, gx1, gy0 + bw],
            [gx1 - bw, gy1 - bw, gx1, gy1],
            [gx0, gy1 - bw, gx0 + bw, gy1],
        ]
        for pi, pb in enumerate(posts):
            wall_parts.append({
                "id": f"col_{pi + 1}",
                "role": "column",
                "geometry": "box",
                "boxMm": [_r1(v) for v in pb],
                "zBottomMm": int(floor_h),
                "zTopMm": int(z_g_bot),
            })

    # Case 2: Curved Wave Canopy + Sweeping Vertical Ribs (Accent)
    elif archetype == "manhattan" and ctr_fill >= 0.72 and roof_ptp >= 450.0:
        w_pts = S[S[:, 2] >= 0.55 * H]
        wx0, wx1 = float(np.percentile(w_pts[:, 0], 2)), float(np.percentile(w_pts[:, 0], 98))
        wy0, wy1 = float(np.percentile(w_pts[:, 1], 2)), float(np.percentile(w_pts[:, 1], 98))
        G_N = 7
        xs_g = np.linspace(wx0, wx1, G_N)
        ys_g = np.linspace(wy0, wy1, G_N)
        z_surf = np.full((G_N, G_N), np.nan, dtype=np.float32)
        hw_cell = max(250.0, 0.55 * (wx1 - wx0) / (G_N - 1))
        hd_cell = max(250.0, 0.55 * (wy1 - wy0) / (G_N - 1))
        for iy_g, yv in enumerate(ys_g):
            for ix_g, xv in enumerate(xs_g):
                sel = (np.abs(w_pts[:, 0] - xv) <= hw_cell) & (np.abs(w_pts[:, 1] - yv) <= hd_cell)
                if sel.sum() >= 6:
                    z_surf[iy_g, ix_g] = float(np.percentile(w_pts[sel, 2], 90))
        z_smooth = _smooth_grid_z(z_surf, floor_h, H)
        z_canopy_bot = round(float(z_smooth.min()) - 46.0)
        grid3d = [
            [[_r1(xs_g[ix_g]), _r1(ys_g[iy_g]), _r1(z_smooth[iy_g, ix_g])] for ix_g in range(G_N)]
            for iy_g in range(G_N)
        ]
        overhead_parts.append({
            "id": "wave_canopy_1",
            "role": "wave_canopy",
            "geometry": "wave_sheet",
            "grid3d": grid3d,
            "thicknessMm": 92,
            "zBottomMm": int(z_canopy_bot),
            "zTopMm": int(round(H)),
        })
        rib_xs = np.linspace(wx0 + 0.12 * (wx1 - wx0), wx1 - 0.12 * (wx1 - wx0), 7)
        rib_idx = 0
        for rx_val in rib_xs:
            col_i = int(np.clip(round((rx_val - wx0) / max(1.0, wx1 - wx0) * (G_N - 1)), 0, G_N - 1))
            max_rib_z = float(z_smooth[:, col_i].min()) - 150.0
            if max_rib_z < floor_h + 900.0:
                continue
            sl = S[(np.abs(S[:, 0] - rx_val) <= 140.0) & (S[:, 2] >= floor_h) & (S[:, 2] <= max_rib_z)]
            if len(sl) < 40:
                continue
            ny_r, nz_r = 36, 36
            ry_i = np.clip(((sl[:, 1] - wy0) / max(1.0, wy1 - wy0) * (ny_r - 1)).astype(np.int32), 0, ny_r - 1)
            rz_i = np.clip(((sl[:, 2] - floor_h) / max(1.0, max_rib_z - floor_h) * (nz_r - 1)).astype(np.int32), 0, nz_r - 1)
            rmask = np.zeros((nz_r, ny_r), dtype=np.uint8)
            rmask[rz_i, ry_i] = 255
            rmask = cv2.morphologyEx(rmask, cv2.MORPH_CLOSE, np.ones((5, 5), dtype=np.uint8))
            cnts, _ = cv2.findContours(rmask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            if not cnts:
                continue
            cnt = max(cnts, key=cv2.contourArea)
            if cv2.contourArea(cnt) < 32:
                continue
            filled = np.zeros_like(rmask)
            cv2.drawContours(filled, [cnt], -1, 255, thickness=-1)
            smooth = (cv2.GaussianBlur(filled, (5, 5), sigmaX=1.2) > 110).astype(np.uint8) * 255
            cnts2, _ = cv2.findContours(smooth, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            if not cnts2:
                continue
            cnt = max(cnts2, key=cv2.contourArea)
            approx = cv2.approxPolyDP(cnt, 2.4, True)
            if len(approx) < 4:
                continue
            prof: List[List[float]] = []
            max_rel_z = max(600.0, max_rib_z - floor_h - 40.0)
            for pt in approx[:16]:
                yv_p = wy0 + (float(pt[0][0]) / (ny_r - 1)) * (wy1 - wy0)
                zv_p = (float(pt[0][1]) / (nz_r - 1)) * (max_rib_z - floor_h)
                if zv_p < 110.0:
                    zv_p = 0.0
                elif zv_p > max_rel_z:
                    zv_p = max_rel_z
                prof.append([_r1(yv_p), _r1(zv_p)])
            rib_idx += 1
            rib_profiles.append((float(rx_val), prof))
            overhead_parts.append({
                "id": f"swept_rib_{rib_idx}",
                "role": "swept_rib",
                "geometry": "rib_profile",
                "xMm": _r1(rx_val),
                "thicknessMm": 64,
                "profileYZ": prof,
                "zBottomMm": int(floor_h),
                "zTopMm": int(round(max_rib_z)),
            })

    # Case 3: Flat Outer-Perimeter L/U-Fascia (Archelo)
    elif archetype == "manhattan" and roof_ptp < 260.0 and ctr_fill < 0.50:
        z_frac = occ.mean(axis=(1, 2))
        peak_start = int(np.searchsorted(z_mm, 0.72 * H))
        peak_z_idx = int(np.argmax(z_frac[peak_start:])) + peak_start
        peak_frac = max(0.04, float(z_frac[min(peak_z_idx, nz - 1)]))
        z_bot_found = H - 440.0
        for zi in range(min(nz - 1, peak_z_idx), -1, -1):
            if z_mm[zi] < 0.72 * H:
                break
            if z_frac[zi] < peak_frac * 0.45:
                z_bot_found = float(z_mm[min(nz - 1, zi + 1)])
                break
        fascia_h = _clamp(H - z_bot_found, 320.0, 560.0)
        z_canopy_bot = round(H - fascia_h)
        z_canopy_top = round(H)
        ovh_xy = occ[z_mm >= z_canopy_bot].any(axis=0).astype(np.uint8)
        ovh_xy = cv2.morphologyEx(ovh_xy, cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))
        oy_i, ox_i = np.where(ovh_xy > 0)
        if len(ox_i) >= 10:
            ox0, ox1 = float(x0_mm + ox_i.min() * vox), float(x0_mm + (ox_i.max() + 1) * vox)
            oy0, oy1 = float(y0_mm + oy_i.min() * vox), float(y0_mm + (oy_i.max() + 1) * vox)
            c_min, c_max = int(ox_i.min()), int(ox_i.max()) + 1
            r_min, r_max = int(oy_i.min()), int(oy_i.max()) + 1
            edge_specs = [
                ("back", st_back, ovh_xy[max(0, r_max - 10) : r_max, c_min:c_max]),
                ("front", st_front, ovh_xy[r_min : min(ny, r_min + 10), c_min:c_max]),
                ("left", st_left, ovh_xy[r_min:r_max, c_min : min(nx, c_min + 10)]),
                ("right", st_right, ovh_xy[r_min:r_max, max(0, c_max - 10) : c_max]),
            ]
            f_idx = 0
            for edge_name, strip_occ, sub in edge_specs:
                if strip_occ < 0.58 or sub.size == 0:
                    continue
                if edge_name in ("back", "front"):
                    row_occ = sub.mean(axis=1)
                    thick_vox = max(6, int(np.sum(row_occ >= 0.35)))
                    thick_mm = _clamp(thick_vox * vox, 320.0, 780.0)
                    b = [ox0, oy1 - thick_mm, ox1, oy1] if edge_name == "back" else [ox0, oy0, ox1, oy0 + thick_mm]
                else:
                    col_occ = sub.mean(axis=0)
                    thick_vox = max(6, int(np.sum(col_occ >= 0.35)))
                    thick_mm = _clamp(thick_vox * vox, 320.0, 780.0)
                    b = [ox0, oy0, ox0 + thick_mm, oy1] if edge_name == "left" else [ox1 - thick_mm, oy0, ox1, oy1]
                f_idx += 1
                bb = [_r1(v) for v in b]
                overhead_parts.append({
                    "id": f"canopy_{f_idx}",
                    "role": "canopy",
                    "geometry": "box",
                    "boxMm": bb,
                    "zBottomMm": int(z_canopy_bot),
                    "zTopMm": int(z_canopy_top),
                })
                canopy_beams_for_snap.append((bb, int(z_canopy_bot)))

    # Case 4: Stepped Multi-Height Manhattan Canopy (FTS 1015, user_booth)
    elif archetype == "manhattan":
        is_stepped = True
        ovh_xy = occ[z_mm >= 0.68 * H].any(axis=0).astype(np.uint8)
        beams = _decompose_mask_to_boxes(
            ovh_xy, x0_mm, y0_mm, vox, min_thick_mm=200.0, min_len_mm=900.0, max_boxes=3, min_area_vox=10
        )

        def _is_wall_top(beam_box: List[float], beam_zt: int) -> bool:
            ba = max(1.0, (beam_box[2] - beam_box[0]) * (beam_box[3] - beam_box[1]))
            for pw in plane_walls:
                wb = pw["boxMm"]
                ox = max(0.0, min(beam_box[2], wb[2]) - max(beam_box[0], wb[0]))
                oy = max(0.0, min(beam_box[3], wb[3]) - max(beam_box[1], wb[1]))
                if (ox * oy) / ba >= 0.75 and abs(int(pw["zTopMm"]) - beam_zt) <= 350:
                    return True
            return False

        min_cb = round(H - 520.0)
        c_idx = 0
        for b in beams:
            b_pts = _box_points_filter(S, b, 0.62 * H, H)
            if len(b_pts) < 20:
                continue
            zt_i = round(_clamp(float(np.percentile(b_pts[:, 2], 95)), 0.72 * H, H))
            zb_i = round(max(0.68 * H, zt_i - 540.0, float(np.percentile(b_pts[:, 2], 15))))
            if zt_i - zb_i < 220:
                zb_i = zt_i - 300
            if zb_i < 0.68 * H or _is_wall_top(b, int(zt_i)):
                continue
            c_idx += 1
            min_cb = min(min_cb, zb_i)
            overhead_parts.append({
                "id": f"canopy_{c_idx}",
                "role": "canopy",
                "geometry": "box",
                "boxMm": b,
                "zBottomMm": int(zb_i),
                "zTopMm": int(zt_i),
            })
            canopy_beams_for_snap.append((b, int(zb_i)))
        # Append genuine floating overhead canopy bridges discovered by plane pairing
        for br in plane_canopy_bridges:
            if len(overhead_parts) >= 4:
                break
            bb = br["boxMm"]
            overlaps_existing = any(
                (max(0.0, min(bb[2], ex["boxMm"][2]) - max(bb[0], ex["boxMm"][0])) * max(0.0, min(bb[3], ex["boxMm"][3]) - max(bb[1], ex["boxMm"][1])))
                / max(1.0, (bb[2] - bb[0]) * (bb[3] - bb[1]))
                > 0.55
                for ex in overhead_parts
                if ex.get("boxMm")
            )
            if overlaps_existing:
                continue
            c_idx += 1
            min_cb = min(min_cb, int(br["zBottomMm"]))
            overhead_parts.append({
                "id": f"canopy_{c_idx}",
                "role": "canopy",
                "geometry": "box",
                "boxMm": bb,
                "zBottomMm": int(br["zBottomMm"]),
                "zTopMm": int(br["zTopMm"]),
            })
            canopy_beams_for_snap.append((bb, int(br["zBottomMm"])))
        z_canopy_bot = int(min_cb)

    # Case 5: Organic (Multi-Tier Rings like IP OR Sculpted Roof w/ Skylight like Modon)
    else:
        if ctr_fill >= 0.45 and max(st_back, st_front) < 0.40:
            ring_bands = [(0.76 * H, H), (0.56 * H, 0.74 * H)]
            ring_idx = 0
            last_zbot = H + 200.0
            for zlo, zhi in ring_bands:
                rm = occ[(z_mm >= zlo) & (z_mm <= zhi)].any(axis=0).astype(np.uint8)
                rm = cv2.morphologyEx(rm, cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))
                ry_i, rx_i = np.where(rm > 0)
                if len(rx_i) < 20:
                    continue
                ox0, ox1 = float(x0_mm + rx_i.min() * vox), float(x0_mm + (rx_i.max() + 1) * vox)
                oy0, oy1 = float(y0_mm + ry_i.min() * vox), float(y0_mm + (ry_i.max() + 1) * vox)
                outer_r = _clamp(0.25 * ((ox1 - ox0) + (oy1 - oy0)), 520.0, 4000.0)
                hole = _extract_skylight_hole(rm, x0_mm, y0_mm, vox)
                thick = _clamp(outer_r - (hole[1] if hole else outer_r * 0.84), 90.0, 260.0)
                zt_r = round(min(zhi, last_zbot - 60.0))
                zb_r = round(max(zlo, zt_r - _clamp(0.11 * H, 280.0, 620.0)))
                if zt_r - zb_r < 220:
                    continue
                last_zbot = float(zb_r)
                ring_idx += 1
                overhead_parts.append({
                    "id": f"ring_{ring_idx}",
                    "role": "ring",
                    "geometry": "ring",
                    "cxMm": _r1(0.5 * (ox0 + ox1)),
                    "cyMm": _r1(0.5 * (oy0 + oy1)),
                    "outerRadiusMm": _r1(outer_r),
                    "thicknessMm": _r1(thick),
                    "zBottomMm": int(zb_r),
                    "zTopMm": int(zt_r),
                })
                z_canopy_bot = min(z_canopy_bot, int(zb_r)) if ring_idx > 1 else int(zb_r)
        else:
            z_canopy_bot = round(H - _clamp(0.22 * H, 380.0, 680.0))
            ovh_xy = occ[z_mm >= 0.72 * H].any(axis=0).astype(np.uint8)
            ovh_xy = cv2.morphologyEx(ovh_xy, cv2.MORPH_CLOSE, np.ones((5, 5), dtype=np.uint8))
            poly = _mask_to_ccw_poly_mm(ovh_xy, x0_mm, y0_mm, vox, eps_mm=180.0, max_pts=28)
            if len(poly) >= 3:
                entry: Dict[str, Any] = {
                    "id": "canopy_1",
                    "role": "canopy",
                    "geometry": "polygon",
                    "polygonMm": poly,
                    "zBottomMm": int(z_canopy_bot),
                    "zTopMm": int(round(H)),
                }
                hole = _extract_skylight_hole(ovh_xy, x0_mm, y0_mm, vox)
                if hole is None:
                    # Fallback skylight recovery: tree crown / foliage plugging the circular hole
                    r_pts = S[S[:, 2] >= 0.72 * H]
                    if len(r_pts) >= 120:
                        pxs = [p[0] for p in poly]
                        pys = [p[1] for p in poly]
                        cx_r, cy_r = 0.5 * (min(pxs) + max(pxs)), 0.5 * (min(pys) + max(pys))
                        hw_r, hd_r = 0.325 * (max(pxs) - min(pxs)), 0.325 * (max(pys) - min(pys))
                        in_inner = (np.abs(r_pts[:, 0] - cx_r) <= hw_r) & (np.abs(r_pts[:, 1] - cy_r) <= hd_r)
                        inner_pts = r_pts[in_inner]
                        if len(inner_pts) >= 40:
                            p90_roof = float(np.percentile(r_pts[:, 2], 90))
                            # Candidate (a): points protruding well above roof crown
                            cand_pts = inner_pts[inner_pts[:, 2] > p90_roof + 220.0]
                            # Candidate (b): localized green foliage pixels in upper roof band
                            if len(cand_pts) < 25:
                                sub_s = inner_pts[:: max(1, len(inner_pts) // 2500)]
                                g_mask = _green_point_mask(sub_s)
                                if int(g_mask.sum()) >= 20 and float(g_mask.mean()) >= 0.08:
                                    cand_pts = sub_s[g_mask]
                            if len(cand_pts) >= 20:
                                hx = float(np.median(cand_pts[:, 0]))
                                hy = float(np.median(cand_pts[:, 1]))
                                dists = np.hypot(cand_pts[:, 0] - hx, cand_pts[:, 1] - hy)
                                hr = _clamp(float(np.percentile(dists, 75)), 420.0, 950.0)
                                hole = ([_r1(hx), _r1(hy)], _r1(hr))
                if hole is not None:
                    entry["cutoutCenterMm"] = hole[0]
                    entry["cutoutRadiusMm"] = hole[1]
                overhead_parts.append(entry)

    # =========================================================================
    # STAGE 2 — FULL-HEIGHT WALLS, SLAT SCREENS, COLUMNS & MID-HEIGHT PARTITIONS
    # =========================================================================
    mid_z_mask = (z_mm >= max(floor_h + 120.0, 0.18 * H)) & (z_mm <= min(z_canopy_bot - 80.0, 0.76 * H))
    vert_frac = occ[mid_z_mask].mean(axis=0) if mid_z_mask.sum() >= 3 else occ.mean(axis=0)

    hdr_lo = max(floor_h + 600.0, 0.56 * H)
    hdr_hi = max(hdr_lo + 120.0, z_canopy_bot - 40.0)
    hdr_mask = (z_mm >= hdr_lo) & (z_mm <= hdr_hi)
    pier_mask = (z_mm >= floor_h + 100.0) & (z_mm <= 0.48 * H)
    hdr_frac = occ[hdr_mask].mean(axis=0) if hdr_mask.sum() >= 2 else np.zeros((ny, nx), dtype=np.float32)
    pier_frac = occ[pier_mask].mean(axis=0) if pier_mask.sum() >= 2 else np.zeros((ny, nx), dtype=np.float32)

    portal_xy = (hdr_frac >= 0.36) & (pier_frac >= 0.22)
    struct_raw = (vert_frac >= 0.42) | portal_xy
    struct_xy = cv2.morphologyEx(struct_raw.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((2, 2), dtype=np.uint8))

    nc, cl, cs, _ = cv2.connectedComponentsWithStats(struct_xy)
    col_centers: List[Tuple[float, float]] = []
    raw_wall_boxes: List[List[float]] = []
    organic_wall_polys: List[List[List[float]]] = []
    col_idx = sum(1 for p in wall_parts if p["role"] == "column")

    for cid in range(1, nc):
        area_px = int(cs[cid, cv2.CC_STAT_AREA])
        if area_px < 3:
            continue
        x_p, y_p = int(cs[cid, cv2.CC_STAT_LEFT]), int(cs[cid, cv2.CC_STAT_TOP])
        w_p, h_p = int(cs[cid, cv2.CC_STAT_WIDTH]), int(cs[cid, cv2.CC_STAT_HEIGHT])
        wm, dm = w_p * vox, h_p * vox
        wx0, wy0 = float(x0_mm + x_p * vox), float(y0_mm + y_p * vox)
        wx1, wy1 = wx0 + wm, wy0 + dm

        if max(wm, dm) <= 480.0:
            if is_gantry or len(rib_profiles) > 0 or col_idx >= 8:
                continue
            ccx, ccy = 0.5 * (wx0 + wx1), 0.5 * (wy0 + wy1)
            if any(math.hypot(ccx - px, ccy - py) < 260.0 for px, py in col_centers):
                continue
            col_z_top = int(z_canopy_bot)
            for b, b_zbot in canopy_beams_for_snap:
                bw_b, bd_b = b[2] - b[0], b[3] - b[1]
                if bw_b >= bd_b and b[0] - 120 <= ccx <= b[2] + 120:
                    bcy = 0.5 * (b[1] + b[3])
                    if abs(ccy - bcy) <= 420.0:
                        ccy = bcy
                        col_z_top = int(b_zbot)
                        break
                elif bd_b > bw_b and b[1] - 120 <= ccy <= b[3] + 120:
                    bcx = 0.5 * (b[0] + b[2])
                    if abs(ccx - bcx) <= 420.0:
                        ccx = bcx
                        col_z_top = int(b_zbot)
                        break
            col_centers.append((ccx, ccy))
            col_idx += 1
            hw = _clamp(0.5 * wm, 55.0, 120.0)
            hd = _clamp(0.5 * dm, 55.0, 120.0)
            cbox = [_r1(ccx - hw), _r1(ccy - hd), _r1(ccx + hw), _r1(ccy + hd)]
            if is_stepped:
                col_z_top = _beam_ceiling_for_box(cbox, canopy_beams_for_snap, col_z_top)
            wall_parts.append({
                "id": f"col_{col_idx}",
                "role": "column",
                "geometry": "box",
                "boxMm": cbox,
                "zBottomMm": int(floor_h),
                "zTopMm": int(col_z_top),
            })
        else:
            comp_mask = (cl == cid).astype(np.uint8)
            if archetype == "manhattan":
                boxes = _decompose_mask_to_boxes(
                    comp_mask, x0_mm, y0_mm, vox, min_thick_mm=120.0, min_len_mm=550.0, max_boxes=6, min_area_vox=4
                )
                for b in boxes:
                    bx0, by0, bx1, by1 = b
                    bw, bd = bx1 - bx0, by1 - by0
                    if min(bw, bd) > 260.0 and max(bw, bd) / max(1.0, min(bw, bd)) >= 2.2:
                        if bw <= bd:
                            cx_w = 0.5 * (bx0 + bx1)
                            b = [_r1(cx_w - 110.0), by0, _r1(cx_w + 110.0), by1]
                        else:
                            cy_w = 0.5 * (by0 + by1)
                            b = [bx0, _r1(cy_w - 110.0), bx1, _r1(cy_w + 110.0)]
                    raw_wall_boxes.append(b)
            else:
                # For organic booths, extract linear perimeter walls as boxes so Stage 3 can carve arches/doors
                aspect = max(wm, dm) / max(1.0, min(wm, dm))
                fill = area_px / max(1.0, float(w_p * h_p))
                if aspect >= 2.5 and max(wm, dm) >= 1600.0 and fill >= 0.32:
                    raw_wall_boxes.append([_r1(wx0), _r1(wy0), _r1(wx1), _r1(wy1)])
                elif aspect >= 2.8 and fill >= 0.50:
                    raw_wall_boxes.append([_r1(wx0), _r1(wy0), _r1(wx1), _r1(wy1)])
                else:
                    poly = _mask_to_ccw_poly_mm(comp_mask, x0_mm, y0_mm, vox, eps_mm=180.0, max_pts=28)
                    if len(poly) >= 3:
                        organic_wall_polys.append(poly)

    # For ribbed wave canopies, ribs ARE the primary vertical structure (avoid rib x wall clashes)
    if len(rib_profiles) > 0:
        raw_wall_boxes = []
        organic_wall_polys = []

    use_plane_walls = (
        archetype == "manhattan"
        and not is_gantry
        and len(rib_profiles) == 0
        and len(plane_walls) >= 2
    )
    wall_idx = 0
    slat_idx = 0

    if use_plane_walls:
        # Emit exact triangle-normal paired walls directly (zero Poisson dropout!)
        for pw in plane_walls:
            b = pw["boxMm"]
            bw, bd = b[2] - b[0], b[3] - b[1]
            wz_top = int(pw["zTopMm"])
            if is_stepped:
                wz_top = _beam_ceiling_for_box(b, canopy_beams_for_snap, wz_top)
            else:
                wz_top = min(wz_top, int(z_canopy_bot))
            w_pts = _box_points_filter(S, b, floor_h + 60.0, wz_top - 60.0)
            slat_score = _measure_vertical_slat_score(w_pts)
            long_len, thick_len = max(bw, bd), min(bw, bd)
            if slat_score >= 0.42 and long_len >= 900.0 and thick_len <= 350.0 and slat_idx < 3:
                slat_idx += 1
                wall_parts.append({
                    "id": f"slat_screen_{slat_idx}",
                    "role": "slat_screen",
                    "geometry": "slat_array",
                    "boxMm": b,
                    "zBottomMm": int(floor_h),
                    "zTopMm": int(wz_top),
                    "slatCount": int(_clamp(round(long_len / 115.0), 6, 18)),
                    "slatAxis": "x" if bw >= bd else "y",
                })
            elif wall_idx < 8:
                wall_idx += 1
                wall_parts.append({
                    "id": f"wall_{wall_idx}",
                    "role": "wall",
                    "geometry": "box",
                    "boxMm": b,
                    "zBottomMm": int(floor_h),
                    "zTopMm": int(wz_top),
                })

        # Keep freestanding voxel columns only when they don't overlap an already-emitted plane wall
        for wp_col in list(wall_parts):
            pass
        col_overlaps_wall = lambda cbox: any(
            cbox[2] + 40.0 > pw["boxMm"][0]
            and cbox[0] - 40.0 < pw["boxMm"][2]
            and cbox[3] + 40.0 > pw["boxMm"][1]
            and cbox[1] - 40.0 < pw["boxMm"][3]
            for pw in plane_walls
        )
        # Re-filter any voxel columns from wall_parts added earlier (keep only non-overlapping)
        kept_wp = []
        for wp in wall_parts:
            if wp["role"] == "column" and wp.get("boxMm") and col_overlaps_wall(wp["boxMm"]):
                continue
            kept_wp.append(wp)
        wall_parts = kept_wp
    else:
        merged_walls = _header_aware_merge_walls(
            raw_wall_boxes,
            occ,
            z_mm,
            x0_mm,
            y0_mm,
            vox,
            H,
            float(z_canopy_bot),
            max_axis_offset=300.0,
            base_max_gap=520.0,
            portal_max_gap=1950.0,
        )
        for b in merged_walls:
            bw, bd = b[2] - b[0], b[3] - b[1]
            wz_top = _beam_ceiling_for_box(b, canopy_beams_for_snap, int(z_canopy_bot)) if is_stepped else int(z_canopy_bot)
            w_pts = _box_points_filter(S, b, floor_h + 60.0, wz_top - 60.0)
            slat_score = _measure_vertical_slat_score(w_pts)
            long_len, thick_len = max(bw, bd), min(bw, bd)
            if slat_score >= 0.42 and long_len >= 900.0 and thick_len <= 350.0 and slat_idx < 3:
                slat_idx += 1
                wall_parts.append({
                    "id": f"slat_screen_{slat_idx}",
                    "role": "slat_screen",
                    "geometry": "slat_array",
                    "boxMm": b,
                    "zBottomMm": int(floor_h),
                    "zTopMm": int(wz_top),
                    "slatCount": int(_clamp(round(long_len / 115.0), 6, 18)),
                    "slatAxis": "x" if bw >= bd else "y",
                })
            elif wall_idx < 8:
                wall_idx += 1
                wall_parts.append({
                    "id": f"wall_{wall_idx}",
                    "role": "wall",
                    "geometry": "box",
                    "boxMm": b,
                    "zBottomMm": int(floor_h),
                    "zTopMm": int(wz_top),
                })

        for poly in organic_wall_polys[:6]:
            wall_idx += 1
            wall_parts.append({
                "id": f"wall_{wall_idx}",
                "role": "wall",
                "geometry": "polygon",
                "polygonMm": poly,
                "zBottomMm": int(floor_h),
                "zTopMm": int(z_canopy_bot),
            })

    # Build clean XY exclusion mask from Stage 2a walls/slats/columns + narrow Stage 4 low ribs
    used_xy = np.zeros((ny, nx), dtype=np.uint8)
    for wp in wall_parts:
        _mark_wall_xy(used_xy, wp, x0_mm, y0_mm, vox)

    rib_low_xy = np.zeros((ny, nx), dtype=np.uint8)
    for rx_val, prof in rib_profiles:
        c0 = int(np.clip(math.floor((rx_val - 55.0 - x0_mm) / vox), 0, nx - 1))
        c1 = int(np.clip(math.ceil((rx_val + 55.0 - x0_mm) / vox), c0 + 1, nx))
        # Narrow mask strictly around actual floor-touching rib points (z <= 1250 mm)
        for py_r, pz_r in prof:
            if pz_r <= 1250.0:
                ry_i = int(np.clip(round((py_r - y0_mm) / vox), 0, ny - 1))
                rib_low_xy[max(0, ry_i - 1) : min(ny, ry_i + 2), c0:c1] = 1

    used_dil = cv2.dilate(np.maximum(used_xy, rib_low_xy), np.ones((5, 5), dtype=np.uint8)) > 0  # +/- 100 mm

    # Density-gated Z-band counts on raw surface occ (works on C-shaped/open-front shells!)
    jb = (z_mm >= 260.0) & (z_mm <= 1450.0)
    ab_hi = min(float(z_canopy_bot) - 220.0, 3800.0)
    ab = (z_mm >= 1650.0) & (z_mm <= ab_hi) if ab_hi > 1700.0 else np.zeros(nz, dtype=bool)
    j_cnt = occ[jb].sum(axis=0) if jb.any() else np.zeros((ny, nx), dtype=np.int32)
    above_cnt = occ[ab].sum(axis=0) if ab.any() else np.zeros((ny, nx), dtype=np.int32)

    # Stage 2b — Density-gated mid-height partitions & island cores (skip on ribbed wave booths)
    mid_added: List[Dict[str, Any]] = []
    hi_m = min(float(z_canopy_bot) - 250.0, 3800.0)
    if len(rib_profiles) == 0 and hi_m > 1700.0:
        bm = (z_mm >= 1400.0) & (z_mm <= hi_m)
        lm = (z_mm >= 250.0) & (z_mm <= 750.0)
        mf = occ[bm].mean(axis=0) if bm.any() else np.zeros((ny, nx), dtype=np.float32)
        lf = occ[lm].any(axis=0) if lm.any() else np.zeros((ny, nx), dtype=bool)
        mid_m = ((((j_cnt >= 3) & (above_cnt >= 5)) | ((mf >= 0.16) & lf)) & (~used_dil)).astype(np.uint8)
        mid_m = cv2.morphologyEx(mid_m, cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))
        mid_m = cv2.morphologyEx(mid_m, cv2.MORPH_OPEN, np.ones((2, 2), dtype=np.uint8))
        mid_m[used_dil] = 0
        nm, ml, ms, _ = cv2.connectedComponentsWithStats(mid_m)
        mid_cands = [
            (int(ms[cid, cv2.CC_STAT_AREA]), cid)
            for cid in range(1, nm)
            if 0.22 <= (int(ms[cid, cv2.CC_STAT_AREA]) * vox * vox / 1e6) <= 6.0
        ]
        mid_cands.sort(reverse=True)
        z_mid_band = (z_mm >= 1550.0) & (z_mm <= max(1650.0, float(z_canopy_bot) - 180.0))
        z_mid_vals = z_mm[z_mid_band]
        for area_px, cid in mid_cands:
            if len(wall_parts) >= 14 or len(mid_added) >= 4:
                break
            m2 = ml == cid
            x_p, y_p = int(ms[cid, cv2.CC_STAT_LEFT]), int(ms[cid, cv2.CC_STAT_TOP])
            w_p, h_p = int(ms[cid, cv2.CC_STAT_WIDTH]), int(ms[cid, cv2.CC_STAT_HEIGHT])
            wm, dm = w_p * vox, h_p * vox
            rect_fill = float(area_px) / max(1.0, float(w_p * h_p))
            if z_mid_band.any():
                cell_tops = (occ[z_mid_band][:, m2] * z_mid_vals[:, None]).max(axis=0)
                cell_tops = cell_tops[cell_tops > 0]
                raw_zt = float(np.percentile(cell_tops, 92)) if len(cell_tops) else 2600.0
            else:
                raw_zt = 2600.0
            if archetype == "manhattan":
                boxes = _decompose_mask_to_boxes(
                    m2.astype(np.uint8), x0_mm, y0_mm, vox, min_thick_mm=120.0, min_len_mm=550.0, max_boxes=2, min_area_vox=10
                )
                for b in boxes:
                    if len(wall_parts) >= 14:
                        break
                    ceil_z = _beam_ceiling_for_box(b, canopy_beams_for_snap, int(z_canopy_bot)) if is_stepped else int(z_canopy_bot)
                    zt_m = int(round(_clamp(raw_zt, 1550.0, max(1550.0, float(ceil_z) - 2.0))))
                    wall_idx += 1
                    mp = {
                        "id": f"wall_{wall_idx}",
                        "role": "wall",
                        "geometry": "box",
                        "boxMm": b,
                        "zBottomMm": int(floor_h),
                        "zTopMm": zt_m,
                    }
                    wall_parts.append(mp)
                    mid_added.append(mp)
                    _mark_wall_xy(used_xy, mp, x0_mm, y0_mm, vox)
            else:
                zt_m = int(round(_clamp(raw_zt, 1550.0, max(1550.0, float(z_canopy_bot) - 180.0))))
                if rect_fill < 0.72:
                    comp_m = cv2.morphologyEx(m2.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))
                    poly_m = _mask_to_ccw_poly_mm(comp_m, x0_mm, y0_mm, vox, eps_mm=150.0, max_pts=24)
                    if len(poly_m) >= 3:
                        wall_idx += 1
                        mp = {
                            "id": f"wall_{wall_idx}",
                            "role": "wall",
                            "geometry": "polygon",
                            "polygonMm": poly_m,
                            "zBottomMm": int(floor_h),
                            "zTopMm": zt_m,
                        }
                        wall_parts.append(mp)
                        mid_added.append(mp)
                        _mark_wall_xy(used_xy, mp, x0_mm, y0_mm, vox)
                        continue
                bx0, by0 = float(x0_mm + x_p * vox), float(y0_mm + y_p * vox)
                b = [_r1(bx0), _r1(by0), _r1(bx0 + wm), _r1(by0 + dm)]
                wall_idx += 1
                mp = {
                    "id": f"wall_{wall_idx}",
                    "role": "wall",
                    "geometry": "box",
                    "boxMm": b,
                    "zBottomMm": int(floor_h),
                    "zTopMm": zt_m,
                }
                wall_parts.append(mp)
                mid_added.append(mp)
                _mark_wall_xy(used_xy, mp, x0_mm, y0_mm, vox)

    # Re-dilate exclusion mask so Stage 5 low joinery stays >= 100 mm clear of ALL walls/mid-walls/ribs
    if mid_added:
        used_dil = cv2.dilate(np.maximum(used_xy, rib_low_xy), np.ones((5, 5), dtype=np.uint8)) > 0

    # =========================================================================
    # STAGE 3 — OPENINGS (Doors, Arches, Windows via Wall-Plane Slicing)
    # =========================================================================
    openings: List[Dict[str, Any]] = []
    for wp in wall_parts:
        if wp.get("role") != "wall" or wp.get("geometry") != "box":
            continue
        found = _slice_openings_in_wall(S, wp, floor_h, float(wp["zTopMm"]), cell_mm=50.0)
        openings.extend(found)

    # =========================================================================
    # STAGE 5 — ITEMS, JOINERY & LIBRARY FURNITURE (from clean solid residual)
    # =========================================================================
    items: List[Dict[str, Any]] = []
    furniture: List[Dict[str, Any]] = []

    def _near_wall_or_col(box_xy: List[float], max_dist: float = 480.0) -> bool:
        bx0, by0, bx1, by1 = box_xy
        bcx, bcy = 0.5 * (bx0 + bx1), 0.5 * (by0 + by1)
        for wp in wall_parts:
            if wp.get("geometry") == "box" and "boxMm" in wp:
                wx0, wy0, wx1, wy1 = wp["boxMm"]
                dx_w = max(0.0, max(wx0 - bcx, bcx - wx1))
                dy_w = max(0.0, max(wy0 - bcy, bcy - wy1))
                if math.hypot(dx_w, dy_w) <= max_dist:
                    return True
            elif wp.get("geometry") == "polygon" and "polygonMm" in wp:
                pxs = [p[0] for p in wp["polygonMm"]]
                pys = [p[1] for p in wp["polygonMm"]]
                dx_w = max(0.0, max(min(pxs) - bcx, bcx - max(pxs)))
                dy_w = max(0.0, max(min(pys) - bcy, bcy - max(pys)))
                if math.hypot(dx_w, dy_w) <= max_dist:
                    return True
        return False

    # Wall-anchored floating TV enclosures (detected on clean hollow occ outside Stage 2 walls)
    occ_res = occ.copy()
    occ_res[: min(nz, floor_top_zi + 2)] = False
    occ_res[z_mm >= z_canopy_bot - 120.0] = False
    for wp in wall_parts:
        _zero_wall_in_volume(occ_res, wp, x0_mm, y0_mm, vox, z_mm)

    low_band_occ = (z_mm >= floor_h + 130.0) & (z_mm <= 680.0)
    float_band = (z_mm >= 850.0) & (z_mm <= max(950.0, z_canopy_bot - 180.0))
    has_below = occ_res[low_band_occ].any(axis=0) if low_band_occ.any() else np.zeros((ny, nx), dtype=bool)
    float_xy = (
        (occ_res[float_band].any(axis=0) & (~has_below)).astype(np.uint8)
        if float_band.any()
        else np.zeros((ny, nx), dtype=np.uint8)
    )
    float_xy = cv2.morphologyEx(float_xy, cv2.MORPH_OPEN, np.ones((2, 2), dtype=np.uint8))
    nf, fl_lbl, fl_st, _ = cv2.connectedComponentsWithStats(float_xy)
    tv_idx = 0
    for cid in range(1, nf):
        if tv_idx >= 3 or int(fl_st[cid, cv2.CC_STAT_AREA]) < 5:
            continue
        x_p, y_p = int(fl_st[cid, cv2.CC_STAT_LEFT]), int(fl_st[cid, cv2.CC_STAT_TOP])
        w_p, h_p = int(fl_st[cid, cv2.CC_STAT_WIDTH]), int(fl_st[cid, cv2.CC_STAT_HEIGHT])
        wm, dm = w_p * vox, h_p * vox
        if 550.0 <= max(wm, dm) <= 2400.0 and min(wm, dm) <= 440.0:
            tbox = [
                _r1(x0_mm + x_p * vox),
                _r1(y0_mm + y_p * vox),
                _r1(x0_mm + (x_p + w_p) * vox),
                _r1(y0_mm + (y_p + h_p) * vox),
            ]
            if not _near_wall_or_col(tbox, max_dist=480.0):
                continue
            m2 = fl_lbl == cid
            zs_hit = np.where(occ_res[:, m2].any(axis=1) & float_band)[0]
            if len(zs_hit) < 3:
                continue
            zb = _clamp(float(z_mm[zs_hit[0]]), 920.0, max(1000.0, z_canopy_bot - 780.0))
            zt = _clamp(
                float(z_mm[zs_hit[-1]] + vox),
                zb + 580.0,
                min(zb + 1150.0, max(zb + 620.0, z_canopy_bot - 180.0)),
            )
            tv_idx += 1
            items.append({
                "id": f"tv_enclosure_{tv_idx}",
                "role": "tv_enclosure",
                "geometry": "box",
                "boxMm": tbox,
                "zBottomMm": int(round(zb)),
                "zTopMm": int(round(zt)),
            })

    # Density-gated 2.5D low joinery (emit exact plane_counters first!)
    counter_centers: List[Tuple[float, float]] = []
    ctr_idx = 0
    kiosk_idx = 0
    planter_idx = 0

    for pc in plane_counters:
        if ctr_idx >= 5:
            break
        pb = pc["boxMm"]
        # Skip if overlapping a Stage 2 wall footprint heavily
        ba = max(1.0, (pb[2] - pb[0]) * (pb[3] - pb[1]))
        wall_ov = 0.0
        for wp in wall_parts:
            wb = wp.get("boxMm")
            if not wb:
                continue
            ox = max(0.0, min(pb[2], wb[2]) - max(pb[0], wb[0]))
            oy = max(0.0, min(pb[3], wb[3]) - max(pb[1], wb[1]))
            wall_ov = max(wall_ov, (ox * oy) / ba)
        if wall_ov >= 0.45:
            continue
        ctr_idx += 1
        bcx_p, bcy_p = 0.5 * (pb[0] + pb[2]), 0.5 * (pb[1] + pb[3])
        counter_centers.append((bcx_p, bcy_p))
        cp = {
            "id": f"counter_{ctr_idx}",
            "role": "counter",
            "geometry": "box",
            "boxMm": pb,
            "zBottomMm": int(floor_h),
            "zTopMm": int(pc["zTopMm"]),
        }
        items.append(cp)
        _mark_wall_xy(used_xy, cp, x0_mm, y0_mm, vox)
    if ctr_idx > 0:
        used_dil = cv2.dilate(np.maximum(used_xy, rib_low_xy), np.ones((5, 5), dtype=np.uint8)) > 0

    jm = ((j_cnt >= 3) & (above_cnt <= 2) & (~used_dil)).astype(np.uint8)
    jm = cv2.morphologyEx(jm, cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))
    jm = cv2.morphologyEx(jm, cv2.MORPH_OPEN, np.ones((2, 2), dtype=np.uint8))
    jm[used_dil] = 0
    ng, gr_lbl, gr_st, _ = cv2.connectedComponentsWithStats(jm)

    lower_leg_band = (z_mm >= floor_h + 150.0) & (z_mm <= 550.0)
    z_jb_vals = z_mm[jb]

    def _inside_floor(x: float, y: float, margin: float = 250.0) -> bool:
        return (
            fl_bbox[0] + margin <= x <= fl_bbox[2] - margin
            and fl_bbox[1] + margin <= y <= fl_bbox[3] - margin
        )

    def _clip_poly_to_floor(poly: List[List[float]], margin: float = 40.0) -> List[List[float]]:
        return [
            [
                _r1(_clamp(pt[0], fl_bbox[0] + margin, fl_bbox[2] - margin)),
                _r1(_clamp(pt[1], fl_bbox[1] + margin, fl_bbox[3] - margin)),
            ]
            for pt in poly
        ]

    def _add_furniture(slug: str, x: float, y: float, yaw_deg: float = 0.0, scale: float = 1.0) -> None:
        if len(furniture) >= 10:
            return
        fx = _clamp(x, fl_bbox[0] + 250.0, fl_bbox[2] - 250.0)
        fy = _clamp(y, fl_bbox[1] + 250.0, fl_bbox[3] - 250.0)
        if any(math.hypot(fx - it["xMm"], fy - it["yMm"]) < 520.0 for it in furniture):
            return
        furniture.append({
            "id": f"furn_{len(furniture) + 1}",
            "slug": slug,
            "xMm": _r1(fx),
            "yMm": _r1(fy),
            "zMm": int(floor_h),
            "yawDeg": _r1(yaw_deg),
            "scale": round(float(scale), 2),
        })

    candidates = [
        (int(gr_st[cid, cv2.CC_STAT_AREA]), cid)
        for cid in range(1, ng)
        if 0.20 <= (int(gr_st[cid, cv2.CC_STAT_AREA]) * vox * vox / 1e6) <= 4.5
        and (float(gr_st[cid, cv2.CC_STAT_AREA]) / max(1.0, float(gr_st[cid, cv2.CC_STAT_WIDTH] * gr_st[cid, cv2.CC_STAT_HEIGHT]))) >= 0.20
    ]
    candidates.sort(reverse=True)

    for area_px, cid in candidates[:8]:
        x_p, y_p = int(gr_st[cid, cv2.CC_STAT_LEFT]), int(gr_st[cid, cv2.CC_STAT_TOP])
        w_p, h_p = int(gr_st[cid, cv2.CC_STAT_WIDTH]), int(gr_st[cid, cv2.CC_STAT_HEIGHT])
        wm, dm = w_p * vox, h_p * vox
        bx0, by0 = float(x0_mm + x_p * vox), float(y0_mm + y_p * vox)
        bx1, by1 = bx0 + wm, by0 + dm
        bcx, bcy = 0.5 * (bx0 + bx1), 0.5 * (by0 + by1)
        m2 = gr_lbl == cid
        if jb.any():
            cell_tops = (occ[jb][:, m2] * z_jb_vals[:, None]).max(axis=0)
            cell_tops = cell_tops[cell_tops > 0]
            p85_h = float(np.percentile(cell_tops, 85)) if len(cell_tops) else 950.0
        else:
            p85_h = 950.0
        rect_fill = float(area_px) / max(1.0, float(w_p * h_p))
        area_m2 = (area_px * vox * vox) / 1e6

        o_pts = _box_points_filter(S, [bx0, by0, bx1, by1], floor_h, p85_h)
        green_frac = _measure_green_fraction(o_pts)

        # Planter (polygon if organic/curved, box if rectilinear)
        if green_frac >= 0.12 and area_m2 >= 0.20 and planter_idx < 3:
            planter_idx += 1
            box_top = int(round(_clamp(p85_h * 0.52, floor_h + 320.0, floor_h + 680.0)))
            _add_furniture(
                "statement-plant-tropical" if max(wm, dm) >= 750.0 else "statement-planter-black",
                bcx,
                bcy,
                0.0,
                1.0,
            )
            if rect_fill < 0.72:
                comp_m = cv2.morphologyEx(m2.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))
                poly_p = _clip_poly_to_floor(_mask_to_ccw_poly_mm(comp_m, x0_mm, y0_mm, vox, eps_mm=130.0, max_pts=24))
                if len(poly_p) >= 3:
                    items.append({
                        "id": f"planter_{planter_idx}",
                        "role": "planter",
                        "geometry": "polygon",
                        "polygonMm": poly_p,
                        "zBottomMm": int(floor_h),
                        "zTopMm": box_top,
                    })
                    continue
            items.append({
                "id": f"planter_{planter_idx}",
                "role": "planter",
                "geometry": "box",
                "boxMm": [
                    _r1(_clamp(bx0, fl_bbox[0] + 40.0, fl_bbox[2] - 200.0)),
                    _r1(_clamp(by0, fl_bbox[1] + 40.0, fl_bbox[3] - 200.0)),
                    _r1(_clamp(bx1, fl_bbox[0] + 200.0, fl_bbox[2] - 40.0)),
                    _r1(_clamp(by1, fl_bbox[1] + 200.0, fl_bbox[3] - 40.0)),
                ],
                "zBottomMm": int(floor_h),
                "zTopMm": box_top,
            })
            continue

        # Seating / table cluster: open legs under tabletop/seat
        lower_fill = float(solid_occ[lower_leg_band][:, m2].mean()) if lower_leg_band.any() else 1.0
        if lower_fill < 0.24 and p85_h <= 1150.0 and rect_fill < 0.55:
            if max(wm, dm) >= 1100.0 and min(wm, dm) >= 950.0:
                _add_furniture("meeting-table-round", bcx, bcy, 0.0, 0.85)
                for ang_d in (0.0, 120.0, 240.0):
                    ar = math.radians(ang_d)
                    ch_x, ch_y = bcx + math.cos(ar) * 650.0, bcy + math.sin(ar) * 650.0
                    if _inside_floor(ch_x, ch_y, 260.0):
                        _add_furniture("hotel-dining-chair-shell", ch_x, ch_y, ang_d + 180.0, 1.0)
                continue
            elif max(wm, dm) <= 950.0:
                near_ctr = any(math.hypot(bcx - cx, bcy - cy) < 950.0 for cx, cy in counter_centers)
                _add_furniture(
                    "hotel-bar-stool-charcoal" if near_ctr else "hotel-dining-chair-shell",
                    bcx,
                    bcy,
                    0.0,
                    1.0,
                )
                continue

        # Compact standing kiosk
        if 980.0 <= p85_h <= 1450.0 and wm <= 1050.0 and dm <= 900.0 and kiosk_idx < 2:
            kiosk_idx += 1
            items.append({
                "id": f"kiosk_{kiosk_idx}",
                "role": "kiosk",
                "geometry": "box",
                "boxMm": [
                    _r1(bcx - min(340.0, wm * 0.45)),
                    _r1(bcy - min(280.0, dm * 0.45)),
                    _r1(bcx + min(340.0, wm * 0.45)),
                    _r1(bcy + min(280.0, dm * 0.45)),
                ],
                "zBottomMm": int(floor_h),
                "zTopMm": int(round(_clamp(p85_h, 1020.0, 1450.0))),
            })
            continue

        # Reception counter / display pod (polygon when L/U/curved/sculpted)
        if area_m2 >= 0.22 and p85_h >= 600.0 and ctr_idx < 5:
            ctr_idx += 1
            counter_centers.append((bcx, bcy))
            ctr_z_top = int(round(_clamp(p85_h, floor_h + 760.0, floor_h + 1150.0)))
            if rect_fill < 0.74:
                comp_m = cv2.morphologyEx(m2.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))
                poly_c = _clip_poly_to_floor(_mask_to_ccw_poly_mm(comp_m, x0_mm, y0_mm, vox, eps_mm=130.0, max_pts=24))
                if len(poly_c) >= 3:
                    items.append({
                        "id": f"counter_{ctr_idx}",
                        "role": "counter",
                        "geometry": "polygon",
                        "polygonMm": poly_c,
                        "zBottomMm": int(floor_h),
                        "zTopMm": ctr_z_top,
                    })
                    continue
            cw_m, cd_m = _clamp(wm, 550.0, 3200.0), _clamp(dm, 450.0, 1400.0)
            items.append({
                "id": f"counter_{ctr_idx}",
                "role": "counter",
                "geometry": "box",
                "boxMm": [_r1(bcx - cw_m / 2), _r1(bcy - cd_m / 2), _r1(bcx + cw_m / 2), _r1(bcy + cd_m / 2)],
                "zBottomMm": int(floor_h),
                "zTopMm": ctr_z_top,
            })

    return {
        "archetype": archetype,
        "dominantAngleDeg": round(dom_ang, 1),
        "orthoFraction": round(ortho_frac, 3),
        "overallMm": {"W": int(round(W)), "D": int(round(D)), "H": int(round(H))},
        "stages": {
            "slab": slab_stage,
            "walls": wall_parts[:14],
            "openings": openings[:16],
            "overhead": overhead_parts[:12],
            "items": items[:12],
            "furniture": furniture[:10],
        },
    }
