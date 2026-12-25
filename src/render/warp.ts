import * as THREE from "three";
import { warpGLSL, WARP } from "../core/warp";

/**
 * Draw the city bent. Every built-in material moves its vertices by the city
 * bend (see core/warp.ts) after the model matrix, so streets and blocks curve
 * while the city data and the physics stay on the grid. A material with the
 * NO_WARP define is left alone; cars use it, so they keep their true shape and
 * are placed at their bent position by hand.
 */
let installed = false;
export function installCityWarp() {
  if (installed || WARP.a === 0) return;
  installed = true;
  const C = THREE.ShaderChunk as Record<string, string>;
  C.common += warpGLSL();
  C.project_vertex = C.project_vertex.replace(
    "mvPosition = modelViewMatrix * mvPosition;",
    `#ifdef NO_WARP
mvPosition = modelViewMatrix * mvPosition;
#else
{ vec4 wpW = modelMatrix * mvPosition; wpW.xz += cityWarp(wpW.xz); mvPosition = viewMatrix * wpW; }
#endif`,
  );
  C.worldpos_vertex = C.worldpos_vertex.replace(
    "worldPosition = modelMatrix * worldPosition;",
    `worldPosition = modelMatrix * worldPosition;
#ifndef NO_WARP
	worldPosition.xz += cityWarp(worldPosition.xz);
#endif`,
  );
}

const depthNoWarp = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
depthNoWarp.defines = { NO_WARP: "" };
const distNoWarp = new THREE.MeshDistanceMaterial();
distNoWarp.defines = { NO_WARP: "" };

/** Mark a material as one the bend must not move. */
export function noWarpMaterial<M extends THREE.Material>(m: M): M {
  const d = ((m as unknown as { defines?: Record<string, string> }).defines ??= {});
  if (!("NO_WARP" in d)) {
    d.NO_WARP = "";
    m.needsUpdate = true;
  }
  return m;
}

/** Keep a whole object (a car) out of the bend; call again when its model loads. */
export function unwarp(root: THREE.Object3D) {
  if (WARP.a === 0) return;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.userData.noWarp === mesh.material) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) noWarpMaterial(m);
    mesh.customDepthMaterial = depthNoWarp;
    mesh.customDistanceMaterial = distNoWarp;
    mesh.userData.noWarp = mesh.material;
  });
}

/**
 * Split long triangles so a bent street follows a smooth curve, not a few
 * straight cuts. Only the ground-plane (x, z) length counts, after the mesh's
 * own turn (a road plane lies on its back). Small triangles are copied as they are.
 */
export function tessellateXZ(src: THREE.BufferGeometry, maxLen = 6, orient?: THREE.Matrix4): THREE.BufferGeometry {
  const geo = src.index ? src.toNonIndexed() : src;
  if (geo.groups.length > 1) return geo; // several materials: leave it whole rather than mix them.
  const names = Object.keys(geo.attributes);
  const attrs = names.map((n) => geo.getAttribute(n) as THREE.BufferAttribute);
  if (attrs.some((a) => (a as unknown as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute)) return geo;
  const sizes = attrs.map((a) => a.itemSize);
  const data = attrs.map((a) => a.array as ArrayLike<number>);
  const P = data[names.indexOf("position")];
  const e = orient ? orient.elements : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  const len = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    const x = ax - bx, y = ay - by, z = az - bz;
    return Math.hypot(e[0] * x + e[4] * y + e[8] * z, e[2] * x + e[6] * y + e[10] * z);
  };
  const L2 = maxLen;
  const count = P.length / 3;
  let needs = false;
  for (let t = 0; t < count && !needs; t += 3) {
    const i = t * 3;
    if (len(P[i], P[i + 1], P[i + 2], P[i + 3], P[i + 4], P[i + 5]) > L2 || len(P[i + 3], P[i + 4], P[i + 5], P[i + 6], P[i + 7], P[i + 8]) > L2 || len(P[i + 6], P[i + 7], P[i + 8], P[i], P[i + 1], P[i + 2]) > L2) needs = true;
  }
  if (!needs) return geo;

  const out: number[][] = names.map(() => []);
  const pi = names.indexOf("position");
  // A vertex is one flat array of all its attributes, attribute after attribute.
  const stride = sizes.reduce((a, b) => a + b, 0);
  const offs: number[] = [];
  sizes.reduce((o, s2, k) => ((offs[k] = o), o + s2), 0);
  const read = (v: number) => {
    const r = new Array<number>(stride);
    for (let k = 0; k < names.length; k++) for (let c = 0; c < sizes[k]; c++) r[offs[k] + c] = data[k][v * sizes[k] + c];
    return r;
  };
  const emit = (v: number[]) => {
    for (let k = 0; k < names.length; k++) for (let c = 0; c < sizes[k]; c++) out[k].push(v[offs[k] + c]);
  };
  const po = offs[pi];
  const d = (a: number[], b: number[]) => len(a[po], a[po + 1], a[po + 2], b[po], b[po + 1], b[po + 2]);
  const mid = (a: number[], b: number[]) => a.map((x, i) => (x + b[i]) / 2);
  const split = (a: number[], b: number[], c: number[], depth: number): void => {
    const ab = d(a, b), bc = d(b, c), ca = d(c, a);
    const m = Math.max(ab, bc, ca);
    if (m <= maxLen || depth > 24) return void (emit(a), emit(b), emit(c));
    if (m === ab) { const p = mid(a, b); split(a, p, c, depth + 1); split(p, b, c, depth + 1); }
    else if (m === bc) { const p = mid(b, c); split(a, b, p, depth + 1); split(a, p, c, depth + 1); }
    else { const p = mid(c, a); split(a, b, p, depth + 1); split(p, b, c, depth + 1); }
  };
  for (let t = 0; t < count; t += 3) {
    const i = t * 3;
    const small = len(P[i], P[i + 1], P[i + 2], P[i + 3], P[i + 4], P[i + 5]) <= maxLen && len(P[i + 3], P[i + 4], P[i + 5], P[i + 6], P[i + 7], P[i + 8]) <= maxLen && len(P[i + 6], P[i + 7], P[i + 8], P[i], P[i + 1], P[i + 2]) <= maxLen;
    if (small) {
      for (let k = 0; k < names.length; k++) {
        const s2 = sizes[k], arr = data[k], o = out[k];
        for (let j = t * s2; j < (t + 3) * s2; j++) o.push(arr[j]);
      }
    } else split(read(t), read(t + 1), read(t + 2), 0);
  }

  const res = new THREE.BufferGeometry();
  names.forEach((n, k) => res.setAttribute(n, new THREE.BufferAttribute(new Float32Array(out[k]), sizes[k], attrs[k].normalized)));
  const nrm = res.getAttribute("normal");
  if (nrm) for (let i = 0; i < nrm.count; i++) {
    const x = nrm.getX(i), y = nrm.getY(i), z = nrm.getZ(i);
    const l = Math.hypot(x, y, z) || 1;
    nrm.setXYZ(i, x / l, y / l, z / l);
  }
  return res;
}

const done = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();

/** Make a built chunk follow the bend: split long triangles and widen the culling spheres. */
export const warpStats = { ms: 0, chunks: 0, tris: 0 };
export function prepareWarped(root: THREE.Object3D, maxLen = 9) {
  if (WARP.a === 0) return;
  const t0 = performance.now();
  const pad = WARP.a + 2;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || (mesh as unknown as THREE.SkinnedMesh).isSkinnedMesh) return;
    if (!(mesh as unknown as THREE.InstancedMesh).isInstancedMesh) {
      let g = done.get(mesh.geometry);
      // Only flat ground pieces (plates, curbs, paint, the road) need the extra points:
      // they meet each other along long edges. Buildings and props keep their own.
      if (!g) {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        const bb = mesh.geometry.boundingBox!;
        mesh.updateMatrix();
        const size = bb.getSize(new THREE.Vector3()).applyMatrix4(new THREE.Matrix4().extractRotation(mesh.matrix));
        if (Math.abs(size.y) > 1.6) {
          g = mesh.geometry;
          done.set(g, g);
        }
      }
      if (!g) {
        mesh.updateMatrix();
        const orient = new THREE.Matrix4().extractRotation(mesh.matrix);
        g = tessellateXZ(mesh.geometry, maxLen, orient);
        warpStats.tris += g.getAttribute("position").count / 3;
        done.set(mesh.geometry, g);
        done.set(g, g);
      }
      mesh.geometry = g;
      g.computeBoundingSphere();
      if (g.boundingSphere && !g.userData.padded) {
        g.boundingSphere.radius += pad;
        g.userData.padded = true;
      }
    } else {
      const im = mesh as unknown as THREE.InstancedMesh;
      im.computeBoundingSphere();
      if (im.boundingSphere) im.boundingSphere.radius += pad;
    }
  });
  warpStats.ms += performance.now() - t0;
  warpStats.chunks++;
}
