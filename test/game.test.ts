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

describe("on foot", () => {
  const idle = { throttle: 0, steer: 0, handbrake: false, swap: false };

  it("gets out, walks, and gets back into the same car", () => {
    const game = new Game(generateCity(7), newCampaign());
    game.selectJob(game.jobs[0].id);
    const car = game.player;
    game.step(1 / 60, { ...idle, exit: true });
    expect(game.onFoot).toBe(true);
    expect(game.parked.length).toBe(1);
    expect(game.player).not.toBe(car);
    const start = { ...game.player.pos };
    for (let k = 0; k < 60; k++) game.step(1 / 60, { ...idle, throttle: 1 });
    const walked = dist(start, game.player.pos);
    expect(walked).toBeGreaterThan(1);
    expect(walked).toBeLessThan(5);
    // Walk back and get in.
    game.player.pos = { x: car.pos.x + 1.5, z: car.pos.z };
    game.step(1 / 60, { ...idle, exit: true });
    expect(game.onFoot).toBe(false);
    expect(game.player).toBe(car);
    expect(game.parked.length).toBe(0);
  });

  it("does not let you out at speed", () => {
    const game = new Game(generateCity(7), newCampaign());
    game.selectJob(game.jobs[0].id);
    game.player.vel = { x: 20, z: 0 };
    game.step(1 / 60, { ...idle, exit: true });
    expect(game.onFoot).toBe(false);
  });

  it("takes a car from a driver in traffic", () => {
    const game = new Game(generateCity(7), newCampaign());
    game.selectJob(game.jobs[0].id);
    game.step(1 / 60, { ...idle, exit: true });
    const t = game.traffic.cars[0];
    game.player.pos = { x: t.car.pos.x + 1, z: t.car.pos.z };
    const before = game.traffic.cars.length;
    game.step(1 / 60, { ...idle, exit: true });
    expect(game.onFoot).toBe(false);
    expect(game.player).toBe(t.car);
    expect(game.ride.look).toBe(t.kind);
    expect(game.traffic.cars.length).toBe(before - 1);
    expect(game.stolen).toBe(1);
    // The old car stays in the street, empty.
    expect(game.parked.length).toBe(1);
    for (let k = 0; k < 120; k++) game.step(1 / 60, { ...idle, throttle: 1 });
    expect(dist(t.car.pos, game.parked[0].car.pos)).toBeGreaterThan(3);
  });

  it("does not walk through buildings", () => {
    const city = generateCity(7);
    const game = new Game(city, newCampaign());
    game.selectJob(game.jobs[0].id);
    game.step(1 / 60, { ...idle, exit: true });
    const b = city.buildings[0].rect;
    game.player.pos = { x: (b.minX + b.maxX) / 2, z: b.minZ - 2 };
    game.player.heading = Math.PI / 2;
    for (let k = 0; k < 300; k++) game.step(1 / 60, { ...idle, throttle: 1 });
    expect(game.player.pos.z).toBeLessThan(b.minZ);
  });

  it("does not let the car you got out of shove you into a building", () => {
    const city = generateCity(7);
    const game = new Game(city, newCampaign());
    game.selectJob(game.jobs[0].id);
    const b = city.buildings[0].rect;
    // Park against the wall with the driver's door facing it.
    game.player.pos = { x: (b.minX + b.maxX) / 2, z: b.minZ - 1.05 };
    game.player.heading = Math.PI;
    game.player.vel = { x: 0, z: 0 };
    game.step(1 / 60, { ...idle, exit: true });
    expect(game.onFoot).toBe(true);
    for (let k = 0; k < 60; k++) {
      game.step(1 / 60, idle);
      const p = game.player.pos;
      const inside = p.x > b.minX && p.x < b.maxX && p.z > b.minZ && p.z < b.maxZ;
      expect(inside).toBe(false);
    }
  });
});
