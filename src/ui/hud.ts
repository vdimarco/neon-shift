import { City, crossStreets, windowOrigin } from "../city/city";
import { dist, len as len2 } from "../core/math";
import { EXIT_SPEED, Game, NIGHTS } from "../sim/game";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Heads-up display, overlays and the minimap. All plain DOM and 2D canvas. */
export class Hud {
  private mini: HTMLCanvasElement;
  private miniBase: HTMLCanvasElement;
  private toastTimer = 0;
  private city: City;

  constructor(city: City) {
    this.city = city;
    this.mini = $("minimap");
    this.miniBase = document.createElement("canvas");
    this.drawMiniBase();
  }

  private miniScale(): number {
    return this.mini.width / this.city.size;
  }

  /** The window the minimap base was drawn for; the city has no edge, so it moves. */
  private baseAt = "";

  private drawMiniBase() {
    const c = this.miniBase;
    c.width = c.height = this.mini.width;
    const ctx = c.getContext("2d")!;
    const s = this.miniScale();
    const o = windowOrigin(this.city);
    this.baseAt = `${this.city.i0},${this.city.j0}`;
    ctx.fillStyle = "#0e1320";
    ctx.fillRect(0, 0, c.width, c.height);
    for (const b of this.city.blocks) {
      ctx.fillStyle = b.district === "ravine" ? "#20372b" : b.district === "downtown" ? "#2c3446" : b.district === "port" ? "#2a2c2e" : "#262a33";
      ctx.fillRect((b.rect.minX - o.x) * s, (b.rect.minZ - o.z) * s, (b.rect.maxX - b.rect.minX) * s, (b.rect.maxZ - b.rect.minZ) * s);
      if (b.alley) {
        ctx.fillStyle = "#3d4250";
        ctx.fillRect((b.alley.minX - o.x) * s, (b.alley.minZ - o.z) * s, (b.alley.maxX - b.alley.minX) * s, (b.alley.maxZ - b.alley.minZ) * s);
      }
    }
  }

  toast(text: string) {
    const el = $("toast");
    el.textContent = text;
    el.classList.add("show");
    this.toastTimer = 4;
  }

  radio(text: string, source: string) {
    const log = $("radio-log");
    const line = document.createElement("div");
    line.className = "radio-line";
    const tag = document.createElement("span");
    tag.className = `radio-tag ${source === "scripted" ? "" : "ai"}`;
    tag.textContent = source === "scripted" || source === "dispatch" ? "DISPATCH" : "DISPATCH · AI";
    line.append(tag, document.createTextNode(" " + text));
    log.prepend(line);
    while (log.children.length > 4) log.lastChild?.remove();
  }

  clearRadio() {
    $("radio-log").innerHTML = "";
  }

  update(game: Game, dt: number) {
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) $("toast").classList.remove("show");
    }
    $("night").textContent = `Night ${game.night} of ${NIGHTS}`;
    $("bank").textContent = `$${game.campaign.bank.toLocaleString()}`;
    $("take").textContent = game.take ? `$${game.take.toLocaleString()}` : "–";
    $("speed").textContent = `${game.speedKmh()} km/h`;
    $("damage").style.width = `${Math.max(0, 100 - game.player.damage)}%`;
    $("damage-label").textContent = game.onFoot ? "Health" : "Car";

    const stars = $("heat");
    let html = "";
    for (let i = 1; i <= 5; i++) html += `<span class="${i <= game.heat ? "on" : ""}">★</span>`;
    stars.innerHTML = html;
    const status = $("status");
    if (game.phase === "escape" && game.heat > 0) {
      status.textContent = game.spotted ? "SPOTTED" : "SEARCHING";
      status.className = game.spotted ? "red" : "amber";
    } else if (game.phase === "escape") {
      status.textContent = "CLEAR · GO TO A SAFEHOUSE";
      status.className = "green";
    } else if (game.phase === "robbing") {
      status.textContent = `CREW INSIDE · ${Math.max(0, game.robTimer).toFixed(1)}s`;
      status.className = "amber";
    } else if (game.phase === "drive") {
      status.textContent = "DRIVE TO THE JOB";
      status.className = "";
    } else status.textContent = "";

    const canSwap = game.phase === "escape" && game.swapsLeft > 0;
    $("swap").style.display = canSwap ? "" : "none";
    $("swapbtn").classList.toggle("ready", canSwap && game.inAlleyNow());

    // Getting in and out.
    const near = game.nearestCar();
    const hint = game.onFoot
      ? near
        ? near.traffic
          ? "F: take this car"
          : "F: get in"
        : "On foot · find a car"
      : game.phase !== "robbing" && len2(game.player.vel) <= EXIT_SPEED
        ? "F: get out"
        : "";
    $("carhint").textContent = hint;
    const btn = $("carbtn");
    btn.textContent = game.onFoot ? (near?.traffic ? "TAKE" : "GET IN") : "EXIT";
    btn.classList.toggle("ready", game.onFoot && !!near);

    this.drawMini(game);
  }

  /** The minimap's turn, eased toward the car's heading so it does not jitter. */
  private miniHeading = 0;

  private drawMini(game: Game) {
    if (this.baseAt !== `${this.city.i0},${this.city.j0}`) this.drawMiniBase();
    const ctx = this.mini.getContext("2d")!;
    const s = this.miniScale();
    const o = windowOrigin(this.city);
    const W = this.mini.width;
    const H = this.mini.height;
    const p = game.player;
    // The map turns with the car: the way the car faces is always up, and the
    // car stays in the middle. Zoomed in, since it shows only the area round you.
    this.miniHeading += wrap(p.heading - this.miniHeading) * 0.25;
    const zoom = 2.2;
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, W / 2 - 1, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = "#0b0e14";
    ctx.fillRect(0, 0, W, H);
    ctx.translate(W / 2, H / 2);
    ctx.rotate(-Math.PI / 2 - this.miniHeading);
    ctx.scale(zoom, zoom);
    ctx.translate(-p.pos.x * s, -p.pos.z * s);
    ctx.save();
    ctx.translate(o.x * s, o.z * s);
    ctx.drawImage(this.miniBase, 0, 0);
    ctx.restore();
    const dot = (x: number, z: number, r: number, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x * s, z * s, r / zoom, 0, Math.PI * 2);
      ctx.fill();
    };
    for (const sh of this.city.safehouses) dot(sh.x, sh.z, 4, game.heat === 0 ? "#3ee07a" : "#2a5a3a");
    if (game.job && (game.phase === "drive" || game.phase === "robbing")) dot(game.job.pos.x, game.job.pos.z, 5, "#ffb020");
    if (game.phase === "briefing") for (const j of game.jobs) dot(j.pos.x, j.pos.z, 4, "#ffb020");
    for (const r of game.roadblocks) {
      ctx.fillStyle = "#ff6a00";
      ctx.fillRect(r.rect.minX * s, r.rect.minZ * s, (r.rect.maxX - r.rect.minX) * s, (r.rect.maxZ - r.rect.minZ) * s);
    }
    if (game.heli) {
      ctx.strokeStyle = "rgba(255,255,220,0.8)";
      ctx.lineWidth = 1 / zoom;
      ctx.beginPath();
      ctx.arc(game.heli.pos.x * s, game.heli.pos.z * s, 34 * s, 0, Math.PI * 2);
      ctx.stroke();
    }
    const blink = Math.floor(game.time * 6) % 2 === 0;
    for (const u of game.units) dot(u.car.pos.x, u.car.pos.z, 3, blink ? "#ff3040" : "#3070ff");
    ctx.restore();
    // The player: an arrow in the middle, always pointing up.
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(6, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-6, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    // A north mark on the rim, so you can still tell which way the city lies.
    const na = -Math.PI / 2 - this.miniHeading - Math.PI / 2;
    const nr = W / 2 - 10;
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.font = "600 10px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("N", W / 2 + Math.cos(na) * nr, H / 2 + Math.sin(na) * nr);
    ctx.strokeStyle = "rgba(255,255,255,0.18)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, W / 2 - 1, 0, Math.PI * 2);
    ctx.stroke();
  }

  showBriefing(game: Game, onPick: (id: string) => void) {
    const el = $("briefing");
    el.classList.add("show");
    $("brief-night").textContent = `Night ${game.night} of ${NIGHTS}`;
    $("brief-bank").textContent = `Bank: $${game.campaign.bank.toLocaleString()}`;
    const list = $("jobs");
    list.innerHTML = "";
    const keys = ["1", "2", "3"];
    game.jobs.forEach((j, i) => {
      const card = document.createElement("button");
      card.className = "job";
      const km = (dist(game.player.pos, j.pos) / 1000).toFixed(1);
      card.innerHTML = `<div class="job-key">${keys[i]}</div><div class="job-name">${j.name}</div>
        <div class="job-pay">$${j.payout.toLocaleString()}</div>
        <div class="job-risk">Risk ${"●".repeat(j.risk)}${"○".repeat(3 - j.risk)} · starts at ${j.risk} star${j.risk > 1 ? "s" : ""}</div>
        <div class="job-dist">${km} km away · near ${this.nearStreet(j.pos.x, j.pos.z)}</div>`;
      card.onclick = () => onPick(j.id);
      list.appendChild(card);
    });
  }

  private nearStreet(x: number, z: number): string {
    return crossStreets(this.city, { x, z });
  }

  hideBriefing() {
    $("briefing").classList.remove("show");
  }

  showEnd(game: Game, last: boolean) {
    const el = $("end");
    el.classList.add("show");
    const titles: Record<string, string> = { safe: "Clean getaway", busted: "Busted", wrecked: "Wrecked" };
    $("end-title").textContent = game.phase === "wrecked" && game.onFoot ? "Hit by a car" : titles[game.phase] ?? "";
    $("end-title").className = game.phase;
    const car = $("end-car") as HTMLImageElement;
    car.src = `./art/${game.phase === "busted" ? "car-police" : "car-player"}.webp`;
    car.className = `end-car ${game.phase}`;
    const entry = game.campaign.log[game.campaign.log.length - 1];
    $("end-body").textContent =
      `${game.job?.name ?? ""}: you kept $${(entry?.take ?? 0).toLocaleString()}. Bank: $${game.campaign.bank.toLocaleString()}.` +
      (last ? ` That was the last night. Final score: $${game.campaign.bank.toLocaleString()}.` : "");
    $("end-next").textContent = last ? "New campaign" : "Next night";
  }

  hideEnd() {
    $("end").classList.remove("show");
  }
}

/** An angle folded into -pi..pi. */
function wrap(a: number) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}
