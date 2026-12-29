"""
1:1 360° Booth Reconstruction Pipeline (Hunyuan3D-2.0-Turbo 1.1B FlashVDM).

Optimized for consumer 8 GB RTX GPUs (Windows Python 3.11+, zero C++ builds):
  1. Smart hybrid foreground isolation (rembg u2net + optional MoGe-2 depth mask)
     with symmetric 12% transparent padding (prevents border-clipping cube collapse)
  2. CPU-RAM cached Hunyuan3D-2.0-Turbo (1.1B FlashVDM, 5 steps, fp16, octree 320,
     in-memory transformers 5.x DINOv2 shim; 0 GB idle VRAM after offload)
  3. In-memory PyMeshLab quadric decimation (~30k tris) + non-manifold repair + exact
     metric calibration (glTF Y-up meters, min_Y = 0, calibrated to MoGe-2 overallMm)
  4. Dual-atlas silhouette-aligned projected UV photo texture (`TEXCOORD_0` + embedded
     JPEG `baseColorTexture` in matte double-sided PBR GLB): sharp logos on front-visible
     faces, softly blurred seam-free color on grazing side/back/occluded faces
  5. Fast per-pixel barycentric UV 4-view studio quad PNG (ISO / FRONT / RIGHT / TOP)
"""

from __future__ import annotations

import base64
import gc
import io
import math
import time
from typing import Any, Dict, Optional, Tuple

import cv2
import numpy as np
import pymeshlab
import torch
import trimesh
from PIL import Image
from hybrid_photo import nearest_foreground
from hybrid_fit import fit_perspective_camera, make_hybrid_fit_reference

_REMBG_SESSION = None
_HY2_PIPE = None


def is_hy2_cached() -> bool:
    return _HY2_PIPE is not None


def _get_rembg_session():
    global _REMBG_SESSION
    if _REMBG_SESSION is None:
        from rembg import new_session

        _REMBG_SESSION = new_session("u2net")
    return _REMBG_SESSION


def _install_transformers5_dinov2_shim() -> None:
    """Adapts transformers 4.x DINOv2 checkpoint keys to transformers 5.x module names in-memory."""
    from hy3dgen.shapegen.models import conditioner as cond_mod

    cls = cond_mod.SingleImageEncoder
    if getattr(cls, "_t5_shim", False):
        return
    orig_load = cls.load_state_dict

    def _remap_load(self, state_dict, strict=True, assign=False):
        new_sd = {}
        for k, v in state_dict.items():
            if ".mlp.weights_in." in k:
                half = v.shape[0] // 2
                new_sd[k.replace(".mlp.weights_in.", ".mlp.gate_proj.")] = v[:half]
                new_sd[k.replace(".mlp.weights_in.", ".mlp.up_proj.")] = v[half:]
                continue
            nk = (
                k.replace(".attention.attention.query.", ".attention.q_proj.")
                .replace(".attention.attention.key.", ".attention.k_proj.")
                .replace(".attention.attention.value.", ".attention.v_proj.")
                .replace(".attention.output.dense.", ".attention.o_proj.")
                .replace(".mlp.weights_out.", ".mlp.down_proj.")
            )
            new_sd[nk] = v
        return orig_load(self, new_sd, strict=strict, assign=assign)

    cls.load_state_dict = _remap_load
    cls._t5_shim = True


def _acquire_hy2_pipe(device: str):
    """Loads Hunyuan3D-2.0-Turbo once into CPU RAM and moves to CUDA per request."""
    global _HY2_PIPE
    _install_transformers5_dinov2_shim()
    if _HY2_PIPE is None:
        from hy3dgen.shapegen import Hunyuan3DDiTFlowMatchingPipeline

        pipe = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained(
            "tencent/Hunyuan3D-2",
            subfolder="hunyuan3d-dit-v2-0-turbo",
            use_safetensors=True,
            dtype=torch.float16,
            device=device,
        )
        if hasattr(pipe, "enable_flashvdm"):
            pipe.enable_flashvdm()
        pipe.to(device=device, dtype=torch.float16)
        _HY2_PIPE = pipe
    else:
        _HY2_PIPE.to(device=device, dtype=torch.float16)
    return _HY2_PIPE


def _offload_hy2_pipe() -> None:
    """Moves cached Hunyuan3D pipeline back to system CPU RAM (0 GB idle VRAM)."""
    global _HY2_PIPE
    if _HY2_PIPE is not None:
        try:
            _HY2_PIPE.to(device="cpu")
        except Exception:
            pass
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


def detect_studio_backdrop_alpha(rgb: np.ndarray) -> Optional[Tuple[np.ndarray, float]]:
    """
    Border-seeded studio backdrop flood-fill for clean white/gray/black 3D renders.
    Preserves BOTH wings, bright white interior walls, and hanging dark ceilings
    that `rembg` (u2net) single-subject saliency otherwise chops in half.
    """
    H, W = rgb.shape[:2]
    if H < 32 or W < 32:
        return None
    top = rgb[: max(4, int(H * 0.05)), :]
    bg_col = np.median(top.reshape(-1, 3), axis=0)
    d_top = np.max(np.abs(top.astype(np.int16) - bg_col[None, None, :]), axis=-1)
    top_match = float((d_top <= 14).mean())
    if top_match < 0.40:
        return None
    bg_mean = float(bg_col.mean())
    matched_px = top[d_top <= 14]
    if not (bg_mean >= 200.0 or (bg_mean >= 140.0 and float(np.std(matched_px)) <= 10.0)):
        return None

    # Only pixels matching the uniform studio backdrop color connected to an image border
    bg_cand = np.max(np.abs(rgb.astype(np.int16) - bg_col[None, None, :]), axis=-1) <= 14
    num_c, lbl = cv2.connectedComponents(bg_cand.astype(np.uint8), connectivity=4)
    if num_c <= 1:
        return None
    border_ids = np.unique(
        np.concatenate([lbl[0, :], lbl[-1, :], lbl[:, 0], lbl[:, -1]])
    )
    border_ids = border_ids[border_ids > 0]
    if border_ids.size == 0:
        return None
    ext_bg = np.isin(lbl, border_ids)
    fg = (~ext_bg).astype(np.uint8)
    k3 = np.ones((3, 3), dtype=np.uint8)
    fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, k3)
    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, k3)
    fg_frac = float(fg.mean())
    ys, xs = np.where(fg > 0)
    if xs.size < 40:
        return None
    x_span = float(xs.max() - xs.min()) / float(max(1, W))
    if not (0.25 <= fg_frac <= 0.96 and x_span >= 0.50):
        return None
    return (fg * 255).astype(np.uint8), fg_frac


def compute_rembg_alpha(rgb: np.ndarray) -> Tuple[np.ndarray, float]:
    """Uses border-seeded studio backdrop flood-fill first, falling back to rembg u2net."""
    studio = detect_studio_backdrop_alpha(rgb)
    if studio is not None:
        return studio
    from rembg import remove

    im = Image.fromarray(rgb, "RGB")
    rembg_rgba = remove(im, session=_get_rembg_session())
    rembg_a = np.asarray(rembg_rgba, dtype=np.uint8)[..., 3].copy()
    fg_frac = float((rembg_a > 128).mean())
    return rembg_a, fg_frac


def _build_hybrid_padded_rgba(
    rgb: np.ndarray,
    moge_fg_mask: Optional[np.ndarray] = None,
    precomputed_rembg_a: Optional[np.ndarray] = None,
) -> Tuple[Image.Image, np.ndarray, np.ndarray, tuple[int, int, int, int]]:
    """
    Returns (padded_rgba_pil, cropped_rgb, cropped_alpha_mask, source_frame).
    Uses studio backdrop flood-fill or rembg u2net; when foreground coverage is
    low (<42%) or misses an entire wing (x_span < 0.72), fuses MoGe-2 depth fg.
    """
    H, W = rgb.shape[:2]
    if precomputed_rembg_a is not None:
        rembg_a = precomputed_rembg_a
        fg_frac = float((rembg_a > 128).mean())
    else:
        rembg_a, fg_frac = compute_rembg_alpha(rgb)

    alpha = rembg_a.copy()
    _ys_r, _xs_r = np.where(alpha > 128)
    x_span = float(_xs_r.max() - _xs_r.min()) / float(max(1, W)) if _xs_r.size >= 40 else 0.0
    if (fg_frac < 0.42 or x_span < 0.72) and moge_fg_mask is not None:
        mm = moge_fg_mask.astype(np.uint8)
        if mm.shape != (H, W):
            mm = cv2.resize(mm, (W, H), interpolation=cv2.INTER_NEAREST)
        ys_g = np.arange(H)[:, None]
        xs_g = np.arange(W)[None, :]
        clip = (xs_g >= int(W * 0.06)) & (xs_g <= int(W * 0.94)) & (ys_g >= int(H * 0.04))
        # Extend a clipped silhouette without painting over known enclosed openings.
        _, bg = cv2.connectedComponents((alpha <= 128).astype(np.uint8))
        outside = np.unique(np.concatenate([bg[0], bg[-1], bg[:, 0], bg[:, -1]]))
        extend = (mm > 0) & clip & np.isin(bg, outside[outside != 0])
        alpha[extend] = 255
        alpha = cv2.morphologyEx(alpha, cv2.MORPH_OPEN, np.ones((3, 3), dtype=np.uint8))

    ys, xs = np.where(alpha > 128)
    if xs.size < 40:
        x0, y0 = 0, 0
        crop_rgb = rgb.copy()
        crop_a = np.full((H, W), 255, dtype=np.uint8)
    else:
        x0 = max(0, int(xs.min()) - 4)
        x1 = min(W, int(xs.max()) + 5)
        y0 = max(0, int(ys.min()) - 4)
        y1 = min(H, int(ys.max()) + 5)
        crop_rgb = rgb[y0:y1, x0:x1].copy()
        crop_a = alpha[y0:y1, x0:x1].copy()

    ch, cw = crop_rgb.shape[:2]
    pad = max(64, int(round(0.12 * max(cw, ch))))
    rgba_crop = np.dstack([crop_rgb, crop_a])
    pil_crop = Image.fromarray(rgba_crop, "RGBA")
    padded = Image.new("RGBA", (cw + 2 * pad, ch + 2 * pad), (0, 0, 0, 0))
    padded.paste(pil_crop, (pad, pad))
    return padded, crop_rgb, crop_a, (W, H, x0, y0)


def _decimate_and_repair(mesh: trimesh.Trimesh, target_faces: int = 30000) -> trimesh.Trimesh:
    """In-memory quadric edge collapse + safe mesh cleanup via PyMeshLab (zero disk I/O)."""
    V_in = np.ascontiguousarray(mesh.vertices, dtype=np.float64)
    F_in = np.ascontiguousarray(mesh.faces, dtype=np.int32)
    ms = pymeshlab.MeshSet()
    ms.add_mesh(pymeshlab.Mesh(vertex_matrix=V_in, face_matrix=F_in))
    if ms.current_mesh().face_number() > max(120000, int(target_faces) * 4):
        ms.meshing_decimation_clustering(threshold=pymeshlab.PercentageValue(0.38))
    if ms.current_mesh().face_number() > target_faces:
        ms.meshing_decimation_quadric_edge_collapse(
            targetfacenum=int(target_faces),
            preserveboundary=True,
            preservenormal=True,
        )
    # Note: meshing_repair_non_manifold_edges triggers a Windows access violation
    # in pymeshlab 2025.7.post1 on in-memory decimated meshes; clean null/duplicate
    # faces and unreferenced vertices safely instead.
    for fn in (
        ms.meshing_remove_null_faces,
        ms.meshing_remove_duplicate_faces,
        ms.meshing_remove_unreferenced_vertices,
    ):
        try:
            fn()
        except Exception:
            pass
    cm = ms.current_mesh()
    V_out = np.asarray(cm.vertex_matrix(), dtype=np.float64)
    F_out = np.asarray(cm.face_matrix(), dtype=np.int32)
    if len(F_out) == 0:
        raise RuntimeError("Decimated mesh is empty.")
    return trimesh.Trimesh(vertices=V_out, faces=F_out, process=False)


def _calibrate_metric_scale(
    mesh: trimesh.Trimesh,
    overall_mm: Optional[Dict[str, Any]],
    locked_mm: Optional[Dict[str, Any]] = None,
) -> Tuple[trimesh.Trimesh, Dict[str, int]]:
    """Center and seat the scaffold. Estimated sizes are priors, explicit sizes are constraints."""
    V = np.array(mesh.vertices, dtype=np.float64, copy=True)
    vmin = V.min(axis=0)
    vmax = V.max(axis=0)
    ext = np.maximum(1e-5, vmax - vmin)
    center_xz = 0.5 * (vmin + vmax)
    V[:, 0] -= center_xz[0]
    V[:, 2] -= center_xz[2]
    V[:, 1] -= vmin[1]

    if locked_mm is not None:
        from scipy.sparse import coo_matrix
        from scipy.sparse.csgraph import connected_components

        target = np.array([locked_mm[k] for k in ("W", "H", "D")], dtype=np.float64) / 1000
        if np.any(vmax - vmin < 1e-5) or not np.isfinite(target).all() or np.any(target <= 0):
            raise ValueError("Cannot fit a degenerate envelope to locked dimensions")
        factors = target / ext
        result = V * factors
        # Keep small isolated objects round. Move their anchors with the structure,
        # but scale each uniformly and retain its bottom contact with the floor.
        edges = mesh.edges
        graph = coo_matrix((np.ones(len(edges), np.uint8), edges.T), shape=(len(V), len(V)))
        n, ids = connected_components(graph, directed=False)
        if n > 1:
            lower = np.full((n, 3), np.inf)
            upper = np.full((n, 3), -np.inf)
            np.minimum.at(lower, ids, V)
            np.maximum.at(upper, ids, V)
            detail = np.max((upper - lower) / ext, axis=1) < 0.45
            anchor = 0.5 * (lower + upper)
            anchor[:, 1] = lower[:, 1]
            uniform = float(np.cbrt(np.prod(factors)))
            low = np.array([-target[0] / 2, 0., -target[2] / 2])
            high = low + target
            # Features touching a boundary stay flush and contained inside the envelope.
            mapped = np.clip(anchor * factors, low + (anchor - lower) * uniform,
                             high - (upper - anchor) * uniform)
            detail &= ((upper - lower) * uniform < target).all(axis=1)
            idx = np.where(detail[ids])[0]
            result[idx] = mapped[ids[idx]] + (V[idx] - anchor[ids[idx]]) * uniform
        if not np.allclose(np.ptp(result, axis=0), target, atol=1e-6):
            # The extremal component itself is structural if moving it breaks a lock.
            result = V * factors
        mesh.vertices = result
        return mesh, {k: int(round(float(locked_mm[k]))) for k in ("W", "D", "H")}

    if overall_mm and overall_mm.get("H") and overall_mm.get("W"):
        target_h_m = float(np.clip(float(overall_mm["H"]) / 1000.0, 2.4, 6.2))
        target_w_m = float(
            np.clip(
                max(float(overall_mm["W"]), float(overall_mm.get("D", overall_mm["W"]))) / 1000.0,
                2.8,
                11.5,
            )
        )
        s_h = target_h_m / float(ext[1])
        s_w = target_w_m / float(max(ext[0], ext[2]))
        scale = math.sqrt(max(0.05, s_h * s_w))
    else:
        scale = 3.8 / float(ext[1])

    max_xz = float(max(ext[0], ext[2])) * scale
    if max_xz > 12.0:
        scale *= 12.0 / max_xz
    final_h = float(ext[1]) * scale
    if final_h > 6.5:
        scale *= 6.5 / final_h
    elif final_h < 2.2:
        scale *= 2.2 / final_h

    V *= scale
    mesh.vertices = V
    final_ext = V.max(axis=0) - V.min(axis=0)
    return mesh, {
        "W": int(round(float(final_ext[0]) * 1000.0)),
        "D": int(round(float(final_ext[2]) * 1000.0)),
        "H": int(round(float(final_ext[1]) * 1000.0)),
    }


def _rot_matrix_yp(yaw_deg: float, pitch_deg: float) -> np.ndarray:
    y, p = math.radians(yaw_deg), math.radians(pitch_deg)
    cy, sy = math.cos(y), math.sin(y)
    cp, sp = math.cos(p), math.sin(p)
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], dtype=np.float32)
    Rx = np.array([[1, 0, 0], [0, cp, -sp], [0, sp, cp]], dtype=np.float32)
    return Rx @ Ry


def _apply_dual_atlas_uv_texture(
    mesh: trimesh.Trimesh,
    crop_rgb: np.ndarray,
    crop_alpha: np.ndarray,
    camera_hint: Optional[Dict[str, Any]] = None,
    frame: Optional[tuple[int, int, int, int]] = None,
) -> Tuple[trimesh.Trimesh, np.ndarray, float, float, Dict[str, Any]]:
    """
    Fits a perspective pose to the silhouette, openings, visible creases and floor
    hints, then projects a dual-atlas JPEG photo texture onto `TEXCOORD_0`:
      - Left half  u in [0.004, 0.496]: sharp de-lit inpainted photo (front-visible faces)
      - Right half u in [0.504, 0.996]: softly blurred photo (side/back/occluded faces)
    Only seam vertices shared across front/back face sets are duplicated (`process=False`),
    so zero triangles straddle the atlas seam.
    """
    fg_mask = crop_alpha > 160
    ch, cw = crop_rgb.shape[:2]
    inpainted = nearest_foreground(crop_rgb, fg_mask).astype(np.float32)

    # Gentle de-lit shadow lift when booth is not predominantly dark/black
    luma = 0.299 * inpainted[..., 0] + 0.587 * inpainted[..., 1] + 0.114 * inpainted[..., 2]
    fg_luma = luma[fg_mask] if fg_mask.any() else luma.ravel()
    if float(np.percentile(fg_luma, 75)) >= 95.0:
        lift = np.where(luma < 58.0, np.clip(1.0 + (58.0 - luma) / 145.0, 1.0, 1.38), 1.0)
        inpainted = np.clip(inpainted * lift[..., None], 0.0, 255.0)
    inpainted_u8 = inpainted.astype(np.uint8)

    half_w = int(np.clip(cw, 512, 768))
    half_w = max(512, (half_w // 4) * 4)
    atlas_h = int(np.clip(round(half_w * ch / max(1, cw)), 384, 768))
    atlas_h = max(384, (atlas_h // 4) * 4)
    interp = cv2.INTER_AREA if cw >= half_w else cv2.INTER_LANCZOS4
    sharp_half = cv2.resize(inpainted_u8, (half_w, atlas_h), interpolation=interp)
    soft_half = cv2.GaussianBlur(sharp_half, (0, 0), sigmaX=16.0, sigmaY=16.0)
    atlas_rgb = np.hstack([sharp_half, soft_half])

    # JPEG-backed PIL image so trimesh embeds mimeType: "image/jpeg" (~120-200 KB)
    jb = io.BytesIO()
    Image.fromarray(atlas_rgb, "RGB").save(jb, format="JPEG", quality=90, subsampling=0)
    jb.seek(0)
    pil_atlas = Image.open(jb)
    pil_atlas.load()

    V = np.asarray(mesh.vertices, dtype=np.float32)
    F = np.asarray(mesh.faces, dtype=np.int32)
    proj_params = fit_perspective_camera(V, F, crop_rgb, crop_alpha, camera_hint=camera_hint, frame=frame)
    R, center = proj_params["R"], proj_params["center"]
    span, d_cam = proj_params["span"], proj_params["d_cam"]
    rx0, rx1 = proj_params["rx0"], proj_params["rx1"]
    ry0, ry1 = proj_params["ry0"], proj_params["ry1"]
    dx, dy = rx1 - rx0, ry1 - ry0
    Vr = (V - center) @ R.T
    z_cam = np.maximum(0.4 * span, d_cam - Vr[:, 2])
    px = Vr[:, 0] / z_cam
    py = Vr[:, 1] / z_cam

    # Classify front-visible vs side/back/occluded triangles via view-ray normal + 192x192 perspective Z-buffer
    p0, p1, p2 = Vr[F[:, 0]], Vr[F[:, 1]], Vr[F[:, 2]]
    fn_cam = np.cross(p1 - p0, p2 - p0)
    fn_cam /= np.maximum(1e-7, np.linalg.norm(fn_cam, axis=1, keepdims=True))
    fc_cam = (p0 + p1 + p2) / 3.0
    if float(np.mean(np.sum(fn_cam * fc_cam, axis=1))) < 0.0:
        fn_cam = -fn_cam

    fc_z_cam = np.maximum(0.4 * span, d_cam - fc_cam[:, 2])
    fc_px = fc_cam[:, 0] / fc_z_cam
    fc_py = fc_cam[:, 1] / fc_z_cam
    gx = np.clip(((fc_px - rx0) / dx * 191.0).astype(np.int32), 0, 191)
    gy = np.clip(((ry1 - fc_py) / dy * 191.0).astype(np.int32), 0, 191)
    zbuf = np.full((192, 192), -1e9, dtype=np.float32)
    np.maximum.at(zbuf, (gy, gx), fc_cam[:, 2])
    z_span = max(1e-4, float(np.percentile(Vr[:, 2], 99) - np.percentile(Vr[:, 2], 1)))

    view_dir = np.array([0.0, 0.0, d_cam], dtype=np.float32)[None, :] - fc_cam
    view_dir /= np.maximum(1e-7, np.linalg.norm(view_dir, axis=1, keepdims=True))
    facing = np.sum(fn_cam * view_dir, axis=1)
    front_vis = (facing >= 0.12) & (fc_cam[:, 2] >= zbuf[gy, gx] - 0.12 * z_span)

    # Normalized UV coords: v=1.0 at top of booth because trimesh glTF exporter applies (1 - v)
    u01 = np.clip((px - rx0) / dx, 0.0, 1.0)
    v01 = np.clip((py - ry0) / dy, 0.0, 1.0)

    # Duplicate only vertices shared between front and back triangle sets (zero seam stretch!)
    n_v = len(V)
    v_front = np.zeros(n_v, dtype=bool)
    v_back = np.zeros(n_v, dtype=bool)
    if front_vis.any():
        v_front[F[front_vis].ravel()] = True
    if (~front_vis).any():
        v_back[F[~front_vis].ravel()] = True
    seam_verts = np.where(v_front & v_back)[0]

    if len(seam_verts) > 0:
        V_new = np.vstack([mesh.vertices, mesh.vertices[seam_verts]])
        u01_new = np.concatenate([u01, u01[seam_verts]])
        v01_new = np.concatenate([v01, v01[seam_verts]])
        remap = np.arange(n_v, dtype=np.int32)
        remap[seam_verts] = np.arange(n_v, n_v + len(seam_verts), dtype=np.int32)
        F_new = F.copy()
        F_new[~front_vis] = remap[F[~front_vis]]
    else:
        V_new = np.asarray(mesh.vertices, dtype=np.float64).copy()
        u01_new = u01
        v01_new = v01
        F_new = F.copy()

    is_back_vert = np.zeros(len(V_new), dtype=bool)
    if (~front_vis).any():
        is_back_vert[F_new[~front_vis].ravel()] = True

    u_atlas = np.where(is_back_vert, 0.504 + 0.492 * u01_new, 0.004 + 0.492 * u01_new)
    uv_new = np.column_stack([u_atlas, v01_new]).astype(np.float32)

    textured = trimesh.Trimesh(vertices=V_new, faces=F_new, process=False)
    mat = trimesh.visual.material.PBRMaterial(
        baseColorTexture=pil_atlas,
        roughnessFactor=0.82,
        metallicFactor=0.04,
        doubleSided=True,
    )
    textured.visual = trimesh.visual.TextureVisuals(uv=uv_new, material=mat)
    return textured, atlas_rgb, round(proj_params["silhouetteIoU"], 4), proj_params["yawDeg"], proj_params


def _render_quad_png_bytes(
    mesh: trimesh.Trimesh,
    atlas_rgb: Optional[np.ndarray] = None,
    cell_size: int = 384,
) -> bytes:
    """
    Fast back-face-culled 4-view studio quad renderer with per-pixel barycentric UV
    sampling on large triangles so logos/slats are verified directly from the GLB texture.
    """
    V = np.asarray(mesh.vertices, dtype=np.float32)
    F = np.asarray(mesh.faces, dtype=np.int32)
    uv = None
    if (
        atlas_rgb is not None
        and hasattr(mesh.visual, "uv")
        and mesh.visual.uv is not None
        and len(mesh.visual.uv) == len(V)
    ):
        uv = np.asarray(mesh.visual.uv, dtype=np.float32)
        ah, aw = atlas_rgb.shape[:2]
        # Pre-sample per-face centroid UV RGB for tiny triangles
        uv_c = (uv[F[:, 0]] + uv[F[:, 1]] + uv[F[:, 2]]) / 3.0
        tx_c = np.clip((uv_c[:, 0] * (aw - 1)).astype(np.int32), 0, aw - 1)
        ty_c = np.clip(((1.0 - uv_c[:, 1]) * (ah - 1)).astype(np.int32), 0, ah - 1)
        C = atlas_rgb[ty_c, tx_c].astype(np.float32)
    elif hasattr(mesh.visual, "vertex_colors") and mesh.visual.vertex_colors is not None and len(mesh.visual.vertex_colors) == len(V):
        vc = np.asarray(mesh.visual.vertex_colors[:, :3], dtype=np.float32)
        C = vc[F].mean(axis=1)
    else:
        C = np.full((len(F), 3), (202, 198, 190), dtype=np.float32)

    vmin, vmax = V.min(axis=0), V.max(axis=0)
    center = 0.5 * (vmin + vmax)
    span = float(np.max(vmax - vmin)) or 1.0
    Vn = (V - center) / (span * 0.55)

    p0, p1, p2 = Vn[F[:, 0]], Vn[F[:, 1]], Vn[F[:, 2]]
    fn = np.cross(p1 - p0, p2 - p0)
    fn /= np.maximum(1e-7, np.linalg.norm(fn, axis=1, keepdims=True))
    fc = (p0 + p1 + p2) / 3.0
    if float(np.mean(np.sum(fn * fc, axis=1))) < 0.0:
        fn = -fn

    views = [
        ("ISO", 38.0, 22.0),
        ("FRONT", 0.0, 6.0),
        ("RIGHT", 90.0, 6.0),
        ("TOP", 0.0, 86.0),
    ]
    canvas = np.full((cell_size * 2, cell_size * 2, 3), (244, 246, 250), dtype=np.uint8)
    l1 = np.array([0.45, 0.72, 0.53], dtype=np.float32)
    l1 /= np.linalg.norm(l1)
    l2 = np.array([-0.55, 0.35, -0.45], dtype=np.float32)
    l2 /= np.linalg.norm(l2)
    half = cell_size * 0.44
    atlas_bgr = atlas_rgb[:, :, ::-1].astype(np.float32) if atlas_rgb is not None else None

    for vi, (label, yaw_d, pitch_d) in enumerate(views):
        R = _rot_matrix_yp(yaw_d, pitch_d)
        Vr = Vn @ R.T
        nr = fn @ R.T
        sx_f = Vr[:, 0] * half + cell_size * 0.5
        sy_f = -Vr[:, 1] * half + cell_size * 0.5
        sx_i = sx_f.astype(np.int32)
        sy_i = sy_f.astype(np.int32)

        a_idx, b_idx, c_idx = F[:, 0], F[:, 1], F[:, 2]
        area2d = np.abs(
            (sx_f[b_idx] - sx_f[a_idx]) * (sy_f[c_idx] - sy_f[a_idx])
            - (sx_f[c_idx] - sx_f[a_idx]) * (sy_f[b_idx] - sy_f[a_idx])
        )
        vis = np.where((nr[:, 2] >= -0.06) & (area2d >= 0.5))[0]
        zs = (Vr[a_idx[vis], 2] + Vr[b_idx[vis], 2] + Vr[c_idx[vis], 2]) / 3.0
        order = vis[np.argsort(zs)]

        shade_all = np.clip(0.38 + 0.52 * np.abs(nr @ l1) + 0.20 * np.abs(nr @ l2), 0.26, 1.10)
        col_flat = np.clip(C * shade_all[:, None], 0, 255).astype(np.uint8)

        tile = np.full((cell_size, cell_size, 3), (242, 244, 248), dtype=np.uint8)
        for fi in order:
            a, b, c = int(a_idx[fi]), int(b_idx[fi]), int(c_idx[fi])
            if uv is not None and atlas_bgr is not None and area2d[fi] > 48.0:
                ax, ay = float(sx_f[a]), float(sy_f[a])
                bx, by = float(sx_f[b]), float(sy_f[b])
                cx, cy = float(sx_f[c]), float(sy_f[c])
                denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
                if abs(denom) > 1e-4:
                    ix0 = max(0, int(math.floor(min(ax, bx, cx))))
                    ix1 = min(cell_size - 1, int(math.ceil(max(ax, bx, cx))))
                    iy0 = max(0, int(math.floor(min(ay, by, cy))))
                    iy1 = min(cell_size - 1, int(math.ceil(max(ay, by, cy))))
                    if ix1 >= ix0 and iy1 >= iy0:
                        px = np.arange(ix0, ix1 + 1, dtype=np.float32)[None, :] + 0.5
                        py = np.arange(iy0, iy1 + 1, dtype=np.float32)[:, None] + 0.5
                        inv_d = 1.0 / denom
                        w0 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) * inv_d
                        w1 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) * inv_d
                        w2 = 1.0 - w0 - w1
                        mask = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
                        if mask.any():
                            u_p = w0[mask] * uv[a, 0] + w1[mask] * uv[b, 0] + w2[mask] * uv[c, 0]
                            v_p = w0[mask] * uv[a, 1] + w1[mask] * uv[b, 1] + w2[mask] * uv[c, 1]
                            tx = np.clip((u_p * (aw - 1)).astype(np.int32), 0, aw - 1)
                            ty = np.clip(((1.0 - v_p) * (ah - 1)).astype(np.int32), 0, ah - 1)
                            sampled = np.clip(atlas_bgr[ty, tx] * shade_all[fi], 0.0, 255.0).astype(np.uint8)
                            sub = tile[iy0:iy1 + 1, ix0:ix1 + 1]
                            sub[mask] = sampled
                            continue
            pts = np.array([[sx_i[a], sy_i[a]], [sx_i[b], sy_i[b]], [sx_i[c], sy_i[c]]], dtype=np.int32)
            cc = col_flat[fi]
            cv2.fillConvexPoly(tile, pts, (int(cc[2]), int(cc[1]), int(cc[0])), lineType=cv2.LINE_8)

        cv2.putText(tile, label, (12, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (38, 44, 56), 2, cv2.LINE_AA)
        cv2.rectangle(tile, (0, 0), (cell_size - 1, cell_size - 1), (218, 222, 230), 1)
        r = (vi // 2) * cell_size
        c0 = (vi % 2) * cell_size
        canvas[r:r + cell_size, c0:c0 + cell_size] = tile

    ok, buf = cv2.imencode(".png", canvas)
    if not ok:
        raise RuntimeError("PNG encode failed.")
    return buf.tobytes()


def reconstruct_booth_3d_hunyuan(
    rgb: np.ndarray,
    overall_mm: Optional[Dict[str, Any]] = None,
    moge_fg_mask: Optional[np.ndarray] = None,
    precomputed_rembg_a: Optional[np.ndarray] = None,
    target_faces: int = 30000,
    device: str = "cuda",
    extract_cad: bool = True,
    extract_hybrid: bool = True,
    segment_boxes_fn: Any = None,
    locked_mm: Optional[Dict[str, Any]] = None,
    camera_hint: Optional[Dict[str, Any]] = None,
    semantic_prepass: bool = True,
    component_world: Optional[np.ndarray] = None,
) -> Dict[str, Any]:
    """Full 1:1 360° reconstruction -> dual-atlas UV-textured metric PBR GLB + 4-view studio PNG."""
    t0 = time.time()
    padded_rgba, crop_rgb, crop_alpha, frame = _build_hybrid_padded_rgba(
        rgb,
        moge_fg_mask=moge_fg_mask,
        precomputed_rembg_a=precomputed_rembg_a,
    )

    components = None
    semantic_plan = None
    if extract_hybrid and semantic_prepass:
        from hybrid_semantic import prepare
        semantic_plan = prepare(crop_rgb, crop_alpha, segment_boxes_fn)
        if component_world is not None and locked_mm is None:
            from hybrid_components import from_frame
            components = from_frame(crop_rgb, crop_alpha, component_world, frame, semantic_plan)
        if semantic_plan.people.any() or semantic_plan.seats.any():
            # Keep the exact crop, foreground alpha and padding used for calibration.
            offset = ((padded_rgba.width - crop_rgb.shape[1]) // 2,
                      (padded_rgba.height - crop_rgb.shape[0]) // 2)
            padded_rgba.paste(Image.fromarray(np.dstack([semantic_plan.rgb, crop_alpha])), offset)

    t_inf0 = time.time()
    try:
        pipe = _acquire_hy2_pipe(device)
        out = pipe(
            image=padded_rgba,
            num_inference_steps=5,
            octree_resolution=320,
            num_chunks=25000,
            generator=torch.manual_seed(42),
            output_type="trimesh",
            mc_algo="mc",
            enable_pbar=False,
        )
        raw_mesh = out[0] if isinstance(out, (list, tuple)) else out
    finally:
        _offload_hy2_pipe()
    infer_ms = int((time.time() - t_inf0) * 1000)

    t_dec0 = time.time()
    clean_mesh = _decimate_and_repair(raw_mesh, target_faces=max(12000, min(50000, int(target_faces))))
    if extract_hybrid:
        from hybrid_sculta_decompose import remove_subfloor_debris
        clean_mesh = remove_subfloor_debris(clean_mesh)
    clean_mesh, final_mm = _calibrate_metric_scale(clean_mesh, overall_mm, locked_mm)
    decimate_ms = int((time.time() - t_dec0) * 1000)

    t_uv0 = time.time()
    unsplit_mesh = clean_mesh
    clean_mesh, atlas_rgb, sil_iou, best_yaw, proj_params = _apply_dual_atlas_uv_texture(
        clean_mesh, semantic_plan.rgb if semantic_plan is not None else crop_rgb,
        crop_alpha, camera_hint=camera_hint, frame=frame
    )
    if locked_mm is not None:
        proj_params["lockedMm"] = locked_mm
    glb_bytes = clean_mesh.export(file_type="glb")
    if not isinstance(glb_bytes, (bytes, bytearray)):
        buf = io.BytesIO()
        clean_mesh.export(buf, file_type="glb")
        glb_bytes = buf.getvalue()
    uv_ms = int((time.time() - t_uv0) * 1000)

    cad_assembly = None
    staged_clay_cad = None
    hybrid_sculta_cad = None
    cad_extract_ms = 0
    hybrid_extract_ms = 0
    if extract_cad:
        t_cad0 = time.time()
        try:
            from mesh_to_cad import extract_clean_cad_from_mesh

            cad_assembly = extract_clean_cad_from_mesh(
                unsplit_mesh, crop_rgb, crop_alpha, proj_params, final_mm
            )
        except Exception as exc:
            print(f"[reconstruct-3d] clean CAD extraction warning: {exc}")
        try:
            from staged_clay_cad import extract_staged_clay_cad_from_mesh

            staged_clay_cad = extract_staged_clay_cad_from_mesh(
                unsplit_mesh, crop_rgb, crop_alpha, proj_params, final_mm
            )
        except Exception as exc:
            print(f"[reconstruct-3d] staged clay CAD extraction warning: {exc}")
        cad_extract_ms = int((time.time() - t_cad0) * 1000)

    if extract_hybrid:
        t_hyb0 = time.time()
        try:
            from hybrid_sculta_decompose import extract_hybrid_sculta_from_mesh

            hybrid_sculta_cad = extract_hybrid_sculta_from_mesh(
                unsplit_mesh,
                crop_rgb,
                crop_alpha,
                proj_params,
                final_mm,
                segment_boxes_fn=segment_boxes_fn,
                semantic_plan=semantic_plan,
            )
            if hybrid_sculta_cad and proj_params:
                from hybrid_visibility import refine_visibility
                refine_visibility(hybrid_sculta_cad, proj_params, crop_rgb, crop_alpha,
                                  semantic_plan.people if semantic_plan is not None else None)
        except Exception as exc:
            print(f"[reconstruct-3d] hybrid sculta decomposition warning: {exc}")
        hybrid_extract_ms = int((time.time() - t_hyb0) * 1000)

    t_prev0 = time.time()
    png_bytes = _render_quad_png_bytes(clean_mesh, atlas_rgb=atlas_rgb, cell_size=384)
    preview_ms = int((time.time() - t_prev0) * 1000)

    result: Dict[str, Any] = {
        "ok": True,
        "engine": "hunyuan3d-2.0-turbo",
        "textured": True,
        "textureSize": [int(atlas_rgb.shape[1]), int(atlas_rgb.shape[0])],
        "glbBase64": base64.b64encode(glb_bytes).decode("ascii"),
        "previewPngBase64": base64.b64encode(png_bytes).decode("ascii"),
        "overallMm": final_mm,
        "triangleCount": int(len(clean_mesh.faces)),
        "vertexCount": int(len(clean_mesh.vertices)),
        "silhouetteIoU": sil_iou,
        "bestYawDeg": best_yaw,
        "inferMs": infer_ms,
        "decimateMs": decimate_ms,
        "uvMs": uv_ms,
        "cadExtractMs": cad_extract_ms,
        "hybridExtractMs": hybrid_extract_ms,
        "previewMs": preview_ms,
        "elapsedMs": int((time.time() - t0) * 1000),
    }
    if components is not None:
        result["componentCad"], result["componentFitReference"] = components
    if semantic_plan is not None:
        result["semanticInput"] = semantic_plan.stats()
    if cad_assembly is not None:
        result["cadAssembly"] = cad_assembly
    if staged_clay_cad is not None:
        result["stagedClayCad"] = staged_clay_cad
    if hybrid_sculta_cad is not None:
        result["hybridScultaCad"] = hybrid_sculta_cad
        result["hybridFitReference"] = make_hybrid_fit_reference(crop_rgb, crop_alpha, proj_params, locked_mm)
    return result
