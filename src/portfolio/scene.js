import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { PROJECTS, coverOf, makeImage, slug } from "./projects";

/**
 * The portfolio scene: the peeled mandarin, turning, hover, opening a segment, and the zoom into a project page.
 * Started once by <Mandarin> (the portfolio layout, which stays mounted between / and /projects/<slug>).
 * push(slug) asks the router for a project's address, back() for the way home; route(slug | null) is called on every
 * address change and plays the zoom to match it.
 * @param {{ push: (slug: string) => void, back: () => void }} opts
 */
export function startScene({ push, back }) {
  /* ---------- renderer / scene ---------- */
  const canvas = document.getElementById("gl");
  const ac = new AbortController(), signal = ac.signal;   // every window listener goes when the scene does
  let disposed = false, raf = 0, loaded = false, pending = null;
  const TEX_PHOTO = true;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = TEX_PHOTO ? +(location.hash.match(/exp=([\d.]+)/)?.[1] ?? 1.15) : 1.05;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.VSMShadowMap;
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;

  const camera = new THREE.PerspectiveCamera(+(location.hash.match(/[#&]fov=([0-9.]+)/)?.[1] ?? 15.4), 1, 0.05, 80);   // the video camera's lens
  const AIM = new THREE.Vector3(0, -0.05, 0);
  const CDIR = new THREE.Vector3(0.27, 0.36, 0.55).normalize();      // same view direction as the approved renders
  const RIGHT = new THREE.Vector3(), UPV = new THREE.Vector3();
  let SLOT = 0, camDist = 4, viewW = 1, viewH = 1, portrait = false;

  const hp = (k, d) => +(location.hash.match(new RegExp("[#&]" + k + "=([0-9.]+)"))?.[1] ?? d);   // review / tuning params
  const key = new THREE.DirectionalLight(0xfff0de, 1.9); key.position.set(-1.6, 3.2, 2.2);
  const sun = new THREE.DirectionalLight(0xffffff, 0.001); sun.position.set(0.8, 3.0, -2.1); sun.castShadow = true;   // shadow only
  sun.shadow.mapSize.set(512, 512); Object.assign(sun.shadow.camera, { left: -1.6, right: 1.6, top: 1.6, bottom: -1.6, near: 0.5, far: 8 });
  sun.shadow.radius = hp("sr", 22); sun.shadow.blurSamples = 25; sun.shadow.bias = -0.002;
  const rim = new THREE.DirectionalLight(0xffcf9a, 1.6); rim.position.set(2.4, 1.4, -2.6);
  scene.add(key, sun, sun.target, rim, new THREE.HemisphereLight(0xfff4ea, 0x2a2018, 0.35));

  const stage = new THREE.Group(); scene.add(stage);          // translates when a project opens
  const turn = new THREE.Group(); stage.add(turn);            // horizontal-scroll rotation
  const S = 10;                                               // model is in metres; scale to scene units

  /* ---------- materials ---------- */
  const GLSL_NOISE = `
    vec3 h33(vec3 p){ p = vec3(dot(p,vec3(127.1,311.7,74.7)), dot(p,vec3(269.5,183.3,246.1)), dot(p,vec3(113.5,271.9,124.6)));
      return fract(sin(p)*43758.5453123); }
    float h13(vec3 p){ return fract(sin(dot(p,vec3(12.9898,78.233,37.719)))*43758.5453); }
    float noise3(vec3 x){ vec3 i=floor(x); vec3 f=fract(x); f=f*f*(3.0-2.0*f);
      return mix(mix(mix(h13(i),h13(i+vec3(1,0,0)),f.x), mix(h13(i+vec3(0,1,0)),h13(i+vec3(1,1,0)),f.x),f.y),
                 mix(mix(h13(i+vec3(0,0,1)),h13(i+vec3(1,0,1)),f.x), mix(h13(i+vec3(0,1,1)),h13(i+vec3(1,1,1)),f.x),f.y), f.z); }
    vec2 voronoi3(vec3 x){ vec3 i=floor(x), f=fract(x); float d1=8.0, d2=8.0;
      for(int k=-1;k<=1;k++) for(int j=-1;j<=1;j++) for(int n=-1;n<=1;n++){
        vec3 g=vec3(float(n),float(j),float(k)); vec3 r=g+h33(i+g)-f; float d=dot(r,r);
        if(d<d1){ d2=d1; d1=d; } else if(d<d2){ d2=d; } }
      return vec2(sqrt(d1), sqrt(d2)); }`;

  // textures baked from the Blender material (colour with strands + inner membrane, roughness, normal) - shared atlas
  const A = "/assets/";
  const TEX = { color: A + "seg_color.jpg", normal: A + "seg_normal.jpg", rough: A + "seg_rough.jpg", matcap: A + "matcap.png",
                photo: true, gain: 2.858469555954583, atlas: [4, 3] };   // gain + atlas: public/assets/matcap.json
  const texLoader = new THREE.TextureLoader();
  function loadTex(url, srgb) {
    const t = texLoader.load(url); t.flipY = false; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy(); return t;
  }
  let segTex = null;
  const PHOTO_G = (+(location.hash.match(/gg=([0-9.]+)/)?.[1] ?? 1.2)).toFixed(3);   // ACES pushes saturated orange toward red
  const PHOTO_SAT = (+(location.hash.match(/sat=([\d.]+)/)?.[1] ?? 1.0)).toFixed(3);   // GLSL float literal
  function specMatcap() {                 // reflection of a soft studio softbox (upper left, like the glints in the photo) + small kicker
    const S = 256, c = document.createElement("canvas"); c.width = c.height = S; const x = c.getContext("2d");
    x.fillStyle = "#000"; x.fillRect(0, 0, S, S);
    const blob = (nx, ny, r, a) => { const px = (nx * 0.495 + 0.5) * S, py = (0.5 - ny * 0.495) * S;
      const gr = x.createRadialGradient(px, py, 0, px, py, r * S);
      gr.addColorStop(0, `rgba(255,250,240,${a})`); gr.addColorStop(0.45, `rgba(255,246,232,${a * 0.55})`); gr.addColorStop(1, "rgba(255,240,220,0)");
      x.fillStyle = gr; x.fillRect(0, 0, S, S); };
    blob(-0.28, 0.42, 0.16, 1.0); blob(0.42, 0.30, 0.07, 0.45); blob(0.0, -0.55, 0.12, 0.12);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  }
  const SHARED = { uGround: { value: 0 }, uOccH: { value: 0.2 }, uOccMin: { value: hp("om", 1) } };   // ground height / occlusion height, shared by all segments
  /** Per vertex: how far (m) it is from the segment's inner edge, the faces that point at the core (local -y). The edge
   *  curves, so the pith cream can't go by local y alone. Only points near the inside are measured (others: 1). */
  function innerDistance(g) {
    const p = g.attributes.position, n = g.attributes.normal, edge = [], d = new Float32Array(p.count).fill(1);
    for (let k = 0; k < p.count; k++) if (n.getY(k) < -0.6) edge.push(p.getX(k), p.getY(k), p.getZ(k));
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
      if (y > -0.003) continue;
      let best = 1;
      for (let j = 0; j < edge.length; j += 3) {
        const dx = x - edge[j], dy = y - edge[j + 1], dz = z - edge[j + 2], q = dx * dx + dy * dy + dz * dz;
        if (q < best) best = q;
      }
      d[k] = Math.sqrt(best);
    }
    g.setAttribute("aInner", new THREE.BufferAttribute(d, 1));
  }
  function matcapSegmentMaterial() {      // the video's own lighting: albedo x matcap(view normal) x gain, no re-lighting
    segTex ||= { map: loadTex(TEX.color, true), matcap: loadTex(TEX.matcap, true), normalMap: loadTex(TEX.normal, false),
                 rough: loadTex(TEX.rough, false), spec: specMatcap() };
    const g = TEX.gain * hp("mg", 1), ns = hp("ns", 0);
    const m = new THREE.MeshMatcapMaterial({ map: segTex.map, matcap: segTex.matcap, color: new THREE.Color(g, g, g),
      normalMap: segTex.normalMap, normalScale: new THREE.Vector2(ns, -ns) });   // -y: glTF UVs without tangents
    m.toneMapped = false;                                  // texture x matcap already is the photo's display colour
    const u = { uHi: { value: 0 }, uSpec: { value: segTex.spec }, uRough: { value: segTex.rough }, uSpecK: { value: hp("sk", 0) }, uTrans: { value: hp("tr", 0) },
               uGlaze: { value: hp("gl", 0) }, uDiff: { value: hp("df", 0) }, ...SHARED,
               uDA: { value: new THREE.Vector2() }, uDB: { value: new THREE.Vector2() }, uTM: { value: 0 } };
    m.userData.u = u;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      // vFlat: how much this is one of the segment's flat sides (their normals lie along its local x, the tangent)
      // vInner: the local y of the normal (the inner edge, where the segment meets the core, faces -y) and the distance
      // to that edge (aInner, see innerDistance)
      sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nvarying float vWY;\nvarying float vFlat;\nattribute float aInner;\nvarying vec2 vInner;")
        .replace("#include <beginnormal_vertex>", "#include <beginnormal_vertex>\n  vFlat = abs(normalize(objectNormal).x);\n  vInner = vec2(normalize(objectNormal).y, aInner);")
        .replace("#include <project_vertex>", "#include <project_vertex>\n  vWY = (modelMatrix * vec4(transformed, 1.0)).y;");
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nuniform float uHi;\nuniform sampler2D uSpec;\nuniform sampler2D uRough;\nuniform float uSpecK;\nuniform float uTrans;\nuniform float uGlaze;\nuniform float uDiff;\nuniform float uGround;\nuniform float uOccH;\nuniform float uOccMin;\nvarying float vWY;\nvarying float vFlat;\nvarying vec2 vInner;\nuniform vec2 uDA;\nuniform vec2 uDB;\nuniform float uTM;")
        .replace(/vec2 uv = vec2\( dot\( x, normal \), dot\( y, normal \) \) \* 0\.495 \+ 0\.5;/, "vec2 uv = normal.xy * 0.495 + 0.5;")
        .replace("#include <map_fragment>",                // position-locked photo: the tile of whichever segment sat here in the video
          // ...and the inner edge is the core's cream pith (as pithMaterial), fading into the flesh over the last ~1.2 mm
          // of the flat sides. Coloured here: the atlas around that edge is too thin and patchy to survive mipmapping
          `diffuseColor *= mix(texture2D(map, vMapUv + uDA), texture2D(map, vMapUv + uDB), uTM);
          float pith = max(smoothstep(-0.4, -0.75, vInner.x), smoothstep(0.0012, 0.00035, vInner.y));
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * 0.42 * vec3(1.0, 0.93, 0.8), pith);`)
        .replace("#include <opaque_fragment>", `
          float gloss = 1.0 - texture2D(uRough, vMapUv).r;                 // wet vesicle domes, matte strands
          vec3 nMac = normalize(vNormal);                                    // smooth surface normal (no cell relief)
          vec3 alb = diffuseColor.rgb; float amx = max(alb.r, max(alb.g, alb.b)) + 1e-4;
          float org = smoothstep(0.22, 0.5, (alb.r - alb.g) / amx);         // 1 = deep orange flesh, 0 = pale yellow / white strands
          vec3 sMac = texture2D(uSpec, nMac.xy * 0.495 + 0.5).rgb;
          vec3 glint = max(texture2D(uSpec, normal.xy * 0.495 + 0.5).rgb - 0.85 * sMac, 0.0);
          outgoingLight += glint * gloss * uSpecK * mix(0.2, 1.0, org);      // sharp glints on the orange vesicles, muted on yellows
          outgoingLight += sMac * uGlaze * org * (0.35 + 0.65 * alb / amx);  // soft coloured glaze over the orange
          float thin = pow(1.0 - clamp(nMac.z, 0.0, 1.0), 2.0);              // light passing through thin edges / seams
          outgoingLight = mix(outgoingLight, diffuseColor.rgb * 0.55, 0.18 * uTrans)              // softer, flatter shading
                        + diffuseColor.rgb * vec3(1.0, 0.6, 0.22) * uTrans * (0.10 + 0.45 * thin);  // inner orange glow
          outgoingLight = mix(outgoingLight, alb * 0.6, 0.35 * (1.0 - org) * uDiff);   // yellows: flatter, diffuse
          // a flat side seen edge-on is the inside of a seam between two segments: there the eye meets the pale
          // membrane, not the cut flesh the side's texture shows (that would draw a saturated orange line)
          float seam = smoothstep(0.8, 0.95, vFlat) * smoothstep(0.45, 0.85, 1.0 - abs(nMac.z));
          outgoingLight = mix(outgoingLight, vec3(0.9, 0.78, 0.6) * (0.3 + 0.5 * matcapColor.r), 0.75 * seam);
          outgoingLight *= mix(uOccMin, 1.0, smoothstep(0.0, uOccH, vWY - uGround));      // ground occlusion: soft dark bottom
          float rimL = pow(1.0 - abs(normal.z), 2.0);
          outgoingLight *= 1.0 + 0.16 * uHi;
          outgoingLight += vec3(1.0, 0.8, 0.55) * rimL * 0.5 * uHi;          // hover highlight
          #include <opaque_fragment>`);
    };
    return m;
  }
  function bakedSegmentMaterial() {
    segTex ||= { map: loadTex(TEX.color, true), normalMap: loadTex(TEX.normal, false), roughnessMap: loadTex(TEX.rough, false) };
    const m = new THREE.MeshPhysicalMaterial({
      ...segTex, roughness: 1, normalScale: TEX.photo ? new THREE.Vector2(0.3, -0.3) : new THREE.Vector2(1.3, -1.3),   // -y: glTF UVs without tangents
      clearcoat: TEX.photo ? 0.22 : 0.4, clearcoatRoughness: 0.25, sheen: TEX.photo ? 0 : 0.12, sheenColor: new THREE.Color("#ffc490"), sheenRoughness: 0.5,
      envMapIntensity: TEX.photo ? +(location.hash.match(/env=([0-9.]+)/)?.[1] ?? 0.2) : 0.7
    });
    const u = { uHi: { value: 0 } }; m.userData.u = u;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nuniform float uHi;")
        .replace("#include <map_fragment>", `#include <map_fragment>
          {
            vec3 c = diffuseColor.rgb; float mx = max(c.r, max(c.g, c.b)), sat = (mx - min(c.r, min(c.g, c.b))) / max(mx, 1e-4);
            ${TEX.photo ? "diffuseColor.rgb = max(mix(vec3(dot(c, vec3(0.3, 0.59, 0.11))), c, " + PHOTO_SAT + ") * mix(vec3(1.0), vec3(1.0, " + PHOTO_G + ", 1.0), smoothstep(0.45, 0.8, sat)), 0.0);"   // photo: counter ACES desaturation
                        : "diffuseColor.rgb = mix(c, pow(c, vec3(1.0, 1.28, 1.7)), smoothstep(0.35, 0.7, sat));"}   // deepen flesh only (procedural bake)
          }`)
        .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
          float rimL = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 2.0);
          totalEmissiveRadiance += diffuseColor.rgb * (${TEX.photo ? "0.0" : "0.05"} + 0.16 * uHi)   // fake light through the flesh
                                 + vec3(1.0, 0.8, 0.55) * rimL * 0.8 * uHi;          // hover highlight`);
    };
    return m;
  }

  function segmentMaterial(rest, seed) {          // procedural fallback (no baked textures)
    const m = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color("#fb6c00"), roughness: 0.3, clearcoat: 0.55, clearcoatRoughness: 0.22,
      sheen: 0.15, sheenColor: new THREE.Color("#ffc490"), sheenRoughness: 0.5, envMapIntensity: 0.6
    });
    const u = { uRest: { value: rest }, uHi: { value: 0 }, uSeed: { value: seed } };
    m.userData.u = u;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nuniform mat4 uRest;\nvarying vec3 vRest;\nvarying vec3 vRestN;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRest = (uRest * vec4(position, 1.0)).xyz;\nvRestN = (uRest * vec4(objectNormal, 0.0)).xyz;");
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uHi;\nuniform float uSeed;\nvarying vec3 vRest;\nvarying vec3 vRestN;\nfloat gW;\nfloat gH;\n" + GLSL_NOISE)
        .replace("#include <color_fragment>", `#include <color_fragment>
          {
            vec3 p = vRest;
            float radial = abs(dot(normalize(vRestN.xz + 1e-5), normalize(p.xz + 1e-5)));
            float outer = smoothstep(0.45, 0.85, radial);                         // veins live on the outer skin
            vec3 q = p * vec3(205.0, 82.0, 205.0) + uSeed;
            q += (vec3(noise3(q * 0.7), noise3(q * 0.7 + 4.1), noise3(q * 0.7 + 9.3)) - 0.5) * 0.9;   // organic, not a grid
            vec2 F = voronoi3(q);
            float vein = (1.0 - smoothstep(0.012, 0.05, F.y - F.x)) * smoothstep(0.25, 0.6, noise3(q * 0.45 + 2.0));
            float ang = atan(p.z, p.x);
            float strand = smoothstep(0.72, 0.95, noise3(vec3(ang * 40.0, p.y * 45.0, uSeed)));
            float r = length(p.xz) + (noise3(p * 900.0) - 0.5) * 0.0016;
            float inner = 1.0 - smoothstep(0.0045, 0.0070, r);                     // torn membrane on the inner edge
            gW = clamp(max(max(vein * 0.8, strand * 0.4) * mix(0.15, 1.0, outer), inner * 0.92), 0.0, 1.0);
            gH = (1.0 - F.x) * outer - vein * 0.35;                                // juice sacs bulge between the veins
            vec3 flesh = diffuseColor.rgb * (0.80 + 0.30 * noise3(p * 900.0 + uSeed)) * (1.12 - 0.3 * F.x);   // mottling
            float phi = atan(p.y, length(p.xz));                                   // flat sides: sacs radiate from the inner edge
            float streak = noise3(vec3(phi * 70.0, length(vec2(length(p.xz), p.y)) * 260.0, uSeed));
            flesh *= mix(0.82 + 0.34 * streak, 1.0, outer);
            diffuseColor.rgb = mix(flesh, vec3(0.93, 0.86, 0.73), gW * 0.9);
          }`)
        .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.78, gW);")
        .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
          {
            vec3 sp = -vViewPosition; vec3 sx = dFdx(sp), sy = dFdy(sp);
            vec2 dh = vec2(dFdx(gH), dFdy(gH)) * 0.0035;
            vec3 r1 = cross(sy, normal), r2 = cross(normal, sx); float det = dot(sx, r1) * faceDirection;
            normal = normalize(abs(det) * normal - sign(det) * (dh.x * r1 + dh.y * r2));
          }`)
        .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
          float rimL = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 2.0);
          totalEmissiveRadiance += diffuseColor.rgb * (0.05 + 0.16 * uHi) * (1.0 - gW)        // fake light through the flesh
                                 + vec3(1.0, 0.8, 0.55) * rimL * 0.8 * uHi;                      // hover highlight`);
    };
    return m;
  }
  function pithMaterial(rest, translucent) {
    if (TEX && TEX.matcap) {             // cream membrane under the video's own lighting: fills the seams like the white pith in the video
      segTex ||= { map: loadTex(TEX.color, true), matcap: loadTex(TEX.matcap, true), normalMap: loadTex(TEX.normal, false),
                   rough: loadTex(TEX.rough, false), spec: specMatcap() };
      const k = TEX.gain * hp("pc", 0.42);
      return Object.assign(new THREE.MeshMatcapMaterial({ matcap: segTex.matcap, color: new THREE.Color(k, k * 0.93, k * 0.8),
        side: translucent ? THREE.DoubleSide : THREE.FrontSide, transparent: !!translucent, opacity: translucent ? 0.82 : 1 }), { toneMapped: false });
    }
    const m =new THREE.MeshStandardMaterial({ color: new THREE.Color("#efe6d6"), roughness: 0.85, envMapIntensity: 0.6,
      side: translucent ? THREE.DoubleSide : THREE.FrontSide, transparent: !!translucent, opacity: translucent ? 0.82 : 1 });
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uRest = { value: rest };
      sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nuniform mat4 uRest;\nvarying vec3 vRest;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRest = (uRest * vec4(position, 1.0)).xyz;");
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vRest;\n" + GLSL_NOISE)
        .replace("#include <color_fragment>", `#include <color_fragment>
          float ang = atan(vRest.z, vRest.x);
          float fib = noise3(vec3(ang * 24.0, vRest.y * 70.0, 0.0)) * 0.6 + noise3(vRest * 1400.0) * 0.4;   // vertical fibres
          diffuseColor.rgb *= 0.82 + 0.28 * fib;`);
    };
    return m;
  }

  /* ---------- model ---------- */
  const segs = [];
  let groundY = 0, fruitH = 0.6, fruitR = 0.3;
  function contactShadow(R) {            // soft dark core where the fruit sits (the cast shadow alone reads as a hard blob)
    const c = document.createElement("canvas"); c.width = c.height = 256; const x = c.getContext("2d");
    const g = x.createRadialGradient(128, 128, 0, 128, 128, 128);
    [[0, 0.78], [0.3, 0.6], [0.5, 0.32], [0.72, 0.1], [1, 0]].forEach(([t, a]) => g.addColorStop(t, `rgba(0,0,0,${a * hp("co", 1)})`));
    x.fillStyle = g; x.fillRect(0, 0, 256, 256);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(2.5 * R, 2.5 * R),
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), color: 0x000000, transparent: true, depthWrite: false, toneMapped: false }));
    m.rotation.x = -Math.PI / 2; m.position.set(-0.1 * R, groundY + 0.001, 0.12 * R); m.renderOrder = 1; return m;
  }
  new GLTFLoader().load(A + "mandarin.glb", (gltf) => {
    if (disposed) return;
    const TALL = +(location.hash.match(/tall=([0-9.]+)/)?.[1] ?? 1);   // video fruit is a little rounder
    const root = gltf.scene; root.scale.set(S, S * TALL, S); turn.add(root);
    const box = new THREE.Box3();
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.updateMatrix(); const rest = o.matrix.clone();
      o.castShadow = true; o.receiveShadow = false;
      if (o.name.startsWith("GEO-segment")) {
        const dir = new THREE.Vector3(o.position.x, 0, o.position.z).normalize();
        if (TEX && TEX.atlas.length === 2) {           // per-segment texture: tile i of the atlas belongs to segment i
          const [co, ro] = TEX.atlas, i = parseInt(o.name.match(/(\d+)$/)[1]) - 1, uv = o.geometry.attributes.uv;
          for (let k = 0; k < uv.count; k++) uv.setXY(k, (uv.getX(k) + (i % co)) / co, (uv.getY(k) + Math.floor(i / co)) / ro);
          uv.needsUpdate = true;
        }
        innerDistance(o.geometry);
        o.scale.x *= +(location.hash.match(/gap=([0-9.]+)/)?.[1] ?? 1);   // local x = tangent: close the seams like the video
        o.material = TEX && o.geometry.attributes.uv ? (TEX.matcap && !/lit/.test(location.hash) ? matcapSegmentMaterial() : bakedSegmentMaterial()) : segmentMaterial(rest, segs.length * 7.31);
        segs.push({ mesh: o, rest: o.position.clone(), dir, angle: Math.atan2(dir.z, dir.x), hi: 0, o: 0, target: 0,
                    tile: parseInt(o.name.match(/(\d+)$/)[1]) - 1 });
        o.geometry.computeBoundingBox(); box.union(o.geometry.boundingBox.clone().applyMatrix4(rest));
        Object.assign(segs[segs.length - 1], { restQ: o.quaternion.clone(), centre: o.geometry.boundingBox.getCenter(new THREE.Vector3()) });
      } else {
        o.material = pithMaterial(rest, o.name.includes("membrane"));
      }
    });
    segs.sort((a, b) => a.angle - b.angle);
    segs.forEach((s, i) => { s.index = i; s.mesh.userData.seg = s; });
    groundY = box.min.y * S * TALL;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), new THREE.ShadowMaterial({ opacity: hp("so", 0.42) }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = groundY - 0.002; ground.receiveShadow = true; stage.add(ground);
    key.target.position.set(0, groundY, 0); sun.target.position.set(0, groundY, 0);
    fruitH = (box.max.y - box.min.y) * S * TALL; fruitR = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) * S / 2;
    SHARED.uOccH.value = fruitH * hp("oh", 0.8);
    stage.add(contactShadow(fruitR));
    resize(); snapTo(nearestSeg(rotTarget)); rot = rotTarget;
    document.getElementById("loading").style.opacity = 0;
    raf = requestAnimationFrame(loop);
    // review hooks: #hover=3 or #open=3 show a state directly (handy for screenshots and deep links)
    const m = location.hash.match(/(hover|open)=(\d+)/);
    if (m) { const s = segs[(+m[2] - 1 + segs.length) % segs.length]; if (m[1] === "open") openProject(s); else { snapTo(s); rot = rotTarget; setHover(s); }
      for (let i = 0; i < 160; i++) update(0.03);
      const zm = location.hash.match(/[#&]zoom=([0-9.]+)/);   // review: #open=3&zoom=0.6 holds the zoom into the segment there
      if (zm && m[1] === "open") { Z.seg = s; Z.z = Z.zt = Math.min(1, +zm[1]); update(0); } }
    loaded = true; route(pending, true);
    if (SOLO) {   // review hook: #solo=T&saz=deg&sel=deg shows segment mesh T alone, spun about its own centre
      const s = segs.find((q) => q.tile === +SOLO - 1);
      root.traverse((o) => { if (o.isMesh && o !== s.mesh) o.visible = false; });
      turn.rotation.set(0, 0, 0); turn.updateMatrixWorld(true);
      const c = new THREE.Box3().setFromObject(s.mesh).getCenter(new THREE.Vector3());
      const piv = new THREE.Group(); piv.position.copy(c); scene.add(piv); piv.updateMatrixWorld(true); piv.attach(s.mesh);
      piv.position.set(0, c.y, 0);
      piv.quaternion.setFromAxisAngle(RIGHT, THREE.MathUtils.degToRad(hp("sel", 0)))
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(hp("saz", 0))));
      document.body.classList.add("match"); renderer.setClearColor(0x6e6e6e, 1); scene.background = new THREE.Color(0x6e6e6e);
    }
  }, undefined, (e) => { if (disposed) return; document.getElementById("loading").textContent = "Could not load the mandarin"; console.error(e); });

  /* ---------- layout ---------- */
  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h, false); camera.aspect = w / h; portrait = w / h < 0.9;
    const vf = THREE.MathUtils.degToRad(camera.fov), hf = 2 * Math.atan(Math.tan(vf / 2) * camera.aspect);
    camDist = Math.max(1.75 / (2 * Math.tan(vf / 2)), (portrait ? 1.5 : 2.3) / (2 * Math.tan(hf / 2)));
    camera.position.copy(AIM).addScaledVector(CDIR, camDist); camera.lookAt(AIM); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    RIGHT.set(1, 0, 0).applyQuaternion(camera.quaternion); RIGHT.y = 0; RIGHT.normalize();
    UPV.set(0, 1, 0).applyQuaternion(camera.quaternion);
    SLOT = Math.atan2(RIGHT.z, RIGHT.x);                      // the side slot: segments here slide out to the right like a page
    if (segs.length) {                                         // snap the slot onto a rest angle: one snap = exactly the video pose
      const w = (a) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
      SLOT = segs.reduce((b, s) => (Math.abs(w(s.angle - SLOT)) < Math.abs(w(b.angle - SLOT)) ? s : b)).angle;
    }
    viewH = 2 * camDist * Math.tan(vf / 2); viewW = viewH * camera.aspect;
    Z.still = 0;                                               // a resize clears the canvas: draw again
    sizePost();
  }
  window.addEventListener("resize", resize, { signal });

  /* ---------- depth of field (post) ---------- */
  // The fruit is focused on its front and goes soft away from it. An open segment stays clean: it is drawn
  // into a mask (white = how far it has slid out) and the post pass leaves masked pixels sharp and doesn't
  // let them spread blur onto their neighbours.
  const postScene = new THREE.Scene(), postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const postMat = new THREE.ShaderMaterial({
    uniforms: { tCol: { value: null }, tDep: { value: null }, tMask: { value: null }, uMaskOn: { value: 0 },
                uTexel: { value: new THREE.Vector2() }, uNear: { value: camera.near },
                uFar: { value: camera.far }, uFocus: { value: 4 }, uAper: { value: 45 }, uMax: { value: 9 } },
    vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `
      uniform sampler2D tCol; uniform sampler2D tDep; uniform sampler2D tMask; uniform float uMaskOn; uniform vec2 uTexel;
      uniform float uNear; uniform float uFar; uniform float uFocus; uniform float uAper; uniform float uMax;
      varying vec2 vUv;
      float vz(vec2 uv) { float z = texture2D(tDep, uv).x * 2.0 - 1.0; return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
      float coc(float z) { return clamp(abs(z - uFocus) / z * uAper, 0.0, uMax); }    // blur radius in pixels (thin lens)
      float mk(vec2 uv) { return uMaskOn > 0.5 ? texture2D(tMask, uv).r : 0.0; }
      void main() {
        float cz = vz(vUv), cc = coc(cz);
        vec4 acc = texture2D(tCol, vUv); float ws = 1.0;
        for (int i = 0; i < 48; i++) {                          // golden-angle disc, scatter-as-gather
          float fi = float(i) + 0.5, r = sqrt(fi / 48.0) * uMax, a = fi * 2.39996323;
          vec2 suv = vUv + vec2(cos(a), sin(a)) * r * uTexel;
          float sz = vz(suv), w = smoothstep(r - 1.0, r + 0.5, coc(sz) * (1.0 - mk(suv)));   // this sample's blur disc reaches us
          if (sz > cz + 0.02) w *= smoothstep(r - 1.0, r + 0.5, cc);       // background never smears over a sharper front
          acc += texture2D(tCol, suv) * w; ws += w;
        }
        gl_FragColor = mix(acc / ws, texture2D(tCol, vUv), mk(vUv));
      }`,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false });
  postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMat));
  let rt = null, maskRt = null;
  const maskMat = new THREE.MeshBasicMaterial({ toneMapped: false }), clearC = new THREE.Color();
  function sizePost() {
    if (/nodof/.test(location.hash)) return;
    const v = renderer.getDrawingBufferSize(new THREE.Vector2()), pr = renderer.getPixelRatio();
    rt?.dispose(); maskRt?.dispose();
    maskRt = new THREE.WebGLRenderTarget(v.x, v.y, { samples: 4 });   // multisampled, so its edge matches the picture's
    postMat.uniforms.tMask.value = maskRt.texture;
    rt = new THREE.WebGLRenderTarget(v.x, v.y, { samples: 4, depthTexture: new THREE.DepthTexture(v.x, v.y) });
    rt.isXRRenderTarget = true;                                 // three then tone-maps + sRGB-encodes exactly as it does on screen
    rt.texture.colorSpace = THREE.SRGBColorSpace; rt.texture.internalFormat = "RGBA8";   // ...and the bytes are stored as-is
    postMat.uniforms.tCol.value = rt.texture; postMat.uniforms.tDep.value = rt.depthTexture;
    postMat.uniforms.uTexel.value.set(1 / v.x, 1 / v.y);
    postMat.uniforms.uAper.value = postMat.userData.aper = hp("dof", 2.1) * 45 * pr * v.y / (900 * pr);
    postMat.uniforms.uMax.value = postMat.userData.max = 11 * pr * v.y / (900 * pr);
  }


  /* ---------- turning ---------- */
  let rot = 0, rotTarget = 0, vel = 0, current = 0, hovered = null, openSeg = null, pendingOpen = null, snapTimer = 0;
  const TAU = Math.PI * 2;
  const thetaFor = (s, near) => { let t = s.angle - SLOT; t += Math.round((near - t) / TAU) * TAU; return t; };
  function nearestSeg(r) {
    let best = segs[0], bd = 1e9;
    for (const s of segs) { const d = Math.abs(thetaFor(s, r) - r); if (d < bd) { bd = d; best = s; } }
    return best;
  }
  function snapTo(s) { rotTarget = thetaFor(s, rotTarget); }
  function stepBy(k) { const n = segs[(nearestSeg(rotTarget).index + k + segs.length) % segs.length]; return n; }

  function openProject(s) {
    if (openSeg && openSeg !== s) openSeg.target = 0;
    openSeg = s; pendingOpen = s; snapTo(s); fillPanel(PROJECTS[s.index]); setPeek(s.index);
  }
  function closeProject() {
    if (openSeg) openSeg.target = 0;
    openSeg = null; pendingOpen = null; document.body.classList.remove("open"); setPeek(current);
  }

  /* ---------- pointer / wheel / keys ---------- */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  let down = null, dragging = false, lastX = 0, lastT = 0;
  // the open segment floats: moving the mouse pushes it round its own centre (in the direction of the move,
  // harder the faster), it drifts on with little resistance, then a weak pull rewinds it to where it sat,
  // dipping a little past before it comes to rest. Units: 1 = 30% of the screen's width/height of mouse travel.
  const mouse = { x: 0, y: 0, px: NaN, py: NaN, seen: false };
  const tilt = new THREE.Vector2(), tiltV = new THREE.Vector2(), qT3 = new THREE.Quaternion();
  const TILT_K = 2.5, TILT_C = 1.75, TILT_PUSH = 1.3; // pull back to rest, drag (about 10% dip past rest), push per unit of travel
  const qP = new THREE.Quaternion(), qT = new THREE.Quaternion(), qT2 = new THREE.Quaternion(), tAx = new THREE.Vector3(), tV = new THREE.Vector3(), tV2 = new THREE.Vector3();
  let tiltAmt = 0;
  window.addEventListener("pointermove", (e) => { mouse.x = e.clientX; mouse.y = e.clientY; mouse.seen = e.pointerType === "mouse" || e.pointerType === "pen"; }, { signal });
  function pick(e) {
    ndc.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(segs.map((s) => s.mesh), false)[0];
    return hit ? hit.object.userData.seg : null;
  }
  canvas.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY }; dragging = false; lastX = e.clientX; lastT = performance.now(); vel = 0; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener("pointermove", (e) => {
    if (down) {
      const dx = e.clientX - lastX;
      if (!dragging && Math.abs(e.clientX - down.x) > 5) { dragging = true; canvas.classList.add("dragging"); if (openSeg) closeProject(); setHover(null); }
      if (dragging) {
        const k = 2.4 / window.innerWidth * Math.PI;
        rotTarget -= dx * k; const now = performance.now(); vel = -dx * k / Math.max(8, now - lastT) * 16; lastT = now;
      }
      lastX = e.clientX; return;
    }
    setHover(openSeg ? null : pick(e));
  });
  canvas.addEventListener("pointerup", (e) => {
    if (!down) return;
    if (!dragging) {
      const s = pick(e);
      if (s && s === openSeg) goDetail(s); else if (s) openProject(s); else closeProject();
    } else { rotTarget += vel * 6; snapTo(nearestSeg(rotTarget)); }
    down = null; dragging = false; canvas.classList.remove("dragging");
  });
  canvas.addEventListener("pointerleave", () => { if (!down) setHover(null); });
  window.addEventListener("wheel", (e) => {
    if (inDetail()) return;                                    // the project page scrolls
    e.preventDefault();
    if (openSeg) closeProject();
    rotTarget += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * 0.0024;
    clearTimeout(snapTimer); snapTimer = setTimeout(() => snapTo(nearestSeg(rotTarget)), 140);
  }, { passive: false, signal });
  window.addEventListener("keydown", (e) => {
    if (inDetail()) { if (e.key === "Escape") back(); return; }
    if (e.key === "Enter" && openSeg && document.activeElement === document.body) return goDetail(openSeg);
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const n = stepBy(e.key === "ArrowRight" ? 1 : -1);
      if (openSeg) openProject(n); else snapTo(n);
    } else if (e.key === "Enter" && !openSeg) openProject(nearestSeg(rotTarget));
    else if (e.key === "Escape") closeProject();
  }, { signal });

  /* ---------- HTML: peek, floating card, panel ---------- */
  // a real project shows its cover screenshot; a placeholder gets a drawn stand-in
  const IMGS = PROJECTS.map((p, i) => coverOf(p) || makeImage(p, i));
  const BACKS = PROJECTS.map((p, i) => coverOf(p) || makeImage(p, i, 1600, 1000, true));
  const peekLayers = [...document.querySelectorAll(".peek-layer")]; let peekIdx = -1, peekFlip = 0;
  function setPeek(i) {
    if (i === peekIdx) return; peekIdx = i; peekFlip ^= 1;
    const a = peekLayers[peekFlip], b = peekLayers[peekFlip ^ 1];
    a.style.backgroundImage = `url(${BACKS[i]})`; a.classList.add("on"); b.classList.remove("on");
  }
  const floatEl = document.getElementById("float");
  function setHover(s) {
    if (s === hovered) return; hovered = s;
    canvas.classList.toggle("pointing", !!s); document.body.classList.toggle("hovering", !!s);
    if (s) {
      const p = PROJECTS[s.index];
      floatEl.querySelector(".thumb").style.backgroundImage = `url(${IMGS[s.index]})`;
      floatEl.querySelector("b").textContent = `${String(s.index + 1).padStart(2, "0")} · ${p.title}`;
      floatEl.querySelector("span").textContent = p.kind;
      floatEl.classList.add("show"); setPeek(s.index);
    } else { floatEl.classList.remove("show"); if (!openSeg) setPeek(current); }
  }
  const story = document.getElementById("story"), stageTitle = document.querySelector("#stage-title h2");
  // the title behind the fruit spans most of the screen, so its letters show on both sides of the mandarin
  function fitTitle() {
    if (!stageTitle.textContent) return;
    stageTitle.style.fontSize = "100px";
    const w = stageTitle.getBoundingClientRect().width || 1, W = window.innerWidth, H = window.innerHeight;
    stageTitle.style.fontSize = Math.min(100 * (W * (portrait ? 0.92 : 0.86)) / w, H * (portrait ? 0.3 : 0.62)) + "px";
  }
  document.fonts?.ready.then(() => !disposed && fitTitle()); window.addEventListener("resize", fitTitle, { signal });
  function fillPanel(p) {
    const i = PROJECTS.indexOf(p);
    stageTitle.textContent = p.title; fitTitle();
    story.querySelector(".meta").textContent = `${String(i + 1).padStart(2, "0")} · ${p.kind} · ${p.year}`;
    story.querySelector("p").textContent = p.copy;
    const a = story.querySelector(".cta"); a.href = p.url || `/projects/${slug(p)}`; a.setAttribute("aria-label", `View project: ${p.title}`);
  }
  document.getElementById("close").addEventListener("click", closeProject);

  /* ---------- project pages: zoom into the segment, keep it blurred behind the page; back zooms out ---------- */
  // The page itself is a Next route (/projects/<slug>) drawn over the canvas by <Detail>; this layout stays mounted, so
  // the router only changes the address and route() plays the zoom: in for a project, out again for home.
  const Z = { z: 0, zt: 0, seg: null, P: new THREE.Vector3(), box: new THREE.Box3(), still: 0 };   // 0 home .. 1 project page
  let want = null;                                 // the segment whose page should open once it is out and settled
  const ZOOM_IN = 1.3, ZOOM_OUT = 1.0;
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const inDetail = () => !!(Z.seg || want);
  const segBySlug = (p) => segs.find((q) => slug(PROJECTS[q.index]) === p) || null;

  /** Open the page of segment s (turning to it and sliding it out first if needed); nav = also change the address. */
  function goDetail(s, nav = true) {
    if (!s) return;
    if (nav) push(slug(PROJECTS[s.index]));
    setHover(null); want = s;
    if (Z.seg && Z.seg !== s) { Z.zt = 0; document.body.classList.remove("detail"); }   // another project: out first
  }
  function exitDetail() {
    want = null; Z.zt = 0; document.body.classList.remove("detail");
  }
  /** The address changed (or the model just loaded with one): zoom to match it. */
  function route(p, initial = false) {
    if (!loaded) { pending = p; return; }
    const s = p ? segBySlug(p) : null;
    if (!s) { if (!initial && inDetail()) exitDetail(); return; }
    if (!initial) return goDetail(s, false);
    openProject(s); for (let i = 0; i < 160; i++) update(0.03);                 // a deep link: straight to the page
    goDetail(s, false); for (let i = 0; i < 200 && Z.z < 1; i++) update(0.03);
  }
  story.querySelector(".cta").addEventListener("click", (e) => {
    const a = e.currentTarget;
    if (!openSeg || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || new URL(a.href, location.href).origin !== location.origin) return;
    e.preventDefault(); goDetail(openSeg);
  });

  function updateZoom(dt) {
    if (want) {
      if (Z.seg && Z.seg !== want) Z.zt = 0;                                    // zooming out of the previous one
      else if (openSeg !== want) { if (!Z.seg) openProject(want); }             // turn to it and slide it out
      else if (want.o > 0.97 && Math.abs(rotTarget - rot) < 0.01) {             // out and still: zoom in
        Z.seg = want; Z.zt = 1; want = null;
        const detailEl = document.getElementById("detail"); if (detailEl) detailEl.scrollTop = 0;
        document.body.classList.add("detail");
      }
    }
    if (!Z.seg) return;
    const k = reduced() ? 1 : dt / (Z.zt > Z.z ? ZOOM_IN : ZOOM_OUT);
    Z.z = Z.zt > Z.z ? Math.min(Z.zt, Z.z + k) : Math.max(Z.zt, Z.z - k);
    tmp.copy(AIM).addScaledVector(CDIR, camDist);                               // the home camera
    if (Z.z === 0 && Z.zt === 0) {                                              // all the way out: hand the camera back
      camera.position.copy(tmp); camera.lookAt(AIM); camera.updateMatrixWorld();
      canvas.style.filter = canvas.style.transform = "";
      postMat.uniforms.uAper.value = postMat.userData.aper ?? 45; postMat.uniforms.uMax.value = postMat.userData.max ?? 9;
      Z.seg = null; return;
    }
    Z.seg.mesh.updateWorldMatrix(true, false); Z.box.setFromObject(Z.seg.mesh).getCenter(Z.P);   // it may still be sliding
    const e = ease(Z.z);
    const wide = THREE.MathUtils.clamp((camera.aspect - 1.78) / 0.6, 0, 1);      // wider screens go closer so the flesh still fills them
    camera.position.copy(tmp).lerp(Z.P, (0.93 + 0.035 * wide) * e);             // right up to the flesh
    tmp.copy(AIM).lerp(Z.P, THREE.MathUtils.smoothstep(Z.z, 0, 0.7)); camera.lookAt(tmp); camera.updateMatrixWorld();
    postMat.uniforms.uAper.value = (postMat.userData.aper ?? 45) * (1 + 2 * e);   // the segment in focus, the fruit goes soft
    const b = THREE.MathUtils.smoothstep(Z.z, 0.6, 1);                          // the texture shows, then softens into a background
    postMat.uniforms.uMax.value = (postMat.userData.max ?? 9) * (1 + e) * (1 - 0.92 * b);   // up close the flesh stays crisp
    canvas.style.filter = b > 0 ? `blur(${(b * 4).toFixed(2)}px) brightness(${(1 - 0.22 * b).toFixed(3)}) saturate(${(1 + 0.08 * b).toFixed(3)})` : "";
    canvas.style.transform = b > 0 ? `scale(${(1 + 0.03 * b).toFixed(4)})` : "";   // keeps the blurred edges off the screen
  }
  const cn = document.getElementById("cn"), ct = document.getElementById("ct");

  /* ---------- loop ---------- */
  const clock = new THREE.Clock(), tmp = new THREE.Vector3(), shift = new THREE.Vector3(), shiftTarget = new THREE.Vector3();
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const focusP = new THREE.Vector3();
  // review hook #match=F: lock the camera + segments to the projection camera of video frame F (pixel-for-pixel comparison)
  const MSEGS = {"65":{"GEO-segment_01":[0.1552646,0.0,0.9878729,0.0142254,0.9878729,-0.0,-0.1552646,-0.0022358,0.0,1.0,-0.0,0.0,0.0,0.0,0.0,1.0],"GEO-segment_02":[-0.4410759,0.0,0.8974698,0.0380866,0.8974698,0.0,0.4410759,0.0187043,0.0,1.0,-0.0,0.0,0.0,0.0,0.0,1.0],"GEO-segment_03":[-0.9007215,-1e-07,0.4343971,0.0062553,0.4343971,-1e-07,0.9007215,0.0129704,-0.0,1.0,1e-07,0.0,0.0,0.0,0.0,1.0],"GEO-segment_04":[-0.969393,-0.0,-0.2455145,-0.0035354,-0.2455145,0.0,0.969393,0.0139593,0.0,1.0,-0.0,0.0,0.0,0.0,0.0,1.0],"GEO-segment_05":[-0.6348596,-2e-07,-0.7726275,-0.0111258,-0.7726275,1e-07,0.6348596,0.009142,-0.0,1.0,-2e-07,0.0,0.0,0.0,0.0,1.0],"GEO-segment_06":[-0.1097974,1e-07,-0.993954,-0.0143129,-0.993954,0.0,0.1097974,0.0015811,0.0,1.0,1e-07,0.0,0.0,0.0,0.0,1.0],"GEO-segment_07":[0.4505534,-0.0,-0.8927494,-0.0128556,-0.8927494,-0.0,-0.4505534,-0.006488,0.0,1.0,-0.0,0.0,0.0,0.0,0.0,1.0],"GEO-segment_08":[0.8929453,-0.0,-0.4501652,-0.0064824,-0.4501652,-0.0,-0.8929453,-0.0128584,0.0,1.0,-0.0,0.0,0.0,0.0,0.0,1.0],"GEO-segment_09":[0.971379,0.0,0.2375346,0.0034205,0.2375346,2e-07,-0.971379,-0.0139879,-1e-07,1.0,2e-07,0.0,0.0,0.0,0.0,1.0],"GEO-segment_10":[0.6546777,0.0,0.7559081,0.0108851,0.7559081,-0.0,-0.6546777,-0.0094274,0.0,1.0,-0.0,0.0,0.0,0.0,0.0,1.0]},"81":{"GEO-segment_01":[0.1552646,0.0,0.9878729,0.0142254,0.9878729,-0.0,-0.1552646,-0.0022358,0.0,1.0,-0.0,0.0,0.0,0.0,0.0,1.0],"GEO-segment_02":[-0.4410759,0.0,0.8974698,0.0398536,0.8974698,0.0,0.4410759,0.0195717,0.0,1.0,-0.0,0.0,0.0,0.0,0.0,1.0],"GEO-segment_03":[-0.9007215,-1e-07,0.4343971,0.0062553,0.4343971,-1e-07,0.9007215,0.0129704,-0.0,1.0,1e-07,0.0,0.0,0.0,0.0,1.0],"GEO-segment_04":[-0.969393,-0.0,-0.2455145,-0.0035354,-0.2455145,0.0,0.969393,0.0139593,0.0,1.0,-0.0,0.0,0.0,0.0,0.0,1.0],"GEO-segment_05":[-0.6348596,-2e-07,-0.7726275,-0.0111258,-0.7726275,1e-07,0.6348596,0.009142,-0.0,1.0,-2e-07,0.0,0.0,0.0,0.0,1.0],"GEO-segment_06":[-0.1097974,1e-07,-0.993954,-0.0143129,-0.993954,0.0,0.1097974,0.0015811,0.0,1.0,1e-07,0.0,0.0,0.0,0.0,1.0],"GEO-segment_07":[0.4505534,-0.0,-0.8927494,-0.0128556,-0.8927494,-0.0,-0.4505534,-0.006488,0.0,1.0,-0.0,0.0,0.0,0.0,0.0,1.0],"GEO-segment_08":[0.8929453,-0.0,-0.4501652,-0.0064824,-0.4501652,-0.0,-0.8929453,-0.0128584,0.0,1.0,-0.0,0.0,0.0,0.0,0.0,1.0],"GEO-segment_09":[0.971379,0.0,0.2375346,0.0034205,0.2375346,2e-07,-0.971379,-0.0139879,-1e-07,1.0,2e-07,0.0,0.0,0.0,0.0,1.0],"GEO-segment_10":[0.6546777,0.0,0.7559081,0.0108851,0.7559081,-0.0,-0.6546777,-0.0094274,0.0,1.0,-0.0,0.0,0.0,0.0,0.0,1.0]}};
  const MATCH = location.hash.match(/match=(\d+)/)?.[1], MCAMS = {"1":{"w":[[0.8976677060127258,-0.22507672011852264,0.37885788083076477,0.16669748723506927],[0.44067323207855225,0.45848962664604187,-0.7717475891113281,-0.33956897258758545],[1.4901162970204496e-08,0.8597254157066345,0.5107565522193909,0.2207329124212265],[0.0,0.0,0.0,1.0]],"p":[[5.55555534362793,0.0,0.0,0.0],[0.0,7.407406806945801,0.0,0.0],[0.0,0.0,-1.0001999139785767,-0.20002000033855438],[0.0,0.0,-1.0,0.0]]},"9":{"w":[[0.8976677060127258,-0.22507672011852264,0.37885788083076477,0.16669748723506927],[0.44067323207855225,0.45848962664604187,-0.7717475891113281,-0.33956897258758545],[1.4901162970204496e-08,0.8597254157066345,0.5107565522193909,0.2207329124212265],[0.0,0.0,0.0,1.0]],"p":[[5.55555534362793,0.0,0.0,0.0],[0.0,7.407406806945801,0.0,0.0],[0.0,0.0,-1.0001999139785767,-0.20002000033855438],[0.0,0.0,-1.0,0.0]]},"17":{"w":[[0.8976677060127258,-0.22507672011852264,0.37885788083076477,0.16669748723506927],[0.44067323207855225,0.45848962664604187,-0.7717475891113281,-0.33956897258758545],[1.4901162970204496e-08,0.8597254157066345,0.5107565522193909,0.2207329124212265],[0.0,0.0,0.0,1.0]],"p":[[5.55555534362793,0.0,0.0,0.0],[0.0,7.407406806945801,0.0,0.0],[0.0,0.0,-1.0001999139785767,-0.20002000033855438],[0.0,0.0,-1.0,0.0]]},"25":{"w":[[0.8976677060127258,-0.22507672011852264,0.37885788083076477,0.16669748723506927],[0.44067323207855225,0.45848962664604187,-0.7717475891113281,-0.33956897258758545],[1.4901162970204496e-08,0.8597254157066345,0.5107565522193909,0.2207329124212265],[0.0,0.0,0.0,1.0]],"p":[[5.55555534362793,0.0,0.0,0.0],[0.0,7.407406806945801,0.0,0.0],[0.0,0.0,-1.0001999139785767,-0.20002000033855438],[0.0,0.0,-1.0,0.0]]},"33":{"w":[[0.8976677060127258,-0.22507672011852264,0.37885788083076477,0.16669748723506927],[0.44067323207855225,0.45848962664604187,-0.7717475891113281,-0.33956897258758545],[1.4901162970204496e-08,0.8597254157066345,0.5107565522193909,0.2207329124212265],[0.0,0.0,0.0,1.0]],"p":[[5.55555534362793,0.0,0.0,0.0],[0.0,7.407406806945801,0.0,0.0],[0.0,0.0,-1.0001999139785767,-0.20002000033855438],[0.0,0.0,-1.0,0.0]]},"41":{"w":[[0.8976677060127258,-0.22507672011852264,0.37885788083076477,0.16669748723506927],[0.44067323207855225,0.45848962664604187,-0.7717475891113281,-0.33956897258758545],[1.4901162970204496e-08,0.8597254157066345,0.5107565522193909,0.2207329124212265],[0.0,0.0,0.0,1.0]],"p":[[5.55555534362793,0.0,0.0,0.0],[0.0,7.407406806945801,0.0,0.0],[0.0,0.0,-1.0001999139785767,-0.20002000033855438],[0.0,0.0,-1.0,0.0]]},"49":{"w":[[0.8976677060127258,-0.22507672011852264,0.37885788083076477,0.16669748723506927],[0.44067323207855225,0.45848962664604187,-0.7717475891113281,-0.33956897258758545],[1.4901162970204496e-08,0.8597254157066345,0.5107565522193909,0.2207329124212265],[0.0,0.0,0.0,1.0]],"p":[[5.55555534362793,0.0,0.0,0.0],[0.0,7.407406806945801,0.0,0.0],[0.0,0.0,-1.0001999139785767,-0.20002000033855438],[0.0,0.0,-1.0,0.0]]},"57":{"w":[[0.8976677060127258,-0.22507672011852264,0.37885788083076477,0.16669748723506927],[0.44067323207855225,0.45848962664604187,-0.7717475891113281,-0.33956897258758545],[1.4901162970204496e-08,0.8597254157066345,0.5107565522193909,0.2207329124212265],[0.0,0.0,0.0,1.0]],"p":[[5.55555534362793,0.0,0.0,0.0],[0.0,7.407406806945801,0.0,0.0],[0.0,0.0,-1.0001999139785767,-0.20002000033855438],[0.0,0.0,-1.0,0.0]]},"65":{"w":[[0.8976677060127258,-0.22507672011852264,0.37885788083076477,0.16669748723506927],[0.44067323207855225,0.45848962664604187,-0.7717475891113281,-0.33956897258758545],[1.4901162970204496e-08,0.8597254157066345,0.5107565522193909,0.2207329124212265],[0.0,0.0,0.0,1.0]],"p":[[5.55555534362793,0.0,0.0,0.0],[0.0,7.407406806945801,0.0,0.0],[0.0,0.0,-1.0001999139785767,-0.20002000033855438],[0.0,0.0,-1.0,0.0]]},"73":{"w":[[0.8976677060127258,-0.22507672011852264,0.37885788083076477,0.16669748723506927],[0.44067323207855225,0.45848962664604187,-0.7717475891113281,-0.33956897258758545],[1.4901162970204496e-08,0.8597254157066345,0.5107565522193909,0.2207329124212265],[0.0,0.0,0.0,1.0]],"p":[[5.55555534362793,0.0,0.0,0.0],[0.0,7.407406806945801,0.0,0.0],[0.0,0.0,-1.0001999139785767,-0.20002000033855438],[0.0,0.0,-1.0,0.0]]},"81":{"w":[[0.8976677060127258,-0.22507672011852264,0.37885788083076477,0.16669748723506927],[0.44067323207855225,0.45848962664604187,-0.7717475891113281,-0.33956897258758545],[1.4901162970204496e-08,0.8597254157066345,0.5107565522193909,0.2207329124212265],[0.0,0.0,0.0,1.0]],"p":[[5.55555534362793,0.0,0.0,0.0],[0.0,7.407406806945801,0.0,0.0],[0.0,0.0,-1.0001999139785767,-0.20002000033855438],[0.0,0.0,-1.0,0.0]]}};
  // Camera + light are fixed and the 10 segments are alike, so whatever sits at a position should wear the photo of the
  // segment that sat there in the video. Each segment shows the tile of the rest position nearest to where it is now,
  // crossfading to the next one only around the midpoint between two positions.
  const TAU_ = Math.PI * 2, wrapA = (a) => a - Math.round(a / TAU_) * TAU_;
  const tileOff = (t, v) => v.set((t % 4) / 4, Math.floor(t / 4) / 3);
  function lockTiles(r) {
    if (!TEX || !TEX.matcap || !/(^#|&)lock(&|$)/.test(location.hash) || segs.length !== 10) return;
    const own = new THREE.Vector2(), off = new THREE.Vector2();
    for (const s of segs) {
      const u = s.mesh.material.userData.u; if (!u || !u.uDA) continue;
      const phi = s.angle - r;                                    // where this segment is now (rest-angle space)
      let A = segs[0], dA = 9;
      for (const q of segs) { const d = wrapA(phi - q.angle); if (d >= 0 && d < dA) { dA = d; A = q; } }   // rest position just below
      const B = segs[(A.index + 1) % 10], span = wrapA(B.angle - A.angle) || TAU_ / 10;
      const t = THREE.MathUtils.clamp(dA / span, 0, 1);
      tileOff(s.tile, own);
      u.uDA.value.copy(tileOff(A.tile, off)).sub(own); u.uDB.value.copy(tileOff(B.tile, off)).sub(own);
      u.uTM.value = THREE.MathUtils.smoothstep(t, 0.3, 0.7);
    }
  }
  function applyMatch() {
    const c = MCAMS[MATCH]; if (!c) return;
    const C = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);      // Blender Z-up -> glTF Y-up
    const R = new THREE.Matrix4().set(...c.w.flat()).setPosition(0, 0, 0);
    const t = new THREE.Vector3(c.w[0][3], c.w[1][3], c.w[2][3]).multiplyScalar(S).applyMatrix4(C);
    const M = C.clone().multiply(R).setPosition(t);
    camera.matrixAutoUpdate = false; camera.matrix.copy(M); camera.matrixWorld.copy(M); camera.matrixWorldInverse.copy(M).invert();
    M.decompose(camera.position, camera.quaternion, camera.scale);
    camera.projectionMatrix.set(...c.p.flat()); camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    const mr = THREE.MathUtils.degToRad(hp("mrot", 0)); turn.rotation.set(0, mr, 0); lockTiles(mr);
    stage.position.set(0, 0, 0); segs.forEach((s) => s.mesh.position.copy(s.rest));
    const ms = MSEGS[MATCH];
    if (ms) for (const s of segs) {                            // segment poses of that video frame (Blender world -> glTF node)
      const Mb = new THREE.Matrix4().fromArray(ms[s.mesh.name]).transpose();
      const Mg = C.clone().multiply(Mb).multiply(C.clone().invert());
      if (!s.restScale) s.restScale = s.mesh.scale.clone();
      Mg.decompose(s.mesh.position, s.mesh.quaternion, s.mesh.scale);
    }
  }
  if (MATCH) document.body.classList.add("match");
  const SOLO = location.hash.match(/solo=(\d+)/)?.[1];
  function drawMask() {
    const out = segs.filter((s) => s.o > 0);
    postMat.uniforms.uMaskOn.value = out.length ? 1 : 0;
    if (!out.length) return;
    renderer.getClearColor(clearC); const ca = renderer.getClearAlpha(), ac = renderer.autoClear;
    renderer.setRenderTarget(maskRt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.autoClear = false;
    for (const s of out) {
      const m = s.mesh.material; maskMat.color.setScalar(ease(s.o)); maskMat.side = m.side;
      s.mesh.material = maskMat; renderer.render(s.mesh, camera); s.mesh.material = m;
    }
    renderer.autoClear = ac; renderer.setClearColor(clearC, ca);
  }
  function loop() {
    if (disposed) return;
    if (!SOLO) update(Math.min(clock.getDelta(), 0.05));
    if (MATCH) applyMatch();
    Z.still = Z.seg && Z.z === 1 && Z.zt === 1 && !want ? Z.still + 1 : 0;
    if (Z.still > 20) { raf = requestAnimationFrame(loop); return; }
    SHARED.uGround.value = groundY + stage.position.y;
    if (rt) {                                                   // focus on the front of the fruit, like the video
      focusP.set(0, groundY + fruitH * 0.5, 0).add(stage.position);
      const home = camera.position.distanceTo(focusP) - fruitR * hp("ff", 0.55);
      postMat.uniforms.uFocus.value = Z.seg ? THREE.MathUtils.lerp(home, Math.max(0.05, Z.box.distanceToPoint(camera.position)), ease(Z.z)) : home;
      renderer.setRenderTarget(rt); renderer.render(scene, camera);
      drawMask();
      renderer.setRenderTarget(null); renderer.render(postScene, postCam);
    } else renderer.render(scene, camera);
    raf = requestAnimationFrame(loop);
  }
  function update(dt) {
    if (!down) rot += (rotTarget - rot) * (1 - Math.exp(-dt * 7)); else rot += (rotTarget - rot) * (1 - Math.exp(-dt * 18));
    turn.rotation.y = rot; lockTiles(rot);
    updateZoom(dt);

    // open: once the turn has settled, the segment slides out of its slot to the right, like a page
    if (pendingOpen && Math.abs(rotTarget - rot) < 0.035) { pendingOpen.target = 1; pendingOpen = null; document.body.classList.add("open"); }
    // only for a mouse, and not while dragging or on the way into its page
    tiltAmt += ((openSeg && mouse.seen && !down && !inDetail() ? 1 : 0) - tiltAmt) * (1 - Math.exp(-dt * 4));
    if (openSeg && mouse.seen && !Number.isNaN(mouse.px) && tiltAmt > 0.01) {
      const W = window.innerWidth, H = window.innerHeight;
      tiltV.x += THREE.MathUtils.clamp((mouse.x - mouse.px) / (W * 0.3), -0.5, 0.5) * TILT_PUSH;
      tiltV.y += THREE.MathUtils.clamp((mouse.y - mouse.py) / (H * 0.3), -0.5, 0.5) * TILT_PUSH;
      tiltV.clampScalar(-4, 4);
    }
    if (openSeg && mouse.seen) { mouse.px = mouse.x; mouse.py = mouse.y; } else mouse.px = NaN;
    // pull back + drag, in substeps so a slow frame can't blow it up
    for (let left = Math.min(dt, 0.1); left > 1e-5; left -= 1 / 120) {
      const h = Math.min(left, 1 / 120);
      tiltV.x -= (TILT_K * tilt.x + TILT_C * tiltV.x) * h;
      tiltV.y -= (TILT_K * tilt.y + TILT_C * tiltV.y) * h;
      tilt.addScaledVector(tiltV, h);
    }
    for (const s of segs) {
      s.hi += ((s === hovered ? 1 : 0) - s.hi) * (1 - Math.exp(-dt * 10));
      s.o = THREE.MathUtils.clamp(s.o + (s.target ? dt / 1.1 : -dt / 0.8), 0, 1);
      const e = ease(s.o);
      s.mesh.position.copy(s.rest).addScaledVector(s.dir, 0.003 * s.hi * (1 - e) + 0.031 * e);
      const tk = e * tiltAmt;
      if (tk > 1e-4 && !MATCH) {
        // turn about camera up (mouse left/right) and camera right (up/down), around the segment's centre: the turn
        // moves the centre, so move the segment back by as much
        s.mesh.parent.getWorldQuaternion(qP).invert();
        // (tanh: a soft cap, so circling the mouse can't wind it right round)
        qT.setFromAxisAngle(tAx.copy(UPV).applyQuaternion(qP), Math.tanh(tilt.x * 0.6) * 1.1 * tk)
          .multiply(qT2.setFromAxisAngle(tAx.copy(RIGHT).applyQuaternion(qP), Math.tanh(tilt.y * 0.45) * 0.8 * tk))
          .multiply(qT3.setFromAxisAngle(tAx.crossVectors(RIGHT, UPV).applyQuaternion(qP),
            THREE.MathUtils.clamp(-tiltV.x * 0.08, -0.2, 0.2) * tk));
        tV.copy(s.centre).multiply(s.mesh.scale).applyQuaternion(s.restQ);
        s.mesh.quaternion.copy(qT).multiply(s.restQ);
        s.mesh.position.add(tV).sub(tV2.copy(tV).applyQuaternion(qT));
      } else if (!MATCH) s.mesh.quaternion.copy(s.restQ);
      s.mesh.material.userData.u.uHi.value = Math.max(s.hi, e * 0.35);
    }
    // open project: the fruit stays centre stage (desktop); on a phone it lifts a little to clear the text below
    if (openSeg && portrait) shiftTarget.copy(UPV).multiplyScalar(viewH * 0.06);
    else shiftTarget.set(0, 0, 0);
    shift.lerp(shiftTarget, 1 - Math.exp(-dt * 4)); stage.position.copy(shift);

    // counter + idle background peek follow the segment in the side slot
    const c = nearestSeg(rot);
    if (c.index !== current || !ct.textContent) {
      current = c.index; cn.innerHTML = `${String(current + 1).padStart(2, "0")}<small> / ${segs.length}</small>`;
      ct.textContent = `${PROJECTS[current].title} · ${PROJECTS[current].kind}`;
      if (!hovered && !openSeg) setPeek(current);
    }
    // floating image tracks the hovered segment
    if (hovered) {
      const W = window.innerWidth, H = window.innerHeight;
      hovered.mesh.getWorldPosition(tmp); tmp.project(camera);
      const x = (tmp.x * 0.5 + 0.5) * W, y = (-tmp.y * 0.5 + 0.5) * H;
      turn.getWorldPosition(tmp); tmp.project(camera); const cx = (tmp.x * 0.5 + 0.5) * W;
      const side = x >= cx ? 1 : -1, gap = Math.max(190, W * 0.18);           // float beside the fruit, on the segment's side
      const fx = THREE.MathUtils.clamp(cx + side * gap + (x - cx) * 0.4, 130, W - 130), fy = THREE.MathUtils.clamp(y, 150, H - 120);
      floatEl.style.left = fx + "px"; floatEl.style.top = fy + "px";
    }
  }

  return {
    route: (p) => route(p),
    back,
    dispose() {
      disposed = true; cancelAnimationFrame(raf); clearTimeout(snapTimer); ac.abort();
      rt?.dispose(); maskRt?.dispose(); maskMat.dispose(); pmrem.dispose(); renderer.dispose();
      document.body.classList.remove("open", "detail", "hovering", "match");
    },
  };
}
