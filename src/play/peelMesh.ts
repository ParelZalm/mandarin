import * as THREE from "three";
import { CAP_M, PEEL_ROWS, PeelSim } from "./peel";

const SUB = 3; // render samples per node segment (Catmull-Rom between nodes)
const K = 5; // render samples across the strip (quadratic through the 3 particle rows)
const CAP_N = 3 + 2 * CAP_M;
const CAP_V = 2 * CAP_N + 2 * (CAP_M + 1); // per cap: outer + inner surface (centre, 2 rings) and the rim wall

/**
 * Renders the peel ribbon as a solid strip: outer skin, inner pith and both cut edges, rebuilt from the particles
 * every frame. Static per-vertex attributes carry each vertex's rest position on the fruit, so the procedural
 * rind pattern stays glued to the material.
 */
export class PeelMesh {
  readonly mesh: THREE.Mesh;
  private readonly L: number;
  private readonly rows: Float32Array[]; // per row: L samples x 3
  private readonly pos: Float32Array;
  private readonly nrm: Float32Array;
  private sign = 1;
  private capBase = 0;
  private readonly capSign: [number, number] = [1, 1];
  private readonly capRho: [number, number]; // distance from the fruit centre to each cap centre at rest (world)
  private unit = 1;

  constructor(private readonly sim: PeelSim, material: THREE.Material, fruitR: number) {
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

    // rest pass: aRest + orientation, from the rest particles (fruit space, centred, in fruit radii)
    const restC = new Float32Array(sim.rest.length);
    for (let k = 0; k < sim.np; k++) {
      restC[k * 3] = sim.rest[k * 3] / fruitR;
      restC[k * 3 + 1] = (sim.rest[k * 3 + 1] - sim.shape.cy) / fruitR;
      restC[k * 3 + 2] = sim.rest[k * 3 + 2] / fruitR;
    }
    this.unit = 1 / fruitR;
    this.build(restC);
    const mid = this.vOuter((this.L >> 1), K >> 1) * 3;
    for (let c = 0; c < 2; c++) {
      const o = this.vCap(c, 0, 0) * 3; // cap centre: its normal must point away from the fruit
      this.capSign[c] = restC[sim.cap[c] * 3 + 1] * this.nrm[o + 1] >= 0 ? 1 : -1;
    }
    const out = this.pos[mid] * this.nrm[mid] + this.pos[mid + 1] * this.nrm[mid + 1] + this.pos[mid + 2] * this.nrm[mid + 2];
    this.sign = out >= 0 ? 1 : -1;
    this.build(restC, 0.05); // with thickness, so the cut walls have area for the winding test below
    const wind = this.pos.slice();
    this.build(restC);
    const aRest = this.pos.slice();
    this.unit = 1;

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
    geo.setAttribute("aRest", new THREE.BufferAttribute(aRest, 3));
    geo.setAttribute("aInfo", new THREE.BufferAttribute(aInfo, 2));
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

  /** Rebuild positions and normals from the simulation. */
  update(): void {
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
    const [R0, R1, R2] = rows, pos = this.pos, nrm = this.nrm, h = thick / 2, sg = this.sign;
    for (let j = 0; j < L; j++) {
      const jm = Math.max(j - 1, 0) * 3, jp = Math.min(j + 1, L - 1) * 3, o = j * 3;
      const tux = R1[jp] - R1[jm], tuy = R1[jp + 1] - R1[jm + 1], tuz = R1[jp + 2] - R1[jm + 2];
      let ex = 0, ey = 0, ez = 0; // across tangent at each edge (for the cut walls)
      for (let k = 0; k < K; k++) {
        const v = k / (K - 1);
        const l0 = 2 * (v - 0.5) * (v - 1), l1 = -4 * v * (v - 1), l2 = 2 * v * (v - 0.5);
        const d0 = 4 * v - 3, d1 = -8 * v + 4, d2 = 4 * v - 1;
        const mx = l0 * R0[o] + l1 * R1[o] + l2 * R2[o], my = l0 * R0[o + 1] + l1 * R1[o + 1] + l2 * R2[o + 1], mz = l0 * R0[o + 2] + l1 * R1[o + 2] + l2 * R2[o + 2];
        const tvx = d0 * R0[o] + d1 * R1[o] + d2 * R2[o], tvy = d0 * R0[o + 1] + d1 * R1[o + 1] + d2 * R2[o + 1], tvz = d0 * R0[o + 2] + d1 * R1[o + 2] + d2 * R2[o + 2];
        let nx = tvy * tuz - tvz * tuy, ny = tvz * tux - tvx * tuz, nz = tvx * tuy - tvy * tux;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx = (nx / nl) * sg;
        ny = (ny / nl) * sg;
        nz = (nz / nl) * sg;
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
        if (k === 0 || k === K - 1) {
          const tl = Math.hypot(tvx, tvy, tvz) || 1;
          ex = (tvx / tl) * (k === 0 ? -1 : 1);
          ey = (tvy / tl) * (k === 0 ? -1 : 1);
          ez = (tvz / tl) * (k === 0 ? -1 : 1);
          const e = k === 0 ? 0 : 1;
          for (let side = 0; side < 2; side++) {
            const w = this.vWall(e, j, side) * 3, s = side === 0 ? 1 : -1;
            pos[w] = mx + nx * h * s;
            pos[w + 1] = my + ny * h * s;
            pos[w + 2] = mz + nz * h * s;
            nrm[w] = ex;
            nrm[w + 1] = ey;
            nrm[w + 2] = ez;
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
