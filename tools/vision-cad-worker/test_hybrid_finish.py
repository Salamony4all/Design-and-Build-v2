import unittest
import numpy as np
import trimesh
from hybrid_finish import bearing_limit, decode, encode, split_body, place_items


class FinishTests(unittest.TestCase):
    def test_signed_axis_round_trip(self):
        body = trimesh.creation.box([120, 50, 1300]).apply_translation([123, -750, 755])
        rebuilt = decode(encode(body))
        self.assertTrue(rebuilt.is_volume)
        np.testing.assert_allclose(rebuilt.bounds, body.bounds, atol=.001)

    def test_separate_grounded_solids(self):
        a = trimesh.creation.box([120, 100, 1900]).apply_translation([100, 0, 950])
        b = a.copy().apply_translation([1500, 0, 0])
        bodies = split_body({'floorSeated':True}, trimesh.util.concatenate([a,b]), 80)
        self.assertEqual(len(bodies), 2)
        self.assertTrue(all(m.is_volume for m in bodies))

    def test_support_extremum_inside_large_triangle(self):
        body = trimesh.creation.box([900, 1100, 100]).apply_translation([0,0,450])
        body.vertices[:,2] += .1*body.vertices[:,0]
        self.assertAlmostEqual(bearing_limit(body,np.array([0,0]),True),503.7)
        self.assertAlmostEqual(bearing_limit(body,np.array([0,0]),False),396.3)
        self.assertIsNone(bearing_limit(body,np.array([1000,1000]),False))

    def test_blocked_chair(self):
        slab = dict(heightMm=90,polygonMm=[[-950,-950],[950,-950],[950,950],[-950,950]])
        chair = dict(slug='hotel-dining-chair-shell',xMm=0,yMm=0,zMm=90,scale=1,yawDeg=0)
        items = [chair]
        place_items([dict(kind='planar_box',bboxMm=[-950,-950,90,950,950,1000])],{},slab,items)
        self.assertEqual(items,[])
        items = [chair]
        place_items([dict(kind='planar_box',bboxMm=[195,-950,90,950,950,1000])],{},slab,items)
        self.assertLess(items[0]['xMm'],-40)
