import type { PeelSim } from "./peel";

/**
 * The peeling game: how carefully you peel sets how narrow the strip tears (a narrow strip makes more turns, so a
 * longer peel), but a narrow strip is weak. Speed up while it is still narrow and the strain builds; at full strain
 * the peel snaps off at the fruit. The score is the longest piece, in centimetres.
 *
 * Care follows the speed of the hand on the strip (not the tear itself, which comes off in jerks as the fruit turns),
 * and the strip's strength follows the width with a lag, so a steady pace is always safe and it is the sudden hurry
 * after a careful stretch that breaks it.
 *
 * Handling the loose peel has a limit too: swing or fling it too wildly and the strain builds the same way, and it
 * breaks off at the hand.
 */
export const CM_PER_UNIT = 10; // scene units are decimetres

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export class PeelGame {
  rate = 0; // speed of the hand on the strip while peeling, world units per second (smoothed)
  speed = 0; // speed of the hand, whatever it holds (smoothed)
  care = 0.5; // 0 hasty .. 1 careful
  strain = 0; // 0 .. 1: snaps at 1
  risk = 0; // what the risk meter shows (strain, plus a warning as you approach the limit)
  scored = true; // false once the auto peel has helped
  private widthEff = 1; // strength of the strip at the front (lags the width)
  private lastK = -1;
  private readonly last = [0, 0, 0];

  reset(sim: PeelSim): void {
    this.rate = 0;
    this.speed = 0;
    this.care = 0.5;
    this.strain = 0;
    this.risk = 0;
    this.scored = true;
    this.lastK = -1;
    sim.width = PeelGame.widthFor(this.care);
    this.widthEff = sim.width;
  }

  static widthFor(care: number): number {
    return 1.1 - 0.6 * care;
  }

  /** Speed (units/s) the strip at the front can take. A steady pace p settles at care (2 - p) / 1.6, which is safe. */
  safeRate(): number {
    return 0.6 + 3 * (this.widthEff - 0.5);
  }

  static readonly WILD = 4.5; // hand speed (units/s) the loose peel can take

  /** One frame. Returns "front" if the peel snapped at the fruit, "hand" if it broke at the hand, else null. */
  update(sim: PeelSim, dt: number, peeling: boolean): "front" | "hand" | null {
    const k = sim.grabbed, j = k * 3;
    let v = 0;
    if (k >= 0 && k === this.lastK) v = Math.hypot(sim.P[j] - this.last[0], sim.P[j + 1] - this.last[1], sim.P[j + 2] - this.last[2]) / dt;
    if (k >= 0) for (let c = 0; c < 3; c++) this.last[c] = sim.P[j + c];
    this.lastK = k;
    const pulling = sim.pullingFront();
    this.rate += ((pulling ? v : 0) - this.rate) * (1 - Math.exp(-dt / 0.25));
    this.speed += (v - this.speed) * (1 - Math.exp(-dt / 0.15));
    if (!pulling || !peeling) {
      // just handling the loose peel
      const wild = k >= 0 ? this.speed / PeelGame.WILD : 0;
      if (wild > 1) this.strain += (wild - 1) * 4 * dt;
      else this.strain -= 0.5 * dt;
      this.strain = clamp01(this.strain);
      this.risk = clamp01(Math.max(this.strain, k >= 0 ? (wild - 0.6) * 1.2 : 0));
      if (this.strain >= 1 && k >= 0) {
        const at = Math.max(0, sim.partNode[k]);
        for (const c of [at, at + 1, at - 1, at + 2, at - 2, at + 4, at - 4])
          if (sim.snap(c)) {
            this.strain = 0;
            this.risk = 0;
            return "hand";
          }
      }
      if (!peeling) return null;
    }
    if (pulling) {
      const target = clamp01((2 - this.rate) / 1.6);
      this.care += (target - this.care) * (1 - Math.exp(-dt / 1.5));
      sim.width = PeelGame.widthFor(this.care);
    }
    this.widthEff += (sim.width - this.widthEff) * (1 - Math.exp(-dt / 0.8));
    const over = this.rate / this.safeRate();
    if (!pulling) return null;
    if (over > 1) this.strain += (over - 1) * 2.5 * dt;
    else this.strain -= 0.4 * Math.max(0.25, 1 - over) * dt;
    this.strain = clamp01(this.strain);
    this.risk = clamp01(Math.max(this.strain, (over - 0.5) * 0.9));
    if (this.strain >= 1 && sim.snap(sim.front, 3)) {
      this.strain = 0;
      this.risk = 0;
      return "front";
    }
    return null;
  }

  /** Longest loose piece so far, in cm. */
  static longestCm(sim: PeelSim): number {
    return Math.max(0, ...sim.pieces().map((p) => p.len)) * CM_PER_UNIT;
  }
}
