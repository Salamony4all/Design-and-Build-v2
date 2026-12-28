"""Fit one perspective camera to the source and compare geometry at that fixed pose.

Inputs use glTF Y-up metres. No texture, material, neural model or GPU is needed.
The compact reference includes only the fitted camera, foreground and line masks.
"""
from __future__ import annotations

import base64
import io
import json
import math
import zlib

import cv2
import numpy as np
import trimesh
from numba import njit


@njit
def _zbuffer(xy, depth, faces, h, w):
    """Rasterize the union of all triangles, including overlaps, with perspective depth."""
    inv = np.zeros((h, w), np.float32)
    ids = np.full((h, w), -1, np.int32)
    for i in range(len(faces)):
        a, b, c = faces[i]
        ax, ay = xy[a]
        bx, by = xy[b]
        cx, cy = xy[c]
        det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
        if abs(det) < 1e-8:
            continue
        x0, x1 = max(0, math.ceil(min(ax, bx, cx))), min(w - 1, math.floor(max(ax, bx, cx)))
        y0, y1 = max(0, math.ceil(min(ay, by, cy))), min(h - 1, math.floor(max(ay, by, cy)))
        za, zb, zc = 1.0 / depth[a], 1.0 / depth[b], 1.0 / depth[c]
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                wa = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / det
                wb = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / det
                wc = 1.0 - wa - wb
                if min(wa, wb, wc) < -1e-6:
                    continue
                iz = wa * za + wb * zb + wc * zc
                if iz > inv[y, x]:
                    inv[y, x] = iz
                    ids[y, x] = i
    return inv, ids


def _boundary(mask):
    inner = cv2.erode(mask.astype(np.uint8), np.ones((3, 3), np.uint8),
                      borderType=cv2.BORDER_CONSTANT, borderValue=0)
    return mask & (inner == 0)


def _structural_edges(rgb, mask):
    # Suppress isolated texture, lettering, and clutter outside the booth.
    gray = cv2.GaussianBlur(cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY), (5, 5), 1.1)
    lines = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD).detect(gray)[0]
    out = np.zeros(mask.shape, np.uint8)
    if lines is not None:
        for x, y, u, v in np.rint(lines.reshape(-1, 4)).astype(int):
            if math.hypot(u - x, v - y) >= 0.055 * max(mask.shape):
                cv2.line(out, (x, y), (u, v), 1)
    return mask & (out > 0)


def _reference(mask, lines):
    edges = _boundary(mask) | lines
    distance = cv2.distanceTransform((~edges).astype(np.uint8), cv2.DIST_L2, 5)
    n, labels, stats, _ = cv2.connectedComponentsWithStats((~mask).astype(np.uint8))
    h, w = mask.shape
    holes = np.zeros(n, dtype=bool)
    for i in range(1, n):
        x, y, sx, sy, area = stats[i]
        if x > 0 and y > 0 and x + sx < w and y + sy < h and area >= max(8, 0.0005 * mask.size):
            holes[i] = True
    return mask, edges, distance, holes[labels], int(holes.sum())


def _prepare(vertices, faces):
    v = np.ascontiguousarray(vertices, np.float64)
    f = np.ascontiguousarray(faces, np.int32)
    if (v.ndim != 2 or v.shape[1] != 3 or not len(v) or not np.isfinite(v).all()
            or f.ndim != 2 or f.shape[1] != 3 or not len(f) or f.min() < 0 or f.max() >= len(v)):
        raise ValueError("Invalid geometry for photo evaluation")
    normals = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    normals /= np.maximum(1e-10, np.linalg.norm(normals, axis=1, keepdims=True))
    return v, f, normals.astype(np.float32)


def _render(geometry, camera, shape):
    vertices, faces, normals = geometry
    h, w = shape
    p = (vertices - camera["center"]) @ np.asarray(camera["R"]).T
    depth = camera["d_cam"] - p[:, 2]
    if depth.min() <= 0:
        raise ValueError("Assembly crosses the camera plane")
    # These are the same bounds used by the texture, object masks and CAD extractors.
    x = (p[:, 0] / depth - camera["rx0"]) * ((w - 1) / (camera["rx1"] - camera["rx0"]))
    y = (camera["ry1"] - p[:, 1] / depth) * ((h - 1) / (camera["ry1"] - camera["ry0"]))
    xy = np.column_stack((x, y))
    if not np.isfinite(xy).all() or np.abs(xy).max() > 1e7:
        raise ValueError("Invalid camera projection")
    inv, ids = _zbuffer(xy, np.ascontiguousarray(depth), faces, h, w)
    mask = ids >= 0
    edges = _boundary(mask)
    # Only visible jumps in depth or surface normal are structural edges. This
    # avoids counting hidden walls, tessellation diagonals and painted lines.
    for a, b in ((np.s_[:-1, :], np.s_[1:, :]), (np.s_[:, :-1], np.s_[:, 1:])):
        valid = (ids[a] != ids[b]) & mask[a] & mask[b]
        n1, n2 = normals[ids[a][valid]], normals[ids[b][valid]]
        z1, z2 = inv[a][valid], inv[b][valid]
        jumps = np.abs(1.0 / z1 - 1.0 / z2) > camera["span"] * 0.018
        edges[a][valid] |= jumps | (np.abs(np.einsum("ij,ij->i", n1, n2)) < 0.82)
    return mask, edges


def _compare(geometry, camera, reference):
    target, edges, distance, openings, count = reference
    mask, rendered = _render(geometry, camera, target.shape)
    iou = float((target & mask).sum()) / max(1, int((target | mask).sum()))
    if rendered.any():
        reverse = cv2.distanceTransform((~rendered).astype(np.uint8), cv2.DIST_L2, 5)
        error = 0.5 * float(distance[rendered].mean() + reverse[edges].mean())
    else:
        error = float(max(target.shape))
    blocked = float(mask[openings].mean()) if count else 0.0
    # Bidirectional chamfer distance in source pixels. Keep the opening term
    # independent of the number of edges in the surrounding shell.
    edge_score = math.exp(-error / (0.035 * max(target.shape)))
    score = 0.68 * iou + 0.32 * edge_score
    if count:
        score = 0.85 * score + 0.15 * (1 - blocked)
    return dict(score=score, silhouetteIoU=iou, edgeErrorPx=error,
                openingCount=count, blockedOpeningFraction=blocked)


def _rotation(yaw_deg, pitch_deg):
    y, p = math.radians(yaw_deg), math.radians(pitch_deg)
    cy, sy, cp, sp = math.cos(y), math.sin(y), math.cos(p), math.sin(p)
    return np.array([[cy, 0, sy], [sp * sy, cp, -sp * cy], [-cp * sy, sp, cp * cy]])


def fit_perspective_camera(vertices, faces, rgb, alpha, camera_hint=None, frame=None):
    """Fit a shared perspective in the original frame, retaining the crop offset.

    frame=(source_width,source_height,crop_left,crop_top) in worker image pixels.
    MoGe pitch comes from the estimated floor normal. Hints are soft priors.
    """
    geometry = _prepare(vertices, faces)
    v = geometry[0]
    origin = (v.max(axis=0) + v.min(axis=0)) * 0.5
    span = float(np.ptp(v, axis=0).max())
    if span <= 1e-6:
        raise ValueError("Degenerate scaffold")
    mask = alpha > 160
    rows, cols = np.where(mask)
    if not len(rows):
        raise ValueError("Empty foreground")
    h, w = mask.shape
    fw, fh, left, top = frame or (w, h, 0, 0)
    cx, cy = 0.5 * (fw - 1) - left, 0.5 * (fh - 1) - top
    lines = _structural_edges(rgb, mask)
    hint = camera_hint or {}
    yaw0 = float(np.clip(hint.get("cameraYawDeg") or 0, -75, 75))
    pitch0 = float(np.clip(hint.get("cameraPitchDeg", 7), -20, 40))
    fov0 = float(np.clip(hint.get("fovHDeg") or 58, 20, 110))

    def candidate(yaw, pitch, fov, zoom=1., dx=0., dy=0.):
        R = _rotation(yaw, pitch)
        f = 0.5 * fw / math.tan(math.radians(fov) / 2)
        x, y, z = ((v - origin) @ R.T).T
        # Solve the two projected bounding intervals for camera distance and
        # lateral translation. Use one focal length for BOTH axes.
        def interval(axis, low, high):
            lo, hi = (low - 0.5) / f, (high + 0.5) / f
            near = (axis + lo * z).min()
            far = (axis + hi * z).max()
            return (far - near) / (hi - lo), (near + far) / 2, (lo + hi) / 2

        sx, ux, vx = interval(x, cols.min() - cx, cols.max() - cx)
        sy, uy, vy = interval(y, cy - rows.max(), cy - rows.min())
        d = max(max(sx, sy) / zoom, z.max() + span * 0.4)
        offset = np.array([vx * d - ux + dx * d / f, vy * d - uy - dy * d / f, 0])
        return dict(R=R, center=origin - R.T @ offset, span=span, d_cam=float(d),
                    rx0=-cx/f, rx1=(w - 1 - cx)/f, ry0=(cy - h + 1)/f, ry1=cy/f,
                    yawDeg=float(yaw), pitchDeg=float(pitch), fovHDeg=float(fov))

    def resized_reference(size):
        ratio = min(1., size / max(w, h))
        shape = (max(2, round(w * ratio)), max(2, round(h * ratio)))
        small = cv2.resize(mask.astype(np.uint8), shape, interpolation=cv2.INTER_NEAREST_EXACT) > 0
        support = cv2.resize(lines.astype(np.float32), shape, interpolation=cv2.INTER_AREA) > 0.10
        return _reference(small, support & small)

    def rank(params):
        camera = candidate(*params)
        quality = _compare(geometry, camera, ref)["score"]
        yaw, pitch, fov = params[:3]
        if "cameraPitchDeg" in hint:
            quality -= min(0.06, 0.002 * abs(pitch - pitch0))
        if "cameraYawDeg" in hint:
            quality -= min(0.02, 0.00045 * abs(yaw - yaw0))
        if "fovHDeg" in hint:
            quality -= 0.0007 * abs(fov - fov0)
        return quality

    ref = resized_reference(144)
    poses = [(yaw, pitch, fov0) for yaw in sorted(set(range(-75, 76, 15)) | {yaw0})
             for pitch in sorted({-8, 0, 10, 22, pitch0})]
    y, p, _ = max(poses, key=rank)
    ref = resized_reference(256)
    poses = [(y + dy, p + dp, float(np.clip(fov0 + df, 18, 115)))
             for dy in (0, -8, 8) for dp in (0, -5, 5) for df in (0, -14, 14)]
    y, p, f = max(poses, key=rank)
    y, p, f = max(((y + dy, p + dp, f) for dy in (0, -4, 4, -2, 2)
                   for dp in (0, -2, 2)), key=rank)
    params = max(((y, p, f, zoom, dx * w, dy * h) for zoom in (1., 1.035, 0.975)
                  for dx in (0, -0.012, 0.012) for dy in (0, -0.012, 0.012)), key=rank)
    camera = candidate(*params)
    camera.update(_compare(geometry, camera, _reference(mask, lines)))
    return camera


def _pack(mask):
    return base64.b64encode(zlib.compress(np.packbits(mask).tobytes())).decode("ascii")


def _unpack(encoded, h, w):
    size = (h * w + 7) // 8
    if not isinstance(encoded, str) or len(encoded) > 200_000:
        raise ValueError("Invalid fit mask")
    decoder = zlib.decompressobj()
    raw = decoder.decompress(base64.b64decode(encoded, validate=True), size + 1)
    if len(raw) != size or not decoder.eof:
        raise ValueError("Invalid fit mask size")
    return np.unpackbits(np.frombuffer(raw, np.uint8), count=h*w).reshape(h, w).astype(bool)


def make_hybrid_fit_reference(rgb, alpha, proj_params, locked_mm=None):
    """Produce a JSON-serializable reference without sending the photograph back."""
    mask = alpha > 160
    h, w = mask.shape
    keys = ("R", "center", "span", "d_cam", "rx0", "rx1", "ry0", "ry1",
            "yawDeg", "pitchDeg", "fovHDeg")
    camera = {k: np.asarray(proj_params[k]).tolist() for k in keys if k in proj_params}
    return dict(version=1, width=w, height=h, camera=camera, mask=_pack(mask),
                lines=_pack(_structural_edges(rgb, mask)), lockedMm=locked_mm)


def evaluate_hybrid_glb(glb_bytes: bytes, hybrid_fit_reference: dict) -> dict:
    """Compare the final world-space assembly without re-framing it to hide errors."""
    ref = hybrid_fit_reference
    h, w = int(ref["height"]), int(ref["width"])
    if ref["version"] != 1 or not (2 <= h <= 1024 and 2 <= w <= 1024):
        raise ValueError("Unsupported fit reference")
    mask, lines = _unpack(ref["mask"], h, w), _unpack(ref["lines"], h, w)
    if not mask.any():
        raise ValueError("Empty fit reference")
    src = ref["camera"]
    camera = {k: float(src[k]) for k in ("span", "d_cam", "rx0", "rx1", "ry0", "ry1")}
    if (not all(math.isfinite(x) for x in camera.values()) or camera["span"] <= 0
            or camera["d_cam"] <= 0 or camera["rx1"] <= camera["rx0"] or camera["ry1"] <= camera["ry0"]):
        raise ValueError("Invalid fit camera")
    for k, shape in (("center", (3,)), ("R", (3, 3))):
        camera[k] = np.asarray(src[k], np.float64)
        if camera[k].shape != shape or not np.isfinite(camera[k]).all():
            raise ValueError("Invalid camera transform")
    if glb_bytes[:4] != b"glTF" or len(glb_bytes) > 24 * 1024**2:
        raise ValueError("Expected a self-contained GLB")
    header = json.loads(glb_bytes[20:20 + int.from_bytes(glb_bytes[12:16], "little")])
    if any("uri" in item for key in ("images", "buffers") for item in header.get(key, [])):
        raise ValueError("GLB with external assets is not supported")
    scene = trimesh.load_scene(io.BytesIO(glb_bytes), file_type="glb", process=False, skip_materials=True)
    if sum(len(scene.geometry[scene.graph[node][1]].faces)
           for node in scene.graph.nodes_geometry) > 750_000:
        raise ValueError("Assembly too large for evaluation")
    mesh = scene.to_mesh()  # Applies node transforms, including all instances.
    metrics = _compare(_prepare(mesh.vertices, mesh.faces), camera, _reference(mask, lines))
    dimensions = dict(zip(("W", "D", "H"), (mesh.extents[[0, 2, 1]] * 1000).round(2).tolist()))
    if ref.get("lockedMm"):
        metrics["dimensionErrorMm"] = {
            k: round(abs(value - float(ref["lockedMm"][k])), 2) for k, value in dimensions.items()
        }
    return dict(ok=True, overallMm=dimensions, **metrics)
