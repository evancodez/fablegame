// Procedural textures and the shared materials of the Depot map (structure only: slabs, blockwork,
// sheet cladding, plasterboard, office floors, yard asphalt, chain link, roller doors, steel deck...).
// Same approach as proptex.js: typed arrays -> DataTextures, generated once on first use.
//
// Every material here is a MeshStandardMaterial with vertex colours (tint) and
//   userData.tile  [u, v] metres per texture repeat (DMB writes UVs from world position / tile)
//   userData.marks the SurfaceFx mark style for props made of it
// and is patched by patchDepotLights(): lamps of the depot are masked to the boxes they may light
// (see the lamp mask below), so a lamp never shines through a wall into the next room.
import * as THREE from 'three';
import { mulberry32, fbm, PropTex } from './proptex.js';

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const sstep = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => a + (b - a) * t;

function dataTex(data, w, h, { srgb = false, aniso = 8 } = {}) {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}
function heightToNormal(hf, w, h, strength) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const ym = ((y - 1 + h) % h) * w, yp = ((y + 1) % h) * w;
    for (let x = 0; x < w; x++) {
      const xm = (x - 1 + w) % w, xp = (x + 1) % w;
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
// albedo [r,g,b] arrays (linear-ish 0..1, stored as sRGB), height, roughness -> texture set
function texSet(w, h, R, G, B, H, Ro, nStrength, A = null) {
  const n = w * h;
  const col = new Uint8Array(n * 4), rough = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    col[i * 4] = clamp01(R[i]) * 255;
    col[i * 4 + 1] = clamp01(G[i]) * 255;
    col[i * 4 + 2] = clamp01(B[i]) * 255;
    col[i * 4 + 3] = A ? clamp01(A[i]) * 255 : 255;
    const r = clamp01(Ro[i]) * 255;
    rough[i * 4] = r;
    rough[i * 4 + 1] = r;
    rough[i * 4 + 2] = r;
    rough[i * 4 + 3] = 255;
  }
  return { map: dataTex(col, w, h, { srgb: true }), normalMap: dataTex(heightToNormal(H, w, h, nStrength), w, h), roughnessMap: dataTex(rough, w, h) };
}
const F = (n) => new Float32Array(n);

// ---- power-floated concrete slab, 4 m square with saw-cut joints on its edges ---------------------
function makeSlab(S = 1024, seed = 4101) {
  const n = S * S, rng = mulberry32(seed);
  const large = fbm(S, S, 3, 3, 5, seed + 1), mid = fbm(S, S, 12, 12, 5, seed + 2), fine = fbm(S, S, 128, 128, 2, seed + 3, 0.6);
  const swirl = fbm(S, S, 20, 20, 3, seed + 4), stain = fbm(S, S, 4, 4, 5, seed + 5), tyre = fbm(S, S, 2, 32, 4, seed + 6);
  const R = F(n), G = F(n), B = F(n), H = F(n), Ro = F(n);
  const px = S / 4; // pixels per metre
  // a few oil drips (dark round blots)
  const blots = [];
  for (let i = 0; i < 9; i++) blots.push([rng() * S, rng() * S, (0.05 + rng() * 0.25) * px, 0.3 + rng() * 0.5]);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      // saw cut: 4 mm wide, dark, along the tile edge (x = 0, y = 0)
      const ex = Math.min(x, S - x), ey = Math.min(y, S - y);
      const cut = Math.max(1 - sstep(0.6, 2.2, ex), 1 - sstep(0.6, 2.2, ey));
      let v = 0.56 + (large[i] - 0.5) * 0.16 + (mid[i] - 0.5) * 0.08 + (fine[i] - 0.5) * 0.06;
      // trowel burnish: arcs of slightly darker, shinier concrete
      const sw = Math.abs(Math.sin(swirl[i] * 18.0));
      const burn = sstep(0.82, 1.0, sw) * 0.5;
      v *= 1 - burn * 0.06;
      // tyre paths of the forklifts: long faint dark bands
      const ty = sstep(0.62, 0.8, tyre[i]) * 0.12;
      v *= 1 - ty;
      let dark = sstep(0.62, 0.85, stain[i]) * 0.18;
      for (const [bx, by, br, bk] of blots) {
        const dx = Math.abs(x - bx), dy = Math.abs(y - by);
        const d = Math.hypot(Math.min(dx, S - dx), Math.min(dy, S - dy));
        if (d < br * 1.3) dark = Math.max(dark, bk * (1 - sstep(br * 0.6, br * 1.3, d)) * (0.7 + 0.3 * mid[i]));
      }
      v *= 1 - dark;
      v *= 1 - cut * 0.55;
      R[i] = v * 1.0;
      G[i] = v * 0.985;
      B[i] = v * 0.955;
      H[i] = fine[i] * 0.12 + mid[i] * 0.05 - cut * 0.8;
      Ro[i] = 0.62 - burn * 0.22 - dark * 0.3 + (fine[i] - 0.5) * 0.12 + cut * 0.3;
    }
  }
  return texSet(S, S, R, G, B, H, Ro, 2.5);
}

// ---- concrete blockwork: 440 x 215 blocks, 10 mm recessed joints, stretcher bond -----------------
// texture covers 1.8 m x 1.8 m: 4 blocks of 0.45 m across, 8 courses of 0.225 m
function makeBlock(S = 1024, seed = 4202) {
  const n = S * S, rng = mulberry32(seed);
  const mid = fbm(S, S, 10, 10, 5, seed + 1), fine = fbm(S, S, 160, 160, 2, seed + 2, 0.7), large = fbm(S, S, 3, 3, 4, seed + 3);
  const R = F(n), G = F(n), B = F(n), H = F(n), Ro = F(n);
  const bw = S / 4, bh = S / 8, j = (0.011 / 1.8) * S; // joint in px
  const tones = [];
  for (let i = 0; i < 64; i++) tones.push(0.92 + rng() * 0.16);
  // bug holes
  const pits = F(n);
  for (let i = 0; i < 2600; i++) {
    const cx = rng() * S, cy = rng() * S, r = 0.6 + rng() * 1.8;
    const R2 = Math.ceil(r + 1);
    for (let dy = -R2; dy <= R2; dy++) for (let dx = -R2; dx <= R2; dx++) {
      const xx = ((Math.round(cx) + dx) % S + S) % S, yy = ((Math.round(cy) + dy) % S + S) % S;
      const d = Math.hypot(dx, dy);
      if (d < r) pits[yy * S + xx] = Math.max(pits[yy * S + xx], 1 - d / r);
    }
  }
  for (let y = 0; y < S; y++) {
    const row = Math.floor(y / bh), yy = y - row * bh;
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const off = row % 2 ? bw / 2 : 0;
      const xs = (x + off) % S, col = Math.floor(xs / bw), xx = xs - col * bw;
      const dj = Math.min(xx, bw - xx, yy, bh - yy);
      const joint = 1 - sstep(j * 0.35, j * 0.75, dj);
      const tone = tones[(row * 4 + col) % 64];
      let v = 0.62 * tone + (mid[i] - 0.5) * 0.08 + (fine[i] - 0.5) * 0.1 + (large[i] - 0.5) * 0.05;
      v *= 1 - pits[i] * 0.35;
      const m = 0.55 + (fine[i] - 0.5) * 0.05; // mortar
      v = mix(v, m, joint);
      R[i] = v;
      G[i] = v * 0.99;
      B[i] = v * 0.97;
      H[i] = (1 - joint) * 0.6 + fine[i] * 0.15 - pits[i] * 0.3;
      Ro[i] = 0.92 - joint * 0.02;
    }
  }
  return texSet(S, S, R, G, B, H, Ro, 3.0);
}

// ---- trapezoidal sheet cladding: ribs every 0.25 m (texture 1 m wide, 2 m high) ------------------
// The ribs are in the normal map (the real sheet is flat geometry); paint weathering in the albedo.
function makeCladding(W = 512, Hh = 1024, seed = 4303) {
  const n = W * Hh;
  const streak = fbm(W, Hh, 24, 2, 4, seed + 1), blot = fbm(W, Hh, 4, 8, 5, seed + 2), fine = fbm(W, Hh, 96, 192, 2, seed + 3);
  const R = F(n), G = F(n), B = F(n), H = F(n), Ro = F(n);
  const pitch = W / 4; // 0.25 m
  for (let y = 0; y < Hh; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const u = (x % pitch) / pitch; // 0..1 across one rib period
      // profile: crest 0.18 of the period, flanks 0.12, pan the rest
      let h;
      if (u < 0.09 || u > 0.91) h = 1;
      else if (u < 0.21) h = 1 - (u - 0.09) / 0.12;
      else if (u > 0.79) h = (u - 0.79) / 0.12;
      else h = 0;
      // two small stiffening ribs in the pan
      const s1 = Math.abs(u - 0.4), s2 = Math.abs(u - 0.6);
      h += Math.max(0, 1 - Math.min(s1, s2) / 0.02) * 0.08;
      let v = 0.8 + (fine[i] - 0.5) * 0.05;
      // run-off streaks below the crests, grime blooms
      const st = sstep(0.55, 0.85, streak[i]) * 0.14;
      v *= 1 - st - sstep(0.6, 0.9, blot[i]) * 0.12;
      R[i] = v;
      G[i] = v;
      B[i] = v;
      H[i] = h * 4.0 + fine[i] * 0.02;
      Ro[i] = 0.5 + st * 0.6 + (fine[i] - 0.5) * 0.1;
    }
  }
  return texSet(W, Hh, R, G, B, H, Ro, 1.4);
}

// ---- painted plasterboard: very soft orange peel, scuffs near the floor ----------------------------
function makePlaster(S = 512, seed = 4404) {
  const n = S * S;
  const peel = fbm(S, S, 64, 64, 3, seed + 1, 0.6), blot = fbm(S, S, 4, 4, 5, seed + 2);
  const R = F(n), G = F(n), B = F(n), H = F(n), Ro = F(n);
  for (let i = 0; i < n; i++) {
    const v = 0.86 + (blot[i] - 0.5) * 0.05;
    R[i] = v;
    G[i] = v;
    B[i] = v;
    H[i] = peel[i] * 0.4;
    Ro[i] = 0.82 + (peel[i] - 0.5) * 0.1;
  }
  return texSet(S, S, R, G, B, H, Ro, 1.2);
}

// ---- office vinyl tiles: 0.3 m squares, speckled, alternating tone (texture 1.2 m) ------------------
function makeVinyl(S = 512, seed = 4505) {
  const n = S * S, rng = mulberry32(seed);
  const fine = fbm(S, S, 128, 128, 2, seed + 1, 0.7), mid = fbm(S, S, 8, 8, 4, seed + 2), scuff = fbm(S, S, 6, 30, 4, seed + 3);
  const R = F(n), G = F(n), B = F(n), H = F(n), Ro = F(n);
  const t = S / 4;
  const tones = [];
  for (let i = 0; i < 16; i++) tones.push(0.93 + rng() * 0.12);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const cx = Math.floor(x / t), cy = Math.floor(y / t);
      const dx = Math.min(x % t, t - (x % t)), dy = Math.min(y % t, t - (y % t));
      const seam = 1 - sstep(0.3, 1.4, Math.min(dx, dy));
      const sp = fine[i] > 0.78 ? 0.75 : fine[i] < 0.2 ? 1.18 : 1;
      let v = 0.7 * tones[(cy % 4) * 4 + (cx % 4)] * sp + (mid[i] - 0.5) * 0.05;
      v *= 1 - sstep(0.7, 0.95, scuff[i]) * 0.15;
      v *= 1 - seam * 0.25;
      R[i] = v;
      G[i] = v * 0.98;
      B[i] = v * 0.94;
      H[i] = -seam * 0.5 + fine[i] * 0.04;
      Ro[i] = 0.45 + sstep(0.7, 0.95, scuff[i]) * 0.2 + seam * 0.3;
    }
  }
  return texSet(S, S, R, G, B, H, Ro, 2.0);
}

// ---- carpet tiles: 0.5 m squares, pile laid in alternating directions (texture 1 m) ---------------
function makeCarpet(S = 512, seed = 4606) {
  const n = S * S;
  const fA = fbm(S, S, 128, 16, 2, seed + 1, 0.7), fB = fbm(S, S, 16, 128, 2, seed + 2, 0.7), fine = fbm(S, S, 200, 200, 1, seed + 3), wear = fbm(S, S, 4, 4, 4, seed + 4);
  const R = F(n), G = F(n), B = F(n), H = F(n), Ro = F(n);
  const t = S / 2;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const cx = Math.floor(x / t), cy = Math.floor(y / t);
      const d = Math.min(x % t, t - (x % t), y % t, t - (y % t));
      const seam = 1 - sstep(0.5, 2.0, d);
      const dir = (cx + cy) % 2 ? fA[i] : fB[i];
      let v = 0.75 + (dir - 0.5) * 0.18 + (fine[i] - 0.5) * 0.2;
      v *= 1 - sstep(0.6, 0.9, wear[i]) * 0.1 - seam * 0.2;
      R[i] = v;
      G[i] = v;
      B[i] = v;
      H[i] = fine[i] * 0.5 + dir * 0.3 - seam * 0.4;
      Ro[i] = 0.97;
    }
  }
  return texSet(S, S, R, G, B, H, Ro, 1.6);
}

// ---- suspended ceiling: 0.6 m mineral tiles in a white T-bar grid (texture 1.2 m) -----------------
function makeCeilingTiles(S = 512, seed = 4707) {
  const n = S * S;
  const fis = fbm(S, S, 96, 96, 2, seed + 1, 0.7), stain = fbm(S, S, 3, 3, 4, seed + 2);
  const R = F(n), G = F(n), B = F(n), H = F(n), Ro = F(n);
  const t = S / 2, bar = (0.024 / 1.2) * S;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const d = Math.min(x % t, t - (x % t), y % t, t - (y % t));
      const isBar = d < bar / 2 ? 1 : 0;
      const bevel = sstep(bar / 2, bar / 2 + 3, d);
      let v = isBar ? 0.92 : 0.86 - (fis[i] > 0.7 ? 0.08 : 0) - sstep(0.75, 0.95, stain[i]) * 0.18;
      R[i] = v;
      G[i] = v * 0.99;
      B[i] = v * (isBar ? 0.99 : 0.95);
      H[i] = isBar ? 0.4 : bevel * 0.2 + fis[i] * 0.1 - 0.2;
      Ro[i] = isBar ? 0.4 : 0.95;
    }
  }
  return texSet(S, S, R, G, B, H, Ro, 2.0);
}

// ---- yard asphalt: dark, open aggregate, patches and oil (texture 3 m) ------------------------------
function makeAsphalt(S = 1024, seed = 4808) {
  const n = S * S;
  const agg = fbm(S, S, 220, 220, 2, seed + 1, 0.7), mid = fbm(S, S, 10, 10, 5, seed + 2), patch = fbm(S, S, 3, 3, 4, seed + 3), crack = fbm(S, S, 24, 24, 4, seed + 4);
  const R = F(n), G = F(n), B = F(n), H = F(n), Ro = F(n);
  for (let i = 0; i < n; i++) {
    const stone = sstep(0.55, 0.75, agg[i]);
    let v = 0.2 + stone * 0.16 + (mid[i] - 0.5) * 0.06;
    const p = sstep(0.62, 0.66, patch[i]);
    v = mix(v, v * 0.7, p);
    const cr = 1 - sstep(0.0, 0.02, Math.abs(crack[i] - 0.5));
    v *= 1 - cr * 0.5;
    R[i] = v;
    G[i] = v * 0.99;
    B[i] = v * 0.97;
    H[i] = stone * 0.6 - cr * 0.6 + agg[i] * 0.2;
    Ro[i] = 0.88 - stone * 0.12 - p * 0.15;
  }
  return texSet(S, S, R, G, B, H, Ro, 3.0);
}

// ---- chain link: 50 mm diamonds of galvanised wire (alpha), texture 0.5 m ---------------------------
function makeChainLink(S = 512) {
  const n = S * S;
  const R = F(n), G = F(n), B = F(n), H = F(n), Ro = F(n), A = F(n);
  const cells = 10; // diamonds across the texture
  const wire = 0.06; // wire half width in cell units
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const u = (x / S) * cells, v = (y / S) * cells;
      // two families of diagonal wires
      const a = u + v, b = u - v;
      const da = Math.abs(a - Math.round(a)), db = Math.abs(b - Math.round(b));
      const d = Math.min(da, db);
      const on = 1 - sstep(wire * 0.6, wire, d);
      const round = Math.sqrt(Math.max(0, 1 - (d / wire) ** 2));
      const k = 0.72 + round * 0.25;
      R[i] = k;
      G[i] = k;
      B[i] = k * 0.98;
      H[i] = round;
      Ro[i] = 0.45;
      A[i] = on;
    }
  }
  return texSet(S, S, R, G, B, H, Ro, 2.0, A);
}

// ---- roller door curtain: 75 mm interlocking slats (texture 1 m x 0.6 m) ----------------------------
function makeSlats(W = 256, Hh = 512, seed = 4909) {
  const n = W * Hh;
  const streak = fbm(W, Hh, 16, 4, 4, seed + 1), fine = fbm(W, Hh, 64, 128, 2, seed + 2);
  const R = F(n), G = F(n), B = F(n), H = F(n), Ro = F(n);
  const p = Hh / 8;
  for (let y = 0; y < Hh; y++) {
    const t = (y % p) / p;
    const prof = Math.sin(t * Math.PI) * 0.8 + (t < 0.1 ? -0.6 : 0);
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const v = 0.82 - sstep(0.6, 0.9, streak[i]) * 0.12 - (t < 0.08 ? 0.25 : 0);
      R[i] = v;
      G[i] = v;
      B[i] = v;
      H[i] = prof + fine[i] * 0.03;
      Ro[i] = 0.42 + sstep(0.6, 0.9, streak[i]) * 0.3;
    }
  }
  return texSet(W, Hh, R, G, B, H, Ro, 2.5);
}

// ---- chequer plate: raised lozenges in 30 mm pitch (texture 0.3 m) ----------------------------------
function makeChequer(S = 512, seed = 5010) {
  const n = S * S;
  const fine = fbm(S, S, 64, 64, 3, seed + 1), wear = fbm(S, S, 4, 4, 4, seed + 2);
  const R = F(n), G = F(n), B = F(n), H = F(n), Ro = F(n);
  const cell = S / 10;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
      const u = (x % cell) / cell - 0.5, v = (y % cell) / cell - 0.5;
      // lozenge along one diagonal, alternating direction
      const s = (cx + cy) % 2 ? 1 : -1;
      const a = (u + s * v) / Math.SQRT2, b = (u - s * v) / Math.SQRT2;
      const d = (a / 0.32) ** 2 + (b / 0.07) ** 2;
      const bump = 1 - sstep(0.6, 1.0, d);
      const worn = sstep(0.5, 0.8, wear[i]);
      const k = 0.55 + (fine[i] - 0.5) * 0.1 + bump * worn * 0.25;
      R[i] = k;
      G[i] = k;
      B[i] = k * 0.98;
      H[i] = bump + fine[i] * 0.05;
      Ro[i] = 0.55 - bump * worn * 0.3;
    }
  }
  return texSet(S, S, R, G, B, H, Ro, 3.0);
}

// ---- hazard stripes: yellow / black 45 degree bands, worn (texture 0.6 m) --------------------------
function makeHazard(S = 256, seed = 5111) {
  const n = S * S;
  const wear = fbm(S, S, 16, 16, 4, seed + 1), fine = fbm(S, S, 64, 64, 2, seed + 2);
  const R = F(n), G = F(n), B = F(n), H = F(n), Ro = F(n);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const band = ((x + y) / S) * 4;
      const yel = band - Math.floor(band) < 0.5;
      const chip = sstep(0.72, 0.8, wear[i]);
      let r = yel ? 0.9 : 0.06, g = yel ? 0.68 : 0.06, b = yel ? 0.05 : 0.06;
      r = mix(r, 0.45, chip);
      g = mix(g, 0.44, chip);
      b = mix(b, 0.42, chip);
      R[i] = r * (0.92 + fine[i] * 0.1);
      G[i] = g * (0.92 + fine[i] * 0.1);
      B[i] = b * (0.92 + fine[i] * 0.1);
      H[i] = -chip * 0.2;
      Ro[i] = 0.55 + chip * 0.3;
    }
  }
  return texSet(S, S, R, G, B, H, Ro, 1.0);
}

const cache = {};
const once = (k, f) => () => cache[k] || (cache[k] = f());
export const DepotTex = {
  slab: once('slab', () => makeSlab()),
  block: once('block', () => makeBlock()),
  cladding: once('cladding', () => makeCladding()),
  plaster: once('plaster', () => makePlaster()),
  vinyl: once('vinyl', () => makeVinyl()),
  carpet: once('carpet', () => makeCarpet()),
  ceiling: once('ceiling', () => makeCeilingTiles()),
  asphalt: once('asphalt', () => makeAsphalt()),
  chain: once('chain', () => makeChainLink()),
  slats: once('slats', () => makeSlats()),
  chequer: once('chequer', () => makeChequer()),
  hazard: once('hazard', () => makeHazard()),
};

// =============================================================================================
// lamp mask
// =============================================================================================
// Every depot lamp is a PointLight whose decay carries its index: decay = LAMP_DECAY + k * 1e-4
// (k = 1..MAX_LAMPS). The mask texture holds, per lamp, up to three boxes (world x0, z0, x1, z1 and
// y0, y1) it may light, plus an optional downward cone. A fragment outside all of a lamp's boxes
// gets nothing from it. Lights whose decay is not one of these codes (furniture lamps, blasts, the
// other map's lamps) are untouched. Outdoor lamps use "everything but these interiors" instead:
// boxes flagged as exclusions (row 1 .z = -1).
export const LAMP_DECAY = 1.25;
export const MAX_LAMPS = 40;
const BOXES = 3;
const maskData = new Float32Array(MAX_LAMPS * BOXES * 2 * 4);
const maskTex = new THREE.DataTexture(maskData, MAX_LAMPS * BOXES, 2, THREE.RGBAFormat, THREE.FloatType);
maskTex.magFilter = maskTex.minFilter = THREE.NearestFilter;
maskTex.generateMipmaps = false;
maskTex.needsUpdate = true;
export const depotUniforms = { uDLMask: { value: maskTex } };

/**
 * Set lamp k's boxes (k = 1..MAX_LAMPS).
 * boxes: [{ x0, z0, x1, z1, y0, y1, exclude? }] (max 3); cone: [cosOuter, cosInner] of a downward
 * cone about the lamp (null = all round). With exclude boxes the lamp lights everything outside them.
 */
export function setLampMask(k, boxes, cone = null) {
  const W = MAX_LAMPS * BOXES;
  for (let b = 0; b < BOXES; b++) {
    const col = (k - 1) * BOXES + b;
    const i0 = col * 4, i1 = (W + col) * 4;
    const B = boxes[b];
    if (B) {
      maskData[i0] = B.x0;
      maskData[i0 + 1] = B.z0;
      maskData[i0 + 2] = B.x1;
      maskData[i0 + 3] = B.z1;
      maskData[i1] = B.y0 ?? -100;
      maskData[i1 + 1] = B.y1 ?? 100;
      maskData[i1 + 2] = B.exclude ? -1 : 1;
    } else {
      maskData.fill(0, i0, i0 + 4);
      maskData[i1] = maskData[i1 + 1] = maskData[i1 + 2] = 0;
    }
    // cone on the first box's row
    maskData[i1 + 3] = b === 0 && cone ? cone[0] : b === 1 && cone ? cone[1] : 0;
  }
  maskTex.needsUpdate = true;
}
export function clearLampMasks() {
  maskData.fill(0);
  maskTex.needsUpdate = true;
}

const MASK_GLSL = /* glsl */ `
uniform highp sampler2D uDLMask;
varying vec3 vDLW;
float dlBoxes( int k, vec3 lp ) {
  // lp: the light's position (view space) -> cone test
  float inc = 0.0; float anyInc = 0.0; float exc = 1.0;
  for ( int b = 0; b < ${BOXES}; b ++ ) {
    int col = ( k - 1 ) * ${BOXES} + b;
    vec4 r0 = texelFetch( uDLMask, ivec2( col, 0 ), 0 );
    vec4 r1 = texelFetch( uDLMask, ivec2( col, 1 ), 0 );
    if ( r1.z == 0.0 ) continue;
    float m = 0.04;
    float inside = smoothstep( r0.x - m, r0.x + m * 0.25, vDLW.x ) * ( 1.0 - smoothstep( r0.z - m * 0.25, r0.z + m, vDLW.x ) )
                 * smoothstep( r0.y - m, r0.y + m * 0.25, vDLW.z ) * ( 1.0 - smoothstep( r0.w - m * 0.25, r0.w + m, vDLW.z ) )
                 * step( r1.x - m, vDLW.y ) * step( vDLW.y, r1.y + m );
    if ( r1.z > 0.0 ) { inc = max( inc, inside ); anyInc = 1.0; }
    else exc *= 1.0 - inside;
  }
  return ( anyInc > 0.5 ? inc : 1.0 ) * exc;
}
float dlMask( float decay, vec3 lpos, vec3 gpos ) {
  float kf = ( decay - ${LAMP_DECAY.toFixed(4)} ) * 10000.0;
  int k = int( floor( kf + 0.5 ) );
  if ( k < 1 || k > ${MAX_LAMPS} || abs( kf - float( k ) ) > 0.3 ) return 1.0;
  float m = dlBoxes( k, lpos );
  // downward cone (cos outer / inner on row 1 .w of the first two boxes)
  int c0 = ( k - 1 ) * ${BOXES};
  float co = texelFetch( uDLMask, ivec2( c0, 1 ), 0 ).w;
  float ci = texelFetch( uDLMask, ivec2( c0 + 1, 1 ), 0 ).w;
  if ( ci > co && co > -1.0 && ci > 0.0 ) {
    vec3 d = gpos - lpos;
    float l = max( length( d ), 1e-4 );
    vec3 dn = normalize( ( viewMatrix * vec4( 0.0, -1.0, 0.0, 0.0 ) ).xyz );
    float c = dot( d / l, dn );
    m *= mix( 0.06, 1.0, smoothstep( co, ci, c ) );
  }
  return m;
}
`;

/** Patch a material so the depot's lamps are masked on it (wraps any onBeforeCompile already set). */
export function patchDepotLights(mat) {
  if (mat.userData.depotLights) return mat;
  mat.userData.depotLights = true;
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey ? mat.customProgramCacheKey() : '';
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(mat, sh, r);
    sh.uniforms.uDLMask = depotUniforms.uDLMask;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vDLW;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvDLW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
    const chunk = THREE.ShaderChunk.lights_fragment_begin
      .replace('getPointLightInfo( pointLight, geometryPosition, directLight );', 'getPointLightInfo( pointLight, geometryPosition, directLight );\n\t\tdirectLight.color *= dlMask( pointLight.decay, pointLight.position, geometryPosition );')
      .replace('getSpotLightInfo( spotLight, geometryPosition, directLight );', 'getSpotLightInfo( spotLight, geometryPosition, directLight );\n\t\tdirectLight.color *= dlMask( spotLight.decay, spotLight.position, geometryPosition );');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + MASK_GLSL).replace('#include <lights_fragment_begin>', chunk);
  };
  mat.customProgramCacheKey = () => prevKey + '|dlm1';
  return mat;
}

// =============================================================================================
// materials
// =============================================================================================
// world-space mottling against visible tiling on big surfaces (multiplies the albedo)
function patchMottle(mat, amount, scale) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(mat, sh, r);
    sh.uniforms.uDMNoise = { value: PropTex.noise() };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vDMW;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvDMW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vDMW;\nuniform sampler2D uDMNoise;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        {
          vec3 p = vDMW * ${scale.toFixed(4)};
          float a = texture2D( uDMNoise, p.xz + p.y * vec2( 0.37, 0.21 ) ).r;
          float b = texture2D( uDMNoise, p.zy * 2.3 + p.x * vec2( 0.11, 0.29 ) + 0.5 ).g;
          diffuseColor.rgb *= 1.0 + ( a * 0.65 + b * 0.35 - 0.5 ) * ${(amount * 2).toFixed(3)};
        }`
      );
  };
  const k = mat.customProgramCacheKey ? mat.customProgramCacheKey() : '';
  mat.customProgramCacheKey = () => k + '|dmot' + amount + ':' + scale;
}

let MATS = null;
/**
 * The shared structure materials, by name. Each has userData.tile and userData.marks.
 * Vertex colours tint them (DMB writes linear colours).
 */
export function depotMaterials() {
  if (MATS) return MATS;
  const M = {};
  const std = (name, set, o = {}) => {
    const m = new THREE.MeshStandardMaterial({
      map: (set && set.map) || null, normalMap: (set && set.normalMap) || null, roughnessMap: (set && set.roughnessMap) || null,
      roughness: o.rough ?? 1, metalness: o.metal ?? 0, vertexColors: true, side: o.side ?? THREE.FrontSide,
      transparent: !!o.transparent, alphaTest: o.alphaTest ?? 0, envMapIntensity: o.env ?? 1,
    });
    if (o.ns) m.normalScale.set(o.ns, o.ns);
    if (o.polygonOffset) {
      m.polygonOffset = true;
      m.polygonOffsetFactor = -2;
      m.polygonOffsetUnits = -2;
    }
    if (o.mottle) patchMottle(m, o.mottle, o.mottleScale ?? 0.07);
    patchDepotLights(m);
    m.name = 'depot:' + name;
    m.userData.tile = o.tile || [1, 1];
    m.userData.marks = o.marks || 'concrete';
    M[name] = m;
    return m;
  };
  const T = DepotTex;
  std('slab', T.slab(), { tile: [4, 4], mottle: 0.12, mottleScale: 0.035, marks: 'concrete' });
  std('block', T.block(), { tile: [1.8, 1.8], ns: 0.9, mottle: 0.06, marks: 'concrete' });
  std('blockPaint', T.block(), { tile: [1.8, 1.8], ns: 0.55, rough: 0.85, mottle: 0.04, marks: 'concrete' });
  std('cladding', T.cladding(), { tile: [1, 2], metal: 0.35, rough: 1, ns: 1.0, mottle: 0.05, marks: 'sheet' });
  std('plaster', T.plaster(), { tile: [2, 2], ns: 0.5, mottle: 0.03, marks: 'plaster' });
  std('vinyl', T.vinyl(), { tile: [1.2, 1.2], mottle: 0.05, marks: 'plastic' });
  std('carpet', T.carpet(), { tile: [1, 1], mottle: 0.06, marks: 'fabric' });
  std('ceiling', T.ceiling(), { tile: [1.2, 1.2], marks: 'plaster' });
  std('asphalt', T.asphalt(), { tile: [3, 3], mottle: 0.14, mottleScale: 0.03, marks: 'concrete' });
  std('concrete', PropTex.concrete(), { tile: [2, 2], mottle: 0.08, marks: 'concrete' });
  std('chain', T.chain(), { tile: [0.5, 0.5], metal: 0.8, rough: 1, alphaTest: 0.5, side: THREE.DoubleSide, marks: 'metal' });
  std('slats', T.slats(), { tile: [1, 0.6], metal: 0.4, rough: 1, marks: 'sheet' });
  std('chequer', T.chequer(), { tile: [0.3, 0.3], metal: 0.85, rough: 1, marks: 'metal' });
  std('hazard', T.hazard(), { tile: [0.6, 0.6], marks: 'sheet' });
  // smooth painted steel (frames, posts, rails, door leaves, trims)
  std('steel', null, { rough: 0.5, metal: 0.6, marks: 'metal' });
  std('paintSteel', PropTex.paint(), { tile: [1.2, 1.2], rough: 1, metal: 1, marks: 'sheet' });
  std('galv', null, { rough: 0.38, metal: 0.9, marks: 'metal' });
  std('rubber', null, { rough: 0.85, metal: 0, marks: 'plastic' });
  std('wood', PropTex.wood(), { tile: [2, 2], marks: 'veneer' });
  std('trim', null, { rough: 0.55, metal: 0, marks: 'plastic' });
  std('linePaint', null, { rough: 0.7, polygonOffset: true, marks: 'concrete' });
  std('dark', null, { rough: 0.9, marks: 'concrete' });
  std('glassDark', null, { rough: 0.08, metal: 0.2, env: 1.4, marks: 'glass' });
  // lamp lenses: drawn by their glow alone while lit (see the fitting builders)
  MATS = M;
  return M;
}

export function setDepotTextureAnisotropy(a) {
  for (const k in cache) {
    for (const name in cache[k]) {
      const t = cache[k][name];
      if (t && t.isTexture) {
        t.anisotropy = a;
        t.needsUpdate = true;
      }
    }
  }
}

/**
 * Mask the depot's lamps on everything drawn by this object (a prop's mesh, furniture): materials that
 * surfaceFx cloned for the prop are patched in place; shared (cached) materials are cloned first so
 * the house's furniture elsewhere keeps its own shaders.
 */
export function maskObject(obj) {
  if (!obj) return;
  obj.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const fix = (m) => {
      if (!m || (m.userData && m.userData.depotLights) || !m.isMeshStandardMaterial) return m;
      if (m._sfxBase) return patchDepotLights(m);
      const c = m.clone();
      c._dlBase = m;
      return patchDepotLights(c);
    };
    o.material = Array.isArray(o.material) ? o.material.map(fix) : fix(o.material);
  });
}
