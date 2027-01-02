import { takes } from "./radio-atoms.mjs";
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9' -]+/g, " ").replace(/'/g, "").trim().replace(/[\s-]+/g, "-");
const t = takes().find((k) => k.name === process.argv[2]);
console.log(t.voice, t.atoms.map((a) => slug(a.key)).join(" "));
