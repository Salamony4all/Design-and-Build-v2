// apps/design-build-editor/src/app/api/export/shop-drawings/route.ts
// Generates CAD shop drawings (.dwg via storytold/cadcraft when a worker or CLI
// binary is configured, plus .dxf and multi-sheet vector PDF everywhere).

import { NextRequest, NextResponse } from 'next/server';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import {
  buildCadcraftLayoutCommands,
  buildShopDrawingDocument,
  writeShopDrawingsDxf,
  type ArchitecturalFeatureSnapshot,
  type ShopDrawingBoqTag,
  type ShopDrawingProjectMeta,
  type WorkshopStandards,
} from 'design-build-export-services';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const execFileAsync = promisify(execFile);

function isServerlessRuntime(): boolean {
  // Vercel ships no binaries and its filesystem is read-only outside /tmp, so a
  // local cadcraft-cli can never run there. The worker path is the serverless one.
  return Boolean(process.env.VERCEL);
}

function resolveLocalCadcraftCli(): string | null {
  if (isServerlessRuntime()) return null;
  // Explicit path only. Auto-discovery stays opt-in so a stray binary in the
  // deployment image is never executed implicitly.
  const fromEnv = process.env.CADCRAFT_CLI_PATH?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  if (process.env.CADCRAFT_CLI_AUTO !== '1') return null;
  const binName = process.platform === 'win32' ? 'cadcraft-cli.exe' : 'cadcraft-cli';
  for (const dir of ['/usr/local/bin', '/usr/bin', path.join(process.cwd(), 'bin')]) {
    const candidate = path.join(dir, binName);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      nodes?: Record<string, unknown>;
      projectMeta?: ShopDrawingProjectMeta;
      boqTags?: ShopDrawingBoqTag[];
      architecturalFeatures?: ArchitecturalFeatureSnapshot;
      workshopStandards?: Partial<WorkshopStandards>;
      useCadcraftPdf?: boolean;
    };
    const nodes = body?.nodes;
    if (!nodes || typeof nodes !== 'object') {
      return NextResponse.json({ error: 'Missing `nodes` scene object.' }, { status: 400 });
    }

    const doc = buildShopDrawingDocument(nodes, {
      projectMeta: body.projectMeta,
      boqTags: Array.isArray(body.boqTags) ? body.boqTags : [],
      architecturalFeatures: body.architecturalFeatures,
      workshopStandards: body.workshopStandards,
    });
    const dxfText = writeShopDrawingsDxf(doc);

    // 1. Remote CADCraft worker (Docker / Railway / Cloud Run microservice in production)
    const workerUrl = process.env.CADCRAFT_WORKER_URL?.trim();
    if (workerUrl) {
      try {
        const layout = buildCadcraftLayoutCommands(doc, {
          dwgPath: 'Shop_Drawings.dwg',
          pdfPath: 'Shop_Drawings.pdf',
        });
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        const token = process.env.CADCRAFT_WORKER_TOKEN?.trim();
        if (token) headers.Authorization = `Bearer ${token}`;

        const upstream = await fetch(`${workerUrl.replace(/\/+$/, '')}/compile`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            dxfText,
            commands: layout.commands,
            scriptText: layout.scriptText,
            layouts: doc.sheets.map((s) => s.sheetNumber),
            includeDxf: true,
            includePdf: body.useCadcraftPdf === true,
            version: 2018,
          }),
          signal: AbortSignal.timeout(60_000),
        });
        if (upstream.ok) {
          const data = (await upstream.json()) as {
            ok?: boolean;
            cadcraftVersion?: string;
            dwgHeader?: string;
            dwgBase64?: string | null;
            dxfText?: string | null;
            pdfBase64?: string | null;
            info?: Record<string, unknown> | null;
          };
          if (data.dwgBase64 || data.pdfBase64) {
            return NextResponse.json({
              engine: 'cadcraft-worker',
              cadcraftVersion: data.cadcraftVersion ?? null,
              dwgHeader: data.dwgHeader ?? null,
              cadcraftInfo: data.info ?? null,
              summary: doc.summary,
              sheets: doc.sheets,
              cuttingList: doc.cuttingList ?? null,
              fabricationAssemblies: doc.fabricationAssemblies ?? [],
              dxfText: data.dxfText || dxfText,
              dwgBase64: data.dwgBase64 ?? null,
              pdfBase64: data.pdfBase64 ?? null,
            });
          }
          console.warn('[ShopDrawings] CADCraft worker returned no DWG or PDF; using built-in vector output');
        } else {
          const errText = await upstream.text().catch(() => '');
          console.warn(`[ShopDrawings] CADCraft worker HTTP ${upstream.status}: ${errText.slice(0, 240)}`);
        }
      } catch (err) {
        console.warn('[ShopDrawings] CADCraft worker fallback:', err instanceof Error ? err.message : String(err));
      }
    }

    // 2. Optional local cadcraft-cli (self-hosted Node/Docker only) for a native DWG.
    //    Never on serverless, and never fatal: a missing binary, a crash or a timeout
    //    falls through to the built-in DXF + vector PDF so the export still succeeds.
    const localCli = resolveLocalCadcraftCli();
    if (!localCli) {
      const configuredPath = process.env.CADCRAFT_CLI_PATH?.trim();
      if (process.env.VERCEL) {
        console.warn(
          '[ShopDrawings] Local cadcraft-cli skipped on Vercel; serving built-in DXF + vector PDF (set CADCRAFT_WORKER_URL for a native DWG)',
        );
      } else if (configuredPath) {
        console.warn(
          `[ShopDrawings] CADCRAFT_CLI_PATH is set but the binary was not found/executable: ${configuredPath}; using built-in DXF + vector PDF`,
        );
      } else if (process.env.CADCRAFT_CLI_AUTO === '1') {
        console.warn('[ShopDrawings] CADCRAFT_CLI_AUTO=1 but no cadcraft-cli found on PATH; using built-in DXF + vector PDF');
      }
    }
    if (localCli) {
      const cliDir = await mkdtemp(path.join(os.tmpdir(), 'db-cadcraft-'));
      try {
        const dxfPath = path.join(cliDir, 'model.dxf');
        const dwgPath = path.join(cliDir, 'Shop_Drawings.dwg');
        await writeFile(dxfPath, dxfText, 'utf8');

        // Apply the A3 layouts, locked viewports and title blocks in safe <=16KB command
        // batches (split strictly on layout.new / saveas boundaries) so Windows 32KB
        // CreateProcess limits (ENAMETOOLONG) are never hit on multi-sheet packages.
        const layout = buildCadcraftLayoutCommands(doc, { dwgPath });
        const groups: typeof layout.commands[] = [];
        let curGroup: typeof layout.commands = [];
        for (const step of layout.commands) {
          if (curGroup.length > 0 && (step.command === 'layout.new' || step.command === 'saveas')) {
            groups.push(curGroup);
            curGroup = [];
          }
          curGroup.push(step);
        }
        if (curGroup.length > 0) groups.push(curGroup);

        const batches: typeof layout.commands[] = [];
        let curBatch: typeof layout.commands = [];
        let curChars = 0;
        const MAX_BATCH_CHARS = 16_000;
        for (const grp of groups) {
          const gChars = grp.reduce((s, c) => s + c.command.length + JSON.stringify(c.params).length + 12, 0);
          if (curBatch.length > 0 && curChars + gChars > MAX_BATCH_CHARS) {
            batches.push(curBatch);
            curBatch = [];
            curChars = 0;
          }
          curBatch.push(...grp);
          curChars += gChars;
        }
        if (curBatch.length > 0) batches.push(curBatch);

        const workDxfPath = path.join(cliDir, 'working.dxf');
        let curInputPath = dxfPath;
        for (let b = 0; b < batches.length; b++) {
          const batchCmds = [...batches[b]!];
          const isLast = b === batches.length - 1;
          if (!isLast) {
            batchCmds.push({ command: 'saveas', params: { path: workDxfPath, version: 2018 } });
          }
          const batchArgs = batchCmds.flatMap((c) => ['--cmd', `${c.command} ${JSON.stringify(c.params)}`]);
          await execFileAsync(localCli, ['run', curInputPath, ...batchArgs], {
            cwd: cliDir,
            timeout: 45000,
            maxBuffer: 16 * 1024 * 1024,
          });
          if (!isLast && existsSync(workDxfPath)) curInputPath = workDxfPath;
        }

        const dwgBuf = existsSync(dwgPath) ? await readFile(dwgPath) : null;
        const head = dwgBuf ? dwgBuf.subarray(0, 6).toString('latin1') : '';
        if (dwgBuf && dwgBuf.length > 1024 && /^AC10\d\d$/.test(head)) {
          return NextResponse.json({
            engine: 'cadcraft-cli',
            summary: doc.summary,
            sheets: doc.sheets,
            cuttingList: doc.cuttingList ?? null,
            fabricationAssemblies: doc.fabricationAssemblies ?? [],
            dxfText,
            dwgBase64: dwgBuf.toString('base64'),
            pdfBase64: null,
          });
        }
        console.warn('[ShopDrawings] cadcraft-cli produced no usable DWG; using built-in vector output');
      } catch (err) {
        console.warn(
          '[ShopDrawings] cadcraft-cli failed, using built-in vector output:',
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        await rm(cliDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }

    // 3. Built-in serverless response (DXF + client/jsPDF vector plotting)
    return NextResponse.json({
      engine: 'builtin-vector',
      summary: doc.summary,
      sheets: doc.sheets,
      cuttingList: doc.cuttingList ?? null,
      fabricationAssemblies: doc.fabricationAssemblies ?? [],
      dxfText,
      dwgBase64: null,
      pdfBase64: null,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Shop drawing generation failed.' },
      { status: 500 },
    );
  }
}
