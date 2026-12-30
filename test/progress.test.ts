import { describe, expect, it } from "vitest";
import { generateCity, nodePos } from "../src/city/city";
import { PLAYER_CAR } from "../src/sim/car";
import { Game, newCampaign } from "../src/sim/game";
import {
  BONUSES,
  bonusFor,
  buy,
  dailySetup,
  emptyBest,
  gradeRun,
  metBonus,
  nextPrice,
  recordDaily,
  recordNight,
  shareLine,
  upgradedSpec,
} from "../src/sim/progress";

const idle = { throttle: 0, steer: 0, handbrake: false, swap: false };

describe("garage", () => {
  it("spends the bank one level at a time and stops at the top level", () => {
    const c = { ...newCampaign(), bank: 10000 };
    expect(buy(c, "armour")).toBe(true);
    expect(c.bank).toBe(7000);
    expect(buy(c, "armour")).toBe(true);
    expect(c.bank).toBe(1000);
    expect(nextPrice(c.upgrades, "armour")).toBeNull();
    expect(buy(c, "armour")).toBe(false);
    // Not enough money: nothing changes.
    expect(buy(c, "engine")).toBe(false);
    expect(c.bank).toBe(1000);
  });

  it("puts the upgrades on tonight's car", () => {
    const spec = upgradedSpec(PLAYER_CAR, { engine: 2, tyres: 1 });
    expect(spec.maxSpeed).toBeGreaterThan(PLAYER_CAR.maxSpeed * 1.1);
    expect(spec.iceGrip).toBeGreaterThan(0.3);
    const c = { ...newCampaign(), upgrades: { swap: 1 } };
    const g = new Game(generateCity(7), c);
    expect(g.swapsLeft).toBe(2);
  });

  it("armour cuts crash damage", () => {
    const hit = (upgrades: Record<string, number>) => {
      const g = new Game(generateCity(7), { ...newCampaign(), upgrades });
      g.selectJob(g.jobs[0].id);
      g.step(1 / 60, idle);
      g.player.damage += 40; // a crash this step
      g.step(1 / 60, idle);
      return g.player.damage;
    };
    expect(hit({})).toBeCloseTo(40, 0);
    expect(hit({ armour: 2 })).toBeCloseTo(40 * 0.5625, 0);
  });
});

describe("bonus goals and grades", () => {
  const run = { escapeTime: 30, maxHeat: 2, crashes: 0, damage: 5, sameCar: true };

  it("gives every job one of the goals, the same each time", () => {
    const g = new Game(generateCity(7), newCampaign());
    for (const j of g.jobs) {
      expect(Object.keys(BONUSES)).toContain(bonusFor(j));
      expect(bonusFor(j)).toBe(bonusFor({ ...j }));
    }
  });

  it("checks each goal against the run", () => {
    expect(metBonus("clean", run)).toBe(true);
    expect(metBonus("clean", { ...run, crashes: 1 })).toBe(false);
    expect(metBonus("quick", { ...run, escapeTime: 50 })).toBe(false);
    expect(metBonus("ghost", { ...run, maxHeat: 3 })).toBe(false);
    expect(metBonus("loyal", { ...run, sameCar: false })).toBe(false);
    expect(metBonus("shine", { ...run, damage: 25 })).toBe(false);
  });

  it("grades a fast, quiet run above a slow, loud one", () => {
    expect(gradeRun({ ...run, maxHeat: 1 }, true)).toBe("S");
    expect(gradeRun({ escapeTime: 90, maxHeat: 5, crashes: 6, damage: 70, sameCar: false }, false)).toBe("D");
  });

  it("keeps a quarter of the take after a bust", () => {
    const g = new Game(generateCity(7), newCampaign());
    g.selectJob(g.jobs[0].id);
    g.take = 4000;
    (g as unknown as { end: (o: string) => void }).end("busted");
    expect(g.campaign.log.at(-1)!.take).toBe(1000);
    expect(g.result?.grade).toBeNull();
  });
});

describe("police memory", () => {
  it("names the routes the police remember and says when they block one", () => {
    const city = generateCity(7);
    const c = newCampaign();
    c.habits = { "6,5": 2 };
    const g = new Game(city, c);
    expect(g.knownRoutes()[0]).toMatch(/ and /);
    g.selectJob(g.jobs[0].id);
    g.events.length = 0;
    // Far from the player, so the block is allowed.
    const node = { i: 6, j: 5 };
    expect(Math.hypot(nodePos(city, node).x - g.player.pos.x, nodePos(city, node).z - g.player.pos.z)).toBeGreaterThan(25);
    const ok = (g as unknown as { applyMove: (m: unknown) => boolean }).applyMove({ kind: "roadblock", node });
    expect(ok).toBe(true);
    expect(g.habitBlocks.length).toBe(1);
    expect(g.events.some((e) => e.type === "message" && /remember/.test(e.text))).toBe(true);
  });
});

describe("best scores and the daily city", () => {
  it("keeps the better grade for a night", () => {
    const b = emptyBest();
    expect(recordNight(b, "1", "B", 2000)).toBe(true);
    expect(recordNight(b, "1", "C", 9000)).toBe(false);
    expect(recordNight(b, "1", "A", 1000)).toBe(true);
    expect(b.nights["1"].grade).toBe("A");
  });

  it("keeps the bigger take for a day, and only two weeks of days", () => {
    const b = emptyBest();
    for (let d = 1; d <= 20; d++) recordDaily(b, `2026-12-${String(d).padStart(2, "0")}`, "B", 1000, 40);
    expect(Object.keys(b.daily).length).toBe(14);
    expect(recordDaily(b, "2026-12-20", "C", 500, 40)).toBe(false);
    expect(recordDaily(b, "2026-12-20", "C", 5000, 40)).toBe(true);
  });

  it("gives everyone the same city on the same day, and a new one the next day", () => {
    expect(dailySetup("2026-12-30")).toEqual(dailySetup("2026-12-30"));
    expect(dailySetup("2026-12-30").seed).not.toBe(dailySetup("2026-12-31").seed);
    const n = dailySetup("2026-12-30").night;
    expect(n).toBeGreaterThanOrEqual(1);
    expect(n).toBeLessThanOrEqual(10);
  });

  it("writes a share line with the date, result and link", () => {
    const line = shareLine("2026-12-30", "safe", "A", 3450, 41.2, "https://example.test/?daily=1");
    expect(line).toBe("Night Shift daily city, Dec 30: Clean getaway, grade A, $3,450 kept in 41 s. https://example.test/?daily=1");
  });
});
