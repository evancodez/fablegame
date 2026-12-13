// Development viewer for the Depot (depot.html). Drivable synchronously from the console:
//   __d.eye(x, z, yawDeg, pitchDeg, fov, y)   stand at (x, z) (feet at y - 1.65) looking along yaw (0 = -Z, 90 = -X)
//   __d.cam(x, y, z, tx, ty, tz, fov)         free camera
//   __d.top(cx, cz, height, roof)             plan view from above
//   __d.step(n)                               n physics ticks (1/60 s) with doors / roller doors
//   __d.door(id, open, awayX, awayZ)          hinged door or roller door
//   __d.light(id, on) / __d.lamps(on)         one lamp / every lamp
//   __d.budget(n)                             keep only the n nearest lamps visible (as the game does; 0 = off)
//   __d.night(preset)                         'night' | 'dusk' | 'day'
//   __d.check()                               settle + 3 s of simulation, then depot.selfCheck() + furnish stats
//   __d.shoot(x, y, z, dx, dy, dz, n)         bullet marks where rays hit
// Free camera when the tab is in front: click, WASD + drag, Q/E down/up, R roof, L lamps.
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Gfx } from './gfx.js';
import { Physics } from './physics.js';
import { SurfaceFx } from './surfacefx.js';
import { Props } from './props.js';
import { Depot, applyDepotNight } from './depot.js';
import { furnishDepot } from './depotfurnish.js';

const info = document.getElementById('info');
await RAPIER.init();
const canvas = document.getElementById('game');
const gfx = new Gfx(canvas);
gfx.adaptive = false;
const physics = new Physics(RAPIER);
const uTime = { value: 0 };
const surfaceFx = new SurfaceFx(gfx.noiseTex, uTime);
const props = new Props({ gfx, physics, RAPIER, surfaceFx });
const depot = new Depot({ gfx, physics, RAPIER, props, surfaceFx });
const q = new URLSearchParams(location.search);
const seed = Number(q.get('seed') || 1);
const t0 = performance.now();
depot.build(seed);
const buildMs = performance.now() - t0;
const t1 = performance.now();
const furn = furnishDepot(depot, props, { seed });
const furnMs = performance.now() - t1;
let night = applyDepotNight(gfx, q.get('env') || depot.env.preset);

{
  const sc = gfx.sun.shadow.camera, s = 34;
  sc.left = -s; sc.right = s; sc.top = s; sc.bottom = -s;
  sc.updateProjectionMatrix();
  gfx.followShadow({ x: 0, z: 0 });
}
const cam = gfx.camera;
const d = (window.__d = { gfx, physics, props, depot, furn, THREE, RAPIER, time: 0, buildMs, furnMs, budgetN: 8 });
let BASE_HEMI = gfx.hemi.intensity, BASE_ENV = gfx.scene.environmentIntensity, BASE_EXP = gfx.exposure;
d.night = (preset) => {
  night.restore();
  night = preset === 'day' ? { restore() {}, applied: null } : applyDepotNight(gfx, preset);
  BASE_HEMI = gfx.hemi.intensity;
  BASE_ENV = gfx.scene.environmentIntensity;
  BASE_EXP = gfx.exposure;
  return d.render();
};
// what mission.js does with the map's ambient / indoor values, and its light budget
const allLamps = () => [...depot.lights.map((l) => l.light), ...furn.lamps.map((l) => l.light).filter(Boolean)];
d.applyAmbient = () => {
  const amb = 1 + (Math.min(1, Math.max(0.04, depot.ambient)) - 1) * 0.5;
  gfx.scene.environmentIntensity = BASE_ENV * amb;
  gfx.hemi.intensity = BASE_HEMI * amb;
  gfx.exposure = BASE_EXP * (1 + 0.15 * depot.indoor);
  if (d.budgetN > 0) {
    const p = cam.position;
    const ls = allLamps().map((l) => ({ l, d: l.getWorldPosition(new THREE.Vector3()).distanceToSquared(p) })).sort((a, b) => a.d - b.d);
    ls.forEach((e, i) => (e.l.visible = i < d.budgetN));
  } else for (const l of allLamps()) l.visible = true;
};
d.budget = (n) => {
  d.budgetN = n;
  return d.render();
};
d.render = (settle = true) => {
  if (settle) for (let i = 0; i < 90; i++) depot.update(1 / 30, cam.position);
  else depot.update(1 / 60, cam.position);
  d.applyAmbient();
  props.update(1 / 60);
  d.time += 1 / 60;
  uTime.value = d.time;
  if (settle) gfx._sunAdapt = undefined;
  cam.updateMatrixWorld();
  gfx.renderer.info.autoReset = false;
  gfx.renderer.info.reset();
  gfx.render(settle ? 10 : 1 / 60, d.time);
  const r = gfx.renderer.info;
  return { calls: r.render.calls, tris: r.render.triangles, indoor: +depot.indoor.toFixed(2), ambient: +depot.ambient.toFixed(2), room: (depot.roomAt(cam.position.x, cam.position.z, cam.position.y - 1.65) || {}).id };
};
d.cam = (x, y, z, tx, ty, tz, fov = 74) => {
  cam.fov = fov;
  cam.updateProjectionMatrix();
  cam.up.set(0, 1, 0);
  cam.position.set(x, y, z);
  cam.lookAt(tx, ty, tz);
  return d.render();
};
d.eye = (x, z, yaw = 0, pitch = 0, fov = 74, y = 1.65) => {
  const a = (yaw * Math.PI) / 180, p = (pitch * Math.PI) / 180;
  return d.cam(x, y, z, x - Math.sin(a) * Math.cos(p) * 5, y + Math.sin(p) * 5, z - Math.cos(a) * Math.cos(p) * 5, fov);
};
d.top = (cx = 0, cz = 0, height = 70, roof = false) => {
  depot.setRoofVisible(roof);
  cam.fov = 45;
  cam.updateProjectionMatrix();
  cam.position.set(cx, height, cz);
  cam.up.set(0, 0, -1);
  cam.lookAt(cx, 0, cz);
  const r = d.render();
  cam.up.set(0, 1, 0);
  return r;
};
// send what was just rendered to a local receiver (call right after a render, same script)
d.shot = (name, width = 800, port = 8812) => {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = Math.round((width * canvas.height) / canvas.width);
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  return fetch(`http://127.0.0.1:${port}/${name}.jpg`, { method: 'POST', body: c.toDataURL('image/jpeg', 0.85) }).then(() => name, () => 'no receiver');
};
// several views in one go: [[name, x, z, yaw, pitch, y?], ...]
d.views = async (list) => {
  const out = [];
  for (const [name, x, z, yaw, pitch = 0, y = 1.65] of list) {
    const r = d.eye(x, z, yaw, pitch, 74, y);
    out.push(name + ' ' + JSON.stringify(r) + ' ' + (await d.shot(name)));
  }
  return out;
};
d.roof = (v) => {
  depot.setRoofVisible(v);
  return d.render();
};
d.step = (n = 60) => {
  for (let i = 0; i < n; i++) {
    physics.world.timestep = 1 / 60;
    physics.world.step();
    depot.update(1 / 60, cam.position);
    props.update(1 / 60);
  }
  return d.render(false);
};
d.doorOf = (id) => depot.doors.find((x) => x.id === id);
d.door = (id, open, ax, az) => {
  const x = d.doorOf(id);
  x.setOpen(open, ax !== undefined ? { x: ax, z: az } : undefined);
  return { angle: x.angle, target: x.target, mode: x.mode };
};
d.light = (id, on) => {
  depot.lights.find((l) => l.id === id).setOn(on);
  return d.render();
};
d.lamps = (on) => {
  for (const l of depot.lights) l.setOn(on);
  return d.render();
};
d.shoot = (x, y, z, dx, dy, dz, n = 1) => {
  const out = [];
  for (let i = 0; i < n; i++) {
    const dir = new THREE.Vector3(dx, dy, dz).normalize();
    const hit = props.raycast(new THREE.Vector3(x, y, z), dir, 80);
    if (!hit) continue;
    if (hit.prop.surface) hit.prop.surface.addImpact(hit.point, hit.normal, 0.012);
    out.push(hit.prop.kind + ':' + hit.t.toFixed(2));
  }
  return out;
};
// settle (already done by build / furnish), record homes, simulate 3 s, check
d.check = (seconds = 3) => {
  const home = new Map();
  for (const p of props.props) {
    if (!p.dynamic) continue;
    const t = p.body.translation();
    const r = depot.roomAt(t.x, t.z, t.y);
    home.set(p, { x: t.x, y: t.y, z: t.z, room: r && r.id });
  }
  for (const p of props.props) if (p.dynamic) p.body.wakeUp();
  const n = Math.round(seconds * 60);
  for (let i = 0; i < n; i++) {
    physics.world.timestep = 1 / 60;
    physics.world.step();
    depot.update(1 / 60, cam.position);
    props.update(1 / 60);
  }
  const problems = depot.selfCheck({ home });
  return { problems, furnish: { items: furn.stats.items, dynamic: furn.stats.dynamic, panes: furn.stats.panes, overlaps: furn.stats.overlaps, blocked: furn.stats.blocked }, props: props.props.length, lights: depot.lights.length };
};
d.counts = () => {
  const kinds = {};
  for (const p of props.props) kinds[p.kind] = (kinds[p.kind] || 0) + 1;
  let tris = 0;
  gfx.scene.traverse((o) => {
    if (o.isMesh && o.visible && o.geometry && o.geometry.index) tris += o.geometry.index.count / 3;
  });
  return { props: props.props.length, kinds, sceneTris: tris, buildMs: Math.round(buildMs), furnMs: Math.round(furnMs) };
};

info.textContent = `depot built in ${buildMs.toFixed(0)} ms, furnished in ${furnMs.toFixed(0)} ms — ${props.props.length} props, ${depot.lights.length} lamps`;
d.eye(depot.playerStart.x, depot.playerStart.z, 0);

{
  const keys = new Set();
  let yaw = 0, pitch = 0, drag = false;
  d.auto = false;
  addEventListener('keydown', (e) => {
    keys.add(e.code);
    if (e.code === 'KeyR') depot.setRoofVisible(!depot.roofVisible);
    if (e.code === 'KeyL') for (const l of depot.lights) l.setOn(!l.on);
    d.auto = true;
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  canvas.addEventListener('mousedown', () => {
    drag = true;
    d.auto = true;
    const e = new THREE.Euler().setFromQuaternion(cam.quaternion, 'YXZ');
    if (!d._grabbed) {
      yaw = e.y;
      pitch = e.x;
      d._grabbed = true;
    }
  });
  addEventListener('mouseup', () => (drag = false));
  addEventListener('mousemove', (e) => {
    if (drag) {
      yaw -= e.movementX * 0.004;
      pitch = Math.max(-1.5, Math.min(1.5, pitch - e.movementY * 0.004));
    }
  });
  let last = performance.now();
  const loop = (now) => {
    requestAnimationFrame(loop);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!d.auto) return;
    const sp = (keys.has('ShiftLeft') ? 9 : 3.5) * dt;
    const f = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), r = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    if (keys.has('KeyW')) cam.position.addScaledVector(f, sp);
    if (keys.has('KeyS')) cam.position.addScaledVector(f, -sp);
    if (keys.has('KeyD')) cam.position.addScaledVector(r, sp);
    if (keys.has('KeyA')) cam.position.addScaledVector(r, -sp);
    if (keys.has('KeyE')) cam.position.y += sp;
    if (keys.has('KeyQ')) cam.position.y -= sp;
    cam.rotation.set(pitch, yaw, 0, 'YXZ');
    physics.step(dt, 1);
    props.update(dt);
    d.render(false);
  };
  requestAnimationFrame(loop);
}
