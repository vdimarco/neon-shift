import * as THREE from "three";
import { pbrify } from "./pbr";
import { loadGltf } from "./models";
import { beamTexture, radial } from "./textures";

export type CarLook = "player" | "alt" | "police" | "sedan" | "taxi" | "van" | "plow";

export interface CarMesh {
  group: THREE.Group;
  /** Brake lights brighten when the car slows. */
  tail: THREE.MeshBasicMaterial;
  /** Red and blue light bar (police) or amber beacon (plough). */
  flashA?: THREE.MeshBasicMaterial;
  flashB?: THREE.MeshBasicMaterial;
  /** Coloured glow the light bar throws on the road. */
  poolA?: THREE.Mesh;
  poolB?: THREE.Mesh;
  look?: CarLook;
  /** True once the AI-made model (if any) has replaced the built body. */
  modelled?: boolean;
  /** Body colour, for the swinging door panels. */
  color?: number;
  /** Door panels, made the first time a door opens. */
  doors?: Map<string, { hinge: THREE.Group; hole: THREE.Mesh }>;
}

const doorGlass = new THREE.MeshStandardMaterial({ color: 0x0b1018, roughness: 0.1, metalness: 0.8 });
const doorHole = new THREE.MeshBasicMaterial({ color: 0x050608 });
const doorInner = new THREE.MeshStandardMaterial({ color: 0x1a1c20, roughness: 0.8 });
const doorPanelMats = new Map<number, THREE.MeshStandardMaterial>();

/**
 * Swing a car's doors: 0 is shut, 1 is wide open. The built body has its doors
 * painted on, so an open door is a separate panel on a hinge at its front edge,
 * with a dark opening on the body behind it. Side -1 is the driver's (left).
 */
export function setDoor(c: CarMesh, side: -1 | 1, rear: boolean, amount: number) {
  const key = `${side}${rear ? "r" : "f"}`;
  let d = c.doors?.get(key);
  if (!d && amount <= 0.01) return;
  if (!d) {
    const L = c.look === "van" || c.look === "plow" ? 5.0 : 4.5;
    const W = 2.0;
    const color = c.color ?? BODY[c.look ?? "sedan"];
    let mat = doorPanelMats.get(color);
    if (!mat) doorPanelMats.set(color, (mat = new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.5 })));
    const hinge = new THREE.Group();
    const front = rear ? -L * 0.08 : L * 0.2;
    hinge.position.set(front, 0, side * (W / 2 + 0.01));
    const panel = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.62, 0.07), mat);
    panel.position.set(-0.53, 0.8, side * 0.035);
    const inner = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.58, 0.02), doorInner);
    inner.position.set(-0.53, 0.8, -side * 0.01);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.36, 0.04), doorGlass);
    glass.position.set(-0.5, 1.3, side * 0.02);
    hinge.add(panel, inner, glass);
    const hole = new THREE.Mesh(new THREE.PlaneGeometry(1.05, 1.0), doorHole);
    hole.position.set(front - 0.53, 0.98, side * (W / 2 + 0.005));
    hole.rotation.y = side > 0 ? 0 : Math.PI;
    c.group.add(hinge, hole);
    d = { hinge, hole };
    (c.doors ??= new Map()).set(key, d);
  }
  const on = amount > 0.01;
  d.hinge.visible = d.hole.visible = on;
  // Ease out, about 65 degrees at full swing, away from the body.
  const e = 1 - (1 - amount) * (1 - amount);
  d.hinge.rotation.y = side * e * 1.15;
}

/**
 * AI-made car models in public/models. Each one, once loaded, replaces the
 * built body of every car of its look; the lights, beams and shadow stay.
 * A missing file leaves the built car, so the game never waits on them.
 */
const MODEL_FILES: Partial<Record<CarLook, string>> = { player: "car-player.glb", police: "car-police.glb", taxi: "car-taxi.glb", sedan: "car-sedan.glb" };
/** Turn needed so each model's nose points along +x, found by looking at it. */
const MODEL_YAW: Partial<Record<CarLook, number>> = { player: Math.PI, police: Math.PI, taxi: Math.PI, sedan: Math.PI };
const models: Partial<Record<CarLook, THREE.Object3D>> = {};
let modelsAsked = false;

export function loadCarModels(): void {
  if (modelsAsked || typeof document === "undefined") return;
  modelsAsked = true;
  for (const [look, file] of Object.entries(MODEL_FILES) as Array<[CarLook, string]>) {
    loadGltf(`${import.meta.env.BASE_URL}models/${file}`, (scene) => {
      if (scene) models[look] = fitModel(scene, look);
    });
  }
}

/** Scale a model to car size, nose along +x, wheels on the ground, centred. */
function fitModel(scene: THREE.Object3D, look: CarLook): THREE.Object3D {
  const holder = new THREE.Group();
  holder.add(scene);
  let box = new THREE.Box3().setFromObject(scene);
  let size = box.getSize(new THREE.Vector3());
  // Lay the long side along x.
  if (size.z > size.x) scene.rotation.y = Math.PI / 2;
  scene.rotation.y += MODEL_YAW[look] ?? 0;
  scene.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(scene);
  size = box.getSize(new THREE.Vector3());
  const k = 4.7 / size.x;
  scene.scale.setScalar(k);
  scene.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(scene);
  const c = box.getCenter(new THREE.Vector3());
  scene.position.set(-c.x, -box.min.y, -c.z);
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      const sm = mat as THREE.MeshStandardMaterial;
      // Generated models come out matte; a little gloss catches the street lights.
      if (sm.roughness !== undefined) sm.roughness = Math.min(sm.roughness, 0.45);
      if (sm.metalness !== undefined) sm.metalness = Math.max(sm.metalness, 0.25);
    }
  });
  return holder;
}

/** Swap the built body for the AI-made model when it has loaded. Cheap to call every frame. */
export function applyModel(c: CarMesh): void {
  if (c.modelled || !c.look) return;
  const model = models[c.look];
  if (!model) return;
  c.group.traverse((o) => {
    if (o.userData.body) o.visible = false;
  });
  const m = model.clone();
  pbrify(m, { receive: false });
  c.group.add(m);
  c.modelled = true;
}

const shared = {
  glass: new THREE.MeshPhysicalMaterial({ color: 0x0b1018, roughness: 0.05, metalness: 0.9, clearcoat: 1, emissive: 0x05080d }),
  tyre: new THREE.MeshStandardMaterial({ color: 0x0d0d0f, roughness: 0.9 }),
  trim: new THREE.MeshStandardMaterial({ color: 0x18191c, roughness: 0.5, metalness: 0.6 }),
  head: Object.assign(new THREE.MeshBasicMaterial({ color: 0xfff3d6 }), { toneMapped: false }),
  wheel: new THREE.CylinderGeometry(0.42, 0.42, 0.32, 14).rotateX(Math.PI / 2),
  rim: new THREE.CylinderGeometry(0.24, 0.24, 0.02, 10).rotateX(Math.PI / 2),
  chrome: new THREE.MeshStandardMaterial({ color: 0xc8ccd4, roughness: 0.25, metalness: 1 }),
  shadow: radial("rgba(0,0,0,0.7)", "rgba(0,0,0,0)"),
  beam: beamTexture(),
  red: radial("rgba(255,30,50,0.85)", "rgba(255,30,50,0)"),
  blue: radial("rgba(40,90,255,0.85)", "rgba(40,90,255,0)"),
  amber: radial("rgba(255,150,20,0.8)", "rgba(255,150,20,0)"),
  tailGlow: radial("rgba(255,20,20,0.5)", "rgba(255,20,20,0)"),
};

const BODY: Record<CarLook, number> = {
  player: 0xe8752a,
  alt: 0x3f7d5c,
  police: 0xf2f4f7,
  sedan: 0x8a1f2b,
  taxi: 0xf2b705,
  van: 0xd9d9d9,
  plow: 0xe86a10,
};

function decal(tex: THREE.Texture, w: number, l: number, x: number, color = 0xffffff, opacity = 1, along = false): THREE.Mesh {
  // `along`: the texture's bottom edge sits at the car end and its top runs forward (+x).
  const geo = along ? new THREE.PlaneGeometry(w, l).rotateX(-Math.PI / 2).rotateY(-Math.PI / 2) : new THREE.PlaneGeometry(l, w).rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({ map: tex, color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  m.position.set(x, 0.06, 0);
  return m;
}

type Profile = Array<[number, number]>;
// Side views (x forward, y up) in metres.
const SEDAN_BODY: Profile = [[-2.25, 0.34], [2.25, 0.34], [2.32, 0.62], [2.24, 0.82], [1.9, 0.94], [0.8, 1.04], [-1.55, 1.04], [-2.15, 0.96], [-2.3, 0.7]];
const SEDAN_GLASS: Profile = [[0.86, 1.0], [0.05, 1.56], [-1.0, 1.56], [-1.62, 1.0]];
const SEDAN_ROOF: Profile = [[0.08, 1.54], [-1.02, 1.54], [-0.98, 1.62], [0.02, 1.62]];
const VAN_BODY: Profile = [[-2.5, 0.34], [2.5, 0.34], [2.56, 0.72], [2.42, 1.08], [2.05, 1.22], [1.55, 2.08], [1.35, 2.16], [-2.42, 2.16], [-2.52, 2.04]];
const VAN_GLASS: Profile = [[2.07, 1.26], [1.6, 2.04], [1.52, 2.04], [1.95, 1.26]];

function extrudeProfile(pts: Profile, width: number, bevel: number): THREE.BufferGeometry {
  const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
  const geo = new THREE.ExtrudeGeometry(shape, { depth: width, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 4 });
  geo.translate(0, 0, -width / 2);
  geo.computeVertexNormals();
  return geo;
}

/** A car, nose along +x, with lights that glow and a soft shadow. */
export function makeCar(look: CarLook, color?: number): CarMesh {
  return { ...makeCarBody(look, color), color };
}

function makeCarBody(look: CarLook, color?: number): CarMesh {
  const g = new THREE.Group();
  const van = look === "van";
  const plow = look === "plow";
  const L = van || plow ? 5.0 : 4.5;
  const W = 2.0;
  const bodyMat = new THREE.MeshPhysicalMaterial({ color: color ?? BODY[look], roughness: 0.35, metalness: 0.5, clearcoat: 1, clearcoatRoughness: 0.12 });

  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(L + 1.6, W + 1.4).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: shared.shadow, transparent: true, depthWrite: false }),
  );
  shadow.position.y = 0.04;
  g.add(shadow);

  // Body and glasshouse are side profiles extruded across the car's width, with rounded edges.
  const tall = van || plow;
  const body = (m: THREE.Object3D) => ((m.userData.body = true), m);
  g.add(body(new THREE.Mesh(extrudeProfile(tall ? VAN_BODY : SEDAN_BODY, W - 0.16, 0.08), bodyMat)));
  g.add(body(new THREE.Mesh(extrudeProfile(tall ? VAN_GLASS : SEDAN_GLASS, W - (tall ? 0.1 : 0.34), 0.06), shared.glass)));
  if (!tall) g.add(body(new THREE.Mesh(extrudeProfile(SEDAN_ROOF, W - 0.36, 0.05), bodyMat)));
  // Dark sills give the body some depth.
  const sill = new THREE.Mesh(new THREE.BoxGeometry(L - 1.6, 0.16, W + 0.02), shared.trim);
  sill.position.set(0, 0.42, 0);
  g.add(body(sill));

  for (const [x, z] of [
    [L * 0.32, W / 2],
    [L * 0.32, -W / 2],
    [-L * 0.3, W / 2],
    [-L * 0.3, -W / 2],
  ]) {
    const wheel = new THREE.Mesh(shared.wheel, shared.tyre);
    wheel.position.set(x, 0.42, z);
    const rim = new THREE.Mesh(shared.rim, shared.chrome);
    rim.position.set(x, 0.42, z + Math.sign(z) * 0.17);
    g.add(body(wheel), body(rim));
  }
  const bumperF = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.25, W), shared.trim);
  bumperF.position.set(L / 2 + 0.08, 0.42, 0);
  const bumperR = bumperF.clone();
  bumperR.position.x = -L / 2 - 0.08;
  g.add(body(bumperF), body(bumperR));

  const tail = new THREE.MeshBasicMaterial({ color: 0xff2020 });
  tail.toneMapped = false;
  for (const s of [-0.68, 0.68]) {
    const h = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.2, 0.42), shared.head);
    h.position.set(L / 2 + 0.04, 0.72, s);
    const t = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.2, 0.46), tail);
    t.position.set(-L / 2 - 0.04, 0.82, s);
    g.add(h, t);
  }
  // Headlight beams on the road and a red glow behind.
  g.add(decal(shared.beam, 9, 22, L / 2 + 11, 0xffffff, look === "player" || look === "alt" ? 0.18 : 0.15, true));
  const tg = decal(shared.tailGlow, 2.4, 1.8, -L / 2 - 0.7, 0xffffff, 0.18);
  g.add(tg);

  const mesh: CarMesh = { group: g, tail, look };

  if (look === "police") {
    const doors = new THREE.Mesh(new THREE.BoxGeometry(L * 0.5, 0.36, W + 0.02), new THREE.MeshStandardMaterial({ color: 0x14306e, roughness: 0.4, metalness: 0.4 }));
    doors.position.set(-0.1, 0.66, 0);
    g.add(body(doors));
    mesh.flashA = Object.assign(new THREE.MeshBasicMaterial({ color: 0xff1030 }), { toneMapped: false });
    mesh.flashB = Object.assign(new THREE.MeshBasicMaterial({ color: 0x2050ff }), { toneMapped: false });
    const a = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.18, 0.7), mesh.flashA);
    a.position.set(-0.45, 1.72, -0.42);
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.18, 0.7), mesh.flashB);
    b.position.set(-0.45, 1.72, 0.42);
    g.add(a, b);
    mesh.poolA = decal(shared.red, 14, 14, -1.5);
    mesh.poolA.position.z = -3;
    mesh.poolB = decal(shared.blue, 14, 14, -1.5);
    mesh.poolB.position.z = 3;
    g.add(mesh.poolA, mesh.poolB);
  }
  if (look === "taxi") {
    const signMat = Object.assign(new THREE.MeshBasicMaterial({ color: 0xffe9a0 }), { toneMapped: false });
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.3, 0.9), signMat);
    sign.position.set(-0.45, 1.78, 0);
    g.add(body(sign));
  }
  if (plow) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.9, W + 1.4), new THREE.MeshStandardMaterial({ color: 0xf0c020, roughness: 0.5, metalness: 0.4 }));
    blade.position.set(L / 2 + 0.6, 0.6, 0);
    blade.rotation.y = 0.35;
    g.add(blade);
    mesh.flashA = Object.assign(new THREE.MeshBasicMaterial({ color: 0xff9a10 }), { toneMapped: false });
    const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.3, 8), mesh.flashA);
    beacon.position.set(0.6, 2.3, 0);
    g.add(beacon);
    mesh.poolA = decal(shared.amber, 16, 16, 0);
    g.add(mesh.poolA);
  }
  pbrify(g, { receive: false });
  return mesh;
}

/** Animate the flashing lights of a car. */
export function flashCar(c: CarMesh, time: number, phase: number, braking: boolean) {
  c.tail.color.setRGB(braking ? 3 : 1, braking ? 0.1 : 0.05, braking ? 0.1 : 0.05);
  if (c.flashA && c.flashB && c.poolA && c.poolB) {
    const on = Math.sin(time * 15 + phase) > 0;
    c.flashA.color.setRGB(on ? 4 : 0.3, 0.05, 0.1);
    c.flashB.color.setRGB(0.05, 0.15, on ? 0.3 : 4);
    (c.poolA.material as THREE.MeshBasicMaterial).opacity = on ? 0.95 : 0.15;
    (c.poolB.material as THREE.MeshBasicMaterial).opacity = on ? 0.15 : 0.95;
  } else if (c.flashA && c.poolA) {
    const k = 0.5 + 0.5 * Math.sin(time * 8 + phase);
    c.flashA.color.setRGB(1 + k * 3, 0.5 + k, 0.05);
    (c.poolA.material as THREE.MeshBasicMaterial).opacity = 0.2 + k * 0.6;
  }
}
