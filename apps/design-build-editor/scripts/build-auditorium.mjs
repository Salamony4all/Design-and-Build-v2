// Run with playwright-core and Chromium available, as for layouts-e2e.cjs.
// node scripts/build-auditorium.mjs
import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright-core');
const out = new URL('../public/items/auditorium/', import.meta.url);
await mkdir(out, { recursive: true });
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('auditorium-models.js', import.meta.url))],
  bundle: true, write: false, globalName: 'models', platform: 'browser',
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH, args: ['--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage();
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  for (const id of await page.evaluate(() => models.ids)) {
    const { glb, png, triangles } = await page.evaluate(id => models.make(id), id);
    for (const [ext, data] of Object.entries({ glb, png })) {
      await writeFile(new URL(id + '.' + ext, out), Buffer.from(data.split(',')[1], 'base64'));
    }
    console.log(id, triangles, 'triangles');
  }
} finally {
  await browser.close();
}
