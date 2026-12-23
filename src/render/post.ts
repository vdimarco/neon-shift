import * as THREE from "three";
import { FullScreenQuad, Pass } from "three/examples/jsm/postprocessing/Pass.js";

/**
 * The film side of the picture. The scene is drawn once into a high-range
 * buffer with its depth; from the depth and the camera of this frame and the
 * last, every pixel knows where it was a frame ago. That one fact drives
 * three effects: ambient occlusion in the corners where things meet, temporal
 * anti-aliasing (each frame is jittered by a fraction of a pixel and blended
 * with the last, reprojected), and motion blur along each pixel's movement.
 */

/** Halton sequence, for sub-pixel camera jitter that covers the pixel evenly. */
function halton(i: number, b: number) {
  let f = 1;
  let r = 0;
  while (i > 0) {
    f /= b;
    r += f * (i % b);
    i = Math.floor(i / b);
  }
  return r;
}

/** Shared between the passes: the scene buffer, its depth, and the cameras. */
export class Frame {
  readonly target: THREE.WebGLRenderTarget;
  readonly depth: THREE.DepthTexture;
  /** Unjittered view-projection of this frame and the last. */
  readonly viewProj = new THREE.Matrix4();
  readonly invViewProj = new THREE.Matrix4();
  readonly prevViewProj = new THREE.Matrix4();
  readonly invProj = new THREE.Matrix4();
  jitter = new THREE.Vector2();
  index = 0;
  /** True on the first frame and after a jump, when there is no useful history. */
  reset = true;
  /**
   * The player's car moves with the camera, so to the camera's reprojection it
   * looks as if it raced across the screen. A small mask of the car, and how
   * far the car moved, let its pixels reproject to where they really were.
   */
  readonly mask = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: true });
  readonly carDelta = new THREE.Vector3();

  constructor() {
    this.depth = new THREE.DepthTexture(1, 1);
    this.depth.type = THREE.UnsignedIntType;
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthTexture: this.depth, depthBuffer: true });
    this.target.texture.name = "scene";
  }

  setSize(w: number, h: number) {
    this.target.setSize(w, h);
    this.mask.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
    this.reset = true;
  }
}

/** Objects on this layer are the player's car, drawn into the mask. */
export const CAR_LAYER = 3;
const maskMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
// The masked car is drawn unbent (see warp.ts), so its mask must be too.
maskMat.defines = { NO_WARP: "" };
const clearColor = new THREE.Color();

/** Draws the scene, jittered when TAA is on, into the frame's buffer. */
export class ScenePass extends Pass {
  taa = true;
  constructor(
    private scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    private frame: Frame,
  ) {
    super();
    this.needsSwap = false;
  }

  setSize(w: number, h: number) {
    this.frame.setSize(w, h);
  }

  render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, _read: THREE.WebGLRenderTarget) {
    const f = this.frame;
    const cam = this.camera;
    cam.updateMatrixWorld();
    // The true camera of this frame, for reprojection.
    f.viewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    f.invViewProj.copy(f.viewProj).invert();
    f.invProj.copy(cam.projectionMatrix).invert();
    const w = f.target.width;
    const h = f.target.height;
    if (this.taa) {
      f.index = (f.index + 1) % 8;
      const jx = halton(f.index + 1, 2) - 0.5;
      const jy = halton(f.index + 1, 3) - 0.5;
      f.jitter.set(jx / w, jy / h);
      cam.setViewOffset(w, h, jx, jy, w, h);
    } else {
      f.jitter.set(0, 0);
    }
    renderer.setRenderTarget(f.target);
    renderer.clear();
    renderer.render(this.scene, cam);
    // The player's car alone, in white, for the mask.
    const bg = this.scene.background;
    const mask = cam.layers.mask;
    this.scene.background = null;
    this.scene.overrideMaterial = maskMat;
    cam.layers.set(CAR_LAYER);
    const shadows = renderer.shadowMap.enabled;
    renderer.shadowMap.enabled = false;
    renderer.getClearColor(clearColor);
    const clearAlpha = renderer.getClearAlpha();
    renderer.setRenderTarget(f.mask);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(this.scene, cam);
    renderer.setClearColor(clearColor, clearAlpha);
    renderer.shadowMap.enabled = shadows;
    cam.layers.mask = mask;
    this.scene.overrideMaterial = null;
    this.scene.background = bg;
    if (this.taa) cam.clearViewOffset();
  }
}

const reprojectGLSL = /* glsl */ `
uniform sampler2D tDepth;
uniform sampler2D tMask;
uniform vec3 uCarDelta;
uniform mat4 uInvViewProj;
uniform mat4 uPrevViewProj;
// Where this pixel was on screen a frame ago, from its depth and the two cameras.
// Pixels of the player's car also move back by how far the car moved.
vec2 previousUv(vec2 uv, out float depth) {
  depth = texture2D(tDepth, uv).r;
  vec4 ndc = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 world = uInvViewProj * ndc;
  world /= world.w;
  world.xyz -= uCarDelta * texture2D(tMask, uv).r;
  vec4 prev = uPrevViewProj * world;
  return prev.xy / prev.w * 0.5 + 0.5;
}
`;

/**
 * Ambient occlusion and temporal anti-aliasing in one pass. The occlusion
 * looks round each pixel in its depth for nearby surfaces that block the sky;
 * its few samples turn with each frame, and the history blend smooths them.
 */
export class TAAPass extends Pass {
  private quad: FullScreenQuad;
  private mat: THREE.ShaderMaterial;
  private history: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private cur = 0;
  enabledTAA = true;
  ao = 0.55;

  constructor(private frame: Frame) {
    super();
    const mk = () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    this.history = [mk(), mk()];
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        tCurrent: { value: null },
        tHistory: { value: null },
        tDepth: { value: null },
        tMask: { value: null },
        uCarDelta: { value: new THREE.Vector3() },
        uInvViewProj: { value: new THREE.Matrix4() },
        uPrevViewProj: { value: new THREE.Matrix4() },
        uInvProj: { value: new THREE.Matrix4() },
        uTexel: { value: new THREE.Vector2() },
        uJitter: { value: new THREE.Vector2() },
        uReset: { value: 1 },
        uTaa: { value: 1 },
        uAO: { value: 0.55 },
        uFrame: { value: 0 },
      },
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
varying vec2 vUv;
uniform sampler2D tCurrent;
uniform sampler2D tHistory;
uniform mat4 uInvProj;
uniform vec2 uTexel;
uniform vec2 uJitter;
uniform float uReset;
uniform float uTaa;
uniform float uAO;
uniform float uFrame;
${reprojectGLSL}

vec3 toYCoCg(vec3 c) { return vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0.0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25))); }
vec3 fromYCoCg(vec3 c) { return vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z); }
vec3 viewPos(vec2 uv) {
  float d = texture2D(tDepth, uv).r;
  vec4 p = uInvProj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
float occlusion(vec2 uv) {
  vec3 p = viewPos(uv);
  if (-p.z > 120.0) return 1.0;
  // Normal from the depth around the pixel.
  vec3 cr = cross(dFdx(p), dFdy(p));
  if (dot(cr, cr) < 1e-12) return 1.0;
  vec3 n = normalize(cr);
  // About half a metre in the world, as pixels at this distance.
  float radius = 0.55;
  float px = radius / max(-p.z, 0.5) / uInvProj[0][0] * 0.5;
  float occ = 0.0;
  float a0 = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831 + uFrame * 2.399;
  for (int i = 0; i < 8; i++) {
    float t = (float(i) + 0.5) / 8.0;
    float a = a0 + float(i) * 2.399;
    vec2 o = vec2(cos(a), sin(a)) * px * sqrt(t);
    vec3 q = viewPos(uv + o);
    vec3 d = q - p;
    float l = length(d);
    float k = max(dot(n, d / max(l, 1e-4)) - 0.08, 0.0);
    occ += k * (1.0 - smoothstep(radius * 0.4, radius * 1.6, l));
  }
  return clamp(1.0 - occ / 8.0 * 1.6, 0.0, 1.0);
}
void main() {
  // The scene was drawn shifted by the jitter; read it back at the true spot.
  vec2 uv = vUv;
  vec3 c = texture2D(tCurrent, uv - uJitter * 0.5).rgb;
  // A bad value (NaN or infinity) would live on in the history for ever, so drop it here.
  if (any(isnan(c)) || any(isinf(c))) c = vec3(0.0);
  c = min(c, vec3(64.0));
  if (uAO > 0.0) {
    float ao = occlusion(uv);
    if (!isnan(ao)) c *= mix(1.0, ao, uAO);
  }
  if (uTaa < 0.5 || uReset > 0.5) { gl_FragColor = vec4(c, 1.0); return; }
  float depth;
  vec2 prevUv = previousUv(uv, depth);
  // The range of colours round this pixel: older colours outside it are stale.
  vec3 mn = vec3(1e5);
  vec3 mx = vec3(-1e5);
  vec3 m1 = vec3(0.0);
  vec3 m2 = vec3(0.0);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec3 s = toYCoCg(texture2D(tCurrent, uv + vec2(float(x), float(y)) * uTexel).rgb);
      m1 += s;
      m2 += s * s;
    }
  }
  m1 /= 9.0;
  vec3 sigma = sqrt(max(m2 / 9.0 - m1 * m1, 0.0));
  mn = m1 - sigma * 1.25;
  mx = m1 + sigma * 1.25;
  bool off = any(lessThan(prevUv, vec2(0.0))) || any(greaterThan(prevUv, vec2(1.0)));
  vec3 hRaw = texture2D(tHistory, prevUv).rgb;
  if (any(isnan(hRaw)) || any(isinf(hRaw))) hRaw = c;
  vec3 h = toYCoCg(hRaw);
  h = fromYCoCg(clamp(h, mn, mx));
  // Moving pixels lean on the new frame, so motion stays sharp; still ones settle smooth.
  float motion = length((uv - prevUv) / uTexel);
  float w = off ? 1.0 : mix(0.1, 0.35, clamp(motion / 12.0, 0.0, 1.0));
  vec3 o = mix(h, c, w);
  if (any(isnan(o))) o = c;
  gl_FragColor = vec4(o, 1.0);
}`,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.mat);
  }

  setSize(w: number, h: number) {
    for (const t of this.history) t.setSize(w, h);
    this.mat.uniforms.uTexel.value.set(1 / w, 1 / h);
    this.frame.reset = true;
  }

  render(renderer: THREE.WebGLRenderer, write: THREE.WebGLRenderTarget) {
    const f = this.frame;
    const u = this.mat.uniforms;
    u.tCurrent.value = f.target.texture;
    u.tDepth.value = f.depth;
    u.tMask.value = f.mask.texture;
    u.uCarDelta.value.copy(f.carDelta);
    u.uInvViewProj.value.copy(f.invViewProj);
    u.uPrevViewProj.value.copy(f.prevViewProj);
    u.uInvProj.value.copy(f.invProj);
    u.uJitter.value.copy(f.jitter);
    u.uReset.value = f.reset ? 1 : 0;
    u.uTaa.value = this.enabledTAA ? 1 : 0;
    u.uAO.value = this.ao;
    u.uFrame.value = f.index;
    const out = this.history[this.cur];
    u.tHistory.value = this.history[1 - this.cur].texture;
    renderer.setRenderTarget(out);
    this.quad.render(renderer);
    // Hand the result on, and keep it as next frame's history.
    copy(renderer, out.texture, this.renderToScreen ? null : write);
    this.cur = 1 - this.cur;
  }
}

/** Blur each pixel along the way it moved on screen since the last frame. */
export class MotionBlurPass extends Pass {
  private quad: FullScreenQuad;
  private mat: THREE.ShaderMaterial;
  /** Fraction of the frame the shutter is open. */
  shutter = 0.5;
  private last = 0;

  constructor(private frame: Frame) {
    super();
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tDepth: { value: null },
        tMask: { value: null },
        uCarDelta: { value: new THREE.Vector3() },
        uInvViewProj: { value: new THREE.Matrix4() },
        uPrevViewProj: { value: new THREE.Matrix4() },
        uScale: { value: 0.5 },
      },
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
varying vec2 vUv;
uniform sampler2D tDiffuse;
uniform float uScale;
${reprojectGLSL}
void main() {
  float depth;
  vec2 prev = previousUv(vUv, depth);
  vec2 vel = (vUv - prev) * uScale;
  float len = length(vel);
  // Cap the streak, and skip pixels that hardly moved.
  if (len > 0.035) vel *= 0.035 / len;
  vec3 c = texture2D(tDiffuse, vUv).rgb;
  if (len < 0.0008) { gl_FragColor = vec4(c, 1.0); return; }
  vec3 sum = c;
  float n = 1.0;
  for (int i = 1; i <= 8; i++) {
    float t = float(i) / 8.0 - 0.5;
    vec2 q = vUv + vel * t;
    // Do not smear the near car over the far road: only take samples at least as far away.
    float d = texture2D(tDepth, q).r;
    if (d >= depth - 0.0005) { sum += texture2D(tDiffuse, q).rgb; n += 1.0; }
  }
  vec3 o = sum / n;
  gl_FragColor = vec4(any(isnan(o)) ? c : o, 1.0);
}`,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.mat);
  }

  render(renderer: THREE.WebGLRenderer, write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget, dt: number) {
    const f = this.frame;
    const u = this.mat.uniforms;
    u.tDiffuse.value = read.texture;
    u.tDepth.value = f.depth;
    u.tMask.value = f.mask.texture;
    u.uCarDelta.value.copy(f.carDelta);
    u.uInvViewProj.value.copy(f.invViewProj);
    u.uPrevViewProj.value.copy(f.prevViewProj);
    // The streak is the shutter's share of how far things moved in one frame at
    // 60 frames a second. Measured on the wall clock, so a slow device that
    // moves things further between frames does not smear them further.
    const now = performance.now();
    const real = this.last ? (now - this.last) / 1000 : 1 / 60;
    this.last = now;
    void dt;
    u.uScale.value = f.reset ? 0 : this.shutter * Math.min(1.5, (1 / 60) / Math.max(real, 1 / 240));
    renderer.setRenderTarget(this.renderToScreen ? null : write);
    this.quad.render(renderer);
  }
}

/**
 * True when this device can draw into the half-float buffers the pipeline
 * needs. Without it the picture would come out black.
 */
export function filmSupported(renderer: THREE.WebGLRenderer): boolean {
  const gl = renderer.getContext();
  if (!(gl instanceof WebGL2RenderingContext)) return false;
  if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) return false;
  // Try a real half-float target with a depth texture and see that it is complete.
  const t = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(4, 4, THREE.UnsignedIntType) });
  renderer.setRenderTarget(t);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  renderer.setRenderTarget(null);
  t.depthTexture?.dispose();
  t.dispose();
  return ok;
}

/** Read the middle of the finished picture: true when it is all black or broken. */
export function looksBroken(renderer: THREE.WebGLRenderer, frame: Frame): boolean {
  const t = frame.target;
  const w = 8;
  const buf = new Uint16Array(w * w * 4);
  try {
    renderer.readRenderTargetPixels(t, Math.max(0, (t.width >> 1) - 4), Math.max(0, (t.height >> 1) - 4), w, w, buf);
  } catch {
    return false;
  }
  let lit = 0;
  for (let i = 0; i < buf.length; i += 4) {
    const v = THREE.DataUtils.fromHalfFloat(buf[i]) + THREE.DataUtils.fromHalfFloat(buf[i + 1]) + THREE.DataUtils.fromHalfFloat(buf[i + 2]);
    if (Number.isNaN(v) || !Number.isFinite(v)) return true;
    if (v > 0.002) lit++;
  }
  return lit === 0;
}

/** Remember this frame's camera for the next one. Call after the passes. */
export function endFrame(frame: Frame) {
  frame.prevViewProj.copy(frame.viewProj);
  frame.reset = false;
}

let copyQuad: FullScreenQuad | null = null;
function copy(renderer: THREE.WebGLRenderer, tex: THREE.Texture, to: THREE.WebGLRenderTarget | null) {
  copyQuad ??= new FullScreenQuad(
    new THREE.ShaderMaterial({
      uniforms: { t: { value: null } },
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: `varying vec2 vUv; uniform sampler2D t; void main() { gl_FragColor = texture2D(t, vUv); }`,
      depthTest: false,
      depthWrite: false,
    }),
  );
  (copyQuad.material as THREE.ShaderMaterial).uniforms.t.value = tex;
  renderer.setRenderTarget(to);
  copyQuad.render(renderer);
}
