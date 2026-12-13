// First-person controller: mouse look, walk / sprint / crouch / jump, head bob and view recoil.
import * as THREE from 'three';

const WALK = 3.0;
const SPRINT = 5.9;
const CROUCH = 1.7;
const ADS_SPEED = 2.0;
const EYE_STAND = 1.68;
const EYE_CROUCH = 1.05;

export class Player {
  constructor(camera, dom) {
    this.camera = camera;
    this.dom = dom;
    this.pos = new THREE.Vector3(0, 0, 0);
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.onGround = true;
    this.crouch = 0; // 0..1
    this.crouching = false;
    this.sprinting = false;
    this.ads = 0; // set by weapon
    this.keys = new Set();
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.lookDX = 0; // smoothed look delta for weapon sway (rad/s)
    this.lookDY = 0;
    this.sensitivity = 0.0021;
    this.locked = false;
    this.bobPhase = 0;
    this.bobAmp = 0;
    this.speed = 0;
    this.landKick = 0;
    this.landVel = 0;
    this.stepFlag = false; // set true on the frame a footstep lands
    // recoil: view offsets that spring back
    this.recoilPitch = 0;
    this.recoilYaw = 0;
    this.recoilPitchVel = 0;
    this.recoilYawVel = 0;
    this.shake = 0;
    this.roll = 0;
    this.fovBase = 74;
    this.fovKick = 0;
    this.eye = new THREE.Vector3();
    this.forward = new THREE.Vector3();
    this.collide = null; // (pos) => void : push the feet position out of obstacles
    this.groundAt = null; // (x, z, y) => height of the floor / stair under feet near height y (null: flat ground)
    this.stepLag = 0; // eye lags a little behind sudden changes in floor height
    this.camCollide = null; // (from, to) => 0..1 : how far a third-person camera may back off
    this.pad = { moveX: 0, moveY: 0, lookX: 0, lookY: 0, sprint: false, jump: false, lean: 0, sens: 2.6 };
    this.lean = 0; // -1 leaning left .. +1 leaning right (smoothed)
    this.leanOut = 0; // how far the head actually got (walls stop it)
    this.shoulder = 1; // third person: +1 camera over the right shoulder, -1 over the left
    this.shoulderS = 1;
    this.thirdPerson = false;
    this.tp = 0; // 0 first person .. 1 third person
    this.tpDist = 1;
    this.frozen = false; // no input (dead)
    this.flinchP = 0; this.flinchY = 0; this.flinchPV = 0; this.flinchYV = 0;
    this.camPos = new THREE.Vector3();

    document.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'KeyC') this.crouching = !this.crouching;
      if (['Space', 'Tab'].includes(e.code)) e.preventDefault();
    });
    document.addEventListener('keyup', (e) => this.keys.delete(e.code));
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.dom;
      if (!this.locked) this.keys.clear();
    });
    window.addEventListener('blur', () => this.keys.clear());
  }

  lock() {
    const p = this.dom.requestPointerLock?.({ unadjustedMovement: true });
    if (p && p.catch) p.catch(() => this.dom.requestPointerLock());
  }

  addRecoil(pitch, yaw) {
    this.recoilPitchVel += pitch;
    this.recoilYawVel += yaw;
  }

  /** View punch from being hit (radians / second of initial velocity). */
  addFlinch(pitch, yaw) {
    this.flinchPV += pitch;
    this.flinchYV += yaw;
  }

  update(dt, rdt) {
    // ---- look
    const sens = this.sensitivity * (1 - this.ads * 0.42);
    const P = this.pad;
    const padK = this.frozen ? 0 : P.sens * (1 - this.ads * 0.5) * rdt;
    const dYaw = this.frozen ? 0 : -this.mouseDX * sens - P.lookX * padK;
    const dPitch = this.frozen ? 0 : -this.mouseDY * sens - P.lookY * padK * 0.72;
    this.yaw += dYaw;
    this.pitch = THREE.MathUtils.clamp(this.pitch + dPitch, -1.5, 1.5);
    this.mouseDX = 0;
    this.mouseDY = 0;
    const k = 1 - Math.exp(-rdt * 18);
    this.lookDX += (dYaw / Math.max(rdt, 1e-4) - this.lookDX) * k;
    this.lookDY += (dPitch / Math.max(rdt, 1e-4) - this.lookDY) * k;

    // ---- move
    const K = this.keys;
    let mx = (K.has('KeyD') ? 1 : 0) - (K.has('KeyA') ? 1 : 0) + P.moveX;
    let mz = (K.has('KeyS') ? 1 : 0) - (K.has('KeyW') ? 1 : 0) + P.moveY;
    if (this.frozen) mx = mz = 0;
    const mag = Math.min(1, Math.hypot(mx, mz));
    const moving = mag > 0.08;
    this.blockSprint = Math.max(0, (this.blockSprint || 0) - dt);
    this.sprinting = moving && mz < -0.5 * mag && (K.has('ShiftLeft') || K.has('ShiftRight') || P.sprint) && !this.crouching && this.ads < 0.3 && this.blockSprint <= 0;
    let maxSpeed = this.sprinting ? SPRINT : WALK;
    maxSpeed = THREE.MathUtils.lerp(maxSpeed, CROUCH, this.crouch);
    maxSpeed = THREE.MathUtils.lerp(maxSpeed, Math.min(maxSpeed, ADS_SPEED), this.ads);
    // ---- lean (Q / E): the head goes out to the side, the feet stay
    const leanT = this.frozen || this.sprinting || !this.onGround ? 0 : THREE.MathUtils.clamp((K.has('KeyE') ? 1 : 0) - (K.has('KeyQ') ? 1 : 0) + (P.lean || 0), -1, 1);
    this.lean += (leanT - this.lean) * (1 - Math.exp(-dt * 9));
    if (leanT === 0 && Math.abs(this.lean) < 0.003) this.lean = 0;
    maxSpeed *= 1 - 0.5 * Math.abs(this.lean);
    maxSpeed *= this.sprinting ? 1 : Math.max(0.35, mag);
    const len = Math.hypot(mx, mz) || 1;
    mx /= len;
    mz /= len;
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const wx = (mx * cos + mz * sin) * maxSpeed;
    const wz = (-mx * sin + mz * cos) * maxSpeed;
    const accel = this.onGround ? (moving ? 11 : 9) : 1.6;
    const a = 1 - Math.exp(-dt * accel);
    this.vel.x += ((moving ? wx : 0) - this.vel.x) * a;
    this.vel.z += ((moving ? wz : 0) - this.vel.z) * a;
    if (this.onGround && (K.has('Space') || P.jump) && this.crouch < 0.3 && !this.frozen) {
      this.vel.y = 4.4;
      this.onGround = false;
    }
    this.vel.y -= 13.5 * dt;
    const y0 = this.pos.y;
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    if (!this.onGround) this.pos.y += this.vel.y * dt;
    if (this.collide) this.collide(this.pos);
    // the floor under the feet: the ground, a stair flight, an upper storey
    const gy = this.groundAt ? this.groundAt(this.pos.x, this.pos.z, this.pos.y) : 0;
    if (this.onGround) {
      if (gy < this.pos.y - 0.6) {
        this.onGround = false; // walked off an edge
        this.vel.y = 0;
      } else {
        this.pos.y = gy;
        this.vel.y = 0;
        // stairs are smooth ramps; anything sharper (a kerb, a threshold) is taken up by the eye
        const step = gy - y0;
        if (Math.abs(step) > 0.05 && Math.abs(step) > 5 * dt) this.stepLag = THREE.MathUtils.clamp(this.stepLag - step, -0.5, 0.5);
      }
    } else if (this.pos.y <= gy && this.vel.y <= 0) {
      this.landVel -= Math.min(2.6, -this.vel.y * 0.16);
      this.fallSpeed = -this.vel.y; // read (and cleared) by the game: long drops hurt
      this.stepFlag = true;
      this.pos.y = gy;
      this.vel.y = 0;
      this.onGround = true;
    }
    this.stepLag *= Math.exp(-dt * 13);
    this.speed = Math.hypot(this.vel.x, this.vel.z);

    // ---- crouch
    this.crouch += ((this.crouching ? 1 : 0) - this.crouch) * (1 - Math.exp(-dt * 9));

    // ---- head bob
    const sp = this.onGround ? this.speed : 0;
    const targetAmp = Math.min(1, sp / WALK);
    this.bobAmp += (targetAmp - this.bobAmp) * (1 - Math.exp(-dt * 8));
    const prevPhase = this.bobPhase;
    this.bobPhase += dt * (4.6 + sp * 1.45) * (sp > 0.2 ? 1 : 0);
    if (sp > 0.6 && Math.floor(prevPhase / Math.PI) !== Math.floor(this.bobPhase / Math.PI)) this.stepFlag = true;
    const sprintF = this.sprinting ? 1.7 : 1;
    const bobY = Math.sin(this.bobPhase * 2) * 0.017 * this.bobAmp * sprintF * (1 - this.ads * 0.6);
    const bobX = Math.cos(this.bobPhase) * 0.013 * this.bobAmp * sprintF * (1 - this.ads * 0.6);

    // landing dip spring
    this.landVel += (-this.landKick * 90 - this.landVel * 13) * dt;
    this.landKick += this.landVel * dt;

    // ---- recoil springs (kick comes in as velocity, then recovers most of the way)
    this.recoilPitchVel += (-this.recoilPitch * 62 - this.recoilPitchVel * 11.5) * dt;
    this.recoilPitch += this.recoilPitchVel * dt;
    this.recoilYawVel += (-this.recoilYaw * 62 - this.recoilYawVel * 11.5) * dt;
    this.recoilYaw += this.recoilYawVel * dt;
    this.shake *= Math.exp(-dt * 9);
    this.fovKick *= Math.exp(-dt * 12);
    this.flinchPV += (-this.flinchP * 90 - this.flinchPV * 12) * dt;
    this.flinchP += this.flinchPV * dt;
    this.flinchYV += (-this.flinchY * 90 - this.flinchYV * 12) * dt;
    this.flinchY += this.flinchYV * dt;

    // strafe lean
    const lateral = this.vel.x * cos - this.vel.z * sin;
    this.roll += (-lateral * 0.0075 - this.roll) * (1 - Math.exp(-dt * 7));

    // ---- camera
    const eyeH = THREE.MathUtils.lerp(EYE_STAND, EYE_CROUCH, this.crouch);
    const cam = this.camera;
    const sx = (Math.random() - 0.5) * this.shake;
    const sy = (Math.random() - 0.5) * this.shake;
    // third person: the view backs off over the right shoulder; the eye stays in the head
    this.tp += ((this.thirdPerson ? 1 : 0) - this.tp) * (1 - Math.exp(-rdt * 9));
    if (Math.abs(this.tp - (this.thirdPerson ? 1 : 0)) < 0.002) this.tp = this.thirdPerson ? 1 : 0;
    const tp = this.tp;
    const bk = 1 - tp * 0.85; // little head bob once the camera is outside the head
    cam.position.set(this.pos.x + bobX * cos * bk, this.pos.y + this.stepLag + eyeH + (bobY + this.landKick) * bk, this.pos.z - bobX * sin * bk);
    // lean: slide the head sideways (as far as the wall allows), dip and tilt
    if (this.lean !== 0) {
      const reach = (0.4 - 0.08 * this.crouch) * this.lean;
      const piv = this._piv || (this._piv = new THREE.Vector3()), want = this._want || (this._want = new THREE.Vector3());
      piv.copy(cam.position);
      want.set(piv.x + cos * reach * 1.45, piv.y, piv.z - sin * reach * 1.45);
      const kL = this.camCollide ? Math.min(1, this.camCollide(piv, want) * 1.45) : 1;
      this.leanOut += (reach * kL - this.leanOut) * (1 - Math.exp(-rdt * 20));
    } else this.leanOut *= Math.exp(-rdt * 14);
    cam.position.x += cos * this.leanOut;
    cam.position.z -= sin * this.leanOut;
    cam.position.y -= Math.abs(this.leanOut) * 0.16;
    cam.rotation.set(this.pitch + this.recoilPitch * (1 - tp * 0.5) + sy + this.flinchP, this.yaw + this.recoilYaw * (1 - tp * 0.5) + sx + this.flinchY, (this.roll + bobX * 0.35) * bk - this.leanOut * 0.42 * (1 - tp * 0.7), 'YXZ');
    this.eye.copy(cam.position);
    if (tp > 0) {
      cam.updateMatrix();
      const e = cam.matrix.elements;
      // which shoulder: the chosen one, or the side being leaned out of
      const shT = Math.abs(this.lean) > 0.35 ? Math.sign(this.lean) : this.shoulder;
      this.shoulderS += (shT - this.shoulderS) * (1 - Math.exp(-rdt * 9));
      const back = THREE.MathUtils.lerp(2.35, 1.25, this.ads), right = THREE.MathUtils.lerp(0.5, 0.42, this.ads) * this.shoulderS, up = THREE.MathUtils.lerp(0.14, 0.08, this.ads) + 0.1 * this.crouch;
      // shoulder pivot first (never through a wall), then straight back from it
      const piv = this._piv || (this._piv = new THREE.Vector3()), want = this._want || (this._want = new THREE.Vector3());
      piv.copy(cam.position);
      want.set(piv.x + e[0] * right * tp + e[4] * up * tp, piv.y + e[1] * right * tp + e[5] * up * tp, piv.z + e[2] * right * tp + e[6] * up * tp);
      const k1 = this.camCollide ? this.camCollide(piv, want) : 1;
      piv.lerp(want, k1);
      want.set(piv.x + e[8] * back * tp, piv.y + e[9] * back * tp, piv.z + e[10] * back * tp);
      if (want.y < 0.2) want.y = 0.2;
      if (want.y < this.pos.y + 0.15 && this.onGround) want.y = this.pos.y + 0.15; // never under the floor stood on
      const k2 = this.camCollide ? this.camCollide(piv, want) : 1;
      this.tpDist += (k2 - this.tpDist) * (1 - Math.exp(-rdt * (k2 < this.tpDist ? 30 : 6)));
      cam.position.lerpVectors(piv, want, Math.min(k2, this.tpDist));
    }
    this.camPos.copy(cam.position);
    const fov = this.fovBase * (1 - this.ads * (0.27 - tp * 0.07)) + (this.sprinting ? 4 : 0) * this.bobAmp + this.fovKick;
    if (Math.abs(cam.fov - fov) > 0.01) {
      cam.fov += (fov - cam.fov) * (1 - Math.exp(-rdt * 14));
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld(true);
    cam.getWorldDirection(this.forward);
  }
}
