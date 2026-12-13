// Anatomy of the procedural human: lists of signed-distance primitives (absolute T-pose coordinates,
// metres; +X = character's left, +Z = forward) that are blended, polygonised and auto-skinned.
// The garments are built from the same anatomical primitives (inflated by an ease offset, plus drape
// shapes that bridge the hollows the way cloth does), so clothing follows the body underneath.
//
// Zones (4th component of the aSurf attribute, from the closest primitive) let the shaders colour
// lips, nails, soles, laces, collars, pockets etc. without textures.
import * as THREE from 'three';
import { RIG, CHAINS, mirrorName } from './humanrig.js';
import { compilePrim, mirrorPrim, both, polygonize, computeWeights, maskWeights, mirrorMesh, toGeometry, fbm3, noise3 } from './sdf.js';

const sstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const T = (name) => RIG.tpos.get(name);
const arr = (v) => [v.x, v.y, v.z];
const lerp3 = (a, b, t) => [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t];
const gauss = (x, c, w) => Math.exp(-((x - c) * (x - c)) / (w * w));

export const EYE = { x: 0.0315, y: 1.686, z: 0.0705, r: 0.0122 };

// zone ids (see the shaders in human.js)
export const ZONE = {
  skin: 0, lips: 1, ear: 2, lid: 3, nose: 4, nail: 1, knuckle: 2,
  rib: 1, band: 2, pocket: 3, loop: 4, flap: 3,
  outsole: 1, midsole: 2, laces: 3, collar: 4, toecap: 0, heel: 0,
  brim: 1, button: 2,
  plate: 1, strap: 2, pouch: 3, buckle: 4,
};
const Z = ZONE;

// ---- head + neck (skin) -------------------------------------------------------------------------
function earPrims() {
  // ear-local frame: N = outward normal of the ear plate (lateral, facing a little forward),
  // U = backward along the plate, V = up
  const a = 30 * Math.PI / 180;
  const C = [0.0742, 1.667, -0.012];
  const N = [Math.cos(a), 0, Math.sin(a)], U = [Math.sin(a), 0, -Math.cos(a)];
  const P = (u, v, w = 0) => [C[0] + U[0] * u + N[0] * w, C[1] + v, C[2] + U[2] * u + N[2] * w];
  const E = { bone: 'Head', w: 'Head', part: 0, zone: Z.ear };
  const rot = [0, -30, 0];
  const out = [
    { t: 'el', c: P(0.012, 0.0, 0.002), r: [0.0042, 0.0275, 0.0155], rot, k: 0.004, ...E }, // plate
    { t: 'el', c: P(0.002, -0.002, -0.004), r: [0.006, 0.016, 0.008], rot, k: 0.006, ...E }, // root on the skull
    { t: 'el', c: P(0.009, -0.0235, 0.0015), r: [0.0042, 0.0085, 0.0072], rot, k: 0.004, ...E }, // lobe
    { t: 'el', c: P(-0.002, -0.004, 0.004), r: [0.0028, 0.0042, 0.003], rot, k: 0.003, ...E }, // tragus
  ];
  const helix = [[-0.003, 0.017], [0.004, 0.0275], [0.014, 0.0285], [0.0225, 0.021], [0.0265, 0.008], [0.025, -0.006], [0.019, -0.016], [0.012, -0.021]];
  for (let i = 0; i + 1 < helix.length; i++) {
    const r0 = i === 0 ? 0.0024 : 0.0031, r1 = 0.0031;
    out.push({ t: 'rc', a: P(helix[i][0], helix[i][1], 0.0034), b: P(helix[i + 1][0], helix[i + 1][1], 0.0034), ra: r0, rb: r1, k: 0.002, ...E });
  }
  // antihelix with its upper crus
  out.push({ t: 'rc', a: P(0.017, 0.013, 0.0035), b: P(0.0145, -0.009, 0.0035), ra: 0.0024, rb: 0.0021, k: 0.003, ...E });
  out.push({ t: 'rc', a: P(0.017, 0.013, 0.0032), b: P(0.007, 0.02, 0.0032), ra: 0.0019, rb: 0.0016, k: 0.003, ...E });
  out.push({ t: 'el', c: P(0.012, -0.013, 0.0032), r: [0.0025, 0.0035, 0.004], rot, k: 0.003, ...E }); // antitragus
  return out;
}
function earCuts() {
  const a = 30 * Math.PI / 180;
  const C = [0.0742, 1.667, -0.012];
  const N = [Math.cos(a), 0, Math.sin(a)], U = [Math.sin(a), 0, -Math.cos(a)];
  const P = (u, v, w = 0) => [C[0] + U[0] * u + N[0] * w, C[1] + v, C[2] + U[2] * u + N[2] * w];
  return [
    { t: 'el', c: P(0.0055, -0.003, 0.0065), r: [0.0048, 0.0098, 0.0072], rot: [0, -30, 0], k: 0.003, op: 'sub', bone: 'Head' }, // concha
    { t: 'el', c: P(0.0115, 0.0145, 0.0058), r: [0.0028, 0.006, 0.006], rot: [0, -30, 0], k: 0.002, op: 'sub', bone: 'Head' }, // fossa
    { t: 'el', c: P(0.0205, 0.004, 0.0062), r: [0.0024, 0.012, 0.0028], rot: [0, -30, 0], k: 0.002, op: 'sub', bone: 'Head' }, // scapha
  ];
}

function headPrims() {
  const H = { bone: 'Head', w: 'Head', part: 0 };
  const N = { bone: 'Neck', w: 'neck', part: 0 };
  const C = { bone: 'Spine2', w: 'Spine2', part: 0 };
  const L = { ...H, zone: Z.lips };
  const NO = { ...H, zone: Z.nose };
  const mid = [
    // skull
    { t: 'el', c: [0, 1.712, -0.02], r: [0.0752, 0.091, 0.0965], k: 0.02, ...H }, // cranium
    { t: 'el', c: [0, 1.735, -0.03], r: [0.0765, 0.066, 0.078], k: 0.03, ...H }, // parietal width
    { t: 'el', c: [0, 1.7385, 0.033], r: [0.0615, 0.052, 0.05], k: 0.03, ...H }, // forehead
    { t: 'el', c: [0, 1.67, -0.079], r: [0.052, 0.045, 0.033], k: 0.03, ...H }, // occiput
    { t: 'el', c: [0, 1.7005, 0.0872], r: [0.0135, 0.0098, 0.0082], k: 0.012, ...H }, // glabella
    // face
    { t: 'el', c: [0, 1.651, 0.042], r: [0.047, 0.054, 0.05], k: 0.026, ...H }, // midface
    { t: 'el', c: [0, 1.606, 0.028], r: [0.042, 0.029, 0.05], k: 0.024, ...H }, // mandible
    { t: 'el', c: [0, 1.584, 0.077], r: [0.0195, 0.016, 0.015], k: 0.016, ...H }, // chin
    { t: 'el', c: [0, 1.589, 0.032], r: [0.039, 0.019, 0.04], k: 0.02, ...H }, // under the chin
    { t: 'el', c: [0, 1.627, 0.079], r: [0.0275, 0.021, 0.0162], k: 0.016, ...H }, // muzzle
    { t: 'el', c: [0, 1.6005, 0.0832], r: [0.0185, 0.0085, 0.0102], k: 0.012, ...H }, // mentalis
    // lips: the tubercle of the upper lip and the fuller centre of the lower lip
    { t: 'el', c: [0, 1.6232, 0.0928], r: [0.0078, 0.0043, 0.0064], k: 0.003, ...L },
    { t: 'el', c: [0, 1.6136, 0.0918], r: [0.0125, 0.0058, 0.0074], k: 0.004, ...L },
    // nose
    { t: 'rc', a: [0, 1.6965, 0.0898], b: [0, 1.6655, 0.1098], ra: 0.0058, rb: 0.0068, side: [1, 0, 0], sx: 1.55, k: 0.011, ...NO }, // dorsum
    { t: 'el', c: [0, 1.6555, 0.1135], r: [0.0086, 0.0078, 0.0082], k: 0.0085, ...NO }, // tip
    { t: 'el', c: [0, 1.6455, 0.1078], r: [0.0041, 0.004, 0.007], k: 0.0045, ...NO }, // columella
    // neck, throat, upper chest (hidden under the collar)
    { t: 'rc', a: [0, 1.425, -0.022], b: [0, 1.612, -0.012], ra: 0.06, rb: 0.0535, side: [1, 0, 0], sx: 1.06, k: 0.02, ...N },
    { t: 'el', c: [0, 1.536, 0.0405], r: [0.0105, 0.0165, 0.0105], k: 0.02, ...N }, // larynx
    { t: 'el', c: [0, 1.497, -0.064], r: [0.016, 0.014, 0.014], k: 0.02, ...N }, // C7
    { t: 'el', c: [0, 1.4, -0.004], r: [0.13, 0.075, 0.078], k: 0.03, ...C }, // upper chest
  ];
  const side = [
    { t: 'el', c: [EYE.x, EYE.y, EYE.z], r: [0.0143, 0.0143, 0.0143], k: 0.0055, ...H, zone: Z.lid }, // lid shell (concentric with the eye)
    { t: 'el', c: [0.0335, 1.674, 0.0722], r: [0.0155, 0.0068, 0.0102], k: 0.0095, ...H }, // lower lid / tear trough
    // brow ridge along the upper rim of the orbit
    { t: 'rc', a: [0.011, 1.7025, 0.0885], b: [0.031, 1.7082, 0.0858], ra: 0.0078, rb: 0.0072, k: 0.012, ...H },
    { t: 'rc', a: [0.031, 1.7082, 0.0858], b: [0.053, 1.7045, 0.0705], ra: 0.0072, rb: 0.0062, k: 0.012, ...H },
    { t: 'el', c: [0.0505, 1.6705, 0.0505], r: [0.0195, 0.0125, 0.0255], rot: [0, -28, 0], k: 0.026, ...H }, // zygoma
    { t: 'el', c: [0.049, 1.655, 0.036], r: [0.02, 0.02, 0.03], k: 0.03, ...H }, // soft fill under the cheekbone
    { t: 'rc', a: [0.057, 1.6735, 0.04], b: [0.066, 1.6705, -0.006], ra: 0.0085, rb: 0.0075, k: 0.022, ...H }, // zygomatic arch
    { t: 'el', c: [0.035, 1.6435, 0.0575], r: [0.0205, 0.024, 0.0205], k: 0.026, ...H }, // cheek
    { t: 'el', c: [0.061, 1.7045, 0.02], r: [0.016, 0.028, 0.038], k: 0.03, ...H }, // temple
    { t: 'rc', a: [0.016, 1.577, 0.0695], b: [0.0445, 1.5985, -0.006], ra: 0.011, rb: 0.0125, k: 0.018, ...H }, // jaw line
    { t: 'rc', a: [0.0445, 1.5985, -0.006], b: [0.0525, 1.65, -0.0125], ra: 0.0125, rb: 0.0108, k: 0.02, ...H }, // ramus
    { t: 'el', c: [0.0105, 1.5805, 0.0755], r: [0.0095, 0.0095, 0.0095], k: 0.012, ...H }, // mental tubercle
    // lips towards the corners: they thin out and follow the curve of the teeth
    { t: 'rc', a: [0.0038, 1.6244, 0.0928], b: [0.0215, 1.6203, 0.0838], ra: 0.0041, rb: 0.0021, k: 0.003, ...L },
    { t: 'rc', a: [0.0045, 1.6138, 0.0915], b: [0.0195, 1.6178, 0.0838], ra: 0.0056, rb: 0.0024, k: 0.004, ...L },
    { t: 'rc', a: [0.0034, 1.6285, 0.0958], b: [0.0042, 1.6392, 0.0992], ra: 0.0014, rb: 0.0016, k: 0.006, ...H }, // philtrum ridge
    { t: 'el', c: [0.0072, 1.673, 0.0985], r: [0.0056, 0.016, 0.0085], k: 0.008, ...NO }, // nasal sidewall
    { t: 'el', c: [0.0108, 1.6482, 0.1018], r: [0.0062, 0.0058, 0.0078], k: 0.007, ...NO }, // ala
    { t: 'rc', a: [0.052, 1.632, -0.03], b: [0.013, 1.462, 0.047], ra: 0.0118, rb: 0.0108, k: 0.02, ...N }, // sternomastoid
    { t: 'rc', a: [0.024, 1.535, -0.052], b: [0.17, 1.468, -0.03], ra: 0.035, rb: 0.03, k: 0.035, ...C, w: 'Spine2' }, // trapezius
    { t: 'rc', a: [0.016, 1.4625, 0.051], b: [0.165, 1.48, -0.006], ra: 0.0088, rb: 0.0088, k: 0.02, ...C }, // clavicle
    { t: 'el', c: [0.07, 1.385, 0.05], r: [0.07, 0.05, 0.035], k: 0.03, ...C }, // pectoral (top)
    ...earPrims(),
  ];
  const cuts = [
    { t: 'el', c: [EYE.x + 0.0012, EYE.y - 0.0001, 0.0885], r: [0.015, 0.0061, 0.0125], rot: [0, 0, 7], k: 0.0022, op: 'sub', bone: 'Head' }, // palpebral fissure
    { t: 'el', c: [EYE.x - 0.0004, EYE.y + 0.0092, 0.0838], r: [0.0128, 0.0012, 0.0038], rot: [0, 0, 5], k: 0.0025, op: 'sub', bone: 'Head' }, // upper lid crease
    { t: 'el', c: [0.0058, 1.6438, 0.1058], r: [0.0031, 0.0024, 0.0054], rot: [0, 15, 0], k: 0.003, op: 'sub', bone: 'Head' }, // nostril
    { t: 'el', c: [0.0192, 1.6492, 0.0982], r: [0.0015, 0.006, 0.0036], k: 0.005, op: 'sub', bone: 'Head' }, // alar crease
    { t: 'el', c: [0.0236, 1.6194, 0.0835], r: [0.002, 0.0022, 0.003], k: 0.004, op: 'sub', bone: 'Head' }, // mouth corner
    { t: 'rc', a: [0.0225, 1.636, 0.0935], b: [0.0305, 1.616, 0.0825], ra: 0.0013, rb: 0.0011, k: 0.006, op: 'sub', bone: 'Head' }, // nasolabial fold
    ...earCuts(),
  ];
  const midCuts = [
    { t: 'el', c: [0, 1.6194, 0.081], r: [0.0238, 0.0016, 0.025], k: 0.0016, op: 'sub', bone: 'Head' }, // mouth slit
    { t: 'el', c: [0, 1.6175, 0.064], r: [0.0205, 0.0102, 0.02], k: 0.004, op: 'sub', bone: 'Head' }, // oral cavity
    { t: 'el', c: [0, 1.6045, 0.0905], r: [0.012, 0.0026, 0.0028], k: 0.006, op: 'sub', bone: 'Head' }, // labiomental groove
  ];
  return [...mid, ...both(side), ...both(cuts), ...midCuts];
}

// face rig masks (bind space)
export const faceMasks = {
  jaw(x, y, z) {
    const ax = Math.abs(x);
    // boundary: the mouth line at the front, rising toward the ear along the jaw
    const yLine = 1.6194 + sstep(0.075, 0.0, z) * 0.026;
    const fade = 0.0012 + sstep(0.02, 0.045, ax) * 0.013 + sstep(0.07, 0.03, z) * 0.01;
    const m = sstep(yLine + fade, yLine - fade, y);
    return m * sstep(-0.03, 0.012, z) * sstep(1.548, 1.578, y) * (1 - sstep(0.06, 0.075, ax));
  },
  lid(s) {
    const ex = EYE.x * s;
    return (x, y, z) => {
      const dx = x - ex, dy = y - EYE.y, dz = z - EYE.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 0.024 || dz < 0) return 0;
      const phi = Math.atan2(dy, dz);
      return sstep(0.0, 0.1, phi) * (1 - sstep(0.75, 1.15, phi)) * sstep(0.022, 0.0175, dist) * (1 - sstep(0.0135, 0.0195, Math.abs(dx)));
    };
  },
  brow(s) {
    const bx = 0.03 * s;
    return (x, y, z) => {
      const d = Math.hypot((x - bx) / 0.03, (y - 1.709) / 0.014, (z - 0.085) / 0.03);
      return d > 1.6 ? 0 : Math.exp(-d * d * 1.6) * 0.9;
    };
  },
};

// ---- arm + hand (left; the right one is mirrored) ---------------------------------------------
const FINGERS = [
  ['Thumb', 1.16], ['Index', 1.0], ['Middle', 1.03], ['Ring', 0.97], ['Pinky', 0.84],
];
function armPrims() {
  const A = { bone: 'LeftArm', w: 'armL', part: 1 };
  const F = { bone: 'LeftForeArm', w: 'armL', part: 1 };
  const Hd = { bone: 'LeftHand', w: 'LeftHand', part: 1 };
  const p = [
    // shoulder and upper arm
    { t: 'el', c: [0.19, 1.439, -0.016], r: [0.062, 0.046, 0.056], k: 0.028, ...A }, // deltoid
    { t: 'el', c: [0.232, 1.448, 0.014], r: [0.05, 0.036, 0.03], k: 0.025, ...A }, // anterior deltoid
    { t: 'el', c: [0.23, 1.448, -0.046], r: [0.05, 0.036, 0.03], k: 0.025, ...A }, // posterior deltoid
    { t: 'rc', a: [0.22, 1.45, -0.018], b: [0.452, 1.449, -0.02], ra: 0.0425, rb: 0.0355, k: 0.02, ...A },
    { t: 'el', c: [0.338, 1.4525, 0.0085], r: [0.08, 0.0325, 0.032], k: 0.024, ...A }, // biceps
    { t: 'el', c: [0.315, 1.4475, -0.0455], r: [0.088, 0.0335, 0.0295], k: 0.024, ...A }, // triceps
    { t: 'el', c: [0.272, 1.468, -0.034], r: [0.058, 0.024, 0.024], k: 0.02, ...A }, // triceps lateral head
    { t: 'el', c: [0.405, 1.4655, -0.006], r: [0.05, 0.021, 0.024], k: 0.02, ...A }, // brachialis
    // elbow
    { t: 'el', c: [0.4685, 1.4495, -0.0465], r: [0.016, 0.0155, 0.0118], k: 0.014, ...A }, // olecranon
    { t: 'el', c: [0.4635, 1.4305, -0.026], r: [0.012, 0.0115, 0.0118], k: 0.014, ...A }, // medial epicondyle
    { t: 'el', c: [0.4635, 1.4695, -0.03], r: [0.0095, 0.0095, 0.0095], k: 0.012, ...A }, // lateral epicondyle
    // forearm
    { t: 'el', c: [0.528, 1.4675, 0.0045], r: [0.08, 0.0265, 0.0295], k: 0.026, ...F }, // brachioradialis
    { t: 'el', c: [0.542, 1.4305, -0.0125], r: [0.085, 0.0275, 0.0335], k: 0.026, ...F }, // flexors
    { t: 'el', c: [0.548, 1.4615, -0.0355], r: [0.085, 0.0235, 0.0275], k: 0.026, ...F }, // extensors
    { t: 'rc', a: [0.48, 1.45, -0.018], b: [0.716, 1.449, -0.018], ra: 0.0345, rb: 0.0218, side: [0, 0, 1], sx: 1.2, sz: 0.8, k: 0.024, ...F },
    { t: 'el', c: [0.7185, 1.4525, -0.0455], r: [0.0085, 0.0072, 0.0072], k: 0.008, ...F }, // ulna head
    { t: 'el', c: [0.712, 1.452, 0.0075], r: [0.012, 0.009, 0.008], k: 0.01, ...F }, // radius styloid
    // hand
    { t: 'bx', c: [0.7825, 1.4475, -0.021], h: [0.0475, 0.0115, 0.0405], round: 0.011, k: 0.012, ...Hd }, // palm
    { t: 'el', c: [0.745, 1.4465, -0.02], r: [0.022, 0.0152, 0.0325], k: 0.015, ...Hd }, // carpus / heel of the hand
    { t: 'el', c: [0.763, 1.4365, 0.0115], r: [0.0305, 0.0135, 0.0192], rot: [0, -35, 0], k: 0.014, ...Hd }, // thenar
    { t: 'el', c: [0.772, 1.4395, -0.0505], r: [0.034, 0.011, 0.0125], k: 0.012, ...Hd }, // hypothenar
    { t: 'el', c: [0.789, 1.4545, -0.022], r: [0.042, 0.0055, 0.034], k: 0.012, ...Hd }, // dorsal arch
    { t: 'el', c: [0.7935, 1.4415, 0.0205], r: [0.02, 0.0068, 0.0145], k: 0.012, ...Hd }, // thumb web
  ];
  for (const [name, s] of FINGERS) {
    const j = [1, 2, 3, 4].map((i) => T(`LeftHand${name}${i}`));
    const w = name.toLowerCase() + 'L';
    const thumb = name === 'Thumb';
    const base = thumb ? 0.0116 : 0.0095;
    const r = [base * s, base * 0.9 * s, base * 0.82 * s, base * 0.74 * s];
    const k = 0.0032;
    const B = (i) => ({ bone: `LeftHand${name}${i}`, w, part: 1 });
    const tip = lerp3(j[2], j[3], 0.8);
    p.push({ t: 'rc', a: arr(j[0]), b: arr(j[1]), ra: r[0], rb: r[1], sz: 0.9, k: thumb ? 0.01 : k, ...B(1) });
    p.push({ t: 'rc', a: arr(j[1]), b: arr(j[2]), ra: r[1] * 0.97, rb: r[2], sz: 0.9, k, ...B(2) });
    p.push({ t: 'rc', a: arr(j[2]), b: tip, ra: r[2] * 0.97, rb: r[3], sz: 0.88, k, ...B(3) });
    // joint knuckles
    p.push({ t: 'el', c: [j[1].x, j[1].y + r[1] * 0.12, j[1].z], r: [r[1] * 0.95, r[1] * 0.98, r[1] * 1.08], k: 0.003, ...B(2), zone: Z.knuckle });
    p.push({ t: 'el', c: [j[2].x, j[2].y + r[2] * 0.1, j[2].z], r: [r[2] * 0.9, r[2] * 0.95, r[2] * 1.05], k: 0.003, ...B(3), zone: Z.knuckle });
    // finger pad and nail plate on the distal segment
    const dir = new THREE.Vector3().subVectors(j[3], j[2]).normalize();
    const nailC = lerp3(j[2], j[3], 0.55);
    p.push({ t: 'el', c: [nailC[0], nailC[1] - r[3] * 0.25, nailC[2]], r: [r[3] * 1.25, r[3] * 0.85, r[3] * 1.0], k: 0.004, ...B(3) });
    if (!thumb) {
      p.push({ t: 'bx', c: [nailC[0] + dir.x * 0.002, nailC[1] + r[3] * 0.62, nailC[2]], h: [0.0058 * s, 0.0012, r[3] * 0.72], round: 0.0011, k: 0.0025, ...B(3), zone: Z.nail });
      p.push({ t: 'el', c: [j[0].x - 0.004, j[0].y + 0.0035, j[0].z], r: [0.0115, 0.0095, 0.0105], k: 0.006, ...Hd, zone: Z.knuckle }); // MCP knuckle
      // extensor tendon over the back of the hand
      p.push({ t: 'rc', a: [0.745, 1.4585, -0.02 + (j[0].z + 0.02) * 0.3], b: [j[0].x - 0.012, j[0].y + 0.0105, j[0].z], ra: 0.0024, rb: 0.0028, k: 0.006, ...Hd });
    } else {
      const tn = lerp3(j[2], j[3], 0.58);
      p.push({ t: 'el', c: [tn[0] - 0.0022, tn[1] + r[3] * 0.48, tn[2] + 0.0012], r: [0.0062, 0.0016, 0.0058], rot: [0, -38, -10], k: 0.0025, ...B(3), zone: Z.nail });
    }
  }
  return p;
}

// ---- body under the clothes ---------------------------------------------------------------------
function torsoBody() {
  const S2 = { bone: 'Spine2', w: 'torso', part: 0 };
  const S1 = { bone: 'Spine1', w: 'torso', part: 0 };
  const S0 = { bone: 'Spine', w: 'torso', part: 0 };
  const Hp = { bone: 'Hips', w: 'torso', part: 0 };
  const mid = [
    { t: 'el', c: [0, 1.312, -0.009], r: [0.141, 0.168, 0.107], k: 0.04, ...S2 }, // ribcage
    { t: 'bx', c: [0, 1.412, -0.018], h: [0.15, 0.044, 0.08], round: 0.045, k: 0.035, ...S2 }, // shoulder girdle
    { t: 'el', c: [0, 1.135, 0.026], r: [0.118, 0.13, 0.086], k: 0.04, ...S0 }, // abdomen
    { t: 'rc', a: [0, 1.24, -0.008], b: [0, 1.0, -0.002], ra: 0.128, rb: 0.142, side: [1, 0, 0], sz: 0.71, k: 0.04, ...S1 }, // waist
    { t: 'el', c: [0, 1.395, -0.004], r: [0.13, 0.075, 0.078], k: 0.03, ...S2 }, // upper chest
  ];
  const side = [
    { t: 'el', c: [0.069, 1.358, 0.058], r: [0.073, 0.053, 0.038], rot: [0, 18, -14], k: 0.03, ...S2 }, // pectoral
    { t: 'el', c: [0.086, 1.37, -0.087], r: [0.07, 0.086, 0.03], k: 0.04, ...S2 }, // shoulder blade
    { t: 'el', c: [0.116, 1.27, -0.044], r: [0.04, 0.12, 0.074], k: 0.04, ...S2 }, // lats
    { t: 'rc', a: [0.024, 1.502, -0.04], b: [0.165, 1.452, -0.026], ra: 0.04, rb: 0.03, k: 0.035, ...S2, w: 'Spine2' }, // trapezius
    { t: 'el', c: [0.118, 1.05, 0.002], r: [0.042, 0.065, 0.072], k: 0.04, ...S0 }, // flank
  ];
  return [...mid, ...both(side)];
}
function pelvisBody() {
  const Hp = { bone: 'Hips', w: 'Hips', part: 0 };
  return [
    { t: 'el', c: [0, 0.952, 0.0], r: [0.158, 0.1, 0.104], k: 0.04, ...Hp }, // pelvis
    { t: 'rc', a: [0, 1.06, -0.002], b: [0, 0.95, 0.0], ra: 0.142, rb: 0.152, side: [1, 0, 0], sz: 0.71, k: 0.03, ...Hp }, // waist
    ...both([
      { t: 'el', c: [0.073, 0.893, -0.06], r: [0.08, 0.094, 0.07], k: 0.04, ...Hp }, // glute
      { t: 'el', c: [0.12, 1.02, 0.004], r: [0.04, 0.05, 0.07], k: 0.04, ...Hp }, // flank / iliac crest
    ]),
    { t: 'el', c: [0, 0.872, 0.012], r: [0.062, 0.052, 0.072], k: 0.04, ...Hp }, // crotch
  ];
}
function legBody() {
  const Lg = { bone: 'LeftUpLeg', w: 'legL', part: 3 };
  const Sh = { bone: 'LeftLeg', w: 'legL', part: 3 };
  return [
    { t: 'rc', a: [0.094, 0.93, 0.0], b: [0.1, 0.52, 0.004], ra: 0.082, rb: 0.056, k: 0.035, ...Lg }, // thigh
    { t: 'el', c: [0.105, 0.72, 0.028], r: [0.066, 0.17, 0.058], k: 0.03, ...Lg }, // quadriceps
    { t: 'el', c: [0.075, 0.578, 0.03], r: [0.04, 0.06, 0.04], k: 0.025, ...Lg }, // vastus medialis
    { t: 'el', c: [0.14, 0.7, 0.0], r: [0.035, 0.15, 0.055], k: 0.03, ...Lg }, // vastus lateralis
    { t: 'el', c: [0.1, 0.72, -0.04], r: [0.06, 0.16, 0.05], k: 0.03, ...Lg }, // hamstrings
    { t: 'el', c: [0.048, 0.82, 0.0], r: [0.04, 0.09, 0.06], k: 0.03, ...Lg }, // adductors
    { t: 'el', c: [0.1, 0.502, 0.006], r: [0.052, 0.05, 0.048], k: 0.025, ...Lg }, // knee
    { t: 'el', c: [0.1, 0.512, 0.048], r: [0.024, 0.028, 0.014], k: 0.015, ...Lg }, // patella
    { t: 'rc', a: [0.1, 0.5, 0.004], b: [0.1, 0.1, -0.016], ra: 0.048, rb: 0.031, k: 0.03, ...Sh }, // shin
    { t: 'el', c: [0.085, 0.375, -0.04], r: [0.034, 0.095, 0.042], k: 0.03, ...Sh }, // gastrocnemius (medial)
    { t: 'el', c: [0.117, 0.385, -0.035], r: [0.03, 0.085, 0.036], k: 0.03, ...Sh }, // gastrocnemius (lateral)
    { t: 'el', c: [0.1, 0.26, -0.03], r: [0.042, 0.09, 0.038], k: 0.03, ...Sh }, // soleus
  ];
}

// ---- T-shirt / long sleeve --------------------------------------------------------------------
// collar ring: higher at the back (C7) than at the front (jugular notch); NECK_AX is its axis
const NECK_C = [0, 1.477, -0.014];
const NECK_T = 16;
const NECK_AX = [0, Math.cos(NECK_T * Math.PI / 180), Math.sin(NECK_T * Math.PI / 180)];
const neckAt = (t) => NECK_C.map((v, i) => v + NECK_AX[i] * t);
function shirtPrims(longSleeve = false) {
  const A = { bone: 'LeftArm', w: 'armL', part: 1 };
  const F = { bone: 'LeftForeArm', w: 'armL', part: 1 };
  const S2 = { bone: 'Spine2', w: 'torso', part: 0 };
  const sleeveEnd = longSleeve ? 0.702 : 0.352;
  const mid = [
    ...torsoBody(),
    // cloth falls straight from the chest and the shoulder blades instead of following the hollows
    { t: 'rc', a: [0, 1.33, 0.004], b: [0, 0.94, 0.004], ra: 0.142, rb: 0.157, side: [1, 0, 0], sz: 0.745, k: 0.05, bone: 'Spine1', w: 'torso', part: 0 },
    { t: 'el', c: [0, 1.22, 0.045], r: [0.118, 0.12, 0.07], k: 0.06, bone: 'Spine1', w: 'torso', part: 0 },
    // rib collar
    { t: 'to', c: NECK_C, R: 0.0712, r: 0.0082, sy: 1.25, rot: [NECK_T, 0, 0], k: 0.007, ...S2, w: 'Spine2', zone: Z.rib },
    // bottom hem band
    { t: 'rc', a: [0, 0.982, 0.003], b: [0, 0.952, 0.003], ra: 0.1588, rb: 0.159, side: [1, 0, 0], sz: 0.75, k: 0.006, bone: 'Hips', w: 'Hips', part: 0, zone: Z.band },
  ];
  const side = [
    { t: 'el', c: [0.19, 1.438, -0.016], r: [0.062, 0.047, 0.058], k: 0.034, ...A }, // shoulder cap
    { t: 'el', c: [0.152, 1.33, -0.012], r: [0.035, 0.07, 0.07], k: 0.05, ...S2 }, // under the arm, the cloth bridges to the sleeve
  ];
  if (longSleeve) {
    side.push(
      { t: 'rc', a: [0.205, 1.45, -0.018], b: [0.468, 1.448, -0.022], ra: 0.055, rb: 0.045, k: 0.03, ...A },
      { t: 'el', c: [0.468, 1.4465, -0.03], r: [0.046, 0.046, 0.046], k: 0.03, ...A }, // elbow
      { t: 'rc', a: [0.47, 1.448, -0.02], b: [0.69, 1.4495, -0.018], ra: 0.045, rb: 0.0365, side: [0, 0, 1], sx: 1.06, sz: 0.92, k: 0.03, ...F },
      { t: 'to', c: [0.692, 1.4495, -0.018], R: 0.0338, r: 0.0066, rot: [0, 0, 90], k: 0.006, ...F, zone: Z.band }, // cuff
    );
  } else {
    side.push(
      { t: 'rc', a: [0.205, 1.45, -0.018], b: [sleeveEnd, 1.449, -0.019], ra: 0.0615, rb: 0.0585, k: 0.03, ...A },
      { t: 'to', c: [sleeveEnd - 0.005, 1.449, -0.019], R: 0.0555, r: 0.0062, rot: [0, 0, 90], k: 0.006, ...A, zone: Z.band }, // sleeve hem
    );
  }
  const cuts = [
    longSleeve
      ? { t: 'bx', c: [sleeveEnd + 0.2, 1.45, -0.018], h: [0.2, 0.12, 0.12], round: 0.002, k: 0.004, op: 'sub', bone: 'LeftForeArm' }
      : { t: 'bx', c: [sleeveEnd + 0.2, 1.45, -0.018], h: [0.2, 0.12, 0.12], round: 0.002, k: 0.004, op: 'sub', bone: 'LeftArm' },
  ];
  const midCuts = [
    { t: 'pl', c: [0, 0.952, 0], n: [0, -1, 0], k: 0.004, op: 'int', bone: 'Hips' }, // hem
    // neck hole: everything above the collar ring, inside a cone that widens upwards
    { t: 'cy', c: neckAt(0.1), r: 0.16, hh: 0.1, round: 0.002, rot: [NECK_T, 0, 0], k: 0.006, op: 'sub', bone: 'Spine2',
      clip: [{ t: 'rc', a: neckAt(-0.05), b: neckAt(0.15), ra: 0.0565, rb: 0.115 }], kc: 0.004 },
  ];
  return [...mid, ...both(side), ...both(cuts), ...midCuts];
}

// ---- trousers -------------------------------------------------------------------------------------
function pantsPrims(cargo = false) {
  const Hp = { bone: 'Hips', w: 'Hips', part: 0 };
  const Lg = { bone: 'LeftUpLeg', w: 'legL', part: 3 };
  const Sh = { bone: 'LeftLeg', w: 'legL', part: 3 };
  const mid = [
    ...pelvisBody(),
    { t: 'rc', a: [0, 1.046, -0.002], b: [0, 1.012, -0.002], ra: 0.1475, rb: 0.149, side: [1, 0, 0], sz: 0.715, k: 0.008, ...Hp, zone: Z.band }, // waistband
    { t: 'el', c: [0, 0.868, 0.01], r: [0.05, 0.05, 0.07], k: 0.045, ...Hp }, // crotch drape
    { t: 'rc', a: [0.0, 0.99, 0.104], b: [0.0, 0.89, 0.094], ra: 0.006, rb: 0.005, k: 0.012, ...Hp }, // fly placket
  ];
  const side = [
    ...legBody(),
    // drape: the seat hangs from the glutes, the leg falls straight below the knee
    { t: 'rc', a: [0.084, 0.875, -0.068], b: [0.1, 0.56, -0.044], ra: 0.05, rb: 0.042, k: 0.05, ...Lg },
    { t: 'rc', a: [0.1, 0.58, 0.008], b: [0.1, 0.48, 0.003], ra: 0.059, rb: 0.057, k: 0.04, ...Lg },
    { t: 'rc', a: [0.1, 0.49, 0.003], b: [0.1, 0.035, -0.008], ra: 0.056, rb: 0.052, k: 0.04, ...Sh },
    // patch back pocket (follows the seat)
    { t: 'el', c: [0.073, 0.893, -0.06], r: [0.087, 0.101, 0.077], k: 0.003, ...Hp, zone: Z.pocket, clip: [{ t: 'bx', c: [0.075, 0.915, -0.13], h: [0.05, 0.058, 0.08], round: 0.012, rot: [12, -10, 0] }], kc: 0.002 },
    // belt loops
    { t: 'bx', c: [0.06, 1.03, 0.1065], h: [0.0055, 0.019, 0.0028], round: 0.0018, rot: [0, 22, 0], k: 0.002, ...Hp, zone: Z.loop },
    { t: 'bx', c: [0.1495, 1.03, 0.0], h: [0.0028, 0.019, 0.0055], round: 0.0018, k: 0.002, ...Hp, zone: Z.loop },
    { t: 'bx', c: [0.083, 1.03, -0.0975], h: [0.0055, 0.019, 0.0028], round: 0.0018, rot: [0, -38, 0], k: 0.002, ...Hp, zone: Z.loop },
  ];
  if (cargo) {
    // bellows pocket on the outer thigh, its flap, and a knee panel
    side.push(
      { t: 'rc', a: [0.094, 0.93, 0.0], b: [0.1, 0.52, 0.004], ra: 0.101, rb: 0.075, k: 0.004, ...Lg, zone: Z.pocket, clip: [{ t: 'bx', c: [0.16, 0.655, 0.008], h: [0.06, 0.085, 0.062], round: 0.012 }], kc: 0.003 },
      { t: 'rc', a: [0.094, 0.93, 0.0], b: [0.1, 0.52, 0.004], ra: 0.106, rb: 0.08, k: 0.003, ...Lg, zone: Z.flap, clip: [{ t: 'bx', c: [0.16, 0.725, 0.008], h: [0.06, 0.022, 0.066], round: 0.008 }], kc: 0.002 },
    );
  }
  const midCuts = [
    { t: 'pl', c: [0, 1.047, 0], n: [0, 1, 0], k: 0.004, op: 'int', bone: 'Hips' },
    { t: 'pl', c: [0, 0.05, 0.0], n: [0, -1, 0.3], k: 0.004, op: 'int', bone: 'Hips' }, // hem: on the shoe at the front, lower at the heel
  ];
  return [...mid, ...both(side), ...midCuts];
}

// ---- belt -----------------------------------------------------------------------------------------
function beltPrims() {
  const Hp = { bone: 'Hips', w: 'Hips', part: 0 };
  return [
    { t: 'rc', a: [0, 1.06, -0.002], b: [0, 0.98, -0.002], ra: 0.1525, rb: 0.1545, side: [1, 0, 0], sz: 0.72, k: 0.003, ...Hp, shell: 0.0017, clip: [{ t: 'pl', c: [0, 1.0375, 0], n: [0, 1, 0] }, { t: 'pl', c: [0, 1.0035, 0], n: [0, -1, 0] }], kc: 0.0015 },
    { t: 'bx', c: [0, 1.021, 0.1155], h: [0.031, 0.022, 0.0035], round: 0.003, k: 0.002, ...Hp, zone: Z.buckle },
  ];
}

// ---- shoes (left) ------------------------------------------------------------------------------------
function shoePrims(boot = false) {
  const Ft = { bone: 'LeftFoot', w: 'LeftFoot', part: 3 };
  const Tw = { bone: 'LeftFoot', w: 'toeL', part: 3 };
  const sole = boot ? 0.026 : 0.03;
  const p = [
    { t: 'bx', c: [0.1, 0.0105, 0.046], h: [0.0505, 0.0105, 0.1445], round: 0.0095, k: 0.002, ...Tw, zone: Z.outsole }, // outsole
    { t: 'bx', c: [0.1, sole * 0.5 + 0.012, 0.045], h: [0.0498, sole * 0.5 - 0.004, 0.1425], round: 0.011, k: 0.002, ...Tw, zone: boot ? Z.outsole : Z.midsole }, // midsole
    { t: 'el', c: [0.1, 0.064, 0.022], r: [0.0455, 0.05, 0.1], k: 0.012, ...Tw }, // upper
    { t: 'el', c: [0.1, 0.047, 0.127], r: [0.044, 0.032, 0.062], k: 0.014, ...Tw, zone: Z.toecap }, // toe box
    { t: 'el', c: [0.1, 0.069, -0.063], r: [0.0415, 0.054, 0.0385], k: 0.014, ...Ft, zone: Z.heel }, // heel counter
    { t: 'el', c: [0.1, 0.0925, 0.048], r: [0.0255, 0.021, 0.054], rot: [-28, 0, 0], k: 0.012, ...Ft }, // tongue / instep
  ];
  // laces: crossing bars along the instep
  const n = boot ? 7 : 5;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const z = boot ? 0.078 - t * 0.1 : 0.078 - t * 0.058;
    const y = boot ? 0.078 + t * 0.12 : 0.079 + t * 0.03;
    const zz = boot && t > 0.5 ? z : z;
    p.push({ t: 'rc', a: [0.084, y + 0.006, zz - 0.004], b: [0.116, y + 0.006, zz + 0.004], ra: 0.0028, rb: 0.0028, k: 0.002, ...Ft, zone: Z.laces });
    p.push({ t: 'rc', a: [0.116, y + 0.006, zz - 0.004], b: [0.084, y + 0.006, zz + 0.004], ra: 0.0026, rb: 0.0026, k: 0.002, ...Ft, zone: Z.laces });
  }
  if (boot) {
    p.push(
      { t: 'rc', a: [0.1, 0.07, -0.024], b: [0.1, 0.205, -0.02], ra: 0.05, rb: 0.0485, k: 0.016, ...Ft }, // shaft
      { t: 'rc', a: [0.1, 0.13, 0.008], b: [0.1, 0.2, 0.0], ra: 0.03, rb: 0.03, k: 0.02, ...Ft }, // front of the shaft
      { t: 'to', c: [0.1, 0.205, -0.019], R: 0.044, r: 0.0065, k: 0.006, ...Ft, zone: Z.collar }, // padded collar
      { t: 'bx', c: [0.1, 0.0055, -0.072], h: [0.05, 0.0055, 0.04], round: 0.004, k: 0.002, ...Ft, zone: Z.outsole }, // heel block
    );
  } else {
    p.push(
      { t: 'rc', a: [0.1, 0.07, -0.026], b: [0.1, 0.112, -0.03], ra: 0.048, rb: 0.0455, k: 0.016, ...Ft }, // ankle
      { t: 'to', c: [0.1, 0.114, -0.03], R: 0.039, r: 0.0085, rot: [-14, 0, 0], k: 0.008, ...Ft, zone: Z.collar }, // padded collar
    );
  }
  // opening for the leg, arch notch, flat bottom
  p.push(
    { t: 'cy', c: [0.1, boot ? 0.24 : 0.15, boot ? -0.02 : -0.028], r: boot ? 0.039 : 0.034, hh: 0.04, round: 0.004, rot: [boot ? 0 : -14, 0, 0], k: 0.006, op: 'sub', bone: 'LeftFoot' },
    { t: 'bx', c: [0.1, -0.004, 0.012], h: [0.07, 0.006, 0.03], round: 0.004, k: 0.005, op: 'sub', bone: 'LeftFoot' },
    { t: 'pl', c: [0, 0.0, 0], n: [0, -1, 0], k: 0.002, op: 'int', bone: 'LeftFoot' },
  );
  return p;
}

// ---- head wear --------------------------------------------------------------------------------------
const skullOnly = () => headPrims().filter((p) => p.op !== 'sub' && p.bone === 'Head' && p.zone !== Z.ear && p.zone !== Z.lips).map((p) => ({ ...p, k: Math.max(p.k, 0.012), zone: 0 }));
function capPrims() {
  const H = { bone: 'Head', w: 'Head', part: 0 };
  return [
    { t: 'el', c: [0, 1.709, -0.014], r: [0.0815, 0.0985, 0.103], k: 0.01, ...H }, // crown
    { t: 'el', c: [0, 1.73, 0.042], r: [0.0655, 0.054, 0.05], k: 0.03, ...H }, // front panels
    // brim: a slice of a big sphere shell, so it curves down at the sides
    { t: 'el', c: [0, 1.945, 0.065], r: [0.215, 0.215, 0.215], k: 0.004, ...H, zone: Z.brim, shell: 0.0024, clip: [{ t: 'el', c: [0, 1.73, 0.118], r: [0.079, 0.06, 0.07] }, { t: 'pl', c: [0, 1.73, 0.055], n: [0, 0, -1] }], kc: 0.002 },
    { t: 'cy', c: [0, 1.8075, -0.012], r: 0.0075, hh: 0.0028, round: 0.0025, k: 0.002, ...H, zone: Z.button },
    { t: 'bx', c: [0, 1.616, -0.012], h: [0.2, 0.105, 0.1], round: 0.004, rot: [-7, 0, 0], k: 0.003, op: 'sub', bone: 'Head' },
    { t: 'el', c: [0, 1.708, -0.014], r: [0.0745, 0.091, 0.0955], k: 0.002, op: 'sub', bone: 'Head' }, // hollow inside
  ];
}
function beaniePrims() {
  const H = { bone: 'Head', w: 'Head', part: 0 };
  return [
    { t: 'el', c: [0, 1.714, -0.013], r: [0.0835, 0.1015, 0.105], k: 0.01, ...H },
    { t: 'el', c: [0, 1.728, 0.042], r: [0.066, 0.053, 0.05], k: 0.03, ...H },
    { t: 'el', c: [0, 1.705, -0.011], r: [0.0895, 0.022, 0.1095], rot: [8, 0, 0], k: 0.01, ...H, zone: Z.band }, // rolled cuff
    { t: 'pl', c: [0, 1.69, 0.0], n: [0, -1, 0.14], k: 0.004, op: 'int', bone: 'Head' },
    { t: 'el', c: [0, 1.708, -0.016], r: [0.0745, 0.091, 0.0955], k: 0.002, op: 'sub', bone: 'Head' },
  ];
}
function hairPrims() {
  const H = { bone: 'Head', w: 'Head', part: 0 };
  return [
    { t: 'el', c: [0, 1.7125, -0.018], r: [0.0795, 0.0965, 0.1005], k: 0.012, ...H },
    { t: 'el', c: [0, 1.745, 0.026], r: [0.06, 0.044, 0.05], k: 0.03, ...H }, // front volume
    { t: 'el', c: [0, 1.664, -0.071], r: [0.058, 0.048, 0.04], k: 0.03, ...H }, // nape
    // hairline: keep what is above/behind a slanted plane through the forehead, clear the ears
    { t: 'pl', c: [0, 1.744, 0.07], n: [0, -0.62, 0.78], k: 0.008, op: 'int', bone: 'Head' },
    { t: 'pl', c: [0, 1.63, -0.06], n: [0, -1, 0.35], k: 0.006, op: 'int', bone: 'Head' },
    ...both([
      { t: 'el', c: [0.083, 1.665, 0.0], r: [0.024, 0.042, 0.032], k: 0.01, op: 'sub', bone: 'Head' },
      { t: 'el', c: [0.072, 1.69, 0.05], r: [0.03, 0.03, 0.03], k: 0.012, op: 'sub', bone: 'Head' }, // temples recede
    ]),
  ];
}
function beardPrims() {
  const H = { bone: 'Head', w: 'Head', part: 0 };
  const lower = headPrims().filter((p) => p.op !== 'sub' && p.bone === 'Head' && p.zone !== Z.ear && p.zone !== Z.lips && p.zone !== Z.nose && p.zone !== Z.lid);
  return [
    ...lower.map((p) => ({ ...p, zone: 0 })),
    { t: 'el', c: [0, 1.58, 0.06], r: [0.03, 0.022, 0.03], k: 0.02, ...H }, // a little volume on the chin
    // keep the jaw / chin / moustache band, clear the lips and everything above the cheeks
    { t: 'pl', c: [0, 1.648, 0.0], n: [0, 1, -0.25], k: 0.008, op: 'int', bone: 'Head' },
    { t: 'pl', c: [0, 1.555, 0.03], n: [0, -1, -0.6], k: 0.01, op: 'int', bone: 'Head' },
    { t: 'pl', c: [0, 1.6, -0.025], n: [0, 0, -1], k: 0.01, op: 'int', bone: 'Head' },
    { t: 'el', c: [0, 1.619, 0.094], r: [0.0215, 0.0082, 0.014], k: 0.003, op: 'sub', bone: 'Head' }, // lips
  ];
}
// cloth stretched over the lower face: the head inflated, limited to a band
function bandanaPrims() {
  const H = { bone: 'Head', w: 'Head', part: 0 };
  return [
    ...skullOnly(),
    { t: 'rc', a: [0, 1.655, 0.11], b: [0, 1.59, 0.072], ra: 0.014, rb: 0.022, k: 0.03, ...H }, // tent from nose to chin
    { t: 'rc', a: [0, 1.52, 0.0], b: [0, 1.6, 0.0], ra: 0.062, rb: 0.06, k: 0.03, bone: 'Neck', w: 'neck', part: 0 },
    { t: 'el', c: [0, 1.535, 0.06], r: [0.05, 0.04, 0.035], k: 0.04, bone: 'Neck', w: 'neck', part: 0 }, // drape over the throat
    { t: 'el', c: [0, 1.668, -0.112], r: [0.016, 0.012, 0.012], k: 0.012, ...H, zone: Z.band }, // knot
    { t: 'rc', a: [0, 1.664, -0.115], b: [0.012, 1.6, -0.125], ra: 0.009, rb: 0.012, k: 0.01, ...H, zone: Z.band }, // tails
    { t: 'rc', a: [0, 1.664, -0.115], b: [-0.016, 1.61, -0.12], ra: 0.008, rb: 0.011, k: 0.01, ...H, zone: Z.band },
    { t: 'pl', c: [0, 1.674, 0.09], n: [0, 1, 0.42], k: 0.004, op: 'int', bone: 'Head' }, // top edge over the nose, rising to the ears
    { t: 'pl', c: [0, 1.5, 0.05], n: [0, -1, 0.6], k: 0.006, op: 'int', bone: 'Head' }, // bottom drape
    ...both([{ t: 'el', c: [0.085, 1.672, -0.012], r: [0.02, 0.036, 0.024], k: 0.006, op: 'sub', bone: 'Head' }]),
  ];
}
function balaclavaPrims() {
  return [
    ...skullOnly(),
    { t: 'rc', a: [0, 1.655, 0.11], b: [0, 1.59, 0.072], ra: 0.014, rb: 0.022, k: 0.03, bone: 'Head', w: 'Head', part: 0 },
    { t: 'rc', a: [0, 1.47, -0.018], b: [0, 1.61, -0.002], ra: 0.062, rb: 0.057, k: 0.03, bone: 'Neck', w: 'neck', part: 0 },
    ...both([{ t: 'el', c: [0.075, 1.668, -0.012], r: [0.012, 0.03, 0.02], k: 0.02, bone: 'Head', w: 'Head', part: 0 }]), // ears under the knit
    { t: 'bx', c: [0, 1.688, 0.1], h: [0.056, 0.0128, 0.05], round: 0.0115, k: 0.004, op: 'sub', bone: 'Head' }, // eye slot
    { t: 'pl', c: [0, 1.472, 0], n: [0, -1, 0], k: 0.004, op: 'int', bone: 'Neck' },
  ];
}

// ---- carriers ---------------------------------------------------------------------------------------
// plate carrier for the player character: curved plate bags (shells of an ellipsoid round the ribcage),
// a cummerbund that wraps the waist, padded shoulder straps over the trapezius, triple rifle-magazine
// pouches, admin pouch, a radio with its antenna on the left, a zip-on back panel, and a comms headset
// (ear cups, boom mic, neck band) that rides on the head.
function vestPrims() {
  const C = { bone: 'Spine2', w: 'Spine2', part: 0 };
  const S1 = { bone: 'Spine1', w: 'torso', part: 0 };
  const H = { bone: 'Head', w: 'Head', part: 0 };
  const plate = (front) => ({
    t: 'el', c: [0, 1.29, -0.012], r: [0.17, 0.32, 0.128], shell: 0.0165, k: 0.006, ...C, zone: Z.plate,
    clip: [{ t: 'bx', c: [0, front ? 1.288 : 1.298, front ? 0.12 : -0.14], h: [front ? 0.132 : 0.138, front ? 0.152 : 0.162, 0.1], round: 0.035 }], kc: 0.008,
  });
  // surface of the front plate bag at (x, y): z of its outer face
  const fz = (x, y) => -0.012 + 0.128 * Math.sqrt(Math.max(0, 1 - (x / 0.17) ** 2 - ((y - 1.29) / 0.32) ** 2)) + 0.0165;
  const p = [
    plate(true), plate(false),
    // cummerbund round the waist (deforms with the torso like the shirt under it)
    { t: 'el', c: [0, 1.2, -0.004], r: [0.16, 0.1, 0.126], shell: 0.0105, k: 0.006, ...S1, zone: Z.strap,
      clip: [{ t: 'bx', c: [0, 1.198, 0], h: [0.3, 0.058, 0.3], round: 0.01 }], kc: 0.006 },
    // zip-on back panel with a drag handle
    { t: 'bx', c: [0, 1.255, -0.162], h: [0.085, 0.095, 0.0105], round: 0.013, rot: [4, 0, 0], k: 0.006, ...C, zone: Z.pouch },
    { t: 'bx', c: [0, 1.352, -0.166], h: [0.07, 0.003, 0.003], round: 0.002, k: 0.002, ...C, zone: Z.buckle }, // zip
    { t: 'bx', c: [0, 1.428, -0.152], h: [0.042, 0.009, 0.012], round: 0.007, k: 0.004, ...C, zone: Z.strap },
    // admin pouch on the upper chest, with a dark velcro field
    { t: 'bx', c: [0, 1.335, fz(0, 1.335) + 0.012], h: [0.078, 0.036, 0.011], round: 0.008, k: 0.004, ...C, zone: Z.pouch },
    { t: 'bx', c: [0, 1.345, fz(0, 1.345) + 0.0235], h: [0.045, 0.017, 0.0025], round: 0.002, k: 0.002, ...C, zone: Z.buckle },
  ];
  // triple rifle-magazine pouches with flaps, following the curve of the plate bag
  for (const x of [-0.068, 0, 0.068]) {
    const z = fz(x, 1.2) + 0.019, yaw = (-x / 0.17) * 26;
    p.push({ t: 'bx', c: [x, 1.198, z], h: [0.03, 0.058, 0.02], round: 0.009, rot: [-3, yaw, 0], k: 0.004, ...C, zone: Z.pouch });
    p.push({ t: 'bx', c: [x, 1.256, z + 0.002], h: [0.032, 0.012, 0.023], round: 0.006, rot: [-3, yaw, 0], k: 0.003, ...C, zone: Z.strap });
    p.push({ t: 'bx', c: [x, 1.236, z + 0.022], h: [0.009, 0.01, 0.002], round: 0.002, rot: [-3, yaw, 0], k: 0.002, ...C, zone: Z.buckle }); // pull tab
  }
  p.push(...both([
    // padded shoulder strap: a flat band lying over the trapezius from the front bag to the back bag
    { t: 'rc', a: [0.086, 1.43, 0.104], b: [0.088, 1.516, 0.03], ra: 0.0072, rb: 0.0075, side: [1, 0, 0], sx: 3.1, k: 0.008, ...C, zone: Z.strap },
    { t: 'rc', a: [0.088, 1.516, 0.03], b: [0.089, 1.521, -0.045], ra: 0.0075, rb: 0.0075, side: [1, 0, 0], sx: 3.1, k: 0.008, ...C, zone: Z.strap },
    { t: 'rc', a: [0.089, 1.521, -0.045], b: [0.087, 1.44, -0.118], ra: 0.0075, rb: 0.0072, side: [1, 0, 0], sx: 3.1, k: 0.008, ...C, zone: Z.strap },
    // shoulder strap buckle on the front
    { t: 'bx', c: [0.086, 1.452, 0.104], h: [0.022, 0.009, 0.006], round: 0.003, rot: [-35, 0, 0], k: 0.002, ...C, zone: Z.buckle },
  ]));
  // radio pouch on the left side (wearer's left = +X) and its antenna; a small medical pouch on the right
  p.push(
    { t: 'bx', c: [0.17, 1.2, -0.035], h: [0.021, 0.056, 0.03], round: 0.008, k: 0.004, ...S1, w: 'Spine1', zone: Z.pouch },
    { t: 'rc', a: [0.172, 1.255, -0.05], b: [0.19, 1.44, -0.072], ra: 0.0052, rb: 0.0042, k: 0.002, ...S1, w: 'Spine1', zone: Z.buckle },
    { t: 'bx', c: [-0.168, 1.195, -0.04], h: [0.022, 0.046, 0.04], round: 0.01, k: 0.004, ...S1, w: 'Spine1', zone: Z.pouch },
    { t: 'bx', c: [-0.19, 1.205, -0.04], h: [0.003, 0.018, 0.018], round: 0.002, k: 0.002, ...S1, w: 'Spine1', zone: Z.buckle }, // patch
  );
  // comms headset: ear cups, a neck band behind the head, boom mic on the left
  p.push(...both([
    { t: 'cy', c: [0.094, 1.664, -0.012], r: 0.036, hh: 0.016, round: 0.009, rot: [0, 0, 90], k: 0.004, ...H, zone: Z.buckle },
    { t: 'cy', c: [0.112, 1.664, -0.012], r: 0.02, hh: 0.006, round: 0.004, rot: [0, 0, 90], k: 0.003, ...H, zone: Z.strap },
  ]));
  p.push(
    { t: 'to', c: [0, 1.62, -0.018], R: 0.09, r: 0.0055, rot: [-32, 0, 0], k: 0.003, ...H, zone: Z.buckle,
      clip: [{ t: 'bx', c: [0, 1.62, -0.1], h: [0.12, 0.08, 0.075], round: 0.004 }], kc: 0.003 },
    { t: 'rc', a: [0.1, 1.648, 0.012], b: [0.058, 1.618, 0.098], ra: 0.0048, rb: 0.0045, k: 0.002, ...H, zone: Z.buckle },
    { t: 'el', c: [0.052, 1.616, 0.104], r: [0.011, 0.008, 0.009], k: 0.002, ...H, zone: Z.buckle },
  );
  return p;
}
// enemy chest rig: a bib of rifle-magazine pouches with X straps over the back
function rigPrims() {
  const C = { bone: 'Spine2', w: 'Spine2', part: 0 };
  const S1 = { bone: 'Spine1', w: 'Spine1', part: 0 };
  const p = [
    { t: 'bx', c: [0, 1.215, 0.118], h: [0.13, 0.06, 0.016], round: 0.012, rot: [-6, 0, 0], k: 0.008, ...S1, zone: Z.plate }, // bib
  ];
  for (const x of [-0.072, -0.024, 0.024, 0.072]) {
    p.push({ t: 'bx', c: [x, 1.205, 0.142], h: [0.021, 0.062, 0.017], round: 0.007, rot: [-6, 0, 0], k: 0.003, ...S1, zone: Z.pouch });
    p.push({ t: 'bx', c: [x, 1.268, 0.146], h: [0.022, 0.009, 0.019], round: 0.004, rot: [-6, 0, 0], k: 0.002, ...S1, zone: Z.pouch });
  }
  p.push(...both([
    { t: 'bx', c: [0.142, 1.19, 0.03], h: [0.02, 0.022, 0.1], round: 0.006, rot: [0, -8, 0], k: 0.006, ...S1, zone: Z.strap }, // side strap
    { t: 'rc', a: [0.075, 1.27, 0.12], b: [0.09, 1.47, 0.0], ra: 0.011, rb: 0.012, side: [1, 0, 0], sx: 1.9, sz: 0.5, k: 0.008, ...C, zone: Z.strap }, // shoulder strap front
    { t: 'rc', a: [0.09, 1.47, 0.0], b: [-0.08, 1.2, -0.125], ra: 0.012, rb: 0.012, side: [1, 0, 0], sx: 1.8, sz: 0.5, k: 0.008, ...C, zone: Z.strap }, // X strap on the back
  ]));
  return p;
}
// wrist watch (left)
function watchPrims() {
  const F = { bone: 'LeftForeArm', w: 'armL', part: 1 };
  return [
    { t: 'rc', a: [0.67, 1.4495, -0.018], b: [0.715, 1.4495, -0.018], ra: 0.0262, rb: 0.0256, side: [0, 0, 1], sx: 1.2, sz: 0.8, k: 0.002, ...F, zone: Z.strap, shell: 0.0017, clip: [{ t: 'pl', c: [0.7, 0, 0], n: [1, 0, 0] }, { t: 'pl', c: [0.683, 0, 0], n: [-1, 0, 0] }], kc: 0.0012 }, // strap
    { t: 'cy', c: [0.692, 1.4775, -0.018], r: 0.0185, hh: 0.0042, round: 0.002, k: 0.003, ...F, zone: Z.buckle }, // case
  ];
}

// ---- build everything once --------------------------------------------------------------------------
const skel = {
  names: RIG.names, index: RIG.index, bind: RIG.bind, tpos: RIG.tpos, bindPos: RIG.bindPos, tails: RIG.tails,
};
const compile = (defs) => defs.map((d) => compilePrim(d, skel));
const boneMirror = RIG.names.map((n) => RIG.index.get(mirrorName(n)));

function part(defs, opts, sigma) {
  const prims = compile(defs);
  const mesh = polygonize(prims, opts);
  computeWeights(mesh, prims, skel, CHAINS, sigma ?? 0.008);
  return { mesh, prims };
}

function faceRig(mesh, amount = 1) {
  const I = (n) => RIG.index.get(n);
  maskWeights(mesh, I('Jaw'), (x, y, z) => faceMasks.jaw(x, y, z) * amount);
  if (amount >= 1) {
    maskWeights(mesh, I('LeftLid'), faceMasks.lid(1));
    maskWeights(mesh, I('RightLid'), faceMasks.lid(-1));
    maskWeights(mesh, I('LeftBrow'), faceMasks.brow(1));
    maskWeights(mesh, I('RightBrow'), faceMasks.brow(-1));
  }
}

// yield to the event loop without the background-tab timer clamp
const yieldNow = () => new Promise((r) => {
  if (typeof MessageChannel === 'undefined') return setTimeout(r, 0);
  const ch = new MessageChannel();
  ch.port1.onmessage = () => { ch.port1.close(); r(); };
  ch.port2.postMessage(0);
});

// cloth fold displacement fields (metres added to the distance field near the surface)
// ridged noise: sharp creases and soft troughs, like cloth folds (0..1)
const ridge = (x, y, z) => { const n = 1 - Math.abs(noise3(x, y, z) * 2 - 1); return n * n; };
const folds = {
  shirt(x, y, z) {
    const waist = sstep(1.26, 1.03, y);
    const ax = Math.abs(x);
    const sl = sstep(0.2, 0.24, ax);
    // keep hems, cuffs and the collar clean: no folds right next to them
    const neck = Math.hypot(x, (z + 0.006) * 1.2);
    const keep = sstep(0.972, 1.0, y) * (1 - sstep(1.41, 1.45, y) * (1 - sstep(0.085, 0.11, neck)))
      * (1 - gauss(ax, 0.348, 0.011)) * (1 - sstep(0.665, 0.685, ax));
    // a few soft horizontal folds where the shirt bunches above the waist (sparse, wandering)
    const wv = noise3(x * 9, y * 6, z * 9) * 0.08;
    const r1 = ridge(x * 4, (y + wv) * 17, z * 4);
    const horiz = (r1 * r1 - 0.25) * 0.007 * (0.15 + waist * 0.85) * (0.4 + noise3(x * 5 + 7, y * 3, z * 5));
    const pit = (ridge((ax - y * 0.8) * 14, (ax + y) * 3, z * 6) - 0.35) * 0.006 * gauss(y, 1.32, 0.07) * sstep(0.07, 0.14, ax) * (1 - sl);
    const fine = (noise3(x * 40, y * 40, z * 40) - 0.5) * 0.0014;
    // sleeves: rings of compression along the arm, stronger at the elbow
    const ring = (ridge(ax * 30 + noise3(y * 20, z * 20, ax * 5) * 0.8, y * 6, z * 6) - 0.35) * 0.007 * sl * (0.3 + gauss(ax, 0.47, 0.05) * 1.3 + gauss(ax, 0.62, 0.04) * 0.7);
    return (horiz * (1 - sl) + pit + ring) * keep + fine;
  },
  pants(x, y, z) {
    const ax = Math.abs(x);
    const knee = gauss(y, 0.5, 0.075);
    const groin = gauss(y, 0.84, 0.06) * (1 - sstep(0.04, 0.12, ax));
    const stack = sstep(0.24, 0.08, y);
    const wv = noise3(x * 8, y * 5, z * 8) * 0.05;
    // horizontal creases at the knee and the hem stack, radiating creases at the groin, long vertical drape folds
    const horiz = (ridge(x * 7, (y + wv) * 30, z * 7) - 0.35) * 0.01 * Math.min(1.2, knee * 1.1 + stack * 1.3 + 0.12);
    const rad = (ridge((ax + y) * 20, (ax - y) * 4, z * 8) - 0.35) * 0.008 * groin;
    const vert = (ridge(x * 22 + wv * 8, y * 1.6, z * 22) - 0.35) * 0.006 * sstep(0.9, 0.55, y);
    const fine = (noise3(x * 40, y * 40, z * 40) - 0.5) * 0.0015;
    return horiz + rad + vert + fine;
  },
};

let ASSETS = null;

// name, primitives, grid size (m), options, weight sigma, post-process, mirrored copy name, LOD factor
function specList() {
  const armFrame = RIG.bind.get('LeftArm');
  const clothFold = (amp, fx, fy, fz) => (x, y, z) => (fbm3(x * fx, y * fy, z * fz, 3) - 0.5) * amp;
  return [
    ['head', headPrims, 0.0024, {}, 0.006, (m) => faceRig(m), null, 2.0],
    ['armL', armPrims, 0.0026, { frame: armFrame }, 0.005, null, 'armR', 2.0],
    ['tee', () => shirtPrims(false), 0.0055, { offset: 0.006, disp: folds.shirt }, 0.008, null, null, 1.8],
    ['longsleeve', () => shirtPrims(true), 0.0055, { offset: 0.006, disp: folds.shirt }, 0.008, null, null, 1.8],
    ['pants', () => pantsPrims(false), 0.0058, { offset: 0.008, disp: folds.pants }, 0.008, null, null, 1.8],
    ['cargo', () => pantsPrims(true), 0.0058, { offset: 0.009, disp: folds.pants }, 0.008, null, null, 1.8],
    ['belt', beltPrims, 0.0032, {}, 0.01, null, null, 1.8],
    ['shoeL', () => shoePrims(false), 0.0034, {}, 0.006, null, 'shoeR', 1.9],
    ['bootL', () => shoePrims(true), 0.0036, {}, 0.006, null, 'bootR', 1.9],
    ['cap', capPrims, 0.0032, { disp: (x, y, z) => (fbm3(x * 60, y * 60, z * 60, 2) - 0.5) * 0.0008 }, 0.008, null, null, 1.8],
    ['beanie', beaniePrims, 0.0036, { disp: (x, y, z) => Math.sin(Math.atan2(x, z + 0.012) * 46) * 0.0011 + (noise3(x * 60, y * 60, z * 60) - 0.5) * 0.001 }, 0.008, null, null, 1.8],
    ['hair', hairPrims, 0.003, { disp: (x, y, z) => (fbm3(x * 90, y * 40, z * 90, 3) - 0.5) * 0.0045 }, 0.008, null, null, 1.8],
    ['beard', beardPrims, 0.0026, { offset: 0.0028, disp: (x, y, z) => (fbm3(x * 160, y * 160, z * 160, 2) - 0.5) * 0.0016 }, 0.006, (m) => faceRig(m, 1), null, 1.8],
    ['bandana', bandanaPrims, 0.0032, { offset: 0.0045, disp: clothFold(0.0035, 40, 55, 40) }, 0.006, (m) => faceRig(m, 0.75), null, 1.7],
    ['balaclava', balaclavaPrims, 0.0034, { offset: 0.004, disp: clothFold(0.0016, 50, 50, 50) }, 0.006, (m) => faceRig(m, 0.75), null, 1.7],
    ['vest', vestPrims, 0.0048, { offset: 0.002, disp: clothFold(0.0012, 60, 60, 60) }, 0.008, null, null, 1.6],
    ['rig', rigPrims, 0.0045, { offset: 0.002, disp: clothFold(0.001, 60, 60, 60) }, 0.008, null, null, 1.6],
    ['watchL', watchPrims, 0.0018, {}, 0.004, null, null, 1.8],
  ];
}
// rough relative cost of each job (ms on an M1), used to balance the build workers
const COST = { head: 1350, armL: 550, tee: 680, longsleeve: 800, pants: 880, cargo: 970, belt: 110, shoeL: 140, bootL: 140, cap: 145, beanie: 160, hair: 145, beard: 280, bandana: 430, balaclava: 380, vest: 240, rig: 180, watchL: 60, hit: 330 };

/**
 * Builds one job ('hit' or a part name) and returns plain meshes (typed arrays only), so it can run
 * in a worker: { name, G: {name: mesh}, G1: {name: mesh}, stats, times }.
 */
export function buildPart(name, quality = 1) {
  const ts = performance.now();
  const stats = {}, times = {};
  if (name === 'hit') {
    // low resolution union of everything, used for bullet hit tests on the CPU
    const unionDefs = [
      ...headPrims().filter((p) => p.op !== 'sub' && p.zone !== Z.ear),
      ...armPrims(), ...armPrims().map(mirrorPrim),
      ...shirtPrims(false).filter((p) => !p.op && p.zone !== Z.rib && p.zone !== Z.band),
      ...pantsPrims(false).filter((p) => !p.op && !p.clip && p.zone !== Z.loop),
      ...shoePrims().filter((p) => !p.op), ...shoePrims().filter((p) => !p.op).map(mirrorPrim),
    ].filter((p) => !/Thumb|Index|Ring|Pinky|Middle/.test(p.bone) && p.zone !== Z.laces && p.zone !== Z.nail && p.zone !== Z.knuckle);
    const hit = part(unionDefs, { h: 0.0125, offset: 0.004, surface: false }, 0.012);
    stats.hit = hit.mesh.positions.length / 3;
    times.hit = Math.round(performance.now() - ts);
    return { name, hit: hit.mesh, G: {}, G1: {}, stats, times };
  }
  const spec = specList().find((s) => s[0] === name);
  const [, defsFn, h, opts, sigma, post, mirror, lodF] = spec;
  const q = 1 / quality;
  const G = {}, G1 = {};
  const prims = compile(defsFn());
  for (const [out, hh] of [[G, h * q], [G1, h * q * lodF]]) {
    const mesh = polygonize(prims, { ...opts, h: hh });
    if (out === G) times[name + '_poly'] = Object.fromEntries(Object.entries(polygonize.last).map(([k, v]) => [k, Math.round(v)]));
    computeWeights(mesh, prims, skel, CHAINS, sigma);
    if (post) post(mesh);
    out[name] = mesh;
    if (mirror) out[mirror] = mirrorMesh(mesh, boneMirror);
    if (out === G) stats[name] = mesh.positions.length / 3;
    else stats[name + '_lod'] = mesh.positions.length / 3;
  }
  times[name] = Math.round(performance.now() - ts);
  return { name, G, G1, stats, times };
}

const JOBS = () => [...specList().map((s) => s[0]), 'hit'];

function collect(results, t0, workers) {
  const G = {}, G1 = {}, stats = {}, times = {};
  let hit = null;
  for (const r of results) {
    for (const [k, m] of Object.entries(r.G)) G[k] = toGeometry(m);
    for (const [k, m] of Object.entries(r.G1)) G1[k] = toGeometry(m);
    Object.assign(stats, r.stats);
    Object.assign(times, r.times);
    if (r.hit) hit = r.hit;
  }
  return { G, G1, hit, stats, times, buildMs: performance.now() - t0, workers };
}

async function buildInThread(quality, onStep, t0) {
  const results = [];
  for (const name of JOBS()) {
    if (onStep) onStep(name === 'hit' ? 'collision' : name);
    await yieldNow();
    results.push(buildPart(name, quality));
  }
  return { results, nw: 0 };
}

function buildInWorkers(quality, onStep, t0) {
  const hc = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
  const nw = Math.max(2, Math.min(4, hc - 2));
  // longest jobs first onto the least loaded worker
  const jobs = JOBS().sort((a, b) => (COST[b] || 300) - (COST[a] || 300));
  const lists = Array.from({ length: nw }, () => ({ load: 0, names: [] }));
  for (const j of jobs) {
    const l = lists.reduce((a, b) => (b.load < a.load ? b : a));
    l.names.push(j);
    l.load += COST[j] || 300;
  }
  return new Promise((resolve, reject) => {
    const results = [];
    const total = jobs.length;
    const ws = [];
    const fail = (err) => { for (const w of ws) w.terminate(); reject(err); };
    for (const l of lists) {
      const w = new Worker(new URL('./humanworker.js', import.meta.url), { type: 'module' });
      ws.push(w);
      w.onerror = (e) => { e.preventDefault?.(); fail(new Error('human build worker: ' + (e.message || 'failed'))); };
      w.onmessage = (e) => {
        const d = e.data;
        if (d.error) return fail(new Error(d.error));
        results.push(d.result);
        if (onStep) onStep(`${results.length}/${total} parts`);
        if (results.length === total) {
          for (const x of ws) x.terminate();
          resolve({ results, nw });
        }
      };
      w.postMessage({ names: l.names, quality });
    }
  });
}

// ---- cache -------------------------------------------------------------------------------------
// Growing the meshes takes half a minute and gives the same result every time until this code
// changes, so the raw meshes are kept in the browser's own storage, keyed by the code that made them.
const CACHE_DB = 'killhouse-cache', CACHE_STORE = 'human';
function cacheOpen() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('no storage'));
    const r = indexedDB.open(CACHE_DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(CACHE_STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function cacheKey(quality) {
  // the code as served: every module the result depends on (missing ones just add nothing)
  let h1 = 0x811c9dc5, h2 = 0x1b873593, n = 0;
  for (const f of ['humanparts.js', 'sdf.js', 'humanrig.js']) {
    try {
      const r = await fetch(new URL('./' + f, import.meta.url), { cache: 'no-cache' });
      if (!r.ok) continue;
      const t = await r.text();
      // (in a dev server the same file is served with a changing time stamp on its imports)
      const text = t.replace(/[?&](t|v)=[\w.-]+/g, '');
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193);
        h2 = Math.imul(h2 ^ c, 0x5bd1e995) ^ (h2 >>> 13);
      }
      n += text.length;
    } catch (err) { /* not served separately (a production bundle): the bundle's own name is in the key */ }
  }
  const self = String(import.meta.url).replace(/[?&](t|v)=[\w.-]+/g, '');
  return `v2|q${quality}|${self}|${n}|${(h1 >>> 0).toString(16)}${(h2 >>> 0).toString(16)}`;
}
async function cacheGet(key) {
  const db = await cacheOpen();
  try {
    return await new Promise((resolve, reject) => {
      const rq = db.transaction(CACHE_STORE, 'readonly').objectStore(CACHE_STORE).get('assets');
      rq.onsuccess = () => resolve(rq.result && rq.result.key === key ? rq.result.results : null);
      rq.onerror = () => reject(rq.error);
    });
  } finally { db.close(); }
}
async function cachePut(key, results) {
  const db = await cacheOpen();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CACHE_STORE, 'readwrite');
      tx.objectStore(CACHE_STORE).put({ key, results, at: Date.now() }, 'assets'); // one entry: the old one goes
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

let BUILDING = null;
/**
 * Generates all shared character geometry at two levels of detail.
 * G[name] = full detail, G1[name] = distance / shadow version. onStep(label) is called as parts
 * finish so a loading screen can update. In a browser the parts are built in parallel module workers
 * (falls back to the main thread if workers are unavailable).
 */
export async function buildHumanAssets({ quality = 1, onStep = null, workers = true, cache = true } = {}) {
  if (ASSETS) return ASSETS;
  if (BUILDING) return BUILDING;
  const t0 = performance.now();
  BUILDING = (async () => {
    const browser = typeof window !== 'undefined';
    const useCache = cache && browser && !/[?&]nocache\b/.test(location.search);
    let key = null;
    if (useCache) {
      try {
        key = await cacheKey(quality);
        const kept = await cacheGet(key);
        if (kept && kept.length) {
          if (onStep) onStep('characters from cache');
          ASSETS = collect(kept, t0, 0);
          ASSETS.cached = true;
          return ASSETS;
        }
      } catch (err) { key = null; }
    }
    let r = null;
    if (workers && typeof Worker !== 'undefined' && browser) {
      try { r = await buildInWorkers(quality, onStep, t0); } catch (err) { console.warn('[human] worker build failed, building on the main thread', err); }
    }
    if (!r) r = await buildInThread(quality, onStep, t0);
    const a = collect(r.results, t0, r.nw);
    if (key) cachePut(key, r.results).catch((err) => console.warn('[human] could not keep the meshes for next time', err));
    ASSETS = a;
    return a;
  })();
  return BUILDING;
}
