// Development viewer for the yard props (houseyard.js). Synchronous from the console:
//   __y.cam(x, y, z, tx, ty, tz, fov)    free camera, renders now, returns renderer stats
//   __y.look(kind, az, dist, y, fov)     orbit camera round a prop: azimuth deg (0 = its front)
//   __y.top(cx, cz, h)                   plan view
//   __y.ray(x, y, z, dx, dy, dz)         props.raycast -> { kind, t, point }
//   __y.shoot(x, y, z, dx, dy, dz)       ray + bullet mark
//   __y.stats()                          triangle counts, footprints
// URL: ?k=car,van (only these kinds), ?seed=n
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Gfx } from './gfx.js';
import { Physics } from './physics.js';
import { SurfaceFx } from './surfacefx.js';
import { Props } from './props.js';
import { YARD, yardBlueprint } from './houseyard.js';

const info = document.getElementById('info');
await RAPIER.init();
const canvas = document.getElementById('game');
const gfx = new Gfx(canvas);
gfx.adaptive = false;
const physics = new Physics(RAPIER);
const uTime = { value: 0 };
const surfaceFx = new SurfaceFx(gfx.noiseTex, uTime);
const props = new Props({ gfx, physics, RAPIER, surfaceFx });
const q = new URLSearchParams(location.search);
const seed = Number(q.get('seed') || 1);
const only = q.get('k') ? q.get('k').split(',') : null;

// one of each in a row along x (the vehicles face +z)
const ROW = [
  ['car', 0, 0, 0, { kind: 'hatch' }],
  ['car', 3, 0, 0, { kind: 'estate' }],
  ['van', 6.5, 0, 0, {}],
  ['shed', 10.5, 0, 0, {}],
  ['hedge', 14.5, 0, 0, {}],
  ['fence', 18, 0, 0, {}],
  ['bench', 20.5, 0, 0, {}],
  ['logPile', 23.5, 0, 0, {}],
  ['skip', 27, 0, 0, {}],
  ['acUnit', 30, 0, 0, {}],
  ['oilTank', 32.5, 0, 0, {}],
];
const placed = [];
const t0 = performance.now();
for (const [kind, x, z, yaw, opts] of ROW) {
  if (only && !only.includes(kind)) continue;
  if (!YARD[kind]) continue;
  const bp = yardBlueprint(kind, seed + placed.length, opts);
  const prop = props.add(bp, { x, z, yaw });
  placed.push({ kind, x, z, yaw, bp, prop });
}
props.settle();
const buildMs = performance.now() - t0;
{
  const sc = gfx.sun.shadow.camera, s = 24;
  sc.left = -s; sc.right = s; sc.top = s; sc.bottom = -s;
  sc.updateProjectionMatrix();
  gfx.followShadow({ x: 16, z: 0 });
}
const cam = gfx.camera;
const y = (window.__y = { gfx, physics, props, THREE, placed, time: 0 });
y.render = () => {
  cam.updateMatrixWorld();
  gfx.renderer.info.autoReset = false;
  gfx.renderer.info.reset();
  gfx.render(10, y.time);
  const r = gfx.renderer.info;
  return { calls: r.render.calls, tris: r.render.triangles };
};
y.cam = (x, yy, z, tx, ty, tz, fov = 60) => {
  cam.fov = fov;
  cam.updateProjectionMatrix();
  cam.up.set(0, 1, 0);
  cam.position.set(x, yy, z);
  cam.lookAt(tx, ty, tz);
  return y.render();
};
y.find = (kind, n = 0) => placed.filter((p) => p.kind === kind)[n];
y.look = (kind, az = 30, dist = 4, hy = 1.6, fov = 60, n = 0, ty = null) => {
  const p = typeof kind === 'string' ? y.find(kind, n) : kind;
  const a = az * Math.PI / 180;
  const h = p.bp.height;
  return y.cam(p.x + Math.sin(a) * dist, hy, p.z + Math.cos(a) * dist, p.x, ty ?? h * 0.45, p.z, fov);
};
y.top = (cx, cz, h = 8) => {
  cam.fov = 50;
  cam.updateProjectionMatrix();
  cam.position.set(cx, h, cz);
  cam.up.set(0, 0, -1);
  cam.lookAt(cx, 0, cz);
  const r = y.render();
  cam.up.set(0, 1, 0);
  return r;
};
y.ray = (x, yy, z, dx, dy, dz) => {
  const hit = props.raycast(new THREE.Vector3(x, yy, z), new THREE.Vector3(dx, dy, dz), 60);
  if (!hit) return null;
  return { kind: hit.prop.kind, t: +hit.t.toFixed(3), p: hit.point.toArray().map((v) => +v.toFixed(3)) };
};
y.shoot = (x, yy, z, dx, dy, dz) => {
  const hit = props.raycast(new THREE.Vector3(x, yy, z), new THREE.Vector3(dx, dy, dz), 60);
  if (!hit) return null;
  if (hit.prop.surface) hit.prop.surface.addImpact(hit.point, hit.normal, 0.012);
  return { kind: hit.prop.kind, t: +hit.t.toFixed(3), p: hit.point.toArray().map((v) => +v.toFixed(3)) };
};
y.stats = () => placed.map((p) => {
  const g = p.bp.mesh.geometry;
  const bb = g.boundingBox;
  return {
    kind: p.bp.kind, tris: g.index.count / 3, mats: Array.isArray(p.bp.mesh.material) ? p.bp.mesh.material.length : 1,
    hx: p.bp.hx, hz: p.bp.hz, h: +p.bp.height.toFixed(3),
    bb: [bb.min.x, bb.min.y, bb.min.z, bb.max.x, bb.max.y, bb.max.z].map((v) => +v.toFixed(3)),
    cols: p.bp.colliders.map((c) => c.s).join(','), pen: p.bp.pen, cover: p.bp.data.furn.cover,
  };
});
info.textContent = `${placed.length} yard props in ${buildMs.toFixed(0)} ms`;
y.look(placed[0] ? placed[0] : 'car', 35, 6);
