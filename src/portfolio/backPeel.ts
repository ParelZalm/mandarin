import * as THREE from "three";
import { loadFruit } from "@/play/fruit";
import { type FruitTextures, rindMaterial } from "@/play/materials";

/*
 * The project page's back button: a small mandarin beside the word "Back", with an arrow cut into its rind that
 * runs once around its middle. Hover it and the fruit turns like a spool, feeding the arrow off its front: the
 * piece unbends as it leaves, lies flat over the word with its orange side up, and the wide head opens out last.
 * Then the bare fruit rolls off the left edge of the screen. Leave it and it all plays backwards. The whole thing
 * leans a little towards the mouse.
 *
 * Two meshes share one rind surface: the arrow piece (a band around the equator, as wide as the head) and the rest
 * of the rind (the whole skin). A mask of the arrow in (longitude, latitude) cuts each to its part, so the cut is
 * exact whatever the meshes' resolution, and seamless while the arrow is on. Flat, the arrow keeps the
 * equator's lengths: a point at longitude u and latitude v (radians) lies at (u, v) times the equatorial radius.
 *
 * The canvas covers the corner of the page behind the link (no pointer events); the fruit is drawn where the link's
 * slot element is. Review hook: #peel=0.5 holds the peel at that point.
 */

const IN_TIME = 1.9, OUT_TIME = 1.2; // seconds for the whole hover-in / hover-out
const FEED_END = 0.78; // progress at which the arrow is all off; the fruit rolls away after that
const THICK = 0.05, GAP = 0.004; // rind thickness (a thick-skinned one), and its gap to the flesh (world units)
const FLAT = 0.8; // how far (in radii) past the peel point the piece takes to flatten across

/** The arrow, in radians of the rind (= radii when flat): u from the tail (0) to the tip, v across. */
const LEN = 0.9 * 2 * Math.PI;

/** Its outline, as cut by hand: a little lopsided, and wobbling along every cut. */
function arrowOutline(): [number, number][] {
  const u0 = LEN - 1.45; // where the head starts
  // tip, upper barb, back to the shaft, along it, the fletching, the tail corner, the nock; then the lower side
  const corners: [number, number][] = [
    [LEN, 0.02], [u0 - 0.3, 0.64], [u0 + 0.04, 0.2], [2.6, 0.18], [1.1, 0.205], [0.25, 0.37], [0.02, 0.35], [0.28, 0.01],
    [0.05, -0.33], [0.3, -0.35], [1.0, -0.19], [3.2, -0.2], [u0 + 0.08, -0.18], [u0 - 0.18, -0.57],
  ];
  // walk the outline, pushing each point out or in by a sum of waves of the distance walked
  const wob = (s: number) =>
    0.035 * Math.sin(1.7 * s + 1.3) + 0.022 * Math.sin(4.9 * s + 0.4) + 0.012 * Math.sin(11.3 * s + 2.2) + 0.006 * Math.sin(27.1 * s + 5.1);
  const out: [number, number][] = [];
  let s = 0;
  for (let c = 0; c < corners.length; c++) {
    const [ax, ay] = corners[c], [bx, by] = corners[(c + 1) % corners.length], l = Math.hypot(bx - ax, by - ay);
    const nx = (by - ay) / l, ny = -(bx - ax) / l, n = Math.ceil(l / 0.015);
    for (let i = 0; i < n; i++, s += l / n) {
      const t = i / n, w = wob(s) * Math.min(1, 0.4 + l); // short cuts (the barbs' backs, the nock) wobble less
      out.push([ax + (bx - ax) * t + nx * w, ay + (by - ay) * t + ny * w]);
    }
  }
  return out;
}

/** The arrow drawn over the rind's (longitude / 2pi, latitude / pi + 1/2) square: white inside. */
function arrowMask(): THREE.Texture {
  const W = 1024, H = 512, c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d")!, s = W / (2 * Math.PI); // texels per radian, both ways
  g.fillStyle = "#000";
  g.fillRect(0, 0, W, H);
  g.fillStyle = g.strokeStyle = "#fff";
  g.lineJoin = "round";
  g.lineWidth = 0.09 * s; // a knife doesn't do sharp corners in rind
  g.beginPath();
  for (const [u, v] of arrowOutline()) g.lineTo(u * s, H / 2 - v * s);
  g.closePath();
  g.fill();
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearFilter;
  return t;
}

// replaces the rind shader's last colour step: keep only this mesh's side of the cut. The arrow's edge is soft
// (one screen pixel of alpha, so it is antialiased); the skin keeps everything the arrow doesn't fully cover, and is
// drawn first, so at rest the arrow blends over the same rind and the cut doesn't show.
const MASK_GLSL = /* glsl */ `
  {
    vec3 pm = normalize(vRest);
    float th = atan(-pm.x, pm.z);
    th += th < 0.0 ? 6.2831853 : 0.0;
    float m = texture2D(uMask, vec2(th / 6.2831853, atan(pm.y, length(pm.xz)) / 3.14159265 + 0.5)).r;
    float w = max(fwidth(m), 1e-3);
    #if MASK_KEEP > 0
    float cov = smoothstep(0.5 - w, 0.5 + w, m);
    #else
    float cov = 1.0 - step(0.5 + w, m);
    #endif
    if (cov < 0.004) discard;
    diffuseColor.a *= cov;
  }
  diffuseColor.rgb *= col;`;

/** The Play rind material, cut by the arrow mask: keep 1 = the arrow, -1 = everything else. */
function maskedRind(tex: FruitTextures, mask: THREE.Texture, keep: 1 | -1): THREE.Material {
  const m = rindMaterial(tex), base = m.onBeforeCompile;
  m.defines = { ...(m.defines ?? {}), MASK_KEEP: keep };
  m.userData.peel.uFrontU.value = -1; // no torn-strip rims from Play: the cut here comes from the mask
  m.onBeforeCompile = (sh, r) => {
    base.call(m, sh, r);
    sh.uniforms.uMask = { value: mask };
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uMask;\nuniform float uRim;")
      .replace("diffuseColor.rgb *= col;", MASK_GLSL);
  };
  m.customProgramCacheKey = () => "backpeel" + keep;
  return m;
}

/** A two-layer (outer skin, inner pith) grid of (rows + 1) x (cols + 1) vertices per layer, with the rind
 *  material's attributes. rest(i, j, s) is the vertex's place on the fruit, in fruit radii. */
function layeredGrid(rows: number, cols: number, rest: (i: number, j: number, s: number) => THREE.Vector3): THREE.BufferGeometry {
  const per = (rows + 1) * (cols + 1), n = per * 2;
  const aRest = new Float32Array(n * 3), aInfo = new Float32Array(n * 2), aEdge = new Float32Array(n * 3);
  const index: number[] = [];
  for (let s = 0; s < 2; s++)
    for (let i = 0; i <= rows; i++)
      for (let j = 0; j <= cols; j++) {
        const k = s * per + i * (cols + 1) + j, r = rest(i, j, s);
        aRest.set([r.x, r.y, r.z], k * 3);
        aInfo.set([s, s], k * 2);
        aEdge.set([1, 1, 0], k * 3);
        if (i < rows && j < cols) {
          const b = k + cols + 1;
          index.push(k, b, k + 1, k + 1, b, b + 1);
        }
      }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute("aRest", new THREE.BufferAttribute(aRest, 3));
  g.setAttribute("aInfo", new THREE.BufferAttribute(aInfo, 2));
  g.setAttribute("aEdge", new THREE.BufferAttribute(aEdge, 3));
  g.setAttribute("aFade", new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
  g.setIndex(index);
  return g;
}

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const easeInOut = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export type BackPeel = {
  /** Put the canvas in host, drawing the fruit at slot and blurring word as the arrow comes over it. */
  attach(host: HTMLElement, slot: HTMLElement, word: HTMLElement): void;
  detach(): void;
  hover(on: boolean): void;
  dispose(): void;
};

let shared: BackPeel | null = null;
/** The one back peel of the page. It lives as long as the page does: setting it up (a WebGL context, the model, its
 *  textures, compiling its shaders) costs ~100 ms of main thread, so it is made once, ahead of time (see
 *  preloadBackPeel), and every project page's back link borrows it, instead of each making its own just as the zoom
 *  into the page starts, where that showed as a stutter. */
export function backPeel(): BackPeel {
  return (shared ??= startBackPeel(`${location.origin}/assets/`));
}
/** Make the back peel while the visitor is still looking at the home page. */
export function preloadBackPeel() {
  backPeel();
}

function startBackPeel(assets: string): BackPeel {
  const canvas = document.createElement("canvas");
  canvas.className = "peel-back";
  canvas.setAttribute("aria-hidden", "true");
  let slot: HTMLElement | null = null, word: HTMLElement | null = null;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(0, 1, 0, -1, 0.1, 100);
  camera.position.z = 20;

  // scene (canvas px * k, y up) > mouse lean about the arrow's middle > the fruit's spot (its centre at rest)
  const lean = new THREE.Group(), unlean = new THREE.Group(), spot = new THREE.Group();
  scene.add(lean);
  lean.add(unlean);
  unlean.add(spot);
  const fruitG = new THREE.Group(), fruitInner = new THREE.Group(); // fruitG pivots at the fruit's centre
  fruitG.add(fruitInner);
  spot.add(fruitG);

  const ac = new AbortController();
  let disposed = false, raf = 0, last = 0, ready = false;
  let hovered = false, p = 0, clock = 0;
  const mouse = { x: 0, y: 0, tx: 0, ty: 0 };
  const mask = arrowMask();

  // filled once the fruit has loaded
  let R0 = 1, L = 1, k = 0.01, rollDist = 0, NU = 0, NV = 0;
  let arrow: THREE.Mesh, uRow = new Float32Array(0), latCol = new Float32Array(0), rCol = new Float32Array(0);

  loadFruit(assets, renderer, { small: true }).then((f) => {
    if (disposed) return;
    fruitInner.add(f.root);
    fruitInner.position.y = -f.shape.cy;
    const rOut = (lat: number) => f.shape.rFlesh(Math.PI / 2 - lat) + GAP + THICK;
    R0 = rOut(0);
    L = LEN * R0;
    const dir = (lon: number, lat: number, r: number) =>
      new THREE.Vector3(-Math.sin(lon) * Math.cos(lat) * r, Math.sin(lat) * r, Math.cos(lon) * Math.cos(lat) * r);

    // the rest of the rind: the whole skin, on the fruit
    const NT = 128, NP = 64;
    const skinAt = (i: number, j: number, s: number) => {
      const lat = -Math.PI / 2 + (Math.PI * i) / NP;
      return dir((2 * Math.PI * j) / NT, lat, rOut(lat) - s * THICK);
    };
    const skinGeo = layeredGrid(NP, NT, (i, j, s) => skinAt(i, j, s).divideScalar(R0));
    const sp = skinGeo.attributes.position.array as Float32Array, sr = skinGeo.attributes.aRest.array as Float32Array;
    for (let q = 0; q < sp.length; q++) sp[q] = sr[q] * R0;
    skinGeo.computeVertexNormals();
    fruitG.add(new THREE.Mesh(skinGeo, maskedRind(f.tex, mask, -1)));

    // the arrow piece: a band around the equator, as wide as the head (rows along it, columns across)
    const wB = 0.8; // the widest barb, its wobble and the rounding
    NU = Math.ceil((LEN + 0.1) / 0.04);
    NV = 16;
    uRow = Float32Array.from({ length: NU + 1 }, (_, i) => -0.05 + ((LEN + 0.1) * i) / NU);
    latCol = Float32Array.from({ length: NV + 1 }, (_, j) => -wB + (2 * wB * j) / NV);
    rCol = Float32Array.from(latCol, (lat) => rOut(lat));
    const arrowGeo = layeredGrid(NU, NV, (i, j, s) => dir(uRow[i], latCol[j], rCol[j] - s * THICK).divideScalar(R0));
    (arrowGeo.attributes.position as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    arrow = new THREE.Mesh(arrowGeo, maskedRind(f.tex, mask, 1));
    arrow.frustumCulled = false;
    arrow.renderOrder = 1; // over the skin (see MASK_GLSL)
    spot.add(arrow);

    // compile the shaders off the main thread first (the rind's pores and noise take ANGLE about a second to
    // translate on Windows; compiled on first draw, that froze the page just as the zoom into it started)
    renderer.compileAsync(scene, camera).then(() => {
      if (disposed) return;
      ready = true;
      layout();
      kick();
    });
  });

  const tmpSize = new THREE.Vector2();
  /** Fit the scene to the canvas and the fruit to the slot. */
  function layout() {
    // detached, size it as it will be (portfolio.css: min(560px, 100vw) x 170px): resizing a WebGL canvas
    // reallocates its buffers, a GPU stall that would land just as the zoom into a project starts
    const cr = canvas.getBoundingClientRect();
    const W = canvas.isConnected ? Math.max(1, cr.width) : Math.min(560, innerWidth), H = canvas.isConnected ? Math.max(1, cr.height) : 170;
    const size = renderer.getSize(tmpSize);
    if (size.x !== W || size.y !== H) renderer.setSize(W, H, false);
    if (!ready || !slot) return;
    const sr = slot.getBoundingClientRect();
    k = (2 * R0) / Math.max(8, sr.height); // world units per CSS pixel
    Object.assign(camera, { left: 0, right: W * k, top: 0, bottom: -H * k });
    camera.updateProjectionMatrix();
    const sc = { x: sr.left - cr.left + sr.width / 2, y: sr.top - cr.top + sr.height / 2 }; // fruit centre (px)
    lean.position.set(sc.x * k + L / 2, -sc.y * k, 0); // lean about the middle of the laid-out arrow
    unlean.position.copy(lean.position).negate();
    spot.position.set(sc.x * k, -sc.y * k, 0);
    rollDist = (sc.x + sr.width / 2 + 16) * k; // far enough to leave by the canvas's left edge
    kick();
  }

  // ---------- pose ----------
  const Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1), qSpin = new THREE.Quaternion(), qRoll = new THREE.Quaternion();

  function pose() {
    // a: how much of the arrow (from its tail) has left the fruit. Resting, the fruit sways a little; hovering, it
    // turns on from there, so the arrow's tail comes round to the front and the arrow feeds off to the right.
    const rest = R0 * (-0.85 + 0.55 * Math.sin(clock * 0.6));
    const a = rest + (L - rest) * easeInOut(p / FEED_END);
    const roll = easeInOut((p - FEED_END) / (1 - FEED_END));
    // the word steps back (blurs and fades) as the arrow comes over it
    const over = easeInOut(p / FEED_END).toFixed(3);
    if (word && over !== word.style.getPropertyValue("--peel")) word.style.setProperty("--peel", over);
    qSpin.setFromAxisAngle(Y, a / R0); // fruit longitude u lands at u - a/R0 (0 = facing us)
    fruitG.quaternion.copy(qRoll.setFromAxisAngle(Z, (roll * rollDist) / R0)).multiply(qSpin);
    fruitG.position.set(-roll * rollDist, 0, 0);

    const P = arrow.geometry.attributes.position.array as Float32Array, per = (NU + 1) * (NV + 1);
    for (let s = 0; s < 2; s++)
      for (let i = 0; i <= NU; i++) {
        const U = uRow[i] * R0, on = U >= a, th = (U - a) / R0, d = a - U, fl = smooth(d / (FLAT * R0));
        const sn = Math.sin(th), cs = Math.cos(th), ur = uRow[i];
        // laid down, a hand-peeled piece is not quite flat: it keeps a little of the fruit's curve across, lies
        // in a gentle bow, rises and falls a little along its length, twists a touch, and its tail curls up
        const across = fl * 0.8;
        const bow = -0.1 * R0 * Math.sin((Math.PI * ur) / LEN) * fl;
        const rise = R0 * fl * (0.035 * Math.sin(1.9 * ur + 0.7) + 0.02 * Math.sin(4.3 * ur + 2) + 0.28 * Math.max(0, 1 - ur / 0.9) ** 2);
        const twist = 0.09 * Math.sin(1.3 * ur + 0.4) * fl;
        for (let j = 0; j <= NV; j++) {
          const lat = latCol[j], r = rCol[j] - s * THICK, cl = Math.cos(lat) * r, sl = Math.sin(lat) * r;
          const o = (s * per + i * (NV + 1) + j) * 3;
          if (on) {
            // still on the fruit, turned with it
            P[o] = -sn * cl;
            P[o + 1] = sl;
            P[o + 2] = cs * cl;
          } else {
            // off: out to the right from the front of the fruit, its cross-section opening from the fruit's curve
            P[o] = d;
            P[o + 1] = sl + (lat * R0 - sl) * across + bow;
            P[o + 2] = cl + (R0 - s * THICK - cl) * across + rise + twist * lat * R0;
          }
        }
      }
    arrow.geometry.attributes.position.needsUpdate = true;
    arrow.geometry.computeVertexNormals();
  }

  // ---------- loop ----------
  function kick() {
    if (!raf && !disposed) {
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }
  }
  function frame(now: number) {
    raf = 0;
    if (disposed) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const target = hovered ? 1 : 0;
    const hold = location.hash.match(/[#&]peel=([\d.]+)/); // review: #peel=0.5 holds the peel at that point
    if (hold) p = Math.min(1, +hold[1]);
    else if (reduce) p = target;
    else p += Math.max(-dt / OUT_TIME, Math.min(dt / IN_TIME, target - p));
    if (p <= 0 && !reduce) clock += dt; // the resting sway pauses while peeled, so it picks up where it was
    const tilt = location.hash.match(/[#&]lean=(-?[\d.]+),(-?[\d.]+)/); // review: #lean=x,y fakes the mouse (-1..1)
    if (tilt) (mouse.x = mouse.tx = +tilt[1]), (mouse.y = mouse.ty = +tilt[2]);
    mouse.x += (mouse.tx - mouse.x) * (1 - Math.exp(-6 * dt));
    mouse.y += (mouse.ty - mouse.y) * (1 - Math.exp(-6 * dt));
    lean.rotation.set(mouse.y * 0.35, mouse.x * 0.45, 0);
    // only while the project page shows (the canvas lives in it, and it is hidden on the way home)
    if (ready && slot && document.body.classList.contains("detail")) {
      pose();
      renderer.render(scene, camera);
    }
    raf = requestAnimationFrame(frame);
  }

  addEventListener(
    "pointermove",
    (e) => {
      const r = canvas.getBoundingClientRect(), cx = r.left + lean.position.x / k, cy = r.top - lean.position.y / k;
      mouse.tx = Math.max(-1, Math.min(1, (e.clientX - cx) / 420));
      mouse.ty = Math.max(-1, Math.min(1, (e.clientY - cy) / 320));
    },
    { signal: ac.signal },
  );
  const ro = new ResizeObserver(() => layout());
  ro.observe(canvas);
  document.fonts?.ready.then(() => !disposed && layout());
  kick();

  return {
    attach(host, s, w) {
      slot = s;
      word = w;
      host.appendChild(canvas);
      ro.observe(w);
      layout();
      kick();
    },
    detach() {
      if (word) {
        ro.unobserve(word);
        word.style.removeProperty("--peel");
      }
      canvas.remove();
      slot = word = null;
      hovered = false;
      p = 0; // the next page's back link starts whole
    },
    hover(on) {
      hovered = on;
      kick();
    },
    dispose() {
      if (shared === this) shared = null;
      disposed = true;
      cancelAnimationFrame(raf);
      ac.abort();
      ro.disconnect();
      scene.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      mask.dispose();
      renderer.dispose();
    },
  };
}
