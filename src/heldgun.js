// Guns held by full-body characters (enemies, the player's own body): mounts the baked world model
// in the animator's weapon frame and turns a gun that has been let go into a physics object.
import * as THREE from 'three';
import { buildWorldModel, buildWeaponModel } from './gunmodel.js';
import { GROUPS_DEBRIS } from './ragdoll.js';

const V3 = THREE.Vector3;
const cache = new Map();
// where the middle of the firing hand sits, relative to the model's own grip anchor (gun space, metres)
const GRIP_TUNE = {
  rifle: new V3(0, 0.03, -0.012),
  pistol: new V3(0, 0.03, -0.006),
  shotgun: new V3(0, 0.012, -0.01),
};
const MASS = { rifle: 3.4, pistol: 0.9, shotgun: 3.3 };

/** Anchor data of a gun, in the animator's weapon frame (origin at the firing grip, +Z to the muzzle). */
export function gunData(kind, M) {
  let d = cache.get(kind);
  if (d) return d;
  const det = buildWeaponModel(kind, M);
  det.gun.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(det.gun.matrixWorld).invert();
  const P = (o) => new V3().setFromMatrixPosition(o.matrixWorld).applyMatrix4(inv);
  const grip = P(det.parts.gripR);
  grip.x = 0;
  grip.add(GRIP_TUNE[kind]);
  const toFrame = (v) => new V3(-(v.x - grip.x), v.y - grip.y, -(v.z - grip.z));
  d = {
    grip,
    gripL: toFrame(P(det.parts.gripL)),
    magwell: toFrame(P(det.parts.magwell || det.parts.loadPort)),
    muzzle: toFrame(P(det.parts.muzzle)),
    sight: det.parts.sight ? toFrame(P(det.parts.sight)) : new V3(0, 0.16, 0.1),
  };
  // the detailed model was only needed for its anchors
  det.gun.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
  cache.set(kind, d);
  return d;
}

/**
 * Put a world-model gun into a character's hands.
 * Returns { gun, parts: { muzzle, eject, gripR, gripL }, kind, data }.
 */
export function attachGun(anim, kind, M, opts = {}) {
  const d = gunData(kind, M);
  const w = buildWorldModel(kind, M, opts);
  w.gun.rotation.y = Math.PI; // gun space looks down -Z, the weapon frame down +Z
  w.gun.position.set(d.grip.x, -d.grip.y, d.grip.z);
  anim.mount.add(w.gun);
  const anchors = { magwell: d.magwell };
  if (kind === 'pistol') anchors.gripL = d.gripL.clone();
  else anchors.gripL = new V3(0, d.gripL.y - 0.012, Math.min(d.gripL.z, kind === 'shotgun' ? 0.37 : 0.3));
  anim.setWeapon(kind, anchors);
  w.kind = kind;
  w.data = d;
  w.anchors = anchors;
  return w;
}

const _p = new V3(), _q = new THREE.Quaternion(), _s = new V3();

const hidden = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
/** Draw a held gun normally, or only its shadow (first person: the viewmodel is what the eye sees). */
export function gunShadowOnly(held, on) {
  for (const m of held.gun.children) {
    if (!m.isMesh) continue;
    if (!m.userData.mat) m.userData.mat = m.material;
    m.material = on ? hidden : m.userData.mat;
  }
}

/** A gun that has left its owner's hands: falls, tumbles and comes to rest like any other object. */
export class DroppedGun {
  constructor(held, scene, physics, vel = null, audio = null) {
    const R = physics.R;
    this.world = physics.world;
    this.gun = held.gun;
    this.audio = audio;
    this.gun.updateWorldMatrix(true, false);
    this.gun.matrixWorld.decompose(_p, _q, _s);
    scene.add(this.gun);
    this.gun.position.copy(_p);
    this.gun.quaternion.copy(_q);
    this.gun.scale.copy(_s);
    // collider from the model's bounds (gun space)
    const box = new THREE.Box3();
    for (const m of this.gun.children) {
      if (!m.isMesh) continue;
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      box.union(m.geometry.boundingBox);
    }
    const c = box.getCenter(new V3()), h = box.getSize(new V3()).multiplyScalar(0.5 * _s.x);
    c.multiplyScalar(_s.x);
    const body = this.world.createRigidBody(
      R.RigidBodyDesc.dynamic().setTranslation(_p.x, _p.y, _p.z).setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w })
        .setLinearDamping(0.1).setAngularDamping(0.8).setCanSleep(true).setCcdEnabled(true)
    );
    const cd = R.ColliderDesc.cuboid(Math.max(0.012, h.x * 0.8), Math.max(0.02, h.y * 0.62), Math.max(0.04, h.z * 0.94))
      .setTranslation(c.x, c.y, c.z).setMass(MASS[held.kind] || 3).setFriction(0.8).setRestitution(0.12).setCollisionGroups(GROUPS_DEBRIS);
    this.world.createCollider(cd, body);
    if (vel) body.setLinvel({ x: vel.x, y: vel.y, z: vel.z }, true);
    body.setAngvel({ x: (Math.random() - 0.5) * 5, y: (Math.random() - 0.5) * 3, z: (Math.random() - 0.5) * 5 }, true);
    this.body = body;
    this.prevVy = 0;
    this.clattered = 0;
  }

  update() {
    const b = this.body;
    if (b.isSleeping()) return;
    const t = b.translation(), r = b.rotation();
    this.gun.position.set(t.x, t.y, t.z);
    this.gun.quaternion.set(r.x, r.y, r.z, r.w);
    const vy = b.linvel().y;
    if (this.audio && this.clattered < 3 && this.prevVy < -0.9 && vy > this.prevVy * 0.4 && t.y < 0.6) {
      this.audio.playAt('magDrop', this.gun.position, Math.min(1.2, -this.prevVy * 0.3) * (this.clattered ? 0.5 : 1));
      this.clattered++;
    }
    this.prevVy = vy;
  }

  dispose() {
    this.world.removeRigidBody(this.body);
    this.gun.removeFromParent();
  }
}
