// tools/sculta-worker/api/index.mjs
// Standalone Vercel Serverless Function entrypoint for the isolated GPLv3
// Sculta v0.4.6 WASM worker. Deploy `tools/sculta-worker` as its OWN separate
// Vercel project and point the main app's `SCULTA_WORKER_URL` to it.

import { loadSculta } from 'sculta-3d';
import { compileScultaAssembly } from '../server.mjs';

const AUTH_TOKEN = process.env.SCULTA_WORKER_TOKEN?.trim() || '';

export const config = {
  maxDuration: 30,
};

async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    return typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : {};
}

export default async function handler(req, res) {
  const url = new URL(req.url || '/', `https://${req.headers.host || 'localhost'}`);
  const routeParam = url.searchParams.get('__route');
  const pathname = routeParam || url.pathname.replace(/^\/api(\/index\.mjs)?/, '') || '/';

  if (AUTH_TOKEN && pathname !== '/health' && pathname !== '/') {
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${AUTH_TOKEN}`) {
      res.status(401).json({ ok: false, error: 'Unauthorized' });
      return;
    }
  }

  if (req.method === 'GET' && (pathname === '/health' || pathname === '/')) {
    res.status(200).json({
      status: 'ok',
      engine: 'sculta-worker',
      runtime: 'vercel-serverless-wasm',
      scultaVersion: '0.4.6',
      license: 'GPL-3.0-or-later',
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/spec') {
    const engine = await loadSculta();
    const topic = url.searchParams.get('topic');
    const dialect = url.searchParams.get('dialect') || 'pipe';
    const gbnf = url.searchParams.get('gbnf') === '1';
    const text = topic ? engine.specTopic(topic) : engine.spec({ dialect, gbnf });
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.status(200).send(text);
    return;
  }

  if (req.method === 'POST' && pathname === '/v1/compile-assembly') {
    try {
      const body = await readJsonBody(req);
      const result = await compileScultaAssembly(body);
      res.status(result.ok ? 200 : 422).json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  res.status(404).json({ ok: false, error: 'Not found' });
}
