// Renderer, sky, lighting, floor and post-processing.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { makeConcrete, makeNoiseTexture } from './textures.js';

// Every lit material: keep what it writes into the HDR target finite and within reason. A point
// light mirrored in something very smooth (a glass table top) can reach values past what a half
// float holds; that one sample comes out as infinity and the bloom pass smears it over a third of
// the screen (a white flash that comes and goes as the highlight crosses a pixel).
export const HDR_MAX = 24;

// times of day. sky / light: [elevation, azimuth] in degrees (azimuth from -Z toward +X); at night
// the directional light is the moon while the sky's own sun sits below the horizon.
const ENVS = {
  day: {
    sky: [21, 68], light: [21, 68], turbidity: 7.5, rayleigh: 1.9, gain: 0.34, night: 0, clouds: 0.52,
    disc: [1.0, 0.86, 0.66], sun: [1.0, 0.82, 0.62], sunI: 5.2,
    hemiSky: [0.55, 0.66, 0.85], hemiGround: [0.22, 0.19, 0.16], hemiI: 0.55,
    fog: [0.5, 0.48, 0.45], fogK: 0.8, fogD: 0.0105, exposure: 0.8, env: 1, glare: 1,
  },
  dusk: {
    sky: [3.5, 112], light: [7, 112], turbidity: 9, rayleigh: 3.2, gain: 0.3, night: 0.25, clouds: 0.6,
    disc: [1.0, 0.62, 0.36], sun: [1.0, 0.56, 0.32], sunI: 2.1,
    hemiSky: [0.42, 0.46, 0.72], hemiGround: [0.2, 0.15, 0.13], hemiI: 0.36,
    fog: [0.42, 0.33, 0.34], fogK: 0.6, fogD: 0.012, exposure: 0.95, env: 0.6, glare: 0.7,
  },
  night: {
    sky: [-14, 200], light: [48, -38], turbidity: 4, rayleigh: 1.2, gain: 0.34, night: 1, clouds: 0.35,
    // (a film night: moonlight strong enough to read the ground by and to throw shadows, the eye
    // opened up; rooms with their lamps on are stopped back down by the mission's exposure)
    disc: [0.78, 0.86, 1.0], sun: [0.56, 0.69, 1.0], sunI: 1.3,
    hemiSky: [0.22, 0.3, 0.5], hemiGround: [0.07, 0.072, 0.085], hemiI: 0.46,
    fog: [0.03, 0.04, 0.062], fogK: 1, fogD: 0.013, exposure: 1.5, env: 1, glare: 0,
  },
};
if (!THREE.ShaderChunk.opaque_fragment.includes('HDR_GUARD')) {
  THREE.ShaderChunk.opaque_fragment += /* glsl */ `
  // HDR_GUARD
  gl_FragColor.rgb = min( gl_FragColor.rgb, vec3( ${HDR_MAX.toFixed(1)} ) );
  if ( ! ( gl_FragColor.r + gl_FragColor.g + gl_FragColor.b >= 0.0 ) ) gl_FragColor.rgb = vec3( 0.0 );
  `;
}

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

// Scalable ambient obscurance from the depth buffer (normals reconstructed from depth), half resolution.
const AOShader = {
  uniforms: {
    tDepth: { value: null },
    uProj: { value: new THREE.Matrix4() },
    uProjInv: { value: new THREE.Matrix4() },
    uRes: { value: new THREE.Vector2() },
    uRadius: { value: 0.42 },
    uIntensity: { value: 1.0 },
  },
  vertexShader: QUAD_VERT,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDepth;
    uniform mat4 uProj, uProjInv;
    uniform vec2 uRes;
    uniform float uRadius, uIntensity;
    varying vec2 vUv;
    vec3 viewPos(vec2 uv) {
      float d = texture2D(tDepth, uv).x;
      vec4 v = uProjInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
      return v.xyz / v.w;
    }
    void main() {
      float d0 = texture2D(tDepth, vUv).x;
      if (d0 >= 0.99999) { gl_FragColor = vec4(1.0, 1.0, 0.0, 1.0); return; }
      vec3 p = viewPos(vUv);
      // normal from the nearer of the left/right and up/down neighbours (keeps edges clean)
      vec2 px = 1.0 / uRes;
      vec3 pr = viewPos(vUv + vec2(px.x, 0.0)), pl = viewPos(vUv - vec2(px.x, 0.0));
      vec3 pu = viewPos(vUv + vec2(0.0, px.y)), pd = viewPos(vUv - vec2(0.0, px.y));
      vec3 dx = abs(pr.z - p.z) < abs(p.z - pl.z) ? pr - p : p - pl;
      vec3 dy = abs(pu.z - p.z) < abs(p.z - pd.z) ? pu - p : p - pd;
      vec3 n = normalize(cross(dx, dy));
      // kernel radius in uv, clamped so close-up geometry (the weapon) stays cheap and tight
      float rUv = min(uRadius * uProj[1][1] * 0.5 / max(0.05, -p.z), 0.09);
      float radius = rUv * 2.0 * (-p.z) / uProj[1][1]; // effective world radius after clamping
      float r2 = radius * radius;
      float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      float occ = 0.0;
      const int N = 10;
      float aspect = uRes.y / uRes.x;
      for (int i = 0; i < N; i++) {
        float fi = float(i);
        float ang = (fi + noise) * 2.3999632;
        float rr = sqrt((fi + 0.5) / float(N)) * rUv;
        vec2 suv = vUv + vec2(cos(ang) * aspect, sin(ang)) * rr;
        vec3 v = viewPos(suv) - p;
        float vv = dot(v, v);
        float vn = dot(v, n) - 0.012 * (-p.z) * 0.06 - 0.002;
        float f = max(r2 - vv, 0.0);
        occ += f * f * f * max(vn / (0.0001 + vv), 0.0);
      }
      float ao = max(0.0, 1.0 - occ * (5.0 / (float(N) * r2 * r2 * r2)) * uIntensity * radius);
      gl_FragColor = vec4(ao, -p.z * 0.01, 0.0, 1.0);
    }
  `,
};

// depth-aware separable blur for the AO buffer (r = ao, g = linear depth / 100)
const AOBlurShader = {
  uniforms: { tAO: { value: null }, uDir: { value: new THREE.Vector2() } },
  vertexShader: QUAD_VERT,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tAO;
    uniform vec2 uDir;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tAO, vUv);
      float sum = c.r * 0.3, wsum = 0.3;
      for (int i = -3; i <= 3; i++) {
        if (i == 0) continue;
        vec4 s = texture2D(tAO, vUv + uDir * float(i));
        float w = (0.22 - abs(float(i)) * 0.045) * max(0.0, 1.0 - abs(s.g - c.g) / (0.03 * c.g + 0.0004));
        sum += s.r * w; wsum += w;
      }
      gl_FragColor = vec4(sum / wsum, c.g, 0.0, 1.0);
    }
  `,
};

const CompositeShader = {
  uniforms: { tColor: { value: null }, tAO: { value: null }, uAO: { value: 1.0 } },
  vertexShader: QUAD_VERT,
  fragmentShader: /* glsl */ `
    uniform sampler2D tColor, tAO;
    uniform float uAO;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tColor, vUv);
      // last line of defence for materials with their own shaders (sky, particles): no infinities
      // or NaNs may reach the bloom
      c.rgb = min(c.rgb, vec3(${HDR_MAX.toFixed(1)}));
      if (!(c.r + c.g + c.b >= 0.0)) c.rgb = vec3(0.0);
      float ao = mix(1.0, texture2D(tAO, vUv).r, uAO);
      // slight colour bleed so occluded areas don't go grey
      gl_FragColor = vec4(c.rgb * mix(vec3(ao), vec3(1.0), min(c.rgb * 0.12, vec3(1.0))), 1.0);
    }
  `,
};

class CompositePass extends Pass {
  constructor() {
    super();
    this.material = new THREE.ShaderMaterial({ ...CompositeShader, uniforms: THREE.UniformsUtils.clone(CompositeShader.uniforms), depthTest: false, depthWrite: false });
    this.quad = new FullScreenQuad(this.material);
    this.needsSwap = true;
  }
  render(renderer, writeBuffer) {
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
}

// tone mapping + output transform + lens / film treatment in a single pass
const FinalShader = {
  name: 'FinalShader',
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uExposure: { value: 0.8 },
    uAberration: { value: 0.0011 },
    uVignette: { value: 0.85 },
    uGrain: { value: 0.04 },
    uPunch: { value: 0 }, // brief radial distortion when firing
    uSlowmo: { value: 0 },
    uPx: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
    uSharp: { value: 0.3 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime, uExposure, uAberration, uVignette, uGrain, uPunch, uSlowmo, uSharp;
    uniform vec2 uPx;
    varying vec2 vUv;
    float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
    vec3 RRTAndODTFit(vec3 v) {
      vec3 a = v * (v + 0.0245786) - 0.000090537;
      vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
      return a / b;
    }
    vec3 aces(vec3 color) {
      const mat3 inM = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
      const mat3 outM = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
      color *= uExposure / 0.6;
      color = outM * RRTAndODTFit(inM * color);
      return clamp(color, 0.0, 1.0);
    }
    vec3 toSRGB(vec3 c) { return mix(pow(c, vec3(0.41666)) * 1.055 - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308)))); }
    void main() {
      vec2 c = vUv - 0.5;
      float r2 = dot(c, c);
      vec2 uv = vUv - c * r2 * uPunch;
      vec2 off = c * (uAberration * (0.4 + r2 * 3.0) + uPunch * 0.006);
      vec3 col;
      col.r = texture2D(tDiffuse, uv + off).r;
      col.g = texture2D(tDiffuse, uv).g;
      col.b = texture2D(tDiffuse, uv - off).b;
      // sharpen: steepen edges toward the four neighbours' range and never past it, so there are no
      // halos (and a pixel brighter than everything round it is left alone). Buys back the detail
      // the dynamic resolution gives away.
      vec3 nb0 = texture2D(tDiffuse, uv + vec2(uPx.x, 0.0)).rgb, nb1 = texture2D(tDiffuse, uv - vec2(uPx.x, 0.0)).rgb;
      vec3 nb2 = texture2D(tDiffuse, uv + vec2(0.0, uPx.y)).rgb, nb3 = texture2D(tDiffuse, uv - vec2(0.0, uPx.y)).rgb;
      vec3 lo = min(min(nb0, nb1), min(nb2, nb3)), hi = max(max(nb0, nb1), max(nb2, nb3));
      vec3 sh = col + (col * 4.0 - nb0 - nb1 - nb2 - nb3) * uSharp;
      col = clamp(sh, min(lo, col), max(hi, col));
      float v = 1.0 - smoothstep(0.18, 0.95, r2 * 1.9) * uVignette;
      col *= v;
      col = toSRGB(aces(col));
      // filmic split-tone: cool shadows, warm highlights (display space)
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(col, col * vec3(0.94, 1.0, 1.07), (1.0 - smoothstep(0.0, 0.45, l)) * 0.55);
      col = mix(col, col * vec3(1.05, 1.0, 0.93), smoothstep(0.5, 1.0, l) * 0.5);
      // slow-motion: drain a little colour, lift contrast
      col = mix(col, mix(vec3(l), col, 0.72) * 1.04, uSlowmo);
      float g = hash(gl_FragCoord.xy + fract(uTime) * 311.7) - 0.5;
      col += g * uGrain * (1.15 - l * 0.6);
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export class Gfx {
  constructor(canvas) {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    this.renderer = renderer;
    this.maxPixelRatio = Math.min(window.devicePixelRatio, 1.5);
    this.pixelRatio = Math.min(this.maxPixelRatio, 1.25);
    this.adaptive = true;
    this.sharpen = 0.3;
    this._ft = 16.7;
    this._adaptT = 0;
    renderer.setPixelRatio(this.pixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.NoToneMapping; // done in the final pass
    this.exposure = 0.8;
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();
    this.scene = scene;
    const camera = new THREE.PerspectiveCamera(74, window.innerWidth / window.innerHeight, 0.025, 900);
    camera.rotation.order = 'YXZ';
    this.camera = camera;
    scene.add(camera); // viewmodel is parented to the camera

    this.noiseTex = makeNoiseTexture(256);
    this._buildSky();
    this._buildLights();
    this._buildFloor();
    this._buildPost();
    window.addEventListener('resize', () => this.resize());
  }

  _patchSky(sky, gain) {
    const m = sky.material;
    m.uniforms.uGain = { value: gain };
    m.uniforms.uHaze = { value: new THREE.Color(0.5, 0.48, 0.45) };
    m.uniforms.uNight = { value: 0 }; // 0 day .. 1 night: sky glow, stars, moon
    m.uniforms.uMoonDir = { value: new THREE.Vector3(0, 1, 0) };
    m.uniforms.uDisc = { value: new THREE.Color(1.0, 0.86, 0.66) };
    m.fragmentShader = m.fragmentShader
      .replace('uniform float showSunDisc;', `uniform float showSunDisc;
uniform float uGain;
uniform vec3 uHaze;
uniform float uNight;
uniform vec3 uMoonDir;
uniform vec3 uDisc;
float skHash( vec3 p ) { p = fract( p * 0.3183099 + 0.1 ); p *= 17.0; return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) ); }`)
      .replace(
        'gl_FragColor = vec4( texColor, 1.0 );',
        `texColor = texColor * uGain;
         // soft shoulder: the halo around the sun stays readable instead of washing out the screen
         vec3 skHi = max( texColor - 0.95, 0.0 );
         texColor = min( texColor, vec3( 0.95 ) ) + skHi / ( 1.0 + skHi * 2.4 );
         // dissolve the horizon into the ground fog so the floor has no hard edge against the sky
         float hz = 1.0 - smoothstep( 0.0, 0.11, direction.y );
         if ( uNight > 0.0 ) {
           // night: what is left of the sky's own glow, stars, and the moon with its halo
           float up = clamp( direction.y, 0.0, 1.0 );
           texColor += uNight * mix( vec3( 0.020, 0.026, 0.040 ), vec3( 0.004, 0.007, 0.016 ), sqrt( up ) );
           vec3 sp = direction * 430.0;
           vec3 sc = floor( sp );
           float st = skHash( sc );
           // (small round points of uneven size, not the squares of the grid they are dealt on)
           float tw = smoothstep( 0.9968, 1.0, st ) * ( 0.2 + 0.8 * skHash( sc + 7.0 ) ) * smoothstep( 0.46, 0.08, length( fract( sp ) - 0.5 ) );
           texColor += uNight * tw * vec3( 0.75, 0.82, 1.0 ) * 0.7 * smoothstep( 0.03, 0.3, direction.y );
           float cm = dot( direction, uMoonDir );
           texColor += uNight * uDisc * ( smoothstep( 0.99955, 0.9998, cm ) * 2.4 + pow( max( cm, 0.0 ), 900.0 ) * 0.10 + pow( max( cm, 0.0 ), 40.0 ) * 0.012 ) * showSunDisc;
         }
         texColor = mix( texColor, uHaze * ( 0.75 + 0.38 * pow( max( cosTheta, 0.0 ), 8.0 ) * ( 1.0 - uNight ) ), hz * hz );
         // the disc itself: small, warm and bright enough to bloom a little
         texColor += uDisc * smoothstep( 0.99965, 0.99988, cosTheta ) * 5.0 * showSunDisc * ( 1.0 - uNight );
         gl_FragColor = vec4( texColor, 1.0 );`
      );
    m.needsUpdate = true;
  }

  _buildSky() {
    const sky = new Sky();
    sky.scale.setScalar(4500);
    this._patchSky(sky, 0.34);
    const u = sky.material.uniforms;
    u.turbidity.value = 7.5;
    u.rayleigh.value = 1.9;
    u.mieCoefficient.value = 0.0065;
    u.mieDirectionalG.value = 0.82;
    if (u.cloudCoverage) {
      u.cloudCoverage.value = 0.52;
      u.cloudDensity.value = 0.55;
      u.cloudElevation.value = 0.55;
    }
    // low late-afternoon sun, front-right of the player's initial facing (-Z)
    const elevation = 21;
    const azimuth = 68; // degrees from -Z (initial view direction) toward +X
    const phi = THREE.MathUtils.degToRad(90 - elevation);
    const theta = THREE.MathUtils.degToRad(180 - azimuth);
    this.sunDir = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
    u.sunPosition.value.copy(this.sunDir);
    this.sky = sky;
    this.scene.add(sky);

    this.skySun = this.sunDir.clone(); // where the sky's own sun is (the light may be the moon)
    this.sunGlare = 1; // how much looking toward the sun stops the eye down (0 indoors and at night)
    this.envPreset = 'day';
    this._bakeEnv();
    this.scene.environmentIntensity = 1.0;

    this.fogColor = new THREE.Color(0.5, 0.48, 0.45).multiplyScalar(0.8);
    this.scene.fog = new THREE.FogExp2(this.fogColor, 0.0105);
  }

  // image based lighting from the sky itself (sun disc removed: it only produces fireflies)
  _bakeEnv() {
    const u = this.sky.material.uniforms;
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    const envSky = new Sky();
    envSky.scale.setScalar(4500);
    this._patchSky(envSky, 0.34);
    for (const k in u) {
      const v = u[k].value;
      envSky.material.uniforms[k].value = v && v.clone ? v.clone() : v;
    }
    if (envSky.material.uniforms.showSunDisc) envSky.material.uniforms.showSunDisc.value = 0;
    envScene.add(envSky);
    // a dark ground half so undersides don't glow with sky light
    const ground = new THREE.Mesh(new THREE.CircleGeometry(4000, 24), new THREE.MeshBasicMaterial({ color: 0x1b1a18 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -2;
    envScene.add(ground);
    const prevTM = this.renderer.toneMapping;
    const prevRT = this.renderer.getRenderTarget();
    this.renderer.toneMapping = THREE.NoToneMapping;
    const old = this.envRT;
    this.envRT = pmrem.fromScene(envScene, 0, 1, 5000);
    this.renderer.toneMapping = prevTM;
    this.renderer.setRenderTarget(prevRT);
    this.scene.environment = this.envRT.texture;
    if (old) old.dispose();
    pmrem.dispose();
    envSky.material.dispose();
    ground.geometry.dispose();
    ground.material.dispose();
  }

  /**
   * Time of day: 'day' (late afternoon sun), 'dusk' (sun on the horizon) or 'night' (moon, stars).
   * Sets the sky, the directional light, the fill, the fog and the base exposure, and re-bakes
   * the sky lighting. envBase / hemiBase / exposureBase are what the level should scale from.
   */
  setEnv(preset = 'day') {
    const E = ENVS[preset] || ENVS.day;
    this.envPreset = ENVS[preset] ? preset : 'day';
    const u = this.sky.material.uniforms;
    const dir = (el, az, out) => out.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - el), THREE.MathUtils.degToRad(180 - az));
    dir(E.sky[0], E.sky[1], this.skySun);
    dir(E.light[0], E.light[1], this.sunDir);
    u.sunPosition.value.copy(this.skySun);
    u.turbidity.value = E.turbidity;
    u.rayleigh.value = E.rayleigh;
    u.uGain.value = E.gain;
    u.uNight.value = E.night;
    u.uMoonDir.value.copy(this.sunDir);
    u.uDisc.value.setRGB(...E.disc);
    u.uHaze.value.setRGB(...E.fog);
    if (u.cloudCoverage) u.cloudCoverage.value = E.clouds;
    this.sun.color.setRGB(...E.sun);
    this.sun.intensity = E.sunI;
    this.hemi.color.setRGB(...E.hemiSky);
    this.hemi.groundColor.setRGB(...E.hemiGround);
    this.hemi.intensity = this.hemiBase = E.hemiI;
    this.fogColor.setRGB(...E.fog).multiplyScalar(E.fogK);
    this.scene.fog.color.copy(this.fogColor);
    this.scene.fog.density = E.fogD;
    this.exposure = this.exposureBase = E.exposure;
    this.scene.environmentIntensity = this.envBase = E.env;
    this.sunGlare = E.glare;
    this._bakeEnv();
    this.followShadow(this.sun.target.position);
    return this;
  }

  _buildLights() {
    const sun = new THREE.DirectionalLight(new THREE.Color(1.0, 0.82, 0.62), 5.2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    const s = 20;
    sun.shadow.camera.left = -s;
    sun.shadow.camera.right = s;
    sun.shadow.camera.top = s;
    sun.shadow.camera.bottom = -s;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 160;
    sun.shadow.bias = -0.00025;
    sun.shadow.normalBias = 0.02;
    sun.shadow.radius = 2.2;
    this.sun = sun;
    this.scene.add(sun);
    this.scene.add(sun.target);
    // cool sky fill from above/behind to keep shadow sides readable
    const fill = new THREE.HemisphereLight(new THREE.Color(0.55, 0.66, 0.85), new THREE.Color(0.22, 0.19, 0.16), 0.55);
    this.scene.add(fill);
    this.hemi = fill;
  }

  _buildFloor() {
    const tex = makeConcrete(1024, 7);
    const tile = 4; // metres per slab
    const size = 700;
    for (const t of [tex.map, tex.normalMap, tex.roughnessMap]) t.repeat.set(size / tile, size / tile);
    const mat = new THREE.MeshStandardMaterial({
      map: tex.map,
      normalMap: tex.normalMap,
      normalScale: new THREE.Vector2(1.1, 1.1),
      roughnessMap: tex.roughnessMap,
      roughness: 1,
      metalness: 0,
      envMapIntensity: 1.0,
    });
    const noiseTex = this.noiseTex;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uNoise = { value: noiseTex };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(position, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nuniform sampler2D uNoise;\nfloat gWet;')
        .replace(
          '#include <map_fragment>',
          /* glsl */ `#include <map_fragment>
          {
            // large scale variation to break the tiling + damp patches that catch the sky
            vec4 n1 = texture2D(uNoise, vWPos.xz * 0.0131);
            vec4 n2 = texture2D(uNoise, vWPos.xz * 0.0043 + 0.37);
            vec4 n3 = texture2D(uNoise, vWPos.xz * 0.071 + 0.11);
            diffuseColor.rgb *= mix(0.7, 1.14, n1.r) * mix(0.84, 1.1, n2.g);
            diffuseColor.rgb *= mix(vec3(1.0), vec3(1.05, 0.99, 0.9), n2.b);
            float w = n1.b * 0.62 + n2.r * 0.3 + n3.g * 0.16;
            gWet = smoothstep(0.585, 0.665, w);
            float damp = smoothstep(0.46, 0.6, w);
            diffuseColor.rgb *= mix(1.0, 0.6, damp * 0.7);
          }`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, 0.05, gWet * 0.9);`
        )
        .replace(
          '#include <normal_fragment_maps>',
          /* glsl */ `#include <normal_fragment_maps>
          normal = normalize(mix(normal, nonPerturbedNormal, gWet * 0.9));`
        );
    };
    const geo = new THREE.PlaneGeometry(size, size, 1, 1);
    geo.rotateX(-Math.PI / 2);
    const floor = new THREE.Mesh(geo, mat);
    floor.receiveShadow = true;
    floor.name = 'floor';
    this.floor = floor;
    this.scene.add(floor);
  }

  _buildPost() {
    const r = this.renderer;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    // 1) the scene renders once into a multisampled HDR target with a depth texture
    this.sceneRT = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(size.x, size.y),
    });
    // 2) half-res ambient occlusion from that depth
    const hw = Math.max(2, size.x >> 1), hh = Math.max(2, size.y >> 1);
    const aoOpts = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.aoRT = new THREE.WebGLRenderTarget(hw, hh, aoOpts);
    this.aoRT2 = new THREE.WebGLRenderTarget(hw, hh, aoOpts);
    const mk = (sh) => new THREE.ShaderMaterial({ ...sh, uniforms: THREE.UniformsUtils.clone(sh.uniforms), depthTest: false, depthWrite: false });
    this.aoMat = mk(AOShader);
    this.aoBlurMat = mk(AOBlurShader);
    this.aoQuad = new FullScreenQuad(this.aoMat);
    this.aoBlurQuad = new FullScreenQuad(this.aoBlurMat);
    this.aoEnabled = true;

    // 3) composite -> bloom -> tone map / grade, on plain (non multisampled) buffers
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, depthBuffer: false });
    const composer = new EffectComposer(r, rt);
    this.composer = composer;
    this.compositePass = new CompositePass();
    composer.addPass(this.compositePass);
    const bloom = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.2, 0.7, 1.35);
    // what feeds the bloom: a soft knee instead of a hard threshold, and no single pixel may carry
    // more than a few times white, so a glint gives a glint's worth of glow and nothing pumps
    bloom.materialHighPassFilter.fragmentShader = /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform float luminosityThreshold;
      varying vec2 vUv;
      void main() {
        vec3 c = min(texture2D(tDiffuse, vUv).rgb, vec3(5.0));
        float v = dot(c, vec3(0.2126, 0.7152, 0.0722));
        float k = smoothstep(luminosityThreshold, luminosityThreshold + 1.2, v);
        gl_FragColor = vec4(c * k, 1.0);
      }
    `;
    bloom.materialHighPassFilter.needsUpdate = true;
    this.bloom = bloom;
    composer.addPass(bloom);
    const final = new ShaderPass(FinalShader);
    this.final = final;
    composer.addPass(final);
    this.gtao = { enabled: true }; // kept for the quality toggle
  }

  setQuality({ ao = true, bloom = true } = {}) {
    this.aoEnabled = ao;
    this.gtao.enabled = ao;
    this.bloom.enabled = bloom;
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const r = this.renderer;
    r.setPixelRatio(this.pixelRatio);
    r.setSize(w, h, false);
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    this.sceneRT.setSize(size.x, size.y);
    const hw = Math.max(2, size.x >> 1), hh = Math.max(2, size.y >> 1);
    this.aoRT.setSize(hw, hh);
    this.aoRT2.setSize(hw, hh);
    this.composer.setPixelRatio(this.pixelRatio);
    this.composer.setSize(w, h);
    if (this.final) {
      this.final.uniforms.uPx.value.set(1 / size.x, 1 / size.y);
      // the lower the render resolution, the more there is to win back
      this.final.uniforms.uSharp.value = this.sharpen * THREE.MathUtils.clamp(1.6 - this.pixelRatio * 0.6, 0.7, 1.25);
    }
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // dynamic resolution: trade pixels for frame rate, slowly and with hysteresis
  _adapt(rdt) {
    if (!this.adaptive) return;
    this._ft += (rdt * 1000 - this._ft) * 0.06;
    this._adaptT += rdt;
    if (this._adaptT < 1.2) return;
    this._adaptT = 0;
    let pr = this.pixelRatio;
    if (this._ft > 21 && pr > 0.7) pr = Math.max(0.7, pr - (this._ft > 30 ? 0.2 : 0.1));
    else if (this._ft < 17.4 && pr < this.maxPixelRatio) pr = Math.min(this.maxPixelRatio, pr + 0.05);
    if (Math.abs(pr - this.pixelRatio) > 0.001) {
      this.pixelRatio = pr;
      this.resize();
    }
  }

  // keep the shadow frustum centred on the player (snapped to texels to avoid shimmer)
  followShadow(center) {
    const sun = this.sun;
    const d = 70;
    const texel = 40 / 4096;
    const cx = Math.round(center.x / texel) * texel;
    const cz = Math.round(center.z / texel) * texel;
    sun.target.position.set(cx, 0, cz);
    sun.position.set(cx + this.sunDir.x * d, this.sunDir.y * d, cz + this.sunDir.z * d);
    sun.target.updateMatrixWorld();
  }

  render(rdt, time) {
    const r = this.renderer;
    const u = this.final.uniforms;
    // (before drawing: a change of resolution empties the canvas, and doing it after the frame was
    // drawn showed one black frame every time the dynamic resolution stepped)
    this._adapt(rdt);
    u.uTime.value = time;
    // eye adaptation: stop down when looking toward the sun
    this.camera.getWorldDirection(_tmp);
    // (only where the sun can be seen: under a roof, or at night, turning the head must not dim the room)
    const toward = THREE.MathUtils.smoothstep(_tmp.dot(this.sunDir), 0.35, 0.97) * this.sunGlare * (1 - (this.indoor || 0));
    this._sunAdapt = (this._sunAdapt ?? 0) + (toward - (this._sunAdapt ?? 0)) * Math.min(1, rdt * 2.2);
    u.uExposure.value = this.exposure * (1 - 0.3 * this._sunAdapt);
    u.uPunch.value *= Math.exp(-rdt * 14);
    this.sky.position.copy(this.camera.getWorldPosition(_tmp));

    r.setRenderTarget(this.sceneRT);
    r.render(this.scene, this.camera);

    if (this.aoEnabled) {
      const a = this.aoMat.uniforms;
      a.tDepth.value = this.sceneRT.depthTexture;
      a.uProj.value.copy(this.camera.projectionMatrix);
      a.uProjInv.value.copy(this.camera.projectionMatrixInverse);
      a.uRes.value.set(this.aoRT.width, this.aoRT.height);
      r.setRenderTarget(this.aoRT);
      this.aoQuad.render(r);
      const b = this.aoBlurMat.uniforms;
      b.tAO.value = this.aoRT.texture;
      b.uDir.value.set(1 / this.aoRT.width, 0);
      r.setRenderTarget(this.aoRT2);
      this.aoBlurQuad.render(r);
      b.tAO.value = this.aoRT2.texture;
      b.uDir.value.set(0, 1 / this.aoRT.height);
      r.setRenderTarget(this.aoRT);
      this.aoBlurQuad.render(r);
    }
    const c = this.compositePass.material.uniforms;
    c.tColor.value = this.sceneRT.texture;
    c.tAO.value = this.aoRT.texture;
    c.uAO.value = this.aoEnabled ? 1 : 0;
    this.composer.render(rdt);
  }
}
const _tmp = new THREE.Vector3();
