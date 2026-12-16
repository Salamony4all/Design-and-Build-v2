import { expect, it } from 'vitest';
import { matchMeetingTable, meetingLibrary, meetingLayout } from './meeting-tables';

const table = { kind:'table', subtype:'meeting-table', shape:'rectangular', widthM:2.4, depthM:1.2, angle:.4 };
it('prioritizes the supplied families at equivalent sizes', () => {
  expect(meetingLibrary).toHaveLength(23);
  expect(matchMeetingTable(table)?.source.id).toMatch(/^CNM/);
  expect(matchMeetingTable({...table,widthM:4.2})?.source.id).toBe('CPM420');
  expect(matchMeetingTable({...table,widthM:3.2})?.source.id).toBe('CAQ320');
  expect(matchMeetingTable({...table,widthM:2,shape:'boat'})?.source.id).toBe('CAQ201');
  expect(matchMeetingTable({...table,widthM:1.2,shape:'round'})?.source.id).toBe('CPM120');
});
it('respects explicit models, orientation and compatible room uses', () => {
  const selected = matchMeetingTable({...table,widthM:1.2,depthM:2.4},{id:'1',description:'Meeting table',model:'ARQUS CAQ240',qty:1});
  expect(selected?.exact).toBe(true);
  expect(selected?.asset.scale[1]).toBe(1);
  expect(selected?.rotationY).toBeCloseTo(Math.PI/2-.4);
  expect(matchMeetingTable({...table,subtype:'coffee-table',room:'Meeting room'})).toBeNull();
  expect(matchMeetingTable({...table,widthM:8})).toBeNull();
  expect(matchMeetingTable({...table,subtype:'table',room:'Conference room'})).toBeTruthy();
  expect(matchMeetingTable({...table,subtype:'table',room:'Cafe'})).toBeNull();
});

it('fits long boardrooms with published modules without stretching their height', () => {
  const long = { ...table, widthM:8.4, depthM:1.55, subtype:'dining-table', roomLabel:'Board Room 1' };
  const run = meetingLayout(long);
  expect(run?.source.id).toBe('CPM420');
  expect(run?.count).toBe(2);
  expect(run?.asset.scale[1]).toBe(1);
  expect(run?.asset.dimensions[0]).toBeCloseTo(4.2);
  expect(run?.exact).toBe(false);
  expect(meetingLayout({...long,widthM:5.6})?.source.id).toMatch(/^CNM/);
  expect(meetingLayout({...long,widthM:6.4})?.source.id).toBe('CAQ320');
  expect(meetingLayout({...long,shape:'round'})).toBeNull();
  expect(meetingLayout({...long,roomLabel:'Cafeteria'})).toBeNull();
});

it('uses opposing chair rows as evidence for unlabeled office tables', () => {
  const t = {...table,subtype:'table',angle:Math.PI/2,centerM:{x:0,y:0},roomId:'A'};
  const chairs = [-1,1].flatMap(x=>[-.8,.8].map(y=>({...t,kind:'seat',centerM:{x,y}})));
  expect(meetingLayout(t,undefined,chairs)?.source.id).toMatch(/^CNM/);
  expect(meetingLayout(t,undefined,chairs.slice(1))).toBeNull();
  expect(meetingLayout({...t,roomId:'B'},undefined,chairs)).toBeNull();
  expect(meetingLayout({...t,room:'dining room'},undefined,chairs)).toBeNull();
});
