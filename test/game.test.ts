import { describe, expect, it } from "vitest";
import { generateCity } from "../src/city/city";
import { dist } from "../src/core/math";
import { Driver } from "../src/sim/driver";
import { Game, newCampaign } from "../src/sim/game";

/** A test bot that drives a full night with the same AI driver the police use. */
function playNight(seed: number, night: number, maxSeconds = 360) {
  const city = generateCity(seed);
  const campaign = newCampaign();
  campaign.night = night;
  const game = new Game(city, campaign);
  game.selectJob(game.jobs[0].id);
  const bot = new Driver();
  const dt = 1 / 60;
  const phases = new Set<string>([game.phase]);
  for (let t = 0; t < maxSeconds && !game.over; t += dt) {
    if (game.phase === "drive" || game.phase === "robbing") bot.setGoalIfFar(game.job!.pos, 2);
    else {
      const safe = [...city.safehouses].sort((a, b) => dist(a, game.player.pos) - dist(b, game.player.pos))[0];
      bot.setGoalIfFar(safe, 2);
    }
    const input = bot.update(game.player, city, dt, 20, new Set(game.roadblocks.map((r) => `${r.node.i},${r.node.j}`)));
    game.step(dt, { ...input, swap: false });
    phases.add(game.phase);
    expect(Number.isFinite(game.player.pos.x)).toBe(true);
    for (const u of game.units) expect(Number.isFinite(u.car.pos.x)).toBe(true);
  }
  return { game, phases };
}

describe("a full night", () => {
  it("lets a bot drive to the job, rob it and trip the alarm", () => {
    const { phases } = playNight(7, 1);
    expect(phases.has("robbing")).toBe(true);
    expect(phases.has("escape")).toBe(true);
  });

  it("brings police and radio calls once the alarm trips", () => {
    const { game } = playNight(7, 1, 60);
    expect(game.radioLog.length).toBeGreaterThan(0);
    expect(game.units.length + (game.over ? 1 : 0)).toBeGreaterThan(0);
  });

  it("finishes nights on many seeds without breaking", () => {
    let ended = 0;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      for (const night of [1, 5, 9]) {
        const { game } = playNight(seed, night);
        if (game.over) ended++;
      }
    }
    expect(ended).toBeGreaterThan(9);
  }, 30000);

  it("banks the whole take on a clean getaway and half otherwise", () => {
    for (const seed of [1, 2, 3, 4]) {
      const { game } = playNight(seed, 1);
      if (game.phase === "safe") expect(game.campaign.bank).toBe(game.take);
      if (game.phase === "busted" || game.phase === "wrecked") expect(game.campaign.bank).toBeLessThanOrEqual(game.take / 2);
    }
  });
});

describe("endless city", () => {
  it("keeps the city round the player however far they drive", () => {
    const city = generateCity(77);
    const game = new Game(city, newCampaign());
    game.selectJob(game.jobs[0].id);
    const dt = 1 / 60;
    // Drive east along avenue 0 for 3 km, a step at a time.
    for (let k = 0; k < 600; k++) {
      game.player.pos = { x: game.player.pos.x + 5, z: city.spawn.z };
      game.player.vel = { x: 0, z: 0 };
      game.step(dt, { throttle: 0, steer: 0, handbrake: false, swap: false });
    }
    const step = city.blockSize + city.roadWidth;
    const bi = Math.floor(game.player.pos.x / step);
    expect(game.player.pos.x).toBeGreaterThan(2900);
    expect(bi).toBeGreaterThanOrEqual(city.i0 + 2);
    expect(bi).toBeLessThanOrEqual(city.i0 + city.n - 2);
    // The streets round the player have traffic again.
    const near = game.traffic.cars.filter((c) => dist(c.car.pos, game.player.pos) < step * 5);
    expect(near.length).toBeGreaterThan(5);
    expect(city.safehouses.length).toBeGreaterThan(4);
  });
});
