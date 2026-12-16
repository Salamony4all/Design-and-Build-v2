import { expect, it } from 'vitest';
import { clearMeetingChairs } from './meeting-clearance';

function item(subtype: string, x:number,z:number,w:number,d:number,yaw=0) {
  return { type:'item', parentId:'level', position:[x,0,z],rotation:[0,yaw,0],
    asset:{dimensions:[w,.76,d]},metadata:{subtype} };
}

function arrange(nodes: Record<string,Record<string,unknown>>) {
  const changes: string[] = [];
  const scene = {nodes, updateNode(id:string, patch: Record<string,unknown>) {
    Object.assign(nodes[id],patch);
    changes.push(id);
  }};
  clearMeetingChairs(scene);
  const count = changes.length;
  clearMeetingChairs(scene);
  expect(changes).toHaveLength(count);
  return changes;
}

it('clears side and end armrests without moving unrelated chairs', () => {
  const table = item('meeting-table',0,0,4.2,1.2);
  const side = item('task-chair',1.6,.65,.6,.7);
  const end = item('conference-chair',-2.21,0,.6,.7,Math.PI/2);
  const other = {...side,parentId:'upstairs'};
  const far = item('chair',0,-1.4,.65,.7);
  expect(arrange({table,side,end,other,far})).toEqual(['side','end']);
  expect(side.position[2]).toBeCloseTo(.995);
  expect(side.position[0]).toBe(1.6);
  expect(end.position[0]).toBeCloseTo(-2.495);
});

it('uses the whole rotated run at the seam and the scaled chair footprint', () => {
  const module = (i:number) => ({...item('meeting-table',1,i ? 2 : -2,4,1.2,-Math.PI/2),
    metadata:{subtype:'meeting-table',parentPieceId:'run',tiledBayCount:2,tiledBayIndex:i}});
  const chair = {...item('chair',1.7,0,.6,.65),scale:[1.2,1,1]};
  arrange({a:module(0),b:module(1),chair});
  expect(chair.position[0]).toBeCloseTo(2.005);
  expect(chair.position[2]).toBeCloseTo(0);
});

it('moves diagonal seating radially around a round table', () => {
  const table = {...item('meeting-table',0,0,1.2,1.2),metadata:{subtype:'meeting-table',shape:'round'}};
  const chair = item('chair',.48,.48,.6,.6,Math.PI/4);
  arrange({table,chair});
  expect(Math.hypot(chair.position[0],chair.position[2])).toBeCloseTo(.945);
});
