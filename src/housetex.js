// Procedural PBR textures and materials for the house: brick, plaster, floorboards, tiles, carpet,
// paving, grass, gravel, roof tiles, painted joinery, wallpaper. Everything is computed into typed
// arrays (row 0 = v 0) once, on first use, and shared.
//
// House materials carry a shader patch (patchHouse) that adds, in WORLD space so that neighbouring
// wall pieces match: large-scale mottling, streaks, dirt creeping up from the floor, damp stains,
// and a baked "daylight" factor: a small top-down map of how much sky light reaches each spot of
// the house (bright by the windows, dark in the corridors) that scales the ambient / environment
// light per fragment. See House._bakeDaylight.
import * as THREE from 'three';
import { fbm, mulberry32, PropTex } from './proptex.js';

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const sstep = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => a + (b - a) * t;
// integer hash -> [0, 1)
const hash2 = (i, j, s = 0) => {
  let h = (Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263) + Math.imul(s | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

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

let ANISO = 8;
const ALL_TEX = [];
function dataTex(data, w, h, { srgb = false } = {}) {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = ANISO;
  t.needsUpdate = true;
  ALL_TEX.push(t);
  return t;
}
const put = (d, i, r, g, b, a = 1) => {
  d[i] = clamp01(r) * 255;
  d[i + 1] = clamp01(g) * 255;
  d[i + 2] = clamp01(b) * 255;
  d[i + 3] = clamp01(a) * 255;
};
const pack = (S, albedo, hf, rough, nStrength) => ({
  map: dataTex(albedo, S, S, { srgb: true }),
  normalMap: dataTex(heightToNormal(hf, S, S, nStrength), S, S),
  roughnessMap: dataTex(rough, S, S),
});

// ---- facing brick, stretcher bond: 8 bricks x 32 courses = 1.8 m x 2.4 m ------------------------
function makeBrick(S = 1024, seed = 7101) {
  const NB = 8, NC = 32;
  const bw = S / NB, bh = S / NC;
  const mw = 5.4, mh = 4.4; // 10 mm joints
  const n = S * S;
  const large = fbm(S, S, 3, 3, 5, seed + 1);
  const mid = fbm(S, S, 16, 16, 5, seed + 2);
  const fine = fbm(S, S, 128, 128, 3, seed + 3, 0.65);
  const stain = fbm(S, S, 5, 9, 5, seed + 4);
  const rng = mulberry32(seed);
  const PAL = [
    [0.33, 0.19, 0.16], // burnt header
    [0.45, 0.25, 0.19], // brown
    [0.56, 0.3, 0.23], // red
    [0.6, 0.33, 0.24], // red, lighter
    [0.66, 0.41, 0.29], // orange buff
  ];
  const albedo = new Uint8Array(n * 4), rough = new Uint8Array(n * 4), hf = new Float32Array(n);
  for (let y = 0; y < S; y++) {
    const j = Math.floor(y / bh);
    const off = j & 1 ? bw / 2 : 0;
    const ly = y - j * bh;
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const xx = (x + off) % S;
      const bi = Math.floor(xx / bw);
      const lx = xx - bi * bw;
      const r1 = hash2(bi, j, seed), r2 = hash2(bi, j, seed + 9), r3 = hash2(bi, j, seed + 17);
      const wob = (mid[i] - 0.5) * 2.4 + (fine[i] - 0.5) * 1.6;
      const dx = Math.min(lx, bw - lx) - mw / 2 + wob;
      const dy = Math.min(ly, bh - ly) - mh / 2 + wob * 0.7;
      const d = Math.min(dx, dy);
      const face = sstep(-0.7, 1.3, d);
      const g = rng();
      const c = PAL[r1 < 0.1 ? 0 : r1 < 0.3 ? 1 : r1 < 0.62 ? 2 : r1 < 0.88 ? 3 : 4];
      // face: sandy, speckled, darker towards arrises, a light bloom of salts in patches
      let tone = (0.86 + r2 * 0.24) * (0.9 + (mid[i] - 0.5) * 0.3 + (fine[i] - 0.5) * 0.22 + (g - 0.5) * 0.08);
      if (g > 0.988) tone *= 0.55;
      tone *= 0.9 + 0.1 * sstep(0, 5, d);
      const salt = sstep(0.62, 0.88, large[i] * 0.6 + stain[i] * 0.4) * 0.22 * (0.4 + r3);
      const soot = sstep(0.6, 0.9, stain[i]) * 0.14;
      let br = mix(c[0] * tone, 0.74, salt) * (1 - soot), bg = mix(c[1] * tone, 0.71, salt) * (1 - soot), bb = mix(c[2] * tone, 0.67, salt) * (1 - soot);
      // mortar: buff grey, sandy
      const mt = 0.92 + (fine[i] - 0.5) * 0.3 + (g - 0.5) * 0.16 - soot * 0.5;
      const mr = 0.6 * mt, mg = 0.575 * mt, mb = 0.52 * mt;
      put(albedo, i * 4, mix(mr, br, face), mix(mg, bg, face), mix(mb, bb, face));
      const tilt = ((lx / bw - 0.5) * (r2 - 0.5) + (ly / bh - 0.5) * (r3 - 0.5)) * 0.5;
      const fh = 0.78 + (mid[i] - 0.5) * 0.22 + (fine[i] - 0.5) * 0.24 + (g - 0.5) * 0.06 + tilt + (r1 - 0.5) * 0.12;
      const mh2 = 0.28 + (fine[i] - 0.5) * 0.2 + (g - 0.5) * 0.1;
      hf[i] = mix(mh2, fh, face);
      const ro = mix(0.97, 0.86 + (fine[i] - 0.5) * 0.12, face);
      put(rough, i * 4, ro, ro, ro);
    }
  }
  return { ...pack(S, albedo, hf, rough, 3.2), tile: [1.8, 2.4] };
}

// ---- wall plaster under emulsion: near white (tinted per room), roller stipple -----------------
function makePlaster(S = 512, seed = 7211) {
  const n = S * S;
  const large = fbm(S, S, 3, 3, 4, seed + 1);
  const mid = fbm(S, S, 10, 10, 4, seed + 2);
  const fine = fbm(S, S, 72, 72, 3, seed + 3, 0.6);
  const stip = fbm(S, S, 160, 160, 2, seed + 4, 0.7);
  const rng = mulberry32(seed);
  const albedo = new Uint8Array(n * 4), rough = new Uint8Array(n * 4), hf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const g = rng();
    const v = 0.91 + (large[i] - 0.5) * 0.07 + (mid[i] - 0.5) * 0.05 + (fine[i] - 0.5) * 0.035 + (g - 0.5) * 0.012;
    put(albedo, i * 4, v, v * 0.995, v * 0.985);
    hf[i] = (mid[i] - 0.5) * 0.9 + (fine[i] - 0.5) * 0.55 + (stip[i] - 0.5) * 0.5 + (g - 0.5) * 0.06;
    const ro = 0.9 + (fine[i] - 0.5) * 0.1 - (large[i] - 0.5) * 0.06;
    put(rough, i * 4, ro, ro, ro);
  }
  return { ...pack(S, albedo, hf, rough, 1.15), tile: [1.6, 1.6] };
}

// ---- varnished oak floorboards: 16 boards of 125 mm, grain along u, 2 m x 2 m -------------------
function makeBoards(S = 1024, seed = 7307) {
  const ROWS = 16, rh = S / ROWS;
  const n = S * S;
  const rng = mulberry32(seed);
  const fibre = fbm(S, S, 4, 128, 3, seed + 1, 0.6);
  const fibre2 = fbm(S, S, 16, 512, 1, seed + 2);
  const warp = fbm(S, S, 3, ROWS, 3, seed + 3);
  const warp2 = fbm(S, S, 2, ROWS * 2, 3, seed + 4);
  const fine = fbm(S, S, 128, 256, 2, seed + 5, 0.7);
  const wear = fbm(S, S, 5, 5, 5, seed + 6);
  const rows = [];
  for (let r = 0; r < ROWS; r++) {
    const nj = 1 + (rng() < 0.45 ? 1 : 0);
    const joints = [];
    for (let k = 0; k < nj; k++) joints.push(Math.floor((k + 0.15 + rng() * 0.7) * (S / nj)));
    const segs = [];
    for (let k = 0; k <= nj; k++) {
      const nk = rng() < 0.3 ? 1 : 0;
      segs.push({
        tone: 0.82 + rng() * 0.3, warm: (rng() - 0.5) * 0.1, freq: 0.16 + rng() * 0.26, phase: rng() * 6.283, slope: (rng() - 0.5) * 0.04,
        knot: nk ? { x: rng() * S, y: rh * (0.25 + rng() * 0.5), r: 3 + rng() * 5 } : null,
      });
    }
    segs[nj] = segs[0]; // wraps around
    rows.push({ joints, segs });
  }
  const albedo = new Uint8Array(n * 4), rough = new Uint8Array(n * 4), hf = new Float32Array(n);
  for (let y = 0; y < S; y++) {
    const r = Math.min(ROWS - 1, Math.floor(y / rh));
    const R = rows[r];
    const ly = y - r * rh;
    const edge = Math.min(ly, rh - 1 - ly);
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      let k = 0, jd = 1e9;
      for (let q = 0; q < R.joints.length; q++) {
        if (x >= R.joints[q]) k = q + 1;
        const dj = Math.abs(x - R.joints[q]);
        if (dj < jd) jd = dj;
      }
      const B = R.segs[k];
      let qv = ly + (warp[i] - 0.5) * 34 + (fibre[i] - 0.5) * 4 + x * B.slope;
      let knot = 0;
      if (B.knot) {
        let dx = x - B.knot.x;
        if (dx > S / 2) dx -= S;
        else if (dx < -S / 2) dx += S;
        const dy = ly - B.knot.y;
        const d = Math.hypot(dx / 2.2, dy);
        qv += (dy >= 0 ? 1 : -1) * B.knot.r * 1.5 * Math.exp(-(d * d) / (B.knot.r * B.knot.r * 6));
        knot = 1 - sstep(B.knot.r * 0.5, B.knot.r, d);
      }
      const ring = 0.5 + 0.5 * Math.sin(qv * B.freq * (0.75 + warp2[i] * 0.5) + B.phase + warp2[i] * 9);
      const late = ring * ring * ring * (0.35 + 0.65 * sstep(0.25, 0.7, fibre[i]));
      const fb = fibre[i] * 0.6 + fibre2[i] * 0.4;
      const gap = 1 - sstep(0.3, 2.2, Math.min(edge, jd));
      // traffic wear: the varnish goes dull and pale along the middle of large patches
      const worn = sstep(0.52, 0.8, wear[i]);
      let tone = (0.8 + (fb - 0.5) * 0.36 - late * 0.26 + (fine[i] - 0.5) * 0.1) * B.tone;
      tone *= 1 - knot * 0.5;
      tone = mix(tone, tone * 1.1 + 0.03, worn * 0.5);
      const dk = 1 - gap * 0.78;
      put(albedo, i * 4, tone * (0.63 + B.warm) * dk, tone * 0.44 * dk, tone * (0.265 - B.warm * 0.5) * dk);
      hf[i] = late * 0.22 + (fb - 0.5) * 0.3 + (fine[i] - 0.5) * 0.12 - gap * 2.6 - sstep(0, 5, 5 - edge) * 0.25;
      const ro = mix(0.36 + (fb - 0.5) * 0.14 + late * 0.08, 0.68, worn * 0.8) + gap * 0.3;
      put(rough, i * 4, ro, ro, ro);
    }
  }
  return { ...pack(S, albedo, hf, rough, 1.3), tile: [2, 2] };
}

// ---- glazed ceramic tiles, 4 x 4 per repeat, near white (tinted); grout recessed and grubby -----
function makeTile(S = 512, seed = 7411) {
  const N = 4, ts = S / N, gw = 4.6;
  const n = S * S;
  const mid = fbm(S, S, 12, 12, 4, seed + 1);
  const fine = fbm(S, S, 96, 96, 2, seed + 2);
  const dirt = fbm(S, S, 6, 6, 4, seed + 3);
  const rng = mulberry32(seed);
  const albedo = new Uint8Array(n * 4), rough = new Uint8Array(n * 4), hf = new Float32Array(n);
  for (let y = 0; y < S; y++) {
    const tj = Math.floor(y / ts), ly = y - tj * ts;
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const ti = Math.floor(x / ts), lx = x - ti * ts;
      const r1 = hash2(ti, tj, seed), r2 = hash2(ti, tj, seed + 5), r3 = hash2(ti, tj, seed + 11);
      const d = Math.min(lx, ts - lx, ly, ts - ly) - gw / 2;
      const face = sstep(-0.5, 1.0, d);
      const pillow = sstep(0, 7, d);
      const g = rng();
      const tone = 0.93 + (r1 - 0.5) * 0.05 + (mid[i] - 0.5) * 0.03;
      const crz = g > 0.9993 ? 0.8 : 1; // the odd pinhole in the glaze
      const gd = 0.5 + (fine[i] - 0.5) * 0.2 - sstep(0.4, 0.8, dirt[i]) * 0.18 + (g - 0.5) * 0.08;
      put(albedo, i * 4, mix(gd, tone * crz, face), mix(gd * 0.97, tone * crz, face), mix(gd * 0.9, tone * 0.99 * crz, face));
      const tilt = (lx / ts - 0.5) * (r2 - 0.5) * 0.5 + (ly / ts - 0.5) * (r3 - 0.5) * 0.5;
      hf[i] = mix(0.3 + (g - 0.5) * 0.12, 0.72 + pillow * 0.28 + tilt + (mid[i] - 0.5) * 0.05, face);
      const ro = mix(0.93, 0.17 + (mid[i] - 0.5) * 0.1 + sstep(0.55, 0.9, dirt[i]) * 0.25, face);
      put(rough, i * 4, ro, ro, ro);
    }
  }
  return { ...pack(S, albedo, hf, rough, 1.5), tile: [0.6, 0.6] };
}

// ---- cut-pile carpet, neutral (tinted), 1 m ------------------------------------------------------
function makeCarpet(S = 512, seed = 7523) {
  const n = S * S;
  const large = fbm(S, S, 3, 3, 5, seed + 1);
  const mid = fbm(S, S, 24, 24, 4, seed + 2);
  const fine = fbm(S, S, 128, 128, 2, seed + 3, 0.8);
  const tread = fbm(S, S, 5, 5, 4, seed + 4);
  const rng = mulberry32(seed);
  const albedo = new Uint8Array(n * 4), rough = new Uint8Array(n * 4), hf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const g = rng(), g2 = rng();
    // pile lying different ways catches the light differently; trodden areas are flatter and darker
    const lay = (mid[i] - 0.5) * 0.16 + (large[i] - 0.5) * 0.1;
    const tr = sstep(0.5, 0.82, tread[i]);
    let v = 0.74 + lay + (fine[i] - 0.5) * 0.16 + (g - 0.5) * 0.2 - tr * 0.1;
    if (g2 > 0.992) v *= 0.7; // fluff and grit
    put(albedo, i * 4, v, v * 0.985, v * 0.96);
    hf[i] = (fine[i] - 0.5) * 0.9 + (g - 0.5) * 1.1 + (mid[i] - 0.5) * 0.5 * (1 - tr * 0.6);
    put(rough, i * 4, 1, 1, 1);
  }
  return { ...pack(S, albedo, hf, rough, 1.6), tile: [1, 1] };
}

// ---- concrete paving flags, 4 x 4 of 450 mm = 1.8 m; sandy joints with moss ----------------------
function makePaving(S = 512, seed = 7603) {
  const N = 4, ts = S / N, gw = 5;
  const n = S * S;
  const large = fbm(S, S, 3, 3, 5, seed + 1);
  const mid = fbm(S, S, 14, 14, 5, seed + 2);
  const fine = fbm(S, S, 96, 96, 3, seed + 3, 0.65);
  const moss = fbm(S, S, 7, 7, 5, seed + 4);
  const rng = mulberry32(seed);
  const albedo = new Uint8Array(n * 4), rough = new Uint8Array(n * 4), hf = new Float32Array(n);
  for (let y = 0; y < S; y++) {
    const tj = Math.floor(y / ts), ly = y - tj * ts;
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      // every other course is shifted half a flag
      const xx = (x + (tj & 1 ? ts / 2 : 0)) % S;
      const ti = Math.floor(xx / ts), lx = xx - ti * ts;
      const r1 = hash2(ti, tj, seed), r2 = hash2(ti, tj, seed + 3);
      const wob = (mid[i] - 0.5) * 1.6;
      const d = Math.min(lx, ts - lx, ly, ts - ly) - gw / 2 + wob;
      const face = sstep(-0.6, 1.2, d);
      const g = rng();
      let v = 0.56 + (r1 - 0.5) * 0.12 + (large[i] - 0.5) * 0.14 + (mid[i] - 0.5) * 0.14 + (fine[i] - 0.5) * 0.12 + (g - 0.5) * 0.08;
      if (g > 0.985) v += 0.1; else if (g < 0.012) v -= 0.14; // aggregate
      v *= 0.9 + 0.1 * sstep(0, 9, d);
      const ms = sstep(0.55, 0.75, moss[i]) * (1 - sstep(2, 16, d)); // moss creeping out of the joints
      const jr = 0.36 + (g - 0.5) * 0.14, jg = 0.33 + (g - 0.5) * 0.14, jb = 0.27 + (g - 0.5) * 0.1;
      let cr = mix(jr, v * (1.0 + (r2 - 0.5) * 0.05), face), cg = mix(jg, v * 0.985, face), cb = mix(jb, v * 0.94, face);
      cr = mix(cr, 0.2, ms * 0.75);
      cg = mix(cg, 0.27, ms * 0.75);
      cb = mix(cb, 0.11, ms * 0.75);
      put(albedo, i * 4, cr, cg, cb);
      hf[i] = mix(0.25 + (g - 0.5) * 0.3 + ms * 0.25, 0.75 + (mid[i] - 0.5) * 0.2 + (fine[i] - 0.5) * 0.3 + (g - 0.5) * 0.12, face);
      const ro = 0.9 + (fine[i] - 0.5) * 0.1;
      put(rough, i * 4, ro, ro, ro);
    }
  }
  return { ...pack(S, albedo, hf, rough, 2.0), tile: [1.8, 1.8] };
}

// ---- rough mown lawn, 4 m ------------------------------------------------------------------------
function makeGrass(S = 1024, seed = 7717) {
  const n = S * S;
  const large = fbm(S, S, 3, 3, 5, seed + 1);
  const mid = fbm(S, S, 12, 12, 5, seed + 2);
  const clump = fbm(S, S, 40, 40, 4, seed + 3, 0.6);
  const b1 = fbm(S, S, 256, 64, 2, seed + 4, 0.7);
  const b2 = fbm(S, S, 64, 256, 2, seed + 5, 0.7);
  const b3 = fbm(S, S, 200, 200, 2, seed + 6, 0.7);
  const dry = fbm(S, S, 6, 6, 5, seed + 7);
  const rng = mulberry32(seed);
  const albedo = new Uint8Array(n * 4), rough = new Uint8Array(n * 4), hf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const g = rng();
    const blade = Math.max(b1[i], b2[i]) * 0.6 + b3[i] * 0.4;
    const lush = sstep(0.3, 0.75, mid[i] * 0.5 + large[i] * 0.5);
    const dr = sstep(0.56, 0.82, dry[i]) * 0.8;
    let v = 0.55 + (blade - 0.5) * 0.9 + (clump[i] - 0.5) * 0.35 + (g - 0.5) * 0.18;
    v = clamp01(v);
    // blades: dark at the root, lighter at the tip; thatch and bare earth show through in dry patches
    let cr = mix(0.1, 0.34, v) * mix(1.15, 0.88, lush), cg = mix(0.15, 0.43, v), cb = mix(0.06, 0.16, v) * mix(1.1, 0.9, lush);
    const straw = sstep(0.62, 0.9, b3[i]) * 0.5 + dr * (0.35 + 0.5 * clump[i]);
    cr = mix(cr, 0.5 * (0.6 + v * 0.5), straw);
    cg = mix(cg, 0.44 * (0.6 + v * 0.5), straw);
    cb = mix(cb, 0.24 * (0.6 + v * 0.5), straw);
    const soil = sstep(0.24, 0.1, clump[i] + (g - 0.5) * 0.1) * (0.4 + dr);
    cr = mix(cr, 0.2, soil);
    cg = mix(cg, 0.16, soil);
    cb = mix(cb, 0.11, soil);
    put(albedo, i * 4, cr, cg, cb);
    hf[i] = (blade - 0.5) * 1.2 + (clump[i] - 0.5) * 0.9 + (g - 0.5) * 0.4 - soil * 0.6;
    const ro = 0.93 + (g - 0.5) * 0.1;
    put(rough, i * 4, ro, ro, ro);
  }
  return { ...pack(S, albedo, hf, rough, 1.5), tile: [3, 3] };
}

// ---- pea gravel on a drive, 1.5 m ------------------------------------------------------------------
function makeGravel(S = 512, seed = 7829) {
  const n = S * S;
  const rng = mulberry32(seed);
  const H = new Float32Array(n), T = new Float32Array(n), W = new Float32Array(n);
  const mid = fbm(S, S, 10, 10, 4, seed + 1);
  const fine = fbm(S, S, 128, 128, 2, seed + 2);
  for (let k = 0; k < 5200; k++) {
    const cx = rng() * S, cy = rng() * S;
    const r = 2.6 + rng() * rng() * 7.5, hgt = 0.35 + rng() * 0.65, tone = 0.34 + rng() * 0.44, warm = rng();
    const ex = 0.7 + rng() * 0.6, ang = rng() * 3.1416, ca = Math.cos(ang), sa = Math.sin(ang);
    const R = Math.ceil(r * 1.5);
    for (let dy = -R; dy <= R; dy++) {
      const y = (((Math.round(cy) + dy) % S) + S) % S;
      for (let dx = -R; dx <= R; dx++) {
        const px = Math.round(cx) + dx - cx, py = Math.round(cy) + dy - cy;
        const u = (px * ca + py * sa) * ex, v = (-px * sa + py * ca) / ex;
        const q = (u * u + v * v) / (r * r);
        if (q >= 1) continue;
        const h = hgt * Math.sqrt(1 - q) + 0.15;
        const x = (((Math.round(cx) + dx) % S) + S) % S;
        const i = y * S + x;
        if (h > H[i]) {
          H[i] = h;
          T[i] = tone * (0.72 + 0.28 * Math.sqrt(1 - q));
          W[i] = warm;
        }
      }
    }
  }
  const albedo = new Uint8Array(n * 4), rough = new Uint8Array(n * 4), hf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const g = rng();
    if (H[i] <= 0) {
      const v = 0.17 + (fine[i] - 0.5) * 0.1 + (g - 0.5) * 0.06;
      put(albedo, i * 4, v, v * 0.9, v * 0.75);
      hf[i] = (g - 0.5) * 0.1;
    } else {
      const v = T[i] * (0.9 + (mid[i] - 0.5) * 0.3) + (g - 0.5) * 0.05;
      const w = W[i];
      put(albedo, i * 4, v * mix(0.96, 1.1, w), v * mix(0.97, 0.98, w), v * mix(1.0, 0.8, w));
      hf[i] = H[i] + (g - 0.5) * 0.05;
    }
    const ro = 0.86 + (g - 0.5) * 0.12;
    put(rough, i * 4, ro, ro, ro);
  }
  return { ...pack(S, albedo, hf, rough, 2.6), tile: [1.5, 1.5] };
}

// ---- weathered plain roof tiles: 4 across x 5 courses = 1.06 m x 0.5 m ------------------------------
// v runs UP the slope; each course is thickest at its lower edge, which overhangs the course below
function makeRoof(S = 512, seed = 7907) {
  const NA = 4, NC = 5;
  const tw = S / NA, th = S / NC;
  const n = S * S;
  const large = fbm(S, S, 3, 3, 5, seed + 1);
  const mid = fbm(S, S, 14, 14, 5, seed + 2);
  const fine = fbm(S, S, 96, 96, 3, seed + 3, 0.65);
  const lichen = fbm(S, S, 9, 9, 5, seed + 4, 0.6);
  const rng = mulberry32(seed);
  const albedo = new Uint8Array(n * 4), rough = new Uint8Array(n * 4), hf = new Float32Array(n);
  for (let y = 0; y < S; y++) {
    const cj = Math.floor(y / th), ly = y - cj * th;
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const xx = (x + (cj & 1 ? tw / 2 : 0)) % S;
      const ti = Math.floor(xx / tw), lx = xx - ti * tw;
      const r1 = hash2(ti, cj, seed), r2 = hash2(ti, cj, seed + 7);
      const g = rng();
      const sideGap = 1 - sstep(0.4, 2.2, Math.min(lx, tw - lx));
      const lip = 1 - sstep(0, 3.5, ly); // shadow line under the lower edge of the course above... (drawn at this course's top)
      const under = 1 - sstep(0, 5, th - ly);
      const c = r1 < 0.2 ? [0.3, 0.22, 0.19] : r1 < 0.65 ? [0.4, 0.26, 0.21] : r1 < 0.9 ? [0.46, 0.3, 0.23] : [0.35, 0.3, 0.27];
      let tone = (0.85 + r2 * 0.25) * (0.88 + (mid[i] - 0.5) * 0.3 + (fine[i] - 0.5) * 0.22 + (g - 0.5) * 0.08);
      tone *= 1 - sideGap * 0.6 - under * 0.55;
      const li = sstep(0.6, 0.78, lichen[i] + (fine[i] - 0.5) * 0.2);
      const grime = sstep(0.4, 0.9, large[i]) * 0.3;
      let cr = c[0] * tone * (1 - grime), cg = c[1] * tone * (1 - grime), cb = c[2] * tone * (1 - grime);
      cr = mix(cr, 0.5, li * 0.55);
      cg = mix(cg, 0.5, li * 0.55);
      cb = mix(cb, 0.33, li * 0.55);
      put(albedo, i * 4, cr, cg, cb);
      hf[i] = (1 - ly / th) * 1.0 + (r1 - 0.5) * 0.14 - sideGap * 0.5 + (fine[i] - 0.5) * 0.12 + (mid[i] - 0.5) * 0.1 + lip * 0.0;
      const ro = 0.9 + (fine[i] - 0.5) * 0.1;
      put(rough, i * 4, ro, ro, ro);
    }
  }
  return { ...pack(S, albedo, hf, rough, 2.2), tile: [1.06, 0.5] };
}

// ---- brushed gloss / eggshell paint on joinery: near white (tinted), strokes along v ---------------
function makePaintWood(S = 512, seed = 8009) {
  const n = S * S;
  const stroke = fbm(S, S, 96, 3, 3, seed + 1, 0.6);
  const stroke2 = fbm(S, S, 256, 6, 1, seed + 2);
  const mid = fbm(S, S, 8, 8, 4, seed + 3);
  const chipN = fbm(S, S, 20, 20, 4, seed + 4, 0.6);
  const rng = mulberry32(seed);
  const albedo = new Uint8Array(n * 4), rough = new Uint8Array(n * 4), hf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const g = rng();
    const st = stroke[i] * 0.65 + stroke2[i] * 0.35;
    // yellowed in patches, grubby, the odd chip down to the primer
    const chip = sstep(0.87, 0.9, chipN[i]) * 0.7;
    let v = 0.92 + (st - 0.5) * 0.045 + (mid[i] - 0.5) * 0.06 + (g - 0.5) * 0.01;
    v = mix(v, 0.72, chip);
    put(albedo, i * 4, v, v * mix(0.992, 0.97, chip), v * mix(0.975, 0.9, chip));
    hf[i] = (st - 0.5) * 0.5 + (mid[i] - 0.5) * 0.25 - chip * 0.5;
    const ro = mix(0.36 + (st - 0.5) * 0.1 + (mid[i] - 0.5) * 0.14, 0.8, chip);
    put(rough, i * 4, ro, ro, ro);
  }
  return { ...pack(S, albedo, hf, rough, 0.9), tile: [1, 1] };
}

// ---- wallpaper: regency stripe with a small sprig, two tones of the room's colour, 0.64 m --------
function makePaper(S = 512, seed = 8111) {
  const n = S * S;
  const mid = fbm(S, S, 6, 6, 4, seed + 1);
  const fine = fbm(S, S, 128, 128, 2, seed + 2);
  const fade = fbm(S, S, 3, 3, 4, seed + 3);
  const rng = mulberry32(seed);
  const albedo = new Uint8Array(n * 4), rough = new Uint8Array(n * 4), hf = new Float32Array(n);
  const NS = 4; // broad stripes per repeat
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const u = (x / S) * NS, fu = u - Math.floor(u), su = Math.floor(u);
      const g = rng();
      // broad stripe, edged by two pin lines
      const broad = fu < 0.5 ? 1 : 0;
      const pin = Math.min(Math.abs(fu - 0.06), Math.abs(fu - 0.44), Math.abs(fu - 0.56), Math.abs(fu - 0.94)) < 0.012 ? 1 : 0;
      // sprig in the plain stripe: a little four-petal motif, alternating heights
      const cv = ((y / S) * 4 + (su & 1 ? 0.5 : 0)) % 1;
      const px = (fu - 0.75) * (S / NS), py = (cv - 0.5) * (S / 4);
      const rr = Math.hypot(px, py), an = Math.atan2(py, px);
      const petal = rr < 9 * (0.55 + 0.45 * Math.abs(Math.cos(an * 2))) && fu > 0.5 ? 1 : 0;
      let v = broad ? 0.8 : 0.93;
      if (pin) v = 0.7;
      if (petal) v = 0.76;
      v *= 0.97 + (mid[i] - 0.5) * 0.07 + (fine[i] - 0.5) * 0.04 + (g - 0.5) * 0.02;
      const yel = sstep(0.5, 0.85, fade[i]) * 0.06; // foxing
      put(albedo, i * 4, v, v * (1 - yel * 0.3), v * (1 - yel));
      hf[i] = (broad ? 0.12 : 0) + (pin ? 0.2 : 0) + (petal ? 0.2 : 0) + (fine[i] - 0.5) * 0.35 + (g - 0.5) * 0.08;
      const ro = 0.8 + (broad ? -0.08 : 0) + (fine[i] - 0.5) * 0.08;
      put(rough, i * 4, ro, ro, ro);
    }
  }
  return { ...pack(S, albedo, hf, rough, 0.7), tile: [0.64, 0.64] };
}

const cache = {};
const once = (key, make) => () => cache[key] || (cache[key] = make());
export const HouseTex = {
  brick: once('brick', () => makeBrick(1024)),
  plaster: once('plaster', () => makePlaster(512)),
  boards: once('boards', () => makeBoards(1024)),
  tile: once('tile', () => makeTile(512)),
  carpet: once('carpet', () => makeCarpet(512)),
  paving: once('paving', () => makePaving(512)),
  grass: once('grass', () => makeGrass(512)),
  gravel: once('gravel', () => makeGravel(512)),
  roof: once('roof', () => makeRoof(512)),
  paintwood: once('paintwood', () => makePaintWood(512)),
  paper: once('paper', () => makePaper(512)),
};
export function setHouseTextureAnisotropy(a) {
  ANISO = a;
  for (const t of ALL_TEX) {
    t.anisotropy = a;
    t.needsUpdate = true;
  }
}

// =============================================================================================
// the house shader patch
// =============================================================================================
// shared by every house material; House keeps them up to date
export const houseUniforms = {
  uHNoise: { value: null },
  uHSky: { value: null }, // daylight map (R), top-down over the house
  uHSkyRect: { value: new THREE.Vector4(0, 0, 1, 1) }, // x0, z0, 1 / width, 1 / depth of the map
  uHAmb: { value: new THREE.Vector4(1, 0, 2.76, 0) }, // x: 1 / (global ambient scale now), y: unused, z: ceiling height
  // lamp visibility atlas (R): one square top-down tile per lamp, centred on it, 1 where the lamp
  // can be seen from. A lamp says which tile is its own through its decay: base + tile * 1e-4.
  uHLMap: { value: null },
  uHLight: { value: new THREE.Vector4(-100, 10, 4, 0.004) }, // base decay, half the tile's width (m), tiles per row, half a texel
};
{
  const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  white.needsUpdate = true;
  houseUniforms.uHLMap.value = white;
  houseUniforms.uHSky.value = white;
}

// the point light loop of the standard material, with each lamp of the house masked by its tile
const LIGHTS_BEGIN = THREE.ShaderChunk.lights_fragment_begin.replace(
  'getPointLightInfo( pointLight, geometryPosition, directLight );',
  `getPointLightInfo( pointLight, geometryPosition, directLight );
		directLight.color *= hLampVis( pointLight.decay, pointLight.position - geometryPosition );`
);
if (LIGHTS_BEGIN === THREE.ShaderChunk.lights_fragment_begin) console.warn('house: the point light loop of this three.js version was not recognised; lamps will shine through walls');

/**
 * grime = [height the dirt climbs up vertical faces (m), dirt strength, streak strength, mottling]
 * damp  = [threshold 0..1 (lower = more stains), strength]
 * object: true for things that move (door leaves): grime is anchored to the object, not the world
 * sky: false to leave the ambient light alone
 */
export function patchHouse(mat, { grime = [0.25, 0.3, 0.1, 0.08], damp = [0.7, 0.0], object = false, sky = true } = {}) {
  const uniforms = {
    uHNoise: houseUniforms.uHNoise,
    uHSky: houseUniforms.uHSky,
    uHSkyRect: houseUniforms.uHSkyRect,
    uHAmb: houseUniforms.uHAmb,
    uHLMap: houseUniforms.uHLMap,
    uHLight: houseUniforms.uHLight,
    uHGrime: { value: new THREE.Vector4(grime[0], grime[1], grime[2], grime[3]) },
    uHDamp: { value: new THREE.Vector2(damp[0], damp[1]) },
  };
  // (not in userData: Material.clone() serialises userData, textures and all, and the
  // surface-mark shader clones every material of every prop)
  mat.houseUniforms = uniforms;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vHP;\nvarying vec3 vHN;\nvarying vec3 vHW;\nvarying vec3 vHWN;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vHW = ( modelMatrix * vec4( position, 1.0 ) ).xyz;
        vHWN = mat3( modelMatrix ) * normal;
        ${object ? 'vHP = position; vHN = normal;' : 'vHP = vHW; vHN = vHWN;'}`
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vHP; varying vec3 vHN; varying vec3 vHW; varying vec3 vHWN;
        uniform sampler2D uHNoise; uniform sampler2D uHSky;
        uniform vec4 uHSkyRect; uniform vec4 uHAmb; uniform vec4 uHGrime; uniform vec2 uHDamp;
        uniform sampler2D uHLMap; uniform vec4 uHLight;
        // 1 where the lamp is in plain view of this fragment (in plan), 0 behind a wall or a door.
        // lv = from the fragment to the lamp, in view space
        float hLampVis( float decay, vec3 lv ) {
          float code = ( decay - uHLight.x ) * 10000.0;
          float k = floor( code + 0.5 );
          if ( k < 1.0 || k > uHLight.z * uHLight.z || abs( code - k ) > 0.25 ) return 1.0;
          vec3 lw = lv * mat3( viewMatrix );
          vec2 t = ( normalize( vHWN ).xz * 0.1 - lw.xz ) / ( 2.0 * uHLight.y ) + 0.5;
          t = clamp( t, vec2( uHLight.w ), vec2( 1.0 - uHLight.w ) );
          k -= 1.0;
          float row = floor( ( k + 0.5 ) / uHLight.z );
          return texture2D( uHLMap, ( vec2( k - row * uHLight.z, row ) + t ) / uHLight.z ).r;
        }`
      )
      .replace('#include <lights_fragment_begin>', LIGHTS_BEGIN)
      .replace(
        '#include <map_fragment>',
        /* glsl */ `#include <map_fragment>
        {
          vec3 hN = normalize( vHN );
          float hUp = abs( hN.y );
          vec2 hC = hUp > 0.5 ? vHP.xz : vec2( vHP.x + vHP.z, vHP.y );
          vec4 hA = texture2D( uHNoise, hC * 0.173 + 0.31 );
          vec4 hB = texture2D( uHNoise, hC * 0.047 + 0.67 );
          vec4 hD = texture2D( uHNoise, hC * 0.61 + 0.13 );
          diffuseColor.rgb *= 1.0 + ( hA.r * 0.5 + hB.g * 0.5 - 0.5 ) * 2.0 * uHGrime.w;
          // rain / condensation streaks down vertical faces
          float hS = texture2D( uHNoise, vec2( ( vHP.x + vHP.z ) * 0.83, vHP.y * 0.045 ) ).b;
          diffuseColor.rgb *= 1.0 - smoothstep( 0.5, 0.8, hS ) * ( 1.0 - hUp ) * uHGrime.z;
          // dirt and scuffs creeping up from the floor
          float hH = vHP.y + ( hA.g - 0.5 ) * uHGrime.x * 0.9 + ( hD.r - 0.5 ) * uHGrime.x * 0.3;
          float hDirt = ( 1.0 - smoothstep( 0.0, uHGrime.x, hH ) ) * uHGrime.y * ( 1.0 - hUp );
          diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.47, 0.42, 0.36 ), hDirt );
          // damp: tide-marked stains
          float hW = hB.b * 0.62 + hA.a * 0.3 + hD.g * 0.08;
          float hDamp = smoothstep( uHDamp.x, uHDamp.x + 0.07, hW ) * uHDamp.y;
          float hRing = smoothstep( uHDamp.x - 0.012, uHDamp.x + 0.01, hW ) * ( 1.0 - smoothstep( uHDamp.x + 0.01, uHDamp.x + 0.05, hW ) ) * uHDamp.y;
          diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.74, 0.68, 0.55 ), clamp( hDamp * 0.75 + hRing * 0.5, 0.0, 1.0 ) );
        }`
      );
    if (sky) {
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <lights_fragment_end>',
        /* glsl */ `#include <lights_fragment_end>
        {
          // sky light that reaches this spot: 1 outdoors, the baked daylight factor indoors
          vec2 hUv = ( vHW.xz + normalize( vHWN ).xz * 0.3 - uHSkyRect.xy ) * uHSkyRect.zw;
          float hSky = mix( 1.0, texture2D( uHSky, hUv ).r, step( vHW.y, uHAmb.z ) );
          float hAmb = hSky * uHAmb.x;
          reflectedLight.indirectDiffuse *= hAmb;
          reflectedLight.indirectSpecular *= hAmb;
        }`
      );
    }
  };
  mat.customProgramCacheKey = () => 'house3' + (object ? 'o' : 'w') + (sky ? 's' : 'n');
  return mat;
}

// =============================================================================================
// materials
// =============================================================================================
// One shared instance per kind (the surface-mark shader clones them per prop anyway).
// `tile` = metres per texture repeat [u, v], used by the geometry code for world-scale UVs.
let MATS = null;
export function houseMaterials() {
  if (MATS) return MATS;
  houseUniforms.uHNoise.value = PropTex.noise();
  const std = (t, o = {}) =>
    new THREE.MeshStandardMaterial({ map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap, roughness: 1, metalness: 0, vertexColors: true, ...o });
  const M = {};
  const def = (name, mat, tile, patch) => {
    if (patch) patchHouse(mat, patch);
    mat.name = 'house:' + name;
    mat.userData.tile = tile;
    M[name] = mat;
    return mat;
  };
  const brick = HouseTex.brick(), plaster = HouseTex.plaster(), boards = HouseTex.boards(), tile = HouseTex.tile(), carpet = HouseTex.carpet();
  const paving = HouseTex.paving(), grass = HouseTex.grass(), gravel = HouseTex.gravel(), roof = HouseTex.roof(), pw = HouseTex.paintwood(), paper = HouseTex.paper();
  const conc = PropTex.concrete();

  // ---- walls
  def('brick', std(brick), brick.tile, { grime: [0.55, 0.5, 0.2, 0.12], damp: [0.66, 0.5] }).normalScale.set(1.2, 1.2);
  // painted brick / blockwork: the relief of the brick, no colour of its own
  def('brickPaint', new THREE.MeshStandardMaterial({ normalMap: brick.normalMap, roughnessMap: brick.roughnessMap, roughness: 0.95, metalness: 0, vertexColors: true }), brick.tile, {
    grime: [0.6, 0.55, 0.22, 0.16], damp: [0.6, 0.6],
  });
  def('plaster', std(plaster), plaster.tile, { grime: [0.32, 0.3, 0.07, 0.07], damp: [0.72, 0.4] }).normalScale.set(0.4, 0.4);
  def('ceiling', std(plaster), plaster.tile, { grime: [0.1, 0, 0, 0.05], damp: [0.69, 0.5] }).normalScale.set(0.42, 0.42);
  def('paper', std(paper), paper.tile, { grime: [0.3, 0.25, 0.08, 0.06], damp: [0.7, 0.5] }).normalScale.set(0.6, 0.6);
  def('tile', std(tile), tile.tile, { grime: [0.2, 0.2, 0.05, 0.03], damp: [0.8, 0.2] });
  def('trim', std(pw), pw.tile, { grime: [0.12, 0.3, 0.03, 0.04] });
  // door leaves swing: grime anchored to the leaf
  def('door', std(pw), pw.tile, { grime: [0.3, 0.3, 0.05, 0.05], object: true });
  def('concrete', std(conc), [conc.tile, conc.tile], { grime: [0.4, 0.5, 0.25, 0.12], damp: [0.6, 0.5] });
  def('roof', std(roof, { side: THREE.DoubleSide }), roof.tile, { grime: [0, 0, 0, 0.14], damp: [0.6, 0.5] }).normalScale.set(1.4, 1.4);
  // bare / painted metal fittings: no albedo map, vertex colour is the colour
  def('metal', new THREE.MeshStandardMaterial({ roughness: 0.42, metalness: 0.85, vertexColors: true }), [1, 1], { grime: [0, 0, 0, 0.1] });
  def('metalDoor', new THREE.MeshStandardMaterial({ roughness: 0.38, metalness: 0.9, vertexColors: true }), [1, 1], { grime: [0, 0, 0, 0.06], object: true });
  // plastic fittings (switch plates, sockets, gutters)
  def('plastic', new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0, vertexColors: true }), [1, 1], { grime: [0, 0, 0, 0.05] });

  // ---- floors: flat meshes on y = 0 that must win over the yard ground and lose to blood decals
  const fl = (t, o = {}) => std(t, { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, ...o });
  def('f_boards', fl(boards), boards.tile, { grime: [0, 0, 0, 0.1], damp: [0.74, 0.25] });
  def('f_tile', fl(tile), [1.32, 1.32], { grime: [0, 0, 0, 0.06], damp: [0.72, 0.3] });
  def('f_carpet', fl(carpet), carpet.tile, { grime: [0, 0, 0, 0.1], damp: [0.66, 0.45] }).normalScale.set(1.2, 1.2);
  def('f_concrete', fl(conc), [conc.tile, conc.tile], { grime: [0, 0, 0, 0.16], damp: [0.56, 0.7] });
  def('f_paving', fl(paving), paving.tile, { grime: [0, 0, 0, 0.12], damp: [0.62, 0.4] }).normalScale.set(1.3, 1.3);
  def('f_grass', fl(grass), grass.tile, { grime: [0, 0, 0, 0.22] }).normalScale.set(1.6, 1.6);
  def('f_gravel', fl(gravel), gravel.tile, { grime: [0, 0, 0, 0.14] }).normalScale.set(1.5, 1.5);
  MATS = M;
  return M;
}
