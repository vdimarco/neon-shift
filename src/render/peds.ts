import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";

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
}

export function makePed(kind: number): Ped | null {
  const src = sources[kind % Math.max(1, sources.length)];
  if (!src) return null;
  const group = SkeletonUtils.clone(src.scene);
  const mixer = new THREE.AnimationMixer(group);
  const action = src.clip ? mixer.clipAction(src.clip) : null;
  action?.play();
  if (action) action.time = Math.random() * (src.clip!.duration || 1);
  return { group, mixer, action, kind };
}

/** Move a ped's walk clip along at its speed; standing still holds the pose. */
export function animatePed(p: Ped, speed: number, dt: number) {
  if (!p.action) return;
  p.action.timeScale = speed > 0.2 ? speed / CLIP_SPEED : 0;
  p.mixer.update(dt);
}
