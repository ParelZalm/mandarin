import * as THREE from "three";
import { CAP_M, PEEL_ROWS, PeelSim } from "./peel";

const SUB = 4; // render samples per node segment (Catmull-Rom between nodes)
const K = 5; // render samples across the strip (quadratic through the 3 particle rows)
const CAP_N = 3 + 2 * CAP_M;
const CAP_V = 2 * CAP_N + 2 * (CAP_M + 1); // per cap: outer + inner surface (centre, 2 rings) and the rim wall
const MARGIN = 0.0025; // strips overlap a hair along the tear lines, so the intact fruit shows no cracks
const JAG = [
  [0.11, 0.0075],
  [0.045, 0.0035],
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
    for (let j = 0; j < this.L; j++) {
      const i = Math.min(Math.floor(j / SUB), sim.n - 2), t = j / SUB - i;
      this.colU[j] = sim.nodeU[i] * (1 - t) + sim.nodeU[i + 1] * t;
    }
    this.uniforms = (material.userData as { peel?: PeelMesh["uniforms"] }).peel;

    // orientation, from the rest particles (fruit space, centred, in fruit radii)
    this.restC = new Float32Array(sim.rest.length);
    this.fillRestC();
    this.unit = 1 / fruitR;
    this.edges = false;
    this.build(this.restC);
    const mid = this.vOuter(this.L >> 1, K >> 1) * 3;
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

    // triangles, wound so the geometric normal agrees with the shading normal
    const idx: number[] = [];
    const quad = (a: number, b: number, c: number, d: number) => {
      // corners: a(j,s) b(j+1,s) c(j,s+1) d(j+1,s+1)
      const ga = a * 3, gb = b * 3, gc = c * 3;
      const ux = wind[gb] - wind[ga], uy = wind[gb + 1] - wind[ga + 1], uz = wind[gb + 2] - wind[ga + 2];
      const vx = wind[gc] - wind[ga], vy = wind[gc + 1] - wind[ga + 1], vz = wind[gc + 2] - wind[ga + 2];
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      const flip = cx * this.nrm[ga] + cy * this.nrm[ga + 1] + cz * this.nrm[ga + 2] < 0;
      if (flip) idx.push(a, d, b, a, c, d);
      else idx.push(a, b, d, a, d, c);
    };
    for (let j = 0; j < this.L - 1; j++) {
      for (let k = 0; k < K - 1; k++) {
        quad(this.vOuter(j, k), this.vOuter(j + 1, k), this.vOuter(j, k + 1), this.vOuter(j + 1, k + 1));
        quad(this.vInner(j, k), this.vInner(j + 1, k), this.vInner(j, k + 1), this.vInner(j + 1, k + 1));
      }
      for (let e = 0; e < 2; e++) quad(this.vWall(e, j, 0), this.vWall(e, j + 1, 0), this.vWall(e, j, 1), this.vWall(e, j + 1, 1));
    }
    for (let c = 0; c < 2; c++) {
      for (let f = 0; f < 2; f++)
        for (let m = 0; m < CAP_M; m++) {
          const m1 = m + 1, cv = (q: number) => this.vCap(c, f, q);
          const tri = (a: number, b: number, d: number) => {
            const ga = a * 3, gb = b * 3, gd = d * 3;
            const ux = wind[gb] - wind[ga], uy = wind[gb + 1] - wind[ga + 1], uz = wind[gb + 2] - wind[ga + 2];
            const vx = wind[gd] - wind[ga], vy = wind[gd + 1] - wind[ga + 1], vz = wind[gd + 2] - wind[ga + 2];
            const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
            if (cx * this.nrm[ga] + cy * this.nrm[ga + 1] + cz * this.nrm[ga + 2] < 0) idx.push(a, d, b);
            else idx.push(a, b, d);
          };
          tri(cv(0), cv(1 + m), cv(1 + m1)); // centre fan to the inner ring
          quad(cv(1 + m), cv(1 + m1), cv(CAP_M + 2 + m), cv(CAP_M + 2 + m1)); // inner ring to the rim
        }
      for (let m = 0; m < CAP_M; m++)
        quad(this.vCapWall(c, m, 0), this.vCapWall(c, m + 1, 0), this.vCapWall(c, m, 1), this.vCapWall(c, m + 1, 1));
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("normal", new THREE.BufferAttribute(this.nrm, 3).setUsage(THREE.DynamicDrawUsage));
    this.aRest = new THREE.BufferAttribute(new Float32Array(nv * 3), 3);
    this.aEdge = new THREE.BufferAttribute(new Float32Array(nv * 3), 3);
    geo.setAttribute("aRest", this.aRest);
    geo.setAttribute("aInfo", new THREE.BufferAttribute(aInfo, 2));
    geo.setAttribute("aEdge", this.aEdge);
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.update();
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
    const sim = this.sim, R = this.fruitR, T = sim.p.turns, L = this.L;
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
    if (this.tearVersion !== this.sim.tearVersion) {
      this.tearVersion = this.sim.tearVersion;
      this.refreshRest();
    }
    if (this.uniforms) {
      const s = this.sim;
      this.uniforms.uFrontU.value = s.done ? 1e6 : s.nodeU[s.front];
      this.uniforms.uStarted.value = s.front > 0 ? 1 : 0;
    }
    this.build(this.sim.P, this.sim.p.thick);
    const g = this.mesh.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.normal.needsUpdate = true;
  }

  private build(src: Float32Array, thick = 0): void {
    const n = this.sim.n, L = this.L, rows = this.rows;
    // 1) along: Catmull-Rom through the nodes, per row
    for (let a = 0; a < PEEL_ROWS; a++) {
      const R = rows[a];
      for (let i = 0; i < n - 1; i++) {
        const i0 = Math.max(i - 1, 0), i3 = Math.min(i + 2, n - 1);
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
    const [R0, R1, R2] = rows, pos = this.pos, nrm = this.nrm, h = thick / 2, sg = this.sign, unit = this.unit;
    const [jagUp, jagLo] = this.jag, edges = this.edges;
    for (let j = 0; j < L; j++) {
      const jm = Math.max(j - 1, 0) * 3, jp = Math.min(j + 1, L - 1) * 3, o = j * 3;
      const tux = R1[jp] - R1[jm], tuy = R1[jp + 1] - R1[jm + 1], tuz = R1[jp + 2] - R1[jm + 2];
      for (let k = 0; k < K; k++) {
        const v = k / (K - 1);
        const l0 = 2 * (v - 0.5) * (v - 1), l1 = -4 * v * (v - 1), l2 = 2 * v * (v - 0.5);
        const d0 = 4 * v - 3, d1 = -8 * v + 4, d2 = 4 * v - 1;
        let mx = l0 * R0[o] + l1 * R1[o] + l2 * R2[o], my = l0 * R0[o + 1] + l1 * R1[o + 1] + l2 * R2[o + 1], mz = l0 * R0[o + 2] + l1 * R1[o + 2] + l2 * R2[o + 2];
        const tvx = d0 * R0[o] + d1 * R1[o] + d2 * R2[o], tvy = d0 * R0[o + 1] + d1 * R1[o + 1] + d2 * R2[o + 1], tvz = d0 * R0[o + 2] + d1 * R1[o + 2] + d2 * R2[o + 2];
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
