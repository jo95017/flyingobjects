// Synthesised sound (Web Audio): V12 piston engine, guns, balloon bangs, crash, for the
// dragon wing flaps and the roar of its fire, for the Cobra its rotor, turbines and rockets,
// the thundercloud's rumble and zap, the dragon's yelps when it falls, and the airship's
// putter and its raspberry as it deflates.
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
    this.lastThrottle = 0;                      // recent peak, for the exhaust pops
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

    // Engine, a V12 in the manner of a Merlin. Tuned to the crankshaft rate fc: the
    // firing rate of each bank (3 fc) carries the growl, its half (1.5 fc) the deep
    // throb, and 6 fc, slightly detuned, the rasp; soft-clipped and low-passed, with a
    // light uneven beat at 1.5 fc for the exhaust stubs. Pops on a closed throttle
    // come from setEngine.
    const e = {};
    e.out = ctx.createGain();
    e.out.gain.value = 0;
    e.filter = ctx.createBiquadFilter();
    e.filter.type = 'lowpass';
    e.filter.Q.value = 0.9;
    e.chug = ctx.createGain();
    e.chug.gain.value = 0.85;
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh((i / 511.5 - 1) * 2.5);
    shaper.curve = curve;
    const mix = ctx.createGain();
    mix.gain.value = 0.35;
    e.oscs = [
      ['sawtooth', 3, 0.5], ['sawtooth', 3.02, 0.35], ['square', 1.5, 0.45], ['sawtooth', 6.05, 0.15],
    ].map(([type, ratio, level]) => {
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
    rumbleFilter.frequency.value = 110;
    rumbleFilter.Q.value = 0.6;
    e.rumble = ctx.createGain();
    e.rumble.gain.value = 0.3;
    rumble.connect(rumbleFilter).connect(e.rumble).connect(mix);
    rumble.start();
    e.lfo = ctx.createOscillator();
    e.lfo.type = 'sine';
    const depth = ctx.createGain();
    depth.gain.value = 0.15;
    e.lfo.connect(depth).connect(e.chug.gain);
    e.lfo.start();
    mix.connect(shaper).connect(e.filter).connect(e.chug).connect(e.out).connect(this.master);
    this.engine = e;

    // Fire roar: low rumble plus a hissing band, both from looped noise.
    this.flameOut = ctx.createGain();
    this.flameOut.gain.value = 0;
    for (const [type, freq, q, level] of [['lowpass', 380, 0.7, 1.0], ['bandpass', 2200, 1.2, 0.35]]) {
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      src.playbackRate.value = type === 'lowpass' ? 0.6 : 1.0;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = level;
      src.connect(f).connect(g).connect(this.flameOut);
      src.start();
    }
    this.flameOut.connect(this.master);

    // Rotor: low-passed noise pulsed at the blade-pass rate (the "wokka") with a low thud
    // on the same pulse for weight, a steady low rumble, and a faint two-tone turbine whine.
    const r = {};
    r.out = ctx.createGain();
    r.out.gain.value = 0;
    const slapSrc = ctx.createBufferSource();
    slapSrc.buffer = this.noise;
    slapSrc.loop = true;
    const slapFilter = ctx.createBiquadFilter();
    slapFilter.type = 'lowpass';
    slapFilter.frequency.value = 340;
    slapFilter.Q.value = 0.8;
    const slap = ctx.createGain();
    slap.gain.value = 0.08;                     // floor between blade passes
    r.lfo = ctx.createOscillator();
    r.lfo.type = 'sine';
    const pulse = ctx.createWaveShaper();
    const pc = new Float32Array(256);
    for (let i = 0; i < pc.length; i++) pc[i] = 1.6 * ((i / 255)) ** 6;   // short peak per cycle
    pulse.curve = pc;
    r.lfo.connect(pulse).connect(slap.gain);
    r.lfo.start();
    slapSrc.connect(slapFilter).connect(slap).connect(r.out);
    slapSrc.start();
    const thudOsc = ctx.createOscillator();
    thudOsc.type = 'sine';
    thudOsc.frequency.value = 58;
    const thud = ctx.createGain();
    thud.gain.value = 0;
    const thudDepth = ctx.createGain();
    thudDepth.gain.value = 0.2;
    pulse.connect(thudDepth).connect(thud.gain);
    thudOsc.connect(thud).connect(r.out);
    thudOsc.start();
    const rumbleSrc = ctx.createBufferSource();
    rumbleSrc.buffer = this.noise;
    rumbleSrc.loop = true;
    rumbleSrc.playbackRate.value = 0.7;
    const rumbleLow = ctx.createBiquadFilter();
    rumbleLow.type = 'lowpass';
    rumbleLow.frequency.value = 140;
    const rumbleLevel = ctx.createGain();
    rumbleLevel.gain.value = 0.1;
    rumbleSrc.connect(rumbleLow).connect(rumbleLevel).connect(r.out);
    rumbleSrc.start();
    r.whine = [[1, 0.006], [1.55, 0.004]].map(([ratio, level]) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      const g = ctx.createGain();
      g.gain.value = level;
      o.connect(g).connect(r.out);
      o.start();
      return { o, ratio };
    });
    r.out.connect(this.master);
    this.rotor = r;

    // Airship putter: a low square wave, low-passed and chopped at a slow, lazy firing rate.
    this.putter = ctx.createGain();
    this.putter.gain.value = 0;
    const chug = ctx.createGain();
    chug.gain.value = 0.5;
    const putt = ctx.createOscillator();
    putt.type = 'square';
    putt.frequency.value = 42;
    const puttFilter = ctx.createBiquadFilter();
    puttFilter.type = 'lowpass';
    puttFilter.frequency.value = 280;
    const beat = ctx.createOscillator();
    beat.frequency.value = 7;
    const beatDepth = ctx.createGain();
    beatDepth.gain.value = 0.5;
    beat.connect(beatDepth).connect(chug.gain);
    putt.connect(puttFilter).connect(chug).connect(this.putter).connect(this.master);
    putt.start();
    beat.start();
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
    const rpm = 1100 + 1900 * throttle + 3 * speed;        // a Merlin runs about 1000-3000
    const fc = rpm / 60;                                   // crankshaft rate, Hz
    for (const { o, ratio } of e.oscs) o.frequency.setTargetAtTime(fc * ratio, t, 0.15);
    e.lfo.frequency.setTargetAtTime(1.5 * fc, t, 0.15);
    e.filter.frequency.setTargetAtTime(300 + 1400 * throttle, t, 0.15);
    e.rumble.gain.setTargetAtTime(0.25 + 0.45 * throttle, t, 0.2);
    const { gain, delay } = this.place(pos, 18);
    const level = running ? (0.22 + 0.4 * throttle) * gain : 0;
    e.out.gain.setTargetAtTime(level, t, running ? 0.1 : 0.05);

    // Throttle snapped shut at speed: the exhaust pops and crackles for a moment.
    const closed = running && this.lastThrottle - throttle > 0.25 && speed > 40;
    if (running) this.lastThrottle = closed ? throttle : Math.max(throttle, this.lastThrottle - 0.02);
    if (closed) {
      for (let k = 0; k < 7; k++) {
        const at = t + delay + 0.05 + k * (0.07 + 0.09 * Math.random());
        this.noiseHit(at, 0.05, 'lowpass', 1800, 250, (0.25 + 0.3 * Math.random()) * gain);
        this.tone(at, 0.06, 'sine', 90, 40, 0.3 * gain);
      }
    }
  }

  // Cobra rotor: spin 0..1 of full rotor speed, bladeHz the blade-pass rate at full speed,
  // power 0..1 (throttle), pos = the helicopter.
  setRotor(spin, bladeHz, power, pos, running) {
    if (!this.running) return;
    const r = this.rotor;
    const t = this.ctx.currentTime;
    r.lfo.frequency.setTargetAtTime(Math.max(0.1, bladeHz * spin), t, 0.1);
    for (const { o, ratio } of r.whine) o.frequency.setTargetAtTime(1200 * ratio * (0.4 + 0.6 * spin), t, 0.2);
    const { gain } = this.place(pos, 25);
    const level = running ? (0.45 + 0.35 * power) * spin * gain : 0;
    r.out.gain.setTargetAtTime(level, t, running ? 0.1 : 0.05);
  }

  // The airship's engine, at pos, on or off.
  setPutter(pos, on) {
    if (!this.running) return;
    const { gain } = this.place(pos, 40);
    this.putter.gain.setTargetAtTime(on ? 0.3 * gain : 0, this.ctx.currentTime, 0.2);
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
    this.noiseHit(t, 0.05, 'highpass', 2200, 900, 0.35 * gain);  // muzzle crack
    this.noiseHit(t, 0.11, 'lowpass', 1400, 180, 0.7 * gain);    // blast
    this.tone(t, 0.13, 'triangle', 110, 38, 0.9 * gain);         // grunt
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

  // One downstroke of the dragon's wings: a low whoosh that swells and dies away over
  // `duration` seconds, with a soft thump of air at its peak. strength 0..1.
  flap(pos, duration, strength) {
    if (!this.running) return;
    const ctx = this.ctx;
    const { gain, delay } = this.place(pos, 30);
    const t = ctx.currentTime + delay;
    const level = (0.35 + 0.45 * strength) * gain;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.Q.value = 1.4;
    filt.frequency.setValueAtTime(350, t);
    filt.frequency.linearRampToValueAtTime(900 + 500 * strength, t + 0.4 * duration);
    filt.frequency.exponentialRampToValueAtTime(180, t + duration);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(level, t + 0.4 * duration);
    g.gain.exponentialRampToValueAtTime(0.001, t + duration);
    src.connect(filt).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.8, duration + 0.05);
    this.tone(t + 0.35 * duration, 0.3, 'sine', 75, 38, 0.4 * level);
  }

  // Fire breath on or off, at the dragon's mouth.
  setFlame(on, pos) {
    if (!this.running) return;
    const { gain } = this.place(pos, 25);
    this.flameOut.gain.setTargetAtTime(on ? 0.55 * gain : 0, this.ctx.currentTime, on ? 0.05 : 0.15);
  }

  // A rocket leaving its pod: a thump and the motor's hiss for its one-second burn.
  rocket(pos) {
    if (!this.running) return;
    const { gain, delay } = this.place(pos, 20);
    const t = this.ctx.currentTime + delay;
    this.tone(t, 0.15, 'sine', 120, 48, 0.6 * gain);
    this.noiseHit(t, 1.0, 'bandpass', 3200, 1400, 0.45 * gain);
  }

  // A rocket bursting: sharp crack, then a rolling boom.
  explosion(pos) {
    if (!this.running) return;
    const { gain, delay } = this.place(pos, 150);
    const t = this.ctx.currentTime + delay;
    this.noiseHit(t, 0.12, 'highpass', 4000, 1200, 0.7 * gain);
    this.noiseHit(t, 1.5, 'lowpass', 2600, 90, 1.0 * gain);
    this.tone(t, 1.3, 'sine', 68, 24, 1.0 * gain);
  }

  // Grumbles the thundercloud charging up: a low rolling rumble.
  thunder(pos) {
    if (!this.running) return;
    const { gain, delay } = this.place(pos, 200);
    const t = this.ctx.currentTime + delay;
    this.noiseHit(t, 1.8, 'lowpass', 500, 60, 0.9 * gain);
    this.tone(t, 1.6, 'sine', 55, 30, 0.6 * gain);
  }

  // Its lightning zap: a sharp crack, a sizzle and a short boom.
  zap(pos) {
    if (!this.running) return;
    const { gain, delay } = this.place(pos, 150);
    const t = this.ctx.currentTime + delay;
    this.noiseHit(t, 0.08, 'highpass', 6000, 2000, 0.9 * gain);
    this.noiseHit(t, 0.5, 'bandpass', 3000, 600, 0.5 * gain);
    this.tone(t, 0.9, 'sine', 80, 28, 0.7 * gain);
  }

  // The dragon falling out of the sky: a yelp that leaps up and tails off, with a
  // rasp under it. pitch scales it so repeated yelps do not all sound the same.
  yelp(pos, pitch = 1) {
    if (!this.running) return;
    const { gain, delay } = this.place(pos, 60);
    const t = this.ctx.currentTime + delay;
    this.tone(t, 0.07, 'triangle', 520 * pitch, 1250 * pitch, 0.5 * gain);
    this.tone(t + 0.06, 0.3, 'triangle', 1250 * pitch, 420 * pitch, 0.5 * gain);
    this.tone(t + 0.06, 0.3, 'sawtooth', 625 * pitch, 210 * pitch, 0.12 * gain);
  }

  // A missile leaving the airship: a rising whoosh.
  whoosh(pos) {
    if (!this.running) return;
    const { gain, delay } = this.place(pos, 60);
    const t = this.ctx.currentTime + delay;
    this.noiseHit(t, 1.2, 'bandpass', 600, 2400, 0.6 * gain);
    this.tone(t, 0.25, 'sine', 90, 45, 0.4 * gain);
  }

  // A missile in flight: a short hiss, repeated while it flies, so it fades in as it nears.
  hiss(pos) {
    if (!this.running) return;
    const { gain, delay } = this.place(pos, 40);
    this.noiseHit(this.ctx.currentTime + delay, 0.6, 'bandpass', 3000, 2200, 0.35 * gain);
  }

  // The airship deflating: a long, wobbling, sagging raspberry.
  raspberry(pos) {
    if (!this.running) return;
    const ctx = this.ctx;
    const { gain, delay } = this.place(pos, 150);
    const t = ctx.currentTime + delay, duration = 2.8;
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(55, t + duration);
    const flutter = ctx.createOscillator();     // the lip flutter
    flutter.frequency.setValueAtTime(28, t);
    flutter.frequency.linearRampToValueAtTime(14, t + duration);
    const depth = ctx.createGain();
    depth.gain.value = 35;
    flutter.connect(depth).connect(o.frequency);
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 900;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.9 * gain, t);
    g.gain.setValueAtTime(0.9 * gain, t + 0.7 * duration);
    g.gain.exponentialRampToValueAtTime(0.001, t + duration);
    o.connect(filt).connect(g).connect(this.master);
    o.start(t);
    flutter.start(t);
    o.stop(t + duration + 0.05);
    flutter.stop(t + duration + 0.05);
    this.noiseHit(t, duration, 'bandpass', 700, 200, 0.25 * gain);
  }

  crash(pos) {
    if (!this.running) return;
    const { gain, delay } = this.place(pos, 60);
    const t = this.ctx.currentTime + delay;
    this.noiseHit(t, 1.6, 'lowpass', 3000, 120, 1.0 * gain);
    this.tone(t, 1.4, 'sine', 70, 25, 1.0 * gain);
  }
}
