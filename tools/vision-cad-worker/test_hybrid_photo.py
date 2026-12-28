"""Synthetic geometry and mask checks with no inference or model downloads."""
import unittest
import numpy as np

from hybrid_photo import classify, repair_fragments, seat_groups, visible_faces, check_table_space
from hybrid_sculta_decompose import _photo_detections


class PhotoTests(unittest.TestCase):
    def test_truncated_response_reversed_coordinates_and_duplicates(self):
        raw = """[{"bbox_2d":[400,700,200,300],"label":"chairs"},
                  {"label":"chair","bbox_2d":[201,300,399,699]},
                  {"label":"television screens","bbox_2d":[500,350,800,500]},
                  {"label":"chairs","bbox_2d":[200,"""
        found = _photo_detections(raw)
        self.assertEqual([o['label'] for o in found], ['chair','tv'])
        self.assertEqual(found[0]['bbox2d'], [.2,.3,.4,.7])

    def test_fallback_boxes_and_flat_green_logos_do_not_remove_geometry(self):
        img = np.full((100,100,3), [12,188,10], np.uint8)
        m = np.zeros((100,100),bool)
        m[20:80,30:70] = True
        obj = dict(bbox2d=[.3,.2,.7,.8],label='person')
        self.assertEqual(classify(img,[obj],[m]),[])
        m[20:50,30:50] = False
        self.assertEqual(classify(img,[dict(obj,label='plant')],[m]),[])
        self.assertEqual(classify(img,[dict(obj,label='table')],[m])[0][0]['label'],'counter')

    def test_wall_behind_person_is_not_visible(self):
        cam=dict(R=np.eye(3),center=np.zeros(3),d_cam=5,rx0=-1,rx1=1,ry0=-1,ry1=1)
        v=np.array([[-1.,-1.,1.],[1.,-1.,1.],[0.,1.,1.]])
        xy=np.array([50,50])
        seen=visible_faces(v,np.array([[0,1,2]]),cam,(101,101),xy,xy,np.array([4.,5.]))
        self.assertEqual(seen.tolist(),[True,False])

    def test_fitted_panel_retains_adjacent_kiosk_on_both_axes(self):
        for axis in [0,1]:
            size=[2000,2000,1300]
            size[axis]=400
            near=[0,0,100]
            near[axis]=380
            kiosk=dict(id='k',role='kiosk',bboxMm=[*near,1800,1800,1800])
            wall=dict(id='w',role='wall_panel',group='g',kind='sculpted_mesh',floorSeated=True,
                      fillRatio=.8,bboxMm=[0,0,100,*size])
            parts=repair_fragments([wall,kiosk],[dict(label='person',bboxMm=[0,0,100,250,250,1600])],100)
            self.assertEqual(parts[0]['bboxMm'][3+axis],374)
            self.assertIs(parts[1],kiosk)

    def test_no_mask_keeps_the_original_counter(self):
        parts=[dict(role='counter')]
        self.assertIs(seat_groups(parts,[],[],[],90,{}),parts)

    def test_table_space_respects_rotation_scale_and_ceiling(self):
        parts=[dict(role='pavilion_shell',assetName='wall')]
        item=dict(id='swap_table_3d_1',slug='meeting-table-rect-2m',xMm=0,yMm=0,zMm=100,scale=.8,yawDeg=90)
        vertices={'wall':np.array([[0,650,z] for z in [100,350,800,820,840,3100]])}
        self.assertEqual(check_table_space(parts,vertices,[item]),[])
        item['yawDeg']=0
        self.assertEqual(check_table_space(parts,vertices,[item]),[item])
        item['yawDeg']=90
        vertices['wall']=vertices['wall'][[0,-1]]
        self.assertEqual(check_table_space(parts,vertices,[item]),[item])
