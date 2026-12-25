import { describe, expect, it } from "vitest";
import { generateCity } from "../src/city/city";
import { Game, newCampaign } from "../src/sim/game";

const at = (game: Game, dx: number, speed: number) => {
  const j = game.job!.pos;
  game.player.pos = { x: j.x - dx, z: j.z };
  game.player.heading = 0;
  game.player.vel = { x: speed, z: 0 };
  return (game as unknown as { autoThrottle(): number }).autoThrottle();
};

describe("auto-gas on phones", () => {
  const game = new Game(generateCity(2027), newCampaign());
  game.selectJob(game.jobs[0].id);

  it("drives on far from the job", () => {
    expect(at(game, 200, 25)).toBe(1);
  });
  it("brakes when coming in fast near the job, and creeps in slowly", () => {
    expect(at(game, 25, 20)).toBe(-1);
    expect(at(game, 25, 2)).toBeGreaterThan(0);
    expect(at(game, 4, 3)).toBe(-1);
  });
  it("holds the car still while the crew is inside", () => {
    game.phase = "robbing";
    expect(at(game, 2, 2)).toBe(-1);
    expect(at(game, 2, 0)).toBe(0);
    game.phase = "escape";
    expect(at(game, 2, 0)).toBe(1);
  });
});
