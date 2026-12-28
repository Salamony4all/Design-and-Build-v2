import unittest
import numpy as np
import trimesh

from hybrid_profiles import regularize_post_rows, fit_prism
from hybrid_sculta_decompose import (
    _deck_height, _seat_component, remove_subfloor_debris,
    _extract_unrotated_slab_polygon, _gltf_to_sculta_mm,
)


def box(size, center):
    return trimesh.creation.box(extents=size).apply_translation(center)


class HybridGeometryTests(unittest.TestCase):
    def test_repair_preserves_open_center(self):
        from hybrid_residual import repair_residual
        ring = trimesh.creation.annulus(r_min=.38, r_max=.55, height=.35, sections=48)
        ring.update_faces(np.arange(len(ring.faces))!=1)
        clean = repair_residual(ring,.018*1000)
        self.assertIsNotNone(clean)
        self.assertTrue(clean.is_volume)
        self.assertGreater(np.linalg.norm(clean.vertices[:,:2],axis=1).min(),.33)
        self.assertLess(np.max(np.abs(clean.bounds-ring.bounds)),.032)

    def test_screen_needs_lit_interior_and_backing_face(self):
        from hybrid_screens import mounted_screens
        from hybrid_sculta_decompose import _normalize_label
        self.assertIsNone(_normalize_label('glass screen'))
        rgb = np.full((300,400,3),205,np.uint8)
        alpha = np.full(rgb.shape[:2],255,np.uint8)
        rgb[110:190,128:272] = 15
        camera = dict(R=np.eye(3),center=[0,1.6,0],d_cam=10,rx0=-.2,rx1=.2,ry0=-.15,ry1=.15)
        def detect(panel):
            return mounted_screens(rgb,alpha,panel.vertices,panel.faces,camera,90)
        face = box([4,3,.12],[0,1.6,0])
        self.assertFalse(detect(face))
        rgb[128:172,151:249] = [0,60,237]
        self.assertFalse(detect(box([.3,.3,.3],[0,1.6,0])))
        screen, = detect(face)
        self.assertEqual(screen['slug'],'tv-display-65')
        self.assertLess(screen['yMm'], -60)
        self.assertTrue(1050 < screen['zMm'] < 1350)
        self.assertAlmostEqual(screen['yawDeg'],0)

    def test_subfloor_island_requires_a_real_platform(self):
        floor = box([4, .12, 3], [0, .06, 0])
        wall = box([4, 3, .1], [0, 1.62, 1.45])
        speck = box([.015]*3, [0, -.43, 0])
        cleaned = remove_subfloor_debris(trimesh.util.concatenate([wall, floor, speck]))
        self.assertAlmostEqual(cleaned.bounds[0, 1], 0)
        narrow = trimesh.util.concatenate([wall, speck])
        self.assertIs(remove_subfloor_debris(narrow), narrow)

    def test_measured_floor_and_unpadded_edges(self):
        floor = box([4, .35, 3], [0, .175, 0])
        v = _gltf_to_sculta_mm(floor.vertices)
        f = floor.faces
        n = _gltf_to_sculta_mm(floor.face_normals) / 1000
        c = v[f].mean(axis=1)
        h = _deck_height(n, c, floor.area_faces * 1e6, 4000, 3000, 4000)
        self.assertEqual(h, 350)
        poly = _extract_unrotated_slab_polygon(v, f, n, c, 4000, 3000, floor_h=h)
        np.testing.assert_allclose(np.ptp(poly, axis=0), [4000, 3000])
        np.testing.assert_allclose(np.mean(poly, axis=0), [0, 0])

    def test_separate_base_without_neighbouring_floor(self):
        counter = box([1, 1, .5], [0, .61, 0])
        faces = counter.faces[counter.face_normals[:, 1] > -.9]
        closed = _seat_component(counter.vertices, faces, 90)
        self.assertTrue(closed.is_volume)
        np.testing.assert_allclose(closed.extents[[0, 2]], [1, .5])
        self.assertLess(closed.bounds[0, 1], .09)
        self.assertAlmostEqual(closed.bounds[1, 1], 1.11)
        self.assertIsNone(_seat_component(counter.vertices, faces[:-2], 90))

    def test_repeated_posts_preserve_ids_heights_and_missing_bays(self):
        def post(x):
            return dict(role='column', id=str(x), floorSeated=True, profilePlane='xy',
                        bboxMm=[x-50, -50, 90, x+50, 50, 3000],
                        profileMm=[[x-50,-50],[x+50,-50],[x+50,50],[x-50,50]],
                        zBottomMm=90, zTopMm=3000)
        row = [post(x) for x in [0, 205, 397, 600]]
        regularize_post_rows(row)
        xs = [p['bboxMm'][0] for p in row]
        np.testing.assert_allclose(np.diff(xs), 199.2, atol=.1)
        self.assertEqual([p['id'] for p in row], ['0','205','397','600'])
        row.append(post(1000))
        snapshot = repr(row)
        regularize_post_rows(row)
        self.assertEqual(repr(row), snapshot)

    def test_wall_position_does_not_change_routing(self):
        for y in (-1425, 1425):
            wall = box([4000,150,2708], [0,y,1446])
            self.assertEqual(fit_prism(wall.triangles, 90)['kind'], 'planar_box')
