import { stageForNight } from "../city/stages";
import { gridHeading, toWorld } from "../core/warp";
import { City, crossStreets, nodePos, roadPath, windowOrigin } from "../city/city";
import { BONUSES, type Best, UPGRADES, type UpgradeId, bonusCash, bonusFor, level, metBonus, nextPrice } from "../sim/progress";
import { dist, len as len2 } from "../core/math";
import { EXIT_SPEED, Game, NIGHTS } from "../sim/game";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Heads-up display, overlays and the minimap. All plain DOM and 2D canvas. */
export class Hud {
  private mini: HTMLCanvasElement;
  private miniBase: HTMLCanvasElement;
  private toastTimer = 0;
  private city: City;
  /** True on the daily city, which is not part of the campaign. */
  daily = false;

  /** A new stage: map the new part of town. */
  setCity(city: City) {
    this.city = city;
    this.baseAt = "";
  }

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
    // Everything is drawn where the bent streets really are, not on the straight grid.
    const P = (x: number, z: number) => {
      const w = toWorld({ x, z });
      return [(w.x - o.x) * s, (w.z - o.z) * s] as const;
    };
    const fillRect = (r: { minX: number; minZ: number; maxX: number; maxZ: number }) => {
      ctx.beginPath();
      bentRect(r, P, (x, y, k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fill();
    };
    for (const b of this.city.blocks) {
      ctx.fillStyle = b.district === "ravine" ? "#20372b" : b.district === "downtown" ? "#2c3446" : b.district === "port" ? "#2a2c2e" : "#262a33";
      fillRect(b.rect);
      if (b.alley) {
        ctx.fillStyle = "#3d4250";
        fillRect(b.alley);
      }
    }
    // Curved park roads.
    ctx.strokeStyle = "#0e1320";
    ctx.lineJoin = "round";
    for (const a of this.city.arcs) {
      ctx.lineWidth = a.w * s;
      ctx.beginPath();
      const n = Math.max(6, Math.ceil(((a.a1 - a.a0) * a.r) / 4));
      for (let k = 0; k <= n; k++) {
        const t = a.a0 + ((a.a1 - a.a0) * k) / n;
        const [x, y] = P(a.cx + Math.cos(t) * a.r, a.cz + Math.sin(t) * a.r);
        if (k) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
    // Raised roads: a pale band with dark edges over the street they cross.
    for (const sw of this.city.skyways ?? []) {
      const r = sw.ns
        ? { minX: sw.line - sw.w / 2, maxX: sw.line + sw.w / 2, minZ: sw.t0, maxZ: sw.t1 }
        : { minX: sw.t0, maxX: sw.t1, minZ: sw.line - sw.w / 2, maxZ: sw.line + sw.w / 2 };
      ctx.fillStyle = "#6a7488";
      fillRect(r);
      ctx.strokeStyle = "#0b0e14";
      ctx.lineWidth = Math.max(1, 0.8 * s);
      ctx.beginPath();
      bentRect(r, P, (x, y, k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
    }
    // Black ice, and roadworks that close a street.
    ctx.fillStyle = "rgba(150,200,240,0.45)";
    for (const r of this.city.ice) fillRect(r);
    ctx.fillStyle = "#ff5a1a";
    for (const w of this.city.works) {
      const pad = 1.2;
      fillRect({ minX: w.rect.minX - pad, minZ: w.rect.minZ - pad, maxX: w.rect.maxX + pad, maxZ: w.rect.maxZ + pad });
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
    $("night").textContent = this.daily ? "Daily city" : `Night ${game.night} of ${NIGHTS}`;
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

    const goal = game.bonusGoal();
    const goalEl = $("goal");
    if (goal && game.job && !game.over) {
      const s = game.runStats();
      // "Quick" can only be judged once the alarm has gone; before that it is still on.
      const lost = goal === "quick" ? game.alarmAt >= 0 && s.escapeTime > 45 : !metBonus(goal, s);
      goalEl.textContent = `Bonus: ${BONUSES[goal].toLowerCase()} · +$${bonusCash(game.job).toLocaleString()}`;
      goalEl.className = `small${lost ? " lost" : ""}`;
      goalEl.style.display = "";
    } else goalEl.style.display = "none";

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
    // Phones have no F key: say what the thumbs do instead.
    const touch = document.body.classList.contains("touch");
    $("carhint").textContent = touch ? (game.onFoot ? (near ? "Tap GET IN" : "Right side: walk · drag: look") : "") : hint;
    const btn = $("carbtn");
    btn.textContent = game.onFoot ? (near?.traffic ? "TAKE" : "GET IN") : "EXIT";
    btn.classList.toggle("ready", game.onFoot && !!near);

    this.drawMini(game);
  }

  /** Where the GPS leads: the job before the alarm, then the nearest safehouse. */
  private gpsTarget(game: Game): { pos: { x: number; z: number }; color: string } | null {
    if (game.job && (game.phase === "drive" || game.phase === "robbing")) return { pos: game.job.pos, color: "#ffb020" };
    if (game.phase !== "escape") return null;
    let best: { x: number; z: number } | null = null;
    let bd = Infinity;
    for (const sh of this.city.safehouses) {
      const d = Math.hypot(sh.x - game.player.pos.x, sh.z - game.player.pos.z);
      if (d < bd) {
        bd = d;
        best = sh;
      }
    }
    return best ? { pos: best, color: game.heat === 0 ? "#3ee07a" : "rgba(62,224,122,0.6)" } : null;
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
    // The map is drawn in the bent world, so it turns with the car's true heading.
    this.miniHeading += wrap(p.heading - this.miniHeading) * 0.25;
    const pw = toWorld(p.pos);
    const W2 = (q: { x: number; z: number }) => toWorld(q);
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
    ctx.translate(-pw.x * s, -pw.z * s);
    ctx.save();
    ctx.translate(o.x * s, o.z * s);
    ctx.drawImage(this.miniBase, 0, 0);
    ctx.restore();
    // World point to map pixel, for markers drawn upright on top of the turning map.
    const rot = -Math.PI / 2 - this.miniHeading;
    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    const toMap = (gx: number, gz: number) => {
      const w = W2({ x: gx, z: gz });
      const dx = (w.x - pw.x) * s * zoom;
      const dz = (w.z - pw.z) * s * zoom;
      return { x: W / 2 + dx * cr - dz * sr, y: H / 2 + dx * sr + dz * cr };
    };
    const dot = (gx: number, gz: number, r: number, color: string) => {
      const w = W2({ x: gx, z: gz });
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(w.x * s, w.z * s, r / zoom, 0, Math.PI * 2);
      ctx.fill();
    };
    // GPS: a route along the streets to where you need to go next.
    const target = this.gpsTarget(game);
    if (target) {
      const route = gpsRoute(this.city, p.pos, gridHeading(p.pos, p.heading), target.pos);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      for (const [w, c] of [[7, "rgba(0,0,0,0.6)"], [4, target.color]] as const) {
        ctx.strokeStyle = c;
        ctx.lineWidth = w / zoom;
        ctx.beginPath();
        bentLine(route, (x, z, k) => {
          const w = W2({ x, z });
          if (k) ctx.lineTo(w.x * s, w.z * s);
          else ctx.moveTo(w.x * s, w.z * s);
        });
        ctx.stroke();
      }
    }
    for (const r of game.roadblocks) {
      ctx.fillStyle = "#ff6a00";
      ctx.beginPath();
      bentRect(r.rect, (x, z) => { const w = W2({ x, z }); return [w.x * s, w.z * s] as const; }, (x, y, k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fill();
    }
    if (game.heli) {
      ctx.strokeStyle = "rgba(255,255,220,0.8)";
      ctx.lineWidth = 1 / zoom;
      ctx.beginPath();
      const hw = W2(game.heli.pos);
      ctx.arc(hw.x * s, hw.z * s, 34 * s, 0, Math.PI * 2);
      ctx.stroke();
    }
    const blink = Math.floor(game.time * 6) % 2 === 0;
    for (const u of game.units) dot(u.car.pos.x, u.car.pos.z, 3, blink ? "#ff3040" : "#3070ff");
    ctx.restore();
    // Places, drawn upright: safehouse garages and the job.
    const R = W / 2 - 4;
    const onMap = (q: { x: number; y: number }) => Math.hypot(q.x - W / 2, q.y - H / 2) < R - 6;
    const safeOn = game.heat === 0 && game.phase === "escape";
    for (const sh of this.city.safehouses) {
      const q = toMap(sh.x, sh.z);
      if (onMap(q)) garage(ctx, q.x, q.y, W < 120 ? 4 : 6, safeOn ? "#3ee07a" : "rgba(62,224,122,0.55)");
    }
    const jobs = game.phase === "briefing" ? game.jobs : game.job && (game.phase === "drive" || game.phase === "robbing") ? [game.job] : [];
    for (const j of jobs) {
      const q = toMap(j.pos.x, j.pos.z);
      if (onMap(q)) star(ctx, q.x, q.y, W < 120 ? 5 : 7, "#ffb020");
    }
    // Off the map: an arrow on the rim points to it, with how far it is.
    if (target) {
      const q = toMap(target.pos.x, target.pos.z);
      if (!onMap(q)) {
        const a = Math.atan2(q.y - H / 2, q.x - W / 2);
        const ex = W / 2 + Math.cos(a) * (R - 6);
        const ey = H / 2 + Math.sin(a) * (R - 6);
        ctx.save();
        ctx.translate(ex, ey);
        ctx.rotate(a);
        ctx.fillStyle = target.color;
        ctx.strokeStyle = "rgba(0,0,0,0.7)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(6, 0);
        ctx.lineTo(-5, 5);
        ctx.lineTo(-5, -5);
        ctx.closePath();
        ctx.stroke();
        ctx.fill();
        ctx.restore();
        const d = Math.hypot(target.pos.x - p.pos.x, target.pos.z - p.pos.z);
        ctx.font = `600 ${W < 120 ? 8 : 10}px system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const tx = W / 2 + Math.cos(a) * (R - (W < 120 ? 22 : 32));
        const ty = H / 2 + Math.sin(a) * (R - (W < 120 ? 22 : 32));
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(0,0,0,0.8)";
        const label = d >= 1000 ? `${(d / 1000).toFixed(1)} km` : `${Math.round(d / 10) * 10} m`;
        ctx.strokeText(label, tx, ty);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(d >= 1000 ? `${(d / 1000).toFixed(1)} km` : `${Math.round(d / 10) * 10} m`, tx, ty);
      }
    }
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

  showBriefing(game: Game, onPick: (id: string) => void, opts: { daily: string | null; onBuy: (id: UpgradeId) => void; best: Best }) {
    const el = $("briefing");
    el.classList.add("show");
    const stage = stageForNight(game.night);
    const { daily, best } = opts;
    el.classList.toggle("daily", !!daily);
    if (daily) {
      const d = new Date(`${daily}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
      $("brief-night").textContent = `Daily city · ${d} · ${stage.name}`;
      const b = best.daily[daily];
      $("brief-bank").textContent = b ? `Your best today: $${b.take.toLocaleString()}${b.grade ? `, grade ${b.grade}` : ""}` : "Same city for everyone today";
    } else {
      $("brief-night").textContent = `Night ${game.night} of ${NIGHTS} · ${stage.name}`;
      const b = best.nights[String(game.night)];
      $("brief-bank").textContent = `Bank: $${game.campaign.bank.toLocaleString()}${b ? ` · Best here: ${b.grade}` : ""}`;
    }
    // What the police remember about how you run.
    const routes = game.knownRoutes();
    $("brief-memory").textContent = routes.length
      ? `The police remember you got away at ${routes.join(" and at ")}. Expect a roadblock there.`
      : "The police learn your escape routes. Use the same one twice and they'll block it.";
    this.showGarage(game, opts.onBuy, !!daily);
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
        <div class="job-dist">${km} km away · near ${this.nearStreet(j.pos.x, j.pos.z)}</div>
        <div class="job-bonus">Bonus: ${BONUSES[bonusFor(j)].toLowerCase()} · +$${bonusCash(j).toLocaleString()}</div>`;
      card.onclick = () => onPick(j.id);
      list.appendChild(card);
    });
  }

  /** Upgrades for sale between nights, paid from the bank. */
  private showGarage(game: Game, onBuy: (id: UpgradeId) => void, daily: boolean) {
    const box = $("garage");
    box.style.display = daily ? "none" : "";
    if (daily) return;
    const list = $("garage-list");
    list.innerHTML = "";
    const ups = game.campaign.upgrades;
    for (const u of UPGRADES) {
      const lv = level(ups, u.id);
      const price = nextPrice(ups, u.id);
      const btn = document.createElement("button");
      btn.className = "upgrade";
      const max = u.prices.length;
      const dots = max > 1 ? ` ${"●".repeat(lv)}${"○".repeat(max - lv)}` : lv ? " ●" : "";
      btn.innerHTML = `<div class="up-name">${u.name}${dots}</div><div class="up-what">${u.what}</div>
        <div class="up-price">${price === null ? "Fitted" : `$${price.toLocaleString()}`}</div>`;
      btn.disabled = price === null || game.campaign.bank < price;
      if (price !== null && game.campaign.bank < price) btn.classList.add("short");
      btn.onclick = (e) => {
        e.stopPropagation();
        onBuy(u.id);
      };
      list.appendChild(btn);
    }
  }

  private nearStreet(x: number, z: number): string {
    return crossStreets(this.city, { x, z });
  }

  hideBriefing() {
    $("briefing").classList.remove("show");
  }

  showEnd(game: Game, info: { last: boolean; daily: string | null; newBest: boolean; best: Best; bail: number }) {
    const { last, daily } = info;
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
      `${game.job?.name ?? ""}: you kept $${(entry?.take ?? 0).toLocaleString()}.` +
      (daily ? "" : ` Bank: $${game.campaign.bank.toLocaleString()}.`) +
      (last ? ` That was the last night. Final score: $${game.campaign.bank.toLocaleString()}.` : "");
    $("end-next").textContent = daily ? "Back to the campaign" : last ? "New campaign" : "Next night";

    // Grade, bonus goal, and what the police learned.
    const r = game.result;
    const lines: string[] = [];
    if (r?.grade) lines.push(`<span class="grade g${r.grade}">${r.grade}</span> getaway in ${Math.round(r.time)} seconds.`);
    const goal = game.bonusGoal();
    if (goal && game.phase === "safe") lines.push(r?.bonus ? `Bonus met: ${BONUSES[goal].toLowerCase()}, +$${r.bonusCash.toLocaleString()}.` : `Bonus missed: ${BONUSES[goal].toLowerCase()}.`);
    if (game.habitBlocks.length) lines.push(`The police blocked ${game.habitBlocks.join(" and ")}, where you got away before.`);
    if (game.phase === "safe" && game.escapeNode) {
      const [i, j] = game.escapeNode.split(",").map(Number);
      lines.push(`They'll watch ${crossStreets(this.city, nodePos(this.city, { i, j }))} from now on.`);
    }
    if (info.newBest) lines.push(`<b class="best">New best${daily ? " today" : last ? " run" : " on this night"}!</b>`);
    else if (last && info.best.run) lines.push(`Best run so far: $${info.best.run.toLocaleString()}.`);
    $("end-more").innerHTML = lines.map((l) => `<div>${l}</div>`).join("");

    // A lost night can be played again; the daily city can always be played again.
    const retry = $("end-retry");
    const canRetry = daily || game.phase !== "safe";
    retry.style.display = canRetry ? "" : "none";
    retry.textContent = daily ? "Play again" : info.bail ? `Try again · $${info.bail.toLocaleString()} bail` : "Try again";
    $("end-share").style.display = daily ? "" : "none";
  }

  hideEnd() {
    $("end").classList.remove("show");
  }
}

/** An angle folded into -pi..pi. */
function wrap(a: number) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/**
 * A GPS route on the road grid: along the road you are on, one turn, then on
 * to the place. Of the two L-shaped routes it takes the one that starts the
 * way the car already faces, so the line does not tell you to turn round.
 */
function gpsRoute(city: City, from: { x: number; z: number }, heading: number, to: { x: number; z: number }) {
  // Follow the streets that are open: the route bends round roadworks.
  const path = roadPath(city, from, to);
  if (path.length > 1) return [{ x: from.x, z: from.z }, ...path];
  return lRoute(city, from, heading, to);
}

function lRoute(city: City, from: { x: number; z: number }, heading: number, to: { x: number; z: number }) {
  const step = city.blockSize + city.roadWidth;
  const road = (v: number) => Math.round((v - city.roadWidth / 2) / step) * step + city.roadWidth / 2;
  const ax = road(from.x);
  const az = road(from.z);
  const bx = road(to.x);
  const bz = road(to.z);
  // On a north-south road (x near a road line), drive along z first, and the other way round.
  const onNS = Math.abs(from.x - ax) < Math.abs(from.z - az);
  const alongX = Math.abs(Math.cos(heading)) > Math.abs(Math.sin(heading));
  const xFirst = alongX || !onNS;
  const pts = [{ x: from.x, z: from.z }];
  if (xFirst) {
    pts.push({ x: from.x, z: az }, { x: bx, z: az }, { x: bx, z: bz });
  } else {
    pts.push({ x: ax, z: from.z }, { x: ax, z: bz }, { x: bx, z: bz });
  }
  pts.push({ x: to.x, z: to.z });
  return pts;
}

/** A small garage: a box with a roof and a door, the safehouse mark. */
function garage(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  ctx.fillStyle = color;
  ctx.strokeStyle = "rgba(0,0,0,0.7)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x - r, y + r);
  ctx.lineTo(x - r, y - r * 0.2);
  ctx.lineTo(x, y - r);
  ctx.lineTo(x + r, y - r * 0.2);
  ctx.lineTo(x + r, y + r);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.fillRect(x - r * 0.5, y + r * 0.05, r, r * 0.95);
}

/** A star, the job mark. */
function star(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  ctx.fillStyle = color;
  ctx.strokeStyle = "rgba(0,0,0,0.75)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let k = 0; k < 10; k++) {
    const a = -Math.PI / 2 + (k * Math.PI) / 5;
    const rr = k % 2 === 0 ? r : r * 0.45;
    ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
}

/** Walk a grid rectangle's edge in small steps, so the bend curves it. */
function bentRect(r: { minX: number; minZ: number; maxX: number; maxZ: number }, P: (x: number, z: number) => readonly [number, number], to: (x: number, y: number, k: number) => void) {
  const pts = [
    { x: r.minX, z: r.minZ },
    { x: r.maxX, z: r.minZ },
    { x: r.maxX, z: r.maxZ },
    { x: r.minX, z: r.maxZ },
    { x: r.minX, z: r.minZ },
  ];
  bentLine(pts, (x, z, k) => {
    const [px, py] = P(x, z);
    to(px, py, k);
  });
}

/** Walk a grid polyline in steps of at most 6 m. */
function bentLine(pts: ReadonlyArray<{ x: number; z: number }>, to: (x: number, z: number, k: number) => void) {
  let k = 0;
  pts.forEach((q, i) => {
    if (i === 0) return void to(q.x, q.z, k++);
    const a = pts[i - 1];
    const n = Math.max(1, Math.ceil(Math.hypot(q.x - a.x, q.z - a.z) / 6));
    for (let j = 1; j <= n; j++) to(a.x + ((q.x - a.x) * j) / n, a.z + ((q.z - a.z) * j) / n, k++);
  });
}
