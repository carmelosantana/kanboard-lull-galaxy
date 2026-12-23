// Galaxy screensaver: a seeded spiral galaxy drawn as GPU point sprites.
// Everything (shape, stars, dust, glow, camera path) is a pure function of ctx.seed and ctx.clock time.

const TAU = Math.PI * 2;
const STREAM = 0.012; // extra angular speed of disc stars over the arm pattern, falls off with radius

function mulberry32(a) {
    let s = a >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function hash(seed, name) {
    let h = (seed ^ 0x9e3779b9) >>> 0;
    for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 0x01000193) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
}

function gauss(rng) {
    let u = 0;
    while (u === 0) u = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * rng());
}

// Spectral classes: colour, relative size and relative light. Roughly M → O.
const CLASSES = [
    [1.00, 0.66, 0.44, 0.62, 0.42],
    [1.00, 0.84, 0.64, 0.80, 0.66],
    [1.00, 0.96, 0.88, 0.95, 0.88],
    [0.98, 0.98, 1.00, 1.05, 1.00],
    [0.82, 0.88, 1.00, 1.20, 1.18],
    [0.67, 0.78, 1.00, 1.55, 1.42],
    [0.59, 0.70, 1.00, 1.90, 1.60],
];
const WEIGHTS = {
    arm: [0.36, 0.20, 0.11, 0.10, 0.10, 0.09, 0.04],
    field: [0.50, 0.25, 0.12, 0.06, 0.05, 0.015, 0.005],
    bulge: [0.52, 0.31, 0.14, 0.02, 0.01, 0, 0],
    halo: [0.55, 0.30, 0.13, 0.02, 0, 0, 0],
    knot: [0.22, 0.16, 0.12, 0.13, 0.14, 0.15, 0.08],
};

function pickClass(rng, table) {
    const w = table;
    let x = rng();
    for (let i = 0; i < w.length; i++) {
        x -= w[i];
        if (x < 0) return i;
    }
    return 0;
}

const TIERS = {
    low: { stars: 70000, dust: 6000, haze: 90, gas: 260, hii: 48, bg: 1200, halo: 0 },
    medium: { stars: 170000, dust: 14000, haze: 180, gas: 620, hii: 90, bg: 2600, halo: 0 },
    high: { stars: 320000, dust: 24000, haze: 280, gas: 1150, hii: 140, bg: 4200, halo: 360 },
};

const VERT = /* glsl */ `
    uniform float uTime;
    uniform float uStream;
    uniform float uPattern;
    uniform float uScale;
    uniform float uMinPx;
    uniform float uMaxPx;
    uniform float uPx;
    uniform float uDust;
    uniform float uArms;
    uniform float uTwist;
    uniform float uWidth;
    uniform float uSpin;
    uniform float uRmax;
    uniform float uSoft;
    attribute vec3 aColor;
    attribute vec2 aData;
    varying vec3 vColor;
    varying float vF;

    void main() {
        float r = position.x;
        float lr = log(max(r, 0.05));
        float w = uTime * uSpin * (uPattern + uStream / (r + 1.5));
        float ang = position.z + w;
        vec3 p = vec3(r * cos(ang), position.y, r * sin(ang));
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        float dist = max(-mv.z, 0.001);

        float s = aData.x * uScale / dist;
        float f = 1.0;
        if (s > uMaxPx) { f = uMaxPx / s; f *= f; }
        if (s < uMinPx) { f = s / uMinPx; f *= f; }
        float px = clamp(s, uMinPx, uMaxPx);

        // dark dust lane on the upstream edge of each arm; it travels with the arm pattern
        if (uDust > 0.0) {
            float spacing = 6.2831853 / uArms;
            float hsp = spacing * 0.5;
            float sig = uWidth * (1.0 + 0.12 * r);
            float ph = uSpin * (position.z + uTwist * lr) + w;
            float d = mod(ph + hsp, spacing) - hsp;
            float x = d * r + 0.5 * sig;
            float lane = exp(-pow(x / (0.19 * sig), 2.0));
            float fade = smoothstep(1.5, 2.8, r) * (1.0 - smoothstep(0.82, 0.97, r / uRmax));
            f *= 1.0 - uDust * lane * fade;
        }

        // soft layers (glow, dust) fade out as the camera reaches them
        f *= mix(1.0, smoothstep(0.35, 1.7, dist), uSoft);

        vColor = aColor;
        vF = f;
        gl_Position = projectionMatrix * mv;
        gl_PointSize = px * uPx;
    }
`;

const FRAG = /* glsl */ `
    uniform float uHard;
    uniform float uDark;
    uniform vec3 uDarkColor;
    varying vec3 vColor;
    varying float vF;

    void main() {
        vec2 q = gl_PointCoord * 2.0 - 1.0;
        float d2 = dot(q, q);
        if (d2 > 1.0) discard;
        float soft = exp(-d2 * 3.0) * (1.0 - d2);
        float hard = exp(-d2 * 16.0) + 0.16 * exp(-d2 * 3.5) * (1.0 - d2);
        float i = mix(soft, hard, uHard) * vF;
        vec3 c = mix(vColor * i, uDarkColor, uDark);
        float a = mix(1.0, i, uDark);
        gl_FragColor = vec4(c, a);
    }
`;

const SKY_VERT = /* glsl */ `
    varying vec2 vUv;
    void main() {
        vUv = position.xy;
        gl_Position = vec4(position.xy, 1.0, 1.0);
    }
`;

const SKY_FRAG = /* glsl */ `
    uniform vec3 uMid;
    uniform vec3 uEdge;
    uniform vec2 uTilt;
    varying vec2 vUv;
    void main() {
        vec2 q = vUv * vec2(1.0, 1.15) - uTilt;
        float g = smoothstep(1.25, 0.0, length(q));
        gl_FragColor = vec4(mix(uEdge, uMid, g), 1.0);
    }
`;

function makeLayer(THREE, pos, color, data, count, opts) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
    geo.setAttribute('aData', new THREE.BufferAttribute(data, 2));
    geo.setDrawRange(0, count);
    const mat = new THREE.ShaderMaterial({
        vertexShader: VERT,
        fragmentShader: FRAG,
        uniforms: Object.assign({
            uTime: { value: 0 },
            uStream: { value: 0 },
            uPattern: { value: 0 },
            uScale: { value: 500 },
            uMinPx: { value: 1 },
            uMaxPx: { value: 9 },
            uPx: { value: 1 },
            uDust: { value: 0 },
            uArms: { value: 2 },
            uTwist: { value: 0.3 },
            uWidth: { value: 0.3 },
            uSpin: { value: 1 },
            uRmax: { value: 10 },
            uSoft: { value: 0 },
            uHard: { value: 1 },
            uDark: { value: 0 },
            uDarkColor: { value: new THREE.Color(0.004, 0.005, 0.011) },
        }, opts.uniforms || {}),
        transparent: true,
        depthTest: false,
        depthWrite: false,
        blending: opts.additive === false ? THREE.NormalBlending : THREE.AdditiveBlending,
    });
    for (const k in opts.uniforms) mat.uniforms[k] = { value: opts.uniforms[k] };
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.renderOrder = opts.order;
    return pts;
}

function buildScene(THREE, ctx) {
    const seed = ctx.seed >>> 0;
    const q = TIERS[ctx.quality] || TIERS.medium;
    const R = 10;

    const shape = mulberry32(hash(seed, 'shape'));
    const armPick = shape();
    const arms = armPick < 0.55 ? 2 : armPick < 0.82 ? 3 : 4;
    const spin = shape() < 0.5 ? -1 : 1;
    // total wind of an arm, in radians, from the inner disc to the rim
    const wrap = (arms === 2 ? 2.1 + 1.1 * shape() : arms === 3 ? 1.7 + 0.7 * shape() : 1.5 + 0.6 * shape());
    const rIn = 1.3;
    const twist = wrap / Math.log(R / rIn);
    const width = 0.24 + 0.10 * shape();
    const bulge = 0.80 + 0.5 * shape();
    const pattern = 0.0035 + 0.0015 * shape();
    const rScale = 0.30 + 0.07 * shape();
    const hSign = -spin * twist;
    const spacing = TAU / arms;
    const armPhase = (r, k) => k * spacing + hSign * Math.log(Math.max(r, rIn * 0.3) / rIn);
    // young clusters strung along the arms: most hot blue stars are born in these knots
    const krng = mulberry32(hash(seed, 'knots'));
    const knots = [];
    const nKnots = 26 + Math.floor(krng() * 22);
    for (let i = 0; i < nKnots; i++) {
        const k = Math.floor(krng() * arms);
        knots.push([2.0 + (0.95 * R - 2.0) * Math.pow(krng(), 0.9), k, spin * (krng() * 2 - 1) * 0.3, 0.10 + 0.14 * krng()]);
    }

    const params = {
        uArms: arms,
        uTwist: hSign,
        uWidth: width,
        uSpin: spin,
        uRmax: R,
        uPattern: pattern,
    };

    // ---- stars -------------------------------------------------------------------------
    const srng = mulberry32(hash(seed, 'stars'));
    const n = q.stars;
    const sPos = new Float32Array(n * 3);
    const sCol = new Float32Array(n * 3);
    const sDat = new Float32Array(n * 2);
    const bright = [];
    const discR = () => -rScale * R * Math.log(1 - srng() * (1 - Math.exp(-1 / rScale)));
    const globulars = [];
    const ng = 9 + Math.floor(srng() * 9);
    for (let g = 0; g < ng; g++) {
        const a = srng() * TAU;
        const rad = R * (1.15 + 0.8 * srng());
        globulars.push([Math.cos(a) * rad, (srng() * 2 - 1) * R * (0.25 + 0.5 * srng()), Math.sin(a) * rad, 0.16 + 0.14 * srng()]);
    }
    const nGlob = Math.floor(n * 0.012 / ng);
    let gi = 0;
    for (let i = 0; i < n; i++) {
        let r, y, th, cls, table, lum = 1, sizeMul = 1;
        const isGlob = gi < ng * nGlob;
        const u = srng();
        if (isGlob) {
            const g = globulars[Math.floor(gi / nGlob)];
            const gs = g[3];
            let x = gauss(srng) * gs, yy = gauss(srng) * gs * 0.9, z = gauss(srng) * gs;
            const d2 = x * x + yy * yy + z * z;
            const rr = Math.hypot(g[0] + x, g[2] + z);
            sPos[i * 3] = rr;
            sPos[i * 3 + 1] = g[1] + yy;
            sPos[i * 3 + 2] = Math.atan2(g[2] + z, g[0] + x);
            cls = pickClass(srng, WEIGHTS.halo);
            lum = 0.9 * Math.exp(-d2 / (gs * gs) * 1.5);
            table = WEIGHTS.halo;
            sizeMul = 0.85;
            gi++;
        } else if (u < 0.12) {
            // bulge: old, warm stars in a flattened ellipsoid
            let x, yy, z;
            do {
                x = gauss(srng) * bulge;
                yy = gauss(srng) * bulge * 0.52;
                z = gauss(srng) * bulge;
            } while (x * x + yy * yy + z * z > 9 * bulge * bulge || (x === 0 && z === 0));
            r = Math.hypot(x, z);
            y = yy;
            th = Math.atan2(z, x);
            cls = pickClass(srng, WEIGHTS.bulge);
            lum = 0.34;
            sizeMul = 0.8;
        } else {
            const knot = srng() < 0.26;
            r = discR();
            const sig = width * (1 + 0.10 * r);
            if (knot && r > 1.8 && r < 0.95 * R) {
                const kn = knots[Math.floor(srng() * knots.length)];
                r = Math.min(0.97 * R, Math.max(1.6, kn[0] + gauss(srng) * kn[3] * 1.6));
                th = armPhase(r, kn[1]) + kn[2] * sig / r + gauss(srng) * (kn[3] * 0.9) / r;
                table = WEIGHTS.knot;
                lum = 0.9;
            } else if (srng() < 0.80 * Math.min(1, Math.max(0, (r - 1.0) / 1.4))) {
                const k = Math.floor(srng() * arms);
                const wide = srng() < 0.2 ? 2.4 : 1;
                th = armPhase(r, k) + gauss(srng) * (sig / r) * wide + spin * (0.45 * sig) / r;
                table = WEIGHTS.arm;
            } else {
                th = srng() * TAU;
                table = WEIGHTS.field;
                lum = 0.85;
            }
            y = gauss(srng) * (0.05 + 0.05 * Math.max(0, r / R - 0.45)) * (0.7 + 0.6 * bulge / 1.1);
            cls = pickClass(srng, table);
        }
        const c = CLASSES[cls];
        const jitter = 0.92 + 0.16 * srng();
        const b = (0.5 + 0.9 * srng()) * lum * 1.5;
        sCol[i * 3] = c[0] * jitter * b;
        sCol[i * 3 + 1] = c[1] * jitter * b;
        sCol[i * 3 + 2] = c[2] * b;
        const sz = c[3] * sizeMul * (0.8 + 0.4 * srng()) * 0.024;
        sDat[i * 2] = sz;
        sDat[i * 2 + 1] = 0;
        if (cls >= 5 && r > 0.32 * R && r < 0.78 * R && bright.length < 400 && srng() < 0.35) {
            bright.push({ r, y, th, kind: 1, c, sz });
        }
        if (!isGlob) {
            sPos[i * 3] = r;
            sPos[i * 3 + 1] = y;
            sPos[i * 3 + 2] = th;
        }
    }

    const starObj = makeLayer(THREE, sPos, sCol, sDat, n, {
        order: 2,
        uniforms: Object.assign({}, params, { uStream: STREAM, uDust: 0.5, uHard: 1 }),
    });

    // ---- glow: core, disc haze, arm gas and pink HII regions (rigid with the pattern) -----
    const grng = mulberry32(hash(seed, 'glow'));
    const nGlow = q.haze + q.gas + q.hii * 2 + q.halo + 46;
    const gPos = new Float32Array(nGlow * 3);
    const gCol = new Float32Array(nGlow * 3);
    const gDat = new Float32Array(nGlow * 2);
    const nebulae = [];
    let gc = 0;
    const pushGlow = (r, y, th, cr, cg, cb, size) => {
        gPos[gc * 3] = r; gPos[gc * 3 + 1] = y; gPos[gc * 3 + 2] = th;
        gCol[gc * 3] = cr; gCol[gc * 3 + 1] = cg; gCol[gc * 3 + 2] = cb;
        gDat[gc * 2] = size;
        gc++;
    };
    // core
    pushGlow(0.001, 0, 0, 1.0, 0.70, 0.42, 0.5);
    for (let i = 0; i < 45; i++) {
        const r = Math.abs(gauss(grng)) * 0.42 * bulge;
        pushGlow(Math.max(r, 0.001), gauss(grng) * 0.2 * bulge, grng() * TAU,
            1.0 * 0.022, 0.76 * 0.022, 0.46 * 0.022, (0.5 + 1.9 * grng()) * bulge);
    }
    // smooth disc haze
    for (let i = 0; i < q.haze; i++) {
        const r = -0.3 * R * Math.log(1 - grng() * (1 - Math.exp(-1 / 0.3)));
        pushGlow(Math.max(r, 0.05), gauss(grng) * 0.05, grng() * TAU, 0.72 * 0.030, 0.62 * 0.030, 0.70 * 0.030, 0.9 + 1.3 * grng());
    }
    // arm gas
    for (let i = 0; i < q.gas; i++) {
        const r = 1.6 + (0.92 * R - 1.6) * Math.pow(grng(), 1.5);
        const k = Math.floor(grng() * arms);
        const sig = width * (1 + 0.12 * r);
        const off = gauss(grng) * (sig * 1.1) / r;
        pushGlow(r, gauss(grng) * 0.04, armPhase(r, k) + spin * (off + 0.35 * sig / r), 0.40 * 0.10, 0.50 * 0.10, 0.70 * 0.10, 0.55 + 0.9 * grng());
    }
    // HII regions
    for (let i = 0; i < q.hii; i++) {
        const r = 2.8 + (0.9 * R - 2.8) * Math.pow(grng(), 1.1);
        const k = Math.floor(grng() * arms);
        const sig = width * (1 + 0.12 * r);
        const th = armPhase(r, k) + spin * (gauss(grng) * 0.5 * sig + 0.3 * sig) / r;
        const y = gauss(grng) * 0.035;
        const s = 0.22 + 0.34 * grng();
        const b = 0.10 + 0.10 * grng();
        pushGlow(r, y, th, 1.0 * b, 0.36 * b, 0.46 * b, s);
        pushGlow(r, y, th, 1.0 * b * 1.9, 0.52 * b * 1.9, 0.56 * b * 1.9, s * 0.3);
        nebulae.push({ r, y, th, kind: 0 });
    }
    // halos of the hottest stars (high tier): the cheap stand-in for a bloom pass
    const haloN = Math.min(q.halo, bright.length);
    for (let i = 0; i < haloN; i++) {
        const st = bright[Math.floor(i * bright.length / haloN)];
        pushGlow(st.r, st.y, st.th, st.c[0] * 0.10, st.c[1] * 0.10, st.c[2] * 0.10, 0.14 + 0.12 * grng());
    }
    const glowObj = makeLayer(THREE, gPos, gCol, gDat, gc, {
        order: 1,
        uniforms: Object.assign({}, params, { uStream: 0, uDust: 0.85, uHard: 0, uMinPx: 2, uMaxPx: 260, uSoft: 1 }),
    });

    // ---- dust: dark soft sprites sitting in the lanes ----------------------------------
    const drng = mulberry32(hash(seed, 'dust'));
    const nDust = q.dust;
    const dPos = new Float32Array(nDust * 3);
    const dCol = new Float32Array(nDust * 3);
    const dDat = new Float32Array(nDust * 2);
    for (let i = 0; i < nDust; i++) {
        const r = 2.0 + (0.92 * R - 2.0) * Math.pow(drng(), 0.8);
        const k = Math.floor(drng() * arms);
        const sig = width * (1 + 0.12 * r);
        const off = (-0.5 * sig + gauss(drng) * 0.3 * sig) / r;
        dPos[i * 3] = r;
        dPos[i * 3 + 1] = gauss(drng) * 0.035;
        dPos[i * 3 + 2] = armPhase(r, k) + spin * off;
        dCol[i * 3] = 1; dCol[i * 3 + 1] = 1; dCol[i * 3 + 2] = 1;
        dDat[i * 2] = 0.10 + 0.18 * drng();
        dDat[i * 2 + 1] = 0.02 + 0.05 * drng();
    }
    const dustObj = makeLayer(THREE, dPos, dCol, dDat, nDust, {
        order: 3,
        additive: false,
        uniforms: Object.assign({}, params, { uStream: 0, uHard: 0, uDark: 1, uMinPx: 2, uMaxPx: 260, uSoft: 1 }),
    });

    // ---- background starfield ---------------------------------------------------------
    const brng = mulberry32(hash(seed, 'sky'));
    const nBg = q.bg;
    const bPos = new Float32Array(nBg * 3);
    const bCol = new Float32Array(nBg * 3);
    const bDat = new Float32Array(nBg * 2);
    for (let i = 0; i < nBg; i++) {
        const c = 2 * brng() - 1;
        const s = Math.sqrt(1 - c * c);
        const a = brng() * TAU;
        const rad = 300;
        const cls = pickClass(brng, WEIGHTS.field);
        const cc = CLASSES[cls];
        const b = (0.25 + 0.75 * Math.pow(brng(), 3)) * (cls >= 5 ? 1.3 : 1);
        bPos[i * 3] = rad;
        bPos[i * 3 + 1] = c * rad;
        bPos[i * 3 + 2] = Math.atan2(s * Math.sin(a), s * Math.cos(a));
        bCol[i * 3] = cc[0] * b; bCol[i * 3 + 1] = cc[1] * b; bCol[i * 3 + 2] = cc[2] * b;
        bDat[i * 2] = 0.45 + 0.75 * Math.pow(brng(), 2.5);
        bDat[i * 2 + 1] = 0;
    }
    const bgObj = makeLayer(THREE, bPos, bCol, bDat, nBg, {
        order: -5,
        uniforms: { uStream: 0, uPattern: 0, uHard: 1, uMinPx: 0.9, uMaxPx: 3.4 },
    });

    // ---- sky gradient -----------------------------------------------------------------
    const skyGeo = new THREE.PlaneGeometry(2, 2);
    const skyMat = new THREE.ShaderMaterial({
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
        uniforms: {
            uMid: { value: new THREE.Color(0.011, 0.013, 0.024) },
            uEdge: { value: new THREE.Color(0.0015, 0.002, 0.004) },
            uTilt: { value: new THREE.Vector2(0, 0) },
        },
        depthTest: false,
        depthWrite: false,
    });
    const sky = new THREE.Mesh(skyGeo, skyMat);
    sky.frustumCulled = false;
    sky.renderOrder = -10;

    const objects = [sky, bgObj, glowObj, starObj, dustObj];
    const camera = { arms, twist: hSign, bulge, pattern, spin };

    return { objects, params, bright, nebulae, counts: { stars: n, glow: gc, dust: nDust, background: nBg } };
}

function smoother(x) {
    x = Math.min(1, Math.max(0, x));
    return x * x * x * (x * (x * 6 - 15) + 10);
}

function posOf(target, t, spin, pattern, stream) {
    const ang = target.th + spin * (pattern + stream / (target.r + 1.5)) * t;
    return [target.r * Math.cos(ang), target.y, target.r * Math.sin(ang)];
}

const mix3 = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

const FLIGHT = { period: 64, start: 5, arrive: 23, leave: 39, end: 57 };

export default {
    id: 'galaxy',
    async create(canvas, ctx) {
        const THREE = ctx.THREE;
        const renderer = new THREE.WebGLRenderer({
            canvas, antialias: false, alpha: false, stencil: false, depth: false, powerPreference: 'high-performance',
        });
        renderer.setPixelRatio(ctx.pixelRatio);
        renderer.setClearColor(0x000000, 1);

        const built = buildScene(THREE, ctx);
        const scene = new THREE.Scene();
        for (const o of built.objects) scene.add(o);

        const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.05, 2000);
        const pr = ctx.pixelRatio || 1;
        const gl = renderer.getContext();
        const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE);
        const hwMax = (range && range[1]) || 256;

        const spin = built.params.uSpin;
        const pattern = built.params.uPattern;
        const reduced = !!ctx.reducedMotion;
        const timeScale = reduced ? 0.05 : 1;
        const seed = ctx.seed >>> 0;

        // wide view: a slow orbit, seeded per galaxy
        const crng = mulberry32(hash(seed, 'camera'));
        const az0 = crng() * TAU;
        const el0 = 0.50 + 0.42 * crng();
        const dist0 = 16.5 + 2.0 * crng();
        const offX = (crng() * 2 - 1) * 1.0;
        const offY = 0.2 + 0.6 * crng();
        const bob = crng() * TAU;

        // flight targets: hot star systems and nebulae on the arms
        const targets = [];
        const br = built.bright;
        const step = Math.max(1, Math.floor(br.length / 6));
        for (let i = 0; i < br.length && targets.length < 6; i += step) targets.push(br[i]);
        const ne = built.nebulae;
        const nstep = Math.max(1, Math.floor(ne.length / 5));
        for (let i = 0; i < ne.length && targets.length < 11; i += nstep) targets.push(ne[i]);
        if (!targets.length) targets.push({ r: 5, y: 0, th: 0, kind: 1 });
        const targetOffset = Math.floor(crng() * 4096);

        const flightCache = new Map();
        const flightParams = (cycle) => {
            let f = flightCache.get(cycle);
            if (f) return f;
            if (flightCache.size > 4) flightCache.clear();
            const r = mulberry32(hash((seed + Math.imul(cycle, 0x9e3779b1)) >>> 0, 'flight'));
            const pick = r();
            const mode = pick < 0.45 ? 0 : pick < 0.8 ? 1 : 2;
            f = {
                mode,
                d: 2.6 + 0.9 * r(),
                el: 0.42 + 0.22 * r(),
                az: mode === 1 ? (r() < 0.5 ? 1 : -1) * (Math.PI / 2 + 0.25 * r()) : mode === 2 ? Math.PI + 0.4 * r() : (r() * 2 - 1) * 0.5,
                sway: (r() * 2 - 1) * 0.16,
                lookMix: 0.35 + 0.3 * r(),
            };
            flightCache.set(cycle, f);
            return f;
        };

        let width = 16;
        let height = 540;
        let aspect = 16 / 9;
        let fit = 1;
        let handle = 0;
        let started = false;
        const vPos = new THREE.Vector3();
        const vLook = new THREE.Vector3();

        const setScale = () => {
            const scale = height / (2 * Math.tan((camera.fov * Math.PI / 180) / 2));
            const softMax = Math.min(240, hwMax / pr);
            for (const o of built.objects) {
                const u = o.material.uniforms;
                if (!u || !u.uScale) continue;
                u.uScale.value = scale;
                u.uPx.value = pr;
                if (o.material.blending === THREE.AdditiveBlending && u.uHard.value < 0.5) u.uMaxPx.value = softMax;
                else if (u.uDark.value > 0.5) u.uMaxPx.value = softMax;
                else u.uMaxPx.value = Math.min(7.5, hwMax / pr);
            }
        };

        const wideView = (t) => {
            const d = dist0 * fit;
            const az = az0 + 0.0045 * t;
            const el = el0 + 0.05 * Math.sin(t * 0.037 + bob);
            return {
                pos: [d * Math.cos(el) * Math.cos(az), d * Math.sin(el), d * Math.cos(el) * Math.sin(az)],
                look: [Math.sin(az) * offX * fit, offY * fit, -Math.cos(az) * offX * fit],
            };
        };

        // Where the camera and its aim are at scene time t. One flight per period:
        // wide, an eased approach, a slow drifting hold close to a star or nebula, an eased return, wide.
        const view = (t) => {
            const wide = wideView(reduced ? 0 : t);
            const cy = Math.floor(t / FLIGHT.period);
            const u = t - cy * FLIGHT.period;
            const F = FLIGHT;
            let k = 0;
            let hold = 0;
            if (u >= F.start && u < F.arrive) k = smoother((u - F.start) / (F.arrive - F.start));
            else if (u >= F.arrive && u < F.leave) {
                k = 1;
                hold = smoother((u - F.arrive) / (F.leave - F.arrive));
            } else if (u >= F.leave && u < F.end) k = 1 - smoother((u - F.leave) / (F.end - F.leave));
            if (k <= 0) return { pos: wide.pos, look: wide.look };

            const list = targets;
            const tg = list[((cy + targetOffset) % list.length + list.length) % list.length];
            const fp = flightParams(cy);
            const stream = tg.kind === 1 ? STREAM : 0;
            const angT = tg.th + spin * (pattern + stream / (tg.r + 1.5)) * t;
            const tp = [tg.r * Math.cos(angT), tg.y, tg.r * Math.sin(angT)];
            const d = fp.d * (1 + 0.1 * (1 - hold));
            const azC = angT + fp.az + fp.sway * hold;
            const cp = [
                tp[0] + d * Math.cos(fp.el) * Math.cos(azC),
                tp[1] + d * Math.sin(fp.el),
                tp[2] + d * Math.cos(fp.el) * Math.sin(azC),
            ];
            const m = fp.lookMix;
            let lookC;
            if (fp.mode === 0) lookC = [tp[0] * (1 - m), tp[1] + 0.05, tp[2] * (1 - m)];
            else if (fp.mode === 1) lookC = [tp[0] * (1 - 0.3 * m), tp[1] + 0.04, tp[2] * (1 - 0.3 * m)];
            else lookC = [tp[0] * (1 + 0.5 * m), tp[1], tp[2] * (1 + 0.5 * m)];

            // curved approach: a quadratic arc lifted off the straight line
            const P0 = wide.pos, P1 = cp;
            const lift = 3.0 * fit;
            const C = [(P0[0] + P1[0]) / 2, (P0[1] + P1[1]) / 2 + lift, (P0[2] + P1[2]) / 2];
            const a = 1 - k;
            const pos = [
                a * a * P0[0] + 2 * k * a * C[0] + k * k * P1[0],
                a * a * P0[1] + 2 * k * a * C[1] + k * k * P1[1],
                a * a * P0[2] + 2 * k * a * C[2] + k * k * P1[2],
            ];
            return { pos, look: mix3(wide.look, lookC, smoother(k)) };
        };

        const frame = (now) => {
            handle = 0;
            const t = (now / 1000) * timeScale;
            const v = view(t);
            vPos.set(v.pos[0], v.pos[1], v.pos[2]);
            vLook.set(v.look[0], v.look[1], v.look[2]);
            camera.position.copy(vPos);
            camera.up.set(0, 1, 0);
            camera.lookAt(vLook);
            camera.updateMatrixWorld();
            for (const o of built.objects) {
                if (o.material.uniforms.uTime) o.material.uniforms.uTime.value = t;
            }
            renderer.render(scene, camera);
            if (started) handle = ctx.clock.requestFrame(frame);
        };

        vPos.set(0, 0, 0);
        camera.position.set(17, 10, 0);
        camera.lookAt(0, 0, 0);
        camera.updateMatrixWorld();
        renderer.compile(scene, camera);

        const instance = {
            start() {
                if (handle) return;
                started = true;
                handle = ctx.clock.requestFrame(frame);
            },
            stop() {
                started = false;
                if (handle) ctx.clock.cancelFrame(handle);
                handle = 0;
            },
            resize(w, h) {
                width = w; height = h;
                aspect = w / Math.max(1, h);
                fit = aspect < 1.6 ? Math.pow(1.6 / Math.max(0.3, aspect), 0.85) : 1;
                camera.aspect = aspect;
                camera.updateProjectionMatrix();
                renderer.setSize(w, h, false);
                setScale();
            },
            renderAt(seconds) {
                const keep = started;
                started = false;
                frame(seconds * 1000);
                started = keep;
            },
            stats() {
                return Object.assign({ quality: ctx.quality, tier: TIERS[ctx.quality] ? ctx.quality : 'medium', arms: built.params.uArms, twist: built.params.uTwist, spin, timeScale }, built.counts);
            },
            dispose() {
                instance.stop();
                for (const o of built.objects) {
                    o.geometry.dispose();
                    o.material.dispose();
                }
                scene.clear();
                renderer.dispose();
            },
        };
        return instance;
    },
};
