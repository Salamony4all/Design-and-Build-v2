// apps/design-build-editor/src/features/project-export/cutting-list-excel.ts
// Generates a workshop-ready 5-tab Excel workbook (`Cutting_List_&_Nesting.xlsx`)
// from `ProjectCuttingListReport`:
//   1. Executive Summary (standards, assembly verification status, yield & totals)
//   2. Master Cut List (per-assembly P01..Pn cut dimensions after EB deductions)
//   3. Sheet Nesting Plan (2440x1220 grain-locked sheet count, utilization & placements)
//   4. Linear Stock Plan (3000mm timber battens & metal profiles, bar cut schedules)
//   5. CNC Bores & Hardware (hinge bores, grommets, 45-deg miters, hardware takeoff)

import type {
  FabricationEdgeBanding,
  ProjectCuttingListReport,
  ShopDrawingProjectMeta,
} from 'design-build-export-services';

const NAVY = 'FF1E293B';
const SLATE = 'FF334155';
const ACCENT = 'FF0F766E';
const ZEBRA = 'FFF8FAFC';
const WARN_BG = 'FFFEF3C7';
const OK_BG = 'FFDCFCE7';
const BORDER_COLOR = 'FFCBD5E1';

function fmtEdgeBanding(eb: FabricationEdgeBanding): string {
  const tags: string[] = [];
  if (eb.L1) tags.push(`L1:${eb.L1}`);
  if (eb.L2) tags.push(`L2:${eb.L2}`);
  if (eb.W1) tags.push(`W1:${eb.W1}`);
  if (eb.W2) tags.push(`W2:${eb.W2}`);
  if (!tags.length) return 'None';
  return `${tags.join(' ')}${eb.material ? ` (${eb.material})` : ''}`;
}

function edgeBandingLinearM(cutMm: [number, number, number], eb: FabricationEdgeBanding, qty: number): number {
  const [L, W] = cutMm;
  let mm = 0;
  if (eb.L1) mm += L;
  if (eb.L2) mm += L;
  if (eb.W1) mm += W;
  if (eb.W2) mm += W;
  return (mm * qty) / 1000;
}

export async function makeCuttingListExcelBuffer(
  report: ProjectCuttingListReport,
  projectMeta?: ShopDrawingProjectMeta,
): Promise<Uint8Array> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = projectMeta?.company || 'Design & Build Studio';
  wb.created = new Date();

  const projectName = projectMeta?.projectName || 'Architectural Joinery & Fit-Out';
  const thinBorder = {
    top: { style: 'thin' as const, color: { argb: BORDER_COLOR } },
    bottom: { style: 'thin' as const, color: { argb: BORDER_COLOR } },
    left: { style: 'thin' as const, color: { argb: BORDER_COLOR } },
    right: { style: 'thin' as const, color: { argb: BORDER_COLOR } },
  };

  const styleBanner = (ws: import('exceljs').Worksheet, title: string, subtitle: string, cols: number) => {
    ws.mergeCells(1, 1, 1, cols);
    const r1 = ws.getRow(1);
    r1.height = 30;
    const c1 = ws.getCell(1, 1);
    c1.value = title;
    c1.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
    c1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    c1.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

    ws.mergeCells(2, 1, 2, cols);
    const r2 = ws.getRow(2);
    r2.height = 20;
    const c2 = ws.getCell(2, 1);
    c2.value = subtitle;
    c2.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FFE2E8F0' } };
    c2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SLATE } };
    c2.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  };

  const attachBannerLogos = (ws: import('exceljs').Worksheet, cols: number) => {
    const addLogo = (dataUrl: string | undefined, colPos: number) => {
      if (!dataUrl) return;
      const m = /^data:image\/(png|jpeg|jpg);base64,(.+)$/i.exec(dataUrl.trim());
      if (!m) return;
      try {
        const ext = m[1]!.toLowerCase() === 'png' ? 'png' : 'jpeg';
        const imgId = wb.addImage({ base64: m[2]!, extension: ext });
        ws.addImage(imgId, {
          tl: { col: colPos, row: 0.12 },
          ext: { width: 96, height: 38 },
          editAs: 'oneCell',
        });
      } catch {
        // ignore unsupported image formats
      }
    };
    const compLogo = projectMeta?.companyLogoWhite || projectMeta?.companyLogo;
    if (compLogo) addLogo(compLogo, Math.max(0, cols - 2.05));
    if (projectMeta?.clientLogo) addLogo(projectMeta.clientLogo, Math.max(0, cols - 0.98));
  };

  const styleTableHeader = (row: import('exceljs').Row, bg = ACCENT) => {
    row.height = 22;
    row.eachCell((cell) => {
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = thinBorder;
    });
  };

  // =========================================================================
  // TAB 1: Executive Summary
  // =========================================================================
  const wsSum = wb.addWorksheet('Executive Summary', { views: [{ showGridLines: true }] });
  const metaParts = [
    projectMeta?.projectNumber ? `No: ${projectMeta.projectNumber}` : '',
    `Client: ${projectMeta?.clientName || '—'}`,
    projectMeta?.locationZone ? `Loc: ${projectMeta.locationZone}` : '',
    `Rev: ${projectMeta?.revision || 'Rev 00'}`,
    `Date: ${projectMeta?.date || report.generatedAt.slice(0, 10)}`,
  ].filter(Boolean);
  styleBanner(
    wsSum,
    `WORKING CUTTING LIST & NESTING SUMMARY — ${projectName.toUpperCase()}`,
    metaParts.join('  |  '),
    7,
  );
  attachBannerLogos(wsSum, 7);

  const totalSheets = report.sheetNesting.reduce((s, m) => s + m.sheetsRequired, 0);
  const totalSheetGrossM2 = report.sheetNesting.reduce((s, m) => s + m.grossAreaM2, 0);
  const totalSheetNetM2 = report.sheetNesting.reduce((s, m) => s + m.netAreaM2, 0);
  const avgSheetYieldPct = totalSheetGrossM2 > 0 ? (totalSheetNetM2 / totalSheetGrossM2) * 100 : 0;
  const totalLinearBars = report.linearNesting.reduce((s, m) => s + m.barsRequired, 0);
  const totalLinearNetM = report.linearNesting.reduce((s, m) => s + m.totalLinearM, 0);
  const totalLinearStockM = report.linearNesting.reduce((s, m) => s + m.stockLinearM, 0);
  const totalOversizeLinear = report.linearNesting.reduce((s, m) => s + m.oversizeCuts.length, 0);
  const totalUnnestedSheets = (report.unnestedSheetParts ?? []).length;
  const totalEdgeBandM = report.assemblies.reduce(
    (sum, a) => sum + a.parts.reduce((ps, p) => ps + edgeBandingLinearM(p.cutMm, p.edgeBanding, p.qty), 0),
    0,
  );
  const verifiedCount = report.assemblies.filter((a) => a.verified).length;
  const schematicCount = report.assemblies.filter((a) => a.sourceEngine === 'schematic').length;
  const reviewCount = report.assemblies.length - verifiedCount - schematicCount;
  const totalWarnings = report.assemblies.reduce((s, a) => s + a.warnings.length, 0);

  const kpiRows: [string, string | number, string][] = [
    ['Standard Sheet Format', `${report.standards.sheetSizeMm[0]} × ${report.standards.sheetSizeMm[1]} mm`, 'Default board stock'],
    ['Saw Kerf / Sheet Trim', `${report.standards.kerfMm} mm / ${report.standards.sheetTrimMm} mm`, 'Deducted in 2D guillotine nesting'],
    ['Linear Timber / Metal Stock', `${report.standards.linearStockMm} mm`, '1D Best-Fit Decreasing bar packing'],
    ['Edge-Banding Deduction', report.standards.deductEdgeBanding ? `Enabled (${report.standards.defaultEdgeBandMm} mm default)` : 'Disabled', 'Saw-cut dims = finished - EB'],
    ['Total Joinery / Wall Assemblies', report.assemblies.length, `${verifiedCount} verified, ${reviewCount} review required, ${schematicCount} schematic`],
    ['Total Individual Cut Pieces', report.totalParts, 'Sum across all assemblies & quantities'],
    [
      'Assembly Verification Gate',
      report.totalClashes > 0
        ? `${report.totalClashes} CLASH(ES) FLAGGED`
        : totalWarnings > 0
          ? `REVIEW REQUIRED (${totalWarnings} WARNINGS)`
          : 'VERIFIED CLEAN (0 CLASHES)',
      'Watertight + contact continuity + lint + stock + BOQ parity',
    ],
    [
      'Sheet Stock Required',
      `${totalSheets} sheets`,
      `${avgSheetYieldPct.toFixed(1)}% avg yield${totalUnnestedSheets > 0 ? ` · ${totalUnnestedSheets} unnested/oversize row(s)` : ''}`,
    ],
    [
      'Linear Stock Required',
      `${totalLinearBars} bars`,
      `${totalLinearStockM.toFixed(2)} lm stock allocated / ${totalLinearNetM.toFixed(2)} lm net cut${totalOversizeLinear > 0 ? ` · ${totalOversizeLinear} OVERSIZE` : ''}`,
    ],
    ['Edge Banding Linear Total', `${totalEdgeBandM.toFixed(1)} lm`, 'Add +15% workshop lead-in allowance'],
  ];

  wsSum.addRow([]);
  const hdrKpi = wsSum.addRow(['Workshop Metric', 'Value', 'Notes / Standard']);
  styleTableHeader(hdrKpi, NAVY);
  kpiRows.forEach(([k, v, n], idx) => {
    const r = wsSum.addRow([k, v, n]);
    r.height = 19;
    r.eachCell((cell, col) => {
      cell.font = { name: 'Calibri', size: 10, bold: col === 1 || col === 2 };
      cell.border = thinBorder;
      if (k === 'Assembly Verification Gate') {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: report.totalClashes === 0 && totalWarnings === 0 ? OK_BG : WARN_BG },
        };
      } else if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } };
      }
    });
  });

  wsSum.addRow([]);
  const hdrAsm = wsSum.addRow(['Assembly ID', 'Assembly Name', 'Category', 'Overall W×D×H (mm)', 'Part Rows', 'Engine', 'Status']);
  styleTableHeader(hdrAsm, ACCENT);
  report.assemblies.forEach((asm, idx) => {
    const [w, d, h] = asm.overallMm.map((n) => Math.round(n));
    const asmStatus = asm.verified
      ? 'VERIFIED'
      : asm.clashCount > 0
        ? `CLASH (${asm.clashCount})`
        : asm.sourceEngine === 'schematic'
          ? 'SCHEMATIC'
          : `REVIEW REQUIRED (${asm.warnings.length}W)`;
    const r = wsSum.addRow([
      asm.assemblyId,
      asm.name,
      asm.category,
      `${w} × ${d} × ${h}`,
      asm.parts.length,
      asm.sourceEngine,
      asmStatus,
    ]);
    r.height = 19;
    r.eachCell((cell, col) => {
      cell.font = { name: 'Calibri', size: 10, bold: col === 2 || col === 7 };
      cell.border = thinBorder;
      if (col === 7) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: asm.verified ? OK_BG : WARN_BG } };
        cell.alignment = { horizontal: 'center' };
      } else if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } };
      }
    });
  });

  if (totalWarnings > 0) {
    wsSum.addRow([]);
    const warnHdr = wsSum.addRow(['Assembly', 'Review Warning / Action Required', '', '', '', '', '']);
    wsSum.mergeCells(warnHdr.number, 2, warnHdr.number, 7);
    styleTableHeader(warnHdr, NAVY);
    for (const asm of report.assemblies) {
      for (const msg of asm.warnings) {
        const wr = wsSum.addRow([asm.name, msg, '', '', '', '', '']);
        wsSum.mergeCells(wr.number, 2, wr.number, 7);
        wr.height = 19;
        wr.eachCell((cell) => {
          cell.font = { name: 'Calibri', size: 9.5 };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: WARN_BG } };
          cell.border = thinBorder;
        });
      }
    }
  }
  wsSum.columns = [
    { width: 28 }, { width: 32 }, { width: 18 }, { width: 22 }, { width: 12 }, { width: 16 }, { width: 26 },
  ];

  // =========================================================================
  // TAB 2: Master Cut List
  // =========================================================================
  const wsCut = wb.addWorksheet('Master Cut List', { views: [{ state: 'frozen', ySplit: 4 }] });
  styleBanner(
    wsCut,
    'MASTER WORKSHOP CUTTING LIST (ALL ASSEMBLIES)',
    'Saw-cut dimensions reflect edge-banding deductions. Part tags (P01..Pn) match J-10x detail balloons 1:1.',
    15,
  );
  wsCut.addRow([]);
  const cutHdr = wsCut.addRow([
    'Assembly',
    'Part Tag',
    'Part Name',
    'Role',
    'Material Code',
    'Material Spec',
    'Qty',
    'Fin L (mm)',
    'Fin W (mm)',
    'Fin T (mm)',
    'Cut L (mm)',
    'Cut W (mm)',
    'Edge Banding',
    'Grain',
    'CNC / Notes',
  ]);
  styleTableHeader(cutHdr, NAVY);

  const firstCutRow = wsCut.rowCount + 1;
  let cutIdx = 0;
  for (const asm of report.assemblies) {
    for (const p of asm.parts) {
      const cncText = [
        ...p.cncOps.map((c) => c.label),
        p.linearLengthMm ? `CURVED CENTERLINE ${Math.round(p.linearLengthMm)} mm` : '',
        p.isCurved ? 'CURVED/CNC TEMPLATE' : '',
        p.schematic ? 'SCHEMATIC EST.' : '',
        p.notes ?? '',
      ]
        .filter(Boolean)
        .join('; ');
      const row = wsCut.addRow([
        asm.name,
        p.partTag,
        p.name,
        p.role,
        p.materialCode,
        p.materialName,
        p.qty,
        Number(p.finishedMm[0].toFixed(1)),
        Number(p.finishedMm[1].toFixed(1)),
        Number(p.finishedMm[2].toFixed(1)),
        Number(p.cutMm[0].toFixed(1)),
        Number(p.cutMm[1].toFixed(1)),
        fmtEdgeBanding(p.edgeBanding),
        p.grainLock ? `LOCK (${p.grainAxis || 'L'})` : 'Free',
        cncText || '—',
      ]);
      row.height = 19;
      row.eachCell((cell, col) => {
        cell.font = { name: 'Calibri', size: 9.5, bold: col === 2 || col === 7 };
        cell.border = thinBorder;
        if (col >= 7 && col <= 12) cell.alignment = { horizontal: 'right' };
        else if (col === 2 || col === 14) cell.alignment = { horizontal: 'center' };
        if (p.schematic) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: WARN_BG } };
        } else if (cutIdx % 2 === 1) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } };
        }
      });
      cutIdx++;
    }
  }
  const lastCutRow = wsCut.rowCount;
  if (lastCutRow >= firstCutRow) {
    const tot = wsCut.addRow([
      'TOTAL CUT PIECES',
      '',
      '',
      '',
      '',
      '',
      { formula: `SUM(G${firstCutRow}:G${lastCutRow})` },
      '',
      '',
      '',
      '',
      '',
      `${totalEdgeBandM.toFixed(1)} lm EB`,
      '',
      '',
    ]);
    tot.height = 22;
    tot.eachCell((cell) => {
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SLATE } };
      cell.border = thinBorder;
    });
  }
  wsCut.columns = [
    { width: 24 }, { width: 9 }, { width: 22 }, { width: 11 }, { width: 22 },
    { width: 28 }, { width: 7 }, { width: 10 }, { width: 10 }, { width: 10 },
    { width: 10 }, { width: 10 }, { width: 24 }, { width: 10 }, { width: 28 },
  ];

  // =========================================================================
  // TAB 3: Sheet Nesting Plan
  // =========================================================================
  const wsSheet = wb.addWorksheet('Sheet Nesting Plan', { views: [{ state: 'frozen', ySplit: 4 }] });
  styleBanner(
    wsSheet,
    '2D SHEET MATERIAL NESTING PLAN (GRAIN-LOCKED GUILLOTINE)',
    `Sheet size ${report.standards.sheetSizeMm[0]}×${report.standards.sheetSizeMm[1]} mm  |  Kerf ${report.standards.kerfMm} mm  |  Trim ${report.standards.sheetTrimMm} mm`,
    9,
  );
  wsSheet.addRow([]);
  const shHdr = wsSheet.addRow([
    'Material Code',
    'Material Spec',
    'Thk (mm)',
    'Sheet Size (mm)',
    'Parts Nested',
    'Sheets Req.',
    'Net Area (m²)',
    'Gross Area (m²)',
    'Yield / Waste',
  ]);
  styleTableHeader(shHdr, ACCENT);
  report.sheetNesting.forEach((sn, idx) => {
    const r = wsSheet.addRow([
      sn.materialCode,
      sn.materialName,
      sn.thicknessMm,
      `${sn.sheetSizeMm[0]}×${sn.sheetSizeMm[1]}`,
      sn.partCount,
      sn.sheetsRequired,
      Number(sn.netAreaM2.toFixed(2)),
      Number(sn.grossAreaM2.toFixed(2)),
      `${sn.utilizationPct.toFixed(1)}% / ${sn.wastePct.toFixed(1)}%`,
    ]);
    r.height = 19;
    r.eachCell((cell, col) => {
      cell.font = { name: 'Calibri', size: 10, bold: col === 6 };
      cell.border = thinBorder;
      if (col >= 3 && col <= 8) cell.alignment = { horizontal: 'right' };
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } };
    });
  });

  if (report.sheetNesting.some((s) => s.placements.length > 0)) {
    wsSheet.addRow([]);
    const plHdr = wsSheet.addRow([
      'Material Code',
      'Sheet #',
      'Assembly',
      'Part Tag',
      'Part Name',
      'Origin X (mm)',
      'Origin Y (mm)',
      'Cut W × H (mm)',
      'Rotated 90°',
    ]);
    styleTableHeader(plHdr, NAVY);
    let pIdx = 0;
    for (const sn of report.sheetNesting) {
      for (const pl of sn.placements) {
        const r = wsSheet.addRow([
          sn.materialCode,
          `Sheet ${pl.sheetIndex}`,
          pl.assemblyId,
          pl.partTag,
          pl.partName,
          Math.round(pl.xMm),
          Math.round(pl.yMm),
          `${Math.round(pl.wMm)} × ${Math.round(pl.hMm)}`,
          pl.rotated ? 'YES' : 'NO',
        ]);
        r.height = 18;
        r.eachCell((cell) => {
          cell.font = { name: 'Calibri', size: 9.5 };
          cell.border = thinBorder;
          if (pIdx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } };
        });
        pIdx++;
      }
    }
  }
  const unnestedParts = report.unnestedSheetParts ?? [];
  if (unnestedParts.length > 0) {
    wsSheet.addRow([]);
    const unHdr = wsSheet.addRow([
      'UNNESTED / OVERSIZE / PROFILE PARTS',
      'Material Code',
      'Thk (mm)',
      'Assembly',
      'Part Tag',
      'Part Name',
      'Cut L × W (mm)',
      'Qty',
      'Reason / Action Required',
    ]);
    styleTableHeader(unHdr, NAVY);
    for (const u of unnestedParts) {
      const r = wsSheet.addRow([
        'REVIEW REQUIRED',
        u.materialCode,
        Number(u.thicknessMm.toFixed(1)),
        u.assemblyId,
        u.partTag,
        u.partName,
        `${Math.round(u.lengthMm)} × ${Math.round(u.widthMm)}`,
        u.qty,
        u.reason,
      ]);
      r.height = 19;
      r.eachCell((cell, col) => {
        cell.font = { name: 'Calibri', size: 9.5, bold: col === 1 || col === 9 };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: WARN_BG } };
        cell.border = thinBorder;
        if (col === 3 || col === 8) cell.alignment = { horizontal: 'right' };
      });
    }
  }
  wsSheet.columns = [
    { width: 24 }, { width: 28 }, { width: 12 }, { width: 18 }, { width: 14 },
    { width: 20 }, { width: 16 }, { width: 10 }, { width: 42 },
  ];

  // =========================================================================
  // TAB 4: Linear Stock Plan
  // =========================================================================
  const wsLin = wb.addWorksheet('Linear Stock Plan', { views: [{ state: 'frozen', ySplit: 4 }] });
  styleBanner(
    wsLin,
    '1D LINEAR STOCK CUTTING PLAN (TIMBER BATTENS & METAL PROFILES)',
    `Best-Fit Decreasing packing into ${report.standards.linearStockMm} mm standard lengths with ${report.standards.kerfMm} mm saw kerf. Oversize cuts require splice approval or longer stock.`,
    9,
  );
  wsLin.addRow([]);
  const linHdr = wsLin.addRow([
    'Material Code',
    'Material Spec',
    'Section W×T (mm)',
    'Stock Len (mm)',
    'Bars Req.',
    'Stock Alloc (lm)',
    'Net Cut (lm)',
    'Waste (%)',
    'Bar Cut Breakdown / Oversize Flags',
  ]);
  styleTableHeader(linHdr, ACCENT);
  report.linearNesting.forEach((ln, idx) => {
    const sampleBars = ln.bars
      .slice(0, 4)
      .map((b) => `#${b.barIndex}: [${b.cuts.map((c) => Math.round(c.lengthMm)).join('+')}] off ${Math.round(b.offcutMm)}mm`)
      .join(' | ');
    const oversizeNote = ln.oversizeCuts.length > 0
      ? `OVERSIZE / SPLICE REQUIRED (${ln.oversizeCuts.length} cut${ln.oversizeCuts.length === 1 ? '' : 's'}: ${ln.oversizeCuts.slice(0, 4).map((c) => `${c.partTag} ${Math.round(c.lengthMm)}mm`).join(', ')})`
      : '';
    const breakdown = [oversizeNote, sampleBars].filter(Boolean).join(' | ');
    const r = wsLin.addRow([
      ln.materialCode,
      ln.materialName,
      `${ln.sectionMm[0]}×${ln.sectionMm[1]}`,
      ln.stockLengthMm,
      ln.barsRequired,
      Number(ln.stockLinearM.toFixed(2)),
      Number(ln.totalLinearM.toFixed(2)),
      ln.wastePct !== null ? Number(ln.wastePct.toFixed(1)) : 'N/A',
      breakdown || '—',
    ]);
    r.height = 20;
    const isOversize = ln.oversizeCuts.length > 0;
    r.eachCell((cell, col) => {
      cell.font = { name: 'Calibri', size: 9.5, bold: col === 5 || (isOversize && col === 9) };
      cell.border = thinBorder;
      if (col >= 4 && col <= 8) cell.alignment = { horizontal: 'right' };
      if (isOversize) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: WARN_BG } };
      } else if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } };
      }
    });
  });
  wsLin.columns = [
    { width: 24 }, { width: 28 }, { width: 16 }, { width: 14 }, { width: 11 },
    { width: 15 }, { width: 13 }, { width: 11 }, { width: 58 },
  ];

  // =========================================================================
  // TAB 5: CNC Bores & Hardware
  // =========================================================================
  const wsCnc = wb.addWorksheet('CNC Bores & Hardware', { views: [{ state: 'frozen', ySplit: 4 }] });
  styleBanner(
    wsCnc,
    'CNC MACHINING OPERATIONS & HARDWARE SCHEDULE',
    'Extracted from Sculta analytic B-Rep cylinders (hinge cups, cable grommets), angled miter planes, and accessory parts.',
    8,
  );
  wsCnc.addRow([]);
  const cncHdr = wsCnc.addRow([
    'Assembly',
    'Part Tag',
    'Part Name',
    'Operation Kind',
    'Machining Spec',
    'Diameter / Angle',
    'Depth (mm)',
    'Face / Notes',
  ]);
  styleTableHeader(cncHdr, NAVY);

  let cncCount = 0;
  for (const asm of report.assemblies) {
    for (const p of asm.parts) {
      for (const op of p.cncOps) {
        const r = wsCnc.addRow([
          asm.name,
          p.partTag,
          p.name,
          op.kind.toUpperCase(),
          op.label,
          op.diameterMm ? `Ø${op.diameterMm} mm` : op.angleDeg ? `${op.angleDeg}°` : '—',
          op.depthMm ? Number(op.depthMm.toFixed(1)) : '—',
          op.face || '—',
        ]);
        r.height = 19;
        r.eachCell((cell) => {
          cell.font = { name: 'Calibri', size: 9.5 };
          cell.border = thinBorder;
          if (cncCount % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } };
        });
        cncCount++;
      }
    }
  }
  if (cncCount === 0) {
    const r = wsCnc.addRow(['—', '—', 'No CNC bores or angled miters detected in current assemblies', '', '', '', '', '']);
    r.height = 19;
  }

  if (report.hardwareSchedule.length > 0) {
    wsCnc.addRow([]);
    const hwHdr = wsCnc.addRow([
      'Assembly',
      'Hardware Code',
      'Description',
      'Qty',
      'Unit',
      'Notes',
      '',
      '',
    ]);
    styleTableHeader(hwHdr, ACCENT);
    report.hardwareSchedule.forEach((hw, idx) => {
      const r = wsCnc.addRow([
        hw.assemblyName,
        hw.code,
        hw.description,
        hw.qty,
        hw.unit,
        hw.notes || '—',
        '',
        '',
      ]);
      r.height = 19;
      r.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 9.5 };
        cell.border = thinBorder;
        if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } };
      });
    });
  }

  wsCnc.columns = [
    { width: 24 }, { width: 14 }, { width: 26 }, { width: 15 }, { width: 26 }, { width: 16 }, { width: 12 }, { width: 22 },
  ];

  const outBuf = await wb.xlsx.writeBuffer();
  return new Uint8Array(outBuf as ArrayBuffer);
}

export async function makeCuttingListExcelBlob(
  report: ProjectCuttingListReport,
  projectMeta?: ShopDrawingProjectMeta,
): Promise<Blob> {
  const bytes = await makeCuttingListExcelBuffer(report, projectMeta);
  return new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}
