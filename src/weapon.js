// Weapon handling: the player's three guns (carbine, pistol, pump shotgun). Viewmodel pose, recoil,
// fire control, weapon switching and the reload sequences. Everything weapon-specific that is plain
// data lives in weapondefs.js; the models come from gunmodel.js.
import * as THREE from 'three';
import { buildWeaponModel, buildMaterials, buildMagazine, buildPistolMagazine, shellGeometry, shellMaterials } from './gunmodel.js';
import { WEAPONS, WEAPON_ORDER, modeLabel } from './weapondefs.js';
import { ArmsDriver } from './fparmsrig.js';

const V3 = THREE.Vector3;
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const ramp = (t, a, b) => smooth((t - a) / (b - a));
const lerp = THREE.MathUtils.lerp;
const clamp = THREE.MathUtils.clamp;
const rnd = (r) => r[0] + Math.random() * r[1]; // [base, random]

class Spring3 {
  constructor(k, c) {
    this.x = new V3();
    this.v = new V3();
    this.k = k;
    this.c = c;
  }
  step(dt, target = null) {
    // semi-implicit, sub-stepped for stability at low frame rates
    const n = Math.max(1, Math.ceil(dt / 0.006));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const tx = target ? target.x : 0, ty = target ? target.y : 0, tz = target ? target.z : 0;
      this.v.x += (-(this.x.x - tx) * this.k - this.v.x * this.c) * h;
      this.v.y += (-(this.x.y - ty) * this.k - this.v.y * this.c) * h;
      this.v.z += (-(this.x.z - tz) * this.k - this.v.z * this.c) * h;
      this.x.addScaledVector(this.v, h);
    }
  }
  set(k, c) {
    this.k = k;
    this.c = c;
  }
  reset() {
    this.x.set(0, 0, 0);
    this.v.set(0, 0, 0);
  }
}

export class Weapon {
  constructor({ gfx, player, fx, debris, audio, hud, onShot, materials, look }) {
    this.gfx = gfx;
    this.player = player;
    this.fx = fx;
    this.debris = debris;
    this.audio = audio;
    this.hud = hud;
    this.onShot = onShot; // (origin, dir, info) => end point; info = { weapon, pellet, pellets, energy, muzzle }

    /** When false every input is ignored and nothing fires (the pose still updates). */
    this.enabled = true;
    /** Optional callbacks: onFire(kind), onDry(kind), onReloadStart(kind, duration), onReloadEnd(kind),
     *  onPump(), onShellInsert(), onSwitch(kind), onThrowRelease(kind, pos, dir), onMeleeHit(pos, dir). */
    this.events = {};
    this._fxSource = null;

    this.M = materials || buildMaterials();
    // rig = camera-space root of the viewmodel (toggled by debug cameras); view = the guns, posed
    // every frame; arms = the first-person arms, IK'd onto the gun in view
    this.rig = new THREE.Group();
    this.rig.name = 'viewmodel';
    this.view = new THREE.Group();
    this.view.name = 'viewmodelGuns';
    this.rig.add(this.view);
    gfx.camera.add(this.rig);
    /** 0..1 from the game: something is right in front of the muzzle (pulls the weapon to low ready).
     *  Combined with wallDist (metres to the nearest thing straight ahead, also set by the game). */
    this.obstruct = 0;

    // one slot per carried weapon: model + independent ammunition state
    this.slots = {};
    for (const kind of WEAPON_ORDER) this.slots[kind] = this._makeSlot(kind);

    // muzzle flash light + flash cards (re-parented to whichever muzzle is in use)
    // muzzle-flash light: short range, physical falloff, a frame or two long. It sits ~0.3-1 m
    // from the nearest wall, so anything like a lamp's intensity turns the room white for a frame.
    this.flashLight = new THREE.PointLight(0xffa458, 0, 7, 2);
    this.flashLight.position.set(0, 0.02, -0.12);
    fx.attachFlash(this.slots.rifle.parts.muzzle);

    // shared state
    this.trigger = false;
    this.triggerPressed = false;
    this.adsTarget = 0; // 0..1, see setAds()
    this.ads = 0;
    this.sprint = 0;
    this.fireTimer = 0;
    this.bloom = 0;
    this.reloadT = -1; // seconds into the reload, -1 when idle
    this.reloadDur = 0; // total length of the running reload (an estimate for the shotgun)
    this.reloadEmpty = false;
    this.reloadEvents = null;
    this.reloadPhase = ''; // 'mag' | 'in' | 'shell' | 'rack' | 'out'
    this.shellT = 0; // 0..1 through the current shell insertion (shotgun)
    this.boltT = 1; // 0..1 bolt / slide cycle
    this.boltPos = 0;
    this.pumpT = -1; // seconds into the pump cycle, -1 when idle
    this.pumpPos = 0; // 0..1 pump travel
    this.trigPull = 0;
    this.time = 0;
    this.shotsFired = 0;
    this.shotsInBurst = 0;
    this.switching = 0; // 0 = up, 1 = fully lowered
    this._switchPhase = 0; // 0 idle, 1 lowering, 2 raising
    this._switchTo = null;
    this._fireBuf = 0;
    this._reloadT0 = 0;
    this._reloadStop = false;
    this._reloadQueued = false;
    this._phaseT = 0;
    this._shellIn = false;
    this._outFrom = 1;
    this._pumpDelay = 0;
    this._pumpEv = null;
    this._lift = 0;
    this._wheelT = 0;
    this.kickPos = new Spring3(420, 27);
    this.kickRot = new Spring3(330, 21);
    this.sway = new Spring3(140, 17);
    this.swayPos = new Spring3(120, 15);
    this._pose = new Float32Array(6);
    this._e = new THREE.Euler();
    this._q = new THREE.Quaternion();
    this._v = new V3();
    this._v2 = new V3();
    this._m = new THREE.Matrix4();
    this._m2 = new THREE.Matrix4();

    this._equip('rifle');
    // first-person arms (look: the player's outfit colours, see human.js playerLook)
    this.armsDriver = new ArmsDriver(this, look || undefined);
    this.arms = this.armsDriver.arms;
    this.rig.add(this.armsDriver.root);
    this._melee = null;
    this._throwS = null;

    // ---- mouse / keyboard (all routed through the public input methods) --------------------
    const dom = gfx.renderer.domElement;
    document.addEventListener('mousedown', (e) => {
      if (!player.locked) return;
      if (e.button === 0) this.setTrigger(true);
      if (e.button === 2) this.setAds(true);
    });
    document.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.setTrigger(false);
      if (e.button === 2) this.setAds(false);
    });
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      if (e.code === 'KeyR') this.startReload();
      if (e.code === 'KeyB') this.toggleMode();
      if (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3') this.switchTo(WEAPON_ORDER[Number(e.code.slice(5)) - 1]);
    });
    document.addEventListener('wheel', (e) => {
      if (!player.locked || !e.deltaY) return;
      const now = performance.now();
      if (now - this._wheelT < 160) return; // one step per notch / trackpad flick
      this._wheelT = now;
      this.cycle(e.deltaY > 0 ? 1 : -1);
    }, { passive: true });
  }

  _makeSlot(kind) {
    const def = WEAPONS[kind];
    const built = buildWeaponModel(kind, this.M, { suppressed: !!WEAPONS[kind].suppressed });
    const s = {
      kind,
      def,
      built,
      gun: built.gun,
      parts: built.parts,
      sightHeight: built.sightHeight,
      // the sight line sits exactly on the camera axis
      poseAds: [0, -built.sightHeight, def.view.adsZ, 0, 0, 0],
      mag: def.magSize, // rounds in the magazine / tube
      chambered: true,
      boltLocked: false, // bolt or slide held open on an empty magazine
      magOut: false, // magazine dropped and not yet replaced
      spent: false, // fired hull still in the chamber (shotgun)
      mode: 0, // index into def.modes
      heat: 0,
      spare: null, // fresh magazine / shell shown during the reload
    };
    built.gun.visible = false;
    this.view.add(built.gun);
    if (def.reload.type === 'mag') {
      s.spare = kind === 'pistol' ? buildPistolMagazine(this.M, true) : buildMagazine(this.M, true);
    } else {
      const g = shellGeometry(false);
      g.rotateX(-Math.PI / 2); // crimp towards the muzzle
      s.spare = new THREE.Mesh(g, shellMaterials(this.M));
      s.spare.name = 'spareShell';
    }
    s.spare.visible = false;
    built.gun.add(s.spare);
    s.spare.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
    return s;
  }

  // make `kind` the weapon in hand (no animation; see switchTo)
  _equip(kind) {
    const prev = this.slot;
    if (prev) {
      prev.gun.visible = false;
      prev.spare.visible = false;
    }
    const s = this.slots[kind];
    this.slot = s;
    /** 'rifle' | 'pistol' | 'shotgun' */
    this.kind = kind;
    /** entry of WEAPONS for the weapon in hand */
    this.def = s.def;
    /** { gun, parts, sightHeight, sightZ, ... } of the weapon in hand */
    this.model = s.built;
    this.gun = s.gun;
    this.parts = s.parts;
    this.sightHeight = s.sightHeight;
    this.poseAds = s.poseAds;
    this.spareMag = s.spare;
    s.gun.visible = true;
    if (s.parts.mag) s.parts.mag.visible = !s.magOut;
    const r = s.def.recoil;
    const h = s.def.handling;
    this.kickPos.set(r.springPos[0], r.springPos[1]);
    this.kickRot.set(r.springRot[0], r.springRot[1]);
    this.sway.set(h.swaySpring[0], h.swaySpring[1]);
    this.swayPos.set(h.swayPosSpring[0], h.swayPosSpring[1]);
    this.kickPos.reset();
    this.kickRot.reset();
    this.bloom = 0;
    this.fireTimer = 0;
    this._fireBuf = 0;
    this.boltT = 1;
    this.pumpT = -1;
    this.pumpPos = 0;
    this._lift = 0;
    this._reloadQueued = false;
    this.shotsInBurst = 0;
    this._attachFx();
    this.updateHud();
  }

  // ---- state accessors (per-weapon state lives in the slot) ----------------------------------
  get mag() { return this.slot.mag; }
  set mag(v) { this.slot.mag = v; }
  get chambered() { return this.slot.chambered; }
  set chambered(v) { this.slot.chambered = v; }
  get boltLocked() { return this.slot.boltLocked; }
  set boltLocked(v) { this.slot.boltLocked = v; }
  get heat() { return this.slot.heat; }
  set heat(v) { this.slot.heat = v; }
  get rounds() { return this.slot.mag + (this.slot.chambered ? 1 : 0); }
  /** current fire mode: 'auto' | 'semi' | 'pump' */
  get mode() { return this.def.modes[this.slot.mode]; }
  get auto() { return this.mode === 'auto'; }
  set auto(v) {
    const i = this.def.modes.indexOf(v ? 'auto' : 'semi');
    if (i >= 0) this.slot.mode = i;
  }
  get reloading() { return this.reloadT >= 0; }
  get adsHeld() { return this.adsTarget > 0.01; }
  set adsHeld(v) { this.adsTarget = v ? 1 : 0; }
  /** hides / shows the whole first-person viewmodel (independent of rig.visible) */
  get viewVisible() { return this.view.visible; }
  set viewVisible(v) {
    this.view.visible = !!v;
    if (this.armsDriver) this.armsDriver.root.visible = !!v && !(this.player.tp > 0.5);
  }
  /** true while a reload, weapon change, throw or melee strike is running */
  get busy() { return this.reloadT >= 0 || this._switchPhase !== 0 || !!this._melee || !!this._throwS; }
  /** null, or { muzzle, eject[, mag] } Object3Ds (gun-space orientation) that all muzzle flash,
   *  smoke, tracer origins, casing ejection and dropped magazines should come from instead of the
   *  viewmodel, e.g. the parts of a third-person world model. */
  get fxSource() { return this._fxSource; }
  set fxSource(v) {
    this._fxSource = v || null;
    this._attachFx();
  }

  // ---- input (mouse / keyboard above, or a gamepad layer) --------------------------------------
  setTrigger(down) {
    down = !!down;
    if (down && !this.enabled) return;
    if (down && !this.trigger) {
      this.triggerPressed = true;
      this._fireBuf = this.def.fireBuffer;
    }
    this.trigger = down;
  }

  /** true / false, or an analogue amount 0..1 (trigger travel; fully aimed from about 0.8) */
  setAds(v) {
    const t = typeof v === 'number' ? smooth((v - 0.1) / 0.7) : v ? 1 : 0;
    if (!this.enabled && t > 0) return;
    this.adsTarget = t;
  }

  toggleMode() {
    if (!this.enabled) return;
    const n = this.def.modes.length;
    if (n < 2) return;
    this.slot.mode = (this.slot.mode + 1) % n;
    this._play(this.def.sounds.mode);
    if (this.armsDriver) this.armsDriver.selT = 0; // thumb flicks the selector
    this.updateHud();
  }

  /** start lowering the current weapon and raise `kind` ('rifle' | 'pistol' | 'shotgun') */
  switchTo(kind) {
    if (!this.enabled || !this.slots[kind] || this._throwS || this._melee) return false;
    if (kind === (this._switchTo || this.kind)) return false;
    if (kind === this.kind) {
      // changed their mind while lowering: bring the same gun back up
      this._switchTo = null;
      this._switchPhase = 2;
      return true;
    }
    this._switchTo = kind;
    if (this._switchPhase !== 1) {
      this._switchPhase = 1;
      this._cancelReload();
      this._play(this.def.sounds.holster);
    }
    return true;
  }

  /** next (dir > 0) / previous weapon */
  cycle(dir) {
    const n = WEAPON_ORDER.length;
    const i = WEAPON_ORDER.indexOf(this._switchTo || this.kind);
    return this.switchTo(WEAPON_ORDER[(i + (dir > 0 ? 1 : n - 1)) % n]);
  }

  updateHud() {
    const hud = this.hud;
    if (!hud) return;
    const n = this.rounds;
    if (hud.ammo) hud.ammo(n, modeLabel(this.def, this.mode), n <= this.def.lowAmmo);
    if (hud.weapon) hud.weapon(this.kind, this.def);
  }

  _play(name, vol) {
    if (!name || !this.audio) return;
    try {
      this.audio.play(name, vol);
    } catch (e) {
      /* an unknown / broken sound must never break the weapon */
    }
  }

  // ---- effect anchors --------------------------------------------------------------------------
  _fxMuzzle() {
    return (this._fxSource && this._fxSource.muzzle) || this.parts.muzzle;
  }

  _attachFx() {
    const m = this._fxMuzzle();
    if (this.fx.flash && this.fx.flash.parent !== m) m.add(this.fx.flash);
    if (this.flashLight.parent !== m) m.add(this.flashLight);
  }

  // world matrix of the (seated) magazine of the gun the effects come from (out = Matrix4)
  _fxGunMatrix(out) {
    const src = this._fxSource;
    if (src && src.mag) {
      src.mag.updateWorldMatrix(true, false);
      return out.copy(src.mag.matrixWorld);
    }
    if (src && src.eject) {
      // the eject anchor has the gun's orientation and sits at the same gun-space position as ours
      const e = this.parts.eject.position;
      src.eject.updateWorldMatrix(true, false);
      return out.copy(src.eject.matrixWorld).multiply(this._m2.makeTranslation(-e.x, -e.y, -e.z));
    }
    const mag = this.parts.mag || this.gun;
    mag.updateWorldMatrix(true, false);
    return out.copy(mag.matrixWorld);
  }

  // throw the spent case / hull out of the ejection port
  _eject() {
    const p = this.player;
    const cam = this.gfx.camera;
    const E = this.def.eject;
    const ext = this._fxSource && this._fxSource.eject;
    const ej = ext || this.parts.eject;
    ej.updateWorldMatrix(true, false);
    const ejPos = new V3().setFromMatrixPosition(ej.matrixWorld);
    const basis = ext ? ej.matrixWorld : cam.matrixWorld;
    const right = new V3(1, 0, 0).transformDirection(basis);
    const up = new V3(0, 1, 0).transformDirection(basis);
    const back = new V3(0, 0, 1).transformDirection(basis);
    const vel = new V3()
      .addScaledVector(right, rnd(E.right))
      .addScaledVector(up, rnd(E.up))
      .addScaledVector(back, rnd(E.back))
      .add(p.vel);
    const quat = ext ? ej.getWorldQuaternion(this._q) : cam.quaternion;
    this.debris.ejectCasing(ejPos, vel, quat, E.casing);
    this.fx.portSmoke(ejPos, vel);
  }

  // ---- one shot ---------------------------------------------------------------------------
  fire() {
    const s = this.slot;
    const def = s.def;
    const p = this.player;
    const cam = this.gfx.camera;
    const R = def.recoil;
    s.chambered = false;
    this.shotsFired++;
    // direction: camera forward + spread cone
    const cone = lerp(def.spreadHip, def.spreadAds, this.ads);
    const aim = this.bloom + p.speed * def.spreadMove * (1 - this.ads * 0.6) + (p.onGround ? 0 : def.spreadAir);
    const origin = this._v2.copy(p.eye);
    this._attachFx();
    const muzzle = this._fxMuzzle();
    muzzle.updateWorldMatrix(true, false);
    const muzzleW = new V3().setFromMatrixPosition(muzzle.matrixWorld);
    const n = def.pellets;
    const dir = this._v;
    const dir0 = new V3();
    // a pattern (shotgun) wanders as a whole by the aim error; every pellet then spreads inside the cone
    let cx = 0;
    let cy = 0;
    if (n > 1) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * aim;
      cx = Math.cos(a) * r;
      cy = Math.sin(a) * r;
    }
    for (let i = 0; i < n; i++) {
      let ang;
      let rad;
      if (n === 1) {
        ang = Math.random() * Math.PI * 2;
        rad = Math.sqrt(Math.random()) * (cone + aim);
      } else {
        // stratified by angle so the pattern never clumps to one side; first pellet near the centre
        ang = ((i + Math.random()) / n) * Math.PI * 2;
        rad = Math.sqrt(Math.random()) * cone * (i === 0 ? 0.35 : 1);
      }
      dir.set(cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad, -1).normalize().transformDirection(cam.matrixWorld);
      if (i === 0) dir0.copy(dir);
      const info = { weapon: s.kind, pellet: i, pellets: n, energy: def.energy, muzzle: muzzleW };
      const end = this.onShot ? this.onShot(origin, dir.clone(), info) : null;
      if (end && Math.random() < def.tracer) this.fx.tracer(muzzleW, end, dir);
    }
    // one flash / light / report per shot
    this.fx.muzzleFlash(this.ads);
    if (this.fx.flash) {
      this.fx.flash.scale.multiplyScalar(def.flash.scale);
      const fp = this.fx.flashParts;
      if (fp && fp.p1) fp.p1.visible = fp.p2.visible = def.flash.ports; // side blasts need a brake
    }
    this.fx.muzzleSmoke(muzzleW, dir0, def.flash.smoke);
    // a wall right in front catches most of the light at close range: ease off so it is not a whiteout
    const wd = this.wallDist == null ? 9 : this.wallDist;
    this.flashLight.intensity = rnd(def.flash.light) * (wd < 1.5 ? 0.45 + 0.55 * (wd / 1.5) : 1);
    this._play(def.sounds.shot);

    if (def.action === 'pump') {
      // the hull stays in the chamber until the action is worked
      s.spent = true;
      this._startPump(def.pump.delay);
    } else {
      this._eject();
      // feed
      if (s.mag > 0) {
        s.mag--;
        s.chambered = true;
      } else {
        s.boltLocked = true;
      }
      this.boltT = 0;
    }
    this.bloom = Math.min(def.bloom.max, this.bloom + lerp(def.bloom.hip, def.bloom.ads, this.ads));
    s.heat = Math.min(1, s.heat + def.heat);

    // recoil
    const ctl = (1 - this.ads * R.adsCtl) * (1 - p.crouch * R.crouchCtl);
    const first = this.shotsInBurst === 0 ? R.first : 1;
    p.addRecoil((R.pitch + Math.random() * R.pitchRand) * ctl * first, (Math.random() - R.yawBias) * R.yaw * ctl);
    p.pitch += R.climb * ctl;
    p.yaw += (Math.random() - 0.5) * R.wander * ctl;
    p.shake = Math.min(R.shakeMax, p.shake + R.shake);
    p.fovKick += R.fov;
    const fin = this.gfx.final;
    if (fin && fin.uniforms.uPunch) fin.uniforms.uPunch.value = Math.min(R.punchMax, fin.uniforms.uPunch.value + R.punch);
    const kk = lerp(1, R.adsKick, this.ads);
    this.kickPos.v.z += rnd(R.kickZ) * kk;
    this.kickPos.v.y += rnd(R.kickY) * kk;
    this.kickRot.v.x += rnd(R.kickPitch) * kk;
    this.kickRot.v.y += (Math.random() - 0.5) * R.kickYaw * kk;
    this.kickRot.v.z += (Math.random() - 0.5) * R.kickRoll * kk;
    this.shotsInBurst = (this.shotsInBurst || 0) + 1;
    if (this.armsDriver) this.armsDriver.shot(R);
    this.updateHud();
    if (this.events.onFire) this.events.onFire(s.kind);
  }

  // ---- pump action -------------------------------------------------------------------------
  _startPump(delay = 0) {
    this.pumpT = 0;
    this._pumpDelay = delay;
    this._pumpEv = { start: false, eject: false, back: false, fwd: false, round: this.slot.mag > 0 };
  }

  _updatePump(dt) {
    if (this.pumpT < 0) return;
    const s = this.slot;
    const P = s.def.pump;
    const ev = this._pumpEv;
    this.pumpT += dt;
    const t = this.pumpT - this._pumpDelay;
    if (t < 0) return;
    const tHold = P.back;
    const tFwd = P.back + P.hold;
    const tHome = tFwd + P.fwd;
    if (!ev.start) {
      ev.start = true;
      this._play(s.def.sounds.pump);
      if (this.events.onPump) this.events.onPump();
      this.kickPos.v.z += 0.5; // the support hand hauls the forend back
      this.kickRot.v.x += 0.9;
    }
    if (t < tHold) this.pumpPos = 1 - (1 - t / P.back) ** 2; // snatched back, slowing into the stop
    else if (t < tFwd) this.pumpPos = 1;
    else if (t < tHome) this.pumpPos = 1 - ((t - tFwd) / P.fwd) ** 2; // accelerating home
    else this.pumpPos = 0;
    // the lifter brings the next shell up while the bolt is back
    this._lift = ev.round ? ramp(t, P.back * 0.6, tFwd) * (1 - ramp(t, tFwd + P.fwd * 0.35, tFwd + P.fwd * 0.85)) : 0;
    if (!ev.eject && t >= P.back * 0.75) {
      ev.eject = true;
      if (s.spent) {
        s.spent = false;
        this._eject();
      }
    }
    if (!ev.back && t >= tHold) {
      ev.back = true; // forend hits the rear stop
      this.kickPos.v.z += 0.75;
      this.kickPos.v.y -= 0.2;
      this.kickRot.v.x += 0.7;
      this.kickRot.v.z += 0.9;
    }
    if (!ev.fwd && t >= tHome) {
      ev.fwd = true; // bolt locks up on the fresh shell
      if (ev.round && s.mag > 0) {
        s.mag--;
        s.chambered = true;
      }
      this.kickPos.v.z -= 1.0;
      this.kickRot.v.x -= 1.1;
      this.kickRot.v.z -= 0.7;
      this.updateHud();
    }
    if (t >= tHome + P.settle) {
      this.pumpT = -1;
      this._lift = 0;
    }
  }

  // ---- reloads -----------------------------------------------------------------------------
  startReload() {
    if (!this.enabled) return false;
    const s = this.slot;
    const def = s.def;
    const R = def.reload;
    if (this.reloadT >= 0 || this._switchPhase !== 0 || this._throwS || this._melee) return false;
    if (R.type === 'shell') return this._startShellReload();
    const needRound = !s.chambered && s.mag > 0 && !s.magOut; // loaded magazine, bolt still open
    if (s.mag >= def.magSize && !s.magOut && !needRound) return false;
    this.reloadEmpty = !s.chambered;
    this.reloadDur = this.reloadEmpty ? R.timeEmpty : R.time;
    this.reloadT = 0;
    this.reloadEvents = { out: false, show: false, in: false, bolt: false };
    if (needRound && s.mag >= def.magSize) {
      // an interrupted empty reload: only the bolt / slide release is left to do
      this.reloadEvents.out = this.reloadEvents.show = this.reloadEvents.in = true;
      this.reloadT = R.in;
    } else if (s.magOut) {
      // the old magazine is already gone: go straight to fetching the new one
      this.reloadEvents.out = true;
      this.reloadT = Math.max(0, R.show - 0.3);
    }
    this._reloadT0 = this.reloadT;
    this.reloadPhase = 'mag';
    this.adsTarget = 0;
    this._play(def.sounds.reloadStart);
    if (this.events.onReloadStart) this.events.onReloadStart(this.kind, this.reloadDur - this.reloadT);
    return true;
  }

  _startShellReload() {
    const s = this.slot;
    const R = s.def.reload;
    if (s.mag >= s.def.magSize) return false;
    if (this.pumpT >= 0) {
      this._reloadQueued = true; // finish working the action first
      return false;
    }
    this.reloadEmpty = !s.chambered;
    this.reloadT = 0;
    this._reloadT0 = 0;
    this.reloadPhase = 'in';
    this._phaseT = 0;
    this._shellIn = false;
    this._reloadStop = false;
    this._reloadQueued = false;
    this.shellT = 0;
    this.reloadDur = R.in + (s.def.magSize - s.mag) * R.shell + (this.reloadEmpty ? R.rack : 0) + R.out;
    this.adsTarget = 0;
    this._play(s.def.sounds.reloadStart);
    if (this.events.onReloadStart) this.events.onReloadStart(this.kind, this.reloadDur);
    return true;
  }

  _endReload() {
    const s = this.slot;
    this.reloadT = -1;
    this.reloadPhase = '';
    this.shellT = 0;
    s.spare.visible = false;
    this.updateHud();
    if (this.events.onReloadEnd) this.events.onReloadEnd(this.kind);
  }

  // abandon a running reload (weapon switch)
  _cancelReload() {
    if (this.reloadT < 0) return;
    const s = this.slot;
    const ev = this.reloadEvents;
    if (s.def.reload.type === 'mag' && ev && ev.out && !ev.in) {
      s.magOut = true; // the old magazine is on the floor and no new one went in
      s.mag = 0;
    }
    if (this.armsDriver) this.armsDriver.blendFrom(-1, 0.22);
    this._endReload();
  }

  _dropMag() {
    const s = this.slot;
    const m = this._fxGunMatrix(this._m);
    const down = this._v.copy(s.built.magDir || this._v.set(0, -1, 0)).transformDirection(m);
    const vel = down.multiplyScalar(s.kind === 'pistol' ? 1.35 : 1.1).add(this.player.vel).add(new V3(0, -0.3, 0));
    this.debris.dropMag(m, vel, s.mag === 0, s.kind);
  }

  // fresh magazine: up from the lower left, lined up under the well, then seated
  _poseSpareMag(t) {
    const s = this.slot;
    const R = s.def.reload;
    const sm = s.spare;
    if (s.kind === 'pistol') {
      const a = ramp(t, R.show, R.in - 0.16);
      const b = ramp(t, R.in - 0.14, R.in);
      const D = s.built.magDir; // the magazine runs up the raked grip
      const d = lerp(0.27, 0.105, a) * (1 - b);
      sm.position.set(D.x * d + lerp(-0.085, 0, a), D.y * d, D.z * d + lerp(0.05, 0, a));
      sm.rotation.set(lerp(0.5, 0, a), 0, lerp(-0.6, 0, a));
      return;
    }
    const a = ramp(t, R.show, R.in - 0.17);
    const b = ramp(t, R.in - 0.15, R.in);
    const px = lerp(-0.1, 0, a);
    const py = lerp(-0.34, -0.085, a) * (1 - b) + 0 * b;
    const pz = lerp(0.09, 0.006, a) * (1 - b);
    sm.position.set(px, py, pz);
    sm.rotation.set(lerp(0.55, 0.05, a) * (1 - b), 0, lerp(-0.55, 0, a));
  }

  // magazine reload timeline (carbine, pistol). Returns the weight of the reload pose.
  _updateMagReload(dt) {
    const s = this.slot;
    const def = s.def;
    const R = def.reload;
    const ev = this.reloadEvents;
    const pistol = s.kind === 'pistol';
    this.reloadT += dt;
    const t = this.reloadT;
    const mag = s.parts.mag;
    if (!ev.out && t >= R.out) {
      ev.out = true;
      // drop the old magazine as a physics object (a carbine's tactical reload keeps it: the
      // support hand strips it and stows it on the way to the fresh one)
      if (pistol || this.reloadEmpty || !this.armsDriver) this._dropMag();
      mag.visible = false;
      s.magOut = true;
      this._play(def.sounds.magOut);
      if (pistol) {
        this.kickPos.v.y += 0.3;
        this.kickRot.v.x += 0.9;
        this.kickRot.v.z += 0.5;
      } else {
        this.kickPos.v.y += 0.25;
        this.kickRot.v.z += 0.8;
      }
    }
    if (!ev.show && t >= R.show) {
      ev.show = true;
      s.spare.visible = true;
    }
    if (ev.show && !ev.in) this._poseSpareMag(t);
    if (!ev.in && t >= R.in) {
      ev.in = true;
      s.spare.visible = false;
      mag.visible = true;
      s.magOut = false;
      s.mag = def.magSize;
      this._play(def.sounds.magIn);
      if (pistol) {
        this.kickPos.v.y += 0.6;
        this.kickRot.v.x -= 0.9;
        this.kickRot.v.z -= 0.9;
      } else {
        this.kickPos.v.y += 0.55;
        this.kickRot.v.x -= 1.2;
        this.kickRot.v.z -= 0.7;
      }
      if (!this.reloadEmpty) this.updateHud();
    }
    if (this.reloadEmpty && !ev.bolt && t >= R.bolt) {
      ev.bolt = true;
      if (pistol && s.boltLocked) this.boltT = 0.35 + 0.65 * (1 - def.cycle.lock); // let the slide run home
      s.boltLocked = false;
      s.chambered = true;
      s.mag--;
      this._play(def.sounds.bolt);
      if (pistol) {
        this.kickPos.v.z -= 0.6;
        this.kickRot.v.x -= 1.4;
        this.kickRot.v.z += 0.5;
      } else {
        this.kickPos.v.z -= 0.5;
        this.kickRot.v.x += 0.9;
        this.kickRot.v.y -= 0.6;
      }
      this.updateHud();
    }
    if (t >= this.reloadDur) {
      this._endReload();
      return 0;
    }
    // pose weight: blend in at the start, out over the last part
    return Math.min(ramp(t - this._reloadT0, 0, R.blendIn || 0.38), 1 - ramp(t, this.reloadDur - (R.blendOut || 0.48), this.reloadDur));
  }

  // what follows the current step of the shell-by-shell reload
  _nextShellPhase() {
    const s = this.slot;
    const R = s.def.reload;
    this._phaseT = 0;
    this._shellIn = false;
    this.shellT = 0;
    s.spare.visible = false;
    const canFire = s.chambered || s.mag > 0;
    if (this.reloadPhase === 'rack') {
      this.reloadPhase = 'out'; // racking is always the last step
    } else if (s.mag < s.def.magSize && !(this._reloadStop && canFire)) {
      this.reloadPhase = 'shell';
    } else if (!s.chambered && s.mag > 0) {
      this.reloadPhase = 'rack'; // chamber was empty: work the action once
      this._startPump(0.05);
    } else {
      this.reloadPhase = 'out';
    }
    // keep the advertised length honest (third-person animation syncs to it)
    const left = this.reloadPhase === 'shell' ? (s.def.magSize - s.mag) * R.shell + (s.chambered ? 0 : R.rack) + R.out : this.reloadPhase === 'rack' ? R.rack + R.out : R.out;
    this.reloadDur = this.reloadT + left;
  }

  // shell-by-shell reload through the loading port (shotgun). Returns the reload pose weight.
  _updateShellReload(dt) {
    const s = this.slot;
    const R = s.def.reload;
    this.reloadT += dt;
    this._phaseT += dt;
    const t = this._phaseT;
    let w = 1;
    switch (this.reloadPhase) {
      case 'in':
        w = ramp(t, 0, R.in);
        if (t >= R.in || (this._reloadStop && (s.chambered || s.mag > 0))) this._nextShellPhase();
        break;
      case 'shell': {
        const sp = s.spare;
        this.shellT = Math.min(1, t / R.shell);
        // fire was pressed before the shell reached the port: put it away and get on with it
        if (this._reloadStop && !this._shellIn && t < R.insert * 0.55 && (s.chambered || s.mag > 0)) {
          this._nextShellPhase();
          break;
        }
        const a = ramp(t, 0, R.insert * 0.72); // up from the lower left to the port
        const b = ramp(t, R.insert * 0.62, R.insert); // thumbed up against the lifter
        const c = ramp(t, R.insert, R.insert + 0.11); // pushed forward into the tube
        sp.visible = c < 1;
        sp.position.set(
          lerp(-0.05, 0, a),
          lerp(lerp(lerp(-0.2, -0.07, a), -0.038, b), -0.0275, c),
          lerp(lerp(lerp(0.04, -0.03, a), -0.038, b), -0.112, c)
        );
        sp.rotation.set(lerp(lerp(0.9, 0.3, a), 0.12, b) * (1 - c), 0, lerp(-0.5, 0, a));
        this._lift = Math.max(this._lift, b * (1 - ramp(t, R.insert + 0.08, R.insert + 0.18)) * 1.4);
        if (!this._shellIn && t >= R.insert) {
          this._shellIn = true;
          s.mag = Math.min(s.def.magSize, s.mag + 1);
          this._play(s.def.sounds.shellInsert);
          if (this.events.onShellInsert) this.events.onShellInsert();
          this.kickPos.v.y += 0.38;
          this.kickPos.v.z -= 0.25;
          this.kickRot.v.x -= 0.6;
          this.kickRot.v.z += 0.35;
          this.updateHud();
        }
        // an interrupted reload moves on as soon as the shell is in the tube
        if (t >= R.shell || (this._reloadStop && this._shellIn && t >= R.insert + 0.12)) this._nextShellPhase();
        break;
      }
      case 'rack':
        // the gun comes most of the way back to the shoulder while the action is worked
        w = 1 - 0.6 * ramp(t, 0, 0.14);
        if (this.pumpT < 0 && t > 0.1) this._nextShellPhase();
        break;
      case 'out': {
        const dur = this._reloadStop ? R.out * 0.65 : R.out;
        w = this._outFrom * (1 - ramp(t, 0, dur));
        if (t >= dur) {
          const fireNow = this._reloadStop && s.chambered;
          this._endReload();
          if (fireNow) this._fireBuf = 0.2; // the press that interrupted the reload fires the gun
          return 0;
        }
        break;
      }
      default:
        this._endReload();
        return 0;
    }
    if (this.reloadPhase !== 'out') this._outFrom = w; // the exit blends out from wherever the pose was
    return w;
  }

  _updateReload(dt) {
    if (this.reloadT < 0) return 0;
    return this.def.reload.type === 'shell' ? this._updateShellReload(dt) : this._updateMagReload(dt);
  }

  // small pose accents on top of the reload pose (P = [x, y, z, rx, ry, rz])
  _reloadDetail(P) {
    const t = this.reloadT;
    if (t < 0) return;
    const R = this.def.reload;
    if (this.kind === 'rifle') {
      // dip when stripping the mag, look at the well when seating, roll for the bolt release
      const strip = ramp(t, 0.36, 0.5) * (1 - ramp(t, 0.5, 0.8));
      P[1] -= strip * 0.012;
      P[5] -= strip * 0.06;
      const look = ramp(t, 0.9, 1.3) * (1 - ramp(t, 1.5, 1.85));
      P[3] += look * 0.06;
      P[4] += look * 0.07;
      if (this.reloadEmpty) {
        const slap = ramp(t, 1.8, 2.05) * (1 - ramp(t, 2.05, 2.4));
        P[5] += slap * 0.16;
        P[0] += slap * 0.01;
      }
    } else if (this.kind === 'pistol') {
      // flick to throw the magazine clear, press up to seat the new one, roll upright for the slide release
      const flick = ramp(t, R.out - 0.14, R.out) * (1 - ramp(t, R.out, R.out + 0.2));
      P[1] += flick * 0.01;
      P[3] += flick * 0.07;
      P[5] -= flick * 0.08;
      const seat = ramp(t, R.in - 0.12, R.in) * (1 - ramp(t, R.in, R.in + 0.22));
      P[1] += seat * 0.012;
      P[4] += seat * 0.05;
      if (this.reloadEmpty) {
        const rel = ramp(t, R.bolt - 0.2, R.bolt) * (1 - ramp(t, R.bolt, R.bolt + 0.3));
        P[5] += rel * 0.22;
        P[3] -= rel * 0.06;
      }
    } else if (this.reloadPhase === 'shell') {
      // each shell is pressed home against the lifter
      const tt = this._phaseT;
      const push = ramp(tt, R.insert - 0.12, R.insert) * (1 - ramp(tt, R.insert, R.insert + 0.16));
      P[1] += push * 0.007;
      P[2] -= push * 0.006;
      P[5] -= push * 0.035;
    }
  }

  // ---- weapon switching ----------------------------------------------------------------------
  _updateSwitch(dt) {
    if (this._switchPhase === 1) {
      this.switching = Math.min(1, this.switching + dt / this.def.handling.lower);
      if (this.switching >= 1) {
        const to = this._switchTo;
        this._switchTo = null;
        if (to && to !== this.kind) this._equip(to);
        this._switchPhase = 2;
        this._play(this.def.sounds.draw);
        // readying move: the new gun comes up canted and settles into the hands
        this.kickRot.v.x -= 1.6;
        this.kickRot.v.z += 2.2;
        this.kickPos.v.y -= 0.25;
        if (this.events.onSwitch) this.events.onSwitch(this.kind);
      }
    } else if (this._switchPhase === 2) {
      this.switching = Math.max(0, this.switching - dt / this.def.handling.raise);
      if (this.switching <= 0) this._switchPhase = 0;
    }
  }

  // ---- grenade throw / melee strike ---------------------------------------------------------
  /**
   * Throw with the support hand: it leaves the gun, takes a grenade off the vest, winds up and
   * throws overhand, then returns to the gun. kind: 'frag' | 'flash' | 'smoke' (look of the object
   * in the hand). Returns a Promise resolved at the release moment with { kind, pos, dir } (world
   * space: the hand's position and the throw direction), or null when the weapon is busy. Also
   * calls opts.onRelease(info) and events.onThrowRelease(kind, pos, dir) at that moment.
   */
  playThrow(kind = 'frag', opts = {}) {
    if (!this.enabled || this.busy) return null;
    const total = 0.92, release = 0.5;
    return new Promise((resolve) => {
      this._throwS = { kind, t: 0, total, release, done: false, resolve, onRelease: opts.onRelease };
      this.adsTarget = 0;
      if (this.armsDriver) this.armsDriver.startThrow(kind, { total, release });
      this._play('holster', 0.5);
    });
  }

  /**
   * Quick strike with the weapon (muzzle / slide driven forward). Returns a Promise resolved at the
   * hit moment with { pos, dir } (world: a point ~0.7 m ahead of the eye and the view direction),
   * or null when busy. Also calls opts.onHit(info) and events.onMeleeHit(pos, dir).
   */
  playMelee(opts = {}) {
    if (!this.enabled || this.busy) return null;
    return new Promise((resolve) => {
      this._melee = { t: 0, total: 0.6, hit: 0.17, done: false, resolve, onHit: opts.onHit };
      this.adsTarget = 0;
    });
  }

  _gunMoves(dt, P) {
    const cam = this.gfx.camera;
    const M = this._melee;
    if (M) {
      M.t += dt;
      const t = M.t;
      // wind up (pull back, muzzle up and right), drive forward and left through the target, recover
      const wind = ramp(t, 0, 0.1) * (1 - ramp(t, 0.1, M.hit));
      const hit = ramp(t, 0.09, M.hit) * (1 - ramp(t, M.hit + 0.06, M.total));
      P[2] += wind * 0.07 - hit * 0.13;
      P[0] += wind * 0.03 - hit * 0.05;
      P[1] += wind * 0.012 + hit * 0.02;
      P[3] += wind * 0.18 - hit * 0.08;
      P[4] -= wind * 0.25 - hit * 0.32;
      P[5] += wind * 0.3 - hit * 0.45;
      if (!M.done && t >= M.hit) {
        M.done = true;
        this.kickPos.v.z += 1.6;
        this.kickRot.v.x -= 1.2;
        this.kickRot.v.z += 1.5;
        this.player.shake = Math.min(0.02, (this.player.shake || 0) + 0.008);
        cam.updateMatrixWorld();
        const dir = new V3(0, 0, -1).transformDirection(cam.matrixWorld);
        const pos = new V3().setFromMatrixPosition(cam.matrixWorld).addScaledVector(dir, 0.7);
        const info = { pos, dir };
        if (M.onHit) M.onHit(info);
        if (this.events.onMeleeHit) this.events.onMeleeHit(pos, dir);
        M.resolve(info);
      }
      if (t >= M.total) this._melee = null;
    }
    const T = this._throwS;
    if (T) {
      T.t += dt;
      const t = T.t;
      // the gun drops away to the right while the support hand is busy
      const k = ramp(t, 0.02, 0.22) * (1 - ramp(t, T.release + 0.12, T.total));
      P[0] += k * 0.035;
      P[1] -= k * 0.065;
      P[2] += k * 0.02;
      P[3] -= k * 0.2;
      P[4] -= k * 0.12;
      P[5] -= k * 0.42;
      if (!T.done && t >= T.release) {
        T.done = true;
        cam.updateMatrixWorld();
        const dir = new V3(0, 0.12, -1).normalize().transformDirection(cam.matrixWorld);
        const pos = this.armsDriver ? this.armsDriver.palmWorld() : new V3().setFromMatrixPosition(cam.matrixWorld).addScaledVector(dir, 0.4);
        const info = { kind: T.kind, pos, dir };
        if (T.onRelease) T.onRelease(info);
        if (this.events.onThrowRelease) this.events.onThrowRelease(T.kind, pos, dir);
        this.kickRot.v.y += 0.8;
        T.resolve(info);
      }
      if (t >= T.total) this._throwS = null;
    }
  }

  // ---- per-frame ---------------------------------------------------------------------------
  update(dt, rdt) {
    const p = this.player;
    this.time += dt;
    if (!this.enabled) {
      this.trigger = false;
      this.triggerPressed = false;
      this._fireBuf = 0;
      this.adsTarget = 0;
    }
    this._updateSwitch(dt);
    const s = this.slot;
    const def = s.def;
    const H = def.handling;
    const reloading = this.reloadT >= 0;
    const switching = this._switchPhase !== 0;
    const pumpGun = def.action === 'pump';

    // ---- pump action: runs after every shot, and whenever a shell is waiting for an empty chamber
    if (pumpGun) {
      if (this.pumpT < 0 && !reloading && this._switchPhase !== 1 && !s.chambered && (s.spent || s.mag > 0)) this._startPump(0);
      this._lift = 0;
      this._updatePump(dt);
      if (this._reloadQueued && this.pumpT < 0 && !switching) {
        this._reloadQueued = false;
        this.startReload();
      }
    }

    // ---- fire control
    const hold = this.mode !== 'semi'; // auto and pump keep firing while the trigger is held
    const canAct = !reloading && !switching && this.sprint < 0.35 && !this._melee && !this._throwS;
    this.fireTimer -= dt;
    if (this._fireBuf > 0) this._fireBuf -= dt;
    if (this.trigger && !reloading) p.blockSprint = 0.25;
    if (reloading && this.triggerPressed && def.reload.type === 'shell') this._reloadStop = true; // interrupt
    const pressed = this.triggerPressed || this._fireBuf > 0; // a press, or one remembered from a moment ago
    if (pressed || (this.trigger && hold)) {
      if (canAct && this.fireTimer <= 0 && this.pumpT < 0) {
        if (s.chambered) {
          this.fire();
          this.fireTimer = 60 / def.rpm;
          this._fireBuf = 0;
        } else if (pressed) {
          this._fireBuf = 0;
          this._play(def.sounds.dry);
          this.trigPull = 1;
          if (this.events.onDry) this.events.onDry(this.kind);
          this.startReload();
        }
      }
    }
    if (!this.trigger) this.shotsInBurst = 0;
    this.triggerPressed = false;
    this.bloom *= Math.exp(-dt * def.bloom.decay);
    for (const k in this.slots) this.slots[k].heat *= Math.exp(-dt * 0.35);

    // ---- blends
    const wantAds = reloading || p.sprinting || switching || this._melee || this._throwS ? 0 : this.adsTarget;
    this.ads += (wantAds - this.ads) * (1 - Math.exp(-dt * H.adsSpeed));
    if (this.ads < 0.002) this.ads = 0;
    p.ads = this.ads * H.zoom;
    const wantSprint = p.sprinting && !reloading;
    this.sprint += ((wantSprint ? 1 : 0) - this.sprint) * (1 - Math.exp(-dt * 9));
    const rw = this._updateReload(dt);

    // ---- base pose
    const V = def.view;
    const P = this._pose;
    const aS = smooth(this.ads);
    const sS = smooth(this.sprint);
    for (let i = 0; i < 6; i++) {
      let v = lerp(V.hip[i], this.poseAds[i], aS);
      v = lerp(v, V.sprint[i], sS);
      v = lerp(v, V.reload[i], rw);
      P[i] = v;
    }
    // reload detail motion
    if (reloading) this._reloadDetail(P);
    // working the pump drags the whole gun back and twists it a little
    if (pumpGun && this.pumpPos > 0) {
      const k = this.pumpPos * lerp(1, 0.55, this.ads);
      P[2] += k * 0.014;
      P[1] -= k * 0.004;
      P[3] += k * 0.03;
      P[5] += k * 0.05;
    }
    // lowered for a weapon change
    if (this.switching > 0) {
      const k = smooth(this.switching);
      for (let i = 0; i < 6; i++) P[i] = lerp(P[i], V.low[i], k);
    }
    // something right in front of the muzzle: the weapon comes down to low ready (muzzle dipped,
    // drawn in a little) as you would at a wall or a door. wallDist (metres) and obstruct (0..1)
    // are set by the game.
    {
      const reach = this.kind === 'pistol' ? 0.62 : 0.95;
      let want = this.wallDist != null && this.wallDist < reach ? clamp((reach - this.wallDist) / 0.5, 0, 1) : 0;
      want = Math.max(want, clamp(this.obstruct || 0, 0, 1));
      this.blockedK = (this.blockedK || 0) + (want - (this.blockedK || 0)) * (1 - Math.exp(-dt * 9));
      const k = smooth(this.blockedK) * (1 - 0.4 * this.ads);
      if (k > 0.002) {
        const pis = this.kind === 'pistol';
        P[2] += k * (pis ? 0.07 : 0.05);
        P[1] -= k * (pis ? 0.05 : 0.04);
        P[0] -= k * 0.012;
        P[3] -= k * (pis ? 0.62 : 0.55);
        P[4] += k * 0.08;
        P[5] += k * 0.1;
      }
    }
    // lean: the gun cants a little further into the lean and stays in the middle of the view
    {
      const l = p.lean || 0;
      this._leanS = (this._leanS || 0) + (l - (this._leanS || 0)) * (1 - Math.exp(-dt * 10));
      P[5] -= this._leanS * 0.07 * (1 - 0.6 * this.ads);
      P[0] -= this._leanS * 0.008 * (1 - this.ads);
    }
    this._gunMoves(dt, P);

    // ---- procedural motion
    const hipF = 1 - this.ads * H.hipFade;
    const t = this.time;
    const bobAmp = p.bobAmp * (1 + this.sprint * 1.9) * hipF * H.bob;
    const bx = Math.cos(p.bobPhase) * 0.0052 * bobAmp;
    const by = -Math.abs(Math.sin(p.bobPhase)) * 0.0058 * bobAmp + 0.0026 * bobAmp;
    const breathe = (Math.sin(t * 1.25) * 0.0011 * hipF + Math.sin(t * 0.63 + 1.3) * 0.0007) * H.breathe;
    // rotational lag behind the view
    const tgt = this._v.set(
      clamp(-p.lookDY * 0.011, -0.05, 0.05),
      clamp(-p.lookDX * 0.014, -0.07, 0.07),
      clamp(-p.lookDX * 0.012, -0.06, 0.06)
    ).multiplyScalar(lerp(1, H.adsSway, this.ads) * H.swayRot);
    this.sway.step(rdt, tgt);
    const sin = Math.sin(p.yaw), cos = Math.cos(p.yaw);
    const lateral = p.vel.x * cos - p.vel.z * sin;
    const fwd = -(p.vel.x * sin + p.vel.z * cos);
    const tp = this._v2.set(-lateral * 0.0022, -p.vel.y * 0.0045 + p.landKick * 0.35, fwd * 0.0012).multiplyScalar(hipF * H.swayPos);
    this.swayPos.step(rdt, tp);
    this.kickPos.step(dt);
    this.kickRot.step(dt);

    const rig = this.view;
    rig.position.set(
      P[0] + bx + this.swayPos.x.x + this.kickPos.x.x,
      P[1] + by + breathe + this.swayPos.x.y + this.kickPos.x.y,
      P[2] + this.swayPos.x.z + this.kickPos.x.z
    );
    rig.rotation.set(
      P[3] + this.sway.x.x + this.kickRot.x.x + Math.sin(t * 0.9) * 0.0018 * hipF + Math.sin(p.bobPhase * 2) * 0.006 * bobAmp,
      P[4] + this.sway.x.y + this.kickRot.x.y + Math.cos(p.bobPhase) * 0.005 * bobAmp,
      P[5] + this.sway.x.z + this.kickRot.x.z + Math.sin(p.bobPhase) * 0.012 * bobAmp,
      'YXZ'
    );

    // ---- moving parts
    this.trigPull += (((this.trigger && !reloading) ? 1 : 0) - this.trigPull) * (1 - Math.exp(-dt * 40));
    const parts = s.parts;
    if (pumpGun) {
      const z = this.pumpPos * def.pump.travel;
      parts.pump.position.z = z;
      parts.bolt.position.z = z;
      parts.lifter.rotation.x = Math.min(1, this._lift) * 0.3;
      parts.trig.rotation.x = -this.trigPull * 0.24;
    } else {
      // bolt / slide: fast rearward stroke, slower return; stays back when locked on empty
      const C = def.cycle;
      if (this.boltT < 1) this.boltT = Math.min(1, this.boltT + dt / C.time);
      let bolt = this.boltT < 0.35 ? this.boltT / 0.35 : 1 - (this.boltT - 0.35) / 0.65;
      if (s.boltLocked) bolt = this.boltT < 0.35 ? this.boltT / 0.35 : Math.max(bolt, C.lock);
      this.boltPos = bolt;
      if (s.kind === 'pistol') {
        parts.slide.position.z = bolt * C.travel;
        // the barrel drops out of lock-up over the first part of the slide's travel
        const unlock = Math.min(1, bolt / 0.2);
        parts.barrel.rotation.x = 0.027 * unlock;
        parts.barrel.position.z = -0.075 + 0.0025 * unlock;
        const stopT = s.boltLocked && this.boltT >= 0.35 ? -0.09 : 0;
        parts.slideStop.rotation.x += (stopT - parts.slideStop.rotation.x) * (1 - Math.exp(-dt * 45));
        parts.trig.rotation.x = -this.trigPull * 0.3;
      } else {
        parts.bcg.position.z = bolt * C.travel;
        parts.trig.rotation.x = -this.trigPull * 0.26;
        const selT = this.auto ? -Math.PI / 2 : 0;
        parts.sel.rotation.x += (selT - parts.sel.rotation.x) * (1 - Math.exp(-dt * 30));
      }
      if (parts.mag.userData.topRound) parts.mag.userData.topRound.visible = s.mag > 0;
    }

    // flash light decay (real time so it stays crisp in slow motion too)
    this.flashLight.intensity *= Math.exp(-rdt * 80);
    if (this.flashLight.intensity < 0.05) this.flashLight.intensity = 0;

    // barrel heat shimmer / smoke wisps after sustained fire
    if (s.heat > 0.45 && Math.random() < dt * 14 * s.heat) {
      const mz = this._fxMuzzle();
      mz.updateWorldMatrix(true, false);
      const mw = this._v.setFromMatrixPosition(mz.matrixWorld);
      this.fx.wisp(mw);
    }

    // ---- arms: hands onto the gun as it is now posed
    if (this.armsDriver) {
      const fp = this.view.visible && !(p.tp > 0.5);
      this.armsDriver.root.visible = fp;
      if (fp || this.armsDriver.enabled) this.armsDriver.update(dt, rdt);
    }

    if (this.hud && this.hud.crosshair) {
      // (the HUD decides what aiming shows: a dot through the sights, or the cross kept in third person)
      this.hud.crosshair(1 - Math.max(this.sprint, rw, this.switching), lerp(def.spreadHip, def.spreadAds, this.ads) + this.bloom + p.speed * def.spreadMove, this.ads);
    }
  }
}
