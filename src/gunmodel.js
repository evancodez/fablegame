// Procedural firearms: 5.56 carbine, 9 mm service pistol, 12 gauge pump shotgun.
// Gun space (all three): -Z = muzzle direction, +Y up, +X right. Units: metres.
// The bore axis is the local Z axis (x = 0, y = 0).
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeGunSurface } from './textures.js';

const PI = Math.PI;

// Level of detail while building: 0 = full (first-person viewmodel), 1 = reduced tessellation and no
// micro detail (baked world models). Only buildWorldModel() changes it.
let LOD = 0;
const sg = (n) => (LOD ? Math.max(6, Math.round(n * 0.5)) : n);

// ---- geometry helpers (all return non-indexed-compatible BufferGeometry in gun space) --------
function clean(g) {
  // mergeGeometries needs identical attribute sets
  const out = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(out.attributes)) if (!['position', 'normal', 'uv'].includes(k)) out.deleteAttribute(k);
  return out;
}
function rbox(w, h, d, x, y, z, r = 0.0015, rot = null) {
  const g = new RoundedBoxGeometry(w, h, d, LOD ? 1 : 2, Math.min(r, w / 2.01, h / 2.01, d / 2.01));
  if (rot) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rot[0], rot[1], rot[2])));
  g.translate(x, y, z);
  return clean(g);
}
function box(w, h, d, x, y, z, rot = null) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rot) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rot[0], rot[1], rot[2])));
  g.translate(x, y, z);
  return clean(g);
}
// cylinder along Z from z0 to z1
function cylZ(r, z0, z1, x = 0, y = 0, seg = 28, r2 = r) {
  const g = new THREE.CylinderGeometry(r2, r, Math.abs(z1 - z0), sg(seg), 1);
  g.rotateX(PI / 2); // +Y -> +Z : top radius (r2) ends up at +Z
  g.translate(x, y, (z0 + z1) / 2);
  return clean(g);
}
// cylinder along X centred at (x,y,z)
function cylX(r, len, x, y, z, seg = 20) {
  const g = new THREE.CylinderGeometry(r, r, len, sg(seg), 1);
  g.rotateZ(PI / 2);
  g.translate(x, y, z);
  return clean(g);
}
function cylY(r, len, x, y, z, seg = 20) {
  const g = new THREE.CylinderGeometry(r, r, len, sg(seg), 1);
  g.translate(x, y, z);
  return clean(g);
}
// hollow tube along Z
function tubeZ(rIn, rOut, z0, z1, x = 0, y = 0, seg = 40) {
  const len = z1 - z0;
  const pts = [new THREE.Vector2(rIn, 0), new THREE.Vector2(rOut, 0), new THREE.Vector2(rOut, len), new THREE.Vector2(rIn, len), new THREE.Vector2(rIn, 0)];
  const g = new THREE.LatheGeometry(pts, sg(seg));
  g.rotateX(PI / 2);
  g.translate(x, y, z0);
  g.computeVertexNormals();
  return clean(g);
}
// side profile [[z,y],...] extruded across X (width), centred on x
function profile(pts, width, bevel = 0.0012, x = 0, holes = null, bevelSegs = 2) {
  const shape = new THREE.Shape(pts.map((p) => new THREE.Vector2(p[0], p[1])));
  if (holes) for (const h of holes) shape.holes.push(new THREE.Path(h.map((p) => new THREE.Vector2(p[0], p[1]))));
  const b = Math.min(bevel, width / 2.2);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: width - b * 2,
    bevelEnabled: b > 0,
    bevelThickness: b,
    bevelSize: b,
    bevelOffset: -b,
    bevelSegments: LOD ? 1 : bevelSegs,
    curveSegments: 10,
  });
  g.translate(0, 0, -(width - b * 2) / 2);
  g.rotateY(-PI / 2); // shape x -> gun z, extrusion -> gun x
  g.translate(x, 0, 0);
  return clean(g);
}

// cross-section [[x,y],...] extruded along Z from z0 to z1 (bevelled ends lie inside that range).
// holes: arrays of [x,y] points, or { x, y, r } circles
function extrudeXY(pts, z0, z1, bevel = 0, holes = null) {
  const shape = new THREE.Shape(pts.map((p) => new THREE.Vector2(p[0], p[1])));
  if (holes) {
    for (const h of holes) {
      const path = new THREE.Path();
      if (Array.isArray(h)) path.setFromPoints(h.map((p) => new THREE.Vector2(p[0], p[1])));
      else path.absarc(h.x, h.y, h.r, 0, PI * 2, true);
      shape.holes.push(path);
    }
  }
  const b = Math.min(bevel, (z1 - z0) / 2.2);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: z1 - z0 - b * 2,
    bevelEnabled: b > 0,
    bevelThickness: b,
    bevelSize: b,
    bevelOffset: -b,
    bevelSegments: LOD ? 1 : 2,
    curveSegments: LOD ? 6 : 12,
  });
  g.translate(0, 0, z0 + b);
  return clean(g);
}
// flat disc facing +Z (before rot)
function disc(r, x, y, z, rot = null, seg = 16) {
  const g = new THREE.CircleGeometry(r, sg(seg));
  if (rot) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rot[0], rot[1], rot[2])));
  g.translate(x, y, z);
  return clean(g);
}
// materials added after the original set; created on demand so a caller-supplied table still works
function need(M, key) {
  if (M[key]) return M[key];
  if (key === 'hull') M.hull = new THREE.MeshStandardMaterial({ color: 0x8e1b15, metalness: 0, roughness: 0.46, envMapIntensity: 0.9 });
  else if (key === 'sightDot') M.sightDot = new THREE.MeshStandardMaterial({ color: 0xecece2, metalness: 0, roughness: 0.55, emissive: 0x3c3c36 });
  return M[key];
}

function mesh(geos, mat, name) {
  const g = mergeGeometries(geos, false);
  g.computeBoundingSphere();
  const m = new THREE.Mesh(g, mat);
  m.name = name;
  return m;
}

function labelTexture(lines, w = 256, h = 128) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  g.clearRect(0, 0, w, h);
  g.fillStyle = 'rgba(215,215,205,0.9)';
  for (const l of lines) {
    g.font = `${l.bold ? '700' : '500'} ${l.size}px ui-sans-serif, Helvetica, Arial`;
    g.textAlign = l.align || 'left';
    g.fillText(l.text, l.x, l.y);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function buildMaterials() {
  const metalSurf = makeGunSurface(256, 31, 1);
  const polySurf = makeGunSurface(256, 77, 2.2);
  for (const s of [metalSurf, polySurf]) for (const t of [s.roughnessMap, s.normalMap]) t.repeat.set(5, 5);
  const M = {};
  // hard-anodised aluminium (receivers, handguard)
  M.alu = new THREE.MeshStandardMaterial({
    color: 0x1f2022, metalness: 0.82, roughness: 0.62, roughnessMap: metalSurf.roughnessMap,
    normalMap: metalSurf.normalMap, normalScale: new THREE.Vector2(0.25, 0.25), envMapIntensity: 1.1,
  });
  // phosphated steel (barrel, muzzle device, small parts)
  M.steel = new THREE.MeshStandardMaterial({
    color: 0x16171a, metalness: 0.9, roughness: 0.5, roughnessMap: metalSurf.roughnessMap,
    normalMap: metalSurf.normalMap, normalScale: new THREE.Vector2(0.35, 0.35), envMapIntensity: 1.1,
  });
  // polished bolt carrier
  M.bolt = new THREE.MeshStandardMaterial({ color: 0x9a9da3, metalness: 1, roughness: 0.3, roughnessMap: metalSurf.roughnessMap, envMapIntensity: 1.2 });
  // glass-filled polymer (stock, grip, magazine)
  M.poly = new THREE.MeshStandardMaterial({
    color: 0x151515, metalness: 0.0, roughness: 0.82, roughnessMap: polySurf.roughnessMap,
    normalMap: polySurf.normalMap, normalScale: new THREE.Vector2(0.55, 0.55), envMapIntensity: 0.8,
  });
  M.mag = M.poly.clone();
  M.mag.color.set(0x1b1a18);
  M.rubber = new THREE.MeshStandardMaterial({ color: 0x0b0b0b, metalness: 0, roughness: 0.95 });
  M.dark = new THREE.MeshStandardMaterial({ color: 0x020202, metalness: 0.2, roughness: 0.9 });
  M.brass = new THREE.MeshStandardMaterial({ color: 0xc09a4a, metalness: 1, roughness: 0.3, envMapIntensity: 1.3 });
  M.copper = new THREE.MeshStandardMaterial({ color: 0xb5652f, metalness: 1, roughness: 0.32 });
  M.glass = new THREE.MeshPhysicalMaterial({
    color: 0x1a2a26, metalness: 0, roughness: 0.03, transparent: true, opacity: 0.16, envMapIntensity: 1.6,
    specularIntensity: 1, depthWrite: false, side: THREE.DoubleSide,
  });
  M.marking = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: true, opacity: 0.55 });
  need(M, 'hull'); // red plastic shotgun hull
  need(M, 'sightDot'); // white sight inserts
  return M;
}

// A single 5.56 cartridge / spent case (lathe), axis along Z, base at z=0 pointing to -Z... returns geometry along +Y
export function casingGeometry(withBullet = false) {
  const p = [];
  const v = (r, y) => p.push(new THREE.Vector2(r, y));
  v(0.0, 0);
  v(0.0044, 0);
  v(0.0048, 0.0006);
  v(0.0048, 0.0014);
  v(0.0041, 0.002); // extractor groove
  v(0.0041, 0.0028);
  v(0.0048, 0.0034);
  v(0.00475, 0.036);
  v(0.0032, 0.0396); // shoulder
  v(0.0032, 0.0447); // neck / mouth
  if (withBullet) {
    v(0.00285, 0.0447);
    v(0.00285, 0.049);
    v(0.0022, 0.0535);
    v(0.0011, 0.0565);
    v(0.0, 0.0573);
  } else {
    v(0.0027, 0.0447);
    v(0.0027, 0.03);
    v(0.0, 0.03);
  }
  const g = new THREE.LatheGeometry(p, 14);
  g.translate(0, -0.0224, 0);
  g.computeVertexNormals();
  return g;
}

// 30 round magazine: returns a Group with origin at the seated position (top of the magwell on the bore line)
export function buildMagazine(M, rounds = true) {
  const grp = new THREE.Group();
  grp.name = 'magazine';
  // curved body profile, top at y=-0.022 (inside the well) to y=-0.2
  const front = [];
  const back = [];
  const n = 8;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const y = -0.024 - t * 0.178;
    const curve = -0.03 * t * t; // forward sweep
    front.push([-0.0855 + curve, y]);
    back.push([-0.0245 + curve * 0.92, y]);
  }
  const pts = [...front, ...back.reverse()];
  const body = profile(pts, 0.0222, 0.0022);
  const geos = [body];
  // ribs
  for (let i = 0; i < 4; i++) {
    const t = 0.42 + i * 0.13;
    const y = -0.024 - t * 0.178;
    const c = -0.03 * t * t;
    geos.push(rbox(0.0236, 0.0035, 0.05, 0, y, -0.055 + c * 0.96, 0.0012, [0.0 + t * 0.3, 0, 0]));
  }
  // floor plate
  geos.push(rbox(0.026, 0.008, 0.07, 0, -0.2045, -0.055 - 0.0285, 0.003, [0.3, 0, 0]));
  // over-insertion stop / front lug
  geos.push(rbox(0.024, 0.01, 0.006, 0, -0.092, -0.0895 - 0.0045, 0.001));
  const bodyMesh = mesh(geos, M.mag, 'magBody');
  grp.add(bodyMesh);
  // follower + top round visible at the feed lips
  const lips = mesh([box(0.0185, 0.004, 0.054, 0, -0.0235, -0.055)], M.dark, 'magTop');
  grp.add(lips);
  if (rounds) {
    const cg = casingGeometry(true);
    cg.rotateX(-PI / 2); // +Y -> -Z (bullet forward)
    const brass = new THREE.Mesh(cg, M.brass);
    brass.position.set(0.0025, -0.0215, -0.052);
    brass.name = 'topRound';
    grp.add(brass);
    grp.userData.topRound = brass;
  }
  return grp;
}

export function buildGun(M) {
  const gun = new THREE.Group();
  gun.name = 'gun';
  const alu = [];
  const steel = [];
  const poly = [];
  const dark = [];
  const rubber = [];

  // ================= upper receiver (hollow so the ejection port is a real opening) =============
  const UW = 0.0185; // half width
  const top = 0.0315;
  const bot = -0.018;
  const zf = -0.105;
  const zr = 0.095;
  const wall = 0.003;
  const zc = (zf + zr) / 2;
  const L = zr - zf;
  alu.push(rbox(UW * 2, 0.008, L, 0, top - 0.004, zc, 0.0025)); // roof
  alu.push(box(UW * 2 - 0.001, 0.005, L - 0.001, 0, bot + 0.0025, zc)); // floor
  alu.push(box(wall, top - bot - 0.004, L - 0.001, -UW + wall / 2, (top + bot) / 2 - 0.001, zc)); // left wall
  // right wall with ejection port z:[-0.058, 0.012], y:[-0.001, 0.019]
  const pz0 = -0.058, pz1 = 0.012, py0 = -0.001, py1 = 0.019;
  alu.push(box(wall, top - bot - 0.004, pz0 - zf, UW - wall / 2, (top + bot) / 2 - 0.001, (zf + pz0) / 2));
  alu.push(box(wall, top - bot - 0.004, zr - pz1, UW - wall / 2, (top + bot) / 2 - 0.001, (zr + pz1) / 2));
  alu.push(box(wall, py0 - bot, pz1 - pz0, UW - wall / 2, (py0 + bot) / 2, (pz0 + pz1) / 2));
  alu.push(box(wall, top - 0.006 - py1, pz1 - pz0, UW - wall / 2, (py1 + top - 0.006) / 2, (pz0 + pz1) / 2));
  // front & rear bulkheads
  alu.push(box(UW * 2 - 0.001, top - bot - 0.004, 0.006, 0, (top + bot) / 2 - 0.001, zf + 0.003));
  alu.push(box(UW * 2 - 0.001, top - bot - 0.004, 0.006, 0, (top + bot) / 2 - 0.001, zr - 0.003));
  // chamfer strips along the upper shoulders (reads as a forged radius)
  alu.push(box(0.006, 0.006, L - 0.004, -UW + 0.0012, top - 0.0072, zc, [0, 0, PI / 4]));
  alu.push(box(0.006, 0.006, L - 0.004, UW - 0.0012, top - 0.0072, zc, [0, 0, PI / 4]));
  // brass deflector + forward assist housing (right side)
  alu.push(rbox(0.009, 0.017, 0.016, UW + 0.003, 0.009, 0.024, 0.003, [0, -0.5, 0]));
  alu.push(cylZ(0.0068, 0.03, 0.066, UW + 0.0035, 0.004, 16));
  steel.push(cylZ(0.0052, 0.066, 0.074, UW + 0.0035, 0.004, 16));
  // dust cover, flipped open and hanging below the port
  alu.push(box(0.0018, 0.021, pz1 - pz0 - 0.004, UW + 0.0035, py0 - 0.0115, (pz0 + pz1) / 2, [0, 0, -0.32]));
  steel.push(cylZ(0.0016, pz0 - 0.004, pz1 + 0.004, UW + 0.0008, py0 - 0.002, 8));
  // barrel extension / chamber seen through the port
  steel.push(cylZ(0.0125, zf + 0.004, pz0 + 0.004, 0, 0.002, 20));

  // ================= top picatinny rail (receiver + handguard, continuous) ======================
  const railZ0 = -0.438;
  const railZ1 = 0.088;
  alu.push(box(0.0158, 0.0034, railZ1 - railZ0, 0, top + 0.0017, (railZ0 + railZ1) / 2));
  for (let z = railZ0 + 0.004; z < railZ1 - 0.003; z += 0.01) {
    // dovetail tooth: wide top, angled flanks
    alu.push(box(0.0212, 0.0024, 0.0052, 0, top + 0.0046, z));
    alu.push(box(0.0182, 0.0012, 0.0052, 0, top + 0.0031, z));
  }

  // ================= lower receiver ==========================================================
  const lowerPts = [
    [-0.087, -0.0185], [0.095, -0.0185], [0.0955, 0.0205], [0.117, 0.0205], [0.1195, -0.027], [0.088, -0.0475],
    [0.034, -0.0475], [0.03, -0.0525], [-0.0205, -0.0525], [-0.0235, -0.0855], [-0.0895, -0.0795],
  ];
  alu.push(profile(lowerPts, 0.0335, 0.0016));
  // magwell flare + front "fence"
  alu.push(profile([[-0.091, -0.02], [-0.0215, -0.02], [-0.022, -0.087], [-0.0915, -0.0805]], 0.0365, 0.0026));
  alu.push(profile([[-0.0935, -0.066], [-0.0215, -0.0725], [-0.0225, -0.0885], [-0.094, -0.082]], 0.0395, 0.003));
  // buffer tube tower ring
  alu.push(cylZ(0.0198, 0.0955, 0.1185, 0, 0.0, 24));
  // fence around mag release / bolt catch bosses
  alu.push(rbox(0.004, 0.012, 0.03, -0.0185, -0.036, -0.05, 0.0015));
  alu.push(rbox(0.004, 0.014, 0.026, 0.0185, -0.036, -0.038, 0.0015));
  // trigger guard (winter style, slightly bowed)
  alu.push(profile(
    [[-0.0225, -0.0505], [0.0355, -0.0505], [0.0395, -0.0585], [0.0375, -0.0835], [-0.0205, -0.0865], [-0.0245, -0.082]],
    0.0115, 0.001, 0,
    [[[-0.0195, -0.0535], [-0.0185, -0.0825], [0.0345, -0.0802], [0.0362, -0.0595], [0.033, -0.0535]]]
  ));
  // pins (both sides), heads proud of the receiver
  const pin = (z, y, r = 0.0034, len = 0.0355) => steel.push(cylX(r, len, 0, y, z, 14));
  pin(-0.0795, -0.0265); // pivot pin
  pin(0.0865, -0.0235); // takedown pin
  pin(0.0125, -0.0355, 0.0021, 0.0345); // trigger pin
  pin(0.031, -0.028, 0.0021, 0.0345); // hammer pin
  // selector: drum + lever (lever is a separate animated mesh, see below)
  steel.push(cylX(0.0052, 0.037, 0, -0.0305, 0.0625, 16));
  // bolt catch paddle (left)
  steel.push(rbox(0.0035, 0.021, 0.011, -0.0195, -0.0105, -0.004, 0.0012));
  steel.push(rbox(0.005, 0.009, 0.013, -0.0205, -0.0025, -0.004, 0.0015));
  for (let i = 0; i < 3; i++) steel.push(box(0.0058, 0.0009, 0.0125, -0.0207, -0.0002 - i * 0.0022, -0.004));
  // magazine release button (right) + catch bar (left)
  steel.push(cylX(0.0046, 0.006, 0.0205, -0.0345, -0.036, 14));
  steel.push(rbox(0.0022, 0.0065, 0.022, -0.0192, -0.0345, -0.047, 0.001));

  // ================= pistol grip ===============================================================
  poly.push(profile(
    [[0.0375, -0.045], [0.0885, -0.045], [0.097, -0.052], [0.1005, -0.066], [0.1215, -0.146], [0.119, -0.154], [0.071, -0.1585], [0.0655, -0.153], [0.047, -0.079], [0.0385, -0.062]],
    0.0305, 0.0048
  ));
  // grip texture ridges on the backstrap
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    poly.push(rbox(0.024, 0.003, 0.0035, 0, -0.075 - t * 0.066, 0.1045 + t * 0.0165, 0.001, [0.26, 0, 0]));
  }

  // ================= buffer tube, castle nut, stock ==============================================
  alu.push(cylZ(0.0147, 0.1185, 0.3, 0, 0, 24));
  steel.push(cylZ(0.0192, 0.1195, 0.131, 0, 0, 12));
  alu.push(profile([[0.1185, 0.012], [0.124, 0.012], [0.124, -0.03], [0.1185, -0.026]], 0.03, 0.001)); // end plate
  // adjustable stock body
  poly.push(profile(
    [[0.168, 0.0235], [0.33, 0.0255], [0.338, 0.016], [0.34, -0.1], [0.332, -0.1105], [0.316, -0.1105], [0.289, -0.058], [0.232, -0.0335], [0.168, -0.0265]],
    0.041, 0.0052
  ));
  // cheek ridge + adjustment lever
  poly.push(rbox(0.03, 0.005, 0.11, 0, 0.0265, 0.245, 0.002));
  poly.push(rbox(0.016, 0.006, 0.045, 0, -0.0365, 0.215, 0.0025, [0.12, 0, 0]));
  rubber.push(rbox(0.043, 0.128, 0.0075, 0, -0.0425, 0.3425, 0.003));

  // ================= barrel, gas system, muzzle device ===========================================
  steel.push(cylZ(0.0105, -0.3, zf + 0.002, 0, 0, 22)); // under the handguard
  steel.push(cylZ(0.0089, -0.478, -0.3, 0, 0, 22));
  steel.push(cylZ(0.0128, -0.329, -0.297, 0, 0, 18)); // gas block
  steel.push(box(0.016, 0.012, 0.03, 0, 0.012, -0.313));
  steel.push(cylZ(0.0026, -0.3, zf + 0.002, 0, 0.0178, 10)); // gas tube
  // barrel nut
  steel.push(cylZ(0.0165, zf - 0.016, zf, 0, 0, 16));
  // muzzle brake: stepped body with ports
  steel.push(cylZ(0.0104, -0.4795, -0.474, 0, 0, 20)); // crush washer / shoulder
  steel.push(cylZ(0.0118, -0.531, -0.4795, 0, 0, 20));
  for (let i = 0; i < 3; i++) {
    const z = -0.492 - i * 0.012;
    dark.push(box(0.0244, 0.0085, 0.0058, 0, 0.0005, z)); // side ports (cut through)
    dark.push(box(0.0058, 0.006, 0.0058, 0, 0.0095, z)); // top ports
  }
  dark.push(cylZ(0.0034, -0.5318, -0.5, 0, 0, 14)); // bore
  steel.push(tubeZ(0.0034, 0.0118, -0.5318, -0.5308, 0, 0, 20));

  // ================= free-float handguard with see-through M-LOK slots ===========================
  const hz0 = -0.439;
  const hz1 = zf - 0.001;
  const ap = 0.0212; // apothem
  const fw = 2 * ap * Math.tan(PI / 8) + 0.0012; // flat width
  const th = 0.0024;
  const slotLen = 0.032;
  const pitch = 0.041;
  const firstSlot = hz1 - 0.03;
  for (let i = 0; i < 8; i++) {
    const a = (i * PI) / 4;
    const cx = Math.cos(a) * ap;
    const cy = Math.sin(a) * ap;
    const rot = [0, 0, a - PI / 2];
    const slotted = i !== 2; // top flat carries the rail
    if (!slotted) {
      alu.push(box(fw, th, hz1 - hz0, cx, cy, (hz0 + hz1) / 2, rot));
      continue;
    }
    const slotW = i % 2 === 0 ? 0.0074 : 0.0062;
    // solid bridges between slots
    let z = hz1;
    let sStart = firstSlot;
    while (z > hz0) {
      const bridgeEnd = Math.max(hz0, sStart);
      if (z - bridgeEnd > 0.0005) alu.push(box(fw, th, z - bridgeEnd, cx, cy, (z + bridgeEnd) / 2, rot));
      const sEnd = sStart - slotLen;
      if (sEnd <= hz0 + 0.008) {
        // not enough room for another slot: close the tube
        if (bridgeEnd > hz0) alu.push(box(fw, th, bridgeEnd - hz0, cx, cy, (bridgeEnd + hz0) / 2, rot));
        break;
      }
      // two edge rails beside the slot
      const railW = (fw - slotW) / 2;
      const off = (slotW + railW) / 2;
      const ox = Math.cos(a + PI / 2) * off;
      const oy = Math.sin(a + PI / 2) * off;
      alu.push(box(railW, th, slotLen, cx + ox, cy + oy, (sStart + sEnd) / 2, rot));
      alu.push(box(railW, th, slotLen, cx - ox, cy - oy, (sStart + sEnd) / 2, rot));
      z = sEnd;
      sStart = sEnd - (pitch - slotLen);
    }
  }
  // handguard end caps / anti-rotation tabs
  alu.push(tubeZ(0.0175, 0.0228, hz0 - 0.002, hz0 + 0.004, 0, 0, 8));
  alu.push(rbox(0.03, 0.012, 0.022, 0, -0.0215, hz1 - 0.012, 0.002));
  steel.push(cylX(0.0026, 0.032, 0, -0.0235, hz1 - 0.008, 10));
  steel.push(cylX(0.0026, 0.032, 0, -0.0235, hz1 - 0.017, 10));

  // ================= folded back-up sights =======================================================
  const bus = (z, s) => {
    steel.push(rbox(0.0216, 0.0055, 0.03, 0, top + 0.0085, z, 0.0012));
    steel.push(rbox(0.014, 0.0045, 0.036, 0, top + 0.0128, z + s * 0.004, 0.0015));
    steel.push(cylX(0.0028, 0.026, 0, top + 0.01, z - s * 0.012, 10));
  };
  bus(-0.418, -1);
  bus(0.071, 1);

  // ================= red dot optic on a riser mount ==============================================
  const oz = 0.012; // optic centre z
  const oy = 0.0705; // optic axis height above bore
  const optic = [];
  optic.push(rbox(0.026, 0.0095, 0.046, 0, top + 0.0104, oz, 0.002)); // rail clamp base
  optic.push(rbox(0.006, 0.012, 0.03, -0.0145, top + 0.0085, oz, 0.0015)); // clamp bar (left)
  optic.push(rbox(0.018, 0.016, 0.028, 0, top + 0.022, oz, 0.003)); // riser neck
  optic.push(tubeZ(0.0136, 0.0168, oz - 0.031, oz + 0.031, 0, oy, 36)); // body tube
  optic.push(tubeZ(0.0142, 0.0182, oz - 0.034, oz - 0.027, 0, oy, 36)); // objective bell
  optic.push(tubeZ(0.0142, 0.0178, oz + 0.027, oz + 0.033, 0, oy, 36)); // ocular ring
  optic.push(rbox(0.024, 0.01, 0.034, 0, oy - 0.0165, oz, 0.003)); // saddle under the tube
  optic.push(cylX(0.0085, 0.012, 0.0215, oy - 0.004, oz - 0.002, 18)); // battery / brightness turret (right)
  optic.push(cylX(0.0098, 0.003, 0.0285, oy - 0.004, oz - 0.002, 18));
  optic.push(cylY(0.0065, 0.008, 0, oy + 0.0195, oz + 0.004, 16)); // elevation cap
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * PI * 2;
    optic.push(box(0.0012, 0.0032, 0.0018, 0.0285, oy - 0.004 + Math.sin(a) * 0.0098, oz - 0.002 + Math.cos(a) * 0.0098, [a, 0, 0]));
  }
  steel.push(cylX(0.004, 0.008, -0.0185, top + 0.0085, oz - 0.009, 6)); // clamp nuts
  steel.push(cylX(0.004, 0.008, -0.0185, top + 0.0085, oz + 0.009, 6));

  // ================= assemble static meshes ======================================================
  const mAlu = mesh(alu, M.alu, 'alu');
  const mSteel = mesh(steel, M.steel, 'steel');
  const mPoly = mesh(poly, M.poly, 'poly');
  const mDark = mesh(dark, M.dark, 'dark');
  const mRubber = mesh(rubber, M.rubber, 'rubber');
  const mOptic = mesh(optic, M.alu, 'optic');
  gun.add(mAlu, mSteel, mPoly, mDark, mRubber, mOptic);

  // lenses
  const lensGeo = new THREE.CircleGeometry(0.0141, 32);
  const front = new THREE.Mesh(lensGeo, M.glass);
  front.position.set(0, oy, oz - 0.03);
  front.rotation.y = PI;
  const rear = new THREE.Mesh(lensGeo, M.glass.clone());
  rear.material.opacity = 0.07;
  rear.position.set(0, oy, oz + 0.029);
  front.renderOrder = 5;
  rear.renderOrder = 6;
  gun.add(front, rear);

  // collimated reticle: the dot sits at optical infinity, so it is drawn where the view ray is
  // parallel to the sight axis (parallax free, exactly like the real thing)
  const dotMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uColor: { value: new THREE.Color(1.0, 0.07, 0.03) }, uSize: { value: 0.0021 }, uGain: { value: 7.0 } },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vec3 camLocal = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
        vDir = position - camLocal;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uSize, uGain;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float ang = length(d.xy) / max(1e-4, -d.z);
        float core = 1.0 - smoothstep(uSize * 0.55, uSize, ang);
        float halo = exp(-ang * ang / (uSize * uSize * 9.0)) * 0.22;
        float a = core + halo;
        if (d.z > 0.0) a = 0.0;
        gl_FragColor = vec4(uColor * a * uGain, a);
      }`,
  });
  const dot = new THREE.Mesh(new THREE.CircleGeometry(0.0136, 32), dotMat);
  dot.position.set(0, oy, oz - 0.02);
  dot.renderOrder = 7;
  gun.add(dot);

  // ================= moving parts ================================================================
  // bolt carrier group (slides along Z inside the upper)
  const bcg = mesh(
    [cylZ(0.0108, -0.07, 0.06, 0, 0.0035, 20), box(0.008, 0.006, 0.05, 0, 0.016, -0.02), cylZ(0.0062, -0.082, -0.07, 0, 0.0035, 12)],
    M.bolt, 'bcg'
  );
  gun.add(bcg);

  // charging handle (T-handle at the rear of the upper)
  const ch = mesh(
    [
      rbox(0.05, 0.0075, 0.012, 0, 0.0225, zr + 0.0075, 0.002),
      rbox(0.012, 0.006, 0.06, 0, 0.0225, zr - 0.02, 0.001),
      rbox(0.012, 0.009, 0.014, -0.0215, 0.0225, zr + 0.0045, 0.002), // latch
    ],
    M.alu, 'chargingHandle'
  );
  gun.add(ch);

  // trigger (pivots around its top)
  const trig = new THREE.Group();
  trig.position.set(0, -0.0495, 0.0085);
  const tg = profile([[0.0, 0.0], [0.0075, 0.0], [0.0085, -0.012], [0.006, -0.0235], [0.0025, -0.0255], [0.0035, -0.012]], 0.0062, 0.001);
  trig.add(new THREE.Mesh(tg, M.steel));
  gun.add(trig);

  // selector lever (left side): rotates about X between SEMI and AUTO
  const sel = new THREE.Group();
  sel.position.set(-0.019, -0.0305, 0.0625);
  sel.add(mesh([rbox(0.0032, 0.0062, 0.021, -0.0012, 0, -0.008, 0.001), cylX(0.0058, 0.0025, -0.0008, 0, 0, 14)], M.steel, 'selector'));
  gun.add(sel);

  // selector markings on the left side of the lower
  const lab = new THREE.Mesh(
    new THREE.PlaneGeometry(0.036, 0.018),
    M.marking.clone()
  );
  lab.material.map = labelTexture([
    { text: 'SAFE', size: 22, x: 4, y: 28 },
    { text: 'SEMI', size: 22, x: 176, y: 28 },
    { text: 'AUTO', size: 22, x: 176, y: 112 },
    { text: 'CAL 5.56  KH-15', size: 17, x: 4, y: 112 },
  ]);
  lab.position.set(-0.01685, -0.0335, 0.0535);
  lab.rotation.y = -PI / 2;
  gun.add(lab);

  // magazine
  const mag = buildMagazine(M, true);
  gun.add(mag);

  // attachment points
  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0, -0.535);
  const eject = new THREE.Object3D();
  eject.position.set(0.021, 0.009, -0.02);
  const sight = new THREE.Object3D();
  sight.position.set(0, oy, oz);
  // hand contact points (identity rotation): firing-hand palm on the right-rear of the pistol grip,
  // support-hand palm under the handguard; magwell = mouth of the magazine well
  const gripR = new THREE.Object3D();
  gripR.position.set(0.0125, -0.1, 0.086);
  const gripL = new THREE.Object3D();
  gripL.position.set(0, -0.024, -0.27);
  const magwell = new THREE.Object3D();
  magwell.position.set(0, -0.087, -0.056);
  gun.add(muzzle, eject, sight, gripR, gripL, magwell);

  gun.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = false;
      o.receiveShadow = true; // so a viewmodel indoors is not lit by the sun through the roof
      o.frustumCulled = false;
    }
  });

  return {
    gun,
    parts: { bcg, ch, trig, sel, mag, muzzle, eject, sight, dot, front, rear, gripR, gripL, magwell },
    sightHeight: oy,
    sightZ: oz,
    magDir: new THREE.Vector3(0, -1, 0),
  };
}

// ================================================================================================
// Ammunition for the other two guns (same convention as casingGeometry: axis along +Y, centred)
// ================================================================================================

// 9x19 case (or loaded round). Length 19.15 mm, centred on the case.
export function pistolCasingGeometry(withBullet = false) {
  const p = [];
  const v = (r, y) => p.push(new THREE.Vector2(r, y));
  v(0.0, 0);
  v(0.0046, 0);
  v(0.00497, 0.0004);
  v(0.00497, 0.0012);
  v(0.0044, 0.0016); // extractor groove
  v(0.0044, 0.0023);
  v(0.00497, 0.003);
  v(0.00483, 0.01915); // slight taper to the mouth
  if (withBullet) {
    v(0.00451, 0.01915);
    v(0.00451, 0.0222);
    v(0.004, 0.0256);
    v(0.0029, 0.0283);
    v(0.0015, 0.0295);
    v(0.0, 0.0297);
  } else {
    v(0.00445, 0.01915);
    v(0.00445, 0.0045);
    v(0.0, 0.0045);
  }
  const g = new THREE.LatheGeometry(p, 14);
  g.translate(0, -0.0096, 0);
  g.computeVertexNormals();
  return g;
}

// 12 gauge 2 3/4" shell. Two material groups: 0 = brass head, 1 = plastic hull, so it must be drawn
// with a material array, see shellMaterials(M). spent = fired hull (70 mm, crimp blown open);
// otherwise a loaded shell (59 mm, crimped). Base towards -Y, centred.
export function shellGeometry(spent = false) {
  const lathe = (pts) => {
    const g = new THREE.LatheGeometry(pts.map((q) => new THREE.Vector2(q[0], q[1])), 18);
    g.computeVertexNormals();
    return g;
  };
  const head = lathe([[0, 0.0005], [0.003, 0.0005], [0.0032, 0], [0.0106, 0], [0.01125, 0.0005], [0.01125, 0.0016], [0.0102, 0.002], [0.0102, 0.0125], [0.01, 0.0128]]);
  const hull = spent
    ? lathe([[0.01, 0.0128], [0.01, 0.063], [0.0103, 0.0696], [0.0098, 0.0698], [0.0093, 0.063], [0.0093, 0.02], [0, 0.02]])
    : lathe([[0.01, 0.0128], [0.01, 0.0558], [0.0097, 0.0578], [0.0087, 0.0588], [0.005, 0.0586], [0, 0.0578]]);
  const g = mergeGeometries([head, hull], true);
  g.translate(0, spent ? -0.0349 : -0.0294, 0);
  g.userData.materials = ['brass', 'hull'];
  return g;
}
export function shellMaterials(M) {
  return [M.brass, need(M, 'hull')];
}

// ================================================================================================
// 9 mm striker-fired service pistol ("KH-9"). 200 x 138 x 32 mm, 114 mm barrel, 17 round magazine.
// z = 0 is the breech face, the muzzle is at z = -0.1145.
// ================================================================================================
const P9 = (() => {
  const A = (20.5 * PI) / 180; // grip rake
  const sA = Math.sin(A);
  const cA = Math.cos(A);
  const O = [0.0035, -0.0172]; // [z, y] of the magazine's top front corner when seated
  // grip coordinates -> side profile point [z, y]. u = distance down the magazine axis,
  // v = distance rearward across it
  const gp = (u, v) => [O[0] + u * sA + v * cA, O[1] - u * cA + v * sA];
  return { A, sA, cA, gp, D: 0.0309, UB: 0.1035, PLATE: 0.0058 };
})();

// Physics proxies for dropped magazines (used by debris.js): centre of mass in magazine space, round
// cuboid half extents (+ border radius) and the tilt of the box about X.
export const MAG_BODIES = {
  rifle: { center: [0, -0.118, -0.068], half: [0.008, 0.086, 0.028], round: 0.003, tilt: 0, mass: [0.13, 0.3] },
  pistol: (() => {
    const c = P9.gp((P9.UB + P9.PLATE) / 2, P9.D / 2);
    return { center: [0, c[1], c[0]], half: [0.0082, 0.0517, 0.0125], round: 0.003, tilt: -P9.A, mass: [0.08, 0.26] };
  })(),
};

// 17 round magazine. Origin = seated position (gun origin); it slides out along the grip axis.
export function buildPistolMagazine(M, rounds = true) {
  const { gp, sA, cA, A, D, UB, PLATE } = P9;
  const top = (v) => (v * sA) / cA; // u of the horizontal top cut at depth v
  const grp = new THREE.Group();
  grp.name = 'pistolMagazine';
  // sheet steel body, stepping in towards the feed lips
  grp.add(mesh([
    profile([gp(0.015, 0), gp(UB, 0), gp(UB, D), gp(top(D) + 0.015, D)], 0.0224, 0.002),
    profile([gp(0.007, 0), gp(0.0165, 0), gp(top(D) + 0.0165, D), gp(top(D) + 0.007, D)], 0.019, 0.0016),
    profile([gp(0, 0), gp(0.0085, 0), gp(top(D) + 0.0085, D), gp(top(D), D)], 0.0152, 0.0012),
  ], M.steel, 'pmagBody'));
  // polymer floor plate, square to the magazine axis
  grp.add(mesh([
    profile([gp(UB + 0.0003, -0.0062), gp(UB + PLATE, -0.0062), gp(UB + PLATE, D + 0.0036), gp(UB + 0.0003, D + 0.0036)], 0.029, 0.0018),
  ], M.poly, 'pmagBase'));
  // follower between the lips + witness holes down the spine
  const darks = [box(0.0108, 0.003, 0.0315, 0, -0.0183, 0.02)];
  if (!LOD) {
    for (let i = 0; i < 5; i++) {
      const q = gp(0.036 + i * 0.013, D + 0.00012);
      darks.push(disc(0.0015, 0, q[1], q[0], [-A, 0, 0], 10));
    }
  }
  grp.add(mesh(darks, M.dark, 'pmagTop'));
  if (rounds) {
    const cg = pistolCasingGeometry(true);
    cg.rotateX(-PI / 2); // +Y -> -Z (bullet forward)
    const brass = new THREE.Mesh(cg, M.brass);
    brass.position.set(0, -0.0158, 0.0239);
    brass.name = 'topRound';
    grp.add(brass);
    grp.userData.topRound = brass;
  }
  return grp;
}

export function buildPistol(M, opts = {}) {
  const { gp, A, D, UB } = P9;
  const gun = new THREE.Group();
  gun.name = 'pistol';
  const poly = [];
  const steel = [];
  const dark = [];
  const SW = 0.01275; // slide half width
  const ST = 0.0105; // slide top
  const SB = -0.0155; // slide bottom
  const CH = 0.003; // top chamfer
  const RT = SB - 0.0002; // top of the frame rails
  const FT = -0.0185; // frame deck between the rails

  // ================= polymer frame =============================================================
  // dust cover, locking block area and beavertail
  poly.push(profile([
    [-0.1075, FT], [0.0745, FT], [0.0795, -0.019], [0.0808, -0.0212], [0.078, -0.0245], [0.0665, -0.0288], [0.0585, -0.0352],
    [0.0039, -0.034], [-0.05, -0.0338], [-0.0535, -0.0262], [-0.1045, -0.0262], [-0.1075, -0.0235],
  ], 0.0262, 0.0012));
  // slide rails either side of an open deck (the magazine's feed lips come up between them)
  for (const s of [-1, 1]) poly.push(box(0.0044, RT + 0.0203, 0.1818, s * 0.01083, (RT - 0.0203) / 2, -0.01645));
  // accessory rail under the dust cover: neck + cross-slotted lugs
  poly.push(box(0.0205, 0.0024, 0.0525, 0, -0.0273, -0.079));
  for (let i = 0; i < 4; i++) poly.push(rbox(0.0245, 0.0028, 0.0092, 0, -0.0298, -0.1006 + i * 0.0144, 0.0006));
  // trigger guard
  poly.push(profile(
    [[-0.0502, -0.0262], [-0.0502, -0.0538], [-0.0472, -0.0605], [-0.04, -0.0636], [0.022, -0.0636], [0.018, -0.0262]],
    0.015, 0.0013, 0,
    [[[-0.0452, -0.0318], [-0.0452, -0.0552], [-0.0425, -0.0585], [0.0131, -0.0585], [0.0024, -0.0318]]]
  ));
  // grip: raked 20.5 degrees, palm swell low on the backstrap
  const back = [[0.038, 0.0452], [0.05, 0.0452], [0.065, 0.0468], [0.08, 0.0486], [0.095, 0.0482], [UB, 0.0462]];
  const backV = (u) => {
    for (let i = 1; i < back.length; i++) {
      if (u <= back[i][0]) {
        const t = Math.max(0, (u - back[i - 1][0]) / (back[i][0] - back[i - 1][0]));
        return back[i - 1][1] + (back[i][1] - back[i - 1][1]) * t;
      }
    }
    return back[back.length - 1][1];
  };
  poly.push(profile([
    gp(0.0125, -0.0065), gp(UB, -0.0065),
    gp(UB, 0.0462), gp(0.095, 0.0482), gp(0.08, 0.0486), gp(0.065, 0.0468), gp(0.05, 0.0452), gp(0.038, 0.0452),
    [0.0635, -0.03], [0.061, -0.0215], [0.04, -0.0232], [0.015, -0.0272],
  ], 0.03, 0.0042, 0, null, 3));
  // grip texture: stippled side panels, ribbed front and back straps
  if (!LOD) {
    for (const s of [-1, 1]) {
      for (let i = 0; i < 14; i++) {
        for (let j = 0; j < 10; j++) {
          const u = 0.0455 + i * 0.0037;
          const v = 0.004 + j * 0.0037 + (i % 2) * 0.00185;
          if (v > backV(u) - 0.0085) continue;
          const q = gp(u, v);
          poly.push(box(0.0012, 0.0021, 0.0021, s * 0.015, q[1], q[0], [PI / 4 - A, 0, 0]));
        }
      }
    }
  }
  for (let k = 0; k < 9; k++) {
    const q = gp(0.052 + k * 0.0055, -0.0062);
    poly.push(rbox(0.0196, 0.0026, 0.0022, 0, q[1], q[0], 0.0008, [-A, 0, 0]));
  }
  for (let k = 0; k < 10; k++) {
    const u = 0.046 + k * 0.0055;
    const q = gp(u, backV(u) - 0.0003);
    poly.push(rbox(0.019, 0.0026, 0.0022, 0, q[1], q[0], 0.0008, [-A, 0, 0]));
  }
  // dark mouth of the magazine well (only seen while the magazine is out)
  {
    const q = gp(UB + 0.0001, D / 2);
    dark.push(box(0.0214, 0.0005, D - 0.002, 0, q[1], q[0], [-A, 0, 0]));
  }

  // ================= frame small parts =========================================================
  steel.push(cylX(0.0015, 0.0266, 0, -0.024, -0.0105, 10)); // trigger pin
  steel.push(cylX(0.0013, 0.0266, 0, -0.0222, 0.001, 10)); // locking block pin
  steel.push(cylX(0.0015, 0.0304, 0, -0.052, 0.057, 10)); // trigger housing pin
  // takedown lever (left) and its axle end (right)
  steel.push(cylX(0.0032, 0.0018, -0.0137, -0.0228, -0.03, 14));
  steel.push(rbox(0.0014, 0.003, 0.0125, -0.0138, -0.0228, -0.024, 0.0006));
  steel.push(cylX(0.0026, 0.0008, 0.0133, -0.0228, -0.03, 12));
  // magazine release: ribbed button on the left, catch end on the right
  steel.push(rbox(0.003, 0.0072, 0.0086, -0.0153, -0.0405, 0.0138, 0.0012));
  if (!LOD) for (let i = 0; i < 3; i++) steel.push(box(0.0006, 0.006, 0.0008, -0.0169, -0.0405, 0.0114 + i * 0.0024));
  steel.push(rbox(0.001, 0.0056, 0.0066, 0.0152, -0.0405, 0.0138, 0.0004));
  // recoil spring guide rod (stays with the frame; the slide runs over it)
  steel.push(cylZ(0.0025, -0.1127, -0.036, 0, -0.0114, 12));

  gun.add(mesh(poly, M.poly, 'frame'), mesh(steel, M.steel, 'frameSteel'), mesh(dark, M.dark, 'frameDark'));

  // ================= trigger with safety blade (pivots about its top) ===========================
  const trig = new THREE.Group();
  trig.position.set(0, -0.03, -0.0125);
  trig.add(new THREE.Mesh(
    profile([[-0.003, 0.002], [0.0035, 0.002], [0.0045, -0.008], [0.0035, -0.016], [0.0005, -0.0235], [-0.003, -0.0262], [-0.0048, -0.0255], [-0.0022, -0.018], [-0.0012, -0.01], [-0.0022, -0.004]], 0.0068, 0.001),
    M.poly
  ));
  trig.add(new THREE.Mesh(
    profile([[-0.0036, -0.005], [-0.0027, -0.01], [-0.0037, -0.018], [-0.0061, -0.025], [-0.0048, -0.0253], [-0.0023, -0.018], [-0.0013, -0.01], [-0.0022, -0.005]], 0.0016, 0.0003),
    M.steel
  ));
  gun.add(trig);

  // ================= slide stop lever (left side, pivots at its front) ==========================
  const slideStop = new THREE.Group();
  slideStop.position.set(-0.0134, -0.0235, -0.006);
  const stop = [
    cylX(0.0022, 0.0014, -0.0004, 0, 0, 10),
    rbox(0.0012, 0.003, 0.034, -0.0005, 0.002, 0.017, 0.0005),
    rbox(0.0026, 0.0046, 0.011, -0.0012, 0.0036, 0.031, 0.0008),
  ];
  if (!LOD) for (let i = 0; i < 3; i++) stop.push(box(0.0006, 0.004, 0.0008, -0.0027, 0.0036, 0.0286 + i * 0.0024));
  slideStop.add(mesh(stop, M.steel, 'slideStop'));
  gun.add(slideStop);

  // ================= barrel (tilts about the muzzle end as the slide unlocks) ====================
  const BPZ = -0.075;
  const barrel = new THREE.Group();
  barrel.position.set(0, 0, BPZ);
  barrel.add(mesh([
    tubeZ(0.0045, 0.007, -0.1145 - BPZ, -0.105 - BPZ, 0, 0, 24),
    cylZ(0.007, -0.105 - BPZ, -0.034 - BPZ, 0, 0, 24),
    rbox(0.017, 0.0186, 0.0365, 0, 0.0008, -0.01795 - BPZ, 0.0012), // chamber hood, fills the ejection port
  ], M.bolt, 'barrel'));
  barrel.add(mesh([
    cylZ(0.0044, -0.1125 - BPZ, -0.104 - BPZ, 0, 0, 16),
    disc(0.005, 0, 0, 0.00045 - BPZ, null, 16), // chamber mouth (seen when the slide is back)
  ], M.dark, 'bore'));
  gun.add(barrel);

  // ================= slide ======================================================================
  const slide = new THREE.Group();
  const outline = (hw) => [[-hw, SB + 0.0006], [-hw + 0.0006, SB], [hw - 0.0006, SB], [hw, SB + 0.0006], [hw, ST - CH], [SW - CH, ST], [-(SW - CH), ST], [-hw, ST - CH]];
  const bores = [{ x: 0, y: 0, r: 0.0074 }, { x: 0, y: -0.0114, r: 0.0028 }]; // barrel + guide rod
  const NW = LOD ? SW : SW - 0.0007; // body width under the serrations
  const sl = [
    extrudeXY(outline(SW), -0.113, -0.1085, 0.0005, bores), // nose
    extrudeXY(outline(SW), -0.109, -0.101, 0, bores),
    extrudeXY(outline(NW), -0.101, -0.072, 0, bores), // front serrations
    extrudeXY(outline(SW), -0.072, -0.0362, 0, bores),
    // ejection port section: left wall + the left third of the roof, right wall only below the port
    extrudeXY([[-SW, SB + 0.0006], [-SW + 0.0006, SB], [-0.0098, SB], [-0.0098, 0.0072], [-0.003, 0.0072], [-0.003, ST], [-(SW - CH), ST], [-SW, ST - CH]], -0.0362, 0.0008),
    extrudeXY([[0.0098, SB], [SW - 0.0006, SB], [SW, SB + 0.0006], [SW, -0.002], [0.0098, -0.002]], -0.0362, 0.0008),
    extrudeXY(outline(SW), 0.0008, 0.03), // breech block
    extrudeXY(outline(NW), 0.03, 0.066), // rear serrations
    extrudeXY(outline(SW), 0.0652, 0.073, 0.0008),
  ];
  if (!LOD) {
    const ribs = (z0, n, pitch) => {
      for (const s of [-1, 1]) for (let i = 0; i < n; i++) sl.push(box(0.0016, 0.0215, 0.002, s * (SW - 0.00085), -0.0041, z0 + i * pitch, [-0.26, 0, 0]));
    };
    ribs(-0.0972, 6, 0.00428);
    ribs(0.0338, 8, 0.00406);
  }
  sl.push(rbox(0.0012, 0.0036, 0.02, SW - 0.0003, 0.0018, 0.0108, 0.0005)); // extractor
  // fixed 3-dot sights; the tops of the front blade and rear posts are level at sightHeight
  const SH = ST + 0.0057;
  sl.push(profile([[-0.1068, ST - 0.0002], [-0.1, ST - 0.0002], [-0.1, SH], [-0.1032, SH]], 0.0034, 0.0003));
  sl.push(rbox(0.02, 0.0026, 0.01, 0, ST + 0.0011, 0.063, 0.0005));
  for (const s of [-1, 1]) sl.push(rbox(0.008, 0.004, 0.0066, s * 0.006, SH - 0.002, 0.0646, 0.0004));
  slide.add(mesh(sl, M.steel, 'slide'));
  slide.add(mesh([
    disc(0.00115, 0, ST + 0.0037, -0.0998),
    disc(0.00105, -0.0049, ST + 0.0036, 0.0681),
    disc(0.00105, 0.0049, ST + 0.0036, 0.0681),
  ], need(M, 'sightDot'), 'sightDots'));
  slide.add(mesh([box(0.015, 0.017, 0.0008, 0, -0.003, 0.0732)], M.poly, 'slidePlate')); // striker cover plate
  if (!LOD && M.marking) {
    const map = labelTexture([{ text: 'KH-9', size: 40, x: 6, y: 44, bold: true }, { text: '9x19', size: 30, x: 150, y: 42 }], 256, 56);
    if (map) {
      const lab = new THREE.Mesh(new THREE.PlaneGeometry(0.03, 0.0066), M.marking.clone());
      lab.material.map = map;
      lab.position.set(-SW - 0.00012, -0.0045, -0.054);
      lab.rotation.y = -PI / 2;
      slide.add(lab);
    }
  }
  gun.add(slide);

  // ================= magazine + attachment points ===============================================
  const mag = buildPistolMagazine(M, true);
  gun.add(mag);
  const at = (x, y, z) => {
    const o = new THREE.Object3D();
    o.position.set(x, y, z);
    gun.add(o);
    return o;
  };
  let muzzleZ = -0.115;
  if (opts.suppressed) {
    // threaded barrel extension and a 35 mm can: tube, knurled rear collar, front cap, bore
    const z0 = -0.1145, zc = -0.128, z1 = -0.296, r = 0.0172;
    const can = mesh([
      cylZ(0.0066, z0 - 0.0005, zc - 0.002, 0, 0, 20), // threaded stub
      cylZ(0.0088, zc - 0.0005, zc + 0.006, 0, 0, 12), // thread protector / piston housing
      tubeZ(0.0046, r, z1, zc, 0, 0, 36),
      tubeZ(r, r + 0.0009, zc - 0.021, zc - 0.003, 0, 0, 36), // rear collar
      tubeZ(r, r + 0.0006, z1 + 0.004, z1 + 0.011, 0, 0, 36), // front band
      ...[0, 1, 2, 3, 4, 5].map((i) => tubeZ(r, r + 0.00035, zc - 0.034 - i * 0.0042, zc - 0.032 - i * 0.0042, 0, 0, 36)), // grip rings
    ], M.steel, 'suppressor');
    const hole = mesh([cylZ(0.0045, z1 - 0.0002, z1 + 0.02, 0, 0, 16), disc(0.0046, 0, 0, z1 - 0.0003, null, 16)], M.dark, 'suppressorBore');
    gun.add(can, hole);
    muzzleZ = z1 - 0.002;
  }
  const muzzle = at(0, 0, muzzleZ);
  const eject = at(0.0138, 0.0045, -0.017);
  const sight = at(0, SH, 0.0646);
  const gr = gp(0.06, 0.026);
  const gl = gp(0.07, 0.012);
  const mw = gp(UB, D / 2);
  const gripR = at(0.0125, gr[1], gr[0]); // firing-hand palm, right-rear of the grip
  const gripL = at(-0.015, gl[1], gl[0]); // support-hand palm, wrapped over the left front of the grip
  const magwell = at(0, mw[1], mw[0]); // mouth of the magazine well

  gun.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = false;
      o.receiveShadow = true; // so a viewmodel indoors is not lit by the sun through the roof
      o.frustumCulled = false;
    }
  });

  return {
    gun,
    parts: { slide, barrel, trig, mag, slideStop, muzzle, eject, sight, gripR, gripL, magwell },
    sightHeight: SH,
    sightZ: 0.0646,
    magDir: new THREE.Vector3(0, -P9.cA, P9.sA), // direction the magazine leaves the grip
    slideTravel: 0.045,
  };
}

// ================================================================================================
// 12 gauge pump-action shotgun ("KH-12"). 993 mm overall, 470 mm barrel, 7 shell tube.
// The bolt face / chamber mouth is at z = -0.078, the muzzle at z = -0.548.
// ================================================================================================
export function buildShotgun(M) {
  const gun = new THREE.Group();
  gun.name = 'shotgun';
  const alu = [];
  const steel = [];
  const poly = [];
  const dark = [];
  const rubber = [];
  const HW = 0.018; // receiver half width
  const YB = -0.0435; // receiver bottom
  const YT = 0.0185; // receiver top
  const YS = 0.0105; // top of the flat sides (= upper edge of the ejection port)
  const TY = -0.0275; // magazine tube axis
  const nS = LOD ? 3 : 6;
  // shoulder arc from the side (i = 0) up to the top flat (i = nS)
  const arc = (hw, flat, yt, i) => {
    const a = ((i / nS) * PI) / 2;
    return [flat + (hw - flat) * Math.cos(a), YS + (yt - YS) * Math.sin(a)];
  };
  const section = () => {
    const p = [[-HW, YB + 0.002], [-HW + 0.002, YB], [HW - 0.002, YB], [HW, YB + 0.002]];
    for (let i = 0; i <= nS; i++) p.push(arc(HW, 0.0065, YT, i));
    for (let i = nS; i >= 0; i--) {
      const q = arc(HW, 0.0065, YT, i);
      p.push([-q[0], q[1]]);
    }
    return p;
  };

  // ================= receiver ==================================================================
  alu.push(extrudeXY(section(), -0.105, -0.077, 0.001)); // front ring (barrel + tube seat)
  alu.push(extrudeXY(section(), -0.003, 0.115, 0.001)); // rear half (solid)
  // port section z -0.078..-0.002: a shell that leaves the ejection port (right) and the loading
  // port (bottom) as real openings
  {
    const HI = HW - 0.003;
    const YTI = YT - 0.0035;
    const YBI = YB + 0.0035;
    const LP = 0.0125; // loading port half width
    const P0 = -0.0115; // ejection port lower edge
    const a = [[-LP, YB], [-HW + 0.002, YB], [-HW, YB + 0.002]];
    for (let i = 0; i <= nS; i++) {
      const q = arc(HW, 0.0065, YT, i);
      a.push([-q[0], q[1]]);
    }
    for (let i = nS; i >= 0; i--) a.push(arc(HW, 0.0065, YT, i));
    for (let i = 0; i <= nS; i++) a.push(arc(HI, 0.0045, YTI, i));
    for (let i = nS; i >= 0; i--) {
      const q = arc(HI, 0.0045, YTI, i);
      a.push([-q[0], q[1]]);
    }
    a.push([-HI, YBI], [-LP, YBI]);
    alu.push(extrudeXY(a, -0.078, -0.002));
    alu.push(extrudeXY([[LP, YB], [HW - 0.002, YB], [HW, YB + 0.002], [HW, P0], [HI, P0], [HI, YBI], [LP, YBI]], -0.078, -0.002));
  }
  // trigger plate pins
  steel.push(cylX(0.0022, 0.0366, 0, -0.029, 0.03, 12));
  steel.push(cylX(0.0022, 0.0366, 0, -0.031, 0.09, 12));

  // ================= barrel, magazine tube, clamp ==============================================
  steel.push(cylZ(0.0109, -0.54, -0.078, 0, 0, 28, 0.0128));
  steel.push(tubeZ(0.00925, 0.0109, -0.548, -0.54, 0, 0, 28)); // muzzle
  dark.push(cylZ(0.0091, -0.5462, -0.52, 0, 0, 20)); // bore
  steel.push(cylZ(0.0152, -0.118, -0.104, 0, 0, 24)); // barrel ring at the receiver
  steel.push(tubeZ(0.0104, 0.0128, -0.079, -0.0767, 0, 0, 24)); // breech end seen through the port
  dark.push(cylZ(0.0104, -0.079, -0.0765, 0, 0, 20)); // chamber mouth
  steel.push(cylZ(0.0128, -0.502, -0.078, 0, TY, 24)); // magazine tube
  steel.push(tubeZ(0.011, 0.0128, -0.079, -0.0767, 0, TY, 24));
  dark.push(cylZ(0.011, -0.079, -0.0765, 0, TY, 20)); // tube mouth
  steel.push(cylZ(0.0138, -0.514, -0.5, 0, TY, 20)); // tube cap
  steel.push(cylZ(0.0062, -0.5185, -0.514, 0, TY, 12));
  if (!LOD) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * PI * 2;
      steel.push(box(0.0016, 0.0012, 0.01, Math.cos(a) * 0.0138, TY + Math.sin(a) * 0.0138, -0.507, [0, 0, a - PI / 2]));
    }
  }
  // barrel / tube clamp
  steel.push(tubeZ(0.0108, 0.014, -0.478, -0.462, 0, 0, 24));
  steel.push(tubeZ(0.0124, 0.0152, -0.478, -0.462, 0, TY, 24));
  steel.push(rbox(0.011, 0.009, 0.016, 0, -0.0138, -0.47, 0.001));
  steel.push(cylX(0.0027, 0.015, 0, -0.0138, -0.47, 6));

  // ================= sights: winged ghost ring + front blade ====================================
  const SY = 0.03; // sight line height
  const GZ = 0.088; // ghost ring position
  steel.push(tubeZ(0.0107, 0.0125, -0.533, -0.515, 0, 0, 24)); // front sight band
  steel.push(rbox(0.01, 0.0065, 0.024, 0, 0.0125, -0.524, 0.0015));
  steel.push(profile([[-0.5345, 0.015], [-0.513, 0.015], [-0.513, SY], [-0.5185, SY], [-0.531, 0.0195]], 0.0032, 0.0004));
  steel.push(rbox(0.02, 0.0045, 0.024, 0, YT + 0.0019, GZ, 0.001));
  steel.push(tubeZ(0.004, 0.006, GZ - 0.0015, GZ + 0.0015, 0, SY, 28));
  steel.push(box(0.005, 0.0028, 0.0028, 0, 0.0236, GZ));
  for (const s of [-1, 1]) steel.push(rbox(0.0022, 0.015, 0.02, s * 0.0096, 0.029, GZ, 0.0008));

  // ================= trigger group =============================================================
  poly.push(rbox(0.03, 0.005, 0.103, 0, -0.0445, 0.0545, 0.0015)); // trigger plate
  poly.push(profile(
    [[0.042, -0.04], [0.044, -0.064], [0.05, -0.0745], [0.06, -0.079], [0.092, -0.079], [0.101, -0.074], [0.106, -0.062], [0.106, -0.04]],
    0.0125, 0.0012, 0,
    [[[0.0462, -0.0462], [0.0478, -0.0625], [0.0525, -0.0712], [0.061, -0.075], [0.091, -0.075], [0.0985, -0.0712], [0.102, -0.0615], [0.102, -0.0462]]]
  ));
  steel.push(cylX(0.0034, 0.017, 0, -0.054, 0.104, 12)); // cross-bolt safety
  steel.push(rbox(0.0026, 0.0065, 0.011, -0.009, -0.0495, 0.037, 0.001)); // action release

  // ================= stock + recoil pad ========================================================
  poly.push(profile([
    [0.107, 0.0075], [0.135, 0.002], [0.165, -0.004], [0.215, -0.01], [0.436, -0.0298], [0.436, -0.1503],
    [0.215, -0.094], [0.198, -0.09], [0.185, -0.075], [0.165, -0.055], [0.14, -0.0465], [0.107, -0.0455],
  ], 0.04, 0.006, 0, null, 3));
  {
    // pad: rounded rectangle section, slightly proud of the stock all round
    const hw = 0.0206;
    const y0 = -0.151;
    const y1 = -0.0276;
    const r = 0.011;
    const n = LOD ? 2 : 5;
    const p = [];
    const corner = (cx, cy, a0) => {
      for (let i = 0; i <= n; i++) {
        const a = a0 + ((i / n) * PI) / 2;
        p.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
    };
    corner(hw - r, y1 - r, 0);
    corner(-hw + r, y1 - r, PI / 2);
    corner(-hw + r, y0 + r, PI);
    corner(hw - r, y0 + r, PI * 1.5);
    rubber.push(extrudeXY(p, 0.427, 0.4445, 0.0025));
  }
  // sling stud
  steel.push(cylY(0.003, 0.01, 0, -0.141, 0.385, 10));
  steel.push(cylX(0.0042, 0.0036, 0, -0.1475, 0.385, 12));
  // grip checkering: diamond studs on both sides of the wrist, following its outline
  if (!LOD) {
    const lerpLine = (pts, z) => {
      for (let i = 1; i < pts.length; i++) {
        if (z <= pts[i][0]) return pts[i - 1][1] + ((pts[i][1] - pts[i - 1][1]) * (z - pts[i - 1][0])) / (pts[i][0] - pts[i - 1][0]);
      }
      return pts[pts.length - 1][1];
    };
    const topL = [[0.107, 0.0075], [0.135, 0.002], [0.165, -0.004], [0.215, -0.01]];
    const botL = [[0.107, -0.0455], [0.14, -0.0465], [0.165, -0.055], [0.185, -0.075], [0.198, -0.09], [0.215, -0.094]];
    for (const s of [-1, 1]) {
      for (let i = 0; i < 15; i++) {
        const z = 0.134 + i * 0.004;
        const y1 = lerpLine(topL, z) - 0.013;
        const y0 = lerpLine(botL, z) + 0.013;
        for (let y = y1 - (i % 2) * 0.002; y > y0; y -= 0.004) poly.push(box(0.001, 0.0024, 0.0024, s * 0.02, y, z, [PI / 4, 0, 0]));
      }
    }
  }

  const statics = [mesh(alu, M.alu, 'receiver'), mesh(steel, M.steel, 'steel'), mesh(poly, M.poly, 'furniture'), mesh(dark, M.dark, 'dark'), mesh(rubber, M.rubber, 'pad')];
  statics.push(mesh([disc(0.0012, 0, 0.0281, -0.5128)], need(M, 'sightDot'), 'sightDot'));
  gun.add(...statics);
  if (!LOD && M.marking) {
    const map = labelTexture([{ text: 'KH-12', size: 40, x: 6, y: 44, bold: true }, { text: '12 GA  2¾"', size: 30, x: 170, y: 42 }], 384, 56);
    if (map) {
      const lab = new THREE.Mesh(new THREE.PlaneGeometry(0.048, 0.007), M.marking.clone());
      lab.material.map = map;
      lab.position.set(-HW - 0.00012, -0.016, 0.045);
      lab.rotation.y = -PI / 2;
      gun.add(lab);
    }
  }

  // ================= moving parts ==============================================================
  // bolt + slide block: travels with the pump, seen through the ejection port
  const bolt = new THREE.Group();
  bolt.add(mesh([
    cylZ(0.0118, -0.0762, -0.012, 0, -0.0005, 24),
    box(0.015, 0.012, 0.052, 0, -0.016, -0.04),
  ], M.bolt, 'bolt'));
  bolt.add(mesh([rbox(0.0022, 0.0044, 0.018, 0.0116, 0.001, -0.066, 0.0006)], M.steel, 'extractor'));
  gun.add(bolt);

  // shell lifter: closes the loading port, hinged at the rear, front swings up
  const lifter = new THREE.Group();
  lifter.position.set(0, -0.0405, -0.004);
  lifter.add(mesh([
    rbox(0.0236, 0.0016, 0.072, 0, 0, -0.037, 0.0006),
    cylX(0.0018, 0.026, 0, 0, 0, 8),
  ], M.bolt, 'lifter'));
  gun.add(lifter);

  // pump: ribbed forend around the magazine tube + twin action bars; slides +95 mm in Z
  const pump = new THREE.Group();
  {
    const FR = 0.0218;
    const nb = LOD ? 8 : 16;
    const nc = LOD ? 5 : 10;
    const sec = [];
    for (let i = 0; i <= nb; i++) {
      const a = PI + (i / nb) * PI;
      sec.push([FR * Math.cos(a), TY + FR * Math.sin(a)]);
    }
    sec.push([FR - 0.001, -0.009], [FR - 0.0036, -0.0042]);
    const CR = 0.0136; // barrel channel radius
    const a0 = Math.asin(-0.0042 / CR);
    for (let i = 0; i <= nc; i++) {
      const a = a0 + (i / nc) * (-PI - 2 * a0);
      sec.push([CR * Math.cos(a), CR * Math.sin(a)]);
    }
    sec.push([-(FR - 0.0036), -0.0042], [-(FR - 0.001), -0.009]);
    const pm = [extrudeXY(sec, -0.395, -0.205, 0.0015)];
    const band = [];
    const nr = LOD ? 6 : 12;
    const b0 = PI + 0.3;
    const b1 = 2 * PI - 0.3;
    for (let i = 0; i <= nr; i++) {
      const a = b0 + (i / nr) * (b1 - b0);
      band.push([0.0238 * Math.cos(a), TY + 0.0238 * Math.sin(a)]);
    }
    for (let i = nr; i >= 0; i--) {
      const a = b0 + (i / nr) * (b1 - b0);
      band.push([0.0205 * Math.cos(a), TY + 0.0205 * Math.sin(a)]);
    }
    for (let i = 0; i < 13; i++) pm.push(extrudeXY(band, -0.386 + i * 0.0125, -0.3792 + i * 0.0125, 0.001));
    pump.add(mesh(pm, M.poly, 'forend'));
    const bars = [cylZ(0.015, -0.2085, -0.2015, 0, TY, 20)];
    for (const s of [-1, 1]) bars.push(box(0.0018, 0.0075, 0.15, s * 0.0138, TY, -0.135));
    pump.add(mesh(bars, M.steel, 'actionBars'));
  }
  gun.add(pump);

  // trigger (pivots about its top)
  const trig = new THREE.Group();
  trig.position.set(0, -0.045, 0.078);
  trig.add(new THREE.Mesh(
    profile([[-0.002, 0.001], [0.005, 0.001], [0.0056, -0.01], [0.004, -0.019], [0.0008, -0.0245], [-0.0022, -0.0238], [0.0002, -0.016], [0.0012, -0.008]], 0.0058, 0.001),
    M.steel
  ));
  gun.add(trig);

  // ================= attachment points =========================================================
  const at = (x, y, z, parent = gun) => {
    const o = new THREE.Object3D();
    o.position.set(x, y, z);
    parent.add(o);
    return o;
  };
  const muzzle = at(0, 0, -0.55);
  const eject = at(0.02, 0, -0.04);
  const sight = at(0, SY, GZ);
  const gripR = at(0.017, -0.03, 0.166); // firing-hand palm on the right of the wrist
  const gripL = at(0, TY - 0.0238, -0.3, pump); // support-hand palm under the forend (moves with it)
  const loadPort = at(0, YB - 0.001, -0.04); // centre of the loading port

  gun.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = false;
      o.receiveShadow = true; // so a viewmodel indoors is not lit by the sun through the roof
      o.frustumCulled = false;
    }
  });

  return {
    gun,
    parts: { pump, bolt, lifter, trig, muzzle, eject, sight, gripR, gripL, loadPort },
    sightHeight: SY,
    sightZ: GZ,
    pumpTravel: 0.095,
  };
}

// ================================================================================================
// Generic access + baked world models
// ================================================================================================
export function buildWeaponModel(kind, M, opts = {}) {
  if (kind === 'pistol') return buildPistol(M, opts);
  if (kind === 'shotgun') return buildShotgun(M);
  return buildGun(M);
}

// materials kept in a world model -> the material they are merged into
const WORLD_MATS = { alu: 'alu', steel: 'steel', bolt: 'steel', poly: 'poly', mag: 'poly', rubber: 'poly', dark: 'dark' };
const worldCache = new Map();

function bakeWorld(kind, M, opts) {
  const prev = LOD;
  LOD = 1;
  let built;
  try {
    built = buildWeaponModel(kind, M, opts);
  } finally {
    LOD = prev;
  }
  const keyOf = new Map();
  for (const k of Object.keys(M)) keyOf.set(M[k], k);
  built.gun.updateMatrixWorld(true);
  const buckets = {};
  built.gun.traverse((o) => {
    if (!o.isMesh || !o.visible) return;
    let key = WORLD_MATS[keyOf.get(o.material)];
    if (!key) return; // lenses, reticle, markings, sight dots, the (hidden) top round
    if (kind === 'pistol' && keyOf.get(o.material) === 'bolt') key = 'bolt'; // keep the bright barrel
    let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
    g.applyMatrix4(o.matrixWorld);
    (buckets[key] = buckets[key] || []).push(g);
  });
  const meshes = [];
  for (const key of Object.keys(buckets)) {
    const g = mergeGeometries(buckets[key], false);
    for (const t of buckets[key]) t.dispose();
    g.computeBoundingBox();
    g.computeBoundingSphere();
    meshes.push({ key, geometry: g });
  }
  const anchors = {};
  const inv = new THREE.Matrix4().copy(built.gun.matrixWorld).invert();
  for (const k of ['muzzle', 'eject', 'gripR', 'gripL']) {
    anchors[k] = new THREE.Vector3().setFromMatrixPosition(built.parts[k].matrixWorld).applyMatrix4(inv);
  }
  return { meshes, anchors };
}

/**
 * Static, low-draw-call gun for NPCs / third person: the detailed model baked at rest (magazine in)
 * into one mesh per material (4 per gun). Geometry is cached per kind and shared between instances.
 * Same gun space as the detailed models. Returns { gun, parts: { muzzle, eject, gripR, gripL } }.
 */
export function buildWorldModel(kind, M, opts = {}) {
  if (kind !== 'pistol' && kind !== 'shotgun') kind = 'rifle';
  const ck = kind + (opts.suppressed ? ':s' : '');
  let c = worldCache.get(ck);
  if (!c) {
    c = bakeWorld(kind, M, opts);
    worldCache.set(ck, c);
  }
  const gun = new THREE.Group();
  gun.name = kind + 'World';
  gun.userData.kind = kind;
  for (const p of c.meshes) {
    const m = new THREE.Mesh(p.geometry, M[p.key] || M.steel);
    m.name = kind + '_' + p.key;
    m.castShadow = true;
    m.receiveShadow = false;
    gun.add(m);
  }
  const parts = {};
  for (const k of Object.keys(c.anchors)) {
    const o = new THREE.Object3D();
    o.name = k;
    o.position.copy(c.anchors[k]);
    gun.add(o);
    parts[k] = o;
  }
  return { gun, parts };
}
