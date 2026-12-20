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

interface Walker {
  rect: Rect;
  s: number;
  speed: number;
  dir: number;
  dodge: number;
  pause: number;
  phase: number;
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

const COATS = [0x8c2a2a, 0x2a4c8c, 0x2b2b30, 0x6e5b3a, 0x3a6e4f, 0x7a3a7a, 0xc9a227, 0x45505e, 0xb85c2a, 0x1f6f78];
const SKIN = [0xf1c9a5, 0xd9a273, 0xa86f45, 0x6b4227, 0xe0b48a];
const HATS = [0xc0392b, 0x2c3e50, 0xf1c40f, 0x16a085, 0xecf0f1, 0x8e44ad];

export class Life {
  readonly group = new THREE.Group();
  private walkers: Walker[] = [];
  private bodies: THREE.InstancedMesh;
  private heads: THREE.InstancedMesh;
  private hats: THREE.InstancedMesh;
  private steam: Plumes;
  private smoke: Plumes;
  private snow: Snow | null = null;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private one = new THREE.Vector3(1.2, 1.2, 1.2);
  private up = new THREE.Vector3(0, 1, 0);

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
          speed: idle ? 0 : 1.1 + r() * 0.7,
          dir: r() < 0.5 ? 1 : -1,
          dodge: 0,
          pause: 0,
          phase: r() * 10,
          x: 0,
          z: 0,
          yaw: 0,
        });
      }
    }
    const n = this.walkers.length;
    // A person in a winter coat: legs, a coat that widens to the hem, and arms, so the
    // shape reads as a person from the low camera, not as a pill.
    const body = mergeGeometries([
      new THREE.CylinderGeometry(0.085, 0.075, 0.8, 6).translate(-0.11, 0.4, 0),
      new THREE.CylinderGeometry(0.085, 0.075, 0.8, 6).translate(0.11, 0.4, 0),
      new THREE.CylinderGeometry(0.2, 0.29, 0.85, 8).translate(0, 1.15, 0),
      new THREE.SphereGeometry(0.2, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2).scale(1.05, 0.5, 0.9).translate(0, 1.57, 0),
      new THREE.CylinderGeometry(0.065, 0.06, 0.7, 5).rotateZ(0.12).translate(-0.27, 1.17, 0),
      new THREE.CylinderGeometry(0.065, 0.06, 0.7, 5).rotateZ(-0.12).translate(0.27, 1.17, 0),
    ])!;
    this.bodies = new THREE.InstancedMesh(body, new THREE.MeshStandardMaterial({ roughness: 0.85 }), n);
    this.heads = new THREE.InstancedMesh(new THREE.SphereGeometry(0.22, 8, 6).translate(0, 1.78, 0), new THREE.MeshStandardMaterial({ roughness: 0.7 }), n);
    this.hats = new THREE.InstancedMesh(new THREE.SphereGeometry(0.24, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 1.86, 0), new THREE.MeshStandardMaterial({ roughness: 0.9 }), n);
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      this.bodies.setColorAt(i, c.setHex(COATS[Math.floor(r() * COATS.length)]));
      this.heads.setColorAt(i, c.setHex(SKIN[Math.floor(r() * SKIN.length)]));
      this.hats.setColorAt(i, c.setHex(HATS[Math.floor(r() * HATS.length)]));
    }
    for (const im of [this.bodies, this.heads, this.hats]) {
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      this.group.add(im);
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

  update(dt: number, time: number, player: { x: number; z: number; speed: number }, focus: THREE.Vector3) {
    const wind = 1.6 + Math.sin(time * 0.15) * 1.2;
    this.steam.update(dt, wind * 0.6, 0.28);
    this.smoke.update(dt, wind, 0.35);
    this.snow?.update(dt, time, wind, focus);

    for (let i = 0; i < this.walkers.length; i++) {
      const w = this.walkers[i];
      const here = perimeterPoint(w.rect, w.s);
      // Step back from a fast car, then carry on.
      const dx = here.x - player.x;
      const dz = here.z - player.z;
      const near = dx * dx + dz * dz < 100 && player.speed > 4;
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
      const bob = moving ? Math.abs(Math.sin(time * 9 + w.phase)) * 0.08 : Math.sin(time * 1.5 + w.phase) * 0.01;
      this.q.setFromAxisAngle(this.up, yaw);
      this.m.compose(this.v.set(w.x, 0.3 + bob, w.z), this.q, this.one);
      this.bodies.setMatrixAt(i, this.m);
      this.heads.setMatrixAt(i, this.m);
      this.hats.setMatrixAt(i, this.m);
    }
    this.bodies.instanceMatrix.needsUpdate = true;
    this.heads.instanceMatrix.needsUpdate = true;
    this.hats.instanceMatrix.needsUpdate = true;
  }
}
