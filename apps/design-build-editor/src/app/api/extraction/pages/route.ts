// POST a PDF, DWG, or DXF: the sheets/layouts of the set, for the page chooser (pages/sheets.ts). Reads no walls.
import { NextRequest, NextResponse } from 'next/server';
import { commonLines, markLikely, sheetScore, sheetTitle, suggestSheet, titleRulesOut, type SheetSummary } from './sheets';
import { convertCadFileToPdf, detectCadFileFormat, type CadImportResult } from '@/features/cad-import/cad-import';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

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
  const rawFileName = req.headers.get('x-file-name') ?? '';
  let fileName = 'upload.pdf';
  if (rawFileName) {
    try { fileName = decodeURIComponent(rawFileName); } catch { fileName = rawFileName; }
  }

  const format = detectCadFileFormat(bytes, fileName);
  if (!bytes.length || bytes.length > MAX_BYTES || format === 'unknown') {
    return NextResponse.json({ error: 'Not a PDF, DWG, or DXF the app can read.', code: 'invalid-pdf' }, { status: 400 });
  }

  let pdfBytes = bytes;
  let cadInfo: CadImportResult | null = null;
  if (format === 'dwg' || format === 'dxf') {
    try {
      cadInfo = await convertCadFileToPdf(bytes, fileName, { mode: 'pages', stripTitleBlocks: true });
      pdfBytes = cadInfo.pdfBytes;
    } catch (e) {
      return NextResponse.json(
        { error: e instanceof Error ? e.message : 'Could not read the CAD drawing.', code: 'cad-import-failed' },
        { status: 422 },
      );
    }
  }

  const { mupdf } = await import('design-build-extraction-mupdf');
  const doc = mupdf.Document.openDocument(pdfBytes as any, 'application/pdf');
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
        scores.push(sheetScore(countStrokes(mupdf, page), text));
      } finally {
        page.destroy?.();
      }
    }

    if (cadInfo && cadInfo.sheets.length > 0) {
      const pages = rows.map((r, i) => {
        const cs = cadInfo!.sheets[i];
        const scaleSuffix = cs?.scaleDenominator ? ` (1:${Math.round(cs.scaleDenominator)})` : '';
        const title = cs ? `${cs.title}${scaleSuffix}`.slice(0, 84) : `Layout ${i + 1}`;
        const likely = cs ? cs.isPlanLikely && !titleRulesOut(cs.title) : true;
        return { ...r, title, likely };
      });
      return NextResponse.json({
        pageCount,
        shown: n,
        suggested: cadInfo.suggestedPage || suggestSheet(pages.map((p) => p.likely)),
        pages,
        cadImport: {
          engine: cadInfo.engine,
          sourceFormat: cadInfo.sourceFormat,
          units: cadInfo.units,
          hiddenTitleBlockLayers: cadInfo.hiddenTitleBlockLayers,
          hasPaperSpaceLayouts: cadInfo.hasPaperSpaceLayouts,
        },
      });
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
