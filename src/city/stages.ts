import { type CityOptions, DEFAULT_STYLE } from "./city";

/**
 * The campaign moves through four parts of the city. Each has its own street
 * grid, its own mix of hazards and its own seed, so a new stage is a new map.
 */
export interface Stage {
  id: string;
  name: string;
  /** One line for the briefing when the stage opens. */
  blurb: string;
  /** First night of the stage, 1-based. */
  from: number;
  seedOffset: number;
  city: CityOptions;
}

export const STAGES: Stage[] = [
  {
    id: "downtown",
    name: "Downtown",
    blurb: "Towers, tight corners and the first raised roads.",
    from: 1,
    seedOffset: 0,
    city: { blockSize: 44, roadWidth: 14, style: DEFAULT_STYLE },
  },
  {
    id: "portlands",
    name: "Portlands",
    blurb: "Wide dock roads, black ice and freight overpasses.",
    from: 4,
    seedOffset: 1013,
    city: { blockSize: 56, roadWidth: 18, style: { ...DEFAULT_STYLE, ice: 0.2, ramps: 0.06, works: 0.05, sky: 0.32, port: 0.22, towers: -0.1 } },
  },
  {
    id: "oldtown",
    name: "Old Town",
    blurb: "Narrow streets, roadworks everywhere and nowhere to hide a wide turn.",
    from: 7,
    seedOffset: 2027,
    city: { blockSize: 32, roadWidth: 11, style: { ...DEFAULT_STYLE, works: 0.13, ice: 0.08, ramps: 0.02, sky: 0.08, towers: -0.15, port: -0.2 } },
  },
  {
    id: "heights",
    name: "The Heights",
    blurb: "Park roads, jumps and raised roads stacked over the valley.",
    from: 9,
    seedOffset: 3041,
    city: { blockSize: 48, roadWidth: 14, style: { ...DEFAULT_STYLE, ramps: 0.07, sky: 0.45, parks: 0.16, towers: 0.05 } },
  },
];

export function stageForNight(night: number): Stage {
  let s = STAGES[0];
  for (const st of STAGES) if (night >= st.from) s = st;
  return s;
}
