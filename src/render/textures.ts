import * as THREE from "three";

/** Small seeded random source for texture painting. */
export function painter(seed: number) {
  let s = (seed % 2147483646) + 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return { c, g: c.getContext("2d")! };
}

function tex(c: HTMLCanvasElement, srgb = true, repeat = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

export interface Facade {
  map: THREE.CanvasTexture;
  glow: THREE.CanvasTexture;
  /** Metres of wall one texture repeat covers, across and up. */
  tile: [number, number];
}

type Style = "tower" | "brick" | "warehouse";

/**
 * A wall with windows. Each style has its own window rhythm. Lit windows go
 * in the glow map in warm, cool and the odd coloured string of holiday lights.
 */
export function facade(style: Style, seed: number): Facade {
  const rnd = painter(seed);
  const size = 512;
  const { c: wall, g: w } = canvas(size, size);
  const { c: glowC, g } = canvas(size, size);
  g.fillStyle = "#000";
  g.fillRect(0, 0, size, size);

  if (style === "tower") {
    // Glass curtain wall: dark blue glass, thin mullions, whole floors lit.
    w.fillStyle = "#1a2433";
    w.fillRect(0, 0, size, size);
    const cols = 8;
    const rows = 8;
    const cw = size / cols;
    const rh = size / rows;
    for (let r = 0; r < rows; r++) {
      const floorLit = rnd() < 0.35;
      const tone = rnd() < 0.6 ? [150, 185, 230] : [235, 200, 140];
      for (let c = 0; c < cols; c++) {
        const x = c * cw + 3;
        const y = r * rh + 4;
        const ww = cw - 6;
        const wh = rh - 10;
        const glass = w.createLinearGradient(x, y, x + ww, y + wh);
        glass.addColorStop(0, "#2d4058");
        glass.addColorStop(1, "#16202d");
        w.fillStyle = glass;
        w.fillRect(x, y, ww, wh);
        if (floorLit ? rnd() < 0.9 : rnd() < 0.18) {
          const k = 0.55 + rnd() * 0.45;
          g.fillStyle = `rgb(${tone[0] * k},${tone[1] * k},${tone[2] * k})`;
          g.fillRect(x, y, ww, wh);
          w.fillStyle = "#5c6f86";
          w.fillRect(x, y, ww, wh);
        }
      }
      w.fillStyle = "#0c1119";
      w.fillRect(0, r * rh + rh - 6, size, 6);
    }
  } else if (style === "brick") {
    // Brick walk-ups: warm windows with curtains, a few with holiday lights.
    const hue = ["#5e2f26", "#6b3a2a", "#4f3b33", "#6e5a4a", "#3e3f47"][Math.floor(rnd() * 5)];
    w.fillStyle = hue;
    w.fillRect(0, 0, size, size);
    for (let y = 0; y < size; y += 8) {
      for (let x = (y / 8) % 2 ? 0 : 12; x < size; x += 24) {
        w.fillStyle = `rgba(0,0,0,${0.08 + rnd() * 0.12})`;
        w.fillRect(x, y, 22, 6);
      }
    }
    const cols = 4;
    const rows = 4;
    const cw = size / cols;
    const rh = size / rows;
    const holiday = ["#ff3b3b", "#3bff6b", "#ffd23b", "#3bb3ff", "#ff6bd8"];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = c * cw + cw * 0.25;
        const y = r * rh + rh * 0.2;
        const ww = cw * 0.5;
        const wh = rh * 0.55;
        w.fillStyle = "#d8d2c4";
        w.fillRect(x - 4, y - 4, ww + 8, wh + 10);
        w.fillStyle = "#14161b";
        w.fillRect(x, y, ww, wh);
        const roll = rnd();
        if (roll < 0.55) {
          const k = 0.6 + rnd() * 0.4;
          g.fillStyle = `rgb(${255 * k},${(170 + rnd() * 50) * k},${90 * k})`;
          g.fillRect(x, y, ww, wh);
          // Curtains.
          g.fillStyle = "rgba(0,0,0,0.55)";
          g.fillRect(x, y, ww * 0.18, wh);
          g.fillRect(x + ww * 0.82, y, ww * 0.18, wh);
          w.fillStyle = "#7a6646";
          w.fillRect(x, y, ww, wh);
        } else if (roll < 0.62) {
          g.fillStyle = "rgb(120,170,255)";
          g.fillRect(x, y, ww, wh);
          w.fillStyle = "#3a4a66";
          w.fillRect(x, y, ww, wh);
        }
        if (rnd() < 0.18) {
          for (let k = 0; k < 10; k++) {
            g.fillStyle = holiday[k % holiday.length];
            g.beginPath();
            g.arc(x - 2 + (k * (ww + 4)) / 9, y - 6 + Math.sin(k) * 2, 3, 0, Math.PI * 2);
            g.fill();
          }
        }
      }
    }
  } else {
    // Warehouses: ribbed metal, a band of high windows, a few lit.
    w.fillStyle = "#4a4f57";
    w.fillRect(0, 0, size, size);
    for (let x = 0; x < size; x += 16) {
      w.fillStyle = "rgba(255,255,255,0.05)";
      w.fillRect(x, 0, 6, size);
      w.fillStyle = "rgba(0,0,0,0.18)";
      w.fillRect(x + 10, 0, 4, size);
    }
    for (let c = 0; c < 6; c++) {
      const x = c * (size / 6) + 10;
      const y = 60;
      w.fillStyle = "#1a1c20";
      w.fillRect(x, y, size / 6 - 20, 50);
      if (rnd() < 0.4) {
        g.fillStyle = "rgb(255,214,140)";
        g.fillRect(x, y, size / 6 - 20, 50);
      }
    }
    w.fillStyle = "rgba(200,140,40,0.5)";
    w.fillRect(0, size - 30, size, 10);
  }
  // Snow catches on every ledge.
  w.fillStyle = "rgba(235,240,250,0.35)";
  for (let y = 0; y < size; y += style === "tower" ? 64 : 128) w.fillRect(0, y, size, 2);

  const tile: [number, number] = style === "tower" ? [24, 28] : style === "brick" ? [14, 12] : [20, 14];
  return { map: tex(wall), glow: tex(glowC), tile };
}

export const SHOP_NAMES: Array<{ name: string; color: string }> = [
  { name: "NOODLES", color: "#ffb347" },
  { name: "PAWN", color: "#ffe2a8" },
  { name: "24 HR", color: "#ff7a4d" },
  { name: "DINER", color: "#ffb347" },
  { name: "PHARMACY", color: "#ffe2a8" },
  { name: "ARCADE", color: "#ff7a4d" },
  { name: "LAUNDRY", color: "#ffb347" },
  { name: "PIZZA", color: "#ffe2a8" },
  { name: "TATTOO", color: "#ff7a4d" },
  { name: "HOTEL", color: "#ffb347" },
  { name: "DELI", color: "#ffe2a8" },
  { name: "RECORDS", color: "#ff7a4d" },
  { name: "BOWLING", color: "#ffb347" },
  { name: "KARAOKE", color: "#ffe2a8" },
  { name: "BAKERY", color: "#ff7a4d" },
  { name: "BAR", color: "#ffb347" },
];

/** One row per shop: the sign text in neon tubes on a dark backing. Rows are 1/16 of the texture. */
export function signAtlas(): THREE.CanvasTexture {
  const W = 512;
  const H = 64;
  const { c, g } = canvas(W, H * SHOP_NAMES.length);
  SHOP_NAMES.forEach((s, i) => {
    const y = i * H;
    g.fillStyle = "#07080c";
    g.fillRect(0, y, W, H);
    g.font = "bold 44px 'Arial Black', Impact, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.shadowColor = s.color;
    g.shadowBlur = 18;
    g.fillStyle = s.color;
    g.fillText(s.name, W / 2, y + H / 2 + 2);
    g.shadowBlur = 4;
    g.fillStyle = "#ffffff";
    g.globalAlpha = 0.65;
    g.fillText(s.name, W / 2, y + H / 2 + 2);
    g.globalAlpha = 1;
    g.strokeStyle = s.color;
    g.lineWidth = 3;
    g.strokeRect(6, y + 6, W - 12, H - 12);
  });
  return tex(c, true, false);
}

/** Shop windows: a lit interior with shelves and people-shaped shadows. 4 variants side by side. */
export function storefronts(seed: number): { map: THREE.CanvasTexture; glow: THREE.CanvasTexture } {
  const rnd = painter(seed);
  const W = 1024;
  const H = 256;
  const { c: m, g: w } = canvas(W, H);
  const { c: gl, g } = canvas(W, H);
  const cw = W / 4;
  const warm = ["#ffd9a0", "#fff1d6", "#c8f0ff", "#ffc2e6"];
  for (let v = 0; v < 4; v++) {
    const x0 = v * cw;
    w.fillStyle = "#1b1d22";
    w.fillRect(x0, 0, cw, H);
    g.fillStyle = "#000";
    g.fillRect(x0, 0, cw, H);
    // Window glass with interior light.
    const gx = x0 + 14;
    const gy = 40;
    const gw = cw - 28 - 60;
    const gh = H - 70;
    const grad = g.createLinearGradient(0, gy, 0, gy + gh);
    grad.addColorStop(0, warm[v]);
    grad.addColorStop(1, "#6b5030");
    g.fillStyle = grad;
    g.fillRect(gx, gy, gw, gh);
    w.fillStyle = "#6e6150";
    w.fillRect(gx, gy, gw, gh);
    // Shelves and goods.
    for (let r = 0; r < 3; r++) {
      g.fillStyle = "rgba(0,0,0,0.45)";
      g.fillRect(gx, gy + 30 + r * 50, gw, 6);
      for (let k = 0; k < 9; k++) {
        g.fillStyle = `hsl(${Math.floor(rnd() * 360)},70%,55%)`;
        g.fillRect(gx + 6 + k * (gw / 9), gy + 12 + r * 50, gw / 12, 18);
      }
    }
    // Shoppers.
    for (let p = 0; p < 2; p++) {
      const px = gx + 20 + rnd() * (gw - 40);
      g.fillStyle = "rgba(10,10,15,0.85)";
      g.beginPath();
      g.arc(px, gy + gh - 70, 10, 0, Math.PI * 2);
      g.fill();
      g.fillRect(px - 12, gy + gh - 58, 24, 58);
    }
    // Door with a lit glass panel.
    w.fillStyle = "#2a2219";
    w.fillRect(x0 + cw - 66, 50, 50, H - 50);
    g.fillStyle = warm[v];
    g.fillRect(x0 + cw - 58, 62, 34, 90);
    // Frame.
    w.strokeStyle = "#0d0e11";
    w.lineWidth = 6;
    w.strokeRect(gx, gy, gw, gh);
  }
  const map = tex(m, true, false);
  const glow = tex(gl, true, false);
  return { map, glow };
}

/** Asphalt with grit, slush in the wheel ruts and a little shine. */
export function asphalt(seed: number): { map: THREE.CanvasTexture; rough: THREE.CanvasTexture } {
  const rnd = painter(seed);
  const S = 512;
  const { c, g } = canvas(S, S);
  const { c: rc, g: r } = canvas(S, S);
  g.fillStyle = "#1c1e23";
  g.fillRect(0, 0, S, S);
  r.fillStyle = "#8a8a8a";
  r.fillRect(0, 0, S, S);
  for (let i = 0; i < 9000; i++) {
    const v = Math.floor(20 + rnd() * 30);
    g.fillStyle = `rgb(${v},${v},${v + 4})`;
    g.fillRect(rnd() * S, rnd() * S, 2, 2);
  }
  // Wet patches: darker and shinier.
  for (let i = 0; i < 18; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const rad = 20 + rnd() * 60;
    const gg = g.createRadialGradient(x, y, 0, x, y, rad);
    gg.addColorStop(0, "rgba(5,6,10,0.55)");
    gg.addColorStop(1, "rgba(5,6,10,0)");
    g.fillStyle = gg;
    g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    const rg = r.createRadialGradient(x, y, 0, x, y, rad);
    rg.addColorStop(0, "rgba(20,20,20,0.9)");
    rg.addColorStop(1, "rgba(20,20,20,0)");
    r.fillStyle = rg;
    r.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  // Cracks.
  g.strokeStyle = "rgba(0,0,0,0.5)";
  g.lineWidth = 1.5;
  for (let i = 0; i < 14; i++) {
    let x = rnd() * S;
    let y = rnd() * S;
    g.beginPath();
    g.moveTo(x, y);
    for (let k = 0; k < 6; k++) {
      x += (rnd() - 0.5) * 40;
      y += (rnd() - 0.5) * 40;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  return { map: tex(c), rough: tex(rc, false) };
}

/** Packed snow on sidewalks: footprints and grit. */
export function snowGround(seed: number, S = 256): THREE.CanvasTexture {
  const rnd = painter(seed);
  const { c, g } = canvas(S, S);
  g.fillStyle = "#c9d2e0";
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 2500; i++) {
    const v = 175 + Math.floor(rnd() * 70);
    g.fillStyle = `rgba(${v - 10},${v - 4},${v + 10},0.7)`;
    g.fillRect(rnd() * S, rnd() * S, 2, 2);
  }
  for (let i = 0; i < 40; i++) {
    g.fillStyle = "rgba(90,100,120,0.25)";
    g.beginPath();
    g.ellipse(rnd() * S, rnd() * S, 3, 6, rnd() * Math.PI, 0, Math.PI * 2);
    g.fill();
  }
  return tex(c);
}

/** A soft round spot for light pools, beams and glows. */
export function radial(inner: string, outer: string, size = 128): THREE.CanvasTexture {
  const { c, g } = canvas(size, size);
  const h = size / 2;
  const grad = g.createRadialGradient(h, h, 0, h, h, h);
  grad.addColorStop(0, inner);
  grad.addColorStop(1, outer);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return tex(c, true, false);
}

/** A headlight cone seen from above: bright at the car, fading ahead. */
export function beamTexture(): THREE.CanvasTexture {
  const { c, g } = canvas(128, 256);
  const grad = g.createLinearGradient(0, 256, 0, 0);
  grad.addColorStop(0, "rgba(255,240,200,0.8)");
  grad.addColorStop(1, "rgba(255,240,200,0)");
  g.fillStyle = grad;
  g.beginPath();
  g.moveTo(54, 256);
  g.lineTo(74, 256);
  g.lineTo(128, 0);
  g.lineTo(0, 0);
  g.closePath();
  g.fill();
  return tex(c, true, false);
}

/** A blurred blob, used for steam, chimney smoke and snowflakes. */
export function puff(): THREE.CanvasTexture {
  return radial("rgba(255,255,255,1)", "rgba(255,255,255,0)", 64);
}

/** A reflection streak: brightest in a soft line down the middle, fading at the ends. */
export function streakTexture(): THREE.CanvasTexture {
  const { c, g } = canvas(64, 256);
  const img = g.createImageData(64, 256);
  for (let y = 0; y < 256; y++) {
    const v = y / 255;
    const along = Math.pow(Math.sin(Math.PI * v), 1.6) * (1 - v * 0.5);
    for (let x = 0; x < 64; x++) {
      const u = (x - 31.5) / 32;
      const across = Math.exp(-u * u * 5);
      const a = along * across;
      const i = (y * 64 + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
      img.data[i + 3] = Math.round(255 * a);
    }
  }
  g.putImageData(img, 0, 0);
  return tex(c, true, false);
}

/**
 * Swap a painted texture for a picture from public/art once it loads. The
 * painted one shows until then, and stays if the picture never comes. The
 * picture is drawn into the same canvas at the same size, so the GPU texture
 * keeps its shape. With a glow texture, the bright warm parts of the picture
 * (lit windows, lamps) become the glow map, so they light up at night.
 */
export function useArt(target: THREE.CanvasTexture, file: string, glow?: THREE.CanvasTexture, onLoad?: () => void): void {
  if (typeof Image === "undefined" || typeof document === "undefined") return;
  const img = new Image();
  img.decoding = "async";
  img.onload = () => {
    const c = target.image as HTMLCanvasElement;
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    target.needsUpdate = true;
    if (glow) {
      const gc = glow.image as HTMLCanvasElement;
      const g = gc.getContext("2d", { willReadFrequently: true })!;
      g.drawImage(img, 0, 0, gc.width, gc.height);
      const d = g.getImageData(0, 0, gc.width, gc.height);
      const px = d.data;
      for (let i = 0; i < px.length; i += 4) {
        const r = px[i] / 255;
        const gr = px[i + 1] / 255;
        const b = px[i + 2] / 255;
        const lum = 0.3 * r + 0.55 * gr + 0.15 * b;
        // Snow on ledges is bright but cold; lit rooms are bright and warm.
        const warm = Math.min(1, Math.max(0.25, (r - b) * 2.5 + 0.55));
        const t = Math.min(1, Math.max(0, (lum - 0.42) / 0.38));
        const k = t * t * (3 - 2 * t) * warm;
        px[i] *= k;
        px[i + 1] *= k;
        px[i + 2] *= k;
      }
      g.putImageData(d, 0, 0);
      glow.needsUpdate = true;
    }
    onLoad?.();
  };
  img.src = `${import.meta.env.BASE_URL}art/${file}`;
}

/** A dark flat roof: membrane sheets with seams, gravel and a little drifted snow. */
export function roofTexture(seed: number): THREE.CanvasTexture {
  const rnd = painter(seed);
  const S = 256;
  const { c, g } = canvas(S, S);
  g.fillStyle = "#3a3f49";
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 3000; i++) {
    const v = 50 + Math.floor(rnd() * 30);
    g.fillStyle = `rgba(${v},${v + 3},${v + 10},0.6)`;
    g.fillRect(rnd() * S, rnd() * S, 1.5, 1.5);
  }
  // Membrane seams.
  g.strokeStyle = "rgba(20,22,28,0.7)";
  g.lineWidth = 2;
  for (let x = 0; x <= S; x += 64) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, S);
    g.stroke();
  }
  // Snow drifts in soft patches.
  for (let i = 0; i < 7; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const r = 18 + rnd() * 40;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, "rgba(200,212,232,0.35)");
    grad.addColorStop(1, "rgba(200,212,232,0)");
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  return tex(c);
}
