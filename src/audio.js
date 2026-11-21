// Synthesised sound (Web Audio): piston engine, guns, balloon bangs, crash.
// Nothing plays until the first key press; browsers block audio before a user gesture.

const SPEED_OF_SOUND = 343;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Seconds for sound to reach a listener `dist` metres away who is closing at `closing` m/s.
export function soundDelay(dist, closing) {
  return dist / Math.max(SPEED_OF_SOUND + closing, 0.25 * SPEED_OF_SOUND);
}

export class Audio {
  constructor() {
    this.ctx = null;
    this.listener = { x: 0, y: 0, z: 0 };
    this.listenerVel = { x: 0, y: 0, z: 0 };   // m/s, the camera's velocity
  }

  get running() { return Boolean(this.ctx) && this.ctx.state === 'running'; }

  // Call from a user gesture (key press).
  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.build();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  build() {
    const ctx = this.ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    this.master = ctx.createGain();
    this.master.gain.value = 0.8;
    this.master.connect(comp).connect(ctx.destination);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // Engine: detuned sawtooths plus a sub-octave square, soft-clipped and low-passed,
    // with the level chopped at the firing rate for the piston "chug".
    const e = {};
    e.out = ctx.createGain();
    e.out.gain.value = 0;
    e.filter = ctx.createBiquadFilter();
    e.filter.type = 'lowpass';
    e.filter.Q.value = 0.9;
    e.chug = ctx.createGain();
    e.chug.gain.value = 0.65;
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh((i / 511.5 - 1) * 2.5);
    shaper.curve = curve;
    const mix = ctx.createGain();
    mix.gain.value = 0.35;
    e.oscs = [['sawtooth', 1, 0.5], ['sawtooth', 1.012, 0.4], ['square', 0.5, 0.35]].map(([type, ratio, level]) => {
      const o = ctx.createOscillator();
      o.type = type;
      const g = ctx.createGain();
      g.gain.value = level;
      o.connect(g).connect(mix);
      o.start();
      return { o, ratio };
    });
    const rumble = ctx.createBufferSource();
    rumble.buffer = this.noise;
    rumble.loop = true;
    const rumbleFilter = ctx.createBiquadFilter();
    rumbleFilter.type = 'bandpass';
    rumbleFilter.frequency.value = 160;
    rumbleFilter.Q.value = 0.6;
    e.rumble = ctx.createGain();
    e.rumble.gain.value = 0.3;
    rumble.connect(rumbleFilter).connect(e.rumble).connect(mix);
    rumble.start();
    e.lfo = ctx.createOscillator();
    e.lfo.type = 'sine';
    const depth = ctx.createGain();
    depth.gain.value = 0.35;
    e.lfo.connect(depth).connect(e.chug.gain);
    e.lfo.start();
    mix.connect(shaper).connect(e.filter).connect(e.chug).connect(e.out).connect(this.master);
    this.engine = e;
  }

  // Distance attenuation and arrival delay for a sound made now at world position p.
  // A listener closing on the source at speed u meets the wavefront after d / (c + u).
  place(p, ref) {
    const dx = p.x - this.listener.x, dy = p.y - this.listener.y, dz = p.z - this.listener.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const v = this.listenerVel;
    const closing = dist > 1 ? (v.x * dx + v.y * dy + v.z * dz) / dist : 0;
    return { gain: clamp(ref / Math.max(dist, 1), 0.04, 1), delay: soundDelay(dist, closing) };
  }

  // throttle 0..1, speed m/s, pos = aeroplane position.
  setEngine(throttle, speed, pos, running) {
    if (!this.running) return;
    const e = this.engine;
    const t = this.ctx.currentTime;
    const f0 = 26 + 38 * throttle + 0.08 * speed;          // firing frequency, Hz
    for (const { o, ratio } of e.oscs) o.frequency.setTargetAtTime(f0 * ratio, t, 0.15);
    e.lfo.frequency.setTargetAtTime(f0 / 2, t, 0.15);
    e.filter.frequency.setTargetAtTime(260 + 1100 * throttle, t, 0.15);
    e.rumble.gain.setTargetAtTime(0.15 + 0.4 * throttle, t, 0.2);
    const { gain } = this.place(pos, 18);
    const level = running ? (0.16 + 0.34 * throttle) * gain : 0;
    e.out.gain.setTargetAtTime(level, t, running ? 0.1 : 0.05);
  }

  noiseHit(start, duration, type, f0, f1, level) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filt = ctx.createBiquadFilter();
    filt.type = type;
    filt.frequency.setValueAtTime(f0, start);
    filt.frequency.exponentialRampToValueAtTime(f1, start + duration);
    const g = ctx.createGain();
    g.gain.setValueAtTime(level, start);
    g.gain.exponentialRampToValueAtTime(0.001, start + duration);
    src.connect(filt).connect(g).connect(this.master);
    src.start(start, Math.random() * Math.max(0, 1.9 - duration), duration + 0.05);
  }

  tone(start, duration, type, f0, f1, level) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, start);
    o.frequency.exponentialRampToValueAtTime(f1, start + duration);
    const g = ctx.createGain();
    g.gain.setValueAtTime(level, start);
    g.gain.exponentialRampToValueAtTime(0.001, start + duration);
    o.connect(g).connect(this.master);
    o.start(start);
    o.stop(start + duration + 0.05);
  }

  gun(pos) {
    if (!this.running) return;
    const { gain, delay } = this.place(pos, 12);
    const t = this.ctx.currentTime + delay;
    this.noiseHit(t, 0.07, 'highpass', 2500, 900, 0.5 * gain);   // muzzle crack
    this.tone(t, 0.09, 'sine', 150, 55, 0.6 * gain);              // thump
  }

  // A popping balloon: sharp crack, rubbery snap and a low boom.
  pop(pos) {
    if (!this.running) return;
    const { gain, delay } = this.place(pos, 120);
    const t = this.ctx.currentTime + delay;
    this.noiseHit(t, 0.45, 'lowpass', 6000, 300, 1.0 * gain);
    this.tone(t, 0.1, 'square', 700, 160, 0.25 * gain);
    this.tone(t, 0.8, 'sine', 95, 32, 0.9 * gain);
  }

  crash(pos) {
    if (!this.running) return;
    const { gain, delay } = this.place(pos, 60);
    const t = this.ctx.currentTime + delay;
    this.noiseHit(t, 1.6, 'lowpass', 3000, 120, 1.0 * gain);
    this.tone(t, 1.4, 'sine', 70, 25, 1.0 * gain);
  }
}
