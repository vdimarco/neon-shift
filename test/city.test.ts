import { describe, expect, it } from "vitest";
import { buildingAt, generateCity, jobsForNight, moveWindow, nearestNode, roadCenter, roadPath, streetNameEW, streetNameNS , edgeKey } from "../src/city/city";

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
      // One safehouse in every 3 by 3 patch of blocks: 9 in a 9 by 9 window.
      expect(city.safehouses.length).toBeGreaterThanOrEqual(8);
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
    city.closedEdges = new Set();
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

  it("has no edge: two windows that overlap agree on every block", () => {
    const a = generateCity(21, { i0: 0, j0: 0 });
    const b = generateCity(21, { i0: 5, j0: -3 });
    const at = (c: typeof a, ix: number, iz: number) => c.blocks.find((k) => k.ix === ix && k.iz === iz);
    let shared = 0;
    for (const blk of a.blocks) {
      const other = at(b, blk.ix, blk.iz);
      if (!other) continue;
      shared++;
      expect(JSON.stringify(other)).toEqual(JSON.stringify(blk));
    }
    expect(shared).toBe(4 * 6);
    // Far away, the city still has streets, buildings and safehouses.
    const far = generateCity(21, { i0: 400, j0: -250 });
    expect(far.buildings.length).toBeGreaterThan(50);
    expect(far.safehouses.length).toBeGreaterThanOrEqual(8);
    for (const s of far.safehouses) expect(buildingAt(far, s, 2)).toBeNull();
  });

  it("moves the window in place and names any street", () => {
    const city = generateCity(9);
    const ref = city;
    moveWindow(city, 30, 12);
    expect(ref.i0).toBe(30);
    expect(city.blocks[0].ix).toBe(30);
    expect(city.streetsNS[0]).toBe(streetNameNS(30));
    expect(streetNameEW(0)).toBe("Lakeshore");
    expect(streetNameEW(3)).toBe("Third");
    expect(streetNameEW(40)).toBe("40th");
    expect(streetNameNS(-2)).toContain("West");
    const c = roadCenter(city, 34);
    for (let t = city.j0 * 58; t <= city.j0 * 58 + city.size; t += 2) expect(buildingAt(city, { x: c, z: t })).toBeNull();
  });

  it("has roadworks, ice, ramps and curved park roads, and routes round roadworks", () => {
    let works = 0, ice = 0, ramps = 0, arcs = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const c = generateCity(seed);
      works += c.works.length;
      ice += c.ice.length;
      ramps += c.ramps.length;
      arcs += c.arcs.length;
      for (const w of c.works) expect(c.closedEdges.has(w.edge)).toBe(true);
    }
    expect(works).toBeGreaterThan(0);
    expect(ice).toBeGreaterThan(0);
    expect(ramps).toBeGreaterThan(0);
    expect(arcs).toBeGreaterThan(0);
    const city = generateCity(8);
    city.closedEdges = new Set([edgeKey({ i: 2, j: 2 }, { i: 3, j: 2 })]);
    const path = roadPath(city, { x: roadCenter(city, 2), z: roadCenter(city, 2) }, { x: roadCenter(city, 3), z: roadCenter(city, 2) });
    expect(path.length).toBeGreaterThan(3);
  });
});
