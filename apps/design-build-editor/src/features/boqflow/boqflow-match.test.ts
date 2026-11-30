import { describe, expect, it, vi } from 'vitest';
import type { StandaloneBoqRow } from '../boq/geometric-takeoff';
import {
  applyMatch,
  batchRows,
  BoqFlowError,
  cleanModel,
  convertPrice,
  furnishProducts,
  joineryFits,
  matchWithBoqFlow,
  readMatch,
  type BoqFlowLineMatch,
} from './boqflow-match';

const row = (id: string, division: StandaloneBoqRow['division'], model: string, extra: Partial<StandaloneBoqRow> = {}): StandaloneBoqRow => ({
  id, sn: id, code: 'X', division, category: '', brand: division === 'joinery' ? 'Custom Fabrication' : 'Contract Specification', model,
  description: `${model}, ~900 × 800 mm`, qty: 4, unit: 'Nos', rate: 190, amount: 760, basis: '', finishes: [], tagKeys: [], ...extra,
});
const ID = '53ea43ff-2cb3-4131-bb33-d62f708f0125';
const match = (rowId: string, product: BoqFlowLineMatch['product'], source = 'supabase-hybrid-batch'): BoqFlowLineMatch => ({ rowId, tier: 'mid', source, product });

describe('lines for BOQ Flow', () => {
  it('sends furniture, joinery and fit-out in BOQ Flow terms, not preliminaries or empty lines', () => {
    const rows = [
      row('std_a', 'furniture', 'Lounge Armchair'),
      row('std_b', 'joinery', 'Curved Banquette Seating'),
      row('std_FL-POR-01', 'fitout', 'FL-POR-01 — Commercial Porcelain / Carpet Floor Finish', { code: 'FL-POR-01', description: 'Supply and installation of porcelain tiles' }),
      row('std_MOB 01', 'fitout', 'MOB 01 — Site Mobilization, Permits & CAR Insurance', { code: 'MOB 01' }),
      row('std_c', 'furniture', 'Side Table', { qty: 0 }),
      row('std_e', 'furniture', 'Equipment Item'),
    ];
    expect(batchRows(rows)).toEqual([
      { id: 'std_a', description: 'Lounge Armchair, ~900 × 800 mm', qty: 4, unit: 'Nos', scope: 'Furniture' },
      { id: 'std_b', description: 'Curved Banquette Seating, ~900 × 800 mm', qty: 4, unit: 'Nos', scope: 'Custom Fabrication' },
      { id: 'std_FL-POR-01', description: 'FL-POR-01 Commercial Porcelain / Carpet Floor Finish. Supply and installation of porcelain tiles', qty: 4, unit: 'Nos', scope: 'Fitout' },
    ]);
  });

  it('reads only usable matches, keeping catalogue ids and secure pictures', () => {
    const m = readMatch('std_a', 'mid', {
      status: 'success',
      source: 'supabase-hybrid-batch',
      product: { productId: ID, brand: 'Arper', model: 'Arcos - Lounge armchair #1462883', imageUrl: 'https://media.architonic.com/a.jpg', price: 410, currency: 'eur', priceSource: 'scraped_retail', subCategory: 'Lounge Chairs' },
    });
    expect(m).toMatchObject({ rowId: 'std_a', tier: 'mid', product: { productId: ID, brand: 'Arper', currency: 'EUR', category: 'Lounge Chairs', price: 410 } });
    expect(readMatch('x', 'mid', { status: 'no_match' })).toBeNull();
    expect(readMatch('x', 'mid', { status: 'success', product: { brand: 'A' } })).toBeNull();
    const loose = readMatch('x', 'mid', { status: 'success', product: { productId: 'p1', model: 'M', imageUrl: 'http://a/b.jpg', price: 0 } });
    expect(loose?.product).toEqual({ model: 'M' });
  });
});

describe('joineryFits', () => {
  it('keeps a fabrication entry only when it is the joinery item', () => {
    const kiosk = row('std_k', 'joinery', 'Retail Kiosk');
    expect(joineryFits(kiosk, { model: 'Custom Staff Locker Wall Bank with Acoustic Trim' })).toBe(false);
    expect(joineryFits(kiosk, { model: 'Full-Height Executive Backwall Credenza & Display Unit' })).toBe(false);
    expect(joineryFits(kiosk, { model: 'Freestanding Retail Kiosk Counter' })).toBe(true);
    expect(joineryFits(row('std_s', 'joinery', 'Feature Screen'), { model: 'Custom Staff Locker Wall Bank with Acoustic Trim' })).toBe(false);
    expect(joineryFits(row('std_s', 'joinery', 'Decorative Slat Screen'), { model: 'Fluted Timber / Slatted Acoustic Feature Wall' })).toBe(true);
    expect(joineryFits(row('std_r', 'joinery', 'Reception Counter'), { model: 'Linear Minimalist Stone & Veneer Reception Desk' })).toBe(true);
    expect(joineryFits(row('std_x', 'joinery', 'Bespoke Piece'), { model: 'Anything' })).toBe(true);
  });
});

describe('prices and lines', () => {
  it('converts at the fixed rates and refuses unknown currencies', () => {
    expect(convertPrice(100, 'USD', 'OMR')).toBe(38.45);
    expect(convertPrice(38.45, 'OMR', 'USD')).toBe(100);
    expect(convertPrice(100, 'XYZ', 'OMR')).toBeNull();
    expect(convertPrice(0, 'OMR', 'OMR')).toBeNull();
  });

  it('gives a furniture line the product, its price and where both came from', () => {
    const out = applyMatch(row('std_a', 'furniture', 'Lounge Armchair'), match('std_a', { brand: 'Arper', model: 'Arcos - Lounge armchair #1462883', price: 1000, currency: 'EUR', priceSource: 'scraped_retail' }), 'OMR');
    expect(out).toMatchObject({ brand: 'Arper', model: 'Arcos Lounge armchair', rate: 430, amount: 1720, description: 'Lounge Armchair, ~900 × 800 mm' });
    expect(out.source).toBe('Matched by BOQ Flow (mid tier); catalogue price (EUR at a fixed rate)');
    // a benchmark price is in OMR whatever the entry says
    const bench = applyMatch(row('std_a', 'furniture', 'Lounge Armchair'), match('std_a', { brand: 'Emu', model: 'Coffee table', price: 120, currency: 'USD', priceSource: 'category_benchmark' }), 'OMR');
    expect(bench).toMatchObject({ rate: 120, source: "Matched by BOQ Flow (mid tier); BOQ Flow's market benchmark price" });
  });

  it('keeps joinery custom and fit-out on its own code', () => {
    const joinery = applyMatch(row('std_b', 'joinery', 'Curved Banquette Seating', { rate: 1800 }), match('std_b', { brand: 'Custom Fabrication', model: 'Curved / Semi-Circular Collaboration Banquette', price: 2400, currency: 'OMR', priceSource: 'parametric_fabrication' }, 'fabrication-catalog'), 'OMR');
    expect(joinery).toMatchObject({ brand: 'Custom Fabrication', model: 'Curved / Semi-Circular Collaboration Banquette', rate: 2400 });
    const tiles = row('std_FL', 'fitout', 'FL-POR-01 — Porcelain', { code: 'FL-POR-01', qty: 100, rate: 9 });
    expect(applyMatch(tiles, match('std_FL', { code: 'FL-POR-01', model: 'FL-POR-01', price: 11.5, currency: 'OMR', priceSource: 'fitout_catalog_3tier' }, 'fitout-catalog-v2'), 'OMR')).toMatchObject({ rate: 11.5, amount: 1150, model: 'FL-POR-01 — Porcelain' });
    expect(applyMatch(tiles, match('std_FL', { code: 'CL-GYP-01', model: 'CL-GYP-01', price: 6 }), 'OMR')).toBe(tiles);
  });

  it('keeps the measured rate when an estimate does not fit the size, but takes a listed price', () => {
    const screen = row('std_s', 'joinery', 'Decorative Slat Screen', { rate: 1100, qty: 1, amount: 1100 });
    const out = applyMatch(screen, match('std_s', { brand: 'Custom Fabrication', model: 'Fluted Timber / Slatted Acoustic Feature Wall', price: 78, currency: 'OMR', priceSource: 'parametric_fabrication' }), 'OMR');
    expect(out).toMatchObject({ model: 'Fluted Timber / Slatted Acoustic Feature Wall', rate: 1100, amount: 1100 });
    expect(out.source).toContain("the takeoff's rate for the measured size kept");
    const sofa = row('std_l', 'furniture', 'L-Shaped Modular Sofa', { rate: 1400, qty: 1 });
    expect(applyMatch(sofa, match('std_l', { brand: 'Sancrea', model: 'Azure Corner Sofa', price: 320, priceSource: 'category_benchmark' }), 'OMR').rate).toBe(1400);
    expect(applyMatch(sofa, match('std_l', { brand: 'Sancrea', model: 'Azure Corner Sofa', price: 320, currency: 'OMR', priceSource: 'scraped_retail' }), 'OMR').rate).toBe(320);
  });

  it('cleans catalogue model names', () => {
    expect(cleanModel('Oell -– H 58 cm #20765197')).toBe('Oell H 58 cm');
  });
});

describe('furnishing the model', () => {
  it('puts each matched product on its line types, with a picture the app can read', () => {
    const rows = [
      row('std_a', 'furniture', 'Lounge Armchair', { tagKeys: ['type:ft_1', 'type:ft_2'] }),
      row('std_b', 'joinery', 'Curved Banquette', { tagKeys: ['type:ft_9'] }),
      row('std_c', 'furniture', 'Side Table', { tagKeys: ['type:ft_3'] }),
      row('std_FL', 'fitout', 'FL-POR-01', { tagKeys: [] }),
      row('std_d', 'furniture', 'Planter', { tagKeys: ['sub:plant'] }),
    ];
    const matches = new Map<string, BoqFlowLineMatch>([
      ['std_a', match('std_a', { productId: ID, brand: 'Arper', model: 'Arcos - Lounge armchair', imageUrl: 'https://media.architonic.com/a.jpg' })],
      ['std_b', match('std_b', { brand: 'Custom Fabrication', model: 'Curved Banquette', imageUrl: 'https://abc.supabase.co/storage/v1/object/public/product-images/fabrication/fab-bnq-03.png' })],
      ['std_FL', match('std_FL', { code: 'FL-POR-01', model: 'FL-POR-01' })],
      ['std_d', match('std_d', { brand: 'Sui Generis', model: 'Drum Planter' })],
    ]);
    expect(furnishProducts(rows, matches, 'https://db.example.app/')).toEqual([
      { id: ID, description: 'Lounge Armchair, ~900 × 800 mm', qty: 4, brand: 'Arper', model: 'Arcos Lounge armchair', imageUrl: `https://db.example.app/api/catalog-image?id=${ID}`, typeIds: ['ft_1', 'ft_2'] },
      { id: 'boqflow-std_b', description: 'Curved Banquette, ~900 × 800 mm', qty: 4, brand: 'Custom Fabrication', model: 'Curved Banquette', imageUrl: 'https://abc.supabase.co/storage/v1/object/public/product-images/fabrication/fab-bnq-03.png', typeIds: ['ft_9'] },
    ]);
  });
});

describe('matchWithBoqFlow', () => {
  const lines = Array.from({ length: 25 }, (_, i) => ({ id: `r${i}`, description: `Item ${i}`, qty: 1, unit: 'Nos', scope: 'Furniture' as const }));
  const answer = (ids: string[]) =>
    new Response(JSON.stringify({ status: 'success', results: Object.fromEntries(ids.map((id) => [id, { mid: { status: 'success', source: 'supabase-hybrid-batch', product: { brand: 'B', model: `M ${id}` } } }])) }), { status: 200 });

  it('sends ten lines a request with the account token and the user key, and reads every answer', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const body = JSON.parse(String(init.body));
      return answer(body.rows.map((r: { id: string }) => r.id));
    });
    const progress: number[] = [];
    const out = await matchWithBoqFlow(lines, { tier: 'mid', token: 'tok', geminiKey: 'my-key', fetchImpl: fetchImpl as unknown as typeof fetch, onProgress: (d) => progress.push(d) });
    expect(out.size).toBe(25);
    expect(calls).toHaveLength(3);
    expect(calls[0].url).toBe('https://boqv-2.vercel.app/api/multi-budget/match-batch');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tok');
    expect(headers['x-google-api-key']).toBe('my-key');
    expect(JSON.parse(String(calls[2].init.body))).toMatchObject({ tiers: ['mid'], brandsByTier: {} });
    expect(progress.sort((a, b) => a - b).at(-1)).toBe(25);
  });

  it('asks for sign-in, keeps what other requests matched, and fails only when nothing came back', async () => {
    const unsigned = vi.fn(async () => new Response(JSON.stringify({ code: 'AUTH_REQUIRED' }), { status: 401 }));
    await expect(matchWithBoqFlow(lines, { tier: 'mid', token: 'old', fetchImpl: unsigned as unknown as typeof fetch })).rejects.toMatchObject({ code: 'sign-in' });

    let n = 0;
    const flaky = vi.fn(async (_url: string, init: RequestInit) => {
      n++;
      if (n === 2) return new Response('boom', { status: 500 });
      return answer(JSON.parse(String(init.body)).rows.map((r: { id: string }) => r.id));
    });
    const partial = await matchWithBoqFlow(lines, { tier: 'mid', token: 't', fetchImpl: flaky as unknown as typeof fetch });
    expect(partial.size).toBe(15);

    const down = vi.fn(async () => new Response('down', { status: 503 }));
    const err = await matchWithBoqFlow(lines, { tier: 'high', token: 't', fetchImpl: down as unknown as typeof fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(BoqFlowError);
    expect(err.code).toBe('failed');
  });
});
