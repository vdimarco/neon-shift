import { describe, expect, it } from "vitest";
import { generateCity } from "../src/city/city";
import { dist } from "../src/core/math";
import { Game, newCampaign } from "../src/sim/game";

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

const send = (game: Game) => game.applyDecision({ move: { kind: "send", unitId: null, to: game.player.pos }, line: "Send." }, "test");

describe("police spawn", () => {
  it("does not put a new unit on top of a car in the crossing", () => {
    // Where would the unit appear on an untouched night?
    const probe = chase();
    send(probe);
    expect(probe.units.length).toBe(1);
    const spot = probe.units[0].car.pos;

    // Same night, but a traffic car is driving through that crossing.
    const game = chase();
    const t = game.traffic.cars.find((c) => dist(c.car.pos, game.player.pos) > 60)!;
    t.car.pos = { ...spot };
    send(game);
    expect(game.units.length).toBe(1);
    expect(dist(game.units[0].car.pos, t.car.pos)).toBeGreaterThan(4.7);
  });
});
