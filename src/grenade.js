// Things that are thrown: fragmentation grenades and flashbangs. Each is a small rigid body that
// bounces, rolls and comes to rest like one; what happens when the fuse runs out is up to the game
// (onDetonate), which knows about people, walls and the player's eyes and ears.
import * as THREE from 'three';
import { GROUPS_DEBRIS } from './ragdoll.js';
import { registerSound } from './audio.js';

const V3 = THREE.Vector3;
const _v = new V3(), _d = new V3(), _p = new V3();

export const THROWABLES = {
  frag: { name: 'FRAG', fuse: 3.0, radius: 7.5, power: 1.15, speed: 15 },
  flash: { name: 'FLASH', fuse: 1.7, radius: 12, speed: 14 },
};

let soundsDone = false;
function registerGrenadeSounds() {
  if (soundsDone) return;
  soundsDone = true;
  // steel on a hard floor: a short knock with a ring to it
  registerSound('grenadeBounce', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.5 * vol);
    a._noise(out, { dur: 0.018, gain: 1.2, type: 'bandpass', f: r(1700, 2300), q: 2 });
    a._tone(out, { dur: 0.07, gain: 0.35, f: r(2900, 3500), f2: 2600, type: 'triangle' });
    a._noise(out, { dur: 0.05, gain: 0.5, type: 'lowpass', f: 500, f2: 180 });
  });
  // pin out, lever away
  registerSound('grenadePin', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.4 * vol, a.self);
    a._noise(out, { dur: 0.02, gain: 0.9, type: 'highpass', f: 4200 });
    a._tone(out, { t: 0.015, dur: 0.05, gain: 0.25, f: r(5200, 6000), type: 'sine' });
    a._noise(out, { t: 0.11, dur: 0.03, gain: 0.8, type: 'bandpass', f: 2600, q: 1.5 });
    a._tone(out, { t: 0.11, dur: 0.09, gain: 0.2, f: r(3600, 4200), f2: 3000, type: 'triangle' });
  });
  // flashbang: one very sharp crack, a hard thump under it, a short dry tail
  registerSound('flashbang', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 1.25 * vol);
    a._noise(out, { dur: 0.035, gain: 2.4, type: 'highpass', f: 1800 });
    a._noise(out, { dur: 0.12, gain: 1.6, type: 'bandpass', f: r(900, 1300), q: 0.6 });
    a._noise(out, { dur: 0.35, gain: 1.5, type: 'lowpass', f: 700, f2: 70 });
    a._tone(out, { dur: 0.22, gain: 0.9, f: 150, f2: 38 });
    a._noise(out, { t: 0.04, dur: 0.7, gain: 0.45, type: 'lowpass', f: 2600, f2: 240, attack: 0.02, floor: 0.03 });
  });
  // what is left of your hearing afterwards (inside the head: not muffled, not placed in space)
  registerSound('earRing', (a, vol, pan, dist, r) => {
    const out = a._out(0, Math.min(1, vol), a.self);
    const f = r(3900, 4500), dur = 1.6 + 2.6 * Math.min(1, vol);
    a._tone(out, { t: 0.01, dur, gain: 0.11, f, attack: 0.03 });
    a._tone(out, { t: 0.01, dur: dur * 0.9, gain: 0.07, f: f + r(6, 14), attack: 0.03 });
    a._tone(out, { t: 0.01, dur: dur * 0.6, gain: 0.03, f: f * 1.5, attack: 0.05 });
  });
}

function fragMesh() {
  const g = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: 0x343a2b, roughness: 0.62, metalness: 0.35 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x8b8c88, roughness: 0.38, metalness: 0.9 });
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.031, 18, 12), steel);
  body.scale.set(1, 1.22, 1);
  g.add(body);
  // the band round the middle and the filler plug
  const band = new THREE.Mesh(new THREE.TorusGeometry(0.0312, 0.0022, 6, 20), steel);
  band.rotation.x = Math.PI / 2;
  g.add(band);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.0105, 0.013, 0.016, 12), metal);
  neck.position.y = 0.043;
  g.add(neck);
  const fuze = new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0095, 0.02, 10), metal);
  fuze.position.y = 0.059;
  g.add(fuze);
  // safety lever down one side
  const lever = new THREE.Mesh(new THREE.BoxGeometry(0.011, 0.07, 0.0022), metal);
  lever.position.set(0, 0.022, 0.0335);
  lever.rotation.x = 0.2;
  g.add(lever);
  return g;
}

function flashMesh() {
  const g = new THREE.Group();
  const dark = new THREE.MeshStandardMaterial({ color: 0x1c1e20, roughness: 0.45, metalness: 0.75 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x8b8c88, roughness: 0.38, metalness: 0.9 });
  const mark = new THREE.MeshStandardMaterial({ color: 0x7fb7d6, roughness: 0.6, metalness: 0.2 });
  const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.019, 0.088, 16), dark);
  g.add(tube);
  for (const y of [-0.046, 0.046]) {
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.0255, 0.0255, 0.011, 6), dark);
    cap.position.y = y;
    g.add(cap);
  }
  // vent holes round the body
  const holeM = new THREE.MeshBasicMaterial({ color: 0x050505 });
  for (let r = 0; r < 2; r++) {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + r * 0.5;
      const h = new THREE.Mesh(new THREE.CircleGeometry(0.0042, 8), holeM);
      h.position.set(Math.sin(a) * 0.0192, r ? 0.018 : -0.018, Math.cos(a) * 0.0192);
      h.rotation.y = a;
      g.add(h);
    }
  }
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.0194, 0.0194, 0.008, 16), mark);
  band.position.y = 0.031;
  g.add(band);
  const fuze = new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0095, 0.022, 10), metal);
  fuze.position.y = 0.062;
  g.add(fuze);
  const lever = new THREE.Mesh(new THREE.BoxGeometry(0.011, 0.085, 0.0022), metal);
  lever.position.set(0, 0.02, 0.0225);
  g.add(lever);
  return g;
}

export class Grenades {
  constructor({ gfx, physics, RAPIER, audio, props }) {
    this.gfx = gfx;
    this.physics = physics;
    this.R = RAPIER || physics.R;
    this.audio = audio;
    this.props = props;
    this.live = [];
    this.onDetonate = null; // (kind, pos, def) => void
    this.onBounce = null; // (pos, speed) => void
    this.groundAt = null; // (x, z, y) => floor height (multi-storey maps)
    this._proto = { frag: fragMesh(), flash: flashMesh() };
    for (const k in this._proto) this._proto[k].traverse((o) => { if (o.isMesh) o.castShadow = true; });
    registerGrenadeSounds();

    // the aiming arc: a dotted line and a ring where it would first land
    const N = 48;
    this._arcPos = new Float32Array(N * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this._arcPos, 3));
    // (round dots of a fixed size on screen: a line one pixel wide is lost against a bright sky)
    const dot = document.createElement('canvas');
    dot.width = dot.height = 32;
    const dc = dot.getContext('2d');
    const dg = dc.createRadialGradient(16, 16, 0, 16, 16, 16);
    dg.addColorStop(0, 'rgba(255,255,255,1)');
    dg.addColorStop(0.55, 'rgba(255,255,255,1)');
    dg.addColorStop(0.7, 'rgba(20,16,10,0.55)');
    dg.addColorStop(1, 'rgba(20,16,10,0)');
    dc.fillStyle = dg;
    dc.fillRect(0, 0, 32, 32);
    const dotTex = new THREE.CanvasTexture(dot);
    const mat = new THREE.PointsMaterial({ color: 0xffe2a8, map: dotTex, size: 7, sizeAttenuation: false, transparent: true, opacity: 0.9, depthWrite: false, fog: false, toneMapped: false });
    this.arcLine = new THREE.Points(geo, mat);
    this.arcLine.frustumCulled = false;
    this.arcLine.visible = false;
    this.arcLine.renderOrder = 5;
    gfx.scene.add(this.arcLine);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.13, 0.19, 32),
      new THREE.MeshBasicMaterial({ color: 0xffe2a8, transparent: true, opacity: 0.75, depthWrite: false, side: THREE.DoubleSide, fog: false }),
    );
    ring.visible = false;
    ring.renderOrder = 5;
    this.arcRing = ring;
    gfx.scene.add(ring);
  }

  /** Throw one. pos: where it leaves the hand, vel: m/s. Returns the live grenade. */
  throw(kind, pos, vel, spin = null) {
    const def = THROWABLES[kind] || THROWABLES.frag;
    const R = this.R, world = this.physics.world;
    const body = world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(pos.x, pos.y, pos.z)
        .setLinvel(vel.x, vel.y, vel.z)
        .setAngvel(spin || { x: (Math.random() - 0.5) * 14, y: (Math.random() - 0.5) * 6, z: -9 - Math.random() * 6 })
        .setLinearDamping(0.03)
        .setAngularDamping(1.1)
        .setCcdEnabled(true),
    );
    const shape = kind === 'flash' ? R.ColliderDesc.capsule(0.03, 0.024) : R.ColliderDesc.ball(0.036);
    world.createCollider(shape.setMass(0.4).setRestitution(0.36).setFriction(0.8).setCollisionGroups(GROUPS_DEBRIS), body);
    const mesh = this._proto[kind === 'flash' ? 'flash' : 'frag'].clone();
    mesh.position.copy(pos);
    this.gfx.scene.add(mesh);
    const g = { kind, def, body, mesh, fuse: def.fuse, prevV: new V3(vel.x, vel.y, vel.z), bounces: 0, quiet: 0 };
    this.live.push(g);
    return g;
  }

  _remove(g) {
    this.physics.world.removeRigidBody(g.body);
    this.gfx.scene.remove(g.mesh);
    const i = this.live.indexOf(g);
    if (i >= 0) this.live.splice(i, 1);
  }

  clear() {
    for (const g of this.live.slice()) this._remove(g);
    this.hideArc();
  }

  update(dt) {
    for (const g of this.live.slice()) {
      const t = g.body.translation(), r = g.body.rotation(), v = g.body.linvel();
      g.mesh.position.set(t.x, t.y, t.z);
      g.mesh.quaternion.set(r.x, r.y, r.z, r.w);
      // a knock: the velocity turned sharply since the last frame
      g.quiet -= dt;
      _v.set(v.x, v.y, v.z);
      const dv = _d.copy(_v).sub(g.prevV).length();
      if (dv > 1.6 && g.prevV.length() > 1 && g.quiet <= 0) {
        g.bounces++;
        g.quiet = 0.07;
        const hit = Math.min(1, dv / 9);
        this.audio.playAt('grenadeBounce', g.mesh.position, 0.35 + 0.9 * hit);
        if (this.onBounce) this.onBounce(g.mesh.position, dv, g);
      }
      g.prevV.copy(_v);
      if (t.y < -20) { this._remove(g); continue; }
      g.fuse -= dt;
      if (g.fuse <= 0) {
        const pos = g.mesh.position.clone();
        this._remove(g);
        if (this.onDetonate) this.onDetonate(g.kind, pos, g.def);
      }
    }
  }

  /**
   * Show where a throw would go: origin and velocity as for throw(). Stops at the first thing hit.
   * Returns the landing point (or null when nothing is hit within three seconds).
   */
  showArc(origin, vel) {
    const A = this._arcPos, N = A.length / 3;
    const step = 0.045;
    let x = origin.x, y = origin.y, z = origin.z, vx = vel.x, vy = vel.y, vz = vel.z;
    let n = 0, land = null, normal = null;
    for (; n < N; n++) {
      A[n * 3] = x; A[n * 3 + 1] = y; A[n * 3 + 2] = z;
      const nx = x + vx * step, ny = y + (vy - 4.905 * step) * step, nz = z + vz * step;
      _d.set(nx - x, ny - y, nz - z);
      const len = _d.length();
      const h = this.props.raycast(_p.set(x, y, z), _d, len);
      if (h) {
        land = h.point.clone();
        normal = h.normal;
      } else if (ny <= 0) {
        const k = y / Math.max(1e-6, y - ny);
        land = new V3(x + (nx - x) * k, 0, z + (nz - z) * k);
      }
      if (land) {
        n++;
        if (n < N) { A[n * 3] = land.x; A[n * 3 + 1] = land.y + 0.01; A[n * 3 + 2] = land.z; n++; }
        break;
      }
      x = nx; y = ny; z = nz;
      vy -= 9.81 * step;
    }
    const geo = this.arcLine.geometry;
    // (the first dots are an arm's length from the eye: they would be blobs across the view)
    const first = Math.min(3, Math.max(0, n - 2));
    geo.setDrawRange(first, Math.max(1, Math.min(N, n) - first));
    geo.attributes.position.needsUpdate = true;
    this.arcLine.visible = true;
    if (land) {
      this.arcRing.visible = true;
      this.arcRing.position.copy(land);
      if (normal && Math.abs(normal.y) < 0.6) {
        this.arcRing.position.addScaledVector(normal, 0.02);
        this.arcRing.lookAt(_p.copy(this.arcRing.position).add(normal));
      } else {
        this.arcRing.position.y += 0.02;
        this.arcRing.rotation.set(-Math.PI / 2, 0, 0);
      }
    } else this.arcRing.visible = false;
    return land;
  }

  hideArc() {
    this.arcLine.visible = false;
    this.arcRing.visible = false;
  }
}
