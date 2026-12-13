// Furniture for the house: blueprint builders (one Prop each: one merged mesh, a few colliders that
// follow the shape, honest mass / penetration / breakage data) and furnish(), which fills every
// room of a house from its data and glazes its windows.
//
// Local frame of every object: origin on the floor under its middle, +Y up, +X along its width,
// +Z is its FRONT (the side you sit on / open / look at). Wall-hung things have their back at z = 0
// (furnish puts that on the wall face) and their origin at the bottom of the object.
//
// data.furn = { kind, cover: 'none'|'low'|'high', stops: bool (stops rifle rounds), top: y of the
//               surface small things stand on, surf: [hx, hz] of that surface }
// data.breakable = { material, hp, pieces, fracture, electric, light, explosive, spill, ... } (destruct.js)
import * as THREE from 'three';
import { mulberry32 } from './proptex.js';
import { Kit, mat4, rbox, lathe, cyl, disc, tube, clamp, rr, pick, smoothNormals } from './geomkit.js';
import { GB } from './props.js';
import { furnMat, BOOK_DESIGNS, setFurnTextureAnisotropy } from './furnmat.js';

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;

// ---- palettes ----------------------------------------------------------------------------------
const FABRICS = [0x6f7378, 0x3f4a5c, 0x8c7a5e, 0x5d6b55, 0xa2573e, 0xb9b0a2, 0x4a4643, 0x7d5a6b, 0x2f3d3a, 0xc29a4e];
const VENEERS = [0xffffff, 0xe9d6c0, 0xb98d6a, 0x8a5a3c, 0x6b4630, 0xf5ead8];
const PAINTS = [0xf1efe9, 0xe6e2d8, 0x9aa38f, 0x3b4b5e, 0x7c858c, 0x2e3033, 0xd9cdb4];
const CERAMIC_COLS = [0xf4f2ec, 0xe9e4d8, 0x2f4f6f, 0xb85c38, 0x6d8a6a, 0x1f1f22, 0xd8b84a];
const BOOK_COLS = [0x7a1f1a, 0x1f3a5a, 0x2d4a2a, 0x8a6a2a, 0x3a2a40, 0xb8a888, 0x202020, 0x9a3a1a, 0x4a6a8a, 0x6a6a5a, 0xd8d0b8, 0x5a1a3a];
const WHITE = [1, 1, 1];
const hex2rgb = (h) => {
  const c = new THREE.Color(h);
  return [c.r, c.g, c.b];
};
const sstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
// contact shadow: darken vertices near the floor / near y0
const ao = (y0, k = 0.55, d = 0.18) => (x, y, z) => k + (1 - k) * sstep(y0, y0 + d, y);

// ---- blueprint assembly -------------------------------------------------------------------------
// knock = contact force (N) from which knocks start to hurt; the collider reports from 70 % of it
function finish(kit, o) {
  const { mesh, colliders, pieces, mats } = kit.build({ clone: !!o.noMarks, marks: o.marks || null });
  let brk = null;
  if (o.brk) {
    brk = { ...o.brk, pieces: pieces.map((p) => ({ ...p })), baseMats: mats };
  }
  const knock = brk ? brk.knock ?? defaultKnock(brk.material, o.mass || 10) : 0;
  if (brk) brk.knock = knock;
  return {
    kind: o.kind,
    material: o.material || 'wood',
    surfaceType: o.surface || o.material || 'wood',
    mesh,
    colliders,
    hx: o.hx,
    hz: o.hz,
    height: o.h,
    radius: o.radius || 0,
    dynamic: !!o.dynamic,
    mass: o.mass || 10,
    friction: o.friction ?? 0.65,
    restitution: o.restitution ?? 0.04,
    linDamp: o.linDamp ?? 0.12,
    angDamp: o.angDamp ?? 0.6,
    penetrable: (o.pen || 0) > 0,
    pen: o.pen || 0,
    seeThrough: !!o.seeThrough,
    noMarks: !!o.noMarks,
    castShadow: o.castShadow !== false,
    receiveShadow: true,
    contactEvents: !!brk && knock < 1e8,
    contactThreshold: brk ? Math.max(20, knock * 0.7) : undefined,
    data: {
      furn: { kind: o.kind, cover: o.cover || 'none', stops: !!o.stops, top: o.top ?? o.h, surf: o.surf || null, wall: !!o.wall, light: o.light || null, shelves: o.shelves || null },
      breakable: brk,
    },
  };
}
// contact force that starts to break a thing of this material and mass (resting load x a factor)
function defaultKnock(material, mass) {
  const g = 9.81 * mass;
  switch (material) {
    case 'glass': return Math.max(350, g * 14);
    case 'ceramic': return Math.max(120, g * 14);
    case 'plastic': return Math.max(900, g * 25);
    case 'cardboard': return Math.max(500, g * 25);
    case 'wood': return Math.max(8000, g * 60);
    case 'metal': return Math.max(9000, g * 40);
    default: return 1e9;
  }
}

// =============================================================================================
// shared bits
// =============================================================================================
// bar handle: a round bar on two posts, standing off the face at z (front face) - along x or y
function barHandle(k, p, cx, cy, cz, len, vertical = false) {
  const r = 0.006, off = 0.028;
  if (vertical) {
    k.tube(p, [[cx, cy - len / 2, cz + off], [cx, cy + len / 2, cz + off]], r, { radial: 8, caps: true });
    for (const s of [-1, 1]) k.cyl(p, 0, 0, 0, 0.004, off, { segs: 6, m: mat4(cx, cy + s * len * 0.42, cz, Math.PI / 2, 0, 0) });
  } else {
    k.tube(p, [[cx - len / 2, cy, cz + off], [cx + len / 2, cy, cz + off]], r, { radial: 8, caps: true });
    for (const s of [-1, 1]) k.cyl(p, 0, 0, 0, 0.004, off, { segs: 6, m: mat4(cx + s * len * 0.42, cy, cz, Math.PI / 2, 0, 0) });
  }
}
// knob handle
function knob(k, p, cx, cy, cz) {
  k.lathe(p, [[0.004, 0], [0.006, 0.012], [0.014, 0.02], [0.015, 0.026], [0.0, 0.03]], { segs: 10, m: mat4(cx, cy, cz, Math.PI / 2, 0, 0) });
}
// shaker door / drawer front facing +z, back face at z0: frame + recessed panel
function shakerFront(k, p, cx, cy, z0, w, h, t = 0.019, frame = 0.06) {
  const zc = z0 + t / 2;
  const f = Math.min(frame, w * 0.2, h * 0.2);
  k.box(p, cx - w / 2 + f / 2, cy, zc, f, h, t, { r: 0.002, seg: 1, grain: 1 });
  k.box(p, cx + w / 2 - f / 2, cy, zc, f, h, t, { r: 0.002, seg: 1, grain: 1 });
  k.box(p, cx, cy + h / 2 - f / 2, zc, w - 2 * f, f, t, { r: 0.002, seg: 1, grain: 0 });
  k.box(p, cx, cy - h / 2 + f / 2, zc, w - 2 * f, f, t, { r: 0.002, seg: 1, grain: 0 });
  k.box(p, cx, cy, z0 + t * 0.3, w - 2 * f + 0.004, h - 2 * f + 0.004, t * 0.6, { r: 0, grain: 1 });
}
// slab front with a slight edge roundover
function slabFront(k, p, cx, cy, z0, w, h, t = 0.019) {
  k.box(p, cx, cy, z0 + t / 2, w, h, t, { r: 0.003, seg: 1, grain: w > h ? 0 : 1 });
}

// a book standing on its bottom at (cx, y0, cz), spine facing +z, leaning by `lean` about z
function bookGeom(gb, rng, cx, y0, cz, w, h, d, color, lean = 0) {
  const t = new GB();
  const design = Math.floor(rng() * BOOK_DESIGNS);
  const u0 = design / BOOK_DESIGNS + 0.004, u1 = (design + 1) / BOOK_DESIGNS - 0.004;
  const c = hex2rgb(color);
  const cream = [0.98, 0.94, 0.82];
  const hw = w / 2, hd = d / 2;
  // faces: [normal, 4 corners (x,y,z) ccw seen from outside, uv mode]
  const F = [
    [[0, 0, 1], [[-hw, 0, hd], [hw, 0, hd], [hw, h, hd], [-hw, h, hd]], 'spine'],
    [[0, 0, -1], [[hw, 0, -hd], [-hw, 0, -hd], [-hw, h, -hd], [hw, h, -hd]], 'page'],
    [[0, 1, 0], [[-hw, h, hd], [hw, h, hd], [hw, h, -hd], [-hw, h, -hd]], 'page'],
    [[0, -1, 0], [[-hw, 0, -hd], [hw, 0, -hd], [hw, 0, hd], [-hw, 0, hd]], 'page'],
    [[1, 0, 0], [[hw, 0, hd], [hw, 0, -hd], [hw, h, -hd], [hw, h, hd]], 'cover'],
    [[-1, 0, 0], [[-hw, 0, -hd], [-hw, 0, hd], [-hw, h, hd], [-hw, h, -hd]], 'cover'],
  ];
  for (const [n, q, mode] of F) {
    const idx = q.map((v, i) => {
      let u, vv, col = c;
      if (mode === 'spine') {
        u = i === 0 || i === 3 ? u0 : u1;
        vv = i < 2 ? 0.02 : 0.98;
      } else if (mode === 'cover') {
        u = u0 + 0.01 + (i === 1 || i === 2 ? 0.02 : 0);
        vv = i < 2 ? 0.3 : 0.32;
      } else {
        u = u0 + 0.02;
        vv = 0.5;
        col = [cream[0] * 1.3, cream[1] * 1.3, cream[2] * 1.3];
      }
      return t.v(v[0], v[1], v[2], n[0], n[1], n[2], u, vv, col);
    });
    t.quadN(idx[0], idx[1], idx[2], idx[3]);
  }
  gb.add(t, mat4(cx, y0, cz, 0, 0, lean));
}

// =============================================================================================
// LIVING ROOM
// =============================================================================================
export function buildSofa(rng, o = {}) {
  const seats = o.seats || 3;
  const k = new Kit(rng);
  const fab = k.m('fabric', o.color ?? pick(rng, FABRICS));
  const wood = k.m('veneer', pick(rng, [0x6b4630, 0x3a2a20, 0xb98d6a]));
  const armW = 0.19, seatW = 0.6;
  const W = seats * seatW + armW * 2, D = 0.92, H = 0.84;
  const footH = 0.08, baseTop = 0.4, backT = 0.2;
  // feet
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.box(wood, sx * (W / 2 - 0.07), footH / 2, sz * (D / 2 - 0.07), 0.05, footH, 0.05, { r: 0.006, seg: 1 });
  const v0 = fab.gb.count;
  // base frame, back frame, arms (upholstered, well rounded)
  k.box(fab, 0, (footH + baseTop) / 2, 0.02, W - 0.02, baseTop - footH, D - 0.04, { r: 0.03, seg: 2 });
  k.box(fab, 0, (footH + H - 0.06) / 2, -D / 2 + backT / 2, W, H - 0.06 - footH, backT, { r: 0.05, seg: 3, sub: 2, bulge: 0.01, bulgeFaces: ['+y', '-z'] });
  for (const sx of [-1, 1]) k.box(fab, sx * (W / 2 - armW / 2), (footH + 0.63) / 2, 0.0, armW, 0.63 - footH, D, { r: 0.06, seg: 3, sub: 2, bulge: 0.012, bulgeFaces: ['+y', '+x', '-x'] });
  // seat cushions
  const cw = (W - armW * 2) / seats;
  for (let i = 0; i < seats; i++) {
    const cx = -W / 2 + armW + cw * (i + 0.5);
    k.box(fab, cx, baseTop + 0.075, -D / 2 + backT + (D - backT) / 2 + 0.005, cw - 0.006, 0.15, D - backT - 0.01, { r: 0.045, seg: 3, sub: 3, bulge: 0.025, bulgeFaces: ['+y', '+z'] });
    // back cushions, leaning back a little
    k.box(fab, 0, 0, 0, cw - 0.01, 0.46, 0.17, { r: 0.06, seg: 3, sub: 3, bulge: 0.03, bulgeFaces: ['+z', '+y'], m: mat4(cx, baseTop + 0.15 + 0.22, -D / 2 + backT + 0.07, -0.16, 0, 0) });
  }
  k.shade(fab, ao(0.02, 0.5, 0.3), v0);
  k.cbox(0, (footH + baseTop + 0.15) / 2, 0.02, W / 2 - 0.01, (baseTop + 0.15 - footH) / 2, D / 2 - 0.02);
  k.cbox(0, (footH + H) / 2, -D / 2 + 0.16, W / 2, (H - footH) / 2, 0.16);
  for (const sx of [-1, 1]) k.cbox(sx * (W / 2 - armW / 2), (footH + 0.63) / 2, 0, armW / 2, (0.63 - footH) / 2, D / 2);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.cbox(sx * (W / 2 - 0.07), footH / 2, sz * (D / 2 - 0.07), 0.025, footH / 2, 0.025);
  return finish(k, {
    kind: seats > 1 ? 'sofa' : 'armchair', material: 'sand', surface: 'fabric', hx: W / 2, hz: D / 2, h: H,
    dynamic: true, mass: 22 + seats * 14, pen: 0.75, cover: 'low', top: baseTop + 0.15, friction: 0.8,
    brk: { material: 'fabric', hp: 1e9, spill: 'stuffing', bulletMul: 1 },
  });
}

export function buildCoffeeTable(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || rr(rng, 1.0, 1.25), D = o.d || rr(rng, 0.55, 0.65), H = 0.42;
  const metal = rng() < 0.5;
  const frame = metal ? k.m('blackmetal', 0x222222) : k.m('veneer', pick(rng, VENEERS));
  const glass = k.m('glass', 0xd6e4df, { key: 'tbl', opacity: 0.12 });
  const gT = 0.01;
  const legS = metal ? 0.022 : 0.045;
  const lx = W / 2 - 0.05, lz = D / 2 - 0.05;
  const legs = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    legs.push(k.piece('leg' + legs.length, { kind: 'leg', hp: metal ? 1e9 : 35, detach: 'chunk', mat: metal ? 'metal' : 'wood', mass: 0.8 }, () => {
      k.box(frame, sx * lx, (H - gT) / 2, sz * lz, legS, H - gT, legS, { r: metal ? 0.003 : 0.006, seg: 1, grain: 1 });
      k.cbox(sx * lx, (H - gT) / 2, sz * lz, legS / 2, (H - gT) / 2, legS / 2);
    }));
  }
  // rails under the glass and a lower shelf
  const rail = metal ? 0.022 : 0.05;
  for (const sz of [-1, 1]) k.box(frame, 0, H - gT - rail / 2, sz * lz, 2 * lx - legS, rail, metal ? 0.022 : 0.02, { r: 0.002, seg: 1 });
  for (const sx of [-1, 1]) k.box(frame, sx * lx, H - gT - rail / 2, 0, metal ? 0.022 : 0.02, rail, 2 * lz - legS, { r: 0.002, seg: 1 });
  const shelfY = 0.12;
  k.box(frame, 0, shelfY, 0, 2 * lx - legS, 0.018, 2 * lz - legS, { r: 0.003, seg: 1 });
  k.cbox(0, shelfY, 0, lx - legS / 2, 0.009, lz - legS / 2);
  // a couple of magazines on the shelf
  const mag = k.m('paper', 0xffffff);
  for (let i = 0; i < 2; i++) k.box(mag, rr(rng, -0.2, 0.2), shelfY + 0.012 + i * 0.006, rr(rng, -0.05, 0.05), 0.21, 0.005, 0.28, { r: 0, m: null, uo: 0, vo: 0, tile: [2, 2] });
  k.piece('top', { kind: 'glass', hp: 10, detach: 'shatter', mat: 'glass', knock: 900 }, () => {
    k.box(glass, 0, H - gT / 2, 0, W, gT, D, { r: 0.003, seg: 1 });
    k.cbox(0, H - gT / 2, 0, W / 2, gT / 2, D / 2);
  });
  return finish(k, {
    kind: 'coffeeTable', material: 'wood', surface: metal ? 'metal' : 'wood', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: metal ? 24 : 20,
    pen: 0.85, cover: 'none', top: H, surf: [W / 2 - 0.08, D / 2 - 0.08],
    brk: { material: metal ? 'metal' : 'wood', hp: metal ? 1e9 : 90, fracture: 'pieces', knock: 1200 },
  });
}

// cabinet carcass helper: panels of a box W x H x D standing on `y0`, open front, at z = 0 centre
function carcass(k, p, W, H, D, y0 = 0, t = 0.018, back = true) {
  k.box(p, 0, y0 + H - t / 2, 0, W, t, D, { r: 0.002, seg: 1, grain: 0 });
  k.box(p, 0, y0 + t / 2, 0, W - 2 * t, t, D - 0.01, { r: 0, grain: 0 });
  for (const s of [-1, 1]) k.box(p, s * (W / 2 - t / 2), y0 + (H - t) / 2, 0, t, H - t, D, { r: 0.002, seg: 1, grain: 1 });
  if (back) k.box(p, 0, y0 + H / 2, -D / 2 + 0.004, W - 2 * t, H - 2 * t, 0.006, { r: 0, grain: 1 });
}

export function buildTVStand(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || rr(rng, 1.4, 1.7), D = 0.42, H = 0.5;
  const ven = k.m('veneer', o.color ?? pick(rng, VENEERS));
  const front = rng() < 0.5 ? ven : k.m('paint', pick(rng, PAINTS));
  const legH = 0.08;
  const chrome = k.m('blackmetal', 0x1c1c1c);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.box(chrome, sx * (W / 2 - 0.06), legH / 2, sz * (D / 2 - 0.06), 0.03, legH, 0.03, { r: 0.004, seg: 1 });
  const v0 = ven.gb.count;
  carcass(k, ven, W, H - legH, D, legH);
  k.box(ven, 0, legH + (H - legH) / 2, 0, 0.018, H - legH - 0.036, D - 0.02, { r: 0, grain: 1 });
  // doors on the outer thirds, open middle with a console box
  const dw = (W - 0.036) / 3;
  for (const s of [-1, 1]) {
    k.piece('door' + s, { kind: 'door', hp: 30, detach: 'chunk', mat: 'wood', mass: 3 }, () => {
      slabFront(k, front, s * (dw + 0.002), legH + (H - legH) / 2, D / 2, dw - 0.004, H - legH - 0.006);
      k.box(chrome, s * (dw + 0.002) - s * (dw / 2 - 0.05), legH + (H - legH) / 2, D / 2 + 0.026, 0.012, 0.12, 0.012, { r: 0.003, seg: 1 });
    });
  }
  const box = k.m('plastic', 0x161616);
  k.box(box, 0, legH + 0.02 + 0.04, 0.02, 0.3, 0.07, 0.26, { r: 0.008, seg: 1 });
  k.shade(ven, ao(legH, 0.7, 0.12), v0);
  k.cbox(0, legH + (H - legH) / 2, 0, W / 2, (H - legH) / 2, D / 2);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.cbox(sx * (W / 2 - 0.06), legH / 2, sz * (D / 2 - 0.06), 0.015, legH / 2, 0.015);
  return finish(k, {
    kind: 'tvStand', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: 32, pen: 0.6, cover: 'low', top: H, surf: [W / 2 - 0.1, D / 2 - 0.08],
    brk: { material: 'wood', hp: 160, fracture: 'split' },
  });
}

export function buildTV(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || pick(rng, [1.0, 1.12, 1.24]), Hs = W * 0.5625 + 0.02, T = 0.055;
  const shell = k.m('plastic', 0x111111, { rough: 0.35 });
  const screen = k.m('screen', 0xffffff, { on: o.on !== false, key: 'tv' });
  const standH = 0.07;
  const y0 = standH;
  // pedestal stand
  k.box(shell, 0, 0.006, -0.02, 0.34, 0.012, 0.22, { r: 0.004, seg: 1 });
  k.box(shell, 0, standH / 2 + 0.01, -0.03, 0.06, standH, 0.03, { r: 0.006, seg: 1 });
  // panel with a thin bezel, a fatter back
  k.box(shell, 0, y0 + Hs / 2, -0.012, W, Hs, 0.022, { r: 0.004, seg: 1 });
  k.box(shell, 0, y0 + Hs * 0.45, -0.035, W * 0.72, Hs * 0.62, 0.035, { r: 0.012, seg: 2 });
  k.piece('screen', { kind: 'screen', hp: 1e9, mat: 'glass', absorb: false }, () => {
    k.box(screen, 0, y0 + Hs / 2 + 0.004, 0.0005, W - 0.016, Hs - 0.024, 0.002, { r: 0, tile: [1, 1] });
  });
  // screen uv: whole picture across the screen front
  const g = screen.gb;
  for (let i = 0; i < g.count; i++) {
    g.U[i * 2] = (g.P[i * 3] + (W - 0.016) / 2) / (W - 0.016);
    g.U[i * 2 + 1] = (g.P[i * 3 + 1] - (y0 + 0.004 + 0.012)) / (Hs - 0.024);
  }
  k.cbox(0, y0 + Hs / 2, -0.02, W / 2, Hs / 2, 0.03);
  k.cbox(0, 0.04, -0.02, 0.17, 0.04, 0.11);
  return finish(k, {
    kind: 'tv', material: 'wood', surface: 'plastic', hx: W / 2, hz: 0.11, h: y0 + Hs, dynamic: true, mass: 13, pen: 0.7, cover: 'none',
    brk: { material: 'plastic', hp: 70, electric: { screen: true }, fracture: 'burst', bulletMul: 1 },
  });
}

export function buildBookcase(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || pick(rng, [0.8, 0.9, 1.0]), D = 0.32, H = o.h || pick(rng, [1.8, 1.95, 2.0]);
  const ven = k.m('veneer', o.color ?? pick(rng, VENEERS));
  const bk = k.m('books', 0xffffff);
  const t = 0.02;
  const v0 = ven.gb.count;
  carcass(k, ven, W, H - 0.07, D, 0.07, t);
  k.box(ven, 0, 0.035, 0.0, W - 0.04, 0.07, D - 0.03, { r: 0.002, seg: 1, grain: 0 }); // plinth
  const nSh = Math.max(3, Math.round((H - 0.1) / 0.36));
  const pitch = (H - 0.07 - t) / nSh;
  let books = 0;
  for (let s = 0; s < nSh; s++) {
    const y = 0.07 + t + s * pitch; // shelf top surface
    if (s > 0) k.box(ven, 0, y - t / 2, 0.005, W - 2 * t, t, D - 0.02, { r: 0.002, seg: 1, grain: 0 });
    // a row of books (sometimes a gap with a lying stack or an ornament)
    let x = -W / 2 + t + 0.005;
    const xEnd = W / 2 - t - 0.005;
    const gapAt = rng() < 0.55 ? rr(rng, -W / 2 + 0.25, W / 2 - 0.25) : 99;
    const rowStart = books;
    let leanNext = 0;
    while (x < xEnd - 0.03) {
      if (Math.abs(x - gapAt) < 0.12) {
        // a short stack lying flat
        let sy = y;
        const nStack = 3 + Math.floor(rng() * 3);
        for (let i = 0; i < nStack && sy < y + pitch - t - 0.06; i++) {
          const bl = rr(rng, 0.17, 0.23), bt = rr(rng, 0.025, 0.045), bd = rr(rng, 0.14, 0.2);
          const col = pick(rng, BOOK_COLS);
          const yy = sy + bt / 2, cx = gapAt + bl / 2 + rr(rng, -0.01, 0.01);
          k.piece('book' + books++, { kind: 'book', hp: 4, detach: 'chunk', mat: 'cardboard', mass: 0.6, absorb: true }, () => {
            // a standing book turned a quarter onto its side
            bookGeom(bk.gb, rng, cx, yy, D / 2 - 0.02 - bd / 2, bt, bl, bd, col, Math.PI / 2);
          });
          sy += bt;
        }
        x += 0.26;
        continue;
      }
      const bw = rr(rng, 0.018, 0.05), bh = Math.min(pitch - t - 0.02, rr(rng, 0.19, 0.29)), bd = rr(rng, 0.15, Math.min(0.24, D - 0.05));
      const col = pick(rng, BOOK_COLS);
      const lean = leanNext;
      leanNext = 0;
      const bx = x + bw / 2;
      k.piece('book' + books++, { kind: 'book', hp: 4, detach: 'chunk', mat: 'cardboard', mass: 0.4 + bw * 10, absorb: true }, () => {
        bookGeom(bk.gb, rng, bx, y, D / 2 - 0.02 - bd / 2, bw, bh, bd, col, lean);
      });
      x += bw + (rng() < 0.08 ? 0.02 : 0.001);
      if (rng() < 0.04 && x < xEnd - 0.1) {
        leanNext = -0.25;
        x += 0.06;
      }
    }
    void rowStart;
    // the row's collider: rounds stop / slow in the books (removed when most are gone)
    k.piece('row' + s, { kind: 'row', hp: 1e9, rowOf: [rowStart, books], absorb: false }, () => {
      k.cbox(0, y + (pitch - t) * 0.4, 0.02, W / 2 - t, (pitch - t) * 0.4, D / 2 - 0.04);
    });
  }
  k.shade(ven, ao(0, 0.7, 0.1), v0);
  // carcass colliders: sides, top, back, plinth
  for (const s of [-1, 1]) k.cbox(s * (W / 2 - t / 2), H / 2, 0, t / 2, H / 2, D / 2);
  k.cbox(0, H - t / 2, 0, W / 2, t / 2, D / 2);
  k.cbox(0, H / 2, -D / 2 + 0.006, W / 2, H / 2, 0.006);
  k.cbox(0, 0.045, 0, W / 2 - t, 0.045, D / 2);
  for (let s = 1; s < nSh; s++) k.cbox(0, 0.07 + t + s * pitch - t / 2, 0, W / 2 - t, t / 2, D / 2 - 0.01);
  return finish(k, {
    kind: 'bookcase', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: 38 + books * 0.5, pen: 0.55, cover: 'high', top: H,
    brk: { material: 'wood', hp: 220, fracture: 'split' }, angDamp: 0.8,
  });
}

export function buildSideboard(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || rr(rng, 1.4, 1.8), D = 0.45, H = 0.82;
  const ven = k.m('veneer', o.color ?? pick(rng, VENEERS));
  const metal = k.m('brass', 0xc8a060);
  const legH = 0.12;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.cyl(ven, sx * (W / 2 - 0.06), 0, sz * (D / 2 - 0.06), 0.018, legH + 0.01, { r2: 0.025, segs: 10 });
  const v0 = ven.gb.count;
  carcass(k, ven, W, H - legH, D, legH);
  const n = W > 1.55 ? 3 : 2;
  const cw = (W - 0.036) / n;
  for (let i = 0; i < n; i++) {
    const cx = -W / 2 + 0.018 + cw * (i + 0.5);
    const isDrawers = i === 1 && n === 3;
    if (isDrawers) {
      for (let d = 0; d < 3; d++) {
        const dh = (H - legH - 0.04) / 3;
        const cy = legH + 0.02 + dh * (d + 0.5);
        k.piece('drawer' + d, { kind: 'drawer', hp: 25, detach: 'chunk', mat: 'wood', mass: 2.5 }, () => {
          slabFront(k, ven, cx, cy, D / 2, cw - 0.006, dh - 0.006);
          barHandle(k, metal, cx, cy, D / 2 + 0.019, 0.12);
        });
      }
    } else {
      k.piece('door' + i, { kind: 'door', hp: 30, detach: 'chunk', mat: 'wood', mass: 3 }, () => {
        shakerFront(k, ven, cx, legH + (H - legH) / 2, D / 2, cw - 0.006, H - legH - 0.03);
        barHandle(k, metal, cx + (i === 0 ? cw / 2 - 0.05 : -cw / 2 + 0.05), legH + (H - legH) * 0.62, D / 2 + 0.019, 0.1, true);
      });
    }
  }
  k.shade(ven, ao(legH, 0.7, 0.1), v0);
  k.cbox(0, legH + (H - legH) / 2, 0, W / 2, (H - legH) / 2, D / 2);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.cbox(sx * (W / 2 - 0.06), legH / 2, sz * (D / 2 - 0.06), 0.02, legH / 2, 0.02);
  return finish(k, {
    kind: 'sideboard', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: 48, pen: 0.6, cover: 'low', top: H, surf: [W / 2 - 0.1, D / 2 - 0.08],
    brk: { material: 'wood', hp: 200, fracture: 'split' },
  });
}

export function buildSideTable(rng, o = {}) {
  const k = new Kit(rng);
  const S = o.s || rr(rng, 0.42, 0.5), H = o.h || rr(rng, 0.5, 0.58);
  const ven = k.m('veneer', o.color ?? pick(rng, VENEERS));
  k.box(ven, 0, H - 0.015, 0, S, 0.03, S, { r: 0.006, seg: 2 });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    k.piece('leg', { kind: 'leg', hp: 25, detach: 'chunk', mat: 'wood', mass: 0.4 }, () => {
      k.box(ven, sx * (S / 2 - 0.035), (H - 0.03) / 2, sz * (S / 2 - 0.035), 0.035, H - 0.03, 0.035, { r: 0.005, seg: 1, grain: 1 });
      k.cbox(sx * (S / 2 - 0.035), (H - 0.03) / 2, sz * (S / 2 - 0.035), 0.0175, (H - 0.03) / 2, 0.0175);
    });
  }
  k.box(ven, 0, 0.14, 0, S - 0.05, 0.015, S - 0.05, { r: 0.002, seg: 1 });
  k.cbox(0, H - 0.015, 0, S / 2, 0.015, S / 2);
  k.cbox(0, 0.14, 0, S / 2 - 0.03, 0.008, S / 2 - 0.03);
  return finish(k, {
    kind: 'sideTable', material: 'wood', surface: 'wood', hx: S / 2, hz: S / 2, h: H, dynamic: true, mass: 7, pen: 0.85, top: H, surf: [S / 2 - 0.06, S / 2 - 0.06],
    brk: { material: 'wood', hp: 45, fracture: 'pieces' },
  });
}

// lamp: floor (tall pole) or table (ceramic base). The light sits at data.furn.light (local).
export function buildLamp(rng, o = {}) {
  const floor = o.type === 'floor';
  const k = new Kit(rng);
  const shadeCol = pick(rng, [0xf3ead8, 0xe8dcc4, 0xd8d2c8, 0x9a8a70]);
  const shade = k.m('shade', shadeCol, { on: o.on !== false, key: 'lamp' + (o.on === false ? 0 : 1) });
  const bulb = k.m('bulb', 0xffffff, { on: o.on !== false, key: 'lamp' + (o.on === false ? 0 : 1) });
  let H, bulbY, cols = [];
  if (floor) {
    const metal = k.m(pick(rng, ['brass', 'blackmetal', 'chrome']), 0xb89a60);
    H = rr(rng, 1.5, 1.65);
    k.lathe(metal, [[0.0, 0.0], [0.15, 0.0, true], [0.15, 0.015, true], [0.12, 0.028], [0.02, 0.035], [0.0, 0.035]], { segs: 20 });
    k.cyl(metal, 0, 0.03, 0, 0.012, H - 0.3, { segs: 8 });
    bulbY = H - 0.2;
    k.lathe(shade, [[0.2, H - 0.32], [0.15, H - 0.04]], { segs: 22 });
    k.lathe(metal, [[0.012, bulbY - 0.06], [0.02, bulbY - 0.03], [0.02, bulbY - 0.01]], { segs: 8 });
    cols.push(k.col({ s: 'cyl', hh: 0.0175, r: 0.15, p: [0, 0.0175, 0] }));
    cols.push(k.cbox(0, (H - 0.3) / 2 + 0.03, 0, 0.012, (H - 0.3) / 2, 0.012));
    cols.push(k.col({ s: 'cyl', hh: 0.14, r: 0.17, p: [0, H - 0.18, 0] }));
  } else {
    const cer = k.m('ceramic', pick(rng, CERAMIC_COLS));
    H = rr(rng, 0.5, 0.6);
    const bh = H - 0.24;
    k.lathe(cer, [[0.0, 0.0], [0.06, 0.0, true], [0.075, bh * 0.2], [0.085, bh * 0.5], [0.07, bh * 0.8], [0.025, bh * 0.95], [0.012, bh]], { segs: 20 });
    bulbY = bh + 0.07;
    k.lathe(shade, [[0.16, bh + 0.0], [0.11, H]], { segs: 20 });
    cols.push(k.col({ s: 'cyl', hh: bh / 2, r: 0.08, p: [0, bh / 2, 0] }));
    cols.push(k.col({ s: 'cyl', hh: 0.12, r: 0.15, p: [0, bh + 0.12, 0] }));
  }
  k.piece('bulb', { kind: 'bulb', hp: 1, detach: 'shatter', mat: 'glass' }, () => {
    k.lathe(bulb, [[0.0, bulbY - 0.03], [0.022, bulbY - 0.015], [0.03, bulbY + 0.02], [0.0, bulbY + 0.055]], { segs: 12 });
  });
  return finish(k, {
    kind: floor ? 'floorLamp' : 'tableLamp', material: 'wood', surface: floor ? 'metal' : 'ceramic', hx: floor ? 0.2 : 0.16, hz: floor ? 0.2 : 0.16, h: H,
    dynamic: true, mass: floor ? 7 : 2.2, pen: 0.9, light: [0, bulbY + 0.01, 0], angDamp: 0.4,
    brk: { material: floor ? 'glass' : 'ceramic', hp: floor ? 12 : 6, electric: { light: true }, fracture: floor ? 'none' : 'burst', knock: floor ? 1500 : undefined },
  });
}

export function buildPlant(rng, o = {}) {
  const k = new Kit(rng);
  const big = o.big ?? rng() < 0.6;
  const R = big ? rr(rng, 0.16, 0.2) : rr(rng, 0.09, 0.12);
  const PH = big ? R * 1.7 : R * 1.5;
  const pot = k.m('ceramic', pick(rng, [0xb4643c, 0xa95a36, 0xe8e2d6, 0x2a2a2c, 0x5a6a5a]), { rough: 0.5 });
  const soil = k.m('soil', 0x3a2c22);
  const leaf = k.m('leaf', 0xffffff);
  const stem = k.m('veneer', 0x5a4a30);
  k.lathe(pot, [[R * 0.7, 0.0, true], [R * 0.95, PH * 0.85], [R, PH * 0.88, true], [R * 1.05, PH * 0.9], [R * 1.05, PH, true], [R * 0.96, PH, true], [R * 0.93, PH * 0.9]], { segs: 22 });
  disc(pot.gb, 0, 0.002, 0, R * 0.7, { segs: 22, dir: -1 });
  disc(soil.gb, 0, PH * 0.86, 0, R * 0.93, { segs: 22, dir: 1, tile: soil.tile });
  const pc = k.piece('foliage', { kind: 'foliage', hp: 1e9, detach: 'chunk', mat: 'fabric', mass: 0.8 }, () => {
    const n = big ? 14 : 7;
    const topH = big ? rr(rng, 0.7, 1.2) : rr(rng, 0.25, 0.4);
    for (let i = 0; i < n; i++) {
      const a = rng() * TAU, tilt = rr(rng, 0.05, 0.45);
      const len = topH * rr(rng, 0.6, 1.0);
      const ex = Math.sin(tilt) * Math.cos(a) * len, ez = Math.sin(tilt) * Math.sin(a) * len, ey = Math.cos(tilt) * len;
      const y0 = PH * 0.86;
      k.tube(stem, [[0, y0, 0], [ex * 0.5, y0 + ey * 0.55, ez * 0.5], [ex, y0 + ey, ez]], big ? 0.006 : 0.003, { radial: 5, segs: 6, caps: false });
      // leaves along the upper part of the stem
      const nl = big ? 5 : 3;
      for (let j = 0; j < nl; j++) {
        const t = 0.45 + (j / nl) * 0.55;
        const px = ex * t, py = y0 + ey * t, pz = ez * t;
        const ll = (big ? rr(rng, 0.14, 0.24) : rr(rng, 0.07, 0.11)) * (1.1 - t * 0.3);
        const yaw = rng() * TAU, pitch = rr(rng, -0.9, 0.3);
        leafCard(leaf.gb, px, py, pz, ll, yaw, pitch, rng);
      }
    }
  });
  void pc;
  k.col({ s: 'cyl', hh: PH / 2, r: R * 1.02, p: [0, PH / 2, 0] });
  return finish(k, {
    kind: 'plant', material: 'wood', surface: 'ceramic', hx: R * 1.6, hz: R * 1.6, h: PH + (big ? 0.9 : 0.3), radius: R, dynamic: true, mass: big ? 11 : 2.5, pen: 0.4,
    brk: { material: 'ceramic', hp: big ? 18 : 8, spill: 'soil', fracture: 'burst' },
  });
}
function leafCard(gb, x, y, z, L, yaw, pitch, rng) {
  const t = new GB();
  const w = L * 0.45;
  // two quads with a fold along the midrib
  const fold = 0.25;
  const c = 0.85 + rng() * 0.3;
  const col = [c, c, c];
  const pts = [[0, 0, 0, 0.5, 0], [-w / 2, Math.sin(fold) * w * 0.3, L * 0.5, 0, 0.5], [0, 0, L, 0.5, 1], [w / 2, Math.sin(fold) * w * 0.3, L * 0.5, 1, 0.5]];
  const ids = pts.map((p) => t.v(p[0], p[1], p[2], 0, 1, 0, p[3], p[4], col));
  t.quad(ids[0], ids[1], ids[2], ids[3]);
  smoothNormals(t);
  gb.add(t, mat4(x, y, z, pitch, yaw, 0));
}

// wall picture / mirror: back on z = 0, bottom edge at y = 0
export function buildPicture(rng, o = {}) {
  const k = new Kit(rng);
  const mirror = !!o.mirror;
  const W = o.w || (mirror ? rr(rng, 0.5, 0.8) : rr(rng, 0.4, 0.9)), H = o.h || (mirror ? rr(rng, 0.7, 1.0) : W * rr(rng, 0.7, 1.3));
  const fw = rr(rng, 0.03, 0.06), fd = 0.03;
  const frame = rng() < 0.4 ? k.m('blackmetal', 0x1a1a1a) : rng() < 0.5 ? k.m('brass', 0xb08a4a) : k.m('veneer', pick(rng, VENEERS));
  // moulding: four mitred-ish bars
  k.box(frame, 0, H - fw / 2, fd / 2, W, fw, fd, { r: 0.006, seg: 2, grain: 0 });
  k.box(frame, 0, fw / 2, fd / 2, W, fw, fd, { r: 0.006, seg: 2, grain: 0 });
  for (const s of [-1, 1]) k.box(frame, s * (W / 2 - fw / 2), H / 2, fd / 2, fw, H - 2 * fw + 0.002, fd, { r: 0.006, seg: 2, grain: 1 });
  if (mirror) {
    const mir = k.m('mirror', 0xc8ccd0);
    k.piece('glass', { kind: 'glass', hp: 3, detach: 'shatter', mat: 'glass' }, () => {
      k.box(mir, 0, H / 2, fd * 0.45, W - 2 * fw + 0.01, H - 2 * fw + 0.01, 0.005, { r: 0 });
    });
  } else {
    const paper = k.m('paper', 0xffffff);
    const q = Math.floor(rng() * 4);
    const u0 = (q % 2) * 0.5, v0 = Math.floor(q / 2) * 0.5;
    const mount = rng() < 0.5 ? 0.04 : 0;
    const iw = W - 2 * fw - mount * 2, ih = H - 2 * fw - mount * 2;
    if (mount) k.box(k.m('paint', 0xf2efe6), 0, H / 2, fd * 0.3, W - 2 * fw + 0.004, H - 2 * fw + 0.004, 0.003, { r: 0 });
    const t = new GB();
    const ids = [[-iw / 2, 0, u0 + 0.01, v0 + 0.01], [iw / 2, 0, u0 + 0.49, v0 + 0.01], [iw / 2, ih, u0 + 0.49, v0 + 0.49], [-iw / 2, ih, u0 + 0.01, v0 + 0.49]].map((p) => t.v(p[0], p[1] + fw + mount, fd * 0.3 + 0.002, 0, 0, 1, p[2], p[3]));
    t.quad(ids[0], ids[1], ids[2], ids[3]);
    paper.gb.add(t);
    k.box(paper, 0, H / 2, fd * 0.15, W - fw, H - fw, fd * 0.3, { r: 0, tile: [9, 9] }); // backing board
    const gl = k.m('glass', 0xffffff, { key: 'pic', opacity: 0.05 });
    k.piece('glass', { kind: 'glass', hp: 2, detach: 'shatter', mat: 'glass' }, () => {
      k.box(gl, 0, H / 2, fd * 0.62, W - 2 * fw + 0.008, H - 2 * fw + 0.008, 0.002, { r: 0 });
    });
  }
  k.cbox(0, H / 2, fd / 2, W / 2, H / 2, fd / 2);
  return finish(k, {
    kind: mirror ? 'mirror' : 'picture', material: 'wood', surface: 'glass', hx: W / 2, hz: fd / 2, h: H, dynamic: false, mass: mirror ? 8 : 3, pen: 0.95, wall: true,
    brk: { material: 'wood', hp: 30, fracture: 'fall', knock: 1e9 },
  });
}

// rug: visual only (not a prop). Returns a Mesh lying on the floor centred on the origin.
export function buildRug(rng, w, d) {
  const g = new THREE.PlaneGeometry(w, d, 8, 8);
  g.rotateX(-Math.PI / 2);
  // edges curl down a hair so the rug has a visible thickness at grazing angles
  const P = g.getAttribute('position');
  for (let i = 0; i < P.count; i++) P.setY(i, 0.006);
  const col = new Float32Array(P.count * 3).fill(1);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const m = furnMat('rug', 0xffffff).mat;
  const mesh = new THREE.Mesh(g, m);
  mesh.receiveShadow = true;
  mesh.name = 'rug';
  return mesh;
}

// =============================================================================================
// DINING
// =============================================================================================
export function buildDiningTable(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || rr(rng, 1.5, 1.9), D = o.d || rr(rng, 0.85, 0.95), H = 0.76;
  const ven = k.m('veneer', o.color ?? pick(rng, VENEERS));
  const topT = 0.035;
  const v0 = ven.gb.count;
  // top: 4 boards
  const nb = 4;
  for (let i = 0; i < nb; i++) {
    const bz = -D / 2 + (D / nb) * (i + 0.5);
    k.box(ven, 0, H - topT / 2, bz, W, topT, D / nb - 0.002, { r: 0.004, seg: 1, grain: 0 });
  }
  // aprons
  const ax = W / 2 - 0.12, az = D / 2 - 0.08;
  for (const s of [-1, 1]) k.box(ven, 0, H - topT - 0.045, s * az, 2 * ax, 0.09, 0.022, { r: 0.002, seg: 1, grain: 0 });
  for (const s of [-1, 1]) k.box(ven, s * ax, H - topT - 0.045, 0, 0.022, 0.09, 2 * az, { r: 0.002, seg: 1, grain: 2 });
  // legs (each a piece: shoot one off and the table tips)
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    k.piece('leg', { kind: 'leg', hp: 45, detach: 'chunk', mat: 'wood', mass: 2.2, absorb: true }, () => {
      const lx = sx * (ax - 0.02), lz = sz * (az - 0.02);
      const t = new GB();
      rbox(t, 0, (H - topT) / 2, 0, 0.065, H - topT, 0.065, { r: 0.006, seg: 1, tile: ven.tile, grain: 1, uo: rng() * 5 });
      // taper towards the foot
      for (let i = 0; i < t.count; i++) {
        const y = t.P[i * 3 + 1];
        const f = 0.7 + 0.3 * (y / (H - topT));
        t.P[i * 3] *= f;
        t.P[i * 3 + 2] *= f;
      }
      ven.gb.add(t, mat4(lx, 0, lz));
      k.cbox(lx, (H - topT) / 2, lz, 0.03, (H - topT) / 2, 0.03);
    });
  }
  k.shade(ven, (x, y) => (y < H - topT - 0.001 ? 0.85 : 1), v0);
  k.cbox(0, H - topT / 2, 0, W / 2, topT / 2, D / 2);
  k.cbox(0, H - topT - 0.045, 0, ax, 0.045, az);
  return finish(k, {
    kind: 'diningTable', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: 36, pen: 0.7, cover: 'low', top: H, surf: [W / 2 - 0.1, D / 2 - 0.08],
    brk: { material: 'wood', hp: 240, fracture: 'split' },
  });
}

export function buildChair(rng, o = {}) {
  const k = new Kit(rng);
  const ven = k.m('veneer', o.color ?? pick(rng, VENEERS));
  const pad = k.m('fabric', o.fabric ?? pick(rng, FABRICS));
  const W = 0.44, D = 0.46, SH = 0.46, BH = 0.9;
  const L = 0.035;
  const meta = { hp: 1e9, detach: 'chunk', mat: 'wood' };
  for (const sx of [-1, 1]) {
    k.piece('frontLeg', { ...meta, kind: 'leg', mass: 0.5 }, () => {
      k.box(ven, sx * (W / 2 - L / 2), SH / 2, D / 2 - L / 2, L, SH, L, { r: 0.004, seg: 1, grain: 1 });
      k.cbox(sx * (W / 2 - L / 2), SH / 2, D / 2 - L / 2, L / 2, SH / 2, L / 2);
    });
    // back leg runs up into the back post, raked back above the seat
    k.piece('backLeg', { ...meta, kind: 'leg', mass: 0.8 }, () => {
      const x = sx * (W / 2 - L / 2);
      k.box(ven, x, SH / 2, -D / 2 + L / 2, L, SH, L, { r: 0.004, seg: 1, grain: 1 });
      k.box(ven, 0, 0, 0, L, BH - SH, L * 0.9, { r: 0.004, seg: 1, grain: 1, m: mat4(x, SH + (BH - SH) / 2, -D / 2 + L / 2 - 0.035, -0.1, 0, 0) });
      k.cbox(x, SH / 2, -D / 2 + L / 2, L / 2, SH / 2, L / 2);
      k.col({ s: 'box', h: [L / 2, (BH - SH) / 2, L / 2], p: [x, SH + (BH - SH) / 2, -D / 2 + L / 2 - 0.035] });
    });
  }
  k.piece('seat', { ...meta, kind: 'seat', mass: 1.5 }, () => {
    k.box(ven, 0, SH - 0.06, 0, W - L * 2, 0.06, D - L * 2, { r: 0.002, seg: 1, grain: 0 });
    k.box(ven, 0, SH + 0.009, 0.005, W, 0.018, D, { r: 0.005, seg: 1, grain: 0 });
    k.box(pad, 0, SH + 0.03, 0.01, W - 0.04, 0.035, D - 0.05, { r: 0.015, seg: 2, sub: 2, bulge: 0.008, bulgeFaces: ['+y'] });
    k.cbox(0, SH - 0.01, 0, W / 2, 0.03, D / 2);
  });
  k.piece('back', { ...meta, kind: 'back', mass: 0.8 }, () => {
    for (const y of [BH - 0.06, BH - 0.24]) k.box(ven, 0, 0, 0, W - L * 2 + 0.01, y === BH - 0.06 ? 0.08 : 0.04, 0.02, { r: 0.004, seg: 1, grain: 0, m: mat4(0, y, -D / 2 + L / 2 - 0.035 - (y - SH - (BH - SH) / 2) * 0.1, -0.1, 0, 0) });
    k.col({ s: 'box', h: [W / 2 - L, 0.1, 0.012], p: [0, BH - 0.12, -D / 2 - 0.02] });
  });
  return finish(k, {
    kind: 'chair', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2 + 0.03, h: BH, dynamic: true, mass: 5.5, pen: 0.85, cover: 'none',
    brk: { material: 'wood', hp: 40, fracture: 'pieces', knock: 2500 }, angDamp: 0.5,
  });
}

// ---- small tableware: each one a small dynamic prop --------------------------------------------
export function buildTableware(rng, o = {}) {
  const type = o.type || pick(rng, ['plate', 'bowl', 'mug', 'glass', 'wine', 'bottle', 'vase']);
  const k = new Kit(rng);
  let H, R, mass, brkMat = 'ceramic', hp = 2, surf = 'ceramic';
  if (type === 'plate') {
    const c = k.m('ceramic', o.color ?? pick(rng, [0xf4f2ec, 0xf4f2ec, 0xe9e4d8, 0x2f4f6f]));
    R = 0.13;
    H = 0.022;
    k.lathe(c, [[0.0, 0.002], [0.06, 0.0, true], [0.065, 0.008], [0.09, 0.009], [0.125, 0.019], [0.13, 0.022, true], [0.125, 0.022, true], [0.09, 0.013], [0.0, 0.012]], { segs: 28 });
    k.col({ s: 'cyl', hh: 0.011, r: R, p: [0, 0.011, 0] });
    mass = 0.5;
  } else if (type === 'bowl') {
    const c = k.m('ceramic', pick(rng, CERAMIC_COLS));
    R = 0.08;
    H = 0.06;
    k.lathe(c, [[0.0, 0.0], [0.035, 0.0, true], [0.04, 0.006], [0.07, 0.03], [0.08, 0.06, true], [0.074, 0.06, true], [0.064, 0.032], [0.03, 0.012], [0.0, 0.01]], { segs: 24 });
    k.col({ s: 'cyl', hh: 0.03, r: 0.075, p: [0, 0.03, 0] });
    mass = 0.3;
  } else if (type === 'mug') {
    const c = k.m('ceramic', pick(rng, CERAMIC_COLS));
    R = 0.045;
    H = 0.095;
    k.lathe(c, [[0.0, 0.0], [0.04, 0.0, true], [0.042, 0.01], [0.042, 0.095, true], [0.037, 0.095, true], [0.037, 0.01], [0.0, 0.008]], { segs: 20 });
    k.tube(c, [[0.04, 0.075, 0], [0.068, 0.07, 0], [0.07, 0.045, 0], [0.065, 0.025, 0], [0.04, 0.022, 0]], 0.006, { radial: 6, segs: 10 });
    k.col({ s: 'cyl', hh: 0.0475, r: 0.042, p: [0, 0.0475, 0] });
    mass = 0.3;
  } else if (type === 'glass' || type === 'wine') {
    const g = k.m('glass', 0xffffff, { key: 'ware', opacity: 0.12 });
    brkMat = 'glass';
    surf = 'glass';
    hp = 1;
    if (type === 'wine') {
      R = 0.04;
      H = 0.2;
      k.lathe(g, [[0.0, 0.0], [0.035, 0.0, true], [0.035, 0.004, true], [0.004, 0.008], [0.004, 0.1], [0.03, 0.12], [0.04, 0.16], [0.036, 0.2, true], [0.033, 0.2, true], [0.037, 0.16], [0.027, 0.122], [0.0, 0.11]], { segs: 20 });
    } else {
      R = 0.037;
      H = 0.11;
      k.lathe(g, [[0.0, 0.0], [0.033, 0.0, true], [0.037, 0.11, true], [0.034, 0.11, true], [0.03, 0.01], [0.0, 0.008]], { segs: 20 });
    }
    k.col({ s: 'cyl', hh: H / 2, r: R, p: [0, H / 2, 0] });
    mass = type === 'wine' ? 0.15 : 0.25;
  } else if (type === 'bottle') {
    const col = pick(rng, [0x2f5a2a, 0x5a3a14, 0xd8e0d8, 0x1a3a1a]);
    const g = k.m('glass', col, { key: 'bottle', opacity: 0.55 });
    const lab = k.m('paper', 0xffffff);
    brkMat = 'glass';
    surf = 'glass';
    hp = 3;
    R = 0.038;
    H = 0.3;
    k.lathe(g, [[0.0, 0.0], [0.036, 0.0, true], [0.038, 0.01], [0.038, 0.19], [0.03, 0.22], [0.014, 0.25], [0.013, 0.285], [0.016, 0.29, true], [0.016, 0.3, true], [0.0, 0.3]], { segs: 20 });
    k.lathe(lab, [[0.0386, 0.06, true], [0.0386, 0.15, true]], { segs: 20, tile: [8, 8] });
    k.col({ s: 'cyl', hh: 0.11, r: 0.038, p: [0, 0.11, 0] });
    k.col({ s: 'cyl', hh: 0.04, r: 0.016, p: [0, 0.26, 0] });
    mass = 1.1;
  } else {
    // vase
    const c = k.m('ceramic', pick(rng, CERAMIC_COLS));
    R = 0.09;
    H = rr(rng, 0.22, 0.34);
    k.lathe(c, [[0.0, 0.0], [0.06, 0.0, true], [0.085, H * 0.3], [0.09, H * 0.5], [0.06, H * 0.8], [0.04, H * 0.92], [0.048, H, true], [0.04, H, true], [0.034, H * 0.9], [0.0, H * 0.85]], { segs: 24 });
    k.col({ s: 'cyl', hh: H / 2, r: 0.075, p: [0, H / 2, 0] });
    mass = 1.2;
    hp = 4;
  }
  return finish(k, {
    kind: type, material: 'wood', surface: surf, hx: R, hz: R, h: H, radius: R, dynamic: true, mass, pen: 0.95,
    brk: { material: brkMat, hp, fracture: 'burst', spill: type === 'bottle' ? 'liquid' : null },
    linDamp: 0.2, angDamp: 0.6, friction: 0.5,
  });
}

// =============================================================================================
// KITCHEN
// =============================================================================================
// a run of base units n x 0.6 m. o.sinkAt: module index of the sink, o.gaps: module indices left
// empty (for a cooker / dishwasher slot). Fixed: kitchen units are screwed to the wall.
export function buildKitchenRun(rng, o = {}) {
  const k = new Kit(rng);
  const n = o.n || 3;
  const M = 0.6, W = n * M, D = 0.6, H = 0.91;
  const plinth = 0.1, topT = 0.038;
  const front = k.m(o.frontType || 'paint', o.front ?? pick(rng, PAINTS));
  const carc = k.m('paint', 0xe8e6e0, { key: 'carc' });
  const top = o.wood ? k.m('veneer', 0xb98d6a, { rough: 0.35 }) : k.m('granite', 0xffffff);
  const steel = k.m('brushed', 0xffffff);
  const chrome = k.m('chrome', 0xffffff);
  const plinthM = k.m('paint', 0x2a2a2a, { key: 'plinth' });
  const gaps = new Set(o.gaps || []);
  const sinkAt = o.sinkAt ?? -1;
  const x0 = -W / 2;
  // plinth, recessed
  k.box(plinthM, 0, plinth / 2, D / 2 - 0.06, W, plinth, 0.016, { r: 0 });
  // carcass (one long box, the doors cover it)
  k.box(carc, 0, plinth + (H - topT - plinth) / 2, -0.04, W, H - topT - plinth, D - 0.08, { r: 0 });
  // worktop (cut-out round the sink)
  const tY = H - topT / 2;
  if (sinkAt >= 0) {
    const sx = x0 + M * (sinkAt + 0.5);
    const sw = 0.46, sd = 0.4;
    k.box(top, (x0 + sx - sw / 2) / 2, tY, 0.01, sx - sw / 2 - x0, topT, D + 0.02, { r: 0.004, seg: 1, grain: 0 });
    k.box(top, (sx + sw / 2 + W / 2) / 2, tY, 0.01, W / 2 - sx - sw / 2, topT, D + 0.02, { r: 0.004, seg: 1, grain: 0 });
    // worktop z spans [-D/2, D/2 + 0.02], the hole [0.03 - sd/2, 0.03 + sd/2]
    const hz0 = 0.03 - sd / 2, hz1 = 0.03 + sd / 2, wz0 = -D / 2, wz1 = D / 2 + 0.02;
    k.box(top, sx, tY, (hz1 + wz1) / 2, sw, topT, wz1 - hz1, { r: 0.004, seg: 1 });
    k.box(top, sx, tY, (wz0 + hz0) / 2, sw, topT, hz0 - wz0, { r: 0.004, seg: 1 });
    // bowl (open box, seen from inside) + rim + tap
    const bowl = new GB();
    rbox(bowl, 0, -0.1, 0, sw - 0.01, 0.2, sd - 0.01, { r: 0.03, seg: 2, skip: ['+y'], tile: steel.tile });
    for (let i = 0; i < bowl.N.length; i++) bowl.N[i] = -bowl.N[i];
    for (let i = 0; i < bowl.I.length; i += 3) {
      const t = bowl.I[i];
      bowl.I[i] = bowl.I[i + 1];
      bowl.I[i + 1] = t;
    }
    steel.gb.add(bowl, mat4(sx, H, 0.03));
    disc(steel.gb, sx, H - 0.199, 0.03, 0.025, { segs: 12, dir: 1, col: [0.3, 0.3, 0.3] });
    const tx = sx, tz = -D / 2 + 0.08;
    k.cyl(chrome, tx, H, tz, 0.022, 0.05, { segs: 12 });
    k.tube(chrome, [[tx, H + 0.04, tz], [tx, H + 0.3, tz], [tx, H + 0.34, tz + 0.05], [tx, H + 0.3, tz + 0.18], [tx, H + 0.25, tz + 0.2]], 0.013, { radial: 10, segs: 24, tension: 0.5 });
    k.box(chrome, tx + 0.04, H + 0.05, tz, 0.05, 0.012, 0.012, { r: 0.004, seg: 1 });
  } else {
    k.box(top, 0, tY, 0.01, W, topT, D + 0.02, { r: 0.004, seg: 1, grain: 0 });
  }
  // doors / drawers per module
  const fy0 = plinth + 0.003, fy1 = H - topT - 0.003;
  for (let i = 0; i < n; i++) {
    if (gaps.has(i)) continue;
    const cx = x0 + M * (i + 0.5);
    const style = i === sinkAt ? 'pair' : o.drawersAt === i || (o.drawersAt === undefined && i === (sinkAt === 0 ? 1 : 0) && n > 2) ? 'drawers' : 'door';
    if (style === 'drawers') {
      const hs = [0.16, 0.27, 0.27];
      let y = fy1;
      hs.forEach((h, j) => {
        const hh = (fy1 - fy0) * (h / 0.7);
        const cy = y - hh / 2;
        k.piece('drawer', { kind: 'drawer', hp: 22, detach: 'chunk', mat: 'wood', mass: 2.5 }, () => {
          shakerFront(k, front, cx, cy, D / 2 - 0.045, M - 0.004, hh - 0.004, 0.019, 0.05);
          barHandle(k, chrome, cx, cy + hh / 2 - 0.05, D / 2 - 0.026, 0.2);
        });
        y -= hh;
      });
    } else if (style === 'pair') {
      for (const s of [-1, 1]) {
        k.piece('door', { kind: 'door', hp: 24, detach: 'chunk', mat: 'wood', mass: 2 }, () => {
          shakerFront(k, front, cx + s * M / 4, (fy0 + fy1) / 2, D / 2 - 0.045, M / 2 - 0.004, fy1 - fy0, 0.019, 0.05);
          barHandle(k, chrome, cx + s * 0.03, fy1 - 0.12, D / 2 - 0.026, 0.12, true);
        });
      }
    } else {
      k.piece('door', { kind: 'door', hp: 26, detach: 'chunk', mat: 'wood', mass: 3 }, () => {
        shakerFront(k, front, cx, (fy0 + fy1) / 2, D / 2 - 0.045, M - 0.004, fy1 - fy0, 0.019, 0.06);
        barHandle(k, chrome, cx + (i % 2 ? -1 : 1) * (M / 2 - 0.05), fy1 - 0.12, D / 2 - 0.026, 0.12, true);
      });
    }
  }
  k.cbox(0, (H - topT) / 2, -0.02, W / 2, (H - topT) / 2, D / 2 - 0.02);
  k.cbox(0, tY, 0.01, W / 2, topT / 2, D / 2 + 0.01);
  return finish(k, {
    kind: 'kitchenRun', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2 + 0.02, h: H, dynamic: false, mass: 60 * n, pen: 0.5, cover: 'low', top: H, surf: [W / 2 - 0.05, D / 2 - 0.08],
    brk: { material: 'wood', hp: 1e9 },
  });
}

// wall units: back on z = -D/2 (furnish puts it against the wall), bottom at y = 0 (placed at 1.45)
export function buildWallUnits(rng, o = {}) {
  const k = new Kit(rng);
  const n = o.n || 2;
  const M = 0.6, W = n * M, D = 0.33, H = 0.72;
  const front = k.m(o.frontType || 'paint', o.front ?? pick(rng, PAINTS));
  const carc = k.m('paint', 0xe8e6e0, { key: 'carc' });
  const chrome = k.m('chrome', 0xffffff);
  const cer = k.m('ceramic', 0xf4f2ec);
  carcass(k, carc, W, H, D - 0.02, 0, 0.018);
  for (let i = 1; i < n; i++) k.box(carc, -W / 2 + i * M, H / 2, 0, 0.018, H - 0.036, D - 0.03, { r: 0 });
  // shelves with stacks of plates and bowls (seen when a door is shot off)
  for (let i = 0; i < n; i++) {
    const cx = -W / 2 + M * (i + 0.5);
    k.box(carc, cx, H * 0.5, 0, M - 0.04, 0.016, D - 0.05, { r: 0 });
    for (let s = 0; s < 2; s++) {
      const y = s === 0 ? 0.018 : H * 0.5 + 0.008;
      const sx = cx - 0.12;
      for (let p = 0; p < 6; p++) k.lathe(cer, [[0.0, 0.0], [0.11, 0.0, true], [0.115, 0.014, true], [0.0, 0.014]], { segs: 18, cx: sx, cy: y + p * 0.016, cz: 0.0 });
      for (let p = 0; p < 3; p++) k.lathe(cer, [[0.03, 0.0], [0.07, 0.05, true], [0.0, 0.052]], { segs: 16, cx: cx + 0.14, cy: y + p * 0.045, cz: 0 });
    }
  }
  for (let i = 0; i < n; i++) {
    const cx = -W / 2 + M * (i + 0.5);
    k.piece('door', { kind: 'door', hp: 22, detach: 'chunk', mat: 'wood', mass: 2 }, () => {
      shakerFront(k, front, cx, H / 2, D / 2 - 0.01, M - 0.004, H - 0.004, 0.019, 0.055);
      barHandle(k, chrome, cx + (i % 2 ? -1 : 1) * (M / 2 - 0.05), 0.1, D / 2 + 0.008, 0.12, true);
    });
  }
  k.cbox(0, H / 2, 0, W / 2, H / 2, D / 2);
  return finish(k, {
    kind: 'wallUnits', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2, h: H, dynamic: false, mass: 25 * n, pen: 0.6, wall: true,
    brk: { material: 'wood', hp: 1e9, spill: 'crockery' },
  });
}

export function buildCooker(rng, o = {}) {
  const k = new Kit(rng);
  const W = 0.6, D = 0.6, H = 0.9;
  const steel = rng() < 0.5;
  const body = steel ? k.m('brushed', 0xffffff) : k.m('enamel', pick(rng, [0xf2f2ee, 0x1c1c1c, 0x2c3a4a]));
  const black = k.m('enamel', 0x111111, { key: 'hob' });
  const glass = k.m('glass', 0x202020, { key: 'oven', opacity: 0.6 });
  const chrome = k.m('chrome', 0xffffff);
  k.box(body, 0, H / 2 - 0.02, -0.01, W - 0.004, H - 0.04, D - 0.03, { r: 0.004, seg: 1 });
  k.box(black, 0, 0.02, 0.0, W - 0.03, 0.04, D - 0.06, { r: 0 });
  // hob: black glass top with rings
  k.box(black, 0, H - 0.003, 0, W, 0.006, D, { r: 0.002, seg: 1 });
  const ring = k.m('enamel', 0x2a2a2a, { key: 'ring' });
  for (const [x, z, r] of [[-0.14, -0.12, 0.09], [0.14, -0.12, 0.07], [-0.14, 0.12, 0.07], [0.14, 0.12, 0.09]]) {
    k.lathe(ring, [[r, H], [r - 0.006, H + 0.001], [0, H + 0.001]], { segs: 24, cx: x, cz: z });
  }
  // control panel + knobs
  k.box(body, 0, H - 0.07, D / 2 - 0.02, W - 0.004, 0.1, 0.02, { r: 0.004, seg: 1 });
  for (let i = 0; i < 5; i++) knob(k, chrome, -0.22 + i * 0.11, H - 0.07, D / 2 - 0.01);
  // oven door with window
  k.box(body, 0, 0.47, D / 2 - 0.015, W - 0.01, 0.12, 0.03, { r: 0.004, seg: 1 });
  k.box(body, 0, 0.12, D / 2 - 0.015, W - 0.01, 0.12, 0.03, { r: 0.004, seg: 1 });
  for (const s of [-1, 1]) k.box(body, s * (W / 2 - 0.05), 0.295, D / 2 - 0.015, 0.09, 0.23, 0.03, { r: 0.004, seg: 1 });
  k.piece('ovenGlass', { kind: 'glass', hp: 8, detach: 'shatter', mat: 'glass' }, () => {
    k.box(glass, 0, 0.295, D / 2 - 0.008, W - 0.19, 0.23, 0.006, { r: 0 });
  });
  k.box(k.m('enamel', 0x070707, { key: 'cavity' }), 0, 0.3, D / 2 - 0.04, W - 0.16, 0.26, 0.02, { r: 0 });
  barHandle(k, chrome, 0, 0.5, D / 2, 0.45);
  k.cbox(0, H / 2, 0, W / 2, H / 2, D / 2);
  return finish(k, {
    kind: 'cooker', material: 'metal', surface: 'metal', hx: W / 2, hz: D / 2, h: H, dynamic: false, mass: 55, pen: 0.25, cover: 'low', stops: false, top: H, marks: 'sheet',
    brk: { material: 'metal', hp: 1e9 },
  });
}

export function buildFridge(rng, o = {}) {
  const k = new Kit(rng);
  const W = 0.6, D = 0.66, H = o.h || 1.85;
  const steel = rng() < 0.5;
  const body = steel ? k.m('brushed', 0xffffff) : k.m('enamel', pick(rng, [0xf2f2ee, 0xf2f2ee, 0x1c1c1c]));
  const gasket = k.m('rubber', 0x151515);
  const chrome = steel ? k.m('brushed', 0xdddddd, { key: 'h' }) : k.m('plastic', 0xc8c8c8);
  const foot = 0.03;
  k.box(gasket, 0, foot / 2, 0, W - 0.06, foot, D - 0.1, { r: 0 });
  k.box(body, 0, foot + (H - foot) / 2, -0.03, W, H - foot, D - 0.06, { r: 0.01, seg: 2 });
  const split = foot + (H - foot) * 0.38;
  // doors
  k.box(body, 0, foot + (split - foot) / 2, D / 2 - 0.03, W, split - foot - 0.006, 0.055, { r: 0.012, seg: 2, sub: 2 });
  k.box(body, 0, split + (H - split) / 2, D / 2 - 0.03, W, H - split - 0.006, 0.055, { r: 0.012, seg: 2, sub: 2 });
  k.box(gasket, 0, split, D / 2 - 0.035, W - 0.01, 0.006, 0.05, { r: 0 });
  barHandle(k, chrome, W / 2 - 0.05, split + 0.35, D / 2 - 0.005, 0.32, true);
  barHandle(k, chrome, W / 2 - 0.05, split - 0.2, D / 2 - 0.005, 0.22, true);
  k.cbox(0, H / 2, 0, W / 2, H / 2, D / 2);
  return finish(k, {
    kind: 'fridge', material: 'metal', surface: 'metal', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: 72, pen: 0, cover: 'high', stops: true, marks: 'sheet',
    brk: { material: 'metal', hp: 1e9 }, angDamp: 0.9,
  });
}

export function buildIsland(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || 1.8, D = o.d || 0.9, H = 0.92;
  const front = k.m('paint', o.front ?? pick(rng, PAINTS));
  const top = k.m('granite', 0xffffff);
  const chrome = k.m('chrome', 0xffffff);
  const plinthM = k.m('paint', 0x2a2a2a, { key: 'plinth' });
  const topT = 0.04, over = 0.25;
  const bodyD = D - over;
  k.box(plinthM, 0, 0.05, 0, W - 0.1, 0.1, bodyD - 0.1, { r: 0 });
  k.box(front, 0, 0.1 + (H - topT - 0.1) / 2, over / 2, W - 0.02, H - topT - 0.1, bodyD - 0.04, { r: 0.002, seg: 1 });
  k.box(top, 0, H - topT / 2, 0, W, topT, D, { r: 0.006, seg: 2 });
  // doors on the working side (+z), the worktop overhangs the seating side (-z)
  const n = Math.round((W - 0.02) / 0.6);
  const M = (W - 0.02) / n;
  for (let i = 0; i < n; i++) {
    const cx = -W / 2 + 0.01 + M * (i + 0.5);
    k.piece('door', { kind: 'door', hp: 26, detach: 'chunk', mat: 'wood', mass: 3 }, () => {
      shakerFront(k, front, cx, 0.1 + (H - topT - 0.1) / 2, over / 2 + bodyD / 2 - 0.02, M - 0.004, H - topT - 0.1 - 0.006, 0.019, 0.06);
      barHandle(k, chrome, cx, H - topT - 0.1, over / 2 + bodyD / 2 - 0.001, 0.14);
    });
  }
  k.cbox(0, (H - topT) / 2, over / 2, W / 2 - 0.01, (H - topT) / 2, bodyD / 2);
  k.cbox(0, H - topT / 2, 0, W / 2, topT / 2, D / 2);
  return finish(k, {
    kind: 'island', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2, h: H, dynamic: false, mass: 180, pen: 0.4, cover: 'low', top: H, surf: [W / 2 - 0.1, D / 2 - 0.1],
    brk: { material: 'wood', hp: 1e9 },
  });
}

export function buildStool(rng, o = {}) {
  const k = new Kit(rng);
  const H = 0.66;
  const metal = k.m('blackmetal', 0x1c1c1c);
  const seat = k.m(rng() < 0.5 ? 'leather' : 'veneer', pick(rng, [0x5a3a24, 0x2a2a2a, 0xb98d6a]));
  k.cyl(seat, 0, H - 0.04, 0, 0.17, 0.04, { segs: 20 });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    k.tube(metal, [[Math.cos(a) * 0.12, H - 0.04, Math.sin(a) * 0.12], [Math.cos(a) * 0.19, 0.0, Math.sin(a) * 0.19]], 0.011, { radial: 6, segs: 2 });
  }
  k.tube(metal, Array.from({ length: 13 }, (_, i) => [Math.cos((i / 12) * TAU) * 0.165, 0.24, Math.sin((i / 12) * TAU) * 0.165]), 0.007, { radial: 6, segs: 24, caps: false });
  k.col({ s: 'cyl', hh: 0.02, r: 0.17, p: [0, H - 0.02, 0] });
  k.col({ s: 'hull', pts: [-0.19, 0, -0.19, 0.19, 0, -0.19, 0.19, 0, 0.19, -0.19, 0, 0.19, -0.12, H - 0.05, -0.12, 0.12, H - 0.05, -0.12, 0.12, H - 0.05, 0.12, -0.12, H - 0.05, 0.12] });
  return finish(k, {
    kind: 'stool', material: 'metal', surface: 'metal', hx: 0.19, hz: 0.19, h: H, radius: 0.19, dynamic: true, mass: 6, pen: 0.95,
    brk: { material: 'metal', hp: 1e9 },
  });
}

export function buildMicrowave(rng, o = {}) {
  const k = new Kit(rng);
  const W = 0.5, D = 0.38, H = 0.29;
  const body = k.m(rng() < 0.5 ? 'brushed' : 'enamel', pick(rng, [0xf0f0f0, 0x1a1a1a]));
  const black = k.m('plastic', 0x111111);
  const glass = k.m('glass', 0x101010, { key: 'mw', opacity: 0.7 });
  k.box(body, 0, H / 2 + 0.01, 0, W, H, D, { r: 0.008, seg: 2 });
  k.box(black, -0.06, H / 2 + 0.01, D / 2 + 0.005, W - 0.13, H - 0.03, 0.012, { r: 0.004, seg: 1 });
  k.piece('glass', { kind: 'glass', hp: 3, detach: 'shatter', mat: 'glass' }, () => {
    k.box(glass, -0.07, H / 2 + 0.01, D / 2 + 0.012, W - 0.2, H - 0.09, 0.003, { r: 0 });
  });
  k.box(black, W / 2 - 0.055, H / 2 + 0.01, D / 2 + 0.004, 0.09, H - 0.03, 0.01, { r: 0.003, seg: 1 });
  for (let i = 0; i < 2; i++) knob(k, k.m('chrome', 0xffffff), W / 2 - 0.055, 0.18 - i * 0.08, D / 2 + 0.008);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.cyl(black, sx * (W / 2 - 0.05), 0, sz * (D / 2 - 0.05), 0.015, 0.01, { segs: 8 });
  k.cbox(0, H / 2 + 0.01, 0, W / 2, H / 2 + 0.01, D / 2);
  return finish(k, {
    kind: 'microwave', material: 'metal', surface: 'metal', hx: W / 2, hz: D / 2, h: H + 0.01, dynamic: true, mass: 12, pen: 0.4, marks: 'sheet',
    brk: { material: 'metal', hp: 60, electric: {}, fracture: 'burst' },
  });
}

export function buildKettle(rng, o = {}) {
  const k = new Kit(rng);
  const steel = rng() < 0.5;
  const body = steel ? k.m('brushed', 0xffffff) : k.m('plastic', pick(rng, [0xf0f0f0, 0x202020, 0xb03020]));
  const black = k.m('plastic', 0x111111);
  k.cyl(black, 0, 0, 0, 0.09, 0.02, { segs: 18 });
  k.lathe(body, [[0.0, 0.02], [0.085, 0.02, true], [0.09, 0.05], [0.085, 0.16], [0.07, 0.22], [0.0, 0.225]], { segs: 20 });
  k.tube(black, [[-0.07, 0.2, 0], [-0.13, 0.19, 0], [-0.135, 0.1, 0], [-0.08, 0.05, 0]], 0.012, { radial: 6, segs: 10 });
  k.tube(body, [[0.07, 0.15, 0], [0.11, 0.18, 0], [0.12, 0.2, 0]], 0.014, { radial: 8, segs: 6 });
  k.col({ s: 'cyl', hh: 0.11, r: 0.09, p: [0, 0.11, 0] });
  return finish(k, { kind: 'kettle', material: steel ? 'metal' : 'wood', surface: steel ? 'metal' : 'plastic', hx: 0.13, hz: 0.09, h: 0.225, radius: 0.09, dynamic: true, mass: 1.3, pen: 0.9, brk: { material: 'plastic', hp: 10, fracture: 'burst', spill: 'liquid' } });
}

export function buildToaster(rng) {
  const k = new Kit(rng);
  const body = k.m('brushed', 0xffffff);
  const black = k.m('plastic', 0x111111);
  k.box(body, 0, 0.1, 0, 0.28, 0.19, 0.17, { r: 0.03, seg: 3 });
  for (const s of [-1, 1]) k.box(black, s * 0.035, 0.195, 0, 0.2, 0.004, 0.03, { r: 0 });
  k.box(black, 0.15, 0.12, 0, 0.02, 0.03, 0.03, { r: 0.004, seg: 1 });
  k.cbox(0, 0.1, 0, 0.14, 0.1, 0.085);
  return finish(k, { kind: 'toaster', material: 'metal', surface: 'metal', hx: 0.15, hz: 0.085, h: 0.2, dynamic: true, mass: 1.8, pen: 0.85, marks: 'sheet', brk: { material: 'metal', hp: 30, fracture: 'burst' } });
}

// rail of hanging pans (wall): back at z = 0, rail at y = 0.5 above the origin
export function buildPanRail(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || 0.9;
  const steel = k.m('brushed', 0xffffff);
  const iron = k.m('blackmetal', 0x1a1a1a);
  const copper = k.m('brass', 0xb87333);
  const ry = 0.5;
  k.tube(steel, [[-W / 2, ry, 0.06], [W / 2, ry, 0.06]], 0.008, { radial: 8 });
  for (const s of [-1, 1]) k.cyl(steel, 0, 0, 0, 0.006, 0.06, { segs: 6, m: mat4(s * (W / 2 - 0.03), ry, 0, Math.PI / 2, 0, 0) });
  const n = Math.max(2, Math.floor(W / 0.24));
  for (let i = 0; i < n; i++) {
    const x = -W / 2 + 0.12 + i * ((W - 0.24) / Math.max(1, n - 1));
    const R = rr(rng, 0.08, 0.13);
    const mat = pick(rng, [steel, iron, copper]);
    k.piece('pan', { kind: 'pan', hp: 8, detach: 'chunk', mat: 'metal', mass: 1.2, absorb: true }, () => {
      // pan hanging by its handle: the handle points up, the bowl hangs below, facing out (+z)
      k.lathe(mat, [[0.0, 0.0], [R * 0.85, 0.0, true], [R, 0.05, true], [R - 0.004, 0.05, true], [R * 0.85 - 0.004, 0.005], [0.0, 0.005]], { segs: 22, m: mat4(x, ry - 0.2 - R, 0.08, Math.PI / 2, 0, 0) });
      k.box(iron, x, ry - 0.11, 0.08, 0.022, 0.2, 0.01, { r: 0.004, seg: 1 });
      k.tube(steel, [[x, ry - 0.02, 0.08], [x, ry + 0.012, 0.065], [x, ry + 0.01, 0.052]], 0.003, { radial: 5, segs: 6 });
    });
  }
  k.cbox(0, ry - 0.2, 0.08, W / 2, 0.2, 0.05);
  return finish(k, { kind: 'panRail', material: 'metal', surface: 'metal', hx: W / 2, hz: 0.06, h: ry + 0.02, dynamic: false, mass: 6, pen: 0.8, wall: true, brk: { material: 'metal', hp: 1e9 } });
}

export function buildBin(rng, o = {}) {
  const k = new Kit(rng);
  const wheelie = o.type === 'wheelie';
  if (wheelie) {
    const col = pick(rng, [0x2a4a2a, 0x2a2a2a, 0x3a4a6a, 0x6a4a2a]);
    const pl = k.m('plastic', col, { rough: 0.6 });
    const blk = k.m('rubber', 0x111111);
    const W = 0.58, D = 0.74, H = 1.07;
    const t = new GB();
    rbox(t, 0, H / 2 - 0.02, 0, W, H - 0.07, D, { r: 0.03, seg: 2, tile: pl.tile });
    for (let i = 0; i < t.count; i++) {
      const y = t.P[i * 3 + 1];
      const f = 0.86 + 0.14 * (y / H);
      t.P[i * 3] *= f;
      t.P[i * 3 + 2] *= f;
    }
    pl.gb.add(t);
    k.box(pl, 0, H - 0.02, 0.02, W + 0.02, 0.04, D + 0.06, { r: 0.012, seg: 2 });
    for (const s of [-1, 1]) k.cyl(blk, 0, 0, 0, 0.1, 0.05, { segs: 16, m: mat4(s * (W / 2 - 0.03), 0.1, -D / 2 + 0.06, 0, 0, Math.PI / 2) });
    k.cbox(0, H / 2, 0, W / 2, H / 2, D / 2);
    return finish(k, { kind: 'wheelieBin', material: 'wood', surface: 'plastic', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: 14, pen: 0.8, cover: 'low', brk: { material: 'plastic', hp: 120, fracture: 'split', spill: 'paper' } });
  }
  const steel = k.m('brushed', 0xffffff);
  const blk = k.m('plastic', 0x151515);
  k.lathe(steel, [[0.0, 0.02], [0.13, 0.02, true], [0.14, 0.6, true], [0.0, 0.6]], { segs: 20 });
  k.lathe(blk, [[0.0, 0.0], [0.13, 0.0, true], [0.13, 0.02, true]], { segs: 20 });
  k.lathe(steel, [[0.142, 0.6], [0.142, 0.615, true], [0.1, 0.64], [0.0, 0.645]], { segs: 20 });
  k.col({ s: 'cyl', hh: 0.32, r: 0.14, p: [0, 0.32, 0] });
  return finish(k, { kind: 'bin', material: 'metal', surface: 'metal', hx: 0.14, hz: 0.14, h: 0.645, radius: 0.14, dynamic: true, mass: 3.5, pen: 0.9, marks: 'sheet', brk: { material: 'metal', hp: 1e9 } });
}

// =============================================================================================
// BEDROOM
// =============================================================================================
export function buildBed(rng, o = {}) {
  const k = new Kit(rng);
  const single = !!o.single;
  const W = single ? 0.95 : pick(rng, [1.4, 1.55, 1.6]), L = single ? 2.0 : 2.1;
  const frame = k.m('fabric', pick(rng, FABRICS), { key: 'bed' });
  const ven = k.m('veneer', pick(rng, VENEERS));
  const mat = k.m('cotton', 0xf0ece4, { key: 'mattress' });
  const duvet = k.m('cotton', pick(rng, [0xe8e4dc, 0xb8c4cc, 0x8a9aa8, 0xd8c8b0, 0x6a7a6a, 0xa89090]));
  const pillow = k.m('cotton', 0xf4f2ee, { key: 'pillow' });
  const baseH = 0.32, mT = 0.24, HB = single ? 0.95 : 1.15;
  const z0 = -L / 2;
  const v0 = frame.gb.count;
  // divan base on small feet, padded headboard
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.box(ven, sx * (W / 2 - 0.06), 0.03, sz * (L / 2 - 0.06), 0.05, 0.06, 0.05, { r: 0.006, seg: 1 });
  k.box(frame, 0, 0.06 + (baseH - 0.06) / 2, 0.04, W, baseH - 0.06, L - 0.08, { r: 0.02, seg: 2 });
  k.box(frame, 0, HB / 2 + 0.03, z0 + 0.05, W + 0.1, HB - 0.06, 0.1, { r: 0.04, seg: 3, sub: 3, bulge: 0.015, bulgeFaces: ['+z'] });
  k.shade(frame, ao(0.0, 0.55, 0.25), v0);
  // mattress
  k.box(mat, 0, baseH + mT / 2, 0.04, W - 0.03, mT, L - 0.1, { r: 0.05, seg: 3, sub: 3, bulge: 0.012, bulgeFaces: ['+y'] });
  // duvet draped over the lower two thirds, hanging down the sides
  const dz0 = z0 + 0.62, dz1 = L / 2 + 0.02;
  const dT = 0.06, hang = 0.22;
  k.box(duvet, 0, baseH + mT + dT / 2 - 0.01, (dz0 + dz1) / 2, W + 0.08, dT, dz1 - dz0, { r: 0.03, seg: 2, sub: 6, bulge: 0.02, bulgeFaces: ['+y'] });
  for (const s of [-1, 1]) k.box(duvet, s * (W / 2 + 0.03), baseH + mT - hang / 2 + 0.02, (dz0 + dz1) / 2, 0.025, hang, dz1 - dz0, { r: 0.012, seg: 1, sub: 4, bulge: 0.01, bulgeFaces: [s > 0 ? '+x' : '-x'] });
  k.box(duvet, 0, baseH + mT - hang / 2 + 0.02, dz1 - 0.005, W + 0.08, hang, 0.025, { r: 0.012, seg: 1, sub: 4 });
  // folded edge of the duvet
  k.box(duvet, 0, baseH + mT + dT + 0.01, dz0 + 0.12, W + 0.06, 0.05, 0.24, { r: 0.025, seg: 2, sub: 3, bulge: 0.01 });
  // pillows
  const np = single ? 1 : 2;
  for (let i = 0; i < np; i++) {
    const px = np === 1 ? 0 : (i - 0.5) * (W / 2);
    k.box(pillow, 0, 0, 0, np === 1 ? W - 0.25 : W / 2 - 0.08, 0.12, 0.42, { r: 0.05, seg: 3, sub: 4, bulge: 0.035, m: mat4(px, baseH + mT + 0.07, z0 + 0.38, 0.12, rr(rng, -0.05, 0.05), 0) });
  }
  k.cbox(0, (baseH + mT + 0.03) / 2, 0.04, W / 2, (baseH + mT + 0.03) / 2, L / 2 - 0.04);
  k.cbox(0, HB / 2 + 0.03, z0 + 0.05, W / 2 + 0.05, HB / 2 - 0.03, 0.05);
  return finish(k, {
    kind: single ? 'bedSingle' : 'bed', material: 'sand', surface: 'fabric', hx: W / 2 + 0.05, hz: L / 2, h: HB + 0.03, dynamic: true, mass: single ? 40 : 65, pen: 0.8, cover: 'low', top: baseH + mT,
    brk: { material: 'fabric', hp: 1e9, spill: 'feathers' }, angDamp: 0.9,
  });
}

export function buildBedside(rng, o = {}) {
  const k = new Kit(rng);
  const W = 0.45, D = 0.4, H = 0.55;
  const ven = k.m('veneer', o.color ?? pick(rng, VENEERS));
  const brass = k.m('brass', 0xc8a060);
  const legH = 0.1;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.box(ven, sx * (W / 2 - 0.03), legH / 2, sz * (D / 2 - 0.03), 0.035, legH, 0.035, { r: 0.004, seg: 1, grain: 1 });
  carcass(k, ven, W, H - legH, D, legH);
  k.box(ven, 0, legH + 0.2, 0, W - 0.036, 0.016, D - 0.02, { r: 0 });
  k.piece('drawer', { kind: 'drawer', hp: 20, detach: 'chunk', mat: 'wood', mass: 1.5 }, () => {
    slabFront(k, ven, 0, H - 0.095, D / 2, W - 0.008, 0.15);
    knob(k, brass, 0, H - 0.095, D / 2 + 0.019);
  });
  k.cbox(0, legH + (H - legH) / 2, 0, W / 2, (H - legH) / 2, D / 2);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.cbox(sx * (W / 2 - 0.03), legH / 2, sz * (D / 2 - 0.03), 0.0175, legH / 2, 0.0175);
  return finish(k, { kind: 'bedside', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: 9, pen: 0.75, top: H, surf: [W / 2 - 0.08, D / 2 - 0.08], brk: { material: 'wood', hp: 60, fracture: 'split' } });
}

export function buildWardrobe(rng, o = {}) {
  const k = new Kit(rng);
  const nd = o.doors || pick(rng, [2, 2, 3]);
  const W = nd * 0.5, D = 0.6, H = o.h || pick(rng, [1.95, 2.05]);
  const ven = k.m('veneer', o.color ?? pick(rng, VENEERS));
  const front = rng() < 0.5 ? ven : k.m('paint', pick(rng, PAINTS));
  const metal = k.m(pick(rng, ['brass', 'chrome', 'blackmetal']), 0xc8a060);
  const plinth = 0.08;
  const v0 = ven.gb.count;
  carcass(k, ven, W, H - plinth, D - 0.02, plinth);
  k.box(ven, 0, plinth / 2, -0.03, W - 0.04, plinth, D - 0.08, { r: 0 });
  // hanging rail and clothes (seen when a door goes)
  const rail = H - 0.28;
  k.tube(metal, [[-W / 2 + 0.02, rail, 0], [W / 2 - 0.02, rail, 0]], 0.012, { radial: 8 });
  const nCl = Math.floor(W / 0.07);
  for (let i = 0; i < nCl; i++) {
    const cl = k.m('fabric', pick(rng, FABRICS), { key: 'cl' + (i % 4) });
    const x = -W / 2 + 0.05 + i * ((W - 0.1) / nCl) + rr(rng, -0.01, 0.01);
    const len = rr(rng, 0.6, 1.1);
    k.box(cl, 0, 0, 0, 0.035, len, rr(rng, 0.38, 0.48), { r: 0.015, seg: 2, sub: 2, bulge: 0.008, m: mat4(x, rail - 0.04 - len / 2, rr(rng, -0.02, 0.02), 0, rr(rng, -0.15, 0.15), 0) });
  }
  // doors
  const dw = (W - 0.004) / nd;
  for (let i = 0; i < nd; i++) {
    const cx = -W / 2 + 0.002 + dw * (i + 0.5);
    k.piece('door', { kind: 'door', hp: 45, detach: 'chunk', mat: 'wood', mass: 9, absorb: true }, () => {
      shakerFront(k, front, cx, plinth + (H - plinth) / 2, D / 2 - 0.02, dw - 0.004, H - plinth - 0.01, 0.02, 0.08);
      const hx = i % 2 === 0 ? cx + dw / 2 - 0.05 : cx - dw / 2 + 0.05;
      barHandle(k, metal, hx, plinth + (H - plinth) * 0.55, D / 2, 0.22, true);
      k.cbox(cx, plinth + (H - plinth) / 2, D / 2 - 0.01, dw / 2, (H - plinth) / 2, 0.01);
    });
  }
  k.shade(ven, ao(0, 0.7, 0.12), v0);
  for (const s of [-1, 1]) k.cbox(s * (W / 2 - 0.01), H / 2, -0.01, 0.01, H / 2, D / 2 - 0.01);
  k.cbox(0, H - 0.01, -0.01, W / 2, 0.01, D / 2 - 0.01);
  k.cbox(0, H / 2, -D / 2 + 0.005, W / 2, H / 2, 0.005);
  k.cbox(0, plinth / 2, -0.01, W / 2, plinth / 2, D / 2 - 0.01);
  return finish(k, {
    kind: 'wardrobe', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2, h: H, dynamic: false, mass: 70, pen: 0.75, cover: 'high',
    brk: { material: 'wood', hp: 1e9 },
  });
}

export function buildDrawers(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || rr(rng, 0.8, 1.0), D = 0.48, H = o.h || rr(rng, 0.82, 1.05);
  const ven = k.m('veneer', o.color ?? pick(rng, VENEERS));
  const front = rng() < 0.6 ? ven : k.m('paint', pick(rng, PAINTS));
  const metal = k.m(pick(rng, ['brass', 'chrome']), 0xc8a060);
  const legH = 0.07;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.box(ven, sx * (W / 2 - 0.04), legH / 2, sz * (D / 2 - 0.04), 0.04, legH, 0.04, { r: 0.005, seg: 1, grain: 1 });
  carcass(k, ven, W, H - legH, D, legH);
  const nd = H > 0.95 ? 5 : 4;
  const dh = (H - legH - 0.04) / nd;
  for (let i = 0; i < nd; i++) {
    const cy = legH + 0.02 + dh * (i + 0.5);
    k.piece('drawer', { kind: 'drawer', hp: 25, detach: 'chunk', mat: 'wood', mass: 3, absorb: true }, () => {
      shakerFront(k, front, 0, cy, D / 2, W - 0.04, dh - 0.008, 0.02, 0.045);
      for (const s of [-1, 1]) knob(k, metal, s * W * 0.25, cy, D / 2 + 0.02);
    });
  }
  k.cbox(0, legH + (H - legH) / 2, 0, W / 2, (H - legH) / 2, D / 2);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.cbox(sx * (W / 2 - 0.04), legH / 2, sz * (D / 2 - 0.04), 0.02, legH / 2, 0.02);
  return finish(k, {
    kind: 'drawers', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: 42, pen: 0.55, cover: 'low', top: H, surf: [W / 2 - 0.08, D / 2 - 0.08],
    brk: { material: 'wood', hp: 220, fracture: 'split' }, angDamp: 0.8,
  });
}

// =============================================================================================
// OFFICE
// =============================================================================================
export function buildDesk(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || rr(rng, 1.3, 1.6), D = 0.7, H = 0.75;
  const ven = k.m('veneer', o.color ?? pick(rng, VENEERS));
  const front = rng() < 0.5 ? ven : k.m('paint', pick(rng, PAINTS));
  const metal = k.m('chrome', 0xffffff);
  const topT = 0.03;
  k.box(ven, 0, H - topT / 2, 0, W, topT, D, { r: 0.004, seg: 1, grain: 0 });
  // pedestal on the left, a panel leg on the right, modesty panel at the back
  const pw = 0.42;
  const px = -W / 2 + pw / 2;
  k.box(ven, px, (H - topT) / 2, 0, pw, H - topT, D - 0.02, { r: 0.002, seg: 1 });
  k.box(ven, W / 2 - 0.012, (H - topT) / 2, 0, 0.024, H - topT, D - 0.02, { r: 0.002, seg: 1, grain: 1 });
  k.box(ven, (px + pw / 2 + W / 2 - 0.024) / 2, H - topT - 0.2, -D / 2 + 0.06, W / 2 - 0.024 - px - pw / 2, 0.36, 0.018, { r: 0.002, seg: 1, grain: 0 });
  const dh = (H - topT - 0.02) / 3;
  for (let i = 0; i < 3; i++) {
    const cy = 0.01 + dh * (i + 0.5);
    k.piece('drawer', { kind: 'drawer', hp: 22, detach: 'chunk', mat: 'wood', mass: 2.5, absorb: true }, () => {
      slabFront(k, front, px, cy, D / 2 - 0.01, pw - 0.01, dh - 0.008);
      barHandle(k, metal, px, cy + dh / 2 - 0.04, D / 2 + 0.009, 0.14);
    });
  }
  k.cbox(0, H - topT / 2, 0, W / 2, topT / 2, D / 2);
  k.cbox(px, (H - topT) / 2, 0, pw / 2, (H - topT) / 2, D / 2 - 0.01);
  k.cbox(W / 2 - 0.012, (H - topT) / 2, 0, 0.012, (H - topT) / 2, D / 2 - 0.01);
  k.cbox((px + pw / 2 + W / 2 - 0.024) / 2, H - topT - 0.2, -D / 2 + 0.06, (W / 2 - 0.024 - px - pw / 2) / 2, 0.18, 0.009);
  return finish(k, {
    kind: 'desk', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: 38, pen: 0.6, cover: 'low', top: H, surf: [W / 2 - 0.1, D / 2 - 0.08],
    brk: { material: 'wood', hp: 220, fracture: 'split' },
  });
}

export function buildMonitor(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || pick(rng, [0.54, 0.62]), Hs = W * 0.5625 + 0.03;
  const shell = k.m('plastic', 0x141414, { rough: 0.4 });
  const screen = k.m('screen', 0xffffff, { on: o.on !== false, key: 'mon' });
  const y0 = 0.11;
  k.box(shell, 0, 0.006, -0.02, 0.24, 0.012, 0.18, { r: 0.004, seg: 1 });
  k.box(shell, 0, y0 / 2 + 0.05, -0.05, 0.05, y0 + 0.1, 0.02, { r: 0.004, seg: 1 });
  k.box(shell, 0, y0 + Hs / 2, -0.012, W, Hs, 0.02, { r: 0.004, seg: 1 });
  k.box(shell, 0, y0 + Hs * 0.45, -0.03, W * 0.6, Hs * 0.5, 0.025, { r: 0.01, seg: 2 });
  k.piece('screen', { kind: 'screen', hp: 1e9, mat: 'glass' }, () => {
    k.box(screen, 0, y0 + Hs / 2 + 0.005, 0.0, W - 0.014, Hs - 0.026, 0.002, { r: 0 });
  });
  const g = screen.gb;
  for (let i = 0; i < g.count; i++) {
    g.U[i * 2] = (g.P[i * 3] + (W - 0.014) / 2) / (W - 0.014);
    g.U[i * 2 + 1] = (g.P[i * 3 + 1] - (y0 + 0.005 + 0.013)) / (Hs - 0.026) * 0.9 + 0.05;
  }
  k.cbox(0, y0 + Hs / 2, -0.015, W / 2, Hs / 2, 0.02);
  k.cbox(0, 0.06, -0.03, 0.12, 0.06, 0.09);
  return finish(k, { kind: 'monitor', material: 'wood', surface: 'plastic', hx: W / 2, hz: 0.09, h: y0 + Hs, dynamic: true, mass: 4.5, pen: 0.8, brk: { material: 'plastic', hp: 25, electric: { screen: true }, fracture: 'burst' } });
}

export function buildKeyboard(rng) {
  const k = new Kit(rng);
  const pl = k.m('plastic', 0x1a1a1a);
  const keys = k.m('plastic', 0x2a2a2a, { key: 'keys' });
  k.box(pl, 0, 0.01, 0, 0.44, 0.02, 0.14, { r: 0.005, seg: 1 });
  for (let r = 0; r < 5; r++) for (let c = 0; c < 15; c++) k.box(keys, -0.2 + c * 0.0285, 0.024, -0.05 + r * 0.025, 0.024, 0.01, 0.021, { r: 0.002, seg: 1 });
  k.cbox(0, 0.015, 0, 0.22, 0.015, 0.07);
  // mouse beside it
  return finish(k, { kind: 'keyboard', material: 'wood', surface: 'plastic', hx: 0.22, hz: 0.07, h: 0.03, dynamic: true, mass: 0.8, pen: 0.95, brk: { material: 'plastic', hp: 10, fracture: 'burst' } });
}

export function buildOfficeChair(rng, o = {}) {
  const k = new Kit(rng);
  const pl = k.m('plastic', 0x1a1a1a);
  const fab = k.m('fabric', o.color ?? pick(rng, [0x2a2a2a, 0x3a4a5a, 0x4a4a4a, 0x6a2a2a]));
  const chrome = k.m('chrome', 0xffffff);
  const meta = { hp: 1e9, detach: 'chunk', mat: 'plastic' };
  k.piece('base', { ...meta, kind: 'base', mass: 4 }, () => {
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TAU;
      const ca = Math.cos(a), sa = Math.sin(a);
      k.box(pl, 0, 0, 0, 0.3, 0.035, 0.045, { r: 0.012, seg: 1, m: mat4(ca * 0.15, 0.09, -sa * 0.15, 0, a, 0.05) });
      k.lathe(pl, [[0.0, 0.0], [0.028, 0.0], [0.03, 0.03], [0.02, 0.055], [0.0, 0.055]], { segs: 10, cx: ca * 0.3, cz: -sa * 0.3 });
    }
    k.cyl(chrome, 0, 0.09, 0, 0.025, 0.3, { segs: 12 });
    k.col({ s: 'cyl', hh: 0.045, r: 0.32, p: [0, 0.05, 0] });
    k.col({ s: 'cyl', hh: 0.15, r: 0.03, p: [0, 0.24, 0] });
  });
  k.piece('seat', { ...meta, kind: 'seat', mass: 4, mat: 'fabric' }, () => {
    k.box(pl, 0, 0.42, 0, 0.44, 0.03, 0.42, { r: 0.01, seg: 1 });
    k.box(fab, 0, 0.47, 0.01, 0.48, 0.07, 0.47, { r: 0.03, seg: 2, sub: 3, bulge: 0.012, bulgeFaces: ['+y'] });
    for (const s of [-1, 1]) {
      k.box(pl, s * 0.25, 0.53, 0.0, 0.03, 0.2, 0.03, { r: 0.008, seg: 1 });
      k.box(pl, s * 0.25, 0.64, 0.03, 0.06, 0.025, 0.24, { r: 0.01, seg: 1 });
    }
    k.cbox(0, 0.46, 0.01, 0.24, 0.05, 0.235);
  });
  k.piece('back', { ...meta, kind: 'back', mass: 3, mat: 'fabric' }, () => {
    k.box(pl, 0, 0.5, -0.23, 0.06, 0.2, 0.03, { r: 0.01, seg: 1 });
    k.box(fab, 0, 0, 0, 0.46, 0.55, 0.07, { r: 0.03, seg: 2, sub: 3, bulge: 0.015, bulgeFaces: ['+z'], m: mat4(0, 0.86, -0.25, -0.12, 0, 0) });
    k.col({ s: 'box', h: [0.23, 0.27, 0.04], p: [0, 0.86, -0.25] });
  });
  return finish(k, { kind: 'officeChair', material: 'wood', surface: 'fabric', hx: 0.32, hz: 0.32, h: 1.15, dynamic: true, mass: 13, pen: 0.85, brk: { material: 'plastic', hp: 70, fracture: 'pieces' } });
}

export function buildFilingCabinet(rng, o = {}) {
  const k = new Kit(rng);
  const W = 0.47, D = 0.62, n = o.n || pick(rng, [3, 4]), H = n * 0.33;
  const body = k.m('enamel', pick(rng, [0x8a8f94, 0xb8b8b0, 0x3a4a3a, 0x2a2a2a]), { rough: 0.45 });
  const chrome = k.m('chrome', 0xffffff);
  k.box(body, 0, H / 2, -0.01, W, H, D - 0.02, { r: 0.006, seg: 1 });
  const dh = H / n;
  for (let i = 0; i < n; i++) {
    const cy = dh * (i + 0.5);
    k.piece('drawer', { kind: 'drawer', hp: 60, detach: 'chunk', mat: 'metal', mass: 6, absorb: true }, () => {
      k.box(body, 0, cy, D / 2 - 0.01, W - 0.01, dh - 0.008, 0.02, { r: 0.004, seg: 1 });
      barHandle(k, chrome, 0, cy + 0.04, D / 2, 0.14);
      k.box(chrome, 0, cy + 0.1, D / 2 + 0.002, 0.08, 0.025, 0.004, { r: 0.001, seg: 1 });
    });
  }
  k.cbox(0, H / 2, 0, W / 2, H / 2, D / 2);
  return finish(k, {
    kind: 'filingCabinet', material: 'metal', surface: 'metal', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: 38, pen: 0.35, cover: n > 3 ? 'high' : 'low', marks: 'sheet', top: H, surf: [W / 2 - 0.06, D / 2 - 0.06],
    brk: { material: 'metal', hp: 1e9 }, angDamp: 0.9,
  });
}

// =============================================================================================
// BATHROOM
// =============================================================================================
function invertGB(g) {
  for (let i = 0; i < g.N.length; i++) g.N[i] = -g.N[i];
  for (let i = 0; i < g.I.length; i += 3) {
    const t = g.I[i];
    g.I[i] = g.I[i + 1];
    g.I[i + 1] = t;
  }
  return g;
}

export function buildBath(rng, o = {}) {
  const k = new Kit(rng);
  const L = 1.7, W = 0.75, H = 0.56;
  const enamel = k.m('ceramic', 0xf6f5f0, { key: 'bath' });
  const panel = k.m('paint', 0xf2f0ea, { key: 'bathpanel' });
  const chrome = k.m('chrome', 0xffffff);
  const rim = 0.07;
  // outer panel (front and sides) and the rim
  k.box(panel, 0, (H - 0.03) / 2, 0, L, H - 0.03, W, { r: 0.004, seg: 1 });
  for (const s of [-1, 1]) {
    k.box(enamel, 0, H - 0.015, s * (W / 2 - rim / 2), L, 0.03, rim, { r: 0.012, seg: 2 });
    k.box(enamel, s * (L / 2 - rim / 2), H - 0.015, 0, rim, 0.03, W - 2 * rim, { r: 0.012, seg: 2 });
  }
  // tub (inside surface)
  const tub = new GB();
  rbox(tub, 0, 0, 0, L - 2 * rim + 0.02, H - 0.12, W - 2 * rim + 0.02, { r: 0.12, seg: 4, skip: ['+y'], tile: enamel.tile });
  invertGB(tub);
  enamel.gb.add(tub, mat4(0.0, H - 0.03 - (H - 0.12) / 2 + 0.001, 0));
  disc(chrome.gb, -L / 2 + 0.25, 0.091, 0, 0.022, { segs: 12, dir: 1 });
  // mixer tap on the rim
  const tx = -L / 2 + rim / 2;
  k.cyl(chrome, tx, H, -0.1, 0.018, 0.08, { segs: 10 });
  k.cyl(chrome, tx, H, 0.1, 0.018, 0.08, { segs: 10 });
  k.tube(chrome, [[tx, H + 0.07, -0.1], [tx, H + 0.1, 0], [tx, H + 0.07, 0.1]], 0.012, { radial: 8 });
  k.tube(chrome, [[tx, H + 0.1, 0], [tx + 0.1, H + 0.1, 0], [tx + 0.13, H + 0.06, 0]], 0.013, { radial: 8 });
  // colliders: floor of the tub and four walls (a body can lie in it)
  k.cbox(0, 0.045, 0, L / 2, 0.045, W / 2);
  for (const s of [-1, 1]) k.cbox(0, H / 2, s * (W / 2 - rim / 2), L / 2, H / 2, rim / 2);
  for (const s of [-1, 1]) k.cbox(s * (L / 2 - rim / 2), H / 2, 0, rim / 2, H / 2, W / 2 - rim);
  return finish(k, { kind: 'bath', material: 'metal', surface: 'ceramic', hx: L / 2, hz: W / 2, h: H, dynamic: false, mass: 120, pen: 0, cover: 'low', stops: true, brk: { material: 'ceramic', hp: 1e9 } });
}

export function buildToilet(rng) {
  const k = new Kit(rng);
  const cer = k.m('ceramic', 0xf6f5f0, { key: 'wc' });
  const seat = k.m('plastic', 0xf4f4f0, { key: 'wcseat', rough: 0.25 });
  const chrome = k.m('chrome', 0xffffff);
  // pedestal (stretched lathe), bowl, cistern
  k.lathe(cer, [[0.0, 0.0], [0.12, 0.0, true], [0.1, 0.12], [0.11, 0.25], [0.17, 0.36], [0.18, 0.39, true], [0.0, 0.39]], { segs: 24, m: mat4(0, 0, 0.12, 0, 0, 0, 1, 1, 1.25) });
  k.box(seat, 0, 0.405, 0.12, 0.36, 0.025, 0.44, { r: 0.012, seg: 2, m: null });
  k.box(seat, 0, 0, 0, 0.36, 0.42, 0.02, { r: 0.01, seg: 2, m: mat4(0, 0.62, -0.14, -0.15, 0, 0) });
  k.box(cer, 0, 0.6, -0.24, 0.4, 0.4, 0.18, { r: 0.025, seg: 2 });
  k.box(cer, 0, 0.81, -0.24, 0.42, 0.02, 0.2, { r: 0.008, seg: 1 });
  k.cyl(chrome, 0, 0.82, -0.24, 0.025, 0.006, { segs: 12 });
  k.cbox(0, 0.2, 0.1, 0.13, 0.2, 0.2);
  k.cbox(0, 0.6, -0.24, 0.2, 0.21, 0.09);
  return finish(k, { kind: 'toilet', material: 'concrete', surface: 'ceramic', hx: 0.21, hz: 0.33, h: 0.83, dynamic: false, mass: 30, pen: 0.3, cover: 'none', brk: { material: 'ceramic', hp: 70, spill: 'water', fracture: 'burst' } });
}

export function buildBasin(rng) {
  const k = new Kit(rng);
  const cer = k.m('ceramic', 0xf6f5f0, { key: 'wc' });
  const chrome = k.m('chrome', 0xffffff);
  const W = 0.56, D = 0.44, H = 0.85;
  k.lathe(cer, [[0.0, 0.0], [0.11, 0.0, true], [0.075, 0.2], [0.07, 0.6], [0.1, H - 0.17], [0.0, H - 0.17]], { segs: 20, cz: -0.06 });
  // basin: rounded block with a bowl inside
  for (const s of [-1, 1]) k.box(cer, s * (W / 2 - 0.05), H - 0.07, 0, 0.1, 0.14, D, { r: 0.025, seg: 2 });
  k.box(cer, 0, H - 0.07, -D / 2 + 0.06, W - 0.2, 0.14, 0.12, { r: 0.025, seg: 2 });
  k.box(cer, 0, H - 0.07, D / 2 - 0.03, W - 0.2, 0.14, 0.06, { r: 0.025, seg: 2 });
  const bowl = new GB();
  rbox(bowl, 0, 0, 0, W - 0.16, 0.14, D - 0.14, { r: 0.06, seg: 3, skip: ['+y'], tile: cer.tile });
  invertGB(bowl);
  cer.gb.add(bowl, mat4(0, H - 0.07, 0.01));
  k.cyl(chrome, 0, H, -D / 2 + 0.06, 0.016, 0.08, { segs: 10 });
  k.tube(chrome, [[0, H + 0.07, -D / 2 + 0.06], [0, H + 0.09, -D / 2 + 0.1], [0, H + 0.07, -D / 2 + 0.15]], 0.01, { radial: 8 });
  k.cbox(0, (H - 0.17) / 2, -0.06, 0.09, (H - 0.17) / 2, 0.09);
  k.cbox(0, H - 0.07, 0, W / 2, 0.07, D / 2);
  return finish(k, { kind: 'basin', material: 'concrete', surface: 'ceramic', hx: W / 2, hz: D / 2, h: H + 0.1, dynamic: false, mass: 22, pen: 0.4, brk: { material: 'ceramic', hp: 50, spill: 'water', fracture: 'burst' } });
}

export function buildMirrorCabinet(rng) {
  const k = new Kit(rng);
  const W = 0.6, D = 0.14, H = 0.7;
  const body = k.m('paint', 0xf2f0ea, { key: 'mc' });
  const mir = k.m('mirror', 0xc8ccd0);
  k.box(body, 0, H / 2, D / 2 - 0.01, W, H, D - 0.02, { r: 0.004, seg: 1 });
  k.piece('glass', { kind: 'glass', hp: 3, detach: 'shatter', mat: 'glass' }, () => {
    k.box(mir, 0, H / 2, D - 0.012, W - 0.01, H - 0.01, 0.006, { r: 0.002, seg: 1 });
  });
  k.cbox(0, H / 2, D / 2, W / 2, H / 2, D / 2);
  return finish(k, { kind: 'mirrorCabinet', material: 'wood', surface: 'glass', hx: W / 2, hz: D / 2, h: H, dynamic: false, mass: 8, pen: 0.8, wall: true, brk: { material: 'wood', hp: 60, fracture: 'fall' } });
}

// corner shower: tray + two glass screens along +x and +z edges, walls assumed at -x and -z
export function buildShower(rng) {
  const k = new Kit(rng);
  const S = 0.9, H = 1.95;
  const tray = k.m('ceramic', 0xf6f5f0, { key: 'tray' });
  const chrome = k.m('chrome', 0xffffff);
  const glass = k.m('glass', 0xe0ece8, { key: 'shower', opacity: 0.1 });
  k.box(tray, 0, 0.03, 0, S, 0.06, S, { r: 0.01, seg: 2 });
  disc(chrome.gb, 0, 0.061, 0, 0.04, { segs: 12, dir: 1 });
  const fr = 0.02;
  // frames
  k.box(chrome, S / 2 - fr / 2, 0.06 + (H - 0.06) / 2, 0, fr, H - 0.06, fr, { r: 0.004, seg: 1 });
  k.box(chrome, 0, H - fr / 2, S / 2 - fr / 2, S, fr, fr, { r: 0.004, seg: 1 });
  k.box(chrome, S / 2 - fr / 2, H - fr / 2, 0, fr, fr, S, { r: 0.004, seg: 1 });
  k.piece('screenX', { kind: 'glass', hp: 6, detach: 'shatter', mat: 'glass', tempered: true }, () => {
    k.box(glass, S / 2 - fr / 2, 0.06 + (H - 0.08) / 2, -fr / 2, 0.008, H - 0.08, S - fr, { r: 0 });
    k.cbox(S / 2 - fr / 2, 0.06 + (H - 0.08) / 2, -fr / 2, 0.006, (H - 0.08) / 2, (S - fr) / 2);
  });
  k.piece('screenZ', { kind: 'glass', hp: 6, detach: 'shatter', mat: 'glass', tempered: true }, () => {
    k.box(glass, -fr / 2, 0.06 + (H - 0.08) / 2, S / 2 - fr / 2, S - fr, H - 0.08, 0.008, { r: 0 });
    k.cbox(-fr / 2, 0.06 + (H - 0.08) / 2, S / 2 - fr / 2, (S - fr) / 2, (H - 0.08) / 2, 0.006);
  });
  // riser and head on the back wall
  k.tube(chrome, [[-S / 2 + 0.04, 1.0, -S / 2 + 0.04], [-S / 2 + 0.04, 1.9, -S / 2 + 0.04], [-S / 2 + 0.2, 1.95, -S / 2 + 0.2]], 0.01, { radial: 8 });
  k.lathe(chrome, [[0.0, 0.0], [0.09, 0.0, true], [0.09, 0.01, true], [0.02, 0.03], [0.0, 0.03]], { segs: 20, m: mat4(-S / 2 + 0.25, 1.92, -S / 2 + 0.25) });
  k.cbox(0, 0.03, 0, S / 2, 0.03, S / 2);
  return finish(k, { kind: 'shower', material: 'metal', surface: 'glass', hx: S / 2, hz: S / 2, h: H, dynamic: false, mass: 40, pen: 0.95, brk: { material: 'glass', hp: 1e9 } });
}

// =============================================================================================
// UTILITY / GARAGE / STORAGE
// =============================================================================================
export function buildWasher(rng, o = {}) {
  const k = new Kit(rng);
  const W = 0.6, D = 0.6, H = 0.85;
  const body = k.m('enamel', o.color ?? pick(rng, [0xf2f2ee, 0xf2f2ee, 0xd8d8d4]));
  const grey = k.m('plastic', 0xb8b8b8, { key: 'wm' });
  const chrome = k.m('chrome', 0xffffff);
  const glass = k.m('glass', 0x283038, { key: 'wmglass', opacity: 0.45 });
  k.box(body, 0, H / 2, 0, W, H, D, { r: 0.012, seg: 2 });
  k.box(grey, 0, H - 0.07, D / 2 + 0.002, W - 0.02, 0.11, 0.006, { r: 0.002, seg: 1 });
  k.box(body, -W / 2 + 0.12, H - 0.07, D / 2 + 0.005, 0.18, 0.08, 0.01, { r: 0.004, seg: 1 });
  knob(k, chrome, W / 2 - 0.12, H - 0.07, D / 2 + 0.004);
  // door ring and glass
  const dy = 0.42;
  k.lathe(chrome, [[0.2, 0.0], [0.21, 0.015], [0.2, 0.035], [0.17, 0.04], [0.155, 0.03]], { segs: 32, m: mat4(0, dy, D / 2, Math.PI / 2, 0, 0) });
  k.piece('glass', { kind: 'glass', hp: 10, detach: 'shatter', mat: 'glass' }, () => {
    k.lathe(glass, [[0.155, 0.03], [0.12, 0.045], [0.0, 0.05]], { segs: 32, m: mat4(0, dy, D / 2, Math.PI / 2, 0, 0) });
  });
  k.cbox(0, H / 2, 0, W / 2, H / 2, D / 2);
  return finish(k, { kind: 'washer', material: 'metal', surface: 'metal', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: 70, pen: 0, cover: 'low', stops: true, marks: 'sheet', top: H, surf: [0.24, 0.24], brk: { material: 'metal', hp: 1e9, electric: {} } });
}

export function buildShelving(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || pick(rng, [0.9, 1.2]), D = 0.4, H = o.h || 1.8;
  const steel = k.m('blackmetal', pick(rng, [0x3a3a3a, 0x4a5a4a, 0x8a8a8a]));
  const board = k.m('veneer', 0xd8c09a, { key: 'chip', rough: 0.8 });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    k.box(steel, sx * (W / 2 - 0.015), H / 2, sz * (D / 2 - 0.015), 0.03, H, 0.03, { r: 0.002, seg: 1 });
  }
  const n = 4;
  const ys = [];
  for (let i = 0; i < n; i++) {
    const y = 0.12 + i * ((H - 0.16) / (n - 1));
    ys.push(y);
    k.box(board, 0, y, 0, W - 0.01, 0.018, D - 0.01, { r: 0.002, seg: 1, grain: 0 });
    for (const sz of [-1, 1]) k.box(steel, 0, y - 0.02, sz * (D / 2 - 0.015), W - 0.03, 0.03, 0.01, { r: 0 });
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.cbox(sx * (W / 2 - 0.015), H / 2, sz * (D / 2 - 0.015), 0.015, H / 2, 0.015);
  for (const y of ys) k.cbox(0, y, 0, W / 2, 0.012, D / 2);
  return finish(k, {
    kind: 'shelving', material: 'metal', surface: 'metal', hx: W / 2, hz: D / 2, h: H, dynamic: false, mass: 20, pen: 0.9, cover: 'none', top: H,
    surf: [W / 2 - 0.05, D / 2 - 0.03], shelves: ys, brk: { material: 'metal', hp: 1e9 },
  });
}

export function buildCardboardBox(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || rr(rng, 0.3, 0.6), D = o.d || rr(rng, 0.25, 0.45), H = o.h || rr(rng, 0.22, 0.45);
  const cb = k.m('cardboard', pick(rng, [0xffffff, 0xf0e0d0, 0xe8d8c0]));
  const tape = k.m('plastic', 0xc8a868, { key: 'tape', rough: 0.3 });
  k.box(cb, 0, H / 2, 0, W, H, D, { r: 0.004, seg: 1, sub: 2, bulge: 0.004 });
  // flaps seam and tape
  k.box(tape, 0, H + 0.0005, 0, W * 0.98 + 0.002, 0.001, 0.05, { r: 0 });
  for (const s of [-1, 1]) k.box(tape, s * (W / 2 + 0.0005), H - 0.04, 0, 0.001, 0.08, 0.05, { r: 0 });
  k.cbox(0, H / 2, 0, W / 2, H / 2, D / 2);
  const mass = (o.full ?? rng() < 0.7) ? W * D * H * 120 : W * D * H * 15;
  return finish(k, { kind: 'cardboardBox', material: 'wood', surface: 'cardboard', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass, pen: 0.85, friction: 0.7, brk: { material: 'cardboard', hp: 35, fracture: 'burst', spill: 'paper' } });
}

export function buildPaintTin(rng, o = {}) {
  const k = new Kit(rng);
  const R = 0.085, H = 0.19;
  const tin = k.m('brushed', 0xffffff);
  const label = k.m('enamel', pick(rng, [0xe8e4d8, 0x2a4a7a, 0xb03020, 0x3a6a3a]), { key: 'lbl' });
  k.lathe(tin, [[0.0, 0.0], [R, 0.0, true], [R, 0.02, true]], { segs: 20 });
  k.lathe(label, [[R + 0.0005, 0.02, true], [R + 0.0005, H - 0.02, true]], { segs: 20 });
  k.lathe(tin, [[R, H - 0.02, true], [R, H, true], [R * 0.9, H + 0.004], [0.0, H + 0.004]], { segs: 20 });
  k.tube(tin, [[-R, H - 0.03, 0], [-R * 0.6, H + 0.06, 0], [R * 0.6, H + 0.06, 0], [R, H - 0.03, 0]], 0.0025, { radial: 5, segs: 16 });
  k.col({ s: 'cyl', hh: H / 2, r: R, p: [0, H / 2, 0] });
  return finish(k, { kind: 'paintTin', material: 'metal', surface: 'metal', hx: R, hz: R, h: H, radius: R, dynamic: true, mass: 3, pen: 0.8, marks: 'sheet', brk: { material: 'metal', hp: 10, fracture: 'burst', spill: 'paint', spillColor: label.mat.color.getHex() } });
}

export function buildWorkbench(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || 1.8, D = 0.7, H = 0.9;
  const top = k.m('veneer', 0xe0c8a0, { key: 'beech', rough: 0.7 });
  const steel = k.m('blackmetal', pick(rng, [0x3a5a7a, 0x3a3a3a, 0x7a2a2a]));
  const iron = k.m('blackmetal', 0x2a3a5a, { key: 'vice' });
  const chrome = k.m('chrome', 0xffffff);
  const topT = 0.05;
  for (let i = 0; i < 6; i++) k.box(top, 0, H - topT / 2, -D / 2 + (D / 6) * (i + 0.5), W, topT, D / 6 - 0.001, { r: 0.003, seg: 1, grain: 0 });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.box(steel, sx * (W / 2 - 0.05), (H - topT) / 2, sz * (D / 2 - 0.05), 0.05, H - topT, 0.05, { r: 0.003, seg: 1 });
  for (const sz of [-1, 1]) k.box(steel, 0, 0.15, sz * (D / 2 - 0.05), W - 0.1, 0.04, 0.03, { r: 0 });
  k.box(top, 0, 0.18, 0, W - 0.12, 0.02, D - 0.12, { r: 0, grain: 0 });
  // vice
  const vx = W / 2 - 0.25;
  k.box(iron, vx, H + 0.06, D / 2 - 0.05, 0.2, 0.12, 0.14, { r: 0.01, seg: 1 });
  k.box(iron, vx, H + 0.06, D / 2 + 0.05, 0.2, 0.1, 0.05, { r: 0.008, seg: 1 });
  k.tube(chrome, [[vx, H + 0.04, D / 2 + 0.08], [vx, H + 0.04, D / 2 + 0.22]], 0.01, { radial: 8 });
  k.tube(chrome, [[vx - 0.1, H + 0.04, D / 2 + 0.22], [vx + 0.1, H + 0.04, D / 2 + 0.22]], 0.006, { radial: 6 });
  // a hammer and a spanner lying on top
  const handle = k.m('veneer', 0xc89860, { key: 'handle' });
  k.box(handle, 0, 0, 0, 0.3, 0.025, 0.03, { r: 0.01, seg: 1, m: mat4(-0.3, H + 0.0125, 0.1, 0, 0.4, 0) });
  k.box(iron, 0, 0, 0, 0.03, 0.03, 0.11, { r: 0.004, seg: 1, m: mat4(-0.3 + Math.cos(0.4) * 0.15, H + 0.015, 0.1 - Math.sin(0.4) * 0.15, 0, 0.4, 0) });
  k.box(chrome, 0, 0, 0, 0.22, 0.006, 0.02, { r: 0.002, seg: 1, m: mat4(0.1, H + 0.003, -0.15, 0, -0.7, 0) });
  k.cbox(0, H - topT / 2, 0, W / 2, topT / 2, D / 2);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.cbox(sx * (W / 2 - 0.05), (H - topT) / 2, sz * (D / 2 - 0.05), 0.025, (H - topT) / 2, 0.025);
  k.cbox(0, 0.18, 0, W / 2 - 0.06, 0.01, D / 2 - 0.06);
  k.cbox(vx, H + 0.06, D / 2, 0.1, 0.06, 0.1);
  return finish(k, { kind: 'workbench', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2 + 0.1, h: H + 0.12, dynamic: false, mass: 90, pen: 0.4, cover: 'low', top: H, surf: [W / 2 - 0.4, D / 2 - 0.1], brk: { material: 'wood', hp: 1e9 } });
}

export function buildEngine(rng) {
  const k = new Kit(rng);
  const iron = k.m('blackmetal', 0x4a4844, { key: 'iron' });
  const alu = k.m('brushed', 0xb8b8b0, { key: 'alu' });
  const stand = k.m('blackmetal', 0xb03020, { key: 'stand' });
  const blk = k.m('rubber', 0x111111);
  // engine stand
  k.box(stand, 0, 0.04, 0, 0.08, 0.08, 0.9, { r: 0.006, seg: 1 });
  k.box(stand, 0, 0.04, -0.4, 0.7, 0.08, 0.08, { r: 0.006, seg: 1 });
  k.box(stand, 0, 0.42, -0.4, 0.08, 0.76, 0.08, { r: 0.006, seg: 1 });
  for (const [x, z] of [[-0.32, -0.4], [0.32, -0.4], [0, 0.42]]) k.cyl(blk, x, 0, z, 0.04, 0.03, { segs: 10 });
  // block, head, rocker cover, pulleys, sump
  k.box(iron, 0, 0.62, 0.05, 0.45, 0.4, 0.55, { r: 0.02, seg: 2 });
  k.box(alu, 0, 0.88, 0.05, 0.36, 0.12, 0.52, { r: 0.015, seg: 2 });
  k.box(k.m('enamel', 0x8a1a1a, { key: 'rocker' }), 0, 0.97, 0.05, 0.3, 0.06, 0.48, { r: 0.02, seg: 2 });
  k.box(iron, 0, 0.36, 0.05, 0.38, 0.12, 0.5, { r: 0.02, seg: 2 });
  k.cyl(iron, 0, 0, 0, 0.09, 0.03, { segs: 20, m: mat4(0, 0.5, 0.33, Math.PI / 2, 0, 0) });
  k.cyl(alu, 0, 0, 0, 0.06, 0.03, { segs: 20, m: mat4(0.12, 0.8, 0.33, Math.PI / 2, 0, 0) });
  for (let i = 0; i < 4; i++) k.tube(iron, [[-0.24, 0.85, -0.18 + i * 0.13], [-0.32, 0.8, -0.18 + i * 0.13], [-0.34, 0.68, -0.18 + i * 0.13]], 0.022, { radial: 8 });
  k.cbox(0, 0.66, 0.05, 0.25, 0.34, 0.28);
  k.cbox(0, 0.04, 0, 0.36, 0.04, 0.45);
  k.cbox(0, 0.42, -0.4, 0.04, 0.38, 0.04);
  return finish(k, { kind: 'engine', material: 'metal', surface: 'metal', hx: 0.36, hz: 0.46, h: 1.0, dynamic: false, mass: 160, pen: 0, cover: 'low', stops: true, brk: null });
}

export function buildToolChest(rng) {
  const k = new Kit(rng);
  const W = 0.68, D = 0.46, H = 1.0;
  const body = k.m('enamel', pick(rng, [0xb02020, 0x1a3a7a, 0x1a1a1a]), { key: 'tc' });
  const chrome = k.m('chrome', 0xffffff);
  const blk = k.m('rubber', 0x111111);
  k.box(body, 0, 0.1 + (H - 0.1) / 2, 0, W, H - 0.1, D, { r: 0.01, seg: 2 });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.cyl(blk, 0, 0, 0, 0.045, 0.03, { segs: 12, m: mat4(sx * (W / 2 - 0.06), 0.05, sz * (D / 2 - 0.06), 0, 0, Math.PI / 2) });
  const nd = 6;
  for (let i = 0; i < nd; i++) {
    const cy = 0.15 + i * ((H - 0.2) / nd) + (H - 0.2) / nd / 2;
    k.box(body, 0, cy, D / 2 + 0.004, W - 0.04, (H - 0.2) / nd - 0.012, 0.008, { r: 0.002, seg: 1 });
    k.box(chrome, 0, cy + (H - 0.2) / nd / 2 - 0.025, D / 2 + 0.012, W - 0.12, 0.012, 0.01, { r: 0.004, seg: 1 });
  }
  k.cbox(0, 0.1 + (H - 0.1) / 2, 0, W / 2, (H - 0.1) / 2, D / 2);
  k.cbox(0, 0.05, 0, W / 2 - 0.02, 0.05, D / 2 - 0.02);
  return finish(k, { kind: 'toolChest', material: 'metal', surface: 'metal', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: 85, pen: 0.15, cover: 'low', marks: 'sheet', top: H, surf: [0.25, 0.15], brk: { material: 'metal', hp: 1e9 }, angDamp: 0.9 });
}

export function buildGasBottle(rng, o = {}) {
  const k = new Kit(rng);
  const big = o.big ?? rng() < 0.5;
  const R = big ? 0.155 : 0.125, H = big ? 0.6 : 0.48;
  const paint = k.m('enamel', o.color ?? pick(rng, [0xc83818, 0xd86a10, 0x2a5a8a, 0xb8b8b0]), { key: 'gas', rough: 0.4 });
  const steel = k.m('brushed', 0xffffff);
  const brass = k.m('brass', 0xc8a050);
  k.lathe(paint, [[R * 0.9, 0.0, true], [R * 0.9, 0.04, true], [R, 0.06], [R, H * 0.72], [R * 0.92, H * 0.82], [R * 0.6, H * 0.9], [0.03, H * 0.92]], { segs: 24 });
  disc(paint.gb, 0, 0.002, 0, R * 0.9, { segs: 24, dir: -1 });
  // collar (shroud) around the valve, the valve itself
  k.lathe(paint, [[R * 0.62, H * 0.86, true], [R * 0.62, H + 0.03, true], [R * 0.58, H + 0.03, true], [R * 0.58, H * 0.88, true]], { segs: 20 });
  k.cyl(brass, 0, H * 0.9, 0, 0.018, 0.08, { segs: 10 });
  k.tube(steel, [[0, H * 0.9 + 0.05, 0], [0.05, H * 0.9 + 0.05, 0]], 0.008, { radial: 6 });
  k.col({ s: 'cyl', hh: (H + 0.03) / 2, r: R, p: [0, (H + 0.03) / 2, 0] });
  return finish(k, {
    kind: 'gasBottle', material: 'metal', surface: 'metal', hx: R, hz: R, h: H + 0.03, radius: R, dynamic: true, mass: big ? 24 : 15, pen: 0.2, marks: 'sheet',
    brk: { material: 'metal', hp: 1e9, explosive: { power: big ? 1.0 : 0.75, radius: big ? 6 : 5, fuse: [1.2, 3.2] } },
  });
}

export function buildSafe(rng) {
  const k = new Kit(rng);
  const W = 0.5, D = 0.5, H = 0.7;
  const body = k.m('enamel', 0x2a2c2a, { key: 'safe', rough: 0.5 });
  const chrome = k.m('chrome', 0xffffff);
  k.box(body, 0, H / 2, 0, W, H, D, { r: 0.015, seg: 2 });
  k.box(body, 0, H / 2, D / 2 + 0.01, W - 0.06, H - 0.06, 0.02, { r: 0.006, seg: 1 });
  k.lathe(chrome, [[0.0, 0.0], [0.04, 0.0, true], [0.045, 0.02], [0.0, 0.025]], { segs: 20, m: mat4(-0.08, H * 0.6, D / 2 + 0.02, Math.PI / 2, 0, 0) });
  k.tube(chrome, [[0.1, H * 0.5, D / 2 + 0.02], [0.1, H * 0.5, D / 2 + 0.06], [0.1, H * 0.6, D / 2 + 0.06]], 0.01, { radial: 8 });
  k.cbox(0, H / 2, 0, W / 2, H / 2, D / 2 + 0.01);
  return finish(k, { kind: 'safe', material: 'metal', surface: 'metal', hx: W / 2, hz: D / 2, h: H, dynamic: false, mass: 180, pen: 0, cover: 'low', stops: true, brk: null });
}

// =============================================================================================
// HALL / YARD
// =============================================================================================
export function buildConsole(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || rr(rng, 0.9, 1.1), D = 0.34, H = 0.8;
  const ven = k.m('veneer', o.color ?? pick(rng, VENEERS));
  k.box(ven, 0, H - 0.015, 0, W, 0.03, D, { r: 0.005, seg: 1, grain: 0 });
  k.box(ven, 0, H - 0.08, 0, W - 0.08, 0.1, D - 0.06, { r: 0.002, seg: 1, grain: 0 });
  k.box(ven, 0, 0.2, 0, W - 0.08, 0.018, D - 0.06, { r: 0.002, seg: 1, grain: 0 });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    k.piece('leg', { kind: 'leg', hp: 30, detach: 'chunk', mat: 'wood', mass: 0.7 }, () => {
      k.box(ven, sx * (W / 2 - 0.035), (H - 0.03) / 2, sz * (D / 2 - 0.035), 0.04, H - 0.03, 0.04, { r: 0.005, seg: 1, grain: 1 });
      k.cbox(sx * (W / 2 - 0.035), (H - 0.03) / 2, sz * (D / 2 - 0.035), 0.02, (H - 0.03) / 2, 0.02);
    });
  }
  k.cbox(0, H - 0.05, 0, W / 2, 0.05, D / 2);
  k.cbox(0, 0.2, 0, W / 2 - 0.04, 0.009, D / 2 - 0.03);
  return finish(k, { kind: 'console', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: 14, pen: 0.8, top: H, surf: [W / 2 - 0.08, D / 2 - 0.06], brk: { material: 'wood', hp: 70, fracture: 'pieces' } });
}

export function buildCoatStand(rng) {
  const k = new Kit(rng);
  const wood = k.m('veneer', pick(rng, [0x6b4630, 0x3a2a20, 0xb98d6a]));
  const H = 1.8;
  k.cyl(wood, 0, 0, 0, 0.025, H, { segs: 10, r2: 0.02 });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + 0.4;
    k.tube(wood, [[0, 0.25, 0], [Math.cos(a) * 0.2, 0.03, Math.sin(a) * 0.2], [Math.cos(a) * 0.24, 0.0, Math.sin(a) * 0.24]], 0.014, { radial: 6, segs: 8 });
    k.tube(wood, [[0, H - 0.1, 0], [Math.cos(a) * 0.1, H - 0.05, Math.sin(a) * 0.1], [Math.cos(a) * 0.13, H + 0.0, Math.sin(a) * 0.13]], 0.01, { radial: 6, segs: 8 });
  }
  // two coats hanging
  for (let i = 0; i < 2; i++) {
    const a = (i / 2) * TAU + 0.4;
    const c = k.m('fabric', pick(rng, FABRICS), { key: 'coat' + i });
    k.box(c, 0, 0, 0, 0.36, 0.85, 0.16, { r: 0.06, seg: 2, sub: 3, bulge: 0.03, m: mat4(Math.cos(a) * 0.16, H - 0.55, Math.sin(a) * 0.16, 0.08, -a + Math.PI / 2, 0) });
  }
  k.col({ s: 'cyl', hh: H / 2, r: 0.03, p: [0, H / 2, 0] });
  k.col({ s: 'cyl', hh: 0.04, r: 0.24, p: [0, 0.04, 0] });
  k.col({ s: 'cyl', hh: 0.42, r: 0.2, p: [0, H - 0.55, 0] });
  return finish(k, { kind: 'coatStand', material: 'wood', surface: 'fabric', hx: 0.26, hz: 0.26, h: H, radius: 0.25, dynamic: true, mass: 8, pen: 0.9, brk: { material: 'wood', hp: 60, fracture: 'split' }, angDamp: 0.3 });
}

export function buildGardenTable(rng) {
  const k = new Kit(rng);
  const metal = k.m('blackmetal', pick(rng, [0x2a3a2a, 0x1a1a1a]));
  const top = k.m('veneer', 0xa8845c, { key: 'teak', rough: 0.8 });
  const R = 0.45, H = 0.73;
  for (let i = 0; i < 6; i++) k.box(top, 0, H - 0.012, -R + (2 * R / 6) * (i + 0.5), 2 * R * Math.sqrt(1 - Math.pow((-R + (2 * R / 6) * (i + 0.5)) / R, 2)) * 0.98, 0.024, 2 * R / 6 - 0.008, { r: 0.004, seg: 1, grain: 0 });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    k.tube(metal, [[Math.cos(a) * 0.3, H - 0.03, Math.sin(a) * 0.3], [Math.cos(a) * 0.38, 0.0, Math.sin(a) * 0.38]], 0.014, { radial: 6, segs: 2 });
  }
  k.col({ s: 'cyl', hh: 0.015, r: R, p: [0, H - 0.015, 0] });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    k.cbox(Math.cos(a) * 0.34, (H - 0.03) / 2, Math.sin(a) * 0.34, 0.015, (H - 0.03) / 2, 0.015);
  }
  return finish(k, { kind: 'gardenTable', material: 'wood', surface: 'wood', hx: R, hz: R, h: H, radius: R, dynamic: true, mass: 16, pen: 0.9, top: H, surf: [0.25, 0.25], brk: { material: 'wood', hp: 80, fracture: 'split' } });
}

export function buildGardenChair(rng) {
  const k = new Kit(rng);
  const pl = k.m('plastic', pick(rng, [0xf0f0ec, 0x2a2a2a, 0x3a5a3a]), { key: 'gc', rough: 0.5 });
  const H = 0.82, S = 0.44;
  k.box(pl, 0, 0.44, 0, 0.46, 0.03, 0.44, { r: 0.012, seg: 2 });
  k.box(pl, 0, 0, 0, 0.46, 0.4, 0.03, { r: 0.012, seg: 2, m: mat4(0, 0.64, -0.21, -0.18, 0, 0) });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.box(pl, 0, 0, 0, 0.035, 0.45, 0.035, { r: 0.01, seg: 1, m: mat4(sx * 0.2, 0.22, sz * 0.19, sz * 0.08, 0, -sx * 0.08) });
  for (const sx of [-1, 1]) k.box(pl, sx * 0.24, 0.62, 0.0, 0.03, 0.03, 0.42, { r: 0.01, seg: 1 });
  k.cbox(0, 0.44, 0, 0.23, 0.015, 0.22);
  k.col({ s: 'box', h: [0.23, 0.2, 0.015], p: [0, 0.64, -0.21] });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.cbox(sx * 0.2, 0.21, sz * 0.19, 0.0175, 0.21, 0.0175);
  void S;
  return finish(k, { kind: 'gardenChair', material: 'wood', surface: 'plastic', hx: 0.25, hz: 0.25, h: H, dynamic: true, mass: 3, pen: 0.95, brk: { material: 'plastic', hp: 35, fracture: 'burst' } });
}

export function buildBBQ(rng) {
  const k = new Kit(rng);
  const blk = k.m('enamel', 0x161616, { key: 'bbq', rough: 0.4 });
  const steel = k.m('brushed', 0xffffff);
  const R = 0.28, y0 = 0.62;
  k.lathe(blk, [[0.0, y0 - 0.2], [R * 0.6, y0 - 0.19], [R * 0.92, y0 - 0.1], [R, y0], [R, y0 + 0.01, true]], { segs: 26 });
  k.lathe(blk, [[R + 0.005, y0 + 0.01], [R * 0.95, y0 + 0.12], [R * 0.6, y0 + 0.2], [0.0, y0 + 0.22]], { segs: 26 });
  k.cyl(steel, 0, y0 + 0.21, 0, 0.03, 0.04, { segs: 10 });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU;
    k.tube(steel, [[Math.cos(a) * 0.15, y0 - 0.15, Math.sin(a) * 0.15], [Math.cos(a) * 0.3, 0.0, Math.sin(a) * 0.3]], 0.012, { radial: 6, segs: 2 });
  }
  k.col({ s: 'cyl', hh: 0.2, r: R, p: [0, y0, 0] });
  k.col({ s: 'hull', pts: [-0.3, 0, -0.3, 0.3, 0, -0.3, 0.3, 0, 0.3, -0.3, 0, 0.3, -0.1, y0 - 0.2, -0.1, 0.1, y0 - 0.2, -0.1, 0.1, y0 - 0.2, 0.1, -0.1, y0 - 0.2, 0.1] });
  return finish(k, { kind: 'bbq', material: 'metal', surface: 'metal', hx: 0.3, hz: 0.3, h: y0 + 0.25, radius: 0.3, dynamic: true, mass: 14, pen: 0.6, marks: 'sheet', brk: { material: 'metal', hp: 1e9 } });
}

export function buildPlanter(rng, o = {}) {
  const k = new Kit(rng);
  const W = o.w || rr(rng, 0.8, 1.4), D = 0.4, H = 0.45;
  const wood = k.m('veneer', 0x8a6a4a, { key: 'sleeper', rough: 0.85 });
  const soil = k.m('soil', 0x3a2c22);
  const leaf = k.m('leaf', 0xffffff);
  for (const s of [-1, 1]) k.box(wood, 0, H / 2, s * (D / 2 - 0.025), W, H, 0.05, { r: 0.004, seg: 1, grain: 0 });
  for (const s of [-1, 1]) k.box(wood, s * (W / 2 - 0.025), H / 2, 0, 0.05, H, D - 0.1, { r: 0.004, seg: 1, grain: 2 });
  k.box(soil, 0, H - 0.05, 0, W - 0.1, 0.02, D - 0.1, { r: 0 });
  for (let i = 0; i < Math.floor(W * 30); i++) leafCard(leaf.gb, rr(rng, -W / 2 + 0.08, W / 2 - 0.08), H - 0.04, rr(rng, -0.1, 0.1), rr(rng, 0.08, 0.18), rng() * TAU, rr(rng, -1.2, -0.3), rng);
  k.cbox(0, H / 2, 0, W / 2, H / 2, D / 2);
  return finish(k, { kind: 'planter', material: 'sand', surface: 'wood', hx: W / 2, hz: D / 2, h: H + 0.15, dynamic: false, mass: 120, pen: 0.1, cover: 'low', brk: null });
}

export function buildShoeBench(rng) {
  const k = new Kit(rng);
  const W = 0.9, D = 0.34, H = 0.47;
  const ven = k.m('veneer', pick(rng, VENEERS));
  const cush = k.m('fabric', pick(rng, FABRICS));
  const shoe = k.m('leather', 0x2a1e18);
  carcass(k, ven, W, H - 0.05, D, 0, 0.02, true);
  k.box(ven, 0, 0.2, 0, W - 0.04, 0.016, D - 0.02, { r: 0 });
  k.box(cush, 0, H - 0.025, 0, W, 0.05, D, { r: 0.02, seg: 2, sub: 3, bulge: 0.01, bulgeFaces: ['+y'] });
  for (let i = 0; i < 3; i++) for (const lvl of [0.02, 0.21]) k.box(shoe, -0.3 + i * 0.3 + rr(rng, -0.03, 0.03), lvl + 0.04, 0.0, 0.09, 0.08, 0.26, { r: 0.035, seg: 2 });
  k.cbox(0, H / 2, 0, W / 2, H / 2, D / 2);
  return finish(k, { kind: 'shoeBench', material: 'wood', surface: 'wood', hx: W / 2, hz: D / 2, h: H, dynamic: true, mass: 16, pen: 0.8, top: H, brk: { material: 'wood', hp: 70, fracture: 'split' } });
}

// =============================================================================================
// window glazing: frame (one fixed prop) + 1 or 2 panes (fixed glass props, breakable)
// =============================================================================================
export function buildWindowFrame(rng, w, h, o = {}) {
  const k = new Kit(rng);
  const pvc = k.m('paint', o.color ?? 0xf0eee8, { key: 'pvc', rough: 0.35 });
  const f = 0.055, d = 0.07;
  k.box(pvc, 0, h - f / 2, 0, w, f, d, { r: 0.004, seg: 1 });
  k.box(pvc, 0, f / 2, 0, w, f, d, { r: 0.004, seg: 1 });
  for (const s of [-1, 1]) k.box(pvc, s * (w / 2 - f / 2), h / 2, 0, f, h - 2 * f, d, { r: 0.004, seg: 1 });
  const split = w > 1.0;
  if (split) k.box(pvc, 0, h / 2, 0, f, h - 2 * f, d, { r: 0.004, seg: 1 });
  // sill board on the inside
  k.box(pvc, 0, -0.01, 0.06, w + 0.08, 0.02, 0.14, { r: 0.004, seg: 1 });
  k.cbox(0, h - f / 2, 0, w / 2, f / 2, d / 2);
  k.cbox(0, f / 2, 0, w / 2, f / 2, d / 2);
  for (const s of [-1, 1]) k.cbox(s * (w / 2 - f / 2), h / 2, 0, f / 2, h / 2 - f, d / 2);
  if (split) k.cbox(0, h / 2, 0, f / 2, h / 2 - f, d / 2);
  return finish(k, { kind: 'windowFrame', material: 'wood', surface: 'plastic', hx: w / 2, hz: d / 2, h, dynamic: false, mass: 15, pen: 0.9, brk: null, castShadow: true });
}
export function buildPane(rng, w, h) {
  const k = new Kit(rng);
  const g = k.m('glass', 0xdde8e4, { key: 'pane', opacity: 0.07 });
  k.box(g, 0, h / 2, 0, w, h, 0.006, { r: 0 });
  k.cbox(0, h / 2, 0, w / 2, h / 2, 0.004);
  return finish(k, {
    kind: 'pane', material: 'wood', surface: 'glass', hx: w / 2, hz: 0.003, h, dynamic: false, mass: w * h * 15, pen: 0.95, seeThrough: true, castShadow: false,
    brk: { material: 'glass', hp: 30 + w * h * 12, fracture: 'shatter', knock: 1500, pane: true },
  });
}

// =============================================================================================
// registry
// =============================================================================================
export const FURNITURE = {
  sofa: (r, o) => buildSofa(r, { seats: 3, ...o }),
  loveseat: (r, o) => buildSofa(r, { seats: 2, ...o }),
  armchair: (r, o) => buildSofa(r, { seats: 1, ...o }),
  coffeeTable: buildCoffeeTable,
  tvStand: buildTVStand,
  tv: buildTV,
  bookcase: buildBookcase,
  sideboard: buildSideboard,
  sideTable: buildSideTable,
  floorLamp: (r, o) => buildLamp(r, { type: 'floor', ...o }),
  tableLamp: (r, o) => buildLamp(r, { type: 'table', ...o }),
  plant: buildPlant,
  picture: buildPicture,
  mirror: (r, o) => buildPicture(r, { mirror: true, ...o }),
  diningTable: buildDiningTable,
  chair: buildChair,
  plate: (r, o) => buildTableware(r, { type: 'plate', ...o }),
  bowl: (r, o) => buildTableware(r, { type: 'bowl', ...o }),
  mug: (r, o) => buildTableware(r, { type: 'mug', ...o }),
  glass: (r, o) => buildTableware(r, { type: 'glass', ...o }),
  wine: (r, o) => buildTableware(r, { type: 'wine', ...o }),
  bottle: (r, o) => buildTableware(r, { type: 'bottle', ...o }),
  vase: (r, o) => buildTableware(r, { type: 'vase', ...o }),
  kitchenRun: buildKitchenRun,
  wallUnits: buildWallUnits,
  cooker: buildCooker,
  fridge: buildFridge,
  island: buildIsland,
  stool: buildStool,
  microwave: buildMicrowave,
  kettle: buildKettle,
  toaster: buildToaster,
  panRail: buildPanRail,
  bin: buildBin,
  wheelieBin: (r, o) => buildBin(r, { type: 'wheelie', ...o }),
  bed: buildBed,
  bedSingle: (r, o) => buildBed(r, { single: true, ...o }),
  bedside: buildBedside,
  wardrobe: buildWardrobe,
  drawers: buildDrawers,
  desk: buildDesk,
  monitor: buildMonitor,
  keyboard: buildKeyboard,
  officeChair: buildOfficeChair,
  filingCabinet: buildFilingCabinet,
  bath: buildBath,
  toilet: buildToilet,
  basin: buildBasin,
  mirrorCabinet: buildMirrorCabinet,
  shower: buildShower,
  washer: buildWasher,
  dryer: (r, o) => buildWasher(r, o),
  shelving: buildShelving,
  cardboardBox: buildCardboardBox,
  paintTin: buildPaintTin,
  workbench: buildWorkbench,
  engine: buildEngine,
  toolChest: buildToolChest,
  gasBottle: buildGasBottle,
  safe: buildSafe,
  console: buildConsole,
  coatStand: buildCoatStand,
  gardenTable: buildGardenTable,
  gardenChair: buildGardenChair,
  bbq: buildBBQ,
  planter: buildPlanter,
  shoeBench: buildShoeBench,
};

/** Build one furniture blueprint by kind name (seeded). */
export function furnitureBlueprint(kind, seed = 1, opts = {}) {
  const f = FURNITURE[kind];
  if (!f) throw new Error('furniture: unknown kind ' + kind);
  return f(mulberry32(seed), opts);
}

export { setFurnTextureAnisotropy };
export { furnish } from './furnish.js';
