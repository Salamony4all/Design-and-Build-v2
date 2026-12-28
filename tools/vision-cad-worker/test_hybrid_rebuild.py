import unittest

import numpy as np
from hybrid_rebuild import aligned_fins, box, rebuild, ribs, seating


class RebuildTests(unittest.TestCase):
    def canopy(self, count):
        x,y=np.mgrid[0:1:40j,0:1:128j]
        z=.855+.05*np.cos(count*2*np.pi*y)+.025*np.cos(4*np.pi*x)
        roof=np.column_stack([x.ravel(),y.ravel(),z.ravel()])
        wall=np.column_stack([np.zeros(128),y[0],np.full(128,.5)])
        return np.vstack([roof,wall,[0,0,0],[1,1,1]])*[7000,9400,4650]

    def test_period_and_axis_follow_evidence(self):
        for n in (7,11,14):
            for axis in (0,1):
                v=self.canopy(n)[:,[1-axis,axis,2]]
                v[:,1-axis]*=-1
                v[:,0]+=735
                parts=ribs(v,100,[])
                profiles=[p for p in parts if p['group']=='booth/ribs']
                self.assertEqual(len(profiles),n)
                for p in profiles:
                    self.assertEqual(p['yawDeg'],0 if axis else 90)
                    self.assertEqual(np.min(np.array(p['profileMm'])[:,1]),100)
                    self.assertLessEqual(len(p['profileMm']),96)
                for a,b in zip(profiles,profiles[1:]):
                    self.assertLess(a['bboxMm'][axis+3],b['bboxMm'][axis])

    def test_no_period_or_no_support(self):
        self.assertFalse(ribs(self.canopy(0),100,[]))
        self.assertFalse(ribs(self.canopy(9)[:5120],100,[]))

    def test_fins_require_aligned_neighbor_and_clear_gap(self):
        panel=box('panel','column','wall',[0,0,100],[650,90,3000])
        post=box('post','column','wall',[-150,0,100],[-50,90,3000])
        fins=aligned_fins(panel,[panel,post],100)
        self.assertEqual(len(fins),5)
        self.assertEqual(aligned_fins(panel,[panel],100),[])
        self.assertEqual(fins[-1]['bboxMm'][3],650)

    def test_table_alone_is_not_evidence_for_chairs(self):
        table=dict(slug='meeting-table-round',scale=1,xMm=0,yMm=0)
        slab=[[-2000,-2000],[2000,-2000],[2000,2000],[-2000,2000]]
        self.assertEqual(seating(np.zeros((8,3)),100,slab,[table],[]),[])
        points=np.repeat([[0,-950,300],[0,-950,540],[0,-950,900]],8,axis=0)
        self.assertEqual(len(seating(points,100,slab,[table],[])),1)
        blocker=box('desk','counter','counter',[-200,-1100,100],[200,-700,900])
        self.assertEqual(seating(points,100,slab,[table],[blocker]),[])

    def test_oversized_expansion_falls_back(self):
        panel=box('panel','column','wall',[0,0,100],[650,90,3000])
        post=box('post','column','wall',[-150,0,100],[-50,90,3000])
        parts=[panel,post]+[box(str(i),'wall_panel','wall',[0,0,100],[100,100,600]) for i in range(62)]
        self.assertIs(rebuild(parts,{},100),parts)
