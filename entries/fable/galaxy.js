// Galaxy: a seeded spiral galaxy for Lull.
//
// How it fits together
//  - A "galaxy map" (old starlight, young starlight, nebula emission, dust depth) is baked once on the GPU
//    from the seed's arm count, twist, warp and bulge. Everything else reads it.
//  - Stars are one Points draw. Each star stores (radius, phase, height); the vertex shader turns the phase
//    into an angle with a mapping that bunches stars on the arms. Phase advances faster near the centre
//    (differential rotation), yet the arm pattern itself never winds up.
//  - Stacked glow planes sample the map: emission is added, dust is laid over what is behind it.
//  - Nebulae and the bulge are camera-facing quads, so nothing depends on the GL point-size limit.
//  - The scene renders to a half-float target, then bloom (medium, high) and a tone-mapped composite.
// Every frame is a pure function of scene time, so renderAt(seconds) and the stepped clock agree.

const TAU = Math.PI * 2;
const R_MAX = 10; // disk radius, world units
const MAP_R = 11.5; // half-size of the baked map
const MAX_SITES = 24;
const FOV = 45;

const TIERS = {
  low: { stars: 110000, back: 5000, map: 512, layers: 1, bloom: 0, knots: 60, puffs: 6 },
  medium: { stars: 280000, back: 11000, map: 1024, layers: 3, bloom: 4, knots: 110, puffs: 9 },
  high: { stars: 460000, back: 18000, map: 1024, layers: 5, bloom: 5, knots: 150, puffs: 12 },
};

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A named random stream, so adding draws to one part of the scene never shifts another.
function stream(seed, name) {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < name.length; i++) {
    h = Math.imul(h ^ name.charCodeAt(i), 0x85ebca6b);
    h ^= h >>> 13;
  }
  h = Math.imul(h ^ (h >>> 16), 0xc2b2ae35);
  return mulberry32((h ^ (h >>> 15)) >>> 0);
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const ease = (x) => {
  x = clamp01(x);
  return x * x * x * (x * (x * 6 - 15) + 10);
};
const wrapPi = (a) => a - TAU * Math.round(a / TAU);

// Black-body colour for a temperature in kelvin, as linear RGB with the largest channel at 1.
function starColour(kelvin, out, o) {
  const t = kelvin / 100;
  let r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  let g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  let b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  r = Math.pow(clamp01(r / 255), 2.2);
  g = Math.pow(clamp01(g / 255), 2.2);
  b = Math.pow(clamp01(b / 255), 2.2);
  // A little extra saturation so hot and cool stars stay readable at one or two pixels.
  const l = 0.3 * r + 0.55 * g + 0.15 * b;
  r = Math.max(0, l + (r - l) * 1.3);
  g = Math.max(0, l + (g - l) * 1.3);
  b = Math.max(0, l + (b - l) * 1.3);
  const m = Math.max(r, g, b, 1e-4);
  out[o] = Math.round((r / m) * 255);
  out[o + 1] = Math.round((g / m) * 255);
  out[o + 2] = Math.round((b / m) * 255);
}

// ---------------------------------------------------------------- shaders

const NOISE = /* glsl */ `
float hash21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(hash21(i), hash21(i+vec2(1.,0.)), f.x), mix(hash21(i+vec2(0.,1.)), hash21(i+vec2(1.,1.)), f.x), f.y); }
float fbm(vec2 p){ float a = .5, s = 0.; for(int i=0;i<5;i++){ s += a*vnoise(p); p = p*2.03+vec2(17.1,9.2); a *= .5; } return s/.97; }
`;

const ARM = /* glsl */ `
uniform float uArms, uTwist, uR0, uChir, uRb;
uniform vec4 uWarpA; uniform vec2 uWarpB;
float warp(float lr){ return uWarpA.x*sin(uWarpA.y*lr+uWarpA.z) + uWarpA.w*sin(uWarpB.x*lr+uWarpB.y); }
`;

const FS_VERT = /* glsl */ `
varying vec2 vUv;
void main(){ vUv = position.xy*.5+.5; gl_Position = vec4(position.xy, 0., 1.); }
`;

const BAKE_FRAG = /* glsl */ `
precision highp float;
${ARM}
uniform float uH, uRmax, uMapR;
uniform vec2 uOff;
uniform vec4 uSites[${MAX_SITES}];
varying vec2 vUv;
${NOISE}
void main(){
  vec2 p = (vUv-.5)*2.*uMapR;
  float r = length(p);
  float lr = log(max(r, .02)/uR0);
  float th = uChir*atan(p.y, p.x);
  float ua = th - uTwist*lr;
  float psi = uArms*ua + warp(lr);
  // "Unwound" coordinates: noise that is even here comes out sheared along the arms.
  vec2 q = r*vec2(cos(ua), sin(ua));
  float ub = th - .45*uTwist*lr;
  vec2 q2 = r*vec2(cos(ub), sin(ub));
  float armMask = smoothstep(.6*uRb, 1.9*uRb, r);
  // A ragged, soft rim instead of a clean circle.
  float re = r*(1.+.22*(fbm(p*.33+uOff*2.3)-.5));
  float edge = 1.-smoothstep(.56*uRmax, uRmax, re);
  float nw = fbm(q*.55+uOff*1.7)-.5;
  float cs = cos(psi+1.5*nw);
  float armS = pow(.5+.5*cs, 3.);
  float armB = pow(.5+.5*cs, 1.3);
  float disk = exp(-r/uH)*edge;
  float mottle = .7+.6*fbm(p*.7+uOff*3.1);
  float old = disk*(.28+.95*armB*armMask+.3*(1.-armMask))*mottle;
  float clump = smoothstep(.3, .75, fbm(q2*1.9+uOff*5.3));
  float young = exp(-r/(uH*1.4))*edge*armMask*armS*(.25+1.6*clump);
  float lane = pow(.5+.5*cos(psi+1.5*nw+.95), 2.5);
  float rid = pow(1.-abs(2.*fbm(q2*1.5+uOff*7.7)-1.), 2.5);
  float rid2 = pow(1.-abs(2.*fbm(q2*3.1+uOff*11.3)-1.), 4.);
  float dustMask = smoothstep(.45*uRb, 1.5*uRb, r)*(1.-smoothstep(.6*uRmax, .92*uRmax, r));
  float dust = dustMask*(lane*(.45+1.1*rid)+.4*rid2*(.25+armB));
  float neb = 0.;
  for(int i=0;i<${MAX_SITES};i++){ vec4 s = uSites[i]; vec2 d = p-s.xy; neb += s.w*exp(-dot(d,d)/(s.z*s.z*.45)); }
  neb *= .45+1.2*fbm(p*2.6+uOff*13.);
  neb += .4*smoothstep(.7, .86, vnoise(q2*3.6+uOff*17.))*armS*armMask*edge;
  gl_FragColor = vec4(sqrt(clamp(vec3(old, young, neb), 0., 1.)), clamp(dust, 0., 1.));
}
`;

const PLANE_VERT = /* glsl */ `
varying vec2 vP;
void main(){ vP = position.xz; gl_Position = projectionMatrix*modelViewMatrix*vec4(position, 1.); }
`;

const PLANE_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uMap;
uniform float uMapR, uEm, uDustW, uDust, uShift;
uniform vec3 uWarm, uBlue, uNeb;
varying vec2 vP;
float hash21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(hash21(i), hash21(i+vec2(1.,0.)), f.x), mix(hash21(i+vec2(0.,1.)), hash21(i+vec2(1.,1.)), f.x), f.y); }
float detail(vec2 p){ return (vnoise(p)*.5+vnoise(p*2.1+7.3)*.3+vnoise(p*4.3+3.1)*.2); }
void main(){
  vec4 m = texture2D(uMap, vP/(2.*uMapR)+.5);
  // Fine grain the baked map cannot hold, so close passes stay crisp.
  float g1 = detail(vP*3.7+uShift);
  float g2 = detail(vP*6.1-uShift);
  vec3 e = uWarm*m.r*m.r*(.85+.3*g1) + uBlue*m.g*m.g*(.55+.9*g2) + uNeb*m.b*m.b*(.5+1.*g1);
  float tau = m.a*uDust*(.55+.9*g2);
  vec3 self = exp(-tau*vec3(.75, .95, 1.2));
  gl_FragColor = vec4(e*uEm*self, 1.-exp(-tau*uDustW));
}
`;

const STAR_VERT = /* glsl */ `
${ARM}
uniform float uTime, uV0, uRc, uOmP, uPx, uMinPx, uMaxPx, uGain, uMapR, uDust;
uniform sampler2D uMap;
attribute vec4 aCol;
attribute vec4 aMisc;
varying vec3 vCol;
void main(){
  float r = position.x;
  float dw = (uV0/sqrt(r*r+uRc*uRc)-uOmP)*aMisc.w;
  float phi = position.y - dw*uTime;
  float k = aMisc.x*smoothstep(.5*uRb, 2.*uRb, r);
  float th = phi-(k/uArms)*sin(uArms*phi);
  float lr = log(max(r, .02)/uR0);
  float ang = uChir*(th+uTwist*lr-warp(lr)/uArms);
  vec3 p = vec3(r*cos(ang), position.z, r*sin(ang));
  vec4 mv = modelViewMatrix*vec4(p, 1.);
  float dist = max(-mv.z, 1e-3);
  vec4 m = texture2D(uMap, p.xz/(2.*uMapR)+.5);
  float lum = aCol.a*aCol.a*aCol.a;
  float px = (.01+.036*aMisc.y)*uPx/dist;
  float sz = clamp(px, uMinPx, uMaxPx*(.4+.6*aMisc.y));
  float flux = pow(min(1., px/sz), 1.4);
  // Stars deep in the disk dim behind the dust; young ones follow the clumps of their arm.
  float seen = exp(-m.a*uDust*1.6*aMisc.z);
  float young = mix(1., .45+1.5*m.g, aMisc.x*aMisc.w);
  float near = smoothstep(.12, .8, dist);
  vCol = aCol.rgb*(uGain*(.018+lum)*flux*seen*young*near);
  gl_PointSize = sz;
  gl_Position = projectionMatrix*mv;
}
`;

const BACK_VERT = /* glsl */ `
uniform float uScale, uGain;
attribute vec4 aCol;
varying vec3 vCol;
void main(){
  float s = aCol.a;
  float px = (1.1+2.4*s*s)*uScale;
  float sz = max(px, 1.4);
  vCol = aCol.rgb*(uGain*(.1+1.5*s*s*s)*(px*px)/(sz*sz));
  gl_PointSize = sz;
  gl_Position = projectionMatrix*modelViewMatrix*vec4(position, 1.);
}
`;

const POINT_FRAG = /* glsl */ `
precision highp float;
varying vec3 vCol;
void main(){
  vec2 c = gl_PointCoord-.5;
  float a = max(0., exp(-dot(c, c)*14.)-.03);
  gl_FragColor = vec4(vCol*a, 1.);
}
`;

const PUFF_VERT = /* glsl */ `
attribute vec3 iPos;
attribute vec4 iParam;
attribute vec3 iCol;
varying vec2 vUv;
varying vec4 vCol;
varying float vSeed;
void main(){
  vec4 mv = modelViewMatrix*vec4(iPos, 1.);
  float dist = max(-mv.z, 1e-3);
  mv.xy += position.xy*iParam.x;
  vUv = position.xy;
  vSeed = iParam.y;
  vCol = vec4(iCol*iParam.z*smoothstep(.6, 3.4, dist), iParam.w);
  gl_Position = projectionMatrix*mv;
}
`;

const PUFF_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
varying vec4 vCol;
varying float vSeed;
${NOISE}
void main(){
  float d = length(vUv);
  float rim = 1.-smoothstep(.7, 1., d);
  float n = .5*vnoise(vUv*2.1+vSeed)+.3*vnoise(vUv*4.6-vSeed*1.7)+.2*vnoise(vUv*9.7+vSeed*.6);
  float cloud = exp(-d*d*3.4)*smoothstep(.22, .8, n)*1.7;
  float ball = exp(-d*7.5)*1.5+exp(-d*d*10.)*.22;
  gl_FragColor = vec4(vCol.rgb*mix(cloud, ball, vCol.a)*rim, 1.);
}
`;

const DOWN_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tA;
uniform vec2 uTexel;
uniform float uClamp;
varying vec2 vUv;
void main(){
  vec3 c = min(texture2D(tA, vUv).rgb, uClamp)*4.;
  c += min(texture2D(tA, vUv+uTexel).rgb, uClamp);
  c += min(texture2D(tA, vUv-uTexel).rgb, uClamp);
  c += min(texture2D(tA, vUv+uTexel*vec2(1., -1.)).rgb, uClamp);
  c += min(texture2D(tA, vUv+uTexel*vec2(-1., 1.)).rgb, uClamp);
  gl_FragColor = vec4(c*.125, 1.);
}
`;

const UP_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tA, tB;
uniform vec2 uTexel;
uniform float uMix;
varying vec2 vUv;
void main(){
  vec3 s = texture2D(tA, vUv+uTexel*vec2(2., 0.)).rgb + texture2D(tA, vUv-uTexel*vec2(2., 0.)).rgb
         + texture2D(tA, vUv+uTexel*vec2(0., 2.)).rgb + texture2D(tA, vUv-uTexel*vec2(0., 2.)).rgb;
  s += 2.*(texture2D(tA, vUv+uTexel).rgb + texture2D(tA, vUv-uTexel).rgb
         + texture2D(tA, vUv+uTexel*vec2(1., -1.)).rgb + texture2D(tA, vUv+uTexel*vec2(-1., 1.)).rgb);
  gl_FragColor = vec4(texture2D(tB, vUv).rgb+s*(uMix/12.), 1.);
}
`;

const FINAL_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tA, tB;
uniform float uBloom, uExposure;
varying vec2 vUv;
float hash21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
void main(){
  vec3 c = texture2D(tA, vUv).rgb + uBloom*texture2D(tB, vUv).rgb;
  vec2 d = vUv-.5;
  c *= uExposure*(1.-.55*dot(d, d));
  c += vec3(.0016, .0022, .0042);
  // Roll off by the brightest channel as well as per channel, so the bright core keeps its colour.
  float peak = max(c.r, max(c.g, c.b));
  c = mix(1.-exp(-c), c*((1.-exp(-peak))/max(peak, 1e-5)), .6);
  c = pow(c, vec3(1./2.2));
  c = mix(c, c*c*(3.-2.*c), .45);
  c += (hash21(gl_FragCoord.xy)-.5)/255.;
  gl_FragColor = vec4(c, 1.);
}
`;

// ---------------------------------------------------------------- scene data

function galaxyShape(seed) {
  const r = stream(seed, 'shape');
  const arms = [2, 2, 3, 3, 4, 5][Math.floor(r() * 6)];
  const pitch = (13 + r() * 11 + (arms - 2) * 1.5) * (Math.PI / 180);
  return {
    arms,
    twist: 1 / Math.tan(pitch),
    chir: r() < 0.5 ? -1 : 1,
    rb: 0.85 + r() * 0.9,
    h: 2.9 + r() * 0.9,
    r0: 1.5,
    warpA: [0.25 + r() * 0.45, 1.6 + r() * 2.2, r() * TAU, 0.12 + r() * 0.3],
    warpB: [3.6 + r() * 2.6, r() * TAU],
    off: [r() * 40, r() * 40],
    elev: (30 + r() * 22) * (Math.PI / 180),
    az0: r() * TAU,
    roll: (r() - 0.5) * 0.5,
    armPhase: r() * TAU,
    hue: r(),
  };
}

function build(THREE, seed, tier) {
  const S = galaxyShape(seed);
  const warp = (lr) => S.warpA[0] * Math.sin(S.warpA[1] * lr + S.warpA[2]) + S.warpA[3] * Math.sin(S.warpB[0] * lr + S.warpB[1]);
  // Canonical angle of arm j's ridge at radius r, and its world position.
  const ridge = (r, j) => {
    const lr = Math.log(r / S.r0);
    return S.twist * lr - warp(lr) / S.arms + (TAU * j) / S.arms;
  };
  const world = (r, ang, y) => [r * Math.cos(S.chir * ang), y, r * Math.sin(S.chir * ang)];
  const gauss = (rnd) => Math.sqrt(-2 * Math.log(1 - rnd() * 0.999999)) * Math.cos(TAU * rnd());

  // Nebula complexes, placed on arm ridges. The bake, the puffs, the clusters and the flights share them.
  const rs = stream(seed, 'sites');
  const nSites = Math.min(MAX_SITES, 9 + Math.floor(rs() * 6) + S.arms);
  const sites = [];
  for (let i = 0; i < nSites; i++) {
    const r = 2.6 + ((i + rs()) / nSites) * 5.4;
    const j = Math.floor(rs() * S.arms);
    const ang = ridge(r, j) + (rs() - 0.5) * 0.12;
    const size = 0.42 + rs() * 0.5;
    const pos = world(r, ang, 0);
    sites.push({ r, ang, size, pos, az: Math.atan2(pos[2], pos[0]), power: 0.55 + rs() * 0.45 });
  }

  // Stars: position = (radius, phase, height); aCol = colour and brightness; aMisc = arm pull, size, depth, drift.
  const n = tier.stars;
  const pos = new Float32Array(n * 3);
  const col = new Uint8Array(n * 4);
  const misc = new Uint8Array(n * 4);
  const rn = stream(seed, 'stars');
  const nCluster = Math.floor(n * 0.035);
  const nBulge = Math.floor(n * 0.17);
  const nOld = Math.floor(n * 0.22);
  for (let i = 0; i < n; i++) {
    const o3 = i * 3;
    const o4 = i * 4;
    let r, phase, y, kelvin, pull, lum, depth, drift = 1;
    if (i < nCluster) {
      // Young clusters lit inside the nebula complexes; they stay with their nebula.
      const s = sites[Math.floor(rn() * sites.length)];
      const x = s.pos[0] + gauss(rn) * s.size * 0.5;
      const z = s.pos[2] + gauss(rn) * s.size * 0.5;
      r = Math.max(0.3, Math.hypot(x, z));
      const lr = Math.log(r / S.r0);
      phase = S.chir * Math.atan2(z, x) - S.twist * lr + warp(lr) / S.arms;
      y = gauss(rn) * 0.07;
      kelvin = 9000 + Math.pow(rn(), 2) * 24000;
      pull = 0;
      drift = 0;
      lum = 0.25 + Math.pow(rn(), 3) * 0.75;
      depth = rn() * 0.4;
    } else if (i < nCluster + nBulge) {
      const u = Math.sqrt(rn() * 0.58);
      const rr = (0.42 * S.rb * u) / (1 - u);
      const cy = rn() * 2 - 1;
      r = rr * Math.sqrt(1 - cy * cy);
      y = rr * cy * 0.62;
      phase = rn() * TAU;
      kelvin = 3000 + rn() * 2400;
      pull = 0;
      lum = Math.pow(rn(), 6) * 0.55;
      depth = rn() * 0.5;
    } else if (i < nCluster + nBulge + nOld) {
      do r = -S.h * Math.log((1 - rn()) * (1 - rn())); while (r > 7 + 2.4 * rn());
      phase = rn() * TAU;
      y = gauss(rn) * 0.17;
      kelvin = 3300 + Math.pow(rn(), 1.4) * 3400;
      pull = 0.3 + rn() * 0.35;
      lum = Math.pow(rn(), 7);
      depth = rn();
    } else {
      do r = -S.h * 1.15 * Math.log((1 - rn()) * (1 - rn())); while (r > 7.2 + 2.3 * rn() || r < 0.7 * S.rb);
      phase = rn() * TAU;
      y = gauss(rn) * 0.065;
      const c = rn();
      if (c < 0.03) kelvin = 3300 + rn() * 600; // red supergiants
      else if (c < 0.55) kelvin = 5800 + rn() * 3200;
      else if (c < 0.88) kelvin = 9000 + rn() * 7000;
      else kelvin = 16000 + rn() * 20000;
      pull = 0.8 + rn() * 0.14;
      lum = Math.pow(rn(), 5) * (c < 0.03 || c > 0.88 ? 1 : 0.8);
      depth = rn() * 0.9;
    }
    pos[o3] = r;
    pos[o3 + 1] = phase;
    pos[o3 + 2] = y;
    starColour(kelvin, col, o4);
    col[o4 + 3] = Math.round(Math.cbrt(clamp01(lum)) * 255);
    misc[o4] = Math.round(pull * 255);
    misc[o4 + 1] = Math.round(clamp01(lum * 0.8 + rn() * 0.2) * 255);
    misc[o4 + 2] = Math.round(depth * 255);
    misc[o4 + 3] = drift * 255;
  }
  const stars = new THREE.BufferGeometry();
  stars.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  stars.setAttribute('aCol', new THREE.BufferAttribute(col, 4, true));
  stars.setAttribute('aMisc', new THREE.BufferAttribute(misc, 4, true));

  // Background field in a deep shell, so a moving camera shifts near stars against far ones.
  const nb = tier.back;
  const bpos = new Float32Array(nb * 3);
  const bcol = new Uint8Array(nb * 4);
  const rb = stream(seed, 'back');
  for (let i = 0; i < nb; i++) {
    const cy = rb() * 2 - 1;
    const a = rb() * TAU;
    const d = 70 + Math.pow(rb(), 1.6) * 520;
    const s = Math.sqrt(1 - cy * cy);
    bpos[i * 3] = d * s * Math.cos(a);
    bpos[i * 3 + 1] = d * cy;
    bpos[i * 3 + 2] = d * s * Math.sin(a);
    starColour(3200 + Math.pow(rb(), 1.7) * 17000, bcol, i * 4);
    bcol[i * 4 + 3] = Math.round(Math.pow(rb(), 4) * 255);
  }
  const back = new THREE.BufferGeometry();
  back.setAttribute('position', new THREE.BufferAttribute(bpos, 3));
  back.setAttribute('aCol', new THREE.BufferAttribute(bcol, 4, true));

  // Nebula puffs: clouds around each complex plus small knots strung along the arms.
  const rp = stream(seed, 'puffs');
  const puffs = [];
  const pink = [1.0, 0.24 + S.hue * 0.1, 0.4 + S.hue * 0.14];
  const tints = [pink, [0.95, 0.3, 0.62], [0.25, 0.62, 0.95], [0.3, 0.9, 0.78]];
  const tint = () => {
    const c = rp();
    return tints[c < 0.6 ? 0 : c < 0.78 ? 1 : c < 0.92 ? 2 : 3];
  };
  for (const s of sites) {
    for (let k = 0; k < tier.puffs; k++) {
      const core = k === 0;
      const t = core ? [1.0, 0.62, 0.7] : tint();
      puffs.push({
        p: [s.pos[0] + (core ? 0 : gauss(rp) * s.size * 0.55), gauss(rp) * 0.07, s.pos[2] + (core ? 0 : gauss(rp) * s.size * 0.55)],
        size: core ? s.size * 0.5 : s.size * (0.55 + rp() * 0.8),
        seed: rp() * 60,
        gain: (core ? 0.12 : 0.03 + rp() * 0.04) * s.power,
        col: t,
      });
    }
  }
  for (let k = 0; k < tier.knots; k++) {
    const r = Math.max(S.rb * 1.5, 2 + rp() * 6.6);
    const ang = ridge(r, Math.floor(rp() * S.arms)) + gauss(rp) * 0.045;
    const p = world(r, ang, gauss(rp) * 0.05);
    puffs.push({ p, size: 0.14 + rp() * 0.26, seed: rp() * 60, gain: 0.04 + rp() * 0.07, col: rp() < 0.75 ? pink : tint() });
  }
  const quad = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0]);
  const puffGeo = (list, ball) => {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(quad, 3));
    const iPos = new Float32Array(list.length * 3);
    const iParam = new Float32Array(list.length * 4);
    const iCol = new Float32Array(list.length * 3);
    list.forEach((q, i) => {
      iPos.set(q.p, i * 3);
      iParam.set([q.size, q.seed, q.gain, ball], i * 4);
      iCol.set(q.col, i * 3);
    });
    g.setAttribute('iPos', new THREE.InstancedBufferAttribute(iPos, 3));
    g.setAttribute('iParam', new THREE.InstancedBufferAttribute(iParam, 4));
    g.setAttribute('iCol', new THREE.InstancedBufferAttribute(iCol, 3));
    g.instanceCount = list.length;
    return g;
  };
  const bulge = [
    { p: [0, 0, 0], size: S.rb * 3.4, seed: 0, gain: 0.55, col: [1.0, 0.8, 0.56] },
    { p: [0, 0, 0], size: S.rb * 1.3, seed: 0, gain: 0.8, col: [1.0, 0.9, 0.74] },
  ];

  const targets = sites.filter((s) => s.r > 3.8 && s.r < 7.6);
  return { S, sites, targets: targets.length ? targets : sites, stars, back, puffs: puffGeo(puffs, 0), puffCount: puffs.length, bulge: puffGeo(bulge, 1) };
}

// ---------------------------------------------------------------- saver

async function create(canvas, ctx) {
  const { THREE } = ctx;
  const tier = TIERS[ctx.quality] ?? TIERS.medium;
  const calm = !!ctx.reducedMotion;
  const seed = ctx.seed >>> 0;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(ctx.pixelRatio);
  renderer.setClearColor(0x000000, 1);
  renderer.sortObjects = true;

  const data = build(THREE, seed, tier);
  const S = data.S;
  const disposables = [data.stars, data.back, data.puffs, data.bulge];
  const keep = (x) => {
    disposables.push(x);
    return x;
  };

  const armUniforms = () => ({
    uArms: { value: S.arms }, uTwist: { value: S.twist }, uR0: { value: S.r0 }, uChir: { value: S.chir }, uRb: { value: S.rb },
    uWarpA: { value: new THREE.Vector4(...S.warpA) }, uWarpB: { value: new THREE.Vector2(...S.warpB) },
  });

  // Full-screen passes share one triangle.
  const tri = keep(new THREE.BufferGeometry());
  tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const postCam = new THREE.Camera();
  const postScene = new THREE.Scene();
  const postMesh = new THREE.Mesh(tri, null);
  postMesh.frustumCulled = false;
  postScene.add(postMesh);
  const pass = (frag, uniforms) => keep(new THREE.ShaderMaterial({ vertexShader: FS_VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false }));
  const runPass = (mat, target) => {
    postMesh.material = mat;
    renderer.setRenderTarget(target);
    renderer.render(postScene, postCam);
  };

  // Bake the galaxy map.
  const mapRT = keep(new THREE.WebGLRenderTarget(tier.map, tier.map, {
    type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
  }));
  {
    const siteU = [];
    for (let i = 0; i < MAX_SITES; i++) {
      const s = data.sites[i];
      siteU.push(s ? new THREE.Vector4(s.pos[0], s.pos[2], s.size, s.power) : new THREE.Vector4(0, 0, 1, 0));
    }
    const bake = new THREE.ShaderMaterial({
      vertexShader: FS_VERT, fragmentShader: BAKE_FRAG, depthTest: false, depthWrite: false,
      uniforms: { ...armUniforms(), uH: { value: S.h }, uRmax: { value: R_MAX }, uMapR: { value: MAP_R }, uOff: { value: new THREE.Vector2(...S.off) }, uSites: { value: siteU } },
    });
    runPass(bake, mapRT);
    renderer.setRenderTarget(null);
    postMesh.material = null;
    bake.dispose();
  }

  // Main scene. Nothing uses depth; renderOrder fixes the layering.
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 16 / 9, 0.05, 2000);
  const layer = { transparent: true, depthTest: false, depthWrite: false };
  const add = (obj, order) => {
    obj.frustumCulled = false;
    obj.renderOrder = order;
    scene.add(obj);
    return obj;
  };

  const backMat = keep(new THREE.ShaderMaterial({
    ...layer, vertexShader: BACK_VERT, fragmentShader: POINT_FRAG, blending: THREE.AdditiveBlending,
    uniforms: { uScale: { value: 1 }, uGain: { value: 0.75 } },
  }));
  add(new THREE.Points(data.back, backMat), 0);

  const puffMat = keep(new THREE.ShaderMaterial({ ...layer, vertexShader: PUFF_VERT, fragmentShader: PUFF_FRAG, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
  add(new THREE.Mesh(data.bulge, puffMat), 1);

  const planeGeo = keep(new THREE.BufferGeometry());
  planeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, -1, 1, 0, 1, -1, 0, 1].map((v) => v * MAP_R)), 3));
  const L = tier.layers;
  let wSum = 0;
  const weights = [];
  for (let i = 0; i < L; i++) {
    const u = L === 1 ? 0 : (i / (L - 1)) * 2 - 1;
    weights.push(Math.exp(-u * u * 1.4));
    wSum += weights[i];
  }
  for (let i = 0; i < L; i++) {
    const u = L === 1 ? 0 : (i / (L - 1)) * 2 - 1;
    const mat = keep(new THREE.ShaderMaterial({
      ...layer, vertexShader: PLANE_VERT, fragmentShader: PLANE_FRAG, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: {
        uMap: { value: mapRT.texture }, uMapR: { value: MAP_R }, uEm: { value: weights[i] / wSum }, uDustW: { value: weights[i] / wSum },
        uDust: { value: 4.6 }, uShift: { value: i * 5.37 }, uWarm: { value: new THREE.Vector3(1.0, 0.78, 0.56).multiplyScalar(0.5) },
        uBlue: { value: new THREE.Vector3(0.3, 0.52, 1.0).multiplyScalar(1.7) }, uNeb: { value: new THREE.Vector3(1.0, 0.26, 0.42).multiplyScalar(0.8) },
      },
    }));
    const mesh = add(new THREE.Mesh(planeGeo, mat), 2 + i);
    mesh.position.y = u * 0.13;
  }

  const starMat = keep(new THREE.ShaderMaterial({
    ...layer, vertexShader: STAR_VERT, fragmentShader: POINT_FRAG, blending: THREE.AdditiveBlending,
    uniforms: {
      ...armUniforms(), uTime: { value: 0 }, uV0: { value: 0.09 }, uRc: { value: 1 }, uOmP: { value: 0.0127 }, uPx: { value: 1 },
      uMinPx: { value: 1.5 }, uMaxPx: { value: 6 }, uGain: { value: 1.6 * Math.pow(280000 / tier.stars, 0.6) }, uMapR: { value: MAP_R }, uDust: { value: 4.6 }, uMap: { value: mapRT.texture },
    },
  }));
  add(new THREE.Points(data.stars, starMat), 10);
  add(new THREE.Mesh(data.puffs, puffMat), 11);

  // Post: half-float scene target, a small bloom pyramid, then the tone-mapped composite.
  const hdr = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
  const rt = () => keep(new THREE.WebGLRenderTarget(4, 4, {
    type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
  }));
  const sceneRT = rt();
  const down = [];
  const up = [];
  for (let i = 0; i < tier.bloom; i++) {
    down.push(rt());
    if (i < tier.bloom - 1) up.push(rt());
  }
  const downMat = pass(DOWN_FRAG, { tA: { value: null }, uTexel: { value: new THREE.Vector2() }, uClamp: { value: 6 } });
  const upMat = pass(UP_FRAG, { tA: { value: null }, tB: { value: null }, uTexel: { value: new THREE.Vector2() }, uMix: { value: 0.9 } });
  const finalMat = pass(FINAL_FRAG, { tA: { value: sceneRT.texture }, tB: { value: sceneRT.texture }, uBloom: { value: tier.bloom ? 0.2 : 0 }, uExposure: { value: tier.bloom ? 1.0 : 1.2 } });

  let bufW = 4;
  let bufH = 4;
  let wideDist = 22;
  const size = new THREE.Vector2();
  function resize(w, h) {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    renderer.setSize(w, h, false);
    renderer.getDrawingBufferSize(size);
    bufW = Math.max(1, size.x);
    bufH = Math.max(1, size.y);
    sceneRT.setSize(bufW, bufH);
    for (let i = 0; i < down.length; i++) {
      const dw = Math.max(1, bufW >> (i + 1));
      const dh = Math.max(1, bufH >> (i + 1));
      down[i].setSize(dw, dh);
      if (up[i]) up[i].setSize(dw, dh);
    }
    const aspect = w / h;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    const half = Math.tan((FOV * Math.PI) / 360);
    // Far enough to hold the tilted disk: its height on wide screens, most of its width on tall ones.
    wideDist = Math.max((R_MAX * 0.88 * Math.sin(S.elev) + 1.5) / (half * 0.9), (R_MAX * 0.76) / (half * aspect * 0.92), 15);
    starMat.uniforms.uPx.value = bufH / (2 * half);
    starMat.uniforms.uMinPx.value = Math.max(1.5, bufH / 620);
    starMat.uniforms.uMaxPx.value = Math.max(3.2, bufH * 0.0052);
    backMat.uniforms.uScale.value = bufH / 810;
  }

  // Camera: a slow orbit, with a flight toward one nebula complex per cycle.
  const CYCLE = 84;
  const OM_CAM = 0.0125;
  const speed = calm ? 0.02 : 1;
  const pivot = new THREE.Vector3();
  const pickCache = new Map();
  function pick(idx, azStart) {
    if (pickCache.has(idx)) return pickCache.get(idx);
    const rnd = stream(seed, 'flight' + idx);
    let best = null;
    let bestScore = Infinity;
    for (const s of data.targets) {
      const score = Math.abs(wrapPi(s.az - azStart)) + rnd() * 0.7;
      if (score < bestScore) {
        bestScore = score;
        best = s;
      }
    }
    if (pickCache.size > 64) pickCache.clear();
    pickCache.set(idx, best);
    return best;
  }
  function placeCamera(t) {
    const ts = t * speed;
    const azWide = S.az0 + S.chir * OM_CAM * ts;
    const elWide = S.elev + 0.045 * Math.sin(ts * 0.019 + S.armPhase);
    let w = 0;
    let swing = 0;
    let site = null;
    if (!calm) {
      const idx = Math.floor(t / CYCLE);
      const tc = t - idx * CYCLE;
      w = ease((tc - 2) / 17) * (1 - ease((tc - 36) / 19));
      if (w > 0) {
        const azStart = S.az0 + S.chir * OM_CAM * idx * CYCLE;
        site = pick(idx, azStart);
        swing = wrapPi(site.az - azStart) + S.chir * (0.007 * (tc - 19) - OM_CAM * tc);
      }
    }
    const az = azWide + w * swing;
    const el = elWide + w * (0.58 - elWide);
    let dist = wideDist;
    // The near side of a tilted disk looks larger, so the wide shot aims a little toward the camera.
    const lead = 1.1 * (1 - w);
    pivot.set(lead * Math.cos(az), 0, lead * Math.sin(az));
    if (site) {
      const near = 0.3 * site.r + 3.3;
      dist = Math.exp(Math.log(wideDist) + w * (Math.log(near) - Math.log(wideDist)));
      pivot.x += site.pos[0] * 0.72 * w;
      pivot.z += site.pos[2] * 0.72 * w;
    }
    const ce = Math.cos(el);
    camera.position.set(pivot.x + dist * ce * Math.cos(az), dist * Math.sin(el), pivot.z + dist * ce * Math.sin(az));
    camera.up.set(0, 1, 0);
    camera.lookAt(pivot);
    camera.rotateZ(S.roll * (1 - w));
    camera.updateMatrixWorld();
  }

  function draw(t) {
    starMat.uniforms.uTime.value = t * speed;
    placeCamera(t);
    renderer.setRenderTarget(sceneRT);
    renderer.render(scene, camera);
    let bloomTex = sceneRT.texture;
    if (down.length) {
      let src = sceneRT;
      for (let i = 0; i < down.length; i++) {
        downMat.uniforms.tA.value = src.texture;
        downMat.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
        downMat.uniforms.uClamp.value = i === 0 ? 6 : 1e4;
        runPass(downMat, down[i]);
        src = down[i];
      }
      for (let i = up.length - 1; i >= 0; i--) {
        upMat.uniforms.tA.value = src.texture;
        upMat.uniforms.tB.value = down[i].texture;
        upMat.uniforms.uTexel.value.set(0.5 / src.width, 0.5 / src.height);
        runPass(upMat, up[i]);
        src = up[i];
      }
      bloomTex = src.texture;
    }
    finalMat.uniforms.tB.value = bloomTex;
    runPass(finalMat, null);
  }

  resize(canvas.clientWidth || 960, canvas.clientHeight || 540);
  placeCamera(0);
  // Compile each program against the target it will draw into, so no unused variant is left behind.
  renderer.setRenderTarget(sceneRT);
  await renderer.compileAsync(scene, camera);
  for (const [m, target] of [[downMat, down[0]], [upMat, up[0]], [finalMat, null]]) {
    if (target === undefined) continue;
    postMesh.material = m;
    renderer.setRenderTarget(target);
    renderer.compile(postScene, postCam);
  }
  renderer.setRenderTarget(null);

  // Scene time: starts at 0 when created and does not run while stopped.
  let origin = ctx.clock.now();
  let stoppedAt = null;
  let handle = 0;
  let disposed = false;
  const frame = (now) => {
    handle = 0;
    if (disposed) return;
    draw(Math.max(0, now - origin) / 1000);
    handle = ctx.clock.requestFrame(frame);
  };

  return {
    start() {
      if (disposed || handle) return;
      if (stoppedAt !== null) origin += ctx.clock.now() - stoppedAt;
      stoppedAt = null;
      handle = ctx.clock.requestFrame(frame);
    },
    stop() {
      if (handle) ctx.clock.cancelFrame(handle);
      if (handle && stoppedAt === null) stoppedAt = ctx.clock.now();
      handle = 0;
    },
    resize,
    renderAt(seconds) {
      if (!disposed) draw(Math.max(0, seconds));
    },
    stats() {
      return { quality: ctx.quality, arms: S.arms, twist: +S.twist.toFixed(3), bulge: +S.rb.toFixed(3), stars: tier.stars, backgroundStars: tier.back, nebulaPuffs: data.puffCount, sites: data.sites.length, glowLayers: tier.layers, bloomLevels: tier.bloom, hdr };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (handle) ctx.clock.cancelFrame(handle);
      handle = 0;
      renderer.setRenderTarget(null);
      scene.clear();
      postScene.clear();
      for (const d of disposables) d.dispose();
      disposables.length = 0;
      pickCache.clear();
      renderer.dispose();
    },
  };
}

export default { id: 'galaxy', create };
