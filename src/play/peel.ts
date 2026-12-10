/**
 * One continuous spiral peel, cut from the top pole down to the bottom pole, simulated as a 3-row ribbon of
 * particles (position-based dynamics). Nodes run along the spiral; each node has 3 particles across the strip
 * (upper edge, middle, lower edge). Nodes [0, front) are peeled and free; nodes [front, n) are still on the fruit
 * and pinned to their rest positions, which turn with the fruit.
 * Like a real one-piece peel, the spiral starts from a small cap at the top (with the stem on it) and ends in a cap
 * at the bottom. A cap is bounded by the first turn's cut line, so it is slightly snail-shaped (its radius grows from
 * capFrac * delta to delta around the pole) and the strip starts at a good width instead of a point. Each cap is a
 * stiff disc of particles joined to the end of the strip along the step in its rim.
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

const ROWS = 3;
const TAU = Math.PI * 2;
export const CAP_M = 10; // segments per cap ring; each ring has CAP_M + 1 particles (both ends of the step)
const CAP_N = 3 + 2 * CAP_M; // centre + two rings
const CAP_FRAC = 0.45; // cap radius at the start of the strip, as a fraction of the band height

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
  readonly cap: [number, number]; // first particle of the top / bottom cap (centre, ring at delta/2, ring at delta)
  readonly partNode: Int32Array; // strip node each particle belongs to (caps count as the end nodes)
  front = 0;
  angle = 0; // fruit turn A
  lift = 0; // fruit lift L
  groundY = 0;
  grabbed = -1;
  readonly grabTarget = { x: 0, y: 0, z: 0 };

  private readonly cons: Int32Array;
  private readonly consL: Float32Array;
  private readonly consK: Float32Array;
  private readonly delta: number; // band height per turn (radians of polar angle)
  private readonly hashHead = new Int32Array(8192);
  private readonly hashNext: Int32Array;

  constructor(readonly shape: FruitShape, readonly p: PeelParams) {
    const T = p.turns;
    this.delta = Math.PI / (T + 1);

    // node placement: equal arc length along a jump-free proxy of the centre line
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

    // rest geometry
    this.rest = new Float32Array(this.np * 3);
    this.restN = new Float32Array(this.np * 3);
    for (let i = 0; i < this.n; i++)
      for (let a = 0; a < ROWS; a++) {
        const th = this.theta(this.nodeU[i], a / (ROWS - 1)), ph = TAU * this.nodeU[i];
        const r = this.rMid(th), j = (i * ROWS + a) * 3;
        const dx = Math.sin(th) * Math.cos(ph), dy = Math.cos(th), dz = Math.sin(th) * Math.sin(ph);
        this.rest[j] = r * dx;
        this.rest[j + 1] = shape.cy + r * dy;
        this.rest[j + 2] = r * dz;
        this.restN[j] = dx;
        this.restN[j + 1] = dy;
        this.restN[j + 2] = dz;
      }

    // caps: centre on the pole, an inner ring at half the radius and the rim; rim particle 0 and M sit on the
    // two corners of the strip's end
    for (let c = 0; c < 2; c++)
      for (let q = 0; q < CAP_N; q++) {
        const ring = q === 0 ? 0 : q <= CAP_M + 1 ? 0.5 : 1, m = q === 0 ? 0 : q <= CAP_M + 1 ? q - 1 : q - CAP_M - 2;
        const th0 = ring * this.capRadius(m / CAP_M), th = c === 0 ? th0 : Math.PI - th0;
        const ph = c === 0 ? (TAU * m) / CAP_M : (-TAU * m) / CAP_M;
        const r = this.rMid(th), j = (this.cap[c] + q) * 3;
        const dx = Math.sin(th) * Math.cos(ph), dy = Math.cos(th), dz = Math.sin(th) * Math.sin(ph);
        this.rest[j] = r * dx;
        this.rest[j + 1] = shape.cy + r * dy;
        this.rest[j + 2] = r * dz;
        this.restN[j] = dx;
        this.restN[j + 1] = dy;
        this.restN[j + 2] = dz;
      }
    this.partNode = new Int32Array(this.np);
    for (let k = 0; k < this.np; k++) this.partNode[k] = k < this.cap[0] ? (k / ROWS) | 0 : k < this.cap[1] ? -1 : this.n;

    // constraints: [a, b] pairs with rest length and stiffness
    const C: number[] = [], K: number[] = [];
    const add = (i: number, a: number, j: number, b: number, k: number) => {
      if (j >= this.n) return;
      C.push(i * ROWS + a, j * ROWS + b);
      K.push(k);
    };
    for (let i = 0; i < this.n; i++) {
      for (let a = 0; a < ROWS; a++) {
        add(i, a, i + 1, a, 1); // along
        add(i, a, i + 2, a, 0.5); // bending along: soft enough to drape, stiff enough to keep its spiral curl
        add(i, a, i + 4, a, 0.12); // ...and no sharp kinks
      }
      for (let a = 0; a < ROWS - 1; a++) {
        add(i, a, i, a + 1, 1); // across
        add(i, a, i + 1, a + 1, 0.7); // shear
        add(i, a + 1, i + 1, a, 0.7);
      }
      add(i, 0, i, 2, 0.5); // bending across: keeps the strip's curved cross-section
    }
    const pair = (a: number, b: number, k: number) => {
      C.push(a, b);
      K.push(k);
    };
    for (let c = 0; c < 2; c++) {
      const c0 = this.cap[c], end = c === 0 ? 0 : this.n - 1, next = c === 0 ? 1 : this.n - 2;
      for (let a = 0; a < CAP_N; a++) for (let b = a + 1; b < CAP_N; b++) pair(c0 + a, c0 + b, 0.9); // a stiff disc
      const rim = c0 + CAP_M + 2, rimEnd = rim + CAP_M, in0 = c0 + 1, inEnd = c0 + 1 + CAP_M;
      // the step in the rim is the strip's first cross-section (top: rim0 = upper edge; bottom: rim0 = lower edge)
      const r0row = c === 0 ? 0 : ROWS - 1, rMrow = ROWS - 1 - r0row;
      pair(rim, end * ROWS + r0row, 1);
      pair(rimEnd, end * ROWS + rMrow, 1);
      for (let a = 0; a < ROWS; a++) {
        pair(in0, end * ROWS + a, 0.8);
        pair(inEnd, end * ROWS + a, 0.8);
        pair(rim, next * ROWS + a, 0.6);
        pair(rimEnd, next * ROWS + a, 0.6);
        pair(c0, end * ROWS + a, 0.5);
      }
    }
    this.cons = Int32Array.from(C);
    this.consK = Float32Array.from(K);
    this.consL = new Float32Array(K.length);
    for (let c = 0; c < K.length; c++) {
      const a = this.cons[2 * c] * 3, b = this.cons[2 * c + 1] * 3;
      this.consL[c] = Math.hypot(this.rest[b] - this.rest[a], this.rest[b + 1] - this.rest[a + 1], this.rest[b + 2] - this.rest[a + 2]);
    }

    this.P = new Float32Array(this.np * 3);
    this.Q = new Float32Array(this.np * 3);
    this.w = new Float32Array(this.np);
    this.hashNext = new Int32Array(this.np);
    this.reset();
  }

  /** Rewrap: every node back on the fruit. */
  reset(): void {
    this.front = 0;
    this.grabbed = -1;
    this.w.fill(0);
    this.pinAll();
    this.Q.set(this.P);
  }

  get done(): boolean {
    return this.front >= this.n;
  }

  // ---- spiral geometry ----
  /** Upper and lower polar boundary of the strip at spiral position u. The caps cover theta < delta and
   *  theta > pi - delta, so the first and last turn taper to zero width where they meet them. */
  up(u: number): number {
    return u < 1 ? this.capRadius(u) : u * this.delta;
  }
  lo(u: number): number {
    const T = this.p.turns;
    return u > T - 1 ? Math.PI - this.capRadius(T - u) : (u + 1) * this.delta;
  }
  /** Cap rim radius (polar angle from the pole) at fraction f of the way around: the first turn's cut line. */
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
  private proxy(u: number): [number, number, number] {
    const th = (u + 0.5) * this.delta, ph = TAU * u, r = this.rMid(th);
    return [r * Math.sin(th) * Math.cos(ph), r * Math.cos(th), r * Math.sin(th) * Math.sin(ph)];
  }
  /** Polar angle below which the fruit is bare at fruit-space azimuth phi (the cut line at the peel front). */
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

  /** Peel node `front` off the fruit (with a small push away from the surface). */
  detachNext(kick = 0.25, dt = 1 / 600): void {
    if (this.front >= this.n) return;
    const i = this.front++;
    const c = Math.cos(this.angle), s = Math.sin(this.angle);
    const parts: number[] = [i * ROWS, i * ROWS + 1, i * ROWS + 2];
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
  frontLift(): number {
    if (this.front === 0 || this.front >= this.n) return 0;
    const k = (this.front - 1) * ROWS + 1, j = k * 3, tmp = new Float32Array(3);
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

  /** World azimuth (about the fruit axis) of the last peeled node, or NaN if it is too close to the axis. */
  pullAzimuth(): number {
    if (this.front === 0) return NaN;
    const j = ((this.front - 1) * ROWS + 1) * 3;
    const x = this.P[j], z = this.P[j + 2];
    return Math.hypot(x, z) < 0.05 ? NaN : Math.atan2(z, x);
  }

  /** Fruit-space azimuth of node i. */
  nodePhi(i: number): number {
    return TAU * this.nodeU[Math.min(i, this.n - 1)];
  }

  // ---- simulation ----
  step(dt: number, substeps = 10, iterations = 3): void {
    this.pinAll();
    const sdt = dt / substeps, g = this.p.gravity * sdt * sdt, damp = Math.exp(-1.2 * sdt);
    const P = this.P, Q = this.Q, w = this.w;
    const gi = this.grabbed;
    for (let s = 0; s < substeps; s++) {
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
      // fruit: bare flesh above the cut line, the still-attached rind below it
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
          this.friction(j, nx, ny, nz, 0.5);
        }
      }
      // ground
      if (P[j + 1] < y0) {
        P[j + 1] = y0;
        this.friction(j, 0, 1, 0, 0.6);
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
    const r = this.p.thick * 0.8, cs = 2 * r, min2 = cs * cs, mask = head.length - 1;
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
