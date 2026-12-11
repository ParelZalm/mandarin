import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { type FruitTextures, loadFruitTextures, pithMaterial, segmentMaterial } from "./materials";
import type { FruitShape } from "./peel";

/* The peeled mandarin (segments, pith, membrane) with the photo-lit materials, centred on its vertical axis and
   measured for the peel: shared by Play and the portfolio's back button. */

export const FRUIT_SCALE = 10; // model is in metres; scene units = decimetres

export interface Fruit {
  root: THREE.Object3D;
  meshes: THREE.Mesh[];
  tex: FruitTextures;
  groundY: number; // lowest point of the fruit
  shape: FruitShape;
}

/** Load the fruit (assets: URL of public/assets/, with a trailing slash). small: a 1024 px copy of the segment atlas,
 *  for a fruit drawn only a few dozen px wide (uploading the full 4096 px one costs a noticeable frame). */
export async function loadFruit(assets: string, renderer: THREE.WebGLRenderer, opts: { small?: boolean } = {}): Promise<Fruit> {
  const [tex, gltf] = await Promise.all([
    loadFruitTextures(assets, renderer, opts.small),
    new GLTFLoader().loadAsync(assets + "mandarin.glb"),
  ]);
  const root = gltf.scene;
  root.scale.setScalar(FRUIT_SCALE);
  const segMat = segmentMaterial(tex), pith = pithMaterial(tex, false), membrane = pithMaterial(tex, true);
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if (!(o as THREE.Mesh).isMesh) return;
    const m = o as THREE.Mesh;
    m.castShadow = true;
    if (m.name.startsWith("GEO-segment")) {
      // per-segment texture: tile i of the 4x3 atlas belongs to segment i
      const i = parseInt(m.name.match(/(\d+)$/)![1]) - 1, uv = m.geometry.attributes.uv;
      for (let k = 0; k < uv.count; k++) uv.setXY(k, (uv.getX(k) + (i % 4)) / 4, (uv.getY(k) + Math.floor(i / 4)) / 3);
      uv.needsUpdate = true;
      m.material = segMat;
    } else m.material = m.name.includes("membrane") ? membrane : pith;
    meshes.push(m);
  });

  // centre the fruit on its vertical axis and measure its silhouette (radius per polar angle)
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  meshes.forEach((m) => box.expandByObject(m));
  root.position.x -= (box.min.x + box.max.x) / 2;
  root.position.z -= (box.min.z + box.max.z) / 2;
  root.updateMatrixWorld(true);
  return { root, meshes, tex, groundY: box.min.y, shape: measureShape(meshes, (box.min.y + box.max.y) / 2) };
}

export function measureShape(meshes: THREE.Mesh[], cy: number): FruitShape {
  const B = 120, rmax = new Float32Array(B), v = new THREE.Vector3();
  for (const m of meshes) {
    const p = m.geometry.attributes.position;
    for (let k = 0; k < p.count; k++) {
      v.fromBufferAttribute(p, k).applyMatrix4(m.matrixWorld);
      const dy = v.y - cy, d = Math.hypot(v.x, dy, v.z);
      const b = Math.min(B - 1, Math.floor((Math.acos(Math.max(-1, Math.min(1, dy / d))) / Math.PI) * B));
      rmax[b] = Math.max(rmax[b], d);
    }
  }
  // envelope: widen each bin to its neighbours' maximum (no dents), fill gaps, then smooth
  let r = Float32Array.from(rmax, (_, b) => Math.max(...[-2, -1, 0, 1, 2].map((o) => rmax[Math.max(0, Math.min(B - 1, b + o))])));
  for (let b = 0; b < B; b++) if (r[b] === 0) r[b] = r[b - 1] || r.find((x) => x > 0)!;
  for (let pass = 0; pass < 4; pass++)
    r = Float32Array.from(r, (x, b) => 0.25 * r[Math.max(0, b - 1)] + 0.5 * x + 0.25 * r[Math.min(B - 1, b + 1)]);
  return {
    cy,
    rFlesh(th: number) {
      const f = Math.max(0, Math.min(B - 1.001, (th / Math.PI) * B - 0.5)), i = Math.floor(f), t = f - i;
      return r[i] * (1 - t) + r[Math.min(i + 1, B - 1)] * t;
    },
  };
}
