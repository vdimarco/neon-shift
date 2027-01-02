import * as THREE from "three";
import { SKY_SLAB, type City, type Skyway, skySurface } from "../city/city";

/**
 * Raised roads: an asphalt deck on a concrete structure, with rails, painted
 * lines, glowing strips along the rails and pillars underneath. Built from the
 * same numbers the car physics uses, so the drawn road is the driven one.
 */
const concrete = new THREE.Color(0x737980);
const concreteDark = new THREE.Color(0x4c5158);
const tarmac = new THREE.Color(0x2b2e34);
const white = new THREE.Color(0xd8d6cf);
const yellow = new THREE.Color(0xd9a21c);

const deckMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.04 });
const glowMat = new THREE.MeshBasicMaterial({ color: 0xffa040, toneMapped: false });
const pillarMat = new THREE.MeshStandardMaterial({ color: 0x6d737b, roughness: 0.9 });

type V3 = [number, number, number];

class Builder {
  pos: number[] = [];
  col: number[] = [];
  /** A flat quad a b c d, turned to face `out`. */
  quad(a: V3, b: V3, c: V3, d: V3, color: THREE.Color, out: V3) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const flip = nx * out[0] + ny * out[1] + nz * out[2] < 0;
    const tris = flip ? [a, c, b, a, d, c] : [a, b, c, a, c, d];
    for (const p of tris) {
      this.pos.push(...p);
      this.col.push(color.r, color.g, color.b);
    }
  }
  geometry(withColor = true): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    if (withColor) g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.computeVertexNormals();
    return g;
  }
}

function buildOne(s: Skyway, body: Builder, glow: Builder) {
  // Local (t along, lat across, y up) to grid space.
  const P = (t: number, lat: number, y: number): V3 => (s.ns ? [s.line + lat, y, t] : [t, y, s.line + lat]);
  const OUT_LAT = (sign: number): V3 => (s.ns ? [sign, 0, 0] : [0, 0, sign]);
  const OUT_T = (sign: number): V3 => (s.ns ? [0, 0, sign] : [sign, 0, 0]);
  const UP: V3 = [0, 1, 0];
  const DOWN: V3 = [0, -1, 0];
  const half = s.w / 2;
  const deckFrom = s.t0 + s.ramp;
  const deckTo = s.t1 - s.ramp;
  const bottom = (t: number) => (t > deckFrom + 0.01 && t < deckTo - 0.01 ? s.h - SKY_SLAB : 0);
  const N = Math.ceil((s.t1 - s.t0) / 4);
  const ts: number[] = [];
  for (let k = 0; k <= N; k++) ts.push(s.t0 + ((s.t1 - s.t0) * k) / N);
  // Make sure the ramp ends are cut exactly, so the deck underside is square.
  for (const t of [deckFrom, deckTo]) if (!ts.some((x) => Math.abs(x - t) < 0.01)) ts.push(t);
  ts.sort((a, b) => a - b);

  for (let k = 0; k < ts.length - 1; k++) {
    const a = ts[k], b = ts[k + 1];
    const ya = skySurface(s, a), yb = skySurface(s, b);
    const m = (a + b) / 2;
    // Road surface.
    body.quad(P(a, -half, ya), P(b, -half, yb), P(b, half, yb), P(a, half, ya), tarmac, UP);
    // Edge lines and a dashed centre line, just above the asphalt.
    for (const e of [-1, 1]) {
      const l0 = e * (half - 0.75), l1 = e * (half - 0.6);
      body.quad(P(a, l0, ya + 0.02), P(b, l0, yb + 0.02), P(b, l1, yb + 0.02), P(a, l1, ya + 0.02), white, UP);
    }
    if (k % 2 === 0) body.quad(P(a, -0.09, ya + 0.02), P(b, -0.09, yb + 0.02), P(b, 0.09, yb + 0.02), P(a, 0.09, ya + 0.02), yellow, UP);
    // Sides of the structure, down to the ground on the ramps and to the slab under the deck.
    const ba = bottom(m) === 0 ? 0 : s.h - SKY_SLAB;
    for (const e of [-1, 1]) {
      const l = e * half;
      body.quad(P(a, l, ba), P(b, l, ba), P(b, l, yb), P(a, l, ya), concrete, OUT_LAT(e));
    }
    if (bottom(m) > 0) body.quad(P(a, -half, ba), P(b, -half, ba), P(b, half, ba), P(a, half, ba), concreteDark, DOWN);
    // Rails: a low concrete wall on each edge, with a glowing strip on top.
    for (const e of [-1, 1]) {
      const lo = e * half, li = e * (half - 0.3);
      const ra = ya + 0.9, rb = yb + 0.9;
      body.quad(P(a, lo, ya), P(b, lo, yb), P(b, lo, rb), P(a, lo, ra), concrete, OUT_LAT(e));
      body.quad(P(a, li, ya), P(b, li, yb), P(b, li, rb), P(a, li, ra), concrete, OUT_LAT(-e));
      body.quad(P(a, lo, ra), P(b, lo, rb), P(b, li, rb), P(a, li, ra), concreteDark, UP);
      const g0 = e * (half - 0.12), g1 = e * (half - 0.18);
      glow.quad(P(a, g0, ra + 0.01), P(b, g0, rb + 0.01), P(b, g1, rb + 0.01), P(a, g1, ra + 0.01), white, UP);
    }
  }
  // Where each ramp meets the deck, the solid ramp ends in a wall under the slab.
  for (const [t, out] of [[deckFrom, 1], [deckTo, -1]] as const) {
    const top = s.h - SKY_SLAB;
    body.quad(P(t, -half, 0), P(t, half, 0), P(t, half, top), P(t, -half, top), concreteDark, OUT_T(out));
  }
}

export function buildSkyways(city: City, mine: (x: number, z: number) => boolean): THREE.Group {
  const group = new THREE.Group();
  const body = new Builder();
  const glow = new Builder();
  const pillarGeos: THREE.BufferGeometry[] = [];
  for (const s of city.skyways ?? []) {
    const mid = (s.t0 + s.t1) / 2;
    if (!(s.ns ? mine(s.line, mid) : mine(mid, s.line))) continue;
    buildOne(s, body, glow);
    for (const p of city.pillars ?? []) {
      const cx = (p.minX + p.maxX) / 2, cz = (p.minZ + p.maxZ) / 2;
      const on = s.ns ? Math.abs(cx - s.line) < 0.1 && cz > s.t0 && cz < s.t1 : Math.abs(cz - s.line) < 0.1 && cx > s.t0 && cx < s.t1;
      if (!on) continue;
      const hgt = s.h - SKY_SLAB;
      pillarGeos.push(new THREE.BoxGeometry(p.maxX - p.minX, hgt, p.maxZ - p.minZ).translate(cx, hgt / 2, cz));
    }
  }
  if (body.pos.length) {
    const deck = new THREE.Mesh(body.geometry(), deckMat);
    deck.castShadow = true;
    deck.receiveShadow = true;
    group.add(deck);
    group.add(new THREE.Mesh(glow.geometry(false), glowMat));
  }
  if (pillarGeos.length) {
    const g = pillarGeos.length === 1 ? pillarGeos[0] : mergeBoxes(pillarGeos);
    const pillars = new THREE.Mesh(g, pillarMat);
    pillars.castShadow = true;
    group.add(pillars);
  }
  return group;
}

function mergeBoxes(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  for (const g of list) {
    const ng = g.index ? g.toNonIndexed() : g;
    pos.push(...Array.from(ng.getAttribute("position").array as ArrayLike<number>));
    nrm.push(...Array.from(ng.getAttribute("normal").array as ArrayLike<number>));
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  return out;
}
