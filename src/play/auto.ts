import { PEEL_ROWS, PeelSim } from "./peel";

/* The auto peel: an unseen hand takes the stem cap, lifts it and walks away in one direction at a steady pace. The
   fruit turns to face the pull, the strip tears off as it is pulled taut, and once the rind is off the hand speeds up
   and drags the whole peel out of the picture. No DOM: main.ts decides the direction and when the peel has gone. */

const TAU = Math.PI * 2;
const TAUT = 0.1; // front strain at which the strip gives regardless of how far the hand has drawn it
const wrap = (a: number) => a - Math.round(a / TAU) * TAU;

export class AutoPeeler {
  active = false;
  /** Fruit spin speed (rad/s); the controller owns the fruit's turning. */
  angVel = 0;
  private t = 0;
  private dist = 0;
  private hand = { x: 0, y: 0, z: 0 };
  private dir = { x: -1, z: 0 };
  private y0 = 0;

  /** Start peeling; (dx, dz) is the world direction (horizontal) the hand walks off in. */
  start(sim: PeelSim, dx: number, dz: number, speed = 1) {
    if (this.active || sim.done) return;
    sim.width = 1;
    sim.steer = 0;
    if (sim.front === 0) sim.detachNext();
    const k = sim.cap[0], P = sim.P, l = Math.hypot(dx, dz) || 1;
    sim.grabbed = k;
    this.hand = { x: P[k * 3], y: P[k * 3 + 1], z: P[k * 3 + 2] };
    this.y0 = this.hand.y;
    this.dir = { x: dx / l, z: dz / l };
    this.speed = speed;
    this.t = this.dist = 0;
    this.active = true;
  }
  private speed = 1;

  reset() {
    this.active = false;
    this.angVel = 0;
  }

  update(sim: PeelSim, dt: number) {
    if (this.active) {
      this.t += dt;
      // walk away: a slow start, the steady pace while tearing, then hurry once the rind is off
      const v = this.speed * (sim.done ? 2.6 : 1) * Math.min(1, this.t / 0.6);
      this.dist += v * dt;
      const h = this.hand;
      h.x += this.dir.x * v * dt;
      h.z += this.dir.z * v * dt;
      // lift the cap a little above the fruit first, then rise slowly as the hand goes
      const yT = this.y0 + 0.35 + 0.12 * this.dist;
      h.y += (yT - h.y) * (1 - Math.exp(-4 * dt));
      Object.assign(sim.grabTarget, h);

      if (!sim.done && sim.pullingFront()) {
        // the fruit turns to face the pull (like unrolling a spool) and the strip tears off as it is pulled taut
        const az = sim.pullAzimuth();
        if (!Number.isNaN(az)) this.spin(wrap(sim.nodePhi(sim.front) - az - sim.angle), 16, dt, 9);
        // ...but only as far as the hand has drawn it: the peeled length never runs ahead of the straight line from
        // the hand to where the strip leaves the fruit (otherwise the tear races round the fruit on its own)
        for (let guard = 0; guard < 4 && !sim.done; guard++) {
          const j = ((sim.front - 1) * PEEL_ROWS + (PEEL_ROWS >> 1)) * 3, P = sim.P;
          const reach = Math.hypot(h.x - P[j], h.y - P[j + 1], h.z - P[j + 2]) + 0.1;
          const strain = sim.frontStrain();
          // (a strip pulled really taut always gives, however it hangs)
          if (!(strain > TAUT || (sim.nodeArc[sim.front] <= reach && (strain > 0.03 || sim.frontLift() > 0.8)))) break;
          sim.detachNext(0.1);
        }
      } else this.angVel *= Math.exp(-3 * dt);
    } else this.angVel *= Math.exp(-3 * dt);
    sim.angle += this.angVel * dt;
  }

  /** Critically damped spring towards an angle offset, with a speed limit. */
  private spin(err: number, k: number, dt: number, vmax: number) {
    this.angVel += (k * err - 2 * Math.sqrt(k) * this.angVel) * dt;
    this.angVel = Math.max(-vmax, Math.min(vmax, this.angVel));
  }
}
