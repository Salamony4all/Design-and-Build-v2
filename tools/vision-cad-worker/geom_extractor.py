"""
Deterministic 3D Metric Geometric Extractor ("MuPDF-for-3D-Photos").

Mirrors the exact stage philosophy of our MuPDF floorplan extractor:
  1. Active 3D ROI & Manhattan Principal-Axis Alignment  (cad-layer-filter.ts)
  2. Measured Floor Contour & Plinth Step                 (mupdf-pure.ts)
  3. Zero-Template Overhead Decomposition:
       - Branch A: Open-air suspended circular rings      (curved-walls.ts)
       - Branch B: Sweeping 3D wave shell + curved ribs   (bezier/sheet fitting)
       - Branch C: Solid flat/organic roof + real holes   (RETR_CCOMP voids)
  4. Grounded Vertical Walls, Arches, Columns & Counters  (topology-graph.ts)

NEVER calls an LLM and NEVER uses hardcoded booth templates.
"""

from __future__ import annotations

import math
from typing import Any, Callable, Dict, List, Optional, Tuple

import cv2
import numpy as np


def _round_mm(v: float) -> float:
    return round(float(v), 1)


def _textured_foliage_mask(rgb: np.ndarray, hsv: np.ndarray, sat: np.ndarray) -> np.ndarray:
    """Detects green AND muted olive/sage foliage (requires Laplacian texture check to reject flat paint)."""
    r = rgb[..., 0].astype(np.int16)
    g = rgb[..., 1].astype(np.int16)
    b = rgb[..., 2].astype(np.int16)
    return (
        (hsv[..., 0] >= 20)
        & (hsv[..., 0] <= 88)
        & (sat >= 16)
        & (g >= r - 12)
        & (g >= b + 4)
        & (r < 175)
    )


def _manhattan_wall_rect(w_xy: np.ndarray, min_thickness: float = 180.0) -> Optional[List[List[float]]]:
    """Snaps a straight Manhattan-aligned wall point cloud to a crisp 4-corner orthogonal slab."""
    if w_xy.shape[0] < 12:
        return None
    x0, x1 = float(np.percentile(w_xy[:, 0], 4)), float(np.percentile(w_xy[:, 0], 96))
    y0, y1 = float(np.percentile(w_xy[:, 1], 4)), float(np.percentile(w_xy[:, 1], 96))
    span_x = x1 - x0
    span_y = y1 - y0
    if max(span_x, span_y) < 220.0:
        return None
    if span_x >= span_y:
        t = max(min_thickness, min(320.0, span_y))
        ym = float(np.median(w_xy[:, 1]))
        rx0, rx1, ry0, ry1 = x0, x1, ym - 0.5 * t, ym + 0.5 * t
    else:
        t = max(min_thickness, min(320.0, span_x))
        xm = float(np.median(w_xy[:, 0]))
        rx0, rx1, ry0, ry1 = xm - 0.5 * t, xm + 0.5 * t, y0, y1
    return [
        [_round_mm(rx0), _round_mm(ry0)],
        [_round_mm(rx1), _round_mm(ry0)],
        [_round_mm(rx1), _round_mm(ry1)],
        [_round_mm(rx0), _round_mm(ry1)],
    ]


def _chlorophyll_green_mask(rgb: np.ndarray, hsv: np.ndarray, sat: np.ndarray) -> np.ndarray:
    """Strictly detects genuine botanical green foliage, excluding yellows (H<38) and cyans (H>84)."""
    r = rgb[..., 0].astype(np.int16)
    g = rgb[..., 1].astype(np.int16)
    b = rgb[..., 2].astype(np.int16)
    return (
        (hsv[..., 0] >= 38)
        & (hsv[..., 0] <= 84)
        & (sat > 42)
        & (g > r + 10)
        & (g > b + 6)
    )


def _xy_depth_sagitta_ratio(xy: np.ndarray) -> float:
    """Measures how strongly a 2D point arc curves away from a straight line (0=flat sign, >0.1=curved ring)."""
    if xy.shape[0] < 16:
        return 0.0
    c = xy.mean(axis=0)
    rel = xy - c
    cov = np.cov(rel, rowvar=False)
    _, eigvecs = np.linalg.eigh(cov)
    major = eigvecs[:, 1]
    minor = eigvecs[:, 0]
    u = rel @ major
    v = rel @ minor
    chord = float(np.percentile(u, 96) - np.percentile(u, 4))
    if chord < 300.0:
        return 0.0
    sag = float(np.percentile(v, 94) - np.percentile(v, 6))
    return sag / chord


def _delit_albedo_rgb(
    pixels: np.ndarray,
    trimmed_rgb_fn: Callable[[np.ndarray], List[float]],
) -> List[float]:
    """
    Recovers true diffuse material albedo under dim/moody/backlit lighting
    without washing out genuine blacks or blowing out specular highlights.
    """
    if pixels.size == 0 or pixels.shape[0] == 0:
        return [0.75, 0.72, 0.68]
    px = pixels.astype(np.float32)
    vmax = px.max(axis=1)
    good = px[(vmax <= 248.0) & (vmax >= 18.0)]
    work = good if good.shape[0] >= 20 else px
    luma = 0.299 * work[:, 0] + 0.587 * work[:, 1] + 0.114 * work[:, 2]
    p85 = float(np.percentile(luma, 85))
    # Preserve true blacks and deep charcoals untouched
    if p85 < 62.0:
        return trimmed_rgb_fn(pixels)
    p55 = float(np.percentile(luma, 55))
    p88 = float(np.percentile(luma, 88))
    band = work[(luma >= p55) & (luma <= p88)]
    base = trimmed_rgb_fn(band if band.shape[0] >= 12 else work)
    if 68.0 <= p85 <= 198.0:
        gain = min(1.26, max(1.0, 212.0 / max(115.0, p85)))
        return [round(float(np.clip(c * gain, 0.04, 0.95)), 4) for c in base]
    return [round(float(np.clip(c, 0.04, 0.95)), 4) for c in base]


def _bilinear_z_grid(
    z_grid: np.ndarray,
    xs_lin: np.ndarray,
    ys_lin: np.ndarray,
    x_mm: float,
    y_mm: float,
) -> float:
    """Bilinearly interpolates z_grid(x, y) clamped to grid boundaries."""
    NY, NX = z_grid.shape
    fx = float(np.clip((x_mm - xs_lin[0]) / max(1.0, xs_lin[-1] - xs_lin[0]) * (NX - 1), 0.0, NX - 1.0))
    fy = float(np.clip((y_mm - ys_lin[0]) / max(1.0, ys_lin[-1] - ys_lin[0]) * (NY - 1), 0.0, NY - 1.0))
    x0 = int(math.floor(fx))
    y0 = int(math.floor(fy))
    x1 = min(NX - 1, x0 + 1)
    y1 = min(NY - 1, y0 + 1)
    tx = fx - x0
    ty = fy - y0
    v00 = float(z_grid[y0, x0])
    v10 = float(z_grid[y0, x1])
    v01 = float(z_grid[y1, x0])
    v11 = float(z_grid[y1, x1])
    return (1.0 - ty) * ((1.0 - tx) * v00 + tx * v10) + ty * ((1.0 - tx) * v01 + tx * v11)


def _sample_z_grid_min(
    z_grid: np.ndarray,
    xs_lin: np.ndarray,
    ys_lin: np.ndarray,
    x_mm: float,
    y_mm: float,
    half_x: float = 180.0,
    half_y: float = 140.0,
) -> float:
    """Takes the minimum bilinearly interpolated height across a rib footprint patch."""
    vals = [
        _bilinear_z_grid(z_grid, xs_lin, ys_lin, x_mm + dx, y_mm + dy)
        for dx in (-half_x, 0.0, half_x)
        for dy in (-half_y, 0.0, half_y)
    ]
    return min(vals)


def _chaikin_closed(pts: np.ndarray, passes: int = 1) -> np.ndarray:
    cur = np.asarray(pts, dtype=np.float32)
    if cur.shape[0] < 3:
        return cur
    for _ in range(passes):
        nxt = []
        n = cur.shape[0]
        for i in range(n):
            a = cur[i]
            b = cur[(i + 1) % n]
            nxt.append(0.75 * a + 0.25 * b)
            nxt.append(0.25 * a + 0.75 * b)
        cur = np.asarray(nxt, dtype=np.float32)
    return cur


def _poly_signed_area(pts: np.ndarray) -> float:
    x = pts[:, 0]
    y = pts[:, 1]
    return 0.5 * float(np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y))


def _ensure_ccw(pts: np.ndarray) -> np.ndarray:
    return pts[::-1].copy() if _poly_signed_area(pts) < 0 else pts.copy()


def _dedupe_poly(pts: np.ndarray, min_dist: float = 35.0) -> np.ndarray:
    if pts.shape[0] < 3:
        return pts
    out = [pts[0]]
    for i in range(1, pts.shape[0]):
        if float(np.linalg.norm(pts[i] - out[-1])) >= min_dist:
            out.append(pts[i])
    if len(out) >= 2 and float(np.linalg.norm(out[-1] - out[0])) < min_dist:
        out.pop()
    return np.asarray(out, dtype=np.float32) if len(out) >= 3 else pts


def _grid_contour_to_mm(
    grid: np.ndarray,
    x0: float,
    y0: float,
    cell: float,
    eps_mm: float = 140.0,
    smooth_passes: int = 1,
    min_pts_max: int = 36,
) -> Optional[List[List[float]]]:
    cnts, _ = cv2.findContours(grid.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        return None
    best = max(cnts, key=cv2.contourArea)
    if cv2.contourArea(best) < 3.0:
        return None
    eps_px = max(0.8, eps_mm / cell)
    approx = cv2.approxPolyDP(best, eps_px, True).reshape(-1, 2).astype(np.float32)
    if approx.shape[0] < 3:
        return None
    pts_mm = np.column_stack([x0 + (approx[:, 0] + 0.5) * cell, y0 + (approx[:, 1] + 0.5) * cell])
    pts_mm = _dedupe_poly(_ensure_ccw(pts_mm), 40.0)
    if smooth_passes > 0 and 3 <= pts_mm.shape[0] <= 18:
        pts_mm = _chaikin_closed(pts_mm, smooth_passes)
    if pts_mm.shape[0] > min_pts_max:
        idx = np.linspace(0, pts_mm.shape[0] - 1, min_pts_max).round().astype(int)
        pts_mm = pts_mm[idx]
    pts_mm = _dedupe_poly(_ensure_ccw(pts_mm), 30.0)
    if pts_mm.shape[0] < 3 or abs(_poly_signed_area(pts_mm)) < 8000.0:
        return None
    return [[_round_mm(p[0]), _round_mm(p[1])] for p in pts_mm]


def _fit_circle_2d(xy: np.ndarray) -> Optional[Tuple[float, float, float, float]]:
    """Algebraic circle fit returning (cx, cy, radius, rel_err)."""
    if xy.shape[0] < 24:
        return None
    mx = float(xy[:, 0].mean())
    my = float(xy[:, 1].mean())
    x = xy[:, 0] - mx
    y = xy[:, 1] - my
    if max(float(np.ptp(x)), float(np.ptp(y))) < 250.0:
        return None
    A = np.column_stack([2.0 * x, 2.0 * y, np.ones_like(x)])
    b = x * x + y * y
    try:
        sol, _, _, _ = np.linalg.lstsq(A, b, rcond=None)
        cx, cy, c0 = float(sol[0]), float(sol[1]), float(sol[2])
        r_sq = c0 + cx * cx + cy * cy
        if r_sq <= 0:
            return None
        r = math.sqrt(r_sq)
        if r < 150.0 or r > 5500.0:
            return None
        d = np.sqrt((x - cx) ** 2 + (y - cy) ** 2)
        rel_err = float(np.median(np.abs(d - r)) / max(1.0, r))
        return (mx + cx, my + cy, r, rel_err)
    except Exception:
        return None


def _dominant_manhattan_yaw_deg(wnx: np.ndarray, wny: np.ndarray, mask: np.ndarray) -> float:
    """Finds dominant wall orientation modulo 90° so 3/4 views align cleanly to +X/+Y."""
    nx = wnx[mask]
    ny = wny[mask]
    if nx.size < 120:
        return 0.0
    ang = np.degrees(np.arctan2(ny, nx)) % 90.0
    hist, edges = np.histogram(ang, bins=45, range=(0.0, 90.0))
    # Smooth histogram circularly across 0/90 wrap
    k = np.array([1.0, 2.0, 3.0, 2.0, 1.0])
    pad = np.concatenate([hist[-2:], hist, hist[:2]])
    sm = np.convolve(pad, k, mode="valid")
    best_bin = int(np.argmax(sm))
    yaw = 0.5 * (edges[best_bin] + edges[best_bin + 1])
    if yaw > 45.0:
        yaw -= 90.0
    return float(np.clip(yaw, -42.0, 42.0))


def _rotate_xy(x: np.ndarray, y: np.ndarray, deg: float) -> Tuple[np.ndarray, np.ndarray]:
    rad = math.radians(deg)
    c, s = math.cos(rad), math.sin(rad)
    return (x * c - y * s, x * s + y * c)


def _rasterize_xy(
    xs: np.ndarray,
    ys: np.ndarray,
    cell: float,
    pad_cells: int = 2,
    close_k: int = 5,
) -> Tuple[np.ndarray, float, float]:
    x0 = float(xs.min()) - pad_cells * cell
    y0 = float(ys.min()) - pad_cells * cell
    x1 = float(xs.max()) + pad_cells * cell
    y1 = float(ys.max()) + pad_cells * cell
    gw = max(6, min(220, int((x1 - x0) / cell) + 1))
    gd = max(6, min(220, int((y1 - y0) / cell) + 1))
    grid = np.zeros((gd, gw), dtype=np.uint8)
    gx = np.clip(((xs - x0) / cell).astype(int), 0, gw - 1)
    gy = np.clip(((ys - y0) / cell).astype(int), 0, gd - 1)
    grid[gy, gx] = 1
    if close_k >= 3:
        ker = np.ones((close_k, close_k), dtype=np.uint8)
        grid = cv2.morphologyEx(grid, cv2.MORPH_CLOSE, ker)
    return grid, x0, y0


def _keep_largest_cc(grid: np.ndarray) -> np.ndarray:
    n, labels, stats, _ = cv2.connectedComponentsWithStats(grid.astype(np.uint8))
    if n <= 1:
        return grid
    best = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    return (labels == best).astype(np.uint8)


def _gaussian_fill_2d(grid_vals: np.ndarray, grid_wt: np.ndarray, sigma: float = 1.8) -> np.ndarray:
    """Normalized convolution smoothing/inpainting for 3D canopy heightfield Z(x, y)."""
    num = cv2.GaussianBlur(grid_vals.astype(np.float32), (0, 0), sigmaX=sigma, sigmaY=sigma)
    den = cv2.GaussianBlur(grid_wt.astype(np.float32), (0, 0), sigmaX=sigma, sigmaY=sigma)
    out = np.zeros_like(num)
    ok = den > 1e-4
    out[ok] = num[ok] / den[ok]
    if (~ok).any() and ok.any():
        # Iterative nearest-neighbor fill for empty border corners
        fill_val = float(np.median(out[ok]))
        cur = out.copy()
        w_cur = ok.astype(np.float32)
        for _ in range(8):
            empty = w_cur < 0.5
            if not empty.any():
                break
            n2 = cv2.GaussianBlur(cur * w_cur, (5, 5), 1.4)
            d2 = cv2.GaussianBlur(w_cur, (5, 5), 1.4)
            upd = empty & (d2 > 1e-4)
            cur[upd] = n2[upd] / d2[upd]
            w_cur[upd] = 1.0
        cur[w_cur < 0.5] = fill_val
        out = cur
    return out


def _thicken_poly_back(pts_xy: np.ndarray, thickness_mm: float, center_y: float = 0.0) -> np.ndarray:
    """If a measured contour is too thin/open from single-view skin, thicken it along +Y."""
    x0, x1 = float(pts_xy[:, 0].min()), float(pts_xy[:, 0].max())
    y0, y1 = float(pts_xy[:, 1].min()), float(pts_xy[:, 1].max())
    if (x1 - x0) >= thickness_mm and (y1 - y0) >= thickness_mm:
        return pts_xy
    # Build a clean closed ribbon along the sorted X (or Y) profile
    if (x1 - x0) >= (y1 - y0):
        bins = np.linspace(x0, x1, 9)
        front_pts = []
        for i in range(len(bins) - 1):
            sel = pts_xy[(pts_xy[:, 0] >= bins[i]) & (pts_xy[:, 0] <= bins[i + 1])]
            if sel.shape[0] > 0:
                xm = float(sel[:, 0].mean())
                ym = float(np.percentile(sel[:, 1], 25))
                front_pts.append([xm, ym])
        if len(front_pts) < 2:
            return np.asarray([
                [x0, y0], [x1, y0], [x1, y0 + thickness_mm], [x0, y0 + thickness_mm]
            ], dtype=np.float32)
        f = np.asarray(front_pts, dtype=np.float32)
        b = f[::-1] + np.array([0.0, thickness_mm], dtype=np.float32)
        return _ensure_ccw(np.vstack([f, b]))
    else:
        bins = np.linspace(y0, y1, 9)
        side_pts = []
        for i in range(len(bins) - 1):
            sel = pts_xy[(pts_xy[:, 1] >= bins[i]) & (pts_xy[:, 1] <= bins[i + 1])]
            if sel.shape[0] > 0:
                xm = float(np.percentile(sel[:, 0], 50))
                ym = float(sel[:, 1].mean())
                side_pts.append([xm, ym])
        if len(side_pts) < 2:
            return np.asarray([
                [x0, y0], [x0 + thickness_mm, y0], [x0 + thickness_mm, y1], [x0, y1]
            ], dtype=np.float32)
        s_arr = np.asarray(side_pts, dtype=np.float32)
        dir_x = -thickness_mm if float(s_arr[:, 0].mean()) > 0 else thickness_mm
        b = s_arr[::-1] + np.array([dir_x, 0.0], dtype=np.float32)
        return _ensure_ccw(np.vstack([s_arr, b]))


def _build_ribbon_from_mask_pts(
    pts_xy: np.ndarray,
    nrm_xy: np.ndarray,
    thickness_mm: float = 200.0,
) -> Optional[List[List[float]]]:
    """
    Reconstructs a solid closed 2D plan polygon from a single-view wall/counter skin
    by sampling the front-face curve and extruding backward opposite its surface normal.
    """
    fin = np.isfinite(pts_xy).all(axis=1)
    if int(fin.sum()) < 20:
        return None
    pts_xy = pts_xy[fin]
    if nrm_xy.shape[0] == fin.shape[0]:
        nrm_xy = nrm_xy[fin]
        nrm_xy = nrm_xy[np.isfinite(nrm_xy).all(axis=1)]
    # Sort points along their principal horizontal axis (PCA)
    center = pts_xy.mean(axis=0)
    rel = pts_xy - center
    cov = np.cov(rel, rowvar=False)
    if not np.isfinite(cov).all():
        return None
    eigvals, eigvecs = np.linalg.eigh(cov)
    major = eigvecs[:, 1]
    proj = rel @ major
    p_lo, p_hi = np.percentile(proj, [4, 96])
    span = float(p_hi - p_lo)
    if not math.isfinite(span) or span < 180.0:
        return None
    n_bins = max(4, min(11, int(span / 280.0) + 2))
    edges = np.linspace(p_lo, p_hi, n_bins + 1)

    avg_n = np.median(nrm_xy, axis=0) if nrm_xy.shape[0] else np.array([0.0, -1.0])
    nl = float(np.linalg.norm(avg_n))
    # Back direction points AWAY from camera (prefer +Y if normal is ambiguous)
    back_dir = -avg_n / nl if nl > 0.25 else np.array([0.0, 1.0])
    if back_dir[1] < -0.35:
        back_dir = -back_dir

    front = []
    back = []
    for i in range(n_bins):
        sel = (proj >= edges[i]) & (proj <= edges[i + 1])
        if int(sel.sum()) < 4:
            continue
        p_mid = np.median(pts_xy[sel], axis=0)
        n_sel = np.median(nrm_xy[sel], axis=0) if nrm_xy.shape[0] else -back_dir
        n_len = float(np.linalg.norm(n_sel))
        b_vec = -n_sel / n_len if (n_len > 0.4 and float(np.dot(-n_sel, back_dir)) > 0.1) else back_dir
        front.append(p_mid)
        back.append(p_mid + b_vec * thickness_mm)

    if len(front) < 2:
        return None
    f_arr = np.asarray(front, dtype=np.float32)
    b_arr = np.asarray(back[::-1], dtype=np.float32)
    poly = _dedupe_poly(_ensure_ccw(np.vstack([f_arr, b_arr])), 30.0)
    if poly.shape[0] < 4 or abs(_poly_signed_area(poly)) < 12000.0:
        return None
    return [[_round_mm(p[0]), _round_mm(p[1])] for p in poly]


def _check_elevation_arch_void(
    pts_xy: np.ndarray,
    pts_z: np.ndarray,
    yaw_deg: float,
    floor_h: float,
) -> Optional[List[List[float]]]:
    """
    Projects a tall component onto its local (u, Z) elevation plane.
    If there is a genuine open arch/portal void in the bottom-center beneath a
    bridging top lintel/arch, returns the exact closed (u, Z) elevation polygon!
    """
    fin = np.isfinite(pts_xy).all(axis=1) & np.isfinite(pts_z)
    if int(fin.sum()) < 24:
        return None
    pts_xy = pts_xy[fin]
    pts_z = pts_z[fin]
    u_pts, _ = _rotate_xy(pts_xy[:, 0], pts_xy[:, 1], -yaw_deg)
    u0, u1 = float(np.percentile(u_pts, 3)), float(np.percentile(u_pts, 97))
    z0, z1 = floor_h, float(np.percentile(pts_z, 96))
    span_u = u1 - u0
    span_z = z1 - z0
    if not (math.isfinite(span_u) and math.isfinite(span_z)) or span_u < 1100.0 or span_z < 1800.0:
        return None
    cell = 75.0
    gw = max(8, min(90, int(span_u / cell) + 2))
    gh = max(8, min(90, int(span_z / cell) + 2))
    grid = np.zeros((gh, gw), dtype=np.uint8)
    gu = np.clip(((u_pts - u0) / cell).astype(int), 0, gw - 1)
    gz = np.clip(((pts_z - z0) / cell).astype(int), 0, gh - 1)
    grid[gz, gu] = 1
    grid = cv2.morphologyEx(grid, cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))

    # Check bottom-center openness vs solid top bridge & solid left/right legs
    top_band = grid[int(gh * 0.72):gh, int(gw * 0.25):int(gw * 0.75)]
    bot_mid = grid[int(gh * 0.05):int(gh * 0.55), int(gw * 0.28):int(gw * 0.72)]
    left_leg = grid[int(gh * 0.05):int(gh * 0.65), :max(2, int(gw * 0.24))]
    right_leg = grid[int(gh * 0.05):int(gh * 0.65), min(gw - 2, int(gw * 0.76)):]
    if (
        top_band.size == 0
        or bot_mid.size == 0
        or float(top_band.mean()) < 0.42
        or float(bot_mid.mean()) > 0.32
        or float(left_leg.mean()) < 0.35
        or float(right_leg.mean()) < 0.35
    ):
        return None

    # Trace largest solid contour in (u, Z) centered on u=0, bottom at Z=0
    grid_cc = _keep_largest_cc(grid)
    cnts, _ = cv2.findContours(grid_cc, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        return None
    best = max(cnts, key=cv2.contourArea)
    approx = cv2.approxPolyDP(best, 1.35, True).reshape(-1, 2).astype(np.float32)
    if approx.shape[0] < 6:
        return None
    u_mid = 0.5 * (u0 + u1)
    poly_uz = np.column_stack([
        u0 + (approx[:, 0] + 0.5) * cell - u_mid,
        np.maximum(0.0, (approx[:, 1] + 0.5) * cell),
    ])
    poly_uz = _dedupe_poly(_ensure_ccw(poly_uz), 45.0)
    if poly_uz.shape[0] < 6:
        return None
    return [[_round_mm(p[0]), _round_mm(p[1])] for p in poly_uz]


def extract_booth_geometry_from_moge(
    rgb: np.ndarray,
    pts_cam: np.ndarray,
    depth_cam: np.ndarray,
    normals_cam: Optional[np.ndarray],
    valid: np.ndarray,
    floor_origin: np.ndarray,
    up_vec: np.ndarray,
    world_mm: np.ndarray,
    cam_pitch_deg: float,
    cam_yaw_deg: float,
    fov_h_deg: float,
    trimmed_rgb_fn: Callable[[np.ndarray], List[float]],
) -> Dict[str, Any]:
    """Extracts exact metric 3D primitives directly from MoGe-2 points + normals."""
    H_px, W_px = valid.shape
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    luma = hsv[..., 2]
    sat = hsv[..., 1]
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    lap_abs = np.abs(cv2.Laplacian(gray, cv2.CV_32F, ksize=3))

    # World normals aligned with booth frame (+X right, +Y away, +Z up)
    cam_fwd = np.array([0.0, 0.0, 1.0], dtype=np.float32)
    fwd = cam_fwd - np.dot(cam_fwd, up_vec) * up_vec
    if float(np.linalg.norm(fwd)) < 1e-4:
        fwd = np.array([0.0, 0.0, 1.0], dtype=np.float32)
    fwd = fwd / np.linalg.norm(fwd)
    right = np.cross(fwd, up_vec)
    right = right / np.linalg.norm(right)
    fwd = np.cross(up_vec, right)
    fwd = fwd / np.linalg.norm(fwd)

    if normals_cam is not None:
        wnx = np.einsum("hwc,c->hw", normals_cam, right)
        wny = np.einsum("hwc,c->hw", normals_cam, fwd)
        wnz = np.einsum("hwc,c->hw", normals_cam, up_vec)
    else:
        wnx = np.zeros((H_px, W_px), dtype=np.float32)
        wny = np.full((H_px, W_px), -1.0, dtype=np.float32)
        wnz = np.zeros((H_px, W_px), dtype=np.float32)

    wx = world_mm[..., 0].copy()
    wy = world_mm[..., 1].copy()
    wz = world_mm[..., 2].copy()

    # ---- Stage 1: Foreground Booth ROI & Noise Stripping ----
    ys_g = np.arange(H_px)[:, None]
    xs_g = np.arange(W_px)[None, :]
    center_lit = (
        valid
        & (luma > 36)
        & (xs_g >= int(W_px * 0.12))
        & (xs_g <= int(W_px * 0.88))
        & (ys_g >= int(H_px * 0.10))
        & (ys_g <= int(H_px * 0.92))
    )
    if int(center_lit.sum()) < 80:
        center_lit = valid
    y_p08, y_p84 = np.percentile(wy[center_lit], [8, 84])
    d_span = float(np.clip((y_p84 - y_p08) * 1.38, 3200.0, 8200.0))

    fg = (
        valid
        & (wy >= y_p08 - 550.0)
        & (wy <= y_p08 + d_span)
        & (wz >= -120.0)
        & (wz <= 6500.0)
        & ~((luma < 32) & (wz > 260.0))
    )

    # Keep primary booth connected component + disconnected overhead components overlapping primary X band
    n_cc, cc_lbl, cc_stats, _ = cv2.connectedComponentsWithStats(fg.astype(np.uint8))
    if n_cc > 2:
        main_id = 1 + int(np.argmax(cc_stats[1:, cv2.CC_STAT_AREA]))
        mx0 = cc_stats[main_id, cv2.CC_STAT_LEFT]
        mx1 = mx0 + cc_stats[main_id, cv2.CC_STAT_WIDTH]
        keep = cc_lbl == main_id
        min_area = int(H_px * W_px * 0.005)
        for cid in range(1, n_cc):
            if cid == main_id:
                continue
            area = int(cc_stats[cid, cv2.CC_STAT_AREA])
            if area < min_area:
                continue
            cx0 = cc_stats[cid, cv2.CC_STAT_LEFT]
            cx1 = cx0 + cc_stats[cid, cv2.CC_STAT_WIDTH]
            # Overlap horizontally with primary booth and elevated/attached
            if min(mx1, cx1) - max(mx0, cx0) > int(0.12 * (mx1 - mx0)):
                keep |= cc_lbl == cid
        fg = keep

    # Strip top-border venue hall ceiling spanning >= 82% of image width
    ceil_cand = valid & (np.abs(wnz) > 0.72) & (wz > 2000.0)
    nc_c, ceil_lbl, ceil_stats, _ = cv2.connectedComponentsWithStats(ceil_cand.astype(np.uint8))
    for cid in range(1, nc_c):
        if (
            int(ceil_stats[cid, cv2.CC_STAT_TOP]) <= int(H_px * 0.04)
            and float(ceil_stats[cid, cv2.CC_STAT_WIDTH]) / float(W_px) >= 0.82
        ):
            fg &= ceil_lbl != cid

    # Manhattan principal-axis alignment on vertical foreground surfaces
    vert_fg = fg & (np.abs(wnz) < 0.28) & (wz > 280.0)
    align_yaw = _dominant_manhattan_yaw_deg(wnx, wny, vert_fg)
    wx, wy = _rotate_xy(wx, wy, -align_yaw)
    wnx, wny = _rotate_xy(wnx, wny, -align_yaw)
    if int(vert_fg.sum()) >= 80:
        v_ang = np.degrees(np.arctan2(wny[vert_fg], wnx[vert_fg])) % 90.0
        dist90 = np.minimum(v_ang, 90.0 - v_ang)
        manh_frac = float(np.mean(dist90 <= 14.0))
    else:
        manh_frac = 0.0
    is_manhattan = manh_frac >= 0.60

    # Center Booth strictly at (0, 0) using lower-half foreground footprint
    lower_fg = fg & (wz < 2600.0)
    ref_m = lower_fg if int(lower_fg.sum()) > 120 else fg
    cx0 = 0.5 * float(np.percentile(wx[ref_m], 5) + np.percentile(wx[ref_m], 95))
    cy0 = 0.5 * float(np.percentile(wy[ref_m], 5) + np.percentile(wy[ref_m], 95))
    wx -= cx0
    wy -= cy0

    W_mm = float(np.clip(np.percentile(wx[fg], 97) - np.percentile(wx[fg], 3), 2400.0, 14000.0))
    D_mm = float(np.clip(np.percentile(wy[fg], 97) - np.percentile(wy[fg], 3), 2000.0, 12000.0))
    H_mm = float(np.clip(np.percentile(wz[fg], 98), 2600.0, 6400.0))

    # ---- Stage 2A: Lightweight Floor Band & Plinth Step Estimate ----
    fl_mask = fg & (np.abs(wnz) > 0.70) & (wz >= -100.0) & (wz <= 280.0)
    fl_poly: Optional[List[List[float]]] = None
    fl_raised = False
    fl_h = max(32.0, math.ceil(max(W_mm, D_mm) / 145.0))
    fl_led = False
    fl_rgb = [0.85, 0.81, 0.75]
    sample_fl = np.zeros_like(fl_mask, dtype=bool)

    if int(fl_mask.sum()) >= 120:
        f_xs = wx[fl_mask]
        f_ys = wy[fl_mask]
        fx_lo, fx_hi = np.percentile(f_xs, [3, 97])
        fy_lo, fy_hi = np.percentile(f_ys, [3, 97])
        fl_in = fl_mask & (wx >= fx_lo) & (wx <= fx_hi) & (wy >= fy_lo) & (wy <= fy_hi)
        # Exclude dark outer hall floor if bright illuminated booth deck exists
        lit_fl = fl_in & (luma > 55)
        sample_fl = lit_fl if int(lit_fl.sum()) >= 120 else fl_in

        # Raised plinth step check
        z_fl_lo = float(np.percentile(wz[fl_mask], 10))
        z_fl_in = float(np.percentile(wz[sample_fl], 62))
        if (z_fl_in - z_fl_lo) >= 62.0:
            fl_raised = True
            fl_h = float(np.clip(z_fl_in - z_fl_lo, 96.0, 160.0))

        fl_pix = rgb[sample_fl]
        if fl_pix.shape[0] > 30:
            fl_rgb = _delit_albedo_rgb(fl_pix, trimmed_rgb_fn)
        glow_fl = sample_fl & (luma > 228) & (sat < 95)
        fl_led = bool(fl_raised and float(glow_fl.mean()) > 0.015)

    # Initial fallback bounds (finalized in Stage 5 from union with grounded structures/ribs!)
    hw0, hd0 = _round_mm(W_mm / 2), _round_mm(D_mm / 2)
    fl_poly = [[-hw0, -hd0], [hw0, -hd0], [hw0, hd0], [-hw0, hd0]]

    # ---- Stage 3: Zero-Template Overhead Extraction ----
    above = fg & (wz > 300.0)
    nz_a = np.abs(wnz[above]) if above.any() else np.zeros(1)
    horiz_frac = float(np.mean(nz_a > 0.60))
    sloped_frac = float(np.mean((nz_a >= 0.22) & (nz_a <= 0.60)))
    vert_frac = float(np.mean(nz_a < 0.22))

    overhead: Dict[str, Any] = {"kind": "none"}
    led_tubes: List[Dict[str, Any]] = []
    canopy_bottom_z = H_mm

    elev = fg & (wz >= max(1800.0, 0.45 * H_mm))
    high_vert = fg & (np.abs(wnz) < 0.38) & (wz >= max(2400.0, 0.56 * H_mm))
    can_pts_m = fg & (wz >= max(1900.0, 0.48 * H_mm)) & (np.abs(wnz) >= 0.22)
    can_z_std = float(np.std(wz[can_pts_m])) if int(can_pts_m.sum()) > 120 else 0.0
    can_z_relief = (
        float(np.percentile(wz[can_pts_m], 90) - np.percentile(wz[can_pts_m], 10))
        if int(can_pts_m.sum()) > 120
        else 0.0
    )
    green_mask = _chlorophyll_green_mask(rgb, hsv, sat)
    fol_mask = _textured_foliage_mask(rgb, hsv, sat)

    # Image-space depth jump masks for separating adjacent 3D objects cleanly
    gx_d = cv2.Sobel(depth_cam, cv2.CV_32F, 1, 0, ksize=3)
    gy_d = cv2.Sobel(depth_cam, cv2.CV_32F, 0, 1, ksize=3)
    depth_grad = np.sqrt(gx_d * gx_d + gy_d * gy_d)
    depth_edge_ring = depth_grad > 0.95
    depth_edge_wall = depth_grad > 1.35

    if horiz_frac < 0.075 and int(high_vert.sum()) > int(0.06 * max(1, above.sum())):
        # Branch A: Suspended Open-Air Hanging Rings (require true 3D curvature, NOT flat signs!)
        ring_seed = (high_vert & (~depth_edge_ring)).astype(np.uint8)
        ring_seed = cv2.morphologyEx(ring_seed, cv2.MORPH_OPEN, np.ones((3, 3), dtype=np.uint8))
        n_rc, r_lbl, r_stats, _ = cv2.connectedComponentsWithStats(ring_seed)
        rings: List[Dict[str, Any]] = []
        # Sort largest first
        cids = sorted(range(1, n_rc), key=lambda c: int(r_stats[c, cv2.CC_STAT_AREA]), reverse=True)
        for cid in cids:
            area = int(r_stats[cid, cv2.CC_STAT_AREA])
            if area < 180 or len(rings) >= 4:
                continue
            rm = r_lbl == cid
            # Filter out tiny dark background truss shadow artifacts
            if float(np.mean(luma[rm])) < 44.0 and area < 450:
                continue
            r_xy = np.column_stack([wx[rm], wy[rm]])
            r_z = wz[rm]
            z0 = float(np.percentile(r_z, 8))
            z1 = float(np.percentile(r_z, 92))
            if (z1 - z0) < 180.0:
                continue
            # Reject flat signs/headers whose 3D points lie on a plane (tiny sagitta ratio)
            if _xy_depth_sagitta_ratio(r_xy) < 0.09:
                continue
            fit = _fit_circle_2d(r_xy)
            if fit is None:
                continue
            rcx, rcy, rr, rel_err = fit
            if rel_err >= 0.14 or rr < 480.0 or rr > min(W_mm, D_mm) * 0.48:
                continue
            # Check angular arc coverage seen from camera
            angs = np.unwrap(np.arctan2(r_xy[:, 1] - rcy, r_xy[:, 0] - rcx))
            arc_deg = float(np.degrees(np.percentile(angs, 96) - np.percentile(angs, 4)))
            arc_deg = float(np.clip(arc_deg, 30.0, 360.0))
            is_full = arc_deg >= 72.0
            yaw_d = float(np.degrees(np.arctan2(float(np.mean(r_xy[:, 1] - rcy)), float(np.mean(r_xy[:, 0] - rcx)))) + 90.0)
            # Sample color via de-lit albedo (preserves true blacks!)
            r_pix = rgb[rm]
            r_col = _delit_albedo_rgb(r_pix, trimmed_rgb_fn)
            top_l = luma[rm]
            glow_bot = rm & (wz <= z0 + 0.18 * (z1 - z0)) & (luma > 215)
            rings.append({
                "cxMm": _round_mm(np.clip(rcx, -W_mm * 0.28, W_mm * 0.28)),
                "cyMm": _round_mm(np.clip(rcy, -D_mm * 0.28, D_mm * 0.28)),
                "outerRadiusMm": _round_mm(rr),
                "thicknessMm": _round_mm(np.clip(rr * 0.068, 68.0, 130.0)),
                "zBottomMm": _round_mm(max(2600.0, z0)),
                "zTopMm": _round_mm(min(H_mm, max(z0 + 240.0, z1))),
                "arcDeg": 360 if is_full else _round_mm(np.clip(arc_deg * 1.15, 55.0, 140.0)),
                "yawDeg": 0.0 if is_full else _round_mm(yaw_d),
                "colorRgb": r_col,
                "ledBottom": bool(float(glow_bot.mean()) > 0.05 or float(np.mean(top_l < 50)) > 0.45),
            })
        # Gently align nearly-coaxial full hanging rings toward the largest ring center
        full_rings = [r for r in rings if r["arcDeg"] >= 345]
        if len(full_rings) >= 2:
            dom = max(full_rings, key=lambda r: float(r["outerRadiusMm"]))
            for r in full_rings:
                if r is dom:
                    continue
                dist = math.hypot(r["cxMm"] - dom["cxMm"], r["cyMm"] - dom["cyMm"])
                if dist < 1200.0:
                    r["cxMm"] = _round_mm(r["cxMm"] + 0.75 * (dom["cxMm"] - r["cxMm"]))
                    r["cyMm"] = _round_mm(r["cyMm"] + 0.75 * (dom["cyMm"] - r["cyMm"]))
        if rings:
            overhead = {"kind": "hanging-rings", "rings": rings}
            canopy_bottom_z = min(r["zBottomMm"] for r in rings) - 120.0

    elif (
        horiz_frac >= 0.18
        and sloped_frac >= 0.20
        and (horiz_frac + sloped_frac) >= 0.42
        and can_z_relief >= 280.0
        and int(can_pts_m.sum()) >= 220
    ):
        # Branch B: Sweeping 3D Wavy Canopy Shell + Curved Ribs (e.g. accent-lighting)
        c_xs = wx[can_pts_m]
        c_ys = wy[can_pts_m]
        c_zs = wz[can_pts_m]
        cx_lo, cx_hi = float(np.percentile(c_xs, 4)), float(np.percentile(c_xs, 96))
        cy_lo, cy_hi = float(np.percentile(c_ys, 4)), float(np.percentile(c_ys, 96))
        span_cx = max(1800.0, cx_hi - cx_lo)
        span_cy = max(1600.0, cy_hi - cy_lo)

        NX, NY = 9, 7
        val_g = np.zeros((NY, NX), dtype=np.float32)
        wt_g = np.zeros((NY, NX), dtype=np.float32)
        ix = np.clip(((c_xs - cx_lo) / span_cx * (NX - 1)).astype(int), 0, NX - 1)
        iy = np.clip(((c_ys - cy_lo) / span_cy * (NY - 1)).astype(int), 0, NY - 1)
        for xi, yi, zi in zip(ix, iy, c_zs):
            val_g[yi, xi] += zi
            wt_g[yi, xi] += 1.0
        z_grid = _gaussian_fill_2d(val_g, wt_g, sigma=1.6)
        z_min_c = max(2500.0, 0.54 * H_mm)
        z_grid = np.clip(z_grid, z_min_c, H_mm)

        xs_lin = np.linspace(cx_lo, cx_hi, NX)
        ys_lin = np.linspace(cy_lo, cy_hi, NY)
        grid3d = [
            [[_round_mm(xs_lin[i]), _round_mm(ys_lin[j]), _round_mm(z_grid[j, i])] for i in range(NX)]
            for j in range(NY)
        ]
        can_px = rgb[can_pts_m]
        can_l = luma[can_pts_m]
        if can_px.shape[0] > 30 and float(np.percentile(can_l, 92)) > 180.0:
            hi_can = can_px[(can_l >= np.percentile(can_l, 72)) & (can_l <= np.percentile(can_l, 95))]
            raw_can_rgb = _delit_albedo_rgb(hi_can if hi_can.shape[0] >= 12 else can_px, trimmed_rgb_fn)
            can_rgb = [round(float(np.clip(c, 0.04, 0.96)), 4) for c in raw_can_rgb]
        else:
            can_rgb = _delit_albedo_rgb(can_px, trimmed_rgb_fn)
        canopy_bottom_z = float(z_grid.min()) - 120.0

        # Extract curved sweeping ribs with bilinear min-Z clearance under wave-sheet!
        n_ribs = int(np.clip(round(span_cx / 850.0), 6, 9))
        rib_t = 64.0
        ribs: List[Dict[str, Any]] = []
        y_back = float(ys_lin[-1])
        y_front = float(ys_lin[0])
        rb_mask = fg & (wz >= 1200.0) & (wz <= 2800.0) & (wy > y_back - 1400.0)
        rib_color = _delit_albedo_rgb(rgb[rb_mask], trimmed_rgb_fn) if int(rb_mask.sum()) > 40 else [0.76, 0.63, 0.48]
        for ri in range(n_ribs):
            u = (ri + 0.5) / n_ribs
            rx_val = cx_lo + 260.0 + u * max(400.0, span_cx - 520.0)
            top_pts: List[List[float]] = []
            z_tops: List[float] = []
            for j in range(NY):
                yv = float(ys_lin[j])
                z_under = _sample_z_grid_min(z_grid, xs_lin, ys_lin, rx_val, yv, half_x=180.0, half_y=140.0)
                zv_top = max(540.0, z_under - 190.0 - fl_h)
                top_pts.append([_round_mm(yv), _round_mm(zv_top)])
                z_tops.append(zv_top)
            # Grounded rear leg foot strictly at Z = 0.0 (wide 240 mm foot prevents EXTREME_ASPECT)
            foot_pts = [
                [_round_mm(y_back), 0.0],
                [_round_mm(y_back - 240.0), 0.0],
            ]
            bot_pts: List[List[float]] = []
            for j in range(NY - 1, -1, -1):
                if j == NY - 1:
                    yb = y_back - 240.0
                else:
                    yb = min(float(ys_lin[j]), y_back - 260.0)
                zv_bot = max(320.0, z_tops[j] - 190.0)
                bot_pts.append([_round_mm(yb), _round_mm(zv_bot)])
            rib_poly = _dedupe_poly(_ensure_ccw(np.asarray(top_pts + foot_pts + bot_pts, dtype=np.float32)), 25.0)
            if rib_poly.shape[0] >= 6 and abs(_poly_signed_area(rib_poly)) >= 12000.0:
                ribs.append({
                    "xMm": _round_mm(rx_val),
                    "thicknessMm": rib_t,
                    "profileYZ": [[_round_mm(p[0]), _round_mm(p[1])] for p in rib_poly],
                    "colorRgb": rib_color,
                })

        # Front glowing LED lip tube along canopy front row (r=44 mm avoids THIN_WALL lint, shifted -95 mm forward!)
        front_pts = [
            [_round_mm(xs_lin[i]), _round_mm(y_front - 95.0), _round_mm(z_grid[0, i])]
            for i in range(NX)
        ]
        front_band = can_pts_m & (wy <= y_front + 650.0)
        if int((front_band & (luma > 218)).sum()) > 15:
            led_tubes.append({
                "points3d": front_pts,
                "radiusMm": 44.0,
                "colorRgb": [1.0, 0.96, 0.88],
                "suspended": True,
            })

        overhead = {
            "kind": "wave-sheet",
            "grid3d": grid3d,
            "thicknessMm": 86.0,
            "colorRgb": can_rgb,
            "ribs": ribs,
        }

    elif (horiz_frac + sloped_frac) >= 0.11 and int(can_pts_m.sum()) >= 180:
        # Branch C: Hollow Open-Center Gantry Frame vs Solid Flat / Organic Roof Slab
        r_grid_raw, rg_x0, rg_y0 = _rasterize_xy(wx[can_pts_m], wy[can_pts_m], cell=90.0, pad_cells=2, close_k=3)
        r_grid_raw = _keep_largest_cc(r_grid_raw)
        ext_raw, _ = cv2.findContours(r_grid_raw.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        hull_raw = np.zeros_like(r_grid_raw, dtype=np.uint8)
        if ext_raw:
            cv2.drawContours(hull_raw, [cv2.convexHull(max(ext_raw, key=cv2.contourArea))], -1, 1, thickness=-1)
        solid_fill = float(r_grid_raw.sum()) / max(1.0, float(hull_raw.sum()))
        ctr_fill = solid_fill
        if hull_raw.any():
            ys_h, xs_h = np.where(hull_raw > 0)
            hx0, hx1 = int(xs_h.min()), int(xs_h.max())
            hy0, hy1 = int(ys_h.min()), int(ys_h.max())
            cx0_i = int(hx0 + 0.28 * (hx1 - hx0))
            cx1_i = max(cx0_i + 1, int(hx1 - 0.28 * (hx1 - hx0)))
            cy0_i = int(hy0 + 0.28 * (hy1 - hy0))
            cy1_i = max(cy0_i + 1, int(hy1 - 0.28 * (hy1 - hy0)))
            ctr_fill = float(r_grid_raw[cy0_i:cy1_i, cx0_i:cx1_i].mean())

        if solid_fill < 0.44 or ctr_fill < 0.38:
            gx0, gx1 = float(np.percentile(wx[can_pts_m], 3)), float(np.percentile(wx[can_pts_m], 97))
            gy0, gy1 = float(np.percentile(wy[can_pts_m], 3)), float(np.percentile(wy[can_pts_m], 97))
            if (gx1 - gx0) < 1800.0:
                gmx = 0.5 * (gx0 + gx1)
                gx0, gx1 = gmx - 900.0, gmx + 900.0
            if (gy1 - gy0) < 1400.0:
                gmy = 0.5 * (gy0 + gy1)
                gy0, gy1 = gmy - 700.0, gmy + 700.0
            z_bot = float(np.clip(np.percentile(wz[can_pts_m], 25), 2550.0, H_mm - 280.0))
            beam_band = (
                fg
                & (wz >= z_bot - 120.0)
                & (wx >= gx0 - 150.0)
                & (wx <= gx1 + 150.0)
                & (wy >= gy0 - 150.0)
                & (wy <= gy1 + 150.0)
            )
            beam_rgb = _delit_albedo_rgb(
                rgb[beam_band] if int(beam_band.sum()) >= 60 else rgb[can_pts_m],
                trimmed_rgb_fn,
            )
            overhead = {
                "kind": "gantry-frame",
                "outerRectMm": [_round_mm(gx0), _round_mm(gy0), _round_mm(gx1), _round_mm(gy1)],
                "beamWidthMm": 300.0,
                "zBottomMm": _round_mm(z_bot),
                "beamHeightMm": 280.0,
                "colorRgb": beam_rgb,
                "cornerPosts": True,
            }
            canopy_bottom_z = z_bot
        else:
            r_grid, rg_x0, rg_y0 = _rasterize_xy(wx[can_pts_m], wy[can_pts_m], cell=90.0, pad_cells=2, close_k=5)
            r_grid = _keep_largest_cc(r_grid)
            # Preserve interior holes before taking convex hull of outer roof contour
            raw_cutouts: List[Dict[str, Any]] = []
            cnts_h, hier_h = cv2.findContours(r_grid.astype(np.uint8), cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
            if hier_h is not None:
                for ci, hinfo in enumerate(hier_h[0]):
                    if hinfo[3] != -1:
                        area_m2 = cv2.contourArea(cnts_h[ci]) * (0.09 ** 2)
                        if area_m2 >= 0.35 and len(raw_cutouts) < 2:
                            (hx, hy), hr = cv2.minEnclosingCircle(cnts_h[ci])
                            raw_cutouts.append({
                                "cxMm": _round_mm(rg_x0 + (hx + 0.5) * 90.0),
                                "cyMm": _round_mm(rg_y0 + (hy + 0.5) * 90.0),
                                "radiusMm": _round_mm(np.clip(hr * 90.0, 320.0, 1050.0)),
                                "rimLed": None,
                            })
            # Convex hull outer roof contour guarantees clean non-self-intersecting solid + interior holes!
            ext_cnts, _ = cv2.findContours(r_grid.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            if ext_cnts:
                rhull = cv2.convexHull(max(ext_cnts, key=cv2.contourArea))
                hull_mask = np.zeros_like(r_grid, dtype=np.uint8)
                cv2.drawContours(hull_mask, [rhull], -1, 1, thickness=-1)
                r_grid = hull_mask
            r_poly = _grid_contour_to_mm(r_grid, rg_x0, rg_y0, 90.0, eps_mm=190.0, smooth_passes=1, min_pts_max=32)
            if r_poly is not None:
                z_bot = float(np.clip(np.percentile(wz[can_pts_m], 25), 2550.0, H_mm - 240.0))
                ra = np.asarray(r_poly, dtype=np.float32)
                r_min_x, r_max_x = float(ra[:, 0].min()), float(ra[:, 0].max())
                r_min_y, r_max_y = float(ra[:, 1].min()), float(ra[:, 1].max())
                if is_manhattan:
                    rx0_m, rx1_m = _round_mm(r_min_x), _round_mm(r_max_x)
                    ry0_m, ry1_m = _round_mm(r_min_y), _round_mm(r_max_y)
                    r_poly = [[rx0_m, ry0_m], [rx1_m, ry0_m], [rx1_m, ry1_m], [rx0_m, ry1_m]]
                rcx, rcy = 0.5 * (r_min_x + r_max_x), 0.5 * (r_min_y + r_max_y)
                rx_half = 0.5 * (r_max_x - r_min_x)
                ry_half = 0.5 * (r_max_y - r_min_y)

                cutouts: List[Dict[str, Any]] = []
                for co in raw_cutouts:
                    cx_c, cy_c, cr_c = float(co["cxMm"]), float(co["cyMm"]), float(co["radiusMm"])
                    if min(rx_half, ry_half) <= cr_c + 340.0:
                        continue
                    ell = ((cx_c - rcx) / max(120.0, rx_half - cr_c - 260.0)) ** 2 + (
                        (cy_c - rcy) / max(120.0, ry_half - cr_c - 260.0)
                    ) ** 2
                    # Only keep genuine interior holes strictly inside the roof footprint
                    if ell > 0.85:
                        continue
                    rim_band = can_pts_m & (np.abs(np.hypot(wx - cx_c, wy - cy_c) - cr_c) <= 220.0)
                    rim_led = bool(rim_band.any() and int((rim_band & (luma > 210)).sum()) >= 6)
                    cutouts.append({
                        "cxMm": _round_mm(cx_c),
                        "cyMm": _round_mm(cy_c),
                        "radiusMm": _round_mm(cr_c),
                        "rimLed": rim_led,
                    })

                # On organic roofs only, punch a skylight oculus when textured olive/green foliage rises into roof band
                if not is_manhattan and not cutouts:
                    tree_pix = fg & fol_mask & (wz >= max(1100.0, z_bot - 1800.0)) & (wz <= H_mm)
                    if (
                        int(tree_pix.sum()) >= 160
                        and float(np.median(lap_abs[tree_pix])) >= 18.0
                        and float(np.percentile(wz[tree_pix], 85)) >= z_bot - 450.0
                    ):
                        cand_tx = float(np.median(wx[tree_pix]))
                        cand_ty = float(np.median(wy[tree_pix]))
                        cand_tr = float(
                            np.clip(
                                np.percentile(np.hypot(wx[tree_pix] - cand_tx, wy[tree_pix] - cand_ty), 80),
                                420.0,
                                880.0,
                            )
                        )
                        if min(rx_half, ry_half) > cand_tr + 340.0:
                            margin_x = max(120.0, rx_half - cand_tr - 260.0)
                            margin_y = max(120.0, ry_half - cand_tr - 260.0)
                            ell = ((cand_tx - rcx) / margin_x) ** 2 + ((cand_ty - rcy) / margin_y) ** 2
                            if 0.85 < ell <= 1.35:
                                s_in = math.sqrt(0.72 / ell)
                                cand_tx = rcx + (cand_tx - rcx) * s_in
                                cand_ty = rcy + (cand_ty - rcy) * s_in
                                ell = 0.72
                            if ell <= 0.85:
                                cutouts.append({
                                    "cxMm": _round_mm(cand_tx),
                                    "cyMm": _round_mm(cand_ty),
                                    "radiusMm": _round_mm(cand_tr),
                                    "rimLed": True,
                                })

                # Prefer exterior fascia rim band when cove LED tints horizontal underside
                fascia_band = (
                    fg
                    & (wz >= z_bot - 60.0)
                    & (wz <= z_bot + 420.0)
                    & (np.abs(wnz) < 0.45)
                    & (wx >= r_min_x - 200.0)
                    & (wx <= r_max_x + 200.0)
                    & (wy >= r_min_y - 200.0)
                    & (wy <= r_max_y + 200.0)
                )
                neutral_fascia = fascia_band & (sat < 90) & (luma > 60)
                can_sat_med = float(np.median(sat[can_pts_m])) if int(can_pts_m.sum()) > 20 else 0.0
                if int(neutral_fascia.sum()) >= 60 and (can_sat_med > 65.0 or int(neutral_fascia.sum()) >= int(0.35 * can_pts_m.sum())):
                    can_rgb = _delit_albedo_rgb(rgb[neutral_fascia], trimmed_rgb_fn)
                elif int(fascia_band.sum()) >= 80 and can_sat_med > 95.0:
                    can_rgb = _delit_albedo_rgb(rgb[fascia_band], trimmed_rgb_fn)
                else:
                    can_rgb = _delit_albedo_rgb(rgb[can_pts_m], trimmed_rgb_fn)

                overhead = {
                    "kind": "flat-roof",
                    "polygonMm": r_poly,
                    "cutouts": cutouts,
                    "zBottomMm": _round_mm(z_bot),
                    "thicknessMm": 240.0,
                    "colorRgb": can_rgb,
                    "ledColorRgb": [1.0, 0.92, 0.72],
                }
                canopy_bottom_z = z_bot

    # ---- Stage 4: Grounded Vertical Walls, Arches, Columns & Counters ----
    structures: List[Dict[str, Any]] = []
    # Compute top height per (X, Y) cell so counters (Z_top <= 1350) cleanly separate from tall walls!
    cell_s = 100.0
    sb_x0 = float(wx[fg].min()) - 2 * cell_s
    sb_y0 = float(wy[fg].min()) - 2 * cell_s
    sb_w = max(8, min(180, int((float(wx[fg].max()) - sb_x0) / cell_s) + 3))
    sb_d = max(8, min(180, int((float(wy[fg].max()) - sb_y0) / cell_s) + 3))
    z_top_map = np.zeros((sb_d, sb_w), dtype=np.float32)
    fg_above = fg & (wz >= fl_h + 120.0) & (wz <= min(canopy_bottom_z, H_mm))
    if fg_above.any():
        gx_a = np.clip(((wx[fg_above] - sb_x0) / cell_s).astype(int), 0, sb_w - 1)
        gy_a = np.clip(((wy[fg_above] - sb_y0) / cell_s).astype(int), 0, sb_d - 1)
        np.maximum.at(z_top_map, (gy_a, gx_a), wz[fg_above])

    # 4A. Counter / Planter Band (Z_top in [fl_h + 320 .. 1380 mm])
    ctr_grid = ((z_top_map >= fl_h + 320.0) & (z_top_map <= 1380.0)).astype(np.uint8)
    ctr_grid = cv2.morphologyEx(ctr_grid, cv2.MORPH_OPEN, np.ones((2, 2), dtype=np.uint8))
    ctr_grid = cv2.morphologyEx(ctr_grid, cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))
    n_ctr, ctr_lbl, ctr_stats, _ = cv2.connectedComponentsWithStats(ctr_grid)
    ctr_ids = sorted(range(1, n_ctr), key=lambda c: int(ctr_stats[c, cv2.CC_STAT_AREA]), reverse=True)
    for cid in ctr_ids:
        area_m2 = int(ctr_stats[cid, cv2.CC_STAT_AREA]) * (cell_s / 1000.0) ** 2
        if area_m2 < 0.25 or len([s for s in structures if s.get("role") == "counter"]) >= 4:
            continue
        cm = ctr_lbl == cid
        gy_c, gx_c = np.where(cm)
        x_lo_c, x_hi_c = sb_x0 + gx_c.min() * cell_s, sb_x0 + (gx_c.max() + 1) * cell_s
        y_lo_c, y_hi_c = sb_y0 + gy_c.min() * cell_s, sb_y0 + (gy_c.max() + 1) * cell_s
        # Grab corresponding pixels in counter band
        px_m = (
            fg
            & (wz >= fl_h + 120.0)
            & (wz <= 1380.0)
            & (wx >= x_lo_c)
            & (wx <= x_hi_c)
            & (wy >= y_lo_c)
            & (wy <= y_hi_c)
        )
        if int(px_m.sum()) < 45:
            continue
        c_ztop = float(np.clip(np.percentile(wz[px_m], 88), fl_h + 450.0, 1220.0))
        c_rgb = _delit_albedo_rgb(rgb[px_m], trimmed_rgb_fn)
        top_m = px_m & (wz >= c_ztop - 180.0)
        t_rgb = _delit_albedo_rgb(rgb[top_m], trimmed_rgb_fn) if int(top_m.sum()) > 12 else c_rgb
        base_led = bool(float((px_m & (wz <= fl_h + 240.0) & (luma > 220)).mean()) > 0.08)

        # Check strict circularity for genuine round planter / pedestal cylinders
        c_xy = np.column_stack([wx[px_m], wy[px_m]])
        bw_c = x_hi_c - x_lo_c
        bd_c = y_hi_c - y_lo_c
        fit_c = _fit_circle_2d(c_xy)
        cm_cnts, _ = cv2.findContours(cm.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        cm_circ = 0.0
        if cm_cnts:
            best_cm = max(cm_cnts, key=cv2.contourArea)
            perim_cm = cv2.arcLength(best_cm, True)
            if perim_cm > 1e-3:
                cm_circ = float(4.0 * math.pi * cv2.contourArea(best_cm) / (perim_cm * perim_cm))
        if (
            fit_c is not None
            and fit_c[3] < 0.085
            and cm_circ >= 0.78
            and max(bw_c, bd_c) / max(1.0, min(bw_c, bd_c)) < 1.32
            and 240.0 <= fit_c[2] <= 860.0
        ):
            fol_m = fg & fol_mask & (wz > c_ztop + 80.0) & (np.hypot(wx - fit_c[0], wy - fit_c[1]) <= fit_c[2] + 350.0)
            has_fol = bool(
                int(fol_m.sum()) >= 140
                and float(np.median(lap_abs[fol_m])) >= 18.0
                and (float(np.percentile(wz[fol_m], 90)) - c_ztop) >= 600.0
            )
            structures.append({
                "kind": "cylinder",
                "role": "counter",
                "cxMm": _round_mm(fit_c[0]),
                "cyMm": _round_mm(fit_c[1]),
                "radiusMm": _round_mm(fit_c[2]),
                "zBottomMm": _round_mm(fl_h),
                "zTopMm": _round_mm(c_ztop),
                "colorRgb": c_rgb,
                "topColorRgb": t_rgb,
                "ledRing": base_led,
                "hasFoliageAbove": has_fol,
                "foliageHeightMm": _round_mm(float(np.percentile(wz[fol_m], 92) - c_ztop)) if has_fol else 0.0,
                "foliageColorRgb": [0.31, 0.42, 0.25],
            })
        else:
            # Convex hull removes pac-man/notched furniture cluster blobs
            cm_hull = np.zeros_like(cm, dtype=np.uint8)
            if cm_cnts:
                cv2.drawContours(cm_hull, [cv2.convexHull(max(cm_cnts, key=cv2.contourArea))], -1, 1, thickness=-1)
            else:
                cm_hull = cm.astype(np.uint8)
            poly = _grid_contour_to_mm(cm_hull, sb_x0, sb_y0, cell_s, eps_mm=130.0, smooth_passes=1, min_pts_max=20)
            if poly is not None:
                pa = _thicken_poly_back(np.asarray(poly, dtype=np.float32), 420.0)
                c_area = abs(_poly_signed_area(pa))
                cbw = float(pa[:, 0].max() - pa[:, 0].min())
                cbd = float(pa[:, 1].max() - pa[:, 1].min())
                rect_ratio = c_area / max(1.0, cbw * cbd)
                if cbw > 120.0 and cbd > 120.0 and ((is_manhattan and rect_ratio >= 0.68) or rect_ratio >= 0.80):
                    rx0_c, rx1_c = _round_mm(pa[:, 0].min()), _round_mm(pa[:, 0].max())
                    ry0_c, ry1_c = _round_mm(pa[:, 1].min()), _round_mm(pa[:, 1].max())
                    c_poly_out = [[rx0_c, ry0_c], [rx1_c, ry0_c], [rx1_c, ry1_c], [rx0_c, ry1_c]]
                else:
                    c_poly_out = [[_round_mm(p[0]), _round_mm(p[1])] for p in pa]
                structures.append({
                    "kind": "extruded-plan",
                    "role": "counter",
                    "polygonMm": c_poly_out,
                    "zBottomMm": _round_mm(fl_h),
                    "zTopMm": _round_mm(c_ztop),
                    "colorRgb": c_rgb,
                    "topColorRgb": t_rgb,
                    "baseLed": base_led,
                })

    # 4B. Tall Wall / Arch / Kiosk / Column Band (Z > fl_h + 160, Z <= canopy_bottom_z)
    # Skip sweeping back-wall ribs if Branch B already reconstructed the full ribbed shell!
    if overhead.get("kind") != "wave-sheet":
        wall_seed = (
            fg
            & (wz >= fl_h + 180.0)
            & (wz <= min(canopy_bottom_z, H_mm - 120.0))
            & (np.abs(wnz) < 0.42)
            & (~depth_edge_wall)
        ).astype(np.uint8)
        wall_seed = cv2.morphologyEx(wall_seed, cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))
        wall_seed = cv2.morphologyEx(wall_seed, cv2.MORPH_OPEN, np.ones((3, 3), dtype=np.uint8))
        n_wc, w_lbl, w_stats, _ = cv2.connectedComponentsWithStats(wall_seed)
        w_ids = sorted(range(1, n_wc), key=lambda c: int(w_stats[c, cv2.CC_STAT_AREA]), reverse=True)
        for cid in w_ids:
            area = int(w_stats[cid, cv2.CC_STAT_AREA])
            if area < 320 or len([s for s in structures if s.get("role") == "wall"]) >= 7:
                continue
            wm = w_lbl == cid
            w_z = wz[wm]
            z_top_w = float(np.percentile(w_z, 93))
            if z_top_w < fl_h + 1350.0:
                continue
            w_xy = np.column_stack([wx[wm], wy[wm]])
            w_nxy = np.column_stack([wnx[wm], wny[wm]])
            w_pix = rgb[wm]
            mid_sel = wm & (wz >= fl_h + 0.2 * (z_top_w - fl_h)) & (wz <= fl_h + 0.78 * (z_top_w - fl_h))
            top_sel = wm & (wz > fl_h + 0.80 * (z_top_w - fl_h))
            body_rgb = _delit_albedo_rgb(rgb[mid_sel] if int(mid_sel.sum()) > 15 else w_pix, trimmed_rgb_fn)
            head_rgb = _delit_albedo_rgb(rgb[top_sel] if int(top_sel.sum()) > 15 else w_pix, trimmed_rgb_fn)

            # 1. Check circular column
            fit_w = _fit_circle_2d(w_xy)
            span_x = float(np.ptp(w_xy[:, 0]))
            span_y = float(np.ptp(w_xy[:, 1]))
            if fit_w is not None and fit_w[3] < 0.13 and 240.0 <= fit_w[2] <= 860.0 and max(span_x, span_y) / max(1.0, min(span_x, span_y)) < 1.45:
                structures.append({
                    "kind": "cylinder",
                    "role": "wall",
                    "cxMm": _round_mm(fit_w[0]),
                    "cyMm": _round_mm(fit_w[1]),
                    "radiusMm": _round_mm(fit_w[2]),
                    "zBottomMm": _round_mm(fl_h),
                    "zTopMm": _round_mm(z_top_w),
                    "colorRgb": body_rgb,
                    "topColorRgb": head_rgb,
                })
                continue

            # 2. Check elevation arch / portal opening
            local_yaw = float(np.degrees(np.arctan2(float(np.median(w_nxy[:, 1])), float(np.median(w_nxy[:, 0])))) + 90.0)
            elev_poly = _check_elevation_arch_void(w_xy, w_z, local_yaw, fl_h)
            if elev_poly is not None:
                glow_arch = bool(float((wm & (luma > 224)).mean()) > 0.04)
                structures.append({
                    "kind": "elevation-wall",
                    "role": "wall",
                    "originMm": [_round_mm(float(np.median(w_xy[:, 0]))), _round_mm(float(np.median(w_xy[:, 1])))],
                    "yawDeg": _round_mm(local_yaw),
                    "elevationPolyUZ": elev_poly,
                    "thicknessMm": 220.0,
                    "zBottomMm": _round_mm(fl_h),
                    "zTopMm": _round_mm(z_top_w),
                    "colorRgb": body_rgb,
                    "rimLed": glow_arch,
                })
                continue

            # 3. Solid measured plan ribbon (straight Manhattan slab OR curved kiosk wall!)
            if is_manhattan and _xy_depth_sagitta_ratio(w_xy) < 0.085:
                rib_poly = _manhattan_wall_rect(w_xy, min_thickness=180.0)
            else:
                rib_poly = _build_ribbon_from_mask_pts(w_xy, w_nxy, thickness_mm=180.0)
            if rib_poly is not None:
                structures.append({
                    "kind": "extruded-plan",
                    "role": "wall",
                    "polygonMm": rib_poly,
                    "zBottomMm": _round_mm(fl_h),
                    "zTopMm": _round_mm(z_top_w),
                    "colorRgb": body_rgb,
                    "headerColorRgb": head_rgb,
                })

    # ---- Stage 5: Finalize Floor Polygon & Interior Albedo (Union with Grounded Footprints) ----
    grounded_pts: List[List[float]] = []
    for s in structures:
        sk = s.get("kind")
        if sk == "extruded-plan":
            for p in s.get("polygonMm", []):
                grounded_pts.append([float(p[0]), float(p[1])])
        elif sk == "cylinder":
            scx, scy, sr = float(s["cxMm"]), float(s["cyMm"]), float(s["radiusMm"])
            for k in range(8):
                ang = 2.0 * math.pi * k / 8.0
                grounded_pts.append([scx + sr * math.cos(ang), scy + sr * math.sin(ang)])
        elif sk == "elevation-wall":
            ox, oy = float(s["originMm"][0]), float(s["originMm"][1])
            half_t = 0.5 * float(s.get("thicknessMm", 220.0))
            us = [float(p[0]) for p in s.get("elevationPolyUZ", [])]
            if us:
                u0, u1 = min(us), max(us)
                rad = math.radians(float(s.get("yawDeg", 0.0)))
                c_r, s_r = math.cos(rad), math.sin(rad)
                for uu in (u0, u1):
                    for vv in (-half_t, half_t):
                        grounded_pts.append([ox + uu * c_r - vv * s_r, oy + uu * s_r + vv * c_r])

    if overhead.get("kind") == "wave-sheet":
        for rib in overhead.get("ribs", []):
            rx = float(rib["xMm"])
            rt = 0.5 * float(rib.get("thicknessMm", 64.0))
            for yv, zv in rib.get("profileYZ", []):
                if float(zv) <= 120.0:
                    grounded_pts.append([rx - rt, float(yv)])
                    grounded_pts.append([rx + rt, float(yv)])
    elif overhead.get("kind") == "gantry-frame":
        gx0, gy0, gx1, gy1 = [float(v) for v in overhead["outerRectMm"]]
        bw_g = float(overhead.get("beamWidthMm", 300.0))
        for px in (gx0, gx0 + bw_g, gx1 - bw_g, gx1):
            for py in (gy0, gy0 + bw_g, gy1 - bw_g, gy1):
                grounded_pts.append([px, py])

    # Active XY bounds from grounded structures + overhead footprint to clip outer hall floor
    active_pts: List[List[float]] = list(grounded_pts)
    if overhead.get("kind") == "flat-roof":
        active_pts.extend([[float(p[0]), float(p[1])] for p in overhead.get("polygonMm", [])])
    elif overhead.get("kind") == "gantry-frame":
        gx0, gy0, gx1, gy1 = [float(v) for v in overhead["outerRectMm"]]
        active_pts.extend([[gx0, gy0], [gx1, gy0], [gx1, gy1], [gx0, gy1]])
    elif overhead.get("kind") == "wave-sheet":
        for row in overhead.get("grid3d", []):
            for p in row:
                active_pts.append([float(p[0]), float(p[1])])
    elif overhead.get("kind") == "hanging-rings":
        for r in overhead.get("rings", []):
            rcx, rcy, rr = float(r["cxMm"]), float(r["cyMm"]), float(r["outerRadiusMm"])
            active_pts.extend([[rcx - rr, rcy - rr], [rcx + rr, rcy + rr]])

    fl_pts_union: List[np.ndarray] = []
    if int(sample_fl.sum()) >= 80:
        fl_use = sample_fl
        if active_pts:
            ap = np.asarray(active_pts, dtype=np.float32)
            sx0, sx1 = float(ap[:, 0].min()) - 650.0, float(ap[:, 0].max()) + 650.0
            sy0, sy1 = float(ap[:, 1].min()) - 650.0, float(ap[:, 1].max()) + 650.0
            clipped = sample_fl & (wx >= sx0) & (wx <= sx1) & (wy >= sy0) & (wy <= sy1)
            if int(clipped.sum()) >= 80:
                fl_use = clipped
                fl_rgb = _delit_albedo_rgb(rgb[fl_use], trimmed_rgb_fn)
        fx_u = wx[fl_use]
        fy_u = wy[fl_use]
        if fx_u.shape[0] > 4000:
            step = max(1, fx_u.shape[0] // 2000)
            fx_u, fy_u = fx_u[::step], fy_u[::step]
        fl_pts_union.append(np.column_stack([fx_u, fy_u]).astype(np.float32))

    if grounded_pts:
        fl_pts_union.append(np.asarray(grounded_pts, dtype=np.float32))

    if fl_pts_union:
        all_fl = np.vstack(fl_pts_union)
        # Filter extreme outliers only for raw floor points? Already clipped to sx0..sx1; compute convex hull directly
        hull_i = cv2.convexHull(all_fl.astype(np.float32)).reshape(-1, 2)
        if hull_i.shape[0] >= 3:
            # Pad outward by +160 mm from hull centroid so no wall/rib ever sits on the slab edge
            centroid = hull_i.mean(axis=0)
            dirs = hull_i - centroid
            lens = np.linalg.norm(dirs, axis=1, keepdims=True)
            padded = hull_i + np.where(lens > 1e-3, dirs / np.maximum(1e-3, lens) * 160.0, 0.0)
            padded = _dedupe_poly(_ensure_ccw(padded.astype(np.float32)), 45.0)
            area = abs(_poly_signed_area(padded))
            bw = float(padded[:, 0].max() - padded[:, 0].min())
            bd = float(padded[:, 1].max() - padded[:, 1].min())
            if bw > 200.0 and bd > 200.0 and (is_manhattan or (area / (bw * bd)) >= 0.84):
                rx0, rx1 = _round_mm(padded[:, 0].min()), _round_mm(padded[:, 0].max())
                ry0, ry1 = _round_mm(padded[:, 1].min()), _round_mm(padded[:, 1].max())
                fl_poly = [[rx0, ry0], [rx1, ry0], [rx1, ry1], [rx0, ry1]]
            else:
                if 3 <= padded.shape[0] <= 18:
                    padded = _chaikin_closed(padded, 1)
                if padded.shape[0] > 28:
                    idx = np.linspace(0, padded.shape[0] - 1, 28).round().astype(int)
                    padded = padded[idx]
                padded = _dedupe_poly(_ensure_ccw(padded), 35.0)
                if padded.shape[0] >= 3:
                    fl_poly = [[_round_mm(p[0]), _round_mm(p[1])] for p in padded]

    fp_arr = np.asarray(fl_poly, dtype=np.float32)
    W_mm = float(np.clip(max(W_mm, float(fp_arr[:, 0].max() - fp_arr[:, 0].min())), 2400.0, 14000.0))
    D_mm = float(np.clip(max(D_mm, float(fp_arr[:, 1].max() - fp_arr[:, 1].min())), 2000.0, 12000.0))

    return {
        "overallMm": {
            "W": int(round(W_mm)),
            "D": int(round(D_mm)),
            "H": int(round(H_mm)),
        },
        "cameraPitchDeg": cam_pitch_deg,
        "cameraYawDeg": round(cam_yaw_deg - align_yaw, 1),
        "fovHDeg": round(fov_h_deg, 1),
        "normalStats": {
            "horizFrac": round(horiz_frac, 3),
            "slopedFrac": round(sloped_frac, 3),
            "vertFrac": round(vert_frac, 3),
        },
        "floor": {
            "polygonMm": fl_poly,
            "thicknessMm": _round_mm(fl_h),
            "raisedPlinth": fl_raised,
            "perimeterLed": fl_led,
            "colorRgb": fl_rgb,
        },
        "overhead": overhead,
        "structures": structures,
        "ledTubes": led_tubes,
    }
