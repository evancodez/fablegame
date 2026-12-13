// What a guard can see and hear: the numbers behind the awareness model in ai.js.
//
// Sight is a rate: awareness (0..1) fills while some of the player is in view and drains when it
// is not. How fast depends on distance, where in the field of view, how much of the body shows,
// how well lit it is, posture, movement and how wound up the guard already is. Sound is a reach in
// metres that walls, floors and closed doors cut down, with a second chance round through an open
// doorway. Nothing in here keeps state about a particular guard.
import * as THREE from 'three';

const V3 = THREE.Vector3;
const clamp = THREE.MathUtils.clamp;
const _d = new V3(), _c = new V3(), _p = new V3(), _l = new V3();

export const UNAWARE = 0, SUSPICIOUS = 1, SEARCHING = 2, COMBAT = 3;
export const TIERS = ['unaware', 'suspicious', 'searching', 'combat'];

// how far a sound carries in the open (metres); every wall in the way cuts it down
export const LOUD = {
  voice: 15, // a shout
  call: 7, // somebody speaking up ("who's there?", a radio call)
  pain: 11,
  impact: 7, // a round hitting something
  clatter: 9, // something thrown landing
  body: 5,
  step: 8.5, // running flat out (see STEP for the rest)
  door: 7,
  glass: 16,
  blast: 70,
  gunfire: 62,
};

// the player's feet: reach in metres by gait, footfalls per second, and what the floor does to it
export const STEP = {
  run: 8.5, walk: 3.8, slow: 2.0, sneak: 0.85, land: 5,
  floor: { carpet: 0.6, grass: 0.7, wood: 1, tile: 1.12, concrete: 1.05, gravel: 1.3 },
};

// fraction of a sound that gets through
export const MUFFLE = { wall: 0.55, door: 0.7, slab: 0.5, glass: 0.9, thing: 0.9, doorway: 0.85 };

export const SIGHT = {
  // seconds for a relaxed guard looking straight at a standing, still, well lit, fully exposed
  // person to make them out: T = a + b d + c d^2  (1.3 s at 4 m, 4.8 s at 12 m, 11 s at 20 m)
  a: 0.5, b: 0.12, c: 0.02,
  tier: [1, 1.3, 1.9, 3.2], // how much faster each tier picks things up
  notice: [26, 30, 42, 60], // beyond this effective distance nothing registers at all
  identify: [22, 26, 34, 48], // beyond this there is something there but no telling what
  vague: 0.6, // awareness stops here when they cannot tell what it is
  suspect: 0.42, // awareness at which a relaxed guard stops and looks
  falloff: 0.6, // exponent: how strongly poor visibility shortens the distances
  through: 0.65, // looking into or out of the building (windows, doorways)
  touch: 0.9, // metres: bumping into somebody
  decay: [0.3, 0.15, 0.12, 0.1], // awareness lost per second once out of sight ...
  grace: [0.6, 0.8, 1.0, 1.5], // ... after this long
  floor: [0, 0, 0, 0.35], // in a fight they stay primed
};

/** Seconds of looking needed at an (effective) distance. */
export const detectTime = (d) => SIGHT.a + SIGHT.b * d + SIGHT.c * d * d;

/**
 * How easy somebody is to see: 1 = standing still in good light in full view.
 * light 0..1, exposure 0..1 (how much of the body shows), crouch 0..1, speed m/s,
 * torch: 0, or how squarely their weapon light is pointed this way (1 side on .. 1.6 in the face).
 */
export function visibility(light, exposure, crouch, speed, torch) {
  const lf = torch > 0 ? torch : clamp(0.2 + light, 0.2, 1);
  return lf * exposure * (1 - 0.4 * crouch) * (1 + 0.5 * clamp(speed / 5.5, 0, 1));
}

/**
 * How much of what is there registers, by where it sits in the field of view.
 * dot: cosine of the horizontal angle off the nose, elev: elevation angle (radians),
 * speed: how fast the thing moves (the corner of the eye only catches movement),
 * wide: somebody looking for trouble sweeps a wider arc.
 */
export function coneFactor(dot, elev, speed, wide) {
  const a = (Math.acos(clamp(dot, -1, 1)) * 57.2958) / (wide ? 1.3 : 1);
  let f;
  if (a <= 32) f = 1;
  else if (a <= 62) f = 1 - (0.45 * (a - 32)) / 30;
  else if (a <= 100) f = (0.55 - (0.43 * (a - 62)) / 38) * (wide ? 1 : 0.4 + 0.6 * clamp(speed / 3, 0, 1));
  else return 0;
  const el = Math.abs(elev) * 57.2958;
  if (el > 35) f *= clamp(1 - (el - 35) / 35, 0.2, 1);
  return f;
}

/** Fraction of a sound's reach that survives the solid things on the straight line between two points. */
export function muffle(props, a, b) {
  if (!props) return 1;
  _d.subVectors(b, a);
  const dist = _d.length();
  if (dist < 0.3) return 1;
  let k = 1, t0 = 0, last = null, slabT = -9;
  for (let i = 0; i < 6; i++) {
    _c.copy(a).addScaledVector(_d, t0 / dist);
    const hit = props.raycast(_c, _d, dist - t0, last ? { exclude: last } : undefined);
    if (!hit) break;
    const p = hit.prop, tHit = t0 + hit.t;
    let f;
    if (p.data && p.data.door) f = MUFFLE.door; // a leaf that is shut, or nearly
    else if (p.seeThrough) f = MUFFLE.glass;
    else if (p.kind === 'ceiling' || p.kind === 'floor' || p.kind === 'slab' || (Math.abs(hit.normal.y) > 0.7 && !p.dynamic && Math.max(p.hx || 0, p.hz || 0) > 1.5)) {
      // between storeys: the ceiling below and the floor above count once
      f = tHit - slabT < 0.8 ? 1 : MUFFLE.slab;
      slabT = tHit;
    } else if ((p.height || 1) > 1.9 && !p.dynamic) f = MUFFLE.wall;
    else f = MUFFLE.thing;
    k *= f;
    t0 = tHit + 0.06;
    last = p;
    if (t0 >= dist - 0.05 || k < 0.02) break;
  }
  return k;
}

const isOpen = (d) => d.kind === 'open' || d.broken || (d.isOpen ? d.isOpen() && (d.openAmount ?? 1) > 0.5 : (d.openAmount ?? 0) > 0.5);

/** Sound and light around the map, for a squad. */
export class Senses {
  constructor(squad) {
    this.sq = squad;
    this.k = 1; // muffling found by the last audibility() call (1 = clear air)
    this._doors = []; // open doorways of the room a sound started in
    this._doorMap = null;
    this._doorMapFor = null;
    this._lampPos = new Map();
  }

  _door(house, ref) {
    if (ref && typeof ref === 'object') return ref;
    if (this._doorMapFor !== house || this._doorMapN !== house.doors.length) {
      this._doorMapFor = house;
      this._doorMapN = house.doors.length;
      this._doorMap = new Map(house.doors.map((d) => [d.id, d]));
    }
    return this._doorMap.get(ref) || null;
  }

  /** Call once per sound, before audibility(): finds the open doorways it can leave its room by. */
  begin(src, loud) {
    const out = this._doors;
    out.length = 0;
    const house = this.sq.house;
    if (!house || !house.roomAt || !house.doors || loud > 40) return; // gunfire goes through everything anyway
    const room = house.roomAt(src.x, src.z, this.sq.floorUnder(src.x, src.z, src.y));
    if (!room || !room.doors) return;
    for (const ref of room.doors) {
      const d = this._door(house, ref);
      if (!d || !isOpen(d)) continue;
      const dy = (d.y ?? 0) + 1.3;
      if (Math.hypot(d.x - src.x, dy - src.y, d.z - src.z) > loud) continue;
      out.push(d);
      if (out.length >= 6) break;
    }
  }

  /**
   * How well a sound with a reach of `loud` metres made at `src` is heard at `ear`:
   * >= 1 clearly, >= 0.67 only just. Sets this.k to the fraction that came through.
   */
  audibility(src, ear, loud, dist) {
    const props = this.sq.tac.props;
    let k = muffle(props, src, ear);
    let a = (loud * k) / Math.max(dist, 0.5);
    if (a < 1 && k < 0.8) {
      // round the corner: out through an open doorway of the room it was made in
      for (const d of this._doors) {
        _p.set(d.x, (d.y ?? 0) + 1.3, d.z);
        const d1 = _p.distanceTo(src), d2 = _p.distanceTo(ear);
        const best = (loud * MUFFLE.doorway) / Math.max(d1 + d2, 0.5);
        if (best <= a) continue;
        // start a step past the opening so the frame itself is not in the way
        if (d2 > 0.6) _p.addScaledVector(_l.subVectors(ear, _p), 0.35 / d2);
        const k2 = MUFFLE.doorway * muffle(props, _p, ear);
        const a2 = (loud * k2) / Math.max(d1 + d2, 0.5);
        if (a2 > a) { a = a2; k = k2; }
      }
    }
    this.k = k;
    return a;
  }

  /**
   * Stand-in for squad.lightAt until the game provides one: 0 (dark) .. 1 (daylight or under a
   * lamp) at a floor position, from the map's daylight and the lamps that are switched on.
   */
  estimateLight(pos) {
    const sq = this.sq, house = sq.house;
    if (!house) return 1;
    const y = pos.y || 0;
    const preset = house.env && house.env.preset;
    const sky = preset === 'night' ? 0.06 : preset === 'dusk' ? 0.4 : 1;
    let L = house.daylightAt ? clamp(house.daylightAt(pos.x, pos.z, y) * 1.3, 0, 1) * sky : sky;
    if (L > 0.95 || !house.lights) return L;
    const room = house.roomAt ? house.roomAt(pos.x, pos.z, y) : null;
    _p.set(pos.x, y + 1.0, pos.z);
    for (const l of house.lights) {
      if (!l.on || l.broken || !l.light || !(l.light.intensity > 0)) continue;
      let lp = this._lampPos.get(l);
      if (!lp) {
        lp = new V3();
        l.light.getWorldPosition(lp);
        this._lampPos.set(l, lp);
      }
      const reach = l.light.distance || 8;
      const d = lp.distanceTo(_p);
      if (d > reach) continue;
      const s = clamp(0.3 + 1.2 * (1 - d / reach), 0, 1) * clamp(l.light.intensity / 6, 0.55, 1.1);
      if (s <= L) continue;
      const same = room && (l.room === room.id || l.room === room);
      if (!same) {
        _l.copy(lp);
        _l.y -= 0.2;
        if (!sq.tac.los(_l, _p)) continue;
      }
      L = Math.min(1, s);
    }
    return L;
  }
}
