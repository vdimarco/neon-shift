import { describe, expect, it } from "vitest";
import { SKY_H, generateCity, skySurface } from "../src/city/city";
import { PLAYER_CAR, newCar, stepCar } from "../src/sim/car";

const dt = 1 / 60;
const go = { throttle: 1, steer: 0, handbrake: false };

function cityWithSkyway() {
  for (let seed = 1; seed < 60; seed++) {
    const c = generateCity(seed, { n: 12, i0: -2, j0: -2 });
    const s = c.skyways.find((k) => k.ns);
    if (s) return { c, s };
  }
  throw new Error("no raised road found");
}

describe("raised roads", () => {
  it("are made the same way by two windows that overlap", () => {
    const a = generateCity(7, { n: 12, i0: 0, j0: 0 }).skyways;
    const b = generateCity(7, { n: 12, i0: 3, j0: 2 }).skyways;
    const key = (s: { ns: boolean; line: number; t0: number }) => `${s.ns}:${s.line}:${s.t0}`;
    const shared = a.filter((s) => b.some((t) => key(t) === key(s)));
    for (const s of shared) expect(b.find((t) => key(t) === key(s))).toEqual(s);
  });

  it("lets a car drive up the ramp onto the deck", () => {
    const { c, s } = cityWithSkyway();
    const car = newCar({ x: s.line + 2, z: s.t0 - 4 }, Math.PI / 2);
    for (let i = 0; i < 60 * 5 && car.pos.z < s.t0 + s.ramp + 20; i++) stepCar(car, go, PLAYER_CAR, dt, c);
    expect(car.pos.z).toBeGreaterThan(s.t0 + s.ramp + 10);
    expect(car.y ?? 0).toBeCloseTo(SKY_H, 1);
  });

  it("stops a car that drives into the side of a ramp", () => {
    const { c, s } = cityWithSkyway();
    const t = s.t0 + s.ramp * 0.7;
    expect(skySurface(s, t)).toBeGreaterThan(2);
    const car = newCar({ x: s.line - 12, z: t }, 0);
    for (let i = 0; i < 90; i++) stepCar(car, go, PLAYER_CAR, dt, c);
    expect(car.pos.x).toBeLessThan(s.line - s.w / 2);
    expect(car.y ?? 0).toBe(0);
  });

  it("lets a car drive under the deck beside the pillars", () => {
    const { c, s } = cityWithSkyway();
    const z = s.t0 + s.ramp + 30;
    const car = newCar({ x: s.line + 3.6, z }, Math.PI / 2);
    for (let i = 0; i < 120; i++) stepCar(car, go, PLAYER_CAR, dt, c, c.pillars);
    expect(car.pos.z).toBeGreaterThan(z + 10);
    expect(car.y ?? 0).toBe(0);
  });

  it("closes the street under it to traffic", () => {
    const { c } = cityWithSkyway();
    expect(c.closedEdges.size).toBeGreaterThan(0);
    expect(c.pillars.length).toBeGreaterThan(0);
  });
});
