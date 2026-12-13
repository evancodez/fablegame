// Enemies: generated people (see human.js) animated procedurally (humananim.js) and steered by a
// tactical brain (ai.js). Mesh-accurate hit detection, an injury model, wounds painted on skin and
// cloth, limp arms, dropped weapons and full ragdolls.
import * as THREE from 'three';
import { RagdollRig, Ragdoll, PART_DEFS } from './ragdoll.js';
import { buildHumanAssets, randomEnemyLook, Character, HitProxy } from './human.js';
import { STEP_SOUND } from './footsteps.js';
import { HumanAnimator } from './humananim.js';
import { RIG } from './humanrig.js';
import { attachGun, DroppedGun } from './heldgun.js';
import { WEAPONS } from './weapondefs.js';
import { Squad, Brain, LOUD } from './ai.js';

const V3 = THREE.Vector3;
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = THREE.MathUtils.clamp;
const wrapPi = (a) => { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; };

const _v = new V3(), _v2 = new V3(), _v3 = new V3(), _v4 = new V3();
const _m = new THREE.Matrix4();
// where sight lines to a body are tried before it is drawn
const CULL_BONES = ['Head', 'Spine2', 'Hips', 'LeftArm', 'RightArm', 'LeftHand', 'RightHand', 'LeftForeArm', 'RightForeArm', 'LeftLeg', 'RightLeg', 'LeftFoot', 'RightFoot'];
const _q = new THREE.Quaternion();

// ---- skeleton lookups shared with the player's own body ----------------------------------------
export function zoneOfBone(n) {
  if (n === 'Neck') return 'neck';
  if (n.startsWith('Head') || n === 'Jaw' || n.includes('Eye') || n.includes('Lid') || n.includes('Brow')) return 'head';
  if (n === 'Spine2' || n === 'Spine1' || n.includes('Shoulder')) return 'chest';
  if (n === 'Spine') return 'abdomen';
  if (n === 'Hips') return 'pelvis';
  const L = n.startsWith('Left');
  if (n.includes('Arm') || n.includes('Hand')) return L ? 'armL' : 'armR';
  return L ? 'legL' : 'legR';
}
export const ZONE_OF = RIG.names.map(zoneOfBone);
// ragdoll part that owns each bone
export const PART_OF = (() => {
  const byBone = new Map(PART_DEFS.map((d, i) => [d.bone, i]));
  return RIG.names.map((_, i) => {
    let b = i;
    while (b >= 0 && !byBone.has(RIG.names[b])) b = RIG.parents[b];
    return b >= 0 ? byBone.get(RIG.names[b]) : 0;
  });
})();
// which way blood runs, in bind space
const DOWN = new V3(0, -1, 0);
const armDrip = (S) => RIG.bindPos.get(S + 'Hand').clone().sub(RIG.bindPos.get(S + 'Arm')).normalize().lerp(DOWN, 0.25).normalize();
const DRIP_L = armDrip('Left'), DRIP_R = armDrip('Right');
export const dripOf = (zone) => (zone === 'armL' ? DRIP_L : zone === 'armR' ? DRIP_R : DOWN);
const ZONE_RANK = { head: 5, neck: 4, chest: 3, abdomen: 2, pelvis: 2, armL: 0, armR: 0, legL: 1, legR: 1 };

const rigs = new Map();
export function ragdollRig(scale) {
  const key = Math.round(scale * 100);
  let r = rigs.get(key);
  if (!r) {
    const s = key / 100, I = new THREE.Quaternion();
    r = new RagdollRig((name) => ({ pos: RIG.tpos.get(name).clone().multiplyScalar(s), quat: I }));
    rigs.set(key, r);
  }
  return r;
}

/**
 * Sort out what a bullet did on its way through a body.
 * hits: sorted crossings from HitProxy.raycast. Returns { entry, deep, last } infos
 * ({ boneIdx, bone, bind, point, zone, part, wpart }); `last` may be null.
 */
export function readHits(proxy, character, hits, origin, dir) {
  const first = hits[0];
  const info = (h) => {
    const r = proxy.info(h, {});
    return {
      boneIdx: r.bone, bone: character.boneList[r.bone], bind: r.bind, wpart: r.part,
      point: new V3().copy(origin).addScaledVector(dir, h.t), zone: ZONE_OF[r.bone], part: PART_OF[r.bone], t: h.t,
    };
  };
  const entry = info(first);
  // exit = last surface crossing within plausible body thickness
  let last = null;
  for (let i = hits.length - 1; i > 0; i--) {
    if (hits[i].t - first.t < 0.75) { last = hits[i]; break; }
  }
  if (last && last.t - first.t < 0.025) last = null;
  // a more vital zone crossed after the entry (through the arm into the chest)
  let deep = null;
  for (let i = 1; i < hits.length && i < 14; i++) {
    if (hits[i].t - first.t > 0.6) break;
    const z = info(hits[i]);
    if (ZONE_RANK[z.zone] > ZONE_RANK[entry.zone] && (!deep || ZONE_RANK[z.zone] > ZONE_RANK[deep.zone])) deep = z;
  }
  return { entry, deep, last: last ? info(last) : null, normal: _v4.set(first.nx, first.ny, first.nz).clone() };
}

const pickWeapon = () => { const r = Math.random(); return r < 0.5 ? 'rifle' : r < 0.78 ? 'pistol' : 'shotgun'; };
const SHOT_SOUND = { rifle: 'enemyShot', pistol: 'enemyPistol', shotgun: 'enemyShotgun' };

// ---- one enemy ----------------------------------------------------------------------------
class Enemy {
  constructor(mgr, x, z, yaw, opts = {}) {
    this.mgr = mgr;
    const look = opts.look || randomEnemyLook();
    look.scale = Math.round((look.scale ?? 1) * 100) / 100;
    this.look = look;
    this.kind = opts.weapon || pickWeapon();
    this.def = WEAPONS[this.kind];
    const ch = (this.character = new Character(mgr.assets, look, { noise: mgr.gfx.noiseTex, uTime: mgr.blood.uTime }));
    this.bones = ch.bones;
    this.hips = ch.hips;
    this.scale = look.scale;
    mgr.gfx.scene.add(ch.root);

    const A = (this.anim = new HumanAnimator(ch, { weapon: this.kind }));
    this.held = attachGun(A, this.kind, mgr.materials);
    this.armed = true;
    this.dropped = null;
    A.onStep = (side, p, speed) => {
      if (speed > 0.5) {
        // their boots tell the floor too: a man on tile or a steel stair is heard further than one on carpet
        const surf = mgr.surfaceAt ? mgr.surfaceAt(p.x, p.z, this.pos.y) : null;
        const snd = surf && STEP_SOUND[surf];
        mgr.audio.playAt(snd || 'stepNpc', p, clamp(speed / 3.5, 0.25, 1) * (snd ? 0.6 : 1));
      }
    };
    A.onReloadEvent = (ev) => {
      const pistol = this.kind === 'pistol';
      mgr.audio.playAt(ev === 'shell' ? 'shellInsert' : ev === 'magOut' ? (pistol ? 'pistolMagOut' : 'magOut') : pistol ? 'pistolMagIn' : 'magIn', this.head, 0.55);
    };

    this.pos = new V3(x, opts.y ?? 0, z); // feet; y is the height of the floor stood on
    this.yaw = yaw;
    this.vel = new V3(); // steering velocity
    this.velocity = new V3(); // what the body actually did (read by the blood system)
    this.kb = new V3(); // knock-back
    this.head = new V3(x, this.pos.y + 1.6, z);
    this.muzzlePos = new V3(x, this.pos.y + 1.4, z);
    if (mgr.floorAt) A.groundAt = mgr.floorAt;
    // reactions the brain asks for by name
    if (!A.react) {
      A.react = (name, a) => {
        if (name === 'stunned' && A.stun) A.stun(a);
        else if ((name === 'startled' || name === 'startle') && A.startle) A.startle(a);
      };
    }
    this.obsT = Math.random() * 0.2;
    this.center = new V3(x, 1, z);
    this.intent = { vx: 0, vz: 0, aim: new V3(x + Math.sin(yaw) * 10, 1.5, z + Math.cos(yaw) * 10), hasAim: false, crouch: 0, lean: 0, ready: 0, sprint: false, fire: false, fireTarget: null, fireError: 0 };
    A.pos.copy(this.pos);
    A.yaw = A.aimYaw = yaw;
    A.ready = 0;
    A.snapFeet();
    A.update(1 / 60);
    ch.root.updateMatrixWorld(true);

    this.ragdoll = new Ragdoll(mgr.physics.R, mgr.physics.world, ragdollRig(look.scale), this.bones, this);
    this.ragdoll.bindSkeleton(this.hips);
    this.ragdoll.sampleBones();

    // state
    this.state = 'alive'; // alive | downed | dead
    this.alive = true;
    this.isRagdoll = false;
    this.disposed = false;
    this.hp = 100;
    this.bleed = 0; // hp per second
    this.bleedScale = 1;
    this.stun = 0;
    this.hurtPose = 0;
    this.legHits = { L: 0, R: 0 };
    this.armOut = { L: false, R: false };
    this.armHits = { L: 0, R: 0 };
    this.tone = 0; this.toneRate = 0; this.toneScale = 1;
    this.curl = 0;
    this.settleTime = 0;
    this.ragTime = 0;
    this.deadTime = 0;
    this.asleep = false;
    this.writhe = Math.random() * 6;
    this.lastDt = 1 / 60;
    this.prevVy = { chest: 0, pelvis: 0, head: 0 };
    this.thudCooldown = 0;
    this.cause = null;
    this.pumpT = -1;
    this.lodT = Math.random() * 0.3;
    this.combat = 0;

    this.brain = new Brain(this, mgr.squad, mgr.tac, this.kind, { yaw, patrol: opts.patrol });
    if (opts.aggression != null) this.brain.aggression = opts.aggression;
  }

  // ---- per frame ----------------------------------------------------------------------------
  update(dt, time) {
    this.lastDt = dt;
    if (this.state === 'alive') this._updateAlive(dt);
    else this._updateRagdoll(dt);
    if (this.ragdoll.full) {
      const t = this.ragdoll.root.rb.translation();
      this.center.set(t.x, t.y, t.z);
    } else this.center.set(this.pos.x, this.pos.y + (1.02 - 0.3 * this.anim.s.crouch) * this.scale, this.pos.z);
    if (this.dropped) this.dropped.update();
    this._cull(dt);
    // level of detail
    this.lodT -= dt;
    if (this.lodT <= 0) {
      this.lodT = 0.25;
      const d = this.center.distanceTo(this.mgr.gfx.camera.position);
      const ch = this.character;
      // (the close-up meshes are ~600k triangles a head; beyond a room's length the lighter set is indistinguishable)
      if (ch.lod === 0 ? d > 8.5 : d < 7) ch.setLod(ch.lod === 0 ? 1 : 0);
    }
  }

  // Drawn only when the camera could see some of them: a house full of people behind walls should
  // cost nothing. Rays go from the camera to points all over the body; glass does not hide anyone.
  _cull(dt) {
    const mgr = this.mgr, cam = mgr.gfx.camera, ch = this.character;
    if (mgr.noCull) {
      if (!ch.root.visible) ch.root.visible = true;
      return;
    }
    if (!this._cullBones) {
      this._cullBones = CULL_BONES.map((n) => ch.bones.get(n)).filter(Boolean);
      this.seenT = 0.5;
    }
    cam.getWorldPosition(_v3);
    let seen = false;
    const d = this.center.distanceTo(_v3);
    if (d < 2.2) seen = true;
    else {
      // roughly in front of the lens? (wide margin: the camera may turn before the next check)
      cam.getWorldDirection(_v4);
      _v.subVectors(this.center, _v3).divideScalar(d);
      const cosEdge = Math.cos(Math.min(Math.PI, (cam.fov * 0.5 * Math.PI) / 180 * Math.max(1, cam.aspect) + 0.6));
      // people standing outside keep their long shadows even when they are just out of frame
      const room = mgr.squad.house && mgr.squad.house.roomAt ? mgr.squad.house.roomAt(this.center.x, this.center.z, this.pos.y) : null;
      const outdoors = !mgr.squad.house || !room || room.outdoor;
      if (_v.dot(_v4) > cosEdge || (outdoors && d < 14)) {
        for (const b of this._cullBones) {
          _v.setFromMatrixPosition(b.matrixWorld);
          if (mgr.tac.los(_v3, _v)) { seen = true; break; }
        }
      }
    }
    if (seen) this.seenT = 0.35;
    else this.seenT -= dt;
    const vis = this.seenT > 0;
    if (ch.root.visible !== vis) ch.root.visible = vis;
  }

  _updateAlive(dt) {
    const mgr = this.mgr, A = this.anim, I = this.intent, pl = mgr.player;

    // bleeding
    if (this.bleed > 0) {
      this.hp -= this.bleed * 0.55 * dt; // wounded, they fight on for a while before it tells
      if (this.hp <= 0) return this.die('bleed');
      if (this.hp < 26 && this.bleed > 2) return this.goDown('bleed');
    }

    // decisions
    if (mgr.frozen) {
      I.vx = I.vz = 0; I.fire = false; I.crouch = 0; I.lean = 0; I.ready = this.armed ? 1 : 0; I.sprint = false;
      I.aim.copy(pl.eye); I.hasAim = true;
    } else this.brain.update(dt);
    if (this.state !== 'alive') return;

    // ---- movement
    this.stun = Math.max(0, this.stun - dt);
    const hurt = 1 - clamp(this.hp / 100, 0, 1);
    const legs = this.legHits.L + this.legHits.R;
    let k = (1 - hurt * 0.3) * (this.stun > 0 ? 0.25 : 1);
    let tx = I.vx * k, tz = I.vz * k;
    const sp = Math.hypot(tx, tz), cap = legs > 1 ? 1.1 : legs > 0 ? 1.9 : 9;
    if (sp > cap) { tx *= cap / sp; tz *= cap / sp; }
    const a = 1 - Math.exp(-dt * (sp > 0.1 ? 7 : 10));
    this.vel.x += (tx - this.vel.x) * a;
    this.vel.z += (tz - this.vel.z) * a;
    this.kb.multiplyScalar(Math.exp(-dt * 5.5));
    const px = this.pos.x, pz = this.pos.z;
    this.pos.x += (this.vel.x + this.kb.x) * dt;
    this.pos.z += (this.vel.z + this.kb.z) * dt;
    // keep clear of the others and of the player
    for (const o of mgr.enemies) {
      if (o === this || o.state !== 'alive' || Math.abs(o.pos.y - this.pos.y) > 1.2) continue;
      const ox = this.pos.x - o.pos.x, oz = this.pos.z - o.pos.z;
      const d2 = ox * ox + oz * oz;
      if (d2 < 0.64 && d2 > 1e-4) {
        const d = Math.sqrt(d2);
        this.pos.x += (ox / d) * (0.8 - d) * 0.5;
        this.pos.z += (oz / d) * (0.8 - d) * 0.5;
      }
    }
    if (Math.abs(pl.pos.y - this.pos.y) < 1.2) {
      const ox = this.pos.x - pl.pos.x, oz = this.pos.z - pl.pos.z, d2 = ox * ox + oz * oz;
      if (d2 < 0.56 && d2 > 1e-4) { const d = Math.sqrt(d2); this.pos.x += (ox / d) * (0.75 - d); this.pos.z += (oz / d) * (0.75 - d); }
    }
    mgr.tac.resolve(this.pos, 0.3, true);
    // feet stay on whatever is underneath: floors, stair flights, landings
    const py = this.pos.y;
    if (mgr.floorAt) {
      const gy = mgr.floorAt(this.pos.x, this.pos.z, py);
      this.pos.y = Math.abs(gy - py) < 0.02 ? gy : py + clamp(gy - py, -5 * dt, 4 * dt);
    }
    const inv = 1 / Math.max(dt, 1e-4);
    this.velocity.set(clamp((this.pos.x - px) * inv, -7, 7), clamp((this.pos.y - py) * inv, -4, 4), clamp((this.pos.z - pz) * inv, -7, 7));

    // ---- facing and aim
    let wantYaw = this.yaw, pitch = 0;
    if (I.hasAim) {
      const dx = I.aim.x - this.pos.x, dz = I.aim.z - this.pos.z;
      const hd = Math.hypot(dx, dz);
      if (hd > 0.05) {
        wantYaw = Math.atan2(dx, dz);
        pitch = Math.atan2(I.aim.y - (A.headWorld.y - 0.12), hd);
      }
    }
    const rate = (this.stun > 0 ? 2.5 : I.turn || 7.5) * dt;
    this.yaw += clamp(wrapPi(wantYaw - this.yaw), -rate, rate);

    // ---- body
    // (brain.mode: 0 unaware, 1 suspicious, 2 searching, 3 combat)
    this.combat += ((this.brain.mode >= 3 ? 1 : this.brain.mode === 2 ? 0.6 : this.brain.mode * 0.3) - this.combat) * (1 - Math.exp(-dt * 2));
    this.hurtPose = Math.max(hurt * 0.25, this.hurtPose - dt * 0.05);
    A.pos.copy(this.pos);
    A.yaw = this.yaw;
    A.vel.copy(this.velocity);
    A.aimYaw = wantYaw;
    A.aimPitch = pitch;
    A.crouch = I.crouch;
    A.lean = I.lean;
    A.ready = this.armed ? I.ready : 0;
    // how the weapon is carried follows how worried they are: slung low on a quiet round,
    // in both hands and half up once something is wrong, in the shoulder in a fight
    const bm = this.brain.mode;
    A.posture = !this.armed ? null : bm >= 3 ? (I.ready > 0.5 ? 'aim' : 'ready') : bm >= 1 ? 'ready' : 'relaxed';
    // a wall right in front of the muzzle: the weapon comes up out of it instead of poking through
    this.obsT -= dt;
    if (this.obsT <= 0) {
      this.obsT = 0.16;
      let ob = 0;
      if (this.armed && this.lod !== 2 && mgr.tac.rayDist) {
        const reach = this.kind === 'pistol' ? 0.72 : this.kind === 'shotgun' ? 1.08 : 1.02;
        const cp = Math.cos(pitch);
        _v2.set(Math.sin(wantYaw) * cp, Math.sin(pitch), Math.cos(wantYaw) * cp);
        _v.set(this.pos.x - Math.cos(this.yaw) * 0.17, this.pos.y + 1.42 - 0.45 * I.crouch, this.pos.z + Math.sin(this.yaw) * 0.17);
        ob = clamp((reach - mgr.tac.rayDist(_v, _v2, reach + 0.1)) / 0.4, 0, 1);
      }
      this.obstruct = ob;
    }
    A.obstruct = this.obstruct || 0;
    A.hurt = clamp(this.hurtPose + (this.stun > 0 ? 0.25 : 0), 0, 1);
    A.limp = legs === 0 ? 0 : this.legHits.L >= this.legHits.R ? 1 : -1;
    A.lookAt = this.brain.sees ? pl.eye : null;
    A.expression.anger = 0.1 + 0.75 * this.combat;
    A.update(dt);
    this.character.root.updateMatrixWorld(true);
    this.ragdoll.sampleBones();
    this.head.copy(A.headWorld);
    if (this.armed) this.held.parts.muzzle.getWorldPosition(this.muzzlePos);

    // ---- weapon
    if (this.pumpT >= 0) {
      this.pumpT -= dt;
      if (this.pumpT < 0 && this.armed) {
        A.pump(0.42);
        mgr.audio.playAt('pump', this.muzzlePos, 0.8);
        this._eject();
      }
    }
    if (I.fire && this.armed) this._fire(I.fireTarget, I.fireError);
  }

  // world-space direction the weapon is really pointing
  _gunDir(out) {
    out.set(0, 0, 1).applyQuaternion(this.anim.wActQuat);
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const x = cy * out.x + sy * out.z, z = -sy * out.x + cy * out.z;
    out.x = x; out.z = z;
    return out;
  }

  /** Is the weapon up, loaded and pointing near enough at `target` to shoot? */
  canFire(target) {
    if (!this.armed || this.state !== 'alive' || this.anim.reloading || this.pumpT >= 0 || this.anim.pumpT < 1) return false;
    if (this.anim.s.ready < 0.8) return false;
    const g = this._gunDir(_v);
    _v2.subVectors(target, this.muzzlePos).normalize();
    return g.dot(_v2) > 0.955;
  }

  reload(dur) {
    this.anim.startReload(dur, this.kind === 'shotgun' ? 4 : 0);
    if (this.kind !== 'shotgun') this.mgr.audio.playAt('reloadStart', this.head, 0.4);
  }

  _eject() {
    const deb = this.mgr.debris;
    if (!deb) return;
    const ej = this.held.parts.eject;
    ej.getWorldPosition(_v);
    ej.getWorldQuaternion(_q);
    // the gun's own right (ejection side) and up
    const right = _v2.set(1, 0, 0).applyQuaternion(_q), up = _v3.set(0, 1, 0).applyQuaternion(_q);
    const vel = new V3().addScaledVector(right, rnd(1.8, 2.8)).addScaledVector(up, rnd(0.8, 1.6)).add(this.velocity);
    deb.ejectCasing(_v, vel, _q, this.kind);
  }

  _fire(target, err) {
    const mgr = this.mgr, def = this.def;
    const m = this.muzzlePos;
    const dir = _v.subVectors(target, m).normalize();
    // error cone: roughly normal distribution across the cone
    const e1 = (Math.random() + Math.random() + Math.random() - 1.5) * 0.82 * err, e2 = (Math.random() + Math.random() + Math.random() - 1.5) * 0.82 * err;
    const side = _v2.set(dir.z, 0, -dir.x).normalize(), up = _v3.crossVectors(side, dir);
    dir.addScaledVector(side, e1).addScaledVector(up, e2).normalize();
    const base = new V3().copy(dir), origin = new V3().copy(m);
    const pellets = def.pellets || 1;
    for (let i = 0; i < pellets; i++) {
      const d = new V3().copy(base);
      if (pellets > 1) d.addScaledVector(side, rnd(-0.045, 0.045)).addScaledVector(up, rnd(-0.04, 0.04)).normalize();
      const end = mgr.fireBullet ? mgr.fireBullet(this, origin, d, def.energy) : null;
      if (end && (pellets === 1 || i % 3 === 0)) mgr.fx.tracer(origin, end, d);
    }
    mgr.fx.npcFlash(origin, base, this.kind);
    mgr.audio.playAt(SHOT_SOUND[this.kind], origin, 1);
    mgr.squad.noise(origin, LOUD.gunfire, 'gunfire', this.brain, mgr.squad.lastKnown);
    this.anim.fire(1);
    this.anim.expression.shout = Math.max(this.anim.expression.shout, 0.25);
    if (this.kind === 'shotgun') this.pumpT = 0.26;
    else this._eject();
  }

  _updateRagdoll(dt) {
    const rag = this.ragdoll, A = this.anim;
    this.ragTime += dt;
    if (this.blastT > 0) this.blastT -= dt;
    this.thudCooldown -= dt;
    A.updateFace(dt);

    if (this.state === 'downed') {
      // alive on the ground: bleeding out, writhing with fading strength
      this.hp -= (this.bleed * 0.4 + 2.2) * dt;
      const vigor = clamp(this.hp / 55, 0, 1) * clamp(this.ragTime / 0.5, 0, 1);
      A.expression.pain = Math.max(A.expression.pain, 0.55 + 0.45 * vigor);
      if (this.hp <= 0) {
        this.die('bleed');
      } else {
        rag.root.rb.wakeUp();
        this.writhe += dt * (1.2 + vigor * 1.7);
        const ph = this.writhe;
        if (Math.sin(ph * 0.83) > 0.92) A.expression.shout = Math.max(A.expression.shout, 0.7 * vigor);
        rag.setTone(0.35 + vigor * 0.3);
        const st = 150 * vigor, dm = 14;
        const pain = 0.6 + 0.4 * Math.sin(ph * 0.37);
        rag.drive('shinL', 0, 0.8 + 0.62 * Math.sin(ph), st, dm);
        rag.drive('shinR', 0, 0.8 + 0.62 * Math.sin(ph + 2.5), st, dm);
        rag.drive('thighL', 0, 0.05 + 0.4 * Math.sin(ph + 0.8) * pain, st * 1.2, dm);
        rag.drive('thighR', 0, 0.05 + 0.4 * Math.sin(ph + 3.4) * pain, st * 1.2, dm);
        rag.drive('abdomen', 0, 0.2 + 0.16 * Math.sin(ph * 0.5), st * 1.4, dm);
        rag.drive('abdomen', 1, 0.22 * Math.sin(ph * 0.31), st, dm);
        rag.drive('chest', 0, 0.18 + 0.12 * Math.sin(ph * 0.5 + 1), st * 1.4, dm);
        rag.drive('head', 0, -0.1 + 0.3 * Math.sin(ph * 0.7), st * 0.35, dm * 0.4);
        rag.drive('head', 1, 0.4 * Math.sin(ph * 0.43), st * 0.35, dm * 0.4);
        if (!this.armOut.L) {
          rag.drive('forearmL', 0, -1.25 - 0.3 * Math.sin(ph * 0.9), st * 0.4, dm * 0.4);
          rag.drive('upperArmL', 1, -0.45 + 0.25 * Math.sin(ph * 0.6), st * 0.5, dm * 0.5);
        }
        if (!this.armOut.R) {
          rag.drive('forearmR', 0, 1.25 + 0.3 * Math.sin(ph * 0.9 + 1.2), st * 0.4, dm * 0.4);
          rag.drive('upperArmR', 1, 0.45 - 0.25 * Math.sin(ph * 0.6 + 1.2), st * 0.5, dm * 0.5);
        }
      }
    } else {
      this.deadTime += dt;
      // residual tone fades; optional reflexive curl in the first moments
      if (this.tone > 0 || this.toneDirty) {
        this.tone = Math.max(0, this.tone - dt * this.toneRate);
        rag.setTone(this.tone, this.toneScale);
        if (this.curl > 0) {
          this.curl = Math.max(0, this.curl - dt * 2.2);
          const st = 55 * this.curl;
          rag.drive('abdomen', 0, 0.42, st, 7);
          rag.drive('chest', 0, 0.4, st, 7);
          rag.drive('head', 0, 0.5, st * 0.6, 6);
          if (!this.armOut.L) rag.drive('forearmL', 0, -1.4, st * 0.7, 6);
          if (!this.armOut.R) rag.drive('forearmR', 0, 1.4, st * 0.7, 6);
        }
        this.toneDirty = this.tone > 0 || this.curl > 0;
      }
    }

    // impacts with the ground
    for (const name of ['chest', 'pelvis', 'head']) {
      const rb = rag.part(name).rb;
      const vy = rb.linvel().y;
      const pv = this.prevVy[name];
      if (pv < -1.3 && vy > pv * 0.35 && this.thudCooldown <= 0) {
        const t = rb.translation();
        if (t.y - (this.mgr.floorAt ? this.mgr.floorAt(t.x, t.z, t.y) : 0) < 1.2) {
          this.mgr.audio.playAt(name === 'head' ? 'limb' : 'bodyfall', _v.set(t.x, t.y, t.z), clamp(-pv / 4.5, 0.25, 1.2));
          this.thudCooldown = 0.18;
        }
      }
      this.prevVy[name] = vy;
    }

    // settling
    if (!this.asleep) {
      const sp = rag.maxSpeed();
      this.settleTime = sp < 0.3 ? this.settleTime + dt : 0;
      if (this.state === 'dead' && this.tone <= 0 && this.settleTime > 1.6) {
        rag.sleepAll();
        this.asleep = true;
      }
    }
  }

  postPhysics() {
    const rag = this.ragdoll;
    if (!rag.active) return;
    if (this.asleep && rag.isSleeping()) return;
    if (this.asleep) { this.asleep = false; this.settleTime = 0; }
    rag.applyToBones();
  }

  // ---- state transitions --------------------------------------------------------------------
  dropGun() {
    if (!this.armed) return;
    this.armed = false;
    this.anim.cancelReload();
    const hand = this.ragdoll.part('handR');
    let vel = this.velocity;
    if (hand.dynamic) { const v = hand.rb.linvel(); vel = _v.set(v.x, v.y, v.z); }
    this.dropped = new DroppedGun(this.held, this.mgr.gfx.scene, this.mgr.physics, vel, this.mgr.audio);
  }

  goRagdoll() {
    if (this.ragdoll.full) return;
    this.ragdoll.activate(this.lastDt, null, 1, this.velocity);
    this.isRagdoll = true;
    this.ragTime = 0;
    this.settleTime = 0;
    // carry the knock-back into the simulation
    if (this.kb.lengthSq() > 0.01) {
      for (const p of this.ragdoll.parts) {
        const v = p.rb.linvel();
        p.rb.setLinvel({ x: v.x + this.kb.x * 0.6, y: v.y, z: v.z + this.kb.z * 0.6 }, true);
      }
    }
    this.velocity.set(0, 0, 0);
    this.dropGun();
    this.brain.dispose();
    this.character.setLod(this.character.lod, true);
  }

  goDown(cause) {
    if (this.state !== 'alive') return;
    this.state = 'downed';
    this.goRagdoll();
    this.ragdoll.setTone(0.5);
    this.bleed = Math.max(this.bleed, 2.5);
    this.cause = cause;
    this.anim.expression.pain = 1;
    this.anim.expression.shout = 1;
    this.mgr.squad.addBody(this, false);
    this.mgr.squad.noise(this.head, LOUD.pain, 'pain', this.brain, null);
  }

  die(cause) {
    if (this.state === 'dead') return;
    const wasStanding = this.state === 'alive';
    this.state = 'dead';
    this.alive = false;
    this.anim.alive = false;
    this.cause = cause;
    this.mgr.kills++;
    if (wasStanding) {
      // a clean head shot drops them without a sound; anything else is heard
      const sq = this.mgr.squad;
      // (so does a man taken from behind and let down to the floor)
      const quiet = cause === 'head' || cause === 'takedown';
      sq.addBody(this, quiet);
      if (!quiet) sq.noise(this.head, LOUD.pain, 'pain', this.brain, null);
      else sq.noise(this.pos, cause === 'takedown' ? LOUD.body * 0.5 : LOUD.body, 'body', this.brain, null);
    }
    this.goRagdoll();
    if (cause === 'head') {
      // brain stem gone: no tone at all, the body just drops
      this.tone = 0;
      this.toneScale = 0;
      this.ragdoll.setTone(0, 0);
    } else if (cause === 'takedown') {
      // held and let down: he folds where he stood rather than falling
      this.tone = 1;
      this.toneRate = 1 / 1.6;
      this.toneScale = 1.5;
      this.curl = 0.3;
    } else if (wasStanding) {
      this.tone = 1;
      this.toneRate = 1 / rnd(0.45, 0.9);
      this.toneScale = rnd(0.7, 1.15);
      this.curl = cause === 'bleed' ? 0.5 : rnd(0.5, 1);
    } else {
      // already down: just goes slack
      this.tone = 0.5;
      this.toneRate = 1 / 1.2;
      this.toneScale = 1;
    }
    this.toneDirty = true;
    this.asleep = false;
    this.settleTime = 0;
  }

  disableArm(S) {
    if (this.armOut[S] || this.ragdoll.full) return;
    this.armOut[S] = true;
    this.ragdoll.activate(this.lastDt, ['upperArm' + S, 'forearm' + S, 'hand' + S]);
    this.isRagdollArm = true;
    if (S === 'R') {
      this.dropGun();
      this.brain.onDisarmed();
    }
  }

  // ---- being shot ---------------------------------------------------------------------------
  /**
   * A bullet passing through this enemy. hits = sorted triangle crossings of the hit proxy.
   * Returns { killed, stopped, exit: Vector3|null }
   */
  onBullet(hits, origin, dir, energy) {
    const mgr = this.mgr, blood = mgr.blood, ch = this.character;
    const { entry, deep, last, normal } = readHits(mgr.proxy, ch, hits, origin, dir);
    const es = 0.72 + 0.28 * Math.min(1, energy); // smaller holes from pistol rounds and buckshot

    // ---- wounds on the body
    ch.addWound(entry.bind, rnd(0.0095, 0.0125) * es, dripOf(entry.zone), entry.wpart, blood.time);
    if (deep) ch.addWound(deep.bind, rnd(0.009, 0.0115) * es, dripOf(deep.zone), deep.wpart, blood.time);

    const zone = deep ? deep.zone : entry.zone;
    const zoneInfo = deep || entry;
    const headshot = zone === 'head';
    const torso = zone === 'chest' || zone === 'abdomen' || zone === 'pelvis';
    // does it come out the other side?
    const passChance = (headshot ? 0.9 : zone === 'chest' || zone === 'pelvis' ? 0.75 : zone === 'abdomen' ? 0.85 : 0.95) * clamp(energy * 1.5, 0, 1);
    const exits = last && Math.random() < passChance && energy > 0.25;
    const exitInfo = exits ? last : null;
    if (exitInfo) ch.addWound(exitInfo.bind, (headshot ? rnd(0.032, 0.044) : rnd(0.019, 0.031)) * es, dripOf(exitInfo.zone), exitInfo.wpart, blood.time);

    // ---- blood in the air
    const nrm = _v.copy(normal);
    if (nrm.dot(dir) > 0) nrm.negate();
    const live = this.alive;
    const back = _v2.copy(nrm).multiplyScalar(0.6).addScaledVector(dir, -0.4).normalize();
    const amt = 0.55 + 0.45 * Math.min(1, energy);
    if (live) {
      blood.entrySpray(entry.point, back, (headshot ? 1.4 : 1) * amt);
      if (exitInfo) {
        if (headshot) blood.headBurst(exitInfo.point, dir);
        else blood.exitSpray(exitInfo.point, dir, (torso || zone === 'neck' ? 1.15 : 0.75) * amt);
      }
    } else {
      blood.deadHit(entry.point, back);
      if (exitInfo) blood.exitSpray(exitInfo.point, dir, 0.3);
    }
    mgr.audio.playAt(headshot ? 'headshot' : 'flesh', entry.point, 0.6 + 0.4 * Math.min(1, energy));
    const camDist = entry.point.distanceTo(mgr.gfx.camera.position);
    if (camDist < 2.2 && live) blood.screenSplash(camDist < 1.3 ? 6 : 3);

    // ---- bleeding sources attached to the bones
    const mkBleeder = (inf, outDir, rate, arterial) => {
      inf.bone.updateWorldMatrix(true, false);
      _m.copy(inf.bone.matrixWorld).invert();
      const local = inf.point.clone().applyMatrix4(_m);
      const dl = outDir.clone().transformDirection(_m);
      blood.addBleeder({ owner: this, bone: inf.bone, local, dirLocal: dl, rate, arterial });
    };
    if (live && (energy > 0.4 || Math.random() < 0.4)) {
      const arterial = zone === 'neck' || ((zone === 'legL' || zone === 'legR') && Math.random() < 0.25) || (zone === 'chest' && Math.random() < 0.15);
      const rate = zone === 'neck' ? 1 : torso ? 0.75 : headshot ? 0.9 : 0.45;
      if (exitInfo) {
        mkBleeder(exitInfo, dir, rate, arterial && zone !== 'neck');
        mkBleeder(entry, back.clone(), rate * 0.5, zone === 'neck');
      } else {
        mkBleeder(entry, back.clone(), rate, arterial);
      }
    }

    // ---- physical response
    const rag = this.ragdoll;
    // What a round leaves in a body is a few newton-seconds: the struck part jerks, the person does
    // not move. Scaled to the part's mass, and a volley of hits is worth little more than its first
    // (a burst or a load of buckshot used to slide a corpse across the room or lift it to the ceiling).
    const hitPart = rag.parts[entry.part];
    const pm = hitPart && hitPart.rb ? hitPart.rb.mass() : 5;
    const t0 = this.mgr.squad.time;
    this.impAcc = Math.max(0, (this.impAcc || 0) - (t0 - (this.impT ?? t0)) * 9);
    this.impT = t0;
    let J = Math.min((zone.startsWith('arm') ? 1.6 : zone.startsWith('leg') ? 2.2 : headshot ? 2.4 : 3.2) * energy, pm * 1.5);
    J *= Math.max(0.12, 1 - this.impAcc / 8);
    this.impAcc += J;
    const imp = { x: dir.x * J, y: dir.y * J + 0.1 * J, z: dir.z * J };
    let killed = false;

    if (this.state === 'alive') {
      this.anim.hit(dir, (torso || headshot ? 1 : 0.6) * (0.4 + 0.6 * Math.min(1, energy)));
      this.kb.addScaledVector(_v.set(dir.x, 0, dir.z), 1.1 * energy);
      if (this.kb.lengthSq() > 2.6 * 2.6) this.kb.setLength(2.6); // a shove, never a launch
      this._applyDamage(zone, energy, zoneInfo, dir);
      killed = this.state === 'dead';
      if (this.state === 'alive') this.brain.onHit(zone, 0.5 + 0.5 * Math.min(1, energy));
      // when the hit takes them off their feet, the round's momentum goes into the body
      if (rag.full) rag.applyImpulse(entry.part, imp, entry.point);
      else if (rag.active && rag.parts[entry.part].dynamic) rag.applyImpulse(entry.part, imp, entry.point);
    } else {
      this.asleep = false;
      this.settleTime = 0;
      rag.wake();
      rag.applyImpulse(entry.part, imp, entry.point);
      if (this.state === 'downed') {
        this._applyDamage(zone, energy, zoneInfo, dir);
        killed = this.state === 'dead';
      } else {
        // dead tissue still jolts: brief stiffening so the impulse travels through the body
        this.tone = Math.max(this.tone, 0.25);
        this.toneRate = 2.5;
        this.toneDirty = true;
      }
    }
    return { killed, stopped: !exits, exit: exitInfo ? exitInfo.point : null };
  }

  _applyDamage(zone, energy, inf, dir) {
    const standing = this.state === 'alive';
    const ef = Math.min(1, energy * 1.25);
    const A = this.anim;
    switch (zone) {
      case 'head':
        if (energy < 0.4 && Math.random() < 0.45) {
          // a single pellet does not always finish it
          this.hp -= 55;
          if (this.hp > 0) { if (standing) return this.goDown('head'); break; }
        }
        this.hp = 0;
        return this.die('head');
      case 'neck':
        this.hp -= 70 * energy;
        this.bleed += 14 * ef;
        if (this.hp <= 0) return this.die('neck');
        this.hurtPose += 0.3;
        if (standing) return Math.random() < 0.75 * ef ? this.goDown('neck') : (this.stun = 1.2);
        break;
      case 'chest':
        this.hp -= rnd(38, 56) * energy;
        this.bleed += 4.5 * ef;
        this.hurtPose += 0.25 * ef;
        if (this.hp <= 0 || Math.random() < 0.2 * energy) return this.die('chest');
        if (standing) this.stun = Math.max(this.stun, rnd(0.45, 0.85) * ef);
        break;
      case 'abdomen':
      case 'pelvis':
        this.hp -= rnd(27, 40) * energy;
        this.bleed += 3.4 * ef;
        this.hurtPose += 0.4 * ef;
        if (this.hp <= 0) return this.die('gut');
        if (standing) {
          this.stun = Math.max(this.stun, rnd(0.5, 0.95) * ef);
          A.stagger(1.0 * ef);
          if ((zone === 'pelvis' && Math.random() < 0.4 * ef) || this.hp < 30) return this.goDown('gut');
        }
        break;
      case 'armL':
      case 'armR': {
        const S = zone === 'armL' ? 'L' : 'R';
        this.hp -= rnd(10, 17) * energy;
        this.bleed += 1.4 * ef;
        this.armHits[S]++;
        if (this.hp <= 0) return this.die('bleed');
        if (standing) {
          this.stun = Math.max(this.stun, 0.25);
          if (this.armHits[S] > 2 || Math.random() < 0.7 * ef) this.disableArm(S);
        }
        break;
      }
      case 'legL':
      case 'legR': {
        const S = zone === 'legL' ? 'L' : 'R';
        this.hp -= rnd(16, 25) * energy;
        this.bleed += 2.4 * ef;
        this.legHits[S]++;
        if (this.hp <= 0) return this.die('bleed');
        if (standing) {
          A.stagger(2.1 * ef); // the knee gives
          this.stun = Math.max(this.stun, 0.4);
          const total = this.legHits.L + this.legHits.R;
          if (total >= 3 || Math.random() < 0.5 * ef) return this.goDown('leg');
        }
        break;
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.brain.dispose();
    this.ragdoll.dispose();
    if (this.dropped) this.dropped.dispose();
    this.character.dispose();
    this.mgr.blood.removeOwner(this);
  }
}

// who carries what inside a house: mostly pistols and shotguns, rifles on guard and outside
function pickIndoorWeapon(sp, i) {
  const r = Math.random();
  if (sp.post === 'guard') return r < 0.45 ? 'rifle' : r < 0.75 ? 'shotgun' : 'pistol';
  if (sp.post === 'patrol') return r < 0.5 ? 'rifle' : r < 0.7 ? 'shotgun' : 'pistol';
  return r < 0.6 ? 'pistol' : r < 0.8 ? 'shotgun' : 'rifle';
}

// ---- manager ----------------------------------------------------------------------------------
export class EnemyManager {
  constructor({ gfx, physics, fx, blood, audio, player, hud, materials, debris, tac }) {
    this.gfx = gfx;
    this.physics = physics;
    this.fx = fx;
    this.blood = blood;
    this.audio = audio;
    this.player = player;
    this.hud = hud;
    this.materials = materials;
    this.debris = debris;
    this.tac = tac;
    this.enemies = [];
    this.kills = 0;
    this.frozen = false;
    this.targetAlive = 5;
    this.maxBodies = 10;
    this.floorAt = null; // (x, z, y) => floor height, from the map (multi-storey maps)
    this.surfaceAt = null; // (x, z, y) => 'wood' | 'tile' | ... : what feet land on (set by the mission)
    this.spawnTimer = 4;
    this._hits = [];
    this.autoSpawn = true;
    this.fireBullet = null; // (enemy, origin, dir, energy) => end point; set by the game
    this.squad = new Squad(tac, player);
    this._skinned = null;
    this._skinFrame = -1;
    this.frame = 0;
  }

  async load(onStep = null) {
    this.assets = await buildHumanAssets({ onStep });
    this.proxy = new HitProxy(this.assets.hit);
  }

  spawn(x, z, opts = {}) {
    const p = this.player.pos;
    const e = new Enemy(this, x, z, opts.yaw ?? Math.atan2(p.x - x, p.z - z), opts);
    this.enemies.push(e);
    this._cull();
    return e;
  }

  /** Open a fight: n hostiles already in position behind cover, facing the player. */
  spawnWave(n) {
    const p = this.player.pos;
    this.squad.report(p);
    const taken = [];
    for (let i = 0; i < n; i++) {
      const kind = pickWeapon();
      const range = kind === 'rifle' ? [15, 22, 34] : kind === 'pistol' ? [12, 17, 28] : [11, 15, 24];
      const slot = this.tac.bestCover({ x: p.x, y: 1.6, z: p.z }, { self: null, from: { x: p.x * 0.3, z: p.z - 20 }, range, avoid: taken, travelCost: 0.01 });
      if (slot) {
        taken.push(slot);
        const e = this.spawn(slot.x, slot.z, { weapon: kind });
        e.brain.startInCover(slot);
      } else {
        const sp = this.tac.spawnPoint(p, 18);
        this.spawn(sp.x, sp.z, { weapon: kind });
      }
    }
  }

  /** One more hostile arriving from the edge of the yard, out of the player's sight if possible. */
  reinforce() {
    const sp = this.tac.spawnPoint(this.player.pos, 20);
    return this.spawn(sp.x, sp.z);
  }

  spawnInFront(opts = {}) {
    const p = this.player;
    const d = opts.dist ?? rnd(7, 10);
    const side = opts.side ?? rnd(-2.5, 2.5);
    const pos = { x: p.pos.x - Math.sin(p.yaw) * d + Math.cos(p.yaw) * side, z: p.pos.z - Math.cos(p.yaw) * d - Math.sin(p.yaw) * side };
    this.tac.resolve(pos, 0.35);
    return this.spawn(pos.x, pos.z, opts);
  }

  aliveCount() {
    let n = 0;
    for (const e of this.enemies) if (e.state === 'alive') n++;
    return n;
  }

  _cull() {
    const bodies = this.enemies.filter((e) => e.state === 'dead');
    while (bodies.length > this.maxBodies) {
      const old = bodies.shift();
      old.dispose();
      this.enemies.splice(this.enemies.indexOf(old), 1);
    }
  }

  clearBodies() {
    for (const e of this.enemies.filter((x) => x.state !== 'alive')) {
      e.dispose();
      this.enemies.splice(this.enemies.indexOf(e), 1);
    }
  }

  /** Remove everyone (new round). */
  reset() {
    for (const e of this.enemies) e.dispose();
    this.enemies.length = 0;
    this.squad.reset();
    this.spawnTimer = 5;
  }

  update(dt, rdt, time) {
    this.frame++;
    this._skinned = null;
    this.squad.update(dt);
    for (const e of this.enemies) e.update(dt, time);
    if (this.autoSpawn && !this.frozen) {
      this.spawnTimer -= dt;
      if (this.aliveCount() < this.targetAlive && this.spawnTimer <= 0) {
        this.spawnTimer = rnd(3, 6);
        this.reinforce();
      }
    }
  }

  preStep(alpha) {
    for (const e of this.enemies) {
      const r = e.ragdoll;
      if (r.active && !r.full) r.pushKinematicLerp(alpha);
    }
  }

  postStep() {
    for (const e of this.enemies) {
      const r = e.ragdoll;
      // speed limits: gentle while a fresh ragdoll works its way out of whatever the pose overlapped
      // (a wall, a sofa), ordinary afterwards, generous for a second after a blast
      if (r.active && !e.asleep) r.clampVelocities(e.blastT > 0 ? 14 : e.ragTime < 0.35 ? 5 : 9, e.blastT > 0 ? 20 : 15);
    }
  }

  postPhysics() {
    for (const e of this.enemies) e.postPhysics();
  }

  /**
   * Blast wave at `pos`: hurts and throws people within `radius` unless something solid is between.
   * power 1 = lethal next to it. Returns how many were caught.
   */
  blast(pos, radius, power = 1) {
    let n = 0;
    for (const e of this.enemies) {
      _v.copy(e.center).sub(pos);
      const d = _v.length();
      if (d > radius) continue;
      _v2.copy(pos); _v2.y = Math.max(_v2.y, 0.3);
      if (d > 0.6 && !this.tac.los(_v2, e.center)) continue;
      const k = (1 - d / radius) * power;
      _v.multiplyScalar(1 / (d || 1));
      _v.y = Math.max(_v.y, 0.25);
      n++;
      if (e.state === 'alive') {
        e.hp -= 150 * k * rnd(0.8, 1.2);
        e.bleed += 3 * k;
        e.kb.addScaledVector(_v, 7 * k);
        e.blastT = 1.2;
        if (e.brain.mode < 2) e.brain.alert(pos, 'blast');
        if (e.hp <= 0) e.die('blast');
        else if (k > 0.3) e.goDown('blast');
        else { e.stun = Math.max(e.stun, 1.2); e.anim.stagger(1); e.hurtPose += 0.3; }
      }
      if (e.ragdoll.active) {
        e.asleep = false; e.settleTime = 0;
        e.blastT = 1.2;
        e.ragdoll.wake();
        const J = 26 * k;
        for (const name of ['chest', 'pelvis']) {
          const part = e.ragdoll.part(name);
          if (part && part.dynamic) part.rb.applyImpulse({ x: _v.x * J, y: _v.y * J + 4 * k, z: _v.z * J }, true);
        }
      }
    }
    return n;
  }

  /** A noise the player made: those who hear it react according to how loud and how near. */
  noise(pos, loudness = 60, kind = 'shot') {
    return this.squad.noise(pos, loudness, kind, null, null);
  }

  /** Put the house's occupants at their posts, unaware. */
  spawnHouse(house, opts = {}) {
    this.squad.house = house;
    this.floorAt = house.floorAt && house.levels ? (x, z, y) => house.floorAt(x, z, y) : null;
    const out = [];
    const list = house.enemySpawns || [];
    list.forEach((sp, i) => {
      if (opts.max && i >= opts.max) return;
      const y = sp.y ?? 0;
      const patrol = sp.patrol && sp.patrol.length > 1 ? sp.patrol.map((q) => ({ x: q.x, z: q.z, y: q.y ?? y })) : null;
      const pos = { x: sp.x, y, z: sp.z };
      this.tac.resolve(pos, 0.35, true);
      // the house gives yaw the way the player's is measured (0 looks down -Z); bodies face +Z at 0
      // maps with storeys give the facing in degrees the way bodies are measured (0 faces +Z); the
      // old single-floor house gave radians the way the player's view is measured (0 looks down -Z)
      const yaw = house.levels ? ((sp.yaw ?? 0) * Math.PI) / 180 : (sp.yaw ?? 0) + Math.PI;
      const e = this.spawn(pos.x, pos.z, { y, yaw, patrol, weapon: sp.weapon || pickIndoorWeapon(sp, i) });
      e.brain.room = sp.room ?? null;
      e.spawnInfo = sp;
      out.push(e);
    });
    return out;
  }

  /**
   * Hitscan against every enemy using the skinned hit mesh, out to maxDist.
   * Returns { hit, kill, end, stopped, exitOrigin, exitDir, energy }
   */
  shoot(origin, dir, energy = 1, maxDist = Infinity, exclude = null) {
    const res = { hit: false, kill: false, end: null, stopped: false, exitOrigin: null, exitDir: null, energy };
    // broad phase: distance from each enemy centre to the ray
    const cands = [];
    for (const e of this.enemies) {
      if (e === exclude) continue;
      // their own rounds do not cut down their friends (they hold fire when one is in the way,
      // but people step into a burst); the dead and the dying are fair game
      if (exclude && e.state === 'alive') continue;
      _v.copy(e.center).sub(origin);
      const t = _v.dot(dir);
      if (t < -1.5 || t > maxDist + 1.5) continue;
      const d2 = _v.lengthSq() - t * t;
      if (d2 < 1.45 * 1.45) cands.push({ e, t });
      // rounds cracking past the head are noticed
      if (!exclude && e.state === 'alive' && t > 0 && t < maxDist) {
        _v2.copy(e.head).sub(origin);
        const th = _v2.dot(dir);
        const h2 = _v2.lengthSq() - th * th;
        if (h2 < 1.0) e._near = true;
      }
    }
    cands.sort((a, b) => a.t - b.t);
    for (const c of cands) {
      const e = c.e;
      if (this._skinned !== e) {
        if (e.state === 'alive') e.character.root.updateMatrixWorld(true);
        else e.character.root.updateWorldMatrix(true, true);
        this.proxy.skin(e.character);
        this._skinned = e;
      }
      const hits = this.proxy.raycast(origin, dir, this._hits);
      if (!hits.length || hits[0].t > maxDist) continue;
      const firstPoint = new V3().copy(origin).addScaledVector(dir, hits[0].t);
      const r = e.onBullet(hits, origin, dir, res.energy);
      e._near = false;
      if (!res.hit) res.end = firstPoint;
      res.hit = true;
      res.kill = res.kill || r.killed;
      if (r.stopped) {
        res.stopped = true;
        break;
      }
      res.exitOrigin = r.exit;
      res.exitDir = dir;
      res.energy *= 0.55;
      if (res.energy < 0.12) { res.stopped = true; break; }
    }
    if (!exclude) {
      for (const e of this.enemies) {
        if (e._near) { e._near = false; if (e.state === 'alive') e.brain.onNearMiss(0.45, origin); }
      }
    }
    return res;
  }
}
