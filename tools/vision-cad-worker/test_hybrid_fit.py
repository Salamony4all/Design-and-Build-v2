"""Run with .venv/Scripts/python.exe -B -m unittest test_hybrid_fit in this directory."""
import base64
import json
import unittest
from unittest.mock import patch

import numpy as np
import trimesh
from pydantic import ValidationError

import server
from hybrid_fit import evaluate_hybrid_glb, fit_perspective_camera, make_hybrid_fit_reference
from reconstruct_3d import _apply_dual_atlas_uv_texture, _build_hybrid_padded_rgba, _calibrate_metric_scale


def box(extents, center):
    return trimesh.creation.box(extents=extents).apply_translation(center)


class HybridFitTests(unittest.TestCase):
    def setUp(self):
        self.rgb = np.full((300, 400, 3), 190, np.uint8)
        self.alpha = np.full(self.rgb.shape[:2], 255, np.uint8)
        self.panel = box([4, 3, 0.1], [0, 1.5, 0])

    def test_manual_depth_is_independent_and_locked_in_glb(self):
        for depth in [2000, 3000, 4000]:
            locked = dict(W=4000, D=depth, H=3000)
            scaffold = box([4, 3, 1.5], [3, 5, 4])
            mesh, dimensions = _calibrate_metric_scale(scaffold, dict(W=8000, H=6000, D=5200), locked)
            self.assertEqual(dimensions, locked)
            exported = trimesh.load_scene(file_obj=__import__("io").BytesIO(mesh.export(file_type="glb")),
                                          file_type="glb")
            np.testing.assert_allclose(exported.extents, [4, 3, depth / 1000])
            np.testing.assert_allclose(exported.bounds[0], [-2, 0, -depth / 2000])

    def test_disconnected_round_features_keep_proportions(self):
        floor = box([4, 0.1, 1.5], [0, 0.05, 0])
        wall = box([4, 2.9, 0.1], [0, 1.55, -0.7])
        detail = trimesh.creation.icosphere(radius=0.2).apply_translation([1, 0.3, 0.2])
        mesh = trimesh.util.concatenate([floor, wall, detail])
        fixed, _ = _calibrate_metric_scale(mesh, None, dict(W=4000, H=3000, D=4000))
        sphere = fixed.vertices[-len(detail.vertices):]
        np.testing.assert_allclose(np.ptp(sphere, axis=0), 0.4 * np.cbrt(4 / 1.5))
        self.assertAlmostEqual(float(sphere[:, 1].min()), 0.1)

    def test_depth_extension_preserves_enclosed_background(self):
        alpha = np.zeros_like(self.alpha)
        alpha[30:270, 100:300] = 255
        alpha[60:240, 130:270] = 0
        _, rgb, cropped, frame = _build_hybrid_padded_rgba(self.rgb, np.ones_like(alpha), alpha)
        w, h, x, y = frame
        self.assertEqual((w, h), (400, 300))
        self.assertEqual(cropped[150-y, 200-x], 0)
        self.assertEqual(cropped[150-y, 80-x], 255)
        self.assertEqual(rgb.shape[:2], cropped.shape)

    def test_solid_panel_fails_opening_and_open_frame_wins(self):
        self.alpha[60:240, 80:320] = 0
        _, _, iou, _, pose = _apply_dual_atlas_uv_texture(self.panel, self.rgb, self.alpha)
        self.assertAlmostEqual(iou, 0.64)
        ref = json.loads(json.dumps(make_hybrid_fit_reference(self.rgb, self.alpha, pose)))
        blocked = evaluate_hybrid_glb(self.panel.export(file_type="glb"), ref)
        self.assertAlmostEqual(blocked["silhouetteIoU"], 0.64)
        self.assertEqual(blocked["openingCount"], 1)
        self.assertEqual(blocked["blockedOpeningFraction"], 1)
        scene = trimesh.Scene()
        for x in (-1.6, 1.6):
            scene.add_geometry(box([0.8, 3, 0.1], [x, 1.5, 0]))
        for y in (0.3, 2.7):
            scene.add_geometry(box([2.4, 0.6, 0.1], [0, y, 0]))
        opening = evaluate_hybrid_glb(scene.export(file_type="glb"), ref)
        self.assertGreater(opening["silhouetteIoU"], 0.96)
        self.assertLess(opening["blockedOpeningFraction"], 0.08)
        self.assertLess(opening["edgeErrorPx"], blocked["edgeErrorPx"])
        self.assertGreater(opening["score"], blocked["score"])

    def test_source_intrinsics_and_off_center_crop(self):
        pose = fit_perspective_camera(self.panel.vertices, self.panel.faces, self.rgb, self.alpha,
                                      dict(cameraPitchDeg=0, cameraYawDeg=0, fovHDeg=58),
                                      frame=(760, 600, 100, 200))
        fx = 399 / (pose["rx1"] - pose["rx0"])
        fy = 299 / (pose["ry1"] - pose["ry0"])
        self.assertAlmostEqual(fx, fy)
        self.assertAlmostEqual(-pose["rx0"] * fx, 379.5 - 100)
        self.assertAlmostEqual(pose["ry1"] * fy, 299.5 - 200)
        self.assertAlmostEqual(pose["silhouetteIoU"], 1)

    def test_crease_matching_and_occlusion(self):
        # A front edge visible at the middle of a panel should score higher than
        # the same protrusion hidden behind the panel, even with identical outlines.
        self.rgb[:, :200] = 30
        pose = dict(R=np.eye(3), center=[0, 1.5, 0], d_cam=10.05, span=4,
                    rx0=-0.1995, rx1=0.1995, ry0=-0.1495, ry1=0.1495)
        ref = make_hybrid_fit_reference(self.rgb, self.alpha, pose)
        def with_ridge(z):
            mesh = trimesh.util.concatenate([self.panel, box([2, 3, 0.2], [-1, 1.5, z])])
            return evaluate_hybrid_glb(mesh.export(file_type="glb"), ref)
        visible, hidden = with_ridge(0.15), with_ridge(-0.15)
        self.assertEqual(visible["silhouetteIoU"], hidden["silhouetteIoU"])
        self.assertLess(visible["edgeErrorPx"], hidden["edgeErrorPx"])
        self.assertGreater(visible["score"], hidden["score"])

    def test_endpoint_preserves_node_transform_and_reports_dimension_error(self):
        pose = fit_perspective_camera(self.panel.vertices, self.panel.faces, self.rgb, self.alpha)
        ref = make_hybrid_fit_reference(self.rgb, self.alpha, pose, dict(W=4000, H=3000, D=3000))
        def evaluate(x):
            scene = trimesh.Scene()
            scene.add_geometry(self.panel, transform=trimesh.transformations.translation_matrix([x, 0, 0]))
            glb = base64.b64encode(scene.export(file_type="glb")).decode()
            return server.evaluate_hybrid(server.EvaluateHybridRequest(glbBase64=glb, hybridFitReference=ref))
        centered, offset = evaluate(0), evaluate(1)
        self.assertTrue(centered["ok"])
        self.assertEqual(centered["dimensionErrorMm"], dict(W=0, D=2900, H=0))
        self.assertAlmostEqual(centered["score"], 1)
        self.assertLess(offset["silhouetteIoU"], 0.8)
        ref["mask"] = "bogus"
        self.assertFalse(evaluate(0)["ok"])

    def test_reconstruction_forwards_locks_and_hints_without_gpu(self):
        lock = dict(W=4000, D=3000, H=2800)
        camera = dict(cameraPitchDeg=6, fovHDeg=58)
        request = server.Reconstruct3DRequest(imageDataUrl="test", lockedMm=lock, cameraHint=camera)
        with patch("server._decode_data_url", return_value=server.Image.fromarray(self.rgb)), \
             patch("server._load_moge") as moge, patch("server._offload_vram"), \
             patch("reconstruct_3d.compute_rembg_alpha", return_value=(self.alpha, 1.0)), \
             patch("reconstruct_3d.reconstruct_booth_3d_hunyuan", return_value={"ok": True}) as worker:
            self.assertTrue(server.reconstruct_3d(request)["ok"])
            self.assertEqual(worker.call_args.kwargs["locked_mm"], lock)
            self.assertEqual(worker.call_args.kwargs["camera_hint"], camera)
            moge.assert_not_called()
        with self.assertRaises(ValidationError):
            server.Reconstruct3DRequest(imageDataUrl="test", lockedMm=dict(W=4000, D=0, H=3000))

    def test_fit_fascia_reconstructs_full_and_open_arc_elliptical_rings(self):
        from hybrid_profiles import fit_fascia

        # Build a watertight full ring (R=1660..1800 mm, H=650 mm) at Z=3400..4050 mm
        ring = trimesh.creation.annulus(r_min=1660, r_max=1800, height=650, sections=64)
        ring.apply_translation([0, 0, 3725])
        fitted = fit_fascia(ring.vertices[ring.faces])
        self.assertIsNotNone(fitted)
        self.assertEqual(len(fitted), 1)
        self.assertEqual(fitted[0]["kind"], "profile")
        self.assertEqual(fitted[0]["profilePlane"], "xy")
        self.assertEqual(len(fitted[0].get("holesMm", [])), 1)
        self.assertAlmostEqual(fitted[0]["zBottomMm"], 3400.0, delta=5.0)
        self.assertAlmostEqual(fitted[0]["zTopMm"], 4050.0, delta=5.0)


if __name__ == "__main__":
    unittest.main()
