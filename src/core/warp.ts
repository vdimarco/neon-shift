import type { Vec2 } from "./math";

/**
 * The city is laid out on a grid, but the world bends it. Every place in the
 * game has grid coordinates (what the city, the police and the rules use)
 * and a world position, where it is drawn and where a car really drives:
 *
 *   world.x = grid.x + A sin(grid.z * K1 + P1)
 *   world.z = grid.z + A sin(grid.x * K2 + P2)
 *
 * So a north-south street sways east and west as it runs, an avenue sways
 * north and south, and the blocks between them bend with them. Cars steer
 * in the world, so a driver has to follow each bend or hit the wall.
 * The slope stays under 0.3, so the bend never folds back on itself.
 */
export const WARP = { a: 0, k1: (2 * Math.PI) / 310, k2: (2 * Math.PI) / 270, p1: 0.7, p2: 2.1 };

/** Turn the bend off (tests) or back on. */
export function setWarp(a: number) {
  WARP.a = a;
}

export function toWorld(g: Vec2): Vec2 {
  return { x: g.x + WARP.a * Math.sin(g.z * WARP.k1 + WARP.p1), z: g.z + WARP.a * Math.sin(g.x * WARP.k2 + WARP.p2) };
}

/** The grid point drawn at this world position (a few fixed-point steps; the bend is gentle). */
export function toGrid(w: Vec2): Vec2 {
  let x = w.x;
  let z = w.z;
  for (let k = 0; k < 6; k++) {
    x = w.x - WARP.a * Math.sin(z * WARP.k1 + WARP.p1);
    z = w.z - WARP.a * Math.sin(x * WARP.k2 + WARP.p2);
  }
  return { x, z };
}

/** How the bend stretches a small step at grid point g: world step = J * grid step. */
function jac(g: Vec2) {
  return { b: WARP.a * WARP.k1 * Math.cos(g.z * WARP.k1 + WARP.p1), c: WARP.a * WARP.k2 * Math.cos(g.x * WARP.k2 + WARP.p2) };
}

/** A grid-space direction or step, turned into world space at grid point g. */
export function gridToWorldVec(g: Vec2, v: Vec2): Vec2 {
  const { b, c } = jac(g);
  return { x: v.x + b * v.z, z: c * v.x + v.z };
}

/** A world-space velocity or step, turned into grid space at grid point g. */
export function worldToGridVec(g: Vec2, v: Vec2): Vec2 {
  const { b, c } = jac(g);
  const det = 1 - b * c;
  return { x: (v.x - b * v.z) / det, z: (v.z - c * v.x) / det };
}

/** The world heading of a grid direction at g. */
export function worldHeading(g: Vec2, gridDir: Vec2): number {
  const w = gridToWorldVec(g, gridDir);
  return Math.atan2(w.z, w.x);
}

/** The grid heading of a world heading at g (for the map). */
export function gridHeading(g: Vec2, heading: number): number {
  const v = worldToGridVec(g, { x: Math.cos(heading), z: Math.sin(heading) });
  return Math.atan2(v.z, v.x);
}

/** GLSL for the same bend, for shaders. Values are baked in when a shader compiles. */
export function warpGLSL(): string {
  const f = (n: number) => n.toFixed(8);
  return `
vec2 cityWarp(vec2 g) {
  return vec2(${f(WARP.a)} * sin(g.y * ${f(WARP.k1)} + ${f(WARP.p1)}), ${f(WARP.a)} * sin(g.x * ${f(WARP.k2)} + ${f(WARP.p2)}));
}`;
}
