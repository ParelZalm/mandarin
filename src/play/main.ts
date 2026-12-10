import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { loadFruitTextures, pithMaterial, rindMaterial, segmentMaterial } from "./materials";
import { AutoPeeler } from "./auto";
import { FruitShape, PEEL_ROWS, PeelSim } from "./peel";
import { PeelMesh } from "./peelMesh";

/* Play: tap the mandarin and it peels itself in one continuous spiral. An unseen hand lifts the stem cap and walks
   off to the left; the fruit turns to unroll the strip, and once the rind is off the peel is dragged out of the
   picture and disappears. Rewrap starts again. */

const ASSETS = new URL("../assets/", location.href).href;
const S = 10; // model is in metres; scene units = decimetres (same as the portfolio)
const hashNum = (k: string, d: number) => +(location.hash.match(new RegExp(`[#&]${k}=([0-9.]+)`))?.[1] ?? d);
const hashFlag = (k: string) => new RegExp(`[#&]${k}(&|=|$)`).test(location.hash);

/* ---------- renderer / scene (same camera and light as the portfolio) ---------- */
const canvas = document.getElementById("gl") as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.VSMShadowMap;
renderer.setClearColor(0x000000, 0);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(15.4, 1, 0.05, 80);
const CDIR = new THREE.Vector3(0.27, 0.36, 0.55).normalize();
const AIM = new THREE.Vector3();

const sun = new THREE.DirectionalLight(0xffffff, 0.001); // shadow only: the materials carry the photo's light
sun.position.set(0.8, 3.0, -2.1);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -2.2, right: 2.2, top: 2.2, bottom: -2.2, near: 0.5, far: 8 });
sun.shadow.radius = 14;
sun.shadow.blurSamples = 20;
sun.shadow.bias = -0.002;
scene.add(sun, sun.target);

const fruit = new THREE.Group(); // turned by the peel (angle) and lifted by the rind thickness
scene.add(fruit);

/* ---------- state ---------- */
type Mode = "intact" | "peeling" | "gone";
let mode: Mode = "intact";
let sim: PeelSim;
let peelMesh: PeelMesh;
let liftRest = 0;
let groundY = 0;
const peeler = new AutoPeeler();
let benchMs = 0; // review: average simulation cost per frame over a fast-forward (#bench)

const ui = {
  hint: document.getElementById("hint")!,
  reset: document.getElementById("reset") as HTMLButtonElement,
  loading: document.getElementById("loading")!,
};

/* ---------- load ---------- */
async function init() {
  const tex = await loadFruitTextures(ASSETS, renderer);
  const gltf = await new GLTFLoader().loadAsync(ASSETS + "mandarin.glb");
  const root = gltf.scene;
  root.scale.setScalar(S);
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
  fruit.add(root);

  // centre the fruit on its vertical axis and measure its silhouette (radius per polar angle)
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  meshes.forEach((m) => box.expandByObject(m));
  root.position.x -= (box.min.x + box.max.x) / 2;
  root.position.z -= (box.min.z + box.max.z) / 2;
  root.updateMatrixWorld(true);
  groundY = box.min.y;
  const shape = measureShape(meshes, (box.min.y + box.max.y) / 2);

  sim = new PeelSim(shape, { turns: hashNum("turns", 3), spacing: 0.04, thick: 0.02, gap: 0.004, gravity: hashNum("g", 30) });
  liftRest = sim.p.gap + sim.p.thick; // the rind lifts the fruit off the ground by its thickness
  sim.lift = liftRest;
  sim.groundY = groundY;
  sim.snapLimit = Infinity; // the auto peel comes off in one piece
  sim.reset();
  peelMesh = new PeelMesh(sim, rindMaterial(tex), shape.rFlesh(Math.PI / 2));
  scene.add(peelMesh.mesh);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), new THREE.ShadowMaterial({ opacity: 0.42 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = groundY - 0.002;
  ground.receiveShadow = true;
  scene.add(ground, contactShadow(shape.rFlesh(Math.PI / 2)));
  sun.target.position.set(0, groundY, 0);

  resize();
  ui.loading.style.opacity = "0";

  // review hooks: #auto starts the peel, #ff=N fast-forwards N frames, #freeze stops after that
  if (hashFlag("auto")) startAuto();
  const t0 = performance.now(), nff = hashNum("ff", 0);
  for (let i = 0; i < nff; i++) tick(1 / 60);
  if (hashFlag("bench") && nff) benchMs = (performance.now() - t0) / nff;
  syncFruit();
  peelMesh.update();
  requestAnimationFrame(loop);
}

function measureShape(meshes: THREE.Mesh[], cy: number): FruitShape {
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

function contactShadow(R: number): THREE.Mesh {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const x = c.getContext("2d")!, g = x.createRadialGradient(128, 128, 0, 128, 128, 128);
  for (const [t, a] of [[0, 0.78], [0.3, 0.6], [0.5, 0.32], [0.72, 0.1], [1, 0]]) g.addColorStop(t, `rgba(0,0,0,${a})`);
  x.fillStyle = g;
  x.fillRect(0, 0, 256, 256);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2.5 * R, 2.5 * R),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), color: 0x000000, transparent: true, depthWrite: false, toneMapped: false }));
  m.rotation.x = -Math.PI / 2;
  m.position.set(-0.1 * R, groundY + 0.001, 0.12 * R);
  m.renderOrder = 1;
  return m;
}

/* ---------- the auto peel ---------- */
const v3 = new THREE.Vector3();

function startAuto() {
  if (!sim || mode !== "intact") return;
  // the hand walks off towards the left of the picture: the camera's right axis, flattened and reversed
  v3.setFromMatrixColumn(camera.matrixWorld, 0);
  peeler.start(sim, -v3.x, -v3.z, hashNum("speed", 1));
  mode = "peeling";
  document.body.classList.add("peeling");
}

/** Is every bit of the peel out of the picture (with a margin for its shadow)? */
function peelOffscreen(): boolean {
  const P = sim.P, nodes = sim.nEnd * PEEL_ROWS;
  for (let k = 0; k < sim.np; k++) {
    if (k >= nodes && k < sim.cap[0]) continue; // spare nodes past the end of the strip
    v3.set(P[k * 3], P[k * 3 + 1], P[k * 3 + 2]).project(camera);
    if (Math.abs(v3.x) < 1.2 && Math.abs(v3.y) < 1.2) return false;
  }
  return true;
}

function tick(dt: number) {
  peeler.update(sim, dt); // also turns the fruit
  // once the rind is off, the fruit settles onto the ground
  const liftTarget = sim.done ? 0 : liftRest;
  sim.lift += (liftTarget - sim.lift) * (1 - Math.exp(-6 * dt));
  if (mode === "gone") return; // the peel is gone: nothing left to simulate
  sim.step(dt);
  sim.snaps.length = 0;
  if (mode === "peeling" && sim.done && peelOffscreen()) {
    // out of the picture: despawn
    mode = "gone";
    peeler.active = false;
    sim.grabbed = -1;
    peelMesh.mesh.visible = false;
    document.body.classList.add("peeled");
  }
}

function syncFruit() {
  fruit.rotation.y = sim.angle;
  fruit.position.y = sim.lift;
}

canvas.addEventListener("click", startAuto);

ui.reset.addEventListener("click", () => {
  peeler.reset();
  sim.grabbed = -1;
  sim.lift = liftRest;
  sim.angle = 0;
  sim.reset();
  peelMesh.mesh.visible = true;
  mode = "intact";
  document.body.classList.remove("peeling", "peeled");
});

/* ---------- layout / loop ---------- */
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  const vf = THREE.MathUtils.degToRad(camera.fov), hf = 2 * Math.atan(Math.tan(vf / 2) * camera.aspect);
  const portrait = w / h < 0.9; // phones: the fruit fills the width, the peel may run off the sides
  const dist = Math.max(1.9 / (2 * Math.tan(vf / 2)), (portrait ? 1.2 : 2.6) / (2 * Math.tan(hf / 2)));
  AIM.set(0, groundY + 0.32, 0);
  camera.position.copy(AIM).addScaledVector(CDIR, dist);
  camera.lookAt(AIM);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}
window.addEventListener("resize", resize);

const clock = new THREE.Clock();
let acc = 0;
function loop() {
  if (!hashFlag("freeze")) {
    acc = Math.min(acc + clock.getDelta(), 3 / 60); // never catch up more than 3 steps: a slow frame must not snowball
    while (acc >= 1 / 60) {
      tick(1 / 60);
      acc -= 1 / 60;
    }
  }
  syncFruit();
  peelMesh.update();
  ui.hint.textContent = mode === "intact" ? "Tap the mandarin to peel it" : "";
  if (benchMs) ui.hint.textContent = `sim ${benchMs.toFixed(2)} ms / frame · ${sim.np} particles`;
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}

init().catch((e) => {
  ui.loading.textContent = "Could not load the mandarin";
  console.error(e);
});
