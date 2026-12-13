// Development viewer for the house. Everything is drivable synchronously from the console
// (background tabs throttle requestAnimationFrame):
//   __h.eye(x, z, yawDeg, pitchDeg, fov, y)     stand at (x, z) looking along yaw (0 = -Z, 90 = -X)
//   __h.cam(x, y, z, tx, ty, tz, fov)           free camera
//   __h.top(cx, cz, height, roof)               plan view from above (roof hidden unless roof = true)
//   __h.step(n)                                 n physics ticks (1/60 s) with door motors
//   __h.door(id, open, awayX, awayZ) / __h.push(id, impulse)
//   __h.roof(bool) / __h.light(id, on)
//   __h.shoot(x, y, z, dx, dy, dz, n, spread)   paint bullet marks where rays hit
//   __h.blood(x, y, z, dx, dy, dz, r)
//   __h.verify()                                numeric checks (reachability, rays, footprints)
//   __h.render()                                render now, returns renderer stats
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Gfx } from './gfx.js';
import { Physics } from './physics.js';
import { SurfaceFx } from './surfacefx.js';
import { Props } from './props.js';
import { House } from './house.js';

const info = document.getElementById('info');
await RAPIER.init();
const canvas = document.getElementById('game');
const gfx = new Gfx(canvas);
gfx.adaptive = false;
const physics = new Physics(RAPIER);
const uTime = { value: 0 };
const surfaceFx = new SurfaceFx(gfx.noiseTex, uTime);
const props = new Props({ gfx, physics, RAPIER, surfaceFx });
const house = new House({ gfx, physics, RAPIER, props, surfaceFx });
const q = new URLSearchParams(location.search);
const t0 = performance.now();
house.build(Number(q.get('seed') || 1));
const buildMs = performance.now() - t0;

// one shadow map over the whole lot
{
  const sc = gfx.sun.shadow.camera, s = 34;
  sc.left = -s; sc.right = s; sc.top = s; sc.bottom = -s;
  sc.updateProjectionMatrix();
  gfx.followShadow({ x: 0, z: 0 });
}
const hemi = gfx.scene.children.find((o) => o.isHemisphereLight);
const BASE_HEMI = hemi.intensity, BASE_ENV = gfx.scene.environmentIntensity;
const cam = gfx.camera;
const h = (window.__h = { gfx, physics, props, house, THREE, RAPIER, time: 0, ambientMode: 'ambient', exposureIn: 1.1, exposureOut: 0.8, auto: false, buildMs });

h.applyAmbient = () => {
  const k = h.ambientMode === 'ambient' ? house.ambient : h.ambientMode === 'indoor' ? 1 + (h.indoorK - 1) * house.indoor : 1;
  gfx.scene.environmentIntensity = BASE_ENV * k;
  hemi.intensity = BASE_HEMI * k;
  gfx.exposure = h.exposureOut + (h.exposureIn - h.exposureOut) * house.indoor;
};
h.indoorK = 0.3;
h.render = (settle = true) => {
  // let the smoothed indoor / ambient values arrive (a still frame has no history)
  if (settle) for (let i = 0; i < 90; i++) house.update(1 / 30, cam.position);
  else house.update(1 / 60, cam.position);
  h.applyAmbient();
  props.update(1 / 60);
  h.time += 1 / 60;
  uTime.value = h.time;
  if (settle) gfx._sunAdapt = undefined;
  cam.updateMatrixWorld();
  gfx.renderer.info.autoReset = false;
  gfx.renderer.info.reset();
  gfx.render(settle ? 10 : 1 / 60, h.time);
  const r = gfx.renderer.info;
  return { calls: r.render.calls, tris: r.render.triangles, indoor: +house.indoor.toFixed(2), ambient: +house.ambient.toFixed(2) };
};
h.cam = (x, y, z, tx, ty, tz, fov = 74) => {
  cam.fov = fov;
  cam.updateProjectionMatrix();
  cam.up.set(0, 1, 0);
  cam.position.set(x, y, z);
  cam.lookAt(tx, ty, tz);
  return h.render();
};
h.eye = (x, z, yaw = 0, pitch = 0, fov = 74, y = 1.65) => {
  const a = (yaw * Math.PI) / 180, p = (pitch * Math.PI) / 180;
  return h.cam(x, y, z, x - Math.sin(a) * Math.cos(p) * 5, y + Math.sin(p) * 5, z - Math.cos(a) * Math.cos(p) * 5, fov);
};
h.top = (cx = 0, cz = 0, height = 62, roof = false) => {
  house.setRoofVisible(roof);
  cam.fov = 45;
  cam.updateProjectionMatrix();
  cam.position.set(cx, height, cz);
  cam.up.set(0, 0, -1);
  cam.lookAt(cx, 0, cz);
  const r = h.render();
  cam.up.set(0, 1, 0);
  return r;
};
h.roof = (v) => { house.setRoofVisible(v); return h.render(); };
// Save what was just rendered to a local receiver (for when the tab cannot be screenshotted):
// call right after a render, in the same script. No receiver listening = nothing happens.
h.shot = (name, width = 960) => {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = Math.round((width * canvas.height) / canvas.width);
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  return fetch('http://127.0.0.1:8799/' + name + '.jpg', { method: 'POST', mode: 'no-cors', body: c.toDataURL('image/jpeg', 0.82) }).then(() => name, () => 'no receiver');
};
h.step = (n = 60) => {
  for (let i = 0; i < n; i++) {
    physics.world.timestep = 1 / 60;
    physics.world.step();
    house.update(1 / 60, cam.position);
    props.update(1 / 60); // every tick: sleeping bodies are not synchronised
  }
  return h.render(false);
};
h.doorOf = (id) => house.doors.find((d) => d.id === id);
h.door = (id, open, ax, az) => {
  const d = h.doorOf(id);
  d.setOpen(open, ax !== undefined ? { x: ax, z: az } : undefined);
  return { angle: d.angle, target: d.target, mode: d.mode };
};
h.push = (id, imp = 30, side = 1) => {
  const d = h.doorOf(id);
  const p = d.leaf.mesh.position;
  d.leaf.applyImpulse(new THREE.Vector3(p.x, 1.2, p.z), new THREE.Vector3(d.nx * imp * side, 0, d.nz * imp * side));
};
h.light = (id, on) => { house.lights.find((l) => l.id === id).setOn(on); return h.render(); };
h.shoot = (x, y, z, dx, dy, dz, n = 1, spread = 0.03) => {
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = new THREE.Vector3(dx + (Math.random() - 0.5) * spread * (n > 1 ? 1 : 0), dy + (Math.random() - 0.5) * spread * (n > 1 ? 1 : 0), dz + (Math.random() - 0.5) * spread * (n > 1 ? 1 : 0)).normalize();
    const hit = props.raycast(new THREE.Vector3(x, y, z), d, 60);
    if (!hit) continue;
    if (hit.prop.surface) hit.prop.surface.addImpact(hit.point, hit.normal, 0.012);
    out.push(hit.prop.kind + ':' + hit.t.toFixed(2));
  }
  return out;
};
h.blood = (x, y, z, dx, dy, dz, r = 0.06) => {
  const hit = props.raycast(new THREE.Vector3(x, y, z), new THREE.Vector3(dx, dy, dz).normalize(), 60);
  if (!hit || !hit.prop.surface) return null;
  uTime.value = h.time;
  hit.prop.surface.addBlood(hit.point, hit.normal, r);
  h.time += 8; // let it run
  uTime.value = h.time;
  return hit.prop.kind;
};

// ---- numeric checks -----------------------------------------------------------------------------
h.verify = () => {
  const res = {};
  const fps = props.footprints().map((f) => ({ ...f, c: Math.cos(f.yaw), s: Math.sin(f.yaw) }));
  const solid = fps.filter((f) => f.height - f.base >= 0.3 && f.base <= 1.1 && !(f.prop.data && f.prop.data.door));
  const clear = (f, x, z) => {
    const dx = x - f.x, dz = z - f.z;
    const a = dx * f.c - dz * f.s, b = dx * f.s + dz * f.c;
    const qa = Math.abs(a) - f.hx, qb = Math.abs(b) - f.hz;
    if (qa <= 0 && qb <= 0) return Math.max(qa, qb);
    return Math.hypot(Math.max(qa, 0), Math.max(qb, 0));
  };
  // reachability on a 0.25 m grid with 0.36 m clearance
  const CELL = 0.25, R = 0.36, half = 23, N = Math.round((half * 2) / CELL);
  const blocked = new Uint8Array(N * N);
  for (const f of solid) {
    const r = Math.hypot(f.hx, f.hz) + R + CELL;
    const i0 = Math.max(0, Math.floor((f.x - r + half) / CELL)), i1 = Math.min(N - 1, Math.floor((f.x + r + half) / CELL));
    const j0 = Math.max(0, Math.floor((f.z - r + half) / CELL)), j1 = Math.min(N - 1, Math.floor((f.z + r + half) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (clear(f, -half + (i + 0.5) * CELL, -half + (j + 0.5) * CELL) < R) blocked[j * N + i] = 1;
    }
  }
  const idx = (x, z) => Math.floor((z + half) / CELL) * N + Math.floor((x + half) / CELL);
  const seen = new Uint8Array(N * N);
  const st = [idx(house.playerStart.x, house.playerStart.z)];
  seen[st[0]] = 1;
  while (st.length) {
    const c = st.pop();
    const i = c % N, j = (c - i) / N;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ii = i + di, jj = j + dj;
      if (ii < 0 || jj < 0 || ii >= N || jj >= N) continue;
      const cc = jj * N + ii;
      if (seen[cc] || blocked[cc]) continue;
      seen[cc] = 1;
      st.push(cc);
    }
  }
  res.startBlocked = !!blocked[idx(house.playerStart.x, house.playerStart.z)];
  res.unreachableRooms = house.rooms.filter((r) => !seen[idx(r.cx, r.cz)]).map((r) => r.id);
  // every doorway: the cell at its centre and half a metre to each side must be reached
  res.blockedDoors = house.doors.filter((d) => !d.outdoor && ![0, -0.5, 0.5].every((o) => seen[idx(d.x + d.nx * o, d.z + d.nz * o)])).map((d) => d.id);
  // the same on the game's own 0.5 m navigation lattice
  {
    const C2 = 0.5, N2 = Math.round((half * 2) / C2);
    const b2 = new Uint8Array(N2 * N2);
    for (let j = 0; j < N2; j++) for (let i = 0; i < N2; i++) {
      const x = -half + (i + 0.5) * C2, z = -half + (j + 0.5) * C2;
      for (const f of solid) {
        if (Math.abs(x - f.x) > f.hx + f.hz + 1 || Math.abs(z - f.z) > f.hx + f.hz + 1) continue;
        if (clear(f, x, z) < R) { b2[j * N2 + i] = 1; break; }
      }
    }
    const id2 = (x, z) => Math.floor((z + half) / C2) * N2 + Math.floor((x + half) / C2);
    const s2 = new Uint8Array(N2 * N2);
    const q2 = [id2(house.playerStart.x, house.playerStart.z)];
    s2[q2[0]] = 1;
    while (q2.length) {
      const c = q2.pop();
      const i = c % N2, j = (c - i) / N2;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= N2 || jj >= N2) continue;
        const cc = jj * N2 + ii;
        if (s2[cc] || b2[cc]) continue;
        s2[cc] = 1;
        q2.push(cc);
      }
    }
    res.unreachableRooms05 = house.rooms.filter((r) => !s2[id2(r.cx, r.cz)]).map((r) => r.id);
    res.blockedDoors05 = house.doors.filter((d) => !d.outdoor && !s2[id2(d.x, d.z)]).map((d) => d.id);
  }
  // roomAt at room centres
  res.roomAtWrong = house.rooms.filter((r) => house.roomAt(r.cx, r.cz) !== r).map((r) => r.id);
  // rays: through every doorway and window (leaves excluded), blocked between rooms that share no opening
  const ray = (ax, ay, az, bx, by, bz, skipDoors = true) => {
    const o = new THREE.Vector3(ax, ay, az), d = new THREE.Vector3(bx - ax, by - ay, bz - az);
    const len = d.length();
    let t = 0;
    for (let k = 0; k < 6; k++) {
      const hit = props.raycast(o, d, len - t);
      if (!hit) return null;
      if (skipDoors && hit.prop.data && (hit.prop.data.door || hit.prop.data.house === 'light')) {
        t += hit.t + 0.05;
        o.copy(hit.point).addScaledVector(d.clone().normalize(), 0.05);
        continue;
      }
      return hit;
    }
    return null;
  };
  res.doorRayBlocked = [];
  for (const d of house.doors) {
    if (d.outdoor) continue;
    const hit = ray(d.x - d.nx * 0.6, 1.2, d.z - d.nz * 0.6, d.x + d.nx * 0.6, 1.2, d.z + d.nz * 0.6);
    if (hit) res.doorRayBlocked.push(d.id + ' by ' + hit.prop.kind);
  }
  res.windowRayBlocked = [];
  for (const w of house.windows) {
    const hit = ray(w.x - w.nx * 0.6, (w.sill + w.head) / 2, w.z - w.nz * 0.6, w.x + w.nx * 0.6, (w.sill + w.head) / 2, w.z + w.nz * 0.6);
    if (hit) res.windowRayBlocked.push(w.id + ' by ' + hit.prop.kind);
    const low = ray(w.x - w.nx * 0.6, 0.5, w.z - w.nz * 0.6, w.x + w.nx * 0.6, 0.5, w.z + w.nz * 0.6);
    if (!low) res.windowRayBlocked.push(w.id + ' sill open');
  }
  res.wallLeaks = [];
  const interior = house.rooms.filter((r) => !r.outdoor);
  for (let i = 0; i < interior.length; i++) {
    for (let j = i + 1; j < interior.length; j++) {
      const a = interior[i], b = interior[j];
      // rays between room centres at three heights; they may only pass where an opening lets them
      for (const y of [0.3, 1.5, 2.5]) {
        const hit = ray(a.cx, y, a.cz, b.cx, y, b.cz);
        if (hit) continue;
        // a clear line: every wall it crosses must be crossed inside an opening
        res.clearLines = (res.clearLines || 0) + 1;
        for (const w of house._walls) {
          const ax = w.axis === 'x';
          const a0 = ax ? a.cz : a.cx, b0 = ax ? b.cz : b.cx;
          if ((a0 - w.c) * (b0 - w.c) >= 0) continue;
          const t = (w.c - a0) / (b0 - a0);
          const u = ax ? a.cx + (b.cx - a.cx) * t : a.cz + (b.cz - a.cz) * t;
          if (u < w.u0 || u > w.u1) continue;
          const ok = w.openings.some((o) => Math.abs(u - o.at) < o.w / 2 && (o.kind === 'window' ? y > o.sill && y < o.head : y < o.head));
          if (!ok) res.wallLeaks.push(`${a.id}->${b.id}@${y} through wall ${w.id} at ${u.toFixed(2)}`);
        }
      }
    }
  }
  // every exterior point 1 m outside the walls, shooting in at 0.4 m and 2.4 m height, must be stopped (no gaps at wall bases / heads)
  res.shellLeaks = 0;
  const f = house.footprint;
  for (let x = f.x0 + 0.05; x < f.x1; x += 0.1) {
    for (const y of [0.05, 0.5, 2.3, 2.65]) {
      if (!ray(x, y, f.z1 + 1, x, y, f.z1 - 1, false) && !house.doors.some((d) => d.exterior && !d.outdoor && Math.abs(d.x - x) < d.width / 2 + 0.1 && Math.abs(d.z - f.z1) < 0.5)) res.shellLeaks++;
      if (!ray(x, y, f.z0 - 1, x, y, f.z0 + 1, false) && !house.doors.some((d) => d.exterior && !d.outdoor && Math.abs(d.x - x) < d.width / 2 + 0.1 && Math.abs(d.z - f.z0) < 0.5)) res.shellLeaks++;
    }
  }
  for (let z = f.z0 + 0.05; z < f.z1; z += 0.1) {
    for (const y of [0.05, 0.5, 2.3, 2.65]) {
      if (!ray(f.x1 + 1, y, z, f.x1 - 1, y, z, false) && !house.doors.some((d) => d.exterior && !d.outdoor && Math.abs(d.z - z) < d.width / 2 + 0.1 && Math.abs(d.x - f.x1) < 0.5)) res.shellLeaks++;
      if (!ray(f.x0 - 1, y, z, f.x0 + 1, y, z, false) && !house.doors.some((d) => d.exterior && !d.outdoor && Math.abs(d.z - z) < d.width / 2 + 0.1 && Math.abs(d.x - f.x0) < 0.5)) res.shellLeaks++;
    }
  }
  // enemy spawns: free cell, right room, distance and line of sight from the player start
  res.spawns = [];
  const ps = house.playerStart;
  for (const s of house.enemySpawns) {
    const room = house.roomAt(s.x, s.z);
    const dist = Math.hypot(s.x - ps.x, s.z - ps.z);
    const los = !ray(ps.x, 1.6, ps.z, s.x, 1.5, s.z, false);
    const bad = [];
    if (!room || room.id !== s.room) bad.push('room=' + (room && room.id));
    if (blocked[idx(s.x, s.z)]) bad.push('blocked');
    if (!seen[idx(s.x, s.z)]) bad.push('unreachable');
    if (los && dist < 15) bad.push('LOS at ' + dist.toFixed(1));
    for (const p of s.patrol || []) if (blocked[idx(p.x, p.z)] || !seen[idx(p.x, p.z)]) bad.push('patrol point blocked');
    if (bad.length) res.spawns.push(s.room + ': ' + bad.join(', '));
  }
  res.spawnCount = house.enemySpawns.length;
  res.spawnsVisibleFromStart = house.enemySpawns.filter((s) => !ray(ps.x, 1.6, ps.z, s.x, 1.5, s.z, false)).map((s) => s.room + '@' + Math.hypot(s.x - ps.x, s.z - ps.z).toFixed(1));
  // counts
  const kinds = {};
  for (const p of props.props) kinds[p.kind] = (kinds[p.kind] || 0) + 1;
  res.props = props.props.length;
  res.kinds = kinds;
  res.lights = house.lights.length;
  res.lightsOn = house.lights.filter((l) => l.on).length;
  res.doors = house.doors.length;
  res.windows = house.windows.length;
  res.rooms = house.rooms.length;
  res.buildMs = Math.round(buildMs);
  let tris = 0, groups = 0;
  gfx.scene.traverse((o) => {
    if (o.isMesh && o.geometry && o.geometry.index) {
      tris += o.geometry.index.count / 3;
      groups += Array.isArray(o.material) ? o.material.length : 1;
    }
  });
  res.sceneTris = tris;
  res.meshGroups = groups;
  return res;
};

// plan view of the navigation picture as text (for a quick look without a screenshot)
h.ascii = (cell = 0.5) => {
  const half = 23, N = Math.round((half * 2) / cell);
  const rows = [];
  const fps = props.footprints();
  for (let j = 0; j < N; j++) {
    let row = '';
    for (let i = 0; i < N; i++) {
      const x = -half + (i + 0.5) * cell, z = -half + (j + 0.5) * cell;
      let ch = ' ';
      for (const f of fps) {
        if (f.base > 1.1) continue;
        const c = Math.cos(f.yaw), s = Math.sin(f.yaw), dx = x - f.x, dz = z - f.z;
        if (Math.abs(dx * c - dz * s) <= f.hx + cell * 0.5 && Math.abs(dx * s + dz * c) <= f.hz + cell * 0.5) { ch = f.prop.data && f.prop.data.door ? '/' : f.height - f.base < 1.2 ? '+' : '#'; break; }
      }
      row += ch;
    }
    rows.push(row);
  }
  return rows.join('\n');
};

info.textContent = `house built in ${buildMs.toFixed(0)} ms — ${props.props.length} props`;
h.eye(house.playerStart.x, house.playerStart.z, 0);

// free camera when the tab is in front: WASD + mouse drag, Q/E down/up, R roof
{
  const keys = new Set();
  let yaw = 0, pitch = 0, drag = false;
  addEventListener('keydown', (e) => { keys.add(e.code); if (e.code === 'KeyR') house.setRoofVisible(!house.roofVisible); h.auto = true; });
  addEventListener('keyup', (e) => keys.delete(e.code));
  canvas.addEventListener('mousedown', () => { drag = true; h.auto = true; });
  addEventListener('mouseup', () => (drag = false));
  addEventListener('mousemove', (e) => { if (drag) { yaw -= e.movementX * 0.004; pitch = Math.max(-1.5, Math.min(1.5, pitch - e.movementY * 0.004)); } });
  let last = performance.now();
  const loop = (now) => {
    requestAnimationFrame(loop);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!h.auto) return;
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
    h.render(false);
  };
  requestAnimationFrame(loop);
}
