import { toWorld } from "../core/warp";
import * as THREE from "three";
import { Particles } from "./life";

/**
 * Everything that makes a crash land hard: glass and metal flying, a puff of
 * dust and smoke, a flash of light at the point of impact, and a screen punch
 * (colour fringe, zoom blur and a flash) that the colour grade draws. A
 * damaged car smokes from the hood, and a wreck throws embers.
 */
const SHARDS = 220;
const SMOKE = 200;
const EMBERS = 60;

export class Impact {
  readonly group = new THREE.Group();
  private shards = new Particles(SHARDS, 0xdbeaff, 40, true);
  private smoke = new Particles(SMOKE, 0x6b6a6a, 140);
  private embers = new Particles(EMBERS, 0xff7a20, 24, true);
  private sv = new Float32Array(SHARDS * 3);
  private sl = new Float32Array(SHARDS);
  private mv = new Float32Array(SMOKE * 3);
  private ml = new Float32Array(SMOKE);
  private mMax = new Float32Array(SMOKE);
  private mGrow = new Float32Array(SMOKE);
  private ev = new Float32Array(EMBERS * 3);
  private el = new Float32Array(EMBERS);
  private sNext = 0;
  private mNext = 0;
  private eNext = 0;
  private flash = new THREE.PointLight(0xffc890, 0, 26, 1.6);
  private smokeAcc = 0;
  private lastStop = 0;
  /** Screen punch, 0 to 1, read by the colour grade. Decays fast. */
  punch = 0;
  /** Camera kick in metres along the hit, decays fast. */
  readonly kick = new THREE.Vector3();
  /** Extra field of view for the punch, in degrees (negative is a zoom in). */
  fovKick = 0;

  constructor() {
    this.group.add(this.shards.points, this.smoke.points, this.embers.points, this.flash);
  }

  setScale(px: number) {
    for (const p of [this.shards, this.smoke, this.embers]) p.mat.uniforms.uScale.value = px;
  }

  /**
   * A hit at this point, moving this way. Returns how long the game should
   * slow down for the hit to register (hit-stop), in seconds.
   */
  crash(speed: number, at: { x: number; z: number }, dir: { x: number; z: number }): number {
    const k = Math.min(1, Math.max(0, (speed - 4) / 22));
    if (k <= 0) return 0;
    const len = Math.hypot(dir.x, dir.z) || 1;
    const dx = dir.x / len;
    const dz = dir.z / len;
    // Glass and bits of trim burst forward and up, in a cone along the hit.
    const n = Math.round(30 + k * 130);
    for (let j = 0; j < n; j++) {
      const i = this.sNext;
      this.sNext = (this.sNext + 1) % SHARDS;
      const spread = (Math.random() - 0.5) * 2.4;
      const v = 3 + Math.random() * (6 + k * 14);
      const cx = dx * Math.cos(spread) - dz * Math.sin(spread);
      const cz = dz * Math.cos(spread) + dx * Math.sin(spread);
      this.shards.pos.set([at.x + dx * 2, 0.6 + Math.random() * 0.8, at.z + dz * 2], i * 3);
      this.sv.set([cx * v, 2 + Math.random() * (4 + k * 6), cz * v], i * 3);
      this.sl[i] = 0.6 + Math.random() * 1.1;
      this.shards.size[i] = 0.05 + Math.random() * 0.08;
    }
    // Dust, snow and smoke roll out from the point of impact.
    const m = Math.round(8 + k * 26);
    for (let j = 0; j < m; j++) {
      const i = this.mNext;
      this.mNext = (this.mNext + 1) % SMOKE;
      const a = Math.random() * Math.PI * 2;
      const v = 1 + Math.random() * 3 * (0.5 + k);
      this.smoke.pos.set([at.x + dx * 1.8, 0.5 + Math.random() * 0.6, at.z + dz * 1.8], i * 3);
      this.mv.set([Math.cos(a) * v + dx * 2, 0.6 + Math.random() * 1.4, Math.sin(a) * v + dz * 2], i * 3);
      this.ml[i] = this.mMax[i] = 1.2 + Math.random() * 1.6;
      this.mGrow[i] = 1.2 + k * 2;
      this.smoke.size[i] = 0.5;
    }
    const aw = toWorld(at);
    this.flash.position.set(aw.x + dx * 2, 1.2, aw.z + dz * 2);
    this.flash.intensity = Math.max(this.flash.intensity, 30 + k * 120);
    this.punch = Math.min(1, this.punch + (speed < 10 ? 0.1 : 0.35) + k * 0.65);
    this.kick.set(-dx * k * 1.4, k * 0.5, -dz * k * 1.4);
    this.fovKick = -4 - k * 6;
    navigator.vibrate?.(Math.round(40 + k * 160));
    // Only a real smash pauses the game, and not twice in quick succession,
    // so scraping along a wall never stutters.
    const now = performance.now();
    if (speed < 14 || now - this.lastStop < 1500) return 0;
    this.lastStop = now;
    return 0.04 + k * 0.1;
  }

  /** Each frame: smoke from a damaged hood, embers from a wreck, and the decay of everything. */
  update(dt: number, car: { x: number; z: number; heading: number; damage: number; speed: number } | null) {
    if (car && car.damage > 40) {
      const fx = Math.cos(car.heading);
      const fz = Math.sin(car.heading);
      const heavy = (car.damage - 40) / 60;
      this.smokeAcc += dt * (4 + heavy * 18);
      while (this.smokeAcc >= 1) {
        this.smokeAcc -= 1;
        const i = this.mNext;
        this.mNext = (this.mNext + 1) % SMOKE;
        this.smoke.pos.set([car.x + fx * 1.6 + (Math.random() - 0.5) * 0.6, 1.1, car.z + fz * 1.6 + (Math.random() - 0.5) * 0.6], i * 3);
        this.mv.set([(Math.random() - 0.5) * 0.6 - fx * car.speed * 0.3, 1.2 + Math.random(), (Math.random() - 0.5) * 0.6 - fz * car.speed * 0.3], i * 3);
        this.ml[i] = this.mMax[i] = 1.4 + heavy * 1.6;
        this.mGrow[i] = 1.5 + heavy * 2;
        this.smoke.size[i] = 0.3;
      }
      if (car.damage > 75 && Math.random() < dt * 20) {
        const i = this.eNext;
        this.eNext = (this.eNext + 1) % EMBERS;
        this.embers.pos.set([car.x + fx * 1.7, 1.0, car.z + fz * 1.7], i * 3);
        this.ev.set([(Math.random() - 0.5) * 2, 2 + Math.random() * 3, (Math.random() - 0.5) * 2], i * 3);
        this.el[i] = 0.5 + Math.random() * 0.6;
        this.embers.size[i] = 0.08;
      }
    }
    for (let i = 0; i < SHARDS; i++) {
      if (this.sl[i] <= 0) {
        this.shards.alpha[i] = 0;
        continue;
      }
      this.sl[i] -= dt;
      for (let a = 0; a < 3; a++) this.shards.pos[i * 3 + a] += this.sv[i * 3 + a] * dt;
      this.sv[i * 3 + 1] -= 16 * dt;
      if (this.shards.pos[i * 3 + 1] < 0.05) {
        // Glass skitters along the road.
        this.shards.pos[i * 3 + 1] = 0.05;
        this.sv[i * 3 + 1] *= -0.25;
        this.sv[i * 3] *= 0.6;
        this.sv[i * 3 + 2] *= 0.6;
      }
      // Twinkle as the pieces tumble.
      this.shards.alpha[i] = Math.min(1, this.sl[i] * 2) * (0.5 + 0.5 * Math.sin(this.sl[i] * 40 + i));
    }
    for (let i = 0; i < SMOKE; i++) {
      if (this.ml[i] <= 0) {
        this.smoke.alpha[i] = 0;
        continue;
      }
      this.ml[i] -= dt;
      for (let a = 0; a < 3; a++) this.smoke.pos[i * 3 + a] += this.mv[i * 3 + a] * dt;
      this.mv[i * 3] *= 1 - dt * 1.5;
      this.mv[i * 3 + 2] *= 1 - dt * 1.5;
      const t = this.ml[i] / this.mMax[i];
      this.smoke.alpha[i] = 0.35 * t * Math.min(1, (1 - t) * 8);
      this.smoke.size[i] += dt * this.mGrow[i];
    }
    for (let i = 0; i < EMBERS; i++) {
      if (this.el[i] <= 0) {
        this.embers.alpha[i] = 0;
        continue;
      }
      this.el[i] -= dt;
      for (let a = 0; a < 3; a++) this.embers.pos[i * 3 + a] += this.ev[i * 3 + a] * dt;
      this.embers.alpha[i] = Math.min(1, this.el[i] * 3);
    }
    this.shards.flush();
    this.smoke.flush();
    this.embers.flush();
    this.flash.intensity *= Math.exp(-dt * 14);
    this.punch *= Math.exp(-dt * 5);
    this.kick.multiplyScalar(Math.exp(-dt * 9));
    this.fovKick *= Math.exp(-dt * 6);
  }
}
