// Development viewer: shows generated characters under the game's lighting.
// Everything is drivable synchronously from the console (background tabs throttle rAF):
//   __v.view(yawDeg, pitchDeg, dist, targetY, fov, x, z)   camera orbit around (x, targetY, z)
//   __v.pose(name) | __v.custom = {Bone:[x,y,z]}            pose all characters (deg, XYZ, relative to T-pose)
//   __v.lineup(n, seed, opts) / __v.spawn(look, x, z)       characters
//   __v.soldier(x)                                          reference Soldier.glb next to them
//   __v.wound(i, [x,y,z], radius, part, ageSec)             paint a wound (bind space)
//   __v.render()                                            pose + render now (then take a screenshot)
//   __v.zoom(x0,y0,x1,y1)                                   blow up a canvas region on an overlay (null = off)
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Gfx } from './gfx.js';
import { buildHumanAssets, Character, randomEnemyLook, playerLook, HUMAN_DEBUG } from './human.js';
import { RIG } from './humanrig.js';

const info = document.getElementById('info');
const canvas = document.getElementById('game');
const gfx = new Gfx(canvas);
gfx.adaptive = false;
const uTime = { value: 0 };
const env = { noise: gfx.noiseTex, uTime };
const v = (window.__v = { gfx, THREE, RIG, chars: [], time: 0, extra: [] });
const cam = gfx.camera;
let camState = { yaw: 25, pitch: 5, dist: 2.6, y: 1.0, fov: 40, x: 0, z: 0 };
v.view = (yaw = 25, pitch = 5, dist = 2.6, y = 1.0, fov = 40, x = 0, z = 0) => { camState = { yaw, pitch, dist, y, fov, x, z }; return v.render(); };

const q0 = new URLSearchParams(location.search);
const assets = await buildHumanAssets({ quality: Number(q0.get('q') || 1), onStep: (l) => (info.textContent = 'building ' + l) });
v.assets = assets;
const statLine = () => `built in ${assets.buildMs.toFixed(0)} ms\n` + Object.entries(assets.stats).map(([k, n]) => `${k}: ${n}`).join('  ');
info.textContent = statLine();

let seed = 1;
const srand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
v.spawn = (look, x = 0, z = 0, yaw = 0) => {
  const c = new Character(assets, look, env);
  c.root.position.set(x, 0, z);
  c.root.rotation.y = yaw;
  gfx.scene.add(c.root);
  v.chars.push(c);
  return c;
};
v.clear = () => { for (const c of v.chars) c.dispose(); v.chars.length = 0; };
// deterministic lineup: Math.random is temporarily seeded
v.lineup = (n = 5, s = 1, { player = false, gap = 0.85, override = null } = {}) => {
  v.clear();
  seed = s * 9973 + 7;
  const R = Math.random;
  Math.random = srand;
  try {
    for (let i = 0; i < n; i++) {
      const look = i === 0 && player ? playerLook() : randomEnemyLook();
      if (override) Object.assign(look, typeof override === 'function' ? override(i, look) : override);
      v.spawn(look, (i - (n - 1) / 2) * gap, 0);
    }
  } finally { Math.random = R; }
  return v.render();
};

const q = new URLSearchParams(location.search);

// reference soldier
v.soldier = async (x = -0.9, z = 0, yaw = 0) => {
  if (v.ref) { v.ref.removeFromParent(); }
  const g = await new GLTFLoader().loadAsync('/models/Soldier.glb');
  const s = g.scene;
  s.position.set(x, 0, z);
  s.rotation.y = yaw + Math.PI;
  s.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; } });
  gfx.scene.add(s);
  v.ref = s;
  v.refGltf = g;
  return v.render();
};

const DEG = Math.PI / 180;
// poses: local rotations (deg, XYZ) relative to the T-pose
const fingersCurl = (P, a = 60, b = 80, c = 40) => {
  const o = {};
  const s = P === 'Left' ? -1 : 1;
  for (const f of ['Index', 'Middle', 'Ring', 'Pinky']) { o[`${P}Hand${f}1`] = [0, 0, a * s]; o[`${P}Hand${f}2`] = [0, 0, b * s]; o[`${P}Hand${f}3`] = [0, 0, c * s]; }
  return o;
};
const POSES = {
  tpose: {},
  bind: null,
  relaxed: {
    LeftArm: [0, 0, -72], RightArm: [0, 0, 72], LeftForeArm: [0, -18, 0], RightForeArm: [0, 18, 0],
    LeftUpLeg: [0, 0, 2], RightUpLeg: [0, 0, -2],
  },
  action: {
    LeftArm: [0, -50, -55], RightArm: [0, 40, 60], LeftForeArm: [0, -95, 0], RightForeArm: [0, 80, 0],
    LeftUpLeg: [-50, 0, 0], LeftLeg: [70, 0, 0], RightUpLeg: [15, 0, 0], RightLeg: [20, 0, 0], Spine1: [10, 15, 0], Head: [0, -20, 0],
    Jaw: [14, 0, 0], LeftLid: [20, 0, 0], RightLid: [20, 0, 0],
    ...fingersCurl('Left'),
  },
  // deep crouch: thighs up, knees fully bent
  crouch: {
    Hips: [0, 0, 0], Spine: [18, 0, 0], Spine1: [10, 0, 0], Neck: [-14, 0, 0], Head: [-10, 0, 0],
    LeftUpLeg: [-115, 0, 8], RightUpLeg: [-115, 0, -8], LeftLeg: [140, 0, 0], RightLeg: [140, 0, 0], LeftFoot: [-25, 0, 0], RightFoot: [-25, 0, 0],
    LeftArm: [0, 0, -70], RightArm: [0, 0, 70], LeftForeArm: [0, -60, 0], RightForeArm: [0, 60, 0],
  },
  // rifle: both arms forward, elbows bent, right hand at the grip, left forward on the handguard
  rifle: {
    Spine1: [4, -8, 0], Spine2: [2, -8, 0], Head: [4, 14, 0], Neck: [0, 6, 0],
    RightArm: [0, 60, 62], RightForeArm: [0, 105, 0], RightHand: [0, 0, 10], RightForeArmRoll: [-30, 0, 0],
    LeftArm: [0, -78, -40], LeftForeArm: [0, -38, 0], LeftHand: [-70, 0, 0], LeftForeArmRoll: [-60, 0, 0],
    ...fingersCurl('Right', 70, 80, 40), ...fingersCurl('Left', 35, 40, 20),
    LeftUpLeg: [-8, 0, 3], RightUpLeg: [6, 0, -6], LeftLeg: [12, 0, 0], RightLeg: [8, 0, 0],
  },
  armsup: {
    LeftArm: [0, 0, 80], RightArm: [0, 0, -80], LeftForeArm: [0, -30, 0], RightForeArm: [0, 30, 0],
    LeftUpLeg: [0, 0, 6], RightUpLeg: [0, 0, -6],
  },
  twist: {
    LeftArm: [0, 0, -72], RightArm: [0, 0, 72], LeftForeArm: [0, -18, 0], RightForeArm: [0, 18, 0],
    LeftHand: [90, 0, 0], RightHand: [-90, 0, 0], LeftForeArmRoll: [45, 0, 0], RightForeArmRoll: [-45, 0, 0],
  },
  elbow: {
    LeftArm: [0, -20, -60], RightArm: [0, 20, 60], LeftForeArm: [0, -145, 0], RightForeArm: [0, 145, 0],
  },
  kick: {
    LeftUpLeg: [-95, 0, 0], LeftLeg: [30, 0, 0], RightUpLeg: [20, 0, 0], RightLeg: [60, 0, 0], LeftFoot: [30, 0, 0],
    LeftArm: [0, 0, -72], RightArm: [0, 0, 72],
  },
  face: {
    LeftArm: [0, 0, -72], RightArm: [0, 0, 72], Jaw: [18, 0, 0], LeftLid: [30, 0, 0], RightLid: [30, 0, 0], LeftBrow: [0, 0, 0],
  },
};
v.POSES = POSES;
v.poseName = q.get('pose') || 'relaxed';
v.pose = (name) => { v.poseName = name; v.custom = null; return v.render(); };
v.custom = null;
const e = new THREE.Euler();
function applyPose(c) {
  const p = v.custom || POSES[v.poseName];
  for (const b of c.boneList) {
    if (p === null) {
      b.quaternion.copy(RIG.bindQ[RIG.index.get(b.name)]);
    } else {
      const r = p[b.name];
      if (r) b.quaternion.setFromEuler(e.set(r[0] * DEG, r[1] * DEG, r[2] * DEG, 'XYZ'));
      else b.quaternion.identity();
    }
  }
  if (p && p.Hips && v.poseName === 'crouch') c.hips.position.y = RIG.tpos.get('Hips').y - 0.42;
  else c.hips.position.y = RIG.tpos.get('Hips').y;
}
v.applyPose = applyPose;

v.wound = (i, p, r = 0.011, part = 0, age = 3, drip = [0, -1, 0]) => {
  const c = v.chars[i];
  c.addWound(new THREE.Vector3(...p), r, new THREE.Vector3(...drip).normalize(), part, v.time - age);
  return v.render();
};
// shoot a ray from the camera through normalised screen coords (-1..1) and wound whatever it hits
v.shoot = async (sx = 0, sy = 0, r = 0.011, age = 3) => {
  const { HitProxy } = await import('./human.js');
  v.proxy ??= new HitProxy(assets.hit);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(sx, sy), cam);
  let best = null;
  for (const c of v.chars) {
    c.root.updateMatrixWorld(true);
    v.proxy.skin(c);
    const hits = v.proxy.raycast(ray.ray.origin, ray.ray.direction);
    if (hits.length && (!best || hits[0].t < best.t)) best = { c, h: hits[0], info: v.proxy.info(hits[0]) };
  }
  if (!best) return 'miss';
  best.c.addWound(best.info.bind.clone(), r, new THREE.Vector3(0, -1, 0), best.info.part, v.time - age);
  v.render();
  return { bone: best.info.boneName, part: best.info.part, bind: best.info.bind.toArray().map((x) => +x.toFixed(3)) };
};

v.render = (dt = 1 / 60) => {
  v.time += dt;
  uTime.value = v.time;
  for (const c of v.chars) applyPose(c);
  const s = camState;
  cam.fov = s.fov;
  cam.aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
  cam.updateProjectionMatrix();
  const cy = Math.cos(s.pitch * DEG), sy = Math.sin(s.pitch * DEG);
  cam.position.set(s.x + Math.sin(s.yaw * DEG) * cy * s.dist, s.y + sy * s.dist, s.z + Math.cos(s.yaw * DEG) * cy * s.dist);
  cam.lookAt(s.x, s.y, s.z);
  gfx.followShadow(new THREE.Vector3(s.x, 0, s.z));
  gfx.render(dt, v.time);
  if (v._zoom) drawZoom();
  return 'ok';
};

// magnifier overlay: copies a region of the WebGL canvas (in CSS pixels) to a 2D canvas covering the screen
const ov = document.createElement('canvas');
ov.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;display:none';
document.body.appendChild(ov);
function drawZoom() {
  const [x0, y0, x1, y1] = v._zoom;
  const sc = canvas.width / canvas.clientWidth;
  ov.width = canvas.clientWidth; ov.height = canvas.clientHeight;
  const g = ov.getContext('2d');
  g.imageSmoothingQuality = 'high';
  const w = x1 - x0, h = y1 - y0;
  const k = Math.min(ov.width / w, ov.height / h);
  g.fillStyle = '#000'; g.fillRect(0, 0, ov.width, ov.height);
  g.drawImage(canvas, x0 * sc, y0 * sc, w * sc, h * sc, 0, 0, w * k, h * k);
}
v.zoom = (x0, y0, x1, y1) => {
  if (x0 == null) { v._zoom = null; ov.style.display = 'none'; return 'off'; }
  v._zoom = [x0, y0, x1, y1]; ov.style.display = 'block';
  return v.render();
};
// contact sheet: render several views and tile them on the overlay. views: [[yaw, pitch, dist, y, fov, x, z, pose?], ...]
v.sheet = (views, cols = Math.ceil(Math.sqrt(views.length))) => {
  const rows = Math.ceil(views.length / cols);
  ov.width = canvas.clientWidth; ov.height = canvas.clientHeight;
  const g = ov.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, ov.width, ov.height);
  const tw = ov.width / cols, th = ov.height / rows;
  const saved = camState, savedPose = v.poseName, savedCustom = v.custom;
  const aspect = tw / th;
  views.forEach((vw, i) => {
    const [yaw, pitch, dist, y, fov, x = 0, z = 0, pose, dbg] = vw;
    const d0 = HUMAN_DEBUG.value;
    if (dbg !== undefined) HUMAN_DEBUG.value = dbg;
    camState = { yaw, pitch, dist, y, fov, x, z };
    if (pose) { if (typeof pose === 'string') { v.poseName = pose; v.custom = null; } else v.custom = pose; }
    // render with the tile's aspect: crop the centre of the canvas
    v._zoom = null;
    v.render(0);
    const sc = canvas.width / canvas.clientWidth;
    const cw = canvas.width, ch = canvas.height;
    let sw = cw, sh = cw / aspect;
    if (sh > ch) { sh = ch; sw = ch * aspect; }
    g.drawImage(canvas, (cw - sw) / 2, (ch - sh) / 2, sw, sh, (i % cols) * tw, Math.floor(i / cols) * th, tw, th);
    HUMAN_DEBUG.value = d0;
  });
  camState = saved; v.poseName = savedPose; v.custom = savedCustom;
  ov.style.display = 'block';
  return 'sheet';
};
v.unsheet = () => { ov.style.display = 'none'; return 'ok'; };
v.debug = (n = 0) => { HUMAN_DEBUG.value = n; return v.render(); };
// studio light: sun from the front-left (camera side) instead of the game's late-afternoon back light
const gameSun = gfx.sunDir.clone();
v.studio = (on = true, az = 35, el = 35) => {
  if (on) {
    const a = az * Math.PI / 180, e = el * Math.PI / 180;
    gfx.sunDir.set(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
  } else gfx.sunDir.copy(gameSun);
  return v.render();
};
v.info = (on = true) => { info.style.display = on ? 'block' : 'none'; };
v.stats = statLine;

let last = performance.now();
v.live = !q.get('manual');
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (v.live) v.render(dt);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
const n = Number(q.get('n') || 1);
v.lineup(n, Number(q.get('seed') || 1), { player: !!q.get('player'), override: q.get('bare') ? (i) => (i === 0 ? { face: 'none', hat: 'none', glasses: false, hairStyle: 'buzz' } : {}) : null });
v.ready = true;
