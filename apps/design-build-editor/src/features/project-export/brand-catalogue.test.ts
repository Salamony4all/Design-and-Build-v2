import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StandaloneBoqRow } from '../boq/geometric-takeoff';
import {
  brandCatalogue,
  resolveCatalogueModels,
  catalogueImageUrl,
  cleanModel,
  fabricationSkuFor,
  isCatalogueId,
  pickProduct,
  productFitsLine,
  type CatalogueProduct,
  type LineTrait,
} from './brand-catalogue';

const row = (sn: string, model: string, division: StandaloneBoqRow['division'] = 'furniture', code = 'X'): StandaloneBoqRow => ({
  id: sn, sn, code, division, category: '', brand: 'Contract Specification', model, description: `${model}, ~900 × 800 mm`,
  qty: 1, unit: 'Nos', rate: 100, amount: 100, basis: '', finishes: [], tagKeys: [],
});
const trait = (subtype: string, shape = 'rect', kind = 'seat'): LineTrait => ({ kind, subtype, shape, widthM: 0.9, depthM: 0.8 });
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const product = (n: number, model: string, extra: Partial<CatalogueProduct> = {}): CatalogueProduct => ({
  product_id: ID(n), brand_name: `Brand ${n}`, model, sub_category: null, main_category: null, description: null,
  image_url: `https://cdn.example.com/${n}.jpg`, verified: false, hybrid_score: 0.5, ...extra,
});

describe('pickProduct', () => {
  it('takes the best product whose own words say it is the item, with a picture', () => {
    const products = [
      product(1, 'Outdoor lounge armchair', { hybrid_score: 0.9 }),
      product(2, 'Task chair', { hybrid_score: 0.8 }),
      product(3, 'Club armchair', { hybrid_score: 0.7, image_url: null }),
      product(4, 'Arcos - Lounge armchair #1462883', { hybrid_score: 0.6 }),
      product(5, 'Bergere', { hybrid_score: 0.5, verified: true }),
      product(6, 'Lounge armchair', { hybrid_score: 0.95, official_url: 'https://www.example.com/p/lounge-armchair-garden-outdoor-teak/' }),
    ];
    expect(pickProduct(products, trait('armchair'), row('1.01', 'Lounge Armchair'))?.product_id).toBe(ID(4));
  });

  it('prefers a round table for a round line and the seat count a sofa line names', () => {
    expect(productFitsLine({model:'Round coffee table', itemShape:'round'}, trait('coffee-table','rect','table'), 'exact')).toBe(false);
    const tables = [product(1, 'Rectangular dining table', { hybrid_score: 0.6 }), product(2, 'Round dining table', { hybrid_score: 0.4 })];
    expect(pickProduct(tables, trait('dining-table', 'round', 'table'), row('1.02', 'Round Dining Table'))?.product_id).toBe(ID(2));
    expect(pickProduct(tables, trait('dining-table', 'rect', 'table'), row('1.02', 'Dining Table'))?.product_id).toBe(ID(1));
    const sofas = [product(1, 'Three seater sofa', { hybrid_score: 0.6 }), product(2, 'Sofa 2 seater', { hybrid_score: 0.4 }), product(3, 'Corner sofa', { hybrid_score: 0.9 })];
    expect(pickProduct(sofas, trait('sofa'), row('1.03', '2-Seat Sofa'))?.product_id).toBe(ID(2));
    expect(pickProduct(sofas, trait('l-sofa'), row('1.04', 'L-Shaped Sofa'))?.product_id).toBe(ID(3));
  });

  it('leaves a line alone when nothing fits or its kind has no search', () => {
    expect(pickProduct([product(1, 'Coffee table')], trait('armchair'), row('1.01', 'Lounge Armchair'))).toBeNull();
    expect(pickProduct([product(1, 'Rug')], trait('rug'), row('1.05', 'Rug'))).toBeNull();
    // A round line takes no square-cornered table, a double bed no bedside locker or bunk bed.
    expect(pickProduct([product(1, 'Dining Table')], trait('dining-table', 'round', 'table'), row('1.02', 'Round Dining Table'))).toBeNull();
    const beds = [product(1, 'HD601 - Bed Side Locker', { sub_category: 'cabinets' }), product(2, 'HD513 - Strip Bunk Bed', { sub_category: 'Beds' })];
    expect(pickProduct(beds, trait('double-bed', 'rect', 'bed'), row('1.06', 'Double Bed'))).toBeNull();
  });

  it('reads the catalogue description lead, skips L-shaped pieces for straight lines and puts AI-suggested entries last', () => {
    const oell = product(1, 'Oell – H 58 cm #20765197', { sub_category: 'Tables', description: 'Side tables. Round side table with a central base' });
    expect(pickProduct([product(2, 'Round Table', { sub_category: 'Coffee Tables' }), oell], trait('side-table', 'round', 'table'), row('1.07', 'Round Side Table'))?.product_id).toBe(ID(1));
    const desks = [product(1, 'HD303B - L-Shape Table', { sub_category: 'Single Desks', hybrid_score: 0.7 }), product(2, 'OPTIMA', { sub_category: 'Single Desks', hybrid_score: 0.6 })];
    expect(pickProduct(desks, trait('desk', 'rect', 'desk'), row('1.08', 'Desk'))?.product_id).toBe(ID(2));
    expect(pickProduct(desks, trait('desk', 'l-shape', 'desk'), row('1.08', 'L-Shaped Desk'))?.product_id).toBe(ID(1));
    const tables = [product(1, 'AMARA Dining Table', { description: 'AMARA Dining Table (AI Suggested)', hybrid_score: 1 }), product(2, 'Dining Table - 2', { hybrid_score: 0.9 })];
    expect(pickProduct(tables, trait('dining-table', 'rect', 'table'), row('1.02', 'Dining Table'))?.product_id).toBe(ID(2));
  });
});

describe('productFitsLine', () => {
  it('keeps a BOQ Flow match only when it is the line item', () => {
    expect(productFitsLine({ model: 'Bonita Outdoor Coffee Table', category: 'Coffee Tables' }, trait('bedside-table', 'rect', 'table'))).toBe(false);
    expect(productFitsLine({ model: 'School Desk 01' }, trait('single-bed', 'rect', 'bed'))).toBe(false);
    expect(productFitsLine({ model: 'Two seats sofa', category: 'Sofas', productUrl: 'https://www.emu.it/en/p/two-seats-sofa-garden-outside-steel-athena-3417/' }, trait('sofa'))).toBe(false);
    expect(productFitsLine({ model: 'Fe2 H160 L80 Wardrobe Cabinet #1199739', category: 'Storage And Shelves' }, trait('wardrobe', 'rect', 'storage'))).toBe(true);
    expect(productFitsLine({ model: 'To Coffee Round Coffee Table', category: 'Coffee Tables' }, trait('coffee-table', 'round', 'table'))).toBe(true);
    expect(productFitsLine({ model: 'Anything' }, trait('kiosk', 'rect', 'joinery'))).toBe(true);
    expect(productFitsLine({ model: 'Anything' }, undefined)).toBe(true);
  });

  it("takes a lounge chair or stool for seating drawn as a circle (the drawing's symbol), but a round table only for a round one", () => {
    // BOQ Flow's Value Engineer gives soft seating its partner brand first (B&T Design)
    const alek = { model: 'Alek Lounge #20327557', category: 'Lounges', description: "Armchairs. One of the nature's strongest textures, wood comes to light as a brand new design. Alek armchair series offer a simple naturalness with its oval-shaped" };
    expect(productFitsLine(alek, trait('armchair', 'round'))).toBe(true);
    expect(productFitsLine({ model: 'Babila Bar Stool', category: 'Stools' }, trait('stool', 'circle'))).toBe(true);
    // still the item: a table is no lounge chair, however round
    expect(productFitsLine({ model: 'Round Coffee Table', category: 'Coffee Tables' }, trait('armchair', 'round'))).toBe(false);
    expect(productFitsLine({ model: 'Dining Table', category: 'Tables', description: 'Dining tables. Rectangular top' }, trait('dining-table', 'round', 'table'))).toBe(false);
  });

  it('prefers a rounded lounge chair for one drawn round, and takes another when none is', () => {
    const lamy = product(1, 'Lamy Lounge - Wood Swivel #20327633', { sub_category: 'Lounges', description: "Armchairs. Lamy, one of B&T Design's best selling lounge chairs", hybrid_score: 0.7 });
    const kav = product(2, 'Kav #20276835', { sub_category: 'Lounges', description: "Armchairs. Kav is one of B&T Design's early and iconic lounge designs. With its generous circular seat", hybrid_score: 0.6 });
    expect(pickProduct([lamy, kav], trait('armchair', 'round'), row('1.04', 'Lounge Armchair'))?.product_id).toBe(ID(2));
    expect(pickProduct([lamy], trait('armchair', 'round'), row('1.04', 'Lounge Armchair'))?.product_id).toBe(ID(1));
    // drawn square, no preference: the better search match
    expect(pickProduct([lamy, kav], trait('armchair'), row('1.05', 'Lounge Armchair'))?.product_id).toBe(ID(1));
  });
});

describe("pickProduct with BOQ Flow's item tags", () => {
  it('takes a product tagged as the item on its tag, and never one tagged as another item', () => {
    const zaza = product(1, 'Zaza Chair', { sub_category: 'Executive Chairs', item_type: 'task-chair', hybrid_score: 0.6 });
    const lounge = product(2, 'Lamy Swivel Office chair', { item_type: 'armchair', hybrid_score: 0.9 });
    expect(pickProduct([lounge, zaza], trait('task-chair'), row('1.01', 'Task Chair'))?.product_id).toBe(ID(1));
    // a side chair is a dining chair; an untagged product still answers by its own words
    const side = product(3, 'Daisy Sled', { sub_category: 'Chairs', description: 'Chairs. Daisy is an ideal chair.', item_type: 'chair' });
    expect(pickProduct([side], trait('dining-chair'), row('1.02', 'Dining Chair'))?.product_id).toBe(ID(3));
    expect(pickProduct([product(4, 'Dining chair Amore', { sub_category: 'Chairs' })], trait('dining-chair'), row('1.03', 'Dining Chair'))?.product_id).toBe(ID(4));
  });
});

describe("productFitsLine with BOQ Flow's item tags", () => {
  it("trusts BOQ Flow's match to the drawn item and checks only the shape", () => {
    // "Executive Chairs" names no task chair word, but BOQ Flow tagged it a task chair and matched it to the item
    const zaza = { model: 'Zaza Chair', category: 'Executive Chairs' };
    expect(productFitsLine(zaza, trait('task-chair'))).toBe(false);
    expect(productFitsLine(zaza, trait('task-chair'), 'exact')).toBe(true);
    expect(productFitsLine(zaza, trait('task-chair'), 'near')).toBe(true);
    // a round meeting table still takes a round product: by its words or the catalogue's shape tag
    const air = { model: 'Air Meeting Tables #20264034', category: 'Meeting Tables' };
    expect(productFitsLine(air, trait('meeting-table', 'round', 'table'), 'exact')).toBe(false);
    expect(productFitsLine({ ...air, itemShape: 'round' }, trait('meeting-table', 'round', 'table'), 'exact')).toBe(true);
    // a straight desk takes no L-shaped one
    expect(productFitsLine({ model: 'Pyramid Desk', itemShape: 'l' }, trait('desk', 'rect', 'table'), 'exact')).toBe(false);
    expect(productFitsLine({ model: 'Pyramid Desk', itemShape: 'l' }, trait('desk', 'l-shape', 'table'), 'exact')).toBe(true);
    // still never a garden piece for these interiors
    const garden = { model: 'Two seats sofa', category: 'Sofas', productUrl: 'https://www.emu.it/en/p/two-seats-sofa-garden-outside-steel-athena-3417/' };
    expect(productFitsLine(garden, trait('sofa'), 'exact')).toBe(false);
  });
});

describe('catalogue helpers', () => {
  it('cleans catalogue model names', () => {
    expect(cleanModel('Arcos - Lounge armchair #1462883')).toBe('Arcos Lounge armchair');
    expect(cleanModel('Oell -– H 58 cm #20765197')).toBe('Oell H 58 cm');
    expect(cleanModel('Dizzie tabletop in HPL laminate | Dining table')).toBe('Dizzie tabletop in HPL laminate');
    expect(cleanModel('  Grand  Repos ')).toBe('Grand Repos');
  });

  it('finds the fabrication entry for a built piece by kind and shape', () => {
    expect(fabricationSkuFor(trait('curved-sofa'))).toBe('FAB-BNQ-03');
    expect(fabricationSkuFor(trait('banquette', 'l-shape'))).toBe('FAB-BNQ-02');
    expect(fabricationSkuFor(trait('banquette'))).toBe('FAB-BNQ-01');
    expect(fabricationSkuFor(trait('reception-counter', 'curved', 'counter'))).toBe('FAB-REC-01');
    expect(fabricationSkuFor(trait('slat-screen', 'rect', 'screen'))).toBe('FAB-FTR-01');
    expect(fabricationSkuFor({ kind: 'storage', shape: 'rect', widthM: 2, depthM: 0.5 })).toBe('FAB-JNY-01');
    expect(fabricationSkuFor(trait('single-bed', 'rect', 'bed'))).toBeNull();
  });

  it('names brand-database pictures by product id', () => {
    expect(isCatalogueId(ID(7))).toBe(true);
    expect(isCatalogueId('p1')).toBe(false);
    expect(catalogueImageUrl(ID(7))).toBe(`/api/catalog-image?id=${ID(7)}`);
  });
});

describe('brandCatalogue', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('uses the selected catalogue product model and never inherits dimensions from the proxy', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://db.example.co/');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'public-key');
    const proxy = 'https://boq.example/api/models/glb/chair.glb';
    const exact = 'https://brand.example/task-chair.glb';
    const mock = vi.fn(async () => new Response(JSON.stringify([
      { id:ID(1), model_glb_url:exact },
      { id:ID(2), model_glb_url:proxy },
      { id:ID(3), model_glb_url:'https://other.example/ignore.glb' },
    ])));
    vi.stubGlobal('fetch',mock);
    const products = [1,2,3].map(n => ({product:{
      productId:ID(n),modelGlbUrl:n===3 ? exact : proxy,modelGlbDimensionsM:[1,2,3] as [number,number,number],
    }}));
    await resolveCatalogueModels(new Map(products.map((m,i)=>[String(i),m])));
    expect(mock).toHaveBeenCalledTimes(1);
    expect(products[0].product.modelGlbUrl).toBe(exact);
    expect(products[0].product.modelGlbDimensionsM).toBeUndefined();
    expect(products[1].product.modelGlbUrl).toBe(proxy);
    expect(products[2].product.modelGlbUrl).toBe(exact);
  });

  it('reads nothing without the Supabase settings', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const out = await brandCatalogue([row('1.01', 'Lounge Armchair')], new Map([['1.01', trait('armchair')]]));
    expect(out.size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('pictures fit-out by code, joinery by kind and furniture by a matching brand product', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://db.example.co/');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'public-key');
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(url);
        expect((init?.headers as Record<string, string>).apikey).toBe('public-key');
        const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
        if (url.includes('/rest/v1/fitout_catalog')) {
          expect(decodeURIComponent(url)).toContain('code=in.("FL-POR-01","MEP-SAN-02")');
          return json([{ code: 'FL-POR-01', name: 'Porcelain floor tiles', image_url: 'https://db.example.co/storage/v1/object/public/product-images/fitout-v2/fl-por-01.png' }]);
        }
        if (url.includes('/rest/v1/fabrication_catalog')) {
          return json([{ sku_code: 'FAB-BNQ-03', name: 'Curved banquette', image_url: 'https://db.example.co/storage/v1/object/public/product-images/fabrication/fab-bnq-03.png', active: true }]);
        }
        if (url.endsWith('/rest/v1/rpc/match_products_hybrid')) {
          const q = JSON.parse(String(init?.body)).query_text;
          if (q === 'lounge armchair') return json([product(4, 'Arcos - Lounge armchair #1462883', { brand_name: 'Arper' })]);
          return json([]);
        }
        return new Response('not found', { status: 404 });
      }),
    );
    const rows = [
      row('1.01', 'Lounge Armchair'),
      row('1.02', 'Coffee Table'),
      row('1.03', 'Lounge Armchair'),
      row('2.01', 'Curved Banquette', 'joinery'),
      row('3.01', 'Porcelain Floor Tiling', 'fitout', 'FL-POR-01'),
      row('3.02', 'Water Closet', 'fitout', 'MEP-SAN-02'),
    ];
    const traits = new Map<string, LineTrait>([
      ['1.01', trait('armchair')],
      ['1.02', trait('coffee-table', 'rect', 'table')],
      ['1.03', trait('armchair')],
      ['2.01', trait('curved-sofa')],
    ]);
    const out = await brandCatalogue(rows, traits, new Set(['1.03']));
    expect(out.get('1.01')).toMatchObject({ kind: 'product', brand: 'Arper', model: 'Arcos Lounge armchair', productId: ID(4) });
    expect(out.has('1.02')).toBe(false);
    expect(out.has('1.03')).toBe(false);
    expect(out.get('2.01')).toMatchObject({ kind: 'reference', url: expect.stringContaining('/fabrication/fab-bnq-03.png') });
    expect(out.get('3.01')).toMatchObject({ kind: 'reference', note: expect.stringContaining('FL-POR-01') });
    expect(out.has('3.02')).toBe(false);
    expect(calls.every((u) => u.startsWith('https://db.example.co/rest/v1/'))).toBe(true);
  });
});
