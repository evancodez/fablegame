// Tileable micro-detail texture shared by the character shaders (generated once, 512x512 RGBA):
//  R  skin pores: cellular pits (1 = flat skin, dark = pore)
//  G  fine skin micro-relief: two crossing families of shallow furrows
//  B  high frequency value noise (grain, speckle, stubble)
//  A  fibres: noise stretched along one axis (hair strands, fabric slubs)
import * as THREE from 'three';

let TEX = null;

function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// periodic value noise on an n x n lattice, sampled at (x, y) in [0, 1)
function lattice(n, seed) {
  const r = rng(seed);
  const v = new Float32Array(n * n);
  for (let i = 0; i < v.length; i++) v[i] = r();
  return (x, y) => {
    const fx = x * n, fy = y * n;
    const xi = Math.floor(fx), yi = Math.floor(fy);
    let tx = fx - xi, ty = fy - yi;
    tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
    const x0 = ((xi % n) + n) % n, y0 = ((yi % n) + n) % n, x1 = (x0 + 1) % n, y1 = (y0 + 1) % n;
    const a = v[x0 + y0 * n], b = v[x1 + y0 * n], c = v[x0 + y1 * n], d = v[x1 + y1 * n];
    return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
  };
}

export function detailTexture() {
  if (TEX) return TEX;
  const S = 512;
  const data = new Uint8Array(S * S * 4);
  // cellular pores: jittered points on a periodic 40x40 grid
  const C = 40;
  const r = rng(91);
  const pts = new Float32Array(C * C * 3);
  for (let i = 0; i < C * C; i++) { pts[i * 3] = r(); pts[i * 3 + 1] = r(); pts[i * 3 + 2] = 0.55 + r() * 0.6; }
  const n1 = lattice(64, 3), n2 = lattice(128, 5), n3 = lattice(256, 7), n4 = lattice(32, 11);
  const fa = lattice(256, 13), fb = lattice(16, 17);
  const wa = lattice(48, 19), wb = lattice(96, 23);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S, v = y / S;
      // pores
      const gx = u * C, gy = v * C;
      const cx = Math.floor(gx), cy = Math.floor(gy);
      let d1 = 9;
      let sz = 1;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const ix = (((cx + ox) % C) + C) % C, iy = (((cy + oy) % C) + C) % C;
          const p = (ix + iy * C) * 3;
          const dx = cx + ox + pts[p] - gx, dy = cy + oy + pts[p + 1] - gy;
          const d = Math.hypot(dx, dy) / pts[p + 2];
          if (d < d1) { d1 = d; sz = pts[p + 2]; }
        }
      }
      const pore = Math.min(1, Math.pow(Math.min(1, d1 / 0.36), 1.6));
      // crossing furrows (skin "diamonds")
      const w1 = Math.abs(Math.sin((u * 31 + v * 17 + wa(u, v) * 1.6) * Math.PI));
      const w2 = Math.abs(Math.sin((u * 13 - v * 29 + wb(u, v) * 1.6) * Math.PI));
      const furrow = 1 - (1 - Math.pow(w1, 0.25)) * 0.55 - (1 - Math.pow(w2, 0.25)) * 0.45;
      const grain = n3(u, v) * 0.5 + n2(u, v) * 0.3 + n1(u, v) * 0.2;
      // fibres: stretched along x
      const fib = fa(u, v * 0.06) * 0.6 + fa(u * 1.7 + 0.3, v * 0.11) * 0.4;
      const i = (x + y * S) * 4;
      data[i] = Math.round(Math.max(0, Math.min(1, pore * (0.85 + 0.15 * n4(u, v)))) * 255);
      data[i + 1] = Math.round(Math.max(0, Math.min(1, furrow)) * 255);
      data[i + 2] = Math.round(Math.max(0, Math.min(1, (grain - 0.5) * 2.2 + 0.5)) * 255);
      data[i + 3] = Math.round(Math.max(0, Math.min(1, (fib - 0.5) * 2.4 + 0.5 + (fb(u, v) - 0.5) * 0.3)) * 255);
    }
  }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  TEX = t;
  return t;
}
