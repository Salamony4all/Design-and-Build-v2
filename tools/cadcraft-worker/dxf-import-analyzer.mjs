// tools/cadcraft-worker/dxf-import-analyzer.mjs
// Production-grade deterministic DXF analyzer for native AutoCAD `.dwg` & `.dxf` import:
//
//  1. Multi-category CAD layer classification (English + International):
//     - Title block / border / viewport / non-plot (`A-TTLB`, `TITLE*`, `BORDER`, `-0 图签`, `VHSoft_boundary`, ...)
//     - MEP services (`M-*`, `E-*`, `P-*`, `HVAC`, `DUCT`, `SUPPLY PIPE`, `GAS LINE`, `WATER SUPPLY`, `VPIPE-*`, ...)
//     - Reflected Ceiling Plans (`Reflected_Ceiling_Plan`, `A-CLNG`, `A-CEIL`, `RCP`, ...)
//     - Glazing / Curtain Walls (`A-WALL-GLAZ`, `A-GLASS`, `GLAZING`, `GLASS`, `3T_GLASS`, `A-Glaz`, `CURTAIN`, ...)
//     - Architectural walls (`A-WALL`, `WALL`, `I-WALL-*`, `Curve Walls`, `partition`, `剪力墙`, `S_CONCWALL`, ...)
//  2. Exact CAD drawing units ($INSUNITS + $LUNITS + $MEASUREMENT + ARC door-swing verification)
//  3. Populated Paper-Space layout detection linked by VIEWPORT handle (`group 5`) with
//     exact viewport center (`12/22` + `17/27`), `scaleDenominator`, `scaleMmPerPt`, and
//     `commonLines`-filtered sheet titles
//  4. Model-Space spatial island clustering (separates side-by-side floor plans from elevations,
//     legends, and schedules in Model-Space-only DWGs, and tightens plot windows inside huge borders)
//  5. Exact CAD-native glazing segment extraction (straight + curved arcs on glazing layers)
//     projected directly into plotted PDF point coordinates for zero-loss glass/curved-glass tagging!

const MM_PER_PT_1_TO_1 = 25.4 / 72;
const PT_PER_MM = 72 / 25.4;

const INSUNITS_MAP = {
  1: { units: 'in', unitToMm: 25.4 },
  2: { units: 'ft', unitToMm: 304.8 },
  4: { units: 'mm', unitToMm: 1.0 },
  5: { units: 'cm', unitToMm: 10.0 },
  6: { units: 'm', unitToMm: 1000.0 },
};

// 1) Pure non-architectural / title-block / border / viewport / non-plot layers
export const TITLE_BLOCK_LAYER_RE =
  /^(?:[A-Z0-9]{1,4}[-_.])?(?:TTLB|TBLOCK|TITLE(?:[-_ ]?BLOCK)?|TITLEBLOCK|BORDER|SHEET[-_ ]?(?:BORDER|FRAME|NOTES|DATA|TITLE)|FRAME|TB(?:[-_.]|$)|CARTOUCHE|VIEWPORT|VPORT|PS_VIEWPORT|DEFPOINTS|NPLT|NOPLOT|NONPLOT|XREF[-_ ]?TB|STAMP|LOGO|REV(?:ISION)?(?:[-_ ]?(?:TBL|TABLE|CLOUD))?|KEY[-_ ]?PLAN|LEGEND[-_ ]?(?:BOX|FRAME|BORDER)|NOTES[-_ ]?(?:BOX|FRAME)|VHSOFT_(?:BOUNDARY|BARCODE))$/i;

const TITLE_BLOCK_SUBSTRING_RE =
  /(?:^|[-_. ])(?:ttlb|tblock|title[-_ ]?block|titleblock|cartouche|defpoints|viewport|vport|noplot|nplt|sheet[-_ ]?border|sheet[-_ ]?frame|rev[-_ ]?table|key[-_ ]?plan|vhsoft_boundary|vhsoft_barcode)(?:$|[-_. ])|图签|图框|标题栏|边框|cartucho|cajetin|schriftfeld/i;

// 2) MEP service layers (HVAC, electrical wiring/conduits, gas/water/drainage pipes, fire-fighting)
const MEP_LAYER_RE =
  /^(?:[MEPF]|FP|MEP|HVAC)[-_ .](?:DUCT|HVAC|PIPE|PLUMB|ELEC|POWR|POWER|LTG|LIGHT|FIRE|SPRK|SPRINK|COMM|DATA|ALARM|GAS|WATER|DRAIN|SEWER|CABLE|COND|CONDUIT|VENT|MECH|EQPM)|(?:^|[-_. ])(?:hvac|duct(?:work)?|supply[-_ ]?pipe|water[-_ ]?supply|hot[-_ ]?water|cold[-_ ]?water|gas[-_ ]?line|gas[-_ ]?main|water[-_ ]?main|sui[-_ ]?gas|plumb(?:ing)?|piping|vpipe|ae-pipe|conduit|cable[-_ ]?tray|elec(?:trical)?[-_ ]?wir|fire[-_ ]?rating|fire[-_ ]?fight|sprinkler|sewer|drainage|diffuser)(?:$|[-_. ])|给水|排水|污水|废水|雨水|通气|凝结|消防|暖通|风管|桥架|电气/i;

// 3) Reflected Ceiling Plan / ceiling grid layers (avoid double-walls from RCP overlays)
const RCP_LAYER_RE =
  /(?:^|[-_. ])(?:reflected[-_ ]?ceiling|rcp|a-clng|a-ceil|ceil(?:ing)?[-_ ]?(?:grid|plan|patt|wall|panel|outline)|clg[-_ ]?grid)(?:$|[-_. ])|吊顶|天花/i;

// 4) Glazing / Glass Partition / Curtain Wall layers
const GLAZING_LAYER_RE =
  /(?:^|[-_. ])(?:a-wall-glaz|glaz(?:ing|ed)?|glass|curtain[-_ ]?wall|storefront|vitr(?:age|ine)?|mullion)(?:$|[-_. ])|玻璃|幕墙/i;

// 5) Architectural Wall layers (used for island scoring & wall-layer protection)
const WALL_LAYER_RE =
  /(?:^|[-_. ])(?:wall|walls|partition|part|mur|concwall|masonry|curve[-_ ]?wall)(?:$|[-_. ])|剪力墙|坡道墙|墙/i;

// Protected architectural keywords — never hidden as MEP even if combined
const PROTECTED_ARCH_RE =
  /(?:wall|door|wind(?:ow)?|glaz|glass|furn|wc\b|sink|shower|bath|sanit|stair|col(?:umn)?|room|floor|slab)/i;

const PLAN_TITLE_RE =
  /\b(furniture\s*(?:layout|plan)|ff&e\s*(?:layout|plan)|floor\s*plan|ground\s*floor|first\s*floor|second\s*floor|partition(?:\s*&\s*setting[- ]?out)?\s*plan|setting[- ]?out\s*plan|layout\s*plan|ga\s*plan|general\s*arrangement|mezzanine|basement|level\s*\d|a-10[12])\b/i;

const FURNITURE_PLAN_RE = /\b(furniture|ff&e|ff\s*&\s*e|seating|fixture\s*layout|a-102)\b/i;

const NOT_PLAN_TITLE_RE =
  /\b(elevations?|sections?|details?|joinery|cutting\s*list|millwork|schedules?|reflected\s*ceiling|rcp|ceiling\s*plan|roof\s*plan|site\s*plan|cover\s*sheet|title\s*sheet|drawing\s*list|general\s*notes|a-103|a-20\d|a-30\d|ie-10\d|j-10\d)\b/i;

const LEGEND_OR_SCHEDULE_TEXT_RE = /\b(legend|schedule\s+of|sr\.?\s*no\.?|visual\s+representation|revision\s+history|general\s+notes|drawing\s+register)\b/i;

const NICE_SCALES = [10, 15, 20, 25, 40, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000];

export function isTitleBlockLayerName(name) {
  const s = String(name || '').trim();
  if (!s || s === '0') return false;
  return TITLE_BLOCK_LAYER_RE.test(s) || TITLE_BLOCK_SUBSTRING_RE.test(s);
}

// 6) Semantic CAD BLOCK / INSERT classifier (English + International architectural block libraries)
const NON_SEMANTIC_BLOCK_RE =
  /^(?:\*|[a-z]\$c[0-9a-f]+|dim|arrow|tick|dot|north|grid|axis|bubble|tag|callout|title|ttlb|border|stamp|logo|rev|scale|note|legend|section|elev|hatch|xref|ref)/i;

const CAD_BLOCK_RULES = [
  // Sanitary fittings (highest BOQ precision value!)
  { re: /(?:^|[-_. ])(?:wc|w\.c|toilet|commode|water[-_ ]?closet|bidet|wc[-_ ]?wall|wc[-_ ]?floor)(?:$|[-_. 0-9])|座便|马桶|inodoro|مرحاض/i, category: 'sanitary', kind: 'sanitary', subtype: 'wc', label: 'Wall-Hung WC', defW: 0.42, defD: 0.62 },
  { re: /(?:^|[-_. ])(?:urinal)(?:$|[-_. 0-9])|小便/i, category: 'sanitary', kind: 'sanitary', subtype: 'urinal', label: 'Urinal', defW: 0.38, defD: 0.36 },
  { re: /(?:^|[-_. ])(?:wash[-_ ]?basin|hand[-_ ]?basin|basin|lavatory|vanity[-_ ]?sink|whb|sink)(?:$|[-_. 0-9])|洗手|台盆|lavabo/i, category: 'sanitary', kind: 'sanitary', subtype: 'basin', label: 'Wash Basin', defW: 0.55, defD: 0.45 },
  { re: /(?:^|[-_. ])(?:bath[-_ ]?tub|bathtub|jacuzzi|whirlpool)(?:$|[-_. 0-9])|浴缸|ba[ñn]era/i, category: 'sanitary', kind: 'sanitary', subtype: 'bathtub', label: 'Bathtub', defW: 1.7, defD: 0.78 },
  { re: /(?:^|[-_. ])(?:shower(?:[-_ ]?(?:tray|stall|enclosure|cubicle))?)(?:$|[-_. 0-9])|淋浴|ducha/i, category: 'sanitary', kind: 'sanitary', subtype: 'shower', label: 'Shower Enclosure', defW: 0.95, defD: 0.95 },
  // Sleeping / hospitality
  { re: /(?:^|[-_. ])(?:king[-_ ]?bed|queen[-_ ]?bed|double[-_ ]?bed|master[-_ ]?bed)(?:$|[-_. 0-9])|双人床/i, category: 'furniture', kind: 'bed', subtype: 'double-bed', label: 'Double Bed', defW: 1.8, defD: 2.05 },
  { re: /(?:^|[-_. ])(?:single[-_ ]?bed|twin[-_ ]?bed|bunk[-_ ]?bed|bed)(?:$|[-_. 0-9])|单人床|cama/i, category: 'furniture', kind: 'bed', subtype: 'single-bed', label: 'Single Bed', defW: 1.0, defD: 2.05 },
  { re: /(?:^|[-_. ])(?:bedside|night[-_ ]?stand|night[-_ ]?table)(?:$|[-_. 0-9])|床头柜/i, category: 'furniture', kind: 'table', subtype: 'bedside-table', label: 'Bedside Table', defW: 0.52, defD: 0.48 },
  // Seating & lounge
  { re: /(?:^|[-_. ])(?:banquette|booth[-_ ]?seat)(?:$|[-_. 0-9])/i, category: 'furniture', kind: 'sofa', subtype: 'banquette', label: 'Built-in Banquette', defW: 2.0, defD: 0.75 },
  { re: /(?:^|[-_. ])(?:sofa|couch|settee|loveseat|sectional)(?:$|[-_. 0-9])|沙发/i, category: 'furniture', kind: 'sofa', subtype: 'sofa', label: 'Lounge Sofa', defW: 1.8, defD: 0.85 },
  { re: /(?:^|[-_. ])(?:arm[-_ ]?chair|lounge[-_ ]?chair|easy[-_ ]?chair|club[-_ ]?chair)(?:$|[-_. 0-9])/i, category: 'furniture', kind: 'seat', subtype: 'armchair', label: 'Lounge Armchair', defW: 0.85, defD: 0.82 },
  { re: /(?:^|[-_. ])(?:bar[-_ ]?stool|stool)(?:$|[-_. 0-9])|吧椅/i, category: 'furniture', kind: 'seat', subtype: 'stool', label: 'Bar Stool', defW: 0.42, defD: 0.42 },
  { re: /(?:^|[-_. ])(?:chair|office[-_ ]?chair|task[-_ ]?chair|dining[-_ ]?chair|exec[-_ ]?chair)(?:$|[-_. 0-9])|椅|silla/i, category: 'furniture', kind: 'seat', subtype: 'chair', label: 'Chair', defW: 0.58, defD: 0.58 },
  // Storage & joinery
  { re: /(?:^|[-_. ])(?:wardrobe|closet|armoire)(?:$|[-_. 0-9])|衣柜/i, category: 'furniture', kind: 'storage', subtype: 'wardrobe', label: 'Wardrobe', defW: 1.2, defD: 0.6 },
  { re: /(?:^|[-_. ])(?:credenza|sideboard|cabinet|cupboard|locker|filing|bookcase|shelv)(?:$|[-_. 0-9])|书柜|文件柜/i, category: 'furniture', kind: 'storage', subtype: 'credenza', label: 'Storage Credenza', defW: 1.4, defD: 0.5 },
  // Desks, counters & tables
  { re: /(?:^|[-_. ])(?:reception(?:[-_ ]?(?:desk|counter))?|service[-_ ]?counter|bar[-_ ]?counter)(?:$|[-_. 0-9])|前台/i, category: 'furniture', kind: 'desk', subtype: 'reception-counter', label: 'Reception Counter', defW: 2.4, defD: 0.8 },
  { re: /(?:^|[-_. ])(?:conference|meeting[-_ ]?tab|board[-_ ]?room[-_ ]?tab)(?:$|[-_. 0-9])|会议桌/i, category: 'furniture', kind: 'table', subtype: 'meeting-table', label: 'Meeting Table', defW: 2.8, defD: 1.2 },
  { re: /(?:^|[-_. ])(?:dining[-_ ]?tab)(?:$|[-_. 0-9])|餐桌/i, category: 'furniture', kind: 'table', subtype: 'dining-table', label: 'Dining Table', defW: 1.6, defD: 0.9 },
  { re: /(?:^|[-_. ])(?:coffee[-_ ]?tab|tea[-_ ]?tab|side[-_ ]?tab)(?:$|[-_. 0-9])|茶几/i, category: 'furniture', kind: 'table', subtype: 'coffee-table', label: 'Coffee Table', defW: 0.85, defD: 0.65 },
  { re: /(?:^|[-_. ])(?:desk|workstation|exec[-_ ]?desk|office[-_ ]?desk)(?:$|[-_. 0-9])|办公桌|escritorio/i, category: 'furniture', kind: 'desk', subtype: 'desk', label: 'Workstation Desk', defW: 1.6, defD: 0.8 },
  // AV & Kitchen
  { re: /(?:^|[-_. ])(?:tv|television|monitor|display[-_ ]?screen)(?:$|[-_. 0-9])|电视/i, category: 'furniture', kind: 'screen', subtype: 'screen', label: 'Wall-Mounted Display', defW: 1.45, defD: 0.15 },
  { re: /(?:^|[-_. ])(?:kitchen|cooktop|stove|range|fridge|refrigerator|pantry[-_ ]?unit)(?:$|[-_. 0-9])|炉灶|冰箱/i, category: 'furniture', kind: 'fixture', subtype: 'kitchen-unit', label: 'Kitchen Unit', defW: 1.2, defD: 0.65 },
  // Structural columns
  { re: /(?:^|[-_. ])(?:col(?:umn)?|pillar|stanchion)(?:$|[-_. 0-9])|柱/i, category: 'column', kind: 'column', subtype: 'column', label: 'Structural Column', defW: 0.45, defD: 0.45 },
];

export function classifyCadBlockName(blockName, layer = '') {
  const name = String(blockName || '').trim();
  if (!name || name.length < 2 || NON_SEMANTIC_BLOCK_RE.test(name)) return null;
  const layCat = classifyCadLayer(layer);
  if (layCat === 'titleBlock' || layCat === 'mep' || layCat === 'rcp') return null;

  for (const rule of CAD_BLOCK_RULES) {
    if (rule.re.test(name)) {
      // Avoid mistaking furniture/text layers for structural columns
      if (rule.category === 'column' && /(?:furn|text|anno|dim|grid|axis|door|wind)/i.test(layer)) {
        continue;
      }
      return {
        category: rule.category,
        kind: rule.kind,
        subtype: rule.subtype,
        label: rule.label,
        defW: rule.defW,
        defD: rule.defD,
      };
    }
  }
  return null;
}

export function classifyCadLayer(name) {
  const s = String(name || '').trim();
  if (!s || s === '0') return 'generic';
  if (isTitleBlockLayerName(s)) return 'titleBlock';
  if (RCP_LAYER_RE.test(s)) return 'rcp';
  if (GLAZING_LAYER_RE.test(s)) return 'glazing';
  if (MEP_LAYER_RE.test(s) && !PROTECTED_ARCH_RE.test(s)) return 'mep';
  if (WALL_LAYER_RE.test(s)) return 'wall';
  return 'generic';
}

function cleanDxfText(raw) {
  return String(raw || '')
    .replace(/\\P/gi, ' ')
    .replace(/\\[A-Za-z][^;]*;/g, '')
    .replace(/[{}]/g, '')
    .replace(/%%[cdpuo]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseExplicitScaleFromText(texts) {
  for (const t of texts) {
    const m = /\bscale\s*[:=]?\s*1\s*[:/]\s*(\d{1,4})\b/i.exec(t) || /\b1\s*:\s*(\d{1,4})\s*(?:@|\(|at)/i.exec(t);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n >= 5 && n <= 2000) return n;
    }
  }
  return null;
}

/** Midpoint of a bulged polyline segment from p0 to p1. */
function bulgedMidpoint(p0, p1, bulge) {
  const mx = (p0.x + p1.x) * 0.5;
  const my = (p0.y + p1.y) * 0.5;
  if (!bulge || Math.abs(bulge) < 1e-4) return { x: mx, y: my };
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-6) return { x: mx, y: my };
  // Sagitta s = bulge * chord / 2, directed along right-hand normal (dy/chord, -dx/chord) for bulge > 0 (CCW)
  const sag = (bulge * chord) * 0.5;
  return {
    x: mx + (dy / chord) * sag,
    y: my - (dx / chord) * sag,
  };
}

/**
 * Projects Model-Space glazing segments (`cadGlazingRaw`) into exact MuPDF PDF point
 * coordinates `(x, y)` (top-down Y) for either a Paper-Space layout viewport or a
 * Model-Space ISO A1 landscape centered window plot.
 */
export function projectGlazingSegmentsForSheet(cadGlazingRaw, sheet, unitToMm) {
  if (!Array.isArray(cadGlazingRaw) || cadGlazingRaw.length === 0 || !sheet) return [];

  let toPdf;
  let clipMinX = -Infinity, clipMinY = -Infinity, clipMaxX = Infinity, clipMaxY = Infinity;

  if (sheet.layout === 'Model' && sheet.modelPlotWindow && sheet.scaleDenominator) {
    const [[wx0, wy0], [wx1, wy1]] = sheet.modelPlotWindow;
    const winCx = (wx0 + wx1) * 0.5;
    const winCy = (wy0 + wy1) * 0.5;
    const paperW = 841.0; // ISO A1 landscape mm
    const paperH = 594.0;
    const mmPerModel = unitToMm / sheet.scaleDenominator;
    clipMinX = wx0; clipMinY = wy0; clipMaxX = wx1; clipMaxY = wy1;
    toPdf = (x, y) => {
      const pxMm = paperW * 0.5 + (x - winCx) * mmPerModel;
      const pyMm = paperH * 0.5 + (y - winCy) * mmPerModel;
      return { x: +(pxMm * PT_PER_MM).toFixed(2), y: +((paperH - pyMm) * PT_PER_MM).toFixed(2) };
    };
  } else if (sheet.viewportTransform) {
    const vt = sheet.viewportTransform;
    const mmPerModel = vt.paperH / vt.viewHeight;
    const halfModelH = vt.viewHeight * 0.5;
    const halfModelW = (vt.paperW / Math.max(1e-6, vt.paperH)) * halfModelH;
    clipMinX = vt.viewCx - halfModelW * 1.05;
    clipMaxX = vt.viewCx + halfModelW * 1.05;
    clipMinY = vt.viewCy - halfModelH * 1.05;
    clipMaxY = vt.viewCy + halfModelH * 1.05;
    toPdf = (x, y) => {
      const pxMm = vt.paperCx + (x - vt.viewCx) * mmPerModel;
      const pyMm = vt.paperCy + (y - vt.viewCy) * mmPerModel;
      return { x: +(pxMm * PT_PER_MM).toFixed(2), y: +((vt.pageHeightMm - pyMm) * PT_PER_MM).toFixed(2) };
    };
  } else {
    return [];
  }

  const out = [];
  for (const g of cadGlazingRaw) {
    const inWin =
      (g.ax >= clipMinX && g.ax <= clipMaxX && g.ay >= clipMinY && g.ay <= clipMaxY) ||
      (g.bx >= clipMinX && g.bx <= clipMaxX && g.by >= clipMinY && g.by <= clipMaxY);
    if (!inWin) continue;
    const a = toPdf(g.ax, g.ay);
    const b = toPdf(g.bx, g.by);
    const m = g.curved && Number.isFinite(g.mx) && Number.isFinite(g.my)
      ? toPdf(g.mx, g.my)
      : { x: +((a.x + b.x) * 0.5).toFixed(2), y: +((a.y + b.y) * 0.5).toFixed(2) };
    out.push({
      ax: a.x,
      ay: a.y,
      bx: b.x,
      by: b.y,
      mx: m.x,
      my: m.y,
      curved: Boolean(g.curved),
      layer: g.layer,
    });
    if (out.length >= 2500) break;
  }
  return out;
}

/**
 * Projects Model-Space semantic CAD `INSERT` blocks (`cadBlocksRaw`) into exact MuPDF PDF
 * point coordinates `(cx, cy)` for either a Paper-Space layout viewport or a Model-Space
 * ISO A1 landscape centered window plot.
 */
export function projectCadBlocksForSheet(cadBlocksRaw, sheet, unitToMm) {
  if (!Array.isArray(cadBlocksRaw) || cadBlocksRaw.length === 0 || !sheet) return [];

  let toPdf;
  let clipMinX = -Infinity, clipMinY = -Infinity, clipMaxX = Infinity, clipMaxY = Infinity;

  if (sheet.layout === 'Model' && sheet.modelPlotWindow && sheet.scaleDenominator) {
    const [[wx0, wy0], [wx1, wy1]] = sheet.modelPlotWindow;
    const winCx = (wx0 + wx1) * 0.5;
    const winCy = (wy0 + wy1) * 0.5;
    const paperW = 841.0;
    const paperH = 594.0;
    const mmPerModel = unitToMm / sheet.scaleDenominator;
    clipMinX = wx0; clipMinY = wy0; clipMaxX = wx1; clipMaxY = wy1;
    toPdf = (x, y) => {
      const pxMm = paperW * 0.5 + (x - winCx) * mmPerModel;
      const pyMm = paperH * 0.5 + (y - winCy) * mmPerModel;
      return { x: +(pxMm * PT_PER_MM).toFixed(2), y: +((paperH - pyMm) * PT_PER_MM).toFixed(2) };
    };
  } else if (sheet.viewportTransform) {
    const vt = sheet.viewportTransform;
    const mmPerModel = vt.paperH / vt.viewHeight;
    const halfModelH = vt.viewHeight * 0.5;
    const halfModelW = (vt.paperW / Math.max(1e-6, vt.paperH)) * halfModelH;
    clipMinX = vt.viewCx - halfModelW * 1.03;
    clipMaxX = vt.viewCx + halfModelW * 1.03;
    clipMinY = vt.viewCy - halfModelH * 1.03;
    clipMaxY = vt.viewCy + halfModelH * 1.03;
    toPdf = (x, y) => {
      const pxMm = vt.paperCx + (x - vt.viewCx) * mmPerModel;
      const pyMm = vt.paperCy + (y - vt.viewCy) * mmPerModel;
      return { x: +(pxMm * PT_PER_MM).toFixed(2), y: +((vt.pageHeightMm - pyMm) * PT_PER_MM).toFixed(2) };
    };
  } else {
    return [];
  }

  const out = [];
  for (const blk of cadBlocksRaw) {
    if (blk.wx < clipMinX || blk.wx > clipMaxX || blk.wy < clipMinY || blk.wy > clipMaxY) continue;
    const p = toPdf(blk.wx, blk.wy);
    out.push({
      cx: p.x,
      cy: p.y,
      widthM: blk.widthM,
      depthM: blk.depthM,
      angleRad: blk.angleRad,
      hasExtents: blk.hasExtents,
      blockName: blk.blockName,
      layer: blk.layer,
      category: blk.category,
      kind: blk.kind,
      subtype: blk.subtype,
      label: blk.label,
    });
    if (out.length >= 1500) break;
  }
  return out;
}

/**
 * Spatial 2D island clustering for Model-Space-only DWGs (separates Floor Plan vs
 * Elevation vs Legend/Schedule tables drawn side-by-side in Model Space).
 */
function clusterModelSpaceIslands(entityBoxes, modelTexts, unitToMm) {
  if (entityBoxes.length < 12) return [];

  // Trim extreme stray origin/reference outliers (e.g. a single point at (0,0) when the real
  // building sits at x=484000) using robust [p5..p95] core quantiles before gridding!
  const midXs = entityBoxes.map((b) => (b.minX + b.maxX) * 0.5).sort((a, b) => a - b);
  const midYs = entityBoxes.map((b) => (b.minY + b.maxY) * 0.5).sort((a, b) => a - b);
  const p05X = midXs[Math.floor(midXs.length * 0.05)];
  const p95X = midXs[Math.min(midXs.length - 1, Math.floor(midXs.length * 0.95))];
  const p05Y = midYs[Math.floor(midYs.length * 0.05)];
  const p95Y = midYs[Math.min(midYs.length - 1, Math.floor(midYs.length * 0.95))];
  const coreSpanX = Math.max(10, p95X - p05X);
  const coreSpanY = Math.max(10, p95Y - p05Y);
  const corePadX = coreSpanX * 2.5;
  const corePadY = coreSpanY * 2.5;
  const inlierBoxes = entityBoxes.filter((b) => {
    const mx = (b.minX + b.maxX) * 0.5;
    const my = (b.minY + b.maxY) * 0.5;
    return mx >= p05X - corePadX && mx <= p95X + corePadX && my >= p05Y - corePadY && my <= p95Y + corePadY;
  });
  const baseBoxes = inlierBoxes.length >= 10 ? inlierBoxes : entityBoxes;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of baseBoxes) {
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);

  // Exclude giant full-model border frames AND dimension/text annotation layers from bridging
  // separate side-by-side floor plans in Model Space!
  const DIM_OR_ANNO_LAYER_RE = /(?:^|[-_. ])(?:dim(?:ension)?|cota|anno|text|txt|note|grid|axis|water[-_ ]?main)(?:$|[-_. ])/i;
  const inner = baseBoxes.filter(
    (b) =>
      !((b.maxX - b.minX) >= 0.82 * spanX && (b.maxY - b.minY) >= 0.82 * spanY) &&
      !DIM_OR_ANNO_LAYER_RE.test(b.layer),
  );
  if (inner.length < 10) return [];

  // Recompute bounds over non-border, non-dim entities
  minX = Infinity; minY = Infinity; maxX = -Infinity; maxY = -Infinity;
  for (const b of inner) {
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  const iSpanX = Math.max(1, maxX - minX);
  const iSpanY = Math.max(1, maxY - minY);
  const cols = 160;
  const rows = Math.max(40, Math.min(160, Math.round((iSpanY / iSpanX) * cols)));
  const cellW = iSpanX / cols;
  const cellH = iSpanY / rows;

  // Gap tolerance: bridge internal rooms (up to ~1.5% of span, max 2.0 m) without merging separate views
  const maxGapCad = Math.min(2000 / Math.max(0.01, unitToMm), Math.max(iSpanX, iSpanY) * 0.015);
  const padC = Math.max(0, Math.min(2, Math.floor(maxGapCad / Math.max(1e-6, cellW))));
  const padR = Math.max(0, Math.min(2, Math.floor(maxGapCad / Math.max(1e-6, cellH))));

  const grid = new Int32Array(cols * rows);
  for (const b of inner) {
    // Skip single ultra-long stray construction/road lines (> 35% of span) from bridging islands
    if ((b.maxX - b.minX) > 0.35 * iSpanX || (b.maxY - b.minY) > 0.35 * iSpanY) continue;
    const c0 = Math.max(0, Math.floor((b.minX - minX) / cellW) - padC);
    const c1 = Math.min(cols - 1, Math.floor((b.maxX - minX) / cellW) + padC);
    const r0 = Math.max(0, Math.floor((b.minY - minY) / cellH) - padR);
    const r1 = Math.min(rows - 1, Math.floor((b.maxY - minY) / cellH) + padR);
    for (let r = r0; r <= r1; r++) {
      const rowOff = r * cols;
      for (let c = c0; c <= c1; c++) grid[rowOff + c] = 1;
    }
  }

  // BFS connected components on grid
  const compId = new Int32Array(cols * rows);
  let nextComp = 0;
  const queue = [];
  for (let idx = 0; idx < grid.length; idx++) {
    if (grid[idx] !== 1 || compId[idx] !== 0) continue;
    nextComp++;
    compId[idx] = nextComp;
    queue.length = 0;
    queue.push(idx);
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      const r = Math.floor(cur / cols);
      const c = cur - r * cols;
      const nbs = [
        r > 0 ? cur - cols : -1,
        r + 1 < rows ? cur + cols : -1,
        c > 0 ? cur - 1 : -1,
        c + 1 < cols ? cur + 1 : -1,
      ];
      for (const nb of nbs) {
        if (nb >= 0 && grid[nb] === 1 && compId[nb] === 0) {
          compId[nb] = nextComp;
          queue.push(nb);
        }
      }
    }
  }
  if (nextComp <= 1) return [];

  // Aggregate real entity stats per island
  const islands = Array.from({ length: nextComp }, () => ({
    count: 0,
    wallCount: 0,
    glazCount: 0,
    arcCount: 0,
    blockCount: 0,
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    texts: [],
  }));

  for (const b of inner) {
    if ((b.maxX - b.minX) > 0.55 * iSpanX && (b.maxY - b.minY) < 0.03 * iSpanY) continue;
    if ((b.maxY - b.minY) > 0.55 * iSpanY && (b.maxX - b.minX) < 0.03 * iSpanX) continue;
    const cx = Math.max(0, Math.min(cols - 1, Math.floor((((b.minX + b.maxX) * 0.5) - minX) / cellW)));
    const cy = Math.max(0, Math.min(rows - 1, Math.floor((((b.minY + b.maxY) * 0.5) - minY) / cellH)));
    const cid = compId[cy * cols + cx];
    if (!cid) continue;
    const isl = islands[cid - 1];
    isl.count++;
    if (b.cat === 'wall') isl.wallCount++;
    if (b.cat === 'glazing') isl.glazCount++;
    if (b.isArc) isl.arcCount++;
    if (b.isBlock) isl.blockCount++;
    if (b.minX < isl.minX) isl.minX = b.minX;
    if (b.minY < isl.minY) isl.minY = b.minY;
    if (b.maxX > isl.maxX) isl.maxX = b.maxX;
    if (b.maxY > isl.maxY) isl.maxY = b.maxY;
  }

  for (const t of modelTexts) {
    const cx = Math.max(0, Math.min(cols - 1, Math.floor((t.x - minX) / cellW)));
    const cy = Math.max(0, Math.min(rows - 1, Math.floor((t.y - minY) / cellH)));
    const cid = compId[cy * cols + cx];
    if (cid && islands[cid - 1].texts.length < 40) islands[cid - 1].texts.push(t.text);
  }

  const totalInner = inner.length;
  const meaningful = islands
    .filter((isl) => {
      if (isl.count < Math.max(12, totalInner * 0.04)) return false;
      const wMm = (isl.maxX - isl.minX) * unitToMm;
      const hMm = (isl.maxY - isl.minY) * unitToMm;
      if (Math.max(wMm, hMm) < 3500 || Math.min(wMm, hMm) < 2000) return false;
      const joinedTxt = isl.texts.join(' ');
      // Exclude detached Legend / Schedule / General Notes tables
      const isLegendOrSchedule =
        LEGEND_OR_SCHEDULE_TEXT_RE.test(joinedTxt) && isl.wallCount < 5 && isl.arcCount < 4;
      if (isLegendOrSchedule) return false;
      return true;
    })
    .map((isl) => {
      const joinedTxt = isl.texts.join(' ');
      const hasRoomWords = /\b(bed(?:room)?|living|drawing|kitchen|bath|toilet|dining|dinning|office|meeting|lobby|lounge|corridor|reception|porch|hall|store|laundry)\b/i.test(joinedTxt);
      const isElevOrSect = /\b(elevation|section|detail)\b/i.test(joinedTxt) && !hasRoomWords;
      const score =
        isl.count +
        isl.wallCount * 8 +
        isl.glazCount * 6 +
        isl.arcCount * 12 +
        isl.blockCount * 5 +
        (hasRoomWords ? 200 : 0) -
        (isElevOrSect ? 500 : 0);
      return { ...isl, score, hasRoomWords, isElevOrSect };
    })
    .sort((a, b) => b.score - a.score);

  // Only keep islands that are at least 18% as rich as the top island (drops small detached tables/details)
  if (meaningful.length === 0) return [];
  const topScore = Math.max(1, meaningful[0].score);
  return meaningful.filter((m, idx) => idx === 0 || (m.score >= topScore * 0.18 && !m.isElevOrSect));
}

/**
 * Full single-pass ASCII DXF analyzer for native DWG/DXF import.
 */
export function analyzeDxfForImport(dxfText, info = null, layoutList = []) {
  const lines = String(dxfText || '').split(/\r?\n/);
  let section = '';
  let inHeaderVar = '';
  let insunits = 0;
  let lunits = 0;
  let measurement = -1;

  let inBlock = false;
  let curBlockName = '';
  let curEntity = null;

  const modelLayerStats = new Map();
  let totalModelEntities = 0;
  const modelLargeRects = [];
  const modelEntityBoxes = [];
  const modelTexts = [];
  const arcRadii = [];
  const cadGlazingRaw = [];
  const blockDefs = new Map(); // blockName -> { baseX, baseY, minX, minY, maxX, maxY, hasPts }
  const modelInsertsRaw = [];

  const viewportsByHandle = new Map();
  const textsByBlock = new Map();
  const textsByLayoutName = new Map();
  const blockHandles = new Map();

  const pushText = (map, key, txt) => {
    if (!key || !txt) return;
    const clean = cleanDxfText(txt);
    if (clean.length < 3 || clean.length > 120) return;
    let arr = map.get(key);
    if (!arr) {
      arr = [];
      map.set(key, arr);
    }
    arr.push(clean);
  };

  const addModelPoint = (layer, x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    let st = modelLayerStats.get(layer);
    if (!st) {
      st = { count: 0, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      modelLayerStats.set(layer, st);
    }
    if (x < st.minX) st.minX = x;
    if (y < st.minY) st.minY = y;
    if (x > st.maxX) st.maxX = x;
    if (y > st.maxY) st.maxY = y;
  };

  const flushEntity = () => {
    if (!curEntity) return;
    const e = curEntity;
    curEntity = null;

    const isPaperSpaceBlock = inBlock && /^\*paper_space/i.test(curBlockName);
    const isNamedDefBlock = inBlock && curBlockName && !curBlockName.startsWith('*');
    const isModelSpace = !inBlock && e.paperSpace !== 1;
    const isPaperSpace = isPaperSpaceBlock || (!inBlock && e.paperSpace === 1);

    // Accumulate local geometry bounds for named CAD block definitions (`BLOCKS` section)
    if (isNamedDefBlock) {
      let def = blockDefs.get(curBlockName);
      if (!def) {
        def = { baseX: 0, baseY: 0, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, hasPts: false };
        blockDefs.set(curBlockName, def);
      }
      const addDefPt = (px, py) => {
        if (!Number.isFinite(px) || !Number.isFinite(py)) return;
        if (px < def.minX) def.minX = px;
        if (py < def.minY) def.minY = py;
        if (px > def.maxX) def.maxX = px;
        if (py > def.maxY) def.maxY = py;
        def.hasPts = true;
      };
      if (e.pts.length > 0) {
        for (const p of e.pts) addDefPt(p.x, p.y);
      } else if (Number.isFinite(e.x10) && Number.isFinite(e.y20)) {
        const r = e.type === 'CIRCLE' || e.type === 'ARC' ? Math.abs(e.f40 || 0) : 0;
        addDefPt(e.x10 - r, e.y20 - r);
        addDefPt(e.x10 + r, e.y20 + r);
        if (Number.isFinite(e.x11) && Number.isFinite(e.y21)) addDefPt(e.x11, e.y21);
      }
      return;
    }

    if (e.type === 'VIEWPORT') {
      const handle = (e.handle || '').toUpperCase();
      if (handle) {
        const viewCx = (Number.isFinite(e.x17) ? e.x17 : 0) + (Number.isFinite(e.x12) ? e.x12 : 0);
        const viewCy = (Number.isFinite(e.y27) ? e.y27 : 0) + (Number.isFinite(e.y22) ? e.y22 : 0);
        viewportsByHandle.set(handle, {
          handle,
          layer: e.layer || '0',
          layoutName: e.layoutName || '',
          blockName: inBlock ? curBlockName : '',
          vpId: e.vpId ?? 0,
          paperCx: e.x10 ?? 0,
          paperCy: e.y20 ?? 0,
          paperW: e.f40 ?? 0,
          paperH: e.f41 ?? 0,
          viewCx,
          viewCy,
          viewHeight: e.f45 ?? 0,
        });
        if (isPaperSpaceBlock) {
          let set = blockHandles.get(curBlockName);
          if (!set) {
            set = new Set();
            blockHandles.set(curBlockName, set);
          }
          set.add(handle);
        }
      }
      return;
    }

    if (isPaperSpace && (e.type === 'TEXT' || e.type === 'MTEXT')) {
      const fullText = (e.textParts || []).join('') + (e.text || '');
      if (e.layoutName) pushText(textsByLayoutName, e.layoutName, fullText);
      else if (isPaperSpaceBlock) pushText(textsByBlock, curBlockName, fullText);
      else pushText(textsByBlock, '__ACTIVE_PAPERSPACE__', fullText);
      return;
    }

    if (isModelSpace) {
      const layer = e.layer || '0';
      const cat = classifyCadLayer(layer);
      let st = modelLayerStats.get(layer);
      if (!st) {
        st = { count: 0, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        modelLayerStats.set(layer, st);
      }
      st.count += 1;
      totalModelEntities += 1;

      if ((e.type === 'TEXT' || e.type === 'MTEXT') && Number.isFinite(e.x10) && Number.isFinite(e.y20)) {
        const clean = cleanDxfText((e.textParts || []).join('') + (e.text || ''));
        if (clean.length >= 2 && modelTexts.length < 4000) {
          modelTexts.push({ x: e.x10, y: e.y20, text: clean, layer });
        }
      }

      if (e.type === 'ARC' && Number.isFinite(e.f40) && e.f40 > 0.3 && e.f40 < 2000 && arcRadii.length < 500) {
        arcRadii.push(e.f40);
      }

      if (e.type === 'INSERT' && e.blockName && Number.isFinite(e.x10) && Number.isFinite(e.y20) && modelInsertsRaw.length < 4000) {
        modelInsertsRaw.push({
          blockName: e.blockName,
          layer,
          ix: e.x10,
          iy: e.y20,
          sx: Number.isFinite(e.f41) && Math.abs(e.f41) > 1e-4 ? e.f41 : 1,
          sy: Number.isFinite(e.f42) && Math.abs(e.f42) > 1e-4 ? e.f42 : 1,
          rotDeg: Number.isFinite(e.f50) ? e.f50 : 0,
        });
      }

      // Extract native glazing geometry from glazing layers (`A-WALL-GLAZ`, `A-GLASS`, `GLAZING`, `3T_GLASS`, ...)
      if (cat === 'glazing' && cadGlazingRaw.length < 4000) {
        if (e.type === 'LINE' && Number.isFinite(e.x10) && Number.isFinite(e.y20) && Number.isFinite(e.x11) && Number.isFinite(e.y21)) {
          cadGlazingRaw.push({ ax: e.x10, ay: e.y20, bx: e.x11, by: e.y21, curved: false, layer });
        } else if (e.type === 'LWPOLYLINE' && e.pts.length >= 2) {
          const closed = Boolean(e.flags & 1);
          const segCount = closed ? e.pts.length : e.pts.length - 1;
          for (let k = 0; k < segCount; k++) {
            const p0 = e.pts[k];
            const p1 = e.pts[(k + 1) % e.pts.length];
            const bulge = p0.bulge || 0;
            const curved = Math.abs(bulge) > 0.02;
            const mid = bulgedMidpoint(p0, p1, bulge);
            cadGlazingRaw.push({
              ax: p0.x,
              ay: p0.y,
              bx: p1.x,
              by: p1.y,
              mx: mid.x,
              my: mid.y,
              curved,
              layer,
            });
          }
        } else if (e.type === 'ARC' && Number.isFinite(e.x10) && Number.isFinite(e.y20) && Number.isFinite(e.f40) && e.f40 > 0) {
          const a0 = ((e.f50 ?? 0) * Math.PI) / 180;
          let a1 = ((e.f51 ?? 360) * Math.PI) / 180;
          if (a1 <= a0) a1 += Math.PI * 2;
          const am = (a0 + a1) * 0.5;
          cadGlazingRaw.push({
            ax: e.x10 + Math.cos(a0) * e.f40,
            ay: e.y20 + Math.sin(a0) * e.f40,
            bx: e.x10 + Math.cos(a1) * e.f40,
            by: e.y20 + Math.sin(a1) * e.f40,
            mx: e.x10 + Math.cos(am) * e.f40,
            my: e.y20 + Math.sin(am) * e.f40,
            curved: true,
            layer,
          });
        }
      }

      let ex0 = Infinity, ey0 = Infinity, ex1 = -Infinity, ey1 = -Infinity;
      if (e.pts.length > 0) {
        for (const p of e.pts) {
          addModelPoint(layer, p.x, p.y);
          if (p.x < ex0) ex0 = p.x;
          if (p.y < ey0) ey0 = p.y;
          if (p.x > ex1) ex1 = p.x;
          if (p.y > ey1) ey1 = p.y;
        }
        if (e.type === 'LWPOLYLINE' && e.pts.length >= 4 && e.pts.length <= 6 && (e.flags & 1)) {
          const w = ex1 - ex0;
          const h = ey1 - ey0;
          if (w > 0 && h > 0) {
            modelLargeRects.push({ layer, minX: ex0, minY: ey0, maxX: ex1, maxY: ey1, w, h });
          }
        }
      } else if (Number.isFinite(e.x10) && Number.isFinite(e.y20)) {
        const r = e.type === 'CIRCLE' || e.type === 'ARC' ? Math.abs(e.f40 || 0) : 0;
        addModelPoint(layer, e.x10 - r, e.y20 - r);
        addModelPoint(layer, e.x10 + r, e.y20 + r);
        ex0 = e.x10 - r; ey0 = e.y20 - r; ex1 = e.x10 + r; ey1 = e.y20 + r;
        if (Number.isFinite(e.x11) && Number.isFinite(e.y21)) {
          addModelPoint(layer, e.x11, e.y21);
          if (e.x11 < ex0) ex0 = e.x11;
          if (e.y21 < ey0) ey0 = e.y21;
          if (e.x11 > ex1) ex1 = e.x11;
          if (e.y21 > ey1) ey1 = e.y21;
        }
      }

      if (Number.isFinite(ex0) && Number.isFinite(ey0) && modelEntityBoxes.length < 60000) {
        modelEntityBoxes.push({
          layer,
          cat,
          minX: ex0,
          minY: ey0,
          maxX: ex1,
          maxY: ey1,
          isArc: e.type === 'ARC',
          isBlock: e.type === 'INSERT',
        });
      }
    }
  };

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    const val = lines[i + 1] ?? '';
    const vTrim = val.trim();

    if (code === 0 && vTrim === 'SECTION') {
      flushEntity();
      if (i + 3 < lines.length && parseInt(lines[i + 2].trim(), 10) === 2) {
        section = (lines[i + 3] || '').trim().toUpperCase();
        i += 2;
      }
      continue;
    }
    if (code === 0 && vTrim === 'ENDSEC') {
      flushEntity();
      section = '';
      inBlock = false;
      curBlockName = '';
      continue;
    }

    if (section === 'HEADER') {
      if (code === 9) {
        inHeaderVar = vTrim;
      } else if (code === 70) {
        if (inHeaderVar === '$INSUNITS') insunits = parseInt(vTrim, 10) || 0;
        else if (inHeaderVar === '$LUNITS') lunits = parseInt(vTrim, 10) || 0;
        else if (inHeaderVar === '$MEASUREMENT') measurement = parseInt(vTrim, 10);
        inHeaderVar = '';
      }
      continue;
    }

    if (section === 'BLOCKS') {
      if (code === 0 && vTrim === 'BLOCK') {
        flushEntity();
        inBlock = true;
        curBlockName = '';
        continue;
      }
      if (code === 0 && vTrim === 'ENDBLK') {
        flushEntity();
        inBlock = false;
        curBlockName = '';
        continue;
      }
      if (inBlock && !curEntity) {
        if (code === 2) {
          curBlockName = vTrim;
          if (curBlockName && !curBlockName.startsWith('*') && !blockDefs.has(curBlockName)) {
            blockDefs.set(curBlockName, { baseX: 0, baseY: 0, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, hasPts: false });
          }
          continue;
        }
        if (curBlockName && !curBlockName.startsWith('*')) {
          const def = blockDefs.get(curBlockName);
          if (def && code === 10) def.baseX = parseFloat(vTrim) || 0;
          else if (def && code === 20) def.baseY = parseFloat(vTrim) || 0;
        }
      }
    }

    if (section === 'ENTITIES' || (section === 'BLOCKS' && inBlock && curBlockName && (/^\*paper_space/i.test(curBlockName) || !curBlockName.startsWith('*')))) {
      if (code === 0) {
        flushEntity();
        curEntity = {
          type: vTrim.toUpperCase(),
          layer: '0',
          handle: '',
          blockName: '',
          layoutName: '',
          paperSpace: 0,
          vpId: 0,
          flags: 0,
          x10: undefined,
          y20: undefined,
          x11: undefined,
          y21: undefined,
          x12: undefined,
          y22: undefined,
          x17: undefined,
          y27: undefined,
          f40: undefined,
          f41: undefined,
          f42: undefined,
          f45: undefined,
          f50: undefined,
          f51: undefined,
          text: '',
          textParts: [],
          pts: [],
          pendingX: undefined,
        };
        continue;
      }
      if (!curEntity) continue;
      if (code === 2 && curEntity.type === 'INSERT') curEntity.blockName = vTrim;
      else if (code === 5) curEntity.handle = vTrim;
      else if (code === 8) curEntity.layer = vTrim;
      else if (code === 67) curEntity.paperSpace = parseInt(vTrim, 10) || 0;
      else if (code === 69) curEntity.vpId = parseInt(vTrim, 10) || 0;
      else if (code === 70) curEntity.flags = parseInt(vTrim, 10) || 0;
      else if (code === 410) curEntity.layoutName = vTrim;
      else if (code === 1) curEntity.text = val;
      else if (code === 3) curEntity.textParts.push(val);
      else if (code === 10) {
        const n = parseFloat(vTrim);
        if (curEntity.type === 'LWPOLYLINE') curEntity.pendingX = n;
        else curEntity.x10 = n;
      } else if (code === 20) {
        const n = parseFloat(vTrim);
        if (curEntity.type === 'LWPOLYLINE') {
          if (Number.isFinite(curEntity.pendingX) && Number.isFinite(n)) {
            curEntity.pts.push({ x: curEntity.pendingX, y: n, bulge: 0 });
          }
          curEntity.pendingX = undefined;
        } else curEntity.y20 = n;
      } else if (code === 42) {
        if (curEntity.type === 'LWPOLYLINE' && curEntity.pts.length > 0) {
          curEntity.pts[curEntity.pts.length - 1].bulge = parseFloat(vTrim) || 0;
        } else if (curEntity.type === 'INSERT') {
          curEntity.f42 = parseFloat(vTrim);
        }
      } else if (code === 11) curEntity.x11 = parseFloat(vTrim);
      else if (code === 21) curEntity.y21 = parseFloat(vTrim);
      else if (code === 12) curEntity.x12 = parseFloat(vTrim);
      else if (code === 22) curEntity.y22 = parseFloat(vTrim);
      else if (code === 17) curEntity.x17 = parseFloat(vTrim);
      else if (code === 27) curEntity.y27 = parseFloat(vTrim);
      else if (code === 40) curEntity.f40 = parseFloat(vTrim);
      else if (code === 41) curEntity.f41 = parseFloat(vTrim);
      else if (code === 45) curEntity.f45 = parseFloat(vTrim);
      else if (code === 50) curEntity.f50 = parseFloat(vTrim);
      else if (code === 51) curEntity.f51 = parseFloat(vTrim);
    }
  }
  flushEntity();

  // ---- 1. Classify All CAD Layers Safely ----
  const allLayerNames = new Set([
    ...modelLayerStats.keys(),
    ...(Array.isArray(info?.layers) ? info.layers.map((l) => String(l.name || '')) : []),
  ]);
  const hiddenTitleBlockLayers = [];
  const hiddenMepLayers = [];
  const hiddenRcpLayers = [];
  const glazingLayers = [];
  const wallLayers = [];

  for (const name of allLayerNames) {
    if (!name || name === '0') continue;
    const cat = classifyCadLayer(name);
    const msCount = modelLayerStats.get(name)?.count ?? 0;
    const msShare = totalModelEntities > 0 ? msCount / totalModelEntities : 0;

    if (cat === 'glazing') {
      glazingLayers.push(name);
    } else if (cat === 'wall') {
      wallLayers.push(name);
    } else if (cat === 'titleBlock') {
      if (msShare < 0.35) hiddenTitleBlockLayers.push(name);
    } else if (cat === 'mep') {
      if (msShare < 0.35) hiddenMepLayers.push(name);
    } else if (cat === 'rcp') {
      if (msShare < 0.35) hiddenRcpLayers.push(name);
    }
  }

  const allHiddenLayers = [...hiddenTitleBlockLayers, ...hiddenMepLayers, ...hiddenRcpLayers];
  const hiddenSet = new Set(allHiddenLayers.map((s) => s.toLowerCase()));

  // ---- 2. Compute Clean Model-Space Bounds (Excluding Hidden Title-Block/MEP/RCP Layers) ----
  let rawMinX = Infinity, rawMinY = Infinity, rawMaxX = -Infinity, rawMaxY = -Infinity;
  let cleanMinX = Infinity, cleanMinY = Infinity, cleanMaxX = -Infinity, cleanMaxY = -Infinity;

  for (const [layer, st] of modelLayerStats.entries()) {
    if (!Number.isFinite(st.minX)) continue;
    if (st.minX < rawMinX) rawMinX = st.minX;
    if (st.minY < rawMinY) rawMinY = st.minY;
    if (st.maxX > rawMaxX) rawMaxX = st.maxX;
    if (st.maxY > rawMaxY) rawMaxY = st.maxY;
    if (!hiddenSet.has(layer.toLowerCase())) {
      if (st.minX < cleanMinX) cleanMinX = st.minX;
      if (st.minY < cleanMinY) cleanMinY = st.minY;
      if (st.maxX > cleanMaxX) cleanMaxX = st.maxX;
      if (st.maxY > cleanMaxY) cleanMaxY = st.maxY;
    }
  }
  if (!Number.isFinite(cleanMinX)) {
    cleanMinX = rawMinX; cleanMinY = rawMinY; cleanMaxX = rawMaxX; cleanMaxY = rawMaxY;
  }
  if (!Number.isFinite(cleanMinX) && Array.isArray(info?.extents) && info.extents.length === 2) {
    cleanMinX = Number(info.extents[0][0]) || 0;
    cleanMinY = Number(info.extents[0][1]) || 0;
    cleanMaxX = Number(info.extents[1][0]) || 10000;
    cleanMaxY = Number(info.extents[1][1]) || 10000;
  }

  const rawSpanX = Math.max(1, Number.isFinite(cleanMaxX) ? cleanMaxX - cleanMinX : 10000);
  const rawSpanY = Math.max(1, Number.isFinite(cleanMaxY) ? cleanMaxY - cleanMinY : 10000);
  const maxModelSpan = Math.max(rawSpanX, rawSpanY);

  let detectedModelBorder = false;
  for (const r of modelLargeRects) {
    if (hiddenSet.has(r.layer.toLowerCase())) continue;
    if (r.w >= 0.88 * rawSpanX && r.h >= 0.88 * rawSpanY) {
      detectedModelBorder = true;
      break;
    }
  }

  // ---- 3. Bulletproof CAD Drawing Units ($INSUNITS + $LUNITS + $MEASUREMENT + Door-Arc Radii) ----
  let units = 'mm';
  let unitToMm = 1.0;
  let unitsSource = 'insunits';

  if (INSUNITS_MAP[insunits]) {
    units = INSUNITS_MAP[insunits].units;
    unitToMm = INSUNITS_MAP[insunits].unitToMm;
  } else if (lunits === 4 || lunits === 3) {
    // AutoCAD Architectural (4) or Engineering (3) linear units -> native drawing unit is ALWAYS inches!
    units = 'in';
    unitToMm = 25.4;
    unitsSource = 'lunits-architectural';
  } else {
    unitsSource = 'inferred-geometry';
    const doorLike = arcRadii.filter((r) => r >= 0.5 && r <= 1400).sort((a, b) => a - b);
    const medArc = doorLike.length >= 2 ? doorLike[doorLike.length >> 1] : 0;
    if (measurement === 0 && medArc >= 22 && medArc <= 48 && maxModelSpan <= 30000) {
      units = 'in';
      unitToMm = 25.4;
    } else if (maxModelSpan > 0 && maxModelSpan <= 250) {
      units = 'm';
      unitToMm = 1000.0;
    } else if (maxModelSpan > 250 && maxModelSpan <= 1200 && !(medArc >= 22 && medArc <= 48)) {
      units = 'cm';
      unitToMm = 10.0;
    } else {
      units = 'mm';
      unitToMm = 1.0;
    }
  }

  // ---- 3b. Resolve Native Semantic CAD BLOCK / INSERT Symbols in Model Space ----
  const cadBlocksRaw = [];
  for (const ins of modelInsertsRaw) {
    if (hiddenSet.has(ins.layer.toLowerCase())) continue;
    const sem = classifyCadBlockName(ins.blockName, ins.layer);
    if (!sem) continue;
    const def = blockDefs.get(ins.blockName);
    const rad = (ins.rotDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    let wx = ins.ix;
    let wy = ins.iy;
    let widthM = sem.defW;
    let depthM = sem.defD;
    let hasExtents = false;
    if (def && def.hasPts && Number.isFinite(def.minX) && Number.isFinite(def.maxX)) {
      const localCx = (def.minX + def.maxX) * 0.5 - def.baseX;
      const localCy = (def.minY + def.maxY) * 0.5 - def.baseY;
      const sxLocal = localCx * ins.sx;
      const syLocal = localCy * ins.sy;
      wx = ins.ix + sxLocal * cos - syLocal * sin;
      wy = ins.iy + sxLocal * sin + syLocal * cos;
      const rawW = (def.maxX - def.minX) * Math.abs(ins.sx) * (unitToMm / 1000);
      const rawD = (def.maxY - def.minY) * Math.abs(ins.sy) * (unitToMm / 1000);
      if (rawW >= 0.12 && rawW <= 12 && rawD >= 0.12 && rawD <= 12) {
        widthM = Math.round(rawW * 1000) / 1000;
        depthM = Math.round(rawD * 1000) / 1000;
        hasExtents = true;
      }
    }
    // Skip implausibly huge blocks (e.g., an entire floor block named `BEDROOM_PLAN`)
    if (hasExtents && sem.category === 'column' && (widthM > 2.0 || depthM > 2.0)) continue;
    if (hasExtents && sem.category !== 'column' && (widthM > 8.0 || depthM > 8.0)) continue;
    cadBlocksRaw.push({
      wx,
      wy,
      widthM,
      depthM,
      angleRad: Math.round(rad * 10000) / 10000,
      hasExtents,
      blockName: ins.blockName.slice(0, 64),
      layer: ins.layer,
      category: sem.category,
      kind: sem.kind,
      subtype: sem.subtype,
      label: sem.label,
    });
    if (cadBlocksRaw.length >= 2500) break;
  }

  // ---- 4. Analyze Populated Paper-Space Layouts ----
  const populatedLayouts = [];
  const rawLayouts = Array.isArray(layoutList) ? layoutList : [];

  const rawTextsPerLayout = new Map();
  const repeatedLineCounts = new Map();
  let populatedCountForCommon = 0;

  for (const lay of rawLayouts) {
    const name = String(lay?.name || '').trim();
    if (!name || name.toLowerCase() === 'model') continue;
    const vpHandles = Array.isArray(lay.viewports) ? lay.viewports.map((h) => String(h).toUpperCase()) : [];
    const matchedVps = vpHandles
      .map((h) => viewportsByHandle.get(h))
      .filter((vp) => vp && vp.paperH > 1 && vp.viewHeight > 0.01);
    const isDefaultEmpty = /^layout\d+$/i.test(name) && matchedVps.length === 0;
    if (isDefaultEmpty || vpHandles.length === 0) continue;

    populatedCountForCommon++;
    const layTexts = [...(textsByLayoutName.get(name) || [])];
    let matchedAnyBlock = false;
    for (const [blkName, hSet] of blockHandles.entries()) {
      if (vpHandles.some((h) => hSet.has(h))) {
        layTexts.push(...(textsByBlock.get(blkName) || []));
        matchedAnyBlock = true;
      }
    }
    if (!matchedAnyBlock) {
      layTexts.push(...(textsByBlock.get('__ACTIVE_PAPERSPACE__') || []));
    }
    rawTextsPerLayout.set(name, layTexts);
    for (const uniqueLine of new Set(layTexts.map((t) => t.toLowerCase()))) {
      repeatedLineCounts.set(uniqueLine, (repeatedLineCounts.get(uniqueLine) ?? 0) + 1);
    }
  }
  const commonBoilerplate = new Set();
  if (populatedCountForCommon >= 3) {
    for (const [line, cnt] of repeatedLineCounts.entries()) {
      if (cnt > populatedCountForCommon / 2) commonBoilerplate.add(line);
    }
  }

  for (const lay of rawLayouts) {
    const name = String(lay?.name || '').trim();
    if (!name || name.toLowerCase() === 'model') continue;
    const vpHandles = Array.isArray(lay.viewports) ? lay.viewports.map((h) => String(h).toUpperCase()) : [];
    const matchedVps = vpHandles
      .map((h) => viewportsByHandle.get(h))
      .filter((vp) => vp && vp.paperH > 1 && vp.viewHeight > 0.01);

    const isDefaultGenericName = /^(?:layout|布局|presentaci[oó]n|pr[eé]sentation)\s*\d+$/i.test(name);
    if (vpHandles.length === 0) continue;
    if (isDefaultGenericName && matchedVps.length === 0) continue;

    const primaryVp = [...matchedVps].sort((a, b) => (b.paperW * b.paperH) - (a.paperW * a.paperH))[0] || null;
    const layTexts = rawTextsPerLayout.get(name) || [];

    const paperMmFactor = lay?.page?.paperMm === false ? 25.4 : 1.0;
    const rawPageW = Number(lay?.page?.widthMm) || 297;
    const rawPageH = Number(lay?.page?.heightMm) || 420;
    const pageHeightMm = lay?.page?.landscape ? Math.min(rawPageW, rawPageH) : Math.max(rawPageW, rawPageH);

    let scaleDenominator = null;
    let viewportTransform = null;
    if (primaryVp && primaryVp.paperH > 0 && primaryVp.viewHeight > 0) {
      const viewHeightMm = primaryVp.viewHeight * unitToMm;
      const paperHeightMm = primaryVp.paperH * paperMmFactor;
      const rawDenom = viewHeightMm / paperHeightMm;
      if (Number.isFinite(rawDenom) && rawDenom >= 1 && rawDenom <= 5000) {
        scaleDenominator = Math.round(rawDenom * 100) / 100;
      }
      viewportTransform = {
        paperCx: primaryVp.paperCx * paperMmFactor,
        paperCy: primaryVp.paperCy * paperMmFactor,
        paperW: primaryVp.paperW * paperMmFactor,
        paperH: paperHeightMm,
        viewCx: primaryVp.viewCx,
        viewCy: primaryVp.viewCy,
        viewHeight: primaryVp.viewHeight,
        pageHeightMm,
      };
    }
    if (!scaleDenominator) {
      scaleDenominator = parseExplicitScaleFromText(layTexts);
    }

    // Untouched AutoCAD default `Layout1`/`Layout2` tabs often carry a dummy unscaled viewport
    // (`scaleDenominator == null` or > 1200) and zero Paper-Space title text: ignore them so
    // Model-Space-only DWGs route cleanly through our Model-Space island & exact-scale plotter!
    if (isDefaultGenericName && (layTexts.length < 2 || !scaleDenominator || scaleDenominator > 1200)) {
      continue;
    }

    const scaleMmPerPt = scaleDenominator ? +(scaleDenominator * MM_PER_PT_1_TO_1).toFixed(4) : null;

    const meaningfulTexts = layTexts.filter(
      (t) =>
        t.length >= 5 &&
        t.length <= 84 &&
        !commonBoilerplate.has(t.toLowerCase()) &&
        !/^\d+\.\s/.test(t) &&
        !/^(?:scale|date|client|project|sheet\s*(?:title|no|data)?|notes|discipline|drawn|checked|rev|extent|walls|doors|win|cols|ff&e)\s*[:=]/i.test(t) &&
        !/^(?:sheet\s*data|scale\s*bar|notes|all dimensions|do not scale|verify all|refer to)\b/i.test(t) &&
        !/^\d+(?:\.\d+)?\s*(?:m|mm|cm)\b/i.test(t) &&
        !/^(?:r\d+|a-\d+|j-\d+|ie-\d+)$/i.test(t),
    );
    const titleCandidate =
      meaningfulTexts.find((t) => PLAN_TITLE_RE.test(t) || FURNITURE_PLAN_RE.test(t)) ||
      meaningfulTexts.find((t) => NOT_PLAN_TITLE_RE.test(t)) ||
      meaningfulTexts.find((t) => /\b(plan|layout|elevation|section|joinery|detail|ceiling|floor)\b/i.test(t)) ||
      meaningfulTexts.sort((a, b) => b.length - a.length)[0] ||
      '';
    const title = titleCandidate && titleCandidate.toUpperCase() !== name.toUpperCase()
      ? `${name} — ${titleCandidate}`
      : name;

    const titleAndName = `${name} ${titleCandidate}`;
    const planHit = PLAN_TITLE_RE.test(titleAndName);
    const furnHit = FURNITURE_PLAN_RE.test(titleAndName);
    const isExplicitFloorPlan =
      furnHit || /\b(?:floor|layout|partition|setting[- ]?out|ga)\s*plan\b/i.test(titleAndName) || /^a-10[12]\b/i.test(name);
    const ruledOut = NOT_PLAN_TITLE_RE.test(titleAndName) && !isExplicitFloorPlan;
    const isPlanLikely = !ruledOut && (planHit || furnHit || !NOT_PLAN_TITLE_RE.test(name));
    const rankScore = ruledOut ? -100 : (furnHit ? 35 : 0) + (planHit ? 20 : 0) + (scaleDenominator && scaleDenominator <= 500 ? 5 : 0);

    populatedLayouts.push({
      layout: name,
      title: title.slice(0, 84),
      tabOrder: Number(lay?.tabOrder ?? 0),
      scaleDenominator,
      scaleMmPerPt,
      isPlanLikely,
      rankScore,
      viewportCount: vpHandles.length,
      viewportTransform,
      paper: lay?.page?.paper || null,
    });
  }

  populatedLayouts.sort((a, b) => a.tabOrder - b.tabOrder);

  // ---- 5. Compute Optimal Model-Space Plot Spec(s) Using Spatial Island Clustering ----
  const makeModelSheet = (bx0, by0, bx1, by1, pageNum, labelSuffix) => {
    const sx = Math.max(1, bx1 - bx0);
    const sy = Math.max(1, by1 - by0);
    const wMm = sx * unitToMm;
    const hMm = sy * unitToMm;
    const usableW = 760;
    const usableH = 530;
    const rawScale = Math.max(wMm / usableW, hMm / usableH, 10);
    const scaleDenom = NICE_SCALES.find((n) => n >= rawScale) ?? Math.ceil(rawScale / 100) * 100;
    const scaleMmPerPt = +(scaleDenom * MM_PER_PT_1_TO_1).toFixed(4);
    const padX = sx * 0.03;
    const padY = sy * 0.03;
    return {
      page: pageNum,
      layout: 'Model',
      title: `${labelSuffix} (${(wMm / 1000).toFixed(1)} × ${(hMm / 1000).toFixed(1)} m, 1:${scaleDenom})`,
      scaleDenominator: scaleDenom,
      scaleMmPerPt,
      isPlanLikely: true,
      rankScore: 30 - pageNum,
      modelPlotWindow: [
        [+(bx0 - padX).toFixed(3), +(by0 - padY).toFixed(3)],
        [+(bx1 + padX).toFixed(3), +(by1 + padY).toFixed(3)],
      ],
    };
  };

  let sheets;
  if (populatedLayouts.length > 0) {
    sheets = populatedLayouts.slice(0, 25).map((l, idx) => ({
      page: idx + 1,
      layout: l.layout,
      title: l.title,
      scaleDenominator: l.scaleDenominator,
      scaleMmPerPt: l.scaleMmPerPt,
      isPlanLikely: l.isPlanLikely,
      rankScore: l.rankScore,
      viewportTransform: l.viewportTransform,
    }));
  } else {
    const nonHiddenBoxes = modelEntityBoxes.filter((b) => !hiddenSet.has(b.layer.toLowerCase()));
    const islands = clusterModelSpaceIslands(nonHiddenBoxes, modelTexts, unitToMm);
    if (islands.length >= 1) {
      sheets = islands.slice(0, 8).map((isl, idx) =>
        makeModelSheet(
          isl.minX,
          isl.minY,
          isl.maxX,
          isl.maxY,
          idx + 1,
          islands.length === 1 ? 'Model Space Floor Plan' : `Model Space Plan ${idx + 1}`,
        ),
      );
    } else {
      sheets = [makeModelSheet(cleanMinX, cleanMinY, cleanMaxX, cleanMaxY, 1, 'Model Space')];
    }
  }

  const bestSheet = [...sheets].sort((a, b) => b.rankScore - a.rankScore || a.page - b.page)[0] || sheets[0];
  const suggestedPage = bestSheet ? bestSheet.page : 1;

  const defaultModelSheet = sheets[0];

  return {
    insunits,
    lunits,
    measurement,
    units,
    unitToMm,
    unitsSource,
    totalModelEntities,
    hiddenTitleBlockLayers,
    hiddenMepLayers,
    hiddenRcpLayers,
    allHiddenLayers,
    glazingLayers,
    wallLayers,
    cadGlazingRaw,
    cadBlocksRaw,
    detectedModelBorder,
    allLayerCount: allLayerNames.size,
    hasPaperSpaceLayouts: populatedLayouts.length > 0,
    modelBounds: {
      minX: cleanMinX,
      minY: cleanMinY,
      maxX: cleanMaxX,
      maxY: cleanMaxY,
      widthMm: Math.round(rawSpanX * unitToMm),
      heightMm: Math.round(rawSpanY * unitToMm),
    },
    modelPlotWindow: defaultModelSheet?.modelPlotWindow || [[cleanMinX, cleanMinY], [cleanMaxX, cleanMaxY]],
    modelScaleDenominator: defaultModelSheet?.scaleDenominator || 100,
    modelScaleMmPerPt: defaultModelSheet?.scaleMmPerPt || +(100 * MM_PER_PT_1_TO_1).toFixed(4),
    sheets,
    suggestedPage,
  };
}
