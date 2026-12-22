// Renders LullGalaxy stills in headless Chromium: the settings thumbnail and look-check frames.
// Files are served from disk through Playwright's router, so no server runs and nothing leaves
// the machine. Playwright comes from the kanboard-plugins harness (../node_modules).
//
//   node LullGalaxy/tools/render.mjs thumb                      # writes Assets/img/thumb.png
//   node LullGalaxy/tools/render.mjs frames <outdir> [seed] [quality] [w] [h] [t...]
//   node LullGalaxy/tools/render.mjs bench [w] [h] [frames]     # GPU frame times per quality
//
// GPU=1 renders on the machine's GPU (ANGLE over OpenGL) instead of SwiftShader.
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
// Times n frames, each forced to finish on the GPU by reading back one pixel.
window.benchFrom = 30;
window.bench = (n, hide = []) => {
  window.saver.scene.children.forEach(o => { o.visible = !hide.includes(o.name); });
  const gl = document.getElementById('c').getContext('webgl2');
  const px = new Uint8Array(4), ms = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    window.saver.renderAt(window.benchFrom + i / 60);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    ms.push(performance.now() - t0);
  }
  ms.sort((a, b) => a - b);
  const e = gl.getExtension('WEBGL_debug_renderer_info');
  return { gpu: gl.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : gl.RENDERER), median: ms[n >> 1], p95: ms[Math.floor(n * 0.95)], stats: window.saver.stats() };
};
// Counts frames presented on requestAnimationFrame over a few real seconds.
window.live = (sec) => new Promise((resolve) => {
  let n = 0;
  const t0 = performance.now();
  const loop = (now) => {
    window.saver.renderAt(30 + (now - t0) / 1000);
    n++;
    if (now - t0 < sec * 1000) requestAnimationFrame(loop); else resolve(n / ((now - t0) / 1000));
  };
  requestAnimationFrame(loop);
});
window.frameAt = (sec, hide = []) => {
  window.saver.scene.children.forEach(o => { o.visible = !hide.includes(o.name); });
  window.saver.renderAt(sec);
  return window.saver.stats();
};
</script></body></html>`;

async function open(w, h, opts) {
  const args = process.env.GPU ? ['--use-angle=gl', '--enable-gpu', '--ignore-gpu-blocklist']
    : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
  const browser = await chromium.launch({ args });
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
} else if (mode === 'bench') {
  const [w = '1920', h = '1080', n = '240'] = rest;
  for (const quality of (process.env.QUALITY || 'low,medium,high').split(',')) {
    const { browser, page, errors } = await open(+w, +h, { seed: 20261221, quality });
    // T0 picks the saver time to time from, e.g. the middle of a flight.
    await page.evaluate((t) => { window.benchFrom = t; }, +(process.env.T0 || 30));
    await page.evaluate(() => window.bench(30)); // warm up: compile shaders, upload buffers
    const hide = (process.env.HIDE || '').split(',').filter(Boolean);
    const r = await page.evaluate(([k, h]) => window.bench(k, h), [+n, hide]);
    const fps = await page.evaluate(() => window.live(3));
    console.log(quality, `${w}x${h}`, `live ${fps.toFixed(1)} fps`, `median ${r.median.toFixed(2)} ms`, `p95 ${r.p95.toFixed(2)} ms`, JSON.stringify(r.stats), r.gpu, errors.length ? errors : '');
    await browser.close();
  }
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
