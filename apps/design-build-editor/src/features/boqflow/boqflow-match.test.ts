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
  manufacturerReference,
  netTotal,
  readMatch,
  unproxied,
  valueEngineerWithBoqFlow,
  veCategoryOf,
  veLane,
  veRequest,
  type BatchRow,
  type BoqFlowLineMatch,
} from './boqflow-match';

const row = (id: string, division: StandaloneBoqRow['division'], model: string, extra: Partial<StandaloneBoqRow> = {}): StandaloneBoqRow => ({
  id, sn: id, code: 'X', division, category: '', brand: division === 'joinery' ? 'Custom Fabrication' : 'Contract Specification', model,
  description: `${model}, ~900 × 800 mm`, qty: 4, unit: 'Nos', rate: 190, amount: 760, basis: '', finishes: [], tagKeys: [], ...extra,
});
const ID = '53ea43ff-2cb3-4131-bb33-d62f708f0125';
const match = (rowId: string, product: BoqFlowLineMatch['product'], source = 'supabase-hybrid-batch'): BoqFlowLineMatch => ({ rowId, option: 'mid', source, product });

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
    expect(m).toMatchObject({ rowId: 'std_a', option: 'mid', product: { productId: ID, brand: 'Arper', currency: 'EUR', category: 'Lounge Chairs', price: 410 } });
    expect(readMatch('x', 'mid', { status: 'no_match' })).toBeNull();
    expect(readMatch('x', 'mid', { status: 'success', product: { brand: 'A' } })).toBeNull();
    const loose = readMatch('x', 'mid', { status: 'success', product: { productId: 'p1', model: 'M', imageUrl: 'http://a/b.jpg', price: 0 } });
    expect(loose?.product).toEqual({ model: 'M' });
  });

  it("reads a picture sent through BOQ Flow's image proxy by its own address", () => {
    const inner = 'https://media.architonic.com/m-on/3100075/product/20327557/b-t-design_alek-lounge_6c1f.jpeg?format=webp&quality=75';
    const proxied = `https://boqv-2.vercel.app/api/image-proxy?url=${encodeURIComponent(inner)}`;
    expect(unproxied(proxied)).toBe(inner);
    expect(unproxied('https://boqv-2.vercel.app/api/image-proxy?w=200&url=' + encodeURIComponent(inner))).toBe(inner);
    // not https inside: the proxy's own address stays
    const plain = `https://boqv-2.vercel.app/api/image-proxy?url=${encodeURIComponent('http://a.example/b.jpg')}`;
    expect(unproxied(plain)).toBe(plain);
    expect(unproxied(inner)).toBe(inner);
    const m = readMatch('std_a', 've', { status: 'success', source: 'category-priority-hybrid', product: { brand: 'B&T Design', model: 'Alek Lounge #20327557', imageUrl: proxied, price: 0, currency: 'USD' } });
    expect(m?.product.imageUrl).toBe(inner);
    expect(m?.option).toBe('ve');
  });
});

describe('the drawn item for BOQ Flow', () => {
  const trait = (subtype: string, shape = 'rect') => ({ kind: 'x', subtype, shape, widthM: 1, depthM: 1 });

  it('tells BOQ Flow the drawn item, its shape and seats, for loose furniture only', () => {
    const rows = [
      row('std_a', 'furniture', 'Lounge Armchair'),
      row('std_t', 'furniture', 'Meeting Table'),
      row('std_s', 'furniture', '3-Seat Sofa'),
      row('std_d', 'furniture', 'Desk'),
      row('std_b', 'joinery', 'Curved Banquette Seating'),
      row('std_k', 'furniture', 'Kiosk'),
    ];
    const traits = new Map([
      ['std_a', trait('armchair', 'round')],
      ['std_t', trait('meeting-table', 'circle')],
      ['std_s', trait('sofa')],
      ['std_d', trait('desk', 'l-shape')],
      ['std_b', trait('banquette', 'curved')],
      ['std_k', trait('kiosk')],
    ]);
    const out = new Map(batchRows(rows, traits).map((r) => [r.id, r]));
    expect(out.get('std_a')).toMatchObject({ itemType: 'armchair', itemShape: 'round' });
    expect(out.get('std_t')).toMatchObject({ itemType: 'meeting-table', itemShape: 'round' });
    expect(out.get('std_s')).toMatchObject({ itemType: 'sofa', seats: 3 });
    expect(out.get('std_s')).not.toHaveProperty('itemShape');
    expect(out.get('std_d')).toMatchObject({ itemType: 'l-desk', itemShape: 'l' });
    expect(out.get('std_b')).not.toHaveProperty('itemType');
    expect(out.get('std_k')).not.toHaveProperty('itemType');
  });

  it("reads BOQ Flow's item answer: what the product is, and a closest alternative's note", () => {
    const exact = readMatch('a', 'mid', { status: 'success', itemFit: 'exact', product: { model: 'Kav', itemType: 'armchair', itemShape: 'round' } });
    expect(exact).toMatchObject({ itemFit: 'exact', product: { itemType: 'armchair', itemShape: 'round' } });
    expect(exact).not.toHaveProperty('note');
    const near = readMatch('a', 'budgetary', {
      status: 'success',
      itemFit: 'near',
      product: { model: 'Daisy', logic: 'Closest alternative: no budgetary task chair in the catalogue. Picked for its swivel base' },
    });
    expect(near?.note).toBe('Closest alternative: no budgetary task chair in the catalogue');
    const ve = readMatch('a', 've', { status: 'success', itemFit: 'near', matchNote: 'Closest alternative: no task chair in the catalogue', product: { model: 'Daisy' } });
    expect(ve?.note).toBe('Closest alternative: no task chair in the catalogue');
    expect(readMatch('a', 'mid', { status: 'success', itemFit: 'maybe', product: { model: 'X' } })).not.toHaveProperty('itemFit');
  });

  it('says in the line when the product is the closest alternative to the item', () => {
    const m: BoqFlowLineMatch = {
      ...match('std_t', { brand: 'B&T Design', model: 'Daisy Sled #20327574', price: 50, currency: 'OMR', priceSource: 'scraped_retail' }),
      itemFit: 'near',
      note: 'Closest alternative: no mid task chair in the catalogue',
    };
    expect(applyMatch(row('std_t', 'furniture', 'Task Chair'), m, 'OMR').source).toBe(
      'Matched by BOQ Flow (mid tier); closest alternative: no mid task chair in the catalogue; catalogue price',
    );
  });

  it('lists what a ready set holds in the line', () => {
    const m = match('std_d', {
      brand: 'NARBUTAS',
      model: 'NOVA O L-Desk Set',
      description: 'Ready set: 1 × NOVA O desk, 1 × NOVA O side return 1200 × 800, 1 × NOVA mobile pedestal, 3 drawers, 1 × power & data socket block. An L-shaped workplace for one person, from one maker.',
    });
    expect(applyMatch(row('std_d', 'furniture', 'Desk'), m, 'OMR').source).toBe(
      'Matched by BOQ Flow (mid tier); ready set: 1 × NOVA O desk, 1 × NOVA O side return 1200 × 800, 1 × NOVA mobile pedestal, 3 drawers, 1 × power & data socket block',
    );
  });

  it('passes the drawn item to the Value Engineer, whatever the brand choice', () => {
    const line: BatchRow = { id: 'a', description: 'Task chair', qty: 4, unit: 'Nos', scope: 'Furniture', itemType: 'task-chair', itemShape: 'round', seats: 1 };
    expect(veRequest(line, { mode: 'auto' }).body).toMatchObject({ itemType: 'task-chair', itemShape: 'round', seats: 1 });
    expect(veRequest(line, { mode: 'brand', brand: 'Sedus Stoll' }).body).toMatchObject({ brand: 'Sedus Stoll', itemType: 'task-chair' });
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
  it('maps a VE database model back to the drawing type that requested it', async () => {
    const lines = [row('a','furniture','Task Chair',{tagKeys:['type:ft_3']})];
    const url = 'https://brand.example/exact.glb';
    const matches = await valueEngineerWithBoqFlow(batchRows(lines), {mode:'auto'}, {
      token:'test', fetchImpl: async () => new Response(JSON.stringify({status:'success',
        product:{product_id:ID, model:'Task Chair', model_glb_url:url,brand:'Test brand'}})),
    });
    expect(furnishProducts(lines,matches,'https://editor.example')).toMatchObject([
      {id:ID, typeIds:['ft_3'], modelGlbUrl:url, brand:'Test brand'},
    ]);
  });

  it('links Narbutas families without claiming another brand', () => {
    expect(manufacturerReference('Narbutas · NOVA U')).toContain('/nova-u-bench/');
    expect(manufacturerReference('Other · NOVA U')).toBeUndefined();
  });

  it('uses selected product finishes and falls back to the BOQ schedule for invalid colours', () => {
    const top = { role: 'Top', name: 'Oak', hex: '#C6A478', code: 'O1' };
    const desk = row('a', 'furniture', 'Desk', { tagKeys: ['type:desk'], finishes: [top] });
    for (const hex of ['#eeeeee', 'purple']) {
      const m = readMatch('a', 'mid', { status: 'success', product: { model: 'Nova', finishes: [{ ...top, hex }] } })!;
      expect(furnishProducts([desk], new Map([['a', m]]), '')[0]?.finishes)
        .toEqual([{ ...top, hex: hex.startsWith('#') ? hex : top.hex }]);
    }
  });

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
  const answer = (ids: string[], tiers: string[]) =>
    new Response(
      JSON.stringify({
        status: 'success',
        results: Object.fromEntries(ids.map((id) => [id, Object.fromEntries(tiers.map((t) => [t, { status: 'success', source: 'supabase-hybrid-batch', product: { brand: `B ${t}`, model: `M ${id}` } }]))])),
      }),
      { status: 200 },
    );

  it('sends ten lines a request with the account token and the user key, and reads every answer', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const body = JSON.parse(String(init.body));
      return answer(body.rows.map((r: { id: string }) => r.id), body.tiers);
    });
    const progress: number[] = [];
    const out = await matchWithBoqFlow(lines, { tiers: ['mid'], token: 'tok', geminiKey: 'my-key', fetchImpl: fetchImpl as unknown as typeof fetch, onProgress: (d) => progress.push(d) });
    expect(out.get('mid')!.size).toBe(25);
    expect([...out.keys()]).toEqual(['mid']);
    expect(calls).toHaveLength(3);
    expect(calls[0].url).toBe('https://boqv-2.vercel.app/api/multi-budget/match-batch');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tok');
    expect(headers['x-google-api-key']).toBe('my-key');
    expect(JSON.parse(String(calls[2].init.body))).toMatchObject({ tiers: ['mid'], brandsByTier: {} });
    expect(progress.sort((a, b) => a - b).at(-1)).toBe(25);
  });

  it('matches the three budgets in one pass, each tier only among the brand chosen for it', async () => {
    const bodies: { tiers: string[]; brandsByTier: Record<string, string[]> }[] = [];
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      return answer(body.rows.map((r: { id: string }) => r.id), body.tiers);
    });
    const out = await matchWithBoqFlow(lines.slice(0, 4), {
      brandsByTier: { budgetary: ['Ottimo Furniture'], mid: [], high: [' Arper ', ''] },
      token: 't',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0].tiers).toEqual(['budgetary', 'mid', 'high']);
    // an empty choice means any brand of the tier: it is not sent
    expect(bodies[0].brandsByTier).toEqual({ budgetary: ['Ottimo Furniture'], high: ['Arper'] });
    expect([...out.keys()]).toEqual(['budgetary', 'mid', 'high']);
    expect(out.get('high')!.get('r2')).toMatchObject({ option: 'high', product: { brand: 'B high', model: 'M r2' } });
  });

  it('asks for sign-in, keeps what other requests matched, and fails only when nothing came back', async () => {
    const unsigned = vi.fn(async () => new Response(JSON.stringify({ code: 'AUTH_REQUIRED' }), { status: 401 }));
    await expect(matchWithBoqFlow(lines, { tiers: ['mid'], token: 'old', fetchImpl: unsigned as unknown as typeof fetch })).rejects.toMatchObject({ code: 'sign-in' });

    let n = 0;
    const flaky = vi.fn(async (_url: string, init: RequestInit) => {
      n++;
      if (n === 2) return new Response('boom', { status: 500 });
      const body = JSON.parse(String(init.body));
      return answer(body.rows.map((r: { id: string }) => r.id), body.tiers);
    });
    const partial = await matchWithBoqFlow(lines, { tiers: ['mid'], token: 't', fetchImpl: flaky as unknown as typeof fetch });
    expect(partial.get('mid')!.size).toBe(15);

    const down = vi.fn(async () => new Response('down', { status: 503 }));
    const err = await matchWithBoqFlow(lines, { tiers: ['high'], token: 't', fetchImpl: down as unknown as typeof fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(BoqFlowError);
    expect(err.code).toBe('failed');
  });
});

describe('Value Engineered', () => {
  const furniture = (id: string, description: string): BatchRow => ({ id, description, qty: 2, unit: 'Nos', scope: 'Furniture' });

  it("sorts furniture into BOQ Flow's four Value Engineer categories", () => {
    expect(veCategoryOf('Lounge Armchair, ~880–910 × 810–850 mm')).toBe('softSeating');
    expect(veCategoryOf('Three-Seat Sofa, ~2200 × 900 mm')).toBe('softSeating');
    expect(veCategoryOf('Round Dining Table, Ø 1580 mm')).toBe('desking');
    expect(veCategoryOf('Workstation, ~1400 × 700 mm')).toBe('desking');
    expect(veCategoryOf('Dining Chair, ~450 × 500 mm')).toBe('seating');
    expect(veCategoryOf('Bar Stool')).toBe('seating');
    expect(veCategoryOf('Planter, Ø 600 mm')).toBe('accessories');
    expect(veCategoryOf('Double Bed, ~2000 × 1600 mm')).toBe('beds');
    expect(veCategoryOf('King upholstered divan bed')).toBe('beds');
    expect(veCategoryOf('Day bed lounge')).toBe('softSeating');
    expect(veCategoryOf('Wardrobe, ~890 × 600 mm')).toBeNull();
  });

  it("asks BOQ Flow's Value Engineer by the choice: auto detection, one brand, or a brand per category", () => {
    const sofa = furniture('s', 'Three-Seat Sofa');
    const bed = furniture('b', 'Double Bed');
    const kiosk: BatchRow = { id: 'k', description: 'Retail Kiosk', qty: 1, unit: 'Nos', scope: 'Custom Fabrication' };
    const tiles: BatchRow = { id: 't', description: 'FL-POR-01 Porcelain', qty: 90, unit: 'SQM', scope: 'Fitout' };
    expect(veRequest(sofa, { mode: 'auto' })).toEqual({ path: '/api/ve-match-auto', body: { description: 'Three-Seat Sofa', qty: 2, unit: 'Nos', scope: 'Furniture' }, chosen: false });
    expect(veRequest(sofa, { mode: 'brand', brand: ' Pedrali ' })).toMatchObject({ path: '/api/ve-match', body: { brand: 'Pedrali' }, chosen: true });
    // fit-out and joinery keep BOQ Flow's catalogues whatever brand is chosen
    expect(veRequest(kiosk, { mode: 'brand', brand: 'Pedrali' })).toMatchObject({ path: '/api/ve-match-auto', chosen: false });
    expect(veRequest(tiles, { mode: 'brand', brand: 'Pedrali' }).body).toMatchObject({ scope: 'Fitout' });
    const perCategory = { mode: 'category' as const, categoryBrands: { softSeating: 'B&T Design', desking: '' } };
    expect(veRequest(sofa, perCategory)).toMatchObject({ path: '/api/ve-match', body: { brand: 'B&T Design', category: 'Soft Seating' }, chosen: true });
    expect(veRequest(bed, perCategory).path).toBe('/api/ve-match-auto');
    expect(veRequest(bed, { mode: 'category', categoryBrands: { beds: 'Raha' } })).toMatchObject({
      path: '/api/ve-match',
      body: { brand: 'Raha', category: 'Beds & Bedroom' },
      chosen: true,
    });
    expect(veRequest(furniture('d', 'Dining Table'), perCategory).path).toBe('/api/ve-match-auto');
    // no brand given: auto detection
    expect(veRequest(sofa, { mode: 'brand', brand: '' }).path).toBe('/api/ve-match-auto');
  });

  it('tells how the brand was chosen', () => {
    const sofa = furniture('s', 'Three-Seat Sofa');
    expect(veLane('category-priority-hybrid', false, sofa, 'B&T Design')).toBe('partner');
    expect(veLane('ve-alternative-fallback', false, sofa, 'Arper')).toBe('partner');
    // a model BOQ Flow's AI found for a line that names no brand, and one the line names
    expect(veLane('local-database', false, sofa, 'Arper')).toBe('detected');
    expect(veLane('boq-specified', false, furniture('a', 'Arper Catifa 46 chair'), 'Arper')).toBe('branded');
    expect(veLane('local-database', true, sofa, 'Pedrali')).toBe('chosen');
    expect(veLane('fitout-hybrid-early', false, { id: 't', description: 'FL-POR-01', qty: 1, unit: 'SQM', scope: 'Fitout' }, 'FitOut V2')).toBeUndefined();
    expect(veLane('fabrication-catalog', false, { id: 'k', description: 'Kiosk', qty: 1, unit: 'Nos', scope: 'Custom Fabrication' }, 'Custom Fabrication')).toBeUndefined();
  });

  it("notes a value engineered line's source and keeps the takeoff's rate when no price is listed", () => {
    const armchair = row('std_a', 'furniture', 'Lounge Armchair');
    const ve: BoqFlowLineMatch = { rowId: 'std_a', option: 've', source: 'category-priority-hybrid', lane: 'partner', product: { brand: 'B&T Design', model: 'Alek Lounge #20327557' } };
    expect(applyMatch(armchair, ve, 'OMR')).toMatchObject({
      brand: 'B&T Design',
      model: 'Alek Lounge',
      rate: 190,
      source: "Value engineered by BOQ Flow (BOQ Flow's partner brand for the category); no listed price, the takeoff's rate kept",
    });
    const priced = applyMatch(armchair, { ...ve, lane: 'detected', product: { brand: 'Arper', model: 'Catifa', price: 500, currency: 'EUR' } }, 'OMR');
    expect(priced).toMatchObject({ rate: 215, source: "Value engineered by BOQ Flow (the model BOQ Flow's AI detected); catalogue price (EUR at a fixed rate)" });
    const tiles = row('std_FL', 'fitout', 'FL-POR-01 — Porcelain', { code: 'FL-POR-01', qty: 100, rate: 9 });
    expect(applyMatch(tiles, { rowId: 'std_FL', option: 've', source: 'fitout-hybrid-early', product: { code: 'FL-POR-01', model: 'FL-POR-01', price: 24, currency: 'OMR', priceSource: 'fitout_catalog_3tier' } }, 'OMR')).toMatchObject({
      rate: 24,
      source: "BOQ Flow fit-out catalogue FL-POR-01, value engineered; BOQ Flow's fit-out rate",
    });
  });

  it('sends one line a request, a few at a time, and reports how each brand was chosen', async () => {
    const lines: BatchRow[] = [
      furniture('a', 'Lounge Armchair'),
      furniture('b', 'Double Bed'),
      { id: 'k', description: 'Retail Kiosk', qty: 1, unit: 'Nos', scope: 'Custom Fabrication' },
      furniture('c', 'Coffee Table'),
      furniture('d', 'Dining Chair'),
    ];
    let inFlight = 0;
    let most = 0;
    const calls: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      inFlight++;
      most = Math.max(most, inFlight);
      const body = JSON.parse(String(init.body));
      calls.push({ url, body, headers: init.headers as Record<string, string> });
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      if (body.description === 'Double Bed') return new Response(JSON.stringify({ status: 'no_match' }), { status: 200 });
      if (body.description === 'Dining Chair') return new Response('busy', { status: 500 });
      const source = url.endsWith('/api/ve-match') ? 'local-database' : body.scope === 'Custom Fabrication' ? 'fabrication-catalog' : 'category-priority-hybrid';
      return new Response(JSON.stringify({ status: 'success', source, product: { brand: body.brand || 'B&T Design', model: `For ${body.description}` } }), { status: 200 });
    });
    const progress: number[] = [];
    const out = await valueEngineerWithBoqFlow(lines, { mode: 'category', categoryBrands: { desking: 'NARBUTAS' } }, {
      token: 'tok',
      geminiKey: 'k',
      parallel: 2,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      onProgress: (d) => progress.push(d),
    });
    expect(most).toBeLessThanOrEqual(2);
    expect(calls).toHaveLength(5);
    expect(calls.find((c) => c.body.description === 'Coffee Table')).toMatchObject({ url: 'https://boqv-2.vercel.app/api/ve-match', body: { brand: 'NARBUTAS', category: 'Desking' } });
    expect(calls.every((c) => c.headers.Authorization === 'Bearer tok' && c.headers['x-google-api-key'] === 'k')).toBe(true);
    expect([...out.keys()].sort()).toEqual(['a', 'c', 'k']);
    expect(out.get('a')).toMatchObject({ option: 've', lane: 'partner' });
    expect(out.get('c')).toMatchObject({ lane: 'chosen', product: { brand: 'NARBUTAS' } });
    expect(out.get('k')!.lane).toBeUndefined();
    expect(progress.at(-1)).toBe(5);
  });

  it('stops at a sign-in or daily-limit answer', async () => {
    const lines = Array.from({ length: 12 }, (_, i) => furniture(`r${i}`, 'Sofa'));
    let calls = 0;
    const limited = vi.fn(async () => {
      calls++;
      return new Response(JSON.stringify({ error: 'Daily AI limit reached' }), { status: 429 });
    });
    const err = await valueEngineerWithBoqFlow(lines, { mode: 'auto' }, { token: 't', parallel: 3, fetchImpl: limited as unknown as typeof fetch }).catch((e) => e);
    expect(err).toMatchObject({ code: 'limit', message: 'Daily AI limit reached' });
    expect(calls).toBeLessThanOrEqual(3);
  });
});

describe('netTotal', () => {
  it('adds the lines before VAT', () => {
    expect(netTotal([row('a', 'furniture', 'A', { qty: 3, rate: 10.1 }), row('b', 'furniture', 'B', { qty: 0.5, rate: 3 })])).toBe(31.8);
  });
  it('carries modelGlbUrl and custom aiHeaders across matchWithBoqFlow and furnishProducts', async () => {
    const r = row('bed_1', 'furniture', 'Double Bed', { qty: 1, tagKeys: ['type:ft_bed1'] });
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const hdrs = init.headers as Record<string, string>;
      expect(hdrs['x-ai-provider']).toBe('anthropic');
      expect(hdrs['x-anthropic-api-key']).toBe('sk-ant-test');
      return new Response(JSON.stringify({
        results: {
          bed_1: {
            mid: {
              status: 'success',
              source: 'supabase-hybrid-batch',
              product: {
                brand: 'Raha',
                model: 'Divan Bed Set',
                imageUrl: 'https://cdn.example/bed.jpg',
                modelGlbUrl: 'https://boqv-2.vercel.app/api/models/glb/bed.glb',
                modelGlbDimensionsM: [1.9, 1.0, 2.1],
              },
            },
          },
        },
      }), { status: 200 });
    });
    const byTier = await matchWithBoqFlow(
      [{ id: 'bed_1', description: 'Double Bed', qty: 1, unit: 'Nos', scope: 'Furniture' }],
      { tiers: ['mid'], token: 'tok', aiHeaders: { 'x-ai-provider': 'anthropic', 'x-anthropic-api-key': 'sk-ant-test' }, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    const furnished = furnishProducts([r], byTier.get('mid')!, 'https://design-and-build-v2.vercel.app');
    expect(furnished).toHaveLength(1);
    expect(furnished[0]).toMatchObject({
      modelGlbUrl: 'https://boqv-2.vercel.app/api/models/glb/bed.glb',
      modelGlbDimensionsM: [1.9, 1.0, 2.1],
      typeIds: ['ft_bed1'],
    });
  });
});
