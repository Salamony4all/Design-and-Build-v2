import assert from 'node:assert/strict';
import test from 'node:test';
import { compileScultaAssembly, prepareHybridCuts } from './server.mjs';

const header = '# Stage 2: Clutter-free hybrid architectural solids';
const source = [
  header,
  'floor_top = box(2000, 2000, 100) | align(z, min, 0)',
  'post = box(100, 100, 800) | align(z, min, 100) | mat("plaster") | group("booth/walls")',
  'desk = box(600, 500, 600) | align(z, min, 100) | cut(post) | mat("plaster") | group("booth/joinery")',
].join('\n');

test('keeps a visible cutter in the floor contact graph', async () => {
  const result = await compileScultaAssembly({ code: source, includePng: false });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.parts.length, 3);
  assert.ok(result.contacts.some(c => c.kind === 'FlushContact' &&
    [c.a, c.b].sort().join('/') === 'floor_top/post'));
});

test('preserves original diagnostic lines and leaves unrelated scripts alone', () => {
  assert.deepEqual(prepareHybridCuts(source).lines, [1, 2, 3, 3, 4]);
  const other = source.replace(header, '');
  assert.equal(prepareHybridCuts(other).code, other);
});
