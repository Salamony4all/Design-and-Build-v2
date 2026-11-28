// @ts-nocheck -- written against pptxgenjs's loose option objects; kept in step with BOQ Flow's src/utils/slideDeckPdf.js
/**
 * The same deck as a PowerPoint file and as a PDF, from one build.
 *
 * A presentation is built with pptxgenjs. Turning that .pptx into a PDF needs PowerPoint
 * or LibreOffice on a server, and the hosted app has neither, so "Presentation PDF" used
 * to come back as a .pptx. Here the builder's calls are recorded as it makes the slides
 * (`recordDeck`), and the recorded slides are drawn into a PDF in the browser
 * (`deckToPdfBlob`): same positions, sizes, colours, pictures and text, no server.
 *
 *   const pres = recordDeck(new PptxGenJS());   // use exactly as before
 *   ...build the slides...
 *   const pptx = await pres.write({ outputType: 'blob' });
 *   const pdf = await deckToPdfBlob(pres);
 *
 * What PowerPoint draws differently: fonts are matched to the PDF's built-in families
 * (Helvetica, Times, Courier), so line breaks can fall a word earlier or later; letters
 * outside Western European text (Arabic, for one) cannot be written with those fonts and
 * are left out of the PDF; charts, media and speaker notes are not drawn.
 */

const RECORD = Symbol.for('slideDeckPdf.record');

const LAYOUTS = {
    LAYOUT_16x9: [10, 5.625],
    LAYOUT_16x10: [10, 6.25],
    LAYOUT_4x3: [10, 7.5],
    LAYOUT_WIDE: [13.333, 7.5],
};

/**
 * A copy of what the builder passed, taken before pptxgenjs sees it: pptxgenjs rewrites
 * some arguments in place (a table's rows and position, for one).
 */
const snapshot = (v) => {
    try {
        return structuredClone(v);
    } catch {
        return v;
    }
};

/** Wraps a pptxgenjs presentation so that every slide made through it is also recorded. */
export function recordDeck(pres) {
    if (pres && pres[RECORD]) return pres;
    const record = { slides: [], masters: {}, layouts: {} };

    const wrapSlide = (slide, masterName) => {
        const entry = { master: masterName || null, background: null, slideNumber: null, items: [] };
        record.slides.push(entry);
        return new Proxy(slide, {
            get(target, prop, receiver) {
                if (prop === 'addText') return (text, opts = {}) => { entry.items.push({ kind: 'text', text: snapshot(text), opts: snapshot(opts) }); target.addText(text, opts); return receiver; };
                if (prop === 'addImage') return (opts = {}) => { entry.items.push({ kind: 'image', opts: { ...opts, sizing: snapshot(opts.sizing) } }); target.addImage(opts); return receiver; };
                if (prop === 'addShape') return (shape, opts = {}) => { entry.items.push({ kind: 'shape', shape, opts: snapshot(opts) }); target.addShape(shape, opts); return receiver; };
                if (prop === 'addTable') return (rows, opts = {}) => { entry.items.push({ kind: 'table', rows: snapshot(rows), opts: snapshot(opts) }); target.addTable(rows, opts); return receiver; };
                const v = Reflect.get(target, prop, target);
                return typeof v === 'function' ? v.bind(target) : v;
            },
            set(target, prop, value) {
                if (prop === 'background' || prop === 'bkgd') entry.background = typeof value === 'string' ? { color: value } : value;
                if (prop === 'slideNumber') entry.slideNumber = snapshot(value);
                target[prop] = value;
                return true;
            },
        });
    };

    return new Proxy(pres, {
        get(target, prop) {
            if (prop === RECORD) return record;
            if (prop === 'addSlide') return (opts) => {
                const masterName = typeof opts === 'string' ? opts : opts?.masterName;
                return wrapSlide(target.addSlide(opts), masterName);
            };
            if (prop === 'defineSlideMaster') return (def = {}) => {
                if (def.title) record.masters[def.title] = def;
                return target.defineSlideMaster(def);
            };
            if (prop === 'defineLayout') return (def = {}) => {
                if (def.name) record.layouts[def.name] = [Number(def.width) || 10, Number(def.height) || 5.625];
                return target.defineLayout(def);
            };
            const v = Reflect.get(target, prop, target);
            return typeof v === 'function' ? v.bind(target) : v;
        },
        set(target, prop, value) {
            target[prop] = value;
            return true;
        },
    });
}

/** The slide size in inches. */
export function deckSize(pres) {
    const record = pres?.[RECORD];
    const name = pres?.layout;
    return record?.layouts?.[name] || LAYOUTS[name] || LAYOUTS.LAYOUT_16x9;
}

// ------------------------------------------------------------------ helpers

const hex = (c, fallback = null) => {
    if (!c || typeof c !== 'string') return fallback;
    const m = c.replace('#', '').trim();
    if (/^[0-9a-f]{6}$/i.test(m)) return [parseInt(m.slice(0, 2), 16), parseInt(m.slice(2, 4), 16), parseInt(m.slice(4, 6), 16)];
    if (/^[0-9a-f]{3}$/i.test(m)) return [...m].map((d) => parseInt(d + d, 16));
    return fallback;
};

/** A position or size: inches, or a share of the slide ("50%"). */
export const toInches = (v, whole) => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string') {
        const s = v.trim();
        if (s.endsWith('%')) return (parseFloat(s) / 100) * whole;
        const n = parseFloat(s);
        if (Number.isFinite(n)) return n;
    }
    return 0;
};

const fontFamily = (face = '') => {
    const f = String(face).toLowerCase();
    if (/georgia|times|garamond|cambria|serif|palatino|book/.test(f) && !/sans/.test(f)) return 'times';
    if (/courier|mono|consolas/.test(f)) return 'courier';
    return 'helvetica';
};

// Characters the PDF's built-in fonts can write (Windows-1252).
const CP1252_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
const NAMED = { '\u00b2': '2', '\u00b3': '3', '\u00b9': '1', '→': '->', '←': '<-', '✓': 'v', '✔': 'v', ' ': ' ', ' ': ' ', ' ': ' ', '−': '-', '‑': '-', '•': '•' };
/** Text the built-in fonts can write: lookalikes where there are some, the rest left out. */
export function pdfSafeText(s) {
    let out = '';
    for (const ch of String(s ?? '')) {
        const code = ch.codePointAt(0);
        if (ch === '\n' || ch === '\t') { out += ch; continue; }
        if (NAMED[ch] !== undefined) { out += NAMED[ch]; continue; }
        if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || CP1252_EXTRA.has(ch)) { out += ch; continue; }
    }
    return out;
}

const withOpacity = (doc, opacity, draw) => {
    if (opacity >= 0.999 || typeof doc.GState !== 'function') return draw();
    doc.saveGraphicsState();
    doc.setGState(new doc.GState({ opacity: Math.max(0, opacity), 'stroke-opacity': Math.max(0, opacity) }));
    try { draw(); } finally { doc.restoreGraphicsState(); }
};

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
});

const loadImage = (src) => new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image did not load'));
    img.src = src;
});

/**
 * A picture ready for the PDF: a PNG or JPEG data URL with its pixel size, cut to the
 * box when the slide asks for "cover" or "crop". Null when it cannot be had.
 */
async function preparePicture(opts, boxW, boxH, cache) {
    const src = opts.data ? (String(opts.data).startsWith('data:') ? opts.data : `data:${opts.data}`) : opts.path;
    if (!src) return null;
    const sizing = opts.sizing && (opts.sizing.type === 'cover' || opts.sizing.type === 'crop') ? opts.sizing : null;
    const key = `${src.length}:${src.slice(0, 64)}:${src.slice(-64)}:${sizing ? `${sizing.type}:${boxW.toFixed(3)}x${boxH.toFixed(3)}` : ''}`;
    if (cache.has(key)) return cache.get(key);
    const work = (async () => {
        try {
            let url = src;
            if (!url.startsWith('data:')) {
                const res = await fetch(url);
                if (!res.ok) return null;
                url = await blobToDataUrl(await res.blob());
            }
            const img = await loadImage(url);
            const iw = img.naturalWidth || img.width;
            const ih = img.naturalHeight || img.height;
            if (!iw || !ih) return null;
            const plain = /^data:image\/(png|jpe?g)/i.test(url);
            if (plain && !sizing) return { url, w: iw, h: ih, format: /png/i.test(url.slice(0, 20)) ? 'PNG' : 'JPEG' };
            // through a canvas: other formats (webp, svg, gif), and cropping
            let sx = 0, sy = 0, sw = iw, sh = ih;
            if (sizing) {
                const boxAspect = boxW / boxH;
                if (sizing.type === 'cover') {
                    if (iw / ih > boxAspect) { sw = ih * boxAspect; sx = (iw - sw) / 2; } else { sh = iw / boxAspect; sy = (ih - sh) / 2; }
                } else {
                    // crop: x, y, w, h in inches of the picture shown at its own size
                    const scaleX = iw / (toInches(opts.w, 1) || boxW || 1);
                    const scaleY = ih / (toInches(opts.h, 1) || boxH || 1);
                    sx = (sizing.x || 0) * scaleX; sy = (sizing.y || 0) * scaleY;
                    sw = Math.min(iw - sx, (sizing.w || boxW) * scaleX); sh = Math.min(ih - sy, (sizing.h || boxH) * scaleY);
                }
            }
            const maxPx = 2000;
            const scale = Math.min(1, maxPx / Math.max(sw, sh));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(sw * scale));
            canvas.height = Math.max(1, Math.round(sh * scale));
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
            const keepAlpha = /png|webp|svg|gif/i.test(url.slice(0, 24));
            return keepAlpha
                ? { url: canvas.toDataURL('image/png'), w: canvas.width, h: canvas.height, format: 'PNG' }
                : { url: canvas.toDataURL('image/jpeg', 0.9), w: canvas.width, h: canvas.height, format: 'JPEG' };
        } catch {
            return null;
        }
    })();
    cache.set(key, work);
    return work;
}

/** Margins of a text box in inches: [left, right, bottom, top]. pptxgenjs takes points. */
function textMargins(opts) {
    const m = opts.margin ?? opts.inset;
    if (m === undefined || m === null) return [0.1, 0.1, 0.05, 0.05];
    const pt = (v) => (Number(v) || 0) / 72;
    if (Array.isArray(m)) return [pt(m[0]), pt(m[1] ?? m[0]), pt(m[2] ?? m[0]), pt(m[3] ?? m[0])];
    if (opts.inset !== undefined && opts.margin === undefined) return [Number(m), Number(m), Number(m), Number(m)];
    return [pt(m), pt(m), pt(m), pt(m)];
}

/** Text as paragraphs of styled runs. */
function toParagraphs(text, base) {
    const runs = Array.isArray(text)
        ? text.map((r) => (typeof r === 'string' ? { text: r, options: {} } : { text: r?.text ?? '', options: r?.options || {} }))
        : [{ text: text ?? '', options: {} }];
    const paragraphs = [[]];
    for (const run of runs) {
        const style = { ...base, ...run.options };
        const parts = String(run.text ?? '').split(/\r?\n/);
        parts.forEach((part, i) => {
            if (i > 0) paragraphs.push([]);
            if (part) paragraphs[paragraphs.length - 1].push({ text: part, style });
        });
        if (run.options?.breakLine) paragraphs.push([]);
    }
    while (paragraphs.length > 1 && paragraphs[paragraphs.length - 1].length === 0) paragraphs.pop();
    return paragraphs;
}

const setFont = (doc, style, scale = 1) => {
    const fam = fontFamily(style.fontFace);
    const weight = style.bold && style.italic ? 'bolditalic' : style.bold ? 'bold' : style.italic ? 'italic' : 'normal';
    doc.setFont(fam, weight);
    doc.setFontSize((Number(style.fontSize) || 18) * scale);
};

/** Lines of words, each word with its style and width, for a box `width` inches wide. */
function layoutLines(doc, paragraphs, width, scale, wrap) {
    const lines = [];
    for (const para of paragraphs) {
        let line = { words: [], width: 0, size: 0 };
        const push = () => { lines.push(line); line = { words: [], width: 0, size: 0 }; };
        if (para.length === 0) {
            lines.push({ words: [], width: 0, size: 0 });
            continue;
        }
        for (const run of para) {
            setFont(doc, run.style, scale);
            const size = (Number(run.style.fontSize) || 18) * scale;
            const space = doc.getTextWidth(' ');
            const tokens = pdfSafeText(run.text).split(/( +)/).filter((t) => t.length);
            for (const token of tokens) {
                if (/^ +$/.test(token)) {
                    if (line.words.length) { line.words.push({ text: token, style: run.style, w: space * token.length, space: true }); line.width += space * token.length; }
                    continue;
                }
                let w = doc.getTextWidth(token);
                if (wrap && line.words.length && line.width + w > width + 1e-6) {
                    while (line.words.length && line.words[line.words.length - 1].space) line.width -= line.words.pop().w;
                    push();
                }
                // a long word wider than the box is broken across lines; a short one runs
                // over the edge, as PowerPoint draws it
                let rest = token;
                while (wrap && w > width && rest.length > 12) {
                    let n = rest.length - 1;
                    while (n > 1 && doc.getTextWidth(rest.slice(0, n)) > width) n--;
                    const piece = rest.slice(0, n);
                    line.words.push({ text: piece, style: run.style, w: doc.getTextWidth(piece) });
                    line.size = Math.max(line.size, size);
                    line.width += doc.getTextWidth(piece);
                    push();
                    rest = rest.slice(n);
                    w = doc.getTextWidth(rest);
                }
                line.words.push({ text: rest, style: run.style, w });
                line.width += w;
                line.size = Math.max(line.size, size);
            }
        }
        while (line.words.length && line.words[line.words.length - 1].space) line.width -= line.words.pop().w;
        if (!line.size) line.size = (Number(para[0]?.style?.fontSize) || 18) * scale;
        lines.push(line);
    }
    return lines;
}

const lineHeightIn = (line, opts, scale) => {
    const size = line.size || (Number(opts.fontSize) || 18) * scale;
    if (opts.lineSpacing) return (Number(opts.lineSpacing) * scale) / 72;
    const mult = Number(opts.lineSpacingMultiple) || 1;
    return (size * 1.2 * mult) / 72;
};

function drawText(doc, item, slideW, slideH) {
    const opts = item.opts || {};
    const x = toInches(opts.x, slideW), y = toInches(opts.y, slideH);
    const w = toInches(opts.w ?? '100%', slideW) || slideW - x;
    const h = toInches(opts.h, slideH);
    const fill = hex(typeof opts.fill === 'string' ? opts.fill : opts.fill?.color);
    if (fill && w > 0 && h > 0) {
        const opacity = 1 - (Number(opts.fill?.transparency) || 0) / 100;
        withOpacity(doc, opacity, () => { doc.setFillColor(...fill); doc.rect(x, y, w, h, 'F'); });
    }
    const [ml, mr, mb, mt] = textMargins(opts);
    const innerW = Math.max(0.05, w - ml - mr);
    const innerH = Math.max(0, h - mt - mb);
    const base = { fontSize: opts.fontSize || 18, fontFace: opts.fontFace, bold: opts.bold, italic: opts.italic, color: opts.color, underline: opts.underline, hyperlink: opts.hyperlink };
    const paragraphs = toParagraphs(item.text, base);
    const wrap = opts.wrap !== false;
    const shrink = opts.fit === 'shrink' || opts.shrinkText === true || opts.autoFit === true;
    let scale = 1, lines = layoutLines(doc, paragraphs, innerW, scale, wrap);
    const total = (ls, s) => ls.reduce((n, l) => n + lineHeightIn(l, opts, s), 0) + (paragraphs.length - 1) * ((Number(opts.paraSpaceAfter) || 0) / 72);
    if (shrink && innerH > 0) {
        for (let i = 0; i < 12 && (total(lines, scale) > innerH + 1e-3 || lines.some((l) => l.width > innerW + 1e-3)) && scale > 0.35; i++) {
            scale *= 0.9;
            lines = layoutLines(doc, paragraphs, innerW, scale, wrap);
        }
    }
    const textH = total(lines, scale);
    const valign = opts.valign || 'middle';
    let cy = y + mt;
    if (h > 0) {
        if (valign === 'middle' || valign === 'ctr' || valign === 'center') cy = y + mt + (innerH - textH) / 2;
        else if (valign === 'bottom' || valign === 'b') cy = y + h - mb - textH;
    }
    const align = opts.align || 'left';
    for (const line of lines) {
        const lh = lineHeightIn(line, opts, scale);
        const baseline = cy + lh * 0.78;
        let cx = x + ml;
        if (align === 'center' || align === 'ctr') cx = x + ml + (innerW - line.width) / 2;
        else if (align === 'right' || align === 'r') cx = x + ml + innerW - line.width;
        for (const word of line.words) {
            if (!word.space) {
                setFont(doc, word.style, scale);
                const color = hex(word.style.color, [0, 0, 0]);
                doc.setTextColor(...color);
                doc.text(word.text, cx, baseline, { baseline: 'alphabetic' });
                if (word.style.underline) {
                    doc.setDrawColor(...color);
                    doc.setLineWidth(Math.max(0.005, ((Number(word.style.fontSize) || 18) * scale) / 72 / 16));
                    doc.line(cx, baseline + 0.02, cx + word.w, baseline + 0.02);
                }
                const url = word.style.hyperlink?.url;
                if (url && typeof doc.link === 'function') doc.link(cx, baseline - lh * 0.78, word.w, lh, { url });
            }
            cx += word.w;
        }
        cy += lh;
    }
}

function drawShape(doc, item, slideW, slideH) {
    const opts = item.opts || {};
    const shape = String(item.shape || 'rect');
    const x = toInches(opts.x, slideW), y = toInches(opts.y, slideH);
    const w = toInches(opts.w, slideW), h = toInches(opts.h, slideH);
    const fill = hex(typeof opts.fill === 'string' ? opts.fill : opts.fill?.color);
    const fillOpacity = 1 - (Number(opts.fill?.transparency) || 0) / 100;
    const lineColor = hex(typeof opts.line === 'string' ? opts.line : opts.line?.color);
    const lineOpacity = 1 - (Number(opts.line?.transparency) || 0) / 100;
    const lineWidth = (Number(opts.line?.width ?? opts.lineSize) || 1) / 72;
    if (shape === 'line') {
        if (!lineColor && !fill) return;
        withOpacity(doc, lineOpacity, () => {
            doc.setDrawColor(...(lineColor || fill));
            doc.setLineWidth(lineWidth);
            const [x1, x2] = opts.flipH ? [x + w, x] : [x, x + w];
            const [y1, y2] = opts.flipV ? [y + h, y] : [y, y + h];
            doc.line(x1, y1, x2, y2);
        });
        return;
    }
    if (w <= 0 || h <= 0) return;
    const path = (style) => {
        if (shape === 'ellipse' || shape === 'oval') doc.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, style);
        else if (shape === 'roundRect') {
            // rectRadius is in inches; without it PowerPoint rounds by a sixth of the shorter side
            const r = Math.min(w / 2, h / 2, Number(opts.rectRadius) > 0 ? Number(opts.rectRadius) : Math.min(w, h) / 6);
            doc.roundedRect(x, y, w, h, r, r, style);
        } else doc.rect(x, y, w, h, style);
    };
    if (fill) withOpacity(doc, fillOpacity, () => { doc.setFillColor(...fill); path('F'); });
    if (lineColor && opts.line?.width !== 0 && lineOpacity > 0.001) {
        withOpacity(doc, lineOpacity, () => { doc.setDrawColor(...lineColor); doc.setLineWidth(lineWidth); path('S'); });
    }
}

async function drawImage(doc, item, slideW, slideH, cache) {
    const opts = item.opts || {};
    let x = toInches(opts.x, slideW), y = toInches(opts.y, slideH);
    let w = toInches(opts.w, slideW), h = toInches(opts.h, slideH);
    if (opts.sizing && (opts.sizing.w || opts.sizing.h)) {
        w = toInches(opts.sizing.w ?? opts.w, slideW);
        h = toInches(opts.sizing.h ?? opts.h, slideH);
    }
    const pic = await preparePicture(opts, w || 1, h || 1, cache);
    if (!pic) return;
    if (!w && !h) { w = pic.w / 96; h = pic.h / 96; } else if (!w) w = (h * pic.w) / pic.h; else if (!h) h = (w * pic.h) / pic.w;
    if (opts.sizing?.type === 'contain') {
        const s = Math.min(w / pic.w, h / pic.h);
        const cw = pic.w * s, ch = pic.h * s;
        x += (w - cw) / 2; y += (h - ch) / 2; w = cw; h = ch;
    }
    const opacity = 1 - (Number(opts.transparency) || 0) / 100;
    try {
        withOpacity(doc, opacity, () => doc.addImage(pic.url, pic.format, x, y, w, h, undefined, 'FAST'));
    } catch {
        /* a picture the PDF cannot take is left out */
    }
}

function drawTable(doc, item, slideW, slideH) {
    const opts = item.opts || {};
    const rows = (item.rows || []).map((r) => (Array.isArray(r) ? r : [r]));
    if (!rows.length) return;
    const cols = Math.max(...rows.map((r) => r.length));
    const x = toInches(opts.x, slideW), y = toInches(opts.y, slideH);
    let colW = Array.isArray(opts.colW) ? opts.colW.map(Number) : null;
    const w = colW ? colW.reduce((a, b) => a + b, 0) : toInches(opts.w ?? slideW - x - 0.5, slideW);
    if (!colW || colW.length < cols) colW = Array.from({ length: cols }, (_, i) => (colW && colW[i]) || w / cols);
    const rowHs = Array.isArray(opts.rowH) ? opts.rowH.map(Number) : Array.from({ length: rows.length }, () => Number(opts.rowH) || 0);
    const pad = 0.05;
    let cy = y;
    rows.forEach((row, ri) => {
        // height of the row: the tallest cell's text, at least the asked height
        const cells = row.map((c) => (c && typeof c === 'object' && !Array.isArray(c) ? { text: c.text ?? '', o: { ...opts, ...(c.options || {}) } } : { text: c ?? '', o: { ...opts } }));
        let rowH = rowHs[ri] || 0;
        const laid = cells.map((cell, ci) => {
            const base = { fontSize: cell.o.fontSize || 12, fontFace: cell.o.fontFace, bold: cell.o.bold, italic: cell.o.italic, color: cell.o.color };
            const lines = layoutLines(doc, toParagraphs(cell.text, base), Math.max(0.05, colW[ci] - 2 * pad - 0.1), 1, true);
            const th = lines.reduce((n, l) => n + lineHeightIn(l, cell.o, 1), 0) + 2 * pad;
            rowH = Math.max(rowH, th);
            return lines;
        });
        let cx = x;
        cells.forEach((cell, ci) => {
            const cw = colW[ci];
            const fill = hex(typeof cell.o.fill === 'string' ? cell.o.fill : cell.o.fill?.color);
            if (fill) { doc.setFillColor(...fill); doc.rect(cx, cy, cw, rowH, 'F'); }
            const border = Array.isArray(cell.o.border) ? cell.o.border[0] : cell.o.border;
            const bColor = border && border.pt !== 0 ? hex(border.color, [0, 0, 0]) : null;
            if (border && border.type !== 'none' && bColor) { doc.setDrawColor(...bColor); doc.setLineWidth((Number(border.pt) || 0.75) / 72); doc.rect(cx, cy, cw, rowH, 'S'); }
            const lines = laid[ci];
            const textH = lines.reduce((n, l) => n + lineHeightIn(l, cell.o, 1), 0);
            const va = cell.o.valign || 'middle';
            let ty = va === 'top' ? cy + pad : va === 'bottom' ? cy + rowH - pad - textH : cy + (rowH - textH) / 2;
            for (const line of lines) {
                const lh = lineHeightIn(line, cell.o, 1);
                let tx = cx + pad + 0.05;
                const innerW = cw - 2 * pad - 0.1;
                if (cell.o.align === 'center') tx += (innerW - line.width) / 2;
                else if (cell.o.align === 'right') tx += innerW - line.width;
                for (const word of line.words) {
                    if (!word.space) { setFont(doc, word.style, 1); doc.setTextColor(...hex(word.style.color, [0, 0, 0])); doc.text(word.text, tx, ty + lh * 0.78); }
                    tx += word.w;
                }
                ty += lh;
            }
            cx += cw;
        });
        cy += rowH;
    });
}

/**
 * The recorded slides as a PDF, one page a slide.
 * `onProgress(done, total)` is told after each slide.
 */
export async function deckToPdfBlob(pres, { onProgress } = {}) {
    const record = pres?.[RECORD];
    if (!record) throw new Error('This presentation was not built through recordDeck().');
    const { jsPDF } = await import('jspdf');
    const [W, H] = deckSize(pres);
    const doc = new jsPDF({ orientation: W >= H ? 'landscape' : 'portrait', unit: 'in', format: [W, H], compress: true });
    if (pres.title) doc.setProperties({ title: pdfSafeText(pres.title), author: pdfSafeText(pres.author || ''), subject: pdfSafeText(pres.subject || '') });
    const cache = new Map();
    const total = record.slides.length;
    for (let i = 0; i < total; i++) {
        if (i > 0) doc.addPage([W, H], W >= H ? 'landscape' : 'portrait');
        const slide = record.slides[i];
        const master = slide.master ? record.masters[slide.master] : null;
        const bg = slide.background || master?.background || master?.bkgd;
        const bgColor = hex(typeof bg === 'string' ? bg : bg?.color || bg?.fill, [255, 255, 255]);
        doc.setFillColor(...bgColor);
        doc.rect(0, 0, W, H, 'F');
        if (bg && (bg.data || bg.path)) await drawImage(doc, { opts: { ...bg, x: 0, y: 0, w: W, h: H, sizing: { type: 'cover', w: W, h: H } } }, W, H, cache);
        const items = [];
        for (const obj of master?.objects || []) {
            const [kind, o] = Object.entries(obj)[0] || [];
            if (kind === 'rect') items.push({ kind: 'shape', shape: 'rect', opts: o });
            else if (kind === 'line') items.push({ kind: 'shape', shape: 'line', opts: o });
            else if (kind === 'text') items.push({ kind: 'text', text: o?.text, opts: o?.options || {} });
            else if (kind === 'image') items.push({ kind: 'image', opts: o });
        }
        items.push(...slide.items);
        // the slide's number, where the builder asked PowerPoint to show it
        const numberAt = slide.slideNumber || master?.slideNumber;
        if (numberAt) items.push({ kind: 'text', text: String(i + 1), opts: { valign: 'middle', margin: 0, ...numberAt, x: numberAt.x ?? 0.3, y: numberAt.y ?? H - 0.4, w: numberAt.w ?? 0.6, h: numberAt.h ?? 0.3 } });
        for (const item of items) {
            try {
                if (item.kind === 'text') drawText(doc, item, W, H);
                else if (item.kind === 'shape') drawShape(doc, item, W, H);
                else if (item.kind === 'image') await drawImage(doc, item, W, H, cache);
                else if (item.kind === 'table') drawTable(doc, item, W, H);
            } catch (e) {
                console.warn('[slideDeckPdf] an element could not be drawn:', e?.message || e);
            }
        }
        onProgress?.(i + 1, total);
    }
    return doc.output('blob');
}

/** How many slides were recorded. */
export const recordedSlideCount = (pres) => pres?.[RECORD]?.slides.length ?? 0;
