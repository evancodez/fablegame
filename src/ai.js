// Enemy decision making for close quarters: awareness, information and tactics.
//
// Nobody knows where the player is until they have seen or heard something, and nobody knows what
// somebody else knows unless they were told. Every guard has his own tier:
//
//   0 UNAWARE     the routine: standing a post, walking a beat, wandering about the room
//   1 SUSPICIOUS  noticed something: stops, looks, listens, perhaps goes to see (with a mate)
//   2 SEARCHING   sure somebody is here but not where: weapon up, checks the last sign of them,
//                 sweeps the rooms around it, or takes a post covering the way into his own
//   3 COMBAT      has (or just had) eyes on the player, or is being shot at
//
// and his own belief about where the intruder is (`suspect`, how sure, how old). Seeing is a
// matter of time (aisense.js); hearing depends on what the sound was and what stood in the way.
// News travels by shouting (earshot, walls muffle it) and by a radio call that takes a couple of
// seconds to make: kill the caller first and the rest of the site never hears of it. A completed
// call, unsuppressed gunfire or an explosion puts the whole site on alarm, which makes everybody
// take up arms and cover their own patch, but tells no one where the player is. Only the two or
// three nearest go toward trouble; a squad object rations who is moving up and who is shooting.
// When the trail goes cold they hunt the last place, widen out room by room, and in the end go
// back to their rounds wary: weapons in hand and quick to react, never relaxed again.
import * as THREE from 'three';
import { UNAWARE, SUSPICIOUS, SEARCHING, COMBAT, TIERS, LOUD, STEP, SIGHT, Senses, detectTime, visibility, coneFactor, muffle } from './aisense.js';

export { LOUD, UNAWARE, SUSPICIOUS, SEARCHING, COMBAT };

const V3 = THREE.Vector3;
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = THREE.MathUtils.clamp;
const pickR = (r) => rnd(r[0], r[1]);
const EYE = 1.45; // height above the floor that beliefs and aim points are kept at

// how each weapon is fought with (ranges are for rooms and corridors)
export const ROLES = {
  rifle: {
    range: [2.5, 8, 34], burst: [2, 4], gap: 0.088, pause: [0.55, 1.2], aimDelay: [0.38, 0.7], err: 0.058, errMin: 0.021,
    mobility: 0.3, peek: [1.7, 3.4], hide: [0.9, 2.5], ammo: 30, reload: 2.7, sprint: 4.1, jog: 2.7, rush: 0.05,
  },
  pistol: {
    range: [2, 6, 22], burst: [1, 3], gap: 0.27, pause: [0.3, 0.8], aimDelay: [0.26, 0.5], err: 0.06, errMin: 0.026,
    mobility: 0.7, peek: [1.2, 2.4], hide: [0.5, 1.6], ammo: 12, reload: 2.1, sprint: 4.6, jog: 3.0, rush: 0.2,
  },
  shotgun: {
    range: [1.5, 4.5, 14], burst: [1, 1], gap: 1.0, pause: [0.15, 0.5], aimDelay: [0.3, 0.55], err: 0.045, errMin: 0.028,
    mobility: 0.9, peek: [1.4, 2.6], hide: [0.4, 1.2], ammo: 5, reload: 3.3, sprint: 4.3, jog: 2.9, rush: 0.55,
  },
};

// what kind of man he is: [share, aggression range, nerve range, how readily he asks for company]
const TEMPERS = {
  cautious: { p: 0.25, aggr: [0.12, 0.42], nerve: [0.45, 0.8], mate: 0.9, look: 0.55 },
  steady: { p: 0.3, aggr: [0.35, 0.7], nerve: [0.65, 1.0], mate: 0.45, look: 0.75 },
  bold: { p: 0.25, aggr: [0.65, 0.95], nerve: [0.8, 1.0], mate: 0.2, look: 0.95 },
  jumpy: { p: 0.2, aggr: [0.3, 0.8], nerve: [0.4, 0.65], mate: 0.7, look: 0.8 },
};
const pickTemper = () => {
  let r = Math.random();
  for (const k in TEMPERS) { r -= TEMPERS[k].p; if (r <= 0) return k; }
  return 'steady';
};

const _a = new V3(), _b = new V3(), _c = new V3(), _p1 = new V3(), _p2 = new V3();
const _src = new V3(), _step = new V3(), _r = new V3();

export class Squad {
  constructor(tac, player) {
    this.tac = tac;
    this.player = player;
    this.house = null; // any map object (see the contract): rooms, doors, stairs, roomAt, floorAt ...
    this.members = [];
    this.time = 0;
    this.fireJoinT = -1e9;
    this.lastKnown = new V3(0, 0, 0); // where somebody last actually saw the player (nobody reads minds: brains use their own)
    this.lastSeen = -1e9;
    this.alerted = false; // somebody is at least searching
    this.everAlerted = false;
    this.tier = 0; // highest tier among the living
    this.status = TIERS[0]; // 'unaware' | 'suspicious' | 'searching' | 'combat'
    this.alarm = false; // the whole site knows there is an armed intruder
    this.alarmAt = -1e9;
    this.alarmWhy = null;
    this.alarmPos = new V3();
    this.radioAt = -1e9; // last completed radio call
    this.quietAt = 0; // last time anybody had real news of the intruder
    this.checked = new Map(); // room id -> when somebody last looked it over
    this.shooters = new Set();
    this.pushers = new Set(); // those moving toward trouble
    this.maxShooters = 2;
    this.maxPushers = 2; // in a fight
    this.maxSearchers = 3; // when looking for one
    this.difficulty = 1; // scales aim error (lower = deadlier)
    this.playerReloading = false;
    this.playerDown = false;
    this.holdFire = false; // debug: nobody shoots
    this.blind = false; // debug: nobody notices anything
    this.onAlert = null; // (brain, why) => {} each time one goes from routine to searching or fighting
    this.onAlarm = null; // (why, pos) => {} when the site alarm goes up
    this.onSay = null; // (brain, line) => {} 'huh' | 'contact' | 'mandown' | 'fire' | 'radio' | 'withme' | 'clear'
    this.lightAt = null; // (pos) => 0..1, provided by the game; estimated from the map until then
    this.playerLight = null; // is the player's weapon light on? (null: look at game.torch)
    this.bodies = []; // dead people somebody could find
    this.senses = new Senses(this);
    this._hear = [];
    this._queue = [];
    this._busy = false;
    this._lk = null; this._lt = -1e9; this._lp = new V3();
    this._stepT = 0.35; this._air = false; this._airT = 0;
    this._litT = -1e9; this._lit = 1; this._torch = false; this._plRoom = null;
    this._rooms = null; this._roomsFor = null;
    this._roomT = -1e9;
  }
  add(b) { this.members.push(b); }
  remove(b) {
    const i = this.members.indexOf(b);
    if (i >= 0) this.members.splice(i, 1);
    this.shooters.delete(b);
    this.pushers.delete(b);
  }
  update(dt) {
    this.time += dt;
    for (const s of this.shooters) if (!s.e.alive) this.shooters.delete(s);
    for (const s of this.pushers) if (!s.e.alive) this.pushers.delete(s);
    let tier = 0;
    for (const m of this.members) if (m.e.alive && m.mode > tier) tier = m.mode;
    this.tier = tier;
    this.status = TIERS[tier];
    this.alerted = tier >= SEARCHING;
    this._feet(dt);
    if (this._queue.length && !this._busy) this._drain();
    if (tier >= SEARCHING && this.time - this._roomT > 1) {
      // a room with one of ours standing guard in it needs no searching
      this._roomT = this.time;
      for (const m of this.members) if (m.e.alive && m.mode >= SEARCHING && m.here && m.duty === 'hold') this.checked.set(m.here.id, this.time);
    }
  }
  reset() {
    this.alerted = false;
    this.everAlerted = false;
    this.tier = 0;
    this.status = TIERS[0];
    this.alarm = false;
    this.alarmAt = this.radioAt = this.lastSeen = -1e9;
    this.alarmWhy = null;
    this.quietAt = this.time;
    this.checked.clear();
    this.shooters.clear();
    this.pushers.clear();
    this.bodies.length = 0;
    this.playerDown = false;
    this._queue.length = 0;
    this._litT = -1e9;
    this._rooms = null;
    this.senses._lampPos.clear();
  }
  /** Somebody has eyes on the player (kept for the game's own use; guards go by what they know themselves). */
  report(pos) {
    this.lastKnown.copy(pos);
    this.lastSeen = this.time;
  }
  get lostFor() { return this.time - this.lastSeen; }
  requestFire(b) {
    if (this.holdFire) return false;
    if (this.shooters.has(b)) return true;
    if (this.shooters.size >= this.maxShooters) return false;
    // two guns never open up in the same instant: the second joins a beat after the first
    if (this.shooters.size > 0 && this.time - this.fireJoinT < 0.7) return false;
    this.fireJoinT = this.time;
    this.shooters.add(b);
    return true;
  }
  releaseFire(b) { this.shooters.delete(b); }
  /** May this one go toward the trouble? Two in a fight, three when searching; first come, first served. */
  requestPush(b) {
    const cap = this.tier >= COMBAT ? this.maxPushers : this.maxSearchers;
    if (this.pushers.has(b)) {
      if (this.pushers.size <= cap) return true;
      // a fight has started with too many on the move: the last to join stand down
      let i = 0;
      for (const p of this.pushers) { if (p === b) break; i++; }
      if (i < cap) return true;
      this.pushers.delete(b);
      return false;
    }
    if (this.pushers.size >= cap) return false;
    this.pushers.add(b);
    return true;
  }
  releasePush(b) { this.pushers.delete(b); }
  /** Positions the others hold or are heading for. */
  others(b) {
    const out = [];
    for (const m of this.members) {
      if (m === b) continue;
      out.push(m.slot ? m.slot : m.e.pos);
    }
    return out;
  }
  /** Unit direction (from where b thinks the player is) on the side of the fight that has fewer people. */
  flankDir(b) {
    const p = b.suspect;
    let mx = 0, mz = 0, n = 0;
    for (const m of this.members) {
      if (m === b || m.mode < COMBAT) continue;
      const dx = m.e.pos.x - p.x, dz = m.e.pos.z - p.z, d = Math.hypot(dx, dz) || 1;
      mx += dx / d; mz += dz / d; n++;
    }
    if (!n) { mx = b.e.pos.x - p.x; mz = b.e.pos.z - p.z; }
    const l = Math.hypot(mx, mz) || 1;
    mx /= l; mz /= l;
    let px = -mz, pz = mx;
    const side = (b.e.pos.x - p.x) * px + (b.e.pos.z - p.z) * pz;
    if (side < 0) { px = -px; pz = -pz; }
    return { x: px * 0.85 + mx * 0.3, z: pz * 0.85 + mz * 0.3 };
  }
  /** How many others are already on their way to look at something near `pos`. */
  lookers(pos, me) {
    let n = 0;
    for (const m of this.members) {
      if (m === me || !m.e.alive || m.leader) continue;
      if (m.state !== 'investigate' && !(m.state === 'lookAround' && m.mode === SUSPICIOUS) && !(m.state === 'listen' && m.goLook && m.lookFirst)) continue;
      if (Math.abs(m.suspect.x - pos.x) + Math.abs(m.suspect.z - pos.z) < 7 && Math.abs(m.suspect.y - (pos.y ?? m.suspect.y)) < 2) n++;
    }
    return n;
  }

  // ---- the map -------------------------------------------------------------------------------
  /** Height of the floor under a point (works for feet and for points at head height). */
  floorUnder(x, z, y = 0) {
    const h = this.house;
    if (h && h.floorAt) {
      const v = h.floorAt(x, z, y - 0.5);
      if (typeof v === 'number') return v;
    }
    return 0;
  }
  room(id) {
    const h = this.house;
    if (!h || !h.rooms) return null;
    if (id && typeof id === 'object') return id;
    if (this._roomsFor !== h || !this._rooms || this._rooms.size !== h.rooms.length) {
      this._roomsFor = h;
      this._rooms = new Map(h.rooms.map((r) => [r.id, r]));
    }
    return this._rooms.get(id) || null;
  }
  door(ref) { return this.house && this.house.doors ? this.senses._door(this.house, ref) : null; }

  // ---- light -----------------------------------------------------------------------------------
  /** 0 (dark) .. 1 (daylight, under a lamp) at a floor position. */
  light(pos) { return this.lightAt ? this.lightAt(pos) : this.senses.estimateLight(pos); }
  /** Light where the player stands (also refreshes whether their weapon light is on and which room they are in). */
  playerLit() {
    if (this.time - this._litT > 0.2) {
      this._litT = this.time;
      const pl = this.player, h = this.house;
      this._lit = clamp(this.light(pl.pos), 0, 1);
      let torch = this.playerLight;
      if (torch == null) { const g = globalThis.__game; torch = !!(g && g.torch && g.torch.intensity > 0); }
      this._torch = !!torch;
      this._plRoom = h && h.roomAt ? h.roomAt(pl.pos.x, pl.pos.z, pl.pos.y) : null;
    }
    return this._lit;
  }

  // ---- sound ---------------------------------------------------------------------------------
  /** Fraction of a sound's reach that survives the walls between two points. */
  muffle(a, b) { return muffle(this.tac.props, a, b); }

  _srcY(pos) {
    const y = pos.isVector3 ? pos.y : (pos.y ?? 0) + 1.1; // a door or a spawn record gives its floor
    return Math.max(y, this.floorUnder(pos.x, pos.z, y) + 0.5);
  }

  // the player's feet
  _feet(dt) {
    const pl = this.player;
    if (!pl || this.blind || this.playerDown || !this.members.length) return;
    const air = pl.onGround === false, sp = pl.speed || 0;
    if (this._air && !air && this._airT > 0.25) this._foot(STEP.land, 'land');
    this._airT = air ? this._airT + dt : 0;
    this._air = air;
    if (air || sp < 0.9) { this._stepT = Math.min(this._stepT, 0.35); return; }
    this._stepT -= dt * (sp > 4.5 ? 3.4 : sp > 2.4 ? 2.3 : 1.7);
    if (this._stepT > 0) return;
    this._stepT += 1;
    if ((pl.crouch || 0) > 0.5) this._foot(sp > 1.0 ? STEP.sneak : 0, 'sneak');
    else if (sp > 4.5) this._foot(STEP.run, 'run');
    else if (sp > 2.4) this._foot(STEP.walk, 'walk');
    else this._foot(STEP.slow, 'slow');
  }
  _foot(loud, gait) {
    if (loud <= 0) return;
    const pl = this.player, h = this.house;
    const room = h && h.roomAt ? h.roomAt(pl.pos.x, pl.pos.z, pl.pos.y) : null;
    const f = room && typeof room.floor === 'string' ? STEP.floor[room.floor] ?? 1 : 1;
    this.noise(_step.set(pl.pos.x, pl.pos.y + 1.0, pl.pos.z), loud * f, 'step', null, null, gait);
  }

  /**
   * Something made a noise. loudness: metres it carries in the open. kind:
   *   'shot' the player's unsuppressed gun, 'supp' their suppressed one, 'gunfire' one of ours,
   *   'blast', 'voice' (info: 'contact' | 'mandown' | 'fire' | 'huh'), 'pain', 'impact' (a round
   *   landing), 'clatter' (something thrown), 'glass', 'door', 'body', 'step' (info: gait).
   * source: the brain that made it (never hears itself). known: the place a shout tells of.
   * Returns how many heard it clearly.
   */
  noise(pos, loudness, kind = 'shot', source = null, known = null, info = null) {
    if (this.blind || this.playerDown) return 0;
    if (this._busy) {
      // one sound setting off another: take them in turn
      this._queue.push({ pos: new V3(pos.x, this._srcY(pos), pos.z), loudness, kind, source, known: known ? new V3(known.x, known.y ?? 0, known.z) : null, info });
      return 0;
    }
    if (source && source.silenced && kind === 'pain') { kind = 'body'; loudness = LOUD.body * 0.6; } // no scream
    if (kind === 'door' && source) return 0; // a colleague going about the house is nothing new
    const loud = kind === 'shot' || kind === 'gunfire' || kind === 'blast';
    const x = pos.x, z = pos.z, y = this._srcY(pos);
    if (loud) {
      // a burst is one report
      if (kind === this._lk && this.time - this._lt < 0.3 && Math.abs(x - this._lp.x) + Math.abs(z - this._lp.z) < 4) return 0;
      this._lk = kind; this._lt = this.time; this._lp.set(x, y, z);
    }
    this._busy = true;
    const src = _src.set(x, y, z);
    // one of ours shooting: those near enough to follow it learn what he is shooting at
    if (kind === 'gunfire' && source) known = source.mode === COMBAT ? source.suspect : null;
    if (loud) this.raiseAlarm(src, kind);
    const sen = this.senses;
    sen.begin(src, loudness);
    const H = this._hear;
    let n = 0;
    for (const m of this.members) {
      if (m === source || !m.e.alive || m.stunT > 0) continue;
      const d = m.e.head.distanceTo(src);
      const lm = loudness * m.hearing;
      let a = 0, k = 0;
      if (d <= lm * 1.5) { a = sen.audibility(src, m.e.head, lm, d); k = sen.k; }
      if (a < 0.67 && !loud) continue;
      const h = H[n] || (H[n] = { m: null, d: 0, a: 0, k: 0 });
      h.m = m; h.d = d; h.a = a; h.k = k;
      n++;
    }
    this._sort(n);
    let heard = 0, rank = 0;
    for (let i = 0; i < n; i++) {
      const h = H[i], m = h.m;
      h.m = null;
      // nearest first: they get first call on going to see
      const r = m.canGo ? rank++ : 99;
      if (h.a >= 1 || (loud && h.a >= 0.67)) { m.hear(src, kind, known, clamp(1 / h.a, 0, 1), h.k, source, r, info); heard++; }
      else if (h.a >= 0.67) m.hearFaint(src, kind, known, source, info);
      else m.hearAlarm(src, kind, r);
    }
    this._busy = false;
    if (this._queue.length) this._drain();
    return heard;
  }
  _drain() {
    const q = this._queue.splice(0);
    for (const s of q) this.noise(s.pos, s.loudness, s.kind, s.source, s.known, s.info);
  }
  _sort(n) {
    const H = this._hear;
    for (let i = 1; i < n; i++) {
      const h = H[i];
      let j = i - 1;
      while (j >= 0 && H[j].d > h.d) { H[j + 1] = H[j]; j--; }
      H[j + 1] = h;
    }
  }
  /** A thrown thing landing, a tap on a wall: draws whoever hears it to that spot. */
  distract(pos, loudness = LOUD.clatter) { return this.noise(pos, loudness, 'clatter'); }

  /** The whole site now knows there is an armed intruder. Says nothing about where the player is. */
  raiseAlarm(pos, why = 'gunfire') {
    if (pos) this.alarmPos.set(pos.x, pos.y ?? 0, pos.z);
    if (this.alarm) return;
    this.alarm = true;
    this.alarmAt = this.time;
    this.alarmWhy = why;
    if (this.onAlarm) this.onAlarm(why, this.alarmPos);
  }

  /** A radio call got through: everybody learns where the caller is and roughly what he saw. */
  radioReport(caller, kind) {
    const blur = kind === 'contact' ? 3 : 1.5;
    const where = _r.copy(caller.suspect);
    where.x += rnd(-blur, blur);
    where.z += rnd(-blur, blur);
    this.radioAt = this.time;
    this.raiseAlarm(where, 'radio');
    for (const b of this.bodies) if (caller.seenBodies.has(b)) b.radioed = true;
    const H = this._hear;
    let n = 0;
    for (const m of this.members) {
      if (m === caller || !m.e.alive || m.stunT > 0) continue;
      if (m.radioT > 0 && (kind === 'contact' || m.radioKind === kind)) m.radioT = 0; // it has been said
      const h = H[n] || (H[n] = { m: null, d: 0, a: 0, k: 0 });
      h.m = m;
      h.d = Math.hypot(m.e.pos.x - where.x, m.e.pos.z - where.z) + Math.abs(m.e.pos.y + EYE - where.y) * 3;
      n++;
    }
    this._sort(n);
    let rank = 0;
    for (let i = 0; i < n; i++) {
      const m = H[i].m;
      H[i].m = null;
      m.onRadio(caller.e.pos, where, kind, m.canGo ? rank++ : 99);
    }
  }

  /** A body that the living may come across later. */
  addBody(e, quiet) {
    const b = { e, pos: e.pos, t: this.time, quiet, light: clamp(this.light(e.pos), 0, 1), lightT: this.time, saw: null };
    this.bodies.push(b);
    if (this.bodies.length > 16) this.bodies.shift();
    if (this.blind) return;
    // those who had him in view when he dropped take it in at once, whatever they turn to next
    for (const m of this.members) {
      if (m.e === e || !m.e.alive || m.stunT > 0) continue;
      if (m.seesSpot(e.center, b.light)) { (b.saw || (b.saw = [])).push(m); m.bodyT = Math.min(m.bodyT, rnd(0.12, 0.3)); }
    }
  }
}

export class Brain {
  constructor(enemy, squad, tac, kind, opts = {}) {
    this.e = enemy;
    this.squad = squad;
    this.tac = tac;
    this.kind = kind;
    this.role = ROLES[kind];
    // the man
    this.temper = pickTemper(); // 'cautious' | 'steady' | 'bold' | 'jumpy'
    const T = TEMPERS[this.temper];
    this.aggression = clamp(pickR(T.aggr) + (kind === 'shotgun' ? 0.15 : 0), 0, 1);
    this.nerve = pickR(T.nerve);
    this.skill = rnd(0.8, 1.25);
    this.eyes = rnd(0.85, 1.2); // eyesight
    this.hearing = rnd(0.85, 1.2) * (this.temper === 'jumpy' ? 1.12 : 1);
    this.vigil = 1; // how much attention the job gets (idle people less)
    this.idle = false;
    // awareness
    this.mode = UNAWARE;
    this.aware = 0; // 0..1 how close to making the player out
    this.sees = false; // has made the player out and is looking at them
    this.visible = 0; // how much of the player is in view right now (0..1), made out or not
    this.wary = false; // has been through an alert: never relaxed again
    this.cues = 0; // odd things noticed lately
    this.cueT = -1e9;
    this.cueAt = -1e9;
    this.modeT = 0;
    this.alertedAt = -1;
    // what he believes
    this.suspect = new V3(enemy.pos.x, enemy.pos.y + EYE, enemy.pos.z); // where the trouble is thought to be (eye height)
    this.conf = 0; // how sure, 0..1, when it was learnt
    this.guess = false; // just the next place to look
    this.infoT = -1e9; // when `suspect` last changed
    this.newsT = -1e9; // last real news (not a guess)
    this.seenAt = -1e9; // own eyes
    this.toldAt = -1e9; // somebody who had eyes on said where
    this.engagedAt = -1e9; // last hard evidence of a fight
    this.lastSeen = new V3(); // where he himself last saw the player
    this.combatHold = rnd(10, 14);
    this.settleT = rnd(50, 75) + (this.temper === 'bold' ? 12 : 0);
    // doing
    this.state = 'post';
    this.t = 0;
    this.slot = null;
    this.path = null;
    this.pathI = 0;
    this.ammo = this.role.ammo;
    this.suppression = 0;
    this.sight = 0; // seconds of uninterrupted sight of the target
    this.sightLost = 0;
    this.react = 0.4; // seconds of sight needed before the first shot
    this.percT = Math.random() * 0.15;
    this.percDt = 0;
    this.bodyT = rnd(0.2, 0.8);
    this.bodyCand = null;
    this.bodyCandT = 0;
    this.wait = 0;
    this.linger = 3;
    this.burstLeft = 0;
    this.shotT = 0;
    this.burstsLeft = 0;
    this.suppressLeft = 0;
    this.aimDelay = 0;
    this.peekLen = 0;
    this.repath = 0;
    this.checkT = rnd(0.3, 0.9);
    this.stuckT = 0;
    this.doorT = 0;
    this.doorWait = 0;
    this.lastPos = new V3();
    this.strafe = Math.random() < 0.5 ? 1 : -1;
    this.strafeT = 0;
    this.cycles = 0;
    this.hops = 0;
    this.threat = new V3();
    this.target = new V3();
    this.hurtT = 0;
    this.stunT = 0;
    this.dazeT = 0;
    this.stunFrom = null;
    this.unarmed = false;
    this.silenced = false; // taken down quietly: no scream
    // where they stand when nothing is going on
    this.post = { x: enemy.pos.x, z: enemy.pos.z, y: undefined, yaw: opts.yaw ?? enemy.yaw };
    this.home = null;
    this.patrol = opts.patrol && opts.patrol.length > 1 ? opts.patrol : null;
    this.patrolI = 0;
    this.lookYaw = this.post.yaw;
    this.lookT = rnd(1, 4);
    this.strollT = rnd(8, 40);
    this.room = null; // room of the post
    this.here = null; // room they are in (refreshed a few times a second)
    this.duty = 'hold'; // hold | push, once searching or fighting
    this._watch = new V3();
    this.watch = null; // the doorway or stair head a holder keeps covered
    this.watchT = -1e9;
    this.holdT = 0;
    this.searches = 0;
    this.goal = new V3();
    this.goLook = false;
    this.lookFirst = false;
    this.seenBodies = new Set();
    // company
    this.buddy = null; // the one following me
    this.leader = null; // the one I follow
    this.fetch = null; // the one I am going to get
    this.side = Math.random() < 0.5 ? 1 : -1;
    this.rear = false;
    // talking
    this.shoutT = 0;
    this.shoutLine = null;
    this.shoutPos = new V3();
    this.shoutAt = -1e9;
    this.shoutGap = rnd(2.5, 4.5);
    this.radioT = 0; // seconds left of a radio call being made
    this.radioKind = null;
    this.lastLine = null;
    squad.add(this);
    if (this.patrol) { this.enter('patrol'); this.wait = rnd(0, 3); }
  }

  enter(state) {
    if (this.state === 'peek' && state !== 'peek') this.squad.releaseFire(this);
    this.state = state;
    this.t = 0;
  }

  /** Begin already settled behind a piece of cover and expecting trouble (open-ground test fights). */
  startInCover(slot) {
    const sq = this.squad, pl = sq.player;
    this.release();
    this.setMode(COMBAT, 'start');
    this.setSuspect(pl.pos, 0, 0.8);
    this.engagedAt = sq.time;
    this.duty = 'push';
    this.slot = slot;
    slot.owner = this.e;
    this.cycles = 1;
    this.enter('hide');
    this.wait = rnd(0.6, 3.2);
  }

  release() {
    if (this.slot && this.slot.owner === this.e) this.slot.owner = null;
    this.slot = null;
  }

  dispose() {
    this.release();
    this.dropBuddy();
    this.radioT = 0;
    this.shoutT = 0;
    this.squad.remove(this);
  }

  get inCombat() { return this.mode === COMBAT; }
  /** They personally had eyes on the player a moment ago. */
  get fresh() { return this.squad.time - this.seenAt < 6; }
  /** Seconds since anybody with eyes on the player told this one where (or he saw for himself). */
  get lostFor() { return this.squad.time - Math.max(this.seenAt, this.toldAt); }
  /** What the belief is worth by now. */
  get confNow() { return this.conf * Math.exp(-(this.squad.time - this.infoT) / 20); }
  /** Free to be sent toward trouble? */
  get canGo() { return !this.unarmed && this.mode < COMBAT && !this.leader && !this.fetch; }
  /** For the HUD and debugging: what he thinks he knows. */
  get belief() { return { pos: this.suspect, conf: this.confNow, age: this.squad.time - this.infoT, guess: this.guess }; }

  say(line) {
    this.lastLine = line;
    if (this.e.say) this.e.say(line);
    if (this.squad.onSay) this.squad.onSay(this, line);
  }

  setMode(m, why) {
    if (m === this.mode) return;
    const sq = this.squad, prev = this.mode;
    this.mode = m;
    this.modeT = sq.time;
    if (m >= SEARCHING) {
      this.wary = true;
      if (prev < SEARCHING) {
        this.alertedAt = sq.time;
        sq.everAlerted = true;
        if (sq.onAlert) sq.onAlert(this, why);
      }
    }
  }

  // ---- stealth tools -----------------------------------------------------------------------------
  /** Can the player, standing at playerPos, take this one from behind? */
  canTakedown(playerPos) {
    const e = this.e;
    if (!e.alive || e.state !== 'alive') return false;
    const dx = playerPos.x - e.pos.x, dz = playerPos.z - e.pos.z, d = Math.hypot(dx, dz);
    if (d > 1.4 || Math.abs((playerPos.y ?? e.pos.y) - e.pos.y) > 0.9) return false;
    if (this.stunT > 0) return true; // blinded: from any side
    if (this.sees || this.aware >= 0.9 || (this.mode === COMBAT && this.fresh)) return false;
    return (dx * Math.sin(e.yaw) + dz * Math.cos(e.yaw)) / (d || 1) < -0.2; // behind the shoulders
  }
  /** Quiet kill: no scream, no call. Returns true when it was done. */
  takedown() {
    const e = this.e;
    if (e.state !== 'alive') return false;
    this.silenced = true;
    this.radioT = 0;
    this.shoutT = 0;
    e.die('takedown');
    return true;
  }
  /** Flashbang or blast close by: blind, deaf and reeling for `seconds`; fromPos is where it went off. */
  stun(seconds, fromPos = null) {
    const e = this.e, sq = this.squad;
    if (!e.alive || !(seconds > 0)) return;
    const first = this.stunT <= 0;
    this.stunT = Math.max(this.stunT, seconds);
    if (fromPos) (this.stunFrom || (this.stunFrom = new V3())).set(fromPos.x, fromPos.y ?? e.pos.y, fromPos.z);
    this.sees = false;
    this.sight = 0;
    this.suppressLeft = 0;
    this.radioT = 0; // whatever he was saying into the radio is lost
    this.shoutT = 0;
    sq.releaseFire(this);
    sq.releasePush(this);
    this.duty = 'hold';
    this.dropBuddy();
    this.fetch = null;
    e.stun = Math.max(e.stun || 0, seconds);
    const A = e.anim;
    if (A && A.react) A.react('stunned', seconds);
    if (first) { this.enter('stunned'); this.lookT = 0; }
  }

  // ---- things that happen to them --------------------------------------------------------------
  // a shot from somewhere: they get the direction, not the place
  fromShot(origin) {
    const p = this.e.pos;
    const dx = origin.x - p.x, dz = origin.z - p.z, d = Math.hypot(dx, dz) || 1;
    const r = d < 5 ? d : Math.min(d, rnd(5, 8));
    _a.set(p.x + (dx / d) * r, d < 5 ? origin.y ?? p.y : p.y, p.z + (dz / d) * r);
    this.setSuspect(_a, d < 5 ? 1.2 : 2.2, 0.45);
  }
  onHit(zone, strength) {
    const sq = this.squad, pl = sq.player;
    this.suppression = Math.min(2, this.suppression + 0.7);
    this.hurtT = rnd(0.35, 0.85) * strength;
    this.sight *= 0.2;
    if (this.radioT > 0) this.radioT = Math.max(this.radioT, 1.3) + this.hurtT; // cut off: he has to start again
    if (this.stunT > 0) return;
    this.engagedAt = sq.time;
    if (!this.sees && !this.fresh) this.fromShot(pl.eye);
    if (this.mode < COMBAT) {
      this.fight('hit');
      this.callIn('contact');
    }
    // the cry carries
    sq.noise(this.e.head, LOUD.pain, 'pain', this, this.suspect);
    if (this.state === 'peek') { this.enter('hide'); this.wait = rnd(1.2, 2.6) / this.nerve; }
    else if (this.state === 'rush' && this.e.hp < 45 && Math.random() > this.aggression) this.enter('toCover');
  }
  onNearMiss(amount, from = null) {
    this.suppression = Math.min(2, this.suppression + amount);
    if (this.stunT > 0) return;
    const sq = this.squad;
    if (this.mode < COMBAT) {
      this.engagedAt = sq.time;
      if (!this.sees) this.fromShot(from || sq.player.eye);
      this.fight('nearmiss');
      this.shout('fire', this.suspect, rnd(0.5, 0.9));
      this.callIn('contact');
      return;
    }
    this.engagedAt = sq.time;
    if (this.state === 'peek' && this.suppression > this.nerve * 1.1 && this.t > 0.35) { this.enter('hide'); this.wait = rnd(0.8, 1.8) / this.nerve; }
  }
  onDisarmed() {
    this.unarmed = true;
    this.squad.releasePush(this);
    if (this.mode < COMBAT && this.stunT <= 0) { this.engagedAt = this.squad.time; this.fromShot(this.squad.player.eye); this.fight('hit'); }
    if (this.stunT <= 0) this.enter(this.slot ? 'hide' : 'toCover');
  }

  /**
   * A sound reached them clearly. closeness 0 (right here) .. 1 (edge of hearing); k: how much of
   * it came through (1 = nothing in the way); src: the brain that made it; rank: 0 for the nearest
   * who could go and look, 1 the next ...; info: what was shouted / the gait.
   */
  hear(pos, kind, known, closeness, k, src, rank, info) {
    const sq = this.squad;
    if (sq.blind || this.stunT > 0) return;
    const mode = this.mode;
    switch (kind) {
      case 'shot': case 'blast': case 'gunfire': {
        // gunfire is gunfire to anybody. Where from: roughly
        let where = pos, blur = 1.5 + 5 * closeness + (k < 0.5 ? 3 : 0), conf = 0.55;
        const follows = kind === 'gunfire' && known && closeness < 0.35 && k > 0.3; // near enough to follow the shouting
        if (follows) { where = known; blur = 2.5; conf = 0.6; }
        if (mode >= SEARCHING) {
          if (kind !== 'gunfire' || follows) { if (!this.fresh) this.news(where, blur, conf); }
          else if (sq.time - this.infoT > 6) this.news(where, blur + 2, 0.3);
        } else this.search(where, kind, { blur, conf, rank, delay: rnd(0.25, 0.7) + closeness * 1.2 });
        break;
      }
      case 'voice': {
        if (info === 'huh') { if (mode === UNAWARE && !this.wary) this.wonder(pos, 'voice', true, false); break; }
        const where = known || pos;
        const contact = info === 'contact';
        const conf = contact ? 0.7 : info === 'fire' ? 0.45 : 0.3;
        const blur = contact ? 1 + 2 * closeness : 1.5;
        if (mode === COMBAT) { if (contact) this.told(where, blur); break; }
        if (mode === SEARCHING) {
          if (this.news(where, blur, conf)) { if (contact) this.toldAt = sq.time; this.maybeGo(rank); }
          break;
        }
        this.search(where, 'voice', { blur, conf, rank, delay: rnd(0.35, 0.8) });
        if (contact) this.toldAt = sq.time;
        break;
      }
      case 'pain': {
        // one of ours crying out
        if (mode === COMBAT) { if (!this.sees && !this.fresh && sq.time - this.infoT > 4) this.news(pos, 2, 0.4); break; }
        if (mode === SEARCHING) { if (this.news(pos, 1.5, 0.5)) this.maybeGo(rank); break; }
        this.search(pos, 'pain', { blur: 1 + 2 * closeness, conf: 0.5, rank, delay: rnd(0.3, 0.7) });
        break;
      }
      case 'supp': {
        if (mode === COMBAT) { if (!this.sees && !this.fresh) this.news(pos, 1 + 2 * closeness, 0.6); break; }
        const plain = k >= 0.8 && closeness < 0.6;
        if (mode === SEARCHING) { this.news(pos, 1 + 2.5 * closeness, plain ? 0.6 : 0.4); break; }
        if (plain) {
          // in the same room that is a shot, suppressor or not
          this.search(pos, 'supp', { blur: 1.5 + 2 * closeness, conf: 0.55, rank, delay: rnd(0.3, 0.6) });
          this.shout('fire', this.suspect, rnd(0.9, 1.5));
        } else this.wonder(pos, 'supp'); // a clack through the wall
        break;
      }
      case 'glass': {
        if (mode >= SEARCHING) { if (!this.sees && !this.fresh) this.news(pos, 1.5, 0.45); break; }
        if (mode === SUSPICIOUS) this.search(pos, 'glass', { blur: 1.5, conf: 0.45, rank });
        else this.wonder(pos, 'glass', false, true);
        break;
      }
      case 'impact': case 'clatter': {
        if (mode === COMBAT) break;
        if (mode === SEARCHING) { if (sq.time - this.infoT > 2 || this.confNow < 0.45) this.news(pos, 1, 0.4); break; }
        this.wonder(pos, kind, false, true); // goes to see what that was
        break;
      }
      case 'step': {
        if (mode === COMBAT) { if (!this.sees && !this.fresh) this.news(pos, 1 + 2 * closeness, 0.55); break; }
        if (mode === SEARCHING) { this.news(pos, 1 + 2 * closeness, 0.55); break; }
        // people walk about a house all day; somebody running, or the same steps again, is another matter
        this.wonder(pos, 'step', false, info === 'run' || info === 'land' || mode === SUSPICIOUS ? undefined : false);
        break;
      }
      case 'door': {
        if (mode === COMBAT) { if (!this.sees && !this.fresh && sq.time - this.infoT > 3) this.news(pos, 1, 0.45); break; }
        if (mode === SEARCHING) { this.news(pos, 0.8, 0.5); break; }
        this.wonder(pos, 'door', false, mode === SUSPICIOUS || Math.random() < 0.3);
        break;
      }
      case 'body': {
        if (mode === COMBAT) break;
        if (mode === SEARCHING) { this.news(pos, 1.5, 0.4); break; }
        this.wonder(pos, 'body', false, mode === SUSPICIOUS || Math.random() < 0.6);
        break;
      }
      default:
        if (mode >= SEARCHING) this.news(pos, 1.5, 0.4);
        else this.wonder(pos, kind);
    }
  }
  /** Something far off or muffled: a direction and not much more. */
  hearFaint(pos, kind, known, src, info) {
    if (this.squad.blind || this.stunT > 0) return;
    if (kind === 'step' || kind === 'door' || kind === 'body') return;
    if (kind === 'voice' && info === 'huh') return;
    if (this.mode >= SEARCHING) {
      if (!this.sees && !this.fresh && this.squad.time - this.infoT > 5 && (kind === 'voice' || kind === 'pain' || kind === 'supp' || kind === 'glass')) this.news(pos, 4, 0.2);
      return;
    }
    this.wonder(pos, kind, true, kind === 'voice' || kind === 'pain' || kind === 'glass' ? Math.random() < 0.6 : false);
  }
  /** Gunfire or a blast somewhere on the site, too far or too walled off to place. */
  hearAlarm(pos, kind, rank) {
    if (this.squad.blind || this.stunT > 0) return;
    if (this.mode >= SEARCHING) {
      if (!this.sees && !this.fresh && this.squad.time - this.infoT > 8) this.news(pos, 7, 0.2);
      return;
    }
    this.search(pos, kind, { blur: 7, conf: 0.25, rank, delay: rnd(0.8, 2.5) });
  }
  /** The radio: somebody reports from callerPos that there is trouble around `where`. */
  onRadio(callerPos, where, kind, rank) {
    if (this.squad.blind || this.stunT > 0 || this.sees) return;
    const sq = this.squad, contact = kind === 'contact';
    if (this.mode === COMBAT) { if (contact && this.lostFor > 4) this.told(where, 0); return; }
    if (this.mode === SEARCHING) {
      if (this.news(where, 0, contact ? 0.55 : 0.3)) { if (contact) this.toldAt = sq.time; this.maybeGo(rank); }
      return;
    }
    this.search(where, 'radio', { conf: contact ? 0.55 : 0.3, rank, delay: rnd(0.6, 2.2) });
    if (contact) this.toldAt = sq.time;
  }

  blur(v, r) { v.x += rnd(-r, r); v.z += rnd(-r, r); return v; }

  /** Where the trouble is thought to be. blur: metres of not knowing exactly; conf: how sure. */
  setSuspect(pos, blur = 0, conf = 0.5) {
    const sq = this.squad;
    let x = pos.x, z = pos.z;
    const y0 = pos.y ?? this.e.pos.y;
    let fy = sq.floorUnder(x, z, y0);
    if (blur) {
      const bx = x + rnd(-blur, blur), bz = z + rnd(-blur, blur);
      // (a guess that falls off the edge of an upper floor would send them to the wrong storey)
      if (Math.abs(sq.floorUnder(bx, bz, y0) - fy) < 1) { x = bx; z = bz; fy = sq.floorUnder(x, z, y0); }
    }
    this.suspect.set(x, fy + EYE, z);
    this.conf = conf;
    this.guess = false;
    this.infoT = sq.time;
    if (conf >= 0.3) { this.newsT = sq.time; sq.quietAt = sq.time; }
  }

  /** Something more about where the intruder might be, for someone already looking. True when it was taken in. */
  news(pos, blur, conf) {
    if (this.sees) return false;
    const sq = this.squad;
    if (conf < this.confNow && sq.time - this.infoT < 4) return false; // what they have is better
    this.setSuspect(pos, blur, conf);
    this.cueAt = sq.time;
    if (this.duty === 'hold' && sq.time - this.watchT > 1.5 && (this.state === 'hide' || this.state === 'overwatch' || this.state === 'peek')) this.pickWatch();
    return true;
  }
  /** In a fight, out of sight of the player: a mate who can see him calls out where. */
  told(where, blur) {
    const sq = this.squad;
    if (this.sees || sq.time - Math.max(this.seenAt, this.toldAt) < 1.5) return;
    this.setSuspect(where, blur, 0.7);
    this.toldAt = sq.time;
  }
  // a holder who is among the nearest to fresh news goes after it, if there is room
  maybeGo(rank) {
    if (this.duty !== 'hold' || rank >= 2 || this.unarmed || this.leader || this.fetch || this.hurtT > 0) return;
    if (this.state !== 'hide' && this.state !== 'peek' && this.state !== 'overwatch' && this.state !== 'toCover') return;
    if (this.temper === 'cautious' && rank > 0) return;
    if (!this.squad.requestPush(this)) return;
    this.duty = 'push';
    this.searches = 0;
    this.release();
    this.enter('push');
    this.path = null;
  }

  /** Not sure what that was (tier 1). look: go and see? (undefined: up to him). */
  wonder(pos, why, faint = false, look = undefined) {
    if (this.mode >= SEARCHING || this.stunT > 0 || this.squad.blind) return;
    const sq = this.squad;
    // things keep happening: somebody is here
    if (sq.time - this.cueT > 40) this.cues = 0;
    if (!faint && sq.time - this.cueT > (why === 'step' ? 2.5 : 1)) { this.cues++; this.cueT = sq.time; }
    this.cueAt = sq.time;
    if (this.wary || this.cues >= (this.temper === 'jumpy' ? 3 : 4)) {
      this.search(pos, why, { blur: faint ? 2.5 : 1, conf: faint ? 0.25 : 0.4, rank: sq.lookers(pos, this) ? 5 : 0 });
      return;
    }
    this.setSuspect(pos, faint ? 2.5 : 0.6, faint ? 0.2 : 0.35);
    if (look === undefined) look = !faint && Math.random() < TEMPERS[this.temper].look;
    if (this.mode === SUSPICIOUS) {
      // again: that settles it, go and look
      if (look || !faint) this.goLook = true;
      if (this.state === 'listen') { if (!faint) this.wait = Math.min(this.wait, this.t + 0.4); }
      else if (this.state === 'return' || (this.state === 'lookAround' && this.t > 1)) { this.enter('listen'); this.wait = rnd(0.4, 0.8); this.linger = rnd(2, 4); }
      return;
    }
    this.setMode(SUSPICIOUS, why);
    this.goLook = !!look;
    // the nearest goes; the others turn and watch
    this.lookFirst = this.goLook && sq.lookers(pos, this) === 0;
    this.enter('listen');
    this.wait = (faint ? rnd(1.2, 2.2) : rnd(0.8, 1.6)) * (this.temper === 'cautious' ? 1.35 : 1);
    this.linger = rnd(2.5, 5);
    this.say('huh');
    if (this.temper === 'jumpy' && !faint && Math.random() < 0.5) this.shout('huh', null, rnd(0.6, 1.2)); // "who's there?"
  }

  /**
   * Convinced somebody is here, without knowing where (tier 2). rank: 0 = nearest who could go;
   * the nearest two or three go toward it, the rest cover their own patch.
   */
  search(pos, why, { blur = 0, conf = 0.5, rank = 99, delay = undefined } = {}) {
    if (this.squad.blind || this.stunT > 0) return;
    if (this.mode >= SEARCHING) { this.news(pos, blur, conf); return; }
    const sq = this.squad;
    this.setSuspect(pos, blur, conf);
    this.cueAt = sq.time;
    this.setMode(SEARCHING, why);
    this.assign(rank);
    this.searches = 0;
    this.holdT = 0;
    this.hops = 0;
    if (this.leader) { // already going somewhere with a mate: stay with him
      return;
    }
    this.enter('startle');
    this.wait = (delay ?? rnd(0.4, 0.9)) / this.skill * (this.temper === 'jumpy' ? 1.25 : 1);
    this.say(why === 'body' ? 'mandown' : 'alert');
  }
  // who goes and who stays
  assign(rank) {
    const sq = this.squad;
    const eager = this.aggression + (this.kind === 'shotgun' ? 0.15 : 0) + (this.patrol ? 0.15 : 0);
    const want = !this.unarmed && !this.leader && (rank < 1 || (rank < 2 && this.temper !== 'cautious') || (rank < 3 && eager > 0.6));
    this.duty = want && sq.requestPush(this) ? 'push' : 'hold';
    if (this.duty === 'hold') sq.releasePush(this);
  }

  /** In a fight (tier 3): saw him, was shot at, or watched a mate drop. */
  fight(why) {
    const sq = this.squad, was = this.mode;
    if (was === COMBAT || this.stunT > 0) return;
    this.setMode(COMBAT, why);
    this.engagedAt = sq.time;
    this.fetch = null;
    // a mate at his shoulder hears it from him
    const b = this.buddy;
    this.dropBuddy();
    if (b && b.e.alive && b.mode < COMBAT) {
      if (b.mode === SEARCHING) { b.news(this.suspect, 1, 0.6); b.duty = sq.pushers.has(b) ? 'push' : 'hold'; b.enter(b.duty === 'push' ? 'push' : 'toCover'); b.path = null; }
      else b.search(this.suspect, 'mate', { blur: 1, conf: 0.6, rank: 1, delay: rnd(0.3, 0.6) });
    }
    const eager = this.aggression + (this.kind === 'shotgun' ? 0.15 : 0) + (this.patrol ? 0.15 : 0) + (why === 'hit' ? -0.3 : 0);
    if (was < SEARCHING || this.duty !== 'push') this.duty = !this.unarmed && eager > 0.62 && sq.requestPush(this) ? 'push' : 'hold';
    if (this.duty === 'hold') sq.releasePush(this);
    this.hops = 0;
    // behind cover and waiting for exactly this: no start
    const settled = was === SEARCHING && this.slot && (this.state === 'hide' || this.state === 'peek' || this.state === 'reload');
    if (!settled) {
      this.enter('startle');
      this.wait = (was >= SEARCHING ? rnd(0.15, 0.35) : rnd(0.35, 0.8)) / this.skill;
    }
    this.react = (was >= SEARCHING ? rnd(0.3, 0.55) : rnd(0.55, 0.95)) / this.skill;
  }

  /** Eyes on the player. */
  spot() {
    const sq = this.squad, pl = sq.player;
    const first = this.mode < COMBAT;
    sq.report(pl.pos);
    this.seenAt = this.engagedAt = this.infoT = this.newsT = sq.quietAt = sq.time;
    this.lastSeen.copy(pl.eye);
    this.suspect.set(pl.pos.x, pl.pos.y + EYE, pl.pos.z);
    this.conf = 1;
    this.guess = false;
    this.suppressLeft = 0;
    if (first) {
      this.fight('sight');
      // shout: those within earshot learn where. Then the radio, which takes longer
      this.shout('contact', pl.pos, rnd(0.25, 0.55));
      this.callIn('contact');
    } else if (sq.time - this.shoutAt > this.shoutGap && this.shoutT <= 0) {
      this.shoutGap = rnd(2.5, 4.5);
      this.shout('contact', pl.pos, 0.05);
      if (sq.time - sq.radioAt > 12 && !sq.shooters.has(this)) this.callIn('contact');
    }
  }

  /** Back to the rounds, but never as before: weapon in hand, quick to take alarm. */
  settle() {
    const sq = this.squad;
    sq.releasePush(this);
    sq.releaseFire(this);
    this.release();
    this.dropBuddy();
    this.fetch = null;
    this.duty = 'hold';
    this.searches = 0;
    this.cues = 0;
    this.wary = true;
    this.watch = null;
    this.setMode(SUSPICIOUS, 'settle');
    this.aware = Math.min(this.aware, 0.3);
    if (!this.patrol) this.patrol = this.waryRoute();
    this.enter('return');
    this.path = null;
    this.say('clear');
  }
  // a short beat round his own room for somebody who used to stand still
  waryRoute() {
    const sq = this.squad, house = sq.house, post = this.post;
    if (!house || !house.roomAt) return null;
    const room = house.roomAt(post.x, post.z, post.y);
    if (!room || !room.doors) return null;
    const pts = [{ x: post.x, z: post.z, y: post.y }];
    const cx = room.cx ?? (room.x0 + room.x1) / 2, cz = room.cz ?? (room.z0 + room.z1) / 2;
    for (const ref of room.doors) {
      const d = sq.door(ref);
      if (!d) continue;
      // a step inside from each doorway
      const dx = cx - d.x, dz = cz - d.z, l = Math.hypot(dx, dz) || 1;
      const x = d.x + (dx / l) * 1.4, z = d.z + (dz / l) * 1.4;
      const far = Math.hypot(x - post.x, z - post.z);
      if (far < 1.5 || far > 14 || this.tac.blockedAt(x, z, post.y)) continue;
      pts.push({ x, z, y: post.y });
      if (pts.length >= 4) break;
    }
    return pts.length > 1 ? pts : null;
  }

  // ---- talking ---------------------------------------------------------------------------------
  /** Call out (after a moment): everybody in earshot learns of `where`. */
  shout(line, where, delay = 0) {
    if (this.shoutT > 0 && this.shoutLine === 'contact' && line !== 'contact') return;
    this.shoutLine = line;
    if (where) this.shoutPos.set(where.x, where.y ?? this.e.pos.y, where.z);
    else this.shoutPos.copy(this.e.pos);
    this.shoutT = Math.max(delay, 0.01);
  }
  /** Get on the radio. Takes a couple of seconds; nothing is sent if he is dropped or stunned first. */
  callIn(kind) {
    const sq = this.squad;
    if (this.radioT > 0) { if (kind === 'contact') this.radioKind = kind; return; }
    if (sq.alarm && sq.time - sq.radioAt < 10) return; // they know, and were told a moment ago
    this.radioT = (sq.alarm ? rnd(1.4, 2.0) : rnd(2.0, 2.8)) + (kind === 'mandown' ? 0.6 : 0);
    this.radioKind = kind;
    this.say('radio');
  }
  talk(dt) {
    const sq = this.squad, e = this.e;
    if (this.shoutT > 0 && (this.shoutT -= dt) <= 0) {
      this.shoutT = 0;
      this.shoutAt = sq.time;
      const quiet = this.shoutLine === 'huh';
      sq.noise(e.head, quiet ? LOUD.call : LOUD.voice, 'voice', this, quiet ? null : this.shoutPos, this.shoutLine);
      this.say(this.shoutLine);
      const A = e.anim;
      if (A && A.expression) A.expression.shout = 1;
    }
    if (this.radioT > 0 && this.hurtT <= 0) {
      this.radioT -= dt;
      if (this.radioT <= 0) { this.radioT = 0; sq.radioReport(this, this.radioKind); }
    }
  }

  // ---- company ---------------------------------------------------------------------------------
  dropBuddy() {
    if (this.buddy) { this.buddy.leader = null; this.buddy = null; }
    if (this.leader) { this.leader.buddy = null; this.leader = null; }
  }
  // "with me": a mate close by comes along to look
  callBuddy() {
    if (this.buddy || this.leader) return;
    if (Math.random() > TEMPERS[this.temper].mate) return;
    const sq = this.squad, e = this.e;
    let best = null, bd = 7.5;
    for (const m of sq.members) {
      if (m === this || !m.e.alive || m.buddy || m.leader || m.fetch || m.unarmed || m.stunT > 0 || m.hurtT > 0) continue;
      if (m.mode === COMBAT || (m.mode === SEARCHING && m.duty === 'push')) continue;
      if (m.state === 'investigate' || m.state === 'startle') continue;
      const d = m.e.pos.distanceTo(e.pos);
      if (d < bd && this.tac.los(e.head, m.e.head)) { best = m; bd = d; }
    }
    if (!best) return;
    if (this.mode >= SEARCHING && !sq.requestPush(best)) return; // a pair on the move counts as two
    this.buddy = best;
    best.joinUp(this);
    this.say('withme');
  }
  joinUp(leader) {
    this.leader = leader;
    if (this.mode < leader.mode && leader.mode <= SEARCHING) {
      if (leader.mode === SEARCHING) { this.setSuspect(leader.suspect, 0, leader.conf); this.duty = 'push'; }
      this.setMode(leader.mode, 'mate');
    }
    this.release();
    this.enter('escort');
    this.wait = rnd(0.5, 1.1);
    this.repath = 0;
    this.rear = false;
    this.lookT = rnd(1, 2);
    this.path = null;
  }

  // ---- helpers -------------------------------------------------------------------------------
  goTo(x, z, avoid = null, y = undefined) {
    const p = this.e.pos;
    const path = (this.path = this.tac.findPath(p.x, p.z, x, z, avoid, p.y, y ?? p.y));
    // a place inside a wall or a sofa (a guess, a blurred report): the nearest floor to it will do
    if (path && path.length > 1 && this.tac.blockedAt(x, z, y ?? p.y)) path.pop();
    this.pathI = 0;
    this.stuckT = 0;
    this.lastPos.copy(p);
    return !!path;
  }

  // doors on the way are opened; true while one is still swinging out of the way
  doors(dt, I) {
    const house = this.squad.house;
    if (!house || !this.path || !house.doors) return false;
    this.doorT -= dt;
    if (this.doorT > 0) return this.doorWait > 0 && (this.doorWait -= dt) > 0;
    this.doorT = 0.15;
    const p = this.e.pos;
    const w = this.path[Math.min(this.pathI, this.path.length - 1)];
    for (const d of house.doors) {
      if (d.kind === 'open' || d.broken) continue;
      if (d.y !== undefined && Math.abs(d.y - p.y) > 1.4) continue; // another storey
      const dx = d.x - p.x, dz = d.z - p.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 1.9) continue;
      const open = d.isOpen ? d.isOpen() : d.openAmount > 0.5;
      if (open && (d.openAmount ?? 1) > 0.55) continue;
      // is it between me and where I am going?
      const wx = w.x - p.x, wz = w.z - p.z, wl = Math.hypot(wx, wz) || 1;
      const along = (dx * wx + dz * wz) / wl;
      const off = Math.abs(dx * wz - dz * wx) / wl;
      if (along < -0.2 || along > wl + 0.6 || off > 0.75) continue;
      if (!open && d.setOpen) {
        d.setOpen(true, p);
        this.squad.noise(d, LOUD.door, 'door', this);
      }
      // open, look, then go in: longer when there may be somebody behind it
      this.doorWait = this.mode >= SEARCHING ? 0.85 : this.mode === SUSPICIOUS ? 0.65 : 0.5;
      return true;
    }
    return false;
  }

  // steer along the path; true when the end has been reached
  follow(speed, I, dt) {
    const p = this.e.pos;
    if (!this.path || this.pathI >= this.path.length) return true;
    if (this.doors(dt, I)) { this.stuckT = 0; return false; }
    let w = this.path[this.pathI];
    let dx = w.x - p.x, dz = w.z - p.z, d = Math.hypot(dx, dz);
    const last = this.pathI === this.path.length - 1;
    if (d < (last ? 0.16 : 0.4) && (w.y === undefined || Math.abs(w.y - p.y) < 0.9)) {
      this.pathI++;
      if (this.pathI >= this.path.length) return true;
      w = this.path[this.pathI];
      dx = w.x - p.x; dz = w.z - p.z; d = Math.hypot(dx, dz);
    }
    const sp = last ? Math.min(speed, 0.6 + d * 3.2) : speed;
    I.vx = (dx / (d || 1)) * sp;
    I.vz = (dz / (d || 1)) * sp;
    // stuck detection
    this.stuckT += dt;
    if (this.stuckT > 1.2) {
      const moved = this.lastPos.distanceTo(p);
      this.lastPos.copy(p);
      this.stuckT = 0;
      if (moved < 0.2) {
        if (last) return true; // this is as near as it gets
        const end = this.path[this.path.length - 1];
        this.goTo(end.x, end.z, null, end.y);
      }
    }
    return false;
  }

  // look where the path leads (a little ahead, so corners are faced before they are turned)
  lookAlong(I, h = EYE) {
    const p = this.e.pos;
    if (!this.path || this.pathI >= this.path.length) return;
    let w = this.path[this.pathI];
    if (Math.hypot(w.x - p.x, w.z - p.z) < 1.1 && this.pathI + 1 < this.path.length) w = this.path[this.pathI + 1];
    I.aim.set(w.x, (w.y ?? p.y) + h, w.z);
    I.hasAim = true;
  }
  lookYawAt(I, h = EYE, far = 4) {
    const p = this.e.pos;
    I.aim.set(p.x + Math.sin(this.lookYaw) * far, p.y + h, p.z + Math.cos(this.lookYaw) * far);
  }

  roomOf(x, z, y = 0) {
    const h = this.squad.house;
    return h && h.roomAt ? h.roomAt(x, z, y) : null;
  }

  // the way trouble at `suspect` would come at them: the doorway of the room they are in on the way
  // there, or the head (or foot) of the stair when it is on another storey
  pickWatch() {
    const sq = this.squad, house = sq.house, e = this.e, p = e.pos;
    this.watch = null;
    this.watchT = sq.time;
    if (!house || !house.doors) return;
    const sy = this.suspect.y - EYE;
    const here = this.roomOf(p.x, p.z, p.y);
    const there = this.roomOf(this.suspect.x, this.suspect.z, sy);
    if (!here || here === there) return;
    const path = this.tac.findPath(p.x, p.z, this.suspect.x, this.suspect.z, null, p.y, sy);
    if (!path) return;
    let best = null, bd = Infinity;
    let px = p.x, pz = p.z;
    for (const w of path) {
      if (w.y !== undefined && Math.abs(w.y - p.y) > 0.5) {
        // the path leaves this storey here: that is where they would come up (or down)
        if (Math.hypot(px - p.x, pz - p.z) > 0.8) this.watch = this._watch.set(px, p.y + 1.35, pz);
        else this.watch = this._watch.set(w.x, w.y + 1.35, w.z);
        return;
      }
      for (const d of house.doors) {
        if (d.roomA !== here.id && d.roomB !== here.id && d.roomA !== here && d.roomB !== here) continue;
        // distance from the door to this leg of the path
        const lx = w.x - px, lz = w.z - pz, ll = lx * lx + lz * lz || 1;
        const t = clamp(((d.x - px) * lx + (d.z - pz) * lz) / ll, 0, 1);
        const dd = Math.hypot(px + lx * t - d.x, pz + lz * t - d.z);
        if (dd < 0.9 && dd < bd) { bd = dd; best = d; }
      }
      if (best) break;
      px = w.x; pz = w.z;
    }
    if (best) this.watch = this._watch.set(best.x, (best.y ?? p.y) + 1.35, best.z);
  }

  pickCover(mode = 'normal') {
    const r = this.role, e = this.e, sq = this.squad;
    const threat = _a.copy(this.threat);
    const range = mode === 'retreat' ? [r.range[1], r.range[2] + 6, 44] : mode === 'forward' ? [r.range[0], Math.max(r.range[0] + 1, r.range[1] * 0.75), r.range[2]] : r.range;
    const dNow = Math.hypot(e.pos.x - threat.x, e.pos.z - threat.z);
    const indoor = !!sq.house;
    const hold = this.duty === 'hold' || mode === 'near';
    const opts = {
      self: e, from: e.pos, range, avoid: sq.others(this),
      maxTravel: hold ? (indoor ? 7.5 : 9) : indoor ? 15 : 40,
      travelCost: hold ? 0.2 : indoor ? 0.09 : 0.045,
      flankDir: mode === 'flank' ? sq.flankDir(this) : null,
      forward: mode === 'forward' ? dNow : 0,
    };
    // indoors nobody wanders off through three doors for a better sandbag: holders stay in the
    // room they are in, the others keep to it, its neighbours and the room the trouble is in
    const house = sq.house;
    if (house && house.roomAt) {
      const py = e.pos.y;
      const here = this.roomOf(e.pos.x, e.pos.z, py);
      if (here && hold) opts.filter = (c) => house.roomAt(c.x, c.z, c.y ?? py) === here;
      else if (here) {
        const ok = new Set([here.id, ...(here.neighbors || [])]);
        const tr = this.roomOf(threat.x, threat.z, threat.y - EYE);
        if (tr) ok.add(tr.id);
        opts.filter = (c) => { const q = house.roomAt(c.x, c.z, c.y ?? py); return !!q && ok.has(q.id); };
      }
    }
    let s = this.tac.bestCover(threat, opts);
    if (!s && range !== r.range) s = this.tac.bestCover(threat, { ...opts, range: [r.range[0], r.range[1], 44], flankDir: null });
    if (!s) return false;
    this.release();
    this.slot = s;
    s.owner = e;
    return this.goTo(s.x, s.z, null, s.y) || true;
  }

  // ---- senses ----------------------------------------------------------------------------------
  perceive(dt) {
    this.percT -= dt;
    this.percDt += dt;
    if (this.percT > 0) return;
    const el = this.percDt;
    this.percDt = 0;
    this.percT = 0.1 + Math.random() * 0.04;
    const sq = this.squad, pl = sq.player, e = this.e, mode = this.mode;
    if (sq.playerDown || sq.blind) {
      this.sees = false;
      this.visible = 0;
      this.aware = Math.max(0, this.aware - el * 0.5);
      this.tiers();
      return;
    }
    const head = e.head, eye = pl.eye;
    const dx = eye.x - head.x, dy = eye.y - head.y, dz = eye.z - head.z;
    const hd = Math.hypot(dx, dz), dist = Math.hypot(hd, dy);
    const fx = Math.sin(e.yaw), fz = Math.cos(e.yaw);
    let rate = 0, expo = 0, vague = false;
    if (dist < SIGHT.notice[mode] * 1.8) {
      const sp = pl.speed || 0;
      const dot = hd > 0.01 ? (dx * fx + dz * fz) / hd : 1;
      const cone = coneFactor(dot, dist < 2.5 ? 0 : Math.atan2(dy, hd), sp, mode >= SEARCHING);
      if (cone > 0) {
        // how much of them shows: head, chest, legs
        const c = pl.crouch || 0;
        if (this.tac.los(head, eye)) expo += 0.3;
        _p1.set(eye.x, eye.y - 0.4 + 0.12 * c, eye.z);
        if (this.tac.los(head, _p1)) expo += 0.45;
        if (expo > 0 || dist < 14) {
          _p2.set(pl.pos.x, pl.pos.y + 0.35, pl.pos.z);
          if (this.tac.los(head, _p2)) expo += 0.25;
        }
        if (expo > 0) {
          const L = sq.playerLit();
          let torch = 0;
          if (sq._torch) {
            // a weapon light gives its owner away, most of all when it is pointed this way
            const f = pl.forward;
            torch = f ? 1.3 + 0.3 * clamp(-(f.x * dx + f.z * dz) / (hd || 1), 0, 1) : 1.4;
          }
          let vis = visibility(L, expo, c, sp, torch);
          // looking into or out of the building takes more noticing
          const pr = sq._plRoom;
          if (this.here && pr && !!this.here.outdoor !== !!pr.outdoor && dist > 5) vis *= SIGHT.through;
          const de = dist / Math.pow(Math.max(vis, 0.02), SIGHT.falloff);
          if (de < SIGHT.notice[mode]) {
            rate = (cone * SIGHT.tier[mode] * this.eyes * this.vigil * (this.wary && mode < SEARCHING ? 1.2 : 1)) / detectTime(de);
            if (this.dazeT > 0) rate *= 0.4;
            vague = de > SIGHT.identify[mode];
          }
        }
      }
      // walked into
      if (hd < SIGHT.touch && Math.abs(pl.pos.y - e.pos.y) < 1.2) { rate = Math.max(rate, 1.3); vague = false; }
    }
    this.visible = rate > 0 ? Math.max(expo, 0.1) : 0;

    if (rate > 0) {
      this.sightLost = 0;
      const cap = vague ? SIGHT.vague : 1;
      if (this.aware < cap) this.aware = Math.min(cap, this.aware + rate * el);
    } else {
      this.sightLost += el;
      if (this.sightLost > SIGHT.grace[mode]) this.aware = Math.max(SIGHT.floor[mode], this.aware - el * SIGHT.decay[mode]);
    }

    if (rate > 0 && this.aware >= 1) {
      // made out
      if (!this.sees && mode === COMBAT && sq.time - this.seenAt > 1.5) this.react = Math.max(0.12, rnd(0.22, 0.42) / this.skill);
      this.sees = true;
      this.spot();
    } else {
      if (this.sees) {
        // lost him: the more forward put a few rounds where he went
        this.sees = false;
        if (this.sight > 0.8 && this.aggression > 0.35 && this.kind !== 'shotgun') this.suppressLeft = this.kind === 'rifle' ? 2 + Math.floor(Math.random() * 4) : 1 + Math.floor(Math.random() * 2);
      }
      if (rate > 0) {
        const lim = SIGHT.suspect * (this.temper === 'jumpy' ? 0.8 : 1);
        if (mode === UNAWARE) { if (this.aware >= lim) this.wonder(pl.pos, 'glimpse', false, true); }
        else if (mode === SUSPICIOUS) {
          if (this.aware >= lim && this.wary) this.search(pl.pos, 'glimpse', { blur: 0.8, conf: 0.5, rank: 0, delay: rnd(0.2, 0.4) }); // once bitten
          else if (this.aware >= lim) {
            // keeps looking at whatever it is while it is there
            this.setSuspect(pl.pos, 0.4, 0.4);
            this.cueAt = sq.time;
            if (this.state === 'listen') this.wait = Math.max(this.wait, this.t + 0.6);
            else if (this.state === 'return' || this.state === 'post' || this.state === 'patrol') { this.goLook = true; this.enter('listen'); this.wait = 0.8; this.linger = rnd(2, 4); }
          }
        } else if (this.aware > 0.5 && sq.time - this.seenAt > 2) {
          // looking for somebody, and there is a shape over there
          if (this.confNow < 0.8) { this.setSuspect(pl.pos, 0.8, 0.8); this.cueAt = sq.time; }
        }
      }
    }

    // the dead
    this.bodyT -= el;
    if (this.bodyT <= 0) {
      this.bodyT = 0.4;
      this.here = this.roomOf(e.pos.x, e.pos.z, e.pos.y);
      this.lookForBodies();
    }
    this.tiers();
  }

  // dead and dying colleagues are seen the way the player is: in front, in the light, after a moment
  // a thing on the floor over there: in front of them, lit well enough, nothing in the way?
  seesSpot(c, light) {
    const head = this.e.head, yaw = this.e.yaw;
    const bx = c.x - head.x, bz = c.z - head.z, bh = Math.hypot(bx, bz), bd = Math.hypot(bh, c.y - head.y);
    if (bd > 16 * clamp(0.25 + light, 0.25, 1)) return false;
    if ((bx * Math.sin(yaw) + bz * Math.cos(yaw)) / (bh || 1) < (this.mode >= SEARCHING ? -0.1 : 0.2) && bd > 2.5) return false;
    _b.set(c.x, c.y + 0.25, c.z);
    return this.tac.los(head, _b);
  }

  lookForBodies() {
    const sq = this.squad, head = this.e.head;
    if (!sq.bodies.length) return;
    let cand = null;
    for (const b of sq.bodies) {
      if (this.seenBodies.has(b)) continue;
      const c = b.e.center;
      const fresh = sq.time - b.t < 1.6;
      if (fresh && b.saw && b.saw.includes(this)) { this.seenBodies.add(b); this.foundBody(b, true); return; }
      if (Math.abs(c.x - head.x) + Math.abs(c.z - head.z) > 23) continue;
      if (sq.time - b.lightT > 2) { b.lightT = sq.time; b.light = clamp(sq.light(c), 0, 1); }
      if (!this.seesSpot(c, b.light)) continue;
      const bd = head.distanceTo(c);
      // watched him go down
      if (fresh) { this.seenBodies.add(b); this.foundBody(b, true); return; }
      cand = b;
      // it takes a moment to see what that is on the floor
      if (this.bodyCand !== b) { this.bodyCand = b; this.bodyCandT = 0; }
      this.bodyCandT += 0.4 * SIGHT.tier[this.mode];
      if (this.bodyCandT >= 0.35 + bd * 0.07) { this.seenBodies.add(b); this.bodyCand = null; this.foundBody(b, false); }
      return;
    }
    if (!cand) this.bodyCand = null;
  }

  foundBody(b, witnessed) {
    const sq = this.squad, pl = sq.player, c = b.e.center;
    if (this.stunT > 0) return;
    if (witnessed) {
      // saw him drop: the shot came from over there somewhere
      this.engagedAt = sq.time;
      if (!this.sees && !this.fresh) {
        const dx = pl.eye.x - c.x, dz = pl.eye.z - c.z, d = Math.hypot(dx, dz) || 1, r = Math.min(d, 6);
        _c.set(c.x + (dx / d) * r, c.y, c.z + (dz / d) * r);
        this.setSuspect(_c, 2, 0.5);
      }
      if (this.mode < COMBAT) this.fight('witness');
      this.shout('mandown', c, rnd(0.3, 0.6));
      this.callIn('contact');
      return;
    }
    if (this.mode === COMBAT) return;
    const by = b.by || (b.by = this);
    if (this.mode === SEARCHING) this.news(c, 0, 0.3);
    else {
      this.search(c, 'body', { conf: 0.3, rank: 0, delay: rnd(0.5, 1.0) });
      // whoever did this may still be here: some go for help before they go any nearer
      if (by === this && (this.temper === 'cautious' || (this.temper === 'jumpy' && Math.random() < 0.5))) this.planFetch();
    }
    this.newsT = sq.quietAt = sq.time;
    // already called in, or the man who found him is standing right there doing it
    if (b.radioed) return;
    if (by !== this && by.e.alive && by.stunT <= 0 && (by.radioT > 0 || by.shoutT > 0 || sq.time - by.shoutAt < 8) && by.e.pos.distanceTo(this.e.pos) < 14) return;
    this.shout('mandown', c, rnd(0.4, 0.9));
    this.callIn('mandown');
  }
  planFetch() {
    const sq = this.squad, p = this.e.pos;
    let best = null, bd = 30;
    for (const m of sq.members) {
      if (m === this || !m.e.alive || m.mode === COMBAT || m.unarmed || m.stunT > 0 || m.leader || m.buddy || m.fetch) continue;
      const d = m.e.pos.distanceTo(p);
      if (d < bd) { bd = d; best = m; }
    }
    if (!best || bd < 5) return;
    this.fetch = best;
    sq.releasePush(this);
    this.duty = 'hold';
  }

  // tiers come down by the clock
  tiers() {
    const sq = this.squad, now = sq.time;
    if (this.mode === COMBAT) {
      if (!this.sees && now - Math.max(this.seenAt, this.engagedAt) > this.combatHold) {
        // lost him: back to looking
        this.setMode(SEARCHING, 'lost');
        this.searches = 0;
      }
    } else if (this.mode === SEARCHING) {
      if (now - Math.max(this.newsT, this.modeT - 20) > this.settleT && now - sq.quietAt > 30 && this.radioT <= 0 && !this.leader && !this.fetch && this.hurtT <= 0 &&
        (this.state === 'hide' || this.state === 'peek' || this.state === 'overwatch' || this.state === 'lookAround' || this.state === 'push')) this.settle();
    }
  }

  // error cone (radians) of the next shot
  aimError() {
    const r = this.role, e = this.e, pl = this.squad.player;
    let err = r.errMin + (r.err - r.errMin) * Math.exp(-this.sight / 1.7);
    err *= 1 + 1.1 * Math.exp(-Math.max(0, this.sight - this.react) / 0.45); // the first rounds are snapped off
    err *= 1 + Math.hypot(e.vel.x, e.vel.z) * 0.4;
    err *= 1 + this.suppression * 0.9;
    err *= 1 + (1 - clamp(e.hp / 100, 0, 1)) * 0.6;
    if (e.armOut.L) err *= 1.9;
    err *= 1 + clamp((pl.speed || 0) / 6, 0, 1) * 0.7 + (pl.crouch || 0) * 0.15;
    return (err * this.squad.difficulty) / this.skill;
  }

  // nobody of ours standing in the line of fire?
  clearOfFriends(target) {
    const e = this.e, m = e.muzzlePos;
    _c.subVectors(target, m);
    const len = _c.length() || 1;
    _c.multiplyScalar(1 / len);
    for (const o of this.squad.members) {
      if (o === this || !o.e.alive) continue;
      // where they will be in a moment, not just where they are
      const p = o.e.pos, v = o.e.velocity;
      if (Math.abs(p.y - e.pos.y) > 1.8) continue;
      for (let k = 0; k < 2; k++) {
        const rx = p.x + v.x * 0.35 * k - m.x, rz = p.z + v.z * 0.35 * k - m.z;
        const t = rx * _c.x + rz * _c.z;
        if (t < 0.3 || t > len) continue;
        const d2 = rx * rx + rz * rz - t * t;
        if (d2 < 0.6 * 0.6) return false;
      }
    }
    return true;
  }

  // run the trigger: bursts with pauses. Returns false when the magazine is empty.
  shoot(dt, I) {
    const r = this.role, e = this.e;
    if (this.ammo <= 0) return false;
    this.shotT -= dt;
    if (this.shotT > 0) return true;
    if (this.burstLeft <= 0) {
      if (this.burstsLeft <= 0) return true;
      this.burstsLeft--;
      this.burstLeft = Math.round(pickR(r.burst));
    }
    const pl = this.squad.player;
    const tgt = this.target.copy(pl.eye);
    tgt.y -= Math.random() < 0.18 ? 0.08 : rnd(0.3, 0.55);
    if (this.sight < this.react) { this.shotT = 0.04; return true; } // still registering what they see
    if (!this.clearOfFriends(tgt)) { this.shotT = 0.15; return true; }
    if (!e.canFire(tgt)) { this.shotT = 0.05; return true; } // weapon not on target yet
    I.fire = true;
    I.fireTarget = tgt;
    I.fireError = this.aimError() * (1 + (Math.round(r.burst[1]) - this.burstLeft) * 0.12);
    this.ammo--;
    this.burstLeft--;
    this.shotT = this.burstLeft > 0 ? r.gap * rnd(0.92, 1.12) : Math.max(r.gap, pickR(r.pause));
    return this.ammo > 0;
  }

  // he was right there a second ago: a few rounds into the place he was last seen
  suppress(dt, I) {
    const r = this.role, e = this.e;
    if (this.ammo <= 1) { this.suppressLeft = 0; return this.ammo > 0; }
    this.shotT -= dt;
    if (this.shotT > 0) return true;
    const tgt = this.target.copy(this.lastSeen);
    tgt.y -= rnd(0.25, 0.5);
    if (!this.clearOfFriends(tgt)) { this.shotT = 0.2; return true; }
    if (!e.canFire(tgt)) { this.shotT = 0.05; return true; }
    I.fire = true;
    I.fireTarget = tgt;
    I.fireError = this.aimError() * 2.2 + 0.02;
    this.ammo--;
    this.suppressLeft--;
    this.shotT = r.gap * rnd(1.0, 1.5);
    return this.ammo > 0;
  }

  startReload() {
    this.enter('reload');
    this.wait = this.role.reload * rnd(0.9, 1.15);
    this.e.reload(this.wait);
  }

  // crouch amount that hides behind / shoots over cover of height h
  hideCrouch(h) { return clamp((1.86 - h) / 0.62, 0, 1); }
  peekCrouch(h) { return clamp((1.36 - h) / 0.6, 0, 0.75); }

  // first frame: the body has been put where it belongs by now
  _init() {
    const e = this.e, sq = this.squad;
    this.post.y = e.pos.y;
    this.home = { x: this.post.x, z: this.post.z, y: e.pos.y, yaw: this.post.yaw };
    const job = e.spawnInfo && e.spawnInfo.post;
    this.idle = job === 'idle';
    this.vigil = job === 'idle' ? 0.75 : job === 'patrol' ? 0.9 : 1;
    this.suspect.set(e.pos.x, e.pos.y + EYE, e.pos.z);
    this.here = this.roomOf(e.pos.x, e.pos.z, e.pos.y);
    // arriving after the alarm has gone up: they come ready
    if (sq.alarm && this.mode === UNAWARE) this.search(sq.alarmPos, 'alarm', { blur: 4, conf: 0.25, rank: 0, delay: rnd(0.2, 0.8) });
  }

  // somebody with nothing to do does not stand on one spot all day
  stroll() {
    const home = this.home, p = this.e.pos, post = this.post;
    if (Math.hypot(p.x - home.x, p.z - home.z) > 1) { post.x = home.x; post.z = home.z; post.yaw = home.yaw; return; }
    const here = this.roomOf(home.x, home.z, home.y);
    for (let i = 0; i < 6; i++) {
      const a = Math.random() * Math.PI * 2, r = rnd(1.5, 4);
      const x = home.x + Math.cos(a) * r, z = home.z + Math.sin(a) * r;
      if (this.tac.blockedAt(x, z, home.y) || this.tac.clearance(x, z, home.y) < 0.6) continue;
      if (here && this.roomOf(x, z, home.y) !== here) continue;
      if (!this.tac.walkable(home.x, home.z, x, z, home.y)) continue;
      post.x = x; post.z = z;
      post.yaw = home.yaw + rnd(-1.6, 1.6);
      return;
    }
  }

  // blind, deaf and reeling
  stunned(dt, I) {
    const e = this.e;
    this.stunT -= dt;
    this.sees = false;
    this.visible = 0;
    this.sight = 0;
    this.aware = Math.max(0, this.aware - dt * 0.5);
    this.lookT -= dt;
    if (this.lookT <= 0) { this.lookT = rnd(0.5, 1.1); this.lookYaw = e.yaw + rnd(-1.2, 1.2); this.strafe = -this.strafe; }
    const a = this.lookYaw + this.strafe * 1.2;
    I.vx = Math.sin(a) * 0.45;
    I.vz = Math.cos(a) * 0.45;
    I.ready = 0.1;
    I.crouch = 0.3;
    I.turn = 1.6;
    I.aim.set(e.pos.x + Math.sin(this.lookYaw) * 3, e.pos.y + 1.2, e.pos.z + Math.cos(this.lookYaw) * 3);
    I.hasAim = true;
    if (this.stunT > 0) return;
    // coming round: something went off, no idea where anybody is
    this.stunT = 0;
    this.dazeT = rnd(1.5, 2.5);
    this.seenAt = this.toldAt = -1e9;
    this.aware = Math.min(this.aware, 0.3);
    if (this.stunFrom) this.setSuspect(this.stunFrom, 3, 0.3);
    this.setMode(SEARCHING, 'stun');
    this.engagedAt = Math.min(this.engagedAt, this.squad.time - this.combatHold);
    this.duty = 'hold';
    this.searches = 99; // looks about, then finds himself somewhere to cover from
    this.enter('lookAround');
    this.wait = rnd(1.5, 2.5);
    this.lookYaw = e.yaw;
    this.lookT = 0.4;
  }

  // ---- main ----------------------------------------------------------------------------------
  update(dt) {
    const e = this.e, I = e.intent, sq = this.squad, pl = sq.player, r = this.role;
    if (this.post.y === undefined) this._init();
    this.t += dt;
    this.suppression = Math.max(0, this.suppression - dt * 0.3 * this.nerve);
    this.hurtT = Math.max(0, this.hurtT - dt);
    I.vx = 0; I.vz = 0; I.fire = false; I.crouch = 0; I.lean = 0; I.ready = 1; I.sprint = false; I.turn = 0;
    const A = e.anim;
    if (A) A.posture = this.mode === COMBAT || this.state === 'peek' ? 'aim' : this.mode >= SUSPICIOUS ? 'ready' : 'relaxed';
    if (this.stunT > 0) { this.stunned(dt, I); return; }
    if (this.dazeT > 0) this.dazeT -= dt;
    this.perceive(dt);
    this.talk(dt);
    const py = e.pos.y;

    // where the trouble is, as far as this one knows
    const thr = this.threat;
    if (this.sees) thr.copy(pl.eye);
    else if (this.mode < SEARCHING) thr.copy(this.suspect);
    else if (this.fresh) thr.copy(this.lastSeen);
    else if (this.duty === 'push' || !this.watch || sq.time - this.cueAt < 3) thr.copy(this.suspect);
    else thr.copy(this.watch);
    I.aim.copy(thr);
    I.hasAim = true;
    const dist = Math.hypot(thr.x - e.pos.x, thr.z - e.pos.z);
    if (this.sees) this.sight += dt; else this.sight = Math.max(0, this.sight - dt * 1.5);

    if (this.hurtT > 0) {
      // reeling from a hit: no shooting, weapon sags
      I.ready = 0.35;
      I.crouch = this.slot && this.state !== 'toCover' ? this.hideCrouch(this.slot.h) : 0.25;
      return;
    }

    switch (this.state) {
      // ---- nothing going on -------------------------------------------------------------------
      case 'post': {
        I.ready = this.wary ? 0.25 : 0;
        I.turn = 2.2;
        const px = this.post.x - e.pos.x, pz = this.post.z - e.pos.z, pd = Math.hypot(px, pz);
        if (pd > 0.5) { this.enter('return'); break; }
        // look about now and then
        this.lookT -= dt;
        if (this.lookT <= 0) {
          this.lookT = this.wary ? rnd(1.5, 4) : rnd(2.5, 7);
          this.lookYaw = this.post.yaw + (Math.random() < (this.wary ? 0.2 : 0.35) ? 0 : rnd(-1.1, 1.1) * (this.wary ? 1.5 : 1));
        }
        this.lookYawAt(I, 1.5);
        if (this.idle && !this.wary) {
          this.strollT -= dt;
          if (this.strollT <= 0) { this.strollT = rnd(20, 50); this.stroll(); }
        }
        break;
      }

      case 'patrol': {
        I.ready = this.wary ? 0.25 : 0;
        I.turn = 3;
        if (this.wait > 0) {
          // standing at a way point, looking around
          this.wait -= dt;
          this.lookT -= dt;
          if (this.lookT <= 0) { this.lookT = rnd(1.5, 3.5); this.lookYaw = e.yaw + rnd(-1.4, 1.4); }
          this.lookYawAt(I, 1.5);
          if (this.wait <= 0) {
            this.patrolI = (this.patrolI + 1) % this.patrol.length;
            const w = this.patrol[this.patrolI];
            if (!this.goTo(w.x, w.z, null, w.y ?? this.post.y)) this.wait = 2;
          }
          break;
        }
        if (!this.path) { const w = this.patrol[this.patrolI]; if (!this.goTo(w.x, w.z, null, w.y ?? this.post.y)) { this.wait = 2; break; } }
        const arrived = this.follow(this.wary ? 1.4 : 1.25, I, dt);
        this.lookAlong(I, 1.5);
        if (arrived) { this.path = null; this.wait = this.wary ? rnd(3, 8) : rnd(2, 6); this.lookYaw = e.yaw; this.lookT = rnd(0.5, 1.5); }
        break;
      }

      case 'return': {
        // back to where they belong
        I.ready = this.mode === SUSPICIOUS ? 0.25 : 0;
        I.turn = 3;
        if (!this.path || this.t < dt * 1.5) {
          const w = this.patrol ? this.patrol[this.patrolI] : this.post;
          if (!this.goTo(w.x, w.z, null, w.y ?? this.post.y)) { this.post.x = e.pos.x; this.post.z = e.pos.z; this.post.y = py; this.path = null; }
        }
        const arrived = this.follow(this.mode === SUSPICIOUS ? 1.3 : 1.1, I, dt);
        this.lookAlong(I, 1.5);
        if (arrived) {
          this.path = null;
          if (!this.wary) this.setMode(UNAWARE, 'calm');
          this.lookYaw = this.post.yaw;
          this.lookT = rnd(1, 3);
          if (this.patrol) { this.enter('patrol'); this.wait = rnd(1, 3); } else this.enter('post');
        }
        break;
      }

      // ---- something is not right -------------------------------------------------------------
      case 'listen': {
        // stop, turn toward it
        I.ready = 0.25;
        I.turn = 4;
        I.aim.copy(this.suspect);
        if (this.t > this.wait) {
          if (this.goLook && sq.lookers(this.suspect, this) === 0) { this.callBuddy(); this.enter('investigate'); this.path = null; }
          else if (this.t > this.wait + this.linger) this.enter('return');
        }
        break;
      }

      case 'investigate': {
        I.ready = 0.25;
        I.turn = 4;
        if (!this.path) {
          this.goal.copy(this.suspect);
          if (!this.goTo(this.goal.x, this.goal.z, null, this.goal.y - EYE)) { this.enter('lookAround'); this.wait = rnd(2, 4); break; }
        }
        // the place moved (heard it again)
        if (Math.hypot(this.goal.x - this.suspect.x, this.goal.z - this.suspect.z) > 2) { this.path = null; break; }
        const arrived = this.follow(1.45, I, dt);
        this.lookAlong(I, EYE);
        const near = Math.hypot(this.suspect.x - e.pos.x, this.suspect.z - e.pos.z);
        if (arrived || (near < 3.5 && Math.abs(this.suspect.y - EYE - py) < 1 && this.tac.los(e.head, this.suspect)) || this.t > 20) {
          this.enter('lookAround');
          this.wait = rnd(3, 5.5);
          this.lookYaw = e.yaw;
          this.lookT = 0.8;
        }
        break;
      }

      case 'lookAround': {
        I.ready = this.mode >= SEARCHING ? 0.8 : 0.25;
        I.turn = 3.2;
        this.lookT -= dt;
        if (this.lookT <= 0) { this.lookT = rnd(0.9, 1.8); this.lookYaw = e.yaw + rnd(0.7, 1.7) * (Math.random() < 0.5 ? -1 : 1); }
        this.lookYawAt(I, 1.4);
        if (this.sees) { this.enter('engage'); this.wait = rnd(0.9, 1.8) * (0.6 + this.aggression); this.engCrouch = Math.random() < 0.5 ? 0.65 : 0.1; break; }
        if (this.t > this.wait) {
          if (this.mode >= SEARCHING) this.afterSearch();
          else this.enter('return');
        }
        break;
      }

      // following a mate who is going to look at something
      case 'escort': {
        const L = this.leader;
        I.ready = this.mode >= SEARCHING ? 0.8 : 0.25;
        I.turn = 4;
        if (this.sees) { this.dropBuddy(); this.enter('engage'); this.wait = rnd(0.9, 1.8); this.engCrouch = 0.5; break; }
        const done = L && (L.state === 'return' || L.state === 'post' || L.state === 'patrol' || (L.mode >= SEARCHING && L.duty === 'hold' && L.state !== 'lookAround' && L.state !== 'startle'));
        if (!L || !L.e.alive || L.stunT > 0 || done) {
          // he is finished, or gone
          this.dropBuddy();
          this.path = null;
          if (this.mode >= SEARCHING) {
            sq.releasePush(this);
            this.duty = 'hold';
            if (!done) { this.searches = 99; this.enter('lookAround'); this.wait = rnd(1.5, 3); this.lookYaw = e.yaw; this.lookT = 0.3; }
            else { this.pickWatch(); this.enter('toCover'); }
          } else if (!done) { this.enter('lookAround'); this.wait = rnd(2, 3.5); this.lookYaw = e.yaw; this.lookT = 0.3; }
          else this.enter('return');
          break;
        }
        if (this.t < this.wait) { I.aim.set(L.e.pos.x, L.e.pos.y + EYE, L.e.pos.z); break; }
        // station: behind his shoulder
        const lp = L.e.pos, lf = Math.sin(L.e.yaw), lz = Math.cos(L.e.yaw);
        const sx = lp.x - lf * 1.7 + lz * this.side * 0.8, sz = lp.z - lz * 1.7 - lf * this.side * 0.8;
        const d = Math.hypot(sx - e.pos.x, sz - e.pos.z);
        this.repath -= dt;
        let moving = false;
        if (d > 0.8 || Math.abs(lp.y - py) > 0.6) {
          if (!this.path || this.repath <= 0) {
            this.repath = 0.8;
            if (this.tac.blockedAt(sx, sz, lp.y) || !this.goTo(sx, sz, null, lp.y)) this.goTo(lp.x - lf * 1.2, lp.z - lz * 1.2, null, lp.y);
          }
          const ls = Math.hypot(L.e.vel.x, L.e.vel.z);
          if (this.follow(d > 4 ? r.jog : clamp(ls + (d > 1.6 ? 0.5 : 0), 1.1, r.jog), I, dt)) this.path = null;
          else moving = true;
        } else this.path = null;
        // cover his back now and then; otherwise look where he looks
        this.lookT -= dt;
        if (this.lookT <= 0) { this.lookT = rnd(1.5, 3.5); this.rear = !this.rear && Math.random() < 0.45; this.lookYaw = this.rear ? L.e.yaw + Math.PI + rnd(-0.7, 0.7) : L.e.yaw + rnd(-0.5, 0.5); }
        if (moving && !this.rear) this.lookAlong(I, EYE);
        else this.lookYawAt(I, EYE);
        if (this.mode >= SEARCHING) I.crouch = 0.1;
        break;
      }

      // found a body: back off to the nearest mate and bring him
      case 'fetch': {
        const M = this.fetch;
        I.turn = 5;
        I.ready = 0.7;
        const d = M ? M.e.pos.distanceTo(e.pos) : 0;
        const met = M && M.e.alive && d < 3.4 && this.tac.los(e.head, M.e.head);
        if (!M || !M.e.alive || met || this.t > 16 || M.mode === COMBAT) {
          this.fetch = null;
          if (met) {
            // told face to face; the two of them go back together
            if (M.mode < SEARCHING) M.search(this.suspect, 'told', { conf: 0.3, rank: 9, delay: rnd(0.3, 0.6) });
            if (!M.leader && !M.buddy && !M.fetch && M.mode < COMBAT && M.stunT <= 0 && sq.requestPush(M)) { this.buddy = M; M.joinUp(this); }
          }
          this.duty = sq.requestPush(this) ? 'push' : 'hold';
          this.path = null;
          if (this.duty === 'push') this.enter('push');
          else { this.pickWatch(); this.enter('toCover'); }
          break;
        }
        this.repath -= dt;
        if (!this.path || this.repath <= 0) { this.repath = 1.2; this.goTo(M.e.pos.x, M.e.pos.z, null, M.e.pos.y); }
        this.follow(r.jog, I, dt);
        // going one way, looking back the other
        if (this.t % 2.4 > 1.7) I.aim.copy(this.suspect);
        else this.lookAlong(I, EYE);
        break;
      }

      // ---- searching and fighting -----------------------------------------------------------------
      case 'startle': {
        // the moment of realising: weapon comes up, turn to face it
        I.ready = clamp(this.t / Math.max(0.2, this.wait), 0.2, 1);
        I.crouch = this.mode === COMBAT ? 0.25 : 0.1;
        this.sight = Math.min(this.sight, 0.12); // not yet looking down the sights
        if (this.t > this.wait) {
          if (this.sees) { this.enter('engage'); this.wait = rnd(1.1, 2.4) * (0.6 + this.aggression); this.engCrouch = Math.random() < 0.5 ? 0.65 : 0.1; }
          else if (this.fetch) { this.enter('fetch'); this.path = null; this.repath = 0; }
          else if (this.duty === 'push') { if (this.mode === SEARCHING) this.callBuddy(); this.enter('push'); this.path = null; }
          else { this.pickWatch(); this.enter('toCover'); }
        }
        break;
      }

      case 'engage': {
        // caught in the open: return fire from where they stand, then get behind something
        I.crouch = this.engCrouch || 0;
        if (this.ammo <= 0) { sq.releaseFire(this); this.enter('toCover'); break; }
        if (this.sees && sq.requestFire(this)) {
          if (this.burstsLeft <= 0 && this.burstLeft <= 0) this.burstsLeft = 1;
          this.shoot(dt, I);
        }
        if (this.t > this.wait || (!this.sees && this.t > 0.9)) { sq.releaseFire(this); this.enter('toCover'); }
        break;
      }

      case 'push': {
        // move up on where the trouble is thought to be, weapon at the shoulder, ready to stop and shoot
        if (!sq.requestPush(this)) { this.duty = 'hold'; this.pickWatch(); this.enter('toCover'); break; }
        this.repath -= dt;
        const tgt = this.suspect;
        if (!this.path || this.repath <= 0 || Math.hypot(this.goal.x - tgt.x, this.goal.z - tgt.z) > 2.5) {
          this.repath = 2.5;
          this.goal.copy(tgt);
          // do not all use the same door
          let avoid = null;
          for (const o of sq.pushers) if (o !== this && o.entry && o.e.alive) avoid = [{ x: o.entry.x, z: o.entry.z, r: 1.6, w: 14 }];
          if (!this.goTo(tgt.x, tgt.z, avoid, tgt.y - EYE)) { this.afterSearch(); break; }
          this.entry = this.lastDoorOn(this.path);
        }
        const hot = this.mode === COMBAT;
        const arrived = this.follow(hot ? (this.fresh ? 2.3 : 1.75) : this.guess ? 1.45 : 1.65, I, dt);
        this.lookAlong(I, 1.4);
        I.crouch = 0.12;
        if (this.sees) {
          this.enter('engage');
          this.wait = rnd(0.9, 1.8) * (0.6 + this.aggression);
          this.engCrouch = Math.random() < 0.6 ? 0.65 : 0.1;
          break;
        }
        const near = Math.hypot(tgt.x - e.pos.x, tgt.z - e.pos.z);
        if (arrived || (near < (this.guess ? 1.6 : 4) && Math.abs(tgt.y - EYE - py) < 1 && this.tac.los(e.head, _a.set(tgt.x, tgt.y - 0.25, tgt.z)))) {
          // nobody here
          this.enter('lookAround');
          this.wait = rnd(1.8, 3.2);
          this.lookYaw = e.yaw; this.lookT = 0.6;
        }
        break;
      }

      case 'overwatch': {
        // nothing to get behind: kneel and cover the way in
        I.crouch = 0.7;
        this.holdT += dt;
        if (this.ammo <= Math.max(1, r.ammo * 0.25) && !this.sees) { this.startReload(); break; }
        if (this.sees && this.ammo > 0 && sq.requestFire(this)) {
          if (this.burstsLeft <= 0 && this.burstLeft <= 0) this.burstsLeft = 1;
          this.shoot(dt, I);
        } else if (!this.sees) sq.releaseFire(this);
        if (this.ammo <= 0) { sq.releaseFire(this); this.startReload(); break; }
        this.repath -= dt;
        if (this.repath <= 0) {
          this.repath = this.fresh ? 3 : 8;
          if (this.hops < 3 && this.pickCover(this.duty === 'hold' ? 'near' : 'normal')) { sq.releaseFire(this); this.enter('toCover'); break; }
        }
        if (this.maybePush(dt)) break;
        break;
      }

      case 'toCover': {
        if (!this.slot) {
          const mode = this.unarmed || e.hp < 35 ? 'retreat' : this.duty === 'hold' ? 'near' : this.cycles > 0 && Math.random() < r.mobility * this.aggression ? 'flank' : this.cycles > 0 && this.kind === 'shotgun' ? 'forward' : 'normal';
          if (!this.pickCover(mode)) { this.enter(this.unarmed ? 'flee' : this.sees ? 'skirmish' : 'overwatch'); this.repath = 3; break; }
        }
        this.checkT -= dt;
        if (this.checkT <= 0) {
          this.checkT = 0.8;
          if (this.tac.rateSlot(this.slot, thr) === 0) { this.release(); break; }
        }
        const dSlot = Math.hypot(this.slot.x - e.pos.x, this.slot.z - e.pos.z);
        const exposed = this.sees;
        const shootOnMove = !this.unarmed && exposed && dist < r.range[2] && this.ammo > 0 && (this.kind !== 'rifle' || dSlot < 5 || this.aggression > 0.6);
        const speed = shootOnMove ? r.jog : dSlot > 3.5 && (this.fresh || this.suppression > 0.2) ? r.sprint : r.jog;
        const arrived = this.follow(speed * (1 - 0.35 * (1 - clamp(e.hp / 60, 0, 1))), I, dt);
        if (shootOnMove) {
          if (this.burstsLeft <= 0 && this.burstLeft <= 0) this.burstsLeft = 1;
          if (this.t > 0.4 && sq.requestFire(this)) { this.shoot(dt, I); if (this.burstLeft <= 0 && this.burstsLeft <= 0) sq.releaseFire(this); }
        } else {
          sq.releaseFire(this);
          I.sprint = speed > r.jog;
          I.ready = I.sprint ? 0 : 0.6;
          // look where we are going
          if (I.sprint) I.aim.set(e.pos.x + I.vx, py + 1.4, e.pos.z + I.vz);
        }
        if (dSlot < 1.6) I.crouch = this.hideCrouch(this.slot.h) * (1 - dSlot / 1.6);
        if (arrived || dSlot < 0.22) {
          sq.releaseFire(this);
          this.cycles++;
          this.enter('hide');
          this.wait = this.fresh ? pickR(r.hide) * (0.6 + this.suppression) : rnd(0.4, 1.2);
        }
        break;
      }

      case 'hide': {
        const s = this.slot;
        if (!s) { this.enter('toCover'); break; }
        I.crouch = s.high ? 0.08 : this.hideCrouch(s.h);
        I.ready = this.unarmed ? 0 : 0.25;
        this.holdT += dt;
        // stay on the spot
        const dx = s.x - e.pos.x, dz = s.z - e.pos.z, d = Math.hypot(dx, dz);
        if (d > 0.08) { const sp = Math.min(1.6, d * 4); I.vx = (dx / d) * sp; I.vz = (dz / d) * sp; }
        this.checkT -= dt;
        if (this.checkT <= 0) {
          this.checkT = 0.6;
          const rate = this.tac.rateSlot(s, thr);
          if (rate === 0 || (dist < 3.2 && this.sees)) {
            // flanked or overrun
            this.release();
            if (!this.unarmed && this.sees && this.ammo > 0 && dist < 6) { this.enter(Math.random() < 0.4 + this.aggression * 0.4 ? 'rush' : 'engage'); this.wait = rnd(0.8, 1.6); this.engCrouch = 0.6; }
            else if (!this.sees && !this.fresh && ++this.hops > 3) { this.enter('overwatch'); this.repath = 8; } // stop hunting for the perfect corner
            else this.enter('toCover');
            break;
          }
          if (rate === 1 && this.t > 2.5 && (this.fresh || this.hops++ < 2)) { this.release(); this.enter('toCover'); break; } // cannot shoot from here
        }
        if (this.unarmed) break;
        if (this.ammo <= Math.max(1, r.ammo * 0.25) && this.t > 0.3) { this.startReload(); break; }
        if (this.t < this.wait) break;
        // decide what next
        if (this.duty === 'push' && this.lostFor > 5 + (1 - this.aggression) * 5) {
          this.release();
          this.enter('push');
          this.path = null;
          break;
        }
        if (this.maybePush(dt)) break;
        if (this.fresh) {
          const wantsMove = this.duty === 'push' && this.cycles >= 2 && Math.random() < r.mobility * (0.35 + this.aggression * 0.5) * dt * 1.2;
          if (wantsMove && dist > r.range[0] + 1) { this.release(); this.enter('toCover'); break; }
          // someone holding a room only bursts out of it at the last moment
          const rushRange = this.duty === 'push' ? r.range[1] + 3 : 5.5;
          if (this.kind !== 'rifle' && dist < rushRange && (sq.playerReloading || Math.random() < r.rush * this.aggression * dt * 0.6)) {
            this.release();
            this.enter('rush');
            break;
          }
        }
        if (this.fresh ? sq.requestFire(this) : true) {
          this.enter('peek');
          this.aimDelay = pickR(r.aimDelay) / this.skill;
          // with nobody in sight they settle in and keep the way in covered
          this.peekLen = this.fresh ? pickR(r.peek) * (0.75 + this.aggression * 0.5) : rnd(5, 11);
          this.burstsLeft = 1 + (Math.random() < 0.55 ? 1 : 0) + (this.kind === 'pistol' ? 1 : 0);
          this.burstLeft = 0;
          this.shotT = 0;
        }
        break;
      }

      case 'peek': {
        const s = this.slot;
        if (!s) { this.enter('toCover'); break; }
        this.holdT += dt;
        if (s.high) {
          // lean and half step out past the end of the wall
          const px = s.x + s.tx * s.side * 0.42, pz = s.z + s.tz * s.side * 0.42;
          const dx = px - e.pos.x, dz = pz - e.pos.z, d = Math.hypot(dx, dz);
          if (d > 0.05) { const sp = Math.min(1.8, d * 5); I.vx = (dx / d) * sp; I.vz = (dz / d) * sp; }
          // lean toward the open side: + is the character's left
          const lx = Math.cos(e.yaw), lz = -Math.sin(e.yaw);
          I.lean = Math.sign((s.tx * s.side) * lx + (s.tz * s.side) * lz) || 1;
        } else {
          I.crouch = this.peekCrouch(s.h);
        }
        I.ready = 1;
        const up = this.t > this.aimDelay;
        let more = true;
        if (up && this.sees && sq.requestFire(this)) {
          if (this.burstsLeft <= 0 && this.burstLeft <= 0 && this.shotT <= 0 && this.t < this.peekLen) this.burstsLeft = 1;
          more = this.shoot(dt, I);
        } else if (up && !this.sees && this.suppressLeft > 0 && sq.time - this.seenAt < 2.5 && sq.requestFire(this)) more = this.suppress(dt, I);
        const done = this.burstsLeft <= 0 && this.burstLeft <= 0;
        if (!more) { this.startReloadFromPeek(); break; }
        const watching = !this.fresh && !this.sees;
        if ((this.fresh && done && this.shotT <= 0.05 && this.sight > 0.6) || this.t > this.peekLen || (!watching && !this.sees && this.t > this.aimDelay + 1.1 && !(this.suppressLeft > 0 && sq.time - this.seenAt < 2.5))) {
          this.enter('hide');
          this.wait = watching ? rnd(0.8, 2.2) : pickR(r.hide) * (0.7 + this.suppression * 1.2) * (1.3 - this.aggression * 0.6);
        }
        break;
      }

      case 'reload': {
        const s = this.slot;
        I.crouch = s ? (s.high ? 0.1 : this.hideCrouch(s.h)) : 0.85;
        I.ready = 0.6;
        if (s) {
          const dx = s.x - e.pos.x, dz = s.z - e.pos.z, d = Math.hypot(dx, dz);
          if (d > 0.08) { const sp = Math.min(1.6, d * 4); I.vx = (dx / d) * sp; I.vz = (dz / d) * sp; }
        }
        if (this.t >= this.wait) {
          this.ammo = r.ammo;
          this.enter(s ? 'hide' : this.sees ? 'skirmish' : 'toCover');
          this.wait = rnd(0.2, 0.9);
        }
        break;
      }

      case 'skirmish': {
        // no usable cover: keep moving sideways, stop to shoot
        this.strafeT -= dt;
        if (this.strafeT <= 0) { this.strafeT = rnd(0.9, 2.3); this.strafe = -this.strafe; this.moveNow = Math.random() < 0.7; }
        const dx = thr.x - e.pos.x, dz = thr.z - e.pos.z, d = Math.hypot(dx, dz) || 1;
        const fwd = d > r.range[1] + 2 ? 1 : d < r.range[1] - 2 ? -0.8 : 0;
        if (this.moveNow) {
          const sx = (-dz / d) * this.strafe, sz = (dx / d) * this.strafe;
          I.vx = (sx * 0.85 + (dx / d) * fwd * 0.6) * r.jog * 0.8;
          I.vz = (sz * 0.85 + (dz / d) * fwd * 0.6) * r.jog * 0.8;
        } else I.crouch = 0.7;
        if (this.ammo <= 0) { this.startReload(); break; }
        if (this.sees && this.t > 0.3 && sq.requestFire(this)) {
          if (this.burstsLeft <= 0 && this.burstLeft <= 0) this.burstsLeft = 1;
          this.shoot(dt, I);
          if (this.burstsLeft <= 0 && this.burstLeft <= 0 && this.shotT > 0.3) sq.releaseFire(this);
        }
        this.repath -= dt;
        if (this.repath <= 0) {
          this.repath = 2.5;
          if (this.pickCover('normal')) { sq.releaseFire(this); this.enter('toCover'); }
          else if (!this.fresh) { sq.releaseFire(this); this.enter(this.duty === 'push' ? 'push' : 'overwatch'); this.path = null; }
        }
        break;
      }

      case 'rush': {
        // close the distance and shoot from the shoulder
        this.repath -= dt;
        if (this.repath <= 0 || !this.path) {
          this.repath = 0.45;
          const dx = e.pos.x - thr.x, dz = e.pos.z - thr.z, d = Math.hypot(dx, dz) || 1;
          const stop = this.kind === 'shotgun' ? 2.6 : 4;
          this.goTo(thr.x + (dx / d) * stop, thr.z + (dz / d) * stop, null, this.suspect.y - EYE);
        }
        const close = dist < (this.kind === 'shotgun' ? 3.4 : 5);
        const speed = this.sees && dist < r.range[2] ? r.jog : r.sprint;
        if (!close || !this.sees) this.follow(speed, I, dt);
        else {
          // circle a little so we are not a static target
          this.strafeT -= dt;
          if (this.strafeT <= 0) { this.strafeT = rnd(0.7, 1.6); this.strafe = -this.strafe; }
          const dx = thr.x - e.pos.x, dz = thr.z - e.pos.z, d = Math.hypot(dx, dz) || 1;
          I.vx = (-dz / d) * this.strafe * 1.5; I.vz = (dx / d) * this.strafe * 1.5;
        }
        I.sprint = speed > r.jog && !this.sees;
        if (I.sprint) I.ready = 0;
        if (this.ammo <= 0) { if (!this.pickCover('near')) this.startReload(); else this.enter('toCover'); break; }
        if (this.sees && dist < r.range[2] && sq.requestFire(this)) {
          if (this.burstsLeft <= 0 && this.burstLeft <= 0) this.burstsLeft = 1;
          this.shoot(dt, I);
        } else sq.releaseFire(this);
        if (this.t > 7 || (e.hp < 40 && Math.random() < dt * 0.8) || !this.fresh) {
          sq.releaseFire(this);
          if (!this.fresh && sq.requestPush(this)) { this.duty = 'push'; this.enter('push'); this.path = null; }
          else this.enter('toCover');
        }
        break;
      }

      case 'flee': {
        // unarmed with nowhere to hide: back away from the trouble
        const dx = e.pos.x - thr.x, dz = e.pos.z - thr.z, d = Math.hypot(dx, dz) || 1;
        I.vx = (dx / d) * 3.2; I.vz = (dz / d) * 3.2;
        I.ready = 0; I.sprint = true;
        I.aim.set(e.pos.x + I.vx, py + 1.4, e.pos.z + I.vz);
        this.repath -= dt;
        if (this.repath <= 0) { this.repath = 1.5; if (this.pickCover('retreat')) this.enter('toCover'); }
        break;
      }

      default:
        // (a state left over from being stunned)
        this.enter(this.mode >= SEARCHING ? 'toCover' : 'return');
    }
  }

  // the last doorway a path goes through before its end (where a pusher will come in)
  lastDoorOn(path) {
    const house = this.squad.house;
    if (!house || !path || !house.doors) return null;
    let found = null;
    let px = this.e.pos.x, pz = this.e.pos.z;
    for (const w of path) {
      const lx = w.x - px, lz = w.z - pz, ll = lx * lx + lz * lz || 1;
      for (const d of house.doors) {
        if (d.y !== undefined && w.y !== undefined && Math.abs(d.y - w.y) > 1.4) continue;
        const t = clamp(((d.x - px) * lx + (d.z - pz) * lz) / ll, 0, 1);
        if (Math.hypot(px + lx * t - d.x, pz + lz * t - d.z) < 0.8) found = d;
      }
      px = w.x; pz = w.z;
    }
    return found;
  }

  // a holder who has waited long enough goes looking, if nobody else is
  maybePush(dt) {
    if (this.duty !== 'hold' || this.unarmed || this.fresh || this.sees) return false;
    if (this.holdT < 16 + (1 - this.aggression) * 40) return false;
    if (Math.random() > dt * 0.25) return false;
    if (!this.squad.requestPush(this)) { this.holdT *= 0.6; return false; }
    this.duty = 'push';
    this.holdT = 0;
    this.searches = 0;
    this.release();
    this.enter('push');
    this.path = null;
    return true;
  }

  // the room to look in next: next door to here, not looked at lately, not where a mate is headed
  nextRoom(here) {
    const sq = this.squad;
    if (!here || !here.neighbors || !here.neighbors.length) return null;
    let best = null, bs = -Infinity;
    for (const nb of here.neighbors) {
      const room = sq.room(nb);
      if (!room) continue;
      let s = Math.min(sq.time - (sq.checked.get(room.id) ?? -1e9), 90) + Math.random() * 25;
      if (room.outdoor && !here.outdoor) s -= 30; // the building before the garden
      for (const o of sq.pushers) {
        if (o !== this && o.e.alive && this.roomOf(o.suspect.x, o.suspect.z, o.suspect.y - EYE) === room) s -= 40;
      }
      if (s > bs) { bs = s; best = room; }
    }
    return best;
  }

  // looked, found nobody: check somewhere else or settle down where they are
  afterSearch() {
    const sq = this.squad, e = this.e, p = e.pos;
    this.searches++;
    const here = this.roomOf(p.x, p.z, p.y);
    if (here) sq.checked.set(here.id, sq.time);
    if (Math.hypot(this.suspect.x - p.x, this.suspect.z - p.z) < 5) {
      // the place they came to look at, seen from its doorway
      const there = this.roomOf(this.suspect.x, this.suspect.z, this.suspect.y - EYE);
      if (there && there !== here) sq.checked.set(there.id, sq.time);
    }
    const limit = 2 + Math.round(this.aggression * 2) + (sq.alarm ? 1 : 0);
    if (this.duty === 'push' && !this.unarmed && this.searches <= limit) {
      // next place: a neighbouring room, or just somewhere near
      let x, z, y = p.y;
      const room = this.nextRoom(here);
      if (room) {
        x = (room.cx ?? (room.x0 + room.x1) / 2) + rnd(-1, 1);
        z = (room.cz ?? (room.z0 + room.z1) / 2) + rnd(-1, 1);
        if (room.outdoor) {
          // a yard is too big to stand in the middle of: a few steps out from here
          const dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz) || 1, rr = Math.min(d, rnd(5, 9));
          x = p.x + (dx / d) * rr; z = p.z + (dz / d) * rr;
        }
        if (typeof room.y === 'number') y = room.y;
      } else {
        const a = Math.random() * Math.PI * 2, rr = rnd(3, 7);
        x = p.x + Math.cos(a) * rr; z = p.z + Math.sin(a) * rr;
      }
      this.suspect.set(x, y + EYE, z);
      this.guess = true;
      this.conf = Math.min(this.conf, 0.15);
      this.infoT = sq.time;
      this.enter('push');
      this.path = null;
      return;
    }
    // done looking: hold here and let someone else have a go
    this.searches = 0;
    sq.releasePush(this);
    this.duty = 'hold';
    this.holdT = 0;
    this.hops = 0;
    this.pickWatch();
    this.release();
    this.enter('toCover');
  }

  startReloadFromPeek() {
    this.squad.releaseFire(this);
    this.startReload();
  }

  /** Kept for callers that only know "be alarmed about this place" (explosions, tests). */
  alert(pos, why) {
    if (this.squad.blind) return;
    if (why === 'sight') { this.aware = 1; this.sees = true; this.spot(); return; }
    if (why === 'hit' || why === 'nearmiss') {
      this.engagedAt = this.squad.time;
      if (!this.sees && !this.fresh) this.setSuspect(pos, 2, 0.45);
      this.fight(why);
      return;
    }
    this.search(pos, why, { blur: 1, conf: 0.5, rank: 0 });
  }
}
