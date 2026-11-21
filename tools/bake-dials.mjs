// Bake the cockpit dial faces and reticle to PNGs for the Blender target.
// Usage: node tools/bake-dials.mjs http://localhost:8765
import { chromium } from 'playwright-core';
import { writeFileSync } from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:8765';
const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
});
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => { console.error('page error:', e.message); process.exitCode = 1; });
  await page.goto(`${base}/tools/dials.html`);
  await page.waitForFunction(() => window.__done === true, null, { timeout: 10000 });
  const baked = await page.evaluate(() => window.__baked);
  for (const [name, url] of Object.entries(baked)) {
    const out = new URL(`../assets/dials/${name}.png`, import.meta.url);
    writeFileSync(out, Buffer.from(url.split(',')[1], 'base64'));
    console.log('wrote', out.pathname);
  }
} finally {
  await browser.close();
}
