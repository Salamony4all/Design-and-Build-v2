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

type Footprint = { kind: string; subtype?: string; room?: string; label?: string; shape: string; widthM: number; depthM: number; angle: number };

export function matchMeetingTable(p: Footprint, product?: MatchProduct) {
  const description = [product?.model,product?.description,p.label].join(' ');
  const explicit = tables.find(t => new RegExp('\\b'+t.code+'\\b','i').test(description));
  const meeting = /meeting|conference|boardroom|board room/i;
  if (!/^(meeting|conference|boardroom)-table$/.test(p.subtype || '') &&
    !(p.kind === 'table' && (!p.subtype || p.subtype === 'table') &&
      (explicit || meeting.test(description+' '+(p.room || '')+' '+(product?.subtype || ''))))) return null;
  if (/l-shape|u-shape|triang/i.test(p.shape)) return null;
  const width = Math.max(p.widthM,p.depthM), depth = Math.min(p.widthM,p.depthM);
  const shape = /round|circle/i.test(p.shape) ? 'round' :
    /oval|boat|shaped|barrel/i.test(p.shape+' '+description) ? 'shaped' :
    /round|circular/i.test(description) && width/depth < 1.08 ? 'round' : 'rectangular';
  const family = priority.find(f => description.toLowerCase().includes(f.toLowerCase()));
  const choices = tables.map((t,i) => {
    const error = Math.max(Math.abs(width/t.dimensions[0]-1),Math.abs(depth/t.dimensions[2]-1));
    // A closer size takes precedence over stretching a higher-priority family.
    const score = (t===explicit ? -100 : t.family===family ? -50 : 0) +
      (error <= .035 ? 0 : 10) + priority.indexOf(t.family) + error;
    return {t,i,error,score};
  }).filter(({t,error}) => error <= .18 && (t.shape === shape || (t === explicit && t.shape !== 'round' && shape !== 'round')));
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
