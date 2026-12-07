import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COMMERCIAL_GLB_BY_SLUG,
  COMMERCIAL_GLB_MODELS,
  LEGACY_POLYHAVEN_UPGRADE_MAP,
  planCommercialModularBays,
  resolveCommercialAssetUrl,
  resolveCommercialEntryFromGlbUrl,
  resolveCommercialGlbAsset,
} from './commercial-glb-catalog';

const PUBLIC_DIR = path.resolve(__dirname, '../../../public');
const UNSUPPORTED_EXTS = new Set(['KHR_texture_basisu', 'KHR_materials_pbrSpecularGlossiness']);

describe('commercial-glb-catalog manifest & asset pack integrity', () => {
  it('ships all 88 verified commercial models on disk as valid GLB 2.0 files with Pascal-compatible extensions', () => {
    expect(COMMERCIAL_GLB_MODELS.length).toBe(88);
    expect(COMMERCIAL_GLB_BY_SLUG.size).toBe(88);

    const groups = new Set<string>();
    for (const entry of COMMERCIAL_GLB_MODELS) {
      groups.add(entry.priorityGroup);

      const glbPath = path.join(PUBLIC_DIR, entry.src.replace(/^\/+/, ''));
      const thumbPath = path.join(PUBLIC_DIR, entry.thumbnail.replace(/^\/+/, ''));
      expect(fs.existsSync(glbPath), `missing GLB on disk for ${entry.slug}`).toBe(true);
      expect(fs.existsSync(thumbPath), `missing thumbnail on disk for ${entry.slug}`).toBe(true);

      const buf = fs.readFileSync(glbPath);
      expect(buf.readUInt32LE(0), `bad GLB magic for ${entry.slug}`).toBe(0x46546c67);
      expect(buf.readUInt32LE(4), `bad GLB version for ${entry.slug}`).toBe(2);
      expect(buf.readUInt32LE(8), `bad GLB length for ${entry.slug}`).toBe(buf.length);
      expect(buf.readUInt32LE(16), `bad JSON chunk type for ${entry.slug}`).toBe(0x4e4f534a);

      const jsonLen = buf.readUInt32LE(12);
      const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8').trim()) as {
        extensionsUsed?: string[];
        extensionsRequired?: string[];
      };
      const used = [...(gltf.extensionsUsed ?? []), ...(gltf.extensionsRequired ?? [])];
      for (const ext of used) {
        expect(UNSUPPORTED_EXTS.has(ext), `${entry.slug} uses unsupported extension ${ext}`).toBe(false);
      }

      const [w, h, d] = entry.dimensionsM;
      expect(w).toBeGreaterThan(0.01);
      expect(h).toBeGreaterThan(0.01);
      expect(d).toBeGreaterThan(0.01);
      expect(Math.max(w, h, d)).toBeLessThan(5.0);
    }

    expect([...groups].sort()).toEqual(['P1-office', 'P2-hotel', 'P3-kitchen', 'P4-custom-statement']);
  });

  it('maps every legacy Poly Haven upgrade target to an existing commercial slug', () => {
    for (const [legacyId, targetSlug] of Object.entries(LEGACY_POLYHAVEN_UPGRADE_MAP)) {
      expect(COMMERCIAL_GLB_BY_SLUG.has(targetSlug), `${legacyId} -> ${targetSlug} missing`).toBe(true);
    }
  });
});

describe('resolveCommercialGlbAsset across the 4 priority groups', () => {
  const origin = 'https://editor.example.test';

  it('P1: resolves designer office workstations, task/conference/executive chairs, meeting tables & workspace lounges', () => {
    const taskChair = resolveCommercialGlbAsset(
      { kind: 'seat', subtype: 'task-chair', shape: 'rect', widthM: 0.65, depthM: 0.62, heightM: 0.99, angle: 0, room: 'Open Office' },
      { id: 'p1', brand: 'Herman Miller', model: 'Sayl', description: 'Ergonomic mesh swivel task chair', qty: 12 },
      origin,
    );
    expect(taskChair?.slug).toBe('task-chair-mesh');
    expect(taskChair?.asset.src).toBe('https://editor.example.test/items/commercial/task-chair-mesh/model.glb');

    const confChair = resolveCommercialGlbAsset(
      { kind: 'seat', subtype: 'task-chair', shape: 'rect', widthM: 0.6, depthM: 0.6, heightM: 0.9, angle: 0, room: 'Boardroom' },
      { id: 'p2', brand: 'Vitra', model: 'EA 117', description: 'Ribbed conference meeting swivel chair', qty: 8 },
      origin,
    );
    expect(confChair?.slug).toBe('conference-chair-ribbed');

    const execChair = resolveCommercialGlbAsset(
      { kind: 'seat', subtype: 'task-chair', shape: 'rect', widthM: 0.68, depthM: 0.68, heightM: 1.12, angle: 0, room: 'CEO Office' },
      { id: 'p3', brand: 'Sedus', model: 'Director', description: 'Executive high-back black leather chair', qty: 1 },
      origin,
    );
    expect(execChair?.slug).toBe('executive-chair-leather');

    const sitStand = resolveCommercialGlbAsset(
      { kind: 'desk', subtype: 'workstation', shape: 'rect', widthM: 1.4, depthM: 0.7, heightM: 0.75, angle: 0, room: 'Open Office' },
      { id: 'p4', brand: 'Narbutas', model: 'Motion', description: 'Height-adjustable sit-stand workstation desk', qty: 4 },
      origin,
    );
    expect(sitStand?.slug).toBe('workstation-sitstand');

    const lDesk = resolveCommercialGlbAsset(
      { kind: 'desk', subtype: 'l-desk', shape: 'l-shape', widthM: 1.6, depthM: 1.4, heightM: 0.75, angle: 0, room: 'Executive Office' },
      { id: 'p5', brand: 'Frezza', model: 'Pop', description: 'Executive L-shaped desk with return cabinet', qty: 1 },
      origin,
    );
    expect(lDesk?.slug).toBe('l-desk-executive-return');

    const roundMeet = resolveCommercialGlbAsset(
      { kind: 'table', subtype: 'meeting-table', shape: 'round', widthM: 1.2, depthM: 1.2, heightM: 0.75, angle: 0, room: 'Huddle Room' },
      undefined,
      origin,
    );
    expect(roundMeet?.slug).toBe('meeting-table-round');

    const longBoardroom = resolveCommercialGlbAsset(
      { kind: 'table', subtype: 'meeting-table', shape: 'rect', widthM: 2.6, depthM: 1.1, heightM: 0.75, angle: 0, room: 'Boardroom' },
      undefined,
      origin,
    );
    expect(longBoardroom?.slug).toBe('meeting-table-rect-long');

    const lSofa = resolveCommercialGlbAsset(
      { kind: 'sofa', subtype: 'l-sofa', shape: 'l-shape', widthM: 2.5, depthM: 2.4, heightM: 0.85, angle: 0, room: 'Office Lounge' },
      undefined,
      origin,
    );
    expect(lSofa?.slug).toBe('l-sofa-sectional-corner');

    const uSofa = resolveCommercialGlbAsset(
      { kind: 'sofa', subtype: 'l-sofa', shape: 'u-shape', widthM: 3.1, depthM: 2.4, heightM: 0.85, angle: 0, label: 'U-shape lounge sectional' },
      undefined,
      origin,
    );
    expect(uSofa?.slug).toBe('u-sofa-lounge');

    const pedestal = resolveCommercialGlbAsset(
      { kind: 'storage', subtype: 'pedestal', shape: 'rect', widthM: 0.42, depthM: 0.45, heightM: 0.58, angle: 0, room: 'Office' },
      undefined,
      origin,
    );
    expect(pedestal?.slug).toBe('pedestal-mobile-rolling');

    const shelving = resolveCommercialGlbAsset(
      { kind: 'storage', subtype: 'shelving', shape: 'rect', widthM: 0.85, depthM: 0.42, heightM: 2.0, angle: 0, room: 'Office' },
      undefined,
      origin,
    );
    expect(shelving?.slug).toBe('shelving-steel-oak');
  });

  it('P2: resolves 5-star hotel beds, casegoods, hospitality chairs, stools, mirrors & lamps', () => {
    const kingBed = resolveCommercialGlbAsset(
      { kind: 'bed', subtype: 'double-bed', shape: 'rect', widthM: 2.1, depthM: 2.35, heightM: 1.4, angle: 0, room: 'King Hotel Suite' },
      { id: 'h1', brand: 'Raha', model: 'Cloud Nine King', description: '5-star luxury tufted king hotel bed', qty: 1 },
      origin,
    );
    expect(kingBed?.slug).toBe('hotel-bed-king-tufted');

    const brassKing = resolveCommercialGlbAsset(
      { kind: 'bed', subtype: 'double-bed', shape: 'rect', widthM: 2.1, depthM: 2.3, heightM: 1.4, angle: 0, room: 'Presidential Suite' },
      { id: 'h2', brand: 'Minotti', model: 'Suite King', description: 'King bed with brass gold trim headboard', qty: 1 },
      origin,
    );
    expect(brassKing?.slug).toBe('hotel-bed-king-brass');

    const queenBed = resolveCommercialGlbAsset(
      { kind: 'bed', subtype: 'double-bed', shape: 'rect', widthM: 1.7, depthM: 2.15, heightM: 1.15, angle: 0, room: 'Guest Room' },
      { id: 'h3', brand: 'Home Centre', model: 'Queen Bed', description: 'Upholstered queen hotel bed', qty: 1 },
      origin,
    );
    expect(queenBed?.slug).toBe('hotel-bed-queen-tufted');

    const twinBed = resolveCommercialGlbAsset(
      { kind: 'bed', subtype: 'single-bed', shape: 'rect', widthM: 1.0, depthM: 2.1, heightM: 0.95, angle: 0, room: 'Twin Room' },
      undefined,
      origin,
    );
    expect(twinBed?.slug).toBe('hotel-bed-single-oak');

    const nightstand = resolveCommercialGlbAsset(
      { kind: 'side-table', subtype: 'bedside-table', shape: 'rect', widthM: 0.55, depthM: 0.44, heightM: 0.58, angle: 0, room: 'Hotel Suite' },
      undefined,
      origin,
    );
    expect(nightstand?.slug).toBe('hotel-nightstand-walnut');

    const wardrobe = resolveCommercialGlbAsset(
      { kind: 'storage', subtype: 'wardrobe', shape: 'rect', widthM: 1.9, depthM: 0.62, heightM: 2.05, angle: 0, room: 'Hotel Suite' },
      { id: 'h4', brand: 'Poliform', model: 'Senzafine', description: 'Sliding mirrored hotel wardrobe', qty: 1 },
      origin,
    );
    expect(wardrobe?.slug).toBe('hotel-wardrobe-mirrored');

    const counterStool = resolveCommercialGlbAsset(
      { kind: 'seat', subtype: 'stool', shape: 'rect', widthM: 0.52, depthM: 0.52, heightM: 0.92, angle: 0, label: 'Counter stool' },
      undefined,
      origin,
    );
    expect(counterStool?.slug).toBe('hotel-counter-stool-grey');

    const barStool = resolveCommercialGlbAsset(
      { kind: 'seat', subtype: 'stool', shape: 'rect', widthM: 0.55, depthM: 0.55, heightM: 1.02, angle: 0, label: 'Bar stool' },
      undefined,
      origin,
    );
    expect(barStool?.slug).toBe('hotel-bar-stool-charcoal');

    const floorLamp = resolveCommercialGlbAsset(
      { kind: 'equipment', subtype: 'lamp', shape: 'round', widthM: 0.4, depthM: 0.4, heightM: 1.65, angle: 0, label: 'Brass floor lamp' },
      undefined,
      origin,
    );
    expect(floorLamp?.slug).toBe('hotel-floor-lamp-brass');

    const tableLamp = resolveCommercialGlbAsset(
      { kind: 'equipment', subtype: 'lamp', shape: 'round', widthM: 0.35, depthM: 0.35, heightM: 0.55, angle: 0, label: 'Bedside table lamp' },
      undefined,
      origin,
    );
    expect(tableLamp?.slug).toBe('hotel-table-lamp-white');
  });

  it('P3: resolves branded kitchen cabinets (fluted & handleless), double sink, and pro cooking range', () => {
    const handleless = resolveCommercialGlbAsset(
      { kind: 'joinery', subtype: 'kitchen-counter', shape: 'rect', widthM: 1.65, depthM: 0.6, heightM: 0.85, angle: 0, room: 'Kitchen' },
      { id: 'k1', brand: 'Nolte', model: 'MatrixArt', description: 'Handleless matte lacquer kitchen cabinet', qty: 1 },
      origin,
    );
    expect(handleless?.slug).toBe('kitchen-cabinet-handleless');

    const fluted = resolveCommercialGlbAsset(
      { kind: 'joinery', subtype: 'kitchen-counter', shape: 'rect', widthM: 1.25, depthM: 0.6, heightM: 0.85, angle: 0, room: 'Kitchen' },
      { id: 'k2', brand: 'Poliform', model: 'Artex', description: 'Fluted oak branded kitchen base cabinet', qty: 1 },
      origin,
    );
    expect(fluted?.slug).toBe('kitchen-cabinet-fluted-1200');

    const sink = resolveCommercialGlbAsset(
      { kind: 'equipment', subtype: 'sink-unit', shape: 'rect', widthM: 0.84, depthM: 0.6, heightM: 0.85, angle: 0, room: 'Kitchen' },
      undefined,
      origin,
    );
    expect(sink?.slug).toBe('kitchen-sink-double');

    const range = resolveCommercialGlbAsset(
      { kind: 'equipment', subtype: 'cooking-range', shape: 'rect', widthM: 0.75, depthM: 0.65, heightM: 0.92, angle: 0, room: 'Kitchen' },
      undefined,
      origin,
    );
    expect(range?.slug).toBe('kitchen-range-pro');
  });

  it('P4: resolves L-corner banquettes, statement seating/lighting/art while preserving bespoke geometry for curved/custom joinery', () => {
    const cornerBanquette = resolveCommercialGlbAsset(
      { kind: 'sofa', subtype: 'banquette', shape: 'l-shape', widthM: 2.0, depthM: 1.55, heightM: 0.9, angle: 0, room: 'Cafe' },
      undefined,
      origin,
    );
    expect(cornerBanquette?.slug).toBe('banquette-corner-l');

    const straightBanquette = resolveCommercialGlbAsset(
      { kind: 'sofa', subtype: 'banquette', shape: 'rect', widthM: 3.4, depthM: 0.65, heightM: 0.95, angle: 0, room: 'Restaurant' },
      undefined,
      origin,
    );
    expect(straightBanquette).toBeNull();

    const emeraldStatement = resolveCommercialGlbAsset(
      { kind: 'seat', subtype: 'armchair', shape: 'rect', widthM: 0.7, depthM: 0.75, heightM: 0.8, angle: 0, room: 'Lobby', label: 'Emerald velvet lounge armchair' },
      undefined,
      origin,
    );
    expect(emeraldStatement?.slug).toBe('statement-lounge-emerald');

    const chandelier = resolveCommercialGlbAsset(
      { kind: 'equipment', subtype: 'lamp', shape: 'rect', widthM: 0.9, depthM: 0.35, heightM: 0.85, angle: 0, room: 'Lobby', label: 'Linear pendant chandelier' },
      undefined,
      origin,
    );
    expect(chandelier?.slug).toBe('statement-chandelier-linear');

    const art = resolveCommercialGlbAsset(
      { kind: 'screen', subtype: 'wall-art', shape: 'rect', widthM: 1.1, depthM: 0.05, heightM: 1.1, angle: 0, room: 'Lobby' },
      undefined,
      origin,
    );
    expect(art?.slug).toMatch(/^statement-wall-art-/);

    // Bespoke CAD pieces & sanitary stay null so custom geometry / Pascal catalog handles them
    expect(resolveCommercialGlbAsset({ kind: 'sofa', subtype: 'curved-sofa', shape: 'curved', widthM: 3.2, depthM: 1.5, angle: 0 })).toBeNull();
    expect(resolveCommercialGlbAsset({ kind: 'joinery', subtype: 'reception-counter', shape: 'rect', widthM: 3.6, depthM: 0.85, angle: 0 })).toBeNull();
    expect(resolveCommercialGlbAsset({ kind: 'joinery', subtype: 'island', shape: 'rect', widthM: 2.8, depthM: 1.1, angle: 0 })).toBeNull();
    expect(resolveCommercialGlbAsset({ kind: 'sanitary', subtype: 'wc', shape: 'rect', widthM: 0.45, depthM: 0.7, angle: 0 })).toBeNull();

    // Miscellaneous office equipment, IT/AV & pantry appliances now resolve to dedicated commercial GLBs
    expect(resolveCommercialGlbAsset({ kind: 'equipment', subtype: 'printer', shape: 'rect', widthM: 0.6, depthM: 0.5, angle: 0, room: 'Printer Area-1' }, undefined, origin)?.slug).toBe('office-printer-mfp');
    const wallTv = resolveCommercialGlbAsset({ kind: 'screen', subtype: 'screen', shape: 'rect', widthM: 1.45, depthM: 0.1, angle: 0, label: 'TV 65"', room: 'Meeting Room' }, undefined, origin);
    expect(wallTv?.slug).toBe('tv-display-65');
    expect(wallTv?.asset.offset?.[1]).toBe(1.15);

    // Generic office privacy screens & unlabeled equipment stay custom geometry (no stray floor TVs or microwaves)
    expect(resolveCommercialGlbAsset({ kind: 'screen', subtype: 'screen', shape: 'rect', widthM: 1.5, depthM: 0.08, angle: 0, room: 'Open Office' }, undefined, origin)).toBeNull();
    expect(resolveCommercialGlbAsset({ kind: 'equipment', subtype: 'equipment', shape: 'rect', widthM: 0.6, depthM: 0.5, angle: 0, room: 'Lobby' }, undefined, origin)).toBeNull();

    // Room-context overrides: normalized MuPDF room tokens (`office`, `meeting`) + full plan room names
    expect(resolveCommercialGlbAsset({ kind: 'sofa', subtype: 'sofa', shape: 'rect', widthM: 1.2, depthM: 0.6, angle: 0, room: 'PRINTER AREA-2' }, undefined, origin)?.slug).toBe('office-printer-mfp');
    expect(resolveCommercialGlbAsset({ kind: 'seat', subtype: 'armchair', shape: 'rect', widthM: 0.65, depthM: 0.65, angle: 0, room: 'MEETING ROOM-1' }, undefined, origin)?.slug).toBe('conference-chair-ribbed');
    expect(resolveCommercialGlbAsset({ kind: 'seat', subtype: 'dining-chair', shape: 'rect', widthM: 0.81, depthM: 0.76, heightM: 0.45, angle: 0, room: 'meeting' }, undefined, origin)?.slug).toBe('conference-chair-ribbed');
    expect(resolveCommercialGlbAsset({ kind: 'seat', subtype: 'armchair', shape: 'rect', widthM: 0.65, depthM: 0.65, angle: 0, room: 'OPEN OFFICE CUBICLES-1' }, undefined, origin)?.slug).toBe('task-chair-mesh');
    const officeTaskChair = resolveCommercialGlbAsset({ kind: 'seat', subtype: 'armchair', shape: 'rect', widthM: 0.74, depthM: 0.68, heightM: 0.45, angle: 0, room: 'office' }, undefined, origin);
    expect(officeTaskChair?.slug).toBe('task-chair-mesh');
    expect(officeTaskChair?.asset.scale?.[1]).toBeGreaterThanOrEqual(1.0); // never squashed to seat height 0.45m

    // Square corner cubicle (1.64x1.64m) uses l-desk-corner-oak; 3.22x1.64m L/free cluster tiles into workstation bays
    expect(resolveCommercialGlbAsset({ kind: 'desk', subtype: 'workstation', shape: 'free', widthM: 1.64, depthM: 1.64, heightM: 0.75, angle: 0, room: 'office', label: '11' }, undefined, origin)?.slug).toBe('l-desk-corner-oak');
    const cubicleBays = planCommercialModularBays(
      { kind: 'desk', subtype: 'workstation', shape: 'l-shape', widthM: 3.22, depthM: 1.64, heightM: 0.75, angle: 0, centerM: { x: 8, y: 4 }, room: 'office', label: '19' },
      undefined,
      origin,
    );
    expect(cubicleBays?.length).toBe(4);
    expect(cubicleBays?.[0]?.match.slug).toBe('workstation-bay-oak');

    // Desktop PC set on workstation desk & TV SCREEN viewing-angle cone keep native dimensions & elevation
    const deskPc = resolveCommercialGlbAsset({ kind: 'equipment', subtype: 'equipment', shape: 'free', widthM: 0.78, depthM: 0.40, heightM: 0.42, angle: 0, room: 'office', label: 'Desktop monitor & keyboard' }, undefined, origin);
    expect(deskPc?.slug).toBe('desktop-pc-set');
    expect(deskPc?.asset.offset?.[1]).toBe(0.75);
    expect(deskPc?.asset.scale).toEqual([1, 1, 1]);

    const tvCone = resolveCommercialGlbAsset({ kind: 'equipment', subtype: 'equipment', shape: 'curved', widthM: 1.92, depthM: 1.32, heightM: 1.2, angle: 0, room: 'office', label: 'TV SCREEN' }, undefined, origin);
    expect(tvCone?.slug).toBe('tv-display-65');
    expect(tvCone?.asset.offset?.[1]).toBe(1.15);
    expect(tvCone?.asset.scale).toEqual([1, 1, 1]);

    expect(resolveCommercialGlbAsset({ kind: 'storage', subtype: 'cabinet', shape: 'rect', widthM: 0.8, depthM: 0.8, angle: 0, room: 'LAN ROOM' }, undefined, origin)?.slug).toBe('server-rack-lan');
    expect(resolveCommercialGlbAsset({ kind: 'storage', subtype: 'cabinet', shape: 'rect', widthM: 1.4, depthM: 0.5, angle: 0, room: 'DOCUMENT ROOM' }, undefined, origin)?.slug).toBe('storage-rack-archive');

    expect(resolveCommercialGlbAsset({ kind: 'equipment', subtype: 'server-rack', shape: 'rect', widthM: 0.8, depthM: 0.8, angle: 0, room: 'LAN Room' }, undefined, origin)?.slug).toBe('server-rack-lan');
    expect(resolveCommercialGlbAsset({ kind: 'equipment', subtype: 'refrigeration', shape: 'rect', widthM: 0.75, depthM: 0.8, angle: 0, room: 'Pantry' }, undefined, origin)?.slug).toBe('fridge-stainless-pantry');
    expect(resolveCommercialGlbAsset({ kind: 'equipment', subtype: 'coffee-machine', shape: 'rect', widthM: 0.65, depthM: 0.5, angle: 0, label: 'Commercial Espresso Machine', room: 'Refreshment Area' }, undefined, origin)?.slug).toBe('coffee-machine-commercial');
    expect(resolveCommercialGlbAsset({ kind: 'equipment', subtype: 'microwave', shape: 'rect', widthM: 0.52, depthM: 0.45, angle: 0, room: 'Pantry' }, undefined, origin)?.slug).toBe('microwave-pantry-black');
    expect(resolveCommercialGlbAsset({ kind: 'screen', subtype: 'whiteboard', shape: 'rect', widthM: 1.8, depthM: 0.1, angle: 0, label: 'Wall Whiteboard' }, undefined, origin)?.slug).toBe('whiteboard-wall-mounted');
    expect(resolveCommercialGlbAsset({ kind: 'seat', subtype: 'visitor-chair', shape: 'rect', widthM: 0.58, depthM: 0.58, angle: 0, room: 'Single Office' }, undefined, origin)?.slug).toBe('visitor-chair-mesh');
  });
});

describe('planCommercialModularBays', () => {
  const origin = 'https://editor.example.test';

  it('tiles a 4.8 × 1.6 m back-to-back workstation cluster into 6 shared-GLB bays facing outward', () => {
    const bays = planCommercialModularBays(
      {
        kind: 'desk',
        subtype: 'workstation',
        shape: 'rect',
        widthM: 4.8,
        depthM: 1.6,
        heightM: 0.75,
        angle: 0,
        centerM: { x: 10, y: 5 },
        room: 'Open Office',
      },
      undefined,
      origin,
    );

    expect(bays).not.toBeNull();
    expect(bays!.length).toBe(6);

    // All 6 bays reuse the exact same GLB URL (single GPU upload via @pascal-app/nodes Clone)
    const uniqueUrls = new Set(bays!.map((b) => b.match.asset.src));
    expect(uniqueUrls.size).toBe(1);
    expect([...uniqueUrls][0]).toBe('https://editor.example.test/items/commercial/workstation-bay-oak/model.glb');

    // Top row (y < 5) and bottom row (y > 5) face outward in opposite directions (π rad apart)
    const topRow = bays!.filter((b) => b.centerM.y < 5);
    const botRow = bays!.filter((b) => b.centerM.y > 5);
    expect(topRow.length).toBe(3);
    expect(botRow.length).toBe(3);
    const rotDiff = Math.abs(topRow[0].match.rotationY - botRow[0].match.rotationY);
    expect(Math.abs(rotDiff - Math.PI)).toBeLessThan(0.01);

    // Average bay center matches cluster center
    const avgX = bays!.reduce((s, b) => s + b.centerM.x, 0) / bays!.length;
    const avgY = bays!.reduce((s, b) => s + b.centerM.y, 0) / bays!.length;
    expect(Math.abs(avgX - 10)).toBeLessThan(0.01);
    expect(Math.abs(avgY - 5)).toBeLessThan(0.01);
  });

  it('tiles a vertical (depthM > widthM) workstation bench along its true long axis', () => {
    const bays = planCommercialModularBays(
      {
        kind: 'desk',
        subtype: 'workstation',
        shape: 'rect',
        widthM: 1.6,
        depthM: 4.5,
        heightM: 0.75,
        angle: 0,
        centerM: { x: 4, y: 6 },
      },
      undefined,
      origin,
    );

    expect(bays).not.toBeNull();
    expect(bays!.length).toBe(6);
    const xs = bays!.map((b) => b.centerM.x);
    const ys = bays!.map((b) => b.centerM.y);
    const spanX = Math.max(...xs) - Math.min(...xs);
    const spanY = Math.max(...ys) - Math.min(...ys);
    expect(spanY).toBeGreaterThan(spanX);
  });

  it('tiles a straight rectangular kitchen run without subParts into branded cabinet modules, and skips runs with CAD cutouts', () => {
    const kitchenRun = planCommercialModularBays(
      {
        kind: 'joinery',
        subtype: 'kitchen-counter',
        shape: 'rect',
        widthM: 3.6,
        depthM: 0.6,
        heightM: 0.9,
        angle: 0,
        centerM: { x: 2, y: 1 },
        room: 'Pantry',
      },
      { id: 'k1', brand: 'Poliform', model: 'Artex', description: 'Fluted oak modular kitchen run', qty: 1 },
      origin,
    );

    expect(kitchenRun).not.toBeNull();
    expect(kitchenRun!.length).toBe(3);
    expect(new Set(kitchenRun!.map((b) => b.match.slug))).toEqual(new Set(['kitchen-cabinet-fluted-1200']));

    const withCutout = planCommercialModularBays(
      {
        kind: 'joinery',
        subtype: 'kitchen-counter',
        shape: 'rect',
        widthM: 3.6,
        depthM: 0.6,
        heightM: 0.9,
        angle: 0,
        centerM: { x: 2, y: 1 },
        subParts: [{ role: 'cutout' }],
      },
      undefined,
      origin,
    );
    expect(withCutout).toBeNull();
  });

  it('tiles long boardroom & curved-end conference tables (> 2.8 m) into aligned shared-GLB meeting-table modules', () => {
    const boardroom20 = planCommercialModularBays(
      {
        kind: 'table',
        subtype: 'meeting-table',
        shape: 'rect',
        widthM: 6.99,
        depthM: 1.2,
        heightM: 0.74,
        angle: 0,
        centerM: { x: 12, y: 8 },
        room: 'meeting',
        label: '20 Pax',
      },
      undefined,
      origin,
    );
    expect(boardroom20).not.toBeNull();
    expect(boardroom20!.length).toBe(3);
    expect(new Set(boardroom20!.map((b) => b.match.slug))).toEqual(new Set(['meeting-table-rect-long']));
    expect(new Set(boardroom20!.map((b) => b.match.asset.src)).size).toBe(1);
    const totalW = boardroom20!.reduce((s, b) => s + b.widthM, 0);
    expect(totalW).toBeCloseTo(6.99, 1);

    const curvedMeeting2 = planCommercialModularBays(
      {
        kind: 'table',
        subtype: 'meeting-table',
        shape: 'curved',
        widthM: 4.76,
        depthM: 1.27,
        heightM: 0.74,
        angle: 0,
        centerM: { x: 20, y: 10 },
        room: 'meeting',
        label: 'MEETING ROOM-2',
      },
      undefined,
      origin,
    );
    expect(curvedMeeting2).not.toBeNull();
    expect(curvedMeeting2!.length).toBe(2);
    expect(curvedMeeting2![0].match.slug).toBe('meeting-table-rect-long');
  });

  it('builds a 2-node floor-standing Printer Station (credenza cabinet base + elevated MFP printer on top)', () => {
    const station = planCommercialModularBays(
      {
        kind: 'equipment',
        subtype: 'equipment',
        shape: 'rect',
        widthM: 1.08,
        depthM: 0.74,
        heightM: 0.78,
        angle: 0,
        centerM: { x: 5, y: 3 },
        room: 'office',
        label: 'Office Printer (PRINTER AREA-1)',
      },
      undefined,
      origin,
    );
    expect(station).not.toBeNull();
    expect(station!.length).toBe(2);
    expect(station![0].match.slug).toBe('credenza-modern-white-oak');
    expect(station![0].match.asset.offset?.[1]).toBe(0);
    expect(station![1].match.slug).toBe('office-printer-mfp');
    expect(station![1].match.asset.offset?.[1]).toBeCloseTo(station![0].match.asset.dimensions?.[1] ?? 0.78, 2);
  });
});

describe('legacy URL interception and absolute CDN URL resolution', () => {
  const prevCdn = process.env.NEXT_PUBLIC_COMMERCIAL_GLB_CDN_URL;

  afterEach(() => {
    if (prevCdn === undefined) delete process.env.NEXT_PUBLIC_COMMERCIAL_GLB_CDN_URL;
    else process.env.NEXT_PUBLIC_COMMERCIAL_GLB_CDN_URL = prevCdn;
  });

  it('intercepts BOQ Flow commercial slugs & upgrades legacy Poly Haven URLs while ignoring manufacturer URLs', () => {
    expect(resolveCommercialEntryFromGlbUrl('https://boqv-2.vercel.app/api/models/glb/GothicBed_01.glb')?.slug).toBe(
      'hotel-bed-king-tufted',
    );
    expect(resolveCommercialEntryFromGlbUrl('https://boqv-2.vercel.app/api/models/glb/metal_office_desk.glb')?.slug).toBe(
      'workstation-bay-oak',
    );
    expect(resolveCommercialEntryFromGlbUrl('https://boqv-2.vercel.app/api/models/glb/chinese_commode.glb')?.slug).toBe(
      'hotel-dresser-walnut',
    );
    expect(resolveCommercialEntryFromGlbUrl('https://boqv-2.vercel.app/api/models/glb/task-chair-mesh.glb')?.slug).toBe(
      'task-chair-mesh',
    );
    expect(resolveCommercialEntryFromGlbUrl('https://cdn.manufacturer.example/3d/aeron.glb')).toBeNull();
  });

  it('resolves absolute URLs via originOverride or NEXT_PUBLIC_COMMERCIAL_GLB_CDN_URL so Pascal Viewer skips editor.pascal.app', () => {
    delete process.env.NEXT_PUBLIC_COMMERCIAL_GLB_CDN_URL;
    expect(
      resolveCommercialAssetUrl('/items/commercial/task-chair-mesh/model.glb', undefined, 'https://app.studio.test/'),
    ).toBe('https://app.studio.test/items/commercial/task-chair-mesh/model.glb');

    process.env.NEXT_PUBLIC_COMMERCIAL_GLB_CDN_URL = 'https://xyz.supabase.co/storage/v1/object/public/furniture-glb/';
    expect(
      resolveCommercialAssetUrl('/items/commercial/task-chair-mesh/model.glb', undefined, 'https://app.studio.test'),
    ).toBe('https://xyz.supabase.co/storage/v1/object/public/furniture-glb/task-chair-mesh/model.glb');
  });
});
