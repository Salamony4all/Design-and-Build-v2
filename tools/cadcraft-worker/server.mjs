// tools/cadcraft-worker/server.mjs
// Isolated HTTP/1.1 sidecar wrapping `storytold/cadcraft` (`cadcraft-cli`, Apache-2.0 / MIT).
// Upgrades a Model-Space DXF with ISO A3 Paper Space layouts, locked scaled viewports,
// per-viewport frozen layers, and ISO Title Blocks, then exports:
//   - Native binary AutoCAD R2018 `.dwg` (AC1032)
//   - Paper-Space upgraded AutoCAD R2018 `.dxf`
//   - Optional multi-page vector `.pdf` published directly from CADCraft Paper Space layouts

import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { analyzeDxfForImport, projectCadBlocksForSheet, projectGlazingSegmentsForSheet } from './dxf-import-analyzer.mjs';

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT || process.env.CADCRAFT_WORKER_PORT || (process.env.VERCEL ? 80 : 8789));
const HOST = process.env.HOST || process.env.CADCRAFT_WORKER_HOST || '0.0.0.0';
const AUTH_TOKEN = process.env.CADCRAFT_WORKER_TOKEN?.trim() || '';
const MAX_BODY_BYTES = 36 * 1024 * 1024; // 36 MB (base64 overhead for up to 25 MB DWG/DXF uploads)
const MAX_COMMANDS = 16000;
const CLI_TIMEOUT_MS = 60_000;

// Allowlist of safe CAD drafting/layout commands accepted over HTTP.
// File-output commands (`saveas`, `exportpdf`, `publish`, `export`, `qsave`) are
// stripped from caller input and emitted strictly by the worker using isolated temp paths.
const ALLOWED_COMMANDS = new Set([
  'layout.new',
  'layout.delete',
  'layout.set',
  'layout.rename',
  'pagesetup',
  'pspace',
  'mspace',
  'mview',
  'mview.polygonal',
  'viewport.set',
  'layer.new',
  'layer.current',
  'rectang',
  'line',
  'pline',
  'circle',
  'arc',
  'text',
  'mtext',
  'hatch',
  'dimlinear',
  'dimaligned',
  'dimradius',
  'dimdiameter',
  'mleader',
  'zoom',
]);

const VALID_VERSIONS = new Set([2000, 2004, 2007, 2010, 2013, 2018]);

let cachedCliInfo = null;

export function resolveCadcraftCli() {
  const fromEnv = process.env.CADCRAFT_CLI_PATH?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const binName = process.platform === 'win32' ? 'cadcraft-cli.exe' : 'cadcraft-cli';
  const candidates = [
    path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'bin', binName),
    path.join(os.homedir(), '.cargo', 'bin', binName),
    '/usr/local/bin/cadcraft-cli',
    '/usr/bin/cadcraft-cli',
    binName,
  ];
  for (const c of candidates) {
    if (c === binName || existsSync(c)) return c;
  }
  return binName;
}

async function getCliInfo() {
  if (cachedCliInfo) return cachedCliInfo;
  const cliPath = resolveCadcraftCli();
  const { stdout } = await execFileAsync(cliPath, ['--version'], {
    timeout: 10_000,
    maxBuffer: 1024 * 1024,
  });
  const versionLine = stdout.trim().split(/\r?\n/)[0] || 'unknown';
  cachedCliInfo = { cliPath, version: versionLine };
  return cachedCliInfo;
}

async function inspectDrawing(cliPath, filePath) {
  try {
    const { stdout } = await execFileAsync(cliPath, ['info', filePath], {
      timeout: 20_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

async function mergePdfFiles(pdfPaths) {
  if (pdfPaths.length === 0) return null;
  if (pdfPaths.length === 1) return readFile(pdfPaths[0]);
  const merged = await PDFDocument.create();
  for (const p of pdfPaths) {
    const raw = await readFile(p);
    const src = await PDFDocument.load(raw);
    const pages = await merged.copyPages(src, src.getPageIndices());
    for (const pg of pages) merged.addPage(pg);
  }
  const bytes = await merged.save();
  return Buffer.from(bytes);
}

/**
 * Compiles a Model-Space DXF + CADCraft layout command sequence into native binary
 * AutoCAD `.dwg` (R2018 AC1032), Paper-Space upgraded `.dxf`, and optional multi-page `.pdf`.
 */
export async function compileCadcraftPackage(payload = {}) {
  const started = Date.now();
  const dxfText = typeof payload.dxfText === 'string' ? payload.dxfText : '';
  if (!dxfText.trim()) {
    return { ok: false, error: 'Missing non-empty `dxfText` string.' };
  }

  const rawCommands = Array.isArray(payload.commands) ? payload.commands : [];
  if (rawCommands.length > MAX_COMMANDS) {
    return { ok: false, error: `Command count exceeds ${MAX_COMMANDS} safety limit.` };
  }

  const reqVer = Number(payload.version || 2018);
  const dwgVersion = VALID_VERSIONS.has(reqVer) ? reqVer : 2018;
  const includeDxf = payload.includeDxf !== false;
  const includePdf = payload.includePdf === true;

  const { cliPath, version: cadcraftVersion } = await getCliInfo();
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'db-cadcraft-worker-'));

  try {
    const inDxfPath = path.join(workDir, 'input.dxf');
    const outDwgPath = path.join(workDir, 'Shop_Drawings.dwg');
    const outDxfPath = path.join(workDir, 'Shop_Drawings_PaperSpace.dxf');
    const outPdfPrefix = path.join(workDir, 'Sheet.pdf');

    await writeFile(inDxfPath, dxfText, 'utf8');

    // Inspect incoming layouts so `layout.delete` only runs on layouts that exist in input.dxf
    const inputInfo = await inspectDrawing(cliPath, inDxfPath);
    const existingLayouts = new Set(Array.isArray(inputInfo?.layouts) ? inputInfo.layouts : []);

    const safeCommands = [];
    const createdLayouts = [];
    for (const step of rawCommands) {
      if (!step || typeof step !== 'object') continue;
      const cmd = typeof step.command === 'string' ? step.command.trim().toLowerCase() : '';
      const params = step.params && typeof step.params === 'object' && !Array.isArray(step.params) ? step.params : {};
      if (!ALLOWED_COMMANDS.has(cmd)) continue;

      if (cmd === 'layout.delete') {
        const delName = typeof params.name === 'string' ? params.name : '';
        if (!delName || !existingLayouts.has(delName)) continue;
        existingLayouts.delete(delName);
      } else if (cmd === 'layout.new' && typeof params.name === 'string' && params.name.trim()) {
        createdLayouts.push(params.name.trim());
        existingLayouts.add(params.name.trim());
      }
      safeCommands.push({ command: cmd, params });
    }

    // Clean up any stray default Layout1/Layout2 left behind after creating our named A-xxx sheets
    if (createdLayouts.length > 0) {
      for (const stale of ['Layout1', 'Layout2']) {
        if (existingLayouts.has(stale) && !createdLayouts.includes(stale)) {
          safeCommands.push({ command: 'layout.delete', params: { name: stale } });
          existingLayouts.delete(stale);
        }
      }
    }

    // Append worker-owned output commands strictly targeting `workDir`
    safeCommands.push({ command: 'saveas', params: { path: outDwgPath, version: dwgVersion } });
    if (includeDxf) {
      safeCommands.push({ command: 'saveas', params: { path: outDxfPath, version: dwgVersion } });
    }

    const publishLayouts =
      Array.isArray(payload.layouts) && payload.layouts.length > 0
        ? payload.layouts.map(String)
        : createdLayouts;

    if (includePdf && publishLayouts.length > 0) {
      safeCommands.push({
        command: 'publish',
        params: { path: outPdfPrefix, layouts: publishLayouts },
      });
    }

    // Partition commands into safe batches (<= 16,000 chars) split strictly on
    // `layout.new` / output-command boundaries so `{last}` handle chaining between
    // `mview` and `viewport.set` stays intact AND Windows 32KB / Linux ARG_MAX
    // limits (`ENAMETOOLONG`) are NEVER exceeded even on 50+ sheet airport sets.
    const MAX_BATCH_CHARS = 16_000;
    const batches = [];
    let curBatch = [];
    let curChars = 0;

    // Group atomic units: every `layout.new` starts a new sheet group until the next `layout.new` or output op
    const groups = [];
    let curGroup = [];
    for (const c of safeCommands) {
      const isBoundary =
        curGroup.length > 0 &&
        (c.command === 'layout.new' || c.command === 'saveas' || c.command === 'publish');
      if (isBoundary) {
        groups.push(curGroup);
        curGroup = [];
      }
      curGroup.push(c);
    }
    if (curGroup.length > 0) groups.push(curGroup);

    const cmdSize = (c) => c.command.length + JSON.stringify(c.params).length + 12;
    for (const grp of groups) {
      const gChars = grp.reduce((s, c) => s + cmdSize(c), 0);
      if (curBatch.length > 0 && curChars + gChars > MAX_BATCH_CHARS) {
        batches.push(curBatch);
        curBatch = [];
        curChars = 0;
      }
      curBatch.push(...grp);
      curChars += gChars;
    }
    if (curBatch.length > 0) batches.push(curBatch);

    const workDxfPath = path.join(workDir, 'working.dxf');
    let curInputPath = inDxfPath;
    let combinedStdout = '';

    for (let b = 0; b < batches.length; b++) {
      const isLast = b === batches.length - 1;
      const batchCmds = isLast
        ? batches[b]
        : [...batches[b], { command: 'saveas', params: { path: workDxfPath, version: dwgVersion } }];
      const args = [
        'run',
        curInputPath,
        ...batchCmds.flatMap((c) => ['--cmd', `${c.command} ${JSON.stringify(c.params)}`]),
      ];
      const { stdout } = await execFileAsync(cliPath, args, {
        cwd: workDir,
        timeout: CLI_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
      });
      combinedStdout += `${stdout}\n`;
      if (!isLast) curInputPath = workDxfPath;
    }
    const stdout = combinedStdout;

    const dwgBuf = existsSync(outDwgPath) ? await readFile(outDwgPath) : null;
    const dwgHeader = dwgBuf ? dwgBuf.subarray(0, 6).toString('latin1') : '';
    if (!dwgBuf || dwgBuf.byteLength < 1024 || !/^AC10\d\d$/.test(dwgHeader)) {
      return {
        ok: false,
        error: `cadcraft-cli did not produce a valid binary DWG (header="${dwgHeader}", bytes=${dwgBuf?.byteLength ?? 0}).`,
      };
    }

    const paperSpaceDxfText = includeDxf && existsSync(outDxfPath) ? await readFile(outDxfPath, 'utf8') : null;

    let pdfBase64 = null;
    if (includePdf && publishLayouts.length > 0) {
      // Parse the JSON line emitted by `publish` to obtain exact sheet PDF paths in order
      const pdfPaths = [];
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed.sheets)) {
            for (const s of parsed.sheets) {
              if (typeof s.path === 'string' && existsSync(s.path)) {
                pdfPaths.push(s.path);
              }
            }
          }
        } catch {
          // ignore non-JSON lines
        }
      }
      if (pdfPaths.length > 0) {
        const mergedPdf = await mergePdfFiles(pdfPaths);
        if (mergedPdf && mergedPdf.byteLength > 200) {
          pdfBase64 = mergedPdf.toString('base64');
        }
      }
    }

    const outputInfo = await inspectDrawing(cliPath, outDwgPath);

    return {
      ok: true,
      engine: 'cadcraft-worker',
      cadcraftVersion,
      dwgHeader,
      dwgBytes: dwgBuf.byteLength,
      dwgBase64: dwgBuf.toString('base64'),
      dxfText: paperSpaceDxfText,
      pdfBase64,
      info: outputInfo
        ? {
            layouts: outputInfo.layouts ?? [],
            entityCount: outputInfo.entityCount ?? 0,
            layerCount: Array.isArray(outputInfo.layers) ? outputInfo.layers.length : 0,
            readNotes: outputInfo.readNotes ?? [],
            skippedCount: outputInfo.skipped?.count ?? 0,
          }
        : null,
      elapsedMs: Date.now() - started,
    };
  } catch (err) {
    const stderr = typeof err?.stderr === 'string' ? err.stderr.trim() : '';
    const msg = stderr || (err instanceof Error ? err.message : String(err));
    return { ok: false, error: msg.slice(0, 1500), elapsedMs: Date.now() - started };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Imports a native binary AutoCAD `.dwg` or ASCII `.dxf`, inspects its layers,
 * Paper-Space layouts, exact `$INSUNITS` & viewport scales, turns off pure
 * title-block / border / viewport CAD layers, and plots either:
 *   - `mode: "pages"`   -> merged multi-page vector PDF of every populated layout (for sheet picker)
 *   - `mode: "extract"` -> single-page clean border-filtered vector PDF of the chosen/suggested floor plan
 *   - `mode: "inspect"` -> metadata only (no PDF plotting)
 */
export async function importCadDrawing(payload = {}) {
  const started = Date.now();
  const fileBase64 = typeof payload.fileBase64 === 'string' ? payload.fileBase64.trim() : '';
  if (!fileBase64) {
    return { ok: false, error: 'Missing non-empty `fileBase64` string.' };
  }

  const rawBuf = Buffer.from(fileBase64, 'base64');
  if (rawBuf.byteLength < 32) {
    return { ok: false, error: 'Uploaded CAD file is empty or too small.' };
  }
  const head6 = rawBuf.subarray(0, 6).toString('latin1');
  const isDwgBinary = /^AC10\d\d$/.test(head6);
  const origName = typeof payload.fileName === 'string' ? payload.fileName : (isDwgBinary ? 'upload.dwg' : 'upload.dxf');
  const ext = isDwgBinary || /\.dwg$/i.test(origName) ? '.dwg' : '.dxf';
  const mode = payload.mode === 'pages' || payload.mode === 'inspect' ? payload.mode : 'extract';
  const stripTitleBlocks = payload.stripTitleBlocks !== false;
  const includeDxf = payload.includeDxf === true;

  const { cliPath, version: cadcraftVersion } = await getCliInfo();
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'db-cadcraft-import-'));

  try {
    const inputPath = path.join(workDir, `input${ext}`);
    const normDxfPath = path.join(workDir, 'normalized.dxf');
    await writeFile(inputPath, rawBuf);

    // 1. Inspect metadata (`info`) + list Paper-Space layouts + normalize to ASCII DXF 2018
    const info = await inspectDrawing(cliPath, inputPath);
    const { stdout: prepOut } = await execFileAsync(
      cliPath,
      [
        'run',
        inputPath,
        '--cmd',
        'layout.list',
        '--cmd',
        `saveas ${JSON.stringify({ path: normDxfPath, version: 2018 })}`,
      ],
      { cwd: workDir, timeout: CLI_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
    );

    let layoutList = [];
    for (const line of prepOut.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith('[')) continue;
      try {
        const parsed = JSON.parse(t);
        if (Array.isArray(parsed)) {
          layoutList = parsed;
          break;
        }
      } catch {
        // ignore non-array lines
      }
    }

    const normDxfText = existsSync(normDxfPath)
      ? await readFile(normDxfPath, 'utf8')
      : ext === '.dxf'
        ? rawBuf.toString('utf8')
        : '';

    const analysis = analyzeDxfForImport(normDxfText, info, layoutList);

    if (mode === 'inspect') {
      return {
        ok: true,
        engine: 'cadcraft-worker',
        cadcraftVersion,
        sourceFormat: ext === '.dwg' ? 'dwg' : 'dxf',
        dwgHeader: isDwgBinary ? head6 : null,
        ...analysis,
        ...(includeDxf ? { dxfText: normDxfText } : {}),
        elapsedMs: Date.now() - started,
      };
    }

    // 2. Build CAD layer-hiding commands for pure title-block, border, MEP, and RCP layers
    const layerOffCmds = stripTitleBlocks
      ? (analysis.allHiddenLayers || analysis.hiddenTitleBlockLayers).map((name) => ({
          command: 'layer.set',
          params: { name, on: false, plot: false },
        }))
      : [];

    // Helper to build a single `plot` command for either a Paper-Space layout or Model Space (supports per-island window!)
    const buildPlotCmd = (sheet, outPath) => {
      if (sheet.layout === 'Model') {
        const win = sheet.modelPlotWindow || analysis.modelPlotWindow;
        const denom = sheet.scaleDenominator || analysis.modelScaleDenominator;
        const paperMmPerModelUnit = analysis.unitToMm / denom;
        return {
          command: 'plot',
          params: {
            path: outPath,
            layout: 'Model',
            device: 'CADCraft PDF',
            paper: 'ISO A1 (594.00 x 841.00 MM)',
            landscape: true,
            plotArea: 'window',
            window: win,
            fit: false,
            scale: paperMmPerModelUnit,
            center: true,
            lineweights: true,
          },
        };
      }
      return {
        command: 'plot',
        params: {
          path: outPath,
          layout: sheet.layout,
          device: 'CADCraft PDF',
          lineweights: true,
        },
      };
    };

    let pdfBuf = null;
    let selectedSheet = null;

    if (mode === 'pages') {
      // Plot every layout page (up to 25) cleanly and merge into one multi-page vector PDF
      const plotPaths = [];
      const cmds = [...layerOffCmds];
      for (const sh of analysis.sheets) {
        const outP = path.join(workDir, `sheet_${String(sh.page).padStart(2, '0')}.pdf`);
        plotPaths.push(outP);
        cmds.push(buildPlotCmd(sh, outP));
      }
      const args = [
        'run',
        inputPath,
        ...cmds.flatMap((c) => ['--cmd', `${c.command} ${JSON.stringify(c.params)}`]),
      ];
      await execFileAsync(cliPath, args, {
        cwd: workDir,
        timeout: CLI_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
      });
      const existingPaths = plotPaths.filter((p) => existsSync(p));
      pdfBuf = await mergePdfFiles(existingPaths);
      selectedSheet = analysis.sheets.find((s) => s.page === analysis.suggestedPage) || analysis.sheets[0] || null;
    } else {
      // `mode: "extract"`: pick explicit layout / 1-based pageIndex, else `suggestedPage`
      const reqLayout = typeof payload.layout === 'string' ? payload.layout.trim() : '';
      const reqPage = Number(payload.pageIndex);
      selectedSheet =
        (reqLayout ? analysis.sheets.find((s) => s.layout.toLowerCase() === reqLayout.toLowerCase()) : null) ||
        (Number.isInteger(reqPage) && reqPage >= 1 ? analysis.sheets.find((s) => s.page === reqPage) : null) ||
        analysis.sheets.find((s) => s.page === analysis.suggestedPage) ||
        analysis.sheets[0];

      const outP = path.join(workDir, 'extract_sheet.pdf');
      const cmds = [...layerOffCmds, buildPlotCmd(selectedSheet, outP)];
      const args = [
        'run',
        inputPath,
        ...cmds.flatMap((c) => ['--cmd', `${c.command} ${JSON.stringify(c.params)}`]),
      ];
      await execFileAsync(cliPath, args, {
        cwd: workDir,
        timeout: CLI_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (existsSync(outP)) {
        pdfBuf = await readFile(outP);
      }
    }

    if (!pdfBuf || pdfBuf.byteLength < 200 || pdfBuf.subarray(0, 5).toString('latin1') !== '%PDF-') {
      return { ok: false, error: 'cadcraft-cli did not produce a valid vector PDF from the uploaded CAD drawing.' };
    }

    // Project CAD-native glazing layer geometry & semantic BLOCK/INSERT symbols into exact plotted PDF coordinates
    const cadGlazingSegments =
      mode === 'extract' && selectedSheet
        ? projectGlazingSegmentsForSheet(analysis.cadGlazingRaw, selectedSheet, analysis.unitToMm)
        : [];
    const cadBlocks =
      mode === 'extract' && selectedSheet
        ? projectCadBlocksForSheet(analysis.cadBlocksRaw, selectedSheet, analysis.unitToMm)
        : [];

    // Strip internal viewportTransform / modelPlotWindow bloat from wire sheet summary
    const wireSheets = analysis.sheets.map(({ page, layout, title, scaleDenominator, scaleMmPerPt, isPlanLikely, rankScore }) => ({
      page,
      layout,
      title,
      scaleDenominator,
      scaleMmPerPt,
      isPlanLikely,
      rankScore,
    }));
    const wireSelected = selectedSheet
      ? wireSheets.find((s) => s.page === selectedSheet.page) || wireSheets[0] || null
      : null;

    return {
      ok: true,
      engine: 'cadcraft-worker',
      cadcraftVersion,
      sourceFormat: ext === '.dwg' ? 'dwg' : 'dxf',
      dwgHeader: isDwgBinary ? head6 : null,
      units: analysis.units,
      insunits: analysis.insunits,
      unitToMm: analysis.unitToMm,
      unitsSource: analysis.unitsSource,
      hiddenTitleBlockLayers: analysis.hiddenTitleBlockLayers,
      hiddenMepLayers: analysis.hiddenMepLayers,
      hiddenRcpLayers: analysis.hiddenRcpLayers,
      glazingLayers: analysis.glazingLayers,
      wallLayers: analysis.wallLayers,
      cadGlazingSegments,
      cadBlocks,
      detectedModelBorder: analysis.detectedModelBorder,
      allLayerCount: analysis.allLayerCount,
      hasPaperSpaceLayouts: analysis.hasPaperSpaceLayouts,
      modelBounds: analysis.modelBounds,
      sheets: wireSheets,
      suggestedPage: analysis.suggestedPage,
      selectedSheet: wireSelected,
      pdfBase64: pdfBuf.toString('base64'),
      pdfBytes: pdfBuf.byteLength,
      ...(includeDxf ? { dxfText: normDxfText } : {}),
      elapsedMs: Date.now() - started,
    };
  } catch (err) {
    const stderr = typeof err?.stderr === 'string' ? err.stderr.trim() : '';
    const msg = stderr || (err instanceof Error ? err.message : String(err));
    return { ok: false, error: msg.slice(0, 1500), elapsedMs: Date.now() - started };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function checkAuth(req) {
  if (!AUTH_TOKEN) return true;
  const auth = req.headers.authorization || '';
  return auth === `Bearer ${AUTH_TOKEN}`;
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw new Error('Request payload too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : {};
}

export function createCadcraftWorkerServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

    if (req.method === 'GET' && url.pathname === '/health') {
      try {
        const info = await getCliInfo();
        sendJson(res, 200, {
          status: 'ok',
          engine: 'cadcraft-worker',
          cadcraftVersion: info.version,
          cliPath: info.cliPath,
        });
      } catch (err) {
        sendJson(res, 503, {
          status: 'error',
          engine: 'cadcraft-worker',
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (req.method === 'POST' && (url.pathname === '/compile' || url.pathname === '/v1/compile')) {
      if (!checkAuth(req)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const result = await compileCadcraftPackage(body);
        sendJson(res, result.ok ? 200 : 422, result);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (req.method === 'POST' && (url.pathname === '/import' || url.pathname === '/v1/import')) {
      if (!checkAuth(req)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const result = await importCadDrawing(body);
        sendJson(res, result.ok ? 200 : 422, result);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  });
}

const isDirectRun =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isDirectRun) {
  const server = createCadcraftWorkerServer();
  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  server.listen(PORT, HOST, async () => {
    try {
      const info = await getCliInfo();
      console.log(`[cadcraft-worker] listening on http://${HOST}:${PORT} (${info.version})`);
    } catch (err) {
      console.warn(`[cadcraft-worker] listening on http://${HOST}:${PORT} (CLI check warning: ${err?.message ?? err})`);
    }
  });
}
