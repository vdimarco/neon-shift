import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { crossStreets, generateCity, nodePos, streetNameEW, streetNameNS } from "../src/city/city";
import { STAGES } from "../src/city/stages";
import { callSign, radioLine } from "../src/sim/dispatcher";
import { planLine, speakerOf } from "../src/radioClips";

const m = JSON.parse(readFileSync(new URL("../public/radio/manifest.json", import.meta.url), "utf8")) as { desk: string[]; field: string[] };
const have = { desk: new Set(m.desk), field: new Set(m.field) };
const covered = (line: string) => planLine(line, have[speakerOf(line)]);

describe("recorded radio", () => {
  it("covers every street name from Thirtieth north to Thirtieth south", () => {
    for (let i = -26; i <= 39; i++) for (const sp of ["desk", "field"] as const) expect(planLine(streetNameNS(i), have[sp]), streetNameNS(i)).not.toBeNull();
    for (let j = -30; j <= 30; j++) for (const sp of ["desk", "field"] as const) expect(planLine(streetNameEW(j), have[sp]), streetNameEW(j)).not.toBeNull();
  });

  it("covers the scripted dispatcher's lines in every part of town", () => {
    for (const st of STAGES) {
      const city = generateCity(2027 + st.seedOffset, st.city);
      const p = { x: city.spawn.x + 130, z: city.spawn.z + 70 };
      const base = { lastSeen: p, lastSeenVel: { x: 4, z: 0 }, spotted: true, secondsSinceSeen: 40, heat: 2 } as never;
      const lines = [
        radioLine({ kind: "send", unitId: 3, to: p } as never, base, city, callSign(23)),
        radioLine({ kind: "send", unitId: null, to: p } as never, { ...(base as object), spotted: false, lastSeenVel: { x: 0, z: 0 } } as never, city, callSign(7)),
        radioLine({ kind: "send", unitId: null, to: p } as never, { ...(base as object), spotted: false, lastSeen: null } as never, city, callSign(1)),
        radioLine({ kind: "roadblock", node: { i: 3, j: -2 } } as never, base, city, "x"),
        radioLine({ kind: "heli" } as never, base, city, "x"),
        radioLine({ kind: "search", center: p, radius: 60 } as never, base, city, "x"),
        radioLine({ kind: "hold" } as never, base, city, "x"),
        `Dispatch, a caller reports a pedestrian struck at ${crossStreets(city, p)}.`,
        `Dispatch, a driver reports a carjacking at ${crossStreets(city, p)}. Suspect took the car.`,
        `Dispatch, a caller reports a hit and run at ${crossStreets(city, nodePos(city, { i: -3, j: 9 }))}.`,
        ...city.jobs.map((j) => `All units, alarm at the ${j.name.toLowerCase()}. Suspect vehicle leaving now.`),
        "Dispatch, we lost the suspect. Units return to patrol.",
        "Suspect in custody. Good work, everyone.",
        "Air One, low on fuel. Returning to base.",
      ];
      for (const line of lines) expect(covered(line), line).not.toBeNull();
    }
  });
});
