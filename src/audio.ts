import { type ClipManifest, type Speaker, planLine, speakerOf } from "./radioClips";
/**
 * All sound is made in the browser: an engine tone, a two-tone siren and a
 * radio voice read by the browser's own speech engine with a static burst.
 */
export class Audio {
  private ctx: AudioContext | null = null;
  private engine?: OscillatorNode;
  private engineGain?: GainNode;
  private siren?: OscillatorNode;
  private sirenGain?: GainNode;
  muted = false;
  /** The dispatcher at the desk, and the officers and callers in the field. */
  private voices: { desk: SpeechSynthesisVoice | null; field: SpeechSynthesisVoice | null } = { desk: null, field: null };
  /** 0 calm to 1 full chase: radio voices speed up and rise with it. */
  urgency = 0;
  /** Where to ask for recorded radio lines (Gemini speech). Empty: browser speech only. */
  voiceUrl = "";
  private voiceFails = 0;
  private voiceCache = new Map<string, AudioBuffer>();
  private playing: AudioBufferSourceNode | null = null;
  private sayId = 0;

  start() {
    if (this.ctx) return;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    const master = ctx.createGain();
    master.gain.value = 0.5;
    master.connect(ctx.destination);

    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 600;
    this.engine = ctx.createOscillator();
    this.engine.type = "sawtooth";
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engine.connect(lp).connect(this.engineGain).connect(master);
    this.engine.start();

    this.siren = ctx.createOscillator();
    this.siren.type = "triangle";
    this.sirenGain = ctx.createGain();
    this.sirenGain.gain.value = 0;
    this.siren.connect(this.sirenGain).connect(master);
    this.siren.start();

    if ("speechSynthesis" in window) {
      const pick = () => {
        this.voices = pickVoices(speechSynthesis.getVoices());
      };
      pick();
      speechSynthesis.onvoiceschanged = pick;
    }
  }

  update(speed: number, nearestPolice: number, time: number) {
    if (!this.ctx || !this.engine || !this.engineGain || !this.siren || !this.sirenGain) return;
    const t = this.ctx.currentTime;
    const vol = this.muted ? 0 : 1;
    this.engine.frequency.setTargetAtTime(40 + speed * 4.2, t, 0.05);
    this.engineGain.gain.setTargetAtTime(vol * (0.05 + Math.min(speed / 34, 1) * 0.1), t, 0.1);
    const near = nearestPolice < 140 ? 1 - nearestPolice / 140 : 0;
    this.siren.frequency.setTargetAtTime(Math.sin(time * 3) > 0 ? 960 : 720, t, 0.02);
    this.sirenGain.gain.setTargetAtTime(vol * near * 0.08, t, 0.1);
  }

  /** A short burst of radio static. */
  static() {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * 0.18);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 1800;
    const g = ctx.createGain();
    g.gain.value = 0.12;
    src.connect(bp).connect(g).connect(ctx.destination);
    src.start();
  }

  /** A short two-tone chirp: the radio's key-up or key-down beep. */
  private chirp(up: boolean) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = "square";
    o.frequency.setValueAtTime(up ? 1250 : 1650, t);
    o.frequency.setValueAtTime(up ? 1650 : 1250, t + 0.05);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.05, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 1500;
    o.connect(bp).connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + 0.12);
  }

  /**
   * Read a radio line. Each sentence is said on its own, with its own pace
   * and pitch, so a call sounds like a person keying a radio and not a list:
   * the callsign comes quick, urgent words push the voice up, and the whole
   * call speeds up with the chase.
   */
  say(text: string) {
    if (this.muted || !text) return;
    const speaker = speakerOf(text);
    const field = speaker === "field";
    const id = ++this.sayId;
    // Recorded voices first, when every phrase of the line has a clip.
    const plan = this.ctx && this.clips ? planLine(text, this.clips[speaker]) : null;
    if (plan) {
      this.sayClips(plan, speaker, id).catch(() => {
        if (id === this.sayId) this.sayBrowser(text, field);
      });
      return;
    }
    if (this.voiceUrl && this.ctx && this.voiceFails < 2) {
      this.sayRecorded(text, field ? "field" : "desk", id).catch(() => {
        this.voiceFails++;
        if (id === this.sayId) this.sayBrowser(text, field);
      });
      return;
    }
    this.sayBrowser(text, field);
  }

  /** The recorded radio phrases, by speaker, once the list has loaded. */
  private clips: Record<Speaker, Set<string>> | null = null;
  private clipBufs = new Map<string, Promise<AudioBuffer>>();
  private clipBase = "radio/";

  /** Load the list of recorded radio phrases. */
  async loadClips(base = "radio/") {
    try {
      const res = await fetch(`${base}manifest.json`);
      if (!res.ok) return;
      const m = (await res.json()) as ClipManifest;
      this.clipBase = base;
      this.clips = { desk: new Set(m.desk), field: new Set(m.field) };
    } catch {
      /* no recordings: the other voices read the radio */
    }
  }

  private clipBuffer(speaker: Speaker, name: string): Promise<AudioBuffer> {
    const key = `${speaker}/${name}`;
    let p = this.clipBufs.get(key);
    if (!p) {
      p = fetch(`${this.clipBase}${key}.mp3`)
        .then((r) => {
          if (!r.ok) throw new Error(`clip ${r.status}`);
          return r.arrayBuffer();
        })
        .then((b) => this.ctx!.decodeAudioData(b));
      p.catch(() => this.clipBufs.delete(key));
      this.clipBufs.set(key, p);
    }
    return p;
  }

  /** Play a line built from recorded phrases, back to back, through the radio. */
  private async sayClips(plan: string[], speaker: Speaker, id: number) {
    const ctx = this.ctx!;
    const bufs = await Promise.all(plan.map((n) => this.clipBuffer(speaker, n)));
    if (id !== this.sayId || this.muted) return;
    // Join the phrases into one buffer with short breaths between them.
    const gap = Math.round(ctx.sampleRate * 0.045);
    const total = bufs.reduce((n, b) => n + b.length + gap, 0);
    const out = ctx.createBuffer(1, total, ctx.sampleRate);
    const data = out.getChannelData(0);
    let at = 0;
    for (const b of bufs) {
      data.set(b.getChannelData(0), at);
      at += b.length + gap;
    }
    this.playRadio(out, 1 + this.urgency * 0.1);
  }

  /** Ask the server for the line in a real voice and play it through a radio. */
  private async sayRecorded(text: string, speaker: "desk" | "field", id: number) {
    const ctx = this.ctx!;
    const key = `${speaker}|${Math.round(this.urgency * 2)}|${text}`;
    let buf = this.voiceCache.get(key);
    if (!buf) {
      const res = await fetch(this.voiceUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, speaker, urgency: this.urgency }),
        signal: AbortSignal.timeout(4_500),
      });
      if (!res.ok) throw new Error(`voice ${res.status}`);
      buf = await ctx.decodeAudioData(await res.arrayBuffer());
      if (this.voiceCache.size > 60) this.voiceCache.clear();
      this.voiceCache.set(key, buf);
    }
    this.voiceFails = 0;
    // A newer line came in while this one loaded: drop this one.
    if (id !== this.sayId || this.muted) return;
    this.playRadio(buf);
  }

  /** Play a voice through the radio: a narrow band, a little grit, squashed level. */
  private playRadio(buf: AudioBuffer, playbackRate = 1) {
    const ctx = this.ctx!;
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    this.playing?.stop();
    this.chirp(true);
    this.static();
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = playbackRate;
    // A radio: a narrow band, a little grit, squashed level.
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 320;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 3300;
    const grit = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * 2 - 1;
      curve[i] = Math.tanh(x * 2.2);
    }
    grit.curve = curve;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -22;
    comp.ratio.value = 8;
    const g = ctx.createGain();
    g.gain.value = 0.9;
    src.connect(hp).connect(lp).connect(grit).connect(comp).connect(g).connect(ctx.destination);
    src.onended = () => {
      if (this.playing === src) {
        this.playing = null;
        this.chirp(false);
      }
    };
    this.playing = src;
    src.start(ctx.currentTime + 0.12);
  }

  private sayBrowser(text: string, field: boolean) {
    if (this.muted || !("speechSynthesis" in window) || !text) return;
    speechSynthesis.cancel();
    this.chirp(true);
    this.static();
    const voice = field ? this.voices.field : this.voices.desk;
    const base = field ? { rate: 1.12, pitch: 0.95 } : { rate: 1.02, pitch: 1.05 };
    const parts = text.match(/[^.!?]+[.!?]*/g)?.map((x) => x.trim()).filter(Boolean) ?? [text];
    parts.forEach((part, i) => {
      const u = new SpeechSynthesisUtterance(part);
      if (voice) u.voice = voice;
      const urgent = /alarm|suspect|now|fast|shots|pursuit|carjack|hit and run|struck|all units/i.test(part) ? 1 : 0;
      const callsign = i === 0 && parts.length > 1 && part.length < 22;
      const jitter = (Math.random() - 0.5) * 0.08;
      u.rate = Math.min(1.5, base.rate + this.urgency * 0.22 + urgent * 0.08 + (callsign ? 0.12 : 0) + jitter);
      u.pitch = Math.min(1.6, Math.max(0.6, base.pitch + urgent * 0.12 + this.urgency * 0.1 - (i === parts.length - 1 && !urgent ? 0.08 : 0) + jitter));
      u.volume = 0.95;
      if (i === parts.length - 1) u.onend = () => this.chirp(false);
      speechSynthesis.speak(u);
    });
  }

  /**
   * A crash, in three layers: a deep body thump, a crunch of metal, and
   * glass tinkling after. All scale with how hard the hit was.
   */
  crash(speed: number) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const k = Math.min(1, speed / 30);
    const out = ctx.createGain();
    out.gain.value = 0.25 + k * 0.55;
    // A soft limiter so a big hit is loud, not clipped.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 6;
    out.connect(comp).connect(ctx.destination);

    // Thump: a falling sine.
    const o = ctx.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(90 + k * 40, t);
    o.frequency.exponentialRampToValueAtTime(32, t + 0.35);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.9, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    o.connect(og).connect(out);
    o.start(t);
    o.stop(t + 0.5);

    // Crunch: rough noise through a resonant band, with a few rattles.
    const noise = (dur: number, shape: number) => {
      const len = Math.floor(ctx.sampleRate * dur);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      let held = 0;
      for (let i = 0; i < len; i++) {
        if (i % 6 === 0) held = Math.random() * 2 - 1;
        d[i] = (held * 0.6 + (Math.random() * 2 - 1) * 0.4) * Math.pow(1 - i / len, shape);
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      return src;
    };
    const crunch = noise(0.3 + k * 0.35, 2.2);
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 500 + k * 700;
    bp.Q.value = 1.4;
    const cg = ctx.createGain();
    cg.gain.value = 1.1;
    crunch.connect(bp).connect(cg).connect(out);
    crunch.start(t);

    // Glass: bright high-passed bursts scattered over half a second.
    if (k > 0.25) {
      const bits = Math.round(4 + k * 10);
      for (let b = 0; b < bits; b++) {
        const g2 = noise(0.04 + Math.random() * 0.06, 3);
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 3500 + Math.random() * 3500;
        const gg = ctx.createGain();
        gg.gain.value = 0.25 + Math.random() * 0.35;
        g2.connect(hp).connect(gg).connect(out);
        g2.start(t + 0.04 + Math.random() * 0.5);
      }
    }
  }
}

/**
 * Pick the two most natural-sounding English voices on this device: the
 * neural "Natural", "Online", "Premium" or "Enhanced" voices first, then
 * Google's, then the rest, and never a robotic fallback when better exists.
 * The desk prefers a woman's voice and the field a man's, so they differ.
 */
export function pickVoices(all: SpeechSynthesisVoice[]): { desk: SpeechSynthesisVoice | null; field: SpeechSynthesisVoice | null } {
  const en = all.filter((v) => /^en/i.test(v.lang));
  const score = (v: SpeechSynthesisVoice) => {
    let s = 0;
    if (/natural|neural/i.test(v.name)) s += 50;
    if (/online|premium|enhanced/i.test(v.name)) s += 30;
    if (/google/i.test(v.name)) s += 20;
    if (/en[-_](us|ca)/i.test(v.lang)) s += 6;
    if (/compact|espeak|robot|novelty|bad news|bells|zarvox|whisper|trinoids|albert|cellos/i.test(v.name)) s -= 80;
    if (v.localService === false) s += 2;
    return s;
  };
  const ranked = [...en].sort((a, b) => score(b) - score(a));
  const female = /female|woman|aria|jenny|ava|emma|michelle|samantha|zira|susan|karen|moira|tessa|allison|libby|sonia|google us english$/i;
  const male = /male|man|guy|andrew|brian|christopher|eric|davis|roger|daniel|alex|fred|david|mark|ryan|thomas|google uk english male/i;
  const desk = ranked.find((v) => female.test(v.name) && !/\bmale\b/i.test(v.name)) ?? ranked[0] ?? null;
  const field = ranked.find((v) => v !== desk && male.test(v.name)) ?? ranked.find((v) => v !== desk) ?? desk;
  return { desk, field };
}
