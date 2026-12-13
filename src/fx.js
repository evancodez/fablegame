// Non-blood effects: muzzle flash, tracers, smoke, concrete impacts.
import * as THREE from 'three';
import { Particles } from './particles.js';
import { makeFlashTexture, makeFlashSideTexture } from './textures.js';

const V3 = THREE.Vector3;
const rnd = (a, b) => a + Math.random() * (b - a);

export class Fx {
  constructor(gfx) {
    this.gfx = gfx;
    const scene = gfx.scene;
    // approximate scene irradiance for unlit-shader particles
    this.light = new THREE.Color(0.95, 0.86, 0.76);
    this.alpha = new Particles(scene, 5000, { light: this.light, fog: scene.fog, renderOrder: 12, noise: gfx.noiseTex });
    this.add = new Particles(scene, 600, { additive: true, renderOrder: 13, noise: gfx.noiseTex });
    this.flashT = 0;
    this.flashMeshes = [];
    // short-lived lights for other people's muzzle flashes (a small fixed pool)
    this.flashes = [];
    this.npcLights = [0, 1, 2].map(() => {
      const l = new THREE.PointLight(0xffc27a, 0, 9, 2);
      l.visible = true;
      scene.add(l);
      return { light: l, t: 0 };
    });
    this._v = new V3();
    this._v2 = new V3();
  }

  attachFlash(muzzle) {
    const front = makeFlashTexture(256, 5, 6);
    const side = makeFlashSideTexture(256, 9);
    const mk = (tex) =>
      new THREE.MeshBasicMaterial({ map: tex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, side: THREE.DoubleSide, color: new THREE.Color(2.6, 2.2, 1.8), fog: false });
    const g = new THREE.Group();
    const star = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.2), mk(front));
    star.position.z = -0.035;
    g.add(star);
    const sideGeo = new THREE.PlaneGeometry(0.34, 0.15);
    sideGeo.translate(0.17, 0, 0);
    sideGeo.rotateY(Math.PI / 2); // +x -> -z (forward)
    const s1 = new THREE.Mesh(sideGeo, mk(side));
    const s2 = new THREE.Mesh(sideGeo, mk(side));
    s2.rotation.z = Math.PI / 2;
    g.add(s1, s2);
    // side blasts from the brake ports
    const portGeo = new THREE.PlaneGeometry(0.16, 0.07);
    portGeo.translate(0.08, 0, 0);
    const p1 = new THREE.Mesh(portGeo, mk(side));
    p1.position.z = 0.03;
    const p2 = new THREE.Mesh(portGeo, mk(side));
    p2.position.z = 0.03;
    p2.rotation.z = Math.PI;
    g.add(p1, p2);
    g.visible = false;
    g.traverse((o) => { o.frustumCulled = false; o.renderOrder = 20; });
    muzzle.add(g);
    this.flash = g;
    this.flashParts = { star, s1, s2, p1, p2 };
  }

  muzzleFlash(ads = 0) {
    const g = this.flash;
    if (!g) return;
    g.visible = true;
    this.flashT = 0.045;
    const sc = rnd(0.75, 1.25) * (1 - ads * 0.45);
    g.scale.setScalar(sc);
    g.rotation.z = Math.random() * 6.283;
    const { star, s1, s2, p1, p2 } = this.flashParts;
    star.rotation.z = Math.random() * 6.283;
    star.scale.setScalar(rnd(0.7, 1.2));
    s1.scale.set(1, rnd(0.6, 1.2), rnd(0.6, 1.3));
    s2.scale.set(rnd(0.6, 1.2), 1, rnd(0.6, 1.3));
    p1.scale.setScalar(rnd(0.6, 1.3));
    p2.scale.setScalar(rnd(0.6, 1.3));
    for (const m of g.children) m.material.opacity = 1;
  }

  tracer(from, to, dir) {
    const dist = from.distanceTo(to);
    if (dist < 2.5) return;
    const speed = 420;
    this.add.spawn({
      x: from.x + dir.x * 1.2, y: from.y + dir.y * 1.2, z: from.z + dir.z * 1.2,
      vx: dir.x * speed, vy: dir.y * speed, vz: dir.z * speed,
      size: 0.016, stretch: 0.02, life: Math.min(0.35, (dist - 1.2) / speed),
      r: 3.2, g: 2.3, b: 1.3, alpha: 0.75, soft: 0.6,
    });
  }

  muzzleSmoke(pos, dir, n = 2) {
    for (let i = 0; i < n; i++) {
      const s = rnd(0.6, 2.2);
      this.alpha.spawn({
        x: pos.x + dir.x * 0.05, y: pos.y + dir.y * 0.05, z: pos.z + dir.z * 0.05,
        vx: dir.x * s + rnd(-0.25, 0.25), vy: dir.y * s + rnd(0.05, 0.4), vz: dir.z * s + rnd(-0.25, 0.25),
        size: rnd(0.05, 0.09), grow: rnd(0.35, 0.7), life: rnd(0.7, 1.5), drag: 2.6, gravity: -0.25,
        r: 0.55, g: 0.54, b: 0.52, alpha: rnd(0.1, 0.18), soft: 1, rotVel: rnd(-1, 1),
      });
    }
  }

  portSmoke(pos, vel) {
    this.alpha.spawn({
      x: pos.x, y: pos.y, z: pos.z, vx: vel.x * 0.12, vy: 0.25, vz: vel.z * 0.12,
      size: 0.03, grow: 0.3, life: 0.6, drag: 3, gravity: -0.3, r: 0.6, g: 0.6, b: 0.6, alpha: 0.11, soft: 1,
    });
  }

  wisp(pos) {
    this.alpha.spawn({
      x: pos.x, y: pos.y, z: pos.z, vx: rnd(-0.05, 0.05), vy: rnd(0.2, 0.45), vz: rnd(-0.05, 0.05),
      size: 0.02, grow: 0.16, life: rnd(1.0, 1.8), drag: 0.6, gravity: -0.1, r: 0.62, g: 0.62, b: 0.62, alpha: 0.1, soft: 1, fadeIn: 0.15,
    });
  }

  // muzzle blast of somebody else's gun, seen from outside
  npcFlash(pos, dir, kind = 'rifle') {
    const k = kind === 'shotgun' ? 1.5 : kind === 'pistol' ? 0.7 : 1;
    this.add.spawn({ x: pos.x + dir.x * 0.06, y: pos.y + dir.y * 0.06, z: pos.z + dir.z * 0.06, size: 0.2 * k, life: 0.045, r: 3.4, g: 2.5, b: 1.5, alpha: 0.95, soft: 1 });
    this.add.spawn({ x: pos.x + dir.x * 0.16, y: pos.y + dir.y * 0.16, z: pos.z + dir.z * 0.16, vx: dir.x * 6, vy: dir.y * 6, vz: dir.z * 6, size: 0.12 * k, life: 0.04, r: 3.0, g: 1.9, b: 0.9, alpha: 0.8, soft: 1, stretch: 0.03 });
    for (let i = 0; i < 3; i++) {
      const s = rnd(5, 16);
      this.add.spawn({
        x: pos.x, y: pos.y, z: pos.z, vx: dir.x * s + rnd(-2, 2), vy: dir.y * s + rnd(-1.5, 2), vz: dir.z * s + rnd(-2, 2),
        size: rnd(0.005, 0.009), life: rnd(0.05, 0.14), gravity: 6, stretch: 0.03, r: 3.2, g: 1.9, b: 0.7, alpha: 1, soft: 0.3,
      });
    }
    this.muzzleSmoke(pos, dir, kind === 'shotgun' ? 4 : 2);
    this.flashes.push({ x: pos.x + dir.x * 0.25, y: pos.y + dir.y * 0.25, z: pos.z + dir.z * 0.25, k });
  }

  /**
   * Bullet striking a prop. n = surface normal, dir = incoming direction,
   * material: 'concrete' | 'wood' | 'metal' | 'sand' | 'rubber'. exit = true for the far side of a through-shot.
   */
  propImpact(p, n, dir, material = 'concrete', exit = false) {
    // debris leaves along the mirror direction blended with the normal
    const dn = dir.x * n.x + dir.y * n.y + dir.z * n.z;
    let rx = dir.x - 2 * dn * n.x, ry = dir.y - 2 * dn * n.y, rz = dir.z - 2 * dn * n.z;
    if (exit) { rx = dir.x; ry = dir.y; rz = dir.z; }
    rx = rx * 0.45 + n.x * 0.75; ry = ry * 0.45 + n.y * 0.75; rz = rz * 0.45 + n.z * 0.75;
    const ox = p.x + n.x * 0.015, oy = p.y + n.y * 0.015, oz = p.z + n.z * 0.015;
    const dust = (count, r, g, b, alpha, size, speed) => {
      for (let i = 0; i < count; i++) {
        const s = rnd(0.4, 1) * speed;
        this.alpha.spawn({
          x: ox, y: oy, z: oz, vx: rx * s + rnd(-0.45, 0.45), vy: ry * s + rnd(-0.1, 0.6), vz: rz * s + rnd(-0.45, 0.45),
          size: rnd(0.6, 1.1) * size, grow: rnd(0.4, 0.9), life: rnd(0.7, 1.6), drag: 3.4, gravity: -0.1,
          r, g, b, alpha: rnd(0.6, 1) * alpha, soft: 1, rotVel: rnd(-1.5, 1.5),
        });
      }
    };
    const chips = (count, r, g, b, size, speed, stretch = 0.012) => {
      for (let i = 0; i < count; i++) {
        const s = rnd(0.25, 1) * speed;
        this.alpha.spawn({
          x: ox, y: oy, z: oz, vx: rx * s + rnd(-1.5, 1.5), vy: ry * s + rnd(-0.6, 2), vz: rz * s + rnd(-1.5, 1.5),
          size: rnd(0.5, 1.2) * size, life: rnd(0.5, 1.2), gravity: 9.8, drag: 0.5, r, g, b, alpha: 1, soft: 0, stretch, kind: 2,
        });
      }
    };
    const sparks = (count, speed) => {
      for (let i = 0; i < count; i++) {
        const s = rnd(0.3, 1) * speed;
        this.add.spawn({
          x: ox, y: oy, z: oz, vx: rx * s + rnd(-3, 3), vy: ry * s + rnd(-1.5, 3), vz: rz * s + rnd(-3, 3),
          size: rnd(0.005, 0.01), life: rnd(0.08, 0.3), gravity: 9.8, stretch: 0.035, r: 3.5, g: 2.1, b: 0.8, alpha: 1, soft: 0.3,
        });
      }
    };
    if (material === 'wood') {
      dust(3, 0.5, 0.42, 0.32, 0.2, 0.06, 1.6);
      chips(exit ? 14 : 9, 0.5, 0.38, 0.24, 0.016, 5, 0.03);
    } else if (material === 'metal') {
      sparks(exit ? 6 : 14, 13);
      dust(2, 0.4, 0.4, 0.4, 0.14, 0.05, 1.2);
      this.add.spawn({ x: ox, y: oy, z: oz, size: 0.14, life: 0.05, r: 2.4, g: 1.7, b: 0.9, alpha: 0.7, soft: 1 });
    } else if (material === 'sand') {
      dust(7, 0.55, 0.48, 0.36, 0.3, 0.1, 2.2);
      chips(12, 0.5, 0.43, 0.31, 0.009, 4, 0.01);
    } else if (material === 'rubber') {
      dust(3, 0.12, 0.12, 0.12, 0.22, 0.06, 1.3);
      chips(6, 0.05, 0.05, 0.05, 0.012, 4, 0.015);
    } else {
      dust(6, 0.5, 0.47, 0.43, 0.26, 0.09, 2.4);
      chips(10, 0.36, 0.34, 0.31, 0.012, 6);
      sparks(4, 11);
      this.add.spawn({ x: ox, y: oy, z: oz, size: 0.13, life: 0.05, r: 2.2, g: 1.5, b: 0.8, alpha: 0.5, soft: 1 });
    }
  }

  // bullet striking the concrete floor. dir = incoming direction
  floorImpact(p, dir) {
    // reflected direction biased upward
    const rx = dir.x, ry = Math.abs(dir.y) + 0.35, rz = dir.z;
    for (let i = 0; i < 6; i++) {
      const s = rnd(0.5, 2.6);
      this.alpha.spawn({
        x: p.x, y: p.y + 0.02, z: p.z,
        vx: rx * s * 0.6 + rnd(-0.5, 0.5), vy: ry * s * 0.7 + rnd(0.1, 0.8), vz: rz * s * 0.6 + rnd(-0.5, 0.5),
        size: rnd(0.06, 0.12), grow: rnd(0.5, 1.1), life: rnd(0.8, 1.9), drag: 3.2, gravity: -0.12,
        r: 0.5, g: 0.47, b: 0.43, alpha: rnd(0.16, 0.3), soft: 1, rotVel: rnd(-1.5, 1.5),
      });
    }
    for (let i = 0; i < 10; i++) {
      const s = rnd(1.5, 6.5);
      this.alpha.spawn({
        x: p.x, y: p.y + 0.01, z: p.z,
        vx: rx * s * 0.5 + rnd(-1.6, 1.6), vy: ry * s * 0.6 + rnd(0.4, 2.2), vz: rz * s * 0.5 + rnd(-1.6, 1.6),
        size: rnd(0.006, 0.018), life: rnd(0.5, 1.2), gravity: 9.8, drag: 0.4,
        r: 0.36, g: 0.34, b: 0.31, alpha: 1, soft: 0, stretch: 0.012, kind: 2,
      });
    }
    for (let i = 0; i < 5; i++) {
      const s = rnd(4, 14);
      this.add.spawn({
        x: p.x, y: p.y + 0.01, z: p.z,
        vx: rx * s + rnd(-3, 3), vy: ry * s * 0.8 + rnd(0.5, 3), vz: rz * s + rnd(-3, 3),
        size: rnd(0.006, 0.011), life: rnd(0.08, 0.22), gravity: 9.8, stretch: 0.035,
        r: 3.5, g: 2.1, b: 0.8, alpha: 1, soft: 0.3,
      });
    }
    this.add.spawn({ x: p.x, y: p.y + 0.03, z: p.z, size: 0.16, life: 0.05, r: 2.2, g: 1.5, b: 0.8, alpha: 0.6, soft: 1 });
  }

  update(dt, rdt) {
    if (this.flashT > 0) {
      this.flashT -= rdt;
      const k = Math.max(0, this.flashT / 0.045);
      for (const m of this.flash.children) m.material.opacity = k;
      if (this.flashT <= 0) this.flash.visible = false;
    }
    // other shooters' flashes light their surroundings for a couple of frames
    for (const f of this.flashes) {
      let slot = this.npcLights[0];
      for (const s of this.npcLights) if (s.t < slot.t) slot = s;
      slot.light.position.set(f.x, f.y, f.z);
      slot.t = 0.05;
      slot.k = f.k;
    }
    this.flashes.length = 0;
    for (const s of this.npcLights) {
      s.t = Math.max(0, s.t - rdt);
      s.light.intensity = s.t > 0 ? 26 * (s.k || 1) * (s.t / 0.05) : 0;
    }
    this.alpha.update(dt);
    this.add.update(dt);
  }
}
