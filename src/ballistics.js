// One bullet through the world: bodies, props (with penetration), the player and the floor, in the
// order they lie along the path. Used for the player's rounds and for everybody else's.
import * as THREE from 'three';

const V3 = THREE.Vector3;
const _o = new V3(), _p = new V3(), _n = new V3(), _imp = new V3();
const HIT_SOUND = {
  wood: 'hitWood', metal: 'hitMetal', sand: 'hitSand', rubber: 'hitSand', concrete: 'hitConcrete',
  // finer indoor surfaces (sounds registered by destructaudio.js)
  glass: 'hitGlass', fabric: 'hitFabric', ceramic: 'hitCeramic', plastic: 'hitPlastic', cardboard: 'hitCardboard', plaster: 'hitConcrete', brick: 'hitConcrete', leaf: 'hitFabric',
};

export class Ballistics {
  constructor({ props, enemies, fx, blood, audio, camera }) {
    this.props = props;
    this.enemies = enemies;
    this.fx = fx;
    this.blood = blood;
    this.audio = audio;
    this.camera = camera;
    this.playerTest = null; // (origin, dir, maxT) => { t, zone, ... } | null
    this.onPlayerHit = null; // (hit, origin, dir, energy, shooter) => void
    this.onPropHit = null; // (prop, { point, normal, dir, energy, exit }, shooter) => void  (damage to things)
    this.onImpact = null; // (point, shooter) => void  first thing a round strikes in the world
    this.floorAt = null; // (x, z) => surface type under that spot ('wood', 'concrete', 'tile', 'carpet', ...)
    this.res = { hit: false, kill: false, player: false, end: new V3() };
    this.range = 300;
  }

  _propImpact(prop, point, normal, dir, energy, exit, shooter) {
    const mat = prop.surfaceType || prop.material;
    if (prop.removed) return;
    // plaster and brick break away around the hole: a crater a few times the calibre
    const crater = mat === 'plaster' ? 2.1 : mat === 'brick' || mat === 'concrete' ? 1.7 : 1;
    if (prop.surface) prop.surface.addImpact(point, normal, ((exit ? 0.011 : 0.0075) + 0.0055 * Math.min(1, energy)) * crater);
    this.fx.propImpact(point, normal, dir, mat, exit);
    if (!exit) {
      const graze = Math.abs(dir.x * normal.x + dir.y * normal.y + dir.z * normal.z);
      const hard = mat === 'metal' || mat === 'concrete';
      if (hard && graze < 0.4 && Math.random() < 0.45) this.audio.playAt('ricochet', point, 0.8);
      this.audio.playAt(HIT_SOUND[mat] || 'hitConcrete', point, 0.5 + 0.4 * Math.min(1, energy));
      // a round nudges what it hits, by a few newton-seconds and never by more than a couple of
      // metres a second (light things used to be launched across the room)
      if (prop.dynamic) {
        const m = prop.body && prop.body.mass ? prop.body.mass() : 5;
        prop.applyImpulse(point, _imp.copy(dir).multiplyScalar(Math.min(3 * energy, m * 2.2)));
      }
    }
    if (this.onPropHit) this.onPropHit(prop, { point, normal, dir, energy, exit }, shooter);
  }

  /**
   * Fly one round. shooter = null for the player, otherwise the enemy who fired.
   * Returns this.res: { hit (an enemy), kill, player (the player was hit), end (Vector3) }.
   */
  trace(origin, dir, energy = 1, shooter = null) {
    const res = this.res;
    res.hit = res.kill = res.player = false;
    const props = this.props, enemies = this.enemies;
    const o = _o.copy(origin);
    let e = energy, flown = 0, ended = false, first = true;
    for (let seg = 0; seg < 6 && !ended; seg++) {
      const ph = props ? props.raycast(o, dir, this.range) : null;
      const propT = ph ? ph.t : Infinity;
      let floorT = dir.y < -1e-5 ? -o.y / dir.y : Infinity;
      if (floorT < 0) floorT = Infinity;
      const worldT = Math.min(propT, floorT, this.range);
      // the player, for other people's rounds
      let pl = null;
      if (shooter && this.playerTest) pl = this.playerTest(o, dir, worldT);
      const bodyMax = pl ? pl.t : worldT;
      const r = enemies.shoot(o, dir, e, bodyMax, shooter);
      if (r.hit) {
        res.hit = true;
        res.kill = res.kill || r.kill;
        if (first) res.end.copy(r.end);
        first = false;
      }
      if (r.stopped) { if (first) res.end.copy(r.end); return res; }
      e = r.energy;
      if (pl) {
        res.player = true;
        _p.copy(o).addScaledVector(dir, pl.t);
        if (first) res.end.copy(_p);
        if (this.onPlayerHit) this.onPlayerHit(pl, _p, dir, e, shooter);
        return res;
      }
      if (shooter) this._whiz(o, dir, worldT);
      if (floorT <= propT && floorT < this.range) {
        _p.copy(o).addScaledVector(dir, floorT);
        const surf = this.floorAt ? this.floorAt(_p.x, _p.z) : null;
        this.fx.floorImpact(_p, dir, surf);
        this.blood.bulletPock(_p, dir);
        this.audio.playAt(surf === 'wood' ? 'hitWood' : 'impact', _p, 0.7);
        if (first) { res.end.copy(_p); if (this.onImpact) this.onImpact(_p, shooter); }
        return res;
      }
      if (!ph) {
        if (first) res.end.copy(o).addScaledVector(dir, this.range);
        return res;
      }
      // a prop
      const prop = ph.prop;
      this._propImpact(prop, ph.point, ph.normal, dir, e, false, shooter);
      if (first) { res.end.copy(ph.point); if (this.onImpact) this.onImpact(ph.point, shooter); }
      first = false;
      if (prop.removed) {
        // it broke apart under the round (a pane, a vase): the round carries on, a little slower
        flown += ph.t;
        o.copy(ph.point).addScaledVector(dir, 0.02);
        e *= 0.9;
        continue;
      }
      const left = e * (prop.pen || 0);
      if (!prop.penetrable || left < 0.12) return res;
      const ex = props.exit(prop, o, dir, ph.t, 7);
      if (!ex) return res;
      this._propImpact(prop, ex.point, ex.normal, dir, left, true, shooter);
      flown += ex.t;
      o.copy(ex.point).addScaledVector(dir, 0.02);
      e = left;
    }
    return res;
  }

  // the crack of a round passing close to the listener
  _whiz(o, dir, maxT) {
    const c = this.camera.position;
    const t = (c.x - o.x) * dir.x + (c.y - o.y) * dir.y + (c.z - o.z) * dir.z;
    if (t < 1 || t > maxT) return;
    _n.copy(o).addScaledVector(dir, t);
    const d = _n.distanceTo(c);
    if (d < 1.7) this.audio.playAt('whiz', _n, 1 - d / 2.2);
  }
}
