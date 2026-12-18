import { buildSync } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const dest = join(root, 'public/model-import');
mkdirSync(dest, {recursive: true});
const assimp = dirname(require.resolve('assimpjs'));
for (const file of ['assimpjs.js','assimpjs.wasm','license.assimp.txt','license.assimpjs.txt']) {
  copyFileSync(join(assimp,file),join(dest,file));
}
copyFileSync(join(dirname(require.resolve('openskp')), '../LICENSE'),join(dest,'license.openskp.txt'));
buildSync({
  entryPoints: [join(root,'scripts/model.worker.js')],
  outfile: join(dest,'model.worker.js'), platform:'browser', bundle:true,
  minify:true, target:'es2022', legalComments:'eof',
});

const pdfDir = dirname(require.resolve('mupdf'));
const pdfDest = join(root,'public/pdf-import');
mkdirSync(pdfDest,{recursive:true});
for (const file of ['mupdf.js','mupdf-wasm.js','mupdf-wasm.wasm']) {
  copyFileSync(join(pdfDir,file),join(pdfDest,file));
}
copyFileSync(join(pdfDir,'../LICENSE'),join(pdfDest,'LICENSE.txt'));
