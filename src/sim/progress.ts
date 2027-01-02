/**
 * What carries a player from one night to the next: upgrades bought with the
 * bank, a bonus goal on each job, a grade for each getaway, best scores, and
 * the daily city that everyone plays on the same day.
 */
import type { JobSite } from "../city/city";
import type { CarSpec } from "./car";
import { ICE_GRIP } from "./car";

// ---- Garage -------------------------------------------------------------

export type UpgradeId = "armour" | "engine" | "tyres" | "swap" | "scanner";

export interface Upgrade {
  id: UpgradeId;
  name: string;
  /** What one level does, in a few words. */
  what: string;
  /** The price of each level, in order. */
  prices: number[];
}

export const UPGRADES: Upgrade[] = [
  { id: "armour", name: "Armour", what: "Crashes do a quarter less damage", prices: [3000, 6000] },
  { id: "engine", name: "Engine", what: "More top speed and pick-up", prices: [3500, 7000] },
  { id: "tyres", name: "Ice tyres", what: "Much better grip on black ice", prices: [2500] },
  { id: "swap", name: "Spare car", what: "One more car swap each night", prices: [3000] },
  { id: "scanner", name: "Police scanner", what: "You lose the police faster", prices: [4000] },
];

export type Upgrades = Partial<Record<UpgradeId, number>>;

export const level = (u: Upgrades | undefined, id: UpgradeId): number => u?.[id] ?? 0;

/** The price of the next level, or null when it is maxed out. */
export function nextPrice(u: Upgrades | undefined, id: UpgradeId): number | null {
  const up = UPGRADES.find((x) => x.id === id)!;
  return up.prices[level(u, id)] ?? null;
}

/** Buy the next level if the bank covers it. Returns true when bought. */
export function buy(c: { bank: number; upgrades?: Upgrades }, id: UpgradeId): boolean {
  const price = nextPrice(c.upgrades, id);
  if (price === null || c.bank < price) return false;
  c.bank -= price;
  c.upgrades = { ...c.upgrades, [id]: level(c.upgrades, id) + 1 };
  return true;
}

/** The player's car with the bought upgrades on it. */
export function upgradedSpec(base: CarSpec, u: Upgrades | undefined): CarSpec {
  const e = level(u, "engine");
  return {
    ...base,
    maxSpeed: base.maxSpeed * (1 + 0.07 * e),
    accel: base.accel * (1 + 0.1 * e),
    iceGrip: level(u, "tyres") ? 0.42 : ICE_GRIP,
  };
}

/** Share of crash damage the car still takes. */
export const armourFactor = (u: Upgrades | undefined) => Math.pow(0.75, level(u, "armour"));

/** How long the police must lose sight of you to drop a star, as a share of normal. */
export const scannerFactor = (u: Upgrades | undefined) => (level(u, "scanner") ? 0.7 : 1);

// ---- Bonus goals --------------------------------------------------------

export type BonusId = "clean" | "quick" | "ghost" | "loyal" | "shine";

export const BONUSES: Record<BonusId, string> = {
  clean: "No crashes",
  quick: "Safe within 45 seconds of the alarm",
  ghost: "Never above two stars",
  loyal: "Finish in the car you started in",
  shine: "Keep car damage under 20%",
};

/** Each job carries one bonus goal, the same for everyone on that night. */
export function bonusFor(job: JobSite): BonusId {
  let h = 0;
  for (const ch of job.id + job.name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const ids = Object.keys(BONUSES) as BonusId[];
  return ids[h % ids.length];
}

/** Extra cash for meeting the bonus: a quarter of the job's payout. */
export const bonusCash = (job: JobSite) => Math.round((job.payout * 0.25) / 50) * 50;

/** What a run did, for the bonus check and the grade. */
export interface RunStats {
  /** Seconds from the alarm to the safehouse. */
  escapeTime: number;
  maxHeat: number;
  crashes: number;
  /** Damage on the car you finished in, 0..100. */
  damage: number;
  /** True when you finished in the car you started in. */
  sameCar: boolean;
}

export function metBonus(id: BonusId, s: RunStats): boolean {
  switch (id) {
    case "clean":
      return s.crashes === 0;
    case "quick":
      return s.escapeTime <= 45;
    case "ghost":
      return s.maxHeat <= 2;
    case "loyal":
      return s.sameCar;
    case "shine":
      return s.damage < 20;
  }
}

// ---- Grades -------------------------------------------------------------

export type Grade = "S" | "A" | "B" | "C" | "D";

/** A grade for a clean getaway: fast, quiet and in one piece scores best. */
export function gradeRun(s: RunStats, bonus: boolean): Grade {
  let score = 100;
  score -= Math.min(40, Math.max(0, s.escapeTime - 30));
  score -= s.maxHeat * 6;
  score -= s.damage * 0.3;
  score -= s.crashes * 2;
  if (bonus) score += 10;
  if (score >= 85) return "S";
  if (score >= 70) return "A";
  if (score >= 55) return "B";
  if (score >= 40) return "C";
  return "D";
}

const RANK: Record<string, number> = { S: 5, A: 4, B: 3, C: 2, D: 1, "": 0 };
export const betterGrade = (a: string | undefined, b: string | undefined) => (RANK[a ?? ""] ?? 0) > (RANK[b ?? ""] ?? 0);

// ---- Best scores --------------------------------------------------------

export interface Best {
  /** The best bank at the end of a 10-night run. */
  run: number;
  /** Best grade and take on each night of the campaign. */
  nights: Record<string, { grade: string; take: number }>;
  /** Best result on each day's daily city, keyed by date. */
  daily: Record<string, { grade: string; take: number; time: number }>;
}

export const emptyBest = (): Best => ({ run: 0, nights: {}, daily: {} });

/** Record a night's result. Returns true when it beats the best for that slot. */
export function recordNight(best: Best, key: string, grade: string, take: number): boolean {
  const old = best.nights[key];
  if (old && !betterGrade(grade, old.grade) && !(grade === old.grade && take > old.take)) return false;
  best.nights[key] = { grade, take };
  return true;
}

export function recordDaily(best: Best, date: string, grade: string, take: number, time: number): boolean {
  const old = best.daily[date];
  const better = !old || take > old.take || (take === old.take && betterGrade(grade, old.grade));
  if (better) best.daily[date] = { grade, take, time };
  // Keep only the last two weeks.
  const keys = Object.keys(best.daily).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 14))) delete best.daily[k];
  return better;
}

// ---- Daily city ---------------------------------------------------------

/** Today's date in UTC, so everyone in the world gets the same city on the same day. */
export const dailyDate = (now = new Date()) => now.toISOString().slice(0, 10);

/** A seed and a night for a date: the same for every player. */
export function dailySetup(date: string): { seed: number; night: number } {
  let h = 2166136261;
  for (const ch of date) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const day = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86400000);
  return { seed: (h % 900000) + 1000, night: (((day % 10) + 10) % 10) + 1 };
}

/** The line a player shares after a daily run. */
export function shareLine(date: string, outcome: string, grade: string, take: number, time: number, url: string): string {
  const d = new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const how = outcome === "safe" ? `Clean getaway, grade ${grade}, $${take.toLocaleString("en-US")} kept in ${Math.round(time)} s.` : outcome === "busted" ? `Busted, kept $${take.toLocaleString("en-US")}.` : `Wrecked, kept $${take.toLocaleString("en-US")}.`;
  return `Night Shift daily city, ${d}: ${how} ${url}`;
}
