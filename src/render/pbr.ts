import * as THREE from "three";

/**
 * Two pieces that make every surface in the city read as a real material:
 *
 * - Height fog. The air is thickest at street level and thins with height,
 *   so far blocks sink into a haze while tall roofs stay clear against the
 *   sky. It replaces three.js's flat distance fog for every material at once.
 * - Surface detail. Every lit material gets fine world-space grain: a bump
 *   that bends the normal and a matching change in roughness, so concrete,
 *   paint and asphalt catch the light unevenly instead of reading as flat
 *   plastic. It is made in the shader from the world position, so it needs no
 *   textures or UVs and tiles nowhere.
 */

let fogDone = false;

/** Swap the built-in fog for height fog in every shader. Call once, before anything compiles. */
export function installHeightFog() {
  if (fogDone) return;
  fogDone = true;
  const C = THREE.ShaderChunk;
  C.fog_pars_vertex = `#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogWorld;
#endif`;
  // mvPosition already holds instancing and skinning, so the world point is exact for every kind of mesh.
  C.fog_vertex = `#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogWorld = (inverse(viewMatrix) * vec4(mvPosition.xyz, 1.0)).xyz;
#endif`;
  C.fog_pars_fragment = `#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogWorld;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
#endif`;
  C.fog_fragment = `#ifdef USE_FOG
  #ifdef FOG_EXP2
    // Optical depth through air whose density falls off with height:
    // the integral of d * exp(-h * y) along the view ray.
    const float FOG_FALLOFF = 0.055;
    vec3 fogRay = vFogWorld - cameraPosition;
    float fogLen = length(fogRay);
    float fogDy = fogRay.y;
    float fogBase = exp(-FOG_FALLOFF * max(cameraPosition.y, 0.0));
    float fogK = abs(fogDy) > 0.05 ? (1.0 - exp(-FOG_FALLOFF * fogDy)) / (FOG_FALLOFF * fogDy) : 1.0;
    float fogOD = fogDensity * fogLen * fogBase * fogK;
    float fogFactor = 1.0 - exp(-fogOD * fogOD * 0.7 - fogOD * 0.35);
  #else
    float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
  #endif
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, clamp(fogFactor, 0.0, 1.0));
#endif`;
}

const detailUniforms = {
  uDetail: { value: 1 },
};

/** Turn the surface grain on or off everywhere (off on the lowest quality). */
export function setDetail(on: boolean) {
  detailUniforms.uDetail.value = on ? 1 : 0;
}

const noise = /* glsl */ `
uniform float uDetail;
varying vec3 vDetailPos;
float dHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float dNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(dHash(i), dHash(i + vec3(1, 0, 0)), f.x), mix(dHash(i + vec3(0, 1, 0)), dHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(dHash(i + vec3(0, 0, 1)), dHash(i + vec3(1, 0, 1)), f.x), mix(dHash(i + vec3(0, 1, 1)), dHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
`;

const patched = new WeakSet<THREE.Material>();

/** How rough or bumpy a kind of surface is: metal and glass stay smooth, rough stone gets the most grain. */
function grainFor(m: THREE.MeshStandardMaterial) {
  if ((m as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial && (m as THREE.MeshPhysicalMaterial).clearcoat > 0.5) return 0.25;
  if (m.metalness > 0.8) return 0.35;
  // A surface with its own texture maps already has its detail; add only a little.
  if (m.roughnessMap || m.normalMap || m.bumpMap) return 0.2;
  return 0.6 + 0.6 * m.roughness;
}

function patchMaterial(m: THREE.MeshStandardMaterial) {
  if (patched.has(m)) return;
  patched.add(m);
  const grain = grainFor(m).toFixed(3);
  const prev = m.onBeforeCompile.bind(m);
  const prevKey = m.customProgramCacheKey.bind(m);
  m.onBeforeCompile = (shader, gl) => {
    prev(shader, gl);
    shader.uniforms.uDetail = detailUniforms.uDetail;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vDetailPos;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvDetailPos = (inverse(viewMatrix) * vec4(mvPosition.xyz, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\n" + noise)
      .replace(
        "#include <roughnessmap_fragment>",
        `float dFade = uDetail * (1.0 - smoothstep(18.0, 55.0, length(vViewPosition)));
float dH = dNoise(vDetailPos * 2.7) * 0.55 + dNoise(vDetailPos * 9.0) * 0.3 + dNoise(vDetailPos * 31.0) * 0.15;
#include <roughnessmap_fragment>
roughnessFactor = clamp(roughnessFactor + (dH - 0.5) * 0.22 * ${grain} * uDetail, 0.03, 1.0);`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
if (dFade > 0.001) {
  // Bump from a height field (Mikkelsen's surface gradient), done with screen derivatives.
  vec3 dpx = dFdx(-vViewPosition);
  vec3 dpy = dFdy(-vViewPosition);
  float dhx = dFdx(dH);
  float dhy = dFdy(dH);
  vec3 r1 = cross(dpy, normal);
  vec3 r2 = cross(normal, dpx);
  float det = dot(dpx, r1);
  if (abs(det) > 1e-9) {
    vec3 grad = sign(det) * (dhx * r1 + dhy * r2);
    vec3 bent = abs(det) * normal - grad * 0.06 * ${grain} * dFade;
    if (dot(bent, bent) > 1e-20) normal = normalize(bent);
  }
}`,
      );
  };
  m.customProgramCacheKey = () => prevKey() + "|grain" + grain;
  m.needsUpdate = true;
}

/**
 * Give every solid mesh under this object shadows and surface grain. Safe to
 * call again on the same objects: each material is patched once.
 */
export function pbrify(root: THREE.Object3D, opts: { cast?: boolean; receive?: boolean } = {}) {
  const cast = opts.cast ?? true;
  const receive = opts.receive ?? true;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    let solid = false;
    for (const m of mats) {
      const s = m as THREE.MeshStandardMaterial;
      if (!s.isMeshStandardMaterial) continue;
      if (s.transparent && s.opacity < 0.9) continue;
      solid = true;
      patchMaterial(s);
    }
    if (solid) {
      mesh.castShadow = cast;
      mesh.receiveShadow = receive;
    }
  });
}
