// All lengths are in units of the optical radius of the disk.
const tau = Math.PI * 2;
const targetRadius = .462;
const { sin, cos, exp, log, sqrt, pow, max, min } = Math;

function morphology(rng) {
    const n = rng();
    const arms = n < .42 ? 2 : n < .84 ? 3 : 4;
    const pitch = (2.78 + rng() * .78 - (arms - 2) * .39) * (rng() < .5 ? -1 : 1);
    const bulge = .141 + .059 * rng();
    const phase = tau * rng();
    const bend = tau * rng();
    const offset = [rng() * 220, rng() * 220];
    const twist = r => pitch * .5 * log(1 + r * r / .018) + .122 * sin(9 * r + bend);
    const locus = (r, arm) => twist(r) + phase + arm * tau / arms;
    return { arms, pitch, bulge, phase, bend, offset, locus };
}

// The spiral density wave carries gas and young stars. Its shear stays bounded
// even on a display that runs for days. Older populations orbit through it.
const motion = `
uniform vec2 spin;
float angleAt(float r) { return spin.x + spin.y / (.26 + r); }
mat2 rot(float a) {
    float c = cos(a), s = sin(a);
    return mat2(c,s,-s,c);
}
`;

const noise = `
uniform sampler2D grains;
float n(vec2 p) { return texture2D(grains,p*(1./256.)).r - .5; }
`;

const turbulence=`
float fbm(vec2 q) {
    mat2 m = mat2(1.62,1.23,-1.23,1.62);
    float v = n(q);
    q = m*q; v += .62*n(q);
    q = m*q; v += .42*n(q);
    q = m*q; v += .29*n(q);
    q = m*q; v += .20*n(q);
    q = m*q; v += .14*n(q);
    q = m*q; v += .095*n(q);
    return v;
}
float bell(float v) { return exp(-v*v); }`;

// Precompute emissivity and optical depth in the rest frame of the spiral.
// Wind a second noise domain around it to stretch the clouds into filaments.
const nursery = `
uniform float arms, pitch, bulge, phase, bend;
uniform vec2 offset;
varying vec2 xy;
${motion}
${noise}
${turbulence}
void main(){
    vec2 p = xy;
    float r = length(p);
    if(r>1.23) { gl_FragColor=vec4(0.); return; }
    float w = pitch*.5*log(1.+r*r/.018) + .122*sin(9.*r+bend);
    vec2 u = rot(-w)*p;
    vec2 v = rot(-w*.52)*p;
    float swirl = fbm(p*4.5+offset.yx);
    float f = fbm(offset + v*8.+.67*swirl);
    float g = fbm(offset + p*26.+1.3*f);
    float h = fbm(u*47.-offset+vec2(f,g)*1.45);
    float wisps = fbm(v*103.+offset+g*1.8);
    float local = .72*f+.57*g+.39*h+.255*wisps+.38*swirl;
    float rad = r + .061*f + .03*g + .105*swirl;
    float fade = (1.-smoothstep(.72,1.135,rad));
    float head = smoothstep(.34*bulge,1.5*bulge,r);
    float theta = atan(u.y,u.x)-phase + .29*f + .144*g + .071*h + .52*swirl;
    float d = sin(.5*arms*theta);
    float scale = mix(.59,.437,smoothstep(.12,.85,r)) * clamp(1. + .65*f+.42*swirl,.68,1.52);
    float ridge = bell(d/scale);
    float shoulder = bell(d/(1.78*scale));
    float body = (ridge*.52+shoulder*.48);
    float spur = bell(sin(.5*arms*(theta+1.14*f+.31*sin(16.*r+bend)+.44*swirl))/(.54*scale));
    float gas = mix(.35,body+.68*spur,head);
    float clouds = exp(1.37*local + .29*h + .27*wisps);
    float young = head * (.094+gas) * clouds * exp(-1.2*r) * fade;
    float old = exp(-3.1*r)*(.84+.48*gas)*exp(.71*local)*fade;
    float lane = theta - sign(pitch)*(.252+.123*f+.14*h+.072*wisps);
    float cut = sin(.5*arms*lane);
    float vein = sin(.5*arms*(lane-.234*sign(pitch)+.22*g+.21*f));
    float depth = (.098+.22*shoulder+1.63*bell(cut/(scale*.315))+
                   1.16*bell(vein/(scale*.185))) * exp(1.72*h+1.04*g+1.65*wisps+.51*f+1.13*swirl);
    depth *= smoothstep(.24*bulge,1.06*bulge,r)*fade*exp(-.94*r);
    float extinction = 1.-exp(-depth);
    float hot = smoothstep(.29,1.06,local+.31*g+.34*wisps+.26*h) * gas * fade * head;
    gl_FragColor = vec4(sqrt(young*.46),extinction,sqrt(old*.68),hot);
}`;

const disk = `
uniform sampler2D field;
uniform float bulge, tilt, approach;
varying vec2 xy;

${motion}
${noise}
void main(){
    float r=length(xy);
    if(r>1.235) discard;
    vec2 p=rot(-angleAt(r))*xy;
    vec2 uv=p/2.5+.5;
    vec4 a=texture2D(field,uv);
    // Integrate the thicker, faint stellar component on both sides of the midplane.
    vec2 ray=(cameraPosition.xy-xy)*(0.015/cameraPosition.z);
    vec2 top=xy+ray;
    vec2 bottom=xy-ray;
    vec4 front=texture2D(field,rot(-angleAt(length(top)))*top/2.5+.5,1.45);
    vec4 back=texture2D(field,rot(-angleAt(length(bottom)))*bottom/2.5+.5,1.45);
    vec4 soft=texture2D(field,uv,3.6);
    float grain=n(p*813.)+.55*n(p*1944.);
    grain*=1.-.66*smoothstep(.001,.006,length(fwidth(p)));
    float blue=a.r*a.r*.76+.12*(front.r*front.r+back.r*back.r);
    float old=a.b*a.b;
    float dust=a.g*.92+.16*front.g;
    float halo=soft.r*soft.r;
    float path=inversesqrt(.32+.68*tilt*tilt);
    vec3 diffuse=vec3(.32,.568,.882)*blue + mix(vec3(.477,.361,.284),vec3(.222,.244,.388),smoothstep(.17,.67,r))*old;
    diffuse+=vec3(.119,.195,.287)*halo;
    diffuse+=vec3(.366,.074,.147)*a.a*(.49+blue);
    diffuse*=1.+.23*grain;
    // The spheroid's isophotes are rounder than the disk.
    float impact = length(cross(cameraPosition,vec3(xy,0.)))/length(cameraPosition-vec3(xy,0.));
    float b=mix(impact,r,.097)/bulge;
    vec3 core=vec3(.34,.195,.093)*exp(-b*.954) +
              vec3(.54,.418,.249)*exp(-b*b*3.36) +
              vec3(.84,.79,.72)*exp(-b*b*64.);
    vec3 transmission=exp(-vec3(1.49,2.03,2.55)*dust*path);
    vec3 rgb=(diffuse*path+core)*transmission;
    rgb+=vec3(.152,.09,.068)*old*dust;
    rgb+=vec3(.059,.036,.021)*exp(-b*b*.84);
    rgb+=vec3(.055,.098,.132)*halo+vec3(.023,.039,.058)*front.r*front.r;
    rgb+=vec3(.042,.016,.012)*dust*exp(-1.26*r);
    // Apply a broad bloom in texture space, after absorption. Lower mips
    // integrate the light without a full-screen blur or another frame buffer.
    #if QUALITY > 0
        vec4 bloom=texture2D(field,uv,5.45);
        rgb+=vec3(.065,.076,.138)*bloom.r*bloom.r + vec3(.041,.018,.033)*bloom.a;
        #if QUALITY > 1
            vec4 rim=texture2D(field,uv,1.8);
            rgb+=vec3(.051,.013,.024)*rim.a + vec3(.018,.021,.023)*rim.r*rim.r;
        #endif
    #endif
    float opacity=clamp(3.*(halo+old)+dust+core.g,0.,1.);
    gl_FragColor=vec4(rgb*(1.-.342*approach),opacity)*(1.-smoothstep(.92,1.23,r));
}`;

// A warm photosphere has a much weaker blue channel. Hot associations have
// a narrow range of blue-white colours even across a wide temperature range.
function spectrum(k) {
    const t = k / 100;
    const unit = x => min(1,max(.02,x/255));
    const r = t <= 66 ? 1 : unit(329.7 * pow(t-60,-.1332));
    const g = t <= 66 ? unit(99.47 * log(t)-161.12) : unit(288.12 * pow(t-60,-.0755));
    const b = t >= 66 ? 1 : unit(138.52 * log(t-10)-305.04);
    return [r*r,g*g,b*b];
}

function makeKnots(shape,rng) {
    const {arms,locus}=shape;
    const knots=[];
    for(let j=0;j<155;j++){
        const r=j ? .215+.72*rng() : targetRadius;
        const a=locus(r,j%arms)+(j ? .32*(rng()+rng()-1) : -.04);
        knots.push({x:r*cos(a),y:r*sin(a),width:j ? .004+.017*rng() : .021});
    }
    return knots;
}

function makeCatalog(T, shape, rng, count, kind) {
    const xyz = new Float32Array(3*count);
    const tint = new Uint8Array(4*count);
    const size = new Float32Array(count);
    const normal = () => (rng()+rng()+rng()+rng()-2)*1.72;
    const {arms,locus,bulge,knots,palette} = shape;
    for(let i=0;i<count;i++){
        let x,y,z,k,brightness,s;
        const u=rng(), v=rng(), w=rng();
        if(kind==='cluster'){
            const c=knots[0];
            const a=locus(targetRadius,0)-.45;
            const spread=i<3 ? .004 : .004+v*.031;
            const along=normal()*spread;
            const out=normal()*spread*.56;
            x=c.x-sin(a)*along+cos(a)*out;
            y=c.y+cos(a)*along+sin(a)*out;
            z=.012+normal()*spread*.62;
            k=w<.12 ? 3500+2000*rng() : 7300+19000*rng();
            s=.83+2.37*pow(u,8);
            brightness=.14+.73*pow(u,6);
            if(i<3) {s=6.8-i*1.63; brightness=1; k=i ? 17500 : 8350;}
        } else if(kind==='sky'){
            x=u*2-1; y=v*2-1; z=.12+.88*rng();
            k=w<.26 ? 2900+3200*rng() : 5700+13100*rng();
            const mag=pow(rng(),7);
            s=.55+1.13*mag;
            brightness=.08+.52*mag+.13*rng();
            if(i<50) { s=2.3+4.1*rng(); brightness=.72+.28*rng(); }
        } else if(kind==='haze'){
            const j=i%knots.length, c=knots[j];
            x=c.x+normal()*c.width*.66; y=c.y+normal()*c.width*.66; z=.003+normal()*.004;
            k=(j%4===1 || i>=310) ? 18000 : 0;
            brightness=(j===0 ? .055 : .213)*(.32+.68*w);
            s=c.width*(2.+3.6*u)*(i>=310 ? .56 : 1.);
        } else {
            let r, a;
            if(u<.12) {
                const c=knots[Math.floor(pow(v,1.2)*knots.length)];
                x=c.x+normal()*c.width; y=c.y+normal()*c.width; z=normal()*.007;
                k=8600+20000*rng();
            } else if(u<.28) {
                const spread=bulge*(.15+.98*v);
                x=normal()*spread; y=normal()*spread; z=normal()*spread*.56;
                k=2900+3400*rng();
            } else {
                r=.058+.98*sqrt(v)*(.62+.45*rng());
                a=locus(r,Math.floor(rng()*arms))+normal()*(.123+.044/(.07+r));
                if(u>.815) a=tau*rng();
                x=cos(a)*r; y=sin(a)*r;
                z=normal()*(u>.815 ? .044 : .012+.015*(1-r));
                k=rng() < (u>.815 ? .57 : .21) ? 2550+3800*rng() : 5800+pow(rng(),1.5)*23500;
            }
            const rad=sqrt(x*x+y*y);
            const mag=pow(w,9);
            brightness=(.078+.28*mag)*min(1,max(.035,(1.12-rad)*4))*(u<.12 ? .82 : 1);
            s=.72+1.16*mag;
            if(w>.994) { s=1.94+pow(rng(),6)*3.35; brightness=.46+.5*rng(); }
            if(rad<.18) brightness*=.64;
            // Use the sign bit for the freely orbiting population.
            if((u>=.12 && u<.28) || u>.815) s=-s;
        }
        const color = palette[Math.round(k/50)];
        xyz[3*i]=x;
        xyz[3*i+1]=y;
        xyz[3*i+2]=z;
        tint[4*i]=color[0];
        tint[4*i+1]=color[1];
        tint[4*i+2]=color[2];
        tint[4*i+3]=Math.round(brightness*255);
        size[i]=s;
    }
    const geometry=new T.BufferGeometry();
    geometry.setAttribute('position',new T.BufferAttribute(xyz,3));
    geometry.setAttribute('flux',new T.BufferAttribute(tint,4,true));
    geometry.setAttribute('diameter',new T.BufferAttribute(size,1));
    return geometry;
}

const starVertex=`
attribute vec4 flux;
attribute float diameter;
uniform sampler2D field;
uniform vec2 drift;
uniform float orbit;
uniform float scale, exposure, focal, approach;
varying vec3 light;
varying float spike;
${motion}
void main(){
    float s=abs(diameter);
    light=flux.rgb*flux.a;
#ifdef CLUSTER
    vec3 p=position;
    p.xy=rot(angleAt(${targetRadius}))*p.xy;
    vec4 eye=modelViewMatrix*vec4(p,1.);
    gl_Position=projectionMatrix*eye;
    s*=scale*min(1.55,1.13/sqrt(-eye.z));
    light*=smoothstep(.12,1.3,1.12/-eye.z);
#elif defined(SKY)
    vec2 p=fract(position.xy*.5+.5+drift*position.z)*2.-1.;
    light*=1.-smoothstep(.97,1.,max(abs(p.x),abs(p.y)));
    gl_Position=vec4(p,0.,1.);
    s*=scale;
#else
    vec3 p=position;
    float r=length(p.xy);
    if(diameter<0.) p.xy=rot(orbit/(.245+r))*p.xy;
    float dust=textureLod(field,p.xy/2.5+.5,1.).g;
    p.xy=rot(angleAt(r))*p.xy;
    vec4 eye=modelViewMatrix*vec4(p,1.);
    gl_Position=projectionMatrix*eye;
    light*=smoothstep(.106,.312,-eye.z)*(1.-.29*approach);
    light*=1.-dust*(.91-.63*smoothstep(.0,.045,p.z));
    #ifdef HAZE
        gl_PointSize=clamp(s*focal/-eye.z,2.,248.);
        spike=position.x*18.+position.y*53.;
        return;
    #else
        float zoom=clamp(3.35/max(.1,-eye.z),.5,6.);
        s*=scale*min(1.65,sqrt(zoom));
        light*=exposure*min(1.7,pow(zoom,.63));
    #endif
#endif
    spike=smoothstep(2.,4.7,abs(diameter));
    // A minimum footprint softens subpixel crossings, preserving total flux.
    float width=max(1.24,s);
    gl_PointSize=width*(1.68+4.4*spike);
    light*=s*s/(width*width);
    spike=gl_PointSize/width;
}`;

const starFragment=`
varying vec3 light;
varying float spike;
#ifdef HAZE
${noise}
#endif
void main(){
    vec2 p=gl_PointCoord-.5;
#ifdef HAZE
    vec2 q=p+vec2(spike);
    float g=n(q*6.)+.62*n(q*16.)+.35*n(q*36.)+.24*n(q*87.);
    float r=length(p)+.086*g;
    float v=exp(-17.*r*r)*(.86+1.37*g)+.29*exp(-460.*(r-.209)*(r-.209));
    gl_FragColor=vec4(light*max(v,0.)*(1.-smoothstep(.34,.5,length(p))),1.);
#else
    p*=spike;
    float r=dot(p,p);
    float v=exp(-5.8*r);
    if(spike>1.7){
        float edge=1.-smoothstep(.32,.5,length(gl_PointCoord-.5));
        v+=edge*smoothstep(1.7,2.4,spike)*(.142*exp(-1.2*r)+.047*exp(-.35*r));
        if(spike>4.){
            vec2 q=abs(p);
            v+=edge*.252*exp(-24.*min(q.x,q.y)-.64*max(q.x,q.y));
        }
    }
    gl_FragColor=vec4(light*v,1.);
#endif
}`;

const sheetVertex=`
varying vec2 xy;

void main(){
    xy=position.xy;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
}`;
const screenVertex=`
varying vec2 xy;
void main(){
    xy=position.xy*1.25;
    gl_Position=vec4(position.xy,0.,1.);
}`;

// Three strata of an emission nebula. The cavities share their central
// ionising stars, but the fronts of dust and the arcs of gas have depth.
const shells=`
uniform vec2 offset;
varying vec2 xy;
${noise}
${turbulence}
void main(){
    float strip=(xy.y*.4+.5)*3.;
    float layer=floor(strip);
    vec2 p=vec2(xy.x*.8,fract(strip)*2.-1.);
    vec2 v=vec2(p.x,p.y-.19*p.x)*vec2(1.,1.28);
    vec2 seed=offset+vec2(17.,56.)*layer;
    float g=fbm(seed+v*3.17);
    float f=fbm(v*8.6+seed.yx+g*.93);
    float h=fbm(seed-v*17.8-vec2(f,g)*1.37);
    float i=fbm(seed+v*53.+g+h*1.78);
    float cloud=.61*g+.39*f+.28*h+.22*i;
    vec2 q=v+vec2(.261*cloud,.204*f+.103*h);
    float radius=length(q);
    float mask=(1.-smoothstep(.53,1.,length(p))) * bell(radius*1.38);
    float bay=length((q+vec2(.29,.015))*vec2(.61,1.36))-.186;
    float hole=min(length(q-vec2(.06,-.05))-.225,bay);
    hole=min(hole,length(q-vec2(.29,.107))-.141)-.137*f-.038*i;
    float edge=bell(hole*8.);
    float tendril=bell((hole+.077*h+.031*i)*37.);
    float wall=smoothstep(-.03,.05,hole+.074*i);
    float gas=exp(1.45*cloud+.45*i);
    vec3 col;
    float alpha;
    if(layer<.5){
        // Scattered light of the central cluster above the dusty disk.
        col=vec3(.036,.218,.305)*gas*(.36+bell(radius*3.8)) +
            vec3(.193,.328,.374)*(edge*.57+tendril*.51);
        alpha=.82;
    }else if(layer<1.5){
        col=vec3(.47,.066,.124)*(.22+wall*.59)*gas +
            vec3(.62,.304,.117)*(edge*.38+tendril*.76)*gas;
        alpha=.42*wall;
    }else{
        float vein=cloud+.124*i-.20*q.x-.193-.24*bell(radius*6.);
        float shadow=smoothstep(-.03,.196,vein);
        col=vec3(.099,.026,.059)*gas+vec3(.506,.208,.107)*bell(vein*16.)*wall;
        alpha=shadow*.94;
    }
    gl_FragColor=vec4(col*mask,alpha*mask);
}`;

const cloudVertex=`
uniform float longitude;
uniform float slice;
varying vec2 patchUV;
${motion}
void main(){
    float theta=longitude+angleAt(${targetRadius});
    float d=(slice-1.)*.018;
    float a=theta-.41;
    vec3 p=vec3(rot(theta)*vec2(${targetRadius},0.),.012);
    vec3 across=vec3(-sin(a),cos(a),0.);
    vec3 normal=vec3(cos(a),sin(a),0.);
    p+=.101*position.x*across;
    p+=.089*position.y*(vec3(0.,0.,.84)-.543*normal);
    p+=d*(.84*normal+vec3(0.,0.,.543));
    gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
    patchUV=vec2(uv.x,(uv.y+slice)/3.);
}`;
const cloudFragment=`
uniform sampler2D cloudAtlas;
varying vec2 patchUV;
void main(){
    vec4 nebula=texture2D(cloudAtlas,patchUV);
    #if QUALITY > 0
        nebula.rgb=mix(nebula.rgb,texture2D(cloudAtlas,patchUV,2.9).rgb,.123);
    #endif
    gl_FragColor=nebula;
}`;

const glowVertex=`
uniform float bulge;
varying vec2 p;
void main(){
    p=position.xy;
    vec4 center=modelViewMatrix*vec4(0.,0.,0.,1.);
    center.xy+=p*bulge*2.7;
    gl_Position=projectionMatrix*center;
}`;
const glowFragment=`
varying vec2 p;
void main(){
    float b=dot(p,p);
    vec3 glow=vec3(.078,.041,.029)*exp(-7.*b)+vec3(.091,.049,.019)*exp(-25.*b);
    gl_FragColor=vec4(glow,1.);
}`;

const sky=`
varying vec2 xy;
uniform vec2 drift;
${noise}
void main() {
    vec2 p=xy-drift;
    float neb=.55*n(p*2.2)+.32*n(p*5.)+.19*n(p*13.)+.13*n(p*27.);
    vec3 c=vec3(.009,.014,.035)+vec3(.017,.022,.044)*(.45+neb)*(1.22-.45*length(xy));
    gl_FragColor=vec4(c,1.);
}`;

function create(canvas,ctx){
    const {THREE:T,clock,rng,quality,pixelRatio} = ctx;
    const level=quality==='low' ? 0 : quality==='medium' ? 1 : 2;
    const count=[114000,242000,414000][level];
    const renderer=new T.WebGLRenderer({canvas,antialias:false,alpha:false,depth:false,stencil:false});
    renderer.setPixelRatio(pixelRatio);
    const scene=new T.Scene();
    const camera=new T.PerspectiveCamera(32,1,.01,30);
    const m=morphology(rng);
    const rollSign=rng()<.5 ? -1 : 1;
    const inclination=.537+.096*rng();
    const spin=new T.Vector2(), drift=new T.Vector2(), screen=new T.Vector2();
    const bytes=new Uint8Array(256*256);
    for(let i=0;i<bytes.length;i++) bytes[i]=rng()*256;
    const grains=new T.DataTexture(bytes,256,256,T.RedFormat);
    grains.wrapS=grains.wrapT=T.RepeatWrapping;
    grains.magFilter=grains.minFilter=T.LinearFilter;
    grains.needsUpdate=true;
    const res=[1024,2048,3072][level];
    const atlas=new T.WebGLRenderTarget(res,res,{
        depthBuffer:false,generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter
    });
    const uniforms={};
    for(const [key,value] of Object.entries({...m,grains,field:atlas.texture,spin,drift,orbit:0,
        scale:1,exposure:1,focal:1,tilt:1,approach:0})) uniforms[key]={value};
    function shader(vertexShader,fragmentShader,options={}){
        return new T.ShaderMaterial({vertexShader,fragmentShader,uniforms,defines:{QUALITY:level},
            depthWrite:false,depthTest:false,...options});
    }
    const screenQuad=new T.PlaneGeometry(2,2);
    function paint(target,fragment){
        const quad=new T.Mesh(screenQuad,shader(screenVertex,fragment));
        quad.frustumCulled=false;
        renderer.setRenderTarget(target);
        renderer.render(quad,camera);
        renderer.setRenderTarget(null);
        quad.material.dispose();
    }
    paint(atlas,nursery);
    const cloudSize=[256,512,768][level];
    const cloudMap=new T.WebGLRenderTarget(cloudSize,3*cloudSize,{
        depthBuffer:false,generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter
    });
    paint(cloudMap,shells);
    const longitude=m.locus(targetRadius,0)-.04;

    function layer(object){
        object.frustumCulled=false;
        object.renderOrder=scene.children.length;
        scene.add(object);
    }
    m.knots=makeKnots(m,rng);
    m.palette=Array.from({length:601},(_,i)=>{
        if(!i) return [255,31,74];
        return spectrum(max(2250,50*i)).map(x=>Math.round(255*x));
    });
    function points(kind,number){
        const mat=shader(starVertex,starFragment,{
            defines:{[kind.toUpperCase()]:1},transparent:true,blending:T.AdditiveBlending
        });
        layer(new T.Points(makeCatalog(T,m,rng,number,kind),mat));
    }
    layer(new T.Mesh(screenQuad,shader(screenVertex,sky)));
    points('sky',[3000,6600,10800][level]);
    layer(new T.Mesh(new T.PlaneGeometry(2.5,2.5),shader(sheetVertex,disk,{
        premultipliedAlpha:true,transparent:true
    })));
    layer(new T.Mesh(new T.PlaneGeometry(2,2),shader(glowVertex,glowFragment,{
        transparent:true,blending:T.AdditiveBlending
    })));
    points('haze',465);
    for(let slice=0;slice<3;slice++){
        const mat=shader(cloudVertex,cloudFragment,{
            uniforms:{...uniforms,slice:{value:slice},longitude:{value:longitude},cloudAtlas:{value:cloudMap.texture}},
            transparent:true,premultipliedAlpha:true,side:T.DoubleSide,forceSinglePass:true
        });
        layer(new T.Mesh(new T.PlaneGeometry(2,2),mat));
    }
    points('disk',count);
    points('cluster',[570,1240,2300][level]);

    renderer.compile(scene,camera);

    function resize(w,h){
        renderer.setSize(w,h,false);
        renderer.getDrawingBufferSize(screen);
        camera.aspect=w/h;
        const ratio=max(camera.aspect,1/camera.aspect);
        const span=max(2.18,1.46*ratio);
        camera.fov=360/Math.PI*Math.atan(span/(2*3.48*max(camera.aspect,1)));
        camera.updateProjectionMatrix();
        uniforms.focal.value=screen.y*.5*camera.projectionMatrix.elements[5];
        const unit=max(screen.x,screen.y)/1440;
        uniforms.scale.value=min(2.4,max(.63,pow(unit,.7)));
        uniforms.exposure.value=min(1.25,pow(unit,.44)*pow(242000/count,.71));
    }

    // Use an orbital dolly in logarithmic distance. The aim point follows a
    // particular moving nursery. A slower precession varies successive passes.
    const focus=new T.Vector3(), up=new T.Vector3(0,0,1);
    function renderAt(seconds){
        const t=ctx.reducedMotion ? seconds*.002 : seconds;
        const cycle=tau*t/96;
        const push=ctx.reducedMotion ? 0 : pow(.5-.5*cos(cycle),2.3);
        spin.set(.011*t,.083*sin(.034*t));
        const bearing=longitude+spin.x+spin.y/(targetRadius+.26);
        const sweep=.55*sin(cycle*.78+m.bend);
        const yaw=bearing + (.53+sweep)*(1-push) + .29*sin(cycle) + 1.223*push;
        const tilt=(inclination+.041*sin(cycle+.32))*(1-push)+.259*push;
        const distance=(3.48-.118*sin(cycle))*exp(-2.14*push);
        const side=sqrt(1-tilt*tilt);
        const roll=rollSign*((camera.aspect<1 ? Math.PI/2 : 0)+(.205+.081*sin(cycle-.23))*(1-.74*push));
        const travel=pow(push,1.1)*.875*targetRadius;
        focus.set(travel*cos(bearing),travel*sin(bearing),.009*push);
        camera.position.set(sin(yaw)*side,-cos(yaw)*side,tilt).multiplyScalar(distance).add(focus);
        camera.up.copy(up);
        camera.lookAt(focus);
        camera.rotateZ(roll);
        // Offset the nucleus to leave room for the foreshortened near arm.
        const shift=.125*(1-push);
        camera.projectionMatrix.elements[8]=-shift*sin(roll)/max(1,camera.aspect);
        camera.projectionMatrix.elements[9]=-shift*cos(roll)*min(1,camera.aspect);
        uniforms.tilt.value=tilt;
        uniforms.orbit.value=.0072*t;
        uniforms.approach.value=push;
        drift.set(.041*sin(yaw)+.045*push+.0016*t,.034*cos(yaw)+.056*push);
        renderer.render(scene,camera);
    }

    let handle=null,elapsed=0,origin=0;
    function frame(now){
        elapsed=(now-origin)/1000;
        renderAt(elapsed);
        handle=clock.requestFrame(frame);
    }
    function stop(){
        if(handle!==null) clock.cancelFrame(handle);
        handle=null;
    }
    return {
        start(){
            if(handle!==null) return;
            origin=clock.now()-elapsed*1000;
            handle=clock.requestFrame(frame);
        },
        stop, resize, renderAt,
        stats:()=>({stars:count,arms:m.arms,atlas:res}),
        dispose(){
            stop();
            for(const object of scene.children) {
                object.geometry.dispose();
                object.material.dispose();
            }
            scene.clear();
            cloudMap.dispose();
            atlas.dispose();
            grains.dispose();
            renderer.dispose();
        }
    };
}
export default {id:'galaxy',create};
