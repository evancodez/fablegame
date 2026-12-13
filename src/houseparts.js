// Geometry helpers for the house: a multi-material mesh builder that works in world coordinates
// (so textures line up from one wall piece to the next) and the builders for door leaves, light
// fittings and other small joinery.
import * as THREE from 'three';
import { GB } from './props.js';

export const WHITE = [1, 1, 1];
/** sRGB hex -> linear [r, g, b] (vertex colours multiply the albedo in linear space) */
export const lin = (hex) => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};
export const mulc = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const TAU = Math.PI * 2;

/**
 * Collects quads per material. Positions are given in world space and written relative to the
 * origin (the prop's own origin); UVs come from the world position and the material's
 * `userData.tile` (metres per repeat), so a brick course or a floorboard continues unbroken
 * across neighbouring meshes.
 */
export class MB {
  constructor(M, ox = 0, oy = 0, oz = 0) {
    this.M = M;
    this.ox = ox;
    this.oy = oy;
    this.oz = oz;
    this.parts = new Map();
  }
  gb(mat) {
    let g = this.parts.get(mat);
    if (!g) {
      if (!this.M[mat]) throw new Error('house: unknown material ' + mat);
      g = new GB();
      this.parts.set(mat, g);
    }
    return g;
  }
  /** planar quad a-b-c-d (world [x, y, z], around the outline) facing n. o.swap turns the texture a quarter turn */
  quad(mat, a, b, c, d, n, col = WHITE, o) {
    const g = this.gb(mat);
    const tile = this.M[mat].userData.tile || [1, 1];
    const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
    const swap = o && o.swap;
    const idx = [];
    for (const p of [a, b, c, d]) {
      let u, v;
      if (ay >= ax && ay >= az) {
        u = p[0];
        v = p[2];
      } else if (ax > az) {
        u = p[2];
        v = p[1];
      } else {
        u = p[0];
        v = p[1];
      }
      if (swap) {
        const s = u;
        u = v;
        v = s;
      }
      idx.push(g.v(p[0] - this.ox, p[1] - this.oy, p[2] - this.oz, n[0], n[1], n[2], u / tile[0], v / tile[1], col));
    }
    g.quadN(idx[0], idx[1], idx[2], idx[3]);
  }
  tri(mat, a, b, c, n, col = WHITE) {
    const g = this.gb(mat);
    const tile = this.M[mat].userData.tile || [1, 1];
    const idx = [];
    for (const p of [a, b, c]) idx.push(g.v(p[0] - this.ox, p[1] - this.oy, p[2] - this.oz, n[0], n[1], n[2], p[0] / tile[0], p[2] / tile[1], col));
    g.triN(idx[0], idx[1], idx[2]);
  }
  /** axis-aligned box; faces: which to emit, lower case = the min side, upper case = the max side */
  box(mat, x0, y0, z0, x1, y1, z1, col = WHITE, faces = 'xXyYzZ', o) {
    if (x1 < x0) [x0, x1] = [x1, x0];
    if (y1 < y0) [y0, y1] = [y1, y0];
    if (z1 < z0) [z0, z1] = [z1, z0];
    for (const f of faces) {
      if (f === 'x') this.quad(mat, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], col, o);
      else if (f === 'X') this.quad(mat, [x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], [1, 0, 0], col, o);
      else if (f === 'y') this.quad(mat, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], col, o);
      else if (f === 'Y') this.quad(mat, [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], [0, 1, 0], col, o);
      else if (f === 'z') this.quad(mat, [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [0, 0, -1], col, o);
      else if (f === 'Z') this.quad(mat, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], col, o);
    }
  }
  /** cylinder / cone frustum between two points (radius r0 at p0, r1 at p1), smooth sides, optional caps */
  cyl(mat, p0, p1, r0, r1, segs = 10, col = WHITE, caps = 'ab', inside = false) {
    const g = this.gb(mat);
    const ax = new THREE.Vector3(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
    const len = ax.length();
    ax.normalize();
    const e1 = new THREE.Vector3(Math.abs(ax.y) > 0.9 ? 1 : 0, Math.abs(ax.y) > 0.9 ? 0 : 1, 0).cross(ax).normalize();
    const e2 = new THREE.Vector3().crossVectors(ax, e1);
    const slope = (r0 - r1) / (len || 1);
    const ra = [], rb = [];
    for (let k = 0; k <= segs; k++) {
      const th = (k / segs) * TAU, c = Math.cos(th), s = Math.sin(th);
      const dx = e1.x * c + e2.x * s, dy = e1.y * c + e2.y * s, dz = e1.z * c + e2.z * s;
      let nx = dx + ax.x * slope, ny = dy + ax.y * slope, nz = dz + ax.z * slope;
      const nl = Math.hypot(nx, ny, nz) * (inside ? -1 : 1);
      nx /= nl; ny /= nl; nz /= nl;
      const u = (k / segs) * Math.max(1, Math.round(TAU * Math.max(r0, r1) * 2));
      ra.push(g.v(p0[0] + dx * r0 - this.ox, p0[1] + dy * r0 - this.oy, p0[2] + dz * r0 - this.oz, nx, ny, nz, u, 0, col));
      rb.push(g.v(p1[0] + dx * r1 - this.ox, p1[1] + dy * r1 - this.oy, p1[2] + dz * r1 - this.oz, nx, ny, nz, u, len * 2, col));
    }
    for (let k = 0; k < segs; k++) g.quadN(ra[k], rb[k], rb[k + 1], ra[k + 1]);
    const cap = (p, r, dir) => {
      if (r < 1e-5) return;
      const n = [ax.x * dir, ax.y * dir, ax.z * dir];
      const c0 = g.v(p[0] - this.ox, p[1] - this.oy, p[2] - this.oz, n[0], n[1], n[2], 0.5, 0.5, col);
      const ring = [];
      for (let k = 0; k < segs; k++) {
        const th = (k / segs) * TAU, c = Math.cos(th), s = Math.sin(th);
        ring.push(g.v(p[0] + (e1.x * c + e2.x * s) * r - this.ox, p[1] + (e1.y * c + e2.y * s) * r - this.oy, p[2] + (e1.z * c + e2.z * s) * r - this.oz, n[0], n[1], n[2], 0.5 + c * 0.5, 0.5 + s * 0.5, col));
      }
      for (let k = 0; k < segs; k++) g.triN(c0, ring[k], ring[(k + 1) % segs]);
    };
    if (caps.includes('a')) cap(p0, r0, -1);
    if (caps.includes('b')) cap(p1, r1, 1);
  }
  get empty() {
    for (const g of this.parts.values()) if (g.count) return false;
    return true;
  }
  /** [{ geometry, material }] for props.add; m (Matrix4, rigid) optionally moves everything */
  blueprintParts(m) {
    const out = [];
    for (const [k, g] of this.parts) {
      if (!g.count) continue;
      const gg = m ? new GB().add(g, m) : g;
      out.push({ geometry: gg.geometry(), material: this.M[k] });
    }
    return out;
  }
  /** one THREE.Mesh (material array) for things that are not props */
  mesh(m) {
    const parts = this.blueprintParts(m);
    if (!parts.length) return null;
    const geos = parts.map((p) => p.geometry), mats = parts.map((p) => p.material);
    let geometry;
    if (geos.length === 1) geometry = geos[0];
    else {
      // merge by hand: same attributes everywhere
      geometry = mergeGroups(geos);
    }
    const mesh = new THREE.Mesh(geometry, mats.length === 1 ? mats[0] : mats);
    mesh.position.set(this.ox, this.oy, this.oz);
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    return mesh;
  }
}

function mergeGroups(geos) {
  const names = ['position', 'normal', 'uv', 'color'];
  const sizes = { position: 3, normal: 3, uv: 2, color: 3 };
  let nv = 0, ni = 0;
  for (const g of geos) {
    nv += g.attributes.position.count;
    ni += g.index.count;
  }
  const out = new THREE.BufferGeometry();
  const arrs = {};
  for (const n of names) arrs[n] = new Float32Array(nv * sizes[n]);
  const index = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let vo = 0, io = 0;
  geos.forEach((g, gi) => {
    for (const n of names) arrs[n].set(g.attributes[n].array, vo * sizes[n]);
    const src = g.index.array;
    for (let i = 0; i < src.length; i++) index[io + i] = src[i] + vo;
    out.addGroup(io, src.length, gi);
    vo += g.attributes.position.count;
    io += src.length;
    g.dispose();
  });
  for (const n of names) out.setAttribute(n, new THREE.BufferAttribute(arrs[n], sizes[n]));
  out.setIndex(new THREE.BufferAttribute(index, 1));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

// =============================================================================================
// door leaf
// =============================================================================================
// Canonical frame: x across the leaf (-w/2 .. w/2), y up from the floor, z through the thickness.
// hinge: -1 / +1 = which x edge carries the hinges (the handle goes on the other one).
const PANEL_LAYOUTS = {
  // rails as [y0, y1] from the bottom of the leaf, muntin = centre upright
  panel4: { stile: 0.115, rails: [[0, 0.21], [0.87, 1.04], [-0.115, 0]], muntin: 0.1 },
  panel6: { stile: 0.115, rails: [[0, 0.21], [0.87, 1.04], [1.5, 1.6], [-0.115, 0]], muntin: 0.1 },
  panel2: { stile: 0.125, rails: [[0, 0.22], [0.9, 1.06], [-0.125, 0]], muntin: 0 },
  flush: null,
};

export function buildLeaf(M, { w, h, t, y0 = 0.008, style = 'panel4', tint = WHITE, hinge = -1, metal = [0.62, 0.6, 0.55], mat = 'door', plate = false }) {
  const mb = new MB(M);
  const x0 = -w / 2, x1 = w / 2, yb = y0, yt = y0 + h, zf = t / 2;
  const L = PANEL_LAYOUTS[style];
  // edges
  mb.box(mat, x0, yb, -zf, x1, yt, zf, tint, 'xXyY');
  for (const s of [1, -1]) {
    const z = s * zf, n = [0, 0, s];
    const flat = (xa, ya, xb, yb2) => mb.quad(mat, [xa, ya, z], [xb, ya, z], [xb, yb2, z], [xa, yb2, z], n, tint);
    if (!L) {
      flat(x0, yb, x1, yt);
      continue;
    }
    const rails = L.rails.map(([a, b]) => (a < 0 || (a === 0 && b <= 0) ? [yt + a, yt + b] : [yb + a, yb + b]));
    rails.sort((p, q) => p[0] - q[0]);
    // stiles full height
    flat(x0, yb, x0 + L.stile, yt);
    flat(x1 - L.stile, yb, x1, yt);
    const cols = L.muntin ? [[x0 + L.stile, -L.muntin / 2], [L.muntin / 2, x1 - L.stile]] : [[x0 + L.stile, x1 - L.stile]];
    for (const [a, b] of rails) flat(x0 + L.stile, a, x1 - L.stile, b);
    const bw = 0.014, rd = 0.009, zr = s * (zf - rd);
    const il = 1 / Math.hypot(rd, bw);
    for (let r = 0; r < rails.length - 1; r++) {
      const pa = rails[r][1], pb = rails[r + 1][0];
      if (L.muntin) flat(-L.muntin / 2, pa, L.muntin / 2, pb);
      for (const [ca, cb] of cols) {
        // recessed panel with a bevelled moulding around it
        mb.quad(mat, [ca + bw, pa + bw, zr], [cb - bw, pa + bw, zr], [cb - bw, pb - bw, zr], [ca + bw, pb - bw, zr], n, mulc(tint, 0.97));
        mb.quad(mat, [ca, pa, z], [ca + bw, pa + bw, zr], [ca + bw, pb - bw, zr], [ca, pb, z], [rd * il, 0, s * bw * il], tint);
        mb.quad(mat, [cb, pa, z], [cb - bw, pa + bw, zr], [cb - bw, pb - bw, zr], [cb, pb, z], [-rd * il, 0, s * bw * il], tint);
        mb.quad(mat, [ca, pa, z], [cb, pa, z], [cb - bw, pa + bw, zr], [ca + bw, pa + bw, zr], [0, rd * il, s * bw * il], tint);
        mb.quad(mat, [ca, pb, z], [cb, pb, z], [cb - bw, pb - bw, zr], [ca + bw, pb - bw, zr], [0, -rd * il, s * bw * il], tint);
      }
    }
  }
  // lever handles on roses, both faces
  const hxp = -hinge * (w / 2 - 0.075), hy = yb + 1.0;
  const mm = mat === 'door' ? 'metalDoor' : 'metal';
  for (const s of [1, -1]) {
    mb.cyl(mm, [hxp, hy, s * zf], [hxp, hy, s * (zf + 0.008)], 0.027, 0.025, 12, metal, 'b');
    mb.cyl(mm, [hxp, hy, s * (zf + 0.008)], [hxp, hy, s * (zf + 0.05)], 0.0095, 0.0095, 8, metal, '');
    // the lever points towards the hinge
    const la = hxp - hinge * 0.012, lb = hxp + hinge * 0.118;
    mb.box(mm, Math.min(la, lb), hy - 0.0095, s * (zf + 0.043), Math.max(la, lb), hy + 0.0095, s * (zf + 0.058), metal);
    if (plate) {
      // letter plate
      mb.box(mm, -0.14, yb + 0.72, s * zf, 0.14, yb + 0.79, s * (zf + 0.006), metal, s > 0 ? 'xXyYZ' : 'xXyYz');
    }
  }
  // hinge knuckles
  for (const yy of [0.22, 1.02, 1.82]) {
    if (yy > h - 0.15) continue;
    const kx = hinge * (w / 2 + 0.003);
    for (const s of [1, -1]) mb.cyl(mm, [kx, yb + yy, s * (zf + 0.004)], [kx, yb + yy + 0.1, s * (zf + 0.004)], 0.0065, 0.0065, 6, mulc(metal, 0.8), 'ab');
  }
  return mb;
}

// =============================================================================================
// light fittings
// =============================================================================================
// Each returns { base: MB (fixed, visual), glass: MB (the breakable part), lightY, collider }
// in a frame whose origin is on the ceiling above the fitting.
export function buildFitting(M, type, { tint = WHITE } = {}) {
  const base = new MB(M), glass = new MB({ glass: { userData: { tile: [1, 1] } } });
  const whiteP = [0.9, 0.9, 0.87];
  if (type === 'pendant') {
    // ceiling rose, flex, lampholder; the shade and bulb are the breakable part
    base.cyl('plastic', [0, 0, 0], [0, -0.03, 0], 0.05, 0.042, 12, whiteP, 'b');
    base.cyl('plastic', [0, -0.03, 0], [0, -0.42, 0], 0.004, 0.004, 5, [0.85, 0.85, 0.8], '');
    base.cyl('plastic', [0, -0.42, 0], [0, -0.5, 0], 0.02, 0.022, 8, whiteP, 'ab');
    // drum shade (open top and bottom, seen from both sides) with a bulb inside
    glass.cyl('glass', [0, -0.47, 0], [0, -0.7, 0], 0.15, 0.19, 16, tint, '');
    glass.cyl('glass', [0, -0.47, 0], [0, -0.7, 0], 0.148, 0.188, 16, tint, '', true);
    glass.cyl('glass', [0, -0.5, 0], [0, -0.6, 0], 0.03, 0.045, 8, [3, 3, 3], 'b');
    return { base, glass, lightY: -0.62, collider: { s: 'cyl', hh: 0.13, r: 0.18, p: [0, -0.59, 0] }, top: -0.72 };
  }
  if (type === 'dome') {
    // flush opal dome on a metal ring
    base.cyl('metal', [0, 0, 0], [0, -0.025, 0], 0.17, 0.17, 16, [0.75, 0.75, 0.72], 'b');
    const N = 5, R = 0.155, D = 0.085;
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * Math.PI * 0.5, a1 = ((i + 1) / N) * Math.PI * 0.5;
      glass.cyl('glass', [0, -0.025 - Math.sin(a0) * D, 0], [0, -0.025 - Math.sin(a1) * D, 0], Math.cos(a0) * R, Math.cos(a1) * R, 16, tint, '');
    }
    return { base, glass, lightY: -0.16, collider: { s: 'cyl', hh: 0.045, r: 0.15, p: [0, -0.07, 0] }, top: -0.11 };
  }
  if (type === 'tube') {
    // 1.2 m fluorescent batten along x: steel body, two end caps, the tube
    base.box('metal', -0.62, -0.05, -0.035, 0.62, 0, 0.035, [0.82, 0.82, 0.8], 'xXyzZ');
    base.box('plastic', -0.62, -0.085, -0.02, -0.59, -0.05, 0.02, whiteP, 'xXyzZ');
    base.box('plastic', 0.59, -0.085, -0.02, 0.62, -0.05, 0.02, whiteP, 'xXyzZ');
    glass.cyl('glass', [-0.59, -0.068, 0], [0.59, -0.068, 0], 0.015, 0.015, 8, tint, '');
    return { base, glass, lightY: -0.14, collider: { s: 'box', h: [0.59, 0.016, 0.016], p: [0, -0.068, 0] }, top: -0.085 };
  }
  if (type === 'bulb') {
    // bare bulb on a batten holder
    base.cyl('plastic', [0, 0, 0], [0, -0.035, 0], 0.045, 0.035, 12, whiteP, 'b');
    base.cyl('plastic', [0, -0.035, 0], [0, -0.07, 0], 0.02, 0.02, 8, whiteP, '');
    const N = 5, R = 0.03;
    for (let i = 0; i < N; i++) {
      const a0 = -Math.PI / 2 + (i / N) * Math.PI, a1 = -Math.PI / 2 + ((i + 1) / N) * Math.PI;
      glass.cyl('glass', [0, -0.105 - Math.sin(a0) * R * 1.1, 0], [0, -0.105 - Math.sin(a1) * R * 1.1, 0], Math.max(0.012, Math.cos(a0) * R), Math.max(0.0, Math.cos(a1) * R), 10, tint, '');
    }
    return { base, glass, lightY: -0.16, collider: { s: 'cyl', hh: 0.04, r: 0.032, p: [0, -0.105, 0] }, top: -0.14 };
  }
  if (type === 'bulkhead') {
    // outdoor bulkhead under a canopy: black ring, ribbed glass
    base.cyl('metal', [0, 0, 0], [0, -0.03, 0], 0.11, 0.11, 14, [0.06, 0.06, 0.06], 'b');
    glass.cyl('glass', [0, -0.03, 0], [0, -0.09, 0], 0.095, 0.07, 14, tint, 'b');
    return { base, glass, lightY: -0.16, collider: { s: 'cyl', hh: 0.03, r: 0.09, p: [0, -0.06, 0] }, top: -0.09 };
  }
  throw new Error('house: unknown fitting ' + type);
}
