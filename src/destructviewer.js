// Test bed for furniture.js / destruct.js: a stand-in house (rooms as data, plain wall props),
// furnished and glazed, with the game's renderer, physics, props, effects and sounds.
// Drive it from the console (background tabs throttle rAF):
//   __d.view(x, y, z, yawDeg, pitchDeg, fov)    camera (yaw 0 looks along -Z)
//   __d.look(x, y, z, tx, ty, tz, fov)          camera at a point looking at a point
//   __d.step(n)                                 n fixed physics steps (1/120 s) + all updates
//   __d.shoot([ox,oy,oz], [tx,ty,tz], energy)   one round, same order as ballistics.js; returns its path
//   __d.drop70(x, y, z)                         a 70 kg body dropped from there
//   __d.shove(kind|prop, [ix,iy,iz])            impulse on a prop
//   __d.boom(x, y, z, r, p)                     explosion
//   __d.render()                                render once
//   __d.stats()                                 counts
//   __d.rebuild(seed)                           clear and furnish again
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Gfx } from './gfx.js';
import { Physics } from './physics.js';
import { Props } from './props.js';
import { SurfaceFx } from './surfacefx.js';
import { Fx } from './fx.js';
import { AudioSys } from './audio.js';
import { Destruction, SURFACE_SOUNDS } from './destruct.js';
import { furnish, furnitureBlueprint, setFurnTextureAnisotropy } from './furniture.js';
import { GB } from './props.js';
import { rbox } from './geomkit.js';
import { furnMat } from './furnmat.js';

await RAPIER.init();
const info = document.getElementById('info');
const canvas = document.getElementById('game');
const gfx = new Gfx(canvas);
gfx.adaptive = false;
const physics = new Physics(RAPIER);
const surfaceFx = new SurfaceFx(gfx.noiseTex, { value: 0 });
const props = new Props({ gfx, physics, RAPIER, surfaceFx });
const fx = new Fx(gfx);
const audio = new AudioSys();
const destruction = new Destruction({ gfx, physics, RAPIER, props, fx, audio, surfaceFx });
const d = (window.__d = { THREE, gfx, physics, props, fx, audio, destruction, RAPIER, time: 0, log: [] });
window.addEventListener('pointerdown', () => audio.init && audio.init(), { once: true });

// ---- stand-in house ---------------------------------------------------------------------------
const R = (id, type, x0, z0, x1, z1, extra = {}) => ({ id, name: id, type, x0, z0, x1, z1, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, outdoor: false, doors: [], windows: [], neighbors: [], lit: true, ...extra });
const rooms = [
  R('hall', 'corridor', 0, -0.65, 14, 0.65),
  R('entry', 'entry', -2.6, -1.4, -0.1, 1.4),
  R('living', 'living', 0, 0.75, 6, 5.4),
  R('dining', 'dining', 6.1, 0.75, 10.1, 4.9),
  R('kitchen', 'kitchen', 10.2, 0.75, 14.6, 4.9),
  R('utility', 'utility', 14.7, 0.75, 17.2, 3.4),
  R('bed1', 'bedroom', 0, -4.4, 4, -0.75),
  R('bed2', 'bedroom', 4.1, -3.7, 7.1, -0.75),
  R('bath', 'bathroom', 7.2, -3.2, 9.8, -0.75),
  R('office', 'office', 9.9, -3.8, 12.9, -0.75),
  R('store', 'storage', 13, -3.2, 15.2, -0.75),
  R('garage', 'garage', -8.4, -3.4, -2.7, 2.8),
  R('yard', 'yard', -2, 5.5, 14.6, 12, { outdoor: true }),
];
const byId = Object.fromEntries(rooms.map((r) => [r.id, r]));
const doors = [];
// door between a and b on their shared boundary at along-coordinate u
const door = (a, b, u, width = 0.86, kind = 'door') => {
  const A = byId[a], B = byId[b];
  let x, z, nx = 0, nz = 0;
  if (A.z1 <= B.z0 + 1e-6) { z = (A.z1 + B.z0) / 2; x = u; nz = 1; }
  else if (B.z1 <= A.z0 + 1e-6) { z = (B.z1 + A.z0) / 2; x = u; nz = -1; }
  else if (A.x1 <= B.x0 + 1e-6) { x = (A.x1 + B.x0) / 2; z = u; nx = 1; }
  else { x = (B.x1 + A.x0) / 2; z = u; nx = -1; }
  const dd = { id: 'd' + doors.length, x, z, nx, nz, width, height: kind === 'garage' ? 2.1 : 2.05, roomA: a, roomB: b, kind, leaf: null, openAmount: 1 };
  doors.push(dd);
  A.doors.push(dd.id);
  B.doors.push(dd.id);
  return dd;
};
door('entry', 'hall', 0);
door('hall', 'living', 1.2);
door('hall', 'dining', 8.6, 1.4, 'open');
door('hall', 'kitchen', 12.8);
door('kitchen', 'utility', 2.0);
door('bed1', 'hall', 3.0);
door('bed2', 'hall', 6.2);
door('bath', 'hall', 8.0, 0.76);
door('office', 'hall', 10.6);
door('store', 'hall', 14.4, 0.76);
door('living', 'dining', 3.0, 1.2);
door('garage', 'entry', 0);
door('living', 'yard', 4.6, 1.6, 'door');
// yard door positions use the gap between living (z1 5.4) and yard (z0 5.5)
const windows = [];
const win = (room, side, u, width, sill, head) => {
  const r = byId[room];
  let x, z, nx = 0, nz = 0;
  if (side === 'z1') { z = r.z1 + 0.05; x = u; nz = 1; }
  if (side === 'z0') { z = r.z0 - 0.05; x = u; nz = -1; }
  if (side === 'x0') { x = r.x0 - 0.05; z = u; nx = -1; }
  if (side === 'x1') { x = r.x1 + 0.05; z = u; nx = 1; }
  const w = { id: 'w' + windows.length, x, z, nx, nz, width, sill, head, room, outside: true, side };
  windows.push(w);
  r.windows.push(w.id);
};
win('living', 'z1', 1.8, 1.6, 0.85, 2.15);
win('living', 'x0', 3.0, 1.2, 0.85, 2.15);
win('dining', 'z1', 8.1, 1.8, 0.85, 2.15);
win('kitchen', 'z1', 12.4, 1.2, 1.0, 2.1);
win('bed1', 'z0', 2.0, 1.4, 0.9, 2.1);
win('bed2', 'z0', 5.6, 1.0, 0.9, 2.1);
win('bath', 'z0', 8.5, 0.6, 1.25, 2.0);
win('office', 'z0', 11.4, 1.4, 0.9, 2.1);
win('utility', 'x1', 2.0, 0.8, 1.0, 2.0);
win('garage', 'x0', 0.0, 1.6, 1.1, 2.0);
const house = {
  rooms, doors, windows,
  bounds: { x0: -8.6, z0: -4.6, x1: 17.4, z1: 12.2 },
  playerStart: { x: -1.3, z: 0 },
  roomAt: (x, z) => rooms.find((r) => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) || null,
};
d.house = house;

// plain walls: each room gets its own 5 cm skin outside its bounds, with door and window holes
const wallMat = furnMat('plaster', 0xe9e5dc, { key: 'testwall' }).mat;
function wallProp(x0, z0, x1, z1, y0, y1) {
  const g = new GB();
  const sx = x1 - x0, sz = z1 - z0, sy = y1 - y0;
  rbox(g, 0, sy / 2, 0, sx, sy, sz, { r: 0, tile: [1, 1] });
  const mesh = new THREE.Mesh(g.geometry(), wallMat);
  mesh.userData.marks = 'plaster';
  return props.add({ kind: 'wall', material: 'concrete', surfaceType: 'plaster', mesh, colliders: [{ s: 'box', h: [sx / 2, sy / 2, sz / 2], p: [0, sy / 2, 0] }], hx: sx / 2, hz: sz / 2, height: sy, dynamic: false, mass: 1000 }, { x: (x0 + x1) / 2, z: (z0 + z1) / 2, y: y0 });
}
function buildWalls() {
  const T = 0.05, H = 2.7;
  for (const r of rooms) {
    if (r.outdoor) continue;
    for (const side of ['x0', 'x1', 'z0', 'z1']) {
      const alongX = side[0] === 'z';
      const lo = alongX ? r.x0 - T : r.z0 - T, hi = alongX ? r.x1 + T : r.z1 + T;
      const face = r[side];
      const out = side.endsWith('0') ? -1 : 1;
      const c0 = face, c1 = face + out * T;
      const holes = [];
      for (const dd of doors) {
        if (dd.roomA !== r.id && dd.roomB !== r.id) continue;
        const on = alongX ? Math.abs(dd.z - face) < 0.2 && dd.nz !== 0 : Math.abs(dd.x - face) < 0.2 && dd.nx !== 0;
        if (on) holes.push([(alongX ? dd.x : dd.z) - dd.width / 2, (alongX ? dd.x : dd.z) + dd.width / 2, 0, dd.height]);
      }
      for (const w of windows) {
        if (w.room !== r.id || w.side !== side) continue;
        const u = alongX ? w.x : w.z;
        holes.push([u - w.width / 2, u + w.width / 2, w.sill, w.head]);
      }
      holes.sort((a, b) => a[0] - b[0]);
      let at = lo;
      const seg = (a, b, y0, y1) => {
        if (b - a < 0.01 || y1 - y0 < 0.01) return;
        if (alongX) wallProp(a, Math.min(c0, c1), b, Math.max(c0, c1), y0, y1);
        else wallProp(Math.min(c0, c1), a, Math.max(c0, c1), b, y0, y1);
      };
      for (const [a, b, y0, y1] of holes) {
        seg(at, a, 0, H);
        seg(a, b, 0, y0);
        seg(a, b, y1, H);
        at = b;
      }
      seg(at, hi, 0, H);
    }
  }
}

let result = null;
d.rebuild = (seed = 1) => {
  props.clear();
  destruction.clear();
  buildWalls();
  const t0 = performance.now();
  result = furnish(house, props, { seed, destruction });
  d.result = result;
  d.buildMs = performance.now() - t0;
  return { ms: Math.round(d.buildMs), ...summary() };
};
const summary = () => {
  const s = result.stats;
  return { items: result.items.length, panes: result.panes.length, lamps: result.lamps.length, overlaps: s.overlaps.length, doorBlocks: s.doorBlocks.length, windowBlocks: s.windowBlocks.length, unreachable: s.unreachable, lanes: s.lanes };
};

// ---- camera / loop -----------------------------------------------------------------------------
const cam = gfx.camera;
d.view = (x, y, z, yaw = 0, pitch = -10, fov = 70) => {
  cam.position.set(x, y, z);
  cam.rotation.set(pitch * Math.PI / 180, yaw * Math.PI / 180, 0, 'YXZ');
  cam.fov = fov;
  cam.updateProjectionMatrix();
  return d.render();
};
d.look = (x, y, z, tx, ty, tz, fov = 70) => {
  cam.position.set(x, y, z);
  cam.lookAt(tx, ty, tz);
  cam.fov = fov;
  cam.updateProjectionMatrix();
  return d.render();
};
d.room = (id, h = 1.6, k = 0.2) => {
  const r = byId[id];
  // from a corner, looking at the opposite one
  return d.look(r.x0 + k, h, r.z1 - k, r.x1, 0.5, r.z0, 75);
};
const DT = 1 / 120;
d.step = (n = 1) => {
  const t0 = performance.now();
  for (let i = 0; i < n; i++) {
    physics.step(DT + 1e-9, 1);
    props.update(DT);
    destruction.update(DT);
    fx.update(DT, DT);
    d.time += DT;
  }
  return Math.round((performance.now() - t0) / Math.max(1, n) * 100) / 100;
};
d.render = () => {
  const r = gfx.renderer;
  r.info.autoReset = false;
  r.info.reset();
  gfx.followShadow(cam.position);
  gfx.render(1 / 60, d.time);
  d.lastInfo = { calls: r.info.render.calls, tris: r.info.render.triangles, geos: r.info.memory.geometries, tex: r.info.memory.textures, progs: r.info.programs ? r.info.programs.length : 0 };
  return d.lastInfo;
};

// ---- tests -----------------------------------------------------------------------------------------
const V = (a) => new THREE.Vector3(a[0], a[1], a[2]);
d.shoot = (o, t, energy = 1) => {
  const origin = V(o);
  const dir = V(t).sub(origin).normalize();
  const path = [];
  let e = energy;
  for (let seg = 0; seg < 8; seg++) {
    const ph = props.raycast(origin, dir, 100);
    if (!ph) { path.push({ end: 'none' }); break; }
    const prop = ph.prop;
    const mat = prop.surfaceType || prop.material;
    // ballistics._propImpact (entry)
    if (prop.surface) prop.surface.addImpact(ph.point, ph.normal, 0.0075 + 0.0055 * Math.min(1, e));
    fx.propImpact(ph.point, ph.normal, dir, mat, false);
    audio.playAt(SURFACE_SOUNDS[mat] || ({ wood: 'hitWood', metal: 'hitMetal', sand: 'hitSand', rubber: 'hitRubber' })[mat] || 'hitConcrete', ph.point, 0.5 + 0.4 * Math.min(1, e));
    if (prop.dynamic) prop.applyImpulse(ph.point, dir.clone().multiplyScalar(9 * e));
    const res = destruction.onBullet(prop, { point: ph.point.clone(), normal: ph.normal.clone(), dir: dir.clone(), energy: e, exit: null });
    const rec = { kind: prop.kind, t: +ph.t.toFixed(2), e: +e.toFixed(2), destroyed: res.destroyed, at: [ph.point.x, ph.point.y, ph.point.z].map((v) => +v.toFixed(2)) };
    path.push(rec);
    if (res.destroyed) {
      origin.copy(ph.point).addScaledVector(dir, 0.02);
      e *= 0.85;
      continue;
    }
    const left = e * (prop.pen || 0);
    if (!prop.penetrable || left < 0.12) { rec.stopped = true; break; }
    const ex = props.exit(prop, origin, dir, ph.t, 7);
    if (!ex) { rec.stopped = 'noexit'; break; }
    if (prop.surface) prop.surface.addImpact(ex.point, ex.normal, 0.011 + 0.0055 * Math.min(1, left));
    fx.propImpact(ex.point, ex.normal, dir, mat, true);
    destruction.onBullet(prop, { point: ex.point, normal: ex.normal, dir, energy: left, exit: true });
    origin.copy(ex.point).addScaledVector(dir, 0.02);
    e = left;
  }
  d.log.push(path);
  return path;
};
const bodies = [];
d.drop70 = (x, y, z, horizontal = true) => {
  const bd = RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z).setCcdEnabled(true);
  if (horizontal) bd.setRotation({ x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 });
  const b = physics.world.createRigidBody(bd);
  physics.world.createCollider(RAPIER.ColliderDesc.capsule(0.6, 0.18).setMass(70).setFriction(0.8), b);
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 1.2, 4, 10), new THREE.MeshStandardMaterial({ color: 0x556070, roughness: 0.8 }));
  m.castShadow = true;
  gfx.scene.add(m);
  bodies.push({ b, m });
  return bodies.length - 1;
};
const syncBodies = () => {
  for (const { b, m } of bodies) {
    const t = b.translation(), r = b.rotation();
    m.position.set(t.x, t.y, t.z);
    m.quaternion.set(r.x, r.y, r.z, r.w);
  }
};
const _step = d.step;
d.step = (n = 1) => {
  const r = _step(n);
  syncBodies();
  return r;
};
d.find = (kind, i = 0) => props.props.filter((p) => p.kind === kind && !p.removed)[i] || null;
d.kinds = () => {
  const m = {};
  for (const p of props.props) m[p.kind] = (m[p.kind] || 0) + 1;
  return m;
};
d.shove = (p, imp) => {
  if (typeof p === 'string') p = d.find(p);
  if (!p) return null;
  p.body.wakeUp();
  const c = p.mesh.position;
  p.applyImpulse({ x: c.x, y: c.y + 0.4, z: c.z }, { x: imp[0], y: imp[1], z: imp[2] });
  return p.kind;
};
d.boom = (x, y, z, r = 5, pw = 1) => destruction.explode(new THREE.Vector3(x, y, z), r, pw);
d.where = (p) => {
  if (typeof p === 'string') p = d.find(p);
  if (!p) return null;
  const t = p.mesh.position;
  return { kind: p.kind, x: +t.x.toFixed(2), y: +t.y.toFixed(2), z: +t.z.toFixed(2), room: house.roomAt(t.x, t.z)?.id };
};
d.stats = () => {
  let dyn = 0, awake = 0, fell = 0;
  const awakeKinds = [];
  for (const p of props.props) {
    if (!p.dynamic || p.removed) continue;
    dyn++;
    if (!p.body.isSleeping()) {
      awake++;
      awakeKinds.push(p.kind);
    }
    // fallen through: its lowest point well under the floor
    p.mesh.updateMatrixWorld();
    if (new THREE.Box3().copy(p.mesh.geometry.boundingBox).applyMatrix4(p.mesh.matrixWorld).min.y < -0.05) fell++;
  }
  let bodiesN = 0;
  physics.world.forEachRigidBody(() => bodiesN++);
  return { props: props.props.length, dynamic: dyn, awake, awakeKinds: awakeKinds.slice(0, 12), fellThrough: fell, bodies: bodiesN, colliders: physics.world.colliders.len(), ...destruction.info(), ...(d.lastInfo || {}) };
};
d.blueprint = furnitureBlueprint;
// lay out one of each kind on a line in the yard (for close-up looks)
d.showroom = (kinds, x0 = -1, z = 8, gap = 0.4) => {
  let x = x0;
  const out = [];
  for (const k of kinds) {
    const bp = furnitureBlueprint(k, 7);
    const bb = bp.mesh.geometry.boundingBox;
    x += -bb.min.x;
    out.push(props.add(bp, { x, z, yaw: 0 }));
    x += bb.max.x + gap;
  }
  props.settle();
  return out.length;
};

const aniso = Math.min(8, gfx.renderer.capabilities.getMaxAnisotropy());
setFurnTextureAnisotropy(aniso);
const s0 = d.rebuild(Number(new URLSearchParams(location.search).get('seed') || 1));
d.view(-1.3, 1.6, 0.3, -90, -5, 70);
info.textContent = 'furnish ' + JSON.stringify(s0);
d.ready = true;
let last = performance.now(), live = new URLSearchParams(location.search).has('live');
const loop = () => {
  requestAnimationFrame(loop);
  if (!live) return;
  const now = performance.now();
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  d.step(Math.max(1, Math.round(dt * 120)));
  d.render();
};
loop();
d.live = (on = true) => (live = on);
