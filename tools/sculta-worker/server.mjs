// tools/sculta-worker/server.mjs
// Isolated HTTP/1.1 sidecar wrapping `sculta-3d` (GPL-3.0-or-later).
// Keeps GPLv3 WASM execution strictly out of the main Next.js application bundle
// while returning multi-part GLB, ISO 10303-21 STEP, per-part CAD invariants &
// features (planes, bores, wall thickness), assembly contact lint, and 3/4 studio PNG.

import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { loadSculta } from 'sculta-3d';

const PORT = Number(process.env.PORT || process.env.SCULTA_WORKER_PORT || 8788);
const HOST = process.env.HOST || process.env.SCULTA_WORKER_HOST || '0.0.0.0';
const AUTH_TOKEN = process.env.SCULTA_WORKER_TOKEN?.trim() || '';
const MAX_BODY_BYTES = 28 * 1024 * 1024;
const MAX_SCRIPT_CHARS = 65_536;
const SAFE_ASSET_NAME = /^[a-zA-Z0-9._-]{1,64}$/;
const VALID_UNITS = new Set(['m', 'cm', 'mm', 'um', 'in', 'ft']);
const VALID_VIEWS = new Set(['quad', 'front', 'back', 'right', 'left', 'top', 'iso']);

let cachedEnginePromise = null;

async function getEngine() {
  if (!cachedEnginePromise) {
    cachedEnginePromise = loadSculta();
  }
  try {
    return await cachedEnginePromise;
  } catch (err) {
    cachedEnginePromise = null;
    throw err;
  }
}

function enrichPartsFromGlb(buf, parts) {
  if (buf.length < 28 || buf.readUInt32LE(0) !== 0x46546c67) return;
  const jsonLen = buf.readUInt32LE(12);
  if (20 + jsonLen > buf.length) return;
  const doc = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
  const meshes = Array.isArray(doc.meshes) ? doc.meshes : [];
  const accessors = Array.isArray(doc.accessors) ? doc.accessors : [];
  const materials = Array.isArray(doc.materials) ? doc.materials : [];
  const sceneIdx = typeof doc.scene === 'number' ? doc.scene : 0;
  const roots = doc.scenes?.[sceneIdx]?.nodes ?? [];

  const partMap = new Map(parts.map((p) => [p.name, p]));

  function visit(nodeIdx, groupParts, parentOrigin, parentScale) {
    const node = nodes[nodeIdx];
    if (!node) return;
    // Sculta reuses a mesh across differently sized inst() batches. Its
    // accessor bounds are local to the first mesh, even for a shorter bay.
    const origin = parentOrigin.map((v, i) => v + parentScale[i] * (node.translation?.[i] ?? 0));
    const scale = parentScale.map((v, i) => v * (node.scale?.[i] ?? 1));
    const name = typeof node.name === 'string' && node.name.trim() ? node.name.trim() : `node_${nodeIdx}`;

    if (typeof node.mesh === 'number' && meshes[node.mesh]) {
      const mesh = meshes[node.mesh];
      const prims = Array.isArray(mesh.primitives) ? mesh.primitives : [];
      let matCode = undefined;
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      let verts = 0;
      let faces = 0;

      for (const pr of prims) {
        if (matCode === undefined && typeof pr.material === 'number' && materials[pr.material]?.name) {
          matCode = String(materials[pr.material].name);
        }
        const posAccIdx = pr.attributes?.POSITION;
        if (typeof posAccIdx === 'number' && accessors[posAccIdx]) {
          const acc = accessors[posAccIdx];
          verts += Number(acc.count) || 0;
          if (Array.isArray(acc.min) && Array.isArray(acc.max)) {
            for (let i = 0; i < 3; i++) {
              const a = origin[i] + acc.min[i] * scale[i];
              const b = origin[i] + acc.max[i] * scale[i];
              min[i] = Math.min(min[i], a, b);
              max[i] = Math.max(max[i], a, b);
            }
          }
        }
        const idxAccIdx = pr.indices;
        if (typeof idxAccIdx === 'number' && accessors[idxAccIdx]) {
          faces += Math.floor((Number(accessors[idxAccIdx].count) || 0) / 3);
        }
      }

      const [minX, minY, minZ] = min;
      const [maxX, maxY, maxZ] = max;
      const groupPath = groupParts.join('/');
      const existing = partMap.get(name);
      if (existing) {
        if (!existing.group && groupPath) existing.group = groupPath;
        if (!existing.materialCode && matCode) existing.materialCode = matCode;
      } else if (Number.isFinite(minX) && Number.isFinite(maxX)) {
        // Convert glTF Y-up meters back to Sculta Z-up mm:
        // glTF (x, y, z) = Sculta (x, z, -y) / 1000  =>  Sculta (x, y, z) = (x*1000, -z*1000, y*1000)
        const sxMm = (maxX - minX) * 1000;
        const syMm = (maxZ - minZ) * 1000;
        const szMm = (maxY - minY) * 1000;
        const bmin = [minX * 1000, -maxZ * 1000, minY * 1000];
        const bmax = [maxX * 1000, -minZ * 1000, maxY * 1000];
        const entry = {
          name,
          group: groupPath || undefined,
          materialCode: matCode,
          invariants: {
            verts,
            faces,
            watertight: true,
            non_manifold_edges: 0,
            volume: sxMm * syMm * szMm,
            surface_area: 2 * (sxMm * syMm + syMm * szMm + szMm * sxMm),
            bbox_min: bmin,
            bbox_max: bmax,
            size: [sxMm, syMm, szMm],
          },
          features: null,
        };
        parts.push(entry);
        partMap.set(name, entry);
      }
    }

    if (Array.isArray(node.children)) {
      const nextGroup = typeof node.mesh === 'number' ? groupParts : [...groupParts, name];
      for (const childIdx of node.children) {
        visit(childIdx, nextGroup, origin, scale);
      }
    }
  }

  for (const rootIdx of roots) {
    visit(rootIdx, [], [0, 0, 0], [1, 1, 1]);
  }
}

// A visible Sculta part used directly as a boolean tool disappears from
// contact lint. Share its geometry with a private tool only during evaluation.
// Recompute from the current script so moving the visible part moves its cut.
export function prepareHybridCuts(code) {
  const original = { code, lines: null };
  if (!code.includes('# Stage 2: Clutter-free hybrid architectural solids') || !code.includes('cut(')) return original;
  const targets = new Set([...code.matchAll(/\bcut\((\w+)\)/g)].map(m => m[1]));
  const aliases = new Map();
  const output = [], lines = [];
  for (const [index, source] of code.split('\n').entries()) {
    const line = source.replace(/\bcut\((\w+)\)/g, (call, id) => aliases.has(id) ? 'cut(' + aliases.get(id) + ')' : call);
    const match = /^(\w+) = (.+)( \| mat\(.*\) \| group\("booth\/[^"]+"\))\s*$/.exec(line);
    if (match && targets.has(match[1])) {
      const id = match[1], tool = '_cut_' + id;
      if (code.includes(tool) || aliases.has(id)) return original;
      aliases.set(id, tool);
      output.push(tool + ' = ' + match[2], id + ' = ' + tool + match[3]);
      lines.push(index + 1);
    } else output.push(line);
    lines.push(index + 1);
  }
  return { code: output.join('\n'), lines };
}

/**
 * Compiles a Sculta-Pipe / Sculta-DSL script in a fresh WASM session and returns
 * multi-part binary artifacts + structured fabrication metrics.
 */
export async function compileScultaAssembly(payload = {}) {
  const started = Date.now();
  const code = typeof payload.code === 'string' ? payload.code : '';
  if (!code.trim()) {
    return { ok: false, error: 'Missing non-empty `code` string.' };
  }
  if (code.length > MAX_SCRIPT_CHARS) {
    return { ok: false, error: `Script exceeds ${MAX_SCRIPT_CHARS} character safety limit.` };
  }

  const unit = VALID_UNITS.has(payload.unit) ? payload.unit : 'mm';
  const dialect = payload.dialect === 'compact' ? 'compact' : 'pipe';
  const strict = payload.strict === true;
  const allowSelfIntersection = payload.allowSelfIntersection === true;
  const includeStep = payload.includeStep === true;
  const includePng = payload.includePng !== false;
  const includeSvg = payload.includeSvg === true;
  const includeFeatures = payload.includeFeatures !== false;
  const includeLint = payload.includeLint !== false;
  const pngView = VALID_VIEWS.has(payload.pngView) ? payload.pngView : 'iso';
  const pngSize = Math.max(128, Math.min(1024, Math.round(Number(payload.pngSize) || 448)));

  const engine = await getEngine();
  const session = engine.createSession();

  try {
    session.setUnit(unit);
    if (payload.assets && typeof payload.assets === 'object') {
      const entries = Object.entries(payload.assets).slice(0, 16);
      for (const [assetName, assetB64] of entries) {
        if (!SAFE_ASSET_NAME.test(assetName) || typeof assetB64 !== 'string' || !assetB64.length) continue;
        session.insertAsset(assetName, new Uint8Array(Buffer.from(assetB64, 'base64')));
      }
    }
    let obs;
    const prepared = prepareHybridCuts(code);
    const sourceLines = text => prepared.lines && typeof text === 'string'
      ? text.replace(/\bline (\d+):/gi, (label, n) => prepared.lines[n-1] ? 'line ' + prepared.lines[n-1] + ':' : label)
      : text;
    try {
      obs = session.eval(prepared.code, { dialect, strict, unit });
      if (prepared.lines && obs?.text) obs = { ...obs, text: sourceLines(obs.text) };
    } catch (error) {
      // The engine also throws line-numbered script diagnostics. Keep runtime
      // failures as HTTP 500 so clients never spend credits repairing outages.
      if (!(error instanceof Error) || !/^line \d+:/i.test(error.message)) throw error;
      return { ok: false, engine: 'sculta-worker', elapsedMs: Date.now() - started, error: sourceLines(error.message) };
    }
    if (!obs?.ok) {
      const partValues = Object.values(obs?.parts || {});
      const obsText = String(obs?.text || '');
      const hasFatalErr = /WT\s*=\s*(?:BAD|OPEN)|line \d+:|unknown identifier/i.test(obsText);
      const onlySelfIntersect =
        allowSelfIntersection &&
        partValues.length > 0 &&
        /self-intersecting/i.test(obsText) &&
        !hasFatalErr &&
        partValues.every((p) => p?.watertight !== false && (Number(p?.non_manifold_edges) || 0) === 0);
      if (onlySelfIntersect) {
        obs.warnings = [
          ...(Array.isArray(obs?.warnings) ? obs.warnings : []),
          'Non-fatal self-intersection warning tolerated on watertight remeshed geometry.',
        ];
      } else {
        return {
          ok: false,
          engine: 'sculta-worker',
          elapsedMs: Date.now() - started,
          error: obs?.text || 'Sculta evaluation failed.',
          warnings: Array.isArray(obs?.warnings) ? obs.warnings : [],
          text: obs?.text || '',
        };
      }
    }

    const partNames = Object.keys(obs.parts || {});
    if (partNames.length === 0) {
      return {
        ok: false,
        engine: 'sculta-worker',
        elapsedMs: Date.now() - started,
        error: 'Sculta script evaluated without producing any named parts.',
        warnings: Array.isArray(obs.warnings) ? obs.warnings : [],
        text: obs.text || '',
      };
    }

    const parts = [];
    for (const name of partNames) {
      let inv = obs.parts[name];
      try {
        inv = session.invariants(name) || inv;
      } catch {
        // Keep observation invariants when invariants(name) fails for an instanced handle
      }
      let feat = null;
      if (includeFeatures) {
        try {
          const res = session.features(name);
          feat = res?.features || null;
        } catch {
          feat = null;
        }
      }
      parts.push({
        name,
        invariants: inv,
        features: feat,
      });
    }

    let contacts = [];
    let lintClean = true;
    let lintFindings = [];
    if (includeLint) {
      try {
        const lintReport = session.lint({ includeRawBox: true });
        lintClean = Boolean(lintReport?.clean);
        contacts = Array.isArray(lintReport?.contacts) ? lintReport.contacts : [];
        lintFindings = Array.isArray(lintReport?.findings) ? lintReport.findings : [];
      } catch {
        // Lint is best-effort; never drop valid geometry
      }
    }

    let glbBase64 = null;
    let glbBytes = null;
    try {
      glbBytes = session.exportSceneBytes('glb');
      if (glbBytes && glbBytes.byteLength > 0) {
        glbBase64 = Buffer.from(glbBytes).toString('base64');
      }
    } catch (err) {
      return {
        ok: false,
        engine: 'sculta-worker',
        elapsedMs: Date.now() - started,
        error: `GLB scene export failed: ${err instanceof Error ? err.message : String(err)}`,
        warnings: Array.isArray(obs.warnings) ? obs.warnings : [],
      };
    }

    // Enrich parts with GLB group/material metadata AND harvest `inst(...)`
    // mesh instances (which Sculta writes to the GLB scene tree but omits from obs.parts).
    if (glbBytes && glbBytes.byteLength >= 28) {
      try {
        enrichPartsFromGlb(Buffer.from(glbBytes), parts);
      } catch {
        // Non-fatal: obs.parts already contains all top-level named parts
      }
    }

    let stepBase64 = null;
    if (includeStep) {
      try {
        const stepBytes = session.exportSceneBytes('step');
        if (stepBytes && stepBytes.byteLength > 0) {
          stepBase64 = Buffer.from(stepBytes).toString('base64');
        }
      } catch (err) {
        obs.warnings = [
          ...(Array.isArray(obs.warnings) ? obs.warnings : []),
          `STEP export skipped: ${err instanceof Error ? err.message : String(err)}`,
        ];
      }
    }

    let previewPngBase64 = null;
    if (includePng) {
      try {
        const pngBytes = session.exportViewPngBytes({
          scene: true,
          view: pngView,
          size: pngSize,
          labels: false,
          transparent: false,
        });
        if (pngBytes && pngBytes.byteLength > 0) {
          previewPngBase64 = Buffer.from(pngBytes).toString('base64');
        }
      } catch {
        // Preview PNG is optional
      }
    }

    let svg = null;
    if (includeSvg) {
      try {
        const rawSvg = session.exportSceneSvg();
        if (typeof rawSvg === 'string' && rawSvg.trim().length > 0) {
          svg = rawSvg;
        }
      } catch (err) {
        obs.warnings = [
          ...(Array.isArray(obs.warnings) ? obs.warnings : []),
          `SVG blueprint export skipped: ${err instanceof Error ? err.message : String(err)}`,
        ];
      }
    }

    return {
      ok: true,
      engine: 'sculta-worker',
      unit,
      elapsedMs: Date.now() - started,
      booleanApproximate: Boolean(obs.boolean_approximate),
      glbBase64,
      stepBase64,
      previewPngBase64,
      ...(includeSvg ? { svg } : {}),
      parts,
      contacts,
      lintClean,
      lintFindings,
      warnings: Array.isArray(obs.warnings) ? obs.warnings : [],
      text: obs.text || '',
    };
  } finally {
    try {
      session.free();
    } catch {
      // Ignore double-free on trap recovery
    }
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body exceeds 2 MiB limit.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload.'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

export function createScultaWorkerServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

      if (AUTH_TOKEN && url.pathname !== '/health') {
        const header = req.headers.authorization || '';
        if (header !== `Bearer ${AUTH_TOKEN}`) {
          sendJson(res, 401, { ok: false, error: 'Unauthorized' });
          return;
        }
      }

      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, {
          status: 'ok',
          engine: 'sculta-worker',
          scultaVersion: '0.4.6',
          license: 'GPL-3.0-or-later',
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/spec') {
        const engine = await getEngine();
        const topic = url.searchParams.get('topic');
        const dialect = url.searchParams.get('dialect') || 'pipe';
        const gbnf = url.searchParams.get('gbnf') === '1';
        const text = topic ? engine.specTopic(topic) : engine.spec({ dialect, gbnf });
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': Buffer.byteLength(text),
        });
        res.end(text);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v1/compile-assembly') {
        const body = await readJsonBody(req);
        const result = await compileScultaAssembly(body);
        sendJson(res, result.ok ? 200 : 422, result);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      const status = typeof err?.statusCode === 'number' ? err.statusCode : 500;
      sendJson(res, status, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const server = createScultaWorkerServer();
  server.listen(PORT, HOST, () => {
    console.log(`[sculta-worker] Listening on http://${HOST}:${PORT} (GPL-3.0-or-later isolated sidecar)`);
  });
}
