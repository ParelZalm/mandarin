import * as THREE from "three";

// Same lighting model as the portfolio: albedo x matcap(view normal) x gain. The matcap is the photo's own
// lighting, so the fruit (baked photo albedo) and the procedural rind sit in one consistent light.

const MATCAP_UV_THREE = /vec2 uv = vec2\( dot\( x, normal \), dot\( y, normal \) \) \* 0\.495 \+ 0\.5;/;
const MATCAP_UV_PHOTO = "vec2 uv = normal.xy * 0.495 + 0.5;"; // view-space normal, exactly as the bake was made

const GLSL_NOISE = /* glsl */ `
  // sin-free hashes (Dave Hoskins): fract(sin(big)) loses precision on many GPUs and turns into a visible pattern
  vec3 h33(vec3 p){ p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33);
    return fract((p.xxy + p.yxx) * p.zyx); }
  float h13(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
  float noise3(vec3 x){ vec3 i=floor(x); vec3 f=fract(x); f=f*f*(3.0-2.0*f);
    return mix(mix(mix(h13(i),h13(i+vec3(1,0,0)),f.x), mix(h13(i+vec3(0,1,0)),h13(i+vec3(1,1,0)),f.x),f.y),
               mix(mix(h13(i+vec3(0,0,1)),h13(i+vec3(1,0,1)),f.x), mix(h13(i+vec3(0,1,1)),h13(i+vec3(1,1,1)),f.x),f.y), f.z); }
  vec2 voronoi3(vec3 x){ vec3 i=floor(x), f=fract(x); float d1=8.0, d2=8.0;
    for(int k=-1;k<=1;k++) for(int j=-1;j<=1;j++) for(int n=-1;n<=1;n++){
      vec3 g=vec3(float(n),float(j),float(k)); vec3 r=g+h33(i+g)-f; float d=dot(r,r);
      if(d<d1){ d2=d1; d1=d; } else if(d<d2){ d2=d; } }
    return vec2(sqrt(d1), sqrt(d2)); }`;

// Photo layers: the swatches of the realism benchmark (Qwen-Image-Edit macro shots of mandarin peel and pith, made
// tileable; see the mandarin_proof pipeline, tools/retexture.py), box-projected onto the fruit like the Blender
// material: on the rest position, so they stay glued to the strip. Each projection is hex-tiled (Mikkelsen 2022):
// small hexagons each show the photo at their own random offset and rotation, blended across their borders, so the
// photo never repeats visibly however often it wraps. Explicit gradients (textureGrad) keep the mip level right
// under the random rotation, and let these be sampled inside branches. Blends are variance-preserving
// (mean + weighted deviations / sqrt(sum w^2)), so overlaps keep the photo's contrast instead of washing it out.
const GLSL_PHOTO = /* glsl */ `
  // gradient noise (smoother and less grid-bound than value noise)
  vec3 gh33(vec3 p){ return h33(p) * 2.0 - 1.0; }
  float gnoise(vec3 p){ vec3 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    float n000 = dot(gh33(i), f), n100 = dot(gh33(i + vec3(1,0,0)), f - vec3(1,0,0));
    float n010 = dot(gh33(i + vec3(0,1,0)), f - vec3(0,1,0)), n110 = dot(gh33(i + vec3(1,1,0)), f - vec3(1,1,0));
    float n001 = dot(gh33(i + vec3(0,0,1)), f - vec3(0,0,1)), n101 = dot(gh33(i + vec3(1,0,1)), f - vec3(1,0,1));
    float n011 = dot(gh33(i + vec3(0,1,1)), f - vec3(0,1,1)), n111 = dot(gh33(i + vec3(1,1,1)), f - vec3(1,1,1));
    return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y), mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z); }
  // 1 while a unit of c spans several pixels, 0 once it nears one
  float band(vec3 c){ return 1.0 - smoothstep(0.1, 0.25, length(fwidth(c))); }

  vec3 hexSample(sampler2D t, vec2 uv, vec2 dx, vec2 dy, vec2 v){
    vec2 r = h33(vec3(v, 7.31)).xy;
    float a = r.x * 6.2831853, ca = cos(a), sa = sin(a);
    mat2 R = mat2(ca, sa, -sa, ca);
    return textureGrad(t, R * uv + r * 23.0, R * dx, R * dy).rgb;
  }
  vec3 hexTex(sampler2D t, vec2 uv, vec2 dx, vec2 dy, vec3 mean){
    vec2 st = uv * 3.4641016;                                        // hexagons about a third of the photo across
    vec2 sk = vec2(st.x - 0.57735027 * st.y, 1.15470054 * st.y);    // onto the skewed triangle grid
    vec2 b = floor(sk); vec3 f = vec3(fract(sk), 0.0); f.z = 1.0 - f.x - f.y;
    float s = step(0.0, -f.z), s2 = 2.0 * s - 1.0;
    vec3 w = vec3(-f.z * s2, s - f.y * s2, s - f.x * s2);
    w = pow(max(w, 0.0), vec3(5.0)); w /= dot(w, vec3(1.0));         // sharpen: mostly one hexagon, soft borders
    vec3 c1 = hexSample(t, uv, dx, dy, b + vec2(s, s));
    vec3 c2 = hexSample(t, uv, dx, dy, b + vec2(s, 1.0 - s));
    vec3 c3 = hexSample(t, uv, dx, dy, b + vec2(1.0 - s, s));
    return mean + (w.x * (c1 - mean) + w.y * (c2 - mean) + w.z * (c3 - mean)) / sqrt(dot(w, w));
  }
  // box projection on p (fruit radii) with normal n; scale: photo tiles per fruit radius; dpx/dpy: screen derivatives
  // of p; blur: footprint multiplier (2 = one mip level softer), so detail near pixel size goes soft like an optical
  // photo instead of turning into sand-like specks
  vec3 boxTex(sampler2D t, vec3 p, vec3 n, float scale, vec3 mean, vec3 dpx, vec3 dpy, float blur){
    vec3 w = pow(abs(n), vec3(6.0)); w /= dot(w, vec3(1.0));
    vec3 P = p * scale, X = dpx * scale * blur, Y = dpy * scale * blur;
    vec3 dev = vec3(0.0);
    if (w.x > 0.01) dev += w.x * (hexTex(t, P.zy, X.zy, Y.zy, mean) - mean);
    if (w.y > 0.01) dev += w.y * (hexTex(t, P.xz, X.xz, Y.xz, mean) - mean);
    if (w.z > 0.01) dev += w.z * (hexTex(t, P.xy, X.xy, Y.xy, mean) - mean);
    return max(mean + dev / sqrt(dot(w, w)), 0.0);
  }`;

export interface FruitTextures {
  map: THREE.Texture;
  matcap: THREE.Texture;
  spec: THREE.Texture;
  gain: number;
  pith: THREE.Texture; // realism-benchmark photo swatch of the pith (tileable, sRGB)
  skin: THREE.CubeTexture; // the outer skin, baked from Qwen-realism views of Play's rind (by direction from the centre)
  pithBake: THREE.CubeTexture; // the inner face, baked the same way from views into half shells
}

export async function loadFruitTextures(base: string, renderer: THREE.WebGLRenderer, small = false): Promise<FruitTextures> {
  const loader = new THREE.TextureLoader();
  const load = async (url: string, srgb: boolean) => {
    const t = await loader.loadAsync(base + url);
    t.flipY = false;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return t;
  };
  const tile = async (url: string) => {
    const t = await load(url, true);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  };
  const cube = async (part: string) => {
    const t = await new THREE.CubeTextureLoader().loadAsync(
      ["px", "nx", "py", "ny", "pz", "nz"].map((k) => `${base}rind_${part}_${k}${small ? "_256" : ""}.jpg`),
    );
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return t;
  };
  const [map, matcap, meta, pith, skin, pithBake] = await Promise.all([
    load(small ? "seg_color_1k.jpg" : "seg_color.jpg", true),
    load("matcap.png", true),
    fetch(base + "matcap.json").then((r) => r.json() as Promise<{ gain: number }>),
    tile(small ? "rind_pith_512.jpg" : "rind_pith.jpg"),
    cube("outer"),
    cube("inner"),
  ]);
  return { map, matcap, spec: specMatcap(), gain: meta.gain, pith, skin, pithBake };
}

/** Reflection of a soft studio softbox (upper left, like the glints in the photo) plus a small kicker. */
function specMatcap(): THREE.Texture {
  const S = 256, c = document.createElement("canvas");
  c.width = c.height = S;
  const x = c.getContext("2d")!;
  x.fillStyle = "#000";
  x.fillRect(0, 0, S, S);
  const blob = (nx: number, ny: number, r: number, a: number) => {
    const px = (nx * 0.495 + 0.5) * S, py = (0.5 - ny * 0.495) * S;
    const gr = x.createRadialGradient(px, py, 0, px, py, r * S);
    gr.addColorStop(0, `rgba(255,250,240,${a})`);
    gr.addColorStop(0.45, `rgba(255,246,232,${a * 0.55})`);
    gr.addColorStop(1, "rgba(255,240,220,0)");
    x.fillStyle = gr;
    x.fillRect(0, 0, S, S);
  };
  blob(-0.28, 0.42, 0.16, 1.0);
  blob(0.42, 0.3, 0.07, 0.45);
  blob(0.0, -0.55, 0.12, 0.12);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Peeled segment: the baked photo albedo (one atlas tile per segment) under the photo's matcap. */
export function segmentMaterial(tex: FruitTextures): THREE.MeshMatcapMaterial {
  const m = new THREE.MeshMatcapMaterial({ map: tex.map, matcap: tex.matcap, color: new THREE.Color(tex.gain, tex.gain, tex.gain) });
  m.toneMapped = false; // texture x matcap already is the photo's display colour
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace(MATCAP_UV_THREE, MATCAP_UV_PHOTO);
  };
  return m;
}

/** Core and membranes between the segments: cream pith under the same light. */
export function pithMaterial(tex: FruitTextures, translucent: boolean): THREE.MeshMatcapMaterial {
  const k = tex.gain * 0.42;
  const m = new THREE.MeshMatcapMaterial({
    matcap: tex.matcap,
    color: new THREE.Color(k, k * 0.93, k * 0.8),
    side: translucent ? THREE.DoubleSide : THREE.FrontSide,
    transparent: translucent,
    opacity: translucent ? 0.82 : 1,
  });
  m.toneMapped = false;
  return m;
}

/**
 * The peel. It needs no UVs: every vertex carries its rest position on the fruit (aRest, in fruit radii), and all
 * its textures are looked up there, so they stay glued to the strip however it bends. Skin = the baked cube map
 * (tex.skin, by direction from the centre) with procedural glands for the close-up relief; pith = the benchmark's
 * pith photo (GLSL_PHOTO), with its own relief, matte.
 * aInfo.x: 0 = outer skin, 1 = inner pith, 2 = cut edge; aInfo.y = depth through the rind on the edge (0 outer .. 1 inner).
 * aFade: 1 solid .. 0 gone (a cut-off piece fades out; the material is transparent for that, opaque everywhere else).
 */
export function rindMaterial(tex: FruitTextures): THREE.MeshMatcapMaterial {
  const m = new THREE.MeshMatcapMaterial({ matcap: tex.matcap, color: new THREE.Color(tex.gain, tex.gain, tex.gain), side: THREE.DoubleSide });
  m.toneMapped = false;
  m.transparent = true; // only a fading piece is see-through: everything else has alpha 1 and still writes depth
  const peel = { uFrontU: { value: 0 }, uStarted: { value: 0 } }; // set by PeelMesh: spiral position of the peel front
  m.userData.peel = peel;
  if (/[#&]dbg/.test(location.hash)) m.defines = { PEEL_DEBUG: 1 }; // review: outer red, inner green, edges blue
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uSpec = { value: tex.spec };
    sh.uniforms.uSkin = { value: tex.skin };
    sh.uniforms.uPithBake = { value: tex.pithBake };
    sh.uniforms.uPithTex = { value: tex.pith };
    Object.assign(sh.uniforms, peel);
    sh.vertexShader = sh.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute vec3 aRest;\nattribute vec2 aInfo;\nattribute vec3 aEdge;\nuniform float uFrontU;\nuniform float uStarted;\nvarying vec3 vRest;\nvarying vec2 vInfo;\nvarying vec4 vEdge;\nattribute float aFade;\nvarying float vFade;",
      )
      // vEdge: distance to the upper / lower edge, and whether that edge has been torn open (the strip above has
      // come off, or this part of the strip itself has)
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvRest = aRest;\nvInfo = aInfo;\nvFade = aFade;\nvEdge = vec4(aEdge.xy, uStarted * (1.0 - step(uFrontU + 1.0, aEdge.z)), 1.0 - step(uFrontU, aEdge.z));",
      );
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uSpec;\nuniform sampler2D uPithTex;\nuniform samplerCube uSkin;\nuniform samplerCube uPithBake;\nvarying vec3 vRest;\nvarying vec2 vInfo;\nvarying vec4 vEdge;\nvarying float vFade;\nfloat gH;\nfloat gGloss;\nfloat gFuzz;\n" + GLSL_NOISE + GLSL_PHOTO)
      .replace("#include <color_fragment>", /* glsl */ `#include <color_fragment>
        {
          vec3 p = vRest;
          if (vFade < 0.004) discard; // a cut-off piece fades out (alpha below)
          vec3 d = normalize(p);
          float side = vInfo.x;
          vec3 dpx = dFdx(p), dpy = dFdy(p);
          // the benchmark's pith swatch tiles every 10 mm (fruit radius 29.3 mm); its mean is the photo's linear average
          const vec3 PITH_MEAN = vec3(0.7993, 0.7027, 0.56);
          // flavedo: deep orange, slightly mottled, with a dense field of oil-gland pores
          vec3 q = p * 58.0;
          q += (vec3(noise3(q * 0.35), noise3(q * 0.35 + 4.1), noise3(q * 0.35 + 9.3)) - 0.5) * 1.2;
          vec2 F = voronoi3(q);
          // a pore is drawn only as large as the screen can show it: as a dent while a gland spans some 8 px (the bump
          // takes its slope per 2x2 pixels, so smaller dents turn into a grid of specks), as colour down to some 3 px,
          // and below that the pores average out into a slightly darker, duller skin
          float fq = length(fwidth(q));
          float poreC = 1.0 - smoothstep(0.15, 0.35, fq), poreH = 1.0 - smoothstep(0.07, 0.15, fq);
          float pr = 1.0 - smoothstep(0.0, 0.45, F.x);
          pr = pr * pr * (3.0 - 2.0 * pr);                                // rounded dent at each gland
          float pore = pr * poreC;
          float poreAvg = mix(0.13, pr, poreC);                           // 0.13: the pores' mean over the skin
          // soft pebbling around the gland clusters: the orange-peel relief that still shows from further away
          vec3 dq1 = p * 24.0, dq2 = p * 50.0;
          float dimple = gnoise(dq1) * band(dq1) * 0.65 + gnoise(dq2) * band(dq2) * 0.35;
          float mott = noise3(p * 9.0) * 0.6 + mix(0.5, noise3(p * 31.0), band(p * 31.0)) * 0.4;
          // the skin's colour is the bake (tools/rind_views.py + rind_combine.py in the benchmark pipeline): Qwen-realism
          // photos of this very rind, projected back by direction from the centre and de-lit, calyx included; graded so
          // its orange averages SKIN_MEAN. The procedural glands add what the bake is too coarse for up close.
          const vec3 SKIN_MEAN = vec3(0.64, 0.122, 0.008);
          vec3 skin = textureCube(uSkin, d).rgb;
          vec3 orange = skin * (1.0 - 0.12 * (poreAvg - 0.13));
          float peelLum = dot(skin - SKIN_MEAN, vec3(0.2126, 0.7152, 0.0722));
          float calyx = smoothstep(0.35, 0.6, skin.g / max(skin.r, 1e-3)); // green-brown, matte
          // albedo (the inside): the pith photo, matte, with its own relief (bright fibres stand up). Only sampled where
          // it can show: the inner face, the cut edge and the torn rim along the outer face's edges.
          // graded to the benchmark's warm cream (the swatch alone reads grey-white under this matcap)
          const vec3 PITH_GRADE = vec3(0.8, 0.73, 0.55);
          vec3 pith = PITH_MEAN * PITH_GRADE; float pH = 0.0;
          // the inner face is baked like the skin (Qwen-realism photos looking into half shells of this rind), graded
          // so it averages the same warm cream; its spongy cells (~6 texels) drive the relief while they span > 3 px
          const vec3 PITH_BAKE_MEAN = vec3(0.639, 0.513, 0.308);
          vec3 pithBake = textureCube(uPithBake, d).rgb;
          float pxPerCell = 0.0184 / max(length(dpx), length(dpy));
          if (side < 1.5 && (side > 0.5 || min(vEdge.x, vEdge.y) < 0.012)) {
            pith = pithBake;
            pH = dot(pithBake - PITH_BAKE_MEAN, vec3(0.2126, 0.7152, 0.0722)) * 0.82 * smoothstep(3.0, 6.0, pxPerCell);
          } else if (side > 1.5) {
            // the cut wall faces along the meridian (the strip's edges run around the fruit), not out along the
            // radius: the pith photo projected that way, since by direction it would smear through the rind's thickness
            vec3 eTh = normalize(vec3(d.x * d.y, -dot(d.xz, d.xz), d.z * d.y) + vec3(0.0, 1e-4, 0.0));
            vec3 ph = boxTex(uPithTex, p, eTh, 2.93, PITH_MEAN, dpx, dpy, 2.5);
            pith = ph * PITH_GRADE;
            // relief: Blender's strength 0.6 x 0.3 mm (h unit = 0.22 mm), faded out once the fibre net (~25 cells per
            // photo) gets under ~5 px on screen, where its slope per 2x2 pixels would only add specks
            float cellPx = 1.0 / (25.0 * 2.93 * max(length(dpx), length(dpy)));
            pH = dot(ph - PITH_MEAN, vec3(0.2126, 0.7152, 0.0722)) * 0.82 * smoothstep(3.0, 6.0, cellPx);
          }
          vec3 col; float h; float gl; gFuzz = 0.0;
          if (side < 0.5)      { col = orange; h = -pr * poreH * 0.85 + dimple * 0.5 + mott * 0.2 + peelLum * 0.18; gl = mix(0.36, 0.1, poreAvg) * (1.0 - calyx); }
          else if (side < 1.5) { col = pith; h = pH; gl = 0.01; gFuzz = 0.5; }
          else {
            // an edge that has not been torn yet is buried under the neighbouring strip: never let it show
            if ((vEdge.x < vEdge.y ? vEdge.z : vEdge.w) < 0.5) discard;
            // the cut through the rind: a thin orange skin dotted with glands, then the sponge, whitest at the middle
            float t = vInfo.y;
            float sk = smoothstep(0.1, 0.26, t);
            col = mix(orange * (1.05 - 0.2 * pore), mix(pith, pith * 1.08 + 0.02, smoothstep(0.3, 0.7, t)), sk);
            h = pH * 0.5 * sk; gl = mix(0.06, 0.01, sk); gFuzz = 0.4 * sk;
          }
          if (side < 0.5) {
            // torn edges: the orange skin breaks a little short of the white albedo, in a ragged, fibrous line
            float n1 = mix(0.5, noise3(p * 140.0), band(p * 140.0)), n2 = mix(0.5, noise3(p * 420.0), band(p * 420.0));
            float wr = 0.0016 + 0.0034 * n1 + 0.0012 * n2;                // rim width, world units
            vec2 fw = max(fwidth(vEdge.xy), vec2(1e-5));
            float rim = max(vEdge.z * (1.0 - smoothstep(wr - fw.x, wr + fw.x, vEdge.x)),
                            vEdge.w * (1.0 - smoothstep(wr - fw.y, wr + fw.y, vEdge.y)));
            rim = smoothstep(0.35, 0.65, rim);                              // torn flags switch on between columns
            col = mix(col, pith * 1.08 + vec3(0.04, 0.035, 0.02), rim);
            h = mix(h, pH * 0.6 - 0.4, rim); gl = mix(gl, 0.01, rim); gFuzz = rim * 0.4;
          }
          gH = h; gGloss = gl;
          #ifdef PEEL_DEBUG
          col = side < 0.5 ? vec3(0.6, 0.1, 0.05) : side < 1.5 ? vec3(0.05, 0.5, 0.1) : vec3(0.1, 0.2, 0.9);
          #endif
          diffuseColor.rgb *= col;                                        // diffuse = matcap gain
          diffuseColor.a *= vFade;
        }`)
      .replace("#include <normal_fragment_maps>", /* glsl */ `#include <normal_fragment_maps>
        {
          vec3 sp = -vViewPosition; vec3 sx = dFdx(sp), sy = dFdy(sp);
          vec2 dh = vec2(dFdx(gH), dFdy(gH)) * 0.0022;
          vec3 r1 = cross(sy, normal), r2 = cross(normal, sx); float det = dot(sx, r1) * faceDirection;
          normal = normalize(abs(det) * normal - sign(det) * (dh.x * r1 + dh.y * r2));
        }`)
      .replace(MATCAP_UV_THREE, MATCAP_UV_PHOTO)
      .replace(
        "vec3 outgoingLight = diffuseColor.rgb * matcapColor.rgb;",
        // + the albedo's cottony sheen: its fuzz catches the light where the surface turns away from the eye
        "vec3 outgoingLight = diffuseColor.rgb * matcapColor.rgb * (1.0 + gFuzz * 0.45 * pow(1.0 - clamp(abs(normal.z), 0.0, 1.0), 2.0))" +
          " + texture2D(uSpec, normal.xy * 0.495 + 0.5).rgb * gGloss;",
      );
  };
  return m;
}

/** Shadow pass for the peel: plain depth, except that a fading piece lets light through in a fine grain, which the
 *  soft shadow blurs into a shadow that fades with it. */
export function rindDepthMaterial(): THREE.MeshDepthMaterial {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aFade;\nvarying float vFade;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvFade = aFade;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vFade;")
      .replace(
        "void main() {",
        "void main() {\n  if (vFade < 0.999 && fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.9898, 78.233))) * 43758.5453) > vFade) discard;",
      );
  };
  return m;
}
