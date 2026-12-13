// Procedural human characters: materials (skin, cloth, eyes, hair), per-character assembly from the
// shared generated geometry, looks/variations, dual-quaternion skinning and the CPU hit proxy.
import * as THREE from 'three';
import { RIG, createSkeleton } from './humanrig.js';
import { buildHumanAssets, EYE } from './humanparts.js';
import { makeWoundUniforms, patchWounds, BUMP_PARS } from './wounds.js';
import { detailTexture } from './humantex.js';

export { buildHumanAssets };
const V3 = THREE.Vector3;
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[(Math.random() * a.length) | 0];
const NB = RIG.names.length;
/** debug view for all character materials: 0 off, 1 baked AO, 2 curvature, 3 thinness, 4 zones, 5 wound part id, 6 albedo */
export const HUMAN_DEBUG = { value: 0 };

// ---- dual quaternion skinning ----------------------------------------------------------------------
// Linear blend skinning collapses twisted forearms ("candy wrapper") and loses volume in bent
// elbows and knees. Every character uploads one rigid dual quaternion per bone (character space)
// plus a uniform scale about the bone's bind position (so hideHead's scale still works).
const DQ_PARS = /* glsl */ `
  uniform highp sampler2D uDQ;
  uniform float uBulkT; uniform float uBulkL; uniform float uTuck;
  attribute vec4 aSurf; attribute vec4 aZone;
  varying vec4 vSurf; varying vec4 vZone; varying vec3 vTPos;
  uniform mat4 uArmT[2];
  vec4 dqFetch(int b, int c) { return texelFetch(uDQ, ivec2(b * 3 + c, 0), 0); }
  vec3 qRot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
  vec4 gDqR; vec4 gDqD; vec3 gPivotOff;
`;
const DQ_BASE = /* glsl */ `
  #ifdef USE_SKINNING
  {
    ivec4 si = ivec4(skinIndex + 0.5);
    vec4 r0 = dqFetch(si.x, 0), r1 = dqFetch(si.y, 0), r2 = dqFetch(si.z, 0), r3 = dqFetch(si.w, 0);
    vec4 d0 = dqFetch(si.x, 1), d1 = dqFetch(si.y, 1), d2 = dqFetch(si.z, 1), d3 = dqFetch(si.w, 1);
    vec4 sw = skinWeight;
    float s1 = dot(r0, r1) < 0.0 ? -1.0 : 1.0, s2 = dot(r0, r2) < 0.0 ? -1.0 : 1.0, s3 = dot(r0, r3) < 0.0 ? -1.0 : 1.0;
    vec4 bR = r0 * sw.x + r1 * (sw.y * s1) + r2 * (sw.z * s2) + r3 * (sw.w * s3);
    vec4 bD = d0 * sw.x + d1 * (sw.y * s1) + d2 * (sw.z * s2) + d3 * (sw.w * s3);
    float bl = max(length(bR), 1e-6);
    gDqR = bR / bl; gDqD = bD / bl;
    // per-bone uniform scale about the bone's bind position, blended linearly
    vec4 c0 = dqFetch(si.x, 2), c1 = dqFetch(si.y, 2), c2 = dqFetch(si.z, 2), c3 = dqFetch(si.w, 2);
    gPivotOff = vec3(0.0);
    vec3 P = position;
    gPivotOff += sw.x * (c0.xyz + c0.w * (P - c0.xyz) - P);
    gPivotOff += sw.y * (c1.xyz + c1.w * (P - c1.xyz) - P);
    gPivotOff += sw.z * (c2.xyz + c2.w * (P - c2.xyz) - P);
    gPivotOff += sw.w * (c3.xyz + c3.w * (P - c3.xyz) - P);
  }
  #endif
`;
const DQ_NORMAL = /* glsl */ `
  #ifdef USE_SKINNING
    objectNormal = qRot(gDqR, objectNormal);
  #endif
`;
const DQ_POS = /* glsl */ `
  #ifdef USE_SKINNING
  {
    vec3 ps = transformed + gPivotOff;
    vec3 tr = 2.0 * (gDqR.w * gDqD.xyz - gDqD.w * gDqR.xyz + cross(gDqR.xyz, gDqD.xyz));
    transformed = qRot(gDqR, ps) + tr;
  }
  #endif
`;
// runs right after begin_vertex (bind space): body-mass variation and the tucked shirt waist
const BEGIN_EXTRA = /* glsl */ `
  vSurf = aSurf; vZone = aZone;
  vTPos = aPart > 0.5 && aPart < 1.5 ? (uArmT[0] * vec4(position, 1.0)).xyz : aPart > 1.5 && aPart < 2.5 ? (uArmT[1] * vec4(position, 1.0)).xyz : position;
  {
    // belly / torso mass (front-weighted) and limb thickness
    float torsoM = smoothstep(1.43, 1.3, position.y) * smoothstep(0.86, 0.98, position.y) * (aPart < 0.5 ? 1.0 : 0.0);
    float belly = exp(-pow((position.y - 1.1) / 0.13, 2.0)) * smoothstep(-0.06, 0.08, position.z);
    float limb = (aPart > 0.5 && aPart < 2.5) ? smoothstep(0.2, 0.26, abs(vTPos.x)) * (1.0 - smoothstep(0.66, 0.74, abs(vTPos.x))) : 0.0;
    float leg = aPart > 2.5 ? smoothstep(0.12, 0.3, position.y) * smoothstep(0.98, 0.8, position.y) : 0.0;
    float infl = uBulkT * (torsoM * 0.006 + belly * 0.022) + uBulkL * (limb * 0.006 + leg * 0.006);
    infl -= uTuck * 0.011 * smoothstep(1.1, 1.035, position.y) * (aPart < 0.5 ? 1.0 : 0.0);
    transformed += normal * infl;
  }
`;

function patchCommonVertex(sh, extraUniforms) {
  Object.assign(sh.uniforms, extraUniforms);
  sh.uniforms.uDebug = HUMAN_DEBUG;
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\n' + DQ_PARS)
    .replace('#include <skinbase_vertex>', DQ_BASE)
    .replace('#include <skinnormal_vertex>', DQ_NORMAL)
    .replace('#include <skinning_vertex>', DQ_POS)
    .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + BEGIN_EXTRA);
}
// shared fragment helpers (after wounds' pars so vBindPos/vBindNrm exist)
const FRAG_COMMON = /* glsl */ `
  uniform sampler2D uDetail;
  varying vec4 vSurf; varying vec4 vZone; varying vec3 vTPos;
  float gAO; uniform float uDebug;
  vec3 debugCol(vec3 albedo) {
    if (uDebug < 1.5) return vec3(vSurf.x);
    if (uDebug < 2.5) return vec3(0.5 + vSurf.y * 0.5, 0.5, 0.5 - vSurf.y * 0.5);
    if (uDebug < 3.5) return vec3(vSurf.z);
    if (uDebug < 4.5) return vZone.xyz + vZone.w * vec3(1.0, 1.0, 0.0);
    if (uDebug < 5.5) return vec3(vPart < 0.5 ? 1.0 : 0.0, vPart > 0.5 && vPart < 2.5 ? 1.0 : 0.0, vPart > 2.5 ? 1.0 : 0.0) * (0.5 + 0.5 * mod(vPart, 2.0));
    return albedo;
  }
  vec3 gAlb;
  vec4 triD(vec3 p, float s) {
    vec3 w = abs(normalize(vBindNrm)); w = w * w; w = w * w; w /= (w.x + w.y + w.z);
    return texture2D(uDetail, p.yz * s) * w.x + texture2D(uDetail, p.xz * s + 0.37) * w.y + texture2D(uDetail, p.xy * s + 0.71) * w.z;
  }
  float blob(vec3 p, vec3 c, vec3 r) { vec3 q = (p - c) / r; return exp(-dot(q, q)); }
  float line1(float d, float w) { return 1.0 - smoothstep(w * 0.5, w, abs(d)); }
  // a sewn seam at signed distance d (m): a shallow groove plus a dashed stitch line beside it
  float gSeamH; float gStitch;
  void seam(float d, float u, float gate) {
    if (gate <= 0.0) return;
    float g = exp(-d * d / (0.0012 * 0.0012));
    gSeamH = min(gSeamH, 1.0 - g * gate);
    float st = line1(abs(d) - 0.0042, 0.0011) * step(0.35, fract(u * 260.0));
    gStitch = max(gStitch, st * gate);
  }
`;
// apply the baked ambient occlusion to indirect light (and a little to direct: micro-shadowing)
const AO_APPLY = /* glsl */ `
  #include <aomap_fragment>
  if (uDebug > 0.5) { reflectedLight.indirectDiffuse = vec3(0.0); reflectedLight.directDiffuse = debugCol(gAlb); reflectedLight.directSpecular = vec3(0.0); reflectedLight.indirectSpecular = vec3(0.0); }
  reflectedLight.indirectDiffuse *= gAO;
  reflectedLight.indirectSpecular *= mix(1.0, gAO, 0.8);
  reflectedLight.directDiffuse *= mix(1.0, gAO, 0.35);
  reflectedLight.directSpecular *= mix(1.0, gAO, 0.5);
`;

function armTMatrices() {
  const out = [];
  for (const S of ['Left', 'Right']) {
    const t = RIG.tpos.get(S + 'Arm');
    out.push(new THREE.Matrix4().makeTranslation(t.x, t.y, t.z).multiply(RIG.bind.get(S + 'Arm').clone().invert()));
  }
  return out;
}
const ARM_T = armTMatrices();

// ---- skin ---------------------------------------------------------------------------------------------
const SKIN_PARS = /* glsl */ `
  float gLip;
  // vermilion of the lips, drawn from the mouth line: a cupid's bow on top, a fuller lower lip
  float lipMask(vec3 b, float n) {
    float ax = abs(b.x);
    float u = clamp(ax / 0.0238, 0.0, 1.0);
    float yUp = 1.6194 + 0.0058 * pow(1.0 - u * u, 0.6) + 0.0007 * exp(-pow((ax - 0.0055) / 0.0035, 2.0)) - 0.0011 * exp(-pow(ax / 0.0022, 2.0));
    float yLo = 1.6194 - 0.0092 * pow(1.0 - pow(clamp(ax / 0.0232, 0.0, 1.0), 2.0), 0.8);
    float e = 0.0006 + (n - 0.5) * 0.0003;
    float m = smoothstep(yUp + e, yUp - e, b.y) * smoothstep(yLo - e, yLo + e, b.y);
    return m * step(0.074, b.z) * (1.0 - smoothstep(0.022, 0.0245, ax));
  }

  uniform float uFace; uniform vec3 uHairCol; uniform float uHairAmt; uniform float uBeard;
  uniform float uGlove; uniform vec3 uGloveCol; uniform vec3 uWrist; uniform vec3 uHandDir; uniform vec4 uCut; uniform vec3 uCutDir;
  uniform float uSkinVar; uniform float uGrime; uniform float uSweat; uniform float uArmHair;
  float gGlove; vec3 gWrap; float gOil;
  ${BUMP_PARS}
  ${FRAG_COMMON}
`;
const SKIN_PRE = /* glsl */ `
  gGlove = 0.0; gOil = 0.0;
  // skin hidden under clothing is dropped so it can never poke through
  if (uCut.w > 0.5 && uCut.w < 1.5 && dot(vBindPos - uCut.xyz, uCutDir) < 0.0) discard;
  if (uCut.w > 1.5 && vBindPos.y < 1.5 && (vBindPos.y < 1.4 || length(vBindPos.xz - vec2(0.0, -0.012)) > 0.079)) discard;
  {
    vec3 bpc = vBindPos;
    vec3 p = vec3(abs(bpc.x), bpc.y, bpc.z);
    vec3 tp = vTPos; vec3 at = vec3(abs(tp.x), tp.y, tp.z);
    float ao = vSurf.x, curv = vSurf.y, thin = vSurf.z;
    gAO = mix(1.0, ao, 0.85);
    vec4 dt = triD(bpc, 33.0);
    float sn = triNoise(bpc, 2.7), sn2 = triNoise(bpc, 8.0), sn3 = triNoise(bpc, 21.0);
    vec3 skin = diffuseColor.rgb;
    // melanin / haemoglobin mottling
    skin *= 0.93 + 0.14 * sn;
    skin = mix(skin, skin * vec3(1.08, 0.86, 0.82), smoothstep(0.45, 0.8, sn2) * 0.3 * uSkinVar);
    skin = mix(skin, skin * vec3(0.92, 0.9, 0.82), smoothstep(0.55, 0.85, sn3) * 0.18);
    skin *= 0.97 + 0.06 * dt.b;
    // creases read darker and redder; thin, well-perfused parts (ears, nose wings, knuckles) redder
    skin = mix(skin * vec3(0.72, 0.55, 0.52), skin, smoothstep(0.3, 0.95, ao));
    skin = mix(skin, skin * vec3(1.1, 0.86, 0.82), clamp(thin * 0.6, 0.0, 1.0) * 0.35);
    gWrap = vec3(0.55, 0.24, 0.14) * (1.0 + thin * 0.9 + max(curv, 0.0) * 0.4);
    gLip = uFace > 0.5 ? lipMask(bpc, dt.b) : 0.0;
    if (uFace > 0.5) {
      float ze = vZone.y, zd = vZone.z, zn = vZone.w;
      float zl = gLip;
      skin = mix(skin, skin * vec3(1.08, 0.84, 0.8), ze * 0.4 + zn * 0.2);
      float flush = blob(p, vec3(0.043, 1.646, 0.062), vec3(0.026, 0.022, 0.028)) + blob(p, vec3(0.0, 1.653, 0.118), vec3(0.012, 0.01, 0.01)) * 0.6;
      skin = mix(skin, skin * vec3(1.06, 0.86, 0.83), clamp(flush, 0.0, 1.0) * 0.3);
      skin *= 1.0 - blob(p, vec3(0.032, 1.675, 0.077), vec3(0.017, 0.006, 0.012)) * 0.1; // under-eye
      skin = mix(skin, skin * vec3(0.94, 0.86, 0.88), blob(p, vec3(0.031, 1.693, 0.08), vec3(0.016, 0.005, 0.01)) * 0.2); // upper lid
      // lips: darker, redder, a lighter highlight band; mouth interior
      vec3 lipc = skin * vec3(0.8, 0.5, 0.5) + vec3(0.02, 0.0, 0.0);
      skin = mix(skin, lipc, smoothstep(0.1, 0.8, zl) * 0.9);
      float mouth = (1.0 - smoothstep(0.9, 1.15, length((bpc - vec3(0.0, 1.6175, 0.064)) / vec3(0.0205, 0.0102, 0.02)))) * smoothstep(0.09, 0.083, bpc.z);
      mouth = max(mouth, (1.0 - smoothstep(0.0009, 0.0016, abs(bpc.y - 1.6194))) * step(p.x, 0.024) * step(bpc.z, 0.092) * step(0.072, bpc.z));
      skin = mix(skin, vec3(0.05, 0.01, 0.01), mouth);
      // lid margin, lashes and the pink inner corner
      vec2 eo = vec2(p.x - ${(EYE.x + 0.0012).toFixed(4)}, bpc.y - ${(EYE.y - 0.0004).toFixed(4)});
      float ca = 0.9945, sa = 0.1045;
      eo = vec2(ca * eo.x + sa * eo.y, -sa * eo.x + ca * eo.y) / vec2(0.0143, 0.0056);
      float el = length(eo);
      float inEye = step(0.072, bpc.z) * step(length(p - vec3(${EYE.x}, ${EYE.y}, ${EYE.z})), 0.0175);
      float strand = texture2D(uDetail, vec2(p.x * 9.0, p.y * 70.0)).a;
      float lash = smoothstep(0.82, 1.0, el) * (1.0 - smoothstep(1.02, 1.4 - 0.25 * step(eo.y, 0.0), el)) * inEye * (0.35 + 0.65 * step(0.0, eo.y)) * (0.6 + 0.4 * strand);
      skin = mix(skin, skin * vec3(0.72, 0.42, 0.42), (1.0 - smoothstep(0.88, 1.0, el)) * inEye * 0.8);
      skin = mix(skin, uHairCol * 0.35, lash * 0.85);
      skin = mix(skin, vec3(0.55, 0.22, 0.22), blob(p, vec3(${(EYE.x - 0.0135).toFixed(4)}, ${EYE.y}, 0.0835), vec3(0.0025, 0.0025, 0.003)) * 0.7 * inEye);
      // eyebrows
      float bx = (p.x - 0.009) / 0.045;
      float browY = 1.7055 + 0.0058 * sin(clamp(bx, 0.0, 1.0) * 2.4) - 0.001 * bx;
      float bw = mix(0.0052, 0.0019, smoothstep(0.25, 1.0, bx));
      float bstr = texture2D(uDetail, vec2(p.x * 14.0 + p.y * 3.0, p.y * 140.0 - p.x * 30.0)).a;
      float brow = (1.0 - smoothstep(bw * 0.55, bw * 1.2, abs(p.y - browY + (bstr - 0.5) * 0.0012))) * smoothstep(-0.02, 0.1, bx) * (1.0 - smoothstep(0.9, 1.05, bx)) * step(0.068, p.z);
      brow *= 0.45 + 0.55 * smoothstep(0.3, 0.7, bstr);
      skin = mix(skin, uHairCol * 0.55, brow * 0.9);
      // cropped hair inside the hairline
      float hstr = texture2D(uDetail, vec2(atan(bpc.x, bpc.z + 0.03) * 0.9, bpc.y * 9.0)).a;
      float jit = (hstr - 0.5) * 0.005;
      float hl = dot(bpc - vec3(0.0, 1.744, 0.07), vec3(0.0, -0.62, 0.78));
      float nape = dot(bpc - vec3(0.0, 1.63, -0.06), vec3(0.0, -0.94, 0.33));
      // temples and sideburns: the hair stops on a slanted line in front of the ear, and goes around it
      float tmp = bpc.z - (0.03 + (p.y - 1.66) * 0.95);
      float side = smoothstep(0.035, 0.05, p.x);
      float earGap = length((p - vec3(0.0745, 1.667, -0.012)) / vec3(0.03, 0.036, 0.026));
      float sideburn = smoothstep(1.652, 1.658, p.y + jit);
      float scalp = smoothstep(0.004, -0.006, hl + jit) * smoothstep(0.004, -0.006, nape + jit)
        * mix(1.0, smoothstep(0.003, -0.003, tmp + jit) * sideburn * smoothstep(0.95, 1.1, earGap + jit * 20.0), side);
      float fol = smoothstep(0.42, 0.7, texture2D(uDetail, bpc.xy * 70.0 + bpc.z * 60.0).b);
      skin = mix(skin, mix(skin * 0.82, uHairCol * (0.55 + 0.6 * fol), 0.35 + 0.65 * uHairAmt), scalp * min(1.0, uHairAmt * 1.6));
      gOil = scalp * 0.2;
      // beard: stubble or the skin under a short beard
      // cheek line: from the sideburn down and forward to the mouth corner; the neck line fades softly
      float yU = mix(1.6365, mix(1.661, 1.634, smoothstep(0.01, 0.075, bpc.z)), smoothstep(0.026, 0.06, p.x)) + (hstr - 0.5) * 0.006;
      float yL = mix(1.548, 1.584, smoothstep(0.045, -0.012, bpc.z));
      float bm = smoothstep(yU + 0.004, yU - 0.008, p.y) * smoothstep(yL - 0.012, yL + 0.01, p.y) * smoothstep(-0.02, 0.0, bpc.z) * (1.0 - smoothstep(0.072, 0.082, p.x));
      bm *= 1.0 - smoothstep(0.0, 0.5, zl);
      float stub = smoothstep(0.45, 0.75, texture2D(uDetail, bpc.xy * 95.0 + bpc.z * 83.0).b);
      vec3 shadowCol = mix(skin * vec3(0.8, 0.82, 0.86), uHairCol, 0.22);
      bm *= smoothstep(0.0, 0.4, bm + (hstr - 0.5) * 0.4);
      skin = mix(skin, mix(shadowCol, uHairCol * 0.8, stub * 0.5), bm * uBeard * (0.6 + 0.4 * stub));
      // oily T-zone
      gOil = max(gOil, blob(p, vec3(0.0, 1.735, 0.08), vec3(0.04, 0.03, 0.03)) * 0.7 + zn * 0.8 + blob(p, vec3(0.04, 1.655, 0.065), vec3(0.02, 0.02, 0.02)) * 0.3);
    } else {
      float zNail = vZone.x, zKn = vZone.y;
      // palms and soles of the fingers are paler and pinker, whatever the skin tone
      float palm = smoothstep(1.447, 1.437, at.y) * smoothstep(0.725, 0.75, at.x);
      skin = mix(skin, mix(skin, vec3(0.78, 0.55, 0.5), 0.35) * 1.12, palm * 0.6);
      skin = mix(skin, skin * vec3(1.1, 0.78, 0.74), zKn * 0.45);
      // elbow: rough, darker
      float elb = blob(at, vec3(0.468, 1.449, -0.055), vec3(0.025, 0.022, 0.012));
      skin = mix(skin, skin * vec3(0.86, 0.72, 0.68), elb * 0.5);
      // veins on the inner forearm and the back of the hand
      float vn = texture2D(uNoise, vec2(at.x * 3.1, at.z * 9.0 + at.y * 4.0)).r;
      float vein = (1.0 - smoothstep(0.0, 0.035, abs(vn - 0.5))) * smoothstep(0.55, 0.62, at.x) * (1.0 - smoothstep(0.83, 0.86, at.x));
      skin = mix(skin, skin * vec3(0.82, 0.86, 0.95), vein * 0.32 * (1.0 - zNail));
      // forearm hair: fine dark flecks on the outer forearm
      float hair = smoothstep(0.62, 0.8, texture2D(uDetail, vec2(at.x * 22.0, at.z * 90.0 + at.y * 60.0)).a) * smoothstep(0.38, 0.5, at.x) * (1.0 - smoothstep(0.72, 0.78, at.x)) * smoothstep(1.445, 1.46, at.y);
      skin = mix(skin, uHairCol * 0.6, hair * 0.18 * uArmHair);
      // nails: pink nail bed, pale free edge
      vec3 nailc = mix(skin, vec3(0.86, 0.64, 0.6), 0.55) * 1.1;
      skin = mix(skin, nailc, zNail);
      gOil = zNail * 1.4;
      // grime on the hands
      float grime = smoothstep(0.73, 0.76, at.x) * smoothstep(0.45, 0.75, triNoise(bpc, 30.0)) * uGrime;
      skin = mix(skin, skin * vec3(0.55, 0.5, 0.45), grime * 0.6);
    }
    if (uGlove > 0.5) {
      float gm = smoothstep(-0.034, -0.03, dot(bpc - uWrist, uHandDir));
      float fine = triNoise(bpc, 52.0);
      vec3 gc = uGloveCol * (0.8 + 0.4 * fine);
      // synthetic leather palm, knuckle pad
      gc = mix(gc, gc * 0.6 + vec3(0.015), smoothstep(1.447, 1.437, at.y) * 0.8);
      gc = mix(gc, gc * 1.4, vZone.y * 0.5);
      skin = mix(skin, gc, gm);
      gGlove = gm;
      gAO = mix(gAO, mix(1.0, ao, 0.6), gm);
    }
    diffuseColor.rgb = skin;
    gAlb = skin;
  }
`;
const SKIN_NORMAL = /* glsl */ `
  {
    vec4 dt = triD(vBindPos, 33.0);
    float fade = clamp(1.2 / max(0.25, vViewPosition.z), 0.0, 1.0);
    float hgt = dt.r * 0.65 + dt.g * 0.35;
    float s = 0.00005 * (1.0 + gOil * 0.3);
    // lips: fine vertical lines; knuckles: creases across the fingers
    hgt += gLip * sin(vBindPos.x * 2600.0 + dt.b * 3.0) * 0.4;
    hgt += vZone.y * (1.0 - uFace) * sin(vTPos.x * 1400.0 + dt.b * 2.0) * 0.6;
    normal = bumpBy(normal, -vViewPosition, hgt, mix(s, 0.0006, gGlove) * fade);
    float bigH = triNoise(vBindPos, 46.0);
    normal = bumpBy(normal, -vViewPosition, bigH, mix(0.00012, 0.0005, gGlove) * fade);
    roughnessFactor = mix(roughnessFactor, 0.42, clamp(gOil, 0.0, 1.0));
    roughnessFactor = mix(roughnessFactor, 0.33, gLip);
    roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.85, uSweat);
    roughnessFactor = mix(roughnessFactor, 0.8, gGlove);
  }
`;
// pre-integrated-style wrap lighting: red light bleeds past the terminator
const SSS_LIGHT = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
  'reflectedLight.directDiffuse += irradiance * diffuseBRDF * ( 1.0 - F );',
  /* glsl */ `{
    float ndl0 = dot( geometryNormal, directLight.direction );
    vec3 wr = gWrap * ( 1.0 - gGlove );
    vec3 wrapd = clamp( ( vec3( ndl0 ) + wr ) / ( 1.0 + wr ), 0.0, 1.0 );
    wrapd *= wrapd * ( 1.0 + wr * 0.6 ) / ( 1.0 + wr * 0.6 * wrapd );
    reflectedLight.directDiffuse += directLight.color * wrapd * diffuseBRDF * ( 1.0 - F );
  }`
);

function skinMaterial(look, wounds, char, opts) {
  const mat = new THREE.MeshPhysicalMaterial({ color: look.skin, roughness: 0.58, metalness: 0, specularIntensity: 0.6, envMapIntensity: 0.7, sheen: 0.15, sheenRoughness: 0.35, sheenColor: new THREE.Color(0.18, 0.13, 0.12) });
  const u = {
    uFace: { value: opts.face ? 1 : 0 },
    uHairCol: { value: new THREE.Color(look.hair) },
    uHairAmt: { value: look.hairStyle === 'bald' ? 0.1 : look.hairStyle === 'hair' ? 0.9 : 0.75 },
    uBeard: { value: look.beardStyle === 'short' ? 0.95 : look.beard ?? 0.3 },
    uGlove: { value: opts.glove ? 1 : 0 },
    uGloveCol: { value: new THREE.Color(look.gloveColor ?? 0x1a1a18) },
    uWrist: { value: opts.wrist || new V3() },
    uHandDir: { value: opts.handDir || new V3(1, 0, 0) },
    uCut: { value: opts.cut || new THREE.Vector4(0, 0, 0, 0) },
    uCutDir: { value: opts.cutDir || new V3(1, 0, 0) },
    uSkinVar: { value: 0.6 + Math.random() * 0.8 },
    uGrime: { value: look.grime ?? 0.4 },
    uSweat: { value: look.sweat ?? 0.25 },
    uArmHair: { value: look.armHair ?? 0.7 },
  };
  mat.onBeforeCompile = (sh) => {
    patchCommonVertex(sh, char.vu);
    Object.assign(sh.uniforms, u);
    patchWounds(sh, wounds, { cloth: false, pars: SKIN_PARS, pre: SKIN_PRE, normal: SKIN_NORMAL });
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <lights_physical_pars_fragment>', SSS_LIGHT)
      .replace('#include <aomap_fragment>', AO_APPLY);
  };
  mat.customProgramCacheKey = () => 'human_skin_v2';
  mat.userData.u = u;
  return mat;
}

// ---- cloth and gear -----------------------------------------------------------------------------------
// G_* garment kinds select the seam layout and weave at compile time
const GK = { shirt: 1, pants: 2, shoe: 3, cap: 4, gear: 5, knit: 6, hair: 7, belt: 8, facecloth: 9, watch: 10, beard: 11 };
const CLOTH_PARS = /* glsl */ `
  uniform float uPattern; uniform vec3 uColB; uniform vec3 uColC; uniform float uDirt; uniform float uDirtY; uniform float uWeave;
  uniform vec3 uColZ1; uniform vec3 uColZ2; uniform vec3 uColZ3; uniform vec3 uColZ4; uniform vec3 uStitchCol;
  uniform float uSleeveEnd; uniform float uPlacket; uniform float uTuckF; uniform float uFade;
  float gWeaveH; float gRough; float gMetal; float gAlpha;
  ${BUMP_PARS}
  ${FRAG_COMMON}
  // woven / knitted micro structure on one projection plane
  float weave2(vec2 q) {
    #if WEAVE == 0
      // jersey: columns of little V loops
      float col = q.x * 1150.0, row = q.y * 950.0;
      float v = abs(fract(col) - 0.5) * 2.0;
      return 0.5 + 0.5 * sin((row + v * 0.9) * 6.2832) * (0.6 + 0.4 * v);
    #elif WEAVE == 1
      // twill / denim: diagonal wales
      return 0.5 + 0.5 * sin((q.x * 620.0 + q.y * 620.0) * 6.2832 + sin(q.y * 1400.0) * 0.6);
    #elif WEAVE == 2
      // ripstop / cordura: plain weave with a reinforcement grid every 6 mm
      float pw = sin(q.x * 3900.0) * sin(q.y * 3900.0) * 0.35 + 0.5;
      vec2 gq = abs(fract(q * 166.0) - 0.5);
      return pw + (1.0 - smoothstep(0.03, 0.07, min(gq.x, gq.y))) * 0.5;
    #elif WEAVE == 3
      // rib knit
      return 0.5 + 0.5 * sin(q.x * 1300.0 * 6.2832 * 0.25);
    #elif WEAVE == 4
      // pebbled synthetic leather
      return texture2D(uDetail, q * 9.0).r;
    #else
      return 0.5;
    #endif
  }
  float weave(vec3 p) {
    vec3 w = abs(normalize(vBindNrm)); w = w * w; w = w * w; w /= (w.x + w.y + w.z);
    return weave2(p.zy) * w.x + weave2(p.xz) * w.y + weave2(p.xy) * w.z;
  }
`;
const CLOTH_PRE = /* glsl */ `
  gSeamH = 1.0; gStitch = 0.0; gRough = -1.0; gMetal = 0.0; gAlpha = 1.0;
  #if GARMENT == 1
    if (uTuckF > 0.5 && vBindPos.y < 1.028) discard;
  #endif
  {
    vec3 bpc = vBindPos;
    vec3 p = vec3(abs(bpc.x), bpc.y, bpc.z);
    vec3 tp = vTPos; vec3 at = vec3(abs(tp.x), tp.y, tp.z);
    float ao = vSurf.x, curv = vSurf.y;
    gAO = mix(1.0, ao, 0.9);
    float cn = triNoise(bpc, 3.0), cf = triNoise(bpc, 88.0);
    vec3 c = diffuseColor.rgb;
    // ---- print / pattern
    if (uPattern > 0.5 && uPattern < 1.5) {
      // woodland-style camouflage
      float a = texture2D(uNoise, bpc.xy * 2.1 + bpc.z * 1.7 + 0.3).r;
      float b = texture2D(uNoise, bpc.zy * 3.3 + bpc.x * 2.9).g;
      float d = texture2D(uNoise, bpc.xy * 5.3 - bpc.z * 4.1 + 0.6).b;
      c = mix(c, uColB, smoothstep(0.5, 0.53, a));
      c = mix(c, uColC, smoothstep(0.6, 0.63, b));
      c = mix(c, c * 0.55, smoothstep(0.66, 0.69, d) * 0.8);
    } else if (uPattern > 1.5 && uPattern < 2.5) {
      // heather: mixed light and dark fibres
      float h = triD(bpc * 1.0, 60.0).a;
      c *= 0.82 + 0.36 * h;
    } else if (uPattern > 2.5 && uPattern < 3.5) {
      // plaid (flannel): two crossing stripe sets in body / sleeve coordinates
      vec2 q = vPart > 0.5 && vPart < 2.5 ? vec2(at.y * 0.7 + at.z, at.x) : vec2(bpc.x, bpc.y);
      vec2 s1 = smoothstep(0.42, 0.46, abs(fract(q / 0.07) - 0.5)) * vec2(1.0);
      vec2 s2 = 1.0 - smoothstep(0.03, 0.05, abs(fract(q / 0.07 + 0.25) - 0.5));
      c = mix(c, uColB, max(s1.x, s1.y) * 0.75);
      c = mix(c, uColC, s2.x * s2.y + (s2.x + s2.y) * 0.25);
    } else if (uPattern > 3.5 && uPattern < 4.5) {
      // horizontal stripes
      float y = vPart > 0.5 && vPart < 2.5 ? at.y + at.x * 0.0 : bpc.y;
      c = mix(c, uColB, smoothstep(0.45, 0.5, abs(fract(y / 0.034) - 0.5) * 2.0 - 0.3));
    } else if (uPattern > 4.5 && uPattern < 5.5) {
      // denim: indigo warp, white weft, slub
      float slub = triD(bpc, 7.0).a;
      c *= 0.85 + 0.3 * slub;
    } else if (uPattern > 5.5 && uPattern < 6.5) {
      // shemagh check
      vec2 q = bpc.xy + vec2(bpc.z * 0.6, 0.0);
      vec2 g = abs(fract(q / 0.012) - 0.5);
      float chk = step(0.25, g.x) * step(0.25, g.y);
      c = mix(c, uColB, chk * 0.85);
      c = mix(c, uColB, (1.0 - smoothstep(0.04, 0.05, abs(fract(q.y / 0.06) - 0.5))) * 0.8);
    }
    c *= 0.86 + 0.24 * cn;
    c *= 0.95 + 0.1 * cf;
    // ---- garment construction: seams, hems, zones
    #if GARMENT == 1
      float body = vPart < 0.5 ? 1.0 : 0.0;
      // side seams below the armpits, shoulder seams, armholes, sleeve and bottom hems, collar
      seam(normalize(vBindNrm).z * 0.12, bpc.y, body * step(0.09, p.x) * step(bpc.y, 1.34));
      seam(normalize(vBindNrm).z * 0.07 + 0.006, p.x * 2.0, body * step(1.42, bpc.y) * step(0.055, p.x) * step(p.x, 0.2));
      seam(at.x - 0.207, at.y + at.z, 1.0 - body);
      seam(at.x - (uSleeveEnd - 0.016), at.y + at.z, 1.0 - body);
      seam(bpc.y - 0.974, p.x + bpc.z, body);
      float rib = vZone.x;
      seam(length(bpc.xz - vec2(0.0, -0.01)) - 0.083 - (bpc.y - 1.47) * 0.1, atan(bpc.x, bpc.z) * 0.08, body * step(1.43, bpc.y) * (1.0 - rib));
      gWeaveH = mix(weave(bpc), 0.5 + 0.5 * sin(atan(bpc.x, bpc.z + 0.01) * 210.0), rib);
      // henley / button placket on some shirts
      if (uPlacket > 0.5) {
        float pl = body * step(0.03, bpc.z) * step(1.27, bpc.y) * step(bpc.y, 1.485);
        seam(p.x - 0.013, bpc.y, pl);
        float btn = 1.0 - smoothstep(0.0034, 0.0042, length(vec2(bpc.x, mod(bpc.y - 1.29, 0.055) - 0.0275)));
        c = mix(c, uColB * 0.9, btn * pl);
        gSeamH = min(gSeamH, 1.0 - btn * pl * 0.6);
      }
      c = mix(c, c * 0.88, vZone.y * 0.4);
    #elif GARMENT == 2
      float leg = vPart > 2.5 ? 1.0 : 0.0;
      float lx = p.x - 0.1, lz = bpc.z - 0.004;
      float th = atan(lz, lx);
      seam(th * 0.07, bpc.y, leg * step(bpc.y, 0.86));
      seam((3.14159 - abs(th)) * 0.065, bpc.y, leg * step(bpc.y, 0.8));
      seam(normalize(vBindNrm).z * 0.14, bpc.y, (1.0 - leg) * step(0.12, p.x) * step(bpc.y, 1.012));
      // waistband, fly, front pocket openings, back yoke, hem
      seam(bpc.y - 1.0155, bpc.x + bpc.z, 1.0);
      seam(bpc.y - 1.0425, bpc.x + bpc.z, 1.0);
      float flyD = length(max(vec2(p.x - 0.0, 0.92 - bpc.y), 0.0)) - 0.03;
      seam(max(p.x, 0.0) - 0.032 + smoothstep(0.95, 0.9, bpc.y) * 0.02, bpc.y, step(0.075, bpc.z) * step(0.885, bpc.y) * step(bpc.y, 1.012) * step(bpc.x, 0.06));
      seam(dot(vec2(p.x, bpc.y) - vec2(0.098, 1.012), normalize(vec2(0.95, 0.4))), bpc.y, step(0.035, bpc.z) * step(0.915, bpc.y) * step(bpc.y, 1.012) * step(p.x, 0.16));
      seam(bpc.y - (0.962 + p.x * 0.28), p.x, step(bpc.z, -0.03) * step(bpc.y, 1.012));
      float hemD = dot(bpc - vec3(0.0, 0.05, 0.0), normalize(vec3(0.0, 1.0, -0.3)));
      seam(hemD - 0.018, p.x + bpc.z, leg);
      c = mix(c, c * 0.8, (1.0 - smoothstep(0.0, 0.008, hemD)) * leg);
      // pockets and flaps: stitched borders where the zone changes
      float zb = vZone.z;
      gStitch = max(gStitch, (1.0 - smoothstep(0.0, 0.22, abs(zb - 0.5) * 2.0 - 0.55)) * step(0.35, fract((bpc.x + bpc.y + bpc.z) * 260.0)) * 0.0);
      gSeamH = min(gSeamH, 1.0 - (1.0 - abs(zb * 2.0 - 1.0)) * 0.7);
      c = mix(c, c * 0.92, zb * 0.3);
      gWeaveH = weave(bpc);
      if (uPattern > 4.5 && uPattern < 5.5) {
        // denim wear: whiskers at the hips, faded thighs and knees, darker seams
        float hi = smoothstep(0.0, 0.5, curv) * 0.4 + blob(p, vec3(0.1, 0.72, 0.06), vec3(0.06, 0.16, 0.06)) * 0.45 + blob(p, vec3(0.1, 0.5, 0.05), vec3(0.04, 0.05, 0.04)) * 0.3;
        float wh = (1.0 - smoothstep(0.0, 0.08, abs(sin((bpc.y + p.x * 0.8) * 160.0)))) * blob(p, vec3(0.09, 0.88, 0.09), vec3(0.06, 0.04, 0.04));
        c = mix(c, c * 1.8 + vec3(0.04, 0.05, 0.07), clamp(hi + wh * 0.6, 0.0, 1.0) * uFade);
        c = mix(c, c * 0.7, (1.0 - gSeamH) * 0.8);
      }
    #elif GARMENT == 3
      // outsole (with tread), midsole, laces, padded collar; toe-cap and heel-counter stitching
      c = mix(c, uColZ1, vZone.x);
      c = mix(c, uColZ2, vZone.y);
      c = mix(c, uColZ3, vZone.z);
      c = mix(c, c * 0.75, vZone.w);
      float fx = bpc.x - (bpc.x > 0.0 ? 0.1 : -0.1);
      seam(bpc.z - (0.09 + fx * fx * 9.0), fx, (1.0 - vZone.x - vZone.y) * step(0.03, bpc.y));
      seam(bpc.z - (-0.03 - (bpc.y - 0.06) * 0.4), bpc.y, (1.0 - vZone.x - vZone.y) * step(0.03, bpc.y) * step(bpc.z, 0.0));
      seam(bpc.y - 0.046, bpc.z, (1.0 - vZone.x - vZone.y));
      // eyelets beside the laces
      float ey = 1.0 - smoothstep(0.0022, 0.003, length(vec2(abs(fx) - 0.019, mod(bpc.z + 0.002, 0.0135) - 0.0067)));
      c = mix(c, vec3(0.05), ey * step(0.07, bpc.y) * step(0.015, bpc.z) * step(bpc.z, 0.085) * (1.0 - vZone.z));
      float tread = step(abs(normalize(vBindNrm).y), 0.0) + smoothstep(0.012, 0.0, bpc.y);
      gWeaveH = mix(weave(bpc), 0.5 + 0.5 * sin(bpc.z * 900.0) * sin(bpc.x * 700.0), vZone.x);
      gWeaveH = mix(gWeaveH, 0.5 + 0.5 * sin((bpc.x + bpc.z) * 2400.0), vZone.z);
      gRough = mix(-1.0, 0.95, vZone.x);
    #elif GARMENT == 4
      // six-panel cap: seams converge on the button, rows of stitching on the brim, eyelets
      float ph = atan(bpc.x, bpc.z + 0.012);
      float rho = length(vec2(bpc.x, bpc.z + 0.012));
      float brim = vZone.x;
      seam(sin(ph * 3.0) * rho / 3.0, bpc.y, (1.0 - brim) * step(1.69, bpc.y));
      float e = length((bpc.xz - vec2(0.0, 0.118)) / vec2(0.079, 0.07));
      for (int k = 0; k < 4; k++) seam((e - 0.9 + float(k) * 0.075) * 0.07, bpc.x, brim);
      float eyelet = 0.0;
      for (int k = 0; k < 6; k++) {
        float a = (float(k) + 0.5) * 1.0472;
        vec3 ep = vec3(sin(a) * 0.058, 1.775, cos(a) * 0.06 - 0.012);
        eyelet = max(eyelet, 1.0 - smoothstep(0.0018, 0.0026, length(bpc - ep)));
      }
      c = mix(c, c * 0.35, eyelet);
      c = mix(c, c * 0.8, vZone.y);
      gWeaveH = weave(bpc);
    #elif GARMENT == 5
      // carrier: MOLLE webbing rows on the panels, webbing straps, cordura pouches, plastic buckles
      float plate = vZone.x, strap = vZone.y, pouch = vZone.z, buckle = vZone.w;
      float row = 1.0 - smoothstep(0.42, 0.46, abs(fract(bpc.y / 0.038) - 0.5) * 2.0 - 0.2);
      float tack = step(0.88, fract(bpc.x / 0.038 + 0.5));
      c = mix(c, c * 0.82, row * plate);
      gSeamH = min(gSeamH, 1.0 - (1.0 - row) * plate * 0.8 - tack * row * plate * 0.4);
      c = mix(c, c * 0.9, strap * 0.5);
      c = mix(c, uColZ4, buckle);
      gWeaveH = mix(weave(bpc), 0.5 + 0.5 * sin(bpc.y * 2600.0 + bpc.x * 300.0), strap);
      gRough = mix(-1.0, 0.45, buckle);
    #elif GARMENT == 6
      // knit beanie / balaclava: ribs, folded cuff
      gWeaveH = 0.5 + 0.5 * sin(atan(bpc.x, bpc.z + 0.012) * 180.0) * (0.7 + 0.3 * sin(bpc.y * 900.0));
      c = mix(c, c * 0.92, vZone.y);
    #elif GARMENT == 7
      // hair: strands flowing away from the crown, fuzzy hairline edge
      vec3 cr = bpc - vec3(0.0, 1.785, -0.035);
      float az = atan(cr.x, cr.z);
      float el = length(cr.xz);
      float st = texture2D(uDetail, vec2(az * 0.45, el * 7.0)).a;
      float st2 = texture2D(uDetail, vec2(az * 1.1 + 0.3, el * 13.0)).a;
      c *= 0.55 + 0.6 * st * (0.6 + 0.4 * st2);
      c = mix(c, c * 1.6 + 0.02, smoothstep(0.75, 0.95, st2) * 0.3);
      float hl = dot(bpc - vec3(0.0, 1.744, 0.07), vec3(0.0, -0.62, 0.78));
      float edge = smoothstep(-0.0005, -0.009, hl + (st - 0.5) * 0.008);
      float ear = smoothstep(0.98, 1.25, length((p - vec3(0.083, 1.665, 0.0)) / vec3(0.024, 0.042, 0.032)));
      float nape = smoothstep(-0.001, -0.012, dot(bpc - vec3(0.0, 1.63, -0.06), vec3(0.0, -0.94, 0.33)) + (st - 0.5) * 0.008);
      gAlpha = edge * nape * mix(0.4, 1.0, ear);
      gWeaveH = st * 0.7 + st2 * 0.3;
      gRough = 0.5;
    #elif GARMENT == 8
      c = mix(c, uColZ4, vZone.w);
      seam(bpc.y - 1.0335, bpc.x + bpc.z, 1.0 - vZone.w);
      seam(bpc.y - 1.0075, bpc.x + bpc.z, 1.0 - vZone.w);
      gWeaveH = mix(weave(bpc), 0.5, vZone.w);
      gMetal = vZone.w;
      gRough = mix(-1.0, 0.3, vZone.w);
    #elif GARMENT == 9
      gWeaveH = weave(bpc);
      c = mix(c, c * 0.85, vZone.y);
    #elif GARMENT == 10
      c = mix(c, vec3(0.6, 0.6, 0.62), vZone.w);
      float face = vZone.w * smoothstep(0.7, 0.9, normalize(vBindNrm).y) * (1.0 - smoothstep(0.012, 0.0135, length(bpc.xz - vec2(bpc.x > 0.0 ? 0.692 : -0.692, -0.018))));
      c = mix(c, vec3(0.012, 0.014, 0.016), face);
      gMetal = vZone.w * (1.0 - face);
      gRough = mix(-1.0, mix(0.28, 0.05, face), vZone.w);
      gWeaveH = 0.5;
    #elif GARMENT == 11
      // short beard: strands pointing down, fuzzy borders, thinning towards the edges and the silhouette
      float st = texture2D(uDetail, vec2(bpc.x * 18.0 + bpc.z * 9.0, bpc.y * 3.0)).a;
      float st2 = texture2D(uDetail, vec2(bpc.x * 40.0 - bpc.z * 21.0, bpc.y * 7.0 + 0.4)).a;
      float st3 = texture2D(uDetail, vec2(bpc.x * 90.0 + bpc.z * 50.0, bpc.y * 14.0)).a;
      c *= 0.62 + 0.6 * st * (0.6 + 0.4 * st2);
      c += vec3(0.03, 0.022, 0.015) * st3;
      float yU = mix(1.6365, mix(1.661, 1.634, smoothstep(0.01, 0.075, bpc.z)), smoothstep(0.026, 0.06, p.x));
      float top = smoothstep(yU + 0.002, yU - 0.009, p.y + (st - 0.5) * 0.008);
      float back = smoothstep(-0.026, -0.008, bpc.z + (st2 - 0.5) * 0.008);
      float low = smoothstep(1.55, 1.568, bpc.y + (st - 0.5) * 0.008);
      float lips = smoothstep(0.85, 1.2, length((bpc.xy - vec2(0.0, 1.6195)) / vec2(0.0235, 0.0085)) + (st - 0.5) * 0.15);
      float edge = top * back * low * mix(1.0, lips, step(0.07, bpc.z));
      float facing = abs(dot(normalize(vNormal), normalize(vViewPosition)));
      float dens = smoothstep(0.08, 0.5, facing) * (0.7 + 0.3 * st2);
      gAlpha = smoothstep(0.0, 1.0, edge) * mix(0.55 + 0.45 * st3, 1.0, smoothstep(0.4, 0.9, edge)) * dens;
      c *= mix(0.75, 1.0, edge);
      gWeaveH = st;
      gRough = 0.55;
    #endif
    // stitches, worn edges, dirt
    c = mix(c, uStitchCol, gStitch * 0.8);
    c = mix(c * 0.86, c, gSeamH);
    float dirt = smoothstep(uDirtY + 0.4, uDirtY, bpc.y) * (0.35 + 0.65 * texture2D(uNoise, bpc.xy * 6.0 + bpc.z * 5.0).b);
    dirt += blob(p, vec3(0.1, 0.5, 0.06), vec3(0.05, 0.06, 0.04)) * 0.5 * step(2.5, vPart) * uDirt;
    c = mix(c, vec3(0.19, 0.17, 0.145), clamp(dirt * uDirt, 0.0, 1.0));
    c = mix(c * 0.8, c, smoothstep(0.2, 0.9, ao));
    diffuseColor.rgb = c;
    gAlb = c;
    diffuseColor.a = gAlpha;
    #if GARMENT == 7 || GARMENT == 11
      if (gAlpha < 0.02) discard;
    #endif
  }
`;
const CLOTH_NORMAL = /* glsl */ `
  {
    float fade = clamp(2.2 / max(0.3, vViewPosition.z), 0.0, 1.0);
    float aa = clamp(1.0 - length(fwidth(vBindPos)) * 900.0, 0.0, 1.0);
    normal = bumpBy(normal, -vViewPosition, gWeaveH * aa + (1.0 - gSeamH) * 2.5 + gStitch * 0.5, uWeave * fade);
    float big = triNoise(vBindPos, 9.0);
    normal = bumpBy(normal, -vViewPosition, big, 0.0012 * fade);
    if (gRough >= 0.0) roughnessFactor = gRough;
    metalnessFactor = max(metalnessFactor, gMetal);
  }
`;

function clothMaterial(c, wounds, char, kind, opt = {}) {
  const {
    pattern = 0, colB = 0x333333, colC = 0x111111, dirt = 0.5, dirtY = 0.1, rough = 0.86, weave = 0.0007, weaveType = 0,
    z1 = 0x222222, z2 = 0xdddddd, z3 = 0x111111, z4 = 0x151515, stitch = null, sleeveEnd = 0.352, placket = 0, tuck = 0, fade = 0.5,
    sheen = 0.6, side = THREE.FrontSide, a2c = false,
  } = opt;
  const base = new THREE.Color(c);
  const mat = new THREE.MeshPhysicalMaterial({
    color: base, roughness: rough, metalness: 0, envMapIntensity: 0.55, side,
    sheen, sheenRoughness: 0.7, sheenColor: base.clone().lerp(new THREE.Color(1, 1, 1), 0.25), specularIntensity: 0.4,
  });
  if (a2c) mat.alphaToCoverage = true;
  const u = {
    uPattern: { value: pattern }, uColB: { value: new THREE.Color(colB) }, uColC: { value: new THREE.Color(colC) },
    uDirt: { value: dirt }, uDirtY: { value: dirtY }, uWeave: { value: weave },
    uColZ1: { value: new THREE.Color(z1) }, uColZ2: { value: new THREE.Color(z2) }, uColZ3: { value: new THREE.Color(z3) }, uColZ4: { value: new THREE.Color(z4) },
    uStitchCol: { value: stitch != null ? new THREE.Color(stitch) : base.clone().multiplyScalar(0.7) },
    uSleeveEnd: { value: sleeveEnd }, uPlacket: { value: placket }, uTuckF: { value: tuck }, uFade: { value: fade },
  };
  const g = GK[kind];
  mat.onBeforeCompile = (sh) => {
    patchCommonVertex(sh, char.vu);
    Object.assign(sh.uniforms, u);
    sh.fragmentShader = `#define GARMENT ${g}\n#define WEAVE ${weaveType}\n` + sh.fragmentShader;
    patchWounds(sh, wounds, { cloth: true, pars: CLOTH_PARS, pre: CLOTH_PRE, normal: CLOTH_NORMAL });
    sh.fragmentShader = sh.fragmentShader.replace('#include <aomap_fragment>', AO_APPLY);
  };
  mat.customProgramCacheKey = () => `human_cloth_v2_${g}_${weaveType}_${a2c ? 1 : 0}`;
  mat.userData.u = u;
  return mat;
}

// ---- eyes: iris/sclera painted on a sphere whose pole faces forward ----------------------------------
const eyeTextures = new Map();
function eyeTexture(irisHex) {
  if (eyeTextures.has(irisHex)) return eyeTextures.get(irisHex);
  const W = 256, H = 512;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const img = g.createImageData(W, H);
  const iris = new THREE.Color(irisHex);
  const irisEnd = (0.5 / Math.PI) * H, pupilEnd = (0.16 / Math.PI) * H;
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const fibre = Array.from({ length: W }, () => rand());
  for (let pass = 0; pass < 2; pass++) for (let x = 1; x < W; x++) fibre[x] = fibre[x] * 0.5 + fibre[x - 1] * 0.5;
  const crypt = Array.from({ length: 40 }, () => [rand() * W, irisEnd * (0.35 + rand() * 0.5), 2 + rand() * 4]);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r, gg, b;
      if (y < irisEnd + 4) {
        const t = y / irisEnd;
        let f = 0.5 + fibre[x] * 0.9 + (rand() - 0.5) * 0.14;
        for (const [cx, cy, cr] of crypt) { const d = Math.hypot((x - cx) * 0.6, y - cy); if (d < cr) f *= 0.75 + 0.25 * (d / cr); }
        const ring = 1 - Math.pow(Math.min(1, t), 6) * 0.8; // dark limbal ring
        const inner = 1 + Math.exp(-((t - 0.4) * (t - 0.4)) / 0.008) * 0.55; // lighter collarette
        const warm = Math.exp(-((t - 0.3) * (t - 0.3)) / 0.02) * 0.3;
        r = iris.r * f * ring * inner + warm * 0.12; gg = iris.g * f * ring * inner + warm * 0.07; b = iris.b * f * ring * inner;
        const pe = Math.min(1, Math.max(0, (y - pupilEnd + 2) / 4));
        r *= pe; gg *= pe; b *= pe;
        if (y > irisEnd) { const k = (y - irisEnd) / 4; r = r + (0.72 - r) * k; gg = gg + (0.69 - gg) * k; b = b + (0.66 - b) * k; }
      } else {
        const t = (y - irisEnd) / (H - irisEnd);
        const blood = Math.max(0, t - 0.1) * 0.55;
        const dim = 0.74 - Math.min(0.34, t * 0.95);
        r = dim * 1.0; gg = dim * 0.95 - blood * 0.24; b = dim * 0.9 - blood * 0.3;
      }
      const i = (y * W + x) * 4;
      img.data[i] = Math.min(255, r * 255); img.data[i + 1] = Math.min(255, gg * 255); img.data[i + 2] = Math.min(255, b * 255); img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  g.strokeStyle = 'rgba(170,40,40,0.25)';
  g.lineWidth = 1;
  for (let i = 0; i < 30; i++) {
    let x = rand() * W, y = H * (0.3 + rand() * 0.6);
    g.beginPath(); g.moveTo(x, y);
    for (let s = 0; s < 14; s++) { x += (rand() - 0.5) * 9; y -= rand() * 9; g.lineTo(x, y); }
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.anisotropy = 4;
  eyeTextures.set(irisHex, t);
  return t;
}
let eyeGeo = null;
function eyeGeometry() {
  if (!eyeGeo) {
    eyeGeo = new THREE.SphereGeometry(EYE.r, 32, 24);
    eyeGeo.rotateX(Math.PI / 2); // +Y pole -> +Z (forward)
    // cornea bulge in front of the iris
    const p = eyeGeo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const z = p.getZ(i) / EYE.r;
      if (z > 0.86) { const k = (z - 0.86) / 0.14; p.setXYZ(i, p.getX(i), p.getY(i), p.getZ(i) + k * k * 0.0011); }
    }
    eyeGeo.computeVertexNormals();
  }
  return eyeGeo;
}
// eye shading: lids shadow the eyeball, wet meniscus along the lid margin
function eyeMaterial(irisHex, side) {
  const mat = new THREE.MeshPhysicalMaterial({ map: eyeTexture(irisHex), roughness: 0.25, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.0, specularIntensity: 0.5 });
  const u = { uHeadInv: { value: new THREE.Matrix4() }, uLidA: { value: 0 }, uSide: { value: side } };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP; uniform mat4 uHeadInv; uniform float uLidA; uniform float uSide; float gEyeOcc;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        {
          vec3 hp = (uHeadInv * vec4(vWP, 1.0)).xyz + vec3(0.0, ${RIG.tpos.get('Head').y.toFixed(4)}, ${RIG.tpos.get('Head').z.toFixed(4)});
          vec3 d = hp - vec3(uSide * ${EYE.x}, ${EYE.y}, ${EYE.z});
          float phi = atan(d.y, max(d.z, 1e-4));
          float upper = 0.32 - uLidA;
          float occ = smoothstep(upper - 0.32, upper + 0.02, phi) * 0.75 + smoothstep(-0.12, -0.38, phi) * 0.35;
          float side = smoothstep(0.006, 0.0125, abs(d.x)) * 0.5;
          gEyeOcc = clamp(occ + side, 0.0, 0.85);
          diffuseColor.rgb *= 1.0 - gEyeOcc;
        }`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        reflectedLight.indirectDiffuse *= 1.0 - gEyeOcc;
        reflectedLight.directDiffuse *= 1.0 - gEyeOcc * 0.6;
        reflectedLight.indirectSpecular *= 1.0 - gEyeOcc * 0.7;`);
  };
  mat.customProgramCacheKey = () => 'human_eye_v2';
  mat.userData.u = u;
  return mat;
}

let glassesGeo = null;
function glassesGeometry() {
  if (glassesGeo) return glassesGeo;
  const parts = [];
  const add = (g, x, y, z, rx = 0, ry = 0, rz = 0) => {
    g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)).setPosition(x, y, z));
    parts.push(g);
  };
  for (const s of [1, -1]) {
    const lens = new THREE.SphereGeometry(0.026, 24, 14);
    lens.scale(1, 0.72, 0.16);
    add(lens, 0.0325 * s, 1.687, 0.096, 0, 0.24 * s, 0);
    add(new THREE.BoxGeometry(0.004, 0.006, 0.092), 0.0745 * s, 1.692, 0.046, 0, 0.05 * s, 0); // temple
  }
  add(new THREE.BoxGeometry(0.02, 0.005, 0.006), 0, 1.693, 0.102);
  let nv = 0, ni = 0;
  for (const p of parts) { nv += p.attributes.position.count; ni += p.index.count; }
  const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), idx = new Uint32Array(ni);
  let vo = 0, io = 0;
  for (const p of parts) {
    pos.set(p.attributes.position.array, vo * 3); nrm.set(p.attributes.normal.array, vo * 3);
    for (let i = 0; i < p.index.count; i++) idx[io + i] = p.index.array[i] + vo;
    vo += p.attributes.position.count; io += p.index.count;
  }
  glassesGeo = new THREE.BufferGeometry();
  glassesGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  glassesGeo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  glassesGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  const h = RIG.tpos.get('Head');
  glassesGeo.translate(-h.x, -h.y, -h.z);
  return glassesGeo;
}
const glassesMat = new THREE.MeshPhysicalMaterial({ color: 0x050506, roughness: 0.08, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.4 });
const shadowOnly = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });

// ---- looks ------------------------------------------------------------------------------------------
const SKINS = [0xc8a084, 0xb4876a, 0x9a735b, 0x7a5846, 0xd2aa90, 0x5e4235, 0xc29b80, 0xa87d5f, 0x8a6550, 0x4a3328];
const HAIRS = [0x120d0a, 0x1d140d, 0x2e1f12, 0x0a0a0a, 0x3b2a18, 0x4a3524, 0x151110];
const IRIS = [0x4a2c14, 0x3a2412, 0x4f6a7a, 0x56603a, 0x2e1c10];
const TOPS = [0x2b3138, 0x3d3a34, 0x5a2a25, 0x23362b, 0x6b6558, 0x1c1c1e, 0x39424f, 0x70685c, 0x4a3b2c, 0x8a8478, 0x9a9a96, 0x2c3a52, 0x5c5f3a, 0x7a2f22];
const DENIM = [0x2a3a58, 0x23304a, 0x34466a, 0x1c1f26, 0x3a4560];
const TWILL = [0x3b3a30, 0x1a1b1e, 0x4a4436, 0x26303a, 0x3a3229, 0x55503f, 0x6b6450, 0x2f3329];
const SHOES = [[0x1a1714, 0xd8d4cc, 0x1a1a1a], [0x2b2e33, 0xcfcac0, 0xeeeeee], [0x111113, 0x111111, 0x222222], [0x6a6458, 0x3a2a1e, 0xd0c8b8], [0x3a2a20, 0xe2ddd2, 0x2a2018]];
const BOOTS = [[0x2a2018, 0x141210], [0x111113, 0x0d0d0d], [0x6b5638, 0x2a2016], [0x4a3a28, 0x1a1612]];

export function randomEnemyLook() {
  const faceRoll = Math.random();
  const hatRoll = Math.random();
  const face = faceRoll < 0.38 ? 'bandana' : faceRoll < 0.6 ? 'balaclava' : 'none';
  const hat = face === 'balaclava' ? (hatRoll < 0.3 ? 'cap' : 'none') : hatRoll < 0.3 ? 'cap' : hatRoll < 0.52 ? 'beanie' : 'none';
  const top = Math.random() < 0.62 ? 'tee' : 'longsleeve';
  const topPattern = top === 'longsleeve' ? pick([0, 0, 2, 3, 3, 4]) : pick([0, 0, 0, 2, 2, 4]);
  const jeans = Math.random() < 0.45;
  const bottoms = jeans ? 'pants' : Math.random() < 0.6 ? 'cargo' : 'pants';
  const boot = Math.random() < 0.45;
  const shoe = boot ? pick(BOOTS) : pick(SHOES);
  const beardStyle = face !== 'none' ? 'stubble' : pick(['stubble', 'stubble', 'short', 'short', 'none']);
  const hairStyle = hat !== 'none' || face === 'balaclava' ? 'buzz' : pick(['buzz', 'buzz', 'hair', 'hair', 'bald']);
  const topColor = pick(TOPS);
  return {
    skin: pick(SKINS), hair: pick(HAIRS), iris: pick(IRIS),
    hairStyle, beardStyle,
    beard: beardStyle === 'none' ? rnd(0.0, 0.15) : beardStyle === 'short' ? 0.95 : rnd(0.35, 0.85),
    face, hat,
    glasses: face !== 'balaclava' && Math.random() < 0.2,
    top, topColor, topPattern,
    topB: topPattern === 3 ? pick([0x1a1a1a, 0x2a2a2a, 0x6a1f1a, 0x1f2f4a]) : topPattern === 4 ? new THREE.Color(topColor).multiplyScalar(0.55).getHex() : 0x333333,
    topC: topPattern === 3 ? pick([0xb8b0a0, 0x7a2a22, 0xc9a24a]) : 0x111111,
    placket: top === 'longsleeve' && topPattern !== 3 && Math.random() < 0.3,
    tucked: false,
    bottoms, bottomColor: jeans ? pick(DENIM) : pick(TWILL), bottomPattern: jeans ? 5 : 0, bottomFabric: jeans ? 'denim' : bottoms === 'cargo' ? 'ripstop' : 'twill',
    // (a pale balaclava reads as a skull: masks stay dark, only bandanas may be light)
    faceColor: face === 'balaclava' ? pick([0x1b1b1d, 0x24352a, 0x2a2f3c, 0x111111, 0x3a3630, 0x2b2422]) : pick([0x1b1b1d, 0x5a1f1c, 0x24352a, 0x2a2f3c, 0x6a6457, 0x111111, 0xd8d2c4]),
    facePattern: Math.random() < 0.35 ? 6 : 0,
    hatColor: pick([0x1c1c1e, 0x3b3a30, 0x24352a, 0x5a2a25, 0x2a2f3c, 0x6b6450]),
    shoes: boot ? 'boot' : 'shoe', shoeColor: shoe[0], soleColor: shoe[1], laceColor: shoe[2] ?? shoe[0],
    vest: false, rig: Math.random() < 0.3, rigColor: pick([0x3b3a30, 0x2f3329, 0x1c1c1e, 0x4a4436]),
    gloves: Math.random() < 0.18, gloveColor: pick([0x1a1a18, 0x2a2620, 0x3a3128]),
    watch: Math.random() < 0.35,
    bulk: Math.random() < 0.25 ? rnd(0.6, 1.0) : rnd(0.0, 0.45), limbs: rnd(-0.3, 0.9),
    grime: rnd(0.2, 0.8), sweat: rnd(0.1, 0.5), dirt: rnd(0.3, 0.8),
    scale: rnd(0.955, 1.045),
  };
}

export function playerLook() {
  return {
    skin: 0xc49370, hair: 0x2a1c10, iris: 0x4f6a7a, hairStyle: 'buzz', beardStyle: 'short', beard: 0.95,
    face: 'none', hat: 'cap', glasses: false,
    top: 'longsleeve', topColor: 0x6e6a52, topPattern: 1, topB: 0x4a4a36, topC: 0x8c8466, tucked: true, placket: false,
    bottoms: 'cargo', bottomColor: 0x6e6a52, bottomPattern: 1, bottomB: 0x4a4a36, bottomC: 0x8c8466, bottomFabric: 'ripstop',
    hatColor: 0x2a2c25, shoes: 'boot', shoeColor: 0x6b5638, soleColor: 0x2a2016, laceColor: 0x4a3a28,
    vest: true, vestColor: 0x6f6247, rig: false, gloves: true, gloveColor: 0x26251f, watch: false,
    bulk: 0.25, limbs: 0.6, grime: 0.3, sweat: 0.3, dirt: 0.4,
    scale: 1,
  };
}

// ---- dual quaternions on the CPU ----------------------------------------------------------------------
const _m = new THREE.Matrix4(), _p = new V3(), _q = new THREE.Quaternion(), _s = new V3(), _v = new V3();
/** out: Float32Array(nb * 12): [qr(4), qd(4), pivot xyz + scale] per bone, in character space */
function computeDQ(bones, inverses, rootInv, out) {
  for (let b = 0; b < bones.length; b++) {
    _m.multiplyMatrices(bones[b].matrixWorld, inverses[b]).premultiply(rootInv);
    _m.decompose(_p, _q, _s);
    const s = _s.x;
    const c = RIG.bindPos.get(RIG.names[b]);
    _v.copy(c).applyQuaternion(_q);
    const ux = _p.x - (1 - s) * _v.x, uy = _p.y - (1 - s) * _v.y, uz = _p.z - (1 - s) * _v.z;
    const qx = _q.x, qy = _q.y, qz = _q.z, qw = _q.w;
    const o = b * 12;
    out[o] = qx; out[o + 1] = qy; out[o + 2] = qz; out[o + 3] = qw;
    out[o + 4] = 0.5 * (qw * ux + uy * qz - uz * qy);
    out[o + 5] = 0.5 * (qw * uy + uz * qx - ux * qz);
    out[o + 6] = 0.5 * (qw * uz + ux * qy - uy * qx);
    out[o + 7] = -0.5 * (ux * qx + uy * qy + uz * qz);
    out[o + 8] = c.x; out[o + 9] = c.y; out[o + 10] = c.z; out[o + 11] = s;
  }
}
// skin one point with a blended dual quaternion (same maths as the shader)
function dqSkinPoint(D, si, sw, i, x, y, z, out, o) {
  const b0 = si[i * 4] * 12;
  let rx = 0, ry = 0, rz = 0, rw = 0, dx = 0, dy = 0, dz = 0, dw = 0, px = 0, py = 0, pz = 0;
  for (let k = 0; k < 4; k++) {
    let w = sw[i * 4 + k];
    if (w === 0) continue;
    const b = si[i * 4 + k] * 12;
    if (D[b0] * D[b] + D[b0 + 1] * D[b + 1] + D[b0 + 2] * D[b + 2] + D[b0 + 3] * D[b + 3] < 0) w = -w;
    rx += D[b] * w; ry += D[b + 1] * w; rz += D[b + 2] * w; rw += D[b + 3] * w;
    dx += D[b + 4] * w; dy += D[b + 5] * w; dz += D[b + 6] * w; dw += D[b + 7] * w;
    const aw = Math.abs(w), s = D[b + 11];
    px += aw * (D[b + 8] + s * (x - D[b + 8]) - x); py += aw * (D[b + 9] + s * (y - D[b + 9]) - y); pz += aw * (D[b + 10] + s * (z - D[b + 10]) - z);
  }
  const l = Math.hypot(rx, ry, rz, rw) || 1;
  rx /= l; ry /= l; rz /= l; rw /= l; dx /= l; dy /= l; dz /= l; dw /= l;
  x += px; y += py; z += pz;
  // v + 2 q x (q x v + w v)
  const cx = ry * z - rz * y + rw * x, cy = rz * x - rx * z + rw * y, cz = rx * y - ry * x + rw * z;
  let ox = x + 2 * (ry * cz - rz * cy), oy = y + 2 * (rz * cx - rx * cz), oz = z + 2 * (rx * cy - ry * cx);
  ox += 2 * (rw * dx - dw * rx + (ry * dz - rz * dy));
  oy += 2 * (rw * dy - dw * ry + (rz * dx - rx * dz));
  oz += 2 * (rw * dz - dw * rz + (rx * dy - ry * dx));
  out[o] = ox; out[o + 1] = oy; out[o + 2] = oz;
}

// ---- character ----------------------------------------------------------------------------------------
export class Character {
  /**
   * @param assets from buildHumanAssets()
   * @param look   see randomEnemyLook()
   * @param env    { noise: Texture, uTime: {value} }
   */
  constructor(assets, look, env) {
    this.look = look;
    this.root = new THREE.Group();
    this.root.name = 'character';
    const sk = createSkeleton();
    this.bones = sk.map;
    this.boneList = sk.bones;
    this.skeleton = sk.skeleton;
    this.hips = sk.root;
    this.root.add(sk.root);
    this.root.scale.setScalar(look.scale ?? 1);
    this.wounds = makeWoundUniforms(env.noise, env.uTime);
    this.wounds.uDetail = { value: detailTexture() };
    this.woundNext = 0;
    this.lod = 0;
    this.materials = [];
    this.lod0 = [];
    this.lod1 = [];

    // dual-quaternion texture, updated whenever three updates the skeleton
    this.dq = new Float32Array(NB * 12);
    for (let b = 0; b < NB; b++) { this.dq[b * 12 + 3] = 1; this.dq[b * 12 + 11] = 1; const c = RIG.bindPos.get(RIG.names[b]); this.dq[b * 12 + 8] = c.x; this.dq[b * 12 + 9] = c.y; this.dq[b * 12 + 10] = c.z; }
    this.dqTex = new THREE.DataTexture(this.dq, NB * 3, 1, THREE.RGBAFormat, THREE.FloatType);
    this.dqTex.needsUpdate = true;
    this.vu = {
      uDQ: { value: this.dqTex }, uArmT: { value: ARM_T },
      uBulkT: { value: look.bulk ?? 0.3 }, uBulkL: { value: look.limbs ?? 0.3 }, uTuck: { value: 0 },
    };
    this._rootInv = new THREE.Matrix4();
    const baseUpdate = this.skeleton.update.bind(this.skeleton);
    this.skeleton.update = () => {
      baseUpdate();
      this.updateDQ();
    };

    const M = (m) => (this.materials.push(m), m);
    const wristL = RIG.bindPos.get('LeftHand'), wristR = RIG.bindPos.get('RightHand');
    const dirL = RIG.bindPos.get('LeftHandMiddle1').clone().sub(wristL).normalize();
    const dirR = RIG.bindPos.get('RightHandMiddle1').clone().sub(wristR).normalize();
    const armCut = (side) => {
      const sh = RIG.bindPos.get(side + 'Arm'), el = RIG.bindPos.get(side + 'ForeArm'), wr = RIG.bindPos.get(side + 'Hand');
      if (look.top === 'longsleeve') {
        const d = wr.clone().sub(el).normalize();
        const p = wr.clone().addScaledVector(d, -0.03);
        return { cut: new THREE.Vector4(p.x, p.y, p.z, 1), cutDir: d };
      }
      const d = el.clone().sub(sh).normalize();
      const p = sh.clone().addScaledVector(d, 0.13);
      return { cut: new THREE.Vector4(p.x, p.y, p.z, 1), cutDir: d };
    };
    const skinHead = M(skinMaterial(look, this.wounds, this, { face: true, cut: new THREE.Vector4(0, 0, 0, 2) }));
    const skinArmL = M(skinMaterial(look, this.wounds, this, { glove: look.gloves, wrist: wristL, handDir: dirL, ...armCut('Left') }));
    const skinArmR = M(skinMaterial(look, this.wounds, this, { glove: look.gloves, wrist: wristR, handDir: dirR, ...armCut('Right') }));
    const long = look.top === 'longsleeve';
    const tuck = look.tucked ? 1 : 0;
    const top = M(clothMaterial(look.topColor, this.wounds, this, 'shirt', {
      pattern: look.topPattern || 0, colB: look.topB, colC: look.topC, dirt: 0.25 * (look.dirt ?? 0.5), dirtY: 0.9, rough: 0.88,
      weave: 0.0005, weaveType: look.topPattern === 1 ? 2 : 0, sleeveEnd: long ? 0.702 : 0.352, placket: look.placket ? 1 : 0, tuck, side: THREE.DoubleSide,
    }));
    const fab = look.bottomFabric || (look.bottoms === 'cargo' ? 'ripstop' : 'twill');
    const bottom = M(clothMaterial(look.bottomColor, this.wounds, this, 'pants', {
      pattern: look.bottomPattern || 0, colB: look.bottomB, colC: look.bottomC, dirt: 0.8 * (look.dirt ?? 0.6), dirtY: 0.12, rough: 0.9,
      weave: fab === 'denim' ? 0.0009 : 0.0006, weaveType: fab === 'ripstop' ? 2 : 1, stitch: fab === 'denim' ? 0xb07a3a : null, fade: fab === 'denim' ? 0.55 : 0.15, side: THREE.DoubleSide,
    }));
    const boot = look.shoes === 'boot';
    const shoe = M(clothMaterial(look.shoeColor, this.wounds, this, 'shoe', {
      dirt: 0.4 * (look.dirt ?? 0.5), dirtY: -0.1, rough: 0.62, weave: boot ? 0.0007 : 0.0005, weaveType: boot ? 4 : 0,
      z1: boot ? (look.soleColor ?? 0x151515) : 0x262422, z2: look.soleColor ?? 0xdddddd, z3: look.laceColor ?? 0x222222, sheen: 0.2,
    }));
    this.vu.uTuck.value = 0;
    const list = [
      ['head', skinHead], ['armL', skinArmL], ['armR', skinArmR],
      [look.top, top], [look.bottoms, bottom],
      [boot ? 'bootL' : 'shoeL', shoe], [boot ? 'bootR' : 'shoeR', shoe],
    ];
    // tucked shirts get the shirt's own copy of the vertex uniforms with the tuck switched on
    if (tuck) {
      const vu = { ...this.vu, uTuck: { value: 1 } };
      const tchar = { vu };
      const tm = clothMaterial(look.topColor, this.wounds, tchar, 'shirt', {
        pattern: look.topPattern || 0, colB: look.topB, colC: look.topC, dirt: 0.25 * (look.dirt ?? 0.5), dirtY: 0.9, rough: 0.88,
        weave: 0.0005, weaveType: look.topPattern === 1 ? 2 : 0, sleeveEnd: long ? 0.702 : 0.352, placket: look.placket ? 1 : 0, tuck: 1, side: THREE.DoubleSide,
      });
      this.materials.splice(this.materials.indexOf(top), 1);
      top.dispose();
      M(tm);
      list[3] = [look.top, tm];
      list.push(['belt', M(clothMaterial(0x1c1a17, this.wounds, this, 'belt', { rough: 0.7, weave: 0.0004, weaveType: 2, z4: 0x6a6a66, dirt: 0 }))]);
    }
    if (look.face === 'bandana' || look.face === 'balaclava') {
      list.push([look.face, M(clothMaterial(look.faceColor, this.wounds, this, look.face === 'bandana' ? 'facecloth' : 'knit', {
        dirt: 0, rough: 0.92, weave: look.face === 'bandana' ? 0.0007 : 0.0012, weaveType: look.face === 'bandana' ? 1 : 3, pattern: look.face === 'bandana' ? look.facePattern || 0 : 0,
        colB: new THREE.Color(look.faceColor).getHSL({}).l > 0.5 ? 0x2a2a2a : 0xd8d2c4,
      }))]);
    }
    if (look.hat === 'cap' || look.hat === 'beanie') {
      list.push([look.hat, M(clothMaterial(look.hatColor, this.wounds, this, look.hat === 'cap' ? 'cap' : 'knit', { dirt: 0, rough: 0.9, weave: look.hat === 'beanie' ? 0.0012 : 0.0006, weaveType: look.hat === 'beanie' ? 3 : 1, side: THREE.DoubleSide }))]);
    }
    if (look.hairStyle === 'hair' && look.hat === 'none' && look.face !== 'balaclava') {
      list.push(['hair', M(clothMaterial(look.hair, this.wounds, this, 'hair', { dirt: 0, rough: 0.5, weave: 0.0011, sheen: 0.8, a2c: true }))]);
    }
    if (look.beardStyle === 'short' && look.face === 'none') {
      list.push(['beard', M(clothMaterial(look.hair, this.wounds, this, 'beard', { dirt: 0, rough: 0.55, weave: 0.0009, sheen: 0.7, a2c: true }))]);
    }
    if (look.vest) list.push(['vest', M(clothMaterial(look.vestColor, this.wounds, this, 'gear', { dirt: 0.2, dirtY: 0.9, rough: 0.82, weave: 0.0007, weaveType: 2, z4: 0x161616 }))]);
    else if (look.rig) list.push(['rig', M(clothMaterial(look.rigColor ?? 0x3b3a30, this.wounds, this, 'gear', { dirt: 0.3, dirtY: 0.9, rough: 0.85, weave: 0.0007, weaveType: 2, z4: 0x161616 }))]);
    if (look.watch && !long && !look.gloves) list.push(['watchL', M(clothMaterial(0x161616, this.wounds, this, 'watch', { rough: 0.6, weave: 0.0003, weaveType: 4, dirt: 0 }))]);

    for (const [name, mat] of list) {
      for (const [geos, arr, lod] of [[assets.G, this.lod0, 0], [assets.G1, this.lod1, 1]]) {
        if (!geos[name]) continue;
        const mesh = new THREE.SkinnedMesh(geos[name], mat);
        mesh.name = name;
        mesh.frustumCulled = false;
        mesh.castShadow = lod === 1;
        mesh.receiveShadow = true;
        mesh.userData.mat = mat;
        this.root.add(mesh);
        mesh.bind(this.skeleton, new THREE.Matrix4());
        arr.push(mesh);
      }
    }
    // eyes ride on their own bones so they can look around
    this.eyes = ['LeftEye', 'RightEye'].map((n, i) => {
      const em = M(eyeMaterial(look.iris ?? IRIS[0], i === 0 ? 1 : -1));
      const e = new THREE.Mesh(eyeGeometry(), em);
      e.receiveShadow = true;
      const head = this.bones.get('Head'), lid = this.bones.get(i === 0 ? 'LeftLid' : 'RightLid');
      e.onBeforeRender = () => {
        em.userData.u.uHeadInv.value.copy(head.matrixWorld).invert();
        // lid closing angle (local X rotation)
        const q = lid.quaternion;
        em.userData.u.uLidA.value = 2 * Math.atan2(q.x, q.w);
      };
      this.bones.get(n).add(e);
      return e;
    });
    if (look.glasses) {
      const gl = new THREE.Mesh(glassesGeometry(), glassesMat);
      gl.castShadow = true;
      this.bones.get('Head').add(gl);
      this.glasses = gl;
    }
    this.setLod(0, true);
  }

  // forearm twist: the roll bone takes the hand's twist about the forearm axis, whoever animates
  _preSkin() {
    for (const S of ['Left', 'Right']) {
      const h = this.bones.get(S + 'Hand').quaternion, r = this.bones.get(S + 'ForeArmRoll');
      const len = Math.hypot(h.x, h.w) || 1;
      let x = h.x / len, w = h.w / len;
      if (w < 0) { x = -x; w = -w; }
      r.quaternion.set(x, 0, 0, w);
      r.updateMatrix();
      r.matrixWorld.multiplyMatrices(r.parent.matrixWorld, r.matrix);
    }
  }

  updateDQ() {
    this._preSkin();
    this.root.updateWorldMatrix(true, false);
    this._rootInv.copy(this.root.matrixWorld).invert();
    computeDQ(this.boneList, this.skeleton.boneInverses, this._rootInv, this.dq);
    this.dqTex.needsUpdate = true;
  }

  // 0 = close-up meshes; 1 = distance meshes. The distance set always provides the shadow.
  setLod(lod, force = false) {
    if (lod === this.lod && !force) return;
    this.lod = lod;
    if (this.shadowOnlyMode) return;
    for (const m of this.lod0) m.visible = lod === 0;
    for (const m of this.lod1) m.material = lod === 1 ? m.userData.mat : shadowOnly;
  }

  /** Invisible but still casting a shadow (the player's own body in first person). */
  setShadowOnly(on) {
    this.shadowOnlyMode = on;
    for (const m of this.lod0) m.visible = !on && this.lod === 0;
    for (const m of this.lod1) m.material = !on && this.lod === 1 ? m.userData.mat : shadowOnly;
    for (const e of this.eyes) e.visible = !on;
    if (this.glasses) this.glasses.visible = !on;
  }

  clearWounds() {
    this.woundNext = 0;
    this.wounds.uWoundCount.value = 0;
  }

  /** Paint a wound. bind: bind-space position (m), radius (m), drip: bind-space direction, part id. */
  addWound(bind, radius, drip, part, time) {
    const i = this.woundNext % this.wounds.uWoundPos.value.length;
    this.woundNext++;
    this.wounds.uWoundPos.value[i].set(bind.x, bind.y, bind.z, Math.round(part) + Math.min(0.9, radius));
    this.wounds.uWoundDir.value[i].set(drip.x, drip.y, drip.z, time);
    this.wounds.uWoundCount.value = Math.min(this.wounds.uWoundPos.value.length, this.woundNext);
  }

  hideHead(hidden) {
    // first-person body: collapse the head so it never clips the camera
    this.bones.get('Head').scale.setScalar(hidden ? 0.0001 : 1);
  }

  dispose() {
    this.root.removeFromParent();
    for (const m of this.materials) m.dispose();
    this.dqTex.dispose();
    this.skeleton.dispose();
  }
}

// ---- CPU hit proxy -------------------------------------------------------------------------------------
// One shared low-resolution skinned mesh; skinned on demand with a character's bones for ray tests.
export class HitProxy {
  constructor(mesh) {
    this.raw = mesh.positions;
    this.index = mesh.indices;
    this.skinIndex = mesh.skinIndex;
    this.skinWeight = mesh.skinWeight;
    this.part = mesh.part;
    this.count = mesh.positions.length / 3;
    this.pos = new Float32Array(this.count * 3);
    // dominant bone per vertex
    this.dom = new Uint16Array(this.count);
    for (let i = 0; i < this.count; i++) {
      let b = 0;
      for (let k = 1; k < 4; k++) if (mesh.skinWeight[i * 4 + k] > mesh.skinWeight[i * 4 + b]) b = k;
      this.dom[i] = mesh.skinIndex[i * 4 + b];
    }
    this._dq = new Float32Array(NB * 12);
    this._rootInv = new THREE.Matrix4();
    this._tmp = new Float32Array(3);
  }

  /** Skin the proxy into world space with a character's current pose (bones' matrixWorld must be current). */
  skin(character) {
    if (character._preSkin) character._preSkin();
    const root = character.root;
    this._rootInv.copy(root.matrixWorld).invert();
    computeDQ(character.boneList, character.skeleton.boneInverses, this._rootInv, this._dq);
    const D = this._dq, raw = this.raw, si = this.skinIndex, sw = this.skinWeight, out = this.pos, t = this._tmp;
    const e = root.matrixWorld.elements;
    for (let i = 0; i < this.count; i++) {
      dqSkinPoint(D, si, sw, i, raw[i * 3], raw[i * 3 + 1], raw[i * 3 + 2], t, 0);
      const x = t[0], y = t[1], z = t[2];
      out[i * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
      out[i * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
      out[i * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    }
  }

  /** All triangle crossings of the ray, sorted by distance: { t, tri, u, v, nx, ny, nz } */
  raycast(o, d, out = []) {
    out.length = 0;
    const p = this.pos, idx = this.index;
    const ox = o.x, oy = o.y, oz = o.z, dx = d.x, dy = d.y, dz = d.z;
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
      const e1x = p[b] - p[a], e1y = p[b + 1] - p[a + 1], e1z = p[b + 2] - p[a + 2];
      const e2x = p[c] - p[a], e2y = p[c + 1] - p[a + 1], e2z = p[c + 2] - p[a + 2];
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (det > -1e-10 && det < 1e-10) continue;
      const inv = 1 / det;
      const tx = ox - p[a], ty = oy - p[a + 1], tz = oz - p[a + 2];
      const u = (tx * px + ty * py + tz * pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (tt <= 0.001) continue;
      let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      const nl = Math.hypot(nx, ny, nz) || 1;
      out.push({ t: tt, tri: t, u, v, nx: nx / nl, ny: ny / nl, nz: nz / nl });
    }
    out.sort((a, b) => a.t - b.t);
    return out;
  }

  /** Details of a hit: bone index, bind-space position, wound part id. */
  info(h, target = {}) {
    const ia = this.index[h.tri], ib = this.index[h.tri + 1], ic = this.index[h.tri + 2];
    const w = 1 - h.u - h.v;
    const best = w >= h.u && w >= h.v ? ia : h.u >= h.v ? ib : ic;
    const raw = this.raw;
    target.bone = this.dom[best];
    target.boneName = RIG.names[target.bone];
    target.part = this.part[best];
    target.bind = (target.bind || new V3()).set(
      raw[ia * 3] * w + raw[ib * 3] * h.u + raw[ic * 3] * h.v,
      raw[ia * 3 + 1] * w + raw[ib * 3 + 1] * h.u + raw[ic * 3 + 1] * h.v,
      raw[ia * 3 + 2] * w + raw[ib * 3 + 2] * h.u + raw[ic * 3 + 2] * h.v
    );
    return target;
  }
}
