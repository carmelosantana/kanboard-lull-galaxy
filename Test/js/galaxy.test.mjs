// The saver against the real three.js that Lull vendors, with a recording stand-in for
// WebGLRenderer (Node has no WebGL). Lull sits next to this plugin, as in the harness and in CI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as REAL from '../../../Lull/Assets/vendor/three/three.module.js';
import saver from '../../Assets/js/galaxy.js';
import { QUALITY, hashFloats } from '../../Assets/js/gen.js';

// Every GPU-backed object the saver makes is recorded, so dispose() can be checked against them.
function trackedThree() {
  const made = [];
  const T = { ...REAL };
  for (const name of ['BufferGeometry', 'PlaneGeometry', 'CircleGeometry', 'ShaderMaterial', 'RawShaderMaterial', 'PointsMaterial',
    'MeshBasicMaterial', 'WebGLRenderTarget', 'Texture', 'DataTexture', 'CanvasTexture']) {
    const Base = REAL[name];
    T[name] = class extends Base {
      constructor(...args) {
        super(...args);
        const rec = { kind: name, obj: this, disposed: false };
        this.addEventListener('dispose', () => { rec.disposed = true; });
        made.push(rec);
      }
    };
  }
  const renderers = [];
  T.WebGLRenderer = class FakeRenderer {
    constructor(opts) {
      this.canvas = opts.canvas;
      this.domElement = opts.canvas;
      this.disposed = false;
      this.size = [0, 0];
      this.pr = 1;
      this.frames = 0;
      this.targets = [];
      this.info = { autoReset: true, render: { calls: 0, triangles: 0, points: 0, lines: 0, frame: 0 }, reset() { Object.assign(this.render, { calls: 0, triangles: 0, points: 0 }); } };
      this.extensions = { has: () => true };
      this.capabilities = { isWebGL2: true, maxTextureSize: 4096 };
      renderers.push(this);
    }
    setPixelRatio(p) { this.pr = p; }
    getPixelRatio() { return this.pr; }
    setSize(w, h) { this.size = [w, h]; }
    getDrawingBufferSize(v) { return v.set(this.size[0] * this.pr, this.size[1] * this.pr); }
    setClearColor() {}
    setRenderTarget(t) { this.target = t; }
    clear() {}
    resetState() {}
    render(scene, camera) {
      if (this.disposed) throw new Error('render after dispose');
      if (this.throwOnRender) throw new Error('boom');
      this.targets.push(this.target ?? null);
      // Which output each material is drawn to: three builds a separate program per output.
      this.drawn = this.drawn ?? new Set();
      scene.traverseVisible(o => { if (o.material) this.drawn.add(`${o.material.uuid}:${this.target ? 'target' : 'screen'}`); });
      this.lastScene = scene;
      this.lastCamera = camera;
      scene.traverseVisible(o => { if (o.isPoints || o.isMesh) this.info.render.calls++; });
    }
    compileAsync(scene, camera) {
      this.compiled = this.compiled ?? new Set();
      this.compiledFor = this.compiledFor ?? new Set();
      scene.traverse(o => {
        if (!o.material) return;
        this.compiled.add(o.material);
        this.compiledFor.add(`${o.material.uuid}:${this.target ? 'target' : 'screen'}`);
      });
      return Promise.resolve(scene);
    }
    dispose() { this.disposed = true; }
  };
  return { T, made, renderers };
}

// Lull's clock (docs/addon-contract.md): the only time source and frame scheduler. Here
// time is virtual, as in the eval harness: a frame runs only when the test steps it.
function manualClock(start = 1000) {
  let t = start, queue = new Map(), next = 1;
  return {
    now: () => t,
    requestFrame(cb) { const h = next++; queue.set(h, cb); return h; },
    cancelFrame(h) { queue.delete(h); },
    pending: () => queue.size,
    step(ms = 1000 / 60) {
      t += ms;
      const due = [...queue.values()];
      queue = new Map();
      due.forEach(cb => cb(t));
      return due.length;
    },
  };
}

// The saver must not reach for the browser's own scheduler or clock.
function forbidGlobals() {
  globalThis.requestAnimationFrame = () => { throw new Error('use ctx.clock.requestFrame'); };
  globalThis.cancelAnimationFrame = () => { throw new Error('use ctx.clock.cancelFrame'); };
}
forbidGlobals();

function makeCtx(over = {}) {
  const { T, made, renderers } = trackedThree();
  const errors = [];
  const ctx = {
    THREE: T, seed: 'lull', rng: Math.random, reducedMotion: false, quality: 'low',
    clock: manualClock(), pixelRatio: 1, onError: (e) => errors.push(e), ...over,
  };
  return { ctx, made, renderers, errors };
}

const canvas = () => ({ width: 300, height: 150, style: {}, addEventListener() {}, removeEventListener() {} });

function starsOf(scene) {
  let found = null;
  scene.traverse(o => { if (o.isPoints && o.name === 'stars') found = o; });
  return found;
}

test('the module exports the galaxy saver and an instance has the contract methods', async () => {
  assert.equal(saver.id, 'galaxy');
  assert.equal(typeof saver.create, 'function');
  const { ctx } = makeCtx();
  const s = await saver.create(canvas(), ctx);
  for (const m of ['start', 'stop', 'resize', 'dispose']) assert.equal(typeof s[m], 'function', m);
  s.dispose();
});

// The first frame would otherwise stall while every shader compiles: create() does it up front.
test('create resolves only after every material has compiled', async () => {
  for (const quality of ['low', 'high']) {
    const { ctx, made, renderers } = makeCtx({ quality });
    const pending = saver.create(canvas(), ctx);
    assert.ok(pending instanceof Promise, 'create returns a Promise');
    const s = await pending;
    const materials = made.filter(m => m.kind === 'ShaderMaterial').map(m => m.obj);
    assert.ok(materials.length >= 6);
    const missing = materials.filter(m => !renderers[0].compiled?.has(m));
    assert.equal(missing.length, 0, `${quality}: ${missing.length} materials not compiled`);
    s.dispose();
  }
});

test('quality sets the star count, and only medium and high post-process', async () => {
  for (const quality of ['low', 'medium', 'high']) {
    const { ctx, made } = makeCtx({ quality });
    const s = await saver.create(canvas(), ctx);
    s.resize(640, 360);
    s.renderAt(5);
    assert.equal(starsOf(s.scene).geometry.attributes.position.count, QUALITY[quality].stars, quality);
    const targets = made.filter(m => m.kind === 'WebGLRenderTarget').length;
    if (quality === 'low') assert.equal(targets, 0, 'low renders straight to the screen');
    else assert.ok(targets >= 3, `${quality} makes bloom targets (${targets})`);
    s.dispose();
  }
});

test('an unknown quality falls back to medium', async () => {
  const { ctx } = makeCtx({ quality: 'ultra' });
  const s = await saver.create(canvas(), ctx);
  assert.equal(starsOf(s.scene).geometry.attributes.position.count, QUALITY.medium.stars);
  s.dispose();
});

test('the same seed builds the same galaxy and another seed a different one', async () => {
  const build = async (seed) => {
    const { ctx } = makeCtx({ seed });
    const s = await saver.create(canvas(), ctx);
    const h = hashFloats(starsOf(s.scene).geometry.attributes.position.array);
    s.dispose();
    return h;
  };
  assert.equal(await build('lull'), await build('lull'));
  assert.notEqual(await build('lull'), await build('other'));
  assert.equal(await build(7), await build(7));
});

test('dispose frees every geometry, material and render target, ten cycles running', async () => {
  let perCycle = null;
  for (let cycle = 0; cycle < 10; cycle++) {
    const { ctx, made, renderers } = makeCtx({ quality: cycle % 2 ? 'high' : 'medium' });
    const s = await saver.create(canvas(), ctx);
    s.resize(800, 450);
    s.start();
    ctx.clock.step();
    s.renderAt(12);
    s.stop();
    s.dispose();
    const left = made.filter(m => !m.disposed).map(m => m.kind);
    assert.deepEqual(left, [], `cycle ${cycle}: undisposed ${left.join(', ')}`);
    assert.ok(renderers.every(r => r.disposed), 'the renderer is disposed');
    if (cycle < 2) perCycle = made.length; // high and medium each make a fixed set
  }
  assert.ok(perCycle > 0);
});

test('start runs frames off the injected clock, stop halts them, start resumes', async () => {
  const { ctx } = makeCtx();
  const clock = ctx.clock;
  const s = await saver.create(canvas(), ctx);
  s.resize(320, 200);
  s.start();
  s.start(); // a second start schedules nothing more
  assert.equal(clock.pending(), 1);
  for (let i = 0; i < 60; i++) clock.step(1000 / 60);
  const t1 = s.time();
  assert.ok(Math.abs(t1 - 1) < 1e-9, `sixty virtual frames are one saver second (${t1})`);
  s.stop();
  assert.equal(clock.pending(), 0, 'stop leaves no frame scheduled');
  clock.step(60000);
  s.start();
  clock.step(1000 / 60);
  clock.step(1000 / 60);
  assert.ok(s.time() - t1 < 0.1, 'time does not jump across a stop');
  s.stop();
  s.dispose();
  assert.equal(clock.pending(), 0);
});

test('reduced motion slows the galaxy to a near-standstill and never flies the camera', async () => {
  const run = async (reducedMotion) => {
    const { ctx } = makeCtx({ reducedMotion });
    const s = await saver.create(canvas(), ctx);
    s.resize(640, 360);
    const spin = [];
    const cam = [];
    for (let t = 0; t <= 600; t += 5) {
      s.renderAt(t);
      spin.push(s.galaxyTime());
      cam.push(s.camera.position.clone());
    }
    s.dispose();
    return { spin, cam };
  };
  const normal = await run(false), calm = await run(true);
  assert.ok(calm.spin.at(-1) < normal.spin.at(-1) * 0.15, 'galaxy time crawls');
  const moved = Math.max(...calm.cam.map(p => p.distanceTo(calm.cam[0])));
  assert.ok(moved < 1, `camera stays put (${moved})`);
});

test('the camera makes an occasional cinematic flight in toward the disk and back', async () => {
  const { ctx } = makeCtx({ seed: 99 });
  const s = await saver.create(canvas(), ctx);
  s.resize(640, 360);
  const dist = [];
  for (let t = 0; t <= 600; t += 1) {
    s.renderAt(t);
    dist.push(s.camera.position.length());
  }
  s.dispose();
  const far = Math.max(...dist), near = Math.min(...dist);
  assert.ok(near < far * 0.5, `a flight comes close (${near.toFixed(1)} vs ${far.toFixed(1)})`);
  assert.ok(dist.slice(0, 20).every(d => d > far * 0.7), 'it opens on the whole galaxy');
  const step = Math.max(...dist.slice(1).map((d, i) => Math.abs(d - dist[i])));
  assert.ok(step < far * 0.08, `the flight is smooth (largest 1 s step ${step.toFixed(2)})`);
  let flights = 0;
  for (let i = 1; i < dist.length; i++) if (dist[i - 1] >= far * 0.6 && dist[i] < far * 0.6) flights++;
  assert.ok(flights >= 2 && flights <= 8, `occasional: ${flights} flights in ten minutes`);
});

test('resize sets the renderer, the camera aspect and the bloom targets', async () => {
  const { ctx, made, renderers } = makeCtx({ quality: 'high', pixelRatio: 2 });
  const s = await saver.create(canvas(), ctx);
  s.resize(1000, 500);
  assert.deepEqual(renderers[0].size, [1000, 500]);
  assert.equal(renderers[0].pr, 2);
  assert.equal(s.camera.aspect, 2);
  const full = made.filter(m => m.kind === 'WebGLRenderTarget').map(m => m.obj.width);
  assert.ok(full.includes(2000), `scene target at device pixels (${full})`);
  s.dispose();
});

test('a failing frame reports through onError and stops the loop', async () => {
  const { ctx, renderers, errors } = makeCtx();
  const s = await saver.create(canvas(), ctx);
  s.resize(320, 200);
  s.start();
  renderers[0].throwOnRender = true;
  ctx.clock.step();
  assert.equal(errors.length, 1);
  assert.equal(ctx.clock.pending(), 0, 'no frame after an error');
  s.dispose();
});

test('frame stats count draw calls per frame within the spec budget', async () => {
  const spec = (await import('node:fs')).readFileSync(new URL('../../spec.json', import.meta.url), 'utf8');
  const { budgets } = JSON.parse(spec);
  for (const quality of ['low', 'medium', 'high']) {
    const { ctx } = makeCtx({ quality });
    const s = await saver.create(canvas(), ctx);
    s.resize(640, 360);
    s.renderAt(3);
    const calls = s.stats().calls;
    assert.ok(calls > 0 && calls <= budgets.drawCallsMax, `${quality}: ${calls} calls`);
    s.dispose();
  }
});

// The rim of the disk, projected: how much of the screen width it spans.
function rimSpan(s, p) {
  let lo = Infinity, hi = -Infinity;
  for (let a = 0; a < 2 * Math.PI; a += Math.PI / 90) {
    const v = new REAL.Vector3(p.radius * Math.cos(a), 0, p.radius * Math.sin(a)).project(s.camera);
    lo = Math.min(lo, v.x); hi = Math.max(hi, v.x);
  }
  return { lo, hi, span: (hi - lo) / 2 };
}

test('the galaxy fills a portrait phone and a landscape screen without spilling far off either', async () => {
  const { galaxyParams } = await import('../../Assets/js/gen.js');
  for (const seed of [1, 2, 3, 20261221]) {
    for (const [w, h] of [[375, 812], [1280, 800]]) {
      const { ctx } = makeCtx({ seed });
      const s = await saver.create(canvas(), ctx);
      s.resize(w, h);
      s.renderAt(0);
      s.camera.updateMatrixWorld();
      const { lo, hi, span } = rimSpan(s, galaxyParams(seed));
      s.dispose();
      assert.ok(span >= 0.85, `seed ${seed} ${w}x${h}: the disk spans ${(span * 100).toFixed(0)} % of the width`);
      assert.ok(lo > -1.25 && hi < 1.25, `seed ${seed} ${w}x${h}: the rim runs off screen (${lo.toFixed(2)}..${hi.toFixed(2)})`);
    }
  }
});

// three only frees a program's shaders once the program has been used, so warming a variant that
// is never drawn (screen instead of render target, or the reverse) leaks GL shader objects.
test('warm-up compiles each material for exactly the output it is drawn to', async () => {
  for (const quality of ['low', 'medium', 'high']) {
    const { ctx, renderers } = makeCtx({ quality });
    const s = await saver.create(canvas(), ctx);
    s.resize(640, 360);
    const warmed = new Set(renderers[0].compiledFor);
    s.renderAt(5);
    const drawn = renderers[0].drawn;
    const unused = [...warmed].filter(k => !drawn.has(k));
    const cold = [...drawn].filter(k => !warmed.has(k));
    assert.deepEqual(unused, [], `${quality}: ${unused.length} warmed variants never drawn`);
    assert.deepEqual(cold, [], `${quality}: ${cold.length} drawn variants not warmed`);
    s.dispose();
  }
});

// Scene time is clock time since start(), so the stepped frame at 2 s is the frame renderAt(2) draws.
test('the stepped frame at two seconds matches renderAt(2)', async () => {
  const stepped = makeCtx({ quality: 'medium', clock: manualClock(0) });
  const a = await saver.create(canvas(), stepped.ctx);
  a.resize(640, 360);
  a.start();
  while (stepped.ctx.clock.now() < 2000 - 1e-6) stepped.ctx.clock.step(1000 / 60);
  const fromClock = { t: a.time(), g: a.galaxyTime(), cam: a.camera.position.toArray(), q: a.camera.quaternion.toArray() };
  a.stop();
  a.dispose();

  const direct = makeCtx({ quality: 'medium', clock: manualClock(0) });
  const b = await saver.create(canvas(), direct.ctx);
  b.resize(640, 360);
  b.renderAt(2);
  const atTwo = { t: b.time(), g: b.galaxyTime(), cam: b.camera.position.toArray(), q: b.camera.quaternion.toArray() };
  b.dispose();

  assert.ok(Math.abs(fromClock.t - 2) < 1e-9, `stepped scene time ${fromClock.t}`);
  assert.ok(Math.abs(fromClock.g - atTwo.g) < 1e-9);
  fromClock.cam.forEach((v, i) => assert.ok(Math.abs(v - atTwo.cam[i]) < 1e-6, `camera ${fromClock.cam} vs ${atTwo.cam}`));
  fromClock.q.forEach((v, i) => assert.ok(Math.abs(v - atTwo.q[i]) < 1e-9, 'camera rotation'));
});
