// Procedural PBR textures and shared materials for furniture (interior objects). Same approach as
// proptex.js: typed arrays -> DataTextures, generated once on first use, shared by every instance.
//
// FurnMat.get(type, colour?) returns a cached base material { mat, tile } where tile = metres per
// texture repeat (furniture geometry writes UVs in metres / tile). Materials carry
// userData.marks = the SurfaceFx mark style for that surface (fabric tears, veneer splinters, ...).
import * as THREE from 'three';
import { mulberry32, fbm, PropTex } from './proptex.js';

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const sstep = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => a + (b - a) * t;
const put = (d, i, r, g, b, a = 1) => {
  d[i] = clamp01(r) * 255;
  d[i + 1] = clamp01(g) * 255;
  d[i + 2] = clamp01(b) * 255;
  d[i + 3] = clamp01(a) * 255;
};

function dataTex(data, w, h, { srgb = false, repeat = true, aniso = 8 } = {}) {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  else t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}

function heightToNormal(hf, w, h, strength, wrap = true) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const ym = wrap ? ((y - 1 + h) % h) * w : Math.max(0, y - 1) * w;
    const yp = wrap ? ((y + 1) % h) * w : Math.min(h - 1, y + 1) * w;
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

function stampLine(f, w, h, x0, y0, x1, y1, width, val) {
  const R = Math.ceil(width / 2 + 1);
  const minX = Math.floor(Math.min(x0, x1)) - R, maxX = Math.ceil(Math.max(x0, x1)) + R;
  const minY = Math.floor(Math.min(y0, y1)) - R, maxY = Math.ceil(Math.max(y0, y1)) + R;
  const vx = x1 - x0, vy = y1 - y0;
  const L2 = vx * vx + vy * vy || 1e-6;
  for (let py = minY; py <= maxY; py++) {
    const y = ((py % h) + h) % h;
    for (let px = minX; px <= maxX; px++) {
      const t = clamp01(((px - x0) * vx + (py - y0) * vy) / L2);
      const d = Math.hypot(px - x0 - vx * t, py - y0 - vy * t);
      const a = val * clamp01(width / 2 - d + 0.5);
      if (a <= 0) continue;
      const x = ((px % w) + w) % w;
      const i = y * w + x;
      if (a > f[i]) f[i] = a;
    }
  }
}

// ---- upholstery: twill-ish weave of heathered yarn, tiles every 0.16 m ----------------------
function makeFabric(size = 512, seed = 5101) {
  const rng = mulberry32(seed);
  const n = size * size;
  const T = 96;
  const cell = size / T;
  const large = fbm(size, size, 4, 4, 5, seed + 1);
  const heather = fbm(size, size, 48, 192, 2, seed + 2);
  const heather2 = fbm(size, size, 192, 48, 2, seed + 3);
  const slub = fbm(size, size, 2, 64, 3, seed + 4);
  const tA = new Float32Array(T), tB = new Float32Array(T);
  for (let i = 0; i < T; i++) {
    tA[i] = 0.94 + rng() * 0.1;
    tB[i] = 0.94 + rng() * 0.1;
  }
  const hf = new Float32Array(n);
  const albedo = new Uint8Array(n * 4);
  const rough = new Uint8Array(n * 4);
  for (let y = 0; y < size; y++) {
    const j = Math.floor(y / cell);
    const fv = (y + 0.5) / cell - j - 0.5;
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const c = Math.floor(x / cell);
      const fu = (x + 0.5) / cell - c - 0.5;
      const over = ((c + j * 2) % 3) < 1 ? 1 : 0; // 2/1 twill: diagonal ribs
      const wA = Math.max(0, 1 - Math.abs(fu) / 0.48);
      const wB = Math.max(0, 1 - Math.abs(fv) / 0.48);
      const hA = Math.sqrt(wA) * (over ? 1 : 0.55);
      const hB = Math.sqrt(wB) * (over ? 0.55 : 1);
      const top = hA > hB;
      const th = Math.max(hA, hB);
      const yarn = top ? tA[c] * (0.82 + heather[i] * 0.3) : tB[j] * (0.82 + heather2[i] * 0.3);
      const g = rng();
      let v = yarn * (0.62 + th * 0.38) * (0.9 + (large[i] - 0.5) * 0.14 + (slub[i] - 0.5) * 0.08 + (g - 0.5) * 0.05);
      put(albedo, i * 4, v * 0.86, v * 0.85, v * 0.83);
      hf[i] = th * 1.4 + (g - 0.5) * 0.25 + (slub[i] - 0.5) * 0.3;
      const ro = 0.92 + (g - 0.5) * 0.08 - th * 0.06;
      put(rough, i * 4, ro, ro, ro);
    }
  }
  return {
    map: dataTex(albedo, size, size, { srgb: true }),
    normalMap: dataTex(heightToNormal(hf, size, size, 1.6), size, size),
    roughnessMap: dataTex(rough, size, size),
    tile: 0.16,
  };
}

// ---- varnished hardwood veneer: VR rows of boards stacked along v, grain along u -------------
// u repeat = 1.6 m, v repeat = 1.2 m (each board 0.2 m wide)
export const VENEER_ROWS = 6;
function makeVeneer(size = 1024, seed = 6203) {
  const rng = mulberry32(seed);
  const n = size * size;
  const rh = size / VENEER_ROWS;
  const warp = fbm(size, size, 3, VENEER_ROWS * 2, 4, seed + 1);
  const fibre = fbm(size, size, 4, 160, 3, seed + 2, 0.6);
  const pores = fbm(size, size, 96, 512, 1, seed + 3);
  const blotch = fbm(size, size, 4, VENEER_ROWS * 2, 4, seed + 4);
  const flake = fbm(size, size, 64, 24, 2, seed + 5);
  const rows = [];
  for (let r = 0; r < VENEER_ROWS; r++) {
    rows.push({
      tone: 0.86 + rng() * 0.22,
      warm: (rng() - 0.5) * 0.06,
      freq: 0.11 + rng() * 0.12,
      phase: rng() * 6.283,
      arch: 0.3 + rng() * 0.9, // cathedral figure strength
      ax: rng() * size,
      slope: (rng() - 0.5) * 0.03,
    });
  }
  const hf = new Float32Array(n);
  const albedo = new Uint8Array(n * 4);
  const rough = new Uint8Array(n * 4);
  for (let y = 0; y < size; y++) {
    const r = Math.min(VENEER_ROWS - 1, Math.floor(y / rh));
    const R = rows[r];
    const ly = y - r * rh;
    const edge = Math.min(ly, rh - 1 - ly);
    const joint = 1 - sstep(0, 1.6, edge);
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      // flat-sawn figure: rings arch around a centre that drifts along the board
      let dx = x - R.ax;
      if (dx > size / 2) dx -= size;
      if (dx < -size / 2) dx += size;
      const cy = rh * 0.5 + Math.sin(dx * 0.006 + R.phase) * rh * 0.2;
      const dy = ly - cy + (warp[i] - 0.5) * 30 + x * R.slope;
      const q = Math.sqrt(Math.abs(dy) * rh * 0.5 + (dx * dx) * 0.0006 * R.arch) + (fibre[i] - 0.5) * 3;
      const ring = 0.5 + 0.5 * Math.sin(q * R.freq * 6.283 * 0.5 + R.phase);
      const late = Math.pow(ring, 5) * (0.5 + 0.5 * sstep(0.3, 0.7, fibre[i]));
      const pore = sstep(0.62, 0.8, pores[i]) * (0.4 + late);
      let tone = (0.82 + (fibre[i] - 0.5) * 0.16 - late * 0.3 - pore * 0.12 + (blotch[i] - 0.5) * 0.12) * R.tone;
      tone += sstep(0.72, 0.9, flake[i]) * 0.05; // ray flecks
      const dk = 1 - joint * 0.5;
      put(albedo, i * 4, tone * (0.8 + R.warm) * dk, tone * 0.6 * dk, tone * (0.39 - R.warm) * dk);
      hf[i] = -pore * 0.9 - joint * 2.0 + late * 0.2 + (fibre[i] - 0.5) * 0.2;
      const ro = 0.78 + pore * 0.22 + joint * 0.2 - (blotch[i] - 0.5) * 0.08;
      put(rough, i * 4, ro, ro, ro);
    }
  }
  return {
    map: dataTex(albedo, size, size, { srgb: true }),
    normalMap: dataTex(heightToNormal(hf, size, size, 0.9), size, size),
    roughnessMap: dataTex(rough, size, size),
    tileU: 1.1,
    tileV: 0.85,
  };
}

// ---- smooth paint / enamel / plastic: orange peel and faint wear; tiles every 0.5 m ----------
function makeSmooth(size = 256, seed = 7307) {
  const n = size * size;
  const peel = fbm(size, size, 24, 24, 3, seed + 1, 0.55);
  const large = fbm(size, size, 3, 3, 4, seed + 2);
  const smudge = fbm(size, size, 6, 6, 4, seed + 3);
  const hf = new Float32Array(n);
  const albedo = new Uint8Array(n * 4);
  const rough = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const v = 0.96 + (large[i] - 0.5) * 0.06;
    put(albedo, i * 4, v, v, v);
    hf[i] = peel[i];
    const ro = 0.86 + (peel[i] - 0.5) * 0.08 + sstep(0.6, 0.85, smudge[i]) * 0.14;
    put(rough, i * 4, ro, ro, ro);
  }
  return {
    map: dataTex(albedo, size, size, { srgb: true }),
    normalMap: dataTex(heightToNormal(hf, size, size, 0.6), size, size),
    roughnessMap: dataTex(rough, size, size),
    tile: 0.5,
  };
}

// ---- brushed stainless steel: grain along u; tiles every 0.5 m -------------------------------
function makeBrushed(size = 512, seed = 8101) {
  const n = size * size;
  const st = fbm(size, size, 2, 256, 2, seed + 1);
  const st2 = fbm(size, size, 4, 128, 3, seed + 2);
  const large = fbm(size, size, 3, 3, 4, seed + 3);
  const smudge = fbm(size, size, 5, 5, 4, seed + 4);
  const hf = new Float32Array(n);
  const albedo = new Uint8Array(n * 4);
  const rough = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const s = st[i] * 0.6 + st2[i] * 0.4;
    const v = 0.78 + (s - 0.5) * 0.12 + (large[i] - 0.5) * 0.05;
    put(albedo, i * 4, v, v * 1.0, v * 1.01);
    hf[i] = s;
    const ro = 0.75 + (s - 0.5) * 0.35 + sstep(0.55, 0.85, smudge[i]) * 0.25;
    put(rough, i * 4, ro, ro, ro);
  }
  return {
    map: dataTex(albedo, size, size, { srgb: true }),
    normalMap: dataTex(heightToNormal(hf, size, size, 0.5), size, size),
    roughnessMap: dataTex(rough, size, size),
    tile: 0.5,
  };
}

// ---- polished granite worktop; tiles every 0.8 m ---------------------------------------------
function makeGranite(size = 512, seed = 9203) {
  const rng = mulberry32(seed);
  const n = size * size;
  const a = fbm(size, size, 64, 64, 2, seed + 1);
  const b = fbm(size, size, 128, 128, 1, seed + 2);
  const c = fbm(size, size, 32, 32, 3, seed + 3);
  const cloud = fbm(size, size, 4, 4, 4, seed + 4);
  const albedo = new Uint8Array(n * 4);
  const rough = new Uint8Array(n * 4);
  const hf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const g = rng();
    let r = 0.06, gg = 0.06, bb = 0.065;
    const k = a[i] * 0.55 + b[i] * 0.45;
    if (k > 0.62) { r = 0.42; gg = 0.4; bb = 0.39; }
    if (k > 0.74) { r = 0.7; gg = 0.68; bb = 0.64; }
    if (c[i] > 0.7 && k > 0.5) { r = 0.38; gg = 0.27; bb = 0.24; } // feldspar
    const m = (cloud[i] - 0.5) * 0.05;
    const mica = g > 0.997 ? 0.4 : 0;
    put(albedo, i * 4, r + m + mica, gg + m + mica, bb + m + mica);
    const ro = 0.9 + (g - 0.5) * 0.1 - mica;
    put(rough, i * 4, ro, ro, ro);
    hf[i] = (g - 0.5) * 0.05;
  }
  return {
    map: dataTex(albedo, size, size, { srgb: true }),
    normalMap: dataTex(heightToNormal(hf, size, size, 0.3), size, size),
    roughnessMap: dataTex(rough, size, size),
    tile: 0.8,
  };
}

// ---- kraft cardboard; tiles every 0.5 m -------------------------------------------------------
function makeCardboard(size = 512, seed = 1103) {
  const rng = mulberry32(seed);
  const n = size * size;
  const fib = fbm(size, size, 64, 16, 3, seed + 1);
  const large = fbm(size, size, 4, 4, 5, seed + 2);
  const stain = fbm(size, size, 6, 6, 4, seed + 3);
  const flute = new Float32Array(n);
  const albedo = new Uint8Array(n * 4);
  const rough = new Uint8Array(n * 4);
  const hf = new Float32Array(n);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const g = rng();
      flute[i] = 0.5 + 0.5 * Math.cos((x / size) * 6.283 * 64); // corrugation telegraphing through
      let v = 0.9 + (fib[i] - 0.5) * 0.18 + (large[i] - 0.5) * 0.16 + (g - 0.5) * 0.05 + (flute[i] - 0.5) * 0.03;
      v -= sstep(0.62, 0.8, stain[i]) * 0.14;
      put(albedo, i * 4, v * 0.64, v * 0.49, v * 0.32);
      hf[i] = flute[i] * 0.25 + (fib[i] - 0.5) * 0.4 + (g - 0.5) * 0.1;
      const ro = 0.95 + (g - 0.5) * 0.05;
      put(rough, i * 4, ro, ro, ro);
    }
  }
  return {
    map: dataTex(albedo, size, size, { srgb: true }),
    normalMap: dataTex(heightToNormal(hf, size, size, 0.9), size, size),
    roughnessMap: dataTex(rough, size, size),
    tile: 0.5,
  };
}

// ---- rug: a Persian-style pattern over the whole rug (no tiling), pile in the normal map -----
function makeRug(size = 512, seed = 1201) {
  const rng = mulberry32(seed);
  const n = size * size;
  const pile = fbm(size, size, 128, 128, 2, seed + 1);
  const wear = fbm(size, size, 4, 4, 5, seed + 2);
  const albedo = new Uint8Array(n * 4);
  const hf = new Float32Array(n);
  const RED = [0.42, 0.07, 0.06], NAVY = [0.06, 0.08, 0.2], CREAM = [0.78, 0.7, 0.55], GOLD = [0.66, 0.46, 0.16], DARK = [0.1, 0.05, 0.04];
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const eb = Math.min(u, 1 - u, v, 1 - v); // distance to the edge (0..0.5)
      let c;
      if (eb < 0.02) c = CREAM;
      else if (eb < 0.03) c = DARK;
      else if (eb < 0.1) {
        // border: repeating rosettes
        const t = (eb - 0.03) / 0.07;
        const along = u < 0.1 || u > 0.9 ? v : u;
        const ros = Math.cos(along * 6.283 * 10) * Math.cos((t - 0.5) * 3.1416 * 1.0);
        c = ros > 0.45 ? GOLD : ros > 0.1 ? CREAM : NAVY;
        if (t < 0.08 || t > 0.92) c = GOLD;
      } else if (eb < 0.11) c = DARK;
      else {
        // field: medallion in the middle, lattice of small motifs
        const px = (u - 0.5) * 2, py = (v - 0.5) * 2;
        const md = Math.abs(px) * 0.9 + Math.abs(py) * 1.3;
        const lat = Math.cos(u * 6.283 * 7) * Math.cos(v * 6.283 * 7);
        c = RED;
        if (lat > 0.75) c = NAVY;
        else if (lat > 0.55) c = CREAM;
        if (md < 0.55) {
          const rr = Math.cos(md * 30);
          c = md < 0.12 ? GOLD : rr > 0.6 ? CREAM : rr > -0.2 ? NAVY : RED;
        }
        const corner = Math.min(Math.hypot(px - 1, py - 1), Math.hypot(px + 1, py - 1), Math.hypot(px - 1, py + 1), Math.hypot(px + 1, py + 1));
        if (corner < 0.45 && Math.cos(corner * 26) > 0.2) c = NAVY;
      }
      const g = rng();
      const k = (0.86 + (pile[i] - 0.5) * 0.3 + (g - 0.5) * 0.08) * (1 - sstep(0.6, 0.85, wear[i]) * 0.25);
      put(albedo, i * 4, c[0] * k, c[1] * k, c[2] * k);
      hf[i] = pile[i] * 0.6 + g * 0.4;
    }
  }
  return {
    map: dataTex(albedo, size, size, { srgb: true, repeat: false }),
    normalMap: dataTex(heightToNormal(hf, size, size, 1.5), size, size),
    tile: 1,
  };
}

// ---- book spines: 8 designs side by side (u), the spine height along v --------------------------
export const BOOK_DESIGNS = 8;
function makeBooks(size = 512, seed = 1301) {
  const rng = mulberry32(seed);
  const n = size * size;
  const cloth = fbm(size, size, 64, 64, 2, seed + 1);
  const wear = fbm(size, size, 8, 8, 3, seed + 2);
  const albedo = new Uint8Array(n * 4);
  const rough = new Uint8Array(n * 4);
  const W = size / BOOK_DESIGNS;
  const designs = [];
  for (let d = 0; d < BOOK_DESIGNS; d++) {
    designs.push({
      bands: rng() < 0.6,
      bandY: 0.08 + rng() * 0.06,
      title: [0.3 + rng() * 0.25, 0.55 + rng() * 0.25],
      label: rng() < 0.4,
      dark: rng() < 0.5,
    });
  }
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const d = designs[Math.floor(x / W)];
      const u = (x % W) / W;
      let k = 0.72 + (cloth[i] - 0.5) * 0.12;
      let gold = 0;
      const edgeU = Math.min(u, 1 - u);
      k *= 0.75 + 0.25 * sstep(0, 0.15, edgeU); // rounded spine shading
      if (d.bands && (Math.abs(v - d.bandY) < 0.008 || Math.abs(v - (1 - d.bandY)) < 0.008)) gold = 1;
      if (v > d.title[0] && v < d.title[1] && edgeU > 0.25) {
        if (d.label) k = 0.95; // paper label
        else {
          // a column of "letters"
          const row = Math.floor(((v - d.title[0]) / (d.title[1] - d.title[0])) * 14);
          if ((row % 2 === 0 && edgeU > 0.32 && rng() < 0.7)) gold = 0.9;
        }
      }
      k *= 1 - sstep(0.6, 0.9, wear[i]) * 0.2;
      if (gold > 0) put(albedo, i * 4, mix(k, 1.0, gold), mix(k, 0.85, gold), mix(k, 0.5, gold));
      else put(albedo, i * 4, k, k, k);
      const ro = gold > 0 ? 0.45 : 0.85;
      put(rough, i * 4, ro, ro, gold > 0 ? 0.8 : 0);
    }
  }
  return { map: dataTex(albedo, size, size, { srgb: true }), roughnessMap: dataTex(rough, size, size), tile: 1 };
}

// ---- paintings / prints: 2 x 2 atlas -----------------------------------------------------------
function makePaintings(size = 512, seed = 1409) {
  const rng = mulberry32(seed);
  const n = size * size;
  const h = size / 2;
  const nA = fbm(size, size, 6, 6, 6, seed + 1);
  const nB = fbm(size, size, 24, 24, 4, seed + 2);
  const canvas = fbm(size, size, 128, 128, 1, seed + 3);
  const albedo = new Uint8Array(n * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const q = (y >= h ? 2 : 0) + (x >= h ? 1 : 0);
      const u = (x % h) / h, v = (y % h) / h;
      let r, g, b;
      if (q === 0) {
        // landscape: sky, distant hills, a field
        const hor = 0.45 + (nA[i] - 0.5) * 0.25;
        if (v > hor) {
          const t = (v - hor) / (1 - hor);
          r = mix(0.85, 0.45, t); g = mix(0.78, 0.6, t); b = mix(0.62, 0.8, t);
          const cl = sstep(0.55, 0.75, nB[i]) * t;
          r = mix(r, 0.95, cl); g = mix(g, 0.94, cl); b = mix(b, 0.92, cl);
        } else {
          const t = v / hor;
          r = mix(0.25, 0.45, t) * (0.8 + nB[i] * 0.4); g = mix(0.32, 0.5, t) * (0.8 + nB[i] * 0.4); b = mix(0.12, 0.35, t);
        }
      } else if (q === 1) {
        // colour field abstract
        const band = v < 0.42 ? 0 : v < 0.5 ? 1 : 2;
        const cols = [[0.55, 0.12, 0.08], [0.15, 0.1, 0.08], [0.85, 0.45, 0.12]];
        const c = cols[band];
        const k = 0.85 + (nB[i] - 0.5) * 0.3;
        r = c[0] * k; g = c[1] * k; b = c[2] * k;
      } else if (q === 2) {
        // sea and sky
        const hor = 0.5;
        if (v > hor) { r = 0.7 + nA[i] * 0.2; g = 0.75 + nA[i] * 0.15; b = 0.82; }
        else {
          const wv = 0.5 + 0.5 * Math.sin(u * 40 + nB[i] * 6 + v * 90);
          r = 0.12 + wv * 0.1; g = 0.25 + wv * 0.12; b = 0.38 + wv * 0.12;
        }
      } else {
        // dark still life: a lit bowl on a table
        const d = Math.hypot((u - 0.5) * 1.3, v - 0.45);
        r = 0.08 + nA[i] * 0.06; g = 0.06 + nA[i] * 0.04; b = 0.04;
        if (d < 0.2) { const k = 1 - d / 0.2; r += 0.6 * k; g += 0.4 * k; b += 0.1 * k; }
        if (v < 0.25) { r = 0.22; g = 0.12; b = 0.06; }
      }
      const k = 0.92 + (canvas[i] - 0.5) * 0.16;
      put(albedo, i * 4, r * k, g * k, b * k);
    }
  }
  return { map: dataTex(albedo, size, size, { srgb: true, repeat: false }), tile: 1 };
}

// ---- TV picture (emissive) ---------------------------------------------------------------------
function makeScreen(w = 256, h = 160, seed = 1511) {
  const n = w * h;
  const nA = fbm(w, h, 4, 4, 4, seed + 1);
  const data = new Uint8Array(n * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const u = x / w, v = y / h;
      // studio backdrop
      let r = 0.05 + 0.15 * v, g = 0.12 + 0.2 * v, b = 0.3 + 0.35 * v;
      r += (nA[i] - 0.5) * 0.08; g += (nA[i] - 0.5) * 0.08;
      // presenter
      const head = Math.hypot((u - 0.38) / 0.06, (v - 0.62) / 0.1);
      const body = (Math.abs(u - 0.38) < 0.14 - (v - 0.2) * 0.1 && v < 0.5) ? 1 : 0;
      if (head < 1) { r = 0.75; g = 0.55; b = 0.45; }
      if (body) { r = 0.12; g = 0.13; b = 0.18; }
      // inset picture and the caption bar
      if (u > 0.58 && u < 0.92 && v > 0.45 && v < 0.85) { r = 0.6 + nA[i] * 0.3; g = 0.5 + nA[i] * 0.2; b = 0.3; }
      if (v < 0.16 && v > 0.05) { r = 0.75; g = 0.1; b = 0.1; if (u > 0.2 && v < 0.12) { r = g = b = 0.9; } }
      put(data, i * 4, r, g, b);
    }
  }
  return { map: dataTex(data, w, h, { srgb: true, repeat: false }) };
}

// ---- leaf card (alpha) ---------------------------------------------------------------------------
function makeLeaf(size = 128, seed = 1601) {
  const n = size * size;
  const nz = fbm(size, size, 8, 8, 3, seed);
  const data = new Uint8Array(n * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const u = x / size - 0.5, v = y / size; // the leaf runs along v from its stalk at v = 0
      const wdt = 0.42 * Math.sin(Math.PI * Math.min(1, v * 1.02)) * (1 - v * 0.25);
      const inside = Math.abs(u) < wdt ? 1 : 0;
      const vein = Math.abs(u) < 0.012 ? 1 : 0;
      const side = Math.abs(Math.abs(u) - (v - 0.1) * 0.6 % 0.12) < 0.008 ? 0.5 : 0;
      const k = 0.75 + nz[i] * 0.4 - Math.abs(u) * 0.3;
      const r = (vein ? 0.45 : 0.16 + side * 0.06) * k, g = (vein ? 0.55 : 0.36 + side * 0.08) * k, b = (vein ? 0.25 : 0.08) * k;
      put(data, i * 4, r, g, b, inside);
    }
  }
  return { map: dataTex(data, size, size, { srgb: true, repeat: false }) };
}

const cache = {};
const once = (key, make) => () => cache[key] || (cache[key] = make());
export const FurnTex = {
  fabric: once('fabric', () => makeFabric(512)),
  veneer: once('veneer', () => makeVeneer(1024)),
  smooth: once('smooth', () => makeSmooth(256)),
  brushed: once('brushed', () => makeBrushed(512)),
  granite: once('granite', () => makeGranite(512)),
  cardboard: once('cardboard', () => makeCardboard(512)),
  rug: once('rug', () => makeRug(512)),
  books: once('books', () => makeBooks(512)),
  paintings: once('paintings', () => makePaintings(512)),
  screen: once('screen', () => makeScreen(256, 160)),
  leaf: once('leaf', () => makeLeaf(128)),
};

export function setFurnTextureAnisotropy(a) {
  for (const k in cache) for (const name in cache[k]) {
    const t = cache[k][name];
    if (t && t.isTexture) {
      t.anisotropy = a;
      t.needsUpdate = true;
    }
  }
}

// =============================================================================================
// materials
// =============================================================================================
// Object-space mottling (no two instances alike) multiplied into the base colour, like the yard
// props, but gentler: interiors are clean.
function patchMottle(mat, amount, seedVec) {
  const uniforms = { uFSeed: { value: seedVec }, uFAmt: { value: amount }, uFNoise: { value: PropTex.noise() } };
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev(sh, r);
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFObj;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFObj = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFObj;\nuniform vec3 uFSeed;\nuniform float uFAmt;\nuniform sampler2D uFNoise;')
      // vertex colour and mottling go in BEFORE the texture, so surface marks painted after the
      // texture (SurfaceFx) are not tinted by them
      .replace(
        '#include <map_fragment>',
        `{
          #if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
            diffuseColor.rgb *= vColor.rgb;
          #endif
          vec3 fP = vFObj * 1.7 + uFSeed;
          float fA = texture2D(uFNoise, fP.xy * 0.31 + fP.z * vec2(0.23, 0.17)).r;
          float fB = texture2D(uFNoise, fP.zy * 0.53 + fP.x * vec2(0.11, 0.19) + 0.5).g;
          diffuseColor.rgb *= 1.0 + (fA * 0.6 + fB * 0.4 - 0.5) * 2.0 * uFAmt;
        }
        #include <map_fragment>`
      )
      .replace('#include <color_fragment>', '');
  };
  const prevKey = mat.customProgramCacheKey ? mat.customProgramCacheKey() : '';
  mat.customProgramCacheKey = () => prevKey + '|furn1';
  return mat;
}

// glass: mostly reflection. Premultiplied output so the reflection is not dimmed by the low
// opacity, and alpha climbs with the Fresnel term towards grazing angles.
function patchGlass(mat) {
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <opaque_fragment>',
      `{
        float gFr = pow(1.0 - clamp(abs(dot(normalize(vViewPosition), normal)), 0.0, 1.0), 5.0);
        float gA = clamp(diffuseColor.a + gFr * 0.75, 0.0, 1.0);
        gl_FragColor = vec4(totalDiffuse * gA + totalSpecular * (1.0 + gFr) + totalEmissiveRadiance, gA);
      }`
    );
  };
  mat.customProgramCacheKey = () => 'glass1';
  mat.blending = THREE.CustomBlending;
  mat.blendSrc = THREE.OneFactor;
  mat.blendDst = THREE.OneMinusSrcAlphaFactor;
  return mat;
}

const MAT_CACHE = new Map();
let seedN = 0;
const seedVec = () => {
  const r = mulberry32(0x51ed + seedN++ * 7919);
  return new THREE.Vector3(r() * 40, r() * 40, r() * 40);
};

/**
 * Shared base material. type:
 *   fabric cotton leather veneer paint enamel plastic rubber brushed chrome blackmetal brass
 *   granite ceramic glass mirror screen books paper cardboard leaf soil rug shade bulb water
 * colour: hex (sRGB). Returns { mat, tile: [tileU, tileV] }.
 */
export function furnMat(type, color = 0xffffff, opts = {}) {
  const key = type + ':' + (typeof color === 'number' ? color.toString(16) : color) + ':' + (opts.key || '');
  let e = MAT_CACHE.get(key);
  if (e) return e;
  let m, tile = [1, 1], marks = 'concrete';
  const S = (o) => new THREE.MeshStandardMaterial({ vertexColors: true, ...o });
  if (type === 'fabric' || type === 'cotton') {
    const t = FurnTex.fabric();
    m = S({ map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap, roughness: 1, metalness: 0 });
    m.normalScale.set(type === 'cotton' ? 0.5 : 0.9, type === 'cotton' ? 0.5 : 0.9);
    tile = type === 'cotton' ? [0.08, 0.08] : [t.tile, t.tile];
    marks = 'fabric';
    patchMottle(m, type === 'cotton' ? 0.03 : 0.06, seedVec());
  } else if (type === 'leather') {
    const t = FurnTex.smooth();
    m = S({ map: t.map, normalMap: FurnTex.granite().normalMap, roughnessMap: t.roughnessMap, roughness: 0.55, metalness: 0 });
    m.normalScale.set(2.5, 2.5);
    tile = [0.12, 0.12];
    marks = 'fabric';
    patchMottle(m, 0.1, seedVec());
  } else if (type === 'veneer') {
    const t = FurnTex.veneer();
    m = S({ map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap, roughness: opts.rough ?? 0.55, metalness: 0 });
    m.normalScale.set(0.6, 0.6);
    tile = [t.tileU, t.tileV];
    marks = 'veneer';
    patchMottle(m, 0.05, seedVec());
  } else if (type === 'paint' || type === 'enamel' || type === 'plastic') {
    const t = FurnTex.smooth();
    const rough = opts.rough ?? (type === 'enamel' ? 0.22 : type === 'plastic' ? 0.42 : 0.6);
    m = S({ map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap, roughness: rough, metalness: 0 });
    m.normalScale.set(0.25, 0.25);
    tile = [t.tile, t.tile];
    marks = type === 'enamel' ? 'sheet' : type === 'plastic' ? 'plastic' : 'veneer';
    patchMottle(m, 0.03, seedVec());
  } else if (type === 'rubber') {
    m = S({ roughness: 0.9, metalness: 0 });
    marks = 'plastic';
  } else if (type === 'brushed') {
    const t = FurnTex.brushed();
    m = S({ map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap, roughness: 0.45, metalness: 1 });
    m.normalScale.set(0.3, 0.3);
    tile = [t.tile, t.tile];
    marks = 'sheet';
  } else if (type === 'chrome' || type === 'brass') {
    m = S({ roughness: type === 'brass' ? 0.3 : 0.12, metalness: 1 });
    marks = 'metal';
  } else if (type === 'blackmetal') {
    const t = FurnTex.smooth();
    m = S({ normalMap: t.normalMap, roughnessMap: t.roughnessMap, roughness: 0.55, metalness: 0.6 });
    m.normalScale.set(0.4, 0.4);
    tile = [0.3, 0.3];
    marks = 'metal';
  } else if (type === 'granite') {
    const t = FurnTex.granite();
    m = S({ map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap, roughness: 0.22, metalness: 0 });
    tile = [t.tile, t.tile];
    marks = 'ceramic';
  } else if (type === 'ceramic') {
    const t = FurnTex.smooth();
    m = S({ normalMap: t.normalMap, roughness: opts.rough ?? 0.08, metalness: 0 });
    m.normalScale.set(0.12, 0.12);
    tile = [0.8, 0.8];
    marks = 'ceramic';
  } else if (type === 'glass') {
    m = new THREE.MeshStandardMaterial({ roughness: 0.03, metalness: 0, transparent: true, opacity: opts.opacity ?? 0.08, depthWrite: false, envMapIntensity: 1.0 });
    patchGlass(m);
    marks = 'glass';
  } else if (type === 'mirror') {
    m = S({ roughness: 0.02, metalness: 1, envMapIntensity: 0.55 });
    marks = 'glass';
  } else if (type === 'screen') {
    const t = FurnTex.screen();
    m = S({ color: 0x0a0b0d, roughness: 0.12, metalness: 0, emissiveMap: t.map, emissive: 0xffffff, emissiveIntensity: opts.on === false ? 0 : 0.9 });
    marks = 'screen';
  } else if (type === 'books') {
    const t = FurnTex.books();
    m = S({ map: t.map, roughnessMap: t.roughnessMap, metalnessMap: t.roughnessMap, roughness: 1, metalness: 1 });
    marks = 'cardboard';
  } else if (type === 'paper') {
    const t = FurnTex.paintings();
    m = S({ map: t.map, roughness: 0.75, metalness: 0 });
    marks = 'cardboard';
  } else if (type === 'cardboard') {
    const t = FurnTex.cardboard();
    m = S({ map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap, roughness: 1, metalness: 0 });
    m.normalScale.set(0.6, 0.6);
    tile = [t.tile, t.tile];
    marks = 'cardboard';
    patchMottle(m, 0.08, seedVec());
  } else if (type === 'leaf') {
    const t = FurnTex.leaf();
    m = S({ map: t.map, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.6, metalness: 0 });
    marks = 'fabric';
  } else if (type === 'soil') {
    m = S({ roughness: 1, metalness: 0, normalMap: FurnTex.granite().normalMap });
    m.normalScale.set(3, 3);
    tile = [0.2, 0.2];
    marks = 'plaster';
  } else if (type === 'rug') {
    const t = FurnTex.rug();
    m = S({ map: t.map, normalMap: t.normalMap, roughness: 1, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    marks = 'fabric';
  } else if (type === 'shade') {
    // lamp shade: thin fabric, glows when the lamp is on
    const t = FurnTex.fabric();
    // (lit: the bulb sits a hand's width away, so the cloth itself answers little to light or it burns out)
    m = S({ map: t.map, normalMap: t.normalMap, roughness: 0.95, metalness: 0, side: THREE.DoubleSide, color: opts.on === false ? 0xffffff : 0x4a443c, emissive: 0xffc98a, emissiveIntensity: opts.on === false ? 0 : 0.55 });
    tile = [0.1, 0.1];
    marks = 'fabric';
  } else if (type === 'bulb') {
    m = S({ roughness: 0.3, metalness: 0, emissive: 0xffd9a8, emissiveIntensity: opts.on === false ? 0 : 1.5 });
    marks = 'glass';
  } else if (type === 'water') {
    m = S({ roughness: 0.05, metalness: 0, transparent: true, opacity: 0.6 });
    marks = 'glass';
  } else if (type === 'plaster') {
    const t = FurnTex.smooth();
    m = S({ map: t.map, normalMap: t.normalMap, roughness: 0.9, metalness: 0 });
    tile = [0.6, 0.6];
    marks = 'plaster';
  } else throw new Error('furnmat: unknown type ' + type);
  if (type !== 'glass' && !m.customProgramCacheKey().includes('furn1')) patchMottle(m, 0, seedVec());
  if (m.color && type !== 'glass' && type !== 'screen') m.color.set(color);
  else if (type === 'glass') m.color.set(color === 0xffffff ? 0xdde8e4 : color);
  m.userData.marks = opts.marks || marks;
  m.userData.furnType = type;
  m.name = 'furn:' + type;
  e = { mat: m, tile, marks: m.userData.marks, type };
  MAT_CACHE.set(key, e);
  return e;
}
