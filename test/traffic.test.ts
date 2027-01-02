import { describe, expect, it } from "vitest";
import { generateCity, inBounds } from "../src/city/city";
import { Traffic } from "../src/sim/traffic";

describe("city traffic", () => {
  it("keeps cars moving on the roads for a minute without leaving the map", () => {
    const city = generateCity(11);
    const traffic = new Traffic(city, 5, 24, city.spawn);
    expect(traffic.cars.length).toBe(24);
    const start = traffic.cars.map((t) => ({ ...t.car.pos }));
    for (let k = 0; k < 60 * 60; k++) traffic.step(1 / 60, [], [], new Set());
    let moved = 0;
    traffic.cars.forEach((t, i) => {
      expect(Number.isFinite(t.car.pos.x)).toBe(true);
      expect(inBounds(city, t.car.pos)).toBe(true);
      if (Math.hypot(t.car.pos.x - start[i].x, t.car.pos.z - start[i].z) > 30) moved++;
    });
    // Most cars should have travelled somewhere; a few may be stuck behind others.
    expect(moved).toBeGreaterThan(16);
  });

  it("turns back at a roadblock instead of driving into it", () => {
    const city = generateCity(11);
    const traffic = new Traffic(city, 9, 1, { x: -999, z: -999 });
    const t = traffic.cars[0];
    const closed = new Set([`${t.to.i},${t.to.j}`]);
    traffic.step(1 / 60, [], [], closed);
    expect(closed.has(`${t.to.i},${t.to.j}`)).toBe(false);
  });
});
