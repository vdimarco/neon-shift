import * as THREE from "three";

/**
 * Street furniture is drawn as instanced meshes. When a car knocks a piece
 * down, its instances are hidden and a loose copy takes their place, which
 * falls (poles, signs) or tumbles away (bins, boxes, benches) and then lies
 * where it lands.
 */
interface Slot {
  mesh: THREE.InstancedMesh;
  index: number;
  /** False for parts that only vanish, like a lamp's pool of light on the ground. */
  copy: boolean;
}

const slots = new Map<string, Slot[]>();
const down = new Set<string>();

/** Remember that instance `index` of `mesh` draws (part of) piece `id`. */
export function registerPiece(id: string, mesh: THREE.InstancedMesh, index: number, copy = true) {
  const list = slots.get(id) ?? [];
  // A chunk drawn again replaces the old slots.
  const live = list.filter((s) => s.mesh.parent);
  live.push({ mesh, index, copy });
  slots.set(id, live);
  if (down.has(id)) hide(mesh, index);
}

export const isDown = (id: string) => down.has(id);

const zero = new THREE.Matrix4().makeScale(0, 0, 0);
function hide(mesh: THREE.InstancedMesh, index: number) {
  mesh.setMatrixAt(index, zero);
  mesh.instanceMatrix.needsUpdate = true;
}

interface Loose {
  group: THREE.Group;
  how: "fall" | "fly";
  /** Fall: tip angle and its rate, about an axis across the push. */
  tip: number;
  tipRate: number;
  axis: THREE.Vector3;
  /** Fly: velocity and spin. */
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  age: number;
  resting: boolean;
  base: THREE.Vector3;
  height: number;
}

const GRAVITY = 14;

export class Debris {
  readonly group = new THREE.Group();
  private loose: Loose[] = [];
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();
  private p = new THREE.Vector3();

  /** A car knocked piece `id` over, pushing it at (vx, vz) m/s. */
  knock(id: string, vx: number, vz: number, how: "fall" | "fly") {
    if (down.has(id)) return;
    down.add(id);
    const list = (slots.get(id) ?? []).filter((s) => s.mesh.parent);
    if (!list.some((s) => s.copy)) {
      for (const sl of list) hide(sl.mesh, sl.index);
      return;
    }
    const group = new THREE.Group();
    let base: THREE.Vector3 | null = null;
    let top = 0;
    for (const { mesh, index, copy } of list) {
      mesh.getMatrixAt(index, this.m);
      hide(mesh, index);
      if (!copy) continue;
      const part = new THREE.Mesh(mesh.geometry, mesh.material);
      this.m.decompose(this.p, this.q, this.s);
      if (!base) base = new THREE.Vector3(this.p.x, 0, this.p.z);
      part.matrixAutoUpdate = false;
      part.castShadow = true;
      // The part's place relative to the base, so it turns about the base.
      part.matrix.copy(this.m).premultiply(new THREE.Matrix4().makeTranslation(-base.x, 0, -base.z));
      mesh.geometry.computeBoundingBox();
      const bb = mesh.geometry.boundingBox!.clone().applyMatrix4(part.matrix);
      top = Math.max(top, bb.max.y);
      group.add(part);
    }
    group.position.copy(base!);
    if (how === "fly") {
      // Thrown things turn about their middle, not their foot.
      const lift = new THREE.Matrix4().makeTranslation(0, -top / 2, 0);
      for (const c of group.children) c.matrix.premultiply(lift);
      group.position.y = top / 2;
    }
    this.group.add(group);
    const speed = Math.hypot(vx, vz);
    const dir = new THREE.Vector3(vx, 0, vz).normalize();
    // Tip about the horizontal line at right angles to the push.
    const axis = new THREE.Vector3(dir.z, 0, -dir.x);
    this.loose.push({
      group,
      how,
      tip: 0,
      tipRate: how === "fall" ? 0.6 + speed * 0.12 : 0,
      axis,
      vel: new THREE.Vector3(vx, how === "fly" ? 2 + speed * 0.35 : 0, vz),
      spin: new THREE.Vector3(axis.x * (4 + speed * 0.6), (Math.random() - 0.5) * 6, axis.z * (4 + speed * 0.6)),
      age: 0,
      resting: false,
      base: base!,
      height: Math.max(0.5, top),
    });
    // Keep the street tidy: the oldest wrecks go once there are many.
    while (this.loose.length > 60) {
      const old = this.loose.shift()!;
      this.group.remove(old.group);
    }
  }

  update(dt: number) {
    for (const l of this.loose) {
      if (l.resting) continue;
      l.age += dt;
      if (l.how === "fall") {
        // A pole hinged at its foot: gravity pulls it over faster as it leans.
        const g = (1.5 * GRAVITY) / (2 * l.height);
        l.tipRate += g * Math.sin(Math.max(l.tip, 0.05)) * dt;
        l.tip += l.tipRate * dt;
        if (l.tip >= Math.PI / 2 - 0.02) {
          // It slams flat, bounces once a little, then lies still.
          l.tip = Math.PI / 2 - 0.02;
          if (l.tipRate > 1.5) l.tipRate = -l.tipRate * 0.18;
          else l.resting = true;
        }
        l.group.quaternion.setFromAxisAngle(l.axis, l.tip);
        // The foot slides a little the way it was pushed.
        const slide = Math.min(1, l.age * 3) * 0.6;
        l.group.position.set(l.base.x + l.vel.x * 0.04 * slide, 0, l.base.z + l.vel.z * 0.04 * slide);
      } else {
        l.vel.y -= GRAVITY * dt;
        l.group.position.addScaledVector(l.vel, dt);
        this.q.setFromEuler(new THREE.Euler(l.spin.x * dt, l.spin.y * dt, l.spin.z * dt));
        l.group.quaternion.premultiply(this.q);
        const floor = l.height * 0.25;
        if (l.group.position.y <= floor) {
          l.group.position.y = floor;
          if (l.vel.y < -2) {
            l.vel.y *= -0.3;
            l.vel.x *= 0.6;
            l.vel.z *= 0.6;
            l.spin.multiplyScalar(0.5);
          } else {
            l.vel.y = 0;
            const k = Math.max(0, 1 - dt * 5);
            l.vel.x *= k;
            l.vel.z *= k;
            l.spin.multiplyScalar(k);
            if (l.vel.lengthSq() < 0.01) l.resting = true;
          }
        }
      }
    }
  }
}
