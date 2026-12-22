import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import * as THREE from "three";
import { Rect } from "../core/math";
import { painter, puff } from "./textures";
import { WorldInfo } from "./world";

// ---- Particles: steam, chimney smoke and snow share one simple shader.

const vert = `
attribute float aSize;
attribute float aAlpha;
uniform float uScale;
uniform float uMax;
varying float vAlpha;
void main() {
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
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
      vertexShader: vert,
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

/** A person thrown by a car: where they are in the air, how they tumble, and how long they stay down. */
export interface Fly {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Tumble angle and rate, about an axis across the line of flight. */
  roll: number;
  spin: number;
  axis: number;
  bounces: number;
  /** Seconds left lying in the road once they land. */
  down: number;
}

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

const GRAVITY = 14;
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
  /** Set while a car has knocked this person flying, then while they lie in the road. */
  fly?: Fly;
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
const COATS = [0x2b2d33, 0x1f2a3a, 0x3b3430, 0x4a3b2c, 0x2e3a33, 0x5a2a2a, 0x6b5a43, 0x3a3f4a, 0x23262b, 0x704a2a, 0x274a55, 0x5d5f63];
const TROUSERS = [0x1c1e24, 0x262b36, 0x2f2a26, 0x1a1a1a, 0x34383f, 0x2b3550];
const SKIN = [0xe8bfa0, 0xd2a079, 0xb07a52, 0x7c4e30, 0x5a3622, 0xe3b691];
const HAIR = [0x1a1410, 0x2e2118, 0x4a3524, 0x6b5640, 0x8a8a8a, 0x101010];
const TOQUES = [0x8c2f2f, 0x2c3e50, 0x7f6a3a, 0x3d5c4a, 0xb8b2a8, 0x4a3a5c, 0x1e1e22];

/** Joints of a person, in metres above their feet. Model space faces +z. */
const HIP_Y = 0.92;
const SHOULDER_Y = 1.42;
const SHOULDER_X = 0.2;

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
  const leg = mergeGeometries([
    new THREE.CylinderGeometry(0.078, 0.058, HIP_Y - 0.08, 8).translate(0, -(HIP_Y - 0.08) / 2, 0),
    new THREE.BoxGeometry(0.11, 0.1, 0.25).translate(0, -HIP_Y + 0.05, 0.05),
  ])!;
  const arm = mergeGeometries([
    new THREE.CylinderGeometry(0.06, 0.05, 0.6, 7).translate(0, -0.3, 0),
    new THREE.SphereGeometry(0.048, 6, 5).scale(1, 1.2, 0.8).translate(0, -0.63, 0),
  ])!;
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
  private torsos: THREE.InstancedMesh;
  private heads: THREE.InstancedMesh;
  private hats: THREE.InstancedMesh;
  private legs: THREE.InstancedMesh;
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
    const mk = (g: THREE.BufferGeometry, count: number, rough: number) => {
      const im = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ roughness: rough }), count);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      this.group.add(im);
      return im;
    };
    this.torsos = mk(P.torso, n, 0.88);
    this.heads = mk(P.head, n, 0.6);
    this.hats = mk(P.toque, n, 0.95);
    this.legs = mk(P.leg, n * 2, 0.85);
    this.arms = mk(P.arm, n * 2, 0.88);
    const c = new THREE.Color();
    const pick = (a: number[]) => a[Math.floor(r() * a.length)];
    for (let i = 0; i < n; i++) {
      const coat = pick(COATS);
      const trousers = pick(TROUSERS);
      this.torsos.setColorAt(i, c.setHex(coat));
      this.heads.setColorAt(i, c.setHex(pick(SKIN)));
      // About half wear a toque; the rest show their hair.
      this.hats.setColorAt(i, c.setHex(r() < 0.55 ? pick(TOQUES) : pick(HAIR)));
      for (const k of [0, 1]) {
        this.legs.setColorAt(i * 2 + k, c.setHex(trousers));
        this.arms.setColorAt(i * 2 + k, c.setHex(coat));
      }
    }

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
      if (w.fly) {
        this.tumble(i, w, dt, time);
        continue;
      }
      const here = perimeterPoint(w.rect, w.s);
      // Hit by a car? People are thrown in the line the car was going.
      const hit = hitBy(cars, here.x + here.nx * w.dodge, here.z + here.nz * w.dodge);
      if (hit) {
        const sp = Math.hypot(hit.vx, hit.vz);
        const lift = 3.5 + sp * 0.28;
        const fx = here.x + here.nx * w.dodge;
        const fz = here.z + here.nz * w.dodge;
        w.fly = {
          x: fx,
          y: 0,
          z: fz,
          vx: hit.vx * 0.85 + (fx - hit.x) * 1.5,
          vz: hit.vz * 0.85 + (fz - hit.z) * 1.5,
          vy: Math.min(11, lift),
          roll: 0,
          spin: (6 + sp * 0.5) * (w.phase % 2 < 1 ? 1 : -1),
          axis: Math.atan2(hit.vx, hit.vz),
          bounces: 0,
          down: 5,
        };
        w.moving = false;
        hits.push({ x: fx, z: fz, speed: sp, player: !!hit.player });
        this.tumble(i, w, dt, time);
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
      this.torsos.setMatrixAt(i, this.m);
      this.heads.setMatrixAt(i, this.m);
      this.hats.setMatrixAt(i, this.m);
      this.limb(this.legs, i * 2, -0.095, HIP_Y, sw.leg, 0);
      this.limb(this.legs, i * 2 + 1, 0.095, HIP_Y, -sw.leg, 0);
      this.limb(this.arms, i * 2, -SHOULDER_X, SHOULDER_Y, sw.arm, -0.12);
      this.limb(this.arms, i * 2 + 1, SHOULDER_X, SHOULDER_Y, -sw.arm, 0.12);
    }
    for (const im of [this.torsos, this.heads, this.hats, this.legs, this.arms]) im.instanceMatrix.needsUpdate = true;
    return hits;
  }

  /** Move a thrown person: up, over, down, a bounce and a slide, then a rest in the road and back to the sidewalk. */
  private tumble(i: number, w: Walker, dt: number, time: number) {
    const f = w.fly!;
    const air = f.y > 0 || f.vy > 0;
    if (air) {
      f.vy -= GRAVITY * dt;
      f.x += f.vx * dt;
      f.z += f.vz * dt;
      f.y += f.vy * dt;
      f.roll += f.spin * dt;
      if (f.y <= 0) {
        f.y = 0;
        if (f.bounces < 1 && f.vy < -3) {
          // One bounce off the road, then they slide.
          f.vy = -f.vy * 0.3;
          f.vx *= 0.55;
          f.vz *= 0.55;
          f.spin *= 0.5;
          f.bounces += 1;
        } else {
          f.vy = 0;
        }
      }
    } else {
      // Slide to a stop and lie flat.
      const k = Math.max(0, 1 - dt * 4);
      f.vx *= k;
      f.vz *= k;
      f.x += f.vx * dt;
      f.z += f.vz * dt;
      const flat = Math.PI / 2;
      const target = Math.round((f.roll - flat) / Math.PI) * Math.PI + flat;
      f.roll += (target - f.roll) * Math.min(1, dt * 8);
      f.down -= dt;
      if (f.down <= 0) {
        // They limp off; someone new walks in on the far side of the block.
        w.fly = undefined;
        w.s += perimeterLength(w.rect) / 2;
        w.dodge = 0;
        w.pause = 1;
      }
    }
    w.x = f.x;
    w.z = f.z;
    w.moving = false;
    // Body: face along the axis, tumble about a line across it.
    this.q.setFromAxisAngle(this.up, f.axis);
    const tq = new THREE.Quaternion().setFromAxisAngle(this.v.set(1, 0, 0), f.roll);
    this.q.multiply(tq);
    w.yaw = f.axis;
    this.one.setScalar(this.hidden.has(i) ? 0 : w.height);
    // Lift the hips so a body lying flat rests on the road, not under it.
    const lying = Math.abs(Math.sin(f.roll));
    this.m.compose(this.v.set(f.x, 0.3 + f.y + lying * 0.12 - lying * 0.25, f.z), this.q, this.one);
    this.torsos.setMatrixAt(i, this.m);
    this.heads.setMatrixAt(i, this.m);
    this.hats.setMatrixAt(i, this.m);
    // Arms and legs flail in the air and go loose on the ground.
    const flail = air ? Math.sin(time * 17 + w.phase * 5) * 0.9 : 0.15;
    this.limb(this.legs, i * 2, -0.095, HIP_Y, flail * 0.6, -0.2);
    this.limb(this.legs, i * 2 + 1, 0.095, HIP_Y, -flail * 0.6, 0.2);
    this.limb(this.arms, i * 2, -SHOULDER_X, SHOULDER_Y, -1.2 + flail, -0.9);
    this.limb(this.arms, i * 2 + 1, SHOULDER_X, SHOULDER_Y, -1.2 - flail, 0.9);
  }

  /** Place one limb: the body matrix, then the joint, then the swing about the joint. */
  private limb(im: THREE.InstancedMesh, k: number, x: number, y: number, rx: number, rz: number) {
    this.j.makeRotationFromEuler(this.e.set(rx, 0, rz));
    this.j.setPosition(x, y, 0);
    im.setMatrixAt(k, this.j.premultiply(this.m));
  }
}
