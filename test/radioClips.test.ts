import { describe, expect, it } from "vitest";
import { planLine, slug, speakerOf } from "../src/radioClips";

const have = new Set(["unit-4", "suspect-at", "copper", "and", "third", "heading-north", "pursue", "east", "larch", "twenty-first", "north"]);

describe("radio clips", () => {
  it("builds a dispatcher line from its phrases", () => {
    expect(planLine("Unit 4, suspect at Copper and Third, heading north. Pursue.", have)).toEqual([
      "unit-4", "suspect-at", "copper", "and", "third", "heading-north", "pursue",
    ]);
  });
  it("covers prefixed and hyphenated street names", () => {
    expect(planLine("East Larch and North Twenty-first", have)).toEqual(["east", "larch", "and", "north", "twenty-first"]);
  });
  it("gives up on a line with words it has no clip for", () => {
    expect(planLine("Unit 4, the suspect is a blue sedan.", have)).toBeNull();
  });
  it("tells officers from the dispatcher", () => {
    expect(speakerOf("Dispatch, a caller reports a hit and run at Larch and First.")).toBe("field");
    expect(speakerOf("Air One, low on fuel. Returning to base.")).toBe("field");
    expect(speakerOf("Air One, you're cleared. Light up Larch and First.")).toBe("desk");
    expect(slug("Air One, you're cleared. Light up")).toBe("air-one-youre-cleared-light-up");
  });
});
