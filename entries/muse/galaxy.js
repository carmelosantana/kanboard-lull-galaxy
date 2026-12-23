// Spiral galaxy screensaver: seeded arms, temperature colours, dust, nebulae.
const COUNTS = {
  low: { stars: 32000, dust: 4500, neb: 2200, bg: 1400 },
  medium: { stars: 95000, dust: 10000, neb: 3800, bg: 2600 },
  high: { stars: 220000, dust: 20000, neb: 6000, bg: 4200 },
};
function gauss(rng) { return (rng() + rng() + rng() - 1.5) * 0.6667; }
function tempColor(t, out, o) {
  // blackbody-ish ramp: red -> orange -> yellow -> white -> blue-white
  let r, g, b;
  if (t < 0.3) { const k = t / 0.3; r = 1.0; g = 0.38 + 0.22 * k; b = 0.18 + 0.12 * k; }
  else if (t < 0.55) { const k = (t - 0.3) / 0.25; r = 1.0; g = 0.60 + 0.25 * k; b = 0.30 + 0.25 * k; }
  else if (t < 0.78) { const k = (t - 0.55) / 0.23; r = 1.0; g = 0.85 + 0.12 * k; b = 0.55 + 0.35 * k; }
  else { const k = (t - 0.78) / 0.22; r = 1.0 - 0.32 * k; g = 0.97 - 0.10 * k; b = 0.90 + 0.10 * k; }
  out[o] = r; out[o + 1] = g; out[o + 2] = b;
}
const STAR_VERT = `
uniform float uTime; uniform float uScale;
attribute vec4 aPolar; attribute vec3 aColor; attribute float aSeed;
varying vec3 vC; varying float vA;
void main(){
  float r = aPolar.x;
  float omega = 0.020 / (0.55 + r * 0.28);
  float ang = aPolar.y + uTime * omega;
  vec3 pos = vec3(cos(ang) * r, aPolar.z, sin(ang) * r);
  vC = aColor;
  vA = 0.82 + 0.18 * sin(uTime * 0.4 + aSeed * 39.0);
  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  float ps = aPolar.w * uScale * (62.0 / max(1.0, -mv.z));
  gl_PointSize = clamp(ps, 1.0, 3.4 * uScale);
  gl_Position = projectionMatrix * mv;
}`;
const STAR_FRAG = `
precision mediump float; varying vec3 vC; varying float vA;
void main(){
  vec2 d = gl_PointCoord - 0.5; float q = dot(d, d);
  if (q > 0.25) discard;
  float a = smoothstep(0.25, 0.02, q);
  gl_FragColor = vec4(vC, 1.0) * (a * vA);
}`;
const DUST_VERT = `
uniform float uTime; uniform float uScale;
attribute vec4 aPolar; attribute float aSeed;
varying float vA;
void main(){
  float r = aPolar.x;
  float omega = 0.020 / (0.55 + r * 0.28);
  float ang = aPolar.y + uTime * omega;
  vec3 pos = vec3(cos(ang) * r, aPolar.z, sin(ang) * r);
  vA = 0.028 + 0.038 * aSeed;
  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  float ps = aPolar.w * uScale * (120.0 / max(1.0, -mv.z));
  gl_PointSize = clamp(ps, 1.5, 10.0 * uScale);
  gl_Position = projectionMatrix * mv;
}`;
const DUST_FRAG = `
precision mediump float; varying float vA;
void main(){
  vec2 d = gl_PointCoord - 0.5; float q = dot(d, d);
  if (q > 0.25) discard;
  float a = smoothstep(0.25, 0.0, q) * vA;
  gl_FragColor = vec4(vec3(0.015, 0.010, 0.008), a);
}`;
const NEB_VERT = `
uniform float uTime; uniform float uScale;
attribute vec4 aPolar; attribute vec3 aColor; attribute float aSeed;
varying vec3 vC; varying float vA;
void main(){
  float r = aPolar.x;
  float omega = 0.020 / (0.55 + r * 0.28);
  float ang = aPolar.y + uTime * omega;
  vec3 pos = vec3(cos(ang) * r, aPolar.z, sin(ang) * r);
  vC = aColor; vA = 0.026 + 0.024 * aSeed;
  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  float ps = aPolar.w * uScale * (120.0 / max(1.0, -mv.z));
  gl_PointSize = clamp(ps, 3.0, 64.0 * uScale);
  gl_Position = projectionMatrix * mv;
}`;
const NEB_FRAG = `
precision mediump float; varying vec3 vC; varying float vA;
void main(){
  vec2 d = gl_PointCoord - 0.5; float q = dot(d, d);
  if (q > 0.25) discard;
  float a = pow(smoothstep(0.25, 0.0, q), 1.8) * vA;
  gl_FragColor = vec4(vC, 1.0) * a;
}`;
const BG_VERT = `
uniform float uScale; uniform float uTime;
attribute vec3 aColor; attribute vec2 aInfo;
varying vec3 vC; varying float vA;
void main(){
  vC = aColor;
  vA = 0.55 + 0.25 * sin(uTime * 0.25 + aInfo.y * 40.0);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aInfo.x * uScale, 1.0, 3.0 * uScale);
  gl_Position = projectionMatrix * mv;
}`;
const BG_FRAG = `
precision mediump float; varying vec3 vC; varying float vA;
void main(){
  vec2 d = gl_PointCoord - 0.5; float q = dot(d, d);
  if (q > 0.25) discard;
  float a = smoothstep(0.25, 0.02, q) * vA;
  gl_FragColor = vec4(vC, 1.0) * a;
}`;
function smooth(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * t * (t * (t * 6 - 15) + 10); }
export default {
  id: 'galaxy',
  create(canvas, ctx) {
    const { THREE, rng, clock } = ctx;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(ctx.pixelRatio);
    renderer.setClearColor(0x020308, 1);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 500);
    const counts = COUNTS[ctx.quality] || COUNTS.medium;
    const armCount = 2 + Math.floor(rng() * 3); // 2..4
    const twist = 2.4 + rng() * 1.8;
    const bulgeFrac = 0.16 + rng() * 0.16;
    const R = 10;
    const rotDir = rng() < 0.5 ? 1 : -1;
    // flight target on an arm
    const fArm = Math.floor(rng() * armCount);
    const fRad = 4.2 + rng() * 2.6;
    const fAng = fArm * (Math.PI * 2 / armCount) + (fRad / R) * twist;
    const flightTarget = new THREE.Vector3(Math.cos(fAng) * fRad, 0.25, Math.sin(fAng) * fRad);
    const nebHues = [];
    for (let i = 0; i < 6; i++) nebHues.push(rng());
    const disposables = [];
    function makePoints(n, vert, frag, blending, build) {
      const polar = new Float32Array(n * 4);
      const col = new Float32Array(n * 3);
      const seedA = new Float32Array(n);
      const pos = new Float32Array(n * 3); // dummy, required by three
      build(polar, col, seedA);
      for (let i = 0; i < n; i++) { pos[i * 3] = Math.cos(polar[i * 4 + 1]) * polar[i * 4]; pos[i * 3 + 1] = polar[i * 4 + 2]; pos[i * 3 + 2] = Math.sin(polar[i * 4 + 1]) * polar[i * 4]; }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aPolar', new THREE.BufferAttribute(polar, 4));
      g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
      g.setAttribute('aSeed', new THREE.BufferAttribute(seedA, 1));
      const uniforms = { uTime: { value: 0 }, uScale: { value: ctx.pixelRatio } };
      const m = new THREE.ShaderMaterial({ uniforms, vertexShader: vert, fragmentShader: frag, transparent: true, depthWrite: false, depthTest: true, blending });
      const p = new THREE.Points(g, m); p.frustumCulled = false;
      disposables.push(g, m);
      return { points: p, uniforms };
    }
    // stars
    const stars = makePoints(counts.stars, STAR_VERT, STAR_FRAG, THREE.AdditiveBlending, (polar, col, sd) => {
      for (let i = 0; i < counts.stars; i++) {
        const o = i * 4, oc = i * 3; let rad, ang, y, temp;
        const roll = rng();
        if (roll < bulgeFrac) {
          rad = Math.pow(rng(), 1.8) * 2.4; ang = rng() * Math.PI * 2;
          y = gauss(rng) * 0.38 * (1 - rad / 3.2); temp = 0.12 + rng() * 0.48;
          polar[o + 3] = 0.9 + rng() * 1.1;
        } else if (roll < bulgeFrac + 0.28) {
          const t = Math.pow(rng(), 0.8); rad = 0.8 + t * 9.2; ang = rng() * Math.PI * 2;
          y = gauss(rng) * (0.08 + 0.18 * (rad / R)); temp = 0.38 + rng() * 0.45;
          polar[o + 3] = 0.7 + rng() * 1.0;
        } else {
          const arm = Math.floor(rng() * armCount);
          const t = Math.pow(rng(), 0.62); rad = 0.7 + t * 9.3;
          const spread = 0.20 + 0.42 * (rad / R);
          ang = arm * (Math.PI * 2 / armCount) + (rad / R) * twist + gauss(rng) * spread;
          rad += gauss(rng) * 0.35;
          y = gauss(rng) * (0.07 + 0.20 * (rad / R));
          temp = 0.62 + rng() * 0.38; if (rng() < 0.35) temp = 0.78 + rng() * 0.22; else if (rng() < 0.18) temp = 0.30 + rng() * 0.35;
          polar[o + 3] = 0.8 + rng() * 1.3;
        }
        polar[o] = Math.max(0.05, rad); polar[o + 1] = ang * rotDir; polar[o + 2] = y;
        // brighten core slightly via size already; colour
        tempColor(temp, col, oc);
        let br = 0.22 + rng() * 0.33; if (roll >= bulgeFrac + 0.28) br *= 0.62; col[oc] *= br; col[oc + 1] *= br; col[oc + 2] *= br;
        sd[i] = rng();
      }
    });
    // dust: offset to inner edge of arms
    const dust = makePoints(counts.dust, DUST_VERT, DUST_FRAG, THREE.NormalBlending, (polar, col, sd) => {
      for (let i = 0; i < counts.dust; i++) {
        const o = i * 4; const arm = Math.floor(rng() * armCount);
        const t = Math.pow(rng(), 0.7); const rad = 1.0 + t * 8.6;
        const ang = arm * (Math.PI * 2 / armCount) + (rad / R) * twist - 0.13 + gauss(rng) * 0.26 + (rng() - 0.5) * 0.14;
        polar[o] = rad; polar[o + 1] = ang * rotDir; polar[o + 2] = gauss(rng) * 0.09; polar[o + 3] = 2.5 + rng() * 5.0;
        sd[i] = rng();
      }
    });
    dust.points.renderOrder = 2; stars.points.renderOrder = 1;
    // nebulae: clusters along arms + warm core
    const clusters = [];
    for (let i = 0; i < 16; i++) {
      const arm = Math.floor(rng() * armCount); const rad = 2.2 + rng() * 7.2;
      const ang = arm * (Math.PI * 2 / armCount) + (rad / R) * twist + gauss(rng) * 0.15;
      const h = nebHues[i % nebHues.length];
      let c; if (h < 0.33) c = [0.35, 0.65, 1.0]; else if (h < 0.66) c = [1.0, 0.45, 0.65]; else c = [0.4, 0.95, 0.85];
      clusters.push({ rad, ang, c, s: 0.5 + rng() * 0.9 });
    }
    clusters.push({ rad: 0.4, ang: 0, c: [1.0, 0.78, 0.5], s: 1.4 });
    clusters.push({ rad: 0.9, ang: 2, c: [1.0, 0.65, 0.4], s: 1.0 });
    const neb = makePoints(counts.neb, NEB_VERT, NEB_FRAG, THREE.AdditiveBlending, (polar, col, sd) => {
      for (let i = 0; i < counts.neb; i++) {
        const o = i * 4, oc = i * 3; const cl = clusters[Math.floor(rng() * clusters.length)];
        const rad = Math.max(0.08, cl.rad + gauss(rng) * cl.s);
        const ang = cl.ang + gauss(rng) * (cl.s / Math.max(1, rad)) * 0.9;
        polar[o] = rad; polar[o + 1] = ang * rotDir; polar[o + 2] = gauss(rng) * 0.18; polar[o + 3] = 9 + rng() * 24;
        col[oc] = cl.c[0]; col[oc + 1] = cl.c[1]; col[oc + 2] = cl.c[2]; sd[i] = rng();
      }
    });
    neb.points.renderOrder = 0;
    // background starfield
    const bgN = counts.bg;
    const bgPos = new Float32Array(bgN * 3); const bgCol = new Float32Array(bgN * 3); const bgInfo = new Float32Array(bgN * 2);
    for (let i = 0; i < bgN; i++) {
      const u = rng() * 2 - 1, th = rng() * Math.PI * 2, s = Math.sqrt(1 - u * u), rad = 95 + rng() * 60;
      bgPos[i * 3] = Math.cos(th) * s * rad; bgPos[i * 3 + 1] = u * rad; bgPos[i * 3 + 2] = Math.sin(th) * s * rad;
      const t = rng(); tempColor(0.2 + t * 0.8, bgCol, i * 3);
      const d = 0.25 + rng() * 0.35; bgCol[i * 3] *= d; bgCol[i * 3 + 1] *= d; bgCol[i * 3 + 2] *= d;
      bgInfo[i * 2] = 1 + rng() * 1.4; bgInfo[i * 2 + 1] = rng();
    }
    const bgGeo = new THREE.BufferGeometry();
    bgGeo.setAttribute('position', new THREE.BufferAttribute(bgPos, 3));
    bgGeo.setAttribute('aColor', new THREE.BufferAttribute(bgCol, 3));
    bgGeo.setAttribute('aInfo', new THREE.BufferAttribute(bgInfo, 2));
    const bgUniforms = { uTime: { value: 0 }, uScale: { value: ctx.pixelRatio } };
    const bgMat = new THREE.ShaderMaterial({ uniforms: bgUniforms, vertexShader: BG_VERT, fragmentShader: BG_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    const bg = new THREE.Points(bgGeo, bgMat); bg.frustumCulled = false; bg.renderOrder = -1;
    disposables.push(bgGeo, bgMat);
    scene.add(bg, neb.points, stars.points, dust.points);
    const speed = ctx.reducedMotion ? 0.06 : 1;
    let handle = 0, disposed = false;
    const up = new THREE.Vector3(0, 1, 0);
    const camPos = new THREE.Vector3(), look = new THREE.Vector3(), basePos = new THREE.Vector3(), flyPos = new THREE.Vector3();
    function renderAtSec(sec) {
      const t = sec * speed;
      const cycle = 52; const p = ((t % cycle) + cycle) % cycle;
      const fly = smooth(30, 37, p) * (1 - smooth(44, 51, p));
      const orbit = t * 0.018;
      basePos.set(Math.cos(orbit) * 17.5, 10.5 + Math.sin(t * 0.05) * 1.0, Math.sin(orbit) * 17.5);
      if (camera.aspect < 1) basePos.multiplyScalar(1 / Math.sqrt(Math.max(0.35, camera.aspect)));
      // flight position: above and outside target, looking in
      const dirx = flightTarget.x / Math.max(0.001, fRad), dirz = flightTarget.z / Math.max(0.001, fRad);
      flyPos.set(flightTarget.x + dirx * 2.6, 1.5, flightTarget.z + dirz * 2.6);
      camPos.copy(basePos).lerp(flyPos, fly);
      look.set(0, 0, 0).lerp(flightTarget, fly);
      // keep camera out of disk plane during flight blend
      if (camPos.y < 0.7) camPos.y = 0.7;
      camera.position.copy(camPos); camera.up.copy(up); camera.lookAt(look);
      const ut = t; // rotation time (already scaled)
      stars.uniforms.uTime.value = ut; dust.uniforms.uTime.value = ut; neb.uniforms.uTime.value = ut; bgUniforms.uTime.value = ut;
      renderer.render(scene, camera);
    }
    const frame = (now) => { if (disposed) return; renderAtSec(now / 1000); handle = clock.requestFrame(frame); };
    return {
      start() { if (!handle && !disposed) handle = clock.requestFrame(frame); },
      stop() { if (handle) clock.cancelFrame(handle); handle = 0; },
      resize(w, h) { renderer.setSize(w, h, false); camera.aspect = w / Math.max(1, h); camera.updateProjectionMatrix(); renderAtSec(clock.now() / 1000); },
      renderAt(seconds) { renderAtSec(seconds); },
      stats() { return { stars: counts.stars, dust: counts.dust, nebulae: counts.neb, arms: armCount, quality: ctx.quality }; },
      dispose() { disposed = true; if (handle) clock.cancelFrame(handle); handle = 0; for (const d of disposables) d.dispose(); renderer.dispose(); },
    };
  },
};
