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
  type ShopDrawingBoqTag,
  type ShopDrawingProjectMeta,
} from 'design-build-export-services';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const execFileAsync = promisify(execFile);

function resolveLocalCadcraftCli(): string | null {
  const fromEnv = process.env.CADCRAFT_CLI_PATH?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const binName = process.platform === 'win32' ? 'cadcraft-cli.exe' : 'cadcraft-cli';
  for (const dir of ['/usr/local/bin', '/usr/bin', path.join(process.cwd(), 'bin')]) {
    const candidate = path.join(dir, binName);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export async function POST(req: NextRequest) {
  let tmpDir: string | null = null;
  try {
    const body = (await req.json()) as {
      nodes?: Record<string, unknown>;
      projectMeta?: ShopDrawingProjectMeta;
      boqTags?: ShopDrawingBoqTag[];
    };
    const nodes = body?.nodes;
    if (!nodes || typeof nodes !== 'object') {
      return NextResponse.json({ error: 'Missing `nodes` scene object.' }, { status: 400 });
    }

    const doc = buildShopDrawingDocument(nodes, {
      projectMeta: body.projectMeta,
      boqTags: Array.isArray(body.boqTags) ? body.boqTags : [],
    });
    const dxfText = writeShopDrawingsDxf(doc);

    // 1. Remote CADCraft worker (Cloud Run / Docker microservice in production)
    const workerUrl = process.env.CADCRAFT_WORKER_URL?.trim();
    if (workerUrl) {
      try {
        const layout = buildCadcraftLayoutCommands(doc, {
          dwgPath: 'Shop_Drawings.dwg',
          pdfPath: 'Shop_Drawings.pdf',
        });
        const upstream = await fetch(`${workerUrl.replace(/\/+$/, '')}/compile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dxfText, commands: layout.commands, scriptText: layout.scriptText }),
          signal: AbortSignal.timeout(45000),
        });
        if (upstream.ok) {
          const data = (await upstream.json()) as { dwgBase64?: string; pdfBase64?: string };
          return NextResponse.json({
            engine: 'cadcraft-worker',
            summary: doc.summary,
            sheets: doc.sheets,
            dxfText,
            dwgBase64: data.dwgBase64 ?? null,
            pdfBase64: data.pdfBase64 ?? null,
          });
        }
      } catch (err) {
        console.warn('[ShopDrawings] CADCraft worker fallback:', err instanceof Error ? err.message : String(err));
      }
    }

    // 2. Local `cadcraft-cli` binary (when installed on self-hosted Node/Docker host)
    const localCli = resolveLocalCadcraftCli();
    if (localCli) {
      tmpDir = await mkdtemp(path.join(os.tmpdir(), 'db-cadcraft-'));
      const dxfPath = path.join(tmpDir, 'model.dxf');
      const dwgPath = path.join(tmpDir, 'Shop_Drawings.dwg');
      const pdfPath = path.join(tmpDir, 'Shop_Drawings.pdf');
      await writeFile(dxfPath, dxfText, 'utf8');

      // Attach Paper Space A3 layouts, locked viewports & A3 title blocks, then save DWG + export PDF
      const layout = buildCadcraftLayoutCommands(doc, { dwgPath, pdfPath });
      const args: string[] = ['run', '--config-dir=', dxfPath, ...layout.cliArgsTemplate];

      await execFileAsync(localCli, args, { cwd: tmpDir, timeout: 45000, maxBuffer: 16 * 1024 * 1024 });
      const dwgBuf = existsSync(dwgPath) ? await readFile(dwgPath) : null;
      const pdfBuf = existsSync(pdfPath) ? await readFile(pdfPath) : null;

      return NextResponse.json({
        engine: 'cadcraft-cli',
        summary: doc.summary,
        sheets: doc.sheets,
        dxfText,
        dwgBase64: dwgBuf ? dwgBuf.toString('base64') : null,
        pdfBase64: pdfBuf ? pdfBuf.toString('base64') : null,
      });
    }

    // 3. Built-in serverless response (DXF + client/jsPDF vector plotting)
    return NextResponse.json({
      engine: 'builtin-vector',
      summary: doc.summary,
      sheets: doc.sheets,
      dxfText,
      dwgBase64: null,
      pdfBase64: null,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Shop drawing generation failed.' },
      { status: 500 },
    );
  } finally {
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
