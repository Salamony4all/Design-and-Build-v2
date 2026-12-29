import unittest
import numpy as np

from hybrid_visibility import instances, neck, fit_radius


class VisibilityTests(unittest.TestCase):
    def test_occluder_and_nested_masks(self):
        full = np.ones((40,50),bool)
        chair = np.zeros_like(full)
        chair[10:35,10:25] = True
        person = np.zeros_like(full)
        person[:,:12] = True
        detections = [({'label':'counter'},full),({'label':'chair'},chair)]
        (_,a),(_,b) = instances(detections,full*2000,full,person)
        self.assertFalse((a&b).any())
        np.testing.assert_array_equal(b,chair&~person)
        np.testing.assert_array_equal(a|b,~person)

    def test_touching_instances_require_a_real_depth_break(self):
        mask = np.ones((40,50),bool)
        evidence = [({'label':'chair'},mask)]
        d = np.full(mask.shape,2200)
        for gap,n in [(80,1),(700,2)]:
            d[:,25:] = 2200+gap
            result = instances(evidence,d,mask,~mask)
            self.assertEqual(len(result),n)
        d[:]=2200
        d[20:]=3000
        self.assertEqual(len(instances(evidence,d,mask,~mask)),1)

    def test_curve_with_missing_section_and_spurious_peak(self):
        r = np.full(41,110.)
        r[8:12]=0
        r[29]=230
        self.assertLess(np.abs(fit_radius(r,r>0)-110).max(),2)

    def test_neck_requires_supported_shoulders(self):
        grid = np.ones((60,24,30),bool)
        self.assertIsNone(neck(grid,np.zeros(3),40))
        grid[24:36,5:]=False
        joint = neck(grid,np.zeros(3),40)
        self.assertEqual(joint[1],0)
        grid[30:,:,:6] = False
        self.assertIsNone(neck(grid,np.zeros(3),40))
