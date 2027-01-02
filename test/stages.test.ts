import { describe, expect, it } from "vitest";
import { generateCity } from "../src/city/city";
import { STAGES, stageForNight } from "../src/city/stages";

describe("stages", () => {
  it("cover all ten nights in order", () => {
    expect(stageForNight(1).id).toBe("downtown");
    expect(stageForNight(4).id).toBe("portlands");
    expect(stageForNight(7).id).toBe("oldtown");
    expect(stageForNight(10).id).toBe("heights");
  });

  it("each make a playable part of town with its own street grid", () => {
    for (const st of STAGES) {
      const c = generateCity(2027 + st.seedOffset, st.city);
      expect(c.blocks.length).toBeGreaterThan(40);
      expect(c.safehouses.length).toBeGreaterThan(2);
      expect(c.blockSize).toBe(st.city.blockSize);
      for (const s of c.skyways) expect(s.ramp).toBeGreaterThan(20);
    }
  });

  it("make the Heights the stage with the most raised roads", () => {
    const count = (id: string) => {
      const st = STAGES.find((s) => s.id === id)!;
      let n = 0;
      for (let k = 0; k < 6; k++) n += generateCity(2027 + st.seedOffset, { ...st.city, n: 14, i0: k * 14, j0: -k * 7 }).skyways.length;
      return n;
    };
    expect(count("heights")).toBeGreaterThan(count("oldtown"));
  });
});
