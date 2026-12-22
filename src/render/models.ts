import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { City, District } from "../city/city";
import { SHOP_NAMES, painter, signAtlas, storefronts, useArt } from "./texcache";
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
  signal: { file: "prop-signal.glb", height: 4.6 },
  bench: { file: "prop-bench.glb", height: 0.9 },
  bin: { file: "prop-bin.glb", height: 1.05 },
  mailbox: { file: "prop-mailbox.glb", height: 1.25 },
  meter: { file: "prop-meter.glb", height: 1.35 },
  stop: { file: "prop-stop.glb", height: 2.5 },
  van: { file: "prop-van.glb", height: 2.6 },
  booth: { file: "prop-booth.glb", height: 2.3 },
};
type PropKind = keyof typeof PROPS;

/** A model flattened to geometry per material, fitted to a unit box: x and z from -0.5 to 0.5, y from 0 to 1. */
interface Unit {
  parts: Array<{ geo: THREE.BufferGeometry; mat: THREE.Material }>;
  /** Width and depth over height before fitting, to keep props in proportion. */
  aspect: THREE.Vector3;
}

function toUnit(scene: THREE.Object3D, windows?: { file: string; seed: number }): Unit {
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
    const g = m.geometry.clone();
    for (const name of Object.keys(g.attributes)) if (!["position", "normal", "uv"].includes(name)) g.deleteAttribute(name);
    // Shrunk models store positions as normalised 16-bit numbers, which cannot hold
    // world coordinates: turn every attribute into plain floats before moving it.
    for (const name of Object.keys(g.attributes)) {
      const a = g.getAttribute(name) as THREE.BufferAttribute;
      if (a.array instanceof Float32Array && !a.normalized) continue;
      const out = new Float32Array(a.count * a.itemSize);
      for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
      g.setAttribute(name, new THREE.BufferAttribute(out, a.itemSize));
    }
    g.applyMatrix4(m.matrixWorld).applyMatrix4(fit);
    if (!g.getAttribute("normal")) g.computeVertexNormals();
    const list = byMat.get(mat) ?? [];
    list.push(g.index ? g.toNonIndexed() : g);
    byMat.set(mat, list);
  });
  const parts = [...byMat].map(([mat, geos]) => {
    const sm = mat as THREE.MeshStandardMaterial;
    if (sm.roughness !== undefined) sm.roughness = Math.max(0.6, sm.roughness);
    return { geo: geos.length > 1 ? mergeGeometries(geos)! : geos[0], mat: windows ? withWindowGlow(withCutaway(mat), windows.file, windows.seed) : withCutaway(mat) };
  });
  return { parts, aspect: new THREE.Vector3(size.x / size.y, 1, size.z / size.y) };
}

/**
 * Light some of a building model's windows from inside. scripts/window_masks.py
 * finds the grey glass in the model's texture and writes a mask of lit panes
 * (public/models/<name>-lit.png). The shader keeps it off roofs and switches
 * groups of windows off by a hash of where they stand, so copies of one model
 * do not all show the same lit windows.
 */
function withWindowGlow<T extends THREE.Material>(mat: T, file: string, seed: number): T {
  const map = new THREE.TextureLoader().load(`${import.meta.env.BASE_URL}models/${file}`);
  map.flipY = false;
  map.colorSpace = THREE.SRGBColorSpace;
  const prev = mat.onBeforeCompile.bind(mat);
  mat.onBeforeCompile = (shader, r) => {
    prev(shader, r);
    shader.uniforms.uWinSeed = { value: seed };
    shader.uniforms.uWinMap = { value: map };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWinPos;\nvarying vec3 vWinN;")
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
#ifdef USE_INSTANCING
  mat4 winM = modelMatrix * instanceMatrix;
#else
  mat4 winM = modelMatrix;
#endif
  vWinPos = (winM * vec4(transformed, 1.0)).xyz;
  vWinN = normalize(mat3(winM) * objectNormal);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWinPos;\nvarying vec3 vWinN;\nuniform float uWinSeed;\nuniform sampler2D uWinMap;")
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
#ifdef USE_MAP
  {
    vec3 lit = texture2D(uWinMap, vMapUv).rgb;
    float wall = 1.0 - smoothstep(0.45, 0.75, abs(normalize(vWinN).y));
    vec3 cell = floor(vWinPos / vec3(5.0, 3.1, 5.0));
    float h = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719)) + uWinSeed) * 43758.5453);
    totalEmissiveRadiance += lit * 1.4 * wall * step(0.3, h) * step(1.0, vWinPos.y);
  }
#endif`,
      );
  };
  return mat;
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

const loads = new Map<string, Promise<Unit | null>>();
/** Each model file is loaded once and shared by every chunk of the city. */
function load(file: string, windows?: { file: string; seed: number }): Promise<Unit | null> {
  const known = loads.get(file);
  if (known) return known;
  const p = new Promise<Unit | null>((resolve) => {
    loadGltf(`${import.meta.env.BASE_URL}models/${file}`, (scene) => resolve(scene ? toUnit(scene, windows) : null));
  });
  loads.set(file, p);
  return p;
}

function instanced(unit: Unit, mats: THREE.Matrix4[], group: THREE.Group) {
  if (!mats.length) return;
  for (const part of unit.parts) {
    const mesh = new THREE.InstancedMesh(part.geo, part.mat, mats.length);
    // The geometry and material are shared with other chunks: never dispose them with one.
    mesh.userData.shared = true;
    mats.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
}

export function loadCityModels(city: City, world: WorldInfo): void {
  if (typeof document === "undefined") return;
  const rnd = painter((city.seed * 13 + 9 + city.i0 * 7919 + city.j0 * 104729) >>> 0);
  const kinds = Object.keys(BUILDINGS) as BuildingKind[];
  void Promise.all(kinds.map((k, i) => load(BUILDINGS[k].file, { file: BUILDINGS[k].file.replace(".glb", "-lit.png"), seed: 1 + i * 3.7 }))).then((units) => {
    const got = new Map<BuildingKind, Unit>();
    units.forEach((u, i) => u && got.set(kinds[i], u));
    // Swap only when every district has a model, so the city never looks half done.
    const districts: District[] = ["downtown", "residential", "port"];
    if (!districts.every((d) => kinds.some((k) => got.has(k) && BUILDINGS[k].districts.includes(d)))) return;
    const mats = new Map<BuildingKind, THREE.Matrix4[]>();
    // Street level: lit shop windows under a sign on shops, so the ground floor reads
    // at the low camera. Built as flat panels just in front of each model's face.
    const shopGeos: THREE.BufferGeometry[] = [];
    const signGeos: THREE.BufferGeometry[] = [];
    const panel = (cx: number, cz: number, yaw: number, out: number, y: number, w: number, h: number) =>
      new THREE.PlaneGeometry(w, h)
        .rotateY(yaw)
        .translate(cx + Math.sin(yaw) * out, y, cz + Math.cos(yaw) * out);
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
      const shop = kind === "diner" || (lot.district === "downtown" && kind !== "garage" && rnd() < 0.6) || (lot.district === "residential" && rnd() < 0.3);
      if (shop) {
        const cx = (lot.rect.minX + lot.rect.maxX) / 2;
        const cz = (lot.rect.minZ + lot.rect.maxZ) / 2;
        const depth = turned ? w : d;
        const sw = Math.min(front * 0.7, 9);
        const win = panel(cx, cz, yaw, depth / 2 + 0.12, 1.45, sw, 2.1);
        const v = Math.floor(rnd() * 4);
        const uv = win.getAttribute("uv") as THREE.BufferAttribute;
        for (let i = 0; i < uv.count; i++) uv.setX(i, (v + uv.getX(i)) / 4);
        shopGeos.push(win);
        const row = Math.floor(rnd() * SHOP_NAMES.length);
        const sg = panel(cx, cz, yaw, depth / 2 + 0.2, 3.25, Math.min(sw, 6), Math.min(sw, 6) / 8);
        const su = sg.getAttribute("uv") as THREE.BufferAttribute;
        for (let i = 0; i < su.count; i++) su.setY(i, 1 - (row + 1 - su.getY(i)) / SHOP_NAMES.length);
        signGeos.push(sg);
      }
    }
    const group = new THREE.Group();
    if (shopGeos.length) {
      const st = storefronts(city.seed + 21);
      useArt(st.map, "shops.jpg", st.glow);
      const shopMat = withCutaway(new THREE.MeshStandardMaterial({ map: st.map, emissiveMap: st.glow, emissive: 0xffd9a8, emissiveIntensity: 0.9, roughness: 0.35, metalness: 0.1, polygonOffset: true, polygonOffsetFactor: -2 }));
      group.add(new THREE.Mesh(mergeGeometries(shopGeos)!, shopMat));
      const signMat = withCutaway(new THREE.MeshBasicMaterial({ map: signAtlas(), color: 0xd8d0c4, polygonOffset: true, polygonOffsetFactor: -3 }));
      signMat.toneMapped = false;
      group.add(new THREE.Mesh(mergeGeometries(signGeos)!, signMat));
    }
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
      // Corners: traffic lights where the city is busy, stop signs on the quiet streets.
      const busy = b.district === "downtown" || (b.district === "residential" && (b.ix + b.iz) % 3 === 0);
      if (busy) {
        // The new models face +z; turn each one to face the crossing.
        put("signal", r.minX + 0.7, r.minZ + 0.7, (Math.PI * 5) / 4);
        put("signal", r.maxX - 0.7, r.maxZ - 0.7, Math.PI / 4);
      } else if (b.district !== "port") {
        put("stop", r.maxX - 0.7, r.minZ + 0.7, Math.PI);
        put("stop", r.minX + 0.7, r.maxZ - 0.7, 0);
      }
      if (b.district !== "port") {
        // A bench with a bin beside it on the north curb, facing the road.
        if (rnd() < 0.55) {
          const x = r.minX + 8 + rnd() * Math.max(1, r.maxX - r.minX - 16);
          put("bench", x, r.minZ + 1.0, Math.PI);
          put("bin", x + 2.2, r.minZ + 0.8, 0);
        } else if (rnd() < 0.5) put("bin", r.minX + 10, r.minZ + 0.8, 0);
        if (rnd() < 0.35) put("mailbox", r.minX + 0.9, r.minZ + 6 + rnd() * 4, -Math.PI / 2);
        // Parking meters every few metres along the east curb where there are shops.
        if (busy) for (let z = r.minZ + 6; z < r.maxZ - 6; z += 6.5) put("meter", r.maxX - 0.5, z, Math.PI / 2);
        if (b.district === "downtown" && rnd() < 0.3) put("booth", r.minX + 0.9, r.maxZ - 7, -Math.PI / 2);
      }
      // Dumpsters and parked cars along the alley walls, clear of the driving line.
      if (b.alley) {
        const a = b.alley;
        put("dumpster", a.minX + 1, a.minZ + 8 + rnd() * 6, Math.PI / 2);
        const roll = rnd();
        if (roll < 0.6) put(roll < 0.25 ? "pickup" : roll < 0.45 ? "wagon" : "van", a.maxX - 1.3, a.maxZ - 9 - rnd() * 8, Math.PI / 2);
      }
    }
    for (const [kind, list] of place) instanced(units[propKinds.indexOf(kind)]!, list, group);
    if (group.children.length) world.group.add(group);
  });
}
