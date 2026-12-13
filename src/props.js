// Cover objects for the training yard: jersey barriers, concrete blocks, crates, drums, sandbags,
// pallets, tyres, pipes, wall slabs and shipping containers.
//
// Every prop is ONE mesh (merged geometry, a small material array) whose object space is the
// prop's local space: origin on the floor under the middle of the prop, +Y up, the long side
// along +X. Geometry is built at its real size (meshes are never scaled) and rests on y = 0.
// Each prop also owns one Rapier body (fixed, or dynamic and asleep) with colliders that follow
// the visible shape.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GROUPS_WORLD } from './ragdoll.js';
import { PropTex, mulberry32, WOOD_ROWS, WOOD_U_METRES, setPropTextureAnisotropy } from './proptex.js';

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
const WHITE = [1, 1, 1];
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const pick = (rng, arr) => arr[Math.min(arr.length - 1, Math.floor(rng() * arr.length))];
const rr = (rng, a, b) => a + (b - a) * rng();

// =============================================================================================
// geometry builder
// =============================================================================================
class GB {
  constructor() {
    this.P = [];
    this.N = [];
    this.U = [];
    this.C = [];
    this.I = [];
  }
  get count() {
    return this.P.length / 3;
  }
  v(x, y, z, nx, ny, nz, u, v, c = WHITE) {
    const i = this.P.length / 3;
    this.P.push(x, y, z);
    this.N.push(nx, ny, nz);
    this.U.push(u, v);
    this.C.push(c[0], c[1], c[2]);
    return i;
  }
  tri(a, b, c) {
    this.I.push(a, b, c);
  }
  quad(a, b, c, d) {
    this.I.push(a, b, c, a, c, d);
  }
  // > 0 when the triangle's winding agrees with its vertices' normals
  _facing(a, b, c) {
    const P = this.P, N = this.N;
    const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
    const ux = P[b * 3] - ax, uy = P[b * 3 + 1] - ay, uz = P[b * 3 + 2] - az;
    const vx = P[c * 3] - ax, vy = P[c * 3 + 1] - ay, vz = P[c * 3 + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    return (
      nx * (N[a * 3] + N[b * 3] + N[c * 3]) + ny * (N[a * 3 + 1] + N[b * 3 + 1] + N[c * 3 + 1]) + nz * (N[a * 3 + 2] + N[b * 3 + 2] + N[c * 3 + 2])
    );
  }
  // triangle / quad (a-b-c-d around the outline) wound to face along the vertex normals
  triN(a, b, c) {
    if (this._facing(a, b, c) < 0) this.I.push(a, c, b);
    else this.I.push(a, b, c);
  }
  quadN(a, b, c, d) {
    if (this._facing(a, b, c) + this._facing(a, c, d) < 0) this.I.push(a, c, b, a, d, c);
    else this.I.push(a, b, c, a, c, d);
  }
  // append another builder, optionally moved by a rigid transform
  add(o, m) {
    const base = this.count;
    if (m) {
      const e = m.elements;
      for (let i = 0; i < o.P.length; i += 3) {
        const x = o.P[i], y = o.P[i + 1], z = o.P[i + 2];
        this.P.push(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]);
        const nx = o.N[i], ny = o.N[i + 1], nz = o.N[i + 2];
        this.N.push(e[0] * nx + e[4] * ny + e[8] * nz, e[1] * nx + e[5] * ny + e[9] * nz, e[2] * nx + e[6] * ny + e[10] * nz);
      }
    } else {
      for (let i = 0; i < o.P.length; i++) this.P.push(o.P[i]);
      for (let i = 0; i < o.N.length; i++) this.N.push(o.N[i]);
    }
    for (let i = 0; i < o.U.length; i++) this.U.push(o.U[i]);
    for (let i = 0; i < o.C.length; i++) this.C.push(o.C[i]);
    for (let i = 0; i < o.I.length; i++) this.I.push(o.I[i] + base);
    return this;
  }
  translate(dx, dy, dz) {
    for (let i = 0; i < this.P.length; i += 3) {
      this.P[i] += dx;
      this.P[i + 1] += dy;
      this.P[i + 2] += dz;
    }
    return this;
  }
  // multiply the colour of every vertex from index v0 on by fn(x, y, z) -> scalar or [r,g,b]
  shade(fn, v0 = 0) {
    for (let i = v0; i < this.count; i++) {
      const k = fn(this.P[i * 3], this.P[i * 3 + 1], this.P[i * 3 + 2]);
      if (typeof k === 'number') {
        this.C[i * 3] *= k;
        this.C[i * 3 + 1] *= k;
        this.C[i * 3 + 2] *= k;
      } else {
        this.C[i * 3] *= k[0];
        this.C[i * 3 + 1] *= k[1];
        this.C[i * 3 + 2] *= k[2];
      }
    }
    return this;
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.U, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.C, 3));
    g.setIndex(this.I);
    return g;
  }
}

// Recompute the normals of the vertices from v0 on (triangles from index i0 on) as smooth
// normals, averaging across vertices that share a position (so seams between patches vanish).
function smoothNormals(gb, v0, i0) {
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

// ---- UV helpers ------------------------------------------------------------------------------
// Box projection at world scale: u runs to the viewer's right and v up when the face is seen
// from outside (top faces are read looking down with -Z up the page).
const boxUV = (tile, ou = 0, ov = 0, cx = 0, cy = 0, cz = 0) => (a, s, x, y, z) => {
  x += cx;
  y += cy;
  z += cz;
  if (a === 0) return [(-s * z) / tile + ou, y / tile + ov];
  if (a === 1) return [x / tile + ou, (-s * z) / tile + ov];
  return [(s * x) / tile + ou, y / tile + ov];
};

// Map a board onto one randomly chosen board row of the wood texture, grain along axis L.
function woodUV(rng, L, size) {
  const row = Math.floor(rng() * WOOD_ROWS) % WOOD_ROWS;
  const u0 = rng();
  const flip = rng() < 0.5 ? -1 : 1;
  const vflip = rng() < 0.5 ? -1 : 1;
  return (a, s, x, y, z) => {
    const p = [x, y, z];
    if (a === L) {
      // end grain: a small patch from the middle of the row
      const b = (L + 1) % 3, d = (L + 2) % 3;
      return [u0 + (p[b] * 0.5) / WOOD_U_METRES, (row + 0.5 + clamp(p[d] / 0.125, -0.4, 0.4) * 0.5) / WOOD_ROWS];
    }
    const w = 3 - a - L; // the axis across the face
    const frac = Math.min(1, size[w] / 0.125) * 0.97; // narrow edges only use part of the board
    const t = clamp(p[w] / size[w], -0.5, 0.5) * vflip;
    return [u0 + (flip * p[L]) / WOOD_U_METRES, (row + 0.5 + t * frac) / WOOD_ROWS];
  };
}

// ---- primitives --------------------------------------------------------------------------------
// Box with chamfered edges. Chamfer strips keep the normals of the faces they join, so the
// edge shades as if it were rounded. uvFn(axis, sign, x, y, z) gets coordinates relative to the
// box centre. `own` (optional) lists the axes whose faces own the edge strips' UVs, first wins.
function addBox(gb, cx, cy, cz, sx, sy, sz, ch, uvFn, col = WHITE, own) {
  const c = [cx, cy, cz];
  const h = [sx / 2, sy / 2, sz / 2];
  ch = Math.max(0, Math.min(ch, h[0] * 0.9, h[1] * 0.9, h[2] * 0.9));
  const area = (a) => h[(a + 1) % 3] * h[(a + 2) % 3];
  const pr = own || [0, 1, 2].sort((a, b) => area(b) - area(a));
  const rank = (a) => pr.indexOf(a);
  // the vertex at corner sg lying on the face perpendicular to axis a; UVs projected along uvA
  const emit = (sg, a, uvA) => {
    const p = [0, 0, 0];
    for (let k = 0; k < 3; k++) p[k] = sg[k] * (k === a ? h[k] : h[k] - ch);
    const n = [0, 0, 0];
    n[a] = sg[a];
    const uv = uvFn(uvA, sg[uvA], p[0], p[1], p[2]);
    return gb.v(p[0] + c[0], p[1] + c[1], p[2] + c[2], n[0], n[1], n[2], uv[0], uv[1], col);
  };
  for (let a = 0; a < 3; a++) {
    const b = (a + 1) % 3, d = (a + 2) % 3;
    for (const s of [-1, 1]) {
      const q = [];
      for (const [sb, sd] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const sg = [0, 0, 0];
        sg[a] = s;
        sg[b] = sb;
        sg[d] = sd;
        q.push(emit(sg, a, a));
      }
      gb.quadN(q[0], q[1], q[2], q[3]);
    }
  }
  if (ch <= 1e-6) return;
  for (let e = 0; e < 3; e++) {
    const a = (e + 1) % 3, b = (e + 2) % 3;
    const owner = rank(a) < rank(b) ? a : b;
    for (const sa of [-1, 1]) {
      for (const sb of [-1, 1]) {
        const A = [], B = [];
        for (const se of [-1, 1]) {
          const sg = [0, 0, 0];
          sg[e] = se;
          sg[a] = sa;
          sg[b] = sb;
          A.push(emit(sg, a, owner));
          B.push(emit(sg, b, owner));
        }
        gb.quadN(A[0], A[1], B[1], B[0]);
      }
    }
  }
  for (const sx_ of [-1, 1]) for (const sy_ of [-1, 1]) for (const sz_ of [-1, 1]) {
    const sg = [sx_, sy_, sz_];
    gb.triN(emit(sg, 0, pr[0]), emit(sg, 1, pr[0]), emit(sg, 2, pr[0]));
  }
}

// A board: chamfered box textured as a single piece of timber with the grain along axis L.
function addBoard(gb, rng, cx, cy, cz, sx, sy, sz, L, ch = 0.003, col = WHITE) {
  addBox(gb, cx, cy, cz, sx, sy, sz, ch, woodUV(rng, L, [sx, sy, sz]), col);
}

// Sweep a 2D outline along a straight axis.
//   pts    [[a, b, hard?], ...] outline in the (a, b) plane
//   F      { o, a, b, t }: world = o + a*A + b*B + t*T (orthonormal axes)
//   closed polygon with end caps (default), or an open strip (visible side: to the right of the
//          direction of travel with a to the right and b up; `flip` swaps it)
//   bevel0 / bevel1: chamfer the cap edges at t0 / t1 by this much
function addExtrude(gb, pts, t0, t1, F, o = {}) {
  const { closed = true, cap0 = closed, cap1 = closed, bevel0 = 0, bevel1 = 0, tile = 1, uo = 0, vo = 0, col = WHITE, flip = false, uvSwap = false } = o;
  const n = pts.length;
  const ns = closed ? n : n - 1;
  let orient = flip ? -1 : 1;
  if (closed) {
    let area = 0;
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      area += p[0] * q[1] - q[0] * p[1];
    }
    orient = area >= 0 ? 1 : -1;
  }
  const sn = [], len = [0];
  for (let i = 0; i < ns; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    const da = q[0] - p[0], db = q[1] - p[1];
    const l = Math.hypot(da, db) || 1e-9;
    sn.push([(db / l) * orient, (-da / l) * orient]);
    len.push(len[i] + l);
  }
  const avg = (i, j) => {
    const x = sn[i][0] + sn[j][0], y = sn[i][1] + sn[j][1];
    const l = Math.hypot(x, y) || 1;
    return [x / l, y / l];
  };
  // normal at outline vertex j as used by segment i
  const vn = (i, j) => {
    if (pts[j][2]) return sn[i];
    const prev = j - 1, cur = j;
    if (closed) return avg((prev + n) % n, cur % n);
    if (prev < 0 || cur >= ns) return sn[i];
    return avg(prev, cur);
  };
  const W = (a, b, t) => [F.o[0] + F.a[0] * a + F.b[0] * b + F.t[0] * t, F.o[1] + F.a[1] * a + F.b[1] * b + F.t[1] * t, F.o[2] + F.a[2] * a + F.b[2] * b + F.t[2] * t];
  const Dn = (na, nb, nt) => [F.a[0] * na + F.b[0] * nb + F.t[0] * nt, F.a[1] * na + F.b[1] * nb + F.t[1] * nt, F.a[2] * na + F.b[2] * nb + F.t[2] * nt];
  const put = (a, b, t, na, nb, nt, s) => {
    const p = W(a, b, t), d = Dn(na, nb, nt);
    const u = uvSwap ? s / tile + uo : t / tile + uo;
    const v = uvSwap ? t / tile + vo : s / tile + vo;
    return gb.v(p[0], p[1], p[2], d[0], d[1], d[2], u, v, col);
  };
  const ta = t0 + bevel0, tb = t1 - bevel1;
  // inset outline for the bevelled caps
  const inset = (bev) =>
    pts.map((p, j) => {
      const m = closed ? avg((j - 1 + n) % n, j % n) : sn[Math.min(j, ns - 1)];
      return [p[0] - m[0] * bev, p[1] - m[1] * bev];
    });
  const in0 = bevel0 > 0 ? inset(bevel0) : null;
  const in1 = bevel1 > 0 ? inset(bevel1) : null;
  for (let i = 0; i < ns; i++) {
    const j = (i + 1) % n;
    const p = pts[i], q = pts[j];
    const nA = vn(i, i), nB = vn(i, i + 1 === n && closed ? 0 : i + 1);
    const s0 = len[i], s1 = len[i + 1];
    gb.quadN(put(p[0], p[1], ta, nA[0], nA[1], 0, s0), put(q[0], q[1], ta, nB[0], nB[1], 0, s1), put(q[0], q[1], tb, nB[0], nB[1], 0, s1), put(p[0], p[1], tb, nA[0], nA[1], 0, s0));
    if (in0) gb.quadN(put(p[0], p[1], ta, nA[0], nA[1], 0, s0), put(q[0], q[1], ta, nB[0], nB[1], 0, s1), put(in0[j][0], in0[j][1], t0, 0, 0, -1, s1), put(in0[i][0], in0[i][1], t0, 0, 0, -1, s0));
    if (in1) gb.quadN(put(p[0], p[1], tb, nA[0], nA[1], 0, s0), put(q[0], q[1], tb, nB[0], nB[1], 0, s1), put(in1[j][0], in1[j][1], t1, 0, 0, 1, s1), put(in1[i][0], in1[i][1], t1, 0, 0, 1, s0));
  }
  if (!closed) return;
  const cap = (outline, t, dir) => {
    const contour = outline.map((p) => new THREE.Vector2(p[0], p[1]));
    const faces = THREE.ShapeUtils.triangulateShape(contour, []);
    const d = Dn(0, 0, dir);
    const idx = outline.map((p) => {
      const w = W(p[0], p[1], t);
      return gb.v(w[0], w[1], w[2], d[0], d[1], d[2], p[0] / tile + uo + 0.37, p[1] / tile + vo + 0.61, col);
    });
    for (const f of faces) gb.triN(idx[f[0]], idx[f[1]], idx[f[2]]);
  };
  if (cap0) cap(in0 || pts, t0, -1);
  if (cap1) cap(in1 || pts, t1, 1);
}
const FRAME_X = { o: [0, 0, 0], a: [0, 0, 1], b: [0, 1, 0], t: [1, 0, 0] }; // outline in (z, y), swept along x

// Surface of revolution about +Y. pts: [[r, y, hard?], ...] traced counter-clockwise in the
// (r, y) half plane (outside going up), so the normals point away from the solid.
function addLathe(gb, pts, segs, o = {}) {
  const { closed = false, repeats = 1, tile = 1, uo = 0, vo = 0, col = WHITE } = o;
  const n = pts.length;
  const ns = closed ? n : n - 1;
  const sn = [], len = [0];
  for (let i = 0; i < ns; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    const dr = q[0] - p[0], dy = q[1] - p[1];
    const l = Math.hypot(dr, dy) || 1e-9;
    sn.push([dy / l, -dr / l]);
    len.push(len[i] + l);
  }
  const avg = (i, j) => {
    const x = sn[i][0] + sn[j][0], y = sn[i][1] + sn[j][1];
    const l = Math.hypot(x, y) || 1;
    return [x / l, y / l];
  };
  const vn = (i, j) => {
    const jj = j % n;
    if (pts[jj][2]) return sn[i];
    if (closed) return avg((jj - 1 + n) % n, jj % ns);
    if (jj - 1 < 0 || jj >= ns) return sn[i];
    return avg(jj - 1, jj);
  };
  for (let i = 0; i < ns; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    const nA = vn(i, i), nB = vn(i, i + 1);
    const rowA = [], rowB = [];
    for (let k = 0; k <= segs; k++) {
      const th = (k / segs) * TAU;
      const c = Math.cos(th), s = Math.sin(th);
      const u = uo + (repeats * k) / segs;
      rowA.push(gb.v(p[0] * c, p[1], p[0] * s, nA[0] * c, nA[1], nA[0] * s, u, vo + len[i] / tile, col));
      rowB.push(gb.v(q[0] * c, q[1], q[0] * s, nB[0] * c, nB[1], nB[0] * s, u, vo + len[i + 1] / tile, col));
    }
    for (let k = 0; k < segs; k++) gb.quadN(rowA[k], rowB[k], rowB[k + 1], rowA[k + 1]);
  }
}

// flat disc (dir = +1 faces up, -1 down) with planar UVs
function addDisc(gb, cx, y, cz, r, segs, dir, tile = 1, uo = 0, vo = 0, col = WHITE) {
  const c = gb.v(cx, y, cz, 0, dir, 0, uo, vo, col);
  const ring = [];
  for (let k = 0; k < segs; k++) {
    const th = (k / segs) * TAU;
    const x = Math.cos(th) * r, z = Math.sin(th) * r;
    ring.push(gb.v(cx + x, y, cz + z, 0, dir, 0, uo + x / tile, vo + (-dir * z) / tile, col));
  }
  for (let k = 0; k < segs; k++) gb.triN(c, ring[k], ring[(k + 1) % segs]);
}

// short solid cylinder standing on y0 (side + top cap)
function addStud(gb, cx, y0, cz, r, h, segs, col = WHITE, tile = 0.5) {
  const t = new GB();
  addLathe(t, [[r, 0, true], [r, h, true]], segs, { repeats: 1, tile, col });
  addDisc(t, 0, h, 0, r, segs, 1, tile, 0.3, 0.3, col);
  gb.add(t.translate(cx, y0, cz));
}

// truncated square pyramid (interlock stud of a concrete block)
function addFrustum(gb, cx, y0, cz, b0, b1, h, uvFn, col = WHITE) {
  const sl = Math.hypot(h, b0 - b1);
  const ny = (b0 - b1) / sl, nh = h / sl;
  for (const [ax, sg] of [[0, 1], [0, -1], [2, 1], [2, -1]]) {
    const q = [];
    for (const [w, top] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
      const half = top ? b1 : b0;
      const px = ax === 0 ? sg * half : w * half, pz = ax === 0 ? w * half : sg * half;
      const uv = uvFn(ax, sg, px, top ? h : 0, pz);
      q.push(gb.v(cx + px, y0 + (top ? h : 0), cz + pz, ax === 0 ? sg * nh : 0, ny, ax === 2 ? sg * nh : 0, uv[0], uv[1], col));
    }
    gb.quadN(q[0], q[1], q[2], q[3]);
  }
  const q = [];
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const uv = uvFn(1, 1, sx * b1, h, sz * b1);
    q.push(gb.v(cx + sx * b1, y0 + h, cz + sz * b1, 0, 1, 0, uv[0], uv[1], col));
  }
  gb.quadN(q[0], q[1], q[2], q[3]);
}

// part of a torus (steel loops): centre line in the XY plane from angle 0 to `arc`
function addTorusArc(gb, R, r, arc, m, col = WHITE, segsT = 10, segsR = 6) {
  const t = new GB();
  const rows = [];
  for (let i = 0; i <= segsT; i++) {
    const u = (i / segsT) * arc;
    const cu = Math.cos(u), su = Math.sin(u);
    const row = [];
    for (let j = 0; j <= segsR; j++) {
      const v = (j / segsR) * TAU;
      const cv = Math.cos(v), sv = Math.sin(v);
      row.push(t.v((R + r * cv) * cu, (R + r * cv) * su, r * sv, cv * cu, cv * su, sv, (u * R) / 0.25, j / segsR, col));
    }
    rows.push(row);
  }
  for (let i = 0; i < segsT; i++) for (let j = 0; j < segsR; j++) t.quadN(rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1]);
  gb.add(t, m);
}

// ---- stencil decals ----------------------------------------------------------------------------
const PAINT_WHITE = [0.86, 0.85, 0.8], PAINT_YELLOW = [0.78, 0.56, 0.08], PAINT_BLACK = [0.035, 0.035, 0.035], PAINT_RED = [0.5, 0.07, 0.05];
const LIFT = 0.0015;

// Flat stencil: centre c, `right` and `up` unit vectors as seen by the reader, h = letter height.
// The quad sits LIFT above the surface (its normal is right x up). Returns the width used.
function addDecal(gb, name, c, right, up, h, col, maxW = Infinity) {
  const r = PropTex.decals().rects[name];
  if (!r) return 0;
  let w = h * r.aspect;
  if (w > maxW) {
    h *= maxW / w;
    w = maxW;
  }
  const n = [right[1] * up[2] - right[2] * up[1], right[2] * up[0] - right[0] * up[2], right[0] * up[1] - right[1] * up[0]];
  const q = [];
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    q.push(
      gb.v(
        c[0] + right[0] * sx * w * 0.5 + up[0] * sy * h * 0.5 + n[0] * LIFT,
        c[1] + right[1] * sx * w * 0.5 + up[1] * sy * h * 0.5 + n[1] * LIFT,
        c[2] + right[2] * sx * w * 0.5 + up[2] * sy * h * 0.5 + n[2] * LIFT,
        n[0], n[1], n[2],
        sx < 0 ? r.u0 : r.u1,
        sy < 0 ? r.v0 : r.v1,
        col
      )
    );
  }
  gb.quadN(q[0], q[1], q[2], q[3]);
  return w;
}

// Stencil wrapped on a cylinder about +Y (radius R), centred at height y and angle th.
//   mode 'around': the text runs around the cylinder, letters upright (+Y)
//   mode 'axial+' / 'axial-': the text runs along +Y / -Y (for cylinders lying on their side)
function addDecalCyl(gb, name, R, y, th, h, col, mode = 'around', maxW = Infinity, segs = 8) {
  const r = PropTex.decals().rects[name];
  if (!r) return;
  let w = h * r.aspect;
  if (w > maxW) {
    h *= maxW / w;
    w = maxW;
  }
  const Rr = R + LIFT;
  const rows = [];
  const nu = mode === 'around' ? segs : 1, nv = mode === 'around' ? 1 : segs;
  for (let j = 0; j <= nv; j++) {
    const row = [];
    for (let i = 0; i <= nu; i++) {
      const fu = i / nu, fv = j / nv; // 0..1 along the text / up the letters
      let ang, yy;
      if (mode === 'around') {
        ang = th - ((fu - 0.5) * w) / R; // reading direction = decreasing angle
        yy = y + (fv - 0.5) * h;
      } else {
        const sgn = mode === 'axial+' ? 1 : -1;
        ang = th + (sgn * (fv - 0.5) * h) / R;
        yy = y + sgn * (fu - 0.5) * w;
      }
      const c = Math.cos(ang), s = Math.sin(ang);
      row.push(gb.v(Rr * c, yy, Rr * s, c, 0, s, r.u0 + (r.u1 - r.u0) * fu, r.v0 + (r.v1 - r.v0) * fv, col));
    }
    rows.push(row);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) gb.quadN(rows[j][i], rows[j][i + 1], rows[j + 1][i + 1], rows[j + 1][i]);
}

// =============================================================================================
// materials
// =============================================================================================
// Shader additions shared by the textured prop materials (all applied to the base colour before
// the texture is multiplied in, so surface marks painted later by SurfaceFx stay on top):
//   - vertex colours (edge wear, contact shadows, per-board tone)
//   - large-scale mottling anchored to the object, different for every instance
//   - rain streaks down vertical faces and grime creeping up from the ground
//   - painted steel only: the paint tint (material.color) is not applied where the texture's
//     alpha says the paint is gone (rust, bare scratches)
function patchPropMaterial(mat, uniforms, paintMask = false) {
  // (not a material define: MeshStandardMaterial.copy() resets `defines`, and SurfaceFx clones)
  const mask = paintMask
    ? `#ifdef USE_MAP
          diffuseColor.rgb = mix( vec3( 1.0 ), diffuseColor.rgb, texture2D( map, vMapUv ).a );
        #endif`
    : '';
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPObj;\nvarying vec3 vPNrm;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPObj = position;\nvPNrm = normal;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vPObj;\nvarying vec3 vPNrm;\nuniform vec3 uPSeed;\nuniform vec4 uPGrime;\nuniform sampler2D uPNoise;'
      )
      .replace(
        '#include <map_fragment>',
        /* glsl */ `{
        ${mask}
        #if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
          diffuseColor.rgb *= vColor.rgb;
        #endif
        vec3 pP = vPObj + uPSeed;
        vec3 pN = normalize( vPNrm );
        vec4 pA = texture2D( uPNoise, pP.xy * 0.31 + pP.z * vec2( 0.23, 0.17 ) );
        vec4 pB = texture2D( uPNoise, pP.zy * 0.11 + pP.x * vec2( 0.09, 0.13 ) + 0.5 );
        diffuseColor.rgb *= 1.0 + ( pA.r * 0.6 + pB.g * 0.4 - 0.5 ) * 2.0 * uPGrime.w;
        float pS = texture2D( uPNoise, vec2( ( pP.x + pP.z ) * 0.83, pP.y * 0.045 ) ).b;
        diffuseColor.rgb *= 1.0 - smoothstep( 0.5, 0.8, pS ) * ( 1.0 - abs( pN.y ) ) * uPGrime.z;
        float pH = vPObj.y + ( pA.g - 0.5 ) * uPGrime.x * 0.9;
        float pDirt = ( 1.0 - smoothstep( 0.0, uPGrime.x, pH ) ) * uPGrime.y;
        diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.42, 0.38, 0.33 ), pDirt );
      }
      #include <map_fragment>`
      )
      .replace('#include <color_fragment>', '');
  };
  mat.customProgramCacheKey = () => (paintMask ? 'propfx1m' : 'propfx1');
  return mat;
}

// grime = [height the dirt climbs (m), dirt strength, streak strength, mottling]
const MAT_DEFAULTS = {
  concrete: { grime: [0.3, 0.7, 0.3, 0.16], kind: 'concrete' },
  wood: { grime: [0.22, 0.55, 0.14, 0.14] },
  paint: { grime: [0.18, 0.5, 0.22, 0.1] },
  steel: { grime: [0.1, 0.3, 0.15, 0.2] },
  burlap: { grime: [0.3, 0.6, 0.12, 0.2] },
  rubber: { grime: [0.2, 0.45, 0.08, 0.2] },
};

function makeMaterial(type, { tint = 0xffffff, grime, rng = Math.random } = {}) {
  if (type === 'decal') {
    return new THREE.MeshStandardMaterial({
      map: PropTex.decals().map,
      transparent: true,
      alphaTest: 0.2, // also makes the shadow pass cut the quad down to its letters
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
      roughness: 0.82,
      metalness: 0,
      vertexColors: true,
    });
  }
  let m;
  if (type === 'concrete') {
    const t = PropTex.concrete();
    m = new THREE.MeshStandardMaterial({ map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap, roughness: 1, metalness: 0 });
  } else if (type === 'wood') {
    const t = PropTex.wood();
    m = new THREE.MeshStandardMaterial({ map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap, roughness: 1, metalness: 0 });
    m.normalScale.set(0.9, 0.9);
  } else if (type === 'paint') {
    const t = PropTex.paint();
    m = new THREE.MeshStandardMaterial({ map: t.map, normalMap: t.normalMap, roughnessMap: t.ormMap, metalnessMap: t.ormMap, roughness: 1, metalness: 1 });
  } else if (type === 'steel') {
    // bare / galvanised fittings: no albedo texture, the vertex colour says zinc, rust or black
    const t = PropTex.paint();
    m = new THREE.MeshStandardMaterial({ normalMap: t.normalMap, roughnessMap: PropTex.concrete().roughnessMap, roughness: 0.62, metalness: 0.85 });
    m.normalScale.set(0.6, 0.6);
  } else if (type === 'burlap') {
    const t = PropTex.burlap();
    m = new THREE.MeshStandardMaterial({ map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap, roughness: 1, metalness: 0 });
    m.normalScale.set(1.2, 1.2);
  } else if (type === 'rubber') {
    const t = PropTex.rubber();
    m = new THREE.MeshStandardMaterial({ map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap, roughness: 1, metalness: 0 });
  } else throw new Error('props: unknown material ' + type);
  m.vertexColors = true;
  m.color.set(tint);
  const g = grime || MAT_DEFAULTS[type].grime;
  patchPropMaterial(
    m,
    {
      uPSeed: { value: new THREE.Vector3(rng() * 40, rng() * 40, rng() * 40) },
      uPGrime: { value: new THREE.Vector4(g[0], g[1], g[2], g[3]) },
      uPNoise: { value: PropTex.noise() },
    },
    type === 'paint'
  );
  return m;
}

// a colour (hex, sRGB) nudged in brightness and warmth so no two instances match
function varyTint(rng, hex, amount = 0.08, warm = 0.03) {
  const c = new THREE.Color(hex);
  const k = 1 + (rng() - 0.5) * 2 * amount;
  const w = (rng() - 0.5) * 2 * warm;
  c.r = clamp(c.r * k * (1 + w), 0, 1);
  c.g = clamp(c.g * k, 0, 1);
  c.b = clamp(c.b * k * (1 - w), 0, 1);
  return c;
}

// =============================================================================================
// prop blueprints
// =============================================================================================
// A builder returns { parts: [{ gb, mat, tint?, grime? }], colliders: [...], and the Prop fields }.
// Collider descriptions (prop-local): { s: 'box', h: [hx,hy,hz], p: [x,y,z], yaw? }
//                                     { s: 'cyl', hh, r, p }          (axis +Y)
//                                     { s: 'hull', pts: [x,y,z, ...] }

const CONCRETE_TINTS = [0xe9e6df, 0xdcdad4, 0xd6d2c8, 0xe2ddd2, 0xcfd0cf];

// ---- New Jersey barrier: 3.0 m long, 0.81 m tall, 0.61 m base, 0.154 m top --------------------
const JERSEY_LEN = 3.0;
export const JERSEY_PITCH = 3.07; // centre to centre in a pinned run
function buildJersey(rng, o = {}) {
  const conc = new GB(), steel = new GB(), decal = new GB();
  const T = 2, uo = rng() * 3, vo = rng() * 3;
  // right half of the profile in (z, y), bottom to top: 75 mm reveal, 55 degree slope with a
  // rounded transition into the 84 degree upper face, 15 mm chamfer at the top
  const half = [
    [0.305, 0, 1], [0.305, 0.075, 1], [0.1556, 0.289, 0], [0.1329, 0.3322, 0], [0.1218, 0.3797, 0], [0.0786, 0.795, 1], [0.062, 0.81, 1],
  ];
  const mirror = (h) => h.concat(h.map((p) => [-p[0], p[1], p[2]]).reverse());
  const full = mirror(half);
  const slot = mirror(half.slice(1)); // the same outline without the reveal: used above the fork slots
  const hl = JERSEY_LEN / 2;
  const s0 = 0.45, s1 = 1.05; // slots span |x| in [0.45, 1.05]
  const opt = { tile: T, uo, vo };
  addExtrude(conc, full, -hl, -s1, FRAME_X, { ...opt, cap1: false, bevel0: 0.014 });
  addExtrude(conc, slot, -s1, -s0, FRAME_X, { ...opt, cap0: false, cap1: false });
  addExtrude(conc, full, -s0, s0, FRAME_X, { ...opt, cap0: false, cap1: false });
  addExtrude(conc, slot, s0, s1, FRAME_X, { ...opt, cap0: false, cap1: false });
  addExtrude(conc, full, s1, hl, FRAME_X, { ...opt, cap0: false, bevel1: 0.014 });
  // the feet's faces inside the slots
  const dark = [0.62, 0.6, 0.58];
  for (const [x, nx] of [[-s1, 1], [-s0, -1], [s0, 1], [s1, -1]]) {
    const q = [[-0.305, 0], [0.305, 0], [0.305, 0.075], [-0.305, 0.075]].map(([z, y]) => conc.v(x, y, z, nx, 0, 0, z / T + uo, y / T + vo + 0.2, dark));
    conc.quadN(q[0], q[1], q[2], q[3]);
  }
  // pin-and-loop connectors: two rebar loops at each end, heights staggered so neighbours interleave
  const rust = [0.34, 0.2, 0.14];
  const mPlus = new THREE.Matrix4().set(0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1); // torus XY plane -> XZ plane, bulging +X
  for (const [end, ys] of [[1, [0.25, 0.55]], [-1, [0.282, 0.582]]]) {
    for (const y of ys) {
      const m = new THREE.Matrix4().makeTranslation(end * (hl - 0.004), y, 0);
      if (end < 0) m.multiply(new THREE.Matrix4().makeRotationY(Math.PI));
      m.multiply(mPlus);
      addTorusArc(steel, 0.05, 0.008, Math.PI, m, rust, 10, 6);
    }
  }
  // lane number stencilled on both upper faces
  if (o.mark !== false) {
    const name = o.mark || pick(rng, ['07', '12', '24', 'A4', 'C9', 'B-3']);
    const col = pick(rng, [PAINT_YELLOW, PAINT_WHITE, PAINT_BLACK]);
    const x = (rng() < 0.5 ? -1 : 1) * rr(rng, 0.55, 0.95);
    addDecal(decal, name, [x, 0.585, 0.1003], [1, 0, 0], [0, 0.9946, -0.1035], 0.27, col);
    addDecal(decal, name, [-x, 0.585, -0.1003], [-1, 0, 0], [0, 0.9946, 0.1035], 0.27, col);
  }
  const hull = (pts) => {
    const out = [];
    for (const x of [-hl, hl]) for (const [z, y] of pts) out.push(x, y, z, x, y, -z);
    return out;
  };
  return {
    kind: 'jersey', material: 'concrete', dynamic: false, mass: 1830, penetrable: false, pen: 0,
    hx: hl, hz: 0.305, height: 0.81, friction: 0.8, restitution: 0.05,
    parts: [
      { gb: conc, mat: 'concrete', tint: varyTint(rng, pick(rng, CONCRETE_TINTS), 0.07), grime: [0.34, 0.75, 0.34, 0.17] },
      { gb: steel, mat: 'steel' },
      { gb: decal, mat: 'decal' },
    ],
    colliders: [
      { s: 'hull', pts: hull([[0.305, 0], [0.305, 0.075], [0.127, 0.33]]) },
      { s: 'hull', pts: hull([[0.127, 0.33], [0.077, 0.81]]) },
    ],
  };
}

// ---- interlocking concrete block: 1.5 x 0.75 x 0.75 m, two studs, lifting loop -----------------
export const BLOCK_H = 0.75;
function buildBlock(rng, o = {}) {
  const conc = new GB(), steel = new GB(), decal = new GB();
  const W = 1.5, H = BLOCK_H, D = 0.75;
  const uv = boxUV(2, rng() * 3, rng() * 3);
  addBox(conc, 0, H / 2, 0, W, H, D, 0.028, uv);
  for (const sx of [-1, 1]) addFrustum(conc, sx * 0.375, H, 0, 0.15, 0.115, 0.09, uv, [0.95, 0.95, 0.95]);
  // cast-in wire rope lifting loop between the studs
  addTorusArc(steel, 0.055, 0.008, Math.PI, new THREE.Matrix4().makeTranslation(0, H - 0.004, 0), [0.3, 0.27, 0.25], 10, 6);
  if (o.mark !== false && rng() < 0.75) {
    const s = rng() < 0.5 ? 1 : -1;
    addDecal(decal, '2.0 T', [s * rr(rng, -0.3, 0.3), rr(rng, 0.3, 0.5), s * D / 2], [s, 0, 0], [0, 1, 0], 0.13, pick(rng, [PAINT_BLACK, PAINT_RED, PAINT_WHITE]));
  }
  return {
    kind: 'block', material: 'concrete', dynamic: false, mass: 2025, penetrable: false, pen: 0,
    hx: W / 2, hz: D / 2, height: H + 0.09, friction: 0.8, restitution: 0.05,
    parts: [
      { gb: conc, mat: 'concrete', tint: varyTint(rng, pick(rng, CONCRETE_TINTS), 0.09), grime: [0.26, 0.6, 0.3, 0.18] },
      { gb: steel, mat: 'steel' },
      { gb: decal, mat: 'decal' },
    ],
    colliders: [
      { s: 'box', h: [W / 2, H / 2, D / 2], p: [0, H / 2, 0] },
      { s: 'box', h: [0.13, 0.045, 0.13], p: [-0.375, H + 0.045, 0] },
      { s: 'box', h: [0.13, 0.045, 0.13], p: [0.375, H + 0.045, 0] },
    ],
  };
}

// ---- precast wall slab (inverted T): 2.0 m wide, 2.4 m tall, 1.3 m foot ---------------------------
export const SLAB_PITCH = 2.03;
function buildSlab(rng, o = {}) {
  const conc = new GB(), steel = new GB(), decal = new GB();
  const W = 2.0, H = 2.4;
  const half = [[0.65, 0, 1], [0.65, 0.16, 1], [0.62, 0.19, 1], [0.27, 0.215, 1], [0.125, 0.36, 1], [0.085, 2.385, 1], [0.07, 2.4, 1]];
  const outline = half.concat(half.map((p) => [-p[0], p[1], 1]).reverse());
  addExtrude(conc, outline, -W / 2, W / 2, FRAME_X, { tile: 2, uo: rng() * 3, vo: rng() * 3, bevel0: 0.014, bevel1: 0.014 });
  // lifting anchors on the top edge
  for (const x of [-0.6, 0.6]) addTorusArc(steel, 0.045, 0.008, Math.PI, new THREE.Matrix4().makeTranslation(x, H - 0.004, 0), [0.32, 0.22, 0.17], 10, 6);
  const name = o.mark || pick(rng, ['A4', 'C9', 'B-3', '07', '12']);
  const col = pick(rng, [PAINT_BLACK, PAINT_YELLOW, PAINT_WHITE]);
  // the stem leans 1 degree: z = 0.125 - (y - 0.36) * 0.01975
  const zAt = (y) => 0.125 - (y - 0.36) * 0.019753;
  const up = [0, 0.99980, -0.019749];
  addDecal(decal, name, [rr(rng, -0.35, 0.35), 1.72, zAt(1.72)], [1, 0, 0], up, 0.4, col);
  addDecal(decal, 'KEEP CLEAR', [rr(rng, -0.2, 0.2), 1.18, -zAt(1.18)], [-1, 0, 0], [0, up[1], -up[2]], 0.15, col, 1.6);
  const stem = [];
  for (const x of [-W / 2, W / 2]) for (const [z, y] of [[0.125, 0.2], [0.07, 2.4]]) stem.push(x, y, z, x, y, -z);
  return {
    kind: 'slab', material: 'concrete', dynamic: false, mass: 3300, penetrable: false, pen: 0,
    hx: W / 2, hz: 0.65, height: H, friction: 0.8, restitution: 0.05,
    parts: [
      { gb: conc, mat: 'concrete', tint: varyTint(rng, pick(rng, CONCRETE_TINTS), 0.07), grime: [0.4, 0.75, 0.5, 0.18] },
      { gb: steel, mat: 'steel' },
      { gb: decal, mat: 'decal' },
    ],
    colliders: [
      { s: 'box', h: [W / 2, 0.1, 0.65], p: [0, 0.1, 0] },
      { s: 'hull', pts: stem },
    ],
  };
}

// ---- concrete pipe section lying on its side: 2.4 m long, 1.44 m outside, 1.2 m bore -------------
function buildPipe(rng, o = {}) {
  const conc = new GB(), wood = new GB(), decal = new GB();
  const Ro = 0.72, Ri = 0.6, hl = 1.2;
  // outline in (r, axial), counter-clockwise: outside, spigot step, end, bore, socket rebate
  const prof = [
    [0.708, -hl, 1], [Ro, -hl + 0.012, 1], [Ro, hl - 0.09, 1], [0.668, hl - 0.09, 1], [0.668, hl - 0.008, 1], [0.66, hl, 1],
    [0.608, hl, 1], [Ri, hl - 0.008, 1], [Ri, -hl + 0.09, 1], [0.672, -hl + 0.09, 1], [0.672, -hl, 1],
  ];
  const lathe = new GB(), ldecal = new GB();
  addLathe(lathe, prof, 40, { closed: true, repeats: 2, tile: 2, uo: rng(), vo: rng() });
  // darker inside the bore
  lathe.shade((x, y, z) => (Math.hypot(x, z) < 0.64 ? 0.6 : 1));
  const col = pick(rng, [PAINT_BLACK, PAINT_WHITE, PAINT_YELLOW]);
  // lathe frame -> prop frame: (x, y, z) -> (y, -x, z), so text on the +Z side sits at 135 degrees
  addDecalCyl(ldecal, 'DN 1200', Ro, rr(rng, -0.4, 0.4), 140 * DEG, 0.2, col, 'axial+');
  addDecalCyl(ldecal, pick(rng, ['07', '12', '24']), Ro, rr(rng, -0.6, 0.6), 222 * DEG, 0.26, col, 'axial-');
  const m = new THREE.Matrix4().set(0, 1, 0, 0, -1, 0, 0, Ro, 0, 0, 1, 0, 0, 0, 0, 1);
  conc.add(lathe, m);
  decal.add(ldecal, m);
  // timber wedges stop it rolling (the slope is tangent to the pipe 0.36 m off the centre line)
  for (const x of [-0.78, 0.78]) {
    for (const s of [-1, 1]) {
      const tri = [[s * 0.197, 0, 1], [s * 0.524, 0, 1], [s * 0.524, 0.189, 1]];
      addExtrude(wood, tri, x - 0.08, x + 0.08, FRAME_X, { tile: 1, uo: rng(), vo: (Math.floor(rng() * WOOD_ROWS) + 0.2) / WOOD_ROWS, uvSwap: false });
    }
  }
  // colliders: a ring of 24 convex wedges, so the bore stays open
  const colliders = [];
  const NS = 24, ro = Ro, ri = Ri / Math.cos(Math.PI / NS);
  for (let k = 0; k < NS; k++) {
    const pts = [];
    for (const a of [(k / NS) * TAU, ((k + 1) / NS) * TAU]) {
      for (const r of [ri, ro]) for (const ax of [-hl, hl]) pts.push(ax, Ro - r * Math.cos(a), r * Math.sin(a));
    }
    colliders.push({ s: 'hull', pts });
  }
  for (const x of [-0.78, 0.78]) for (const s of [-1, 1]) colliders.push({ s: 'hull', pts: [x - 0.08, 0, s * 0.197, x + 0.08, 0, s * 0.197, x - 0.08, 0, s * 0.524, x + 0.08, 0, s * 0.524, x - 0.08, 0.189, s * 0.524, x + 0.08, 0.189, s * 0.524] });
  return {
    kind: 'pipe', material: 'concrete', dynamic: false, mass: 2870, penetrable: false, pen: 0,
    hx: hl, hz: Ro, height: Ro * 2, friction: 0.8, restitution: 0.05,
    parts: [
      { gb: conc, mat: 'concrete', tint: varyTint(rng, pick(rng, CONCRETE_TINTS), 0.07), grime: [0.3, 0.7, 0.2, 0.2] },
      { gb: wood, mat: 'wood', tint: varyTint(rng, 0xb9a88f, 0.1) },
      { gb: decal, mat: 'decal' },
    ],
    colliders,
  };
}

// ---- wooden shipping crates ----------------------------------------------------------------------
const CRATE_SIZES = {
  L: { W: 1.2, H: 1.0, D: 1.0, tb: 0.022, wb: 0.085, hs: 0.07, pw: 0.128, mass: 85 },
  M: { W: 0.9, H: 0.75, D: 0.75, tb: 0.02, wb: 0.07, hs: 0.055, pw: 0.125, mass: 46 },
  S: { W: 0.6, H: 0.45, D: 0.45, tb: 0.016, wb: 0.05, hs: 0, pw: 0.1, mass: 16 },
};
const CRATE_TINTS = [0xd9c7a6, 0xcdb894, 0xe0d2b8, 0xc4b59c, 0xd2bd98];
function buildCrate(rng, o = {}) {
  const size = o.size || 'M';
  const S = CRATE_SIZES[size];
  const { W, H, D, tb, wb, hs, pw } = S;
  const tp = 0.018, gap = 0.003;
  const wood = new GB(), decal = new GB();
  const bx = W / 2 - tb, bz = D / 2 - tb, y0 = hs, y1 = H - tb, bh = y1 - y0, ym = (y0 + y1) / 2;
  const tone = () => {
    const k = rr(rng, 0.84, 1.05);
    return [k, k * rr(rng, 0.97, 1.0), k * rr(rng, 0.93, 1.0)];
  };
  const batten = () => {
    const k = rr(rng, 0.78, 0.98);
    return [k, k * 0.97, k * 0.93];
  };
  // dark liner so the gaps between the boards read as shadow
  addBox(wood, 0, ym, 0, 2 * bx - tp, bh - tp, 2 * bz - tp, 0, boxUV(1), [0.09, 0.08, 0.07]);
  // sheathing: horizontal boards on the four sides, boards along x on top and bottom
  const nr = Math.max(2, Math.round(bh / pw)), ph = bh / nr;
  for (let k = 0; k < nr; k++) {
    const y = y0 + (k + 0.5) * ph;
    for (const s of [-1, 1]) {
      addBoard(wood, rng, 0, y, s * (bz - tp / 2), 2 * bx, ph - gap, tp, 0, 0.003, tone());
      addBoard(wood, rng, s * (bx - tp / 2), y, 0, tp, ph - gap, 2 * bz - 2 * tp, 2, 0.003, tone());
    }
  }
  const nt = Math.max(2, Math.round((2 * bz) / pw)), pd = (2 * bz) / nt;
  for (let k = 0; k < nt; k++) {
    const z = -bz + (k + 0.5) * pd;
    addBoard(wood, rng, 0, y1 - tp / 2, z, 2 * bx, tp, pd - gap, 0, 0.003, tone());
    addBoard(wood, rng, 0, y0 + tp / 2, z, 2 * bx, tp, pd - gap, 0, 0.003, tone());
  }
  // battens framing the +-Z faces (their uprights cover the corners)
  const zx = bx + tb - wb; // inner edge of the uprights
  for (const s of [-1, 1]) {
    const zc = s * (bz + tb / 2);
    for (const sx of [-1, 1]) addBoard(wood, rng, sx * (bx + tb - wb / 2), ym, zc, wb, bh, tb, 1, 0.004, batten());
    addBoard(wood, rng, 0, y1 - wb / 2, zc, 2 * zx, wb, tb, 0, 0.004, batten());
    addBoard(wood, rng, 0, y0 + wb / 2, zc, 2 * zx, wb, tb, 0, 0.004, batten());
    if (size === 'L') {
      // diagonal brace, a few millimetres thinner so it tucks under the frame
      const dx = 2 * zx, dy = bh - 2 * wb;
      const t = new GB();
      addBoard(t, rng, 0, 0, 0, Math.hypot(dx, dy) + wb * 0.5, wb, tb - 0.004, 0, 0.004, batten());
      wood.add(t, new THREE.Matrix4().makeRotationZ(s * Math.atan2(dy, dx)).setPosition(0, ym, s * (bz + (tb - 0.004) / 2)));
    } else if (size === 'M') {
      addBoard(wood, rng, 0, ym, s * (bz + (tb - 0.003) / 2), wb, bh - 2 * wb, tb - 0.003, 1, 0.004, batten());
    }
  }
  // battens on the +-X faces, between the corner uprights
  for (const s of [-1, 1]) {
    const xc = s * (bx + tb / 2);
    for (const sz of [-1, 1]) addBoard(wood, rng, xc, ym, sz * (bz - wb / 2), tb, bh, wb, 1, 0.004, batten());
    addBoard(wood, rng, xc, y1 - wb / 2, 0, tb, wb, 2 * (bz - wb), 2, 0.004, batten());
    addBoard(wood, rng, xc, y0 + wb / 2, 0, tb, wb, 2 * (bz - wb), 2, 0.004, batten());
  }
  // lid cleats and skids run front to back
  const xs = size === 'L' ? [-1, 0, 1] : [-1, 1];
  for (const k of xs) addBoard(wood, rng, k * (bx - wb * 0.75), y1 + tb / 2, 0, wb, tb, D, 2, 0.004, batten());
  if (hs > 0) for (const k of xs) addBoard(wood, rng, k * (bx - 0.085), hs / 2, 0, 0.09, hs, D, 2, 0.006, batten());
  // contact shadow under the lid cleats / at the bottom is left to the shader's ground grime

  // stencils on the boards between the battens
  const ink = pick(rng, [PAINT_BLACK, PAINT_BLACK, [0.2, 0.05, 0.04], [0.05, 0.08, 0.2]]);
  const freeX = 2 * (bz - wb) - 0.06; // on the +-X faces
  if (size !== 'S') {
    const s = rng() < 0.5 ? 1 : -1;
    const name = pick(rng, ['FRAGILE', 'LOT 47-B', 'HANDLE WITH CARE', 'THIS SIDE UP ^^']);
    const hh = size === 'L' ? 0.11 : 0.085;
    addDecal(decal, name, [s * bx, ym + rr(rng, 0.0, 0.12), 0], [0, 0, -s], [0, 1, 0], hh, ink, freeX);
    addDecal(decal, pick(rng, ['07', '12', '24', 'A4', 'C9']), [-s * bx, ym - rr(rng, 0.0, 0.1), rr(rng, -0.1, 0.1)], [0, 0, s], [0, 1, 0], hh * 1.7, ink, freeX);
    const cleat = bx - wb * 0.75; // centre line of the outer lid cleats
    if (size === 'L') addDecal(decal, 'NO STEP', [(rng() < 0.5 ? -1 : 1) * cleat * 0.5, y1, rr(rng, -0.15, 0.15)], [1, 0, 0], [0, 0, -1], 0.06, ink, cleat - wb - 0.04);
    else addDecal(decal, 'NO STEP', [rr(rng, -0.05, 0.05), y1, rr(rng, -0.1, 0.1)], [1, 0, 0], [0, 0, -1], 0.07, ink, 2 * cleat - wb - 0.04);
  } else {
    const s = rng() < 0.5 ? 1 : -1;
    addDecal(decal, pick(rng, ['LOT 47-B', 'FRAGILE']), [0, ym, s * bz], [s, 0, 0], [0, 1, 0], 0.06, ink, 2 * zx - 0.04);
  }
  return {
    kind: 'crate' + size, material: 'wood', dynamic: true, mass: S.mass, penetrable: true, pen: 0.5,
    hx: W / 2, hz: D / 2, height: H, friction: 0.62, restitution: 0.08, linDamp: 0.08, angDamp: 0.6,
    parts: [
      { gb: wood, mat: 'wood', tint: varyTint(rng, pick(rng, CRATE_TINTS), 0.1, 0.04), grime: [0.16, 0.5, 0.16, 0.13] },
      { gb: decal, mat: 'decal' },
    ],
    colliders: [{ s: 'box', h: [W / 2, H / 2, D / 2], p: [0, H / 2, 0] }],
  };
}

// ---- stack of EUR pallets (1200 x 800 x 144 each) ----------------------------------------------------
const PALLET_H = 0.1445;
function addPallet(gb, rng) {
  const grey = () => {
    const k = rr(rng, 0.72, 1.0);
    return [k, k * rr(rng, 0.97, 1.0), k * rr(rng, 0.93, 1.0)];
  };
  // bottom boards along x
  for (const [z, w] of [[-0.35, 0.1], [0, 0.145], [0.35, 0.1]]) addBoard(gb, rng, 0, 0.011, z, 1.2, 0.022, w, 0, 0.003, grey());
  // blocks
  for (const x of [-0.5275, 0, 0.5275]) for (const [z, w] of [[-0.35, 0.1], [0, 0.145], [0.35, 0.1]]) addBoard(gb, rng, x, 0.061, z, 0.145, 0.078, w, 0, 0.004, grey());
  // stringer boards across
  for (const x of [-0.5275, 0, 0.5275]) addBoard(gb, rng, x, 0.111, 0, 0.145, 0.022, 0.8, 2, 0.003, grey());
  // top deck along x
  for (const [z, w] of [[-0.3275, 0.145], [-0.16375, 0.1], [0, 0.145], [0.16375, 0.1], [0.3275, 0.145]]) addBoard(gb, rng, 0, 0.133, z, 1.2, 0.022, w, 0, 0.003, grey());
}
function buildPallets(rng, o = {}) {
  const n = o.count || 6;
  const wood = new GB();
  for (let k = 0; k < n; k++) {
    const t = new GB();
    addPallet(t, rng);
    const tint = rr(rng, 0.8, 1.05);
    t.shade(() => tint);
    const yaw = k === 0 ? 0 : rr(rng, -1.6, 1.6) * DEG;
    const dx = k === 0 ? 0 : rr(rng, -0.012, 0.012), dz = k === 0 ? 0 : rr(rng, -0.012, 0.012);
    wood.add(t, new THREE.Matrix4().makeRotationY(yaw).setPosition(dx, k * PALLET_H, dz));
  }
  const H = n * PALLET_H - 0.0005;
  return {
    kind: 'pallets', material: 'wood', dynamic: true, mass: 23 * n, penetrable: true, pen: 0.4,
    hx: 0.61, hz: 0.412, height: H, friction: 0.62, restitution: 0.06, linDamp: 0.08, angDamp: 0.7,
    parts: [{ gb: wood, mat: 'wood', tint: varyTint(rng, 0xb5ada0, 0.08, 0.03), grime: [0.14, 0.5, 0.1, 0.16] }],
    // the pallets are not stacked quite square: the box is the middle of that scatter
    colliders: [{ s: 'box', h: [0.61, H / 2, 0.412], p: [0, H / 2, 0] }],
  };
}

// ---- steel 200 L drum: 0.585 m diameter over the hoops, 0.88 m tall --------------------------------
const DRUM_R = 0.2925, DRUM_H = 0.88;
const DRUM_PAINTS = [0x1c4a8c, 0x8c2a1a, 0x4a5a30, 0xc0901a, 0x25282b, 0x1c6862, 0x9a9c98];
function buildDrum(rng, o = {}) {
  const paint = new GB(), steel = new GB(), decal = new GB();
  const prof = [
    [0.272, 0.014, 1], [0.277, 0.003, 0], [0.284, 0.0, 0], [0.2905, 0.004, 0], [0.292, 0.011, 0], [0.2905, 0.018, 0], [0.286, 0.024, 1],
    [0.2855, 0.262, 1], [0.29, 0.272, 0], [0.2925, 0.288, 0], [0.29, 0.304, 0], [0.2855, 0.314, 1],
    [0.2855, 0.566, 1], [0.29, 0.576, 0], [0.2925, 0.592, 0], [0.29, 0.608, 0], [0.2855, 0.618, 1],
    [0.286, 0.856, 1], [0.2905, 0.862, 0], [0.292, 0.869, 0], [0.2905, 0.876, 0], [0.284, 0.88, 0], [0.277, 0.877, 0], [0.272, 0.866, 1],
  ];
  const uo = rng(), vo = rng();
  addLathe(paint, prof, 28, { repeats: 2, tile: 0.92, uo, vo });
  addDisc(paint, 0, 0.866, 0, 0.272, 28, 1, 1, rng(), rng(), [0.9, 0.9, 0.9]);
  addDisc(paint, 0, 0.014, 0, 0.272, 28, -1, 1, rng(), rng(), [0.7, 0.7, 0.7]);
  // bung and vent on the lid (zinc plated)
  const zinc = [0.74, 0.74, 0.72];
  const ba = rng() * TAU;
  const bxp = Math.cos(ba) * 0.185, bzp = Math.sin(ba) * 0.185;
  addStud(steel, bxp, 0.866, bzp, 0.036, 0.007, 12, zinc);
  addStud(steel, bxp, 0.873, bzp, 0.021, 0.005, 6, [0.6, 0.6, 0.58]);
  addStud(steel, -bxp, 0.866, -bzp, 0.02, 0.006, 10, zinc);
  addStud(steel, -bxp, 0.872, -bzp, 0.011, 0.004, 6, [0.6, 0.6, 0.58]);
  const tint = new THREE.Color(o.color !== undefined ? o.color : pick(rng, DRUM_PAINTS));
  const lum = tint.r * 0.3 + tint.g * 0.6 + tint.b * 0.1;
  const ink = lum > 0.12 ? PAINT_BLACK : PAINT_WHITE;
  const th = rng() * TAU;
  addDecalCyl(decal, pick(rng, ['200 L', 'UN 1A1', 'LOT 47-B']), 0.2855, 0.45, th, 0.085, ink, 'around', 0.5, 8);
  if (rng() < 0.6) addDecalCyl(decal, pick(rng, ['07', '12', '24', 'C9']), 0.2855, 0.74, th + rr(rng, 1.5, 4), 0.1, ink, 'around', 0.4, 6);
  // Colliders: two shapes, because neither is reliable alone against the very large floor cuboid
  // (measured over 250 random poses each, Rapier 0.21):
  //  - a cylinder stands perfectly but, lying on its side, sinks centimetres and kicks itself away
  //    in about one pose out of four;
  //  - a 32-sided prism lies perfectly but, standing on its 32-gon end, creeps in one pose out of 20.
  // So: a full-height cylinder 6 mm under size carries the drum when it stands, and a prism whose
  // flats touch the true surface, 3 mm short at each end, carries it when it lies or rolls.
  // The first flat faces local +X, which is "down" for a drum spawned on its side.
  const drumHull = [];
  const NH = 32, rv = DRUM_R / Math.cos(Math.PI / NH);
  for (let k = 0; k < NH; k++) {
    const a = ((k + 0.5) / NH) * TAU;
    for (const y of [0.003, DRUM_H - 0.003]) drumHull.push(rv * Math.cos(a), y, rv * Math.sin(a));
  }
  return {
    kind: 'drum', material: 'metal', dynamic: true, mass: 19, penetrable: true, pen: 0.6, radius: DRUM_R,
    hx: DRUM_R, hz: DRUM_R, height: DRUM_H, friction: 0.5, restitution: 0.22, linDamp: 0.05, angDamp: 0.35,
    parts: [
      { gb: paint, mat: 'paint', tint: varyTint(rng, tint.getHex(), 0.1, 0.02), grime: [0.14, 0.5, 0.22, 0.1] },
      { gb: steel, mat: 'steel' },
      { gb: decal, mat: 'decal' },
    ],
    colliders: [
      { s: 'hull', pts: drumHull },
      { s: 'cyl', hh: DRUM_H / 2, r: DRUM_R - 0.006, p: [0, DRUM_H / 2, 0] },
    ],
  };
}

// ---- tractor tyre lying flat: 1.75 m diameter, 0.47 m wide, 0.94 m bead opening ---------------------
const TYRE_R = 0.875, TYRE_H = 0.47;
function buildTyre(rng, o = {}) {
  const rub = new GB();
  const y0 = TYRE_H / 2;
  const prof = [
    [0.483, -0.17, 1], [0.56, -0.215, 0], [0.66, -0.235, 0], [0.76, -0.225, 0], [0.815, -0.2, 0], [0.84, -0.165, 0], [0.84, 0.165, 0],
    [0.815, 0.2, 0], [0.76, 0.225, 0], [0.66, 0.235, 0], [0.56, 0.215, 0], [0.483, 0.17, 1], [0.468, 0.15, 1],
    [0.5, 0.125, 0], [0.6, 0.185, 0], [0.74, 0.195, 0], [0.8, 0.15, 0], [0.805, 0, 0], [0.8, -0.15, 0], [0.74, -0.195, 0], [0.6, -0.185, 0], [0.5, -0.125, 0], [0.468, -0.15, 1],
  ].map((p) => [p[0], p[1] + y0, p[2]]);
  addLathe(rub, prof, 40, { closed: true, repeats: 10, tile: 0.5, uo: rng(), vo: rng() });
  // darker inside the carcass
  rub.shade((x, y, z) => (Math.hypot(x, z) < 0.81 && Math.abs(y - y0) < 0.2 && Math.hypot(x, z) > 0.49 ? 0.55 : 1));
  // chevron lugs
  const NL = 20, uv = boxUV(0.5, rng(), rng());
  const lug = new GB();
  addBox(lug, 0, 0, 0, 0.25, 0.044, 0.072, 0.008, uv, [0.92, 0.92, 0.92], [1, 0, 2]);
  const X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(), m = new THREE.Matrix4();
  const phase = rng() * TAU;
  for (const side of [-1, 1]) {
    for (let k = 0; k < NL; k++) {
      const th = phase + ((k + (side > 0 ? 0.5 : 0)) / NL) * TAU;
      const c = Math.cos(th), s = Math.sin(th);
      const phi = 40 * DEG;
      // long axis: mostly across the tread, raked 40 degrees around the circumference
      X.set(-s * Math.sin(phi), side * Math.cos(phi), c * Math.sin(phi));
      Y.set(c, 0, s);
      Z.crossVectors(X, Y);
      m.makeBasis(X, Y, Z).setPosition(c * 0.855, y0 + side * 0.095, s * 0.855);
      rub.add(lug, m);
    }
  }
  // colliders: ring of 16 convex segments (the bead opening stays open)
  const colliders = [];
  const NS = 16;
  const sec = [[0.483, -0.17], [0.66, -0.235], [0.815, -0.2], [0.884, -0.165], [0.884, 0.165], [0.815, 0.2], [0.66, 0.235], [0.483, 0.17]];
  for (let k = 0; k < NS; k++) {
    const pts = [];
    for (const a of [(k / NS) * TAU, ((k + 1) / NS) * TAU]) for (const [r, y] of sec) pts.push(r * Math.cos(a), y + y0, r * Math.sin(a));
    colliders.push({ s: 'hull', pts });
  }
  return {
    kind: 'tyre', material: 'sand', surfaceType: 'rubber', dynamic: true, mass: 115, penetrable: true, pen: 0.45, radius: TYRE_R,
    hx: TYRE_R, hz: TYRE_R, height: TYRE_H, friction: 0.95, restitution: 0.2, linDamp: 0.08, angDamp: 0.6,
    parts: [{ gb: rub, mat: 'rubber', tint: varyTint(rng, 0xffffff, 0.06, 0.02), grime: [0.16, 0.5, 0.0, 0.22] }],
    colliders,
  };
}

// ---- sandbag wall: running bond, two bags deep for the lowest two courses, curved in plan -----------
const BAG_L = 0.68, BAG_D = 0.36, BAG_T = 0.19, BAG_RISE = 0.185;
const BAG_TINTS = [0xfff6e2, 0xf2ead8, 0xe6e2cc, 0xf6ecd0, 0xdfe0c8];
function addSandbag(gb, rng, m, tint) {
  // a little longer than the pitch: neighbours in a course are squashed into each other
  const L = BAG_L * rr(rng, 1.0, 1.06), D = BAG_D * rr(rng, 0.97, 1.03), T = BAG_T;
  const hx = L / 2, hy = T / 2, hz = D / 2;
  const rad = Math.min(hy, hz) * 0.92;
  const sA = rng() * 40, sB = rng() * 40, sC = rng() * 40;
  const ou = rng(), ov = rng();
  const tile = 0.5;
  const t = new GB();
  const seg = [8, 3, 5]; // segments along x, y, z
  const shape = (cx, cy, cz) => {
    let x = cx * hx, y = cy * hy, z = cz * hz;
    // rounded box
    const ix = clamp(x, -(hx - rad), hx - rad), iy = clamp(y, -(hy - rad), hy - rad), iz = clamp(z, -(hz - rad), hz - rad);
    const dx = x - ix, dy = y - iy, dz = z - iz;
    const dl = Math.hypot(dx, dy, dz);
    if (dl > 1e-9) {
      const k = rad / dl;
      x = ix + dx * k;
      y = iy + dy * k;
      z = iz + dz * k;
    }
    const ax = Math.abs(x) / hx, az = Math.abs(z) / hz;
    // the sewn ends are flatter than the belly
    y *= 1 - 0.36 * sstep(0.72, 1.0, ax);
    const topK = sstep(-0.2, 0.6, y / hy);
    // filled belly, lumps, drooping ends
    y += topK * (0.012 * (1 - ax * ax) * (1 - az * az) + 0.006 * Math.sin(x * 13 + sA) * Math.sin(z * 17 + sB));
    z += 0.006 * Math.sin(x * 9 + sC) * (1 - ax);
    y -= 0.012 * ax * ax * ax * ax;
    if (y < -hy) y = -hy; // it lies on whatever is below
    return [x, y, z];
  };
  for (let a = 0; a < 3; a++) {
    const b = (a + 1) % 3, d = (a + 2) % 3;
    for (const s of [-1, 1]) {
      const nb = seg[b], nd = seg[d];
      const idx = [];
      for (let j = 0; j <= nd; j++) {
        for (let i = 0; i <= nb; i++) {
          const c = [0, 0, 0];
          c[a] = s;
          c[b] = (i / nb) * 2 - 1;
          c[d] = (j / nd) * 2 - 1;
          const p = shape(c[0], c[1], c[2]);
          const u = a === 0 ? p[2] : p[0], v = a === 1 ? p[2] : p[1];
          // lighter on top where the dust settles, dark in the creases underneath
          const k = 0.5 + 0.5 * sstep(-hy, hy * 0.3, p[1]);
          idx.push(t.v(p[0], p[1], p[2], 0, 1, 0, u / tile + ou, v / tile + ov, [tint[0] * k, tint[1] * k, tint[2] * k]));
        }
      }
      for (let j = 0; j < nd; j++) {
        for (let i = 0; i < nb; i++) {
          const p0 = j * (nb + 1) + i;
          const q = [idx[p0], idx[p0 + 1], idx[p0 + nb + 2], idx[p0 + nb + 1]];
          if (s > 0) t.quad(q[0], q[1], q[2], q[3]);
          else t.quad(q[0], q[3], q[2], q[1]);
        }
      }
    }
  }
  smoothNormals(t, 0, 0);
  gb.add(t, m);
}
function buildSandbags(rng, o = {}) {
  const nb = o.bags || 6, courses = o.courses || 5, Rw = o.radius || 9, dbl = o.doubleCourses === undefined ? 2 : o.doubleCourses;
  const bur = new GB();
  const colliders = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  const place = (s, radial, y, yawExtra, roll = 0) => {
    const a = s / Rw;
    const x = (Rw + radial) * Math.sin(a) + rr(rng, -0.008, 0.008);
    const z = (Rw + radial) * Math.cos(a) - Rw + rr(rng, -0.008, 0.008);
    const yaw = a + yawExtra + rr(rng, -2.5, 2.5) * DEG;
    e.set(0, yaw, roll, 'YXZ');
    q.setFromEuler(e);
    m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(1, 1, 1));
    const base = pick(rng, BAG_TINTS);
    const c = new THREE.Color(base);
    const k = rr(rng, 0.8, 1.04);
    addSandbag(bur, rng, m, [c.r * k, c.g * k, c.b * k]);
    // boxes overlap their neighbours (12 mm at each end, 5 mm between courses): no ray gets
    // through a joint, also not on the outside of the curve where the joints open up
    colliders.push({ s: 'box', h: [BAG_L / 2 + 0.012, BAG_T / 2, BAG_D / 2 - 0.006], p: [x, y, z], yaw });
  };
  for (let c = 0; c < courses; c++) {
    const y = c * BAG_RISE + BAG_T / 2;
    const odd = c % 2 === 1;
    const tilt = () => (c === 0 ? 0 : rr(rng, -1.5, 1.5) * DEG); // the bottom course lies flat on the floor
    if (c < dbl) {
      // two rows of stretchers; the odd course is shifted half a bag and closed with a header at each end
      const n = odd ? nb - 1 : nb;
      for (let i = 0; i < n; i++) {
        const s = (i - (n - 1) / 2) * BAG_L;
        for (const r of [-1, 1]) place(s, r * (BAG_D / 2 - 0.012), y, 0, tilt());
      }
      if (odd) for (const sgn of [-1, 1]) place(sgn * ((nb / 2) * BAG_L - BAG_D / 2), 0, y, Math.PI / 2, tilt());
    } else {
      // single row, each course half a bag shorter at both ends than the one below
      const n = Math.max(1, nb - (c - dbl));
      for (let i = 0; i < n; i++) place((i - (n - 1) / 2) * BAG_L, 0, y, 0, tilt());
    }
  }
  // A dark core along the middle of the wall, hidden inside the bags: the pinched bag ends leave
  // small holes at the joints, and through those one should see shadow, not daylight.
  for (let c = 0; c < courses; c++) {
    const half = (c < dbl ? nb / 2 : Math.max(1, nb - (c - dbl)) / 2) * BAG_L - 0.15;
    const y0 = c === 0 ? 0.012 : c * BAG_RISE, y1 = c === courses - 1 ? c * BAG_RISE + 0.12 : (c + 1) * BAG_RISE;
    const nseg = Math.max(2, Math.round((half * 2) / 0.34));
    const dark = [0.13, 0.12, 0.1];
    for (const side of [-1, 1]) {
      let prev = null;
      for (let i = 0; i <= nseg; i++) {
        const sArc = -half + (i / nseg) * half * 2, a = sArc / Rw;
        const rc = Rw + side * 0.004; // the two faces are 8 mm apart
        const x = rc * Math.sin(a), z = rc * Math.cos(a) - Rw;
        const nx = Math.sin(a) * side, nz = Math.cos(a) * side;
        const lo = bur.v(x, y0, z, nx, 0, nz, sArc * 2, y0 * 2, dark), hi = bur.v(x, y1, z, nx, 0, nz, sArc * 2, y1 * 2, dark);
        if (prev) bur.quadN(prev[0], lo, hi, prev[1]);
        prev = [lo, hi];
      }
    }
  }
  // recentre on the footprint's bounding rectangle
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, top = 0;
  for (let i = 0; i < bur.P.length; i += 3) {
    x0 = Math.min(x0, bur.P[i]); x1 = Math.max(x1, bur.P[i]);
    z0 = Math.min(z0, bur.P[i + 2]); z1 = Math.max(z1, bur.P[i + 2]);
    top = Math.max(top, bur.P[i + 1]);
  }
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  bur.translate(-cx, 0, -cz);
  for (const c of colliders) {
    c.p[0] -= cx;
    c.p[2] -= cz;
  }
  return {
    kind: 'sandbags', material: 'sand', dynamic: false, mass: 26 * colliders.length, penetrable: false, pen: 0,
    hx: (x1 - x0) / 2, hz: (z1 - z0) / 2, height: top, friction: 0.9, restitution: 0.02,
    parts: [{ gb: bur, mat: 'burlap', tint: varyTint(rng, 0xffffff, 0.05, 0.02), grime: [0.3, 0.6, 0.1, 0.2] }],
    colliders,
  };
}

// ---- 20 ft shipping container: 6.058 x 2.438 x 2.591 m ----------------------------------------------
const CONTAINER_PAINTS = [0x7a2e1e, 0x1f4f7a, 0x2f5a46, 0x8a5a1a, 0x5a6066];
// corrugated sheet outline along one axis: d = 0 on the outer plane, `depth` in the valleys
function corrugation(x0, x1, pitch = 0.278, slope = 0.068, valley = 0.07, depth = 0.036) {
  const n = Math.floor((x1 - x0 - 0.04) / pitch);
  const margin = (x1 - x0 - n * pitch) / 2;
  const pts = [[x0, 0]];
  let x = x0 + margin;
  for (let k = 0; k < n; k++) {
    pts.push([x, 0], [x + slope, depth], [x + slope + valley, depth], [x + 2 * slope + valley, 0]);
    x += pitch;
  }
  pts.push([x1, 0]);
  return pts;
}
function buildContainer(rng, o = {}) {
  const paint = new GB(), steel = new GB(), decal = new GB();
  const Lc = 6.058, Wc = 2.438, Hc = 2.591;
  const hx = Lc / 2, hz = Wc / 2;
  const T = 2.4; // one repeat of the paint texture per 2.4 m: big, sparse rust blooms on big panels
  const uvo = [rng() * 3, rng() * 3];
  const uv = (cx, cy, cz) => boxUV(T, uvo[0], uvo[1], cx, cy, cz);
  const box = (cx, cy, cz, sx, sy, sz, ch = 0.006, col = WHITE, gb = paint) => addBox(gb, cx, cy, cz, sx, sy, sz, ch, uv(cx, cy, cz), col);
  // corner castings and posts
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    for (const y of [0.059, Hc - 0.059]) box(sx * (hx - 0.089), y, sz * (hz - 0.081), 0.178, 0.118, 0.162, 0.008, [0.9, 0.9, 0.9]);
    box(sx * (hx - 0.085), Hc / 2, sz * (hz - 0.08), 0.15, Hc - 0.236, 0.15, 0.006);
  }
  // side rails
  const railL = Lc - 0.3; // rails and end frames run into the posts
  for (const sz of [-1, 1]) {
    box(0, 0.086, sz * (hz - 0.035), railL, 0.148, 0.06, 0.005);
    box(0, Hc - 0.035, sz * (hz - 0.035), railL, 0.06, 0.06, 0.005);
  }
  // end frames: blank end (-X) and door end (+X)
  const endW = Wc - 0.29;
  box(-hx + 0.035, 0.086, 0, 0.06, 0.148, endW, 0.005);
  box(-hx + 0.035, Hc - 0.035, 0, 0.06, 0.06, endW, 0.005);
  box(hx - 0.055, 0.086, 0, 0.1, 0.148, endW, 0.005); // sill
  box(hx - 0.055, Hc - 0.065, 0, 0.1, 0.12, endW, 0.005); // header
  // roof and floor panels (set just inside the rails)
  box(0, Hc - 0.024, 0, Lc - 0.1, 0.02, Wc - 0.1, 0.0, [0.85, 0.85, 0.85]);
  box(0, 0.13, 0, Lc - 0.1, 0.02, Wc - 0.1, 0.0, [0.4, 0.4, 0.4]);
  // corrugated walls: single sheets, so every edge is sunk 10 mm or more into the frame around it
  // (posts, rails) - no sight line may slip past an edge into the hollow inside
  const wy0 = 0.148, wy1 = Hc - 0.05;
  const SHEET = 0.014; // the crests sit this far inside the outer faces of the frame
  const sideProf = corrugation(-hx + 0.125, hx - 0.125);
  for (const s of [-1, 1]) {
    const pts = sideProf.map(([x, d]) => [x, s * (hz - SHEET - d), 1]);
    addExtrude(paint, pts, wy0, wy1, { o: [0, 0, 0], a: [1, 0, 0], b: [0, 0, 1], t: [0, 1, 0] }, { closed: false, flip: s > 0, uvSwap: true, tile: T, uo: uvo[0] + s * 0.3, vo: uvo[1] });
  }
  // corrugated blank end
  const endProf = corrugation(-hz + 0.125, hz - 0.125);
  addExtrude(paint, endProf.map(([z, d]) => [z, -(hx - 0.01 - SHEET - d), 1]), wy0, wy1, { o: [0, 0, 0], a: [0, 0, 1], b: [1, 0, 0], t: [0, 1, 0] }, { closed: false, uvSwap: true, tile: T, uo: uvo[0] + 0.7, vo: uvo[1] });
  // doors: two leaves with a raised frame, recessed 50 mm behind the end frame
  const dy0 = 0.162, dy1 = Hc - 0.127, dh = dy1 - dy0, dyc = (dy0 + dy1) / 2;
  const doorX = hx - 0.07; // outer face at hx - 0.05
  const leafW = (endW - 0.008) / 2;
  box(hx - 0.1, dyc, 0, 0.02, dh, endW, 0, [0.05, 0.05, 0.05]); // darkness behind the door gap
  for (const s of [-1, 1]) {
    const zc = s * (leafW / 2 + 0.004);
    box(doorX, dyc, zc, 0.04, dh - 0.006, leafW, 0.004);
    // raised frame + three horizontal stiffeners
    const fx = hx - 0.045;
    for (const sz of [-1, 1]) box(fx, dyc, zc + sz * (leafW / 2 - 0.035), 0.012, dh - 0.02, 0.06, 0.003);
    for (const y of [dy0 + 0.04, dy1 - 0.04]) box(fx, y, zc, 0.012, 0.06, leafW - 0.13, 0.003);
    for (const k of [0.25, 0.5, 0.75]) box(fx, dy0 + dh * k, zc, 0.01, 0.045, leafW - 0.13, 0.003, [0.95, 0.95, 0.95]);
    // locking bars, guides, cams and handles (galvanised)
    const zinc = [0.7, 0.7, 0.68];
    for (const off of [-0.27, 0.27]) {
      const zr = zc + off;
      const rod = new GB();
      addLathe(rod, [[0.017, 0.05, 1], [0.017, Hc - 0.045, 1]], 8, { repeats: 1, tile: 0.5, col: zinc });
      steel.add(rod.translate(hx - 0.028, 0, zr));
      for (const y of [0.3, dyc - 0.25, dyc + 0.55, Hc - 0.3]) box(hx - 0.034, y, zr, 0.028, 0.05, 0.075, 0.003, zinc, steel);
      for (const y of [0.1, Hc - 0.1]) box(hx - 0.026, y, zr, 0.044, 0.08, 0.1, 0.004, zinc, steel);
      // handle pointing towards the middle of the leaf
      const hd = off < 0 ? 1 : -1;
      box(hx - 0.02, dyc - 0.08 + (off < 0 ? 0 : 0.14), zr + hd * 0.19, 0.012, 0.035, 0.38, 0.003, zinc, steel);
      box(hx - 0.03, dyc - 0.08 + (off < 0 ? 0 : 0.14), zr + hd * 0.33, 0.03, 0.07, 0.05, 0.003, zinc, steel);
    }
    // hinges on the outer edge
    for (const k of [0.1, 0.36, 0.64, 0.9]) box(hx - 0.016, dy0 + dh * k, s * (endW / 2 - 0.005), 0.03, 0.13, 0.05, 0.003, [0.9, 0.9, 0.9]);
  }
  // markings: owner code + type on both sides (following the corrugation) and on the right door
  const ink = PAINT_WHITE;
  const corrDecal = (name, s, xc, yc, h) => {
    const r = PropTex.decals().rects[name];
    const w = h * r.aspect;
    // on the +Z side the text reads towards +X, on the -Z side towards -X
    const xa = xc - w / 2, xb = xc + w / 2;
    const xs = [xa];
    for (const [x] of sideProf) if (x > xa + 1e-4 && x < xb - 1e-4) xs.push(x);
    xs.push(xb);
    const depthAt = (x) => {
      for (let i = 0; i < sideProf.length - 1; i++) {
        const p = sideProf[i], q2 = sideProf[i + 1];
        if (x >= p[0] && x <= q2[0]) return p[1] + ((q2[1] - p[1]) * (x - p[0])) / Math.max(1e-9, q2[0] - p[0]);
      }
      return 0;
    };
    let prev = null;
    for (const x of xs) {
      const f = (x - xa) / w; // 0..1 along +x
      const fu = s > 0 ? f : 1 - f;
      const z = s * (hz - SHEET - depthAt(x) + LIFT * 1.5);
      const u = r.u0 + (r.u1 - r.u0) * fu;
      const lo = decal.v(x, yc - h / 2, z, 0, 0, s, u, r.v0, ink), hi = decal.v(x, yc + h / 2, z, 0, 0, s, u, r.v1, ink);
      if (prev) decal.quadN(prev[0], lo, hi, prev[1]);
      prev = [lo, hi];
    }
  };
  for (const s of [-1, 1]) {
    // top right corner as seen from outside
    const xr = s * (hx - 0.15 - 0.2); // right-hand end of the text block
    corrDecal('TRYU 271840 5', s, xr - s * 0.72, Hc - 0.36, 0.15);
    corrDecal('22G1', s, xr - s * 0.24, Hc - 0.58, 0.13);
  }
  // right-hand door as seen from outside (+X end, viewer's right = -Z)
  const dzc = -(leafW / 2 + 0.004);
  const dxf = hx - 0.05;
  addDecal(decal, 'TRYU 271840 5', [dxf, dy1 - 0.3, dzc], [0, 0, -1], [0, 1, 0], 0.085, ink, 0.44);
  addDecal(decal, '22G1', [dxf, dy1 - 0.42, dzc], [0, 0, -1], [0, 1, 0], 0.07, ink, 0.3);
  let ly = dy1 - 0.72;
  for (const name of ['MAX GR 30480 KG', 'TARE 2200 KG', 'NET 28280 KG', 'CU CAP 33.2 CBM']) {
    addDecal(decal, name, [dxf, ly, dzc], [0, 0, -1], [0, 1, 0], 0.042, ink, 0.44);
    ly -= 0.075;
  }
  const colliders = [{ s: 'box', h: [hx - 0.03, Hc / 2 - 0.012, hz - 0.024], p: [0, Hc / 2, 0] }];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) colliders.push({ s: 'box', h: [0.089, Hc / 2, 0.081], p: [sx * (hx - 0.089), Hc / 2, sz * (hz - 0.081)] });
  for (const sz of [-1, 1]) {
    colliders.push({ s: 'box', h: [railL / 2, 0.08, 0.03], p: [0, 0.08, sz * (hz - 0.03)] });
    colliders.push({ s: 'box', h: [railL / 2, 0.03, 0.03], p: [0, Hc - 0.03, sz * (hz - 0.03)] });
  }
  return {
    kind: 'container', material: 'metal', dynamic: false, mass: 2200, penetrable: false, pen: 0,
    hx, hz, height: Hc, friction: 0.6, restitution: 0.05,
    parts: [
      { gb: paint, mat: 'paint', tint: varyTint(rng, o.color !== undefined ? o.color : pick(rng, CONTAINER_PAINTS), 0.08, 0.02), grime: [0.3, 0.6, 0.45, 0.14] },
      { gb: steel, mat: 'steel' },
      { gb: decal, mat: 'decal' },
    ],
    colliders,
  };
}

const BUILDERS = {
  jersey: buildJersey,
  block: buildBlock,
  slab: buildSlab,
  pipe: buildPipe,
  crate: buildCrate,
  pallets: buildPallets,
  drum: buildDrum,
  tyre: buildTyre,
  sandbags: buildSandbags,
  container: buildContainer,
};

// What each kind is, for other systems (AI, audio, effects) that want to reason about cover.
export const PROP_KINDS = {
  jersey: { size: [3.0, 0.81, 0.61], mass: 1830, material: 'concrete', dynamic: false, penetrable: false, pen: 0 },
  block: { size: [1.5, 0.75, 0.75], mass: 2025, material: 'concrete', dynamic: false, penetrable: false, pen: 0 },
  slab: { size: [2.0, 2.4, 1.3], mass: 3300, material: 'concrete', dynamic: false, penetrable: false, pen: 0 },
  pipe: { size: [2.4, 1.44, 1.44], mass: 2870, material: 'concrete', dynamic: false, penetrable: false, pen: 0 },
  crateL: { size: [1.2, 1.0, 1.0], mass: 85, material: 'wood', dynamic: true, penetrable: true, pen: 0.5 },
  crateM: { size: [0.9, 0.75, 0.75], mass: 46, material: 'wood', dynamic: true, penetrable: true, pen: 0.5 },
  crateS: { size: [0.6, 0.45, 0.45], mass: 16, material: 'wood', dynamic: true, penetrable: true, pen: 0.5 },
  pallets: { size: [1.2, 0.867, 0.8], mass: 138, material: 'wood', dynamic: true, penetrable: true, pen: 0.4 },
  drum: { size: [0.585, 0.88, 0.585], mass: 19, material: 'metal', dynamic: true, penetrable: true, pen: 0.6 },
  tyre: { size: [1.75, 0.47, 1.75], mass: 115, material: 'sand', dynamic: true, penetrable: true, pen: 0.45 },
  sandbags: { size: [4.1, 0.94, 0.75], mass: 1000, material: 'sand', dynamic: false, penetrable: false, pen: 0 },
  container: { size: [6.058, 2.591, 2.438], mass: 2200, material: 'metal', dynamic: false, penetrable: false, pen: 0 },
};

// =============================================================================================
// arena layout
// =============================================================================================
// Coordinates are metres on the floor, yaw in degrees about +Y (three.js sense: positive turns
// local +X towards -Z). The player starts near (0, 17) looking down -Z; hostiles come from -Z
// and from the far sides. Items that share a `g` (group) deliberately form one piece of cover.
export const ARENA_HALF = 23;
export const PLAYER_START = { x: 0, z: 17 };

export function arenaLayout() {
  const L = [];
  const put = (kind, g, x, z, yaw = 0, extra = {}) => {
    const it = { kind, g, x, z, yaw, y: 0, ...extra };
    L.push(it);
    return it;
  };
  // n pieces in a straight line along their own x axis
  const run = (kind, g, cx, cz, yaw, n, pitch, extra = {}) => {
    const c = Math.cos(yaw * DEG), s = Math.sin(yaw * DEG);
    for (let i = 0; i < n; i++) {
      const off = (i - (n - 1) / 2) * pitch;
      put(kind, g, cx + off * c, cz - off * s, yaw, extra);
    }
  };
  // a pile: [kind, opts, dx, dz, yaw, height] stacked bottom to top at (x, z), 1 mm apart
  const pile = (g, x, z, items) => {
    let y = 0;
    for (const [kind, opts, dx, dz, yaw, h] of items) {
      put(kind, g, x + dx, z + dz, yaw, { y, opts });
      y += h + 0.001;
    }
  };
  // world position of the point (lx, lz) in the frame of something at (x, z) turned by yaw
  const local = (x, z, yaw, lx, lz) => {
    const c = Math.cos(yaw * DEG), s = Math.sin(yaw * DEG);
    return [x + lx * c + lz * s, z - lx * s + lz * c];
  };
  const C = CRATE_SIZES;

  // ---- near the player: two pieces of low cover and one full-height block stack
  run('jersey', 'n-barrier', -2.9, 12.9, 4, 2, JERSEY_PITCH);
  for (let k = 0; k < 3; k++) put('block', 'n-blocks', 4.4, 13.5, -8, { y: k * BLOCK_H });
  pile('n-crates', -8.4, 15.0, [
    ['crate', { size: 'L' }, 0, 0, 14, C.L.H],
    ['crate', { size: 'M' }, 0.04, -0.03, -9, C.M.H],
  ]);
  put('drum', 'n-drums', 8.4, 14.7, 20, { opts: { color: 0x1c4a8c } });
  put('drum', 'n-drums', 9.02, 14.76, 140, { opts: { color: 0x8c2a1a } });
  put('drum', 'n-drums', 8.72, 15.28, 250, { opts: { color: 0x1c4a8c } });

  // ---- mid field, player side
  put('sandbags', 'm-bags', 1.8, 7.0, 176, { opts: { bags: 6, courses: 5, radius: 9 } });
  pile('m-crates', -8.6, 7.6, [
    ['crate', { size: 'L' }, 0, 0, -6, C.L.H],
    ['crate', { size: 'M' }, -0.05, 0.04, 12, C.M.H],
  ]);
  {
    const [x, z] = local(-8.6, 7.6, -6, 1.24, 0.05); // a second big crate hard against the first
    put('crate', 'm-crates', x, z, -6, { opts: { size: 'L' } });
  }
  put('jersey', 'm-barrier', 9.4, 9.2, 38);
  put('tyre', 'm-tyres', 14.0, 5.0, 0);
  put('tyre', 'm-tyres', 14.03, 5.04, 70, { y: TYRE_H + 0.001 });
  put('tyre', 'm-tyres', 15.76, 5.5, 200);
  put('pallets', 'm-pallets', -14.2, 10.0, 18, { opts: { count: 6 } });

  // ---- centre line: the big sight-line blockers
  put('container', 'c-container', -6.6, 1.0, 16, { opts: { color: 0x7a2e1e } });
  put('pipe', 'c-pipe', 3.4, 0.4, -12);
  {
    // three blocks in running bond: 1.5 m tall in the middle, 0.75 m at the ends
    const yaw = -18, c = Math.cos(yaw * DEG), s = Math.sin(yaw * DEG);
    for (const off of [-0.76, 0.76]) put('block', 'c-blocks', 10.6 + off * c, -1.0 - off * s, yaw);
    put('block', 'c-blocks', 10.6, -1.0, yaw, { y: BLOCK_H });
  }
  put('drum', 'c-drums', -1.5, -3.1, 60, { opts: { color: 0x4a5a30 } });
  put('drum', 'c-drums', -0.55, -2.75, 72, { pose: 'side', opts: { color: 0xc0901a } });
  for (let k = 0; k < 2; k++) put('block', 'c-blocks-w', -17.0, -1.5, 80, { y: k * BLOCK_H });

  // ---- mid field, far side
  run('slab', 'f-wall', 0.6, -7.4, 0, 2, SLAB_PITCH);
  run('jersey', 'f-barrier', -10.2, -6.4, -10, 3, JERSEY_PITCH);
  pile('f-crates', 7.4, -6.6, [
    ['crate', { size: 'L' }, 0, 0, 20, C.L.H],
    ['crate', { size: 'S' }, 0.1, 0.05, -15, C.S.H],
  ]);
  {
    const [x, z] = local(7.4, -6.6, 20, 1.09, 0.1);
    put('crate', 'f-crates', x, z, 20, { opts: { size: 'M' } });
  }
  put('sandbags', 'f-bags', 14.6, -7.6, 22, { opts: { bags: 5, courses: 5, radius: 8 } });

  // ---- far end, where the hostiles arrive
  put('container', 'e-container', 13.0, -15.2, 78, { opts: { color: 0x1f4f7a } });
  put('sandbags', 'e-bags', -3.4, -13.2, -6, { opts: { bags: 6, courses: 5, radius: 10 } });
  run('jersey', 'e-barrier', 5.2, -12.6, 9, 2, JERSEY_PITCH);
  put('pallets', 'e-pallets', -11.8, -12.6, -24, { opts: { count: 7 } });
  put('pipe', 'e-pipe', -17.2, -11.0, 75);
  return L;
}

// =============================================================================================
// runtime
// =============================================================================================
const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _ex = new THREE.Vector3(), _ey = new THREE.Vector3(), _ez = new THREE.Vector3();

export class Prop {
  constructor(def) {
    this.kind = def.kind;
    this.material = def.material; // 'concrete' | 'wood' | 'metal' | 'sand'
    this.surfaceType = def.surfaceType || def.material; // finer than material: tyres say 'rubber'
    this.group = def.group || null; // props sharing a group form one piece of cover
    this.mesh = null;
    this.body = null;
    this.colliders = [];
    this.dynamic = !!def.dynamic;
    this.surface = null;
    this.hx = def.hx; // half extents of the footprint in the prop's own frame
    this.hz = def.hz;
    this.height = def.height;
    this.radius = def.radius || 0; // > 0 for round props (drums, tyres)
    this.penetrable = !!def.penetrable;
    this.pen = def.pen || 0; // fraction of a rifle bullet's energy that survives passing through
    this.mass = def.mass;
    this.seeThrough = !!def.seeThrough; // glass: blocks movement and bullets, not sight
    this.data = def.data || null; // whatever the creator wants to keep with it
    this.removed = false;
    this.home = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
    this._synced = false;
    this._fpDirty = true;
    this._fp = null;
  }
  /** Push a dynamic prop: world-space point and impulse (kg m/s). Fixed props ignore it. */
  applyImpulse(pointWorld, impulseWorld) {
    if (!this.dynamic || !this.body) return;
    this.body.applyImpulseAtPoint(impulseWorld, pointWorld, true);
    this._synced = false;
    this._fpDirty = true;
  }
}

export class Props {
  constructor({ gfx, physics, RAPIER, surfaceFx }) {
    this.gfx = gfx;
    this.physics = physics;
    this.world = physics.world;
    this.R = RAPIER || physics.R;
    this.surfaceFx = surfaceFx || null;
    this.props = [];
    this.version = 0; // bumps whenever a prop is added or removed (nav / cover caches watch it)
    this.seed = 0;
    this.root = new THREE.Group();
    this.root.name = 'props';
    gfx.scene.add(this.root);
    this._byHandle = new Map();
    this._dynamic = [];
    this.maxSpeed = 16; // m/s, any dynamic prop
    this._footprints = [];
    this._ray = new this.R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
    this._exclude = null;
    this._only = null;
    this._filter = (c) => {
      const p = this._byHandle.get(c.handle);
      return p !== undefined && p !== this._exclude && (this._only === null || p === this._only);
    };
    const aniso = gfx.renderer && gfx.renderer.capabilities ? Math.min(8, gfx.renderer.capabilities.getMaxAnisotropy()) : 0;
    this._aniso = aniso;
  }

  /** Create the arena. The same seed always gives the same yard; even seeds mirror it left-right. */
  build(seed = 1) {
    this.clear();
    this.seed = seed;
    const rng = mulberry32(Math.imul(seed | 0, 0x9e3779b1) ^ 0x5bd1e995);
    const mirror = seed % 2 === 0;
    const items = arenaLayout();
    // small per-group shift so every seed is a slightly different yard (a group moves as one)
    const shift = new Map();
    for (const it of items) {
      if (!shift.has(it.g)) shift.set(it.g, { dx: rr(rng, -0.12, 0.12), dz: rr(rng, -0.12, 0.12) });
    }
    for (const it of items) {
      const sh = shift.get(it.g);
      let x = it.x + sh.dx, z = it.z + sh.dz, yaw = it.yaw;
      if (mirror) {
        x = -x;
        yaw = -yaw;
      }
      this.spawn(it.kind, { x, z, yaw, y: it.y, pose: it.pose, group: it.g, opts: it.opts, seed: Math.floor(rng() * 0x7fffffff) });
    }
    if (this._aniso) setPropTextureAnisotropy(this._aniso);
    this.settle();
    return this.props;
  }

  /**
   * Make freshly created props ready: runs ONE ordinary physics tick (1/120 s) and then puts every
   * dynamic prop to sleep exactly where it is. Rapier only enters new colliders into its
   * ray-query / contact-pair structures during a step, so without this rays miss the props until
   * the first frame, and bodies that are put to sleep before their first step wake up on it and
   * sink into the floor for a few ticks. (A zero-length step is not an alternative: it corrupts
   * sleeping bodies.) build() calls this; call it yourself after adding props with spawn().
   */
  settle() {
    const w = this.world;
    const dt = w.timestep;
    w.timestep = 1 / 120;
    w.step();
    w.timestep = dt;
    for (const p of this._dynamic) {
      const b = p.body;
      b.sleep(); // also zeroes its velocity
      const t = b.translation(), r = b.rotation();
      // the tick let it sag a fraction of a millimetre into its 1 mm gap: that is home now
      p.home.pos.set(t.x, t.y, t.z);
      p.home.quat.set(r.x, r.y, r.z, r.w);
      p.mesh.position.copy(p.home.pos);
      p.mesh.quaternion.copy(p.home.quat);
      p._synced = false;
      p._fpDirty = true;
    }
  }

  /**
   * Add one prop. kind: jersey | block | slab | pipe | crate | pallets | drum | tyre | sandbags | container.
   * x, z: floor position of the prop's middle; yaw in degrees; y: height of its base;
   * pose 'side' lays a drum on its side (x, z is then the middle of the lying drum).
   * A dynamic prop is created awake, 1 mm above its support: call settle() once after the last
   * spawn() to have everything asleep and visible to raycast() straight away.
   */
  spawn(kind, { x = 0, z = 0, yaw = 0, y = 0, pose = null, group = null, opts = {}, seed = 1 } = {}) {
    const build = BUILDERS[kind];
    if (!build) throw new Error('props: unknown kind ' + kind);
    const rng = mulberry32(seed);
    const bp = build(rng, opts || {});
    return this.add(bp, { x, z, yaw, y, pose, group, rng });
  }

  /**
   * Add a prop from a blueprint made anywhere (the house, furniture, debris of a broken object...).
   * Blueprint:
   *   kind        string, free
   *   material    'concrete' | 'wood' | 'metal' | 'sand'  (surface marks, impact effects and sounds)
   *   surfaceType optional finer name ('glass', 'plaster', 'brick', 'fabric', 'rubber', ...)
   *   EITHER mesh: a ready THREE.Mesh in the prop's local space (origin on the floor under its
   *          middle, +Y up; its material(s) are cloned by the surface-mark shader)
   *   OR     parts: [{ gb, mat, tint, grime } | { geometry, material }] merged into one mesh
   *          (all geometries need the same attributes: position, normal, uv, color)
   *   colliders   [{ s: 'box', h: [hx, hy, hz], p: [x, y, z], yaw } | { s: 'cyl', hh, r, p } | { s: 'hull', pts: [x, y, z, ...] }]
   *   hx, hz, height   half extents of the footprint and the height, in the prop's own frame
   *   radius      > 0 for round props
   *   dynamic, mass, friction, restitution, linDamp, angDamp
   *   penetrable, pen   pen = fraction of a rifle bullet's energy that survives passing through
   *   seeThrough  true for glass: sight lines ignore it
   *   noMarks     true to skip the surface-mark shader (e.g. glass)
   *   castShadow / receiveShadow  default true
   * Placement: x, z floor position of the middle; y height of its base; yaw in DEGREES; or
   * quat (THREE.Quaternion) + pos (THREE.Vector3) to give the full pose; awake: leave a dynamic
   * prop awake (default: call settle() after the last add()).
   * Extra fields on the blueprint under `data` are copied to prop.data for the caller's own use.
   */
  add(bp, { x = 0, z = 0, yaw = 0, y = 0, pose = null, group = null, rng = Math.random, quat: quatIn = null, pos: posIn = null } = {}) {
    const R = this.R;

    // ---- mesh: one geometry, one material per non-empty part
    let mesh = bp.mesh || null;
    if (!mesh) {
      const geos = [], mats = [];
      for (const part of bp.parts) {
        if (part.geometry) {
          geos.push(part.geometry);
          mats.push(part.material || makeMaterial(part.mat, { tint: part.tint, grime: part.grime, rng }));
          continue;
        }
        if (!part.gb.count) continue;
        geos.push(part.gb.geometry());
        mats.push(makeMaterial(part.mat, { tint: part.tint, grime: part.grime, rng }));
      }
      const geometry = geos.length === 1 ? geos[0] : mergeGeometries(geos, true);
      mesh = new THREE.Mesh(geometry, mats.length === 1 ? mats[0] : mats);
    }
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    mesh.name = 'prop:' + bp.kind;
    mesh.castShadow = bp.castShadow !== false;
    mesh.receiveShadow = bp.receiveShadow !== false;

    // ---- pose
    const prop = new Prop({ ...bp, group });
    const pos = prop.home.pos, quat = prop.home.quat;
    if (quatIn || posIn) {
      if (quatIn) quat.copy(quatIn);
      else quat.setFromEuler(_e.set(0, yaw * DEG, 0, 'YXZ'));
      if (posIn) pos.copy(posIn);
      else pos.set(x, y, z);
    } else if (pose === 'side') {
      // lie the prop on its side: its own +Y axis ends up horizontal, pointing along the yaw direction
      _e.set(0, yaw * DEG, -Math.PI / 2, 'YXZ');
      quat.setFromEuler(_e);
      const r = prop.radius || prop.hz;
      _v.set(0, prop.height / 2, 0).applyQuaternion(quat);
      pos.set(x - _v.x, y + r + 0.001 - _v.y, z - _v.z);
    } else {
      _e.set(0, yaw * DEG, 0, 'YXZ');
      quat.setFromEuler(_e);
      pos.set(x, y + (bp.dynamic ? 0.001 : 0), z);
    }
    mesh.position.copy(pos);
    mesh.quaternion.copy(quat);
    mesh.updateMatrix();
    if (!bp.dynamic) mesh.matrixAutoUpdate = false;
    this.root.add(mesh);
    mesh.updateMatrixWorld(true);

    // ---- body + colliders
    const bd = bp.dynamic
      ? R.RigidBodyDesc.dynamic().setLinearDamping(bp.linDamp ?? 0.05).setAngularDamping(bp.angDamp ?? 0.5).setCanSleep(true)
      : R.RigidBodyDesc.fixed();
    bd.setTranslation(pos.x, pos.y, pos.z).setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w });
    const body = this.world.createRigidBody(bd);
    const vols = bp.colliders.map(colliderVolume);
    const total = vols.reduce((a, b) => a + b, 0) || 1;
    const colliders = [];
    bp.colliders.forEach((c, i) => {
      let cd = null;
      if (c.s === 'box') cd = R.ColliderDesc.cuboid(c.h[0], c.h[1], c.h[2]);
      else if (c.s === 'cyl') cd = R.ColliderDesc.cylinder(c.hh, c.r);
      else if (c.s === 'hull') {
        cd = R.ColliderDesc.convexHull(new Float32Array(c.pts));
        if (!cd) {
          // degenerate hull: fall back to its bounding box
          const b = boundsOf(c.pts);
          cd = R.ColliderDesc.cuboid((b[3] - b[0]) / 2, (b[4] - b[1]) / 2, (b[5] - b[2]) / 2).setTranslation((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2);
        }
      }
      if (c.p) cd.setTranslation(c.p[0], c.p[1], c.p[2]);
      if (c.yaw) {
        _q2.setFromAxisAngle(_v2.set(0, 1, 0), c.yaw);
        cd.setRotation({ x: _q2.x, y: _q2.y, z: _q2.z, w: _q2.w });
      }
      cd.setFriction(bp.friction ?? 0.7).setRestitution(bp.restitution ?? 0.05).setCollisionGroups(bp.groups ?? GROUPS_WORLD);
      if (bp.dynamic) cd.setMass((bp.mass * vols[i]) / total);
      if (bp.contactEvents) {
        // report hard knocks to physics.onContactForce (used by breakable things)
        cd.setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(bp.contactThreshold ?? 400);
      }
      const col = this.world.createCollider(cd, body);
      colliders.push(col);
      this._byHandle.set(col.handle, prop);
    });

    prop.mesh = mesh;
    prop.body = body;
    prop.colliders = colliders;
    mesh.userData.prop = prop;
    // surface marks (blood, bullet holes) are painted by the shared surface shader
    prop.surface = this.surfaceFx && !bp.noMarks ? this.surfaceFx.attach(mesh, { kind: prop.material }) : null;
    this.props.push(prop);
    if (prop.dynamic) this._dynamic.push(prop);
    const fp = { prop, x: 0, z: 0, hx: prop.hx, hz: prop.hz, yaw: 0, height: 0, base: 0, radius: 0, dynamic: prop.dynamic, group: prop.group };
    prop._fp = fp;
    this._footprints.push(fp);
    this.version++;
    return prop;
  }

  /** Copy the dynamic bodies' transforms to their meshes. Call after the physics step. */
  update(dt) {
    for (const p of this._dynamic) {
      const b = p.body;
      const asleep = b.isSleeping();
      if (asleep && p._synced) continue;
      const t = b.translation();
      if (t.y < -25 || !Number.isFinite(t.y)) {
        this._sendHome(p, false);
        continue;
      }
      // speed limit: nothing in a house moves faster than something thrown by a blast (insurance
      // against solver blow-ups: a squeezed or overlapping body must not leave like a shell)
      if (!asleep) {
        const v = b.linvel(), v2 = v.x * v.x + v.y * v.y + v.z * v.z;
        const lim = this.maxSpeed;
        if (v2 > lim * lim) { const k = lim / Math.sqrt(v2); b.setLinvel({ x: v.x * k, y: v.y * k, z: v.z * k }, true); }
        const w = b.angvel(), w2 = w.x * w.x + w.y * w.y + w.z * w.z;
        if (w2 > 900) { const k = 30 / Math.sqrt(w2); b.setAngvel({ x: w.x * k, y: w.y * k, z: w.z * k }, true); }
      }
      const r = b.rotation();
      p.mesh.position.set(t.x, t.y, t.z);
      p.mesh.quaternion.set(r.x, r.y, r.z, r.w);
      p._synced = asleep;
      p._fpDirty = true;
    }
  }

  /**
   * Nearest prop along a ray. origin / dir: Vector3 (dir need not be unit length).
   * Returns { t, point, normal, prop, collider } or null; t is the distance in metres.
   * opts.exclude: a Prop to skip (to carry a bullet on past something it went through).
   */
  raycast(origin, dir, maxDist = 500, opts) {
    const l = Math.hypot(dir.x, dir.y, dir.z);
    if (!(l > 0)) return null;
    const ray = this._ray;
    ray.origin.x = origin.x;
    ray.origin.y = origin.y;
    ray.origin.z = origin.z;
    ray.dir.x = dir.x / l;
    ray.dir.y = dir.y / l;
    ray.dir.z = dir.z / l;
    this._exclude = (opts && opts.exclude) || null;
    this._only = (opts && opts.only) || null;
    const hit = this.world.castRayAndGetNormal(ray, maxDist, true, undefined, undefined, undefined, undefined, this._filter);
    this._exclude = this._only = null;
    if (!hit) return null;
    const prop = this._byHandle.get(hit.collider.handle);
    if (!prop) return null;
    const t = hit.timeOfImpact;
    return {
      t,
      point: new THREE.Vector3(origin.x + ray.dir.x * t, origin.y + ray.dir.y * t, origin.z + ray.dir.z * t),
      normal: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z),
      prop,
      collider: hit.collider,
    };
  }

  /**
   * Where a ray that entered `prop` at distance tEnter leaves it again (for exit holes and for
   * continuing a penetrating shot). Returns { t, point, normal } with the outward normal at the
   * exit, or null if it never re-emerges within `reach` metres.
   */
  exit(prop, origin, dir, tEnter, reach = 8) {
    const l = Math.hypot(dir.x, dir.y, dir.z) || 1;
    const dx = dir.x / l, dy = dir.y / l, dz = dir.z / l;
    const far = tEnter + reach;
    const ray = this._ray;
    ray.origin.x = origin.x + dx * far;
    ray.origin.y = origin.y + dy * far;
    ray.origin.z = origin.z + dz * far;
    ray.dir.x = -dx;
    ray.dir.y = -dy;
    ray.dir.z = -dz;
    this._only = prop;
    this._exclude = null;
    const hit = this.world.castRayAndGetNormal(ray, reach, true, undefined, undefined, undefined, undefined, this._filter);
    this._only = null;
    if (!hit) return null;
    const t = far - hit.timeOfImpact;
    return {
      t,
      point: new THREE.Vector3(origin.x + dx * t, origin.y + dy * t, origin.z + dz * t),
      normal: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z),
    };
  }

  /** The prop a Rapier collider (or collider handle) belongs to, or null. */
  propOf(collider) {
    return this._byHandle.get(typeof collider === 'number' ? collider : collider.handle) || null;
  }

  /**
   * Oriented boxes on the floor, one per prop, refreshed from the current transforms:
   *   { prop, x, z, hx, hz, yaw, height, base, radius, dynamic, group }
   * (x, z) centre; hx / hz half extents along the box's own x / z axes; yaw in radians about +Y
   * (three.js sense: the box's x axis is (cos yaw, 0, -sin yaw)); height / base = world y of the
   * top / bottom of the prop (base > 0 for things stacked on other things); radius > 0 while a
   * round prop stands upright. The array and its objects are reused between calls.
   */
  footprints() {
    for (const p of this.props) if (p._fpDirty) this._refreshFootprint(p);
    return this._footprints;
  }

  _refreshFootprint(p) {
    const fp = p._fp;
    let px, py, pz;
    if (p.dynamic) {
      const t = p.body.translation(), r = p.body.rotation();
      px = t.x; py = t.y; pz = t.z;
      _q.set(r.x, r.y, r.z, r.w);
    } else {
      px = p.home.pos.x; py = p.home.pos.y; pz = p.home.pos.z;
      _q.copy(p.home.quat);
    }
    _ex.set(1, 0, 0).applyQuaternion(_q);
    _ey.set(0, 1, 0).applyQuaternion(_q);
    _ez.set(0, 0, 1).applyQuaternion(_q);
    // the box's x axis follows whichever of the prop's axes lies flattest (its own x when upright)
    let ux = _ex.x, uz = _ex.z, best = Math.hypot(_ex.x, _ex.z);
    const hy = Math.hypot(_ey.x, _ey.z), hzl = Math.hypot(_ez.x, _ez.z);
    if (best < 0.5) {
      if (hy >= hzl) { ux = _ey.x; uz = _ey.z; best = hy; }
      else { ux = _ez.x; uz = _ez.z; best = hzl; }
    }
    ux /= best; uz /= best;
    const vx = -uz, vz = ux; // u rotated a quarter turn; footprint z axis is (sin yaw, 0, cos yaw)
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < 8; i++) {
      const lx = i & 1 ? p.hx : -p.hx, ly = i & 2 ? p.height : 0, lz = i & 4 ? p.hz : -p.hz;
      const wx = _ex.x * lx + _ey.x * ly + _ez.x * lz, wy = _ex.y * lx + _ey.y * ly + _ez.y * lz, wz = _ex.z * lx + _ey.z * ly + _ez.z * lz;
      const a = wx * ux + wz * uz, b = wx * vx + wz * vz;
      if (a < a0) a0 = a;
      if (a > a1) a1 = a;
      if (b < b0) b0 = b;
      if (b > b1) b1 = b;
      if (wy < y0) y0 = wy;
      if (wy > y1) y1 = wy;
    }
    const ca = (a0 + a1) / 2, cb = (b0 + b1) / 2;
    fp.x = px + ux * ca + vx * cb;
    fp.z = pz + uz * ca + vz * cb;
    fp.hx = (a1 - a0) / 2;
    fp.hz = (b1 - b0) / 2;
    fp.yaw = Math.atan2(-uz, ux);
    fp.base = py + y0;
    fp.height = py + y1;
    fp.radius = p.radius && Math.abs(_ey.y) > 0.96 ? p.radius : 0;
    p._fpDirty = false;
  }

  _sendHome(p, wake) {
    const b = p.body, h = p.home;
    b.setTranslation({ x: h.pos.x, y: h.pos.y, z: h.pos.z }, false);
    b.setRotation({ x: h.quat.x, y: h.quat.y, z: h.quat.z, w: h.quat.w }, false);
    b.setLinvel({ x: 0, y: 0, z: 0 }, false);
    b.setAngvel({ x: 0, y: 0, z: 0 }, false);
    b.resetForces(false);
    b.resetTorques(false);
    // (moving a body wakes it on the next tick whatever is asked for here; it then settles again)
    if (wake) b.wakeUp();
    else b.sleep();
    p.mesh.position.copy(h.pos);
    p.mesh.quaternion.copy(h.quat);
    p._synced = false;
    p._fpDirty = true;
  }

  /** Put the dynamic props back where they started (awake, so they settle) and wipe all surface marks. */
  reset() {
    for (const p of this._dynamic) this._sendHome(p, true);
    for (const p of this.props) if (p.surface && p.surface.clear) p.surface.clear();
    this.world.propagateModifiedBodyPositionsToColliders();
  }

  /** Take one prop out of the world for good (broken, swapped for its pieces...). */
  remove(p, { dispose = true } = {}) {
    if (!p || p.removed) return;
    p.removed = true;
    if (p.surface && this.surfaceFx && this.surfaceFx.detach) this.surfaceFx.detach(p.surface);
    this.root.remove(p.mesh);
    if (dispose) {
      p.mesh.geometry.dispose();
      for (const m of Array.isArray(p.mesh.material) ? p.mesh.material : [p.mesh.material]) m.dispose();
    }
    for (const c of p.colliders) this._byHandle.delete(c.handle);
    this.world.removeRigidBody(p.body);
    let i = this.props.indexOf(p);
    if (i >= 0) this.props.splice(i, 1);
    i = this._dynamic.indexOf(p);
    if (i >= 0) this._dynamic.splice(i, 1);
    i = this._footprints.indexOf(p._fp);
    if (i >= 0) this._footprints.splice(i, 1);
    this.version++;
  }

  /** Remove every prop (meshes, bodies, colliders, surface handles). build() calls this first. */
  clear() {
    for (const p of this.props) {
      p.removed = true; // whoever still holds it (cover slots, doors, damage state) can tell
      if (p.surface && this.surfaceFx && this.surfaceFx.detach) this.surfaceFx.detach(p.surface);
      this.root.remove(p.mesh);
      p.mesh.geometry.dispose();
      for (const m of Array.isArray(p.mesh.material) ? p.mesh.material : [p.mesh.material]) m.dispose();
      this.world.removeRigidBody(p.body);
    }
    this.props.length = 0;
    this._dynamic.length = 0;
    this._footprints.length = 0;
    this._byHandle.clear();
    this.version = (this.version || 0) + 1;
  }
}

function boundsOf(pts) {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pts.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (pts[i + k] < b[k]) b[k] = pts[i + k];
      if (pts[i + k] > b[k + 3]) b[k + 3] = pts[i + k];
    }
  }
  return b;
}
// rough volume, only used to share a dynamic prop's mass between its colliders
function colliderVolume(c) {
  if (c.s === 'box') return 8 * c.h[0] * c.h[1] * c.h[2];
  if (c.s === 'cyl') return 2 * c.hh * Math.PI * c.r * c.r;
  const b = boundsOf(c.pts);
  return (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2]) * 0.6;
}

// exposed for tools and tests
export const _internals = { BUILDERS, GB, makeMaterial, CRATE_SIZES, TYRE_H, DRUM_R, DRUM_H, PALLET_H };
export { GB, makeMaterial, BUILDERS };
