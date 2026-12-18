// Run with playwright-core available and a local editor on port 3003.
// node scripts/layouts-e2e.cjs path/to/LAYOUTS.pdf [--all | --preview-only]
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({viewport:{width:1300,height:850},deviceScaleFactor:0.25});
    const posts = [];
    const selected = [3, 4];
    if (process.argv.includes('--all')) {
      for (let i = 1; i <= 26; i++) if (!selected.includes(i)) selected.push(i);
    }
    page.on('request', r => {
      if (r.method() === 'POST' && r.url().includes('/api/extraction/')) {
        posts.push([new URL(r.url()).pathname, r.postDataBuffer()?.length]);
        console.log('Request', posts.at(-1));
      }
    });
    page.on('pageerror', e=>console.error(e.message.slice(0,140)));
    page.setDefaultTimeout(480000);
    await page.goto('http://127.0.0.1:3003', {waitUntil:'domcontentloaded'});
    // Wait for hydration before assigning the local file.
    const drop = page.getByText('Upload an architectural floor plan', {exact:true});
    const fileDialog = page.waitForEvent('filechooser', {timeout: 60000});
    for (let n = 0; n < 20; n++) {
      await drop.click();
      if (await Promise.race([fileDialog, page.waitForTimeout(1000)])) break;
    }
    await (await fileDialog).setFiles(resolve(process.argv[2]));
    const chooser = page.getByRole('dialog', {name:'Choose the sheet to build'});
    await chooser.waitFor();
    assert.equal(await chooser.locator('button img').count(),26);
    await chooser.locator('button img').last().evaluate(img=>img.decode());
    assert.equal(posts.length,0);
    const preview = chooser.getByLabel('Sheet preview');
    await chooser.getByAltText('Sheet 1', {exact:true}).hover();
    await preview.waitFor();
    await page.waitForFunction(() => document.querySelector('[aria-label="Sheet preview"] img')?.naturalWidth >= 1200);
    assert.ok(await chooser.getByText('Build selected (0)').isDisabled());
    await chooser.getByAltText('Sheet 2', {exact:true}).hover();
    await preview.getByAltText('Preview of sheet 2').waitFor();
    assert.ok(await chooser.getByText('Build selected (0)').isDisabled());
    await chooser.getByAltText('Sheet 2', {exact:true}).click();
    await preview.waitFor({state:'hidden'});
    assert.ok(await chooser.getByText('Build selected (1)').isEnabled());
    await chooser.getByText('Clear', {exact:true}).click();
    console.log('Preview and selection passed');
    if (process.argv.includes('--preview-only')) {
      await chooser.getByText('Cancel', {exact:true}).click();
      assert.equal(posts.length, 0);
      return;
    }
    for(const n of selected) await chooser.getByAltText('Sheet '+n,{exact:true}).click();
    await chooser.getByText('Build selected (' + selected.length + ')').click();
    const picker = page.getByLabel('Selected PDF sheets');
    await picker.waitFor();
    await page.waitForFunction(()=>document.body.innerText.includes('Model ready'));
    console.log('First model ready');
    await page.waitForFunction(n => {
      const options = [...document.querySelectorAll('[aria-label="Selected PDF sheets"] option')];
      return options.length === n && options.slice(1).every(o => /ready|retry/.test(o.textContent));
    }, selected.length, { timeout: 300000 * selected.length });
    assert.deepEqual(await picker.locator('option').filter({hasText:'retry'}).allTextContents(), []);
    console.log('Background extractions complete');
    page.on('dialog', d=>d.accept());
    await picker.selectOption('4');
    await page.waitForFunction(()=>document.querySelector('[aria-label="Selected PDF sheets"]')?.value === '4' &&
      !document.querySelector('[aria-label="Selected PDF sheets"]').disabled && document.body.innerText.includes('Model ready'));
    assert.equal(await picker.inputValue(), '4');
    assert.ok(await page.getByText(/\d+ walls/i).count(), 'Missing wall count after switching');
    assert.equal(posts.filter(([url])=>url.endsWith('/mupdf')).length,selected.length);
    assert.ok(posts.every(([url,size])=>!url.endsWith('/pages') && size < 4400000));
    console.log('Selected sheets built and switched');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e.stack.slice(0,500));process.exitCode=1});
