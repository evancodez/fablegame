// Bone-mapped ragdoll for a Mixamo-rigged character, built on Rapier.
//
// Convention: "character space" = the enemy container's local frame at rest pose:
//   +X = character's LEFT, +Y = up, +Z = character's FORWARD.
// Every rigid body's frame is axis-aligned with character space when the skeleton is in its
// rest (T) pose, and its origin sits at the driving bone's origin. That makes joint axes and
// limits intuitive: X = pitch (forward bend is +), Y = yaw/twist, Z = roll.
import * as THREE from 'three';

const DEG = Math.PI / 180;

// ---- collision groups -------------------------------------------------------------------
export const CG_WORLD = 0x0001;
export const CG_RAG = 0x0002; // dynamic ragdoll parts
export const CG_DEBRIS = 0x0004; // casings, magazines
export const CG_KIN_TORSO = 0x0008; // animated (kinematic) torso parts
export const CG_KIN_LIMB = 0x0010; // animated (kinematic) limbs
export const groups = (member, filter) => ((member << 16) | filter) >>> 0;

export const GROUPS_WORLD = groups(CG_WORLD, 0xffff);
export const GROUPS_RAG = groups(CG_RAG, CG_WORLD | CG_RAG | CG_DEBRIS | CG_KIN_TORSO);
export const GROUPS_DEBRIS = groups(CG_DEBRIS, CG_WORLD | CG_RAG | CG_DEBRIS);
export const GROUPS_KIN_TORSO = groups(CG_KIN_TORSO, CG_RAG);
export const GROUPS_KIN_LIMB = groups(CG_KIN_LIMB, 0);

// ---- part definitions -------------------------------------------------------------------
// shape: capsule runs from this bone to `to` bone (radius r), or explicit box/ball in character axes.
// joint.center: Euler XYZ (deg) rotating the T-pose into the middle of the joint's range.
// joint.lim: [x, y, z] half ranges (deg) around the centre, or [[min,max], ...].
// tone: how much residual muscle stiffness the joint holds right after death (scaled & decayed).
const side = (L) => (L ? 1 : -1);
function limb(L) {
  const s = side(L);
  const P = L ? 'Left' : 'Right';
  const p = L ? 'L' : 'R';
  return [
    {
      name: 'upperArm' + p, bone: P + 'Arm', parent: 'chest', mass: 2.3, zone: 'arm' + p,
      shape: { type: 'capsule', to: P + 'ForeArm', r: 0.052 },
      // centre: arm hanging ~55deg below horizontal and a little forward
      joint: { type: 'ball', center: [0, -25 * s, -55 * s], lim: [70, 62, 68], tone: 0.55 },
    },
    {
      name: 'forearm' + p, bone: P + 'ForeArm', parent: 'upperArm' + p, mass: 1.4, zone: 'arm' + p,
      shape: { type: 'capsule', to: P + 'Hand', r: 0.043 },
      // elbow: hinge about character Y in T-pose; flexion swings the forearm forward
      joint: { type: 'hinge', axis: [0, 1, 0], lim: L ? [-145, 0] : [0, 145], tone: 0.5 },
    },
    {
      name: 'hand' + p, bone: P + 'Hand', parent: 'forearm' + p, mass: 0.55, zone: 'arm' + p,
      shape: { type: 'hand', to: P + 'HandMiddle2' },
      joint: { type: 'ball', center: [0, 0, 0], lim: [40, 35, 55], tone: 0.3 },
      angDamp: 4,
    },
    {
      name: 'thigh' + p, bone: P + 'UpLeg', parent: 'pelvis', mass: 8.5, zone: 'leg' + p,
      shape: { type: 'capsule', to: P + 'Leg', r: 0.078 },
      // centre: thigh flexed 35deg forward, slightly abducted
      joint: { type: 'ball', center: [-35, 0, 12 * s], lim: [68, 35, 35], tone: 0.2 },
    },
    {
      name: 'shin' + p, bone: P + 'Leg', parent: 'thigh' + p, mass: 4.2, zone: 'leg' + p,
      shape: { type: 'capsule', to: P + 'Foot', r: 0.056 },
      joint: { type: 'hinge', axis: [1, 0, 0], lim: [0, 148], tone: 0.12 },
    },
    {
      name: 'foot' + p, bone: P + 'Foot', parent: 'shin' + p, mass: 1.2, zone: 'leg' + p,
      shape: { type: 'foot', to: P + 'ToeBase', end: P + 'Toe_End' },
      joint: { type: 'ball', center: [8, 0, 0], lim: [38, 18, 16], tone: 0.2 },
    },
  ];
}

export const PART_DEFS = [
  {
    name: 'pelvis', bone: 'Hips', parent: null, mass: 11, zone: 'abdomen',
    shape: { type: 'box', half: [0.155, 0.095, 0.1], offset: [0, -0.01, 0], round: 0.04 },
  },
  {
    name: 'abdomen', bone: 'Spine', parent: 'pelvis', mass: 10, zone: 'abdomen',
    shape: { type: 'box', half: [0.14, 0.12, 0.095], offset: [0, 0.115, 0.005], round: 0.045 },
    joint: { type: 'ball', center: [8, 0, 0], lim: [26, 22, 18], tone: 0.8 },
  },
  {
    name: 'chest', bone: 'Spine2', parent: 'abdomen', mass: 17, zone: 'chest',
    shape: { type: 'box', half: [0.175, 0.115, 0.115], offset: [0, 0.075, 0.005], round: 0.05 },
    joint: { type: 'ball', center: [10, 0, 0], lim: [28, 24, 20], tone: 0.8 },
  },
  {
    name: 'head', bone: 'Neck', parent: 'chest', mass: 5.5, zone: 'head',
    shape: { type: 'ball', r: 0.118, offset: [0, 0.155, 0.02] },
    joint: { type: 'ball', center: [8, 0, 0], lim: [42, 55, 32], tone: 0.6 },
  },
  ...limb(true),
  ...limb(false),
];

export const PART_INDEX = Object.fromEntries(PART_DEFS.map((d, i) => [d.name, i]));

// Which ragdoll part owns a given bone (walks up the hierarchy until a driven bone is found).
export function buildBoneToPart(bones, prefix = 'mixamorig') {
  const byBone = new Map(PART_DEFS.map((d, i) => [prefix + d.bone, i]));
  const map = new Map();
  for (const b of bones) {
    let n = b;
    while (n && !byBone.has(n.name)) n = n.parent;
    map.set(b.name, n ? byBone.get(n.name) : 0);
  }
  return map;
}

// ---- rig: geometry derived once from the rest pose ----------------------------------------
export class RagdollRig {
  /**
   * @param getRest (boneName) => { pos: Vector3, quat: Quaternion } rest transform in character space (metres)
   */
  constructor(getRest) {
    this.parts = PART_DEFS.map((def) => {
      const rest = getRest(def.bone);
      const colliders = [];
      const sh = def.shape;
      if (sh.type === 'capsule') {
        const to = getRest(sh.to).pos.clone().sub(rest.pos);
        const len = to.length();
        const dir = to.clone().normalize();
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        const half = Math.max(0.01, len / 2 - sh.r * 0.55);
        colliders.push({ type: 'capsule', half, r: sh.r, pos: to.multiplyScalar(0.5), quat: q });
      } else if (sh.type === 'box') {
        colliders.push({ type: 'box', half: sh.half, round: sh.round, pos: new THREE.Vector3(...sh.offset), quat: new THREE.Quaternion() });
      } else if (sh.type === 'ball') {
        colliders.push({ type: 'ball', r: sh.r, pos: new THREE.Vector3(...sh.offset), quat: new THREE.Quaternion() });
      } else if (sh.type === 'hand') {
        // flat palm box, long axis along the arm (character X in T-pose)
        const to = getRest(sh.to).pos.clone().sub(rest.pos);
        const len = to.length() + 0.03;
        colliders.push({ type: 'box', half: [len / 2, 0.024, 0.046], round: 0.016, pos: to.multiplyScalar(0.5 * len / (len - 0.03)), quat: new THREE.Quaternion() });
      } else if (sh.type === 'foot') {
        const toe = getRest(sh.end).pos.clone().sub(rest.pos);
        const h = rest.pos.y; // ankle height above the floor
        const fwd = Math.sign(toe.z) || 1;
        const heel = 0.06;
        const halfY = Math.max(0.03, h * 0.45);
        const halfZ = (Math.abs(toe.z) + heel) / 2;
        colliders.push({
          type: 'box', half: [0.046, halfY, halfZ], round: 0.012,
          pos: new THREE.Vector3(toe.x * 0.5, -h + halfY, fwd * (Math.abs(toe.z) - heel) / 2),
          quat: new THREE.Quaternion(),
        });
      }
      return {
        def,
        index: PART_INDEX[def.name],
        parentIndex: def.parent ? PART_INDEX[def.parent] : -1,
        restPos: rest.pos.clone(),
        restQuat: rest.quat.clone(), // bone world quat at rest (character space)
        restQuatInv: rest.quat.clone().invert(),
        colliders,
      };
    });
    for (const p of this.parts) {
      if (p.parentIndex >= 0) p.anchorInParent = p.restPos.clone().sub(this.parts[p.parentIndex].restPos);
    }
  }
}

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _m = new THREE.Matrix4();

function limitPairs(lim) {
  return lim.map((l) => (Array.isArray(l) ? [l[0] * DEG, l[1] * DEG] : [-l * DEG, l * DEG]));
}

// ---- per-character ragdoll ----------------------------------------------------------------
export class Ragdoll {
  /**
   * @param RAPIER rapier module
   * @param world rapier world
   * @param rig RagdollRig
   * @param bones Map(boneName(without prefix) -> THREE.Object3D)
   * @param owner arbitrary object stored for hit lookups
   */
  constructor(RAPIER, world, rig, bones, owner = null) {
    this.R = RAPIER;
    this.world = world;
    this.rig = rig;
    this.owner = owner;
    this.active = false; // any part dynamic
    this.full = false; // whole body dynamic
    this.tone = 0;
    this.toneScale = 1;
    this.parts = rig.parts.map((rp) => {
      const bone = bones.get(rp.def.bone);
      const rb = world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased()
          .setTranslation(rp.restPos.x, rp.restPos.y + 50, rp.restPos.z) // parked until first sync
          .setLinearDamping(0.05)
          .setAngularDamping(rp.def.angDamp ?? 0.9)
          .setCanSleep(true)
          .setCcdEnabled(false)
      );
      const isTorso = rp.parentIndex < 0 || ['abdomen', 'chest', 'head'].includes(rp.def.name);
      const kinGroups = isTorso ? GROUPS_KIN_TORSO : GROUPS_KIN_LIMB;
      const colliders = rp.colliders.map((c, ci) => {
        let desc;
        if (c.type === 'capsule') desc = RAPIER.ColliderDesc.capsule(c.half, c.r);
        else if (c.type === 'ball') desc = RAPIER.ColliderDesc.ball(c.r);
        else desc = RAPIER.ColliderDesc.roundCuboid(c.half[0] - c.round, c.half[1] - c.round, c.half[2] - c.round, c.round);
        desc
          .setTranslation(c.pos.x, c.pos.y, c.pos.z)
          .setRotation(c.quat)
          .setMass(rp.def.mass / rp.colliders.length)
          .setFriction(0.95)
          .setRestitution(0.02)
          .setCollisionGroups(kinGroups);
        const col = world.createCollider(desc, rb);
        return col;
      });
      return {
        rp, def: rp.def, index: rp.index, bone, rb, colliders, kinGroups,
        dynamic: false,
        joint: null,
        // kinematic tracking for velocity estimation
        pos: new THREE.Vector3(), quat: new THREE.Quaternion(),
        prevPos: new THREE.Vector3(), prevQuat: new THREE.Quaternion(),
        hasPrev: false,
      };
    });

    // joints
    for (const part of this.parts) {
      const { rp } = part;
      if (rp.parentIndex < 0) continue;
      const parent = this.parts[rp.parentIndex];
      const a1 = rp.anchorInParent;
      const a2 = { x: 0, y: 0, z: 0 };
      const jd = rp.def.joint;
      let joint;
      if (jd.type === 'hinge') {
        const ax = { x: jd.axis[0], y: jd.axis[1], z: jd.axis[2] };
        joint = world.createImpulseJoint(RAPIER.JointData.revolute(a1, a2, ax), parent.rb, part.rb, true);
        joint.setLimits(jd.lim[0] * DEG, jd.lim[1] * DEG);
      } else {
        joint = world.createImpulseJoint(RAPIER.JointData.spherical(a1, a2), parent.rb, part.rb, true);
        const center = new THREE.Quaternion().setFromEuler(
          new THREE.Euler(jd.center[0] * DEG, jd.center[1] * DEG, jd.center[2] * DEG, 'XYZ')
        );
        // Offset the parent-side frame by the centre of the range so limits are symmetric and well
        // conditioned: rel = inv(q1*center) * q2 is identity when the child is rotated by `center`
        // relative to the parent, and the limit axes follow the limb at that centre pose.
        joint.setLocalFrame1(a1, center);
        part.jointCenter = center;
        const lims = limitPairs(jd.lim);
        const A = RAPIER.JointAxis;
        joint.rawSet.jointSetLimits(joint.handle, A.AngX, lims[0][0], lims[0][1]);
        joint.rawSet.jointSetLimits(joint.handle, A.AngY, lims[1][0], lims[1][1]);
        joint.rawSet.jointSetLimits(joint.handle, A.AngZ, lims[2][0], lims[2][1]);
      }
      joint.setContactsEnabled(false);
      part.joint = joint;
      part.jointType = jd.type;
      // cap motor torque so "muscle" drives stay plausible (N*m)
      const maxF = part.def.mass > 6 ? 160 : part.def.mass > 3 ? 90 : part.def.mass > 1 ? 40 : 12;
      const A = RAPIER.JointAxis;
      for (const ax of jd.type === 'hinge' ? [A.AngX] : [A.AngX, A.AngY, A.AngZ]) joint.rawSet.jointSetMotorMaxForce(joint.handle, ax, maxF);
    }
    this.root = this.parts[0];
    this.setTone(0);
  }

  // Kinematic targets interpolated across the frame's sub-steps (alpha = fraction of the frame).
  pushKinematicLerp(alpha) {
    for (const p of this.parts) {
      if (p.dynamic) continue;
      _v.copy(p.prevPos).lerp(p.pos, alpha);
      _q.copy(p.prevQuat).slerp(p.quat, alpha);
      p.rb.setNextKinematicTranslation(_v);
      p.rb.setNextKinematicRotation(_q);
    }
  }

  sleepAll() {
    for (const p of this.parts) if (p.dynamic) p.rb.sleep();
  }

  wake() {
    for (const p of this.parts) if (p.dynamic) p.rb.wakeUp();
  }

  // largest linear speed among the simulated parts
  maxSpeed() {
    let m = 0;
    for (const p of this.parts) {
      if (!p.dynamic) continue;
      const v = p.rb.linvel();
      const s = v.x * v.x + v.y * v.y + v.z * v.z;
      if (s > m) m = s;
    }
    return Math.sqrt(m);
  }

  // Sample animated bone transforms -> part targets. Call after world matrices are updated.
  sampleBones() {
    for (const p of this.parts) {
      if (p.dynamic) continue;
      p.prevPos.copy(p.pos);
      p.prevQuat.copy(p.quat);
      p.bone.matrixWorld.decompose(p.pos, _q, _s);
      p.quat.copy(_q).multiply(p.rp.restQuatInv);
      if (!p.hasPrev) {
        p.prevPos.copy(p.pos);
        p.prevQuat.copy(p.quat);
        p.hasPrev = true;
      }
    }
  }

  // Push sampled transforms into kinematic bodies (only needed when something interacts with them).
  pushKinematic(teleport = false) {
    for (const p of this.parts) {
      if (p.dynamic) continue;
      if (teleport) {
        p.rb.setTranslation(p.pos, true);
        p.rb.setRotation(p.quat, true);
      }
      p.rb.setNextKinematicTranslation(p.pos);
      p.rb.setNextKinematicRotation(p.quat);
    }
  }

  // Switch a set of parts (default: all) to dynamic simulation, inheriting animation velocity.
  activate(dt, partNames = null, velScale = 1, bodyVel = null) {
    const R = this.R;
    const set = partNames ? new Set(partNames) : null;
    // The hand-over velocities come from the last two animation samples. They are only trusted as
    // far as a person can move: the body as a whole no faster than a sprint, each part no faster
    // than a limb swings relative to it. (A stale or tiny time step, or an animation that had been
    // skipped for a few frames, used to turn into parts leaving at 8 m/s in every direction.)
    const ok = dt > 1 / 400 && dt < 0.12;
    const inv0 = ok ? velScale / dt : 0;
    let bx = 0, by = 0, bz = 0;
    if (bodyVel) { bx = bodyVel.x; by = bodyVel.y || 0; bz = bodyVel.z; }
    else if (ok && this.root) {
      bx = (this.root.pos.x - this.root.prevPos.x) * inv0;
      by = (this.root.pos.y - this.root.prevPos.y) * inv0;
      bz = (this.root.pos.z - this.root.prevPos.z) * inv0;
    }
    {
      const bl = Math.hypot(bx, by, bz);
      if (bl > 6) { bx *= 6 / bl; by *= 6 / bl; bz *= 6 / bl; }
    }
    // make sure the kinematic ones are where the animation says they are
    for (const p of this.parts) {
      if (p.dynamic) continue;
      p.rb.setTranslation(p.pos, true);
      p.rb.setRotation(p.quat, true);
    }
    for (const p of this.parts) {
      if (p.dynamic) continue;
      if (set && !set.has(p.def.name)) continue;
      p.rb.setBodyType(R.RigidBodyType.Dynamic, true);
      // finite-difference velocities from the animation, relative to the body
      const inv = inv0;
      _v.copy(p.pos).sub(p.prevPos).multiplyScalar(inv);
      if (inv > 0) { _v.x -= bx; _v.y -= by; _v.z -= bz; }
      if (_v.lengthSq() > 3.5 * 3.5) _v.setLength(3.5);
      _v.x += bx; _v.y += by; _v.z += bz;
      p.rb.setLinvel(_v, true);
      _q.copy(p.quat).multiply(_q2.copy(p.prevQuat).invert());
      if (_q.w < 0) { _q.x = -_q.x; _q.y = -_q.y; _q.z = -_q.z; _q.w = -_q.w; }
      _v.set(_q.x, _q.y, _q.z).multiplyScalar(2 * inv);
      if (_v.lengthSq() > 100) _v.setLength(10);
      p.rb.setAngvel(_v, true);
      for (const c of p.colliders) c.setCollisionGroups(GROUPS_RAG);
      p.dynamic = true;
    }
    this.active = true;
    this.full = this.parts.every((p) => p.dynamic);
    if (this.full) {
      // re-anchor joints to the current pose so there is no initial positional error (clavicles etc.)
      for (const p of this.parts) {
        if (!p.joint) continue;
        const parent = this.parts[p.rp.parentIndex];
        _v.copy(p.pos).sub(parent.pos).applyQuaternion(_q.copy(parent.quat).invert());
        if (_v.distanceToSquared(p.rp.anchorInParent) < 0.02 * 0.02 * 25) p.joint.setAnchor1(_v);
      }
    }
  }

  // Residual muscle tone: velocity motors that resist joint motion. tone 0..1
  setTone(tone, scale = 1) {
    this.tone = tone;
    const A = this.R.JointAxis;
    for (const p of this.parts) {
      if (!p.joint) continue;
      const base = p.def.joint.tone ?? 0.3;
      // floor value = passive tissue friction so limbs never swing like frictionless pendulums
      const f = 1.2 + base * tone * 26 * scale;
      // NOTE: rapier 0.21 reports spherical joints as "Generic" on the JS side, so the typed motor
      // helpers are missing; the raw joint-set API works for every joint type.
      const raw = p.joint.rawSet;
      const h = p.joint.handle;
      if (p.jointType === 'hinge') {
        raw.jointConfigureMotorVelocity(h, A.AngX, 0, f);
      } else {
        raw.jointConfigureMotorVelocity(h, A.AngX, 0, f);
        raw.jointConfigureMotorVelocity(h, A.AngY, 0, f);
        raw.jointConfigureMotorVelocity(h, A.AngZ, 0, f);
      }
    }
  }

  // Drive a joint toward a target angle (rad) with a soft position motor (used for spasms / writhing).
  // axis: 0..2 = X/Y/Z of the joint frame (ignored for hinges, which only have their own axis).
  drive(partName, axis, target, stiffness, damping) {
    const p = this.parts[PART_INDEX[partName]];
    if (!p || !p.joint) return;
    const A = this.R.JointAxis;
    const ax = p.jointType === 'hinge' ? A.AngX : A.AngX + axis;
    p.joint.rawSet.jointConfigureMotor(p.joint.handle, ax, target, 0, stiffness, damping);
  }

  part(name) {
    return this.parts[PART_INDEX[name]];
  }

  applyImpulse(partIndex, impulse, point) {
    const p = this.parts[partIndex];
    if (!p.dynamic) return;
    p.rb.applyImpulseAtPoint(impulse, point, true);
  }

  // Keep things sane: clamp runaway velocities (cheap insurance against solver blow-ups).
  clampVelocities(maxLin = 14, maxAng = 22) {
    for (const p of this.parts) {
      if (!p.dynamic || p.rb.isSleeping()) continue;
      const lv = p.rb.linvel();
      const l2 = lv.x * lv.x + lv.y * lv.y + lv.z * lv.z;
      if (l2 > maxLin * maxLin) {
        const k = maxLin / Math.sqrt(l2);
        p.rb.setLinvel({ x: lv.x * k, y: lv.y * k, z: lv.z * k }, true);
      }
      const av = p.rb.angvel();
      const a2 = av.x * av.x + av.y * av.y + av.z * av.z;
      if (a2 > maxAng * maxAng) {
        const k = maxAng / Math.sqrt(a2);
        p.rb.setAngvel({ x: av.x * k, y: av.y * k, z: av.z * k }, true);
      }
    }
  }

  isSleeping() {
    for (const p of this.parts) if (p.dynamic && !p.rb.isSleeping()) return false;
    return true;
  }

  // Precompute the bone chain that has to be walked when writing physics back to the skeleton:
  // every driven bone plus the undriven bones between them (Spine1, clavicles).
  bindSkeleton(rootBone) {
    const partByBone = new Map(this.parts.map((p) => [p.bone, p.index]));
    const needed = new Set();
    for (const p of this.parts) {
      let b = p.bone;
      while (b && b !== rootBone.parent) { needed.add(b); b = b.parent; }
    }
    this.order = [];
    const visit = (bone, parentIdx) => {
      if (!needed.has(bone)) return;
      const idx = this.order.length;
      this.order.push({ bone, parent: parentIdx, part: partByBone.has(bone) ? partByBone.get(bone) : -1, wq: new THREE.Quaternion() });
      for (const c of bone.children) visit(c, idx);
    };
    visit(rootBone, -1);
    this.rootBone = rootBone;
    this._rootParentQ = new THREE.Quaternion();
  }

  // Write simulated transforms back to the skeleton. Animated (non dynamic) bones keep their
  // local rotation, so partial ragdolls (a limp arm on a walking body) work with the same path.
  applyToBones() {
    const parts = this.parts;
    const order = this.order;
    this.rootBone.parent.matrixWorld.decompose(_v2, this._rootParentQ, _s);
    for (let i = 0; i < order.length; i++) {
      const e = order[i];
      const parentQ = e.parent < 0 ? this._rootParentQ : order[e.parent].wq;
      const p = e.part >= 0 ? parts[e.part] : null;
      if (p && p.dynamic) {
        const t = p.rb.translation();
        const r = p.rb.rotation();
        p.pos.set(t.x, t.y, t.z);
        p.quat.set(r.x, r.y, r.z, r.w);
        e.wq.copy(p.quat).multiply(p.rp.restQuat);
        e.bone.quaternion.copy(parentQ).invert().multiply(e.wq);
        if (e.part === 0) {
          _m.copy(e.bone.parent.matrixWorld).invert();
          e.bone.position.copy(p.pos).applyMatrix4(_m);
        }
      } else {
        e.wq.copy(parentQ).multiply(e.bone.quaternion);
      }
    }
  }

  dispose() {
    for (const p of this.parts) this.world.removeRigidBody(p.rb);
  }
}
