import unittest

import numpy as np
import trimesh

from hybrid_contours import clean_export, neck, prism, lift
from hybrid_finish import encode, decode


class ContourTests(unittest.TestCase):
    def test_concave_stock(self):
        shape = prism([(0,0),(100,0),(100,50),(50,50),(50,100),(0,100)], 10, 20)
        self.assertTrue(shape.is_watertight)
        self.assertAlmostEqual(abs(shape.volume), 75000)

    def test_uniform_panel_has_no_division(self):
        m = trimesh.creation.box([3000,200,2500])
        self.assertIsNone(neck(dict(role='wall_panel'), m, 0))

    def test_narrow_joint_is_found_after_rotation(self):
        m = trimesh.creation.revolve([[0,0],[800,0],[800,900],[140,1150],
                                      [140,1450],[800,1700],[800,2600],[0,2600]])
        for axis in [2,0]:
            if axis == 0:
                m.apply_transform(trimesh.transformations.rotation_matrix(np.pi/2,[0,1,0]))
            cut = neck(dict(role='pavilion_shell'),m,0)
            self.assertIsNotNone(cut)
            self.assertEqual(cut[0],axis)
            self.assertTrue(1100<cut[1]<1500)

    def test_backoff_avoids_crossing_components(self):
        m = trimesh.creation.box([300,300,300])
        body = trimesh.util.concatenate([m,m.copy().apply_translation([550,0,0])])
        asset = encode(body)
        candidate = decode(asset)
        candidate.vertices[candidate.vertices[:,0]>200] -= [350,10,20]
        self.assertGreater(decode(clean_export(asset,candidate)).extents[0],600)

    def test_floor_and_ceiling_constraints(self):
        camera = dict(center=[0,0,0],R=np.eye(3),rx0=-1,rx1=1,ry0=-1,ry1=1,d_cam=10)
        delta = lift(np.array([[0,0,100],[100,100,1500],[100,100,3200]]),
                     np.ones((101,101,2)), camera,100,3200)
        np.testing.assert_allclose(delta[0],0)
        self.assertEqual(delta[2,2],0)
        self.assertGreater(np.linalg.norm(delta[1]),0)
