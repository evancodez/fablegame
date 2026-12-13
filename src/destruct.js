// Physically driven damage for world objects (Props).
//
// A prop is breakable when its blueprint carried data.breakable = { material, hp, onBreak?, ... }.
// Damage comes from bullets (onBullet), from hard knocks reported by the physics engine (contact
// force events of colliders that opted in), from explosions and from damage() calls. Breaking
// replaces the prop with what it is made of:
//   - detachable pieces (legs, doors, drawers, books, glass tops) come off one by one as bodies,
//   - wood splits along its length into remains that stay as normal props (still cover, still
//     breakable) with splintered ends,
//   - glass shatters into shards, ceramics and plastics burst into chunks,
//   - electrics spark, flicker and die, lamps go out, gas bottles vent and explode.
// Small bits are cheap instanced debris with small bodies in GROUPS_DEBRIS (not props: nav and
// bullet rays never see them), capped per material, oldest recycled, frozen once at rest.
//
// breakable fields (all optional except material / hp):
//   material   'glass' | 'wood' | 'ceramic' | 'plastic' | 'metal' | 'fabric' | 'cardboard'
//   hp         hit points (energy 1 rifle round = 25 x the material's bullet factor)
//   onBreak    (prop, cause) => void, called just before the prop is removed
//   fracture   'split' | 'shatter' | 'burst' | 'pieces' | 'fall' | 'none'  (default from material)
//   knock      contact force (N) from which knocks hurt; a force of 2.25 x knock destroys outright
//   pieces     detachable parts (furniture.js / geomkit Kit.piece): vertex ranges, colliders, hp
//   electric   { screen?, light? }  sparks, a picture that dies, a light that goes out
//   explosive  { power, radius, fuse: [min, max] }  vents when holed, then goes off
//   spill      'stuffing' | 'feathers' | 'soil' | 'water' | 'liquid' | 'paper' | 'paint'
//   bulletMul  scales bullet damage
import * as THREE from 'three';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { GROUPS_DEBRIS } from './ragdoll.js';
import { GB } from './props.js';
import { rbox } from './geomkit.js';
import { furnMat } from './furnmat.js';
import { registerDestructionSounds } from './destructaudio.js';

const V3 = THREE.Vector3;
const TAU = Math.PI * 2;
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const _v = new V3(), _v2 = new V3(), _v3 = new V3(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4(), _s = new V3();
const _inv = new THREE.Matrix4();
const _box = new THREE.Box3();

// energy 1 = rifle round = 25 hp to wood
export const HP_PER_ENERGY = 25;
export const MATS = {
  glass: { bullet: 1.0, breakSound: 'glassBreak', density: 2500, fracture: 'shatter', debris: 'glass', color: 0xdfe9e6 },
  wood: { bullet: 1.0, breakSound: 'woodBreak', density: 650, fracture: 'split', debris: 'wood', color: 0xb08860 },
  ceramic: { bullet: 1.6, breakSound: 'ceramicBreak', density: 2300, fracture: 'burst', debris: 'ceramic', color: 0xf2f0ea },
  plastic: { bullet: 0.9, breakSound: 'plasticBreak', density: 1000, fracture: 'burst', debris: 'plastic', color: 0x9a9a9a },
  metal: { bullet: 0.35, breakSound: 'hitSheet', density: 2500, fracture: 'burst', debris: 'metal', color: 0x8a8a8a },
  fabric: { bullet: 0.15, breakSound: 'hitFabric', density: 250, fracture: 'none', debris: null, color: 0x8a8070 },
  cardboard: { bullet: 1.0, breakSound: 'hitCardboard', density: 250, fracture: 'burst', debris: 'cardboard', color: 0xb08a5a },
};
// bullet-impact sounds for the finer surface types (the lead can merge this into ballistics' HIT_SOUND)
export const SURFACE_SOUNDS = { glass: 'hitGlass', fabric: 'hitFabric', ceramic: 'hitCeramic', plastic: 'hitPlastic', cardboard: 'hitCardboard', plaster: 'hitConcrete', leaf: 'hitFabric' };

// debris caps (instanced) and frozen-after times
// max = instances kept (oldest recycled); bodies = at most this many with a physics body at once
// (the rest fly as cheap ballistic bits that stop on whatever is under them); bake = seconds a
// body may rest before it is frozen into the picture and its body removed
const POOLS = {
  glass: { max: 220, bodies: 60, bake: 2.5 },
  wood: { max: 120, bodies: 40, bake: 4 },
  ceramic: { max: 100, bodies: 30, bake: 3 },
  plastic: { max: 60, bodies: 20, bake: 3 },
  metal: { max: 40, bodies: 16, bake: 4 },
  cardboard: { max: 40, bodies: 16, bake: 4 },
};
const MAX_CHUNKS = 64;

// =============================================================================================
// instanced debris
// =============================================================================================
function shardProtos(kind) {
  const protos = [];
  if (kind === 'glass') {
    // flat shards: random convex outlines 1 x 1 in xz, thickness 1 along y (scaled to a few mm)
    for (let v = 0; v < 4; v++) {
      const n = 3 + (v % 3);
      const pts = [];
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU + rnd(-0.35, 0.35);
        const r = rnd(0.35, 0.6);
        pts.push([Math.cos(a) * r, Math.sin(a) * r * (v === 3 ? 0.35 : 1)]);
      }
      const g = new GB();
      const top = pts.map(([x, z]) => g.v(x, 0.5, z, 0, 1, 0, x * 0.3, z * 0.3));
      const bot = pts.map(([x, z]) => g.v(x, -0.5, z, 0, -1, 0, x * 0.3, z * 0.3));
      for (let i = 1; i < n - 1; i++) {
        g.triN(top[0], top[i], top[i + 1]);
        g.triN(bot[0], bot[i + 1], bot[i]);
      }
      for (let i = 0; i < n; i++) {
        const [x0, z0] = pts[i], [x1, z1] = pts[(i + 1) % n];
        const nx = z1 - z0, nz = -(x1 - x0);
        const l = Math.hypot(nx, nz) || 1;
        const s = Math.sign(nx * (x0 + x1) + nz * (z0 + z1)) || 1;
        const a = g.v(x0, -0.5, z0, (s * nx) / l, 0, (s * nz) / l, 0, 0), b = g.v(x1, -0.5, z1, (s * nx) / l, 0, (s * nz) / l, 1, 0);
        const c = g.v(x1, 0.5, z1, (s * nx) / l, 0, (s * nz) / l, 1, 1), d = g.v(x0, 0.5, z0, (s * nx) / l, 0, (s * nz) / l, 0, 1);
        g.quadN(a, b, c, d);
      }
      const hull = [];
      for (const [x, z] of pts) hull.push(x, 0.5, z, x, -0.5, z);
      protos.push({ geo: g.geometry(), hull });
    }
  } else if (kind === 'wood') {
    // splinters (tapered), boards (chamfered boxes)
    for (let v = 0; v < 3; v++) {
      const g = new GB();
      if (v === 0) {
        rbox(g, 0, 0, 0, 1, 1, 1, { r: 0.08, seg: 1, tile: [0.5, 0.5], grain: 0 });
        protos.push({ geo: g.geometry(), hull: null });
      } else {
        // a splinter: a box whose ends are pinched to ragged points
        rbox(g, 0, 0, 0, 1, 1, 1, { r: 0, sub: 1, tile: [0.5, 0.5], grain: 0 });
        for (let i = 0; i < g.count; i++) {
          const x = g.P[i * 3];
          const k = Math.abs(x) > 0.49 ? rnd(0.15, 0.5) : 1;
          g.P[i * 3 + 1] *= k;
          g.P[i * 3 + 2] *= k;
          if (Math.abs(x) > 0.49) g.P[i * 3] += Math.sign(x) * rnd(0, 0.15) * v;
        }
        const hull = [];
        for (let i = 0; i < g.count; i++) hull.push(g.P[i * 3], g.P[i * 3 + 1], g.P[i * 3 + 2]);
        protos.push({ geo: g.geometry(), hull });
      }
    }
  } else if (kind === 'ceramic' || kind === 'plastic') {
    for (let v = 0; v < 4; v++) {
      const pts = [];
      // curved plate-ish chunks (pottery) or lumpy bits
      for (let i = 0; i < 10; i++) {
        const a = rnd(0, TAU), r = rnd(0.25, 0.5);
        const curved = kind === 'ceramic' && v < 2;
        pts.push(new V3(Math.cos(a) * r, curved ? rnd(-0.12, 0.12) + (Math.cos(a) * r) ** 2 * 0.6 : rnd(-0.4, 0.4), Math.sin(a) * r));
      }
      const cg = new ConvexGeometry(pts);
      const g = new GB();
      const P = cg.getAttribute('position'), N = cg.getAttribute('normal');
      for (let i = 0; i < P.count; i++) g.v(P.getX(i), P.getY(i), P.getZ(i), N.getX(i), N.getY(i), N.getZ(i), P.getX(i) * 0.5, P.getZ(i) * 0.5);
      for (let i = 0; i < P.count; i += 3) g.tri(i, i + 1, i + 2);
      cg.dispose();
      const hull = [];
      for (const p of pts) hull.push(p.x, p.y, p.z);
      protos.push({ geo: g.geometry(), hull });
    }
  } else {
    // metal / cardboard: plates, one slightly bent
    for (let v = 0; v < 2; v++) {
      const g = new GB();
      rbox(g, 0, 0, 0, 1, 1, 1, { r: 0, sub: v ? 3 : 1, tile: [0.5, 0.5], grain: 0 });
      if (v) for (let i = 0; i < g.count; i++) g.P[i * 3 + 1] += (g.P[i * 3] * g.P[i * 3]) * 0.6;
      const hull = [];
      for (let i = 0; i < g.count; i++) hull.push(g.P[i * 3], g.P[i * 3 + 1], g.P[i * 3 + 2]);
      protos.push({ geo: g.geometry(), hull: v ? hull : null });
    }
  }
  return protos;
}

class DebrisPool {
  constructor(sys, kind, cfg) {
    this.sys = sys;
    this.kind = kind;
    this.cfg = cfg;
    this.protos = shardProtos(kind);
    const mat =
      kind === 'glass' ? furnMat('glass', 0xcfe2dc, { key: 'shard', opacity: 0.14 }).mat
      : kind === 'wood' ? furnMat('veneer', 0xffffff, { key: 'debris' }).mat
      : kind === 'ceramic' ? furnMat('ceramic', 0xffffff, { key: 'debris', rough: 0.2 }).mat
      : kind === 'plastic' ? furnMat('plastic', 0xffffff, { key: 'debris' }).mat
      : kind === 'metal' ? furnMat('enamel', 0xffffff, { key: 'debris', rough: 0.4 }).mat
      : furnMat('cardboard', 0xffffff, { key: 'debris' }).mat;
    const per = Math.ceil(cfg.max / this.protos.length);
    this.slots = [];
    this.meshes = this.protos.map((p) => {
      const m = new THREE.InstancedMesh(p.geo, mat, per);
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = kind !== 'glass';
      m.receiveShadow = true;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.setColorAt(0, new THREE.Color(1, 1, 1));
      m.name = 'debris:' + kind;
      sys.group.add(m);
      return m;
    });
    for (let i = 0; i < per * this.protos.length; i++) this.slots.push({ proto: i % this.protos.length, idx: Math.floor(i / this.protos.length), body: null, live: false, scale: new V3(), age: 0, rest: 0, synced: false });
    this.next = 0;
    this.live = 0;
    this.bodies = 0;
  }

  spawn(pos, quat, sx, sy, sz, vel, angvel, color) {
    const s = this.slots[this.next];
    this.next = (this.next + 1) % this.slots.length;
    this._kill(s);
    const W = this.sys.world, R = this.sys.R;
    const p = this.protos[s.proto];
    s.scale.set(sx, sy, sz);
    s.age = 0;
    s.rest = 0;
    s.synced = false;
    s.bounced = 0;
    s.vy = vel.y;
    // over the body budget (or a tiny bit): a ballistic bit that stops on the first surface below
    if (this.bodies >= this.cfg.bodies || Math.max(sx, sy, sz) < 0.025) {
      const hit = this.sys.props.raycast(pos, _down, 3, this.sys._breaking ? { exclude: this.sys._breaking } : undefined);
      const t = Math.min(sx, sy, sz) * 0.5;
      s.ball = { p: pos.clone(), v: vel.clone(), q: quat.clone(), w: angvel.clone(), floor: (hit ? hit.point.y : 0) + t, lie: rnd(0, TAU) };
      s.live = true;
      const mesh = this.meshes[s.proto];
      mesh.count = Math.max(mesh.count, s.idx + 1);
      mesh.setColorAt(s.idx, _col.set(color));
      mesh.instanceColor.needsUpdate = true;
      this._write(s, pos, quat);
      this.live++;
      return s;
    }
    const bd = R.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y, pos.z)
      .setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w })
      .setLinvel(vel.x, vel.y, vel.z)
      .setAngvel({ x: angvel.x, y: angvel.y, z: angvel.z })
      .setLinearDamping(0.25)
      .setAngularDamping(0.6)
      .setCanSleep(true);
    const body = W.createRigidBody(bd);
    this.bodies++;
    // colliders never thinner than 8 mm (stable stacking on the floor, no tunnelling)
    const tx = Math.max(sx, 0.008), ty = Math.max(sy, 0.008), tz = Math.max(sz, 0.008);
    let cd = null;
    if (p.hull) {
      const pts = new Float32Array(p.hull.length);
      for (let i = 0; i < p.hull.length; i += 3) {
        pts[i] = p.hull[i] * tx;
        pts[i + 1] = p.hull[i + 1] * ty;
        pts[i + 2] = p.hull[i + 2] * tz;
      }
      cd = R.ColliderDesc.convexHull(pts);
    }
    if (!cd) cd = R.ColliderDesc.cuboid(tx / 2, ty / 2, tz / 2);
    const dens = MATS[this.kind === 'cardboard' ? 'cardboard' : this.kind]?.density || 800;
    cd.setDensity(dens).setFriction(0.75).setRestitution(this.kind === 'glass' || this.kind === 'ceramic' ? 0.18 : 0.1).setCollisionGroups(GROUPS_DEBRIS);
    W.createCollider(cd, body);
    s.body = body;
    s.live = true;
    const mesh = this.meshes[s.proto];
    mesh.count = Math.max(mesh.count, s.idx + 1);
    mesh.setColorAt(s.idx, _col.set(color));
    mesh.instanceColor.needsUpdate = true;
    this._write(s, pos, quat);
    this.live++;
    return s;
  }

  _write(s, pos, quat) {
    const mesh = this.meshes[s.proto];
    _m.compose(pos, quat, s.scale);
    mesh.setMatrixAt(s.idx, _m);
    mesh.instanceMatrix.needsUpdate = true;
  }

  _dropBody(s) {
    if (s.body) {
      this.sys.world.removeRigidBody(s.body);
      s.body = null;
      this.bodies--;
    }
  }
  _kill(s) {
    this._dropBody(s);
    s.ball = null;
    if (s.live) {
      this.live--;
      s.live = false;
      const mesh = this.meshes[s.proto];
      _m.makeScale(0, 0, 0);
      mesh.setMatrixAt(s.idx, _m);
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  update(dt) {
    for (const s of this.slots) {
      if (s.live && s.ball) {
        this._ballistic(s, dt);
        continue;
      }
      if (!s.live || !s.body) continue;
      s.age += dt;
      const b = s.body;
      if (b.isSleeping()) {
        if (!s.synced) {
          const t = b.translation(), r = b.rotation();
          this._write(s, _v.set(t.x, t.y, t.z), _q.set(r.x, r.y, r.z, r.w));
          s.synced = true;
        }
        s.rest += dt;
        // frozen in place: the body goes, the picture stays
        if (s.rest > this.cfg.bake) this._dropBody(s);
        continue;
      }
      s.synced = false;
      const t = b.translation();
      if (t.y < -3 || !Number.isFinite(t.y)) {
        this._kill(s);
        continue;
      }
      const r = b.rotation();
      this._write(s, _v.set(t.x, t.y, t.z), _q.set(r.x, r.y, r.z, r.w));
      // landing clinks
      const vy = b.linvel().y;
      if (s.vy < -1.2 && vy > s.vy * 0.4 && s.bounced < 2) {
        s.bounced++;
        if (Math.random() < 0.35) this.sys._clink(this.kind, _v, Math.min(1, -s.vy / 4));
      }
      s.vy = vy;
      // a shard that keeps creeping after a long time is put to rest
      if (s.age > 12) {
        b.setLinvel({ x: 0, y: 0, z: 0 }, false);
        b.setAngvel({ x: 0, y: 0, z: 0 }, false);
        b.sleep();
      }
    }
  }

  _ballistic(s, dt) {
    const B = s.ball;
    if (B.done) return;
    B.v.y -= 9.81 * dt;
    B.v.multiplyScalar(1 - 0.3 * dt);
    B.p.addScaledVector(B.v, dt);
    _q2.setFromEuler(_eul.set(B.w.x * dt, B.w.y * dt, B.w.z * dt));
    B.q.multiply(_q2);
    if (B.p.y <= B.floor) {
      // lands: one small bounce, then lies flat on its broad side
      if (B.v.y < -1.5 && !B.bounced) {
        B.bounced = true;
        B.p.y = B.floor;
        B.v.set(B.v.x * 0.35, -B.v.y * 0.2, B.v.z * 0.35);
        B.w.multiplyScalar(0.4);
        if (Math.random() < 0.3) this.sys._clink(this.kind, B.p, Math.min(1, -s.vy / 4));
      } else {
        B.p.y = B.floor;
        B.q.setFromAxisAngle(_up, B.lie);
        B.done = true;
      }
    }
    if (B.p.y < -3) return this._kill(s);
    this._write(s, B.p, B.q);
  }

  // push everything inside radius r of pos (explosions)
  blast(pos, r, power) {
    for (const s of this.slots) {
      if (!s.live) continue;
      if (s.ball) {
        const d = s.ball.p.distanceTo(pos);
        if (d > r) continue;
        const f = (1 - d / r) ** 2 * power * 9;
        s.ball.v.copy(s.ball.p).sub(pos).normalize().multiplyScalar(f).setY(f * 0.6 + 1);
        s.ball.done = false;
        s.ball.bounced = false;
        const hit = this.sys.props.raycast(s.ball.p.clone().setY(s.ball.p.y + 0.05), _down, 3);
        s.ball.floor = (hit ? hit.point.y : 0) + Math.min(s.scale.x, s.scale.y, s.scale.z) * 0.5;
        continue;
      }
      if (!s.body) {
        // frozen: wake it back up as a body
        const e = new THREE.Matrix4();
        this.meshes[s.proto].getMatrixAt(s.idx, e);
        e.decompose(_v, _q, _s);
        if (_v.distanceTo(pos) > r) continue;
        const col = new THREE.Color();
        this.meshes[s.proto].getColorAt(s.idx, col);
        const sc = s.scale.clone();
        const p = _v.clone(), q = _q.clone();
        this._kill(s);
        this.next = this.slots.indexOf(s);
        this.spawn(p, q, sc.x, sc.y, sc.z, new V3(), new V3(), col);
        continue;
      }
      const t = s.body.translation();
      const d = Math.hypot(t.x - pos.x, t.y - pos.y, t.z - pos.z);
      if (d > r) continue;
      const f = (1 - d / r) ** 2 * power * 9;
      const k = f / Math.max(0.2, d);
      s.body.applyImpulse({ x: (t.x - pos.x) * k * s.body.mass(), y: ((t.y - pos.y) * k + f * 0.5) * s.body.mass(), z: (t.z - pos.z) * k * s.body.mass() }, true);
    }
  }

  clear() {
    for (const s of this.slots) this._kill(s);
    for (const m of this.meshes) m.count = 0;
    this.next = 0;
    this.live = 0;
    this.bodies = 0;
  }
}
const _col = new THREE.Color();
const _down = new THREE.Vector3(0, -1, 0), _up = new THREE.Vector3(0, 1, 0), _eul = new THREE.Euler(), _q2 = new THREE.Quaternion();

// =============================================================================================
// geometry surgery
// =============================================================================================
// Copy the triangles that use vertices in `ranges` out of a merged mesh geometry, recentred.
function extractTriangles(geo, test) {
  const idx = geo.index;
  const attrs = ['position', 'normal', 'uv', 'color'].filter((n) => geo.getAttribute(n));
  const src = attrs.map((n) => geo.getAttribute(n));
  const groups = geo.groups.length ? geo.groups : [{ start: 0, count: idx ? idx.count : geo.getAttribute('position').count, materialIndex: 0 }];
  const out = attrs.map(() => []);
  const outGroups = [];
  let n = 0;
  const vert = (i) => {
    for (let a = 0; a < attrs.length; a++) {
      const s = src[a];
      for (let c = 0; c < s.itemSize; c++) out[a].push(s.array[i * s.itemSize + c]);
    }
    n++;
  };
  for (const g of groups) {
    const start = n;
    for (let t = g.start; t < g.start + g.count; t += 3) {
      const a = idx ? idx.getX(t) : t, b = idx ? idx.getX(t + 1) : t + 1, c = idx ? idx.getX(t + 2) : t + 2;
      if (!test(a, b, c)) continue;
      vert(a);
      vert(b);
      vert(c);
    }
    if (n > start) outGroups.push({ start, count: n - start, materialIndex: g.materialIndex });
  }
  if (!n) return null;
  const g = new THREE.BufferGeometry();
  attrs.forEach((name, a) => g.setAttribute(name, new THREE.Float32BufferAttribute(out[a], src[a].itemSize)));
  for (const gr of outGroups) g.addGroup(gr.start, gr.count, gr.materialIndex);
  return g;
}
const inRanges = (ranges) => (a) => {
  for (const r of ranges) if (a >= r[0] && a < r[1]) return true;
  return false;
};

// Clip a geometry against the plane x[axis] = c, keeping side `side` (+1: >= c, -1: <= c).
// Attributes are interpolated on the cut; returns a non-indexed geometry with groups.
function clipGeometry(geo, axis, c, side) {
  const idx = geo.index;
  const attrs = ['position', 'normal', 'uv', 'color'].filter((n) => geo.getAttribute(n));
  const src = attrs.map((n) => geo.getAttribute(n));
  const groups = geo.groups.length ? geo.groups : [{ start: 0, count: idx ? idx.count : src[0].count, materialIndex: 0 }];
  const out = attrs.map(() => []);
  const outGroups = [];
  let n = 0;
  const P = src[0].array;
  const d = (i) => (P[i * 3 + axis] - c) * side;
  const lerpVert = (i, j, t) => {
    for (let a = 0; a < attrs.length; a++) {
      const s = src[a], k = s.itemSize;
      for (let q = 0; q < k; q++) out[a].push(s.array[i * k + q] + (s.array[j * k + q] - s.array[i * k + q]) * t);
    }
    n++;
  };
  const copyVert = (i) => lerpVert(i, i, 0);
  for (const g of groups) {
    const start = n;
    for (let t = g.start; t < g.start + g.count; t += 3) {
      const v = [idx ? idx.getX(t) : t, idx ? idx.getX(t + 1) : t + 1, idx ? idx.getX(t + 2) : t + 2];
      const dv = v.map(d);
      const inside = dv.map((x) => x >= 0);
      const cnt = inside.filter(Boolean).length;
      if (cnt === 3) {
        copyVert(v[0]);
        copyVert(v[1]);
        copyVert(v[2]);
      } else if (cnt === 0) continue;
      else {
        // polygon clip (Sutherland-Hodgman on one triangle), emitted as a fan
        const poly = [];
        for (let e = 0; e < 3; e++) {
          const i = v[e], j = v[(e + 1) % 3], di = dv[e], dj = dv[(e + 1) % 3];
          if (di >= 0) poly.push([i, i, 0]);
          if ((di >= 0) !== (dj >= 0)) poly.push([i, j, di / (di - dj)]);
        }
        for (let k = 1; k < poly.length - 1; k++) {
          for (const p of [poly[0], poly[k], poly[k + 1]]) lerpVert(p[0], p[1], p[2]);
        }
      }
    }
    if (n > start) outGroups.push({ start, count: n - start, materialIndex: g.materialIndex });
  }
  if (!n) return null;
  const g = new THREE.BufferGeometry();
  attrs.forEach((name, a) => g.setAttribute(name, new THREE.Float32BufferAttribute(out[a], src[a].itemSize)));
  for (const gr of outGroups) g.addGroup(gr.start, gr.count, gr.materialIndex);
  return g;
}

// ragged splintered end: a spiky fan over the rectangle [b0,b1] x [c0,c1] in the cut plane
function splinterCap(gb, axis, at, side, b0, b1, c0, c1) {
  const ax = [axis, (axis + 1) % 3, (axis + 2) % 3];
  const nB = Math.max(2, Math.round((b1 - b0) / 0.012)), nC = Math.max(2, Math.round((c1 - c0) / 0.012));
  const len = Math.min(0.06, Math.max(b1 - b0, c1 - c0) * 0.9);
  const rows = [];
  const col = [1, 1, 1];
  for (let j = 0; j <= nC; j++) {
    const row = [];
    for (let i = 0; i <= nB; i++) {
      const edge = i === 0 || j === 0 || i === nB || j === nC;
      const p = [0, 0, 0];
      p[ax[0]] = at + (edge ? 0 : -side * Math.random() * len * (Math.random() < 0.3 ? 1 : 0.35));
      p[ax[1]] = b0 + ((b1 - b0) * i) / nB;
      p[ax[2]] = c0 + ((c1 - c0) * j) / nC;
      const n = [0, 0, 0];
      n[ax[0]] = -side;
      row.push(gb.v(p[0], p[1], p[2], n[0], n[1], n[2], p[ax[1]] * 3, p[ax[2]] * 3, col));
    }
    rows.push(row);
  }
  for (let j = 0; j < nC; j++) for (let i = 0; i < nB; i++) gb.quadN(rows[j][i], rows[j][i + 1], rows[j + 1][i + 1], rows[j + 1][i]);
}

// =============================================================================================
// Destruction
// =============================================================================================
export class Destruction {
  constructor({ gfx, physics, RAPIER, props, fx, audio, surfaceFx }) {
    registerDestructionSounds();
    this.gfx = gfx;
    this.physics = physics;
    this.world = physics.world;
    this.R = RAPIER || physics.R;
    this.props = props;
    this.fx = fx;
    this.audio = audio;
    this.surfaceFx = surfaceFx;
    this.onExplosion = null;
    this.group = new THREE.Group();
    this.group.name = 'destruction';
    gfx.scene.add(this.group);
    this.state = new Map();
    this.pools = {};
    for (const k of Object.keys(POOLS)) this.pools[k] = new DebrisPool(this, k, POOLS[k]);
    this.chunks = [];
    this.lights = [];
    this.effects = []; // timed effects: { t, dur, fn(dt, e) }
    this.knocks = new Map(); // prop -> { f, handle } strongest knock this frame
    this._vprev = new Map(); // body handle -> linvel at the end of the last update
    this.time = 0;
    this.stats = { broken: 0, pieces: 0, shards: 0, explosions: 0 };
    this.rawWood = furnMat('veneer', 0xf6dfb8, { key: 'raw' }).mat;
    this._blastLight = new THREE.PointLight(0xffa860, 0, 18, 2);
    gfx.scene.add(this._blastLight);
    this._blastT = 0;
    physics.onContactForce((h1, h2, f) => this._contact(h1, h2, f));
    this._wrapFx();
  }

  // ---- bookkeeping ---------------------------------------------------------------------------
  _st(prop) {
    if (!prop || prop.removed) return null;
    let st = this.state.get(prop);
    if (st !== undefined) return st;
    const b = prop.data && prop.data.breakable;
    if (!b || !b.material) {
      this.state.set(prop, null);
      return null;
    }
    const mat = MATS[b.material] ? b.material : 'wood';
    st = {
      prop,
      b,
      mat,
      M: MATS[mat],
      hp: b.hp ?? 50,
      max: b.hp ?? 50,
      pieces: (b.pieces || []).map((p) => ({ ...p, hp: p.hp ?? 1e9, alive: true })),
      knock: b.knock ?? 1e9,
      screenHits: 0,
      screenDead: false,
      lightDead: false,
      venting: null,
      grace: this.time + 0.3,
      dead: false,
      gen: b.gen || 0,
    };
    this.state.set(prop, st);
    return st;
  }

  /** Is this prop breakable (data.breakable)? */
  breakable(prop) {
    return !!this._st(prop);
  }

  // ---- bullets ---------------------------------------------------------------------------------
  /**
   * Call for every bullet striking a prop, after its surface mark / effects, before penetration.
   * hit: { point, normal, dir, energy, exit: {point, normal} | null }
   * Returns { destroyed }: when true the prop is gone (carry the round on through its position).
   */
  onBullet(prop, hit) {
    const res = { destroyed: false };
    const st = this._st(prop);
    const surf = prop.surfaceType || prop.material;
    if (!st || st.dead) return res;
    // ballistics' onPropHit also reports the exit wound (exit === true): cosmetic only
    if (hit.exit === true) {
      const sp = st.b.spill;
      if (sp === 'stuffing' || sp === 'feathers') this._puff(hit.point, hit.dir, 5, sp === 'feathers');
      return res;
    }
    const e = Math.max(0, hit.energy || 0);
    let dmg = e * HP_PER_ENERGY * st.M.bullet * (st.b.bulletMul ?? 1);
    // material reactions that happen whatever the damage
    this._hitReaction(st, hit, surf);
    // pieces along the path (books in a row, a glass top, a leg)
    const pierced = this._piercedPieces(st, hit);
    let absorbed = false;
    for (const pc of pierced) {
      if (pc.hp >= 1e8) continue;
      // a piece takes damage by its own material (a glass top on a steel frame)
      pc.hp -= e * HP_PER_ENERGY * (MATS[pc.mat] ? MATS[pc.mat].bullet : st.M.bullet) * (st.b.bulletMul ?? 1);
      if (pc.absorb || pc.kind === 'glass' || pc.kind === 'leg') absorbed = true;
      if (pc.hp <= 0) this._detach(st, pc, { point: hit.point, dir: hit.dir, energy: e, cause: 'bullet' });
    }
    if (st.dead) return { destroyed: true };
    if (st.b.electric) this._electricHit(st, hit, pierced);
    if (st.b.explosive) this._explosiveHit(st, hit, e);
    if (st.dead) return { destroyed: true };
    this._apply(st, absorbed ? dmg * 0.25 : dmg, { point: hit.point, dir: hit.dir, energy: e, cause: 'bullet' });
    res.destroyed = st.dead;
    return res;
  }

  /** Damage from anything else. o: { point, dir, impulse, cause } */
  damage(prop, amount, o = {}) {
    const st = this._st(prop);
    if (!st || !(amount > 0)) return { destroyed: false };
    if (o.point) {
      const pierced = this._piercedPieces(st, { point: o.point, dir: o.dir || _v3.set(0, -1, 0), exit: null });
      for (const pc of pierced) {
        if (pc.hp >= 1e8) continue;
        pc.hp -= amount;
        if (pc.hp <= 0) this._detach(st, pc, { point: o.point, dir: o.dir, energy: (o.impulse || 0) / 9, cause: o.cause || 'damage' });
      }
    }
    if (st.b.explosive && amount > 20 && !st.venting) this._startVent(st, o.point || prop.mesh.position, o.dir || _v3.set(0, 1, 0), rnd(0.05, 0.4));
    this._apply(st, amount, o);
    return { destroyed: st.dead };
  }

  _apply(st, amount, cause) {
    if (st.dead || !(amount > 0)) return;
    st.hp -= amount;
    if (st.hp <= 0) this._break(st, cause);
  }

  // pieces whose box the round's path crosses (local space), nearest first
  _piercedPieces(st, hit) {
    if (!st.pieces.length) return [];
    const mesh = st.prop.mesh;
    mesh.updateMatrixWorld();
    _inv.copy(mesh.matrixWorld).invert();
    const a = _v.copy(hit.point).addScaledVector(hit.dir, -0.03).applyMatrix4(_inv);
    // without the exit point: through the prop's depth if a round can pass it, else just the face
    let reach = 0.05;
    if (!hit.exit && st.prop.penetrable) {
      const bs = st.prop.mesh.geometry.boundingSphere;
      reach = Math.min(1.2, bs ? bs.radius * 2 : 0.6);
    }
    const endW = hit.exit && hit.exit.point ? hit.exit.point : _v3.copy(hit.point).addScaledVector(hit.dir, reach);
    const b = _v2.copy(endW).applyMatrix4(_inv);
    const out = [];
    for (const pc of st.pieces) {
      if (!pc.alive || !pc.box) continue;
      const [cx, cy, cz, hx, hy, hz] = pc.box;
      const m = 0.008;
      // slab test of segment a-b against the box
      let t0 = 0, t1 = 1, ok = true;
      for (let k = 0; k < 3 && ok; k++) {
        const o = [a.x, a.y, a.z][k], d = [b.x - a.x, b.y - a.y, b.z - a.z][k];
        const lo = [cx - hx, cy - hy, cz - hz][k] - m, hi = [cx + hx, cy + hy, cz + hz][k] + m;
        if (Math.abs(d) < 1e-9) {
          if (o < lo || o > hi) ok = false;
        } else {
          let ta = (lo - o) / d, tb = (hi - o) / d;
          if (ta > tb) [ta, tb] = [tb, ta];
          t0 = Math.max(t0, ta);
          t1 = Math.min(t1, tb);
          if (t0 > t1) ok = false;
        }
      }
      if (ok) out.push([t0, pc]);
    }
    out.sort((p, q) => p[0] - q[0]);
    // a round goes through a few books, not a whole shelf
    return out.slice(0, 4).map((p) => p[1]);
  }

  // ---- knocks ----------------------------------------------------------------------------------
  _contact(h1, h2, f) {
    const pa = this.props.propOf(h1), pb = this.props.propOf(h2);
    if (!(pa && this.state.get(pa) !== null) && !(pb && this.state.get(pb) !== null)) return;
    // The solver reports force spikes far beyond anything physical when it pushes apart deep
    // overlaps (a wine glass wedged under a table leg: 700 kN). A real knock cannot exceed what the
    // lighter body's momentum can deliver in one step, so cap it by that.
    const W = this.world;
    const ca = W.getCollider(h1), cb = W.getCollider(h2);
    const ba = ca && ca.parent(), bb = cb && cb.parent();
    const vel = (b) => {
      if (!b || !b.isDynamic()) return null;
      return this._vprev.get(b.handle) || b.linvel();
    };
    const va = vel(ba), vb = vel(bb);
    const ma = ba && ba.isDynamic() ? ba.mass() : Infinity, mb = bb && bb.isDynamic() ? bb.mass() : Infinity;
    const rx = (va ? va.x : 0) - (vb ? vb.x : 0), ry = (va ? va.y : 0) - (vb ? vb.y : 0), rz = (va ? va.z : 0) - (vb ? vb.z : 0);
    const m = Math.min(ma, mb);
    if (m < Infinity) f = Math.min(f, m * (Math.hypot(rx, ry, rz) + 0.8) * 180);
    for (const h of [h1, h2]) {
      const p = this.props.propOf(h);
      if (!p || p.removed) continue;
      const st = this._st(p);
      if (!st || st.dead) continue;
      const k = this.knocks.get(p);
      if (!k || f > k.f) this.knocks.set(p, { f, handle: h });
    }
  }

  _processKnocks() {
    if (!this.knocks.size) return;
    const list = [...this.knocks];
    this.knocks.clear();
    for (const [prop, { f, handle }] of list) {
      const st = this._st(prop);
      if (!st || st.dead || this.time < st.grace) continue;
      // the piece this collider belongs to (a glass top has its own, lower, limit)
      const ci = prop.colliders.findIndex((c) => c && c.handle === handle);
      const pc = ci >= 0 ? st.pieces.find((p) => p.alive && p.cols && p.cols.includes(ci) && p.hp < 1e8) : null;
      const pos = prop.mesh.position;
      if (pc) {
        const thr = pc.knock ?? st.knock;
        if (f > thr) {
          pc.hp -= (pc.hp0 ?? (pc.hp0 = pc.hp)) * (f / thr - 1) * 0.8 + 0.01;
          if (pc.hp <= 0) {
            this._detach(st, pc, { point: pos, dir: _v3.set(0, -1, 0), energy: 0, cause: 'knock' });
            continue;
          }
        }
      }
      if (f > st.knock && st.max < 1e8) {
        const dmg = st.max * (f / st.knock - 1) * 0.8;
        this._apply(st, dmg, { point: pos.clone(), dir: _v3.set(0, -1, 0).clone(), energy: 0, cause: 'knock' });
      }
      if (st.b.explosive && f > 30000 && !st.venting && !st.dead) this._startVent(st, pos.clone(), _v3.set(0, 1, 0).clone(), rnd(0.2, 1.0));
    }
  }

  // ---- reactions --------------------------------------------------------------------------------
  _hitReaction(st, hit, surf) {
    const sp = st.b.spill;
    const fx = this.fx;
    if (sp === 'stuffing' || sp === 'feathers' || st.mat === 'fabric') this._puff(hit.point, hit.normal, sp === 'feathers' ? 10 : 6, sp === 'feathers');
    if (hit.exit && hit.exit.point && (sp === 'stuffing' || sp === 'feathers')) this._puff(hit.exit.point, hit.exit.normal, 5, sp === 'feathers');
    if (st.mat === 'glass' && st.b.pane) {
      this.audio.playAt('glassCrack', hit.point, 0.8);
      this._glitter(hit.point, hit.dir, 8);
    }
    if (sp === 'paper' && Math.random() < 0.7) this._flecks(hit.point, hit.normal, 6, [0.92, 0.9, 0.85], 0.01);
    if (sp === 'soil') this._flecks(hit.point, hit.normal, 6, [0.22, 0.16, 0.12], 0.012);
    void fx;
    void surf;
  }

  _electricHit(st, hit, pierced) {
    const el = st.b.electric;
    this._sparks(hit.point, hit.normal, 10 + Math.random() * 14);
    if (Math.random() < 0.7) this.audio.playAt('spark', hit.point, 0.7);
    if (el.screen && !st.screenDead) {
      const onScreen = pierced.some((p) => p.kind === 'screen') || this._localZ(st.prop, hit.point) > -0.005;
      if (onScreen) st.screenHits++;
      const mat = this._screenMat(st.prop);
      if (mat) {
        if (st.screenHits >= 2 || st.hp < st.max * 0.45) this._killScreen(st, hit.point);
        else this._flicker(mat, 'emissiveIntensity', 0.6, mat.emissiveIntensity);
      }
    }
    if (el.light && !st.lightDead) {
      const L = this.lights.find((l) => l.prop === st.prop);
      if (L) {
        // a hit to the shade or bulb end kills it, elsewhere it only flickers
        const pc = pierced.find((p) => p.kind === 'bulb');
        if (pc || Math.random() < 0.35) this._killLight(L, true);
        else L.flicker = 0.5;
      }
    }
  }

  _localZ(prop, p) {
    prop.mesh.updateMatrixWorld();
    _inv.copy(prop.mesh.matrixWorld).invert();
    return _v3.copy(p).applyMatrix4(_inv).z;
  }
  _screenMat(prop) {
    const ms = Array.isArray(prop.mesh.material) ? prop.mesh.material : [prop.mesh.material];
    return ms.find((m) => m.userData && m.userData.furnType === 'screen') || null;
  }
  _killScreen(st, at) {
    st.screenDead = true;
    const mat = this._screenMat(st.prop);
    if (!mat) return;
    const base = mat.emissiveIntensity;
    // a last bright stutter, then dark; smoke curls out of the back for a while
    this.effects.push({
      t: 0,
      dur: 0.7,
      fn: (dt, e) => {
        mat.emissiveIntensity = e.t < 0.6 ? (Math.random() < 0.5 ? base * rnd(0.5, 2.2) : 0) : 0;
      },
    });
    this.audio.playAt('spark', at, 1);
    this._smokeFrom(st.prop, 4 + Math.random() * 3);
  }
  _flicker(obj, key, dur, base) {
    this.effects.push({ t: 0, dur, fn: (dt, e) => { obj[key] = e.t >= dur - 0.02 ? base : base * (Math.random() < 0.4 ? rnd(0, 0.4) : rnd(0.8, 1.3)); } });
  }

  // ---- lights ------------------------------------------------------------------------------------
  /** Hang a light on a prop (it follows the prop and dies with it). local: position in prop space. */
  attachLight(prop, light, local) {
    const L = { prop, light, local: local.clone ? local.clone() : new V3(...local), base: light.intensity, dead: false, flicker: 0, tilt: 0 };
    this.lights.push(L);
    if (!light.parent) this.gfx.scene.add(light);
    return L;
  }
  _killLight(L, spark) {
    if (L.dead) return;
    L.dead = true;
    const st = this._st(L.prop);
    if (st) st.lightDead = true;
    const light = L.light, base = L.base;
    if (spark) {
      L.prop.mesh.updateMatrixWorld();
      const p = L.local.clone().applyMatrix4(L.prop.mesh.matrixWorld);
      this._sparks(p, _v3.set(0, -1, 0), 8);
      this.audio.playAt('glassSmall', p, 0.5);
    }
    // the glowing shade / bulb materials go dark too
    const ms = L.prop.removed ? [] : Array.isArray(L.prop.mesh.material) ? L.prop.mesh.material : [L.prop.mesh.material];
    const glow = ms.filter((m) => m.userData && (m.userData.furnType === 'shade' || m.userData.furnType === 'bulb'));
    const gBase = glow.map((m) => m.emissiveIntensity);
    this.effects.push({
      t: 0,
      dur: 0.45,
      fn: (dt, e) => {
        const on = e.t < 0.4 && Math.random() < 0.5;
        light.intensity = on ? base * rnd(0.3, 1.4) : 0;
        glow.forEach((m, i) => (m.emissiveIntensity = on ? gBase[i] : 0));
        if (e.t >= 0.44) {
          light.intensity = 0;
          light.visible = false;
          glow.forEach((m) => (m.emissiveIntensity = 0));
        }
      },
    });
  }
  _updateLights(dt) {
    for (const L of this.lights) {
      if (L.dead) continue;
      const p = L.prop;
      if (p.removed) {
        this._killLight(L, false);
        continue;
      }
      p.mesh.updateMatrixWorld();
      L.light.position.copy(L.local).applyMatrix4(p.mesh.matrixWorld);
      // knocked over: the bulb does not survive long on its side
      const up = _v.set(0, 1, 0).applyQuaternion(p.mesh.quaternion).y;
      if (up < 0.35) {
        L.tilt += dt;
        if (L.tilt > 0.25) this._killLight(L, true);
      } else L.tilt = 0;
      if (L.flicker > 0) {
        L.flicker -= dt;
        L.light.intensity = L.flicker > 0 ? L.base * (Math.random() < 0.3 ? rnd(0, 0.3) : 1) : L.base;
      }
    }
  }

  // ---- explosives ---------------------------------------------------------------------------------
  _explosiveHit(st, hit, energy) {
    if (st.venting) {
      // a second round into a venting bottle often lights it
      if (Math.random() < 0.55 * Math.min(1, energy * 1.5)) this._detonate(st);
      return;
    }
    // a pistol round may only dent it
    if (energy < 0.3 && Math.random() < 0.6) return;
    this._startVent(st, hit.point, hit.normal, null);
  }
  _startVent(st, point, normal, fuse) {
    const ex = st.b.explosive;
    const prop = st.prop;
    prop.mesh.updateMatrixWorld();
    _inv.copy(prop.mesh.matrixWorld).invert();
    const lp = point.clone().applyMatrix4(_inv);
    const ln = normal.clone().transformDirection(_inv);
    const F = fuse ?? rnd(ex.fuse?.[0] ?? 1.2, ex.fuse?.[1] ?? 3);
    st.venting = { lp, ln, t: 0, fuse: F, hiss: 0 };
    this.audio.playAt('gasHiss', point, 1);
  }
  _updateVents(dt) {
    for (const st of this.state.values()) {
      if (!st || !st.venting || st.dead) continue;
      const v = st.venting;
      const prop = st.prop;
      if (prop.removed) continue;
      v.t += dt;
      prop.mesh.updateMatrixWorld();
      const wp = _v.copy(v.lp).applyMatrix4(prop.mesh.matrixWorld);
      const wn = _v2.copy(v.ln).transformDirection(prop.mesh.matrixWorld);
      // jet of escaping gas: a cold white plume, thrust pushes the bottle the other way
      for (let i = 0; i < 3; i++) {
        const s = rnd(4, 9);
        this.fx.alpha.spawn({
          x: wp.x, y: wp.y, z: wp.z, vx: wn.x * s + rnd(-0.4, 0.4), vy: wn.y * s + rnd(-0.2, 0.5), vz: wn.z * s + rnd(-0.4, 0.4),
          size: rnd(0.03, 0.06), grow: rnd(0.6, 1.2), life: rnd(0.4, 0.8), drag: 3.5, gravity: -0.2, r: 0.85, g: 0.86, b: 0.88, alpha: 0.22, soft: 1,
        });
      }
      if (prop.dynamic && prop.body) {
        const thrust = 70 * dt;
        prop.body.applyImpulseAtPoint({ x: -wn.x * thrust, y: -wn.y * thrust, z: -wn.z * thrust }, { x: wp.x, y: wp.y, z: wp.z }, true);
        prop._synced = false;
        prop._fpDirty = true;
      }
      v.hiss -= dt;
      if (v.hiss <= 0) {
        v.hiss = 1.0;
        this.audio.playAt('gasHiss', wp, 0.9);
      }
      if (v.t >= v.fuse) this._detonate(st);
    }
  }
  _detonate(st) {
    if (st.dead) return;
    const ex = st.b.explosive;
    const prop = st.prop;
    prop.mesh.updateMatrixWorld();
    _box.copy(prop.mesh.geometry.boundingBox).applyMatrix4(prop.mesh.matrixWorld);
    const pos = _box.getCenter(new V3());
    st.dead = true;
    this._remove(st, 'explosion');
    // the shell tears into a few big bent plates
    const color = prop.mesh.material && (Array.isArray(prop.mesh.material) ? prop.mesh.material[0] : prop.mesh.material).color;
    for (let i = 0; i < 7; i++) {
      const d = _v.set(rnd(-1, 1), rnd(-0.3, 1), rnd(-1, 1)).normalize();
      const sp = rnd(8, 18);
      this.pools.metal.spawn(_v2.copy(pos).addScaledVector(d, 0.1), _q.setFromEuler(new THREE.Euler(rnd(0, TAU), rnd(0, TAU), 0)), rnd(0.08, 0.2), 0.004, rnd(0.08, 0.18), d.multiplyScalar(sp), _v3.set(rnd(-30, 30), rnd(-30, 30), rnd(-30, 30)), color || 0xb03020);
    }
    this.explode(pos, ex.radius ?? 6, ex.power ?? 1);
  }

  /** Blast: pushes bodies, damages breakables, lights and smokes. Calls onExplosion(pos, radius, power). */
  explode(pos, radius = 5, power = 1) {
    this.stats.explosions++;
    pos = pos.clone();
    this._blastFx(pos, radius, power);
    this.audio.playAt('explosion', pos, 1.4 * power);
    const list = this.props.props.slice();
    for (const p of list) {
      if (p.removed) continue;
      p.mesh.updateMatrixWorld();
      if (!p.mesh.geometry.boundingBox) p.mesh.geometry.computeBoundingBox();
      _box.copy(p.mesh.geometry.boundingBox).applyMatrix4(p.mesh.matrixWorld);
      const c = _box.getCenter(_v);
      _box.clampPoint(pos, _v2);
      const d = _v2.distanceTo(pos);
      if (d > radius) continue;
      // something solid in the way soaks up most of it
      let occ = 1;
      const dir = _v3.copy(c).sub(pos);
      const len = dir.length();
      if (len > 0.3) {
        const h = this.props.raycast(pos, dir, len);
        if (h && h.prop !== p && h.t < len - 0.25 && !h.prop.penetrable) occ = 0.3;
      }
      const f = (1 - d / radius) ** 2 * occ;
      if (p.dynamic && p.body) {
        const m = p.body.mass();
        const imp = Math.min(m * 14, 420 * power * f);
        const k = imp / Math.max(0.01, len);
        p.body.applyImpulseAtPoint({ x: dir.x * k, y: dir.y * k + imp * 0.45, z: dir.z * k }, { x: c.x + rnd(-0.1, 0.1), y: c.y + rnd(0, 0.2), z: c.z + rnd(-0.1, 0.1) }, true);
        p._synced = false;
        p._fpDirty = true;
      }
      if (this._st(p)) this.damage(p, 450 * power * f, { point: _v2.clone(), dir: dir.clone().normalize(), cause: 'explosion' });
    }
    for (const k in this.pools) this.pools[k].blast(pos, radius, power);
    for (const c of this.chunks) {
      if (!c.body) continue;
      const t = c.body.translation();
      const d = Math.hypot(t.x - pos.x, t.y - pos.y, t.z - pos.z);
      if (d > radius) continue;
      const f = (1 - d / radius) ** 2 * power * 10 * c.body.mass();
      c.body.applyImpulse({ x: ((t.x - pos.x) / Math.max(d, 0.2)) * f, y: f * 0.6, z: ((t.z - pos.z) / Math.max(d, 0.2)) * f }, true);
    }
    if (this.onExplosion) this.onExplosion(pos, radius, power);
  }

  _blastFx(pos, radius, power) {
    const A = this.fx.add, B = this.fx.alpha;
    // fireball
    for (let i = 0; i < 26; i++) {
      const d = _v.set(rnd(-1, 1), rnd(-0.2, 1), rnd(-1, 1)).normalize();
      const s = rnd(1, 6) * power;
      A.spawn({ x: pos.x + d.x * 0.2, y: pos.y + d.y * 0.2, z: pos.z + d.z * 0.2, vx: d.x * s, vy: d.y * s + 1, vz: d.z * s, size: rnd(0.35, 0.8) * power, grow: 1.5, life: rnd(0.25, 0.55), drag: 4, gravity: -1.5, r: 3.2, g: rnd(1.3, 2.0), b: 0.45, alpha: 0.9, soft: 1 });
    }
    A.spawn({ x: pos.x, y: pos.y + 0.2, z: pos.z, size: 2.2 * power, grow: 3, life: 0.12, r: 4, g: 3, b: 1.8, alpha: 1, soft: 1 });
    // sparks and burning bits
    for (let i = 0; i < 50; i++) {
      const d = _v.set(rnd(-1, 1), rnd(-0.1, 1), rnd(-1, 1)).normalize();
      const s = rnd(6, 22);
      A.spawn({ x: pos.x, y: pos.y + 0.1, z: pos.z, vx: d.x * s, vy: d.y * s, vz: d.z * s, size: rnd(0.008, 0.02), life: rnd(0.3, 1.2), gravity: 9.8, drag: 0.6, stretch: 0.04, r: 3.5, g: 1.8, b: 0.5, alpha: 1, soft: 0.2 });
    }
    // smoke column and a dust ring along the floor
    for (let i = 0; i < 30; i++) {
      const d = _v.set(rnd(-1, 1), rnd(0, 1), rnd(-1, 1)).normalize();
      const s = rnd(0.5, 3) * power;
      B.spawn({ x: pos.x + d.x * 0.4, y: pos.y + 0.3 + d.y * 0.3, z: pos.z + d.z * 0.4, vx: d.x * s, vy: d.y * s + rnd(0.3, 1.2), vz: d.z * s, size: rnd(0.4, 0.8), grow: rnd(0.4, 0.9), life: rnd(3, 6), drag: 1.4, gravity: -0.15, r: 0.16, g: 0.15, b: 0.14, alpha: rnd(0.35, 0.6), soft: 1, rotVel: rnd(-0.5, 0.5), fadeIn: 0.1 });
    }
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * TAU;
      const s = rnd(3, 7);
      B.spawn({ x: pos.x, y: 0.1, z: pos.z, vx: Math.cos(a) * s, vy: rnd(0.1, 0.5), vz: Math.sin(a) * s, size: rnd(0.2, 0.4), grow: 0.8, life: rnd(1.5, 3), drag: 2.2, gravity: -0.05, r: 0.45, g: 0.42, b: 0.38, alpha: 0.35, soft: 1 });
    }
    this._blastLight.position.copy(pos).y += 0.5;
    this._blastLight.intensity = 900 * power;
    this._blastT = 0.35;
  }

  // wake sleeping things resting on / near a prop (its support may just have gone)
  _wakeAround(prop, grow = 0.4) {
    if (!prop.mesh.geometry.boundingBox) prop.mesh.geometry.computeBoundingBox();
    prop.mesh.updateMatrixWorld();
    const bb = _box.copy(prop.mesh.geometry.boundingBox).applyMatrix4(prop.mesh.matrixWorld);
    bb.min.x -= grow; bb.min.z -= grow; bb.max.x += grow; bb.max.z += grow; bb.max.y += 1.0; bb.min.y -= 0.05;
    for (const p of this.props._dynamic) {
      if (p === prop || p.removed || !p.body.isSleeping()) continue;
      const t = p.body.translation();
      if (t.x > bb.min.x && t.x < bb.max.x && t.z > bb.min.z && t.z < bb.max.z && t.y > bb.min.y && t.y < bb.max.y) {
        p.body.wakeUp();
        p._synced = false;
      }
    }
    for (const c of this.chunks) if (c.body && c.body.isSleeping()) {
      const t = c.body.translation();
      if (t.x > bb.min.x && t.x < bb.max.x && t.z > bb.min.z && t.z < bb.max.z && t.y > bb.min.y && t.y < bb.max.y) c.body.wakeUp();
    }
  }

  // ---- pieces --------------------------------------------------------------------------------------
  _detach(st, pc, cause) {
    if (!pc.alive) return;
    pc.alive = false;
    const prop = st.prop;
    this.stats.pieces++;
    // take its colliders out of the body
    for (const ci of pc.cols || []) {
      const c = prop.colliders[ci];
      if (c && this.world.getCollider(c.handle)) {
        this.world.removeCollider(c, true);
        this.props._byHandle && this.props._byHandle.delete(c.handle);
      }
    }
    if (prop.body && prop.dynamic) prop.body.wakeUp();
    prop._fpDirty = true;
    if (pc.cols && pc.cols.length) this._wakeAround(prop, 0.05);
    // the geometry: copy it out (for a falling chunk), then collapse it in the prop's mesh
    const geo = prop.mesh.geometry;
    const test = inRanges(pc.ranges || []);
    let chunkGeo = null;
    if (pc.detach === 'chunk' && pc.ranges && pc.ranges.length) chunkGeo = extractTriangles(geo, (a) => test(a));
    if (pc.ranges && pc.ranges.length) {
      const P = geo.getAttribute('position');
      for (const [s, e] of pc.ranges) {
        const x = P.getX(s), y = P.getY(s), z = P.getZ(s);
        for (let i = s; i < e; i++) P.setXYZ(i, x, y, z);
      }
      P.needsUpdate = true;
    }
    prop.mesh.updateMatrixWorld();
    const M = prop.mesh.matrixWorld;
    if (pc.detach === 'shatter') {
      this._shatterBox(pc.box, M, cause, pc.tempered);
      this.audio.playAt(pc.box[3] * pc.box[4] * pc.box[5] > 2e-4 || pc.box[3] > 0.2 ? 'glassBreak' : 'glassSmall', _v.set(pc.box[0], pc.box[1], pc.box[2]).applyMatrix4(M), 0.9);
      if (pc.kind === 'bulb') {
        const L = this.lights.find((l) => l.prop === prop);
        if (L) this._killLight(L, true);
      }
    } else if (chunkGeo) {
      this._spawnChunk(st, chunkGeo, pc, cause);
      const snd = pc.mat === 'metal' ? 'hitMetal' : pc.kind === 'book' ? 'hitCardboard' : 'woodBreak';
      this.audio.playAt(snd, _v.set(pc.box[0], pc.box[1], pc.box[2]).applyMatrix4(M), pc.kind === 'book' ? 0.4 : 0.7);
      if (pc.mat === 'wood') this._splinters(_v.set(pc.box[0], pc.box[1], pc.box[2]).applyMatrix4(M).clone(), cause.dir || _v3.set(0, -1, 0), 5, this._woodColor(st));
    }
    // book rows lose their collider once most of the books are gone
    if (pc.kind === 'book') {
      const num = parseInt(pc.name.slice(4), 10);
      for (const row of st.pieces) {
        if (row.kind !== 'row' || !row.alive || !row.rowOf) continue;
        const [a, b] = row.rowOf;
        if (num < a || num >= b) continue;
        let alive = 0;
        for (const q of st.pieces) if (q.kind === 'book' && q.alive && +q.name.slice(4) >= a && +q.name.slice(4) < b) alive++;
        if (alive < (b - a) * 0.45) this._detach(st, row, cause);
      }
    }
    // a thing that has lost what held it up: legs
    if (pc.kind === 'leg') {
      const legs = st.pieces.filter((p) => p.kind === 'leg' && p.alive).length;
      if (legs === 0 && st.b.fracture === 'pieces') this._break(st, cause);
    }
  }

  _spawnChunk(st, geo, pc, cause) {
    const prop = st.prop;
    geo.computeBoundingBox();
    const bb = geo.boundingBox;
    const c = bb.getCenter(new V3());
    geo.translate(-c.x, -c.y, -c.z);
    const P = geo.getAttribute('position');
    const mats = st.b.baseMats || (Array.isArray(prop.mesh.material) ? prop.mesh.material : [prop.mesh.material]);
    const mesh = new THREE.Mesh(geo, mats.length === 1 ? mats[0] : mats);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = 'chunk:' + (pc.kind || 'piece');
    prop.mesh.updateMatrixWorld();
    const wp = c.clone().applyMatrix4(prop.mesh.matrixWorld);
    const q = prop.mesh.getWorldQuaternion(new THREE.Quaternion());
    mesh.position.copy(wp);
    mesh.quaternion.copy(q);
    this.group.add(mesh);
    // body: convex hull of (a subsample of) the piece's vertices
    const R = this.R;
    const step = Math.max(1, Math.floor(P.count / 120));
    const pts = [];
    for (let i = 0; i < P.count; i += step) pts.push(P.getX(i), P.getY(i), P.getZ(i));
    let cd = pts.length >= 12 ? R.ColliderDesc.convexHull(new Float32Array(pts)) : null;
    const size = bb.getSize(new V3());
    if (!cd) cd = R.ColliderDesc.cuboid(Math.max(0.005, size.x / 2), Math.max(0.005, size.y / 2), Math.max(0.005, size.z / 2));
    const mass = pc.mass || Math.max(0.2, size.x * size.y * size.z * (MATS[pc.mat]?.density || 600));
    cd.setMass(mass).setFriction(0.7).setRestitution(0.1).setCollisionGroups(GROUPS_DEBRIS);
    // starts with the parent's motion plus the push of whatever knocked it off
    let lv = { x: 0, y: 0, z: 0 };
    if (prop.body && prop.dynamic) {
      const v = prop.body.linvel();
      lv = { x: v.x, y: v.y, z: v.z };
    }
    const push = cause.dir ? Math.min(6, (cause.energy || 0.3) * 9 / mass + 0.3) : 0.3;
    const d = cause.dir || _v3.set(0, 0, 0);
    const bd = R.RigidBodyDesc.dynamic()
      .setTranslation(wp.x, wp.y, wp.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setLinvel(lv.x + d.x * push + rnd(-0.3, 0.3), lv.y + d.y * push + rnd(0, 0.6), lv.z + d.z * push + rnd(-0.3, 0.3))
      .setAngvel({ x: rnd(-4, 4), y: rnd(-4, 4), z: rnd(-4, 4) })
      .setLinearDamping(0.1)
      .setAngularDamping(0.5)
      .setCcdEnabled(Math.min(size.x, size.y, size.z) < 0.03)
      .setCanSleep(true);
    const body = this.world.createRigidBody(bd);
    this.world.createCollider(cd, body);
    const ch = { mesh, body, age: 0, rest: 0, kind: pc.kind, vy: 0, bounced: 0, mat: pc.mat };
    this.chunks.push(ch);
    while (this.chunks.length > MAX_CHUNKS) this._removeChunk(this.chunks[0]);
    return ch;
  }
  _removeChunk(ch) {
    const i = this.chunks.indexOf(ch);
    if (i >= 0) this.chunks.splice(i, 1);
    if (ch.body) this.world.removeRigidBody(ch.body);
    this.group.remove(ch.mesh);
    ch.mesh.geometry.dispose();
  }
  _updateChunks(dt) {
    for (const ch of this.chunks) {
      ch.age += dt;
      const b = ch.body;
      if (!b) continue;
      if (b.isSleeping()) {
        if (!ch.synced) {
          const t = b.translation(), r = b.rotation();
          ch.mesh.position.set(t.x, t.y, t.z);
          ch.mesh.quaternion.set(r.x, r.y, r.z, r.w);
          ch.synced = true;
        }
        continue;
      }
      ch.synced = false;
      const t = b.translation(), r = b.rotation();
      if (t.y < -3 || !Number.isFinite(t.y)) {
        b.setTranslation({ x: t.x, y: 0.3, z: t.z }, true);
        b.setLinvel({ x: 0, y: 0, z: 0 }, true);
        continue;
      }
      ch.mesh.position.set(t.x, t.y, t.z);
      ch.mesh.quaternion.set(r.x, r.y, r.z, r.w);
      const vy = b.linvel().y;
      if (ch.vy < -1.5 && vy > ch.vy * 0.4 && ch.bounced < 2) {
        ch.bounced++;
        const s = ch.mat === 'metal' ? 'hitMetal' : ch.kind === 'book' ? 'hitCardboard' : 'clatter';
        this.audio.playAt(s, ch.mesh.position, Math.min(1, -ch.vy / 5) * 0.6);
      }
      ch.vy = vy;
      if (ch.age > 15) {
        b.setLinvel({ x: 0, y: 0, z: 0 }, false);
        b.setAngvel({ x: 0, y: 0, z: 0 }, false);
        b.sleep();
      }
    }
  }

  // ---- breaking -------------------------------------------------------------------------------------
  _break(st, cause = {}) {
    if (st.dead) return;
    st.dead = true;
    this._breaking = st.prop;
    try {
      this._breakInner(st, cause);
    } finally {
      this._breaking = null;
    }
  }
  _breakInner(st, cause) {
    this.stats.broken++;
    const prop = st.prop;
    const b = st.b;
    if (b.onBreak) {
      try {
        b.onBreak(prop, cause);
      } catch (e) {
        console.error('destruction: onBreak threw', e);
      }
    }
    const fr = b.fracture || st.M.fracture;
    prop.mesh.updateMatrixWorld();
    const M = prop.mesh.matrixWorld.clone();
    const geo = prop.mesh.geometry;
    if (!geo.boundingBox) geo.computeBoundingBox();
    const lb = geo.boundingBox.clone();
    const center = lb.getCenter(new V3()).applyMatrix4(M);
    const L = this.lights.find((l) => l.prop === prop);
    if (L) this._killLight(L, true);
    if (b.electric) {
      this._sparks(center, _v3.set(0, 1, 0), 30);
      this.audio.playAt('spark', center, 1);
    }
    if (fr === 'none') {
      // nothing structural gives way (fabric, a lamp whose bulb is gone)
      st.dead = false;
      st.hp = 1e9;
      return;
    }
    this.audio.playAt(st.M.breakSound, center, 1);
    this._spill(st, center, cause);
    if (fr === 'shatter') {
      // the whole thing is glass: a pane, a glass shelf
      const ext = lb.getSize(new V3());
      this._shatterBox([(lb.min.x + lb.max.x) / 2, (lb.min.y + lb.max.y) / 2, (lb.min.z + lb.max.z) / 2, ext.x / 2, ext.y / 2, ext.z / 2], M, cause, b.tempered);
      if (b.pane) this._rimTeeth(lb, M);
      this._remove(st, cause);
      return;
    }
    if (fr === 'pieces' || fr === 'fall') {
      // everything still attached falls apart into its parts, the rest goes as one chunk
      for (const pc of st.pieces) {
        if (!pc.alive) continue;
        if (pc.detach === 'shatter') this._detach(st, pc, cause);
      }
      const alive = st.pieces.filter((p) => p.alive && p.ranges && p.ranges.length && p.detach === 'chunk');
      if (fr === 'pieces') for (const pc of alive) this._detach(st, pc, cause);
      // remainder: triangles not in any piece still standing
      const used = st.pieces.filter((p) => (fr === 'pieces' ? true : !p.alive)).flatMap((p) => p.ranges || []);
      const inUsed = inRanges(used);
      const rest = extractTriangles(prop.mesh.geometry, (a) => !inUsed(a));
      if (rest) {
        rest.computeBoundingBox();
        const s = rest.boundingBox.getSize(new V3());
        if (s.x * s.y * s.z > 1e-6 && Math.max(s.x, s.y, s.z) > 0.02) {
          const ranges = [[0, rest.getAttribute('position').count]];
          void ranges;
          this._spawnChunkFromGeo(st, rest, cause, fr === 'fall' ? (prop.mass || 5) : (prop.mass || 5) * 0.4);
        } else rest.dispose();
      }
      this._remove(st, cause);
      return;
    }
    if (fr === 'split' && st.gen < 2) {
      if (this._split(st, cause, lb, M)) {
        this._remove(st, cause);
        return;
      }
    }
    // burst: chunks from the bounds and material
    this._burst(st, lb, M, cause);
    this._remove(st, cause);
  }

  _spawnChunkFromGeo(st, geo, cause, mass) {
    const pc = { kind: 'remains', mass, mat: st.mat, ranges: null };
    return this._spawnChunk(st, geo, pc, cause);
  }

  _remove(st, cause) {
    const prop = st.prop;
    st.dead = true;
    const L = this.lights.find((l) => l.prop === prop);
    if (L) this._killLight(L, false);
    if (!prop.removed) {
      this._wakeAround(prop, 0.1);
      this.props.remove(prop);
    }
    void cause;
  }

  // Split along the longest local axis at the hit, into remains that become props again.
  _split(st, cause, lb, M) {
    const prop = st.prop;
    const size = lb.getSize(new V3());
    const axis = size.x >= size.y && size.x >= size.z ? 0 : size.z >= size.y ? 2 : 1;
    if (size.getComponent(axis) < 0.35) return false;
    _inv.copy(M).invert();
    const hp = cause.point ? cause.point.clone().applyMatrix4(_inv) : lb.getCenter(new V3());
    const lo = lb.min.getComponent(axis), hi = lb.max.getComponent(axis);
    const span = hi - lo;
    const at = clamp(hp.getComponent(axis) + rnd(-0.05, 0.05) * span, lo + span * 0.3, hi - span * 0.3);
    const geo = prop.mesh.geometry;
    const parts = [];
    const mats = st.b.baseMats || (Array.isArray(prop.mesh.material) ? prop.mesh.material : [prop.mesh.material]);
    const q = new THREE.Quaternion(), pos = new V3(), sc = new V3();
    M.decompose(pos, q, sc);
    let lv = { x: 0, y: 0, z: 0 }, av = { x: 0, y: 0, z: 0 };
    if (prop.body && prop.dynamic) {
      lv = prop.body.linvel();
      av = prop.body.angvel();
    }
    for (const side of [-1, 1]) {
      const g = clipGeometry(geo, axis, at, side);
      if (!g) continue;
      // colliders on this side (boxes clipped at the plane)
      const cols = [];
      const blueprintCols = this._colliderDescs(prop);
      for (const c of blueprintCols) {
        if (c.s === 'box' && !c.yaw) {
          const lo2 = c.p[axis] - c.h[axis], hi2 = c.p[axis] + c.h[axis];
          const a = side > 0 ? Math.max(lo2, at) : lo2, b = side > 0 ? hi2 : Math.min(hi2, at);
          if (b - a < 0.01) continue;
          const h = c.h.slice(), p = c.p.slice();
          // 3 mm short of the cut so the two halves do not start in contact
          const a2 = side > 0 && a === at ? a + 0.003 : a, b2 = side < 0 && b === at ? b - 0.003 : b;
          h[axis] = (b2 - a2) / 2;
          p[axis] = (a2 + b2) / 2;
          cols.push({ s: 'box', h, p });
          // splintered end where the board was broken
          if ((side > 0 && lo2 < at) || (side < 0 && hi2 > at)) {
            const o = [(axis + 1) % 3, (axis + 2) % 3];
            cols._caps = cols._caps || [];
            cols._caps.push([c.p[o[0]] - c.h[o[0]], c.p[o[0]] + c.h[o[0]], c.p[o[1]] - c.h[o[1]], c.p[o[1]] + c.h[o[1]]]);
          }
        } else {
          const cp = c.s === 'hull' ? null : c.p;
          const cc = cp ? cp[axis] : 0;
          if ((cc - at) * side >= 0) cols.push(c);
        }
      }
      if (!cols.length) continue;
      // splinter caps as an extra material group (raw wood)
      let geo2 = g;
      const caps = cols._caps || [];
      if (caps.length) {
        const cg = new GB();
        for (const [b0, b1, c0, c1] of caps) splinterCap(cg, axis, at, side, b0, b1, c0, c1);
        const capGeo = cg.geometry();
        const merged = mergeWithGroup(g, capGeo, mats.length);
        capGeo.dispose();
        g.dispose();
        geo2 = merged;
      }
      parts.push({ side, geo: geo2, cols });
    }
    if (!parts.length) return false;
    const mass = prop.mass || 20;
    const total = parts.reduce((s, p) => s + p.cols.reduce((a, c) => a + vol(c), 0), 0) || 1;
    for (const part of parts) {
      const g = part.geo;
      g.computeBoundingBox();
      const bb = g.boundingBox;
      const ctr = new V3((bb.min.x + bb.max.x) / 2, bb.min.y, (bb.min.z + bb.max.z) / 2);
      g.translate(-ctr.x, -ctr.y, -ctr.z);
      for (const c of part.cols) {
        if (c.p) c.p = [c.p[0] - ctr.x, c.p[1] - ctr.y, c.p[2] - ctr.z];
        else if (c.pts) c.pts = c.pts.map((v, i) => v - [ctr.x, ctr.y, ctr.z][i % 3]);
      }
      g.computeBoundingBox();
      g.computeBoundingSphere();
      const size2 = g.boundingBox.getSize(new V3());
      const m = mass * (part.cols.reduce((a, c) => a + vol(c), 0) / total);
      const allMats = part.geo.groups.some((gr) => gr.materialIndex >= mats.length) ? [...mats, this.rawWood] : mats;
      const mesh = new THREE.Mesh(g, allMats.length === 1 ? allMats[0] : allMats);
      const wpos = ctr.clone().applyMatrix4(M);
      const small = Math.max(size2.x, size2.y, size2.z) < 0.3;
      if (small) {
        this._spawnChunk(st, g, { kind: 'remains', mass: m, mat: st.mat }, cause);
        continue;
      }
      const bp = {
        kind: prop.kind + 'Part',
        material: prop.material,
        surfaceType: prop.surfaceType,
        mesh,
        colliders: part.cols,
        hx: size2.x / 2,
        hz: size2.z / 2,
        height: size2.y,
        dynamic: true,
        mass: Math.max(1, m),
        penetrable: prop.penetrable,
        pen: prop.pen,
        contactEvents: true,
        contactThreshold: Math.max(200, st.knock * 1.2),
        friction: 0.7,
        data: {
          furn: prop.data && prop.data.furn ? { ...prop.data.furn, kind: prop.kind + 'Part', remains: true } : { kind: prop.kind + 'Part', remains: true },
          breakable: { material: st.b.material, hp: Math.max(20, st.max * 0.45), fracture: size2.length() > 0.7 ? 'split' : 'burst', knock: st.knock * 1.6, baseMats: allMats, gen: st.gen + 1, spill: st.b.spill },
        },
      };
      const np = this.props.add(bp, { quat: q, pos: wpos });
      // keep the parent's motion, plus a shove apart and the round's push
      const push = (cause.energy || 0) * 9;
      const axW = new V3().setComponent(axis, 1).applyQuaternion(q);
      np.body.setLinvel({ x: lv.x + axW.x * part.side * 0.6, y: lv.y + 0.3, z: lv.z + axW.z * part.side * 0.6 }, true);
      np.body.setAngvel({ x: av.x + rnd(-1, 1), y: av.y, z: av.z + rnd(-1, 1) }, true);
      if (cause.dir && push > 0) np.body.applyImpulse({ x: cause.dir.x * push, y: cause.dir.y * push, z: cause.dir.z * push }, true);
      const st2 = this._st(np);
      if (st2) st2.grace = this.time + 1.2;
    }
    // splinters and dust from the break
    const at3 = cause.point ? cause.point.clone() : lb.getCenter(new V3()).applyMatrix4(M);
    this._splinters(at3, cause.dir || _v3.set(0, 1, 0), 14, this._woodColor(st));
    this._dust(at3, 8, [0.55, 0.48, 0.38]);
    return true;
  }

  // the colliders of a prop as blueprint descriptions (from the live Rapier shapes)
  _colliderDescs(prop) {
    const R = this.R;
    const out = [];
    const bt = prop.body.translation(), br = prop.body.rotation();
    const bq = new THREE.Quaternion(br.x, br.y, br.z, br.w), bqi = bq.clone().invert();
    for (const c of prop.colliders) {
      if (!c || !this.world.getCollider(c.handle)) continue;
      const t = c.translation(), r = c.rotation();
      const lp = new V3(t.x - bt.x, t.y - bt.y, t.z - bt.z).applyQuaternion(bqi);
      const lq = bqi.clone().multiply(new THREE.Quaternion(r.x, r.y, r.z, r.w));
      const type = c.shapeType();
      if (type === R.ShapeType.Cuboid) {
        const he = c.halfExtents();
        const yaw = 2 * Math.atan2(lq.y, lq.w);
        const pure = Math.abs(lq.x) < 1e-4 && Math.abs(lq.z) < 1e-4;
        out.push({ s: 'box', h: [he.x, he.y, he.z], p: [lp.x, lp.y, lp.z], yaw: pure && Math.abs(yaw) > 1e-4 ? yaw : 0 });
      } else if (type === R.ShapeType.Cylinder) {
        out.push({ s: 'cyl', hh: c.halfHeight(), r: c.radius(), p: [lp.x, lp.y, lp.z] });
      } else {
        // hull or anything else: use its local AABB as a box
        const v = c.vertices ? c.vertices() : null;
        if (v && v.length) {
          const pts = [];
          for (let i = 0; i < v.length; i += 3) {
            const p = new V3(v[i], v[i + 1], v[i + 2]).applyQuaternion(lq).add(lp);
            pts.push(p.x, p.y, p.z);
          }
          out.push({ s: 'hull', pts });
        }
      }
    }
    // the prop's frame is the mesh frame; body and mesh share the transform
    return out;
  }

  _burst(st, lb, M, cause) {
    const prop = st.prop;
    const kind = st.M.debris || 'wood';
    const pool = this.pools[kind] || this.pools.wood;
    const size = lb.getSize(new V3());
    const vol = size.x * size.y * size.z;
    const n = clamp(Math.round(Math.cbrt(vol) * 40), 6, kind === 'glass' ? 40 : 24);
    const color = this._mainColor(prop, st);
    const q = new THREE.Quaternion();
    M.decompose(_v3, q, _s);
    const origin = cause.point ? cause.point : lb.getCenter(new V3()).applyMatrix4(M);
    const piece = Math.cbrt(vol / n);
    let lv = { x: 0, y: 0, z: 0 };
    if (prop.body && prop.dynamic) lv = prop.body.linvel();
    for (let i = 0; i < n; i++) {
      const lp = new V3(rnd(lb.min.x, lb.max.x), rnd(lb.min.y, lb.max.y), rnd(lb.min.z, lb.max.z));
      const wp = lp.applyMatrix4(M);
      const away = wp.clone().sub(origin);
      const d = away.length() || 1;
      away.divideScalar(d);
      const sp = rnd(0.5, 2.5) + (cause.energy || 0) * 2 / (0.5 + d * 4);
      const vel = new V3(lv.x + away.x * sp + (cause.dir ? cause.dir.x * 1.5 : 0), lv.y + away.y * sp + rnd(0.2, 1.5), lv.z + away.z * sp + (cause.dir ? cause.dir.z * 1.5 : 0));
      const s = piece * rnd(0.5, 1.1);
      const flat = kind === 'cardboard' || kind === 'metal';
      pool.spawn(wp, _q.setFromEuler(new THREE.Euler(rnd(0, TAU), rnd(0, TAU), rnd(0, TAU))), clamp(s * (flat ? 1.6 : 1), 0.015, 0.25), clamp(flat ? 0.004 : s * rnd(0.4, 1), 0.006, 0.2), clamp(s * rnd(0.7, 1.4), 0.015, 0.25), vel, new V3(rnd(-12, 12), rnd(-12, 12), rnd(-12, 12)), color);
      this.stats.shards++;
    }
    this._dust(origin, 6, kind === 'ceramic' ? [0.8, 0.78, 0.74] : [0.5, 0.46, 0.4]);
  }

  // glass: shards over a (local) box, flat in its thinnest direction
  _shatterBox(box, M, cause, tempered) {
    const [cx, cy, cz, hx, hy, hz] = box;
    const h = [hx, hy, hz];
    const thin = hx <= hy && hx <= hz ? 0 : hy <= hz ? 1 : 2;
    const a = (thin + 1) % 3, b = (thin + 2) % 3;
    const area = 4 * h[a] * h[b];
    const n = tempered ? clamp(Math.round(area * 200), 20, 110) : clamp(Math.round(area * 55), 4, 70);
    const cell = Math.sqrt(area / n);
    const q = new THREE.Quaternion();
    M.decompose(_v3, q, _s);
    // shard plane orientation: local y of the shard prototype is the thin axis
    const up = new V3().setComponent(thin, 1);
    const qShard = new THREE.Quaternion().setFromUnitVectors(new V3(0, 1, 0), up);
    _inv.copy(M).invert();
    const hitL = cause.point ? cause.point.clone().applyMatrix4(_inv) : new V3(cx, cy, cz);
    const thick = Math.max(0.004, h[thin] * 2);
    const dir = cause.dir || new V3(0, -1, 0);
    const cols = [0xdfe9e6, 0xd8e6e2, 0xe6eeea];
    for (let i = 0; i < n; i++) {
      const lp = new V3(cx, cy, cz);
      lp.setComponent(a, [cx, cy, cz][a] + rnd(-1, 1) * h[a] * 0.92);
      lp.setComponent(b, [cx, cy, cz][b] + rnd(-1, 1) * h[b] * 0.92);
      const dist = lp.distanceTo(hitL);
      const wp = lp.clone().applyMatrix4(M);
      // near the strike the glass is thrown along the round, further out it mostly drops
      const k = cause.cause === 'bullet' ? Math.max(0, 1 - dist / 0.5) * 3.5 : 0;
      const vel = new V3(dir.x * k + rnd(-0.4, 0.4), dir.y * k + rnd(-0.6, 0.4), dir.z * k + rnd(-0.4, 0.4));
      if (cause.cause === 'knock') vel.y -= rnd(0.5, 2);
      const qq = q.clone().multiply(qShard).multiply(_q.setFromAxisAngle(_v.set(0, 1, 0), rnd(0, TAU)));
      const s = tempered ? cell * rnd(0.6, 1.0) : cell * rnd(0.6, 1.5);
      this.pools.glass.spawn(wp, qq, s, thick, s * rnd(0.5, 1.2), vel, new V3(rnd(-6, 6), rnd(-6, 6), rnd(-6, 6)), cols[i % 3]);
      this.stats.shards++;
    }
    const wc = new V3(cx, cy, cz).applyMatrix4(M);
    this._glitter(wc, dir, 18);
    this.effects.push({ t: 0, dur: 0.6, done: false, fn: (dt, e) => { if (e.t > 0.4 && !e.done) { e.done = true; this.audio.playAt('glassTinkle', new V3(wc.x, 0.05, wc.z), 0.7); } } });
  }

  // jagged teeth of glass left in the frame of a broken window (visual only)
  _rimTeeth(lb, M) {
    const g = new GB();
    const size = lb.getSize(new V3());
    const thin = size.x <= size.y && size.x <= size.z ? 0 : size.y <= size.z ? 1 : 2;
    const a = (thin + 1) % 3, b = (thin + 2) % 3;
    const min = lb.min, max = lb.max;
    const mid = lb.getCenter(new V3());
    const edges = [[a, min.getComponent(b), 1], [a, max.getComponent(b), -1], [b, min.getComponent(a), 1], [b, max.getComponent(a), -1]];
    const nrm = [0, 0, 0];
    nrm[thin] = 1;
    for (const [along, at, inward] of edges) {
      const other = along === a ? b : a;
      const lo = min.getComponent(along), hi = max.getComponent(along);
      let t = lo;
      while (t < hi - 0.01) {
        const w = Math.min(hi - t, rnd(0.03, 0.12));
        const depth = Math.random() < 0.25 ? rnd(0.05, 0.16) : rnd(0.008, 0.04);
        const p0 = [0, 0, 0], p1 = [0, 0, 0], p2 = [0, 0, 0];
        p0[thin] = p1[thin] = p2[thin] = mid.getComponent(thin);
        p0[along] = t;
        p0[other] = at;
        p1[along] = t + w;
        p1[other] = at;
        p2[along] = t + w * rnd(0.2, 0.8);
        p2[other] = at + inward * depth;
        const i0 = g.v(p0[0], p0[1], p0[2], nrm[0], nrm[1], nrm[2], 0, 0);
        const i1 = g.v(p1[0], p1[1], p1[2], nrm[0], nrm[1], nrm[2], 1, 0);
        const i2 = g.v(p2[0], p2[1], p2[2], nrm[0], nrm[1], nrm[2], 0.5, 1);
        g.tri(i0, i1, i2);
        g.tri(i0, i2, i1);
        t += w;
      }
    }
    const mesh = new THREE.Mesh(g.geometry(), furnMat('glass', 0xdde8e4, { key: 'rim', opacity: 0.18 }).mat);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(M);
    mesh.name = 'rimTeeth';
    this.group.add(mesh);
  }

  _spill(st, at, cause) {
    const sp = st.b.spill;
    if (!sp) return;
    if (sp === 'water') {
      // a broken cistern / pipe sprays for a few seconds
      this.audio.playAt('water', at, 1);
      this.effects.push({
        t: 0,
        dur: 4,
        fn: (dt, e) => {
          const k = 1 - e.t / 4;
          for (let i = 0; i < 4; i++) {
            this.fx.alpha.spawn({ x: at.x, y: Math.max(0.1, at.y - 0.1), z: at.z, vx: rnd(-1, 1) * k, vy: rnd(1, 3) * k, vz: rnd(-1, 1) * k, size: rnd(0.01, 0.025), life: rnd(0.4, 0.9), gravity: 9.8, drag: 0.4, r: 0.6, g: 0.68, b: 0.72, alpha: 0.45, soft: 0.2, kind: 0 });
          }
        },
      });
    } else if (sp === 'liquid' || sp === 'paint') {
      const c = sp === 'paint' && st.b.spillColor !== undefined ? new THREE.Color(st.b.spillColor) : new THREE.Color(0.5, 0.35, 0.2);
      for (let i = 0; i < 24; i++) {
        this.fx.alpha.spawn({ x: at.x, y: at.y, z: at.z, vx: rnd(-1.5, 1.5), vy: rnd(0, 2), vz: rnd(-1.5, 1.5), size: rnd(0.008, 0.02), life: rnd(0.4, 1), gravity: 9.8, drag: 0.3, r: c.r, g: c.g, b: c.b, alpha: 0.85, soft: 0.1 });
      }
    } else if (sp === 'soil') {
      this._flecks(at, _v3.set(0, 1, 0), 30, [0.22, 0.16, 0.12], 0.012);
      this._dust(at, 8, [0.35, 0.28, 0.22]);
    } else if (sp === 'paper') {
      this._flecks(at, _v3.set(0, 1, 0), 20, [0.92, 0.9, 0.85], 0.015);
    } else if (sp === 'stuffing' || sp === 'feathers') {
      this._puff(at, _v3.set(0, 1, 0), 30, sp === 'feathers');
    }
    void cause;
  }

  // ---- particles ------------------------------------------------------------------------------------
  _puff(p, n, count, feathers) {
    const A = this.fx.alpha;
    for (let i = 0; i < count; i++) {
      const s = rnd(0.3, feathers ? 2.2 : 1.6);
      A.spawn({
        x: p.x + n.x * 0.01, y: p.y + n.y * 0.01, z: p.z + n.z * 0.01,
        vx: n.x * s + rnd(-0.5, 0.5), vy: n.y * s + rnd(0, 0.7), vz: n.z * s + rnd(-0.5, 0.5),
        size: feathers ? rnd(0.012, 0.025) : rnd(0.012, 0.035), grow: feathers ? 0 : rnd(0.02, 0.06), life: rnd(1.5, feathers ? 5 : 3),
        drag: feathers ? 2.4 : 3.2, gravity: feathers ? 0.35 : 0.6, rotVel: rnd(-3, 3),
        r: 0.92, g: 0.9, b: 0.86, alpha: feathers ? 0.95 : 0.85, soft: feathers ? 0.15 : 0.55,
      });
    }
    // fibres of the cover
    for (let i = 0; i < Math.ceil(count / 2); i++) {
      const s = rnd(0.5, 2.5);
      A.spawn({ x: p.x, y: p.y, z: p.z, vx: n.x * s + rnd(-1, 1), vy: n.y * s + rnd(0, 1), vz: n.z * s + rnd(-1, 1), size: 0.004, life: rnd(0.6, 1.4), gravity: 3, drag: 2, stretch: 0.02, r: 0.4, g: 0.38, b: 0.35, alpha: 1, soft: 0 });
    }
  }
  _glitter(p, dir, count) {
    const A = this.fx.alpha, B = this.fx.add;
    for (let i = 0; i < count; i++) {
      const s = rnd(0.5, 3.5);
      A.spawn({ x: p.x, y: p.y, z: p.z, vx: dir.x * s + rnd(-1.2, 1.2), vy: dir.y * s + rnd(-0.5, 1.5), vz: dir.z * s + rnd(-1.2, 1.2), size: rnd(0.003, 0.009), life: rnd(0.5, 1.2), gravity: 9.8, drag: 0.4, r: 0.85, g: 0.92, b: 0.95, alpha: 0.9, soft: 0, kind: 2 });
      if (i % 3 === 0) B.spawn({ x: p.x, y: p.y, z: p.z, vx: dir.x * s + rnd(-1, 1), vy: dir.y * s + rnd(-0.5, 1.5), vz: dir.z * s + rnd(-1, 1), size: rnd(0.003, 0.006), life: rnd(0.2, 0.6), gravity: 9.8, r: 1.4, g: 1.5, b: 1.6, alpha: 0.8, soft: 0.2 });
    }
    A.spawn({ x: p.x, y: p.y, z: p.z, vx: 0, vy: 0.1, vz: 0, size: 0.06, grow: 0.3, life: 0.6, drag: 2, r: 0.85, g: 0.88, b: 0.9, alpha: 0.15, soft: 1 });
  }
  _sparks(p, n, count) {
    const B = this.fx.add;
    for (let i = 0; i < count; i++) {
      const s = rnd(1.5, 6);
      B.spawn({ x: p.x, y: p.y, z: p.z, vx: n.x * s + rnd(-2, 2), vy: n.y * s + rnd(-1, 2.5), vz: n.z * s + rnd(-2, 2), size: rnd(0.003, 0.008), life: rnd(0.15, 0.6), gravity: 9.8, drag: 0.5, stretch: 0.03, r: 3.2, g: 2.6, b: 1.6, alpha: 1, soft: 0.2 });
    }
    B.spawn({ x: p.x, y: p.y, z: p.z, size: 0.08, life: 0.05, r: 2.2, g: 2.4, b: 3.0, alpha: 0.8, soft: 1 });
  }
  _flecks(p, n, count, c, size) {
    const A = this.fx.alpha;
    for (let i = 0; i < count; i++) {
      const s = rnd(0.5, 2.5);
      A.spawn({ x: p.x, y: p.y, z: p.z, vx: n.x * s + rnd(-1, 1), vy: n.y * s + rnd(0, 1.5), vz: n.z * s + rnd(-1, 1), size: size * rnd(0.5, 1.2), life: rnd(0.8, 2), gravity: c[0] > 0.8 ? 1.2 : 9.8, drag: c[0] > 0.8 ? 2 : 0.5, rotVel: rnd(-6, 6), r: c[0], g: c[1], b: c[2], alpha: 1, soft: 0, kind: 2 });
    }
  }
  _dust(p, count, c) {
    const A = this.fx.alpha;
    for (let i = 0; i < count; i++) {
      const s = rnd(0.2, 1.2);
      A.spawn({ x: p.x + rnd(-0.1, 0.1), y: p.y + rnd(-0.1, 0.1), z: p.z + rnd(-0.1, 0.1), vx: rnd(-1, 1) * s, vy: rnd(0, 0.6), vz: rnd(-1, 1) * s, size: rnd(0.08, 0.18), grow: rnd(0.2, 0.5), life: rnd(1.2, 2.5), drag: 2.5, gravity: -0.05, r: c[0], g: c[1], b: c[2], alpha: 0.25, soft: 1, rotVel: rnd(-1, 1) });
    }
  }
  _splinters(p, dir, count, color) {
    const c = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      const s = rnd(1, 4);
      const vel = new V3(dir.x * s + rnd(-1.5, 1.5), dir.y * s + rnd(0, 2.5), dir.z * s + rnd(-1.5, 1.5));
      const len = rnd(0.04, 0.16);
      this.pools.wood.spawn(p.clone().add(new V3(rnd(-0.03, 0.03), rnd(-0.03, 0.03), rnd(-0.03, 0.03))), _q.setFromEuler(new THREE.Euler(rnd(0, TAU), rnd(0, TAU), rnd(0, TAU))), len, rnd(0.005, 0.015), rnd(0.008, 0.025), vel, new V3(rnd(-20, 20), rnd(-20, 20), rnd(-20, 20)), i % 2 ? c : c.clone().lerp(new THREE.Color(0xf0dcb8), 0.6));
      this.stats.shards++;
    }
  }
  _smokeFrom(prop, dur) {
    this.effects.push({
      t: 0,
      dur,
      acc: 0,
      fn: (dt, e) => {
        if (prop.removed) return;
        e.acc += dt;
        if (e.acc < 0.08) return;
        e.acc = 0;
        prop.mesh.updateMatrixWorld();
        const bb = prop.mesh.geometry.boundingBox;
        const p = _v.set((bb.min.x + bb.max.x) / 2, bb.max.y * 0.8, bb.min.z).applyMatrix4(prop.mesh.matrixWorld);
        this.fx.alpha.spawn({ x: p.x, y: p.y, z: p.z, vx: rnd(-0.05, 0.05), vy: rnd(0.2, 0.4), vz: rnd(-0.05, 0.05), size: rnd(0.04, 0.08), grow: 0.25, life: rnd(1.5, 2.5), drag: 0.8, gravity: -0.12, r: 0.3, g: 0.3, b: 0.3, alpha: 0.2 * (1 - e.t / dur), soft: 1, fadeIn: 0.2 });
        if (Math.random() < 0.04) {
          this._sparks(p, _v3.set(0, 0, 1), 6);
          this.audio.playAt('spark', p, 0.4);
        }
      },
    });
  }
  _clink(kind, pos, vol) {
    const now = this.time;
    if (now - (this._lastClink || 0) < 0.04) return;
    this._lastClink = now;
    const s = kind === 'glass' ? 'glassTinkle' : kind === 'ceramic' ? 'hitCeramic' : kind === 'metal' ? 'hitMetal' : 'clatter';
    this.audio.playAt(s, pos, vol * 0.35);
  }
  _mainColor(prop, st) {
    const ms = st.b.baseMats || (Array.isArray(prop.mesh.material) ? prop.mesh.material : [prop.mesh.material]);
    // the material with the most triangles
    const geo = prop.mesh.geometry;
    let best = 0, bi = 0;
    for (const g of geo.groups) if (g.count > best) { best = g.count; bi = g.materialIndex; }
    const m = ms[bi] || ms[0];
    if (m && m.color) {
      if (st.mat === 'wood' && m.userData && m.userData.furnType === 'paint') return m.color.clone();
      return m.color.clone();
    }
    return new THREE.Color(st.M.color);
  }
  _woodColor(st) {
    const ms = st.b.baseMats || [];
    const w = ms.find((m) => m.userData && m.userData.furnType === 'veneer');
    return w ? w.color.clone() : new THREE.Color(0xc8a070);
  }

  // ---- impact effects for the finer surface types (the generic effects know wood / metal / sand) -----
  _wrapFx() {
    const fx = this.fx;
    if (!fx || fx._destructWrapped) return;
    fx._destructWrapped = true;
    const orig = fx.propImpact.bind(fx);
    const self = this;
    fx.propImpact = function (p, n, dir, material, exit) {
      switch (material) {
        case 'glass': return self._glitter(p, exit ? dir : n, exit ? 10 : 7);
        case 'fabric': return self._puff(p, exit ? dir : n, 4, false);
        case 'ceramic': self._flecks(p, n, 6, [0.92, 0.91, 0.88], 0.008); return self._dust(p, 2, [0.8, 0.78, 0.75]);
        case 'plastic': return self._flecks(p, n, 5, [0.35, 0.35, 0.35], 0.007);
        case 'cardboard': self._flecks(p, n, 5, [0.6, 0.47, 0.3], 0.009); return self._dust(p, 1, [0.55, 0.45, 0.35]);
        case 'plaster': self._flecks(p, n, 8, [0.9, 0.89, 0.86], 0.01); return self._dust(p, 5, [0.85, 0.84, 0.8]);
        case 'leaf': return self._flecks(p, n, 6, [0.2, 0.35, 0.12], 0.01);
        default: return orig(p, n, dir, material, exit);
      }
    };
  }

  // Rolling resistance: Rapier has none, so a bottle, tin or gas bottle on its side (or a lamp
  // rocking on its shade) rolls or rocks for ever. Slow props that have been awake a while are
  // damped harder and put to sleep once they are nearly still.
  _restHelper(dt) {
    const aw = this._awake || (this._awake = new WeakMap());
    for (const p of this.props._dynamic) {
      const b = p.body;
      if (!b || p.removed || b.isSleeping()) {
        if (p.body) aw.delete(p);
        continue;
      }
      const t = (aw.get(p) || 0) + dt;
      aw.set(p, t);
      if (t < 1.5) continue;
      const v = b.linvel(), w = b.angvel();
      const sv = Math.hypot(v.x, v.y, v.z), sw = Math.hypot(w.x, w.y, w.z);
      if (sv > 0.6 || sw > 4) continue;
      const k = Math.max(0, 1 - dt * (t > 4 ? 6 : 2.5));
      // vertical motion is left alone (the solver may be lifting it out of something)
      b.setLinvel({ x: v.x * k, y: v.y, z: v.z * k }, true);
      b.setAngvel({ x: w.x * k, y: w.y * k, z: w.z * k }, true);
      if ((sv < 0.03 && sw < 0.15) || (t > 12 && sv < 0.15)) {
        b.sleep();
        aw.delete(p);
        p._synced = false;
      }
    }
  }

  // ---- frame -------------------------------------------------------------------------------------
  update(dt) {
    this.time += dt;
    this._restHelper(dt);
    this._processKnocks();
    this._updateVents(dt);
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const e = this.effects[i];
      e.t += dt;
      e.fn(dt, e);
      if (e.t >= e.dur) this.effects.splice(i, 1);
    }
    for (const k in this.pools) this.pools[k].update(dt);
    this._updateChunks(dt);
    this._updateLights(dt);
    // velocities before the next frame's steps (impact speeds for the knock cap)
    this._vprev.clear();
    for (const p of this.props._dynamic) if (p.body && !p.body.isSleeping()) {
      const v = p.body.linvel();
      this._vprev.set(p.body.handle, { x: v.x, y: v.y, z: v.z });
    }
    for (const c of this.chunks) if (c.body && !c.body.isSleeping()) {
      const v = c.body.linvel();
      this._vprev.set(c.body.handle, { x: v.x, y: v.y, z: v.z });
    }
    if (this._blastT > 0) {
      this._blastT -= dt;
      this._blastLight.intensity = Math.max(0, this._blastLight.intensity * Math.exp(-dt * 12));
      if (this._blastT <= 0) this._blastLight.intensity = 0;
    }
  }

  /** Forget everything (debris, chunks, lights, timers). Call with props.clear() on a level reset. */
  clear() {
    for (const k in this.pools) this.pools[k].clear();
    while (this.chunks.length) this._removeChunk(this.chunks[0]);
    for (const L of this.lights) {
      if (L.light.parent) L.light.parent.remove(L.light);
      if (L.light.dispose) L.light.dispose();
    }
    this.lights.length = 0;
    this.effects.length = 0;
    this.knocks.clear();
    this.state.clear();
    for (const c of this.group.children.slice()) {
      if (c.name === 'rimTeeth') {
        this.group.remove(c);
        c.geometry.dispose();
      }
    }
    this._blastLight.intensity = 0;
  }

  /** Counts for tests / the HUD. */
  info() {
    let shards = 0, bodies = 0;
    for (const k in this.pools) for (const s of this.pools[k].slots) if (s.live) { shards++; if (s.body) bodies++; }
    return { shards, shardBodies: bodies, chunks: this.chunks.length, lights: this.lights.filter((l) => !l.dead).length, ...this.stats };
  }
}

function vol(c) {
  if (c.s === 'box') return 8 * c.h[0] * c.h[1] * c.h[2];
  if (c.s === 'cyl') return 2 * c.hh * Math.PI * c.r * c.r;
  return 0.001;
}

// append geometry b (one group) to a (with groups) as material index mi
function mergeWithGroup(a, b, mi) {
  const names = ['position', 'normal', 'uv', 'color'];
  const out = new THREE.BufferGeometry();
  const na = a.getAttribute('position').count;
  const bIdx = b.index;
  const bCount = bIdx ? bIdx.count : b.getAttribute('position').count;
  for (const n of names) {
    const A = a.getAttribute(n), B = b.getAttribute(n);
    if (!A) continue;
    const k = A.itemSize;
    const arr = new Float32Array((na + bCount) * k);
    arr.set(A.array.subarray(0, na * k));
    for (let i = 0; i < bCount; i++) {
      const vi = bIdx ? bIdx.getX(i) : i;
      for (let q = 0; q < k; q++) arr[(na + i) * k + q] = B ? B.array[vi * k + q] : 1;
    }
    out.setAttribute(n, new THREE.BufferAttribute(arr, k));
  }
  for (const g of a.groups) out.addGroup(g.start, g.count, g.materialIndex);
  out.addGroup(na, bCount, mi);
  return out;
}
