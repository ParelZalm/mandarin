import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { loadFruitTextures, pithMaterial, rindDepthMaterial, rindMaterial, segmentMaterial } from "./materials";
import { AutoPeeler } from "./auto";
import { FruitShape, PEEL_ROWS, PeelSim } from "./peel";
import { PeelMesh } from "./peelMesh";

/* Play: the mandarin turns slowly; tap it and it peels itself in one continuous spiral. An unseen hand lifts the
   stem cap and walks off to the left while the fruit turns to unroll the strip. Swipe across the strip to cut it:
   the piece that comes free drops onto the table and fades away, and the hand takes the new loose end and goes on.
   Whatever is left once the rind is off is dragged out of the picture and disappears. Rewrap starts again. */

/** Start the Play page on the markup of app/play/page.tsx (assets: URL of public/assets/, with a trailing slash).
 *  Returns a function that stops it and lets go of the GPU, for when the page is left. */
export function startPlay(assets: string): () => void {
  const ASSETS = assets;
  const S = 10; // model is in metres; scene units = decimetres (same as the portfolio)
  const hashNum = (k: string, d: number) => +(location.hash.match(new RegExp(`[#&]${k}=([0-9.]+)`))?.[1] ?? d);
  const hashFlag = (k: string) => new RegExp(`[#&]${k}(&|=|$)`).test(location.hash);

  /* ---------- renderer / scene (same camera and light as the portfolio) ---------- */
  const canvas = document.getElementById("gl") as HTMLCanvasElement;
  const ac = new AbortController(); // window listeners go when the page does (the canvas and button go with the markup)
  let disposed = false, raf = 0;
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
    if (disposed) return;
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
    peelMesh.mesh.customDepthMaterial = rindDepthMaterial(); // a fading piece's shadow fades with it
    freeT = new Float32Array(sim.n).fill(-1);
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
    const cutAt = (location.hash.match(/[#&]cutat=([0-9,]+)/)?.[1] ?? "").split(",").filter(Boolean).map(Number);
    for (let i = 0; i < nff; i++) {
      if (cutAt.includes(i)) reviewSwipe();
      tick(1 / 60);
    }
    if (hashFlag("bench") && nff) benchMs = (performance.now() - t0) / nff;
    syncFruit();
    peelMesh.update();
    raf = requestAnimationFrame(loop);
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
  const FADE_DELAY = 1.4, FADE_TIME = 0.8; // a piece cut free falls, lies on the table a moment, then fades (seconds)
  let freeT: Float32Array; // per node: seconds since its piece came free (-1: held, or still hanging from the fruit)
  let cuts = 0;

  function startAuto() {
    if (!sim || mode !== "intact") return;
    // the hand walks off towards the left of the picture: the camera's right axis, flattened and reversed
    v3.setFromMatrixColumn(camera.matrixWorld, 0);
    peeler.start(sim, -v3.x, -v3.z, hashNum("speed", 1));
    mode = "peeling";
    document.body.classList.add("peeling");
  }

  const nodeOf = (k: number) => Math.max(0, Math.min(sim.partNode[k], sim.nEnd - 1));

  /** Is all of the piece [a, b) out of the picture (with a margin for its shadow)? */
  function offscreen(a: number, b: number): boolean {
    const P = sim.P;
    for (const k of sim.particlesOf(a, b)) {
      v3.set(P[k * 3], P[k * 3 + 1], P[k * 3 + 2]).project(camera);
      if (Math.abs(v3.x) < 1.2 && Math.abs(v3.y) < 1.2) return false;
    }
    return true;
  }

  /**
   * The loose pieces: one that is held or still hangs from the fruit stays; one that came free fades out after a
   * moment, and is taken out once faded or out of the picture (as is the held one, once the rind is off and the hand
   * has dragged it away). Returns how many pieces are left.
   */
  function updatePieces(dt: number): number {
    let left = 0, dirty = false;
    const g = sim.grabbed, gNode = g >= 0 ? nodeOf(g) : -1, fade = peelMesh.fade;
    const setFade = (a: number, b: number, v: number) => {
      if (fade[a] === v) return;
      fade.fill(v, a, b);
      dirty = true;
    };
    for (const { a, b } of sim.pieces()) {
      if (sim.isRetired(a)) continue;
      const held = gNode >= a && gNode < b, hangs = !sim.done && b === sim.front && !sim.cut[sim.front];
      if (held || hangs) {
        freeT.fill(-1, a, b);
        setFade(a, b, 1);
        if (sim.done && offscreen(a, b)) sim.retire(a, b);
        else left++;
        continue;
      }
      const t = freeT[a] < 0 ? 0 : freeT[a] + dt;
      freeT.fill(t, a, b);
      const f = 1 - THREE.MathUtils.smoothstep(t, FADE_DELAY, FADE_DELAY + FADE_TIME);
      if (f <= 0 || offscreen(a, b)) {
        sim.retire(a, b);
        setFade(a, b, 0);
      } else {
        setFade(a, b, Math.round(f * 64) / 64);
        left++;
      }
    }
    if (dirty) peelMesh.fadeDirty = true;
    return left;
  }

  function tick(dt: number) {
    peeler.update(sim, dt); // also turns the fruit
    // once the rind is off, the fruit settles onto the ground
    const liftTarget = sim.done ? 0 : liftRest;
    sim.lift += (liftTarget - sim.lift) * (1 - Math.exp(-6 * dt));
    if (mode === "gone") return; // the peel is gone: nothing left to simulate
    sim.step(dt);
    sim.snaps.length = 0;
    if (mode === "peeling" && updatePieces(dt) === 0 && sim.done) {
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

  /* ---------- slicing ---------- */
  type Pt = { x: number; y: number; t: number };
  const trail: Pt[] = [];
  let last: Pt | null = null;
  const SLASH_SPEED = 350; // px/s: slower than this is a drag, not a cut

  /** Screen position (CSS px) of the middle of strip node i. */
  function nodeScreen(i: number, out: { x: number; y: number }) {
    const j = (i * PEEL_ROWS + (PEEL_ROWS >> 1)) * 3, r = canvas.getBoundingClientRect();
    v3.set(sim.P[j], sim.P[j + 1], sim.P[j + 2]).project(camera);
    out.x = ((v3.x + 1) / 2) * r.width;
    out.y = ((1 - v3.y) / 2) * r.height;
    return v3.z < 1;
  }
  /** Do segments p0-p1 and q0-q1 cross? Returns the parameter along q, or -1. */
  function cross2(p0: Pt, p1: Pt, q0: { x: number; y: number }, q1: { x: number; y: number }): number {
    const rx = p1.x - p0.x, ry = p1.y - p0.y, sx = q1.x - q0.x, sy = q1.y - q0.y, den = rx * sy - ry * sx;
    if (Math.abs(den) < 1e-9) return -1;
    const ox = q0.x - p0.x, oy = q0.y - p0.y, t = (ox * sy - oy * sx) / den, u = (ox * ry - oy * rx) / den;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? u : -1;
  }
  /** Cut the strip where the swipe p0-p1 crosses it (one cut per swipe segment). */
  function slice(p0: Pt, p1: Pt) {
    const q0 = { x: 0, y: 0 }, q1 = { x: 0, y: 0 };
    const end = Math.min(sim.front + (sim.done ? 0 : 1), sim.nEnd); // up to where the strip meets the fruit
    for (let c = 1; c < end; c++) {
      if (sim.cut[c] || sim.isRetired(sim.segA[c - 1])) continue;
      if (!nodeScreen(c - 1, q0) || !nodeScreen(c, q1) || cross2(p0, p1, q0, q1) < 0) continue;
      // close to where the strip leaves the fruit, cut right there; else as near the swipe as the piece sizes allow
      const hangs = !sim.done && !sim.cut[sim.front] && sim.segA[c - 1] === sim.segA[sim.front - 1];
      const at = hangs && c > sim.front - 6 ? [sim.front] : [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5].map((d) => c + d);
      if (at.some((k) => sim.snap(k))) {
        cuts++;
        peeler.afterCut(sim);
        return;
      }
    }
  }

  /** Review (#cutat=F1,F2,..): a quick swipe across the middle of the strip between the hand and the fruit. */
  function reviewSwipe() {
    const g = sim.grabbed, lo = g >= 0 ? nodeOf(g) : 0, hi = sim.done ? sim.nEnd : sim.front, i = Math.floor((lo + hi) / 2);
    const q0 = { x: 0, y: 0 }, q1 = { x: 0, y: 0 };
    nodeScreen(Math.max(0, i - 1), q0);
    nodeScreen(i, q1);
    const dx = q1.x - q0.x, dy = q1.y - q0.y, l = Math.hypot(dx, dy) || 1, mx = (q0.x + q1.x) / 2, my = (q0.y + q1.y) / 2;
    const now = performance.now(), a = { x: mx + (dy / l) * 60, y: my - (dx / l) * 60, t: now }, b = { x: mx - (dy / l) * 60, y: my + (dx / l) * 60, t: now };
    slice(a, b);
  }

  const slashCanvas = document.createElement("canvas");
  slashCanvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;z-index:2;pointer-events:none";
  canvas.after(slashCanvas);
  const sctx = slashCanvas.getContext("2d")!;
  function drawTrail() {
    const dpr = Math.min(window.devicePixelRatio, 2), w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
    if (slashCanvas.width !== w || slashCanvas.height !== h) {
      slashCanvas.width = w;
      slashCanvas.height = h;
    }
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.clearRect(0, 0, w, h);
    const now = performance.now(), life = 160;
    while (trail.length && now - trail[0].t > life) trail.shift();
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    sctx.lineCap = "round";
    for (let i = 1; i < trail.length; i++) {
      const a = 1 - (now - trail[i].t) / life;
      sctx.strokeStyle = `rgba(255, 246, 232, ${0.75 * a})`;
      sctx.lineWidth = 1 + 5 * a;
      sctx.beginPath();
      sctx.moveTo(trail[i - 1].x, trail[i - 1].y);
      sctx.lineTo(trail[i].x, trail[i].y);
      sctx.stroke();
    }
  }

  function pointAt(e: PointerEvent): Pt {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, t: performance.now() };
  }
  canvas.addEventListener("pointerdown", (e) => {
    if (!sim) return;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* some mobile browsers refuse; the swipe still works while the finger stays on the canvas */
    }
    startAuto();
    last = pointAt(e);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!sim || !last) return;
    const p = pointAt(e), d = Math.hypot(p.x - last.x, p.y - last.y);
    if (d < 2) return;
    const fast = d / Math.max(p.t - last.t, 1) * 1000 > SLASH_SPEED;
    if (fast) {
      if (trail.length === 0 || p.t - trail[trail.length - 1].t > 80) trail.push(last);
      trail.push(p);
      if (mode === "peeling") slice(last, p);
    }
    last = p;
  });
  const lift = () => (last = null);
  canvas.addEventListener("pointerup", lift);
  canvas.addEventListener("pointercancel", lift);

  ui.reset.addEventListener("click", () => {
    peeler.reset();
    sim.grabbed = -1;
    sim.lift = liftRest;
    sim.angle = 0;
    sim.reset();
    freeT.fill(-1);
    peelMesh.fade.fill(1);
    peelMesh.fadeDirty = true;
    peelMesh.mesh.visible = true;
    cuts = 0;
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
  window.addEventListener("resize", resize, { signal: ac.signal });

  const clock = new THREE.Clock();
  let acc = 0;
  function loop() {
    if (disposed) return;
    if (!hashFlag("freeze")) {
      acc = Math.min(acc + clock.getDelta(), 3 / 60); // never catch up more than 3 steps: a slow frame must not snowball
      while (acc >= 1 / 60) {
        tick(1 / 60);
        acc -= 1 / 60;
      }
    }
    syncFruit();
    peelMesh.update();
    drawTrail();
    ui.hint.textContent =
      mode === "intact" ? "Tap the mandarin to peel it" : mode === "peeling" && cuts === 0 ? "Swipe across the peel to cut it" : "";
    if (benchMs) ui.hint.textContent = `sim ${benchMs.toFixed(2)} ms / frame · ${sim.np} particles`;
    renderer.render(scene, camera);
    raf = requestAnimationFrame(loop);
  }

  init().catch((e) => {
    if (disposed) return;
    ui.loading.textContent = "Could not load the mandarin";
    console.error(e);
  });

  return () => {
    disposed = true;
    cancelAnimationFrame(raf);
    ac.abort();
    slashCanvas.remove();
    renderer.dispose();
    document.body.classList.remove("peeling", "peeled");
  };
}
