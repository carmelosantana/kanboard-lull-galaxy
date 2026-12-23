// The disc lies in the XY plane. One unit is the radius of the visible spiral.
const TAU = Math.PI * 2;
const tiers = {
    low:    { stars: 125000, sky: 5400, atlas: 1280, bloom: 0 },
    medium: { stars: 268000, sky: 9000, atlas: 2304, bloom: 1 },
    high:   { stars: 440000, sky: 14000, atlas: 3072, bloom: 2 },
};

function spiral(random) {
    return {
        arms: 2 + Math.floor(random() * 3),
        twist: 2.25 + random() * 1.05,
        bulge: 0.085 + random() * 0.06,
        angle: TAU * random(),
        winding: random() > 0.5 ? 1 : -1,
        incline: 0.54 + 0.14 * random(),
        roll: 0.17 + 0.15 * random(),
    };
}

function armAt(g, r, arm) {
    return g.angle + arm * TAU / g.arms + g.winding * g.twist * Math.log(1 + 5 * r)
        + 0.095 * Math.sin(13 * r + arm * 4.1);
}

// Approximate blackbody colours in the working (linear) space, from K to B.
const spectra = [
    [1, .26, .085], [1, .49, .22], [1, .77, .52], [1, .94, .86],
    [.75, .84, 1], [.40, .61, 1], [.23, .44, 1],
];

// H II complexes tend to occur in groups. Keep the parent locations for
// camera waypoints, and give each group its own young stellar association.
function nurseries(random, g) {
    const regions = [], waypoints = [];
    for (let i = 0; i < g.arms; i++) {
        for (let j = 0; j < 16; j++) {
            const r = .235 + .042 * (j + random());
            const a = armAt(g,r,i) - g.winding * (.17 * random() - .036);
            const landmark = j === 7;
            const size = landmark ? .084 : .02 + .045 * random() ** 1.7;
            const hydrogen = landmark || random() < .59;
            const x = r * Math.cos(a), y = r * Math.sin(a);
            const z = .012 + .015 * random();
            const direction = a + g.winding * Math.atan(g.twist * 5 * r / (1 + 5 * r));
            if (landmark) waypoints.push({ r, a, z });
            regions.push({ x, y, z, size, hydrogen, direction });
            const count = 3 + Math.floor(7 * random());
            for (let k = 0; k < count; k++) {
                const u = size * (random() - .5) * 1.85;
                const v = size * (random() - .5) * .53;
                regions.push({
                    x: x + u * Math.cos(direction) - v * Math.sin(direction),
                    y: y + u * Math.sin(direction) + v * Math.cos(direction),
                    z: z + .011 * (random() - .5),
                    size: size * (.1 + random() * .34),
                    hydrogen: random() < .73 ? hydrogen : !hydrogen,
                    direction: direction + random() * 2 - 1,
                });
            }
        }
    }
    return { regions, waypoints };
}

// Keep the density wave's shear bounded so the spiral survives long runs.
// Older stars orbit independently through it.
const orbit = `
    uniform float time;
    float phase(float r) {
        return .009*time + .135*sin(.022*time)/(.18+r);
    }
    mat2 turnBy(float a) {
        float s = sin(a), c = cos(a);
        return mat2(c,s,-s,c);
    }
`;

const cloudVertex = orbit + `
    varying vec2 local, offset;
    varying float red;
    void main() {
        vec4 p = instanceMatrix * vec4(position, 1.);
        offset = instanceMatrix[3].xy * 167.;
        red = instanceColor.r;
        local = position.xy;
        p.xy = turnBy(phase(length(p.xy))) * p.xy;
        gl_Position = projectionMatrix * modelViewMatrix * p;
    }
`;

const cloudFragment = `
    uniform sampler2D noiseMap;
    varying vec2 local, offset;
    varying float red;
    float noiseAt(vec2 p) { return texture2D(noiseMap, p/256.).r - .5; }
    void main() {
        vec2 q = local * 4. + offset;
        float ripple = noiseAt(q) + .66 * noiseAt(q*2.2) + .47 * noiseAt(q*5.3)
                     + .36 * noiseAt(q*12.) + .25 * noiseAt(q*24.);
        float d = length(local);
        float rim = abs(d - .29 - .21 * ripple);
        float lum = .56 * exp(-6.2*d*d) + .34 * exp(-16.*rim);
        vec3 gas = mix(vec3(.09,.54,1.), vec3(1.,.039,.18), red);
        vec3 col = gas * lum * exp(ripple*2.32) + vec3(.44,.39,.68)*exp(-35.*d*d);
        gl_FragColor = vec4(col * (1.-smoothstep(.55,1.,d)), 1.);
    }
`;

function population(T, random, tier, g, sky) {
    const n = sky ? tier.sky : tier.stars;
    const positions = new Float32Array(n * 3);
    const light = new Float32Array(n * 4);
    const normal = () => random() + random() + random() + random() - 2;
    for (let i = 0; i < n; ++i) {
        let r, theta, z, temperature, power;
        const kind = random();
        if (sky) {
            const depth = 3 + 30 * random();
            r = depth * .98 * Math.sqrt(random());
            theta = TAU * random();
            z = -depth;
            temperature = 1 + random() * 5;
            power = .104 + .5 * random() ** 5 + 3.7 * random() ** 55;
        } else if (kind < .18) {
            r = -Math.log(1 - random()) * g.bulge * .73;
            theta = TAU * random();
            z = normal() * (.03 + r * .44);
            temperature = .4 + random() * 3.4;
            power = .10;
        } else {
            const inArm = kind > .42;
            r = .04 + .99 * (random() + random()) * .5 + .11 * normal();
            r = Math.abs(r);
            theta = inArm ? armAt(g, r, Math.floor(random() * g.arms))
                + normal() * (.18 + .057 / (.04 + r)) : TAU * random();
            z = normal() * (inArm ? .035 : .083);
            temperature = inArm && random() < .77 ? 4 + 2 * random() : random() * 5;
            power = (inArm ? .155 : .078) * (1 - .64 * r);
        }
        const j = 3 * i;
        positions[j] = r * Math.cos(theta);
        positions[j + 1] = r * Math.sin(theta);
        positions[j + 2] = z;
        const index = Math.floor(temperature);
        const k = i * 4;
        for (let c = 0; c < 3; ++c) {
            light[k + c] = spectra[index][c]
                + (temperature - index) * (spectra[index + 1][c] - spectra[index][c]);
        }
        // The sign encodes an independent orbit without a separate buffer.
        light[k + 3] = sky ? power : power * (.3 + random() ** 3 * 2 + random() ** 65 * 15)
            * (268000 / n) * (kind < .42 ? -1 : 1);
    }
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.BufferAttribute(positions, 3));
    geometry.setAttribute('light', new T.BufferAttribute(light, 4));
    return geometry;
}

// A sparse, resolved population above the main dust layer, with a few
// luminous supergiants embedded in the young associations.
function giants(T, random, regions, g) {
    const positions = [], light = [];
    const scatter = () => random() + random() + random() - 1.5;
    function star(x, y, z, temperature, magnitude) {
        positions.push(x, y, z);
        light.push(...spectra[temperature], magnitude);
    }
    for (let i = 0; i < 570; i++) {
        const r = .16 + 1.26 * random();
        const a = r > .95 || i % 3 === 0 ? TAU * random()
            : armAt(g, r, Math.floor(random()*g.arms)) + scatter() * .47;
        star(r*Math.cos(a), r*Math.sin(a), .11 + scatter()*.22,
            Math.floor(random()*7), .22 + 1.32*random()**10);
    }
    for (const p of regions) {
        const size = p.size;
        const count = 1 + Math.floor(size*170);
        for (let j = 0; j < count; j++) {
            const u = scatter() * size * .88, v = scatter() * size * .39;
            star(p.x + u*Math.cos(p.direction) - v*Math.sin(p.direction),
                p.y + u*Math.sin(p.direction) + v*Math.cos(p.direction),
                p.z + scatter()*size*.31, 4 + Math.floor(random()*3),
                j === 0 ? size*23 : .17 + .54*random()**4);
        }
    }
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('light', new T.Float32BufferAttribute(light, 4));
    return geometry;
}

const giantVertex = orbit + `
    uniform float scale;
    attribute vec4 light;
    varying vec3 flux;
    void main() {
        vec3 p = position;
        p.xy = turnBy(phase(length(p.xy))) * p.xy;
        vec4 mv = modelViewMatrix * vec4(p,1.);
        float zoom = clamp(2.4 / max(.1,-mv.z), .4, 4.);
        float size = (9. + 16.*light.w)*scale*sqrt(zoom);
        gl_PointSize = clamp(size, 11., 75.);
        flux = light.rgb * light.w * min(1.6, size / gl_PointSize) * smoothstep(.10,.36,-mv.z);
        gl_Position = projectionMatrix * mv;
    }
`;

const giantProfile = `
    varying vec3 flux;
    void main() {
        vec2 p = abs(gl_PointCoord*2.-1.);
        float d = dot(p,p);
        float spike = exp(-105.*min(p.x,p.y) - 4.*sqrt(d));
        float intensity = 4.6*exp(-510.*d) + .24*exp(-60.*d) + .033*exp(-7.*d);
        gl_FragColor = vec4(flux * (intensity + .13*spike), 1.);
    }
`;

const motion = orbit + `
    uniform float scale;
    varying vec3 flux;
    attribute vec4 light;
    void main() {
        vec3 p = position;
        #ifdef SKY
            // The distant field is specified in a frame aligned with the initial view.
            vec4 mv = modelViewMatrix * vec4(p, 1.);
            float zoom = 1.;
        #else
            float r = length(p.xy);
            float a = light.w < 0. ? time * (.004 + .004 / (.145 + r)) : phase(r);
            p.xy = turnBy(a) * p.xy;
            vec4 mv = modelViewMatrix * vec4(p, 1.);
            float zoom = clamp(2.4 / max(.1, -mv.z), .35, 4.);
        #endif
        gl_Position = projectionMatrix * mv;
        float size = (.90 + .70 * sqrt(abs(light.w))) * scale * sqrt(zoom);
        float width = clamp(size, 1.35, 6.);
        flux = light.rgb * abs(light.w) * (size * size) / (width * width) * smoothstep(.10,.36,-mv.z);
        gl_PointSize = width * 2.;
    }
`;

const stellarProfile = `
    varying vec3 flux;
    void main() {
        vec2 uv = gl_PointCoord * 2. - 1.;
        float d = dot(uv,uv);
        float intensity = exp(-9. * d) + .055 * exp(-3.5 * d);
        gl_FragColor = vec4(flux * intensity, 1.);
    }
`;

const screenVertex = `
    varying vec2 vUv;
    void main() {
        vUv = uv;
        gl_Position = vec4(position.xy,0.,1.);
    }
`;

// Bake the optical depth and unresolved starlight once. Noise evaluated in
// the unwound spiral stretches into filaments when mapped back to the disc.
const clouds = `
    varying vec2 vUv;
    uniform sampler2D noiseMap;
    uniform float angle, twist, arms, winding, bulge;
    float noise2(vec2 p) {
        return texture2D(noiseMap, p / 256.).r - .5;
    }
    float turbulence(vec2 p) {
        mat2 turn = mat2(1.61,1.24,-1.24,1.61);
        float n = 0., amp = 1.;
        for (int i = 0; i < 7; ++i) {
            n += amp * noise2(p);
            amp *= .67;
            p = turn * p + 17.;
        }
        return n;
    }
    float bell(float x) { return exp(-x*x); }
    void main() {
        vec2 p = (vUv - .5) * 2.6;
        float r = length(p);
        float a = angle + winding * twist * log(1. + 5. * r);
        float s = sin(a), c = cos(a);
        vec2 q = mat2(c,-s,s,c) * p;
        vec2 warp = vec2(turbulence(p*9.), turbulence(p*10.+32.));
        vec2 w = q + .032 * warp;
        float mist = turbulence(w*12.);
        float fine = turbulence(w*65.);
        float clumps = turbulence(p*29.);
        float veins = turbulence(q*35. + 1.4*warp);
        float theta = atan(q.y, q.x);
        float arm = floor(theta * arms / 6.2831853 + .5);
        float da = theta - arm * 6.2831853 / arms
            - .095 * sin(13.*r + mod(arm,arms)*4.1);
        float across = 1. - smoothstep(.68,1.,abs(da)*arms/3.141593);
        float d = winding * da * (.36 + r) + .115*mist + .035*clumps;
        float soft = 1. - smoothstep(.55,1.16,r - mist*.13);
        float inner = smoothstep(.06,.31,r);
        float density = soft * (.36 + .64 * smoothstep(.05,.4,r));
        float ridge = bell(d/.24) + .38 * bell((d+.34+veins*.12)/.093);
        float knots = exp(1.48 * mist + 1.25 * clumps + fine*.78);
        float foam = exp(.95 * mist + .85 * fine);
        vec3 cyan = vec3(.112,.53,1.);
        vec3 lilac = vec3(.34,.26,.95);
        vec3 young = mix(lilac,cyan,smoothstep(-.55,.4,veins+.45*mist));
        vec3 old = vec3(1.,.61,.30);
        vec3 light = .047 * mix(old,vec3(.39,.5,1.),inner)
                     * exp(-2.7*r + .65*mist);
        light += mix(old, young, inner) * density * across *
            (.235 * ridge * knots + .116 * bell(d/.48) * foam + .010*knots);
        // The sharp dust ridge lies along the inner edge of the stellar arm.
        float lane = d - .17 + .078*veins;
        float dust = (.45 * bell(d/.55) + 2.65 * bell(lane/.072)
                   + 1.07 * bell((lane-.15-.085*fine)/.049)
                   + .85 * bell((lane+.47+.09*clumps)/.07))
                   * exp(1.9*veins + 1.25*fine + .82*clumps);
        dust *= across * smoothstep(.25,1.25,r/bulge) * soft;
        vec3 transmission = exp(-dust * vec3(.67,1.06,1.53));
        float x = r / bulge;
        light += (vec3(1.,.54,.215) * .89 * exp(-x*1.42)
               + vec3(1.,.82,.53) * 3.9 * exp(-x*5.5));
        light = light * (.045 + .955*transmission) + vec3(.012,.005,.004)
              * (1.-transmission) * exp(-1.9*r);
        float edge = 1. - smoothstep(1.12,1.28,r);
        gl_FragColor = vec4(sqrt(light*.2)*edge, (1.-transmission.g)*.975*edge);
    }
`;

const discVertex = `
    varying vec2 disc;
    void main() {
        disc = 1.3 * position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(disc, 0., 1.);
    }
`;

const discLight = orbit + `
    uniform sampler2D atlas;
    uniform float bulge, tilt;
    varying vec2 disc;
    void main() {
        float r = length(disc);
        vec2 p = turnBy(-phase(r)) * disc;
        vec4 sampleLight = texture2D(atlas, p/2.6 + .5);
        float x = length(disc * vec2(1.,tilt)) / bulge;
        vec3 core = vec3(1.,.645,.32) * .62 * exp(-x*1.97)
                  + vec3(1.,.91,.72) * 4.9 * exp(-x*7.7);
        gl_FragColor = vec4(sampleLight.rgb * sampleLight.rgb * 5. + core, sampleLight.a);
    }
`;

// Four bilinear taps integrate a 4x4 block in the first pass. Subsequent
// passes on the small buffers spread starlight over successively wider radii.
const scatterLight = `
    varying vec2 vUv;
    uniform sampler2D image;
    uniform vec2 stepUV;
    void main() {
        vec2 v = stepUV * vec2(1.,-1.);
        vec3 c = texture2D(image,vUv+stepUV).rgb + texture2D(image,vUv-stepUV).rgb
               + texture2D(image,vUv+v).rgb + texture2D(image,vUv-v).rgb;
        gl_FragColor = vec4(c*.25,1.);
    }
`;

const finish = `
    uniform sampler2D glow;
    uniform sampler2D image;
    varying vec2 vUv;
    void main() {
        vec3 c = texture2D(image, vUv).rgb;
        #ifdef BLOOM
            vec3 haze = texture2D(glow, vUv).rgb;
            c += .39 * haze * smoothstep(vec3(.002),vec3(.1),haze);
        #endif
        float vig = 1. - .70 * dot(vUv-.5, vUv-.5);
        c = (c + vec3(.00045,.00096,.0038)) * vig;
        gl_FragColor = vec4(sqrt(1. - exp(-1.28*c)), 1.);
    }
`;

export default {
    id: 'galaxy',
    async create(canvas, ctx) {
        const { THREE: T, clock, rng } = ctx;
        const tier = tiers[ctx.quality];
        const g = spiral(rng);
        const { regions, waypoints } = nurseries(rng, g);
        const renderer = new T.WebGLRenderer({ canvas, antialias: false });
        renderer.setPixelRatio(ctx.pixelRatio);
        const owned = [];
        function own(resource) {
            owned.push(resource);
            return resource;
        }
        const scene = new T.Scene();
        const camera = new T.PerspectiveCamera(33, 1, .02, 65);
        camera.up.set(0, 0, 1);
        const target = own(new T.WebGLRenderTarget(1, 1, {
            type: renderer.extensions.has('EXT_color_buffer_float') ? T.HalfFloatType : T.UnsignedByteType,
            depthBuffer: false,
        }));
        const time = { value: 0 };
        const scale = { value: 1 };
        function shader(vertexShader, fragmentShader, uniforms, options = {}) {
            return own(new T.ShaderMaterial({
                vertexShader, fragmentShader, uniforms, depthTest: false, depthWrite: false, ...options,
            }));
        }
        const quad = own(new T.PlaneGeometry(2, 2));
        const flat = new T.Camera();
        const passes = [];
        let source = target;
        if (tier.bloom) {
            for (const radius of tier.bloom === 2 ? [1,.6,1.5,2.5,4.5] : [1,.8,1.75]) {
                const output = own(new T.WebGLRenderTarget(1, 1, {
                    type: target.texture.type, depthBuffer: false,
                }));
                const stepUV = new T.Vector2();
                const pass = new T.Mesh(quad, shader(screenVertex, scatterLight, {
                    image: { value: source.texture }, stepUV: { value: stepUV },
                }));
                pass.frustumCulled = false;
                passes.push({ source, output, stepUV, radius, pass });
                source = output;
            }
        }
        const screen = new T.Mesh(quad, shader(screenVertex, finish, {
            image: { value: target.texture }, glow: { value: source.texture },
        }, { defines: tier.bloom ? { BLOOM: 1 } : {} }));
        screen.frustumCulled = false;
        const noise = new Uint8Array(256 * 256);
        for (let i = 0; i < noise.length; ++i) noise[i] = rng() * 256;
        const noiseMap = new T.DataTexture(noise, 256, 256, T.RedFormat);
        noiseMap.minFilter = noiseMap.magFilter = T.LinearFilter;
        noiseMap.wrapS = noiseMap.wrapT = T.RepeatWrapping;
        noiseMap.needsUpdate = true;
        const atlas = own(new T.WebGLRenderTarget(tier.atlas, tier.atlas, {
            depthBuffer: false, generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter,
        }));
        const bake = new T.ShaderMaterial({
            vertexShader: screenVertex, fragmentShader: clouds, depthTest: false, depthWrite: false,
            uniforms: {
                noiseMap: { value: noiseMap }, angle: { value: g.angle }, twist: { value: g.twist },
                arms: { value: g.arms }, winding: { value: g.winding }, bulge: { value: g.bulge },
            },
        });
        renderer.setRenderTarget(atlas);
        renderer.render(new T.Mesh(quad, bake), flat);
        bake.dispose();
        own(noiseMap);
        const gas = new T.InstancedMesh(quad, shader(cloudVertex, cloudFragment,
            { time, noiseMap: { value: noiseMap } },
            { transparent: true, blending: T.AdditiveBlending }), regions.length);
        const transform = new T.Object3D();
        regions.forEach(({ x, y, z, size, hydrogen, direction }, i) => {
            transform.position.set(x,y,z);
            transform.scale.set(size, size * .57, 1);
            transform.rotation.z = direction;
            transform.updateMatrix();
            gas.setMatrixAt(i, transform.matrix);
            gas.setColorAt(i, new T.Color(hydrogen ? 1 : 0, 0, 0));
        });
        gas.frustumCulled = false;
        scene.add(own(gas));

        const bright = new T.Points(own(giants(T, rng, regions, g)),
            shader(giantVertex, giantProfile, { time, scale }, {
                transparent: true, blending: T.AdditiveBlending,
            }));
        bright.frustumCulled = false;
        bright.renderOrder = 2;
        scene.add(bright);

        // Draw all tier-independent random values first, so changing the
        // star count preserves the same dust lanes and bright associations.
        for (const sky of [false, true]) {
            const material = shader(motion, stellarProfile, { time, scale }, {
                transparent: true, blending: T.AdditiveBlending, defines: sky ? { SKY: 1 } : {},
            });
            const stars = new T.Points(own(population(T, rng, tier, g, sky)), material);
            if (sky) stars.rotation.x = Math.PI / 2 - g.incline;
            stars.frustumCulled = false;
            scene.add(stars);
        }

        const tilt = { value: 1 };
        const disc = new T.Mesh(quad, shader(discVertex, discLight, {
            atlas: { value: atlas.texture }, time, tilt, bulge: { value: g.bulge },
        }, {
            transparent: true, blending: T.CustomBlending,
            blendSrc: T.OneFactor, blendDst: T.OneMinusSrcAlphaFactor,
        }));
        disc.renderOrder = 1;
        disc.frustumCulled = false;
        scene.add(disc);
        renderer.setRenderTarget(target);
        await renderer.compileAsync(scene, camera);
        if (passes.length) await renderer.compileAsync(passes[0].pass, flat);
        renderer.setRenderTarget(null);
        await renderer.compileAsync(screen, flat);

        // Arc toward a different stellar nursery on each pass. Interpolate
        // log distance so the apparent rate of magnification stays gentle.
        const focus = new T.Vector3();
        function frameCamera(t) {
            const aspect = camera.aspect;
            const portrait = aspect < 1;
            const framing = portrait ? Math.min(1.21 / aspect, 2.65) : Math.max(1, 1.39 / aspect);
            const period = 102;
            const leg = t % period;
            const f = ctx.reducedMotion || leg <= 5 || leg >= 69
                ? 0 : Math.sin(Math.PI * (leg - 5) / 64) ** 2;
            const point = waypoints[Math.floor(t / period) % waypoints.length];
            const a = point.a + .009*t + .135*Math.sin(.022*t)/(.18+point.r);
            const elevation = g.incline + .068 * Math.sin(t*.033) + .065 * f;
            const azimuth = .093 * Math.sin(t*.029) + f * .34 * Math.sin((leg-37)*.054);
            const wide = 2.66 - .12 * Math.sin(t*.065);
            const distance = wide * Math.pow(.565 / wide, f) * framing;
            const approach = (wide - distance / framing) / (wide - .565);
            focus.set(point.r * Math.cos(a) * approach,
                (point.r * Math.sin(a) + .126) * approach - .126, point.z * approach);
            const horizontal = distance * Math.cos(elevation);
            camera.position.set(horizontal * Math.sin(azimuth), -horizontal * Math.cos(azimuth),
                distance * Math.sin(elevation)).add(focus);
            camera.lookAt(focus);
            camera.rotateZ((portrait ? Math.PI / 2 : 0) - g.roll + .067 * Math.sin(t*.038));
            tilt.value = Math.sin(elevation);
        }

        function renderAt(seconds) {
            const t = ctx.reducedMotion ? seconds * .012 : seconds;
            time.value = t;
            frameCamera(t);
            renderer.setRenderTarget(target);
            renderer.render(scene, camera);
            for (const { output, pass } of passes) {
                renderer.setRenderTarget(output);
                renderer.render(pass, flat);
            }
            renderer.setRenderTarget(null);
            renderer.render(screen, flat);
        }

        let handle = null, elapsed = 0, previous;
        function frame(now) {
            elapsed += (now - previous) * .001;
            previous = now;
            renderAt(elapsed);
            handle = clock.requestFrame(frame);
        }
        function stop() {
            if (handle !== null) clock.cancelFrame(handle);
            handle = null;
        }
        return {
            start() {
                if (handle !== null) return;
                previous = clock.now();
                handle = clock.requestFrame(frame);
            },
            stop,
            resize(w, h) {
                renderer.setSize(w, h, false);
                target.setSize(canvas.width, canvas.height);
                for (const { source, output, stepUV, radius } of passes) {
                    output.setSize(Math.ceil(canvas.width/4), Math.ceil(canvas.height/4));
                    stepUV.set(radius/source.width, radius/source.height);
                }
                scale.value = Math.max(.65, Math.min(w, h) * ctx.pixelRatio / 810);
                camera.aspect = w / h;
                camera.updateProjectionMatrix();
            },
            renderAt,
            stats: () => ({ arms: g.arms, stars: tier.stars + bright.geometry.attributes.position.count, background: tier.sky }),
            dispose() {
                stop();
                for (const resource of owned) resource.dispose();
                renderer.dispose();
            },
        };
    },
};
