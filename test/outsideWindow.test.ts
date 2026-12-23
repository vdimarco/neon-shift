import { describe, expect, it } from "vitest";
import { generateCity, moveWindow } from "../src/city/city";
import { PLAYER_CAR, newCar, stepCar } from "../src/sim/car";

const dt = 1 / 60;

describe("buildings outside the city window", () => {
  it("a car past the window's edge still hits the buildings there", () => {
    // The window round the start, and a building far outside it.
    const city = generateCity(3);
    const far = generateCity(3, { i0: 20, j0: 20 });
    const b = far.buildings.find((x) => x.height > 4)!;
    const cz = (b.rect.minZ + b.rect.maxZ) / 2;
    const car = newCar({ x: b.rect.minX - 20, z: cz }, 0);
    for (let i = 0; i < 300; i++) stepCar(car, { throttle: 1, steer: 0, handbrake: false }, PLAYER_CAR, dt, city);
    expect(car.pos.x).toBeLessThan(b.rect.minX);

    // When the window comes round, the car is not found inside the building.
    const before = { ...car.pos };
    moveWindow(city, 20, 20);
    stepCar(car, { throttle: 0, steer: 0, handbrake: true }, PLAYER_CAR, dt, city);
    expect(Math.hypot(car.pos.x - before.x, car.pos.z - before.z)).toBeLessThan(1);
  });
});
