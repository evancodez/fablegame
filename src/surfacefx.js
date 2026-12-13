// Blood and bullet damage painted directly into a mesh's own shader, in the mesh's object space.
// Because the marks are evaluated per fragment on the real surface they can never float, overhang
// an edge or lag behind a moving prop: blood wraps corners and runs down under world gravity.
import * as THREE from 'three';

export const MAX_SURF_BLOOD = 28;
export const MAX_SURF_HITS = 20;
// mark styles. 0-3: the yard props. 4+: furniture and fittings (destruct.js / furniture.js):
//   glass      radial + ring cracks, a crushed star, a real hole (discarded), cracks turn the pane opaque white
//   fabric     torn upholstery with stuffing showing, frayed rim
//   ceramic    conchoidal chip exposing the white biscuit, hairline cracks
//   plastic    hole with a stress-whitened ring and short cracks
//   cardboard  punched hole with a torn, lighter rim
//   sheet      painted sheet steel: a dent (shading), paint flaked off to bright steel round the hole
//   screen     LCD: spider cracks, black ink bleed and dead colour lines; the picture dies in the bleed
//   veneer     furniture wood: splinters along the grain with pale torn fibres
//   plaster    plasterboard / render: white powdery crater
// The style comes from attach({ kind }) or, when set, from mesh.userData.marks (furniture sets it
// because Props.add passes prop.material, which stays one of the four ballistic materials).
const KIND = { concrete: 0, wood: 1, metal: 2, sand: 3, glass: 4, fabric: 5, ceramic: 6, plastic: 7, cardboard: 8, sheet: 9, screen: 10, veneer: 11, plaster: 12 };
export const SURF_KINDS = Object.keys(KIND);

const _inv = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _n = new THREE.Vector3();
const _down = new THREE.Vector3();

export class SurfaceFx {
  /** @param noiseTex tiling RGBA noise  @param uTime shared { value } clock (seconds) */
  constructor(noiseTex, uTime) {
    this.noise = noiseTex;
    this.uTime = uTime;
    this.handles = [];
  }

  /**
   * Patch a mesh so blood / bullet marks can be painted on it.
   * The mesh's material(s) are cloned (each surface needs its own uniforms).
   * kind: 'concrete' | 'wood' | 'metal' | 'sand'
   */
  attach(mesh, { kind = 'concrete' } = {}) {
    if (mesh.userData && mesh.userData.marks && KIND[mesh.userData.marks] !== undefined) kind = mesh.userData.marks;
    const h = new SurfaceHandle(this, mesh, kind);
    this.handles.push(h);
    return h;
  }

  detach(handle) {
    const i = this.handles.indexOf(handle);
    if (i >= 0) this.handles.splice(i, 1);
  }

  clear() {
    for (const h of this.handles) h.clear();
  }
}

class SurfaceHandle {
  constructor(sys, mesh, kind) {
    this.sys = sys;
    this.mesh = mesh;
    this.kind = kind;
    this.bloodNext = 0;
    this.hitNext = 0;
    const v4 = (n) => Array.from({ length: n }, () => new THREE.Vector4(0, 0, 0, 0));
    this.uniforms = {
      uSBlood: { value: v4(MAX_SURF_BLOOD) }, // xyz object-space position, w radius
      uSBloodN: { value: v4(MAX_SURF_BLOOD) }, // xyz object-space normal, w birth time
      uSBloodCount: { value: 0 },
      uSHit: { value: v4(MAX_SURF_HITS) }, // xyz position, w radius
      uSHitN: { value: v4(MAX_SURF_HITS) }, // xyz normal, w seed
      uSHitCount: { value: 0 },
      uSDown: { value: new THREE.Vector3(0, -1, 0) },
      uSKind: { value: KIND[kind] ?? 0 },
      uSNoise: { value: sys.noise },
      uSTime: sys.uTime,
    };
    const patch = (m) => {
      // a mesh built from another prop's (already patched) materials: start again from the original,
      // or the mark code would be injected twice and the shader would not compile
      if (m.userData && m.userData.sfxBase) m = m.userData.sfxBase;
      else if (m._sfxBase) m = m._sfxBase;
      const mat = m.clone();
      mat._sfxBase = m;
      const prev = m.onBeforeCompile;
      const prevKey = m.customProgramCacheKey ? m.customProgramCacheKey() : '';
      // a material may ask for its own mark style (a sofa's fabric and its wooden feet)
      const own = m.userData && m.userData.marks !== undefined ? KIND[m.userData.marks] : undefined;
      mat.onBeforeCompile = (sh, r) => {
        if (prev) prev(sh, r);
        Object.assign(sh.uniforms, this.uniforms);
        if (own !== undefined) sh.uniforms.uSKind = { value: own };
        patchShader(sh);
      };
      mat.customProgramCacheKey = () => prevKey + '|sfx1';
      return mat;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(patch) : patch(mesh.material);
    // gravity in object space, refreshed whenever the mesh is drawn (props may tumble)
    const prevBefore = mesh.onBeforeRender;
    mesh.onBeforeRender = (...a) => {
      if (prevBefore) prevBefore.apply(mesh, a);
      _inv.copy(mesh.matrixWorld).invert();
      this.uniforms.uSDown.value.copy(_down.set(0, -1, 0).transformDirection(_inv));
    };
  }

  _toLocal(point, normal) {
    const mesh = this.mesh;
    mesh.updateWorldMatrix(true, false);
    _inv.copy(mesh.matrixWorld).invert();
    _p.copy(point).applyMatrix4(_inv);
    _n.copy(normal).transformDirection(_inv);
    return 1 / mesh.matrixWorld.getMaxScaleOnAxis();
  }

  /** Blood landing on the surface at a world-space point. radius in metres. */
  addBlood(point, normal, radius = 0.05) {
    const s = this._toLocal(point, normal);
    const r = radius * s;
    const pos = this.uniforms.uSBlood.value;
    const nrm = this.uniforms.uSBloodN.value;
    const count = this.uniforms.uSBloodCount.value;
    // landing on an existing stain thickens it instead of spending a slot
    for (let i = 0; i < count; i++) {
      const b = pos[i];
      if (nrm[i].x * _n.x + nrm[i].y * _n.y + nrm[i].z * _n.z < 0.7) continue;
      const d = Math.hypot(b.x - _p.x, b.y - _p.y, b.z - _p.z);
      if (d < b.w * 0.55) {
        b.w = Math.min(Math.max(b.w, r) * 1.12, 0.16 * s);
        return;
      }
    }
    const i = this.bloodNext;
    this.bloodNext = (this.bloodNext + 1) % MAX_SURF_BLOOD;
    pos[i].set(_p.x, _p.y, _p.z, r);
    nrm[i].set(_n.x, _n.y, _n.z, this.sys.uTime.value);
    this.uniforms.uSBloodCount.value = Math.min(MAX_SURF_BLOOD, count + 1);
  }

  /** Bullet strike. radius = hole radius in metres (the chipped ring is drawn around it). */
  addImpact(point, normal, radius = 0.012) {
    const s = this._toLocal(point, normal);
    const i = this.hitNext;
    this.hitNext = (this.hitNext + 1) % MAX_SURF_HITS;
    this.uniforms.uSHit.value[i].set(_p.x, _p.y, _p.z, radius * s);
    this.uniforms.uSHitN.value[i].set(_n.x, _n.y, _n.z, Math.random() * 9);
    this.uniforms.uSHitCount.value = Math.min(MAX_SURF_HITS, this.uniforms.uSHitCount.value + 1);
  }

  clear() {
    this.bloodNext = this.hitNext = 0;
    this.uniforms.uSBloodCount.value = 0;
    this.uniforms.uSHitCount.value = 0;
  }
}

function patchShader(sh) {
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vSObj;\nvarying vec3 vSNrm;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSObj = position;\nvSNrm = normal;');
  sh.fragmentShader = sh.fragmentShader
    .replace(
      '#include <common>',
      /* glsl */ `#include <common>
      #define SB_MAX ${MAX_SURF_BLOOD}
      #define SH_MAX ${MAX_SURF_HITS}
      uniform vec4 uSBlood[SB_MAX];
      uniform vec4 uSBloodN[SB_MAX];
      uniform int uSBloodCount;
      uniform vec4 uSHit[SH_MAX];
      uniform vec4 uSHitN[SH_MAX];
      uniform int uSHitCount;
      uniform vec3 uSDown;
      uniform int uSKind;
      uniform sampler2D uSNoise;
      uniform float uSTime;
      varying vec3 vSObj;
      varying vec3 vSNrm;
      float gSBlood; float gSThick; float gSDry; float gSHole; float gSChip;
      float gSCrack; float gSFibre; float gSInk; float gSBump;
      float sfxHash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }`
    )
    .replace(
      '#include <map_fragment>',
      /* glsl */ `#include <map_fragment>
      gSBlood = 0.0; gSThick = 0.0; gSDry = 0.0; gSHole = 0.0; gSChip = 0.0;
      gSCrack = 0.0; gSFibre = 0.0; gSInk = 0.0; gSBump = 0.0;
      float sPx = max(length(fwidth(vSObj)), 1e-5); // one pixel, in object-space metres
      {
        vec3 sN = normalize(vSNrm);
        for (int i = 0; i < SB_MAX; i++) {
          if (i >= uSBloodCount) break;
          vec4 bp = uSBlood[i];
          vec4 bn = uSBloodN[i];
          vec3 d = vSObj - bp.xyz;
          float r = bp.w;
          if (dot(d, d) > r * r * 260.0) continue;
          if (dot(sN, bn.xyz) < 0.1) continue;
          // gravity projected into the surface: where runs go, and how steep the surface is
          vec3 g = uSDown - sN * dot(uSDown, sN);
          float steep = length(g);
          vec3 gdir = steep > 1e-3 ? g / steep : vec3(0.0);
          float hgt = dot(d, bn.xyz);
          vec3 dp = d - bn.xyz * hgt;
          float along = dot(dp, gdir);
          // a run may travel a long way down the face, but only a little off the splat's plane
          if (abs(hgt) > r * 0.9 + 0.012 + max(along, 0.0) * 0.25) continue;
          vec3 ax = normalize(cross(bn.xyz, vec3(0.31, 0.52, 0.79)));
          vec3 ay = cross(bn.xyz, ax);
          vec2 uv = vec2(dot(dp, ax), dot(dp, ay));
          float seed = fract(bn.w * 0.731 + float(i) * 0.37);
          float nz = texture2D(uSNoise, uv / (r * 7.0) + seed * 5.0).r;
          float nf = texture2D(uSNoise, uv / (r * 1.7) + seed * 3.0).g;
          float rr = length(dp);
          float age = max(0.0, uSTime - bn.w);
          float pop = smoothstep(0.0, 0.05, age);
          float blot = (1.0 - smoothstep(r * (0.42 + nz * 0.7), r * (0.56 + nz * 0.8), rr)) * pop;
          float fleck = smoothstep(0.66, 0.72, nf) * (1.0 - smoothstep(r * 1.1, r * 3.0, rr)) * pop;
          // runs: separate lanes that creep down the surface and end in a bead
          vec3 side = cross(bn.xyz, gdir);
          float sx = dot(dp, side);
          float lane = texture2D(uSNoise, vec2(sx / (r * 1.5) + seed * 7.0, seed * 3.0)).a;
          float grow = 1.0 - exp(-age * 0.55);
          float runLen = r * 11.0 * steep * grow * smoothstep(0.38, 0.8, lane);
          float inLane = smoothstep(0.5, 0.57, lane) * (1.0 - smoothstep(r * 0.55, r * 0.85, abs(sx)));
          float run = step(0.0, along) * (1.0 - smoothstep(runLen * 0.86, runLen + 0.004, along)) * inLane * step(0.004, runLen);
          float bead = inLane * (1.0 - smoothstep(0.0, r * 0.4, abs(along - runLen))) * step(r * 0.8, runLen);
          float b = max(blot, max(fleck * 0.9, run));
          gSBlood = max(gSBlood, b);
          gSThick = max(gSThick, max(blot * clamp(1.0 - rr / (r * 0.8), 0.0, 1.0), max(run * 0.55, bead)));
          gSDry = max(gSDry, b * smoothstep(20.0, 110.0, age));
        }
        for (int i = 0; i < SH_MAX; i++) {
          if (i >= uSHitCount || uSKind >= 4) break;
          vec4 hp = uSHit[i];
          vec4 hn = uSHitN[i];
          vec3 d = vSObj - hp.xyz;
          float r = hp.w;
          if (dot(d, d) > r * r * 40.0) continue;
          if (dot(sN, hn.xyz) < 0.15) continue;
          float hgt = dot(d, hn.xyz);
          if (abs(hgt) > r * 2.0 + 0.008) continue;
          vec3 dp = d - hn.xyz * hgt;
          vec3 ax = normalize(cross(hn.xyz, vec3(0.31, 0.52, 0.79)));
          vec3 ay = cross(hn.xyz, ax);
          vec2 uv = vec2(dot(dp, ax), dot(dp, ay));
          // wood splinters along the grain: stretch the damage along one axis
          if (uSKind == 1) uv.x *= 0.45;
          float rr = length(uv);
          float nz = texture2D(uSNoise, uv / (r * 6.0) + hn.w).r;
          float hole = 1.0 - smoothstep(r * 0.6, r * (0.85 + nz * 0.5), rr);
          float chip = 1.0 - smoothstep(r * 1.1, r * (2.0 + nz * 2.6), rr);
          gSHole = max(gSHole, hole);
          gSChip = max(gSChip, chip);
        }
        // ---- furniture / fittings styles
        for (int i = 0; i < SH_MAX; i++) {
          if (i >= uSHitCount || uSKind < 4) break;
          vec4 hp = uSHit[i];
          vec4 hn = uSHitN[i];
          vec3 d = vSObj - hp.xyz;
          float r = hp.w;
          bool crk = uSKind == 4 || uSKind == 10;
          float ext = crk ? 34.0 : uSKind == 9 ? 7.0 : uSKind == 12 ? 6.0 : 8.0;
          if (dot(d, d) > r * r * ext * ext) continue;
          float facing = dot(sN, hn.xyz);
          if (uSKind == 4 ? abs(facing) < 0.5 : facing < 0.15) continue;
          float hgt = dot(d, hn.xyz);
          if (abs(hgt) > r * 2.0 + (uSKind == 4 ? 0.025 : 0.008)) continue;
          vec3 dp = d - hn.xyz * hgt;
          vec3 ax = normalize(cross(hn.xyz, vec3(0.31, 0.52, 0.79)));
          vec3 ay = cross(hn.xyz, ax);
          vec2 uv = vec2(dot(dp, ax), dot(dp, ay));
          float seed = hn.w;
          if (uSKind == 11) uv.x *= 0.38; // splinters run along the grain
          float rr = length(uv);
          float nz = texture2D(uSNoise, uv / (r * 6.0) + seed).r;
          float nz2 = texture2D(uSNoise, uv / (r * 2.2) + seed * 1.7).g;
          if (crk || uSKind == 6 || uSKind == 7) {
            // cracks: spokes from the hole (glass, screens) or a few short hairlines (ceramic, plastic)
            float ang = atan(uv.y, uv.x);
            float reach = crk ? r * (13.0 + 15.0 * fract(seed * 3.7)) : r * (3.5 + 2.5 * fract(seed * 2.3));
            float nsp = crk ? 7.0 + floor(fract(seed * 5.3) * 5.0) : 3.0 + floor(fract(seed * 4.1) * 3.0);
            float wob = (texture2D(uSNoise, vec2(rr / (r * 9.0) + seed, seed * 0.37)).g - 0.5) * 0.8;
            float a = ang / 6.2831853 * nsp + wob + seed;
            float sid = floor(a + 0.5);
            float da = abs(a - sid) / nsp * 6.2831853 * rr;
            float len = reach * (0.35 + 0.65 * sfxHash(sid + seed * 7.0));
            float w = max(mix(0.0011, 0.0004, clamp(rr / reach, 0.0, 1.0)), sPx * 0.75);
            float vis = clamp(0.0009 / w + 0.15, 0.0, 1.0); // thin lines fade out instead of aliasing
            float spoke = (1.0 - smoothstep(w * 0.5, w, da)) * (1.0 - smoothstep(len * 0.8, len, rr)) * vis;
            float cr = spoke;
            if (crk) {
              // broken concentric rings between the spokes
              float ringP = r * (4.5 + 3.0 * fract(seed * 1.9));
              float rq = rr + (texture2D(uSNoise, vec2(ang * 0.6, seed)).b - 0.5) * ringP * 0.5;
              float rk = rq / ringP;
              float dr = abs(rk - floor(rk + 0.5)) * ringP;
              float on = step(0.6, rk) * (1.0 - step(3.4, rk)) * step(0.42, texture2D(uSNoise, vec2(ang * 0.9 + seed, floor(rk + 0.5) * 0.31)).r);
              float ring = (1.0 - smoothstep(w * 0.4, w * 0.9, dr)) * on * (1.0 - smoothstep(len * 0.55, len * 0.75, rr)) * vis;
              float crush = 1.0 - smoothstep(r * 1.1, r * (2.0 + nz * 1.6), rr);
              cr = max(cr, max(ring * 0.85, crush * (0.55 + 0.4 * nz2)));
            }
            gSCrack = max(gSCrack, cr);
          }
          float hole = 0.0, chip = 0.0;
          if (uSKind == 4) {
            hole = 1.0 - smoothstep(r * 0.5, r * (0.65 + nz * 0.3), rr);
          } else if (uSKind == 10) {
            hole = 1.0 - smoothstep(r * 0.5, r * (0.7 + nz * 0.3), rr);
            // liquid crystal bleeding out of the break, and dead pixel columns
            gSInk = max(gSInk, 1.0 - smoothstep(r * (2.0 + nz * 3.0), r * (4.0 + nz * 7.0), rr));
            float cx = abs(dp.x - (fract(seed * 7.3) - 0.5) * r * 12.0);
            gSFibre = max(gSFibre, (1.0 - smoothstep(0.0, max(0.0016, sPx), cx)) * step(0.35, fract(seed * 2.9)));
          } else if (uSKind == 5) {
            // torn cloth: the hole shows the stuffing, threads fray round it, cloth puckers in
            float tear = 1.0 - smoothstep(r * 0.8, r * (1.15 + nz * 0.9), rr);
            float fray = 1.0 - smoothstep(r * 1.2, r * (2.0 + nz * 1.8), rr);
            hole = tear;
            chip = fray;
            gSBump = min(gSBump, -0.004 * fray) + 0.003 * tear * nz2;
          } else if (uSKind == 6) {
            hole = 1.0 - smoothstep(r * 0.4, r * (0.55 + nz * 0.3), rr);
            chip = 1.0 - smoothstep(r * (1.2 + nz2 * 0.6), r * (1.8 + nz * 1.6), rr);
            gSBump = min(gSBump, -0.0025 * chip);
          } else if (uSKind == 7) {
            hole = 1.0 - smoothstep(r * 0.5, r * (0.65 + nz * 0.3), rr);
            chip = 1.0 - smoothstep(r * 1.0, r * (2.2 + nz * 1.6), rr);
            gSBump = min(gSBump, -0.0015 * chip);
          } else if (uSKind == 8) {
            hole = 1.0 - smoothstep(r * 0.65, r * (0.85 + nz * 0.5), rr);
            chip = 1.0 - smoothstep(r * 1.0, r * (1.6 + nz * 1.4), rr);
            gSBump = min(gSBump, -0.003 * chip);
          } else if (uSKind == 9) {
            // dent: a dish pushed in with a slight rim, paint flaked back to bright steel
            float q = rr / (r * 3.6);
            gSBump = min(gSBump, -0.0055 * exp(-q * q * 2.0) + 0.0007 * exp(-(q - 1.3) * (q - 1.3) * 6.0));
            hole = 1.0 - smoothstep(r * 0.45, r * (0.6 + nz * 0.25), rr);
            chip = 1.0 - smoothstep(r * (0.9 + nz2 * 0.6), r * (1.4 + nz * 1.4), rr);
          } else if (uSKind == 11) {
            hole = 1.0 - smoothstep(r * 0.3, r * (0.45 + nz * 0.3), rr);
            chip = 1.0 - smoothstep(r * 0.8, r * (1.6 + nz * 2.2), rr);
            float fib = texture2D(uSNoise, vec2(uv.x / (r * 5.0), uv.y / (r * 0.35)) + seed).r;
            gSFibre = max(gSFibre, chip * smoothstep(0.45, 0.62, fib));
            gSBump = max(gSBump, 0.0008 * chip * fib);
          } else if (uSKind == 12) {
            hole = 1.0 - smoothstep(r * 0.55, r * (0.75 + nz * 0.4), rr);
            chip = 1.0 - smoothstep(r * (1.3 + nz2), r * (2.0 + nz * 2.5), rr);
            gSBump = min(gSBump, -0.004 * chip);
          }
          gSHole = max(gSHole, hole);
          gSChip = max(gSChip, chip);
        }
        gSChip *= 1.0 - gSHole;
        vec3 base = diffuseColor.rgb;
        // freshly exposed material around a strike
        vec3 chipCol = uSKind == 0 ? vec3(0.56, 0.54, 0.5)
                     : uSKind == 1 ? vec3(0.62, 0.5, 0.33)
                     : uSKind == 2 ? vec3(0.62, 0.62, 0.6)
                     : base * 0.55;
        vec3 col = mix(base, chipCol, gSChip * (uSKind == 2 ? 0.9 : 0.8));
        col = mix(col, vec3(0.012, 0.011, 0.01), gSHole);
        // blood: thin films stain the material, thick blood is nearly opaque and very dark
        vec3 fresh = mix(col * vec3(0.5, 0.05, 0.045) + vec3(0.055, 0.001, 0.001), vec3(0.05, 0.0, 0.0005), gSThick);
        vec3 dried = mix(col * vec3(0.3, 0.07, 0.05) + vec3(0.03, 0.003, 0.002), vec3(0.03, 0.003, 0.002), gSThick);
        col = mix(col, mix(fresh, dried, gSDry), gSBlood * (uSKind == 3 ? 0.9 : 0.96));
        if (uSKind >= 4) {
          // furniture styles: undo the generic chip / hole colouring above and do it per material
          col = base;
          float k = uSKind == 6 ? 0.0 : 1.0;
          if (uSKind == 4) {
            col = mix(col, vec3(0.8, 0.84, 0.84), gSCrack);
          } else if (uSKind == 10) {
            col = mix(col, vec3(0.012, 0.01, 0.016), gSInk * 0.92);
            col = mix(col, vec3(0.55, 0.6, 0.65), gSCrack * 0.75);
            col = mix(col, vec3(0.3, 0.8, 0.9) * (0.5 + 0.5 * sin(vSObj.x * 900.0)), gSFibre * 0.8);
            col = mix(col, vec3(0.01), gSHole);
          } else if (uSKind == 5) {
            float tuft = texture2D(uSNoise, vSObj.xy * 31.0 + vSObj.z * 17.0).r;
            col = mix(col, col * 0.72 + vec3(0.06, 0.055, 0.05), gSChip * 0.55 * (1.0 - gSHole));
            col = mix(col, vec3(0.78, 0.76, 0.72) * (0.55 + 0.5 * tuft), gSHole);
          } else if (uSKind == 6) {
            col = mix(col, vec3(0.86, 0.84, 0.8), gSChip * (1.0 - gSHole));
            col = mix(col, col * 0.25, gSCrack * 0.7);
            col = mix(col, vec3(0.18, 0.17, 0.16), gSHole);
          } else if (uSKind == 7) {
            col = mix(col, mix(col, vec3(0.85), 0.5), gSChip * (1.0 - gSHole));
            col = mix(col, col * 0.35, gSCrack * 0.6);
            col = mix(col, vec3(0.015), gSHole);
          } else if (uSKind == 8) {
            col = mix(col, vec3(0.72, 0.6, 0.42), gSChip * (1.0 - gSHole) * 0.8);
            col = mix(col, vec3(0.05, 0.035, 0.02), gSHole);
          } else if (uSKind == 9) {
            col = mix(col, vec3(0.6, 0.6, 0.6), gSChip * (1.0 - gSHole));
            col = mix(col, vec3(0.012), gSHole);
          } else if (uSKind == 11) {
            col = mix(col, vec3(0.62, 0.5, 0.34) * (0.8 + 0.3 * gSFibre), gSChip * 0.85);
            col = mix(col, vec3(0.86, 0.76, 0.58), gSFibre * 0.8);
            col = mix(col, vec3(0.02, 0.014, 0.01), gSHole);
          } else if (uSKind == 12) {
            col = mix(col, vec3(0.88, 0.87, 0.84), gSChip * 0.9);
            col = mix(col, vec3(0.1, 0.1, 0.095), gSHole);
          }
          vec3 fresh2 = mix(col * vec3(0.5, 0.05, 0.045) + vec3(0.055, 0.001, 0.001), vec3(0.05, 0.0, 0.0005), gSThick);
          vec3 dried2 = mix(col * vec3(0.3, 0.07, 0.05) + vec3(0.03, 0.003, 0.002), vec3(0.03, 0.003, 0.002), gSThick);
          col = mix(col, mix(fresh2, dried2, gSDry), gSBlood * (uSKind == 5 ? 0.9 : 0.96));
          if (uSKind == 4) {
            diffuseColor.a = max(diffuseColor.a, max(gSCrack * 0.88, gSBlood * 0.93));
            if (gSHole > 0.5) discard;
          }
        }
        diffuseColor.rgb = col;
      }`
    )
    .replace(
      '#include <roughnessmap_fragment>',
      /* glsl */ `#include <roughnessmap_fragment>
      {
        float wet = uSKind == 2 ? 0.07 : uSKind == 3 ? 0.5 : 0.22;
        roughnessFactor = mix(roughnessFactor, mix(mix(wet, 0.05, gSThick), 0.62, gSDry), gSBlood);
        float chipR = uSKind == 2 || uSKind == 9 ? 0.28 : uSKind == 6 ? 0.85 : 0.95;
        roughnessFactor = mix(roughnessFactor, chipR, gSChip * (uSKind == 5 ? 0.6 : 1.0));
        roughnessFactor = mix(roughnessFactor, 1.0, gSHole);
        if (uSKind == 4 || uSKind == 10) roughnessFactor = mix(roughnessFactor, 0.45, gSCrack);
      }`
    )
    .replace(
      '#include <metalnessmap_fragment>',
      /* glsl */ `#include <metalnessmap_fragment>
      if (uSKind == 9) metalnessFactor = mix(metalnessFactor, 1.0, gSChip * (1.0 - gSHole));
      metalnessFactor *= (1.0 - gSBlood) * (1.0 - gSHole);`
    )
    .replace(
      '#include <normal_fragment_maps>',
      /* glsl */ `#include <normal_fragment_maps>
      if (uSKind >= 4) {
        // surface relief of the marks (metres), turned into a shading normal like a bump map
        vec3 sPos = -vViewPosition;
        vec3 sSx = dFdx(sPos), sSy = dFdy(sPos);
        float sHx = dFdx(gSBump), sHy = dFdy(gSBump);
        vec3 sR1 = cross(sSy, normal), sR2 = cross(normal, sSx);
        float sDet = dot(sSx, sR1) * faceDirection;
        vec3 sGrad = sign(sDet) * (sHx * sR1 + sHy * sR2);
        if (abs(sDet) > 1e-12) normal = normalize(abs(sDet) * normal - sGrad);
      }`
    )
    .replace(
      '#include <emissivemap_fragment>',
      /* glsl */ `#include <emissivemap_fragment>
      if (uSKind == 10) totalEmissiveRadiance *= (1.0 - gSInk) * (1.0 - gSHole) * (1.0 - gSCrack * 0.6);`
    );
}
