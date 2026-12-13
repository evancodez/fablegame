// Rapier world wrapper: fixed sub-steps, slow-motion aware.
import { GROUPS_WORLD } from './ragdoll.js';

export class Physics {
  constructor(RAPIER) {
    this.R = RAPIER;
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.numSolverIterations = 8;
    this.fixed = 1 / 120;
    this.acc = 0;
    this.stepsLastFrame = 0;
    // the floor: a thick slab so nothing tunnels
    const floor = RAPIER.ColliderDesc.cuboid(400, 1, 400)
      .setTranslation(0, -1, 0)
      .setFriction(0.92)
      .setRestitution(0.05)
      .setCollisionGroups(GROUPS_WORLD);
    this.floorCollider = this.world.createCollider(floor);
    // hard knocks between bodies, for things that break: colliders opt in with
    // ActiveEvents.CONTACT_FORCE_EVENTS (props do through blueprint.contactEvents)
    this.events = new RAPIER.EventQueue(true);
    this.contactForceHandlers = [];
  }

  /** cb(handleA, handleB, forceMagnitude (N), event) for every reported contact, after each sub-step */
  onContactForce(cb) {
    this.contactForceHandlers.push(cb);
  }

  /**
   * @param rdt real frame time
   * @param timeScale game speed (slow motion scales the sub-step length, not the step count)
   * @param pre (alpha) => void, called before each sub-step with the fraction of the frame reached after it
   * @param post () => void, called after each sub-step
   */
  step(rdt, timeScale, pre, post) {
    this.acc += rdt;
    let n = Math.floor(this.acc / this.fixed);
    this.acc -= n * this.fixed;
    if (n > 5) n = 5; // never spiral
    this.stepsLastFrame = n;
    this.world.timestep = this.fixed * timeScale;
    for (let i = 0; i < n; i++) {
      if (pre) pre((i + 1) / n);
      this.world.step(this.events);
      if (this.contactForceHandlers.length) {
        this.events.drainContactForceEvents((ev) => {
          const a = ev.collider1(), b = ev.collider2(), f = ev.totalForceMagnitude();
          for (const cb of this.contactForceHandlers) cb(a, b, f, ev);
        });
      }
      if (post) post();
    }
    return n;
  }
}
