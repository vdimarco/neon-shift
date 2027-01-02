import { afterEach, describe, expect, it } from "vitest";
import { generateCity, roadCenter } from "../src/city/city";
import { WARP, gridToWorldVec, setWarp, toGrid, toWorld, worldToGridVec } from "../src/core/warp";
import { PLAYER_CAR, newCar, stepCar } from "../src/sim/car";
import { Traffic } from "../src/sim/traffic";

const dt = 1 / 60;
afterEach(() => setWarp(0));

describe("bent streets", () => {
  it("turns grid points into world points and back", () => {
    setWarp(12);
    for (const g of [{ x: 0, z: 0 }, { x: 137, z: -412 }, { x: -903, z: 77 }]) {
      const back = toGrid(toWorld(g));
      expect(Math.abs(back.x - g.x)).toBeLessThan(1e-3);
      expect(Math.abs(back.z - g.z)).toBeLessThan(1e-3);
      const v = { x: 0.6, z: -0.8 };
      const r = worldToGridVec(g, gridToWorldVec(g, v));
      expect(Math.abs(r.x - v.x) + Math.abs(r.z - v.z)).toBeLessThan(1e-9);
    }
  });

  it("bends a street by about 12 m", () => {
    setWarp(12);
    let lo = Infinity;
    let hi = -Infinity;
    for (let z = 0; z < 320; z += 4) {
      const x = toWorld({ x: 100, z }).x;
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
    expect(hi - lo).toBeGreaterThan(2 * WARP.a - 1);
  });

  it("makes a car that does not steer leave its street", () => {
    setWarp(12);
    const city = generateCity(3);
    const car = newCar({ x: roadCenter(city, 0), z: roadCenter(city, 0) }, Math.PI / 2);
    const x0 = car.pos.x;
    for (let i = 0; i < 300; i++) stepCar(car, { throttle: 1, steer: 0, handbrake: false }, PLAYER_CAR, dt, city);
    expect(Math.abs(car.pos.x - x0) > 1.5 || car.damage > 0).toBe(true);
  });

  it("lets traffic follow the bends without crashing much", () => {
    setWarp(12);
    const city = generateCity(5);
    const t = new Traffic(city, 9, 10, { x: 1e6, z: 1e6 });
    for (let i = 0; i < 60 * 30; i++) t.step(dt, [], [], city.closedEdges);
    const hurt = t.cars.filter((c) => c.car.damage > 20).length;
    expect(hurt).toBeLessThanOrEqual(1);
  });
});
