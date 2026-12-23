// Galaxy: a seeded spiral galaxy for Lull.
// Stars orbit with differential rotation and light up as they pass through a slowly turning density wave,
// so the arms keep their shape however long the saver runs. One disc plane carries the unresolved starlight,
// the dust lanes and the nebula glow, all drawn from the same arm function as the stars.

const STARS = { low: 90000, medium: 230000, high: 420000 };
const FIELD = { low: 2600, medium: 5200, high: 8000 };
const TAU = Math.PI * 2;
const CYCLE = 80; // seconds per camera cycle: drift, fly in, glide, fly out

const COMMON = `
uniform vec4 uArm;   // arm count, twist, sharpness, pattern speed
uniform vec4 uShape; // bulge radius, arm wobble, noise offset
uniform float uT;
float h21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vn(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 4; i++) { s += a * vn(p); p = p * 2.03 + vec2(17.1, 9.7); a *= 0.5; }
  return s;
}
float armRaw(vec2 q, float off) {
  float r = length(q) + 0.001;
  float ph = uArm.x * (atan(q.y, q.x) + uArm.y * log(r / 8.0)) + uShape.y * (vn(q * 0.05 + uShape.zw) * 2.0 - 1.0);
  return pow(0.5 + 0.5 * cos(ph + off), uArm.z);
}
float armW(vec2 q, float off) {
  return mix(1.0, armRaw(q, off), smoothstep(uShape.x * 0.7, uShape.x * 2.2, length(q)));
}
vec3 starCol(float t) {
  vec3 c = mix(vec3(1.0, 0.40, 0.20), vec3(1.0, 0.68, 0.38), smoothstep(0.0, 0.25, t));
  c = mix(c, vec3(1.0, 0.91, 0.76), smoothstep(0.25, 0.5, t));
  c = mix(c, vec3(0.80, 0.88, 1.0), smoothstep(0.5, 0.75, t));
  return mix(c, vec3(0.52, 0.68, 1.0), smoothstep(0.75, 1.0, t));
}`;

const STAR_VERT = `${COMMON}
uniform float uPx;
uniform float uGain;
attribute vec4 aB; // threshold, temperature, size, bulge flag
varying vec3 vC;
void main() {
  float r = position.x;
  float th = position.y + uT * 0.9 / (r + 12.0);
  float pa = th - uArm.w * uT;
  float w = armW(r * vec2(cos(pa), sin(pa)), 0.0);
  float vis = mix(smoothstep(aB.x - 0.14, aB.x + 0.14, w * 0.86 + 0.16), 1.0, aB.w);
  float temp = clamp(aB.y + (w - 0.35) * 0.42 * (1.0 - aB.w) * smoothstep(uShape.x * 0.8, uShape.x * 2.4, r) - 0.4 * exp(-r / (uShape.x * 1.6)), 0.0, 1.0);
  vec4 mv = modelViewMatrix * vec4(r * cos(th), position.z, r * sin(th), 1.0);
  float s = aB.z * uPx * 150.0 / max(-mv.z, 2.0);
  float a = vis * (0.45 + 1.1 * temp * temp) * uGain * min(1.0, s * s) * (1.0 - 0.6 * aB.w);
  a *= smoothstep(0.6, 3.0, -mv.z);
  vC = starCol(temp) * a;
  gl_PointSize = clamp(s, 1.0, (1.4 + 1.2 * aB.z) * uPx);
  gl_Position = projectionMatrix * mv;
}`;

const STAR_FRAG = `
varying vec3 vC;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  gl_FragColor = vec4(vC * exp(-dot(d, d) * 9.0), 1.0);
}`;

const FIELD_VERT = `${COMMON}
uniform float uPx;
attribute vec2 aB; // temperature, size
varying vec3 vC;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float s = aB.y * uPx;
  vC = starCol(aB.x) * (0.30 + 0.13 * aB.y * aB.y) * min(1.0, s * s);
  gl_PointSize = clamp(s, 1.0, 3.0 * uPx);
  gl_Position = projectionMatrix * mv;
}`;

const DISC_VERT = `
varying vec2 vP;
void main() {
  vP = position.xz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const DISC_FRAG = `${COMMON}
uniform vec3 uTint;
varying vec2 vP;
void main() {
  float c = cos(-uArm.w * uT), s = sin(-uArm.w * uT);
  vec2 q = mat2(c, s, -s, c) * vP;
  float r = length(q);
  float b = uShape.x;
  float disc = exp(-r / 36.0) * smoothstep(128.0, 78.0, r);
  float w = armW(q, 0.0);
  float n1 = fbm(q * 0.07 + uShape.zw);
  float n2 = fbm(q * 0.21 + uShape.zw + 31.7);
  float n3 = fbm(q * 0.19 + uShape.zw + 71.3);
  vec3 warm = vec3(1.0, 0.74, 0.46);
  vec3 blue = mix(vec3(0.56, 0.68, 1.0), uTint, 0.25);
  vec3 col = warm * (0.25 * exp(-r * r / (b * b * 1.2)) + 0.17 * exp(-r / (b * 1.1)));
  float inner = smoothstep(b * 0.8, b * 2.4, r);
  float n4 = vn(q * 0.9 + uShape.zw);
  col += mix(warm * 0.5, blue, w * inner) * disc * (0.34 + 1.25 * w * (0.35 + 1.3 * n1)) * (0.75 + 0.5 * n4);
  float knots = pow(smoothstep(0.52, 0.80, n3), 1.6) * w * w * smoothstep(b * 1.4, b * 3.0, r) * smoothstep(105.0, 60.0, r);
  col += vec3(1.0, 0.26, 0.42) * knots * (0.25 + 2.6 * disc);
  col += vec3(0.30, 0.75, 0.90) * smoothstep(0.70, 0.86, n3) * knots * 0.5;
  float dw = pow(armRaw(q, 0.8), 1.0 + 3.0 / uArm.x);
  float ridge = 1.0 - abs(2.0 * n2 - 1.0);
  float dust = smoothstep(0.26, 0.80, dw * (0.30 + 1.1 * ridge) * (0.6 + 0.8 * n1));
  dust *= smoothstep(b * 0.55, b * 1.5, r) * smoothstep(112.0, 55.0, r);
  float a = dust * 0.8;
  col = col * (1.0 - a * 0.9) + vec3(0.10, 0.045, 0.02) * a * disc;
  float near = smoothstep(3.0, 48.0, 1.0 / gl_FragCoord.w);
  gl_FragColor = vec4(col, a) * near;
}`;

const GLOW_VERT = `
uniform float uSize;
varying vec2 vP;
void main() {
  vP = position.xy;
  vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  mv.xy += position.xy * uSize;
  gl_Position = projectionMatrix * mv;
}`;

const GLOW_FRAG = `
varying vec2 vP;
void main() {
  float d = dot(vP, vP);
  float g = exp(-d * 30.0) * 0.42 + exp(-d * 7.0) * 0.12;
  g *= smoothstep(1.0, 0.55, d);
  gl_FragColor = vec4(vec3(1.0, 0.80, 0.55) * g, 1.0);
}`;

const POST_VERT = 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }';

const BRIGHT_FRAG = `
uniform sampler2D tS;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tS, vUv + uTexel * vec2(-1.0, -1.0)).rgb + texture2D(tS, vUv + uTexel * vec2(1.0, -1.0)).rgb
         + texture2D(tS, vUv + uTexel * vec2(-1.0, 1.0)).rgb + texture2D(tS, vUv + uTexel * vec2(1.0, 1.0)).rgb;
  c *= 0.25;
  gl_FragColor = vec4(c * smoothstep(0.10, 0.75, max(c.r, max(c.g, c.b))), 1.0);
}`;

const BLUR_FRAG = `
uniform sampler2D tS;
uniform vec2 uDir;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tS, vUv).rgb * 0.227;
  c += (texture2D(tS, vUv + uDir * 1.4).rgb + texture2D(tS, vUv - uDir * 1.4).rgb) * 0.1945;
  c += (texture2D(tS, vUv + uDir * 3.3).rgb + texture2D(tS, vUv - uDir * 3.3).rgb) * 0.1216;
  c += (texture2D(tS, vUv + uDir * 5.2).rgb + texture2D(tS, vUv - uDir * 5.2).rgb) * 0.054;
  c += (texture2D(tS, vUv + uDir * 7.1).rgb + texture2D(tS, vUv - uDir * 7.1).rgb) * 0.0162;
  gl_FragColor = vec4(c, 1.0);
}`;

const FINAL_FRAG = `
uniform sampler2D tS;
uniform sampler2D tB;
uniform float uBloom;
uniform float uTone;
varying vec2 vUv;
float h21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec3 c = texture2D(tS, vUv).rgb + texture2D(tB, vUv).rgb * uBloom;
  float m = max(c.r, max(c.g, c.b)) + 0.0001;
  vec3 t = mix(1.0 - exp(-c * 1.5), c * ((1.0 - exp(-m * 1.5)) / m), 0.45);
  t = mix(t, vec3(1.0), 0.55 * smoothstep(2.0, 9.0, m));
  c = mix(min(c, vec3(1.0)), t, uTone);
  vec2 d = vUv - 0.5;
  c *= 1.0 - 0.6 * dot(d, d);
  c += vec3(0.006, 0.008, 0.016) * (1.0 - 1.4 * dot(d, d));
  c += (h21(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(c, 1.0);
}`;

function mulberry(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smoother = (x) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * t * (t * (t * 6 - 15) + 10);
};

export default {
  id: 'galaxy',
  async create(canvas, ctx) {
    const { THREE, clock } = ctx;
    const seed = ctx.seed >>> 0;
    const shapeRng = mulberry(seed ^ 0x9e3779b9);
    const starRng = mulberry(seed ^ 0x51ed270b);
    const fieldRng = mulberry(seed ^ 0x2545f491);
    const quality = STARS[ctx.quality] ? ctx.quality : 'medium';
    const reduced = !!ctx.reducedMotion;

    // The seed shapes the galaxy: arm count, how tightly the arms wind, and the size of the bulge.
    const arms = [2, 3, 3, 4, 4, 5][Math.floor(shapeRng() * 6)];
    const twist = 1.7 + shapeRng() * 2.3 + (arms === 2 ? 1.3 : 0);
    const sharp = 1.3 + shapeRng() * 1.1 + (arms > 3 ? 0.4 : 0);
    const bulge = 5.5 + shapeRng() * 5.5;
    const wobble = 0.5 + shapeRng() * 1.3;
    const pattern = 0.006;
    const tint = new THREE.Vector3(0.35 + shapeRng() * 0.3, 0.55 + shapeRng() * 0.2, 1.0);
    const az0 = shapeRng() * TAU;
    const el0 = 0.5 + shapeRng() * 0.38;
    const roll = (shapeRng() - 0.5) * 0.7;
    const noiseOff = new THREE.Vector2(shapeRng() * 200, shapeRng() * 200);

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false });
    renderer.setPixelRatio(ctx.pixelRatio);
    renderer.setClearColor(0x000000, 1);
    const hdr = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
    const bloomOn = quality !== 'low';

    const shared = {
      uArm: { value: new THREE.Vector4(arms, twist, sharp, pattern) },
      uShape: { value: new THREE.Vector4(bulge, wobble, noiseOff.x, noiseOff.y) },
      uT: { value: 0 },
      uPx: { value: 1 },
    };
    const disposables = [];
    const keep = (x) => { disposables.push(x); return x; };
    const additive = { transparent: true, depthTest: false, depthWrite: false, blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation };

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.5, 6000);

    // Background field: far shells of faint stars that slide a little as the camera moves.
    {
      const n = FIELD[quality];
      const pos = new Float32Array(n * 3);
      const b = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        const u = fieldRng() * 2 - 1, a = fieldRng() * TAU, s = Math.sqrt(1 - u * u);
        const d = 650 + 2400 * fieldRng() ** 1.6;
        pos.set([s * Math.cos(a) * d, u * d, s * Math.sin(a) * d], i * 3);
        b.set([fieldRng() ** 1.3, 0.7 + 1.9 * fieldRng() ** 5], i * 2);
      }
      const g = keep(new THREE.BufferGeometry());
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aB', new THREE.BufferAttribute(b, 2));
      const m = keep(new THREE.ShaderMaterial({ uniforms: shared, vertexShader: FIELD_VERT, fragmentShader: STAR_FRAG, ...additive }));
      const p = new THREE.Points(g, m);
      p.frustumCulled = false;
      p.renderOrder = 0;
      scene.add(p);
    }

    // Galaxy stars: (radius, angle, height); the vertex shader does the orbiting.
    const count = STARS[quality];
    {
      const pos = new Float32Array(count * 3);
      const b = new Float32Array(count * 4);
      const nBulge = Math.floor(count * 0.14);
      for (let i = 0; i < count; i++) {
        let r, y, temp, flag;
        if (i < nBulge) {
          const u = starRng() * 2 - 1, s = Math.sqrt(1 - u * u);
          const d = bulge * 1.9 * starRng() ** 1.7 + 0.2;
          r = s * d;
          y = u * d * 0.72;
          temp = 0.04 + 0.40 * starRng();
          flag = 1;
        } else {
          do { r = -25 * Math.log(Math.max(1e-6, starRng() * starRng())); } while (r > 120);
          y = (starRng() + starRng() + starRng() - 1.5) * (1.3 + 2.2 * Math.exp(-r / 14) + r * 0.012);
          temp = starRng() ** 1.7;
          flag = 0;
        }
        pos.set([r, starRng() * TAU, y], i * 3);
        b.set([starRng(), temp, 0.75 + 1.7 * starRng() ** 7, flag], i * 4);
      }
      const g = keep(new THREE.BufferGeometry());
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aB', new THREE.BufferAttribute(b, 4));
      const m = keep(new THREE.ShaderMaterial({
        uniforms: { ...shared, uGain: { value: 1.2 * Math.sqrt(STARS.medium / count) } },
        vertexShader: STAR_VERT, fragmentShader: STAR_FRAG, ...additive,
      }));
      const p = new THREE.Points(g, m);
      p.frustumCulled = false;
      p.renderOrder = 1;
      scene.add(p);
    }

    // Disc plane: starlight haze, nebula knots and the dust that dims what lies behind it.
    {
      const g = keep(new THREE.BufferGeometry());
      const e = 132;
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-e, 0, -e, e, 0, -e, e, 0, e, -e, 0, e]), 3));
      g.setIndex([0, 2, 1, 0, 3, 2]);
      const m = keep(new THREE.ShaderMaterial({
        uniforms: { ...shared, uTint: { value: tint } }, vertexShader: DISC_VERT, fragmentShader: DISC_FRAG,
        transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation,
      }));
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      scene.add(mesh);
    }

    // Bulge glow: one camera-facing quad.
    {
      const g = keep(new THREE.BufferGeometry());
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
      g.setIndex([0, 1, 2, 0, 2, 3]);
      const m = keep(new THREE.ShaderMaterial({ uniforms: { uSize: { value: bulge * 4.2 } }, vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG, ...additive }));
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      mesh.renderOrder = 2;
      scene.add(mesh);
    }

    // Post: HDR scene target, optional bloom, tone map and vignette.
    const rtOpts = { type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType, minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter, depthBuffer: false, stencilBuffer: false, generateMipmaps: false };
    const rtScene = keep(new THREE.WebGLRenderTarget(4, 4, rtOpts));
    const rtA = bloomOn ? keep(new THREE.WebGLRenderTarget(2, 2, rtOpts)) : null;
    const rtB = bloomOn ? keep(new THREE.WebGLRenderTarget(2, 2, rtOpts)) : null;
    const postScene = new THREE.Scene();
    const postCam = new THREE.Camera();
    const tri = keep(new THREE.BufferGeometry());
    tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const post = { depthTest: false, depthWrite: false, vertexShader: POST_VERT };
    const mBright = keep(new THREE.ShaderMaterial({ ...post, fragmentShader: BRIGHT_FRAG,
      uniforms: { tS: { value: rtScene.texture }, uTexel: { value: new THREE.Vector2(1, 1) } } }));
    const mBlur = keep(new THREE.ShaderMaterial({ ...post, fragmentShader: BLUR_FRAG,
      uniforms: { tS: { value: null }, uDir: { value: new THREE.Vector2(1, 0) } } }));
    const mFinal = keep(new THREE.ShaderMaterial({ ...post, fragmentShader: FINAL_FRAG, uniforms: {
      tS: { value: rtScene.texture }, tB: { value: bloomOn ? rtA.texture : rtScene.texture },
      uBloom: { value: bloomOn ? (quality === 'high' ? 0.85 : 0.75) : 0 }, uTone: { value: hdr ? 1 : 0 } } }));
    const quad = new THREE.Mesh(tri, mFinal);
    quad.frustumCulled = false;
    postScene.add(quad);

    let bw = 2, bh = 2;
    const setSize = (w, h) => {
      renderer.setSize(w, h, false);
      const pw = Math.max(1, Math.floor(w * ctx.pixelRatio)), ph = Math.max(1, Math.floor(h * ctx.pixelRatio));
      rtScene.setSize(pw, ph);
      bw = Math.max(1, Math.floor(pw / 4));
      bh = Math.max(1, Math.floor(ph / 4));
      if (bloomOn) { rtA.setSize(bw, bh); rtB.setSize(bw, bh); }
      mBright.uniforms.uTexel.value.set(1 / pw, 1 / ph);
      shared.uPx.value = ctx.pixelRatio * Math.max(0.55, Math.min(1.6, h / 900));
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    setSize(Math.max(1, canvas.clientWidth || 960), Math.max(1, canvas.clientHeight || 540));

    // Camera: a slow orbit, with one eased flight per cycle down to a nebula on an arm and back.
    const vO = new THREE.Vector3(), vC = new THREE.Vector3(), vL = new THREE.Vector3(), vT = new THREE.Vector3();
    const flight = (k) => {
      const r = mulberry((seed ^ Math.imul(k + 1, 0x85ebca6b)) >>> 0);
      r();
      const rad = 30 + 24 * r();
      const arm = Math.floor(r() * arms);
      return { rad, ang: -twist * Math.log(rad / 8) + (arm * TAU) / arms, side: r() < 0.5 ? -1 : 1, lift: 8 + 5 * r(), back: 15 + 8 * r() };
    };
    const place = (t) => {
      const far = 198 * Math.max(1, 0.92 / camera.aspect);
      const az = az0 + t * 0.011;
      const el = el0 + 0.05 * Math.sin(t * 0.023);
      vO.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)).multiplyScalar(far);
      let s = 0;
      vL.set(0, 0, 0);
      if (!reduced) {
        const k = Math.floor(t / CYCLE), u = t - k * CYCLE;
        s = smoother((u - 12) / 24) * (1 - smoother((u - 46) / 24));
        if (s > 0) {
          const f = flight(k);
          const a = f.ang + pattern * t;
          const cx = Math.cos(a), cz = Math.sin(a);
          vT.set(cx * f.rad, 0, cz * f.rad);
          const glide = (u - 41) * 0.22 * f.side;
          const fit = Math.max(1, 0.92 / camera.aspect) ** 0.8;
          const out = f.rad + f.back * fit;
          vC.set(cx * out - cz * glide, f.lift * fit, cz * out + cx * glide);
          vL.copy(vT).multiplyScalar(0.3 * s);
          vO.lerp(vC, s);
        }
      }
      camera.position.copy(vO);
      camera.up.set(0, 1, 0);
      camera.lookAt(vL);
      camera.rotateZ(roll * (1 - 0.8 * s));
    };

    const speed = reduced ? 0.06 : 1;
    const draw = (now) => {
      const t = (now / 1000) * speed;
      shared.uT.value = t;
      place(t);
      renderer.setRenderTarget(rtScene);
      renderer.render(scene, camera);
      if (bloomOn) {
        quad.material = mBright;
        renderer.setRenderTarget(rtA);
        renderer.render(postScene, postCam);
        quad.material = mBlur;
        mBlur.uniforms.tS.value = rtA.texture;
        mBlur.uniforms.uDir.value.set(1 / bw, 0);
        renderer.setRenderTarget(rtB);
        renderer.render(postScene, postCam);
        mBlur.uniforms.tS.value = rtB.texture;
        mBlur.uniforms.uDir.value.set(0, 1 / bh);
        renderer.setRenderTarget(rtA);
        renderer.render(postScene, postCam);
      }
      quad.material = mFinal;
      renderer.setRenderTarget(null);
      renderer.render(postScene, postCam);
    };

    // Compile each program against the target it will draw into, then draw once so every program is in use.
    renderer.setRenderTarget(rtScene);
    await renderer.compileAsync(scene, camera);
    for (const m of bloomOn ? [mBright, mBlur, mFinal] : [mFinal]) {
      quad.material = m;
      renderer.setRenderTarget(m === mFinal ? null : rtA);
      await renderer.compileAsync(postScene, postCam);
    }
    draw(clock.now());

    let handle = 0;
    const frame = (now) => {
      draw(now);
      handle = clock.requestFrame(frame);
    };

    return {
      start() { if (!handle) handle = clock.requestFrame(frame); },
      stop() { clock.cancelFrame(handle); handle = 0; },
      resize(w, h) { setSize(Math.max(1, w), Math.max(1, h)); },
      renderAt(seconds) { draw(seconds * 1000); },
      stats() { return { stars: count, field: FIELD[quality], arms, twist: +twist.toFixed(2), bulge: +bulge.toFixed(1), hdr, bloom: bloomOn }; },
      dispose() {
        renderer.setRenderTarget(null);
        for (const d of disposables) d.dispose();
        disposables.length = 0;
        renderer.dispose();
      },
    };
  },
};
