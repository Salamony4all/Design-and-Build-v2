import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { buildShopDrawingDocument, writeShopDrawingsDxf, type FabricationAssemblyManifest } from 'design-build-export-services';
import { makeCuttingListExcelBuffer } from '../project-export/cutting-list-excel';
import { renderShopDrawingsVectorPdfBlob } from '../project-export/shop-drawing-pdf';
import { cloneItemMetadataForDuplicate } from '../sculta/geometry-revision';
import { computeSceneGeometricTakeoff, synthesizeStandaloneBoqFromTakeoff } from './geometric-takeoff';

function booth(id: string, mode = 'none', status = 'completed') {
  const manifest: FabricationAssemblyManifest = {
    assemblyId: id, name: 'Exhibition stand', category: 'booth', overallMm: [6000, 4000, 3000],
    verified: true, clashCount: 0, contacts: [], warnings: [], sourceEngine: 'sculta-worker',
    parts: [{
      partTag: 'P01', name: 'board', group: 'booth/carcass', role: 'sheet', qty: 1,
      materialCode: 'MDF_LACQ_MATTE_18MM', materialName: 'MDF', grainLock: false, edgeBanding: {},
      finishedMm: [900, 600, 18], cutMm: [900, 600, 18], volumeMm3: 9720000, surfaceAreaMm2: 1134000,
      bboxMinMm: [0, 0, 0], bboxMaxMm: [900, 600, 18], cncOps: [], isCurved: false, watertight: true,
    }],
  };
  return {
    id, type: 'item', position: [0, 0, 0],
    metadata: {
      source: 'sculta-parametric', kind: 'booth', subtype: 'free-sculta-booth', boothGroupId: 'expo',
      boothProcess: { boothGroupId: 'expo', status, plan: { floor: { mode, heightMm: mode === 'none' ? 0 : 100 } } },
      scultaAssembly: { manifest, sourceScript: 'board = box(900,600,18)', engineVersion: 'sculta-0.4.6', params: {} },
    },
  };
}

function asDeck(item: ReturnType<typeof booth>, name = 'floor_slab') {
  const part = item.metadata.scultaAssembly.manifest.parts[0]!;
  part.name = name;
  part.role = 'plinth';
  part.bboxMaxMm = [6000, 4000, 100];
  return item;
}

describe('Booth placement, workshop and pricing parity', () => {
  it('counts two placements on one drawing, leaves the original untouched and reverses cleanly on deletion', async () => {
    const a = booth('a');
    const b = { ...a, id: 'b', position: [8, 0, 0], metadata: cloneItemMetadataForDuplicate(a.metadata, 'a', 'b') };
    expect(b.metadata).toMatchObject({ placementId: 'b', pieceId: 'b', scultaAssembly: { manifest: { assemblyId: 'b', nodeId: 'b' } } });
    expect(b.metadata.boothGroupId).not.toBe(a.metadata.boothGroupId);
    expect(b.metadata.boothProcess).toMatchObject({ boothGroupId: b.metadata.boothGroupId });
    for (const [scene, count] of [[{ a, b }, 2], [{ a }, 1], [{ b }, 1]] as const) {
      const boq = synthesizeStandaloneBoqFromTakeoff(computeSceneGeometricTakeoff(scene));
      expect(boq.filter((r) => r.code.startsWith('FAB-BTH'))).toHaveLength(count);
      expect(boq.some((r) => r.code === 'FL-BTH-01')).toBe(false);
      const doc = buildShopDrawingDocument(scene);
      expect(doc.summary.joineryDetails).toBe(1);
      expect(doc.cuttingList?.totalParts).toBe(count);
      expect(doc.cuttingList?.sheetNesting[0]?.placements).toHaveLength(count);
      expect(doc.fabricationAssemblies?.[0]).toMatchObject({ placementCount: count, parts: [{ qty: count }] });
      if (count === 2) {
        const excel = await makeCuttingListExcelBuffer(doc.cuttingList!, doc.meta);
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(excel as unknown as ArrayBuffer);
        expect(workbook.getWorksheet('Master Cut List')?.getCell('G5').value).toBe(2);
        expect(writeShopDrawingsDxf(doc)).toContain('2 PLACEMENTS');
        const pdf = await renderShopDrawingsVectorPdfBlob(doc).arrayBuffer();
        expect(Buffer.from(pdf).toString('latin1')).toContain('2 PLACEMENTS');
      }
    }
    expect(a.metadata.scultaAssembly.manifest).toMatchObject({ assemblyId: 'a', parts: [{ qty: 1 }] });
  });

  it('counts old copies sharing a stale assembly ID, separating conflicting cuts for review', () => {
    const a = booth('a');
    const b = structuredClone(a);
    b.id = 'b';
    b.position = [8, 0, 0];
    expect(buildShopDrawingDocument({ a, b }).summary).toMatchObject({ joineryDetails: 1, fabricationParts: 2 });
    b.metadata.scultaAssembly.manifest.parts[0]!.cutMm[0] = 820;
    const doc = buildShopDrawingDocument({ a, b });
    expect(doc.summary).toMatchObject({ joineryDetails: 2, fabricationParts: 2 });
    expect(doc.fabricationAssemblies?.map((m) => m.parts[0]!.cutMm[0]).sort()).toEqual([820, 900]);
    expect(new Set(doc.fabricationAssemblies?.map((m) => m.assemblyId)).size).toBe(2);
    expect(doc.fabricationAssemblies?.every((m) => !m.verified && m.warnings.length > 0)).toBe(true);
  });

  it.each(['paused', 'building'])('keeps a %s placement out of final pricing, decking and cutting', (status) => {
    const partial = asDeck(booth('partial', 'raised-rect-plinth', status));
    const a = booth('a');
    const t = computeSceneGeometricTakeoff({ a, partial });
    expect(t.customBoothBoq).toHaveLength(1);
    expect(t.provisionalBoothBoq).toHaveLength(1);
    expect(t.boothFloorAreaM2).toBeUndefined();
    expect(synthesizeStandaloneBoqFromTakeoff(t).some((r) => r.code.includes('PROV'))).toBe(false);
    expect(buildShopDrawingDocument({ a, partial }).summary.fabricationParts).toBe(1);
  });

  it('respects explicit no-floor and ignores plinths on unrelated counters', () => {
    const a = asDeck(booth('a'));
    const counter = asDeck(booth('counter', 'raised-rect-plinth'), 'column_plinth');
    counter.metadata.kind = 'joinery';
    counter.metadata.subtype = 'counter';
    const t = computeSceneGeometricTakeoff({ a, counter });
    expect(t.customBoothBoq).toHaveLength(1);
    expect(t.boothFloorAreaM2).toBeUndefined();
    expect(synthesizeStandaloneBoqFromTakeoff(t).some((r) => r.code === 'FL-BTH-01')).toBe(false);
  });

  it('keeps an actual modular pavilion deck once, without pricing each child as a booth', () => {
    const deck = asDeck(booth('deck', 'raised-organic-plinth'), 'pavilion_plinth_deck');
    const counter = booth('counter', 'raised-rect-plinth');
    for (const item of [deck, counter]) {
      item.metadata.kind = 'joinery';
      item.metadata.subtype = 'custom-joinery';
      Reflect.deleteProperty(item.metadata, 'boothProcess');
    }
    const t = computeSceneGeometricTakeoff({ counter, deck });
    expect(t.customBoothBoq).toBeUndefined();
    expect(t.boothFloorAreaM2).toBe(24);
    expect(synthesizeStandaloneBoqFromTakeoff(t).find((r) => r.code === 'FL-BTH-01')?.qty).toBe(24);
  });

  it('uses actual legacy cut quantities and never assumes a missing floor from the envelope', () => {
    const a = booth('a');
    Reflect.deleteProperty(a.metadata, 'boothProcess');
    a.metadata.scultaAssembly.manifest.parts[0]!.qty = 7;
    const t = computeSceneGeometricTakeoff({ a });
    expect(t.customBoothBoq?.[0]?.description).toContain('7 CAD parts');
    expect(t.boothFloorAreaM2).toBeUndefined();
    const doc = buildShopDrawingDocument({ a });
    expect(doc.summary.fabricationParts).toBe(7);
    expect(doc.fabricationAssemblies![0]!.verified).toBe(false);
    expect(doc.fabricationAssemblies![0]!.warnings.join(' ')).toContain('individual positions');
  });

  it('counts independently placed booth decks even when an old copy retained a group ID', () => {
    const a = asDeck(booth('a', 'raised-rect-plinth'));
    const b = asDeck(booth('b', 'raised-rect-plinth'));
    b.position = [8, 0, 0];
    const t = computeSceneGeometricTakeoff({ a, b });
    expect(t.boothFloorAreaM2).toBe(48);
    expect(t.customBoothBoq).toHaveLength(2);
    expect(computeSceneGeometricTakeoff({ b }).boothFloorAreaM2).toBe(24);
  });
});
