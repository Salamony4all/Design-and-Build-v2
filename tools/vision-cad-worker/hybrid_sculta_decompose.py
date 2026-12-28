"""
Hybrid 1:1 Sculta Mesh Decomposer & Pascal Element Swap Extractor (Option A).

Transforms a metric 360° Hunyuan3D mesh (glTF Y-up meters, min_Y = 0) into:
  1. Crisp unrotated floor slab footprint (`slab.polygonMm`) in Sculta Z-up mm
  2. Clutter-free architectural components (people / trees / chairs / tables /
     stools / sofas / TV stands stripped via VLM + SAM 2.1 Z-buffer-gated masks)
      - Constant sections -> parametric boxes, profiles with voids and cylinders
      - Residual freeform meshes -> feature-protected, floor-closed sub-mesh GLBs in
       EXACT unrotated glTF Y-up meters (zero re-centering!) -> `sculpted_mesh`
  3. Exact 3D swap poses mapped to verified Pascal Commercial Library GLB slugs.

Coordinate Invariant (DO NOT VIOLATE):
  `unsplit_mesh` is in glTF Y-up meters (gx, gy, gz).
  Sculta `load("part.glb")` converts glTF Y-up meters -> Sculta Z-up mm:
      (sx, sy, sz) = (gx * 1000, -gz * 1000, gy * 1000)
  `installBoothLibraryFurniture` converts Sculta Z-up mm -> Pascal glTF Y-up meters:
      (lx, ly, lz) = (xMm / 1000, zMm / 1000, -yMm / 1000)
"""

from __future__ import annotations

import base64
import io
import json
import math
import os
import re
import urllib.request
from typing import Any, Callable, Dict, List, Optional, Tuple

import cv2
import numpy as np
import trimesh
from PIL import Image
from scipy import sparse

from mesh_to_cad import _clamp, _mask_to_ccw_poly_mm, _r1
from hybrid_profiles import fit_band, fit_canopy, fit_fascia, fit_prism, fit_ring, regularize_post_rows

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
OLLAMA_VISION_MODEL = os.environ.get("OLLAMA_VISION_MODEL", "qwen3-vl:8b-instruct")

# Verified Commercial GLB catalog entries (widthM, heightM, depthM)
COMMERCIAL_CATALOG: Dict[str, Tuple[str, float, float, float]] = {
    "tree": ("statement-plant-tropical", 1.14, 1.65, 1.254),
    "plant": ("statement-planter-black", 0.31, 0.432, 0.31),
    "stool": ("hotel-bar-stool-charcoal", 0.548, 1.012, 0.558),
    "armchair": ("lounge-armchair-boucle", 1.004, 0.842, 0.805),
    "chair": ("hotel-dining-chair-shell", 0.47, 0.795, 0.556),
    "sofa": ("lounge-sofa-3seat-ecru", 2.214, 1.005, 0.868),
    "table_round": ("meeting-table-round", 1.264, 0.762, 1.264),
    "table_rect": ("meeting-table-rect-2m", 2.0, 0.77, 1.0),
    "coffee_round": ("coffee-table-round-glass", 0.914, 0.47, 0.914),
    "coffee_rect": ("coffee-table-walnut", 1.1, 0.4, 0.5),
    "tv_stand": ("tv-display-stand", 1.24, 0.74, 0.205),
    "tv": ("tv-display-65", 1.45, .874, .224),
    "shelving": ("shelving-steel-oak", .847, 2.015, .431),
    "whiteboard": ("whiteboard-mobile", .57, 1.85, 1.651),
}

ALLOWED_LABELS = {
    "person",
    "tree",
    "plant",
    "stool",
    "armchair",
    "chair",
    "sofa",
    "table",
    "coffee_table",
    "counter",
    "tv_stand",
    "tv", "shelving", "whiteboard",
}

def _gltf_to_sculta_mm(V_gltf: np.ndarray) -> np.ndarray:
    """Exact inverse of Sculta's glTF import: (sx, sy, sz) = (gx*1000, -gz*1000, gy*1000)."""
    out = np.empty_like(V_gltf, dtype=np.float64)
    out[:, 0] = V_gltf[:, 0] * 1000.0
    out[:, 1] = -V_gltf[:, 2] * 1000.0
    out[:, 2] = V_gltf[:, 1] * 1000.0
    return out


def _bbox_iou(a: List[float], b: List[float]) -> float:
    ix0 = max(a[0], b[0])
    iy0 = max(a[1], b[1])
    ix1 = min(a[2], b[2])
    iy1 = min(a[3], b[3])
    iw = max(0.0, ix1 - ix0)
    ih = max(0.0, iy1 - iy0)
    inter = iw * ih
    if inter <= 0.0:
        return 0.0
    ua = max(1e-6, (a[2] - a[0]) * (a[3] - a[1]))
    ub = max(1e-6, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / max(1e-6, ua + ub - inter)


def _normalize_bbox(raw: Any) -> Optional[List[float]]:
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        return None
    try:
        vals = [float(v) for v in raw]
    except Exception:
        return None
    if any(not math.isfinite(v) for v in vals):
        return None
    if max(abs(v) for v in vals) > 1.5:
        vals = [v / 1000.0 for v in vals]
    x0, y0 = min(vals[0], vals[2]), min(vals[1], vals[3])
    x1, y1 = max(vals[0], vals[2]), max(vals[1], vals[3])
    x0 = float(np.clip(x0, 0.0, 0.99))
    y0 = float(np.clip(y0, 0.0, 0.99))
    x1 = float(np.clip(x1, 0.01, 1.0))
    y1 = float(np.clip(y1, 0.01, 1.0))
    bw, bh = x1 - x0, y1 - y0
    if bw < 0.015 or bh < 0.015:
        return None
    if bw > 0.60 and bh > 0.60:
        return None
    return [x0, y0, x1, y1]


def _normalize_label(raw: Any) -> Optional[str]:
    if not isinstance(raw, str):
        return None
    s = raw.strip().lower().replace("-", "_").replace(" ", "_")
    if s in ALLOWED_LABELS:
        return s
    if any(k in s for k in ("people", "human", "man", "woman", "visitor", "staff", "host")):
        return "person"
    if "olive" in s or "ficus" in s or "palm" in s or "tree" in s:
        return "tree"
    if any(k in s for k in ("plant", "foliage", "cactus", "bush", "shrub", "greenery")):
        return "plant"
    if "bar_stool" in s or "barstool" in s or "stool" in s or "pouf" in s:
        return "stool"
    if "armchair" in s or "lounge_chair" in s:
        return "armchair"
    if "chair" in s or "seat" in s:
        return "chair"
    if "sofa" in s or "couch" in s or "settee" in s or "loveseat" in s:
        return "sofa"
    if "counter" in s or "reception_desk" in s:
        return "counter"
    if "coffee" in s or "side_table" in s:
        return "coffee_table"
    if "table" in s:
        return "table"
    if "tv_stand" in s or "display_stand" in s:
        return "tv_stand"
    if "television" in s or s in ("wall_tv", "television", "tv_screen", "monitor", "wall_mounted_tv"):
        return "tv"
    return None


_PHOTO_QUERY = (
    "Detect people, reception counters, individual chairs, tables, potted plants, television screens and sofas. "
    "Label fixed reception desks as counter, not table. Exclude printed images of objects. "
    "Output a JSON array of objects with bbox_2d and label. Use coordinates normalized to 0-1000. "
    "Do not include people on printed graphics."
)


def _photo_detections(content):
    """Retain complete instances even if the final JSON object was truncated."""
    out = []
    for match in re.finditer(r"\{[^{}]{1,400}\}", content):
        try:
            obj = json.loads(match.group())
        except ValueError:
            continue
        label = _normalize_label(obj.get("label"))
        bounds = _normalize_bbox(obj.get("bbox_2d", obj.get("bbox2d")))
        if not label or not bounds:
            continue
        w, h = bounds[2]-bounds[0], bounds[3]-bounds[1]
        if (label == "person" and (h < .09 or h < w)) or (label == "chair" and h < .065):
            continue
        if label in ("table","sofa") and (w > .4 or h > .32 or h < .05):
            continue
        if any(_bbox_iou(bounds, o["bbox2d"]) > .68 for o in out):
            continue
        out.append(dict(label=label, bbox2d=bounds, source="vlm"))
        if len(out) == 16:
            break
    return out


_CONTROL_QUERY = (
    "Detect all people, chairs, tables, potted plants, television screens and sofas in this image. "
    "Output a JSON array of objects with bbox_2d and label. Use coordinates normalized to 0-1000. "
    "Do not include people on printed graphics."
)


def _detect_swappable_objects_vlm(crop_rgb: np.ndarray, query: str = _PHOTO_QUERY) -> List[Dict[str, Any]]:
    """Use native visual grounding and release the GPU before mask inference."""
    try:
        im = Image.fromarray(crop_rgb, "RGB")
        im.thumbnail((768,768),Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=95)
        payload = {
            "model": OLLAMA_VISION_MODEL, "stream": False, "think": False, "keep_alive": 0,
            "options": {"temperature": 0., "num_predict": 520},
            "messages": [{"role":"user","content":query,
                          "images":[base64.b64encode(buf.getvalue()).decode("ascii")]}],
        }
        req = urllib.request.Request(f"{OLLAMA_URL}/api/chat", data=json.dumps(payload).encode(),
                                     headers={"Content-Type":"application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=60) as resp:
            return _photo_detections(json.load(resp)["message"]["content"])
    except Exception as exc:
        print(f"[hybrid-sculta] Local object detection unavailable: {exc}")
        return []


def _detect_green_foliage_boxes(
    crop_rgb: np.ndarray,
    crop_alpha: np.ndarray,
) -> List[Dict[str, Any]]:
    """Deterministic HSV + RGB green foliage fallback for missed trees/plants."""
    h, w = crop_rgb.shape[:2]
    fg = crop_alpha > 140
    px = crop_rgb.astype(np.int16)
    hsv = cv2.cvtColor(crop_rgb, cv2.COLOR_RGB2HSV)
    # Cover vivid plants AND muted olive-green foliage
    vivid_green = (px[..., 1] > px[..., 0] + 10) & (px[..., 1] > px[..., 2] + 10) & (px[..., 1] > 40)
    olive_green = (
        (hsv[..., 0] >= 26)
        & (hsv[..., 0] <= 88)
        & (hsv[..., 1] >= 42)
        & (hsv[..., 2] >= 35)
        & (hsv[..., 2] <= 200)
        & (px[..., 1] >= px[..., 0] - 4)
        & (px[..., 1] >= px[..., 2] + 8)
    )
    gmask = (fg & (vivid_green | olive_green)).astype(np.uint8)
    gmask = cv2.morphologyEx(gmask, cv2.MORPH_OPEN, np.ones((5, 5), dtype=np.uint8))
    gmask = cv2.morphologyEx(gmask, cv2.MORPH_CLOSE, np.ones((9, 9), dtype=np.uint8))

    nc, _, stats, _ = cv2.connectedComponentsWithStats(gmask)
    min_area = max(180.0, 0.004 * w * h)
    out: List[Dict[str, Any]] = []
    for cid in range(1, nc):
        area = float(stats[cid, cv2.CC_STAT_AREA])
        if area < min_area:
            continue
        x0 = float(stats[cid, cv2.CC_STAT_LEFT]) / float(w)
        y0 = float(stats[cid, cv2.CC_STAT_TOP]) / float(h)
        bw = float(stats[cid, cv2.CC_STAT_WIDTH]) / float(w)
        bh = float(stats[cid, cv2.CC_STAT_HEIGHT]) / float(h)
        if bw > 0.55 and bh > 0.55:
            continue
        lbl = "tree" if bh >= 0.24 else "plant"
        out.append({"label": lbl, "bbox2d": [x0, y0, min(1.0, x0 + bw), min(1.0, y0 + bh)], "source": "green"})
    return out


def _taubin_fairing(
    V: np.ndarray,
    F: np.ndarray,
    lambda_f: float = 0.45,
    mu_f: float = -0.47,
    iterations: int = 8,
) -> np.ndarray:
    """
    Fast vectorized sparse Taubin smoothing (shrink-free surface fairing).
    Eliminates Hunyuan3D surface pockmarks while preserving arch/wave silhouettes.
    """
    n_v = len(V)
    if n_v < 12 or len(F) < 4:
        return V
    i0, i1, i2 = F[:, 0], F[:, 1], F[:, 2]
    rows = np.concatenate([i0, i1, i1, i2, i2, i0])
    cols = np.concatenate([i1, i0, i2, i1, i0, i2])
    data = np.ones(len(rows), dtype=np.float64)
    A = sparse.coo_matrix((data, (rows, cols)), shape=(n_v, n_v)).tocsr()
    A.data[:] = 1.0  # binary adjacency
    deg = np.asarray(A.sum(axis=1)).ravel()
    inv_deg = np.where(deg > 0, 1.0 / deg, 0.0)
    W_norm = sparse.diags(inv_deg) @ A
    # Never fair across a boundary, structural corner or non-manifold edge.
    # Adjacent triangles share their edge when their dihedral is small.
    edges = np.sort(np.column_stack((np.concatenate([i0, i1, i2]), np.concatenate([i1, i2, i0]))), axis=1)
    order = np.lexsort((edges[:, 1], edges[:, 0]))
    edges = edges[order]
    starts = np.r_[0, np.flatnonzero(np.any(np.diff(edges, axis=0), axis=1)) + 1]
    counts = np.diff(np.r_[starts, len(edges)])
    nn = np.cross(V[i1] - V[i0], V[i2] - V[i0])
    nn /= np.maximum(1e-12, np.linalg.norm(nn, axis=1))[:, None]
    pairs = starts[counts == 2]
    cos = np.sum(nn[order[pairs] % len(F)] * nn[order[pairs+1] % len(F)], axis=1)
    sharp = np.r_[starts[counts != 2], pairs[cos < math.cos(math.radians(32))]]
    has_nbr = deg > 0
    has_nbr[edges[sharp].ravel()] = False

    X = V.astype(np.float64).copy()
    for _ in range(iterations):
        avg = W_norm @ X
        X[has_nbr] = X[has_nbr] + lambda_f * (avg[has_nbr] - X[has_nbr])
        avg = W_norm @ X
        X[has_nbr] = X[has_nbr] + mu_f * (avg[has_nbr] - X[has_nbr])
    # Vertices are in metres. Bound movement independently of tessellation.
    delta = X - V
    limit = np.minimum(1.0, 0.008 / np.maximum(1e-12, np.linalg.norm(delta, axis=1)))
    return V + delta * limit[:, None]


def remove_subfloor_debris(mesh: trimesh.Trimesh) -> trimesh.Trimesh:
    """Discard only isolated generation debris beneath a supported platform.

    Work in the unscaled Y-up frame. A gap in the vertex heights alone is
    insufficient on low-poly geometry: reject it if a single face spans it.
    Require opposing broad horizontal surfaces for the platform itself, so a
    post, recessed base or low furniture cannot become the new floor datum.
    """
    vertices = np.asarray(mesh.vertices)
    if len(vertices) < 4:
        return mesh
    width, height, depth = np.ptp(vertices, axis=0)
    if min(width, height, depth) <= 0:
        return mesh
    y = np.sort(vertices[:, 1])
    gaps = np.diff(y)
    candidates = np.flatnonzero((gaps > 0.055 * height) & ((y[1:] - y[0]) < 0.36 * height))
    if not len(candidates):
        return mesh
    faces = np.asarray(mesh.faces)
    tri_y = vertices[faces, 1]
    areas = mesh.area_faces
    normals_y = mesh.face_normals[:, 1]
    for i in candidates[::-1]:
        datum = y[i+1]
        below = tri_y < datum
        debris = below.all(1)
        if np.any(below.any(1) != debris) or areas[debris].sum() > 0.04 * areas.sum():
            continue
        z = (tri_y.mean(1) - datum) / height
        underside = (z >= -1e-6) & (z <= 0.018) & (normals_y < -0.95)
        top = (z >= 0.004) & (z <= 0.11) & (normals_y > 0.95)
        if areas[underside].sum() < 0.55 * width * depth or areas[top].sum() < 0.35 * width * depth:
            continue
        result = mesh.copy()
        result.update_faces(~debris)
        result.remove_unreferenced_vertices()
        return result
    return mesh


def _deck_height(normals, centers, areas, width, depth, height):
    """Measure the largest low, level walkable surface in Z-up millimetres.

    Weight by projected area, since the generator triangulates the perimeter
    much more densely than the deck. Require a broad underside as well: in a
    booth with no measured deck, low furniture must not set the datum.
    """
    z, up = centers[:, 2], normals[:, 2]
    footprint = width * depth
    cap = min(600., 0.13 * height)
    use = (up > 0.92) & (z >= 25) & (z <= cap)
    if not use.any():
        return 90
    levels = z[use]
    weights = areas[use] * up[use]
    spectrum = np.bincount(np.rint(levels).astype(int), weights=weights)
    peak = np.convolve(spectrum, np.ones(25), mode='same').argmax()
    near = np.abs(levels - peak) <= 22
    if weights[near].sum() < 0.14 * footprint:
        return 90
    order = np.argsort(levels[near])
    cumulative = np.cumsum(weights[near][order])
    measured = levels[near][order[np.searchsorted(cumulative, cumulative[-1] / 2)]]
    below = (up < -0.90) & (z < measured - 12)
    if areas[below].sum() < 0.24 * footprint:
        return 90
    return max(40, int(round(measured)))


def _straight_deck(mask, origin, cell, samples):
    """Regularize a densely sampled, nearly rectangular platform.

    The envelope must be supported along all four sides. Trim only isolated
    spikes and reject material recesses. Sparse exact CAD goes through the
    ordinary contour fit so even small deliberate rebates remain editable.
    """
    if len(samples) < 100:
        return None
    ranges = []
    for axis in (0, 1):
        support = mask.sum(axis=axis)
        index = np.flatnonzero(support >= max(3., 0.10 * support.max()))
        if len(index) < 20:
            return None
        ranges.append((int(index[0]), int(index[-1])))
    (x0, x1), (y0, y1) = ranges
    inside = mask[y0:y1+1, x0:x1+1]
    if inside.mean() < 0.948 or inside.sum() < 0.995 * mask.sum():
        return None
    # Missing internal runs are aisles or notches, not edge noise.
    border = max(3, int(round(min(inside.shape) * 0.065)))
    if not inside[border:-border, border:-border].all():
        return None
    limits = origin[:, None] + np.asarray(ranges) * cell
    for axis in (0, 1):
        for i in (0, 1):
            values = samples[:, axis]
            at_edge = np.abs(values - limits[axis, i]) <= cell
            if at_edge.any():
                limits[axis, i] = np.median(values[at_edge])
    (l, r), (b, t) = limits
    return np.array([[l, b], [r, b], [r, t], [l, t]])


def _extract_unrotated_slab_polygon(
    Vs: np.ndarray,
    F: np.ndarray,
    fn_s: np.ndarray,
    fc_s: np.ndarray,
    overall_w: float,
    overall_d: float,
    floor_h: float = 90.0,
) -> List[List[float]]:
    """Extracts crisp unrotated floor slab polygon in Sculta Z-up mm."""
    xmin, ymin = float(Vs[:, 0].min()), float(Vs[:, 1].min())
    xmax, ymax = float(Vs[:, 0].max()), float(Vs[:, 1].max())
    vox = max(5.0, float(max(xmax - xmin, ymax - ymin)) / 720.0)
    # More empty cells than the morphology kernel radius on all four sides.
    pad = 12 * vox
    x0_mm, y0_mm = xmin - pad, ymin - pad
    nx = max(16, int(math.ceil((xmax - xmin + 2 * pad) / vox)) + 1)
    ny = max(16, int(math.ceil((ymax - ymin + 2 * pad) / vox)) + 1)

    fl_mask = np.zeros((ny, nx), dtype=np.uint8)
    fl_idx = np.where(fc_s[:, 2] <= floor_h + 55.0)[0]
    if len(fl_idx) > 0:
        tri_xy = Vs[F[fl_idx], :2]
        tri_px = np.rint((tri_xy - [x0_mm, y0_mm]) / vox).astype(np.int32)
        for t in tri_px:
            cv2.fillConvexPoly(fl_mask, t, 1)

    low_pts = Vs[Vs[:, 2] <= floor_h + 55.0]
    if len(low_pts) > 20:
        lx = np.rint((low_pts[:, 0] - x0_mm) / vox).astype(np.int32)
        ly = np.rint((low_pts[:, 1] - y0_mm) / vox).astype(np.int32)
        fl_mask[ly, lx] = 1

    fl_closed = cv2.morphologyEx(fl_mask, cv2.MORPH_CLOSE, np.ones((9, 9), dtype=np.uint8),
                               borderType=cv2.BORDER_CONSTANT, borderValue=0)
    cnts, _ = cv2.findContours(fl_closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if cnts:
        cv2.drawContours(fl_closed, cnts, -1, 1, thickness=-1)
    # A thin low skirt can share vertices with the platform. Exclude its
    # exposed top only where it has no supporting deck above it.
    if floor_h >= 100:
        low_cap = np.zeros_like(fl_mask)
        for select, value in [((fn_s[:, 2] > 0.7) & (fc_s[:, 2] < floor_h * 0.60), 1),
                              (np.abs(fc_s[:, 2] - floor_h) < 40, 0)]:
            for tri in np.rint((Vs[F[select], :2] - [x0_mm, y0_mm]) / vox).astype(np.int32):
                cv2.fillConvexPoly(low_cap, tri, value)
        if low_cap.sum() < 0.12 * fl_closed.sum():
            fl_closed[low_cap > 0] = 0
    # Shave thin foreground skirt triangles before finding the main slab.
    fl_closed = cv2.morphologyEx(fl_closed, cv2.MORPH_OPEN, np.ones((5, 5), dtype=np.uint8))

    # Keep largest component
    nc, lbl, stats, _ = cv2.connectedComponentsWithStats(fl_closed)
    if nc > 1:
        best_c = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        fl_closed = (lbl == best_c).astype(np.uint8)

    area_mm2 = float(fl_closed.sum()) * vox * vox
    bbox_area = max(1.0, overall_w * overall_d)
    poly: Optional[List[List[float]]] = None
    if area_mm2 >= 0.35 * bbox_area:
        cnts_r, _ = cv2.findContours(fl_closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if cnts_r:
            best_cnt = max(cnts_r, key=cv2.contourArea)
            origin = np.array([x0_mm, y0_mm])
            ring = _straight_deck(fl_closed, origin, vox, low_pts[:, :2])
            if ring is None:
                ring = fit_ring(best_cnt, origin, vox, low_pts[:, :2], limit=48)
            if ring is not None:
                poly = np.round(ring, 1).tolist()
        if not poly:
            poly = _mask_to_ccw_poly_mm(fl_closed, x0_mm, y0_mm, vox, eps_mm=max(80.0, vox * 1.4), max_pts=40)

    if not poly or len(poly) < 3:
        # Fallback to full 2D convex hull of booth mesh (guaranteed >= 0.35 * W * D footprint)
        pts_2d = Vs[:, :2].astype(np.float32)
        if len(pts_2d) >= 3:
            hull = cv2.convexHull(pts_2d)
            approx = cv2.approxPolyDP(hull, epsilon=max(80.0, min(overall_w, overall_d) * 0.02), closed=True)
            pts_h = approx.reshape(-1, 2)
            if len(pts_h) >= 3:
                poly = [[_r1(float(p[0])), _r1(float(p[1]))] for p in pts_h[:32]]
    if not poly or len(poly) < 3:
        hw, hd = 0.5 * overall_w, 0.5 * overall_d
        poly = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]

    # Enforce strict CCW winding
    s_area = 0.0
    for i in range(len(poly)):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % len(poly)]
        s_area += x1 * y2 - x2 * y1
    if s_area < 0:
        poly = list(reversed(poly))
    return poly


def _map_to_commercial_slug(
    label: str,
    size_x: float,
    size_y: float,
    size_z: float,
) -> Optional[Tuple[str, float, float, float]]:
    if label == "person":
        return None
    aspect = max(size_x, size_y) / max(100.0, min(size_x, size_y))
    if label == "tree":
        return COMMERCIAL_CATALOG["tree" if size_z >= 1100.0 else "plant"]
    if label == "plant":
        return COMMERCIAL_CATALOG["tree" if size_z >= 1350.0 else "plant"]
    if label == "table":
        return COMMERCIAL_CATALOG["table_round" if aspect < 1.35 else "table_rect"]
    if label == "coffee_table":
        return COMMERCIAL_CATALOG["coffee_round" if aspect < 1.35 else "coffee_rect"]
    return COMMERCIAL_CATALOG.get(label)


def _seat_component(vertices, faces, floor_mm):
    """Close a component above deck noise without copying neighbouring floor patches.

    Cut just above the segmentation band. Extend the new cap below the final
    bisector so Sculta can trim it flush even at low floating-point precision.
    Keep the remeshing fallback for open source boundaries away from the deck.
    """
    from vtkmodules.vtkCommonCore import vtkPoints
    from vtkmodules.vtkCommonDataModel import vtkCellArray, vtkPlane, vtkPlaneCollection, vtkPolyData
    from vtkmodules.vtkFiltersGeneral import vtkClipClosedSurface
    from vtkmodules.util.numpy_support import numpy_to_vtk, numpy_to_vtkIdTypeArray, vtk_to_numpy

    ids, inv = np.unique(faces, return_inverse=True)
    v = np.ascontiguousarray(vertices[ids], dtype=np.float64)
    f = inv.reshape(-1, 3)
    edges, counts = np.unique(np.sort(f[:, [[0,1],[1,2],[2,0]]].reshape(-1,2), axis=1),
                               axis=0, return_counts=True)
    rim = edges[counts == 1]
    if not len(rim):
        return None
    height = floor_mm * .001
    cut = max(height + .032, v[rim, 1].max() + .0002)
    if cut > height + .095 or cut > v[:, 1].max() - .08:
        return None
    points, cells = vtkPoints(), vtkCellArray()
    points.SetData(numpy_to_vtk(v, deep=True))
    cells.SetData(3, numpy_to_vtkIdTypeArray(f.ravel().astype(np.int64), deep=True))
    poly = vtkPolyData()
    poly.SetPoints(points)
    poly.SetPolys(cells)
    plane = vtkPlane()
    plane.SetNormal(0, 1, 0)
    plane.SetOrigin(0, cut, 0)
    planes = vtkPlaneCollection()
    planes.AddItem(plane)
    clip = vtkClipClosedSurface()
    clip.SetInputData(poly)
    clip.SetClippingPlanes(planes)
    clip.SetTolerance(1e-7)
    clip.Update()
    result = clip.GetOutput()
    if not result.GetNumberOfPolys():
        return None
    coords = vtk_to_numpy(result.GetPoints().GetData()).copy()
    triangles = vtk_to_numpy(result.GetPolys().GetConnectivityArray()).copy()
    if triangles.size != 3 * result.GetNumberOfPolys():
        return None
    coords[coords[:, 1] <= cut + 1e-7, 1] = height - .004
    capped = trimesh.Trimesh(coords, triangles.reshape(-1, 3), process=False)
    if not capped.nondegenerate_faces().all():
        return None
    return capped


def _export_submesh_glb_b64(V_gltf: np.ndarray, F_sub: np.ndarray) -> Tuple[str, int]:
    """Exports an isolated un-recentered sub-mesh (exact glTF Y-up meters) as base64 GLB."""
    uniq, inv = np.unique(F_sub, return_inverse=True)
    V_local = np.ascontiguousarray(V_gltf[uniq], dtype=np.float64)
    F_local = np.ascontiguousarray(inv.reshape(-1, 3), dtype=np.int64)
    sub = trimesh.Trimesh(vertices=V_local, faces=F_local, process=False)
    # Remove degenerate/unreferenced safely
    try:
        sub.update_faces(sub.nondegenerate_faces())
        sub.remove_unreferenced_vertices()
    except Exception:
        pass
    glb_bytes = sub.export(file_type="glb")
    if not isinstance(glb_bytes, (bytes, bytearray)):
        buf = io.BytesIO()
        sub.export(buf, file_type="glb")
        glb_bytes = buf.getvalue()
    return base64.b64encode(bytes(glb_bytes)).decode("ascii"), int(len(sub.faces))


def extract_hybrid_sculta_from_mesh(
    mesh: trimesh.Trimesh,
    crop_rgb: np.ndarray,
    crop_alpha: np.ndarray,
    proj_params: Dict[str, Any],
    overall_mm: Dict[str, Any],
    segment_boxes_fn: Optional[Callable[[Image.Image, List[List[float]]], List[np.ndarray]]] = None,
    semantic_plan=None,
) -> Dict[str, Any]:
    """
    Main entry point: converts unsplit metric Hunyuan3D mesh into:
      - Unrotated crisp floor slab polygon
      - Stripped clutter records + verified Pascal Commercial Library swap poses
      - Clean isolated architectural parts (planar_box or Taubin-faired sculpted_mesh GLBs)
    """
    V_gltf = np.asarray(mesh.vertices, dtype=np.float64)
    F = np.asarray(mesh.faces, dtype=np.int32)
    n_faces = len(F)
    if n_faces < 4:
        raise ValueError("Mesh has too few faces for hybrid decomposition.")

    Vs = _gltf_to_sculta_mm(V_gltf)
    p0s, p1s, p2s = Vs[F[:, 0]], Vs[F[:, 1]], Vs[F[:, 2]]
    cross_s = np.cross(p1s - p0s, p2s - p0s)
    dbl_area = np.linalg.norm(cross_s, axis=1)
    fn_s = cross_s / np.maximum(1e-7, dbl_area[:, None])
    tri_area_s = 0.5 * dbl_area
    fc_s = (p0s + p1s + p2s) / 3.0

    # Signed volume is invariant to tessellation. Counting unit normals can
    # flip an entire concave pavilion when its interior has denser triangles.
    mesh_center_s = 0.5 * (Vs.min(axis=0) + Vs.max(axis=0))
    if np.einsum("ij,ij->", cross_s, fc_s - mesh_center_s) < 0.0:
        fn_s = -fn_s

    overall_w = float(overall_mm.get("W", max(1000.0, float(Vs[:, 0].max() - Vs[:, 0].min()))))
    overall_d = float(overall_mm.get("D", max(1000.0, float(Vs[:, 1].max() - Vs[:, 1].min()))))
    overall_h = float(overall_mm.get("H", max(1200.0, float(Vs[:, 2].max() - Vs[:, 2].min()))))
    floor_h = _deck_height(fn_s, fc_s, tri_area_s, overall_w, overall_d, overall_h)

    # ---- Step 1: Project all triangles into crop_rgb using exact proj_params ----
    ch, cw = crop_rgb.shape[:2]
    R_p = np.asarray(proj_params["R"], dtype=np.float32)
    center_p = np.asarray(proj_params["center"], dtype=np.float32)
    span_p = float(proj_params["span"])
    d_cam = float(proj_params["d_cam"])
    rx0, rx1 = float(proj_params["rx0"]), float(proj_params["rx1"])
    ry0, ry1 = float(proj_params["ry0"]), float(proj_params["ry1"])
    dx_p = max(1e-5, rx1 - rx0)
    dy_p = max(1e-5, ry1 - ry0)

    fc_gltf = (V_gltf[F[:, 0]] + V_gltf[F[:, 1]] + V_gltf[F[:, 2]]) / 3.0
    fc_cam = (fc_gltf.astype(np.float32) - center_p[None, :]) @ R_p.T
    fc_z_cam = np.maximum(0.4 * span_p, d_cam - fc_cam[:, 2])
    fc_px = fc_cam[:, 0] / fc_z_cam
    fc_py = fc_cam[:, 1] / fc_z_cam
    u01 = (fc_px - rx0) / dx_p
    v01 = (fc_py - ry0) / dy_p
    in_frame = (u01 >= 0.0) & (u01 <= 1.0) & (v01 >= 0.0) & (v01 <= 1.0)
    tx = np.clip((u01 * (cw - 1)).astype(np.int32), 0, cw - 1)
    ty = np.clip(((1.0 - v01) * (ch - 1)).astype(np.int32), 0, ch - 1)

    gx = np.clip(((fc_px - rx0) / dx_p * 191.0).astype(np.int32), 0, 191)
    gy = np.clip(((ry1 - fc_py) / dy_p * 191.0).astype(np.int32), 0, 191)
    zbuf = np.full((192, 192), -1e9, dtype=np.float32)
    if in_frame.any():
        np.maximum.at(zbuf, (gy[in_frame], gx[in_frame]), fc_cam[in_frame, 2])
    z_span = max(1e-4, float(np.percentile(fc_cam[:, 2], 99) - np.percentile(fc_cam[:, 2], 1)))

    # Direct mesh imports have no pre-generation pass.
    conditioned = semantic_plan is not None
    if semantic_plan is None:
        from hybrid_semantic import prepare
        semantic_plan = prepare(crop_rgb, crop_alpha, segment_boxes_fn, condition=False)
    det_objs = semantic_plan.detections
    evidence = semantic_plan.evidence

    ws_cell = 100.0
    ws_x0 = float(Vs[:, 0].min()) - ws_cell
    ws_y0 = float(Vs[:, 1].min()) - ws_cell
    ws_nx = max(4, int(math.ceil((float(Vs[:, 0].max()) - ws_x0 + ws_cell) / ws_cell)) + 1)
    ws_ny = max(4, int(math.ceil((float(Vs[:, 1].max()) - ws_y0 + ws_cell) / ws_cell)) + 1)
    col_max_z = np.zeros((ws_ny, ws_nx), dtype=np.float32)
    vx_i = np.clip(((Vs[:, 0] - ws_x0) / ws_cell).astype(np.int32), 0, ws_nx - 1)
    vy_i = np.clip(((Vs[:, 1] - ws_y0) / ws_cell).astype(np.int32), 0, ws_ny - 1)
    np.maximum.at(col_max_z, (vy_i, vx_i), Vs[:, 2].astype(np.float32))
    # Dilate slightly (3x3) to cover thin vertical slat faces adjacent to tall wall columns
    col_max_z_dil = cv2.dilate(col_max_z, np.ones((3, 3), dtype=np.uint8))
    fc_xi = np.clip(((fc_s[:, 0] - ws_x0) / ws_cell).astype(np.int32), 0, ws_nx - 1)
    fc_yi = np.clip(((fc_s[:, 1] - ws_y0) / ws_cell).astype(np.int32), 0, ws_ny - 1)
    is_wall_shield = (col_max_z_dil[fc_yi, fc_xi] >= 0.72 * overall_h) & (np.abs(fn_s[:, 2]) < 0.45)

    arch_mask = np.ones(n_faces, dtype=bool)
    stripped_objects: List[Dict[str, Any]] = []
    furniture_swaps: List[Dict[str, Any]] = []
    from hybrid_screens import mounted_screens
    furniture_swaps.extend(mounted_screens(crop_rgb,crop_alpha,V_gltf,F,proj_params,floor_h)[:12])
    min_keep_faces = int(0.45 * n_faces)
    booth_xy_area = max(1.0, overall_w * overall_d)

    from hybrid_photo import visible_faces
    visible = visible_faces(V_gltf,F,proj_params,(ch,cw),tx,ty,fc_z_cam) if evidence else None
    for idx_o, (obj, m2d) in enumerate(evidence):
        # Occluded seats are matched to low components after decomposition.
        # A person's ray now hits the reconstructed background. Cutting that
        # surface would punch a hole in the wall behind the former occluder.
        if conditioned and obj['label'] == 'person' and np.any(m2d & semantic_plan.people):
            continue
        if obj['label'] in ('counter','chair','table','plant','tree'):
            continue
        if m2d.shape != (ch, cw):
            m2d = cv2.resize(m2d.astype(np.uint8), (cw, ch), interpolation=cv2.INTER_NEAREST) > 0
        if int(m2d.sum()) < 24:
            continue
        label = obj["label"]
        is_tree = label in ("tree", "plant")
        hit_2d = in_frame & m2d[ty, tx] & (fc_s[:, 2] > floor_h + 25.0)
        if not is_tree:
            hit_2d &= fc_s[:, 2] < 0.85 * overall_h
        # Foreground Z-buffer gate (higher fc_cam[:, 2] = closer to camera)
        fg_hits = hit_2d & visible & (fc_cam[:, 2] >= zbuf[gy, gx] - 0.14 * z_span)
        if not is_tree and label != "tv":
            fg_hits &= ~is_wall_shield
        if int(fg_hits.sum()) < 18:
            continue

        # Tight depth cluster around median foreground depth (never punch through walls behind object)
        if label == "tree":
            depth_tol_m = 0.75
        elif label in ("table", "coffee_table", "sofa"):
            depth_tol_m = 0.55
        else:
            depth_tol_m = 0.38
        med_z_cam = float(np.median(fc_cam[fg_hits, 2]))
        fg_cluster = fg_hits & (np.abs(fc_cam[:, 2] - med_z_cam) <= depth_tol_m)
        if not is_tree and label != "tv":
            fg_cluster &= ~is_wall_shield
        if int(fg_cluster.sum()) < 14:
            continue

        pts_obj = fc_s[fg_cluster]
        ox0, ox1 = np.percentile(pts_obj[:, 0], [5, 95])
        oy0, oy1 = np.percentile(pts_obj[:, 1], [5, 95])
        oz0, oz1 = np.percentile(pts_obj[:, 2], [3, 97])
        sx_o = float(ox1 - ox0)
        sy_o = float(oy1 - oy0)
        sz_o = float(oz1 - oz0)

        if label == "person" and (sz_o < 450 or max(sx_o, sy_o)>1.4*sz_o):
            continue
        if label == "tv":
            # Mount against a measured vertical face. Preserve the backing
            # wall and orient the catalog's +Z face towards the camera.
            xy = pts_obj[:, :2]
            normal = np.linalg.eigh(np.cov(xy.T))[1][:, 0]
            tangent = np.array([-normal[1], normal[0]])
            width = float(np.ptp(np.percentile(xy @ tangent, [2, 98])))
            if (len(furniture_swaps) >= 12 or not 550 <= width <= 2700 or
                    not 1.2 <= width / max(1., sz_o) <= 2.35 or
                    np.std(xy @ normal) > .08 * width or oz0 < floor_h + 200):
                continue
            view = np.asarray(proj_params["R"])[2]
            if normal @ [view[0], -view[2]] < 0:
                normal *= -1
            scale = float(np.clip(width / 1450, .4, 1.85))
            anchor = tangent * np.median(xy @ tangent) + normal * (np.percentile(xy @ normal, 98) + 112 * scale + 4)
            if any(f["slug"] == "tv-display-65" and np.linalg.norm(anchor - [f["xMm"], f["yMm"]]) < width*.5 for f in furniture_swaps):
                continue
            furniture_swaps.append(dict(id=f"swap_tv_{idx_o}", slug="tv-display-65", role="tv",
                xMm=_r1(anchor[0]), yMm=_r1(anchor[1]), zMm=_r1(max(floor_h, (oz0+oz1)/2-437*scale)),
                yawDeg=_r1(math.degrees(math.atan2(normal[0], -normal[1]))), scale=round(scale, 3)))
            continue

        # Safety guard: abort stripping if 3D footprint exceeds 35% of booth W*D
        if (sx_o * sy_o) > 0.35 * booth_xy_area:
            continue
        # Safety guard: never strip massive architectural slabs (> 2.8m wide non-tree)
        if not is_tree and max(sx_o, sy_o) > 2800.0 and label != "sofa":
            continue

        # Tree above a planter plinth: preserve planter triangles below oz0
        strip_z_bot = max(floor_h + 25.0, oz0 - 20.0) if (is_tree and floor_h + 150.0 < oz0 < 850.0) else (floor_h + 25.0)
        cx_o = 0.5 * (ox0 + ox1)
        cy_o = 0.5 * (oy0 + oy1)
        lat_cap = 600.0 if label in ("person", "chair", "armchair", "stool", "plant", "tv_stand") else 850.0
        rx_o = min(lat_cap, max(160.0, 0.50 * sx_o))
        ry_o = min(lat_cap, max(160.0, 0.50 * sy_o))
        strip_z_top = min(overall_h + 100.0, oz1 + 80.0) if is_tree else min(0.85 * overall_h, oz1 + 80.0)

        # Clear front cluster + back-facing triangles inside the compact 3D volume
        # For trees, use a tighter trunk radius below z=650mm to keep sculpted planter bases intact.
        if is_tree:
            low_trunk = (
                (np.abs(fc_s[:, 0] - cx_o) <= 0.42 * rx_o)
                & (np.abs(fc_s[:, 1] - cy_o) <= 0.42 * ry_o)
                & (fc_s[:, 2] >= strip_z_bot)
                & (fc_s[:, 2] < 650.0)
            )
            upper_canopy = (
                (np.abs(fc_s[:, 0] - cx_o) <= rx_o)
                & (np.abs(fc_s[:, 1] - cy_o) <= ry_o)
                & (fc_s[:, 2] >= max(strip_z_bot, 650.0))
                & (fc_s[:, 2] <= strip_z_top)
            )
            vol_mask = (low_trunk | upper_canopy) & (np.abs(fc_cam[:, 2] - med_z_cam) <= depth_tol_m + 0.25)
            # Protect ONLY the main horizontal roof slab band (0.80..0.90 H), not foliage above 0.90 H
            vol_mask &= ~(
                (fc_s[:, 2] >= 0.80 * overall_h)
                & (fc_s[:, 2] <= 0.90 * overall_h)
                & (np.abs(fn_s[:, 2]) > 0.72)
            )
        else:
            vol_mask = (
                (np.abs(fc_s[:, 0] - cx_o) <= rx_o)
                & (np.abs(fc_s[:, 1] - cy_o) <= ry_o)
                & (fc_s[:, 2] >= strip_z_bot)
                & (fc_s[:, 2] <= strip_z_top)
                & (np.abs(fc_cam[:, 2] - med_z_cam) <= depth_tol_m)
                & (~is_wall_shield)
            )

        to_strip = fg_cluster | vol_mask
        if int(arch_mask.sum() - (arch_mask & to_strip).sum()) < min_keep_faces:
            continue

        stripped_cnt = int((arch_mask & to_strip).sum())
        if stripped_cnt < 10:
            continue
        arch_mask &= ~to_strip

        swap_z = float(oz0) if (is_tree and floor_h + 150.0 < oz0 < 850.0) else floor_h
        stripped_objects.append({
            "id": f"strip_{idx_o + 1}_{label}",
            "label": label,
            "removedFaces": stripped_cnt,
            "bboxMm": [_r1(ox0), _r1(oy0), _r1(oz0), _r1(ox1), _r1(oy1), _r1(oz1)],
        })

        cat_entry = _map_to_commercial_slug(label, sx_o, sy_o, sz_o)
        if cat_entry is not None:
            slug, cw_m, ch_m, cd_m = cat_entry
            # Deduplicate nearby swaps of the same category within 350 mm XY
            dup = any(
                (f["role"] == label or f["slug"] == slug)
                and math.hypot(f["xMm"] - cx_o, f["yMm"] - cy_o) < 350.0
                for f in furniture_swaps
            )
            if not dup and len(furniture_swaps) < 12:
                # Estimate scale from largest measured dimension vs catalog size
                meas_h = max(0.3, sz_o / 1000.0)
                meas_w = max(0.25, max(sx_o, sy_o) / 1000.0)
                if label in ("tree", "plant"):
                    scale_est = meas_h / max(0.25, ch_m)
                else:
                    scale_est = math.sqrt((meas_h / max(0.25, ch_m)) * (meas_w / max(0.25, max(cw_m, cd_m))))
                scale_est = float(np.clip(scale_est, 0.55, 1.85))
                # Estimate simple yaw: align long axis with booth axes
                yaw_deg = 90.0 if sy_o > sx_o * 1.35 else 0.0
                furniture_swaps.append({
                    "id": f"swap_{label}_{len(furniture_swaps) + 1}",
                    "slug": slug,
                    "role": label,
                    "xMm": _r1(cx_o),
                    "yMm": _r1(cy_o),
                    "zMm": _r1(swap_z),
                    "yawDeg": yaw_deg,
                    "scale": round(scale_est, 3),
                })

    # ---- Step 4: Crisp unrotated parametric floor slab polygon ----
    slab_poly = _extract_unrotated_slab_polygon(Vs, F, fn_s, fc_s, overall_w, overall_d, floor_h=floor_h)
    if proj_params.get("lockedMm"):
        # Preserve setbacks under overhanging roofs. Only snap near-extents
        # that are within the floor raster's own uncertainty of a locked edge.
        eps = 2.5 * max(5.0, max(overall_w, overall_d) / 720.0)
        for xy in slab_poly:
            for i, dimension in enumerate((overall_w, overall_d)):
                half = dimension / 2
                if abs(xy[i]) >= half - eps:
                    xy[i] = math.copysign(half, xy[i])

    # ---- Step 4b: 3D geometric interior furniture fallback (tables/chairs missed by VLM) ----
    if len(slab_poly) >= 3 and len(furniture_swaps) < 10:
        fc_cell = 60.0
        f_x0 = float(Vs[:, 0].min()) - 120.0
        f_y0 = float(Vs[:, 1].min()) - 120.0
        f_nx = max(8, int(math.ceil((float(Vs[:, 0].max()) - f_x0 + 120.0) / fc_cell)) + 1)
        f_ny = max(8, int(math.ceil((float(Vs[:, 1].max()) - f_y0 + 120.0) / fc_cell)) + 1)

        # Rasterize slab polygon & erode by 480 mm so perimeter walls / edge counters are excluded
        slab_px = np.array(
            [[int(round((p[0] - f_x0) / fc_cell)), int(round((p[1] - f_y0) / fc_cell))] for p in slab_poly],
            dtype=np.int32,
        )
        slab_mask_60 = np.zeros((f_ny, f_nx), dtype=np.uint8)
        cv2.fillPoly(slab_mask_60, [slab_px], 1)
        inset_k = max(3, int(round(480.0 / fc_cell)))
        interior_ok = cv2.erode(slab_mask_60, np.ones((inset_k * 2 + 1, inset_k * 2 + 1), dtype=np.uint8))

        # Exclude columns containing solid mid-high architecture (1280..0.68 H)
        high_mid = arch_mask & (fc_s[:, 2] >= 1280.0) & (fc_s[:, 2] <= 0.68 * overall_h)
        high_grid = np.zeros((f_ny, f_nx), dtype=np.uint8)
        if high_mid.any():
            hx = np.clip(((fc_s[high_mid, 0] - f_x0) / fc_cell).astype(np.int32), 0, f_nx - 1)
            hy = np.clip(((fc_s[high_mid, 1] - f_y0) / fc_cell).astype(np.int32), 0, f_ny - 1)
            high_grid[hy, hx] = 1
            high_grid = cv2.dilate(high_grid, np.ones((3, 3), dtype=np.uint8))

        # Mark low interior candidate faces (floor_h + 100 .. 1180 mm)
        low_int = arch_mask & (fc_s[:, 2] >= floor_h + 100.0) & (fc_s[:, 2] <= 1180.0) & (~is_wall_shield)
        low_grid = np.zeros((f_ny, f_nx), dtype=np.uint8)
        if low_int.any():
            lx = np.clip(((fc_s[low_int, 0] - f_x0) / fc_cell).astype(np.int32), 0, f_nx - 1)
            ly = np.clip(((fc_s[low_int, 1] - f_y0) / fc_cell).astype(np.int32), 0, f_ny - 1)
            low_grid[ly, lx] = 1

        cand_2d = (low_grid > 0) & (interior_ok > 0) & (high_grid == 0)
        cand_u8 = cv2.morphologyEx(cand_2d.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))
        nc_i, lbl_i, st_i, _ = cv2.connectedComponentsWithStats(cand_u8)

        found_3d = 0
        for cid in range(1, nc_i):
            if found_3d >= 3 or len(furniture_swaps) >= 12:
                break
            px_area = float(st_i[cid, cv2.CC_STAT_AREA])
            area_m2 = px_area * (fc_cell * fc_cell) / 1e6
            if area_m2 < 0.15 or area_m2 > 2.0:
                continue
            cw_mm = float(st_i[cid, cv2.CC_STAT_WIDTH]) * fc_cell
            cd_mm = float(st_i[cid, cv2.CC_STAT_HEIGHT]) * fc_cell
            if min(cw_mm, cd_mm) < 420.0 or max(cw_mm, cd_mm) > 1800.0:
                continue
            fill_r = px_area / max(1.0, float(st_i[cid, cv2.CC_STAT_WIDTH] * st_i[cid, cv2.CC_STAT_HEIGHT]))
            if fill_r >= 0.85 and max(cw_mm, cd_mm) >= 1500.0:
                continue  # preserve solid rectangular reception counters
            cx0_mm = f_x0 + float(st_i[cid, cv2.CC_STAT_LEFT]) * fc_cell
            cy0_mm = f_y0 + float(st_i[cid, cv2.CC_STAT_TOP]) * fc_cell
            cx1_mm = cx0_mm + cw_mm
            cy1_mm = cy0_mm + cd_mm
            ccx, ccy = 0.5 * (cx0_mm + cx1_mm), 0.5 * (cy0_mm + cy1_mm)
            if any(math.hypot(f["xMm"] - ccx, f["yMm"] - ccy) < 450.0 for f in furniture_swaps):
                continue

            # Strip only interior low faces in this cluster
            strip_c = (
                (fc_s[:, 0] >= cx0_mm - 50.0)
                & (fc_s[:, 0] <= cx1_mm + 50.0)
                & (fc_s[:, 1] >= cy0_mm - 50.0)
                & (fc_s[:, 1] <= cy1_mm + 50.0)
                & (fc_s[:, 2] >= floor_h + 30.0)
                & (fc_s[:, 2] <= 1220.0)
                & (~is_wall_shield)
            )
            rem_cnt = int((arch_mask & strip_c).sum())
            if rem_cnt < 25 or int(arch_mask.sum() - rem_cnt) < min_keep_faces:
                continue
            arch_mask &= ~strip_c
            found_3d += 1
            stripped_objects.append({
                "id": f"strip_3d_cluster_{found_3d}",
                "label": "table" if max(cw_mm, cd_mm) >= 950.0 else "armchair",
                "removedFaces": rem_cnt,
                "bboxMm": [_r1(cx0_mm), _r1(cy0_mm), _r1(floor_h + 30.0), _r1(cx1_mm), _r1(cy1_mm), _r1(1220.0)],
            })
            if max(cw_mm, cd_mm) >= 950.0:
                slug, tw, _, td = _map_to_commercial_slug("table", cw_mm, cd_mm, 760)
                furniture_swaps.append({
                    "id": f"swap_table_3d_{found_3d}",
                    "slug": slug,
                    "role": "table",
                    "xMm": _r1(ccx),
                    "yMm": _r1(ccy),
                    "zMm": _r1(floor_h),
                    "yawDeg": 90.0 if cd_mm > cw_mm else 0.0,
                    "scale": round(float(np.clip(max(cw_mm, cd_mm)/(1000*max(tw,td)), .55, 1.5)), 3),
                })
            else:
                furniture_swaps.append({
                    "id": f"swap_armchair_3d_{found_3d}",
                    "slug": "lounge-armchair-boucle",
                    "role": "armchair",
                    "xMm": _r1(ccx),
                    "yMm": _r1(ccy),
                    "zMm": _r1(floor_h),
                    "yawDeg": 0.0,
                    "scale": 0.9,
                })

    # ---- Step 5: Stratum Canopy Detection + Multi-Part Decomposition ----
    z_canopy: Optional[float] = None
    bins_z = np.linspace(0.66 * overall_h, 0.96 * overall_h, 15)
    horiz_hist: List[Tuple[float, float]] = []
    for bi in range(len(bins_z) - 1):
        sel_b = arch_mask & (fc_s[:, 2] >= bins_z[bi]) & (fc_s[:, 2] < bins_z[bi + 1]) & (np.abs(fn_s[:, 2]) > 0.65)
        horiz_hist.append((float(bins_z[bi]), float(tri_area_s[sel_b].sum()) / 1e6))
    max_horiz_m2 = max((a for _, a in horiz_hist), default=0.0)
    if max_horiz_m2 >= 1.6:
        cand_z = next((z for z, a in horiz_hist if a >= 0.30 * max_horiz_m2 and a >= 1.0), None)
        if cand_z is not None:
            z_canopy = float(np.clip(cand_z, 0.68 * overall_h, 0.88 * overall_h))

    above_floor = arch_mask & (fc_s[:, 2] >= floor_h + 22.0)
    cand_indices = np.where(above_floor)[0]
    if len(cand_indices) < 4:
        cand_indices = np.where(arch_mask)[0]

    sub_graph_mesh = trimesh.Trimesh(vertices=V_gltf, faces=F[cand_indices], process=False)
    try:
        comps_local = trimesh.graph.connected_components(
            sub_graph_mesh.face_adjacency,
            nodes=np.arange(len(cand_indices)),
            min_len=1,
        )
    except Exception:
        comps_local = [np.arange(len(cand_indices))]

    min_comp_faces = max(8, int(0.0008 * n_faces))
    arch_face_total = max(1, int(arch_mask.sum()))
    valid_comps: List[np.ndarray] = []
    for cl in comps_local:
        if len(cl) < min_comp_faces:
            continue
        f_idx_c = cand_indices[np.asarray(cl, dtype=np.int32)]
        pts_chk = Vs[np.unique(F[f_idx_c])]
        cbx0, cby0, cbz0 = float(pts_chk[:, 0].min()), float(pts_chk[:, 1].min()), float(pts_chk[:, 2].min())
        cbx1, cby1 = float(pts_chk[:, 0].max()), float(pts_chk[:, 1].max())
        cbw, cbd = cbx1 - cbx0, cby1 - cby0
        if cbz0 > (floor_h + 160.0):
            cbz1 = float(pts_chk[:, 2].max())
            overlaps_stripped = any(
                cbx1 >= (so["bboxMm"][0] - 250.0)
                and cbx0 <= (so["bboxMm"][3] + 250.0)
                and cby1 >= (so["bboxMm"][1] - 250.0)
                and cby0 <= (so["bboxMm"][4] + 250.0)
                and cbz1 >= (so["bboxMm"][2] - 100.0)
                and cbz0 <= (so["bboxMm"][5] + 100.0)
                for so in stripped_objects
            )
            if overlaps_stripped and max(cbw, cbd, cbz1-cbz0) < 1200 and len(f_idx_c) < int(0.10 * arch_face_total):
                continue
            if len(f_idx_c) < int(0.018 * arch_face_total) and max(cbw, cbd, cbz1-cbz0) < 1200.0:
                continue
        valid_comps.append(f_idx_c)
    valid_comps.sort(key=len, reverse=True)

    # Reserve enough asset slots for remeshed residuals. Analytic profiles
    # require no binary payload and are not subject to the asset limit.
    kept_comps = valid_comps[:16]
    if not kept_comps:
        kept_comps = [cand_indices]

    # Floor triangles index for watertight floor-seated caps before Sculta bisect
    floor_tri_idx = np.where(fc_s[:, 2] <= floor_h + 21.0)[0]

    parts_out: List[Dict[str, Any]] = []
    assets_out: Dict[str, str] = {}
    source_vertices = {}
    planar_count = 0
    sculpted_count = 0

    def _emit_component(
        part_id: str,
        role: str,
        group: str,
        comp_f_idx: np.ndarray,
        floor_seated: bool,
        allow_canopy_split: bool = False,
    ) -> None:
        nonlocal planar_count, sculpted_count
        pts_c = Vs[np.unique(F[comp_f_idx])]
        bx0, by0, bz0 = float(pts_c[:, 0].min()), float(pts_c[:, 1].min()), float(pts_c[:, 2].min())
        bx1, by1, bz1 = float(pts_c[:, 0].max()), float(pts_c[:, 1].max()), float(pts_c[:, 2].max())
        bw, bd, bh = bx1 - bx0, by1 - by0, bz1 - bz0
        span_c = max(bw, bd, bh)

        # Planarity test (aligned within 15 deg of +/-X, +/-Y, +/-Z)
        n_c = fn_s[comp_f_idx]
        a_c = tri_area_s[comp_f_idx]
        max_axis = np.max(np.abs(n_c), axis=1)
        planarity = float(np.sum(a_c[max_axis >= math.cos(math.radians(15.0))])) / max(1e-6, float(np.sum(a_c)))

        fill_ratio = 0.0
        if bw >= 80.0 and bd >= 80.0:
            cell = max(40.0, max(bw, bd) / 28.0)
            gx_c = int(np.clip(math.ceil(bw / cell), 4, 32))
            gy_c = int(np.clip(math.ceil(bd / cell), 4, 32))
            grid = np.zeros((gy_c, gx_c), dtype=np.uint8)
            pc_tri = fc_s[comp_f_idx]
            ix = np.clip(((pc_tri[:, 0] - bx0) / max(1.0, bw) * (gx_c - 1)).astype(np.int32), 0, gx_c - 1)
            iy = np.clip(((pc_tri[:, 1] - by0) / max(1.0, bd) * (gy_c - 1)).astype(np.int32), 0, gy_c - 1)
            grid[iy, ix] = 1
            grid = cv2.morphologyEx(grid, cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))
            cnts_g, _ = cv2.findContours(grid, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            if cnts_g:
                cv2.drawContours(grid, cnts_g, -1, 1, thickness=-1)
            fill_ratio = float(grid.mean())

        tri = Vs[F[comp_f_idx]]
        bottom = floor_h if floor_seated and bz0 <= floor_h + 60.0 else bz0
        base = bottom if floor_seated else None

        def add_fitted(shapes, stem, part_role, part_group, seated):
            nonlocal planar_count
            for j, shape in enumerate(shapes):
                label = stem if len(shapes) == 1 else f"{stem}_{j+1}"
                parts_out.append({
                    "id": label, "role": part_role, "group": part_group,
                    "floorSeated": seated,
                    "planarity": min(1., round(planarity, 3)),
                    "fillRatio": min(1., round(fill_ratio, 3)),
                    "faceCount": int(len(comp_f_idx)), **shape,
                })
                planar_count += 1

        # The roof and its supports can be part of a single connected mesh.
        # A real underside plane is a stronger hint than the enclosing box.
        roof = None
        if allow_canopy_split and floor_seated and z_canopy is not None:
            roof = fit_canopy(tri, floor_h, bz1, z_canopy)
        if roof:
            roof_base, roof_shapes = roof
            add_fitted(roof_shapes, "overhead_canopy_1", "overhead_canopy", "booth/overhead", False)
            part_id = "pavilion_walls_1"
            fitted = fit_band(tri, floor_h, roof_base)
        else:
            data = fit_prism(tri, base)
            fitted = [data] if data is not None else None
            if fitted is None and not floor_seated:
                fitted = fit_fascia(tri)
            if fitted is None and bh > 48:
                fitted = fit_band(tri, bottom, bz1)
        if fitted and len(parts_out) + len(fitted) <= 48:
            add_fitted(fitted, part_id, role, group, floor_seated)
            return

        # Floor-closed sub-mesh export (exact unrotated glTF Y-up meters)
        export_f_idx = comp_f_idx
        seated = _seat_component(V_gltf, F[comp_f_idx], floor_h) if floor_seated else None
        if seated is None and floor_seated and len(floor_tri_idx) > 0:
            ft_c = fc_s[floor_tri_idx]
            in_foot = (
                (ft_c[:, 0] >= bx0 - 40.0)
                & (ft_c[:, 0] <= bx1 + 40.0)
                & (ft_c[:, 1] >= by0 - 40.0)
                & (ft_c[:, 1] <= by1 + 40.0)
            )
            # Include whole connected floor patches touching `comp_f_idx` so the
            # shell base stays closed for watertight Surface Nets remeshing, while
            # excluding disconnected floor islands inside voids.
            extra_f = floor_tri_idx[in_foot]
            if len(extra_f):
                comp_verts = np.unique(F[comp_f_idx])
                fl_mesh = trimesh.Trimesh(vertices=V_gltf, faces=F[extra_f], process=False)
                try:
                    fl_comps = trimesh.graph.connected_components(
                        fl_mesh.face_adjacency, nodes=np.arange(len(extra_f)), min_len=1
                    )
                except Exception:
                    fl_comps = [np.arange(len(extra_f))]
                kept_fl = [
                    extra_f[np.asarray(fc, dtype=np.int32)]
                    for fc in fl_comps
                    if np.isin(F[extra_f[np.asarray(fc, dtype=np.int32)]], comp_verts).any()
                ]
                extra_f = np.concatenate(kept_fl) if kept_fl else np.empty(0, dtype=np.int64)
            if len(extra_f) > 0:
                export_f_idx = np.unique(np.concatenate([comp_f_idx, extra_f]))

        uniq_v, inv_f = np.unique(F[export_f_idx], return_inverse=True)
        V_sub_gltf = V_gltf[uniq_v].copy()
        F_sub_local = inv_f.reshape(-1, 3).astype(np.int32)
        if seated is not None:
            V_sub_gltf, F_sub_local = seated.vertices.copy(), seated.faces.copy()
        elif floor_seated and len(export_f_idx) > len(comp_f_idx):
            # For open scans the repair mesh can include a shared deck. Keep
            # it below the cut plane by at least one cell, or remeshing will
            # leave a thin plate joining unrelated parts. Taper to zero
            # displacement over the first 120 mm of vertical structure.
            y = V_sub_gltf[:, 1]
            cell = np.clip(min(span_c / 128, min(bw, bd, bh) / 6), 8, 32)
            t = np.clip((y * 1000 - floor_h - 22.) / 120., 0., 1.)
            y -= (1. - t) * (22. + cell) / 1000
        V_faired = _taubin_fairing(V_sub_gltf, F_sub_local, lambda_f=0.30, mu_f=-0.31, iterations=2)
        sub = trimesh.Trimesh(vertices=V_faired, faces=F_sub_local, process=False)
        preserve = bool(sub.is_watertight and sub.is_winding_consistent and sub.volume > 0)
        asset_name = f"{part_id}.glb"

        # Thin shapes need smaller cells. Large parts are bounded by the
        # engine's own finite grid, so do not oversubscribe the mesh budget.
        voxel_mm = int(np.clip(min(span_c / 128, min(bw, bd, bh) / 6), 8, 32))
        dec_ratio = 0.72 if span_c > 3000 else 0.84
        if not preserve:
            from hybrid_residual import repair_residual
            try:
                repaired = repair_residual(sub, voxel_mm)
            except (RuntimeError, ValueError, FloatingPointError) as exc:
                print(f"[hybrid-sculta] {part_id} surface repair failed, using Sculta remesh: {exc}")
                repaired = None
            if repaired is not None:
                V_faired, F_sub_local = repaired.vertices, repaired.faces
                if floor_seated and len(export_f_idx) > len(comp_f_idx):
                    # The recovered isosurface can extend half a cell above
                    # the shared deck. Push only that band below the final
                    # bisector so it cannot cut out freestanding furniture.
                    clearance = min(55., max(voxel_mm, span_c / 184) * .85)
                    y = V_faired[:, 1]
                    y -= np.clip((floor_h + 140 - y*1000)/100, 0., 1.) * clearance/1000
                preserve = True
        if floor_seated and not allow_canopy_split:
            gap_mm = float(V_faired[:, 1].min()) * 1000 - floor_h
            if 0 < gap_mm <= 160:
                V_faired[:, 1] -= gap_mm / 1000
                bz0, bz1 = floor_h, bz1-gap_mm
        glb_b64, exported_faces = _export_submesh_glb_b64(V_faired, F_sub_local)
        assets_out[asset_name] = glb_b64
        source_vertices[asset_name] = _gltf_to_sculta_mm(V_faired.astype(np.float32))

        if roof:
            # Keep the original shell as the editable source. Clip only its
            # upper end against the same measured datum as the fitted roof.
            bz1 = roof_base
        elif allow_canopy_split and z_canopy is not None and bz0 <= (floor_h + 160.0) and bz1 >= (z_canopy + 180.0):
            # The two solids meet at an identical plane, without an air gap.
            z_cut = int(round(z_canopy))
            sculpted_count += 2
            parts_out.append({
                "id": "overhead_canopy_1",
                "role": "overhead_canopy",
                "group": "booth/overhead",
                "kind": "sculpted_mesh",
                "assetName": asset_name,
                "sharedAsset": True,
                "preserveMesh": preserve,
                "floorSeated": False,
                "bisectMinZ": z_cut,
                "voxelSizeMm": int(voxel_mm),
                "decimateRatio": float(dec_ratio),
                "bboxMm": [_r1(bx0), _r1(by0), _r1(z_cut), _r1(bx1), _r1(by1), _r1(bz1)],
                "zBottomMm": _r1(z_cut),
                "zTopMm": _r1(bz1),
                "planarity": round(planarity, 3),
                "fillRatio": round(fill_ratio, 3),
                "faceCount": int(exported_faces),
            })
            parts_out.append({
                "id": "pavilion_walls_1",
                "role": "pavilion_shell",
                "group": "booth/structure",
                "kind": "sculpted_mesh",
                "assetName": asset_name,
                "sharedAsset": True,
                "preserveMesh": preserve,
                "floorSeated": True,
                "bisectMinZ": int(round(floor_h)),
                "bisectMaxZ": z_cut,
                "voxelSizeMm": int(voxel_mm),
                "decimateRatio": float(dec_ratio),
                "bboxMm": [_r1(bx0), _r1(by0), _r1(floor_h), _r1(bx1), _r1(by1), _r1(z_cut)],
                "zBottomMm": _r1(floor_h),
                "zTopMm": _r1(z_cut),
                "planarity": round(planarity, 3),
                "fillRatio": round(fill_ratio, 3),
                "faceCount": int(exported_faces),
            })
            return

        sculpted_count += 1
        parts_out.append({
            "id": part_id,
            "role": role,
            "group": group,
            "kind": "sculpted_mesh",
            "assetName": asset_name,
            "preserveMesh": preserve,
            "floorSeated": floor_seated,
            **({"bisectMaxZ": roof_base} if roof else {}),
            "voxelSizeMm": int(voxel_mm),
            "decimateRatio": float(dec_ratio),
            "bboxMm": [_r1(bx0), _r1(by0), _r1(bz0), _r1(bx1), _r1(by1), _r1(bz1)],
            "zBottomMm": _r1(bz0),
            "zTopMm": _r1(bz1),
            "planarity": round(planarity, 3),
            "fillRatio": round(fill_ratio, 3),
            "faceCount": int(exported_faces),
        })

    for ci, comp_f_idx in enumerate(kept_comps):
        pts_c = Vs[np.unique(F[comp_f_idx])]
        bx0, by0, bz0 = float(pts_c[:, 0].min()), float(pts_c[:, 1].min()), float(pts_c[:, 2].min())
        bx1, by1, bz1 = float(pts_c[:, 0].max()), float(pts_c[:, 1].max()), float(pts_c[:, 2].max())
        bw, bd, bh = bx1 - bx0, by1 - by0, bz1 - bz0
        floor_seated = bz0 <= (floor_h + 160.0)

        if ci == 0 and bh >= 0.60 * overall_h and max(bw, bd) >= 0.55 * max(overall_w, overall_d):
            role = "pavilion_shell"
            group = "booth/structure"
            # Discover cleanly isolated freestanding low joinery in mid-zone [260, z_canopy - 60]
            if z_canopy is not None and floor_seated and bz1 >= (z_canopy + 180.0):
                in_comp = np.zeros(n_faces, dtype=bool)
                in_comp[comp_f_idx] = True
                mid_idx = np.where(in_comp & (fc_s[:, 2] >= 260.0) & (fc_s[:, 2] <= z_canopy - 60.0))[0]
                if len(mid_idx) >= 200:
                    mid_mesh = trimesh.Trimesh(vertices=V_gltf, faces=F[mid_idx], process=False)
                    try:
                        m_comps = trimesh.graph.connected_components(
                            mid_mesh.face_adjacency, nodes=np.arange(len(mid_idx)), min_len=1
                        )
                    except Exception:
                        m_comps = []
                    m_comps = sorted([c for c in m_comps if len(c) >= 120], key=len, reverse=True)
                    # Build XY mask of full-height columns in comp_f_idx (z >= 1800) to avoid stealing walls
                    fh_mask = np.zeros((100, 100), dtype=np.uint8)
                    hi_pts = fc_s[comp_f_idx][fc_s[comp_f_idx, 2] >= 1800.0]
                    if len(hi_pts) > 0:
                        hx = np.clip(((hi_pts[:, 0] - bx0) / max(1.0, bw) * 99.0).astype(np.int32), 0, 99)
                        hy = np.clip(((hi_pts[:, 1] - by0) / max(1.0, bd) * 99.0).astype(np.int32), 0, 99)
                        fh_mask[hy, hx] = 1
                        fh_mask = cv2.dilate(fh_mask, np.ones((3, 3), dtype=np.uint8))

                    stolen_mask = np.zeros(n_faces, dtype=bool)
                    j_added = 0
                    for mc in m_comps:
                        if j_added >= 4:
                            break
                        jf_idx = mid_idx[np.asarray(mc, dtype=np.int32)]
                        if len(jf_idx) >= int(0.18 * arch_face_total):
                            continue
                        jpts = Vs[np.unique(F[jf_idx])]
                        jx0, jy0, jz0 = float(jpts[:, 0].min()), float(jpts[:, 1].min()), float(jpts[:, 2].min())
                        jx1, jy1, jz1 = float(jpts[:, 0].max()), float(jpts[:, 1].max()), float(jpts[:, 2].max())
                        jw, jd, jh = jx1 - jx0, jy1 - jy0, jz1 - jz0
                        if jz1 > 1550.0 or jh < 320.0 or jw < 380.0 or jd < 260.0:
                            continue
                        # Ensure joinery doesn't overlap tall structural columns by > 25% of its XY box
                        x0g = int(np.clip(math.floor((jx0 - bx0) / max(1.0, bw) * 99.0), 0, 99))
                        x1g = int(np.clip(math.ceil((jx1 - bx0) / max(1.0, bw) * 99.0), x0g + 1, 100))
                        y0g = int(np.clip(math.floor((jy0 - by0) / max(1.0, bd) * 99.0), 0, 99))
                        y1g = int(np.clip(math.ceil((jy1 - by0) / max(1.0, bd) * 99.0), y0g + 1, 100))
                        if float(fh_mask[y0g:y1g, x0g:x1g].mean()) > 0.25:
                            continue
                        # Include low base faces below z=260 inside this joinery's XY box
                        low_base = in_comp & (fc_s[:, 2] >= floor_h + 22.0) & (fc_s[:, 2] < 260.0) & (
                            (fc_s[:, 0] >= jx0 - 20.0) & (fc_s[:, 0] <= jx1 + 20.0)
                            & (fc_s[:, 1] >= jy0 - 20.0) & (fc_s[:, 1] <= jy1 + 20.0)
                        )
                        j_full = np.unique(np.concatenate([jf_idx, np.where(low_base)[0]]))
                        stolen_mask[j_full] = True
                        j_added += 1
                        j_role = "planter_plinth" if jz1 <= 780.0 else "counter"
                        _emit_component(f"{j_role}_mid_{j_added}", j_role, "booth/joinery", j_full, True, allow_canopy_split=False)

                    if j_added > 0:
                        comp_f_idx = comp_f_idx[~stolen_mask[comp_f_idx]]

            _emit_component(f"pavilion_shell_{ci + 1}", role, group, comp_f_idx, floor_seated, allow_canopy_split=True)
            continue

        if not floor_seated and bz0 >= 0.45 * overall_h:
            role = "overhead_canopy"
            group = "booth/overhead"
        elif bh <= 850.0 and floor_seated and max(bw, bd) <= 2200.0:
            role = "planter_plinth"
            group = "booth/joinery"
        elif bh <= 1350.0 and floor_seated:
            role = "counter"
            group = "booth/joinery"
        elif min(bw, bd) <= 450.0 and bh >= 1400.0:
            role = "wall_panel" if max(bw, bd) >= 900.0 else "column"
            group = "booth/walls"
        elif bh >= 1400.0 and max(bw, bd) <= 1800.0:
            role = "kiosk"
            group = "booth/joinery"
        else:
            role = "wall_panel" if bh >= 1400.0 else "counter"
            group = "booth/walls" if bh >= 1400.0 else "booth/joinery"

        _emit_component(f"{role}_{ci + 1}", role, group, comp_f_idx, floor_seated, allow_canopy_split=False)

    regularize_post_rows(parts_out)
    from hybrid_rebuild import rebuild
    parts_out = rebuild(parts_out, source_vertices, int(floor_h), furniture_swaps, slab_poly)
    from hybrid_photo import seat_groups, fit_under_returns, repair_fragments, refine_counters, check_table_space
    parts_out = repair_fragments(parts_out, stripped_objects, int(floor_h))
    fit_under_returns(parts_out)
    parts_out = seat_groups(parts_out, furniture_swaps, evidence, slab_poly, int(floor_h), proj_params)
    refine_counters(parts_out, evidence, proj_params)
    candidates = len(furniture_swaps)
    furniture_swaps = check_table_space(parts_out, source_vertices, furniture_swaps)
    used = {part.get("assetName") for part in parts_out}
    assets_out = {name: data for name, data in assets_out.items() if name in used}
    from hybrid_finish import finish
    parts_out, assets_out = finish(
        parts_out, assets_out, {"heightMm": int(floor_h), "polygonMm": slab_poly},
        furniture_swaps, proj_params, crop_alpha, overall_h, crop_rgb,
    )
    from hybrid_contours import refine
    refine(parts_out, assets_out, {"heightMm": int(floor_h), "polygonMm": slab_poly},
           furniture_swaps, proj_params, crop_rgb, crop_alpha, overall_h)
    from hybrid_seams import enhance
    enhance(parts_out, assets_out, {"heightMm": int(floor_h), "polygonMm": slab_poly},
            furniture_swaps, proj_params, crop_rgb, crop_alpha, int(round(overall_h)))
    sculpted_count = sum(part["kind"] == "sculpted_mesh" for part in parts_out)
    planar_count = len(parts_out) - sculpted_count
    return {
        "overallMm": {
            "W": int(round(overall_w)),
            "D": int(round(overall_d)),
            "H": int(round(overall_h)),
        },
        "slab": {
            "polygonMm": slab_poly,
            "heightMm": int(floor_h),
        },
        "parts": parts_out,
        "assets": assets_out,
        "furniture": furniture_swaps,
        "strippedObjects": stripped_objects,
        "stats": {
            "inputFaces": int(n_faces),
            "archFacesRemaining": int(arch_mask.sum()),
            "strippedCount": int(len(stripped_objects)),
            "furnitureSwapCount": int(len(furniture_swaps)),
            "planarPartCount": int(planar_count),
            "sculptedPartCount": int(sculpted_count),
            "detectedBoxes": int(len(det_objs)),
            "photoMasks": len(evidence),
            "blockedPlacements": candidates - len(furniture_swaps),
            "photoLabels": [obj["label"] for obj, _ in evidence],
        },
    }
