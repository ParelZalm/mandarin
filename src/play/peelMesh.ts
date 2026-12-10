import * as THREE from "three";
import { CAP_M, PEEL_ROWS, PeelSim } from "./peel";

const SUB = 6; // render samples per node segment (Catmull-Rom between nodes)
const KS = 2; // render samples per gap between particle rows
const K = (PEEL_ROWS - 1) * KS + 1; // render samples across the strip (Catmull-Rom through the particle rows)
const MIDROW = (PEEL_ROWS - 1) >> 1;
/** Across-strip Catmull-Rom weights (and their derivatives) per sample, over the particle rows; the curve is
 *  extended past the edge rows quadratically, so the curvature (and the shading) carries right to the edges. */
const CW: Float32Array[] = [], CD: Float32Array[] = [];
for (let k = 0; k < K; k++) {
  const x = k / KS, r = Math.min(Math.floor(x), PEEL_ROWS - 2), t = x - r, t2 = t * t, t3 = t2 * t;
  const w = new Float32Array(PEEL_ROWS), d = new Float32Array(PEEL_ROWS);
  const b = [0.5 * (-t + 2 * t2 - t3), 0.5 * (2 - 5 * t2 + 3 * t3), 0.5 * (t + 4 * t2 - 3 * t3), 0.5 * (-t2 + t3)];
  const db = [0.5 * (-1 + 4 * t - 3 * t2), 0.5 * (-10 * t + 9 * t2), 0.5 * (1 + 8 * t - 9 * t2), 0.5 * (-2 * t + 3 * t2)];
  for (let q = 0; q < 4; q++) {
    const idx = r - 1 + q;
    const add = (arr: Float32Array, v: number) => {
      if (idx < 0) {
        arr[0] += 3 * v;
        arr[1] -= 3 * v;
        arr[2] += v;
      } else if (idx >= PEEL_ROWS) {
        arr[PEEL_ROWS - 1] += 3 * v;
        arr[PEEL_ROWS - 2] -= 3 * v;
        arr[PEEL_ROWS - 3] += v;
      } else arr[idx] += v;
    };
    add(w, b[q]);
    add(d, db[q]);
  }
  CW.push(w);
  CD.push(d);
}
const CAP_N = 3 + 2 * CAP_M;
const CAP_V = 2 * CAP_N + 2 * (CAP_M + 1); // per cap: outer + inner surface (centre, 2 rings) and the rim wall
const MARGIN = 0.0025; // strips overlap a hair along the tear lines, so the intact fruit shows no cracks
const JAG = [
  [0.16, 0.013],
  [0.06, 0.006],
  [0.024, 0.0022],
]; // [wavelength, amplitude] of the ragged tear line (world units)

/** Smooth 3D value noise in [-1, 1]. */
function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x: number, y: number, z: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const s = (t: number) => t * t * (3 - 2 * t);
  const fx = s(x - ix), fy = s(y - iy), fz = s(z - iz);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(ix + dx, iy + dy, iz + dz);
  return 2 * l(
    l(l(c(0, 0, 0), c(1, 0, 0), fx), l(c(0, 1, 0), c(1, 1, 0), fx), fy),
    l(l(c(0, 0, 1), c(1, 0, 1), fx), l(c(0, 1, 1), c(1, 1, 1), fx), fy),
    fz,
  ) - 1;
}

/**
 * Renders the peel ribbon as a solid strip: outer skin, inner pith and both edges, rebuilt from the particles every
 * frame. Static-ish per-vertex attributes carry each vertex's rest position on the fruit (aRest), so the procedural
 * rind pattern stays glued to the material, and the distance to both edges plus the spiral position (aEdge), so the
 * shader can show the white albedo along edges that have actually been torn. Both are refreshed when the tear line
 * moves.
 *
 * The edges are ragged: every edge sample is pushed across the strip by a noise of its rest position. The two strips
 * meeting at a tear line sample the same noise, so on the fruit they still fit.
 *
 * The buffers are sized for the simulation's node capacity; only the nodes in use are built and drawn (the caps come
 * first in the index, so a draw range cuts the strip off at its end), and where the peel broke the quads of that
 * node span are left out.
 */
export class PeelMesh {
  readonly mesh: THREE.Mesh;
  private readonly L: number;
  private readonly rows: Float32Array[]; // per row: L samples x 3
  private readonly pos: Float32Array;
  private readonly nrm: Float32Array;
  private readonly aRest: THREE.BufferAttribute;
  private readonly aEdge: THREE.BufferAttribute;
  private readonly restC: Float32Array;
  private readonly jag: [Float32Array, Float32Array]; // per column: offset of the upper / lower edge (world units)
  private readonly colU: Float32Array; // spiral position per column
  private sign = 1;
  private capBase = 0;
  private readonly capSign: [number, number] = [1, 1];
  private readonly capRho: [number, number]; // distance from the fruit centre to each cap centre at rest (world)
  private unit = 1;
  private edges = true;
  private tearVersion = -1;
  private readonly uniforms: { uFrontU: { value: number }; uStarted: { value: number } } | undefined;
  private readonly index: THREE.BufferAttribute;
  private readonly pristine: Uint32Array; // the full index (no breaks)
  private readonly capsLen: number; // indices of the caps (first in the index)
  private readonly colLen: number; // indices per strip column
  private topoVersion = -1;
  private cutSig = "";
  /** Per strip node: 1 solid .. 0 gone (the caps follow the first / last node). Set fadeDirty after changing it. */
  readonly fade: Float32Array;
  fadeDirty = true;
  private readonly aFade: THREE.BufferAttribute;

  constructor(private readonly sim: PeelSim, material: THREE.Material, private readonly fruitR: number) {
    this.L = (sim.n - 1) * SUB + 1;
    this.rows = Array.from({ length: PEEL_ROWS }, () => new Float32Array(this.L * 3));
    this.capBase = this.L * K * 2 + this.L * 4;
    const nv = this.capBase + 2 * CAP_V;
    this.capRho = [0, 1].map((c) => {
      const j = sim.cap[c] * 3;
      return Math.hypot(sim.rest[j], sim.rest[j + 1] - sim.shape.cy, sim.rest[j + 2]);
    }) as [number, number];
    this.pos = new Float32Array(nv * 3);
    this.nrm = new Float32Array(nv * 3);
    this.jag = [new Float32Array(this.L), new Float32Array(this.L)];
    this.colU = new Float32Array(this.L);
    this.fade = new Float32Array(sim.n).fill(1);
    this.uniforms = (material.userData as { peel?: PeelMesh["uniforms"] }).peel;

    // orientation, from the rest particles (fruit space, centred, in fruit radii)
    this.restC = new Float32Array(sim.rest.length);
    this.fillRestC();
    this.unit = 1 / fruitR;
    this.edges = false;
    this.build(this.restC);
    const Lm = this.cols() >> 1, mid = this.vOuter(Lm, K >> 1) * 3;
    for (let c = 0; c < 2; c++) {
      const o = this.vCap(c, 0, 0) * 3; // cap centre: its normal must point away from the fruit
      this.capSign[c] = this.restC[sim.cap[c] * 3 + 1] * this.nrm[o + 1] >= 0 ? 1 : -1;
    }
    const out = this.pos[mid] * this.nrm[mid] + this.pos[mid + 1] * this.nrm[mid + 1] + this.pos[mid + 2] * this.nrm[mid + 2];
    this.sign = out >= 0 ? 1 : -1;
    this.build(this.restC, 0.05); // with thickness, so the edge walls have area for the winding test below
    const wind = this.pos.slice();
    this.unit = 1;
    this.edges = true;

    const aInfo = new Float32Array(nv * 2);
    for (let j = 0; j < this.L; j++) {
      for (let k = 0; k < K; k++) {
        aInfo.set([0, 0], this.vOuter(j, k) * 2);
        aInfo.set([1, 1], this.vInner(j, k) * 2);
      }
      for (let e = 0; e < 2; e++) {
        aInfo.set([2, 0], this.vWall(e, j, 0) * 2);
        aInfo.set([2, 1], this.vWall(e, j, 1) * 2);
      }
    }
    for (let c = 0; c < 2; c++) {
      for (let q = 0; q < CAP_N; q++) {
        aInfo.set([0, 0], this.vCap(c, 0, q) * 2);
        aInfo.set([1, 1], this.vCap(c, 1, q) * 2);
      }
      for (let m = 0; m <= CAP_M; m++) {
        aInfo.set([2, 0], this.vCapWall(c, m, 0) * 2);
        aInfo.set([2, 1], this.vCapWall(c, m, 1) * 2);
      }
    }

    // triangles, wound so the geometric normal agrees with the shading normal: per cap triangle, and for the strip
    // once per kind of quad (outer, inner, each edge wall), from one in the middle (they all run the same way)
    const flipOf = (a: number, b: number, c: number) => {
      const ga = a * 3, gb = b * 3, gc = c * 3;
      const ux = wind[gb] - wind[ga], uy = wind[gb + 1] - wind[ga + 1], uz = wind[gb + 2] - wind[ga + 2];
      const vx = wind[gc] - wind[ga], vy = wind[gc + 1] - wind[ga + 1], vz = wind[gc + 2] - wind[ga + 2];
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      return cx * this.nrm[ga] + cy * this.nrm[ga + 1] + cz * this.nrm[ga + 2] < 0;
    };
    const idx: number[] = [];
    const quad = (a: number, b: number, c: number, d: number, flip = flipOf(a, b, c)) => {
      // corners: a(j,s) b(j+1,s) c(j,s+1) d(j+1,s+1)
      if (flip) idx.push(a, d, b, a, c, d);
      else idx.push(a, b, d, a, d, c);
    };
    for (let c = 0; c < 2; c++) {
      for (let f = 0; f < 2; f++)
        for (let m = 0; m < CAP_M; m++) {
          const m1 = m + 1, cv = (q: number) => this.vCap(c, f, q);
          const tri = (a: number, b: number, d: number) => {
            if (flipOf(a, b, d)) idx.push(a, d, b);
            else idx.push(a, b, d);
          };
          tri(cv(0), cv(1 + m), cv(1 + m1)); // centre fan to the inner ring
          quad(cv(1 + m), cv(1 + m1), cv(CAP_M + 2 + m), cv(CAP_M + 2 + m1)); // inner ring to the rim
        }
      for (let m = 0; m < CAP_M; m++)
        quad(this.vCapWall(c, m, 0), this.vCapWall(c, m + 1, 0), this.vCapWall(c, m, 1), this.vCapWall(c, m + 1, 1));
    }
    this.capsLen = idx.length;
    const fO = flipOf(this.vOuter(Lm, K >> 1), this.vOuter(Lm + 1, K >> 1), this.vOuter(Lm, (K >> 1) + 1));
    const fI = flipOf(this.vInner(Lm, K >> 1), this.vInner(Lm + 1, K >> 1), this.vInner(Lm, (K >> 1) + 1));
    const fW = [0, 1].map((e) => flipOf(this.vWall(e, Lm, 0), this.vWall(e, Lm + 1, 0), this.vWall(e, Lm, 1)));
    for (let j = 0; j < this.L - 1; j++) {
      for (let k = 0; k < K - 1; k++) {
        quad(this.vOuter(j, k), this.vOuter(j + 1, k), this.vOuter(j, k + 1), this.vOuter(j + 1, k + 1), fO);
        quad(this.vInner(j, k), this.vInner(j + 1, k), this.vInner(j, k + 1), this.vInner(j + 1, k + 1), fI);
      }
      for (let e = 0; e < 2; e++) quad(this.vWall(e, j, 0), this.vWall(e, j + 1, 0), this.vWall(e, j, 1), this.vWall(e, j + 1, 1), fW[e]);
    }
    this.colLen = (idx.length - this.capsLen) / (this.L - 1);
    this.pristine = Uint32Array.from(idx);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("normal", new THREE.BufferAttribute(this.nrm, 3).setUsage(THREE.DynamicDrawUsage));
    this.aRest = new THREE.BufferAttribute(new Float32Array(nv * 3), 3);
    this.aEdge = new THREE.BufferAttribute(new Float32Array(nv * 3), 3);
    geo.setAttribute("aRest", this.aRest);
    geo.setAttribute("aInfo", new THREE.BufferAttribute(aInfo, 2));
    geo.setAttribute("aEdge", this.aEdge);
    this.aFade = new THREE.BufferAttribute(new Float32Array(nv).fill(1), 1);
    geo.setAttribute("aFade", this.aFade);
    this.index = new THREE.BufferAttribute(this.pristine.slice(), 1);
    geo.setIndex(this.index);
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.update();
  }

  /** Columns in use (the strip ends at the simulation's last active node). */
  private cols(): number {
    return (this.sim.nEnd - 1) * SUB + 1;
  }

  /** Draw only the strip in use, and leave out the node spans where the peel broke. */
  private refreshTopology(): void {
    const sim = this.sim, idx = this.index.array as Uint32Array;
    let sig = "";
    for (let c = 1; c < sim.nEnd; c++) if (sim.cut[c]) sig += c + ",";
    if (sig !== this.cutSig) {
      this.cutSig = sig;
      idx.set(this.pristine);
      for (let c = 1; c < sim.nEnd; c++) {
        if (!sim.cut[c]) continue;
        const a = this.capsLen + (c - 1) * SUB * this.colLen;
        idx.fill(0, a, a + SUB * this.colLen);
      }
      this.index.needsUpdate = true;
    }
    this.mesh.geometry.setDrawRange(0, this.capsLen + (this.cols() - 1) * this.colLen);
  }

  private vOuter(j: number, k: number) {
    return j * K + k;
  }
  private vInner(j: number, k: number) {
    return this.L * K + j * K + k;
  }
  private vWall(e: number, j: number, side: number) {
    return this.L * K * 2 + e * this.L * 2 + j * 2 + side;
  }
  /** Cap c, face f (0 outer, 1 inner), particle q (0 centre, 1..M+1 inner ring, M+2..2M+2 rim). */
  private vCap(c: number, f: number, q: number) {
    return this.capBase + c * CAP_V + f * CAP_N + q;
  }
  private vCapWall(c: number, m: number, side: number) {
    return this.capBase + c * CAP_V + 2 * CAP_N + m * 2 + side;
  }

  private fillRestC(): void {
    const sim = this.sim, R = this.fruitR;
    for (let k = 0; k < sim.np; k++) {
      this.restC[k * 3] = sim.rest[k * 3] / R;
      this.restC[k * 3 + 1] = (sim.rest[k * 3 + 1] - sim.shape.cy) / R;
      this.restC[k * 3 + 2] = sim.rest[k * 3 + 2] / R;
    }
  }

  /** The tear line moved (or the peel was rewrapped): new edge noise, rest coordinates and edge distances. */
  private refreshRest(): void {
    const sim = this.sim, R = this.fruitR, T = sim.tEnd, L = this.cols();
    for (let j = 0; j < L; j++) {
      const i = Math.min(Math.floor(j / SUB), sim.nEnd - 2), t = j / SUB - i;
      this.colU[j] = sim.nodeU[i] * (1 - t) + sim.nodeU[i + 1] * t;
    }
    this.fillRestC();
    this.unit = 1 / R;
    this.edges = false;
    this.build(this.restC);
    // ragged edges: noise at each edge sample's rest position, faded out where the strip meets a cap
    const ramp = (b: number) => Math.max(0, Math.min(1, (b - 1) / 0.2)) * Math.max(0, Math.min(1, (T - b) / 0.2));
    for (let e = 0; e < 2; e++)
      for (let j = 0; j < L; j++) {
        const o = this.vOuter(j, e === 0 ? 0 : K - 1) * 3;
        const x = this.pos[o] * R, y = this.pos[o + 1] * R, z = this.pos[o + 2] * R;
        let v = 0;
        for (const [lam, amp] of JAG) v += amp * vnoise(x / lam + 17.3, y / lam, z / lam - 5.1);
        this.jag[e][j] = v * ramp(this.colU[j] + e);
      }
    this.edges = true;
    this.build(this.restC);
    const rest = this.aRest.array as Float32Array, edge = this.aEdge.array as Float32Array, pos = this.pos;
    rest.set(pos);
    // distance (world) of every vertex from the strip's upper and lower edge, and its spiral position
    for (let j = 0; j < L; j++) {
      const ds: number[] = [0];
      for (let k = 1; k < K; k++) {
        const a = this.vOuter(j, k - 1) * 3, b = this.vOuter(j, k) * 3;
        ds.push(ds[k - 1] + Math.hypot(pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]) * R);
      }
      const W = ds[K - 1], u = this.colU[j];
      for (let k = 0; k < K; k++) {
        edge.set([ds[k], W - ds[k], u], this.vOuter(j, k) * 3);
        edge.set([ds[k], W - ds[k], u], this.vInner(j, k) * 3);
      }
      for (let s = 0; s < 2; s++) {
        edge.set([0, W, u], this.vWall(0, j, s) * 3);
        edge.set([W, 0, u], this.vWall(1, j, s) * 3);
      }
    }
    // caps: the rim is the edge (top: an upper edge, torn as soon as the peel starts; bottom: a lower edge)
    for (let c = 0; c < 2; c++) {
      const c0 = sim.cap[c], far = 9;
      const rimD = (q: number) => {
        const m = q === 0 ? -1 : q <= CAP_M + 1 ? q - 1 : q - CAP_M - 2;
        if (q >= CAP_M + 2) return 0;
        const a = (c0 + q) * 3, rims = m < 0 ? Array.from({ length: CAP_M + 1 }, (_, i) => i) : [m];
        let d = 0;
        for (const r of rims) {
          const b = (c0 + CAP_M + 2 + r) * 3;
          d += Math.hypot(sim.rest[b] - sim.rest[a], sim.rest[b + 1] - sim.rest[a + 1], sim.rest[b + 2] - sim.rest[a + 2]);
        }
        return d / rims.length;
      };
      for (let q = 0; q < CAP_N; q++) {
        const m = q === 0 ? CAP_M / 2 : q <= CAP_M + 1 ? q - 1 : q - CAP_M - 2;
        const u = c === 0 ? m / CAP_M : T - m / CAP_M, d = rimD(q);
        const v = c === 0 ? [d, far, u] : [far, d, u];
        for (let f = 0; f < 2; f++) edge.set(v, this.vCap(c, f, q) * 3);
      }
      for (let m = 0; m <= CAP_M; m++) {
        const u = c === 0 ? m / CAP_M : T - m / CAP_M, v = c === 0 ? [0, far, u] : [far, 0, u];
        for (let s = 0; s < 2; s++) edge.set(v, this.vCapWall(c, m, s) * 3);
      }
    }
    this.unit = 1;
    this.aRest.needsUpdate = true;
    this.aEdge.needsUpdate = true;
  }

  /** Rebuild positions and normals from the simulation. */
  update(): void {
    if (this.topoVersion !== this.sim.topoVersion) {
      this.topoVersion = this.sim.topoVersion;
      this.refreshTopology();
    }
    if (this.tearVersion !== this.sim.tearVersion) {
      this.tearVersion = this.sim.tearVersion;
      this.refreshRest();
    }
    if (this.uniforms) {
      const s = this.sim;
      this.uniforms.uFrontU.value = s.done ? 1e6 : s.nodeU[s.front];
      this.uniforms.uStarted.value = s.front > 0 ? 1 : 0;
    }
    if (this.fadeDirty) this.refreshFade();
    this.build(this.sim.P, this.sim.p.thick);
    this.attachedNormals();
    const g = this.mesh.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.normal.needsUpdate = true;
  }

  private refreshFade(): void {
    this.fadeDirty = false;
    const a = this.aFade.array as Float32Array, f = this.fade, n = this.sim.nEnd;
    for (let j = 0, L = this.cols(); j < L; j++) {
      const v = f[Math.min(Math.floor(j / SUB), n - 1)];
      for (let k = 0; k < K; k++) {
        a[this.vOuter(j, k)] = v;
        a[this.vInner(j, k)] = v;
      }
      for (let e = 0; e < 2; e++) for (let side = 0; side < 2; side++) a[this.vWall(e, j, side)] = v;
    }
    for (let c = 0; c < 2; c++) {
      const v = f[c === 0 ? 0 : n - 1];
      for (let f2 = 0; f2 < 2; f2++) for (let q = 0; q < CAP_N; q++) a[this.vCap(c, f2, q)] = v;
      for (let m = 0; m <= CAP_M; m++) for (let side = 0; side < 2; side++) a[this.vCapWall(c, m, side)] = v;
    }
    this.aFade.needsUpdate = true;
  }

  /**
   * Where the rind still sits on the fruit, shade it with the fruit's own surface normal (a surface of revolution
   * r(theta)) instead of each strip's interpolated one, so neighbouring strips match exactly and the intact fruit
   * shows no seams. Blends back to the strip's normal over the last nodes before the peel front.
   */
  private attachedNormals(): void {
    const sim = this.sim, pos = this.pos, nrm = this.nrm, cy = sim.shape.cy + sim.lift, eps = 0.01;
    const j0 = Math.max(0, sim.front * SUB), L = this.cols();
    for (let j = j0; j < L; j++) {
      const wgt = sim.front === 0 ? 1 : Math.min(1, (j / SUB - sim.front) / 2.5);
      if (wgt <= 0) continue;
      for (let k = 0; k < K; k++) {
        const io = this.vOuter(j, k) * 3, ii = this.vInner(j, k) * 3;
        const x = (pos[io] + pos[ii]) / 2, y = (pos[io + 1] + pos[ii + 1]) / 2 - cy, z = (pos[io + 2] + pos[ii + 2]) / 2;
        const d = Math.hypot(x, y, z), hz = Math.hypot(x, z);
        if (d < 1e-6 || hz < 1e-6) continue;
        const th = Math.acos(Math.max(-1, Math.min(1, y / d))), ct = Math.cos(th), st = Math.sin(th);
        const dr = (sim.shape.rFlesh(th + eps) - sim.shape.rFlesh(th - eps)) / (2 * eps) / d;
        const hx = x / hz, hzz = z / hz;
        // e_r - (r'/r) e_theta
        let nx = st * hx - dr * ct * hx, ny = ct + dr * st, nz = st * hzz - dr * ct * hzz;
        const nl = Math.hypot(nx, ny, nz);
        nx = nx / nl;
        ny = ny / nl;
        nz = nz / nl;
        let ox = nrm[io] + (nx - nrm[io]) * wgt, oy = nrm[io + 1] + (ny - nrm[io + 1]) * wgt, oz = nrm[io + 2] + (nz - nrm[io + 2]) * wgt;
        const ol = Math.hypot(ox, oy, oz) || 1;
        ox /= ol;
        oy /= ol;
        oz /= ol;
        nrm[io] = ox;
        nrm[io + 1] = oy;
        nrm[io + 2] = oz;
        nrm[ii] = -ox;
        nrm[ii + 1] = -oy;
        nrm[ii + 2] = -oz;
      }
    }
  }

  private build(src: Float32Array, thick = 0): void {
    const sim = this.sim, n = sim.nEnd, L = this.cols(), rows = this.rows, segA = sim.segA, segB = sim.segB;
    // 1) along: Catmull-Rom through the nodes, per row (each piece on its own)
    for (let a = 0; a < PEEL_ROWS; a++) {
      const R = rows[a];
      for (let i = 0; i < n - 1; i++) {
        const i0 = Math.max(i - 1, segA[i]), i3 = Math.max(i + 1, Math.min(i + 2, segB[i] - 1));
        const p0 = (i0 * PEEL_ROWS + a) * 3, p1 = (i * PEEL_ROWS + a) * 3, p2 = ((i + 1) * PEEL_ROWS + a) * 3, p3 = (i3 * PEEL_ROWS + a) * 3;
        for (let s = 0; s < SUB; s++) {
          const t = s / SUB, t2 = t * t, t3 = t2 * t, o = (i * SUB + s) * 3;
          for (let c = 0; c < 3; c++) {
            const P0 = src[p0 + c], P1 = src[p1 + c], P2 = src[p2 + c], P3 = src[p3 + c];
            R[o + c] = 0.5 * (2 * P1 + (-P0 + P2) * t + (2 * P0 - 5 * P1 + 4 * P2 - P3) * t2 + (-P0 + 3 * P1 - 3 * P2 + P3) * t3);
          }
        }
      }
      const last = ((n - 1) * PEEL_ROWS + a) * 3, o = (L - 1) * 3;
      R[o] = src[last];
      R[o + 1] = src[last + 1];
      R[o + 2] = src[last + 2];
    }
    // 2) across: quadratic through the rows; normal from the across tangent and the middle row's along tangent
    const R1 = rows[MIDROW], pos = this.pos, nrm = this.nrm, h = thick / 2, sg = this.sign, unit = this.unit;
    const [jagUp, jagLo] = this.jag, edges = this.edges;
    for (let j = 0; j < L; j++) {
      // along tangent, within the piece
      const i = Math.min(Math.floor(j / SUB), n - 1), lo = segA[i] * SUB, hi = Math.max((segB[i] - 1) * SUB, j);
      const jm = Math.max(j - 1, lo, 0) * 3, jp = Math.min(j + 1, hi, L - 1) * 3, o = j * 3;
      const tux = R1[jp] - R1[jm], tuy = R1[jp + 1] - R1[jm + 1], tuz = R1[jp + 2] - R1[jm + 2];
      for (let k = 0; k < K; k++) {
        const cw = CW[k], cd = CD[k];
        let mx = 0, my = 0, mz = 0, tvx = 0, tvy = 0, tvz = 0;
        for (let a = 0; a < PEEL_ROWS; a++) {
          const R = rows[a], wa = cw[a], da = cd[a];
          if (wa !== 0) {
            mx += wa * R[o];
            my += wa * R[o + 1];
            mz += wa * R[o + 2];
          }
          if (da !== 0) {
            tvx += da * R[o];
            tvy += da * R[o + 1];
            tvz += da * R[o + 2];
          }
        }
        let nx = tvy * tuz - tvz * tuy, ny = tvz * tux - tvx * tuz, nz = tvx * tuy - tvy * tux;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx = (nx / nl) * sg;
        ny = (ny / nl) * sg;
        nz = (nz / nl) * sg;
        const edge = k === 0 || k === K - 1;
        const tl = Math.hypot(tvx, tvy, tvz) || 1;
        if (edge && edges) {
          // ragged tear line (same world offset for both strips that meet there) plus a hair of overlap
          const off = (k === 0 ? jagUp[j] - MARGIN : jagLo[j] + MARGIN) * unit;
          mx += (tvx / tl) * off;
          my += (tvy / tl) * off;
          mz += (tvz / tl) * off;
        }
        const io = this.vOuter(j, k) * 3, ii = this.vInner(j, k) * 3;
        pos[io] = mx + nx * h;
        pos[io + 1] = my + ny * h;
        pos[io + 2] = mz + nz * h;
        pos[ii] = mx - nx * h;
        pos[ii + 1] = my - ny * h;
        pos[ii + 2] = mz - nz * h;
        nrm[io] = nx;
        nrm[io + 1] = ny;
        nrm[io + 2] = nz;
        nrm[ii] = -nx;
        nrm[ii + 1] = -ny;
        nrm[ii + 2] = -nz;
        if (edge) {
          const e = k === 0 ? 0 : 1, es = e === 0 ? -1 : 1;
          for (let side = 0; side < 2; side++) {
            const w = this.vWall(e, j, side) * 3, s = side === 0 ? 1 : -1;
            pos[w] = mx + nx * h * s;
            pos[w + 1] = my + ny * h * s;
            pos[w + 2] = mz + nz * h * s;
            nrm[w] = (tvx / tl) * es;
            nrm[w + 1] = (tvy / tl) * es;
            nrm[w + 2] = (tvz / tl) * es;
          }
        }
      }
    }
    this.buildCaps(src, h);
  }

  /** Caps: a shallow dome through the cap particles, its normals from the plane of the rim and the fruit's curvature. */
  private buildCaps(src: Float32Array, h: number): void {
    const pos = this.pos, nrm = this.nrm;
    for (let c = 0; c < 2; c++) {
      const c0 = this.sim.cap[c] * 3, rim = c0 + (CAP_M + 2) * 3;
      const Cx = src[c0], Cy = src[c0 + 1], Cz = src[c0 + 2];
      let Nx = 0, Ny = 0, Nz = 0;
      for (let m = 0; m < CAP_M; m++) {
        const a = rim + m * 3, b = rim + (m + 1) * 3;
        const ax = src[a] - Cx, ay = src[a + 1] - Cy, az = src[a + 2] - Cz, bx = src[b] - Cx, by = src[b + 1] - Cy, bz = src[b + 2] - Cz;
        Nx += ay * bz - az * by;
        Ny += az * bx - ax * bz;
        Nz += ax * by - ay * bx;
      }
      const nl = (Math.hypot(Nx, Ny, Nz) || 1) / this.capSign[c];
      Nx /= nl;
      Ny /= nl;
      Nz /= nl;
      const rho = this.capRho[c] * this.unit, Ox = Cx - Nx * rho, Oy = Cy - Ny * rho, Oz = Cz - Nz * rho;
      for (let q = 0; q < CAP_N; q++) {
        const s = c0 + q * 3, px = src[s], py = src[s + 1], pz = src[s + 2];
        let nx = px - Ox, ny = py - Oy, nz = pz - Oz;
        const l = Math.hypot(nx, ny, nz) || 1;
        nx /= l;
        ny /= l;
        nz /= l;
        const o = this.vCap(c, 0, q) * 3, i = this.vCap(c, 1, q) * 3;
        pos[o] = px + nx * h;
        pos[o + 1] = py + ny * h;
        pos[o + 2] = pz + nz * h;
        pos[i] = px - nx * h;
        pos[i + 1] = py - ny * h;
        pos[i + 2] = pz - nz * h;
        nrm[o] = nx;
        nrm[o + 1] = ny;
        nrm[o + 2] = nz;
        nrm[i] = -nx;
        nrm[i + 1] = -ny;
        nrm[i + 2] = -nz;
        if (q >= CAP_M + 2) {
          const m = q - CAP_M - 2;
          let rx = px - Cx, ry = py - Cy, rz = pz - Cz;
          const d = rx * Nx + ry * Ny + rz * Nz;
          rx -= d * Nx;
          ry -= d * Ny;
          rz -= d * Nz;
          const rl = Math.hypot(rx, ry, rz) || 1;
          for (let side = 0; side < 2; side++) {
            const w = this.vCapWall(c, m, side) * 3, sg = side === 0 ? 1 : -1;
            pos[w] = px + nx * h * sg;
            pos[w + 1] = py + ny * h * sg;
            pos[w + 2] = pz + nz * h * sg;
            nrm[w] = rx / rl;
            nrm[w + 1] = ry / rl;
            nrm[w + 2] = rz / rl;
          }
        }
      }
    }
  }
}
