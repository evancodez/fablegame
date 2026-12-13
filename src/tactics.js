// Tactical picture of the level, derived from the props: a navigation grid with A*, positions
// where a person can take cover, line-of-sight queries and simple collision against footprints.
// Door leaves (prop.data.door) never block navigation: people open them as they go.
//
// Storeys: a map may have several floor levels (map.levels, heights in metres). There is one
// navigation grid and one set of cover positions per storey; stairs (map.stairs) join them as
// links walked along their centre line. Collision and the grids look only at the props that
// stand in the way of someone whose feet are at a given height, so every query takes a y.
import * as THREE from 'three';

const V3 = THREE.Vector3;
const AGENT_R = 0.36;
const _o = new V3(), _d = new V3(), _o2 = new V3();

class Heap {
  constructor() { this.i = []; this.k = []; }
  get size() { return this.i.length; }
  clear() { this.i.length = 0; this.k.length = 0; }
  push(idx, key) {
    const I = this.i, K = this.k;
    let n = I.length;
    I.push(idx); K.push(key);
    while (n > 0) {
      const p = (n - 1) >> 1;
      if (K[p] <= key) break;
      I[n] = I[p]; K[n] = K[p];
      n = p;
    }
    I[n] = idx; K[n] = key;
  }
  pop() {
    const I = this.i, K = this.k;
    const top = I[0];
    const li = I.pop(), lk = K.pop();
    const len = I.length;
    if (len > 0) {
      let n = 0;
      for (;;) {
        let c = n * 2 + 1;
        if (c >= len) break;
        if (c + 1 < len && K[c + 1] < K[c]) c++;
        if (K[c] >= lk) break;
        I[n] = I[c]; K[n] = K[c];
        n = c;
      }
      I[n] = li; K[n] = lk;
    }
    return top;
  }
}

export class TacWorld {
  /**
   * @param props Props instance (may be null: open ground)
   * @param half  half size of the playable square
   */
  constructor(props, half = 23, cell = 0.5, map = null) {
    this.props = props;
    this.half = half;
    this.cell = cell;
    this.N = Math.ceil((half * 2) / cell);
    const n = this.N * this.N;
    this.map = map;
    this.levels = map && map.levels && map.levels.length ? map.levels.slice() : [0];
    this.stairs = (map && map.stairs) || [];
    this.grids = this.levels.map(() => new Uint8Array(n));
    this.blocked = this.grids[0];
    this.g = new Float32Array(n);
    this.parent = new Int32Array(n);
    this.stamp = new Uint32Array(n);
    this.closed = new Uint32Array(n);
    this.run = 0;
    this.heap = new Heap();
    this.fps = [];
    this.slots = [];
    this.age = 0;
    this.rebuild();
  }

  /** The level layout comes from the map (levels, stairs, hasFloor); call after the map is (re)built. */
  setMap(map) {
    this.map = map || null;
    this.levels = map && map.levels && map.levels.length ? map.levels.slice() : [0];
    this.stairs = (map && map.stairs) || [];
    const n = this.N * this.N;
    this.grids = this.levels.map(() => new Uint8Array(n));
    this.blocked = this.grids[0];
    this.rebuild();
  }

  /** Index of the storey someone with feet at height y is on. */
  levelOf(y = 0) {
    const L = this.levels;
    let k = 0;
    for (let i = 1; i < L.length; i++) if (L[i] <= y + 0.6) k = i;
    return k;
  }

  // does this footprint stand in the way of someone whose feet are at y?
  _on(fp, y) {
    return fp.height > y + 0.3 && fp.base <= y + 1.1 && fp.height - Math.max(fp.base, y) >= 0.3;
  }

  // ---- footprints --------------------------------------------------------------------------------
  // signed clearance of a point from a footprint (negative inside)
  _clear(fp, x, z) {
    const dx = x - fp.x, dz = z - fp.z;
    if (fp.radius > 0) return Math.hypot(dx, dz) - fp.radius;
    const c = fp.c, s = fp.s;
    const a = dx * c - dz * s, b = dx * s + dz * c;
    const qa = Math.abs(a) - fp.hx, qb = Math.abs(b) - fp.hz;
    if (qa <= 0 && qb <= 0) return Math.max(qa, qb);
    return Math.hypot(Math.max(qa, 0), Math.max(qb, 0));
  }

  /** Smallest distance from (x, z) to anything solid enough to block a person. */
  clearance(x, z, y = 0) {
    let m = Infinity;
    for (const fp of this.fps) {
      if (fp.door || !this._on(fp, y)) continue;
      if (Math.abs(x - fp.x) > fp.reach + 3 || Math.abs(z - fp.z) > fp.reach + 3) continue;
      const c = this._clear(fp, x, z);
      if (c < m) m = c;
    }
    return m;
  }

  rebuild() {
    this.age = 0;
    const src = this.props ? this.props.footprints() : [];
    this.fps = [];
    const single = this.levels.length === 1;
    for (const f of src) {
      const tall = f.height - f.base;
      if (tall < 0.3 || (single && f.base > 1.1)) continue;
      if (f.prop && f.prop.data && f.prop.data.walk) continue; // stairs, floor slabs: walked on, not around
      this.fps.push({
        prop: f.prop, x: f.x, z: f.z, hx: f.hx, hz: f.hz, yaw: f.yaw, c: Math.cos(f.yaw), s: Math.sin(f.yaw),
        height: f.height, base: f.base, radius: f.radius, dynamic: f.dynamic, group: f.group,
        reach: f.radius > 0 ? f.radius : Math.hypot(f.hx, f.hz),
        door: !!(f.prop && f.prop.data && f.prop.data.door),
      });
    }
    const N = this.N, half = this.half, cellN = this.cell;
    const map = this.map;
    for (let L = 0; L < this.levels.length; L++) {
      const grid = this.grids[L], yL = this.levels[L];
      grid.fill(0);
      const floorTest = L > 0 && map && map.hasFloor;
      for (let iz = 0; iz < N; iz++) {
        for (let ix = 0; ix < N; ix++) {
          const x = -half + (ix + 0.5) * cellN, z = -half + (iz + 0.5) * cellN;
          if (Math.abs(x) > half - 0.6 || Math.abs(z) > half - 0.6) grid[iz * N + ix] = 1;
          else if (floorTest && !map.hasFloor(L, x, z)) grid[iz * N + ix] = 1; // nothing to stand on
        }
      }
      for (const fp of this.fps) {
        if (fp.door || !this._on(fp, yL)) continue;
        const r = fp.reach + AGENT_R + cellN;
        const x0 = Math.max(0, Math.floor((fp.x - r + half) / cellN)), x1 = Math.min(N - 1, Math.floor((fp.x + r + half) / cellN));
        const z0 = Math.max(0, Math.floor((fp.z - r + half) / cellN)), z1 = Math.min(N - 1, Math.floor((fp.z + r + half) / cellN));
        for (let iz = z0; iz <= z1; iz++) {
          for (let ix = x0; ix <= x1; ix++) {
            const x = -half + (ix + 0.5) * cellN, z = -half + (iz + 0.5) * cellN;
            if (this._clear(fp, x, z) < AGENT_R) grid[iz * N + ix] = 1;
          }
        }
      }
      // stairs are crossed along their centre line only: their plan area is closed to free walking
      for (const st of this.stairs) {
        if (st.lower !== L && st.upper !== L) continue;
        const rc = st.rect;
        if (!rc) continue;
        const x0 = Math.max(0, Math.floor((rc.x0 + half) / cellN)), x1 = Math.min(N - 1, Math.floor((rc.x1 + half) / cellN));
        const z0 = Math.max(0, Math.floor((rc.z0 + half) / cellN)), z1 = Math.min(N - 1, Math.floor((rc.z1 + half) / cellN));
        for (let iz = z0; iz <= z1; iz++) {
          for (let ix = x0; ix <= x1; ix++) {
            const x = -half + (ix + 0.5) * cellN, z = -half + (iz + 0.5) * cellN;
            if (x > rc.x0 && x < rc.x1 && z > rc.z0 && z < rc.z1) grid[iz * N + ix] = 1;
          }
        }
      }
    }
    this._buildSlots();
  }

  _buildSlots() {
    const old = new Map(this.slots.map((s) => [s.key, s]));
    const slots = [];
    const index = new Map();
    if (this.props) this.props.props.forEach((p, i) => index.set(p, p.uid ?? (p.uid = ++TacWorld._uid)));
    let L = 0, yL = 0;
    const add = (fp, x, z, nx, nz, tx, tz, side, tag) => {
      if (Math.abs(x) > this.half - 1 || Math.abs(z) > this.half - 1) return;
      if (this.blockedAt(x, z, yL) || this.clearance(x, z, yL) < 0.3) return;
      // leaning out only makes sense where there is room to step out
      if (side && this.blockedAt(x + tx * side * 0.5, z + tz * side * 0.5, yL)) return;
      const h = fp.height - yL; // cover height above the floor it stands on
      const key = `${fp.prop ? index.get(fp.prop) : 0}:${L}:${tag}`;
      const prev = old.get(key);
      slots.push({
        key, x, y: yL, z, level: L, nx, nz, tx, tz, side, h, high: h >= 1.55, fp, prop: fp.prop,
        owner: prev && prev.owner && prev.owner.alive ? prev.owner : null,
      });
    };
    for (L = 0; L < this.levels.length; L++) for (const fp of this.fps) {
      yL = this.levels[L];
      if (!this._on(fp, yL)) continue;
      const tall = fp.height - Math.max(fp.base, yL);
      if (tall < 0.7 || fp.base > yL + 0.3 || fp.door) continue;
      const off = 0.44;
      if (fp.radius > 0) {
        if (fp.radius < 0.2) continue;
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          const nx = -Math.sin(a), nz = -Math.cos(a);
          add(fp, fp.x - nx * (fp.radius + off), fp.z - nz * (fp.radius + off), nx, nz, nz, -nx, 0, 'r' + i);
        }
        continue;
      }
      // box sides: outward normals in the box frame
      const ux = fp.c, uz = -fp.s, vx = fp.s, vz = fp.c;
      const sides = [
        [ux, uz, vx, vz, fp.hx, fp.hz], [-ux, -uz, vx, vz, fp.hx, fp.hz],
        [vx, vz, ux, uz, fp.hz, fp.hx], [-vx, -vz, ux, uz, fp.hz, fp.hx],
      ];
      sides.forEach(([ox, oz, tx, tz, depth, len], si) => {
        if (len < 0.2) return;
        const cx = fp.x + ox * (depth + off), cz = fp.z + oz * (depth + off);
        if (fp.height - yL >= 1.55) {
          // tall cover is only useful at its ends, where you can lean out
          for (const e of [-1, 1]) {
            const s = e * Math.max(0, len - 0.12);
            add(fp, cx + tx * s, cz + tz * s, -ox, -oz, tx, tz, e, `h${si}${e}`);
          }
        } else {
          const n = Math.max(1, Math.round((len * 2 - 0.5) / 0.95));
          for (let i = 0; i < n; i++) {
            const s = n === 1 ? 0 : -len + 0.3 + ((len * 2 - 0.6) * i) / (n - 1);
            add(fp, cx + tx * s, cz + tz * s, -ox, -oz, tx, tz, 0, `l${si}_${i}`);
          }
        }
      });
    }
    this.slots = slots;
  }

  // ---- collision ---------------------------------------------------------------------------------
  /** Push a circle out of the props (pos: object with x and z). Returns true when it touched. */
  /** Follow the props that physics is moving (doors, shoved furniture) between rebuilds. */
  syncDynamic() {
    if (!this.props) return;
    this.props.footprints(); // refreshes the ones that moved
    for (const fp of this.fps) {
      if (!fp.dynamic || !fp.prop) continue;
      const l = fp.prop._fp;
      if (!l || (fp.x === l.x && fp.z === l.z && fp.yaw === l.yaw && fp.height === l.height)) continue;
      fp.x = l.x; fp.z = l.z; fp.hx = l.hx; fp.hz = l.hz; fp.yaw = l.yaw;
      fp.c = Math.cos(l.yaw); fp.s = Math.sin(l.yaw);
      fp.height = l.height; fp.base = l.base; fp.radius = l.radius;
      fp.reach = l.radius > 0 ? l.radius : Math.hypot(l.hx, l.hz);
    }
  }

  /**
   * Push a circle out of the props (pos: object with x and z). Returns true when it touched.
   * push: null, or a strength: things that can move are shoved by whoever walks into them.
   */
  resolve(pos, r = AGENT_R, ignoreDoors = false, push = 0, y = pos.y || 0) {
    let touched = false;
    for (let iter = 0; iter < 2; iter++) {
      for (const fp of this.fps) {
        if (fp.door && ignoreDoors) continue;
        if (!this._on(fp, y)) continue;
        if (fp.prop && (fp.prop.removed || (fp.dynamic && fp.height - fp.base < 0.3))) continue;
        const dx = pos.x - fp.x, dz = pos.z - fp.z;
        const reach = fp.reach + r;
        if (dx * dx + dz * dz > reach * reach) continue;
        if (fp.radius > 0) {
          const d = Math.hypot(dx, dz) || 1e-4;
          if (d < fp.radius + r) {
            const k = (fp.radius + r - d) / d;
            pos.x += dx * k; pos.z += dz * k; touched = true;
            if (push && fp.dynamic && iter === 0) this._shove(fp, pos, -dx * k, -dz * k, push);
          }
          continue;
        }
        const c = fp.c, s = fp.s;
        const a = dx * c - dz * s, b = dx * s + dz * c;
        const qa = Math.abs(a) - fp.hx, qb = Math.abs(b) - fp.hz;
        if (qa > r || qb > r) continue;
        let pa = 0, pb = 0;
        if (qa <= 0 && qb <= 0) {
          if (qa > qb) pa = (r - qa) * Math.sign(a || 1); else pb = (r - qb) * Math.sign(b || 1);
        } else {
          const ex = Math.max(qa, 0), ez = Math.max(qb, 0);
          const d = Math.hypot(ex, ez);
          if (d >= r || d < 1e-6) { if (d < 1e-6) pa = r * Math.sign(a || 1); else continue; }
          else { const k = (r - d) / d; pa = ex * k * Math.sign(a); pb = ez * k * Math.sign(b); }
        }
        const wx = pa * c + pb * s, wz = -pa * s + pb * c;
        pos.x += wx;
        pos.z += wz;
        touched = true;
        if (push && fp.dynamic && iter === 0) this._shove(fp, pos, -wx, -wz, push);
      }
    }
    const lim = this.half - 0.5;
    if (pos.x > lim) pos.x = lim; else if (pos.x < -lim) pos.x = -lim;
    if (pos.z > lim) pos.z = lim; else if (pos.z < -lim) pos.z = -lim;
    return touched;
  }

  // whoever was pushed out by (dx, dz) leans on the thing that pushed them
  _shove(fp, pos, dx, dz, strength) {
    const pen = Math.hypot(dx, dz);
    if (pen < 1e-5 || !fp.prop || !fp.prop.applyImpulse) return;
    // a door on the latch is a wall until someone works the handle
    const door = fp.prop.data && fp.prop.data.door;
    if (door && door.mode === 'latched') return;
    // light things skid away, heavy ones give ground slowly
    const mass = fp.prop.body && fp.prop.body.mass ? fp.prop.body.mass() : 10;
    let j = Math.min(pen * 160, 5, mass * 0.4) * strength;
    if (mass > 45) j *= 45 / mass;
    _o.set(pos.x + (dx / pen) * 0.3, Math.min(1.0, fp.base + (fp.height - fp.base) * 0.55), pos.z + (dz / pen) * 0.3);
    _d.set((dx / pen) * j, 0, (dz / pen) * j);
    fp.prop.applyImpulse(_o, _d);
  }

  // ---- visibility --------------------------------------------------------------------------------
  /** True when nothing solid lies between the two points. */
  los(a, b) {
    if (!this.props) return true;
    _d.subVectors(b, a);
    const dist = _d.length();
    if (dist < 0.05) return true;
    let hit = this.props.raycast(a, _d, dist);
    // glass does not stop a look
    for (let i = 0; hit && hit.prop.seeThrough && i < 4; i++) {
      const t0 = hit.t + 0.03;
      if (t0 >= dist - 0.05) return true;
      _o2.copy(a).addScaledVector(_d, t0 / dist);
      const h2 = this.props.raycast(_o2, _d, dist - t0, { exclude: hit.prop });
      if (!h2) return true;
      h2.t += t0;
      hit = h2;
    }
    return !hit || hit.t >= dist - 0.05;
  }
  /** Distance to the first prop along a ray, or Infinity. */
  rayDist(origin, dir, max) {
    if (!this.props) return Infinity;
    const hit = this.props.raycast(origin, dir, max);
    return hit ? hit.t : Infinity;
  }

  // ---- navigation --------------------------------------------------------------------------------
  cellOf(x, z) {
    const ix = Math.min(this.N - 1, Math.max(0, Math.floor((x + this.half) / this.cell)));
    const iz = Math.min(this.N - 1, Math.max(0, Math.floor((z + this.half) / this.cell)));
    return iz * this.N + ix;
  }
  cellX(i) { return -this.half + ((i % this.N) + 0.5) * this.cell; }
  cellZ(i) { return -this.half + (Math.floor(i / this.N) + 0.5) * this.cell; }
  blockedAt(x, z, y = 0) { return this.grids[this.levelOf(y)][this.cellOf(x, z)] === 1; }

  _nearestFree(i, blocked = this.blocked) {
    if (!blocked[i]) return i;
    const N = this.N, ix = i % N, iz = Math.floor(i / N);
    const rMax = Math.ceil(2.5 / this.cell);
    for (let r = 1; r <= rMax; r++) {
      let best = -1, bd = Infinity;
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const x = ix + dx, z = iz + dz;
          if (x < 0 || z < 0 || x >= N || z >= N) continue;
          const j = z * N + x;
          if (blocked[j]) continue;
          const d = dx * dx + dz * dz;
          if (d < bd) { bd = d; best = j; }
        }
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  // straight walk possible between two points?
  walkable(x0, z0, x1, z1, y = 0) {
    const grid = this.grids[this.levelOf(y)];
    const d = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.ceil(d / (this.cell * 0.45));
    for (let i = 1; i < n; i++) {
      const t = i / n;
      if (grid[this.cellOf(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t)]) return false;
    }
    return true;
  }

  // the stair whose flight (x, z, y) is on, or null
  _stairAt(x, z, y) {
    for (const st of this.stairs) {
      const rc = st.rect;
      if (!rc || x < rc.x0 || x > rc.x1 || z < rc.z0 || z > rc.z1) continue;
      if (y < this.levels[st.lower] - 0.2 || y > this.levels[st.upper] + 0.2) continue;
      return st;
    }
    return null;
  }
  // index of the centre-line point of a stair nearest to (x, z, y)
  _stairIndex(st, x, z, y) {
    let best = 0, bd = Infinity;
    st.pts.forEach((p, i) => {
      const d = (p.x - x) ** 2 + (p.z - z) ** 2 + (p.y - y) ** 2 * 2;
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }
  static _len(sx, sz, pts) {
    let l = 0, px = sx, pz = sz;
    for (const p of pts) { l += Math.hypot(p.x - px, p.z - pz); px = p.x; pz = p.z; }
    return l;
  }

  /**
   * Path as an array of {x, z, y} way points (start excluded, target included), or null.
   * sy / ty: heights of the start and the target (their storeys may differ: the path then runs over
   * a stair, whose points carry `stair: true` and must be walked in order, not cut).
   */
  findPath(sx, sz, tx, tz, avoid = null, sy = 0, ty = 0, depth = 0) {
    if (this.levels.length === 1 && !this.stairs.length) return this._pathLevel(0, sx, sz, tx, tz, avoid);
    if (depth > 3) return null;
    // starting part-way up a stair: finish the flight first, toward the storey wanted
    const sOn = this._stairAt(sx, sz, sy);
    if (sOn && sy > this.levels[sOn.lower] + 0.12 && sy < this.levels[sOn.upper] - 0.12) {
      const pts = sOn.pts, i = this._stairIndex(sOn, sx, sz, sy);
      const lt = this.levelOf(ty);
      const up = lt >= sOn.upper ? true : lt <= sOn.lower ? false : i > pts.length / 2;
      const leg = [];
      if (up) for (let k = Math.min(pts.length - 1, i + 1); k < pts.length; k++) leg.push({ x: pts[k].x, z: pts[k].z, y: pts[k].y, stair: true });
      else for (let k = Math.max(0, i - 1); k >= 0; k--) leg.push({ x: pts[k].x, z: pts[k].z, y: pts[k].y, stair: true });
      const end = leg[leg.length - 1];
      if (!end) return null;
      if (Math.hypot(end.x - tx, end.z - tz) < 0.3 && Math.abs(end.y - ty) < 0.5) return leg;
      const rest = this.findPath(end.x, end.z, tx, tz, avoid, end.y, ty, depth + 1);
      return rest ? leg.concat(rest) : leg;
    }
    // a target part-way up a stair: go to the right end of it, then along it
    const tOn = this._stairAt(tx, tz, ty);
    if (tOn && ty > this.levels[tOn.lower] + 0.12 && ty < this.levels[tOn.upper] - 0.12) {
      const pts = tOn.pts, i = this._stairIndex(tOn, tx, tz, ty);
      const fromBelow = this.levelOf(sy) <= tOn.lower;
      const end = fromBelow ? pts[0] : pts[pts.length - 1];
      const head = Math.hypot(end.x - sx, end.z - sz) < 0.3 && Math.abs(end.y - sy) < 0.5 ? [] : this.findPath(sx, sz, end.x, end.z, avoid, sy, end.y, depth + 1);
      if (!head) return null;
      const leg = [];
      if (fromBelow) for (let k = 1; k <= i; k++) leg.push({ x: pts[k].x, z: pts[k].z, y: pts[k].y, stair: true });
      else for (let k = pts.length - 2; k >= i; k--) leg.push({ x: pts[k].x, z: pts[k].z, y: pts[k].y, stair: true });
      leg.push({ x: tx, z: tz, y: ty, stair: true });
      return head.concat(leg);
    }
    const ls = this.levelOf(sy), lt = this.levelOf(ty);
    if (ls === lt) return this._pathLevel(ls, sx, sz, tx, tz, avoid);
    // another storey: over whichever stair makes the shortest trip
    let best = null, bl = Infinity;
    for (const st of this.stairs) {
      const up = st.lower === ls && st.upper === lt, down = st.upper === ls && st.lower === lt;
      if (!up && !down) continue;
      const pts = up ? st.pts : st.pts.slice().reverse();
      const a = pts[0], b = pts[pts.length - 1];
      const p1 = Math.hypot(a.x - sx, a.z - sz) < 0.3 ? [] : this._pathLevel(ls, sx, sz, a.x, a.z, avoid);
      if (!p1) continue;
      const p2 = Math.hypot(b.x - tx, b.z - tz) < 0.3 ? [] : this._pathLevel(lt, b.x, b.z, tx, tz, avoid);
      if (!p2) continue;
      const mid = pts.slice(1).map((q) => ({ x: q.x, z: q.z, y: q.y, stair: true }));
      const len = TacWorld._len(sx, sz, p1) + TacWorld._len(a.x, a.z, mid) * 1.3 + TacWorld._len(b.x, b.z, p2);
      if (len < bl) { bl = len; best = p1.concat(mid, p2); }
    }
    if (best) return best;
    // no stair joins the two directly: go one storey at a time
    const step = lt > ls ? ls + 1 : ls - 1;
    for (const st of this.stairs) {
      if (!((st.lower === ls && st.upper === step) || (st.upper === ls && st.lower === step))) continue;
      const end = st.lower === ls ? st.pts[st.pts.length - 1] : st.pts[0];
      const p1 = this.findPath(sx, sz, end.x, end.z, avoid, sy, end.y, depth + 1);
      const p2 = p1 && this.findPath(end.x, end.z, tx, tz, avoid, end.y, ty, depth + 1);
      if (p2) return p1.concat(p2);
    }
    return null;
  }

  // A* on one storey's grid
  _pathLevel(L, sx, sz, tx, tz, avoid = null) {
    const N = this.N, cell = this.cell, half = this.half;
    const blocked = this.grids[L], y = this.levels[L];
    const start = this._nearestFree(this.cellOf(sx, sz), blocked), goal = this._nearestFree(this.cellOf(tx, tz), blocked);
    if (start < 0 || goal < 0) return null;
    if (start === goal || (!avoid && this.walkable(sx, sz, tx, tz, y))) return [{ x: tx, z: tz, y }];
    const run = ++this.run;
    const { g, parent, stamp, closed, heap } = this;
    heap.clear();
    const gx = goal % N, gz = Math.floor(goal / N);
    const hOf = (i) => {
      const dx = Math.abs((i % N) - gx), dz = Math.abs(Math.floor(i / N) - gz);
      return (dx + dz + (Math.SQRT2 - 2) * Math.min(dx, dz)) * 1.001;
    };
    g[start] = 0; parent[start] = -1; stamp[start] = run;
    heap.push(start, hOf(start));
    let found = false, guard = 0;
    while (heap.size && guard++ < 90000) {
      const cur = heap.pop();
      if (closed[cur] === run) continue;
      closed[cur] = run;
      if (cur === goal) { found = true; break; }
      const cx = cur % N, cz = Math.floor(cur / N);
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dz) continue;
          const x = cx + dx, z = cz + dz;
          if (x < 0 || z < 0 || x >= N || z >= N) continue;
          const j = z * N + x;
          if (blocked[j] || closed[j] === run) continue;
          if (dx && dz && (blocked[cz * N + x] || blocked[z * N + cx])) continue; // no corner cutting
          let ng = g[cur] + (dx && dz ? Math.SQRT2 : 1);
          if (avoid) {
            // places to stay away from cost extra (in cells) but can still be crossed
            const wx = -half + (x + 0.5) * cell, wz = -half + (z + 0.5) * cell;
            for (const a of avoid) if (Math.abs(wx - a.x) < a.r && Math.abs(wz - a.z) < a.r) ng += a.w / cell * 0.25;
          }
          if (stamp[j] !== run || ng < g[j]) {
            g[j] = ng; parent[j] = cur; stamp[j] = run;
            heap.push(j, ng + hOf(j));
          }
        }
      }
    }
    if (!found) return null;
    const cells = [];
    for (let c = goal; c >= 0; c = parent[c]) cells.push(c);
    cells.reverse();
    // string pulling
    const pts = cells.map((c) => ({ x: this.cellX(c), z: this.cellZ(c), y }));
    pts[0] = { x: sx, z: sz, y };
    pts.push({ x: tx, z: tz, y });
    const out = [];
    let a = 0;
    while (a < pts.length - 1) {
      let b = Math.min(pts.length - 1, a + 48);
      while (b > a + 1 && !this.walkable(pts[a].x, pts[a].z, pts[b].x, pts[b].z, y)) b--;
      out.push(pts[b]);
      a = b;
    }
    return out;
  }

  // ---- cover -------------------------------------------------------------------------------------
  /** Where someone using `slot` shoots from: out[0] hidden head position, out[1] firing position. */
  slotPoints(slot, hidden, fire) {
    const y = slot.y || 0;
    hidden.set(slot.x, y + Math.min(slot.h - 0.12, 1.5), slot.z);
    if (slot.high) fire.set(slot.x + slot.tx * slot.side * 0.5, y + 1.5, slot.z + slot.tz * slot.side * 0.5);
    else fire.set(slot.x, y + Math.max(1.05, Math.min(1.5, slot.h + 0.32)), slot.z);
  }

  /**
   * Rate every free cover position against a threat and return the best.
   * opts: { from: {x,z}, range: [min, ideal, max], maxTravel, avoid: [{x,z}], flankDir: {x,z}|null, taken(slot) }
   */
  bestCover(threat, opts) {
    const eye = _o.set(threat.x, threat.y ?? 1.5, threat.z);
    const hid = new V3(), fire = new V3();
    const cands = [];
    // cover on the storey of whoever is asking
    const lvl = opts.level ?? this.levelOf(opts.from.y ?? 0);
    for (const s of this.slots) {
      if (s.level !== lvl) continue;
      if (s.owner && s.owner !== opts.self && s.owner.alive) continue;
      const dx = threat.x - s.x, dz = threat.z - s.z;
      const dist = Math.hypot(dx, dz);
      if (dist < opts.range[0] || dist > opts.range[2]) continue;
      const facing = (dx * s.nx + dz * s.nz) / dist;
      if (facing < 0.5) continue;
      const travel = Math.hypot(s.x - opts.from.x, s.z - opts.from.z);
      if (travel > (opts.maxTravel ?? 60)) continue;
      if (opts.filter && !opts.filter(s)) continue;
      let score = facing * 1.2 - Math.abs(dist - opts.range[1]) * 0.09 - travel * (opts.travelCost ?? 0.05);
      score += s.high ? 0.25 : s.h >= 1.0 ? 0.35 : s.h >= 0.85 ? 0.1 : -0.5;
      if (opts.avoid) {
        for (const a of opts.avoid) {
          const d = Math.hypot(a.x - s.x, a.z - s.z);
          if (d < 2.2) score -= (2.2 - d) * 0.9;
        }
      }
      if (opts.flankDir) score += ((s.x - threat.x) * opts.flankDir.x + (s.z - threat.z) * opts.flankDir.z) / Math.max(1, dist) * 1.6;
      if (opts.forward) score += (opts.forward - dist) * 0.05;
      score += Math.random() * 0.25;
      cands.push({ s, score });
    }
    cands.sort((a, b) => b.score - a.score);
    const lim = Math.min(cands.length, 10);
    for (let i = 0; i < lim; i++) {
      const s = cands[i].s;
      this.slotPoints(s, hid, fire);
      if (this.los(hid, eye)) continue; // not actually hidden
      if (!this.los(fire, eye)) continue; // cannot shoot from here
      return s;
    }
    return null;
  }

  /** Is this slot still good against a threat at `threat`? 0 = no, 1 = hidden, 2 = hidden and can fire. */
  rateSlot(slot, threat) {
    const dx = threat.x - slot.x, dz = threat.z - slot.z;
    const dist = Math.hypot(dx, dz) || 1;
    if ((dx * slot.nx + dz * slot.nz) / dist < 0.3) return 0;
    const eye = _o.set(threat.x, threat.y ?? 1.5, threat.z);
    const hid = new V3(), fire = new V3();
    this.slotPoints(slot, hid, fire);
    if (this.los(hid, eye)) return 0;
    return this.los(fire, eye) ? 2 : 1;
  }

  /** A point on the edge of the yard away from the threat and preferably out of its sight. */
  spawnPoint(threat, minDist = 20) {
    const eye = new V3(threat.x, 1.6, threat.z), p = new V3();
    let best = null, bs = -Infinity;
    for (let i = 0; i < 26; i++) {
      const edge = Math.random();
      const lim = this.half - 1.6;
      let x, z;
      if (edge < 0.5) { x = (Math.random() * 2 - 1) * lim; z = -lim; }
      else if (edge < 0.75) { x = -lim; z = (Math.random() * 1.5 - 1) * lim; }
      else { x = lim; z = (Math.random() * 1.5 - 1) * lim; }
      if (this.blockedAt(x, z)) continue;
      const d = Math.hypot(x - threat.x, z - threat.z);
      if (d < minDist) continue;
      p.set(x, 1.2, z);
      const hidden = !this.los(p, eye);
      const sc = (hidden ? 4 : 0) + Math.min(d, 34) * 0.05 + Math.random();
      if (sc > bs) { bs = sc; best = { x, z }; }
    }
    return best || { x: (Math.random() * 2 - 1) * 15, z: -this.half + 2 };
  }
}
TacWorld._uid = 0;
