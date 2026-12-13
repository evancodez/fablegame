// Geometry helpers and builders for the Depot: a multi-material mesh builder in world (or local)
// coordinates whose UVs follow position / the material's tile (so textures continue across
// neighbouring pieces), and the builders for door leaves, light fittings, pallet racking, stairs,
// balustrades, roller doors, an open shipping container, a box truck, a forklift and floodlights.
import * as THREE from 'three';
import { GB } from './props.js';

export const WHITE = [1, 1, 1];
/** sRGB hex -> linear [r, g, b] */
export const lin = (hex) => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};
export const mulc = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const TAU = Math.PI * 2;

/**
 * Collects quads per material. Positions are given in "world" space and written relative to the
 * origin (ox, oy, oz); UVs come from the position and the material's userData.tile.
 */
export class DMB {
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
      if (!this.M[mat]) throw new Error('depot: unknown material ' + mat);
      g = new GB();
      this.parts.set(mat, g);
    }
    return g;
  }
  quad(mat, a, b, c, d, n, col = WHITE, o) {
    const g = this.gb(mat);
    const tile = this.M[mat].userData.tile || [1, 1];
    const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
    const swap = o && o.swap;
    const uo = (o && o.uo) || 0, vo = (o && o.vo) || 0;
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
      if (swap) [u, v] = [v, u];
      idx.push(g.v(p[0] - this.ox, p[1] - this.oy, p[2] - this.oz, n[0], n[1], n[2], u / tile[0] + uo, v / tile[1] + vo, col));
    }
    g.quadN(idx[0], idx[1], idx[2], idx[3]);
  }
  tri(mat, a, b, c, n, col = WHITE) {
    const g = this.gb(mat);
    const tile = this.M[mat].userData.tile || [1, 1];
    const ax = Math.abs(n[0]), az = Math.abs(n[2]), ay = Math.abs(n[1]);
    const uv = (p) => (ay >= ax && ay >= az ? [p[0], p[2]] : ax > az ? [p[2], p[1]] : [p[0], p[1]]);
    const idx = [a, b, c].map((p) => {
      const [u, v] = uv(p);
      return g.v(p[0] - this.ox, p[1] - this.oy, p[2] - this.oz, n[0], n[1], n[2], u / tile[0], v / tile[1], col);
    });
    g.triN(idx[0], idx[1], idx[2]);
  }
  /** axis-aligned box; faces: lower case = min side, upper case = max side */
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
  /** centred box helper: centre + full size */
  cbox(mat, cx, cy, cz, sx, sy, sz, col = WHITE, faces, o) {
    this.box(mat, cx - sx / 2, cy - sy / 2, cz - sz / 2, cx + sx / 2, cy + sy / 2, cz + sz / 2, col, faces, o);
  }
  /** steel I / H section along an axis ('x' | 'y' | 'z'), centred on (cx, cy, cz), flange width b, depth d */
  ibeam(mat, axis, cx, cy, cz, len, d, b, col = WHITE, tf = 0.014, tw = 0.009) {
    // section in the plane across the axis: "d" along the first cross axis, "b" along the second
    const put = (o1, o2, s1, s2) => {
      if (axis === 'y') this.cbox(mat, cx + o2, cy, cz + o1, s2, len, s1, col);
      else if (axis === 'x') this.cbox(mat, cx, cy + o1, cz + o2, len, s1, s2, col);
      else this.cbox(mat, cx + o2, cy + o1, cz, s2, s1, len, col);
    };
    put(-d / 2 + tf / 2, 0, tf, b);
    put(d / 2 - tf / 2, 0, tf, b);
    put(0, 0, d - 2 * tf, tw);
  }
  /** cylinder / frustum between two points, smooth sides, optional caps */
  cyl(mat, p0, p1, r0, r1, segs = 10, col = WHITE, caps = 'ab') {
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
      const nl = Math.hypot(nx, ny, nz) || 1;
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
  /** one THREE.Mesh (material array) positioned at the origin; null if empty */
  mesh(m) {
    const geos = [], mats = [];
    for (const [k, g] of this.parts) {
      if (!g.count) continue;
      geos.push((m ? new GB().add(g, m) : g).geometry());
      mats.push(this.M[k]);
    }
    if (!geos.length) return null;
    const geometry = geos.length === 1 ? geos[0] : mergeGroups(geos);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, mats.length === 1 ? mats[0] : mats);
    mesh.position.set(this.ox, this.oy, this.oz);
    return mesh;
  }
}

export function mergeGroups(geos) {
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
// door leaf: canonical x across the leaf (-w/2 .. w/2), y up from y0, z through the thickness
// =============================================================================================
// style: 'steel' (painted steel, louvre at the foot), 'fire' (timber with a vision panel and push
// plate), 'office' (veneered flush door). hinge: -1 / +1 = which x edge carries the hinges.
export function buildLeaf(M, { w, h, t, y0 = 0.008, style = 'office', tint = WHITE, hinge = -1 }) {
  const mb = new DMB(M);
  const x0 = -w / 2, x1 = w / 2, yb = y0, yt = y0 + h, zf = t / 2;
  const face = style === 'steel' ? 'paintSteel' : style === 'office' ? 'wood' : 'trim';
  mb.box(face, x0, yb, -zf, x1, yt, zf, tint);
  if (style === 'fire') {
    // vision panel: dark wired glass in a steel bead, both faces
    const vx0 = -0.12, vx1 = 0.12, vy0 = yb + 1.25, vy1 = yb + 1.85;
    for (const s of [-1, 1]) {
      const z = s * (zf + 0.002);
      mb.quad('glassDark', [vx0, vy0, z], [vx1, vy0, z], [vx1, vy1, z], [vx0, vy1, z], [0, 0, s], [0.2, 0.22, 0.24]);
      const bz = s * (zf + 0.008);
      mb.box('galv', vx0 - 0.02, vy0 - 0.02, s > 0 ? zf : bz, vx1 + 0.02, vy0, s > 0 ? bz : -zf, [0.6, 0.6, 0.6]);
      mb.box('galv', vx0 - 0.02, vy1, s > 0 ? zf : bz, vx1 + 0.02, vy1 + 0.02, s > 0 ? bz : -zf, [0.6, 0.6, 0.6]);
      mb.box('galv', vx0 - 0.02, vy0, s > 0 ? zf : bz, vx0, vy1, s > 0 ? bz : -zf, [0.6, 0.6, 0.6]);
      mb.box('galv', vx1, vy0, s > 0 ? zf : bz, vx1 + 0.02, vy1, s > 0 ? bz : -zf, [0.6, 0.6, 0.6]);
    }
  }
  if (style === 'steel') {
    // louvre grille low on the leaf
    for (const s of [-1, 1]) {
      for (let k = 0; k < 6; k++) {
        const y = yb + 0.12 + k * 0.045;
        mb.box('dark', -0.25, y, s > 0 ? zf : -zf - 0.006, 0.25, y + 0.022, s > 0 ? zf + 0.006 : -zf, [0.08, 0.08, 0.08]);
      }
    }
  }
  // kick plates both faces
  if (style !== 'steel') for (const s of [-1, 1]) mb.box('galv', x0 + 0.02, yb + 0.01, s > 0 ? zf : -zf - 0.002, x1 - 0.02, yb + 0.25, s > 0 ? zf + 0.002 : -zf, [0.7, 0.7, 0.68]);
  // lever handles on the latch side, both faces
  const lx = -hinge * (w / 2 - 0.07), ly = yb + 1.02;
  for (const s of [-1, 1]) {
    const z0 = s * zf, z1 = s * (zf + 0.055);
    mb.box('galv', lx - 0.025, ly - 0.09, Math.min(z0, z0 + s * 0.008), lx + 0.025, ly + 0.07, Math.max(z0, z0 + s * 0.008), [0.75, 0.75, 0.72]);
    mb.cyl('galv', [lx, ly, z0], [lx, ly, z1], 0.01, 0.01, 8, [0.75, 0.75, 0.72], 'b');
    mb.cyl('galv', [lx, ly, z1], [lx + hinge * 0.12, ly, z1], 0.011, 0.011, 8, [0.75, 0.75, 0.72], 'ab');
  }
  // hinges
  const hx = hinge * (w / 2);
  for (const y of [yb + 0.2, yb + h / 2 + 0.1, yb + h - 0.2]) mb.box('galv', hx - 0.006, y - 0.05, -0.012, hx + 0.006, y + 0.05, 0.012, [0.6, 0.6, 0.58]);
  return mb;
}

// =============================================================================================
// light fittings: local frame, origin at the mounting point, the fitting hangs down from y = 0
// =============================================================================================
// Returns { body: DMB (housing), lens: DMB (glowing part), collider (local), top: lowest y (<0),
// lightY: where the PointLight goes (local y, well clear of the lens) }.
export function buildFitting(M, type) {
  const body = new DMB(M), lens = new DMB(M);
  const grey = [0.55, 0.56, 0.57], dark = [0.12, 0.12, 0.13];
  if (type === 'highbay') {
    // hook + driver box + spun aluminium reflector, lens at the bottom
    body.cyl('galv', [0, 0, 0], [0, -0.3, 0], 0.006, 0.006, 6, grey, '');
    body.cyl('paintSteel', [0, -0.3, 0], [0, -0.42, 0], 0.11, 0.11, 14, [0.25, 0.26, 0.27]);
    body.cyl('galv', [0, -0.42, 0], [0, -0.68, 0], 0.13, 0.24, 18, [0.78, 0.78, 0.8], 'a');
    lens.cyl('trim', [0, -0.66, 0], [0, -0.68, 0], 0.225, 0.225, 18, WHITE, 'b');
    return { body, lens, collider: { s: 'cyl', hh: 0.13, r: 0.24, p: [0, -0.55, 0] }, top: -0.68, lightY: -1.1, hx: 0.24, hz: 0.24, radius: 0.24 };
  }
  if (type === 'tube') {
    // twin batten 1.5 m with an opal diffuser, on two drop rods
    for (const x of [-0.55, 0.55]) body.cyl('galv', [x, 0, 0], [x, -0.25, 0], 0.005, 0.005, 6, grey, '');
    body.box('paintSteel', -0.76, -0.31, -0.08, 0.76, -0.25, 0.08, [0.85, 0.85, 0.85]);
    lens.box('trim', -0.74, -0.36, -0.07, 0.74, -0.31, 0.07, WHITE, 'xXyzZ');
    return { body, lens, collider: { s: 'box', h: [0.76, 0.055, 0.08], p: [0, -0.305, 0] }, top: -0.36, lightY: -0.75, hx: 0.76, hz: 0.08 };
  }
  if (type === 'panel') {
    // recessed 600 x 600 panel: just a frame and an opal face just below the ceiling
    body.box('galv', -0.31, -0.02, -0.31, 0.31, 0, 0.31, [0.85, 0.85, 0.85], 'xXyzZ');
    lens.box('trim', -0.29, -0.024, -0.29, 0.29, -0.02, 0.29, WHITE, 'y');
    return { body, lens, collider: { s: 'box', h: [0.31, 0.015, 0.31], p: [0, -0.012, 0] }, top: -0.024, lightY: -0.55, hx: 0.31, hz: 0.31 };
  }
  if (type === 'bulkhead') {
    // oval wall light, back plate at z = 0 facing +z
    body.box('paintSteel', -0.15, -0.09, 0, 0.15, 0.09, 0.06, dark);
    lens.box('trim', -0.12, -0.065, 0.06, 0.12, 0.065, 0.1, WHITE, 'xXyYZ');
    for (const y of [-0.025, 0.025]) body.box('dark', -0.13, y - 0.006, 0.1, 0.13, y + 0.006, 0.106, dark);
    return { body, lens, collider: { s: 'box', h: [0.15, 0.09, 0.05], p: [0, 0, 0.05] }, top: -0.09, lightY: -0.35, lightZ: 0.45, hx: 0.15, hz: 0.05, wall: true };
  }
  if (type === 'flood') {
    // floodlight head on a yoke, tilted down: the face points down / +z
    body.box('paintSteel', -0.05, -0.12, -0.05, 0.05, 0, 0.05, dark);
    body.box('paintSteel', -0.3, -0.42, -0.08, 0.3, -0.12, 0.12, [0.2, 0.21, 0.22]);
    for (let k = 0; k < 6; k++) body.box('dark', -0.28 + k * 0.11, -0.42, -0.12, -0.25 + k * 0.11, -0.14, -0.08, dark);
    lens.box('trim', -0.27, -0.44, -0.05, 0.27, -0.42, 0.1, WHITE, 'y');
    return { body, lens, collider: { s: 'box', h: [0.3, 0.16, 0.12], p: [0, -0.28, 0.02] }, top: -0.44, lightY: -1.2, hx: 0.3, hz: 0.12 };
  }
  throw new Error('depot: unknown fitting ' + type);
}

// =============================================================================================
// pallet racking bay (local frame: x along the beams, z across the depth, origin on the floor)
// =============================================================================================
// One bay = the frames at both ends (the shared frame drawn by the bay at the run's start only)
// and its beam levels with mesh decks. Colliders: uprights, beams + decks per level.
export const RACK = { pitch: 2.8, depth: 1.1, upright: 0.09, levels: [1.55, 3.05, 4.55], top: 5.2, beamH: 0.12 };
export function buildRackBay(M, { len = RACK.pitch, depth = RACK.depth, first = true, last = true, levels = RACK.levels }) {
  const mb = new DMB(M);
  const blue = lin(0x2b4f8e), orange = lin(0xe0662a), zinc = [0.7, 0.7, 0.68];
  const u = RACK.upright, H = RACK.top, hd = depth / 2;
  const colliders = [];
  const frame = (x) => {
    for (const z of [-hd + u / 2, hd - u / 2]) {
      mb.cbox('paintSteel', x, H / 2, z, u, H, u * 0.75, blue);
      mb.cbox('galv', x, 0.005, z, 0.15, 0.01, 0.14, zinc); // base plate
      colliders.push({ s: 'box', h: [u / 2, H / 2, (u * 0.75) / 2], p: [x, H / 2, z] });
    }
    // bracing: horizontals and diagonals between the two uprights
    const ys = [0.15, 1.2, 2.4, 3.6, 4.8];
    for (const y of ys) mb.cbox('paintSteel', x, y, 0, 0.03, 0.03, depth - u * 1.5, blue);
    for (let i = 0; i < ys.length - 1; i++) {
      const a = ys[i], b = ys[i + 1];
      const s = i % 2 ? 1 : -1;
      // a diagonal as a thin rotated box (a stretched quad pair) approximated by a cylinder
      mb.cyl('paintSteel', [x, a, -s * (hd - u)], [x, b, s * (hd - u)], 0.014, 0.014, 6, blue, '');
    }
  };
  const x0 = -len / 2, x1 = len / 2;
  if (first) frame(x0 + u / 2);
  if (last) frame(x1 - u / 2);
  // beam levels: two orange box beams + a wire mesh deck (drawn as galvanised slats)
  for (const y of levels) {
    for (const z of [-hd + u / 2, hd - u / 2]) {
      mb.box('paintSteel', x0 + u, y - RACK.beamH, z - 0.025, x1 - u, y, z + 0.025, orange);
    }
    // deck: thin galvanised channels across + a mesh surface
    for (let k = 0; k < 5; k++) {
      const x = x0 + u + 0.1 + ((len - 2 * u - 0.2) * k) / 4;
      mb.box('galv', x - 0.02, y - 0.03, -hd + u, x + 0.02, y, hd - u, zinc);
    }
    mb.box('chain', x0 + u, y - 0.001, -hd + u, x1 - u, y + 0.004, hd - u, [0.85, 0.85, 0.85], 'yY');
    colliders.push({ s: 'box', h: [(len - 2 * u) / 2, 0.03, hd - u * 0.5], p: [0, y - 0.03, 0] });
  }
  return { mb, colliders };
}

// =============================================================================================
// stair (straight steel stair with chequer plate treads), local frame: x across, rising toward -z
// =============================================================================================
// Origin: floor level at the bottom edge (nose line of the first riser), middle of the width.
// n risers of `rise`, n - 1 goings of `going`. Returns mb + colliders (one ramp + the treads).
export function buildStair(M, { width = 1.3, n = 17, rise = 3 / 17, going = 0.25 }) {
  const mb = new DMB(M);
  const hw = width / 2, sw = 0.05; // stringer thickness
  const grey = lin(0x3c4044), yel = lin(0xd8b020);
  const colliders = [];
  const runLen = (n - 1) * going;
  // treads: chequer plate with a yellow nosing
  for (let k = 1; k < n; k++) {
    const y = k * rise, z0 = -(k - 1) * going, z1 = -k * going;
    mb.box('chequer', -hw + sw, y - 0.008, z1, hw - sw, y, z0, [0.75, 0.75, 0.75], 'yYzZ');
    mb.box('linePaint', -hw + sw, y - 0.009, z0 - 0.05, hw - sw, y + 0.0015, z0, yel, 'YZ');
    mb.box('paintSteel', -hw + sw, y - 0.05, z0 - 0.02, hw - sw, y - 0.008, z0, grey, 'yzZ');
  }
  // stringers: sloped boxes from floor to the top landing (outer faces + top / bottom edges)
  const sl = Math.hypot(runLen + going, n * rise);
  for (const s of [-1, 1]) {
    const x = s * (hw - sw / 2);
    const p0 = new THREE.Vector3(x, 0, going), p1 = new THREE.Vector3(x, n * rise, -runLen);
    const d = new THREE.Vector3().subVectors(p1, p0).normalize();
    const up = new THREE.Vector3(0, 1, 0).sub(d.clone().multiplyScalar(d.y)).normalize();
    const depth = 0.26;
    // four long faces of a 0.05 x depth bar, with its top edge through p0 / p1 lifted a little
    const lift = 0.12;
    const a0 = p0.clone().addScaledVector(up, lift), a1 = p1.clone().addScaledVector(up, lift);
    const b0 = a0.clone().addScaledVector(up, -depth), b1 = a1.clone().addScaledVector(up, -depth);
    const xo = sw / 2;
    const P = (v, dx) => [v.x + dx, v.y, v.z];
    mb.quad('paintSteel', P(b0, xo), P(b1, xo), P(a1, xo), P(a0, xo), [1, 0, 0], grey);
    mb.quad('paintSteel', P(a0, -xo), P(a1, -xo), P(b1, -xo), P(b0, -xo), [-1, 0, 0], grey);
    mb.quad('paintSteel', P(a0, -xo), P(a0, xo), P(a1, xo), P(a1, -xo), [0, up.y, up.z], grey);
    mb.quad('paintSteel', P(b0, -xo), P(b1, -xo), P(b1, xo), P(b0, xo), [0, -up.y, -up.z], grey);
    void sl;
  }
  // colliders: one solid ramp under the tread noses (ragdolls / debris ride it), plus the treads
  const ang = Math.atan2(n * rise, runLen + going);
  const L = Math.hypot(runLen + going, n * rise);
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), ang);
  colliders.push({ s: 'hull', pts: rampHull(hw - sw, going, -runLen, n * rise, 0.06) });
  void q;
  void L;
  return { mb, colliders };
}
// convex hull of a thin ramp from (z = z0, y = 0) to (z = z1, y = y1), half width hw, thickness t
function rampHull(hw, z0, z1, y1, t) {
  const pts = [];
  for (const x of [-hw, hw]) {
    pts.push(x, 0, z0, x, -t, z0 - 0.02, x, y1, z1, x, y1 - t, z1);
  }
  return pts;
}

// =============================================================================================
// balustrade: posts, top rail at 1.1 m, knee rail, toe board; local x along the run from 0 to L,
// y from 0 (walking surface at the start) rising by `rise` over the length (stairs), z = 0 its line
// =============================================================================================
export function buildBalustrade(M, { L, rise = 0, h = 1.1, posts = 1.5, infill = false, col = null }) {
  const mb = new DMB(M);
  const c = col || lin(0xd8b020);
  const k = rise / L;
  const yAt = (x) => x * k;
  const n = Math.max(1, Math.ceil(L / posts));
  const colliders = [];
  for (let i = 0; i <= n; i++) {
    const x = Math.min(L - 0.025, Math.max(0.025, (L * i) / n));
    const y = yAt(x);
    mb.cbox('paintSteel', x, y + h / 2, 0, 0.05, h, 0.05, c);
  }
  const rail = (y0, r) => {
    mb.cyl('paintSteel', [0, y0, 0], [L, y0 + rise, 0], r, r, 8, c, 'ab');
  };
  rail(h, 0.024);
  rail(h * 0.5, 0.017);
  if (!rise) mb.box('paintSteel', 0, 0, -0.006, L, 0.15, 0.006, c);
  if (infill) {
    // mesh infill panel under the rails
    const y0 = 0.05;
    mb.quad('chain', [0, y0, 0], [L, y0 + rise, 0], [L, rise + h - 0.06, 0], [0, h - 0.06, 0], [0, 0, 1], [0.8, 0.8, 0.8]);
  }
  // colliders: the top rail, knee rail and toe board as slim boxes along the run (sloped for stairs)
  const ang = Math.atan2(rise, L), mid = L / 2, len = Math.hypot(L, rise);
  for (const [y, hy] of [[h, 0.03], [h * 0.5, 0.02], [0.075, 0.075]]) {
    colliders.push({ s: 'hull', pts: slab(len, hy, 0.03, mid, y + rise / 2, ang) });
  }
  return { mb, colliders };
}
// oriented slab (box rotated about z by ang) as hull points
function slab(len, hy, hz, cx, cy, ang) {
  const c = Math.cos(ang), s = Math.sin(ang), pts = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const lx = (sx * len) / 2, ly = sy * hy;
    pts.push(cx + lx * c - ly * s, cy + lx * s + ly * c, sz * hz);
  }
  return pts;
}

// =============================================================================================
// shipping container shell pieces (open container: walkable inside). Local frame: x along the
// length (-L/2 .. L/2), z across, door end at +x. Each piece is its own prop so the inside is free.
// =============================================================================================
export const BOX = { L: 6.058, W: 2.438, H: 2.591, t: 0.05, floor: 0.15 };
export function buildContainerPiece(M, which, { tint = 0x7a2a1e } = {}) {
  const c = lin(tint), cs = mulc(c, 0.85);
  const { L, W, H, t } = BOX;
  const hx = L / 2, hz = W / 2;
  const colliders = [];
  // every piece is built around its own origin (off) so its footprint box sits on it
  let off, mb;
  const col = (h, p) => colliders.push({ s: 'box', h, p: [p[0] - off[0], p[1] - off[1], p[2] - off[2]] });
  if (which === 'side+' || which === 'side-') {
    const s = which === 'side+' ? 1 : -1;
    off = [0, 0, s * (hz + 0.0125)];
    mb = new DMB(M, ...off);
    const z = s * (hz - t / 2);
    const zo = z + (s * t) / 2, zi = z - (s * t) / 2;
    mb.box('cladding', -hx + 0.08, 0.15, Math.min(zo, zi), hx - 0.08, H - 0.06, Math.max(zo, zi), c, 'zZ');
    mb.box('paintSteel', -hx, 0, z - 0.06, hx, 0.15, z + 0.06, cs);
    mb.box('paintSteel', -hx, H - 0.06, z - 0.06, hx, H, z + 0.06, cs);
    for (const x of [-hx + 0.075, hx - 0.075]) mb.cbox('paintSteel', x, H / 2, z, 0.15, H, 0.12, cs);
    // this side's door leaf, swung right round against the outside of the side wall
    const dz = s * (hz + 0.06);
    mb.box('cladding', hx - 1.19, 0.1, dz - 0.025, hx - 0.02, H - 0.08, dz + 0.025, c);
    for (const xx of [hx - 0.95, hx - 0.35]) mb.cyl('galv', [xx, 0.15, dz + s * 0.04], [xx, H - 0.12, dz + s * 0.04], 0.012, 0.012, 6, [0.6, 0.6, 0.58]);
    col([hx, H / 2, 0.06], [0, H / 2, z]);
    col([0.59, H / 2 - 0.09, 0.03], [hx - 0.6, H / 2, dz]);
    return { mb, colliders, hx, hz: 0.075, height: H, off };
  }
  if (which === 'end') {
    off = [-hx + 0.06, 0, 0];
    mb = new DMB(M, ...off);
    const x = -hx + t / 2;
    mb.box('cladding', x - t / 2, 0.15, -hz + 0.08, x + t / 2, H - 0.06, hz - 0.08, c, 'xX');
    mb.box('paintSteel', -hx, 0, -hz, -hx + 0.12, 0.15, hz, cs);
    mb.box('paintSteel', -hx, H - 0.06, -hz, -hx + 0.12, H, hz, cs);
    col([0.06, H / 2, hz], [-hx + 0.06, H / 2, 0]);
    return { mb, colliders, hx: 0.06, hz, height: H, off };
  }
  if (which === 'roof') {
    off = [0, H - 0.2, 0];
    mb = new DMB(M, ...off);
    mb.box('paintSteel', -hx, H - 0.03, -hz, hx, H, hz, mulc(c, 0.9), 'yY');
    for (let k = 0; k < 9; k++) mb.box('paintSteel', -hx + 0.3 + k * 0.68, H - 0.07, -hz + 0.1, -hx + 0.34 + k * 0.68, H - 0.03, hz - 0.1, cs, 'yxX');
    mb.box('paintSteel', hx - 0.15, H - 0.2, -hz, hx, H - 0.03, hz, cs); // door header
    col([hx, 0.015, hz], [0, H - 0.015, 0]);
    col([0.075, 0.085, hz], [hx - 0.075, H - 0.115, 0]);
    return { mb, colliders, hx, hz, height: 0.2, off };
  }
  if (which === 'floor') {
    off = [0, 0, 0];
    mb = new DMB(M, ...off);
    mb.box('wood', -hx + 0.06, 0.12, -hz + 0.06, hx, 0.15, hz - 0.06, lin(0x8a6a4a), 'Y');
    mb.box('paintSteel', -hx, 0, -hz, hx, 0.12, -hz + 0.06, cs);
    mb.box('paintSteel', -hx, 0, hz - 0.06, hx, 0.12, hz, cs);
    mb.box('paintSteel', hx - 0.1, 0, -hz, hx, 0.15, hz, cs, 'xXYzZ'); // door sill
    col([hx, 0.075, hz], [0, 0.075, 0]);
    return { mb, colliders, hx, hz, height: 0.15, off };
  }
  throw new Error('depot: container piece ' + which);
}

// =============================================================================================
// box truck (local: x along the vehicle, cab at +x, origin on the ground under its middle)
// =============================================================================================
export function buildTruck(M, { body = 0xe8e6e0, cab = 0x2d4f7a } = {}) {
  const parts = { box: new DMB(M), cab: new DMB(M) };
  const bc = lin(body), cc = lin(cab), dark = [0.05, 0.05, 0.05], chrome = [0.75, 0.75, 0.75];
  const L = 7.6, bl = 5.4, W = 2.45;
  const bx0 = -L / 2, bx1 = bx0 + bl; // box body
  const b = parts.box, c = parts.cab;
  // chassis rails + wheels (on the box part)
  b.box('paintSteel', bx0 + 0.3, 0.55, -0.55, L / 2 - 0.4, 0.8, -0.4, dark);
  b.box('paintSteel', bx0 + 0.3, 0.55, 0.4, L / 2 - 0.4, 0.8, 0.55, dark);
  const wheel = (mb, x) => {
    for (const s of [-1, 1]) {
      mb.cyl('rubber', [x, 0.5, s * (W / 2 - 0.3)], [x, 0.5, s * (W / 2 - 0.02)], 0.5, 0.5, 18, [0.06, 0.06, 0.06]);
      mb.cyl('galv', [x, 0.5, s * (W / 2 - 0.015)], [x, 0.5, s * (W / 2 - 0.005)], 0.28, 0.28, 12, chrome, s > 0 ? 'b' : 'a');
    }
  };
  wheel(b, bx0 + 1.2);
  wheel(b, bx0 + 2.4);
  // box body: aluminium panels with ribs, rear roller shutter, bumper
  const y0 = 1.05, y1 = 3.6;
  b.box('cladding', bx0, y0, -W / 2, bx1, y1, W / 2, bc, 'yYzZ');
  b.box('slats', bx0, y0 + 0.05, -W / 2 + 0.06, bx0 + 0.001, y1 - 0.1, W / 2 - 0.06, mulc(bc, 0.9), 'x');
  b.box('paintSteel', bx0 - 0.02, y0, -W / 2, bx0 + 0.06, y1, -W / 2 + 0.06, mulc(bc, 0.8));
  b.box('paintSteel', bx0 - 0.02, y0, W / 2 - 0.06, bx0 + 0.06, y1, W / 2, mulc(bc, 0.8));
  b.box('paintSteel', bx0 - 0.02, y1 - 0.1, -W / 2, bx0 + 0.06, y1, W / 2, mulc(bc, 0.8));
  b.box('paintSteel', bx1 - 0.06, y0, -W / 2, bx1, y1, W / 2, bc, 'X');
  for (let k = 0; k <= 7; k++) for (const s of [-1, 1]) b.box('galv', bx0 + 0.1 + k * 0.74, y0, s * W / 2 - 0.01, bx0 + 0.14 + k * 0.74, y1, s * W / 2 + 0.01, [0.8, 0.8, 0.8], s > 0 ? 'Z' : 'z');
  b.box('hazard', bx0 - 0.12, 0.55, -W / 2 + 0.1, bx0 - 0.02, 0.75, W / 2 - 0.1, WHITE);
  b.box('paintSteel', bx0, 0.8, -W / 2 + 0.05, bx1, y0, W / 2 - 0.05, dark);
  // cab: lower body, windscreen, roof, mirrors
  const cx0 = bx1 + 0.12, cx1 = L / 2;
  c.box('paintSteel', cx0, 0.75, -W / 2 + 0.05, cx1, 1.75, W / 2 - 0.05, cc);
  c.box('paintSteel', cx0, 1.75, -W / 2 + 0.05, cx0 + 1.2, 2.75, W / 2 - 0.05, cc, 'xyYzZ');
  // windscreen and side windows (dark glass), slanted front
  c.quad('glassDark', [cx0 + 1.2, 1.78, -W / 2 + 0.1], [cx0 + 1.2, 1.78, W / 2 - 0.1], [cx0 + 1.05, 2.7, W / 2 - 0.1], [cx0 + 1.05, 2.7, -W / 2 + 0.1], [0.98, 0.16, 0], [0.15, 0.17, 0.18]);
  c.quad('paintSteel', [cx0 + 1.2, 1.75, -W / 2 + 0.05], [cx0 + 1.2, 1.75, W / 2 - 0.05], [cx0 + 1.2, 1.78, W / 2 - 0.05], [cx0 + 1.2, 1.78, -W / 2 + 0.05], [1, 0, 0], cc);
  for (const s of [-1, 1]) c.quad('glassDark', [cx0 + 0.15, 1.85, s * (W / 2 - 0.049)], [cx0 + 1.0, 1.85, s * (W / 2 - 0.049)], [cx0 + 1.0, 2.6, s * (W / 2 - 0.049)], [cx0 + 0.15, 2.6, s * (W / 2 - 0.049)], [0, 0, s], [0.15, 0.17, 0.18]);
  c.box('paintSteel', cx0 + 1.05, 2.7, -W / 2 + 0.05, cx0 + 1.2, 2.75, W / 2 - 0.05, cc, 'XY');
  c.box('paintSteel', cx1 - 0.05, 0.5, -W / 2, cx1 + 0.1, 0.8, W / 2, dark); // bumper
  c.box('galv', cx1, 0.9, -0.6, cx1 + 0.02, 1.5, 0.6, [0.3, 0.3, 0.3], 'X'); // grille
  for (const s of [-1, 1]) {
    c.box('trim', cx1, 1.0, s * 0.95 - 0.12, cx1 + 0.015, 1.12, s * 0.95 + 0.12, [0.9, 0.9, 0.85], 'X');
    c.box('dark', cx0 + 1.0, 2.0, s * (W / 2 + 0.25) - 0.04, cx0 + 1.06, 2.35, s * (W / 2 + 0.25) + 0.04, dark);
  }
  wheel(c, cx0 + 0.75);
  return { parts, L, W, bx0, bx1, cx0, cx1, y1 };
}

// =============================================================================================
// counterbalance forklift (local: x forward = forks at +x, origin on the floor under the body)
// =============================================================================================
export function buildForklift(M, { paint = 0xd8a01c } = {}) {
  const mb = new DMB(M);
  const p = lin(paint), dark = [0.06, 0.06, 0.06], steel = [0.35, 0.36, 0.37];
  // body and counterweight
  mb.box('paintSteel', -1.05, 0.25, -0.55, 0.55, 1.05, 0.55, p);
  mb.box('paintSteel', -1.25, 0.2, -0.56, -0.95, 1.15, 0.56, mulc(p, 0.85));
  // seat, steering wheel
  mb.box('rubber', -0.55, 1.05, -0.25, -0.1, 1.15, 0.25, dark);
  mb.box('rubber', -0.6, 1.15, -0.25, -0.5, 1.6, 0.25, dark);
  mb.cyl('rubber', [0.15, 1.35, 0], [0.18, 1.38, 0], 0.17, 0.17, 14, dark);
  // overhead guard: four posts and a grid roof
  for (const [x, z] of [[-0.9, -0.5], [-0.9, 0.5], [0.4, -0.5], [0.4, 0.5]]) mb.cbox('paintSteel', x, 1.6, z, 0.06, 1.1, 0.06, dark);
  mb.box('paintSteel', -0.95, 2.12, -0.55, 0.45, 2.17, 0.55, dark);
  // mast and carriage, forks lowered
  for (const z of [-0.35, 0.35]) mb.cbox('paintSteel', 0.68, 1.25, z, 0.1, 2.5, 0.08, steel);
  mb.cbox('paintSteel', 0.68, 2.45, 0, 0.1, 0.08, 0.78, steel);
  mb.box('paintSteel', 0.73, 0.08, -0.45, 0.8, 0.6, 0.45, steel);
  for (const z of [-0.3, 0.3]) mb.box('galv', 0.8, 0.06, z - 0.05, 1.95, 0.1, z + 0.05, [0.45, 0.45, 0.45]);
  // wheels
  for (const [x, r] of [[0.35, 0.33], [-0.8, 0.28]]) for (const s of [-1, 1]) mb.cyl('rubber', [x, r, s * 0.45], [x, r, s * 0.62], r, r, 16, dark);
  mb.box('hazard', -1.27, 0.3, -0.5, -1.25, 0.5, 0.5, WHITE, 'x');
  const colliders = [
    { s: 'box', h: [0.9, 0.5, 0.6], p: [-0.35, 0.55, 0] },
    { s: 'box', h: [0.07, 1.25, 0.43], p: [0.68, 1.25, 0] },
    { s: 'box', h: [0.7, 0.03, 0.56], p: [-0.25, 2.14, 0] },
    { s: 'box', h: [0.58, 0.03, 0.36], p: [1.37, 0.08, 0] },
  ];
  return { mb, colliders, hx: 1.6, hz: 0.62, cx: 0.35 };
}

// =============================================================================================
// floodlight pole: galvanised tube with a base plate, origin on the ground
// =============================================================================================
export function buildPole(M, { h = 8 }) {
  const mb = new DMB(M);
  const g = [0.62, 0.63, 0.62];
  mb.box('concrete', -0.3, 0, -0.3, 0.3, 0.25, 0.3, [0.8, 0.8, 0.78], 'xXYzZ');
  mb.cyl('galv', [0, 0.25, 0], [0, h, 0], 0.1, 0.065, 12, g, 'b');
  mb.box('galv', -0.22, 0.25, -0.22, 0.22, 0.27, 0.22, g, 'xXYzZ');
  // cross arm at the top
  mb.box('galv', -0.04, h - 0.1, -0.45, 0.04, h - 0.02, 0.45, g);
  return { mb, colliders: [{ s: 'box', h: [0.3, 0.125, 0.3], p: [0, 0.125, 0] }, { s: 'cyl', hh: h / 2, r: 0.09, p: [0, h / 2, 0] }] };
}

// =============================================================================================
// chain-link fence panel along x from 0 to L (posts at both ends), h tall, local z = 0 its line
// =============================================================================================
export function buildFence(M, { L, h = 2.6, gate = false }) {
  const mb = new DMB(M);
  const g = [0.6, 0.61, 0.6];
  mb.quad('chain', [0, 0.04, 0], [L, 0.04, 0], [L, h - 0.06, 0], [0, h - 0.06, 0], [0, 0, 1], [0.85, 0.85, 0.85]);
  mb.cyl('galv', [0, h - 0.05, 0], [L, h - 0.05, 0], 0.02, 0.02, 6, g);
  mb.cyl('galv', [0, 0.06, 0], [L, 0.06, 0], 0.012, 0.012, 6, g);
  for (const x of gate ? [0.03, L - 0.03] : [0.03]) mb.cyl('galv', [x, 0, 0], [x, h + 0.05, 0], 0.03, 0.03, 8, g, 'b');
  if (gate) {
    mb.cyl('galv', [0.03, h / 2, 0], [L - 0.03, h / 2, 0], 0.02, 0.02, 6, g);
    mb.cyl('galv', [0.03, 0.06, 0.0], [L - 0.03, h - 0.05, 0.0], 0.015, 0.015, 6, g);
  }
  // barbed wire: three strands on outriggers
  for (const k of [0, 1, 2]) mb.cyl('galv', [0, h + 0.1 + k * 0.12, -0.03 - k * 0.07], [L, h + 0.1 + k * 0.12, -0.03 - k * 0.07], 0.004, 0.004, 4, [0.4, 0.4, 0.4], '');
  mb.box('galv', 0, h - 0.02, -0.2, 0.04, h + 0.42, -0.17, g);
  return { mb, colliders: [{ s: 'box', h: [L / 2, h / 2, 0.02], p: [L / 2, h / 2, 0] }] };
}
