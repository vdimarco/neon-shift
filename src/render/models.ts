import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { City, District } from "../city/city";
import { painter } from "./textures";
import { WorldInfo, visualHeight, withCutaway } from "./world";

/**
 * AI-made building and street-prop models from public/models. When the
 * building models load, they replace the code-built buildings, one instanced
 * mesh per model; props are placed along the sidewalks. Missing files leave
 * the code-built city as it is, so the game never waits on them.
 */

const BUILDINGS = {
  walkup: { file: "bld-walkup.glb", districts: ["residential"] as District[] },
  rowhouse: { file: "bld-rowhouse.glb", districts: ["residential"] as District[] },
  office: { file: "bld-office.glb", districts: ["downtown"] as District[] },
  warehouse: { file: "bld-warehouse.glb", districts: ["port"] as District[] },
  diner: { file: "bld-diner.glb", districts: ["residential", "downtown"] as District[] },
  garage: { file: "bld-garage.glb", districts: ["downtown"] as District[] },
};
type BuildingKind = keyof typeof BUILDINGS;

const PROPS = {
  dumpster: { file: "prop-dumpster.glb", height: 1.5 },
  hydrant: { file: "prop-hydrant.glb", height: 0.9 },
  shelter: { file: "prop-shelter.glb", height: 2.6 },
  pickup: { file: "prop-pickup.glb", height: 1.9 },
  wagon: { file: "prop-wagon.glb", height: 1.5 },
  news: { file: "prop-news.glb", height: 1.2 },
};
type PropKind = keyof typeof PROPS;

/** A model flattened to geometry per material, fitted to a unit box: x and z from -0.5 to 0.5, y from 0 to 1. */
interface Unit {
  parts: Array<{ geo: THREE.BufferGeometry; mat: THREE.Material }>;
  /** Width and depth over height before fitting, to keep props in proportion. */
  aspect: THREE.Vector3;
}

function toUnit(scene: THREE.Object3D): Unit {
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  const fit = new THREE.Matrix4()
    .makeScale(1 / size.x, 1 / size.y, 1 / size.z)
    .multiply(new THREE.Matrix4().makeTranslation(-centre.x, -box.min.y, -centre.z));
  const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const mat = Array.isArray(m.material) ? m.material[0] : m.material;
    const g = m.geometry.clone().applyMatrix4(m.matrixWorld).applyMatrix4(fit);
    for (const name of Object.keys(g.attributes)) if (!["position", "normal", "uv"].includes(name)) g.deleteAttribute(name);
    if (!g.getAttribute("normal")) g.computeVertexNormals();
    const list = byMat.get(mat) ?? [];
    list.push(g.index ? g.toNonIndexed() : g);
    byMat.set(mat, list);
  });
  const parts = [...byMat].map(([mat, geos]) => {
    const sm = mat as THREE.MeshStandardMaterial;
    if (sm.roughness !== undefined) sm.roughness = Math.max(0.6, sm.roughness);
    return { geo: geos.length > 1 ? mergeGeometries(geos)! : geos[0], mat: withCutaway(mat) };
  });
  return { parts, aspect: new THREE.Vector3(size.x / size.y, 1, size.z / size.y) };
}

/**
 * Load a model as .glb, or as a .gltf.json copy with the data inside it, for
 * hosts that serve JSON but not .glb files (such as the test page).
 */
export function loadGltf(url: string, done: (scene: THREE.Object3D | null) => void): void {
  const loader = new GLTFLoader();
  loader.load(url, (g) => done(g.scene), undefined, () =>
    loader.load(url.replace(/\.glb$/, ".gltf.json"), (g) => done(g.scene), undefined, () => done(null)),
  );
}

function load(file: string): Promise<Unit | null> {
  return new Promise((resolve) => {
    loadGltf(`${import.meta.env.BASE_URL}models/${file}`, (scene) => resolve(scene ? toUnit(scene) : null));
  });
}

function instanced(unit: Unit, mats: THREE.Matrix4[], group: THREE.Group) {
  if (!mats.length) return;
  for (const part of unit.parts) {
    const mesh = new THREE.InstancedMesh(part.geo, part.mat, mats.length);
    mats.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
}

export function loadCityModels(city: City, world: WorldInfo): void {
  if (typeof document === "undefined") return;
  const rnd = painter(city.seed * 13 + 9);
  const kinds = Object.keys(BUILDINGS) as BuildingKind[];
  void Promise.all(kinds.map((k) => load(BUILDINGS[k].file))).then((units) => {
    const got = new Map<BuildingKind, Unit>();
    units.forEach((u, i) => u && got.set(kinds[i], u));
    // Swap only when every district has a model, so the city never looks half done.
    const districts: District[] = ["downtown", "residential", "port"];
    if (!districts.every((d) => kinds.some((k) => got.has(k) && BUILDINGS[k].districts.includes(d)))) return;
    const mats = new Map<BuildingKind, THREE.Matrix4[]>();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    for (const lot of world.lots) {
      const w = lot.rect.maxX - lot.rect.minX;
      const d = lot.rect.maxZ - lot.rect.minZ;
      const small = Math.max(w, d) < 14;
      const options = kinds.filter((k) => got.has(k) && BUILDINGS[k].districts.includes(lot.district) && (k !== "diner" || small) && (k !== "garage" || !small));
      if (!options.length) continue;
      const kind = options[Math.floor(rnd() * options.length)];
      // Face the model's front (+z) toward the nearer street.
      const block = city.blocks.find((b) => lot.rect.minX >= b.rect.minX - 0.01 && lot.rect.maxX <= b.rect.maxX + 0.01 && lot.rect.minZ >= b.rect.minZ - 0.01 && lot.rect.maxZ <= b.rect.maxZ + 0.01);
      let yaw = 0;
      if (block) {
        const gaps = [
          { yaw: Math.PI, gap: lot.rect.minZ - block.rect.minZ },
          { yaw: 0, gap: block.rect.maxZ - lot.rect.maxZ },
          { yaw: -Math.PI / 2, gap: lot.rect.minX - block.rect.minX },
          { yaw: Math.PI / 2, gap: block.rect.maxX - lot.rect.maxX },
        ].sort((a, b) => a.gap - b.gap);
        yaw = gaps[0].yaw;
      }
      const turned = Math.abs(Math.sin(yaw)) > 0.5;
      const front = turned ? d : w;
      // Keep the model's own proportions where the lot allows, so windows are not squashed flat.
      const vh = visualHeight(lot);
      const h = Math.min(vh * 1.5, Math.max(vh * 0.8, front / got.get(kind)!.aspect.x));
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3((lot.rect.minX + lot.rect.maxX) / 2, 0, (lot.rect.minZ + lot.rect.maxZ) / 2),
        q.setFromAxisAngle(up, yaw),
        new THREE.Vector3(front, h, turned ? w : d),
      );
      const list = mats.get(kind) ?? [];
      list.push(m);
      mats.set(kind, list);
    }
    const group = new THREE.Group();
    for (const [kind, list] of mats) instanced(got.get(kind)!, list, group);
    world.buildings.visible = false;
    world.group.add(group);
  });

  const propKinds = Object.keys(PROPS) as PropKind[];
  void Promise.all(propKinds.map((k) => load(PROPS[k].file))).then((units) => {
    const group = new THREE.Group();
    const place = new Map<PropKind, THREE.Matrix4[]>();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const put = (kind: PropKind, x: number, z: number, yaw: number) => {
      const u = units[propKinds.indexOf(kind)];
      if (!u) return;
      const h = PROPS[kind].height;
      const list = place.get(kind) ?? [];
      list.push(new THREE.Matrix4().compose(new THREE.Vector3(x, 0.3, z), q.setFromAxisAngle(up, yaw), new THREE.Vector3(u.aspect.x * h, h, u.aspect.z * h)));
      place.set(kind, list);
    };
    for (const b of city.blocks) {
      if (b.district === "ravine") continue;
      const r = b.rect;
      const e = 0.8; // from the curb
      // Hydrants near two corners, newspaper boxes near another.
      put("hydrant", r.minX + 4, r.minZ + e, 0);
      put("hydrant", r.maxX - 4, r.maxZ - e, Math.PI);
      if (b.district !== "port") put("news", r.maxX - 5, r.minZ + e, 0);
      // A bus shelter on some blocks, along the south curb, facing the road.
      if (b.district !== "port" && rnd() < 0.4) put("shelter", (r.minX + r.maxX) / 2 + (rnd() - 0.5) * 10, r.maxZ - 1.2, Math.PI);
      // Dumpsters and parked cars along the alley walls, clear of the driving line.
      if (b.alley) {
        const a = b.alley;
        put("dumpster", a.minX + 1, a.minZ + 8 + rnd() * 6, Math.PI / 2);
        if (rnd() < 0.6) put(rnd() < 0.5 ? "pickup" : "wagon", a.maxX - 1.1, a.maxZ - 8 - rnd() * 8, Math.PI / 2);
      }
    }
    for (const [kind, list] of place) instanced(units[propKinds.indexOf(kind)]!, list, group);
    if (group.children.length) world.group.add(group);
  });
}
