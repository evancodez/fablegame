// Outdoor props for the yards round the house: family cars, a panel van, a garden shed, hedges,
// fence panels, a bench, a log store, a builder's skip, an air-conditioning condenser and a
// heating-oil tank. Everything is built here from code (geometry, textures), nothing is loaded.
//
// Every builder is (rng, opts) => blueprint for Props.add(bp, { x, z, yaw }):
//   one merged THREE.Mesh (a few materials), colliders that follow the shape, the footprint
//   (hx, hz, height) and the ballistic data (material, pen) + data.furn { kind, cover, stops }.
// Local frame: origin on the ground under the middle of the object, +Y up, +X = width,
// +Z = FRONT (vehicles: their nose; the shed: its door; long garden things run along X).
//
// Vehicles are lofted: a lower body (sills, wings, bonnet, bumpers) and a glasshouse (pillars,
// glass, roof) are each a grid of cross-sections along Z. Every quad of those grids is handed to
// a classifier that says which material it belongs to (paint, glass, black trim, lamp...), so
// shut lines, window frames and lamps land exactly on grid lines that were placed for them.
import * as THREE from 'three';
import { GB, makeMaterial } from './props.js';
import { mulberry32, fbm, WOOD_ROWS, WOOD_U_METRES } from './proptex.js';
import { Kit, mat4, rbox, lathe, cyl, disc, tube, addGeometry, clamp, rr, pick } from './geomkit.js';
import { furnMat } from './furnmat.js';

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const WHITE = [1, 1, 1];
const sstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const lerp = (a, b, t) => a + (b - a) * t;
const mulc = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const hexLin = (h) => {
  const c = new THREE.Color(h);
  return [c.r, c.g, c.b];
};

// =============================================================================================
// procedural textures (generated once, shared)
// =============================================================================================
function dataTex(data, w, h, { srgb = false, repeat = true } = {}) {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}
const c255 = (x) => (x < 0 ? 0 : x > 1 ? 255 : x * 255);
function put(d, i, r, g, b, a = 1) {
  d[i] = c255(r);
  d[i + 1] = c255(g);
  d[i + 2] = c255(b);
  d[i + 3] = c255(a);
}
function heightToNormal(hf, w, h, strength, wrap = true) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const ym = (wrap ? (y - 1 + h) % h : Math.max(0, y - 1)) * w;
    const yp = (wrap ? (y + 1) % h : Math.min(h - 1, y + 1)) * w;
    for (let x = 0; x < w; x++) {
      const xm = wrap ? (x - 1 + w) % w : Math.max(0, x - 1);
      const xp = wrap ? (x + 1) % w : Math.min(w - 1, x + 1);
      const dx = (hf[y * w + xp] - hf[y * w + xm]) * strength;
      const dy = (hf[yp + x] - hf[ym + x]) * strength;
      const il = 1 / Math.hypot(dx, dy, 1);
      const i = (y * w + x) * 4;
      data[i] = (-dx * il * 0.5 + 0.5) * 255;
      data[i + 1] = (-dy * il * 0.5 + 0.5) * 255;
      data[i + 2] = (il * 0.5 + 0.5) * 255;
      data[i + 3] = 255;
    }
  }
  return data;
}

// tyre: u = around the tyre (one repeat = 1/REPS of the circumference), v = across the profile
// (0..0.3 inner sidewall, 0.3..0.7 tread, 0.7..1 outer sidewall)
const TYRE_REPS = 8;
function makeTyreTex(W = 256, H = 256) {
  const n = W * H;
  const nz = fbm(W, H, 16, 16, 3, 4401);
  const hf = new Float32Array(n);
  const alb = new Uint8Array(n * 4);
  for (let y = 0; y < H; y++) {
    const v = (y + 0.5) / H;
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W;
      const i = y * W + x;
      let h = 0.5, k = 1;
      if (v > 0.3 && v < 0.7) {
        const t = (v - 0.3) / 0.4; // 0..1 across the tread
        // four circumferential grooves
        for (const g of [0.2, 0.4, 0.6, 0.8]) if (Math.abs(t - g) < 0.028) h = 0.05;
        // shoulder blocks: angled lateral grooves, 5 per repeat
        const sh = t < 0.2 ? 1 : t > 0.8 ? -1 : 0;
        if (sh) {
          const s = (u * 5 + t * 0.6 * sh) % 1;
          if (s < 0.12) h = 0.12;
        } else {
          // centre ribs: fine sipes
          const s = (u * 10 + (t > 0.5 ? 0.5 : 0) + t * 0.8) % 1;
          if (s < 0.05 && h > 0.2) h = 0.3;
        }
        k = h < 0.2 ? 0.55 : 1;
      } else {
        // sidewall: a rim protector rib near the bead, a fine band of ticks, faint radial texture
        const s = v < 0.5 ? v / 0.3 : (1 - v) / 0.3; // 0 at bead, 1 at the tread
        h = 0.5 + Math.sin(u * TAU * 60) * 0.015;
        if (s > 0.1 && s < 0.17) h = 0.75;
        if (s > 0.45 && s < 0.55 && (u * 24) % 1 < 0.5) h = 0.56;
        if (s > 0.8) h = 0.5 + (s - 0.8) * 0.4;
        k = 1.06 - s * 0.08;
      }
      h += (nz[i] - 0.5) * 0.04;
      hf[i] = h;
      const dust = v < 0.3 || v > 0.7 ? 0.012 * nz[i] : 0;
      const g = (0.045 + (nz[i] - 0.5) * 0.012) * k;
      put(alb, i * 4, g + dust * 1.3, g + dust, g + dust * 0.7);
    }
  }
  return { map: dataTex(alb, W, H, { srgb: true }), normalMap: dataTex(heightToNormal(hf, W, H, 3.5), W, H) };
}

// clipped hedge foliage: densely overlapping small leaves, dark gaps; tiles every HEDGE_TILE m
const HEDGE_TILE = 0.45;
function makeHedgeTex(S = 512, seed = 4507) {
  const rng = mulberry32(seed);
  const n = S * S;
  const hf = new Float32Array(n);
  const id = new Float32Array(n).fill(-1);
  const tone = new Float32Array(n);
  const vein = new Float32Array(n);
  const NL = 2600;
  for (let l = 0; l < NL; l++) {
    const cx = rng() * S, cy = rng() * S;
    const a = rng() * TAU, ca = Math.cos(a), sa = Math.sin(a);
    const L = 9 + rng() * 9, Wd = L * (0.42 + rng() * 0.12);
    const base = 0.25 + rng() * 0.75; // its height in the canopy
    const t = rng();
    const R = Math.ceil(L) + 1;
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        const lx = (dx * ca + dy * sa) / L, ly = (-dx * sa + dy * ca) / Wd; // leaf frame
        const e = lx * lx + ly * ly * (1 + 0.6 * lx); // egg shape
        if (e >= 1) continue;
        const px = ((Math.round(cx) + dx) % S + S) % S, py = ((Math.round(cy) + dy) % S + S) % S;
        const i = py * S + px;
        const h = base + Math.sqrt(1 - e) * 0.18 - lx * 0.05;
        if (h > hf[i]) {
          hf[i] = h;
          id[i] = l;
          tone[i] = t;
          vein[i] = Math.abs(ly) < 0.07 ? 1 : 0;
        }
      }
    }
  }
  const nz = fbm(S, S, 8, 8, 3, seed + 1);
  const alb = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    if (id[i] < 0) {
      hf[i] = 0;
      put(alb, i * 4, 0.02, 0.03, 0.015);
      continue;
    }
    const depth = sstep(0.15, 1.1, hf[i]); // deeper leaves are in shadow
    const k = (0.35 + depth * 0.75) * (0.85 + nz[i] * 0.3);
    const t = tone[i];
    let r = 0.09 + t * 0.06, g = 0.2 + t * 0.09, b = 0.05 + t * 0.025;
    if (t > 0.92) { r = 0.22; g = 0.26; b = 0.07; } // a few yellowed leaves
    if (vein[i]) { r *= 1.25; g *= 1.15; }
    put(alb, i * 4, r * k, g * k, b * k);
  }
  return { map: dataTex(alb, S, S, { srgb: true }), normalMap: dataTex(heightToNormal(hf, S, S, 2.2), S, S) };
}

// sprig card for the ragged top / ends of a hedge: leaves on short twigs, alpha cut-out
function makeSprigTex(S = 256, seed = 4603) {
  const rng = mulberry32(seed);
  const n = S * S;
  const d = new Uint8Array(n * 4);
  const hgt = new Float32Array(n).fill(-1);
  const stamp = (cx, cy, a, L, Wd, col) => {
    const ca = Math.cos(a), sa = Math.sin(a);
    const R = Math.ceil(L) + 1;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const px = Math.round(cx) + dx, py = Math.round(cy) + dy;
      if (px < 0 || py < 0 || px >= S || py >= S) continue;
      const lx = (dx * ca + dy * sa) / L, ly = (-dx * sa + dy * ca) / Wd;
      const e = lx * lx + ly * ly * (1 + 0.5 * lx);
      if (e >= 1) continue;
      const i = py * S + px;
      const h = Math.sqrt(1 - e) + rng() * 0.01;
      if (h + cy * 0.002 < hgt[i]) continue;
      hgt[i] = h + cy * 0.002;
      const k = 0.55 + 0.45 * h - lx * 0.12;
      put(d, i * 4, col[0] * k, col[1] * k, col[2] * k, 1);
    }
  };
  // twigs from the bottom edge fanning upward
  for (let tw = 0; tw < 7; tw++) {
    let x = S * (0.15 + 0.7 * rng()), y = S - 2;
    let a = -Math.PI / 2 + (rng() - 0.5) * 0.9;
    const len = S * (0.45 + rng() * 0.45);
    for (let s = 0; s < len; s += 2) {
      x += Math.cos(a) * 2;
      y += Math.sin(a) * 2;
      a += (rng() - 0.5) * 0.12;
      for (let w = -1; w <= 1; w++) {
        const px = Math.round(x + w), py = Math.round(y);
        if (px >= 0 && py >= 0 && px < S && py < S && hgt[py * S + px] < 0) put(d, (py * S + px) * 4, 0.12, 0.09, 0.06, 1);
      }
      if (s > 10 && rng() < 0.32) {
        const side = rng() < 0.5 ? -1 : 1;
        const t = rng();
        stamp(x + Math.cos(a + side * 1.2) * 8, y + Math.sin(a + side * 1.2) * 8, a + side * (0.7 + rng() * 0.5), 11 + rng() * 6, 5 + rng() * 2.5,
          [0.1 + t * 0.07, 0.22 + t * 0.1, 0.05 + t * 0.03]);
      }
    }
    const t = rng();
    stamp(x, y, a, 12, 5.5, [0.13 + t * 0.07, 0.27 + t * 0.08, 0.06]);
  }
  return { map: dataTex(d, S, S, { srgb: true, repeat: false }) };
}

// tree bark (log sides): vertical fissures; u across the log, v along it; tiles every 0.3 m
function makeBarkTex(S = 256, seed = 4703) {
  const n = S * S;
  const a = fbm(S, S, 12, 3, 4, seed, 0.55);
  const b = fbm(S, S, 32, 8, 3, seed + 1);
  const c = fbm(S, S, 4, 4, 3, seed + 2);
  const hf = new Float32Array(n);
  const alb = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const ridge = 1 - Math.abs(a[i] * 2 - 1);
    const h = Math.pow(ridge, 0.6) * 0.8 + b[i] * 0.2;
    hf[i] = h;
    const k = 0.45 + h * 0.6;
    const lichen = sstep(0.68, 0.8, c[i]) * 0.5;
    put(alb, i * 4, (0.24 + lichen * 0.1) * k, (0.2 + lichen * 0.16) * k, (0.15 + lichen * 0.02) * k);
  }
  return { map: dataTex(alb, S, S, { srgb: true }), normalMap: dataTex(heightToNormal(hf, S, S, 4), S, S) };
}

// sawn log end: growth rings, radial checks, darker sapwood rim; uv (0.5, 0.5) = the pith
function makeEndGrainTex(S = 256, seed = 4801) {
  const rng = mulberry32(seed);
  const n = S * S;
  const wob = fbm(S, S, 6, 6, 3, seed);
  const fine = fbm(S, S, 32, 32, 2, seed + 1);
  const hf = new Float32Array(n);
  const alb = new Uint8Array(n * 4);
  const checks = Array.from({ length: 5 }, () => [rng() * TAU, 0.4 + rng() * 0.5]);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x;
    const dx = (x + 0.5) / S - 0.5, dy = (y + 0.5) / S - 0.5;
    const r = Math.hypot(dx, dy) * 2 + (wob[i] - 0.5) * 0.06;
    const ang = Math.atan2(dy, dx);
    const ring = 0.5 + 0.5 * Math.cos(r * 70 + wob[i] * 3);
    let k = 0.78 + ring * 0.12 + (fine[i] - 0.5) * 0.1;
    let h = ring * 0.25 + fine[i] * 0.2;
    for (const [ca, cl] of checks) {
      let da = Math.abs(ang - ca);
      if (da > Math.PI) da = TAU - da;
      if (r < cl && da * r < 0.012) { k *= 0.4; h -= 0.4; }
    }
    // heart darker, sapwood paler, then the bark ring
    let rC = 0.74, gC = 0.6, bC = 0.42;
    if (r < 0.45) { rC = 0.66; gC = 0.5; bC = 0.34; }
    if (r > 0.9) { rC = 0.3; gC = 0.24; bC = 0.18; k = 0.7; h = 0.6; }
    const weather = 0.82 + fine[i] * 0.1;
    put(alb, i * 4, rC * k * weather, gC * k * weather, bC * k * weather);
    hf[i] = h;
  }
  return { map: dataTex(alb, S, S, { srgb: true, repeat: false }), normalMap: dataTex(heightToNormal(hf, S, S, 2.5, false), S, S, { repeat: false }) };
}

// fan guard of the condenser: concentric wire rings + radial wires (alpha), uv 0..1 over the disc
function makeFanGuardTex(S = 256) {
  const d = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = (x + 0.5) / S - 0.5, dy = (y + 0.5) / S - 0.5;
    const r = Math.hypot(dx, dy) * 2;
    const a = Math.atan2(dy, dx);
    let w = 0;
    if (r < 0.98) {
      const ringP = r * 15;
      if (Math.abs(ringP - Math.round(ringP)) < 0.11 && r > 0.12) w = 1;
      const nsp = r < 0.45 ? 8 : 16;
      const sp = (a / TAU) * nsp;
      if (Math.abs(sp - Math.round(sp)) * (TAU / nsp) * r * S * 0.5 < 0.9) w = 1;
      if (r < 0.12) w = 1; // badge-less centre plate
    }
    put(d, (y * S + x) * 4, 0.06, 0.06, 0.065, w);
  }
  return { map: dataTex(d, S, S, { srgb: true, repeat: false }) };
}

// black plastic grille mesh (car / van): hexagonal holes, dark; tiles every 0.12 m
function makeGrilleTex(S = 128) {
  const hf = new Float32Array(S * S);
  const alb = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = (x / S) * 4, v = (y / S) * 4 * 1.1547;
    const row = Math.floor(v);
    const uu = u + (row % 2) * 0.5;
    const fu = uu - Math.floor(uu) - 0.5, fv = v - row - 0.5;
    const e = Math.max(Math.abs(fu) * 1.0, Math.abs(fv) * 0.9 + Math.abs(fu) * 0.45);
    const hole = e < 0.36 ? 1 : 0;
    hf[y * S + x] = hole ? 0 : 1;
    const k = hole ? 0.004 : 0.03;
    put(alb, (y * S + x) * 4, k, k, k);
  }
  return { map: dataTex(alb, S, S, { srgb: true }), normalMap: dataTex(heightToNormal(hf, S, S, 2), S, S) };
}

const TEX = {};
const tex = (k, f) => TEX[k] || (TEX[k] = f());

// shared materials of this module (SurfaceFx clones them per prop)
const MATS = new Map();
function ownMat(key, make, marks) {
  let m = MATS.get(key);
  if (!m) {
    m = make();
    m.userData.marks = marks;
    m.name = 'yard:' + key;
    MATS.set(key, m);
  }
  return m;
}
const S = (o) => new THREE.MeshStandardMaterial({ vertexColors: true, ...o });

// =============================================================================================
// kit helpers
// =============================================================================================
/** A part of the kit with its own material (made by mk() once per key). */
function part(k, key, mk, tile = [1, 1], marks = 'concrete') {
  let p = k._byKey.get(key);
  if (!p) {
    p = { gb: new GB(), mat: ownMat(key, mk, marks), tile, type: key };
    k._byKey.set(key, p);
    k.parts.push(p);
  }
  return p;
}
/** A part with one of the yard-prop materials of props.js (per instance: it carries its own grime seed). */
function propPart(k, key, type, { tint = 0xffffff, grime, marks, tile = [1, 1] } = {}) {
  let p = k._byKey.get(key);
  if (!p) {
    const mat = makeMaterial(type, { tint, grime, rng: k.rng });
    mat.userData.marks = marks || (type === 'paint' ? 'sheet' : type === 'wood' ? 'wood' : type === 'burlap' ? 'fabric' : type === 'rubber' ? 'plastic' : 'concrete');
    p = { gb: new GB(), mat, tile, type: key };
    k._byKey.set(key, p);
    k.parts.push(p);
  }
  return p;
}

// move everything built so far (geometry and colliders) along z
function shiftKit(k, dz) {
  if (!dz) return;
  for (const p of k.parts) p.gb.translate(0, 0, dz);
  for (const c of k.colliders) {
    if (c.p) c.p[2] += dz;
    if (c.pts) for (let i = 2; i < c.pts.length; i += 3) c.pts[i] += dz;
  }
}

// add stations round wheel arches (zc +- R): every 12 degrees of the arch, plus a pair at each
// edge so the opening has vertical sides
function archStations(zs, zcs, R, step = 12) {
  const out = zs.slice();
  for (const zc of zcs) {
    for (let a = step; a < 180; a += step) out.push(zc + Math.cos(a * DEG) * R);
    for (const s of [-1, 1]) out.push(zc + s * (R + 0.0015), zc + s * (R - 0.0015));
  }
  out.sort((a, b) => a - b);
  const res = [];
  for (const z of out) if (!res.length || z - res[res.length - 1] > 0.002) res.push(z);
  return res;
}

// the blueprint (cf. furniture.js finish())
function finish(k, o) {
  const { mesh, colliders } = k.build({});
  let tris = 0;
  for (const g of [mesh.geometry]) tris += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
  return {
    kind: o.kind,
    material: o.material,
    surfaceType: o.surface || o.material,
    mesh,
    colliders,
    hx: o.hx,
    hz: o.hz,
    height: o.h,
    radius: 0,
    dynamic: false,
    mass: o.mass || 500,
    friction: o.friction ?? 0.7,
    restitution: 0.04,
    penetrable: (o.pen || 0) > 0,
    pen: o.pen || 0,
    castShadow: true,
    receiveShadow: true,
    data: { furn: { kind: o.kind, cover: o.cover || 'low', stops: !!o.stops }, yard: true, tris },
  };
}

// Map a board onto one row of the shared weathered-softwood texture (props.js 'wood'), grain along
// axis L. Returns a function for GB vertices: (x, y, z) of the board relative to its centre.
function woodBoard(gb, rng, cx, cy, cz, sx, sy, sz, L, o = {}) {
  const row = Math.floor(rng() * WOOD_ROWS) % WOOD_ROWS;
  const u0 = rng() * 4;
  const flip = rng() < 0.5 ? -1 : 1;
  const size = [sx, sy, sz];
  const v0 = gb.count;
  rbox(gb, 0, 0, 0, sx, sy, sz, { r: o.r ?? 0.003, seg: 1, col: o.col || WHITE, skip: o.skip });
  for (let i = v0; i < gb.count; i++) {
    const p = [gb.P[i * 3], gb.P[i * 3 + 1], gb.P[i * 3 + 2]];
    const n = [Math.abs(gb.N[i * 3]), Math.abs(gb.N[i * 3 + 1]), Math.abs(gb.N[i * 3 + 2])];
    const a = n[0] >= n[1] && n[0] >= n[2] ? 0 : n[1] >= n[2] ? 1 : 2;
    let u, v;
    if (a === L) {
      const b = (L + 1) % 3, d = (L + 2) % 3;
      u = u0 + (p[b] * 0.5) / WOOD_U_METRES;
      v = (row + 0.5 + clamp(p[d] / 0.125, -0.4, 0.4) * 0.5) / WOOD_ROWS;
    } else {
      const w = 3 - a - L;
      const frac = Math.min(1, size[w] / 0.125) * 0.97;
      u = u0 + (flip * p[L]) / WOOD_U_METRES;
      v = (row + 0.5 + clamp(p[w] / size[w], -0.5, 0.5) * frac) / WOOD_ROWS;
    }
    gb.U[i * 2] = u;
    gb.U[i * 2 + 1] = v;
  }
  if (o.m) {
    // move the board: build in a scratch builder and transform
    const t = new GB();
    t.P = gb.P.splice(v0 * 3);
    t.N = gb.N.splice(v0 * 3);
    t.U = gb.U.splice(v0 * 2);
    t.C = gb.C.splice(v0 * 3);
    const i0 = gb.I.findIndex((x) => x >= v0);
    t.I = (i0 >= 0 ? gb.I.splice(i0) : []).map((x) => x - v0);
    gb.add(t, o.m); // (o.m carries the position)
  } else {
    for (let i = v0; i < gb.count; i++) {
      gb.P[i * 3] += cx;
      gb.P[i * 3 + 1] += cy;
      gb.P[i * 3 + 2] += cz;
    }
  }
}

// a rounded box moved by a matrix (rotation about its own centre at (cx, cy, cz))
function rboxM(gb, cx, cy, cz, sx, sy, sz, rx, ry, rz, o = {}) {
  rbox(gb, 0, 0, 0, sx, sy, sz, { ...o, m: mat4(cx, cy, cz, rx, ry, rz) });
}

// Monotone cubic through [[x, y], ...] (any order); clamps outside the range.
function curve(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0]);
  const n = p.length, xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
  const d = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h;
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

// =============================================================================================
// loft: a grid of half cross-sections (x >= 0) along z, mirrored to the other side
// =============================================================================================
// secFn(z, i) -> [[x, y], ...] from the bottom (or open lower edge) at x = 0 / the side, up and
// over to the top at x = 0. All sections have the same number of points.
function loft(zs, secFn) {
  const ns = zs.length;
  const P = zs.map((z, i) => secFn(z, i).map(([x, y]) => [x, y, z]));
  return loftNormals({ P, N: null, ns, nk: P[0].length, zs });
}
function loftNormals(L) {
  const { P, ns, nk } = L;
  const N = [];
  for (let i = 0; i < ns; i++) {
    const row = [];
    for (let k = 0; k < nk; k++) {
      const a = P[Math.min(ns - 1, i + 1)][k], b = P[Math.max(0, i - 1)][k];
      const c = P[i][Math.min(nk - 1, k + 1)], d = P[i][Math.max(0, k - 1)];
      const ds = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dk = [c[0] - d[0], c[1] - d[1], c[2] - d[2]];
      // n = dk x ds (outward for sections running bottom -> top and stations running -z -> +z)
      let nx = dk[1] * ds[2] - dk[2] * ds[1], ny = dk[2] * ds[0] - dk[0] * ds[2], nz = dk[0] * ds[1] - dk[1] * ds[0];
      let l = Math.hypot(nx, ny, nz);
      if (l < 1e-12) {
        nx = 0; ny = k > nk / 2 ? 1 : -1; nz = 0; l = 1;
      }
      row.push([nx / l, ny / l, nz / l]);
    }
    N.push(row);
  }
  // a station shrunk to the centre line (the closed nose / tail): its normals face straight out
  for (const i of [0, ns - 1]) {
    if (P[i].every((p) => Math.abs(p[0]) < 1e-4)) {
      const dz = i === 0 ? -1 : 1;
      for (let k = 0; k < nk; k++) {
        const nb = N[i === 0 ? 1 : ns - 2][k];
        // keep a little of the neighbour's up / down tilt at the top and bottom edges
        const t = [0, nb[1] * 0.5, dz];
        const l = Math.hypot(t[1], t[2]);
        N[i][k] = [0, t[1] / l, t[2] / l];
      }
    }
  }
  L.N = N;
  return L;
}

// Emit the loft's quads. cls(i, k, cx, cy, cz, side) -> null (skip) or { p: part, col: [r,g,b] |
// fn(x,y,z), inset (m, along -normal), innerPart / innerCol / inner: also emit a reversed copy
// this far inside (the glasshouse seen from inside) }. Called once per side (side = +1 / -1,
// cx already mirrored).
function emitLoft(L, cls, mirror = true) {
  const { P, N, ns, nk } = L;
  for (let i = 0; i < ns - 1; i++) {
    for (let k = 0; k < nk - 1; k++) {
      const q = [P[i][k], P[i + 1][k], P[i + 1][k + 1], P[i][k + 1]];
      const qn = [N[i][k], N[i + 1][k], N[i + 1][k + 1], N[i][k + 1]];
      const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4, cz = (q[0][2] + q[1][2] + q[2][2] + q[3][2]) / 4;
      // uv: project along the quad's main axis, in metres / tile
      const an = [Math.abs(qn[0][0] + qn[2][0]), Math.abs(qn[0][1] + qn[2][1]), Math.abs(qn[0][2] + qn[2][2])];
      const ax = an[0] >= an[1] && an[0] >= an[2] ? 0 : an[1] >= an[2] ? 1 : 2;
      for (const sd of mirror ? [1, -1] : [1]) {
        const c = cls(i, k, cx * sd, cy, cz, sd);
        if (!c) continue;
        for (const layer of c.innerPart ? [false, true] : [false]) {
          const p = layer ? c.innerPart : c.p;
          const tile = p.tile || [1, 1];
          const off = layer ? -(c.inner || 0.012) : -(c.inset || 0);
          const ids = [];
          for (let j = 0; j < 4; j++) {
            const n = qn[j];
            const x = (q[j][0] + n[0] * off) * sd, y = q[j][1] + n[1] * off, z = q[j][2] + n[2] * off;
            const nn = layer ? [-n[0] * sd, -n[1], -n[2]] : [n[0] * sd, n[1], n[2]];
            const uv = ax === 0 ? [z, y] : ax === 1 ? [x, z] : [x, y];
            const colSrc = layer ? c.innerCol || WHITE : c.col || WHITE;
            const col = typeof colSrc === 'function' ? colSrc(x, y, z) : colSrc;
            ids.push(p.gb.v(x, y, z, nn[0], nn[1], nn[2], uv[0] / tile[0], uv[1] / tile[1], col));
          }
          p.gb.quadN(ids[0], ids[1], ids[2], ids[3]);
        }
      }
    }
  }
}

// stations along z: dense at the two ends (so the plan-view rounding closes smoothly), dense in
// the given zones [z0, z1, step], plain `step` elsewhere, plus exact cuts (each becomes a pair of
// stations `gap` apart, for shut lines)
function stations(zR, zF, step, zones = [], cuts = [], gap = 0.006, DR = 1, DF = 1) {
  const ENDS = [0, 0.0015, 0.005, 0.011, 0.02, 0.032, 0.048, 0.07, 0.1, 0.14, 0.19, 0.25];
  const zs = [];
  for (const d of ENDS) {
    if (d <= DR) zs.push(zR + d);
    if (d <= DF) zs.push(zF - d);
  }
  const lo = zR + 0.25, hi = zF - 0.25;
  for (let z = lo; z < hi; z += step) zs.push(z);
  for (const [a, b, s] of zones) for (let z = a; z <= b + 1e-9; z += s) if (z > zR && z < zF) zs.push(z);
  zs.sort((a, b) => a - b);
  const out = [];
  for (const z of zs) if (!out.length || z - out[out.length - 1] > 0.004) out.push(z);
  // the cuts: drop stations closer than 8 mm, then add the pair
  let res = out;
  for (const c of cuts) {
    res = res.filter((z) => Math.abs(z - c) > 0.008);
    res.push(c - gap / 2, c + gap / 2);
  }
  return res.sort((a, b) => a - b);
}

// plan view: half width factor at z (1 along the middle, 0 at the ends); the corners are
// superellipse quadrants DR / DF long (in z) with exponents pR / pF (2 = elliptic, big = square)
function planFn(zR, zF, pR, pF, DR, DF) {
  return (z) => {
    const front = z >= (zR + zF) / 2;
    const d = front ? zF - z : z - zR, D = front ? DF : DR, p = front ? pF : pR;
    if (d <= 0) return 0;
    if (d >= D) return 1;
    return Math.pow(1 - Math.pow((D - d) / D, p), 1 / p);
  };
}

// Half section of a lower body: flat bottom, rounded bottom corner (rb), side (rows at the given
// fractions), rounded shoulder (rt), crowned top. tumble(y, x) moves the side in / out.
// Returned quad rows: 0 bottom, 1..3 bottom corner, 4..4+F-1 side, then 3 shoulder rows, then the top.
const LOWER_SIDE = [0, 0.25, 0.42, 0.47, 0.475, 0.62, 0.8, 1];
const LOWER_TOP = [0.86, 0.853, 0.6, 0.3, 0];
function lowerSection(W, yb, yt, rb, rt, crown, tumble, side = LOWER_SIDE, top = LOWER_TOP) {
  const H = Math.max(1e-4, yt - yb);
  rb = Math.min(rb, W * 0.95, H * 0.45);
  rt = Math.min(rt, W * 0.95, H * 0.45);
  const ytop = (x) => yt - crown * (W > 1e-6 ? (x / W) ** 2 : 0);
  const pts = [];
  pts.push([0, yb], [W - rb, yb]);
  for (const a of [-60, -30, 0]) pts.push([W - rb + rb * Math.cos(a * DEG), yb + rb + rb * Math.sin(a * DEG)]);
  const ys0 = yb + rb, ys1 = ytop(W - rt) - rt;
  for (let j = 1; j < side.length; j++) pts.push([W, ys0 + (Math.max(ys0, ys1) - ys0) * side[j]]);
  const cyS = Math.max(ys0, ys1);
  for (const a of [30, 60, 90]) pts.push([W - rt + rt * Math.cos(a * DEG), cyS + rt * Math.sin(a * DEG)]);
  for (const f of top) pts.push([(W - rt) * f, ytop((W - rt) * f)]);
  return pts.map(([x, y]) => [Math.max(0, x * tumble(y, x)), y]);
}

// Half section of a glasshouse: side from the belt (x = Wb at yb) leaning in to the rail, rounded
// rail (rc), crowned roof up to the centre at yb + B. rows: SIDE.length-1 side rows, 4 rail rows, roof rows.
const CAB_SIDE = [0, 0.06, 0.25, 0.5, 0.75, 0.93, 1];
const CAB_ROOF = [1, 0.97, 0.75, 0.5, 0.25, 0];
function cabinSection(Wb, yb, B, lean, rcMax = 0.075, crownMax = 0.025, side = CAB_SIDE, roof = CAB_ROOF) {
  B = Math.max(0, B);
  const rc = Math.min(rcMax, 0.45 * B), crown = Math.min(crownMax, 0.15 * B);
  const hs = B - rc - crown;
  const Wr = Math.max(0.05, Wb - lean * hs);
  const pts = [];
  for (const f of side) pts.push([Wb + (Wr - Wb) * f, yb + hs * f]);
  for (const a of [22.5, 45, 67.5, 90]) pts.push([Wr - rc + rc * Math.cos(a * DEG), yb + hs + rc * Math.sin(a * DEG)]);
  const X = Wr - rc;
  for (let j = 1; j < roof.length; j++) {
    const x = X * roof[j];
    pts.push([x, yb + hs + rc + crown * (1 - (X > 1e-6 ? (x / X) ** 2 : 0))]);
  }
  return pts;
}

// =============================================================================================
// wheels
// =============================================================================================
// surface of revolution about +X: prof [[axial, radius, v, hard?], ...]; normals face out of the
// profile's left side (going +axial at a constant radius faces outward)
function revolveX(gb, prof, segs, o = {}) {
  const col = o.col || WHITE, reps = o.reps || 1, a0 = o.a0 || 0;
  const n = prof.length;
  const sn = [];
  for (let i = 0; i < n - 1; i++) {
    const da = prof[i + 1][0] - prof[i][0], dr = prof[i + 1][1] - prof[i][1];
    const l = Math.hypot(da, dr) || 1e-9;
    sn.push([-dr / l, da / l]);
  }
  const rows = [];
  for (let i = 0; i < n - 1; i++) {
    for (const e of [0, 1]) {
      const j = i + e;
      let na, nr;
      if (!prof[j][3] && j > 0 && j < n - 1) {
        na = sn[j - 1][0] + sn[j][0];
        nr = sn[j - 1][1] + sn[j][1];
        const l = Math.hypot(na, nr) || 1;
        na /= l;
        nr /= l;
      } else [na, nr] = sn[i];
      const row = [];
      const cc = typeof col === 'function' ? col(prof[j]) : col;
      for (let k = 0; k <= segs; k++) {
        const th = a0 + (k / segs) * TAU, c = Math.cos(th), s = Math.sin(th);
        const R = prof[j][1];
        row.push(gb.v(prof[j][0], R * c, R * s, na, nr * c, nr * s, (k / segs) * reps, prof[j][2] ?? j / (n - 1), cc));
      }
      rows.push(row);
    }
  }
  for (let i = 0; i < rows.length; i += 2) {
    const A = rows[i], B = rows[i + 1];
    for (let k = 0; k < segs; k++) gb.quadN(A[k], B[k], B[k + 1], A[k + 1]);
  }
}

// flat ring / disc facing +X (dir 1) or -X at axial a
function ringX(gb, a, r0, r1, segs, dir = 1, col = WHITE) {
  const base = gb.count;
  for (let k = 0; k <= segs; k++) {
    const th = (k / segs) * TAU, c = Math.cos(th), s = Math.sin(th);
    gb.v(a, r0 * c, r0 * s, dir, 0, 0, 0.5 + c * 0.5 * (r0 / r1), 0.5 + s * 0.5 * (r0 / r1), col);
    gb.v(a, r1 * c, r1 * s, dir, 0, 0, 0.5 + c * 0.5, 0.5 + s * 0.5, col);
  }
  for (let k = 0; k < segs; k++) gb.quadN(base + k * 2, base + k * 2 + 1, base + k * 2 + 3, base + k * 2 + 2);
}

function tyreMat() {
  return ownMat('tyre', () => {
    const t = tex('tyre', makeTyreTex);
    const m = S({ map: t.map, normalMap: t.normalMap, roughness: 0.88, metalness: 0 });
    m.normalScale.set(1.2, 1.2);
    return m;
  }, 'plastic');
}

/**
 * One wheel with its axis along X, outer face towards +X, centred on the origin; moved into
 * place by m. o: { R tyre radius, w tread width, rimR, style 'alloy' | 'steel', spokes, rimCol }
 */
function buildWheel(k, m, o) {
  const tyre = part(k, 'tyre', tyreMat, [1, 1], 'plastic');
  const rim = k.m('brushed', 0xffffff);
  const R = o.R, w = o.w, rr0 = o.rimR, hw = w / 2;
  const seg = o.segs || 28, rseg = o.rimSegs || 24;
  const t = new GB(), r = new GB();
  // tyre: inner bead -> inner sidewall -> tread -> outer sidewall -> outer bead
  revolveX(t, [
    [-hw + 0.012, rr0 + 0.004, 0.0],
    [-hw - 0.004, rr0 + 0.05, 0.1],
    [-hw - 0.002, R - 0.045, 0.24],
    [-hw + 0.022, R - 0.004, 0.3],
    [-hw * 0.35, R, 0.43],
    [hw * 0.35, R, 0.57],
    [hw - 0.022, R - 0.004, 0.7],
    [hw - 0.002, R - 0.045, 0.76],
    [hw + 0.004, rr0 + 0.07, 0.86],
    [hw + 0.002, rr0 + 0.028, 0.95],
    [hw - 0.01, rr0 + 0.006, 1.0],
  ], seg, { reps: TYRE_REPS, col: [0.9, 0.9, 0.9] });
  const rc = o.rimCol || [0.75, 0.76, 0.78];
  const dark = [0.06, 0.06, 0.065];
  if (o.style === 'steel') {
    // pressed steel wheel: dished face with round vent holes (dark spots) and a plain centre cap
    revolveX(r, [
      [hw - 0.006, rr0 + 0.012, 0, true],
      [hw + 0.002, rr0 + 0.004, 0],
      [hw - 0.006, rr0 - 0.008, 0, true],
      [hw - 0.03, rr0 - 0.012, 0],
      [hw - 0.045, rr0 * 0.72, 0],
      [hw - 0.03, rr0 * 0.5, 0],
      [hw - 0.03, rr0 * 0.32, 0, true],
      [hw - 0.012, rr0 * 0.3, 0],
      [hw - 0.006, 0.0, 0],
    ], rseg, { col: (p) => (p[1] < rr0 * 0.33 ? mulc(rc, 1.1) : rc) });
    // barrel seen behind the face
    revolveX(r, [[hw - 0.03, rr0 - 0.012, 0], [-hw, rr0 - 0.012, 0]], rseg, { col: dark });
    const nh = o.holes || 8;
    for (let h = 0; h < nh; h++) {
      const a = (h / nh) * TAU + 0.2;
      const hr = rr0 * 0.62;
      const g = new GB();
      disc(g, 0, 0, 0, 0.022, { segs: 10, col: [0.015, 0.015, 0.015] });
      r.add(g, mat4(hw - 0.043 + 0.004, Math.cos(a) * hr, Math.sin(a) * hr, 0, 0, -Math.PI / 2));
    }
    for (let h = 0; h < 5; h++) {
      const a = (h / 5) * TAU;
      cyl(r, 0, 0, 0, 0.011, 0.012, { segs: 6, bottom: false, col: mulc(rc, 0.7), m: mat4(hw - 0.03, Math.cos(a) * 0.06, Math.sin(a) * 0.06, 0, 0, -Math.PI / 2) });
    }
  } else {
    // alloy: lip, dark barrel, spokes from a hub, brake disc + caliper behind
    revolveX(r, [
      [hw - 0.004, rr0 + 0.014, 0],
      [hw + 0.003, rr0 + 0.006, 0],
      [hw + 0.001, rr0 - 0.004, 0],
      [hw - 0.012, rr0 - 0.012, 0, true],
      [-hw, rr0 - 0.014, 0],
    ], rseg, { col: (p) => (p[0] < hw - 0.013 ? dark : rc) });
    const ns = o.spokes || 5;
    const hubA = hw - 0.055, rimA = hw - 0.016;
    for (let s = 0; s < ns; s++) {
      const a = (s / ns) * TAU;
      for (const twin of o.twin ? [-0.09, 0.09] : [0]) {
        const g = new GB();
        rbox(g, 0, 0, 0, 0.026, rr0 - 0.06, 0.036, { r: 0 , col: rc });
        // taper: narrower towards the rim, dished: the rim end sits further out
        for (let i = 0; i < g.count; i++) {
          const y = g.P[i * 3 + 1] / (rr0 - 0.06) + 0.5; // 0 hub .. 1 rim
          g.P[i * 3 + 2] *= 1 - 0.35 * y;
          g.P[i * 3] += lerp(hubA, rimA, y) - 0.0;
        }
        r.add(g, new THREE.Matrix4().makeRotationX(a + twin).multiply(new THREE.Matrix4().makeTranslation(0, (rr0 - 0.06) / 2 + 0.05, 0)));
      }
    }
    revolveX(r, [[hubA - 0.01, 0.075, 0], [hubA + 0.008, 0.068, 0], [hubA + 0.016, 0.045, 0], [hubA + 0.02, 0.0, 0]], 16, { col: rc });
    for (let h = 0; h < 5; h++) {
      const a = (h / 5) * TAU + TAU / 10;
      cyl(r, 0, 0, 0, 0.009, 0.01, { segs: 6, bottom: false, col: mulc(rc, 0.8), m: mat4(hubA + 0.012, Math.cos(a) * 0.052, Math.sin(a) * 0.052, 0, 0, -Math.PI / 2) });
    }
    // brake disc (dark steel, a polished ring) and caliper
    revolveX(r, [[-0.006, rr0 - 0.045, 0], [0.004, rr0 - 0.045, 0, true], [0.004, 0.06, 0, true], [-0.01, 0.0, 0]], 20, { col: (p) => (p[1] > 0.1 ? [0.32, 0.31, 0.3] : [0.12, 0.12, 0.12]) });
    // caliper behind the disc, top rear
    const cal = new GB();
    rbox(cal, 0, 0, 0, 0.05, 0.1, 0.06, { r: 0, col: [0.07, 0.07, 0.075] });
    r.add(cal, mat4(-0.012, Math.cos(2.2) * (rr0 - 0.07), Math.sin(2.2) * (rr0 - 0.07), 2.2 - Math.PI / 2, 0, 0));
  }
  tyre.gb.add(t, m);
  rim.gb.add(r, m);
}

// arch liner plate: a dark wall inboard of a wheel, following the arch (in the y-z plane at x)
function archLiner(gb, x, zc, acy, R, yb, col, th = 0.012) {
  const n = 14;
  const outline = [[zc + R, yb]];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI;
    outline.push([zc + Math.cos(a) * R, acy + Math.sin(a) * R]);
  }
  outline.push([zc - R, yb]);
  // shape in (-z, y), extruded along its +z; a quarter turn about Y makes that our +x
  const shape = new THREE.Shape(outline.map((p) => new THREE.Vector2(-p[0], p[1])));
  const g = new THREE.ExtrudeGeometry(shape, { depth: th, bevelEnabled: false, curveSegments: 4 });
  g.applyMatrix4(new THREE.Matrix4().makeTranslation(x - th / 2, 0, 0).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2)));
  addGeometry(gb, g, { boxUV: true, col });
  g.dispose();
}

// A grid patch over a parametric surface P(u, v) (u, v in 0..1), lifted `off` along its normal
// (which faces away from the object's middle). col(i, j, nu, nv) -> { col, p? (another part) }.
function surfPatch(gb, P, nu, nv, off, col) {
  const du = 1e-3, dv = 1e-3;
  const grid = [];
  for (let j = 0; j <= nv; j++) {
    const row = [];
    for (let i = 0; i <= nu; i++) {
      const u = i / nu, v = j / nv;
      const p = P(u, v);
      const a = P(Math.min(1, u + du), v), b = P(Math.max(0, u - du), v);
      const c = P(u, Math.min(1, v + dv)), d = P(u, Math.max(0, v - dv));
      const tu = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], tv = [c[0] - d[0], c[1] - d[1], c[2] - d[2]];
      let n = [tu[1] * tv[2] - tu[2] * tv[1], tu[2] * tv[0] - tu[0] * tv[2], tu[0] * tv[1] - tu[1] * tv[0]];
      const l = Math.hypot(n[0], n[1], n[2]) || 1;
      n = n.map((x) => x / l);
      if (n[0] * p[0] + n[2] * p[2] < 0) n = n.map((x) => -x);
      row.push([p[0] + n[0] * off, p[1] + n[1] * off, p[2] + n[2] * off, n]);
    }
    grid.push(row);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const c = col(i, j, nu, nv);
    const g = c.p ? c.p.gb : gb;
    const ids = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map(([a, b]) => {
      const q = grid[b][a];
      return g.v(q[0], q[1], q[2], q[3][0], q[3][1], q[3][2], a / nu, b / nv, c.col || WHITE);
    });
    g.quadN(ids[0], ids[1], ids[2], ids[3]);
  }
}

// =============================================================================================
// CAR
// =============================================================================================
const CAR_PAINTS = [0xa9adb2, 0x3d4247, 0xe6e6e2, 0x16181b, 0x1f3354, 0x7c1616, 0x2f4a3b, 0x8a7a62, 0x5e6a74, 0x9a2f1c];

function carGlass() {
  return ownMat('carglass', () => S({ color: 0x0d1216, roughness: 0.14, metalness: 0, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false, envMapIntensity: 1.1 }), 'glass');
}
function lampMat() {
  // lenses: clear-ish plastic; vertex colours make them red / amber / clear; the faintest glow
  return ownMat('lamp', () => S({ color: 0xffffff, roughness: 0.22, metalness: 0.35, emissive: 0x0b0503, emissiveIntensity: 1 }), 'plastic');
}
function trimMat() {
  return ownMat('trim', () => {
    const t = tex('grille', makeGrilleTex);
    return S({ color: 0xffffff, roughness: 0.62, metalness: 0, normalMap: t.normalMap, normalScale: new THREE.Vector2(0.15, 0.15) });
  }, 'plastic');
}

/**
 * Five-door family car. opts: { color (hex), kind: 'hatch' | 'estate' }
 */
export function buildCar(rng, o = {}) {
  const k = new Kit(rng);
  const estate = o.kind === 'estate';
  const color = o.color ?? pick(rng, CAR_PAINTS);
  const paint = k.m('enamel', color, { rough: 0.37, key: 'carpaint' });
  const glass = part(k, 'carglass', carGlass, [1, 1], 'glass');
  const trim = k.m('plastic', 0xffffff, { rough: 0.62, key: 'yardtrim' });
  const lamp = part(k, 'lamp', lampMat, [1, 1], 'plastic');

  // ---- dimensions
  const L = estate ? 4.52 : 4.3;
  const zF = 2.15, zR = zF - L;
  const W0 = 0.89;
  const zf = 1.27, zr = estate ? -1.36 : -1.35; // axles
  const WR = 0.315, track = 0.765; // wheel radius, half track
  const AR = 0.37, acy = 0.335; // arch radius, arch centre height
  const plan = planFn(zR, zF, 3, 2.8, 0.3, 0.38);
  const ybSill = curve([[zF, 0.34], [zF - 0.05, 0.28], [zF - 0.2, 0.245], [zF - 0.55, 0.225], [0.9, 0.19], [-0.9, 0.19], [zR + 0.6, 0.235], [zR + 0.25, 0.27], [zR + 0.04, 0.33], [zR, 0.38]]);
  const archY = (z) => {
    let y = -1;
    for (const zc of [zf, zr]) {
      const d = Math.abs(z - zc);
      if (d < AR) y = Math.max(y, acy + Math.sqrt(AR * AR - d * d));
    }
    return y;
  };
  const yb = (z) => Math.max(ybSill(z), archY(z));
  const zS0 = 0.8; // windscreen base
  const zTail = estate ? zR + 0.2 : zR + 0.13; // bottom of the rear screen
  const ytC = curve(estate
    ? [[zF, 0.64], [zF - 0.05, 0.71], [zF - 0.15, 0.75], [1.5, 0.82], [1.0, 0.885], [zS0, 0.91], [0, 0.935], [-1.0, 0.96], [-1.8, 0.985], [zR + 0.18, 0.99], [zR + 0.06, 0.96], [zR, 0.91]]
    : [[zF, 0.64], [zF - 0.05, 0.71], [zF - 0.15, 0.75], [1.5, 0.82], [1.0, 0.885], [zS0, 0.91], [0, 0.935], [-1.0, 0.96], [-1.7, 0.985], [zR + 0.12, 0.985], [zR + 0.04, 0.955], [zR, 0.9]]);
  const yt = ytC;
  // bonnet crown, none along the cabin
  const crownF = (z) => 0.03 * sstep(zS0 - 0.05, zS0 + 0.25, z);
  const tumble = (y) => {
    const yW = 0.56;
    if (y > yW) return 1 - 0.05 * ((y - yW) / 0.4) ** 2;
    return 1 - 0.035 * ((yW - y) / 0.35) ** 2;
  };

  // ---- glasshouse profile: height of the roof centre line
  const zA = 0.02; // top of the windscreen
  const zT = estate ? -1.98 : -1.5; // top of the rear screen
  const ycC = curve(estate
    ? [[zS0, 0.915], [0.6, 1.065], [0.35, 1.24], [0.12, 1.385], [-0.12, 1.455], [-0.7, 1.47], [-1.5, 1.462], [-1.9, 1.45], [-2.05, 1.40], [-2.15, 1.26], [-2.22, 1.11], [zTail, 0.99]]
    : [[zS0, 0.915], [0.6, 1.065], [0.35, 1.24], [0.12, 1.385], [-0.12, 1.455], [-0.7, 1.47], [-1.3, 1.455], [-1.52, 1.415], [-1.72, 1.29], [-1.9, 1.13], [zTail, 0.99]]);

  // ---- shut lines and lamp outlines (z of the cuts)
  const zDoorF = 0.76, zB = -0.33, zDoorR = -0.95, zBonnet = zF - 0.16;
  const cuts = [zDoorF, zB, zDoorR, zBonnet];
  const zs = archStations(stations(zR, zF, 0.24, [], cuts), [zf, zr], AR);

  const lowSec = (z) => {
    const W = W0 * plan(z);
    const inArch = archY(z) > ybSill(z);
    return lowerSection(W, yb(z), yt(z), inArch ? 0.03 : 0.075, 0.055, crownF(z), tumble);
  };
  const LB = loft(zs, lowSec);

  // dirt: darker and browner low down and round the arches
  const dirt = (x, y, z) => {
    let d = 1 - sstep(0.18, 0.55, y);
    for (const zc of [zf, zr]) d = Math.max(d, 0.6 * (1 - sstep(AR - 0.05, AR + 0.12, Math.hypot(z - zc, y - acy))));
    const k = 1 - 0.38 * d;
    return [k, k * 0.96, k * 0.88];
  };
  const DARK = [0.035, 0.035, 0.037], UNDER = [0.02, 0.02, 0.02];
  const PLATE_W = [0.85, 0.85, 0.82];
  const nSide = LOWER_SIDE.length - 1; // side rows: 4 .. 4+nSide-1
  const kTop0 = 4 + nSide + 3; // first top row
  const kTgRow = 4 + 3; // the thin side row at 47 % (tailgate bottom edge on the rear face)
  const isCut = (z, c) => Math.abs(z - c) < 0.0031;
  const inCabinZ = (z) => z < zS0 - 0.01 && z > zTail + 0.01;

  emitLoft(LB, (i, kk, x, y, z) => {
    const ax = Math.abs(x);
    // underside and the wheel tunnels
    if (kk < 2) return { p: trim, col: UNDER };
    if (kk < 3) return { p: trim, col: DARK };
    // the top of the lower body inside the glasshouse is the cabin floor / dash level
    if (kk >= kTop0 + 1 && inCabinZ(z)) return { p: trim, col: [0.05, 0.05, 0.052] };
    const front = z > zF - 0.32, rear = z < zR + 0.3;
    // lower valances: black plastic
    if ((front && y < 0.31) || (rear && y < 0.33)) return { p: trim, col: DARK };
    // shut lines: doors (side rows), bonnet (top rows), tailgate (rear face)
    const sideRow = kk >= 3 && kk < kTop0;
    if (sideRow && (isCut(z, zDoorF) || isCut(z, zB) || isCut(z, zDoorR)) && y > ybSill(z) + 0.02) return { p: trim, col: DARK, inset: 0.002 };
    if (kk === kTop0 + 1 && z > zS0 && z < zBonnet) return { p: trim, col: DARK, inset: 0.002 };
    if (kk >= kTop0 + 1 && isCut(z, zBonnet)) return { p: trim, col: DARK, inset: 0.002 };
    if (rear && z < zR + 0.06 && kk === kTgRow && ax < 0.5) return { p: trim, col: DARK, inset: 0.002 };
    return { p: paint, col: dirt };
  });

  // ---- glasshouse
  const nS = CAB_SIDE.length - 1, kRoof = nS + 4;
  const cabZs = [];
  {
    const cz = [zS0, 0.7, 0.62, zA, zB - 0.05, zB + 0.05, zDoorR - 0.22, zDoorR - 0.27, zT, zTail];
    if (estate) cz.push(-1.92, -1.3, -1.25);
    for (let z = zTail; z <= zS0 + 1e-9; z += 0.1) cz.push(z);
    for (let z = zS0; z > 0.1; z -= 0.05) cz.push(z);
    for (let z = zT; z > zTail; z -= 0.05) cz.push(z);
    cz.sort((a, b) => a - b);
    for (const z of cz) if (!cabZs.length || z - cabZs[cabZs.length - 1] > 0.01) cabZs.push(z);
  }
  const beltW = (z) => W0 * plan(z) * tumble(yt(z)) - 0.05;
  const CB = loft(cabZs, (z) => cabinSection(beltW(z), yt(z) - 0.006, ycC(z) - yt(z) + 0.006, 0.36));
  const ROOFCOL = WHITE, INNER = [0.16, 0.16, 0.165];
  const sideGlass = (z) => {
    if (z > 0.64) return 'trim'; // mirror sail
    if (z > zB + 0.05) return 'glass';
    if (z > zB - 0.05) return 'trim'; // B pillar
    if (z > zDoorR - 0.22) return 'glass';
    if (z > zDoorR - 0.27) return 'trim';
    if (estate) return z > -1.92 ? 'glass' : z > -1.98 ? 'trim' : 'paint';
    return 'paint';
  };
  emitLoft(CB, (i, kk, x, y, z) => {
    const inner = { innerPart: trim, innerCol: INNER, inner: 0.014 };
    if (kk >= kRoof) {
      if (z > zA) {
        // windscreen with a black frit band round its edge
        if (kk === kRoof || z > zS0 - 0.05 || z < zA + 0.04) return { p: trim, col: DARK, ...inner };
        return { p: glass, col: WHITE };
      }
      if (z < zT) {
        if (z < zTail + 0.04) return { p: paint, col: ROOFCOL, ...inner };
        if (kk === kRoof || z > zT - 0.04 || z < zTail + 0.08) return { p: trim, col: DARK, ...inner };
        return { p: glass, col: WHITE };
      }
      return { p: paint, col: ROOFCOL, ...(kk > kRoof + 1 ? {} : inner) };
    }
    if (kk >= nS) return { p: paint, col: ROOFCOL, ...inner }; // roof rail / A, C, D pillars
    const g = sideGlass(z);
    if (g === 'glass') {
      if (kk === 0) return { p: trim, col: DARK }; // belt seal
      if (kk === nS - 1) return { p: trim, col: DARK, ...inner }; // frame under the rail
      return { p: glass, col: WHITE };
    }
    if (g === 'trim') return { p: trim, col: DARK, ...inner };
    return { p: paint, col: ROOFCOL, ...inner };
  });

  // ---- wheels, arch liners
  for (const zc of [zf, zr]) for (const s of [-1, 1]) {
    buildWheel(k, mat4(s * track, WR, zc, 0, s > 0 ? 0 : Math.PI, 0), { R: WR, w: 0.205, rimR: 0.205, style: 'alloy', spokes: pick(rng, [5, 5, 6]), twin: rng() < 0.4, rimCol: pick(rng, [[0.78, 0.79, 0.8], [0.45, 0.46, 0.48], [0.7, 0.7, 0.7]]) });
    archLiner(trim.gb, s * (track - 0.16), zc, acy, AR + 0.005, 0.16, UNDER);
  }

  // ---- mirrors, handles, plates, wipers, exhaust
  for (const s of [-1, 1]) {
    const zm = 0.66, ym = yt(zm) + 0.08, xm = beltW(zm) + 0.04;
    // arm + housing (painted shell, black base) + a dark glass face looking back
    rboxM(trim.gb, s * (xm + 0.02), ym - 0.04, zm - 0.02, 0.07, 0.03, 0.09, 0, 0, 0, { r: 0.01, seg: 1, col: DARK });
    rboxM(paint.gb, s * (xm + 0.11), ym, zm - 0.03, 0.19, 0.105, 0.09, 0.0, s * 0.12, 0, { r: 0.035, seg: 1, tile: paint.tile });
    rboxM(trim.gb, s * (xm + 0.112), ym - 0.001, zm - 0.077, 0.165, 0.085, 0.01, 0, s * 0.12, 0, { r: 0.004, seg: 1, col: [0.12, 0.13, 0.14] });
    // door handles (body colour) with a dark recess behind
    for (const zh of [zB + 0.2, zDoorR + 0.16]) {
      const yh = yt(zh) - 0.085, xh = W0 * plan(zh) * tumble(yh);
      rboxM(trim.gb, s * (xh - 0.004), yh, zh, 0.012, 0.045, 0.15, 0, 0, 0, { r: 0, col: DARK });
      rboxM(paint.gb, s * (xh + 0.006), yh + 0.004, zh, 0.022, 0.032, 0.17, 0, 0, 0, { r: 0.01, seg: 1, tile: paint.tile });
    }
  }
  // number plates (blank): front on the bumper, rear on the tailgate
  rboxM(trim.gb, 0, 0.42, zF + 0.004, 0.52, 0.112, 0.012, 0, 0, 0, { r: 0.004, seg: 1, col: PLATE_W });
  rboxM(trim.gb, 0, 0.56, zR - 0.004, 0.52, 0.112, 0.012, 0, 0, 0, { r: 0.004, seg: 1, col: [0.75, 0.55, 0.04] });
  // wipers parked along the bottom of the windscreen
  for (const xw of [-0.38, 0.12]) {
    const zw = zS0 - 0.07, yw = ycC(zw) + 0.012;
    rboxM(trim.gb, xw + 0.25, yw, zw, 0.52, 0.012, 0.018, 0.0, 0.04, 0.0, { r: 0.004, seg: 1, col: DARK });
  }
  // exhaust tail pipe under the rear bumper (driver's side)
  k.tube(k.m('brushed', 0xffffff), [[-0.45, 0.24, zR + 0.32], [-0.45, 0.235, zR + 0.02]], 0.026, { radial: 10, segs: 2, col: [0.25, 0.24, 0.23] });
  // ---- lamps and grille: patches that follow the body surface a few millimetres proud of it
  // point on the lower body side / nose at height y and station z (valid below the shoulder)
  const sideX = (z, y) => W0 * plan(z) * tumble(y);
  const zAtX = (x, y, front) => {
    let a = front ? zF : zR, b = front ? zF - 0.6 : zR + 0.6;
    for (let it = 0; it < 30; it++) {
      const m = (a + b) / 2;
      if (sideX(m, y) < x) a = m;
      else b = m;
    }
    return (a + b) / 2;
  };
  const BEZEL = [0.02, 0.02, 0.022];
  for (const s of [1, -1]) {
    // headlamp: from the grille's end round the corner onto the wing
    const zIn = zAtX(0.39, 0.6, true), zOut = zF - 0.31;
    const head = (u, v) => {
      const z = lerp(zIn, zOut, u);
      const top = yt(z) - 0.068, bot = lerp(0.55, top - 0.06, u ** 1.4);
      const y = lerp(bot, top, v);
      return [s * sideX(z, y), y, z];
    };
    surfPatch(lamp.gb, head, 12, 4, 0.004, (i, j, nu, nv) => {
      if (j === 0 || j === nv - 1 || i === 0 || i === nu - 1) return { p: trim, col: BEZEL };
      if (i >= nu - 3) return { col: [0.6, 0.3, 0.04] }; // indicator
      if (j === 1) return { col: [0.75, 0.77, 0.8] }; // running-light strip
      return { col: [0.16, 0.17, 0.18] };
    });
    // projectors: chrome bowls behind the lens
    for (const u of [0.22, 0.48]) {
      const pc = head(u, 0.62), pn = head(u + 0.02, 0.62);
      const g = new GB();
      lathe(g, [[0.0, 0.0], [0.03, 0.0], [0.033, 0.005, true], [0.02, 0.009], [0.0, 0.011]], { segs: 12, col: [0.45, 0.47, 0.5] });
      let nx = pn[2] - pc[2], nz = -(pn[0] - pc[0]);
      if (nx * pc[0] + nz * pc[2] < 0) { nx = -nx; nz = -nz; }
      const nl = Math.hypot(nx, nz);
      nx /= nl;
      nz /= nl;
      lamp.gb.add(g, mat4(pc[0] + nx * 0.003, pc[1], pc[2] + nz * 0.003, Math.PI / 2, Math.atan2(nx, nz), 0));
    }
    // tail lamp: rear corner wrapping onto the side
    const zTi = zAtX(0.5, 0.8, false), zTo = zR + 0.2;
    surfPatch(lamp.gb, (u, v) => {
      const z = lerp(zTi, zTo, u);
      const y = lerp(0.64, Math.min(0.94, yt(z) - 0.065), v);
      return [s * sideX(z, y), y, z];
    }, 9, 5, 0.004, (i, j, nu, nv) => {
      if (j === 0 || j === nv - 1 || i === 0 || i === nu - 1) return { p: trim, col: BEZEL };
      if (i <= 1 && j <= 1) return { col: [0.7, 0.7, 0.72] }; // reversing light
      if (j === 2) return { col: [0.25, 0.012, 0.01] };
      return { col: [0.45, 0.025, 0.02] };
    });
  }
  // grille: dark recess with a frame and slats across; lower intake below the plate
  const grille = (x0, x1, y0, y1) => (u, v) => {
    const x = lerp(x0, x1, u), y = lerp(y0, y1, v);
    return [x, y, zAtX(Math.abs(x), y, true)];
  };
  surfPatch(trim.gb, grille(-0.37, 0.37, 0.46, 0.6), 10, 3, 0.003, (i, j, nu, nv) => ({ col: i === 0 || i === nu - 1 || j === 0 || j === nv - 1 ? [0.06, 0.06, 0.065] : [0.006, 0.006, 0.006] }));
  surfPatch(trim.gb, grille(-0.56, 0.56, 0.3, 0.385), 12, 2, 0.003, (i, j, nu, nv) => ({ col: i === 0 || i === nu - 1 ? [0.05, 0.05, 0.05] : [0.008, 0.008, 0.008] }));
  for (const ys of [0.5, 0.535, 0.57]) {
    const pts = [];
    for (let i = 0; i <= 8; i++) {
      const x = -0.34 + (0.68 * i) / 8;
      pts.push([x, ys, zAtX(Math.abs(x), ys, true) + 0.008]);
    }
    k.tube(trim, pts, 0.006, { radial: 4, segs: 12, col: [0.05, 0.05, 0.055] });
  }

  // ---- interior silhouettes: seats, dashboard, steering wheel (seen through the tinted glass)
  const fab = INNER;
  const yd = yt(0) - 0.01;
  for (const sx of [-1, 1]) {
    const xs = sx * 0.37;
    rboxM(trim.gb, xs, yd + 0.05, -0.5, 0.5, 0.5, 0.11, -0.2, 0, 0, { r: 0.05, seg: 1, col: fab });
    rboxM(trim.gb, xs, yd + 0.36, -0.56, 0.26, 0.16, 0.09, -0.15, 0, 0, { r: 0.04, seg: 1, col: fab });
  }
  rboxM(trim.gb, 0, yd + 0.02, -1.3, 1.3, 0.44, 0.12, -0.25, 0, 0, { r: 0.05, seg: 1, col: fab });
  for (const xh of [-0.45, 0.45]) rboxM(trim.gb, xh, yd + 0.29, -1.37, 0.24, 0.14, 0.08, -0.2, 0, 0, { r: 0.035, seg: 1, col: fab });
  rboxM(trim.gb, 0, yd + 0.05, 0.42, 1.45, 0.14, 0.45, 0, 0, 0, { r: 0.05, seg: 1, col: [0.03, 0.03, 0.032] });
  k.tube(trim, Array.from({ length: 13 }, (_, i) => {
    const a = (i / 12) * TAU;
    return [-0.37 + Math.cos(a) * 0.18, yd + 0.17 + Math.sin(a) * 0.18 * 0.94, 0.12 + Math.sin(a) * 0.18 * 0.34];
  }), 0.016, { radial: 5, segs: 16, col: [0.02, 0.02, 0.02], caps: false });
  if (!estate) rboxM(trim.gb, 0, yt(-1.7) + 0.012, -1.72, 1.4, 0.02, 0.5, 0, 0, 0, { r: 0, col: [0.05, 0.05, 0.05] });

  // ---- colliders: lower body hull, glasshouse hull, four wheels
  const hullLow = [], hullCab = [];
  for (let i = 0; i <= 16; i++) {
    const z = zR + 0.004 + ((L - 0.008) * i) / 16;
    const W = W0 * plan(z);
    if (W < 0.05) continue;
    const ybz = ybSill(z) + 0.01, ytz = yt(z);
    for (const s of [-1, 1]) {
      hullLow.push(s * (W - 0.06) * tumble(ybz), ybz, z);
      hullLow.push(s * W, Math.min(ytz - 0.06, 0.56), z);
      hullLow.push(s * W * tumble(ytz - 0.06), ytz - 0.06, z);
      hullLow.push(s * (W - 0.055) * tumble(ytz), ytz, z);
    }
  }
  for (const z of [zS0 - 0.01, 0.5, zA, -0.4, -1.0, zT, (zT + zTail) / 2, zTail + 0.01]) {
    const Wb = beltW(z), ybz = yt(z), B = ycC(z) - ybz;
    const sec = cabinSection(Wb, ybz, B, 0.36);
    for (const s of [-1, 1]) for (const kk of [0, nS, kRoof + 1]) hullCab.push(s * sec[kk][0], sec[kk][1], z);
    hullCab.push(0, ybz + B, z);
  }
  k.col({ s: 'hull', pts: hullLow });
  k.col({ s: 'hull', pts: hullCab });
  for (const zc of [zf, zr]) for (const s of [-1, 1]) k.cbox(s * track, WR, zc, 0.105, WR, WR * 0.97);
  const height = Math.max(...cabZs.map(ycC));
  shiftKit(k, -(zF + zR) / 2);
  return finish(k, { kind: estate ? 'carEstate' : 'car', material: 'metal', surface: 'metal', hx: W0, hz: L / 2, h: height, mass: 1300, pen: 0.3, cover: 'high', stops: false });
}

// =============================================================================================
// PANEL VAN
// =============================================================================================
const VAN_PAINTS = [0xe9e9e6, 0xe4e4e0, 0xdfe1e2, 0xb9bcbf, 0x1f2f4c, 0x8d1d16, 0x2c2e31];
const VAN_SIDE = [0, 0.3, 0.5, 0.53, 0.58, 0.61, 1];
const VAN_CAB_SIDE = [0, 0.3, 0.33, 0.4, 0.43, 0.7, 0.93, 1];

/** Panel van. opts: { color (hex) } */
export function buildVan(rng, o = {}) {
  const k = new Kit(rng);
  const color = o.color ?? pick(rng, VAN_PAINTS);
  const paint = k.m('enamel', color, { rough: 0.42, key: 'vanpaint' });
  const glass = part(k, 'carglass', carGlass, [1, 1], 'glass');
  const trim = k.m('plastic', 0xffffff, { rough: 0.62, key: 'yardtrim' });
  const lamp = part(k, 'lamp', lampMat, [1, 1], 'plastic');

  const L = 5.0, zF = L / 2, zR = -L / 2, W0 = 0.975;
  const zf = 1.62, zr = -1.43;
  const WR = 0.34, track = 0.835, AR = 0.4, acy = 0.37;
  const plan = planFn(zR, zF, 4, 2.6, 0.09, 0.36);
  const ybSill = curve([[zF, 0.42], [zF - 0.05, 0.35], [zF - 0.25, 0.31], [1.0, 0.28], [-0.9, 0.28], [zR + 0.35, 0.33], [zR + 0.05, 0.38], [zR, 0.42]]);
  const archY = (z) => {
    let y = -1;
    for (const zc of [zf, zr]) {
      const d = Math.abs(z - zc);
      if (d < AR) y = Math.max(y, acy + Math.sqrt(AR * AR - d * d));
    }
    return y;
  };
  const yb = (z) => Math.max(ybSill(z), archY(z));
  const zS0 = 1.62; // windscreen base
  const yt = curve([[zF, 0.86], [zF - 0.05, 0.94], [zF - 0.18, 1.0], [2.0, 1.06], [zS0, 1.12], [1.0, 1.13], [zR + 0.1, 1.13], [zR, 1.11]]);
  const crownF = (z) => 0.035 * sstep(zS0 - 0.05, zS0 + 0.2, z);
  const tumble = (y) => 1 - 0.03 * clamp((0.6 - y) / 0.35, 0, 1) ** 2;
  const zA = 1.04; // top of the windscreen
  const ycC = curve([[zS0, 1.125], [1.45, 1.36], [1.3, 1.6], [1.15, 1.8], [1.0, 1.93], [0.8, 1.985], [0.4, 2.0], [zR + 0.04, 2.0], [zR, 1.99]]);
  const zB = 0.6, zSlideF = 0.53, zSlideR = -0.78, zBonnet = zF - 0.12;
  const cuts = [zB, zSlideF, zSlideR, zBonnet];
  const zs = archStations(stations(zR, zF, 0.45, [], cuts, 0.006, 0.09, 0.36), [zf, zr], AR, 15);
  const SW = 0.007; // swage line relief
  const LB = loft(zs, (z) => {
    const W = W0 * plan(z);
    const inArch = archY(z) > ybSill(z);
    const pts = lowerSection(W, yb(z), yt(z), inArch ? 0.03 : 0.07, 0.03, crownF(z), tumble, VAN_SIDE);
    if (W > 0.3) for (const idx of [7, 8]) pts[idx][0] += SW * Math.min(1, (W - 0.3) / 0.2);
    return pts;
  });
  const DARK = [0.035, 0.035, 0.037], UNDER = [0.02, 0.02, 0.02];
  const dirt = (x, y, z) => {
    let d = 1 - sstep(0.22, 0.75, y);
    for (const zc of [zf, zr]) d = Math.max(d, 0.6 * (1 - sstep(AR - 0.05, AR + 0.14, Math.hypot(z - zc, y - acy))));
    const kk = 1 - 0.4 * d;
    return [kk, kk * 0.96, kk * 0.88];
  };
  const nSide = VAN_SIDE.length - 1, kTop0 = 4 + nSide + 3;
  const isCut = (z, c) => Math.abs(z - c) < 0.0031;
  const inCab = (z) => z < zS0 - 0.01;
  emitLoft(LB, (i, kk, x, y, z, sd) => {
    if (kk < 2) return { p: trim, col: UNDER };
    if (kk < 3) return { p: trim, col: DARK };
    if (kk >= kTop0 + 1 && inCab(z)) return { p: trim, col: [0.05, 0.05, 0.052] };
    const front = z > zF - 0.3, rear = z < zR + 0.12;
    if ((front && y < 0.5) || (rear && y < 0.52)) return { p: trim, col: DARK };
    const sideRow = kk >= 3 && kk < kTop0;
    if (sideRow && y > ybSill(z) + 0.02 && (isCut(z, zB) || (sd > 0 && (isCut(z, zSlideF) || isCut(z, zSlideR))))) return { p: trim, col: DARK, inset: 0.002 };
    if (kk === kTop0 + 1 && z > zS0 && z < zBonnet) return { p: trim, col: DARK, inset: 0.002 };
    if (kk >= kTop0 + 1 && isCut(z, zBonnet)) return { p: trim, col: DARK, inset: 0.002 };
    return { p: paint, col: dirt };
  });

  // ---- cab + load box: one glasshouse loft from the windscreen to the rear doors
  const cabZs = [];
  {
    const cz = [zS0, 1.45, zA, zB - 0.04, zB + 0.04, zSlideF, zSlideR];
    for (let z = zR + 0.15; z <= zS0; z += 0.32) cz.push(z);
    for (let z = zS0; z > 0.85; z -= 0.06) cz.push(z);
    for (const d of [0, 0.0015, 0.005, 0.011, 0.02, 0.032, 0.048, 0.07, 0.09]) cz.push(zR + d);
    cz.sort((a, b) => a - b);
    let res = [];
    for (const z of cz) if (!res.length || z - res[res.length - 1] > 0.0012) res.push(z);
    for (const c of [zB, zSlideF, zSlideR]) {
      res = res.filter((z) => Math.abs(z - c) > 0.008);
      res.push(c - 0.003, c + 0.003);
    }
    res.sort((a, b) => a - b);
    cabZs.push(...res);
  }
  const beltW = (z) => W0 * plan(z) * tumble(yt(z)) - 0.016;
  const CS = VAN_CAB_SIDE;
  const cabSec = (z) => {
    const W = beltW(z);
    const pts = cabinSection(W, yt(z) - 0.012, ycC(z) - yt(z) + 0.012, 0.06, 0.1, 0.03, CS);
    if (W > 0.3 && z < zB - 0.05) for (const idx of [2, 3]) pts[idx][0] += SW * Math.min(1, (W - 0.3) / 0.2);
    return pts;
  };
  const CB = loft(cabZs, cabSec);
  const nS = CS.length - 1, kRoof = nS + 4;
  const INNER = [0.16, 0.16, 0.165];
  emitLoft(CB, (i, kk, x, y, z, sd) => {
    const cab = z > zB - 0.06 && kk >= nS - 1;
    const inner = cab ? { innerPart: trim, innerCol: INNER, inner: 0.014 } : {};
    if (kk >= kRoof) {
      if (z > zA) {
        if (kk === kRoof || z > zS0 - 0.05 || z < zA + 0.04) return { p: trim, col: DARK, ...inner };
        return { p: glass, col: WHITE };
      }
      return { p: paint, col: WHITE, ...(kk > kRoof + 1 ? {} : inner) };
    }
    if (kk >= nS) return { p: paint, col: WHITE, ...inner };
    // cab door glass between the B pillar and the mirror sail, upper part of the side only
    const glassRow = kk >= 1 && kk < nS;
    if (z > zB + 0.04 && z < 1.42 && glassRow) {
      if (kk === 1 || kk === nS - 1) return { p: trim, col: DARK, ...inner };
      return { p: glass, col: WHITE };
    }
    if (z > 1.42 && glassRow) return { p: trim, col: DARK, ...inner };
    if (Math.abs(z - zB) < 0.04 && glassRow) return { p: trim, col: DARK, ...inner }; // B pillar
    if (sd > 0 && (Math.abs(z - zSlideF) < 0.0031 || Math.abs(z - zSlideR) < 0.0031)) return { p: trim, col: DARK, inset: 0.002 };
    if (Math.abs(z - zB) < 0.0031) return { p: trim, col: DARK, inset: 0.002, ...inner };
    return { p: paint, col: (xx, yy, zz) => dirt(xx, yy, zz), ...inner };
  });

  // ---- wheels (steel), arch liners
  for (const zc of [zf, zr]) for (const s of [-1, 1]) {
    buildWheel(k, mat4(s * track, WR, zc, 0, s > 0 ? 0 : Math.PI, 0), { R: WR, w: 0.215, rimR: 0.205, style: 'steel', segs: 24, rimSegs: 18, holes: 8, rimCol: pick(rng, [[0.32, 0.33, 0.34], [0.06, 0.06, 0.065], [0.55, 0.56, 0.57]]) });
    archLiner(trim.gb, s * (track - 0.17), zc, acy, AR + 0.005, 0.2, UNDER);
  }

  // ---- lamps, grille, bumpers
  const sideX = (z, y) => W0 * plan(z) * tumble(y);
  const zAtX = (x, y, front) => {
    let a = front ? zF : zR, b = front ? zF - 0.6 : zR + 0.4;
    for (let it = 0; it < 30; it++) {
      const m = (a + b) / 2;
      if (sideX(m, y) < x) a = m;
      else b = m;
    }
    return (a + b) / 2;
  };
  const BEZEL = [0.02, 0.02, 0.022];
  for (const s of [1, -1]) {
    const zIn = zAtX(0.45, 0.8, true), zOut = zF - 0.3;
    surfPatch(lamp.gb, (u, v) => {
      const z = lerp(zIn, zOut, u);
      const top = yt(z) - 0.05, bot = lerp(0.72, top - 0.1, u ** 1.3);
      const y = lerp(bot, top, v);
      return [s * sideX(z, y), y, z];
    }, 10, 4, 0.004, (i, j, nu, nv) => {
      if (j === 0 || j === nv - 1 || i === 0 || i === nu - 1) return { p: trim, col: BEZEL };
      if (i >= nu - 3) return { col: [0.6, 0.3, 0.04] };
      if (j === 1 && i < nu - 3) return { col: [0.7, 0.72, 0.75] };
      return { col: [0.17, 0.18, 0.19] };
    });
    // tall tail-light clusters in the rear corners, beside the doors
    surfPatch(lamp.gb, (u, v) => {
      const z = lerp(zAtX(0.86, 1.0, false), zR + 0.06, u);
      const y = lerp(0.62, 1.22, v);
      return [s * sideX(z, y), y, z];
    }, 3, 6, 0.004, (i, j, nu, nv) => {
      if (j === 0 || j === nv - 1 || i === 0 || i === nu - 1) return { p: trim, col: BEZEL };
      if (j === 2) return { col: [0.7, 0.7, 0.72] };
      if (j === 3) return { col: [0.6, 0.3, 0.04] };
      return { col: [0.45, 0.025, 0.02] };
    });
  }
  const grille = (x0, x1, y0, y1) => (u, v) => {
    const x = lerp(x0, x1, u), y = lerp(y0, y1, v);
    return [x, y, zAtX(Math.abs(x), y, true)];
  };
  surfPatch(trim.gb, grille(-0.44, 0.44, 0.68, 0.86), 10, 3, 0.003, (i, j, nu, nv) => ({ col: i === 0 || i === nu - 1 || j === 0 || j === nv - 1 ? [0.05, 0.05, 0.055] : [0.006, 0.006, 0.006] }));
  for (const ys of [0.72, 0.77, 0.82]) {
    const pts = [];
    for (let i = 0; i <= 8; i++) {
      const x = -0.41 + (0.82 * i) / 8;
      pts.push([x, ys, zAtX(Math.abs(x), ys, true) + 0.008]);
    }
    k.tube(trim, pts, 0.008, { radial: 4, segs: 12, col: [0.05, 0.05, 0.055] });
  }
  // number plates
  rboxM(trim.gb, 0, 0.42, zF + 0.004, 0.52, 0.112, 0.012, 0, 0, 0, { r: 0.004, seg: 1, col: [0.85, 0.85, 0.82] });
  // rear step bumper (black plastic) with a plate recess above it
  rboxM(trim.gb, 0, 0.42, zR + 0.02, 1.86, 0.2, 0.2, 0, 0, 0, { r: 0.03, seg: 1, col: DARK });
  rboxM(trim.gb, 0, 0.6, zR - 0.004, 0.52, 0.112, 0.012, 0, 0, 0, { r: 0.004, seg: 1, col: [0.75, 0.55, 0.04] });
  // rear doors: centre gap, top / bottom shut lines, handle, hinges
  rboxM(trim.gb, 0, 1.22, zR - 0.001, 0.008, 1.36, 0.004, 0, 0, 0, { r: 0, col: DARK });
  for (const yy of [0.54, 1.9]) rboxM(trim.gb, 0, yy, zR - 0.001, 1.0, 0.007, 0.004, 0, 0, 0, { r: 0, col: DARK });
  rboxM(trim.gb, 0.09, 1.05, zR - 0.012, 0.16, 0.04, 0.025, 0, 0, 0, { r: 0.008, seg: 1, col: DARK });
  for (const s of [-1, 1]) for (const yy of [0.75, 1.62]) rboxM(trim.gb, s * 0.78, yy, zR + 0.002, 0.1, 0.07, 0.03, 0, 0, 0, { r: 0.006, seg: 1, col: DARK });
  // sliding door: rear track cover along the nearside (+x), handle at its front edge
  {
    const yT = 1.33;
    const pts = [];
    for (let z = zSlideR - 0.02; z >= zR + 0.3; z -= 0.3) pts.push([sideX(z, yT) + 0.012, yT, z]);
    k.tube(trim, pts, 0.014, { radial: 6, segs: 8, col: DARK });
    rboxM(trim.gb, sideX(zSlideF - 0.12, 1.2) + 0.012, 1.2, zSlideF - 0.12, 0.022, 0.045, 0.17, 0, 0, 0, { r: 0.01, seg: 1, col: DARK });
    // cab door handles
    for (const s of [-1, 1]) rboxM(trim.gb, s * (sideX(zB + 0.2, 1.08) + 0.01), 1.08, zB + 0.2, 0.02, 0.04, 0.16, 0, 0, 0, { r: 0.01, seg: 1, col: DARK });
  }
  // big van mirrors on arms
  for (const s of [-1, 1]) {
    const zm = 1.42, ym = yt(zm) + 0.24, xm = beltW(zm) + 0.02;
    k.tube(trim, [[s * xm, ym - 0.18, zm], [s * (xm + 0.12), ym - 0.2, zm + 0.02], [s * (xm + 0.18), ym - 0.1, zm]], 0.012, { radial: 6, segs: 6, col: DARK });
    rboxM(trim.gb, s * (xm + 0.2), ym, zm, 0.14, 0.3, 0.07, 0, s * 0.1, 0, { r: 0.025, seg: 1, col: DARK });
    rboxM(trim.gb, s * (xm + 0.2), ym, zm - 0.037, 0.12, 0.27, 0.006, 0, s * 0.1, 0, { r: 0.002, seg: 1, col: [0.14, 0.15, 0.16] });
  }
  // roof ribs: following the roof section
  for (let z = 0.45; z > zR + 0.2; z -= 0.36) {
    const sec = cabSec(z);
    const pts = [];
    for (let j = kRoof; j < sec.length; j++) pts.push([sec[j][0], sec[j][1] + 0.004, z]);
    const all = pts.slice().reverse().map(([x, yy, zz]) => [-x, yy, zz]).concat(pts.slice(1));
    k.tube(paint, all, 0.014, { radial: 5, segs: 8 });
  }
  // cab interior: seats, dashboard, the bulkhead behind them
  const yd = yt(1.0);
  for (const sx of [-1, 0.45]) rboxM(trim.gb, sx * 0.5, yd + 0.15, 0.68, 0.5, 0.72, 0.12, -0.12, 0, 0, { r: 0.05, seg: 1, col: INNER });
  rboxM(trim.gb, 0, yd + 0.08, 1.2, 1.7, 0.2, 0.34, 0, 0, 0, { r: 0.06, seg: 1, col: [0.03, 0.03, 0.032] });
  rboxM(trim.gb, 0, (yd + 1.95) / 2, zB - 0.12, 1.8, 1.95 - yd, 0.02, 0, 0, 0, { r: 0, col: [0.08, 0.08, 0.08] });
  k.tube(trim, Array.from({ length: 13 }, (_, i) => {
    const a = (i / 12) * TAU;
    return [-0.5 + Math.cos(a) * 0.2, yd + 0.33 + Math.sin(a) * 0.2 * 0.85, 0.98 + Math.sin(a) * 0.2 * 0.5];
  }), 0.017, { radial: 5, segs: 16, col: [0.02, 0.02, 0.02], caps: false });

  // ---- colliders: lower body hull, box hull, wheels
  const hullLow = [], hullBox = [];
  for (let i = 0; i <= 14; i++) {
    const z = zR + 0.003 + ((L - 0.006) * i) / 14;
    const W = W0 * plan(z);
    if (W < 0.05) continue;
    const ybz = ybSill(z) + 0.01, ytz = yt(z);
    for (const s of [-1, 1]) {
      hullLow.push(s * (W - 0.05) * tumble(ybz), ybz, z, s * W, Math.min(0.75, ytz - 0.05), z, s * (W - 0.03), ytz, z);
    }
  }
  for (const z of [zS0 - 0.01, 1.45, 1.3, zA, 0.8, 0, -1.2, zR + 0.1, zR + 0.03, zR + 0.006]) {
    const sec = cabSec(z);
    for (const s of [-1, 1]) for (const kk of [0, nS, kRoof + 1]) hullBox.push(s * sec[kk][0], sec[kk][1], z);
    hullBox.push(0, sec[sec.length - 1][1], z);
  }
  k.col({ s: 'hull', pts: hullLow });
  k.col({ s: 'hull', pts: hullBox });
  for (const zc of [zf, zr]) for (const s of [-1, 1]) k.cbox(s * track, WR, zc, 0.11, WR, WR * 0.97);
  return finish(k, { kind: 'van', material: 'metal', surface: 'metal', hx: W0, hz: L / 2, h: 2.0, mass: 2000, pen: 0.3, cover: 'high', stops: false });
}

// =============================================================================================
// shared bits for the garden props
// =============================================================================================
// seeded 3-D value noise (smooth, ~1 per `cell` metres), -1..1
function noise3(rng, cell = 0.3) {
  const N = 256, perm = new Uint8Array(N * 2), val = new Float32Array(N);
  for (let i = 0; i < N; i++) { perm[i] = i; val[i] = rng() * 2 - 1; }
  for (let i = N - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = perm[i]; perm[i] = perm[j]; perm[j] = t;
  }
  for (let i = 0; i < N; i++) perm[N + i] = perm[i];
  const h = (x, y, z) => val[perm[(perm[(perm[x & 255] + y) & 255] + z) & 255]];
  const f = (t) => t * t * (3 - 2 * t);
  return (x, y, z) => {
    x /= cell; y /= cell; z /= cell;
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const u = f(x - xi), v = f(y - yi), w = f(z - zi);
    const l = (a, b, t) => a + (b - a) * t;
    return l(
      l(l(h(xi, yi, zi), h(xi + 1, yi, zi), u), l(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), u), v),
      l(l(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), u), l(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), u), v),
      w
    );
  };
}

// a flat quad a-b-c-d (outline order) with its own normal; uv projected along the main axis in m / tile
function quad4(gb, a, b, c, d, col = WHITE, tile = 1, flip = false) {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
  let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const l = Math.hypot(n[0], n[1], n[2]) || 1;
  n = n.map((x) => (flip ? -x : x) / l);
  const an = n.map(Math.abs);
  const ax = an[0] >= an[1] && an[0] >= an[2] ? 0 : an[1] >= an[2] ? 1 : 2;
  const ids = [a, b, c, d].map((p) => {
    const uv = ax === 0 ? [p[2], p[1]] : ax === 1 ? [p[0], p[2]] : [p[0], p[1]];
    return gb.v(p[0], p[1], p[2], n[0], n[1], n[2], uv[0] / tile, uv[1] / tile, col);
  });
  gb.quadN(ids[0], ids[1], ids[2], ids[3]);
}

const TIMBER_TINTS = [0xc49a6c, 0xa77450, 0x8f6a4a, 0x9aa080, 0x7f8a72, 0xb59a7a];
const toneOf = (rng, a = 0.82, b = 1.05) => {
  const k = rr(rng, a, b);
  return [k, k * rr(rng, 0.97, 1.0), k * rr(rng, 0.93, 1.0)];
};

// =============================================================================================
// GARDEN SHED
// =============================================================================================
function shedGlass() {
  return ownMat('shedglass', () => S({ color: 0x7f8781, roughness: 0.5, metalness: 0, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }), 'glass');
}

/** Timber apex shed, door in the +Z gable. opts: { w = 2.4 (x), d = 1.8 (z) } */
export function buildShed(rng, o = {}) {
  const k = new Kit(rng);
  const w = o.w ?? 2.4, d = o.d ?? 1.8;
  const wood = propPart(k, 'wood', 'wood', { tint: varyHex(rng, pick(rng, TIMBER_TINTS)), grime: [0.35, 0.6, 0.35, 0.16] });
  const felt = propPart(k, 'felt', 'concrete', { tint: 0x55595a, grime: [0.0, 0.0, 0.5, 0.2], marks: 'wood', tile: [1, 1] });
  const glass = part(k, 'shedglass', shedGlass, [1, 1], 'glass');
  const iron = k.m('blackmetal', 0x1c1c1b);
  const brass = k.m('brass', 0xb8975a);
  const W = wood.gb;
  const hw = w / 2, hd = d / 2;
  const y0 = 0.13; // underside of the wall boards (bearers + floor frame below)
  const He = 1.86, Hr = He + Math.min(0.55, hw * 0.42); // eaves, ridge
  const pitch = Math.atan2(Hr - He, hw);
  const BH = 0.125, cover = 0.108, T = 0.014;
  // bearers and floor frame
  for (const x of [-hw + 0.12, 0, hw - 0.12]) woodBoard(W, rng, x, 0.035, 0, 0.07, 0.07, d - 0.02, 2, { r: 0, col: mulc(toneOf(rng), 0.55) });
  woodBoard(W, rng, 0, 0.1, hd - 0.03, w - 0.02, 0.06, 0.05, 0, { r: 0, col: mulc(toneOf(rng), 0.7) });
  woodBoard(W, rng, 0, 0.1, -hd + 0.03, w - 0.02, 0.06, 0.05, 0, { r: 0, col: mulc(toneOf(rng), 0.7) });
  // dark interior (seen through the window)
  rbox(W, 0, (y0 + He) / 2 + 0.1, 0, w - 0.06, He - y0 + 0.2, d - 0.06, { r: 0, col: [0.03, 0.028, 0.025], tile: [1, 1] });
  // door and window openings
  const dw = Math.min(0.78, w * 0.36), dh = 1.68, dx0 = 0, dy0 = y0 + 0.02;
  const win = { z: 0, y: 1.32, w: Math.min(0.62, d * 0.4), h: 0.46 };
  const tilt = 0.06; // shiplap boards lean out at the bottom
  // side walls (+-X): boards along z, the window cut out of the +X wall
  const rows = Math.ceil((He - y0) / cover);
  for (let r = 0; r < rows; r++) {
    const yc = y0 + (r + 0.5) * cover;
    for (const s of [-1, 1]) {
      const tone = toneOf(rng);
      const x = s * (hw - T / 2);
      if (s > 0 && Math.abs(yc - win.y) < win.h / 2 + 0.05) {
        // two pieces either side of the window
        const zA = -hd, zB = win.z - win.w / 2 - 0.04, zC = win.z + win.w / 2 + 0.04, zD = hd;
        for (const [a, b] of [[zA, zB], [zC, zD]]) woodBoard(W, rng, 0, 0, 0, T, BH, b - a, 2, { r: 0, col: tone, m: mat4(x, yc, (a + b) / 2, 0, 0, s * tilt) });
      } else woodBoard(W, rng, 0, 0, 0, T, BH, d, 2, { r: 0, col: tone, m: mat4(x, yc, 0, 0, 0, s * tilt) });
    }
  }
  // gable walls (+-Z): boards along x up into the apex, the door cut out of the front
  const gRows = Math.ceil((Hr - y0) / cover);
  for (let r = 0; r < gRows; r++) {
    const yc = y0 + (r + 0.5) * cover;
    const half = yc + cover / 2 <= He ? hw : hw * Math.max(0, 1 - (yc + cover * 0.5 - He) / (Hr - He));
    if (half < 0.06) continue;
    for (const s of [-1, 1]) {
      const tone = toneOf(rng);
      const z = s * (hd - T / 2);
      if (s > 0 && yc < dy0 + dh + 0.06) {
        const xa = dx0 - dw / 2 - 0.05, xb = dx0 + dw / 2 + 0.05;
        for (const [a, b] of [[-half, xa], [xb, half]]) woodBoard(W, rng, 0, 0, 0, b - a, BH, T, 0, { r: 0, col: tone, m: mat4((a + b) / 2, yc, z, -s * tilt, 0, 0) });
      } else woodBoard(W, rng, 0, 0, 0, 2 * half, BH, T, 0, { r: 0, col: tone, m: mat4(0, yc, z, -s * tilt, 0, 0) });
    }
  }
  // corner trims
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    woodBoard(W, rng, sx * (hw + 0.004), (y0 + He) / 2, sz * (hd - 0.03), 0.022, He - y0, 0.07, 1, { r: 0, col: toneOf(rng, 0.75, 0.9) });
    woodBoard(W, rng, sx * (hw - 0.03), (y0 + He) / 2, sz * (hd + 0.004), 0.07, He - y0, 0.022, 1, { r: 0, col: toneOf(rng, 0.75, 0.9) });
  }
  // door: frame, vertical boards on ledges, T hinges, hasp, padlock
  const fz = hd + 0.012;
  for (const s of [-1, 1]) woodBoard(W, rng, dx0 + s * (dw / 2 + 0.03), dy0 + dh / 2 + 0.02, fz, 0.06, dh + 0.04, 0.024, 1, { r: 0, col: toneOf(rng, 0.8, 0.95) });
  woodBoard(W, rng, dx0, dy0 + dh + 0.05, fz, dw + 0.12, 0.06, 0.024, 0, { r: 0, col: toneOf(rng, 0.8, 0.95) });
  rbox(W, dx0, dy0 + dh / 2, hd - 0.02, dw, dh, 0.01, { r: 0, col: [0.02, 0.02, 0.02] });
  const nb = 6, bw = dw / nb;
  for (let i = 0; i < nb; i++) woodBoard(W, rng, dx0 - dw / 2 + (i + 0.5) * bw, dy0 + dh / 2, hd + 0.004, bw - 0.004, dh - 0.01, 0.018, 1, { r: 0.002, col: toneOf(rng, 0.85, 1.05) });
  const hingeX = dx0 - dw / 2; // hinges on the -x side
  for (const yh of [dy0 + 0.25, dy0 + dh - 0.25]) {
    // strap tapering along the door + a leaf on the frame
    const g = new GB();
    rbox(g, 0, 0, 0, 0.42, 0.038, 0.005, { r: 0, col: WHITE });
    for (let i = 0; i < g.count; i++) {
      const t = (g.P[i * 3] + 0.21) / 0.42;
      g.P[i * 3 + 1] *= 1 - 0.55 * t;
    }
    iron.gb.add(g, mat4(hingeX + 0.23, yh, hd + 0.016, 0, 0, 0));
    rboxM(iron.gb, hingeX - 0.03, yh, hd + 0.027, 0.05, 0.1, 0.005, 0, 0, 0, { r: 0 });
    cyl(iron.gb, hingeX + 0.002, yh - 0.05, hd + 0.022, 0.007, 0.1, { segs: 6 });
    for (const xb of [0.05, 0.2, 0.33]) cyl(iron.gb, 0, 0, 0, 0.006, 0.004, { segs: 6, bottom: false, m: mat4(hingeX + xb, yh, hd + 0.0185, Math.PI / 2, 0, 0) });
  }
  const latchX = dx0 + dw / 2;
  const yl = dy0 + 0.98;
  rboxM(iron.gb, latchX - 0.07, yl, hd + 0.017, 0.17, 0.035, 0.006, 0, 0, 0, { r: 0.002, seg: 1 });
  rboxM(iron.gb, latchX + 0.04, yl, hd + 0.03, 0.05, 0.07, 0.006, 0, 0, 0, { r: 0.002, seg: 1 });
  k.tube(iron, [[latchX + 0.03, yl - 0.012, hd + 0.03], [latchX + 0.03, yl - 0.012, hd + 0.05], [latchX + 0.03, yl + 0.012, hd + 0.05], [latchX + 0.03, yl + 0.012, hd + 0.03]], 0.004, { radial: 5, segs: 8, curve: 'centripetal' });
  // padlock hanging from the staple
  rboxM(brass.gb, latchX + 0.03, yl - 0.055, hd + 0.05, 0.04, 0.046, 0.016, 0, 0, 0.05, { r: 0.006, seg: 1 });
  k.tube(k.m('brushed', 0xffffff), [[latchX + 0.018, yl - 0.033, hd + 0.05], [latchX + 0.018, yl - 0.005, hd + 0.05], [latchX + 0.03, yl + 0.005, hd + 0.05], [latchX + 0.042, yl - 0.005, hd + 0.05], [latchX + 0.042, yl - 0.033, hd + 0.05]], 0.0035, { radial: 5, segs: 10 });
  // window: frame, sill, grubby glass
  const wx = hw + 0.012;
  for (const s of [-1, 1]) {
    woodBoard(W, rng, wx, win.y, win.z + s * (win.w / 2 + 0.025), 0.03, win.h + 0.1, 0.05, 1, { r: 0, col: toneOf(rng, 0.85, 1) });
    woodBoard(W, rng, wx, win.y + s * (win.h / 2 + 0.025), win.z, 0.03, 0.05, win.w + 0.1, 2, { r: 0, col: toneOf(rng, 0.85, 1) });
  }
  woodBoard(W, rng, wx + 0.02, win.y - win.h / 2 - 0.06, win.z, 0.06, 0.025, win.w + 0.16, 2, { r: 0, col: toneOf(rng, 0.7, 0.85) });
  rbox(glass.gb, hw - 0.002, win.y, win.z, 0.004, win.h + 0.02, win.w + 0.02, { r: 0, col: WHITE });
  // roof: sheathing, felt with seams and a drip at the eaves, fascias, barge boards, finial
  const ov = 0.09, ovG = 0.07; // overhang at the eaves / gables
  const slope = Math.hypot(hw + ov, (Hr - He) * (1 + ov / hw));
  for (const s of [-1, 1]) {
    const cx = s * (hw + ov) / 2, cy = He + (Hr - He) * (1 - (hw + ov) / hw / 2) + 0.012;
    const rz = -s * pitch;
    rboxM(W, cx, cy, 0, slope, 0.018, d + 2 * ovG, 0, 0, rz, { r: 0, col: [0.5, 0.45, 0.4], tile: [1, 1] });
    // felt: one thin layer + two lapped seams, folded down at the eave
    const n = [-Math.sin(rz), Math.cos(rz)]; // slope normal in (x, y)
    rboxM(felt.gb, cx + n[0] * 0.012, cy + n[1] * 0.012, 0, slope + 0.01, 0.005, d + 2 * ovG + 0.02, 0, 0, rz, { r: 0, tile: [1, 1] });
    for (const f of [0.36, 0.7]) {
      const t = (f - 0.5) * slope;
      rboxM(felt.gb, cx + Math.cos(rz) * t + n[0] * 0.016, cy + Math.sin(rz) * t + n[1] * 0.016, 0, 0.05, 0.004, d + 2 * ovG + 0.02, 0, 0, rz, { r: 0, col: [0.85, 0.85, 0.85], tile: [1, 1] });
    }
    const ex = s * (hw + ov + 0.008), ey = He - ov * Math.tan(pitch) - 0.01;
    rboxM(felt.gb, ex, ey, 0, 0.006, 0.05, d + 2 * ovG + 0.02, 0, 0, 0, { r: 0, tile: [1, 1] });
    woodBoard(W, rng, s * (hw + ov - 0.01), ey - 0.02, 0, 0.02, 0.1, d + 2 * ovG, 2, { r: 0, col: toneOf(rng, 0.8, 0.95) });
    // barge boards on both gables
    for (const sz of [-1, 1]) {
      const bl = slope + 0.06;
      woodBoard(W, rng, 0, 0, 0, bl, 0.15, 0.022, 0, { r: 0, col: toneOf(rng, 0.8, 0.95), m: mat4(cx, cy - 0.05, sz * (hd + ovG + 0.011), 0, 0, rz) });
    }
  }
  for (const sz of [-1, 1]) woodBoard(W, rng, 0, Hr + 0.02, sz * (hd + ovG + 0.024), 0.05, 0.32, 0.024, 1, { r: 0, col: toneOf(rng, 0.8, 0.95) });
  // colliders: the walls, the roof prism
  k.cbox(0, He / 2, 0, hw + 0.02, He / 2, hd + 0.02);
  const ry = He - ov * Math.tan(pitch);
  const roofPts = [];
  for (const sz of [-1, 1]) roofPts.push(-(hw + ov), ry, sz * (hd + ovG), hw + ov, ry, sz * (hd + ovG), 0, Hr + 0.04, sz * (hd + ovG), 0, He - 0.05, sz * (hd + ovG));
  k.col({ s: 'hull', pts: roofPts });
  return finish(k, { kind: 'shed', material: 'wood', surface: 'wood', hx: hw + 0.03, hz: hd + 0.05, h: Hr + 0.06, mass: 400, pen: 0.5, cover: 'high', stops: false });
}

// a tint nudged per instance (hex in, hex out)
function varyHex(rng, hex, amt = 0.08) {
  const c = new THREE.Color(hex);
  const kk = 1 + (rng() - 0.5) * 2 * amt;
  c.r = clamp(c.r * kk, 0, 1);
  c.g = clamp(c.g * kk, 0, 1);
  c.b = clamp(c.b * kk, 0, 1);
  return c.getHex();
}

// =============================================================================================
// HEDGE
// =============================================================================================
function hedgeMat() {
  return ownMat('hedge', () => {
    const t = tex('hedge', makeHedgeTex);
    return S({ map: t.map, normalMap: t.normalMap, roughness: 0.82, metalness: 0 });
  }, 'fabric');
}
function sprigMat() {
  return ownMat('sprig', () => S({ map: tex('sprig', makeSprigTex).map, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.75, metalness: 0 }), 'fabric');
}
function barkMat() {
  return ownMat('bark', () => {
    const t = tex('bark', makeBarkTex);
    return S({ map: t.map, normalMap: t.normalMap, roughness: 0.92, metalness: 0 });
  }, 'wood');
}

/** Clipped evergreen hedge along X. opts: { len = 3, h = 1.5, d = 0.7 } */
export function buildHedge(rng, o = {}) {
  const k = new Kit(rng);
  const len = o.len ?? 3, h = o.h ?? 1.5, d = o.d ?? 0.7;
  const shell = part(k, 'hedge', hedgeMat, [HEDGE_TILE, HEDGE_TILE], 'fabric');
  const cards = part(k, 'sprig', sprigMat, [1, 1], 'fabric');
  const bark = part(k, 'bark', barkMat, [0.3, 0.3], 'wood');
  const nA = noise3(rng, 0.32), nB = noise3(rng, 0.11);
  const disp = (x, y, z) => nA(x, y, z) * 0.045 + nB(x, y, z) * 0.018;
  const yb = 0.16;
  const hz = len / 2; // built along z, turned to x at the end
  const plan = planFn(-hz, hz, 2.2, 2.2, Math.min(0.3, d * 0.45), Math.min(0.3, d * 0.45));
  const lean = rr(rng, -0.02, 0.02);
  const taper = (y) => 0.86 + 0.14 * sstep(yb, 0.7, y);
  const zs = stations(-hz, hz, 0.1, [], [], 0.006, 0.3, 0.3);
  const L = loft(zs, (z) => lowerSection(Math.max(0, d / 2 * plan(z)), yb, h - 0.02 * Math.abs(z / hz), 0.12, Math.min(0.22, h * 0.18), 0.03, taper, [0, 0.2, 0.4, 0.6, 0.8, 1], [0.66, 0.33, 0]));
  // lumpy: push every vertex along its normal by the noise, then new normals
  for (let i = 0; i < L.ns; i++) for (let kk = 0; kk < L.nk; kk++) {
    const p = L.P[i][kk], n = L.N[i][kk];
    const f = disp(p[0], p[1], p[2]) * (p[1] < yb + 0.05 ? 0.4 : 1);
    p[0] += n[0] * f + lean * (p[1] - yb);
    p[1] += n[1] * f;
    p[2] += n[2] * f;
  }
  loftNormals(L);
  const g = new GB();
  const tmp = { gb: g, tile: shell.tile };
  const leafCol = (x, y, z) => {
    const v = disp(x, y, z) / 0.063; // -1 .. 1: hollows darker
    const kk = (0.8 + 0.28 * v) * (0.55 + 0.45 * sstep(yb, yb + 0.5, y));
    const warm = nB(x * 3, y * 3, z * 3) * 0.06;
    return [kk * (1 + warm), kk, kk * (1 - warm)];
  };
  emitLoft(L, (i, kk) => (kk < 2 ? { p: tmp, col: [0.12, 0.1, 0.08] } : { p: tmp, col: leafCol }));
  shell.gb.add(g, new THREE.Matrix4().makeRotationY(Math.PI / 2));
  // woody stems under the canopy
  const cb = new GB();
  for (let i = 0; i < Math.round(len * 5); i++) {
    const z = -hz + 0.12 + rng() * (len - 0.24), x = rr(rng, -d * 0.25, d * 0.25);
    const top = [x + rr(rng, -0.08, 0.08), yb + 0.25, z + rr(rng, -0.1, 0.1)];
    tube(cb, [[x, 0, z], [(x + top[0]) / 2, yb * 0.6, (z + top[2]) / 2], top], rr(rng, 0.012, 0.022), { radial: 5, segs: 3, tile: bark.tile, col: [0.8, 0.75, 0.7] });
  }
  bark.gb.add(cb, new THREE.Matrix4().makeRotationY(Math.PI / 2));
  // sprigs sticking out of the top and the upper sides (missed by the last trim)
  const cg = new GB();
  const nCards = Math.round(len * 70);
  for (let c = 0; c < nCards; c++) {
    const i = 1 + Math.floor(rng() * (L.ns - 2));
    const kk = L.nk - 1 - Math.floor(rng() * (L.nk * 0.55));
    const mir = rng() < 0.5 ? -1 : 1; // the loft holds one half: pick a side
    const p = [L.P[i][kk][0] * mir, L.P[i][kk][1], L.P[i][kk][2]], n = [L.N[i][kk][0] * mir, L.N[i][kk][1], L.N[i][kk][2]];
    if (p[1] < h * 0.45) continue;
    const size = rr(rng, 0.16, 0.3);
    // card: base 4 cm inside the surface, growing out along the normal with some scatter
    const out = [n[0] + rr(rng, -0.5, 0.5), n[1] + rr(rng, -0.3, 0.6), n[2] + rr(rng, -0.5, 0.5)];
    const ol = Math.hypot(out[0], out[1], out[2]);
    out[0] /= ol; out[1] /= ol; out[2] /= ol;
    // a random horizontal direction made perpendicular to `out`: the card's width
    const a = rng() * TAU;
    const hd = [Math.cos(a), 0, Math.sin(a)];
    const dp = hd[0] * out[0] + hd[2] * out[2];
    let side = [hd[0] - out[0] * dp, -out[1] * dp, hd[2] - out[2] * dp];
    const sl = Math.hypot(side[0], side[1], side[2]) || 1;
    side = side.map((x) => (x / sl) * size * 0.5);
    const base = [p[0] - n[0] * 0.05, p[1] - n[1] * 0.05, p[2] - n[2] * 0.05];
    const tip = [base[0] + out[0] * size, base[1] + out[1] * size, base[2] + out[2] * size];
    const cn = [out[1] * side[2] - out[2] * side[1], out[2] * side[0] - out[0] * side[2], out[0] * side[1] - out[1] * side[0]];
    const cl = Math.hypot(cn[0], cn[1], cn[2]) || 1;
    const col = mulc(leafCol(p[0], p[1], p[2]), rr(rng, 0.9, 1.15));
    const ids = [
      cg.v(base[0] - side[0], base[1] - side[1], base[2] - side[2], cn[0] / cl, cn[1] / cl, cn[2] / cl, 0, 1, col),
      cg.v(base[0] + side[0], base[1] + side[1], base[2] + side[2], cn[0] / cl, cn[1] / cl, cn[2] / cl, 1, 1, col),
      cg.v(tip[0] + side[0], tip[1] + side[1], tip[2] + side[2], cn[0] / cl, cn[1] / cl, cn[2] / cl, 1, 0, col),
      cg.v(tip[0] - side[0], tip[1] - side[1], tip[2] - side[2], cn[0] / cl, cn[1] / cl, cn[2] / cl, 0, 0, col),
    ];
    cg.quad(ids[0], ids[1], ids[2], ids[3]);
  }
  cards.gb.add(cg, new THREE.Matrix4().makeRotationY(Math.PI / 2));
  k.cbox(0, h / 2, 0, len / 2, h / 2, d / 2);
  const tall = h >= 1.3;
  return finish(k, { kind: 'hedge', material: 'wood', surface: 'leaf', hx: len / 2, hz: d / 2, h: h + 0.06, mass: 200, pen: 0.9, cover: tall ? 'high' : 'low', stops: false });
}

// =============================================================================================
// CLOSE-BOARD FENCE PANEL
// =============================================================================================
/** One bay of close-board fencing along X: featheredge boards between two 100 mm posts. opts: { len = 1.83, h = 1.8 } */
export function buildFence(rng, o = {}) {
  const k = new Kit(rng);
  const len = o.len ?? 1.83, h = o.h ?? 1.8;
  const wood = propPart(k, 'wood', 'wood', { tint: varyHex(rng, pick(rng, [0xb08a62, 0x9a7a58, 0x8c8a66, 0x7a6248, 0xa89878])), grime: [0.4, 0.65, 0.4, 0.16] });
  const conc = propPart(k, 'conc', 'concrete', { tint: varyHex(rng, 0xd8d4cc), grime: [0.25, 0.7, 0.3, 0.16] });
  const W = wood.gb, hl = len / 2;
  const gbH = 0.15, top = h - 0.05;
  // posts (+ caps)
  for (const s of [-1, 1]) {
    woodBoard(W, rng, s * (hl + 0.05), (h + 0.06) / 2, 0, 0.1, h + 0.06, 0.1, 1, { r: 0.004, col: toneOf(rng, 0.75, 0.95) });
    woodBoard(W, rng, s * (hl + 0.05), h + 0.075, 0, 0.13, 0.03, 0.13, 0, { r: 0.006, col: toneOf(rng, 0.7, 0.85) });
  }
  // concrete gravel board
  rbox(conc.gb, 0, gbH / 2, 0.005, len + 0.004, gbH, 0.05, { r: 0.004, seg: 1, tile: [1, 1], col: WHITE });
  // arris rails behind
  for (const y of [0.4, top - 0.35]) woodBoard(W, rng, 0, 0, 0, len, 0.07, 0.07, 0, { r: 0, col: toneOf(rng, 0.7, 0.9), m: mat4(0, y, -0.045, Math.PI / 4, 0, 0) });
  // featheredge boards, each overlapping the next
  const pitch = 0.085, nb = Math.round(len / pitch), bw = 0.1;
  const step = len / nb;
  for (let i = 0; i < nb; i++) {
    const x = -hl + (i + 0.5) * step;
    const bh = top - gbH - 0.005 + rr(rng, -0.006, 0.006);
    woodBoard(W, rng, 0, 0, 0, bw, bh, 0.014, 1, { r: 0, col: toneOf(rng, 0.8, 1.06), m: mat4(x, gbH + 0.004 + bh / 2, 0.012, 0, -0.1, 0) });
  }
  // counter batten and capping rail
  woodBoard(W, rng, 0, top - 0.03, 0.03, len, 0.05, 0.02, 0, { r: 0.002, col: toneOf(rng, 0.8, 0.95) });
  woodBoard(W, rng, 0, top + 0.011, 0.008, len, 0.022, 0.1, 0, { r: 0.003, col: toneOf(rng, 0.75, 0.9) });
  k.cbox(0, h / 2, 0, hl + 0.1, h / 2, 0.05);
  return finish(k, { kind: 'fence', material: 'wood', surface: 'wood', hx: hl + 0.1, hz: 0.05, h: h + 0.09, mass: 60, pen: 0.75, cover: h >= 1.3 ? 'high' : 'low', stops: false });
}

// =============================================================================================
// GARDEN BENCH
// =============================================================================================
/** Garden bench, 1.5 m: cast-iron ends, hardwood slats; seat faces +Z. */
export function buildBench(rng, o = {}) {
  const k = new Kit(rng);
  const L = o.len ?? 1.5;
  const iron = k.m('blackmetal', pick(rng, [0x1a1b1a, 0x1d2420, 0x222222]));
  const slat = k.m('veneer', pick(rng, [0x9c8770, 0xa48a6a, 0x8f7c66]), { key: 'benchteak', rough: 0.85 });
  // the end frame in the (z, y) plane: legs, arm and back post in one casting, a scroll at the arm
  const sh = new THREE.Shape();
  sh.moveTo(0.27, 0.0);
  sh.lineTo(0.31, 0.0);
  sh.quadraticCurveTo(0.27, 0.2, 0.25, 0.4);
  sh.lineTo(0.25, 0.6);
  sh.quadraticCurveTo(0.33, 0.62, 0.32, 0.67);
  sh.quadraticCurveTo(0.3, 0.71, 0.24, 0.68);
  sh.lineTo(-0.18, 0.66);
  sh.lineTo(-0.22, 0.86);
  sh.quadraticCurveTo(-0.24, 0.92, -0.29, 0.9);
  sh.lineTo(-0.27, 0.86);
  sh.lineTo(-0.25, 0.44);
  sh.quadraticCurveTo(-0.28, 0.2, -0.34, 0.0);
  sh.lineTo(-0.3, 0.0);
  sh.quadraticCurveTo(-0.24, 0.18, -0.2, 0.36);
  sh.lineTo(0.2, 0.36);
  sh.quadraticCurveTo(0.23, 0.18, 0.27, 0.0);
  const hole = new THREE.Path();
  hole.moveTo(-0.17, 0.43);
  hole.lineTo(0.2, 0.43);
  hole.lineTo(0.2, 0.6);
  hole.quadraticCurveTo(0.0, 0.66, -0.15, 0.61);
  hole.lineTo(-0.17, 0.43);
  sh.holes.push(hole);
  for (const s of [-1, 1]) {
    const g = new THREE.ExtrudeGeometry(sh, { depth: 0.03, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1, curveSegments: 5 });
    // shape (z, y) extruded along its z -> quarter turn: shape x becomes -z... use (−x) mapping
    g.applyMatrix4(new THREE.Matrix4().makeTranslation(s * (L / 2 - 0.05) - 0.015, 0, 0).multiply(new THREE.Matrix4().makeRotationY(-Math.PI / 2)).multiply(new THREE.Matrix4().makeTranslation(0, 0, -0.03)));
    k.geo(iron, g, { boxUV: true });
    g.dispose();
  }
  // seat slats (front to back), back slats leaning back, a stretcher under the seat
  for (let i = 0; i < 5; i++) {
    const z = 0.2 - i * 0.095;
    k.box(slat, 0, 0.385, z, L, 0.03, 0.075, { r: 0.006, seg: 1, grain: 0 });
  }
  for (let i = 0; i < 3; i++) {
    const t = 0.5 + i * 0.12;
    const z = -0.205 - (t - 0.5) * 0.18;
    k.box(slat, 0, 0, 0, L - 0.02, 0.085, 0.024, { r: 0.006, seg: 1, grain: 0, m: mat4(0, t + 0.04, z, -0.2, 0, 0) });
  }
  k.tube(iron, [[-L / 2 + 0.06, 0.2, -0.02], [L / 2 - 0.06, 0.2, -0.02]], 0.012, { radial: 6, segs: 2 });
  // arm rests in wood on the castings
  for (const s of [-1, 1]) k.box(slat, s * (L / 2 - 0.035), 0.685, 0.03, 0.06, 0.025, 0.5, { r: 0.008, seg: 1, grain: 2 });
  k.cbox(0, 0.385, 0, L / 2, 0.025, 0.24);
  k.col({ s: 'box', h: [L / 2, 0.2, 0.03], p: [0, 0.64, -0.25], yaw: 0 });
  for (const s of [-1, 1]) k.cbox(s * (L / 2 - 0.035), 0.42, -0.01, 0.025, 0.42, 0.32);
  return finish(k, { kind: 'bench', material: 'wood', surface: 'wood', hx: L / 2, hz: 0.33, h: 0.92, mass: 45, pen: 0.7, cover: 'low', stops: false });
}

// =============================================================================================
// LOG STORE
// =============================================================================================
function endGrainMat() {
  return ownMat('endgrain', () => {
    const t = tex('endgrain', makeEndGrainTex);
    return S({ map: t.map, normalMap: t.normalMap, roughness: 0.9, metalness: 0 });
  }, 'wood');
}

/** Split logs stacked between posts under a lean-to roof (along X, log ends face +-Z). opts: { len = 1.8 } */
export function buildLogPile(rng, o = {}) {
  const k = new Kit(rng);
  const len = o.len ?? 1.8, hl = len / 2;
  const bark = part(k, 'bark', barkMat, [0.3, 0.3], 'wood');
  const ends = part(k, 'endgrain', endGrainMat, [1, 1], 'wood');
  const wood = propPart(k, 'wood', 'wood', { tint: 0xd9c2a2, grime: [0.25, 0.55, 0.2, 0.15] });
  const felt = propPart(k, 'felt', 'concrete', { tint: 0x4a4d4e, grime: [0, 0, 0.5, 0.2], marks: 'wood' });
  const W = wood.gb;
  const depth = 0.42, pileH = 1.1, base = 0.08;
  // bearers
  for (const z of [-0.13, 0.13]) woodBoard(W, rng, 0, base / 2, z, len, base, 0.09, 0, { r: 0.004, col: mulc(toneOf(rng), 0.45) });
  // logs: rows of split rounds, halves and quarters
  const cellW = 0.135, rowH = 0.118;
  const logs = [];
  for (let r = 0, y = base; y + rowH * 0.6 < pileH; r++, y += rowH) {
    const off = r % 2 ? cellW / 2 : 0;
    for (let x = -hl + cellW / 2 + off * rng(); x < hl - cellW * 0.45; x += cellW * rr(rng, 0.92, 1.06)) logs.push([x, y + rowH / 2, r]);
  }
  for (const [x, y] of logs) {
    const R = rr(rng, 0.058, 0.075);
    const type = rng();
    const span = type < 0.3 ? TAU : type < 0.75 ? Math.PI : Math.PI / 2;
    const a0 = rng() * TAU;
    const n = span === TAU ? 9 : span === Math.PI ? 6 : 4;
    const lz = depth * rr(rng, 0.88, 1.0) / 2, zo = rr(rng, -0.025, 0.025);
    // outline (x, y) round the log's centre of area
    const pts = [];
    for (let i = 0; i <= (span === TAU ? n - 1 : n); i++) {
      const a = a0 + (span * i) / n;
      const wob = 1 + (rng() - 0.5) * 0.08;
      pts.push([Math.cos(a) * R * wob, Math.sin(a) * R * wob, 1]);
    }
    if (span < TAU) pts.push([0, 0, 0]); // the split goes through the pith
    // centre the outline in its cell
    let cx = 0, cy = 0;
    for (const p of pts) { cx += p[0]; cy += p[1]; }
    cx /= pts.length; cy /= pts.length;
    const scale = span === Math.PI / 2 ? 1.25 : span === Math.PI ? 1.1 : 1;
    const P2 = pts.map(([px, py, b]) => [x + (px - cx) * scale, y + (py - cy) * scale - (span < TAU ? 0.01 : 0), b]);
    const m = P2.length;
    const tint = toneOf(rng, 0.8, 1.08);
    for (let i = 0; i < m; i++) {
      const p = P2[i], q = P2[(i + 1) % m];
      if (span === TAU && i === m - 1 && false) continue;
      const isBark = p[2] && q[2];
      const gbT = isBark ? bark.gb : W;
      quad4(gbT, [p[0], p[1], zo - lz], [q[0], q[1], zo - lz], [q[0], q[1], zo + lz], [p[0], p[1], zo + lz], isBark ? mulc(tint, 0.95) : tint, isBark ? 0.3 : 1, false);
    }
    // the two sawn ends: fans from the pith, uv round it
    const pith = span === TAU ? [x - cx * scale, y - cy * scale] : [P2[m - 1][0], P2[m - 1][1]];
    const ra = rng() * TAU, ca = Math.cos(ra), sa = Math.sin(ra);
    for (const [zz, dir] of [[zo + lz, 1], [zo - lz, -1]]) {
      const uv = (px, py) => {
        const dx = (px - pith[0]) / (R * scale), dy = (py - pith[1]) / (R * scale);
        return [0.5 + (dx * ca - dy * sa) * 0.47, 0.5 + (dx * sa + dy * ca) * 0.47];
      };
      const c0 = ends.gb.v(pith[0], pith[1], zz, 0, 0, dir, ...uv(pith[0], pith[1]), tint);
      const ring = P2.map((p) => ends.gb.v(p[0], p[1], zz, 0, 0, dir, ...uv(p[0], p[1]), tint));
      for (let i = 0; i < m; i++) {
        const a = ring[i], b = ring[(i + 1) % m];
        if (a === b) continue;
        if (span < TAU && (i === m - 1 || i === m - 2)) continue; // the pith is a ring vertex itself
        ends.gb.triN(c0, a, b);
      }
    }
  }
  // posts and the lean-to roof (front higher, sloping back)
  const yF = pileH + 0.36, yB = pileH + 0.24, pz = depth / 2 + 0.03;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const ph = sz > 0 ? yF : yB;
    woodBoard(W, rng, sx * (hl + 0.04), ph / 2, sz * pz, 0.07, ph, 0.07, 1, { r: 0.004, col: mulc(toneOf(rng), 0.62) });
  }
  for (const sz of [-1, 1]) woodBoard(W, rng, 0, (sz > 0 ? yF : yB) - 0.03, sz * pz, len + 0.15, 0.06, 0.05, 0, { r: 0.003, col: mulc(toneOf(rng), 0.6) });
  const rl = Math.hypot(2 * pz + 0.24, yF - yB), ra2 = Math.atan2(yF - yB, 2 * pz);
  rboxM(W, 0, (yF + yB) / 2 + 0.012, 0, len + 0.3, 0.02, rl, -ra2 + 0, 0, 0, { r: 0, col: mulc(toneOf(rng), 0.55), tile: [1, 1] });
  rboxM(felt.gb, 0, (yF + yB) / 2 + 0.026, 0, len + 0.32, 0.006, rl + 0.02, -ra2, 0, 0, { r: 0, tile: [1, 1] });
  // rotate sign: the roof must rise towards +z
  // colliders: the stack, posts, roof slab
  k.cbox(0, pileH / 2, 0, hl, pileH / 2, depth / 2);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const ph = sz > 0 ? yF : yB;
    k.cbox(sx * (hl + 0.04), ph / 2, sz * pz, 0.035, ph / 2, 0.035);
  }
  k.col({ s: 'hull', pts: [-hl - 0.15, yF + 0.04, pz + 0.12, hl + 0.15, yF + 0.04, pz + 0.12, -hl - 0.15, yB, -pz - 0.12, hl + 0.15, yB, -pz - 0.12, -hl - 0.15, yF - 0.02, pz + 0.12, hl + 0.15, yF - 0.02, pz + 0.12, -hl - 0.15, yB + 0.04, -pz - 0.12, hl + 0.15, yB + 0.04, -pz - 0.12] });
  return finish(k, { kind: 'logPile', material: 'wood', surface: 'wood', hx: hl + 0.08, hz: pz + 0.04, h: yF + 0.05, mass: 600, pen: 0.15, cover: 'low', stops: true });
}

// =============================================================================================
// BUILDER'S SKIP
// =============================================================================================
const SKIP_PAINTS = [0xc8961c, 0xc8961c, 0x2f5a34, 0x24447a, 0xb5501c, 0x7a1e1a];

/** Steel builder's skip, long axis along Z. opts: { color } */
export function buildSkip(rng, o = {}) {
  const k = new Kit(rng);
  const paint = propPart(k, 'paint', 'paint', { tint: varyHex(rng, o.color ?? pick(rng, SKIP_PAINTS), 0.06), grime: [0.35, 0.65, 0.5, 0.14], tile: [2.4, 2.4] });
  const rub = propPart(k, 'rubble', 'concrete', { tint: 0xcfc8bc, grime: [0, 0, 0, 0.25] });
  const sack = propPart(k, 'sack', 'burlap', { tint: pick(rng, [0xf2efe6, 0xd8d2c0]), grime: [0, 0, 0.1, 0.2] });
  const wood = propPart(k, 'wood', 'wood', { tint: 0xc8b090 });
  const P = paint.gb, T = 2.4;
  const yB = 0.1, yT = 1.2;
  const bx = 0.7, bz = 1.05, tx = 0.8, tz = 1.5, th = 0.025;
  const C = (sx, sz, top, inner = 0) => [sx * ((top ? tx : bx) - inner), (top ? yT : yB) + (top ? 0 : inner), sz * ((top ? tz : bz) - inner * 1.4)];
  // outer shell: sides, sloped ends, floor
  for (const s of [-1, 1]) {
    quad4(P, C(s, -1, 0), C(s, 1, 0), C(s, 1, 1), C(s, -1, 1), WHITE, T, s > 0);
    quad4(P, C(-1, s, 0), C(1, s, 0), C(1, s, 1), C(-1, s, 1), WHITE, T, s < 0);
    // inner shell (faces inward), darker and dirtier
    const dk = [0.55, 0.52, 0.48];
    quad4(P, C(s, -1, 0, th), C(s, 1, 0, th), C(s, 1, 1, th), C(s, -1, 1, th), dk, T, s < 0);
    quad4(P, C(-1, s, 0, th), C(1, s, 0, th), C(1, s, 1, th), C(-1, s, 1, th), dk, T, s > 0);
  }
  quad4(P, C(-1, -1, 0), C(1, -1, 0), C(1, 1, 0), C(-1, 1, 0), [0.4, 0.38, 0.35], T, false);
  // rolled top rim: box sections along the four top edges
  const rim = 0.07;
  for (const s of [-1, 1]) {
    rboxM(P, s * (tx + 0.005), yT - rim / 2 + 0.01, 0, 0.05, rim, 2 * tz + 0.1, 0, 0, 0, { r: 0.012, seg: 1, tile: [T, T] });
    rboxM(P, 0, yT - rim / 2 + 0.01, s * (tz + 0.01), 2 * tx + 0.06, rim, 0.06, 0, 0, 0, { r: 0.012, seg: 1, tile: [T, T] });
  }
  // stiffening ribs: vertical channels on the sides, raked ones on the ends
  const flareX = Math.atan2(tx - bx, yT - yB);
  for (const s of [-1, 1]) {
    for (const f of [-0.62, -0.2, 0.2, 0.62]) {
      const zb = f * bz * 1.05, zt = f * tz * 0.95;
      const zc = (zb + zt) / 2, rz = Math.atan2(zt - zb, yT - yB);
      rboxM(P, s * ((bx + tx) / 2 + 0.028), (yB + yT) / 2 - 0.02, zc, 0.05, yT - yB - 0.08, 0.08, rz, 0, s * flareX * -1, { r: 0.008, seg: 1, tile: [T, T] });
    }
    const endRake = Math.atan2(tz - bz, yT - yB);
    for (const xo of [-0.35, 0.35]) rboxM(P, xo, (yB + yT) / 2 - 0.02, s * ((bz + tz) / 2 + 0.03), 0.08, Math.hypot(yT - yB, tz - bz) - 0.12, 0.05, s * endRake, 0, 0, { r: 0.008, seg: 1, tile: [T, T] });
    // lifting lugs (trunnions) near the ends of the sides, on gusset plates
    for (const sz of [-1, 1]) {
      const zl = sz * 0.95, yl = 0.95;
      const xl = s * (lerp(bx, tx, (yl - yB) / (yT - yB)) + 0.02);
      rboxM(P, xl, yl, zl, 0.03, 0.22, 0.2, 0, 0, s * -flareX, { r: 0.006, seg: 1, tile: [T, T] });
      cyl(P, 0, 0, 0, 0.04, 0.11, { segs: 12, tile: [T, T], m: mat4(xl + s * 0.015, yl, zl, 0, 0, -s * Math.PI / 2) });
      cyl(P, 0, 0, 0, 0.055, 0.015, { segs: 12, tile: [T, T], m: mat4(xl + s * 0.125, yl, zl, 0, 0, -s * Math.PI / 2) });
    }
  }
  // runners under the floor
  for (const s of [-1, 1]) rboxM(P, s * 0.42, yB / 2, 0, 0.12, yB, 2 * bz + 0.1, 0, 0, 0, { r: 0.01, seg: 1, tile: [T, T], col: [0.5, 0.48, 0.45] });
  // the load: a rubble heap (concrete, brick and soil tones), broken blocks, bags, planks
  const nh = noise3(rng, 0.35);
  const fillY = rr(rng, 0.78, 0.95);
  const NX = 9, NZ = 18;
  const grid = [];
  const R = rub.gb;
  for (let j = 0; j <= NZ; j++) {
    const row = [];
    for (let i = 0; i <= NX; i++) {
      const u = i / NX, v = j / NZ;
      // height first (it decides how far the heap reaches along the sloped ends)
      const hh = fillY + 0.16 * (1 - Math.abs(v - 0.5) * 1.6) + nh(u * 3, 0, v * 6) * 0.12;
      const y = clamp(hh, yB + 0.3, yT - 0.06);
      const f = (y - yB) / (yT - yB);
      const ix = lerp(bx, tx, f) - th - 0.01, iz = lerp(bz, tz, f) - th * 1.4 - 0.01;
      const x = (u * 2 - 1) * ix, z = (v * 2 - 1) * iz;
      const edge = Math.max(Math.abs(u * 2 - 1), Math.abs(v * 2 - 1));
      const yy = y - sstep(0.7, 1.0, edge) * 0.08;
      const t = nh(u * 7 + 5, 1, v * 12);
      const col = t > 0.35 ? [0.62, 0.32, 0.22] : t < -0.35 ? [0.42, 0.36, 0.3] : mulc([1, 0.98, 0.95], 0.75 + t * 0.3);
      row.push(R.v(x, yy, z, 0, 1, 0, x, z, col));
    }
    grid.push(row);
  }
  const r0 = grid[0][0];
  for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) R.quad(grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]);
  // normals of the heap from its triangles
  {
    const v0 = r0, N = R.N, Pp = R.P;
    for (let i = v0; i < R.count; i++) N[i * 3] = N[i * 3 + 1] = N[i * 3 + 2] = 0;
    for (let t = 0; t < R.I.length; t += 3) {
      const a = R.I[t], b = R.I[t + 1], c = R.I[t + 2];
      if (a < v0) continue;
      const ux = Pp[b * 3] - Pp[a * 3], uy = Pp[b * 3 + 1] - Pp[a * 3 + 1], uz = Pp[b * 3 + 2] - Pp[a * 3 + 2];
      const vx = Pp[c * 3] - Pp[a * 3], vy = Pp[c * 3 + 1] - Pp[a * 3 + 1], vz = Pp[c * 3 + 2] - Pp[a * 3 + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; R.I[t + 1] = c; R.I[t + 2] = b; }
      for (const q of [a, b, c]) { N[q * 3] += nx; N[q * 3 + 1] += ny; N[q * 3 + 2] += nz; }
    }
    for (let i = v0; i < R.count; i++) {
      const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]) || 1;
      N[i * 3] /= l; N[i * 3 + 1] /= l; N[i * 3 + 2] /= l;
    }
  }
  const heapY = (x, z) => fillY + 0.12;
  for (let i = 0; i < 16; i++) {
    const brick = rng() < 0.6;
    const x = rr(rng, -0.6, 0.6), z = rr(rng, -1.25, 1.25);
    const sz = brick ? [0.215, 0.065, 0.1025] : [rr(rng, 0.15, 0.35), rr(rng, 0.08, 0.15), rr(rng, 0.12, 0.3)];
    rboxM(R, x, heapY(x, z) + rr(rng, -0.05, 0.06), z, sz[0], sz[1], sz[2], rr(rng, -0.5, 0.5), rng() * TAU, rr(rng, -0.5, 0.5), { r: brick ? 0 : 0.008, seg: 1, tile: [1, 1], col: brick ? [0.6, 0.27, 0.18] : [0.8, 0.78, 0.74] });
  }
  for (let i = 0; i < 2; i++) {
    const x = rr(rng, -0.35, 0.35), z = (i ? 1 : -1) * rr(rng, 0.3, 0.9);
    rboxM(sack.gb, x, heapY(x, z) + 0.08, z, 0.5, 0.26, 0.7, rr(rng, -0.25, 0.25), rng() * TAU, rr(rng, -0.2, 0.2), { r: 0.1, seg: 2, bulge: 0.04, tile: [0.5, 0.5] });
  }
  for (let i = 0; i < 3; i++) {
    const x = rr(rng, -0.5, 0.5), z = rr(rng, -0.6, 0.6);
    woodBoard(wood.gb, rng, 0, 0, 0, 0.1, 0.025, rr(rng, 1.2, 2.2), 2, { r: 0.003, col: toneOf(rng, 0.6, 0.9), m: mat4(x, heapY(x, z) + 0.15, z, rr(rng, -0.25, 0.4), rr(rng, -0.6, 0.6), rr(rng, -0.2, 0.2)) });
  }
  // collider: the tub as one hull (the load fills it)
  const hull = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) hull.push(sx * bx, 0.0, sz * bz, sx * (tx + 0.03), yT + 0.01, sz * (tz + 0.04));
  k.col({ s: 'hull', pts: hull });
  return finish(k, { kind: 'skip', material: 'metal', surface: 'metal', hx: tx + 0.06, hz: tz + 0.04, h: yT + 0.02, mass: 1500, pen: 0.2, cover: 'low', stops: true });
}

// =============================================================================================
// AIR-CONDITIONING CONDENSER
// =============================================================================================
function guardMat() {
  return ownMat('fanguard', () => S({ map: tex('fanguard', makeFanGuardTex).map, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.55, metalness: 0.2 }), 'sheet');
}

/** Outdoor condenser on concrete feet; fan grille on the +Z front, pipes at the back. */
export function buildAcUnit(rng, o = {}) {
  const k = new Kit(rng);
  const caseP = k.m('enamel', pick(rng, [0xe8e8e2, 0xdcdcd6, 0xcfd0cc]), { rough: 0.5, key: 'accase' });
  const trim = k.m('plastic', 0xffffff, { rough: 0.62, key: 'yardtrim' });
  const guard = part(k, 'fanguard', guardMat, [1, 1], 'sheet');
  const conc = propPart(k, 'conc', 'concrete', { tint: 0xcfcac2 });
  const cu = k.m('brass', 0xffffff);
  const W = 0.9, H = 0.65, D = 0.35, y0 = 0.12;
  const yc = y0 + H / 2;
  const fx = -0.12, fr = 0.245; // fan centre x, opening radius
  // casing: top, bottom, back, sides with a dark coil behind louvres, a front plate with the fan hole
  const C = caseP.gb;
  rbox(C, 0, y0 + H - 0.01, 0, W, 0.02, D, { r: 0.006, seg: 1, tile: caseP.tile });
  rbox(C, 0, y0 + 0.01, 0, W, 0.02, D, { r: 0.004, seg: 1, tile: caseP.tile });
  rbox(trim.gb, 0, yc, -D / 2 + 0.01, W - 0.02, H - 0.03, 0.01, { r: 0, col: [0.07, 0.07, 0.07] });
  for (const s of [-1, 1]) {
    rbox(trim.gb, s * (W / 2 - 0.02), yc, 0, 0.01, H - 0.03, D - 0.03, { r: 0, col: [0.06, 0.06, 0.06] });
    // corner posts
    for (const sz of [-1, 1]) rbox(C, s * (W / 2 - 0.012), yc, sz * (D / 2 - 0.012), 0.024, H, 0.024, { r: 0.004, seg: 1, tile: caseP.tile });
    // louvres
    for (let i = 0; i < 13; i++) {
      const y = y0 + 0.05 + i * ((H - 0.1) / 12);
      rboxM(C, s * (W / 2 - 0.008), y, 0, 0.004, 0.034, D - 0.05, 0, 0, s * -0.6, { r: 0, tile: caseP.tile });
    }
  }
  // front plate with the fan opening (+ the right-hand service panel area)
  {
    const sh = new THREE.Shape();
    sh.moveTo(-W / 2 + 0.005, -H / 2 + 0.005);
    sh.lineTo(W / 2 - 0.005, -H / 2 + 0.005);
    sh.lineTo(W / 2 - 0.005, H / 2 - 0.005);
    sh.lineTo(-W / 2 + 0.005, H / 2 - 0.005);
    const hole = new THREE.Path();
    hole.absarc(fx, 0, fr, 0, TAU, true);
    sh.holes.push(hole);
    const g = new THREE.ExtrudeGeometry(sh, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 1, curveSegments: 28 });
    g.translate(0, yc, D / 2 - 0.015);
    k.geo(caseP, g, { boxUV: true });
    g.dispose();
  }
  // fan shroud (a short dark tunnel), motor, three swept blades
  const shroud = new GB();
  lathe(shroud, [[fr + 0.002, 0.0], [fr, 0.11], [fr - 0.01, 0.13]], { segs: 28, col: [0.05, 0.05, 0.05] });
  // lathe faces out: flip to face the axis
  for (let i = 0; i < shroud.N.length; i++) shroud.N[i] = -shroud.N[i];
  for (let t = 0; t < shroud.I.length; t += 3) { const a = shroud.I[t + 1]; shroud.I[t + 1] = shroud.I[t + 2]; shroud.I[t + 2] = a; }
  trim.gb.add(shroud, mat4(fx, yc, D / 2 - 0.012, -Math.PI / 2, 0, 0));
  cyl(trim.gb, 0, 0, 0, 0.065, 0.07, { segs: 16, col: [0.08, 0.08, 0.085], m: mat4(fx, yc, D / 2 - 0.13, Math.PI / 2, 0, 0) });
  const nbl = 3, ba = rng() * TAU;
  for (let b = 0; b < nbl; b++) {
    const g = new GB();
    const NI = 5, NJ = 3;
    const ids = [];
    for (let j = 0; j <= NJ; j++) for (let i = 0; i <= NI; i++) {
      const r = 0.06 + (fr - 0.075) * (i / NI);
      const a = (j / NJ - 0.5) * (0.9 + 0.5 * (i / NI)) + (i / NI) * 0.35; // wider and swept at the tip
      const twist = 0.5 - 0.25 * (i / NI);
      const zz = (j / NJ - 0.5) * 0.06 * twist * 2;
      ids.push(g.v(Math.cos(a) * r, Math.sin(a) * r, zz, 0, 0, 1, i / NI, j / NJ, [0.12, 0.12, 0.13]));
    }
    for (let j = 0; j < NJ; j++) for (let i = 0; i < NI; i++) {
      const a = j * (NI + 1) + i;
      g.quad(a, a + 1, a + NI + 2, a + NI + 1);
    }
    // two-sided: duplicate reversed
    const g2 = new GB();
    g2.add(g);
    for (let i = 0; i < g2.N.length; i += 3) g2.N[i + 2] = -1;
    for (let t = 0; t < g2.I.length; t += 3) { const a = g2.I[t + 1]; g2.I[t + 1] = g2.I[t + 2]; g2.I[t + 2] = a; }
    g.add(g2);
    trim.gb.add(g, mat4(fx, yc, D / 2 - 0.09, 0, 0, ba + (b / nbl) * TAU));
  }
  // wire fan guard (alpha disc)
  {
    const r = fr + 0.012, z = D / 2 + 0.006;
    const c0 = guard.gb.v(fx, yc, z, 0, 0, 1, 0.5, 0.5, WHITE);
    const ring = [];
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * TAU;
      ring.push(guard.gb.v(fx + Math.cos(a) * r, yc + Math.sin(a) * r, z, 0, 0, 1, 0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5, WHITE));
    }
    for (let i = 0; i < 32; i++) guard.gb.tri(c0, ring[i], ring[(i + 1) % 32]);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * TAU + Math.PI / 4;
      cyl(C, 0, 0, 0, 0.012, 0.012, { segs: 8, tile: caseP.tile, m: mat4(fx + Math.cos(a) * (r - 0.006), yc + Math.sin(a) * (r - 0.006), D / 2 - 0.004, Math.PI / 2, 0, 0) });
    }
  }
  // blank rating plate and a small service cover on the right of the front
  rbox(trim.gb, 0.31, yc + 0.12, D / 2 + 0.001, 0.09, 0.05, 0.003, { r: 0, col: [0.55, 0.56, 0.56] });
  // service valves and pipework from the right-hand side back towards the wall
  const sx = W / 2;
  rboxM(C, sx - 0.01, y0 + 0.16, -0.02, 0.02, 0.18, 0.12, 0, 0, 0, { r: 0.004, seg: 1, tile: caseP.tile });
  for (const [yy, rr0, ins] of [[y0 + 0.12, 0.0065, false], [y0 + 0.2, 0.0095, true]]) {
    cyl(cu.gb, 0, 0, 0, 0.014, 0.03, { segs: 8, col: [0.75, 0.7, 0.55], m: mat4(sx, yy, -0.02, 0, 0, -Math.PI / 2) });
    const path = [[sx + 0.03, yy, -0.02], [sx + 0.045, yy, -0.05], [sx + 0.05, yy + 0.05, -D / 2 - 0.06], [sx + 0.05, yy + 0.35, -D / 2 - 0.1]];
    if (ins) k.tube(trim, path, rr0 + 0.012, { radial: 8, segs: 12, col: [0.03, 0.03, 0.03] });
    else k.tube(cu, path, rr0, { radial: 6, segs: 12, col: [0.85, 0.5, 0.32] });
  }
  // concrete feet + rubber pads
  for (const s of [-1, 1]) {
    rbox(conc.gb, s * 0.33, 0.045, 0, 0.11, 0.09, 0.46, { r: 0.008, seg: 1, tile: [1, 1] });
    rbox(trim.gb, s * 0.33, 0.1, 0, 0.08, 0.02, 0.3, { r: 0.004, seg: 1, col: [0.03, 0.03, 0.03] });
  }
  k.cbox(0, (y0 + H) / 2, 0, W / 2, (y0 + H) / 2, D / 2 + 0.01);
  k.cbox(0, 0.05, 0, W / 2 - 0.05, 0.05, 0.23);
  return finish(k, { kind: 'acUnit', material: 'metal', surface: 'metal', hx: W / 2 + 0.06, hz: 0.23, h: y0 + H, mass: 60, pen: 0.7, cover: 'low', stops: false });
}

// =============================================================================================
// HEATING-OIL TANK
// =============================================================================================
/** Bunded plastic heating-oil tank on a concrete slab (1.9 along X, 1.2 deep, 1.3 tall). */
export function buildOilTank(rng, o = {}) {
  const k = new Kit(rng);
  const green = k.m('plastic', pick(rng, [0x2f5531, 0x35593a, 0x2c4c33]), { rough: 0.58, key: 'oiltank' });
  const trim = k.m('plastic', 0xffffff, { rough: 0.62, key: 'yardtrim' });
  const conc = propPart(k, 'conc', 'concrete', { tint: 0xd2cdc4, grime: [0.12, 0.6, 0.3, 0.18] });
  const brass = k.m('brass', 0xffffff);
  const Lx = 1.9, Dz = 1.2, H = 1.3, ys = 0.1;
  // slab
  rbox(conc.gb, 0, ys / 2, 0, Lx + 0.3, ys, Dz + 0.3, { r: 0.012, seg: 1, tile: [1, 1] });
  // tank: loft along its length (built along z, turned to x), ribbed in both directions
  const hl = Lx / 2;
  const ribs = [];
  for (let x = -hl + 0.32; x < hl - 0.2; x += 0.32) ribs.push(x);
  const zones = ribs.map((r) => [r - 0.05, r + 0.05, 0.033]);
  const zs = stations(-hl, hl, 0.16, zones, [], 0.006, 0.16, 0.16);
  const plan = planFn(-hl, hl, 2.6, 2.6, 0.16, 0.16);
  const groove = (z) => {
    let g = 0;
    for (const r of ribs) g = Math.max(g, 1 - sstep(0.015, 0.045, Math.abs(z - r)));
    return g;
  };
  const SIDE = [0, 0.15, 0.3, 0.45, 0.47, 0.53, 0.55, 0.7, 0.72, 0.76, 0.9, 1];
  const L = loft(zs, (z) => {
    const W = (Dz / 2) * plan(z) * (1 - 0.018 * groove(z));
    const pts = lowerSection(W, ys, ys + H - 0.015 * groove(z), 0.09, 0.14, 0.035, () => 1, SIDE, [0.66, 0.33, 0]);
    // a recessed band round the middle, the bund lip stepping in at 72 %
    if (W > 0.2) {
      for (const idx of [8, 9]) pts[idx][0] -= 0.012;
      for (const idx of [13, 14, 15, 16, 17, 18]) pts[idx][0] -= 0.018;
    }
    return pts;
  });
  const g = new GB();
  emitLoft(L, (i, kk, x, y) => ({ p: { gb: g, tile: green.tile }, col: (xx, yy) => [1, 1, 1].map((c) => c * (0.72 + 0.28 * sstep(ys, ys + 0.5, yy))) }));
  green.gb.add(g, new THREE.Matrix4().makeRotationY(Math.PI / 2));
  // top fittings: inspection lid, filler cap, gauge, vent; outlet valve at the -x end
  const yTop = ys + H;
  const lid = new GB();
  lathe(lid, [[0.0, 0.0], [0.2, 0.0], [0.205, 0.02, true], [0.19, 0.035], [0.0, 0.04]], { segs: 24, col: [0.9, 0.9, 0.9] });
  green.gb.add(lid, mat4(0.35, yTop - 0.03, 0, 0, 0, 0));
  const cap = new GB();
  lathe(cap, [[0.0, 0.0], [0.065, 0.0], [0.068, 0.05, true], [0.06, 0.06], [0.0, 0.065]], { segs: 18, col: [0.03, 0.03, 0.03] });
  trim.gb.add(cap, mat4(0.35, yTop + 0.005, 0, 0, 0, 0));
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    rboxM(trim.gb, 0.35 + Math.cos(a) * 0.068, yTop + 0.03, Math.sin(a) * 0.068, 0.008, 0.045, 0.012, 0, -a, 0, { r: 0, col: [0.03, 0.03, 0.03] });
  }
  // gauge: a squat dome on a boss
  cyl(trim.gb, -0.3, yTop - 0.02, 0.15, 0.05, 0.06, { segs: 14, col: [0.04, 0.04, 0.04] });
  const dome = new GB();
  lathe(dome, [[0.0, 0.0], [0.042, 0.0], [0.036, 0.025], [0.0, 0.035]], { segs: 14, col: [0.75, 0.78, 0.8] });
  brass.gb.add(dome, mat4(-0.3, yTop + 0.04, 0.15, 0, 0, 0));
  // vent mushroom
  cyl(trim.gb, -0.55, yTop - 0.02, -0.25, 0.02, 0.1, { segs: 10, col: [0.04, 0.04, 0.04] });
  cyl(trim.gb, -0.55, yTop + 0.08, -0.25, 0.05, 0.03, { segs: 14, col: [0.04, 0.04, 0.04] });
  // outlet: valve on the -x end low down, a copper line into the slab
  const xo = -hl - 0.01, yo = ys + 0.25;
  cyl(brass.gb, 0, 0, 0, 0.025, 0.08, { segs: 10, col: [0.8, 0.65, 0.35], m: mat4(xo, yo, 0.2, 0, 0, Math.PI / 2) });
  rboxM(brass.gb, xo - 0.09, yo, 0.2, 0.05, 0.05, 0.05, 0, 0, 0, { r: 0.006, seg: 1, col: [0.8, 0.65, 0.35] });
  rboxM(trim.gb, xo - 0.09, yo + 0.04, 0.2, 0.09, 0.012, 0.025, 0, 0, 0, { r: 0.004, seg: 1, col: [0.5, 0.05, 0.03] });
  k.tube(brass, [[xo - 0.11, yo, 0.2], [xo - 0.16, yo - 0.02, 0.2], [xo - 0.17, ys + 0.02, 0.25]], 0.006, { radial: 6, segs: 8, col: [0.85, 0.5, 0.32] });
  // moulded nameplate area on the front (blank)
  rbox(green.gb, -0.1, ys + 0.86, Dz / 2 - 0.016, 0.36, 0.16, 0.012, { r: 0.004, seg: 1, col: [1.15, 1.15, 1.15], tile: green.tile });
  k.cbox(0, ys + H / 2, 0, hl, H / 2, Dz / 2);
  k.cbox(0, ys / 2, 0, hl + 0.15, ys / 2, Dz / 2 + 0.15);
  return finish(k, { kind: 'oilTank', material: 'wood', surface: 'plastic', hx: hl + 0.15, hz: Dz / 2 + 0.15, h: ys + H + 0.07, mass: 300, pen: 0.6, cover: 'low', stops: false });
}

// =============================================================================================
// registry
// =============================================================================================
export const YARD = {
  car: buildCar,
  van: buildVan,
  shed: buildShed,
  hedge: buildHedge,
  fence: buildFence,
  bench: buildBench,
  logPile: buildLogPile,
  skip: buildSkip,
  acUnit: buildAcUnit,
  oilTank: buildOilTank,
};

/** Build one yard blueprint by kind name (seeded): same seed, same object. */
export function yardBlueprint(kind, seed = 1, opts = {}) {
  const f = YARD[kind];
  if (!f) throw new Error('houseyard: unknown kind ' + kind);
  return f(mulberry32(seed), opts);
}
