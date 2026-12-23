import { describe, expect, it } from "vitest";
import * as THREE from "three";

// The people use small drawn textures; give them a canvas that draws nothing.
const noop: object = new Proxy(function () {}, { get: (_, k) => (k === "data" ? new Uint8ClampedArray(4) : noop), apply: () => noop });
(globalThis as Record<string, unknown>).document ??= {
  createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }),
};
const { Life } = await import("../src/render/life");

const walk = { rect: { minX: 0, maxX: 20, minZ: 0, maxZ: 20 }, district: "downtown", shops: 0 };

function oneWalker() {
  const life = new Life({ walks: [walk], vents: [], chimneys: [] } as never, 3, 1, false);
  life.walkers.splice(1);
  const w = life.walkers[0];
  w.s = 10;
  w.speed = 0;
  w.dodge = 0;
  return { life, w };
}

describe("people and cars", () => {
  const focus = new THREE.Vector3();
  const still = { x: 100, z: 100, speed: 0 };

  it("scoops a person onto the hood of a fast car, then drops them in the road", () => {
    const { life, w } = oneWalker();
    // The walker stands at (10, 0). A car comes along +x at 14 m/s.
    const car = { x: 7.5, z: 0, vx: 14, vz: 0, heading: 0, player: true };
    let hits = life.update(1 / 60, 0, still, focus, [car]);
    for (let k = 0; k < 5 && !hits.length; k++) {
      car.x += car.vx / 60;
      hits = life.update(1 / 60, 0, still, focus, [car]);
    }
    expect(hits).toHaveLength(1);
    expect(hits[0].player).toBe(true);
    expect(w.rag).toBeDefined();
    let top = 0;
    // The car brakes hard after the hit.
    for (let k = 0; k < 60 * 3; k++) {
      car.vx = Math.max(0, car.vx - 9 / 60);
      car.x += car.vx / 60;
      life.update(1 / 60, k / 60, still, focus, [car]);
      top = Math.max(top, w.rag ? w.rag.p[2 * 3 + 1] : 0);
    }
    // The hips rode up onto the hood, and the body ended up ahead in the road.
    expect(top).toBeGreaterThan(0.9);
    expect(w.x).toBeGreaterThan(14);
    for (let k = 0; k < 60 * 16; k++) life.update(1 / 60, k / 60, still, focus, [car]);
    expect(w.rag).toBeUndefined();
  });

  it("leaves a person standing when a car only creeps past", () => {
    const { life, w } = oneWalker();
    const hits = life.update(1 / 60, 0, still, focus, [{ x: 9.5, z: 0, vx: 1, vz: 0, heading: 0 }]);
    expect(hits).toHaveLength(0);
    expect(w.rag).toBeUndefined();
  });
});
