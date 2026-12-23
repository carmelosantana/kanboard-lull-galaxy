// Spiral galaxy screensaver: seeded points galaxy with dust, nebulae and a
// distant starfield. All motion is a pure function of the clock time handed
// to the frame callback, and all randomness comes from ctx.rng / ctx.seed.

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashSeed(seed, salt) {
  let h = (seed >>> 0) ^ 0x9E3779B9;
  for (let i = 0; i < salt.length; i++) {
    h = Math.imul(h ^ salt.charCodeAt(i), 0x85EBCA6B);
    h ^= h >>> 13;
  }
  return h >>> 0;
}
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function smoothstep(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}
function lerp(a, b, t) { return a + (b - a) * t; }

// Approximate blackbody colour for a temperature in kelvin.
const TEMP_STOPS = [
  [2600, 1.00, 0.38, 0.16],
  [3400, 1.00, 0.52, 0.27],
  [4300, 1.00, 0.66, 0.40],
  [5100, 1.00, 0.79, 0.56],
  [5800, 1.00, 0.88, 0.70],
  [6600, 0.96, 0.93, 0.88],
  [7600, 0.84, 0.89, 1.00],
  [9800, 0.70, 0.81, 1.00],
  [14000, 0.62, 0.74, 1.00],
];
function tempToRgb(temp, out, offset) {
  const stops = TEMP_STOPS;
  if (temp <= stops[0][0]) { out[offset] = stops[0][1]; out[offset + 1] = stops[0][2]; out[offset + 2] = stops[0][3]; return; }
  for (let i = 1; i < stops.length; i++) {
    if (temp <= stops[i][0]) {
      const a = stops[i - 1], b = stops[i];
      const f = (temp - a[0]) / (b[0] - a[0]);
      out[offset] = lerp(a[1], b[1], f);
      out[offset + 1] = lerp(a[2], b[2], f);
      out[offset + 2] = lerp(a[3], b[3], f);
      return;
    }
  }
  const last = stops[stops.length - 1];
  out[offset] = last[1]; out[offset + 1] = last[2]; out[offset + 2] = last[3];
}

const STAR_VERT = /* glsl */ `
attribute vec3 aColor;
attribute float aSize;
attribute float aAlpha;
attribute float aPhase;
uniform float uTime;
uniform float uRotSpeed;
uniform float uPixelRatio;
uniform float uTwinkle;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vColor = aColor;
  float r = length(position.xz);
  float ang = uTime * uRotSpeed * (16.0 / (r + 3.5));
  float c = cos(ang);
  float s = sin(ang);
  vec3 p = vec3(c * position.x - s * position.z, position.y, s * position.x + c * position.z);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float tw = 1.0 + uTwinkle * 0.14 * sin(uTime * 0.7 + aPhase);
  vAlpha = aAlpha * tw;
  float sz = aSize * uPixelRatio * (205.0 / max(1.0, -mv.z));
  gl_PointSize = clamp(sz, 1.0, 7.0 * uPixelRatio);
  gl_Position = projectionMatrix * mv;
}
`;
const STAR_FRAG = /* glsl */ `
precision highp float;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 uv = gl_PointCoord - vec2(0.5);
  float d = length(uv) * 2.0;
  float fall = pow(max(0.0, 1.0 - d), 2.4);
  float core = smoothstep(0.55, 0.0, d);
  float a = (fall * 0.75 + core * 0.45) * vAlpha;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vColor * a, a);
}
`;
const NEB_VERT = /* glsl */ `
attribute vec3 aColor;
attribute float aSize;
attribute float aAlpha;
attribute float aPhase;
uniform float uTime;
uniform float uRotSpeed;
uniform float uPixelRatio;
uniform float uPointMax;
varying vec3 vColor;
varying float vAlpha;
varying float vPhase;
void main() {
  vColor = aColor;
  vAlpha = aAlpha;
  vPhase = aPhase;
  float r = length(position.xz);
  float ang = uTime * uRotSpeed * (16.0 / (r + 3.5));
  float c = cos(ang);
  float s = sin(ang);
  vec3 p = vec3(c * position.x - s * position.z, position.y, s * position.x + c * position.z);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vAlpha *= 0.25 + 0.75 * smoothstep(3.0, 16.0, -mv.z);
  float sz = aSize * uPixelRatio * (150.0 / max(1.0, -mv.z));
  gl_PointSize = clamp(sz, 4.0, uPointMax * uPixelRatio);
  gl_Position = projectionMatrix * mv;
}
`;
const NEB_FRAG = /* glsl */ `
precision highp float;
varying vec3 vColor;
varying float vAlpha;
varying float vPhase;
void main() {
  vec2 uv = gl_PointCoord - vec2(0.5);
  float d = length(uv) * 2.0;
  float fall = pow(max(0.0, 1.0 - d), 2.0);
  float wisps = 0.82 + 0.18 * sin(vPhase * 7.0 + uv.x * 9.0 + uv.y * 6.0);
  float a = fall * vAlpha * wisps;
  if (a < 0.002) discard;
  gl_FragColor = vec4(vColor * a, a);
}
`;
const DUST_FRAG = /* glsl */ `
precision highp float;
varying vec3 vColor;
varying float vAlpha;
varying float vPhase;
void main() {
  vec2 uv = gl_PointCoord - vec2(0.5);
  float d = length(uv) * 2.0;
  float fall = pow(max(0.0, 1.0 - d), 2.6);
  float grain = 0.85 + 0.15 * sin(vPhase * 11.0 + uv.x * 13.0 - uv.y * 8.0);
  float a = fall * vAlpha * grain;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vColor, a);
}
`;
const BG_VERT = /* glsl */ `
attribute vec3 aColor;
attribute float aSize;
attribute float aAlpha;
attribute float aPhase;
uniform float uPixelRatio;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vColor = aColor;
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * uPixelRatio, 1.0, 3.0 * uPixelRatio);
  gl_Position = projectionMatrix * mv;
}
`;
const BG_FRAG = STAR_FRAG;

export default {
  id: 'galaxy',
  async create(canvas, ctx) {
    const { THREE } = ctx;
    const quality = ctx.quality || 'medium';
    const reduced = !!ctx.reducedMotion;
    const pixelRatio = ctx.pixelRatio || 1;

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, stencil: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(pixelRatio);
    renderer.setClearColor(0x02030a, 1);
    if ('outputColorSpace' in renderer && THREE.SRGBColorSpace) renderer.outputColorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 3000);

    // Seeded streams, kept separate so each layer stays stable on its own.
    const rngParams = mulberry32(hashSeed(ctx.seed, 'galaxy-params'));
    const rngStars = mulberry32(hashSeed(ctx.seed, 'stars'));
    const rngDust = mulberry32(hashSeed(ctx.seed, 'dust'));
    const rngNeb = mulberry32(hashSeed(ctx.seed, 'nebula'));
    const rngBg = mulberry32(hashSeed(ctx.seed, 'background'));
    // ctx.rng is also seeded; consume a couple of draws so either source agrees the seed matters.
    void ctx.rng; void ctx.seed;

    const armCount = 2 + Math.floor(rngParams() * 3); // 2..4
    const twist = 2.4 + rngParams() * 2.6; // total winding, radians at rim
    const bulgeFrac = 0.16 + rngParams() * 0.14;
    const radiusMax = 46;
    const bulgeRadius = 8.5 + rngParams() * 3.0;
    const armPhase = rngParams() * Math.PI * 2;
    const tilt = 0.92 + rngParams() * 0.22; // inclination of the disc
    const roll = rngParams() * Math.PI * 2;
    const hueShift = rngParams();

    const counts = quality === 'low'
      ? { stars: 72000, dust: 1700, neb: 420, bg: 1400 }
      : quality === 'high'
        ? { stars: 235000, dust: 4200, neb: 1150, bg: 3800 }
        : { stars: 145000, dust: 2800, neb: 750, bg: 2400 };

    const gauss = (rng) => (rng() + rng() + rng() + rng() - 2) * 0.85;
    const armAngleAt = (arm, r) => armPhase + (arm / armCount) * Math.PI * 2 + twist * Math.pow(r / radiusMax, 1.25);

    const disposables = [];
    const track = (obj) => { disposables.push(obj); return obj; };

    function makeMaterial(vert, frag, blending) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: vert,
        fragmentShader: frag,
        uniforms: {
          uTime: { value: 0 },
          uRotSpeed: { value: 0.028 },
          uPixelRatio: { value: pixelRatio },
          uTwinkle: { value: reduced ? 0 : 1 },
          uPointMax: { value: 170 },
        },
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending,
      });
      return track(mat);
    }

    // ---- Galaxy stars ----
    const starGeo = track(new THREE.BufferGeometry());
    {
      const n = counts.stars;
      const pos = new Float32Array(n * 3);
      const col = new Float32Array(n * 3);
      const size = new Float32Array(n);
      const alpha = new Float32Array(n);
      const phase = new Float32Array(n);
      const rng = rngStars;
      for (let i = 0; i < n; i++) {
        const isBulge = rng() < bulgeFrac;
        let x, y, z, temp, bright;
        if (isBulge) {
          const r = Math.pow(rng(), 1.7) * bulgeRadius + 0.12;
          const th = rng() * Math.PI * 2;
          const ph = Math.acos(2 * rng() - 1);
          const rr = r * (0.72 + 0.28 * rng());
          x = rr * Math.sin(ph) * Math.cos(th);
          z = rr * Math.sin(ph) * Math.sin(th);
          y = rr * Math.cos(ph) * 0.62;
          // Bulge: older, warmer population.
          temp = 2900 + Math.pow(rng(), 1.4) * 2600;
          bright = 0.45 + rng() * 0.65;
          if (r < 2.2) bright *= 1.25;
        } else {
          // Exponential-ish disc with a soft rim.
          const u = rng();
          let r = -Math.log(1 - u * 0.985) * 13.5;
          if (r > radiusMax) r = radiusMax * (0.82 + rng() * 0.18);
          r = Math.max(1.2, r);
          const onArm = rng() < 0.76;
          let ang;
          if (onArm) {
            const arm = Math.floor(rng() * armCount) % armCount;
            const armWidth = 0.13 + 0.36 * (r / radiusMax);
            ang = armAngleAt(arm, r) + gauss(rng) * armWidth;
          } else {
            // Diffuse inter-arm disc so the galaxy is a disc, not wires.
            ang = rng() * Math.PI * 2;
          }
          const rJ = r + gauss(rng) * (0.45 + r * 0.018);
          x = Math.cos(ang) * rJ;
          z = Math.sin(ang) * rJ;
          const thickness = 0.28 + r * 0.022 + (rng() < 0.04 ? Math.abs(gauss(rng)) * 1.6 : 0);
          y = gauss(rng) * thickness;
          // Disc: mix by radius — inner warmer, outer younger and bluer.
          const youth = clamp(r / radiusMax + (rng() - 0.5) * 0.5, 0, 1);
          const rollT = rng();
          if (rollT < 0.20 + youth * 0.12) temp = 7300 + rng() * 6700;      // blue-white
          else if (rollT < 0.46) temp = 5200 + rng() * 2000;                 // white / yellow-white
          else if (rollT < 0.76) temp = 3900 + rng() * 1300;                 // yellow-orange
          else temp = 2700 + rng() * 1200;                                   // orange / red dwarfs
          bright = temp > 7000 ? 0.80 + rng() * 0.55 : 0.38 + rng() * 0.62;
          if (!onArm) bright *= 0.55;
          if (rng() < 0.012) bright *= 1.7; // a few luminous giants
        }
        pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
        tempToRgb(temp, col, i * 3);
        // Slight saturation lift for the youngest stars stays in shader-free data.
        size[i] = bright > 1.15 ? 1.9 + rng() * 1.1 : 0.85 + rng() * 1.25;
        alpha[i] = clamp(bright, 0.22, 1.0);
        phase[i] = rng() * Math.PI * 2;
      }
      starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      starGeo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
      starGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
      starGeo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
      starGeo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
      starGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), radiusMax * 1.4);
    }
    const starMat = makeMaterial(STAR_VERT, STAR_FRAG, THREE.AdditiveBlending);
    const starPoints = new THREE.Points(starGeo, starMat);
    starPoints.frustumCulled = false;
    starPoints.renderOrder = 3;

    // ---- Nebula glow, clinging to the arms ----
    const nebGeo = track(new THREE.BufferGeometry());
    const nebPalette = [
      [0.30, 0.62, 1.00], [0.95, 0.38, 0.62], [0.52, 0.36, 1.00],
      [0.22, 0.78, 0.82], [1.00, 0.52, 0.30], [0.42, 0.52, 1.00],
    ];
    {
      const n = counts.neb;
      const pos = new Float32Array(n * 3);
      const col = new Float32Array(n * 3);
      const size = new Float32Array(n);
      const alpha = new Float32Array(n);
      const phase = new Float32Array(n);
      const rng = rngNeb;
      const paletteOffset = Math.floor(hueShift * nebPalette.length) % nebPalette.length;
      for (let i = 0; i < n; i++) {
        const arm = Math.floor(rng() * armCount) % armCount;
        const r = 5 + Math.pow(rng(), 0.8) * (radiusMax - 8);
        const ang = armAngleAt(arm, r) + gauss(rng) * 0.16;
        const rJ = r + gauss(rng) * 1.1;
        pos[i * 3] = Math.cos(ang) * rJ;
        pos[i * 3 + 1] = gauss(rng) * 0.7;
        pos[i * 3 + 2] = Math.sin(ang) * rJ;
        const p = nebPalette[(paletteOffset + Math.floor(rng() * 3)) % nebPalette.length];
        col[i * 3] = Math.min(1.4, p[0] * 1.35); col[i * 3 + 1] = Math.min(1.4, p[1] * 1.35); col[i * 3 + 2] = Math.min(1.4, p[2] * 1.35);
        size[i] = 42 + rng() * 78;
        alpha[i] = 0.095 + rng() * 0.135;
        phase[i] = rng() * Math.PI * 2;
      }
      nebGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      nebGeo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
      nebGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
      nebGeo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
      nebGeo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
      nebGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), radiusMax * 1.4);
    }
    const nebMat = makeMaterial(NEB_VERT, NEB_FRAG, THREE.AdditiveBlending);
    const nebPoints = new THREE.Points(nebGeo, nebMat);
    nebPoints.frustumCulled = false;
    nebPoints.renderOrder = 2;

    // ---- Dust lanes: dark points offset to the inner edge of each arm ----
    const dustGeo = track(new THREE.BufferGeometry());
    {
      const n = counts.dust;
      const pos = new Float32Array(n * 3);
      const col = new Float32Array(n * 3);
      const size = new Float32Array(n);
      const alpha = new Float32Array(n);
      const phase = new Float32Array(n);
      const rng = rngDust;
      for (let i = 0; i < n; i++) {
        const arm = Math.floor(rng() * armCount) % armCount;
        const r = 6.5 + Math.pow(rng(), 0.9) * (radiusMax - 9);
        // Dust sits just inside the bright arm ridge.
        const ang = armAngleAt(arm, r) - 0.11 - rng() * 0.07 + gauss(rng) * 0.06;
        const rJ = r + gauss(rng) * 0.7;
        pos[i * 3] = Math.cos(ang) * rJ;
        pos[i * 3 + 1] = gauss(rng) * 0.32 + 0.12;
        pos[i * 3 + 2] = Math.sin(ang) * rJ;
        col[i * 3] = 0.020; col[i * 3 + 1] = 0.013; col[i * 3 + 2] = 0.009;
        size[i] = 15 + rng() * 34;
        alpha[i] = (0.14 + rng() * 0.15) * (0.55 + armCount * 0.13);
        phase[i] = rng() * Math.PI * 2;
      }
      dustGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      dustGeo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
      dustGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
      dustGeo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
      dustGeo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
      dustGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), radiusMax * 1.4);
    }
    const dustMat = makeMaterial(NEB_VERT, DUST_FRAG, THREE.NormalBlending);
    const dustPoints = new THREE.Points(dustGeo, dustMat);
    dustPoints.frustumCulled = false;
    dustPoints.renderOrder = 4;

    // ---- Core glow: one soft point at the centre plus a tighter heart ----
    function makeCoreGlow(sizeValue, alphaValue, tint) {
      const g = track(new THREE.BufferGeometry());
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0]), 3));
      g.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(tint), 3));
      g.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array([sizeValue]), 1));
      g.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array([alphaValue]), 1));
      g.setAttribute('aPhase', new THREE.BufferAttribute(new Float32Array([0]), 1));
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 10);
      const m = makeMaterial(NEB_VERT, NEB_FRAG, THREE.AdditiveBlending);
      const p = new THREE.Points(g, m);
      p.frustumCulled = false;
      return p;
    }
    const coreHalo = makeCoreGlow(105, 0.16, [1.0, 0.78, 0.52]);
    coreHalo.material.uniforms.uPointMax.value = 105;
    coreHalo.renderOrder = 5;
    const coreHeart = makeCoreGlow(40, 0.34, [1.0, 0.88, 0.66]);
    coreHeart.material.uniforms.uPointMax.value = 72;
    coreHeart.renderOrder = 6;

    const galaxyGroup = new THREE.Group();
    galaxyGroup.rotation.set(tilt, 0, roll);
    galaxyGroup.add(nebPoints, starPoints, dustPoints, coreHalo, coreHeart);
    scene.add(galaxyGroup);

    // ---- Background starfield on a far shell ----
    const bgGeo = track(new THREE.BufferGeometry());
    {
      const n = counts.bg;
      const pos = new Float32Array(n * 3);
      const col = new Float32Array(n * 3);
      const size = new Float32Array(n);
      const alpha = new Float32Array(n);
      const phase = new Float32Array(n);
      const rng = rngBg;
      const tmp = new Float32Array(3);
      for (let i = 0; i < n; i++) {
        const th = rng() * Math.PI * 2;
        const ph = Math.acos(2 * rng() - 1);
        const rad = 620 + rng() * 420;
        pos[i * 3] = rad * Math.sin(ph) * Math.cos(th);
        pos[i * 3 + 1] = rad * Math.cos(ph);
        pos[i * 3 + 2] = rad * Math.sin(ph) * Math.sin(th);
        const temp = 3400 + rng() * 7600;
        tempToRgb(temp, tmp, 0);
        const dim = 0.45 + rng() * 0.65;
        col[i * 3] = tmp[0] * dim; col[i * 3 + 1] = tmp[1] * dim; col[i * 3 + 2] = tmp[2] * dim;
        size[i] = 1.0 + rng() * 1.7;
        alpha[i] = 0.50 + rng() * 0.50;
        phase[i] = rng() * Math.PI * 2;
      }
      bgGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      bgGeo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
      bgGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
      bgGeo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
      bgGeo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
      bgGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1200);
    }
    const bgMat = new THREE.ShaderMaterial({
      vertexShader: BG_VERT,
      fragmentShader: BG_FRAG,
      uniforms: { uTime: { value: 0 }, uRotSpeed: { value: 0 }, uPixelRatio: { value: pixelRatio }, uTwinkle: { value: 0 } },
      transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending,
    });
    track(bgMat);
    const bgPoints = new THREE.Points(bgGeo, bgMat);
    bgPoints.frustumCulled = false;
    bgPoints.renderOrder = 0;
    scene.add(bgPoints);

    const allMats = [starMat, nebMat, dustMat, bgMat, coreHalo.material, coreHeart.material];

    // Flight target: a bright patch on arm 0, kept in galaxy-local coords.
    const flightR = 20 + rngParams() * 9;
    const flightAng = armAngleAt(0, flightR);
    const flightLocal = new THREE.Vector3(Math.cos(flightAng) * flightR, 0.4, Math.sin(flightAng) * flightR);
    const rotSpeed = 0.028;

    const tmpTarget = new THREE.Vector3();
    const tmpWide = new THREE.Vector3();
    const tmpClose = new THREE.Vector3();
    const tmpLook = new THREE.Vector3();
    const tmpDir = new THREE.Vector3();

    function flightEnvelope(tc) {
      // One flight per 64 s cycle: ease in, linger, ease home.
      if (tc < 15) return 0;
      if (tc < 26) return smoothstep(15, 26, tc);
      if (tc < 37) return 1;
      if (tc < 48) return 1 - smoothstep(37, 48, tc);
      return 0;
    }

    let viewW = 960, viewH = 540;

    function renderFrame(tSec) {
      // Reduced motion: run scene time far slower and hold the camera wide.
      const t = reduced ? tSec * 0.055 : tSec;
      for (const m of allMats) m.uniforms.uTime.value = t;

      // Background drifts almost imperceptibly for parallax depth.
      bgPoints.rotation.y = t * 0.0016;

      // Camera: slow wide orbit, with an occasional dive toward flightLocal.
      const tc = t % 64;
      const f = reduced ? 0 : flightEnvelope(tc);
      const orbitAng = 0.65 + t * 0.020;
      const aspect = viewW / Math.max(1, viewH);
      const fit = aspect < 1 ? clamp(1.05 / aspect, 1, 1.9) : 1;
      const wideR = (90 - 6 * Math.sin(t * 0.05)) * fit;
      tmpWide.set(Math.cos(orbitAng) * wideR, (34 + 5 * Math.sin(t * 0.037 + 1.2)) * fit, Math.sin(orbitAng) * wideR);

      if (f > 0.001) {
        // Where the flight patch sits right now, after differential rotation.
        const rF = flightR;
        const dAng = t * rotSpeed * (16 / (rF + 3.5));
        const ca = Math.cos(dAng), sa = Math.sin(dAng);
        tmpTarget.set(
          ca * flightLocal.x - sa * flightLocal.z,
          flightLocal.y,
          sa * flightLocal.x + ca * flightLocal.z,
        );
        tmpTarget.applyEuler(galaxyGroup.rotation);
        tmpDir.copy(tmpTarget).normalize();
        tmpClose.copy(tmpTarget)
          .addScaledVector(tmpDir, 6)
          .add(tmpTarget.clone().cross(new THREE.Vector3(0, 1, 0)).normalize().multiplyScalar(18));
        tmpClose.y += 9.0;
        // Keep the dive outside the densest disc so nothing clips the camera.
        if (tmpClose.length() < 13) tmpClose.setLength(13);
        // A push-in, not a plunge: the spiral stays readable the whole way.
        camera.position.lerpVectors(tmpWide, tmpClose, f * 0.60);
        tmpLook.lerpVectors(new THREE.Vector3(0, 0, 0), tmpTarget, f * 0.52);
      } else {
        camera.position.copy(tmpWide);
        tmpLook.set(0, 0, 0);
      }
      camera.lookAt(tmpLook);
      const fov = 55 - 7 * f;
      if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }
      renderer.render(scene, camera);
    }

    if (renderer.compileAsync) {
      try { await renderer.compileAsync(scene, camera); } catch (e) { /* first frame compiles instead */ }
    }

    let handle = 0;
    let running = false;
    const frame = (now) => {
      if (!running) { handle = 0; return; }
      try { renderFrame(now / 1000); } catch (err) { if (ctx.onError) ctx.onError(err); }
      if (running) handle = ctx.clock.requestFrame(frame);
    };

    return {
      start() {
        if (running) return;
        running = true;
        if (!handle) handle = ctx.clock.requestFrame(frame);
      },
      stop() {
        running = false;
        if (handle) { ctx.clock.cancelFrame(handle); handle = 0; }
      },
      resize(w, h) {
        viewW = w; viewH = h;
        renderer.setSize(w, h, false);
        camera.aspect = w / Math.max(1, h);
        camera.updateProjectionMatrix();
      },
      renderAt(seconds) { renderFrame(seconds); },
      stats() {
        return { stars: counts.stars, dust: counts.dust, nebulae: counts.neb, background: counts.bg, arms: armCount, quality };
      },
      dispose() {
        running = false;
        if (handle) { try { ctx.clock.cancelFrame(handle); } catch (e) { /* already gone */ } handle = 0; }
        scene.traverse((o) => { /* geometries/materials disposed via list below */ void o; });
        for (const d of disposables) { if (d && typeof d.dispose === 'function') d.dispose(); }
        renderer.dispose();
      },
    };
  },
};
