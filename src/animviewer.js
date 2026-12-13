// Animation test bench for humananim.js: drive characters by hand, render contact sheets with joint
// trails, and measure foot slide, sinking, knee pops, hand-to-grip error and sight stability.
// Everything is exposed on window.__a so it can be driven from a background tab (no rAF needed).
import * as THREE from 'three';
import { Gfx } from './gfx.js';
import { buildHumanAssets, Character, randomEnemyLook, playerLook } from './human.js';
import * as HA0 from './humananim.js';
let HA = HA0;
import { attachGun } from './heldgun.js';
import { buildMaterials } from './gunmodel.js';

const V3 = THREE.Vector3;
const DEG = Math.PI / 180;
const info = document.getElementById('info');
const sheetCv = document.getElementById('sheet');
const gfx = new Gfx(document.getElementById('game'));
gfx.adaptive = false;
const uTime = { value: 0 };
const env = { noise: gfx.noiseTex, uTime };
const grid = new THREE.GridHelper(40, 80, 0x8899aa, 0x556070);
grid.position.y = 0.002;
grid.material.transparent = true; grid.material.opacity = 0.55;
gfx.scene.add(grid);
const a = (window.__a = { gfx, THREE, time: 0, chars: [], ready: false });

// ---- stairs test: a straight flight along +Z (x in [-0.7, 0.7]), then a landing ----
const ST = { z0: 2, rise: 0.18, tread: 0.28, n: 9, x: 0.7, land: 2.0 };
a.ST = ST;
const stairTop = () => ST.z0 + ST.n * ST.tread;
// walkable surface under (x, z) for feet near height y (tread tops)
a.groundAt = (x, z, y = 0) => {
  if (Math.abs(x) > ST.x || z < ST.z0 || z > stairTop() + ST.land) return 0;
  const i = Math.min(ST.n - 1, Math.floor((z - ST.z0) / ST.tread));
  const h = z >= stairTop() ? ST.n * ST.rise : (i + 1) * ST.rise;
  return h <= y + 0.55 ? h : 0;
};
// the body's floor height: a smooth ramp through the tread noses (like map.floorAt)
a.floorAt = (x, z) => {
  if (Math.abs(x) > ST.x || z > stairTop() + ST.land) return 0;
  return THREE.MathUtils.clamp((1 + (z - ST.z0) / ST.tread) * ST.rise, 0, ST.n * ST.rise);
};
{
  const mat = new THREE.MeshStandardMaterial({ color: 0x8a7f72, roughness: 0.8 });
  const g = new THREE.Group();
  for (let i = 0; i < ST.n; i++) {
    const h = (i + 1) * ST.rise;
    const m = new THREE.Mesh(new THREE.BoxGeometry(ST.x * 2, h, ST.tread), mat);
    m.position.set(0, h / 2, ST.z0 + (i + 0.5) * ST.tread);
    m.castShadow = m.receiveShadow = true; g.add(m);
  }
  const top = ST.n * ST.rise;
  const l = new THREE.Mesh(new THREE.BoxGeometry(ST.x * 2, top, ST.land), mat);
  l.position.set(0, top / 2, stairTop() + ST.land / 2); l.castShadow = l.receiveShadow = true; g.add(l);
  // a wall to test the obstruct pose against
  const wall = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.6, 0.15), new THREE.MeshStandardMaterial({ color: 0xb8b0a4, roughness: 0.9 }));
  wall.position.set(-3, 1.3, 0.75); wall.castShadow = wall.receiveShadow = true; g.add(wall);
  g.visible = false;
  gfx.scene.add(g);
  a.stairMesh = g;
}
a.stairs = false;
a.setStairs = (on) => { a.stairs = on; a.stairMesh.visible = on; for (const c of a.chars) c.anim.groundAt = on ? a.groundAt : null; };

info.textContent = 'building assets…';
const assets = await buildHumanAssets({});
const M = buildMaterials();
let OLD = null;
// set OLD to another animator module (same API) to compare it with o.old in setup()
if (HA.loadMocap) { info.textContent = 'loading mocap…'; await HA.loadMocap(); }
info.textContent = '';

// default inputs; dir = travel direction relative to body yaw (deg)
a.inp = { speed: 0, dir: 0, turn: 0, aimYaw: 0, aimPitch: 0, crouch: 0, lean: 0, ready: 1, hurt: 0, limp: 0, accel: 0, ads: 1, obstruct: 0, posture: null, holster: 0 };
a.timeScale = 1;
a.script = null; // (t, inp, char) => void, called every step

a.setup = (opts = {}) => {
  a.lastSetup = opts;
  for (const c of a.chars) { c.ch.dispose(); }
  a.chars.length = 0;
  const list = opts.list || [opts];
  list.forEach((o, i) => {
    const look = o.look === 'enemy' ? randomEnemyLook() : playerLook();
    look.scale = o.scale ?? 1;
    const ch = new Character(assets, look, env);
    gfx.scene.add(ch.root);
    const Anim = o.old && OLD ? OLD.HumanAnimator : HA.HumanAnimator;
    const anim = new Anim(ch, { weapon: o.weapon || 'rifle' });
    const held = attachGun(anim, o.weapon || 'rifle', M);
    const c = { ch, anim, held, x0: o.x ?? i * 1.2, z0: o.z ?? 0, yaw: (o.yaw ?? 0) * DEG, weapon: o.weapon || 'rifle', speed: 0, vdir: 0 };
    anim.pos.set(c.x0, 0, c.z0);
    anim.yaw = anim.aimYaw = c.yaw;
    anim.ready = a.inp.ready;
    anim.groundAt = a.stairs ? a.groundAt : null;
    if (a.stairs) anim.pos.y = a.floorAt(c.x0, c.z0);
    c.vy = 0; c.air = false;
    anim.snapFeet();
    anim.update(1 / 60);
    a.chars.push(c);
  });
  a.time = 0;
  resetStats();
  return a.chars.length;
};

// ---- stepping ----
const _w = new V3();
a.step = (dt) => {
  const I = a.inp;
  a.time += dt;
  uTime.value = a.time;
  for (const c of a.chars) {
    if (a.script) a.script(a.time, I, c);
    const A = c.anim;
    c.yaw += I.turn * DEG * dt;
    // accel > 0: speed ramps like the game's steering (exponential), else instant
    const want = I.speed;
    c.speed = I.accel > 0 ? c.speed + (want - c.speed) * (1 - Math.exp(-dt * I.accel)) : want;
    const dirW = c.yaw + I.dir * DEG;
    A.vel.set(Math.sin(dirW) * c.speed, 0, Math.cos(dirW) * c.speed);
    A.pos.addScaledVector(A.vel, dt);
    const fl = a.stairs ? a.floorAt(A.pos.x, A.pos.z) : 0;
    if (c.air) {
      c.vy -= 13.5 * dt; A.pos.y += c.vy * dt;
      if (A.pos.y <= fl) { A.pos.y = fl; c.air = false; c.vy = 0; }
    } else A.pos.y = fl;
    A.vel.y = c.vy; A.air = c.air;
    A.ads = I.ads; A.obstruct = I.obstruct; A.posture = I.posture; A.holster = I.holster;
    A.yaw = c.yaw;
    A.aimYaw = c.yaw + I.aimYaw * DEG;
    A.aimPitch = I.aimPitch * DEG;
    A.crouch = I.crouch; A.lean = I.lean; A.ready = I.ready; A.hurt = I.hurt; A.limp = I.limp;
    A.update(dt);
    c.ch.root.updateMatrixWorld(true);
  }
  sample(dt);
};
a.jump = () => { for (const c of a.chars) if (!c.air) { c.air = true; c.vy = 4.4; } };
a.act = (name, ...args) => { for (const c of a.chars) { const A = c.anim; if (name === 'stun') A.stun(args[0] ?? 4); else if (name === 'startle') A.startle(new V3(A.pos.x + 3, 1.5, A.pos.z + 1)); else if (name === 'reload') A.startReload(c.weapon === 'shotgun' ? 2.4 : c.weapon === 'pistol' ? 1.6 : 2.2, c.weapon === 'shotgun' ? 4 : 0); else if (name === 'fire') { A.fire(1); if (c.weapon === 'shotgun') setTimeout(() => A.pump(0.42), 250); } else A.play(name); } };
a.sim = (sec, dt = 1 / 60) => { const n = Math.round(sec / dt); for (let i = 0; i < n; i++) a.step(dt); };

// ---- measurement ----
const P = (c, name, out = new V3()) => c.ch.bones.get(name).getWorldPosition(out);
const sole = (c, S, out) => {
  // lowest of heel / ball / toe tip in world space
  const foot = c.ch.bones.get(S + 'Foot'), toe = c.ch.bones.get(S + 'ToeBase'), end = c.ch.bones.get(S + 'Toe_End');
  const heel = _w.set(0, -0.085, -0.07).applyMatrix4(foot.matrixWorld);
  const ball = new V3(0, -0.02, 0).applyMatrix4(toe.matrixWorld);
  const tip = new V3(0, -0.016, 0).applyMatrix4(end.matrixWorld);
  out.heel = heel.y; out.ball = ball; out.tip = tip.y; out.min = Math.min(heel.y, ball.y, tip.y);
  return out;
};
let stats;
function resetStats() {
  stats = a.stats = { n: 0, slideMax: 0, slideSum: 0, slideN: 0, sink: 0, hipsMin: 1e9, hipsMax: -1e9, kneeJump: 0, kneeDirJump: 0, gripMax: 0, gripSum: 0, sightMax: 0, sightSum: 0, sightRateMax: 0, prev: new Map() };
}
a.resetStats = resetStats;
const _a = new V3(), _b = new V3(), _c = new V3(), _n = new V3();
function sample(dt) {
  if (!a.chars.length || dt <= 0) return;
  const c = a.chars[0], A = c.anim, s = c.ch.root.scale.x;
  const st = stats; st.n++;
  const pv = st.prev;
  for (const S of ['Left', 'Right']) {
    const o = sole(c, S, {});
    st.sink = Math.min(st.sink, o.min);
    const key = S + 'ball', prev = pv.get(key);
    if (prev && o.ball.y < 0.012 * s && prev.y < 0.012 * s) {
      const sp = Math.hypot(o.ball.x - prev.x, o.ball.z - prev.z) / dt;
      st.slideMax = Math.max(st.slideMax, sp); st.slideSum += sp; st.slideN++;
    }
    pv.set(key, o.ball.clone());
    // knee flex and knee plane
    P(c, S + 'UpLeg', _a); P(c, S + 'Leg', _b); P(c, S + 'Foot', _c);
    const u = _b.clone().sub(_a).normalize(), l = _c.clone().sub(_b).normalize();
    const flex = Math.acos(THREE.MathUtils.clamp(u.dot(l), -1, 1));
    const nrm = _n.crossVectors(u, l);
    const kf = pv.get(S + 'flex');
    if (kf !== undefined) st.kneeJump = Math.max(st.kneeJump, Math.abs(flex - kf) / dt);
    pv.set(S + 'flex', flex);
    if (nrm.length() > 0.15) {
      nrm.normalize();
      const pn = pv.get(S + 'kn');
      if (pn) st.kneeDirJump = Math.max(st.kneeDirJump, Math.acos(THREE.MathUtils.clamp(pn.dot(nrm), -1, 1)) / dt);
      pv.set(S + 'kn', nrm.clone());
    }
  }
  const hy = P(c, 'Hips', _a).y;
  st.hipsMin = Math.min(st.hipsMin, hy); st.hipsMax = Math.max(st.hipsMax, hy);
  // support hand vs its anchor on the gun
  if (!A.reloading && A.hold) {
    const W = HA.GRIP_TUNING;
    const wr = (A.hold.long ? W.WRIST_L_LONG : W.WRIST_L_PISTOL);
    const tgt = _b.copy(A.hold.gripL).add(wr).applyMatrix4(A.mount.matrixWorld);
    const d = P(c, 'LeftHand', _c).distanceTo(tgt) / s;
    st.gripMax = Math.max(st.gripMax, d); st.gripSum += d;
  }
  // sight line: weapon +Z vs aim direction
  const q = A.mount.getWorldQuaternion(new THREE.Quaternion());
  const fwd = _b.set(0, 0, 1).applyQuaternion(q);
  const cp = Math.cos(A.aimPitch);
  const aim = _c.set(Math.sin(A.aimYaw) * cp, Math.sin(A.aimPitch), Math.cos(A.aimYaw) * cp);
  const dev = Math.acos(THREE.MathUtils.clamp(fwd.dot(aim), -1, 1)) / DEG;
  st.sightMax = Math.max(st.sightMax, dev); st.sightSum += dev;
  const pf = pv.get('fwd');
  if (pf) st.sightRateMax = Math.max(st.sightRateMax, Math.acos(THREE.MathUtils.clamp(pf.dot(fwd), -1, 1)) / DEG / dt);
  pv.set('fwd', fwd.clone());
}
a.report = () => {
  const st = stats;
  const r = {
    slideMax: +st.slideMax.toFixed(3), slideMean: +(st.slideSum / Math.max(1, st.slideN)).toFixed(4), contactSamples: st.slideN,
    sinkCm: +(st.sink * 100).toFixed(2), hips: [+st.hipsMin.toFixed(3), +st.hipsMax.toFixed(3)],
    kneeFlexRateMax: +(st.kneeJump / DEG).toFixed(0), kneeDirRateMax: +(st.kneeDirJump / DEG).toFixed(0),
    gripErrMaxCm: +(st.gripMax * 100).toFixed(2), gripErrMeanCm: +(st.gripSum / Math.max(1, st.n) * 100).toFixed(2),
    sightDevMaxDeg: +st.sightMax.toFixed(2), sightDevMeanDeg: +(st.sightSum / Math.max(1, st.n)).toFixed(2), sightRateMaxDegS: +st.sightRateMax.toFixed(0),
  };
  return r;
};

// ---- camera + rendering ----
const cam = gfx.camera;
const VIEWS = {
  side: { yaw: 90, pitch: 4, dist: 4.4, y: 0.85, fov: 30 },
  sideR: { yaw: -90, pitch: 4, dist: 4.4, y: 0.85, fov: 30 },
  front: { yaw: 0, pitch: 6, dist: 4.4, y: 0.85, fov: 30 },
  back: { yaw: 180, pitch: 10, dist: 4.4, y: 0.9, fov: 30 },
  q: { yaw: 40, pitch: 14, dist: 4.4, y: 0.85, fov: 30 },
  q2: { yaw: -140, pitch: 14, dist: 4.4, y: 0.85, fov: 30 },
  top: { yaw: 0, pitch: 80, dist: 4.6, y: 0.4, fov: 30 },
  close: { yaw: 30, pitch: 5, dist: 2.2, y: 1.2, fov: 30 },
  feet: { yaw: 60, pitch: 10, dist: 2.4, y: 0.35, fov: 30 },
  tps: { yaw: 180, pitch: 12, dist: 2.6, y: 1.45, fov: 50, side: -0.45 },
};
a.VIEWS = VIEWS;
const center = new V3();
function setCam(v, cx, cz, relYaw = 0) {
  const yaw = (v.yaw + relYaw) * DEG;
  cam.fov = v.fov; cam.aspect = gfx.renderer.domElement.width / gfx.renderer.domElement.height;
  cam.updateProjectionMatrix();
  const cp = Math.cos(v.pitch * DEG), sp = Math.sin(v.pitch * DEG);
  let x = cx, z = cz;
  if (v.side) { x += Math.cos(yaw) * v.side; z -= Math.sin(yaw) * v.side; }
  cam.position.set(x + Math.sin(yaw) * cp * v.dist, v.y + sp * v.dist, z + Math.cos(yaw) * cp * v.dist);
  cam.lookAt(x, v.y, z);
  cam.updateMatrixWorld();
}
a.render = (view = 'q') => {
  const c = a.chars[0];
  const v = typeof view === 'string' ? VIEWS[view] : view;
  const p = c ? c.anim.pos : center;
  setCam(v, p.x, p.z, v.rel && c ? c.yaw / DEG : 0);
  gfx.followShadow(new V3(p.x, 0, p.z));
  gfx.render(1 / 60, a.time);
  sheetCv.style.display = 'none';
};

const TRAIL = [
  ['LeftFoot', '#4af'], ['RightFoot', '#f64'], ['LeftLeg', '#8cf'], ['RightLeg', '#fa8'], ['Hips', '#ff4'], ['LeftToeBase', '#26d'], ['RightToeBase', '#c32'],
];
/**
 * Contact sheet: n frames, `every` seconds apart, for each view (rows = frames laid out in cols).
 * opts: { n, every, warm, views, cols, w, h, trails, title, dt, rel }
 */
a.sheet = (opts = {}) => {
  const n = opts.n ?? 12, every = opts.every ?? 1 / 12, views = opts.views || ['side'];
  const cw = opts.w ?? 200, chh = opts.h ?? 300, cols = opts.cols ?? n;
  const dt = opts.dt ?? 1 / 60;
  if (opts.warm) a.sim(opts.warm, dt);
  if (opts.reset !== false) resetStats();
  const rows = Math.ceil(n / cols) * views.length;
  sheetCv.width = cw * cols; sheetCv.height = chh * rows + 18;
  const g = sheetCv.getContext('2d');
  g.fillStyle = '#222'; g.fillRect(0, 0, sheetCv.width, sheetCv.height);
  const hist = [];
  const c = a.chars[0];
  const rec = () => hist.push(TRAIL.map(([b]) => P(c, b, new V3())));
  rec();
  const canvas = gfx.renderer.domElement;
  for (let i = 0; i < n; i++) {
    if (i > 0) { const steps = Math.max(1, Math.round(every / dt)); for (let k = 0; k < steps; k++) { a.step(dt); rec(); } }
    views.forEach((vn, vi) => {
      const v = typeof vn === 'string' ? VIEWS[vn] : vn;
      const p = c.anim.pos;
      setCam(v, p.x, p.z, opts.rel ? c.yaw / DEG : 0);
      cam.position.y += p.y; cam.updateMatrixWorld();
      gfx.followShadow(new V3(p.x, p.y, p.z));
      gfx.render(1 / 60, a.time);
      const ch = canvas.height, cwSrc = ch * cw / chh;
      const sx = (canvas.width - cwSrc) / 2;
      const col = i % cols, row = Math.floor(i / cols) * views.length + vi;
      const ox = col * cw, oy = row * chh + 18;
      g.drawImage(canvas, sx, 0, cwSrc, ch, ox, oy, cw, chh);
      if (opts.trails !== false) {
        const proj = (w) => { const q = w.clone().project(cam); return [ox + ((q.x * 0.5 + 0.5) * canvas.width - sx) / cwSrc * cw, oy + (1 - (q.y * 0.5 + 0.5)) * chh]; };
        TRAIL.forEach(([, col2], ti) => {
          g.strokeStyle = col2; g.lineWidth = 1.2; g.globalAlpha = 0.85; g.beginPath();
          const from = Math.max(0, hist.length - (opts.trailLen ?? 90));
          for (let h = from; h < hist.length; h++) { const [x, y] = proj(hist[h][ti]); if (h === from) g.moveTo(x, y); else g.lineTo(x, y); }
          g.stroke(); g.globalAlpha = 1;
        });
      }
      g.fillStyle = '#ddd'; g.font = '11px monospace';
      g.fillText(`${(a.time).toFixed(2)}s`, ox + 4, oy + 12);
      g.strokeStyle = '#000'; g.strokeRect(ox, oy, cw, chh);
    });
  }
  g.fillStyle = '#fff'; g.font = '13px monospace';
  g.fillText(opts.title || '', 6, 13);
  sheetCv.style.display = 'block';
  const k = Math.min(1, window.innerWidth / sheetCv.width, window.innerHeight / sheetCv.height);
  sheetCv.style.width = sheetCv.width * k + 'px'; sheetCv.style.height = sheetCv.height * k + 'px';
  return a.report();
};
// per-frame trace of one foot: state, phase, ankle / heel / ball height, ball speed, knee flex
a.trace = (fi = 0, frames = 60, dt = 1 / 60) => {
  const c = a.chars[0], A = c.anim, S = fi === 0 ? 'Left' : 'Right';
  const rows = []; let prev = null, pk = null;
  for (let i = 0; i < frames; i++) {
    a.step(dt);
    const f = A.feet[fi];
    const o = sole(c, S, {});
    const sp = prev ? Math.hypot(o.ball.x - prev.x, o.ball.z - prev.z) / dt : 0; prev = o.ball.clone();
    P(c, S + 'UpLeg', _a); P(c, S + 'Leg', _b); P(c, S + 'Foot', _c);
    const k = Math.acos(THREE.MathUtils.clamp(_b.clone().sub(_a).normalize().dot(_c.clone().sub(_b).normalize()), -1, 1)) / DEG;
    rows.push([i, f.planted ? 'P' : f.mode[0] + f.u.toFixed(2), (A.php ?? 0).toFixed(3), _c.y.toFixed(3), o.heel.toFixed(3), o.ball.y.toFixed(3), sp.toFixed(2), k.toFixed(0), pk === null ? 0 : (k - pk).toFixed(1)].join(' '));
    pk = k;
  }
  return 'i st ph ankY heelY ballY ballSp knee dKnee\n' + rows.join('\n');
};
// top-down footprint plot: every `every` s the soles of both feet (heel -> toe), the pelvis and the
// body facing; planted feet drawn solid. Scale: px per metre.
a.feetPlot = (opts = {}) => {
  const n = opts.n ?? 40, every = opts.every ?? 0.05, dt = 1 / 60, W = opts.w ?? 760, H = opts.h ?? 560, k = opts.scale ?? 160;
  if (opts.warm) a.sim(opts.warm, dt);
  const c = a.chars[0], A = c.anim;
  sheetCv.width = W; sheetCv.height = H;
  const g = sheetCv.getContext('2d');
  g.fillStyle = '#1c1f24'; g.fillRect(0, 0, W, H);
  const o = A.pos.clone();
  const px = (p) => [W / 2 + (p.x - o.x) * k * (opts.flip ? -1 : 1) - (opts.ox ?? 0) * k, H / 2 - (p.z - o.z) * k + (opts.oz ?? 0) * k];
  g.strokeStyle = '#333'; g.lineWidth = 1;
  for (let x = -5; x <= 5; x += 0.25) { g.beginPath(); const [ax] = px({ x: o.x + x, z: 0 }); g.moveTo(ax, 0); g.lineTo(ax, H); g.stroke(); }
  for (let z = -5; z <= 5; z += 0.25) { g.beginPath(); const [, ay] = px({ x: 0, z: o.z + z }); g.moveTo(0, ay); g.lineTo(W, ay); g.stroke(); }
  resetStats();
  for (let i = 0; i < n; i++) {
    const steps = Math.max(1, Math.round(every / dt));
    for (let s2 = 0; s2 < steps; s2++) a.step(dt);
    const al = 0.25 + 0.75 * (i / n);
    ['Left', 'Right'].forEach((S, fi) => {
      const foot = c.ch.bones.get(S + 'Foot'), end = c.ch.bones.get(S + 'Toe_End');
      const heel = new V3(0, -0.085, -0.07).applyMatrix4(foot.matrixWorld), tip = new V3(0, 0, 0).applyMatrix4(end.matrixWorld);
      const f = A.feet ? A.feet[fi] : null;
      const planted = f ? f.planted : heel.y < 0.02;
      g.strokeStyle = fi === 0 ? `rgba(80,170,255,${al})` : `rgba(255,110,70,${al})`;
      g.lineWidth = planted ? 4 : 1;
      const [x1, y1] = px(heel), [x2, y2] = px(tip);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
    });
    const hp = P(c, 'Hips', new V3());
    const [hx, hy] = px(hp);
    g.fillStyle = `rgba(255,255,90,${al})`; g.fillRect(hx - 2, hy - 2, 4, 4);
    if (i % 5 === 0) {
      g.strokeStyle = `rgba(255,255,255,${al})`; g.lineWidth = 1;
      g.beginPath(); g.moveTo(hx, hy); g.lineTo(hx + Math.sin(A.yaw) * 30 * (opts.flip ? -1 : 1), hy - Math.cos(A.yaw) * 30); g.stroke();
    }
  }
  g.fillStyle = '#fff'; g.font = '13px monospace'; g.fillText(opts.title || '', 6, 14);
  sheetCv.style.display = 'block';
  sheetCv.style.width = Math.min(window.innerWidth, W) + 'px';
  sheetCv.style.height = (H * Math.min(1, window.innerWidth / W)) + 'px';
  return a.report();
};
// list the frames where a sole goes under the floor or a foot on the floor slides
a.scan = (n = 150, warm = 0, dt = 1 / 60) => {
  if (warm) a.sim(warm, dt);
  const c = a.chars[0], A = c.anim, out = [], prev = [null, null];
  let maxRise = 0;
  for (let i = 0; i < n; i++) {
    a.step(dt);
    ['Left', 'Right'].forEach((S, fi) => {
      const f = A.feet[fi];
      maxRise = Math.max(maxRise, f.rise || 0);
      const o = sole(c, S, {});
      const sp = prev[fi] && o.ball.y < 0.012 && prev[fi].y < 0.012 ? Math.hypot(o.ball.x - prev[fi].x, o.ball.z - prev[fi].z) / dt : 0;
      prev[fi] = o.ball.clone();
      if (o.min < -0.008 || sp > 0.3) out.push(`${i} t=${a.time.toFixed(2)} ${S} ${f.planted ? 'P' : f.mode + f.u.toFixed(2)} min=${o.min.toFixed(3)} heel=${o.heel.toFixed(3)} ball=${o.ball.y.toFixed(3)} tip=${o.tip.toFixed(3)} sp=${sp.toFixed(2)} pitch=${f.pitch.toFixed(2)} rise=${(f.rise || 0).toFixed(2)}`);
    });
  }
  return `maxRise ${maxRise.toFixed(2)}, ${out.length} issues\n` + out.slice(0, 30).join('\n');
};
// the current pose from several cameras side by side (no stepping); views: names or view objects
a.poses = (views = ['side', 'front', 'q'], opts = {}) => {
  const cw = opts.w ?? 360, chh = opts.h ?? 520, cols = opts.cols ?? views.length;
  const rows = Math.ceil(views.length / cols);
  sheetCv.width = cw * cols; sheetCv.height = chh * rows;
  const g = sheetCv.getContext('2d'), canvas = gfx.renderer.domElement, c = a.chars[0];
  views.forEach((vn, i) => {
    const v = typeof vn === 'string' ? VIEWS[vn] : vn;
    const p = c.anim.pos;
    setCam(v, p.x, p.z, opts.rel ? c.yaw / DEG : 0);
    cam.position.y += p.y; cam.updateMatrixWorld();
    gfx.followShadow(new V3(p.x, p.y, p.z));
    gfx.render(1 / 60, a.time);
    const ch = canvas.height, cwSrc = ch * cw / chh, sx = (canvas.width - cwSrc) / 2;
    g.drawImage(canvas, sx, 0, cwSrc, ch, (i % cols) * cw, Math.floor(i / cols) * chh, cw, chh);
    g.fillStyle = '#fff'; g.font = '12px monospace'; g.fillText(typeof vn === 'string' ? vn : '', (i % cols) * cw + 4, Math.floor(i / cols) * chh + 14);
  });
  g.fillStyle = '#ff8'; g.font = '13px monospace'; g.fillText(opts.title || '', 6, chh * rows - 6);
  sheetCv.style.display = 'block';
  const k = Math.min(1, window.innerWidth / sheetCv.width, window.innerHeight / sheetCv.height);
  sheetCv.style.width = sheetCv.width * k + 'px'; sheetCv.style.height = sheetCv.height * k + 'px';
};
a.hideSheet = () => { sheetCv.style.display = 'none'; };
a.ready = true;
a.reloads = 0;
// hot-swap the animator without rebuilding the (slow) character assets
a.reloadAnim = async () => {
  HA = await import(/* @vite-ignore */ '/src/humananim.js?t=' + Date.now());
  if (HA.loadMocap) await HA.loadMocap();
  a.reloads++;
  a.setup(a.lastSetup || {});
  return a.reloads;
};
// ---- live mode + control panel -------------------------------------------------------------------
a.live = false; a.view = 'q';
const slideHist = [];
let slideNow = 0;
const prevBall = [null, null];
function liveSlide(dt) {
  const c = a.chars[0];
  if (!c) return;
  let m = 0;
  ['Left', 'Right'].forEach((S, i) => {
    const o = sole(c, S, {});
    const f = c.anim.feet[i];
    if (prevBall[i] && f.planted && prevBall[i].planted) m = Math.max(m, Math.hypot(o.ball.x - prevBall[i].x, o.ball.z - prevBall[i].z) / dt);
    prevBall[i] = { x: o.ball.x, z: o.ball.z, planted: f.planted };
  });
  slideHist.push(m); if (slideHist.length > 60) slideHist.shift();
  slideNow = Math.max(...slideHist);
}
let lastT = performance.now();
function loop() {
  requestAnimationFrame(loop);
  const now = performance.now(), rdt = Math.min(0.05, (now - lastT) / 1000); lastT = now;
  if (!a.live || !a.chars.length) return;
  const dt = rdt * a.timeScale;
  if (dt > 0) { a.step(dt); liveSlide(dt); }
  const v = typeof a.view === 'string' ? VIEWS[a.view] : a.view;
  const c = a.chars[0], p = c.anim.pos;
  setCam(v, p.x, p.z, v.rel !== false && (a.view === 'tps' || v.rel) ? c.yaw / DEG : 0);
  if (v.yOff !== false) { cam.position.y += p.y; cam.updateMatrixWorld(); }
  gfx.followShadow(new V3(p.x, p.y, p.z));
  gfx.render(rdt, a.time);
  const A = c.anim;
  info.textContent = `foot slide (planted, max 1 s): ${slideNow.toFixed(3)} m/s ${slideNow < 0.05 ? 'OK' : 'SLIDING'}\nspeed ${c.speed.toFixed(2)}  y ${p.y.toFixed(2)}  ${A.acting || ''} ${A.stunned ? 'stunned' : ''}`;
}
requestAnimationFrame(loop);

function panel() {
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;right:8px;top:8px;z-index:4;background:rgba(20,22,26,.86);color:#ddd;font:11px ui-monospace,monospace;padding:6px 8px;border-radius:6px;width:250px;max-height:96vh;overflow:auto';
  const I = a.inp;
  const row = (html) => { const d = document.createElement('div'); d.style.margin = '3px 0'; d.innerHTML = html; el.appendChild(d); return d; };
  const slider = (key, lo, hi, step, label = key) => {
    const d = row(`<label style="display:flex;gap:4px;align-items:center"><span style="width:58px">${label}</span><input type="range" min="${lo}" max="${hi}" step="${step}" value="${I[key]}" style="flex:1"><span style="width:34px;text-align:right">${I[key]}</span></label>`);
    const inp = d.querySelector('input'), out = d.querySelectorAll('span')[1];
    inp.oninput = () => { I[key] = +inp.value; out.textContent = inp.value; };
  };
  const btns = (list) => { const d = row(''); for (const [label, fn] of list) { const b = document.createElement('button'); b.textContent = label; b.style.cssText = 'margin:1px;font:11px monospace;padding:2px 5px'; b.onclick = fn; d.appendChild(b); } };
  btns([['live ▶/❚❚', () => { a.live = !a.live; a.hideSheet(); }], ['slow ×0.25', () => { a.timeScale = a.timeScale === 1 ? 0.25 : 1; }], ['stairs', () => { a.setStairs(!a.stairs); a.setup(a.lastSetup || {}); }]]);
  btns([['player rifle', () => a.setup({ weapon: 'rifle' })], ['pistol', () => a.setup({ weapon: 'pistol' })], ['shotgun', () => a.setup({ weapon: 'shotgun' })], ['enemy', () => a.setup({ weapon: 'rifle', look: 'enemy' })]]);
  btns([['walk 3.3', () => { I.speed = 3.3; }], ['sprint 5.9', () => { I.speed = 5.9; I.ready = 0; }], ['crouch 1.7', () => { I.speed = 1.7; I.crouch = 1; }], ['ADS 2.0', () => { I.speed = 2; I.ready = 1; I.ads = 1; }], ['stop', () => { I.speed = 0; }]]);
  slider('speed', 0, 6.5, 0.1); slider('dir', -180, 180, 5, 'dir°'); slider('turn', -240, 240, 10, 'turn°/s'); slider('aimPitch', -70, 70, 1, 'pitch°'); slider('aimYaw', -80, 80, 1, 'aimYaw°');
  slider('crouch', 0, 1, 0.05); slider('lean', -1, 1, 0.05); slider('ready', 0, 1, 0.05); slider('ads', 0, 1, 0.05); slider('obstruct', 0, 1, 0.05); slider('holster', 0, 1, 0.05); slider('accel', 0, 20, 1, 'accel');
  btns([['relaxed', () => { I.posture = 'relaxed'; I.ready = 0; }], ['ready', () => { I.posture = 'ready'; I.ready = 0; }], ['aim', () => { I.posture = 'aim'; I.ready = 1; }], ['none', () => { I.posture = null; }]]);
  btns([['stun', () => a.act('stun', 4)], ['startle', () => a.act('startle')], ['throw', () => a.act('throw')], ['melee', () => a.act('melee')], ['reload', () => a.act('reload')], ['fire', () => a.act('fire')], ['jump', () => a.jump()], ['hit', () => a.chars.forEach((c) => c.anim.hit(new V3(1, 0, 0.3), 1))]]);
  btns(['q', 'side', 'front', 'back', 'top', 'tps', 'feet', 'close'].map((v) => [v, () => { a.view = v; }]));
  document.body.appendChild(el);
  a.panel = (on) => { el.style.display = on ? 'block' : 'none'; };
  window.addEventListener('keydown', (e) => { if (e.key === 'h') a.panel(el.style.display === 'none'); });
}
panel();
a.setup({ weapon: 'rifle' });
a.render('q');
