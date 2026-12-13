// The job: one map (the house, the depot, ...), built and furnished, everything in it that can
// break wired to the things that break it, doors the player can work, the light people stand in,
// and the bookkeeping for a fresh attempt.
import * as THREE from 'three';
import { House } from './house.js';
import { Destruction } from './destruct.js';
import * as Furniture from './furniture.js';
import { LOUD } from './ai.js';

const V3 = THREE.Vector3;
const lerp = THREE.MathUtils.lerp, clamp = THREE.MathUtils.clamp;
const _cp = new V3(), _lp = new V3();

export const LOT_HALF = 26; // metres from the middle of the lot to the edge of what is simulated
export const NAV_CELL = 0.25;

/** What can be played. `load` brings the code in only when the map is first chosen. */
export const MAPS = [
  {
    id: 'house', name: 'THE HOUSE', blurb: 'Two storeys in daylight. Clear every room.', stairSurface: 'wood',
    load: async () => ({ Map: House, furnish: Furniture.furnish }),
  },
  {
    id: 'depot', name: 'THE DEPOT', blurb: 'A freight yard after dark. Lamps, long sight lines, a mezzanine.', stairSurface: 'metal',
    load: async () => {
      const [D, F] = await Promise.all([import('./depot.js'), import('./depotfurnish.js')]);
      return { Map: D.Depot, furnish: F.furnishDepot };
    },
  },
];

// how much of the sky's light is left under each time of day (what a watcher can make out by it)
const SKY_LIGHT = { day: 1, dusk: 0.4, night: 0.09 };

export class Mission {
  constructor({ gfx, physics, RAPIER, props, surfaceFx, fx, audio }) {
    this.gfx = gfx;
    this.props = props;
    this.surfaceFx = surfaceFx;
    this.audio = audio;
    this.fx = fx;
    this.ctx = { gfx, physics, RAPIER, props, surfaceFx };
    this.maps = new Map(); // id -> { map, furnish }
    this.mapId = 'house';
    this.maps.set('house', { map: new House(this.ctx), furnish: Furniture.furnish });
    this.house = this.maps.get('house').map; // the map being played (a House, a Depot, ...)
    this.destruction = new Destruction({ gfx, physics, RAPIER, props, fx, audio, surfaceFx });
    this.seed = 1;
    this.furn = null;
    this.door = null; // the door the player could work right now
    this.indoor = 0;
    this.maxLights = 8; // room lights that shine at once (see _lightBudget)
    this.fadeSlots = 2; // more that may be on their way in or out
    this.playerLight = null; // { on, pos, dir, range } the weapon light, kept up to date by the game
    this.skyLight = 1;
    this.onMap = null; // (map) => void, after a different map has been built
    this._lamps = [];
    this.base = {
      env: gfx.scene.environmentIntensity ?? 1,
      hemi: gfx.hemi ? gfx.hemi.intensity : 0,
      exposure: gfx.exposure ?? 0.8,
    };
  }

  get map() { return this.house; }

  /** Everything from nothing. Call before the tactical grid is (re)built. */
  build(seed = this.seed) {
    this.seed = seed;
    const { house, props, destruction } = this;
    const entry = this.maps.get(this.mapId);
    // everything goes: the map only takes out what it put in, the furniture nothing at all
    props.clear();
    if (destruction.clear) destruction.clear();
    house.build(seed);
    this.furn = entry.furnish ? entry.furnish(house, props, { seed, destruction }) : null;
    props.settle();
    this.door = null;
    this._lbT = 0;
    this._lamps.length = 0;
    this._lampT = 0;
    this._env();
    return this;
  }

  /** Switch to another map (builds it). Resolves to the map object. */
  async setMap(id, seed = this.seed) {
    const def = MAPS.find((m) => m.id === id);
    if (!def) throw new Error('no such map: ' + id);
    if (id === this.mapId) return this.house;
    if (!this.maps.has(id)) {
      const { Map: Cls, furnish } = await def.load();
      this.maps.set(id, { map: new Cls(this.ctx), furnish });
    }
    // put the old one away: its props, its own bodies and meshes, its lamps
    const old = this.house;
    this.props.clear();
    if (this.destruction.clear) this.destruction.clear();
    if (old.clear) old.clear();
    else if (old._clear) old._clear();
    if (old.group) old.group.visible = false;
    this.mapId = id;
    this.house = this.maps.get(id).map;
    if (this.house.group) this.house.group.visible = true;
    this.build(seed);
    this._wire();
    if (this.onMap) this.onMap(this.house);
    return this.house;
  }

  // time of day: the renderer's sun, sky and fog follow the map
  _env() {
    const gfx = this.gfx;
    const def = MAPS.find((m) => m.id === this.mapId);
    this.stairSurface = (def && def.stairSurface) || 'wood';
    const preset = (this.house.env && this.house.env.preset) || 'day';
    this.skyLight = SKY_LIGHT[preset] ?? 1;
    if (gfx.setEnv) {
      gfx.setEnv(preset);
      this.base.env = gfx.envBase ?? gfx.scene.environmentIntensity ?? 1;
      this.base.hemi = gfx.hemiBase ?? (gfx.hemi ? gfx.hemi.intensity : 0);
      this.base.exposure = gfx.exposureBase ?? gfx.exposure ?? 0.8;
    }
  }

  /** Height of the floor under feet near height y, from the map ((x, z, y) => metres), or null on a flat map. */
  heightFn() {
    const m = this.house;
    if (!m.floorAt || !m.levels) return null;
    const s = m.playerStart || { x: 0, z: 0 };
    if (typeof m.floorAt(s.x, s.z, 0) !== 'number') return null;
    return (x, z, y) => m.floorAt(x, z, y);
  }

  // the parts of connect() that depend on which map is being played
  _wire() {
    const { house, ballistics, enemies, player, tac } = this;
    if (!ballistics) return;
    enemies.squad.house = house;
    enemies.squad.lightAt = (p) => this.lightAt(p);
    const h = this.heightFn();
    enemies.floorAt = h;
    if (player) player.groundAt = h;
    if (tac && tac.setMap) tac.setMap(h ? house : null);
    // what the floor is made of, for the marks and the sound a round makes in it
    ballistics.floorAt = house.surfaceAt || (house.floorAt && !h) ? (x, z, y) => this.surfaceAt(x, z, y) : null;
    ballistics.groundAt = h;
    enemies.surfaceAt = ballistics.floorAt;
    // doors that move by themselves (roller doors) stop for anybody standing under them
    house.isOccupied = (x, z, r = 0.6) => {
      if (player && Math.hypot(player.pos.x - x, player.pos.z - z) < r + 0.35) return true;
      for (const e of enemies.enemies) if (e.state === 'alive' && Math.hypot(e.pos.x - x, e.pos.z - z) < r + 0.35) return true;
      return false;
    };
  }

  /**
   * What a foot or a round lands on at (x, z) near height y: 'wood' | 'tile' | 'carpet' | 'concrete' |
   * 'grass' | 'gravel' | 'metal' ... Part of the way up a flight it is the stair itself.
   */
  surfaceAt(x, z, y = 0) {
    const house = this.house;
    if (!house) return null;
    if (house.stairs && house.levels) {
      for (const st of house.stairs) {
        const r = st.rect;
        if (!r || x < r.x0 || x > r.x1 || z < r.z0 || z > r.z1) continue;
        const lo = house.levels[st.lower] ?? 0, hi = house.levels[st.upper] ?? lo + 3;
        if (y > lo + 0.1 && y < hi - 0.1) return st.surface || this.stairSurface || 'wood';
      }
    }
    if (house.surfaceAt) return house.surfaceAt(x, z, y);
    const f = house.floorAt ? house.floorAt(x, z, y) : null;
    return typeof f === 'string' ? f : null;
  }

  /** Hook the level up to the rest of the game once those exist. */
  connect({ ballistics, enemies, player, tac, onBlast }) {
    this.ballistics = ballistics;
    this.enemies = enemies;
    this.player = player;
    this.tac = tac;
    const { destruction } = this;
    const squad = enemies.squad;
    this._wire();
    ballistics.onPropHit = (prop, info, shooter) => {
      if (prop.removed) return;
      const bm = prop.data && prop.data.breakable ? prop.data.breakable.material : null;
      const glass = bm === 'glass' || prop.kind === 'pane' || prop.surfaceType === 'glass';
      const r = destruction.onBullet(prop, info);
      if (r && r.destroyed) {
        squad.noise(info.point, glass ? LOUD.glass : LOUD.impact * 1.5, glass ? 'glass' : 'impact', shooter ? shooter.brain : null);
      }
    };
    ballistics.onImpact = (point, shooter) => {
      if (!shooter) squad.noise(point, LOUD.impact, 'impact');
    };
    destruction.onExplosion = (pos, radius, power) => {
      enemies.blast(pos, radius, power);
      squad.noise(pos, LOUD.blast, 'blast');
      if (onBlast) onBlast(pos, radius, power);
    };
  }

  // ---- lamps ----------------------------------------------------------------------------------
  // every lamp of the map and its furniture, with where it is and whether it shines
  _lampList() {
    const L = this._lamps;
    L.length = 0;
    const map = this.house;
    for (const h of map.lights || []) {
      if (!h || !h.light) continue;
      h.light.getWorldPosition(_lp);
      L.push({ light: h.light, h, x: _lp.x, y: _lp.y, z: _lp.z, room: h.room ?? null });
    }
    if (this.furn && this.furn.lamps) {
      for (const l of this.furn.lamps) {
        if (!l || !l.light || !l.light.parent) continue;
        l.light.getWorldPosition(_lp);
        L.push({ light: l.light, h: l, x: _lp.x, y: _lp.y, z: _lp.z, room: l.room ?? null });
      }
    }
    return L;
  }

  static _lit(e) {
    const h = e.h, u = e.light.userData;
    if (h.broken || h.on === false || !e.light.parent) return false;
    return (u.base ?? e.light.intensity) > 0;
  }

  /**
   * How well lit is this spot, 0 (pitch dark) .. 1 (daylight, or right under a lamp)? What a
   * watcher needs to make somebody out: sky light that gets there, lamps that are on, and the
   * player's own weapon light when it points that way.
   */
  lightAt(pos) {
    const map = this.house, y = pos.y ?? 0;
    let v = this.skyLight * (map.daylightAt ? map.daylightAt(pos.x, pos.z, y) : 1);
    if (v >= 1) return 1;
    const room = map.roomAt ? map.roomAt(pos.x, pos.z, y) : null;
    const rid = room ? room.id : null;
    const lamps = this._lamps.length ? this._lamps : this._lampList();
    for (const e of lamps) {
      if (!Mission._lit(e)) continue;
      const dy = e.y - y;
      if (dy < -0.6 || dy > 3.4) continue; // lamps of another storey
      const dx = e.x - pos.x, dz = e.z - pos.z;
      const range = Math.min(e.light.distance || 8, 9);
      const d2 = dx * dx + dz * dz + dy * dy * 0.4;
      if (d2 > range * range) continue;
      const k = 1 - Math.sqrt(d2) / range;
      // a lamp in the next room only reaches through the doorway
      const through = e.room != null && rid != null && e.room !== rid && d2 > 6 ? 0.3 : 1;
      v += 1.5 * k * k * through;
      if (v >= 1) return 1;
    }
    const pl = this.playerLight;
    if (pl && pl.on) {
      const dx = pos.x - pl.pos.x, dy = (pos.y ?? 0) + 1 - pl.pos.y, dz = pos.z - pl.pos.z;
      const d = Math.hypot(dx, dy, dz), range = pl.range || 16;
      if (d < range && d > 0.3) {
        const c = (dx * pl.dir.x + dy * pl.dir.y + dz * pl.dir.z) / d;
        if (c > 0.88) v += (1 - d / range) * 1.2 * clamp((c - 0.88) / 0.08, 0, 1);
      }
    }
    return clamp(v, 0, 1);
  }

  // Every lamp is a point light that every pixel on screen has to evaluate, so only the few that
  // matter to the view shine. Which ones is a matter of where the camera is, never of where it
  // points (a lamp behind you lights the wall in front of you), and a lamp joining or leaving
  // the set fades over a third of a second rather than switching. The number of lights the
  // renderer sees stays constant, so no shader is ever rebuilt when the set changes.
  _lightBudget(dt) {
    this._lampT = (this._lampT ?? 0) - dt;
    if (this._lampT <= 0 || !this._lamps.length) {
      this._lampT = 0.5;
      this._lampList();
    }
    const L = this._lamps;
    if (!L.length) return;
    // what the lamps' owners (the map, a broken bulb, a flicker) last set, apart from our fade
    for (const e of L) {
      const l = e.light, u = l.userData;
      if (u.gain === undefined) { u.gain = 0; u.base = l.intensity; u.applied = l.intensity; }
      else if (l.intensity !== u.applied) u.base = l.intensity;
    }
    this._lbT = (this._lbT ?? 0) - dt;
    if (this._lbT <= 0) {
      this._lbT = 0.25;
      this.gfx.camera.getWorldPosition(_cp);
      const map = this.house;
      const room = map.roomAt ? map.roomAt(_cp.x, _cp.z, Math.max(0, _cp.y - 1.4)) : null;
      const rid = room ? room.id : null;
      const near = room && room.neighbors ? room.neighbors : null;
      for (const e of L) {
        const dx = e.x - _cp.x, dy = e.y - _cp.y, dz = e.z - _cp.z;
        const d = Math.hypot(dx, dz);
        let score = Math.max(0, d - (e.light.distance || 8) * 0.5);
        if (dy < -1.9 || dy > 2.6) score += 7; // another storey: the floor between hides it
        if (rid != null && e.room != null && e.room !== rid) score += near && near.includes && near.includes(e.room) ? 1.2 : 3;
        if (!Mission._lit(e)) score += 1000; // dead and switched-off lamps only make up the number
        if (e.light.userData.want) score = score * 0.7 - 0.6; // no flip-flopping at the margin
        e.score = score;
      }
      const order = L.slice().sort((a, b) => a.score - b.score);
      const K = Math.min(this.maxLights, order.length);
      for (let i = 0; i < order.length; i++) order[i].light.userData.want = i < K;
    }
    // fades, and which lights the renderer is given: always the same number
    const total = Math.min(L.length, this.maxLights + this.fadeSlots);
    let shown = 0;
    const step = dt / 0.35;
    for (const e of L) {
      const u = e.light.userData;
      u.gain = clamp(u.gain + (u.want ? step : -step), 0, 1);
    }
    // wanted first, then the ones fading out (nearest to done last), then fillers
    const vis = L.slice().sort((a, b) => (b.light.userData.want ? 2 : b.light.userData.gain) - (a.light.userData.want ? 2 : a.light.userData.gain));
    for (const e of vis) {
      const l = e.light, u = l.userData;
      const on = shown < total;
      if (on) shown++;
      else if (!u.want) u.gain = 0; // no slot left to fade in: cut
      if (l.visible !== on) l.visible = on;
      // (never exactly zero while shown: a change made by the lamp's owner must stay detectable)
      u.applied = on ? u.base * Math.max(u.gain, 1e-4) : u.base;
      if (l.intensity !== u.applied) l.intensity = u.applied;
      u.budgeted = true;
    }
  }

  /** Per frame. Returns the door within reach (or null). */
  update(dt, cameraPos) {
    const { house, destruction, player, gfx } = this;
    house.update(dt, cameraPos);
    destruction.update(dt);
    this._lightBudget(dt);

    // light: under a roof the sky stops filling everything in (the map knows how much daylight
    // reaches each spot; its own materials are lit from that whatever is done here)
    this.indoor = house.indoor ?? 0;
    gfx.indoor = this.indoor;
    // (the dimming is one value for the whole scene, taken at the camera: kept shallow, or things out
    // in the yard go dark when seen from inside and the picture pumps on the way through a door)
    const amb = lerp(1, clamp(house.ambient ?? 1, 0.04, 1), 0.5);
    gfx.scene.environmentIntensity = this.base.env * amb;
    if (gfx.hemi) gfx.hemi.intensity = this.base.hemi * amb;
    // eyes open up indoors (by day; at night they are already wide open)
    // indoors by day the eye opens a little; at night a lit room is far brighter than the yard, so it closes
    gfx.exposure = lerp(this.base.exposure, this.base.exposure * lerp(0.74, 1.15, Math.sqrt(this.skyLight)), this.indoor);

    // the door in front of the player
    let best = null, bs = 0.35;
    if (player) {
      const fx = -Math.sin(player.yaw), fz = -Math.cos(player.yaw);
      for (const d of house.doors) {
        if (d.broken || Math.abs((d.y ?? 0) - player.pos.y) > 1.5) continue; // (or a door on another storey)
        if (d.kind === 'garage' && d.toggle) {
          // a roller door: worked from either side, anywhere along its width
          const tx = -(d.nz ?? 0), tz = d.nx ?? 1; // along the opening
          const rx = player.pos.x - d.x, rz = player.pos.z - d.z;
          const along = clamp(rx * tx + rz * tz, -(d.width ?? 3) / 2, (d.width ?? 3) / 2);
          const dx = d.x + tx * along - player.pos.x, dz = d.z + tz * along - player.pos.z;
          const dist = Math.hypot(dx, dz);
          if (dist > 2.2) continue;
          const facing = dist < 0.5 ? 1 : (dx * fx + dz * fz) / dist;
          const s = facing - dist * 0.18 - 0.1;
          if (s > bs) { bs = s; best = d; }
          continue;
        }
        if (d.kind !== 'door' || !d.leaf) continue;
        // the leaf swings, so measure to the nearer of the opening and the leaf itself
        let dx = d.x - player.pos.x, dz = d.z - player.pos.z;
        let dist = Math.hypot(dx, dz);
        const leaf = d.leaf && d.leaf._fp;
        if (leaf) {
          const lx = leaf.x - player.pos.x, lz = leaf.z - player.pos.z, ld = Math.hypot(lx, lz);
          if (ld < dist) { dx = lx; dz = lz; dist = ld; }
        }
        if (dist > 2.1) continue;
        const facing = dist < 0.5 ? 1 : (dx * fx + dz * fz) / dist;
        const s = facing - dist * 0.18;
        if (s > bs) { bs = s; best = d; }
      }
    }
    this.door = best;
    return best;
  }

  /** Work the door in reach. Returns 'open' | 'close' | null. */
  interact() {
    const d = this.door;
    if (!d) return null;
    const wasOpen = this.doorIsOpen(d);
    d.toggle(this.player.pos);
    // a roller door rattles the whole building; a hinged one is heard next door
    if (this.enemies) this.enemies.squad.noise(d, d.kind === 'garage' ? LOUD.door * 2.2 : LOUD.door, 'door');
    return wasOpen ? 'close' : 'open';
  }

  doorIsOpen(d) {
    // (a roller door answers for itself: one left half-way up counts as shut, and the next pull raises it)
    if (d.isOpen) return d.isOpen();
    if (d.kind === 'garage' && d.state) return d.state !== 'closed';
    return (d.openAmount ?? 0) > 0.5;
  }
}
