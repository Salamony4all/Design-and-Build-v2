import unittest
from unittest.mock import patch

import cv2
import numpy as np
from hybrid_semantic import plan, prepare
from hybrid_finish import place_items


class SemanticInputTest(unittest.TestCase):
    def setUp(self):
        self.rgb = np.full((120, 160, 3), 90, np.uint8)
        self.alpha = np.full((120, 160), 255, np.uint8)
        self.mask = np.zeros_like(self.alpha)
        cv2.ellipse(self.mask, (48, 70), (10, 35), 0, 0, 360, 1, -1)
        self.mask = self.mask.astype(bool)
        self.rgb[self.mask] = [210, 35, 12]
        self.obj = dict(label='person', bbox2d=[.23, .28, .37, .89])

    def test_crowd_without_instances(self):
        p = self.mask.astype(float)
        p[70:80, 20:50] = .6
        p[:5, :5] = 1
        source = self.rgb.copy()
        scene = plan(self.rgb, self.alpha, [], [], p)
        self.assertTrue(scene.people[72, 23])
        self.assertFalse(scene.people[2, 2])
        self.assertLess(int(scene.rgb[70, 48, 0]), 115)
        np.testing.assert_array_equal(self.rgb, source)
        np.testing.assert_array_equal(scene.rgb[:, 80:], source[:, 80:])

    def test_background_and_uncertain_masks_are_preserved(self):
        self.alpha[:, :50] = 0
        scene = plan(self.rgb, self.alpha, [], [], self.mask.astype(float))
        np.testing.assert_array_equal(scene.rgb[:, :50], self.rgb[:, :50])
        for prob in (np.full_like(self.alpha, .4, float), np.ones_like(self.alpha, float)):
            scene = plan(self.rgb, self.alpha, [], [], prob)
            np.testing.assert_array_equal(scene.rgb, self.rgb)

    def test_fallback_and_rejected_boxes(self):
        scene = plan(self.rgb, self.alpha, [self.obj], [self.mask], None)
        self.assertTrue(scene.people.any())
        box = np.zeros_like(self.mask)
        box[35:105,38:58] = True
        for masks in ([], [box]):
            scene = plan(self.rgb, self.alpha, [self.obj], masks, None)
            np.testing.assert_array_equal(scene.rgb, self.rgb)

    def test_screen_is_protected(self):
        tv = dict(self.obj, label='tv')
        scene = plan(self.rgb, self.alpha, [tv], [self.mask], self.mask.astype(float))
        self.assertFalse(scene.people.any())
        np.testing.assert_array_equal(scene.rgb, self.rgb)

    def test_distinct_chairs_preserved_for_cad(self):
        masks, objects = [], []
        for x in (35, 79):
            m = np.zeros_like(self.alpha)
            cv2.ellipse(m, (x, 77), (10, 13), 0, 0, 360, 1, -1)
            m[78:90, x-5:x+5] = 0
            masks.append(m.astype(bool))
            objects.append(dict(label='chair', bbox2d=[(x-11)/160, .53, (x+11)/160, .76]))
        scene = plan(self.rgb, self.alpha, objects, masks, None)
        self.assertEqual(len(scene.evidence), 2)
        self.assertTrue(scene.seats.any())
        self.assertFalse(plan(self.rgb, self.alpha, objects[:1], masks[:1], None).seats.any())

    @patch('hybrid_semantic.dense_people', return_value=None)
    @patch('hybrid_sculta_decompose._detect_swappable_objects_vlm')
    def test_one_detection_and_segmentation(self, detect, dense):
        detect.return_value = [self.obj]
        def segment(im, boxes):
            self.assertEqual(im.size, (160, 120))
            np.testing.assert_allclose(boxes[0], [36.8, 33.6, 59.2, 106.8])
            return [self.mask]
        scene = prepare(self.rgb, self.alpha, segment)
        detect.assert_called_once()
        dense.assert_called_once()
        self.assertEqual(scene.stats()['instances'], 1)

    def test_profile_fit_preserves_worktop_joint(self):
        from hybrid_photo import fit_counter_profile
        def part(z, top):
            return dict(profileMm=[[0,0],[1000,0],[1000,600],[0,600]], zBottomMm=z, zTopMm=top,
                        bboxMm=[0,0,z,1000,600,top])
        body, cap = part(80, 960), part(960, 1020)
        mask = np.zeros((140, 140), bool)
        mask[10:71,10:103] = True
        with patch('hybrid_photo.project', side_effect=lambda xyz,c: (xyz[:,:2]+100)/1400):
            fit_counter_profile(body, cap, mask, {})
        self.assertEqual(body['profileMm'], cap['profileMm'])
        self.assertEqual(body['bboxMm'], [0,0,80,920,600,960])
        self.assertEqual(cap['bboxMm'], [0,0,960,920,600,1020])

    def test_sofa_respects_occupied_space(self):
        slab = dict(heightMm=60, polygonMm=[[-2000,-2000],[2000,-2000],[2000,2000],[-2000,2000]])
        items = [dict(slug='lounge-sofa-3seat-ecru', xMm=0, yMm=0, zMm=60, yawDeg=90, scale=1)]
        parts = [dict(kind='planar_box', bboxMm=[-500,-500,60,500,500,800])]
        place_items(parts, {}, slab, items)
        self.assertEqual(items, [])
