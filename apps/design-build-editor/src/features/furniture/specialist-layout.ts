import { libraryAssetUrl, WORKSPACE_LIBRARY_BY_ID } from './workspace-library-catalog';
import type { PlanFurniturePiece } from './plan-furniture';

// The local models are floor-centred, front +Z. One measured curved strip
// remains one plan piece even if rendered with multiple three-seat modules.
export function specialistLayout(p: PlanFurniturePiece) {
  const item = WORKSPACE_LIBRARY_BY_ID.get(p.libraryModelId ?? '');
  if (!item || !item.directGlbUrl || !/^\/items\/(study|auditorium)\//.test(item.directGlbUrl)) return [];
  const [w,h,d] = item.dimensionsM;
  const { id, name, directThumbUrl:thumbnail } = item;
  const src = libraryAssetUrl(item.directGlbUrl);
  function part(x:number,z:number,yaw:number,width:number,depth:number) {
    return {
      position:[x,0,z], rotation:[0,yaw,0],
      asset:{id,name,src,thumbnail,category:'furniture',
        dimensions:[width,h,depth],scale:[width/w,1,depth/d],offset:[0,0,0],rotation:[0,0,0]},
    };
  }
  const path = p.rowPathM;
  if (!path || path.length<2) {
    const yaw = p.facing === undefined ? -p.angle : Math.PI/2-p.facing;
    return [part(p.centerM.x,p.centerM.y,yaw,p.widthM,p.depthM)];
  }
  const lengths = [0];
  for (let i=1;i<path.length;i++) {
    lengths.push(lengths[i-1]+Math.hypot(path[i].x-path[i-1].x,path[i].y-path[i-1].y));
  }
  const length = lengths[lengths.length-1];
  if (!Number.isFinite(length) || length<1 || length>24) return [];
  const count = Math.max(1,Math.round(length/w));
  function sample(at:number) {
    let j=1;
    while (j<lengths.length-1 && lengths[j]<at) j++;
    const t=(at-lengths[j-1])/(lengths[j]-lengths[j-1] || 1);
    const a=path![j-1], b=path![j];
    return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t};
  }
  return Array.from({length:count},(_,i)=>{
    const a=sample(i*length/count), b=sample((i+1)*length/count);
    const yaw=-Math.atan2(b.y-a.y,b.x-a.x);
    return part((a.x+b.x)/2,(a.y+b.y)/2,yaw,Math.hypot(b.x-a.x,b.y-a.y)-.035,d);
  });
}
