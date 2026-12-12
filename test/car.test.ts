import { describe, expect, it } from "vitest";
import { generateCity, roadCenter } from "../src/city/city";
import { PLAYER_CAR, forwardSpeed, newCar, stepCar } from "../src/sim/car";

const city = generateCity(3);
const dt = 1 / 60;

describe("car handling", () => {
  it("speeds up under throttle and stops at its top speed", () => {
    const car = newCar({ x: roadCenter(city, 0), z: roadCenter(city, 0) }, Math.PI / 2);
    for (let i = 0; i < 60; i++) stepCar(car, { throttle: 1, steer: 0, handbrake: false }, PLAYER_CAR, dt, city);
    expect(forwardSpeed(car)).toBeGreaterThan(10);
    for (let i = 0; i < 600; i++) stepCar(car, { throttle: 1, steer: 0, handbrake: false }, PLAYER_CAR, dt, city);
    expect(forwardSpeed(car)).toBeLessThanOrEqual(PLAYER_CAR.maxSpeed + 0.01);
  });

  it("does not drive through a building", () => {
    const b = city.buildings.find((x) => x.height > 4)!;
    const cz = (b.rect.minZ + b.rect.maxZ) / 2;
    const car = newCar({ x: b.rect.minX - 20, z: cz }, 0);
    for (let i = 0; i < 300; i++) stepCar(car, { throttle: 1, steer: 0, handbrake: false }, PLAYER_CAR, dt, city);
    expect(car.pos.x).toBeLessThan(b.rect.minX);
    expect(car.damage).toBeGreaterThan(0);
  });

  it("slides more with the handbrake on", () => {
    const run = (handbrake: boolean) => {
      const car = newCar({ x: roadCenter(city, 4), z: roadCenter(city, 0) }, Math.PI / 2);
      car.vel = { x: 0, z: 25 };
      let slide = 0;
      for (let i = 0; i < 40; i++) {
        stepCar(car, { throttle: 0, steer: 1, handbrake }, PLAYER_CAR, dt, city);
        const side = { x: -Math.sin(car.heading), z: Math.cos(car.heading) };
        slide += Math.abs(car.vel.x * side.x + car.vel.z * side.z);
      }
      return slide;
    };
    expect(run(true)).toBeGreaterThan(run(false));
  });
});
