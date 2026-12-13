// First-person arms: two gloved arms (shoulder to fingertips) built procedurally and skinned to a
// 20-bone chain each. Every frame they are posed by a two-bone IK solve (shoulder -> elbow -> wrist)
// whose elbow swivel is chosen by a small search (pole preference, forearm twist and wrist limits,
// camera clearance) and smoothed by a spring, with the forearm twist spread over two twist bones.
// Fingers are posed from 15-joint hand poses (see makePose); grasp / reach solvers build poses that
// wrap a proxy shape or put a fingertip on a point.
//
// Spaces. Arm rest space: shoulder at the origin, the arm straight along -Z, elbow at z = -upper,
// wrist at z = -(upper + fore). Hand space (bone 'hand'): origin at the wrist, -Z towards the
// fingers, +Y = back of the hand, palm towards -Y. The canonical (right) hand has its thumb at -X;
// the left arm is the exact mirror (thumb at +X). Poses are written for the right hand and mirrored
// on the left: euler (x, y, z) -> (x, -y, -z).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const V3 = THREE.Vector3;
const DEG = Math.PI / 180;
const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;
const sstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const gauss = (x, w) => Math.exp(-(x * x) / (w * w));
const wrapA = (a) => {
  a %= Math.PI * 2;
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
};

export const ARM = { upper: 0.292, fore: 0.262 };

// canonical right hand (gloved dimensions)
export const HAND = {
  fingers: [
    { mcp: [-0.0255, -0.0012, -0.087], splay: 4, len: [0.043, 0.026, 0.021], rad: [0.0098, 0.0092, 0.0087, 0.0082] },
    { mcp: [-0.0085, 0.0006, -0.09], splay: 0, len: [0.047, 0.029, 0.0225], rad: [0.01, 0.0094, 0.0089, 0.0083] },
    { mcp: [0.0085, -0.0006, -0.0865], splay: -4, len: [0.044, 0.027, 0.021], rad: [0.0095, 0.009, 0.0085, 0.008] },
    { mcp: [0.0243, -0.0042, -0.079], splay: -9, len: [0.035, 0.021, 0.019], rad: [0.0087, 0.0082, 0.0078, 0.0074] },
  ],
  thumb: { cmc: [-0.0195, -0.008, -0.0215], yaw: 38, pitch: -24, roll: 70, len: [0.044, 0.032, 0.027], rad: [0.0135, 0.0113, 0.0105, 0.0097] },
  palm: [0, -0.0165, -0.05], // centre of the palm surface (where it meets a grip)
};

// bone indices (same for both arms)
export const BONE = { upper: 0, fore: 1, tw1: 2, tw2: 3, hand: 4 };
export const digitBone = (d, j) => 5 + d * 3 + j; // d: 0 thumb, 1 index, 2 middle, 3 ring, 4 pinky
const NB = 20;
const TWIST = [0, 0.45, 0.9]; // fraction of the forearm twist carried by fore / tw1 / tw2

// rest transform of a digit's first bone in hand space (canonical)
function digitRest(d) {
  if (d === 0) {
    const T = HAND.thumb;
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(T.pitch * DEG, T.yaw * DEG, T.roll * DEG, 'YXZ'));
    return { pos: new V3(...T.cmc), q, len: T.len, rad: T.rad };
  }
  const F = HAND.fingers[d - 1];
  const q = new THREE.Quaternion().setFromAxisAngle(new V3(0, 1, 0), F.splay * DEG);
  return { pos: new V3(...F.mcp), q, len: F.len, rad: F.rad };
}
const DIGITS = [0, 1, 2, 3, 4].map(digitRest);

// ================================================================================================
// Hand poses: Float32Array(45) = 5 digits x 3 joints x euler [x, y, z] (radians, order YXZ).
// x = -curl (flex towards the palm), y = spread (towards the thumb), z = roll.
// ================================================================================================
export const POSE_LEN = 45;
export function makePose(spec = {}) {
  const p = new Float32Array(POSE_LEN);
  const all = spec.fingers || [12, 16, 10];
  const set = (d, j, curl, spread = 0, roll = 0) => {
    const o = (d * 3 + j) * 3;
    p[o] = -curl * DEG;
    p[o + 1] = spread * DEG;
    p[o + 2] = roll * DEG;
  };
  ['index', 'middle', 'ring', 'pinky'].forEach((n, i) => {
    const f = spec[n] || all;
    set(i + 1, 0, f[0], f[3] || 0);
    set(i + 1, 1, f[1]);
    set(i + 1, 2, f[2]);
  });
  // thumb: [cmcCurl, cmcAbduct, cmcRoll, mcpCurl, ipCurl]
  const t = spec.thumb || [8, 0, 0, 10, 10];
  set(0, 0, t[0], t[1], t[2]);
  set(0, 1, t[3]);
  set(0, 2, t[4]);
  return p;
}
export function copyPose(dst, src) {
  dst.set(src);
  return dst;
}
export function lerpPose(out, a, b, t) {
  for (let i = 0; i < POSE_LEN; i++) out[i] = a[i] + (b[i] - a[i]) * t;
  return out;
}
/** copy only some digits (array of digit indices) of src into dst */
export function mixDigits(dst, src, digits, t = 1) {
  for (const d of digits) for (let i = d * 9; i < d * 9 + 9; i++) dst[i] += (src[i] - dst[i]) * t;
  return dst;
}
export const POSES = {
  relax: makePose({ fingers: [14, 22, 12], pinky: [20, 28, 14], thumb: [10, -6, 0, 12, 10] }),
  flat: makePose({ fingers: [2, 4, 2], thumb: [-4, -14, 0, 2, 0] }),
  open: makePose({ fingers: [-6, 4, 4], index: [-6, 4, 4, 3], pinky: [-6, 6, 4, -4], thumb: [-12, -20, 0, -4, -6] }),
  fist: makePose({ fingers: [86, 100, 62], thumb: [26, 12, 0, 40, 30] }),
};

// ================================================================================================
// Signed distance proxies (used by the grasp / reach solvers, never at runtime per frame)
// ================================================================================================
/** rounded box: centre, half extents (including the rounding), euler (XYZ, radians), radius */
export function proxyBox(center, half, euler = [0, 0, 0], r = 0.004) {
  const m = new THREE.Matrix4().compose(new V3(...center), new THREE.Quaternion().setFromEuler(new THREE.Euler(...euler)), new V3(1, 1, 1));
  return { type: 'box', inv: m.clone().invert(), m, half: new V3(...half), r };
}
/** capsule between two points */
export function proxyCapsule(a, b, r) {
  return { type: 'cap', a: new V3(...a), b: new V3(...b), r };
}
/** cylinder along Z: axis at (x, y), from z0 to z1 */
export function proxyCylZ(x, y, z0, z1, r) {
  return { type: 'cylz', x, y, z0: Math.min(z0, z1), z1: Math.max(z0, z1), r };
}
const _sp = new V3();
const _sq = new V3();
function sdOne(P, p) {
  if (P.type === 'box') {
    _sp.copy(p).applyMatrix4(P.inv);
    const r = P.r;
    const qx = Math.abs(_sp.x) - P.half.x + r, qy = Math.abs(_sp.y) - P.half.y + r, qz = Math.abs(_sp.z) - P.half.z + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
  }
  if (P.type === 'cap') {
    _sp.copy(p).sub(P.a);
    _sq.copy(P.b).sub(P.a);
    const h = clamp(_sp.dot(_sq) / _sq.lengthSq(), 0, 1);
    return _sp.addScaledVector(_sq, -h).length() - P.r;
  }
  // cylinder along z
  const dr = Math.hypot(p.x - P.x, p.y - P.y) - P.r;
  const dz = Math.max(P.z0 - p.z, p.z - P.z1);
  return Math.hypot(Math.max(dr, 0), Math.max(dz, 0)) + Math.min(Math.max(dr, dz), 0);
}
export function sdf(proxies, p) {
  let d = Infinity;
  for (const P of proxies) d = Math.min(d, sdOne(P, p));
  return d;
}

// ================================================================================================
// Hand frames
// ================================================================================================
/**
 * Hand (wrist) frame from where the palm centre touches something and which way the fingers and
 * the back of the hand point. Works for either hand (same axis meaning). Returns a Matrix4.
 */
export function handFrame(palm, fingers, dorsal, out = new THREE.Matrix4()) {
  const Z = new V3(...fingers).normalize().negate();
  const Y = new V3(...dorsal);
  Y.addScaledVector(Z, -Y.dot(Z)).normalize();
  const X = new V3().crossVectors(Y, Z);
  out.makeBasis(X, Y, Z);
  const pc = new V3(...HAND.palm).applyMatrix4(out); // rotation only so far
  out.setPosition(palm[0] - pc.x, palm[1] - pc.y, palm[2] - pc.z);
  return out;
}

/**
 * Seat a hand on an object: rotate the frame about a line (axis through pivot, proxy space) and slide
 * it along the palm normal until the palm rests on the proxies without sinking in and the knuckles
 * sit just off the surface (so the fingers can wrap). Returns a new Matrix4.
 */
export function seatHand(frame, proxies, side = 1, { axis = [0, 1, 0], pivot = null, angle = [-35, 35], slide = [-0.02, 0.02], along = [0, 0], fwd = [-0.016, 0.016], knuckles = 1 } = {}) {
  const ax = new V3(...axis).normalize();
  const pv = pivot ? new V3(...pivot) : new V3().setFromMatrixPosition(frame);
  const nrm = new V3(0, -1, 0).transformDirection(frame); // palm normal (proxy space)
  const fdir = new V3(0, 0, -1).transformDirection(frame); // towards the fingers
  const palmS = [];
  // the rear of the palm is rigid; its front curls with the fingers, so only the knuckles count there
  for (const x of [-0.028, -0.014, 0, 0.014, 0.028]) for (const z of [-0.018, -0.034, -0.05]) palmS.push(new V3(x, -0.0158, z));
  palmS.push(new V3(-0.028, -0.021, -0.03), new V3(0, -0.019, -0.006), new V3(0.026, -0.019, -0.04));
  const mcps = HAND.fingers.map((f) => ({ p: new V3(...f.mcp), r: f.rad[0] }));
  const M = new THREE.Matrix4();
  const R = new THREE.Matrix4();
  const T = new THREE.Matrix4();
  const p = new V3();
  const build = (a, d, s, f = 0) => {
    R.makeRotationAxis(ax, a * DEG);
    T.makeTranslation(pv.x, pv.y, pv.z).multiply(R).multiply(new THREE.Matrix4().makeTranslation(-pv.x, -pv.y, -pv.z));
    M.copy(frame).premultiply(new THREE.Matrix4().makeTranslation(fdir.x * f, fdir.y * f, fdir.z * f));
    M.premultiply(T);
    M.premultiply(new THREE.Matrix4().makeTranslation(nrm.x * d + ax.x * s, nrm.y * d + ax.y * s, nrm.z * d + ax.z * s));
    return M;
  };
  const hp = (q, m) => p.set(side < 0 ? -q.x : q.x, q.y, q.z).applyMatrix4(m);
  const cost = (a, d, s, f) => {
    const m = build(a, d, s, f);
    let pen = 0, mn = Infinity, c = 0;
    for (const q of palmS) {
      const v = sdf(proxies, hp(q, m));
      mn = Math.min(mn, v);
      if (v < 0.0004) pen += (0.0004 - v) ** 2;
    }
    for (const k of mcps) {
      const v = sdf(proxies, hp(k.p, m)) - k.r;
      if (v < -0.003) pen += (-0.003 - v) ** 2;
      c += (v - 0.0005) ** 2 * 0.3 * knuckles;
    }
    return pen * 600 + (mn - 0.0008) ** 2 * 8 + c + (a * DEG) ** 2 * 1e-5 + f * f * 0.02;
  };
  let best = [0, 0, 0, 0], bc = Infinity;
  const nk = along[0] === along[1] ? 0 : 3, nf = fwd[0] === fwd[1] ? 0 : 6;
  for (let i = 0; i <= 12; i++) {
    for (let j = 0; j <= 12; j++) {
      for (let k = 0; k <= nk; k++) {
        for (let l = 0; l <= nf; l++) {
          const a = lerp(angle[0], angle[1], i / 12), d = lerp(slide[0], slide[1], j / 12);
          const s = nk ? lerp(along[0], along[1], k / nk) : along[0], f = nf ? lerp(fwd[0], fwd[1], l / nf) : fwd[0];
          const c = cost(a, d, s, f);
          if (c < bc) { bc = c; best = [a, d, s, f]; }
        }
      }
    }
  }
  let st = [2, 0.0012, 0.001, 0.0012];
  const lims = [angle, slide, along, fwd];
  for (let it = 0; it < 80; it++) {
    let imp = false;
    for (let i = 0; i < 4; i++) {
      if (lims[i][0] === lims[i][1]) continue;
      for (const sg of [-1, 1]) {
        const t = best.slice();
        t[i] = clamp(t[i] + sg * st[i], lims[i][0], lims[i][1]);
        const c = cost(t[0], t[1], t[2], t[3]);
        if (c < bc) { bc = c; best = t; imp = true; }
      }
    }
    if (!imp) st = st.map((x) => x * 0.5);
  }
  const out = build(best[0], best[1], best[2], best[3]).clone();
  out.userData = { angle: best[0], slide: best[1], along: best[2], fwd: best[3], cost: bc };
  return out;
}

// ================================================================================================
// Canonical finger kinematics (for the solvers)
// ================================================================================================
const _fkM = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()];
const _fkT = new THREE.Matrix4();
const _fkR = new THREE.Matrix4();
const _fkE = new THREE.Euler();
const _fkQ = new THREE.Quaternion();
const _one = new V3(1, 1, 1);
function digitFK(d, pose) {
  const R = DIGITS[d];
  for (let j = 0; j < 3; j++) {
    const o = (d * 3 + j) * 3;
    _fkQ.setFromEuler(_fkE.set(pose[o], pose[o + 1], pose[o + 2], 'YXZ'));
    _fkR.makeRotationFromQuaternion(_fkQ);
    if (j === 0) _fkM[0].compose(R.pos, R.q, _one).multiply(_fkR);
    else _fkM[j].copy(_fkM[j - 1]).multiply(_fkT.makeTranslation(0, 0, -R.len[j - 1])).multiply(_fkR);
  }
  return _fkM;
}
// sample points (hand space) + radii along digit segments j0..2 (canonical)
function digitSamples(d, pose, j0, out) {
  const R = DIGITS[d];
  const M = digitFK(d, pose);
  out.length = 0;
  for (let j = j0; j < 3; j++) {
    const n = j === 2 ? 5 : 4;
    for (let i = 1; i <= n; i++) {
      let t = i / 4;
      let z = -R.len[j] * Math.min(1, t);
      if (j === 2 && i === 5) z = -R.len[2] + R.rad[3] * 0.8;
      const r = lerp(R.rad[j], R.rad[j + 1], Math.min(1, t));
      out.push({ p: new V3(0, 0, z).applyMatrix4(M[j]), r });
    }
  }
  return out;
}
function padPoint(d, pose, out = new V3()) {
  const R = DIGITS[d];
  const M = digitFK(d, pose);
  return out.set(0, -R.rad[3] * 0.72, -R.len[2] * 0.6).applyMatrix4(M[2]);
}
function tipPoint(d, pose, out = new V3()) {
  const R = DIGITS[d];
  const M = digitFK(d, pose);
  return out.set(0, -R.rad[3] * 0.3, -R.len[2] + 0.002).applyMatrix4(M[2]);
}

// a world (object-space) proxy set seen from a hand: hand-space distance function
function handSdf(proxies, handM, side) {
  const p = new V3();
  return (hp) => {
    p.set(side < 0 ? -hp.x : hp.x, hp.y, hp.z).applyMatrix4(handM);
    return sdf(proxies, p);
  };
}

/**
 * Close the given digits of `pose` (modified in place) around the proxies until they touch.
 * handM: hand frame in the proxies' space; side +1 right, -1 left.
 */
export function graspPose(pose, proxies, handM, side = 1, { digits = [1, 2, 3, 4], squeeze = 0.92, step = 1.5, max = [92, 105, 80], couple = 0.55 } = {}) {
  const f = handSdf(proxies, handM, side);
  const S = [];
  const curl = (d, j) => -pose[(d * 3 + j) * 3];
  const setC = (d, j, c) => { pose[(d * 3 + j) * 3] = -c * DEG; };
  const touching = (d, j) => {
    digitSamples(d, pose, j, S);
    for (const s of S) if (f(s.p) < s.r * squeeze) return true;
    return false;
  };
  for (const d of digits) {
    const mx = d === 0 ? [55, 60, 75] : max;
    // start nearly straight and close joint by joint
    for (let j = 0; j < 3; j++) if (d !== 0 || j > 0) setC(d, j, 4);
    for (let j = 0; j < 3; j++) {
      let c = curl(d, j) / DEG;
      if (touching(d, j)) continue; // this segment already rests on the object
      const base = [curl(d, 1) / DEG, curl(d, 2) / DEG];
      let hit = false;
      while (c < mx[j]) {
        c += step;
        setC(d, j, c);
        for (let k = j + 1; k < 3; k++) setC(d, k, Math.max(base[k - 1], c * couple));
        if (touching(d, j)) {
          hit = true;
          break;
        }
      }
      if (hit) setC(d, j, c - step);
      for (let k = j + 1; k < 3; k++) setC(d, k, base[k - 1]);
    }
  }
  return pose;
}

/**
 * Put the pad (or tip) of digit d on `target` (proxy space): searches the digit's joint angles.
 * avoid: proxies the digit must not sink into. Writes the digit into `pose`.
 */
export function reachPose(pose, d, target, handM, side = 1, { avoid = null, tip = false, limits = null, keep = 0.0015 } = {}) {
  const inv = handM.clone().invert();
  const tgt = new V3(...target).applyMatrix4(inv);
  if (side < 0) tgt.x = -tgt.x;
  const f = avoid ? handSdf(avoid, handM, side) : null;
  const o = d * 9;
  // parameters: indices into the pose array
  const prm = d === 0 ? [o + 1, o, o + 3, o + 6] : [o + 1, o, o + 3, o + 6];
  const lim = limits || (d === 0 ? [[-35, 40], [-25, 60], [-15, 70], [-25, 85]] : [[-18, 18], [-25, 95], [-5, 110], [-5, 85]]).map((l) => [l[0] * DEG, l[1] * DEG]);
  const S = [];
  const pt = new V3();
  const set = (i, v) => { pose[prm[i]] = i === 0 ? v : -v; };
  const setAll = (v) => { for (let i = 0; i < 4; i++) set(i, v[i]); };
  const cost = (v) => {
    setAll(v);
    (tip ? tipPoint : padPoint)(d, pose, pt);
    let c = pt.distanceToSquared(tgt) / (0.01 * 0.01);
    if (f) {
      digitSamples(d, pose, 0, S);
      for (const s of S) {
        const pen = s.r * 0.9 - f(s.p);
        if (pen > 0) c += (pen / 0.002) ** 2 * 4;
      }
    }
    // mild preference for relaxed joints
    for (let i = 1; i < 4; i++) c += 0.02 * v[i] * v[i];
    return c;
  };
  // coarse grid
  let best = null;
  let bestC = Infinity;
  const N = [7, 9, 8, 6];
  const v = [0, 0, 0, 0];
  for (let a = 0; a < N[0]; a++) {
    v[0] = lerp(lim[0][0], lim[0][1], a / (N[0] - 1));
    for (let b = 0; b < N[1]; b++) {
      v[1] = lerp(lim[1][0], lim[1][1], b / (N[1] - 1));
      for (let c = 0; c < N[2]; c++) {
        v[2] = lerp(lim[2][0], lim[2][1], c / (N[2] - 1));
        for (let e = 0; e < N[3]; e++) {
          v[3] = lerp(lim[3][0], lim[3][1], e / (N[3] - 1));
          const cc = cost(v);
          if (cc < bestC) {
            bestC = cc;
            best = v.slice();
          }
        }
      }
    }
  }
  // coordinate descent
  let stepA = 6 * DEG;
  while (stepA > 0.2 * DEG) {
    let improved = false;
    for (let i = 0; i < 4; i++) {
      for (const s of [-1, 1]) {
        const t = best.slice();
        t[i] = clamp(t[i] + s * stepA, lim[i][0], lim[i][1]);
        const cc = cost(t);
        if (cc < bestC) {
          bestC = cc;
          best = t;
          improved = true;
        }
      }
    }
    if (!improved) stepA *= 0.5;
  }
  setAll(best);
  void keep;
  return { pose, error: Math.sqrt(Math.max(0, bestC)) * 0.01 };
}

// ================================================================================================
// Procedural textures
// ================================================================================================
function hash2(x, y, s) {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
// periodic value noise (period p cells)
function vnoise(x, y, p, s) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const m = (v) => ((v % p) + p) % p;
  const a = hash2(m(xi), m(yi), s), b = hash2(m(xi + 1), m(yi), s), c = hash2(m(xi), m(yi + 1), s), d = hash2(m(xi + 1), m(yi + 1), s);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}
function fbm(x, y, p, s, oct = 4) {
  let v = 0, a = 0.5, f = 1, n = 0;
  for (let i = 0; i < oct; i++) {
    v += a * vnoise(x * f, y * f, p * f, s + i * 17);
    n += a;
    a *= 0.5;
    f *= 2;
  }
  return v / n;
}
function dataTex(w, h, data, srgb, repeat = 1) {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.repeat.set(repeat, repeat);
  t.needsUpdate = true;
  return t;
}
// height field (periodic) -> tangent-space normal map
function normalTex(size, heightFn, strength, repeat) {
  const H = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) H[y * size + x] = heightFn(x / size, y / size);
  const d = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const hx = H[y * size + ((x + 1) % size)] - H[y * size + ((x - 1 + size) % size)];
      const hy = H[((y + 1) % size) * size + x] - H[((y - 1 + size) % size) * size + x];
      let nx = -hx * strength, ny = -hy * strength, nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l; ny /= l; nz /= l;
      const o = (y * size + x) * 4;
      d[o] = (nx * 0.5 + 0.5) * 255;
      d[o + 1] = (ny * 0.5 + 0.5) * 255;
      d[o + 2] = (nz * 0.5 + 0.5) * 255;
      d[o + 3] = 255;
    }
  }
  return dataTex(size, size, d, false, repeat);
}

const texCache = {};
function textures(look) {
  const key = [look.topColor, look.topB, look.topC, look.gloveColor].join(':');
  if (texCache[key]) return texCache[key];
  // woodland camouflage of the shirt (same colours / thresholds as the character shader)
  const S = 256;
  const base = new THREE.Color(look.topColor ?? 0x6e6a52);
  const cB = new THREE.Color(look.topB ?? 0x4a4a36);
  const cC = new THREE.Color(look.topC ?? 0x8c8466);
  const camo = new Uint8Array(S * S * 4);
  const col = new THREE.Color();
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S, v = y / S;
      const a = fbm(u * 5, v * 5, 5, 3, 4);
      const b = fbm(u * 6 + 3.1, v * 6 + 1.7, 6, 9, 4);
      const dd = fbm(u * 8 + 7.3, v * 8 + 2.9, 8, 21, 4);
      const g = fbm(u * 64, v * 64, 64, 33, 2);
      col.copy(base);
      col.lerp(cB, sstep(0.5, 0.53, a));
      col.lerp(cC, sstep(0.56, 0.59, b));
      col.multiplyScalar(1 - 0.36 * sstep(0.6, 0.63, dd));
      col.multiplyScalar(0.9 + 0.16 * g);
      const o = (y * S + x) * 4;
      // the colours are sRGB values
      camo[o] = clamp(col.r * 255, 0, 255);
      camo[o + 1] = clamp(col.g * 255, 0, 255);
      camo[o + 2] = clamp(col.b * 255, 0, 255);
      camo[o + 3] = 255;
    }
  }
  const T = {};
  T.camo = dataTex(S, S, camo, true, 1);
  // ripstop: plain weave with a heavier grid thread every 6 threads
  T.ripstop = normalTex(256, (u, v) => {
    const n = 48;
    const wu = Math.sin(u * n * Math.PI * 2), wv = Math.sin(v * n * Math.PI * 2);
    const over = Math.sin(u * n * Math.PI) * Math.sin(v * n * Math.PI) > 0 ? 1 : -1;
    let h = 0.35 * (over > 0 ? Math.abs(wu) : Math.abs(wv));
    const gu = Math.abs(((u * 8) % 1) - 0.5), gv = Math.abs(((v * 8) % 1) - 0.5);
    h += 0.6 * (sstep(0.47, 0.5, gu) + sstep(0.47, 0.5, gv));
    return h + 0.15 * vnoise(u * 32, v * 32, 32, 5);
  }, 1.4, 1);
  // stretch fabric on the back of the glove: fine rib
  T.knit = normalTex(128, (u, v) => {
    const r = Math.abs(Math.sin(u * 32 * Math.PI));
    return 0.5 * r + 0.25 * Math.abs(Math.sin(v * 64 * Math.PI)) * (1 - r) + 0.1 * vnoise(u * 16, v * 16, 16, 8);
  }, 1.1, 1);
  // synthetic suede / leather of the palm: soft pebble grain
  T.grain = normalTex(128, (u, v) => fbm(u * 16, v * 16, 16, 41, 3) * 0.9 + 0.25 * vnoise(u * 64, v * 64, 64, 2), 2.2, 1);
  // velcro / webbing
  T.web = normalTex(64, (u, v) => 0.6 * Math.abs(Math.sin(v * 16 * Math.PI)) + 0.3 * vnoise(u * 32, v * 8, 32, 7), 1.6, 1);
  texCache[key] = T;
  return T;
}

export function armMaterials(look = {}) {
  const T = textures(look);
  const glove = new THREE.Color(look.gloveColor ?? 0x23241f);
  const rep = (t, x, y) => {
    const c = t.clone();
    c.repeat.set(x, y);
    c.needsUpdate = true;
    return c;
  };
  const M = {
    sleeve: new THREE.MeshStandardMaterial({
      color: 0xffffff, map: T.camo, roughness: 0.93, metalness: 0,
      normalMap: rep(T.ripstop, 3, 3), normalScale: new THREE.Vector2(0.55, 0.55), envMapIntensity: 0.7,
    }),
    back: new THREE.MeshStandardMaterial({
      color: glove, roughness: 0.78, metalness: 0, normalMap: rep(T.knit, 8, 10), normalScale: new THREE.Vector2(0.5, 0.5), envMapIntensity: 0.8,
    }),
    palm: new THREE.MeshStandardMaterial({
      color: glove.clone().lerp(new THREE.Color(0x5a5446), 0.35), roughness: 0.9, metalness: 0,
      normalMap: rep(T.grain, 6, 8), normalScale: new THREE.Vector2(0.6, 0.6), envMapIntensity: 0.65,
    }),
    pad: new THREE.MeshStandardMaterial({ color: glove.clone().multiplyScalar(0.72), roughness: 0.5, metalness: 0, envMapIntensity: 1.0 }),
    strap: new THREE.MeshStandardMaterial({
      color: glove.clone().lerp(new THREE.Color(0x3a3a32), 0.4), roughness: 0.86, metalness: 0,
      normalMap: rep(T.web, 10, 3), normalScale: new THREE.Vector2(0.7, 0.7), envMapIntensity: 0.6,
    }),
  };
  return M;
}

// ================================================================================================
// Geometry
// ================================================================================================
const GROUPS = ['sleeve', 'back', 'palm', 'pad', 'strap'];
class GeoBuild {
  constructor() {
    this.pos = [];
    this.uv = [];
    this.si = [];
    this.sw = [];
    this.groups = GROUPS.map(() => []);
    this.seams = [];
  }
  vert(p, u, v, w) {
    const i = this.pos.length / 3;
    this.pos.push(p.x, p.y, p.z);
    this.uv.push(u, v);
    w.sort((a, b) => b[1] - a[1]);
    let s = 0;
    for (let k = 0; k < 4; k++) s += w[k] ? w[k][1] : 0;
    for (let k = 0; k < 4; k++) {
      this.si.push(w[k] ? w[k][0] : 0);
      this.sw.push(w[k] ? w[k][1] / s : 0);
    }
    return i;
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.si, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.sw, 4));
    const idx = [];
    for (let k = 0; k < GROUPS.length; k++) {
      const list = this.groups[k];
      if (!list.length) continue;
      g.addGroup(idx.length, list.length, k);
      for (const i of list) idx.push(i);
    }
    g.setIndex(idx);
    g.computeVertexNormals();
    // the duplicated seam column shares the normal of the first one
    const n = g.attributes.normal;
    for (const [a, b] of this.seams) {
      const x = n.getX(a) + n.getX(b), y = n.getY(a) + n.getY(b), z = n.getZ(a) + n.getZ(b);
      const l = Math.hypot(x, y, z) || 1;
      n.setXYZ(a, x / l, y / l, z / l);
      n.setXYZ(b, x / l, y / l, z / l);
    }
    return g;
  }
}
const sgnpow = (v, e) => Math.sign(v) * Math.abs(v) ** e;

/**
 * Tube along local -Z. rings: [{ z, rx, ry, p?, ox?, oy? }] in order of decreasing z.
 * mat: local -> arm rest space. weight(local, arm, theta) -> [[bone, w], ...].
 * group(theta, local) -> group name. disp(theta, z) -> radial offset. zoff(x, y, z) -> z shift.
 */
function sweep(G, { rings, n, mat, weight, group, disp = null, zoff = null, uv, capEnd = false, capStart = false }) {
  const ids = [];
  const th0 = -Math.PI / 2;
  const L = new V3();
  const A = new V3();
  const thetas = [];
  for (let k = 0; k <= n; k++) thetas.push(th0 + (k / n) * Math.PI * 2);
  for (let i = 0; i < rings.length; i++) {
    const R = rings[i];
    const e = 2 / (R.p || 2);
    const row = [];
    for (let k = 0; k <= n; k++) {
      const th = thetas[k];
      const c = Math.cos(th), s = Math.sin(th);
      let x = sgnpow(c, e) * R.rx, y = sgnpow(s, e) * R.ry;
      if (disp) {
        const dd = disp(th, R.z, R);
        x += c * dd;
        y += s * dd;
      }
      x += R.ox || 0;
      y += R.oy || 0;
      let z = R.z + (zoff ? zoff(x, y, R.z) : 0);
      L.set(x, y, z);
      A.copy(L).applyMatrix4(mat);
      const t = uv(th - th0, R.z, i);
      const id = k === n ? null : G.vert(A, t[0], t[1], weight(L, A, th));
      row.push(id);
    }
    // seam column: duplicate of k = 0 with u = 1
    {
      const k = n;
      const th = thetas[k];
      const c = Math.cos(th), s = Math.sin(th);
      let x = sgnpow(c, e) * R.rx, y = sgnpow(s, e) * R.ry;
      if (disp) {
        const dd = disp(th, R.z, R);
        x += c * dd;
        y += s * dd;
      }
      x += R.ox || 0;
      y += R.oy || 0;
      const z = R.z + (zoff ? zoff(x, y, R.z) : 0);
      L.set(x, y, z);
      A.copy(L).applyMatrix4(mat);
      const t = uv(Math.PI * 2, R.z, i);
      row[n] = G.vert(A, t[0], t[1], weight(L, A, th));
      G.seams.push([row[0], row[n]]);
    }
    ids.push(row);
  }
  const gi = (name) => GROUPS.indexOf(name);
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let k = 0; k < n; k++) {
      const a = ids[i][k], b = ids[i][k + 1], c = ids[i + 1][k], d = ids[i + 1][k + 1];
      const thm = th0 + ((k + 0.5) / n) * Math.PI * 2;
      const grp = G.groups[gi(group(thm, rings[i].z))];
      grp.push(a, c, b, b, c, d);
    }
  }
  const cap = (row, R, end) => {
    const z = R.z + (end ? -(R.capDz || 0) : R.capDz || 0);
    L.set(R.ox || 0, R.oy || 0, z);
    A.copy(L).applyMatrix4(mat);
    const t = uv(0.5, z, end ? rings.length : -1);
    const c = G.vert(A, t[0], t[1], weight(L, A, 0));
    const grp = G.groups[gi(group(end ? -Math.PI / 2 + 0.01 : Math.PI / 2, R.z))];
    for (let k = 0; k < n; k++) {
      if (end) grp.push(row[k], c, row[k + 1]);
      else grp.push(row[k], row[k + 1], c);
    }
  };
  if (capEnd) cap(ids[ids.length - 1], rings[rings.length - 1], true);
  if (capStart) cap(ids[0], rings[0], false);
  return ids;
}

// piecewise-linear table lookup: rows [x, a, b, ...]
function table(rows, x) {
  if (x <= rows[0][0]) return rows[0].slice(1);
  for (let i = 1; i < rows.length; i++) {
    if (x <= rows[i][0]) {
      const t = (x - rows[i - 1][0]) / (rows[i][0] - rows[i - 1][0]);
      const u = t * t * (3 - 2 * t) * 0.5 + t * 0.5; // a little smoothing at the knots
      return rows[i].slice(1).map((v, k) => lerp(rows[i - 1][k + 1], v, u));
    }
  }
  return rows[rows.length - 1].slice(1);
}

// weights along the forearm (s = distance from the shoulder)
function armWeights(s) {
  const Lu = ARM.upper, Lf = ARM.fore;
  const wf = sstep(Lu - 0.05, Lu + 0.055, s);
  const f = clamp((s - Lu) / Lf, 0, 1);
  const w = [[BONE.upper, 1 - wf]];
  const c = [0.12, 0.47, 0.82];
  const b = [BONE.fore, BONE.tw1, BONE.tw2];
  if (f <= c[0]) w.push([b[0], wf]);
  else if (f >= c[2]) w.push([b[2], wf]);
  else {
    const i = f < c[1] ? 0 : 1;
    const t = (f - c[i]) / (c[i + 1] - c[i]);
    w.push([b[i], wf * (1 - t)], [b[i + 1], wf * t]);
  }
  return w;
}

function buildSleeve(G) {
  const Lu = ARM.upper, Lf = ARM.fore;
  const sEnd = Lu + Lf - 0.047;
  const prof = [
    [-0.03, 0.062, 0.06],
    [0.06, 0.057, 0.054],
    [0.16, 0.0525, 0.049],
    [Lu - 0.03, 0.0475, 0.0455],
    [Lu + 0.04, 0.0478, 0.0425],
    [Lu + 0.1, 0.0445, 0.0385],
    [Lu + 0.17, 0.0398, 0.0338],
    [sEnd, 0.0372, 0.0312],
  ];
  const rings = [];
  for (let s = -0.03; s < sEnd - 0.0005; s += 0.0075) {
    const [rx, ry] = table(prof, s);
    rings.push({ z: -s, rx, ry, p: 2.15 });
  }
  // hem: rolled edge, then turned in towards the glove cuff
  rings.push({ z: -sEnd, rx: 0.0372, ry: 0.0312, p: 2.15, hem: 1 });
  rings.push({ z: -sEnd - 0.0022, rx: 0.0364, ry: 0.0305, p: 2.15, hem: 2 });
  rings.push({ z: -sEnd - 0.0028, rx: 0.0338, ry: 0.0281, p: 2.15, hem: 3 });
  rings.push({ z: -sEnd + 0.004, rx: 0.0318, ry: 0.0262, p: 2.15, hem: 4 });
  const disp = (th, z, R) => {
    if (R.hem) return 0;
    const s = -z;
    let d = 0;
    // elbow point (olecranon) on the -Y side, inner crease folds on the +Y side
    d += 0.0065 * gauss(s - Lu - 0.005, 0.03) * Math.max(0, -Math.sin(th)) ** 3;
    const crease = gauss(s - Lu, 0.045) * Math.max(0, Math.sin(th)) ** 2;
    d += 0.0026 * crease * Math.sin(s * 390 + 2.2 * Math.cos(th));
    // fabric bunched above the cuff
    const bunch = sstep(Lu + 0.1, Lu + 0.2, s) * (1 - sstep(sEnd - 0.012, sEnd - 0.002, s));
    d += 0.0021 * bunch * Math.sin(s * 330 + 1.6 * Math.sin(2 * th + 0.5) + 0.9 * Math.sin(3 * th));
    // long drape folds
    d += 0.0011 * Math.sin(3 * th + s * 11) * (1 - bunch) + 0.0007 * Math.sin(5 * th - s * 23);
    // hem stitch line
    d -= 0.0006 * gauss(s - (sEnd - 0.011), 0.0012);
    return d;
  };
  const mat = new THREE.Matrix4();
  sweep(G, {
    rings, n: 40, mat, disp,
    weight: (L) => armWeights(-L.z),
    group: () => 'sleeve',
    uv: (a, z) => [a / (Math.PI * 2), -z / 0.29],
  });
}

// --- hand ----------------------------------------------------------------------------------------
function handWeights(L, th) {
  // L in hand space
  const z = L.z;
  const w = [];
  const cuff = sstep(-0.004, 0.024, z); // cuff follows the forearm (tw2), the rest the hand
  let hand = 1 - cuff;
  if (cuff > 0) w.push([BONE.tw2, cuff]);
  // thenar region rides on the thumb metacarpal
  const then = sstep(-0.016, -0.034, L.x) * gauss(z + 0.03, 0.025) * sstep(0.006, -0.008, L.y) * 0.55;
  if (then > 0.01) {
    w.push([digitBone(0, 0), then * hand]);
    hand *= 1 - then;
  }
  // knuckle line rides partly on the proximal phalanges
  const kn = sstep(-0.058, -0.088, z) * 0.6;
  if (kn > 0.01) {
    const xs = HAND.fingers.map((f) => f.mcp[0]);
    let i = 0;
    while (i < 2 && L.x > xs[i + 1]) i++;
    const t = clamp((L.x - xs[i]) / (xs[i + 1] - xs[i]), 0, 1);
    w.push([digitBone(i + 1, 0), kn * hand * (1 - t)], [digitBone(i + 2, 0), kn * hand * t]);
    hand *= 1 - kn;
  }
  w.push([BONE.hand, hand]);
  return w;
}

function buildGloveBody(G, handMat) {
  const prof = [
    // z, rx, ry, p, oy
    [-0.104, 0.017, 0.0032, 2.4, -0.0015],
    [-0.1, 0.0305, 0.0072, 2.8, -0.0015],
    [-0.094, 0.0383, 0.0113, 3.0, -0.0012],
    [-0.085, 0.0419, 0.0136, 3.2, -0.0008],
    [-0.072, 0.0431, 0.015, 3.2, 0.0],
    [-0.05, 0.0421, 0.0164, 3.0, 0.0],
    [-0.026, 0.0384, 0.0182, 2.6, -0.0008],
    [-0.006, 0.0326, 0.0202, 2.3, -0.001],
    [0.012, 0.0291, 0.0214, 2.15, -0.0005],
    [0.035, 0.0299, 0.0229, 2.1, 0],
    [0.07, 0.0309, 0.0238, 2.1, 0],
  ];
  const rings = [];
  const zs = [];
  for (let z = 0.07; z > -0.096; z -= 0.0055) zs.push(z);
  zs.push(-0.098, -0.1, -0.102, -0.1035);
  for (const z of zs) {
    const [rx, ry, p, oy] = table(prof, z);
    rings.push({ z, rx, ry, p, oy, capDz: 0.0008 });
  }
  const disp = (th, z) => {
    const c = Math.cos(th), s = Math.sin(th);
    let d = 0;
    // thenar (thumb side, palmar) and hypothenar pads, hollow palm
    d += 0.0062 * gauss(th + 2.25, 0.55) * gauss(z + 0.03, 0.022);
    d += 0.0036 * gauss(th + 0.85, 0.5) * gauss(z + 0.045, 0.03);
    d -= 0.0022 * gauss(th + Math.PI / 2, 0.45) * gauss(z + 0.058, 0.018);
    // knuckle ridge and metacarpal tendons on the back
    d += 0.0012 * Math.max(0, s) ** 2 * gauss(z + 0.083, 0.007);
    d += 0.0004 * Math.max(0, s) * Math.cos(c * 22) * sstep(-0.02, -0.06, z) * sstep(-0.09, -0.075, z);
    // wrist bones
    d += 0.0012 * gauss(th - 0.15, 0.35) * gauss(z - 0.008, 0.01);
    d += 0.0009 * gauss(th - Math.PI + 0.15, 0.35) * gauss(z - 0.008, 0.01);
    // seams of the cuff
    d -= 0.0005 * gauss(z - 0.045, 0.0012);
    return d;
  };
  // knuckle line arches back towards the little finger
  const zoff = (x, y, z) => {
    const k = sstep(-0.07, -0.088, z);
    return k * (0.0095 * (x / 0.042) ** 2 + 0.0045 * clamp(x / 0.042, 0, 1));
  };
  sweep(G, {
    rings, n: 34, mat: handMat, disp, zoff, capEnd: true,
    weight: (L, A, th) => handWeights(L, th),
    group: (th, z) => (z > 0.022 ? 'back' : Math.sin(th) < -0.28 ? 'palm' : 'back'),
    uv: (a, z) => [a / (Math.PI * 2), -z / 0.12],
  });
}

function buildDigit(G, d, handMat) {
  const R = DIGITS[d];
  const restM = new THREE.Matrix4().compose(R.pos, R.q, _one);
  const mat = handMat.clone().multiply(restM);
  const [L0, L1, L2] = R.len;
  const Lt = L0 + L1 + L2;
  const rT = R.rad[3];
  const flat = d === 0 ? 0.9 : 0.86;
  const rings = [];
  const z0 = d === 0 ? 0.012 : 0.013;
  const rAt = (s) => {
    // s = distance from the base joint
    if (d === 0 && s < L0) return lerp(R.rad[0] * 1.08, R.rad[1], sstep(-0.004, L0, s)) * (1 + 0.18 * gauss(s - L0 * 0.3, L0 * 0.4));
    if (s < L0) return lerp(R.rad[0] * 1.04, R.rad[1], s / L0);
    if (s < L0 + L1) return lerp(R.rad[1], R.rad[2], (s - L0) / L1);
    return lerp(R.rad[2], R.rad[3], (s - L0 - L1) / L2);
  };
  const tipStart = Lt - rT;
  for (let s = -z0; s < tipStart; s += 0.0032) {
    const r = rAt(Math.max(0, s));
    rings.push({ z: -s, rx: r, ry: r * flat, p: 2.1 });
  }
  // rounded tip
  for (let i = 0; i <= 6; i++) {
    const a = (i / 6) * (Math.PI / 2) * 0.96;
    rings.push({ z: -(tipStart + Math.sin(a) * rT), rx: Math.cos(a) * rT, ry: Math.cos(a) * rT * flat, p: 2.1, oy: -0.0008 * Math.sin(a), capDz: 0.0006 });
  }
  const disp = (th, z) => {
    const s = -z;
    const sn = Math.sin(th);
    let dd = 0;
    // joint knuckles on the back, creases on the palm side, a fuller pad on the fingertip
    dd += 0.0011 * Math.max(0, sn) ** 2 * gauss(s - L0, 0.004);
    dd += 0.0007 * Math.max(0, sn) ** 2 * gauss(s - L0 - L1, 0.0035);
    dd -= 0.0007 * Math.max(0, -sn) ** 2 * (gauss(s - L0, 0.0022) + gauss(s - L0 - L1, 0.002));
    dd += 0.0009 * Math.max(0, -sn) ** 2 * gauss(s - (Lt - rT * 1.4), 0.006);
    // glove seam along the side of the finger
    dd -= 0.00035 * gauss(Math.cos(th) - (d === 0 ? 0.9 : 0.97), 0.03);
    return dd;
  };
  const b0 = digitBone(d, 0), b1 = digitBone(d, 1), b2 = digitBone(d, 2);
  const weight = (L) => {
    const s = -L.z;
    const w = [];
    const k0 = d === 0 ? sstep(-0.012, 0.012, s) : sstep(-0.01, 0.003, s);
    const k1 = sstep(L0 - 0.0045, L0 + 0.0045, s);
    const k2 = sstep(L0 + L1 - 0.004, L0 + L1 + 0.004, s);
    w.push([BONE.hand, 1 - k0]);
    w.push([b0, k0 * (1 - k1)]);
    w.push([b1, k0 * k1 * (1 - k2)]);
    w.push([b2, k0 * k1 * k2]);
    return w.filter((x) => x[1] > 1e-4);
  };
  sweep(G, {
    rings, n: d === 0 ? 18 : 16, mat, disp, capEnd: true, weight,
    group: (th) => (Math.sin(th) < (d === 0 ? -0.35 : -0.42) ? 'palm' : 'back'),
    uv: (a, z) => [a / (Math.PI * 2), -z / 0.04],
  });
}

// moulded knuckle guard over the MCP joints
function buildKnucklePad(G, handMat) {
  // local frame: -Z local runs along +X hand (index -> little finger), local x = hand z, local y = hand y
  const rot = new THREE.Matrix4().makeBasis(new V3(0, 0, 1), new V3(0, 1, 0), new V3(-1, 0, 0));
  const mat = handMat.clone().multiply(rot);
  const xs = HAND.fingers.map((f) => f.mcp[0]);
  const rings = [];
  const x0 = -0.036, x1 = 0.031;
  for (let i = 0; i <= 30; i++) {
    const x = lerp(x0, x1, i / 30);
    const e = Math.sin((i / 30) * Math.PI) ** 0.35; // rounded ends
    let dome = 0;
    for (const xf of xs) dome += gauss(x - xf, 0.0062);
    const zc = -0.0835 + 0.0095 * (x / 0.042) ** 2 + 0.0045 * clamp(x / 0.042, 0, 1);
    const top = 0.0112 + 0.0018 * (1 - (x / 0.04) ** 2) - (x > 0.015 ? (x - 0.015) * 0.18 : 0);
    rings.push({ z: -x, rx: (0.0098 + 0.0016 * dome) * e, ry: (0.0022 + 0.0016 * dome) * e + 0.0004, p: 2.6, ox: zc, oy: top, capDz: 0.0005 });
  }
  sweep(G, {
    rings, n: 20, mat, capEnd: true, capStart: true,
    weight: (L) => handWeights(new V3(-L.z, L.y, Math.min(L.x, -0.066)), 0),
    group: () => 'pad',
    uv: (a, z) => [a / (Math.PI * 2), z / 0.03],
  });
}

function buildStrap(G, handMat) {
  const rings = [
    { z: 0.0335, rx: 0.0292, ry: 0.0222, p: 2.1 },
    { z: 0.0325, rx: 0.0318, ry: 0.0248, p: 2.1 },
    { z: 0.031, rx: 0.0324, ry: 0.0254, p: 2.1 },
    { z: 0.008, rx: 0.0316, ry: 0.0242, p: 2.1 },
    { z: 0.0065, rx: 0.0309, ry: 0.0234, p: 2.1 },
    { z: 0.0055, rx: 0.0285, ry: 0.021, p: 2.1 },
  ];
  // the strap is thicker where it overlaps itself (the tab on the back, little-finger side)
  const disp = (th) => 0.0011 * gauss(wrapA(th - 0.75), 0.45);
  sweep(G, {
    rings, n: 34, mat: handMat, disp,
    weight: (L) => handWeights(L, 0),
    group: () => 'strap',
    uv: (a, z) => [a / (Math.PI * 2) * 6, z / 0.03],
  });
}

let armGeoCache = null;
function buildArmGeometry() {
  if (armGeoCache) return armGeoCache;
  const G = new GeoBuild();
  buildSleeve(G);
  const handMat = new THREE.Matrix4().makeTranslation(0, 0, -(ARM.upper + ARM.fore));
  const H = new GeoBuild();
  buildGloveBody(H, handMat);
  for (let d = 0; d < 5; d++) buildDigit(H, d, handMat);
  buildKnucklePad(H, handMat);
  buildStrap(H, handMat);
  armGeoCache = { sleeve: G.geometry(), glove: H.geometry() };
  return armGeoCache;
}

function mirrorGeometry(g) {
  const m = g.clone();
  const p = m.attributes.position, n = m.attributes.normal;
  for (let i = 0; i < p.count; i++) {
    p.setX(i, -p.getX(i));
    n.setX(i, -n.getX(i));
  }
  const idx = m.index.array;
  for (let i = 0; i < idx.length; i += 3) {
    const t = idx[i + 1];
    idx[i + 1] = idx[i + 2];
    idx[i + 2] = t;
  }
  m.index.needsUpdate = true;
  return m;
}

// ================================================================================================
// FPArms
// ================================================================================================
const _a = new V3(), _f = new V3(), _X = new V3(), _Y = new V3(), _Z = new V3(), _E = new V3(), _C = new V3(), _u = new V3(), _v = new V3(), _n = new V3(), _S = new V3(), _t = new V3();
const _mb = new THREE.Matrix4();
const _qf = new THREE.Quaternion(), _qr = new THREE.Quaternion(), _qi = new THREE.Quaternion(), _qt = new THREE.Quaternion(), _qz = new THREE.Quaternion();
const _e = new THREE.Euler();
const ZAX = new V3(0, 0, 1);

class Arm {
  constructor(side, geos, mats) {
    this.side = side; // +1 right, -1 left
    const mir = side < 0;
    this.bones = [];
    this.restQ = [];
    for (let i = 0; i < NB; i++) {
      const b = new THREE.Bone();
      b.name = (mir ? 'L_' : 'R_') + i;
      this.bones.push(b);
      this.restQ.push(new THREE.Quaternion());
    }
    const B = this.bones;
    B[BONE.fore].position.set(0, 0, -ARM.upper);
    B[BONE.tw1].position.set(0, 0, -ARM.fore / 3);
    B[BONE.tw2].position.set(0, 0, -ARM.fore / 3);
    B[BONE.hand].position.set(0, 0, -ARM.fore / 3);
    B[BONE.upper].add(B[BONE.fore]);
    B[BONE.fore].add(B[BONE.tw1]);
    B[BONE.tw1].add(B[BONE.tw2]);
    B[BONE.tw2].add(B[BONE.hand]);
    for (let d = 0; d < 5; d++) {
      const R = DIGITS[d];
      const b0 = B[digitBone(d, 0)], b1 = B[digitBone(d, 1)], b2 = B[digitBone(d, 2)];
      b0.position.copy(R.pos);
      if (mir) b0.position.x = -b0.position.x;
      const q = R.q.clone();
      if (mir) q.set(q.x, -q.y, -q.z, q.w);
      this.restQ[digitBone(d, 0)].copy(q);
      b0.quaternion.copy(q);
      b1.position.set(0, 0, -R.len[0]);
      b2.position.set(0, 0, -R.len[1]);
      B[BONE.hand].add(b0);
      b0.add(b1);
      b1.add(b2);
    }
    this.root = new THREE.Group();
    this.root.name = mir ? 'armL' : 'armR';
    this.root.add(B[0]);
    this.root.updateMatrixWorld(true);
    this.skeleton = new THREE.Skeleton(B);
    const sleeve = new THREE.SkinnedMesh(mir ? geos.sleeveL : geos.sleeve, mats.sleeve);
    const glove = new THREE.SkinnedMesh(mir ? geos.gloveL : geos.glove, [mats.sleeve, mats.back, mats.palm, mats.pad, mats.strap]);
    this.meshes = [sleeve, glove];
    for (const m of this.meshes) {
      m.frustumCulled = false;
      m.castShadow = false;
      m.receiveShadow = true; // receives the sun's shadow (indoors the roof shades it), never casts
      m.renderOrder = 1;
      this.root.add(m);
      m.bind(this.skeleton, new THREE.Matrix4());
    }
    // a socket on the hand for held objects (magazine, shell, grenade)
    this.socket = new THREE.Group();
    this.socket.name = 'handSocket';
    B[BONE.hand].add(this.socket);

    // IK state
    this.shoulder = new V3(0.16 * side, -0.16, 0.12);
    this.wrist = new V3(0.1 * side, -0.2, -0.3);
    this.handQ = new THREE.Quaternion();
    this.pole = new V3(0.6 * side, -0.8, 0.1);
    this.phi = 0;
    this.phiV = 0;
    this.phiInit = false;
    this.tau = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    this.elbow = new V3();
    this.reachShift = 0; // how far the shoulder had to come forward (m)
    this.pose = makePose();
    this.debug = null;
  }

  // cost of an elbow swivel angle: pole preference, forearm twist and wrist limits, camera clearance
  _eval(phi, S, W, n, C, r, u, v, out) {
    const Lu = ARM.upper, Lf = ARM.fore;
    _E.copy(C).addScaledVector(u, Math.cos(phi) * r).addScaledVector(v, Math.sin(phi) * r);
    _a.subVectors(_E, S).divideScalar(Lu);
    _f.subVectors(W, _E).divideScalar(Lf);
    _X.crossVectors(_a, _f);
    if (_X.lengthSq() < 1e-8) _X.crossVectors(_a, u);
    _X.normalize();
    _Z.copy(_f).negate();
    _Y.crossVectors(_Z, _X);
    _mb.makeBasis(_X, _Y, _Z);
    _qf.setFromRotationMatrix(_mb);
    _qr.copy(_qf).invert().multiply(this.handQ);
    let tau = 2 * Math.atan2(_qr.z, _qr.w);
    tau = wrapA(tau);
    const s = this.side;
    // keep the representation continuous on the anatomical side
    if (s > 0 && tau > 0.6 * Math.PI) tau -= Math.PI * 2;
    if (s < 0 && tau < -0.6 * Math.PI) tau += Math.PI * 2;
    // forearm (relative to neutral = thumb up): pronation / supination about 85 degrees each way
    const neutral = -s * Math.PI / 2;
    const tw = (tau - neutral) * s; // + = pronation (palm down)
    let cost = 0;
    const exT = Math.max(0, Math.abs(tw) - 70 * DEG);
    cost += 3.2 * exT * exT + 0.12 * tw * tw;
    // wrist: forearm direction seen from the hand
    _t.copy(_f).applyQuaternion(_qi.copy(this.handQ).invert()); // forearm dir in hand space (points to the hand)
    const fz = -_t.z, fy = -_t.y, fx = -_t.x; // direction from the wrist back to the elbow is -f
    // hand frame: forearm lies along +Z when straight. flexion: forearm tilts towards +Y... measured as
    const flex = Math.atan2(fy, fz); // > 0: wrist extended (back of hand towards forearm)
    const dev = Math.atan2(fx, fz) * s; // > 0: towards the thumb (radial)
    const exF = Math.max(0, flex - 50 * DEG) + Math.max(0, -flex - 60 * DEG);
    const exD = Math.max(0, dev - 18 * DEG) + Math.max(0, -dev - 30 * DEG);
    cost += 2.5 * (exF * exF + exD * exD) + 0.15 * (flex * flex + dev * dev);
    // pole preference
    cost += 0.55 * (1 - Math.cos(phi));
    // keep the upper arm and elbow clear of the eye
    const dE = _E.length();
    if (dE < 0.2) cost += 30 * (0.2 - dE) ** 2 / 0.01;
    if (_E.z > -0.02 && Math.abs(_E.x) < 0.14 && _E.y > -0.16) cost += 2;
    if (out) {
      out.tau = tau;
      out.flex = flex;
      out.dev = dev;
    }
    return cost;
  }

  solve(dt) {
    const Lu = ARM.upper, Lf = ARM.fore;
    const W = this.wrist;
    _S.copy(this.shoulder);
    _n.subVectors(W, _S);
    let L = _n.length();
    _n.divideScalar(L || 1);
    const maxL = (Lu + Lf) * 0.997;
    const minL = 0.17;
    this.reachShift = 0;
    if (L > maxL) {
      this.reachShift = L - maxL;
      _S.addScaledVector(_n, L - maxL);
      L = maxL;
    } else if (L < minL) {
      _S.addScaledVector(_n, L - minL);
      L = minL;
    }
    const a = (Lu * Lu - Lf * Lf + L * L) / (2 * L);
    const r = Math.sqrt(Math.max(0, Lu * Lu - a * a));
    _C.copy(_S).addScaledVector(_n, a);
    _u.copy(this.pole).addScaledVector(_n, -this.pole.dot(_n));
    if (_u.lengthSq() < 1e-6) _u.set(0, -1, 0).addScaledVector(_n, -_n.y);
    _u.normalize();
    _v.crossVectors(_n, _u);
    // search
    const N = 28;
    let best = 0, bestC = Infinity;
    const costs = this._costs || (this._costs = new Float32Array(N));
    for (let i = 0; i < N; i++) {
      const phi = -Math.PI + (i / N) * Math.PI * 2;
      let c = this._eval(phi, _S, W, _n, _C, r, _u, _v, null);
      if (this.phiInit) c += 0.25 * wrapA(phi - this.phi) ** 2;
      costs[i] = c;
      if (c < bestC) {
        bestC = c;
        best = i;
      }
    }
    // parabolic refinement
    const c0 = costs[(best + N - 1) % N], c1 = costs[best], c2 = costs[(best + 1) % N];
    const den = c0 - 2 * c1 + c2;
    let off = den > 1e-9 ? clamp((0.5 * (c0 - c2)) / den, -0.5, 0.5) : 0;
    let phiT = -Math.PI + ((best + off) / N) * Math.PI * 2;
    if (!this.phiInit || dt <= 0) {
      this.phi = phiT;
      this.phiV = 0;
      this.phiInit = true;
    } else {
      // critically damped swivel (sub-stepped: frame-rate independent)
      const k = 260, c = 2 * Math.sqrt(k);
      const steps = Math.max(1, Math.ceil(dt / 0.006));
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        this.phiV += (wrapA(phiT - this.phi) * k - this.phiV * c) * h;
        this.phi = wrapA(this.phi + this.phiV * h);
      }
    }
    const info = this._info || (this._info = {});
    this._eval(this.phi, _S, W, _n, _C, r, _u, _v, info);
    this.elbow.copy(_E);
    // ---- bones
    const B = this.bones;
    // upper arm frame
    _a.subVectors(_E, _S).normalize();
    _f.subVectors(W, _E).normalize();
    _X.crossVectors(_a, _f);
    if (_X.lengthSq() < 1e-8) _X.crossVectors(_a, _u);
    _X.normalize();
    _Z.copy(_a).negate();
    _Y.crossVectors(_Z, _X);
    _mb.makeBasis(_X, _Y, _Z);
    B[BONE.upper].position.copy(_S);
    B[BONE.upper].quaternion.setFromRotationMatrix(_mb);
    // forearm (hinge only)
    _Z.copy(_f).negate();
    _Y.crossVectors(_Z, _X);
    _mb.makeBasis(_X, _Y, _Z);
    _qf.setFromRotationMatrix(_mb);
    // twist continuity with the last frame
    let tau = info.tau;
    while (tau - this.tau > Math.PI) tau -= Math.PI * 2;
    while (tau - this.tau < -Math.PI) tau += Math.PI * 2;
    const lim = 1.55 * Math.PI;
    if (Math.abs(tau) > lim) tau = info.tau;
    this.tau = tau;
    _qi.copy(B[BONE.upper].quaternion).invert();
    B[BONE.fore].quaternion.copy(_qi).multiply(_qf);
    _qz.setFromAxisAngle(ZAX, tau * (TWIST[1] - TWIST[0]));
    B[BONE.tw1].quaternion.copy(_qz);
    _qz.setFromAxisAngle(ZAX, tau * (TWIST[2] - TWIST[1]));
    B[BONE.tw2].quaternion.copy(_qz);
    _qt.copy(_qf).multiply(_qz.setFromAxisAngle(ZAX, tau * TWIST[2]));
    B[BONE.hand].quaternion.copy(_qt.invert()).multiply(this.handQ);
    this.info = info;
  }

  applyPose() {
    const P = this.pose;
    const s = this.side;
    for (let d = 0; d < 5; d++) {
      for (let j = 0; j < 3; j++) {
        const o = (d * 3 + j) * 3;
        const b = this.bones[digitBone(d, j)];
        _qz.setFromEuler(_e.set(P[o], P[o + 1] * s, P[o + 2] * s, 'YXZ'));
        b.quaternion.copy(this.restQ[digitBone(d, j)]).multiply(_qz);
      }
    }
  }
}

export class FPArms {
  constructor({ look = {} } = {}) {
    const base = buildArmGeometry();
    const geos = { sleeve: base.sleeve, glove: base.glove, sleeveL: mirrorGeometry(base.sleeve), gloveL: mirrorGeometry(base.glove) };
    this.materials = armMaterials(look);
    this.root = new THREE.Group();
    this.root.name = 'fpArms';
    this.right = new Arm(1, geos, this.materials);
    this.left = new Arm(-1, geos, this.materials);
    this.arms = [this.right, this.left];
    for (const a of this.arms) this.root.add(a.root);
    this.triangles = (base.sleeve.index.count + base.glove.index.count) / 3 * 2;
  }

  arm(side) {
    return side > 0 ? this.right : this.left;
  }

  /** wrist position + hand rotation (in the arms' parent space) from a hand frame matrix */
  setTarget(side, m) {
    const a = this.arm(side);
    m.decompose(a.wrist, a.handQ, _t);
  }

  update(dt) {
    for (const a of this.arms) {
      a.solve(dt);
      a.applyPose();
    }
  }

  setVisible(v) {
    this.root.visible = !!v;
  }

  dispose() {
    for (const a of this.arms) for (const m of a.meshes) m.geometry.dispose();
  }
}

export { DIGITS as HAND_DIGITS, digitFK as _digitFK };
// unused helpers kept for the viewer's debugging
export const _debug = { tipPoint, padPoint, digitSamples, mergeGeometries };
