import { describe, expect, it } from "vitest";
import { generateCity, roadCenter } from "../src/city/city";
import { DispatchView, ScriptedDispatcher, tacticsForNight } from "../src/sim/dispatcher";

const city = generateCity(11);
const base = (o: Partial<DispatchView>): DispatchView => ({
  time: 10,
  night: 1,
  heat: 1,
  spotted: true,
  lastSeen: { x: roadCenter(city, 3), z: roadCenter(city, 3) },
  lastSeenVel: { x: 20, z: 0 },
  secondsSinceSeen: 0,
  units: [],
  roadblocks: 0,
  heliActive: false,
  budget: 20,
  habits: [],
  ...o,
});

describe("scripted dispatcher", () => {
  it("holds when there is no heat", () => {
    const d = new ScriptedDispatcher(1).decide(base({ heat: 0 }), city);
    expect(d.move.kind).toBe("hold");
  });

  it("sends a car on night 1 and never uses tactics it has not unlocked", () => {
    const disp = new ScriptedDispatcher(1);
    for (let h = 1; h <= 5; h++) {
      const d = disp.decide(base({ heat: h }), city);
      expect(tacticsForNight(1).has(d.move.kind)).toBe(true);
    }
    expect(disp.decide(base({ heat: 1 }), city).move.kind).toBe("send");
  });

  it("calls the helicopter at high heat once it is unlocked", () => {
    const d = new ScriptedDispatcher(1).decide(base({ night: 5, heat: 4 }), city);
    expect(d.move.kind).toBe("heli");
  });

  it("puts a roadblock ahead of the suspect", () => {
    const d = new ScriptedDispatcher(1).decide(base({ night: 3, heat: 2 }), city);
    expect(d.move.kind).toBe("roadblock");
    if (d.move.kind === "roadblock") expect(roadCenter(city, d.move.node.i)).toBeGreaterThan(roadCenter(city, 3));
    expect(d.line).toMatch(/roadblock/i);
  });

  it("sweeps the area after losing contact", () => {
    const d = new ScriptedDispatcher(1).decide(base({ night: 2, heat: 2, spotted: false, secondsSinceSeen: 4, units: [{ id: 1, pos: { x: 0, z: 0 }, busy: false }] }), city);
    expect(d.move.kind).toBe("search");
  });

  it("says a stopped suspect is stationary", () => {
    const d = new ScriptedDispatcher(1).decide(base({ lastSeenVel: { x: 0, z: 0 } }), city);
    expect(d.line).toMatch(/stationary/);
    expect(d.line).not.toMatch(/heading nowhere/);
  });

  it("writes radio lines with real street names", () => {
    const d = new ScriptedDispatcher(1).decide(base({}), city);
    expect(d.line).toContain(city.streetsNS[3]);
    expect(d.line).toContain(city.streetsEW[3]);
  });
});
