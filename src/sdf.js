// Implicit-surface modelling toolkit used to build the characters procedurally:
// signed-distance primitives attached to bones -> smooth union on a grid -> surface nets ->
// normals from the field -> automatic skin weights from the primitives that shaped each vertex.
import * as THREE from 'three';

const V3 = THREE.Vector3;
const DEG = Math.PI / 180;

export function smin(a, b, k) {
  if (k <= 0) return a < b ? a : b;
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return (a < b ? a : b) - h * h * k * 0.25;
}
export const smax = (a, b, k) => -smin(-a, -b, k);
const sstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ---- cheap 3D value noise (for cloth folds etc.): a periodic 64^3 random lattice ------------------
const NT = new Float32Array(64 * 64 * 64);
{
  let h = 0x9e3779b9;
  for (let i = 0; i < NT.length; i++) {
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); h ^= h >>> 15;
    NT[i] = (h >>> 0) / 4294967296;
  }
}
export function noise3(x, y, z) {
  const xf = Math.floor(x), yf = Math.floor(y), zf = Math.floor(z);
  let fx = x - xf, fy = y - yf, fz = z - zf;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
  const x0 = xf & 63, y0 = (yf & 63) << 6, z0 = (zf & 63) << 12;
  const x1 = (x0 + 1) & 63, y1 = ((y0 >> 6) + 1 & 63) << 6, z1 = ((z0 >> 12) + 1 & 63) << 12;
  const a = NT[x0 + y0 + z0], b = NT[x1 + y0 + z0], c = NT[x0 + y1 + z0], d = NT[x1 + y1 + z0];
  const e = NT[x0 + y0 + z1], f = NT[x1 + y0 + z1], g = NT[x0 + y1 + z1], k = NT[x1 + y1 + z1];
  const ab = a + (b - a) * fx, cd = c + (d - c) * fx, ef = e + (f - e) * fx, gk = g + (k - g) * fx;
  const l0 = ab + (cd - ab) * fy, l1 = ef + (gk - ef) * fy;
  return l0 + (l1 - l0) * fz;
}
export function fbm3(x, y, z, oct = 3) {
  let a = 0.5, s = 0, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * noise3(x, y, z);
    n += a;
    x = x * 2.03 + 11.7; y = y * 2.03 + 3.1; z = z * 2.03 + 7.9;
    a *= 0.5;
  }
  return s / n;
}

// ---- primitives ---------------------------------------------------------------------------------
// Definitions use absolute T-pose character coordinates (metres) and name the bone they ride on:
//  { t:'rc', bone, a, b, ra, rb, sx, sz, side }   round cone a->b with elliptical section
//  { t:'el', bone, c, r:[x,y,z], rot:[deg] }      ellipsoid
//  { t:'bx', bone, c, h:[x,y,z], round, rot }     rounded box
//  { t:'pl', bone, c, n }                          half space (inside where dot(p-c,n) < 0)
// common: k (blend radius), op: 'add' | 'sub' | 'int', w: bone name (rigid weight) or chain name,
//         part: region id for wounds, inf: weight-influence scale
export function compilePrim(def, skel) {
  const L = new THREE.Matrix4();
  const lo = new V3(), hi = new V3();
  let sd;
  if (def.t === 'rc') {
    const a = new V3(...def.a), b = new V3(...def.b);
    const y = b.clone().sub(a);
    const len = y.length();
    y.normalize();
    const hint = new V3(...(def.side || (Math.abs(y.x) > 0.8 ? [0, 0, 1] : [1, 0, 0])));
    const x = hint.clone().addScaledVector(y, -hint.dot(y)).normalize();
    const z = new V3().crossVectors(x, y);
    L.makeBasis(x, y, z).setPosition(a);
    const ra = def.ra, rb = def.rb ?? def.ra, sx = def.sx ?? 1, sz = def.sz ?? 1;
    const bb = (ra - rb) / len, aa = Math.sqrt(Math.max(1e-6, 1 - bb * bb));
    const sc = Math.min(sx, sz, 1);
    sd = (px, py, pz) => {
      const qx = Math.sqrt((px / sx) * (px / sx) + (pz / sz) * (pz / sz));
      const k = -bb * qx + aa * py;
      if (k < 0) return (Math.sqrt(qx * qx + py * py) - ra) * sc;
      if (k > aa * len) return (Math.sqrt(qx * qx + (py - len) * (py - len)) - rb) * sc;
      return (qx * aa + py * bb - ra) * sc;
    };
    const rm = Math.max(ra, rb);
    lo.set(-rm * sx, -ra, -rm * sz);
    hi.set(rm * sx, len + rb, rm * sz);
  } else if (def.t === 'el') {
    const r = def.r;
    L.makeRotationFromEuler(new THREE.Euler(...(def.rot || [0, 0, 0]).map((d) => d * DEG))).setPosition(...def.c);
    const ix = 1 / r[0], iy = 1 / r[1], iz = 1 / r[2];
    const rmin = Math.min(r[0], r[1], r[2]);
    sd = (px, py, pz) => {
      const ax = px * ix, ay = py * iy, az = pz * iz;
      const k0 = Math.sqrt(ax * ax + ay * ay + az * az);
      if (k0 < 0.02) return -rmin;
      const k1 = Math.sqrt(ax * ix * ax * ix + ay * iy * ay * iy + az * iz * az * iz);
      return (k0 * (k0 - 1)) / k1;
    };
    lo.set(-r[0], -r[1], -r[2]);
    hi.set(r[0], r[1], r[2]);
  } else if (def.t === 'bx') {
    const h = def.h, rd = def.round ?? 0.01;
    L.makeRotationFromEuler(new THREE.Euler(...(def.rot || [0, 0, 0]).map((d) => d * DEG))).setPosition(...def.c);
    sd = (px, py, pz) => {
      const qx = Math.abs(px) - h[0] + rd, qy = Math.abs(py) - h[1] + rd, qz = Math.abs(pz) - h[2] + rd;
      const mx = qx > 0 ? qx : 0, my = qy > 0 ? qy : 0, mz = qz > 0 ? qz : 0;
      return Math.sqrt(mx * mx + my * my + mz * mz) + Math.min(Math.max(qx, qy, qz), 0) - rd;
    };
    lo.set(-h[0], -h[1], -h[2]);
    hi.set(h[0], h[1], h[2]);
  } else if (def.t === 'to') {
    // torus around the local Y axis (major radius R, tube radius r); sy squashes the tube vertically
    const R = def.R, r = def.r, sy = def.sy ?? 1;
    L.makeRotationFromEuler(new THREE.Euler(...(def.rot || [0, 0, 0]).map((d) => d * DEG))).setPosition(...def.c);
    sd = (px, py, pz) => { const a = Math.sqrt(px * px + pz * pz) - R, b = py / sy; return (Math.sqrt(a * a + b * b) - r) * Math.min(1, sy); };
    lo.set(-R - r, -r * sy, -R - r);
    hi.set(R + r, r * sy, R + r);
  } else if (def.t === 'cy') {
    // capped cylinder along local Y: radius r, half height hh, edge rounding
    const r = def.r, hh = def.hh, rd = def.round ?? 0.001;
    L.makeRotationFromEuler(new THREE.Euler(...(def.rot || [0, 0, 0]).map((d) => d * DEG))).setPosition(...def.c);
    sd = (px, py, pz) => {
      const dx = Math.sqrt(px * px + pz * pz) - r + rd, dy = Math.abs(py) - hh + rd;
      const ex = dx > 0 ? dx : 0, ey = dy > 0 ? dy : 0;
      return Math.min(Math.max(dx, dy), 0) + Math.sqrt(ex * ex + ey * ey) - rd;
    };
    lo.set(-r, -hh, -r);
    hi.set(r, hh, r);
  } else if (def.t === 'pl') {
    const n = new V3(...def.n).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new V3(0, 1, 0), n);
    L.makeRotationFromQuaternion(q).setPosition(...def.c);
    sd = (px, py) => py;
    lo.set(-9, -9, -9);
    hi.set(9, 9, 9);
  } else throw new Error('unknown prim ' + def.t);

  // modifiers: hollow shell of thickness 2*shell, and intersection with other primitives
  if (def.shell) { const s0 = sd, t = def.shell; sd = (px, py, pz) => Math.abs(s0(px, py, pz)) - t; }

  // local -> bind-pose world
  const tp = skel.tpos.get(def.bone);
  if (!tp) throw new Error('prim on unknown bone ' + def.bone);
  const world = new THREE.Matrix4().makeTranslation(-tp.x, -tp.y, -tp.z).multiply(L).premultiply(skel.bind.get(def.bone));
  const inv = world.clone().invert().elements;
  const i0 = inv[0], i1 = inv[1], i2 = inv[2], i4 = inv[4], i5 = inv[5], i6 = inv[6], i8 = inv[8], i9 = inv[9], i10 = inv[10], i12 = inv[12], i13 = inv[13], i14 = inv[14];
  let sdw = (x, y, z) => sd(i0 * x + i4 * y + i8 * z + i12, i1 * x + i5 * y + i9 * z + i13, i2 * x + i6 * y + i10 * z + i14);
  if (def.clip) {
    // keep only what is inside every clip primitive (same bone), softly
    const clips = def.clip.map((c) => compilePrim({ ...c, bone: def.bone }, skel));
    const base = sdw, kc = def.kc ?? 0.002;
    sdw = (x, y, z) => {
      let d = base(x, y, z);
      for (const c of clips) d = smax(d, c.sd(x, y, z), kc);
      return d;
    };
  }
  const prim = {
    def, world, lo, hi,
    k: def.k ?? 0.012,
    op: def.op || 'add',
    sd: sdw,
  };
  if (def.clip) prim.clipBoxes = def.clip.map((c) => compilePrim({ ...c, bone: def.bone }, skel)).filter((c) => c.def.t !== 'pl');
  // world-space AABB
  prim.wmin = new V3(Infinity, Infinity, Infinity);
  prim.wmax = new V3(-Infinity, -Infinity, -Infinity);
  for (let c = 0; c < 8; c++) {
    const p = new V3(c & 1 ? hi.x : lo.x, c & 2 ? hi.y : lo.y, c & 4 ? hi.z : lo.z).applyMatrix4(world);
    prim.wmin.min(p);
    prim.wmax.max(p);
  }
  if (prim.clipBoxes && prim.clipBoxes.length) {
    const mn = prim.wmin.clone(), mx = prim.wmax.clone();
    for (const c of prim.clipBoxes) { mn.max(c.wmin); mx.min(c.wmax); }
    prim.wbox = [mn, mx];
    prim.wmin = mn.clone(); prim.wmax = mx.clone();
  }
  return prim;
}

// mirror a primitive definition across the YZ plane (Left <-> Right)
const swapLR = (s) => (s == null ? s : s.startsWith('Left') ? 'Right' + s.slice(4) : s.startsWith('Right') ? 'Left' + s.slice(5) : s.endsWith('L') ? s.slice(0, -1) + 'R' : s.endsWith('R') ? s.slice(0, -1) + 'L' : s);
export function mirrorPrim(d) {
  const m = { ...d };
  const fx = (v) => (v ? [-v[0], v[1], v[2]] : v);
  m.a = fx(d.a); m.b = fx(d.b); m.c = fx(d.c); m.n = fx(d.n); m.side = fx(d.side);
  if (d.rot) m.rot = [d.rot[0], -d.rot[1], -d.rot[2]];
  m.bone = swapLR(d.bone);
  if (d.clip) m.clip = d.clip.map((c) => mirrorPrim(c));
  if (d.w) m.w = swapLR(d.w);
  if (d.part === 1) m.part = 2; else if (d.part === 2) m.part = 1; else if (d.part === 3) m.part = 4; else if (d.part === 4) m.part = 3;
  return m;
}
export const both = (list) => list.flatMap((d) => [d, mirrorPrim(d)]);

// ---- polygonisation -----------------------------------------------------------------------------
/**
 * prims: compiled primitives (applied in order: all 'add' first, then offset + displacement,
 *        then 'sub' / 'int' in list order)
 * opts: h (cell size), frame (Matrix4: grid space -> world), offset (inflate the union),
 *       disp (x,y,z) => metres added to the field near the surface
 * returns { positions, normals, indices } in world (bind) space
 */
export function polygonize(prims, { h = 0.006, frame = null, offset = 0, disp = null, surface = true } = {}) {
  const T0 = performance.now(); const TT = {};
  const F = frame || new THREE.Matrix4();
  const Finv = F.clone().invert();
  const adds = prims.filter((p) => p.op === 'add');
  const posts = prims.filter((p) => p.op !== 'add');
  // bounds in grid space
  const gmin = new V3(Infinity, Infinity, Infinity), gmax = new V3(-Infinity, -Infinity, -Infinity);
  const boxOf = (p, pad) => {
    const mn = new V3(Infinity, Infinity, Infinity), mx = new V3(-Infinity, -Infinity, -Infinity);
    if (p.wbox) {
      // clipped primitive: its (tighter) world box
      for (let c = 0; c < 8; c++) {
        const q = new V3(c & 1 ? p.wbox[1].x : p.wbox[0].x, c & 2 ? p.wbox[1].y : p.wbox[0].y, c & 4 ? p.wbox[1].z : p.wbox[0].z).applyMatrix4(Finv);
        mn.min(q); mx.max(q);
      }
    } else {
      const M = new THREE.Matrix4().multiplyMatrices(Finv, p.world);
      for (let c = 0; c < 8; c++) {
        const q = new V3(c & 1 ? p.hi.x : p.lo.x, c & 2 ? p.hi.y : p.lo.y, c & 4 ? p.hi.z : p.lo.z).applyMatrix4(M);
        mn.min(q); mx.max(q);
      }
    }
    mn.addScalar(-pad); mx.addScalar(pad);
    return [mn, mx];
  };
  for (const p of adds) {
    const [mn, mx] = boxOf(p, Math.max(0, offset) + h * 2);
    gmin.min(mn); gmax.max(mx);
  }
  const nx = Math.ceil((gmax.x - gmin.x) / h) + 2, ny = Math.ceil((gmax.y - gmin.y) / h) + 2, nz = Math.ceil((gmax.z - gmin.z) / h) + 2;
  const N = nx * ny * nz;
  const grid = new Float32Array(N);
  const fe = F.elements;
  const OP_ADD = 0, OP_SUB = 1, OP_INT = 2;
  const opOf = (p) => (p.op === 'add' ? OP_ADD : p.op === 'sub' ? OP_SUB : OP_INT);
  const posOff = Math.max(0, offset);
  // full field at one point, given the candidate primitives (adds, then offset/disp, then posts)
  // padded world boxes for per-point culling
  for (const p of prims) {
    const pad = p.op === 'add' ? p.k + posOff + h * 2 : p.k + h * 2;
    p._b = p.op === 'int' ? null : [p.wmin.x - pad, p.wmax.x + pad, p.wmin.y - pad, p.wmax.y + pad, p.wmin.z - pad, p.wmax.z + pad];
  }
  const evalAt = (list, x, y, z, withDisp) => {
    let g = 1e3;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.op !== 'add') continue;
      const b = p._b;
      if (x < b[0] || x > b[1] || y < b[2] || y > b[3] || z < b[4] || z > b[5]) continue;
      const d = p.sd(x, y, z);
      g = g > 100 ? d : smin(g, d, p.k);
    }
    if (g > 100) return g;
    g -= offset;
    if (withDisp && disp && Math.abs(g) < h * 3 + Math.abs(offset)) g += disp(x, y, z);
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.op === 'add') continue;
      if (p.op === 'sub') {
        const b = p._b;
        if (x < b[0] || x > b[1] || y < b[2] || y > b[3] || z < b[4] || z > b[5]) continue;
        g = smax(g, -p.sd(x, y, z), p.k);
      } else if (g <= h * 3) g = smax(g, p.sd(x, y, z), p.k);
    }
    return g;
  };

  // ---- coarse pass: the whole field every C cells
  const C = 4;
  const cx = Math.ceil((nx - 1) / C) + 1, cy = Math.ceil((ny - 1) / C) + 1, cz = Math.ceil((nz - 1) / C) + 1;
  const coarse = new Float32Array(cx * cy * cz);
  // primitive boxes in coarse-cell units (inclusive ranges), padded by their blend radius
  const boxes = prims.map((p) => {
    if (p.op === 'int') return [0, cx - 1, 0, cy - 1, 0, cz - 1];
    const pad = p.op === 'add' ? p.k + posOff + h * 2 : p.k + h * 2;
    const [mn, mx] = boxOf(p, pad);
    return [
      Math.max(0, Math.floor((mn.x - gmin.x) / (h * C))), Math.min(cx - 1, Math.ceil((mx.x - gmin.x) / (h * C))),
      Math.max(0, Math.floor((mn.y - gmin.y) / (h * C))), Math.min(cy - 1, Math.ceil((mx.y - gmin.y) / (h * C))),
      Math.max(0, Math.floor((mn.z - gmin.z) / (h * C))), Math.min(cz - 1, Math.ceil((mx.z - gmin.z) / (h * C))),
    ];
  });
  const worldOf = (gx, gy, gz, out) => {
    out[0] = fe[0] * gx + fe[4] * gy + fe[8] * gz + fe[12];
    out[1] = fe[1] * gx + fe[5] * gy + fe[9] * gz + fe[13];
    out[2] = fe[2] * gx + fe[6] * gy + fe[10] * gz + fe[14];
  };
  const W = [0, 0, 0];
  coarse.fill(1e3);
  const cxy = cx * cy;
  const loopC = (pi, fn) => {
    const b = boxes[pi];
    for (let k = b[4]; k <= b[5]; k++) for (let j = b[2]; j <= b[3]; j++) for (let i = b[0]; i <= b[1]; i++) {
      worldOf(gmin.x + i * C * h, gmin.y + j * C * h, gmin.z + k * C * h, W);
      fn(i + j * cx + k * cxy, W[0], W[1], W[2]);
    }
  };
  for (let pi = 0; pi < prims.length; pi++) {
    const p = prims[pi];
    if (p.op !== 'add') continue;
    loopC(pi, (id, x, y, z) => { const d = p.sd(x, y, z), g = coarse[id]; coarse[id] = g > 100 ? d : smin(g, d, p.k); });
  }
  for (let id = 0; id < coarse.length; id++) if (coarse[id] < 100) coarse[id] -= offset;
  for (let pi = 0; pi < prims.length; pi++) {
    const p = prims[pi];
    if (p.op === 'add') continue;
    if (p.op === 'sub') loopC(pi, (id, x, y, z) => { const g = coarse[id]; if (g < 100) coarse[id] = smax(g, -p.sd(x, y, z), p.k); });
    else loopC(pi, (id, x, y, z) => { const g = coarse[id]; if (g < 100 && g <= h * C * 3) coarse[id] = smax(g, p.sd(x, y, z), p.k); });
  }
  for (let id = 0; id < coarse.length; id++) if (coarse[id] > 100) coarse[id] = h * C * 4;
  TT.coarse = performance.now() - T0;
  // fine values exist only near the surface; elsewhere the coarse field is interpolated on demand
  const exact = new Uint8Array(N);
  const coarseAt = (i, j, k) => {
    const fi = i / C, fj = j / C, fk = k / C;
    const i0 = Math.min(cx - 2, Math.floor(fi)), j0 = Math.min(cy - 2, Math.floor(fj)), k0 = Math.min(cz - 2, Math.floor(fk));
    const tx = fi - i0, ty = fj - j0, tz = fk - k0;
    const b = i0 + j0 * cx + k0 * cxy;
    const c00 = coarse[b] + (coarse[b + 1] - coarse[b]) * tx;
    const c10 = coarse[b + cx] + (coarse[b + cx + 1] - coarse[b + cx]) * tx;
    const c01 = coarse[b + cxy] + (coarse[b + cxy + 1] - coarse[b + cxy]) * tx;
    const c11 = coarse[b + cxy + cx] + (coarse[b + cxy + cx + 1] - coarse[b + cxy + cx]) * tx;
    const a = c00 + (c10 - c00) * ty, bb = c01 + (c11 - c01) * ty;
    return a + (bb - a) * tz;
  };
  const gv = (i, j, k) => { const id = i + j * nx + k * nx * ny; return exact[id] ? grid[id] : coarseAt(i, j, k); };
  TT.fill = performance.now() - T0;
  // ---- narrow band: exact evaluation in coarse cells near the surface
  let marked = null;
  {
    const thr = 1.9 * C * h + (disp ? 0.007 : 0);
    const ncell = cx * cy * cz;
    const mark = new Uint8Array(ncell);
    for (let k = 0; k < cz - 1; k++) for (let j = 0; j < cy - 1; j++) for (let i = 0; i < cx - 1; i++) {
      const b = i + j * cx + k * cx * cy;
      let neg = 0, near = false;
      for (let c = 0; c < 8; c++) {
        const v = coarse[b + (c & 1) + (c & 2 ? cx : 0) + (c & 4 ? cx * cy : 0)];
        if (v < 0) neg++;
        if (Math.abs(v) < thr) near = true;
      }
      if (near || (neg > 0 && neg < 8)) mark[b] = 1;
    }
    const mk = mark;
    marked = mark;
    const P = prims.length;
    const list = [];
    // two-level refinement inside each marked coarse cell: exact values on the half-resolution
    // lattice first, then exact fine values only in the sub-cells the surface can cross
    const thr2 = 1.8 * 2 * h + (disp ? 0.0015 : 0);
    const L = new Float32Array(125); // 5x5x5 local values
    const cv = new Float32Array(8);
    const done = new Uint8Array(125);
    for (let k = 0; k < cz - 1; k++) for (let j = 0; j < cy - 1; j++) for (let i = 0; i < cx - 1; i++) {
      if (!mk[i + j * cx + k * cx * cy]) continue;
      list.length = 0;
      for (let pi = 0; pi < P; pi++) {
        const b = boxes[pi];
        if (i + 1 < b[0] || i > b[1] || j + 1 < b[2] || j > b[3] || k + 1 < b[4] || k > b[5]) continue;
        list.push(prims[pi]);
      }
      if (!list.length) continue;
      const fi0 = i * C, fj0 = j * C, fk0 = k * C;
      done.fill(0);
      const ev = (a, b, c) => {
        const li = a + b * 5 + c * 25;
        if (done[li]) return L[li];
        done[li] = 1;
        const fi = fi0 + a, fj = fj0 + b, fk = fk0 + c;
        if (fi >= nx || fj >= ny || fk >= nz) return (L[li] = 1e3);
        worldOf(gmin.x + fi * h, gmin.y + fj * h, gmin.z + fk * h, W);
        const g = evalAt(list, W[0], W[1], W[2], true);
        return (L[li] = g < 100 ? g : coarseAt(fi, fj, fk));
      };
      for (let c = 0; c <= 4; c += 2) for (let b = 0; b <= 4; b += 2) for (let a = 0; a <= 4; a += 2) ev(a, b, c);
      for (let sc = 0; sc < 2; sc++) for (let sb = 0; sb < 2; sb++) for (let sa = 0; sa < 2; sa++) {
        const a0 = sa * 2, b0 = sb * 2, c0 = sc * 2;
        let neg = 0, near = false;
        for (let q = 0; q < 8; q++) {
          const v = L[(a0 + (q & 1) * 2) + (b0 + (q & 2 ? 2 : 0)) * 5 + (c0 + (q & 4 ? 2 : 0)) * 25];
          cv[q] = v;
          if (v < 0) neg++;
          if (Math.abs(v) < thr2) near = true;
        }
        const isExact = near || (neg > 0 && neg < 8);
        for (let fc = 0; fc <= 2; fc++) for (let fb = 0; fb <= 2; fb++) for (let fa = 0; fa <= 2; fa++) {
          const a = a0 + fa, b = b0 + fb, c = c0 + fc;
          const fi = fi0 + a, fj = fj0 + b, fk = fk0 + c;
          if (fi >= nx || fj >= ny || fk >= nz) continue;
          const li = a + b * 5 + c * 25;
          let v;
          if (isExact) v = ev(a, b, c);
          else if (done[li]) v = L[li];
          else {
            const tx = fa / 2, ty = fb / 2, tz = fc / 2;
            const x00 = cv[0] + (cv[1] - cv[0]) * tx, x10 = cv[2] + (cv[3] - cv[2]) * tx;
            const x01 = cv[4] + (cv[5] - cv[4]) * tx, x11 = cv[6] + (cv[7] - cv[6]) * tx;
            const y0 = x00 + (x10 - x00) * ty, y1 = x01 + (x11 - x01) * ty;
            v = y0 + (y1 - y0) * tz;
          }
          const gi = fi + fj * nx + fk * nx * ny;
          grid[gi] = v; exact[gi] = 1;
        }
      }
    }
  }

  TT.band = performance.now() - T0;
  // ---- surface nets
  const nxy = nx * ny;
  const vidx = new Int32Array(N).fill(-1);
  const pos = [];
  const tris = [];
  const cornerOff = [0, 1, nx, nx + 1, nxy, nxy + 1, nxy + nx, nxy + nx + 1];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const g = new Float32Array(8);
  const strides = [1, nx, nxy];
  const cells = [];
  for (let ck = 0; ck < cz - 1; ck++) for (let cj = 0; cj < cy - 1; cj++) for (let ci = 0; ci < cx - 1; ci++) {
    if (!marked[ci + cj * cx + ck * cxy]) continue;
    const z1 = Math.min(nz - 1, ck * C + C), y1 = Math.min(ny - 1, cj * C + C), x1 = Math.min(nx - 1, ci * C + C);
    for (let z = ck * C; z < z1; z++) for (let y = cj * C; y < y1; y++) for (let x = ci * C; x < x1; x++) {
      const idx = x + y * nx + z * nxy;
      let mask = 0;
      for (let c = 0; c < 8; c++) {
        const v = grid[idx + cornerOff[c]];
        g[c] = v;
        if (v < 0) mask |= 1 << c;
      }
      if (mask === 0 || mask === 255) continue;
      let sx = 0, sy = 0, sz = 0, cnt = 0;
      for (let e = 0; e < 12; e++) {
        const a = edges[e][0], b = edges[e][1];
        const ga = g[a], gb = g[b];
        if (ga < 0 === gb < 0) continue;
        const t = ga / (ga - gb);
        sx += (a & 1) + ((b & 1) - (a & 1)) * t;
        sy += ((a >> 1) & 1) + (((b >> 1) & 1) - ((a >> 1) & 1)) * t;
        sz += ((a >> 2) & 1) + (((b >> 2) & 1) - ((a >> 2) & 1)) * t;
        cnt++;
      }
      vidx[idx] = pos.length / 3;
      pos.push(x + sx / cnt, y + sy / cnt, z + sz / cnt);
      cells.push(idx, mask, x, y, z);
    }
  }
  for (let q = 0; q < cells.length; q += 5) {
    const idx = cells[q], mask = cells[q + 1], x = cells[q + 2], y = cells[q + 3], z = cells[q + 4];
    // quads around the three edges leaving corner 0
    const c0 = mask & 1;
    for (let d = 0; d < 3; d++) {
      const cd = (mask >> (d === 0 ? 1 : d === 1 ? 2 : 4)) & 1;
      if (c0 === cd) continue;
      const u = (d + 1) % 3, v = (d + 2) % 3;
      const cu = u === 0 ? x : u === 1 ? y : z, cv = v === 0 ? x : v === 1 ? y : z;
      if (cu === 0 || cv === 0) continue;
      const du = strides[u], dv = strides[v];
      const a = vidx[idx], b = vidx[idx - du], c = vidx[idx - du - dv], e2 = vidx[idx - dv];
      if (b < 0 || c < 0 || e2 < 0) continue;
      if (c0) tris.push(a, e2, c, a, c, b);
      else tris.push(a, b, c, a, c, e2);
    }
  }

  TT.nets = performance.now() - T0;
  // ---- project onto the isosurface and take normals from the field (trilinear grid gradient)
  const coarseAtF = (x, y, z) => {
    const fi = Math.max(0, x) / C, fj = Math.max(0, y) / C, fk = Math.max(0, z) / C;
    const i0 = Math.min(cx - 2, Math.floor(fi)), j0 = Math.min(cy - 2, Math.floor(fj)), k0 = Math.min(cz - 2, Math.floor(fk));
    const tx = Math.min(1, fi - i0), ty = Math.min(1, fj - j0), tz = Math.min(1, fk - k0);
    const b = i0 + j0 * cx + k0 * cxy;
    const c00 = coarse[b] + (coarse[b + 1] - coarse[b]) * tx;
    const c10 = coarse[b + cx] + (coarse[b + cx + 1] - coarse[b + cx]) * tx;
    const c01 = coarse[b + cxy] + (coarse[b + cxy + 1] - coarse[b + cxy]) * tx;
    const c11 = coarse[b + cxy + cx] + (coarse[b + cxy + cx + 1] - coarse[b + cxy + cx]) * tx;
    const a = c00 + (c10 - c00) * ty, bb = c01 + (c11 - c01) * ty;
    return a + (bb - a) * tz;
  };
  const sample = (x, y, z) => {
    const xi = Math.min(nx - 2, Math.max(0, Math.floor(x))), yi = Math.min(ny - 2, Math.max(0, Math.floor(y))), zi = Math.min(nz - 2, Math.max(0, Math.floor(z)));
    const i = xi + yi * nx + zi * nxy;
    if (!(exact[i] & exact[i + 1] & exact[i + nx] & exact[i + nx + 1] & exact[i + nxy] & exact[i + nxy + 1] & exact[i + nxy + nx] & exact[i + nxy + nx + 1])) return coarseAtF(x, y, z);
    const fx = x - xi, fy = y - yi, fz = z - zi;
    const a = grid[i] + (grid[i + 1] - grid[i]) * fx, b = grid[i + nx] + (grid[i + nx + 1] - grid[i + nx]) * fx;
    const d = grid[i + nxy] + (grid[i + nxy + 1] - grid[i + nxy]) * fx, e = grid[i + nxy + nx] + (grid[i + nxy + nx + 1] - grid[i + nxy + nx]) * fx;
    const ab = a + (b - a) * fy, de = d + (e - d) * fy;
    return ab + (de - ab) * fz;
  };
  // like sample, but open space outside the grid
  const sampleOpen = (x, y, z) => {
    if (x < 0 || y < 0 || z < 0 || x > nx - 1 || y > ny - 1 || z > nz - 1) return h * 8;
    return Math.min(h * 8, sample(x, y, z));
  };
  const nv = pos.length / 3;
  const positions = new Float32Array(nv * 3), normals = new Float32Array(nv * 3);
  const p = new V3(), n = new V3();
  const E = 0.6;
  for (let i = 0; i < nv; i++) {
    let x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    for (let it = 0; it < 2; it++) {
      n.set(sample(x + E, y, z) - sample(x - E, y, z), sample(x, y + E, z) - sample(x, y - E, z), sample(x, y, z + E) - sample(x, y, z - E));
      const l = n.length();
      if (l < 1e-9) break;
      n.multiplyScalar(1 / l);
      const d = sample(x, y, z) / h; // in cells
      const s = Math.max(-0.7, Math.min(0.7, d));
      x -= n.x * s; y -= n.y * s; z -= n.z * s;
    }
    n.set(sample(x + E, y, z) - sample(x - E, y, z), sample(x, y + E, z) - sample(x, y - E, z), sample(x, y, z + E) - sample(x, y, z - E)).normalize();
    p.set(gmin.x + x * h, gmin.y + y * h, gmin.z + z * h).applyMatrix4(F);
    n.transformDirection(F);
    positions[i * 3] = p.x; positions[i * 3 + 1] = p.y; positions[i * 3 + 2] = p.z;
    normals[i * 3] = n.x; normals[i * 3 + 1] = n.y; normals[i * 3 + 2] = n.z;
  }
  TT.project = performance.now() - T0;
  // ---- surface measures for shading, from the field: ambient occlusion, mean curvature, thinness
  const surf = new Float32Array(nv * 4);
  if (surface) {
    const aoD = [0.003, 0.007, 0.013, 0.024].map((d) => d / h);
    const aoW = [0.32, 0.3, 0.24, 0.14];
    const thD = [0.002, 0.004, 0.007, 0.011].map((d) => d / h);
    const ce = 1.5;
    const Fi = Finv.elements;
    for (let i = 0; i < nv; i++) {
      // back to grid coordinates (cells)
      const wx = positions[i * 3], wy = positions[i * 3 + 1], wz = positions[i * 3 + 2];
      const gx = (Fi[0] * wx + Fi[4] * wy + Fi[8] * wz + Fi[12] - gmin.x) / h;
      const gy = (Fi[1] * wx + Fi[5] * wy + Fi[9] * wz + Fi[13] - gmin.y) / h;
      const gz = (Fi[2] * wx + Fi[6] * wy + Fi[10] * wz + Fi[14] - gmin.z) / h;
      n.set(normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]).transformDirection(Finv);
      let occ = 0;
      for (let k = 0; k < 4; k++) {
        const d = aoD[k];
        const f = sampleOpen(gx + n.x * d, gy + n.y * d, gz + n.z * d) / h;
        occ += aoW[k] * Math.max(0, Math.min(1, (d - f) / d));
      }
      const f0 = sampleOpen(gx, gy, gz);
      const lap = (sampleOpen(gx + ce, gy, gz) + sampleOpen(gx - ce, gy, gz) + sampleOpen(gx, gy + ce, gz) + sampleOpen(gx, gy - ce, gz) + sampleOpen(gx, gy, gz + ce) + sampleOpen(gx, gy, gz - ce) - 6 * f0) / (ce * ce * h);
      let thin = 0;
      for (let k = 0; k < 4; k++) {
        const d = thD[k];
        const f = sampleOpen(gx - n.x * d, gy - n.y * d, gz - n.z * d) / h;
        thin += Math.max(0, Math.min(1, f / d + 1)) * 0.25;
      }
      surf[i * 4] = 1 - Math.min(1, occ * 1.25);
      surf[i * 4 + 1] = Math.max(-1, Math.min(1, lap * 0.5 * 0.01)); // mean curvature, 1 = 1 cm radius
      surf[i * 4 + 2] = thin;
    }
  }

  // make sure the winding agrees with the outward normals
  let agree = 0;
  const a = new V3(), b = new V3(), c = new V3();
  const step = Math.max(1, Math.floor(tris.length / 3 / 400)) * 3;
  for (let t = 0; t < tris.length; t += step) {
    a.fromArray(positions, tris[t] * 3); b.fromArray(positions, tris[t + 1] * 3); c.fromArray(positions, tris[t + 2] * 3);
    b.sub(a); c.sub(a); b.cross(c);
    n.fromArray(normals, tris[t] * 3);
    agree += b.dot(n) > 0 ? 1 : -1;
  }
  const indices = new Uint32Array(tris);
  if (agree < 0) for (let t = 0; t < indices.length; t += 3) { const q = indices[t + 1]; indices[t + 1] = indices[t + 2]; indices[t + 2] = q; }
  TT.end = performance.now() - T0; TT.cells = N;
  polygonize.last = TT;
  return { positions, normals, indices, surf };
}

// ---- automatic skin weights ---------------------------------------------------------------------
/**
 * skel: { names[], index: Map(name->i), bindPos: Map(name -> Vector3), tails: Map(name -> Vector3) }
 * chains: { name: { bones: [names], half: [blend half widths for joints 1..n-1], roll: {bone, from} } }
 * Each vertex blends the weights proposed by the primitives that shaped it (closest ones dominate).
 */
export function computeWeights(mesh, prims, skel, chains, sigma = 0.008) {
  const nv = mesh.positions.length / 3;
  const skinIndex = new Uint16Array(nv * 4), skinWeight = new Float32Array(nv * 4), part = new Float32Array(nv), zone = new Uint8Array(nv);
  const adds = prims.filter((p) => p.op === 'add' && p.def.w);
  const nb = skel.names.length;
  const acc = new Float32Array(nb);
  const touched = [];
  const ds = new Float32Array(adds.length);
  const pad = sigma * 5;
  // precomputed chain joints
  const cj = {};
  for (const [name, ch] of Object.entries(chains)) {
    const J = ch.bones.map((b) => skel.bindPos.get(b));
    const axes = ch.bones.map((b, i) => {
      const next = i + 1 < ch.bones.length ? J[i + 1] : skel.tails.get(b);
      return next.clone().sub(J[i]).normalize();
    });
    cj[name] = { J, axes, idx: ch.bones.map((b) => skel.index.get(b)), half: ch.half, roll: ch.roll ? { at: ch.bones.indexOf(ch.roll.from), idx: skel.index.get(ch.roll.bone), len: skel.bindPos.get(ch.bones[ch.bones.indexOf(ch.roll.from) + 1]).distanceTo(skel.bindPos.get(ch.roll.from)) } : null };
  }
  const add = (bi, w) => {
    if (w <= 0) return;
    if (acc[bi] === 0) touched.push(bi);
    acc[bi] += w;
  };
  for (let v = 0; v < nv; v++) {
    const x = mesh.positions[v * 3], y = mesh.positions[v * 3 + 1], z = mesh.positions[v * 3 + 2];
    let dmin = Infinity, best = -1;
    for (let i = 0; i < adds.length; i++) {
      const p = adds[i];
      if (x < p.wmin.x - pad || x > p.wmax.x + pad || y < p.wmin.y - pad || y > p.wmax.y + pad || z < p.wmin.z - pad || z > p.wmax.z + pad) { ds[i] = 1e3; continue; }
      const d = p.sd(x, y, z) - (p.def.bias || 0);
      ds[i] = d;
      if (d < dmin) { dmin = d; best = i; }
    }
    touched.length = 0;
    for (let i = 0; i < adds.length; i++) {
      if (ds[i] > 100) continue;
      const inf = Math.exp(-(ds[i] - dmin) / sigma);
      if (inf < 0.02) continue;
      const w = adds[i].def.w;
      const ch = cj[w];
      if (!ch) { add(skel.index.get(w), inf); continue; }
      let T = inf;
      const n = ch.idx.length;
      for (let j = 1; j < n; j++) {
        const Jp = ch.J[j], ax = ch.axes[j];
        const s = (x - Jp.x) * ax.x + (y - Jp.y) * ax.y + (z - Jp.z) * ax.z;
        const hw = ch.half[j - 1];
        const t = sstep(-hw, hw, s);
        let wPrev = T * (1 - t);
        if (ch.roll && ch.roll.at === j - 1 && wPrev > 0) {
          // part of the forearm follows the wrist twist
          const Jr = ch.J[j - 1], ar = ch.axes[j - 1];
          const u = ((x - Jr.x) * ar.x + (y - Jr.y) * ar.y + (z - Jr.z) * ar.z) / ch.roll.len;
          const r = sstep(0.2, 0.9, u);
          add(ch.roll.idx, wPrev * r);
          wPrev *= 1 - r;
        }
        add(ch.idx[j - 1], wPrev);
        T *= t;
        if (T < 1e-4) break;
      }
      add(ch.idx[n - 1], T);
    }
    // keep the four largest
    touched.sort((p, q) => acc[q] - acc[p]);
    let sum = 0;
    const m = Math.min(4, touched.length);
    for (let i = 0; i < m; i++) sum += acc[touched[i]];
    for (let i = 0; i < 4; i++) {
      skinIndex[v * 4 + i] = i < m ? touched[i] : 0;
      skinWeight[v * 4 + i] = i < m ? acc[touched[i]] / sum : 0;
    }
    for (const t of touched) acc[t] = 0;
    part[v] = best >= 0 ? adds[best].def.part || 0 : 0;
    zone[v] = best >= 0 ? adds[best].def.zone || 0 : 0;
  }
  mesh.skinIndex = skinIndex;
  mesh.skinWeight = skinWeight;
  mesh.part = part;
  mesh.zone = zone;
  return mesh;
}

// Re-weight vertices toward an extra bone using a mask function (used for the face rig).
export function maskWeights(mesh, boneIndex, maskFn) {
  const nv = mesh.positions.length / 3;
  for (let v = 0; v < nv; v++) {
    const m = maskFn(mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]);
    if (m <= 0.002) continue;
    const o = v * 4;
    // scale existing, then put the mask weight into the smallest slot (or an existing slot for this bone)
    let slot = -1, small = 0;
    for (let i = 0; i < 4; i++) {
      mesh.skinWeight[o + i] *= 1 - m;
      if (mesh.skinIndex[o + i] === boneIndex && mesh.skinWeight[o + i] > 0) slot = i;
      if (mesh.skinWeight[o + i] < mesh.skinWeight[o + small]) small = i;
    }
    if (slot < 0) { slot = small; mesh.skinWeight[o + slot] = 0; mesh.skinIndex[o + slot] = boneIndex; }
    mesh.skinWeight[o + slot] += m;
    let s = 0;
    for (let i = 0; i < 4; i++) s += mesh.skinWeight[o + i];
    for (let i = 0; i < 4; i++) mesh.skinWeight[o + i] /= s;
  }
}

// Mirror a finished mesh across the YZ plane, remapping bones through `boneMap` (index -> index).
export function mirrorMesh(mesh, boneMap, partMap = { 1: 2, 2: 1, 3: 4, 4: 3 }) {
  const out = {
    positions: new Float32Array(mesh.positions), normals: new Float32Array(mesh.normals), indices: new Uint32Array(mesh.indices),
    skinIndex: new Uint16Array(mesh.skinIndex), skinWeight: new Float32Array(mesh.skinWeight), part: new Float32Array(mesh.part),
  };
  for (let i = 0; i < out.positions.length; i += 3) { out.positions[i] = -out.positions[i]; out.normals[i] = -out.normals[i]; }
  for (let i = 0; i < out.indices.length; i += 3) { const t = out.indices[i + 1]; out.indices[i + 1] = out.indices[i + 2]; out.indices[i + 2] = t; }
  for (let i = 0; i < out.skinIndex.length; i++) out.skinIndex[i] = boneMap[out.skinIndex[i]];
  for (let i = 0; i < out.part.length; i++) out.part[i] = partMap[out.part[i]] ?? out.part[i];
  if (mesh.extra) out.extra = new Float32Array(mesh.extra);
  if (mesh.surf) out.surf = new Float32Array(mesh.surf);
  if (mesh.zone) out.zone = new Uint8Array(mesh.zone);
  return out;
}

export function toGeometry(mesh) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
  g.setAttribute('skinIndex', new THREE.BufferAttribute(mesh.skinIndex, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(mesh.skinWeight, 4));
  g.setAttribute('aPart', new THREE.BufferAttribute(mesh.part, 1));
  if (mesh.extra) g.setAttribute('aExtra', new THREE.BufferAttribute(mesh.extra, 1));
  const nv = mesh.positions.length / 3;
  g.setAttribute('aSurf', new THREE.BufferAttribute(mesh.surf || new Float32Array(nv * 4), 4));
  // material zones 1..4 as a one-hot vector, so they blend cleanly across triangles
  const zh = new Uint8Array(nv * 4);
  if (mesh.zone) for (let i = 0; i < nv; i++) { const z = mesh.zone[i]; if (z >= 1 && z <= 4) zh[i * 4 + z - 1] = 255; }
  g.setAttribute('aZone', new THREE.BufferAttribute(zh, 4, true));
  g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}
