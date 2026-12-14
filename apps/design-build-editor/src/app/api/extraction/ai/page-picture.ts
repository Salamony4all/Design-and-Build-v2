// apps/design-build-editor/src/app/api/extraction/ai/page-picture.ts
// The picture the pure AI reader sends the model for an upload, and what the route tells the
// person about a run (a readable reason for a failure, a note for passes cut off or missing).

import mupdf from 'mupdf';
import { CLAUDE_IMAGE_TYPES, type MultipassResult } from 'design-build-extraction-ai';

/** Claude refuses a picture over 5 MB (as base64): the page picture stays under 3.7 MB. */
export const CLAUDE_MAX_IMAGE_BYTES = 3_700_000;
/** Claude reads a picture at about 1.5k pixels a side and refuses over 8000: a sheet goes at most this long. */
export const CLAUDE_MAX_EDGE_PX = 3072;
/** The longest side Claude takes at all. */
export const CLAUDE_REFUSED_EDGE_PX = 8000;

/** A file's type from its first bytes (a phone may send a PDF as octet-stream), else as declared. */
export function sniffMime(bytes: Uint8Array, declared = ''): string {
  const head = bytes.subarray(0, Math.min(bytes.length, 1024));
  for (let i = 0; i + 4 < head.length; i++) {
    if (head[i] === 0x25 && head[i + 1] === 0x50 && head[i + 2] === 0x44 && head[i + 3] === 0x46 && head[i + 4] === 0x2d) return 'application/pdf'; // %PDF-
  }
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
  if (bytes.length > 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return declared;
}

/** Read PNG/JPEG pixel dimensions from raw bytes (no full decode). */
export function readImageDimensions(bytes: Uint8Array): { width: number; height: number } {
  try {
    if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      // PNG: IHDR width/height at byte offsets 16/20 (big-endian).
      const width = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
      const height = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23];
      if (width > 0 && height > 0) return { width, height };
    }
    if (bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      // JPEG: scan for SOF0..SOF15 (excluding C4/C8/CC).
      let i = 2;
      while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xff) { i++; continue; }
        const marker = bytes[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          const height = (bytes[i + 5] << 8) | bytes[i + 6];
          const width = (bytes[i + 7] << 8) | bytes[i + 8];
          if (width > 0 && height > 0) return { width, height };
        }
        const len = (bytes[i + 2] << 8) | bytes[i + 3];
        i += 2 + len;
      }
    }
  } catch {
    /* fall through to default */
  }
  return { width: 1600, height: 1200 };
}

/**
 * Gentle blueprint contrast booster for PDF-rendered floor-plan images sent to Vision AI:
 * neutralizes uniform pastel zone fills (e.g. pink/cyan CAD room shading) toward crisp white
 * while darkening faint gray CAD furniture hairlines so desks, tables, chairs, and WCs read
 * sharply even at downsampled VLM tile resolutions. Preserves exact pixel dimensions.
 */
export function enhancePdfPixmapForVision(pix: { getWidth: () => number; getHeight: () => number; getStride: () => number; getNumberOfComponents: () => number; getPixels: () => Uint8ClampedArray }): void {
  const w = pix.getWidth();
  const h = pix.getHeight();
  const stride = pix.getStride();
  const n = pix.getNumberOfComponents();
  if (n < 3 || w < 16 || h < 16) return;
  const px = pix.getPixels();

  for (let y = 0; y < h; y++) {
    const rowOff = y * stride;
    for (let x = 0; x < w; x++) {
      const o = rowOff + x * n;
      const r = px[o]!;
      const g = px[o + 1]!;
      const b = px[o + 2]!;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);

      // Soft pastel zone shading (light pink/cyan/yellow fills) -> clean near-white so furniture lines pop
      if (lum >= 205 && chroma <= 58) {
        px[o] = Math.min(255, Math.round(r * 0.25 + 253 * 0.75));
        px[o + 1] = Math.min(255, Math.round(g * 0.25 + 253 * 0.75));
        px[o + 2] = Math.min(255, Math.round(b * 0.25 + 253 * 0.75));
        continue;
      }
      // Faint gray CAD hairlines (furniture blocks, chair arcs, desk outlines) -> crisp dark ink
      if (lum < 218 && chroma < 24) {
        const darkness = Math.min(1, Math.max(0, (224 - lum) / 145));
        const v = Math.round(250 * (1 - Math.pow(darkness, 0.68) * 0.94));
        px[o] = v;
        px[o + 1] = v;
        px[o + 2] = v;
      }
    }
  }
}

/** Render the selected PDF page to PNG bytes at 2x scale with blueprint contrast enhancement. */
export function renderPdfPageToBytes(bytes: Uint8Array, pageNumber = 1): Uint8Array {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const count = typeof doc.countPages === 'function' ? doc.countPages() : 1;
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > count) {
    doc.destroy?.();
    throw new RangeError(`Page ${pageNumber} is outside this PDF (1–${count}).`);
  }
  const page = doc.loadPage(pageNumber - 1);
  const pix = page.toPixmap(mupdf.Matrix.scale(2.0, 2.0), mupdf.ColorSpace.DeviceRGB, false, true);
  enhancePdfPixmapForVision(pix);
  const png = new Uint8Array(pix.asPNG());
  pix.destroy?.();
  page.destroy?.();
  doc.destroy?.();
  return png;
}

/**
 * The selected PDF page (or a picture) drawn as a PNG at most `maxEdgePx` a side and under `maxBytes`:
 * drawn at 2x when that fits, smaller until it does.
 */
export function renderWithin(bytes: Uint8Array, mime: string, maxEdgePx: number, maxBytes: number, pageNumber = 1): Uint8Array {
  const doc = mupdf.Document.openDocument(bytes, mime);
  const count = typeof doc.countPages === 'function' ? doc.countPages() : 1;
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > count) {
    doc.destroy?.();
    throw new RangeError(`Page ${pageNumber} is outside this PDF (1–${count}).`);
  }
  const page = doc.loadPage(pageNumber - 1);
  const [x0, y0, x1, y1] = page.getBounds();
  const longest = Math.max(x1 - x0, y1 - y0) || 1;
  let scale = Math.min(2, maxEdgePx / longest);
  for (let i = 0; i < 8; i++) {
    const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
    if (mime === 'application/pdf') enhancePdfPixmapForVision(pix);
    const png = new Uint8Array(pix.asPNG());
    pix.destroy?.();
    if (png.length <= maxBytes) {
      page.destroy?.();
      doc.destroy?.();
      return png;
    }
    scale *= 0.75;
  }
  page.destroy?.();
  doc.destroy?.();
  throw new Error('The drawing is too detailed to send as one picture (still over 5 MB drawn smaller).');
}

export type ModelPicture = { bytes: Uint8Array; mime: string };
export type PictureRefusal = { error: string; status: number };

/**
 * What the model is sent for an upload. A PDF is drawn as a PNG of the selected page: for Claude
 * within its picture limits, for other providers at the legacy 2x. A PNG or JPEG goes as it is,
 * unless it is too large for Claude, which then gets it drawn smaller.
 */
export function prepareModelPicture(raw: Uint8Array, declaredMime: string, forClaude: boolean, pageNumber = 1): ModelPicture | PictureRefusal {
  const mime = sniffMime(raw, declaredMime);
  if (mime === 'application/pdf') {
    return {
      bytes: forClaude ? renderWithin(raw, mime, CLAUDE_MAX_EDGE_PX, CLAUDE_MAX_IMAGE_BYTES, pageNumber) : renderPdfPageToBytes(raw, pageNumber),
      mime: 'image/png',
    };
  }
  const supported = mime === 'image/png' || mime === 'image/jpeg' || (forClaude && CLAUDE_IMAGE_TYPES.includes(mime));
  if (!supported) return { error: `Unsupported file type ${mime || '(unknown)'}: upload a PDF, PNG or JPEG.`, status: 415 };
  if (!forClaude) return { bytes: raw, mime };
  const { width, height } = readImageDimensions(raw);
  if (raw.length <= CLAUDE_MAX_IMAGE_BYTES && Math.max(width, height) <= CLAUDE_REFUSED_EDGE_PX) return { bytes: raw, mime };
  return { bytes: renderWithin(raw, mime, CLAUDE_MAX_EDGE_PX, CLAUDE_MAX_IMAGE_BYTES, pageNumber), mime: 'image/png' };
}

type ReasonKind = 'credit' | 'busy' | 'time' | 'cut' | 'unreadable' | 'other';

function reasonOf(message: string): { kind: ReasonKind; text: string } {
  const m = String(message ?? '');
  if (/credit balance|spend(ing)? cap|insufficient[_ ]quota|out of credits?/i.test(m)) {
    return { kind: 'credit', text: 'your AI provider refused (no credit left, or its spending cap is reached)' };
  }
  if (/\b429\b|\b529\b|overloaded|rate.?limit|RESOURCE_EXHAUSTED|quota/i.test(m)) return { kind: 'busy', text: 'the AI provider is busy or out of quota' };
  if (/did not answer within/i.test(m)) return { kind: 'time', text: 'the AI did not answer in time' };
  if (/cut off/i.test(m)) return { kind: 'cut', text: "the AI's answer was cut off before anything complete was written" };
  if (/structural schema|No JSON|valid JSON|returned only text/i.test(m)) return { kind: 'unreadable', text: "the AI's answer could not be read as a drawing" };
  return { kind: 'other', text: m.replace(/\s+/g, ' ').trim().slice(0, 160) || 'unknown error' };
}

/** The message for a failed run: what went wrong, and what to do. */
export function readableAiFailure(message: string): string {
  const { kind, text } = reasonOf(message);
  const next = kind === 'credit' ? 'Raise it with the provider, or use Precise.'
    : kind === 'busy' ? 'Try again in a minute, or use Precise.'
      : 'Try again, or use Precise.';
  return `AI extraction failed: ${text}. ${next}`;
}

const PASS_NAMES: Record<string, string> = {
  shell: 'the zones',
  core: 'the walls and doors',
  fitout: 'the fixed fit-out',
  ffe: 'the furniture',
  'window-v4': 'the windows',
};

function listOf(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** What the chat says after a run whose passes were cut off or failed; undefined when all went through. */
export function aiExtractionNotice(passes: MultipassResult['passes']): string | undefined {
  const cut = passes.filter((p) => p.status === 'completed' && p.cutOff);
  const failed = passes.filter((p) => p.status === 'failed');
  const parts: string[] = [];
  if (cut.length) {
    const limit = cut.some((p) => p.cutOff === 'time') ? 'time' : 'length';
    parts.push(`The AI's answer for ${listOf(cut.map((p) => PASS_NAMES[p.passId] ?? p.passId))} was cut off at the ${limit} limit; what it had written is kept.`);
  }
  if (failed.length) {
    const what = listOf(failed.map((p) => PASS_NAMES[p.passId] ?? p.passId));
    parts.push(`It could not read ${what}: ${reasonOf(failed[0].error ?? '').text}.`);
  }
  return parts.length ? parts.join(' ') : undefined;
}
