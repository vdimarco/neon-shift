import { WARP, gridHeading, toGrid, toWorld } from "../core/warp";
import { installCityWarp, prepareWarped, unwarp, warpStats } from "./warp";
import * as THREE from "three";
import { Reflector } from "three/examples/jsm/objects/Reflector.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { FXAAShader } from "three/examples/jsm/shaders/FXAAShader.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { City, generateCity } from "../city/city";
import { Game } from "../sim/game";
import { CarLook, CarMesh, applyModel, flashCar, loadCarModels, makeCar, setDoor } from "./cars";
import { type CarState, doorOpen } from "../sim/car";
import { loadCityModels } from "./models";
import { Debris, isDown } from "./debris";
import { CAR_LAYER, Frame, MotionBlurPass, ScenePass, TAAPass, endFrame, filmSupported, looksBroken } from "./post";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { installHeightFog, pbrify, setDetail } from "./pbr";
import { Impact } from "./impact";
import { beaconMat, buildRoadFeatures } from "./roadFeatures";
import { Life, Mover, Particles, PedHit, PersonMesh, Walker, makePerson, posePerson } from "./life";
import { Ped, animatePed, loadPeds, makePed, pedsReady } from "./peds";
import { radial } from "./textures";
import { ROAD_TILE, WorldInfo, buildWorld, cutaway, makeRoad } from "./world";

/** Blocks along each side of one drawn chunk, and how many chunks round the car stay drawn. */
const CHUNK = 4;
const CHUNK_RADIUS = 1;

const TRAFFIC_LOOK: Record<string, CarLook> = { sedan: "sedan", taxi: "taxi", van: "van", plow: "plow" };

/** Final touch in screen space: a vignette, a cool-shadow and warm-light grade, and a little film grain. */
const GradeShader = {
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uGrain: { value: 0.055 }, uPunch: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime; uniform float uGrain; uniform float uPunch; varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + uTime) * 43758.5453); }
    void main() {
      vec3 c;
      if (uPunch > 0.01) {
        // A crash: zoom blur toward the centre, a colour fringe at the edges, a hot flash.
        vec2 dir = vUv - 0.5;
        vec3 acc = vec3(0.0);
        for (int i = 0; i < 6; i++) {
          vec2 q = vUv - dir * (float(i) / 6.0) * 0.06 * uPunch;
          vec2 off = dir * 0.012 * uPunch;
          acc += vec3(texture2D(tDiffuse, q + off).r, texture2D(tDiffuse, q).g, texture2D(tDiffuse, q - off).b);
        }
        c = acc / 6.0;
        c += vec3(1.0, 0.82, 0.62) * 0.35 * uPunch * uPunch;
      } else {
        c = texture2D(tDiffuse, vUv).rgb;
      }
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      // Gritty grade: pull the colour down, cold shadows, sodium-warm highlights, crushed blacks.
      c = mix(vec3(l), c, 0.72);
      c = mix(c * vec3(0.86, 0.96, 1.08), c * vec3(1.1, 0.98, 0.84), smoothstep(0.12, 0.65, l));
      c = max(c - 0.015, 0.0) * 1.04;
      vec2 d = vUv - 0.5;
      c *= 1.0 - dot(d, d) * (1.25 + uPunch * 1.6);
      c += (hash(vUv * 1000.0) - 0.5) * uGrain;
      gl_FragColor = vec4(c, 1.0);
    }`,
};

/**
 * The night sky over a city: low cloud lit orange from below by the street
 * lights, brightest at the horizon where it meets the haze, dark overhead.
 */
function skyDome(): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { uHorizon: { value: new THREE.Color(0x1c1a1d) }, uGlow: { value: new THREE.Color(0x3b2a20) }, uTop: { value: new THREE.Color(0x07080c) } },
    vertexShader: `varying vec3 vDir;
void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec3 vDir;
uniform vec3 uHorizon; uniform vec3 uGlow; uniform vec3 uTop;
float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
void main() {
  float y = clamp(vDir.y, 0.0, 1.0);
  vec2 p = vDir.xz / (vDir.y + 0.25) * 2.0;
  float c = n(p) * 0.5 + n(p * 2.1) * 0.3 + n(p * 4.3) * 0.2;
  vec3 col = mix(uGlow, uTop, smoothstep(0.0, 0.55, y));
  col *= 0.7 + 0.6 * c;
  col = mix(uHorizon, col, smoothstep(0.0, 0.12, y));
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(290, 32, 16), mat);
  dome.renderOrder = -2;
  dome.frustumCulled = false;
  return dome;
}

/** A dark night sky with a few bright panels, used to light reflections on paint and glass. */
function nightEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const env = new THREE.Scene();
  env.background = new THREE.Color(0x0a1020);
  const add = (color: number, x: number, y: number, z: number, w: number, h: number) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    env.add(m);
  };
  add(0x1c2540, 0, 40, 0, 120, 120); // sky glow overhead
  add(0xff9a40, 30, 8, 10, 14, 4); // street lights
  add(0xff9a40, -30, 8, -14, 14, 4);
  add(0xff3d6e, -24, 6, 26, 10, 3); // neon
  add(0x3d9bff, 26, 6, -26, 10, 3);
  // No white panel: the wet road mirrored it as a white blob ahead of the low camera.
  add(0x6a4a30, 0, 10, -36, 30, 6);
  const pm = new THREE.PMREMGenerator(renderer);
  const tex = pm.fromScene(env, 0.04).texture;
  pm.dispose();
  return tex;
}

export interface Quality {
  /** 2: full, 1: no grain and a cheaper glow, 0: no glow at all. */
  level: number;
}

const SKIDS = 500;
const SPRAY = 240;
const SPARKS = 120;

export class Renderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private life: Life;
  private player: CarMesh;
  private playerAlt: CarMesh;
  private headlight: THREE.SpotLight;
  private police = new Map<number, CarMesh>();
  private traffic = new Map<number, CarMesh>();
  /** Empty cars standing in the street. */
  private parked = new Map<number, CarMesh>();
  /** A car taken off the street, rebuilt when the player takes another. */
  private stolen: CarMesh | null = null;
  private stolenKey = "";
  /** The player on foot. */
  private person: PersonMesh;
  /** The AI-made person for the player on foot, once the files load. */
  private playerPed: Ped | null = null;
  /** The crew walking between the car and the job's building. */
  private crew: Ped[] = [];
  private gameTime = 0;

  private swingDoors(mesh: CarMesh, car: CarState) {
    for (const side of [-1, 1] as const) for (const rear of [false, true]) setDoor(mesh, side, rear, doorOpen(car, side, rear, this.gameTime));
  }

  /**
   * At a job, two of the crew get out, walk to the building and go in; near
   * the end they run back out and climb in, as the doors swing open for them.
   */
  private syncCrew(game: Game, dt: number) {
    const plan = game.crewPlan;
    if (!plan || !pedsReady()) {
      for (const c of this.crew) c.group.visible = false;
      return;
    }
    while (this.crew.length < 2) {
      const ped = makePed(7 + this.crew.length * 3);
      if (!ped) return;
      this.crew.push(ped);
      this.scene.add(ped.group);
    }
    const car = game.player;
    const now = game.time;
    const f = { x: Math.cos(car.heading), z: Math.sin(car.heading) };
    // The far (kerb) side of the car is local +z: world (-sin, cos).
    const kerb = { x: -f.z, z: f.x };
    this.crew.forEach((ped, k) => {
      const back = k === 0 ? 0.9 : -0.9;
      const seat = { x: car.pos.x + f.x * back + kerb.x * 1.4, z: car.pos.z + f.z * back + kerb.z * 1.4 };
      const door = { x: plan.door.x + (k ? 0.7 : -0.7), z: plan.door.z };
      const goOut = 1.6 + k * 0.3;
      const comeBack = 2.0 + k * 0.2;
      let from: { x: number; z: number } | null = null;
      let to = seat;
      let t = 0;
      if (now < plan.start + 0.3 + goOut) {
        from = seat;
        to = door;
        t = (now - plan.start - 0.3 - k * 0.15) / goOut;
      } else if (now > plan.end - comeBack) {
        from = door;
        to = seat;
        t = (now - (plan.end - comeBack)) / (comeBack - 0.25);
      }
      if (!from || t < 0 || t > 1) {
        ped.group.visible = false;
        return;
      }
      ped.group.visible = true;
      const x = from.x + (to.x - from.x) * t;
      const z = from.z + (to.z - from.z) * t;
      // People are drawn through the city bend, so they take grid positions.
      ped.group.position.set(x, 0.3, z);
      const dir = Math.atan2(to.z - from.z, to.x - from.x);
      ped.group.rotation.y = Math.PI / 2 - dir;
      const d = Math.hypot(to.x - from.x, to.z - from.z);
      animatePed(ped, from === seat ? d / goOut : d / (comeBack - 0.25), dt);
    });
  }
  /** AI-made people standing in for the walkers nearest the camera. */
  private pedPool: Ped[] = [];
  private roadblocks = new Map<string, THREE.Group>();
  private jobMarker: THREE.Group;
  private safeMarkers: THREE.Group[] = [];
  private heliBeam: THREE.Mesh;
  private heliBody: THREE.Group;
  private heliCone: THREE.Mesh;
  private camTarget = new THREE.Vector3();
  private camPos = new THREE.Vector3();
  private camYaw = 0;
  private sky: THREE.Mesh;
  private simCity!: City;
  private road!: THREE.Mesh;
  /** Loaded chunks of the endless city, by chunk grid key. */
  private chunks = new Map<string, { group: THREE.Group; world: WorldInfo; life: Life }>();
  private pointScale = 400;

  /**
   * Keep the chunks around (x, z) drawn: build missing ones nearest first, at
   * most `budget` of them now, and drop chunks that fell far behind.
   */
  private warpQueue: THREE.Group[] = [];
  private streamChunks(x: number, z: number, budget: number) {
    const next = this.warpQueue.shift();
    if (next) {
      prepareWarped(next);
      return;
    }
    const c = this.simCity;
    const span = CHUNK * (c.blockSize + c.roadWidth);
    const ci = Math.floor(x / span);
    const cj = Math.floor(z / span);
    const want: Array<{ i: number; j: number; d: number }> = [];
    for (let di = -CHUNK_RADIUS; di <= CHUNK_RADIUS; di++) {
      for (let dj = -CHUNK_RADIUS; dj <= CHUNK_RADIUS; dj++) {
        const i = ci + di;
        const j = cj + dj;
        if (this.chunks.has(`${i},${j}`)) continue;
        want.push({ i, j, d: Math.hypot((i + 0.5) * span - x, (j + 0.5) * span - z) });
      }
    }
    want.sort((a, b) => a.d - b.d);
    for (const w of want.slice(0, budget)) {
      const piece = generateCity(c.seed, { n: CHUNK, i0: w.i * CHUNK, j0: w.j * CHUNK, blockSize: c.blockSize, roadWidth: c.roadWidth, style: c.style });
      const world = buildWorld(piece);
      loadCityModels(piece, world);
      const life = new Life(world, (c.seed * 13 + w.i * 7919 + w.j * 104729) >>> 0, this.mobile ? 0.6 : 1, false);
      life.setScale(this.pointScale);
      const group = new THREE.Group();
      group.add(world.group, life.group, buildRoadFeatures(piece));
      pbrify(group);
      // Bending a piece costs a few milliseconds, so new pieces far ahead wait for the next frame.
      if (budget === Infinity) prepareWarped(group);
      else this.warpQueue.push(group);
      this.scene.add(group);
      this.chunks.set(`${w.i},${w.j}`, { group, world, life });
    }
    for (const [key, ch] of this.chunks) {
      const [i, j] = key.split(",").map(Number);
      if (Math.abs(i - ci) <= CHUNK_RADIUS + 1 && Math.abs(j - cj) <= CHUNK_RADIUS + 1) continue;
      this.dropChunk(key, ch.group);
    }
  }

  private dropChunk(key: string, group: THREE.Group) {
    this.scene.remove(group);
    group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh && !(o as THREE.Points).isPoints) return;
      if (o.userData.shared) return;
      mesh.geometry?.dispose();
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mt of mats) mt?.dispose();
    });
    this.chunks.delete(key);
  }

  /** A new stage: a different part of town, so draw the city again from its start. */
  setCity(city: City) {
    for (const [key, ch] of [...this.chunks]) this.dropChunk(key, ch.group);
    this.warpQueue.length = 0;
    for (const g of this.roadblocks.values()) this.scene.remove(g);
    this.roadblocks.clear();
    this.simCity = city;
    this.streamChunks(city.spawn.x, city.spawn.z, Infinity);
    this.snapCam = true;
  }
  private reflector: Reflector;
  private lampLights: THREE.PointLight[] = [];

  /**
   * A mirror of the city under the road: a second view rendered from below the
   * ground each frame. The road shader blends it in where the asphalt is wet,
   * strongest in puddles and at low angles, rippled by the asphalt texture.
   */
  private wetRoad(mobile: boolean): Reflector {
    const road = this.road;
    const geo = road.geometry as THREE.PlaneGeometry;
    const scale = mobile ? 0.45 : 0.5;
    const r = new Reflector(geo, {
      textureWidth: Math.round(window.innerWidth * scale),
      textureHeight: Math.round(window.innerHeight * scale),
      clipBias: 0.02,
      multisample: 0,
    });
    r.position.copy(road.position);
    r.rotation.copy(road.rotation);
    const hide = r.material as THREE.ShaderMaterial;
    hide.colorWrite = false;
    hide.depthWrite = false;
    r.renderOrder = -1;
    const render = r.onBeforeRender.bind(r);
    r.onBeforeRender = (...args) => {
      if (!this.reflectOn) return;
      // Falling snow and spray right in front of the camera mirror as big blurry blobs.
      const hidden: THREE.Object3D[] = [];
      this.scene.traverse((o) => {
        if ((o as THREE.Points).isPoints && o.visible) hidden.push(o);
      });
      for (const o of hidden) o.visible = false;
      road.visible = false;
      render(...args);
      road.visible = true;
      for (const o of hidden) o.visible = true;
    };
    this.scene.add(r);
    const mat = road.material as THREE.MeshStandardMaterial;
    const uniforms = {
      tReflect: { value: r.getRenderTarget().texture },
      uReflMatrix: hide.uniforms.textureMatrix,
      uReflOn: { value: 1 },
    };
    this.reflectUniform = uniforms.uReflOn;
    const prev = mat.onBeforeCompile.bind(mat);
    mat.onBeforeCompile = (shader, gl) => {
      prev(shader, gl);
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nuniform mat4 uReflMatrix;\nvarying vec4 vReflUv;")
        .replace(
          "#include <project_vertex>",
          // The mirror lookup must use the bent spot of the road, or reflections slide off what they mirror.
          WARP.a === 0
            ? "#include <project_vertex>\nvReflUv = uReflMatrix * vec4(position, 1.0);"
            : "#include <project_vertex>\n{ vec4 lw = modelMatrix * vec4(position, 1.0); lw.xz += cityWarp(lw.xz); vReflUv = uReflMatrix * (inverse(modelMatrix) * lw); }",
        );
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform sampler2D tReflect;\nuniform float uReflOn;\nvarying vec4 vReflUv;")
        .replace(
          "#include <opaque_fragment>",
          `if (uReflOn > 0.5) {
    // Wet where the asphalt is smooth; puddles where it is smoothest.
    float wet = smoothstep(0.75, 0.35, roughnessFactor);
    float puddle = smoothstep(0.42, 0.22, roughnessFactor);
    vec3 v = normalize(vViewPosition);
    float fres = pow(1.0 - clamp(abs(dot(normalize(normal), v)), 0.0, 1.0), 4.0);
    vec2 ripple = (diffuseColor.rg - 0.35) * mix(0.04, 0.008, puddle);
    vec4 uv = vReflUv;
    uv.xy += ripple * uv.w;
    vec3 refl = texture2DProj(tReflect, uv).rgb;
    float k = clamp(mix(0.06, 0.5, fres) * wet + puddle * 0.4, 0.0, 0.8);
    outgoingLight = mix(outgoingLight, refl, k * 0.85) + refl * k * 0.25;
  }
#include <opaque_fragment>`,
        );
    };
    mat.needsUpdate = true;
    return r;
  }
  private reflectOn = true;
  private reflectUniform: { value: number } = { value: 1 };
  private snapCam = false;
  /** Which camera: "chase" behind the car (default) or "top", the high three-quarter view. */
  view: "chase" | "top" = new URLSearchParams(location.search).get("cam") === "top" ? "top" : "chase";
  toggleView() {
    this.view = this.view === "chase" ? "top" : "chase";
    this.snapCam = true;
    return this.view;
  }
  private lastFwd = 0;
  private time = 0;

  constructor(canvas: HTMLCanvasElement, city: City, mobile = false) {
    this.mobile = mobile;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !mobile, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, mobile ? 1.5 : 1.75));
    // AgX: a film-like curve that keeps colour in bright lights instead of
    // clipping them to white, and rolls off highlights softly.
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.4;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Drawn once a frame, not again for the road mirror.
    this.renderer.shadowMap.autoUpdate = false;
    installHeightFog();
    installCityWarp();
    (window as unknown as { __warp: typeof warpStats }).__warp = warpStats;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    // The chase camera sees down the street to the horizon: fade the far city into a
    // night haze the same colour as the sky, so there is no hard edge.
    this.scene.background = new THREE.Color(0x1c1a1d);
    this.scene.fog = new THREE.FogExp2(0x1c1a1d, 0.011);
    this.sky = skyDome();
    this.scene.add(this.sky);
    this.camera = new THREE.PerspectiveCamera(46, 1, 1, 1500);

    // Cold moonlight from above, a warm bounce from the street lights below.
    this.scene.add(new THREE.HemisphereLight(0x6c7a96, 0x3a2a1c, 0.8));
    // The moon casts the shadows: a box of shadow map that follows the car.
    const moon = new THREE.DirectionalLight(0xbfd0ff, 0.9);
    moon.position.set(-200, 400, -150);
    moon.castShadow = true;
    moon.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
    const sc = moon.shadow.camera;
    sc.left = -70;
    sc.right = 70;
    sc.top = 70;
    sc.bottom = -70;
    sc.near = 10;
    sc.far = 900;
    moon.shadow.bias = -0.0006;
    moon.shadow.normalBias = 0.04;
    moon.shadow.radius = 2.5;
    this.scene.add(moon, moon.target);
    this.moon = moon;
    // A soft fill from the camera's side so the walls that face the player are not black.
    const fill = new THREE.DirectionalLight(0x9aa6c0, 0.4);
    fill.position.set(60, 120, 400);
    this.scene.add(fill);

    this.scene.environment = nightEnvironment(this.renderer);
    this.scene.environmentIntensity = 0.6;

    this.simCity = city;
    this.road = makeRoad(city.seed);
    pbrify(this.road, { cast: false });
    this.scene.add(this.road);
    this.reflector = this.wetRoad(mobile);
    prepareWarped(this.road, 10);
    // Real sodium lights at the lamps nearest the car, so the wet road shows their shine.
    for (let i = 0; i < 4; i++) {
      const l = new THREE.PointLight(0xffa850, 0, 22, 1.8);
      this.lampLights.push(l);
      this.scene.add(l);
    }
    // The falling snow follows the camera; walkers and steam come with each chunk.
    this.life = new Life({ walks: [], vents: [], chimneys: [] }, city.seed + 5, mobile ? 0.6 : 1, true);
    this.scene.add(this.life.group);
    this.scene.add(this.debris.group);
    this.streamChunks(city.spawn.x, city.spawn.z, Infinity);

    loadCarModels();
    this.player = makeCar("player");
    this.playerAlt = makeCar("alt");
    this.playerAlt.group.visible = false;
    this.scene.add(this.player.group, this.playerAlt.group);
    loadPeds();
    this.person = makePerson();
    this.person.group.visible = false;
    this.scene.add(this.person.group);
    this.headlight = new THREE.SpotLight(0xfff1d0, 24, 40, 0.34, 0.8, 1.6);
    this.scene.add(this.headlight, this.headlight.target);

    this.jobMarker = this.makeBeacon(0xffb020);
    this.scene.add(this.jobMarker);
    // Safehouse beacons: a pool that moves to the safehouses nearest the car.
    for (let k = 0; k < 12; k++) {
      const m = this.makeBeacon(0x3ee07a);
      this.safeMarkers.push(m);
      this.scene.add(m);
    }

    this.heliBeam = new THREE.Mesh(
      new THREE.CircleGeometry(36, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: radial("rgba(235,245,255,0.95)", "rgba(235,245,255,0)"), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.heliBeam.visible = false;
    this.scene.add(this.heliBeam);
    this.heliBody = new THREE.Group();
    const hullMat = new THREE.MeshStandardMaterial({ color: 0x20242c, metalness: 0.6, roughness: 0.4 });
    const hull = new THREE.Mesh(new THREE.CapsuleGeometry(1.2, 4, 4, 10).rotateZ(Math.PI / 2), hullMat);
    const tailBoom = new THREE.Mesh(new THREE.BoxGeometry(5, 0.4, 0.4), hullMat);
    tailBoom.position.set(-4.5, 0.4, 0);
    const rotor = new THREE.Mesh(new THREE.BoxGeometry(13, 0.08, 0.5), new THREE.MeshStandardMaterial({ color: 0x0a0a0a }));
    rotor.position.y = 1.5;
    rotor.name = "rotor";
    this.heliBody.add(hull, tailBoom, rotor);
    this.heliBody.visible = false;
    // The searchlight cone: tip at the helicopter, open end on the ground.
    this.heliCone = new THREE.Mesh(
      new THREE.ConeGeometry(14, 1, 24, 1, true).translate(0, -0.5, 0),
      new THREE.MeshBasicMaterial({ color: 0xdfe9ff, transparent: true, opacity: 0.07, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.heliCone.visible = false;
    this.scene.add(this.heliBody, this.heliCone);

    // The film pipeline: the scene in high range with its depth, then ambient
    // occlusion and temporal anti-aliasing, motion blur, bloom on the bright
    // parts only, filmic tone mapping, the colour grade and, at the lowest
    // quality, a cheap edge smoother instead of TAA.
    this.composer = new EffectComposer(this.renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }));
    this.scenePass = new ScenePass(this.scene, this.camera, this.frame);
    this.taa = new TAAPass(this.frame);
    this.blur = new MotionBlurPass(this.frame);
    // The plain way of drawing, kept for devices that cannot run the film pipeline.
    this.plainPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.plainPass);
    this.composer.addPass(this.scenePass);
    this.composer.addPass(this.taa);
    this.composer.addPass(this.blur);
    // On by default (V found it smooth on Dec 23). ?film=0, or a build made with
    // VITE_FILM_DEFAULT=0, keeps the plain pipeline; it also falls back by itself.
    const q = location.search;
    const want = /[?&]film=1/.test(q) || (import.meta.env.VITE_FILM_DEFAULT !== "0" && !/[?&]film=0/.test(q));
    this.film = want && filmSupported(this.renderer);
    // Bloom reads the high-range picture, so only what is brighter than white glows.
    this.bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.3, 0.55, 1.15);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.grade);
    // TAA smooths edges at the higher levels; at the lowest, a cheap screen pass does.
    this.fxaa = new ShaderPass(FXAAShader);
    this.fxaa.enabled = false;
    this.composer.addPass(this.fxaa);

    // Tyre marks, snow spray and crash sparks.
    this.skids = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(0.9, 0.35).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x050608, transparent: true, opacity: 0.45, depthWrite: false }),
      SKIDS,
    );
    this.skids.count = 0;
    this.skids.frustumCulled = false;
    this.spray = new Particles(SPRAY, 0xeef3fb, 60);
    this.sparks = new Particles(SPARKS, 0xffb040, 24, true);
    this.scene.add(this.skids, this.spray.points, this.sparks.points, this.impact.group);
    this.setLevel(mobile ? 1 : 2);
  }

  private mobile: boolean;
  private frame = new Frame();
  private scenePass: ScenePass;
  private taa: TAAPass;
  private blur: MotionBlurPass;
  private lastCam = new THREE.Vector3();
  private lastCar: THREE.Vector3 | null = null;
  private impact = new Impact();
  private plainPass: RenderPass;
  /** False when the film pipeline is off: unsupported, turned off by ?film=0, or found broken. */
  private film = true;
  private filmChecks = 0;
  private brokenFrames?: number;
  private moon!: THREE.DirectionalLight;
  private grade: ShaderPass;
  private fxaa: ShaderPass;
  private level = 2;
  private skids: THREE.InstancedMesh;
  private skidNext = 0;
  private skidDist = 0;
  private spray: Particles;
  private sprayVel = new Float32Array(SPRAY * 3);
  private sprayLife = new Float32Array(SPRAY);
  private sprayNext = 0;
  private sparks: Particles;
  private sparkVel = new Float32Array(SPARKS * 3);
  private sparkLife = new Float32Array(SPARKS);
  private shake = 0;
  /** Street furniture that cars knocked down, falling and lying in the road. */
  readonly debris = new Debris();

  /** A car knocked a lamp, sign or bin over. */
  knock(id: string, vx: number, vz: number, how: "fall" | "fly") {
    this.debris.knock(id, vx, vz, how);
  }

  /** People knocked down since the game last asked. */
  private pedHits: PedHit[] = [];

  /** The people cars hit since the last call. */
  takePedHits(): PedHit[] {
    return this.pedHits.splice(0);
  }
  private tmpM = new THREE.Matrix4();
  private tmpQ = new THREE.Quaternion();

  /** Drop the picture quality a step to keep the frame rate up on weaker devices. */
  setLevel(level: number) {
    this.level = Math.max(0, Math.min(2, level));
    // The colour grade is one cheap pass and carries most of the gritty, filmic look, so it stays on at every level.
    this.grade.enabled = true;
    this.bloom.enabled = this.level >= 1;
    // Subtle: only real light sources glow, and from behind the car a strong
    // glow turned the headlights into one white blob.
    this.bloom.strength = this.level >= 2 ? 0.3 : 0.24;
    // Film pipeline by level. 2: everything. 1: no ambient occlusion, smaller
    // shadows. 0: no shadows, no TAA (a cheap edge pass instead), no blur.
    this.plainPass.enabled = !this.film;
    this.scenePass.enabled = this.film;
    this.taa.enabled = this.film;
    this.scenePass.taa = this.level >= 1;
    this.taa.enabledTAA = this.level >= 1;
    this.taa.ao = this.level >= 2 ? 0.55 : 0;
    this.fxaa.enabled = this.level === 0 || !this.film;
    this.blur.enabled = this.film && this.level >= 1;
    // Shadows draw the city a second time, so only the film pipeline at full quality has them.
    const shadows = this.film && this.level >= 2;
    this.moon.castShadow = shadows;
    this.renderer.shadowMap.enabled = shadows;
    const sm = this.level >= 2 && !this.mobile ? 2048 : 1024;
    if (this.moon.shadow.mapSize.x !== sm) {
      this.moon.shadow.mapSize.set(sm, sm);
      this.moon.shadow.map?.dispose();
      this.moon.shadow.map = null;
    }
    setDetail(this.film && this.level >= 1);
    this.frame.reset = true;
    // The road mirror renders the city a second time, so it goes first when frames run slow.
    this.reflectOn = this.level >= 1;
    this.reflectUniform.value = this.reflectOn ? 1 : 0;
    const ratio = this.level >= 2 ? Math.min(window.devicePixelRatio, this.mobile ? 1.5 : 1.75) : this.level === 1 ? Math.min(window.devicePixelRatio, 1.25) : 1;
    if (Math.abs(this.renderer.getPixelRatio() - ratio) > 0.01) {
      this.renderer.setPixelRatio(ratio);
      this.resize(window.innerWidth, window.innerHeight);
    }
  }

  get quality(): number {
    return this.level;
  }

  /**
   * A hard hit: sparks, glass and smoke fly, the light flashes, the camera
   * kicks and shakes, and the screen punches. Returns the hit-stop in seconds.
   */
  crash(speed: number, at: { x: number; z: number }, dir: { x: number; z: number } = { x: 0, z: 1 }): number {
    this.shake = Math.min(1.6, this.shake + speed / 16);
    const stop = this.impact.crash(speed, at, dir);
    const n = Math.min(90, Math.round(speed * 4));
    for (let k = 0; k < n; k++) {
      const i = Math.floor(Math.random() * SPARKS);
      this.sparks.pos.set([at.x, 0.8, at.z], i * 3);
      const a = Math.random() * Math.PI * 2;
      const v = 4 + Math.random() * 10;
      this.sparkVel.set([Math.cos(a) * v, 3 + Math.random() * 6, Math.sin(a) * v], i * 3);
      this.sparkLife[i] = 0.4 + Math.random() * 0.5;
      this.sparks.size[i] = 0.25;
    }
    return stop;
  }

  private effects(game: Game, dt: number) {
    const p = game.player;
    const fx = Math.cos(p.heading);
    const fz = Math.sin(p.heading);
    const side = -p.vel.x * fz + p.vel.z * fx;
    const speed = Math.hypot(p.vel.x, p.vel.z);
    const sliding = Math.abs(side) > 3.2 && speed > 6;
    // Tyre marks every half metre while sliding.
    this.skidDist += speed * dt;
    if (sliding && this.skidDist > 0.5) {
      this.skidDist = 0;
      for (const s of [-0.8, 0.8]) {
        const x = p.pos.x - fx * 1.4 - fz * s;
        const z = p.pos.z - fz * 1.4 + fx * s;
        this.tmpQ.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -p.heading);
        this.tmpM.compose(new THREE.Vector3(x, 0.04, z), this.tmpQ, new THREE.Vector3(1, 1, 1));
        this.skids.setMatrixAt(this.skidNext, this.tmpM);
        this.skidNext = (this.skidNext + 1) % SKIDS;
        this.skids.count = Math.min(SKIDS, this.skids.count + 1);
      }
      this.skids.instanceMatrix.needsUpdate = true;
    }
    // Snow kicked up behind the rear wheels.
    const emit = sliding ? 6 : speed > 12 ? 2 : 0;
    for (let k = 0; k < emit; k++) {
      const i = this.sprayNext;
      this.sprayNext = (this.sprayNext + 1) % SPRAY;
      const s = (Math.random() - 0.5) * 1.8;
      this.spray.pos.set([p.pos.x - fx * 2.2 - fz * s, 0.4, p.pos.z - fz * 2.2 + fx * s], i * 3);
      this.sprayVel.set([-fx * 3 + (Math.random() - 0.5) * 3, 1.5 + Math.random() * 2, -fz * 3 + (Math.random() - 0.5) * 3], i * 3);
      this.sprayLife[i] = 0.8;
    }
    for (let i = 0; i < SPRAY; i++) {
      if (this.sprayLife[i] <= 0) {
        this.spray.alpha[i] = 0;
        continue;
      }
      this.sprayLife[i] -= dt;
      for (let a = 0; a < 3; a++) this.spray.pos[i * 3 + a] += this.sprayVel[i * 3 + a] * dt;
      this.sprayVel[i * 3 + 1] -= 6 * dt;
      const t = this.sprayLife[i] / 0.8;
      this.spray.alpha[i] = 0.2 * t;
      this.spray.size[i] = 0.15 + (1 - t) * 0.4;
    }
    this.spray.flush();
    for (let i = 0; i < SPARKS; i++) {
      if (this.sparkLife[i] <= 0) {
        this.sparks.alpha[i] = 0;
        continue;
      }
      this.sparkLife[i] -= dt;
      for (let a = 0; a < 3; a++) this.sparks.pos[i * 3 + a] += this.sparkVel[i * 3 + a] * dt;
      this.sparkVel[i * 3 + 1] -= 18 * dt;
      if (this.sparks.pos[i * 3 + 1] < 0.1) {
        this.sparks.pos[i * 3 + 1] = 0.1;
        this.sparkVel[i * 3 + 1] *= -0.4;
      }
      this.sparks.alpha[i] = Math.min(1, this.sparkLife[i] * 3);
    }
    this.sparks.flush();
    this.shake = Math.max(0, this.shake - dt * 2.5);
    const sp = Math.hypot(p.vel.x, p.vel.z);
    this.impact.update(dt, game.onFoot ? null : { x: p.pos.x, z: p.pos.z, heading: p.heading, damage: p.damage, speed: sp });
    this.grade.uniforms.uPunch.value = this.impact.punch;
  }

  private makeBeacon(color: number): THREE.Group {
    const g = new THREE.Group();
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(5.5, 7, 48),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, toneMapped: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.35;
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(1.4, 3, 80, 20, 1, true),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    );
    beam.position.y = 40;
    g.add(ring, beam);
    return g;
  }

  resize(w: number, h: number) {
    this.renderer.setSize(w, h, false);
    const rs = (this.mobile ? 0.45 : 0.5) * Math.min(1.25, this.renderer.getPixelRatio());
    this.reflector.getRenderTarget().setSize(Math.max(64, Math.round(w * rs)), Math.max(64, Math.round(h * rs)));
    this.composer.setSize(w, h);
    const pr = this.renderer.getPixelRatio();
    this.fxaa.uniforms.resolution.value.set(1 / (w * pr), 1 / (h * pr));
    this.bloom.resolution.set(w / 2, h / 2);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const px = (h * this.renderer.getPixelRatio()) / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    this.pointScale = px;
    this.life.setScale(px);
    for (const ch of this.chunks.values()) ch.life.setScale(px);
    this.spray.mat.uniforms.uScale.value = px;
    this.sparks.mat.uniforms.uScale.value = px;
    this.impact.setScale(px);
  }

  private syncCar(map: Map<number, CarMesh>, id: number, look: CarLook, color: number | undefined, pos: { x: number; z: number }, heading: number, braking: boolean, phase: number, car?: CarState) {
    let mesh = map.get(id);
    if (!mesh) {
      mesh = makeCar(look, color);
      map.set(id, mesh);
      this.scene.add(mesh.group);
    }
    const w = toWorld(pos);
    mesh.group.position.set(w.x, car?.y ?? 0, w.z);
    mesh.group.rotation.y = -heading;
    // In the air the nose follows the arc.
    // Nose follows a ramp or the arc of a jump.
    mesh.group.rotation.z = car?.pitch ?? 0;
    applyModel(mesh);
    if (car) this.swingDoors(mesh, car);
    unwarp(mesh.group);
    flashCar(mesh, this.time, phase, braking);
  }

  /** Put the AI-made people on the walkers nearest the camera's focus. */
  private syncPeds(dt: number) {
    if (!pedsReady()) return;
    const POOL = this.mobile ? 6 : 14;
    while (this.pedPool.length < POOL) {
      const ped = makePed(this.pedPool.length);
      if (!ped) break;
      this.pedPool.push(ped);
      this.scene.add(ped.group);
    }
    const f = this.camTarget;
    const near: Array<{ life: Life; i: number; w: Walker; d: number }> = [];
    for (const ch of this.chunks.values()) {
      ch.life.hidden.clear();
      ch.life.walkers.forEach((w, i) => {
        if (w.rag) return;
        const d = (w.x - f.x) ** 2 + (w.z - f.z) ** 2;
        if (d < 45 * 45) near.push({ life: ch.life, i, w, d });
      });
    }
    near.sort((a, b) => a.d - b.d);
    this.pedPool.forEach((ped, k) => {
      const n = near[k];
      ped.group.visible = !!n;
      if (!n) return;
      n.life.hidden.add(n.i);
      ped.group.position.set(n.w.x, 0.3, n.w.z);
      ped.group.rotation.y = n.w.yaw;
      ped.group.scale.setScalar(n.w.height);
      animatePed(ped, n.w.moving ? n.w.speed : 0, dt);
    });
  }

  private prune(map: Map<number, CarMesh>, live: Set<number>) {
    for (const [id, mesh] of map) {
      if (!live.has(id)) {
        this.scene.remove(mesh.group);
        map.delete(id);
      }
    }
  }

  private syncRoadblocks(game: Game) {
    const live = new Set<string>();
    for (const r of game.roadblocks) {
      const key = `${r.node.i},${r.node.j}`;
      live.add(key);
      let g = this.roadblocks.get(key);
      if (!g) {
        g = new THREE.Group();
        const w = r.rect.maxX - r.rect.minX;
        const cx = (r.rect.minX + r.rect.maxX) / 2;
        const cz = (r.rect.minZ + r.rect.maxZ) / 2;
        const stripes = [
          new THREE.MeshStandardMaterial({ color: 0xff6a00, emissive: 0x602000 }),
          new THREE.MeshStandardMaterial({ color: 0xf5f5f5, emissive: 0x202020 }),
        ];
        for (let s = 0; s < 6; s++) {
          for (const side of [-1, 1]) {
            const bar = new THREE.Mesh(new THREE.BoxGeometry(w / 6, 0.9, 0.5), stripes[s % 2]);
            bar.position.set(r.rect.minX + (s + 0.5) * (w / 6), 0.9, cz + side * (w / 2));
            const bar2 = bar.clone();
            bar2.rotation.y = Math.PI / 2;
            bar2.position.set(cx + side * (w / 2), 0.9, r.rect.minZ + (s + 0.5) * (w / 6));
            g.add(bar, bar2);
          }
        }
        const cars: CarMesh[] = [];
        for (const [dx, dz, h] of [[-2.5, -1.5, 0.6], [2.5, 1.5, 2.2]]) {
          const car = makeCar("police");
          car.group.position.set(cx + dx, 0, cz + dz);
          car.group.rotation.y = h;
          g.add(car.group);
          cars.push(car);
        }
        g.userData.cars = cars;
        this.roadblocks.set(key, g);
        this.scene.add(g);
      }
      (g.userData.cars as CarMesh[]).forEach((c, k) => (applyModel(c), flashCar(c, this.time, k * 2, false)));
    }
    for (const [key, g] of this.roadblocks) {
      if (!live.has(key)) {
        this.scene.remove(g);
        this.roadblocks.delete(key);
      }
    }
  }

  render(game: Game, dt: number) {
    this.time += dt;
    this.gameTime = game.time;
    this.syncCrew(game, dt);
    const p = game.player;
    const speed = Math.hypot(p.vel.x, p.vel.z);

    // The car the player drives, or left standing when on foot.
    const look = game.ride.look;
    let active: CarMesh | null = null;
    if (!game.onFoot) {
      if (look === "player") active = this.player;
      else if (look === "alt") active = this.playerAlt;
      else {
        const key = `${look}:${game.ride.color ?? ""}`;
        if (key !== this.stolenKey) {
          if (this.stolen) this.scene.remove(this.stolen.group);
          this.stolen = makeCar(TRAFFIC_LOOK[look], look === "sedan" ? game.ride.color : undefined);
          this.stolenKey = key;
          this.scene.add(this.stolen.group);
        }
        active = this.stolen;
      }
    }
    for (const m of [this.player, this.playerAlt, this.stolen]) if (m) m.group.visible = m === active;
    // The car under the camera goes in the TAA and blur mask; models load late, so tag every frame.
    if (active) active.group.traverse((o) => o.layers.enable(CAR_LAYER));
    const pw = toWorld(p.pos);
    if (active && this.lastCar) this.frame.carDelta.set(pw.x - this.lastCar.x, 0, pw.z - this.lastCar.z);
    else this.frame.carDelta.set(0, 0, 0);
    if (active) (this.lastCar ??= new THREE.Vector3()).set(pw.x, 0, pw.z);
    else this.lastCar = null;
    // The moon's shadow box follows the car, moved in whole shadow-map texels so its edges do not crawl.
    {
      const texel = 140 / this.moon.shadow.mapSize.x;
      const cx = Math.round(pw.x / texel) * texel;
      const cz = Math.round(pw.z / texel) * texel;
      this.moon.target.position.set(cx, 0, cz);
      this.moon.position.set(cx - 200, 400, cz - 150);
      this.moon.target.updateMatrixWorld();
      if (this.renderer.shadowMap.enabled) this.renderer.shadowMap.needsUpdate = true;
    }
    const v = game.vehicle;
    const fx = Math.cos(v.heading);
    const fz = Math.sin(v.heading);
    if (active) {
      active.group.position.set(pw.x, p.y ?? 0, pw.z);
      active.group.rotation.z = p.pitch ?? 0;
      active.group.rotation.y = -p.heading;
      const fwd = p.vel.x * fx + p.vel.z * fz;
      applyModel(active);
      this.swingDoors(active, p);
      unwarp(active.group);
      flashCar(active, this.time, 0, fwd < this.lastFwd - 0.05 || Math.abs(fwd) < 0.5);
      this.lastFwd = fwd;
    }
    // Headlights stay on the car, driven or not.
    const vw = toWorld(v.pos);
    const vy = v.y ?? 0;
    this.headlight.position.set(vw.x + fx * 2, vy + 1.4, vw.z + fz * 2);
    this.headlight.target.position.set(vw.x + fx * 25, vy, vw.z + fz * 25);
    if (!this.playerPed && pedsReady()) {
      this.playerPed = makePed(0);
      if (this.playerPed) this.scene.add(this.playerPed.group);
    }
    const body = this.playerPed ? this.playerPed.group : this.person.group;
    this.person.group.visible = game.onFoot && !this.playerPed;
    if (this.playerPed) this.playerPed.group.visible = game.onFoot;
    if (game.onFoot) {
      // The models face +z; heading 0 points along +x.
      body.position.set(p.pos.x, 0.3, p.pos.z);
      body.rotation.y = Math.PI / 2 - gridHeading(p.pos, p.heading);
      if (this.playerPed) animatePed(this.playerPed, speed, dt);
      else posePerson(this.person, speed, dt);
    }
    const liveParked = new Set<number>();
    for (const pc of game.parked) {
      liveParked.add(pc.id);
      const pl: CarLook = pc.look === "player" ? "player" : pc.look === "alt" ? "alt" : TRAFFIC_LOOK[pc.look];
      this.syncCar(this.parked, pc.id, pl, pc.look === "sedan" ? pc.color : undefined, pc.car.pos, pc.car.heading, false, pc.id, pc.car);
    }
    this.prune(this.parked, liveParked);

    // Police and city traffic.
    const livePolice = new Set<number>();
    for (const u of game.units) {
      livePolice.add(u.id);
      this.syncCar(this.police, u.id, "police", undefined, u.car.pos, u.car.heading, false, u.id * 1.7, u.car);
    }
    this.prune(this.police, livePolice);
    const liveTraffic = new Set<number>();
    for (const t of game.traffic.cars) {
      liveTraffic.add(t.id);
      this.syncCar(this.traffic, t.id, TRAFFIC_LOOK[t.kind], t.kind === "sedan" ? t.color : undefined, t.car.pos, t.car.heading, t.braking, t.id, t.car);
    }
    this.prune(this.traffic, liveTraffic);
    this.syncRoadblocks(game);

    // Markers.
    this.jobMarker.visible = !!game.job && (game.phase === "drive" || game.phase === "robbing");
    if (game.job) this.jobMarker.position.set(game.job.pos.x, 0, game.job.pos.z);
    const pulse = 1 + Math.sin(this.time * 4) * 0.08;
    this.jobMarker.children[0].scale.set(pulse, pulse, pulse);
    const safes = [...this.simCity.safehouses].sort((a, b) => Math.hypot(a.x - p.pos.x, a.z - p.pos.z) - Math.hypot(b.x - p.pos.x, b.z - p.pos.z));
    for (const [k, m] of this.safeMarkers.entries()) {
      const sh = safes[k];
      if (sh) m.position.set(sh.x, 0, sh.z);
      m.visible = game.phase === "escape" && !!sh;
      const open = game.heat === 0;
      (m.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = open ? 0.95 : 0.25;
      (m.children[1] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = open ? 0.22 : 0.04;
    }

    // Helicopter and its searchlight.
    const heli = game.heli;
    this.heliBeam.visible = this.heliBody.visible = this.heliCone.visible = !!heli;
    if (heli) {
      const top = new THREE.Vector3(heli.pos.x - 10, 40, heli.pos.z - 14);
      const spot = new THREE.Vector3(heli.pos.x, 0, heli.pos.z);
      this.heliBeam.position.set(spot.x, 0.4, spot.z);
      this.heliBody.position.copy(top);
      this.heliBody.rotation.y = Math.sin(this.time * 0.5) * 0.3;
      this.heliBody.getObjectByName("rotor")!.rotation.y += dt * 30;
      const len = top.distanceTo(spot);
      this.heliCone.position.copy(top);
      this.heliCone.scale.set(1, len, 1);
      this.heliCone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), spot.clone().sub(top).normalize());
    }

    // Camera. "chase": low and behind the car, turning with it, so the street and the
    // building fronts fill the picture instead of roof tops. "top": the older high view.
    const narrow = this.camera.aspect < 1 ? Math.min(1.7, Math.pow(1 / this.camera.aspect, 0.65)) : 1;
    const k = 1 - Math.exp(-dt * 3.5);
    let desired: THREE.Vector3;
    let target: THREE.Vector3;
    if (this.view === "chase") {
      // Follow the way the car points; when it moves fast, lean towards where it goes.
      // On foot the player turns the view themselves, so the camera keeps their yaw.
      let yaw = game.onFoot ? game.lookYaw : p.heading;
      if (!game.onFoot && speed > 4) {
        const vy = Math.atan2(p.vel.z, p.vel.x);
        const d = Math.atan2(Math.sin(vy - yaw), Math.cos(vy - yaw));
        if (Math.abs(d) < Math.PI / 2) yaw += d * 0.5;
      }
      const dy = Math.atan2(Math.sin(yaw - this.camYaw), Math.cos(yaw - this.camYaw));
      this.camYaw += dy * (1 - Math.exp(-dt * (game.onFoot ? 18 : 3)));
      const cx = Math.cos(this.camYaw);
      const cz = Math.sin(this.camYaw);
      // On foot the camera comes in close behind the person's shoulder.
      const foot = game.onFoot;
      const back = foot ? 5.2 * narrow : (13 + speed * 0.22) * narrow;
      const up = foot ? 2.7 * Math.sqrt(narrow) : (7.5 + speed * 0.1) * Math.sqrt(narrow);
      const ahead = foot ? 3 : 7 + speed * 0.35;
      // Up on a raised road the camera rides up with the car.
      const py = p.y ?? 0;
      target = new THREE.Vector3(pw.x + cx * ahead, (foot ? 1.5 : 1.2) + py, pw.z + cz * ahead);
      desired = new THREE.Vector3(pw.x - cx * back, up + py, pw.z - cz * back);
    } else {
      const look = 0.45 + Math.min(1, speed / 30) * 0.35;
      target = new THREE.Vector3(pw.x + p.vel.x * look, 0, pw.z + p.vel.z * look);
      const height = (26 + speed * 0.42) * narrow;
      desired = new THREE.Vector3(target.x, height, target.z + height * 0.95);
    }
    if (this.camPos.lengthSq() === 0 || this.snapCam) {
      this.camYaw = game.onFoot ? game.lookYaw : p.heading;
      this.camPos.copy(desired);
      this.camTarget.copy(target);
      this.snapCam = false;
    }
    const tight = game.onFoot ? 2.4 : 1;
    this.camPos.lerp(desired, this.view === "chase" ? 1 - Math.exp(-dt * 6 * tight) : k);
    this.camTarget.lerp(target, this.view === "chase" ? 1 - Math.exp(-dt * 8 * tight) : k);
    this.camera.position.copy(this.camPos);
    if (this.shake > 0) {
      const a = this.shake * this.shake;
      this.camera.position.x += (Math.random() - 0.5) * a * 1.6;
      this.camera.position.y += (Math.random() - 0.5) * a * 0.8;
      this.camera.position.z += (Math.random() - 0.5) * a * 1.6;
    }
    this.camera.position.add(this.impact.kick);
    this.camera.lookAt(this.camTarget);
    this.sky.position.copy(this.camera.position);
    const fov = (this.view === "chase" ? 58 : 50) + Math.min(10, speed * 0.2) + this.impact.fovKick;
    if (Math.abs(fov - this.camera.fov) > 0.05) {
      this.camera.fov = fov;
      this.camera.far = this.view === "chase" ? 320 : 1500;
      this.camera.updateProjectionMatrix();
    }

    // Move the real lamp lights to the four lamps nearest the car.
    const near = [...this.chunks.values()]
      .flatMap((ch) => ch.world.lamps.filter((_, k) => !isDown(ch.world.lampIds[k])))
      .map((l) => ({ l, d: (l.x - p.pos.x) ** 2 + (l.z - p.pos.z) ** 2 }))
      .sort((a, b) => a.d - b.d);
    this.lampLights.forEach((light, i) => {
      const n = near[i];
      const lw = toWorld(n.l);
      light.position.set(lw.x, n.l.y - 0.4, lw.z);
      light.intensity = this.level >= 1 ? 70 : 0;
    });

    // Fade the walls that stand between the camera and the car.
    // The cutaway works on the unbent positions, so give it the camera's grid spot.
    cutaway.uFocus.value.set(p.pos.x, 0, p.pos.z);
    const cg = toGrid({ x: this.camPos.x, z: this.camPos.z });
    cutaway.uCam.value.set(cg.x, this.camPos.y, cg.z);

    // The endless city: keep the chunks around the car drawn, one new one a frame.
    this.streamChunks(p.pos.x, p.pos.z, 1);
    const tile = ROAD_TILE;
    this.road.position.set(Math.round(p.pos.x / tile) * tile, 0, Math.round(p.pos.z / tile) * tile);
    this.reflector.position.copy(this.road.position);
    // Every moving car can knock a person flying.
    const movers: Mover[] = [];
    // A car up on a raised road (or in the air) passes over the people below.
    const add = (c: { pos: { x: number; z: number }; vel: { x: number; z: number }; heading: number; y?: number }, player = false) =>
      (c.y ?? 0) > 2 ? 0 : movers.push({ x: c.pos.x, z: c.pos.z, vx: c.vel.x, vz: c.vel.z, heading: c.heading, player });
    if (!game.onFoot) add(p, true);
    for (const t of game.traffic.cars) add(t.car);
    for (const u of game.units) add(u.car);
    for (const ch of this.chunks.values()) {
      ch.world.update(this.time);
      this.pedHits.push(...ch.life.update(dt, this.time, { x: p.pos.x, z: p.pos.z, speed: game.onFoot ? 0 : speed }, this.camTarget, movers));
    }
    this.pedHits.push(...this.life.update(dt, this.time, { x: p.pos.x, z: p.pos.z, speed: game.onFoot ? 0 : speed }, this.camTarget, movers));
    this.syncPeds(dt);
    this.debris.update(dt);

    this.effects(game, dt);
    this.grade.uniforms.uTime.value = this.time % 10;
    // Roadworks beacons blink.
    beaconMat.emissiveIntensity = Math.sin(this.time * 7) > 0 ? 3.5 : 0.2;
    // A jump of the camera (a new night, a respawn) leaves no useful history.
    if (this.camPos.distanceToSquared(this.lastCam) > 30 * 30) this.frame.reset = true;
    this.lastCam.copy(this.camPos);
    this.composer.render(dt);
    endFrame(this.frame);
    // Check the picture a few times early on. If the film pipeline draws
    // black or broken pixels on this device, go back to the plain way.
    if (this.film && this.filmChecks < 6 && this.time > 1.5 + this.filmChecks * 1.5) {
      this.filmChecks++;
      if (looksBroken(this.renderer, this.frame)) {
        this.brokenFrames = (this.brokenFrames ?? 0) + 1;
        if (this.brokenFrames >= 2) {
          console.warn("Night Shift: film pipeline drew a broken picture here; using the plain one.");
          this.film = false;
          this.setLevel(this.level);
        }
      }
    }
  }
}
