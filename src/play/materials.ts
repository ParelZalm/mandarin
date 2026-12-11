import * as THREE from "three";

// Same lighting model as the portfolio: albedo x matcap(view normal) x gain. The matcap is the photo's own
// lighting, so the fruit (baked photo albedo) and the procedural rind sit in one consistent light.

const MATCAP_UV_THREE = /vec2 uv = vec2\( dot\( x, normal \), dot\( y, normal \) \) \* 0\.495 \+ 0\.5;/;
const MATCAP_UV_PHOTO = "vec2 uv = normal.xy * 0.495 + 0.5;"; // view-space normal, exactly as the bake was made

const GLSL_NOISE = /* glsl */ `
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

export interface FruitTextures {
  map: THREE.Texture;
  matcap: THREE.Texture;
  spec: THREE.Texture;
  gain: number;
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
  const [map, matcap, meta] = await Promise.all([
    load(small ? "seg_color_1k.jpg" : "seg_color.jpg", true),
    load("matcap.png", true),
    fetch(base + "matcap.json").then((r) => r.json() as Promise<{ gain: number }>),
  ]);
  return { map, matcap, spec: specMatcap(), gain: meta.gain };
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
 * The peel. Procedural, so it needs no UVs: every vertex carries its rest position on the fruit (aRest, in
 * fruit radii), and the pattern is evaluated there, so it stays glued to the strip however it bends.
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
      .replace("#include <common>", "#include <common>\nuniform sampler2D uSpec;\nvarying vec3 vRest;\nvarying vec2 vInfo;\nvarying vec4 vEdge;\nvarying float vFade;\nfloat gH;\nfloat gGloss;\n" + GLSL_NOISE)
      .replace("#include <color_fragment>", /* glsl */ `#include <color_fragment>
        {
          vec3 p = vRest;
          if (vFade < 0.004) discard; // a cut-off piece fades out (alpha below)
          vec3 d = normalize(p);
          float side = vInfo.x;
          // flavedo: deep orange, slightly mottled, with a dense field of oil-gland pores
          vec3 q = p * 58.0;
          q += (vec3(noise3(q * 0.35), noise3(q * 0.35 + 4.1), noise3(q * 0.35 + 9.3)) - 0.5) * 1.2;
          vec2 F = voronoi3(q);
          float aa = 1.0 - smoothstep(0.3, 0.8, length(fwidth(q)));       // fade the pores out before they alias
          float pore = (1.0 - smoothstep(0.0, 0.42, F.x)) * aa;          // dent at each gland
          float mott = noise3(p * 9.0) * 0.6 + noise3(p * 31.0) * 0.4;
          vec3 orange = vec3(0.62, 0.115, 0.006) * (0.88 + 0.2 * mott) * (1.0 - 0.12 * pore);
          orange = mix(orange, vec3(0.66, 0.16, 0.012), 0.3 * smoothstep(0.55, 0.9, noise3(p * 4.0)));   // riper, yellower patches
          // calyx at the top, small scar at the bottom
          float aTop = acos(clamp(d.y, -1.0, 1.0)), aBot = 3.14159265 - aTop;
          float star = 0.075 + 0.022 * cos(5.0 * atan(d.z, d.x));
          float calyx = 1.0 - smoothstep(star - 0.008, star + 0.006, aTop);
          vec3 calCol = mix(vec3(0.07, 0.075, 0.018), vec3(0.025, 0.02, 0.008), 1.0 - smoothstep(0.012, 0.03, aTop));
          orange = mix(orange, calCol, calyx);
          orange = mix(orange, vec3(0.32, 0.12, 0.02), (1.0 - smoothstep(0.015, 0.03, aBot)) * 0.8);
          // albedo: cream, fibrous, with the net of white strands
          float ang = atan(d.z, d.x);
          float fib = noise3(vec3(ang * 22.0, aTop * 4.0, 0.0)) * 0.75 + noise3(p * 24.0) * 0.25;
          vec2 G = voronoi3(p * vec3(30.0, 18.0, 30.0));
          float net = 1.0 - smoothstep(0.02, 0.09, G.y - G.x);
          vec3 pith = vec3(0.62, 0.53, 0.36) * (0.9 + 0.12 * fib) + vec3(0.05, 0.05, 0.04) * net;
          vec3 col; float h; float gl;
          if (side < 0.5)      { col = orange; h = -pore * 0.85 + mott * 0.2; gl = mix(0.36, 0.1, pore) * (1.0 - calyx); }
          else if (side < 1.5) { col = pith; h = fib * 0.12 + net * 0.2; gl = 0.015; }
          else {
            // an edge that has not been torn yet is buried under the neighbouring strip: never let it show
            if ((vEdge.x < vEdge.y ? vEdge.z : vEdge.w) < 0.5) discard;
            float t = vInfo.y;
            col = mix(orange * 1.05, pith * 1.02, smoothstep(0.12, 0.3, t));
            h = 0.0; gl = 0.04;
          }
          if (side < 0.5) {
            // torn edges: the orange skin breaks a little short of the white albedo, in a ragged, fibrous line
            float n1 = noise3(p * 140.0), n2 = noise3(p * 420.0);
            float wr = 0.0016 + 0.0034 * n1 + 0.0012 * n2;                // rim width, world units
            vec2 fw = max(fwidth(vEdge.xy), vec2(1e-5));
            float rim = max(vEdge.z * (1.0 - smoothstep(wr - fw.x, wr + fw.x, vEdge.x)),
                            vEdge.w * (1.0 - smoothstep(wr - fw.y, wr + fw.y, vEdge.y)));
            rim = smoothstep(0.35, 0.65, rim);                              // torn flags switch on between columns
            col = mix(col, pith * 1.12 + vec3(0.04, 0.035, 0.02), rim);
            h = mix(h, fib * 0.3 - 0.4, rim); gl = mix(gl, 0.02, rim);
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
        "vec3 outgoingLight = diffuseColor.rgb * matcapColor.rgb + texture2D(uSpec, normal.xy * 0.495 + 0.5).rgb * gGloss;",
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
