import "./style.css";
import { generateCity } from "./city/city";
import { dist } from "./core/math";
import { Audio } from "./audio";
import { Input } from "./input";
import { Renderer } from "./render/scene";
import { Campaign, Game, NIGHTS, advanceNight, newCampaign } from "./sim/game";
import { RemoteDispatcher } from "./sim/remoteDispatcher";
import { Hud } from "./ui/hud";

const SAVE_KEY = "night-shift-campaign-v1";
const params = new URLSearchParams(location.search);
const seed = Number(params.get("seed") ?? 2027) || 2027;
const dispatchUrl = (import.meta.env.VITE_DISPATCH_URL as string | undefined) ?? "";

function loadCampaign(): Campaign {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (raw) return { ...newCampaign(), ...JSON.parse(raw) };
  } catch {
    /* a broken save starts a new campaign */
  }
  return newCampaign();
}
const saveCampaign = (c: Campaign) => {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(c));
  } catch {
    /* no storage (private mode or a sandboxed page): the campaign lasts this visit only */
  }
};

const city = generateCity(seed);
let campaign = loadCampaign();
const canvas = document.getElementById("view") as HTMLCanvasElement;
const renderer = new Renderer(canvas, city);
const hud = new Hud(city);
const input = new Input(window);
const audio = new Audio();
let game: Game;
let endShown = false;

function newNight() {
  game = new Game(city, campaign, dispatchUrl ? new RemoteDispatcher(dispatchUrl) : undefined);
  endShown = false;
  hud.hideEnd();
  hud.clearRadio();
  hud.showBriefing(game, pick);
  (window as unknown as { __nightShift: unknown }).__nightShift = { game, city, campaign };
}

function pick(id: string) {
  audio.start();
  game.selectJob(id);
  hud.hideBriefing();
  input.clearTaps();
}

function next() {
  if (campaign.night >= NIGHTS) {
    campaign = newCampaign();
  } else {
    advanceNight(campaign);
  }
  saveCampaign(campaign);
  newNight();
}

function resize() {
  renderer.resize(window.innerWidth, window.innerHeight);
}
window.addEventListener("resize", resize);
resize();
document.getElementById("end-next")!.addEventListener("click", next);

newNight();

const STEP = 1 / 60;
let acc = 0;
let last = performance.now();
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;

  if (game.phase === "briefing") {
    for (const [i, key] of ["1", "2", "3"].entries()) if (input.tapped(key) && game.jobs[i]) pick(game.jobs[i].id);
  }
  if (input.tapped("m")) {
    audio.muted = !audio.muted;
    hud.toast(audio.muted ? "Sound off" : "Sound on");
  }

  acc += dt;
  while (acc >= STEP) {
    game.step(STEP, input.read());
    acc -= STEP;
  }

  for (const ev of game.events.splice(0)) {
    if (ev.type === "message") hud.toast(ev.text);
    if (ev.type === "radio") {
      hud.radio(ev.text, ev.source);
      audio.say(ev.text);
    }
    if (ev.type === "crash") audio.crash(ev.speed);
  }

  if (game.over && !endShown) {
    endShown = true;
    saveCampaign(campaign);
    hud.showEnd(game, campaign.night >= NIGHTS);
  }
  if (endShown && input.tapped("enter")) next();

  const nearest = game.units.reduce((m, u) => Math.min(m, dist(u.car.pos, game.player.pos)), Infinity);
  audio.update(Math.hypot(game.player.vel.x, game.player.vel.z), nearest, game.time);
  hud.update(game, dt);
  renderer.render(game, dt);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
