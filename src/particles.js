// CPU-simulated, GPU-instanced billboard particles. One draw call per system.
import * as THREE from 'three';

const VERT = /* glsl */ `
  attribute vec3 aPos;
  attribute vec3 aVel;
  attribute vec4 aData;   // size, alpha, rotation, stretch
  attribute vec4 aColor;  // rgb, softness
  varying vec2 vUv;
  varying vec4 vColor;
  varying float vAlpha;
  varying float vDepth;
  varying vec2 vSoftSeed;
  void main() {
    vec4 mv = viewMatrix * vec4(aPos, 1.0);
    vec2 corner = position.xy;
    float size = aData.x;
    vec2 offs;
    if (aData.w > 0.0) {
      vec3 vv = (viewMatrix * vec4(aVel, 0.0)).xyz;
      float l2 = length(vv.xy);
      vec2 dir = l2 > 1e-5 ? vv.xy / l2 : vec2(0.0, 1.0);
      float len = size * (1.0 + l2 * aData.w);
      offs = dir * corner.y * len + vec2(-dir.y, dir.x) * corner.x * size;
    } else {
      float c = cos(aData.z), s = sin(aData.z);
      offs = vec2(c * corner.x - s * corner.y, s * corner.x + c * corner.y) * size;
    }
    mv.xy += offs;
    gl_Position = projectionMatrix * mv;
    vUv = corner + 0.5;
    vColor = aColor;
    // alpha channel packs softness (fraction) and a stable per-particle seed (integer part)
    vSoftSeed = vec2(fract(aColor.a) / 0.98, floor(aColor.a) / 64.0);
    vAlpha = aData.y;
    vDepth = -mv.z;
  }
`;

const FRAG = /* glsl */ `
  uniform vec3 uLight;      // ambient + sun irradiance tint for lit particles
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uLit;
  uniform sampler2D uNoise;
  varying vec2 vUv;
  varying vec4 vColor;
  varying float vAlpha;
  varying float vDepth;
  varying vec2 vSoftSeed;
  void main() {
    vec2 p = vUv - 0.5;
    float r = length(p) * 2.0;
    if (r > 1.0) discard;
    float soft = vSoftSeed.x;
    float hard = smoothstep(1.0, 0.72, r);
    // soft particles are broken up by noise so smoke and spray read as wisps, not discs
    vec2 nuv = vUv * 0.21 + vec2(vSoftSeed.y * 7.31, vSoftSeed.y * 3.17);
    float n = texture2D(uNoise, nuv).r * 0.6 + texture2D(uNoise, nuv * 2.9 + 0.31).g * 0.4;
    float body = smoothstep(0.0, 0.55, (1.0 - r) + (n - 0.5) * 1.1) * smoothstep(1.0, 0.62, r);
    float puff = body * mix(0.5, 1.0, smoothstep(0.3, 0.7, n)) * exp(-r * r * 1.3);
    float mask = mix(hard, puff, soft);
    vec3 col = vColor.rgb * mix(vec3(1.0), uLight, uLit);
    // wet glint on hard droplets
    float glint = pow(max(0.0, 1.0 - length(p - vec2(-0.14, 0.16)) * 4.2), 2.0);
    col += uLight * glint * 0.3 * (1.0 - soft) * uLit;
    float fog = 1.0 - exp(-uFogDensity * uFogDensity * vDepth * vDepth);
    col = mix(col, uFogColor, fog * uLit);
    gl_FragColor = vec4(col, mask * vAlpha * (1.0 - fog * (1.0 - uLit)));
  }
`;

export class Particles {
  constructor(scene, max, { additive = false, light = new THREE.Color(1, 1, 1), fog = null, renderOrder = 10, noise = null } = {}) {
    this.max = max;
    this.count = 0;
    // simulation state
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.data = new Float32Array(max * 4); // size, alpha, rot, stretch
    this.color = new Float32Array(max * 4);
    this.life = new Float32Array(max);
    this.age = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.grow = new Float32Array(max);
    this.alpha0 = new Float32Array(max);
    this.rotVel = new Float32Array(max);
    this.fadeIn = new Float32Array(max);
    this.kind = new Uint8Array(max); // user tag; >0 => floor callback
    this.user = new Float32Array(max); // user payload
    this.onFloor = null; // (system, index) => void ; called once, then the particle dies
    this.floorY = 0;
    this.collide = null; // (system, index, prevX, prevY, prevZ) => true when the particle hit something and dies

    const quad = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = quad.index;
    geo.setAttribute('position', quad.getAttribute('position'));
    this.aPos = new THREE.InstancedBufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aVel = new THREE.InstancedBufferAttribute(this.vel, 3).setUsage(THREE.DynamicDrawUsage);
    this.aData = new THREE.InstancedBufferAttribute(this.data, 4).setUsage(THREE.DynamicDrawUsage);
    this.aColor = new THREE.InstancedBufferAttribute(this.color, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aPos', this.aPos);
    geo.setAttribute('aVel', this.aVel);
    geo.setAttribute('aData', this.aData);
    geo.setAttribute('aColor', this.aColor);
    geo.instanceCount = 0;
    this.geo = geo;
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: {
        uLight: { value: light },
        uFogColor: { value: fog ? fog.color : new THREE.Color(0, 0, 0) },
        uFogDensity: { value: fog ? fog.density : 0 },
        uLit: { value: additive ? 0 : 1 },
        uNoise: { value: noise },
      },
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    scene.add(this.mesh);
  }

  // o: {x,y,z, vx,vy,vz, size, grow, life, r,g,b, alpha, soft, gravity, drag, stretch, rot, rotVel, kind, user, fadeIn}
  spawn(o) {
    let i = this.count;
    if (i >= this.max) {
      // overwrite a random old one rather than dropping the new effect
      i = (Math.random() * this.max) | 0;
    } else this.count++;
    const i3 = i * 3, i4 = i * 4;
    this.pos[i3] = o.x; this.pos[i3 + 1] = o.y; this.pos[i3 + 2] = o.z;
    this.vel[i3] = o.vx || 0; this.vel[i3 + 1] = o.vy || 0; this.vel[i3 + 2] = o.vz || 0;
    this.data[i4] = o.size ?? 0.02;
    this.data[i4 + 1] = o.fadeIn ? 0 : (o.alpha ?? 1);
    this.data[i4 + 2] = o.rot ?? Math.random() * 6.283;
    this.data[i4 + 3] = o.stretch ?? 0;
    this.color[i4] = o.r ?? 1; this.color[i4 + 1] = o.g ?? 1; this.color[i4 + 2] = o.b ?? 1;
    this.color[i4 + 3] = ((Math.random() * 64) | 0) + Math.min(1, o.soft ?? 0) * 0.98;
    this.life[i] = o.life ?? 1;
    this.age[i] = 0;
    this.grav[i] = o.gravity ?? 0;
    this.drag[i] = o.drag ?? 0;
    this.grow[i] = o.grow ?? 0;
    this.alpha0[i] = o.alpha ?? 1;
    this.rotVel[i] = o.rotVel ?? 0;
    this.fadeIn[i] = o.fadeIn ?? 0;
    this.kind[i] = o.kind ?? 0;
    this.user[i] = o.user ?? 0;
    return i;
  }

  _kill(i) {
    const last = --this.count;
    if (i === last) return;
    const i3 = i * 3, l3 = last * 3, i4 = i * 4, l4 = last * 4;
    for (let k = 0; k < 3; k++) { this.pos[i3 + k] = this.pos[l3 + k]; this.vel[i3 + k] = this.vel[l3 + k]; }
    for (let k = 0; k < 4; k++) { this.data[i4 + k] = this.data[l4 + k]; this.color[i4 + k] = this.color[l4 + k]; }
    this.life[i] = this.life[last]; this.age[i] = this.age[last]; this.grav[i] = this.grav[last];
    this.drag[i] = this.drag[last]; this.grow[i] = this.grow[last]; this.alpha0[i] = this.alpha0[last];
    this.rotVel[i] = this.rotVel[last]; this.fadeIn[i] = this.fadeIn[last]; this.kind[i] = this.kind[last]; this.user[i] = this.user[last];
  }

  update(dt) {
    const { pos, vel, data, life, age, grav, drag, grow, alpha0, rotVel, fadeIn, kind } = this;
    for (let i = this.count - 1; i >= 0; i--) {
      age[i] += dt;
      if (age[i] >= life[i]) { this._kill(i); continue; }
      const i3 = i * 3, i4 = i * 4;
      const d = drag[i];
      if (d > 0) {
        const k = Math.exp(-d * dt);
        vel[i3] *= k; vel[i3 + 1] *= k; vel[i3 + 2] *= k;
      }
      vel[i3 + 1] -= grav[i] * dt;
      const px = pos[i3], py = pos[i3 + 1], pz = pos[i3 + 2];
      pos[i3] += vel[i3] * dt; pos[i3 + 1] += vel[i3 + 1] * dt; pos[i3 + 2] += vel[i3 + 2] * dt;
      if (kind[i] > 0 && this.collide && this.collide(this, i, px, py, pz)) { this._kill(i); continue; }
      if (kind[i] > 0 && pos[i3 + 1] <= this.floorY && vel[i3 + 1] < 0) {
        pos[i3 + 1] = this.floorY;
        if (this.onFloor) this.onFloor(this, i);
        this._kill(i);
        continue;
      }
      data[i4] += grow[i] * dt;
      data[i4 + 2] += rotVel[i] * dt;
      const t = age[i] / life[i];
      let a = alpha0[i];
      if (fadeIn[i] > 0) a *= Math.min(1, age[i] / fadeIn[i]);
      // fade out over the last 40% (hard droplets with a floor callback stay opaque)
      if (kind[i] === 0) a *= t > 0.6 ? 1 - (t - 0.6) / 0.4 : 1;
      data[i4 + 1] = a;
    }
    this.geo.instanceCount = this.count;
    if (this.count > 0) {
      for (const a of [this.aPos, this.aVel, this.aData, this.aColor]) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, this.count * a.itemSize);
        a.needsUpdate = true;
      }
    }
  }
}
