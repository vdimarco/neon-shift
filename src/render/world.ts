import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { Building, City, District, roadCenter } from "../city/city";
import { Rect } from "../core/math";
import { SHOP_NAMES, asphalt, facade, painter, radial, roofTexture, signAtlas, snowGround, storefronts, useArt } from "./textures";

/**
 * Shared uniforms for the see-through cut. Walls between the camera and the
 * player's car fade out in a dither pattern, so tall buildings never hide the car.
 */
export const cutaway = {
  uFocus: { value: new THREE.Vector3() },
  uCam: { value: new THREE.Vector3(0, 100, 0) },
  uRadius: { value: 6.5 },
};

/** Add the see-through cut to any lit or basic material. */
export function withCutaway<T extends THREE.Material>(mat: T): T {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, cutaway);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vCutPos;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvCutPos = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vCutPos;
uniform vec3 uFocus;
uniform vec3 uCam;
uniform float uRadius;`,
      )
      .replace(
        "void main() {",
        `void main() {
  {
    vec3 ab = uCam - uFocus;
    float t = clamp(dot(vCutPos - uFocus, ab) / dot(ab, ab), 0.0, 1.0);
    vec3 q = uFocus + ab * t;
    // Distance from the camera-to-car sight line, in 3D: only what sits on the line is cut.
    float d = length(vCutPos - q);
    if (vCutPos.y > uFocus.y + 1.5 && t > 0.02) {
      float fade = smoothstep(uRadius, uRadius * 0.75, d);
      // 4x4 ordered dither: an even screen-door pattern, no noise.
      ivec2 cell = ivec2(mod(gl_FragCoord.xy, 4.0));
      int idx = cell.x + cell.y * 4;
      float bayer[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
      float dither = (bayer[idx] + 0.5) / 16.0;
      if (fade > dither) discard;
    }
  }`,
      );
  };
  return mat;
}

/**
 * Worn road paint: value noise in world space thins the paint out in patches
 * and along tyre tracks, so lines look years old, not freshly drawn.
 */
function worn<T extends THREE.Material>(mat: T): T {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vWearXZ;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvWearXZ = (modelMatrix * vec4(transformed, 1.0)).xz;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec2 vWearXZ;
float wearHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float wearNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(wearHash(i), wearHash(i + vec2(1, 0)), f.x), mix(wearHash(i + vec2(0, 1)), wearHash(i + vec2(1, 1)), f.x), f.y);
}`,
      )
      .replace(
        "#include <alphatest_fragment>",
        `{
    float n = wearNoise(vWearXZ * 1.7) * 0.6 + wearNoise(vWearXZ * 7.0) * 0.4;
    float keep = smoothstep(0.28, 0.6, n);
    diffuseColor.a *= keep;
    diffuseColor.rgb *= 0.75 + 0.25 * wearNoise(vWearXZ * 23.0);
  }
#include <alphatest_fragment>`,
      );
  };
  return mat;
}

/** Repeat a box's side UVs by metres, so windows keep their real size. */
function wallBox(w: number, h: number, d: number, tile: [number, number], uOff: number, vOff: number): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(w, h, d);
  const uv = geo.getAttribute("uv") as THREE.BufferAttribute;
  const faces: Array<[number, number] | null> = [[d, h], [d, h], null, null, [w, h], [w, h]];
  for (let f = 0; f < 6; f++) {
    const fs = faces[f];
    for (let k = 0; k < 4; k++) {
      const i = f * 4 + k;
      if (!fs) uv.setXY(i, 0.001, 0.001);
      else uv.setXY(i, uOff + uv.getX(i) * (fs[0] / tile[0]), vOff + uv.getY(i) * (fs[1] / tile[1]));
    }
  }
  return geo;
}

function colorize(geo: THREE.BufferGeometry, c: THREE.Color): THREE.BufferGeometry {
  const n = geo.getAttribute("position").count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  geo.setAttribute("color", new THREE.BufferAttribute(a, 3));
  return geo;
}

function addAttr(geo: THREE.BufferGeometry, name: string, value: number): THREE.BufferGeometry {
  const n = geo.getAttribute("position").count;
  geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(n).fill(value), 1));
  return geo;
}

/** A flat quad facing out of a wall. `nx, nz` is the outward normal. */
function wallQuad(cx: number, y0: number, cz: number, nx: number, nz: number, width: number, height: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(width, height);
  g.rotateY(Math.atan2(nx, nz));
  g.translate(cx, y0 + height / 2, cz);
  return g;
}

function setUV(geo: THREE.BufferGeometry, u0: number, u1: number, v0: number, v1: number) {
  const uv = geo.getAttribute("uv") as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
}

export interface WorldInfo {
  group: THREE.Group;
  /** The code-built buildings, hidden when the AI-made building models arrive. */
  buildings: THREE.Group;
  /** Lots to draw buildings on (long lots already split), without the ravine. */
  lots: Building[];
  /** The asphalt plane, which mirrors the city when it is wet. */
  road: THREE.Mesh;
  /** Where each street lamp's head hangs, for the real lights near the car. */
  lamps: THREE.Vector3[];
  /** Called each frame to flicker signs and blink lights. */
  update(time: number): void;
  chimneys: THREE.Vector3[];
  vents: THREE.Vector3[];
  /** Sidewalk loops for people to walk around, one per block. */
  walks: Array<{ rect: Rect; district: District; shops: number }>;
}

const SIDE = 3; // sidewalk width, matches the city generator

/** Drawn height of a building. Towers are squashed so streets stay visible from above. */
export function visualHeight(b: Building): number {
  // Kept low so the tilted camera sees the streets, not a wall of roofs.
  if (b.district === "downtown") return 9 + (b.height - 28) * 0.26;
  if (b.district === "residential") return 6 + (b.height - 7) * 0.3;
  return b.height * 0.75;
}

export function buildWorld(city: City): WorldInfo {
  const group = new THREE.Group();
  const rnd = painter(city.seed * 97 + 5);
  const S = city.size;
  const step = city.blockSize + city.roadWidth;

  // ---- Ground: asphalt for the street grid, snow beyond, ice on the lake.
  const asp = asphalt(city.seed);
  asp.map.repeat.set(S / 24, S / 24);
  asp.rough.repeat.copy(asp.map.repeat);
  const road = new THREE.Mesh(
    new THREE.PlaneGeometry(S, S),
    new THREE.MeshStandardMaterial({ map: asp.map, roughnessMap: asp.rough, roughness: 0.5, metalness: 0.25, color: 0xaab0bf, envMapIntensity: 1.1 }),
  );
  road.rotation.x = -Math.PI / 2;
  road.position.set(S / 2, 0, S / 2);
  group.add(road);
  // The AI-made asphalt is darker than the painted one, so lift the tint when it arrives.
  useArt(asp.map, "asphalt.jpg", undefined, () => (road.material as THREE.MeshStandardMaterial).color.set(0xe2e6ee));

  const snowTex = snowGround(city.seed + 3);
  const outsideTex = snowTex.clone();
  outsideTex.repeat.set((S + 800) / 12, (S + 800) / 12);
  const outside = new THREE.Mesh(new THREE.PlaneGeometry(S + 800, S + 800), new THREE.MeshStandardMaterial({ map: outsideTex, roughness: 1, color: 0x6f7c92 }));
  outside.rotation.x = -Math.PI / 2;
  outside.position.set(S / 2, -0.02, S / 2);
  group.add(outside);

  // The pier along the south edge and the frozen lake past it.
  const pier = new THREE.Mesh(new THREE.BoxGeometry(S + 200, 0.4, 22), new THREE.MeshStandardMaterial({ color: 0x5a5f69, roughness: 0.9 }));
  pier.position.set(S / 2, 0.1, S + 11);
  group.add(pier);
  const ice = new THREE.Mesh(
    new THREE.PlaneGeometry(S + 800, 400),
    new THREE.MeshStandardMaterial({ color: 0x223a57, roughness: 0.12, metalness: 0.4, emissive: 0x06101e }),
  );
  ice.rotation.x = -Math.PI / 2;
  ice.position.set(S / 2, 0.01, S + 222);
  group.add(ice);

  // ---- Sidewalk plates and snowbanks.
  const walkTex = snowGround(city.seed + 9);
  walkTex.repeat.set(1 / 6, 1 / 6);
  const plates: THREE.BufferGeometry[] = [];
  const parkPlates: THREE.BufferGeometry[] = [];
  const alleys: THREE.BufferGeometry[] = [];
  const walks: WorldInfo["walks"] = [];
  for (const b of city.blocks) {
    const w = b.rect.maxX - b.rect.minX;
    const d = b.rect.maxZ - b.rect.minZ;
    const g = new THREE.BoxGeometry(w, 0.3, d);
    // World-space UVs so the snow texture lines up from block to block.
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    const uv = g.getAttribute("uv") as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) + b.rect.minX + w / 2) , (pos.getZ(i) + b.rect.minZ + d / 2));
    g.translate(b.rect.minX + w / 2, 0.15, b.rect.minZ + d / 2);
    (b.district === "ravine" ? parkPlates : plates).push(g);
    if (b.alley) {
      const a = b.alley;
      const ag = new THREE.BoxGeometry(a.maxX - a.minX, 0.33, a.maxZ - a.minZ);
      ag.translate((a.minX + a.maxX) / 2, 0.15, (a.minZ + a.maxZ) / 2);
      alleys.push(ag);
    }
    walks.push({ rect: { minX: b.rect.minX + 1.4, maxX: b.rect.maxX - 1.4, minZ: b.rect.minZ + 1.4, maxZ: b.rect.maxZ - 1.4 }, district: b.district, shops: 0 });
  }
  group.add(new THREE.Mesh(mergeGeometries(plates), new THREE.MeshStandardMaterial({ map: walkTex, roughness: 0.7, color: 0x5d636d })));
  group.add(new THREE.Mesh(mergeGeometries(parkPlates), new THREE.MeshStandardMaterial({ map: walkTex, roughness: 1, color: 0x8a94a2 })));
  if (alleys.length) group.add(new THREE.Mesh(mergeGeometries(alleys), new THREE.MeshStandardMaterial({ color: 0x26282e, roughness: 0.8 })));

  // Snowbanks ploughed against the curbs, with gaps at corners and alleys.
  // A lumpy heap, not a smooth pill: push each vertex in or out a little.
  const bankGeo = new THREE.SphereGeometry(1, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2);
  {
    const lump = painter(city.seed + 78);
    const pos = bankGeo.getAttribute("position") as THREE.BufferAttribute;
    const seen = new Map<string, number>();
    for (let i = 0; i < pos.count; i++) {
      const key = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
      const k = seen.get(key) ?? 0.8 + lump() * 0.4;
      seen.set(key, k);
      pos.setXYZ(i, pos.getX(i) * k, pos.getY(i) * (0.7 + (k - 0.8) * 1.2), pos.getZ(i) * k);
    }
    bankGeo.computeVertexNormals();
  }
  bankGeo.scale(1, 0.3, 1);
  const banks: THREE.Matrix4[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const sc = new THREE.Vector3();
  const pv = new THREE.Vector3();
  for (const b of city.blocks) {
    const edges: Array<[number, number, number, number]> = [
      [b.rect.minX, b.rect.minZ - 0.6, 1, 0],
      [b.rect.minX, b.rect.maxZ + 0.6, 1, 0],
      [b.rect.minX - 0.6, b.rect.minZ, 0, 1],
      [b.rect.maxX + 0.6, b.rect.minZ, 0, 1],
    ];
    for (const [x0, z0, dx, dz] of edges) {
      for (let t = 5; t < city.blockSize - 5; t += 1.9) {
        const x = x0 + dx * t;
        const z = z0 + dz * t;
        if (b.alley && x > b.alley.minX - 1 && x < b.alley.maxX + 1 && dz === 0) continue;
        if (rnd() < 0.12) continue;
        sc.set(1.4 + rnd() * 1.2, 0.5 + rnd() * 0.5, 0.7 + rnd() * 0.3);
        if (dz) sc.set(sc.z, sc.y, sc.x);
        m.compose(pv.set(x, 0, z), q.identity(), sc);
        banks.push(m.clone());
      }
    }
  }
  // Ploughed snow goes grey and brown with grit; each heap gets its own shade.
  const bankMesh = new THREE.InstancedMesh(bankGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 }), banks.length);
  const bankShade = new THREE.Color();
  const bankRnd = painter(city.seed + 77);
  banks.forEach((mm, i) => {
    bankMesh.setMatrixAt(i, mm);
    const g = 0.26 + bankRnd() * 0.14;
    bankMesh.setColorAt(i, bankShade.setRGB(g * 1.02, g * 0.98, g * 0.95));
  });
  group.add(bankMesh);

  // ---- Road paint: centre dashes, stop lines and crosswalks.
  const paintY: THREE.BufferGeometry[] = [];
  const paintW: THREE.BufferGeometry[] = [];
  const half = city.roadWidth / 2;
  for (let i = 0; i <= city.n; i++) {
    const c = roadCenter(city, i);
    for (let k = 0; k < city.n; k++) {
      const a = roadCenter(city, k) + half + 4;
      const bEnd = roadCenter(city, k + 1) - half - 4;
      for (let t = a; t < bEnd; t += 7) {
        const ns = new THREE.BoxGeometry(0.22, 0.02, 3.2);
        ns.translate(c, 0.02, t + 1.6);
        const ew = new THREE.BoxGeometry(3.2, 0.02, 0.22);
        ew.translate(t + 1.6, 0.02, c);
        paintY.push(ns, ew);
      }
    }
  }
  for (let i = 0; i <= city.n; i++) {
    for (let j = 0; j <= city.n; j++) {
      const cx = roadCenter(city, i);
      const cz = roadCenter(city, j);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        // Zebra stripes across each approach.
        for (let s = -half + 1; s < half - 0.5; s += 1.4) {
          const g = new THREE.BoxGeometry(dx ? 2.4 : 0.7, 0.02, dz ? 2.4 : 0.7);
          g.translate(cx + dx * (half + 1.6) + (dz ? s : 0), 0.025, cz + dz * (half + 1.6) + (dx ? s : 0));
          paintW.push(g);
        }
      }
    }
  }
  group.add(new THREE.Mesh(mergeGeometries(paintY), worn(new THREE.MeshStandardMaterial({ color: 0xa68a3a, roughness: 0.6, emissive: 0x1a1404, transparent: true }))));
  group.add(new THREE.Mesh(mergeGeometries(paintW), worn(new THREE.MeshStandardMaterial({ color: 0x9a9ea6, roughness: 0.7, transparent: true, opacity: 0.7 }))));

  // ---- Buildings.
  const styles: Record<Exclude<District, "ravine">, ReturnType<typeof facade>> = {
    downtown: facade("tower", city.seed + 11),
    residential: facade("brick", city.seed + 12),
    port: facade("warehouse", city.seed + 13),
  };
  useArt(styles.downtown.map, "tower.jpg", styles.downtown.glow);
  useArt(styles.residential.map, "brick.jpg", styles.residential.glow);
  useArt(styles.port.map, "warehouse.jpg", styles.port.glow);
  const wallGeos: Record<string, THREE.BufferGeometry[]> = { downtown: [], residential: [], port: [] };
  const roofGeos: THREE.BufferGeometry[] = [];
  const roofTint = new THREE.Color();
  const rockGeos: THREE.BufferGeometry[] = [];
  const shopGeos: THREE.BufferGeometry[] = [];
  const signGeos: THREE.BufferGeometry[] = [];
  const awningGeos: THREE.BufferGeometry[] = [];
  const acUnits: THREE.Matrix4[] = [];
  const tanks: THREE.Matrix4[] = [];
  const chimneys: THREE.Vector3[] = [];
  const beacons: THREE.Vector3[] = [];
  const skylights: THREE.BufferGeometry[] = [];
  /** Bright things whose light streaks across the wet road. */
  const glints: Array<{ x: number; z: number; color: THREE.Color; w: number; len: number }> = [];
  const tint = new THREE.Color();

  const facesRoad = (b: Building) => {
    // Faces that sit on the sidewalk edge, not on an alley or a neighbour lot.
    const blk = city.blocks.find((k) => b.rect.minX >= k.rect.minX - 0.01 && b.rect.maxX <= k.rect.maxX + 0.01 && b.rect.minZ >= k.rect.minZ - 0.01 && b.rect.maxZ <= k.rect.maxZ + 0.01);
    if (!blk) return [];
    const out: Array<{ nx: number; nz: number; cx: number; cz: number; len: number }> = [];
    const w = b.rect.maxX - b.rect.minX;
    const d = b.rect.maxZ - b.rect.minZ;
    const cx = (b.rect.minX + b.rect.maxX) / 2;
    const cz = (b.rect.minZ + b.rect.maxZ) / 2;
    if (Math.abs(b.rect.minZ - (blk.rect.minZ + SIDE)) < 0.1) out.push({ nx: 0, nz: -1, cx, cz: b.rect.minZ, len: w });
    if (Math.abs(b.rect.maxZ - (blk.rect.maxZ - SIDE)) < 0.1) out.push({ nx: 0, nz: 1, cx, cz: b.rect.maxZ, len: w });
    if (Math.abs(b.rect.minX - (blk.rect.minX + SIDE)) < 0.1) out.push({ nx: -1, nz: 0, cx: b.rect.minX, cz, len: d });
    if (Math.abs(b.rect.maxX - (blk.rect.maxX - SIDE)) < 0.1) out.push({ nx: 1, nz: 0, cx: b.rect.maxX, cz, len: d });
    return out.map((f) => ({ ...f, block: blk }));
  };

  // Long lots are drawn as a row of separate buildings of different heights, so
  // the city reads as many buildings, not a few big slabs. Collision still uses
  // the real lots, which these parts fill exactly.
  const parts: Building[] = [];
  const splitRnd = painter(city.seed * 31 + 7);
  for (const real of city.buildings) {
    const w = real.rect.maxX - real.rect.minX;
    const d = real.rect.maxZ - real.rect.minZ;
    const long = Math.max(w, d);
    if (real.district === "ravine" || real.district === "port" || long < 20) {
      parts.push(real);
      continue;
    }
    const n = Math.max(2, Math.round(long / (real.district === "downtown" ? 16 : 11)));
    const alongX = w >= d;
    for (let i = 0; i < n; i++) {
      const a = i / n;
      const b2 = (i + 1) / n;
      const rect = alongX
        ? { minX: real.rect.minX + w * a, maxX: real.rect.minX + w * b2, minZ: real.rect.minZ, maxZ: real.rect.maxZ }
        : { minX: real.rect.minX, maxX: real.rect.maxX, minZ: real.rect.minZ + d * a, maxZ: real.rect.minZ + d * b2 };
      const k = real.district === "downtown" ? 0.65 + splitRnd() * 0.6 : 0.75 + splitRnd() * 0.5;
      parts.push({ ...real, rect, height: Math.max(real.district === "downtown" ? 20 : 7, real.height * k) });
    }
  }
  for (const real of parts) {
    // Draw buildings lower than the rules say, so the tilted camera sees the streets.
    const b: Building = { ...real, height: visualHeight(real) };
    const w = b.rect.maxX - b.rect.minX;
    const d = b.rect.maxZ - b.rect.minZ;
    const cx = b.rect.minX + w / 2;
    const cz = b.rect.minZ + d / 2;
    if (b.district === "ravine") {
      const g = new THREE.DodecahedronGeometry(Math.max(w, d) / 2, 1);
      g.scale(1, b.height / (Math.max(w, d) / 2), 1);
      g.translate(cx, b.height / 2 - 0.3, cz);
      rockGeos.push(g);
      continue;
    }
    const style = styles[b.district];
    const shopBand = b.district === "port" ? 0 : 4.6;
    const uOff = rnd();
    const vOff = Math.floor(rnd() * 4) / 4;
    tint.setHSL(0, 0, 0.82 + rnd() * 0.36);
    // Main body above the shop band, plus a set-back crown on some towers.
    // Upper floors step back from the street over a ground floor that fills the lot,
    // so more of the street shows and each building reads as a shape, not a slab.
    const inset = shopBand && w > 9 && d > 9 ? 1.6 : 0;
    const bw0 = w - inset * 2;
    const bd0 = d - inset * 2;
    const bodyH = b.height - shopBand;
    const g = wallBox(bw0, bodyH, bd0, style.tile, uOff, vOff);
    g.translate(cx, shopBand + bodyH / 2, cz);
    wallGeos[b.district].push(colorize(g, tint.clone()));
    if (inset) {
      // The ground floor's flat top, a narrow terrace with a light edge.
      const terrace = new THREE.BoxGeometry(w, 0.3, d);
      terrace.translate(cx, shopBand + 0.15, cz);
      roofGeos.push(colorize(terrace, new THREE.Color(0.26, 0.28, 0.33)));
    }
    let roofY = b.height;
    let roofW = bw0;
    let roofD = bd0;
    if (b.district === "downtown" && rnd() < 0.55) {
      const cw = bw0 * (0.55 + rnd() * 0.2);
      const cd = bd0 * (0.55 + rnd() * 0.2);
      const ch = 4 + rnd() * 8;
      const crown = wallBox(cw, ch, cd, style.tile, rnd(), vOff);
      crown.translate(cx, b.height + ch / 2, cz);
      wallGeos.downtown.push(colorize(crown, tint.clone()));
      const ledge = new THREE.BoxGeometry(bw0 + 0.3, 0.4, bd0 + 0.3);
      ledge.translate(cx, b.height + 0.2, cz);
      roofGeos.push(colorize(ledge, new THREE.Color(0.34, 0.36, 0.42)));
      roofY = b.height + ch;
      roofW = cw;
      roofD = cd;
    }
    if (b.district === "residential") {
      for (let y = shopBand + 3; y < b.height - 1; y += 3) {
        const ledge = new THREE.BoxGeometry(bw0 + 0.2, 0.18, bd0 + 0.2);
        ledge.translate(cx, y, cz);
        roofGeos.push(colorize(ledge, new THREE.Color(0.42, 0.4, 0.38)));
      }
    }
    if (shopBand) {
      // Dark base under the storefronts.
      wallGeos[b.district].push(colorize(wallBox(w - 0.1, shopBand, d - 0.1, [100, 100], 0, 0).translate(cx, shopBand / 2, cz), new THREE.Color(0.12, 0.12, 0.13)));
      const cornice = new THREE.BoxGeometry(w + 0.5, 0.35, d + 0.5);
      cornice.translate(cx, shopBand, cz);
      roofGeos.push(colorize(cornice, new THREE.Color(0.3, 0.31, 0.34)));
    }
    // Snowy roof with a parapet.
    const roof = new THREE.BoxGeometry(roofW + 0.3, 0.5, roofD + 0.3);
    roof.translate(cx, roofY + 0.25, cz);
    roofGeos.push(colorize(roof, roofTint.setHSL(0.6, 0.06, 0.55 + rnd() * 0.25).clone()));
    // A dark parapet ring so roofs read as roofs, not paper.
    for (const [pw, pd, px, pz] of [
      [roofW + 0.35, 0.35, 0, -roofD / 2],
      [roofW + 0.35, 0.35, 0, roofD / 2],
      [0.35, roofD + 0.35, -roofW / 2, 0],
      [0.35, roofD + 0.35, roofW / 2, 0],
    ]) {
      // Snow on the parapet catches the light and outlines the roof.
      const pg = new THREE.BoxGeometry(pw, 0.8, pd);
      pg.translate(cx + px, roofY + 0.4, cz + pz);
      roofGeos.push(colorize(pg, new THREE.Color(0.55, 0.6, 0.7)));
    }

    // Roof clutter.
    const units = Math.floor(rnd() * 3);
    for (let k = 0; k < units; k++) {
      m.compose(
        pv.set(cx + (rnd() - 0.5) * roofW * 0.6, roofY + 0.9, cz + (rnd() - 0.5) * roofD * 0.6),
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() < 0.5 ? 0 : Math.PI / 2),
        sc.set(1.4 + rnd() * 1.2, 0.8 + rnd() * 0.5, 1.2 + rnd() * 0.6),
      );
      acUnits.push(m.clone());
    }
    if (b.district === "downtown" && rnd() < 0.35) {
      m.compose(pv.set(cx + roofW * 0.2, roofY + 3.4, cz - roofD * 0.2), q.identity(), sc.set(1, 1, 1));
      tanks.push(m.clone());
    }
    if (b.district === "residential") {
      const n = 1 + Math.floor(rnd() * 2);
      for (let k = 0; k < n; k++) {
        const p = new THREE.Vector3(cx + (rnd() - 0.5) * w * 0.6, roofY + 1.6, cz + (rnd() - 0.5) * d * 0.6);
        m.compose(p.setY(roofY + 1.1), q.identity(), sc.set(0.8, 1.8, 0.8));
        acUnits.push(m.clone());
        if (rnd() < 0.7) chimneys.push(p.clone().setY(roofY + 2.2));
      }
    }
    if (real.height > 50) {
      beacons.push(new THREE.Vector3(cx, roofY + 6.4, cz));
      const mast = new THREE.BoxGeometry(0.25, 6, 0.25);
      mast.translate(cx, roofY + 3, cz);
      roofGeos.push(colorize(mast, new THREE.Color(0.25, 0.26, 0.3)));
    }
    // Lit skylights and a stair hut on bigger roofs.
    if (roofW > 14 && roofD > 10) {
      const hut = new THREE.BoxGeometry(3.2, 2.6, 3.2);
      hut.translate(cx - roofW * 0.3, roofY + 1.3, cz + roofD * 0.25);
      roofGeos.push(colorize(hut, new THREE.Color(0.24, 0.25, 0.29)));
      for (let k = 0; k < 2 + Math.floor(rnd() * 3); k++) {
        const sk = new THREE.PlaneGeometry(1.8, 1.2).rotateX(-Math.PI / 2);
        sk.translate(cx + (rnd() - 0.2) * roofW * 0.5, roofY + 0.53, cz + (rnd() - 0.5) * roofD * 0.5);
        skylights.push(sk);
      }
    }
    // Neon billboards on some downtown roofs, facing the camera to the south.
    if (b.district === "downtown" && rnd() < 0.4) {
      const row = Math.floor(rnd() * SHOP_NAMES.length);
      const bw = Math.min(roofW * 0.9, 16);
      const board = wallQuad(cx, roofY + 2.2, cz + roofD * 0.2, 0, 1, bw, bw / 8);
      setUV(board, 0, 1, 1 - (row + 1) / SHOP_NAMES.length, 1 - row / SHOP_NAMES.length);
      addAttr(board, "aPhase", rnd() < 0.2 ? rnd() * 100 + 1 : 0);
      signGeos.push(board);
      for (const lx of [-bw * 0.35, bw * 0.35]) {
        const leg = new THREE.BoxGeometry(0.3, 2.2, 0.3);
        leg.translate(cx + lx, roofY + 1.1, cz + roofD * 0.2 - 0.3);
        roofGeos.push(colorize(leg, new THREE.Color(0.2, 0.2, 0.22)));
      }
    }

    // Storefronts, signs and awnings on faces that front a street.
    if (!shopBand) continue;
    for (const f of facesRoad(b)) {
      const shops = Math.max(1, Math.round(f.len / 10));
      const sw = f.len / shops;
      const walk = walks.find((wk) => wk.rect.minX - 1.4 === f.block.rect.minX && wk.rect.minZ - 1.4 === f.block.rect.minZ);
      if (walk) walk.shops += shops;
      for (let s = 0; s < shops; s++) {
        const off = -f.len / 2 + sw * (s + 0.5);
        const px = f.cx + (f.nz !== 0 ? off : 0) + f.nx * 0.06;
        const pz = f.cz + (f.nx !== 0 ? off : 0) + f.nz * 0.06;
        const lit = b.district === "downtown" || rnd() < 0.75;
        const shop = wallQuad(px, 0.3, pz, f.nx, f.nz, sw - 0.4, 4);
        const v = Math.floor(rnd() * 4);
        setUV(shop, v / 4, (v + 1) / 4, 0, 1);
        addAttr(shop, "aLit", lit ? 1 : 0.08);
        if (lit && rnd() < 0.5) glints.push({ x: px + f.nx * (SIDE + 1.6), z: pz + f.nz * (SIDE + 1.6), color: new THREE.Color(0xffc98a).multiplyScalar(0.45), w: sw * 0.5, len: 5 });
        shopGeos.push(shop);
        if (lit && rnd() < 0.85) {
          const row = Math.floor(rnd() * SHOP_NAMES.length);
          const signW = Math.min(sw * 0.8, 7.5);
          const sign = wallQuad(px + f.nx * 0.12, 4.75, pz + f.nz * 0.12, f.nx, f.nz, signW, signW / 8);
          setUV(sign, 0, 1, 1 - (row + 1) / SHOP_NAMES.length, 1 - row / SHOP_NAMES.length);
          glints.push({ x: px + f.nx * (SIDE + 2.2), z: pz + f.nz * (SIDE + 2.2), color: new THREE.Color(SHOP_NAMES[row].color), w: signW * 0.45, len: 7 });
          addAttr(sign, "aPhase", rnd() < 0.12 ? rnd() * 100 + 1 : 0);
          signGeos.push(sign);
        }
        if (rnd() < 0.4) {
          const aw = new THREE.BoxGeometry(sw - 0.8, 0.15, 1.6);
          aw.rotateX(-0.28);
          aw.translate(0, 4.15, 0.8);
          aw.rotateY(Math.atan2(f.nx, f.nz));
          aw.translate(px, 0, pz);
          const hue = [0x8c1c2c, 0x1c5c3c, 0x1c3c7c, 0x7c5c1c, 0x2c2c2c][Math.floor(rnd() * 5)];
          awningGeos.push(colorize(aw, new THREE.Color(hue)));
        }
      }
    }
  }

  // Everything drawn for the buildings goes in one group, so AI-made models can replace it whole.
  const buildings = new THREE.Group();
  group.add(buildings);
  for (const k of ["downtown", "residential", "port"] as const) {
    if (!wallGeos[k].length) continue;
    const st = styles[k];
    const mat = withCutaway(
      new THREE.MeshStandardMaterial({
        map: st.map,
        emissiveMap: st.glow,
        emissive: 0xffffff,
        emissiveIntensity: k === "downtown" ? 1.1 : 1.35,
        vertexColors: true,
        roughness: k === "downtown" ? 0.35 : 0.9,
        metalness: k === "downtown" ? 0.5 : 0,
      }),
    );
    buildings.add(new THREE.Mesh(mergeGeometries(wallGeos[k]), mat));
  }
  const roofSnow = roofTexture(city.seed + 31);
  roofSnow.repeat.set(1 / 12, 1 / 12);
  const roofAll = mergeGeometries(roofGeos);
  // World-space UVs from x and z so the snow texture keeps its scale.
  {
    const pos = roofAll.getAttribute("position") as THREE.BufferAttribute;
    const uv = roofAll.getAttribute("uv") as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i), pos.getZ(i));
  }
  buildings.add(new THREE.Mesh(roofAll, withCutaway(new THREE.MeshStandardMaterial({ map: roofSnow, vertexColors: true, roughness: 0.85 }))));
  if (rockGeos.length) group.add(new THREE.Mesh(mergeGeometries(rockGeos), new THREE.MeshStandardMaterial({ color: 0x6a6e76, flatShading: true, roughness: 1 })));

  const shopTex = storefronts(city.seed + 21);
  useArt(shopTex.map, "shops.jpg", shopTex.glow);
  const shopMat = withCutaway(
    new THREE.MeshStandardMaterial({ map: shopTex.map, emissiveMap: shopTex.glow, emissive: 0xffffff, emissiveIntensity: 1.5, roughness: 0.3, metalness: 0.2 }),
  );
  shopMat.onBeforeCompile = ((prev) => (shader: THREE.WebGLProgramParametersWithUniforms, r: THREE.WebGLRenderer) => {
    prev(shader, r);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aLit;\nvarying float vLit;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLit = aLit;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vLit;")
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vLit;");
  })(shopMat.onBeforeCompile);
  if (shopGeos.length) buildings.add(new THREE.Mesh(mergeGeometries(shopGeos), shopMat));
  if (awningGeos.length) buildings.add(new THREE.Mesh(mergeGeometries(awningGeos), withCutaway(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }))));

  // Neon signs. A few flicker: aPhase > 0 picks their rhythm.
  const signTime = { value: 0 };
  const signMat = withCutaway(new THREE.MeshBasicMaterial({ map: signAtlas(), color: 0xffffff }));
  signMat.toneMapped = false;
  signMat.onBeforeCompile = ((prev) => (shader: THREE.WebGLProgramParametersWithUniforms, r: THREE.WebGLRenderer) => {
    prev(shader, r);
    shader.uniforms.uTime = signTime;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aPhase;\nvarying float vPhase;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvPhase = aPhase;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uTime;\nvarying float vPhase;")
      .replace(
        "#include <dithering_fragment>",
        `#include <dithering_fragment>
  if (vPhase > 0.0) {
    float f = step(0.25, fract(sin(floor(uTime * 9.0 + vPhase) * 12.9898) * 43758.5453));
    gl_FragColor.rgb *= mix(0.15, 1.0, f);
  }
  gl_FragColor.rgb *= 1.6;`,
      );
  })(signMat.onBeforeCompile);
  if (signGeos.length) buildings.add(new THREE.Mesh(mergeGeometries(signGeos), signMat));

  if (skylights.length) {
    const skyMat = withCutaway(new THREE.MeshBasicMaterial({ color: 0x6a5638 }));
    buildings.add(new THREE.Mesh(mergeGeometries(skylights), skyMat));
  }
  const acMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), withCutaway(new THREE.MeshStandardMaterial({ color: 0x555b66, roughness: 0.45, metalness: 0.6 })), acUnits.length);
  acUnits.forEach((mm, i) => acMesh.setMatrixAt(i, mm));
  buildings.add(acMesh);
  if (tanks.length) {
    const tankGeo = mergeGeometries([
      new THREE.CylinderGeometry(1.8, 1.8, 3.2, 12).translate(0, 0, 0),
      new THREE.ConeGeometry(2, 1.4, 12).translate(0, 2.3, 0),
      new THREE.CylinderGeometry(0.12, 0.12, 3, 4).translate(1.3, -3, 1.3),
      new THREE.CylinderGeometry(0.12, 0.12, 3, 4).translate(-1.3, -3, -1.3),
      new THREE.CylinderGeometry(0.12, 0.12, 3, 4).translate(1.3, -3, -1.3),
      new THREE.CylinderGeometry(0.12, 0.12, 3, 4).translate(-1.3, -3, 1.3),
    ]);
    const tankMesh = new THREE.InstancedMesh(tankGeo, withCutaway(new THREE.MeshStandardMaterial({ color: 0x6b4c36, roughness: 0.9 })), tanks.length);
    tanks.forEach((mm, i) => tankMesh.setMatrixAt(i, mm));
    buildings.add(tankMesh);
  }

  // Red lights on the tallest towers and cranes blink together (added below).
  const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff2020 });
  beaconMat.toneMapped = false;

  // ---- Street lights: two per crossing, each with a warm pool on the ground.
  const poleGeo = mergeGeometries([
    new THREE.CylinderGeometry(0.13, 0.18, 8, 6).translate(0, 4, 0),
    new THREE.BoxGeometry(2.6, 0.16, 0.16).translate(-1.2, 7.9, 0),
  ]);
  // A thin glowing lens under the arm; a flat bright box read as a sticker up close.
  const lampGeo = new THREE.BoxGeometry(0.7, 0.08, 0.32).translate(0, -0.1, 0);
  // Each light: where the pole stands and which way its arm reaches (towards the road).
  const lights: Array<{ p: THREE.Vector3; yaw: number }> = [];
  const yawTo = (dx: number, dz: number) => Math.atan2(dz, -dx);
  for (let i = 0; i <= city.n; i++) {
    for (let j = 0; j <= city.n; j++) {
      const cx = roadCenter(city, i);
      const cz = roadCenter(city, j);
      lights.push({ p: new THREE.Vector3(cx + half + 0.8, 0, cz + half + 0.8), yaw: yawTo(-1, -1) });
      lights.push({ p: new THREE.Vector3(cx - half - 0.8, 0, cz - half - 0.8), yaw: yawTo(1, 1) });
    }
  }
  for (let i = 0; i <= city.n; i++) {
    for (let k = 0; k < city.n; k++) {
      const c = roadCenter(city, i);
      const mid = roadCenter(city, k) + step / 2;
      lights.push({ p: new THREE.Vector3(c + half + 0.8, 0, mid), yaw: yawTo(-1, 0) });
      lights.push({ p: new THREE.Vector3(mid, 0, c - half - 0.8), yaw: yawTo(0, 1) });
    }
  }
  const poles = new THREE.InstancedMesh(poleGeo, new THREE.MeshStandardMaterial({ color: 0x4a505b, roughness: 0.6, metalness: 0.4 }), lights.length);
  const lampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffb060).multiplyScalar(1.6) });
  lampMat.toneMapped = false;
  const lamps = new THREE.InstancedMesh(lampGeo, lampMat, lights.length);
  const poolMat = new THREE.MeshBasicMaterial({
    // Normal blending tints the ground sodium orange. Added light stacked up where
    // the pools of a crossing overlap and turned snowy sidewalks into a white glare.
    map: radial("rgba(255,140,55,0.32)", "rgba(255,130,40,0)"),
    transparent: true,
    depthWrite: false,
  });
  const pools = new THREE.InstancedMesh(new THREE.PlaneGeometry(15, 15).rotateX(-Math.PI / 2), poolMat, lights.length);
  // Soft cones of light under each lamp, where the falling snow catches the glow.
  const coneMat = new THREE.MeshBasicMaterial({
    color: 0xff9a40,
    transparent: true,
    opacity: 0.05,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const cones = new THREE.InstancedMesh(new THREE.ConeGeometry(3.4, 7.7, 16, 1, true), coneMat, lights.length);
  const up = new THREE.Vector3(0, 1, 0);
  const lampHeads: THREE.Vector3[] = [];
  lights.forEach(({ p, yaw }, k) => {
    // The pole's arm runs along local -x; turn it to face the road.
    q.setFromAxisAngle(up, yaw);
    m.compose(p, q, sc.set(1, 1, 1));
    poles.setMatrixAt(k, m);
    const arm = new THREE.Vector3(-2.4, 7.75, 0).applyQuaternion(q).add(p);
    m.compose(arm, q, sc.set(1, 1, 1));
    lamps.setMatrixAt(k, m);
    lampHeads.push(arm.clone());
    m.compose(new THREE.Vector3(arm.x, 0.32, arm.z), new THREE.Quaternion(), sc.set(1, 1, 1));
    pools.setMatrixAt(k, m);
    m.compose(new THREE.Vector3(arm.x, 3.85, arm.z), new THREE.Quaternion(), sc.set(1, 1, 1));
    cones.setMatrixAt(k, m);
    glints.push({ x: arm.x, z: arm.z + 1, color: new THREE.Color(0xffb46e).multiplyScalar(0.7), w: 1.6, len: 10 });
  });
  // The solid cone shapes read as props, not light, so they stay out of the scene.
  void cones;
  group.add(poles, lamps, pools);

  // ---- Holiday lights strung across downtown streets.
  const bulbs: Array<{ p: THREE.Vector3; c: THREE.Color }> = [];
  // One warm white, so the street reads as calm, not a party.
  const bulbColors = [0xffe2b0, 0xffd08a].map((h) => new THREE.Color(h));
  const downtownBlocks = city.blocks.filter((b) => b.district === "downtown");
  for (const b of downtownBlocks) {
    for (let s = 0; s < 3; s++) {
      const t = b.rect.minX + 8 + (s * (city.blockSize - 16)) / 2;
      // Strings across the road north of the block.
      const z0 = b.rect.minZ - city.roadWidth - SIDE + 1;
      const z1 = b.rect.minZ + SIDE - 1;
      for (let k = 0; k <= 16; k++) {
        const u = k / 16;
        const y = 9 - Math.sin(u * Math.PI) * 1.6;
        bulbs.push({ p: new THREE.Vector3(t, y, z0 + (z1 - z0) * u), c: bulbColors[(k + s) % bulbColors.length] });
      }
    }
  }
  if (bulbs.length) {
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    bulbMat.toneMapped = false;
    const bulbMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.16, 6, 4), bulbMat, bulbs.length);
    bulbs.forEach((bb, i) => {
      bulbMesh.setMatrixAt(i, m.makeTranslation(bb.p.x, bb.p.y, bb.p.z));
      bulbMesh.setColorAt(i, bb.c.clone().multiplyScalar(1.4));
    });
    group.add(bulbMesh);
  }

  // ---- The ravine park: snowy pines, path lamps and one big lit tree.
  const ravine = city.blocks.filter((b) => b.district === "ravine");
  const pines: THREE.Matrix4[] = [];
  for (const b of ravine) {
    for (let t = 0; t < 14; t++) {
      const x = b.rect.minX + 3 + rnd() * (b.rect.maxX - b.rect.minX - 6);
      const z = b.rect.minZ + 3 + rnd() * (b.rect.maxZ - b.rect.minZ - 6);
      const s = 0.7 + rnd() * 0.8;
      pines.push(new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * 6), new THREE.Vector3(s, s, s)));
    }
  }
  const pineGeo = mergeGeometries([
    colorize(new THREE.CylinderGeometry(0.25, 0.35, 1.6, 5).translate(0, 0.8, 0), new THREE.Color(0x3b2a20)),
    colorize(new THREE.ConeGeometry(2.6, 3.6, 7).translate(0, 2.8, 0), new THREE.Color(0x1d3a2c)),
    colorize(new THREE.ConeGeometry(2.0, 3.0, 7).translate(0, 4.6, 0), new THREE.Color(0x24483a)),
    colorize(new THREE.ConeGeometry(1.3, 2.4, 7).translate(0, 6.3, 0), new THREE.Color(0x2c5446)),
    colorize(new THREE.ConeGeometry(0.75, 1.1, 7).translate(0, 7.4, 0), new THREE.Color(0xf2f6fb)),
  ]);
  const pineMesh = new THREE.InstancedMesh(pineGeo, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1 }), pines.length);
  pines.forEach((mm, i) => pineMesh.setMatrixAt(i, mm));
  group.add(pineMesh);
  if (ravine.length) {
    const mid = ravine[Math.floor(ravine.length / 2)];
    const tx = (mid.rect.minX + mid.rect.maxX) / 2;
    const tz = (mid.rect.minZ + mid.rect.maxZ) / 2;
    const big = new THREE.Mesh(pineGeo.clone().scale(2.4, 2.4, 2.4), new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true }));
    big.position.set(tx, 0, tz);
    group.add(big);
    const lightsMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    lightsMat.toneMapped = false;
    const treeLights = new THREE.InstancedMesh(new THREE.SphereGeometry(0.18, 6, 4), lightsMat, 90);
    for (let k = 0; k < 90; k++) {
      const h = 2 + (k / 90) * 15;
      const r = 6.2 * (1 - h / 19) + 0.3;
      const a = k * 0.9;
      treeLights.setMatrixAt(k, m.makeTranslation(tx + Math.cos(a) * r, h, tz + Math.sin(a) * r));
      treeLights.setColorAt(k, bulbColors[k % bulbColors.length].clone().multiplyScalar(1.6));
    }
    group.add(treeLights);
    const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.9), lampMat);
    star.position.set(tx, 19.5, tz);
    group.add(star);
    const glow = new THREE.Mesh(
      new THREE.PlaneGeometry(26, 26).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: radial("rgba(255,210,150,0.5)", "rgba(255,210,150,0)"), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    glow.position.set(tx, 0.35, tz);
    group.add(glow);
  }

  // ---- The port: cranes and stacked containers on the pier.
  const containers: Array<{ m: THREE.Matrix4; c: THREE.Color }> = [];
  const contColors = [0xb03a2e, 0x2e6bb0, 0xd08a1a, 0x3a8a4a, 0x8a8f96, 0x6b2e8a].map((h) => new THREE.Color(h));
  for (let x = 20; x < S - 20; x += 14) {
    if (rnd() < 0.35) continue;
    const stack = 1 + Math.floor(rnd() * 3);
    for (let s = 0; s < stack; s++) {
      containers.push({
        m: new THREE.Matrix4().compose(new THREE.Vector3(x + (rnd() - 0.5) * 2, 1.45 + s * 2.6, S + 8 + rnd() * 6), new THREE.Quaternion(), new THREE.Vector3(12, 2.6, 2.5)),
        c: contColors[Math.floor(rnd() * contColors.length)],
      });
    }
  }
  const contMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.7 }), containers.length);
  containers.forEach((cc, i) => {
    contMesh.setMatrixAt(i, cc.m);
    contMesh.setColorAt(i, cc.c);
  });
  group.add(contMesh);
  const craneGeo = mergeGeometries([
    new THREE.BoxGeometry(1.2, 34, 1.2).translate(-5, 17, -4),
    new THREE.BoxGeometry(1.2, 34, 1.2).translate(5, 17, -4),
    new THREE.BoxGeometry(1.2, 34, 1.2).translate(-5, 17, 4),
    new THREE.BoxGeometry(1.2, 34, 1.2).translate(5, 17, 4),
    new THREE.BoxGeometry(12, 2, 46).translate(0, 34, 12),
    new THREE.BoxGeometry(5, 4, 5).translate(0, 31, -2),
  ]);
  const craneMat = new THREE.MeshStandardMaterial({ color: 0xc9561c, roughness: 0.6 });
  for (let x = 60; x < S; x += 150) {
    const crane = new THREE.Mesh(craneGeo, craneMat);
    crane.position.set(x, 0, S + 12);
    group.add(crane);
    beacons.push(new THREE.Vector3(x, 35.5, S + 34));
  }
  const beaconMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.5, 8, 6), beaconMat, beacons.length);
  beacons.forEach((p, i) => beaconMesh.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z)));
  buildings.add(beaconMesh);

  // The city goes on past the map edge: a ring of lit towers in the haze.
  const far: THREE.BufferGeometry[] = [];
  const farTile: [number, number] = styles.downtown.tile;
  const place = (x: number, z: number) => {
    const fw = 18 + rnd() * 26;
    const fd = 18 + rnd() * 26;
    const fh = 18 + rnd() * 60;
    const fg = wallBox(fw, fh, fd, farTile, rnd(), 0);
    fg.translate(x, fh / 2, z);
    far.push(colorize(fg, new THREE.Color().setHSL(0, 0, 0.6 + rnd() * 0.3)));
  };
  for (let x = -260; x < S + 260; x += 36 + rnd() * 20) {
    place(x, -40 - rnd() * 200);
  }
  for (let z = 0; z < S + 10; z += 36 + rnd() * 20) {
    place(-40 - rnd() * 200, z);
    place(S + 40 + rnd() * 200, z);
  }
  group.add(
    new THREE.Mesh(
      mergeGeometries(far),
      new THREE.MeshStandardMaterial({ map: styles.downtown.map, emissiveMap: styles.downtown.glow, emissive: 0xffffff, emissiveIntensity: 0.7, vertexColors: true, roughness: 0.6 }),
    ),
  );

  // Manhole steam vents in the busier districts.
  const vents: THREE.Vector3[] = [];
  for (const b of city.blocks) {
    if (b.district === "ravine" || b.district === "port") continue;
    if (rnd() < (b.district === "downtown" ? 0.9 : 0.35)) {
      vents.push(new THREE.Vector3(b.rect.minX + 6 + rnd() * (city.blockSize - 12), 0.2, b.rect.minZ - city.roadWidth / 2 + (rnd() - 0.5) * 4));
    }
  }

  return {
    group,
    buildings,
    road,
    lamps: lampHeads,
    lots: parts.filter((b) => b.district !== "ravine"),
    chimneys,
    vents,
    walks,
    update(time: number) {
      signTime.value = time;
      beaconMat.color.setScalar(Math.sin(time * 2.4) > 0.3 ? 3 : 0.15).multiply(new THREE.Color(1, 0.1, 0.1));
    },
  };
}
