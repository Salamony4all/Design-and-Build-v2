import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import {
  applyFurnitureCheck,
  checkCropRect,
  combineCheckVerdicts,
  furnitureCheckPrompt,
  groupFurnitureTypes,
  parseFurnitureCheck,
  pickCheckCandidates,
} from 'design-build-extraction-mupdf';
import type { AiModelRuntime, ModelRequest } from 'design-build-extraction-ai';
import { checkFurnitureWithAi, enhanceBlueprintContrast, MIN_CROP_INK, refusalOf, renderCheckImage } from './furniture-ai';

const lib = { pickCheckCandidates, checkCropRect, furnitureCheckPrompt, parseFurnitureCheck, applyFurnitureCheck, combineCheckVerdicts };

/** A one-page PDF with two boxes drawn on it (page points, y up in the content stream). */
function samplePage() {
  const doc = new mupdf.PDFDocument();
  const obj = doc.addPage([0, 0, 600, 400], 0, doc.newDictionary(), '2 w 100 100 200 90 re S 400 100 60 60 re S');
  doc.insertPage(-1, obj);
  return doc.loadPage(0);
}

// 1 point = 1 cm
const M_PER_PT = 0.01;
const box = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

function deskPiece(): any {
  // the 200 x 90 box, in MuPDF page space (y down: 400 - y)
  return {
    id: 'fp_1',
    typeId: '',
    layer: 'pen',
    family: 'furniture',
    kind: 'table',
    subtype: 'dining-table',
    shape: 'rect',
    outline: box(100, 210, 300, 300),
    center: { x: 200, y: 255 },
    widthM: 2,
    depthM: 0.9,
    angle: 0,
    areaM2: 1.8,
    heightM: 0.74,
    vectorIds: ['v1'],
    metrics: { busy: 1, fill: 1, solidity: 1, circularity: 0.6, corners: 4, bandM: 0.4 },
    sourceMode: 'broad',
    confidence: 0.6,
  };
}

const fakeRuntime = (answer: (req: ModelRequest) => Promise<string>): AiModelRuntime & { requests: ModelRequest[] } => {
  const requests: ModelRequest[] = [];
  return {
    providerType: 'gemini',
    requests,
    async generate(req) {
      requests.push(req);
      return { text: await answer(req) };
    },
  };
};

describe('AI furniture check in the extraction route', () => {
  it('crops each copy square, side by side, as a PNG', () => {
    const page = samplePage();
    const list = page.toDisplayList(false);
    const one = renderCheckImage(mupdf, list, [{ rect: [50, 150, 350, 450], outline: box(100, 210, 300, 300) }], 120);
    const two = renderCheckImage(mupdf, list, [
      { rect: [50, 150, 350, 450], outline: box(100, 210, 300, 300) },
      { rect: [380, 220, 480, 320], outline: box(400, 240, 460, 300) },
    ], 120);
    const sig = [0x89, 0x50, 0x4e, 0x47];
    expect([...one.png.slice(0, 4)]).toEqual(sig);
    const width = (png: Uint8Array) => (png[16] << 24) | (png[17] << 16) | (png[18] << 8) | png[19];
    expect(width(one.png)).toBe(120);
    expect(width(two.png)).toBe(248); // two crops and the bar between
    expect(one.ink).toBeGreaterThan(0.002);
    // nothing drawn there: a blank crop
    const blank = renderCheckImage(mupdf, list, [{ rect: [520, 300, 590, 370], outline: box(530, 310, 580, 360) }], 120);
    expect(blank.ink).toBeLessThan(0.002);
  });

  it('asks with and without the readers’ names, one image per type, and applies what both back', async () => {
    const page = samplePage();
    const pieces = [deskPiece()];
    const types = groupFurnitureTypes(pieces);
    const runtime = fakeRuntime(async () => '{"items":[{"id":"c1","label":"desk","confidence":0.92}]}');
    const out = await checkFurnitureWithAi({ lib, mupdf, page, found: { pieces, types }, dropped: [], mPerPt: M_PER_PT, runtime, modelId: 'gemini-test' });
    expect(runtime.requests).toHaveLength(2);
    const req = runtime.requests[0];
    expect(req.modelId).toBe('gemini-test');
    expect(req.json).toBe(true);
    expect(req.images).toHaveLength(1);
    expect(req.images![0]).toMatchObject({ mimeType: 'image/png', label: 'c1:' });
    expect(runtime.requests.map((r) => /reader's guess, often wrong: dining-table/.test(r.prompt))).toEqual([true, false]);
    expect(runtime.requests[1].prompt).toContain('c1: 2.00 x 0.90 m, rectangular.');
    expect(out.pieces[0]).toMatchObject({ kind: 'desk', subtype: 'desk', center: { x: 200, y: 255 }, aiCheck: { label: 'desk', was: 'dining-table' } });
    expect(out.check).toMatchObject({ model: 'gemini-test', asked: 1, answered: 1 });
    expect(out.check.answers?.[0]).toMatchObject({ withGuess: 'desk', blind: 'desk', label: 'desk' });
    expect(out.check.changes).toEqual([{ id: 'c1', action: 'renamed', from: 'dining-table', to: 'desk', count: 1, confidence: 0.92 }]);
    expect(out.check.skipped).toBeUndefined();
  });

  it('keeps the readers’ furniture when the model is slow or fails', async () => {
    const page = samplePage();
    const pieces = [deskPiece()];
    const types = groupFurnitureTypes(pieces);
    const slow = fakeRuntime(() => new Promise<string>(() => {}));
    const late = await checkFurnitureWithAi({ lib, mupdf, page, found: { pieces, types }, dropped: [], mPerPt: M_PER_PT, runtime: slow, modelId: 'm', timeoutMs: 30 });
    expect(late.pieces).toBe(pieces);
    expect(late.check).toMatchObject({ asked: 1, answered: 0, skipped: 'timed out' });
    expect(slow.requests[0].signal?.aborted).toBe(true);
    const broken = fakeRuntime(async () => { throw new Error('quota exceeded for key=abc123'); });
    const failed = await checkFurnitureWithAi({ lib, mupdf, page, found: { pieces, types }, dropped: [], mPerPt: M_PER_PT, runtime: broken, modelId: 'm' });
    expect(failed.pieces).toBe(pieces);
    expect(failed.check).toMatchObject({ skipped: 'failed', refused: 'quota' });
    const other = fakeRuntime(async () => { throw new Error('socket hang up'); });
    const unknown = await checkFurnitureWithAi({ lib, mupdf, page, found: { pieces, types }, dropped: [], mPerPt: M_PER_PT, runtime: other, modelId: 'm' });
    expect(unknown.check.skipped).toBe('failed');
    expect(unknown.check.refused).toBeUndefined();
  });

  it('does not ask again past a spending cap, and says why', async () => {
    const page = samplePage();
    const pieces = [deskPiece()];
    const types = groupFurnitureTypes(pieces);
    const runtime = fakeRuntime(async () => {
      throw new Error('{"error":{"code":429,"message":"Your project has exceeded its monthly spending cap.","status":"RESOURCE_EXHAUSTED"}}');
    });
    const out = await checkFurnitureWithAi({ lib, mupdf, page, found: { pieces, types }, dropped: [], mPerPt: M_PER_PT, runtime, modelId: 'm' });
    expect(runtime.requests).toHaveLength(2); // the two askings, neither repeated
    expect(out.pieces).toBe(pieces);
    expect(out.check).toMatchObject({ asked: 1, answered: 0, skipped: 'failed', refused: 'spending cap' });
  });

  it('names the provider’s refusals', () => {
    expect(refusalOf('Your project has exceeded its monthly spending cap.')).toBe('spending cap');
    expect(refusalOf('429 insufficient_quota: You exceeded your current quota, please check your plan and billing details.')).toBe('spending cap');
    expect(refusalOf('Your credit balance is too low to access the API')).toBe('spending cap');
    // a per-minute limit mentions quota and billing too, and clears by itself
    expect(refusalOf('You exceeded your current quota, please check your plan and billing details.')).toBe('quota');
    expect(refusalOf('429 RESOURCE_EXHAUSTED: Resource has been exhausted (e.g. check quota).')).toBe('quota');
    expect(refusalOf('API key not valid. Please pass a valid API key.')).toBe('key');
    expect(refusalOf('401 Incorrect API key provided')).toBe('key');
    expect(refusalOf('socket hang up')).toBeNull();
  });

  it('asks a large sheet in parallel groups and keeps the answers of the groups that reply', async () => {
    const page = samplePage();
    const pieces = Array.from({ length: 25 }, (_, i) => ({ ...deskPiece(), id: `fp_${i + 1}`, widthM: 1 + i * 0.1, outline: box(100, 210, 200 + i * 4, 300) }));
    const types = groupFurnitureTypes(pieces);
    expect(types).toHaveLength(25);
    let calls = 0;
    const runtime = fakeRuntime(async (req) => {
      calls++;
      const ids = (req.images ?? []).map((im) => String(im.label).replace(':', ''));
      if (ids.includes('c21')) throw new Error('second group failed');
      return JSON.stringify({ items: ids.map((id) => ({ id, label: 'desk', confidence: 0.9 })) });
    });
    const out = await checkFurnitureWithAi({ lib, mupdf, page, found: { pieces, types }, dropped: [], mPerPt: M_PER_PT, runtime, modelId: 'm' });
    expect(calls).toBe(4);
    expect(runtime.requests.map((r) => r.images?.length).sort()).toEqual([20, 20, 5, 5]);
    const second = runtime.requests.find((r) => r.images?.length === 5)!;
    expect(second.prompt).toContain('c21:');
    expect(second.prompt).not.toContain('c1:');
    expect(out.check).toMatchObject({ asked: 25, answered: 20, partial: 'failed' });
    expect(out.check.skipped).toBeUndefined();
    expect(out.pieces.filter((p) => p.subtype === 'desk')).toHaveLength(20);
  });

  it('asks a busy provider once more', async () => {
    const page = samplePage();
    const pieces = [deskPiece()];
    const types = groupFurnitureTypes(pieces);
    let n = 0;
    const runtime = fakeRuntime(async () => {
      n++;
      if (n <= 2) throw new Error('429 RESOURCE_EXHAUSTED: rate limit');
      return '{"items":[{"id":"c1","label":"desk","confidence":0.9}]}';
    });
    const out = await checkFurnitureWithAi({ lib, mupdf, page, found: { pieces, types }, dropped: [], mPerPt: M_PER_PT, runtime, modelId: 'm', timeoutMs: 20000 });
    expect(n).toBe(4);
    expect(out.check.answered).toBe(1);
    expect(out.pieces[0].subtype).toBe('desk');
  });

  it('asks nothing when there is nothing to ask', async () => {
    const runtime = fakeRuntime(async () => '{}');
    const out = await checkFurnitureWithAi({ lib, mupdf, page: samplePage(), found: { pieces: [], types: [] }, dropped: [], mPerPt: M_PER_PT, runtime, modelId: 'm' });
    expect(runtime.requests).toHaveLength(0);
    expect(out.check.skipped).toBe('nothing to ask');
  });

  it('normalizes pink/cyan zone fills to clean white while boosting faint CAD furniture hairlines to high-contrast ink', () => {
    const w = 64;
    const h = 64;
    const stride = w * 3;
    const px = new Uint8ClampedArray(w * h * 3);
    // Fill entire crop with Saipem-style pink contractor zone tint RGB(255, 205, 255)
    for (let i = 0; i < w * h; i++) {
      px[i * 3] = 255;
      px[i * 3 + 1] = 205;
      px[i * 3 + 2] = 255;
    }
    // Draw a faint gray CAD furniture outline (RGB 135, 120, 135) at y=30
    for (let x = 10; x <= 54; x++) {
      const o = 30 * stride + x * 3;
      px[o] = 135;
      px[o + 1] = 120;
      px[o + 2] = 135;
    }
    const ink = enhanceBlueprintContrast(px, stride, 3, w, h);
    // Background pink pixel (5, 5) lifted to crisp near-white (NOT dark muddy purple!)
    const bgO = 5 * stride + 5 * 3;
    expect(px[bgO]).toBeGreaterThanOrEqual(248);
    expect(px[bgO + 1]).toBeGreaterThanOrEqual(248);
    expect(px[bgO + 2]).toBeGreaterThanOrEqual(248);
    // Faint CAD stroke pixel (32, 30) stretched to crisp high-contrast dark ink
    const fgO = 30 * stride + 32 * 3;
    expect(px[fgO]).toBeLessThan(95);
    expect(px[fgO + 1]).toBeLessThan(95);
    // True ink ratio reflects only the drawn line (~1%), NOT 100% pink background
    expect(ink).toBeGreaterThan(MIN_CROP_INK);
    expect(ink).toBeLessThan(0.15);

    // Pure blank pink crop reports zero ink (below MIN_CROP_INK)
    const blankPink = new Uint8ClampedArray(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      blankPink[i * 3] = 255;
      blankPink[i * 3 + 1] = 205;
      blankPink[i * 3 + 2] = 255;
    }
    expect(enhanceBlueprintContrast(blankPink, stride, 3, w, h)).toBeLessThan(MIN_CROP_INK);
  });
});


describe('room-first furniture names', () => {
  it('sends a clean room and numbered key and preserves positions even for a rejected symbol', async () => {
    const pieces = [deskPiece(), { ...deskPiece(), id: 'fp_2', center: {x:430,y:270}, outline:box(400,240,460,300),widthM:0.6, depthM:0.6 }];
    const types = groupFurnitureTypes(pieces);
    const runtime = fakeRuntime(async req => JSON.stringify(req.prompt.includes('Independently inventory') ?
      {rooms:[{id:'r1',room:'office',items:[{label:'desk',cx:195/560,cy:180/310,w:200/560,h:90/310,confidence:0.98}]}]} : {items:[
      {id:'c1',label:'desk',confidence:0.98},{id:'c2',label:'not-furniture',confidence:1},
      {id:'c3',label:'bed',confidence:1}]}));
    const out = await checkFurnitureWithAi({lib,mupdf,page:samplePage(),found:{pieces,types,
      visionRooms:[{bounds:[30,100,540,360],label:'Office',pieceIds:['fp_1','fp_2']}]},
      dropped:[],mPerPt:M_PER_PT,runtime,modelId:'test'});
    expect(out.check.roomViews).toBe(1);
    expect(runtime.requests[1].images).toHaveLength(1);
    expect(runtime.requests[1].images![0].base64).toBe(runtime.requests[0].images![0].base64);
    expect(runtime.requests[1].prompt).not.toContain('c1:');
    expect(runtime.requests[0].prompt).not.toContain("reader's guess");
    expect(out.pieces[0].room).toBe('office');
    expect(runtime.requests[0].prompt).toContain('complete room');
    expect(runtime.requests[0].images?.map(i=>i.label)).toEqual(['Room overview Office (c1, c2)','Room key c1, c2']);
    expect(runtime.requests[0].images![0].base64).not.toEqual(runtime.requests[0].images![1].base64);
    expect(out.pieces.map(p=>p.id)).toEqual(['fp_1','fp_2']);
    expect(out.pieces[0]).toMatchObject({kind:'desk',center:pieces[0].center,outline:pieces[0].outline,angle:0,widthM:2,depthM:0.9});
  });

  it('allows different names for the same type in separate rooms',async()=>{
    const pieces = [deskPiece(),{...deskPiece(),id:'fp_2',center:{x:430,y:270},outline:box(400,240,460,300)}];
    const types = groupFurnitureTypes(pieces);
    const runtime = fakeRuntime(async req=>JSON.stringify(req.prompt.includes('Independently inventory') ? {rooms:[
      {id:'r1',room:'office',items:[{label:'desk',cx:175/330,cy:130/250,w:200/330,h:90/250,confidence:0.99}]},
      {id:'r2',room:'lounge',items:[{label:'coffee-table',cx:105/200,cy:145/250,w:60/200,h:60/250,confidence:0.99}]}
    ]} : {items:[
      {id:'c1',label:'desk',confidence:0.99},{id:'c2',label:'coffee-table',confidence:0.99}]}));
    const out=await checkFurnitureWithAi({lib,mupdf,page:samplePage(),found:{pieces,types,visionRooms:[
      {bounds:[50,150,330,350],label:'Workspace',pieceIds:['fp_1']},
      {bounds:[350,150,500,350],label:'Lounge',pieceIds:['fp_2']}]},dropped:[],mPerPt:M_PER_PT,runtime,modelId:'test'});
    expect(out.pieces.map(p=>p.subtype)).toEqual(['desk','coffee-table']);
    expect(out.check.roomViews).toBe(2);
  });
});

describe('independent inventory and symbol placement', () => {
  const reserve = {
    ...deskPiece(), pen: 'unclassified', decision: null, verdict: { p: 0.05 }, angle: 0.2,
  };
  const room = { bounds: [25, 25, 475, 375] as [number, number, number, number], label: '', pieceIds: [], reserves: [reserve] };
  const measured = { label: 'desk', cx: 0.41, cy: 0.65, w: 0.38, h: 0.23, confidence: 0.97 };
  const read = async (items: unknown[], reserves = room.reserves, keyed = 'desk') => {
    const runtime = fakeRuntime(async req => JSON.stringify(req.prompt.includes('Independently inventory')
      ? {rooms: [{id: 'r1', room: 'office', items}]}
      : {items: reserves.map((_, i) => ({ id: 'c' + (i+1), label: keyed, confidence: 0.98 }))}));
    const out = await checkFurnitureWithAi({
      lib, mupdf, page: samplePage(), found: { pieces: [], types: [], visionRooms: [{ ...room, reserves }] },
      dropped: reserves, mPerPt: M_PER_PT, runtime, modelId: 'test',
    });
    expect(runtime.requests).toHaveLength(2);
    return out;
  };

  it('recovers a previously empty room at the original vector anchor, ignoring an invented chair', async () => {
    const out = await read([measured, {...measured, label: 'chair', cx: 0.86, w: 0.12, h: 0.15}]);
    expect(out.pieces).toHaveLength(1);
    expect(out.pieces[0]).toMatchObject({room: 'office', subtype:'desk', center: reserve.center,
      outline: reserve.outline, angle: 0.2, widthM: 2, depthM: 0.9, vectorIds: ['v1']});
    expect(out.check).toMatchObject({reservedSymbols: 1, unmatchedDetections: 1, inventoryViews: 1});
    expect(out.types[0].pieceIds).toEqual([out.pieces[0].id]);
  });

  it('requires a unique anchor and independent agreement before creating an item', async () => {
    expect((await read([measured], [reserve, {...reserve, vectorIds:['v2']}])).pieces).toEqual([]);
    expect((await read([measured, measured])).pieces).toEqual([]);
    expect((await read([{...measured, confidence: 0.68}])).pieces).toEqual([]);
    expect((await read([measured], [reserve], 'sofa')).pieces).toEqual([]);
    expect((await read([{...measured, cx: 1.4}])).pieces).toEqual([]);
  });

  it('does not use a numbered answer as an independent inventory', async () => {
    const pieces = [deskPiece()];
    const out = await checkFurnitureWithAi({
      lib, mupdf, page:samplePage(), found:{pieces,types:groupFurnitureTypes(pieces),
        visionRooms:[{...room,pieceIds:['fp_1'],reserves:[]}]},
      dropped: [], mPerPt: M_PER_PT, modelId: 'test',
      runtime: fakeRuntime(async () => JSON.stringify({items:[{id:'c1',label:'sofa',confidence:1}]})),
    });
    expect(out.check.skipped).toBe('failed');
    expect(out.pieces[0].subtype).toBe('dining-table');
  });
});
