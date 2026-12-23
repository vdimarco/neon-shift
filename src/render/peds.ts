import * as THREE from "three";
import { pbrify } from "./pbr";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import { umbrellaGeometry, withRim } from "./outfits";

/**
 * AI-made people with a walk cycle (public/models/ped-*.glb). They are skinned,
 * so they cannot be instanced: a small pool stands in for the walkers nearest
 * the camera, and the built people draw everyone else. Missing files leave the
 * built people everywhere.
 */
const FILES = ["ped-parka.glb", "ped-coat.glb", "ped-elder.glb", "ped-puffer.glb"];
const HEIGHT = 1.75;
/** Walk speed, metres a second, that the clip was made for. */
const CLIP_SPEED = 1.3;

interface Source {
  scene: THREE.Object3D;
  clip: THREE.AnimationClip | null;
}

/** Kept in file order, so the player is always the same person. */
const sources: Source[] = [];
const slots: Array<Source | undefined> = [];
let asked = false;

export function loadPeds(): void {
  if (asked || typeof document === "undefined") return;
  asked = true;
  const loader = new GLTFLoader();
  FILES.forEach((file, k) => {
    const url = `${import.meta.env.BASE_URL}models/${file}`;
    const done = (g: { scene: THREE.Object3D; animations: THREE.AnimationClip[] }) => {
      slots[k] = fit(g.scene, g.animations[0] ?? null);
      sources.splice(0, sources.length, ...slots.filter((x): x is Source => !!x));
    };
    loader.load(url, done, undefined, () => loader.load(url.replace(/\.glb$/, ".gltf.json"), done, undefined, () => undefined));
  });
}

export const pedsReady = () => sources.length > 0;

/** Scale to a person's height, feet on the ground, centred. */
function fit(scene: THREE.Object3D, clip: THREE.AnimationClip | null): Source {
  const holder = new THREE.Group();
  holder.add(scene);
  scene.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  scene.scale.setScalar(HEIGHT / Math.max(0.01, size.y));
  scene.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(scene);
  const c = box.getCenter(new THREE.Vector3());
  scene.position.set(-c.x, -box.min.y, -c.z);
  scene.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (!m.isMesh) return;
    m.frustumCulled = false;
    m.castShadow = true;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      const sm = mat as THREE.MeshStandardMaterial;
      if (sm.roughness !== undefined) sm.roughness = Math.max(sm.roughness, 0.7);
    }
  });
  return { scene: holder, clip };
}

export interface Ped {
  group: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  action: THREE.AnimationAction | null;
  kind: number;
  /** Some people carry an open umbrella, held in the right hand. */
  umbrella?: THREE.Mesh;
  hand?: THREE.Object3D;
}

/** Mild colour shifts, so four AI people read as many: warmer, cooler, darker, paler. */
const TINTS = [0xffffff, 0xf2dcc8, 0xc8d4e8, 0xd8d8d0, 0xe8c8c0, 0xc8dcc8, 0xbcbcc4, 0xfff0e0];
const UMBRELLA_COLORS = [0x141416, 0x8e1c24, 0x1d3150, 0xc99a24];
let umbrellaGeo: THREE.BufferGeometry | null = null;

export function makePed(kind: number): Ped | null {
  const src = sources[kind % Math.max(1, sources.length)];
  if (!src) return null;
  const group = SkeletonUtils.clone(src.scene);
  // Each copy gets its own tinted material with a cool rim light, so a crowd of
  // the same few people does not look like clones, and dark coats still read.
  const tint = new THREE.Color(TINTS[Math.floor(kind / Math.max(1, sources.length)) % TINTS.length]);
  let hand: THREE.Object3D | undefined;
  group.traverse((o) => {
    if (o.name === "RightHand") hand = o;
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const mats = (Array.isArray(m.material) ? m.material : [m.material]).map((mat) => {
      const c = (mat as THREE.MeshStandardMaterial).clone();
      c.color.multiply(tint);
      return withRim(c, 0.28);
    });
    m.material = Array.isArray(m.material) ? mats : mats[0];
  });
  const mixer = new THREE.AnimationMixer(group);
  const action = src.clip ? mixer.clipAction(src.clip) : null;
  action?.play();
  if (action) action.time = Math.random() * (src.clip!.duration || 1);
  let umbrella: THREE.Mesh | undefined;
  if (hand && kind % 3 === 1) {
    umbrellaGeo ??= umbrellaGeometry().translate(-0.24, -1.0, -0.11);
    umbrella = new THREE.Mesh(
      umbrellaGeo,
      withRim(new THREE.MeshStandardMaterial({ color: UMBRELLA_COLORS[kind % UMBRELLA_COLORS.length], roughness: 0.5, vertexColors: true, side: THREE.DoubleSide }), 0.2),
    );
    umbrella.castShadow = true;
    group.add(umbrella);
  }
  pbrify(group, { receive: false });
  return { group, mixer, action, kind, umbrella, hand };
}

const handAt = new THREE.Vector3();

/** Move a ped's walk clip along at its speed; standing still holds the pose. */
export function animatePed(p: Ped, speed: number, dt: number) {
  if (!p.action) return;
  p.action.timeScale = speed > 0.2 ? speed / CLIP_SPEED : 0;
  p.mixer.update(dt);
  if (p.umbrella && p.hand) {
    // Keep the handle in the hand, the shaft upright over the head.
    p.group.updateMatrixWorld(true);
    p.hand.getWorldPosition(handAt);
    p.group.worldToLocal(handAt);
    p.umbrella.position.copy(handAt);
    p.umbrella.position.y = Math.max(p.umbrella.position.y, 0.95);
  }
}
