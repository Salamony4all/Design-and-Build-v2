// Install the message handler before starting the asynchronous WASM import.
let m;
let doc;
function preview(index, size = 460) {
  const page = doc.loadPage(index);
  try {
    const [x,y,r,b] = page.getBounds();
    const scale = size / Math.max(1,r-x,b-y);
    const pix = page.toPixmap(m.Matrix.scale(scale,scale),m.ColorSpace.DeviceRGB,false,true);
    let thumbnail;
    try { thumbnail = new Blob([pix.asPNG()], {type:'image/png'}); } finally { pix.destroy(); }
    if (size > 460) return { thumbnail };
    const st = page.toStructuredText();
    let title;
    try {
      const lines = st.asText().split(/\r?\n/).map(l=>l.trim()).filter(l=>l.length>3 && l.length<105);
      lines.reverse();
      title = lines.find(l=>/floor plan|level plan|ceiling plan|roof plan/i.test(l))
        || lines.find(l=>/layout|elevation|section /i.test(l)) || '';
    } finally { st.destroy(); }
    return { page:index+1, thumbnail, title, likely:/floor plan|layout|level plan/i.test(title) };
  } finally { page.destroy(); }
}

// On dense CAD exports only, omit path-only imported graphics and grid strokes
// from the extraction copy. Keep text, clipping, furniture and wall layers.
function simplifyCad(pdf) {
  const page = pdf.findPage(0);
  const layers = new Map();
  const properties = page.get('Resources','Properties');
  if (!properties.isDictionary()) return false;
  properties.forEach((v,k)=>layers.set(k,v.get('Name').asString()));
  if (![...layers.values()].some(v=>/(?:^|[-_])(?:WALL|WLL)/i.test(v))) return false;
  let changed = false;
  function simplify(stream) {
    if (!stream.isStream() || +stream.get('Length') < 300000) return;
    const buf = stream.readStream();
    try {
      if (buf.asUint8Array().length > 80000000) return;
      const text = buf.asString();
      if (/[^\x09\x0a\x0d\x20-\x7e]|\bBI\b/.test(text)) return;
      let last = 0, result = '';
      for (const match of text.matchAll(/\/OC\s+\/(\w+)\s+BDC\b/g)) {
        if (!/^(G-IMPT|S-GRID|L-PLNT|[AI]-(?:WALL|FLOR)-PATT(?:-\d+)?)$/i.test(layers.get(match[1]) || '')) continue;
        const start = match.index + match[0].length;
        const end = text.indexOf('EMC',start);
        if (end < 0 || end-start < 5000) continue;
        const body = text.slice(start,end);
        if (!/^[\s0-9.+\-mlcSwRGrg]+$/.test(body) || !body.includes('S') || /[mlc]/.test(body.slice(body.lastIndexOf('S')))) continue;
        // Preserve pen and colour changes for subsequent graphics.
        const restore = [];
        for (const op of [' w',' RG',' rg']) {
          const at = body.lastIndexOf(op);
          if (at >= 0) restore.push(body.slice(body.lastIndexOf('\n',at)+1,at+op.length));
        }
        if (restore.some(l=>!/^ *[0-9. ]+ (w|RG|rg)$/.test(l))) continue;
        result += text.slice(last,start) + '\n' + restore.join('\n') + '\n';
        last = end;
      }
      if (last) { stream.writeStream(result + text.slice(last)); changed = true; }
    } finally { buf.destroy(); }
  }
  const contents = page.get('Contents');
  if (contents.isArray()) contents.forEach(simplify); else simplify(contents);
  return changed;
}

function extract(number) {
  const pdf = new m.PDFDocument();
  try {
    pdf.graftPage(-1,doc,number-1);
    const save = () => {
      const out = pdf.saveToBuffer('garbage=2,compress');
      try { return out.asUint8Array().slice(); } finally { out.destroy(); }
    };
    let bytes = save();
    const simplified = bytes.length > 1200000 && simplifyCad(pdf);
    if (simplified) bytes = save();
    return {bytes,simplified};
  } finally { pdf.destroy(); }
}

self.onmessage = async ({data}) => {
  if (data.detailPort) {
    try { data.detailPort.postMessage(preview(data.page - 1, 1800).thumbnail); }
    catch { data.detailPort.postMessage(null); }
    finally { data.detailPort.close(); }
    return;
  }
  try {
    if (data.file) {
      self.postMessage({status:'Starting PDF reader…'});
      m = (await import('/pdf-import/mupdf.js')).default;
      self.postMessage({status:'Opening PDF…'});
      doc = m.Document.openDocument(new Uint8Array(await data.file.arrayBuffer()), 'application/pdf');
      if (doc.needsPassword()) throw Error('Unlock the PDF before importing it.');
      const count = doc.countPages();
      if (!count) throw Error('The PDF has no pages.');
      self.postMessage({count});
      if (count > 1) for (let i=0;i<count;i++) {
        try { self.postMessage({preview:preview(i)}); }
        catch { self.postMessage({preview:{page:i+1,title:'Preview unavailable',likely:false}}); }
      }
    } else {
      const {bytes,simplified} = extract(data.page);
      self.postMessage({page:data.page,bytes,simplified},[bytes.buffer]);
    }
  } catch (e) { self.postMessage({error:e.message || 'Could not read the PDF.'}); }
};
