// Renders a local HTML page to a transparent PNG with Playwright and Chrome.
// Usage: node scripts/art/render-html.js page.html out.png width height
// Playwright is not a project dependency: install it globally and set NODE_PATH=$(npm root -g).
const { chromium } = require('playwright');
(async () => {
  const [file, out, w, h] = process.argv.slice(2);
  const b = await chromium.launch({ args: ['--allow-file-access-from-files'] });
  const p = await b.newPage({ viewport: { width: +w, height: +h } });
  await p.goto('file://' + require('path').resolve(file));
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(500);
  await p.screenshot({ path: out, omitBackground: true });
  await b.close();
})();
