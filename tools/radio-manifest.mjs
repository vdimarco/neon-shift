// List the recorded radio clips for the game: node tools/radio-manifest.mjs
import { readdirSync, writeFileSync, existsSync } from "node:fs";
const dir = new URL("../public/radio/", import.meta.url);
const list = (who) => (existsSync(new URL(who, dir)) ? readdirSync(new URL(who, dir)).filter((f) => f.endsWith(".mp3")).map((f) => f.slice(0, -4)).sort() : []);
const m = { desk: list("desk"), field: list("field") };
writeFileSync(new URL("manifest.json", dir), JSON.stringify(m) + "\n");
console.log("desk", m.desk.length, "field", m.field.length);
