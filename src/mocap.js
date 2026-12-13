// Motion capture for the procedural humans: reads the Idle / Walk / Run clips of the three.js example
// soldier (/models/Soldier.glb, mixamo rig) and turns them into rig-independent gait curves that
// humananim.js samples by phase. Nothing is played back bone by bone: the clips provide timing and
// shape (pelvis path and rotation, spine counter-rotation, foot paths, foot roll, knee direction,
// contact windows) and the animator rebuilds the legs with IK on our own proportions, which is what
// lets the feet lock to the floor at any speed, direction and body size.
//
// Units: positions are divided by the source leg length (hip joint to ankle), so the animator scales
// them by its own leg length. Frame: our character space (+X left, +Y up, +Z forward).
//
// The GLB is parsed directly (only the node hierarchy and animation channels are read, the mesh and
// textures are ignored), so loading costs a fetch and a few milliseconds.
import * as THREE from 'three';

const V3 = THREE.Vector3, Q = THREE.Quaternion;

let promise = null;
/** Parsed gait data, or null until loadMocap() has resolved (or if loading failed). */
export let MOCAP = null;

/** Load and analyse the soldier clips once. Safe to call any number of times; never rejects. */
export function loadMocap(url = '/models/Soldier.glb') {
  if (!promise) {
    promise = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${url}: ${res.status}`);
        MOCAP = buildMocap(await res.arrayBuffer());
      } catch (e) {
        console.warn('mocap: falling back to procedural gait:', e);
        MOCAP = null;
      }
      return MOCAP;
    })();
  }
  return promise;
}

// ---- GLB -----------------------------------------------------------------------------------------
function parseGLB(ab) {
  const dv = new DataView(ab);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB');
  let off = 12, json = null, bin = null;
  while (off < ab.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    const body = new Uint8Array(ab, off + 8, len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(body));
    else if (type === 0x004e4942) bin = body;
    off += 8 + len;
  }
  const accessor = (i) => {
    const a = json.accessors[i], bv = json.bufferViews[a.bufferView];
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
    if (a.componentType !== 5126) throw new Error('mocap: unsupported accessor type');
    const stride = bv.byteStride || n * 4;
    const base = bin.byteOffset + (bv.byteOffset || 0) + (a.byteOffset || 0);
    const out = new Float32Array(a.count * n);
    const d = new DataView(bin.buffer);
    for (let k = 0; k < a.count; k++) for (let j = 0; j < n; j++) out[k * n + j] = d.getFloat32(base + k * stride + j * 4, true);
    return out;
  };
  return { json, accessor };
}

// ---- source skeleton evaluation ------------------------------------------------------------------
class Source {
  constructor(ab) {
    const { json, accessor } = parseGLB(ab);
    this.nodes = json.nodes;
    const N = this.nodes.length;
    this.parent = new Int32Array(N).fill(-1);
    this.nodes.forEach((n, i) => (n.children || []).forEach((c) => (this.parent[c] = i)));
    // topological order (parents first)
    this.order = [];
    const visit = (i) => { this.order.push(i); for (const c of this.nodes[i].children || []) visit(c); };
    for (let i = 0; i < N; i++) if (this.parent[i] < 0) visit(i);
    this.byName = new Map();
    this.nodes.forEach((n, i) => this.byName.set((n.name || '').replace(/^mixamorig:?/, ''), i));
    this.clips = new Map();
    for (const an of json.animations || []) {
      const ch = [];
      let dur = 0;
      for (const c of an.channels) {
        const s = an.samplers[c.sampler];
        const times = accessor(s.input), vals = accessor(s.output);
        dur = Math.max(dur, times[times.length - 1]);
        ch.push({ node: c.target.node, path: c.target.path, times, vals, n: c.target.path === 'rotation' ? 4 : 3 });
      }
      this.clips.set(an.name, { ch, dur });
    }
    this.W = Array.from({ length: N }, () => new THREE.Matrix4());
    this._t = new V3(); this._r = new Q(); this._s = new V3();
  }
  // world matrices of every node at time t of a clip
  pose(name, t) {
    const clip = this.clips.get(name);
    const N = this.nodes.length;
    const T = (this._T ||= Array.from({ length: N }, () => new V3()));
    const R = (this._R ||= Array.from({ length: N }, () => new Q()));
    const S = (this._S ||= Array.from({ length: N }, () => new V3()));
    for (let i = 0; i < N; i++) {
      const n = this.nodes[i];
      T[i].fromArray(n.translation || [0, 0, 0]); R[i].fromArray(n.rotation || [0, 0, 0, 1]); S[i].fromArray(n.scale || [1, 1, 1]);
    }
    for (const c of clip.ch) {
      const ts = c.times;
      let k = 0;
      if (t <= ts[0]) k = 0;
      else if (t >= ts[ts.length - 1]) k = ts.length - 1;
      else { let lo = 0, hi = ts.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ts[m] <= t) lo = m; else hi = m; } k = lo; }
      const k2 = Math.min(ts.length - 1, k + 1);
      const u = k2 === k ? 0 : (t - ts[k]) / (ts[k2] - ts[k]);
      if (c.path === 'rotation') {
        const qa = this._r.fromArray(c.vals, k * 4), qb = new Q().fromArray(c.vals, k2 * 4);
        R[c.node].copy(qa).slerp(qb, Math.max(0, Math.min(1, u)));
      } else {
        const tgt = c.path === 'translation' ? T[c.node] : S[c.node];
        for (let j = 0; j < 3; j++) tgt.setComponent(j, c.vals[k * 3 + j] + (c.vals[k2 * 3 + j] - c.vals[k * 3 + j]) * u);
      }
    }
    for (const i of this.order) {
      this.W[i].compose(T[i], R[i], S[i]);
      if (this.parent[i] >= 0) this.W[i].premultiply(this.W[this.parent[i]]);
    }
    return this.W;
  }
}

// source world (soldier faces -Z, its left is -X) -> our character space: half a turn about Y
const C = new Q().setFromAxisAngle(new V3(0, 1, 0), Math.PI);
const Cinv = C.clone().invert();
const toOurs = (v) => v.set(-v.x, v.y, -v.z);
const _tmp = new V3();

const SPINE = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head'];

/**
 * Layout of one sample (Float32 frame): HIP xyz offset (leg units; y = drop of the hip joints),
 * HIPE pelvis Euler YXZ (x pitch, y yaw, z roll) in character space, SPINE local Euler of Spine,
 * Spine1, Spine2, Neck, Head, then per foot (Left, Right; FS floats each): ankle xyz (leg units, y
 * relative to the standing ankle height, z as a fraction of the stride in the cycles), foot rotation
 * quaternion xyzw (character space), toe bend, knee direction xyz, sole clearance, contact (0/1).
 */
export const F = { HIP: 0, HIPE: 3, SPINE: 6, FOOT: 21, FS: 13, ANK: 0, FQ: 3, TOE: 7, POLE: 8, CLEAR: 11, CONTACT: 12 };
export const NF = 47;
const LEGS = ['UpLeg', 'Leg', 'Foot', 'ToeBase', 'Toe_End'];

// per-sample channels stored for every clip (Float32Array each, K samples)
function buildMocap(ab) {
  const src = new Source(ab);
  const id = (name) => { const i = src.byName.get(name); if (i === undefined) throw new Error('mocap: missing bone ' + name); return i; };
  const pos = (W, name, out = new V3()) => toOurs(out.setFromMatrixPosition(W[id(name)]));
  const rot = (W, name, out = new Q()) => { W[id(name)].decompose(src._t, out, src._s); return out; };

  // T-pose reference
  const tpName = src.clips.has('TPose') ? 'TPose' : null;
  if (!tpName) throw new Error('mocap: no TPose clip');
  const W0 = src.pose(tpName, 0);
  const tposeInv = new Map();
  for (const n of [...SPINE, ...['Left', 'Right'].flatMap((S) => LEGS.map((b) => S + b))]) tposeInv.set(n, rot(W0, n).invert());
  const tp = (n) => pos(W0, n);
  const legLen = (S) => tp(S + 'UpLeg').distanceTo(tp(S + 'Leg')) + tp(S + 'Leg').distanceTo(tp(S + 'Foot'));
  const LEG = (legLen('Left') + legLen('Right')) / 2;
  const ankleT = { Left: tp('LeftFoot').y, Right: tp('RightFoot').y };
  const upLegT = (tp('LeftUpLeg').y + tp('RightUpLeg').y) / 2;
  // foot geometry of the source in its own foot frame: heel, ball and toe tip relative to the ankle
  const footPts = {};
  for (const S of ['Left', 'Right']) {
    const a = tp(S + 'Foot'), b = tp(S + 'ToeBase'), e = tp(S + 'Toe_End');
    footPts[S] = { ball: b.clone().sub(a).setY(-a.y), tip: e.clone().sub(a).setY(-a.y), heel: new V3(0, -a.y, -0.055) };
    // toe-out of the source feet in the T-pose (ours point straight ahead)
    footPts[S].toeOut = Math.atan2(b.x - a.x, b.z - a.z);
  }

  // retargeted world rotation (our frame) of a source bone: delta from its T-pose, conjugated by C
  const _d = new Q();
  const worldDelta = (W, name, out) => {
    rot(W, name, _d).multiply(tposeInv.get(name));
    return out.copy(C).multiply(_d).multiply(Cinv);
  };

  const clips = {};
  for (const name of ['Idle', 'Walk', 'Run']) {
    if (!src.clips.has(name)) continue;
    const dur = src.clips.get(name).dur;
    const cyclic = name !== 'Idle';
    const K = cyclic ? 64 : 96;
    // raw dense sampling (one extra sample to measure velocities across the loop)
    const raw = [];
    for (let k = 0; k < K; k++) {
      const t = (k / K) * dur;
      const W = src.pose(name, t);
      const s = { hips: pos(W, 'Hips'), q: {}, feet: {} };
      for (const n of SPINE) s.q[n] = worldDelta(W, n, new Q());
      for (const S of ['Left', 'Right']) {
        const f = {
          up: pos(W, S + 'UpLeg'), knee: pos(W, S + 'Leg'), ankle: pos(W, S + 'Foot'),
          q: worldDelta(W, S + 'Foot', new Q()), toeQ: worldDelta(W, S + 'ToeBase', new Q()),
        };
        // the source sole: lowest of heel, ball and toe tip, rotated with the foot
        const fp = footPts[S];
        let lo = Infinity;
        for (const p of [fp.heel, fp.ball]) lo = Math.min(lo, f.ankle.y + _tmp.copy(p).applyQuaternion(f.q).y);
        f.clear = lo;
        s.feet[S] = f;
      }
      raw.push(s);
    }
    // root: the mean of the pelvis over the clip (the clips are in place)
    const root = new V3();
    for (const s of raw) root.add(s.hips);
    root.multiplyScalar(1 / K).setY(0);
    // speed of the in-place treadmill: how fast a planted foot slides back
    let speed = 0;
    const contact = { Left: new Uint8Array(K), Right: new Uint8Array(K) };
    if (cyclic) {
      // contact: sole near the floor
      for (const S of ['Left', 'Right']) {
        const c = contact[S];
        for (let k = 0; k < K; k++) c[k] = raw[k].feet[S].clear < 0.008 ? 1 : 0;
        // remove flicker: fill short gaps, drop short islands (cyclic)
        for (const v of [0, 1]) {
          for (let k = 0; k < K; k++) {
            if (c[k] !== v || c[(k - 1 + K) % K] === v) continue;
            let len = 0;
            while (len < K && c[(k + len) % K] === v) len++;
            if (len < 3) for (let j = 0; j < len; j++) c[(k + j) % K] = 1 - v;
          }
        }
      }
      // treadmill speed from the ankle while the foot is flat on the floor
      let sum = 0, n = 0;
      for (const S of ['Left', 'Right']) {
        for (let k = 0; k < K; k++) {
          const k2 = (k + 1) % K, f = raw[k].feet[S], f2 = raw[k2].feet[S];
          if (f.clear < 0.003 && f2.clear < 0.003 && Math.abs(f.ankle.y - ankleT[S]) < 0.01 && Math.abs(f2.ankle.y - ankleT[S]) < 0.01) {
            sum += -(f2.ankle.z - f.ankle.z) / (dur / K); n++;
          }
        }
      }
      speed = sum / Math.max(1, n);
    }
    // phase origin: the left foot's contact start (heel strike) so walk and run line up
    let shift = 0;
    if (cyclic) {
      for (let k = 0; k < K; k++) if (contact.Left[k] && !contact.Left[(k - 1 + K) % K]) { shift = k; break; }
    }
    const at = (k) => raw[(k + shift) % K];
    const stride = (speed * dur) / LEG;
    const ch = { K, dur, cyclic, speed: speed / LEG, stride, data: new Float32Array(K * NF) };
    const _p = new V3(), _a = new V3(), _b = new V3(), _q = new Q(), _qi = new Q(), _e = new THREE.Euler();
    const putE = (d, o, q) => { _e.setFromQuaternion(q, 'YXZ'); d[o] = _e.x; d[o + 1] = _e.y; d[o + 2] = _e.z; };
    for (let k = 0; k < K; k++) {
      const s = at(k), d = ch.data, o0 = k * NF;
      // pelvis: horizontal offset from the root and drop of the hip joints, normalised
      const upY = (s.feet.Left.up.y + s.feet.Right.up.y) / 2;
      d[o0 + F.HIP] = (s.hips.x - root.x) / LEG;
      d[o0 + F.HIP + 1] = (upY - upLegT) / LEG;
      d[o0 + F.HIP + 2] = (s.hips.z - root.z) / LEG;
      putE(d, o0 + F.HIPE, s.q.Hips);
      // spine: local rotations in our rig (parent world inverse * world)
      for (let i = 1; i < SPINE.length; i++) {
        _q.copy(s.q[SPINE[i - 1]]).invert().multiply(s.q[SPINE[i]]);
        putE(d, o0 + F.SPINE + (i - 1) * 3, _q);
      }
      ['Left', 'Right'].forEach((S, si) => {
        const f = s.feet[S], o = o0 + F.FOOT + si * F.FS;
        d[o] = (f.ankle.x - root.x) / LEG;
        d[o + 1] = (f.ankle.y - ankleT[S]) / LEG;
        d[o + 2] = (f.ankle.z - root.z) / LEG / (cyclic ? stride : 1);
        // our foot = retargeted delta, turned by the source's own toe-out
        _qi.copy(f.q).multiply(_q.setFromAxisAngle(_p.set(0, 1, 0), footPts[S].toeOut));
        if (k > 0) { // keep the quaternion on the same hemisphere as the previous sample
          const pq = o - NF + 3;
          if (d[pq] * _qi.x + d[pq + 1] * _qi.y + d[pq + 2] * _qi.z + d[pq + 3] * _qi.w < 0) _qi.set(-_qi.x, -_qi.y, -_qi.z, -_qi.w);
        }
        d[o + 3] = _qi.x; d[o + 4] = _qi.y; d[o + 5] = _qi.z; d[o + 6] = _qi.w;
        // toe bend: pitch of the toe relative to the foot (negative = toes bent up)
        _q.copy(f.q).invert().multiply(f.toeQ);
        let a = 2 * Math.atan2(_q.x, _q.w);
        if (a > Math.PI) a -= 2 * Math.PI; if (a < -Math.PI) a += 2 * Math.PI;
        d[o + 7] = a;
        // knee direction: knee relative to the hip-ankle line
        _a.subVectors(f.ankle, f.up).normalize();
        _b.subVectors(f.knee, f.up);
        _b.addScaledVector(_a, -_b.dot(_a)).normalize();
        d[o + 8] = _b.x; d[o + 9] = _b.y; d[o + 10] = _b.z;
        d[o + 11] = Math.max(0, f.clear) / LEG;
        d[o + 12] = cyclic ? contact[S][(k + shift) % K] : 1;
      });
    }
    // contact windows [start, end) as phase fractions, and the duty factor
    if (cyclic) {
      ch.window = [];
      for (let si = 0; si < 2; si++) {
        const c = (k) => ch.data[((k + K) % K) * NF + F.FOOT + si * F.FS + 12];
        let st = 0, en = 0;
        for (let k = 0; k < K; k++) {
          if (c(k) && !c(k - 1)) st = k;
          if (!c(k) && c(k - 1)) en = k;
        }
        ch.window.push([st / K, en / K]);
      }
      const du = (w) => ((w[1] - w[0]) % 1 + 1) % 1;
      ch.duty = (du(ch.window[0]) + du(ch.window[1])) / 2;
    }
    // mean frame (the idle is used as small motion around its average)
    ch.mean = new Float32Array(NF);
    for (let k = 0; k < K; k++) for (let j = 0; j < NF; j++) ch.mean[j] += ch.data[k * NF + j] / K;
    clips[name] = ch;
  }
  return { clips, leg: LEG };
}

export const _test = { buildMocap };
