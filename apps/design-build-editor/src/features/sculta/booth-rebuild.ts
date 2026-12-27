import { tryEditBoothPartInScript, type EditableBoothPart } from './booth-geometry-edit';

type XY = [number, number];
type XYZ = [number, number, number];
export const solidTypes = {
  wall: 'Straight wall', arc: 'Curved wall', glass: 'Glass partition', curvedGlass: 'Curved glass',
  panels: 'Separate panels', fins: 'Vertical slats', frame: 'Wall with opening', counter: 'Rounded counter',
};
export type SolidKind = keyof typeof solidTypes;
export const wallTypes = { wall: 'Wall', arc: 'Curved wall', glass: 'Glass partition', curvedGlass: 'Curved glass' };
export type NativeWall = keyof typeof wallTypes;
const round = (n: number) => Number(n.toFixed(3));

export function partFrame(p: EditableBoothPart) {
  const [x,y,z] = p.bboxMinMm, [X,Y,Z] = p.bboxMaxMm;
  if (![x,y,z,X,Y,Z].every(Number.isFinite) || Math.min(X-x,Y-y,Z-z) < 1) throw Error('Invalid component bounds.');
  const alongX = X-x >= Y-y;
  const center: XY = [(x+X)/2,(y+Y)/2];
  const length = Math.max(X-x,Y-y), depth = Math.min(X-x,Y-y);
  const point = (u: number, v: number): XY => alongX
    ? [round(center[0]+u), round(center[1]+v)] : [round(center[0]-v), round(center[1]+u)];
  return { length, depth, center, alongX, point, z, Z };
}

/** Sagitta is signed and measured from the end chord at its midpoint. */
export function wallSection(length: number, depth: number, rise: number, thickness: number) {
  if (![rise,thickness].every(Number.isFinite) || thickness < 1 || thickness > depth ||
      Math.abs(rise) > Math.min(length/2,depth-thickness)+.001) {
    throw Error('Keep the thickness plus bend inside the selected depth and the bend within half the span.');
  }
  const h = Math.abs(rise), half = length/2;
  if (h < .5) return { chord: length, offset: 0, thickness, points: [
    [-half,-thickness/2],[half,-thickness/2],[half,thickness/2],[-half,thickness/2],
  ] as XY[] };
  const radius = (half*half+h*h)/(2*h);
  if (radius <= thickness) throw Error('The inside bend radius must be positive.');
  const angle = 2*Math.atan2(h,half);
  const n = Math.min(96, Math.max(12, 2*Math.ceil(angle/Math.acos(1-.5/radius))));
  const points: XY[] = [];
  for (const r of [radius-thickness, radius]) for (let i=0;i<=n;i++) {
    const a = angle * (2*i/n-1) * (r === radius ? -1 : 1);
    points.push([r*Math.sin(a), Math.sign(rise)*(r*Math.cos(a)-radius+(h+thickness)/2)]);
  }
  if (rise < 0) points.reverse();
  const factor = 1-thickness/(2*radius);
  return { chord: length*factor, offset: rise*factor, thickness, points };
}

export function rebuildSolid(script: string, part: EditableBoothPart, kind: SolidKind, thickness: number, rise: number, count: number) {
  const id = part.scriptTarget;
  const removed = tryEditBoothPartInScript(script,id,{deletePart:true});
  if (!removed.ok) throw Error(removed.error);
  const {length:L,depth:D,z,Z,point} = partFrame(part);
  const glass = kind === 'glass' || kind === 'curvedGlass';
  const mat = glass ? 'mat("glass", color=[0.72,0.88,0.96], alpha=0.28, transmission=0.8, roughness=0.08)'
    : 'mat("plaster", color=[0.88,0.86,0.82])';
  const lines: string[] = [], parts: EditableBoothPart[] = [];
  function add(poly: XY[], bottom=z, top=Z) {
    const name = lines.length ? id+'_'+kind+'_'+(lines.length+1) : id;
    if (new RegExp('^\\s*'+name+'\\s*=', 'm').test(removed.script)) throw Error('A part already uses '+name);
    const xy = poly.map(([a,b])=>point(a,b));
    const x = xy.map(p=>p[0]), y = xy.map(p=>p[1]);
    const bboxMinMm: XYZ = [Math.min(...x),Math.min(...y),bottom];
    const bboxMaxMm: XYZ = [Math.max(...x),Math.max(...y),top];
    lines.push(name+' = extrude2d(['+xy.map(p=>'('+p.join(', ')+')').join(', ')+'], '+round(bottom)+', '+round(top)+') | '+mat+' | group("booth/'+kind+'")');
    parts.push({...part,instanceId:name,scriptTarget:name,partTag:name,bboxMinMm,bboxMaxMm,materialCode:glass?'glass':'plaster',supported:undefined});
  }
  const rect = (a:number,b:number,t:number): XY[] => [[a,-t/2],[b,-t/2],[b,t/2],[a,t/2]];
  if (kind === 'counter') {
    const r = Math.min(D*.35,L*.15);
    const poly: XY[] = [];
    for(let j=0;j<4;j++) for(let i=0;i<=8;i++){
      const a=(j+i/8)*Math.PI/2;
      poly.push([(j===0||j===3?1:-1)*(L/2-r)+r*Math.cos(a),(j<2?1:-1)*(D/2-r)+r*Math.sin(a)]);
    }
    add(poly);
  } else if (kind === 'panels' || kind === 'fins') {
    if (!Number.isInteger(count) || count<2 || count>48 || L/count < 8) throw Error('Choose 2–48 pieces with at least 8 mm per piece.');
    const gap = kind === 'panels' ? 2 : L/count*.4;
    const width = (L-gap*(count-1))/count;
    for (let i=0;i<count;i++) {
      const start = -L/2+i*(gap+width);
      add(rect(start,start+width,D));
    }
  } else if (kind === 'frame') {
    if (!Number.isFinite(thickness) || thickness < 5 || thickness >= Math.min(L/2,Z-z)) throw Error('Choose a smaller frame width.');
    add(rect(-L/2,-L/2+thickness,D),z,Z-thickness);
    add(rect(L/2-thickness,L/2,D),z,Z-thickness);
    add(rect(-L/2,L/2,D),Z-thickness,Z);
  } else {
    if ((kind==='arc'||kind==='curvedGlass') && Math.abs(rise)<.5) throw Error('Enter a nonzero bend.');
    add(wallSection(L,D,kind==='arc'||kind==='curvedGlass'?rise:0,thickness).points);
  }
  return {script:removed.script.trimEnd()+'\n'+lines.join('\n')+'\n',parts};
}

export function worldPlan([x,y]: XY, pos: XYZ, yaw: number): XY {
  return [pos[0]+(Math.cos(yaw)*x-Math.sin(yaw)*y)/1000,
          pos[2]-(Math.sin(yaw)*x+Math.cos(yaw)*y)/1000];
}
