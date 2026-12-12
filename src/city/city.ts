import { Rng } from "../core/rng";
import { Rect, Vec2, dist, inRect, segmentHitsRect } from "../core/math";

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
  /** Blocks along each side. */
  n: number;
  blockSize: number;
  roadWidth: number;
  size: number;
  blocks: Block[];
  buildings: Building[];
  safehouses: Vec2[];
  jobs: JobSite[];
  spawn: Vec2;
  /** Names of the north-south streets, by road index. */
  streetsNS: string[];
  /** Names of the east-west avenues, by road index. */
  streetsEW: string[];
}

const NS_NAMES = [
  "Larch", "Copper", "Fenwick", "Orchard", "Quarry", "Halyard",
  "Bellwood", "Tamarack", "Ashgrove", "Kestrel", "Millrace", "Juniper", "Corbel",
];
const EW_NAMES = [
  "Lakeshore", "First", "Second", "Third", "Fourth", "Fifth",
  "Sixth", "Seventh", "Eighth", "Ninth", "Tenth", "Eleventh", "Twelfth",
];
const JOB_NAMES = [
  "Pawn shop safe", "Jewellery counter", "Arcade cash box", "Pharmacy back room",
  "Record store till", "Gallery storeroom", "Courier depot", "Hotel lockbox",
  "Bike shop till", "Coin dealer",
];

export interface CityOptions {
  n?: number;
  blockSize?: number;
  roadWidth?: number;
}

/** Centre line of road number i (0..n), along either axis. */
export function roadCenter(city: Pick<City, "blockSize" | "roadWidth">, i: number): number {
  return i * (city.blockSize + city.roadWidth) + city.roadWidth / 2;
}

/**
 * Build a city from a seed. The same seed always gives the same city.
 * Layout: an n by n grid of blocks between roads. The lake is the south edge,
 * the port is the bottom row, downtown is the middle and a ravine park runs
 * north to south through one column.
 */
export function generateCity(seed: number, opts: CityOptions = {}): City {
  const n = opts.n ?? 9;
  const blockSize = opts.blockSize ?? 44;
  const roadWidth = opts.roadWidth ?? 14;
  const size = n * (blockSize + roadWidth) + roadWidth;
  const rng = new Rng(seed);
  const ravineCol = rng.int(1, n - 2);
  const mid = (n - 1) / 2;

  const blocks: Block[] = [];
  const buildings: Building[] = [];

  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const x0 = ix * (blockSize + roadWidth) + roadWidth;
      const z0 = iz * (blockSize + roadWidth) + roadWidth;
      const rect: Rect = { minX: x0, maxX: x0 + blockSize, minZ: z0, maxZ: z0 + blockSize };
      let district: District = "residential";
      if (ix === ravineCol) district = "ravine";
      else if (iz === n - 1) district = "port";
      else if (Math.abs(ix - mid) <= 1.5 && Math.abs(iz - mid) <= 1.5) district = "downtown";

      let alley: Rect | null = null;
      if (district !== "ravine" && rng.chance(0.3)) {
        const c = x0 + blockSize / 2;
        alley = { minX: c - 3.5, maxX: c + 3.5, minZ: z0, maxZ: z0 + blockSize };
      }
      blocks.push({ ix, iz, rect, district, alley });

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
        continue;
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
    }
  }

  const spawn: Vec2 = { x: roadCenter({ blockSize, roadWidth }, Math.floor(n / 2)), z: roadCenter({ blockSize, roadWidth }, 0) };

  // Safehouses: garage doors on roads near three corners, away from the spawn.
  const safehouses: Vec2[] = [
    { x: roadCenter({ blockSize, roadWidth }, 0), z: roadCenter({ blockSize, roadWidth }, n) - blockSize * 0.5 - roadWidth / 2 },
    { x: roadCenter({ blockSize, roadWidth }, n), z: roadCenter({ blockSize, roadWidth }, n) - blockSize * 0.5 - roadWidth / 2 },
    { x: roadCenter({ blockSize, roadWidth }, rng.pick([1, n - 1])), z: roadCenter({ blockSize, roadWidth }, Math.floor(n / 2)) + blockSize * 0.5 + roadWidth / 2 },
  ];

  const city: City = {
    seed,
    n,
    blockSize,
    roadWidth,
    size,
    blocks,
    buildings,
    safehouses,
    jobs: [],
    spawn,
    streetsNS: NS_NAMES.slice(0, n + 1),
    streetsEW: EW_NAMES.slice(0, n + 1),
  };
  city.jobs = jobsForNight(city, 1);
  return city;
}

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
    const ix = rng.int(1, n - 1);
    const iz = rng.int(1, n - 1);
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

export function inBounds(city: City, p: Vec2): boolean {
  return p.x >= 0 && p.x <= city.size && p.z >= 0 && p.z <= city.size;
}

// ---- Road graph -----------------------------------------------------------

export interface Node {
  i: number;
  j: number;
}

export const nodePos = (city: City, nd: Node): Vec2 => ({ x: roadCenter(city, nd.i), z: roadCenter(city, nd.j) });

export function nearestNode(city: City, p: Vec2): Node {
  const step = city.blockSize + city.roadWidth;
  const i = Math.max(0, Math.min(city.n, Math.round((p.x - city.roadWidth / 2) / step)));
  const j = Math.max(0, Math.min(city.n, Math.round((p.z - city.roadWidth / 2) / step)));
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
      if (nb.i < 0 || nb.j < 0 || nb.i > city.n || nb.j > city.n) continue;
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
  return `${city.streetsNS[nd.i]} and ${city.streetsEW[nd.j]}`;
}

export function compassHeading(dx: number, dz: number): string {
  if (Math.abs(dx) < 0.5 && Math.abs(dz) < 0.5) return "nowhere";
  if (Math.abs(dx) > Math.abs(dz)) return dx > 0 ? "east" : "west";
  return dz > 0 ? "south" : "north";
}
