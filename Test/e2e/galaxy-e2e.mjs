// LullGalaxy live E2E on the throwaway kb-e2e-lull-galaxy stack (http://localhost:18256, made-up data).
// From the harness (kanboard-plugins/):
//   docker compose -f LullGalaxy/Test/e2e/docker-compose.yml up -d
//   PLAYWRIGHT=$PWD/node_modules/playwright node LullGalaxy/Test/e2e/galaxy-e2e.mjs
//   docker compose -f LullGalaxy/Test/e2e/docker-compose.yml down -v
// Evidence (WebP) goes to $GALAXY_E2E_OUT (default: reports/lull-galaxy-e2e in the harness).
// GPU=1 renders on the local GPU instead of SwiftShader.
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright');
const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = 'http://localhost:18256';
const CONTAINER = 'kb-e2e-lull-galaxy';
const OUT = process.env.GALAXY_E2E_OUT || resolve(HERE, '../../../reports/lull-galaxy-e2e');
mkdirSync(OUT, { recursive: true });

const results = [];
const consoleErrors = [];
const offsite = [];
const record = (step, ok, evidence) => {
  results.push({ step, ok, evidence });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${step} :: ${typeof evidence === 'string' ? evidence : JSON.stringify(evidence)}`);
};
const check = (cond, msg) => { if (!cond) throw new Error(msg); };
async function step(name, page, fn) {
  try {
    record(name, true, (await fn()) ?? 'ok');
  } catch (e) {
    const shotFile = join(OUT, `fail-${name.replace(/[^a-z0-9]+/gi, '-')}.png`);
    try { await page.screenshot({ path: shotFile }); } catch { /* page gone */ }
    record(name, false, `${e.message.split('\n')[0]} (shot ${shotFile})`);
  }
}

// -- Seed (made-up data) ------------------------------------------------------
const PHP = `$in = json_decode(stream_get_contents(STDIN), true);
$p = new PDO('sqlite:/var/www/app/data/db.sqlite');
$p->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$s = $p->prepare($in['sql']); $s->execute($in['params']);
echo json_encode($s->columnCount() ? $s->fetchAll(PDO::FETCH_ASSOC) : []);`;
function sql(query, params = []) {
  const r = spawnSync('docker', ['exec', '-i', CONTAINER, 'php', '-r', PHP], { input: JSON.stringify({ sql: query, params }), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`sql failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout || '[]');
}
const setting = (option, value) => {
  if (sql('SELECT 1 FROM settings WHERE option = ?', [option]).length) sql('UPDATE settings SET value = ? WHERE option = ?', [value, option]);
  else sql('INSERT INTO settings (option, value) VALUES (?, ?)', [option, value]);
};
const appToken = sql("SELECT value FROM settings WHERE option = 'api_token'")[0].value;
setting('application_url', `${BASE}/`);
let rpcId = 1;
async function rpc(method, params = {}) {
  const res = await fetch(`${BASE}/jsonrpc.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(`jsonrpc:${appToken}`).toString('base64') },
    body: JSON.stringify({ jsonrpc: '2.0', method, id: rpcId++, params }),
  });
  const json = await res.json();
  if (json.error) throw new Error(`${method}: ${JSON.stringify(json.error)}`);
  return json.result;
}
const PASSWORD = 'galaxy-e2e-pass-1';
let robin = (await rpc('getUserByName', { username: 'robin.e2e' }))?.id;
if (!robin) robin = await rpc('createUser', { username: 'robin.e2e', password: PASSWORD, name: 'Robin Example', role: 'app-user' });
await rpc('createProject', { name: 'Galaxy demo board', owner_id: robin }).catch(() => null);
const theme = (t) => sql('UPDATE users SET theme = ? WHERE id IN (?, 1)', [t, robin]);
const resetUserSettings = () => sql("DELETE FROM user_has_metadata WHERE name LIKE 'lull_%'");

// -- Browser helpers ------------------------------------------------------------
const args = process.env.GPU ? ['--use-angle=gl', '--enable-gpu', '--ignore-gpu-blocklist']
  : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const browser = await chromium.launch({ headless: true, args });
const VIEWS = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const shots = [];
async function shot(page, name, locator = null) {
  const png = join(OUT, `${name}.png`);
  const webp = join(OUT, `${name}.webp`);
  if (locator) await locator.screenshot({ path: png }); else await page.screenshot({ path: png });
  // Mean brightness and the share of lit pixels (above 4 % grey), as Lull's non-blank check counts.
  const [mean, lit] = execFileSync('convert', [png, '-colorspace', 'gray', '-format', '%[fx:mean] ', '-write', 'info:', '-threshold', '4%', '-format', '%[fx:mean]', 'info:'], { encoding: 'utf8' }).trim().split(/\s+/).map(Number);
  execFileSync('convert', [png, '-strip', '-quality', '80', webp]);
  rmSync(png);
  shots.push({ name: `${name}.webp`, kb: Math.round(statSync(webp).size / 1024) });
  return { webp, mean, lit };
}
async function context(view, { reducedMotion = 'no-preference' } = {}) {
  const ctx = await browser.newContext({ ...VIEWS[view], reducedMotion });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`[${view}] ${m.text()}`); });
  page.on('pageerror', (e) => consoleErrors.push(`[${view}] pageerror ${e.message}`));
  page.on('request', (r) => { if (!r.url().startsWith(BASE) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) offsite.push(r.url()); });
  return { ctx, page };
}
async function login(page, user, pass) {
  await page.goto(`${BASE}/?controller=AuthController&action=login`);
  await page.fill('input[name="username"]', user);
  await page.fill('input[name="password"]', pass);
  await Promise.all([page.waitForNavigation(), page.click('button[type="submit"], input[type="submit"]')]);
}
const shellState = (page) => page.evaluate(() => (window.LullShell && window.LullShell.state ? window.LullShell.state() : 'missing'));
async function waitState(page, want, ms = 30000) {
  const until = Date.now() + ms;
  let s;
  while (Date.now() < until) {
    s = await shellState(page);
    if (want.includes(s)) return s;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`overlay state ${s}, wanted ${want.join('|')}`);
}
const settingsUrl = (uid) => `${BASE}/?controller=LullSettingsController&action=show&plugin=Lull&user_id=${uid}`;

// Opens the overlay on Galaxy through "Preview now", checks it runs, shoots it and dismisses it.
async function previewGalaxy(page, name) {
  await page.goto(settingsUrl(robin));
  await page.check('input[name="lull_saver"][value="galaxy"]');
  await page.click('[data-lull-preview-selected]');
  const s = await waitState(page, ['running', 'fallback']);
  const shown = await page.$eval('.lull-overlay', (el) => el.dataset.saver);
  check(s === 'running' && shown === 'galaxy', `state ${s}, showing ${shown}`);
  await page.waitForTimeout(2500);
  const overlay = page.locator('.lull-overlay');
  const box = await overlay.boundingBox();
  const vp = page.viewportSize();
  check(box && Math.round(box.width) === vp.width && Math.round(box.height) === vp.height, `overlay box ${JSON.stringify(box)}`);
  const pic = await shot(page, name, overlay);
  check(pic.lit > 0.03, `overlay looks blank (${(pic.lit * 100).toFixed(1)} % lit)`);
  await page.keyboard.press('Escape');
  await waitState(page, ['closed'], 5000);
  // The overlay fades out before Lull removes it.
  await page.locator('.lull-overlay').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  check(await page.locator('.lull-overlay').count() === 0, 'overlay element left behind');
  return `running galaxy; ${(pic.lit * 100).toFixed(1)} % of pixels lit, mean ${pic.mean.toFixed(3)}; ${pic.webp}`;
}

// -- 1. Settings and admin list Galaxy ------------------------------------------
resetUserSettings();
theme('light');
{
  const { ctx, page } = await context('desktop');
  await login(page, 'robin.e2e', PASSWORD);
  await step('settings picker offers Galaxy with its thumbnail', page, async () => {
    await page.goto(settingsUrl(robin));
    const ids = await page.$$eval('input[name="lull_saver"]', (els) => els.map((e) => e.value));
    check(ids.includes('galaxy'), `saver radios ${ids}`);
    const label = page.locator('label:has(input[name="lull_saver"][value="galaxy"])');
    const img = label.locator('img');
    check(await img.count() === 1, 'no thumbnail');
    const ok = await img.evaluate(async (el) => {
      el.loading = 'eager';
      await el.decode().catch(() => {});
      return el.naturalWidth === 320 && el.getAttribute('src').includes('LullGalaxy/Assets/img/thumb.png');
    });
    check(ok, 'thumbnail did not load at 320 px');
    await shot(page, 'settings-light', page.locator('form.lull-form'));
    return { savers: ids.filter(Boolean) };
  });
  await step('saving Galaxy as the saver keeps it', page, async () => {
    await page.check('input[name="lull_saver"][value="galaxy"]');
    await Promise.all([page.waitForNavigation(), page.click('form.lull-form button[type="submit"]')]);
    check(await page.locator('.alert-success').count() > 0, 'no success flash');
    check(await page.$eval('input[name="lull_saver"]:checked', (e) => e.value) === 'galaxy', 'not kept');
    return 'saved';
  });
  await step('header "Start screensaver" opens Galaxy', page, async () => {
    await page.goto(`${BASE}/?controller=DashboardController&action=show`);
    await page.click('[data-slot="user-menu-trigger"], .header .dropdown > a.dropdown-menu');
    await page.click('[data-lull-start]:visible');
    await waitState(page, ['running']);
    const shown = await page.$eval('.lull-overlay', (el) => el.dataset.saver);
    check(shown === 'galaxy', `showing ${shown}`);
    await page.waitForTimeout(1500);
    await page.keyboard.press('Escape');
    await waitState(page, ['closed'], 5000);
    return 'opened and dismissed';
  });
  await ctx.close();
}
{
  const { ctx, page } = await context('desktop');
  await login(page, 'admin', 'admin');
  await step('admin lists Galaxy as a valid saver', page, async () => {
    await page.goto(`${BASE}/?controller=LullAdminController&action=show&plugin=Lull`);
    const rows = await page.$$eval('table.lull-savers tbody tr', (trs) => trs.map((tr) => `${tr.querySelector('code').textContent}:${tr.dataset.status}`));
    const galaxy = rows.find((r) => r.startsWith('galaxy:'));
    check(galaxy && !/error/.test(galaxy), `rows ${rows}`);
    await shot(page, 'admin-light');
    return rows;
  });
  await ctx.close();
}

// -- 2. Galaxy in the overlay on each view and theme ------------------------------
for (const [view, t] of [['desktop', 'light'], ['desktop', 'dark'], ['phone', 'light'], ['phone', 'dark']]) {
  theme(t);
  const { ctx, page } = await context(view);
  await login(page, 'robin.e2e', PASSWORD);
  await step(`[${view} ${t}] settings page and the Galaxy card in the picker`, page, async () => {
    await page.goto(settingsUrl(robin));
    const s = await shot(page, `settings-${view}-${t}`);
    const card = page.locator('label:has(input[name="lull_saver"][value="galaxy"])');
    await card.scrollIntoViewIfNeeded();
    await card.locator('img').evaluate((el) => { el.loading = 'eager'; return el.decode().catch(() => {}); });
    const c = await shot(page, `picker-galaxy-${view}-${t}`, card);
    check(c.lit > 0.05, `the card looks empty (${(c.lit * 100).toFixed(1)} % lit)`);
    return `${s.webp}; ${c.webp}`;
  });
  await step(`[${view} ${t}] Galaxy runs full-screen and dismisses`, page, () => previewGalaxy(page, `overlay-${view}-${t}`));
  await ctx.close();
}

// -- 3. Reduced motion -------------------------------------------------------------
// The contract's test: with reduced motion the frame changes at most half as much as in normal
// mode. Both runs open Galaxy the same way and compare two shots taken two seconds apart.
async function motionOver2s(reducedMotion, name) {
  const { ctx, page } = await context('desktop', { reducedMotion });
  await login(page, 'robin.e2e', PASSWORD);
  await page.goto(settingsUrl(robin));
  await page.check('input[name="lull_saver"][value="galaxy"]');
  await page.click('[data-lull-preview-selected]');
  check(await waitState(page, ['running', 'fallback']) === 'running', 'not running');
  await page.waitForTimeout(2000);
  const overlay = page.locator('.lull-overlay');
  const a = join(OUT, `${name}-a.png`), b = join(OUT, `${name}-b.png`);
  await overlay.screenshot({ path: a });
  await page.waitForTimeout(2000);
  await overlay.screenshot({ path: b });
  const pic = await shot(page, name, overlay);
  await page.keyboard.press('Escape');
  await ctx.close();
  // Mean absolute pixel difference, 0 (identical) to 1.
  const r = spawnSync('compare', ['-metric', 'MAE', a, b, 'null:'], { encoding: 'utf8' });
  rmSync(a); rmSync(b);
  const mae = Number.parseFloat((r.stderr.match(/\(([0-9.e-]+)\)/) || [])[1]);
  check(Number.isFinite(mae), `compare said ${r.stderr}`);
  return { mae, webp: pic.webp };
}
theme('dark');
{
  const { ctx, page } = await context('desktop');
  await step('[reduced motion] Galaxy moves at most half as much as in normal mode', page, async () => {
    const normal = await motionOver2s('no-preference', 'overlay-motion-normal');
    const calm = await motionOver2s('reduce', 'overlay-reduced-motion');
    check(calm.mae <= normal.mae / 2, `reduced ${calm.mae} vs normal ${normal.mae}`);
    return `mean pixel change over 2 s: reduced ${calm.mae.toFixed(5)}, normal ${normal.mae.toFixed(5)} (${(100 * calm.mae / normal.mae).toFixed(0)} %); ${calm.webp}`;
  });
  await ctx.close();
}

await browser.close();
resetUserSettings();
theme('light');
record('no console errors', consoleErrors.length === 0, consoleErrors.length ? consoleErrors.slice(0, 10) : 'none on any page');
record('no requests off the stack', offsite.length === 0, offsite.length ? offsite.slice(0, 10) : 'none');
writeFileSync(join(OUT, 'results.json'), JSON.stringify({ base: BASE, results, consoleErrors, offsite, shots }, null, 2) + '\n');
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} steps passed; ${shots.length} shots in ${OUT}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
