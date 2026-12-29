import math
import unittest

import cv2
import numpy as np

from hybrid_components import box, curved_joinery, projection, separate_headers
from hybrid_finish import vertical_intervals
from hybrid_panels import repeated_edges
from hybrid_photo import project
from hybrid_reveals import arch_traces


class ComponentTests(unittest.TestCase):
    def test_reprojection_recovers_off_center_crop(self):
        y,x=np.indices((100,180))
        depth=4000+1000*np.cos(x/20)+y
        world=np.dstack([(x-66)*depth/150,depth,(40-y)*depth/150+1550])
        camera=projection(world,np.ones_like(depth,bool))
        self.assertIsNotNone(camera)
        uv=project(world.reshape(-1,3),camera)
        np.testing.assert_allclose(uv*[179,99],np.c_[x.ravel(),y.ravel()],atol=1e-4)
        self.assertIsNone(projection(world,np.zeros_like(depth,bool)))
        world[:,:,1]=4000
        self.assertIsNone(projection(world,np.ones_like(depth,bool)))

    def test_clearance_preserves_an_arch_opening(self):
        path=np.array([[0,0],[0,3000],[4000,3000],[4000,0],[3500,0],[3500,2300],[500,2300],[500,0]])
        self.assertEqual(vertical_intervals(path,0,1000),[(0,500),(3500,4000)])
        self.assertEqual(vertical_intervals(path,2000,2800),[(0,4000)])

    def test_lintel_does_not_fill_an_opening(self):
        z,x=np.mgrid[0:3300:12,0:4200:12]
        points=np.dstack([x,np.zeros_like(x),z])
        mask=(x<620)|(x>3550)|(z>=2600)
        parts=[]
        box(parts,'wall_panel',[0,-100,90],[4200,100,3300])
        separate_headers(parts,points,mask)
        self.assertEqual(parts[0]['role'],'overhead_canopy')
        self.assertEqual(len(parts),3)
        self.assertLess(parts[1]['bboxMm'][3],parts[2]['bboxMm'][0])
        self.assertEqual(parts[1]['zTopMm'],parts[0]['zBottomMm'])

    def test_nested_bands_need_multiple_enclosing_strokes(self):
        rgb=np.zeros((240,360,3),np.uint8)
        fg=np.full((240,360),255,np.uint8)
        cv2.ellipse(rgb,(180,200),(156,166),0,180,360,(255,255,255),3)
        self.assertIsNone(arch_traces(rgb,fg))
        cv2.ellipse(rgb,(180,200),(105,110),0,180,360,(255,255,255),3)
        self.assertEqual(len(arch_traces(rgb,fg)),3)

    def test_repetition_requires_photo_support(self):
        rgb=np.zeros((160,320,3),np.uint8)
        for x in range(55,220,14):
            rgb[15:140,x:x+6]=255
        mask=np.full(rgb.shape[:2],255,np.uint8)
        self.assertTrue(repeated_edges(rgb,mask))
        self.assertFalse(repeated_edges(rgb,np.zeros_like(mask)))

    def test_arc_and_square_counter_are_distinct(self):
        y,x=np.indices((60,160))
        for is_arc in (True,False):
            parts=[]
            box(parts,'column',[-200,-200,90],[200,200,3100])
            box(parts,'counter',[-1600,-1400,90],[1600,1400,990])
            box(parts,'counter',[-1600,-1400,990],[1600,1400,1040])
            u=(x-80)*20.
            offset=600*((u/1600)**2 if is_arc else np.abs(u/1600))
            world=np.dstack([u,-1390+offset,300+y*11])
            mask=np.ones(x.shape,bool)
            curved_joinery(parts,world,[({'label':'counter'},mask)],mask,{'R':np.eye(3)})
            self.assertEqual(parts[0]['kind']=='cylinder',is_arc)
            self.assertEqual('holesMm' in parts[1],is_arc)
            if is_arc:
                self.assertEqual(parts[1]['holesMm'],parts[2]['holesMm'])
