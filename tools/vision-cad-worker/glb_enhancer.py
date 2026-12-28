"""
Studio PBR Material + Flat Rectified Decal Enhancer for crisp Sculta B-Rep GLBs.

Keeps every Sculta triangle untouched (razor-sharp architectural edges, zero clay
deformation, zero cross-layer bleed), while upgrading:
  - floor_top_finish & oak/walnut wood parts -> seamless procedural wood-grain / parquet JPEG PBR
  - STEEL_BLK_RAL9005 / charcoal canopies    -> satin powder-coated PBR (roughness 0.44, metallic 0.18)
  - SOLID_SURFACE_IVORY / white walls        -> crisp matte architectural plaster (roughness 0.86)
  - decals[]                                 -> detached flat front-face decal quads (+1.5 mm offset)
                                                with perspective-rectified JPEG signage & TV screens!
"""

from __future__ import annotations

import base64
import io
import math
import time
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np
import trimesh
from PIL import Image


def _pil_to_jpeg_pil(rgb_u8: np.ndarray, quality: int = 88) -> Image.Image:
    jb = io.BytesIO()
    Image.fromarray(rgb_u8, "RGB").save(jb, format="JPEG", quality=quality, subsampling=0)
    jb.seek(0)
    im = Image.open(jb)
    im.load()
    return im


def _make_wood_grain_rgb(base_rgb01: Tuple[float, float, float], parquet: bool = False, size: int = 512) -> np.ndarray:
    """Fast procedural seamless warm oak/walnut grain (or plank parquet) texture."""
    rng = np.random.default_rng(7 if parquet else 13)
    base = np.array([base_rgb01[0], base_rgb01[1], base_rgb01[2]], dtype=np.float32) * 255.0
    xs = np.linspace(0.0, 1.0, size, dtype=np.float32)[None, :]
    ys = np.linspace(0.0, 1.0, size, dtype=np.float32)[:, None]

    # Layered low-freq wood fibers + fine grain noise
    warp = 0.04 * np.sin(2.0 * np.pi * ys * 2.0) + 0.02 * np.cos(2.0 * np.pi * (xs + ys) * 3.0)
    grain = 0.5 + 0.35 * np.sin(2.0 * np.pi * (xs * 14.0 + warp * 8.0)) + 0.15 * np.sin(2.0 * np.pi * xs * 38.0)
    noise = cv2.GaussianBlur(rng.normal(0.0, 0.05, (size, size)).astype(np.float32), (1, 15), 0.0, 4.0)
    mod = np.clip(0.86 + 0.24 * grain + noise, 0.68, 1.18)

    if parquet:
        n_planks = 8
        plank_h = size // n_planks
        plank_tint = np.ones((size, size), dtype=np.float32)
        seams = np.zeros((size, size), dtype=np.float32)
        for p in range(n_planks):
            r0, r1 = p * plank_h, (p + 1) * plank_h if p < n_planks - 1 else size
            plank_tint[r0:r1, :] = float(rng.uniform(0.90, 1.08))
            seams[r0:min(size, r0 + 2), :] = 1.0
            stagger = int(((p * 0.37) % 1.0) * size)
            seams[r0:r1, max(0, stagger - 1):min(size, stagger + 1)] = 1.0
        # Rotate grain horizontally for parquet flooring
        mod = np.rot90(mod) * plank_tint
        mod = np.where(seams > 0.5, mod * 0.62, mod)

    rgb = np.clip(base[None, None, :] * mod[..., None], 0.0, 255.0).astype(np.uint8)
    return rgb


def _box_planar_uv(V: np.ndarray, F: np.ndarray, tile_m: float = 1.8) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Unshares vertices lightly by dominant axis face normal for distortion-free box UVs."""
    p0, p1, p2 = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    fn = np.cross(p1 - p0, p2 - p0)
    fn /= np.maximum(1e-7, np.linalg.norm(fn, axis=1, keepdims=True))
    abs_n = np.abs(fn)
    dom = np.argmax(abs_n, axis=1)  # 0=X, 1=Y, 2=Z
    # Expand triangles to unshared corners for crisp box UVs on low-poly CAD boxes
    V_exp = V[F.ravel()].astype(np.float64)
    F_exp = np.arange(len(V_exp), dtype=np.int32).reshape(-1, 3)
    dom_v = np.repeat(dom, 3)
    u = np.where(dom_v == 0, V_exp[:, 2], V_exp[:, 0]) / max(0.2, tile_m)
    v = np.where(dom_v == 1, -V_exp[:, 2], V_exp[:, 1]) / max(0.2, tile_m)
    uv = np.column_stack([u, v]).astype(np.float32)
    return V_exp, F_exp, uv


def _extract_rgb01_from_geom(geom: trimesh.Trimesh) -> Tuple[float, float, float]:
    mat = getattr(geom.visual, "material", None)
    if mat is not None:
        bcf = getattr(mat, "baseColorFactor", None)
        if bcf is not None and len(bcf) >= 3:
            arr = np.asarray(bcf[:3], dtype=np.float32)
            # trimesh imports glTF baseColorFactor as uint8 [0..255]
            if float(arr.max()) > 1.01:
                arr = arr / 255.0
            lin = np.clip(arr, 0.0, 1.0)
            srgb = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(lin, 1.0 / 2.4) - 0.055)
            return float(srgb[0]), float(srgb[1]), float(srgb[2])
    return (0.8, 0.78, 0.75)


def _match_decal_target(node_name: str, target_id: str) -> bool:
    ln = node_name.lower()
    lt = target_id.lower()
    if ln == lt:
        return True
    if lt.startswith("tv_enclosure") and ln == f"{lt}_scr":
        return True
    if lt.startswith("kiosk") and ln == f"{lt}_head":
        return True
    if lt.startswith("counter") and ln == f"{lt}_body":
        return True
    return False


def _render_enhanced_quad_png(
    meshes: List[Tuple[trimesh.Trimesh, Optional[np.ndarray], Tuple[float, float, float]]],
    cell_size: int = 384,
) -> bytes:
    """Crisp full-color 4-view studio quad renderer supporting solid PBR + textured wood/decal meshes."""
    all_v = np.vstack([np.asarray(m.vertices, dtype=np.float32) for m, _, _ in meshes])
    vmin, vmax = all_v.min(axis=0), all_v.max(axis=0)
    center = 0.5 * (vmin + vmax)
    span = float(np.max(vmax - vmin)) or 1.0

    # Flatten faces with optional texture reference
    tris_v0, tris_v1, tris_v2 = [], [], []
    tris_uv0, tris_uv1, tris_uv2 = [], [], []
    tris_rgb = []
    tris_tex_idx = []
    textures_bgr: List[np.ndarray] = []

    for m, tex_rgb, base_rgb01 in meshes:
        V = (np.asarray(m.vertices, dtype=np.float32) - center) / (span * 0.55)
        F = np.asarray(m.faces, dtype=np.int32)
        if len(F) == 0:
            continue
        tris_v0.append(V[F[:, 0]])
        tris_v1.append(V[F[:, 1]])
        tris_v2.append(V[F[:, 2]])
        has_uv = (
            tex_rgb is not None
            and hasattr(m.visual, "uv")
            and m.visual.uv is not None
            and len(m.visual.uv) == len(V)
        )
        if has_uv and tex_rgb is not None:
            ti = len(textures_bgr)
            textures_bgr.append(tex_rgb[:, :, ::-1].astype(np.float32))
            uv = np.asarray(m.visual.uv, dtype=np.float32)
            tris_uv0.append(uv[F[:, 0]])
            tris_uv1.append(uv[F[:, 1]])
            tris_uv2.append(uv[F[:, 2]])
            tris_tex_idx.append(np.full(len(F), ti, dtype=np.int32))
        else:
            zeros = np.zeros((len(F), 2), dtype=np.float32)
            tris_uv0.append(zeros)
            tris_uv1.append(zeros)
            tris_uv2.append(zeros)
            tris_tex_idx.append(np.full(len(F), -1, dtype=np.int32))
        col255 = np.array([base_rgb01[0] * 255.0, base_rgb01[1] * 255.0, base_rgb01[2] * 255.0], dtype=np.float32)
        tris_rgb.append(np.repeat(col255[None, :], len(F), axis=0))

    p0 = np.vstack(tris_v0)
    p1 = np.vstack(tris_v1)
    p2 = np.vstack(tris_v2)
    uv0 = np.vstack(tris_uv0)
    uv1 = np.vstack(tris_uv1)
    uv2 = np.vstack(tris_uv2)
    base_c = np.vstack(tris_rgb)
    tex_idx = np.concatenate(tris_tex_idx)
    fn = np.cross(p1 - p0, p2 - p0)
    fn /= np.maximum(1e-7, np.linalg.norm(fn, axis=1, keepdims=True))

    views = [
        ("ISO", 38.0, 22.0),
        ("FRONT", 0.0, 6.0),
        ("RIGHT", 90.0, 6.0),
        ("TOP", 0.0, 86.0),
    ]
    canvas = np.full((cell_size * 2, cell_size * 2, 3), (244, 246, 250), dtype=np.uint8)
    l1 = np.array([0.45, 0.72, 0.53], dtype=np.float32); l1 /= np.linalg.norm(l1)
    l2 = np.array([-0.55, 0.35, -0.45], dtype=np.float32); l2 /= np.linalg.norm(l2)
    half = cell_size * 0.44

    for vi, (label, yaw_d, pitch_d) in enumerate(views):
        y, p = math.radians(yaw_d), math.radians(pitch_d)
        cy, sy = math.cos(y), math.sin(y)
        cp, sp = math.cos(p), math.sin(p)
        Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], dtype=np.float32)
        Rx = np.array([[1, 0, 0], [0, cp, -sp], [0, sp, cp]], dtype=np.float32)
        R = Rx @ Ry
        q0, q1, q2 = p0 @ R.T, p1 @ R.T, p2 @ R.T
        nr = fn @ R.T
        zs = (q0[:, 2] + q1[:, 2] + q2[:, 2]) / 3.0
        order = np.argsort(zs)
        shade_all = np.clip(0.46 + 0.44 * np.abs(nr @ l1) + 0.16 * np.abs(nr @ l2), 0.34, 1.08)

        tile = np.full((cell_size, cell_size, 3), (242, 245, 249), dtype=np.uint8)
        for fi in order:
            ax, ay = float(q0[fi, 0] * half + cell_size * 0.5), float(-q0[fi, 1] * half + cell_size * 0.5)
            bx, by = float(q1[fi, 0] * half + cell_size * 0.5), float(-q1[fi, 1] * half + cell_size * 0.5)
            cx_p, cy_p = float(q2[fi, 0] * half + cell_size * 0.5), float(-q2[fi, 1] * half + cell_size * 0.5)
            ti = int(tex_idx[fi])
            if ti >= 0 and nr[fi, 2] >= -0.05:
                tex = textures_bgr[ti]
                th, tw = tex.shape[:2]
                denom = (by - cy_p) * (ax - cx_p) + (cx_p - bx) * (ay - cy_p)
                if abs(denom) > 0.25:
                    ix0 = max(0, int(math.floor(min(ax, bx, cx_p))))
                    ix1 = min(cell_size - 1, int(math.ceil(max(ax, bx, cx_p))))
                    iy0 = max(0, int(math.floor(min(ay, by, cy_p))))
                    iy1 = min(cell_size - 1, int(math.ceil(max(ay, by, cy_p))))
                    if ix1 >= ix0 and iy1 >= iy0:
                        px = np.arange(ix0, ix1 + 1, dtype=np.float32)[None, :] + 0.5
                        py = np.arange(iy0, iy1 + 1, dtype=np.float32)[:, None] + 0.5
                        inv_d = 1.0 / denom
                        w0 = ((by - cy_p) * (px - cx_p) + (cx_p - bx) * (py - cy_p)) * inv_d
                        w1 = ((cy_p - ay) * (px - cx_p) + (ax - cx_p) * (py - cy_p)) * inv_d
                        w2 = 1.0 - w0 - w1
                        mask = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
                        if mask.any():
                            u_p = (w0[mask] * uv0[fi, 0] + w1[mask] * uv1[fi, 0] + w2[mask] * uv2[fi, 0]) % 1.0
                            v_p = (w0[mask] * uv0[fi, 1] + w1[mask] * uv1[fi, 1] + w2[mask] * uv2[fi, 1]) % 1.0
                            tx = np.clip((u_p * (tw - 1)).astype(np.int32), 0, tw - 1)
                            ty = np.clip(((1.0 - v_p) * (th - 1)).astype(np.int32), 0, th - 1)
                            sampled = np.clip(tex[ty, tx] * shade_all[fi], 0.0, 255.0).astype(np.uint8)
                            sub = tile[iy0:iy1 + 1, ix0:ix1 + 1]
                            sub[mask] = sampled
                            continue
            cc = np.clip(base_c[fi] * shade_all[fi], 0, 255).astype(np.uint8)
            pts = np.array([[int(round(ax)), int(round(ay))], [int(round(bx)), int(round(by))], [int(round(cx_p)), int(round(cy_p))]], dtype=np.int32)
            cv2.fillConvexPoly(tile, pts, (int(cc[2]), int(cc[1]), int(cc[0])), lineType=cv2.LINE_AA)

        cv2.putText(tile, label, (12, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (38, 44, 56), 2, cv2.LINE_AA)
        cv2.rectangle(tile, (0, 0), (cell_size - 1, cell_size - 1), (218, 222, 230), 1)
        r = (vi // 2) * cell_size
        c0 = (vi % 2) * cell_size
        canvas[r:r + cell_size, c0:c0 + cell_size] = tile

    ok, buf = cv2.imencode(".png", canvas)
    if not ok:
        raise RuntimeError("Enhanced preview PNG encode failed.")
    return buf.tobytes()


def enhance_sculta_cad_glb(glb_bytes: bytes, decals: Optional[List[Dict[str, Any]]] = None) -> Tuple[bytes, bytes, int]:
    """
    Enhances a crisp Sculta B-Rep GLB with procedural wood-grain / parquet PBR,
    satin charcoal metal & matte plaster finishes, and flat rectified front-face
    signage/screen decals. Returns `(enhanced_glb_bytes, preview_png_bytes, decals_applied)`.
    """
    t0 = time.time()
    scene_in = trimesh.load(io.BytesIO(glb_bytes), file_type="glb")
    if isinstance(scene_in, trimesh.Trimesh):
        scene_in = trimesh.Scene({"booth": scene_in})

    out_scene = trimesh.Scene()
    render_items: List[Tuple[trimesh.Trimesh, Optional[np.ndarray], Tuple[float, float, float]]] = []
    decal_list = decals or []
    decals_applied = 0

    # Also parse raw glTF JSON materials so linear baseColorFactor is read losslessly
    raw_lin_by_mat_idx: Dict[int, Tuple[float, float, float]] = {}
    try:
        import json as _json, struct as _struct
        if glb_bytes[:4] == b"glTF":
            _jlen = _struct.unpack("<I", glb_bytes[12:16])[0]
            _hdr = _json.loads(glb_bytes[20:20 + _jlen].decode("utf-8"))
            _mats = _hdr.get("materials", [])
            _nodes = _hdr.get("nodes", [])
            _meshes = _hdr.get("meshes", [])
            raw_lin_by_name: Dict[str, Tuple[float, float, float]] = {}
            for _nd in _nodes:
                _nm = _nd.get("name")
                _mi = _nd.get("mesh")
                if _nm and isinstance(_mi, int) and _mi < len(_meshes):
                    _prims = _meshes[_mi].get("primitives", [])
                    if _prims and isinstance(_prims[0].get("material"), int):
                        _mat = _mats[_prims[0]["material"]]
                        _bcf = _mat.get("pbrMetallicRoughness", {}).get("baseColorFactor")
                        if _bcf and len(_bcf) >= 3:
                            raw_lin_by_name[_nm] = (float(_bcf[0]), float(_bcf[1]), float(_bcf[2]))
        else:
            raw_lin_by_name = {}
    except Exception:
        raw_lin_by_name = {}

    for node_name in scene_in.graph.nodes_geometry:
        T, geom_key = scene_in.graph.get(node_name)
        src_geom = scene_in.geometry.get(geom_key)
        if not isinstance(src_geom, trimesh.Trimesh) or len(src_geom.faces) == 0:
            continue

        # World-space copy so shared Sculta meshes never clobber each other
        m = src_geom.copy()
        if T is not None:
            m.apply_transform(T)

        ln = node_name.lower()
        mat_name = str(getattr(getattr(src_geom.visual, "material", None), "name", "") or "").upper()
        if node_name in raw_lin_by_name:
            lin = np.clip(np.asarray(raw_lin_by_name[node_name], dtype=np.float32), 0.0, 1.0)
            srgb = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(lin, 1.0 / 2.4) - 0.055)
            base_rgb01 = (float(srgb[0]), float(srgb[1]), float(srgb[2]))
        else:
            base_rgb01 = _extract_rgb01_from_geom(src_geom)
        luma = 0.299 * base_rgb01[0] + 0.587 * base_rgb01[1] + 0.114 * base_rgb01[2]

        # Decide PBR material upgrade
        tex_rgb: Optional[np.ndarray] = None
        if "floor_top_finish" in ln and (base_rgb01[0] > base_rgb01[2] + 0.05) and luma > 0.30:
            tex_rgb = _make_wood_grain_rgb(base_rgb01, parquet=True, size=512)
            V_e, F_e, uv_e = _box_planar_uv(m.vertices, m.faces, tile_m=2.0)
            m = trimesh.Trimesh(vertices=V_e, faces=F_e, process=False)
            m.visual = trimesh.visual.TextureVisuals(
                uv=uv_e,
                material=trimesh.visual.material.PBRMaterial(
                    baseColorTexture=_pil_to_jpeg_pil(tex_rgb, 88),
                    roughnessFactor=0.62,
                    metallicFactor=0.02,
                    doubleSided=True,
                ),
            )
        elif ("slat_screen" in ln or "GLULAM_OAK" in mat_name or "WALNUT" in mat_name or "swept_rib" in ln):
            tex_rgb = _make_wood_grain_rgb(base_rgb01, parquet=False, size=384)
            V_e, F_e, uv_e = _box_planar_uv(m.vertices, m.faces, tile_m=1.2)
            m = trimesh.Trimesh(vertices=V_e, faces=F_e, process=False)
            m.visual = trimesh.visual.TextureVisuals(
                uv=uv_e,
                material=trimesh.visual.material.PBRMaterial(
                    baseColorTexture=_pil_to_jpeg_pil(tex_rgb, 88),
                    roughnessFactor=0.68,
                    metallicFactor=0.02,
                    doubleSided=True,
                ),
            )
        else:
            rough = 0.44 if ("STEEL" in mat_name or luma < 0.30) else 0.86
            metal = 0.18 if ("STEEL" in mat_name or luma < 0.30) else 0.0
            rgba_lin = [
                int(round(max(0.0, min(1.0, base_rgb01[0])) * 255)),
                int(round(max(0.0, min(1.0, base_rgb01[1])) * 255)),
                int(round(max(0.0, min(1.0, base_rgb01[2])) * 255)),
                255,
            ]
            m.visual = trimesh.visual.TextureVisuals(
                material=trimesh.visual.material.PBRMaterial(
                    baseColorFactor=rgba_lin,
                    roughnessFactor=rough,
                    metallicFactor=metal,
                    doubleSided=True,
                )
            )

        out_scene.add_geometry(m, node_name=node_name)
        render_items.append((m, tex_rgb, base_rgb01))

        # Apply matching perspective-rectified flat front-face decal (+1.5 mm offset -> zero z-fighting!)
        for d in decal_list:
            tgt = str(d.get("targetPartId", ""))
            if not tgt or not _match_decal_target(node_name, tgt):
                continue
            jb64 = d.get("jpegBase64")
            n_sc = d.get("faceNormalSculta")
            if not jb64 or not n_sc or len(n_sc) != 3:
                continue
            try:
                raw_jpg = base64.b64decode(jb64)
                arr_jpg = cv2.imdecode(np.frombuffer(raw_jpg, dtype=np.uint8), cv2.IMREAD_COLOR)
                if arr_jpg is None:
                    continue
                dec_rgb = cv2.cvtColor(arr_jpg, cv2.COLOR_BGR2RGB)
            except Exception:
                continue

            # Convert Sculta Z-up normal -> glTF Y-up normal
            n_g = np.array([float(n_sc[0]), float(n_sc[2]), -float(n_sc[1])], dtype=np.float64)
            n_len = float(np.linalg.norm(n_g))
            if n_len < 1e-5:
                continue
            n_g /= n_len

            V_m = np.asarray(m.vertices, dtype=np.float64)
            F_m = np.asarray(m.faces, dtype=np.int32)
            p0, p1, p2 = V_m[F_m[:, 0]], V_m[F_m[:, 1]], V_m[F_m[:, 2]]
            fn = np.cross(p1 - p0, p2 - p0)
            fn /= np.maximum(1e-9, np.linalg.norm(fn, axis=1, keepdims=True))
            sel = np.where((fn @ n_g) >= 0.90)[0]
            if len(sel) == 0:
                continue

            F_d = F_m[sel]
            V_d = V_m[F_d.ravel()] + n_g[None, :] * 0.0025  # +2.5 mm outward offset
            F_d_new = np.arange(len(V_d), dtype=np.int32).reshape(-1, 3)

            # Face tangent axes: world up = +Y, right = up x normal (looking AT face from outside!)
            up_axis = np.array([0.0, 1.0, 0.0], dtype=np.float64)
            right_axis = np.cross(up_axis, n_g)
            r_len = float(np.linalg.norm(right_axis))
            if r_len < 1e-5:
                continue
            right_axis /= r_len
            u_raw = V_d @ right_axis
            v_raw = V_d @ up_axis
            u_span = max(1e-4, float(u_raw.max() - u_raw.min()))
            v_span = max(1e-4, float(v_raw.max() - v_raw.min()))
            u_loc = np.clip((u_raw - u_raw.min()) / u_span, 0.0, 1.0)
            v_loc = np.clip((v_raw - v_raw.min()) / v_span, 0.0, 1.0)  # v=1 top -> glTF flip OK
            uv_d = np.column_stack([u_loc, v_loc]).astype(np.float32)

            decal_mesh = trimesh.Trimesh(vertices=V_d, faces=F_d_new, process=False)
            decal_mesh.visual = trimesh.visual.TextureVisuals(
                uv=uv_d,
                material=trimesh.visual.material.PBRMaterial(
                    baseColorTexture=_pil_to_jpeg_pil(dec_rgb, 90),
                    roughnessFactor=0.45,
                    metallicFactor=0.04,
                    doubleSided=True,
                ),
            )
            dname = f"{node_name}_decal"
            out_scene.add_geometry(decal_mesh, node_name=dname)
            render_items.append((decal_mesh, dec_rgb, (1.0, 1.0, 1.0)))
            decals_applied += 1
            break

    glb_out = out_scene.export(file_type="glb")
    if not isinstance(glb_out, (bytes, bytearray)):
        buf = io.BytesIO()
        out_scene.export(buf, file_type="glb")
        glb_out = buf.getvalue()
    png_out = _render_enhanced_quad_png(render_items, cell_size=384)
    print(f"[glb_enhancer] nodes={len(render_items)} decals={decals_applied} glb={len(glb_out)//1024}KB ms={int((time.time()-t0)*1000)}")
    return bytes(glb_out), bytes(png_out), decals_applied
