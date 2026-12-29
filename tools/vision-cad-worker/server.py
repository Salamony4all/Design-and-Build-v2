"""
Local CUDA Vision-CAD geometry sidecar for Design & Build Editor.
Combines:
  - microsoft/moge-2-vits-normal (metric 3D point maps, normals, intrinsics)
  - facebook/sam2.1-hiera-tiny (promptable per-part segmentation masks)
with RANSAC floor-plane calibration and 8 GB VRAM safety offloading so local
Ollama (qwen3-vl:8b) and PyTorch never collide on VRAM.
"""

from __future__ import annotations

import base64
import gc
import io
import os
import re
import time
from typing import Any, List, Optional, Tuple

import cv2
import numpy as np
import torch
from fastapi import FastAPI, HTTPException
from PIL import Image
from pydantic import BaseModel, Field

PORT = int(os.environ.get("VISION_CAD_PORT", "8791"))
HOST = os.environ.get("VISION_CAD_HOST", "127.0.0.1")
MOGE_MODEL_ID = os.environ.get("MOGE_MODEL_ID", "microsoft/moge-2-vits-normal")
SAM_MODEL_ID = os.environ.get("SAM2_MODEL_ID", "facebook/sam2.1-hiera-tiny")
UNLOAD_VRAM_AFTER_REQUEST = os.environ.get("UNLOAD_VRAM_AFTER_REQUEST", "1") != "0"

DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
CUDA_NAME = torch.cuda.get_device_name(0) if torch.cuda.is_available() else None

app = FastAPI(title="vision-cad-worker", version="1.0.0")

_moge_model: Any = None
_sam_model: Any = None
_sam_processor: Any = None


class PartQuery(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    bbox2d: Optional[List[float]] = None  # [x0, y0, x1, y1] normalized 0..1
    point2d: Optional[List[float]] = None  # [x, y] normalized 0..1


class MeasureSceneRequest(BaseModel):
    imageDataUrl: str
    parts: List[PartQuery] = Field(default_factory=list, max_length=24)
    maxSide: int = Field(default=768, ge=256, le=1024)


class ExtractGeometryRequest(BaseModel):
    imageDataUrl: str
    maxSide: int = Field(default=640, ge=256, le=960)


class LockedDimensions(BaseModel):
    W: float = Field(ge=800, le=20000, allow_inf_nan=False)
    D: float = Field(ge=800, le=20000, allow_inf_nan=False)
    H: float = Field(ge=1200, le=8000, allow_inf_nan=False)


class CameraHint(BaseModel):
    cameraPitchDeg: Optional[float] = Field(default=None, allow_inf_nan=False)
    cameraYawDeg: Optional[float] = Field(default=None, allow_inf_nan=False)
    fovHDeg: Optional[float] = Field(default=None, allow_inf_nan=False)


class Reconstruct3DRequest(BaseModel):
    imageDataUrl: str
    maxSide: int = Field(default=768, ge=384, le=1024)
    targetFaces: int = Field(default=30000, ge=12000, le=50000)
    overallMm: Optional[dict] = None
    lockedMm: Optional[LockedDimensions] = None
    cameraHint: Optional[CameraHint] = None
    extractCad: bool = True
    extractHybrid: bool = True
    semanticPrepass: bool = True


class EvaluateHybridRequest(BaseModel):
    glbBase64: str = Field(min_length=28, max_length=32 * 1024**2)
    hybridFitReference: dict


class SkinCadGlbRequest(BaseModel):
    glbBase64: str
    decals: List[dict] = Field(default_factory=list, max_length=12)


def _decode_data_url(data_url: str) -> Image.Image:
    m = re.match(r"^data:image/(?:jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$", data_url, re.IGNORECASE)
    if not m:
        raise HTTPException(status_code=400, detail="Invalid imageDataUrl (expected JPEG/PNG/WebP base64).")
    raw = base64.b64decode(re.sub(r"\s+", "", m.group(1)))
    try:
        return Image.open(io.BytesIO(raw)).convert("RGB")
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Could not decode image: {exc}") from exc


def _resize_max_side(img: Image.Image, max_side: int) -> Image.Image:
    w, h = img.size
    scale = min(1.0, max_side / max(w, h))
    if scale >= 0.999:
        return img
    return img.resize((max(64, int(round(w * scale))), max(64, int(round(h * scale)))), Image.Resampling.LANCZOS)


def _load_moge():
    global _moge_model
    if _moge_model is None:
        try:
            from moge.model.v2 import MoGeModel  # type: ignore
        except ImportError:
            from moge.model import MoGeModel  # type: ignore
        _moge_model = MoGeModel.from_pretrained(MOGE_MODEL_ID)
        _moge_model.eval()
    _moge_model = _moge_model.to(DEVICE)
    return _moge_model


def _load_sam():
    global _sam_model, _sam_processor
    if _sam_model is None or _sam_processor is None:
        from transformers import Sam2Model, Sam2Processor

        _sam_processor = Sam2Processor.from_pretrained(SAM_MODEL_ID)
        _sam_model = Sam2Model.from_pretrained(SAM_MODEL_ID)
        _sam_model.eval()
    _sam_model = _sam_model.to(DEVICE)
    return _sam_model, _sam_processor


def _offload_vram():
    global _moge_model, _sam_model
    if not UNLOAD_VRAM_AFTER_REQUEST or DEVICE != "cuda":
        return
    try:
        if _moge_model is not None:
            _moge_model = _moge_model.to("cpu")
    except Exception:
        pass
    try:
        if _sam_model is not None:
            _sam_model = _sam_model.to("cpu")
    except Exception:
        pass
    gc.collect()
    torch.cuda.empty_cache()


def _normalize(v: np.ndarray) -> np.ndarray:
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-8 else v


def _fit_floor_plane_ransac(
    points: np.ndarray,
    normals: Optional[np.ndarray],
    valid: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Fits the dominant exhibition-hall floor plane in OpenCV camera coords
    (X right, Y down, Z forward) and returns (plane_origin, up_normal, inlier_mask).
    """
    h, w, _ = points.shape
    ys = np.arange(h)[:, None]
    cand = valid & (ys >= int(h * 0.50))
    if normals is not None:
        # In OpenCV camera frame Y points down, so floor normal points toward -Y (or +Y if flipped)
        ny = np.abs(normals[..., 1])
        strict = cand & (ny >= 0.72)
        if strict.sum() >= 120:
            cand = strict
    pts = points[cand]
    if pts.shape[0] < 40:
        # Fallback: horizontal ground frame assuming level camera
        origin = np.array([0.0, float(np.percentile(points[valid, 1], 90)) if valid.any() else 1.5, 0.0], dtype=np.float32)
        up = np.array([0.0, -1.0, 0.0], dtype=np.float32)
        return origin, up, np.zeros((h, w), dtype=bool)

    rng = np.random.default_rng(42)
    sample_idx = rng.choice(pts.shape[0], size=min(pts.shape[0], 4000), replace=False)
    sample = pts[sample_idx]
    best_inliers = -1
    best_n = np.array([0.0, -1.0, 0.0], dtype=np.float32)
    best_d = 0.0
    tol = 0.08  # 8 cm floor tolerance

    for _ in range(90):
        i0, i1, i2 = rng.integers(0, sample.shape[0], size=3)
        p0, p1, p2 = sample[i0], sample[i1], sample[i2]
        n = np.cross(p1 - p0, p2 - p0)
        ln = float(np.linalg.norm(n))
        if ln < 1e-5:
            continue
        n = n / ln
        # Floor normal must be predominantly vertical (aligned with camera Y axis)
        if abs(n[1]) < 0.70:
            continue
        if n[1] > 0:
            n = -n  # enforce up pointing toward -Y (sky)
        d = -float(np.dot(n, p0))
        inliers = int(np.sum(np.abs(sample @ n + d) < tol))
        if inliers > best_inliers:
            best_inliers = inliers
            best_n = n.astype(np.float32)
            best_d = d

    # Refine normal on all inliers using SVD
    dist_all = np.abs(pts @ best_n + best_d)
    inl_pts = pts[dist_all < tol]
    if inl_pts.shape[0] >= 50:
        center = inl_pts.mean(axis=0)
        _, _, vt = np.linalg.svd(inl_pts - center, full_matrices=False)
        n_ref = vt[-1].astype(np.float32)
        if n_ref[1] > 0:
            n_ref = -n_ref
        if abs(n_ref[1]) >= 0.65:
            best_n = _normalize(n_ref)
            best_d = -float(np.dot(best_n, center))

    origin = (-best_d * best_n).astype(np.float32)
    safe_pts = np.where(np.isfinite(points), points, 0.0)
    full_dist = np.abs(safe_pts @ best_n + best_d)
    inlier_mask = valid & (full_dist < 0.10) & (ys >= int(h * 0.45))
    return origin, best_n, inlier_mask


def _build_world_points_mm(
    points_cam: np.ndarray,
    floor_origin: np.ndarray,
    up: np.ndarray,
) -> Tuple[np.ndarray, float, float]:
    """
    Transforms OpenCV camera 3D points (meters) -> Booth World Floor frame (mm):
      +X = right, +Y = away from camera (back of booth), +Z = up above floor (floor Z=0)
    Returns (points_mm, camera_pitch_deg, camera_yaw_deg).
    """
    cam_fwd = np.array([0.0, 0.0, 1.0], dtype=np.float32)
    fwd = cam_fwd - np.dot(cam_fwd, up) * up
    if float(np.linalg.norm(fwd)) < 1e-4:
        fwd = np.array([0.0, 0.0, 1.0], dtype=np.float32)
    fwd = _normalize(fwd)
    right = _normalize(np.cross(fwd, up))
    fwd = _normalize(np.cross(up, right))

    rel = points_cam - floor_origin[None, None, :]
    wx = np.einsum("hwc,c->hw", rel, right) * 1000.0
    wy = np.einsum("hwc,c->hw", rel, fwd) * 1000.0
    wz = np.einsum("hwc,c->hw", rel, up) * 1000.0
    world_mm = np.stack([wx, wy, wz], axis=-1).astype(np.float32)

    pitch_deg = float(np.degrees(np.arcsin(np.clip(-np.dot(cam_fwd, up), -1.0, 1.0))))
    yaw_deg = float(np.degrees(np.arctan2(right[2], right[0])))
    return world_mm, round(pitch_deg, 1), round(yaw_deg, 1)


def _trimmed_median_rgb(pixels: np.ndarray, fallback=(0.75, 0.74, 0.72)) -> List[float]:
    if pixels.shape[0] == 0:
        return [float(x) for x in fallback]
    if pixels.shape[0] < 10:
        m = np.median(pixels, axis=0) / 255.0
        return [round(float(np.clip(c, 0.03, 0.98)), 4) for c in m]
    luma = 0.299 * pixels[:, 0] + 0.587 * pixels[:, 1] + 0.114 * pixels[:, 2]
    lo = float(np.percentile(luma, 15))
    hi = float(np.percentile(luma, 85))
    kept = pixels[(luma >= lo) & (luma <= hi)]
    if kept.shape[0] < 4:
        kept = pixels
    med = np.median(kept, axis=0) / 255.0
    return [round(float(np.clip(c, 0.03, 0.98)), 4) for c in med]


def _estimate_curvature_mm(pts_xy: np.ndarray) -> Tuple[bool, Optional[float]]:
    """Checks if horizontal cross-section looks curved (ring/arc/cylinder) via algebraic circle fit."""
    if pts_xy.shape[0] < 24:
        return False, None
    x = pts_xy[:, 0] - pts_xy[:, 0].mean()
    y = pts_xy[:, 1] - pts_xy[:, 1].mean()
    span = float(max(np.ptp(x), np.ptp(y)))
    if span < 350.0:
        return False, None
    A = np.column_stack([2.0 * x, 2.0 * y, np.ones_like(x)])
    b = x * x + y * y
    try:
        sol, _, _, _ = np.linalg.lstsq(A, b, rcond=None)
        cx, cy, c0 = sol
        r_sq = c0 + cx * cx + cy * cy
        if r_sq <= 0:
            return False, None
        radius = float(np.sqrt(r_sq))
        if radius < 160.0 or radius > 9000.0:
            return False, None
        dists = np.sqrt((x - cx) ** 2 + (y - cy) ** 2)
        rel_err = float(np.median(np.abs(dists - radius)) / max(1.0, radius))
        # Compare against a simple straight line fit error
        cov = np.cov(x, y)
        eigvals = np.linalg.eigvalsh(cov)
        line_err = float(np.sqrt(max(eigvals[0], 0.0)) / max(1.0, span))
        if rel_err < 0.14 and rel_err * 1.4 < line_err:
            return True, round(radius, 1)
    except Exception:
        pass
    return False, None


@app.get("/health")
def health():
    try:
        from reconstruct_3d import is_hy2_cached
        hy2_cached = is_hy2_cached()
    except Exception:
        hy2_cached = False
    return {
        "status": "ok",
        "engine": "vision-cad-worker",
        "device": DEVICE,
        "cudaName": CUDA_NAME,
        "mogeModel": MOGE_MODEL_ID,
        "samModel": SAM_MODEL_ID,
        "mogeLoaded": _moge_model is not None,
        "samLoaded": _sam_model is not None,
        "hy2Cached": hy2_cached,
        "unloadAfterRequest": UNLOAD_VRAM_AFTER_REQUEST,
    }


@app.post("/v1/extract-geometry")
def extract_geometry(req: ExtractGeometryRequest):
    """Zero-template deterministic 3D metric geometry extraction from MoGe-2 points + normals."""
    from geom_extractor import extract_booth_geometry_from_moge

    t0 = time.time()
    pil_img = _resize_max_side(_decode_data_url(req.imageDataUrl), req.maxSide)
    rgb = np.array(pil_img, dtype=np.uint8)
    try:
        moge = _load_moge()
        img_tensor = torch.from_numpy(rgb).permute(2, 0, 1).float().to(DEVICE) / 255.0
        with torch.no_grad():
            if DEVICE == "cuda":
                with torch.amp.autocast("cuda", dtype=torch.float16):
                    out = moge.infer(img_tensor)
            else:
                out = moge.infer(img_tensor)

        pts_cam = out["points"].detach().float().cpu().numpy()
        depth_cam = out["depth"].detach().float().cpu().numpy()
        valid = out["mask"].detach().cpu().numpy().astype(bool) & np.isfinite(pts_cam).all(axis=-1) & (depth_cam > 0.1)
        normals_np = out["normal"].detach().float().cpu().numpy() if "normal" in out else None
        if normals_np is None and "normals" in out:
            normals_np = out["normals"].detach().float().cpu().numpy()
        if normals_np is not None:
            valid = valid & np.isfinite(normals_np).all(axis=-1)
            normals_np = np.where(np.isfinite(normals_np), normals_np, 0.0).astype(np.float32)
        intrinsics = out["intrinsics"].detach().float().cpu().numpy() if "intrinsics" in out else None

        fov_h_deg = 58.0
        if intrinsics is not None and intrinsics.shape == (3, 3) and intrinsics[0, 0] > 1e-4:
            fx_norm = float(intrinsics[0, 0])
            fov_h_deg = float(np.degrees(2.0 * np.arctan(0.5 / fx_norm)))

        floor_origin, up_vec, _ = _fit_floor_plane_ransac(pts_cam, normals_np, valid)
        world_mm, cam_pitch_deg, cam_yaw_deg = _build_world_points_mm(pts_cam, floor_origin, up_vec)
        valid = valid & np.isfinite(world_mm).all(axis=-1)
        world_mm = np.where(valid[..., None], world_mm, 0.0).astype(np.float32)

        geom = extract_booth_geometry_from_moge(
            rgb=rgb,
            pts_cam=pts_cam,
            depth_cam=depth_cam,
            normals_cam=normals_np,
            valid=valid,
            floor_origin=floor_origin,
            up_vec=up_vec,
            world_mm=world_mm,
            cam_pitch_deg=cam_pitch_deg,
            cam_yaw_deg=cam_yaw_deg,
            fov_h_deg=fov_h_deg,
            trimmed_rgb_fn=_trimmed_median_rgb,
        )
        return {
            "ok": True,
            "engine": "moge2-3d-vector-extractor",
            "device": DEVICE,
            "cudaName": CUDA_NAME,
            "elapsedMs": int((time.time() - t0) * 1000),
            **geom,
        }
    except Exception as exc:
        return {"ok": False, "error": str(exc), "device": DEVICE}
    finally:
        _offload_vram()


def _segment_boxes_sam(pil_img: Image.Image, boxes_px: List[List[float]]) -> List[np.ndarray]:
    """Segments multiple pixel bounding boxes with SAM 2.1 and offloads VRAM immediately."""
    w, h = pil_img.size
    masks_out: List[np.ndarray] = []
    if not boxes_px:
        return masks_out
    try:
        sam_model, sam_processor = _load_sam()
        for bx in boxes_px:
            try:
                x0 = float(np.clip(bx[0], 0.0, max(1.0, w - 2.0)))
                y0 = float(np.clip(bx[1], 0.0, max(1.0, h - 2.0)))
                x1 = float(np.clip(bx[2], x0 + 2.0, float(w)))
                y1 = float(np.clip(bx[3], y0 + 2.0, float(h)))
                inputs = sam_processor(
                    images=pil_img,
                    input_boxes=[[[x0, y0, x1, y1]]],
                    return_tensors="pt",
                ).to(DEVICE)
                with torch.no_grad():
                    sam_out = sam_model(**inputs)
                masks_post = sam_processor.post_process_masks(
                    sam_out.pred_masks.cpu(),
                    inputs["original_sizes"].cpu(),
                )
                cand_masks = masks_post[0]
                iou_scores = (
                    sam_out.iou_scores[0, 0].detach().float().cpu().numpy()
                    if hasattr(sam_out, "iou_scores")
                    else np.array([1.0])
                )
                best_idx = int(np.argmax(iou_scores))
                bin_mask = cand_masks[0, best_idx].numpy().astype(bool)
                if float(bin_mask.mean()) < 0.0005:
                    bin_mask = np.zeros((h, w), dtype=bool)
                    bin_mask[int(y0):int(y1), int(x0):int(x1)] = True
                masks_out.append(bin_mask)
            except Exception:
                fb = np.zeros((h, w), dtype=bool)
                fb[int(np.clip(bx[1], 0, h - 1)):int(np.clip(bx[3], 1, h)), int(np.clip(bx[0], 0, w - 1)):int(np.clip(bx[2], 1, w))] = True
                masks_out.append(fb)
        return masks_out
    finally:
        _offload_vram()


@app.post("/v1/reconstruct-3d")
def reconstruct_3d(req: Reconstruct3DRequest):
    """
    1:1 360° booth reconstruction:
      1. Run rembg u2net once (CPU)
      2. Measure the floor frame for component reconstruction or foreground recovery
      3. CPU-RAM cached Hunyuan3D-2.0-Turbo (1.1B FlashVDM, 5 steps, octree 320)
         -> in-memory decimate 30k tris -> dual-atlas UV-textured JPEG PBR GLB + 4-view PNG
    """
    from geom_extractor import extract_booth_geometry_from_moge
    from reconstruct_3d import compute_rembg_alpha, reconstruct_booth_3d_hunyuan

    t0 = time.time()
    pil_img = _resize_max_side(_decode_data_url(req.imageDataUrl), req.maxSide)
    rgb = np.array(pil_img, dtype=np.uint8)
    H, W = rgb.shape[:2]

    rembg_a, fg_frac = compute_rembg_alpha(rgb)
    _ys_r, _xs_r = np.where(rembg_a > 128)
    x_span = float(_xs_r.max() - _xs_r.min()) / float(max(1, W)) if _xs_r.size >= 40 else 0.0
    needs_moge_fg = (fg_frac < 0.42) or (x_span < 0.72)

    locked_mm = req.lockedMm.model_dump() if req.lockedMm else None
    camera_hint = req.cameraHint.model_dump(exclude_none=True) if req.cameraHint else {}
    overall_mm = None
    if isinstance(req.overallMm, dict):
        try:
            mw = float(req.overallMm.get("W", 0))
            md = float(req.overallMm.get("D", 0))
            mh = float(req.overallMm.get("H", 0))
            if mw > 0 and md > 0 and mh > 0:
                overall_mm = {"W": mw, "D": md, "H": mh}
        except Exception:
            overall_mm = None

    fg_moge = None
    used_moge_prepass = False
    component_world = None
    needs_components = req.extractHybrid and req.semanticPrepass and locked_mm is None
    if needs_components or (overall_mm is None and locked_mm is None) or needs_moge_fg or not camera_hint:
        used_moge_prepass = True
        try:
            moge = _load_moge()
            img_tensor = torch.from_numpy(rgb).permute(2, 0, 1).float().to(DEVICE) / 255.0
            with torch.no_grad():
                if DEVICE == "cuda":
                    with torch.amp.autocast("cuda", dtype=torch.float16):
                        out = moge.infer(img_tensor)
                else:
                    out = moge.infer(img_tensor)
            pts_cam = out["points"].detach().float().cpu().numpy()
            depth_cam = out["depth"].detach().float().cpu().numpy()
            valid = out["mask"].detach().cpu().numpy().astype(bool) & np.isfinite(pts_cam).all(axis=-1) & (depth_cam > 0.1)
            normals_np = out["normal"].detach().float().cpu().numpy() if "normal" in out else None
            if normals_np is None and "normals" in out:
                normals_np = out["normals"].detach().float().cpu().numpy()
            if normals_np is not None:
                valid = valid & np.isfinite(normals_np).all(axis=-1)
                normals_np = np.where(np.isfinite(normals_np), normals_np, 0.0).astype(np.float32)
            intrinsics = out["intrinsics"].detach().float().cpu().numpy() if "intrinsics" in out else None
            fov_h_deg = 58.0
            if intrinsics is not None and intrinsics.shape == (3, 3) and intrinsics[0, 0] > 1e-4:
                fov_h_deg = float(np.degrees(2.0 * np.arctan(0.5 / float(intrinsics[0, 0]))))

            floor_origin, up_vec, floor_inliers = _fit_floor_plane_ransac(pts_cam, normals_np, valid)
            world_mm, cam_pitch_deg, cam_yaw_deg = _build_world_points_mm(pts_cam, floor_origin, up_vec)
            if intrinsics is not None and np.isfinite(fov_h_deg):
                camera_hint.setdefault("fovHDeg", fov_h_deg)
            if floor_inliers.sum() >= 50:
                camera_hint.setdefault("cameraPitchDeg", cam_pitch_deg)
            valid = valid & np.isfinite(world_mm).all(axis=-1)
            if needs_components:
                # Preserve measured rays through openings. The component fitter
                # gates them by the registered foreground and its own depth limits.
                component_world = world_mm
            world_mm = np.where(valid[..., None], world_mm, 0.0).astype(np.float32)
            if overall_mm is None and locked_mm is None:
                geom = extract_booth_geometry_from_moge(
                    rgb=rgb,
                    pts_cam=pts_cam,
                    depth_cam=depth_cam,
                    normals_cam=normals_np,
                    valid=valid,
                    floor_origin=floor_origin,
                    up_vec=up_vec,
                    world_mm=world_mm,
                    cam_pitch_deg=cam_pitch_deg,
                    cam_yaw_deg=cam_yaw_deg,
                    fov_h_deg=fov_h_deg,
                    trimmed_rgb_fn=_trimmed_median_rgb,
                )
                overall_mm = geom.get("overallMm")
                if "cameraYawDeg" in geom:
                    camera_hint.setdefault("cameraYawDeg", geom["cameraYawDeg"])

            if needs_moge_fg:
                hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
                luma = hsv[..., 2]
                wy, wz = world_mm[..., 1], world_mm[..., 2]
                ys_g = np.arange(H)[:, None]
                xs_g = np.arange(W)[None, :]
                clit = valid & (luma > 36) & (xs_g >= int(W * 0.12)) & (xs_g <= int(W * 0.88)) & (ys_g >= int(H * 0.10)) & (ys_g <= int(H * 0.92))
                if int(clit.sum()) >= 80:
                    y08, y84 = np.percentile(wy[clit], [8, 84])
                    d_span = float(np.clip((y84 - y08) * 1.38, 3200.0, 8200.0))
                    fg = valid & (wy >= y08 - 550.0) & (wy <= y08 + d_span) & (wz >= -60.0) & (wz <= 6200.0) & ~((luma < 32) & (wz > 260.0))
                    if normals_np is not None:
                        wnz = np.einsum("hwc,c->hw", normals_np, up_vec)
                        ceil_cand = valid & (np.abs(wnz) > 0.72) & (wz > 2000.0)
                        nc, cl, cs, _ = cv2.connectedComponentsWithStats(ceil_cand.astype(np.uint8))
                        for cid in range(1, nc):
                            if cs[cid, cv2.CC_STAT_TOP] <= int(H * 0.04) and cs[cid, cv2.CC_STAT_WIDTH] / float(W) >= 0.80:
                                fg &= (cl != cid)
                    fg_moge = fg
        except Exception as exc:
            print(f"[reconstruct-3d] MoGe-2 pre-pass warning: {exc}")
        finally:
            _offload_vram()

    try:
        res = reconstruct_booth_3d_hunyuan(
            rgb=rgb,
            overall_mm=overall_mm,
            locked_mm=locked_mm,
            camera_hint=camera_hint,
            moge_fg_mask=fg_moge,
            precomputed_rembg_a=rembg_a,
            target_faces=req.targetFaces,
            device=DEVICE,
            extract_cad=req.extractCad,
            extract_hybrid=req.extractHybrid,
            semantic_prepass=req.semanticPrepass,
            component_world=component_world,
            segment_boxes_fn=_segment_boxes_sam,
        )
        res["usedMogePrepass"] = used_moge_prepass
        res["rembgFgFrac"] = round(fg_frac, 3)
        res["totalElapsedMs"] = int((time.time() - t0) * 1000)
        res["device"] = DEVICE
        res["cudaName"] = CUDA_NAME
        return res
    except Exception as exc:
        return {"ok": False, "error": str(exc), "device": DEVICE}
    finally:
        _offload_vram()


@app.post("/v1/evaluate-hybrid")
def evaluate_hybrid(req: EvaluateHybridRequest):
    """Score the final untextured world-space assembly with the original camera."""
    from hybrid_fit import evaluate_hybrid_glb

    try:
        raw_glb = base64.b64decode(req.glbBase64, validate=True)
        return evaluate_hybrid_glb(raw_glb, req.hybridFitReference)
    except Exception as exc:
        return {"ok": False, "error": f"Could not evaluate hybrid geometry: {exc}"}


@app.post("/v1/skin-cad-glb")
def skin_cad_glb(req: SkinCadGlbRequest):
    """Applies procedural wood-grain / satin PBR + flat rectified signage decals onto a crisp Sculta GLB."""
    from glb_enhancer import enhance_sculta_cad_glb

    t0 = time.time()
    try:
        raw_glb = base64.b64decode(req.glbBase64)
        enh_glb, png_bytes, n_decals = enhance_sculta_cad_glb(raw_glb, req.decals)
        return {
            "ok": True,
            "glbBase64": base64.b64encode(enh_glb).decode("ascii"),
            "previewPngBase64": base64.b64encode(png_bytes).decode("ascii"),
            "decalsApplied": n_decals,
            "elapsedMs": int((time.time() - t0) * 1000),
        }
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


@app.post("/v1/measure-scene")
def measure_scene(req: MeasureSceneRequest):
    t0 = time.time()
    pil_img = _resize_max_side(_decode_data_url(req.imageDataUrl), req.maxSide)
    rgb = np.array(pil_img, dtype=np.uint8)
    h, w, _ = rgb.shape

    try:
        # ---- Stage 1: MoGe-2 Metric 3D Point Map + Normals + Intrinsics ----
        moge = _load_moge()
        img_tensor = torch.from_numpy(rgb).permute(2, 0, 1).float().to(DEVICE) / 255.0
        with torch.no_grad():
            if DEVICE == "cuda":
                with torch.amp.autocast("cuda", dtype=torch.float16):
                    out = moge.infer(img_tensor)
            else:
                out = moge.infer(img_tensor)

        pts_cam = out["points"].detach().float().cpu().numpy()
        depth_cam = out["depth"].detach().float().cpu().numpy()
        valid = out["mask"].detach().cpu().numpy().astype(bool) & np.isfinite(pts_cam).all(axis=-1) & (depth_cam > 0.1)
        normals_np = out["normal"].detach().float().cpu().numpy() if "normal" in out else None
        if normals_np is None and "normals" in out:
            normals_np = out["normals"].detach().float().cpu().numpy()
        intrinsics = out["intrinsics"].detach().float().cpu().numpy() if "intrinsics" in out else None

        fov_h_deg = 58.0
        if intrinsics is not None and intrinsics.shape == (3, 3) and intrinsics[0, 0] > 1e-4:
            fx_norm = float(intrinsics[0, 0])
            fov_h_deg = float(np.degrees(2.0 * np.arctan(0.5 / fx_norm)))

        floor_origin, up_vec, floor_mask = _fit_floor_plane_ransac(pts_cam, normals_np, valid)
        world_mm, cam_pitch_deg, cam_yaw_deg = _build_world_points_mm(pts_cam, floor_origin, up_vec)

        # Estimate overall foreground booth bounds (exclude floor plane & far backdrop)
        ys_grid = np.arange(h)[:, None]
        xs_grid = np.arange(w)[None, :]
        depth_valid = depth_cam[valid]
        near_cut = float(np.percentile(depth_valid, 72)) if depth_valid.size > 50 else 15.0
        fg_all = (
            valid
            & (~floor_mask)
            & (world_mm[..., 2] >= 80.0)
            & (world_mm[..., 2] <= 7500.0)
            & (depth_cam <= near_cut)
            & (xs_grid >= int(w * 0.06))
            & (xs_grid <= int(w * 0.94))
            & (ys_grid >= int(h * 0.03))
        )
        fg_pts = world_mm[fg_all]
        if fg_pts.shape[0] >= 120:
            x_lo, x_hi = np.percentile(fg_pts[:, 0], [5, 95])
            y_lo, y_hi = np.percentile(fg_pts[:, 1], [8, 92])
            z_lo, z_hi = np.percentile(fg_pts[:, 2], [2, 97])
            booth_center_x = float((x_lo + x_hi) / 2.0)
            booth_center_y = float((y_lo + y_hi) / 2.0)
            overall_w = float(np.clip(x_hi - x_lo, 1600.0, 18000.0))
            overall_d = float(np.clip(y_hi - y_lo, 1400.0, 16000.0))
            overall_h = float(np.clip(z_hi - max(0.0, z_lo), 2200.0, 7200.0))
        else:
            booth_center_x, booth_center_y = 0.0, 5000.0
            overall_w, overall_d, overall_h = 5000.0, 4000.0, 3600.0

        # ---- Stage 2: SAM 2.1 Part Segmentation & Per-Part Metric Measurement ----
        part_results: List[dict] = []
        if req.parts:
            sam_model, sam_processor = _load_sam()
            for pq in req.parts:
                try:
                    box = None
                    pts_prompt = None
                    labels_prompt = None
                    if pq.bbox2d and len(pq.bbox2d) == 4:
                        x0 = float(np.clip(pq.bbox2d[0], 0.0, 0.96)) * w
                        y0 = float(np.clip(pq.bbox2d[1], 0.0, 0.96)) * h
                        x1 = float(np.clip(pq.bbox2d[2], pq.bbox2d[0] + 0.02, 1.0)) * w
                        y1 = float(np.clip(pq.bbox2d[3], pq.bbox2d[1] + 0.02, 1.0)) * h
                        box = [[[x0, y0, x1, y1]]]
                    elif pq.point2d and len(pq.point2d) == 2:
                        px = float(np.clip(pq.point2d[0], 0.01, 0.99)) * w
                        py = float(np.clip(pq.point2d[1], 0.01, 0.99)) * h
                        pts_prompt = [[[[px, py]]]]
                        labels_prompt = [[[1]]]
                    else:
                        continue

                    proc_kwargs: dict = {"images": pil_img, "return_tensors": "pt"}
                    if box is not None:
                        proc_kwargs["input_boxes"] = box
                    if pts_prompt is not None:
                        proc_kwargs["input_points"] = pts_prompt
                        proc_kwargs["input_labels"] = labels_prompt

                    inputs = sam_processor(**proc_kwargs).to(DEVICE)
                    with torch.no_grad():
                        sam_out = sam_model(**inputs)

                    masks_post = sam_processor.post_process_masks(
                        sam_out.pred_masks.cpu(),
                        inputs["original_sizes"].cpu(),
                    )
                    cand_masks = masks_post[0]  # (num_obj, num_masks, H, W)
                    iou_scores = sam_out.iou_scores[0, 0].detach().float().cpu().numpy() if hasattr(sam_out, "iou_scores") else np.array([1.0])
                    best_idx = int(np.argmax(iou_scores))
                    bin_mask = cand_masks[0, best_idx].numpy().astype(bool)
                    area_frac = float(bin_mask.mean())

                    # Fall back to bbox interior if SAM mask is degenerate
                    if area_frac < 0.0005 and box is not None:
                        b0 = box[0][0]
                        bin_mask = np.zeros((h, w), dtype=bool)
                        bin_mask[int(b0[1]):int(b0[3]), int(b0[0]):int(b0[2])] = True
                        area_frac = float(bin_mask.mean())

                    part_pixels = rgb[bin_mask]
                    my, mx = np.where(bin_mask)
                    if my.size > 0:
                        py0, py1 = int(my.min()), int(my.max()) + 1
                        span_y = max(1, py1 - py0)
                        top_sel = bin_mask & (ys_grid < py0 + int(span_y * 0.24))
                        mid_sel = bin_mask & (ys_grid >= py0 + int(span_y * 0.24)) & (ys_grid <= py0 + int(span_y * 0.76))
                        bot_sel = bin_mask & (ys_grid > py0 + int(span_y * 0.76))
                        header_rgb = _trimmed_median_rgb(rgb[top_sel] if top_sel.any() else part_pixels)
                        body_rgb = _trimmed_median_rgb(rgb[mid_sel] if mid_sel.any() else part_pixels)
                        base_rgb = _trimmed_median_rgb(rgb[bot_sel] if bot_sel.any() else part_pixels)
                    else:
                        header_rgb = body_rgb = base_rgb = _trimmed_median_rgb(part_pixels)

                    full_rgb = _trimmed_median_rgb(part_pixels)
                    luma_vals = (0.299 * part_pixels[:, 0] + 0.587 * part_pixels[:, 1] + 0.114 * part_pixels[:, 2]) if part_pixels.size else np.array([])
                    bright_frac = float((luma_vals > 218).mean()) if luma_vals.size else 0.0

                    p_valid = bin_mask & valid
                    p_pts = world_mm[p_valid]
                    if p_pts.shape[0] >= 25:
                        lx, rx = np.percentile(p_pts[:, 0], [10, 90])
                        ny_, fy_ = np.percentile(p_pts[:, 1], [10, 90])
                        bz, tz = np.percentile(p_pts[:, 2], [8, 92])
                        pw_mm = float(np.clip(rx - lx, 120.0, 14000.0))
                        pd_mm = float(np.clip(fy_ - ny_, 120.0, 12000.0))
                        ph_mm = float(np.clip(tz - bz, 80.0, 6500.0))
                        cx_mm = float((lx + rx) / 2.0 - booth_center_x)
                        cy_mm = float((ny_ + fy_) / 2.0 - booth_center_y)
                        is_curved, radius_mm = _estimate_curvature_mm(p_pts[:, :2])
                        part_results.append({
                            "id": pq.id,
                            "maskAreaFrac": round(area_frac, 4),
                            "iouScore": round(float(iou_scores[best_idx]), 3),
                            "widthMm": round(pw_mm, 1),
                            "depthMm": round(pd_mm, 1),
                            "heightMm": round(ph_mm, 1),
                            "xMm": round(cx_mm, 1),
                            "yMm": round(cy_mm, 1),
                            "zBottomMm": round(max(0.0, float(bz)), 1),
                            "zTopMm": round(max(0.0, float(tz)), 1),
                            "isCurved": is_curved,
                            "radiusMm": radius_mm,
                            "colorRgb": full_rgb,
                            "headerColorRgb": header_rgb,
                            "bodyColorRgb": body_rgb,
                            "baseColorRgb": base_rgb,
                            "brightFraction": round(bright_frac, 3),
                        })
                    else:
                        part_results.append({
                            "id": pq.id,
                            "maskAreaFrac": round(area_frac, 4),
                            "iouScore": round(float(iou_scores[best_idx]), 3),
                            "colorRgb": full_rgb,
                            "headerColorRgb": header_rgb,
                            "bodyColorRgb": body_rgb,
                            "baseColorRgb": base_rgb,
                            "brightFraction": round(bright_frac, 3),
                        })
                except Exception as part_err:
                    part_results.append({"id": pq.id, "maskAreaFrac": 0.0, "error": str(part_err)})

        elapsed_ms = int((time.time() - t0) * 1000)
        return {
            "ok": True,
            "engine": "moge2+sam2.1",
            "device": DEVICE,
            "cudaName": CUDA_NAME,
            "imageSize": [w, h],
            "fovHDeg": round(fov_h_deg, 1),
            "cameraPitchDeg": cam_pitch_deg,
            "cameraYawDeg": cam_yaw_deg,
            "overallMm": {
                "W": round(overall_w, 0),
                "D": round(overall_d, 0),
                "H": round(overall_h, 0),
            },
            "parts": part_results,
            "elapsedMs": elapsed_ms,
        }
    except Exception as exc:
        return {"ok": False, "error": str(exc), "device": DEVICE}
    finally:
        _offload_vram()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=HOST, port=PORT, log_level="info")
