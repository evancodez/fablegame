import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Gfx } from './gfx.js';
import { Player } from './player.js';
import { Physics } from './physics.js';
import { AudioSys } from './audio.js';
import { Fx } from './fx.js';
import { Debris } from './debris.js';
import { Weapon } from './weapon.js';
import { buildMaterials } from './gunmodel.js';
import { Blood } from './blood.js';
import { EnemyManager } from './enemy.js';
import { Props, ARENA_HALF, PLAYER_START } from './props.js';
import { SurfaceFx } from './surfacefx.js';
import { TacWorld } from './tactics.js';
import { Ballistics } from './ballistics.js';
import { PlayerBody } from './playerbody.js';
import { GamepadInput } from './gamepad.js';
import { GRIP_TUNING, loadMocap } from './humananim.js';
import { WEAPONS } from './weapondefs.js';
import { Mission, MAPS, LOT_HALF, NAV_CELL } from './mission.js';
import { Grenades, THROWABLES } from './grenade.js';
import { LOUD } from './ai.js';
import { STEP } from './aisense.js';
import { registerVoices, LINES, VOICE_PITCH } from './voice.js';
import { registerFootsteps, STEP_SOUND } from './footsteps.js';

// ?yard brings back the open training yard instead of the house
const YARD = /[?&]yard\b/.test(location.search);

const $ = (id) => document.getElementById(id);
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = THREE.MathUtils.clamp;

class Hud {
  constructor() {
    this.cross = $('crosshair');
    this.dot = $('aimdot');
    this.promptEl = $('prompt');
    this.third = false;
    this.ammoN = $('ammoN');
    this.mode = $('fireMode');
    this.msgEl = $('msg');
    this.statsEl = $('stats');
    this.hit = $('hitmark');
    this.hpFill = $('hpFill');
    this.dmg = $('dmg');
    this.dmgDir = $('dmgdir');
    this.deadEl = $('dead');
    this.wname = $('wname');
    // up to four people noticing at once, each with an arc pointing at them
    this.detects = [];
    const box = $('detects');
    for (let i = 0; box && i < 4; i++) {
      const el = document.createElement('div');
      el.className = 'detect';
      el.innerHTML = '<i></i><b></b>';
      box.appendChild(el);
      this.detects.push({ el, on: false, cls: '' });
    }
    this.tierEl = $('tier');
    this.tierText = $('tierText');
    this.throwEl = $('throw');
    this.whiteEl = $('whiteout');
    this.lightFill = $('lightFill');
    this.noiseFill = $('noiseFill');
    this.subEl = $('subs');
    this.subT = 0;
    this.flashA = 0;
    this.objEl = $('objective');
    this.clearEl = $('clear');
    this.msgT = 0;
    this.hitT = 0;
    this.dmgA = 0;
    this.dirT = 0;
  }
  ammo(n, mode, low) {
    this.ammoN.textContent = String(n).padStart(2, '0');
    this.ammoN.style.color = n === 0 ? '#d0453a' : low ? '#d9a441' : '';
    this.mode.textContent = mode;
  }
  weapon(kind, def) {
    if (this.wname && this._wn !== kind) { this._wn = kind; this.wname.textContent = def.name.toUpperCase(); }
  }
  // vis: 0 while sprinting / reloading / switching; ads: 0 hip .. 1 aiming
  crosshair(vis, spread, ads = 0) {
    // first person: the cross gives way to a dot seen through the sights; third person keeps the cross
    const opacity = this.third ? vis : vis * (1 - ads);
    const dot = this.third ? 0 : vis * Math.max(0, ads * 1.6 - 0.6);
    this.cross.style.opacity = opacity < 0.05 ? 0 : opacity;
    if (Math.abs(dot - (this._dot || 0)) > 0.01) { this._dot = dot; this.dot.style.opacity = dot.toFixed(2); }
    // spread (radians) -> pixels at the current fov
    const px = Math.tan(spread) / Math.tan((this.fov * Math.PI) / 360) * (window.innerHeight / 2);
    this.cross.style.setProperty('--gap', Math.max(4, px + 3).toFixed(1) + 'px');
  }
  prompt(key, text) {
    const k = key ? key + '|' + text : '';
    if (k === this._prompt) return;
    this._prompt = k;
    if (!key) { this.promptEl.style.opacity = 0; return; }
    this.promptEl.innerHTML = `<b>${key}</b>${text}`;
    this.promptEl.style.opacity = 0.9;
  }
  msg(text, t = 1.6) {
    this.msgEl.textContent = text;
    this.msgEl.style.opacity = 0.85;
    this.msgT = t;
  }
  /** What a guard within earshot just said. side: -1 left .. 1 right of where the player faces. */
  sub(text, side = 0, loud = false, t = 2.4) {
    if (!this.subEl) return;
    this.subEl.textContent = (side < -0.35 ? '‹  ' : '') + text + (side > 0.35 ? '  ›' : '');
    this.subEl.dataset.loud = loud ? '1' : '0';
    this.subEl.style.opacity = 0.9;
    this.subT = t;
  }
  hitmark(kill) {
    this.hit.style.opacity = 0.9;
    this.hit.style.filter = kill ? 'drop-shadow(0 0 2px #f00) brightness(0.9) sepia(1) saturate(9) hue-rotate(-28deg)' : 'drop-shadow(0 0 2px #000)';
    this.hitT = kill ? 0.22 : 0.1;
  }
  health(hp, max) {
    const f = clamp(hp / max, 0, 1);
    const w = (f * 100).toFixed(0);
    if (w !== this._hw) {
      this._hw = w;
      this.hpFill.style.width = w + '%';
      this.hpFill.style.background = f < 0.35 ? '#c23a2e' : f < 0.65 ? '#d0a04a' : '#d8d4cc';
    }
    this.low = 1 - clamp(f / 0.5, 0, 1);
  }
  damage(amount, angle) {
    this.dmgA = Math.min(1, this.dmgA + amount);
    if (angle !== undefined) {
      this.dmgDir.style.transform = `rotate(${angle.toFixed(3)}rad)`;
      this.dmgDir.style.opacity = 0.95;
      this.dirT = 1.1;
    }
  }
  dead(on) {
    this.deadEl.style.opacity = on ? 1 : 0;
  }
  /** Somebody is starting to notice you. Slot i: level 0..1, angle relative to the view, cls '' | 'search' | 'hot'. */
  detect(i, level, angle = 0, cls = '') {
    const d = this.detects[i];
    if (!d) return;
    const on = level > 0.03;
    if (on !== d.on) { d.on = on; d.el.style.opacity = on ? 0.95 : 0; }
    if (!on) return;
    d.el.style.transform = `rotate(${angle.toFixed(3)}rad)`;
    d.el.style.setProperty('--f', clamp(level, 0, 1).toFixed(2));
    if (cls !== d.cls) { d.cls = cls; d.el.className = 'detect' + (cls ? ' ' + cls : ''); }
  }
  /** How worried the site is: 0 unaware .. 3 combat. */
  tier(t, text, alarm) {
    const k = t + '|' + text + '|' + alarm;
    if (k === this._tier || !this.tierEl) return;
    this._tier = k;
    this.tierEl.dataset.t = String(t);
    this.tierText.textContent = text;
    this.tierEl.classList.toggle('alarm', !!alarm);
  }
  throwables(inv, sel) {
    const k = inv.frag + '|' + inv.flash + '|' + sel;
    if (k === this._thr || !this.throwEl) return;
    this._thr = k;
    const one = (id, label) => `<span class="${sel === id ? 'sel' : ''}${inv[id] ? '' : ' out'}">${label} ${inv[id]}</span>`;
    this.throwEl.innerHTML = one('frag', 'FRAG') + '<br>' + one('flash', 'FLASH');
  }
  /** Blinded by a flashbang: k 0..1. */
  flash(k) { this.flashA = Math.max(this.flashA, clamp(k, 0, 1) * 1.6); }
  /** How visible the player is where they stand: 0 dark .. 1 fully lit. */
  /** How far the noise the player is making carries, 0 (silent) .. 1 (a gunshot). */
  noise(v) {
    const w = Math.round(clamp(v, 0, 1) * 20) * 5;
    if (w === this._nw || !this.noiseFill) return;
    this._nw = w;
    this.noiseFill.style.width = w + '%';
    this.noiseFill.style.background = w < 20 ? '#5f7f95' : w < 55 ? '#c9a56a' : '#d9785c';
  }
  light(v) {
    const w = Math.round(clamp(v, 0, 1) * 20) * 5;
    if (w === this._lw || !this.lightFill) return;
    this._lw = w;
    this.lightFill.style.width = w + '%';
    this.lightFill.style.background = w < 30 ? '#5f7f95' : w < 65 ? '#c9a56a' : '#e9d9a8';
  }
  objective(html) {
    if (html === this._obj) return;
    this._obj = html;
    this.objEl.innerHTML = html;
  }
  clear(on, info = '', title = null) {
    this.clearEl.style.opacity = on ? 1 : 0;
    if (on) $('clearInfo').textContent = info;
    if (on && title && $('clearTitle')) $('clearTitle').textContent = title;
  }
  update(dt) {
    if (this.msgT > 0 && (this.msgT -= dt) <= 0) this.msgEl.style.opacity = 0;
    if (this.subT > 0 && (this.subT -= dt) <= 0 && this.subEl) this.subEl.style.opacity = 0;
    if (this.hitT > 0 && (this.hitT -= dt) <= 0) this.hit.style.opacity = 0;
    if (this.dirT > 0 && (this.dirT -= dt) <= 0) this.dmgDir.style.opacity = 0;
    if (this.flashA > 0 || this._fa) {
      // full white for a moment, then the room comes back slowly
      this.flashA = Math.max(0, this.flashA - dt * (this.flashA > 1 ? 0.9 : 0.42));
      const fa = Math.min(1, this.flashA) ** 1.5;
      if (Math.abs(fa - (this._fa || 0)) > 0.003 || fa === 0) { this._fa = fa; this.whiteEl.style.opacity = fa.toFixed(3); }
    }
    this.dmgA = Math.max(0, this.dmgA - dt * 0.9);
    const a = Math.min(1, this.dmgA * 0.9 + (this.low || 0) * 0.55);
    if (Math.abs(a - (this._a || 0)) > 0.004) {
      this._a = a;
      this.dmg.style.opacity = a.toFixed(3);
    }
  }
}

// adaptive trigger feel per weapon: R2 has a wall to break through, L2 the weight of the gun coming up
const TRIGGER_FX = {
  rifle: { r: { mode: 'weapon', start: 2, end: 4, strength: 5 }, l: { mode: 'feedback', start: 1, strength: 2 }, press: 0.5 },
  pistol: { r: { mode: 'weapon', start: 3, end: 6, strength: 7 }, l: { mode: 'feedback', start: 1, strength: 1 }, press: 0.7 },
  shotgun: { r: { mode: 'weapon', start: 2, end: 7, strength: 8 }, l: { mode: 'feedback', start: 1, strength: 4 }, press: 0.8 },
};
// per shot: [weak motor, strong motor, ms, trigger kick ms, kick strength, kick Hz]
const SHOT_RUMBLE = { rifle: [0.3, 0.55, 70, 55, 6, 34], pistol: [0.35, 0.7, 95, 80, 7, 28], shotgun: [0.9, 1.0, 210, 150, 8, 18] };

async function boot() {
  await RAPIER.init();
  const canvas = $('game');
  const gfx = new Gfx(canvas);
  const physics = new Physics(RAPIER);
  const audio = new AudioSys();
  const hud = new Hud();
  hud.fov = gfx.camera.fov;
  const player = new Player(gfx.camera, canvas);
  const fx = new Fx(gfx);
  const M = buildMaterials();
  const debris = new Debris(gfx.scene, physics, M, audio);
  const blood = new Blood(gfx, fx, audio);

  // ---- the yard: cover objects, their tactical picture, one shadow map over all of it --------
  const surfaceFx = new SurfaceFx(gfx.noiseTex, blood.uTime);
  const props = new Props({ gfx, physics, RAPIER, surfaceFx });
  const mission = YARD ? null : new Mission({ gfx, physics, RAPIER, props, surfaceFx, fx, audio });
  $('loading').textContent = 'BUILDING HOUSE…';
  await new Promise((r) => setTimeout(r, 0));
  if (mission) mission.build(1); else props.build(1);
  const HALF = mission ? LOT_HALF : ARENA_HALF;
  // where the player starts on the map being played
  const startAt = () => (mission ? mission.house.playerStart : { x: PLAYER_START.x, z: PLAYER_START.z, yaw: 0 });
  const placePlayer = () => {
    const s = startAt();
    player.pos.set(s.x, s.y ?? 0, s.z);
    player.vel.set(0, 0, 0);
    player.onGround = true;
    player.fallSpeed = 0;
    player.yaw = s.yaw || 0;
    player.pitch = 0;
  };
  placePlayer();
  const tac = new TacWorld(props, HALF, mission ? NAV_CELL : 0.25);
  {
    const sc = gfx.sun.shadow.camera, s = mission ? 34 : HALF + 3; // the lot's far walls throw long shadows
    sc.left = -s; sc.right = s; sc.top = s; sc.bottom = -s;
    sc.updateProjectionMatrix();
    gfx.followShadow({ x: 0, z: 0 });
  }
  player.collide = (pos) => tac.resolve(pos, 0.3, false, 1);
  const _cd = new THREE.Vector3();
  player.camCollide = (from, to) => {
    _cd.subVectors(to, from);
    const len = _cd.length();
    if (len < 1e-4) return 1;
    const hit = props.raycast(from, _cd, len + 0.2);
    return hit ? clamp((hit.t - 0.2) / len, 0, 1) : 1;
  };

  const enemies = new EnemyManager({ gfx, physics, fx, blood, audio, player, hud, materials: M, debris, tac });
  const ballistics = new Ballistics({ props, enemies, fx, blood, audio, camera: gfx.camera });
  const pad = new GamepadInput();
  // controller output (rumble, triggers, light) goes through here so it can be silenced
  const out = {};
  for (const fn of ['rumble', 'kick', 'setTrigger', 'setLightbar']) out[fn] = (...a) => { if (!game.noPad) pad[fn](...a); };

  const game = {
    gfx, physics, audio, hud, player, fx, debris, blood, enemies, props, tac, ballistics, pad, surfaceFx, THREE,
    timeScale: 1, slowmo: false, time: 0, frames: 0, fps: 0, kills: 0, noPause: false, god: false,
    hp: 100, maxHp: 100, lastHurt: -99, dead: false, deadT: 0, deaths: 0, damageScale: 0.62,
  };
  window.__game = game;
  game.gripTuning = GRIP_TUNING;

  // ---- blood meets objects: droplets stop on whatever they hit and stain it -------------------
  const _p0 = new THREE.Vector3(), _pd = new THREE.Vector3();
  const nearProp = (x, y, z) => {
    for (const fp of tac.fps) {
      const r = fp.reach + 0.25;
      if (y > fp.height + 0.25 || y < fp.base - 0.25) continue;
      const dx = x - fp.x, dz = z - fp.z;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  };
  fx.alpha.collide = (sys, i, x0, y0, z0) => {
    const i3 = i * 3;
    const x1 = sys.pos[i3], y1 = sys.pos[i3 + 1], z1 = sys.pos[i3 + 2];
    if (!nearProp(x1, y1, z1)) return false;
    _pd.set(x1 - x0, y1 - y0, z1 - z0);
    const len = _pd.length();
    if (len < 1e-6) return false;
    const hit = props.raycast(_p0.set(x0, y0, z0), _pd, len + 0.004);
    if (!hit) return false;
    if (hit.t < 1e-4) return sys.age[i] > 0.05; // born inside something: give it a moment to get out
    if (sys.kind[i] === 1 && hit.prop.surface) {
      const size = sys.user[i];
      hit.prop.surface.addBlood(hit.point, hit.normal, clamp(size * 0.6, 0.012, 0.085));
      if (size > 0.2 && Math.random() < 0.5) audio.playAt('drip', hit.point, 0.8);
    }
    return true;
  };
  const _down = new THREE.Vector3(0, -1, 0), _pb = new THREE.Vector3();
  blood.propBelow = (wp) => {
    if (!nearProp(wp.x, wp.y - 0.2, wp.z)) return null;
    const hit = props.raycast(_pb.set(wp.x, wp.y + 0.06, wp.z), _down, Math.min(0.6, wp.y + 0.05));
    if (!hit || hit.t < 1e-4 || !hit.prop.surface || hit.point.y < 0.05) return null;
    // the floor of an upper storey is a floor, not an object: blood pools on it
    if (blood.floorAt && Math.abs(hit.point.y - blood.floorAt(wp.x, wp.z, wp.y)) < 0.04) return null;
    return { surface: hit.prop.surface, point: hit.point, normal: hit.normal };
  };

  // ---- debug helpers (used for automated testing from the console) ----
  const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
  game.wait = async (sec) => { const t0 = performance.now(); while (performance.now() - t0 < sec * 1000) await nextFrame(); };
  game.lookAt = (p) => {
    const e = player.eye;
    const dx = p.x - e.x, dy = p.y - e.y, dz = p.z - e.z;
    player.yaw = Math.atan2(-dx, -dz);
    player.pitch = Math.atan2(dy, Math.hypot(dx, dz)) - player.recoilPitch;
  };
  game.bonePos = (enemy, bone) => new THREE.Vector3().setFromMatrixPosition(enemy.bones.get(bone).matrixWorld);
  // fire n aimed shots at a bone of an enemy (precise: bypasses spread by aiming down sights)
  game.fireAt = async (enemy, bone = 'Spine2', n = 1, gap = 0.12, offset = null) => {
    game.weapon.adsHeld = true;
    for (let i = 0; i < n; i++) {
      const p = game.bonePos(enemy, bone);
      if (offset) p.add(offset);
      game.lookAt(p);
      await nextFrame();
      game.lookAt(p);
      await nextFrame();
      game.weapon.bloom = 0;
      game.weapon.triggerPressed = true;
      await game.wait(gap);
    }
  };
  game.zoom = (x, y, w, h) => {
    if (game.mag) { game.mag.el.remove(); game.mag = null; }
    if (w === undefined) return;
    const el = document.createElement('canvas');
    el.width = window.innerWidth;
    el.height = window.innerHeight;
    el.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:50;pointer-events:none';
    document.body.appendChild(el);
    game.mag = { el, ctx: el.getContext('2d'), x, y, w, h };
  };

  // ---- the player's rounds ---------------------------------------------------------------------
  const _aimT = new THREE.Vector3(), _mz = new THREE.Vector3(), _nd = new THREE.Vector3();
  // third person: where the view's centre line lands (the muzzle then shoots at that point)
  const aimPoint = (from, dir, skip) => {
    let t = 300;
    const ph = props.raycast(_p0.copy(from).addScaledVector(dir, skip), dir, 300);
    if (ph) t = Math.min(t, ph.t + skip);
    if (dir.y < -1e-4) { const ft = -from.y / dir.y; if (ft > skip) t = Math.min(t, ft); }
    for (const e of enemies.enemies) {
      _pd.copy(e.center).sub(from);
      const tc = _pd.dot(dir);
      if (tc < skip || tc > t) continue;
      if (_pd.lengthSq() - tc * tc < 0.3) t = Math.min(t, tc);
    }
    return _aimT.copy(from).addScaledVector(dir, t);
  };
  let shotFrame = -1;
  const onShot = (origin, dir, info) => {
    const energy = info && info.energy ? info.energy : 1;
    if (game.frames !== shotFrame) {
      shotFrame = game.frames;
      const def = WEAPONS[weapon.kind] || {};
      enemies.noise(player.eye, def.loudness ?? 60, def.suppressed ? 'supp' : 'shot');
      game.noiseHold = Math.max(game.noiseHold || 0, Math.min(1, (def.loudness ?? 60) / 26));
    }
    let o = origin, d = dir;
    if (player.tp > 0.5 && game.body && !game.freecam) {
      // converge the round from the real muzzle onto what the crosshair covers
      const skip = player.camPos.distanceTo(player.eye) + 0.35;
      const target = aimPoint(player.camPos, dir, skip);
      game.body.held.parts.muzzle.getWorldPosition(_mz);
      _nd.subVectors(target, _mz);
      if (_nd.length() > 1.2 && _nd.dot(dir) > 0) { o = _mz; d = _nd.normalize(); }
    }
    const res = ballistics.trace(o, d, energy, null);
    if (res.hit && (res.kill || game.frames !== game._hmFrame)) { hud.hitmark(res.kill); game._hmFrame = game.frames; }
    return res.end.clone();
  };
  // debug: swap the yard for a few bare rooms (walls as plain boxes) to try the indoor AI
  game.testRooms = () => {
    props.clear();
    const mat = new THREE.MeshStandardMaterial({ color: 0xb9b2a4, roughness: 0.9 });
    const wall = (x0, z0, x1, z1) => {
      const len = Math.hypot(x1 - x0, z1 - z0), t = 0.15, h = 2.7;
      const g = new THREE.BoxGeometry(len, h, t);
      g.translate(0, h / 2, 0);
      const mesh = new THREE.Mesh(g, mat.clone());
      props.add({ kind: 'wall', material: 'concrete', mesh, colliders: [{ s: 'box', h: [len / 2, h / 2, t / 2], p: [0, h / 2, 0] }], hx: len / 2, hz: t / 2, height: h, penetrable: true, pen: 0.5 },
        { x: (x0 + x1) / 2, z: (z0 + z1) / 2, yaw: (Math.atan2(-(z1 - z0), x1 - x0) * 180) / Math.PI });
    };
    const crate = (x, z, w = 1.2, h = 0.95, d = 0.6) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(0, h / 2, 0);
      props.add({ kind: 'crate', material: 'wood', mesh: new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x6b5235, roughness: 0.8 })), colliders: [{ s: 'box', h: [w / 2, h / 2, d / 2], p: [0, h / 2, 0] }], hx: w / 2, hz: d / 2, height: h, penetrable: true, pen: 0.4 }, { x, z });
    };
    // outer shell 14 x 10 (x -7..7, z -10..0) with a front door in the +z wall, split into three rooms
    wall(-7, 0, -0.6, 0); wall(0.6, 0, 7, 0); // front, door at x 0
    wall(-7, -10, 7, -10); wall(-7, -10, -7, 0); wall(7, -10, 7, 0);
    wall(-7, -5, -3.6, -5); wall(-2.4, -5, 2.4, -5); wall(3.6, -5, 7, -5); // back rooms, doors at x -3 and x 3
    wall(0, -10, 0, -5); // between the two back rooms
    crate(-4.5, -2.2, 1.6, 0.9, 0.7); crate(4.4, -3.2, 0.7, 1.0, 1.5); crate(-4.8, -8, 1.4, 0.9, 0.7); crate(4.2, -7.6, 1.6, 0.95, 0.7); crate(2.2, -1.4, 0.8, 1.1, 0.8);
    tac.rebuild();
    const rooms = [
      { id: 0, name: 'front', x0: -7, z0: -5, x1: 7, z1: 0, cx: 0, cz: -2.5, neighbors: [1, 2] },
      { id: 1, name: 'backL', x0: -7, z0: -10, x1: 0, z1: -5, cx: -3.5, cz: -7.5, neighbors: [0] },
      { id: 2, name: 'backR', x0: 0, z0: -10, x1: 7, z1: -5, cx: 3.5, cz: -7.5, neighbors: [0] },
    ];
    const doors = [
      { id: 0, x: 0, z: 0, nx: 0, nz: 1, width: 1.2, roomA: 0, roomB: -1, kind: 'open' },
      { id: 1, x: -3, z: -5, nx: 0, nz: 1, width: 1.2, roomA: 0, roomB: 1, kind: 'open' },
      { id: 2, x: 3, z: -5, nx: 0, nz: 1, width: 1.2, roomA: 0, roomB: 2, kind: 'open' },
    ];
    const house = {
      rooms, doors,
      roomAt: (x, z) => rooms.find((r) => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) || null,
      enemySpawns: [
        { room: 0, x: -5, z: -3.4, yaw: 1.2 }, { room: 0, x: 5, z: -1.5, yaw: -2.2, patrol: [{ x: 5, z: -1.5 }, { x: -2, z: -3.8 }] },
        { room: 1, x: -3.5, z: -8.6, yaw: 0.4 }, { room: 1, x: -5.6, z: -6.4, yaw: 2 }, { room: 2, x: 4.8, z: -8.8, yaw: -0.5 }, { room: 2, x: 1.6, z: -6.6, yaw: 1 },
      ],
    };
    enemies.reset();
    enemies.autoSpawn = false;
    game.house = house;
    return enemies.spawnHouse(house);
  };

  game.bullet = (o, d, energy = 1) => ballistics.trace(o, d.clone().normalize(), energy, null).end.clone();

  const weapon = new Weapon({ gfx, player, fx, debris, audio, hud, onShot, materials: M });
  game.weapon = weapon;

  $('loading').textContent = 'LOADING MOTION…';
  await loadMocap(); // gait data for every character (falls back to standing poses if it cannot load)
  await enemies.load((label) => { $('loading').textContent = 'BUILDING ' + String(label).toUpperCase() + '…'; });

  // ---- the player's body -----------------------------------------------------------------------
  const body = new PlayerBody({ assets: enemies.assets, proxy: enemies.proxy, gfx, physics, blood, audio, materials: M, player });
  game.body = body;
  body.rayDist = (o, d, max) => { const h = props.raycast(o, d, max); return h ? h.t : max; };
  if (mission) body.groundAt = mission.heightFn();
  const setView = (third) => {
    player.thirdPerson = third;
    body.setFirstPerson(!third);
    weapon.viewVisible = !third;
    weapon.fxSource = third ? body.held.parts : null;
    game.third = third;
    hud.third = third;
  };
  game.setView = setView;
  const applyTriggers = () => {
    const t = TRIGGER_FX[weapon.kind] || TRIGGER_FX.rifle;
    const empty = !weapon.chambered && weapon.mag === 0;
    out.setTrigger('R', weapon.reloading || empty || game.dead ? { mode: 'off' } : t.r);
    out.setTrigger('L', game.dead ? { mode: 'off' } : t.l);
    pad.triggerPressThreshold = pad.hidConnected && !empty ? t.press : 0.45;
    pad.triggerReleaseThreshold = 0.25;
  };
  weapon.events.onFire = (kind) => {
    body.fire();
    const r = SHOT_RUMBLE[kind] || SHOT_RUMBLE.rifle;
    out.rumble(r[0], r[1], r[2]);
    out.kick('R', r[3], r[4], r[5]);
    applyTriggers();
  };
  weapon.events.onDry = () => { out.rumble(0.12, 0, 30); applyTriggers(); };
  weapon.events.onReloadStart = (kind, dur) => {
    body.reload(dur, kind === 'shotgun' ? Math.max(1, Math.round(dur / 0.55)) : 0);
    enemies.squad.playerReloading = true;
    applyTriggers();
  };
  weapon.events.onReloadEnd = () => {
    body.endReload();
    enemies.squad.playerReloading = false;
    out.rumble(0.25, 0.15, 50);
    applyTriggers();
  };
  weapon.events.onPump = () => { body.pump(); out.rumble(0.3, 0.5, 80); out.kick('L', 90, 6, 22); };
  weapon.events.onShellInsert = () => out.rumble(0.2, 0.1, 35);
  weapon.events.onSwitch = (kind) => {
    body.setWeapon(kind);
    if (game.third) weapon.fxSource = body.held.parts;
    applyTriggers();
  };
  setView(false);
  applyTriggers();

  // ---- everybody else's rounds -----------------------------------------------------------------
  ballistics.playerTest = (o, d, maxT) => {
    if (game.dead) return null;
    const h = body.hitTest(o, d, maxT);
    enemies._skinned = null; // the shared hit proxy now holds the player's pose
    return h;
  };
  const die = (dir) => {
    game.dead = true;
    game.deadT = 0;
    game.deaths++;
    player.frozen = true;
    player.crouching = true;
    weapon.enabled = false;
    weapon.setTrigger(false);
    weapon.setAds(false);
    enemies.squad.playerDown = true;
    game.viewBeforeDeath = !!game.third;
    setView(true);
    body.die(dir);
    hud.dead(true);
    audio.play('deathHit', 1);
    out.rumble(1, 1, 600);
    applyTriggers();
  };
  ballistics.onPlayerHit = (hit, point, dir, energy, shooter) => {
    if (game.dead) return;
    const zone = hit.zone;
    const entry = body.applyHit(hit, dir, energy);
    if (game.god) return;
    const base = zone === 'head' ? 92 : zone === 'neck' ? 70 : zone === 'chest' ? 31 : zone === 'abdomen' || zone === 'pelvis' ? 25 : zone.startsWith('leg') ? 15 : 12;
    const dmg = base * energy * rnd(0.85, 1.15) * game.damageScale;
    game.hp -= dmg;
    game.lastHurt = game.time;
    body.hurt = Math.min(1, (body.hurt || 0) + dmg / 70);
    // where it came from, relative to the view (0 = ahead, clockwise positive)
    const ang = Math.atan2(-dir.x, dir.z) + player.yaw;
    hud.damage(0.35 + dmg / 60, Math.atan2(Math.sin(ang), Math.cos(ang)));
    player.addFlinch(rnd(-1.6, 1.6) * (0.5 + dmg / 40), rnd(-1.6, 1.6) * (0.5 + dmg / 40));
    player.shake = Math.min(0.05, player.shake + 0.02);
    audio.play('hurt', clamp(0.6 + dmg / 50, 0.6, 1.2));
    audio.playAt('flesh', point, 0.8);
    blood.screenSplash(dmg > 20 ? 4 : 2);
    out.rumble(clamp(0.5 + dmg / 40, 0, 1), clamp(0.6 + dmg / 30, 0, 1), 160 + dmg * 3);
    if (energy > 0.4 && Math.random() < 0.6) {
      const m = new THREE.Matrix4().copy(entry.bone.matrixWorld).invert();
      blood.addBleeder({ owner: body, bone: entry.bone, local: entry.point.clone().applyMatrix4(m), dirLocal: dir.clone().negate().transformDirection(m), rate: 0.35, arterial: false, reserve: 1.6 });
    }
    if (game.hp <= 0) die(dir);
  };
  enemies.fireBullet = (enemy, origin, dir, energy) => ballistics.trace(origin, dir, energy, enemy).end.clone();

  const respawn = () => {
    game.dead = false;
    game.hp = game.maxHp;
    game.lastHurt = -99;
    game.timeScale = 1;
    player.frozen = false;
    player.crouching = false;
    placePlayer();
    if (game.throwables) { game.throwables.frag = 2; game.throwables.flash = 2; }
    if (game.grenades) game.grenades.clear();
    game.deaf = 0;
    weapon.enabled = true;
    enemies.reset();
    enemies.squad.playerDown = false;
    blood.clear();
    surfaceFx.clear();
    if (mission) {
      // a fresh attempt: the house as it was, everyone back at their posts
      if (!game.mapJustBuilt) mission.build(mission.seed);
      game.mapJustBuilt = false;
      tacVersion = props.version;
    } else props.reset();
    tac.rebuild();
    body.revive();
    setView(game.viewBeforeDeath);
    hud.dead(false);
    hud.clear(false);
    populate();
    game.cleared = false;
    game.missionStart = game.time;
    applyTriggers();
  };
  game.respawn = respawn;

  const populate = () => {
    if (mission) {
      enemies.autoSpawn = false;
      enemies.spawnHouse(mission.house);
    } else enemies.spawnWave(5);
  };

  // ---- the house: bullets break things, explosions hurt, doors open -----------------------------
  if (mission) {
    game.mission = mission;
    game.house = mission.house;
    mission.connect({
      ballistics, enemies, player, tac,
      onBlast: (pos, radius, power) => {
        const d = pos.distanceTo(player.eye);
        const k = clamp(1 - d / (radius * 1.6), 0, 1);
        player.shake = Math.min(0.09, player.shake + 0.07 * k + 0.01);
        out.rumble(clamp(0.4 + k, 0, 1), clamp(0.5 + k, 0, 1), 350);
        if (game.dead || game.god || d > radius || !tac.los(pos, player.eye)) return;
        const dmg = 140 * (1 - d / radius) * power;
        game.hp -= dmg;
        game.lastHurt = game.time;
        hud.damage(0.5 + dmg / 60);
        audio.play('hurt', 1);
        if (game.hp <= 0) die(new THREE.Vector3().subVectors(player.eye, pos).normalize());
      },
    });
    game.interact = () => {
      const r = mission.interact();
      if (r) out.rumble(0.15, 0.1, 60);
      return r;
    };
    // things that follow the map being played
    const onMap = () => {
      game.house = mission.house;
      game.mapId = mission.mapId;
      blood.floorAt = mission.heightFn();
      if (game.body) game.body.groundAt = blood.floorAt;
      if (game.paintMaps) game.paintMaps();
      const def = MAPS.find((m) => m.id === mission.mapId);
      game.missionName = 'CLEAR ' + (def ? def.name : 'THE HOUSE');
    };
    onMap();
    /** Play another map: builds it, then starts a fresh attempt there. */
    game.setMap = async (id) => {
      if (id === mission.mapId || game.loadingMap) return;
      game.loadingMap = true;
      hud.msg('LOADING…', 30);
      await new Promise((r) => setTimeout(r, 30));
      try {
        enemies.reset();
        blood.clear();
        surfaceFx.clear();
        await mission.setMap(id);
        game.mapJustBuilt = true;
        onMap();
        tacVersion = props.version;
        respawn();
        hud.msg(game.missionName, 2.5);
      } catch (err) {
        console.error(err);
        hud.msg('MAP FAILED TO LOAD', 3);
      } finally {
        game.loadingMap = false;
      }
    };
  }

  // ---- grenades ---------------------------------------------------------------------------------
  const grenades = new Grenades({ gfx, physics, RAPIER, audio, props });
  game.grenades = grenades;
  game.throwables = { frag: 2, flash: 2 };
  game.selThrow = 'frag';
  game.deaf = 0;
  // one light for anything that goes off (always in the scene, so no shader is rebuilt for it)
  const boomLight = new THREE.PointLight(0xffffff, 0, 30, 1.6);
  boomLight.position.set(0, -50, 0);
  gfx.scene.add(boomLight);
  let boomT = 0;
  const boom = (pos, intensity, color = 0xffffff) => {
    boomLight.position.copy(pos);
    boomLight.position.y += 0.35;
    boomLight.color.set(color);
    boomLight.intensity = boomLight.userData.peak = intensity;
    boomT = 0.14;
  };
  const _fd = new THREE.Vector3(), _fo = new THREE.Vector3(), _tv = new THREE.Vector3(), _tp = new THREE.Vector3(), _te = new THREE.Vector3();
  const fragBlast = (pos, def) => {
    boom(pos, 420, 0xffd2a0);
    if (mission) mission.destruction.explode(pos, def.radius, def.power);
    else { enemies.blast(pos, def.radius, def.power); audio.playAt('impact', pos, 2); }
    // the case comes apart: fragments are rounds like any other (they mark walls, wound people,
    // go through what a round goes through); most leave low and outward
    _fo.copy(pos);
    _fo.y += 0.1;
    for (let i = 0; i < 22; i++) {
      const a = Math.random() * Math.PI * 2, el = Math.asin(rnd(-0.05, 0.8));
      _fd.set(Math.cos(a) * Math.cos(el), Math.sin(el), Math.sin(a) * Math.cos(el));
      ballistics.trace(_fo, _fd.clone(), rnd(0.3, 0.55), null);
    }
    player.shake = Math.min(0.09, player.shake + 0.03);
  };
  const flashBang = (pos) => {
    audio.playAt('flashbang', pos, 1.6);
    boom(pos, 2600);
    fx.muzzleSmoke(pos, _fd.set(0, 1, 0), 5);
    enemies.squad.noise(pos, LOUD.blast * 0.8, 'blast');
    _fo.copy(pos);
    _fo.y += 0.3;
    for (const e of enemies.enemies) {
      if (e.state !== 'alive' || !e.brain.stun) continue;
      const d = e.head.distanceTo(_fo);
      if (d > 12) continue;
      if (d > 1.5 && !tac.los(_fo, e.head)) {
        if (d < 5) e.brain.stun(0.7 + 0.25 * (5 - d), pos); // the bang alone
        continue;
      }
      const hx = _fo.x - e.pos.x, hz = _fo.z - e.pos.z;
      const facing = (Math.sin(e.yaw) * hx + Math.cos(e.yaw) * hz) / Math.max(0.3, Math.hypot(hx, hz));
      const k = (1 - d / 12) * (facing > -0.2 ? 1 : 0.45);
      if (k > 0.08) e.brain.stun(1.2 + 5.5 * k, pos);
    }
    // and whoever threw it, if they watched it go off
    const d = player.eye.distanceTo(_fo);
    if (!game.dead && d < 14 && (d < 1.5 || tac.los(_fo, player.eye))) {
      const facing = _fd.subVectors(_fo, player.eye).divideScalar(Math.max(d, 0.01)).dot(player.forward);
      const k = clamp((1 - d / 14) * (facing > 0.2 ? 1 : 0.28), 0, 1);
      if (k > 0.05) {
        hud.flash(k);
        audio.play('earRing', k);
        game.deaf = Math.max(game.deaf, k);
        if (body.stun && game.third) body.stun(0.8 + 2.5 * k);
        player.shake = Math.min(0.06, player.shake + 0.04 * k);
        out.rumble(0.6 * k + 0.2, 0.9 * k, 250);
      }
    }
  };
  grenades.onDetonate = (kind, pos, def) => (kind === 'flash' ? flashBang(pos) : fragBlast(pos, def));
  grenades.onBounce = (pos) => enemies.squad.noise(pos, LOUD.clatter ?? 9, 'clatter');
  // aiming a throw: hold to see the arc, let go to throw
  let aimKind = null;
  const throwVel = (kind, v) => {
    gfx.camera.getWorldDirection(v);
    v.y += 0.17;
    v.normalize().multiplyScalar(THROWABLES[kind].speed * (1 - 0.18 * player.crouch));
    v.x += player.vel.x * 0.5;
    v.z += player.vel.z * 0.5;
    return v;
  };
  // where a throw leaves the hand: left of the eye line, an arm's length ahead (never beyond a wall)
  const throwFrom = (p) => {
    const m = gfx.camera.matrixWorld.elements;
    _te.copy(player.eye);
    p.set(_te.x - m[0] * 0.2 - m[8] * 0.42, _te.y - m[1] * 0.2 - m[9] * 0.42 + 0.04, _te.z - m[2] * 0.2 - m[10] * 0.42);
    _fd.subVectors(p, _te);
    const len = _fd.length();
    const h = props.raycast(_te, _fd, len + 0.1);
    if (h) p.copy(_te).addScaledVector(_fd, Math.max(0, h.t - 0.12) / len);
    return p;
  };
  const beginThrow = (kind) => {
    if (game.dead || aimKind) return;
    game.selThrow = kind;
    if (game.throwables[kind] <= 0) { hud.msg('NO ' + THROWABLES[kind].name + ' LEFT', 0.9); return; }
    if (weapon.busy) return;
    aimKind = kind;
  };
  const endThrow = (kind) => {
    if (!aimKind || (kind && kind !== aimKind)) return;
    const k = aimKind;
    aimKind = null;
    grenades.hideArc();
    if (game.dead || game.throwables[k] <= 0) return;
    const started = weapon.playThrow(k, {
      onRelease: (info) => {
        // out of the hand that threw it (the body's in third person), with the velocity aimed
        const p = game.third && body.grenadeWorldPos ? body.grenadeWorldPos(_tp) : _tp.copy(info.pos);
        _fd.subVectors(p, player.eye);
        const len = _fd.length();
        const h = len > 0.05 ? props.raycast(player.eye, _fd, len + 0.1) : null;
        if (h) throwFrom(p);
        grenades.throw(k, p, throwVel(k, _tv));
        out.rumble(0.25, 0.1, 50);
      },
    });
    if (!started) return;
    if (game.third && body.playThrow) body.playThrow();
    game.throwables[k]--;
    audio.play('grenadePin', 1);
  };

  // ---- close quarters: a strike with the weapon, or a quiet takedown from behind -----------------
  const meleeTarget = () => {
    let best = null, bs = 0.35;
    const fx = -Math.sin(player.yaw), fz = -Math.cos(player.yaw);
    for (const e of enemies.enemies) {
      if (e.state !== 'alive') continue;
      const dx = e.pos.x - player.pos.x, dz = e.pos.z - player.pos.z, d = Math.hypot(dx, dz);
      if (d > 1.7 || Math.abs(e.pos.y - player.pos.y) > 1) continue;
      const s = (d < 0.3 ? 1 : (dx * fx + dz * fz) / d) - d * 0.15;
      if (s > bs) { bs = s; best = e; }
    }
    return best;
  };
  const takedownTarget = () => {
    if (game.dead || weapon.busy) return null;
    const e = meleeTarget();
    return e && e.brain.canTakedown && e.brain.canTakedown(player.pos) ? e : null;
  };
  game.takedowns = 0;
  const meleeHit = (info) => {
    const e = meleeTarget();
    const dir = info && info.dir ? info.dir : player.forward;
    if (e) {
      if (e.brain.canTakedown && e.brain.canTakedown(player.pos)) {
        (e.brain.takedown ? e.brain.takedown() : e.die('takedown'));
        game.takedowns++;
        audio.playAt('limb', e.head, 0.8);
        hud.hitmark(true);
        out.rumble(0.5, 0.8, 150);
        return;
      }
      // seen coming: it hurts and staggers him, and he knows exactly where you are
      audio.playAt('limb', e.head, 1);
      audio.playAt('flesh', e.head, 0.6);
      out.rumble(0.6, 0.9, 120);
      e.kb.addScaledVector(_fd.set(dir.x, 0, dir.z).normalize(), 2.2);
      e.hurtPose = Math.min(1, (e.hurtPose || 0) + 0.5);
      e.hp -= 40;
      hud.hitmark(e.hp <= 0);
      if (e.hp <= 0) e.die('melee');
      else {
        if (e.brain.stun) e.brain.stun(1.3, player.pos);
        else { e.stun = Math.max(e.stun, 1.3); e.anim.stagger(1.5); }
        enemies.squad.noise(e.head, LOUD.pain, 'pain', e.brain);
      }
      return;
    }
    // nothing but furniture: glass breaks, wood knocks
    const h = props.raycast(player.eye, dir, 1.15);
    if (h) {
      // a boot to a shut door: it bangs open, and whoever stands behind it is caught flat-footed
      const map = mission ? mission.house : null;
      const door = map && map.doors ? map.doors.find((d) => d.leaf === h.prop) : null;
      if (door && door.kind === 'door' && door.setOpen && !door.broken && !mission.doorIsOpen(door)) {
        door.setOpen(true, player.pos);
        if (h.prop.dynamic) h.prop.applyImpulse(h.point, _tv.copy(dir).multiplyScalar(Math.min(22, h.prop.body.mass() * 3)));
        audio.playAt('hitWood', h.point, 1);
        audio.playAt('impact', h.point, 0.8);
        fx.propImpact(h.point, h.normal, dir, h.prop.material || 'wood');
        enemies.squad.noise(h.point, LOUD.door * 2.6, 'door');
        const side = (player.pos.x - door.x) * (door.nx ?? 0) + (player.pos.z - door.z) * (door.nz ?? 1);
        let caught = 0;
        for (const e of enemies.enemies) {
          if (e.state !== 'alive' || Math.abs(e.pos.y - player.pos.y) > 1.2) continue;
          const ex = e.pos.x - door.x, ez = e.pos.z - door.z;
          if (Math.hypot(ex, ez) > 2.4) continue;
          if ((ex * (door.nx ?? 0) + ez * (door.nz ?? 1)) * side > 0.15) continue; // on my side of it
          if (e.brain.stun) e.brain.stun(1.1, h.point);
          else { e.stun = Math.max(e.stun || 0, 1.1); e.anim.stagger(1.2); }
          caught++;
        }
        game.breaches = (game.breaches || 0) + 1;
        game.lastBreach = { door: door.id, caught };
        out.rumble(0.8, 0.7, 140);
        gfx.final.uniforms.uPunch.value = Math.min(0.5, gfx.final.uniforms.uPunch.value + 0.3);
        return;
      }
      fx.propImpact(h.point, h.normal, dir, h.prop.material || 'concrete');
      audio.playAt(h.prop.material === 'wood' ? 'hitWood' : h.prop.material === 'metal' ? 'hitMetal' : 'impact', h.point, 0.7);
      if (ballistics.onPropHit) ballistics.onPropHit(h.prop, { point: h.point, normal: h.normal, dir, energy: 0.3, exit: false }, null);
      if (h.prop.dynamic) h.prop.applyImpulse(h.point, _tv.copy(dir).multiplyScalar(Math.min(14, h.prop.body.mass() * 2)));
      enemies.squad.noise(h.point, LOUD.impact, 'impact');
      out.rumble(0.3, 0.5, 70);
    }
  };
  const melee = () => {
    if (game.dead || weapon.busy) return false;
    if (!weapon.playMelee({ onHit: meleeHit })) return false;
    if (game.third && body.playMelee) body.playMelee();
    return true;
  };
  game.melee = melee;

  // ---- voices: what the guards say is heard (and read) --------------------------------------------
  registerVoices();
  registerFootsteps();
  let sayT = -9, sayLine = '', sayLineT = -9;
  const sayHook = (brain, line) => {
    const e = brain && brain.e;
    if (!e || e.state !== 'alive') return;
    const L = LINES[line] || LINES.alert;
    if (e.voice === undefined) e.voice = Math.floor(Math.random() * VOICE_PITCH.length);
    const now = game.time;
    if (e.saidT !== undefined && now - e.saidT < 0.7) return; // not two lines on top of one another
    // nor a whole room saying the same thing at once: one voice at a time, a line not repeated at once
    if (now - sayT < 0.3 || (line === sayLine && now - sayLineT < 1.1)) return;
    sayT = sayLineT = now;
    sayLine = line;
    e.saidT = now;
    audio.playAt(L[0] + e.voice, e.head, L[1]);
    // the words, when he is near enough to make them out (a shout carries further than a mutter)
    const dx = e.head.x - player.eye.x, dy = e.head.y - player.eye.y, dz = e.head.z - player.eye.z;
    const d = Math.hypot(dx, dy, dz);
    const reach = L[1] > 1.1 ? 30 : L[1] > 0.95 ? 20 : 13;
    // (a line stays up long enough to be read unless something more urgent is shouted over it)
    if (d > reach || (hud.subT > 1.2 && !(L[1] > 1.1 && !hud.subLoud))) return;
    const side = d > 0.5 ? (dx * Math.cos(player.yaw) - dz * Math.sin(player.yaw)) / d : 0;
    hud.subLoud = L[1] > 1.1;
    hud.sub(L[2][Math.floor(Math.random() * L[2].length)], side, L[1] > 1.1);
  };
  const alarmHook = () => {
    audio.play('alarmSting', 0.9);
    out.rumble(0.35, 0.6, 320);
  };
  game.say = sayHook;
  game.throwGrenade = (kind = 'frag') => { beginThrow(kind); endThrow(kind); };
  populate();

  // ---- UI / input ---------------------------------------------------------------------------
  const overlay = $('overlay');
  $('loading').textContent = 'CLICK TO DEPLOY';
  const start = (lock = true) => {
    audio.init();
    if (lock) player.lock();
    overlay.classList.add('hidden');
  };
  overlay.addEventListener('click', () => start());
  canvas.addEventListener('click', () => { if (!player.locked) start(); });
  document.addEventListener('pointerlockchange', () => {
    if (document.pointerLockElement !== canvas && !game.noPause && !game.padPlay) overlay.classList.remove('hidden');
  });
  const padBtn = $('padBtn'), padInfo = $('padInfo');
  if (padBtn) {
    padBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!pad.hidSupported) { padInfo.textContent = 'This browser has no WebHID: rumble only (Chrome or Edge give adaptive triggers)'; return; }
      padInfo.textContent = 'Choose the controller in the browser prompt…';
      try { await pad.connectHID(); } catch (err) { /* reported below */ }
      padInfo.textContent = pad.hidConnected
        ? `DualSense linked over ${pad.hidTransport}: adaptive triggers on`
        : pad.hidError === 'bluetooth' ? 'Over Bluetooth the pad is left alone to keep its input working: plug it in by USB for adaptive triggers'
        : pad.hidError === 'cancelled' ? 'No controller chosen' : 'Could not open the controller';
      applyTriggers();
    });
  }
  window.addEventListener('pagehide', () => pad.dispose());
  // weapon light: a narrow warm beam from the muzzle end of the view
  // (it sits at the muzzle, ahead of the weapon: a lamp level with the receiver lights the gun in the
  // hand far more than the room, which is a white blob in the corner of the eye)
  const torch = new THREE.SpotLight(0xfff0d8, 0, 32, 0.38, 0.62, 1.4);
  torch.position.set(0.07, -0.1, -0.66);
  torch.target.position.set(0.02, -0.03, -8);
  gfx.camera.add(torch, torch.target);
  game.torch = torch;
  const toggleTorch = () => { torch.intensity = torch.intensity > 0 ? 0 : mission && mission.skyLight < 0.3 ? 95 : 38; audio.play('selector', 0.5); hud.msg(torch.intensity > 0 ? 'LIGHT ON' : 'LIGHT OFF', 0.7); };
  const toggleSlow = () => { game.slowmo = !game.slowmo; hud.msg(game.slowmo ? 'SLOW MOTION' : 'REAL TIME'); };
  const toggleView = () => { if (game.dead) return; setView(!game.third); hud.msg(game.third ? 'THIRD PERSON' : 'FIRST PERSON'); };
  const clearBodies = () => { enemies.clearBodies(); blood.clear(); surfaceFx.clear(); hud.msg('CLEARED'); };
  const swapShoulder = () => { player.shoulder = -player.shoulder; if (!game.third) hud.msg(player.shoulder > 0 ? 'RIGHT SHOULDER' : 'LEFT SHOULDER', 0.8); };
  // one key for whatever is in reach: a man's back, a door, or failing both a strike with the weapon
  const interact = () => {
    if (takedownTarget()) return melee();
    if (game.canInteract && game.interact) return game.interact();
    return melee();
  };
  const nextMap = (dir = 1) => {
    if (!game.setMap) return;
    const i = MAPS.findIndex((m) => m.id === game.mapId);
    game.setMap(MAPS[(i + dir + MAPS.length) % MAPS.length].id);
  };
  // the map buttons on the menu
  const mapBox = $('maps');
  const paintMaps = () => { if (mapBox) for (const b of mapBox.children) b.classList.toggle('on', b.dataset.map === game.mapId); };
  if (mapBox && mission) {
    for (const m of MAPS) {
      const b = document.createElement('button');
      b.dataset.map = m.id;
      b.innerHTML = `<b>${m.name}</b><span>${m.blurb}</span>`;
      b.addEventListener('click', (ev) => { ev.stopPropagation(); if (game.setMap) game.setMap(m.id).then(paintMaps); });
      mapBox.appendChild(b);
    }
    paintMaps();
  }
  game.paintMaps = paintMaps;
  const DEBUG = /[?&]debug\b/.test(location.search);
  document.addEventListener('keyup', (e) => {
    if (e.code === 'KeyG') endThrow('frag');
    if (e.code === 'KeyH') endThrow('flash');
  });
  document.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (e.code === 'KeyT') toggleSlow();
    if (e.code === 'KeyV') toggleView();
    if (e.code === 'KeyX') swapShoulder();
    if (e.code === 'KeyF') interact();
    if (e.code === 'KeyZ') melee(); // strike, or kick a shut door in
    if (e.code === 'KeyL') toggleTorch();
    if (e.code === 'KeyG') beginThrow('frag');
    if (e.code === 'KeyH') beginThrow('flash');
    if (e.code === 'KeyM') nextMap(1);
    if (e.code === 'Enter' && game.cleared) respawn();
    if (DEBUG && e.code === 'KeyN') enemies.spawnInFront();
    if (DEBUG && e.code === 'KeyO') {
      enemies.frozen = !enemies.frozen;
      hud.msg(enemies.frozen ? 'ENEMIES HOLDING' : 'ENEMIES RELEASED');
    }
    if (e.code === 'KeyK') clearBodies();
    if (e.code === 'KeyP') {
      const on = !gfx.gtao.enabled;
      gfx.setQuality({ ao: on, bloom: on });
      hud.msg(on ? 'POST FX ON' : 'POST FX OFF');
    }
  });

  // ?test : unattended runs (no menu pause, no controller, no damage to the player)
  if (new URLSearchParams(location.search).has('test')) {
    game.noPause = game.noPad = game.god = true;
    overlay.classList.add('hidden');
  }

  // ---- gamepad ---------------------------------------------------------------------------------
  let sprintLatch = false, padSeen = false, hbT = 0, lightKey = '';
  const readPad = (rdt) => {
    pad.update(rdt);
    const st = pad.state, P = player.pad;
    if (!pad.connected || game.noPad) { if (!game.noPad) { P.moveX = P.moveY = P.lookX = P.lookY = P.lean = 0; P.sprint = P.jump = false; } return; }
    if (!padSeen) { padSeen = true; hud.msg((pad.name || 'CONTROLLER').toUpperCase() + ' CONNECTED', 2.5); applyTriggers(); }
    const paused = !overlay.classList.contains('hidden') && !game.noPause;
    if (paused) {
      if (st.pressed.cross || st.pressed.options) { game.padPlay = true; start(false); }
      if (st.pressed.dpadLeft) nextMap(-1);
      if (st.pressed.dpadRight) nextMap(1);
      P.moveX = P.moveY = P.lookX = P.lookY = 0;
      return;
    }
    if (st.pressed.options && game.cleared) { respawn(); return; } // house clear: go again
    if (st.pressed.options) { overlay.classList.remove('hidden'); document.exitPointerLock?.(); return; }
    P.moveX = st.moveX;
    P.moveY = -st.moveY;
    P.lookX = st.lookX;
    P.lookY = -st.lookY;
    if (st.pressed.l3) sprintLatch = true;
    if (st.moveY < 0.5) sprintLatch = false;
    P.sprint = sprintLatch;
    P.lean = (st.buttons.r1 ? 1 : 0) - (st.buttons.l1 ? 1 : 0);
    const reach = game.canInteract || !!game.takedown;
    if (st.pressed.cross && reach) interact();
    P.jump = st.buttons.cross && !reach;
    if (st.pressed.circle) player.crouching = !player.crouching;
    if (st.r2Pressed) weapon.setTrigger(true);
    if (st.r2Released) weapon.setTrigger(false);
    if (st.l2Pressed) weapon.setAds(true);
    if (st.l2Released) weapon.setAds(false);
    if (st.pressed.square) weapon.startReload();
    if (st.pressed.triangle) weapon.cycle(1);
    if (st.pressed.dpadRight) toggleTorch();
    if (st.pressed.dpadLeft) swapShoulder();
    if (st.pressed.dpadDown) beginThrow('frag');
    if (st.released.dpadDown) endThrow('frag');
    if (st.pressed.dpadUp) beginThrow('flash');
    if (st.released.dpadUp) endThrow('flash');
    if (st.pressed.r3) melee();
    if (st.pressed.touchpad) toggleView();
    if (st.pressed.create) weapon.toggleMode();
    // lightbar follows health
    const f = clamp(game.hp / game.maxHp, 0, 1);
    const key = game.dead ? 'd' : String(Math.round(f * 8));
    if (key !== lightKey) {
      lightKey = key;
      if (game.dead) out.setLightbar(60, 0, 0);
      else out.setLightbar(Math.round(255 * (1 - f * 0.75)), Math.round(40 + 150 * f), Math.round(30 + 190 * f));
    }
  };

  // ---- main loop ----------------------------------------------------------------------------
  let last = performance.now();
  const _fwd = new THREE.Vector3();
  let fpsT = 0, fpsN = 0, tacT = 0, tacDirty = false, tacAge = 0, tacVersion = props.version;
  const _camP = new THREE.Vector3(), _camQ = new THREE.Quaternion();
  game.view = (px, py, pz, lx, ly, lz, fov) => {
    game.freecam = px === undefined ? null : { pos: new THREE.Vector3(px, py, pz), look: new THREE.Vector3(lx, ly, lz), fov };
    body.setFirstPerson(game.freecam ? false : !game.third);
  };
  // debug cameras relative to the line of fire at an enemy (or a world point)
  const _aim = (e) => {
    const c = !e ? game.player.pos : e.isVector3 ? e : game.bonePos(e, 'Hips');
    const cam = player.eye;
    const dx = c.x - cam.x, dz = c.z - cam.z;
    const L = Math.hypot(dx, dz) || 1;
    return { c, fx: dx / L, fz: dz / L };
  };
  game.side = (e, d = 2.6, f = 1.0, h = 1.5, fov = 45, lookH = 1.2) => {
    const { c, fx, fz } = _aim(e);
    game.view(c.x - fz * d + fx * f, h, c.z + fx * d + fz * f, c.x + fx * f, lookH, c.z + fz * f, fov);
  };
  game.top = (e, h = 4, f = 1.5, fov = 50) => {
    const { c, fx, fz } = _aim(e);
    game.view(c.x + fx * f, h, c.z + fz * f + 0.01, c.x + fx * f, 0, c.z + fz * f, fov);
  };

  // debug: run the simulation ahead without drawing (tests keep working while the window is hidden)
  let noDraw = false;
  game.fast = (seconds, step = 1 / 30) => {
    noDraw = true;
    try {
      for (let t = 0; t < seconds; t += step) tick(step);
    } finally {
      noDraw = false;
    }
    return game.time;
  };
  function frame(now) {
    requestAnimationFrame(frame);
    const rdt = Math.min(0.05, (now - last) / 1000);
    last = now;
    tick(rdt);
  }
  function tick(rdt) {
    readPad(rdt);
    const paused = !overlay.classList.contains('hidden') && !game.noPause;
    if (paused) {
      // the world holds still behind the menu
      gfx.render(0, game.time);
      return;
    }
    // smooth time-scale transitions
    const targetScale = game.dead ? 0.35 : game.slowmo ? 0.14 : 1;
    game.timeScale += (targetScale - game.timeScale) * (1 - Math.exp(-rdt * 9));
    if (Math.abs(game.timeScale - targetScale) < 0.002) game.timeScale = targetScale;
    const dt = rdt * game.timeScale;
    game.time += dt;
    audio.timeScale = game.timeScale;

    // ---- health
    if (game.dead) {
      game.deadT += rdt;
      if (game.deadT > 4.5) respawn();
    } else if (game.hp < game.maxHp * 0.6 && game.time - game.lastHurt > 6) {
      // catching your breath only gets you so far: wounds stay
      game.hp = Math.min(game.maxHp * 0.6, game.hp + 7 * dt);
    }
    body.hurt = Math.max(0, (body.hurt || 0) - dt * 0.12);
    hud.health(game.hp, game.maxHp);
    const low = game.dead ? 0 : 1 - clamp(game.hp / 45, 0, 1);
    // ears: wounds muffle the world, and so does a flashbang for a few seconds
    game.deaf = Math.max(0, game.deaf - rdt * 0.22);
    audio.setLowHealth(Math.max(low, Math.min(1, game.deaf * 1.2)));
    if (low > 0.1) {
      hbT -= rdt;
      if (hbT <= 0) { hbT = 0.95 - 0.35 * low; audio.play('heartbeat', 0.5 + 0.5 * low); out.rumble(0, 0.25 * low, 90); }
    }

    tac.syncDynamic();
    if (mission) {
      const door = mission.update(dt, gfx.camera.position);
      game.canInteract = !!door && !game.dead;
      game.takedown = takedownTarget();
      const key = pad.connected ? '✕ / F' : 'F';
      if (game.takedown) hud.prompt(pad.connected ? 'R3 / F' : 'F', 'TAKEDOWN');
      else if (game.canInteract) hud.prompt(key, door.kind === 'garage' ? (mission.doorIsOpen(door) ? 'LOWER DOOR' : 'RAISE DOOR') : mission.doorIsOpen(door) ? 'CLOSE DOOR' : 'OPEN DOOR');
      else hud.prompt(null);
    } else game.takedown = takedownTarget();
    player.update(dt, rdt);
    if (player.fallSpeed) {
      // dropping a storey hurts; dropping further hurts a lot
      const v = player.fallSpeed;
      player.fallSpeed = 0;
      if (v > 7 && !game.dead) {
        out.rumble(0.7, 0.9, 160);
        audio.play('bodyfall', 0.9);
        enemies.noise(player.pos, 22, 'body');
        if (!game.god) {
          game.hp -= (v - 7) * 11;
          game.lastHurt = game.time;
          hud.damage(0.5);
          audio.play('hurt', 0.9);
          if (game.hp <= 0) die(new THREE.Vector3(0, -1, 0));
        }
      }
    }
    if (mission) {
      const pl = mission.playerLight || (mission.playerLight = { on: false, pos: player.eye, dir: player.forward, range: 16 });
      pl.on = torch.intensity > 0;
    }
    hud.fov = gfx.camera.fov;
    if (player.stepFlag) {
      player.stepFlag = false;
      // what is underfoot, and how hard the foot comes down (a crouched step is barely there)
      const surf = mission ? mission.surfaceAt(player.pos.x, player.pos.z, player.pos.y) : null;
      const sp = player.speed || 0;
      const vol = (player.crouch || 0) > 0.5 ? 0.3 : player.sprinting ? 1.3 : sp > 2.4 ? 0.8 : 0.5;
      audio.play(STEP_SOUND[surf] || 'step', vol, (Math.random() - 0.5) * 0.3);
    }
    audio.setListener(player.camPos, player.yaw);
    body.update(dt, weapon);
    // how close the nearest thing straight ahead is (the weapon gives way to walls and doors)
    if (player.tp < 0.5 && !game.dead) {
      gfx.camera.getWorldDirection(_fwd);
      const h = props.raycast(player.eye, _fwd, 1.2);
      weapon.wallDist = h ? h.t : null;
    } else weapon.wallDist = null;
    weapon.update(dt, rdt);
    enemies.update(dt, rdt, game.time);
    physics.step(rdt, game.timeScale, (a) => enemies.preStep(a), () => { enemies.postStep(); body.postStep(); });
    enemies.postPhysics(dt);
    body.postPhysics();
    grenades.update(dt); // (before the props' speed limit, so what a blast throws is held to it this frame)
    props.update(dt);
    if (aimKind) {
      if (game.dead || weapon.busy) { aimKind = null; grenades.hideArc(); }
      else grenades.showArc(throwFrom(_tp), throwVel(aimKind, _tv));
    }
    if (boomT > 0) {
      boomT -= rdt;
      boomLight.intensity = boomT > 0 ? boomLight.userData.peak * (boomT / 0.14) ** 2 : 0;
    }
    hud.throwables(game.throwables, game.selThrow);
    debris.update(dt);
    blood.update(dt, game.time);
    fx.update(dt, rdt);
    hud.update(rdt);
    // cover that has been knocked about: refresh the tactical picture once it has come to rest
    tacT -= rdt;
    if (tacT <= 0) {
      tacT = 0.5;
      let moving = false;
      for (const p of props.props) if (p.dynamic && !p.body.isSleeping()) { moving = true; break; }
      if (props.version !== tacVersion) { tacVersion = props.version; tacDirty = true; }
      if (moving && tacAge < 2.5) { tacDirty = true; tacAge += 0.5; }
      else if (tacDirty) { tacDirty = false; tacAge = 0; tac.rebuild(); }
    }
    gfx.final.uniforms.uSlowmo.value = game.dead ? 1 : 1 - (game.timeScale - 0.14) / 0.86;
    if (game.freecam) {
      // debug: render from an arbitrary viewpoint without disturbing the player state
      const cam = gfx.camera;
      _camP.copy(cam.position); _camQ.copy(cam.quaternion);
      cam.position.copy(game.freecam.pos);
      cam.lookAt(game.freecam.look);
      if (game.freecam.fov) { cam.fov = game.freecam.fov; cam.updateProjectionMatrix(); }
      weapon.rig.visible = false;
      cam.updateMatrixWorld(true);
      if (!noDraw) gfx.render(rdt, game.time);
      weapon.rig.visible = true;
      cam.position.copy(_camP); cam.quaternion.copy(_camQ);
      cam.updateMatrixWorld(true);
    } else if (!noDraw) gfx.render(rdt, game.time);
    if (game.mag) {
      // debug magnifier: blow up a region of the frame (CSS px) to full screen
      const m = game.mag;
      const k = canvas.width / window.innerWidth;
      m.ctx.imageSmoothingEnabled = true;
      m.ctx.drawImage(canvas, m.x * k, m.y * k, m.w * k, m.h * k, 0, 0, m.el.width, m.el.height);
    }

    // ---- who is starting to notice (an arc toward each of the four most aware), and the site's mood
    {
      const W = game._watch || (game._watch = []);
      W.length = 0;
      if (!game.dead) {
        for (const e of enemies.enemies) {
          if (e.state !== 'alive') continue;
          const b = e.brain;
          let v = 0, cls = '';
          if (b.mode >= 3) { if (b.sees) { v = 1; cls = 'hot'; } }
          else if (b.mode === 2) { v = b.sees ? Math.max(0.6, b.aware || 0) : (b.aware || 0) * 0.8; cls = 'search'; }
          else v = Math.max(b.aware || 0, b.mode === 1 && b.sees ? 0.25 : 0);
          if (v > 0.03) W.push({ v, cls, x: e.pos.x, z: e.pos.z });
        }
        W.sort((p, q) => q.v - p.v);
      }
      for (let i = 0; i < 4; i++) {
        const w = W[i];
        if (!w) { hud.detect(i, 0); continue; }
        const a = Math.atan2(w.x - player.pos.x, -(w.z - player.pos.z)) + player.yaw;
        hud.detect(i, w.v, Math.atan2(Math.sin(a), Math.cos(a)), w.cls);
      }
      const sq = enemies.squad;
      // how loud the player is being: the reach of their footsteps on this floor (a shot fills the bar)
      {
        const sp = player.speed || 0, cr = (player.crouch || 0) > 0.5;
        let loud = !player.onGround || sp < 0.9 ? 0 : cr ? (sp > 1 ? STEP.sneak : 0) : sp > 4.5 ? STEP.run : sp > 2.4 ? STEP.walk : STEP.slow;
        const map = mission ? mission.house : null;
        const room = loud && map && map.roomAt ? map.roomAt(player.pos.x, player.pos.z, player.pos.y) : null;
        if (room && typeof room.floor === 'string') loud *= STEP.floor[room.floor] ?? 1;
        game.noiseHold = Math.max(0, (game.noiseHold || 0) - rdt * 1.6);
        const want = Math.max(Math.min(1, loud / 11), game.noiseHold);
        game.noiseNow = (game.noiseNow || 0) + (want - (game.noiseNow || 0)) * Math.min(1, rdt * (want > (game.noiseNow || 0) ? 14 : 5));
        hud.noise(game.noiseNow);
      }
      if (sq.onSay !== sayHook) sq.onSay = sayHook;
      if (sq.onAlarm !== alarmHook) sq.onAlarm = alarmHook;
      const tier = sq.tier ?? (sq.alerted ? 3 : 0);
      const alive = enemies.aliveCount();
      hud.tier(alive ? tier : 0, !alive ? 'ALL DOWN' : tier === 3 ? 'COMBAT' : tier === 2 ? 'SEARCHING' : tier === 1 ? 'SUSPICIOUS' : sq.everAlerted ? 'WARY' : 'UNDETECTED', alive && sq.alarm);
      sq.playerLight = torch.intensity > 0;
    }

    fpsT += rdt;
    fpsN++;
    game.frames++;
    if (fpsT >= 0.5) {
      game.fps = fpsN / fpsT;
      fpsT = 0;
      fpsN = 0;
      hud.statsEl.textContent = `${game.fps.toFixed(0)} FPS`;
      const alive = enemies.aliveCount();
      hud.objective(`<b>${game.missionName || 'CLEAR THE HOUSE'}</b>\nHOSTILES ${alive}`);
      // how well lit the player is where they stand (what a watcher has to go on)
      if (mission) hud.light(enemies.squad.light ? enemies.squad.light(player.pos) : mission.lightAt(player.pos));
      if (game.mission && !alive && !game.cleared && !game.dead) {
        game.cleared = true;
        const t = game.time - (game.missionStart || 0);
        const def = MAPS.find((m) => m.id === game.mapId);
        const quiet = !enemies.squad.everAlerted ? '  ·  NEVER SEEN' : !enemies.squad.alarm ? '  ·  NO ALARM' : '';
        hud.clear(true, `${enemies.kills} DOWN  ·  ${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}  ·  ${game.deaths} DEATHS${quiet}`, (def ? def.name.replace('THE ', '') : 'HOUSE') + ' CLEAR');
      }
    }
  }
  requestAnimationFrame(frame);
}

boot().catch((e) => {
  console.error(e);
  $('loading').textContent = 'FAILED: ' + e.message;
});
