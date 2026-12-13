// Physical debris: ejected brass / shotgun hulls and dropped magazines.
import * as THREE from 'three';
import { GROUPS_DEBRIS } from './ragdoll.js';
import { casingGeometry, pistolCasingGeometry, shellGeometry, shellMaterials, buildMagazine, buildPistolMagazine, MAG_BODIES } from './gunmodel.js';

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _e = new THREE.Euler();

// Instanced pools of spent cases. kind = the `eject.casing` of a weapon definition.
// half / radius describe the cylinder collider (axis = the geometry's Y axis).
const CASINGS = {
  // 5.56 brass
  rifle: { max: 160, half: 0.021, radius: 0.0052, mass: 0.012, friction: 0.45, restitution: 0.5, spin: [50, 30, 50], angDamp: 0.35, sound: 'casing', vol: 1, bounces: 3 },
  // 9 mm brass: short and light, rings a little quieter
  pistol: { max: 96, half: 0.0096, radius: 0.0052, mass: 0.004, friction: 0.45, restitution: 0.5, spin: [45, 30, 45], angDamp: 0.35, sound: 'casing', vol: 0.75, bounces: 3 },
  // 12 gauge hull: light plastic with a brass head, dull clatter instead of a ring
  shotgun: { max: 48, half: 0.034, radius: 0.0108, mass: 0.009, friction: 0.6, restitution: 0.32, spin: [18, 10, 18], angDamp: 0.5, sound: 'shellDrop', vol: 1, bounces: 2 },
};
const MAX_MAGS = { rifle: 8, pistol: 6 };

export class Debris {
  constructor(scene, physics, materials, audio) {
    this.physics = physics;
    this.audio = audio;
    this.R = physics.R;

    // ---- casings / hulls
    this.pools = {};
    const geos = { rifle: casingGeometry(false), pistol: pistolCasingGeometry(false), shotgun: shellGeometry(true) };
    const mats = { rifle: materials.brass, pistol: materials.brass, shotgun: shellMaterials(materials) };
    for (const kind of Object.keys(CASINGS)) {
      const cfg = CASINGS[kind];
      const mesh = new THREE.InstancedMesh(geos[kind], mats[kind], cfg.max);
      mesh.count = 0;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      scene.add(mesh);
      const items = [];
      for (let i = 0; i < cfg.max; i++) items.push({ rb: null, bounces: 0, prevVy: 0, live: false, synced: false });
      this.pools[kind] = { cfg, mesh, items, next: 0 };
    }
    // original fields kept for anything that pokes at them
    this.casingMesh = this.pools.rifle.mesh;
    this.casings = this.pools.rifle.items;

    // ---- magazines
    this.magPools = {};
    for (const kind of Object.keys(MAX_MAGS)) {
      const body = MAG_BODIES[kind];
      const center = new THREE.Vector3().fromArray(body.center);
      const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), body.tilt);
      const items = [];
      for (let i = 0; i < MAX_MAGS[kind]; i++) {
        const holder = new THREE.Group();
        const mag = kind === 'pistol' ? buildPistolMagazine(materials, true) : buildMagazine(materials, true);
        mag.position.copy(center).multiplyScalar(-1);
        holder.add(mag);
        holder.visible = false;
        holder.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
        scene.add(holder);
        items.push({ holder, mag, rb: null, hit: 0, prevVy: 0 });
      }
      this.magPools[kind] = { body, center, tilt, items, next: 0 };
    }
    this.mags = this.magPools.rifle.items;
    this.magCenter = this.magPools.rifle.center;
  }

  /**
   * Throw a spent case. quat = orientation of the gun (camera quaternion for the viewmodel).
   * kind: 'rifle' (5.56 brass, default) | 'pistol' (9 mm brass) | 'shotgun' (12 ga hull)
   */
  ejectCasing(pos, vel, quat, kind = 'rifle') {
    const pool = this.pools[kind] || this.pools.rifle;
    const cfg = pool.cfg;
    const R = this.R;
    const world = this.physics.world;
    const i = pool.next;
    pool.next = (pool.next + 1) % cfg.max;
    const c = pool.items[i];
    if (c.rb) world.removeRigidBody(c.rb);
    // case leaves base-first-ish, tumbling
    _e.set(Math.random() * 0.6 - 0.3, 0, Math.PI / 2 + Math.random() * 0.6 - 0.3);
    _q.setFromEuler(_e).premultiply(quat);
    const rb = world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(pos.x, pos.y, pos.z)
        .setRotation(_q)
        .setLinvel(vel.x, vel.y, vel.z)
        .setAngvel({ x: (Math.random() - 0.5) * cfg.spin[0], y: (Math.random() - 0.5) * cfg.spin[1], z: (Math.random() - 0.5) * cfg.spin[2] })
        .setLinearDamping(0.05)
        .setAngularDamping(cfg.angDamp)
        .setCcdEnabled(true)
    );
    world.createCollider(
      R.ColliderDesc.cylinder(cfg.half, cfg.radius).setMass(cfg.mass).setFriction(cfg.friction).setRestitution(cfg.restitution).setCollisionGroups(GROUPS_DEBRIS),
      rb
    );
    c.rb = rb;
    c.bounces = 0;
    c.prevVy = vel.y;
    c.live = true;
    c.synced = false;
    c.age = 0;
    pool.mesh.count = Math.max(pool.mesh.count, i + 1);
  }

  // spent 12 gauge hull
  ejectShell(pos, vel, quat) {
    this.ejectCasing(pos, vel, quat, 'shotgun');
  }

  /**
   * Drop a magazine as a physics object. matrixWorld = world matrix of the seated magazine.
   * kind: 'rifle' (default) | 'pistol'
   */
  dropMag(matrixWorld, vel, empty, kind = 'rifle') {
    const pool = this.magPools[kind] || this.magPools.rifle;
    const body = pool.body;
    const R = this.R;
    const world = this.physics.world;
    const m = pool.items[pool.next];
    pool.next = (pool.next + 1) % pool.items.length;
    if (m.rb) world.removeRigidBody(m.rb);
    matrixWorld.decompose(_p, _q, _s);
    const c = pool.center.clone().applyQuaternion(_q).add(_p);
    const rb = world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(c.x, c.y, c.z)
        .setRotation(_q)
        .setLinvel(vel.x, vel.y, vel.z)
        .setAngvel({ x: (Math.random() - 0.5) * 5, y: (Math.random() - 0.5) * 2, z: (Math.random() - 0.5) * 5 })
        .setAngularDamping(0.4)
        .setCcdEnabled(true)
    );
    const desc = R.ColliderDesc.roundCuboid(body.half[0], body.half[1], body.half[2], body.round)
      .setMass(empty ? body.mass[0] : body.mass[1])
      .setFriction(0.7)
      .setRestitution(0.22)
      .setCollisionGroups(GROUPS_DEBRIS);
    if (body.tilt) desc.setRotation(pool.tilt); // the pistol magazine is raked inside its holder
    world.createCollider(desc, rb);
    m.rb = rb;
    m.hit = 0;
    m.prevVy = vel.y;
    m.holder.visible = true;
    if (m.mag.userData.topRound) m.mag.userData.topRound.visible = !empty;
  }

  _sound(name, pos, vol) {
    try {
      this.audio?.playAt(name, pos, vol);
    } catch (e) {
      /* a missing sound must never take the simulation down */
    }
  }

  update(dt) {
    for (const kind in this.pools) {
      const pool = this.pools[kind];
      const mesh = pool.mesh;
      const cfg = pool.cfg;
      let any = false;
      for (let i = 0; i < mesh.count; i++) {
        const c = pool.items[i];
        if (!c.rb) continue;
        if (c.rb.isSleeping() && c.synced) continue;
        const t = c.rb.translation();
        const r = c.rb.rotation();
        _p.set(t.x, t.y, t.z);
        _q.set(r.x, r.y, r.z, r.w);
        _m.compose(_p, _q, _s.set(1, 1, 1));
        mesh.setMatrixAt(i, _m);
        any = true;
        c.synced = c.rb.isSleeping();
        // bounce detection -> brass tink / hull clatter
        const vy = c.rb.linvel().y;
        if (c.prevVy < -0.6 && vy > -0.05 && t.y < 0.06 && c.bounces < cfg.bounces) {
          this._sound(cfg.sound, _p, Math.min(1, -c.prevVy / 4) * (1 - c.bounces * 0.3) * cfg.vol);
          c.bounces++;
        }
        c.prevVy = vy;
      }
      if (any) mesh.instanceMatrix.needsUpdate = true;
    }
    for (const kind in this.magPools) {
      const light = kind === 'pistol';
      for (const m of this.magPools[kind].items) {
        if (!m.rb) continue;
        const t = m.rb.translation();
        const r = m.rb.rotation();
        m.holder.position.set(t.x, t.y, t.z);
        m.holder.quaternion.set(r.x, r.y, r.z, r.w);
        const vy = m.rb.linvel().y;
        if (m.prevVy < -0.8 && vy > -0.1 && m.hit < 2) {
          this._sound('magDrop', m.holder.position, Math.min(1, -m.prevVy / 4) * (light ? 0.7 : 1));
          m.hit++;
        }
        m.prevVy = vy;
      }
    }
  }
}
