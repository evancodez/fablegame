// First-person arms: per-weapon grips (hand frames + contact proxies in gun space), the hand poses
// solved from them, and the handling choreography (reloads, pump, selector, throw) that tells the
// arms where each hand goes every frame. Driven by weapon.js (see ArmsDriver.update).
//
// Every hand target is a wrist frame (see fparms.js handFrame) in the arms' space, which is the
// camera space of the viewmodel. Keys are either glued to the gun ('gun' / 'grip'), or fixed in the
// camera ('cam'); tracks interpolate between them with cubic Hermite position curves (stop keys have
// zero velocity, pass keys keep moving) and eased rotations, so nothing pops.
import * as THREE from 'three';
import { FPArms, handFrame, seatHand, makePose, graspPose, reachPose, proxyBox, proxyCylZ, proxyCapsule, POSES, lerpPose, copyPose, mixDigits, POSE_LEN } from './fparms.js';

const V3 = THREE.Vector3;
const M4 = THREE.Matrix4;
const DEG = Math.PI / 180;
const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const ramp = (t, a, b) => smooth((t - a) / (b - a));

const hf = (palm, fingers, dorsal) => handFrame(palm, fingers, dorsal, new M4());
const trs = (x, y, z, rx = 0, ry = 0, rz = 0) => new M4().compose(new V3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new V3(1, 1, 1));

// pistol grip geometry (mirrors gunmodel.js P9)
const PA = (20.5 * Math.PI) / 180;
const sA = Math.sin(PA), cA = Math.cos(PA);
const pgp = (u, v) => [0.0035 + u * sA + v * cA, -0.0172 - u * cA + v * sA]; // -> [z, y]
const PD = new V3(0, -cA, sA); // the magazine leaves the grip along this

// ================================================================================================
// Grip definitions (gun space). Right = firing hand, left = support hand.
// ================================================================================================
export const GRIPS = {
  rifle: {
    shoulder: { R: [0.168, -0.168, 0.135], L: [-0.168, -0.178, 0.085], adsR: [0.13, -0.158, 0.14], adsL: [-0.17, -0.172, 0.08] },
    pole: { R: [0.62, -0.78, 0.12], L: [-0.55, -0.83, 0.05] },
    R: {
      frame: () => hf([0.0165, -0.093, 0.098], [0, -0.27, -0.96], [1, 0.16, 0.02]),
      seat: { axis: [0, 0.9627, -0.2708], pivot: [0, -0.1, 0.081], angle: [-20, 40] },
      proxies: [
        proxyBox([0, -0.1, 0.081], [0.0153, 0.06, 0.0275], [-0.28, 0, 0], 0.009),
        proxyBox([0, -0.0845, 0.008], [0.0062, 0.0032, 0.032], [0, 0, 0], 0.002), // trigger guard bottom
        proxyBox([0, -0.04, 0.0], [0.0175, 0.03, 0.1], [0, 0, 0], 0.003), // lower receiver
      ],
      thumb: [-0.0195, -0.054, 0.074], // over the top of the grip, on the left side under the selector
      trigger: [0, -0.067, 0.0055],
      index: [0.0262, -0.043, -0.026], // trigger finger laid along the receiver
      selector: [-0.0232, -0.031, 0.053],
      release: [0.0252, -0.0345, -0.036], // magazine release button (right side)
    },
    L: {
      frame: () => hf([-0.012, -0.0225, -0.29], [0.5, 0.42, -0.76], [-0.62, -0.78, -0.05]),
      seat: { axis: [0, 0, 1], pivot: [0, 0, -0.29], angle: [-40, 40] },
      proxies: [proxyCylZ(0, 0, -0.44, -0.106, 0.0236), proxyBox([0, 0.032, -0.27], [0.011, 0.009, 0.17], [0, 0, 0], 0.002)],
      thumb: [-0.0215, 0.009, -0.335],
    },
    // support hand holding a magazine (magazine space = gun space when seated)
    mag: {
      frame: () => hf([-0.0122, -0.135, -0.042], [0, -0.28, -0.96], [-1, 0, 0]),
      seat: { axis: [0, 1, 0.17], pivot: [0, -0.118, -0.068], angle: [-30, 30] },
      proxies: [proxyBox([0, -0.118, -0.068], [0.0112, 0.094, 0.031], [0.17, 0, 0], 0.003)],
    },
    boltCatch: () => hf([-0.031, -0.012, -0.0], [0.1, 0.35, -0.93], [-1, 0.1, 0.1]),
  },

  pistol: {
    shoulder: { R: [0.16, -0.165, 0.1], L: [-0.165, -0.175, 0.07], adsR: [0.125, -0.16, 0.085], adsL: [-0.14, -0.17, 0.06] },
    pole: { R: [0.55, -0.82, 0.12], L: [-0.55, -0.82, 0.1] },
    R: {
      frame: () => {
        const p = pgp(0.047, 0.025);
        return hf([0.0158, p[1], p[0]], [-0.3, -sA, -cA], [1, 0.12, -0.3]);
      },
      seat: { axis: [0, cA, -sA], pivot: [0, pgp(0.058, 0.02)[1], pgp(0.058, 0.02)[0]], angle: [-20, 40] },
      proxies: [
        proxyBox([0, pgp(0.058, 0.02)[1], pgp(0.058, 0.02)[0]], [0.0152, 0.05, 0.0275], [-PA, 0, 0], 0.009),
        proxyBox([0, -0.06, -0.016], [0.0076, 0.0042, 0.036], [0, 0, 0], 0.002),
        proxyBox([0, -0.008, -0.02], [0.0133, 0.022, 0.095], [0, 0, 0], 0.002), // slide + frame
      ],
      thumb: [-0.0205, -0.0205, -0.016],
      trigger: [0, -0.0435, -0.0205],
      index: [0.0215, -0.027, -0.062],
      release: [-0.0178, -0.0405, 0.0138], // thumb on the magazine catch
      stop: [-0.0186, -0.0185, 0.0235], // thumb on the slide-stop paddle
    },
    L: {
      frame: () => hf([-0.0168, -0.072, 0.03], [0.12, -0.6, -0.79], [-1, -0.18, 0.05]),
      seat: { axis: [0, cA, -sA], pivot: [0.008, pgp(0.062, 0.006)[1], pgp(0.062, 0.006)[0]], angle: [-35, 35] },
      proxies: [
        // the firing hand wrapped round the grip
        proxyBox([0.008, pgp(0.062, 0.006)[1], pgp(0.062, 0.006)[0]], [0.025, 0.04, 0.04], [-PA, 0, 0], 0.012),
        proxyBox([0, -0.06, -0.016], [0.0076, 0.0042, 0.036], [0, 0, 0], 0.002),
        proxyBox([0, -0.008, -0.02], [0.0133, 0.022, 0.095], [0, 0, 0], 0.002),
      ],
      thumb: [-0.0215, -0.03, -0.062],
    },
    mag: {
      // palm under the base plate, fingers round the front of the magazine
      frame: () => {
        const p = pgp(0.1093, 0.016);
        return hf([0, p[1] - 0.001 * cA, p[0] + 0.001 * sA], [0, -sA, -cA], [0, -cA, sA]);
      },
      seat: { axis: [0, 0, 1], angle: [-10, 10], slide: [-0.004, 0.004], knuckles: 0 },
      proxies: [proxyBox([0, pgp(0.06, 0.0155)[1], pgp(0.06, 0.0155)[0]], [0.0115, 0.052, 0.0175], [-PA, 0, 0], 0.003)],
    },
    // overhand on the rear of the slide
    slide: () => hf([-0.004, 0.026, 0.04], [0.9, -0.36, 0.2], [-0.36, 0.92, 0.1]),
    slideProxies: [proxyBox([0, -0.002, 0.03], [0.0128, 0.0135, 0.045], [0, 0, 0], 0.002)],
  },

  shotgun: {
    shoulder: { R: [0.168, -0.168, 0.13], L: [-0.168, -0.178, 0.08], adsR: [0.13, -0.158, 0.135], adsL: [-0.17, -0.172, 0.075] },
    pole: { R: [0.62, -0.78, 0.1], L: [-0.55, -0.83, 0.05] },
    R: {
      // palm on the right flank of the stock's wrist, fingers wrapping down and round under it
      frame: () => hf([0.033, -0.046, 0.168], [-0.28, -0.82, -0.5], [1, -0.05, -0.25]),
      seat: { axis: [0, -0.5, 0.86], pivot: [0, -0.04, 0.17], angle: [-12, 12], fwd: [-0.01, 0.01] },
      proxies: [
        proxyBox([0, -0.04, 0.17], [0.0205, 0.036, 0.06], [0.52, 0, 0], 0.012),
        proxyBox([0, -0.0745, 0.075], [0.0065, 0.0045, 0.031], [0, 0, 0], 0.002),
        proxyBox([0, -0.012, 0.03], [0.018, 0.032, 0.09], [0, 0, 0], 0.003),
      ],
      thumb: [-0.019, -0.016, 0.128], // round the left side of the wrist, below the sight line
      trigger: [0, -0.059, 0.0735],
      index: [0.0262, -0.034, 0.03],
    },
    L: {
      parent: 'pump',
      frame: () => hf([-0.0105, -0.049, -0.3], [0.52, 0.36, -0.78], [-0.62, -0.78, -0.05]),
      seat: { axis: [0, 0, 1], pivot: [0, -0.0275, -0.3], angle: [-40, 40] },
      proxies: [proxyCylZ(0, -0.0275, -0.395, -0.205, 0.0228), proxyCylZ(0, 0, -0.54, -0.1, 0.0125)],
      thumb: [-0.0235, -0.012, -0.345],
    },
    // a shell held at the fingertips (shell space: axis along -Z, centred)
    shell: {
      frame: () => hf([0.0, -0.022, 0.062], [0, 0.1, -1], [0, -1, 0.1]),
      seat: { axis: [0, 0, 1], pivot: [0, 0, 0], angle: [-25, 25], knuckles: 0 },
      proxies: [proxyCylZ(0, 0, -0.0295, 0.0295, 0.0112)],
    },
  },
};

// ================================================================================================
// Keyframe tracks
// ================================================================================================
const _p = [new V3(), new V3(), new V3(), new V3()];
const _q0 = new THREE.Quaternion(), _q1 = new THREE.Quaternion();
const _s = new V3();
const _mA = new M4();
const _mB = new M4();
const _mC = new M4();

// scalar 0..1 easing between two keys: zero slope at stop keys, unit slope at pass keys
function ease(u, pass0, pass1) {
  const m0 = pass0 ? 1 : 0, m1 = pass1 ? 1 : 0;
  const u2 = u * u, u3 = u2 * u;
  return (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) + (u3 - u2) * m1;
}

// ================================================================================================
// Driver
// ================================================================================================
export class ArmsDriver {
  constructor(weapon, look) {
    this.w = weapon;
    this.arms = new FPArms({ look });
    this.root = this.arms.root;
    this.kinds = {};
    this.time = 0;
    this.Gm = new M4(); // gun -> arms space
    this.out = [new M4(), new M4()]; // last output wrist frames [right, left]
    this.snap = [null, null]; // { m, t, dur } blend-from snapshots
    this.onTrig = 0;
    this.sinceShot = 10;
    this.selT = 1; // selector flick timer
    this.throwS = null;
    this.held = null; // object in the left hand
    this._pose = new Float32Array(POSE_LEN);
    this._pose2 = new Float32Array(POSE_LEN);
    this._shL = new V3();
    this._shR = new V3();
    this._phase = '';
    this._lastKind = null;
    this.enabled = true;
  }

  // ---- per-weapon setup (poses are solved once) ------------------------------------------------
  kit(kind) {
    if (this.kinds[kind]) return this.kinds[kind];
    const G = GRIPS[kind];
    const K = { G };
    // firing hand
    const seat = (g, side) => (g.seat ? seatHand(g.frame(), g.proxies, side, g.seat) : g.frame());
    K.gripR = seat(G.R, 1);
    const base = makePose({ fingers: [40, 45, 25], thumb: [10, 0, 0, 10, 10] });
    graspPose(base, G.R.proxies, K.gripR, 1, { digits: [2, 3, 4] });
    reachPose(base, 0, G.R.thumb, K.gripR, 1, { avoid: G.R.proxies });
    K.R = {};
    K.R.indexed = copyPose(new Float32Array(POSE_LEN), base);
    reachPose(K.R.indexed, 1, G.R.index, K.gripR, 1, { avoid: G.R.proxies, tip: true });
    K.R.trigger = copyPose(new Float32Array(POSE_LEN), base);
    reachPose(K.R.trigger, 1, G.R.trigger, K.gripR, 1, { avoid: G.R.proxies.slice(1) });
    if (G.R.selector) {
      K.R.selector = copyPose(new Float32Array(POSE_LEN), K.R.indexed);
      reachPose(K.R.selector, 0, G.R.selector, K.gripR, 1, {});
    }
    if (G.R.release) {
      K.R.release = copyPose(new Float32Array(POSE_LEN), K.R.indexed);
      reachPose(K.R.release, kind === 'pistol' ? 0 : 1, G.R.release, K.gripR, 1, { tip: kind !== 'pistol' });
    }
    if (G.R.stop) {
      K.R.stop = copyPose(new Float32Array(POSE_LEN), K.R.indexed);
      reachPose(K.R.stop, 0, G.R.stop, K.gripR, 1, { tip: false });
    }
    // support hand
    K.gripL = seat(G.L, -1);
    K.parentL = G.L.parent || null;
    const bl = makePose({ fingers: [30, 40, 20], thumb: [0, 0, 0, 5, 5] });
    graspPose(bl, G.L.proxies, K.gripL, -1, { digits: [1, 2, 3, 4] });
    if (G.L.thumb) reachPose(bl, 0, G.L.thumb, K.gripL, -1, { avoid: G.L.proxies });
    K.L = { grip: bl };
    K.L.open = lerpPose(new Float32Array(POSE_LEN), bl, POSES.open, 0.65);
    // magazine / shell in the support hand
    if (G.mag) {
      K.handInMag = seat(G.mag, -1);
      K.magInHand = K.handInMag.clone().invert();
      const mp = makePose({ fingers: [20, 30, 20], thumb: [10, 10, 0, 10, 10] });
      graspPose(mp, G.mag.proxies, K.handInMag, -1, { digits: [1, 2, 3, 4, 0] });
      K.L.mag = mp;
      K.L.magOpen = lerpPose(new Float32Array(POSE_LEN), mp, POSES.open, 0.55);
    }
    if (G.shell) {
      K.handInShell = seat(G.shell, -1);
      K.shellInHand = K.handInShell.clone().invert();
      const sp = makePose({ fingers: [30, 30, 20], ring: [70, 80, 50], pinky: [75, 80, 50], thumb: [20, 20, 0, 10, 10] });
      graspPose(sp, G.shell.proxies, K.handInShell, -1, { digits: [1, 2, 0] });
      K.L.shell = sp;
    }
    if (G.boltCatch) {
      K.boltCatch = G.boltCatch();
      K.L.flat = lerpPose(new Float32Array(POSE_LEN), POSES.flat, POSES.relax, 0.3);
    }
    if (G.slide) {
      K.slide = G.slide();
      const sp = makePose({ fingers: [10, 20, 10], thumb: [0, 0, 0, 5, 5] });
      graspPose(sp, G.slideProxies, K.slide, -1, { digits: [1, 2, 3, 4, 0] });
      K.L.slide = sp;
    }
    K.L.relax = POSES.relax;
    K.L.grenade = makePose({ fingers: [30, 40, 25], thumb: [20, 20, 0, 15, 15] });
    graspPose(K.L.grenade, [proxyCapsule([0, -0.042, -0.064], [0, -0.042, -0.064], 0.031)], new M4(), -1, { digits: [1, 2, 3, 4, 0] });
    this.kinds[kind] = K;
    return K;
  }

  // ---- helpers -----------------------------------------------------------------------------------
  /** blend the given hand from where it is now over `dur` seconds */
  blendFrom(side, dur = 0.2) {
    const i = side > 0 ? 0 : 1;
    this.snap[i] = { m: this.out[i].clone(), t: 0, dur };
  }

  // base grip frame of a hand in arms space
  grip(side, out) {
    const K = this.K;
    if (side > 0) return out.multiplyMatrices(this.Gm, K.gripR);
    if (K.parentL) {
      const p = this.w.parts[K.parentL];
      return out.multiplyMatrices(this.Gm, p.matrix).multiply(K.gripL);
    }
    return out.multiplyMatrices(this.Gm, K.gripL);
  }

  // hand frame of a key
  keyFrame(k, out) {
    if (k.at === 'grip') return this.grip(-1, out);
    if (k.at === 'gun') return out.multiplyMatrices(this.Gm, k.m);
    return out.copy(k.m);
  }

  // evaluate a key track at time t -> out matrix + pose (in place)
  track(keys, t, out, pose) {
    let i = 0;
    while (i < keys.length - 2 && t >= keys[i + 1].t) i++;
    const k0 = keys[Math.max(0, i - 1)], k1 = keys[i], k2 = keys[i + 1], k3 = keys[Math.min(keys.length - 1, i + 2)];
    const dt = Math.max(1e-4, k2.t - k1.t);
    const u = clamp((t - k1.t) / dt, 0, 1);
    this.keyFrame(k0, _mA);
    _p[0].setFromMatrixPosition(_mA);
    this.keyFrame(k1, _mB);
    _p[1].setFromMatrixPosition(_mB);
    _q0.setFromRotationMatrix(_mB);
    this.keyFrame(k2, _mC);
    _p[2].setFromMatrixPosition(_mC);
    _q1.setFromRotationMatrix(_mC);
    this.keyFrame(k3, _mA);
    _p[3].setFromMatrixPosition(_mA);
    // Hermite position: tangents from neighbours at pass keys, zero at stop keys
    const m1 = new V3(), m2 = new V3();
    if (k1.pass && k0 !== k1) m1.subVectors(_p[2], _p[0]).divideScalar(Math.max(1e-4, k2.t - k0.t)).multiplyScalar(dt);
    if (k2.pass && k3 !== k2) m2.subVectors(_p[3], _p[1]).divideScalar(Math.max(1e-4, k3.t - k1.t)).multiplyScalar(dt);
    const u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
    _s.set(0, 0, 0).addScaledVector(_p[1], h00).addScaledVector(m1, h10).addScaledVector(_p[2], h01).addScaledVector(m2, h11);
    const e = ease(u, k1.pass, k2.pass);
    _q0.slerp(_q1, clamp(e, 0, 1));
    out.compose(_s, _q0, _one);
    if (pose) {
      const a = k1.pose || pose, b = k2.pose || a;
      lerpPose(pose, a, b, clamp(e, 0, 1));
    }
    return out;
  }

  // ---- reload tracks (built per weapon / variant, cached) ---------------------------------------
  magKey(t, x, y, z, rx, ry, rz, pose, pass = false) {
    return { t, at: 'gun', m: trs(x, y, z, rx, ry, rz).multiply(this.K.handInMag), pose, pass, mag: true };
  }

  reloadTrack(kind, empty) {
    const K = this.K;
    const key = 'reload' + (empty ? 'E' : 'T');
    if (K[key]) return K[key];
    const L = K.L;
    const R = this.w.def.reload;
    const cam = (t, p, f, d, pose, pass = false) => ({ t, at: 'cam', m: hf(p, f, d), pose, pass });
    const grip = (t, pass = false) => ({ t, at: 'grip', pose: L.grip, pass });
    const pouch = (t, pose, pass = false) => cam(t, [-0.05, -0.5, -0.16], [0.15, 0.95, -0.25], [-0.9, 0.1, 0.4], pose, pass);
    let keys;
    if (kind === 'rifle') {
      const seat = R.in;
      const ins = [
        this.magKey(seat - 0.36, -0.012, -0.085, 0.026, 0.22, 0.05, -0.12, L.mag, true),
        this.magKey(seat - 0.16, 0, -0.024, 0.003, 0.045, 0, 0, L.mag),
        this.magKey(seat, 0, 0, 0, 0, 0, 0, L.mag),
        this.magKey(seat + 0.1, 0, 0.0015, 0, 0, 0, 0, L.mag),
      ];
      if (!empty) {
        keys = [
          grip(0),
          this.magKey(0.26, 0, -0.012, 0.004, 0.03, 0, 0, L.magOpen),
          this.magKey(0.42, 0, 0, 0, 0, 0, 0, L.mag),
          this.magKey(R.out, 0, -0.03, 0.002, 0.03, 0, 0, L.mag, true),
          this.magKey(R.out + 0.12, -0.03, -0.17, 0.05, 0.45, 0.1, -0.2, L.mag, true),
          pouch(0.84, L.mag),
          pouch(0.94, L.mag),
          ...ins,
          { ...this.magKey(seat + 0.26, 0, -0.03, 0.006, 0, 0, 0, L.magOpen, true) },
          grip(seat + 0.52),
          grip(this.w.def.reload.time),
        ];
      } else {
        const bc = K.boltCatch;
        keys = [
          grip(0),
          cam(0.2, [-0.06, -0.3, -0.36], [0.2, 0.8, -0.55], [-0.95, 0.2, 0.2], L.relax, true),
          pouch(0.48, L.relax),
          pouch(0.66, L.mag),
          ...ins,
          { t: seat + 0.26, at: 'gun', m: trs(-0.012, -0.04, 0.03).multiply(bc), pose: L.flat, pass: true },
          { t: R.bolt - 0.09, at: 'gun', m: bc, pose: L.flat },
          { t: R.bolt, at: 'gun', m: trs(0.0035, 0.0, 0).multiply(bc), pose: L.flat },
          { t: R.bolt + 0.12, at: 'gun', m: trs(-0.03, -0.025, 0.0).multiply(bc), pose: L.relax, pass: true },
          grip(R.bolt + 0.42),
          grip(this.w.def.reload.timeEmpty),
        ];
      }
    } else if (kind === 'pistol') {
      const seat = R.in;
      const D = (d, pose, t, pass = false, tilt = 0) => this.magKey(t, PD.x * d - tilt * 0.06, PD.y * d, PD.z * d, tilt * 0.4, tilt * 0.2, -tilt * 0.5, pose, pass);
      const ins = [D(0.085, L.mag, seat - 0.32, true, 1), D(0.03, L.mag, seat - 0.12), D(0, L.mag, seat), D(-0.002, L.mag, seat + 0.08)];
      keys = [
        grip(0),
        cam(0.13, [-0.07, -0.26, -0.3], [0.2, -0.6, -0.75], [-0.9, -0.1, 0.4], L.relax, true),
        pouch(0.36, L.relax),
        pouch(0.47, L.mag),
        ...ins,
      ];
      // empty: the support hand returns at once and the firing thumb drops the slide stop
      // (an overhand rack sweeps the forearm across the whole view in first person)
      if (!empty) keys.push(grip(seat + 0.34), grip(R.time));
      else keys.push(grip(Math.min(seat + 0.34, R.bolt - 0.04)), grip(R.timeEmpty));
    }
    K[key] = keys;
    return keys;
  }

  // ---- main update (called by Weapon.update after the gun pose is set) --------------------------
  update(dt, rdt) {
    const w = this.w;
    const kind = w.kind;
    this.K = this.kit(kind);
    const K = this.K;
    const G = K.G;
    this.time += dt;
    if (this._lastKind !== kind) {
      // weapon changed while out of view: glide into the new grips
      if (this._lastKind) {
        this.blendFrom(1, 0.16);
        this.blendFrom(-1, 0.16);
      }
      this._lastKind = kind;
      this._phase = '';
      this.drop();
    }
    w.view.updateMatrix();
    this.Gm.copy(w.view.matrix);
    if (w.parts.pump) w.parts.pump.updateMatrix();

    // ---- shoulders: weapon stance, ADS, and a share of the recoil / bob carried by the body
    const aS = smooth(w.ads);
    const S = G.shoulder;
    const kp = w.kickPos.x;
    for (const side of [1, -1]) {
      const a = this.arms.arm(side);
      const h = side > 0 ? S.R : S.L, ad = side > 0 ? S.adsR : S.adsL;
      a.shoulder.set(lerp(h[0], ad[0], aS), lerp(h[1], ad[1], aS), lerp(h[2], ad[2], aS));
      a.shoulder.x += kp.x * 0.35;
      a.shoulder.y += kp.y * 0.35 - w.switching * 0.05;
      a.shoulder.z += kp.z * 0.55 + (side > 0 ? 0.02 : -0.01) * w.sprint;
      const pl = side > 0 ? G.pole.R : G.pole.L;
      a.pole.set(pl[0], pl[1], pl[2]);
    }

    // ---- right hand: always on the grip; the fingers do the work
    this.grip(1, this.out[0]);
    const PR = this._pose;
    const reloading = w.reloadT >= 0;
    this.sinceShot += dt;
    const wantT = !reloading && w._switchPhase === 0 && w.sprint < 0.3 && !w._melee && (w.trigger || w.ads > 0.55 || this.sinceShot < 0.45) ? 1 : 0;
    this.onTrig += (wantT - this.onTrig) * (1 - Math.exp(-dt * (wantT ? 32 : 9)));
    lerpPose(PR, K.R.indexed, K.R.trigger, smooth(this.onTrig));
    // squeeze: the trigger finger's middle and last joints close a little more
    const sq = w.trigPull * this.onTrig;
    PR[(1 * 3 + 1) * 3] -= sq * 9 * DEG;
    PR[(1 * 3 + 2) * 3] -= sq * 6 * DEG;
    // selector flick (rifle): the thumb rides up onto the lever and back
    if (K.R.selector && this.selT < 1) {
      this.selT = Math.min(1, this.selT + dt / 0.32);
      const k = ramp(this.selT, 0, 0.35) * (1 - ramp(this.selT, 0.6, 1));
      mixDigits(PR, K.R.selector, [0], k);
    }
    // magazine release
    if (reloading && K.R.release && w.def.reload.type === 'mag') {
      const R = w.def.reload;
      const t = w.reloadT;
      let k = 0;
      if (kind === 'pistol') k = ramp(t, 0.04, R.out - 0.08) * (1 - ramp(t, R.out + 0.05, R.out + 0.25));
      else if (w.reloadEmpty) k = ramp(t, R.out - 0.22, R.out - 0.06) * (1 - ramp(t, R.out + 0.05, R.out + 0.25));
      if (k > 0) mixDigits(PR, K.R.release, [kind === 'pistol' ? 0 : 1], k);
      if (K.R.stop && w.reloadEmpty) {
        const ks = ramp(t, R.bolt - 0.22, R.bolt - 0.03) * (1 - ramp(t, R.bolt + 0.03, R.bolt + 0.2));
        if (ks > 0) mixDigits(PR, K.R.stop, [0], ks);
      }
    }

    // ---- left hand
    const PL = this._pose2;
    const outL = this.out[1];
    let holdMag = false;
    let holdShell = null;
    let holdGrenade = false;
    const phase = w.reloadPhase;
    if (this.throwS) {
      holdGrenade = this._throw(dt, outL, PL);
    } else if (reloading && w.def.reload.type === 'mag') {
      const keys = this.reloadTrack(kind, w.reloadEmpty);
      this.track(keys, w.reloadT, outL, PL);
      // what the hand carries
      const R = w.def.reload;
      const t = w.reloadT;
      if (kind === 'rifle') {
        holdMag = w.reloadEmpty ? t >= 0.56 && t < R.in + 0.0 : (t >= 0.42 && t < R.in);
      } else {
        holdMag = t >= 0.42 && t < R.in;
      }
    } else if (reloading && w.def.reload.type === 'shell') {
      holdShell = this._shellReload(dt, outL, PL, phase);
    } else {
      this.grip(-1, outL);
      copyPose(PL, K.L.grip);
    }
    if (phase !== this._phase) this._phase = phase;

    // ---- snapshot blends (cancelled reloads, weapon changes)
    for (let i = 0; i < 2; i++) {
      const s = this.snap[i];
      if (!s) continue;
      s.t += dt;
      const k = smooth(s.t / s.dur);
      if (k >= 1) {
        this.snap[i] = null;
        continue;
      }
      const o = this.out[i];
      o.decompose(_s, _q1, _p[0]);
      s.m.decompose(_p[1], _q0, _p[0]);
      _p[1].lerp(_s, k);
      _q0.slerp(_q1, k);
      o.compose(_p[1], _q0, _one);
    }

    // ---- held objects
    this._hold(holdMag ? 'mag' : holdShell || (holdGrenade ? 'grenade' : null));

    // ---- solve
    this.arms.setTarget(1, this.out[0]);
    this.arms.setTarget(-1, this.out[1]);
    const rate = 1 - Math.exp(-dt * 30);
    lerpPose(this.arms.right.pose, this.arms.right.pose, PR, rate);
    lerpPose(this.arms.left.pose, this.arms.left.pose, PL, rate);
    this.arms.update(dt);
  }

  // shell-by-shell loading: the support hand fetches each shell from below and thumbs it in
  _shellReload(dt, out, pose, phase) {
    const w = this.w;
    const K = this.K;
    const R = w.def.reload;
    const supply = this._supply || (this._supply = hf([-0.05, -0.36, -0.22], [0.35, 0.8, -0.5], [-0.85, 0.2, 0.45]));
    if (phase !== this._phase) {
      if (phase === 'in' || phase === 'rack' || phase === 'out') this.blendFrom(-1, phase === 'in' ? R.in * 0.9 : phase === 'rack' ? 0.13 : R.out * 0.8);
    }
    if (phase === 'shell') {
      const t = w._phaseT;
      const t1 = R.insert * 0.5;
      const t2 = R.insert + 0.05;
      if (t < t1) {
        // up from the supply to where the shell meets the port path
        this._shellPose(t1, _mB);
        _mB.premultiply(this.Gm).multiply(K.handInShell);
        const k = smooth(t / t1);
        supply.decompose(_p[0], _q0, _s);
        _mB.decompose(_p[1], _q1, _s);
        _p[0].lerp(_p[1], k);
        _q0.slerp(_q1, k);
        out.compose(_p[0], _q0, _one);
        copyPose(pose, K.L.shell);
        return 'shell';
      }
      if (t < t2) {
        this._shellPose(t, _mB);
        out.multiplyMatrices(this.Gm, _mB).multiply(K.handInShell);
        copyPose(pose, K.L.shell);
        // the thumb follows the shell home
        mixDigits(pose, POSES.flat, [0], ramp(t, R.insert - 0.06, R.insert) * 0.6);
        return 'shellGun';
      }
      // back down for the next one
      this._shellPose(t2, _mB);
      _mB.premultiply(this.Gm).multiply(K.handInShell);
      const k = smooth((t - t2) / Math.max(0.05, R.shell - t2));
      _mB.decompose(_p[0], _q0, _s);
      supply.decompose(_p[1], _q1, _s);
      _p[0].lerp(_p[1], k);
      _q0.slerp(_q1, k);
      out.compose(_p[0], _q0, _one);
      lerpPose(pose, K.L.shell, K.L.relax, ramp(k, 0, 0.4) * (1 - ramp(k, 0.7, 1)));
      return k > 0.75 ? 'shell' : null;
    }
    if (phase === 'in') {
      out.copy(supply);
      copyPose(pose, K.L.shell);
      return w._phaseT > R.in * 0.6 ? 'shell' : null;
    }
    this.grip(-1, out);
    copyPose(pose, K.L.grip);
    return null;
  }

  // the shell's pose in gun space during a 'shell' step (same path as weapon.js used to animate)
  _shellPose(t, out) {
    const R = this.w.def.reload;
    const a = ramp(t, 0, R.insert * 0.72);
    const b = ramp(t, R.insert * 0.62, R.insert);
    const c = ramp(t, R.insert, R.insert + 0.11);
    const x = lerp(-0.05, 0, a);
    const y = lerp(lerp(lerp(-0.2, -0.07, a), -0.038, b), -0.0275, c);
    const z = lerp(lerp(lerp(0.04, -0.03, a), -0.038, b), -0.112, c);
    return out.compose(_p[3].set(x, y, z), _q0.setFromEuler(new THREE.Euler(lerp(lerp(0.9, 0.3, a), 0.12, b) * (1 - c), 0, lerp(-0.5, 0, a))), _one);
  }

  // put the spare magazine / shell / grenade into the support hand (or back on the gun)
  _hold(what) {
    const w = this.w;
    const sp = w.slot.spare;
    const sock = this.arms.left.socket;
    if (what === 'mag' || what === 'shell') {
      if (sp.parent !== sock) sock.add(sp);
      const m = what === 'mag' ? this.K.magInHand : this.K.shellInHand;
      m.decompose(sp.position, sp.quaternion, sp.scale);
      sp.visible = true;
    } else if (sp.parent === sock) {
      w.gun.add(sp);
      if (what !== 'shellGun') sp.visible = false;
    }
    if (what === 'grenade' || this.grenade) {
      const g = this._grenade(this.throwS ? this.throwS.kind : 'frag');
      g.visible = what === 'grenade';
    }
    // the magazine in the gun is the one in the hand while it is being handled
    if (w.parts.mag && w.reloadT >= 0 && w.def.reload.type === 'mag') {
      w.parts.mag.visible = !w.slot.magOut && !(what === 'mag');
    }
  }

  drop() {
    for (const k of Object.keys(this.kinds)) void k;
    const sock = this.arms.left.socket;
    for (const s of Object.values(this.w.slots)) if (s.spare.parent === sock) s.gun.add(s.spare);
  }

  /** a shot: the trigger finger is busy for a moment and the recoil flares the elbows a little */
  shot(R) {
    this.sinceShot = 0;
    const k = R ? Math.min(2.5, (R.kickPitch ? R.kickPitch[0] : 2) * 0.5) : 1;
    this.arms.right.phiV += (0.6 + Math.random() * 0.6) * k;
    this.arms.left.phiV -= (0.4 + Math.random() * 0.5) * k;
  }

  // a grenade for the support hand (built once per kind)
  _grenade(kind) {
    this._gren = this._gren || {};
    if (!this._gren[kind]) {
      const g = new THREE.Group();
      g.name = 'grenade-' + kind;
      const body = new THREE.MeshStandardMaterial({ color: kind === 'frag' ? 0x3b4030 : kind === 'flash' ? 0x2c2e30 : 0x4a4d40, roughness: 0.6, metalness: 0.2 });
      const metal = new THREE.MeshStandardMaterial({ color: 0x8a8a80, roughness: 0.35, metalness: 0.9 });
      let geo;
      if (kind === 'frag') {
        const pts = [];
        for (let i = 0; i <= 12; i++) {
          const a = -Math.PI / 2 + (i / 12) * Math.PI;
          pts.push(new THREE.Vector2(Math.cos(a) * 0.029 * (1 - 0.08 * Math.sin(a)), Math.sin(a) * 0.034));
        }
        geo = new THREE.LatheGeometry(pts, 20);
      } else {
        geo = new THREE.CylinderGeometry(0.021, 0.021, 0.11, 18);
      }
      const m = new THREE.Mesh(geo, body);
      const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.009, 0.022, 10), metal);
      fuse.position.y = kind === 'frag' ? 0.04 : 0.064;
      const lever = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.07, 0.004), metal);
      lever.position.set(0, kind === 'frag' ? 0.012 : 0.03, 0.03);
      lever.rotation.x = 0.12;
      g.add(m, fuse, lever);
      g.traverse((o) => { if (o.isMesh) { o.frustumCulled = false; o.castShadow = false; } });
      // in the support hand: in front of the palm, fuse towards the thumb
      g.position.set(0, -0.042, -0.064);
      g.rotation.set(0, 0, -Math.PI / 2);
      g.visible = false;
      this.arms.left.socket.add(g);
      this._gren[kind] = g;
    }
    for (const k of Object.keys(this._gren)) if (k !== kind) this._gren[k].visible = false;
    this.grenade = this._gren[kind];
    return this.grenade;
  }

  // ---- grenade throw -------------------------------------------------------------------------------
  startThrow(kind, dur) {
    const cam = (t, p, f, d, pose, pass = false) => ({ t, at: 'cam', m: hf(p, f, d), pose, pass });
    const K = this.K || this.kit(this.w.kind);
    const L = K.L;
    const r = dur.release;
    this.throwS = {
      kind, t: 0, dur: dur.total, release: r, released: false,
      keys: [
        { t: 0, at: 'grip', pose: L.grip },
        cam(r * 0.26, [-0.1, -0.3, -0.3], [0.1, -0.5, -0.86], [-0.95, 0.2, 0.1], L.relax, true),
        cam(r * 0.5, [-0.06, -0.5, -0.16], [0.15, 0.95, -0.25], [-0.9, 0.1, 0.4], L.relax),
        cam(r * 0.64, [-0.06, -0.5, -0.16], [0.15, 0.95, -0.25], [-0.9, 0.1, 0.4], L.grenade),
        cam(r * 0.88, [-0.25, -0.02, -0.06], [0.2, 0.5, -0.84], [-0.9, 0.3, -0.3], L.grenade),
        cam(r, [-0.11, 0.07, -0.44], [0.1, 0.3, -0.95], [-0.7, 0.7, 0.1], L.grenade, true),
        cam(r + 0.1, [-0.04, -0.12, -0.48], [0.15, -0.5, -0.85], [-0.6, 0.6, -0.4], L.open, true),
        cam(r + 0.24, [-0.08, -0.32, -0.34], [0.2, -0.6, -0.75], [-0.9, -0.1, 0.4], L.relax, true),
        { t: dur.total, at: 'grip', pose: L.grip },
      ],
    };
  }

  _throw(dt, out, pose) {
    const T = this.throwS;
    T.t += dt;
    this.track(T.keys, T.t, out, pose);
    if (T.t >= T.dur) this.throwS = null;
    return T.t > T.release * 0.55 && T.t < T.release;
  }

  /** world position of the support hand's palm (for spawning a thrown object) */
  palmWorld(out = new V3()) {
    const s = this.arms.left.socket;
    s.updateWorldMatrix(true, false);
    return out.set(0.0, -0.03, -0.055).applyMatrix4(s.matrixWorld);
  }
}

const _one = new V3(1, 1, 1);
