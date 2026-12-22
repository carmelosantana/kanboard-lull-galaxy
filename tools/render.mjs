// Renders LullGalaxy stills in headless Chromium: the settings thumbnail and look-check frames.
// Files are served from disk through Playwright's router, so no server runs and nothing leaves
// the machine. Playwright comes from the kanboard-plugins harness (../node_modules).
//
//   node LullGalaxy/tools/render.mjs thumb                      # writes Assets/img/thumb.png
//   node LullGalaxy/tools/render.mjs frames <outdir> [seed] [quality] [w] [h] [t...]
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const plugins = path.resolve(here, '../..');
const require = createRequire(path.join(plugins, 'package.json'));
const { chromium } = require('playwright');

const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html' };
const PAGE = `<!doctype html><html><body style="margin:0;background:#000"><canvas id="c"></canvas><script type="module">
import * as THREE from '/plugins/Lull/Assets/vendor/three/three.module.js';
import saver from '/plugins/LullGalaxy/Assets/js/galaxy.js';
window.boot = async (opts) => {
  const c = document.getElementById('c');
  c.style.width = opts.w + 'px'; c.style.height = opts.h + 'px';
  let t = 0;
  const clock = { now: () => t, requestFrame: () => 0, cancelFrame() {} };
  const s = await saver.create(c, { THREE, seed: opts.seed, rng: Math.random, reducedMotion: !!opts.reduced,
    quality: opts.quality, clock, pixelRatio: opts.pr || 1, onError: (e) => console.error(e), contract: 1 });
  s.resize(opts.w, opts.h);
  window.saver = s;
};
window.frameAt = (sec, hide = []) => {
  window.saver.scene.children.forEach(o => { o.visible = !hide.includes(o.name); });
  window.saver.renderAt(sec);
  return window.saver.stats();
};
</script></body></html>`;

async function open(w, h, opts) {
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('http://lull.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    const file = path.join(plugins, decodeURIComponent(url.pathname).replace(/^\/plugins\//, ''));
    if (!file.startsWith(plugins + path.sep)) return route.abort();
    try {
      route.fulfill({ contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: await readFile(file) });
    } catch { route.fulfill({ status: 404, body: '' }); }
  });
  page.on('request', r => { if (!r.url().startsWith('http://lull.test/')) errors.push('network: ' + r.url()); });
  await page.goto('http://lull.test/');
  await page.evaluate((o) => window.boot(o), { w, h, ...opts });
  return { browser, page, errors };
}

const [mode = 'thumb', ...rest] = process.argv.slice(2);
if (mode === 'thumb') {
  const { browser, page, errors } = await open(320, 180, { seed: 20261221, quality: 'high', pr: 1 });
  await page.evaluate(() => window.frameAt(20));
  const out = path.join(plugins, 'LullGalaxy/Assets/img/thumb.png');
  await writeFile(out, await page.locator('#c').screenshot({ type: 'png' }));
  await browser.close();
  console.log(out, errors.length ? errors : 'no errors');
} else {
  const [outdir, seed = '20261221', quality = 'high', w = '1280', h = '720', ...times] = rest;
  await mkdir(outdir, { recursive: true });
  const { browser, page, errors } = await open(+w, +h, { seed: isNaN(+seed) ? seed : +seed, quality });
  for (const t of times.length ? times : ['0', '20', '70', '400']) {
    // HIDE=bulge,disk,dust,nebulae,stars,background hides layers while looking into a frame.
    const hide = (process.env.HIDE || '').split(',').filter(Boolean);
    const stats = await page.evaluate(([s, h]) => window.frameAt(s, h), [+t, hide]);
    const tag = hide.length ? '-no-' + hide.join('-') : '';
    const file = path.join(outdir, `galaxy-${seed}-${quality}-${w}x${h}-t${t}${tag}.png`);
    await writeFile(file, await page.locator('#c').screenshot({ type: 'png' }));
    console.log(file, JSON.stringify(stats));
  }
  await browser.close();
  console.log(errors.length ? errors : 'no errors');
}
