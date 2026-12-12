import { describe, expect, it } from "vitest";
import { generateCity } from "../src/city/city";
import { parseDecision } from "../src/sim/remoteDispatcher";

const city = generateCity(4);

describe("AI dispatcher replies", () => {
  it("accepts a well-formed move", () => {
    const d = parseDecision({ move: { kind: "roadblock", node: { i: 2, j: 3 } }, line: "Block it." }, city);
    expect(d?.move).toEqual({ kind: "roadblock", node: { i: 2, j: 3 } });
  });

  it("rejects unknown moves and off-map roadblocks", () => {
    expect(parseDecision({ move: { kind: "airstrike" } }, city)).toBeNull();
    expect(parseDecision({ move: { kind: "roadblock", node: { i: 99, j: 0 } } }, city)).toBeNull();
    expect(parseDecision("nonsense", city)).toBeNull();
  });

  it("clamps a search radius and cuts long radio lines", () => {
    const d = parseDecision({ move: { kind: "search", center: { x: 10, z: 10 }, radius: 5000 }, line: "x".repeat(500) }, city);
    expect(d?.move.kind === "search" && d.move.radius).toBe(200);
    expect(d?.line.length).toBe(160);
  });
});
