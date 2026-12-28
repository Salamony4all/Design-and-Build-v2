import unittest

import numpy as np
import trimesh

from hybrid_seams import candidates, radial_joint


class SeamTests(unittest.TestCase):
    def test_uniform_wall_does_not_create_an_edit_seam(self):
        wall = np.ones((22, 100, 70), dtype=bool)
        self.assertEqual(list(candidates(wall, np.zeros(3), 25)), [])

    def test_rotated_return(self):
        wall = np.zeros((82, 63, 64), dtype=bool)
        wall[:, :10, :] = True
        wall[:21, :, :] = True
        for axis in (0, 1):
            seams = list(candidates(wall.swapaxes(0, axis), np.zeros(3), 30))
            self.assertTrue(any(d == axis and 600 < x < 730 for _, d, x in seams))

    def test_open_ring_is_distinct_from_a_ring_with_a_center_post(self):
        ring = trimesh.creation.annulus(r_min=1300, r_max=1600, height=1150, sections=80)
        ring.apply_translation([0, 0, 575])
        column = trimesh.creation.cylinder(radius=380, height=2900, sections=64)
        column.apply_translation([0, 0, 1450])
        part = {'floorSeated':True}
        self.assertIsNone(radial_joint(part, ring, 60))
        joint = radial_joint(part, trimesh.util.concatenate([column,ring]), 60)
        self.assertIsNotNone(joint)
        self.assertTrue(1040 < joint < 1150)

    def test_side_post_is_not_concentric(self):
        ring = trimesh.creation.annulus(r_min=1300, r_max=1600, height=1150, sections=80)
        ring.apply_translation([0,0,575])
        post = trimesh.creation.cylinder(radius=300,height=2900,sections=48)
        post.apply_translation([650,0,1450])
        self.assertIsNone(radial_joint({},trimesh.util.concatenate([ring,post]),0))

