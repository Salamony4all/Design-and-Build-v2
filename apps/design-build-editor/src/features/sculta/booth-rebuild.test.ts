import { describe, expect, it } from 'vitest';
import { partFrame, rebuildSolid, solidTypes, wallSection, worldPlan, type SolidKind } from './booth-rebuild';
import { tryEditBoothPartInScript, type EditableBoothPart } from './booth-geometry-edit';

const part: EditableBoothPart = {
  instanceId:'face',scriptTarget:'face',partTag:'face',materialCode:'plaster',
  bboxMinMm:[-2000,-400,90],bboxMaxMm:[2000,400,3100],
};
const source='face = load("shell.glb")\nrail = box(20,30,40) | cut(face)';

describe('Booth component rebuild',()=>{
  it.each(Object.keys(solidTypes) as SolidKind[])('creates separate editable %s pieces without changing existing cuts',kind=>{
    const result=rebuildSolid(source,part,kind,80,400,7);
    expect(result.script).toContain('cut(_saved_cut_0)');
    expect(result.script).toContain('_saved_cut_0 = load("shell.glb")');
    expect(result.parts).toHaveLength(kind==='frame'?3:kind==='fins'||kind==='panels'?7:1);
    for(const p of result.parts){
      expect(tryEditBoothPartInScript(result.script,p.scriptTarget,{moveMm:[15,0,0]}).ok).toBe(true);
      expect(p.bboxMinMm[2]).toBeGreaterThanOrEqual(90);
      expect(p.bboxMaxMm[2]).toBeLessThanOrEqual(3100);
    }
  });
  it('preserves the true radius on both faces of a mirrored curved wall',()=>{
    const {points}=wallSection(4000,800,-400,12);
    const d=points.map(([x,y])=>Math.hypot(x,y-(5200-206)));
    expect(Math.min(...d)).toBeCloseTo(5188);
    expect(Math.max(...d)).toBeCloseTo(5200);
    expect(()=>wallSection(1000,400,450,10)).toThrow();
  });
  it('rotates transverse components from mm into Pascal metres',()=>{
    const p=partFrame({...part,bboxMinMm:[0,0,0],bboxMaxMm:[300,3000,2700]});
    expect(p.point(-1500,0)).toEqual([150,0]);
    const [x,z]=worldPlan(p.point(1500,0),[2,0,4],Math.PI/2);
    expect(x).toBeCloseTo(-1);
    expect(z).toBeCloseTo(3.85);
  });
  it('rejects conflicting names before staging a multi-panel rebuild',()=>{
    expect(()=>rebuildSolid(source+'\nface_panels_2 = box(1,2,3)',part,'panels',20,0,6)).toThrow(/already/);
  });
});
