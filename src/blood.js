// Blood: airborne droplets + mist, floor spatter decals, growing pools, bleeding wounds.
import * as THREE from 'three';
import { makeBloodAtlas, makePockTexture, ATLAS_N } from './textures.js';

const V3 = THREE.Vector3;
const rnd = (a, b) => a + Math.random() * (b - a);
const MAX_SPLATS = 3200;
const MAX_POOLS = 40;
const MAX_POCKS = 220;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new V3();
const _s = new V3();
const _e = new THREE.Euler();
const _a = new V3();
const _b = new V3();
const UP = new V3(0, 1, 0);

function flatQuad() {
  const g = new THREE.PlaneGeometry(1, 1);
  g.rotateX(-Math.PI / 2); // uv.y grows toward local -Z
  return g;
}

export class Blood {
  constructor(gfx, fx, audio) {
    this.gfx = gfx;
    this.fx = fx;
    this.audio = audio;
    this.time = 0;
    this.uTime = { value: 0 };
    this.bleeders = [];
    this.pools = [];
    this.propBelow = null; // (worldPos) => { surface, point, normal } when the point rests on an object rather than the floor
    this.floorAt = null; // (x, z, y) => height of the storey floor under a point (null: flat ground at 0)
    this._buildSplats();
    this._buildPools();
    this._buildPocks();
    // droplets landing on the floor leave spatter
    fx.alpha.onFloor = (sys, i) => this._onFloor(sys, i);
    this.screen = document.createElement('div');
    this.screen.style.cssText = 'position:fixed;inset:0;pointer-events:none;overflow:hidden;';
    document.body.insertBefore(this.screen, document.getElementById('hud'));
  }

  // ---- floor spatter ------------------------------------------------------------------------
  _buildSplats() {
    const atlas = makeBloodAtlas(256, 99);
    const geo = flatQuad();
    this.splatRect = new Float32Array(MAX_SPLATS * 4);
    this.splatAttr = new THREE.InstancedBufferAttribute(this.splatRect, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aRect', this.splatAttr);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff, metalness: 0, roughness: 0.2, transparent: true, depthWrite: false,
      normalMap: atlas.normalMap, normalScale: new THREE.Vector2(1.4, 1.4),
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, envMapIntensity: 0.55,
    });
    const uTime = this.uTime;
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uSplat = { value: atlas.map };
      sh.uniforms.uTime = uTime;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 aRect;\nvarying vec2 vSplatUv;\nvarying vec2 vSplatInfo;')
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
           vSplatUv = (uv + aRect.xy) / ${ATLAS_N}.0;
           vSplatInfo = aRect.zw;
           #ifdef USE_NORMALMAP
             vNormalMapUv = vSplatUv;
           #endif`
        );
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uSplat;\nuniform float uTime;\nvarying vec2 vSplatUv;\nvarying vec2 vSplatInfo;\nfloat gDry;\nfloat gThick;')
        .replace(
          '#include <map_fragment>',
          /* glsl */ `#include <map_fragment>
          {
            vec4 sp = texture2D(uSplat, vSplatUv);
            float cover = sp.r;
            gThick = sp.g;
            float age = uTime - vSplatInfo.x;
            gDry = smoothstep(10.0, 90.0, age);
            vec3 fresh = mix(vec3(0.17, 0.006, 0.005), vec3(0.055, 0.0, 0.0006), gThick);
            vec3 dried = mix(vec3(0.085, 0.014, 0.008), vec3(0.03, 0.003, 0.002), gThick);
            diffuseColor.rgb = mix(fresh, dried, gDry);
            diffuseColor.a = cover * vSplatInfo.y * mix(0.88, 1.0, gThick);
          }`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `#include <roughnessmap_fragment>
          roughnessFactor = mix(mix(0.24, 0.04, gThick), 0.6, gDry * (1.0 - gThick * 0.55));`
        );
    };
    const mesh = new THREE.InstancedMesh(geo, mat, MAX_SPLATS);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    mesh.renderOrder = 2;
    mesh.position.y = 0.0015;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.gfx.scene.add(mesh);
    this.splats = mesh;
    this.splatNext = 0;
    this.splatDirty = false;
  }

  /**
   * @param row atlas row (0 drop, 1 streak, 2 heavy splat, 3 spray)
   * @param dirX,dirZ travel direction for streaks (ignored otherwise)
   */
  splat(x, z, size, row = 0, dirX = 0, dirZ = 0, stretch = 1, alpha = 1) {
    const i = this.splatNext;
    this.splatNext = (this.splatNext + 1) % MAX_SPLATS;
    const mesh = this.splats;
    if (mesh.count < MAX_SPLATS) mesh.count = Math.max(mesh.count, i + 1);
    const yaw = dirX !== 0 || dirZ !== 0 ? Math.atan2(-dirX, -dirZ) : Math.random() * 6.283;
    _q.setFromAxisAngle(UP, yaw);
    _p.set(x, (i % 16) * 0.00004, z);
    _s.set(size, 1, size * stretch);
    // streak texture is anchored at the tail: shift so the impact point is the blob's head
    if (row === 1) _p.addScaledVector(_a.set(dirX, 0, dirZ).normalize(), size * stretch * 0.18);
    _m.compose(_p, _q, _s);
    mesh.setMatrixAt(i, _m);
    const r = this.splatRect;
    r[i * 4] = (Math.random() * ATLAS_N) | 0;
    r[i * 4 + 1] = ATLAS_N - 1 - row;
    r[i * 4 + 2] = this.time;
    r[i * 4 + 3] = alpha;
    this.splatDirty = true;
  }

  _onFloor(sys, i) {
    if (sys.kind[i] !== 1) return;
    const i3 = i * 3;
    const x = sys.pos[i3], z = sys.pos[i3 + 2];
    const vx = sys.vel[i3], vy = sys.vel[i3 + 1], vz = sys.vel[i3 + 2];
    const size = sys.user[i];
    const hs = Math.hypot(vx, vz);
    if (size > 0.2) {
      this.splat(x, z, size * rnd(0.85, 1.3), 2, vx, vz, 1, 1);
      if (Math.random() < 0.6) this.audio?.playAt('drip', _p.set(x, 0, z), 0.9);
    } else if (hs > 1.2 && hs > -vy * 0.45) {
      // glancing impact: elongated stain pointing along travel, longer the shallower the angle
      const st = Math.min(4.2, 1.2 + (hs / Math.max(0.6, -vy)) * 0.9);
      this.splat(x, z, size * rnd(0.8, 1.2), 1, vx, vz, st, 1);
    } else if (size < 0.02) {
      this.splat(x, z, size * 3.2, 3, 0, 0, 1, 0.9);
    } else {
      this.splat(x, z, size * rnd(0.9, 1.5), 0, 0, 0, 1, 1);
      if (Math.random() < 0.08) this.audio?.playAt('drip', _p.set(x, 0, z), 0.5);
    }
  }

  // ---- pools ----------------------------------------------------------------------------------
  _buildPools() {
    const geo = flatQuad();
    this.poolData = new Float32Array(MAX_POOLS * 4); // fill, seedX, seedY, birth
    this.poolAttr = new THREE.InstancedBufferAttribute(this.poolData, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aPool', this.poolAttr);
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff, metalness: 0, roughness: 0.05, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6, envMapIntensity: 0.6,
      // one wet layer; its reflection is tinted so a blue sky does not turn the blood purple
      clearcoat: 0.35, clearcoatRoughness: 0.05, specularColor: new THREE.Color(1.0, 0.5, 0.45),
    });
    const noise = this.gfx.noiseTex;
    const uTime = this.uTime;
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uNoise = { value: noise };
      sh.uniforms.uTime = uTime;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 aPool;\nvarying vec4 vPool;\nvarying vec2 vPUv;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvPool = aPool;\nvPUv = uv;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uNoise;\nuniform float uTime;\nvarying vec4 vPool;\nvarying vec2 vPUv;\nfloat gDepth;\nfloat gEdge;')
        .replace(
          '#include <map_fragment>',
          /* glsl */ `#include <map_fragment>
          {
            vec2 p = vPUv * 2.0 - 1.0;
            float r = length(p);
            vec2 sd = vPool.yz;
            float n = texture2D(uNoise, vPUv * 0.42 + sd).r * 0.62
                    + texture2D(uNoise, vPUv * 1.35 + sd.yx).g * 0.28
                    + texture2D(uNoise, vPUv * 4.6 + sd).b * 0.1;
            float edge = vPool.x * (0.42 + n * 0.78);
            float m = 1.0 - smoothstep(edge - 0.022, edge, r);
            gDepth = clamp((edge - r) * 9.0, 0.0, 1.0);
            gEdge = m * (1.0 - smoothstep(0.0, 0.05, edge - r));
            float age = uTime - vPool.w;
            float skin = smoothstep(40.0, 160.0, age) * (1.0 - gDepth * 0.7);
            vec3 col = mix(vec3(0.125, 0.004, 0.004), vec3(0.032, 0.0, 0.0003), gDepth);
            col = mix(col, vec3(0.045, 0.006, 0.004), skin);
            diffuseColor.rgb = col;
            diffuseColor.a = m * mix(0.93, 0.985, gDepth);
            if (diffuseColor.a < 0.004) discard;
          }`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `#include <roughnessmap_fragment>
          roughnessFactor = mix(0.16, 0.03, gDepth);`
        )
        .replace(
          '#include <normal_fragment_maps>',
          /* glsl */ `#include <normal_fragment_maps>
          {
            // meniscus: tilt the normal outward along the rim so the edge catches a highlight
            vec2 pp = vPUv * 2.0 - 1.0;
            vec3 outward = normalize((viewMatrix * vec4(pp.x, 0.0, -pp.y, 0.0)).xyz + 1e-5);
            normal = normalize(normal + outward * gEdge * 0.55);
          }`
        );
    };
    const mesh = new THREE.InstancedMesh(geo, mat, MAX_POOLS);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    mesh.renderOrder = 3;
    mesh.position.y = 0.0022;
    this.gfx.scene.add(mesh);
    this.poolMesh = mesh;
    this.poolNext = 0;
  }

  _newPool(x, z, radius, y = 0) {
    // merge with an existing nearby pool (on the same floor)
    for (const p of this.pools) {
      if (Math.abs((p.y || 0) - y) < 0.3 && Math.hypot(p.x - x, p.z - z) < p.radius * 0.45) return p;
    }
    const i = this.poolNext;
    this.poolNext = (this.poolNext + 1) % MAX_POOLS;
    let pool = this.pools.find((p) => p.index === i);
    if (!pool) {
      pool = { index: i };
      this.pools.push(pool);
    }
    pool.x = x;
    pool.y = y;
    pool.z = z;
    pool.radius = radius;
    pool.volume = 0;
    pool.fill = 0;
    this.poolMesh.count = Math.max(this.poolMesh.count, i + 1);
    _q.setFromAxisAngle(UP, Math.random() * 6.283);
    _m.compose(_p.set(x, y + i * 0.00005, z), _q, _s.set(radius * 2, 1, radius * 2));
    this.poolMesh.setMatrixAt(i, _m);
    this.poolMesh.instanceMatrix.needsUpdate = true;
    const d = this.poolData;
    d[i * 4] = 0;
    d[i * 4 + 1] = Math.random() * 7;
    d[i * 4 + 2] = Math.random() * 7;
    d[i * 4 + 3] = this.time;
    this.poolAttr.needsUpdate = true;
    return pool;
  }

  // ---- bullet strikes on concrete ---------------------------------------------------------------
  _buildPocks() {
    const tex = makePockTexture(128, 3);
    const geo = flatQuad();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.95, metalness: 0, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    });
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uPock = { value: tex };
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vPUv;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvPUv = uv;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uPock;\nvarying vec2 vPUv;')
        .replace(
          '#include <map_fragment>',
          /* glsl */ `#include <map_fragment>
          {
            vec4 t = texture2D(uPock, vPUv);
            float dark = t.r, pale = t.g;
            diffuseColor.rgb = mix(vec3(0.52, 0.5, 0.47), vec3(0.035, 0.033, 0.03), smoothstep(0.1, 0.7, dark));
            diffuseColor.a = clamp(dark * 1.2 + pale * 0.75, 0.0, 1.0);
          }`
        );
    };
    const mesh = new THREE.InstancedMesh(geo, mat, MAX_POCKS);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    mesh.position.y = 0.001;
    this.gfx.scene.add(mesh);
    this.pocks = mesh;
    this.pockNext = 0;
  }

  bulletPock(p, dir) {
    const i = this.pockNext;
    this.pockNext = (this.pockNext + 1) % MAX_POCKS;
    this.pocks.count = Math.max(this.pocks.count, i + 1);
    // shallow hits gouge an elongated scar along the bullet path
    const h = Math.hypot(dir.x, dir.z);
    const stretch = Math.min(3.2, 1 + (h / Math.max(0.12, -dir.y)) * 0.35);
    _q.setFromAxisAngle(UP, Math.atan2(-dir.x, -dir.z));
    const size = rnd(0.07, 0.11);
    _m.compose(_p.set(p.x, i * 0.00002, p.z), _q, _s.set(size, 1, size * stretch));
    this.pocks.setMatrixAt(i, _m);
    this.pocks.instanceMatrix.needsUpdate = true;
  }

  // ---- airborne blood ---------------------------------------------------------------------------
  _drop(p, vx, vy, vz, size, decal) {
    this.fx.alpha.spawn({
      x: p.x, y: p.y, z: p.z, vx, vy, vz, size, life: 4, gravity: 9.8, drag: 0.55,
      r: 0.24, g: 0.006, b: 0.008, alpha: 1, soft: 0, stretch: 0.11, kind: 1, user: decal,
    });
  }

  _mist(p, vx, vy, vz, size, grow, life, alpha, pale = 0) {
    this.fx.alpha.spawn({
      x: p.x, y: p.y, z: p.z, vx, vy, vz, size, grow, life, drag: 6.5, gravity: 1.2,
      r: 0.3 + pale * 0.2, g: 0.01 + pale * 0.07, b: 0.012 + pale * 0.06, alpha, soft: 1, rotVel: rnd(-2.5, 2.5),
    });
  }

  // back-spatter out of the entry wound, toward the shooter. n = outward direction
  entrySpray(p, n, amt = 1) {
    const c = Math.round(5 * amt + Math.random() * 3);
    for (let i = 0; i < c; i++) {
      const s = rnd(0.8, 3.6);
      this._drop(p, n.x * s + rnd(-1.1, 1.1), n.y * s + rnd(-0.3, 1.6), n.z * s + rnd(-1.1, 1.1), rnd(0.007, 0.016), rnd(0.02, 0.055));
    }
    for (let i = 0; i < 4; i++) {
      const s = rnd(0.5, 2.2);
      this._mist(p, n.x * s + rnd(-0.5, 0.5), n.y * s + rnd(-0.2, 0.6), n.z * s + rnd(-0.5, 0.5), rnd(0.03, 0.055), rnd(0.25, 0.5), rnd(0.2, 0.4), rnd(0.3, 0.5));
    }
  }

  // forward spatter from the exit wound: a cone of droplets, mist and a few heavy gobs
  exitSpray(p, d, amt = 1) {
    const c = Math.round(22 * amt + Math.random() * 10);
    // perpendicular basis for the cone
    _a.set(d.z, 0, -d.x);
    if (_a.lengthSq() < 1e-4) _a.set(1, 0, 0);
    _a.normalize();
    _b.crossVectors(d, _a).normalize();
    for (let i = 0; i < c; i++) {
      const s = rnd(1.8, 9.5) * (0.7 + amt * 0.3);
      const spread = rnd(0, 0.42) * s;
      const ang = Math.random() * 6.283;
      const cx = Math.cos(ang) * spread, cy = Math.sin(ang) * spread;
      const big = Math.random() < 0.18;
      this._drop(p,
        d.x * s + _a.x * cx + _b.x * cy, d.y * s + _a.y * cx + _b.y * cy + rnd(0.2, 1.4), d.z * s + _a.z * cx + _b.z * cy,
        big ? rnd(0.016, 0.028) : rnd(0.006, 0.015), big ? rnd(0.07, 0.14) : rnd(0.022, 0.06));
    }
    const gobs = Math.round(2 * amt + Math.random() * 1.5);
    for (let i = 0; i < gobs; i++) {
      const s = rnd(1.4, 4.2);
      this._drop(p, d.x * s + rnd(-0.6, 0.6), d.y * s + rnd(0.3, 1.5), d.z * s + rnd(-0.6, 0.6), rnd(0.026, 0.04), rnd(0.22, 0.42) * (0.7 + amt * 0.3));
    }
    const mc = Math.round(11 * amt);
    for (let i = 0; i < mc; i++) {
      const s = rnd(1.5, 9);
      this._mist(p, d.x * s + rnd(-0.9, 0.9), d.y * s + rnd(-0.3, 0.9), d.z * s + rnd(-0.9, 0.9), rnd(0.035, 0.08), rnd(0.35, 0.8), rnd(0.28, 0.6), rnd(0.32, 0.55));
    }
    // fine high-velocity spray: tiny streaking droplets that never reach the floor as separate stains
    const fc = Math.round(26 * amt);
    for (let i = 0; i < fc; i++) {
      const s = rnd(4, 15);
      const spread = rnd(0, 0.3) * s;
      const ang = Math.random() * 6.283;
      const cx = Math.cos(ang) * spread, cy = Math.sin(ang) * spread;
      this.fx.alpha.spawn({
        x: p.x, y: p.y, z: p.z,
        vx: d.x * s + _a.x * cx + _b.x * cy, vy: d.y * s + _a.y * cx + _b.y * cy + rnd(0, 1), vz: d.z * s + _a.z * cx + _b.z * cy,
        size: rnd(0.0025, 0.006), life: rnd(0.25, 0.7), gravity: 9.8, drag: 2.6,
        r: 0.26, g: 0.006, b: 0.008, alpha: 0.95, soft: 0, stretch: 0.16, kind: 0,
      });
    }
  }

  headBurst(p, d) {
    this.exitSpray(p, d, 1.7);
    for (let i = 0; i < 7; i++) {
      const s = rnd(1, 5);
      this._mist(p, d.x * s + rnd(-1.2, 1.2), d.y * s + rnd(0, 1.6), d.z * s + rnd(-1.2, 1.2), rnd(0.06, 0.11), rnd(0.5, 1.0), rnd(0.4, 0.8), rnd(0.32, 0.5), 1);
    }
    // bone / tissue fragments
    for (let i = 0; i < 9; i++) {
      const s = rnd(2, 7);
      this.fx.alpha.spawn({
        x: p.x, y: p.y, z: p.z, vx: d.x * s + rnd(-1.6, 1.6), vy: d.y * s + rnd(0.4, 2.6), vz: d.z * s + rnd(-1.6, 1.6),
        size: rnd(0.008, 0.02), life: 3, gravity: 9.8, drag: 0.5,
        r: Math.random() < 0.4 ? 0.62 : 0.34, g: Math.random() < 0.4 ? 0.5 : 0.04, b: 0.04, alpha: 1, soft: 0, stretch: 0.01, kind: 1, user: rnd(0.03, 0.07),
      });
    }
  }

  // small burst when a round strikes an already dead body (no blood pressure)
  deadHit(p, n) {
    for (let i = 0; i < 3; i++) this._drop(p, n.x * rnd(0.3, 1.4) + rnd(-0.5, 0.5), rnd(0.2, 1.1), n.z * rnd(0.3, 1.4) + rnd(-0.5, 0.5), rnd(0.006, 0.012), rnd(0.02, 0.045));
    this._mist(p, n.x * 0.5, 0.3, n.z * 0.5, 0.04, 0.3, 0.3, 0.25);
  }

  // close range: droplets on the "lens"
  screenSplash(n = 4) {
    for (let i = 0; i < n; i++) {
      const el = document.createElement('div');
      const s = rnd(8, 46);
      const x = Math.random() < 0.5 ? rnd(2, 32) : rnd(68, 98);
      el.style.cssText = `position:absolute;left:${x}%;top:${rnd(5, 92)}%;width:${s}px;height:${s * rnd(1, 1.7)}px;border-radius:50%;` +
        `background:radial-gradient(ellipse at 35% 30%, rgba(150,10,10,0.75), rgba(70,0,0,0.6) 55%, rgba(40,0,0,0) 72%);` +
        `filter:blur(${rnd(0.6, 2)}px);opacity:0.9;transition:opacity 2.8s ease-in, transform 3.2s ease-in;`;
      this.screen.appendChild(el);
      requestAnimationFrame(() => {
        el.style.opacity = 0;
        el.style.transform = `translateY(${rnd(20, 90)}px) scaleY(${rnd(1.3, 2.2)})`;
      });
      setTimeout(() => el.remove(), 3300);
    }
  }

  // ---- bleeding wounds --------------------------------------------------------------------------
  /**
   * b: { owner, bone, local:Vector3 (bone space), dirLocal:Vector3, rate (0..1), arterial:bool, reserve }
   * owner must expose: isRagdoll (bool), alive (bool), bleedScale (number)
   */
  addBleeder(b) {
    b.t = Math.random() * 0.3;
    b.pulse = 0;
    b.age = 0;
    b.pool = null;
    b.reserve = b.reserve ?? (b.arterial ? 9 : 4);
    b.pressure = 1;
    this.bleeders.push(b);
    if (this.bleeders.length > 90) this.bleeders.shift();
    return b;
  }

  removeOwner(owner) {
    this.bleeders = this.bleeders.filter((b) => b.owner !== owner);
  }

  _updateBleeders(dt) {
    const wp = _p;
    const wd = _a;
    for (let i = this.bleeders.length - 1; i >= 0; i--) {
      const b = this.bleeders[i];
      b.age += dt;
      if (b.reserve <= 0 || b.owner.disposed) {
        this.bleeders.splice(i, 1);
        continue;
      }
      const o = b.owner;
      wp.copy(b.local).applyMatrix4(b.bone.matrixWorld);
      wd.copy(b.dirLocal).transformDirection(b.bone.matrixWorld);
      // blood pressure collapses after death
      const targetP = o.alive ? 1 : 0.12;
      b.pressure += (targetP - b.pressure) * (1 - Math.exp(-dt * (o.alive ? 2 : 0.55)));
      const press = b.pressure;
      if (b.arterial) {
        // heartbeat-driven jets, weakening as the reserve drains
        const hr = o.alive ? 2.3 : 1.2;
        b.pulse += dt * hr;
        const ph = b.pulse % 1;
        const strength = Math.min(1, b.reserve / 6) * press;
        if (ph < 0.3 && strength > 0.06) {
          const n = Math.max(1, Math.round(dt * 130 * strength));
          for (let k = 0; k < n; k++) {
            const s = rnd(1.6, 3.9) * (0.35 + strength * 0.65) * (1 - ph * 1.6);
            this._drop(wp, wd.x * s + rnd(-0.22, 0.22), wd.y * s + rnd(0.1, 0.7), wd.z * s + rnd(-0.22, 0.22), rnd(0.008, 0.016), rnd(0.03, 0.075));
          }
          if (!b.sounded) {
            b.sounded = true;
            this.audio?.playAt('spurt', wp, 0.8 * strength);
          }
          b.reserve -= dt * 2.2;
        } else if (ph >= 0.3) b.sounded = false;
      }
      // steady ooze: drips while upright, feeds a pool once the body is down
      const rate = b.rate * press * (o.bleedScale ?? 1);
      b.reserve -= dt * rate * 0.22;
      // lying on top of an object: the blood stains that object instead of pooling on the floor below
      if (o.isRagdoll && this.propBelow) {
        b.propT = (b.propT ?? 0) - dt;
        if (b.propT <= 0) {
          b.propT = 0.45;
          b.onProp = (o.settleTime ?? 0) > 0.2 ? this.propBelow(wp) : null;
          if (b.onProp) b.onProp.surface.addBlood(b.onProp.point, b.onProp.normal, 0.028 + rate * 0.03 + Math.min(0.05, b.age * 0.004));
        }
      }
      if (b.onProp) continue;
      const fy = this.floorAt ? this.floorAt(wp.x, wp.z, wp.y) : 0; // the storey's floor under the wound
      if (o.isRagdoll && wp.y - fy < 0.5) {
        const settled = o.settleTime ?? 0;
        if (settled > 0.25) {
          if (!b.pool || Math.hypot(b.pool.x - wp.x, b.pool.z - wp.z) > b.pool.radius * 0.5) {
            b.pool = this._newPool(wp.x, wp.z, rnd(0.34, 0.5) + b.rate * 0.42 + (b.arterial ? 0.22 : 0), fy);
          }
          b.pool.volume += dt * (0.05 + rate * 0.3) * (b.arterial ? 2.2 : 1);
        }
        b.t -= dt;
        if (b.t <= 0 && wp.y - fy > 0.08) {
          b.t = rnd(0.15, 0.5) / Math.max(0.15, rate);
          this._drop(wp, rnd(-0.15, 0.15), rnd(-0.2, 0.2), rnd(-0.15, 0.15), rnd(0.007, 0.012), rnd(0.03, 0.06));
        }
      } else {
        b.t -= dt;
        if (b.t <= 0) {
          b.t = rnd(0.12, 0.42) / Math.max(0.15, rate);
          const v = o.velocity || _b.set(0, 0, 0);
          this._drop(wp, v.x * 0.6 + wd.x * 0.3 + rnd(-0.2, 0.2), rnd(-0.3, 0.3), v.z * 0.6 + wd.z * 0.3 + rnd(-0.2, 0.2), rnd(0.007, 0.013), rnd(0.025, 0.07));
        }
      }
    }
  }

  update(dt, time) {
    this.time = time;
    this.uTime.value = time;
    this._updateBleeders(dt);
    // pools creep outward as volume accumulates
    let dirty = false;
    for (const p of this.pools) {
      const target = 0.8 * (1 - Math.exp(-p.volume * 1.15));
      if (target - p.fill > 0.0005) {
        p.fill += (target - p.fill) * (1 - Math.exp(-dt * 0.9));
        this.poolData[p.index * 4] = p.fill;
        dirty = true;
      }
    }
    if (dirty) this.poolAttr.needsUpdate = true;
    if (this.splatDirty) {
      this.splats.instanceMatrix.needsUpdate = true;
      this.splatAttr.needsUpdate = true;
      this.splatDirty = false;
    }
  }

  clear() {
    this.splats.count = 0;
    this.splatNext = 0;
    this.poolMesh.count = 0;
    this.poolNext = 0;
    this.pools.length = 0;
    this.pocks.count = 0;
    this.pockNext = 0;
    this.bleeders.length = 0;
  }
}
