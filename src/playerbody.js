// The player's own body: the same generated human and procedural animation the enemies use, driven
// by the first-person controller. Seen in third person, shadow-only in first person, and always the
// thing other people's bullets are tested against.
import * as THREE from 'three';
import { Character, playerLook } from './human.js';
import { HumanAnimator } from './humananim.js';
import { attachGun, gunShadowOnly, DroppedGun } from './heldgun.js';
import { Ragdoll } from './ragdoll.js';
import { readHits, dripOf, ragdollRig } from './enemy.js';
import { WEAPON_ORDER, WEAPONS } from './weapondefs.js';

const V3 = THREE.Vector3;
const rnd = (a, b) => a + Math.random() * (b - a);
const sat = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const _v = new V3(), _v2 = new V3(), _v3 = new V3(), _v4 = new V3();
// how far the weapon reaches in front of the shoulder (m): beyond a wall closer than this it is pulled in
const REACH = { rifle: 1.02, shotgun: 1.08, pistol: 0.72 };

// a small fragmentation grenade for the throwing hand (wrist frame of the left hand: +X to the fingers, -Y palm)
function grenadeModel() {
  const g = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({ color: 0x3b4030, roughness: 0.6, metalness: 0.15 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x77786f, roughness: 0.35, metalness: 0.8 });
  const b = new THREE.Mesh(new THREE.SphereGeometry(0.03, 14, 10), body);
  b.scale.set(1, 1.18, 1);
  const top = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.014, 0.022, 10), metal);
  top.position.y = 0.04;
  const spoon = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.06, 0.012), metal);
  spoon.position.set(0.022, 0.018, 0); spoon.rotation.z = -0.25;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.01, 0.0018, 6, 14), metal);
  ring.position.set(-0.016, 0.048, 0); ring.rotation.y = Math.PI / 2;
  for (const m of [b, top, spoon, ring]) { m.castShadow = true; g.add(m); }
  g.rotation.set(0, 0, -Math.PI / 2); // grenade axis across the palm
  g.position.set(0.062, -0.038, -0.004);
  g.visible = false;
  return g;
}

export class PlayerBody {
  constructor({ assets, proxy, gfx, physics, blood, audio, materials, player }) {
    this.gfx = gfx;
    this.physics = physics;
    this.blood = blood;
    this.audio = audio;
    this.player = player;
    this.proxy = proxy;
    this.materials = materials;
    const look = playerLook();
    look.scale = 1;
    const ch = (this.character = new Character(assets, look, { noise: gfx.noiseTex, uTime: blood.uTime }));
    gfx.scene.add(ch.root);
    const A = (this.anim = new HumanAnimator(ch, { weapon: 'rifle' }));
    A.expression.anger = 0.45;
    this.guns = {};
    for (const kind of WEAPON_ORDER) this.guns[kind] = attachGun(A, kind, materials, { suppressed: !!WEAPONS[kind].suppressed });
    this.kind = null;
    this.firstPerson = true;
    this.dead = false;
    this.dropped = null;
    this.stepCb = null;
    // blood system owner interface
    this.alive = true;
    this.isRagdoll = false;
    this.bleedScale = 0.6;
    this.velocity = player.vel;
    this.settleTime = 0;
    this.disposed = false;
    this._hits = [];
    // hooks the lead may set: floor height for the feet (stairs) and a ray test for the weapon vs walls
    this.groundAt = null;   // (x, z, y) => height
    this.rayDist = null;    // (origin, dir, max) => distance to the first solid surface (or >= max)
    this.onThrowRelease = null; this.onMeleeHit = null;
    this.fireT = 9;
    this._lastDt = 1 / 60;
    this.grenade = grenadeModel();
    ch.bones.get('LeftHand').add(this.grenade);
    A.readyRate = 14;
    A.onAction = (name, ev) => {
      if (name === 'throw' && ev === 'release' && this.onThrowRelease) this.onThrowRelease(this.grenadeWorldPos(new V3()));
      if (name === 'melee' && ev === 'hit' && this.onMeleeHit) this.onMeleeHit();
    };
    this.setWeapon('rifle');
    A.pos.copy(player.pos);
    A.yaw = A.aimYaw = player.yaw + Math.PI;
    A.snapFeet();
    A.update(1 / 60);
    ch.root.updateMatrixWorld(true);
    this._makeRagdoll();
    this.setFirstPerson(true);
  }

  _makeRagdoll() {
    if (this.ragdoll) this.ragdoll.dispose();
    this.ragdoll = new Ragdoll(this.physics.R, this.physics.world, ragdollRig(1), this.character.bones, this);
    this.ragdoll.bindSkeleton(this.character.hips);
    this.ragdoll.sampleBones();
  }

  /** The gun currently in hand: { gun, parts: { muzzle, eject, ... } } */
  get held() { return this.guns[this.kind]; }

  setWeapon(kind) {
    if (!this.guns[kind]) return;
    this.kind = kind;
    for (const k of WEAPON_ORDER) this.guns[k].gun.visible = k === kind && !this.dropped;
    this.anim.setWeapon(kind, this.guns[kind].anchors);
    this.anim.cancelReload();
  }

  setFirstPerson(fp) {
    this.firstPerson = fp;
    this.character.setShadowOnly(fp);
    if (!fp) this.character.setLod(0, true);
    for (const k of WEAPON_ORDER) gunShadowOnly(this.guns[k], fp);
    gunShadowOnly({ gun: this.grenade }, fp);
  }

  /** Grenade throw with the support hand (~1.05 s). onRelease(worldPos) fires at the release moment. */
  playThrow(onRelease = null) {
    if (onRelease) this.onThrowRelease = onRelease;
    this.anim.play('throw');
  }
  /** Butt stroke / pistol strike (~0.75 s). onHit() fires at the moment of impact. */
  playMelee(onHit = null) {
    if (onHit) this.onMeleeHit = onHit;
    this.anim.play('melee');
  }
  /** Flashbang on the player: forearm over the eyes, stumbling (third person / shadow). */
  stun(seconds) { this.anim.stun(seconds); }
  grenadeWorldPos(out) { return this.grenade.getWorldPosition(out); }

  // ---- weapon events --------------------------------------------------------------------------
  fire() { this.anim.fire(1); this.fireT = 0; }
  reload(dur, shells = 0) { this.anim.startReload(dur, shells); }
  endReload() { this.anim.cancelReload(); }
  pump() { this.anim.pump(0.45); }

  update(dt, weapon) {
    if (this.dropped) this.dropped.update();
    const A = this.anim, p = this.player;
    if (this.dead) {
      A.updateFace(dt);
      const sp = this.ragdoll.maxSpeed();
      this.settleTime = sp < 0.3 ? this.settleTime + dt : 0;
      return;
    }
    this._lastDt = dt;
    this.fireT += dt;
    A.pos.copy(p.pos);
    A.groundAt = this.groundAt || null;
    const yaw = p.yaw + Math.PI; // the controller looks down -Z at yaw 0, a character faces +Z
    A.yaw = yaw;
    // aim: in third person the weapon converges on what the crosshair is on (the camera sits off to
    // the side and behind), in first person it simply follows the view
    let aimYaw = yaw, aimPitch = p.pitch;
    const tp = p.tp || 0;
    // (only when the camera really is the player's: a free / debug camera looks elsewhere)
    const lf = _v2.set(-Math.sin(p.yaw) * Math.cos(p.pitch), Math.sin(p.pitch), -Math.cos(p.yaw) * Math.cos(p.pitch));
    if (tp > 0.01 && p.forward && p.camPos && p.forward.dot(lf) > 0.9) {
      const far = this.rayDist ? Math.max(1.2, Math.min(40, this.rayDist(p.camPos, p.forward, 40))) : 25;
      const t = _v.copy(p.camPos).addScaledVector(p.forward, far);
      const hx = A.headWorld.x, hz = A.headWorld.z, hy = A.headWorld.y - 0.16;
      const dx = t.x - hx, dz = t.z - hz, hd = Math.hypot(dx, dz);
      // a target closer than the gun's own length (a wall in the face) gives no useful convergence:
      // fade it out there and keep the correction small, so the muzzle never swings wildly
      const w = tp * sat((hd - 1.1) / 1.4);
      if (w > 0) {
        const cy = Math.atan2(dx, dz), cp = Math.atan2(t.y - hy, hd);
        const dY = ((cy - yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        aimYaw = yaw + Math.max(-0.3, Math.min(0.3, dY)) * w;
        aimPitch = p.pitch + Math.max(-0.25, Math.min(0.25, cp - p.pitch)) * w;
      }
    }
    A.aimYaw = aimYaw;
    A.aimPitch = aimPitch + p.recoilPitch * 0.5;
    A.vel.set(p.vel.x, p.onGround ? 0 : p.vel.y, p.vel.z);
    A.air = !p.onGround;
    A.crouch = p.crouch;
    const ads = weapon ? weapon.ads || 0 : 0;
    const switching = weapon ? weapon.switching || 0 : 0;
    // weapon up while aiming or shooting (and for a moment after), low ready otherwise
    const up = ads > 0.05 || this.fireT < 2.2 || Math.abs(p.lean || 0) > 0.3 || (weapon && weapon.adsHeld) || (weapon && weapon.reloading);
    A.ready = p.sprinting ? 0 : up ? 1 : 0;
    A.ads = ads;
    A.holster = switching;
    A.hurt = this.hurt || 0;
    A.lean = -(p.leanOut || 0) / 0.4; // the controller leans + to the right, the animator + to the left
    A.obstruct = this._obstruct(tp);
    A.update(dt);
    this.grenade.visible = A.throwHold;
    this.character.root.updateMatrixWorld(true);
    this.ragdoll.sampleBones();
  }

  // how much of the weapon would be inside a wall straight ahead of the shoulder (0..1)
  _obstruct(tp) {
    if (!this.rayDist || tp < 0.3) return 0;
    const A = this.anim, sh = this.character.bones.get('RightArm');
    sh.getWorldPosition(_v3);
    const cp = Math.cos(A.aimPitch);
    _v4.set(Math.sin(A.aimYaw) * cp, Math.sin(A.aimPitch), Math.cos(A.aimYaw) * cp);
    const L = REACH[this.kind] || 1;
    const d = this.rayDist(_v3, _v4, L + 0.1);
    return sat((L - d) / 0.4);
  }

  postPhysics() {
    if (this.ragdoll.active) this.ragdoll.applyToBones();
  }
  postStep() {
    if (this.ragdoll.active) this.ragdoll.clampVelocities();
  }

  // ---- being shot -----------------------------------------------------------------------------
  /** Does a ray hit the body before maxT? Returns { t, zone, hits } or null. */
  hitTest(origin, dir, maxT) {
    if (this.dead) return null;
    const p = this.player.pos;
    // quick reject: distance of the ray from the body's axis
    _v.set(p.x - origin.x, p.y + 0.9 - origin.y, p.z - origin.z);
    const t = _v.dot(dir);
    if (t < -1 || t > maxT + 1) return null;
    if (_v.lengthSq() - t * t > 1.3 * 1.3) return null;
    this.proxy.skin(this.character);
    const hits = this.proxy.raycast(origin, dir, this._hits);
    if (!hits.length || hits[0].t > maxT) return null;
    const r = readHits(this.proxy, this.character, hits, origin, dir);
    return { t: hits[0].t, zone: (r.deep || r.entry).zone, read: r };
  }

  /** Paint the wound and throw the blood for a hit returned by hitTest(). */
  applyHit(hit, dir, energy) {
    const { entry, deep, last, normal } = hit.read;
    const ch = this.character, blood = this.blood;
    const es = 0.72 + 0.28 * Math.min(1, energy);
    ch.addWound(entry.bind, rnd(0.0095, 0.0125) * es, dripOf(entry.zone), entry.wpart, blood.time);
    if (deep) ch.addWound(deep.bind, rnd(0.009, 0.0115) * es, dripOf(deep.zone), deep.wpart, blood.time);
    const n = _v.copy(normal);
    if (n.dot(dir) > 0) n.negate();
    const back = _v2.copy(n).multiplyScalar(0.6).addScaledVector(dir, -0.4).normalize();
    if (!this.firstPerson) blood.entrySpray(entry.point, back, 0.8);
    const limb = entry.zone.startsWith('arm') || entry.zone.startsWith('leg');
    if (last && energy > 0.5 && Math.random() < (limb ? 0.8 : 0.35)) {
      ch.addWound(last.bind, rnd(0.016, 0.026) * es, dripOf(last.zone), last.wpart, blood.time);
      blood.exitSpray(last.point, dir, limb ? 0.5 : 0.8);
    }
    this.anim.hit(dir, 0.5 + 0.5 * Math.min(1, energy));
    return entry;
  }

  die(dir, impulse = 9) {
    if (this.dead) return;
    this.dead = true;
    this.alive = false;
    this.anim.alive = false;
    this.isRagdoll = true;
    this.settleTime = 0;
    this.character.root.updateMatrixWorld(true);
    // (the pose was sampled at the end of this frame's update: the last two samples give the
    // body's real velocity; a fresh sample here would zero it)
    this.ragdoll.activate(Math.max(1 / 60, this._lastDt || 1 / 60));
    this.ragdoll.setTone(0.6, 1);
    if (dir) {
      const chest = this.ragdoll.part('chest');
      const t = chest.rb.translation();
      chest.rb.applyImpulseAtPoint({ x: dir.x * impulse, y: 0.5, z: dir.z * impulse }, { x: t.x, y: t.y + 0.1, z: t.z }, true);
    }
    const held = this.held;
    gunShadowOnly(held, false);
    this.dropped = new DroppedGun(held, this.gfx.scene, this.physics, this.player.vel, this.audio);
  }

  revive() {
    if (this.dropped) {
      // take the gun back into the hand
      const held = this.guns[this.kind];
      this.dropped.dispose();
      this.dropped = null;
      this.anim.mount.add(held.gun);
      held.gun.rotation.set(0, Math.PI, 0);
      held.gun.scale.setScalar(1);
      held.gun.position.set(held.data.grip.x, -held.data.grip.y, held.data.grip.z);
    }
    this.dead = false;
    this.alive = true;
    this.anim.alive = true;
    this.isRagdoll = false;
    this.hurt = 0;
    this.anim.expression.pain = 0;
    this.character.clearWounds();
    this.blood.removeOwner(this);
    const A = this.anim, p = this.player;
    A.pos.copy(p.pos);
    A.yaw = A.aimYaw = p.yaw + Math.PI;
    A.snapFeet();
    A.update(1 / 60);
    this.character.root.updateMatrixWorld(true);
    this._makeRagdoll();
    this.setWeapon(this.kind);
    this.setFirstPerson(this.firstPerson);
  }
}
