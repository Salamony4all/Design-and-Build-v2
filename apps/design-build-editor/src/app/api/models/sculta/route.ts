// apps/design-build-editor/src/app/api/models/sculta/route.ts
// Compiles a Sculta-Pipe script or curated parametric template into multi-part
// GLB, optional STEP AP214, FabricationAssemblyManifest, 2D HLR projected views,
// and live ParamSchema. Strictly Vercel-safe (GPLv3 engine isolated via HTTP).

import { NextRequest, NextResponse } from 'next/server';
import {
  compileScultaServerRequest,
  type ScultaCompileRequestPayload,
} from '../../../../features/sculta/compile-sculta-server';
import { SCULTA_TEMPLATE_CATALOG } from '../../../../features/sculta/sculta-templates';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET() {
  return NextResponse.json({
    ok: true,
    workerConfigured: Boolean(process.env.SCULTA_WORKER_URL?.trim()),
    cliConfigured: !process.env.VERCEL && Boolean(process.env.SCULTA_CLI_PATH?.trim()),
    templates: SCULTA_TEMPLATE_CATALOG,
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as ScultaCompileRequestPayload;
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
    }
    if ((body.script != null && typeof body.script !== 'string') ||
        (!body.script?.trim() && !SCULTA_TEMPLATE_CATALOG.some((template) => template.id === body.templateId))) {
      return NextResponse.json(
        { ok: false, error: 'Provide either `templateId` or `script`.' },
        { status: 400 },
      );
    }

    const compiled = await compileScultaServerRequest(body, { signal: req.signal });
    return NextResponse.json(compiled);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Sculta compilation failed.';
    const status = /could not compile|unavailable|worker/i.test(message) ? 503 : 500;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}
