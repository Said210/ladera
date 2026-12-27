/** Everything is synthesised. Nothing is created until start(), which needs a user gesture. */
const SCALE = [0, 3, 5, 7, 10, 12, 15, 17, 19, 22, 24]; // minor pentatonic
const ROOT = 293.66;
const note = (step: number) => ROOT * Math.pow(2, SCALE[Math.min(step, SCALE.length - 1)] / 12);

export class Sound {
  private ctx: AudioContext | null = null;
  private out!: GainNode;
  private echo!: DelayNode;
  private noise!: AudioBuffer;
  private wind!: { gain: GainNode; filter: BiquadFilterNode };
  private carve!: { gain: GainNode; filter: BiquadFilterNode };
  private scrape!: { gain: GainNode; filter: BiquadFilterNode };
  private nextPluck = 0;
  private nextTune = 0;
  private isWanted = false; // it should be sounding now, whatever the browser says
  private isChecking = false;
  private rebuilds = 0;

  constructor(public muted: boolean) {
    // Headphones, a TV over AirPlay: Safari may go on playing into the output that was there before.
    navigator.mediaDevices?.addEventListener?.('devicechange', () => this.reopen());
  }

  /**
   * For a screen everybody is watching. On iPhone and iPad this counts as playing music or
   * a film, so it sounds even in silent mode; it also stops the music of other apps, which
   * is why the game does not ask for it when somebody plays alone.
   */
  lead(isLeading: boolean) {
    const session = (navigator as { audioSession?: { type: string } }).audioSession;
    if (!session) return;
    try { session.type = isLeading ? 'playback' : 'auto'; } catch { /* it keeps the usual kind */ }
  }

  /** Safe to call on every tap: creates the graph once and resumes it after that. */
  start() {
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as any).webkitAudioContext;
      if (!Ctx) return;
      try { this.ctx = new Ctx() as AudioContext; } catch { return; }
      this.build(this.ctx);
      this.ctx.onstatechange = () => this.recover();
    }
    this.isWanted = true;
    void this.ctx.resume().catch(() => {});
    this.check();
  }

  /** Safari can stop the sound by itself, for a call or a change of output. */
  private recover() {
    if (this.isWanted && !document.hidden && this.ctx && this.ctx.state !== 'running') void this.ctx.resume().catch(() => {});
  }

  /** Lets go of the output and takes it again, which picks up the one in use now. */
  private reopen() {
    const { ctx } = this;
    if (!ctx || !this.isWanted || document.hidden) return;
    void ctx.suspend().then(() => { if (this.isWanted) return ctx.resume(); }).catch(() => {});
    this.check();
  }

  /** Safari can also say that it is playing while its clock stands still. Then only a new one helps. */
  private check() {
    const { ctx } = this;
    if (!ctx || this.isChecking) return;
    this.isChecking = true;
    setTimeout(() => {
      const before = ctx.currentTime;
      setTimeout(() => {
        this.isChecking = false;
        if (this.ctx !== ctx || !this.isWanted || document.hidden || ctx.state !== 'running' || ctx.currentTime > before) return;
        if (++this.rebuilds > 3) return; // this device is not going to
        ctx.onstatechange = null;
        void ctx.close().catch(() => {});
        this.ctx = null;
        this.start();
      }, 400);
    }, 600);
  }

  private build(ctx: AudioContext) {
    this.out = ctx.createGain();
    this.out.gain.value = this.muted ? 0 : 0.9;
    const limit = ctx.createDynamicsCompressor();
    this.out.connect(limit).connect(ctx.destination);

    // Soft echo shared by all chimes
    this.echo = ctx.createDelay(1);
    this.echo.delayTime.value = 0.31;
    const back = ctx.createGain(), tone = ctx.createBiquadFilter(), wet = ctx.createGain();
    back.gain.value = 0.36;
    tone.type = 'lowpass';
    tone.frequency.value = 2200;
    wet.gain.value = 0.4;
    this.echo.connect(tone).connect(back).connect(this.echo);
    tone.connect(wet).connect(this.out);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    let low = 0;
    for (let i = 0; i < d.length; i++) {
      const w = Math.random() * 2 - 1;
      low = low * 0.96 + w * 0.04;
      d[i] = w * 0.35 + low * 2.6;
    }
    this.wind = this.loop('bandpass', 320, 0.6);
    this.carve = this.loop('highpass', 2600, 0.4);
    this.scrape = this.loop('bandpass', 1500, 7);
    this.nextPluck = ctx.currentTime + 1.5;
    this.nextTune = 0;
  }

  private loop(type: BiquadFilterType, freq: number, q: number) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), gain = ctx.createGain();
    src.buffer = this.noise;
    src.loop = true;
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(this.out);
    src.start(0, Math.random() * 2);
    return { gain, filter };
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    if (this.ctx) this.out.gain.setTargetAtTime(muted ? 0 : 0.9, this.ctx.currentTime, 0.04);
  }

  /** Browsers keep quiet until somebody touches the page. */
  get isReady() { return this.ctx?.state === 'running'; }

  resumeIfStarted() {
    if (this.ctx) this.start();
  }

  suspend() {
    this.isWanted = false;
    void this.ctx?.suspend().catch(() => {});
  }

  /** Continuous sounds. speed 0..1, carve 0..1. */
  ride(speed: number, carve: number, grounded: boolean, calm: boolean, grind: '' | 'metal' | 'wood' = '') {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const gust = 0.85 + 0.15 * Math.sin(t * 0.7) + 0.1 * Math.sin(t * 1.9);
    this.wind.gain.gain.setTargetAtTime((0.05 + speed * speed * 0.2 + (grounded ? 0 : 0.08)) * gust, t, 0.12);
    this.wind.filter.frequency.setTargetAtTime(240 + speed * 620 + (grounded ? 0 : 260), t, 0.15);
    this.carve.gain.gain.setTargetAtTime(grounded ? speed * 0.012 + carve * carve * 0.11 : 0, t, 0.035);
    this.carve.filter.frequency.setTargetAtTime(3300 - carve * 1300, t, 0.05);
    // Skis over a rail ring; over a fence they rattle.
    this.scrape.gain.gain.setTargetAtTime(grind ? (grind === 'metal' ? 0.42 : 0.3) * (0.8 + 0.2 * Math.sin(t * 43)) : 0, t, grind ? 0.02 : 0.05);
    this.scrape.filter.frequency.setTargetAtTime(grind === 'wood' ? 620 + speed * 200 + 90 * Math.sin(t * 60) : 1500 + speed * 900 + 120 * Math.sin(t * 9), t, 0.04);
    // Sparse plucks, like a music box somewhere up the mountain.
    if (t > this.nextPluck) {
      const step = Math.floor(Math.random() * 6);
      this.chime(note(step) / 2, 0.05, 1.8, t);
      if (Math.random() < 0.45) this.chime(note(step + 2) / 2, 0.035, 1.6, t + 0.31);
      this.nextPluck = t + (calm ? 1.6 : 2.2) + Math.random() * 2.2;
    }
  }

  private chime(freq: number, volume: number, length: number, at: number) {
    const ctx = this.ctx!;
    for (const [mult, amp, decay] of [[1, 1, 1], [2.01, 0.28, 0.5], [3.98, 0.1, 0.22]]) {
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.frequency.value = freq * mult;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(volume * amp, at + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + length * decay);
      osc.connect(gain);
      gain.connect(this.out);
      gain.connect(this.echo);
      osc.start(at);
      osc.stop(at + length * decay + 0.05);
    }
  }

  private hiss(type: BiquadFilterType, from: number, to: number, volume: number, length: number) {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), gain = ctx.createGain();
    src.buffer = this.noise;
    filter.type = type;
    filter.Q.value = 0.9;
    filter.frequency.setValueAtTime(from, t);
    filter.frequency.exponentialRampToValueAtTime(to, t + length);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(volume, t + length * 0.15);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    src.connect(filter).connect(gain).connect(this.out);
    src.start(t, Math.random() * 2, length + 0.05);
  }

  private thump(freq: number, volume: number, length: number) {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.4, t + length);
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    osc.connect(gain).connect(this.out);
    osc.start(t);
    osc.stop(t + length);
  }

  private get live() {
    return this.ctx !== null && !this.muted && this.ctx.state === 'running';
  }

  gem(run: number) { if (this.live) this.chime(note(Math.min(10, 2 + (run % 9))), 0.1, 0.8, this.ctx!.currentTime); }
  near(combo: number) {
    if (!this.live) return;
    this.hiss('bandpass', 700, 2400, 0.3, 0.26);
    this.chime(note(Math.min(9, combo)), 0.09, 1, this.ctx!.currentTime + 0.05);
  }
  launch() { if (this.live) this.hiss('bandpass', 400, 1700, 0.35, 0.4); }
  land() { if (this.live) { this.thump(120, 0.4, 0.2); this.hiss('lowpass', 1800, 300, 0.4, 0.28); } }
  /** The skis meet a rail, or the top of a fence. */
  clank(isMetal: boolean) {
    if (!this.live) return;
    const t = this.ctx!.currentTime;
    this.thump(isMetal ? 240 : 150, 0.3, 0.12);
    if (isMetal) for (const [freq, volume] of [[1245, 0.05], [1873, 0.03], [2790, 0.018]]) this.chime(freq, volume, 0.5, t);
  }
  hop() { if (this.live) { this.thump(190, 0.16, 0.1); this.hiss('highpass', 1500, 4200, 0.13, 0.16); } }
  /** One whoosh per turn: spins are bright, flips deeper, poses just a breath. */
  trick(turns: number, low: boolean, length: number) {
    if (!this.live) return;
    const from = low ? 260 : 520;
    this.hiss('bandpass', from, from * (turns ? 3.4 : 1.8), turns ? 0.34 : 0.16, length * (turns > 1 ? 0.5 : 0.85));
    if (turns > 1) setTimeout(() => { if (this.live) this.hiss('bandpass', from * 1.3, from * 4.6, 0.36, length * 0.5); }, length * 450);
  }
  stomp(count: number) {
    if (!this.live) return;
    this.thump(105, 0.34, 0.17);
    const t = this.ctx!.currentTime;
    for (let i = 0; i <= Math.min(3, count); i++) this.chime(note(3 + i * 2), 0.07, 0.8, t + i * 0.07);
  }
  wobble() {
    if (!this.live) return;
    this.hiss('highpass', 2600, 900, 0.3, 0.32);
    const t = this.ctx!.currentTime;
    this.chime(note(2) / 2, 0.07, 0.6, t);
    this.chime(note(1) / 2, 0.07, 0.7, t + 0.13);
  }
  /** Four clear notes, to hear where the sound comes out. They wait for a device that is waking up. */
  test() {
    this.start();
    const play = () => { if (this.live) [2, 4, 5, 7].forEach((n, i) => this.chime(note(n), 0.16, 1.1, this.ctx!.currentTime + 0.05 + i * 0.2)); };
    if (this.live) play(); else setTimeout(play, 350);
  }
  /** A snowman bursting: a soft thump, then powder flying off. */
  burst() {
    if (!this.live) return;
    this.thump(130, 0.4, 0.18);
    this.hiss('lowpass', 2600, 420, 0.5, 0.42);
    this.hiss('highpass', 5200, 2400, 0.12, 0.3);
    this.chime(note(6), 0.06, 0.7, this.ctx!.currentTime + 0.04);
  }
  thud(strength: number) { if (this.live) this.thump(95, 0.3 * strength, 0.16); }
  /** The fall, then pum, puum, puuuum on the way down. Brief when many fall and get up again. */
  crash(isBrief = false) {
    if (!this.live) return;
    this.thump(150, 0.75, 0.34);
    this.hiss('lowpass', 3200, 180, 0.75, 0.6);
    const t = this.ctx!.currentTime;
    if (t < this.nextTune) return; // two tunes at once are just noise
    const pace = isBrief ? 0.55 : 1, volume = isBrief ? 0.08 : 0.13;
    this.nextTune = t + 1.7 * pace;
    this.pum(note(3), volume, 0.3 * pace, t + 0.24);
    this.pum(note(1), volume, 0.46 * pace, t + 0.24 + 0.28 * pace);
    this.pum(note(0), volume * 1.1, 1.15 * pace, t + 0.24 + 0.68 * pace, 0.84);
  }
  /** Off we go: the same voice, on the way up. */
  go() {
    if (!this.live) return;
    const t = this.ctx!.currentTime;
    [[0, 0], [2, 0.13], [3, 0.26]].forEach(([step, wait]) => this.pum(note(step), 0.075, 0.2, t + wait));
    this.pum(note(5), 0.095, 0.62, t + 0.42, 1);
    this.chime(note(7), 0.05, 1.2, t + 0.42);
    this.chime(note(8), 0.04, 1.2, t + 0.5);
  }
  /** The chairlift arriving: the hum of the cable and the clack of the wheels on a tower. */
  lift() {
    if (!this.live) return;
    const ctx = this.ctx!, t = ctx.currentTime;
    for (const [freq, volume] of [[110, 0.05], [165, 0.025]]) {
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      osc.frequency.linearRampToValueAtTime(freq * 0.94, t + 1.6);
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(volume, t + 0.25);
      gain.gain.linearRampToValueAtTime(0, t + 1.6);
      osc.connect(gain).connect(this.out);
      osc.start(t);
      osc.stop(t + 1.65);
    }
    for (const wait of [0.3, 0.42]) this.chime(1320, 0.018, 0.12, t + wait);
  }
  /** A round wooden note with some body under it. bend: where the pitch ends, 1 to hold it. */
  private pum(freq: number, volume: number, length: number, at: number, bend = 0.97) {
    const ctx = this.ctx!;
    for (const [mult, amp, decay] of [[1, 1, 1], [0.5, 0.7, 0.8], [2, 0.22, 0.6], [3, 0.08, 0.3]]) {
      const osc = ctx.createOscillator(), gain = ctx.createGain(), end = at + length * decay;
      osc.frequency.setValueAtTime(freq * mult, at);
      osc.frequency.setValueAtTime(freq * mult, at + length * 0.35);
      osc.frequency.exponentialRampToValueAtTime(freq * mult * bend, at + length);
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(volume * amp, at + 0.012);
      gain.gain.setTargetAtTime(volume * amp * 0.55, at + 0.012, length * 0.2);
      gain.gain.setTargetAtTime(0, Math.max(at + 0.03, end - 0.1), 0.045);
      osc.connect(gain);
      gain.connect(this.out);
      if (mult === 1) gain.connect(this.echo);
      osc.start(at);
      osc.stop(end + 0.2);
    }
  }
  /** The count before a race, and its start. */
  tick(isGo: boolean) {
    if (!this.live) return;
    const t = this.ctx!.currentTime;
    this.chime(note(isGo ? 7 : 2), 0.1, isGo ? 1.4 : 0.5, t);
    if (isGo) this.chime(note(9), 0.07, 1.4, t + 0.08);
  }
  join() { if (this.live) { const t = this.ctx!.currentTime; this.chime(note(3), 0.05, 0.6, t); this.chime(note(5), 0.05, 0.8, t + 0.1); } }
  /** Two notes that slide up: somebody is making fun of somebody. */
  taunt() {
    if (!this.live) return;
    const ctx = this.ctx!;
    [0, 0.13].forEach((wait, i) => {
      const t = ctx.currentTime + wait, osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(330 + i * 110, t);
      osc.frequency.exponentialRampToValueAtTime(520 + i * 170, t + 0.1);
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.11, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
      osc.connect(gain).connect(this.out);
      osc.start(t);
      osc.stop(t + 0.15);
    });
  }
  record() {
    if (!this.live) return;
    [2, 4, 5, 7].forEach((n, i) => this.chime(note(n), 0.08, 1.2, this.ctx!.currentTime + 0.9 + i * 0.13));
  }
}
