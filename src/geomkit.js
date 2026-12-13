// Geometry helpers for furniture, on top of the GB builder from props.js. All sizes in metres,
// UVs written in metres / tile so shared tiling textures keep their real-world scale.
//
// Kit collects the geometry of one object (one GB per material), its colliders and its detachable
// pieces (vertex ranges + colliders that can be taken away when the piece is shot off), and builds
// the single merged mesh a Prop needs.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GB } from './props.js';
import { furnMat } from './furnmat.js';

const WHITE = [1, 1, 1];
const TAU = Math.PI * 2;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const rr = (rng, a, b) => a + (b - a) * rng();
export const pick = (rng, arr) => arr[Math.min(arr.length - 1, Math.floor(rng() * arr.length))];

/** Matrix from position and Euler angles (radians, order YXZ). */
export function mat4(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _e.set(rx, ry, rz, 'YXZ');
  _q.setFromEuler(_e);
  return new THREE.Matrix4().compose(_v.set(x, y, z), _q, _s.set(sx, sy, sz));
}

// smooth normals for the vertices from v0 on, averaging across vertices that share a position
export function smoothNormals(gb, v0 = 0, i0 = 0) {
  const P = gb.P, N = gb.N, I = gb.I;
  const acc = new Map();
  const key = (i) => Math.round(P[i * 3] * 2e4) + ',' + Math.round(P[i * 3 + 1] * 2e4) + ',' + Math.round(P[i * 3 + 2] * 2e4);
  const keys = [];
  for (let i = v0; i < gb.count; i++) {
    const k = key(i);
    keys.push(k);
    if (!acc.has(k)) acc.set(k, [0, 0, 0]);
  }
  for (let t = i0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2];
    if (a < v0 || b < v0 || c < v0) continue;
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
    const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const i of [a, b, c]) {
      const s = acc.get(keys[i - v0]);
      s[0] += nx;
      s[1] += ny;
      s[2] += nz;
    }
  }
  for (let i = v0; i < gb.count; i++) {
    const s = acc.get(keys[i - v0]);
    const l = Math.hypot(s[0], s[1], s[2]) || 1;
    N[i * 3] = s[0] / l;
    N[i * 3 + 1] = s[1] / l;
    N[i * 3 + 2] = s[2] / l;
  }
}

/**
 * Rounded box: a subdivided cube projected onto a box with radius-r edges. r = 0 gives a plain box.
 * o: { r, seg (rounding segments), sub (flat subdivisions, for bulges), tile [u,v] metres,
 *      grain (axis 0/1/2 the texture u follows; default the longest), uo, vo (uv offsets),
 *      col [r,g,b], bulge (m, faces pushed out like a cushion), bulgeFaces ('all' | list like ['+y','+z']),
 *      skip (faces left out, e.g. ['-y']), m (Matrix4 applied after) }
 */
export function rbox(gb, cx, cy, cz, sx, sy, sz, o = {}) {
  const h = [sx / 2, sy / 2, sz / 2];
  const r = Math.max(0, Math.min(o.r || 0, h[0] * 0.98, h[1] * 0.98, h[2] * 0.98));
  const seg = r > 0 ? o.seg || (r > 0.012 ? 3 : 1) : 0;
  const sub = Math.max(1, o.sub || 1);
  const tile = o.tile || [1, 1];
  const col = o.col || WHITE;
  const uo = o.uo || 0, vo = o.vo || 0;
  const grain = o.grain ?? (sx >= sy && sx >= sz ? 0 : sz >= sy ? 2 : 1);
  const bulge = o.bulge || 0;
  const bf = o.bulgeFaces || 'all';
  const skip = o.skip || null;
  const sub0 = gb.count, isub0 = gb.I.length;
  const target = o.m ? new GB() : gb;
  // coordinate samples along one axis of half-extent hh: rounding zone, flat zone, rounding zone
  const samples = (hh) => {
    const s = [];
    if (seg) for (let k = 0; k < seg; k++) s.push(-hh + (r * k) / seg);
    for (let k = 0; k <= sub; k++) s.push(-(hh - r) + (2 * (hh - r) * k) / sub);
    if (seg) for (let k = 1; k <= seg; k++) s.push(hh - r + (r * k) / seg);
    return s;
  };
  const S = [samples(h[0]), samples(h[1]), samples(h[2])];
  for (let a = 0; a < 3; a++) {
    const b = (a + 1) % 3, c = (a + 2) % 3;
    for (const sg of [-1, 1]) {
      const fk = (sg > 0 ? '+' : '-') + 'xyz'[a];
      if (skip && skip.includes(fk)) continue;
      const doBulge = bulge && (bf === 'all' || bf.includes(fk));
      const Sb = S[b], Sc = S[c];
      const base = target.count;
      for (let j = 0; j < Sc.length; j++) {
        for (let i = 0; i < Sb.length; i++) {
          const p = [0, 0, 0];
          p[a] = sg * h[a];
          p[b] = Sb[i];
          p[c] = Sc[j];
          const q = [clamp(p[0], -(h[0] - r), h[0] - r), clamp(p[1], -(h[1] - r), h[1] - r), clamp(p[2], -(h[2] - r), h[2] - r)];
          let nx = p[0] - q[0], ny = p[1] - q[1], nz = p[2] - q[2];
          let l = Math.hypot(nx, ny, nz);
          if (l < 1e-9) {
            nx = ny = nz = 0;
            if (a === 0) nx = sg;
            else if (a === 1) ny = sg;
            else nz = sg;
            l = 1;
          } else {
            nx /= l;
            ny /= l;
            nz /= l;
          }
          let px = r > 0 ? q[0] + nx * r : p[0];
          let py = r > 0 ? q[1] + ny * r : p[1];
          let pz = r > 0 ? q[2] + nz * r : p[2];
          if (r === 0) {
            nx = ny = nz = 0;
            if (a === 0) nx = sg;
            else if (a === 1) ny = sg;
            else nz = sg;
          }
          if (doBulge) {
            const ub = clamp(p[b] / Math.max(1e-6, h[b] - r), -1, 1), uc = clamp(p[c] / Math.max(1e-6, h[c] - r), -1, 1);
            const k = (1 - ub * ub) * (1 - uc * uc) * bulge;
            if (a === 0) px += sg * k;
            else if (a === 1) py += sg * k;
            else pz += sg * k;
          }
          // uv: projected along the face axis, u along the grain where possible
          const P3 = [px, py, pz];
          let ua, va;
          if (a === grain) {
            ua = b;
            va = c;
          } else {
            ua = grain;
            va = 3 - a - grain;
          }
          const u = (P3[ua] + [cx, cy, cz][ua]) / tile[0] + uo;
          const v = (P3[va] + [cx, cy, cz][va]) / tile[1] + vo;
          target.v(px + cx, py + cy, pz + cz, nx, ny, nz, u, v, col);
        }
      }
      const nb = Sb.length;
      for (let j = 0; j < Sc.length - 1; j++) {
        for (let i = 0; i < nb - 1; i++) {
          const v00 = base + j * nb + i, v10 = v00 + 1, v01 = v00 + nb, v11 = v01 + 1;
          target.quadN(v00, v10, v11, v01);
        }
      }
    }
  }
  if (bulge) smoothNormals(target, o.m ? 0 : sub0, o.m ? 0 : isub0);
  if (o.m) gb.add(target, o.m);
  return gb;
}

/**
 * Surface of revolution about +Y: pts [[r, y], ...] from bottom to top along the outside.
 * o: { segs, cx, cy, cz, tile, col, m, arc (default full turn), smooth (true: averaged normals) }
 */
export function lathe(gb, pts, o = {}) {
  const segs = o.segs || 16;
  const tile = o.tile || [1, 1];
  const col = o.col || WHITE;
  const arc = o.arc || TAU;
  const target = o.m ? new GB() : gb;
  const base0 = target.count;
  const n = pts.length;
  // profile normals per segment, averaged at shared points unless marked hard ([r, y, true])
  const sn = [], len = [0];
  for (let i = 0; i < n - 1; i++) {
    const dr = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1];
    const l = Math.hypot(dr, dy) || 1e-9;
    sn.push([dy / l, -dr / l]);
    len.push(len[i] + l);
  }
  const rows = [];
  for (let i = 0; i < n - 1; i++) {
    for (const end of [0, 1]) {
      const j = i + end;
      let nr, ny;
      const hard = pts[j][2];
      if (!hard && j > 0 && j < n - 1) {
        const a = sn[j - 1], b = sn[j];
        nr = a[0] + b[0];
        ny = a[1] + b[1];
        const l = Math.hypot(nr, ny) || 1;
        nr /= l;
        ny /= l;
      } else {
        nr = sn[i][0];
        ny = sn[i][1];
      }
      const row = [];
      for (let k = 0; k <= segs; k++) {
        const th = (k / segs) * arc;
        const c = Math.cos(th), s = Math.sin(th);
        const R = pts[j][0];
        row.push(target.v(R * c + (o.cx || 0), pts[j][1] + (o.cy || 0), R * s + (o.cz || 0), nr * c, ny, nr * s, (th * Math.max(R, 0.02)) / tile[0], len[j] / tile[1], col));
      }
      rows.push(row);
    }
  }
  for (let i = 0; i < rows.length; i += 2) {
    const A = rows[i], B = rows[i + 1];
    for (let k = 0; k < segs; k++) target.quadN(A[k], B[k], B[k + 1], A[k + 1]);
  }
  if (o.m) gb.add(target, o.m);
  return base0;
}

/** Flat disc facing up (dir = 1) or down (-1). */
export function disc(gb, cx, y, cz, r, o = {}) {
  const segs = o.segs || 16, dir = o.dir || 1, tile = o.tile || [1, 1], col = o.col || WHITE;
  const target = o.m ? new GB() : gb;
  const c = target.v(cx, y, cz, 0, dir, 0, cx / tile[0], cz / tile[1], col);
  const ring = [];
  for (let k = 0; k < segs; k++) {
    const th = (k / segs) * TAU;
    const x = cx + Math.cos(th) * r, z = cz + Math.sin(th) * r;
    ring.push(target.v(x, y, z, 0, dir, 0, x / tile[0], (-dir * z) / tile[1], col));
  }
  for (let k = 0; k < segs; k++) target.triN(c, ring[k], ring[(k + 1) % segs]);
  if (o.m) gb.add(target, o.m);
}

/** Solid cylinder (side + caps) standing on y0, axis +Y; m to turn it. r2 = top radius. */
export function cyl(gb, cx, y0, cz, r, h, o = {}) {
  const r2 = o.r2 ?? r;
  const target = o.m ? new GB() : gb;
  const p = { ...o, m: null, cx, cy: y0, cz };
  const pts = [[r, 0, true], [r2, h, true]];
  lathe(target, pts, p);
  if (o.caps !== false) {
    disc(target, cx, y0 + h, cz, r2, { ...p, dir: 1 });
    if (o.bottom !== false) disc(target, cx, y0, cz, r, { ...p, dir: -1 });
  }
  if (o.m) gb.add(target, o.m);
}

/** Append a three.js BufferGeometry (needs position + normal; uv optional), moved by m. */
export function addGeometry(gb, geo, o = {}) {
  const g = geo.index ? geo : geo;
  const P = g.getAttribute('position'), N = g.getAttribute('normal'), U = g.getAttribute('uv');
  const tile = o.tile || [1, 1], col = o.col || WHITE;
  const target = o.m ? new GB() : gb;
  const base = target.count;
  for (let i = 0; i < P.count; i++) {
    const x = P.getX(i), y = P.getY(i), z = P.getZ(i);
    let u, v;
    if (U && !o.boxUV) {
      u = U.getX(i) * (o.uvScale ? o.uvScale[0] : 1);
      v = U.getY(i) * (o.uvScale ? o.uvScale[1] : 1);
    } else {
      // box projection in metres
      const nx = Math.abs(N.getX(i)), ny = Math.abs(N.getY(i)), nz = Math.abs(N.getZ(i));
      if (ny >= nx && ny >= nz) { u = x; v = z; }
      else if (nx >= nz) { u = z; v = y; }
      else { u = x; v = y; }
      u /= tile[0];
      v /= tile[1];
    }
    target.v(x, y, z, N.getX(i), N.getY(i), N.getZ(i), u, v, col);
  }
  if (g.index) {
    const I = g.index;
    for (let i = 0; i < I.count; i++) target.I.push(I.getX(i) + base);
  } else {
    for (let i = 0; i < P.count; i++) target.I.push(i + base);
  }
  if (o.m) gb.add(target, o.m);
}

/** Round bar along a polyline of [x,y,z] points (chair frames, rails, handles). */
export function tube(gb, pts, radius, o = {}) {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])), false, o.curve || 'catmullrom', o.tension ?? 0.1);
  const g = new THREE.TubeGeometry(curve, o.segs || Math.max(4, pts.length * 6), radius, o.radial || 8, false);
  addGeometry(gb, g, { ...o, boxUV: true });
  g.dispose();
  if (o.caps !== false) {
    for (const [p, q] of [[pts[0], pts[1]], [pts[pts.length - 1], pts[pts.length - 2]]]) {
      const d = new THREE.Vector3(p[0] - q[0], p[1] - q[1], p[2] - q[2]).normalize();
      const s = new THREE.Mesh(); // only for its matrix
      s.position.set(p[0], p[1], p[2]);
      s.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
      s.updateMatrix();
      const cap = new GB();
      disc(cap, 0, 0, 0, radius, { segs: o.radial || 8, dir: 1, col: o.col });
      gb.add(cap, s.matrix);
    }
  }
}

/** Straight prism: 2D outline (x, y) extruded along z from z0 to z1, with optional bevel. */
export function prism(gb, outline, z0, z1, o = {}) {
  const shape = new THREE.Shape(outline.map((p) => new THREE.Vector2(p[0], p[1])));
  const bev = o.bevel || 0;
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(1e-4, z1 - z0 - bev * 2),
    bevelEnabled: bev > 0,
    bevelThickness: bev,
    bevelSize: bev,
    bevelSegments: o.bevelSegs || 2,
    curveSegments: o.curveSegs || 8,
  });
  g.translate(0, 0, z0 + bev);
  addGeometry(gb, g, { ...o, boxUV: true });
  g.dispose();
}

// =============================================================================================
// Kit
// =============================================================================================
export class Kit {
  constructor(rng) {
    this.rng = rng;
    this.parts = [];
    this._byKey = new Map();
    this.colliders = [];
    this.pieces = [];
    this._open = null;
  }

  /** The part (one GB, one material) for a material type + colour. */
  m(type, color = 0xffffff, opts = {}) {
    const key = type + ':' + color + ':' + (opts.key || '');
    let p = this._byKey.get(key);
    if (!p) {
      const fm = furnMat(type, color, opts);
      p = { gb: new GB(), mat: fm.mat, tile: fm.tile, type };
      this._byKey.set(key, p);
      this.parts.push(p);
    }
    return p;
  }

  /** Rounded box in part p; random texture offset so repeated boards differ. */
  box(p, cx, cy, cz, sx, sy, sz, o = {}) {
    rbox(p.gb, cx, cy, cz, sx, sy, sz, { tile: p.tile, uo: this.rng() * 7, vo: this.rng() * 5, ...o });
    return this;
  }
  lathe(p, pts, o = {}) {
    lathe(p.gb, pts, { tile: p.tile, ...o });
    return this;
  }
  cyl(p, cx, y0, cz, r, h, o = {}) {
    cyl(p.gb, cx, y0, cz, r, h, { tile: p.tile, ...o });
    return this;
  }
  tube(p, pts, radius, o = {}) {
    tube(p.gb, pts, radius, { tile: p.tile, ...o });
    return this;
  }
  prism(p, outline, z0, z1, o = {}) {
    prism(p.gb, outline, z0, z1, { tile: p.tile, ...o });
    return this;
  }
  geo(p, geometry, o = {}) {
    addGeometry(p.gb, geometry, { tile: p.tile, ...o });
    return this;
  }

  /** Collider (prop-local). Returns its index. */
  col(c) {
    this.colliders.push(c);
    if (this._open) this._open.cols.push(this.colliders.length - 1);
    return this.colliders.length - 1;
  }
  cbox(cx, cy, cz, hx, hy, hz, yaw) {
    return this.col({ s: 'box', h: [hx, hy, hz], p: [cx, cy, cz], yaw });
  }

  /**
   * A detachable piece: geometry and colliders added inside fn() belong to it.
   * meta: { kind: 'leg'|'door'|'drawer'|'book'|'glass'|'shelf'|'cushion'|..., hp, mat: break material,
   *         detach: 'chunk' (falls off as a body) | 'shatter' (shards) | 'vanish', mass, ... }
   */
  piece(name, meta, fn) {
    const pc = { name, ...meta, ranges: this.parts.map((p) => [p, p.gb.count, -1]), cols: [] };
    const prev = this._open;
    this._open = pc;
    fn();
    this._open = prev;
    // parts created inside fn() start at 0
    for (const p of this.parts) if (!pc.ranges.find((r) => r[0] === p)) pc.ranges.push([p, 0, -1]);
    for (const r of pc.ranges) r[2] = r[0].gb.count;
    pc.ranges = pc.ranges.filter((r) => r[2] > r[1]);
    if (prev) prev.cols.push(...pc.cols);
    this.pieces.push(pc);
    return pc;
  }

  /** Multiply vertex colours of everything built so far in part p by fn(x, y, z). */
  shade(p, fn, v0 = 0) {
    p.gb.shade(fn, v0);
    return this;
  }

  /**
   * Merge into one mesh. Returns { mesh, colliders, pieces, mats } where pieces carry global vertex
   * ranges [[start, end], ...] and local bounds box [cx, cy, cz, hx, hy, hz].
   */
  build({ clone = false, marks = null } = {}) {
    const geos = [], mats = [], offset = new Map();
    let total = 0;
    for (const p of this.parts) {
      if (!p.gb.count) continue;
      offset.set(p, total);
      total += p.gb.count;
      geos.push(p.gb.geometry());
      mats.push(clone ? p.mat.clone() : p.mat);
    }
    const geometry = geos.length === 1 ? geos[0] : mergeGeometries(geos, true);
    for (const g of geos) if (g !== geometry) g.dispose();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, mats.length === 1 ? mats[0] : mats);
    if (marks) mesh.userData.marks = marks;
    const P = geometry.getAttribute('position');
    const pieces = this.pieces.map((pc) => {
      const ranges = pc.ranges.filter((r) => offset.has(r[0])).map((r) => [offset.get(r[0]) + r[1], offset.get(r[0]) + r[2]]);
      const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (const [s, e] of ranges) {
        for (let i = s; i < e; i++) {
          const x = P.getX(i), y = P.getY(i), z = P.getZ(i);
          if (x < b[0]) b[0] = x;
          if (y < b[1]) b[1] = y;
          if (z < b[2]) b[2] = z;
          if (x > b[3]) b[3] = x;
          if (y > b[4]) b[4] = y;
          if (z > b[5]) b[5] = z;
        }
      }
      const { ranges: _r, ...rest } = pc;
      return { ...rest, ranges, box: [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2, (b[3] - b[0]) / 2, (b[4] - b[1]) / 2, (b[5] - b[2]) / 2] };
    });
    return { mesh, colliders: this.colliders, pieces, mats: this.parts.filter((p) => offset.has(p)).map((p) => p.mat) };
  }
}
