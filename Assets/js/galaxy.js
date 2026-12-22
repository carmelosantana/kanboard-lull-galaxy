// LullGalaxy: a seeded spiral galaxy for the Lull screensaver shell.
//
// Lull imports this module and calls create(canvas, ctx). three.js arrives as ctx.THREE;
// nothing here fetches or bundles it. All star motion runs in the vertex shaders, so the
// CPU only moves the camera. The shader maths mirrors gen.js, which Node tests.
import {
  QUALITY, makeRng, galaxyParams, generateStars, generateDust, generateNebulae, generateBackground,
  starPosition, nebulaWeight, DUST_OFFSET,
} from './gen.js';

const REDUCED_TIME_SCALE = 0.06; // reduced motion: the disk barely turns
const FLIGHT = { in: 24, dwell: 16, out: 24, firstMin: 35, firstMax: 60, gapMin: 60, gapMax: 120 };

// -- GLSL -----------------------------------------------------------------------

const ORBIT_GLSL = /* glsl */ `
uniform float uTime;
uniform float uVMax;
uniform float uCore;
uniform float uTwist;
uniform float uPhase;
uniform float uPattern;
uniform float uEcc;
uniform float uArms;
uniform float uScale;

float omega(float R) { return uVMax / sqrt(R * R + uCore * uCore); }
float armPsi(float R, float th) {
  return uArms * (th - (-uTwist * log(max(R, 1.0) / uCore) + uPhase + uPattern * uTime));
}
vec3 orbitPos(vec3 o, out float psi) {
  float th = o.y + omega(o.x) * uTime;
  psi = armPsi(o.x, th);
  float r = o.x * (1.0 + uEcc * cos(psi));
  return vec3(r * cos(th), o.z, r * sin(th));
}
`;

const STAR_VERT = /* glsl */ `
${ORBIT_GLSL}
uniform float uSharp;
uniform float uBright;
attribute vec2 aExtra;   // arm affinity, brightness
attribute vec3 color;
varying vec3 vColor;
void main() {
  float psi;
  vec3 p = orbitPos(position, psi);
  float crest = 0.5 + 0.5 * cos(psi);
  float weight = 1.0 - aExtra.x + aExtra.x * 1.8 * pow(crest, uSharp);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float px = uScale * 0.32 * aExtra.y * (0.7 + 0.3 * weight) / max(-mv.z, 0.1);
  // A star smaller than a pixel keeps its light by fading instead of shrinking.
  float fade = clamp(px, 0.0, 1.0);
  gl_PointSize = clamp(px, 1.0, 4.5);
  vColor = color * weight * uBright * fade * (0.55 + 0.45 * aExtra.y);
}
`;

const STAR_FRAG = /* glsl */ `
varying vec3 vColor;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float d = dot(c, c);
  if (d > 1.0) discard;
  gl_FragColor = vec4(vColor * exp(-d * 4.0), 1.0);
}
`;

const DUST_VERT = /* glsl */ `
${ORBIT_GLSL}
uniform float uOffset;
uniform float uOpacity;
uniform float uRadius;
attribute vec2 aExtra;   // opacity, size
varying float vAlpha;
void main() {
  float psi;
  vec3 p = orbitPos(position, psi);
  float lane = pow(0.5 + 0.5 * cos(psi + uOffset), 3.0);
  float edge = smoothstep(uCore * 0.9, uCore * 1.8, position.x) * (1.0 - smoothstep(uRadius * 0.75, uRadius * 0.95, position.x));
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(uScale * aExtra.y / max(-mv.z, 0.1), 1.0, 96.0);
  vAlpha = lane * edge * aExtra.x * uOpacity;
}
`;

const DUST_FRAG = /* glsl */ `
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float d = dot(c, c);
  if (d > 1.0) discard;
  gl_FragColor = vec4(0.0, 0.0, 0.0, vAlpha * (1.0 - d) * (1.0 - d));
}
`;

const NEBULA_VERT = /* glsl */ `
${ORBIT_GLSL}
uniform float uBright;
attribute vec2 aExtra;   // unused, size
attribute vec3 color;
varying vec3 vColor;
void main() {
  float psi;
  vec3 p = orbitPos(position, psi);
  float glow = pow(0.5 + 0.5 * cos(psi), 8.0);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float px = uScale * aExtra.y / max(-mv.z, 0.1);
  gl_PointSize = clamp(px, 1.0, 160.0);
  // Close up a cloud grows big and would flood the frame: hold its total light steady.
  vColor = color * glow * uBright * min(1.0, 160.0 / max(px, 1.0));
}
`;

const NEBULA_FRAG = /* glsl */ `
varying vec3 vColor;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float d = dot(c, c);
  if (d > 1.0) discard;
  gl_FragColor = vec4(vColor * exp(-d * 3.0) * (1.0 - d), 1.0);
}
`;

// Unresolved starlight: a disk-plane sheet whose glow follows the same spiral.
const DISK_VERT = /* glsl */ `
varying vec2 vXZ;
void main() {
  vXZ = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const DISK_FRAG = /* glsl */ `
${ORBIT_GLSL}
uniform float uRadius;
uniform float uBright;
uniform float uSharp;
varying vec2 vXZ;
void main() {
  float r = length(vXZ);
  // The sheet lies in x/-y before it is turned flat; theta follows the stars' x/z.
  float th = atan(-vXZ.y, vXZ.x);
  float crest = 0.5 + 0.5 * cos(armPsi(r, th));
  float disk = exp(-r / (uRadius * 0.28)) * (1.0 - smoothstep(uRadius * 0.85, uRadius * 1.1, r));
  float arms = pow(crest, uSharp) * smoothstep(uCore * 0.6, uCore * 1.6, r);
  vec3 old = vec3(1.0, 0.78, 0.55), young = vec3(0.55, 0.7, 1.0);
  gl_FragColor = vec4((old * disk * 0.5 + young * arms * disk * 0.9) * uBright, 1.0);
}
`;

const BULGE_VERT = /* glsl */ `
uniform float uSize;
varying vec2 vUv;
void main() {
  vUv = position.xy;
  vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  mv.xy += position.xy * uSize;
  gl_Position = projectionMatrix * mv;
}
`;

const BULGE_FRAG = /* glsl */ `
uniform float uBright;
varying vec2 vUv;
void main() {
  float d = length(vUv) * 2.0;
  float glow = exp(-d * d * 9.0) * 0.9 + exp(-d * 4.0) * 0.25;
  gl_FragColor = vec4(vec3(1.0, 0.8, 0.58) * glow * uBright * (1.0 - smoothstep(0.85, 1.0, d)), 1.0);
}
`;

const BG_VERT = /* glsl */ `
uniform float uPx;
attribute float aSize;
attribute vec3 color;
varying vec3 vColor;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = max(1.0, aSize * uPx);
  vColor = color * (0.25 + 0.3 * aSize);
}
`;

const QUAD_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const BRIGHT_FRAG = /* glsl */ `
uniform sampler2D tInput;
uniform float uThreshold;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tInput, vUv).rgb;
  float l = max(c.r, max(c.g, c.b));
  float k = clamp((l - uThreshold) / max(l, 1e-4), 0.0, 1.0);
  gl_FragColor = vec4(c * k, 1.0);
}
`;

const BLUR_FRAG = /* glsl */ `
uniform sampler2D tInput;
uniform vec2 uStep;
varying vec2 vUv;
void main() {
  vec3 s = texture2D(tInput, vUv).rgb * 0.2270270;
  s += texture2D(tInput, vUv + uStep * 1.3846154).rgb * 0.3162162;
  s += texture2D(tInput, vUv - uStep * 1.3846154).rgb * 0.3162162;
  s += texture2D(tInput, vUv + uStep * 3.2307692).rgb * 0.0702703;
  s += texture2D(tInput, vUv - uStep * 3.2307692).rgb * 0.0702703;
  gl_FragColor = vec4(s, 1.0);
}
`;

const COPY_FRAG = /* glsl */ `
uniform sampler2D tInput;
varying vec2 vUv;
void main() { gl_FragColor = vec4(texture2D(tInput, vUv).rgb, 1.0); }
`;

const COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D tScene;
uniform sampler2D tBloomA;
uniform sampler2D tBloomB;
uniform float uBloomA;
uniform float uBloomB;
uniform float uExposure;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tScene, vUv).rgb + texture2D(tBloomA, vUv).rgb * uBloomA + texture2D(tBloomB, vUv).rgb * uBloomB;
  c = 1.0 - exp(-c * uExposure);
  vec2 v = vUv - 0.5;
  c *= 1.0 - dot(v, v) * 0.55;
  gl_FragColor = vec4(c, 1.0);
}
`;

// -- helpers --------------------------------------------------------------------

function smootherstep(x) {
  const t = Math.min(Math.max(x, 0), 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

// The flight schedule is fixed by the seed: start times and the cloud each one visits.
function planFlights(seed, nebulae, p) {
  const rng = makeRng('flights:' + seed);
  const span = FLIGHT.in + FLIGHT.dwell + FLIGHT.out;
  const flights = [];
  let t = FLIGHT.firstMin + rng() * (FLIGHT.firstMax - FLIGHT.firstMin);
  for (let k = 0; k < 400; k++) { // about eleven hours; then the plan repeats
    // Pick the brightest of a few clouds in the middle disk as it will be mid-flight.
    let best = -1, bestW = -1;
    const mid = t + FLIGHT.in;
    for (let tries = 0; tries < 24; tries++) {
      const i = Math.floor(rng() * nebulae.count);
      const R = nebulae.orbit[i * 4];
      if (R < p.radius * 0.3 || R > p.radius * 0.85) continue;
      const w = nebulaWeight(nebulae.orbit, i, mid, p);
      if (w > bestW) { bestW = w; best = i; }
    }
    flights.push({ start: t, target: best < 0 ? 0 : best, side: rng() < 0.5 ? -1 : 1, lift: 0.3 + rng() * 0.4 });
    t += span + FLIGHT.gapMin + rng() * (FLIGHT.gapMax - FLIGHT.gapMin);
  }
  return { flights, period: t };
}

// -- the saver --------------------------------------------------------------------

function build(canvas, ctx = {}) {
  const THREE = ctx.THREE;
  if (!THREE) throw new Error('LullGalaxy needs ctx.THREE from Lull');
  // Everything random is derived from ctx.seed through named mulberry32 streams (gen.js),
  // so each part of the scene stays the same when another part draws more numbers.
  const seed = ctx.seed ?? (typeof ctx.rng === 'function' ? Math.floor(ctx.rng() * 2 ** 32) : 'galaxy');
  const qualityName = Object.hasOwn(QUALITY, ctx.quality) ? ctx.quality : 'medium';
  const Q = QUALITY[qualityName];
  const reduced = !!ctx.reducedMotion;
  const pixelRatio = Math.min(Math.max(Number(ctx.pixelRatio) || 1, 0.5), 2);
  const onError = typeof ctx.onError === 'function' ? ctx.onError : () => {};
  // ctx.clock is the only time source and scheduler, so the eval harness can step virtual time.
  const clock = ctx.clock;
  if (!clock || typeof clock.requestFrame !== 'function') throw new Error('LullGalaxy needs ctx.clock from Lull');
  const p = galaxyParams(seed);
  const viewRng = makeRng('view:' + seed);

  const geometries = [], materials = [], targets = [];
  const track = (list, x) => { list.push(x); return x; };

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
  if (renderer.resetState) renderer.resetState();
  renderer.setPixelRatio(pixelRatio);
  renderer.setClearColor(0x000000, 1);
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.5, 6000);
  const orbitUniforms = {
    uTime: { value: 0 }, uVMax: { value: p.vMax }, uCore: { value: p.core }, uTwist: { value: p.twist },
    uPhase: { value: p.phase }, uPattern: { value: p.patternSpeed }, uEcc: { value: p.ecc },
    uArms: { value: p.arms }, uScale: { value: 600 },
  };
  // Low renders straight to an 8-bit screen, so it runs dimmer to keep the core from clipping.
  const hdr = Q.bloom > 0;
  const gain = hdr ? 1 : 0.85;

  const shader = (vertexShader, fragmentShader, extra, blending) => track(materials, new THREE.ShaderMaterial({
    uniforms: { ...orbitUniforms, ...extra },
    vertexShader, fragmentShader,
    transparent: true, depthTest: false, depthWrite: false,
    blending: blending ?? THREE.AdditiveBlending,
  }));

  // Background starfield.
  {
    const bg = generateBackground(Q.background, seed);
    const g = track(geometries, new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(bg.position, 3));
    g.setAttribute('color', new THREE.BufferAttribute(bg.color, 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(bg.size, 1));
    const m = track(materials, new THREE.ShaderMaterial({
      uniforms: { uPx: { value: pixelRatio } }, vertexShader: BG_VERT, fragmentShader: STAR_FRAG,
      transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    const pts = new THREE.Points(g, m);
    pts.name = 'background';
    pts.frustumCulled = false;
    pts.renderOrder = 0;
    scene.add(pts);
  }

  // The diffuse disk.
  const diskMat = shader(DISK_VERT, DISK_FRAG, { uRadius: { value: p.radius }, uBright: { value: 0.22 * gain }, uSharp: { value: p.sharp } });
  {
    // A disc rather than a square: the shader is black outside 1.1 R, so the corners are wasted fill.
    const g = track(geometries, new THREE.CircleGeometry(p.radius * 1.12, 40));
    const disk = new THREE.Mesh(g, diskMat);
    disk.name = 'disk';
    disk.rotation.x = -Math.PI / 2;
    disk.renderOrder = 1;
    disk.frustumCulled = false;
    scene.add(disk);
  }

  // The bulge glow, a camera-facing quad.
  const bulgeMat = shader(BULGE_VERT, BULGE_FRAG, { uSize: { value: p.core * 4.5 }, uBright: { value: 0.7 * gain } });
  {
    const g = track(geometries, new THREE.PlaneGeometry(1, 1));
    const bulge = new THREE.Mesh(g, bulgeMat);
    bulge.name = 'bulge';
    bulge.renderOrder = 2;
    bulge.frustumCulled = false;
    scene.add(bulge);
  }

  // Stars.
  const starMat = shader(STAR_VERT, STAR_FRAG, { uSharp: { value: p.sharp }, uBright: { value: 0.34 * gain } });
  {
    const s = generateStars(p, Q.stars, seed);
    const pos = new Float32Array(s.count * 3), extra = new Float32Array(s.count * 2), col = new Uint8Array(s.count * 3);
    for (let i = 0; i < s.count; i++) {
      pos[i * 3] = s.orbit[i * 4];
      pos[i * 3 + 1] = s.orbit[i * 4 + 1];
      pos[i * 3 + 2] = s.orbit[i * 4 + 2];
      extra[i * 2] = s.orbit[i * 4 + 3];
      extra[i * 2 + 1] = s.size[i];
      col[i * 3] = Math.round(s.color[i * 3] * 255);
      col[i * 3 + 1] = Math.round(s.color[i * 3 + 1] * 255);
      col[i * 3 + 2] = Math.round(s.color[i * 3 + 2] * 255);
    }
    const g = track(geometries, new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aExtra', new THREE.BufferAttribute(extra, 2));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3, true));
    const stars = new THREE.Points(g, starMat);
    stars.name = 'stars';
    stars.frustumCulled = false;
    stars.renderOrder = 3;
    scene.add(stars);
  }

  // Nebulae.
  const nebulae = generateNebulae(p, Q.nebulae, seed);
  const nebulaMat = shader(NEBULA_VERT, NEBULA_FRAG, { uBright: { value: 0.4 * gain } });
  {
    const pos = new Float32Array(nebulae.count * 3), extra = new Float32Array(nebulae.count * 2);
    for (let i = 0; i < nebulae.count; i++) {
      pos.set([nebulae.orbit[i * 4], nebulae.orbit[i * 4 + 1], nebulae.orbit[i * 4 + 2]], i * 3);
      extra[i * 2] = 1;
      extra[i * 2 + 1] = nebulae.size[i];
    }
    const g = track(geometries, new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aExtra', new THREE.BufferAttribute(extra, 2));
    g.setAttribute('color', new THREE.BufferAttribute(nebulae.color, 3));
    const neb = new THREE.Points(g, nebulaMat);
    neb.name = 'nebulae';
    neb.frustumCulled = false;
    neb.renderOrder = 4;
    scene.add(neb);
  }

  // Dust: absorbing, so it multiplies what is already drawn by (1 - alpha).
  const dustMat = shader(DUST_VERT, DUST_FRAG, { uOffset: { value: DUST_OFFSET }, uOpacity: { value: 0.55 }, uRadius: { value: p.radius } }, THREE.CustomBlending);
  dustMat.blendEquation = THREE.AddEquation;
  dustMat.blendSrc = THREE.ZeroFactor;
  dustMat.blendDst = THREE.OneMinusSrcAlphaFactor;
  {
    const d = generateDust(p, Q.dust, seed);
    const pos = new Float32Array(d.count * 3), extra = new Float32Array(d.count * 2);
    for (let i = 0; i < d.count; i++) {
      pos.set([d.orbit[i * 4], d.orbit[i * 4 + 1], d.orbit[i * 4 + 2]], i * 3);
      extra[i * 2] = d.orbit[i * 4 + 3];
      extra[i * 2 + 1] = d.size[i];
    }
    const g = track(geometries, new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aExtra', new THREE.BufferAttribute(extra, 2));
    const dust = new THREE.Points(g, dustMat);
    dust.name = 'dust';
    dust.frustumCulled = false;
    dust.renderOrder = 5;
    scene.add(dust);
  }

  // Post: HDR scene target, a bright pass, separable blur at one or two scales, tone map.
  let post = null;
  if (hdr) {
    const half = renderer.extensions && (renderer.extensions.has('EXT_color_buffer_half_float') || renderer.extensions.has('EXT_color_buffer_float'));
    const opts = { type: half ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    const rt = () => track(targets, new THREE.WebGLRenderTarget(1, 1, opts));
    const levels = [];
    for (let l = 0; l < Q.bloom; l++) levels.push({ a: rt(), b: rt(), div: l === 0 ? (Q.bloom > 1 ? 2 : 4) : 4 * l + 4 });
    const quadMat = (frag, uniforms) => track(materials, new THREE.ShaderMaterial({
      uniforms, vertexShader: QUAD_VERT, fragmentShader: frag, depthTest: false, depthWrite: false,
    }));
    post = {
      scene: rt(),
      levels,
      bright: quadMat(BRIGHT_FRAG, { tInput: { value: null }, uThreshold: { value: 0.7 } }),
      blur: quadMat(BLUR_FRAG, { tInput: { value: null }, uStep: { value: new THREE.Vector2() } }),
      copy: quadMat(COPY_FRAG, { tInput: { value: null } }),
      composite: quadMat(COMPOSITE_FRAG, {
        tScene: { value: null }, tBloomA: { value: null }, tBloomB: { value: null },
        uBloomA: { value: 0.55 }, uBloomB: { value: Q.bloom > 1 ? 0.45 : 0 }, uExposure: { value: 1.0 },
      }),
      quadScene: new THREE.Scene(),
      quadCam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
    };
    post.quad = new THREE.Mesh(track(geometries, new THREE.PlaneGeometry(2, 2)), post.copy);
    post.quad.frustumCulled = false;
    post.quadScene.add(post.quad);
  }

  // -- camera ---------------------------------------------------------------------
  const view = {
    azimuth: viewRng() * Math.PI * 2,
    spin: (viewRng() < 0.5 ? -1 : 1) * (0.008 + viewRng() * 0.006),
    elevation: 0.5 + viewRng() * 0.35,
    sway: viewRng() * Math.PI * 2,
  };
  const plan = reduced ? null : planFlights(seed, nebulae, p);
  let aspect = 16 / 9;
  const base = new THREE.Vector3(), close = new THREE.Vector3(), target = new THREE.Vector3(), look = new THREE.Vector3();
  const origin = new THREE.Vector3(0, 0, 0);

  function basePose(t, out) {
    const fit = Math.max(1, 1.25 / aspect);
    const az = reduced ? view.azimuth : view.azimuth + view.spin * t;
    const el = reduced ? view.elevation : view.elevation + 0.18 * Math.sin(0.013 * t + view.sway);
    const dist = 175 * fit * (reduced ? 1 : 1 + 0.08 * Math.sin(0.009 * t + view.sway * 2));
    return out.set(Math.cos(az) * Math.cos(el) * dist, Math.sin(el) * dist, Math.sin(az) * Math.cos(el) * dist);
  }

  function placeCamera(t, gt) {
    basePose(t, base);
    let k = 0;
    if (plan) {
      const local = t % plan.period;
      const f = plan.flights.find(x => local >= x.start && local < x.start + FLIGHT.in + FLIGHT.dwell + FLIGHT.out);
      if (f) {
        const u = local - f.start;
        k = u < FLIGHT.in ? smootherstep(u / FLIGHT.in)
          : u < FLIGHT.in + FLIGHT.dwell ? 1
            : 1 - smootherstep((u - FLIGHT.in - FLIGHT.dwell) / FLIGHT.out);
        const [x, y, z] = starPosition(nebulae.orbit, f.target, gt, p);
        target.set(x, y, z);
        // Close in high over the cloud, looking down past it toward the core, and drift
        // slowly sideways while there.
        const drift = f.side * 0.012 * u;
        const dir = new THREE.Vector3(-x, 0, -z).normalize();
        const side = new THREE.Vector3(-dir.z, 0, dir.x);
        close.copy(target)
          .addScaledVector(dir, -14 * Math.cos(drift))
          .addScaledVector(side, 14 * Math.sin(drift))
          .add(new THREE.Vector3(0, 16 + 16 * f.lift, 0));
        // Ease the distance in log space so the approach feels like a steady zoom.
        const from = base.length(), to = close.length();
        const len = Math.exp(Math.log(from) + (Math.log(to) - Math.log(from)) * k);
        camera.position.lerpVectors(base, close, k);
        if (camera.position.lengthSq() > 0) camera.position.setLength(len);
        look.lerpVectors(origin, new THREE.Vector3().lerpVectors(target, origin, 0.15), k);
        camera.lookAt(look);
        return;
      }
    }
    camera.position.copy(base);
    camera.lookAt(origin);
  }

  // -- frames -----------------------------------------------------------------------
  // Scene time is clock time since start(), paused while stopped: the stepped frame at clock 2 s
  // is exactly renderAt(2). Each run adds (now - runStart) to what earlier runs had reached.
  let elapsed = 0, runBase = 0, runStart = 0, raf = null, running = false, disposed = false;
  let lastStats = { calls: 0, triangles: 0, points: 0 };
  const bufferSize = new THREE.Vector2();

  function galaxyTime() { return elapsed * (reduced ? REDUCED_TIME_SCALE : 1); }

  function renderPass(material, input, out) {
    post.quad.material = material;
    if (input) material.uniforms.tInput.value = input.texture;
    renderer.setRenderTarget(out);
    renderer.render(post.quadScene, post.quadCam);
  }

  function draw() {
    const gt = galaxyTime();
    orbitUniforms.uTime.value = gt;
    placeCamera(elapsed, gt);
    renderer.info.reset();
    if (!post) {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    } else {
      renderer.setRenderTarget(post.scene);
      renderer.render(scene, camera);
      let input = post.scene;
      post.levels.forEach((lv) => {
        renderPass(input === post.scene ? post.bright : post.copy, input, lv.a);
        post.blur.uniforms.uStep.value.set(1 / lv.a.width, 0);
        renderPass(post.blur, lv.a, lv.b);
        post.blur.uniforms.uStep.value.set(0, 1 / lv.a.height);
        renderPass(post.blur, lv.b, lv.a);
        input = lv.a;
      });
      const c = post.composite.uniforms;
      c.tScene.value = post.scene.texture;
      c.tBloomA.value = post.levels[0].a.texture;
      c.tBloomB.value = (post.levels[1] || post.levels[0]).a.texture;
      post.quad.material = post.composite;
      renderer.setRenderTarget(null);
      renderer.render(post.quadScene, post.quadCam);
    }
    const r = renderer.info.render;
    lastStats = { calls: r.calls, triangles: r.triangles, points: r.points };
  }

  function tick(frameNow) {
    raf = null;
    if (!running || disposed) return;
    try {
      const now = typeof frameNow === 'number' ? frameNow : clock.now();
      elapsed = runBase + Math.max(now - runStart, 0) / 1000;
      draw();
      raf = clock.requestFrame(tick);
    } catch (err) {
      running = false;
      onError(err);
    }
  }

  function resize(w, h) {
    if (disposed) return;
    const width = Math.max(1, Math.floor(w || canvas.clientWidth || canvas.width || 1));
    const height = Math.max(1, Math.floor(h || canvas.clientHeight || canvas.height || 1));
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    aspect = width / height;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    renderer.getDrawingBufferSize(bufferSize);
    // Pixels per world unit at distance 1, for sizing points in perspective.
    orbitUniforms.uScale.value = bufferSize.y / (2 * Math.tan((camera.fov * Math.PI) / 360));
    if (post) {
      post.scene.setSize(bufferSize.x, bufferSize.y);
      post.levels.forEach(lv => {
        const lw = Math.max(1, Math.round(bufferSize.x / lv.div)), lh = Math.max(1, Math.round(bufferSize.y / lv.div));
        lv.a.setSize(lw, lh);
        lv.b.setSize(lw, lh);
      });
    }
  }

  resize(canvas.clientWidth || canvas.width, canvas.clientHeight || canvas.height);

  const instance = {
    scene,
    camera,
    // Compiles every program before the first frame, in parallel where the browser can
    // (KHR_parallel_shader_compile), so the overlay never opens on a stalled frame.
    //
    // three builds one program per material and output (screen or render target), and frees a
    // program's shaders only once it has been used. So each material is compiled with the
    // target it is really drawn to, and passes that never draw (copy with one bloom level)
    // are not compiled at all.
    async warmUp() {
      if (typeof renderer.compileAsync !== 'function') return;
      const compileFor = async (target, sceneToCompile, cam) => {
        renderer.setRenderTarget(target);
        await renderer.compileAsync(sceneToCompile, cam);
      };
      await compileFor(post ? post.scene : null, scene, camera);
      if (post) {
        const passes = [[post.bright, post.levels[0].a], [post.blur, post.levels[0].a]];
        if (post.levels.length > 1) passes.push([post.copy, post.levels[1].a]);
        passes.push([post.composite, null]);
        for (const [material, target] of passes) {
          post.quad.material = material;
          await compileFor(target, post.quadScene, post.quadCam);
        }
      }
      renderer.setRenderTarget(null);
    },
    start() {
      if (running || disposed) return;
      running = true;
      runBase = elapsed;
      runStart = clock.now();
      raf = clock.requestFrame(tick);
    },
    stop() {
      running = false;
      if (raf !== null) clock.cancelFrame(raf);
      raf = null;
    },
    resize,
    // Renders one frame at a given saver time, for thumbnails and the eval harness.
    renderAt(seconds) {
      if (disposed) return;
      elapsed = Math.max(0, Number(seconds) || 0);
      draw();
    },
    time: () => elapsed,
    galaxyTime,
    stats: () => ({ ...lastStats, stars: Q.stars, quality: qualityName }),
    dispose() {
      if (disposed) return;
      instance.stop();
      disposed = true;
      geometries.forEach(g => g.dispose());
      materials.forEach(m => m.dispose());
      targets.forEach(t => t.dispose());
      scene.clear();
      if (post) post.quadScene.clear();
      renderer.setRenderTarget(null);
      renderer.dispose();
    },
  };
  return instance;
}

async function create(canvas, ctx) {
  const instance = build(canvas, ctx);
  try {
    await instance.warmUp();
  } catch (err) {
    instance.dispose();
    throw err;
  }
  return instance;
}

export default { id: 'galaxy', create };
