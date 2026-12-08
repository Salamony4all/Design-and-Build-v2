import { describe, expect, it, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';

function makeReq(payload: unknown): NextRequest {
  return new NextRequest('http://localhost/api/export/shop-drawings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

const NODES = {
  'lvl-0': { id: 'lvl-0', type: 'level', children: ['w1', 'w2'] },
  w1: { id: 'w1', type: 'wall', start: [0, 0], end: [6, 0], thickness: 0.2, height: 3.0 },
  w2: { id: 'w2', type: 'wall', start: [6, 0], end: [6, 5], thickness: 0.2, height: 3.0 },
  d1: { id: 'd1', type: 'door', parentId: 'w1', position: [2, 1.05, 0], width: 0.9, height: 2.1 },
};

describe('POST /api/export/shop-drawings', () => {
  const prevCli = process.env.CADCRAFT_CLI_PATH;
  const prevWorker = process.env.CADCRAFT_WORKER_URL;
  const prevAuto = process.env.CADCRAFT_CLI_AUTO;
  const prevVercel = process.env.VERCEL;

  afterEach(() => {
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore('CADCRAFT_CLI_PATH', prevCli);
    restore('CADCRAFT_WORKER_URL', prevWorker);
    restore('CADCRAFT_CLI_AUTO', prevAuto);
    restore('VERCEL', prevVercel);
  });

  it('returns 400 when `nodes` is missing', async () => {
    const res = await POST(makeReq({ projectMeta: { projectName: 'Empty' } }));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error?: string };
    expect(json.error).toContain('nodes');
  });

  it('returns builtin-vector DXF + sheets when no worker or local CLI is configured', async () => {
    delete process.env.CADCRAFT_CLI_PATH;
    delete process.env.CADCRAFT_WORKER_URL;

    const nodes = {
      'lvl-0': { id: 'lvl-0', type: 'level', children: ['w1', 'w2'] },
      w1: { id: 'w1', type: 'wall', start: [0, 0], end: [6, 0], thickness: 0.2, height: 3.0 },
      w2: { id: 'w2', type: 'wall', start: [6, 0], end: [6, 5], thickness: 0.2, height: 3.0 },
      d1: { id: 'd1', type: 'door', parentId: 'w1', position: [2, 1.05, 0], width: 0.9, height: 2.1 },
    };

    const res = await POST(makeReq({ nodes, projectMeta: { projectName: 'Route Unit Test' } }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      engine: string;
      summary: { walls: number; doors: number; sheetCount: number };
      sheets: { sheetNumber: string }[];
      dxfText: string;
      dwgBase64: string | null;
      pdfBase64: string | null;
    };

    expect(json.engine).toBe('builtin-vector');
    expect(json.summary.walls).toBe(2);
    expect(json.summary.doors).toBe(1);
    expect(json.summary.sheetCount).toBeGreaterThanOrEqual(6);
    expect(json.sheets.map((s) => s.sheetNumber)).toContain('A-101');
    expect(json.dxfText).toContain('AC1015');
    expect(json.dxfText).toContain('EOF');
    expect(json.dwgBase64).toBeNull();
  });

  it('stays on the builtin engine on Vercel even when a CLI path is configured', async () => {
    // Serverless ships no binaries: the local CLI must never be executed there.
    process.env.VERCEL = '1';
    process.env.CADCRAFT_CLI_PATH = 'C:/definitely/not/here/cadcraft-cli.exe';

    const res = await POST(makeReq({ nodes: NODES, projectMeta: { projectName: 'Vercel Test' } }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { engine: string; dwgBase64: string | null };
    expect(json.engine).toBe('builtin-vector');
    expect(json.dwgBase64).toBeNull();
  });

  it('falls back to builtin instead of failing when the configured CLI cannot run', async () => {
    delete process.env.VERCEL;
    process.env.CADCRAFT_CLI_PATH = 'C:/definitely/not/here/cadcraft-cli.exe';

    const res = await POST(makeReq({ nodes: NODES, projectMeta: { projectName: 'Broken CLI Test' } }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { engine: string; dxfText: string; dwgBase64: string | null };
    expect(json.engine).toBe('builtin-vector');
    expect(json.dxfText).toContain('EOF');
    expect(json.dwgBase64).toBeNull();
  });
});
