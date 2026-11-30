import { describe, expect, it } from 'vitest';
import type { StandaloneBoqRow } from '../boq/geometric-takeoff';
import { linesWithProducts, placedProduct } from './line-pictures';

const row = (sn: string, model: string, tagKeys: string[], division: StandaloneBoqRow['division'] = 'furniture'): StandaloneBoqRow => ({
  id: sn, sn, code: 'X', division, category: '', brand: 'Contract Specification', model, description: `${model}, ~900 × 800 mm`,
  qty: 1, unit: 'Nos', rate: 100, amount: 100, basis: '', finishes: [{ role: 'Upholstery', code: 'Warm Stone #253', name: 'Fabric', hex: '#B8B2A6' }], tagKeys,
});

const THUMB = 'https://example.supabase.co/storage/v1/object/public/items/system/sofa/thumbnail.png';
const item = (id: string, meta: Record<string, unknown>, asset?: Record<string, unknown>) => ({
  id, type: 'item', position: [0, 0, 0], metadata: { source: 'plan-furniture', shape: 'rect', ...meta }, ...(asset ? { asset } : {}),
});
const product = (id: string, extra: Record<string, unknown> = {}) => ({
  id, brand: 'Vitra', model: 'Grand Repos', description: 'Lounge chair', imageUrl: 'https://cdn.example.com/grand-repos.jpg',
  finishes: [{ role: 'Upholstery', code: 'Cosy 2', name: 'Pebble', hex: '#8a8580' }], ...extra,
});

describe('linesWithProducts', () => {
  it('gives a line the brand, model, finishes and photo of the product placed on its pieces', () => {
    const nodes = {
      a: item('a', { typeId: 'arm', kind: 'seat', subtype: 'armchair', product: product('p1') }, { thumbnail: THUMB }),
      b: item('b', { typeId: 'arm', kind: 'seat', subtype: 'armchair', product: product('p1') }, { thumbnail: THUMB }),
    };
    const out = linesWithProducts(nodes, [row('1.01', 'Lounge Armchair', ['type:arm'])]);
    expect(out.rows[0]).toMatchObject({ brand: 'Vitra', model: 'Grand Repos', description: 'Lounge Armchair, ~900 × 800 mm' });
    expect(out.rows[0].finishes[0]).toEqual({ role: 'Upholstery', code: 'Cosy 2', name: 'Pebble', hex: '#8a8580' });
    expect(out.pictures.get('1.01')?.map((p) => p.kind)).toEqual(['photo', 'model']);
  });

  it('keeps the picture part of a BOQ Flow catalogue card placed on a line', () => {
    const card = 'https://abc.supabase.co/storage/v1/object/public/product-images/fabrication/fab-bnq-03.png';
    const nodes = { a: item('a', { typeId: 'bnq', kind: 'sofa', subtype: 'curved-sofa', product: product('boqflow-std_b', { imageUrl: card }) }) };
    const out = linesWithProducts(nodes, [row('2.01', 'Curved Banquette', ['type:bnq'], 'joinery')]);
    expect(out.pictures.get('2.01')?.[0]).toEqual({ kind: 'reference', url: card, keepTop: 0.65 });
  });

  it('fetches a brand-database product picture through the app first, and says what each line counts', () => {
    const id = '0b7e3f9a-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
    const nodes = {
      a: item('a', { typeId: 'arm', kind: 'seat', subtype: 'armchair', sizeM: [0.9, 0.8], product: product(id) }, { thumbnail: THUMB }),
    };
    const out = linesWithProducts(nodes, [row('1.01', 'Lounge Armchair', ['type:arm'])]);
    expect(out.pictures.get('1.01')).toEqual([
      { kind: 'photo', url: `/api/catalog-image?id=${id}` },
      { kind: 'photo', url: 'https://cdn.example.com/grand-repos.jpg' },
      { kind: 'model', url: THUMB },
    ]);
    expect(out.traits.get('1.01')).toEqual({ kind: 'seat', subtype: 'armchair', shape: 'rect', widthM: 0.9, depthM: 0.8 });
  });

  it('keeps the takeoff line when no product covers half its pieces', () => {
    const pieces = [
      item('a', { product: product('p1') }),
      item('b', { product: product('p2') }),
      item('c', {}),
    ];
    expect(placedProduct(pieces)).toBeNull();
  });

  it('uses the model view for a catalogue piece and the outline for a built one, never a placeholder', () => {
    const nodes = {
      wc: item('wc', { typeId: 'w1', kind: 'sanitary', subtype: 'wc' }, { thumbnail: 'https://example.supabase.co/toilet/thumbnail.png' }),
      kiosk: item(
        'kiosk',
        { typeId: 'k1', kind: 'joinery', subtype: 'retail-kiosk', customModel: true, geometrySpec: { centerM: { x: 5, y: 5 }, outlineM: [{ x: 4, y: 4 }, { x: 6, y: 4 }, { x: 6, y: 6 }] } },
        { thumbnail: 'data:image/svg+xml;base64,AAAA' },
      ),
    };
    const rows = [row('2.01', 'Retail Kiosk', ['type:k1'], 'joinery'), row('3.01', 'MEP-SAN-02 — WC Suites', ['sub:wc'], 'fitout')];
    const out = linesWithProducts(nodes, rows);
    expect(out.pictures.get('3.01')).toEqual([{ kind: 'model', url: 'https://example.supabase.co/toilet/thumbnail.png' }]);
    expect(out.pictures.get('2.01')).toEqual([{ kind: 'outline', outline: [[-1, -1], [1, -1], [1, 1]] }]);
    expect(out.rows.map((r) => r.brand)).toEqual(['Contract Specification', 'Contract Specification']);
  });

  it('draws a round table from above rather than show a square-cornered catalogue table', () => {
    const nodes = {
      t: item('t', { typeId: 'rt', kind: 'table', subtype: 'dining-table', shape: 'round', sizeM: [1.6, 1.6] }, { thumbnail: THUMB }),
      p: item('p', { typeId: 'pl', kind: 'plant', subtype: 'plant', shape: 'round', sizeM: [0.7, 0.7] }, { thumbnail: THUMB }),
    };
    const out = linesWithProducts(nodes, [row('1.07', 'Round Dining Table', ['type:rt']), row('1.17', 'Floor Planter', ['type:pl'])]);
    const table = out.pictures.get('1.07')!;
    expect(table.map((p) => p.kind)).toEqual(['outline', 'model']);
    const ring = (table[0] as { outline: [number, number][] }).outline;
    expect(ring).toHaveLength(48);
    expect(Math.hypot(...ring[0])).toBeCloseTo(0.8);
    // A planter's own model view is the better picture.
    expect(out.pictures.get('1.17')!.map((p) => p.kind)).toEqual(['model']);
  });

  it('has no picture for a line with no pieces in the model', () => {
    const out = linesWithProducts({}, [row('3.02', 'FL-POR-01 — Floor', [], 'fitout')]);
    expect(out.pictures.get('3.02')).toEqual([]);
  });
});
