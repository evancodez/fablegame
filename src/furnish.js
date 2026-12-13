// furnish(house, props, { seed, destruction }): fills every room of a house with furniture by room
// type and glazes every window. Re-exported by furniture.js.
//
// Rules it keeps (checked again at the end, see result.stats):
//   - things stand against walls (or in obvious free-standing spots: dining table, island, engine)
//   - nothing in the clear zone in front of / through any door (>= 1.1 m wide and deep, covers swing)
//   - every door of a room stays reachable from every other on a 0.25 m grid with lanes ~1 m wide
//     (narrower only where the empty room itself is narrower)
//   - nothing taller than the sill in front of a window
//   - footprints never overlap
import * as THREE from 'three';
import { mulberry32 } from './proptex.js';
import { FURNITURE, buildRug, buildWindowFrame, buildPane } from './furniture.js';
import { BUILDERS, makeMaterial } from './props.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const DEG = Math.PI / 180;
const CELL = 0.25;
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v = new THREE.Vector3(), _e = new THREE.Euler();

let RUGS = []; // visual rugs from the last furnish (not props)

export function furnish(house, props, { seed = 1, destruction = null, maxLights = 5 } = {}) {
  const t0 = performance.now();
  for (const r of RUGS) {
    if (r.parent) r.parent.remove(r);
    r.geometry.dispose();
  }
  RUGS = [];
  const out = { items: [], lamps: [], panes: [], frames: [], rugs: RUGS, stats: null };
  const F = new Furnisher(house, props, mulberry32((Math.imul(seed | 0, 0x9e3779b1) ^ 0x2545f491) >>> 0), destruction, out, maxLights);
  const roomMs = {};
  for (const room of house.rooms) {
    const tr = performance.now();
    try {
      F.room(room);
      roomMs[room.id] = Math.round(performance.now() - tr);
    } catch (e) {
      console.error('furnish: room ' + room.id + ' (' + room.type + ') failed', e);
    }
  }
  let tt = performance.now();
  F.glaze();
  const glazeMs = performance.now() - tt;
  tt = performance.now();
  props.settle();
  const settleMs = performance.now() - tt;
  tt = performance.now();
  out.stats = F.verify();
  out.stats.phaseMs = { glaze: Math.round(glazeMs), settle: Math.round(settleMs), verify: Math.round(performance.now() - tt) };
  out.stats.ms = Math.round(performance.now() - t0);
  out.stats.roomMs = roomMs;
  out.stats.props = out.items.length + out.panes.length + out.frames.length;
  return out;
}

// ---- 2D oriented boxes ------------------------------------------------------------------------
// { cx, cz, hx, hz, yaw }: local X = (cos yaw, -sin yaw), local Z = (sin yaw, cos yaw) in (x, z)
function obbAxes(o) {
  const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
  return [[c, -s], [s, c]];
}
function obbOverlap(a, b, margin = 0) {
  const A = obbAxes(a), B = obbAxes(b);
  const dx = b.cx - a.cx, dz = b.cz - a.cz;
  for (const ax of [A[0], A[1], B[0], B[1]]) {
    const ra = (a.hx + margin) * Math.abs(A[0][0] * ax[0] + A[0][1] * ax[1]) + (a.hz + margin) * Math.abs(A[1][0] * ax[0] + A[1][1] * ax[1]);
    const rb = b.hx * Math.abs(B[0][0] * ax[0] + B[0][1] * ax[1]) + b.hz * Math.abs(B[1][0] * ax[0] + B[1][1] * ax[1]);
    if (Math.abs(dx * ax[0] + dz * ax[1]) >= ra + rb) return false;
  }
  return true;
}
function obbDist(o, x, z) {
  const A = obbAxes(o);
  const dx = x - o.cx, dz = z - o.cz;
  const lx = Math.abs(dx * A[0][0] + dz * A[0][1]) - o.hx, lz = Math.abs(dx * A[1][0] + dz * A[1][1]) - o.hz;
  return Math.hypot(Math.max(lx, 0), Math.max(lz, 0)) + Math.min(Math.max(lx, lz), 0);
}
function obbCorners(o) {
  const A = obbAxes(o);
  const out = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) out.push([o.cx + A[0][0] * o.hx * sx + A[1][0] * o.hz * sz, o.cz + A[0][1] * o.hx * sx + A[1][1] * o.hz * sz]);
  return out;
}
const aabb = (x0, z0, x1, z1) => ({ cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, hx: Math.abs(x1 - x0) / 2, hz: Math.abs(z1 - z0) / 2, yaw: 0 });

// local extents of a blueprint's mesh, optionally tilted (quaternion applied before the yaw)
function extents(bp, tilt) {
  const bb = bp.mesh.geometry.boundingBox || (bp.mesh.geometry.computeBoundingBox(), bp.mesh.geometry.boundingBox);
  if (!tilt) return { minx: bb.min.x, maxx: bb.max.x, miny: bb.min.y, maxy: bb.max.y, minz: bb.min.z, maxz: bb.max.z };
  const r = { minx: Infinity, maxx: -Infinity, miny: Infinity, maxy: -Infinity, minz: Infinity, maxz: -Infinity };
  for (const x of [bb.min.x, bb.max.x]) for (const y of [bb.min.y, bb.max.y]) for (const z of [bb.min.z, bb.max.z]) {
    _v.set(x, y, z).applyQuaternion(tilt);
    r.minx = Math.min(r.minx, _v.x);
    r.maxx = Math.max(r.maxx, _v.x);
    r.miny = Math.min(r.miny, _v.y);
    r.maxy = Math.max(r.maxy, _v.y);
    r.minz = Math.min(r.minz, _v.z);
    r.maxz = Math.max(r.maxz, _v.z);
  }
  return r;
}

const WALLS = ['x0', 'x1', 'z0', 'z1'];

class Furnisher {
  constructor(house, props, rng, destruction, out, maxLights) {
    this.house = house;
    this.props = props;
    this.rng = rng;
    this.destruction = destruction;
    this.out = out;
    this.maxLights = maxLights;
    this.lights = 0;
    this.ctxs = [];
  }
  r(a = 0, b = 1) {
    return a + (b - a) * this.rng();
  }
  chance(p) {
    return this.rng() < p;
  }
  pick(arr) {
    return arr[Math.min(arr.length - 1, Math.floor(this.rng() * arr.length))];
  }
  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
  bp(kind, opts = {}) {
    const f = FURNITURE[kind] || BUILDERS[kind];
    if (!f) throw new Error('furnish: unknown kind ' + kind);
    const sub = mulberry32((this.rng() * 0x7fffffff) | 0);
    const bp = f(sub, opts);
    if (!bp.mesh && bp.parts) {
      // the yard props (crates, drums) come as parts: merge them here so they can be measured
      const geos = [], mats = [];
      for (const part of bp.parts) {
        if (part.geometry) {
          geos.push(part.geometry);
          mats.push(part.material || makeMaterial(part.mat, { tint: part.tint, grime: part.grime, rng: sub }));
          continue;
        }
        if (!part.gb.count) continue;
        geos.push(part.gb.geometry());
        mats.push(makeMaterial(part.mat, { tint: part.tint, grime: part.grime, rng: sub }));
      }
      const g = geos.length === 1 ? geos[0] : mergeGeometries(geos, true);
      g.computeBoundingBox();
      bp.mesh = new THREE.Mesh(g, mats.length === 1 ? mats[0] : mats);
      delete bp.parts;
    }
    return bp;
  }
  disposeBp(bp) {
    bp.mesh.geometry.dispose();
  }

  // ---- room context ------------------------------------------------------------------------------
  ctx(room) {
    const c = { room, x0: room.x0, z0: room.z0, x1: room.x1, z1: room.z1, foot: [], doorZones: [], winZones: [], starts: [], hung: [], walls: {} };
    const W = c.walls;
    W.x0 = { side: 'x0', n: [1, 0], face: room.x0, lo: room.z0, hi: room.z1, doors: [], wins: [] };
    W.x1 = { side: 'x1', n: [-1, 0], face: room.x1, lo: room.z0, hi: room.z1, doors: [], wins: [] };
    W.z0 = { side: 'z0', n: [0, 1], face: room.z0, lo: room.x0, hi: room.x1, doors: [], wins: [] };
    W.z1 = { side: 'z1', n: [0, -1], face: room.z1, lo: room.x0, hi: room.x1, doors: [], wins: [] };
    for (const w of Object.values(W)) w.len = w.hi - w.lo;
    // doors
    for (const d of this.house.doors) {
      if (!(d.roomA === room.id || d.roomB === room.id || (room.doors && room.doors.includes(d.id)))) continue;
      const wall = this.wallOf(c, d.x, d.z, Math.abs(d.nx) > Math.abs(d.nz) ? 'x' : 'z');
      if (!wall) continue;
      const u = wall.side[0] === 'x' ? d.z : d.x;
      const zw = Math.max(1.1, d.width + 0.3), depth = d.kind === 'garage' ? Math.max(1.6, d.width * 0.5) : Math.max(1.1, d.width + 0.15);
      wall.doors.push([u - zw / 2, u + zw / 2, d]);
      c.doorZones.push(this.zone(wall, u - zw / 2, u + zw / 2, -0.3, depth));
      c.starts.push({ d, wall, u });
    }
    // windows
    for (const w of this.house.windows || []) {
      if (w.room !== room.id) continue;
      const wall = this.wallOf(c, w.x, w.z, Math.abs(w.nx) > Math.abs(w.nz) ? 'x' : 'z');
      if (!wall) continue;
      const u = wall.side[0] === 'x' ? w.z : w.x;
      wall.wins.push([u - w.width / 2 - 0.06, u + w.width / 2 + 0.06, w]);
      c.winZones.push({ o: this.zone(wall, u - w.width / 2 - 0.06, u + w.width / 2 + 0.06, 0, 0.75), limit: w.sill - 0.02 });
    }
    // lane width: 1 m, unless the empty room is narrower than that between its doors
    c.clear = 0.5;
    for (const cl of [0.5, 0.45, 0.4, 0.36, 0.3, 0.25]) {
      c.clear = cl;
      if (this.reach(c, null, cl)) break;
    }
    return c;
  }
  wallOf(c, x, z, axis) {
    let best = null, bd = 0.6;
    for (const s of WALLS) {
      const w = c.walls[s];
      if (s[0] !== axis) continue;
      const along = s[0] === 'x' ? z : x, across = s[0] === 'x' ? x : z;
      const d = Math.abs(across - w.face);
      if (d < bd && along > w.lo - 0.3 && along < w.hi + 0.3) {
        bd = d;
        best = w;
      }
    }
    return best;
  }
  // rectangle on the room side of a wall: along [a, b], depth [d0, d1] from the face
  zone(wall, a, b, d0, d1) {
    const [nx, nz] = wall.n;
    if (wall.side[0] === 'x') {
      const xa = wall.face + nx * d0, xb = wall.face + nx * d1;
      return aabb(Math.min(xa, xb), a, Math.max(xa, xb), b);
    }
    const za = wall.face + nz * d0, zb = wall.face + nz * d1;
    return aabb(a, Math.min(za, zb), b, Math.max(za, zb));
  }
  point(wall, u, d) {
    return wall.side[0] === 'x' ? [wall.face + wall.n[0] * d, u] : [u, wall.face + wall.n[1] * d];
  }

  // ---- connectivity --------------------------------------------------------------------------------
  // all doors of the room reachable from each other (cells of 0.25 m, at least `clear` from anything)
  reach(c, extra, clear, list = null) {
    if (c.starts.length < 2) return true;
    const nx = Math.max(1, Math.round((c.x1 - c.x0) / CELL)), nz = Math.max(1, Math.round((c.z1 - c.z0) / CELL));
    const sx = (c.x1 - c.x0) / nx, sz = (c.z1 - c.z0) / nz;
    const obs = (list || c.foot.filter((f) => f.nav).map((f) => f.o)).concat(extra ? [extra] : []);
    const free = new Uint8Array(nx * nz);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const x = c.x0 + (i + 0.5) * sx, z = c.z0 + (j + 0.5) * sz;
        let ok = true;
        // walls (no wall where a door is)
        const dw = [[x - c.x0, 'x0', z], [c.x1 - x, 'x1', z], [z - c.z0, 'z0', x], [c.z1 - z, 'z1', x]];
        for (const [d, s, u] of dw) {
          if (d >= clear) continue;
          if (!c.walls[s].doors.some(([a, b, door]) => u > a + 0.15 && u < b - 0.15 && Math.abs(u - (a + b) / 2) < door.width / 2)) {
            ok = false;
            break;
          }
        }
        if (ok) for (const o of obs) if (obbDist(o, x, z) < clear) { ok = false; break; }
        free[j * nx + i] = ok ? 1 : 0;
      }
    }
    const cellOf = (x, z) => {
      let best = -1, bd = 0.45;
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
        if (!free[j * nx + i]) continue;
        const d = Math.hypot(c.x0 + (i + 0.5) * sx - x, c.z0 + (j + 0.5) * sz - z);
        if (d < bd) {
          bd = d;
          best = j * nx + i;
        }
      }
      return best;
    };
    const seeds = c.starts.map((s) => {
      const p = this.point(s.wall, s.u, clear + 0.1);
      return cellOf(p[0], p[1]);
    });
    if (seeds.some((s) => s < 0)) return false;
    const seen = new Uint8Array(nx * nz);
    const q = [seeds[0]];
    seen[seeds[0]] = 1;
    while (q.length) {
      const k = q.pop();
      const i = k % nx, j = (k / nx) | 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const a = i + di, b = j + dj;
        if (a < 0 || b < 0 || a >= nx || b >= nz) continue;
        const kk = b * nx + a;
        if (seen[kk] || !free[kk]) continue;
        seen[kk] = 1;
        q.push(kk);
      }
    }
    return seeds.every((s) => seen[s]);
  }

  // ---- placing -------------------------------------------------------------------------------------
  /**
   * Where a blueprint would stand with its origin at (x, z), yaw (radians), optional tilt.
   * Returns { o: footprint OBB, y: origin height, ext, yaw, tilt, x, z, h }.
   */
  pose(bp, x, z, yaw, tilt = null, y = null) {
    const e = extents(bp, tilt);
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const mx = (e.minx + e.maxx) / 2, mz = (e.minz + e.maxz) / 2;
    const o = { cx: x + c * mx + s * mz, cz: z - s * mx + c * mz, hx: (e.maxx - e.minx) / 2, hz: (e.maxz - e.minz) / 2, yaw };
    const oy = y ?? (tilt ? -e.miny + 0.002 : 0);
    return { o, y: oy, ext: e, yaw, tilt, x, z, h: oy + e.maxy, bottom: oy + e.miny };
  }
  // pose with the back of the item against a wall, its middle at u along the wall
  wallPose(bp, wall, u, gap = 0.015, tilt = null, y = null) {
    const yaw = Math.atan2(wall.n[0], wall.n[1]);
    const e = extents(bp, tilt);
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const X = [c, -s];
    const mx = (e.minx + e.maxx) / 2;
    const p = this.point(wall, u, gap - e.minz);
    return this.pose(bp, p[0] - X[0] * mx, p[1] - X[1] * mx, yaw, tilt, y);
  }
  ok(c, P, { margin = 0.03, nav = true, ignoreWin = false, inside = 0.004 } = {}) {
    // inside the room
    for (const [x, z] of obbCorners(P.o)) if (x < c.x0 - inside || x > c.x1 + inside || z < c.z0 - inside || z > c.z1 + inside) return false;
    const low = P.bottom > 1.2; // hung high (wall units): only other high things matter
    for (const f of c.foot) {
      if (low && f.top < P.bottom - 0.02) continue;
      if (!low && f.bottom > P.h + 0.02) continue;
      if (obbOverlap(P.o, f.o, margin)) return false;
    }
    if (P.bottom < 2.15) for (const z of c.doorZones) if (obbOverlap(P.o, z, 0)) return false;
    if (!ignoreWin) for (const w of c.winZones) if (P.h > w.limit && P.bottom < w.limit + 1.6 && obbOverlap(P.o, w.o, 0)) return false;
    if (nav && !low && !this.reach(c, P.o, c.clear)) return false;
    return true;
  }
  commit(c, kind, bp, P, { nav = true, top = false, ignoreWin = false } = {}) {
    let place;
    if (P.tilt) {
      _q.setFromAxisAngle(_v.set(0, 1, 0), P.yaw).multiply(P.tilt);
      place = { quat: _q.clone(), pos: new THREE.Vector3(P.x, P.y, P.z) };
    } else place = { x: P.x, z: P.z, yaw: P.yaw / DEG, y: P.y };
    // small things cast no sun shadow (a draw call each, hardly visible)
    if (Math.max(P.ext.maxx - P.ext.minx, P.ext.maxy - P.ext.miny, P.ext.maxz - P.ext.minz) < 0.4) bp.castShadow = false;
    const prop = this.props.add(bp, place);
    // small things fall off shelves and tables: keep them from tunnelling through thin boards
    if (prop.dynamic && (bp.mass < 6 || Math.min(P.ext.maxx - P.ext.minx, P.ext.maxy - P.ext.miny, P.ext.maxz - P.ext.minz) < 0.12)) prop.body.enableCcd(true);
    if (!top) c.foot.push({ o: P.o, nav: nav && P.bottom < 1.2, bottom: P.bottom, top: P.h, prop, kind, iw: ignoreWin });
    this.out.items.push({ prop, kind, room: c.room.id });
    // lamps get a light while the budget lasts
    const L = bp.data && bp.data.furn && bp.data.furn.light;
    if (L && !c.room.outdoor) {
      let light = null;
      if (this.lights < this.maxLights) {
        this.lights++;
        // gentle falloff and little power: a lamp stands a hand's width from a wall, and inverse-square
        // light strong enough to reach the room burns that wall white (decay must stay clear of the
        // 1.2001..1.2016 codes the house's own lamps carry)
        light = new THREE.PointLight(0xffc98a, kind === 'floorLamp' ? 1.7 : 1.1, 7, 1.3);
        light.castShadow = false;
        const local = new THREE.Vector3(L[0], L[1], L[2]);
        if (this.destruction) this.destruction.attachLight(prop, light, local);
        else {
          light.position.copy(local);
          prop.mesh.add(light);
        }
      }
      this.out.lamps.push({ prop, light, room: c.room.id });
    }
    return prop;
  }
  // try a list of poses (functions of a fresh blueprint), commit the first that fits
  tryPoses(c, kind, opts, poses, checks = {}) {
    const bp = this.bp(kind, opts);
    for (const f of poses) {
      const P = f(bp);
      if (P && this.ok(c, P, checks)) return { prop: this.commit(c, kind, bp, P, checks), P, bp };
    }
    this.disposeBp(bp);
    return null;
  }
  // candidates along the walls: corners first, then random spots
  wallSpots(c, bp, { walls = null, prefer = 'any', n = 10, gap = 0.015, tilt = null } = {}) {
    const ws = (walls || this.shuffle(WALLS.slice())).map((s) => (typeof s === 'string' ? c.walls[s] : s));
    const e = extents(bp, tilt);
    const half = (e.maxx - e.minx) / 2;
    const out = [];
    for (const w of ws) {
      const lo = w.lo + half + 0.01, hi = w.hi - half - 0.01;
      if (hi < lo) continue;
      const us = [];
      if (prefer === 'corner' || prefer === 'any') us.push(lo, hi);
      if (prefer === 'center') us.push((lo + hi) / 2, (lo + hi) / 2 + this.r(-0.3, 0.3));
      for (let i = 0; i < n; i++) us.push(this.r(lo, hi));
      // next to the doors' clear zones (furniture often stands beside a door)
      for (const [a, b] of w.doors) us.push(a - half - 0.02, b + half + 0.02);
      for (const u of us) if (u >= lo - 1e-6 && u <= hi + 1e-6) out.push((bpp) => this.wallPose(bpp, w, u, gap, tilt));
    }
    return out;
  }
  wallItem(c, kind, opts = {}, place = {}) {
    const bp0 = this.bp(kind, opts.build || {});
    const spots = this.wallSpots(c, bp0, place);
    for (const f of spots) {
      const P = f(bp0);
      if (P && this.ok(c, P, place.checks || {})) return { prop: this.commit(c, kind, bp0, P, place.checks || {}), P, bp: bp0 };
    }
    this.disposeBp(bp0);
    return null;
  }
  // pose relative to another placed item: local offset (dx along its X, dz along its front), yaw offset
  rel(ref, dx, dz, dyaw = 0) {
    const c = Math.cos(ref.yaw), s = Math.sin(ref.yaw);
    return { x: ref.x + c * dx + s * dz, z: ref.z - s * dx + c * dz, yaw: ref.yaw + dyaw };
  }
  // small things on a surface of a placed item (not counted as footprints)
  onTop(c, parent, kinds, { n = 2, y = null, surf = null, spread = 1 } = {}) {
    const f = parent.bp.data.furn;
    const top = y ?? f.top;
    const S = surf || f.surf || [parent.P.ext.maxx - 0.05, (parent.P.ext.maxz - parent.P.ext.minz) / 2 - 0.05];
    const cz0 = surf ? 0 : (parent.P.ext.minz + parent.P.ext.maxz) / 2;
    const placed = [];
    for (let i = 0; i < n; i++) {
      const kind = Array.isArray(kinds) ? this.pick(kinds) : kinds;
      const bp = this.bp(kind);
      const e = extents(bp);
      let done = false;
      for (let t = 0; t < 8 && !done; t++) {
        const lx = this.r(-1, 1) * Math.max(0, S[0] * spread - (e.maxx - e.minx) / 2);
        const lz = cz0 + this.r(-1, 1) * Math.max(0, S[1] - (e.maxz - e.minz) / 2);
        const q = this.rel(parent.P, lx, lz, (this.r(-1, 1) * 25) * DEG);
        const P = this.pose(bp, q.x, q.z, q.yaw, null, parent.P.y + top + 0.002);
        if (placed.some((o) => obbOverlap(o, P.o, 0.015))) continue;
        placed.push(P.o);
        this.commit(c, kind, bp, P, { top: true });
        done = true;
      }
      if (!done) this.disposeBp(bp);
    }
  }
  // hang on a wall at middle height cy
  hang(c, kind, cy, opts = {}, { walls = null, avoidFurniture = true } = {}) {
    const bp = this.bp(kind, opts);
    const e = extents(bp);
    const h = e.maxy - e.miny, half = (e.maxx - e.minx) / 2;
    const ws = walls || this.shuffle(WALLS.slice());
    for (const s of ws) {
      const w = typeof s === 'string' ? c.walls[s] : s;
      for (let t = 0; t < 8; t++) {
        const u = this.r(w.lo + half + 0.2, w.hi - half - 0.2);
        if (!(u === u) || w.hi - w.lo < 2 * half + 0.4) break;
        const a = u - half - 0.15, b = u + half + 0.15;
        if (w.doors.some(([da, db]) => b > da + 0.1 && a < db - 0.1)) continue;
        if (w.wins.some(([wa, wb]) => b > wa && a < wb)) continue;
        const y0 = cy - h / 2;
        if (c.hung.some((g) => g.w === w && b > g.a && a < g.b && y0 < g.y1 + 0.1 && y0 + h > g.y0 - 0.1)) continue;
        const P = this.wallPose(bp, w, u, 0.004, null, y0 - e.miny);
        if (avoidFurniture && c.foot.some((f) => f.top > P.bottom - 0.04 && f.bottom < P.h && obbOverlap(P.o, f.o, 0.02))) continue;
        c.hung.push({ w, a, b, y0, y1: y0 + h });
        return { prop: this.commit(c, kind, bp, P, { nav: false, top: true }), P, bp };
      }
    }
    this.disposeBp(bp);
    return null;
  }
  rug(c, cx, cz, w, d, yaw) {
    const m = buildRug(mulberry32((this.rng() * 1e9) | 0), w, d);
    m.position.set(cx, 0.004, cz);
    m.rotation.y = yaw;
    m.receiveShadow = true;
    this.props.root.add(m);
    RUGS.push(m);
  }
  pictures(c, n, opts = {}) {
    for (let i = 0; i < n; i++) this.hang(c, opts.kind || (this.chance(0.18) ? 'mirror' : 'picture'), this.r(1.45, 1.65));
  }
  // free-standing near the middle of the room
  centre(c, kind, opts = {}, { tilt = null, yaw = null, spread = 0.6, checks = {} } = {}) {
    const W = c.x1 - c.x0, D = c.z1 - c.z0;
    const long = W >= D ? 0 : Math.PI / 2;
    const poses = [];
    for (let i = 0; i < 14; i++) {
      const x = (c.x0 + c.x1) / 2 + this.r(-1, 1) * W * 0.25 * spread * (i / 14 + 0.3);
      const z = (c.z0 + c.z1) / 2 + this.r(-1, 1) * D * 0.25 * spread * (i / 14 + 0.3);
      const yw = yaw ?? long + (this.chance(0.5) ? Math.PI : 0);
      poses.push((bp) => this.pose(bp, x, z, yw + this.r(-1, 1) * 3 * DEG, tilt));
    }
    return this.tryPoses(c, kind, opts, poses, checks);
  }

  // ---- rooms -----------------------------------------------------------------------------------------
  room(room) {
    if (room.outdoor && room.type !== 'yard') return;
    const c = this.ctx(room);
    this.ctxs.push(c);
    const fn = this['_' + room.type];
    if (fn) fn.call(this, c);
    else this._generic(c);
  }
  longWalls(c) {
    return WALLS.map((s) => c.walls[s]).sort((a, b) => this.freeSpan(b) - this.freeSpan(a));
  }
  freeSpan(w) {
    // longest stretch of the wall without a door zone
    const cuts = w.doors.map(([a, b]) => [a, b]).sort((p, q) => p[0] - q[0]);
    let best = 0, at = w.lo;
    for (const [a, b] of cuts) {
      best = Math.max(best, a - at);
      at = Math.max(at, b);
    }
    return Math.max(best, w.hi - at);
  }
  spans(w) {
    const cuts = w.doors.map(([a, b]) => [a, b]).sort((p, q) => p[0] - q[0]);
    const out = [];
    let at = w.lo;
    for (const [a, b] of cuts) {
      if (a - at > 0.3) out.push([at, a]);
      at = Math.max(at, b);
    }
    if (w.hi - at > 0.3) out.push([at, w.hi]);
    return out.sort((p, q) => q[1] - q[0] - (p[1] - p[0]));
  }
  opposite(w, c) {
    return c.walls[{ x0: 'x1', x1: 'x0', z0: 'z1', z1: 'z0' }[w.side]];
  }
  sides(w, c) {
    return w.side[0] === 'x' ? [c.walls.z0, c.walls.z1] : [c.walls.x0, c.walls.x1];
  }
  plants(c, n) {
    for (let i = 0; i < n; i++) this.wallItem(c, 'plant', { build: {} }, { prefer: 'corner', gap: 0.06 });
  }
  boxes(c, n) {
    for (let i = 0; i < n; i++) {
      const r = this.wallItem(c, 'cardboardBox', {}, { prefer: 'corner', gap: 0.03 });
      if (r && this.chance(0.5)) {
        // a smaller, lighter box squarely on top (a stable stack)
        const e = r.P.ext;
        const bp = this.bp('cardboardBox', { w: (e.maxx - e.minx) * this.r(0.6, 0.85), d: (e.maxz - e.minz) * this.r(0.6, 0.85), full: false });
        const q = this.rel(r.P, this.r(-0.02, 0.02), (e.minz + e.maxz) / 2 + this.r(-0.02, 0.02), this.r(-0.25, 0.25));
        this.commit(c, 'cardboardBox', bp, this.pose(bp, q.x, q.z, q.yaw, null, r.P.y + e.maxy + 0.002), { top: true });
      }
    }
  }

  _living(c) {
    const ws = this.longWalls(c);
    const small = Math.min(c.x1 - c.x0, c.z1 - c.z0) < 3.2;
    const sofa = this.wallItem(c, small ? 'loveseat' : 'sofa', {}, { walls: ws.slice(0, 2), prefer: 'center', gap: 0.04 });
    let tvWall = null;
    if (sofa) {
      const sw = ws.find((w) => Math.abs(Math.atan2(w.n[0], w.n[1]) - sofa.P.yaw) < 1e-3) || ws[0];
      // coffee table in front, rug under it
      const ct = this.tryPoses(c, 'coffeeTable', {}, [0.42, 0.5, 0.36].map((gap) => (bp) => {
        const e = extents(bp);
        const q = this.rel(sofa.P, 0, sofa.P.ext.maxz + gap + (e.maxz - e.minz) / 2);
        return this.pose(bp, q.x, q.z, sofa.P.yaw);
      }));
      if (ct) {
        this.onTop(c, ct, ['mug', 'vase', 'bowl', 'glass'], { n: 2 });
        if (this.chance(0.8)) this.rug(c, ct.P.o.cx, ct.P.o.cz, this.r(1.7, 2.3), this.r(1.2, 1.6), sofa.P.yaw);
      }
      // side table and lamp at one end
      const s = this.chance(0.5) ? 1 : -1;
      for (const side of [s, -s]) {
        const st = this.tryPoses(c, 'sideTable', {}, [(bp) => {
          const e = extents(bp);
          const q = this.rel(sofa.P, side * (sofa.P.ext.maxx + 0.06 + (e.maxx - e.minx) / 2), sofa.P.ext.minz + 0.04 + (e.maxz - e.minz) / 2);
          return this.pose(bp, q.x, q.z, sofa.P.yaw);
        }]);
        if (st) {
          this.onTop(c, st, 'tableLamp', { n: 1, spread: 0.1 });
          break;
        }
      }
      tvWall = this.opposite(sw, c);
    }
    const stand = this.wallItem(c, 'tvStand', {}, { walls: tvWall ? [tvWall] : null, prefer: 'center', gap: 0.03 }) || this.wallItem(c, 'tvStand', {}, { gap: 0.03 });
    if (stand) {
      const tv = this.bp('tv');
      const P = this.pose(tv, stand.P.x, stand.P.z, stand.P.yaw, null, stand.P.y + stand.bp.data.furn.top + 0.002);
      const back = this.rel(stand.P, 0, -0.06);
      const P2 = this.pose(tv, back.x, back.z, stand.P.yaw, null, P.y);
      this.commit(c, 'tv', tv, P2, { top: true });
    }
    const nArm = small ? 1 : this.pick([1, 2, 2]);
    for (let i = 0; i < nArm; i++) this.wallItem(c, 'armchair', {}, { prefer: 'corner', gap: 0.1 });
    this.wallItem(c, 'bookcase', {}, { gap: 0.02 });
    if (this.chance(0.5)) {
      const sb = this.wallItem(c, 'sideboard', {}, { gap: 0.02 });
      if (sb) this.onTop(c, sb, ['vase', 'tableLamp', 'bottle'], { n: 2 });
    }
    this.wallItem(c, 'floorLamp', {}, { prefer: 'corner', gap: 0.08 });
    this.plants(c, this.pick([1, 2]));
    this.pictures(c, this.pick([2, 3]));
  }

  mark(c) {
    return { foot: c.foot.length, items: this.out.items.length, lamps: this.out.lamps.length, hung: c.hung.length };
  }
  rollback(c, m) {
    for (const it of this.out.items.splice(m.items)) if (!it.prop.removed) this.props.remove(it.prop);
    c.foot.length = m.foot;
    c.hung.length = m.hung;
    for (const l of this.out.lamps.splice(m.lamps)) if (l.light) {
      this.lights--;
      if (l.light.parent) l.light.parent.remove(l.light);
      l.light.intensity = 0;
    }
  }

  _dining(c) {
    // a laid table: try a few spots until one seats at least four
    const over = this.chance(0.28);
    for (let attempt = 0; attempt < 5; attempt++) {
      const m = this.mark(c);
      const n = this._diningTable(c, over, 0.4 + attempt * 0.35);
      if (over || n >= 4 || attempt === 4) break;
      this.rollback(c, m);
    }
    this._diningRest(c, over);
  }
  _diningTable(c, over, spread = 0.4) {
    let seated = 0;
    const tilt = over ? new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2) : null;
    const t = this.centre(c, 'diningTable', {}, { tilt, spread: over ? 1.2 : spread });
    if (t && !over) {
      this.onTop(c, t, ['plate', 'plate', 'glass', 'wine', 'bowl', 'bottle', 'mug'], { n: this.pick([4, 5, 6]) });
      this.onTop(c, t, 'vase', { n: 1, spread: 0.1 });
      // chairs round it
      const e = t.P.ext;
      const W = e.maxx - e.minx, D = e.maxz - e.minz;
      const per = W > 1.7 ? 3 : 2;
      const spots = [];
      for (let i = 0; i < per; i++) {
        const dx = (i - (per - 1) / 2) * (W / per);
        spots.push([dx, D / 2 + 0.12, Math.PI], [dx, -D / 2 - 0.12, 0]);
      }
      spots.push([W / 2 + 0.12, 0, -Math.PI / 2], [-W / 2 - 0.12, 0, Math.PI / 2]);
      for (const [dx, dz, dy] of spots) {
        if (this.tryPoses(c, 'chair', {}, [(bp) => {
          const pull = this.chance(0.3) ? this.r(0.1, 0.3) : 0;
          const ee = extents(bp);
          const zoff = Math.sign(dz || dx) * (ee.maxz - ee.minz) / 2 * 0.55;
          const q = dz !== 0 ? this.rel(t.P, dx, dz + Math.sign(dz) * (zoff + pull)) : this.rel(t.P, dx + Math.sign(dx) * (zoff + pull), 0);
          return this.pose(bp, q.x, q.z, t.P.yaw + dy + this.r(-1, 1) * (pull ? 18 : 4) * DEG);
        }], { margin: 0.01 })) seated++;
      }
    } else {
      // knocked about: chairs scattered, some on their backs
      for (let i = 0; i < 4; i++) {
        const lie = this.chance(0.4) ? new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2) : null;
        this.centre(c, 'chair', {}, { tilt: lie, yaw: this.r(0, Math.PI * 2), spread: 1.6 });
      }
    }
    return t ? seated : -1;
  }
  _diningRest(c) {
    const sb = this.wallItem(c, 'sideboard', {}, { gap: 0.02 });
    if (sb) this.onTop(c, sb, ['vase', 'bowl', 'bottle', 'tableLamp'], { n: 2 });
    if (this.chance(0.5)) this.wallItem(c, 'bookcase', {}, { gap: 0.02 });
    this.plants(c, 1);
    this.pictures(c, 2);
  }

  _kitchen(c) {
    const ws = this.longWalls(c);
    let runs = 0;
    for (const w of ws.slice(0, 3)) {
      if (runs >= 2) break;
      const span = this.spans(w)[0];
      if (!span || span[1] - span[0] < 1.8) continue;
      if (this.kitchenWall(c, w, span, runs === 0)) runs++;
    }
    // fridge somewhere if the runs did not take it
    if (!c.foot.some((f) => f.kind === 'fridge')) this.wallItem(c, 'fridge', {}, { prefer: 'corner', gap: 0.03 });
    const W = c.x1 - c.x0, D = c.z1 - c.z0;
    if (Math.min(W, D) >= 3.6) {
      const isl = this.centre(c, 'island', { w: Math.min(2.0, Math.max(W, D) * 0.4) }, { spread: 0.2 });
      if (isl) {
        this.onTop(c, isl, ['bowl', 'bottle', 'vase', 'mug', 'plate'], { n: 3 });
        const e = isl.P.ext;
        for (let i = 0; i < 2; i++) {
          this.tryPoses(c, 'stool', {}, [(bp) => {
            const q = this.rel(isl.P, (i - 0.5) * 0.6, e.minz - 0.12);
            return this.pose(bp, q.x, q.z, isl.P.yaw);
          }], { margin: 0.0 });
        }
      }
    } else if (Math.min(W, D) >= 2.9) {
      // small table and two chairs
      const t = this.centre(c, 'gardenTable', {}, { spread: 0.3 });
      if (t) this.onTop(c, t, ['mug', 'plate', 'bowl'], { n: 2 });
    }
    this.wallItem(c, 'bin', {}, { prefer: 'corner', gap: 0.04 });
    if (this.chance(0.4)) this.wallItem(c, 'gasBottle', { build: { big: false } }, { prefer: 'corner', gap: 0.05 });
    if (this.chance(0.5)) this.hang(c, 'picture', 1.6);
  }
  // fridge + base units + cooker + base units along one stretch of wall, wall units over them
  kitchenWall(c, w, [a, b], first) {
    const L = b - a - 0.04;
    const fridge = first && this.chance(0.85);
    let mods = Math.floor((L - (fridge ? 0.62 : 0)) / 0.6);
    if (mods < 2) return false;
    mods = Math.min(mods, 7);
    const cooker = first && mods >= 3;
    const baseMods = mods - (cooker ? 1 : 0);
    const n1 = cooker ? Math.max(1, Math.floor(baseMods / 2)) : baseMods, n2 = baseMods - n1;
    // order along the wall, from the end that has the corner (or randomly)
    const seq = [];
    if (fridge) seq.push(['fridge', {}]);
    const win = w.wins[0];
    seq.push(['kitchenRun', { n: n1 }]);
    if (cooker) seq.push(['cooker', {}]);
    if (n2 > 0) seq.push(['kitchenRun', { n: n2 }]);
    if (this.chance(0.5)) seq.reverse();
    const total = seq.reduce((s, [k, o]) => s + (k === 'kitchenRun' ? o.n * 0.6 : 0.6) + 0.004, 0);
    let u = this.chance(0.5) || !w.doors.length ? a + 0.02 : b - 0.02 - total;
    if (u < a) u = a + 0.02;
    // sink under the window when there is one on this stretch
    const placed = [];
    for (const [kind, o] of seq) {
      const len = kind === 'kitchenRun' ? o.n * 0.6 : 0.6;
      const mid = u + len / 2;
      if (kind === 'kitchenRun') {
        if (win && (win[0] + win[1]) / 2 > u && (win[0] + win[1]) / 2 < u + len) {
          const m = Math.floor(((win[0] + win[1]) / 2 - u) / 0.6);
          // module indices run along the unit's local X, which may point against u
          const yaw = Math.atan2(w.n[0], w.n[1]);
          const flip = Math.cos(yaw) * (w.side[0] === 'z' ? 1 : 0) + -Math.sin(yaw) * (w.side[0] === 'x' ? 1 : 0) < 0;
          o.sinkAt = flip ? o.n - 1 - m : m;
        } else if (!this._sinkDone && o.n >= 2) o.sinkAt = Math.floor(this.rng() * o.n);
        if (o.sinkAt !== undefined) this._sinkDone = true;
      }
      const bp = this.bp(kind, o);
      const P = this.wallPose(bp, w, mid, 0.01);
      if (this.ok(c, P, { ignoreWin: kind !== 'fridge', margin: 0.0 })) {
        // (a worktop may run under a window; its tap may stand in front of the glass)
        this.commit(c, kind, bp, P, { ignoreWin: kind !== 'fridge' });
        placed.push({ kind, bp, P, u, len });
      } else this.disposeBp(bp);
      u += len + 0.004;
    }
    this._sinkDone = false;
    if (!placed.length) return false;
    // appliances and things on the worktops
    for (const p of placed) {
      if (p.kind !== 'kitchenRun') continue;
      const kinds = ['kettle', 'toaster', 'microwave', 'bottle', 'mug', 'bowl'];
      this.onTop(c, p, kinds, { n: Math.min(3, p.bp.data.furn.surf ? Math.ceil(p.len / 0.7) : 1) });
      // wall units over the run where there is no window
      if (!p.bp.data.furn || this.chance(0.15)) continue;
      const wu = this.bp('wallUnits', { n: Math.max(1, Math.round(p.len / 0.6)) });
      const e = extents(wu);
      const a0 = p.u, a1 = p.u + p.len;
      if (w.wins.some(([wa, wb]) => a1 > wa && a0 < wb)) {
        this.disposeBp(wu);
        continue;
      }
      const P = this.wallPose(wu, w, (a0 + a1) / 2, 0.005, null, 1.45 - e.miny);
      if (this.ok(c, P, { nav: false, margin: 0 })) {
        this.commit(c, 'wallUnits', wu, P, { nav: false });
        c.hung.push({ w, a: a0, b: a1, y0: 1.45, y1: 1.45 + e.maxy });
      } else this.disposeBp(wu);
    }
    if (this.chance(0.6)) {
      const pr = this.bp('panRail');
      const cook = placed.find((p) => p.kind === 'cooker');
      if (cook && !w.wins.some(([wa, wb]) => cook.u + 0.6 > wa && cook.u < wb)) {
        const P = this.wallPose(pr, w, cook.u + 0.3, 0.004, null, 1.05);
        this.commit(c, 'panRail', pr, P, { nav: false, top: true });
      } else this.disposeBp(pr);
    }
    return true;
  }

  _utility(c) {
    const w = this.wallItem(c, 'washer', {}, { prefer: 'corner', gap: 0.03 });
    if (w) {
      this.tryPoses(c, 'dryer', {}, [1, -1].map((s) => (bp) => {
        const q = this.rel(w.P, s * (w.P.ext.maxx - w.P.ext.minx + 0.02), 0);
        return this.pose(bp, q.x, q.z, w.P.yaw);
      }));
      if (this.chance(0.5)) this.onTop(c, w, 'cardboardBox', { n: 1, surf: [0.05, 0.05] });
    }
    const sh = this.wallItem(c, 'shelving', { build: { w: 0.9 } }, { gap: 0.02 });
    if (sh) this.shelfStuff(c, sh);
    this.wallItem(c, 'bin', {}, { prefer: 'corner', gap: 0.04 });
    this.boxes(c, this.pick([1, 2]));
    if (this.chance(0.35)) this.wallItem(c, 'gasBottle', {}, { prefer: 'corner', gap: 0.05 });
  }
  shelfStuff(c, sh) {
    const ys = sh.bp.data.furn.shelves || [];
    const surf = sh.bp.data.furn.surf;
    for (const y of ys) {
      const n = this.pick([1, 2, 2, 3]);
      this.onTop(c, sh, ['cardboardBox', 'paintTin', 'paintTin', 'bottle'], { n, y: y + 0.009, surf });
    }
  }

  _corridor(c) {
    const narrow = Math.min(c.x1 - c.x0, c.z1 - c.z0);
    if (narrow >= 1.45) {
      const con = this.wallItem(c, 'console', {}, { gap: 0.02 });
      if (con) this.onTop(c, con, ['vase', 'tableLamp', 'bowl'], { n: 2 });
      if (this.chance(0.5)) this.wallItem(c, 'plant', {}, { prefer: 'corner', gap: 0.05 });
    }
    this.pictures(c, this.pick([1, 2, 3]));
  }
  _entry(c) {
    const narrow = Math.min(c.x1 - c.x0, c.z1 - c.z0);
    if (narrow >= 1.4) {
      this.wallItem(c, 'shoeBench', {}, { gap: 0.02 });
      this.wallItem(c, 'coatStand', {}, { prefer: 'corner', gap: 0.05 });
      const con = this.wallItem(c, 'console', {}, { gap: 0.02 });
      if (con) {
        this.onTop(c, con, ['vase', 'bowl', 'tableLamp'], { n: 2 });
        if (this.chance(0.7)) this.hang(c, 'mirror', 1.55);
      }
      this.plants(c, 1);
    }
    this.pictures(c, this.pick([1, 2]));
  }

  _bedroom(c) {
    const small = Math.min(c.x1 - c.x0, c.z1 - c.z0) < 2.9;
    const ws = this.longWalls(c);
    const bed = this.wallItem(c, small ? 'bedSingle' : 'bed', {}, { walls: ws, prefer: small ? 'corner' : 'center', gap: 0.02 });
    if (bed) {
      for (const s of [-1, 1]) {
        const bs = this.tryPoses(c, 'bedside', {}, [(bp) => {
          const e = extents(bp);
          const q = this.rel(bed.P, s * (bed.P.ext.maxx + 0.04 + (e.maxx - e.minx) / 2), bed.P.ext.minz + 0.01 + (e.maxz - e.minz) / 2);
          return this.pose(bp, q.x, q.z, bed.P.yaw);
        }]);
        if (bs) this.onTop(c, bs, this.chance(0.7) ? 'tableLamp' : ['mug', 'glass', 'vase'], { n: 1, spread: 0.2 });
      }
      if (this.chance(0.6)) {
        const q = this.rel(bed.P, 0, bed.P.ext.maxz * 0.4);
        this.rug(c, q.x, q.z, this.r(1.6, 2.0), this.r(2.2, 2.6), bed.P.yaw + Math.PI / 2);
      }
    }
    this.wallItem(c, 'wardrobe', {}, { gap: 0.02 });
    const dr = this.wallItem(c, 'drawers', {}, { gap: 0.02 });
    if (dr) {
      this.onTop(c, dr, ['vase', 'bottle', 'tableLamp', 'bowl'], { n: 2 });
    }
    if (!small && this.chance(0.4)) {
      const d = this.wallItem(c, 'desk', { build: { w: 1.2 } }, { gap: 0.02 });
      if (d) this.deskStuff(c, d, 1);
    }
    if (this.chance(0.35)) this.boxes(c, 1);
    if (this.chance(0.5)) this.plants(c, 1);
    this.pictures(c, this.pick([1, 2]));
    if (this.chance(0.4)) this.hang(c, 'mirror', 1.5);
  }

  deskStuff(c, d, monitors) {
    const e = d.P.ext;
    for (let i = 0; i < monitors; i++) {
      const bp = this.bp('monitor');
      const q = this.rel(d.P, (i - (monitors - 1) / 2) * 0.58, e.minz + 0.18, (i - (monitors - 1) / 2) * -12 * DEG);
      this.commit(c, 'monitor', bp, this.pose(bp, q.x, q.z, q.yaw, null, d.P.y + d.bp.data.furn.top + 0.002), { top: true });
    }
    const kb = this.bp('keyboard');
    const q = this.rel(d.P, 0, e.maxz - 0.2);
    this.commit(c, 'keyboard', kb, this.pose(kb, q.x, q.z, d.P.yaw, null, d.P.y + d.bp.data.furn.top + 0.002), { top: true });
    if (this.chance(0.5)) this.onTop(c, d, ['mug', 'tableLamp'], { n: 1, spread: 1 });
    // the chair's footprint must clear the desk's (its seat would really tuck in a little)
    this.tryPoses(c, 'officeChair', {}, [0.36, 0.45, 0.6].map((off) => (bp) => {
      const q2 = this.rel(d.P, this.r(-0.15, 0.15), e.maxz + off, Math.PI + this.r(-0.25, 0.25));
      return this.pose(bp, q2.x, q2.z, q2.yaw);
    }), { margin: 0.01, ignoreWin: true });
  }

  _office(c) {
    const d = this.wallItem(c, 'desk', {}, { gap: 0.02, prefer: 'center' });
    if (d) this.deskStuff(c, d, this.pick([1, 2, 2]));
    this.wallItem(c, 'filingCabinet', {}, { prefer: 'corner', gap: 0.02 });
    this.wallItem(c, 'bookcase', {}, { gap: 0.02 });
    if (this.chance(0.5)) {
      const sh = this.wallItem(c, 'shelving', { build: { w: 0.9 } }, { gap: 0.02 });
      if (sh) this.shelfStuff(c, sh);
    }
    if (this.chance(0.45)) this.wallItem(c, 'safe', {}, { prefer: 'corner', gap: 0.03 });
    this.plants(c, 1);
    this.boxes(c, this.pick([0, 1, 2]));
    this.pictures(c, this.pick([1, 2]));
  }

  _bathroom(c) {
    const ws = this.longWalls(c);
    let bath = null;
    for (const w of ws) {
      if (this.freeSpan(w) < 1.75) continue;
      bath = this.wallItem(c, 'bath', {}, { walls: [w], prefer: 'corner', gap: 0.005, checks: { ignoreWin: true } });
      if (bath) break;
    }
    if (!bath || (this.chance(0.4) && (c.x1 - c.x0) * (c.z1 - c.z0) > 6)) this.corner(c, 'shower');
    this.wallItem(c, 'toilet', {}, { gap: 0.01 });
    const b = this.wallItem(c, 'basin', {}, { gap: 0.005, prefer: 'center', checks: { ignoreWin: false } });
    if (b) {
      const mc = this.bp('mirrorCabinet');
      const w = WALLS.map((s) => c.walls[s]).find((ww) => Math.abs(Math.atan2(ww.n[0], ww.n[1]) - b.P.yaw) < 1e-3);
      const u = w && (w.side[0] === 'x' ? b.P.o.cz : b.P.o.cx);
      if (w && !w.wins.some(([wa, wb]) => u + 0.3 > wa && u - 0.3 < wb)) {
        const P = this.wallPose(mc, w, u, 0.004, null, 1.25);
        this.commit(c, 'mirrorCabinet', mc, P, { nav: false, top: true });
        c.hung.push({ w, a: u - 0.3, b: u + 0.3, y0: 1.25, y1: 1.95 });
      } else this.disposeBp(mc);
    }
    this.wallItem(c, 'bin', {}, { prefer: 'corner', gap: 0.03 });
    if (this.chance(0.4)) this.plants(c, 1);
  }
  // in a corner, its local -X and -Z sides against the walls (corner shower)
  corner(c, kind) {
    const bp = this.bp(kind);
    const e = extents(bp);
    for (const s of this.shuffle(WALLS.slice())) {
      const w = c.walls[s];
      const yaw = Math.atan2(w.n[0], w.n[1]);
      const X = [Math.cos(yaw), -Math.sin(yaw)];
      // the end of the wall lying towards local -X: the item's -X side goes against that end wall
      const towardsHi = (w.side[0] === 'x' ? X[1] : X[0]) < 0;
      const half = (e.maxx - e.minx) / 2;
      const uMid = towardsHi ? w.hi - half - 0.005 : w.lo + half + 0.005;
      const P2 = this.wallPose(bp, w, uMid, 0.005);
      if (this.ok(c, P2, { ignoreWin: false })) return { prop: this.commit(c, kind, bp, P2), P: P2, bp };
    }
    this.disposeBp(bp);
    return null;
  }

  _storage(c) {
    const n = this.pick([2, 3]);
    for (let i = 0; i < n; i++) {
      const sh = this.wallItem(c, 'shelving', {}, { gap: 0.02 });
      if (sh) this.shelfStuff(c, sh);
    }
    this.boxes(c, this.pick([2, 3, 4]));
    if (this.chance(0.35)) this.wallItem(c, 'safe', {}, { prefer: 'corner', gap: 0.03 });
    if (this.chance(0.4)) this.wallItem(c, 'gasBottle', {}, { prefer: 'corner', gap: 0.05 });
    for (let i = 0; i < 2; i++) this.wallItem(c, 'paintTin', {}, { prefer: 'corner', gap: 0.05 });
  }

  _garage(c) {
    const wb = this.wallItem(c, 'workbench', {}, { gap: 0.01, prefer: 'center' });
    if (wb) this.onTop(c, wb, ['paintTin', 'cardboardBox', 'bottle'], { n: 2 });
    this.wallItem(c, 'toolChest', {}, { gap: 0.02 });
    for (let i = 0; i < 2; i++) {
      const sh = this.wallItem(c, 'shelving', {}, { gap: 0.02 });
      if (sh) this.shelfStuff(c, sh);
    }
    this.centre(c, 'engine', {}, { spread: 1.0 });
    for (let i = 0; i < this.pick([1, 2]); i++) this.wallItem(c, 'gasBottle', {}, { prefer: 'corner', gap: 0.05 });
    for (let i = 0; i < 2; i++) this.wallItem(c, 'drum', {}, { prefer: 'corner', gap: 0.05 });
    for (let i = 0; i < 2; i++) this.wallItem(c, 'crate', { build: {} }, { gap: 0.04 });
    this.wallItem(c, 'wheelieBin', {}, { prefer: 'corner', gap: 0.04 });
    this.boxes(c, 2);
  }

  _yard(c) {
    const t = this.centre(c, 'gardenTable', {}, { spread: 0.8 });
    if (t) {
      this.onTop(c, t, ['glass', 'bottle', 'mug', 'plate'], { n: 2, spread: 0.6 });
      for (let i = 0; i < 4; i++) {
        if (this.chance(0.2)) continue;
        const a = (i / 4) * Math.PI * 2 + this.r(-0.3, 0.3);
        this.tryPoses(c, 'gardenChair', {}, [(bp) => {
          const d = 0.72;
          return this.pose(bp, t.P.x + Math.sin(a) * d, t.P.z + Math.cos(a) * d, a + Math.PI + this.r(-0.3, 0.3));
        }], { margin: 0.01 });
      }
    }
    const bbq = this.wallItem(c, 'bbq', {}, { gap: 0.3 });
    if (bbq) {
      this.tryPoses(c, 'gasBottle', {}, [1, -1].map((s) => (bp) => {
        const q = this.rel(bbq.P, s * 0.55, -0.1);
        return this.pose(bp, q.x, q.z, bbq.P.yaw);
      }));
    }
    for (let i = 0; i < 2; i++) this.wallItem(c, 'planter', {}, { gap: 0.03 });
    for (let i = 0; i < 2; i++) this.wallItem(c, 'wheelieBin', {}, { prefer: 'corner', gap: 0.04 });
  }

  _generic(c) {
    this.boxes(c, 2);
    this.pictures(c, 1);
  }

  // ---- windows -----------------------------------------------------------------------------------------
  glaze() {
    for (const w of this.house.windows || []) {
      const room = this.house.rooms.find((r) => r.id === w.room);
      const h = w.head - w.sill;
      if (!(w.width > 0.2 && h > 0.2)) continue;
      // the inner wall face from the room bounds; the frame sits a little way into the opening
      let x = w.x, z = w.z;
      if (room) {
        if (Math.abs(w.nx) > Math.abs(w.nz)) x = (w.nx > 0 ? room.x1 : room.x0) + Math.sign(w.nx) * 0.06;
        else z = (w.nz > 0 ? room.z1 : room.z0) + Math.sign(w.nz) * 0.06;
      }
      // frame's +Z (sill board) faces into the room
      const yaw = Math.atan2(-w.nx, -w.nz);
      const fr = buildWindowFrame(mulberry32((this.rng() * 1e9) | 0), w.width, h);
      this.out.frames.push(this.props.add(fr, { x, z, yaw: yaw / DEG, y: w.sill }));
      const f = 0.055;
      const panes = w.width > 1.0 ? [[-(f / 2 + (w.width - 3 * f) / 4), (w.width - 3 * f) / 2], [f / 2 + (w.width - 3 * f) / 4, (w.width - 3 * f) / 2]] : [[0, w.width - 2 * f]];
      const c = Math.cos(yaw), s = Math.sin(yaw);
      for (const [dx, pw] of panes) {
        const pb = buildPane(mulberry32((this.rng() * 1e9) | 0), pw + 0.012, h - 2 * f + 0.012);
        const p = this.props.add(pb, { x: x + c * dx, z: z - s * dx, yaw: yaw / DEG, y: w.sill + f - 0.006 });
        this.out.panes.push(p);
      }
    }
  }

  // ---- checks --------------------------------------------------------------------------------------------
  verify() {
    const res = { rooms: 0, overlaps: [], doorBlocks: [], unreachable: [], windowBlocks: [], lanes: {} };
    for (const c of this.ctxs) {
      res.rooms++;
      const nav = c.foot.filter((f) => f.nav);
      for (let i = 0; i < c.foot.length; i++) for (let j = i + 1; j < c.foot.length; j++) {
        const a = c.foot[i], b = c.foot[j];
        if (a.bottom > b.top - 0.01 || b.bottom > a.top - 0.01) continue;
        if (obbOverlap(a.o, b.o, -0.005)) res.overlaps.push([c.room.id, a.kind, b.kind]);
      }
      for (const f of c.foot) {
        if (f.bottom > 2.1) continue;
        for (const z of c.doorZones) if (obbOverlap(f.o, z, -0.005)) res.doorBlocks.push([c.room.id, f.kind]);
        if (!f.iw) for (const w of c.winZones) if (f.top > w.limit && f.bottom < w.limit && obbOverlap(f.o, w.o, -0.005)) res.windowBlocks.push([c.room.id, f.kind]);
      }
      // the brief's check: 0.36 m clearance on a 0.25 m grid
      if (!this.reach(c, null, 0.36, nav.map((f) => f.o).concat([]))) res.unreachable.push(c.room.id);
      res.lanes[c.room.id] = c.clear;
    }
    return res;
  }
}
