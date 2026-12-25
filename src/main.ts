import "./style.css";
import { type City, generateCity } from "./city/city";
import { type Stage, stageForNight } from "./city/stages";
import { dist } from "./core/math";
import { Audio } from "./audio";
import { Input } from "./input";
import { Renderer } from "./render/scene";
import { Campaign, Game, NIGHTS, advanceNight, newCampaign } from "./sim/game";
import { RemoteDispatcher } from "./sim/remoteDispatcher";
import { Hud } from "./ui/hud";
import { setWarp } from "./core/warp";

// Bend the city's streets into gentle curves (?bend=0 keeps the plain grid).
setWarp(new URLSearchParams(location.search).get("bend") === "0" ? 0 : 12);

const SAVE_KEY = "night-shift-campaign-v1";
const params = new URLSearchParams(location.search);
const seed = Number(params.get("seed") ?? 2027) || 2027;
const dispatchUrl = (import.meta.env.VITE_DISPATCH_URL as string | undefined) ?? "";
// The radio voice lives beside the dispatcher on the same server.
const voiceUrl = (import.meta.env.VITE_VOICE_URL as string | undefined) ?? (dispatchUrl ? dispatchUrl.replace(/dispatch\/?$/, "voice") : "");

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

let campaign = loadCampaign();
// ?night=N starts at that night of the campaign (to try a later stage).
{
  const n = Number(params.get("night"));
  if (Number.isInteger(n) && n >= 1 && n <= NIGHTS) campaign = { ...campaign, night: n };
}
// Each stage of the campaign is its own part of town, with its own map.
const cityFor = (st: Stage): City => generateCity(seed + st.seedOffset, st.city);
let stage = stageForNight(campaign.night);
let city = cityFor(stage);
const canvas = document.getElementById("view") as HTMLCanvasElement;
const mobile = matchMedia("(pointer: coarse)").matches || Math.min(window.innerWidth, window.innerHeight) < 600;
const renderer = new Renderer(canvas, city, mobile);
const hud = new Hud(city);
const input = new Input(window);
const audio = new Audio();
audio.voiceUrl = voiceUrl;
void audio.loadClips();
let game: Game;
let endShown = false;

function newNight() {
  const st = stageForNight(campaign.night);
  const fresh = st.id !== stage.id;
  if (fresh) {
    stage = st;
    city = cityFor(st);
    renderer.setCity(city);
    hud.setCity(city);
  }
  game = new Game(city, campaign, dispatchUrl ? new RemoteDispatcher(dispatchUrl) : undefined);
  endShown = false;
  hud.hideEnd();
  hud.clearRadio();
  hud.showBriefing(game, pick);
  if (fresh || campaign.night === st.from) hud.toast(`New area: ${st.name}. ${st.blurb}`);
  (window as unknown as { __nightShift: unknown }).__nightShift = { game, city, campaign, renderer };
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
window.visualViewport?.addEventListener("resize", resize);
resize();
// No pinch zoom, double-tap zoom or long-press menu while playing.
for (const ev of ["gesturestart", "dblclick", "contextmenu"]) document.addEventListener(ev, (e) => e.preventDefault());
document.getElementById("soundbtn")!.addEventListener("click", () => {
  audio.start();
  audio.muted = !audio.muted;
  hud.toast(audio.muted ? "Sound off" : "Sound on");
});
document.getElementById("end-next")!.addEventListener("click", next);

newNight();

// Step the picture quality down if frames run slow for a few seconds.
let slowFor = 0;
let fastFor = 0;
const lockQuality = params.get("q");
if (lockQuality !== null) renderer.setLevel(Number(lockQuality));
function watchFrameRate(dt: number) {
  if (document.hidden || lockQuality !== null) return;
  // Many phones hold 30 frames a second all the time; only step down below about 24.
  if (dt > (mobile ? 1 / 24 : 1 / 40)) slowFor += dt;
  else slowFor = Math.max(0, slowFor - dt * 0.5);
  if (dt < (mobile ? 1 / 50 : 1 / 58)) fastFor += dt;
  else fastFor = 0;
  if (slowFor > (mobile ? 5 : 3) && renderer.quality > 0) {
    renderer.setLevel(renderer.quality - 1);
    slowFor = 0;
  } else if (fastFor > (mobile ? 12 : 20) && renderer.quality < 2) {
    renderer.setLevel(renderer.quality + 1);
    fastFor = 0;
  }
}

const STEP = 1 / 60;
let acc = 0;
let last = performance.now();
let hitStop = 0;
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;

  if (game.phase === "briefing") {
    for (const [i, key] of ["1", "2", "3"].entries()) if (input.tapped(key) && game.jobs[i]) pick(game.jobs[i].id);
  }
  if (input.tapped("c")) hud.toast(renderer.toggleView() === "chase" ? "Chase camera" : "Top camera");
  if (input.tapped("m")) {
    audio.muted = !audio.muted;
    hud.toast(audio.muted ? "Sound off" : "Sound on");
  }

  // Hit-stop: the world nearly freezes for a moment so a crash lands.
  if (hitStop > 0) hitStop -= dt;
  acc += hitStop > 0 ? dt * 0.12 : dt;
  while (acc >= STEP) {
    input.onFoot = game.onFoot;
    game.step(STEP, input.read());
    acc -= STEP;
  }

  for (const hit of renderer.takePedHits()) if (hit.player) game.pedestrianHit(hit.speed);
  for (const ev of game.events.splice(0)) {
    if (ev.type === "message") hud.toast(ev.text);
    if (ev.type === "radio") {
      hud.radio(ev.text, ev.source);
      audio.say(ev.text);
    }
    if (ev.type === "street") {
      renderer.knock(ev.hit.id, ev.hit.vx, ev.hit.vz, ev.hit.how);
      if (ev.player) {
        const v = Math.hypot(ev.hit.vx, ev.hit.vz);
        audio.crash(Math.max(5, v * 0.6));
        if (v > 12) hitStop = Math.max(hitStop, renderer.crash(v * 0.7, game.player.pos, { x: Math.cos(game.player.heading), z: Math.sin(game.player.heading) }));
      }
    }
    if (ev.type === "crash") {
      audio.crash(ev.speed);
      hitStop = Math.max(hitStop, renderer.crash(ev.speed, game.player.pos, { x: Math.cos(game.player.heading), z: Math.sin(game.player.heading) }));
    }
  }

  if (game.over && !endShown) {
    endShown = true;
    saveCampaign(campaign);
    hud.showEnd(game, campaign.night >= NIGHTS);
  }
  if (endShown && input.tapped("enter")) next();

  const nearest = game.units.reduce((m, u) => Math.min(m, dist(u.car.pos, game.player.pos)), Infinity);
  audio.update(Math.hypot(game.player.vel.x, game.player.vel.z), nearest, game.time);
  audio.urgency = Math.min(1, game.heat / 3);
  document.body.classList.toggle("menu", game.phase === "briefing" || endShown);
  hud.update(game, dt);
  renderer.render(game, dt);
  watchFrameRate(dt);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
