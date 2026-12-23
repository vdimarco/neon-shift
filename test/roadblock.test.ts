import { describe, expect, it } from "vitest";
import { generateCity, nearestNode, nodePos } from "../src/city/city";
import { dist } from "../src/core/math";
import { Game, newCampaign } from "../src/sim/game";

/** A night mid-chase, with roadblocks allowed and money to place them. */
function chase() {
  const campaign = newCampaign();
  campaign.night = 5;
  const game = new Game(generateCity(1), campaign);
  game.selectJob(game.jobs[0].id);
  game.phase = "escape";
  game.heat = 3;
  game.budget = 20;
  return game;
}

describe("roadblocks", () => {
  it("do not go up on top of a traffic car in the crossing", () => {
    const game = chase();
    const t = game.traffic.cars.find((c) => dist(c.car.pos, game.player.pos) > 60)!;
    const node = nearestNode(game.city, t.car.pos);
    // The car is driving through the middle of the crossing.
    t.car.pos = { ...nodePos(game.city, node) };
    const before = { ...t.car.pos };
    game.applyDecision({ move: { kind: "roadblock", node }, line: "Roadblock." }, "test");
    game.step(1 / 60, { throttle: 0, steer: 0, handbrake: false, exit: false, swap: false });
    const speed = Math.max(Math.hypot(t.car.vel.x, t.car.vel.z), 20);
    expect(dist(before, t.car.pos)).toBeLessThan((speed / 60) * 1.5);
    for (const r of game.roadblocks) {
      const inside = t.car.pos.x > r.rect.minX && t.car.pos.x < r.rect.maxX && t.car.pos.z > r.rect.minZ && t.car.pos.z < r.rect.maxZ;
      expect(inside).toBe(false);
    }
  });

  it("still go up on an empty crossing", () => {
    const game = chase();
    const step = game.city.blockSize + game.city.roadWidth;
    const p = nearestNode(game.city, game.player.pos);
    const node = { i: p.i + 2, j: p.j + 2 };
    for (const c of game.traffic.cars) if (dist(c.car.pos, nodePos(game.city, node)) < step) c.car.pos = { x: -9999, z: -9999 };
    game.applyDecision({ move: { kind: "roadblock", node }, line: "Roadblock." }, "test");
    expect(game.roadblocks.length).toBe(1);
  });
});
