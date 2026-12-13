// Procedural PBR textures for the cover props. Everything is computed into typed arrays and
// uploaded as DataTextures (row 0 = v 0), so there is no canvas / DOM dependency at all.
// Each set is generated once on first use and shared by every prop instance.
import * as THREE from 'three';

// ---- small deterministic RNG + maths ------------------------------------------------------
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const sstep = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => a + (b - a) * t;

// One octave of tileable value noise with independent lattice periods along x and y
// (px cells across the width, py cells across the height) accumulated into `out`.
function noiseLayer(w, h, px, py, rng, out, amp) {
  const g = new Float32Array(px * py);
  for (let i = 0; i < g.length; i++) g[i] = rng();
  const c0 = new Int32Array(w), c1 = new Int32Array(w), sx = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const fx = (x * px) / w;
    const x0 = Math.floor(fx);
    const t = fx - x0;
    c0[x] = x0 % px;
    c1[x] = (x0 + 1) % px;
    sx[x] = t * t * (3 - 2 * t);
  }
  for (let y = 0; y < h; y++) {
    const fy = (y * py) / h;
    const y0 = Math.floor(fy);
    const t = fy - y0;
    const sy = t * t * (3 - 2 * t);
    const r0 = (y0 % py) * px;
    const r1 = ((y0 + 1) % py) * px;
    const o = y * w;
    for (let x = 0; x < w; x++) {
      const a = g[r0 + c0[x]] + (g[r0 + c1[x]] - g[r0 + c0[x]]) * sx[x];
      const b = g[r1 + c0[x]] + (g[r1 + c1[x]] - g[r1 + c0[x]]) * sx[x];
      out[o + x] += (a + (b - a) * sy) * amp;
    }
  }
}

// Tileable fBm, stretched to exactly [0,1]. px / py are the base lattice periods (anisotropic
// noise = different periods), doubled each octave while they still fit the texture.
export function fbm(w, h, px, py, octaves, seed, gain = 0.5) {
  const rng = mulberry32(seed);
  const out = new Float32Array(w * h);
  let amp = 1;
  for (let o = 0; o < octaves && px <= w / 2 && py <= h / 2; o++) {
    noiseLayer(w, h, px, py, rng, out, amp);
    amp *= gain;
    px *= 2;
    py *= 2;
  }
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < out.length; i++) {
    if (out[i] < lo) lo = out[i];
    if (out[i] > hi) hi = out[i];
  }
  const k = 1 / Math.max(1e-6, hi - lo);
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - lo) * k;
  return out;
}

// max-blend a soft disc into a wrapping scalar field
function stampDisc(f, w, h, cx, cy, r, val, soft = 1) {
  const R = Math.ceil(r + soft);
  for (let dy = -R; dy <= R; dy++) {
    const y = (((Math.round(cy) + dy) % h) + h) % h;
    for (let dx = -R; dx <= R; dx++) {
      const d = Math.hypot(Math.round(cx) + dx - cx, Math.round(cy) + dy - cy);
      const a = val * clamp01((r - d) / soft + 0.5);
      if (a <= 0) continue;
      const x = (((Math.round(cx) + dx) % w) + w) % w;
      const i = y * w + x;
      if (a > f[i]) f[i] = a;
    }
  }
}

// max-blend a line of the given width (px) into a wrapping scalar field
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

// tangent-space normal map (OpenGL convention, +G = +v) from a wrapping height field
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

function dataTex(data, w, h, { srgb = false, aniso = 8, repeat = true } = {}) {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}

const put = (d, i, r, g, b, a = 1) => {
  d[i] = clamp01(r) * 255;
  d[i + 1] = clamp01(g) * 255;
  d[i + 2] = clamp01(b) * 255;
  d[i + 3] = clamp01(a) * 255;
};

// ---- RGBA noise (four independent fBm channels) used by the prop shader for large-scale
// variation, ground grime and rain streaks -------------------------------------------------
function makeNoise(size = 256) {
  const ch = [fbm(size, size, 4, 4, 6, 111), fbm(size, size, 4, 4, 6, 223), fbm(size, size, 8, 8, 5, 337), fbm(size, size, 16, 16, 4, 451)];
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) for (let c = 0; c < 4; c++) data[i * 4 + c] = ch[c][i] * 255;
  const t = dataTex(data, size, size, { aniso: 1 });
  return t;
}

// ---- precast concrete: fine sand finish, bug holes, hairline cracks, mottled stains --------
// tiles every 2 m
function makeConcrete(size = 1024, seed = 1307) {
  const rng = mulberry32(seed);
  const n = size * size;
  const large = fbm(size, size, 3, 3, 5, seed + 1);
  const mid = fbm(size, size, 14, 14, 5, seed + 2);
  const fine = fbm(size, size, 96, 96, 3, seed + 3, 0.65);
  const stain = fbm(size, size, 5, 5, 5, seed + 4);
  const lait = fbm(size, size, 7, 4, 4, seed + 5);
  const pit = new Float32Array(n);
  // bug holes (trapped air against the formwork): many tiny, a few larger, in loose clusters
  for (let i = 0; i < 1500; i++) {
    const x = rng() * size, y = rng() * size;
    if (mid[(y | 0) * size + (x | 0)] < 0.42 && rng() < 0.7) continue;
    const r = 0.5 + rng() * rng() * 3.4;
    stampDisc(pit, size, size, x, y, r, 0.45 + rng() * 0.55, 1.2);
  }
  // hairline shrinkage cracks
  const crack = new Float32Array(n);
  for (let c = 0; c < 4; c++) {
    let x = rng() * size, y = rng() * size, ang = rng() * 6.283, wander = 0;
    const steps = 30 + Math.floor(rng() * 50);
    const a = 0.35 + rng() * 0.4;
    for (let s = 0; s < steps; s++) {
      wander = wander * 0.9 + (rng() - 0.5) * 0.2;
      const d = ang + wander + (rng() - 0.5) * 0.6;
      const nx = x + Math.cos(d) * 6, ny = y + Math.sin(d) * 6;
      stampLine(crack, size, size, x, y, nx, ny, 0.9, a * (1 - (s / steps) * 0.6));
      x = nx;
      y = ny;
    }
  }
  const hf = new Float32Array(n);
  const albedo = new Uint8Array(n * 4);
  const rough = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const grain = rng();
    let v = 0.5 + (large[i] - 0.5) * 0.42 + (mid[i] - 0.5) * 0.3 + (fine[i] - 0.5) * 0.2 + (grain - 0.5) * 0.1;
    const st = sstep(0.58, 0.82, stain[i]);
    v -= st * 0.17;
    const la = sstep(0.6, 0.85, lait[i]);
    v += la * 0.1;
    v -= pit[i] * 0.5 + crack[i] * 0.45;
    if (grain > 0.993) v += 0.12;
    else if (grain < 0.008) v -= 0.14;
    v = clamp01(v);
    const base = 0.33 + v * 0.4;
    const warm = (mid[i] - 0.5) * 0.03 + st * 0.012;
    put(albedo, i * 4, base + 0.012 + warm, base + 0.004, base - 0.02 - warm);
    hf[i] = (mid[i] - 0.5) * 0.5 + (fine[i] - 0.5) * 0.8 + (grain - 0.5) * 0.22 - pit[i] * 2.6 - crack[i] * 2.2;
    const r = 0.86 - la * 0.18 - (large[i] - 0.5) * 0.12 + pit[i] * 0.1 + (grain - 0.5) * 0.08;
    put(rough, i * 4, r, r, r);
  }
  return {
    map: dataTex(albedo, size, size, { srgb: true }),
    normalMap: dataTex(heightToNormal(hf, size, size, 1.5), size, size),
    roughnessMap: dataTex(rough, size, size),
    tile: 2,
  };
}

// ---- weathered softwood boards -----------------------------------------------------------
// The texture is WOOD_ROWS separate boards stacked along v (each 0.125 m wide) with the grain
// running along u (2 m per repeat). Geometry maps every plank onto one board row, so no two
// planks of a crate or pallet look the same.
export const WOOD_ROWS = 8;
export const WOOD_U_METRES = 2;
function makeWood(size = 1024, seed = 2203) {
  const rng = mulberry32(seed);
  const n = size * size;
  const rh = size / WOOD_ROWS;
  const fibre = fbm(size, size, 4, 128, 3, seed + 1, 0.6);
  const fibre2 = fbm(size, size, 16, 512, 1, seed + 2);
  const warp = fbm(size, size, 3, WOOD_ROWS, 3, seed + 3);
  const blotch = fbm(size, size, 5, WOOD_ROWS * 2, 4, seed + 4);
  const fine = fbm(size, size, 128, 256, 2, seed + 5, 0.7);
  const warp2 = fbm(size, size, 2, WOOD_ROWS * 2, 3, seed + 6);
  const rows = [];
  const crack = new Float32Array(n);
  for (let r = 0; r < WOOD_ROWS; r++) {
    const knots = [];
    const nk = rng() < 0.3 ? 0 : rng() < 0.6 ? 1 : 2;
    for (let k = 0; k < nk; k++) knots.push({ x: rng() * size, y: rh * (0.25 + rng() * 0.5), r: 4 + rng() * 7 });
    rows.push({
      tone: 0.84 + rng() * 0.26,
      warm: (rng() - 0.5) * 0.08,
      freq: 0.22 + rng() * 0.3,
      phase: rng() * 6.283,
      grey: rng() * 0.75,
      slope: (rng() - 0.5) * 0.05, // grain not quite parallel to the board
      knots,
    });
    // drying checks: thin splits following the grain
    const nc = 1 + Math.floor(rng() * 3);
    for (let c = 0; c < nc; c++) {
      let x = rng() * size;
      const y0 = r * rh + rh * (0.15 + rng() * 0.7);
      const len = 40 + rng() * 220;
      let y = y0;
      for (let s = 0; s < len; s += 8) {
        const ny = Math.min(r * rh + rh - 4, Math.max(r * rh + 4, y + (rng() - 0.5) * 1.6));
        stampLine(crack, size, size, x, y, x + 8, ny, 0.8 + rng() * 0.6, 0.5 + 0.5 * Math.sin((s / len) * Math.PI));
        x += 8;
        y = ny;
      }
    }
  }
  const hf = new Float32Array(n);
  const albedo = new Uint8Array(n * 4);
  const rough = new Uint8Array(n * 4);
  for (let y = 0; y < size; y++) {
    const r = Math.min(WOOD_ROWS - 1, Math.floor(y / rh));
    const R = rows[r];
    const ly = y - r * rh;
    const edge = Math.min(ly, rh - 1 - ly);
    const edgeK = 1 - sstep(0, 3.2, edge);
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      let q = ly + (warp[i] - 0.5) * 38 + (fibre[i] - 0.5) * 4 + x * R.slope;
      let knot = 0, knotRing = 0;
      for (const k of R.knots) {
        let dx = x - k.x;
        if (dx > size / 2) dx -= size;
        else if (dx < -size / 2) dx += size;
        const dy = ly - k.y;
        const d = Math.hypot(dx / 2.1, dy);
        const inf = Math.exp(-(d * d) / (k.r * k.r * 6));
        q += (dy >= 0 ? 1 : -1) * k.r * 1.5 * inf; // grain flows around the knot
        const core = 1 - sstep(k.r * 0.55, k.r, d);
        if (core > knot) {
          knot = core;
          knotRing = 0.5 + 0.5 * Math.sin(d * 1.5);
        }
      }
      // annual rings: spacing drifts across the board, lines fade in and out
      const ring = 0.5 + 0.5 * Math.sin(q * R.freq * (0.75 + warp2[i] * 0.5) + R.phase + warp2[i] * 9);
      const late = ring * ring * ring * ring * (0.35 + 0.65 * sstep(0.25, 0.7, fibre[i])); // thin dark latewood lines
      const fb = fibre[i] * 0.6 + fibre2[i] * 0.4;
      let tone = (0.78 + (fb - 0.5) * 0.4 - late * 0.26 + (fine[i] - 0.5) * 0.1) * R.tone;
      // base colour: pale straw to brown
      let cr = tone * (0.86 + R.warm), cg = tone * 0.7, cb = tone * (0.5 - R.warm * 0.6);
      // sun-bleached grey patches
      const gk = clamp01(R.grey * sstep(0.3, 0.75, blotch[i]) + 0.12);
      const lum = tone * 0.66;
      cr = mix(cr, lum * 1.0, gk);
      cg = mix(cg, lum * 0.97, gk);
      cb = mix(cb, lum * 0.92, gk);
      // damp dark stains
      const st = sstep(0.3, 0.1, blotch[i]) * 0.24;
      const dk = (1 - st) * (1 - knot * (0.5 + knotRing * 0.22)) * (1 - crack[i] * 0.75) * (1 - edgeK * 0.42);
      put(albedo, i * 4, cr * dk, cg * dk, cb * dk);
      hf[i] = late * 0.55 + (fb - 0.5) * 0.7 + (fine[i] - 0.5) * 0.3 - crack[i] * 2.4 - edgeK * 1.8 + knot * 0.5;
      const ro = 0.86 - late * 0.1 + (fb - 0.5) * 0.12 + crack[i] * 0.1 - knot * 0.12;
      put(rough, i * 4, ro, ro, ro);
    }
  }
  return {
    map: dataTex(albedo, size, size, { srgb: true }),
    normalMap: dataTex(heightToNormal(hf, size, size, 1.3), size, size),
    roughnessMap: dataTex(rough, size, size),
  };
}

// ---- painted steel: chalky paint, chips, scratches, rust blooms with run-off stains ---------
// albedo rgb = neutral pale paint (tinted by material.color) or the bare / rusty metal colour,
// albedo a   = paint mask (1 painted: the tint applies, 0 bare metal or rust: it does not)
// orm        = g roughness, b metalness.   Tiles every 1 m.
function makePaint(size = 1024, seed = 3119) {
  const rng = mulberry32(seed);
  const n = size * size;
  const large = fbm(size, size, 4, 4, 5, seed + 1);
  const mid = fbm(size, size, 12, 12, 5, seed + 2);
  const fine = fbm(size, size, 64, 64, 3, seed + 3, 0.7);
  const rustN = fbm(size, size, 6, 6, 6, seed + 4, 0.58);
  const rustC = fbm(size, size, 24, 24, 4, seed + 5);
  const dirt = fbm(size, size, 6, 3, 4, seed + 6);
  // scratches: thin straight strokes down to primer / bare steel
  const scratch = new Float32Array(n);
  for (let s = 0; s < 46; s++) {
    const x = rng() * size, y = rng() * size;
    const ang = rng() < 0.6 ? (rng() - 0.5) * 0.5 : rng() * 3.1416;
    const len = 20 + rng() * rng() * 260;
    stampLine(scratch, size, size, x, y, x + Math.cos(ang) * len, y + Math.sin(ang) * len, 0.7 + rng() * 1.2, 0.5 + rng() * 0.5);
  }
  // chips
  for (let s = 0; s < 150; s++) stampDisc(scratch, size, size, rng() * size, rng() * size, 0.6 + rng() * rng() * 4, 0.6 + rng() * 0.4, 1);
  // rust mask
  const rust = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = rustN[i] + (rustC[i] - 0.5) * 0.16 + (fine[i] - 0.5) * 0.1;
    rust[i] = sstep(0.69, 0.76, v);
  }
  // rusty water runs down the paint below each bloom (v decreases downwards); two passes so it tiles
  const run = new Float32Array(n);
  const colK = new Float32Array(size); // each column of pixels carries the stain a different distance
  for (let x = 0; x < size; x++) colK[x] = 0.9 + 0.094 * (0.55 * large[x] + 0.45 * rng());
  for (let pass = 0; pass < 2; pass++) {
    for (let y = size - 1; y >= 0; y--) {
      const up = ((y + 1) % size) * size;
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        const carried = run[up + x] * colK[x];
        run[i] = Math.max(rust[i], carried, run[i] * (pass ? 1 : 0));
      }
    }
  }
  const hf = new Float32Array(n);
  const albedo = new Uint8Array(n * 4);
  const orm = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const g = rng();
    const ru = rust[i];
    const sc = scratch[i] * (1 - ru);
    // paint: pale, slightly mottled, grimy in patches, stained below rust
    let p = 0.8 + (large[i] - 0.5) * 0.14 + (mid[i] - 0.5) * 0.1 + (g - 0.5) * 0.03;
    const dk = sstep(0.5, 0.85, dirt[i]) * 0.2;
    p *= 1 - dk;
    const stainK = clamp01((run[i] - ru) * 1.3) * 0.6 * (0.6 + mid[i] * 0.8);
    let pr = mix(p, 0.5, stainK), pg = mix(p, 0.3, stainK), pb = mix(p, 0.17, stainK);
    // rust: dark brown core, orange halo
    const rc = rustC[i] * 0.6 + fine[i] * 0.4;
    const rr = mix(0.2, 0.5, rc), rg = mix(0.1, 0.25, rc), rb = mix(0.06, 0.09, rc);
    // scratches show primer grey then bright steel in the middle
    const bare = sstep(0.55, 0.9, sc);
    const sr = mix(0.42, 0.62, bare), sg = mix(0.4, 0.62, bare), sb = mix(0.38, 0.62, bare);
    const scK = sstep(0.2, 0.5, sc);
    let cr = mix(pr, sr, scK), cg = mix(pg, sg, scK), cb = mix(pb, sb, scK);
    cr = mix(cr, rr, ru);
    cg = mix(cg, rg, ru);
    cb = mix(cb, rb, ru);
    const paintMask = (1 - ru) * (1 - scK) * (1 - stainK * 0.8);
    put(albedo, i * 4, cr, cg, cb, paintMask);
    const rough = mix(mix(0.5 + (mid[i] - 0.5) * 0.22 + dk * 0.6 + stainK * 0.3, 0.38, bare * scK), 0.93, ru);
    const metal = mix(bare * scK * 0.9, 0.15, ru);
    put(orm, i * 4, 1, rough, metal);
    hf[i] = (fine[i] - 0.5) * 0.25 + (g - 0.5) * 0.12 - sc * 0.9 + ru * (0.5 + (rc - 0.5) * 2.2) + sstep(0.0, 0.5, ru) * 0.5;
  }
  return {
    map: dataTex(albedo, size, size, { srgb: true }),
    normalMap: dataTex(heightToNormal(hf, size, size, 1.1), size, size),
    ormMap: dataTex(orm, size, size),
    tile: 1,
  };
}

// ---- woven sandbag cloth (plain weave, dusty); tiles every 0.5 m ---------------------------
function makeBurlap(size = 512, seed = 4421) {
  const rng = mulberry32(seed);
  const n = size * size;
  const T = 128; // threads across the tile
  const cell = size / T;
  const large = fbm(size, size, 3, 3, 5, seed + 1);
  const mid = fbm(size, size, 16, 16, 4, seed + 2);
  const warpTone = new Float32Array(T), weftTone = new Float32Array(T), warpW = new Float32Array(T), weftW = new Float32Array(T);
  for (let i = 0; i < T; i++) {
    warpTone[i] = 0.93 + rng() * 0.14;
    weftTone[i] = 0.93 + rng() * 0.14;
    warpW[i] = 0.72 + rng() * 0.26;
    weftW[i] = 0.72 + rng() * 0.26;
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
      const over = (c + j) & 1; // 1: the warp thread (running along v) is on top in this cell
      // thread cross-sections
      const wA = Math.max(0, 1 - Math.abs(fu) / (0.5 * warpW[c]));
      const wB = Math.max(0, 1 - Math.abs(fv) / (0.5 * weftW[j]));
      const warpH = Math.sqrt(wA) * (over ? 1 : 0.45 + 0.2 * Math.cos(fv * Math.PI * 2));
      const weftH = Math.sqrt(wB) * (over ? 0.45 + 0.2 * Math.cos(fu * Math.PI * 2) : 1);
      const top = warpH > weftH;
      const th = Math.max(warpH, weftH);
      const tone = (top ? warpTone[c] : weftTone[j]) * (0.55 + th * 0.5);
      const g = rng();
      let v = tone * (0.84 + (large[i] - 0.5) * 0.34 + (mid[i] - 0.5) * 0.2 + (g - 0.5) * 0.08);
      // dusty, slightly darker in dirty patches
      const dirtK = sstep(0.55, 0.9, large[i] * 0.6 + mid[i] * 0.4);
      v *= 1 - dirtK * 0.3;
      put(albedo, i * 4, v * 0.69, v * 0.62, v * 0.47);
      hf[i] = th * 1.6 + (g - 0.5) * 0.15;
      const ro = 0.92 + (g - 0.5) * 0.08;
      put(rough, i * 4, ro, ro, ro);
    }
  }
  return {
    map: dataTex(albedo, size, size, { srgb: true }),
    normalMap: dataTex(heightToNormal(hf, size, size, 1.0), size, size),
    roughnessMap: dataTex(rough, size, size),
    tile: 0.5,
  };
}

// ---- old tyre rubber: dark, scuffed, dust caught in the texture; tiles every 0.5 m ----------
function makeRubber(size = 512, seed = 5527) {
  const rng = mulberry32(seed);
  const n = size * size;
  const large = fbm(size, size, 3, 3, 5, seed + 1);
  const mid = fbm(size, size, 12, 12, 4, seed + 2);
  const fine = fbm(size, size, 96, 96, 2, seed + 3, 0.7);
  const scuff = new Float32Array(n);
  for (let s = 0; s < 60; s++) {
    const x = rng() * size, y = rng() * size, ang = (rng() - 0.5) * 0.7, len = 10 + rng() * 90;
    stampLine(scuff, size, size, x, y, x + Math.cos(ang) * len, y + Math.sin(ang) * len, 0.8 + rng() * 1.5, 0.3 + rng() * 0.6);
  }
  const hf = new Float32Array(n);
  const albedo = new Uint8Array(n * 4);
  const rough = new Uint8Array(n * 4);
  for (let y = 0; y < size; y++) {
    // moulded ribs running along u (around the tyre)
    const rib = 0.5 + 0.5 * Math.cos((y / size) * Math.PI * 2 * 16);
    const ribK = sstep(0.82, 0.97, rib);
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const g = rng();
      const dust = sstep(0.45, 0.85, large[i] * 0.55 + mid[i] * 0.45);
      let v = 0.2 + (mid[i] - 0.5) * 0.07 + (fine[i] - 0.5) * 0.05 + (g - 0.5) * 0.03 + scuff[i] * 0.09;
      const dr = mix(v, 0.47, dust * 0.55), dg = mix(v, 0.42, dust * 0.55), db = mix(v * 1.02, 0.35, dust * 0.55);
      put(albedo, i * 4, dr, dg, db);
      hf[i] = (fine[i] - 0.5) * 0.5 + (g - 0.5) * 0.2 + ribK * 0.9 - scuff[i] * 0.5;
      const ro = 0.78 + dust * 0.18 + (fine[i] - 0.5) * 0.1 - scuff[i] * 0.1;
      put(rough, i * 4, ro, ro, ro);
    }
  }
  return {
    map: dataTex(albedo, size, size, { srgb: true }),
    normalMap: dataTex(heightToNormal(hf, size, size, 1.2), size, size),
    roughnessMap: dataTex(rough, size, size),
    tile: 0.5,
  };
}

// ---- stencilled markings -------------------------------------------------------------------
// A stroke font on a 4 x 6 grid; every stroke is drawn shortened so the bridges of a real
// stencil appear where strokes meet.
const SEG = {
  a1: [0, 6, 2, 6], a2: [2, 6, 4, 6], b: [4, 6, 4, 3], c: [4, 3, 4, 0], d1: [0, 0, 2, 0], d2: [2, 0, 4, 0],
  e: [0, 0, 0, 3], f: [0, 3, 0, 6], g1: [0, 3, 2, 3], g2: [2, 3, 4, 3], h: [0, 6, 2, 3], i: [2, 6, 2, 3],
  j: [4, 6, 2, 3], k: [0, 0, 2, 3], l: [2, 0, 2, 3], m: [4, 0, 2, 3],
};
const O_ = 'a1 a2 b c d1 d2 e f';
const GLYPH = {
  A: 'e f a1 a2 b c g1 g2', B: '/0,0,0,6 /0,6,3,6 /3,6,4,5 /4,5,4,4 /4,4,3,3 /0,3,3,3 /3,3,4,2 /4,2,4,1 /4,1,3,0 /0,0,3,0', C: 'a1 a2 f e d1 d2', D: '/0,0,0,6 /0,6,2.7,6 /2.7,6,4,4.5 /4,4.5,4,1.5 /4,1.5,2.7,0 /0,0,2.7,0',
  E: 'a1 a2 f e d1 d2 g1', F: 'a1 a2 f e g1', G: 'a1 a2 f e d1 d2 c g2', H: 'f e b c g1 g2', I: 'a1 a2 d1 d2 i l',
  J: 'b c d1 d2 e', K: 'f e g1 j m', L: 'f e d1 d2', M: 'e f h j b c', N: 'e f h m c b', O: O_, P: 'e f a1 a2 b g1 g2',
  Q: O_ + ' m', R: 'e f a1 a2 b g1 g2 m', S: 'a1 a2 f g1 g2 c d1 d2', T: 'a1 a2 i l', U: 'f e d1 d2 c b', V: 'f e k j',
  W: 'f e k m c b', X: 'h j k m', Y: 'h j l', Z: 'a1 a2 j k d1 d2',
  0: O_, 1: 'i l d1 d2 /0.6,4.6,2,6', 2: 'a1 a2 b g1 g2 e d1 d2', 3: 'a1 a2 b c d1 d2 g2', 4: 'f g1 g2 b c',
  5: 'a1 a2 f g1 g2 c d1 d2', 6: 'a1 a2 f e d1 d2 c g1 g2', 7: 'a1 a2 j l', 8: O_ + ' g1 g2', 9: 'a1 a2 f b c g1 g2 d1 d2',
  '-': 'g1 g2', '/': 'k j', '.': '/1.6,0,2.4,0', ' ': '',
  '^': 'i l /2,6,0.4,4 /2,6,3.6,4', // arrow
};
function glyphStrokes(ch) {
  const def = GLYPH[ch];
  if (def === undefined) return [];
  return def.split(' ').filter(Boolean).map((s) => (s[0] === '/' ? s.slice(1).split(',').map(Number) : SEG[s]));
}

// what gets painted where; h = height of the lettering in atlas pixels
const DECAL_SCALE = 1.28; // atlas pixels per unit of the heights below
const DECAL_STRINGS = [
  ['FRAGILE', 40], ['THIS SIDE UP ^^', 34], ['LOT 47-B', 36], ['HANDLE WITH CARE', 30], ['RANGE 3', 44],
  ['KEEP CLEAR', 40], ['07', 56], ['12', 56], ['24', 56], ['B-3', 48], ['2.0 T', 36], ['DN 1200', 36],
  ['TRYU 271840 5', 40], ['22G1', 40], ['MAX GR 30480 KG', 26], ['TARE 2200 KG', 26], ['NET 28280 KG', 26],
  ['CU CAP 33.2 CBM', 26], ['200 L', 36], ['UN 1A1', 30], ['NO STEP', 30], ['A4', 56], ['C9', 56],
];
function makeDecals(W = 1024, H = 512, seed = 6607) {
  const cov = new Float32Array(W * H);
  const rects = {};
  let cx = 6, cy = 6, rowH = 0;
  // tallest first: a simple shelf packer wastes least that way
  for (const [str, h0] of [...DECAL_STRINGS].sort((a, b) => b[1] - a[1])) {
    const h = h0 * DECAL_SCALE;
    const unit = h / 6.9; // 6 units of glyph + stroke thickness
    const th = unit * 0.9;
    const adv = unit * 5.5;
    const w = Math.ceil(str.length * adv - unit * 1.5 + th + 6);
    const hh = Math.ceil(h + 6);
    if (cx + w + 6 > W) {
      cx = 6;
      cy += rowH + 6;
      rowH = 0;
    }
    if (cy + hh + 6 > H) throw new Error('props: decal atlas overflow at "' + str + '"');
    const ox = cx + 3 + th / 2, oy = cy + 3 + th / 2;
    for (let c = 0; c < str.length; c++) {
      for (const s of glyphStrokes(str[c])) {
        let x0 = ox + c * adv + s[0] * unit, y0 = oy + s[1] * unit, x1 = ox + c * adv + s[2] * unit, y1 = oy + s[3] * unit;
        const len = Math.hypot(x1 - x0, y1 - y0);
        const cut = Math.min(len * 0.2, unit * 0.34); // stencil bridge
        const ux = (x1 - x0) / len, uy = (y1 - y0) / len;
        x0 += ux * cut; y0 += uy * cut; x1 -= ux * cut; y1 -= uy * cut;
        // flat-ended bar (oriented box distance)
        const hl = (len - cut * 2) / 2, mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
        const R = Math.ceil(hl + th);
        for (let py = Math.floor(my - R); py <= my + R; py++) {
          if (py < 0 || py >= H) continue;
          for (let px = Math.floor(mx - R); px <= mx + R; px++) {
            if (px < 0 || px >= W) continue;
            const along = Math.abs((px - mx) * ux + (py - my) * uy) - hl;
            const perp = Math.abs(-(px - mx) * uy + (py - my) * ux) - th / 2;
            const a = clamp01(0.5 - Math.max(along, perp));
            const i = py * W + px;
            if (a > cov[i]) cov[i] = a;
          }
        }
      }
    }
    rects[str] = { u0: cx / W, v0: cy / H, u1: (cx + w) / W, v1: (cy + hh) / H, aspect: w / hh };
    cx += w + 6;
    rowH = Math.max(rowH, hh);
  }
  // sprayed paint: patchy, worn thin in places, a little overspray
  const wear = fbm(W, H, 24, 12, 5, seed + 1);
  const speck = fbm(W, H, 256, 128, 1, seed + 2);
  const data = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const worn = sstep(0.28, 0.6, wear[i] * 0.75 + speck[i] * 0.25);
    const a = cov[i] * (0.48 + 0.52 * worn);
    put(data, i * 4, 1, 1, 1, a * 0.92);
  }
  const map = dataTex(data, W, H, { srgb: true, repeat: false });
  return { map, rects };
}

// ---- lazily built, shared texture library ----------------------------------------------------
const cache = {};
const once = (key, make) => () => cache[key] || (cache[key] = make());
export const PropTex = {
  noise: once('noise', () => makeNoise(256)),
  concrete: once('concrete', () => makeConcrete(1024)),
  wood: once('wood', () => makeWood(1024)),
  paint: once('paint', () => makePaint(1024)),
  burlap: once('burlap', () => makeBurlap(512)),
  rubber: once('rubber', () => makeRubber(512)),
  decals: once('decals', () => makeDecals(1024, 512)),
};

export function setPropTextureAnisotropy(a) {
  for (const k in cache) {
    const set = cache[k];
    for (const name in set) {
      const t = set[name];
      if (t && t.isTexture && k !== 'noise') {
        t.anisotropy = a;
        t.needsUpdate = true;
      }
    }
  }
}
