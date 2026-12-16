import { describe, expect, it } from 'vitest';
import { suggestModel } from './model-import';

describe('upload family suggestions', () => {
  it.each([
    ['2400x1200_CNM241.zip','NOVA Wood','meeting','meeting-table'],
    ['Plana+120x420.skp','PLANA','meeting','meeting-table'],
    ['CAQ200 Meeting table rectangular tabletop.3ds','ARQUS','meeting','meeting-table'],
    ['ARQUS cabinet.3ds','ARQUS','support','cabinet'],
    ['NARBUTAS_NOVA_U_divider_plastic.skp','NOVA U','support','cabinet'],
    ['DNA160-A Desk.3ds','NOVA A','workstations','workstation'],
    ['geometry.3ds','','custom',''],
  ])('classifies %s',(file,family,category,subtype)=>{
    expect(suggestModel(file)).toEqual({family,category,subtype});
  });
});
