import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { City } from "../city/city";
import { buildSkyways } from "./skyway";

/**
 * What makes the streets more than a grid: curved park roads, roadworks that
 * close a street, sheets of black ice and jump ramps. Built per chunk; each
 * piece is drawn only by the chunk that holds its centre, so chunk edges do
 * not draw it twice.
 */
const asphalt = new THREE.MeshStandardMaterial({ color: 0x1d1f24, roughness: 0.62, metalness: 0.05 });
const paint = new THREE.MeshStandardMaterial({ color: 0xd8d3c4, roughness: 0.7 });
const barrierMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55 });
const coneMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5 });
export const beaconMat = new THREE.MeshStandardMaterial({ color: 0x331a00, emissive: 0xff9a20, emissiveIntensity: 3, toneMapped: false });
const iceMat = new THREE.MeshPhysicalMaterial({
  color: 0xbfd8ee,
  roughness: 0.04,
  metalness: 0.1,
  clearcoat: 1,
  clearcoatRoughness: 0.03,
  transparent: true,
  opacity: 0.42,
  depthWrite: false,
});
const rampMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.15 });

function paintStripes(geo: THREE.BufferGeometry, axis: "x" | "z", every: number, a: THREE.Color, b: THREE.Color) {
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  const col = new Float32Array(pos.count * 3);
  // Colour by face centre so stripes are crisp.
  const idx = geo.index;
  const tris = idx ? idx.count / 3 : pos.count / 3;
  for (let t = 0; t < tris; t++) {
    const v = [0, 1, 2].map((k) => (idx ? idx.getX(t * 3 + k) : t * 3 + k));
    const c = v.reduce((s, i) => s + (axis === "x" ? pos.getX(i) : pos.getZ(i)), 0) / 3;
    const pick = Math.floor(c / every) % 2 === 0 ? a : b;
    for (const i of v) col.set([pick.r, pick.g, pick.b], i * 3);
  }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return geo.index ? geo.toNonIndexed() : geo;
}

function colorAll(geo: THREE.BufferGeometry, c: THREE.Color) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const n = g.getAttribute("position").count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return g;
}

const ORANGE = new THREE.Color(0xe2541a);
const WHITE = new THREE.Color(0xeeeeee);
const YELLOW = new THREE.Color(0xe0b018);
const BLACK = new THREE.Color(0x151515);

export function buildRoadFeatures(city: City): THREE.Group {
  const group = new THREE.Group();
  const step = city.blockSize + city.roadWidth;
  const x0 = city.i0 * step;
  const z0 = city.j0 * step;
  const x1 = (city.i0 + city.n) * step;
  const z1 = (city.j0 + city.n) * step;
  const mine = (x: number, z: number) => x >= x0 && x < x1 && z >= z0 && z < z1;

  // ---- Curved park roads, with a painted edge line on each side.
  const road: THREE.BufferGeometry[] = [];
  const lines: THREE.BufferGeometry[] = [];
  for (const a of city.arcs) {
    const mx = a.cx + Math.cos((a.a0 + a.a1) / 2) * a.r;
    const mz = a.cz + Math.sin((a.a0 + a.a1) / 2) * a.r;
    if (!mine(mx, mz)) continue;
    // RingGeometry lies in XY; rotated flat, angle t points at (cos t, -sin t), so mirror the range.
    const g = new THREE.RingGeometry(a.r - a.w / 2, a.r + a.w / 2, 40, 1, -a.a1, a.a1 - a.a0);
    g.rotateX(-Math.PI / 2).translate(a.cx, 0.33, a.cz);
    road.push(g);
    for (const off of [-a.w / 2 + 0.5, a.w / 2 - 0.5]) {
      const l = new THREE.RingGeometry(a.r + off - 0.09, a.r + off + 0.09, 40, 1, -a.a1, a.a1 - a.a0);
      l.rotateX(-Math.PI / 2).translate(a.cx, 0.345, a.cz);
      lines.push(l);
    }
  }
  if (road.length) group.add(new THREE.Mesh(mergeGeometries(road), asphalt));
  if (lines.length) group.add(new THREE.Mesh(mergeGeometries(lines), paint));

  // ---- Roadworks: a row of striped barriers, cones in front and behind, amber beacons.
  const bars: THREE.BufferGeometry[] = [];
  const cones: THREE.BufferGeometry[] = [];
  const lights: THREE.BufferGeometry[] = [];
  const coneShape = new THREE.ConeGeometry(0.28, 0.75, 10);
  for (const w of city.works) {
    const cx = (w.rect.minX + w.rect.maxX) / 2;
    const cz = (w.rect.minZ + w.rect.maxZ) / 2;
    if (!mine(cx, cz)) continue;
    const across = w.ns ? w.rect.maxX - w.rect.minX : w.rect.maxZ - w.rect.minZ;
    const b = new THREE.BoxGeometry(across, 1.05, 0.7, 12, 1, 1);
    let striped = paintStripes(b, "x", across / 6, ORANGE, WHITE);
    if (!w.ns) striped.rotateY(Math.PI / 2);
    striped.translate(cx, 0.53, cz);
    bars.push(striped);
    for (let k = -2; k <= 2; k++) {
      for (const side of [-1, 1]) {
        const c = colorAll(coneShape.clone(), k % 2 === 0 ? ORANGE : WHITE);
        const along = side * 2.4;
        const acrossOff = k * (across / 5.5);
        c.translate(w.ns ? cx + acrossOff : cx + along, 0.38, w.ns ? cz + along : cz + acrossOff);
        cones.push(c);
      }
      if (k === -2 || k === 2) {
        const l = new THREE.BoxGeometry(0.22, 0.22, 0.22);
        const off = k * (across / 5.5);
        l.translate(w.ns ? cx + off : cx, 1.2, w.ns ? cz : cz + off);
        lights.push(l);
      }
    }
  }
  if (bars.length) {
    const m = new THREE.Mesh(mergeGeometries(bars), barrierMat);
    group.add(m);
  }
  if (cones.length) group.add(new THREE.Mesh(mergeGeometries(cones), coneMat));
  if (lights.length) group.add(new THREE.Mesh(mergeGeometries(lights), beaconMat));

  // ---- Black ice: a thin glossy sheet that catches every light.
  const ice: THREE.BufferGeometry[] = [];
  for (const r of city.ice) {
    const cx = (r.minX + r.maxX) / 2;
    const cz = (r.minZ + r.maxZ) / 2;
    if (!mine(cx, cz)) continue;
    const g = new THREE.PlaneGeometry(r.maxX - r.minX, r.maxZ - r.minZ, 1, 1).rotateX(-Math.PI / 2);
    g.translate(cx, 0.03, cz);
    ice.push(g);
  }
  if (ice.length) {
    const m = new THREE.Mesh(mergeGeometries(ice), iceMat);
    m.renderOrder = 1;
    group.add(m);
  }

  // ---- Ramps: a striped steel wedge rising toward its direction.
  const ramps: THREE.BufferGeometry[] = [];
  for (const r of city.ramps) {
    const cx = (r.rect.minX + r.rect.maxX) / 2;
    const cz = (r.rect.minZ + r.rect.maxZ) / 2;
    if (!mine(cx, cz)) continue;
    // A steel wedge rising toward +x: yellow and black bands across the slope,
    // grey sides and back, so it reads as a ramp from any side.
    const g = rampGeometry();
    g.rotateY(-Math.atan2(r.dir.z, r.dir.x));
    g.translate(cx, 0.02, cz);
    ramps.push(g);
  }
  if (ramps.length) group.add(new THREE.Mesh(mergeGeometries(ramps), rampMat));

  // ---- Raised roads.
  group.add(buildSkyways(city, mine));

  return group;
}

const STEEL = new THREE.Color(0x5b6068);
const STEEL_DARK = new THREE.Color(0x3a3e45);

/** The ramp wedge: 4.4 m long (x), 4.2 m wide (z), 0.95 m high at the far end. */
function rampGeometry(): THREE.BufferGeometry {
  const L = 2.2, W = 2.1, H = 0.95, BANDS = 8;
  const pos: number[] = [];
  const col: number[] = [];
  const tri = (a: number[], b: number[], c: number[], k: THREE.Color) => {
    pos.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) col.push(k.r, k.g, k.b);
  };
  const quad = (a: number[], b: number[], c: number[], d: number[], k: THREE.Color) => (tri(a, b, c, k), tri(a, c, d, k));
  const y = (x: number) => ((x + L) / (2 * L)) * H;
  for (let i = 0; i < BANDS; i++) {
    const x0 = -L + (2 * L * i) / BANDS;
    const x1 = -L + (2 * L * (i + 1)) / BANDS;
    quad([x0, y(x0), W], [x1, y(x1), W], [x1, y(x1), -W], [x0, y(x0), -W], i % 2 === 0 ? YELLOW : BLACK);
  }
  tri([-L, 0, W], [L, 0, W], [L, H, W], STEEL);
  tri([-L, 0, -W], [L, H, -W], [L, 0, -W], STEEL);
  quad([L, 0, W], [L, 0, -W], [L, H, -W], [L, H, W], STEEL_DARK);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(new Array((pos.length / 3) * 2).fill(0), 2));
  g.computeVertexNormals();
  return g;
}
