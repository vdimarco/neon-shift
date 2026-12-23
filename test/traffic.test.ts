import { describe, expect, it } from "vitest";
import { generateCity, inBounds, nodePos } from "../src/city/city";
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

  it("waits short of the barrier when roadblocks close both ends of its street", () => {
    const city = generateCity(11);
    const traffic = new Traffic(city, 9, 1, { x: -999, z: -999 });
    const t = traffic.cars[0];
    const ends = [t.from, t.to];
    const closed = new Set(ends.map((n) => `${n.i},${n.j}`));
    const h = city.roadWidth / 2 - 0.5;
    const rects = ends.map((n) => {
      const c = nodePos(city, n);
      return { minX: c.x - h, maxX: c.x + h, minZ: c.z - h, maxZ: c.z + h };
    });
    let flips = 0;
    let last = `${t.to.i},${t.to.j}`;
    for (let k = 0; k < 60 * 10; k++) {
      traffic.step(1 / 60, [], rects, closed);
      const now = `${t.to.i},${t.to.j}`;
      if (now !== last) flips++;
      last = now;
    }
    // No turning round on the spot over and over: there is nowhere to go.
    expect(flips).toBeLessThan(2);
    // The car has pulled up and is waiting for the barrier in front of it.
    expect(Math.hypot(t.car.vel.x, t.car.vel.z)).toBeLessThan(0.5);
    expect(t.braking).toBe(true);
    for (const r of rects) {
      const d = Math.hypot(Math.max(r.minX - t.car.pos.x, 0, t.car.pos.x - r.maxX), Math.max(r.minZ - t.car.pos.z, 0, t.car.pos.z - r.maxZ));
      expect(d).toBeGreaterThan(2);
    }
  });
});
