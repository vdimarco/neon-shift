import { describe, expect, it } from "vitest";
import { generateCity, nodePos } from "../src/city/city";
import { newCar } from "../src/sim/car";
import { Traffic } from "../src/sim/traffic";

describe("traffic rejoining the lane after a knock", () => {
  it("treats a crossing it has not reached yet as ahead, so a roadblock there turns it round", () => {
    const city = generateCity(11);
    const traffic = new Traffic(city, 9, 1, { x: -999, z: -999 });
    const t = traffic.cars[0];
    const node = { i: city.i0 + 3, j: city.j0 + 2 };
    const c = nodePos(city, node);
    // Heading west in the right-hand lane, short of the crossing, just knocked.
    // Far enough out that the game would still let a barrier go up there.
    t.car = newCar({ x: c.x + 14, z: c.z - 3.4 }, Math.PI);
    t.stunned = 1 / 60;
    traffic.step(1 / 60, [], [], new Set());
    // A roadblock goes up on the crossing in front of the car.
    const h = city.roadWidth / 2 - 0.5;
    const rects = [{ minX: c.x - h, maxX: c.x + h, minZ: c.z - h, maxZ: c.z + h }];
    const closed = new Set([`${node.i},${node.j}`]);
    const start = { ...t.car.pos };
    for (let k = 0; k < 60 * 8; k++) traffic.step(1 / 60, [], rects, closed);
    // It must not sit pressed against the barrier: it turns round and drives off.
    expect(Math.hypot(t.car.pos.x - start.x, t.car.pos.z - start.z)).toBeGreaterThan(20);
  });
});
