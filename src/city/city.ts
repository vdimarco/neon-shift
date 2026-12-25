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

/** A curved road through a park: part of a circle, drivable like any road. */
export interface Arc {
  cx: number;
  cz: number;
  r: number;
  /** Start and end angle in radians (a0 < a1), measured from +x toward +z. */
  a0: number;
  a1: number;
  /** Width of the paved road. */
  w: number;
}

/** Roadworks: a barrier across a road segment, which closes it. */
export interface Works {
  rect: Rect;
  /** The closed road segment, as an edge key from edgeKey(). */
  edge: string;
  /** True when the barrier runs across a north-south street. */
  ns: boolean;
}

/** A jump ramp on a road, rising toward dir. */
export interface Ramp {
  rect: Rect;
  dir: Vec2;
}

/**
 * A raised road over one street: a ramp up past the first crossing, a deck
 * over the next three crossings, and a ramp down. The street under it is
 * closed to traffic (pillars run down its middle); cross streets pass under.
 * Along runs z for a north-south one (ns) and x for an east-west one.
 */
export interface Skyway {
  ns: boolean;
  /** The street's centre line: x for ns, z for east-west. */
  line: number;
  /** Where the ramps start and end, along the street. */
  t0: number;
  t1: number;
  /** Deck width, height and ramp length, in metres. */
  w: number;
  h: number;
  ramp: number;
}

export const SKY_H = 6.5;
export const SKY_W = 8;
/** Thickness of the deck slab; under it there is room to drive. */
export const SKY_SLAB = 0.9;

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
  /** Curved park roads. */
  arcs: Arc[];
  /** Roadworks barriers, and the road segments they close. */
  works: Works[];
  closedEdges: Set<string>;
  /** Black ice: patches of road with almost no grip. */
  ice: Rect[];
  ramps: Ramp[];
  style: CityStyle;
  /** Raised roads, and the pillars that hold up their decks. */
  skyways: Skyway[];
  pillars: Rect[];
}

/** Key of the road segment between two neighbouring intersections, the same either way round. */
export function edgeKey(a: { i: number; j: number }, b: { i: number; j: number }): string {
  return a.i < b.i || (a.i === b.i && a.j < b.j) ? `${a.i},${a.j}|${b.i},${b.j}` : `${b.i},${b.j}|${a.i},${a.j}`;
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

/**
 * How a part of town is laid out: how often each street hazard turns up, and
 * how far the district mix leans to towers, docks or parks. Each stage of the
 * campaign has its own.
 */
export interface CityStyle {
  works: number;
  ice: number;
  ramps: number;
  /** Chance that a six-block stretch of street gets a raised road. */
  sky: number;
  towers: number;
  port: number;
  parks: number;
}

export const DEFAULT_STYLE: CityStyle = { works: 0.07, ice: 0.1, ramps: 0.03, sky: 0.2, towers: 0, port: 0, parks: 0 };

export interface CityOptions {
  style?: CityStyle;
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
export function districtAt(seed: number, ix: number, iz: number, style: CityStyle = DEFAULT_STYLE): District {
  const d2 = (ix - 4) ** 2 + (iz - 4) ** 2;
  const core = 0.45 * Math.exp(-d2 / 6);
  const towers = gridNoise(seed + 11, ix / 5, iz / 5) * 0.8 + gridNoise(seed + 12, ix / 2.2, iz / 2.2) * 0.2 + core;
  if (towers > 0.74 - style.towers) return "downtown";
  if (gridNoise(seed + 21, ix / 6, iz / 6) > 0.74 - style.port) return "port";
  // Parks come in belts, so a curved park road often leads into the next one.
  if (gridNoise(seed + 31, ix / 3.5, iz / 3.5) > 0.72 - style.parks || unit(gridHash(seed, ix, iz, 7)) < 0.05) {
    if (Math.abs(ix - 4) + Math.abs(iz) > 1) return "ravine";
  }
  return "residential";
}

const ORDINALS = [
  "First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth", "Ninth", "Tenth",
  "Eleventh", "Twelfth", "Thirteenth", "Fourteenth", "Fifteenth", "Sixteenth", "Seventeenth", "Eighteenth", "Nineteenth", "Twentieth",
  "Twenty-first", "Twenty-second", "Twenty-third", "Twenty-fourth", "Twenty-fifth", "Twenty-sixth", "Twenty-seventh", "Twenty-eighth", "Twenty-ninth", "Thirtieth",
];
const ordinalSuffix = (k: number) => (k % 100 >= 11 && k % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][k % 10] ?? "th");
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
  const word = k <= ORDINALS.length ? ORDINALS[k - 1] : `${k}${ordinalSuffix(k)}`;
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
  const style = opts.style ?? DEFAULT_STYLE;
  const step = blockSize + roadWidth;
  const size = n * step + roadWidth;

  const blocks: Block[] = [];
  const buildings: Building[] = [];
  const safehouses: Vec2[] = [];
  const arcs: Arc[] = [];
  const ramps: Ramp[] = [];
  const works: Works[] = [];
  const ice: Rect[] = [];
  const closedEdges = new Set<string>();
  const skyways = skywaysFor(seed, i0, j0, n, step, roadWidth, style.sky);
  const pillars: Rect[] = [];
  // The street under a raised road is closed, and has no other hazards.
  const skyEdges = new Set<string>();
  for (const sw of skyways) {
    const line = Math.round((sw.line - roadWidth / 2) / step);
    const a = Math.round((sw.t0 - roadWidth / 2 - 1 - roadWidth / 2) / step);
    for (let k = a; k < a + 4; k++) skyEdges.add(sw.ns ? edgeKey({ i: line, j: k }, { i: line, j: k + 1 }) : edgeKey({ i: k, j: line }, { i: k + 1, j: line }));
    // Pillars under the deck, in the middle of each block-long stretch, clear of the crossings.
    for (let k = a + 1; k < a + 3 + 1; k++) {
      const mid = (k + 0.5) * step + roadWidth / 2;
      for (const off of [-12, 0, 12]) {
        const t = mid + off;
        if (t < sw.t0 + sw.ramp || t > sw.t1 - sw.ramp) continue;
        const c = 0.7;
        pillars.push(sw.ns ? { minX: sw.line - c, maxX: sw.line + c, minZ: t - c, maxZ: t + c } : { minX: t - c, maxX: t + c, minZ: sw.line - c, maxZ: sw.line + c });
      }
    }
  }
  for (const e of skyEdges) closedEdges.add(e);

  // Road segments: roadworks close some, black ice coats others, a few have ramps.
  // Each segment is decided from its own grid position, so windows agree.
  for (let j = j0; j <= j0 + n; j++) {
    for (let i = i0; i <= i0 + n; i++) {
      for (const ns of [false, true]) {
        // ns false: the segment from (i, j) east to (i + 1, j). ns true: from (i, j) south to (i, j + 1).
        if (!ns && i === i0 + n) continue;
        if (ns && j === j0 + n) continue;
        if (skyEdges.has(edgeKey({ i, j }, ns ? { i, j: j + 1 } : { i: i + 1, j }))) continue;
        const h = unit(gridHash(seed, i, j, ns ? 41 : 43));
        const cx = ns ? i * step + roadWidth / 2 : (i + 0.5) * step + roadWidth / 2;
        const cz = ns ? (j + 0.5) * step + roadWidth / 2 : j * step + roadWidth / 2;
        // Keep the start clear.
        const nearStart = Math.abs(i - 4) <= 1 && Math.abs(j) <= 1;
        if (h < style.works && !nearStart) {
          const half = roadWidth / 2;
          const rect: Rect = ns
            ? { minX: cx - half, maxX: cx + half, minZ: cz - 0.6, maxZ: cz + 0.6 }
            : { minX: cx - 0.6, maxX: cx + 0.6, minZ: cz - half, maxZ: cz + half };
          const edge = edgeKey({ i, j }, ns ? { i, j: j + 1 } : { i: i + 1, j });
          works.push({ rect, edge, ns });
          closedEdges.add(edge);
        } else if (h < style.works + style.ice) {
          // A sheet of black ice, most of the segment long.
          const len = rng01(seed, i, j, ns ? 45 : 47) * 18 + 12;
          const half = roadWidth / 2 - 0.5;
          ice.push(ns ? { minX: cx - half, maxX: cx + half, minZ: cz - len / 2, maxZ: cz + len / 2 } : { minX: cx - len / 2, maxX: cx + len / 2, minZ: cz - half, maxZ: cz + half });
        } else if (h < style.works + style.ice + style.ramps && !nearStart) {
          // A ramp in one lane, facing the way that lane drives.
          const fwd = unit(gridHash(seed, i, j, 49)) < 0.5 ? 1 : -1;
          const lane = fwd * (roadWidth / 4);
          const rx = ns ? cx - lane : cx;
          const rz = ns ? cz : cz + lane;
          ramps.push({ rect: { minX: rx - 2.2, maxX: rx + 2.2, minZ: rz - 2.2, maxZ: rz + 2.2 }, dir: ns ? { x: 0, z: fwd } : { x: fwd, z: 0 } });
        }
      }
    }
  }

  for (let iz = j0; iz < j0 + n; iz++) {
    for (let ix = i0; ix < i0 + n; ix++) {
      const rng = new Rng(gridHash(seed, ix, iz));
      const x0 = ix * step + roadWidth;
      const z0 = iz * step + roadWidth;
      const rect: Rect = { minX: x0, maxX: x0 + blockSize, minZ: z0, maxZ: z0 + blockSize };
      const district = districtAt(seed, ix, iz, style);

      let alley: Rect | null = null;
      if (district !== "ravine" && rng.chance(0.3)) {
        const c = x0 + blockSize / 2;
        alley = { minX: c - 3.5, maxX: c + 3.5, minZ: z0, maxZ: z0 + blockSize };
      }
      blocks.push({ ix, iz, rect, district, alley });

      // One safehouse in every 3 by 3 patch of blocks, on the road beside a picked block.
      const ci = Math.floor(ix / 3);
      const cj = Math.floor(iz / 3);
      const pick = gridHash(seed, ci, cj, 3) % 9;
      if (ix - ci * 3 === pick % 3 && iz - cj * 3 === Math.floor(pick / 3) && !(ix === 4 && iz === 0)) {
        safehouses.push({ x: ix * step + roadWidth / 2, z: z0 + blockSize / 2 });
      }

      if (district === "ravine") {
        // Two curved roads sweep through the park, each linking the middles of
        // two sides round a corner, so a car can cut across without the grid.
        const h = blockSize / 2;
        const flip = rng.chance(0.5);
        const corners = flip
          ? [
              { cx: x0, cz: z0, a0: 0 },
              { cx: x0 + blockSize, cz: z0 + blockSize, a0: Math.PI },
            ]
          : [
              { cx: x0 + blockSize, cz: z0, a0: Math.PI / 2 },
              { cx: x0, cz: z0 + blockSize, a0: -Math.PI / 2 },
            ];
        const mine: Arc[] = corners.map((c) => ({ cx: c.cx, cz: c.cz, r: h, a0: c.a0, a1: c.a0 + Math.PI / 2, w: 9 }));
        arcs.push(...mine);
        // A jump ramp at the start of some park roads.
        if (rng.chance(0.45)) {
          const a = mine[0];
          const t = a.a0 + 0.35;
          const px = a.cx + Math.cos(t) * a.r;
          const pz = a.cz + Math.sin(t) * a.r;
          ramps.push({ rect: { minX: px - 2.2, maxX: px + 2.2, minZ: pz - 2.2, maxZ: pz + 2.2 }, dir: { x: -Math.sin(t), z: Math.cos(t) } });
        }
        const onArc = (x: number, z: number, pad: number) =>
          mine.some((a) => Math.abs(Math.hypot(x - a.cx, z - a.cz) - a.r) < a.w / 2 + pad);
        // Low rock outcrops in the park, clear of the roads. Cars can weave between them.
        const rocks = rng.int(2, 5);
        for (let k = 0; k < rocks; k++) {
          const w = rng.range(4, 8);
          const d = rng.range(4, 8);
          const cx = rng.range(x0 + 6, x0 + blockSize - 6);
          const cz = rng.range(z0 + 6, z0 + blockSize - 6);
          if (onArc(cx, cz, Math.max(w, d) / 2 + 1)) continue;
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
    arcs,
    works,
    closedEdges,
    ice,
    ramps,
    style,
    skyways,
    pillars,
  };
  city.jobs = jobsForNight(city, 1);
  return city;
}

/**
 * Move a city window so its first block is (i0, j0), in place. Objects that
 * hold the city keep working; everything in the window is rebuilt from the seed.
 */
export function moveWindow(city: City, i0: number, j0: number): void {
  if (city.i0 === i0 && city.j0 === j0) return;
  const next = generateCity(city.seed, { n: city.n, i0, j0, blockSize: city.blockSize, roadWidth: city.roadWidth, style: city.style });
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

/** True when p is on black ice. */
export function onIce(city: Pick<City, "ice">, p: Vec2): boolean {
  for (const r of city.ice) if (p.x >= r.minX && p.x <= r.maxX && p.z >= r.minZ && p.z <= r.maxZ) return true;
  return false;
}

const rng01 = (seed: number, ...k: number[]) => unit(gridHash(seed, ...k));

/** Shortest node path on the road grid. Closed intersections and roadworks are avoided. */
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
      if (prev.has(k) || closed.has(k) || city.closedEdges?.has(edgeKey(cur, nb))) continue;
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

/**
 * The raised roads near a window. Each street line is cut into stretches of
 * six blocks, and a stretch gets a raised road from its hash, so every window
 * agrees. East-west ones that would cross a north-south one are left out.
 */
function skywaysFor(seed: number, i0: number, j0: number, n: number, step: number, rw: number, rate: number): Skyway[] {
  const make = (ns: boolean, line: number, a: number): Skyway => {
    const node = a * step + rw / 2;
    return { ns, line: line * step + rw / 2, t0: node + rw / 2 + 1, t1: node + 4 * step - rw / 2 - 1, w: SKY_W, h: SKY_H, ramp: step - rw - 2 };
  };
  const startArea = (ns: boolean, line: number, a: number) =>
    ns ? Math.abs(line - 4) <= 1 && a <= 1 && a + 4 >= -1 : Math.abs(line) <= 1 && a <= 5 && a + 4 >= 3;
  const nsList: Array<{ line: number; a: number }> = [];
  for (let i = i0 - 2; i <= i0 + n + 2; i++) {
    for (let k = Math.floor((j0 - 6) / 6); k <= Math.floor((j0 + n + 6) / 6); k++) {
      if (unit(gridHash(seed, i, k, 61)) >= rate) continue;
      const a = 6 * k + 1;
      if (startArea(true, i, a)) continue;
      nsList.push({ line: i, a });
    }
  }
  const out: Skyway[] = [];
  const inWin = (ns: boolean, line: number, a: number) =>
    ns ? line >= i0 - 1 && line <= i0 + n + 1 && a + 4 >= j0 - 1 && a <= j0 + n + 1 : line >= j0 - 1 && line <= j0 + n + 1 && a + 4 >= i0 - 1 && a <= i0 + n + 1;
  for (const s of nsList) if (inWin(true, s.line, s.a)) out.push(make(true, s.line, s.a));
  for (let j = j0 - 2; j <= j0 + n + 2; j++) {
    for (let k = Math.floor((i0 - 9) / 6); k <= Math.floor((i0 + n + 6) / 6); k++) {
      if (unit(gridHash(seed, j, k, 63)) >= rate) continue;
      const a = 6 * k + 4;
      if (startArea(false, j, a) || !inWin(false, j, a)) continue;
      // Skip one that would meet a north-south raised road.
      const hits = nsList.some((s) => s.line >= a && s.line <= a + 4 && j >= s.a && j <= s.a + 4);
      if (!hits) out.push(make(false, j, a));
    }
  }
  return out;
}

/** Where a point sits along a raised road: how far along, and how far off its centre line. */
export function skyCoords(s: Skyway, p: Vec2): { t: number; lat: number } {
  return s.ns ? { t: p.z, lat: p.x - s.line } : { t: p.x, lat: p.z - s.line };
}

/** Height of the road surface at a distance along a raised road. */
export function skySurface(s: Skyway, t: number): number {
  return s.h * Math.max(0, Math.min(1, (t - s.t0) / s.ramp, (s.t1 - t) / s.ramp));
}

/** Rise per metre along +t at t (for the car's nose pitch). */
export function skySlope(s: Skyway, t: number): number {
  if (t < s.t0 || t > s.t1) return 0;
  if (t < s.t0 + s.ramp) return s.h / s.ramp;
  if (t > s.t1 - s.ramp) return -s.h / s.ramp;
  return 0;
}

/** The raised road whose footprint (widened by pad) holds p, if any. */
export function skywayAt(city: Pick<City, "skyways">, p: Vec2, pad = 0): { s: Skyway; t: number; lat: number } | null {
  for (const s of city.skyways ?? []) {
    const c = skyCoords(s, p);
    if (c.t >= s.t0 && c.t <= s.t1 && Math.abs(c.lat) <= s.w / 2 + pad) return { s, ...c };
  }
  return null;
}
