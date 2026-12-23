import { warpGLSL } from "../core/warp";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import * as THREE from "three";
import { Outfit, bagGeometry, cutGeometry, headGeometry, pickOutfit, scarfGeometry, umbrellaGeometry, withRim } from "./outfits";
import { L_FOOT, L_HAND, L_HIP, L_SH, NECK, PELVIS, R_FOOT, R_HAND, R_HIP, R_SH, Ragdoll } from "./ragdoll";
import { Rect } from "../core/math";
import { painter, puff } from "./textures";
import { WorldInfo } from "./world";

// ---- Particles: steam, chimney smoke and snow share one simple shader.

// Built when the first particles are made, after the city bend is set.
const vert = () => `${warpGLSL()}
attribute float aSize;
attribute float aAlpha;
uniform float uScale;
uniform float uMax;
varying float vAlpha;
void main() {
  vAlpha = aAlpha;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  wp.xz += cityWarp(wp.xz);
  vec4 mv = viewMatrix * wp;
  gl_PointSize = min(uMax, aSize * uScale / max(1.0, -mv.z));
  gl_Position = projectionMatrix * mv;
}`;
const frag = `
uniform sampler2D uMap;
uniform vec3 uColor;
varying float vAlpha;
void main() {
  vec4 t = texture2D(uMap, gl_PointCoord);
  gl_FragColor = vec4(uColor, t.a * vAlpha);
  if (gl_FragColor.a < 0.01) discard;
}`;

const puffTex = puff();

export class Particles {
  readonly points: THREE.Points;
  readonly pos: Float32Array;
  readonly size: Float32Array;
  readonly alpha: Float32Array;
  readonly mat: THREE.ShaderMaterial;
  constructor(readonly count: number, color: number, maxPx = 96, additive = false) {
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(count * 3);
    this.size = new Float32Array(count);
    this.alpha = new Float32Array(count);
    geo.setAttribute("position", new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute("aSize", new THREE.BufferAttribute(this.size, 1));
    geo.setAttribute("aAlpha", new THREE.BufferAttribute(this.alpha, 1));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: puffTex }, uColor: { value: new THREE.Color(color) }, uScale: { value: 400 }, uMax: { value: maxPx } },
      vertexShader: vert(),
      fragmentShader: frag,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
  }
  flush() {
    const g = this.points.geometry;
    g.getAttribute("position").needsUpdate = true;
    g.getAttribute("aSize").needsUpdate = true;
    g.getAttribute("aAlpha").needsUpdate = true;
  }
}

/** Puffs rising from fixed points: steam from manholes, smoke from chimneys. */
class Plumes {
  readonly p: Particles;
  private age: Float32Array;
  private life: number;
  private per: number;
  constructor(private sources: THREE.Vector3[], color: number, private rise: number, private grow: number, life: number, per = 6) {
    this.per = per;
    this.life = life;
    const n = Math.max(1, sources.length * per);
    this.p = new Particles(n, color, 48);
    this.age = new Float32Array(n);
    for (let i = 0; i < n; i++) this.age[i] = (i % per) * (life / per);
  }
  update(dt: number, wind: number, opacity: number) {
    const { pos, size, alpha } = this.p;
    for (let i = 0; i < this.age.length; i++) {
      const src = this.sources[Math.floor(i / this.per)];
      if (!src) continue;
      this.age[i] = (this.age[i] + dt) % this.life;
      const t = this.age[i] / this.life;
      const sway = Math.sin(i * 7.3 + this.age[i] * 1.7) * 0.6;
      pos[i * 3] = src.x + wind * this.age[i] + sway;
      pos[i * 3 + 1] = src.y + this.rise * this.age[i];
      pos[i * 3 + 2] = src.z + sway * 0.5 - wind * 0.3 * this.age[i];
      size[i] = 1.2 + this.grow * t;
      alpha[i] = opacity * Math.sin(Math.PI * Math.min(1, t * 1.2)) * (1 - t);
    }
    this.p.flush();
  }
}

/** Falling snow in a box that follows the camera. */
class Snow {
  readonly p: Particles;
  private speed: Float32Array;
  constructor(private count: number, private box: number, private height: number) {
    this.p = new Particles(count, 0xf4f8ff, 7);
    this.speed = new Float32Array(count);
    const r = painter(77);
    for (let i = 0; i < count; i++) {
      this.p.pos[i * 3] = (r() - 0.5) * box;
      this.p.pos[i * 3 + 1] = r() * height;
      this.p.pos[i * 3 + 2] = (r() - 0.5) * box;
      this.p.size[i] = 0.08 + r() * 0.16;
      this.p.alpha[i] = 0.35 + r() * 0.4;
      this.speed[i] = 4 + r() * 4;
    }
  }
  update(dt: number, time: number, wind: number, center: THREE.Vector3) {
    const { pos } = this.p;
    const h = this.box / 2;
    for (let i = 0; i < this.count; i++) {
      let x = pos[i * 3] + (wind + Math.sin(time * 0.8 + i) * 0.7) * dt;
      let y = pos[i * 3 + 1] - this.speed[i] * dt;
      let z = pos[i * 3 + 2];
      if (y < 0) y += this.height;
      // Keep the flakes in a box around the camera target.
      if (x - center.x > h) x -= this.box;
      if (x - center.x < -h) x += this.box;
      if (z - center.z > h) z -= this.box;
      if (z - center.z < -h) z += this.box;
      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = z;
    }
    this.p.flush();
  }
}

// ---- People on the sidewalks.

/** A car near the sidewalks, for people to dodge or be hit by. */
export interface Mover {
  x: number;
  z: number;
  vx: number;
  vz: number;
  heading: number;
  /** True for the car the player drives. */
  player?: boolean;
}

/** A person a car hit this frame. */
export interface PedHit {
  x: number;
  z: number;
  speed: number;
  player: boolean;
}

/** A car must be going this fast (m/s) to throw someone; slower cars just push past. */
const THROW_SPEED = 3;
/** Above this speed (m/s) people do not see the car in time to step aside. */
const DODGE_LIMIT = 12;

export interface Walker {
  rect: Rect;
  s: number;
  speed: number;
  dir: number;
  dodge: number;
  pause: number;
  phase: number;
  /** Body scale, so people are not all one height. */
  height: number;
  /** Stride phase in radians. */
  stride: number;
  /** True while walking this frame. */
  moving?: boolean;
  /** Set while a car has knocked this person down: their body as a ragdoll. */
  rag?: Ragdoll;
  /** World position and heading this frame. */
  x: number;
  z: number;
  yaw: number;
}

function perimeterPoint(r: Rect, s: number): { x: number; z: number; tx: number; tz: number; nx: number; nz: number } {
  const w = r.maxX - r.minX;
  const d = r.maxZ - r.minZ;
  const P = 2 * (w + d);
  let t = ((s % P) + P) % P;
  if (t < w) return { x: r.minX + t, z: r.minZ, tx: 1, tz: 0, nx: 0, nz: 1 };
  t -= w;
  if (t < d) return { x: r.maxX, z: r.minZ + t, tx: 0, tz: 1, nx: -1, nz: 0 };
  t -= d;
  if (t < w) return { x: r.maxX - t, z: r.maxZ, tx: -1, tz: 0, nx: 0, nz: -1 };
  t -= w;
  return { x: r.minX, z: r.maxZ - t, tx: 0, tz: -1, nx: 1, nz: 0 };
}

// Winter clothes in the muted colours people wear in a northern city at night.
const TROUSERS = [0x1c1e24, 0x262b36, 0x2f2a26, 0x1a1a1a, 0x34383f, 0x2b3550];
const SKIN = [0xe8bfa0, 0xd2a079, 0xb07a52, 0x7c4e30, 0x5a3622, 0xe3b691];

/** Joints of a person, in metres above their feet. Model space faces +z. */
const HIP_Y = 0.92;
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const SHOULDER_Y = 1.42;
const SHOULDER_X = 0.2;

/** Shade a geometry's vertices by height (1 keeps the instance colour as it is). */
function shadeBy(g: THREE.BufferGeometry, fn: (y: number) => number) {
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  const c = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) c[i * 3] = c[i * 3 + 1] = c[i * 3 + 2] = fn(pos.getY(i));
  g.setAttribute("color", new THREE.BufferAttribute(c, 3));
  return g;
}

/** Body parts, each built round its own joint so a limb can swing about it. */
function personParts() {
  // Coat: a lathe from the hem up to the collar, flattened front to back.
  const coat = new THREE.LatheGeometry(
    [
      [0.0, 0.7],
      [0.205, 0.72],
      [0.19, 0.95],
      [0.175, 1.12],
      [0.19, 1.28],
      [0.198, 1.36],
      [0.192, 1.42],
      [0.17, 1.465],
      [0.13, 1.495],
      [0.08, 1.52],
      [0.0, 1.54],
    ].map(([r, y]) => new THREE.Vector2(r, y)),
    12,
  ).scale(1, 1, 0.72);
  const scarf = new THREE.CylinderGeometry(0.075, 0.09, 0.09, 10).translate(0, 1.53, 0);
  const torso = mergeGeometries([coat, scarf.scale(1, 1, 0.85)])!;
  const head = new THREE.SphereGeometry(0.1, 12, 10).scale(0.92, 1.12, 1).translate(0, 1.67, 0.005);
  const toque = mergeGeometries([
    new THREE.SphereGeometry(0.106, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 1.15, 1.04).translate(0, 1.69, 0),
    new THREE.CylinderGeometry(0.108, 0.108, 0.04, 12).translate(0, 1.695, 0),
  ])!;
  // A leg hangs from the hip: thigh and shin taper, a boot at the bottom.
  const leg = shadeBy(
    mergeGeometries([
      new THREE.CylinderGeometry(0.078, 0.058, HIP_Y - 0.08, 8).translate(0, -(HIP_Y - 0.08) / 2, 0),
      new THREE.BoxGeometry(0.11, 0.12, 0.26).translate(0, -HIP_Y + 0.06, 0.05),
    ])!,
    // Dark winter boots under the trousers.
    (y) => (y < -HIP_Y + 0.13 ? 0.28 : 1),
  );
  const arm = shadeBy(
    mergeGeometries([
      new THREE.CylinderGeometry(0.06, 0.05, 0.6, 7).translate(0, -0.3, 0),
      new THREE.SphereGeometry(0.048, 6, 5).scale(1, 1.2, 0.8).translate(0, -0.63, 0),
    ])!,
    // Gloves, and a darker cuff.
    (y) => (y < -0.59 ? 0.3 : y < -0.55 ? 0.75 : 1),
  );
  return { torso, head, toque, leg, arm };
}

let partsCache: ReturnType<typeof personParts> | null = null;
const parts = () => (partsCache ??= personParts());

/** How far legs and arms swing at a stride phase, from 0 (standing) to full walk. */
/** The car whose body covers this spot and is going fast enough to throw a person. */
function hitBy(cars: readonly Mover[], x: number, z: number): Mover | null {
  for (const c of cars) {
    const dx = x - c.x;
    const dz = z - c.z;
    if (dx * dx + dz * dz > 9) continue;
    if (c.vx * c.vx + c.vz * c.vz < THROW_SPEED * THROW_SPEED) continue;
    // Distance from the car's centre line, with the car about 2.7 m long and 1.8 m wide.
    const fx = Math.cos(c.heading);
    const fz = Math.sin(c.heading);
    const along = Math.max(-1.35, Math.min(1.35, dx * fx + dz * fz));
    const ox = dx - fx * along;
    const oz = dz - fz * along;
    if (ox * ox + oz * oz < 1.25 * 1.25) return c;
  }
  return null;
}

function perimeterLength(r: Rect) {
  return 2 * (r.maxX - r.minX + (r.maxZ - r.minZ));
}

function swing(phase: number, amount: number) {
  const s = Math.sin(phase);
  return { leg: s * 0.55 * amount, arm: -s * 0.45 * amount, bob: Math.abs(Math.cos(phase)) * 0.04 * amount };
}

export interface PersonMesh {
  group: THREE.Group;
  legL: THREE.Object3D;
  legR: THREE.Object3D;
  armL: THREE.Object3D;
  armR: THREE.Object3D;
  body: THREE.Object3D;
  stride: number;
}

/** One person as plain meshes, for the player on foot. */
export function makePerson(coat = 0x7a2f22, skin = SKIN[1], trousers = TROUSERS[1], hat = 0x1e1e22): PersonMesh {
  const P = parts();
  const mat = (c: number, r = 0.85) => new THREE.MeshStandardMaterial({ color: c, roughness: r });
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  body.add(new THREE.Mesh(P.torso, mat(coat)), new THREE.Mesh(P.head, mat(skin, 0.6)), new THREE.Mesh(P.toque, mat(hat, 0.95)));
  const limb = (g: THREE.BufferGeometry, c: number, x: number, y: number) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, 0);
    pivot.add(new THREE.Mesh(g, mat(c)));
    body.add(pivot);
    return pivot;
  };
  const legL = limb(P.leg, trousers, -0.095, HIP_Y);
  const legR = limb(P.leg, trousers, 0.095, HIP_Y);
  const armL = limb(P.arm, coat, -SHOULDER_X, SHOULDER_Y);
  const armR = limb(P.arm, coat, SHOULDER_X, SHOULDER_Y);
  armL.rotation.z = -0.12;
  armR.rotation.z = 0.12;
  group.traverse((o) => (o.castShadow = true));
  return { group, legL, legR, armL, armR, body, stride: 0 };
}

/** Pose the player's person for its speed (metres a second). */
export function posePerson(p: PersonMesh, speed: number, dt: number) {
  const amount = Math.min(1, speed / 2.2);
  const run = Math.min(1, Math.max(0, (speed - 3) / 4));
  p.stride += dt * (speed > 0.2 ? 2.2 + speed * 1.35 : 0);
  if (speed <= 0.2) p.stride += (Math.round(p.stride / Math.PI) * Math.PI - p.stride) * Math.min(1, dt * 8);
  const sw = swing(p.stride, amount * (1 + run * 0.5));
  p.legL.rotation.x = sw.leg;
  p.legR.rotation.x = -sw.leg;
  p.armL.rotation.x = sw.arm - run * 0.5;
  p.armR.rotation.x = -sw.arm - run * 0.5;
  p.body.position.y = sw.bob * (1 + run);
  p.body.rotation.x = run * 0.18;
}

export class Life {
  readonly group = new THREE.Group();
  readonly walkers: Walker[] = [];
  /** Walkers drawn by an AI-made person instead; the built body is hidden. */
  readonly hidden = new Set<number>();
  /** Everything that moves with the body: coat, head, hat, scarf, bag and umbrella. */
  private body: Array<{ im: THREE.InstancedMesh; of: Int32Array; umbrella: boolean }> = [];
  private heads: THREE.InstancedMesh;
  private legs: THREE.InstancedMesh;
  private outfits: Outfit[] = [];
  private arms: THREE.InstancedMesh;
  private steam: Plumes;
  private smoke: Plumes;
  private snow: Snow | null = null;
  private m = new THREE.Matrix4();
  private j = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private one = new THREE.Vector3(1, 1, 1);
  private up = new THREE.Vector3(0, 1, 0);
  private e = new THREE.Euler();
  private t1 = new THREE.Vector3();
  private t2 = new THREE.Vector3();
  private b1 = new THREE.Vector3();
  private b2 = new THREE.Vector3();
  private b3 = new THREE.Vector3();
  private b4 = new THREE.Vector3();
  private b5 = new THREE.Vector3();
  private b6 = new THREE.Vector3();

  /** `withSnow`: the falling snow follows the camera, so only one Life in the scene carries it. */
  constructor(world: Pick<WorldInfo, "walks" | "vents" | "chimneys">, seed: number, density = 1, withSnow = true) {
    const r = painter(seed);
    for (const w of world.walks) {
      const n = w.district === "downtown" ? 9 : w.district === "ravine" ? 3 : w.district === "port" ? 1 : 4 + Math.min(4, Math.floor(w.shops / 2));
      const P = 2 * (w.rect.maxX - w.rect.minX + w.rect.maxZ - w.rect.minZ);
      for (let k = 0; k < Math.round(n * density); k++) {
        const idle = r() < 0.18;
        this.walkers.push({
          rect: w.rect,
          s: r() * P,
          speed: idle ? 0 : 1.15 + r() * 0.45,
          dir: r() < 0.5 ? 1 : -1,
          dodge: 0,
          pause: 0,
          phase: r() * 10,
          height: 0.92 + r() * 0.16,
          stride: r() * 6,
          x: 0,
          z: 0,
          yaw: 0,
        });
      }
    }
    const n = this.walkers.length;
    const P = parts();
    const mk = (g: THREE.BufferGeometry, count: number, rough: number, vertexColors = true) => {
      const im = new THREE.InstancedMesh(g, withRim(new THREE.MeshStandardMaterial({ roughness: rough, vertexColors })), Math.max(1, count));
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      im.count = count;
      this.group.add(im);
      return im;
    };
    const c = new THREE.Color();
    const pick = (a: number[]) => a[Math.floor(r() * a.length)];
    const outfits = this.walkers.map(() => pickOutfit(r));
    // One instanced mesh per variant that anyone wears, holding only its wearers.
    const variant = (key: (o: Outfit) => string | null, geo: (k: string) => THREE.BufferGeometry, color: (o: Outfit) => number, rough: number, umbrella = false) => {
      const groups = new Map<string, number[]>();
      outfits.forEach((o, i) => {
        const k = key(o);
        if (k === null) return;
        const list = groups.get(k) ?? [];
        list.push(i);
        groups.set(k, list);
      });
      for (const [k, who] of groups) {
        const im = mk(geo(k), who.length, rough);
        const of = new Int32Array(n).fill(-1);
        who.forEach((i, slot) => {
          of[i] = slot;
          im.setColorAt(slot, c.setHex(color(outfits[i])));
        });
        this.body.push({ im, of, umbrella });
      }
    };
    variant((o) => o.cut, (k) => cutGeometry(k as Outfit["cut"]), (o) => o.coat, 0.86);
    variant((o) => o.head, (k) => headGeometry(k as Outfit["head"]), (o) => o.headColor, 0.92);
    variant((o) => (o.scarf ? "scarf" : null), () => scarfGeometry(), (o) => o.scarf, 0.95);
    variant((o) => (o.bag === "none" ? null : o.bag), (k) => bagGeometry(k as Outfit["bag"]), (o) => o.bagColor, 0.6);
    variant((o) => (o.umbrella ? "umbrella" : null), () => umbrellaGeometry(), (o) => o.umbrella, 0.5, true);
    this.heads = mk(P.head, n, 0.6, false);
    this.legs = mk(P.leg, n * 2, 0.85);
    this.arms = mk(P.arm, n * 2, 0.88);
    for (let i = 0; i < n; i++) {
      const o = outfits[i];
      this.heads.setColorAt(i, c.setHex(pick(SKIN)));
      for (const k of [0, 1]) {
        this.legs.setColorAt(i * 2 + k, c.setHex(o.trousers));
        this.arms.setColorAt(i * 2 + k, c.setHex(o.coat));
      }
    }
    this.outfits = outfits;

    this.steam = new Plumes(world.vents, 0x6f7682, 1.4, 2.2, 3.5, 6);
    this.smoke = new Plumes(world.chimneys, 0x6f7682, 1.3, 3, 6, 5);
    this.group.add(this.steam.p.points, this.smoke.p.points);
    if (withSnow) {
      this.snow = new Snow(Math.round(4500 * density), 220, 110);
      this.group.add(this.snow.p.points);
    }
  }

  /** Point size scale: pixels per world unit at distance 1. */
  setScale(px: number) {
    for (const p of [this.steam.p, this.smoke.p, this.snow?.p]) if (p) p.mat.uniforms.uScale.value = px;
  }

  update(
    dt: number,
    time: number,
    player: { x: number; z: number; speed: number },
    focus: THREE.Vector3,
    cars: readonly Mover[] = [],
  ): PedHit[] {
    const wind = 1.6 + Math.sin(time * 0.15) * 1.2;
    this.steam.update(dt, wind * 0.6, 0.28);
    this.smoke.update(dt, wind, 0.35);
    this.snow?.update(dt, time, wind, focus);

    const hits: PedHit[] = [];
    for (let i = 0; i < this.walkers.length; i++) {
      const w = this.walkers[i];
      if (w.rag) {
        this.ragdoll(i, w, dt, cars);
        continue;
      }
      const here = perimeterPoint(w.rect, w.s);
      // Hit by a car? The body goes limp and the car's own shape does the rest.
      const hit = hitBy(cars, here.x + here.nx * w.dodge, here.z + here.nz * w.dodge);
      if (hit) {
        const sp = Math.hypot(hit.vx, hit.vz);
        const fx = here.x + here.nx * w.dodge;
        const fz = here.z + here.nz * w.dodge;
        w.rag = new Ragdoll(fx, fz, w.yaw, w.height);
        // Struck below the hips: the legs go out with the bumper's speed, a little up.
        w.rag.push(hit.vx * 0.25, 0.4 + sp * 0.06, hit.vz * 0.25, 1 / 60);
        w.moving = false;
        hits.push({ x: fx, z: fz, speed: sp, player: !!hit.player });
        this.ragdoll(i, w, dt, cars);
        continue;
      }
      // Step back from a car that is coming, if it is slow enough to see in time.
      const dx = here.x - player.x;
      const dz = here.z - player.z;
      const near = dx * dx + dz * dz < 100 && player.speed > 4 && player.speed < DODGE_LIMIT;
      w.dodge += ((near ? 1.3 : 0) - w.dodge) * Math.min(1, dt * (near ? 8 : 1.5));
      if (near) w.pause = 0.6;
      if (w.pause > 0) w.pause -= dt;
      else if (w.speed > 0) {
        w.s += w.speed * w.dir * dt;
        // Now and then stop to look in a shop window.
        if (Math.sin(time * 0.3 + w.phase * 3.1) > 0.995) w.pause = 2 + (w.phase % 3);
      }
      const p = perimeterPoint(w.rect, w.s);
      w.x = p.x + p.nx * w.dodge;
      w.z = p.z + p.nz * w.dodge;
      const moving = w.speed > 0 && w.pause <= 0;
      const yaw = near ? Math.atan2(-dx, -dz) : moving ? Math.atan2(p.tx * w.dir, p.tz * w.dir) : Math.atan2(-p.nx, -p.nz);
      w.yaw = yaw;
      w.moving = moving;
      const amount = moving ? 1 : 0;
      if (moving) w.stride += dt * (2.4 + w.speed * 1.4);
      else w.stride += (Math.round(w.stride / Math.PI) * Math.PI - w.stride) * Math.min(1, dt * 6);
      const sw = swing(w.stride, amount);
      const breathe = moving ? 0 : Math.sin(time * 1.5 + w.phase) * 0.006;
      this.q.setFromAxisAngle(this.up, yaw);
      this.one.setScalar(this.hidden.has(i) ? 0 : w.height);
      this.m.compose(this.v.set(w.x, 0.3 + sw.bob + breathe, w.z), this.q, this.one);
      this.setBody(i, this.m, true);
      this.limb(this.legs, i * 2, -0.095, HIP_Y, sw.leg, 0);
      this.limb(this.legs, i * 2 + 1, 0.095, HIP_Y, -sw.leg, 0);
      this.limb(this.arms, i * 2, -SHOULDER_X, SHOULDER_Y, sw.arm, -0.12);
      // Holding an umbrella up: the right arm stays raised, the left swings.
      if (this.outfits[i]?.umbrella) this.limb(this.arms, i * 2 + 1, SHOULDER_X, SHOULDER_Y, -1.05, 0.25);
      else this.limb(this.arms, i * 2 + 1, SHOULDER_X, SHOULDER_Y, -sw.arm, 0.12);
    }
    for (const im of [this.heads, this.legs, this.arms]) im.instanceMatrix.needsUpdate = true;
    for (const b of this.body) b.im.instanceMatrix.needsUpdate = true;
    return hits;
  }

  /** Step a knocked-down body and draw its parts where its joints are. */
  private ragdoll(i: number, w: Walker, dt: number, cars: readonly Mover[]) {
    const rag = w.rag!;
    // Small steps keep a fast car from passing through the body.
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    for (let k = 0; k < n; k++) rag.step(dt / n, cars);
    w.x = rag.x;
    w.z = rag.z;
    w.moving = false;
    // Lie still a few seconds, then get up and walk on from the far side of the block.
    if (rag.still > 4 || rag.age > 14) {
      w.rag = undefined;
      w.s += perimeterLength(w.rect) / 2;
      w.dodge = 0;
      w.pause = 1;
      return;
    }
    const p = rag.p;
    const at = (j: number, v = this.t1) => v.set(p[j * 3], p[j * 3 + 1], p[j * 3 + 2]);
    const h = this.hidden.has(i) ? 0 : w.height;
    // Body frame: up from pelvis to neck, right from left shoulder to right.
    const up = this.b1.subVectors(at(NECK, this.t1), at(PELVIS, this.t2)).normalize();
    const right = this.b2.subVectors(at(R_SH, this.t1), at(L_SH, this.t2));
    right.addScaledVector(up, -right.dot(up)).normalize();
    const fwd = this.b3.crossVectors(right, up);
    this.m.makeBasis(right, up, fwd).scale(this.one.setScalar(h));
    const origin = this.t2.copy(at(PELVIS)).addScaledVector(up, -HIP_Y * h);
    this.m.setPosition(origin);
    w.yaw = Math.atan2(fwd.x, fwd.z);
    // The umbrella goes flying out of the picture: it is dropped.
    this.setBody(i, this.m, false);
    const limb = (im: THREE.InstancedMesh, k: number, a: number, b: number) => {
      const down = this.b4.subVectors(at(b, this.t1), at(a, this.t2)).normalize();
      const lup = down.negate();
      const lr = this.b5.copy(right).addScaledVector(lup, -right.dot(lup)).normalize();
      const lf = this.b6.crossVectors(lr, lup);
      this.j.makeBasis(lr, lup, lf).scale(this.one.setScalar(h));
      this.j.setPosition(at(a, this.t2));
      im.setMatrixAt(k, this.j);
    };
    limb(this.legs, i * 2, L_HIP, L_FOOT);
    limb(this.legs, i * 2 + 1, R_HIP, R_FOOT);
    limb(this.arms, i * 2, L_SH, L_HAND);
    limb(this.arms, i * 2 + 1, R_SH, R_HAND);
  }

  /** Put the parts that move with the body at matrix m. */
  private setBody(i: number, m: THREE.Matrix4, umbrella: boolean) {
    this.heads.setMatrixAt(i, m);
    for (const b of this.body) {
      const k = b.of[i];
      if (k < 0) continue;
      b.im.setMatrixAt(k, b.umbrella && !umbrella ? ZERO : m);
    }
  }

  /** Place one limb: the body matrix, then the joint, then the swing about the joint. */
  private limb(im: THREE.InstancedMesh, k: number, x: number, y: number, rx: number, rz: number) {
    this.j.makeRotationFromEuler(this.e.set(rx, 0, rz));
    this.j.setPosition(x, y, 0);
    im.setMatrixAt(k, this.j.premultiply(this.m));
  }
}
