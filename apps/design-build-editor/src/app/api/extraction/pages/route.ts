// POST a PDF: the sheets of the set, for the page chooser (pages/sheets.ts). Reads no walls.
import { NextRequest, NextResponse } from 'next/server';
import { commonLines, markLikely, sheetScore, sheetTitle, suggestSheet, titleRulesOut, type SheetSummary } from './sheets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BYTES = 50 * 1024 * 1024;
const MAX_SHEETS = 25;
const THUMB_WIDTH = 220;

/** Paths a page strokes or fills, counted without recording them. */
function countStrokes(mupdf: any, page: any): number {
  let n = 0;
  try {
    const device = new mupdf.Device({ fillPath() { n++; }, strokePath() { n++; } });
    page.run(device, mupdf.Matrix.identity);
    device.close?.();
    device.destroy?.();
  } catch { /* unreadable drawing: counts as empty */ }
  return n;
}

export async function POST(req: NextRequest) {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(Buffer.from(await req.arrayBuffer()));
  } catch {
    return NextResponse.json({ error: 'Could not read the file.', code: 'invalid-input' }, { status: 400 });
  }
  if (!bytes.length || bytes.length > MAX_BYTES || !(bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) {
    return NextResponse.json({ error: 'Not a PDF the app can read.', code: 'invalid-pdf' }, { status: 400 });
  }
  const { mupdf } = await import('design-build-extraction-mupdf');
  const doc = mupdf.Document.openDocument(bytes as any, 'application/pdf');
  try {
    const pageCount = typeof doc.countPages === 'function' ? doc.countPages() : 1;
    const n = Math.min(pageCount, MAX_SHEETS);
    const rows: Omit<SheetSummary, 'likely' | 'title'>[] = [];
    const texts: string[] = [];
    const scores: number[] = [];
    for (let i = 0; i < n; i++) {
      const page = doc.loadPage(i);
      try {
        const st = page.toStructuredText('preserve-whitespace');
        const text = String(st.asText?.() ?? '');
        st.destroy?.();
        const b = page.getBounds() as unknown as number[];
        const w = Math.max(1, (b[2] ?? 0) - (b[0] ?? 0));
        const s = THUMB_WIDTH / w;
        const pix = page.toPixmap(mupdf.Matrix.scale(s, s), mupdf.ColorSpace.DeviceRGB, false, true);
        const pngBytes = Buffer.from(pix.asPNG());
        pix.destroy?.();
        rows.push({ page: i + 1, thumbnail: `data:image/png;base64,${pngBytes.toString('base64')}` });
        texts.push(text);
        // How much a sheet draws: its strokes and fills, counted as the page is played through a
        // counting device (recording the linework, as the read does, took most of a minute).
        scores.push(sheetScore(countStrokes(mupdf, page), text));
      } finally {
        page.destroy?.();
      }
    }
    const common = commonLines(texts);
    const titles = texts.map((t) => sheetTitle(t, common));
    const likely = markLikely(scores).map((l, i) => l && !titleRulesOut(titles[i] ?? ''));
    return NextResponse.json({ pageCount, shown: n, suggested: suggestSheet(likely), pages: rows.map((r, i) => ({ ...r, title: titles[i] ?? '', likely: likely[i] })) });
  } catch (e) {
    return NextResponse.json({ error: 'Could not read the sheets.', code: 'pages-failed', detail: e instanceof Error ? e.message : String(e) }, { status: 500 });
  } finally {
    doc.destroy?.();
  }
}
