// The phrases the police radio is built from. Each atom has a key (the words
// as they appear in a radio line, lower case, no punctuation) and the words
// the voice says. The game splits a line into atoms by longest match.
const ORD = ["first","second","third","fourth","fifth","sixth","seventh","eighth","ninth","tenth","eleventh","twelfth","thirteenth","fourteenth","fifteenth","sixteenth","seventeenth","eighteenth","nineteenth","twentieth","twenty-first","twenty-second","twenty-third","twenty-fourth","twenty-fifth","twenty-sixth","twenty-seventh","twenty-eighth","twenty-ninth","thirtieth"];
const NUM = ["one","two","three","four","five","six","seven","eight","nine","ten","eleven","twelve","thirteen","fourteen","fifteen","sixteen","seventeen","eighteen","nineteen","twenty"];
const NS = ["Larch","Copper","Fenwick","Orchard","Quarry","Halyard","Bellwood","Tamarack","Ashgrove","Kestrel","Millrace","Juniper","Corbel"];
const JOBS = ["Pawn shop safe","Jewellery counter","Arcade cash box","Pharmacy back room","Record store till","Gallery storeroom","Courier depot","Hotel lockbox","Bike shop till","Coin dealer"];
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const ordKey = (i) => cap(ORD[i]); // as the game writes it

export const streets = [
  ...NS.map((n) => ({ key: n, say: `${n}.` })),
  { key: "East", say: "East." }, { key: "West", say: "West." }, { key: "North", say: "North." },
  { key: "Lakeshore", say: "Lakeshore." },
  ...ORD.map((o, i) => ({ key: ordKey(i), say: `${cap(o)}.` })),
  { key: "and", say: "and" },
];

export const desk = [
  ...NUM.map((w, i) => ({ key: `Unit ${i + 1}`, say: `Unit ${w},` })),
  { key: "suspect at", say: "suspect at" },
  ...["north","south","east","west"].map((d) => ({ key: `heading ${d}`, say: `heading ${d}.` })),
  { key: "stationary", say: "stationary." },
  { key: "Pursue", say: "Pursue!" },
  { key: "head to", say: "head to" },
  { key: "the job site", say: "the job site." },
  { key: "Suspect was stationary", say: "Suspect was stationary." },
  ...["north","south","east","west"].map((d) => ({ key: `Last seen going ${d}`, say: `Last seen going ${d}.` })),
  { key: "All units roadblock going up at", say: "All units, roadblock going up at" },
  { key: "Air One you're cleared Light up", say: "Air One, you're cleared. Light up" },
  { key: "Units sweep the blocks around", say: "Units, sweep the blocks around" },
  { key: "Suspect went quiet just now", say: "Suspect went quiet just now." },
  { key: "Suspect went quiet under a minute ago", say: "Suspect went quiet under a minute ago." },
  { key: "Suspect went quiet over a minute ago", say: "Suspect went quiet over a minute ago." },
  { key: "All units alarm at the", say: "All units, alarm at the" },
  ...JOBS.map((j) => ({ key: j.toLowerCase(), say: `${j.toLowerCase()}.` })),
  { key: "Suspect vehicle leaving now", say: "Suspect vehicle leaving now!" },
  { key: "Suspect in custody Good work everyone", say: "Suspect in custody. Good work, everyone." },
];

export const field = [
  { key: "Dispatch holding Keep your eyes open", say: "Dispatch, holding. Keep your eyes open." },
  { key: "Dispatch we lost the suspect Units return to patrol", say: "Dispatch, we lost the suspect. Units return to patrol." },
  { key: "Air One low on fuel Returning to base", say: "Air One, low on fuel. Returning to base." },
  { key: "Dispatch a caller reports a pedestrian struck at", say: "Dispatch, a caller reports a pedestrian struck at" },
  { key: "Dispatch a driver reports a carjacking at", say: "Dispatch, a driver reports a carjacking at" },
  { key: "Suspect took the car", say: "Suspect took the car." },
  { key: "Dispatch a caller reports a hit and run at", say: "Dispatch, a caller reports a hit and run at" },
];

// Takes: lists of atoms read in one go, with long pauses between, cut apart by silence.
export function takes() {
  const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
  const out = [];
  for (const [voice, list, tag] of [
    ["desk", desk, "[serious] [focused]"],
    ["desk", streets, "[serious]"],
    ["field", field, "[tense] [focused]"],
    ["field", streets, "[tense]"],
  ]) chunk(list, 18).forEach((atoms, i) => out.push({ voice, name: `${voice}-${list === streets ? "streets" : "lines"}-${i}`, atoms, text: `${tag} ` + atoms.map((a) => a.say).join(" [long pause] ") }));
  return out;
}

if (process.argv[2] === "list") {
  const t = takes();
  let chars = 0;
  for (const k of t) { chars += k.text.length; console.log(k.name, k.atoms.length, k.text.length); }
  console.log("takes", t.length, "chars", chars);
  console.log(JSON.stringify(t.map((k) => ({ name: k.name, voice: k.voice, text: k.text }))));
}
