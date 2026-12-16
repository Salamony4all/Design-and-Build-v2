import { publishedModelUrl } from './published-models';
import models from './meeting-tables.json';
import type { WorkspaceLibraryItem } from './workspace-library-catalog';
import type { MatchProduct } from './match-products';

const priority = ['NOVA Wood', 'PLANA', 'ARQUS'];
const tables = [...models].sort((a,b) => priority.indexOf(a.family)-priority.indexOf(b.family));
export const meetingLibrary: WorkspaceLibraryItem[] = tables.map(({family,code,shape,dimensions}) => {
  const size = [dimensions[0],dimensions[2]].map(v => Math.round(v*100)*10).join(' × ');
  return {
    id: 'meeting-' + code, name: family + ' ' + code + ' · ' + size + ' mm',
    shortLabel: family + ' ' + code, brand: 'NARBUTAS', category: 'meeting', kind: 'table',
    subtype: 'meeting-table', dimensionsM: dimensions as [number,number,number],
    directGlbUrl: publishedModelUrl(code),
    summary: shape + ' meeting table · ' + size + ' mm' + (family === 'ARQUS' ? ' · provisional wood finish' : ''),
    tags: ['narbutas',family,code,shape,'meeting','conference','boardroom',size],
  };
});

type Footprint = { roomLabel?: string; roomId?: string; centerM?: {x:number;y:number}; kind: string; subtype?: string; room?: string; label?: string; shape: string; widthM: number; depthM: number; angle: number };

function opposingRows(p: Footprint, pieces: readonly Footprint[]) {
  if (!p.centerM || Math.max(p.widthM,p.depthM) < 2.2) return false;
  const a = p.angle + (p.depthM > p.widthM ? Math.PI/2 : 0);
  const c = Math.cos(a), s = Math.sin(a);
  let left = 0, right = 0;
  for (const chair of pieces) {
    if (!chair.centerM || chair.kind !== 'seat' || (p.roomId && chair.roomId && p.roomId !== chair.roomId)) continue;
    const dx = chair.centerM.x-p.centerM.x, dz = chair.centerM.y-p.centerM.y;
    const u = dx*c+dz*s, v = dz*c-dx*s;
    const gap = Math.abs(v)-Math.min(p.widthM,p.depthM)/2;
    if (Math.abs(u) > Math.max(p.widthM,p.depthM)/2+.1 || gap < -.12 || gap > .7) continue;
    if (v < 0) left++; else right++;
  }
  return left >= 2 && right >= 2;
}

export function matchMeetingTable(p: Footprint, product?: MatchProduct, pieces: readonly Footprint[] = [], footprint = p) {
  const description = [product?.model,product?.description,p.label].join(' ');
  const explicit = tables.find(t => new RegExp('\\b'+t.code+'\\b','i').test(description));
  const context = [p.room,p.roomLabel,description,product?.subtype].join(' ');
  const meeting = /meeting|conference|board[- ]?room|huddle|training room/i.test(context);
  const office = !/cafe|cafeteria|restaurant|pantry|dining room|canteen/i.test(context);
  const typed = /^(meeting|conference|boardroom)-table$/i.test(p.subtype ?? '');
  if (!typed) {
    if (p.kind !== 'table' || !/^(table|dining-table|training-table)?$/.test(p.subtype ?? '')) return null;
    if (!explicit && !meeting && !(office && opposingRows(footprint, pieces))) return null;
  }
  if (/l-shape|u-shape|triang/i.test(p.shape)) return null;
  const width = Math.max(p.widthM,p.depthM), depth = Math.min(p.widthM,p.depthM);
  const shape = /round|circle/i.test(p.shape) ? 'round' :
    /oval|boat|shaped|barrel/i.test(p.shape+' '+description) ? 'shaped' :
    /round|circular/i.test(description) && width/depth < 1.08 ? 'round' : 'rectangular';
  const normalize = (s: string) => s.toLowerCase().replace(/[ _-]/g,'');
  const family = priority.find(f => normalize(description).includes(normalize(f)));
  const tolerance = shape === 'round' ? .18 : .22;
  const choices = tables.map((t,i) => {
    const lengthError = Math.abs(width/t.dimensions[0]-1);
    const error = Math.max(lengthError,Math.abs(depth/t.dimensions[2]-1));
    const fitsRun = shape !== 'round' && width >= 2 && lengthError <= tolerance && depth >= .72 && depth <= 1.8;
    // A closer size takes precedence over stretching a higher-priority family.
    const score = (t===explicit ? -100 : t.family===family ? -50 : 0) +
      (error <= .035 ? 0 : 10) + priority.indexOf(t.family) * .06 + error + lengthError;
    return {t,i,error,score,fitsRun};
  }).filter(({t,error,fitsRun}) => (error <= tolerance || fitsRun) &&
    (t.shape === shape || (t === explicit && t.shape !== 'round' && shape !== 'round')));
  const best = choices.sort((a,b) => a.score-b.score)[0];
  if (!best) return null;
  const item = meetingLibrary[best.i];
  const [w,h,d] = item.dimensionsM;
  return {
    item, exact: !!product && best.t === explicit && best.error <= .035 &&
      new RegExp('\\b'+best.t.code+'\\b','i').test([product.model,product.description].join(' ')),
    rotationY: -p.angle + (p.widthM < p.depthM ? Math.PI/2 : 0),
    asset: { id:item.id, name:item.name, category:'furniture', src:item.directGlbUrl!,
      dimensions:[width,h,depth], scale:[width/w,1,depth/d], offset:[0,0,0], rotation:[0,0,0] },
    source: { provider:'NARBUTAS', id:best.t.code, license:'custom-upload', src:item.directGlbUrl, purpose:'meeting-table' },
  };
}

// Use a single top whenever possible. Longer runs use end-to-end rectangular
// sections, maintaining the plan dimensions and the manufacturer's height.
export function meetingLayout(p: Footprint, product?: MatchProduct, pieces: readonly Footprint[] = []) {
  const single = matchMeetingTable(p, product, pieces);
  if (single) return { ...single, count: 1 };
  const length = Math.max(p.widthM,p.depthM);
  if (length < 5 || length > 12.6 || /round|circle|oval|boat|barrel/i.test(p.shape)) return null;
  const count = Math.ceil(length / 4.2);
  const section = p.widthM >= p.depthM ? { widthM:length/count } : { depthM:length/count };
  const match = matchMeetingTable({...p,...section},product,pieces,p);
  return match && match.item.tags.includes('rectangular') ? { ...match, count, exact:false } : null;
}
