/**
 * The police radio from recorded clips. Each radio line is cut into known
 * phrases (a callsign, a street name, "heading north" and so on), and the
 * clips for them play back to back. A line with any phrase that has no clip,
 * such as a line a language model wrote, is not covered and goes to the
 * other voices.
 */
export type Speaker = "desk" | "field";

export interface ClipManifest {
  desk: string[];
  field: string[];
}

export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9' -]+/g, " ")
    .replace(/'/g, "")
    .trim()
    .replace(/[\s-]+/g, "-");

const words = (s: string) => slug(s).split("-").filter(Boolean);

/** Who speaks a line: officers call dispatch, the dispatcher calls everyone else. */
export function speakerOf(text: string): Speaker {
  return /^\s*(dispatch\b|air one, low)/i.test(text) ? "field" : "desk";
}

/**
 * Split a line into clip names by longest match, or null when some part of
 * the line has no clip.
 */
export function planLine(text: string, have: ReadonlySet<string>): string[] | null {
  const w = words(text);
  if (!w.length) return null;
  const out: string[] = [];
  let i = 0;
  while (i < w.length) {
    let found = "";
    for (let n = Math.min(12, w.length - i); n >= 1; n--) {
      const key = w.slice(i, i + n).join("-");
      if (have.has(key)) {
        found = key;
        i += n;
        break;
      }
    }
    if (!found) return null;
    out.push(found);
  }
  return out;
}
