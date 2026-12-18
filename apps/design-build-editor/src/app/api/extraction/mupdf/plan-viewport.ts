type Box = readonly [number, number, number, number];
type Vector = { bounds: Box };
type Label = { text: string; bbox: { x: number; y: number; w: number; h: number } };

// A sheet can include a plan and multiple sections drawn at the same scale.
// Limit extraction only when a single plan caption is boxed directly below
// a matching viewport. Loose room labels, key plans and multi-plan sheets
// are deliberately insufficient.
export function planViewport<T extends Vector>(vectors: T[], labels: Label[]): T[] {
  if (!labels.some(l => /\b(section|elevation)\b/i.test(l.text))) return vectors;
  const captions = labels.filter(l => /\bplan\s*$/i.test(l.text) && !/\b(key|site|location|roof|ceiling)\b/i.test(l.text));
  const frames = new Map<string, Box>();
  for (const label of captions.slice(0, 20)) {
    const {x,y,w,h} = label.bbox;
    if (!(h>0 && w>0)) continue;
    const strips = vectors.filter(({bounds:[l,t,r,b]}) =>
      l <= x && r >= x+w && t <= y+0.5*h && b >= y+0.5*h &&
      b-t >= h && b-t <= h*10 && r-l > (b-t)*6);
    for (const {bounds:[left,top,right]} of strips.slice(0, 10)) {
      for (const {bounds:box} of vectors) {
        const [l,t,r,b] = box;
        if (Math.abs(l-left)>1 || Math.abs(r-right)>1 || Math.abs(b-top)>1 || b-t < (r-l)*0.3) continue;
        frames.set(box.map(Math.round).join(','), box);
      }
    }
  }
  if (frames.size !== 1) return vectors;
  const [left,top,right,bottom] = [...frames.values()][0]!;
  const inside = vectors.filter(({bounds:[l,t,r,b]}) => l >= left-0.5 && r <= right+0.5 &&
    t >= top-0.5 && b <= bottom+0.5 && (r-l < right-left-1 || b-t < bottom-top-1));
  return inside.length >= 40 ? inside : vectors;
}
