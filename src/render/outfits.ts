import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/**
 * Winter outfits for the people on the sidewalks. Each is a look a person
 * would put together, not random colours: a camel coat with a black scarf, a
 * navy puffer with a mustard toque, an olive parka with its hood up.
 */
export type Cut = "coat" | "puffer" | "jacket" | "parka";
export type Head = "toque" | "hair" | "cap" | "hood" | "bob";
export type Bag = "none" | "backpack" | "tote" | "messenger";

export interface Outfit {
  cut: Cut;
  coat: number;
  /** Scarf or collar colour; 0 for none. */
  scarf: number;
  trousers: number;
  head: Head;
  headColor: number;
  bag: Bag;
  bagColor: number;
  /** Canopy colour, or 0 for no umbrella. */
  umbrella: number;
}

const LOOKS: Array<Omit<Outfit, "bag" | "bagColor" | "umbrella" | "headColor"> & { headColor?: number }> = [
  { cut: "coat", coat: 0xa67c4e, scarf: 0x18181b, trousers: 0x1d1f25, head: "hair" },
  { cut: "coat", coat: 0x1c1d21, scarf: 0xa8222d, trousers: 0x1a1a1d, head: "hair" },
  { cut: "coat", coat: 0x5e1d29, scarf: 0x9a9a9e, trousers: 0x22252c, head: "toque", headColor: 0x2a2a2e },
  { cut: "coat", coat: 0x3d4a57, scarf: 0xc9a14a, trousers: 0x1f232a, head: "bob" },
  { cut: "coat", coat: 0x2d3b2f, scarf: 0x8d3b2a, trousers: 0x2a2621, head: "toque", headColor: 0x8d3b2a },
  { cut: "puffer", coat: 0x1f2d48, scarf: 0, trousers: 0x1b1d22, head: "toque", headColor: 0xc89428 },
  { cut: "puffer", coat: 0xd8d0bf, scarf: 0, trousers: 0x2b2f38, head: "toque", headColor: 0x6b4a32 },
  { cut: "puffer", coat: 0x1b5a61, scarf: 0, trousers: 0x1c1e23, head: "toque", headColor: 0xe6e1d6 },
  { cut: "puffer", coat: 0x111114, scarf: 0, trousers: 0x111114, head: "cap", headColor: 0x111114 },
  { cut: "puffer", coat: 0xb8452c, scarf: 0, trousers: 0x23262d, head: "hair" },
  { cut: "parka", coat: 0x4c5638, scarf: 0, trousers: 0x2a2a2c, head: "hood" },
  { cut: "parka", coat: 0x29333f, scarf: 0, trousers: 0x3b5577, head: "hood" },
  { cut: "parka", coat: 0x6a5a3e, scarf: 0xd2692a, trousers: 0x232428, head: "toque", headColor: 0xd2692a },
  { cut: "jacket", coat: 0x18181a, scarf: 0x6d6f74, trousers: 0x395574, head: "hair" },
  { cut: "jacket", coat: 0x5b3a26, scarf: 0xe0d6c2, trousers: 0x2b3f5c, head: "cap", headColor: 0x1b2433 },
  { cut: "jacket", coat: 0x3e4447, scarf: 0xb3262e, trousers: 0x1f1f22, head: "toque", headColor: 0xb3262e },
];
const HAIR = [0x1a1410, 0x2e2118, 0x4a3524, 0x6b5640, 0x8a8a8a, 0x101010, 0x8a5a2e];
const BAGS = [0x1b1b1e, 0x5a3a24, 0x2c3440, 0x7a6a52, 0x3a2a2a];
const UMBRELLAS = [0x141416, 0x141416, 0x8e1c24, 0x1d3150, 0xc99a24, 0x2f4a3a];

export function pickOutfit(r: () => number): Outfit {
  const look = LOOKS[Math.floor(r() * LOOKS.length)];
  const bagRoll = r();
  const bag: Bag = bagRoll < 0.22 ? "backpack" : bagRoll < 0.38 ? "tote" : bagRoll < 0.5 ? "messenger" : "none";
  return {
    ...look,
    headColor: look.head === "hair" || look.head === "bob" ? HAIR[Math.floor(r() * HAIR.length)] : look.head === "hood" ? look.coat : look.headColor!,
    bag,
    bagColor: BAGS[Math.floor(r() * BAGS.length)],
    umbrella: look.head !== "hood" && r() < 0.18 ? UMBRELLAS[Math.floor(r() * UMBRELLAS.length)] : 0,
  };
}

/** Darken or lighten a colour a little, for seams and trim. */
const shade = (k: number) => new THREE.Color(k, k, k);

/** Paint every vertex of a geometry one shade, so instance colour still tints it. */
function painted(g: THREE.BufferGeometry, k: number) {
  const n = g.getAttribute("position").count;
  const c = new Float32Array(n * 3);
  const col = shade(k);
  for (let i = 0; i < n; i++) col.toArray(c, i * 3);
  g.setAttribute("color", new THREE.BufferAttribute(c, 3));
  return g;
}

/** Shade by height: darker at the hem and in bands, so a coat reads as cloth. */
function bands(g: THREE.BufferGeometry, fn: (y: number, x: number, z: number) => number) {
  const p = g.getAttribute("position") as THREE.BufferAttribute;
  const c = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const k = fn(p.getY(i), p.getX(i), p.getZ(i));
    c[i * 3] = c[i * 3 + 1] = c[i * 3 + 2] = k;
  }
  g.setAttribute("color", new THREE.BufferAttribute(c, 3));
  return g;
}

const lathe = (pts: number[][], seg = 14) =>
  new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg).scale(1, 1, 0.74);

/** Body shapes for each cut, all with the collar at about 1.52 m. */
export function cutGeometry(cut: Cut): THREE.BufferGeometry {
  if (cut === "coat") {
    // A long wool coat to the knee, belted at the waist, a placket down the front.
    const g = lathe([[0, 0.62], [0.215, 0.64], [0.2, 0.9], [0.178, 1.08], [0.172, 1.12], [0.19, 1.27], [0.2, 1.36], [0.193, 1.42], [0.17, 1.465], [0.13, 1.495], [0.08, 1.52], [0, 1.54]]);
    return bands(g, (y, x, z) => (Math.abs(y - 1.1) < 0.025 ? 0.55 : z > 0.12 && Math.abs(x) < 0.015 ? 0.6 : y < 0.68 ? 0.78 : 1));
  }
  if (cut === "puffer") {
    // Quilted: the radius swells and pinches in bands, shaded dark at each seam.
    const pts: number[][] = [[0, 0.82]];
    for (let k = 0; k <= 10; k++) {
      const y = 0.84 + k * 0.064;
      const swell = k % 2 === 0 ? 0.0 : 0.022;
      const r = 0.205 + swell - Math.max(0, k - 7) * 0.012;
      pts.push([r, y]);
    }
    pts.push([0.17, 1.5], [0.11, 1.53], [0, 1.55]);
    const g = lathe(pts, 16);
    return bands(g, (y) => {
      const f = ((y - 0.84) / 0.128) % 1;
      return f < 0.12 || f > 0.88 ? 0.62 : 1;
    });
  }
  if (cut === "parka") {
    // A parka to mid thigh with a fur-trimmed hood resting on the shoulders.
    const g = lathe([[0, 0.74], [0.222, 0.76], [0.21, 0.98], [0.2, 1.14], [0.205, 1.3], [0.205, 1.4], [0.19, 1.45], [0.16, 1.49], [0.1, 1.52], [0, 1.54]]);
    return bands(g, (y, x, z) => (y < 0.8 ? 0.7 : z > 0.13 && Math.abs(x) < 0.012 ? 0.55 : Math.abs(y - 1.0) < 0.02 ? 0.7 : 1));
  }
  // A short jacket to the hip: jeans show below.
  const g = lathe([[0, 0.9], [0.19, 0.92], [0.175, 1.05], [0.185, 1.25], [0.198, 1.37], [0.19, 1.43], [0.165, 1.47], [0.12, 1.5], [0.07, 1.52], [0, 1.54]]);
  return bands(g, (y, x, z) => (y < 0.96 ? 0.6 : z > 0.12 && Math.abs(x) < 0.012 ? 0.5 : 1));
}

/** A scarf: a thick ring at the neck with one end hanging down the chest. */
export function scarfGeometry() {
  return painted(
    mergeGeometries([
      new THREE.TorusGeometry(0.085, 0.04, 6, 14).rotateX(Math.PI / 2).scale(1, 1, 0.85).translate(0, 1.53, 0.0),
      new THREE.BoxGeometry(0.09, 0.32, 0.03).translate(0.05, 1.36, 0.15).rotateX(-0.08),
    ])!,
    1,
  );
}

export function headGeometry(head: Head) {
  if (head === "toque") {
    return bands(
      mergeGeometries([
        new THREE.SphereGeometry(0.106, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 1.15, 1.04).translate(0, 1.69, 0),
        new THREE.CylinderGeometry(0.11, 0.11, 0.05, 12).translate(0, 1.695, 0),
        new THREE.SphereGeometry(0.035, 6, 5).translate(0, 1.82, 0),
      ])!,
      (y) => (y < 1.72 ? 0.75 : 1),
    );
  }
  if (head === "cap") {
    return painted(
      mergeGeometries([
        new THREE.SphereGeometry(0.104, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.9, 1.03).translate(0, 1.7, 0),
        new THREE.CylinderGeometry(0.08, 0.08, 0.012, 10, 1, false, -Math.PI / 2, Math.PI).scale(1, 1, 1.2).translate(0, 1.705, 0.1),
      ])!,
      1,
    );
  }
  if (head === "hood") {
    // The hood up, with a pale fur rim round the face.
    const hood = painted(new THREE.SphereGeometry(0.135, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.62).scale(1, 1.12, 1.08).translate(0, 1.66, -0.015), 1);
    const rim = painted(new THREE.TorusGeometry(0.095, 0.028, 5, 12).scale(1, 1.15, 1).translate(0, 1.66, 0.085), 2.6);
    return mergeGeometries([hood, rim])!;
  }
  if (head === "bob") {
    // Hair to the jaw.
    return painted(new THREE.SphereGeometry(0.112, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.62).scale(1, 1.2, 1.05).translate(0, 1.665, -0.01), 1);
  }
  // Short hair.
  return painted(new THREE.SphereGeometry(0.104, 12, 6, 0, Math.PI * 2, 0, Math.PI * 0.45).scale(1, 1.1, 1.05).translate(0, 1.68, -0.005), 1);
}

export function bagGeometry(bag: Bag) {
  if (bag === "backpack") {
    return bands(
      mergeGeometries([
        new THREE.BoxGeometry(0.3, 0.4, 0.15).translate(0, 1.18, -0.2),
        new THREE.BoxGeometry(0.24, 0.14, 0.05).translate(0, 1.07, -0.29),
      ])!,
      (y, _x, z) => (z < -0.27 ? 0.75 : y > 1.35 ? 0.85 : 1),
    );
  }
  if (bag === "tote") {
    // Hanging from the right shoulder, at the hip.
    return painted(
      mergeGeometries([
        new THREE.BoxGeometry(0.08, 0.3, 0.34).translate(0.26, 0.98, 0),
        new THREE.BoxGeometry(0.02, 0.42, 0.02).translate(0.24, 1.3, 0.08).rotateZ(0.12),
      ])!,
      1,
    );
  }
  // A messenger bag across the body, strap over the left shoulder.
  return painted(
    mergeGeometries([
      new THREE.BoxGeometry(0.32, 0.24, 0.09).translate(0.12, 0.93, -0.19),
      new THREE.BoxGeometry(0.04, 0.72, 0.02).rotateZ(-0.75).translate(0.0, 1.22, 0.165),
      new THREE.BoxGeometry(0.04, 0.72, 0.02).rotateZ(-0.75).translate(0.0, 1.22, -0.165),
    ])!,
    1,
  );
}

/** An open umbrella held up in the right hand, a little to the side of the head. */
export function umbrellaGeometry() {
  const canopy = new THREE.ConeGeometry(0.55, 0.26, 8, 1, true).translate(0.24, 2.13, 0.08);
  const ribs = new THREE.ConeGeometry(0.56, 0.27, 8, 1, true).translate(0.24, 2.125, 0.08);
  const shaft = new THREE.CylinderGeometry(0.008, 0.008, 1.1, 4).translate(0.24, 1.55, 0.08);
  const handle = new THREE.TorusGeometry(0.03, 0.008, 4, 8, Math.PI).rotateY(Math.PI / 2).translate(0.24, 1.0, 0.11);
  return mergeGeometries([painted(canopy, 1), painted(ribs.scale(1, 1, 1), 0.7), painted(shaft, 0.4), painted(handle, 0.35)])!;
}

/**
 * Cool rim light on cloth, the way a film lights people at night: the edges
 * catch the sky, so a dark coat still reads against a dark street.
 */
export function withRim<T extends THREE.MeshStandardMaterial>(mat: T, strength = 0.32, color = 0x7d93b5): T {
  const rim = new THREE.Color(color).multiplyScalar(strength);
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uRim = { value: rim };
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uRim;")
      .replace(
        "#include <normal_fragment_maps>",
        "#include <normal_fragment_maps>\n{ float f = 1.0 - saturate(dot(normal, normalize(vViewPosition))); totalEmissiveRadiance += uRim * f * f * f; }",
      );
  };
  mat.customProgramCacheKey = () => `rim${strength}${color}`;
  return mat;
}
