import { Block, City, gridHash } from "./city";

/** Things that stand on the sidewalks: street lights and the props beside them. */
export type FurnitureKind =
  | "lamp"
  | "signal"
  | "stop"
  | "hydrant"
  | "news"
  | "shelter"
  | "bench"
  | "bin"
  | "mailbox"
  | "meter"
  | "booth"
  | "dumpster"
  | "pickup"
  | "wagon"
  | "van";

export interface Furniture {
  /** Stable name: the block and the piece's place in its list. */
  id: string;
  kind: FurnitureKind;
  x: number;
  z: number;
  yaw: number;
}

/** A small seeded random source; the same block always gets the same street. */
function rng(seed: number) {
  let s = (seed % 2147483646) + 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const yawTo = (dx: number, dz: number) => Math.atan2(dz, -dx);

/**
 * Everything on one block's sidewalks, in a fixed order. The renderer draws
 * these and the simulation crashes cars into them, so both must use this list.
 */
export function blockFurniture(city: Pick<City, "seed">, b: Block): Furniture[] {
  const out: Furniture[] = [];
  const r = b.rect;
  const put = (kind: FurnitureKind, x: number, z: number, yaw: number) =>
    out.push({ id: `${b.ix},${b.iz},${out.length}`, kind, x, z, yaw });

  // Street lights: one at two corners, one in the middle of the west and south sides.
  put("lamp", r.minX + 0.8, r.minZ + 0.8, yawTo(-1, -1));
  put("lamp", r.maxX - 0.8, r.maxZ - 0.8, yawTo(1, 1));
  put("lamp", r.minX + 0.8, (r.minZ + r.maxZ) / 2, yawTo(-1, 0));
  put("lamp", (r.minX + r.maxX) / 2, r.maxZ - 0.8, yawTo(0, 1));

  if (b.district === "ravine") return out;
  const rnd = rng(gridHash(city.seed, b.ix, b.iz, 31));
  const e = 0.8; // from the curb
  // Hydrants near two corners, newspaper boxes near another.
  put("hydrant", r.minX + 4, r.minZ + e, 0);
  put("hydrant", r.maxX - 4, r.maxZ - e, Math.PI);
  if (b.district !== "port") put("news", r.maxX - 5, r.minZ + e, 0);
  // A bus shelter on some blocks, along the south curb, facing the road.
  if (b.district !== "port" && rnd() < 0.4) put("shelter", (r.minX + r.maxX) / 2 + 6 + (rnd() - 0.5) * 8, r.maxZ - 1.2, Math.PI);
  // Corners: traffic lights where the city is busy, stop signs on the quiet streets.
  const busy = b.district === "downtown" || (b.district === "residential" && (b.ix + b.iz) % 3 === 0);
  if (busy) {
    // The models face +z; turn each one to face the crossing.
    put("signal", r.minX + 1.6, r.minZ + 0.7, (Math.PI * 5) / 4);
    put("signal", r.maxX - 1.6, r.maxZ - 0.7, Math.PI / 4);
  } else if (b.district !== "port") {
    put("stop", r.maxX - 0.7, r.minZ + 0.7, Math.PI);
    put("stop", r.minX + 0.7, r.maxZ - 0.7, 0);
  }
  if (b.district !== "port") {
    // A bench with a bin beside it on the north curb, facing the road.
    if (rnd() < 0.55) {
      const x = r.minX + 8 + rnd() * Math.max(1, r.maxX - r.minX - 16);
      put("bench", x, r.minZ + 1.0, Math.PI);
      put("bin", x + 2.2, r.minZ + 0.8, 0);
    } else if (rnd() < 0.5) put("bin", r.minX + 10, r.minZ + 0.8, 0);
    if (rnd() < 0.35) put("mailbox", r.minX + 0.9, r.minZ + 6 + rnd() * 4, -Math.PI / 2);
    // Parking meters every few metres along the east curb where there are shops.
    if (busy) for (let z = r.minZ + 6; z < r.maxZ - 6; z += 6.5) put("meter", r.maxX - 0.5, z, Math.PI / 2);
    if (b.district === "downtown" && rnd() < 0.3) put("booth", r.minX + 0.9, r.maxZ - 7, -Math.PI / 2);
  }
  // Dumpsters and parked vans along the alley walls, clear of the driving line.
  if (b.alley) {
    const a = b.alley;
    put("dumpster", a.minX + 1, a.minZ + 8 + rnd() * 6, Math.PI / 2);
    const roll = rnd();
    if (roll < 0.6) put(roll < 0.25 ? "pickup" : roll < 0.45 ? "wagon" : "van", a.maxX - 1.3, a.maxZ - 9 - rnd() * 8, Math.PI / 2);
  }
  return out;
}

/** How each kind behaves when a car hits it. */
export interface FurnitureBody {
  /** Radius of its footprint, in metres. */
  r: number;
  /** For long things (parked vans, benches), half the length of the core line. */
  half?: number;
  /** Mass in kg: how much a car slows when it plows through or shoves it. */
  mass: number;
  /** Closing speed (m/s) that snaps or knocks it over; a slower hit stops the car. Infinity: it never gives. */
  breakAt: number;
  /** "fall": snaps at the base and topples; "fly": thrown loose; "none": never moves. */
  how: "fall" | "fly" | "none";
}

export const FURNITURE: Record<FurnitureKind, FurnitureBody> = {
  lamp: { r: 0.2, mass: 300, breakAt: 12, how: "fall" },
  signal: { r: 0.22, mass: 350, breakAt: 13, how: "fall" },
  stop: { r: 0.07, mass: 25, breakAt: 3, how: "fall" },
  meter: { r: 0.1, mass: 30, breakAt: 3.5, how: "fall" },
  hydrant: { r: 0.22, mass: 250, breakAt: 15, how: "fly" },
  news: { r: 0.35, mass: 45, breakAt: 2.5, how: "fly" },
  bin: { r: 0.33, mass: 30, breakAt: 2, how: "fly" },
  mailbox: { r: 0.32, mass: 70, breakAt: 6, how: "fly" },
  bench: { r: 0.35, half: 0.75, mass: 60, breakAt: 4, how: "fly" },
  booth: { r: 0.55, mass: 250, breakAt: 11, how: "fall" },
  shelter: { r: 0.45, half: 1.4, mass: 900, breakAt: Infinity, how: "none" },
  dumpster: { r: 0.85, half: 0.4, mass: 1200, breakAt: Infinity, how: "none" },
  pickup: { r: 1.0, half: 1.6, mass: 2200, breakAt: Infinity, how: "none" },
  wagon: { r: 0.95, half: 1.4, mass: 1700, breakAt: Infinity, how: "none" },
  van: { r: 1.05, half: 1.6, mass: 2400, breakAt: Infinity, how: "none" },
};
