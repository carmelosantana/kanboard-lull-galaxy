import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeRng, galaxyParams, generateStars, starPosition, armWeight,
  generateDust, dustWeight, generateNebulae, nebulaWeight, generateBackground,
  angularVelocity, circularVelocity, temperatureToRGB, hashFloats, QUALITY,
} from '../../Assets/js/gen.js';

// -- seeded randomness -------------------------------------------------------

test('the same seed gives the same random sequence, numbers and strings alike', () => {
  for (const seed of [1, 42, 'lull', 'Galaxy']) {
    const a = makeRng(seed), b = makeRng(seed);
    const xs = Array.from({ length: 50 }, a), ys = Array.from({ length: 50 }, b);
    assert.deepEqual(xs, ys);
    assert.ok(xs.every(x => x >= 0 && x < 1));
  }
  assert.notDeepEqual(Array.from({ length: 5 }, makeRng(1)), Array.from({ length: 5 }, makeRng(2)));
});

// -- the seed shapes the galaxy -----------------------------------------------

test('arm count, twist and bulge come from the seed and stay in range', () => {
  const seen = new Set();
  for (let s = 0; s < 200; s++) {
    const p = galaxyParams(s);
    assert.deepEqual(p, galaxyParams(s));
    assert.ok(Number.isInteger(p.arms) && p.arms >= 2 && p.arms <= 5, `arms ${p.arms}`);
    assert.ok(p.twist >= 2 && p.twist <= 4.5, `twist ${p.twist}`); // tighter reads as rings
    assert.ok(p.bulge >= 0.08 && p.bulge <= 0.25, `bulge ${p.bulge}`);
    seen.add(p.arms);
  }
  assert.deepEqual([...seen].sort(), [2, 3, 4, 5], 'every arm count is reachable');
});

// -- rotation curve -----------------------------------------------------------

test('the rotation curve rises then flattens, and inner stars turn faster', () => {
  const p = galaxyParams(7);
  assert.ok(Number.isFinite(angularVelocity(0, p)) && angularVelocity(0, p) > 0);
  let last = Infinity;
  for (let r = 0; r <= p.radius * 1.5; r += p.radius / 50) {
    const w = angularVelocity(r, p);
    assert.ok(w < last, `angular velocity must fall with radius (r=${r})`);
    last = w;
  }
  assert.ok(circularVelocity(p.core * 0.2, p) < circularVelocity(p.core * 2, p), 'velocity rises in the core');
  const outer = circularVelocity(p.radius, p), far = circularVelocity(p.radius * 1.5, p);
  assert.ok(Math.abs(far - outer) / outer < 0.03, 'the curve is flat in the disk');
});

// -- temperature to colour ----------------------------------------------------

test('cool stars are red, Sun-like stars near white, hot stars blue', () => {
  const [r1, g1, b1] = temperatureToRGB(3000);
  assert.ok(r1 > g1 && g1 > b1 && b1 < 0.5, `3000K ${[r1, g1, b1]}`);
  const sun = temperatureToRGB(5800);
  assert.ok(sun.every(c => c > 0.8), `5800K ${sun}`);
  const d65 = temperatureToRGB(6500);
  assert.ok(Math.max(...d65) - Math.min(...d65) < 0.12, `6500K is close to white ${d65}`);
  const [r3, , b3] = temperatureToRGB(20000);
  assert.ok(b3 === 1 && r3 < 0.85, `20000K ${[r3, b3]}`);
  let ratio = 0;
  for (let t = 2000; t <= 30000; t += 1000) {
    const [r, g, b] = temperatureToRGB(t);
    assert.ok(Math.max(r, g, b) === 1 && Math.min(r, g, b) >= 0, `normalised at ${t}`);
    assert.ok(b / r > ratio, `blue/red rises with temperature at ${t}`);
    ratio = b / r;
  }
});

// -- star generation ----------------------------------------------------------

test('generation is deterministic from the seed and the count follows quality', () => {
  const a = generateStars(galaxyParams('lull'), 20000, 'lull');
  const b = generateStars(galaxyParams('lull'), 20000, 'lull');
  const c = generateStars(galaxyParams('other'), 20000, 'other');
  assert.equal(a.count, 20000);
  assert.equal(a.orbit.length, 20000 * 4);
  assert.equal(a.color.length, 20000 * 3);
  assert.equal(a.size.length, 20000);
  assert.equal(hashFloats(a.orbit), hashFloats(b.orbit));
  assert.equal(hashFloats(a.color), hashFloats(b.color));
  assert.notEqual(hashFloats(a.orbit), hashFloats(c.orbit));
  assert.ok(QUALITY.low.stars < QUALITY.medium.stars && QUALITY.medium.stars < QUALITY.high.stars);
  assert.ok(QUALITY.high.stars >= 300000, 'hundreds of thousands of stars on high');
});

test('the generated positions hash to a pinned value', () => {
  // Pinned so a change to the generator shows up as a deliberate edit here.
  const p = galaxyParams(20261221);
  const s = generateStars(p, 4096, 20261221);
  const pos = new Float32Array(s.count * 3);
  for (let i = 0; i < s.count; i++) pos.set(starPosition(s.orbit, i, 0, p), i * 3);
  assert.equal(hashFloats(pos), PINNED_HASH);
});

test('the bulge is cooler and older than the young arm population', () => {
  const p = galaxyParams(3), s = generateStars(p, 30000, 3);
  let inner = 0, innerN = 0, young = 0, youngN = 0;
  for (let i = 0; i < s.count; i++) {
    const R = s.orbit[i * 4], affinity = s.orbit[i * 4 + 3];
    const blueness = s.color[i * 3 + 2] - s.color[i * 3];
    if (R < p.core) { inner += blueness; innerN++; }
    if (affinity > 0.8) { young += blueness; youngN++; }
  }
  assert.ok(innerN > 500 && youngN > 500, `${innerN} bulge, ${youngN} young`);
  assert.ok(young / youngN > inner / innerN + 0.2, 'young arm stars are bluer than the bulge');
});

// -- arms ---------------------------------------------------------------------

// Light from stars in a ring, binned by angle. Arms show as peaks. With unwind, the
// angle is measured from the spiral (minus twist·ln r), so a wide ring keeps its peaks sharp.
function ringHistogram(p, s, t, r0, r1, bins = 72, unwind = false, weigh = armWeight) {
  const h = new Float64Array(bins);
  for (let i = 0; i < s.count; i++) {
    const [x, , z] = starPosition(s.orbit, i, t, p);
    const r = Math.hypot(x, z);
    if (r < r0 || r > r1) continue;
    const tau = 2 * Math.PI;
    const a = (((Math.atan2(z, x) + (unwind ? p.twist * Math.log(r) : 0)) % tau) + tau) % tau;
    h[Math.floor(a / (2 * Math.PI) * bins) % bins] += s.size[i] * weigh(s.orbit, i, t, p);
  }
  return h;
}

// The m-fold Fourier amplitude: how strongly the ring has m evenly spaced peaks.
function fourier(h, m) {
  let c = 0, s = 0, total = 0;
  h.forEach((v, k) => { const a = 2 * Math.PI * k / h.length; c += v * Math.cos(m * a); s += v * Math.sin(m * a); total += v; });
  return { amp: Math.hypot(c, s) / total, phase: Math.atan2(s, c) / m };
}

test('light in each ring has one peak per arm, and the arms stay put as stars orbit', () => {
  for (const seed of [11, 12, 13, 14]) {
    const p = galaxyParams(seed), s = generateStars(p, 60000, seed);
    for (const t of [0, 3600 * 6]) { // a fresh start and six hours in: no winding up
      const h = ringHistogram(p, s, t, p.radius * 0.3, p.radius * 0.6, 72, true);
      const own = fourier(h, p.arms).amp;
      const other = fourier(h, p.arms === 2 ? 3 : p.arms - 1).amp;
      assert.ok(own > 0.15, `seed ${seed} t=${t}: ${p.arms}-arm amplitude ${own}`);
      assert.ok(own > 2 * other, `seed ${seed} t=${t}: ${own} vs ${other}`);
    }
  }
});

// Stars turn toward +theta, so trailing arms fall back in angle as the radius grows.
test('the arms trail as a logarithmic spiral: the peak angle falls by twist·ln(r)', () => {
  const p = galaxyParams(21), s = generateStars(p, 80000, 21);
  const phase = (r0, r1) => fourier(ringHistogram(p, s, 0, r0, r1), p.arms).phase;
  const a = phase(p.radius * 0.3, p.radius * 0.36), b = phase(p.radius * 0.6, p.radius * 0.66);
  const expected = -p.twist * Math.log(0.63 / 0.33);
  const period = 2 * Math.PI / p.arms;
  let d = (b - a - expected) % period;
  if (d > period / 2) d -= period; if (d < -period / 2) d += period;
  assert.ok(Math.abs(d) < period * 0.15, `phase shift off by ${d.toFixed(3)} rad`);
});

test('stars really orbit: an inner star sweeps more angle than an outer one', () => {
  const p = galaxyParams(5), s = generateStars(p, 5000, 5);
  let inner = -1, outer = -1;
  for (let i = 0; i < s.count; i++) {
    const R = s.orbit[i * 4];
    if (inner < 0 && R > p.radius * 0.15 && R < p.radius * 0.2) inner = i;
    if (outer < 0 && R > p.radius * 0.8 && R < p.radius * 0.9) outer = i;
  }
  const swept = (i) => {
    const [x0, , z0] = starPosition(s.orbit, i, 0, p), [x1, , z1] = starPosition(s.orbit, i, 60, p);
    let d = Math.atan2(z1, x1) - Math.atan2(z0, x0);
    return Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
  };
  assert.ok(swept(inner) > 1.5 * swept(outer), `${swept(inner)} vs ${swept(outer)}`);
});

test('dust, nebulae and the background starfield are seeded too', () => {
  const p = galaxyParams(8);
  for (const gen of [generateDust, generateNebulae]) {
    const a = gen(p, 3000, 8), b = gen(p, 3000, 8), c = gen(p, 3000, 9);
    assert.equal(a.count, 3000);
    assert.equal(hashFloats(a.orbit), hashFloats(b.orbit));
    assert.notEqual(hashFloats(a.orbit), hashFloats(c.orbit));
  }
  const bg = generateBackground(2000, 8);
  assert.equal(bg.position.length, 6000);
  assert.equal(hashFloats(bg.position), hashFloats(generateBackground(2000, 8).position));
  for (let i = 0; i < 2000; i++) {
    const d = Math.hypot(bg.position[i * 3], bg.position[i * 3 + 1], bg.position[i * 3 + 2]);
    assert.ok(d > p.radius * 5, 'the background sits well outside the galaxy');
  }
});

test('nebulae glow only on the arm crests and dust lies along the inner edge', () => {
  const p = galaxyParams(31);
  const neb = generateNebulae(p, 20000, 31), dust = generateDust(p, 40000, 31);
  const stars = generateStars(p, 60000, 31);
  const ring = (set, weigh) => fourier(ringHistogram(p, set, 0, p.radius * 0.3, p.radius * 0.6, 72, true, weigh), p.arms);
  const crest = ring(stars, armWeight), glow = ring(neb, nebulaWeight), lane = ring(dust, dustWeight);
  assert.ok(glow.amp > crest.amp, `nebulae are more confined than stars (${glow.amp} vs ${crest.amp})`);
  assert.ok(lane.amp > 0.3, `dust follows the arms (${lane.amp})`);
  // Inner edge: in the unwound frame the lane sits just behind the crest in angle.
  const period = 2 * Math.PI / p.arms;
  let d = (lane.phase - crest.phase) % period;
  if (d > period / 2) d -= period; if (d < -period / 2) d += period;
  assert.ok(d < 0 && d > -period / 3, `dust lane offset ${d.toFixed(3)} rad`);
});

const PINNED_HASH = 'b88f7488';
