// Galaxy: a seeded spiral galaxy of GPU star points, with dust lanes, nebula knots and a slow camera flight.

const TIERS = {
  low:    { stars: 150000,  nebula: 1700, dust: 5000,  bg: 1200 },
  medium: { stars: 230000, nebula: 4200, dust: 12000, bg: 1900 },
  high:   { stars: 420000, nebula: 7600, dust: 20000, bg: 2800 },
};
const REF_H = 810;       // look is tuned at this buffer height
const REF_DIST = 10.5;   // and this camera distance
const TAU = Math.PI * 2;

// Seeded streams: each part of the scene draws from its own, so adding stars never moves the dust.
function hash(seed, name) {
  let h = seed >>> 0;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619) >>> 0;
  return h;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r) => {
  const u = Math.max(1e-9, r()), v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
};
const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * x * (x * (x * 6 - 15) + 10); };

// Blackbody colour by temperature (K), as a 96-step table from 2500 K to 40000 K (log scale).
function blackbodyTable() {
  const out = new Float32Array(96 * 3);
  for (let i = 0; i < 96; i++) {
    const t = 2500 * Math.pow(16, i / 95) / 100; // in hundreds of K
    const r = t <= 66 ? 1 : Math.min(1, 1.292936 * Math.pow(t - 60, -0.1332047));
    const g = t <= 66 ? Math.min(1, Math.max(0, 0.390081 * Math.log(t) - 0.631841))
      : Math.min(1, Math.max(0, 1.129891 * Math.pow(t - 60, -0.0755148)));
    const b = t >= 66 ? 1 : t <= 19 ? 0 : Math.min(1, Math.max(0, 0.543207 * Math.log(t - 10) - 1.196254));
    out.set([r, g, b], i * 3);
  }
  return out;
}
const BB = blackbodyTable();
function tempColor(k, out, o) {
  const f = Math.min(95.99, Math.max(0, Math.log(k / 2500) / Math.log(16) * 95));
  const i = Math.floor(f), u = f - i;
  for (let c = 0; c < 3; c++) out[o + c] = BB[i * 3 + c] * (1 - u) + BB[(i + 1) * 3 + c] * u;
}

const NOISE = `
float hash21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x), mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), f.x), f.y); }`;

// Points shrink and grow with distance; a clamped sprite keeps its total light, never its size.
const POINT_VERT = `
uniform float uScale; uniform float uInt; uniform float uCap; uniform float uNear;
uniform float uTime; uniform float uShearAmp; uniform float uShearW;
attribute vec3 aColor;
attribute vec4 aStar;
varying vec3 vColor; varying float vI; varying float vHero; varying float vSeed;
void main() {
  vec3 p = position;
  if (uShearAmp > 0.0) {
    float ang = uShearAmp * (1.1 / (length(p.xy) + 0.75)) * sin(uTime * uShearW);
    float c = cos(ang), s = sin(ang);
    p.xy = mat2(c, -s, s, c) * p.xy;
  }
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float dist = max(0.05, -mv.z);
  float intended = aStar.x * uScale / dist;
  float size = clamp(intended, 1.0, aStar.z > 0.5 ? uCap * 2.0 : uCap);
  // Too small to see whole: keep its light. Too big (the camera has come close): stay a point.
  float keep = intended < size ? (intended / size) * (intended / size) : pow(size / intended, 1.3);
  vI = aStar.y * uInt * keep * smoothstep(uNear * 0.45, uNear, dist);
  vColor = aColor; vHero = aStar.z; vSeed = aStar.w;
  gl_PointSize = size;
  gl_Position = projectionMatrix * mv;
}`;

const STAR_FRAG = `
varying vec3 vColor; varying float vI; varying float vHero; varying float vSeed;
void main() {
  vec2 d = (gl_PointCoord - 0.5) * 2.0;
  float r2 = dot(d, d);
  if (r2 > 1.0) discard;
  float a = (exp(-r2 * 2.4) + 0.12 * exp(-r2 * 0.9)) * smoothstep(1.0, 0.6, r2);
  if (vHero > 0.5) {
    float x = abs(d.x), y = abs(d.y);
    a += (pow(max(0.0, 1.0 - y), 12.0) * max(0.0, 1.0 - x) + pow(max(0.0, 1.0 - x), 12.0) * max(0.0, 1.0 - y)) * 0.3 * smoothstep(1.0, 0.7, r2);
  }
  gl_FragColor = vec4(vColor * a * vI, 1.0);
}`;

const NEBULA_FRAG = `
${NOISE}
varying vec3 vColor; varying float vI; varying float vSeed;
void main() {
  vec2 d = (gl_PointCoord - 0.5) * 2.0;
  float r2 = dot(d, d);
  if (r2 > 1.0) discard;
  float n = vnoise(d * 1.9 + vSeed) * 0.65 + vnoise(d * 4.1 - vSeed) * 0.35;
  float a = exp(-r2 * 1.6) * (0.3 + 1.1 * n * n) * smoothstep(1.0, 0.35, r2);
  gl_FragColor = vec4(vColor * a * vI, 1.0);
}`;

// Dust never adds light: each sprite multiplies what is behind it toward a dim reddish brown.
const DUST_FRAG = `
${NOISE}
varying float vI; varying float vSeed;
void main() {
  vec2 d = (gl_PointCoord - 0.5) * 2.0;
  float r2 = dot(d, d);
  if (r2 > 1.0) discard;
  float n = vnoise(d * 2.6 + vSeed) * 0.6 + vnoise(d * 6.3 - vSeed) * 0.4;
  float m = exp(-r2 * 1.9) * (0.15 + 1.6 * n * n) * smoothstep(1.0, 0.35, r2) * vI;
  gl_FragColor = vec4(mix(vec3(1.0), vec3(0.32, 0.21, 0.17), clamp(m, 0.0, 0.6)), 1.0);
}`;

const GLOW_VERT = `
uniform float uSize;
varying vec2 vUv;
void main() {
  vUv = position.xy;
  vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  mv.xy += position.xy * uSize;
  gl_Position = projectionMatrix * mv;
}`;
const GLOW_FRAG = `
uniform vec3 uColor; uniform float uInt;
varying vec2 vUv;
void main() {
  float r2 = dot(vUv, vUv);
  if (r2 > 1.0) discard;
  float a = (exp(-r2 * 3.2) * 0.55 + exp(-r2 * 16.0) * 1.3 + exp(-r2 * 1.1) * 0.14) * smoothstep(1.0, 0.5, r2);
  gl_FragColor = vec4(uColor * a * uInt, 1.0);
}`;

const BG_VERT = `
uniform float uAspect;
varying vec2 vUv; varying vec2 vDir;
void main() {
  vUv = position.xy;
  vDir = position.xy * vec2(uAspect, 1.0);
  gl_Position = vec4(position.xy, 0.9999, 1.0);
}`;
const BG_FRAG = `
${NOISE}
uniform float uAspect;
varying vec2 vUv; varying vec2 vDir;
void main() {
  vec2 p = vDir;
  float n = vnoise(p * 1.6 + 3.1) * 0.62 + vnoise(p * 3.7 - 1.7) * 0.38;
  vec3 base = vec3(0.008, 0.011, 0.022);
  vec3 haze = mix(vec3(0.030, 0.022, 0.060), vec3(0.012, 0.030, 0.048), vnoise(p * 0.9 + 7.3));
  float glow = smoothstep(0.38, 0.95, n) * 0.75 + 0.25;
  float fall = 1.0 - 0.55 * dot(p * 0.62, p * 0.62);
  gl_FragColor = vec4(base + haze * glow * fall, 1.0);
}`;

export default {
  id: 'galaxy',
  async create(canvas, ctx) {
    const { THREE, clock } = ctx;
    const tier = TIERS[ctx.quality] ?? TIERS.medium;
    const seed = ctx.seed >>> 0;
    const speed = ctx.reducedMotion ? 0.012 : 1;

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(ctx.pixelRatio);
    renderer.setClearColor(0x000000, 1);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(46, 16 / 9, 0.05, 600);
    camera.position.set(0, 3, REF_DIST);
    const look = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);

    // ---- Seeded structure -------------------------------------------------
    const g = mulberry32(hash(seed, 'galaxy'));
    const arms = [2, 2, 2, 2, 2, 3, 3, 4][Math.floor(g() * 8)];
    const dir = g() < 0.5 ? -1 : 1;
    const twist = (2.5 + g() * 1.5) * (arms === 4 ? 0.78 : 1);
    const bulge = 0.5 + g() * 0.38;
    const armPhase = g() * TAU;
    const armWeight = [];
    for (let i = 0; i < arms; i++) armWeight.push(0.65 + g() * 0.7);
    let weightSum = 0;
    for (const w of armWeight) weightSum += w;
    const tilt = 1.22 + g() * 0.14;           // from face-on
    const roll = (g() - 0.5) * 0.7;
    const spinPeriod = 300 + g() * 140;       // seconds per turn of the pattern
    const home = { az: (g() - 0.5) * 0.5, el: 0.22 + g() * 0.1, dist: 1.1 + g() * 0.1 };

    const galaxy = new THREE.Group();
    galaxy.rotation.order = 'XYZ';
    galaxy.rotation.x = -(Math.PI / 2 - tilt);
    scene.add(galaxy);

    const armAngle = (arm, r) => armPhase + (arm * TAU) / arms + dir * twist * Math.log(1 + r / 0.8);
    const pickArm = (r) => {
      let x = r() * weightSum;
      for (let i = 0; i < arms; i++) { x -= armWeight[i]; if (x <= 0) return i; }
      return arms - 1;
    };

    // Nebula knots and bright lone stars: the places a flight can go.
    const knots = [];
    const heroes = [];
    const kr = mulberry32(hash(seed, 'knots'));
    const knotCount = 22 + Math.floor(kr() * 16);
    for (let i = 0; i < knotCount; i++) {
      const u = kr();
      const r = 1.0 + Math.pow(u, 1.7) * 4.0;
      const arm = pickArm(kr);
      const a = armAngle(arm, r) + 0.06 + gauss(kr) * 0.05;
      knots.push({ r, a, x: r * Math.cos(a), y: r * Math.sin(a), arm, size: 0.1 + kr() * 0.12, kind: kr() });
    }

    // ---- Stars --------------------------------------------------------------
    const n = tier.stars;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const star = new Float32Array(n * 4);
    const sr = mulberry32(hash(seed, 'stars'));
    const bulgeShare = 0.2;
    const brightScale = Math.min(1.25, Math.pow(420000 / n, 0.8) * 0.95);
    for (let i = 0; i < n; i++) {
      let x = 0, y = 0, z, t, lum, size, hero = 0;
      if (sr() < bulgeShare) {
        // Old population: a flattened, warm sphere.
        const u = Math.pow(sr(), 0.62);
        const th = sr() * TAU, ph = Math.acos(2 * sr() - 1);
        const rr = u * bulge * 1.55;
        x = rr * Math.sin(ph) * Math.cos(th); y = rr * Math.sin(ph) * Math.sin(th); z = rr * Math.cos(ph) * 0.62;
        t = 3000 + Math.pow(sr(), 1.6) * 2800;
        lum = 0.045 + Math.pow(sr(), 2.2) * 0.15;
        size = 0.85 + sr() * 0.5;
      } else {
        let clustered = false;
        let r = 0.38 - Math.log(1 - sr()) * 1.3;
        if (r > 5.2) r = 0.6 + sr() * 4.5;
        const u = sr();
        const onArm = u < 0.74;
        let a;
        if (onArm) {
          const arm = pickArm(sr);
          a = armAngle(arm, r) + gauss(sr) * (0.085 + r * 0.016) + 0.05;
          r *= 1 + gauss(sr) * 0.075;
          // A share of arm stars sit in tight young clusters strung along the arm.
          if (sr() < 0.17) {
            clustered = true;
            const k = knots[Math.floor(sr() * knots.length)];
            const s = k.size * (0.5 + r / 5);
            const dx = gauss(sr) * s * 2.2, dy = gauss(sr) * s * 2.2;
            const ca = Math.cos(k.a), sa = Math.sin(k.a);
            x = k.x + ca * dx - sa * dy; y = k.y + sa * dx + ca * dy;
            r = Math.hypot(x, y); a = Math.atan2(y, x);
          }
          if (sr() < 0.52) t = 7000 + Math.pow(sr(), 2) * 23000;      // young, hot
          else t = 3400 + sr() * 4300;
        } else {
          a = sr() * TAU;
          t = 3200 + Math.pow(sr(), 1.3) * 3600;
        }
        if (sr() < 0.05) t = 2900 + sr() * 800;                         // red giants
        if (!clustered) { x = r * Math.cos(a); y = r * Math.sin(a); }
        z = gauss(sr) * (0.028 + r * 0.011);
        lum = 0.09 + Math.pow(sr(), 3) * 0.3;
        size = 0.8 + sr() * 0.5;
        if (t < 3600 && sr() < 0.6) { lum *= 2.2; size = 1.5 + sr() * 0.9; }
        if (t > 9000) lum *= 1.25;
        if (sr() < 0.014) { lum = 0.42 + sr() * 0.62; size = 1.4 + sr() * 0.9; }  // the bright ones that show colour
        if (r > 2.2 && r < 4.6 && sr() < 0.004 && heroes.length < 48) {
          hero = 1; lum = 2.0 + sr() * 1.2; size = 2.0 + sr() * 0.8;
          heroes.push({ x, y, z });
        }
      }
      pos.set([x, y, z], i * 3);
      tempColor(t, col, i * 3);
      star.set([size, lum * brightScale, hero, sr()], i * 4);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    starGeo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    starGeo.setAttribute('aStar', new THREE.BufferAttribute(star, 4));

    // ---- Nebula glow: broad arm haze, then coloured knots on the arm ridges --------
    const nn = tier.nebula;
    const npos = new Float32Array(nn * 3), ncol = new Float32Array(nn * 3), nstar = new Float32Array(nn * 4);
    const nr = mulberry32(hash(seed, 'nebula'));
    const hazeShare = 0.46;
    for (let i = 0; i < nn; i++) {
      let x, y, z, c, size, inten;
      if (nr() < hazeShare) {
        const r = 0.7 + Math.pow(nr(), 1.5) * 4.3;
        const a = armAngle(pickArm(nr), r) + gauss(nr) * (0.07 + r * 0.012) + 0.06;
        x = r * Math.cos(a); y = r * Math.sin(a); z = 0;
        const k = 0.5 + nr() * 0.5;
        c = [0.36 * k + 0.1, 0.5 * k + 0.1, 0.95 * k + 0.1];
        size = 26 + nr() * 26; inten = 0.13;
      } else {
        const k = knots[Math.floor(nr() * knots.length)];
        const s = k.size * (0.6 + k.r / 4.5);
        const dx = gauss(nr) * s * 1.9, dy = gauss(nr) * s * 1.9;
        x = k.x + dx; y = k.y + dy; z = 0;
        const kind = nr();
        if (kind < 0.52) c = [1.0, 0.38, 0.46];          // hydrogen, glowing red
        else if (kind < 0.74) c = [0.95, 0.42, 0.75];    // rose
        else if (kind < 0.92) c = [0.35, 0.6, 1.0];      // blue reflection
        else c = [0.5, 0.95, 0.8];                        // teal
        size = 17 + nr() * 24; inten = 0.055 + nr() * 0.09;
      }
      npos.set([x, y, z], i * 3); ncol.set(c, i * 3); nstar.set([size, inten, 0, nr() * 40], i * 4);
    }
    const nebulaGeo = new THREE.BufferGeometry();
    nebulaGeo.setAttribute('position', new THREE.BufferAttribute(npos, 3));
    nebulaGeo.setAttribute('aColor', new THREE.BufferAttribute(ncol, 3));
    nebulaGeo.setAttribute('aStar', new THREE.BufferAttribute(nstar, 4));

    // ---- Dust: dark filaments on the inner edge of each arm -------------------------
    const dn = tier.dust;
    const dpos = new Float32Array(dn * 3), dcol = new Float32Array(dn * 3), dstar = new Float32Array(dn * 4);
    const dr = mulberry32(hash(seed, 'dust'));
    for (let i = 0; i < dn; i++) {
      const r = 0.9 + Math.pow(dr(), 1.25) * 4.5;
      const arm = pickArm(dr);
      const a = armAngle(arm, r) - 0.1 - 0.16 / r + gauss(dr) * (0.024 + r * 0.004);
      const rr = r * (1 + gauss(dr) * 0.022);
      dpos.set([rr * Math.cos(a), rr * Math.sin(a), 0], i * 3);
      dcol.set([1, 1, 1], i * 3);
      dstar.set([10 + dr() * 14, 0.035 + dr() * 0.075, 0, dr() * 40], i * 4);
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dpos, 3));
    dustGeo.setAttribute('aColor', new THREE.BufferAttribute(dcol, 3));
    dustGeo.setAttribute('aStar', new THREE.BufferAttribute(dstar, 4));

    // ---- Background starfield: a far, loose shell, so it parallaxes gently -------------
    const bn = tier.bg;
    const bpos = new Float32Array(bn * 3), bcol = new Float32Array(bn * 3), bstar = new Float32Array(bn * 4);
    const br = mulberry32(hash(seed, 'background'));
    for (let i = 0; i < bn; i++) {
      const rad = 45 + Math.sqrt(br()) * 110;
      const th = br() * TAU, ph = Math.acos(2 * br() - 1);
      bpos.set([rad * Math.sin(ph) * Math.cos(th), rad * Math.cos(ph), rad * Math.sin(ph) * Math.sin(th)], i * 3);
      tempColor(2800 + Math.pow(br(), 1.8) * 12000, bcol, i * 3);
      bstar.set([(7 + br() * 5) * (0.6 + br() * 0.6), 0.07 + Math.pow(br(), 6) * 0.62, 0, br()], i * 4);
    }
    const bgGeo = new THREE.BufferGeometry();
    bgGeo.setAttribute('position', new THREE.BufferAttribute(bpos, 3));
    bgGeo.setAttribute('aColor', new THREE.BufferAttribute(bcol, 3));
    bgGeo.setAttribute('aStar', new THREE.BufferAttribute(bstar, 4));

    // ---- Materials and objects --------------------------------------------------------
    const pointUniforms = (scale) => ({
      uScale: { value: scale }, uInt: { value: 1 }, uCap: { value: 34 }, uNear: { value: 0.5 },
      uTime: { value: 0 }, uShearAmp: { value: 0 }, uShearW: { value: 0 },
    });
    const additive = { transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending };
    const starMat = new THREE.ShaderMaterial({ uniforms: pointUniforms(REF_DIST), vertexShader: POINT_VERT, fragmentShader: STAR_FRAG, ...additive });
    const bgMat = new THREE.ShaderMaterial({ uniforms: pointUniforms(REF_DIST), vertexShader: POINT_VERT, fragmentShader: STAR_FRAG, ...additive });
    const nebulaMat = new THREE.ShaderMaterial({ uniforms: pointUniforms(REF_DIST), vertexShader: POINT_VERT, fragmentShader: NEBULA_FRAG, ...additive });
    const dustMat = new THREE.ShaderMaterial({
      uniforms: pointUniforms(REF_DIST), vertexShader: POINT_VERT, fragmentShader: DUST_FRAG,
      transparent: true, depthTest: false, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor, blendEquation: THREE.AddEquation,
    });
    const quad = new THREE.PlaneGeometry(2, 2);
    const glowMat = new THREE.ShaderMaterial({
      uniforms: { uSize: { value: 1 }, uColor: { value: new THREE.Color(1, 0.8, 0.55) }, uInt: { value: 1 } },
      vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG, ...additive,
    });
    const glowMat2 = glowMat.clone();
    const core = new THREE.Mesh(quad, glowMat);
    const halo = new THREE.Mesh(quad, glowMat2);
    const bgMatQuad = new THREE.ShaderMaterial({
      uniforms: { uAspect: { value: 16 / 9 } }, vertexShader: BG_VERT, fragmentShader: BG_FRAG, depthTest: false, depthWrite: false,
    });
    const backdrop = new THREE.Mesh(quad, bgMatQuad);

    starMat.uniforms.uCap.value = 2.8; bgMat.uniforms.uCap.value = 3; dustMat.uniforms.uCap.value = 46; nebulaMat.uniforms.uCap.value = 60;
    nebulaMat.uniforms.uNear.value = 2.6; dustMat.uniforms.uNear.value = 1.4; bgMat.uniforms.uNear.value = 2;
    scene.add(backdrop);
    const bgStars = new THREE.Points(bgGeo, bgMat);
    galaxy.add(core, halo);
    const starsObj = new THREE.Points(starGeo, starMat);
    const nebulaObj = new THREE.Points(nebulaGeo, nebulaMat);
    const dustObj = new THREE.Points(dustGeo, dustMat);
    galaxy.add(starsObj, nebulaObj, dustObj);
    for (const o of [backdrop, bgStars, core, halo, starsObj, nebulaObj, dustObj]) { o.frustumCulled = false; }
    backdrop.renderOrder = -10; bgStars.renderOrder = -5; halo.renderOrder = 0; core.renderOrder = 1;
    nebulaObj.renderOrder = 2; starsObj.renderOrder = 3; dustObj.renderOrder = 4;

    // ---- Camera: a slow look from above the rim, and now and then a flight out to a knot ---------
    const T1 = 8, T2 = 30, T3 = 40, T4 = 60, CYCLE = 72;
    const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), tmpC = new THREE.Vector3();
    const knotLocal = (k) => tmpA.set(k.x, k.y, 0);
    const toWorld = (v, out) => out.copy(v).applyMatrix4(galaxy.matrixWorld);

    function homePose(t, aspect, outPos, outLook) {
      const d = REF_DIST * home.dist * (1 + 0.02 * Math.sin(t * 0.021)) * Math.pow(Math.min(4.2, Math.max(1, 1.78 / aspect)), 0.6);
      const az = home.az + 0.06 * Math.sin(t * 0.045) + t * 0.004;
      const el = home.el + 0.05 * Math.sin(t * 0.031 + 1.3);
      void d;
      outPos.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(d);
      outLook.set(0, 0, 0);
    }
    // Where the flight goes, in the galaxy's own (unspun) frame: out from the place, a little above the disc.
    function targetLocal(cycle, out) {
      const f = mulberry32((hash(seed, 'flight-target') + cycle * 7919) >>> 0);
      const useHero = cycle % 3 === 2 && heroes.length > 0;
      const p = useHero ? heroes[Math.floor(f() * heroes.length)] : knots[Math.floor(f() * knots.length)];
      const r = Math.hypot(p.x, p.y) || 1;
      const ex = p.x / r, ey = p.y / r;
      const back = useHero ? 2.4 : 3.6 + f() * 0.7;
      const side = (f() - 0.5) * (useHero ? 0.8 : 2.2);
      out.set(p.x + ex * back - ey * side, p.y + ey * back + ex * side, (useHero ? 1.1 : 1.6) + f() * 0.4);
      return useHero ? 0 : p;
    }
    const targetPos = new THREE.Vector3(), targetLocalVec = new THREE.Vector3(), homePos = new THREE.Vector3(), homeLook = new THREE.Vector3();

    const nearPos = new THREE.Vector3(), standPos = new THREE.Vector3(), knotWorld = new THREE.Vector3(), dwell = new THREE.Vector3();

    function pose(t, aspect) {
      galaxy.rotation.z = (TAU / spinPeriod) * t;
      scene.updateMatrixWorld();
      homePose(t, aspect, homePos, homeLook);
      camera.position.copy(homePos);
      camera.lookAt(homeLook, up);
      const cycle = Math.floor(t / CYCLE);
      const s = t - cycle * CYCLE;
      if (s < T1 || s > T4 + 12) return;
      const k = targetLocal(cycle, targetLocalVec);
      // Spin the stand point and the place it watches with the pattern, then take them into the world.
      const cs = Math.cos(galaxy.rotation.z), sn = Math.sin(galaxy.rotation.z);
      toWorld(tmpB.set(targetLocalVec.x * cs - targetLocalVec.y * sn, targetLocalVec.x * sn + targetLocalVec.y * cs, targetLocalVec.z), standPos);
      toWorld(knotLocal(k), tmpB);
      knotWorld.copy(tmpB);
      nearPos.copy(standPos);
      let w, lookBlend, lift = 0;
      if (s < T2) {
        w = smooth((s - T1) / (T2 - T1)); lookBlend = smooth((s - T1 + 3) / (T2 - T1)); lift = Math.sin(Math.PI * w);
      } else if (s < T3) {
        w = 1; lookBlend = 1;
        dwell.subVectors(knotWorld, homePos).normalize();
        nearPos.addScaledVector(dwell, 0.5 * smooth((s - T2) / (T3 - T2)));
      } else {
        w = 1 - smooth((s - T3) / (T4 - T3)); lookBlend = 1 - smooth((s - T3 - 3) / (T4 - T3)); lift = Math.sin(Math.PI * w);
      }
      camera.position.lerpVectors(homePos, nearPos, w);
      camera.position.y += 0.9 * lift;
      // Watch the place as it comes near, with the core kept in frame just past it.
      tmpC.lerpVectors(knotWorld, homeLook, 0.22);
      look.lerpVectors(homeLook, tmpC, lookBlend);
      camera.lookAt(look, up);
    }

    // ---- Frame loop ---------------------------------------------------------------------
    let aspect = 16 / 9;
    const applyView = () => {
      const h = renderer.domElement.height || 1;
      const px = h / REF_H;
      const k = Math.min(1.6, Math.max(0.3, px * px));
      // A tall screen stands further back to fit the disc in, so its smaller sprites get a little more light.
      const reach = Math.pow(Math.min(4.2, Math.max(1, 1.78 / aspect)), 0.35);
      for (const m of [starMat, bgMat, nebulaMat, dustMat]) { m.uniforms.uInt.value = reach / k; }
      starMat.uniforms.uScale.value = REF_DIST * px;
      nebulaMat.uniforms.uScale.value = REF_DIST * px * 0.55;
      dustMat.uniforms.uScale.value = REF_DIST * px * 0.9;
      bgMat.uniforms.uScale.value = REF_DIST * px * 1.1;
      glowMat.uniforms.uInt.value = 0.24 / k;
      glowMat2.uniforms.uInt.value = 0.07 / k;
      bgMatQuad.uniforms.uAspect.value = aspect;
    };
    let handle = 0;
    let t = 0;
    const draw = (now) => {
      t = (now / 1000) * speed;
      // The pattern turns as one; stars nearer the middle swing further around it, so the arms never wind up.
      starMat.uniforms.uTime.value = t;
      starMat.uniforms.uShearAmp.value = 0.5;
      starMat.uniforms.uShearW.value = TAU / 190;
      pose(t, aspect);
      renderer.render(scene, camera);
    };
    const frame = (now) => {
      draw(now);
      handle = clock.requestFrame(frame);
    };

    up.set(Math.sin(roll), Math.cos(roll), 0);
    const coreSize = bulge * 2.4;
    glowMat.uniforms.uSize.value = coreSize;
    glowMat2.uniforms.uSize.value = coreSize * 3.1;
    glowMat2.uniforms.uColor.value.setRGB(0.55, 0.62, 1);
    applyView();

    try { await renderer.compileAsync(scene, camera); } catch { /* the first frame compiles instead */ }

    return {
      start() { if (!handle) handle = clock.requestFrame(frame); },
      stop() { clock.cancelFrame(handle); handle = 0; },
      resize(w, h) {
        renderer.setSize(w, h, false);
        aspect = w / Math.max(1, h);
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
        applyView();
        draw(clock.now());
      },
      renderAt(seconds) { draw(seconds * 1000); },
      stats() {
        return { stars: n, nebula: nn, dust: dn, background: bn, arms, twist, bulge, quality: ctx.quality, reducedMotion: ctx.reducedMotion };
      },
      dispose() {
        for (const geo of [starGeo, nebulaGeo, dustGeo, bgGeo, quad]) geo.dispose();
        for (const m of [starMat, bgMat, nebulaMat, dustMat, glowMat, glowMat2, bgMatQuad]) m.dispose();
        scene.clear();
        renderer.dispose();
      },
    };
  },
};
