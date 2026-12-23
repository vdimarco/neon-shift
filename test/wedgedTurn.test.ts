import { describe, expect, it } from "vitest";
import { generateCity } from "../src/city/city";
import type { Rect } from "../src/core/math";
import { PLAYER_CAR, newCar, stepCar } from "../src/sim/car";

const dt = 1 / 60;

describe("a car wedged between two buildings", () => {
  it("does not jump out when it turns while stuck", () => {
    // An empty window, with two buildings a little more than a car's width apart.
    const city = { ...generateCity(25), buildings: [] };
    const ox = 261 - 153;
    const oz = 261 + 88;
    const walls: Rect[] = [
      { minX: 146.36 + ox, maxX: 153.77 + ox, minZ: -97.22 + oz, maxZ: -89.45 + oz },
      { minX: 151.68 + ox, maxX: 156.37 + ox, minZ: -87.21 + oz, maxZ: -82.85 + oz },
    ];
    // In the gap, pointing along it, then turning hard into the far building.
    const car = newCar({ x: 150 + ox, z: -88.33 + oz }, 0);
    let worst = 0;
    for (let i = 0; i < 3000; i++) {
      const before = { ...car.pos };
      const v0 = Math.hypot(car.vel.x, car.vel.z);
      stepCar(car, { throttle: 0.6, steer: 1, handbrake: false }, PLAYER_CAR, dt, city, walls);
      const moved = Math.hypot(car.pos.x - before.x, car.pos.z - before.z);
      const allowed = Math.max(v0, Math.hypot(car.vel.x, car.vel.z)) * dt;
      worst = Math.max(worst, moved - allowed);
    }
    expect(worst).toBeLessThan(0.5);
  });
});
