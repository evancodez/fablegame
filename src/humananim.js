// Full-body animation for the generated humans: motion-captured locomotion under a procedural upper
// body.
//
// Legs: the soldier's Idle / Walk / Run mocap (mocap.js) is sampled by a gait phase, walk and run
// blended in sync, the cycle rate matched to the real ground speed. The clips give the pelvis path
// and rotation, the foot paths, foot roll (heel strike -> flat -> heel off -> toe off), knee
// direction, spine counter-rotation and the contact windows; the legs are rebuilt with two-bone IK on
// our own proportions, so a planted foot is locked to the floor at any speed, direction or scale.
// Strafing and backpedalling turn the lower body toward the travel direction (backwards = the clip
// played in reverse), stops let the swinging foot finish its step, turning on the spot steps the
// feet round while the hips follow, crouching lowers the pelvis and re-solves the legs over shorter,
// lower strides.
//
// Upper body: the spine carries the aim (cancelling the pelvis motion so the sights stay steady),
// the weapon rides on springs (lag, recoil) and both hands are IK'd onto it; reloads, pump, lean,
// flinch, stagger, hurt, limp, breathing, face.
//
// Conventions: model space is the character's own frame (+X left, +Y up, +Z forward, metres at
// scale 1). World = pos + Ry(yaw) * model * scale. Positive rotX pitches forward / toes down.
import * as THREE from 'three';
import { RIG } from './humanrig.js';
import { MOCAP, F, NF } from './mocap.js';

/** Load the motion capture once (idempotent, never rejects). Animators work before it resolves. */
export { loadMocap } from './mocap.js';

const V3 = THREE.Vector3, Q = THREE.Quaternion;
const DEG = Math.PI / 180;
const sat = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => { t = sat(t); return t * t * (3 - 2 * t); };
const ramp = (t, a, b) => smooth((t - a) / (b - a));
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const frac = (x) => x - Math.floor(x);
const wrapPi = (a) => { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; };
const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));

const _e = new THREE.Euler(), _m = new THREE.Matrix4();
const _bx = new V3(), _by = new V3(), _bz = new V3();
const _v1 = new V3(), _v2 = new V3(), _v3 = new V3(), _v4 = new V3(), _v5 = new V3(), _v6 = new V3();
const _q1 = new Q(), _q2 = new Q(), _q3 = new Q(), _q4 = new Q();
const X = new V3(1, 0, 0), Y = new V3(0, 1, 0), Z = new V3(0, 0, 1);

// q = Ry * Rx * Rz
const qYXZ = (out, x, y, z) => out.setFromEuler(_e.set(x, y, z, 'YXZ'));

// orthonormal frame with x along `dir` and y toward `pole`
function basisQuat(out, dir, pole) {
  _bx.copy(dir).normalize();
  _by.copy(pole).addScaledVector(_bx, -pole.dot(_bx));
  if (_by.lengthSq() < 1e-9) _by.set(_bx.y, _bx.z, _bx.x).addScaledVector(_bx, -(_bx.x * _bx.y + _bx.y * _bx.z + _bx.z * _bx.x));
  _by.normalize();
  _bz.crossVectors(_bx, _by);
  _m.makeBasis(_bx, _by, _bz);
  return out.setFromRotationMatrix(_m);
}

// implicit spring (stable at any step)
class Spring {
  constructor(x = 0) { this.x = x; this.v = 0; }
  step(target, dt, omega, zeta) {
    const f = 1 + 2 * dt * zeta * omega, oo = omega * omega, hoo = dt * oo, hhoo = dt * hoo;
    const inv = 1 / (f + hhoo);
    const x = (f * this.x + dt * this.v + hhoo * target) * inv;
    this.v = (this.v + hoo * (target - this.x)) * inv;
    this.x = x;
    return x;
  }
}

// ---- mocap sampling ------------------------------------------------------------------------------
// sample a clip at phase ph (0..1, looping) into out (NF floats); foot quaternions are blended on the
// short arc and normalised
function sampleClip(clip, ph, out) {
  const K = clip.K;
  const x = frac(ph) * K;
  const i0 = Math.floor(x) % K, i1 = (i0 + 1) % K, t = x - Math.floor(x);
  const d = clip.data, a = i0 * NF, b = i1 * NF;
  for (let j = 0; j < NF; j++) out[j] = d[a + j] + (d[b + j] - d[a + j]) * t;
  for (let s = 0; s < 2; s++) {
    const o = F.FOOT + s * F.FS + F.FQ;
    const dot = d[a + o] * d[b + o] + d[a + o + 1] * d[b + o + 1] + d[a + o + 2] * d[b + o + 2] + d[a + o + 3] * d[b + o + 3];
    if (dot < 0) for (let j = 0; j < 4; j++) out[o + j] = d[a + o + j] - (d[b + o + j] + d[a + o + j]) * t;
    normQ(out, o);
  }
  return out;
}
function normQ(arr, o) {
  const l = Math.hypot(arr[o], arr[o + 1], arr[o + 2], arr[o + 3]) || 1;
  for (let j = 0; j < 4; j++) arr[o + j] /= l;
}
// out = lerp(a, b, t) channel-wise, foot quaternions on the short arc
function blendFrames(a, b, t, out) {
  for (let j = 0; j < NF; j++) out[j] = a[j] + (b[j] - a[j]) * t;
  for (let s = 0; s < 2; s++) {
    const o = F.FOOT + s * F.FS + F.FQ;
    const dot = a[o] * b[o] + a[o + 1] * b[o + 1] + a[o + 2] * b[o + 2] + a[o + 3] * b[o + 3];
    if (dot < 0) for (let j = 0; j < 4; j++) out[o + j] = a[o + j] - (b[o + j] + a[o + j]) * t;
    normQ(out, o);
  }
  return out;
}
const _ga = new Float32Array(NF), _gb = new Float32Array(NF);
// blended contact window of foot i: [start, end) with end > start
function windowOf(W, R, i, wr, out) {
  const w0 = W.window[i], r0 = R.window[i];
  const we = w0[1] <= w0[0] ? w0[1] + 1 : w0[1], re = r0[1] <= r0[0] ? r0[1] + 1 : r0[1];
  out[0] = lerp(w0[0], r0[0], wr); out[1] = lerp(we, re, wr);
  return out;
}
const inWindow = (w, p) => frac(p - w[0]) < w[1] - w[0];

/** Per-weapon handling data. Anchors are in the weapon frame: origin at the firing-hand grip, +Z toward the muzzle. */
export const HOLD = {
  rifle: {
    long: true, gripL: new V3(0, 0.005, 0.27), magwell: new V3(0, -0.05, 0.1),
    recoil: { back: 0.03, rise: 0.04, shove: 0.02, twist: 0.02 },
  },
  shotgun: {
    long: true, gripL: new V3(0, 0.005, 0.31), magwell: new V3(0, -0.01, 0.13), shells: true,
    recoil: { back: 0.075, rise: 0.13, shove: 0.055, twist: 0.04 },
  },
  pistol: {
    long: false, gripL: new V3(0.012, -0.012, 0.004), magwell: new V3(0, -0.11, -0.03),
    recoil: { back: 0.022, rise: 0.22, shove: 0.008, twist: 0.05 },
  },
};

// orientation of the hand bones in the weapon frame
const HAND_R = new Q().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new V3(0, 0, -1), new V3(-1, 0, 0), new V3(0, 1, 0)));
const GRIP_R = new Q().setFromAxisAngle(X, 0.42).multiply(HAND_R); // pistol-grip rake
const GRIP_L_LONG = new Q().setFromAxisAngle(Y, 0.95).multiply(new Q().setFromAxisAngle(Z, Math.PI)).multiply(new Q().setFromAxisAngle(X, -0.25));
const GRIP_L_PISTOL = new Q().setFromAxisAngle(X, -0.75).multiply(new Q().setFromAxisAngle(Z, -Math.PI / 2 - 0.2));
const GRIP_L_MAG = new Q().setFromAxisAngle(X, -0.2).multiply(new Q().setFromAxisAngle(Z, -Math.PI / 2));
// wrist position relative to what the hand is holding (weapon frame)
const WRIST_R = new V3(-0.022, 0.03, -0.078);
const WRIST_L_LONG = new V3(0.028, -0.004, -0.05);
const WRIST_L_PISTOL = new V3(0.04, 0.02, -0.062);

// finger poses: [knuckle, middle joint, tip] curls, and the thumb as [opposition, joint, tip, splay]
const FINGERS = {
  longCurl: [0.95, 1.1, 0.7], longThumb: [1.15, 0.7, 0.55, 0.1],
  pistolCurl: [1.05, 1.2, 0.7], pistolThumb: [0.6, 0.3, 0.25, -0.2],
};
export const GRIP_TUNING = { GRIP_R, GRIP_L_LONG, GRIP_L_PISTOL, GRIP_L_MAG, WRIST_R, WRIST_L_LONG, WRIST_L_PISTOL, FINGERS };

const HEEL_FWD = 0.07; // heel behind the ankle (no joint for it)
const _cp1 = new V3(), _cp2 = new V3(), _cp3 = new V3(), _cq1 = new Q(), _cq2 = new Q();
// free-hand orientations (model space, relative to the chest / head): hanging at the side, palm over the
// eyes, palm forward with the fingers up (throwing)
const Q_HANG = new Q().setFromAxisAngle(Z, -Math.PI / 2).premultiply(new Q().setFromAxisAngle(X, -0.12));
const Q_EYES = new Q().setFromAxisAngle(X, Math.PI / 2).multiply(new Q().setFromAxisAngle(Y, Math.PI));
const Q_PALMF = new Q().setFromAxisAngle(Y, -Math.PI / 2).multiply(new Q().setFromAxisAngle(Z, Math.PI / 2));

export class HumanAnimator {
  /**
   * @param character Character from human.js
   * @param opts { weapon: 'rifle' | 'shotgun' | 'pistol' }
   */
  constructor(character, opts = {}) {
    this.c = character;
    this.scale = character.root.scale.x;
    const N = (name) => ({ bone: character.bones.get(name), off: RIG.local[RIG.index.get(name)], q: new Q(), p: new V3() });
    const n = (this.n = {});
    for (const name of ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'Jaw']) n[name] = N(name);
    for (const S of ['Left', 'Right']) {
      for (const b of ['Shoulder', 'Arm', 'ForeArm', 'ForeArmRoll', 'Hand', 'UpLeg', 'Leg', 'Foot', 'ToeBase', 'Eye', 'Lid', 'Brow']) n[S + b] = N(S + b);
    }
    this.fingers = { Left: {}, Right: {} };
    for (const S of ['Left', 'Right']) {
      for (const f of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) {
        this.fingers[S][f] = [1, 2, 3].map((i) => character.bones.get(`${S}Hand${f}${i}`));
      }
    }
    // limb rest frames
    const restQ = (dir, pole) => basisQuat(new Q(), dir, pole).invert();
    this.rest = {
      armL: restQ(new V3(1, 0, 0), new V3(0, 0, -1)), armR: restQ(new V3(-1, 0, 0), new V3(0, 0, -1)),
    };
    this.limb = {};
    for (const S of ['Left', 'Right']) {
      const up = n[S + 'Leg'].off, lo = n[S + 'Foot'].off;
      this.limb[S + 'Leg'] = { l1: up.length(), l2: lo.length(), r1: restQ(up, Z), r2: restQ(lo, Z) };
      const a = n[S + 'ForeArm'].off, f = n[S + 'Hand'].off;
      this.limb[S + 'Arm'] = { l1: a.length(), l2: f.length(), r1: this.rest['arm' + S[0]], r2: this.rest['arm' + S[0]] };
    }
    // proportions read from the rig (the look agent may change them)
    const tp = (b) => RIG.tpos.get(b);
    this.legLen = (this.limb.LeftLeg.l1 + this.limb.LeftLeg.l2 + this.limb.RightLeg.l1 + this.limb.RightLeg.l2) / 2;
    this.hipsT = tp('Hips').y;
    this.hipW = Math.abs(tp('LeftUpLeg').x);
    this.ankleH = tp('LeftFoot').y;
    this.ballBack = Math.max(0.08, tp('LeftToeBase').z - tp('LeftFoot').z);
    this.footLen = this.ballBack + HEEL_FWD;
    // height of the toe joint above the sole: a foot rolling onto its ball pivots about this joint
    this.toeJ = clamp(tp('LeftToeBase').y, 0, this.ankleH * 0.6);
    this.toeLen = Math.max(0.03, tp('LeftToe_End').z - tp('LeftToeBase').z);
    this.eyeOff = tp('LeftEye').clone().sub(tp('Head'));
    this.browRest = { Left: n.LeftBrow.off.clone(), Right: n.RightBrow.off.clone() };

    // ---- inputs (set by whoever drives the character) ----
    this.pos = new V3();          // world position of the feet centre
    this.yaw = 0;                 // body facing (0 = +Z)
    this.vel = new V3();          // world velocity
    this.aimYaw = 0;              // world yaw of the aim
    this.aimPitch = 0;            // radians, up positive
    this.crouch = 0;              // 0 stand .. 1 crouched
    this.lean = 0;                // -1 right .. +1 left (peeking)
    this.ready = 1;               // 0 weapon low .. 1 on target
    this.lookAt = null;           // optional world point for the eyes
    this.expression = { anger: 0.3, pain: 0, shout: 0 };
    this.alive = true;
    this.hurt = 0;                // 0..1 hunched over a wound
    this.limp = 0;                // +1 left leg wounded, -1 right leg, 0 none
    this.onStep = null;           // (side, worldPos, speed) when a foot lands
    this.onReloadEvent = null;    // ('magOut' | 'magIn' | 'shell')
    // -- added inputs (all optional; the defaults reproduce the old behaviour) --
    this.groundAt = null;         // (x, z, y) => floor height under (x, z) for feet near height y (stairs); null = flat at pos.y
    this.obstruct = 0;            // 0..1 the muzzle would be inside a wall: pull the weapon in, muzzle up
    this.posture = null;          // null | 'relaxed' | 'ready' | 'aim' (alert tier; see _postureReady)
    this.ads = 1;                 // 0 hip (butt in the shoulder, head upright) .. 1 cheek weld on the sights
    this.air = false;             // airborne (jumping / falling): legs tuck, landing compresses
    this.holster = 0;             // 0 weapon in hand .. 1 put away (weapon switch: swap the model at 1)
    this.readyRate = 8;           // how fast the weapon comes up / goes down (1/s)
    this.onAction = null;         // (name, event) events: 'throw' -> 'grab' | 'release' | 'end', 'melee' -> 'hit' | 'end'
    this.throwHold = false;       // true while the throwing hand holds the grenade (show a model in LeftHand)

    // ---- state ----
    this.kind = 'rifle';
    this.hold = HOLD.rifle;
    this.s = { crouch: 0, lean: 0, ready: 1, move: 0, run: 0, hurt: 0 };
    this.time = Math.random() * 10;
    this.idleT = Math.random() * 10;
    // gait
    this.phase = 0;
    this.moving = false;
    this.back = false;
    this.legOff = new Spring(0);   // lower-body yaw relative to the body
    this.T = 1;                    // current cycle duration
    this.L = 0;                    // current stride length (one cycle, model metres)
    this.duty = 0.6;
    this.G = new Float32Array(NF); // blended gait frame
    this.I = new Float32Array(NF); // idle micro-motion frame
    this.hasGait = false;
    this.feet = [1, -1].map((side) => ({
      side, S: side > 0 ? 'Left' : 'Right', i: side > 0 ? 0 : 1,
      planted: true, ball: new V3(), yaw: 0, pitch: 0, toe: 0, init: false,
      mode: 'gait', u: 0, dur: 0.3, liftPh: 0, stanceT: 1,
      liftErr: new V3(), liftYawErr: 0, from: new V3(), fromYaw: 0, fromPitch: 0, lift: 0,
      ankle: new V3(), q: new Q(), off: new V3(), last: new V3(), win: [0, 0.5],
      clipAnkle: new V3(), clipQ: new Q(), clipYaw: 0, pole: new V3(0, 0, 1), liftQ: new Q(), liftToe: 0,
    }));
    this.drop = new Spring(0);
    this.buckle = new Spring(0);
    this._limp = 0;
    this.accel = new V3();
    this.velM = new V3();
    this.velPrev = new V3();
    this.leanX = new Spring(0); this.leanZ = new Spring(0);
    this.flinch = [new Spring(0), new Spring(0), new Spring(0)];
    this.rec = { z: new Spring(0), p: new Spring(0), y: new Spring(0), body: new Spring(0) };
    this.wPos = new V3(); this.wQuat = new Q(); this.wInit = false;
    this.wActPos = new V3(); this.wActQuat = new Q();
    this.reloadT = 0; this.reloadDur = 0; this.reloadShells = 0; this._reloadMark = 0;
    this.pumpT = 1; this.pumpDur = 0.42; this.pumpAmount = 0;
    this.trigger = 0;
    this.blinkT = 1 + Math.random() * 3; this.blink = 0; this.blinkDir = 0;
    this.eyeJit = new V3(); this.eyeJitT = 0;
    this.breath = Math.random() * 6; this.exert = 0;
    this.sway = Math.random() * 100;
    this.headWorld = new V3();
    // added state
    this.st2 = { obs: 0, relax: 0, ads: 1, stun: 0, hol: 0, free: 0, scan: 0 };
    this.stunT = 0; this.stunDur = 0;
    this.startleT = 9; this.startleP = new V3();
    this.act = null;              // { name, t, dur, ev }
    this.wasAir = false; this.airVy = 0; this.airT = 0;
    this.homeOff = new V3();      // model-space offset of the standing feet (stumbling)
    this.scanT = 0; this.scanA = 0; this.scanS = new Spring(0);
    this.fidgetT = 4 + Math.random() * 6; this.fidget = 0; this.fidgetK = 0; this.fidgetS = 0;
    this.gOff = 0;                // pelvis offset from the floor under the feet (stairs)
    this._sprint = 0; this._kick = 1;

    // the weapon model goes under this mount (weapon frame: grip at the origin, +Z to the muzzle)
    this.mount = new THREE.Group();
    this.mount.name = 'weaponMount';
    this.mount.quaternion.copy(GRIP_R).invert();
    this.mount.position.copy(WRIST_R).negate().applyQuaternion(this.mount.quaternion);
    n.RightHand.bone.add(this.mount);
    this.setWeapon(opts.weapon || 'rifle');
  }

  setWeapon(kind, anchors = null) {
    this.kind = kind;
    this.hold = { ...HOLD[kind], ...(anchors || {}) };
    this.wInit = false;
  }

  /** Recoil impulse; strength 1 = one round of the current weapon. */
  fire(strength = 1) {
    const r = this.hold.recoil, k = 26;
    this.rec.z.v += r.back * k * strength;
    this.rec.p.v += r.rise * k * strength * (0.85 + Math.random() * 0.3);
    this.rec.y.v += r.twist * k * strength * (Math.random() - 0.5) * 2;
    this.rec.body.v += r.shove * 30 * strength;
    this.trigger = 1;
  }

  /** Magazine change (or `shells` loaded one by one for the shotgun) over `dur` seconds. */
  startReload(dur, shells = 0) {
    this.reloadT = 0; this.reloadDur = dur; this.reloadShells = shells; this._reloadMark = 0;
  }
  cancelReload() { this.reloadDur = 0; }
  get reloading() { return this.reloadDur > 0; }

  pump(dur = 0.42) { this.pumpT = 0; this.pumpDur = dur; }

  /** Bullet or blast impact while standing: dirWorld = travel direction of the hit. */
  hit(dirWorld, strength = 1) {
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const dx = cy * dirWorld.x - sy * dirWorld.z, dz = sy * dirWorld.x + cy * dirWorld.z;
    this.flinch[0].v += dz * 5.5 * strength;
    this.flinch[2].v += -dx * 5.5 * strength;
    this.flinch[1].v += (Math.random() - 0.5) * 6 * strength - dx * 2.5 * strength;
    this.expression.pain = Math.min(1, this.expression.pain + 0.8 * strength);
    this.blinkDir = 1;
  }

  /** A knee giving way: the pelvis dips and recovers. v ~ 1 (light) .. 2.5 (nearly down). */
  stagger(v = 1.5) { v = +v; if (Number.isFinite(v)) this.buckle.v -= v; }

  /**
   * Flashbang / blast: recoil, the free forearm comes up over the eyes, hunched stumbling, a slow
   * recovery. `dur` seconds (the caller's stun time). Calling again while stunned extends it.
   */
  stun(dur = 4) {
    dur = Math.max(0.5, +dur || 4);
    const fresh = this.stunDur <= 0 || this.stunT > this.stunDur * 0.6;
    if (fresh) {
      this.flinch[0].v -= 7; this.flinch[1].v += (Math.random() - 0.5) * 6;
      this.stagger(1.6);
      this.stunT = 0;
    }
    this.stunDur = Math.max(this.stunDur - this.stunT, dur) + this.stunT;
    this.expression.pain = 1;
  }
  get stunned() { return this.stunDur > 0; }

  /** Quick flinch toward a sudden sound / movement at world position p; the head snaps to it. */
  startle(p) {
    if (!p) return;
    this.startleP.copy(p);
    this.startleT = 0;
    const dx = p.x - this.pos.x, dz = p.z - this.pos.z;
    const rel = wrapPi(Math.atan2(dx, dz) - this.yaw);
    this.flinch[1].v += clamp(rel, -1.5, 1.5) * 3.5;
    this.flinch[0].v += 2.5;
    this.stagger(0.55);
    this.blinkDir = 1;
  }

  /**
   * One-shot full-body actions:
   *  'throw' (grenade, support hand, ~1.05 s): onAction('throw', 'grab' | 'release' | 'end')
   *  'melee' (butt stroke / pistol strike, ~0.75 s): onAction('melee', 'hit' | 'end')
   */
  play(name, opts = {}) {
    const dur = opts.dur ?? (name === 'throw' ? 1.05 : name === 'melee' ? 0.75 : 0.8);
    this.act = { name, t: 0, dur, ev: 0 };
    if (name === 'throw') this.throwHold = false;
  }
  get acting() { return this.act ? this.act.name : null; }

  _floor(x, z) { return this.groundAt ? this.groundAt(x, z, this.pos.y) : this.pos.y; }

  /** Put both feet under the body right now (after spawning or teleporting). */
  snapFeet() {
    this.legOff.x = 0; this.legOff.v = 0;
    this.moving = false;
    for (const f of this.feet) {
      this._home(f, _v1);
      f.ball.copy(_v1); f.yaw = this._homeYaw(f); f.planted = true; f.u = 0; f.init = true; f.pitch = 0; f.stanceT = 1;
      f.off.set(0, 0, 0);
      this._ankle(f, f.ankle);
      f.last.copy(f.ankle);
    }
    this.wInit = false;
  }

  // ---- feet --------------------------------------------------------------------------------------
  // model -> world (direction only, scaled)
  _dirW(out, x, z) {
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw), s = this.scale;
    return out.set((cy * x + sy * z) * s, 0, (-sy * x + cy * z) * s);
  }

  // world position where foot f stands when idle (ball of the foot)
  _home(f, out) {
    const st = this.s;
    const long = this.hold.long ? 1 : 0.35;
    const rdy = st.ready;
    // relaxed: feet under the hips; ready with a long gun: bladed, support-side foot forward
    const wide = this.hipW * 1.05 + 0.025 + 0.06 * st.crouch + 0.012 * rdy;
    const stagger = f.side * (0.075 * long * (0.35 + 0.65 * rdy) + 0.13 * st.crouch) - 0.05 * st.crouch;
    const turn = this._stepYaw ?? this.yaw;
    const cy = Math.cos(turn), sy = Math.sin(turn), s = this.scale;
    // down on one knee: the right knee on the floor, the left shin upright in front
    const kn = st.kneel || 0;
    const mx = f.side * lerp(wide, f.side > 0 ? 0.16 : 0.1, kn) + this.homeOff.x;
    const mz = lerp(this.ballBack - 0.02 + stagger, f.side > 0 ? 0.47 : -0.5, kn) + this.homeOff.z;
    out.set(this.pos.x + (cy * mx + sy * mz) * s, 0, this.pos.z + (-sy * mx + cy * mz) * s);
    out.y = this._floor(out.x, out.z);
    return out;
  }
  _homeYaw(f) {
    const st = this.s;
    const out = 0.1 + (f.side < 0 ? 0.32 * (this.hold.long ? 0.3 + 0.7 * st.ready : 0.3) : 0.02) + 0.2 * st.crouch;
    return (this._stepYaw ?? this.yaw) + f.side * out;
  }

  // ankle position for a planted foot (ball on the ground) pitched by `pitch`
  _ankle(f, out) {
    const s = this.scale, cy = Math.cos(f.yaw), sy = Math.sin(f.yaw);
    const p = f.pitch, c = Math.cos(p), sn = Math.sin(p);
    const AH = this.ankleH, BB = this.ballBack;
    let y, z;
    const TJ = this.toeJ || 0, dy = AH - TJ;
    if (p >= 0) { y = TJ + dy * c + BB * sn; z = dy * sn - BB * c; }
    else { y = AH * c - HEEL_FWD * sn; z = AH * sn + HEEL_FWD * c - this.footLen; }
    out.set(f.ball.x + sy * z * s, f.ball.y + y * s, f.ball.z + cy * z * s);
    return out;
  }
  // inverse of _ankle: ball position under a foot whose ankle is at `ank`
  _ballFrom(f, ank) {
    const s = this.scale, cy = Math.cos(f.yaw), sy = Math.sin(f.yaw);
    const p = f.pitch, c = Math.cos(p), sn = Math.sin(p);
    const z = p >= 0 ? (this.ankleH - (this.toeJ || 0)) * sn - this.ballBack * c : this.ankleH * sn + HEEL_FWD * c - this.footLen;
    f.ball.set(ank.x - sy * z * s, 0, ank.z - cy * z * s);
    f.ball.y = this._floor(f.ball.x, f.ball.z);
  }

  // lowest point of the sole (relative to the ankle, world y) for a foot rotation
  _soleDrop(q, bend = 0) {
    const s = this.scale, tl = this.toeLen;
    const h = _v6.set(0, -this.ankleH, -HEEL_FWD).applyQuaternion(q).y;
    const b = _v6.set(0, -this.ankleH, this.ballBack).applyQuaternion(q).y;
    const t = _v6.set(0, -this.ankleH - Math.sin(bend) * tl, this.ballBack + Math.cos(bend) * tl).applyQuaternion(q).y;
    return Math.min(h, b, t) * s;
  }

  _liftStep(f, dur) {
    f.from.copy(f.ankle).add(f.off); f.off.set(0, 0, 0);
    f.fromYaw = f.yaw; f.fromPitch = f.pitch;
    f.planted = false; f.mode = 'step'; f.u = 0; f.dur = dur; f.lift = 0;
  }

  // planted foot rotation with its (decaying) landing roll; the roll pivots about the ball
  _rollComp(f) {
    if (Math.abs(f.roll || 0) > 1e-3) {
      _q2.setFromEuler(_e.set(f.pitch, f.yaw, 0, 'YXZ'));
      f.q.setFromEuler(_e.set(f.pitch, f.yaw, f.roll, 'YXZ'));
      _v2.set(0, this.toeJ - this.ankleH, this.ballBack);
      _v3.copy(_v2).applyQuaternion(_q2);
      _v3.sub(_v2.applyQuaternion(f.q));
      f.ankle.addScaledVector(_v3, this.scale);
    } else { f.roll = 0; f.q.setFromEuler(_e.set(f.pitch, f.yaw, 0, 'YXZ')); }
  }

  _land(f, speed) {
    // lock the foot where it is now; any mismatch is eased out through the offset
    _v1.copy(f.ankle);
    _e.setFromQuaternion(_q1.copy(f.q), 'YXZ');
    f.yaw = _e.y; f.pitch = clamp(_e.x, -0.5, 1.1);
    f.roll = clamp(_e.z, -0.6, 0.6); // eased out over the first part of the stance (about the ball)
    this._ballFrom(f, _v1);
    f.planted = true; f.stanceT = 0;
    this._ankle(f, f.ankle);
    this._rollComp(f);
    f.off.add(_v1.sub(f.ankle));
    if (this.onStep) this.onStep(f.side, f.ball, speed);
  }

  /** Gait: phase, lower-body facing, clip frame, foot locking and swing. */
  _updateFeet(dt, vm, speed) {
    const st = this.s, s = this.scale, feet = this.feet;
    if (!feet[0].init) this.snapFeet();
    const M = MOCAP, W = M && M.clips.Walk, R = M && M.clips.Run;
    const LL = this.legLen;
    const rdy = st.ready;
    // ---- airborne: legs tuck under the body, then reach for the floor on the way down ----
    if (this.air) {
      this.moving = false;
      this.airVy = this.vel.y; this.airT += dt;
      const vy = this.vel.y;
      const tuck = (vy > 0 ? 0.06 + 0.16 * sat(this.airT / 0.22) : lerp(0.22, 0.04, sat(-vy / 4.5))) * (1 - 0.4 * st.crouch);
      const cyw = Math.cos(this.yaw), syw = Math.sin(this.yaw);
      for (const f of feet) {
        if (f.planted || f.mode !== 'air') { f.from.copy(f.ankle).add(f.off); f.ankle.copy(f.from); f.off.set(0, 0, 0); }
        f.planted = false; f.mode = 'air'; f.u = 1; f.fromPitch = 0;
        const mx = f.side * (this.hipW + 0.035), mz = (f.side > 0 ? 0.09 : -0.11) + (f.side > 0 ? 0.06 : -0.04) * sat(this.airT / 0.3);
        _v1.set(this.pos.x + (cyw * mx + syw * mz) * s, this.pos.y + (this.ankleH + tuck * (f.side > 0 ? 1.15 : 0.85)) * s, this.pos.z + (-syw * mx + cyw * mz) * s);
        f.ankle.lerp(_v1, 1 - Math.exp(-dt * 13));
        f.q.slerp(_q1.setFromEuler(_e.set(0.28 + 0.1 * f.side, this.yaw + f.side * 0.12, 0, 'YXZ')), 1 - Math.exp(-dt * 10));
        f.off.multiplyScalar(Math.exp(-dt * 10));
        f.gb = this.pos.y;
      }
      this.wasAir = true;
      return;
    }
    if (this.wasAir) {
      // landing: lock both feet where they touch down and let the body sink into the knees
      this.wasAir = false; this.airT = 0;
      const imp = clamp(-this.airVy, 0, 9);
      for (const f of feet) { this._land(f, imp); f.stanceT = 0.2; }
      this.buckle.v -= 0.35 + imp * 0.3;
      this.drop.x = 0; this.drop.v = 0;
    }
    const wasMoving = this.moving;
    const moving = W && R ? (wasMoving ? speed > 0.1 : speed > 0.2) : false;
    this.moving = moving;
    const alpha = Math.atan2(vm.x, vm.z);

    // ---- lower-body facing ----
    let flip = false;
    if (moving) {
      const a = Math.abs(alpha);
      const back = wasMoving ? (this.back ? a > 1.62 : a > 2.0) : a > 1.83;
      flip = wasMoving && back !== this.back;
      this.back = back;
      const ang = back ? wrapPi(alpha - Math.PI) : alpha;
      const maxTw = lerp(1.2, 0.8, rdy) * (1 - 0.25 * st.crouch);
      this.legOff.step(clamp(ang, -maxTw, maxTw), dt, 9, 1);
    } else {
      // standing: the hips follow the feet
      const fy = wrapPi((feet[0].yaw - 0.1) - this.yaw) * 0.5 + wrapPi((feet[1].yaw + 0.1) - this.yaw) * 0.5;
      this.legOff.step(clamp(fy, -1.2, 1.2), dt, 7, 1);
    }
    const legOff = this.legOff.x;

    // ---- gait clock and clip frame ----
    if (W && R) {
      const v = Math.max(speed, 0.05);
      // cadence from where the speed is heading (quick first steps when setting off)
      const ac = speed > 0.01 ? (this.accel.x * vm.x + this.accel.z * vm.z) / speed : 0;
      let vc = clamp(speed + Math.max(0, ac) * 0.3, v, v + 2);
      // ...and keep the cadence up while slowing down, so a stop takes one or two short quick steps
      this.vCad = moving ? Math.max(vc, damp(this.vCad ?? vc, vc, 2.5, dt)) : vc;
      vc = this.vCad;
      const vW = W.speed * LL, vR = R.speed * LL;
      st.run = damp(st.run, ramp(speed, 2.4, 4.6) * (1 - 0.85 * st.crouch) * (this.back ? 0.4 : 1), 5, dt);
      const wr = st.run;
      const ang = this.back ? wrapPi(alpha - Math.PI) : alpha;
      const side = Math.abs(Math.sin(ang - legOff));
      // (quick, short steps at a combat jog: cadence stays up as the speed drops off the run clip's own)
      const Tw = W.dur / clamp(Math.sqrt(vc / vW), 0.7, 1.55), Tr = R.dur / clamp(Math.pow(vc / vR, 0.2), 0.88, 1.2);
      const T = lerp(Tw, Tr, wr) * (1 + 0.28 * st.crouch) * (1 - 0.14 * side) * (this.back ? 0.93 : 1);
      this.T = T;
      this.L = v * T;
      this.duty = lerp(W.duty, R.duty, wr);
      windowOf(W, R, 0, wr, feet[0].win); windowOf(W, R, 1, wr, feet[1].win);
      if (moving && !wasMoving) this._startGait(alpha);
      // limping: hurry off the wounded leg (short stance on it, a long one on the good leg)
      const lw = this.limp ? (1 + 0.6 * Math.min(1, Math.abs(this.limp)) * (this._limp || 0)) / (1 + 0.15 * Math.min(1, Math.abs(this.limp))) : 1;
      if (moving) this.phase = frac(this.phase + dt * lw / T);
      const dL = feet[0].win[1] - feet[0].win[0];
      this.php = this.back ? frac(dL - this.phase) : this.phase;
      blendFrames(sampleClip(W, this.php, _ga), sampleClip(R, this.php, _gb), wr, this.G);
      this.hasGait = true;
    }
    const Idl = M && M.clips.Idle;
    if (Idl) {
      this.idleT += dt;
      sampleClip(Idl, this.idleT / Idl.dur, this.I);
      for (let j = 0; j < F.FOOT; j++) this.I[j] -= Idl.mean[j];
    }

    // ---- where each foot would be according to the clip (world) ----
    const G = this.G;
    const L = this.L;
    const Lnat = W ? lerp(W.stride, R.stride, st.run) * LL : 1;
    const hS = Math.pow(clamp(L / Lnat, 0.25, 1.15), 0.7) * (1 - 0.35 * st.crouch);
    this.hS = hS;
    // a combat jog keeps the feet low (the soldier clip is a sprint): the heel kick and the low
    // pelvis of the run only come in fully at sprinting speed
    this._sprint = damp(this._sprint || 0, ramp(speed, 4.4, 5.6) * (this.back ? 0 : 1), 4, dt);
    this._kick = 1 - 0.55 * st.run * (1 - this._sprint);
    const cyL = Math.cos(this.yaw + legOff), syL = Math.sin(this.yaw + legOff);
    // travel axis (world unit)
    const tw = this.back ? alpha + Math.PI : alpha;
    const tx = Math.sin(this.yaw + tw), tz = Math.cos(this.yaw + tw);
    if (this.hasGait) {
      for (const f of feet) {
        const o = F.FOOT + f.i * F.FS;
        // lateral in the leg frame, stride along the travel axis
        let ax = G[o + F.ANK] * LL * (1 + 0.35 * st.crouch) + f.side * 0.02 * st.crouch;
        const az = G[o + F.ANK + 2] * L;
        let px = cyL * ax, pz = -syL * ax;
        // keep the feet on their own sides of the travel line when walking sideways
        const nx = tz, nz = -tx;
        const lat = px * nx + pz * nz, want = f.side * Math.max(f.side * lat, 0.085);
        px += nx * (want - lat); pz += nz * (want - lat);
        // floor under this foot: where it stands, or (swinging) from the lift-off height to the
        // height where it is going to land
        const gb = f.planted || f.gFrom === undefined ? f.ball.y : lerp(f.gFrom, f.gTo, smooth(sat(f.u * 1.15)));
        f.gb = gb;
        f.clipAnkle.set(
          this.pos.x + (px + tx * az) * s,
          gb + (this.ankleH + G[o + F.ANK + 1] * LL * hS * this._kick) * s,
          this.pos.z + (pz + tz * az) * s
        );
        f.clipQ.set(G[o + F.FQ], G[o + F.FQ + 1], G[o + F.FQ + 2], G[o + F.FQ + 3]);
        // flatten the roll and pitch with the stride (short steps do not need a big foot roll)
        _e.setFromQuaternion(f.clipQ, 'YXZ');
        f.clipPitch = _e.x;
        f.clipQ.premultiply(_q1.setFromAxisAngle(Y, this.yaw + legOff));
        _e.setFromQuaternion(f.clipQ, 'YXZ');
        f.clipYaw = _e.y;
        f.toe = G[o + F.TOE];
        f.clear = G[o + F.CLEAR];
        f.pole.set(G[o + F.POLE], G[o + F.POLE + 1], G[o + F.POLE + 2]);
      }
    }

    // ---- per foot state ----
    for (const f of feet) {
      const ankPrev = _v5.copy(f.ankle).add(f.off);
      f.stanceT += dt;
      let jump = flip;
      if (f.planted) {
        if (moving && this.hasGait && ((!inWindow(f.win, this.php) && f.stanceT > 0.08) || f.forceLift)) {
          f.forceLift = false;
          // toe off: remember how far the real foot is from the clip's foot, then ease that out
          f.pitch += f.rise || 0; f.rise = 0;
          this._ankle(f, f.ankle);
          f.liftErr.copy(f.ankle).add(f.off).sub(f.clipAnkle);
          f.off.set(0, 0, 0);
          f.liftQ.setFromEuler(_e.set(f.pitch, f.yaw, 0, 'YXZ'));
          f.liftToe = -Math.min(1.2, Math.max(0, f.pitch));
          f.liftPh = this.phase; f.planted = false; f.mode = 'gait'; f.u = 0;
          f.swingLen = this._swingLen(f);
          f.gFrom = f.ball.y; f.gTo = this._landFloor(f);
        } else {
          // stance: roll over the foot (heel strike -> flat -> heel off) from the clip
          let target = 0;
          if (moving && this.hasGait) target = clamp(f.clipPitch, -0.45, 1.0) * clamp(hS * 1.2, 0, 1);
          else if (f.side < 0) target = lerp(0.5 * st.crouch * (this.hold.long ? 1 : 0.6), 1.25, st.kneel || 0); // rear heel up in a crouch, on the toes kneeling
          f.pitch = damp(f.pitch, target, moving ? 18 : 10, dt);
          // a planted foot pivots on the ball when the leg twists too far over it
          const legYaw = this.yaw + legOff + f.side * 0.12;
          const tw2 = wrapPi(legYaw - f.yaw);
          if (Math.abs(tw2) > 0.55) f.yaw += (tw2 - Math.sign(tw2) * 0.55) * (1 - Math.exp(-dt * 10));
          // safety: a planted foot left far behind (teleport, shove) is released
          this._home(f, _v1);
          if (Math.hypot(_v1.x - f.ball.x, _v1.z - f.ball.z) > 0.9 * s * (1 + 0.5 * st.run) || Math.abs(_v1.y - f.ball.y) > 0.7 * s) { f.ball.copy(_v1); f.yaw = this._homeYaw(f); jump = true; }
          this._ankle(f, f.ankle);
          f.roll = (f.roll || 0) * Math.exp(-dt * 14);
          this._rollComp(f);
        }
      }
      if (!f.planted) {
        if (f.mode === 'gait' && !moving) {
          // stopping mid-stride: finish the step toward the standing pose
          const left = (1 - f.u) * (1 - this.duty) * this.T;
          f.from.copy(f.ankle).add(f.off); f.off.set(0, 0, 0);
          _e.setFromQuaternion(f.q, 'YXZ'); f.fromYaw = _e.y; f.fromPitch = _e.x;
          f.mode = 'step'; f.dur = clamp(left, 0.14, 0.32); f.u = 0; f.lift = Math.max(0, f.ankle.y - (f.gb ?? this.pos.y) - this.ankleH * s);
        }
        if (f.mode === 'gait') {
          if (f._pendingErr) {
            f._pendingErr = false;
            f.gFrom = f.ball.y; f.gTo = this._landFloor(f);
            f.liftErr.copy(ankPrev).sub(f.clipAnkle); f.off.set(0, 0, 0);
            f.liftQ.copy(f.q); f.liftToe = 0;
          }
          if (flip) { f.gFrom = f.gb ?? f.ball.y; f.liftErr.copy(ankPrev).sub(f.clipAnkle); f.liftQ.copy(f.q); f.liftToe = f.toeNow ?? 0; f.liftPh = this.phase; f.u = 0; f.swingLen = this._swingLen(f); }
          f.u = sat(frac(this.phase - f.liftPh) / Math.max(0.15, f.swingLen || 1 - this.duty));
          if (f.gFrom === undefined) { f.gFrom = f.ball.y; f.gTo = f.ball.y; }
          f.gTo = damp(f.gTo, this._landFloor(f), 12, dt);
          // ease in and out: the foot leaves the floor with no velocity jump, then joins the clip path
          const wx = sat(f.u / 0.65), w = 1 - Math.pow(1 - wx, 2.5) * (1 + 2.5 * wx);
          f.ankle.copy(f.clipAnkle).addScaledVector(f.liftErr, 1 - w);
          f.q.copy(f.liftQ).slerp(f.clipQ, w);
          f.toeNow = lerp(f.liftToe, f.toe, smooth(sat(f.u / 0.35)));
          if (f.u >= 1 || (inWindow(f.win, this.php) && f.u > 0.6)) { this._land(f, speed * s); jump = false; }
        } else {
          // a step on the spot (re-homing, turning, stopping)
          f.u += dt / f.dur;
          const u = sat(f.u);
          this._stepYaw = f.stepYaw;
          this._home(f, _v1);
          f.gb = _v1.y;
          const tYaw = this._homeYaw(f);
          this._stepYaw = undefined;
          const keepB = _v2.copy(f.ball), keepYaw = f.yaw, keepP = f.pitch;
          f.ball.copy(_v1); f.yaw = tYaw; f.pitch = 0;
          this._ankle(f, _v3);
          f.ball.copy(keepB); f.yaw = keepYaw; f.pitch = keepP;
          const e = smooth(u) * 0.8 + u * 0.2;
          f.ankle.lerpVectors(f.from, _v3, e);
          const H = (0.045 + 0.02 * st.crouch) * s * (f.lift > 0 ? 0.4 : 1) + Math.abs(_v3.y - f.from.y) * 0.6;
          f.ankle.y += H * Math.sin(Math.PI * Math.pow(u, 0.85));
          const yw = f.fromYaw + wrapPi(tYaw - f.fromYaw) * e;
          const pt = u < 0.4 ? lerp(f.fromPitch, 0.12, smooth(u / 0.4)) : lerp(0.12, 0, smooth((u - 0.4) / 0.6));
          f.q.setFromEuler(_e.set(pt, yw, 0, 'YXZ'));
          if (f.u >= 1) { f.ankle.copy(_v3); f.q.setFromEuler(_e.set(0, tYaw, 0, 'YXZ')); this._land(f, speed * s); }
        }
        // never through the floor, and keep the clip's toe clearance while swinging
        if (!f.planted) {
          const lo = f.ankle.y + this._soleDrop(f.q, f.mode === 'gait' ? f.toeNow ?? f.toe : 0);
          const clear = f.mode === 'gait' ? f.clear * LL * s * Math.min(1, hS * 1.3) * smooth(sat(f.u * 6)) : 0;
          let gy = this.pos.y;
          if (this.groundAt) {
            // highest floor under the heel, the ankle and the toe tip (stair noses)
            _v6.set(0, 0, this.ballBack + this.toeLen).applyQuaternion(f.q);
            const dx = _v6.x * s, dz = _v6.z * s;
            gy = Math.max(this._floor(f.ankle.x, f.ankle.z), this._floor(f.ankle.x + dx, f.ankle.z + dz), this._floor(f.ankle.x - dx * 0.4, f.ankle.z - dz * 0.4));
          }
          if (lo < gy + clear) f.ankle.y += gy + clear - lo;
        }
      }
      if (jump) f.off.copy(ankPrev).sub(f.ankle);
      // ease out discontinuities
      f.off.multiplyScalar(Math.exp(-dt * (f.planted ? 16 : 10)));
    }

    // ---- standing: step a foot back under the body when it has drifted or the body has turned ----
    if (!moving && feet[0].planted && feet[1].planted) {
      // turning on the spot: each step turns the feet at most ~70 degrees toward the body
      let worst = -1, score = 1;
      const turnDir = Math.sign(wrapPi(this.yaw - (this.yaw + legOff)));
      for (const f of feet) {
        this._stepYaw = undefined;
        this._home(f, _v1);
        const d = Math.hypot(_v1.x - f.ball.x, _v1.z - f.ball.z) / (0.1 * s);
        const a = Math.abs(wrapPi(this._homeYaw(f) - f.yaw)) / 0.6;
        let sc = Math.max(d, a);
        if (a > 1 && f.side === turnDir) sc += 0.5; // lead with the foot on the side of the turn
        if (sc > score) { score = sc; worst = f.i; }
      }
      if (worst >= 0) {
        const f = feet[worst];
        // limit how far one step turns
        const err = wrapPi(this.yaw - (f.yaw - f.side * 0.1));
        this._stepYaw = Math.abs(err) > 1.2 ? f.yaw - f.side * 0.1 + Math.sign(err) * 1.2 : undefined;
        this._liftStep(f, 0.24 + 0.05 * Math.min(2, score - 1) + 0.06 * st.crouch);
        f.stepYaw = this._stepYaw;
        this._stepYaw = undefined;
      }
    }
  }

  // floor height where a swinging foot is about to land (roughly: ahead of the body by half a stance)
  _landFloor(f) {
    if (!this.groundAt) return this.pos.y;
    const t = Math.max(0, (1 - f.u) * (f.swingLen || 1 - this.duty) * this.T) + 0.5 * this.duty * this.T;
    const a = this.yaw + this.legOff.x, w = f.side * this.hipW * this.scale;
    return this._floor(this.pos.x + this.vel.x * t + Math.cos(a) * w, this.pos.z + this.vel.z * t - Math.sin(a) * w);
  }

  // phase distance from now until foot f's next contact begins
  _swingLen(f) {
    if (!this.back) return Math.max(0.05, frac(f.win[0] - this.phase));
    const dL = this.feet[0].win[1] - this.feet[0].win[0];
    return Math.max(0.05, frac(dL - f.win[1] - this.phase));
  }

  // choose the phase so the first foot to lift is the trailing one
  _startGait(alpha) {
    const feet = this.feet;
    const tx = Math.sin(this.yaw + alpha), tz = Math.cos(this.yaw + alpha);
    const d0 = (feet[0].ball.x - this.pos.x) * tx + (feet[0].ball.z - this.pos.z) * tz;
    const d1 = (feet[1].ball.x - this.pos.x) * tx + (feet[1].ball.z - this.pos.z) * tz;
    // a foot already in the air (re-homing) goes first
    let first = d0 < d1 ? 0 : 1;
    if (!feet[0].planted) first = 0; else if (!feet[1].planted) first = 1;
    const f = feet[first], o = feet[1 - first];
    const dL = feet[0].win[1] - feet[0].win[0];
    const pp = (ph) => (this.back ? frac(dL - ph) : ph);
    for (let k = 0; k < 128; k++) {
      const ph = k / 128;
      if (inWindow(f.win, pp(ph)) && !inWindow(f.win, pp(ph + 0.03)) && inWindow(o.win, pp(ph))) { this.phase = ph; break; }
    }
    for (const g of feet) {
      if (!g.planted && g.mode === 'step') {
        // hand the step over to the gait
        g.mode = 'gait'; g.liftPh = this.phase; g.u = 0; g.liftErr.set(0, 0, 0); g._pendingErr = true;
        g.swingLen = this._swingLen(g);
      }
    }
  }

  // two-bone IK: positions of the middle joint and the (clamped) end
  _solve2(A, T, l1, l2, pole, mid, end, soft = 0) {
    const dir = _v4.subVectors(T, A);
    let d = dir.length();
    if (d < 1e-5) { dir.set(0, -1, 0); d = 1e-5; }
    dir.multiplyScalar(1 / d);
    if (soft > 0) {
      // soft limit: the knee never snaps straight, the foot falls a little short instead
      const Lm = l1 + l2, da = Lm * soft;
      if (d > da) d = da + (Lm * 0.999 - da) * (1 - Math.exp(-(d - da) / (Lm * 0.999 - da)));
    }
    d = Math.min(Math.max(d, Math.abs(l1 - l2) + 0.01), (l1 + l2) * 0.999);
    const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    const pp = _v5.copy(pole).addScaledVector(dir, -pole.dot(dir));
    if (pp.lengthSq() < 1e-8) pp.set(dir.y, dir.z, dir.x).addScaledVector(dir, -(dir.x * dir.y + dir.y * dir.z + dir.z * dir.x));
    pp.normalize();
    mid.copy(A).addScaledVector(dir, a).addScaledVector(pp, h);
    end.copy(A).addScaledVector(dir, d);
    return pp;
  }

  _setLocal(node, parent, lq) {
    node.bone.quaternion.copy(lq);
    node.q.multiplyQuaternions(parent.q, lq);
    node.p.copy(node.off).applyQuaternion(parent.q).add(parent.p);
  }
  _setWorld(node, parent, wq) {
    node.q.copy(wq);
    node.bone.quaternion.copy(parent.q).invert().multiply(wq);
    node.p.copy(node.off).applyQuaternion(parent.q).add(parent.p);
  }
  _place(node, parent) { node.p.copy(node.off).applyQuaternion(parent.q).add(parent.p); }

  _limb(prefix, kind, parent, target, pole, endQ) {
    const n = this.n, L = this.limb[prefix + kind];
    const upper = n[prefix + (kind === 'Leg' ? 'UpLeg' : 'Arm')], lower = n[prefix + (kind === 'Leg' ? 'Leg' : 'ForeArm')], end = n[prefix + (kind === 'Leg' ? 'Foot' : 'Hand')];
    this._place(upper, parent);
    const mid = _v1, e = _v2;
    const pp = this._solve2(upper.p, target, L.l1, L.l2, pole, mid, e, kind === 'Leg' ? (this._legSoft || 0.97) : 0);
    const ppc = _v3.copy(pp);
    basisQuat(_q1, _bz.subVectors(mid, upper.p), ppc).multiply(L.r1);
    this._setWorld(upper, parent, _q1);
    basisQuat(_q2, _bz.subVectors(e, mid), ppc).multiply(L.r2);
    this._setWorld(lower, upper, _q2);
    this._setWorld(end, lower, endQ);
    return end;
  }

  update(dt) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.05);
    const n = this.n, st = this.s, s = this.scale;
    this.time += dt;
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    // ---- inputs -> smoothed state ----
    const vm = this.velM.set((cy * this.vel.x - sy * this.vel.z) / s, 0, (sy * this.vel.x + cy * this.vel.z) / s);
    const speed = vm.length();
    this.accel.set((vm.x - this.velPrev.x) / dt, 0, (vm.z - this.velPrev.z) / dt);
    this.velPrev.copy(vm);
    // ---- added states: posture, stun, actions, obstruct, holster ----
    const s2 = this.st2;
    let stunE = 0;
    if (this.stunDur > 0) {
      this.stunT += dt;
      const D = this.stunDur;
      stunE = ramp(this.stunT, 0, 0.12) * (1 - ramp(this.stunT, D * 0.55, D));
      if (this.stunT >= D) { this.stunDur = 0; this.stunT = 0; }
      // stumbling: the standing feet wander, so the legs step around under a swaying body
      const tt = this.time;
      this.homeOff.set((Math.sin(tt * 1.7) + 0.6 * Math.sin(tt * 2.9 + 1)) * 0.05 * stunE, 0, (Math.sin(tt * 1.3 + 2) * 0.06 - 0.03) * stunE);
      this.expression.pain = Math.max(this.expression.pain, 0.8 * stunE);
    } else this.homeOff.multiplyScalar(Math.exp(-dt * 3));
    s2.stun = stunE;
    let actE = 0, act = this.act;
    if (act) {
      act.t += dt;
      const u = act.t / act.dur;
      actE = ramp(u, 0, 0.12) * (1 - ramp(u, 0.8, 1));
      const fire = (k, ev) => { if (act.ev < k) { act.ev = k; if (this.onAction) this.onAction(act.name, ev); } };
      if (act.name === 'throw') {
        if (u > 0.2) { fire(1, 'grab'); this.throwHold = u < 0.58; }
        if (u > 0.58) { fire(2, 'release'); this.throwHold = false; }
      } else if (act.name === 'melee' && u > 0.42) fire(1, 'hit');
      if (u >= 1) { this.throwHold = false; fire(9, 'end'); this.act = null; }
    }
    this._actE = actE;
    // alert tier: 'aim' raises the weapon whatever `ready` says; 'relaxed' lowers it to a carry
    const readyIn = this.posture === 'aim' ? 1 : this.ready;
    const relaxT = this.posture === 'relaxed' ? 1 - readyIn : 0;
    s2.relax = damp(s2.relax, relaxT, 2.2, dt);
    s2.obs = damp(s2.obs, sat(this.obstruct), 9, dt);
    s2.ads = damp(s2.ads, sat(this.ads), 10, dt);
    s2.hol = damp(s2.hol, sat(this.holster), 14, dt);
    s2.free = damp(s2.free, sat(Math.max(stunE, s2.hol, (this.hold.long ? this.fidgetS * 0.9 : 1) * s2.relax * (1 - readyIn))), 6, dt);
    let rdyT = this.reloadDur > 0 ? Math.max(readyIn, 0.6) : readyIn;
    rdyT *= (1 - stunE) * (1 - s2.hol) * (1 - actE);
    st.crouch = damp(st.crouch, Math.max(this.crouch, 0.35 * stunE), 7.5, dt);
    st.lean = damp(st.lean, this.lean * (1 - stunE), 7, dt);
    st.ready = damp(st.ready, rdyT, rdyT > st.ready ? this.readyRate : Math.min(this.readyRate, 6), dt);
    // relaxed idle variations: a hand off the gun for a while, a long look round
    if (s2.relax > 0.5 && !this.moving) {
      this.fidgetT -= dt;
      if (this.fidgetT <= 0) {
        this.fidgetK = this.fidget ? 0 : 1 + Math.floor(Math.random() * 2);
        this.fidget = this.fidgetK;
        this.fidgetT = this.fidget ? 2.5 + Math.random() * 3 : 4 + Math.random() * 7;
      }
    } else if (this.fidget) { this.fidget = 0; this.fidgetT = 3 + Math.random() * 5; }
    this.fidgetS = damp(this.fidgetS, this.fidget === 1 ? 1 : 0, 3, dt);
    // looking around: relaxed (slow, wide) and ready (checking corners, the weapon follows)
    const scanning = (this.posture === 'relaxed' || this.posture === 'ready') && !this.lookAt && readyIn < 0.6 && stunE < 0.3;
    s2.scan = damp(s2.scan, scanning ? 1 : 0, 2, dt);
    this.scanT -= dt;
    if (this.scanT <= 0) {
      const wide = this.posture === 'relaxed' ? (this.fidget === 2 ? 1.25 : 0.75) : 0.65;
      this.scanA = (Math.random() * 2 - 1) * wide;
      if (Math.abs(this.scanA - this.scanS.x) < 0.25) this.scanA = -this.scanA;
      this.scanT = this.posture === 'relaxed' ? 1.8 + Math.random() * 3 : 1.1 + Math.random() * 1.6;
    }
    this.scanS.step(this.scanA * s2.scan, dt, this.posture === 'relaxed' ? 4 : 6.5, 0.95);
    this.startleT += dt;
    st.move = damp(st.move, this.moving ? sat(speed / 0.5) : 0, 7, dt);
    st.hurt = damp(st.hurt, this.hurt, 3, dt);
    st.kneel = damp(st.kneel || 0, ramp(st.crouch, 0.6, 0.95) * (this.moving ? 0 : 1), this.moving ? 12 : 5, dt);
    this.exert = damp(this.exert, st.run, st.run > this.exert ? 0.5 : 0.15, dt);
    this._updateFeet(dt, vm, speed);
    const G = this.G, Ii = this.I, gw = this.hasGait ? st.move : 0, LL = this.legLen;

    const long = this.hold.long;
    const dYaw = clamp(wrapPi(this.aimYaw - this.yaw), -1.5, 1.5);
    const pitchAim = clamp(this.aimPitch, -1.2, 1.2);
    const rdy = smooth(st.ready);
    const blade = long ? rdy * (1 - 0.6 * st.run) : 0;
    const idle = 1 - st.move;
    const legOff = this.legOff.x;

    // ---- pelvis ----
    this.sway += dt;
    const idleX = (Math.sin(this.sway * 0.43) + 0.6 * Math.sin(this.sway * 0.71 + 1.3)) * 0.007 * idle;
    this.breath += dt * (1.5 + 3.2 * this.exert);
    const br = Math.sin(this.breath);
    const lx = this.leanX.step(sat(Math.abs(this.accel.x) / 30) * Math.sign(this.accel.x) * 0.12 + vm.x * 0.008 * (1 - gw), dt, 9, 0.9);
    const lz = this.leanZ.step(sat(Math.abs(this.accel.z) / 30) * Math.sign(this.accel.z) * 0.14 + vm.z * 0.012, dt, 9, 0.9);
    // wounded leg: dip and lean onto it while it carries the weight
    const lf = this.limp !== 0 ? this.feet[this.limp > 0 ? 0 : 1] : null;
    this._limp = damp(this._limp, lf && lf.planted && this.moving ? 1 : 0, 14, dt);
    const buck = Math.min(0, this.buckle.step(0, dt, 11, 0.55));
    // gait pelvis (leg frame) with the bob and sway scaled to the stride
    const hS = this.hS ?? 1;
    const cL = Math.cos(legOff), sL = Math.sin(legOff);
    let gx = 0, gy = 0, gz = 0, gp = 0, gyaw = 0, gr = 0;
    if (this.hasGait) {
      const W = MOCAP.clips.Walk, R = MOCAP.clips.Run;
      const meanY = lerp(W.mean ? W.mean[F.HIP + 1] : -0.07, R.mean ? R.mean[F.HIP + 1] : -0.13, st.run * lerp(0.55, 1, this._sprint));
      const hx = G[F.HIP] * LL * (0.5 + 0.5 * hS), hz = G[F.HIP + 2] * LL * hS;
      gx = cL * hx + sL * hz; gz = -sL * hx + cL * hz;
      gy = (meanY + (G[F.HIP + 1] - meanY) * hS) * LL;
      gp = G[F.HIPE] * (0.6 + 0.4 * hS); gyaw = G[F.HIPE + 1] * hS; gr = G[F.HIPE + 2] * hS;
    }
    const iy = Ii[F.HIP + 1] * LL, ix = Ii[F.HIP] * LL, iz = Ii[F.HIP + 2] * LL;
    // relaxed standing: the weight sits on one leg (hip out, the free hip and knee dropped) and moves
    // over to the other one every few seconds
    const relax = (1 - rdy) * (1 - st.crouch) * idle * (1 - st.hurt);
    this.wT = (this.wT ?? 2 + Math.random() * 3) - dt;
    if (this.wT <= 0) { this.wSide = -(this.wSide || 1); this.wT = 3.5 + Math.random() * 5; }
    this.wS = damp(this.wS ?? 0, (this.wSide || 1) * (relax > 0.3 ? 1 : 0), 1.6, dt);
    const ws = this.wS * relax;
    const standDrop = 0.002 - 0.024 * rdy;
    // standing still the weight leg may lock nearly straight; walking keeps the softer knee
    const lockK = idle * (1 - st.crouch);
    this._legSoft = 0.97 + 0.018 * lockK;
    // stairs / uneven floor: the pelvis rides between the floor heights under the two feet
    const fA = this.feet[0], fB = this.feet[1];
    const gLo = Math.min(fA.gb ?? fA.ball.y, fB.gb ?? fB.ball.y) - this.pos.y;
    this.gOff = damp(this.gOff, this.air ? 0 : clamp(gLo, -0.4, 0.05) * 0.7 / s, 10, dt);
    const ap = this._actPose(stunE);
    const base = this.hipsT + lerp(standDrop + iy, gy, gw) - lerp(0.44, 0.27, st.move) * st.crouch
      - 0.045 * st.hurt - 0.045 * this._limp + buck + this.gOff - 0.05 * stunE + ap.up;
    const hips = n.Hips;
    // weight over the planted foot when standing staggered; aiming, the hips sit back under a forward chest
    hips.p.set(
      lerp(idleX + ix, gx, gw) + ws * 0.04 + st.lean * 0.11 * (1 - 0.4 * st.move) + this.homeOff.x * 0.6,
      base + br * 0.0015,
      lerp(iz - 0.045 * blade - 0.025 * rdy * (1 - st.crouch), gz, gw) - 0.05 * st.crouch + ap.fwd + this.homeOff.z * 0.5
    );
    const pelvisYaw = legOff * (1 - 0.3 * idle) + gyaw * gw - 0.2 * blade * idle + Ii[F.HIPE + 1] * idle;
    const pelvisPitch = lerp(0.03 + 0.06 * rdy + Ii[F.HIPE], gp * (1 - 0.35 * rdy) + 0.03, gw) + 0.28 * st.crouch * (1 - 0.65 * st.kneel) + lz;
    const pelvisRoll = gr * gw + Ii[F.HIPE + 2] * idle + ws * 0.1 - lx - st.lean * 0.1 - this.limp * 0.07 * this._limp;
    qYXZ(hips.q, pelvisPitch, pelvisYaw, pelvisRoll);

    // keep the feet in reach: a planted foot behind the body rolls up onto its ball (heel rise), what
    // is still out of reach lowers the pelvis, a swinging foot is pulled in by the soft IK instead
    let need = 0;
    const am = this._am || (this._am = [new V3(), new V3()]);
    const toModel = (out, w) => {
      const dx = (w.x - this.pos.x) / s, dz = (w.z - this.pos.z) / s;
      return out.set(cy * dx - sy * dz, (w.y - this.pos.y) / s, sy * dx + cy * dz);
    };
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i];
      toModel(am[i], _v1.copy(f.ankle).add(f.off));
      const up = n[f.S + 'UpLeg'];
      this._place(up, hips);
      const L = this.limb[f.S + 'Leg'], max = (L.l1 + L.l2) * (0.975 + 0.02 * lockK);
      let rise = 0;
      if (f.planted && am[i].distanceTo(up.p) > max && (am[i].x - up.p.x) * sL + (am[i].z - up.p.z) * cL < 0) {
        const p0 = f.pitch;
        let lo = 0, hi = Math.max(0, 1.15 - p0);
        for (let k = 0; k < 6; k++) {
          const mid = (lo + hi) / 2;
          f.pitch = p0 + mid;
          this._ankle(f, _v2);
          if (toModel(_v3, _v2.add(f.off)).distanceTo(up.p) > max) lo = mid; else hi = mid;
        }
        f.pitch = p0;
        rise = hi;
        // left too far behind (sudden start, sharp turn): take the foot off the floor early
        const other = this.feet[1 - i];
        if (rise > 0.5 && this.moving && f.stanceT > 0.12 && other.planted && other.stanceT > 0.08) f.forceLift = true;
      }
      f.rise = rise > (f.rise || 0) ? rise : damp(f.rise || 0, rise, 14, dt);
      if (f.planted && f.rise > 1e-4) {
        f.pitch += f.rise;
        this._ankle(f, f.ankle);
        f.q.setFromEuler(_e.set(f.pitch, f.yaw, 0, 'YXZ'));
        f.pitch -= f.rise;
        toModel(am[i], _v1.copy(f.ankle).add(f.off));
      }
      const hd2 = (up.p.x - am[i].x) ** 2 + (up.p.z - am[i].z) ** 2;
      const vd = up.p.y - am[i].y;
      const mx = max * 1.012;
      const weight = f.planted ? 1 : 0.35;
      if (hd2 < mx * mx) {
        const d = (vd - Math.sqrt(mx * mx - hd2)) * weight;
        if (d > need) need = d;
      } else need = Math.max(need, 0.12 * weight);
    }
    const drop = this.drop.step(Math.min(need, this.groundAt ? 0.26 : 0.16), dt, need > this.drop.x ? 30 : 8, 1);
    hips.p.y -= Math.max(0, drop);
    hips.bone.position.copy(hips.p);
    hips.bone.quaternion.copy(hips.q);

    // ---- spine ----
    const fl = this.flinch;
    const fX = fl[0].step(0, dt, 13, 0.4), fY = fl[1].step(0, dt, 12, 0.45), fZ = fl[2].step(0, dt, 13, 0.4);
    const recBody = this.rec.body.step(0, dt, 16, 0.6);
    // shoulders counter-rotate the hips while walking (less when the gun is on target)
    let chestOsc = 0, spP = [0, 0, 0], spR = [0, 0, 0];
    if (this.hasGait) {
      const keep = gw * (1 - 0.75 * rdy);
      chestOsc = (G[F.HIPE + 1] + G[F.SPINE + 1] + G[F.SPINE + 4] + G[F.SPINE + 7]) * hS * keep;
      for (let i = 0; i < 3; i++) { spP[i] = G[F.SPINE + i * 3] * gw * (1 - 0.5 * rdy) * 0.6; spR[i] = G[F.SPINE + i * 3 + 2] * keep * hS; }
    }
    for (let i = 0; i < 3; i++) { spP[i] += Ii[F.SPINE + i * 3] * idle; spR[i] += Ii[F.SPINE + i * 3 + 2] * idle; }
    const scanY = this.scanS.x * (this.posture === 'ready' ? 0.6 : 0.2);
    const chestYaw = dYaw * 0.82 - 0.5 * blade + fY + chestOsc + scanY + ap.yaw;
    const spYaw = chestYaw - pelvisYaw * 0.92;
    const spPitch = 0.2 * st.crouch + 0.06 * st.run * (1 - rdy) + 0.16 * blade * idle + 0.05 * rdy * st.move - pitchAim * 0.38 + br * 0.006 + fX - recBody * 0.9 - 0.03 + 0.3 * st.hurt - buck * 1.2
      + 0.12 * rdy * (1 - 0.5 * st.crouch) + 0.32 * stunE + ap.pitch + 0.04 * this.st2.relax;
    const spRoll = -st.lean * 0.56 - pelvisRoll * 0.85 + fZ;
    const w = [0.24, 0.34, 0.42];
    this._setLocal(n.Spine, hips, qYXZ(_q1, spPitch * w[0] - (pelvisPitch - 0.03) * 0.5 + spP[0], spYaw * w[0], spRoll * w[0] + spR[0]));
    this._setLocal(n.Spine1, n.Spine, qYXZ(_q1, spPitch * w[1] + spP[1], spYaw * w[1], spRoll * w[1] + spR[1]));
    this._setLocal(n.Spine2, n.Spine1, qYXZ(_q1, spPitch * w[2] + br * 0.008 + spP[2], spYaw * w[2], spRoll * w[2] + spR[2]));
    const chest = n.Spine2;

    // ---- aim frame ----
    const cp = Math.cos(pitchAim);
    const Fw = (this._F || (this._F = new V3())).set(Math.sin(dYaw) * cp, Math.sin(pitchAim), Math.cos(dYaw) * cp);
    const Lf = (this._L || (this._L = new V3())).crossVectors(Y, Fw).normalize();
    const U = (this._U || (this._U = new V3())).crossVectors(Fw, Lf);
    const qAim = (this._qAim || (this._qAim = new Q())).setFromRotationMatrix(_m.makeBasis(Lf, U, Fw));

    // ---- head ----
    const weld = long ? rdy * (1 - st.run) * s2.ads * (1 - s2.obs) : 0;
    let hYaw = dYaw + this.scanS.x, hPitch = pitchAim - 0.1 * s2.scan;
    const look = this.startleT < 1.3 ? this.startleP : rdy < 0.5 ? this.lookAt : null;
    if (look) {
      const dx = look.x - this.headWorld.x, dz = look.z - this.headWorld.z, dy = look.y - this.headWorld.y;
      hYaw = wrapPi(Math.atan2(dx, dz) - this.yaw);
      hPitch = Math.atan2(dy, Math.hypot(dx, dz));
    }
    hYaw = clamp(hYaw, chestYaw - 1.0, chestYaw + 1.0);
    hPitch = clamp(hPitch, -0.6, 0.6);
    // flashbanged: face turned down and away from the light
    hPitch = lerp(hPitch, -0.55, stunE); hYaw = lerp(hYaw, chestYaw - 0.5 + 0.25 * Math.sin(this.time * 1.9), stunE);
    // the head leads: it turns faster than the body (quicker still when startled)
    const hRate = this.startleT < 0.3 ? 30 : 13;
    this._hYaw = damp(this._hYaw ?? hYaw, hYaw, hRate, dt);
    this._hPitch = damp(this._hPitch ?? hPitch, hPitch, hRate, dt);
    const qHead = qYXZ(this._qHead || (this._qHead = new Q()), -this._hPitch + 0.16 * weld + fX * 0.8 + 0.05 * st.crouch + 0.1 * st.hurt, this._hYaw + 0.07 * weld + fY * 0.5, 0.17 * weld + fZ * 0.8 - st.lean * 0.12);
    _q2.copy(chest.q).slerp(qHead, 0.45);
    this._setWorld(n.Neck, chest, _q2);
    this._setWorld(n.Head, n.Neck, qHead);
    const head = n.Head;
    this._place(n.Jaw, head);

    // ---- weapon frame ----
    const eyeR = _v1.set(-this.eyeOff.x, this.eyeOff.y, this.eyeOff.z).applyQuaternion(head.q).add(head.p);
    const tgtP = this._tp || (this._tp = new V3()), tgtQ = this._tq || (this._tq = new Q());
    const lowP = _v2, lowQ = _q3;
    if (long) {
      // shouldered: between the shoulder pocket and the eye line
      const pocket = _v3.set(-0.125, 0.16, 0.085).applyQuaternion(chest.q).add(chest.p);
      tgtP.copy(pocket).addScaledVector(Fw, 0.27).addScaledVector(U, 0.005);
      _v4.copy(eyeR).addScaledVector(Fw, 0.17).addScaledVector(U, -0.112).addScaledVector(Lf, 0.004);
      tgtP.lerp(_v4, lerp(0.2, 0.5, s2.ads));
      tgtQ.copy(qAim).multiply(_q1.setFromAxisAngle(Z, 0.07 * s2.ads));
      // low ready / port arms when running
      const port = this._sprint * (1 - rdy);
      lowP.set(lerp(-0.1, -0.02, port), lerp(-0.085, 0.0, port), lerp(0.21, 0.2, port)).applyQuaternion(chest.q).add(chest.p);
      qYXZ(lowQ, lerp(0.72, -0.62, port), lerp(0.42, 0.95, port), lerp(0.25, 0.5, port)).premultiply(chest.q);
    } else {
      const mid = _v3.set(0, this.eyeOff.y, this.eyeOff.z).applyQuaternion(head.q).add(head.p);
      tgtP.copy(mid).addScaledVector(Fw, lerp(0.4, 0.47, s2.ads)).addScaledVector(U, lerp(-0.13, -0.055, s2.ads)).addScaledVector(Lf, -0.01);
      tgtQ.copy(qAim);
      lowP.set(-0.04, -0.07, 0.24).applyQuaternion(chest.q).add(chest.p);
      qYXZ(lowQ, 0.8, 0.1, 0).premultiply(chest.q);
    }
    tgtP.lerpVectors(lowP, tgtP, rdy);
    tgtQ.copy(lowQ.slerp(tgtQ, rdy));
    tgtP.addScaledVector(Lf, st.lean * 0.02);

    // reload: bring the gun in, muzzle up, magazine well toward the support hand
    let rl = 0, rt = 0;
    if (this.reloadDur > 0) {
      this.reloadT += dt;
      rt = this.reloadT / this.reloadDur;
      if (rt >= 1) { this.reloadDur = 0; rt = 1; }
      rl = this.reloadShells > 0 ? ramp(rt, 0, 0.08) * (1 - ramp(rt, 0.9, 1)) : ramp(rt, 0, 0.12) * (1 - ramp(rt, 0.84, 1));
    }
    if (rl > 0) {
      const sh = this.reloadShells > 0;
      _v3.set(sh ? -0.02 : -0.03, sh ? -0.1 : -0.07, long ? 0.24 : 0.2).applyQuaternion(chest.q).add(chest.p);
      if (long) _v3.addScaledVector(Fw, 0.02);
      tgtP.lerp(_v3, rl * (long ? 0.75 : 0.9));
      qYXZ(_q1, sh ? 0.25 : long ? -0.5 : -0.65, sh ? 0.3 : 0.25, sh ? 1.25 : 0.5).premultiply(chest.q);
      tgtQ.slerp(_q1, rl);
    }
    this._carryPoses(tgtP, tgtQ, chest, head, Fw, stunE);
    if (!this.wInit) { this.wPos.copy(tgtP); this.wQuat.copy(tgtQ); this.wInit = true; }
    // weight: the gun trails the aim a little
    this.wPos.lerp(tgtP, 1 - Math.exp(-dt * 24));
    this.wQuat.slerp(tgtQ, 1 - Math.exp(-dt * 20));
    // recoil rides on top
    const rz = this.rec.z.step(0, dt, 19, 0.55), rp = this.rec.p.step(0, dt, 17, 0.5), ry = this.rec.y.step(0, dt, 17, 0.5);
    const wq = (this._wq || (this._wq = new Q())).copy(this.wQuat).multiply(qYXZ(_q1, -rp, ry, ry * 0.6));
    const wp = (this._wp || (this._wp = new V3())).copy(this.wPos);
    _v3.set(0, rp * 0.05, -rz).applyQuaternion(this.wQuat);
    wp.add(_v3);

    // ---- shoulders ----
    const shr = rdy * (long ? 1 : 0.6);
    this._setLocal(n.RightShoulder, chest, qYXZ(_q1, 0, 0.14 * shr - recBody * 0.6, -0.1 * shr - br * 0.012));
    this._setLocal(n.LeftShoulder, chest, qYXZ(_q1, 0, -0.32 * shr, 0.07 * shr + br * 0.012));

    // ---- right arm: holds the grip ----
    const handQ = (this._hq || (this._hq = new Q())).copy(wq).multiply(GRIP_R);
    const wristT = (this._wt || (this._wt = new V3())).copy(WRIST_R).applyQuaternion(wq).add(wp);
    const poleR = (this._pr || (this._pr = new V3())).set(-0.5, long ? -0.82 : -0.9, long ? -0.3 : -0.05).applyQuaternion(chest.q);
    const hr = this._limb('Right', 'Arm', n.RightShoulder, wristT, poleR, handQ);
    this._roll('Right');
    // where the weapon really ended up (the arm may not reach)
    this.wActQuat.copy(hr.q).multiply(_q1.copy(GRIP_R).invert());
    this.wActPos.copy(WRIST_R).applyQuaternion(this.wActQuat).negate().add(hr.p);

    // ---- left arm: support hand, or reloading ----
    if (this.pumpT < 1) {
      this.pumpT = Math.min(1, this.pumpT + dt / this.pumpDur);
      const t = this.pumpT;
      this.pumpAmount = t < 0.45 ? smooth(t / 0.45) : 1 - smooth((t - 0.45) / 0.55);
    } else this.pumpAmount = 0;
    const lq = (this._lq || (this._lq = new Q())), lp = (this._lp || (this._lp = new V3()));
    const gripQ = long ? GRIP_L_LONG : GRIP_L_PISTOL, wristL = long ? WRIST_L_LONG : WRIST_L_PISTOL;
    lp.copy(this.hold.gripL);
    if (this.hold.shells) lp.z -= 0.085 * this.pumpAmount;
    lp.add(wristL).applyQuaternion(this.wActQuat).add(this.wActPos);
    if (long) {
      // keep some bend in the support arm: slide the hand back along the gun when it is out of comfortable reach
      this._place(n.LeftArm, n.LeftShoulder);
      const maxR = (this.limb.LeftArm.l1 + this.limb.LeftArm.l2) * 0.93;
      const fwd = _v3.set(0, 0, 1).applyQuaternion(this.wActQuat);
      for (let k = 0; k < 3; k++) {
        const dd = lp.distanceTo(n.LeftArm.p);
        if (dd <= maxR) break;
        lp.addScaledVector(fwd, -Math.min(0.12, (dd - maxR) * 1.6));
      }
    }
    lq.copy(this.wActQuat).multiply(gripQ);
    if (rl > 0) {
      // hand path: grip -> magazine well -> pouch on the belt -> magazine well -> grip
      const well = _v3.copy(this.hold.magwell);
      const pouch = _v4.set(0.15, -0.3, 0.1).applyQuaternion(chest.q).add(chest.p);
      let a, b, c, d, pull = 0;
      if (this.reloadShells > 0) {
        const nS = this.reloadShells, tc = (rt * nS) % 1;
        a = ramp(rt, 0, 0.35 / nS); d = ramp(rt, 1 - 0.4 / nS, 1);
        b = 1 - ramp(tc, 0.12, 0.6) * (1 - ramp(tc, 0.78, 1)); c = 0;
        const mark = Math.floor(rt * nS) + (tc > 0.6 ? 1 : 0);
        if (mark > this._reloadMark && rt < 1) { this._reloadMark = mark; if (this.onReloadEvent) this.onReloadEvent('shell'); }
      } else {
        a = ramp(rt, 0.05, 0.2); b = ramp(rt, 0.29, 0.43); c = ramp(rt, 0.5, 0.66); d = ramp(rt, 0.76, 0.92);
        pull = ramp(rt, 0.2, 0.28) - ramp(rt, 0.63, 0.7);
        const mark = rt > 0.7 ? 2 : rt > 0.27 ? 1 : 0;
        if (mark > this._reloadMark) { this._reloadMark = mark; if (this.onReloadEvent) this.onReloadEvent(mark === 1 ? 'magOut' : 'magIn'); }
      }
      well.y -= 0.03 + 0.11 * pull;
      well.add(WRIST_L_PISTOL).applyQuaternion(this.wActQuat).add(this.wActPos);
      const wellQ = _q2.copy(this.wActQuat).multiply(GRIP_L_MAG);
      const pouchQ = _q3.copy(chest.q).multiply(qYXZ(_q1, 0.5, -0.3, -1.3));
      _v5.copy(lp);
      lp.lerp(well, a); lq.slerp(wellQ, a);
      if (this.reloadShells > 0) { lp.lerp(pouch, b * a); lq.slerp(pouchQ, b * a * 0.8); }
      else { lp.lerp(pouch, b); lq.slerp(pouchQ, b); lp.lerp(well, c); lq.slerp(wellQ, c); }
      lp.lerp(_v5, d); lq.slerp(_q1.copy(this.wActQuat).multiply(gripQ), d);
    }
    const poleL = (this._pl || (this._pl = new V3())).set(0.42, long ? -0.9 : -0.9, long ? -0.12 : -0.05).applyQuaternion(chest.q);
    this._leftHand(lp, lq, poleL, chest, head, stunE);
    this._limb('Left', 'Arm', n.LeftShoulder, lp, poleL, lq);
    this._roll('Left');

    // ---- legs ----
    const qInvYaw = _q4.setFromAxisAngle(Y, -this.yaw);
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i];
      // knee direction: the clip's while walking, over the toes when standing, out in a crouch
      _e.setFromQuaternion(f.q, 'YXZ');
      const fy = wrapPi(_e.y - this.yaw);
      const ky = fy * 0.65 + f.side * (0.17 + 0.3 * st.crouch) + pelvisYaw * 0.3;
      const pole = _v3.set(Math.sin(ky), 0, Math.cos(ky));
      if (st.kneel > 0) pole.lerp(_v6.set(f.side * 0.25, f.side > 0 ? 0.1 : -0.7, 1), st.kneel).normalize();
      if (gw > 0) {
        _v6.set(cL * f.pole.x + sL * f.pole.z, f.pole.y, -sL * f.pole.x + cL * f.pole.z);
        _v6.x += f.side * 0.25 * st.crouch;
        pole.lerp(_v6, gw).normalize();
      }
      // the knee direction never jumps (gait reversals, forward <-> backpedal flips)
      if (!f.poleS) f.poleS = pole.clone();
      else {
        f.poleS.lerp(pole, 1 - Math.exp(-28 * dt));
        if (f.poleS.lengthSq() < 1e-6) f.poleS.copy(pole);
        f.poleS.normalize();
        pole.copy(f.poleS);
      }
      _q3.copy(qInvYaw).multiply(f.q);
      const tgt = (this._lt || (this._lt = new V3())).copy(am[i]);
      const foot = this._limb(f.S, 'Leg', hips, tgt, pole, _q3);
      const toe = n[f.S + 'ToeBase'];
      let bend;
      if (f.planted) bend = -Math.min(1.2, Math.max(0, f.pitch + (f.rise || 0)));
      else if (f.mode === 'gait') bend = f.toeNow ?? f.toe;
      else bend = -Math.min(0.9, Math.max(0, f.fromPitch)) * (1 - sat(f.u * 4));
      this._setLocal(toe, foot, qYXZ(_q1, bend, 0, 0));
    }

    this._hands(dt, rl, rt);
    this._face(dt, head);

    // ---- root ----
    const root = this.c.root;
    root.position.copy(this.pos);
    root.rotation.set(0, this.yaw, 0);
    this.headWorld.set(
      this.pos.x + (cy * head.p.x + sy * head.p.z) * s,
      this.pos.y + (head.p.y + 0.09) * s,
      this.pos.z + (-sy * head.p.x + cy * head.p.z) * s
    );
  }

  // chest-relative pose: out = chest.p + chest.q * (x, y, z), oq = chest.q * qYXZ(rx, ry, rz)
  _cpose(chest, x, y, z, rx, ry, rz, out, oq) {
    out.set(x, y, z).applyQuaternion(chest.q).add(chest.p);
    qYXZ(oq, rx, ry, rz).premultiply(chest.q);
  }

  // body motion of the one-shot actions: { yaw, pitch (chest), fwd, up (pelvis, model metres) }
  _actPose() {
    const ap = this._ap || (this._ap = { yaw: 0, pitch: 0, fwd: 0, up: 0 });
    ap.yaw = ap.pitch = ap.fwd = ap.up = 0;
    const a = this.act;
    if (!a) return ap;
    const u = a.t / a.dur;
    if (a.name === 'throw') {
      // support-hand overhand throw: left shoulder back on the wind-up, through on the release
      const wind = ramp(u, 0.2, 0.48) * (1 - ramp(u, 0.48, 0.6)), rel = ramp(u, 0.48, 0.6) * (1 - ramp(u, 0.72, 1));
      ap.yaw = 0.42 * wind - 0.38 * rel; ap.pitch = -0.1 * wind + 0.26 * rel; ap.fwd = -0.02 * wind + 0.05 * rel; ap.up = -0.025 * rel;
    } else if (a.name === 'melee') {
      const ch = ramp(u, 0, 0.3) * (1 - ramp(u, 0.3, 0.42)), hit = ramp(u, 0.3, 0.42) * (1 - ramp(u, 0.55, 1));
      ap.yaw = -0.3 * ch + 0.32 * hit; ap.pitch = -0.04 * ch + 0.2 * hit; ap.fwd = -0.02 * ch + 0.1 * hit; ap.up = -0.035 * hit;
    }
    return ap;
  }

  // weapon carry poses layered over aim / low ready / reload: relaxed sling carry, stunned droop,
  // one-handed carry while throwing, put away (switch), pulled in against a wall, melee strike
  _carryPoses(tgtP, tgtQ, chest, head, Fw, stunE) {
    const s2 = this.st2, long = this.hold.long, rdy = smooth(this.s.ready);
    const P = _cp1, Qq = _cq1;
    const relaxW = Math.max(s2.relax * (1 - rdy), 0.8 * stunE, this.act && this.act.name === 'throw' ? this._actE : 0);
    if (relaxW > 0.001) {
      if (long) this._cpose(chest, -0.12, -0.27, 0.17, 1.05, 0.5, 0.35, P, Qq);
      else this._cpose(chest, -0.2, -0.43, 0.07, 1.3, 0.05, 0, P, Qq);
      tgtP.lerp(P, relaxW); tgtQ.slerp(Qq, relaxW);
    }
    if (s2.obs > 0.001) {
      const w = s2.obs * (1 - s2.hol);
      if (long) this._cpose(chest, -0.1, 0.04, 0.2, -1.05, 0.22, 0.2, P, Qq);
      else this._cpose(chest, -0.03, 0.06, 0.22, -1.2, 0, 0, P, Qq);
      tgtP.lerp(P, w); tgtQ.slerp(Qq, w);
    }
    if (s2.hol > 0.001) {
      if (long) this._cpose(chest, -0.21, -0.36, 0.03, 1.45, 0.12, 0.15, P, Qq);
      else this._cpose(chest, -0.2, -0.45, -0.01, 1.5, 0, 0, P, Qq);
      tgtP.lerp(P, s2.hol); tgtQ.slerp(Qq, s2.hol);
    }
    const a = this.act;
    if (a && a.name === 'melee') {
      const u = a.t / a.dur, k = ramp(u, 0.3, 0.42), w = this._actE;
      if (long) {
        // butt stroke: barrel up past the left shoulder, the stock driven forward
        this._cpose(chest, lerp(-0.12, -0.07, k), lerp(-0.05, 0.0, k), lerp(0.3, 0.5, k), -0.6, 2.31, 0, P, Qq);
      } else {
        // pistol strike: cocked up, hammered forward and down
        this._cpose(chest, lerp(-0.08, -0.02, k), lerp(0.18, 0.0, k), lerp(0.12, 0.45, k), lerp(-1.4, 0.7, k), 0, 0, P, Qq);
      }
      tgtP.lerp(P, w); tgtQ.slerp(Qq, w);
    }
  }

  // support hand overrides: off the gun (hanging), over the eyes (stunned), the grenade throw
  _leftHand(lp, lq, pole, chest, head, stunE) {
    const s2 = this.st2, a = this.act;
    let free = s2.free;
    if (a && a.name === 'melee' && !this.hold.long) free = Math.max(free, this._actE);
    const P = _cp1, Qq = _cq1;
    const lh = this._lh || (this._lh = { free: 0, eyes: 0, fist: 0 });
    lh.free = free; lh.eyes = 0; lh.fist = 0;
    if (free > 0.001) {
      P.set(0.205, -0.46, 0.035).applyQuaternion(chest.q).add(chest.p);
      Qq.copy(chest.q).multiply(Q_HANG);
      lp.lerp(P, free); lq.slerp(Qq, free);
      pole.lerp(_cp2.set(0.35, -0.2, -1).applyQuaternion(chest.q), free).normalize();
    }
    if (stunE > 0.001) {
      // forearm up over the eyes, palm to the face
      const e = smooth(sat(stunE * 1.4));
      P.set(0.08, 0.095, 0.13).applyQuaternion(head.q).add(head.p);
      Qq.copy(head.q).multiply(Q_EYES);
      lp.lerp(P, e); lq.slerp(Qq, e);
      pole.lerp(_cp2.set(1, -0.5, -0.1).applyQuaternion(chest.q), e).normalize();
      lh.eyes = e;
    }
    if (a && a.name === 'throw') {
      const u = a.t / a.dur;
      const g = _cp3.copy(lp), gq = _cq2.copy(lq);
      const k1 = ramp(u, 0.04, 0.2), k2 = ramp(u, 0.22, 0.46), k3 = ramp(u, 0.48, 0.58), k4 = ramp(u, 0.6, 0.74), k5 = ramp(u, 0.78, 0.97);
      this._cpose(chest, 0.07, -0.13, 0.19, 0.5, -0.3, -1.3, P, Qq); lp.lerp(P, k1); lq.slerp(Qq, k1);
      P.set(0.2, 0.3, -0.1).applyQuaternion(chest.q).add(chest.p); Qq.copy(chest.q).multiply(Q_PALMF); lp.lerp(P, k2); lq.slerp(Qq, k2);
      P.set(0.1, 0.38, 0.45).applyQuaternion(chest.q).add(chest.p); lp.lerp(P, k3); lq.slerp(Qq, k3);
      P.set(-0.02, -0.05, 0.36).applyQuaternion(chest.q).add(chest.p); Qq.copy(chest.q).multiply(Q_HANG); lp.lerp(P, k4); lq.slerp(Qq, k4);
      lp.lerp(g, k5); lq.slerp(gq, k5);
      const w = k1 * (1 - k5);
      pole.lerp(_cp2.set(1, 0.25 * k2 * (1 - k3), -0.4 * k2 * (1 - k3) + 0.3 * k3).applyQuaternion(chest.q), w).normalize();
      lh.fist = k1 * (1 - k3);
      lh.free = Math.max(lh.free, k3 * (1 - k5));
    }
  }

  // forearm twist: the roll bone takes the hand's twist about the forearm axis
  _roll(S) {
    const h = this.n[S + 'Hand'].bone.quaternion, r = this.n[S + 'ForeArmRoll'].bone.quaternion;
    const len = Math.hypot(h.x, h.w) || 1;
    r.set(h.x / len, 0, 0, h.w / len);
    if (r.w < 0) r.set(-r.x, 0, 0, -r.w);
  }

  _curl(S, finger, a, b, c, spread = 0) {
    const sg = S === 'Left' ? -1 : 1, f = this.fingers[S][finger];
    f[0].quaternion.setFromEuler(_e.set(0, spread * sg, a * sg, 'XYZ'));
    f[1].quaternion.setFromEuler(_e.set(0, 0, b * sg, 'XYZ'));
    f[2].quaternion.setFromEuler(_e.set(0, 0, c * sg, 'XYZ'));
  }
  _thumb(S, a, b, c, y = 0) {
    const sg = S === 'Left' ? -1 : 1, f = this.fingers[S].Thumb;
    f[0].quaternion.setFromEuler(_e.set(a, y * sg, 0, 'XYZ'));
    f[1].quaternion.setFromEuler(_e.set(b, 0, 0, 'XYZ'));
    f[2].quaternion.setFromEuler(_e.set(c, 0, 0, 'XYZ'));
  }

  _hands(dt, rl) {
    this.trigger = Math.max(0, this.trigger - dt * 9);
    const tr = this.trigger * 0.35;
    // firing hand wrapped around the grip, index on the trigger
    this._curl('Right', 'Index', 0.5 + tr, 0.75 + tr, 0.35, 0.05);
    this._curl('Right', 'Middle', 1.15, 1.35, 0.8);
    this._curl('Right', 'Ring', 1.2, 1.4, 0.85);
    this._curl('Right', 'Pinky', 1.25, 1.4, 0.85);
    this._thumb('Right', 0.75, 0.35, 0.3, -0.2);
    // support hand
    const open = rl * 0.35;
    const fc = this.hold.long ? FINGERS.longCurl : FINGERS.pistolCurl, ft = this.hold.long ? FINGERS.longThumb : FINGERS.pistolThumb;
    const lh = this._lh || { free: 0, eyes: 0, fist: 0 };
    // free hand: loosely curled; over the eyes: nearly straight; holding a grenade: wrapped round it
    const fr = lh.free * (1 - lh.fist), ey = lh.eyes, fs = lh.fist;
    const mix = (g, r, e, f) => lerp(lerp(lerp(g, r, fr), e, ey), f, fs);
    const k = ['Index', 'Middle', 'Ring', 'Pinky'];
    for (let i = 0; i < 4; i++) {
      const sp = (i - 1.5) * 0.06 * ey;
      this._curl('Left', k[i], mix(fc[0] - open, 0.35 + 0.08 * i, 0.12, 0.85), mix(fc[1] - open, 0.45 + 0.05 * i, 0.1, 1.0), mix(fc[2], 0.3, 0.08, 0.7), sp);
    }
    this._thumb('Left', mix(ft[0], 0.35, 0.2, 0.9), mix(ft[1], 0.2, 0.05, 0.45), mix(ft[2], 0.15, 0.05, 0.4), mix(ft[3], 0.25, 0.3, 0));
  }

  _face(dt, head) {
    const n = this.n, ex = this.expression;
    ex.pain = Math.max(0, ex.pain - dt * 0.7);
    ex.shout = Math.max(0, ex.shout - dt * 2.2);
    // blinking
    this.blinkT -= dt;
    if (this.blinkT <= 0 && this.blinkDir === 0) { this.blinkDir = 1; this.blinkT = 1.6 + Math.random() * 4.5; }
    if (this.blinkDir > 0) { this.blink += dt / 0.055; if (this.blink >= 1) { this.blink = 1; this.blinkDir = -1; } }
    else if (this.blinkDir < 0) { this.blink -= dt / 0.11; if (this.blink <= 0) { this.blink = 0; this.blinkDir = 0; } }
    const dead = this.alive ? 0 : 1;
    const squint = 0.1 * this.s.ready + 0.18 * ex.anger * 0.5 + 0.45 * ex.pain;
    const lid = Math.max(this.blink, squint, dead * 0.55);
    n.LeftLid.bone.quaternion.setFromAxisAngle(X, lid * 0.63);
    n.RightLid.bone.quaternion.setFromAxisAngle(X, lid * 0.63);
    // eyes: small saccades around the gaze
    this.eyeJitT -= dt;
    if (this.eyeJitT <= 0) {
      this.eyeJitT = 0.25 + Math.random() * 1.4;
      this.eyeJit.set((Math.random() - 0.5) * 0.16, (Math.random() - 0.5) * 0.09, 0);
    }
    let ey = this.eyeJit.x * (1 - 0.7 * this.s.ready), ep = this.eyeJit.y * (1 - 0.7 * this.s.ready);
    if (this.lookAt && this.alive) {
      // gaze direction in head space
      const cyw = Math.cos(this.yaw), syw = Math.sin(this.yaw), s = this.scale;
      const dx = (this.lookAt.x - this.headWorld.x) / s, dy = (this.lookAt.y - this.headWorld.y) / s, dz = (this.lookAt.z - this.headWorld.z) / s;
      _v1.set(cyw * dx - syw * dz, dy, syw * dx + cyw * dz).applyQuaternion(_q1.copy(head.q).invert());
      ey += clamp(Math.atan2(_v1.x, _v1.z), -0.5, 0.5);
      ep += clamp(Math.atan2(_v1.y, Math.hypot(_v1.x, _v1.z)), -0.35, 0.35);
    }
    if (dead) { ey = 0.05; ep = 0.12; }
    qYXZ(n.LeftEye.bone.quaternion, -ep, ey, 0);
    qYXZ(n.RightEye.bone.quaternion, -ep, ey, 0);
    // brows: anger pulls them down and in, pain lifts the inner ends
    const down = ex.anger * 0.0032 - ex.pain * 0.002 + this.s.ready * 0.0008;
    const tilt = ex.anger * 0.2 - ex.pain * 0.3;
    for (const S of ['Left', 'Right']) {
      const b = n[S + 'Brow'].bone, sg = S === 'Left' ? 1 : -1;
      b.position.copy(this.browRest[S]);
      b.position.y -= down;
      b.position.x -= sg * ex.anger * 0.0012;
      b.quaternion.setFromAxisAngle(Z, sg * tilt);
    }
    // jaw
    const talk = ex.shout * (0.55 + 0.45 * Math.sin(this.time * 31));
    const jaw = Math.max(0.02 + 0.03 * this.exert * (0.5 + 0.5 * Math.sin(this.breath)), talk * 0.3, ex.pain * 0.2, dead * 0.2);
    n.Jaw.bone.quaternion.setFromAxisAngle(X, jaw);
  }

  /** Only the face (blinks stop, jaw slackens) — used once physics owns the body. */
  updateFace(dt) { this._face(dt, this.n.Head); }
}
