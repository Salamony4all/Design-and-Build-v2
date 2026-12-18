import { expect, it } from 'vitest';
import { planViewport } from './plan-viewport';

const box = (...bounds: [number,number,number,number]) => ({bounds});
const plan = { text: 'GUARD HOUSE PLAN', bbox: {x:85,y:85,w:12,h:3} };
const section = { ...plan, text: 'SECTION B-B' };
const lines = Array.from({length:50}, (_,i)=>box(15,15+i,60,15+i));
const frames = [box(10,10,100,80),box(10,80,100,90)];
const vectors = [...frames,...lines,box(200,200,220,220)];

it('scopes a mixed drawing to a single framed plan above its caption', () => {
  expect(planViewport(vectors,[plan,section])).toEqual(lines);
});

it('leaves unframed, ambiguous and key-plan sheets intact', () => {
  expect(planViewport(vectors,[plan])).toBe(vectors);
  expect(planViewport(vectors,[{...plan,text:'KEY PLAN'},section])).toBe(vectors);
  const multi = [...vectors,box(110,10,200,80),box(110,80,200,90)];
  expect(planViewport(multi,[plan,section,{...plan,bbox:{...plan.bbox,x:185}}])).toBe(multi);
  expect(planViewport(lines,[plan,section])).toBe(lines);
});
