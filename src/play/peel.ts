/**
 * One continuous spiral peel, torn from the top pole down to the bottom pole, simulated as a 3-row ribbon of
 * particles (position-based dynamics). Nodes run along the spiral; each node has 3 particles across the strip
 * (upper edge, middle, lower edge). Nodes [0, front) are peeled and free; nodes [front, n) are still on the fruit
 * and pinned to their rest positions, which turn with the fruit.
 *
 * Like a real one-piece peel, the spiral starts from a small cap at the top (with the stem on it) and ends in a cap
 * at the bottom. A cap is bounded by the first turn's tear line, so it is slightly snail-shaped and the strip starts
 * at a good width instead of a point.
 *
 * Mandarin rind is stiff and leathery: every particle is braced to all particles within a few nodes (so the strip
 * keeps the fruit's curvature and only bends gradually), and relative motion is damped hard (no jiggle).
 *
 * The tear is not a fixed cut. The line between this turn and the next is an offset curve tear(b) (b = spiral
 * parameter of the line, in turns); it starts with a natural wander and is rewritten as the peel comes off: pulling
 * the strip down makes the tear dive (wider strip), pulling it up makes it climb (narrower strip). The next turn's
 * upper edge follows the same curve, so the pieces always fit.
 *
 * Coordinates: "fruit space" has the fruit's vertical axis at x = z = 0. The fruit is turned by angle A about y and
 * lifted by L; world = Ry(A) * local + (0, L, 0).
 */

export interface FruitShape {
  cy: number; // height of the fruit centre in fruit space
  rFlesh(theta: number): number; // radius of the peeled fruit along polar angle theta (0 = top)
}

export interface PeelParams {
  turns: number; // turns of the spiral from pole to pole
  spacing: number; // node spacing along the strip
  thick: number; // rind thickness
  gap: number; // air between flesh and rind
  gravity: number;
}

const ROWS = 5; // particle rows across the strip
const MID = (ROWS - 1) >> 1;
const TAU = Math.PI * 2;
export const CAP_M = 16; // segments per cap ring; each ring has CAP_M + 1 particles (both ends of the step)
const CAP_N = 3 + 2 * CAP_M; // centre + two rings
const CAP_FRAC = 0.45; // cap radius at the start of the strip, as a fraction of the band height
const BRACE = 5; // every particle is braced to particles up to this many nodes away (all of them for the nearest two)
const TEAR_RES = 240; // tear-line samples per turn
const TEAR_MAX = 0.75; // max drift of the tear line from the plain spiral, as a fraction of the band height

/** Small deterministic PRNG, so a rewrap gives a new but reproducible tear wander. */
function mulberry(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class PeelSim {
  readonly n: number;
  readonly np: number;
  readonly P: Float32Array; // positions (world)
  readonly Q: Float32Array; // previous positions (world)
  readonly rest: Float32Array; // rest positions (fruit space), middle of the rind
  readonly restN: Float32Array; // outward normals at rest (fruit space)
  readonly nodeU: Float32Array; // spiral parameter per node (turns)
  readonly nodeArc: Float32Array; // arc length along the centre line per node
  readonly w: Float32Array; // inverse mass: 1 free, 0 pinned
  readonly cap: [number, number]; // first particle of the top / bottom cap (centre, ring at half radius, rim)
  readonly partNode: Int32Array; // strip node each particle belongs to (caps count as the end nodes)
  front = 0;
  angle = 0; // fruit turn A
  lift = 0; // fruit lift L
  groundY = 0;
  grabbed = -1;
  steer = 0; // -1 (tear climbs) .. 1 (tear dives), set by the controller while pulling
  tearVersion = 0; // bumps whenever the tear line changes (the mesh re-reads its rest geometry then)
  readonly grabTarget = { x: 0, y: 0, z: 0 };

  private readonly cons: Int32Array;
  private readonly consL: Float32Array;
  private readonly consK: Float32Array;
  private readonly adjStart: Int32Array; // constraints touching each particle (CSR)
  private readonly adj: Int32Array;
  private readonly delta: number; // band height per turn (radians of polar angle)
  private readonly tear: Float32Array; // tear-line offset (radians) sampled along b in [0, turns + 1]
  private tearPrev = 0; // offset written at the last detached node
  private wanderW = 0; // slow random wander of the strip width (fraction of the band height)
  private rand = mulberry(7);
  private seed = 7;
  private readonly hashHead = new Int32Array(8192);
  private readonly hashNext: Int32Array;
  private readonly V: Float32Array; // scratch: velocities

  constructor(readonly shape: FruitShape, readonly p: PeelParams) {
    const T = p.turns;
    this.delta = Math.PI / (T + 1);
    this.tear = new Float32Array((T + 1) * TEAR_RES + 2);

    // node placement: equal arc length along the centre line of an untorn spiral
    const N = 6000, arc = new Float64Array(N + 1);
    let prev = this.proxy(0);
    for (let k = 1; k <= N; k++) {
      const c = this.proxy((k / N) * T);
      arc[k] = arc[k - 1] + Math.hypot(c[0] - prev[0], c[1] - prev[1], c[2] - prev[2]);
      prev = c;
    }
    const total = arc[N];
    this.n = Math.max(8, Math.ceil(total / p.spacing) + 1);
    this.np = this.n * ROWS + 2 * CAP_N;
    this.cap = [this.n * ROWS, this.n * ROWS + CAP_N];
    this.nodeU = new Float32Array(this.n);
    this.nodeArc = new Float32Array(this.n);
    for (let i = 0, k = 0; i < this.n; i++) {
      const s = (i / (this.n - 1)) * total;
      while (k < N - 1 && arc[k + 1] < s) k++;
      const f = (s - arc[k]) / Math.max(arc[k + 1] - arc[k], 1e-12);
      this.nodeU[i] = ((k + f) / N) * T;
      this.nodeArc[i] = s;
    }
    this.partNode = new Int32Array(this.np);
    for (let k = 0; k < this.np; k++) this.partNode[k] = k < this.cap[0] ? (k / ROWS) | 0 : k < this.cap[1] ? -1 : this.n;

    this.rest = new Float32Array(this.np * 3);
    this.restN = new Float32Array(this.np * 3);
    this.seedTear();
    for (let k = 0; k < this.np; k++) this.placeRest(k);

    // constraints: braces between every pair of particles within BRACE nodes (stiff, shape-keeping), the caps as
    // stiff discs, and the joints between the caps and the strip ends
    const C: number[] = [], K: number[] = [];
    const pair = (a: number, b: number, k: number) => {
      C.push(a, b);
      K.push(k);
    };
    for (let i = 0; i < this.n; i++)
      for (let d = 0; d <= BRACE && i + d < this.n; d++)
        for (let a = 0; a < ROWS; a++)
          for (let b = 0; b < ROWS; b++) {
            if (d === 0 && b <= a) continue;
            if (d > 2 && (a % 2 || b % 2)) continue; // long braces: every other row is enough
            pair(i * ROWS + a, (i + d) * ROWS + b, [1, 1, 0.95, 0.85, 0.75, 0.65][d]);
          }
    for (let c = 0; c < 2; c++) {
      const c0 = this.cap[c], end = c === 0 ? 0 : this.n - 1, next = c === 0 ? 1 : this.n - 2;
      for (let a = 0; a < CAP_N; a++) for (let b = a + 1; b < CAP_N; b++) pair(c0 + a, c0 + b, 0.9);
      const rim = c0 + CAP_M + 2, rimEnd = rim + CAP_M, in0 = c0 + 1, inEnd = c0 + 1 + CAP_M;
      // the step in the rim is the strip's first cross-section (top: rim0 = upper edge; bottom: rim0 = lower edge)
      const r0row = c === 0 ? 0 : ROWS - 1, rMrow = ROWS - 1 - r0row;
      pair(rim, end * ROWS + r0row, 1);
      pair(rimEnd, end * ROWS + rMrow, 1);
      for (let a = 0; a < ROWS; a++) {
        pair(in0, end * ROWS + a, 0.9);
        pair(inEnd, end * ROWS + a, 0.9);
        pair(rim, next * ROWS + a, 0.8);
        pair(rimEnd, next * ROWS + a, 0.8);
        pair(c0, end * ROWS + a, 0.8);
      }
    }
    this.cons = Int32Array.from(C);
    this.consK = Float32Array.from(K);
    this.consL = new Float32Array(K.length);
    for (let c = 0; c < K.length; c++) this.restLength(c);
    // adjacency, to refresh rest lengths when the tear line moves
    const cnt = new Int32Array(this.np + 1);
    for (const k of C) cnt[k + 1]++;
    for (let k = 0; k < this.np; k++) cnt[k + 1] += cnt[k];
    this.adjStart = cnt.slice();
    this.adj = new Int32Array(C.length);
    const fill = cnt.slice();
    for (let c = 0; c < K.length; c++) {
      this.adj[fill[this.cons[2 * c]]++] = c;
      this.adj[fill[this.cons[2 * c + 1]]++] = c;
    }

    this.P = new Float32Array(this.np * 3);
    this.Q = new Float32Array(this.np * 3);
    this.V = new Float32Array(this.np * 3);
    this.w = new Float32Array(this.np);
    this.hashNext = new Int32Array(this.np);
    this.reset(false);
  }

  /** Rewrap: every node back on the fruit, with a fresh tear wander. */
  reset(newTear = true): void {
    if (newTear) {
      this.rand = mulberry(++this.seed);
      this.seedTear();
      for (let k = 0; k < this.np; k++) this.placeRest(k);
      for (let c = 0; c < this.consK.length; c++) this.restLength(c);
    }
    this.front = 0;
    this.grabbed = -1;
    this.steer = 0;
    this.tearPrev = 0;
    this.wanderW = 0;
    this.w.fill(0);
    this.pinAll();
    this.Q.set(this.P);
  }

  get done(): boolean {
    return this.front >= this.n;
  }

  // ---- spiral geometry ----
  /** Upper and lower polar boundary of the strip at spiral position u. The caps cover the poles; in between, the
   *  boundary is the tear line, shared by the strip above and below. */
  up(u: number): number {
    return u < 1 ? this.capRadius(u) : u * this.delta + this.tearAt(u);
  }
  lo(u: number): number {
    const T = this.p.turns;
    return u > T - 1 ? Math.PI - this.capRadius(T - u) : (u + 1) * this.delta + this.tearAt(u + 1);
  }
  /** Cap rim radius (polar angle from the pole) at fraction f of the way around: the first turn's upper edge. */
  capRadius(f: number): number {
    return this.delta * (CAP_FRAC + (1 - CAP_FRAC) * f);
  }
  theta(u: number, v: number): number {
    const a = this.up(u);
    return a + v * (this.lo(u) - a);
  }
  rMid(th: number): number {
    return this.shape.rFlesh(th) + this.p.gap + this.p.thick / 2;
  }
  /** Rest position (fruit space, centred on the fruit centre) of the tear line / strip edge at (u, v). */
  restPoint(u: number, v: number, out: number[]): void {
    const th = this.theta(u, v), ph = TAU * u, r = this.rMid(th);
    out[0] = r * Math.sin(th) * Math.cos(ph);
    out[1] = r * Math.cos(th);
    out[2] = r * Math.sin(th) * Math.sin(ph);
  }
  private tearAt(b: number): number {
    const f = Math.max(0, Math.min(this.tear.length - 2, b * TEAR_RES)), i = Math.floor(f), t = f - i;
    return this.tear[i] * (1 - t) + this.tear[i + 1] * t;
  }
  /** The tear may only wander between the first and the last turn (it must meet the caps exactly). */
  private tearRamp(b: number): number {
    const T = this.p.turns, s = (x: number) => Math.max(0, Math.min(1, x / 0.2));
    return s(b - 1) * s(T - b);
  }
  /** A natural wander: a few slow waves with random phases. */
  private seedTear(): void {
    const waves = [1.3, 2.9, 5.3, 9.7].map((f) => ({ f, ph: this.rand() * TAU, a: (0.13 / Math.sqrt(f)) * (0.6 + 0.8 * this.rand()) }));
    for (let i = 0; i < this.tear.length; i++) {
      const b = i / TEAR_RES;
      let o = 0;
      for (const w of waves) o += w.a * Math.sin(w.f * TAU * b + w.ph);
      this.tear[i] = o * this.delta * this.tearRamp(b);
    }
    this.tearVersion++;
  }
  private proxy(u: number): [number, number, number] {
    const th = (u + 0.5) * this.delta, ph = TAU * u, r = this.rMid(th);
    return [r * Math.sin(th) * Math.cos(ph), r * Math.cos(th), r * Math.sin(th) * Math.sin(ph)];
  }
  /** Set the rest position and normal of particle k from the current tear line. */
  private placeRest(k: number): void {
    let th: number, ph: number;
    if (k < this.cap[0]) {
      const i = (k / ROWS) | 0, a = k % ROWS;
      th = this.theta(this.nodeU[i], a / (ROWS - 1));
      ph = TAU * this.nodeU[i];
    } else {
      const c = k < this.cap[1] ? 0 : 1, q = k - this.cap[c];
      const ring = q === 0 ? 0 : q <= CAP_M + 1 ? 0.5 : 1, m = q === 0 ? 0 : q <= CAP_M + 1 ? q - 1 : q - CAP_M - 2;
      const th0 = ring * this.capRadius(m / CAP_M);
      th = c === 0 ? th0 : Math.PI - th0;
      ph = c === 0 ? (TAU * m) / CAP_M : (-TAU * m) / CAP_M;
    }
    const r = this.rMid(th), j = k * 3;
    const dx = Math.sin(th) * Math.cos(ph), dy = Math.cos(th), dz = Math.sin(th) * Math.sin(ph);
    this.rest[j] = r * dx;
    this.rest[j + 1] = this.shape.cy + r * dy;
    this.rest[j + 2] = r * dz;
    this.restN[j] = dx;
    this.restN[j + 1] = dy;
    this.restN[j + 2] = dz;
  }
  private restLength(c: number): void {
    const a = this.cons[2 * c] * 3, b = this.cons[2 * c + 1] * 3, R = this.rest;
    this.consL[c] = Math.hypot(R[b] - R[a], R[b + 1] - R[a + 1], R[b + 2] - R[a + 2]);
  }
  /** First node at or after spiral position u. */
  nodeAt(u: number): number {
    let lo = 0, hi = this.n - 1;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (this.nodeU[m] < u) lo = m + 1;
      else hi = m;
    }
    return lo;
  }
  /** Polar angle below which the fruit is bare at fruit-space azimuth phi (the tear line at the peel front). */
  private coveredFrom(phi: number): number {
    if (this.front >= this.n) return 99;
    if (this.front === 0) return 0;
    const uf = this.nodeU[this.front];
    const k = (((phi / TAU - uf) % 1) + 1) % 1;
    return this.up(uf + k);
  }

  // ---- fruit transform ----
  toWorld(lx: number, ly: number, lz: number, out: Float32Array, o: number): void {
    const c = Math.cos(this.angle), s = Math.sin(this.angle);
    out[o] = c * lx + s * lz;
    out[o + 1] = ly + this.lift;
    out[o + 2] = -s * lx + c * lz;
  }
  private pinAll(): void {
    for (let k = 0; k < this.np; k++) {
      if (this.w[k] !== 0 || k === this.grabbed) continue;
      const j = k * 3;
      this.toWorld(this.rest[j], this.rest[j + 1], this.rest[j + 2], this.P, j);
      this.Q[j] = this.P[j];
      this.Q[j + 1] = this.P[j + 1];
      this.Q[j + 2] = this.P[j + 2];
    }
  }

  /**
   * Tear node `front` off the fruit. Before it lets go, the tear line under it is decided: it continues from the
   * last node's offset, nudged by the pull (steer) and a little randomness, so the strip's width wanders and
   * follows the hand. The node's lower edge and the next turn's upper edge (still on the fruit) move with it.
   */
  detachNext(kick = 0.25, dt = 1 / 600): void {
    if (this.front >= this.n) return;
    const i = this.front++;
    const u = this.nodeU[i], T = this.p.turns;
    if (u + 1 > 1 && u + 1 < T) {
      const b0 = i > 0 ? this.nodeU[i - 1] + 1 : u + 1, b1 = u + 1;
      const D = this.delta, step = Math.max(this.nodeArc[1] - this.nodeArc[0], 1e-6) / 0.04; // ~1 per node at the default spacing
      // the strip's width is what the hand controls: relative to the line above this node (the previous turn's
      // tear), the new line goes lower for a wider strip or higher for a narrower one; a slow random wander on top
      this.wanderW += -this.wanderW * 0.06 * step + (this.rand() - 0.5) * 0.2 * Math.sqrt(step);
      const above = u >= 1 ? this.tearAt(u) : 0;
      const widen = Math.max(-0.4, Math.min(0.5, this.steer * 0.34 + this.wanderW));
      let next = this.tearPrev + Math.max(-0.05 * D * step, Math.min(0.05 * D * step, above + widen * D - this.tearPrev));
      // the line may drift, but has to come back to meet the caps
      const lim = TEAR_MAX * D * Math.max(0, Math.min(1, (b1 - 1) / 0.3, (T - b1) / Math.min(1.5, 0.35 * T)));
      next = Math.max(-lim, Math.min(lim, next));
      // write the line from the previous node to this one (blend into the seeded wander ahead)
      const i0 = Math.max(0, Math.floor(b0 * TEAR_RES)), i1 = Math.min(this.tear.length - 1, Math.ceil(b1 * TEAR_RES));
      for (let g = i0; g <= i1; g++) {
        const t = i1 > i0 ? (g - i0) / (i1 - i0) : 1;
        this.tear[g] = this.tearPrev * (1 - t) + next * t;
      }
      // ...and keep the stretch just ahead smooth (the seeded wander resumes gradually)
      const ahead = Math.round(0.15 * TEAR_RES);
      for (let g = i1 + 1; g <= Math.min(this.tear.length - 1, i1 + ahead); g++) {
        const t = (g - i1) / ahead;
        this.tear[g] = this.tear[g] * t + next * (1 - t) * this.tearRamp(g / TEAR_RES);
      }
      this.tearPrev = next;
      // move the particles on this line: the lower half of this node and of the attached nodes just ahead (the
      // blended stretch), and the upper half of the next turn below them
      const touched: number[] = [];
      for (let j = i; j < this.n && this.nodeU[j] <= u + 0.17; j++) for (let a = 1; a < ROWS; a++) touched.push(j * ROWS + a);
      for (let j = this.nodeAt(b0 - 0.02); j < this.n && this.nodeU[j] <= b1 + 0.17; j++) for (let a = 0; a < ROWS - 1; a++) touched.push(j * ROWS + a);
      for (const k of touched) this.placeRest(k);
      for (const k of touched) for (let e = this.adjStart[k]; e < this.adjStart[k + 1]; e++) this.restLength(this.adj[e]);
      this.tearVersion++;
      this.pinAll();
    }
    const c = Math.cos(this.angle), s = Math.sin(this.angle);
    const parts: number[] = Array.from({ length: ROWS }, (_, a) => i * ROWS + a);
    if (i === 0) for (let q = 0; q < CAP_N; q++) parts.push(this.cap[0] + q);
    if (i === this.n - 1) for (let q = 0; q < CAP_N; q++) parts.push(this.cap[1] + q);
    for (const k of parts) {
      const j = k * 3;
      this.w[k] = 1;
      const nx = c * this.restN[j] + s * this.restN[j + 2], ny = this.restN[j + 1], nz = -s * this.restN[j] + c * this.restN[j + 2];
      this.Q[j] = this.P[j] - nx * kick * dt;
      this.Q[j + 1] = this.P[j + 1] - ny * kick * dt;
      this.Q[j + 2] = this.P[j + 2] - nz * kick * dt;
    }
  }

  /** How far the last peeled node has been pulled off its place on the fruit, in node spacings. */
  frontLift(back = 1): number {
    if (this.front < back || this.front >= this.n) return 0;
    const j = ((this.front - back) * ROWS + MID) * 3, tmp = new Float32Array(3);
    this.toWorld(this.rest[j], this.rest[j + 1], this.rest[j + 2], tmp, 0);
    return Math.hypot(this.P[j] - tmp[0], this.P[j + 1] - tmp[1], this.P[j + 2] - tmp[2]) / this.p.spacing;
  }

  /** Stretch of the strip where it leaves the fruit: how much the last peeled node is pulled from the first attached one. */
  frontStrain(): number {
    if (this.front === 0 || this.front >= this.n) return 0;
    let worst = 0;
    for (let a = 0; a < ROWS; a++) {
      const i = ((this.front - 1) * ROWS + a) * 3, j = (this.front * ROWS + a) * 3;
      const d = Math.hypot(this.P[i] - this.P[j], this.P[i + 1] - this.P[j + 1], this.P[i + 2] - this.P[j + 2]);
      const r = Math.hypot(this.rest[i] - this.rest[j], this.rest[i + 1] - this.rest[j + 1], this.rest[i + 2] - this.rest[j + 2]);
      worst = Math.max(worst, d / Math.max(r, 1e-6) - 1);
    }
    return worst;
  }

  /**
   * Which way the strip is being pulled at the peel front, relative to the fruit's surface: +1 straight down the
   * fruit (the tear should dive), -1 straight up (it should climb). NaN when there is no front.
   */
  pullSlope(): number {
    if (this.front === 0 || this.front >= this.n) return NaN;
    const f = (this.front * ROWS + MID) * 3, g = ((this.front - 1) * ROWS + MID) * 3, P = this.P;
    const cy = this.shape.cy + this.lift;
    let nx = P[f], ny = P[f + 1] - cy, nz = P[f + 2];
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl;
    ny /= nl;
    nz /= nl;
    // "down the fruit": -y with its normal component removed
    let sx = nx * ny, sy = ny * ny - 1, sz = nz * ny;
    const sl = Math.hypot(sx, sy, sz);
    if (sl < 1e-4) return NaN;
    sx /= sl;
    sy /= sl;
    sz /= sl;
    const dx = P[g] - P[f], dy = P[g + 1] - P[f + 1], dz = P[g + 2] - P[f + 2], dl = Math.hypot(dx, dy, dz) || 1;
    return (dx * sx + dy * sy + dz * sz) / dl;
  }

  /** World azimuth (about the fruit axis) of the last peeled node, or NaN if it is too close to the axis. */
  pullAzimuth(): number {
    if (this.front === 0) return NaN;
    const j = ((this.front - 1) * ROWS + MID) * 3;
    const x = this.P[j], z = this.P[j + 2];
    return Math.hypot(x, z) < 0.05 ? NaN : Math.atan2(z, x);
  }

  /** Fruit-space azimuth of node i. */
  nodePhi(i: number): number {
    return TAU * this.nodeU[Math.min(i, this.n - 1)];
  }

  // ---- simulation ----
  step(dt: number, substeps = 8, iterations = 3): void {
    this.pinAll();
    const sdt = dt / substeps, g = this.p.gravity * sdt * sdt, damp = Math.exp(-3.6 * sdt);
    const P = this.P, Q = this.Q, w = this.w, V = this.V;
    const gi = this.grabbed;
    for (let s = 0; s < substeps; s++) {
      // velocities, with the wobble taken out: each particle moves a good part of the way towards the average
      // motion of its neighbours along the strip (rigid motion passes, relative jiggle dies)
      for (let k = 0; k < this.np; k++) {
        const j = k * 3;
        V[j] = P[j] - Q[j];
        V[j + 1] = P[j + 1] - Q[j + 1];
        V[j + 2] = P[j + 2] - Q[j + 2];
      }
      for (let k = 0; k < this.np; k++) {
        if (w[k] === 0 || k === gi) continue;
        const j = k * 3;
        let ax = V[j], ay = V[j + 1], az = V[j + 2], cnt = 1;
        if (k < this.cap[0]) {
          for (const o of [-ROWS, ROWS, -2 * ROWS, 2 * ROWS]) {
            const m = k + o;
            if (m < 0 || m >= this.cap[0] || w[m] === 0) continue;
            ax += V[m * 3];
            ay += V[m * 3 + 1];
            az += V[m * 3 + 2];
            cnt++;
          }
        }
        const mix = 0.35;
        const vx = (V[j] + (ax / cnt - V[j]) * mix) * damp, vy = (V[j + 1] + (ay / cnt - V[j + 1]) * mix) * damp, vz = (V[j + 2] + (az / cnt - V[j + 2]) * mix) * damp;
        Q[j] = P[j];
        Q[j + 1] = P[j + 1];
        Q[j + 2] = P[j + 2];
        P[j] += vx;
        P[j + 1] += vy - g;
        P[j + 2] += vz;
      }
      if (gi >= 0) {
        // the grabbed particle follows the pointer (capped per substep so the strip is not torn through itself)
        const j = gi * 3, t = this.grabTarget;
        let dx = t.x - P[j], dy = t.y - P[j + 1], dz = t.z - P[j + 2];
        const d = Math.hypot(dx, dy, dz), cap = 0.03;
        if (d > cap) {
          dx *= cap / d;
          dy *= cap / d;
          dz *= cap / d;
        }
        Q[j] = P[j];
        Q[j + 1] = P[j + 1];
        Q[j + 2] = P[j + 2];
        P[j] += dx;
        P[j + 1] += dy;
        P[j + 2] += dz;
      }
      for (let it = 0; it < iterations; it++) this.solve();
      this.collide();
    }
  }

  private solve(): void {
    const P = this.P, w = this.w, C = this.cons, L = this.consL, K = this.consK, gi = this.grabbed;
    for (let c = 0, nc = K.length; c < nc; c++) {
      const a = C[2 * c], b = C[2 * c + 1];
      const wa = a === gi ? 0 : w[a], wb = b === gi ? 0 : w[b], ws = wa + wb;
      if (ws === 0) continue;
      const ja = a * 3, jb = b * 3;
      const dx = P[jb] - P[ja], dy = P[jb + 1] - P[ja + 1], dz = P[jb + 2] - P[ja + 2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < 1e-9) continue;
      const f = (K[c] * (d - L[c])) / (d * ws);
      P[ja] += wa * f * dx;
      P[ja + 1] += wa * f * dy;
      P[ja + 2] += wa * f * dz;
      P[jb] -= wb * f * dx;
      P[jb + 1] -= wb * f * dy;
      P[jb + 2] -= wb * f * dz;
    }
  }

  private collide(): void {
    const P = this.P, Q = this.Q, w = this.w, t = this.p.thick;
    const cy = this.shape.cy + this.lift, y0 = this.groundY + t / 2;
    for (let k = 0; k < this.np; k++) {
      if (w[k] === 0 || k === this.grabbed) continue;
      const j = k * 3;
      // fruit: bare flesh above the tear line, the still-attached rind below it
      const x = P[j], y = P[j + 1] - cy, z = P[j + 2];
      const d = Math.sqrt(x * x + y * y + z * z);
      if (d > 1e-6) {
        const th = Math.acos(Math.max(-1, Math.min(1, y / d)));
        const phi = Math.atan2(z, x) + this.angle;
        const rmin = th > this.coveredFrom(phi) ? this.rMid(th) + t : this.shape.rFlesh(th) + t / 2 + 0.002;
        if (d < rmin) {
          const nx = x / d, ny = y / d, nz = z / d, push = rmin - d;
          P[j] += nx * push;
          P[j + 1] += ny * push;
          P[j + 2] += nz * push;
          this.friction(j, nx, ny, nz, 0.6);
        }
      }
      // ground: rind does not slide on a table
      if (P[j + 1] < y0) {
        P[j + 1] = y0;
        this.friction(j, 0, 1, 0, 0.9);
        Q[j + 1] = P[j + 1];
      }
    }
    this.selfCollide();
  }

  /** Remove part of the tangential velocity (and all of the inward one) after a contact. */
  private friction(j: number, nx: number, ny: number, nz: number, mu: number): void {
    const P = this.P, Q = this.Q;
    const vx = P[j] - Q[j], vy = P[j + 1] - Q[j + 1], vz = P[j + 2] - Q[j + 2];
    const vn = vx * nx + vy * ny + vz * nz;
    const tx = vx - vn * nx, ty = vy - vn * ny, tz = vz - vn * nz;
    const keepN = vn > 0 ? vn : 0;
    Q[j] = P[j] - (tx * (1 - mu) + keepN * nx);
    Q[j + 1] = P[j + 1] - (ty * (1 - mu) + keepN * ny);
    Q[j + 2] = P[j + 2] - (tz * (1 - mu) + keepN * nz);
  }

  /** Keep layers of the coiled peel from passing through each other (particle spheres, spatial hash). */
  private selfCollide(): void {
    const P = this.P, w = this.w, head = this.hashHead, next = this.hashNext;
    const r = this.p.thick, cs = 2 * r, min2 = cs * cs, mask = head.length - 1;
    const cell = (v: number) => Math.floor(v / cs);
    const hash = (x: number, y: number, z: number) => ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) & mask;
    head.fill(-1);
    for (let k = 0; k < this.np; k++) {
      if (w[k] === 0) continue;
      const h = hash(cell(P[k * 3]), cell(P[k * 3 + 1]), cell(P[k * 3 + 2]));
      next[k] = head[h];
      head[h] = k;
    }
    for (let k = 0; k < this.np; k++) {
      if (w[k] === 0) continue;
      const j = k * 3, cx = cell(P[j]), cy = cell(P[j + 1]), cz = cell(P[j + 2]), nk = this.partNode[k];
      for (let ox = -1; ox <= 1; ox++)
        for (let oy = -1; oy <= 1; oy++)
          for (let oz = -1; oz <= 1; oz++)
            for (let m = head[hash(cx + ox, cy + oy, cz + oz)]; m !== -1; m = next[m]) {
              if (m <= k || Math.abs(this.partNode[m] - nk) <= 2) continue;
              const i = m * 3;
              const dx = P[i] - P[j], dy = P[i + 1] - P[j + 1], dz = P[i + 2] - P[j + 2];
              const d2 = dx * dx + dy * dy + dz * dz;
              if (d2 >= min2 || d2 < 1e-12) continue;
              const d = Math.sqrt(d2), f = (0.5 * (cs - d)) / d;
              const wk = k === this.grabbed ? 0 : 1, wm = m === this.grabbed ? 0 : 1, s = wk + wm;
              if (s === 0) continue;
              P[j] -= dx * f * (2 * wk) / s;
              P[j + 1] -= dy * f * (2 * wk) / s;
              P[j + 2] -= dz * f * (2 * wk) / s;
              P[i] += dx * f * (2 * wm) / s;
              P[i + 1] += dy * f * (2 * wm) / s;
              P[i + 2] += dz * f * (2 * wm) / s;
            }
    }
  }
}

export const PEEL_ROWS = ROWS;
