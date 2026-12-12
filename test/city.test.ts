import { describe, expect, it } from "vitest";
import { buildingAt, generateCity, jobsForNight, nearestNode, roadCenter, roadPath } from "../src/city/city";

describe("city generator", () => {
  it("builds the same city from the same seed", () => {
    const a = generateCity(42);
    const b = generateCity(42);
    expect(JSON.stringify(a)).toEqual(JSON.stringify(b));
    expect(JSON.stringify(generateCity(43))).not.toEqual(JSON.stringify(a));
  });

  it("keeps every road centre line clear of buildings", () => {
    for (const seed of [1, 2, 3, 99, 1234]) {
      const city = generateCity(seed);
      for (let i = 0; i <= city.n; i++) {
        const c = roadCenter(city, i);
        for (let t = 0; t <= city.size; t += 2) {
          expect(buildingAt(city, { x: c, z: t })).toBeNull();
          expect(buildingAt(city, { x: t, z: c })).toBeNull();
        }
      }
    }
  });

  it("places spawn, safehouses and jobs on open road", () => {
    for (const seed of [5, 6, 7]) {
      const city = generateCity(seed);
      expect(buildingAt(city, city.spawn, 2)).toBeNull();
      expect(city.safehouses).toHaveLength(3);
      for (const s of city.safehouses) expect(buildingAt(city, s, 2)).toBeNull();
      for (let night = 1; night <= 10; night++) {
        const jobs = jobsForNight(city, night);
        expect(jobs).toHaveLength(3);
        for (const j of jobs) {
          expect(buildingAt(city, j.pos, 2)).toBeNull();
          expect(j.risk).toBeGreaterThanOrEqual(1);
          expect(j.risk).toBeLessThanOrEqual(3);
        }
      }
    }
  });

  it("finds a road path made of neighbouring intersections", () => {
    const city = generateCity(8);
    const job = city.jobs[0];
    const path = roadPath(city, city.spawn, job.pos);
    expect(path.length).toBeGreaterThan(1);
    for (let k = 1; k < path.length - 1; k++) {
      const a = nearestNode(city, path[k - 1]);
      const b = nearestNode(city, path[k]);
      expect(Math.abs(a.i - b.i) + Math.abs(a.j - b.j)).toBe(1);
    }
  });

  it("routes around a closed intersection", () => {
    const city = generateCity(8);
    const from = { x: roadCenter(city, 2), z: roadCenter(city, 2) };
    const to = { x: roadCenter(city, 4), z: roadCenter(city, 2) };
    const open = roadPath(city, from, to);
    const closed = roadPath(city, from, to, new Set(["3,2"]));
    expect(open.length).toBe(4);
    expect(closed.length).toBeGreaterThan(open.length);
    for (const p of closed) {
      const nd = nearestNode(city, p);
      expect(`${nd.i},${nd.j}`).not.toBe("3,2");
    }
  });
});
