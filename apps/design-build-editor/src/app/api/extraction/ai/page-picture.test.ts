// The picture the pure AI reader sends: a PDF drawn as a PNG (within Claude's limits when Claude
// reads it, the legacy 2x otherwise), the type read from the bytes; and what the person is told.
import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import {
  CLAUDE_MAX_EDGE_PX,
  CLAUDE_MAX_IMAGE_BYTES,
  aiExtractionNotice,
  prepareModelPicture,
  readImageDimensions,
  readableAiFailure,
  renderWithin,
  sniffMime,
} from './page-picture';

/** A one-page A1 sheet (2384 x 1684 pt) with a few lines on it. */
function a1Pdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const obj = doc.addPage([0, 0, 2384, 1684], 0, doc.newDictionary(), '4 w 100 100 m 2200 100 l 2200 1500 l 100 1500 l h S 600 400 300 200 re S');
  doc.insertPage(-1, obj);
  return doc.saveToBuffer().asUint8Array();
}

function picture(result: ReturnType<typeof prepareModelPicture>) {
  if ('error' in result) throw new Error(result.error);
  return result;
}

describe('the page picture for the pure AI reader', () => {
  it('reads the type from the bytes: a PDF sent as octet-stream is still a PDF', () => {
    const pdf = a1Pdf();
    expect(sniffMime(pdf, 'application/octet-stream')).toBe('application/pdf');
    expect(sniffMime(pdf, '')).toBe('application/pdf');
    expect(sniffMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0]), '')).toBe('image/png');
    expect(sniffMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), '')).toBe('image/jpeg');
    expect(sniffMime(new Uint8Array([1, 2, 3]), 'text/plain')).toBe('text/plain');
  });

  it('draws a PDF for Claude at most 3072 px a side and under its picture limit', () => {
    const out = picture(prepareModelPicture(a1Pdf(), 'application/octet-stream', true));
    expect(out.mime).toBe('image/png');
    const { width, height } = readImageDimensions(out.bytes);
    expect(Math.max(width, height)).toBeLessThanOrEqual(CLAUDE_MAX_EDGE_PX);
    expect(Math.max(width, height)).toBeGreaterThan(CLAUDE_MAX_EDGE_PX - 4);
    expect(out.bytes.length).toBeLessThanOrEqual(CLAUDE_MAX_IMAGE_BYTES);
  });

  it('draws a PDF at the legacy 2x for other providers', () => {
    const out = picture(prepareModelPicture(a1Pdf(), 'application/pdf', false));
    expect(readImageDimensions(out.bytes)).toEqual({ width: 4768, height: 3368 });
  });

  it('sends a PNG Claude takes as it is (under 8000 px and 3.7 MB)', () => {
    const png = picture(prepareModelPicture(a1Pdf(), 'application/pdf', false)).bytes; // 4768 px wide
    expect(picture(prepareModelPicture(png, 'image/png', false)).bytes).toBe(png);
    expect(picture(prepareModelPicture(png, 'image/png', true)).bytes).toBe(png);
  });

  it('draws a sheet or a picture smaller until it fits the limits', () => {
    const big = renderWithin(a1Pdf(), 'application/pdf', 3072, Infinity);
    const small = renderWithin(a1Pdf(), 'application/pdf', 3072, Math.floor(big.length / 3));
    expect(small.length).toBeLessThanOrEqual(Math.floor(big.length / 3));
    expect(readImageDimensions(small).width).toBeLessThan(readImageDimensions(big).width);
    const fromPicture = renderWithin(big, 'image/png', 1000, Infinity);
    expect(Math.max(readImageDimensions(fromPicture).width, readImageDimensions(fromPicture).height)).toBeLessThanOrEqual(1000);
  });

  it('refuses a file that is neither a PDF nor a picture', () => {
    const out = prepareModelPicture(new Uint8Array([1, 2, 3, 4]), 'application/zip', true);
    expect(out).toEqual({ error: expect.stringMatching(/upload a PDF, PNG or JPEG/), status: 415 });
  });
});

describe('what the person is told', () => {
  it('names a refusal for credit, a busy provider, a timeout and an unreadable answer, with what to do', () => {
    expect(readableAiFailure('Claude API error (400): Your credit balance is too low to access the Anthropic API.'))
      .toBe('AI extraction failed: your AI provider refused (no credit left, or its spending cap is reached). Raise it with the provider, or use Precise.');
    expect(readableAiFailure('Claude API error (529): Overloaded')).toMatch(/busy or out of quota\. Try again in a minute/);
    expect(readableAiFailure('Claude did not answer within 162 s.')).toMatch(/did not answer in time\. Try again, or use Precise\./);
    expect(readableAiFailure('No JSON objects found in AI response.')).toMatch(/could not be read as a drawing/);
    expect(readableAiFailure('something odd')).toBe('AI extraction failed: something odd. Try again, or use Precise.');
  });

  it('notes passes cut off (what was written kept) and passes that failed', () => {
    expect(aiExtractionNotice([
      { passId: 'shell', order: 1, status: 'completed', durationMs: 1, tolerated: true },
      { passId: 'core', order: 2, status: 'completed', durationMs: 1, tolerated: false, cutOff: 'time' },
      { passId: 'ffe', order: 3, status: 'failed', durationMs: 1, tolerated: true, error: 'Claude did not answer within 40 s.' },
    ])).toBe("The AI's answer for the walls and doors was cut off at the time limit; what it had written is kept. It could not read the furniture: the AI did not answer in time.");
    expect(aiExtractionNotice([{ passId: 'core', order: 1, status: 'completed', durationMs: 1, tolerated: false }])).toBeUndefined();
  });
});
