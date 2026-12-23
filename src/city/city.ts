import { Rng } from "../core/rng.js";
import { type Rect, type Vec2, dist, inRect, segmentHitsRect } from "../core/math.js";

export type District = "downtown" | "port" | "ravine" | "residential";

export interface Building {
  rect: Rect;
  height: number;
  district: District;
}

export interface Block {
  ix: number;
  iz: number;
  rect: Rect;
  district: District;
  /** An alley cuts through the block. Changing cars works here. */
  alley: Rect | null;
}

export interface JobSite {
  id: string;
  name: string;
  pos: Vec2;
  payout: number;
  /** 1 (quiet) to 3 (loud). Sets the starting heat. */
  risk: number;
}

export interface City {
  seed: number;
  /**
   * The city has no edge: every block of an endless grid comes from the seed
   * and its own grid position. A City object holds the n by n window of it
   * whose first block is (i0, j0); the game moves the window with the player.
   */
  i0: number;
  j0: number;
  /** Blocks along each side of the window. */
  n: number;
  blockSize: number;
  roadWidth: number;
  size: number;
  blocks: Block[];
  buildings: Building[];
  safehouses: Vec2[];
  jobs: JobSite[];
  spawn: Vec2;
  /** Names of the window's north-south streets, from road i0 to i0 + n. */
  streetsNS: string[];
  /** Names of the window's east-west avenues, from road j0 to j0 + n. */
  streetsEW: string[];
}

const NS_NAMES = [
  "Larch", "Copper", "Fenwick", "Orchard", "Quarry", "Halyard",
  "Bellwood", "Tamarack", "Ashgrove", "Kestrel", "Millrace", "Juniper", "Corbel",
];
const JOB_NAMES = [
  "Pawn shop safe", "Jewellery counter", "Arcade cash box", "Pharmacy back room",
  "Record store till", "Gallery storeroom", "Courier depot", "Hotel lockbox",
  "Bike shop till", "Coin dealer",
];

export interface CityOptions {
  n?: number;
  /** First block of the window along x and z. */
  i0?: number;
  j0?: number;
  blockSize?: number;
  roadWidth?: number;
}

/** Centre line of road number i (0..n), along either axis. */
export function roadCenter(city: Pick<City, "blockSize" | "roadWidth">, i: number): number {
  return i * (city.blockSize + city.roadWidth) + city.roadWidth / 2;
}

/** A 32-bit hash of the seed and grid numbers: the same inputs, the same value. */
export function gridHash(seed: number, ...k: number[]): number {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  for (const v of k) {
    h = Math.imul(h ^ (v | 0), 0x85ebca6b) >>> 0;
    h = (h ^ (h >>> 13)) >>> 0;
    h = Math.imul(h, 0xc2b2ae35) >>> 0;
    h = (h ^ (h >>> 16)) >>> 0;
  }
  return h;
}
const unit = (h: number) => h / 4294967296;

/** Smooth value noise over the block grid, 0 to 1. */
function gridNoise(seed: number, x: number, z: number): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const fx = x - xi;
  const fz = z - zi;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const c = (a: number, b: number) => unit(gridHash(seed, a, b));
  const top = c(xi, zi) + (c(xi + 1, zi) - c(xi, zi)) * sx;
  const bot = c(xi, zi + 1) + (c(xi + 1, zi + 1) - c(xi, zi + 1)) * sx;
  return top + (bot - top) * sz;
}

/**
 * What a block is. Downtown towers rise in clusters (one always stands near the
 * start), the port's warehouses gather in their own patches, and a few blocks
 * are snowy parks.
 */
export function districtAt(seed: number, ix: number, iz: number): District {
  const d2 = (ix - 4) ** 2 + (iz - 4) ** 2;
  const core = 0.45 * Math.exp(-d2 / 6);
  const towers = gridNoise(seed + 11, ix / 5, iz / 5) * 0.8 + gridNoise(seed + 12, ix / 2.2, iz / 2.2) * 0.2 + core;
  if (towers > 0.74) return "downtown";
  if (gridNoise(seed + 21, ix / 6, iz / 6) > 0.74) return "port";
  if (unit(gridHash(seed, ix, iz, 7)) < 0.06) return "ravine";
  return "residential";
}

const ORDINALS = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth", "Ninth", "Tenth", "Eleventh", "Twelfth"];
const mod = (a: number, m: number) => ((a % m) + m) % m;

/** Name of north-south street number i, for any i. Names come round again with a part of town. */
export function streetNameNS(i: number): string {
  const base = NS_NAMES[mod(i, NS_NAMES.length)];
  const lap = Math.floor(i / NS_NAMES.length);
  return lap === 0 ? base : `${lap > 0 ? "East" : "West"} ${base}`;
}

/** Name of east-west avenue number j: Lakeshore, then First, Second... and on into numbers. */
export function streetNameEW(j: number): string {
  if (j === 0) return "Lakeshore";
  const k = Math.abs(j);
  const word = k <= ORDINALS.length ? ORDINALS[k - 1] : `${k}th`;
  return j > 0 ? word : `North ${word}`;
}

/**
 * Build the window of the endless city from a seed. The same seed and grid
 * position always give the same block, so two windows that overlap agree.
 */
export function generateCity(seed: number, opts: CityOptions = {}): City {
  const n = opts.n ?? 9;
  const i0 = opts.i0 ?? 0;
  const j0 = opts.j0 ?? 0;
  const blockSize = opts.blockSize ?? 44;
  const roadWidth = opts.roadWidth ?? 14;
  const step = blockSize + roadWidth;
  const size = n * step + roadWidth;

  const blocks: Block[] = [];
  const buildings: Building[] = [];
  const safehouses: Vec2[] = [];

  for (let iz = j0; iz < j0 + n; iz++) {
    for (let ix = i0; ix < i0 + n; ix++) {
      const z0 = iz * step + roadWidth;
      const { block, buildings: own } = generateBlock(seed, ix, iz, blockSize, roadWidth);
      blocks.push(block);
      buildings.push(...own);

      // One safehouse in every 3 by 3 patch of blocks, on the road beside a picked block.
      const ci = Math.floor(ix / 3);
      const cj = Math.floor(iz / 3);
      const pick = gridHash(seed, ci, cj, 3) % 9;
      if (ix - ci * 3 === pick % 3 && iz - cj * 3 === Math.floor(pick / 3) && !(ix === 4 && iz === 0)) {
        safehouses.push({ x: ix * step + roadWidth / 2, z: z0 + blockSize / 2 });
      }
    }
  }

  const spawn: Vec2 = { x: roadCenter({ blockSize, roadWidth }, 4), z: roadCenter({ blockSize, roadWidth }, 0) };

  const city: City = {
    seed,
    i0,
    j0,
    n,
    blockSize,
    roadWidth,
    size,
    blocks,
    buildings,
    safehouses,
    jobs: [],
    spawn,
    streetsNS: Array.from({ length: n + 1 }, (_, k) => streetNameNS(i0 + k)),
    streetsEW: Array.from({ length: n + 1 }, (_, k) => streetNameEW(j0 + k)),
  };
  city.jobs = jobsForNight(city, 1);
  return city;
}

/** One block of the endless grid and its buildings, from the seed and its grid position alone. */
function generateBlock(seed: number, ix: number, iz: number, blockSize: number, roadWidth: number): { block: Block; buildings: Building[] } {
  const step = blockSize + roadWidth;
  const buildings: Building[] = [];
  const rng = new Rng(gridHash(seed, ix, iz));
  const x0 = ix * step + roadWidth;
  const z0 = iz * step + roadWidth;
  const rect: Rect = { minX: x0, maxX: x0 + blockSize, minZ: z0, maxZ: z0 + blockSize };
  const district = districtAt(seed, ix, iz);

  let alley: Rect | null = null;
  if (district !== "ravine" && rng.chance(0.3)) {
    const c = x0 + blockSize / 2;
    alley = { minX: c - 3.5, maxX: c + 3.5, minZ: z0, maxZ: z0 + blockSize };
  }
  const block: Block = { ix, iz, rect, district, alley };

  if (district === "ravine") {
    // Low rock outcrops in the park. Cars can weave between them.
    const rocks = rng.int(2, 4);
    for (let k = 0; k < rocks; k++) {
      const w = rng.range(4, 8);
      const d = rng.range(4, 8);
      const cx = rng.range(x0 + 6, x0 + blockSize - 6);
      const cz = rng.range(z0 + 6, z0 + blockSize - 6);
      buildings.push({
        rect: { minX: cx - w / 2, maxX: cx + w / 2, minZ: cz - d / 2, maxZ: cz + d / 2 },
        height: rng.range(1.5, 3),
        district,
      });
    }
    return { block, buildings };
  }

  const margin = 3; // sidewalk
  const inner: Rect = {
    minX: x0 + margin,
    maxX: x0 + blockSize - margin,
    minZ: z0 + margin,
    maxZ: z0 + blockSize - margin,
  };
  const parts: Rect[] = alley
    ? [
        { ...inner, maxX: alley.minX - 1 },
        { ...inner, minX: alley.maxX + 1 },
      ]
    : [inner];
  for (const part of parts) {
    // Split each part into 1 or 2 lots along z.
    const lots = rng.chance(0.5) ? 2 : 1;
    const depth = (part.maxZ - part.minZ) / lots;
    for (let l = 0; l < lots; l++) {
      const lot: Rect = {
        minX: part.minX,
        maxX: part.maxX,
        minZ: part.minZ + l * depth + (l > 0 ? 1 : 0),
        maxZ: part.minZ + (l + 1) * depth,
      };
      const height =
        district === "downtown"
          ? rng.range(28, 70)
          : district === "port"
            ? rng.range(8, 14)
            : rng.range(7, 18);
      buildings.push({ rect: lot, height, district });
    }
  }
  return { block, buildings };
}

const outsideCache = new Map<string, Building[]>();

/**
 * Buildings of the blocks within `reach` of a point that lie outside the
 * city's window. The window holds only the blocks round the player, but the
 * city goes on past it: a car out there must still hit the buildings that
 * stand there, or it drives through them and is found inside one when the
 * window moves over it.
 */
export function buildingsOutsideWindow(city: City, p: Vec2, reach: number): Building[] {
  const step = city.blockSize + city.roadWidth;
  const out: Building[] = [];
  const iMin = Math.floor((p.x - reach - city.roadWidth) / step);
  const iMax = Math.floor((p.x + reach) / step);
  const jMin = Math.floor((p.z - reach - city.roadWidth) / step);
  const jMax = Math.floor((p.z + reach) / step);
  for (let iz = jMin; iz <= jMax; iz++) {
    for (let ix = iMin; ix <= iMax; ix++) {
      if (ix >= city.i0 && ix < city.i0 + city.n && iz >= city.j0 && iz < city.j0 + city.n) continue;
      const key = `${city.seed},${city.blockSize},${city.roadWidth},${ix},${iz}`;
      let list = outsideCache.get(key);
      if (!list) {
        if (outsideCache.size > 2048) outsideCache.clear();
        list = generateBlock(city.seed, ix, iz, city.blockSize, city.roadWidth).buildings;
        outsideCache.set(key, list);
      }
      out.push(...list);
    }
  }
  return out;
}

/**
 * Move a city window so its first block is (i0, j0), in place. Objects that
 * hold the city keep working; everything in the window is rebuilt from the seed.
 */
export function moveWindow(city: City, i0: number, j0: number): void {
  if (city.i0 === i0 && city.j0 === j0) return;
  const next = generateCity(city.seed, { n: city.n, i0, j0, blockSize: city.blockSize, roadWidth: city.roadWidth });
  const jobs = city.jobs;
  Object.assign(city, next);
  city.jobs = jobs;
}

/** Where the window's first road starts, along x and z. */
export const windowOrigin = (city: City): Vec2 => ({ x: city.i0 * (city.blockSize + city.roadWidth), z: city.j0 * (city.blockSize + city.roadWidth) });

/**
 * Three job offers for a night. The city stays the same all campaign, so the
 * dispatcher can learn the player's routes. Only the jobs change.
 */
export function jobsForNight(city: City, night: number): JobSite[] {
  const rng = new Rng((city.seed * 31 + night * 7919) >>> 0);
  const { blockSize, n } = city;
  const jobs: JobSite[] = [];
  const usedNames = new Set<string>();
  let guard = 0;
  while (jobs.length < 3 && guard++ < 400) {
    const ix = city.i0 + rng.int(1, n - 1);
    const iz = city.j0 + rng.int(1, n - 1);
    const pos: Vec2 = {
      x: roadCenter(city, ix),
      z: roadCenter(city, iz) + (rng.chance(0.5) ? 1 : -1) * blockSize * 0.3,
    };
    if (dist(pos, city.spawn) < 120) continue;
    if (city.safehouses.some((s) => dist(s, pos) < 90)) continue;
    if (jobs.some((j) => dist(j.pos, pos) < 120)) continue;
    let name = rng.pick(JOB_NAMES);
    while (usedNames.has(name)) name = rng.pick(JOB_NAMES);
    usedNames.add(name);
    const risk = Math.min(3, rng.int(1, 3) + (night >= 6 ? 1 : 0));
    jobs.push({
      id: `n${night}-job-${jobs.length}`,
      name,
      pos,
      risk,
      payout: Math.round((800 + risk * 900 + night * 150 + rng.range(0, 600)) / 50) * 50,
    });
  }
  return jobs;
}

/** The building a point is inside, if any. */
export function buildingAt(city: City, p: Vec2, pad = 0): Building | null {
  for (const b of city.buildings) if (inRect(p, b.rect, pad)) return b;
  return null;
}

/** True when nothing tall stands between a and b. Ravine rocks do not block sight. */
export function lineOfSight(city: City, a: Vec2, b: Vec2): boolean {
  for (const bd of city.buildings) {
    if (bd.height < 4) continue;
    if (segmentHitsRect(a, b, bd.rect)) return false;
  }
  return true;
}

export function blockAt(city: City, p: Vec2): Block | null {
  for (const bl of city.blocks) if (inRect(p, bl.rect)) return bl;
  return null;
}

/** True when the point is inside an alley, where a car swap works. */
export function inAlley(city: City, p: Vec2): boolean {
  const bl = blockAt(city, p);
  return !!bl?.alley && inRect(p, bl.alley);
}

/** True when the point is inside the current window of the city. */
export function inBounds(city: City, p: Vec2): boolean {
  const o = windowOrigin(city);
  return p.x >= o.x && p.x <= o.x + city.size && p.z >= o.z && p.z <= o.z + city.size;
}

// ---- Road graph -----------------------------------------------------------

export interface Node {
  i: number;
  j: number;
}

export const nodePos = (city: City, nd: Node): Vec2 => ({ x: roadCenter(city, nd.i), z: roadCenter(city, nd.j) });

export function nearestNode(city: City, p: Vec2): Node {
  const step = city.blockSize + city.roadWidth;
  const i = Math.max(city.i0, Math.min(city.i0 + city.n, Math.round((p.x - city.roadWidth / 2) / step)));
  const j = Math.max(city.j0, Math.min(city.j0 + city.n, Math.round((p.z - city.roadWidth / 2) / step)));
  return { i, j };
}

/** Shortest node path on the road grid (all roads are two-way and open). */
export function roadPath(city: City, from: Vec2, to: Vec2, closed: ReadonlySet<string> = new Set()): Vec2[] {
  const a = nearestNode(city, from);
  const b = nearestNode(city, to);
  const key = (nd: Node) => `${nd.i},${nd.j}`;
  const prev = new Map<string, Node | null>();
  const queue: Node[] = [a];
  prev.set(key(a), null);
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur.i === b.i && cur.j === b.j) break;
    const nbrs: Node[] = [
      { i: cur.i + 1, j: cur.j },
      { i: cur.i - 1, j: cur.j },
      { i: cur.i, j: cur.j + 1 },
      { i: cur.i, j: cur.j - 1 },
    ];
    for (const nb of nbrs) {
      if (nb.i < city.i0 || nb.j < city.j0 || nb.i > city.i0 + city.n || nb.j > city.j0 + city.n) continue;
      const k = key(nb);
      if (prev.has(k) || closed.has(k)) continue;
      prev.set(k, cur);
      queue.push(nb);
    }
  }
  if (!prev.has(key(b))) return [to];
  const path: Vec2[] = [];
  let cur: Node | null = b;
  while (cur) {
    path.unshift(nodePos(city, cur));
    cur = prev.get(key(cur)) ?? null;
  }
  path.push(to);
  return path;
}

/** Street names for the nearest intersection, for radio lines. */
export function crossStreets(city: City, p: Vec2): string {
  const nd = nearestNode(city, p);
  return `${streetNameNS(nd.i)} and ${streetNameEW(nd.j)}`;
}

export function compassHeading(dx: number, dz: number): string {
  if (Math.abs(dx) < 0.5 && Math.abs(dz) < 0.5) return "nowhere";
  if (Math.abs(dx) > Math.abs(dz)) return dx > 0 ? "east" : "west";
  return dz > 0 ? "south" : "north";
}
