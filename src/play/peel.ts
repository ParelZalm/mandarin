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
 * Mandarin rind is a waxy, semi-rigid shell. It is simulated with shape matching: the strip is covered by
 * overlapping clusters of a few nodes each, and every step each cluster is moved to the best rigid placement of its
 * rest shape (the shape it had on the fruit). Overlaps let the strip bend a little; nothing can wiggle, because
 * non-rigid motion inside a cluster is damped away, and once the peel is still it sleeps.
 *
 * The tear is not a fixed cut. The line between this turn and the next is an offset curve tear(b) (b = spiral
 * parameter of the line, in turns), written as the peel comes off: the strip's width is set by the controller
 * (a careful, slow peel tears a narrow strip), nudged by the pull and a little wander. The next turn's upper edge
 * follows the same curve, so the pieces always fit. Because the width is free, so is the number of turns: the part
 * still on the fruit is laid out again after every tear (the lines not yet torn continue at the current width, and
 * the spiral ends where that reaches the bottom cap). A narrow strip makes a long peel; the node arrays are sized
 * for that, and the nodes past the end are parked (collapsed onto the last one).
 *
 * The peel can break (snap) between two nodes. Each piece then has its own shape-matching clusters; the mesh leaves
 * a gap there.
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
const CL_W = 6; // nodes per shape-matching cluster
const CL_S = 3; // stride between clusters (they overlap by CL_W - CL_S nodes)
const PIN_W = 4; // weight of the attached row at the peel front when a cluster finds its placement
const GRAB_W = 40; // ...and of the particle held by the hand (the hand wins)
const GRAB_SELF_W = 0.3; // how much the held particle gives when the peel collides with itself
const TEAR_RES = 240; // tear-line samples per turn
const TEAR_MAX = 0.75; // max drift of the tear line where the strip starts (it must meet the top cap)
const MIN_WIDTH = 0.45; // narrowest strip, as a fraction of the plain spiral's band height
const CAPACITY = 2.3; // node arrays are this many times the plain spiral's length (room for a careful peel)
const BOTTOM = 1 << 20; // triNode of the bottom cap's triangles (it belongs after the last active node)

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
  readonly n: number; // node capacity
  readonly np: number;
  nEnd = 0; // nodes in use: the spiral ends at node nEnd - 1 (more turns for a narrower strip)
  tEnd = 0; // spiral position (turns) where the strip ends in the bottom cap
  private dEnd = 0; // band height at the end (sizes the bottom cap)
  width = 1; // strip width for the next tear, as a fraction of the plain band height (set by the controller)
  readonly cut: Uint8Array; // cut[c] = 1: the peel is broken between node c - 1 and c
  readonly segA: Int32Array; // per node: first node of its piece
  readonly segB: Int32Array; // per node: end (exclusive) of its piece
  topoVersion = 0; // bumps when the pieces or the node count change
  readonly snaps: number[] = []; // breaks since the controller last looked (node index of each cut)
  snapLimit = Infinity; // stretch / squash between two loose nodes that breaks the peel (fraction of rest length)
  maxStrain = 0; // largest such strain in the last step (for tuning)
  private readonly tension: Float32Array; // per node boundary: stretch of the middle row, smoothed over ~0.1 s
  readonly P: Float32Array; // positions (world)
  readonly Q: Float32Array; // previous positions (world)
  readonly rest: Float32Array; // rest positions (fruit space), middle of the rind
  readonly restN: Float32Array; // outward normals at rest (fruit space)
  readonly nodeU: Float32Array; // spiral parameter per node (turns)
  readonly nodeArc: Float32Array; // arc length along the centre line per node
  readonly w: Float32Array; // inverse mass: 1 free, 0 pinned
  readonly dead: Uint8Array; // per particle: 1 = taken out of the simulation for good (retire)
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

  private clStart = new Int32Array(1); // shape-matching clusters (CSR over particle indices)
  private clIdx = new Int32Array(0);
  private clQ = new Float64Array(0); // per cluster: last rotation (quaternion x, y, z, w), to warm-start the next fit
  private clKey: number[] = []; // per cluster: which nodes it covers (to carry clQ over a rebuild)
  private readonly acc: Float32Array; // scratch: summed corrections
  private readonly cnt: Float32Array;
  private sleeping = false;
  private calm = 0; // frames in a row with almost no motion
  private quiet = 0; // frames in a row with nothing but a little buzz (two layers squeezed against the fruit)
  private readonly P0: Float32Array; // scratch: positions at the start of the frame
  private sleepAngle = 0;
  private sleepLift = 0;
  private readonly delta: number; // band height per turn (radians of polar angle)
  private readonly tear: Float32Array; // tear-line offset (radians) sampled along b
  private gW = TEAR_RES; // last tear sample written by a tear (beyond it: the predicted continuation)
  private tearPrev = 0; // offset written at the last detached node
  private wanderW = 0; // slow random wander of the strip width (fraction of the band height)
  private rand = mulberry(7);
  private seed = 7;
  private readonly tri: Int32Array; // collision triangles over the peel (3 particle indices each)
  private readonly triNode: Int32Array; // strip node of each triangle (caps: -1 / n)
  private readonly Pprev: Float32Array; // positions at the start of the substep (for the side test)
  private readonly tHead = new Int32Array(8192); // triangle spatial hash
  private readonly eTri: Int32Array;
  private readonly eNext: Int32Array;

  constructor(readonly shape: FruitShape, readonly p: PeelParams) {
    const T = p.turns;
    this.delta = Math.PI / (T + 1);
    this.tear = new Float32Array((Math.ceil(T / MIN_WIDTH) + 4) * TEAR_RES + 2);

    // capacity: the plain spiral's length (centre line), times the room for a narrow strip
    const N = 6000;
    let total = 0, prev = this.proxy0(0);
    for (let k = 1; k <= N; k++) {
      const c = this.proxy0((k / N) * T);
      total += Math.hypot(c[0] - prev[0], c[1] - prev[1], c[2] - prev[2]);
      prev = c;
    }
    this.n = Math.ceil((Math.ceil(total / p.spacing) + 1) * CAPACITY);
    this.np = this.n * ROWS + 2 * CAP_N;
    this.cap = [this.n * ROWS, this.n * ROWS + CAP_N];
    this.nodeU = new Float32Array(this.n);
    this.nodeArc = new Float32Array(this.n);
    this.cut = new Uint8Array(this.n + 1);
    this.segA = new Int32Array(this.n);
    this.segB = new Int32Array(this.n);
    this.partNode = new Int32Array(this.np);
    for (let k = 0; k < this.np; k++) this.partNode[k] = k < this.cap[0] ? (k / ROWS) | 0 : k < this.cap[1] ? -1 : this.n;
    this.rest = new Float32Array(this.np * 3);
    this.restN = new Float32Array(this.np * 3);

    this.acc = new Float32Array(this.np * 3);
    this.P0 = new Float32Array(this.np * 3);
    this.cnt = new Float32Array(this.np);

    this.P = new Float32Array(this.np * 3);
    this.Q = new Float32Array(this.np * 3);
    this.w = new Float32Array(this.np);
    this.dead = new Uint8Array(this.np);
    // collision triangles: two per quad of the strip, and the cap discs (centre fan + ring)
    const TR: number[] = [], TN: number[] = [];
    for (let i = 0; i + 1 < this.n; i++)
      for (let a = 0; a + 1 < ROWS; a++) {
        const p00 = i * ROWS + a, p10 = p00 + ROWS, p01 = p00 + 1, p11 = p10 + 1;
        TR.push(p00, p10, p01, p10, p11, p01);
        TN.push(i, i);
      }
    for (let c = 0; c < 2; c++) {
      const c0 = this.cap[c], node = c === 0 ? -1 : BOTTOM;
      for (let m = 0; m < CAP_M; m++) {
        const i0 = c0 + 1 + m, i1 = i0 + 1, r0 = c0 + CAP_M + 2 + m, r1 = r0 + 1;
        TR.push(c0, i0, i1, i0, i1, r0, i1, r1, r0);
        TN.push(node, node, node);
      }
    }
    this.tri = Int32Array.from(TR);
    this.triNode = Int32Array.from(TN);
    this.eTri = new Int32Array(TN.length * 16);
    this.eNext = new Int32Array(TN.length * 16);
    this.Pprev = new Float32Array(this.np * 3);
    this.tension = new Float32Array(this.n + 1);
    this.reset(false);
  }

  /** Rewrap: every node back on the fruit, in one piece, with a fresh tear wander. */
  reset(newTear = true): void {
    if (newTear) this.rand = mulberry(++this.seed);
    this.sleeping = false;
    this.calm = 0;
    this.quiet = 0;
    this.front = 0;
    this.grabbed = -1;
    this.steer = 0;
    this.width = 1;
    this.tearPrev = 0;
    this.wanderW = 0;
    this.tear.fill(0);
    this.gW = TEAR_RES;
    this.cut.fill(0);
    this.tension.fill(0);
    this.snaps.length = 0;
    this.nEnd = -1; // force a topology rebuild
    this.clKey = [];
    this.relayout(0);
    this.clQ.fill(0);
    for (let c = 3; c < this.clQ.length; c += 4) this.clQ[c] = 1;
    this.w.fill(0);
    this.dead.fill(0);
    this.pinAll();
    this.Q.set(this.P);
  }

  /** The particles of the strip nodes [a, b), with the top cap if a is 0 and the bottom cap if b is the end. */
  particlesOf(a: number, b: number): number[] {
    const out: number[] = [];
    for (let k = a * ROWS; k < b * ROWS; k++) out.push(k);
    if (a === 0) for (let q = 0; q < CAP_N; q++) out.push(this.cap[0] + q);
    if (b >= this.nEnd) for (let q = 0; q < CAP_N; q++) out.push(this.cap[1] + q);
    return out;
  }

  /**
   * Take the loose piece [a, b) out of the simulation for good (it has gone: faded away, or left the picture). Its
   * particles are frozen and moved far out of sight, where nothing collides with them, and never pinned back.
   */
  retire(a: number, b: number): void {
    for (const k of this.particlesOf(a, b)) {
      const j = k * 3;
      this.dead[k] = 1;
      this.w[k] = 0;
      if (k === this.grabbed) this.grabbed = -1;
      this.P[j + 1] += 500;
      this.Q[j] = this.P[j];
      this.Q[j + 1] = this.P[j + 1];
      this.Q[j + 2] = this.P[j + 2];
    }
  }

  /** Has the piece starting at node a gone (retire)? */
  isRetired(a: number): boolean {
    return this.dead[a * ROWS] === 1;
  }

  get done(): boolean {
    return this.front >= this.nEnd;
  }

  /**
   * Lay out the rind that is still on the fruit, from node `from` on (its spiral position is kept): the lines not yet
   * torn continue at the current width from the last torn one, the spiral ends where that meets the bottom cap, and
   * the nodes are spread evenly along the centre line up to there.
   */
  private relayout(from: number): void {
    const D = this.delta, w = Math.max(MIN_WIDTH, this.width) * D, tear = this.tear;
    const bW = this.gW / TEAR_RES, BW = bW * D + tear[this.gW];
    for (let g = this.gW + 1; g < tear.length; g++) {
      const b = g / TEAR_RES;
      tear[g] = BW + (b - bW) * w - b * D;
    }
    // the end: the first line that is within one band of the bottom pole
    const u0 = from > 0 ? this.nodeU[from] : 0, bMin = Math.max(1.5, u0 + 0.05);
    const B = (b: number) => b * D + this.tearAt(b);
    let tEnd = bMin;
    if (B(bMin) < Math.PI - w) {
      let g = Math.ceil(bMin * TEAR_RES);
      while (g < tear.length - 2 && (g / TEAR_RES) * D + tear[g] < Math.PI - w) g++;
      const b1 = g / TEAR_RES, b0 = b1 - 1 / TEAR_RES, f0 = B(b0) - (Math.PI - w), f1 = B(b1) - (Math.PI - w);
      tEnd = Math.max(bMin, f1 > f0 ? b0 + (b1 - b0) * (-f0 / (f1 - f0)) : b1);
    }
    this.tEnd = tEnd;
    this.dEnd = Math.max(MIN_WIDTH * D, Math.PI - B(tEnd));
    // nodes: even steps of arc length along the centre line, the last one at the end
    const N = Math.max(64, Math.ceil((tEnd - u0) * 600)), arc = new Float64Array(N + 1);
    let prev = this.proxy(u0);
    for (let k = 1; k <= N; k++) {
      const c = this.proxy(u0 + ((tEnd - u0) * k) / N);
      arc[k] = arc[k - 1] + Math.hypot(c[0] - prev[0], c[1] - prev[1], c[2] - prev[2]);
      prev = c;
    }
    const len = arc[N], count = Math.max(1, Math.min(this.n - 1 - from, Math.round(len / this.p.spacing)));
    const a0 = from > 0 ? this.nodeArc[from] : 0;
    for (let c = 0, k = 0; c <= count; c++) {
      const sArc = (c / count) * len;
      while (k < N - 1 && arc[k + 1] < sArc) k++;
      const f = (sArc - arc[k]) / Math.max(arc[k + 1] - arc[k], 1e-12);
      this.nodeU[from + c] = c === 0 ? u0 : u0 + ((tEnd - u0) * (k + f)) / N;
      this.nodeArc[from + c] = a0 + sArc;
    }
    const nEnd = from + count + 1;
    for (let i = nEnd; i < this.n; i++) {
      this.nodeU[i] = tEnd;
      this.nodeArc[i] = this.nodeArc[nEnd - 1];
    }
    // everything still on the fruit moves to its new place (the parked nodes collapse onto the last one)
    for (let k = from * ROWS; k < this.cap[0]; k++) this.placeRest(k);
    for (let q = 0; q < CAP_N; q++) {
      if (from === 0) this.placeRest(this.cap[0] + q);
      this.placeRest(this.cap[1] + q);
    }
    if (nEnd !== this.nEnd) {
      this.nEnd = nEnd;
      this.rebuildTopology();
    }
    this.tearVersion++;
  }

  /** Pieces and clusters, after a break or a change of the node count. */
  private rebuildTopology(): void {
    const n = this.nEnd;
    for (let i = 0, a = 0; i < n; i++) {
      if (this.cut[i]) a = i;
      this.segA[i] = a;
    }
    for (let i = n - 1, b = n; i >= 0; i--) {
      this.segB[i] = b;
      if (this.cut[i]) b = i;
    }
    for (let q = 0; q < CAP_N; q++) this.partNode[this.cap[1] + q] = n;
    // shape-matching clusters: overlapping runs of CL_W nodes (all rows) within each piece; each cap with the first /
    // last few nodes of its piece
    const clusters: number[][] = [], keys: number[] = [];
    const nodes = (a: number, b: number) => {
      const out: number[] = [];
      for (let i = Math.max(0, a); i < Math.min(n, b); i++) for (let r = 0; r < ROWS; r++) out.push(i * ROWS + r);
      return out;
    };
    for (let a = 0; a < n; a = this.segB[a]) {
      const b = this.segB[a];
      for (let s0 = a; ; s0 += CL_S) {
        const e = Math.min(s0 + CL_W, b);
        clusters.push(nodes(s0, e));
        keys.push(s0 * 4096 + e);
        if (s0 + CL_W >= b) break;
      }
    }
    const caps = (c: number) => Array.from({ length: CAP_N }, (_, q) => this.cap[c] + q);
    clusters.push(caps(0).concat(nodes(0, Math.min(CL_W - 2, this.segB[0]))));
    keys.push(-1);
    clusters.push(caps(1).concat(nodes(Math.max(n - CL_W + 2, this.segA[n - 1]), n)));
    keys.push(-2);
    // carry the warm-start rotations over to the clusters that cover the same nodes
    const old = new Map<number, number>();
    this.clKey.forEach((key, c) => old.set(key, c));
    const q = new Float64Array(clusters.length * 4);
    keys.forEach((key, c) => {
      const o = old.get(key);
      if (o !== undefined) q.set(this.clQ.subarray(o * 4, o * 4 + 4), c * 4);
      else q[c * 4 + 3] = 1;
    });
    this.clQ = q;
    this.clKey = keys;
    this.clStart = new Int32Array(clusters.length + 1);
    clusters.forEach((cl, i) => (this.clStart[i + 1] = this.clStart[i] + cl.length));
    this.clIdx = Int32Array.from(clusters.flat());
    this.topoVersion++;
  }

  /** Break the peel between node c - 1 and c, if both pieces keep at least minNodes nodes (no crumbs). */
  snap(c: number, minNodes = 6): boolean {
    if (c <= 0 || c >= this.nEnd || this.cut[c]) return false;
    const rightLoose = Math.min(this.segB[c], this.front) - c;
    if (c - this.segA[c - 1] < minNodes || this.segB[c] - c < 2 || (rightLoose > 0 && rightLoose < minNodes)) return false;
    this.cut[c] = 1;
    this.rebuildTopology();
    this.snaps.push(c);
    this.sleeping = false;
    this.calm = 0;
    this.quiet = 0;
    return true;
  }

  /** The strip at the peel front is not hanging from anything loose (not started yet, or it broke right there). */
  get frontLoose(): boolean {
    return this.front < this.nEnd && (this.front === 0 || this.cut[this.front] === 1);
  }

  /** Is the hand holding the piece that is still tearing off the fruit? */
  pullingFront(): boolean {
    const g = this.grabbed;
    if (g < 0 || this.front === 0 || this.front >= this.nEnd || this.cut[this.front]) return false;
    const i = Math.max(0, this.partNode[g]);
    return i < this.front && this.segA[i] === this.segA[this.front];
  }

  /** The loose pieces: first node, end node (exclusive) and length along the centre line (world units). */
  pieces(): { a: number; b: number; len: number }[] {
    const out: { a: number; b: number; len: number }[] = [];
    for (let a = 0; a < Math.min(this.front, this.nEnd); a = this.segB[a]) {
      const b = Math.min(this.segB[a], this.front);
      out.push({ a, b, len: this.nodeArc[b - 1] - this.nodeArc[a] + this.p.spacing });
    }
    return out;
  }

  // ---- spiral geometry ----
  /** Upper and lower polar boundary of the strip at spiral position u. The caps cover the poles; in between, the
   *  boundary is the tear line, shared by the strip above and below. */
  up(u: number): number {
    return u < 1 ? this.capRadius(u) : u * this.delta + this.tearAt(u);
  }
  lo(u: number): number {
    const T = this.tEnd;
    return u > T - 1 ? Math.PI - this.dEnd * (CAP_FRAC + (1 - CAP_FRAC) * Math.max(0, Math.min(1, T - u))) : (u + 1) * this.delta + this.tearAt(u + 1);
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
  /** Centre line of the strip at spiral position u. */
  private proxy(u: number): [number, number, number] {
    const th = 0.5 * (this.up(u) + this.lo(u)), ph = TAU * u, r = this.rMid(th);
    return [r * Math.sin(th) * Math.cos(ph), r * Math.cos(th), r * Math.sin(th) * Math.sin(ph)];
  }
  /** ...of the plain spiral (constant width). */
  private proxy0(u: number): [number, number, number] {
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
      const f = m / CAP_M, th0 = ring * (c === 0 ? this.capRadius(f) : this.dEnd * (CAP_FRAC + (1 - CAP_FRAC) * f));
      th = c === 0 ? th0 : Math.PI - th0;
      ph = c === 0 ? TAU * f : TAU * (this.tEnd - f);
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
  /** First node at or after spiral position u. */
  nodeAt(u: number): number {
    let lo = 0, hi = this.nEnd - 1;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (this.nodeU[m] < u) lo = m + 1;
      else hi = m;
    }
    return lo;
  }
  /** Polar angle below which the fruit is bare at fruit-space azimuth phi (the tear line at the peel front). */
  private coveredFrom(phi: number): number {
    if (this.front >= this.nEnd) return 99;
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
      if (this.w[k] !== 0 || k === this.grabbed || this.dead[k]) continue;
      const j = k * 3;
      this.toWorld(this.rest[j], this.rest[j + 1], this.rest[j + 2], this.P, j);
      this.Q[j] = this.P[j];
      this.Q[j + 1] = this.P[j + 1];
      this.Q[j + 2] = this.P[j + 2];
    }
  }

  /**
   * Tear node `front` off the fruit. Before it lets go, the tear line under it is decided: relative to the line
   * above it (the previous turn's tear), at the width the controller asks for, nudged by the pull (steer) and a
   * slow wander. The rind still on the fruit is then laid out again to match.
   */
  detachNext(kick = 0.25, dt = 1 / 600): void {
    if (this.front >= this.nEnd) return;
    const i = this.front++;
    const u = this.nodeU[i], b1 = u + 1;
    if (b1 > 1 && b1 < this.tEnd) {
      const D = this.delta, step = this.p.spacing / 0.04; // ~1 per node at the default spacing
      this.wanderW += -this.wanderW * 0.06 * step + (this.rand() - 0.5) * 0.12 * Math.sqrt(step);
      this.wanderW = Math.max(-0.15, Math.min(0.15, this.wanderW));
      const above = u >= 1 ? this.tearAt(u) : 0;
      const widen = Math.max(MIN_WIDTH - 1, Math.min(0.5, this.width - 1 + this.steer * 0.2 + this.wanderW));
      let next = this.tearPrev + Math.max(-0.05 * D * step, Math.min(0.05 * D * step, above + widen * D - this.tearPrev));
      if (b1 < 1.3) {
        // where the strip starts, the line has to meet the top cap
        const lim = TEAR_MAX * D * Math.max(0, (b1 - 1) / 0.3);
        next = Math.max(-lim, Math.min(lim, next));
      }
      // write the line from the last torn sample to this node
      const g0 = this.gW, g1 = Math.min(this.tear.length - 1, Math.ceil(b1 * TEAR_RES));
      for (let g = g0 + 1; g <= g1; g++) this.tear[g] = this.tear[g0] + (next - this.tear[g0]) * ((g - g0) / (g1 - g0));
      this.gW = Math.max(g0, g1);
      this.tearPrev = next;
      for (let a = 0; a < ROWS; a++) this.placeRest(i * ROWS + a);
      this.relayout(this.front);
      this.pinAll();
    }
    this.sleeping = false;
    this.calm = 0;
    this.quiet = 0;
    const c = Math.cos(this.angle), s = Math.sin(this.angle);
    const parts: number[] = Array.from({ length: ROWS }, (_, a) => i * ROWS + a);
    if (i === 0) for (let q = 0; q < CAP_N; q++) parts.push(this.cap[0] + q);
    if (i === this.nEnd - 1) for (let q = 0; q < CAP_N; q++) parts.push(this.cap[1] + q);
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
    if (this.front < back || this.front >= this.nEnd || this.cut[this.front]) return 0;
    const j = ((this.front - back) * ROWS + MID) * 3, tmp = new Float32Array(3);
    this.toWorld(this.rest[j], this.rest[j + 1], this.rest[j + 2], tmp, 0);
    return Math.hypot(this.P[j] - tmp[0], this.P[j + 1] - tmp[1], this.P[j + 2] - tmp[2]) / this.p.spacing;
  }

  /** Stretch of the strip where it leaves the fruit: how much the last peeled node is pulled from the first attached one. */
  frontStrain(): number {
    if (this.front === 0 || this.front >= this.nEnd || this.cut[this.front]) return 0;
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
    if (this.front === 0 || this.front >= this.nEnd || this.cut[this.front]) return NaN;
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
    if (this.front === 0 || this.cut[Math.min(this.front, this.n)]) return NaN;
    const j = ((this.front - 1) * ROWS + MID) * 3;
    const x = this.P[j], z = this.P[j + 2];
    return Math.hypot(x, z) < 0.05 ? NaN : Math.atan2(z, x);
  }

  /** Fruit-space azimuth of node i. */
  nodePhi(i: number): number {
    return TAU * this.nodeU[Math.min(i, this.nEnd - 1)];
  }

  // ---- simulation ----
  step(dt: number, substeps = 6, iterations = 2): void {
    const gi = this.grabbed;
    if (this.sleeping) {
      // a still peel stays perfectly still until something touches it
      if (gi < 0 && Math.abs(this.angle - this.sleepAngle) < 1e-6 && Math.abs(this.lift - this.sleepLift) < 1e-6) return;
      this.sleeping = false;
      this.calm = 0;
      this.quiet = 0;
    }
    this.pinAll();
    const sdt = dt / substeps, g = this.p.gravity * sdt * sdt, damp = Math.exp(-2 * sdt);
    this.P0.set(this.P);
    const P = this.P, Q = this.Q, w = this.w;
    for (let s = 0; s < substeps; s++) {
      this.Pprev.set(P);
      for (let k = 0; k < this.np; k++) {
        if (w[k] === 0 || k === gi) continue;
        const j = k * 3;
        const vx = (P[j] - Q[j]) * damp, vy = (P[j + 1] - Q[j + 1]) * damp, vz = (P[j + 2] - Q[j + 2]) * damp;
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
        const d = Math.hypot(dx, dy, dz), cap = 0.02; // ~7 units/s: the peel can follow, a flick still works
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
        this.fruitPush(j, this.shape.cy + this.lift, false); // the hand cannot pull the peel through the fruit
      }
      for (let it = 0; it < iterations; it++) this.shapeMatch(0.9);
      this.limitStretch();
      this.collide();
      this.limitStretch(); // again: table friction must not hold the strip stretched
    }
    this.rigidify(0.85);
    this.checkSnap(dt);
    // sleep once nothing has moved noticeably for half a second
    let vmax = 0, v2 = 0, nf = 0;
    for (let k = 0; k < this.np; k++) {
      if (w[k] === 0) continue;
      const j = k * 3;
      vmax = Math.max(vmax, Math.abs(P[j] - this.P0[j]), Math.abs(P[j + 1] - this.P0[j + 1]), Math.abs(P[j + 2] - this.P0[j + 2]));
      v2 += (P[j] - this.P0[j]) ** 2 + (P[j + 1] - this.P0[j + 1]) ** 2 + (P[j + 2] - this.P0[j + 2]) ** 2;
      nf++;
    }
    // still = on average below 0.02 units/s, and nothing faster than 0.2 (a contact may tick once in a while)
    const rms = Math.sqrt(v2 / Math.max(nf, 1)) / dt;
    this.calm = gi < 0 && vmax / dt < 0.2 && rms < 0.02 ? this.calm + 1 : 0;
    // a peel that only buzzes in a spot or two (layers squeezed against the fruit, which no push satisfies) is put
    // to sleep too, after a second: a still peel must look still
    this.quiet = gi < 0 && vmax / dt < 1.5 && rms < 0.12 ? this.quiet + 1 : 0;
    if (this.calm > 30 || this.quiet > 60) {
      this.sleeping = true;
      this.sleepAngle = this.angle;
      this.sleepLift = this.lift;
      Q.set(P);
    }
  }

  /**
   * Tension: how far the middle of the loose strip is still stretched after the step, where the limiter could not
   * hold it (the hand outruns the tear, a throw or a whirl yanks it, the table drags on it). Held too long past
   * snapLimit, it breaks there.
   */
  private checkSnap(dt: number): void {
    const P = this.P, R = this.rest, k = 1 - Math.exp(-dt / 0.1);
    let worst = 0, at = -1;
    for (let c = 1; c < Math.min(this.front, this.nEnd); c++) {
      if (this.cut[c]) continue;
      const i = ((c - 1) * ROWS + MID) * 3, j = (c * ROWS + MID) * 3;
      const d = Math.hypot(P[i] - P[j], P[i + 1] - P[j + 1], P[i + 2] - P[j + 2]);
      const r = Math.hypot(R[i] - R[j], R[i + 1] - R[j + 1], R[i + 2] - R[j + 2]);
      this.tension[c] += (Math.max(0, d / r - 1) - this.tension[c]) * k;
      if (this.tension[c] > worst) {
        worst = this.tension[c];
        at = c;
      }
    }
    this.maxStrain = worst;
    if (worst > this.snapLimit && this.snap(at)) this.tension[at] = 0;
  }

  /**
   * Rind hardly stretches. Shape matching alone lets a long strip give at the cluster seams when it is pulled (the
   * correction cannot travel down a long chain in a few iterations), so each row is strain-limited along its length:
   * a Gauss-Seidel sweep each way, with the hand and the fruit immovable. The middle row is held tight; the edges
   * may give a little (a curved shell pressed flat stretches its edges).
   */
  private limitStretch(): void {
    const P = this.P, R = this.rest, w = this.w, gi = this.grabbed, n = this.nEnd;
    for (let pass = 0; pass < 2; pass++)
      for (let a = 0; a < ROWS; a++) {
        const hi = a === MID ? 1.03 : 1.1, lo = a === MID ? 0.92 : 0.85;
        for (let s = 1; s < n; s++) {
          const c = pass === 0 ? s : n - s;
          if (this.cut[c]) continue;
          const p = (c - 1) * ROWS + a, q = c * ROWS + a;
          const wp = p === gi ? 0 : w[p], wq = q === gi ? 0 : w[q];
          if (wp + wq === 0) continue;
          const i = p * 3, j = q * 3;
          const dx = P[j] - P[i], dy = P[j + 1] - P[i + 1], dz = P[j + 2] - P[i + 2], d = Math.hypot(dx, dy, dz);
          const r = Math.hypot(R[j] - R[i], R[j + 1] - R[i + 1], R[j + 2] - R[i + 2]);
          if (d <= r * hi && d >= r * lo) continue;
          const f = (d - (d > r * hi ? r * hi : r * lo)) / (d * (wp + wq));
          P[i] += dx * f * wp;
          P[i + 1] += dy * f * wp;
          P[i + 2] += dz * f * wp;
          P[j] -= dx * f * wq;
          P[j + 1] -= dy * f * wq;
          P[j + 2] -= dz * f * wq;
        }
      }
  }

  /**
   * Shape matching: every cluster that has free particles finds the rotation + translation that best maps its rest
   * shape onto the current positions (attached and held particles count extra, so the fruit and the hand lead), and
   * its free particles are pulled towards that rigid placement. Overlapping clusters average.
   */
  private shapeMatch(alpha: number): void {
    const P = this.P, R0 = this.rest, w = this.w, gi = this.grabbed, acc = this.acc, cnt = this.cnt;
    acc.fill(0);
    cnt.fill(0);
    const A = new Float64Array(9), Rm = new Float64Array(9);
    for (let c = 0; c + 1 < this.clStart.length; c++) {
      const a = this.clStart[c], b = this.clStart[c + 1];
      let free = 0;
      for (let e = a; e < b; e++) if (w[this.clIdx[e]] !== 0 && this.clIdx[e] !== gi) free++;
      if (free === 0) continue;
      // weighted centroids (current, rest)
      let m = 0, cx = 0, cy = 0, cz = 0, rx = 0, ry = 0, rz = 0;
      for (let e = a; e < b; e++) {
        const k = this.clIdx[e], j = k * 3, mk = this.matchWeight(k);
        m += mk;
        cx += mk * P[j];
        cy += mk * P[j + 1];
        cz += mk * P[j + 2];
        rx += mk * R0[j];
        ry += mk * R0[j + 1];
        rz += mk * R0[j + 2];
      }
      cx /= m;
      cy /= m;
      cz /= m;
      rx /= m;
      ry /= m;
      rz /= m;
      A.fill(0);
      for (let e = a; e < b; e++) {
        const k = this.clIdx[e], j = k * 3, mk = this.matchWeight(k);
        const px = mk * (P[j] - cx), py = mk * (P[j + 1] - cy), pz = mk * (P[j + 2] - cz);
        const qx = R0[j] - rx, qy = R0[j + 1] - ry, qz = R0[j + 2] - rz;
        // A = sum p q^T (row-major)
        A[0] += px * qx; A[1] += px * qy; A[2] += px * qz;
        A[3] += py * qx; A[4] += py * qy; A[5] += py * qz;
        A[6] += pz * qx; A[7] += pz * qy; A[8] += pz * qz;
      }
      extractRotation(A, this.clQ, c * 4, Rm);
      // a violent move can leave the warm-started fit in a wrong (flipped) solution: retry from the three
      // half-turns of it and keep the best fit (largest trace of R^T A)
      const fit = (M: Float64Array) => M[0] * A[0] + M[1] * A[1] + M[2] * A[2] + M[3] * A[3] + M[4] * A[4] + M[5] * A[5] + M[6] * A[6] + M[7] * A[7] + M[8] * A[8];
      if (fit(Rm) < 0.5 * (Math.abs(A[0]) + Math.abs(A[4]) + Math.abs(A[8]))) {
        const q0 = this.clQ.slice(c * 4, c * 4 + 4), tq = new Float64Array(4), tR = new Float64Array(9);
        let best = fit(Rm);
        for (let ax = 0; ax < 3; ax++) {
          // q * (half turn about axis ax)
          const [x, y, z, ww] = q0, h = [0, 0, 0];
          h[ax] = 1;
          tq[0] = ww * h[0] + x * 0 + y * h[2] - z * h[1];
          tq[1] = ww * h[1] - x * h[2] + y * 0 + z * h[0];
          tq[2] = ww * h[2] + x * h[1] - y * h[0] + z * 0;
          tq[3] = -x * h[0] - y * h[1] - z * h[2];
          extractRotation(A, tq, 0, tR);
          const f = fit(tR);
          if (f > best) {
            best = f;
            Rm.set(tR);
            this.clQ.set(tq, c * 4);
          }
        }
      }
      for (let e = a; e < b; e++) {
        const k = this.clIdx[e];
        if (w[k] === 0 || k === gi) continue;
        const j = k * 3, qx = R0[j] - rx, qy = R0[j + 1] - ry, qz = R0[j + 2] - rz;
        acc[j] += Rm[0] * qx + Rm[1] * qy + Rm[2] * qz + cx - P[j];
        acc[j + 1] += Rm[3] * qx + Rm[4] * qy + Rm[5] * qz + cy - P[j + 1];
        acc[j + 2] += Rm[6] * qx + Rm[7] * qy + Rm[8] * qz + cz - P[j + 2];
        cnt[k]++;
      }
    }
    for (let k = 0; k < this.np; k++) {
      if (cnt[k] === 0) continue;
      const j = k * 3, f = alpha / cnt[k];
      P[j] += acc[j] * f;
      P[j + 1] += acc[j + 1] * f;
      P[j + 2] += acc[j + 2] * f;
    }
  }

  /**
   * How much a particle counts when its cluster finds its placement: free 1; held by the hand, or attached at the
   * peel front (the hinge where the strip leaves the fruit) PIN_W; attached further along 0, so a loose piece can
   * swing about the front instead of being glued to the rind that is still on.
   */
  private matchWeight(k: number): number {
    if (k === this.grabbed) return GRAB_W;
    if (this.w[k] !== 0) return 1;
    return this.partNode[k] === this.front ? PIN_W : 0;
  }

  /** Take the non-rigid part out of each cluster's motion (keeps its swing and spin, kills wobble). */
  private rigidify(k: number): void {
    const P = this.P, Q = this.Q, w = this.w, gi = this.grabbed, acc = this.acc, cnt = this.cnt;
    acc.fill(0);
    cnt.fill(0);
    for (let c = 0; c + 1 < this.clStart.length; c++) {
      const a = this.clStart[c], b = this.clStart[c + 1];
      let n = 0, cx = 0, cy = 0, cz = 0, vx = 0, vy = 0, vz = 0;
      for (let e = a; e < b; e++) {
        const q = this.clIdx[e];
        if (w[q] === 0 || q === gi) continue;
        const j = q * 3;
        n++;
        cx += P[j]; cy += P[j + 1]; cz += P[j + 2];
        vx += P[j] - Q[j]; vy += P[j + 1] - Q[j + 1]; vz += P[j + 2] - Q[j + 2];
      }
      if (n < 4) continue;
      cx /= n; cy /= n; cz /= n; vx /= n; vy /= n; vz /= n;
      // angular momentum and inertia about the centroid
      let Lx = 0, Ly = 0, Lz = 0, Ixx = 0, Iyy = 0, Izz = 0, Ixy = 0, Ixz = 0, Iyz = 0;
      for (let e = a; e < b; e++) {
        const q = this.clIdx[e];
        if (w[q] === 0 || q === gi) continue;
        const j = q * 3, x = P[j] - cx, y = P[j + 1] - cy, z = P[j + 2] - cz;
        const ux = P[j] - Q[j], uy = P[j + 1] - Q[j + 1], uz = P[j + 2] - Q[j + 2];
        Lx += y * uz - z * uy; Ly += z * ux - x * uz; Lz += x * uy - y * ux;
        Ixx += y * y + z * z; Iyy += x * x + z * z; Izz += x * x + y * y;
        Ixy -= x * y; Ixz -= x * z; Iyz -= y * z;
      }
      // omega = I^-1 L
      const c00 = Iyy * Izz - Iyz * Iyz, c01 = Ixz * Iyz - Ixy * Izz, c02 = Ixy * Iyz - Ixz * Iyy;
      const det = Ixx * c00 + Ixy * c01 + Ixz * c02;
      if (Math.abs(det) < 1e-18) continue;
      const c11 = Ixx * Izz - Ixz * Ixz, c12 = Ixy * Ixz - Ixx * Iyz, c22 = Ixx * Iyy - Ixy * Ixy;
      const ox = (c00 * Lx + c01 * Ly + c02 * Lz) / det, oy = (c01 * Lx + c11 * Ly + c12 * Lz) / det, oz = (c02 * Lx + c12 * Ly + c22 * Lz) / det;
      for (let e = a; e < b; e++) {
        const q = this.clIdx[e];
        if (w[q] === 0 || q === gi) continue;
        const j = q * 3, x = P[j] - cx, y = P[j + 1] - cy, z = P[j + 2] - cz;
        acc[j] += vx + oy * z - oz * y - (P[j] - Q[j]);
        acc[j + 1] += vy + oz * x - ox * z - (P[j + 1] - Q[j + 1]);
        acc[j + 2] += vz + ox * y - oy * x - (P[j + 2] - Q[j + 2]);
        cnt[q]++;
      }
    }
    for (let q = 0; q < this.np; q++) {
      if (cnt[q] === 0) continue;
      const j = q * 3, f = k / cnt[q];
      Q[j] -= acc[j] * f;
      Q[j + 1] -= acc[j + 1] * f;
      Q[j + 2] -= acc[j + 2] * f;
    }
  }

  private collide(): void {
    const P = this.P, Q = this.Q, w = this.w, t = this.p.thick;
    const cy = this.shape.cy + this.lift, y0 = this.groundY + t / 2;
    for (let k = 0; k < this.np; k++) {
      if (w[k] === 0 || k === this.grabbed) continue;
      const j = k * 3;
      this.fruitPush(j, cy, true);
      // ground: rind does not slide on a table
      if (P[j + 1] < y0) {
        const pen = y0 - P[j + 1];
        Q[j + 1] += pen;
        P[j + 1] = y0;
        // Coulomb friction in position form: the sideways slip this substep is cancelled up to mu x how hard the
        // point is pressed into the table. A resting peel cannot creep; a real shove or a shape correction slides.
        const S = this.Pprev, sx = P[j] - S[j], sz = P[j + 2] - S[j + 2], slip = Math.hypot(sx, sz), hold = 1.2 * pen;
        if (slip > 1e-12) {
          const f = Math.min(1, hold / slip);
          P[j] -= sx * f;
          P[j + 2] -= sz * f;
          Q[j] -= sx * f;
          Q[j + 2] -= sz * f;
        }
        this.friction(j, 0, 1, 0, 0.9);
        // rolling resistance: a curved shell must not rock on the table for ever
        Q[j] = P[j] - (P[j] - Q[j]) * 0.75;
        Q[j + 1] = P[j + 1] - (P[j + 1] - Q[j + 1]) * 0.75;
        Q[j + 2] = P[j + 2] - (P[j + 2] - Q[j + 2]) * 0.75;
      }
    }
    this.selfCollide();
  }

  /**
   * Keep a particle out of the fruit: bare flesh above the tear line, the still-attached rind below it. Under the
   * fruit's equator the push is sideways, not down: rind caught between the fruit and the table is squeezed out
   * instead of being pressed into the table (which no push could satisfy, and which kept it buzzing for ever).
   */
  private fruitPush(j: number, cy: number, contact: boolean): void {
    const P = this.P, Q = this.Q, t = this.p.thick;
    const x = P[j], y = P[j + 1] - cy, z = P[j + 2];
    const d = Math.sqrt(x * x + y * y + z * z);
    if (d < 1e-6) return;
    const th = Math.acos(Math.max(-1, Math.min(1, y / d)));
    const phi = Math.atan2(z, x) + this.angle;
    const rmin = th > this.coveredFrom(phi) + 0.05 ? this.rMid(th) + t : this.shape.rFlesh(th) + t / 2 + 0.002;
    if (d >= rmin) return;
    let nx = x / d, ny = y / d, nz = z / d, push = rmin - d;
    if (ny < -0.25) {
      const h = Math.hypot(x, z), need = Math.sqrt(Math.max(rmin * rmin - y * y, 0));
      if (h > 1e-4) {
        nx = x / h;
        nz = z / h;
      } else {
        nx = 1;
        nz = 0;
      }
      ny = 0;
      push = need - h;
      if (push <= 0) return;
    }
    P[j] += nx * push;
    P[j + 1] += ny * push;
    P[j + 2] += nz * push;
    if (!contact) return;
    Q[j] += nx * push; // the push itself is not a velocity (no bounce)
    Q[j + 1] += ny * push;
    Q[j + 2] += nz * push;
    this.friction(j, nx, ny, nz, 0.6);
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

  /**
   * Keep the peel from passing through itself: every particle, and the middle of every edge along the strip, against
   * the triangles of the rest of the peel (like cloth self-collision). A particle remembers which side of a triangle it was on at the start of the substep, so a
   * fast move cannot slip it through; it is kept a rind thickness away, on that side. Pairs that lay side by side on
   * the fruit (neighbouring turns along a tear line) are exempt where they touch edge to edge.
   */
  private selfCollide(): void {
    const P = this.P, Q = this.Q, S = this.Pprev, w = this.w, R = this.rest, T = this.tri, gi = this.grabbed;
    const sep = this.p.thick * 1.15, cs = 0.06, mask = this.tHead.length - 1;
    const cell = (v: number) => Math.floor(v / cs);
    const hash = (x: number, y: number, z: number) => ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) & mask;
    const head = this.tHead, eTri = this.eTri, eNext = this.eNext;
    head.fill(-1);
    let ne = 0;
    const nt = T.length / 3;
    for (let t = 0; t < nt; t++) {
      const a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2], tn = this.triNode[t];
      if (w[a] === 0 && w[b] === 0 && w[c] === 0) continue;
      if (tn >= 0 && tn < BOTTOM && (tn + 1 >= this.nEnd || this.cut[tn + 1])) continue; // across a break
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (const q of [a, b, c]) {
        const j = q * 3;
        x0 = Math.min(x0, P[j]); x1 = Math.max(x1, P[j]);
        y0 = Math.min(y0, P[j + 1]); y1 = Math.max(y1, P[j + 1]);
        z0 = Math.min(z0, P[j + 2]); z1 = Math.max(z1, P[j + 2]);
      }
      for (let cx = cell(x0 - sep); cx <= cell(x1 + sep); cx++)
        for (let cy = cell(y0 - sep); cy <= cell(y1 + sep); cy++)
          for (let cz = cell(z0 - sep); cz <= cell(z1 + sep); cz++) {
            if (ne >= eTri.length) continue;
            const h = hash(cx, cy, cz);
            eTri[ne] = t;
            eNext[ne] = head[h];
            head[h] = ne++;
          }
    }
    // a point of the peel (a particle, or the middle of an edge between two particles along a row: the triangles
    // are larger than the gap they must keep, so two strips could cross between particles otherwise) against the
    // triangles near it
    // the hand gives a little (so it cannot press the strip it holds through another one), and a point lying on the
    // table cannot be pushed into it: the layer on top has to move up instead
    const floorY = this.groundY + this.p.thick / 2 + 0.002;
    const wt = (q: number, up: number) => (q === gi ? GRAB_SELF_W : up < 0 && P[q * 3 + 1] <= floorY ? 0 : w[q]);
    const point = (k: number, k2: number) => {
      const jk = k * 3, j2 = k2 < 0 ? jk : k2 * 3, h = k2 < 0 ? 1 : 0.5, h2 = 1 - h;
      if (w[k] === 0 && (k2 < 0 || w[k2] === 0)) return;
      const X = P[jk] * h + P[j2] * h2, Y = P[jk + 1] * h + P[j2 + 1] * h2, Z = P[jk + 2] * h + P[j2 + 2] * h2;
      const SX = S[jk] * h + S[j2] * h2, SY = S[jk + 1] * h + S[j2 + 1] * h2, SZ = S[jk + 2] * h + S[j2 + 2] * h2;
      const RX = R[jk] * h + R[j2] * h2, RY = R[jk + 1] * h + R[j2 + 1] * h2, RZ = R[jk + 2] * h + R[j2 + 2] * h2;
      const nk = this.partNode[k];
      let budget = 96; // bounded work per point, even if the peel is bunched up in one spot
      for (let e = head[hash(cell(X), cell(Y), cell(Z))]; e !== -1 && budget-- > 0; e = eNext[e]) {
        const t = eTri[e], a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2];
        const tn = this.triNode[t] === BOTTOM ? this.nEnd : this.triNode[t];
        if (a === k || b === k || c === k || a === k2 || b === k2 || c === k2 || Math.abs(tn - nk) <= 3) continue;
        const ja = a * 3, jb = b * 3, jc = c * 3;
        // current plane
        const ux = P[jb] - P[ja], uy = P[jb + 1] - P[ja + 1], uz = P[jb + 2] - P[ja + 2];
        const vx = P[jc] - P[ja], vy = P[jc + 1] - P[ja + 1], vz = P[jc + 2] - P[ja + 2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const nl = Math.hypot(nx, ny, nz);
        if (nl < 1e-10) continue;
        nx /= nl; ny /= nl; nz /= nl;
        const px = X - P[ja], py = Y - P[ja + 1], pz = Z - P[ja + 2];
        const d = px * nx + py * ny + pz * nz;
        // side at the start of the substep
        const sux = S[jb] - S[ja], suy = S[jb + 1] - S[ja + 1], suz = S[jb + 2] - S[ja + 2];
        const svx = S[jc] - S[ja], svy = S[jc + 1] - S[ja + 1], svz = S[jc + 2] - S[ja + 2];
        const mx = suy * svz - suz * svy, my = suz * svx - sux * svz, mz = sux * svy - suy * svx;
        const d0 = (SX - S[ja]) * mx + (SY - S[ja + 1]) * my + (SZ - S[ja + 2]) * mz;
        const side = d0 > 0 ? 1 : d0 < 0 ? -1 : d >= 0 ? 1 : -1;
        // clear of it; or already through by more than half the gap: then it is not pushed back (a crossing that
        // got locked in would otherwise be fought for ever, and the fight spreads), the shape pulls it out instead
        if (side * d >= sep || d * side < -0.5 * sep) continue;
        // the projection must land inside the triangle (barycentric, with a hair of slack for the shared diagonals)
        const qx = px - d * nx, qy = py - d * ny, qz = pz - d * nz;
        const uu = ux * ux + uy * uy + uz * uz, uv = ux * vx + uy * vy + uz * vz, vv = vx * vx + vy * vy + vz * vz;
        const qu = qx * ux + qy * uy + qz * uz, qv = qx * vx + qy * vy + qz * vz, den = uu * vv - uv * uv;
        if (den < 1e-14) continue;
        const b1 = (vv * qu - uv * qv) / den, b2 = (uu * qv - uv * qu) / den, b0 = 1 - b1 - b2;
        if (b0 < -0.02 || b1 < -0.02 || b2 < -0.02) continue;
        // pieces that lay against each other on the fruit (neighbouring turns along a tear line, a cap and the turn
        // around it) may stay that way: not a collision
        if (restTriDist2(RX, RY, RZ, R, ja, jb, jc) < 1.5 * sep * (1.5 * sep)) continue;
        // push point and triangle apart along the normal (the hand and the attached rind do not move)
        const up = side * ny; // the point moves along side * n, the triangle the other way
        const wp = wt(k, up), wp2 = k2 < 0 ? 0 : wt(k2, up), wa = wt(a, -up), wb = wt(b, -up), wc = wt(c, -up);
        const den2 = h * h * wp + h2 * h2 * wp2 + b0 * b0 * wa + b1 * b1 * wb + b2 * b2 * wc;
        if (den2 < 1e-9) continue;
        const lam = (side * sep - d) / den2;
        const fp = lam * h * wp, fp2 = lam * h2 * wp2, fa = -lam * b0 * wa, fb = -lam * b1 * wb, fc = -lam * b2 * wc;
        for (const [j, f] of [[jk, fp], [j2, fp2], [ja, fa], [jb, fb], [jc, fc]] as const) {
          if (f === 0) continue;
          P[j] += nx * f; P[j + 1] += ny * f; P[j + 2] += nz * f;
          // separation without bounce, and contact soaks up energy
          Q[j] += nx * f; Q[j + 1] += ny * f; Q[j + 2] += nz * f;
          for (let o = 0; o < 3; o++) Q[j + o] = P[j + o] - (P[j + o] - Q[j + o]) * 0.7;
        }
      }
    };
    for (let k = 0; k < this.np; k++) if (w[k] !== 0) point(k, -1);
    for (let i = 0; i + 1 < this.nEnd; i++) {
      if (this.cut[i + 1]) continue;
      for (let a = 0; a < ROWS; a++) {
        const k = i * ROWS + a, k2 = k + ROWS;
        if (w[k] !== 0 || w[k2] !== 0) point(k, k2);
      }
    }
  }
}

export const PEEL_ROWS = ROWS;

/** Squared distance from rest point (x, y, z) to rest triangle (a, b, c), given as offsets into R (closest point, Ericson). */
function restTriDist2(x: number, y: number, z: number, R: Float32Array, a: number, b: number, c: number): number {
  const ax = R[a], ay = R[a + 1], az = R[a + 2];
  const abx = R[b] - ax, aby = R[b + 1] - ay, abz = R[b + 2] - az, acx = R[c] - ax, acy = R[c + 1] - ay, acz = R[c + 2] - az;
  const apx = x - ax, apy = y - ay, apz = z - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  const at = (u: number, v: number) => {
    const x = apx - u * abx - v * acx, y = apy - u * aby - v * acy, z = apz - u * abz - v * acz;
    return x * x + y * y + z * z;
  };
  if (d1 <= 0 && d2 <= 0) return at(0, 0);
  const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return at(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
  const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return at(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const t = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return at(1 - t, t);
  }
  const den = 1 / (va + vb + vc);
  return at(vb * den, vc * den);
}

/**
 * Rotation part of a 3x3 matrix A (row-major), by the quaternion iteration of Mueller et al. 2016 ("A Robust Method
 * to Extract the Rotational Part of Deformations"), warm-started from and written back to q[o..o+3]. R gets the
 * rotation matrix (row-major).
 */
function extractRotation(A: Float64Array, q: Float64Array, o: number, R: Float64Array): void {
  let x = q[o], y = q[o + 1], z = q[o + 2], w = q[o + 3];
  for (let it = 0; it < 12; it++) {
    // R from q
    const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
    R[0] = 1 - 2 * (yy + zz); R[1] = 2 * (xy - wz); R[2] = 2 * (xz + wy);
    R[3] = 2 * (xy + wz); R[4] = 1 - 2 * (xx + zz); R[5] = 2 * (yz - wx);
    R[6] = 2 * (xz - wy); R[7] = 2 * (yz + wx); R[8] = 1 - 2 * (xx + yy);
    // omega = sum_i r_i x a_i / |sum_i r_i . a_i| over columns i
    let ox = 0, oy = 0, oz = 0, dot = 0;
    for (let i = 0; i < 3; i++) {
      const rx = R[i], ry = R[3 + i], rz = R[6 + i], ax = A[i], ay = A[3 + i], az = A[6 + i];
      ox += ry * az - rz * ay;
      oy += rz * ax - rx * az;
      oz += rx * ay - ry * ax;
      dot += rx * ax + ry * ay + rz * az;
    }
    const s = 1 / (Math.abs(dot) + 1e-12);
    ox *= s;
    oy *= s;
    oz *= s;
    const ang = Math.hypot(ox, oy, oz);
    if (ang < 1e-9) break;
    const h = Math.sin(ang / 2) / ang, cw = Math.cos(ang / 2), ux = ox * h, uy = oy * h, uz = oz * h;
    // q = dq * q
    const nx = cw * x + ux * w + uy * z - uz * y;
    const ny = cw * y - ux * z + uy * w + uz * x;
    const nz = cw * z + ux * y - uy * x + uz * w;
    const nw = cw * w - ux * x - uy * y - uz * z;
    const nl = Math.hypot(nx, ny, nz, nw) || 1;
    x = nx / nl;
    y = ny / nl;
    z = nz / nl;
    w = nw / nl;
  }
  q[o] = x;
  q[o + 1] = y;
  q[o + 2] = z;
  q[o + 3] = w;
  const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
  R[0] = 1 - 2 * (yy + zz); R[1] = 2 * (xy - wz); R[2] = 2 * (xz + wy);
  R[3] = 2 * (xy + wz); R[4] = 1 - 2 * (xx + zz); R[5] = 2 * (yz - wx);
  R[6] = 2 * (xz - wy); R[7] = 2 * (yz + wx); R[8] = 1 - 2 * (xx + yy);
}
