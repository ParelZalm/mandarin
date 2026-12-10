import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { loadFruitTextures, pithMaterial, rindMaterial, segmentMaterial } from "./materials";
import { FruitShape, PeelSim } from "./peel";
import { PeelMesh } from "./peelMesh";

/* Play: peel the mandarin in one continuous spiral. Click to let it unwind by itself, or grab and pull. */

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
type Mode = "intact" | "auto" | "manual" | "done";
let mode: Mode = "intact";
let sim: PeelSim;
let peelMesh: PeelMesh;
let liftRest = 0;
let angVel = 0;
let groundY = 0;
const PEEL_AZ = Math.atan2(CDIR.z, CDIR.x) - 0.75; // where the auto peel comes off: towards the viewer, a little left
let autoArc = 0;
let runCredit = 0; // tear run-ahead while pulling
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

  // review hooks: #auto starts the auto peel, #pull runs a scripted drag, #ff=N fast-forwards N frames, #freeze stops after that
  if (hashFlag("auto")) startAuto();
  if (hashFlag("pull")) demoPull = 0;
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

/* ---------- peel control ---------- */
const wrap = (a: number) => a - Math.round(a / (Math.PI * 2)) * Math.PI * 2;

function startAuto() {
  if (mode === "done") return;
  if (sim.front === 0) sim.detachNext();
  mode = "auto";
  autoArc = sim.nodeArc[sim.front] ?? 0;
  document.body.classList.add("peeling");
}

/** Spin the fruit towards a target angle (critically damped spring with a speed limit). */
function spinTowards(target: number, k: number, dt: number, vmax = 6) {
  const c = 2 * Math.sqrt(k);
  angVel += (k * wrap(target - sim.angle) - c * angVel) * dt;
  angVel = Math.max(-vmax, Math.min(vmax, angVel));
}

function tick(dt: number) {
  if (demoPull >= 0) runDemoPull(dt);
  if (mode === "auto" && !sim.done) {
    // like a peeler: the fruit turns so the cut keeps facing PEEL_AZ, and the strip comes off at a steady pace
    spinTowards(sim.nodePhi(sim.front) - PEEL_AZ, 60, dt);
    autoArc = Math.min(autoArc + hashNum("speed", 0.85) * dt, sim.nodeArc[sim.front] + 0.08);
    for (let guard = 0; guard < 6 && !sim.done; guard++) {
      const lag = Math.abs(wrap(sim.nodePhi(sim.front) - sim.angle - PEEL_AZ));
      if (autoArc < sim.nodeArc[sim.front] || lag > 0.45) break;
      sim.detachNext(0.35);
    }
  } else if (sim.grabbed >= 0 && !sim.done) {
    // pulling: the fruit turns to face the pull (like unrolling a spool) and the strip tears off when lifted far enough
    const az = sim.pullAzimuth();
    if (!Number.isNaN(az)) spinTowards(sim.nodePhi(sim.front) - az, 16, dt, 9);
    // the tear follows the hand: pulling down the fruit makes it dive (wider strip), pulling up makes it climb
    const slope = sim.pullSlope();
    sim.steer = Number.isNaN(slope) ? 0 : Math.max(-1, Math.min(1, slope * 1.8));
    // once it goes, the tear runs a little ahead of the pull (a quarter node per node pulled off), so three good
    // strokes take the whole peel off
    for (let guard = 0; guard < 5 && !sim.done && (sim.frontStrain() > 0.03 || sim.frontLift() > 0.8); guard++) {
      sim.detachNext(0.1);
      runCredit += hashNum("run", 0.25);
      for (; runCredit >= 1 && !sim.done; runCredit--) sim.detachNext(0.3);
    }
  } else {
    runCredit = 0;
    sim.steer = 0;
    angVel *= Math.exp(-3 * dt);
  }
  sim.angle += angVel * dt;

  if (sim.done && mode !== "done") {
    mode = "done";
    document.body.classList.add("peeled");
  }
  // once the rind is off, the fruit settles onto the ground
  const liftTarget = sim.done ? 0 : liftRest;
  sim.lift += (liftTarget - sim.lift) * (1 - Math.exp(-6 * dt));
  sim.step(dt);
}

function syncFruit() {
  fruit.rotation.y = sim.angle;
  fruit.position.y = sim.lift;
}

/* ---------- pointer ---------- */
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), grabPlane = new THREE.Plane(), hit = new THREE.Vector3();
let press: { t: number; x: number; y: number; fromIntact: boolean } | null = null;

function setPointer(e: PointerEvent) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
}
/** The free particle nearest to the pointer on screen (within maxPx), or -1. */
function pick(e: PointerEvent, maxPx: number): number {
  const r = canvas.getBoundingClientRect(), v = new THREE.Vector3();
  let best = -1, bd = maxPx * maxPx;
  for (let k = 0; k < sim.np; k++) {
    if (sim.w[k] === 0) continue;
    v.set(sim.P[k * 3], sim.P[k * 3 + 1], sim.P[k * 3 + 2]).project(camera);
    const dx = ((v.x + 1) / 2) * r.width + r.left - e.clientX, dy = ((1 - v.y) / 2) * r.height + r.top - e.clientY;
    const d = dx * dx + dy * dy;
    if (d < bd) {
      bd = d;
      best = k;
    }
  }
  return best;
}
function grab(k: number) {
  sim.grabbed = k;
  const p = new THREE.Vector3(sim.P[k * 3], sim.P[k * 3 + 1], sim.P[k * 3 + 2]);
  grabPlane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), p);
  Object.assign(sim.grabTarget, { x: p.x, y: p.y, z: p.z });
  canvas.classList.add("dragging");
}
function moveGrab() {
  if (sim.grabbed < 0 || !ray.ray.intersectPlane(grabPlane, hit)) return;
  sim.grabTarget.x = hit.x;
  sim.grabTarget.y = Math.max(hit.y, groundY + sim.p.thick);
  sim.grabTarget.z = hit.z;
}

canvas.addEventListener("pointerdown", (e) => {
  if (!sim) return;
  canvas.setPointerCapture(e.pointerId);
  setPointer(e);
  press = { t: performance.now(), x: e.clientX, y: e.clientY, fromIntact: mode === "intact" };
  if (mode === "intact") {
    // lift the cap at the top (stem and all) and hand it to the pointer
    sim.detachNext();
    mode = "manual";
    document.body.classList.add("peeling");
    grab(sim.cap[0]);
  } else {
    const k = pick(e, 70);
    if (k >= 0) grab(k);
  }
  moveGrab();
});
canvas.addEventListener("pointermove", (e) => {
  if (!sim) return;
  setPointer(e);
  moveGrab();
  if (sim.grabbed < 0) canvas.classList.toggle("pointing", pick(e, 40) >= 0);
});
const release = (e: PointerEvent) => {
  if (!sim || !press) return;
  const click = performance.now() - press.t < 260 && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 8;
  sim.grabbed = -1;
  canvas.classList.remove("dragging");
  // a click (rather than a pull) lets the rest of the peel unwind by itself
  if (click && !sim.done && (press.fromIntact || mode === "manual")) startAuto();
  press = null;
};
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);

ui.reset.addEventListener("click", () => {
  sim.lift = liftRest;
  sim.angle = 0;
  angVel = 0;
  sim.reset();
  mode = "intact";
  document.body.classList.remove("peeling", "peeled");
});

/* ---------- review: a scripted pull (#pull) ---------- */
let demoPull = -1;
function runDemoPull(dt: number) {
  if (demoPull === 0) {
    sim.detachNext();
    mode = "manual";
    grab(sim.cap[0]);
  }
  demoPull += dt;
  // drag the tab up and out to the right, then around the front and down
  const t = demoPull, a = PEEL_AZ + 0.6 * Math.min(t, 6);
  const rad = 0.55 + 0.1 * Math.min(t, 3), y = groundY + 0.95 - 0.08 * Math.min(t, 6);
  Object.assign(sim.grabTarget, { x: Math.cos(a) * rad, y, z: Math.sin(a) * rad });
  if (t > hashNum("pullt", 6)) {
    sim.grabbed = -1;
    demoPull = -1;
  }
}

/* ---------- layout / loop ---------- */
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  const vf = THREE.MathUtils.degToRad(camera.fov), hf = 2 * Math.atan(Math.tan(vf / 2) * camera.aspect);
  const portrait = w / h < 0.9; // phones: the fruit fills the width, the peel may run off the sides
  const dist = Math.max(1.9 / (2 * Math.tan(vf / 2)), (portrait ? 1.55 : 2.6) / (2 * Math.tan(hf / 2)));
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
  ui.hint.textContent =
    mode === "intact" ? "Click to peel · or grab the top and pull"
    : mode === "done" ? "Peeled · drag the peel around"
    : "Pull the peel · click to let it unwind";
  if (benchMs) ui.hint.textContent = `sim ${benchMs.toFixed(2)} ms / frame · ${sim.np} particles`;
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}

init().catch((e) => {
  ui.loading.textContent = "Could not load the mandarin";
  console.error(e);
});
