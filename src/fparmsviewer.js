// First-person arms viewer (viewer.html?arms). Runs the real Weapon (arms, IK, choreography) with a
// stand-in player in a small room, stepped by hand so every state can be scrubbed and inspected.
// Console API (window.__v):
//   kind('rifle'|'pistol'|'shotgun')      switch instantly
//   step(sec = 1/60, dt = 1/60)           advance the simulation, then render
//   at(fn, sec)                           call fn(weapon) then step
//   reload(), ads(on), fire(n, gap), throw(kind), melee(), mode(), sprint(on), crouch(on), lean(v), obstruct(v)
//   walk(speed)                           fake movement (bob / sway)
//   look(dx, dy)                          fake mouse look velocity (rad/s) for sway
//   free(yaw, pitch, dist, tx, ty, tz, fov) inspect from a free camera (null: back to the eye)
//   reloadScrub(t)                        restart the reload and show it at t seconds
//   wall(dist)                            put the test wall dist metres in front (null: far)
//   render()
import * as THREE from 'three';
import { Gfx } from './gfx.js';
import { Fx } from './fx.js';
import { Weapon } from './weapon.js';
import { buildMaterials } from './gunmodel.js';

const info = document.getElementById('info');
const canvas = document.getElementById('game');
const gfx = new Gfx(canvas);
gfx.adaptive = false;
const scene = gfx.scene;
const cam = gfx.camera;

// ---- a small room ----------------------------------------------------------------------------------
const wallMat = new THREE.MeshStandardMaterial({ color: 0xb9b2a6, roughness: 0.88 });
const floorMat = new THREE.MeshStandardMaterial({ color: 0x6b5e50, roughness: 0.75 });
const room = new THREE.Group();
const box = (w, h, d, x, y, z, m) => {
  const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  b.position.set(x, y, z);
  b.receiveShadow = true;
  b.castShadow = true;
  room.add(b);
  return b;
};
box(8, 0.1, 8, 0, -0.05, 0, floorMat);
box(8, 0.1, 8, 0, 2.6, 0, wallMat);
const back = box(8, 2.6, 0.1, 0, 1.3, -4, wallMat);
box(0.1, 2.6, 8, -4, 1.3, 0, wallMat);
box(0.1, 2.6, 8, 4, 1.3, 0, wallMat);
box(8, 2.6, 0.1, 0, 1.3, 4, wallMat);
const testWall = box(3, 2.6, 0.1, 0, 1.3, -30, wallMat);
const crate = box(0.6, 0.8, 0.6, 1.2, 0.4, -2.2, new THREE.MeshStandardMaterial({ color: 0x5a4a32, roughness: 0.8 }));
void back;
void crate;
scene.add(room);
const lamp = new THREE.PointLight(0xffd9a8, 8, 9, 1.2);
lamp.position.set(0.6, 2.2, -0.8);
scene.add(lamp);

// ---- stand-in player ----------------------------------------------------------------------------
const player = {
  pos: new THREE.Vector3(0, 0, 0), vel: new THREE.Vector3(), eye: new THREE.Vector3(0, 1.62, 0),
  yaw: 0, pitch: 0, lookDX: 0, lookDY: 0, bobPhase: 0, bobAmp: 0, landKick: 0, crouch: 0, speed: 0,
  onGround: true, sprinting: false, ads: 0, lean: 0, tp: 0, locked: false, blockSprint: 0, shake: 0, fovKick: 0,
  recoilPitch: 0, recoilYaw: 0, rpv: 0, ryv: 0,
  addRecoil(p, y) { this.rpv += p; this.ryv += y; },
};
const fx = new Fx(gfx);
const debris = { ejectCasing() {}, dropMag() {} };
const M = buildMaterials();
const weapon = new Weapon({ gfx, player, fx, debris, audio: null, hud: null, onShot: () => null, materials: M });
const v = (window.__v = { gfx, THREE, weapon, player, cam, fx, time: 0, walkSpeed: 0, lookX: 0, lookY: 0 });

let freeCam = null;
const eye = new THREE.Object3D();
scene.add(eye);

function placeEye() {
  const p = player;
  const eh = THREE.MathUtils.lerp(1.62, 1.05, p.crouch);
  cam.position.set(p.pos.x, eh + p.landKick, p.pos.z);
  cam.rotation.set(p.pitch + p.recoilPitch, p.yaw + p.recoilYaw, -p.lean * 0.17, 'YXZ');
  if (p.lean) cam.position.x += p.lean * 0.35;
  p.eye.copy(cam.position);
  const fov = 74 * (1 - p.ads * 0.27);
  cam.fov = fov;
  cam.aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld(true);
}

v.simulate = (dt) => {
  const p = player;
  v.time += dt;
  // fake locomotion
  const sp = v.walkSpeed;
  p.speed = sp;
  p.vel.set(0, 0, -sp);
  p.bobAmp += (Math.min(1, sp / 3.3) - p.bobAmp) * (1 - Math.exp(-dt * 8));
  if (sp > 0.2) p.bobPhase += dt * (4.6 + sp * 1.45);
  p.lookDX = v.lookX;
  p.lookDY = v.lookY;
  p.rpv += (-p.recoilPitch * 62 - p.rpv * 11.5) * dt;
  p.recoilPitch += p.rpv * dt;
  p.ryv += (-p.recoilYaw * 62 - p.ryv * 11.5) * dt;
  p.recoilYaw += p.ryv * dt;
  p.shake *= Math.exp(-dt * 9);
  placeEye();
  weapon.update(dt, dt);
  fx.update(dt, dt);
};

v.render = () => {
  if (freeCam) {
    // the viewmodel stays where the eye is; the render camera orbits it
    placeEye();
    const rig = weapon.rig;
    eye.position.copy(cam.position);
    eye.quaternion.copy(cam.quaternion);
    eye.updateMatrixWorld(true);
    if (rig.parent !== eye) eye.add(rig);
    const f = freeCam;
    const D = Math.PI / 180;
    const tgt = new THREE.Vector3(f.tx, f.ty, f.tz).applyMatrix4(eye.matrixWorld);
    const off = new THREE.Vector3(Math.sin(f.yaw * D) * Math.cos(f.pitch * D), Math.sin(f.pitch * D), Math.cos(f.yaw * D) * Math.cos(f.pitch * D)).multiplyScalar(f.dist);
    off.applyQuaternion(eye.quaternion);
    cam.position.copy(tgt).add(off);
    cam.up.set(0, 1, 0).applyQuaternion(eye.quaternion);
    cam.lookAt(tgt);
    cam.fov = f.fov;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
  } else if (weapon.rig.parent !== cam) {
    cam.add(weapon.rig);
    cam.up.set(0, 1, 0);
  }
  gfx.followShadow(new THREE.Vector3(0, 0, 0));
  gfx.render(1 / 60, v.time);
  info.textContent = `${weapon.kind}  reloadT ${weapon.reloadT.toFixed(2)} ${weapon.reloadPhase}  ads ${weapon.ads.toFixed(2)}  sw ${weapon.switching.toFixed(2)}  tris ${weapon.arms.triangles}`;
  return 'ok';
};

v.step = (sec = 1 / 60, dt = 1 / 60) => {
  const n = Math.max(1, Math.round(sec / dt));
  for (let i = 0; i < n; i++) v.simulate(dt);
  return v.render();
};
v.at = (fn, sec = 0) => {
  fn(weapon);
  return v.step(sec);
};
v.kind = (k) => {
  weapon.enabled = true;
  if (weapon.reloadT >= 0) weapon._cancelReload();
  weapon._equip(k);
  weapon.switching = 0;
  weapon._switchPhase = 0;
  return v.step(0.5);
};
v.switchTo = (k) => { weapon.switchTo(k); return v.step(1 / 60); };
v.reload = () => { weapon.startReload(); return v.step(1 / 60); };
v.ads = (on = true) => { weapon.adsHeld = on; return v.step(0.4); };
v.fire = (n = 1, gap = 0.1) => {
  for (let i = 0; i < n; i++) {
    weapon.setTrigger(true);
    v.step(1 / 60);
    weapon.setTrigger(false);
    if (i < n - 1) v.step(gap);
  }
  return v.render();
};
v.throw = (kind = 'frag') => { v.thrown = null; const pr = weapon.playThrow(kind); if (pr) pr.then((i) => (v.thrown = i)); return v.step(1 / 60); };
v.melee = () => { v.hit = null; const pr = weapon.playMelee(); if (pr) pr.then((i) => (v.hit = i)); return v.step(1 / 60); };
v.mode = () => { weapon.toggleMode(); return v.step(1 / 60); };
v.sprint = (on = true) => { player.sprinting = on; v.walkSpeed = on ? 5.9 : 0; return v.step(0.6); };
v.walk = (s = 3.3) => { v.walkSpeed = s; return v.step(0.3); };
v.crouch = (c = 1) => { player.crouch = c; return v.step(0.05); };
v.lean = (l = 1) => { player.lean = l; return v.step(0.4); };
v.look = (dx = 0, dy = 0) => { v.lookX = dx; v.lookY = dy; return v.step(0.25); };
v.obstruct = (o = 1) => { weapon.obstruct = o; return v.step(0.5); };
v.wall = (d = null) => {
  testWall.position.z = d == null ? -30 : -d - 0.05;
  weapon.wallDist = d;
  return v.step(1 / 60);
};
v.free = (yaw = 120, pitch = 10, dist = 0.5, tx = 0.0, ty = -0.12, tz = -0.25, fov = 50) => {
  freeCam = yaw === null ? null : { yaw, pitch, dist, tx, ty, tz, fov };
  return v.render();
};
v.reloadScrub = (t, empty = false) => {
  if (weapon.reloadT >= 0) weapon._cancelReload();
  const s = weapon.slot;
  if (empty) { s.mag = 0; s.chambered = false; s.boltLocked = true; }
  else { s.mag = Math.max(0, s.def.magSize - 5); s.chambered = true; s.boltLocked = false; }
  s.magOut = false;
  if (s.parts.mag) s.parts.mag.visible = true;
  v.step(0.3);
  weapon.startReload();
  return v.step(t);
};
v.reset = () => {
  Object.assign(player, { lean: 0, crouch: 0, sprinting: false });
  v.walkSpeed = 0; v.lookX = 0; v.lookY = 0;
  weapon.adsHeld = false; weapon.obstruct = 0; weapon.wallDist = null;
  freeCam = null;
  return v.step(0.6);
};
// magnifier
const ov = document.createElement('canvas');
ov.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;display:none';
document.body.appendChild(ov);
v.zoom = (x0, y0, x1, y1) => {
  if (x0 == null) { ov.style.display = 'none'; return 'off'; }
  v.render();
  const sc = canvas.width / canvas.clientWidth;
  ov.width = canvas.clientWidth; ov.height = canvas.clientHeight;
  const g = ov.getContext('2d');
  const w = x1 - x0, h = y1 - y0;
  const k = Math.min(ov.width / w, ov.height / h);
  g.fillStyle = '#000'; g.fillRect(0, 0, ov.width, ov.height);
  g.drawImage(canvas, x0 * sc, y0 * sc, w * sc, h * sc, 0, 0, w * k, h * k);
  ov.style.display = 'block';
  return 'zoom';
};
// contact sheet of states: list of functions that set the state up (each followed by a render)
v.sheet = (fns, cols = Math.ceil(Math.sqrt(fns.length))) => {
  const rows = Math.ceil(fns.length / cols);
  ov.width = canvas.clientWidth; ov.height = canvas.clientHeight;
  const g = ov.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, ov.width, ov.height);
  const tw = ov.width / cols, th = ov.height / rows;
  fns.forEach((fn, i) => {
    ov.style.display = 'none';
    fn(v);
    v.render();
    g.drawImage(canvas, 0, 0, canvas.width, canvas.height, (i % cols) * tw, Math.floor(i / cols) * th, tw, th);
    g.fillStyle = '#fff'; g.font = '12px monospace';
    g.fillText(String(i), (i % cols) * tw + 4, Math.floor(i / cols) * th + 14);
  });
  ov.style.display = 'block';
  return 'sheet';
};
v.unsheet = () => { ov.style.display = 'none'; return 'ok'; };
v.live = false;
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (v.live) { v.simulate(dt); v.render(); }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
v.step(0.5);
v.ready = true;
