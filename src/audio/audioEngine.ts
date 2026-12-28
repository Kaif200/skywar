import type { Vector3 } from 'three';
import type { SimEvent, Simulation } from '../game/simulation.ts';
import { clamp01 } from '../utils/math.ts';

/** Every sound is synthesised with Web Audio, so there are no files to load. */
class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private volume = 0.6;
  private loops!: Record<'rumble' | 'whine' | 'burner' | 'wind' | 'tone' | 'alarm' | 'music', GainNode>;
  private whineOsc: OscillatorNode[] = [];
  private rumbleFilter!: BiquadFilterNode;
  private windFilter!: BiquadFilterNode;
  private musicTimer = 0;
  private bar = 0;

  /** Must be called from a click, as browsers block audio before that. */
  start() {
    if (this.ctx) return void this.ctx.resume();
    if (typeof AudioContext === 'undefined') return;
    const ctx = (this.ctx = new AudioContext());
    const limiter = ctx.createDynamicsCompressor();
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(limiter).connect(ctx.destination);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

    const gain = () => {
      const g = ctx.createGain();
      g.gain.value = 0;
      g.connect(this.master);
      return g;
    };
    this.loops = { rumble: gain(), whine: gain(), burner: gain(), wind: gain(), tone: gain(), alarm: gain(), music: gain() };
    this.rumbleFilter = this.noiseLoop('lowpass', 220, 0.7, this.loops.rumble);
    this.noiseLoop('lowpass', 95, 1.2, this.loops.burner);
    this.windFilter = this.noiseLoop('bandpass', 900, 0.5, this.loops.wind);
    for (const detune of [0, 9]) {
      const o = this.osc('sawtooth', 400, this.loops.whine);
      o.detune.value = detune;
      this.whineOsc.push(o);
    }
    this.osc('sine', 1180, this.loops.tone);
    this.osc('square', 760, this.loops.alarm);
  }

  private noiseLoop(type: BiquadFilterType, freq: number, q: number, out: AudioNode) {
    const src = this.ctx!.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const filter = this.ctx!.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    src.connect(filter).connect(out);
    src.start();
    return filter;
  }

  private osc(type: OscillatorType, freq: number, out: AudioNode) {
    const o = this.ctx!.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    o.connect(out);
    o.start();
    return o;
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  update(sim: Simulation, paused: boolean, inGame: boolean, music: boolean, level: number, dt: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const f = sim.flight;
    const k = paused || f.crash ? 0 : level;
    const speed = clamp01(f.speed / 380);
    const set = (g: GainNode, v: number, tau = 0.08) => g.gain.setTargetAtTime(v, t, tau);

    set(this.loops.rumble, k * (0.05 + f.throttle * 0.3) * (f.engineOn ? 1 : 0));
    this.rumbleFilter.frequency.setTargetAtTime(140 + f.throttle * 420, t, 0.1);
    set(this.loops.whine, k * (f.engineOn ? 0.008 + f.throttle * 0.012 : 0));
    this.whineOsc.forEach((o) => o.frequency.setTargetAtTime(260 + f.throttle * 900, t, 0.25));
    set(this.loops.burner, k * (f.afterburner ? 1.1 : 0), 0.12);
    set(this.loops.wind, k * speed * speed * 0.22 * (f.airbrake ? 1.8 : 1));
    this.windFilter.frequency.setTargetAtTime(500 + speed * 1500, t, 0.1);

    const c = sim.combat;
    const beat = (hz: number) => ((sim.elapsed * hz) % 1 < 0.5 ? 1 : 0);
    const locking = inGame && c.target && c.lock > 0.05 ? (c.lock >= 1 ? 1 : beat(5)) : 0;
    set(this.loops.tone, k * locking * 0.025, 0.008);
    set(this.loops.alarm, k * (inGame && (c.incoming || f.stalled) ? beat(c.incoming ? 8 : 3) : 0) * 0.035, 0.008);

    set(this.loops.music, music && inGame && !paused ? 0.5 : 0, 0.6);
    this.musicTimer -= dt;
    if (music && inGame && !paused && this.musicTimer <= 0) this.playBar(sim.combat.alive > 0);
  }

  /** A slow minor progression; percussion joins in while enemies are around. */
  private playBar(tense: boolean) {
    const ctx = this.ctx!;
    const beat = tense ? 0.46 : 0.7;
    this.musicTimer = beat * 4;
    const roots = [110, 87.31, 130.81, 98];
    const root = roots[this.bar++ % roots.length];
    const t = ctx.currentTime + 0.05;
    for (const ratio of [1, 1.5, this.bar % 2 ? 2.4 : 2]) this.note('sawtooth', root * ratio, t, beat * 4.4, 0.035, 520);
    for (let i = 0; i < 8; i++) {
      if (tense) this.note('sawtooth', root / 2, t + (i * beat) / 2, 0.16, i % 4 === 0 ? 0.16 : 0.09, 300);
      if (tense && i % 2 === 0) this.burst(t + (i * beat) / 2, 0.12, 0.35, 110, this.loops.music);
    }
  }

  private note(type: OscillatorType, freq: number, t: number, dur: number, vol: number, cutoff: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    o.type = type;
    o.frequency.value = freq;
    lp.frequency.value = cutoff;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + Math.min(dur * 0.3, 0.5));
    g.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(lp).connect(g).connect(this.loops.music);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private burst(t: number, dur: number, vol: number, cutoff: number, out: AudioNode = this.master, end = cutoff * 0.3) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const lp = ctx.createBiquadFilter();
    lp.frequency.setValueAtTime(cutoff, t);
    lp.frequency.exponentialRampToValueAtTime(Math.max(end, 30), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(lp).connect(g).connect(out);
    src.start(t, Math.random() * 2);
    src.stop(t + dur);
  }

  private chirp(from: number, to: number, dur: number, vol: number, type: OscillatorType = 'sine', delay = 0) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(from, t);
    o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur);
  }

  handleEvent(e: SimEvent, listener: Vector3) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const near = (p: Vector3, range: number) => 1 / (1 + (p.distanceTo(listener) / range) ** 2);
    switch (e.type) {
      case 'gun':
        this.burst(t, 0.09, 0.5 * near(e.position, 250), 1700);
        break;
      case 'missile':
        this.burst(t, 1.4, 0.7 * near(e.position, 500), 2600, this.master, 200);
        break;
      case 'explosion':
        this.burst(t, 1.8 * e.size, 1.4 * e.size * near(e.position, 900), 900, this.master, 40);
        this.chirp(90, 28, 0.9, 0.7 * near(e.position, 900));
        break;
      case 'crash':
        this.burst(t, 3, 2, 1100, this.master, 30);
        this.chirp(80, 24, 1.6, 1);
        break;
      case 'playerHit':
        this.burst(t, 0.2, 0.6, 700);
        this.chirp(220, 70, 0.15, 0.3, 'square');
        break;
      case 'hit':
        this.chirp(1500, 900, 0.06, 0.08, 'triangle');
        break;
      case 'locked':
        this.chirp(900, 1500, 0.16, 0.12, 'square');
        break;
      case 'flare':
        this.burst(t, 0.3, 0.16, 3000);
        break;
      case 'ring':
        this.chirp(660, 660, 0.18, 0.2, 'triangle');
        this.chirp(990, 990, 0.35, 0.2, 'triangle', 0.1);
        break;
      case 'touchdown':
        this.burst(t, 0.5, 0.7, 2400);
        break;
      case 'radio':
        this.speak(e.text);
        break;
    }
  }

  /** Radio squelch, then the operating system's speech voice. */
  private speak(text: string) {
    this.burst(this.ctx!.currentTime, 0.12, 0.15, 3500);
    this.chirp(1300, 1300, 0.07, 0.06, 'square', 0.1);
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.12;
    u.pitch = 0.85;
    u.volume = this.volume;
    speechSynthesis.speak(u);
  }
}

export const audio = new AudioEngine();
