"""
Multi-typology 3D reverse-engineering from a Hunyuan3D 360° metric scaffold
into clean, editable Sculta B-Rep components + commercial library furniture
slots + perspective-rectified flat signage/screen decals.

Handles 5 exhibition booth overhead typologies:
  1. 4-sided hollow truss gantry + 4 corner posts (e.g., AIXAM)
  2. Curved wave canopy + sweeping vertical wooden ribs (e.g., Accent)
  3. Flat outer-perimeter L/U-fascia — zero interior noise beams (e.g., Archelo)
  4. Stepped multi-height Manhattan canopy beams (e.g., FTS 1015)
  5. Organic sculpted roof w/ skylight OR multi-tier suspended rings (e.g., Modon, IP)
"""

from __future__ import annotations

import base64
import math
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np
import trimesh


def _clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, float(val)))


def _r1(val: float) -> float:
    return round(float(val), 1)


def _largest_rect_in_binary(mat: np.ndarray) -> Tuple[int, int, int, int, int]:
    H, W = mat.shape
    heights = np.zeros(W, dtype=np.int32)
    best_area = 0
    best = (0, 0, 0, 0)
    for r in range(H):
        row = mat[r]
        heights = np.where(row > 0, heights + 1, 0)
        stack: List[Tuple[int, int]] = []
        for c in range(W + 1):
            cur_h = int(heights[c]) if c < W else 0
            start = c
            while stack and stack[-1][1] > cur_h:
                sc, sh = stack.pop()
                area = sh * (c - sc)
                if area > best_area:
                    best_area = area
                    best = (r - sh + 1, sc, r + 1, c)
                start = sc
            if not stack or stack[-1][1] < cur_h:
                stack.append((start, cur_h))
    return best_area, best[0], best[1], best[2], best[3]


def _decompose_mask_to_boxes(
    mask_u8: np.ndarray,
    x0_mm: float,
    y0_mm: float,
    vox: float,
    min_thick_mm: float = 120.0,
    min_len_mm: float = 550.0,
    max_boxes: int = 6,
    min_area_vox: int = 4,
) -> List[List[float]]:
    k3 = np.ones((3, 3), dtype=np.uint8)
    k2 = np.ones((2, 2), dtype=np.uint8)
    work = cv2.morphologyEx((mask_u8 > 0).astype(np.uint8), cv2.MORPH_CLOSE, k3)
    work = cv2.morphologyEx(work, cv2.MORPH_OPEN, k2)
    total_px = int(work.sum())
    if total_px < min_area_vox:
        return []

    H, W = work.shape
    boxes: List[List[float]] = []
    for _ in range(max_boxes):
        rem = int(work.sum())
        if rem < min_area_vox or rem < total_px * 0.12:
            break
        area, r0, c0, r1, c1 = _largest_rect_in_binary(work)
        if area < min_area_vox:
            break
        bw = (c1 - c0) * vox
        bh = (r1 - r0) * vox
        if min(bw, bh) < min_thick_mm * 0.65 or max(bw, bh) < min_len_mm * 0.70:
            break
        boxes.append([
            _r1(x0_mm + c0 * vox),
            _r1(y0_mm + r0 * vox),
            _r1(x0_mm + c1 * vox),
            _r1(y0_mm + r1 * vox),
        ])
        work[max(0, r0 - 1):min(H, r1 + 1), max(0, c0 - 1):min(W, c1 + 1)] = 0
    return boxes


def _merge_collinear_walls(
    boxes: List[List[float]],
    max_axis_offset: float = 280.0,
    max_gap: float = 520.0,
) -> List[List[float]]:
    """Merges fragmented collinear X-aligned or Y-aligned wall boxes into continuous walls."""
    cur = [list(b) for b in boxes]
    changed = True
    while changed and len(cur) > 1:
        changed = False
        for i in range(len(cur)):
            for j in range(i + 1, len(cur)):
                a, b = cur[i], cur[j]
                aw, ad = a[2] - a[0], a[3] - a[1]
                bw, bd = b[2] - b[0], b[3] - b[1]
                a_horiz = aw >= ad * 1.3
                b_horiz = bw >= bd * 1.3
                a_vert = ad >= aw * 1.3
                b_vert = bd >= bw * 1.3
                if a_horiz and b_horiz:
                    acy = 0.5 * (a[1] + a[3])
                    bcy = 0.5 * (b[1] + b[3])
                    gap_x = max(0.0, max(a[0], b[0]) - min(a[2], b[2]))
                    if abs(acy - bcy) <= max_axis_offset and gap_x <= max_gap:
                        cy = 0.5 * (acy + bcy)
                        ht = _clamp(0.5 * max(ad, bd), 70.0, 130.0)
                        cur[i] = [_r1(min(a[0], b[0])), _r1(cy - ht), _r1(max(a[2], b[2])), _r1(cy + ht)]
                        cur.pop(j)
                        changed = True
                        break
                elif a_vert and b_vert:
                    acx = 0.5 * (a[0] + a[2])
                    bcx = 0.5 * (b[0] + b[2])
                    gap_y = max(0.0, max(a[1], b[1]) - min(a[3], b[3]))
                    if abs(acx - bcx) <= max_axis_offset and gap_y <= max_gap:
                        cx = 0.5 * (acx + bcx)
                        ht = _clamp(0.5 * max(aw, bw), 70.0, 130.0)
                        cur[i] = [_r1(cx - ht), _r1(min(a[1], b[1])), _r1(cx + ht), _r1(max(a[3], b[3]))]
                        cur.pop(j)
                        changed = True
                        break
            if changed:
                break
    return cur


def _mask_to_ccw_poly_mm(
    mask_u8: np.ndarray,
    x0_mm: float,
    y0_mm: float,
    vox: float,
    eps_mm: float = 180.0,
    max_pts: int = 32,
) -> List[List[float]]:
    cnts, _ = cv2.findContours((mask_u8 > 0).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        return []
    cnt = max(cnts, key=cv2.contourArea)
    eps = max(1.0, eps_mm / max(1.0, vox))
    approx = cv2.approxPolyDP(cnt, eps, True)
    while len(approx) > max_pts and eps < 12.0:
        eps *= 1.35
        approx = cv2.approxPolyDP(cnt, eps, True)
    pts = [[_r1(x0_mm + float(p[0][0]) * vox), _r1(y0_mm + float(p[0][1]) * vox)] for p in approx]
    if len(pts) < 3:
        return []
    area2 = sum(
        pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1]
        for i in range(len(pts))
    )
    if area2 < 0:
        pts.reverse()
    return pts


def _extract_skylight_hole(mask_u8: np.ndarray, x0_mm: float, y0_mm: float, vox: float) -> Optional[Tuple[List[float], float]]:
    bin_m = (mask_u8 > 0).astype(np.uint8)
    cnts, hier = cv2.findContours(bin_m, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if hier is None or len(cnts) == 0:
        return None
    outer_area = max(cv2.contourArea(c) for c in cnts)
    if outer_area < 20:
        return None
    best_hole = None
    best_area = 0.0
    for idx, c in enumerate(cnts):
        if hier[0][idx][3] < 0:
            continue
        a = cv2.contourArea(c)
        if a > best_area and a >= outer_area * 0.06 and a >= 14:
            best_area = a
            best_hole = c
    if best_hole is None:
        return None
    (cx, cy), _ = cv2.minEnclosingCircle(best_hole)
    eff_rad = math.sqrt(best_area / math.pi) * vox
    if eff_rad < 200.0 or eff_rad > 1900.0:
        return None
    return [_r1(x0_mm + cx * vox), _r1(y0_mm + cy * vox)], _r1(eff_rad)


def _snap_neutral_rgb(rgb01: np.ndarray) -> List[float]:
    u8 = np.clip(rgb01 * 255.0, 0, 255).astype(np.uint8).reshape(1, 1, 3)
    hsv = cv2.cvtColor(u8, cv2.COLOR_RGB2HSV)[0, 0]
    sat, val = int(hsv[1]), int(hsv[2])
    if sat < 26 and val > 170:
        v = _clamp((val / 255.0) * 0.98, 0.82, 0.95)
        return [round(v, 3), round(v, 3), round(max(0.05, v - 0.012), 3)]
    if val < 78 and sat < 38:
        v = _clamp((val / 255.0), 0.14, 0.24)
        return [round(v, 3), round(v, 3), round(min(0.96, v + 0.014), 3)]
    return [round(float(_clamp(c, 0.05, 0.96)), 3) for c in rgb01]


def _box_points_filter(S: np.ndarray, box_xy: List[float], z0: float, z1: float) -> np.ndarray:
    x0, y0, x1, y1 = box_xy
    m = (
        (S[:, 0] >= x0 - 40.0)
        & (S[:, 0] <= x1 + 40.0)
        & (S[:, 1] >= y0 - 40.0)
        & (S[:, 1] <= y1 + 40.0)
        & (S[:, 2] >= z0)
        & (S[:, 2] <= z1)
    )
    return S[m]


def _smooth_grid_z(z_grid: np.ndarray, floor_h: float, H: float) -> np.ndarray:
    """Inpaint NaN cells with nearest valid value then gently Gaussian-smooth for crisp Sculta sheet."""
    valid = np.isfinite(z_grid)
    if not valid.any():
        return np.full_like(z_grid, max(floor_h + 2400.0, H * 0.85))
    out = z_grid.copy()
    if not valid.all():
        inv = (~valid).astype(np.uint8)
        _, labels = cv2.distanceTransformWithLabels(inv, cv2.DIST_L2, 3, labelType=cv2.DIST_LABEL_PIXEL)
        vy, vx = np.where(valid)
        vals = z_grid[vy, vx]
        bi = np.where(inv.ravel() > 0)[0]
        nl = np.clip(labels.ravel()[bi] - 1, 0, len(vals) - 1)
        out.ravel()[bi] = vals[nl]
    out = cv2.GaussianBlur(out.astype(np.float32), (3, 3), sigmaX=0.85, sigmaY=0.85)
    return np.clip(out, floor_h + 1800.0, H)


def extract_clean_cad_from_mesh(
    mesh: trimesh.Trimesh,
    crop_rgb: np.ndarray,
    crop_alpha: np.ndarray,
    proj_params: Dict[str, Any],
    overall_mm: Dict[str, Any],
) -> Dict[str, Any]:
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

    pts_g, _ = trimesh.sample.sample_surface(mesh, 100000, seed=42)
    S = np.column_stack([pts_g[:, 0] * 1000.0, -pts_g[:, 2] * 1000.0, pts_g[:, 1] * 1000.0])
    smin = S.min(axis=0)
    smax = S.max(axis=0)
    cx0 = 0.5 * (smin[0] + smax[0])
    cy0 = 0.5 * (smin[1] + smax[1])
    z_shift = smin[2]
    S[:, 0] -= cx0
    S[:, 1] -= cy0
    S[:, 2] -= z_shift

    ext = S.max(axis=0) - S.min(axis=0)
    W = float(max(1600.0, ext[0]))
    D = float(max(1400.0, ext[1]))
    H = float(max(2200.0, ext[2]))

    vox = 60.0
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

    # Projection helper into crop_rgb
    ch, cw = crop_rgb.shape[:2]
    crop_hsv = cv2.cvtColor(crop_rgb, cv2.COLOR_RGB2HSV)
    R_p = np.asarray(proj_params["R"], dtype=np.float32)
    center_p = np.asarray(proj_params["center"], dtype=np.float32)
    span_p = float(proj_params["span"])
    d_cam = float(proj_params["d_cam"])
    rx0 = float(proj_params["rx0"])
    rx1 = float(proj_params["rx1"])
    ry0 = float(proj_params["ry0"])
    ry1 = float(proj_params["ry1"])
    dx_p = max(1e-5, rx1 - rx0)
    dy_p = max(1e-5, ry1 - ry0)

    def _project_uv(pts_sculta: np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        gx = (pts_sculta[:, 0] + cx0) / 1000.0
        gy = (pts_sculta[:, 2] + z_shift) / 1000.0
        gz = -(pts_sculta[:, 1] + cy0) / 1000.0
        G = np.column_stack([gx, gy, gz]).astype(np.float32)
        Vr = (G - center_p[None, :]) @ R_p.T
        zc = np.maximum(0.4 * span_p, d_cam - Vr[:, 2])
        u01 = (Vr[:, 0] / zc - rx0) / dx_p
        v01 = (Vr[:, 1] / zc - ry0) / dy_p
        return u01, v01, Vr

    def _sample_clean_rgb(
        pts_sculta: np.ndarray,
        default_rgb: List[float],
        filter_screen_tint: bool = False,
    ) -> List[float]:
        if len(pts_sculta) < 12:
            return default_rgb
        if len(pts_sculta) > 6000:
            pts_sculta = pts_sculta[:: max(1, len(pts_sculta) // 6000)]
        u01, v01, _ = _project_uv(pts_sculta)
        valid_uv = (u01 >= 0.01) & (u01 <= 0.99) & (v01 >= 0.01) & (v01 <= 0.99)
        if valid_uv.sum() < 8:
            return default_rgb
        u_ok, v_ok = u01[valid_uv], v01[valid_uv]
        tx = np.clip((u_ok * (cw - 1)).astype(np.int32), 0, cw - 1)
        ty = np.clip(((1.0 - v_ok) * (ch - 1)).astype(np.int32), 0, ch - 1)
        alpha_ok = crop_alpha[ty, tx] > 140
        h_val = crop_hsv[ty, tx, 0]
        s_val = crop_hsv[ty, tx, 1]
        in_top_corner = (v_ok > 0.85) & ((u_ok < 0.36) | (u_ok > 0.68))
        is_wm_green = in_top_corner & (s_val > 80) & (h_val >= 32) & (h_val <= 90)
        keep = alpha_ok & (~is_wm_green)
        if filter_screen_tint and keep.sum() >= 20:
            # Exclude high-saturation blue/violet TV screen bleed when >= 40% of wall is neutral
            non_sat = keep & (s_val < 52)
            if non_sat.sum() >= keep.sum() * 0.40:
                keep = non_sat
        if keep.sum() < 8:
            return default_rgb
        cols = crop_rgb[ty[keep], tx[keep]].astype(np.float32) / 255.0
        luma = 0.299 * cols[:, 0] + 0.587 * cols[:, 1] + 0.114 * cols[:, 2]
        lo, hi = np.percentile(luma, [25, 75])
        band = cols[(luma >= lo) & (luma <= hi)]
        if len(band) < 4:
            band = cols
        return _snap_neutral_rgb(np.median(band, axis=0))

    def _measure_green_fraction(pts_sculta: np.ndarray) -> float:
        if len(pts_sculta) < 16:
            return 0.0
        if len(pts_sculta) > 3000:
            pts_sculta = pts_sculta[:: max(1, len(pts_sculta) // 3000)]
        u01, v01, _ = _project_uv(pts_sculta)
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
        u01, v01, _ = _project_uv(pts_sculta)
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
        mid = patch[int(patch.shape[0] * 0.25):int(patch.shape[0] * 0.75), :].mean(axis=0)
        mid = mid - float(mid.mean())
        crossings = int(np.sum((mid[:-1] * mid[1:]) < 0))
        if ratio >= 1.55 and float(mid.std()) >= 12.0 and crossings >= 6:
            return min(1.0, (ratio - 1.0) * 0.6 + crossings / 40.0)
        return 0.0

    # ---- 1. Floor ----
    floor_h = 90.0
    fl_mask = occ[z_mm <= 200.0].any(axis=0).astype(np.uint8)
    fl_mask = cv2.morphologyEx(fl_mask, cv2.MORPH_CLOSE, np.ones((5, 5), dtype=np.uint8))
    fl_top_rgb = _sample_clean_rgb(S[S[:, 2] <= 140.0], [0.76, 0.70, 0.60])
    fl_luma = 0.299 * fl_top_rgb[0] + 0.587 * fl_top_rgb[1] + 0.114 * fl_top_rgb[2]
    fl_skirt_rgb = [0.92, 0.91, 0.89] if fl_luma >= 0.45 else [0.18, 0.19, 0.21]

    ys_f, xs_f = np.where(fl_mask > 0)
    fl_poly: List[List[float]] = []
    if len(xs_f) >= 8:
        fx0, fx1 = float(x0_mm + xs_f.min() * vox), float(x0_mm + (xs_f.max() + 1) * vox)
        fy0, fy1 = float(y0_mm + ys_f.min() * vox), float(y0_mm + (ys_f.max() + 1) * vox)
        rect_fill = float(len(xs_f)) / max(1.0, float((xs_f.max() - xs_f.min() + 1) * (ys_f.max() - ys_f.min() + 1)))
        if archetype == "manhattan" and rect_fill >= 0.72:
            fl_poly = [[_r1(fx0), _r1(fy0)], [_r1(fx1), _r1(fy0)], [_r1(fx1), _r1(fy1)], [_r1(fx0), _r1(fy1)]]
        else:
            fl_poly = _mask_to_ccw_poly_mm(fl_mask, x0_mm, y0_mm, vox, eps_mm=220.0, max_pts=24)
    if len(fl_poly) < 3:
        fl_poly = [[_r1(-W / 2), _r1(-D / 2)], [_r1(W / 2), _r1(-D / 2)], [_r1(W / 2), _r1(D / 2)], [_r1(-W / 2), _r1(D / 2)]]
    fl_xs = [p[0] for p in fl_poly]
    fl_ys = [p[1] for p in fl_poly]
    fl_bbox = [min(fl_xs), min(fl_ys), max(fl_xs), max(fl_ys)]

    # ---- 2. Roof Height Variation & Perimeter Strip Classifier ----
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
    st_front = float(g_top[:8, :].any(axis=0).mean())    # -Y (front)
    st_back = float(g_top[-8:, :].any(axis=0).mean())    # +Y (back)
    st_left = float(g_top[:, :8].any(axis=1).mean())     # -X (left)
    st_right = float(g_top[:, -8:].any(axis=1).mean())   # +X (right)
    ctr_fill = float(g_top[10:-10, 10:-10].mean())

    parts: List[Dict[str, Any]] = []
    furniture: List[Dict[str, Any]] = []
    canopy_beams_for_snap: List[Tuple[List[float], int]] = []
    z_canopy_bot = round(H - _clamp(0.14 * H, 320.0, 560.0))
    ovh_rgb = _sample_clean_rgb(S[S[:, 2] >= z_canopy_bot - 40.0], [0.20, 0.21, 0.23])
    is_gantry = False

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
        g_rgb = _sample_clean_rgb(S[S[:, 2] >= z_g_bot - 40.0], [0.20, 0.22, 0.25])
        g_beams = [
            [gx0, gy1 - bw, gx1, gy1],       # back
            [gx0, gy0, gx1, gy0 + bw],       # front
            [gx0, gy0 + bw, gx0 + bw, gy1 - bw],  # left
            [gx1 - bw, gy0 + bw, gx1, gy1 - bw],  # right
        ]
        for bi, b in enumerate(g_beams):
            parts.append({
                "id": f"canopy_{bi + 1}",
                "role": "canopy",
                "geometry": "box",
                "boxMm": [_r1(v) for v in b],
                "zBottomMm": int(z_g_bot),
                "zTopMm": int(z_g_top),
                "colorRgb": g_rgb,
            })
            canopy_beams_for_snap.append(([_r1(v) for v in b], int(z_g_bot)))
        # 4 crisp corner steel posts flush under gantry
        posts = [
            [gx0, gy0, gx0 + bw, gy0 + bw],
            [gx1 - bw, gy0, gx1, gy0 + bw],
            [gx1 - bw, gy1 - bw, gx1, gy1],
            [gx0, gy1 - bw, gx0 + bw, gy1],
        ]
        for pi, pb in enumerate(posts):
            parts.append({
                "id": f"col_{pi + 1}",
                "role": "column",
                "geometry": "box",
                "boxMm": [_r1(v) for v in pb],
                "zBottomMm": int(floor_h),
                "zTopMm": int(z_g_bot),
                "colorRgb": g_rgb,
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
        parts.append({
            "id": "wave_canopy_1",
            "role": "wave_canopy",
            "geometry": "wave_sheet",
            "grid3d": grid3d,
            "thicknessMm": 92,
            "zBottomMm": int(z_canopy_bot),
            "zTopMm": int(round(H)),
            "colorRgb": _sample_clean_rgb(w_pts, [0.90, 0.89, 0.86]),
        })
        # Extract 7 sweeping wooden ribs beneath the canopy
        rib_xs = np.linspace(wx0 + 0.12 * (wx1 - wx0), wx1 - 0.12 * (wx1 - wx0), 7)
        rib_rgb = _sample_clean_rgb(S[(S[:, 2] >= floor_h + 200) & (S[:, 2] <= z_canopy_bot)], [0.72, 0.58, 0.42])
        rib_idx = 0
        for rx_val in rib_xs:
            # Interpolate max sheet bottom z along this X slice
            col_i = int(np.clip(round((rx_val - wx0) / max(1.0, wx1 - wx0) * (G_N - 1)), 0, G_N - 1))
            max_rib_z = float(z_smooth[:, col_i].min()) - 76.0
            if max_rib_z < floor_h + 900.0:
                continue
            sl = S[(np.abs(S[:, 0] - rx_val) <= 140.0) & (S[:, 2] >= floor_h) & (S[:, 2] <= max_rib_z)]
            if len(sl) < 40:
                continue
            ny_r, nz_r = 36, 36
            y_lo, y_hi = wy0, wy1
            ry_i = np.clip(((sl[:, 1] - y_lo) / max(1.0, y_hi - y_lo) * (ny_r - 1)).astype(np.int32), 0, ny_r - 1)
            rz_i = np.clip(((sl[:, 2] - floor_h) / max(1.0, max_rib_z - floor_h) * (nz_r - 1)).astype(np.int32), 0, nz_r - 1)
            rmask = np.zeros((nz_r, ny_r), dtype=np.uint8)
            rmask[rz_i, ry_i] = 255
            rmask = cv2.morphologyEx(rmask, cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))
            cnts, _ = cv2.findContours(rmask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            if not cnts:
                continue
            cnt = max(cnts, key=cv2.contourArea)
            if cv2.contourArea(cnt) < 28:
                continue
            approx = cv2.approxPolyDP(cnt, 1.4, True)
            if len(approx) < 4:
                continue
            prof: List[List[float]] = []
            for pt in approx[:18]:
                yv_p = y_lo + (float(pt[0][0]) / (ny_r - 1)) * (y_hi - y_lo)
                zv_p = (float(pt[0][1]) / (nz_r - 1)) * (max_rib_z - floor_h)
                prof.append([_r1(yv_p), _r1(max(0.0, zv_p))])
            rib_idx += 1
            parts.append({
                "id": f"swept_rib_{rib_idx}",
                "role": "swept_rib",
                "geometry": "rib_profile",
                "xMm": _r1(rx_val),
                "thicknessMm": 64,
                "profileYZ": prof,
                "zBottomMm": int(floor_h),
                "zTopMm": int(round(max_rib_z)),
                "colorRgb": rib_rgb,
            })

    # Case 3: Flat Outer-Perimeter L/U-Fascia (Archelo — zero floating interior beams!)
    elif archetype == "manhattan" and roof_ptp < 260.0 and ctr_fill < 0.50:
        # Scan top-down to find crisp fascia underside
        z_frac = occ.mean(axis=(1, 2))
        peak_z_idx = int(np.argmax(z_frac[z_mm >= 0.72 * H])) + int(np.searchsorted(z_mm, 0.72 * H))
        peak_frac = max(0.04, float(z_frac[min(peak_z_idx, nz - 1)]))
        z_bot_found = H - 440.0
        for zi in range(min(nz - 1, peak_z_idx), -1, -1):
            if z_mm[zi] < 0.72 * H:
                break
            if z_frac[zi] < peak_frac * 0.45:
                z_bot_found = float(z_mm[zi + 1])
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
            # Measure strip occupancy & inward thickness along each outer edge
            c_min, c_max = int(ox_i.min()), int(ox_i.max()) + 1
            r_min, r_max = int(oy_i.min()), int(oy_i.max()) + 1
            edge_specs = [
                ("back", st_back, ovh_xy[max(0, r_max - 8):r_max, c_min:c_max]),
                ("front", st_front, ovh_xy[r_min:min(ny, r_min + 8), c_min:c_max]),
                ("left", st_left, ovh_xy[r_min:r_max, c_min:min(nx, c_min + 8)]),
                ("right", st_right, ovh_xy[r_min:r_max, max(0, c_max - 8):c_max]),
            ]
            f_idx = 0
            for edge_name, strip_occ, sub in edge_specs:
                if strip_occ < 0.58 or sub.size == 0:
                    continue
                if edge_name in ("back", "front"):
                    row_occ = sub.mean(axis=1)
                    thick_vox = max(5, int(np.sum(row_occ >= 0.35)))
                    thick_mm = _clamp(thick_vox * vox, 320.0, 780.0)
                    b = [ox0, oy1 - thick_mm, ox1, oy1] if edge_name == "back" else [ox0, oy0, ox1, oy0 + thick_mm]
                else:
                    col_occ = sub.mean(axis=0)
                    thick_vox = max(5, int(np.sum(col_occ >= 0.35)))
                    thick_mm = _clamp(thick_vox * vox, 320.0, 780.0)
                    b = [ox0, oy0, ox0 + thick_mm, oy1] if edge_name == "left" else [ox1 - thick_mm, oy0, ox1, oy1]
                f_idx += 1
                b_pts = _box_points_filter(S, b, z_canopy_bot - 40.0, z_canopy_top + 40.0)
                parts.append({
                    "id": f"canopy_{f_idx}",
                    "role": "canopy",
                    "geometry": "box",
                    "boxMm": [_r1(v) for v in b],
                    "zBottomMm": int(z_canopy_bot),
                    "zTopMm": int(z_canopy_top),
                    "colorRgb": _sample_clean_rgb(b_pts, ovh_rgb),
                })
                canopy_beams_for_snap.append(([_r1(v) for v in b], int(z_canopy_bot)))

    # Case 4: Stepped Multi-Height Manhattan Canopy (FTS 1015)
    elif archetype == "manhattan":
        ovh_xy = occ[z_mm >= 0.60 * H].any(axis=0).astype(np.uint8)
        beams = _decompose_mask_to_boxes(
            ovh_xy, x0_mm, y0_mm, vox, min_thick_mm=200.0, min_len_mm=900.0, max_boxes=3, min_area_vox=8
        )
        min_cb = round(H - 520.0)
        for bi, b in enumerate(beams):
            b_pts = _box_points_filter(S, b, 0.56 * H, H)
            if len(b_pts) < 20:
                continue
            zt_i = round(_clamp(float(np.percentile(b_pts[:, 2], 95)), 0.66 * H, H))
            zb_i = round(max(0.58 * H, zt_i - 540.0, float(np.percentile(b_pts[:, 2], 15))))
            if zt_i - zb_i < 240:
                zb_i = zt_i - 320
            min_cb = min(min_cb, zb_i)
            parts.append({
                "id": f"canopy_{bi + 1}",
                "role": "canopy",
                "geometry": "box",
                "boxMm": b,
                "zBottomMm": int(zb_i),
                "zTopMm": int(zt_i),
                "colorRgb": _sample_clean_rgb(b_pts, ovh_rgb),
            })
            canopy_beams_for_snap.append((b, int(zb_i)))
        z_canopy_bot = int(min_cb)

    # Case 5: Organic (Multi-Tier Rings like IP OR Sculpted Roof w/ Skylight like Modon)
    else:
        if ctr_fill >= 0.45 and max(st_back, st_front) < 0.40:
            # Subcase 5a: Multi-tier concentric suspended rings (IP)
            ring_bands = [(0.76 * H, H), (0.56 * H, 0.74 * H)]
            ring_idx = 0
            last_zbot = H + 200.0
            for zlo, zhi in ring_bands:
                rm = occ[(z_mm >= zlo) & (z_mm <= zhi)].any(axis=0).astype(np.uint8)
                rm = cv2.morphologyEx(rm, cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))
                ry_i, rx_i = np.where(rm > 0)
                if len(rx_i) < 18:
                    continue
                ox0, ox1 = float(x0_mm + rx_i.min() * vox), float(x0_mm + (rx_i.max() + 1) * vox)
                oy0, oy1 = float(y0_mm + ry_i.min() * vox), float(y0_mm + (ry_i.max() + 1) * vox)
                outer_r = _clamp(0.25 * ((ox1 - ox0) + (oy1 - oy0)), 520.0, 4000.0)
                hole = _extract_skylight_hole(rm, x0_mm, y0_mm, vox)
                thick = _clamp(outer_r - (hole[1] if hole else outer_r * 0.84), 90.0, 260.0)
                r_pts = S[(S[:, 2] >= zlo) & (S[:, 2] <= zhi)]
                zt_r = round(min(zhi, last_zbot - 60.0))
                zb_r = round(max(zlo, zt_r - _clamp(0.11 * H, 280.0, 620.0)))
                if zt_r - zb_r < 220:
                    continue
                last_zbot = float(zb_r)
                ring_idx += 1
                parts.append({
                    "id": f"ring_{ring_idx}",
                    "role": "ring",
                    "geometry": "ring",
                    "cxMm": _r1(0.5 * (ox0 + ox1)),
                    "cyMm": _r1(0.5 * (oy0 + oy1)),
                    "outerRadiusMm": _r1(outer_r),
                    "thicknessMm": _r1(thick),
                    "zBottomMm": int(zb_r),
                    "zTopMm": int(zt_r),
                    "colorRgb": _sample_clean_rgb(r_pts, [0.16, 0.17, 0.19]),
                })
                if ring_idx == 1:
                    z_canopy_bot = int(zb_r)
        else:
            # Subcase 5b: Sculpted organic roof w/ skylight (Modon)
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
                    "colorRgb": _sample_clean_rgb(S[S[:, 2] >= 0.72 * H], [0.76, 0.68, 0.56]),
                }
                hole = _extract_skylight_hole(ovh_xy, x0_mm, y0_mm, vox)
                if hole is not None:
                    entry["cutoutCenterMm"] = hole[0]
                    entry["cutoutRadiusMm"] = hole[1]
                parts.append(entry)

    # ---- 3. Full-Height Walls (Collinear-Merged!), Slat Screens & Columns ----
    mid_z_mask = (z_mm >= max(floor_h + 120.0, 0.18 * H)) & (z_mm <= min(z_canopy_bot - 80.0, 0.76 * H))
    vert_frac = occ[mid_z_mask].mean(axis=0) if mid_z_mask.sum() >= 3 else occ.mean(axis=0)
    struct_xy = cv2.morphologyEx((vert_frac >= 0.44).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((2, 2), dtype=np.uint8))

    nc, cl, cs, _ = cv2.connectedComponentsWithStats(struct_xy)
    col_centers: List[Tuple[float, float]] = []
    raw_wall_boxes: List[List[float]] = []
    organic_wall_polys: List[Tuple[List[List[float]], List[float]]] = []
    col_idx = sum(1 for p in parts if p["role"] == "column")

    for cid in range(1, nc):
        area_px = int(cs[cid, cv2.CC_STAT_AREA])
        if area_px < 2:
            continue
        x_p, y_p = int(cs[cid, cv2.CC_STAT_LEFT]), int(cs[cid, cv2.CC_STAT_TOP])
        w_p, h_p = int(cs[cid, cv2.CC_STAT_WIDTH]), int(cs[cid, cv2.CC_STAT_HEIGHT])
        wm, dm = w_p * vox, h_p * vox
        wx0, wy0 = float(x0_mm + x_p * vox), float(y0_mm + y_p * vox)
        wx1, wy1 = wx0 + wm, wy0 + dm

        if max(wm, dm) <= 480.0:
            if is_gantry or col_idx >= 8:
                continue
            ccx, ccy = 0.5 * (wx0 + wx1), 0.5 * (wy0 + wy1)
            if any(math.hypot(ccx - px, ccy - py) < 260.0 for px, py in col_centers):
                continue
            # Snap column beneath nearest canopy beam if within 420 mm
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
            c_box = [_r1(ccx - hw), _r1(ccy - hd), _r1(ccx + hw), _r1(ccy + hd)]
            c_pts = _box_points_filter(S, c_box, floor_h, col_z_top)
            parts.append({
                "id": f"col_{col_idx}",
                "role": "column",
                "geometry": "box",
                "boxMm": c_box,
                "zBottomMm": int(floor_h),
                "zTopMm": int(col_z_top),
                "colorRgb": _sample_clean_rgb(c_pts, [0.18, 0.19, 0.21]),
            })
        else:
            comp_mask = (cl == cid).astype(np.uint8)
            if archetype == "manhattan":
                boxes = _decompose_mask_to_boxes(
                    comp_mask, x0_mm, y0_mm, vox, min_thick_mm=120.0, min_len_mm=550.0, max_boxes=6, min_area_vox=3
                )
                for b in boxes:
                    bx0, by0, bx1, by1 = b
                    bw, bd = bx1 - bx0, by1 - by0
                    if min(bw, bd) > 260.0 and max(bw, bd) / max(1.0, min(bw, bd)) >= 2.2:
                        if bw <= bd:
                            cx = 0.5 * (bx0 + bx1)
                            b = [_r1(cx - 110.0), by0, _r1(cx + 110.0), by1]
                        else:
                            cy = 0.5 * (by0 + by1)
                            b = [bx0, _r1(cy - 110.0), bx1, _r1(cy + 110.0)]
                    raw_wall_boxes.append(b)
            else:
                poly = _mask_to_ccw_poly_mm(comp_mask, x0_mm, y0_mm, vox, eps_mm=180.0, max_pts=28)
                if len(poly) >= 3:
                    w_pts = _box_points_filter(S, [wx0, wy0, wx1, wy1], floor_h + 60.0, z_canopy_bot - 60.0)
                    organic_wall_polys.append((poly, _sample_clean_rgb(w_pts, [0.78, 0.72, 0.64], filter_screen_tint=True)))

    # Merge collinear wall segments into single continuous clean walls!
    merged_walls = _merge_collinear_walls(raw_wall_boxes, max_axis_offset=280.0, max_gap=520.0)
    wall_idx = 0
    slat_idx = 0
    for b in merged_walls:
        bw, bd = b[2] - b[0], b[3] - b[1]
        w_pts = _box_points_filter(S, b, floor_h + 60.0, z_canopy_bot - 60.0)
        w_rgb = _sample_clean_rgb(w_pts, [0.88, 0.87, 0.85], filter_screen_tint=True)
        slat_score = _measure_vertical_slat_score(w_pts)
        long_len, thick_len = max(bw, bd), min(bw, bd)
        if slat_score >= 0.45 and long_len >= 900.0 and thick_len <= 320.0 and slat_idx < 3:
            slat_idx += 1
            parts.append({
                "id": f"slat_screen_{slat_idx}",
                "role": "slat_screen",
                "geometry": "slat_array",
                "boxMm": b,
                "zBottomMm": int(floor_h),
                "zTopMm": int(z_canopy_bot),
                "colorRgb": w_rgb,
                "slatCount": int(_clamp(round(long_len / 115.0), 6, 18)),
                "slatAxis": "x" if bw >= bd else "y",
            })
        elif wall_idx < 8:
            wall_idx += 1
            parts.append({
                "id": f"wall_{wall_idx}",
                "role": "wall",
                "geometry": "box",
                "boxMm": b,
                "zBottomMm": int(floor_h),
                "zTopMm": int(z_canopy_bot),
                "colorRgb": w_rgb,
            })

    for poly, w_rgb in organic_wall_polys[:6]:
        wall_idx += 1
        parts.append({
            "id": f"wall_{wall_idx}",
            "role": "wall",
            "geometry": "polygon",
            "polygonMm": poly,
            "zBottomMm": int(floor_h),
            "zTopMm": int(z_canopy_bot),
            "colorRgb": w_rgb,
        })

    # ---- 4. Mid-Height Millwork, TVs, Planters, Kiosks & Library Furniture ----
    struct_dil = cv2.dilate(struct_xy, np.ones((3, 3), dtype=np.uint8)) > 0
    rem = occ.copy()
    rem[z_mm < 220.0] = False
    rem[z_mm >= z_canopy_bot - 60.0] = False
    rem[:, struct_dil] = False

    low_band = (z_mm >= 220.0) & (z_mm <= 680.0)
    float_band = (z_mm >= 850.0) & (z_mm <= max(950.0, z_canopy_bot - 120.0))
    has_below = rem[low_band].any(axis=0) if low_band.any() else np.zeros((ny, nx), dtype=bool)
    float_xy = (rem[float_band].any(axis=0) & (~has_below)).astype(np.uint8) if float_band.any() else np.zeros((ny, nx), dtype=np.uint8)
    float_xy = cv2.morphologyEx(float_xy, cv2.MORPH_OPEN, np.ones((2, 2), dtype=np.uint8))
    nf, fl_lbl, fl_st, _ = cv2.connectedComponentsWithStats(float_xy)
    tv_idx = 0
    for cid in range(1, nf):
        if tv_idx >= 3 or int(fl_st[cid, cv2.CC_STAT_AREA]) < 4:
            continue
        x_p, y_p = int(fl_st[cid, cv2.CC_STAT_LEFT]), int(fl_st[cid, cv2.CC_STAT_TOP])
        w_p, h_p = int(fl_st[cid, cv2.CC_STAT_WIDTH]), int(fl_st[cid, cv2.CC_STAT_HEIGHT])
        wm, dm = w_p * vox, h_p * vox
        if 550.0 <= max(wm, dm) <= 2600.0 and min(wm, dm) <= 480.0:
            m2 = (fl_lbl == cid)
            zs_hit = np.where(rem[:, m2].any(axis=1) & float_band)[0]
            if len(zs_hit) < 3:
                continue
            zb = _clamp(float(z_mm[zs_hit[0]]), 900.0, max(960.0, z_canopy_bot - 650.0))
            zt = _clamp(float(z_mm[zs_hit[-1]] + vox), zb + 520.0, max(zb + 540.0, z_canopy_bot - 120.0))
            tbox = [
                _r1(x0_mm + x_p * vox),
                _r1(y0_mm + y_p * vox),
                _r1(x0_mm + (x_p + w_p) * vox),
                _r1(y0_mm + (y_p + h_p) * vox),
            ]
            t_pts = _box_points_filter(S, tbox, zb, zt)
            tv_idx += 1
            parts.append({
                "id": f"tv_enclosure_{tv_idx}",
                "role": "tv_enclosure",
                "geometry": "box",
                "boxMm": tbox,
                "zBottomMm": int(round(zb)),
                "zTopMm": int(round(zt)),
                "colorRgb": _sample_clean_rgb(t_pts, [0.74, 0.64, 0.50]),
                "accentColorRgb": [0.09, 0.16, 0.28],
            })

    ground_mask = rem[low_band].any(axis=0).astype(np.uint8) if low_band.any() else np.zeros((ny, nx), dtype=np.uint8)
    ground_mask = cv2.morphologyEx(ground_mask, cv2.MORPH_OPEN, np.ones((2, 2), dtype=np.uint8))
    ng, gr_lbl, gr_st, _ = cv2.connectedComponentsWithStats(ground_mask)

    counter_centers: List[Tuple[float, float]] = []
    ctr_idx = 0
    kiosk_idx = 0
    planter_idx = 0

    def _inside_floor(x: float, y: float, margin: float = 250.0) -> bool:
        return (
            fl_bbox[0] + margin <= x <= fl_bbox[2] - margin
            and fl_bbox[1] + margin <= y <= fl_bbox[3] - margin
        )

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
        if int(gr_st[cid, cv2.CC_STAT_AREA]) * vox * vox >= 120000.0
    ]
    candidates.sort(reverse=True)

    for area_px, cid in candidates:
        x_p, y_p = int(gr_st[cid, cv2.CC_STAT_LEFT]), int(gr_st[cid, cv2.CC_STAT_TOP])
        w_p, h_p = int(gr_st[cid, cv2.CC_STAT_WIDTH]), int(gr_st[cid, cv2.CC_STAT_HEIGHT])
        wm, dm = w_p * vox, h_p * vox
        bx0, by0 = float(x0_mm + x_p * vox), float(y0_mm + y_p * vox)
        bx1, by1 = bx0 + wm, by0 + dm
        bcx, bcy = 0.5 * (bx0 + bx1), 0.5 * (by0 + by1)
        m2 = (gr_lbl == cid)
        zs_hit = np.where(rem[:, m2].any(axis=1))[0]
        if len(zs_hit) == 0:
            continue
        zt = float(z_mm[zs_hit[-1]] + vox)
        if zt < 420.0 or zt > z_canopy_bot + 100.0:
            continue
        bbox_vox = max(1, w_p * h_p * max(1, int(zs_hit[-1] - zs_hit[0] + 1)))
        vol_fill = int(rem[zs_hit[0]:zs_hit[-1] + 1, m2].sum()) / float(bbox_vox)
        area_m2 = (area_px * vox * vox) / 1e6

        o_pts = _box_points_filter(S, [bx0, by0, bx1, by1], floor_h, zt)
        green_frac = _measure_green_fraction(o_pts)
        rgb = _sample_clean_rgb(o_pts, [0.22, 0.23, 0.25])

        if 400.0 <= zt <= 1550.0 and green_frac >= 0.14 and area_m2 >= 0.25 and planter_idx < 3:
            planter_idx += 1
            box_top = int(round(_clamp(zt * 0.45, floor_h + 320.0, floor_h + 620.0)))
            low_pts = _box_points_filter(S, [bx0, by0, bx1, by1], floor_h, box_top)
            parts.append({
                "id": f"planter_{planter_idx}",
                "role": "planter",
                "geometry": "box",
                "boxMm": [_r1(bx0), _r1(by0), _r1(bx1), _r1(by1)],
                "zBottomMm": int(floor_h),
                "zTopMm": box_top,
                "colorRgb": _sample_clean_rgb(low_pts, [0.90, 0.90, 0.88]),
                "accentColorRgb": [0.28, 0.42, 0.24],
            })
            _add_furniture("statement-plant-tropical" if max(wm, dm) >= 750.0 else "statement-planter-black", bcx, bcy, 0.0, 1.0)
            continue

        if 600.0 <= zt <= 1350.0 and vol_fill < 0.22:
            if max(wm, dm) >= 1200.0 and min(wm, dm) >= 1000.0:
                _add_furniture("meeting-table-round", bcx, bcy, 0.0, 0.85)
                for ang_d in (0.0, 120.0, 240.0):
                    ar = math.radians(ang_d)
                    ch_x, ch_y = bcx + math.cos(ar) * 650.0, bcy + math.sin(ar) * 650.0
                    if _inside_floor(ch_x, ch_y, 260.0):
                        _add_furniture("hotel-dining-chair-shell", ch_x, ch_y, ang_d + 180.0, 1.0)
                continue
            elif max(wm, dm) <= 950.0:
                near_ctr = any(math.hypot(bcx - cx, bcy - cy) < 950.0 for cx, cy in counter_centers)
                _add_furniture("hotel-bar-stool-charcoal" if near_ctr else "hotel-dining-chair-shell", bcx, bcy, 0.0, 1.0)
                continue

        if 950.0 <= zt <= 1650.0 and wm <= 1150.0 and dm <= 950.0 and kiosk_idx < 2:
            kiosk_idx += 1
            parts.append({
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
                "zTopMm": int(round(_clamp(zt, 1020.0, 1450.0))),
                "colorRgb": rgb,
                "accentColorRgb": [0.10, 0.16, 0.28],
            })
            continue

        if 700.0 <= zt <= 1500.0 and area_m2 >= 0.35 and ctr_idx < 4:
            ctr_idx += 1
            counter_centers.append((bcx, bcy))
            cw_m, cd_m = _clamp(wm, 550.0, 3200.0), _clamp(dm, 450.0, 1400.0)
            parts.append({
                "id": f"counter_{ctr_idx}",
                "role": "counter",
                "geometry": "box",
                "boxMm": [_r1(bcx - cw_m / 2), _r1(bcy - cd_m / 2), _r1(bcx + cw_m / 2), _r1(bcy + cd_m / 2)],
                "zBottomMm": int(floor_h),
                "zTopMm": int(round(_clamp(zt, floor_h + 760.0, floor_h + 1150.0))),
                "colorRgb": rgb,
                "accentColorRgb": [0.84, 0.78, 0.68],
            })

    # ---- 5. Perspective-Rectified Flat Signage & Screen Decals ----
    decals: List[Dict[str, Any]] = []
    decal_sizes = {
        "canopy": (512, 160),
        "tv_enclosure": (384, 240),
        "kiosk": (384, 240),
        "counter": (384, 192),
    }

    def _sculta_pts_to_px(pts3: List[List[float]]) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        arr = np.asarray(pts3, dtype=np.float32)
        u01, v01, Vr = _project_uv(arr)
        px_x = u01 * (cw - 1)
        px_y = (1.0 - v01) * (ch - 1)
        return px_x, px_y, Vr

    for p in parts:
        if len(decals) >= 6:
            break
        role = p.get("role", "")
        if role not in decal_sizes or p.get("geometry") != "box" or "boxMm" not in p:
            continue
        x0, y0, x1, y1 = p["boxMm"]
        zb, zt = float(p["zBottomMm"]), float(p["zTopMm"])
        if x1 - x0 < 200.0 and y1 - y0 < 200.0:
            continue
        # 4 outward vertical faces: (normal_sculta, TL, TR, BR, BL looking from outside)
        faces = [
            ([0.0, -1.0, 0.0], [x0, y0, zt], [x1, y0, zt], [x1, y0, zb], [x0, y0, zb]),
            ([1.0, 0.0, 0.0], [x1, y0, zt], [x1, y1, zt], [x1, y1, zb], [x1, y0, zb]),
            ([0.0, 1.0, 0.0], [x1, y1, zt], [x0, y1, zt], [x0, y1, zb], [x1, y1, zb]),
            ([-1.0, 0.0, 0.0], [x0, y1, zt], [x0, y0, zt], [x0, y0, zb], [x0, y1, zb]),
        ]
        # Skip narrow end-caps of long canopy beams
        is_long_x = (x1 - x0) >= (y1 - y0) * 1.4
        is_long_y = (y1 - y0) >= (x1 - x0) * 1.4
        best_face = None
        best_dot = 0.30
        for n_s, tl, tr, br, bl in faces:
            if role == "canopy" and is_long_x and abs(n_s[0]) > 0.5:
                continue
            if role == "canopy" and is_long_y and abs(n_s[1]) > 0.5:
                continue
            # Rotate Sculta normal -> glTF Y-up -> camera space
            n_gltf = np.array([n_s[0], n_s[2], -n_s[1]], dtype=np.float32)
            n_cam = R_p @ n_gltf
            fc_x, fc_y, Vr_f = _sculta_pts_to_px([tl, tr, br, bl])
            fc_cam = Vr_f.mean(axis=0)
            vdir = np.array([0.0, 0.0, d_cam], dtype=np.float32) - fc_cam
            vdir /= max(1e-6, float(np.linalg.norm(vdir)))
            dot_v = float(np.dot(n_cam, vdir))
            if dot_v < best_dot:
                continue
            # Check quad bounds inside image + minimum size
            if (fc_x < -4).any() or (fc_x > cw + 3).any() or (fc_y < -4).any() or (fc_y > ch + 3).any():
                continue
            quad_w = max(float(np.hypot(fc_x[1] - fc_x[0], fc_y[1] - fc_y[0])), float(np.hypot(fc_x[2] - fc_x[3], fc_y[2] - fc_y[3])))
            quad_h = max(float(np.hypot(fc_x[3] - fc_x[0], fc_y[3] - fc_y[0])), float(np.hypot(fc_x[2] - fc_x[1], fc_y[2] - fc_y[1])))
            if quad_w < 40.0 or quad_h < 18.0:
                continue
            best_dot = dot_v
            best_face = (n_s, fc_x, fc_y)

        if best_face is None:
            continue
        n_s, fc_x, fc_y = best_face
        dst_w, dst_h = decal_sizes[role]
        src_pts = np.column_stack([np.clip(fc_x, 0, cw - 1), np.clip(fc_y, 0, ch - 1)]).astype(np.float32)
        dst_pts = np.array([[0, 0], [dst_w - 1, 0], [dst_w - 1, dst_h - 1], [0, dst_h - 1]], dtype=np.float32)
        H_mat = cv2.getPerspectiveTransform(src_pts, dst_pts)
        warped_a = cv2.warpPerspective(crop_alpha, H_mat, (dst_w, dst_h), flags=cv2.INTER_NEAREST)
        if float((warped_a > 140).mean()) < 0.55:
            continue
        warped = cv2.warpPerspective(crop_rgb, H_mat, (dst_w, dst_h), flags=cv2.INTER_LINEAR)
        # Scrub any top-corner neon-green watermark pixels with clean base RGB
        whsv = cv2.cvtColor(warped, cv2.COLOR_RGB2HSV)
        wm_mask = (whsv[..., 1] > 85) & (whsv[..., 0] >= 32) & (whsv[..., 0] <= 90)
        if wm_mask.any() and role == "canopy":
            fill_u8 = np.clip(np.asarray(p["colorRgb"]) * 255.0, 0, 255).astype(np.uint8)
            warped[wm_mask] = fill_u8
        # Require meaningful signage/screen contrast + edge detail
        gray = cv2.cvtColor(warped, cv2.COLOR_RGB2GRAY)
        if float(gray.std()) < 16.0:
            continue
        edges = cv2.Canny(gray, 50, 140)
        if float((edges > 0).mean()) < 0.025:
            continue
        ok, jbuf = cv2.imencode(".jpg", cv2.cvtColor(warped, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 90])
        if not ok:
            continue
        decals.append({
            "targetPartId": p["id"],
            "faceNormalSculta": [float(n_s[0]), float(n_s[1]), float(n_s[2])],
            "jpegBase64": base64.b64encode(jbuf.tobytes()).decode("ascii"),
            "widthPx": int(dst_w),
            "heightPx": int(dst_h),
        })

    parts = parts[:18]

    return {
        "archetype": archetype,
        "dominantAngleDeg": round(dom_ang, 1),
        "orthoFraction": round(ortho_frac, 3),
        "overallMm": {"W": int(round(W)), "D": int(round(D)), "H": int(round(H))},
        "floor": {
            "polygonMm": fl_poly,
            "heightMm": int(floor_h),
            "topColorRgb": fl_top_rgb,
            "skirtColorRgb": fl_skirt_rgb,
        },
        "parts": parts,
        "furniture": furniture,
        "decals": decals,
    }
