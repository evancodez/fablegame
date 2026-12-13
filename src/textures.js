// Procedural textures: everything here is generated at load, no image assets.
import * as THREE from 'three';

// ---- small deterministic RNG ------------------------------------------------------------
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

// Tileable value noise, one octave. period = lattice cells across the texture.
function valueNoise(size, period, rng, out, amp) {
  const g = new Float32Array(period * period);
  for (let i = 0; i < g.length; i++) g[i] = rng();
  const inv = period / size;
  for (let y = 0; y < size; y++) {
    const fy = y * inv;
    const y0 = Math.floor(fy);
    const ty = fy - y0;
    const sy = ty * ty * (3 - 2 * ty);
    const r0 = (y0 % period) * period;
    const r1 = ((y0 + 1) % period) * period;
    for (let x = 0; x < size; x++) {
      const fx = x * inv;
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      const sx = tx * tx * (3 - 2 * tx);
      const c0 = x0 % period;
      const c1 = (x0 + 1) % period;
      const a = g[r0 + c0] + (g[r0 + c1] - g[r0 + c0]) * sx;
      const b = g[r1 + c0] + (g[r1 + c1] - g[r1 + c0]) * sx;
      out[y * size + x] += (a + (b - a) * sy) * amp;
    }
  }
}

// Tileable fBm in ~[0,1]
export function fbm(size, basePeriod, octaves, seed, gain = 0.5) {
  const rng = mulberry32(seed);
  const out = new Float32Array(size * size);
  let amp = 1;
  let total = 0;
  let period = basePeriod;
  for (let o = 0; o < octaves && period <= size / 2; o++) {
    valueNoise(size, period, rng, out, amp);
    total += amp;
    amp *= gain;
    period *= 2;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

function canvasOf(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return c;
}

function heightToNormal(h, size, strength, wrap = true) {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    const ym = wrap ? (y - 1 + size) % size : Math.max(0, y - 1);
    const yp = wrap ? (y + 1) % size : Math.min(size - 1, y + 1);
    for (let x = 0; x < size; x++) {
      const xm = wrap ? (x - 1 + size) % size : Math.max(0, x - 1);
      const xp = wrap ? (x + 1) % size : Math.min(size - 1, x + 1);
      const dx = (h[y * size + xp] - h[y * size + xm]) * strength;
      const dy = (h[yp * size + x] - h[ym * size + x]) * strength;
      const il = 1 / Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      data[i] = (-dx * il * 0.5 + 0.5) * 255;
      data[i + 1] = (dy * il * 0.5 + 0.5) * 255; // canvas y is flipped vs. uv v
      data[i + 2] = (il * 0.5 + 0.5) * 255;
      data[i + 3] = 255;
    }
  }
  return data;
}

function texFromData(data, size, { srgb = false, repeat = true, aniso = 8 } = {}) {
  const c = canvasOf(size);
  c.getContext('2d').putImageData(new ImageData(data, size, size), 0, 0);
  const t = new THREE.CanvasTexture(c);
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = aniso;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

// ---- generic RGBA noise texture for shaders (R,G,B,A = independent fBm) --------------------
export function makeNoiseTexture(size = 256) {
  const ch = [fbm(size, 4, 6, 11), fbm(size, 4, 6, 23), fbm(size, 8, 5, 37), fbm(size, 16, 4, 51)];
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    for (let c = 0; c < 4; c++) {
      // stretch contrast: fbm clusters around 0.5
      data[i * 4 + c] = Math.min(255, Math.max(0, ((ch[c][i] - 0.5) * 2.2 + 0.5) * 255));
    }
  }
  // a DataTexture keeps the four channels independent (canvas upload would premultiply alpha)
  const dt = new THREE.DataTexture(new Uint8Array(data.buffer), size, size, THREE.RGBAFormat);
  dt.wrapS = dt.wrapT = THREE.RepeatWrapping;
  dt.minFilter = THREE.LinearMipmapLinearFilter;
  dt.magFilter = THREE.LinearFilter;
  dt.generateMipmaps = true;
  dt.needsUpdate = true;
  return dt;
}

// ---- poured concrete slab (tiles every `metres`, one slab per tile, seams at the edges) ----
export function makeConcrete(size = 1024, seed = 7) {
  const rng = mulberry32(seed);
  const large = fbm(size, 3, 5, seed + 1);
  const mid = fbm(size, 12, 5, seed + 2);
  const fine = fbm(size, 64, 4, seed + 3, 0.6);
  const stain = fbm(size, 5, 4, seed + 4);
  const trowel = fbm(size, 2, 3, seed + 5);

  // cracks, pits and seams drawn into a canvas then read back (blur for free)
  const c = canvasOf(size);
  const g = c.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, size, size);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  // hairline shrinkage cracks: mostly straight with a slow wander and the odd short branch
  const crack = (x, y, ang, len, w, a) => {
    g.strokeStyle = `rgba(255,255,255,${a})`;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(x, y);
    const steps = Math.floor(len / 5);
    let wander = 0;
    for (let i = 0; i < steps; i++) {
      wander = wander * 0.9 + (rng() - 0.5) * 0.16;
      const jitter = (rng() - 0.5) * 0.5;
      x += Math.cos(ang + wander + jitter) * 5;
      y += Math.sin(ang + wander + jitter) * 5;
      g.lineTo(x, y);
      if (rng() < 0.012 && w > 0.6) {
        g.stroke();
        crack(x, y, ang + (rng() < 0.5 ? 1 : -1) * (0.45 + rng() * 0.5), len * 0.22, w * 0.7, a * 0.8);
        g.strokeStyle = `rgba(255,255,255,${a})`;
        g.lineWidth = w;
        g.beginPath();
        g.moveTo(x, y);
      }
    }
    g.stroke();
  };
  for (let i = 0; i < 3; i++) {
    // keep cracks away from the borders so the tile stays seamless
    crack(size * (0.18 + rng() * 0.64), size * (0.18 + rng() * 0.64), rng() * 6.28, size * (0.2 + rng() * 0.3), 0.7 + rng() * 0.5, 0.4 + rng() * 0.3);
  }
  // pits / spalls
  for (let i = 0; i < 260; i++) {
    const r = 0.6 + rng() * rng() * 3.2;
    g.fillStyle = `rgba(255,255,255,${0.3 + rng() * 0.6})`;
    g.beginPath();
    g.arc(rng() * size, rng() * size, r, 0, 6.283);
    g.fill();
  }
  const crackData = g.getImageData(0, 0, size, size).data;

  const h = new Float32Array(size * size);
  const albedo = new Uint8ClampedArray(size * size * 4);
  const rough = new Uint8ClampedArray(size * size * 4);
  const seamW = 3.2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const ck = crackData[i * 4] / 255;
      // control joint at tile borders
      const ex = Math.min(x, size - 1 - x);
      const ey = Math.min(y, size - 1 - y);
      const e = Math.min(ex, ey);
      const seam = e < seamW ? 1 - e / seamW : 0;
      const seamSoft = e < 14 ? 1 - e / 14 : 0;
      const grain = rng();
      let v = 0.5 + (large[i] - 0.5) * 0.5 + (mid[i] - 0.5) * 0.34 + (fine[i] - 0.5) * 0.22 + (grain - 0.5) * 0.09;
      // darker damp stains & lighter laitance patches
      const st = Math.max(0, (stain[i] - 0.56) * 4.5);
      v -= Math.min(0.22, st * 0.2);
      v += Math.max(0, (trowel[i] - 0.6) * 0.5);
      v -= ck * 0.42 + seam * 0.5 + seamSoft * 0.05;
      // aggregate speckle
      if (grain > 0.992) v += 0.14;
      else if (grain < 0.01) v -= 0.16;
      v = Math.min(1, Math.max(0, v));
      const base = 0.2 + v * 0.42;
      const warm = (mid[i] - 0.5) * 0.035;
      albedo[i * 4] = (base + 0.012 + warm) * 255;
      albedo[i * 4 + 1] = (base + 0.004) * 255;
      albedo[i * 4 + 2] = (base - 0.016 - warm) * 255;
      albedo[i * 4 + 3] = 255;
      h[i] = (mid[i] - 0.5) * 0.5 + (fine[i] - 0.5) * 0.9 + (grain - 0.5) * 0.25 - ck * 2.6 - seam * 3.4;
      const r = 0.84 - (trowel[i] - 0.5) * 0.3 - Math.max(0, (large[i] - 0.52)) * 0.55 + ck * 0.1 + (grain - 0.5) * 0.08;
      const rv = Math.min(1, Math.max(0.25, r)) * 255;
      rough[i * 4] = rv;
      rough[i * 4 + 1] = rv;
      rough[i * 4 + 2] = rv;
      rough[i * 4 + 3] = 255;
    }
  }
  return {
    map: texFromData(albedo, size, { srgb: true, aniso: 16 }),
    normalMap: texFromData(heightToNormal(h, size, 1.6), size, { aniso: 16 }),
    roughnessMap: texFromData(rough, size, { aniso: 8 }),
  };
}

// ---- blood splat atlas (4x4). R channel = thickness, used as alpha + pseudo height ---------
// rows: 0 = round drops, 1 = directional streaks (travel direction = +v / up), 2 = big splats, 3 = fine spray
export const ATLAS_N = 4;
export function makeBloodAtlas(cell = 256, seed = 99) {
  const size = cell * ATLAS_N;
  const rng = mulberry32(seed);
  const c = canvasOf(size);
  const g = c.getContext('2d');
  g.clearRect(0, 0, size, size);
  g.fillStyle = '#fff';
  const blob = (x, y, r) => {
    g.beginPath();
    g.arc(x, y, Math.max(0.4, r), 0, 6.283);
    g.fill();
  };
  // a tapered tendril made of circles, optionally ending in a detached droplet
  const tendril = (x, y, ang, len, r0, drop = true) => {
    const n = Math.max(2, Math.floor(len / Math.max(1, r0 * 0.6)));
    let r = r0;
    for (let i = 0; i < n; i++) {
      const t = i / n;
      ang += (rng() - 0.5) * 0.16;
      x += (Math.cos(ang) * len) / n;
      y += (Math.sin(ang) * len) / n;
      r = r0 * (1 - t * 0.82);
      blob(x, y, r);
    }
    if (drop && rng() < 0.75) {
      const gap = r0 * (1.2 + rng() * 2.5);
      blob(x + Math.cos(ang) * gap, y + Math.sin(ang) * gap, r0 * (0.35 + rng() * 0.5));
      if (rng() < 0.5) blob(x + Math.cos(ang) * gap * 2.1, y + Math.sin(ang) * gap * 2.1, r0 * (0.2 + rng() * 0.25));
    }
  };
  for (let row = 0; row < ATLAS_N; row++) {
    for (let col = 0; col < ATLAS_N; col++) {
      g.save();
      g.beginPath();
      g.rect(col * cell + 2, row * cell + 2, cell - 4, cell - 4);
      g.clip();
      const cx = col * cell + cell / 2;
      const cy = row * cell + cell / 2;
      const R = cell / 2;
      if (row === 0) {
        // passive drop: round body, scalloped rim, a few satellites
        const r = R * (0.3 + rng() * 0.12);
        blob(cx, cy, r);
        const sc = 9 + Math.floor(rng() * 9);
        for (let i = 0; i < sc; i++) {
          const a = (i / sc) * 6.283 + rng() * 0.3;
          blob(cx + Math.cos(a) * r * 0.93, cy + Math.sin(a) * r * 0.93, r * (0.14 + rng() * 0.16));
          if (rng() < 0.45) tendril(cx + Math.cos(a) * r * 0.9, cy + Math.sin(a) * r * 0.9, a, r * (0.25 + rng() * 0.7), r * 0.09);
        }
        for (let i = 0; i < 5; i++) {
          const a = rng() * 6.283;
          const d = r * (1.5 + rng() * 0.9);
          blob(cx + Math.cos(a) * d, cy + Math.sin(a) * d, r * (0.04 + rng() * 0.07));
        }
      } else if (row === 1) {
        // impact streak: elongated ellipse, tail + cast-off drops pointing "up" in the cell (−y canvas)
        const w = R * (0.1 + rng() * 0.07);
        const len = R * (0.75 + rng() * 0.35);
        const y0 = cy + len * 0.55;
        const n = 26;
        for (let i = 0; i < n; i++) {
          const t = i / (n - 1);
          const rr = w * Math.sin(Math.min(1, t * 1.4 + 0.12) * Math.PI * 0.5) * (1 - Math.pow(t, 2.2) * 0.86);
          blob(cx + (rng() - 0.5) * w * 0.25, y0 - t * len, rr);
        }
        tendril(cx, y0 - len, -Math.PI / 2 + (rng() - 0.5) * 0.2, R * (0.18 + rng() * 0.3), w * 0.3, true);
        for (let i = 0; i < 4; i++) {
          blob(cx + (rng() - 0.5) * w * 4, y0 - len * (0.4 + rng() * 0.9), w * (0.1 + rng() * 0.22));
        }
      } else if (row === 2) {
        // heavy splat: lumpy core with radiating spines
        const r = R * (0.24 + rng() * 0.1);
        for (let i = 0; i < 14; i++) {
          const a = rng() * 6.283;
          const d = r * rng() * 0.75;
          blob(cx + Math.cos(a) * d, cy + Math.sin(a) * d, r * (0.45 + rng() * 0.5));
        }
        const spines = 14 + Math.floor(rng() * 16);
        const bias = rng() * 6.283;
        for (let i = 0; i < spines; i++) {
          const a = (i / spines) * 6.283 + rng() * 0.35;
          const dirBoost = 0.6 + Math.max(0, Math.cos(a - bias)) * 1.3;
          tendril(cx + Math.cos(a) * r * 0.8, cy + Math.sin(a) * r * 0.8, a, r * (0.35 + rng() * 1.1) * dirBoost, r * (0.07 + rng() * 0.1));
        }
        for (let i = 0; i < 26; i++) {
          const a = rng() * 6.283;
          const d = r * (1.3 + rng() * 2.1);
          blob(cx + Math.cos(a) * d, cy + Math.sin(a) * d, r * (0.02 + rng() * rng() * 0.11));
        }
      } else {
        // fine spray / mist stipple, denser toward one side
        const n = 90 + Math.floor(rng() * 160);
        const bias = rng() * 6.283;
        for (let i = 0; i < n; i++) {
          const a = bias + (rng() - 0.5) * 2.6;
          const d = Math.pow(rng(), 0.7) * R * 0.9;
          const rr = 0.5 + rng() * rng() * R * 0.045;
          const x = cx + Math.cos(a) * d - Math.cos(bias) * R * 0.35;
          const y = cy + Math.sin(a) * d - Math.sin(bias) * R * 0.35;
          blob(x, y, rr);
          if (rng() < 0.12) tendril(x, y, a, rr * (3 + rng() * 6), rr * 0.6, false);
        }
      }
      g.restore();
    }
  }
  // metaball-style merge: blur then re-threshold
  const c2 = canvasOf(size);
  const g2 = c2.getContext('2d');
  g2.filter = `blur(${(cell / 256) * 2.2}px)`;
  g2.drawImage(c, 0, 0);
  const src = g2.getImageData(0, 0, size, size).data;
  // thickness field: wide blur of the mask gives a domed profile (thicker in the middle of big blobs)
  const c3 = canvasOf(size);
  const g3 = c3.getContext('2d');
  g3.filter = `blur(${(cell / 256) * 7}px)`;
  g3.drawImage(c, 0, 0);
  const thick = g3.getImageData(0, 0, size, size).data;
  const out = new Uint8ClampedArray(size * size * 4);
  const hgt = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    const a = src[i * 4 + 3] / 255;
    const m = Math.min(1, Math.max(0, (a - 0.42) / 0.16));
    const mask = m * m * (3 - 2 * m);
    const th = thick[i * 4 + 3] / 255;
    out[i * 4] = mask * 255; // coverage
    out[i * 4 + 1] = Math.min(1, th * 1.15) * mask * 255; // thickness (dark, pooled centre)
    out[i * 4 + 2] = 0;
    out[i * 4 + 3] = 255;
    hgt[i] = mask * (0.35 + th * 0.65);
  }
  // uploaded through a canvas (alpha is 255 everywhere, so no premultiply loss); v = 1 is the top row
  const map = texFromData(out, size, { repeat: false, aniso: 8 });
  const normalMap = texFromData(heightToNormal(hgt, size, 7, false), size, { repeat: false, aniso: 8 });
  return { map, normalMap };
}

// bullet strike on concrete: crater, pale spall ring, a few radial chips. R = darkness, G = light spall
export function makePockTexture(size = 128, seed = 3) {
  const rng = mulberry32(seed);
  const c = canvasOf(size);
  const g = c.getContext('2d');
  const R = size / 2;
  g.fillStyle = '#000';
  g.fillRect(0, 0, size, size);
  g.globalCompositeOperation = 'lighter';
  // pale spall
  for (let i = 0; i < 26; i++) {
    const a = rng() * 6.283;
    const d = R * (0.12 + rng() * 0.42);
    const r = R * (0.08 + rng() * 0.16);
    const gr = g.createRadialGradient(R + Math.cos(a) * d, R + Math.sin(a) * d, 0, R + Math.cos(a) * d, R + Math.sin(a) * d, r);
    gr.addColorStop(0, 'rgba(0,150,0,0.6)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, size, size);
  }
  // crater
  const cr = g.createRadialGradient(R, R, 0, R, R, R * 0.3);
  cr.addColorStop(0, 'rgba(255,0,0,1)');
  cr.addColorStop(0.55, 'rgba(230,0,0,0.9)');
  cr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = cr;
  g.fillRect(0, 0, size, size);
  // radial cracks
  g.strokeStyle = 'rgba(160,0,0,0.8)';
  for (let i = 0; i < 6; i++) {
    const a = rng() * 6.283;
    g.lineWidth = 0.8 + rng();
    g.beginPath();
    g.moveTo(R + Math.cos(a) * R * 0.15, R + Math.sin(a) * R * 0.15);
    const l = R * (0.4 + rng() * 0.5);
    g.lineTo(R + Math.cos(a + (rng() - 0.5) * 0.3) * l, R + Math.sin(a + (rng() - 0.5) * 0.3) * l);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 4;
  return t;
}

// ---- muzzle flash: star-shaped burst, front view --------------------------------------------
export function makeFlashTexture(size = 256, seed = 5, spikes = 5) {
  const rng = mulberry32(seed);
  const c = canvasOf(size);
  const g = c.getContext('2d');
  const R = size / 2;
  g.translate(R, R);
  g.globalCompositeOperation = 'lighter';
  const core = g.createRadialGradient(0, 0, 0, 0, 0, R * 0.55);
  core.addColorStop(0, 'rgba(255,250,235,1)');
  core.addColorStop(0.25, 'rgba(255,214,140,0.9)');
  core.addColorStop(0.6, 'rgba(255,130,40,0.28)');
  core.addColorStop(1, 'rgba(255,90,20,0)');
  g.fillStyle = core;
  g.beginPath();
  g.arc(0, 0, R * 0.55, 0, 6.283);
  g.fill();
  for (let i = 0; i < spikes; i++) {
    const a = (i / spikes) * 6.283 + (rng() - 0.5) * 0.5;
    const len = R * (0.62 + rng() * 0.36);
    const w = R * (0.1 + rng() * 0.1);
    g.save();
    g.rotate(a);
    const gr = g.createLinearGradient(0, 0, len, 0);
    gr.addColorStop(0, 'rgba(255,240,200,0.95)');
    gr.addColorStop(0.35, 'rgba(255,170,70,0.7)');
    gr.addColorStop(1, 'rgba(255,90,20,0)');
    g.fillStyle = gr;
    g.beginPath();
    g.moveTo(0, -w);
    g.quadraticCurveTo(len * 0.5, -w * 0.7, len, 0);
    g.quadraticCurveTo(len * 0.5, w * 0.7, 0, w);
    g.fill();
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// side view of the flash: a tapered tongue of flame along +x
export function makeFlashSideTexture(size = 256, seed = 9) {
  const rng = mulberry32(seed);
  const c = canvasOf(size);
  const g = c.getContext('2d');
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 9; i++) {
    const y = size / 2 + (rng() - 0.5) * size * 0.16;
    const len = size * (0.55 + rng() * 0.42);
    const w = size * (0.07 + rng() * 0.13);
    const gr = g.createLinearGradient(0, 0, len, 0);
    gr.addColorStop(0, 'rgba(255,245,220,0.85)');
    gr.addColorStop(0.3, 'rgba(255,180,80,0.6)');
    gr.addColorStop(1, 'rgba(255,80,10,0)');
    g.fillStyle = gr;
    g.beginPath();
    g.moveTo(0, y - w * 0.45);
    g.bezierCurveTo(len * 0.3, y - w, len * 0.7, y - w * 0.5, len, y + (rng() - 0.5) * w);
    g.bezierCurveTo(len * 0.7, y + w * 0.5, len * 0.3, y + w, 0, y + w * 0.45);
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// soft round sprite (smoke / mist)
export function makeSoftDot(size = 128) {
  const c = canvasOf(size);
  const g = c.getContext('2d');
  const R = size / 2;
  const gr = g.createRadialGradient(R, R, 0, R, R, R);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  gr.addColorStop(0.7, 'rgba(255,255,255,0.14)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  return t;
}

// brushed / parkerised micro-surface for gun metal & polymer: returns { roughnessMap, normalMap }
export function makeGunSurface(size = 256, seed = 31, grain = 1) {
  const fine = fbm(size, 32, 3, seed, 0.65);
  const mid = fbm(size, 6, 4, seed + 1);
  const rng = mulberry32(seed + 2);
  const rough = new Uint8ClampedArray(size * size * 4);
  const h = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    const n = rng();
    const r = 0.5 + (mid[i] - 0.5) * 0.9 + (fine[i] - 0.5) * 0.5 + (n - 0.5) * 0.3 * grain;
    const v = Math.min(1, Math.max(0, r)) * 255;
    rough[i * 4] = rough[i * 4 + 1] = rough[i * 4 + 2] = v;
    rough[i * 4 + 3] = 255;
    h[i] = (fine[i] - 0.5) * 0.6 + (n - 0.5) * 0.5 * grain;
  }
  return {
    roughnessMap: texFromData(rough, size, { aniso: 4 }),
    normalMap: texFromData(heightToNormal(h, size, 1.2 * grain), size, { aniso: 4 }),
  };
}
