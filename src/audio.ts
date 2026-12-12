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
  private voice: SpeechSynthesisVoice | null = null;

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
        const voices = speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en"));
        this.voice = voices.find((v) => /male|daniel|alex|fred|google uk english male/i.test(v.name)) ?? voices[0] ?? null;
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

  say(text: string) {
    if (this.muted || !("speechSynthesis" in window) || !text) return;
    this.static();
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (this.voice) u.voice = this.voice;
    u.rate = 1.15;
    u.pitch = 0.75;
    u.volume = 0.9;
    speechSynthesis.speak(u);
  }

  crash(speed: number) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * 0.25);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 900;
    const g = ctx.createGain();
    g.gain.value = Math.min(0.6, speed / 40);
    src.connect(lp).connect(g).connect(ctx.destination);
    src.start();
  }
}
