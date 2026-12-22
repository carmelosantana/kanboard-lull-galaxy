// LullGalaxy generator: pure functions, no three.js and no DOM, so Node can test them.
//
// The galaxy model. Every star keeps a circular orbit of radius R and turns at the
// angular velocity of a flat rotation curve, so inner stars lap outer ones. The arms
// are not made of fixed stars (that would wind up within minutes): they are a density
// wave, an m-armed logarithmic spiral turning rigidly at the pattern speed. A star is
// lit when its orbit carries it through a crest and fades when it leaves, the way young
// blue stars form in the arms and die before they drift far. Old stars respond weakly,
// so the disk keeps its glow between the arms. The arms therefore never wind up, however
// long the saver runs, while every star still really orbits.
//
// The same formulas live in the vertex shaders in galaxy.js; keep the two in step.

export const QUALITY = Object.freeze({
  low: Object.freeze({ stars: 60000, dust: 6000, nebulae: 240, background: 3000, bloom: 0 }),
  medium: Object.freeze({ stars: 180000, dust: 14000, nebulae: 480, background: 6000, bloom: 1 }),
  high: Object.freeze({ stars: 400000, dust: 28000, nebulae: 800, background: 9000, bloom: 2 }),
});

// -- randomness ---------------------------------------------------------------

function seedToInt(seed) {
  const s = String(seed);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// mulberry32: small, fast, and identical on every engine.
export function makeRng(seed) {
  let a = seedToInt(seed);
  return function rng() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng) {
  let u = 0;
  while (u === 0) u = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

// -- the shape of one galaxy --------------------------------------------------

export function galaxyParams(seed) {
  const rng = makeRng('params:' + seed);
  const radius = 100;
  const arms = 2 + Math.floor(rng() * 4);
  const twist = 2.5 + rng() * 3.5;
  const bulge = 0.08 + rng() * 0.17;
  const core = bulge * radius;
  // Outer disk turns once in about 40 minutes; the core in a few.
  const vMax = (radius * 2 * Math.PI) / (2400 * (0.85 + rng() * 0.3));
  const p = {
    radius, arms, twist, bulge, core, vMax,
    phase: rng() * 2 * Math.PI,
    ecc: 0.02 + rng() * 0.03,
    sharp: 2.5 + rng() * 1.5,
    thickness: 1.2 + rng() * 1.2,
    // Rare tint shift: some galaxies are a touch warmer, some cooler.
    warmth: (rng() - 0.5) * 0.3,
  };
  // The pattern turns rigidly with the stars at the corotation radius.
  p.patternSpeed = angularVelocity(radius * (0.55 + rng() * 0.2), p);
  return Object.freeze(p);
}

// -- rotation curve: v rises through the core then stays flat ------------------

export function circularVelocity(r, p) {
  return (p.vMax * r) / Math.sqrt(r * r + p.core * p.core);
}

export function angularVelocity(r, p) {
  return p.vMax / Math.sqrt(r * r + p.core * p.core);
}

// -- temperature to colour ----------------------------------------------------

// Wyman, Sloan and Shirley (2013) multi-lobe fit to the CIE 1931 2° observer.
function lobe(l, mu, s1, s2) {
  const t = (l - mu) / (l < mu ? s1 : s2);
  return Math.exp(-0.5 * t * t);
}

function planck(lambdaNm, T) {
  const l = lambdaNm * 1e-9;
  const c2 = 1.4387769e-2; // hc/k in m·K
  return 1 / (Math.pow(l, 5) * (Math.exp(c2 / (l * T)) - 1));
}

function srgbEncode(c) {
  if (c >= 1) return 1;
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

// A blackbody's colour as display sRGB, brightest channel scaled to 1.
export function temperatureToRGB(T) {
  let X = 0, Y = 0, Z = 0;
  for (let l = 380; l <= 780; l += 5) {
    const e = planck(l, T);
    X += e * (1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2));
    Y += e * (0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1));
    Z += e * (1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8));
  }
  const rgb = [
    3.2406 * X - 1.5372 * Y - 0.4986 * Z,
    -0.9689 * X + 1.8758 * Y + 0.0415 * Z,
    0.0557 * X - 0.204 * Y + 1.057 * Z,
  ].map(c => Math.max(c, 0));
  const max = Math.max(...rgb);
  return rgb.map(c => srgbEncode(c / max));
}

// A small cache: colours are smooth in T, so 64 K steps are plenty.
const colorCache = new Map();
function cachedColor(T) {
  const k = Math.round(T / 64) * 64;
  let c = colorCache.get(k);
  if (!c) { c = temperatureToRGB(k); colorCache.set(k, c); }
  return c;
}

// -- star generation ----------------------------------------------------------

// Stars come in three populations: the bulge (old, cool, puffy), the old disk
// (warm, smooth, weakly tied to the arms) and the young disk (hot, thin, lit only
// in the arms, half of them born in tight clusters that shear apart slowly).
// orbit holds [R, theta0, height, armAffinity] per star; size is relative brightness.
export function generateStars(p, count, seed) {
  const rng = makeRng('stars:' + seed);
  const orbit = new Float32Array(count * 4);
  const color = new Float32Array(count * 3);
  const size = new Float32Array(count);
  const nBulge = Math.floor(count * (0.1 + p.bulge * 0.6));
  const nYoung = Math.floor(count * 0.32);
  let cluster = null, clusterLeft = 0;

  for (let i = 0; i < count; i++) {
    let R, theta, y, aff, T, s;
    if (i < nBulge) {
      R = p.core * 0.9 * Math.abs(gaussian(rng)) + p.core * 0.15 * rng();
      theta = rng() * 2 * Math.PI;
      const squash = 1 - Math.min(R / (p.core * 2.5), 1) * 0.7;
      y = gaussian(rng) * p.core * 0.45 * squash;
      aff = 0.05 * rng();
      T = 2800 + 2600 * Math.pow(rng(), 1.6);
      s = 0.5 + 0.8 * rng();
    } else if (i < nBulge + nYoung) {
      if (clusterLeft <= 0 && rng() < 0.5) {
        cluster = { R: p.core * 0.9 + rng() * (p.radius - p.core * 0.9), theta: rng() * 2 * Math.PI };
        clusterLeft = 20 + Math.floor(rng() * 60);
      }
      if (clusterLeft > 0) {
        R = cluster.R + gaussian(rng) * 0.6;
        theta = cluster.theta + (gaussian(rng) * 0.6) / cluster.R;
        clusterLeft--;
      } else {
        R = p.core * 0.8 + Math.pow(rng(), 0.85) * (p.radius * 1.02 - p.core * 0.8);
        theta = rng() * 2 * Math.PI;
      }
      y = gaussian(rng) * p.thickness * 0.35;
      aff = 0.82 + 0.18 * rng();
      T = 7500 * Math.pow(30000 / 7500, Math.pow(rng(), 1.5)); // log-spaced, weighted to the cooler end
      s = 1.1 + 1.6 * rng() + (rng() < 0.02 ? 2.5 : 0);
    } else {
      R = -Math.log(1 - rng() * 0.985) * p.radius * 0.28 + p.core * 0.3;
      if (R > p.radius * 1.15) R = p.radius * (0.4 + rng() * 0.7);
      theta = rng() * 2 * Math.PI;
      y = gaussian(rng) * p.thickness * (0.6 + 0.6 * Math.exp(-R / p.radius));
      aff = 0.25 + 0.2 * rng();
      T = 3000 + 4500 * Math.pow(rng(), 1.8);
      s = 0.55 + 0.9 * rng() + (rng() < 0.01 ? 1.5 : 0);
    }
    T *= 1 - p.warmth * 0.25;
    orbit[i * 4] = R;
    orbit[i * 4 + 1] = theta;
    orbit[i * 4 + 2] = y;
    orbit[i * 4 + 3] = aff;
    const c = cachedColor(T);
    color[i * 3] = c[0];
    color[i * 3 + 1] = c[1];
    color[i * 3 + 2] = c[2];
    size[i] = s;
  }
  return { count, orbit, color, size };
}

// Where the arm crest sits: the angle of the spiral at radius R and time t.
function armPhase(R, theta, t, p) {
  const spiral = p.twist * Math.log(Math.max(R, 1) / p.core) + p.phase + p.patternSpeed * t;
  return p.arms * (theta - spiral);
}

// A star's position at time t: its orbit angle, nudged radially by the density wave.
export function starPosition(orbit, i, t, p) {
  const R = orbit[i * 4], theta = orbit[i * 4 + 1] + angularVelocity(R, p) * t;
  const r = R * (1 + p.ecc * Math.cos(armPhase(R, theta, t, p)));
  return [r * Math.cos(theta), orbit[i * 4 + 2], r * Math.sin(theta)];
}

// How brightly a star shows at time t: 1 for a star indifferent to the arms, peaked
// on the crest for a star tied to them.
export function armWeight(orbit, i, t, p) {
  const R = orbit[i * 4], aff = orbit[i * 4 + 3];
  const theta = orbit[i * 4 + 1] + angularVelocity(R, p) * t;
  const crest = 0.5 + 0.5 * Math.cos(armPhase(R, theta, t, p));
  return 1 - aff + aff * 1.8 * Math.pow(crest, p.sharp);
}

// FNV-1a over the float32 bytes: a stable fingerprint of a buffer.
export function hashFloats(values) {
  const f = values instanceof Float32Array ? values : Float32Array.from(values);
  const bytes = new Uint8Array(f.buffer, f.byteOffset, f.byteLength);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
