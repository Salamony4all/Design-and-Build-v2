import { expect, it } from 'vitest';
import { matchMeetingTable, meetingLibrary } from './meeting-tables';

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
