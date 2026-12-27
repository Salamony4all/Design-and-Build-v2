// Explicit local gate for tests that otherwise skip when a worker isn't running.
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const services = { editor: 3003, sculta: 8788, cadcraft: 8789, depth: 8790 };
const unavailable = [];
await Promise.all(Object.entries(services).map(async ([name, port]) => {
  try {
    const res = await fetch(`http://127.0.0.1:${port}${name === 'editor' ? '/' : '/health'}`, {
      signal: AbortSignal.timeout(8000),
    });
    await res.body?.cancel();
    if (!res.ok) throw new Error('HTTP ' + res.status);
  } catch {
    unavailable.push(`${name} on port ${port}`);
  }
}));
if (unavailable.length) {
  console.error('Live verification blocked by unavailable services', unavailable);
  process.exit(1);
}
const output = process.env.SCULTA_E2E_OUTPUT_DIR || mkdtempSync(join(tmpdir(), 'sculta-verify-'));
console.log('Live verification output', output);
const result = spawnSync(process.execPath, [
  'node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=1', '--minWorkers=1',
  '--testTimeout=180000', ...process.argv.slice(2),
], { stdio: 'inherit', env: { ...process.env, SCULTA_E2E_OUTPUT_DIR: output } });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
