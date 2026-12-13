// Fully synthesised audio (WebAudio). No samples.
//
//   voices ──> master (world bus) ──> low-health low-pass ──> duck ──┐
//   reverb send ──> convolver ──> master                             ├──> compressor ──> soft clip ──> out
//   player-internal voices (hurt, heartbeat, deathHit) ──> self ─────┘

// Gunshot recipes, same layering as the rifle 'shot' (whose numbers the rifle row mirrors):
//   crack [highpass Hz, dur, gain]            muzzle transient
//   body  [bandpass from, to, q, dur, gain]   blast, sweeping down
//   low   [lowpass from, to, dur, gain]       low rumble under the blast
//   thump [sine from, to, dur, gain]          pressure thump
//   send  [gain, bandpass from, to, q, dur]   burst fed to the open-field reverb
//   bore  [bandpass Hz, q, dur, gain]         optional wide-bore resonance
//   rumble                                    optional low-passed extra reverb feed
const GUNS = {
  rifle: { gain: 1.0, crack: [2200, 0.05, 1.5], body: [1100, 170, 0.8, 0.2, 1.7], low: [700, 90, 0.26, 1.2], thump: [125, 36, 0.15, 0.95], send: [0.55, 900, 240, 0.6, 0.22] },
  // 9 mm: short barrel, sharp pop, little low end, over quickly
  pistol: { gain: 0.95, crack: [2900, 0.034, 1.5], body: [1500, 400, 0.8, 0.12, 1.6], low: [1000, 200, 0.12, 0.9], thump: [180, 70, 0.08, 0.45], send: [0.4, 1400, 420, 0.6, 0.15] },
  // 12 gauge: wide bore, slower and far heavier push of gas, long boom
  shotgun: { gain: 1.0, crack: [1700, 0.05, 1.15], body: [760, 110, 0.7, 0.34, 2.0], low: [520, 58, 0.46, 2.2], thump: [94, 30, 0.28, 0.95], send: [0.8, 620, 150, 0.5, 0.36], bore: [310, 2.2, 0.28, 3.4], rumble: 0.6 },
};

// gunshot-type names for playAt: inverse-distance roll-off and propagation delay.
// First-person names played at a position become their heard-from-over-there versions.
const GUN_AT = new Map([
  ['shot', 'enemyShot'], ['pistolShot', 'enemyPistol'], ['shotgunShot', 'enemyShotgun'],
  ['enemyShot', 'enemyShot'], ['enemyPistol', 'enemyPistol'], ['enemyShotgun', 'enemyShotgun'],
]);
const GUN_REF = 8; // m: gunfire is at full level inside this radius, then falls as ref / distance
// inside the player's head: never spatialised, never muffled by low health
const SELF = new Set(['hurt', 'heartbeat', 'deathHit']);
// name -> [existing sound, volume scale]
const ALIAS = new Map([['hitConcrete', ['impact', 1]], ['stepNpc', ['step', 0.6]]]);
// sounds defined in other modules (destruction, ...): name -> (audio, vol, pan, dist, r) => void.
// Recipes build voices with audio._out / _noise / _tone exactly like the cases below.
const EXTRA_SOUNDS = new Map();
export function registerSound(name, fn) {
  EXTRA_SOUNDS.set(name, fn);
  if (!SOUND_NAMES.includes(name)) SOUND_NAMES.push(name);
}

export const SOUND_NAMES = [
  // rifle + shared
  'shot', 'dry', 'selector', 'reloadStart', 'magOut', 'magIn', 'boltRelease', 'casing', 'magDrop',
  // pistol
  'pistolShot', 'pistolSup', 'pistolSlide', 'pistolMagOut', 'pistolMagIn',
  // shotgun
  'shotgunShot', 'pump', 'pumpBack', 'pumpFwd', 'shellInsert', 'shellDrop',
  // handling
  'holster', 'draw',
  // gunfire from somewhere else, bullets going past
  'enemyShot', 'enemyPistol', 'enemyShotgun', 'whiz', 'ricochet',
  // bullet impacts
  'impact', 'hitConcrete', 'hitWood', 'hitMetal', 'hitSand',
  // bodies
  'flesh', 'headshot', 'bodyfall', 'limb', 'drip', 'spurt',
  // player
  'hurt', 'heartbeat', 'deathHit',
  // movement
  'step', 'stepNpc',
];

export class AudioSys {
  constructor() {
    this.ctx = null;
    this.listener = { x: 0, y: 0, z: 0, yaw: 0 };
    this.timeScale = 1;
    this._lowHealth = 0;
    this._lp = 0; // distance low-pass (Hz) for the voice being built, 0 = none
    this._dly = 0; // propagation delay (s) for the voice being built
    this._lastPan = null;
  }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 8;
    comp.ratio.value = 5;
    comp.attack.value = 0.002;
    comp.release.value = 0.16;
    const master = ctx.createGain();
    master.gain.value = 0.85;
    this.master = master;

    // low-health muffle on the world bus. A low-pass parked at Nyquist is an exact pass-through.
    const hlp = ctx.createBiquadFilter();
    hlp.type = 'lowpass';
    hlp.Q.value = -3; // dB at cutoff: Butterworth, no resonant bump
    hlp.frequency.value = ctx.sampleRate / 2;
    const hduck = ctx.createGain();
    master.connect(hlp);
    hlp.connect(hduck);
    hduck.connect(comp);
    this.hlp = hlp;
    this.hduck = hduck;

    // bus for sounds inside the player's own head: skips the muffle
    const self = ctx.createGain();
    self.gain.value = 0.85;
    self.connect(comp);
    this.self = self;

    // safety after the compressor: transparent below 0.8 of full scale, then bends over and never
    // exceeds 1.0, so whatever gets past the compressor when gunfire stacks up cannot hard-clip
    const limIn = ctx.createGain();
    limIn.gain.value = 0.25; // the shaper only looks at -1..1, this gives it +-4 of headroom
    const lim = ctx.createWaveShaper();
    const lc = new Float32Array(8193);
    for (let i = 0; i < 8193; i++) {
      const a = (i / 4096 - 1) * 4;
      const m = Math.abs(a);
      lc[i] = m <= 0.8 ? a : Math.sign(a) * (0.8 + 0.2 * Math.tanh((m - 0.8) / 0.2));
    }
    lim.curve = lc;
    comp.connect(limIn);
    limIn.connect(lim);
    lim.connect(ctx.destination);

    // white noise source buffer
    const len = ctx.sampleRate * 2;
    const nb = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = nb.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.noise = nb;

    // sparse crackle buffer: random sub-millisecond ticks (splinters, grit, falling debris)
    const cb = ctx.createBuffer(1, len, ctx.sampleRate);
    const c = cb.getChannelData(0);
    const tickP = 220 / ctx.sampleRate; // chance per sample: about 220 ticks a second
    let amp = 0, dec = 0;
    for (let i = 0; i < len; i++) {
      if (Math.random() < tickP) {
        amp = 0.3 + 0.7 * Math.random();
        dec = Math.exp(-1 / (ctx.sampleRate * (0.00008 + 0.0006 * Math.random())));
      }
      c[i] = (Math.random() * 2 - 1) * amp;
      amp *= dec;
    }
    this.crackle = cb;

    // open-field "slapback + tail" impulse response
    const irLen = Math.floor(ctx.sampleRate * 2.2);
    const ir = ctx.createBuffer(2, irLen, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const x = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < irLen; i++) {
        const t = i / ctx.sampleRate;
        const env = Math.exp(-t * 2.6) * (t < 0.012 ? t / 0.012 : 1);
        // sparse early reflections + diffuse tail, progressively darker
        let s = (Math.random() * 2 - 1) * env;
        if (Math.random() < 0.0016) s += (Math.random() * 2 - 1) * env * 5;
        const a = 0.08 + 0.55 * Math.exp(-t * 2.2);
        lp += (s - lp) * a;
        x[i] = lp;
      }
    }
    const verb = ctx.createConvolver();
    verb.buffer = ir;
    const verbGain = ctx.createGain();
    verbGain.gain.value = 0.9;
    verb.connect(verbGain);
    verbGain.connect(master);
    this.verb = verb;

    // soft-clip curve for the gunshot body
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) {
      const x = (i / 511.5 - 1) * 2.4;
      curve[i] = Math.tanh(x);
    }
    this.clip = curve;

    // wind bed
    const wind = ctx.createBufferSource();
    wind.buffer = nb;
    wind.loop = true;
    const wlp = ctx.createBiquadFilter();
    wlp.type = 'lowpass';
    wlp.frequency.value = 320;
    const wg = ctx.createGain();
    wg.gain.value = 0.035;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.13;
    const lfoG = ctx.createGain();
    lfoG.gain.value = 140;
    lfo.connect(lfoG);
    lfoG.connect(wlp.frequency);
    wind.connect(wlp);
    wlp.connect(wg);
    wg.connect(master);
    wind.start();
    lfo.start();

    if (this._lowHealth > 0) this._applyLowHealth(0.05);
  }

  setListener(pos, yaw) {
    this.listener.x = pos.x;
    this.listener.y = pos.y;
    this.listener.z = pos.z;
    this.listener.yaw = yaw;
  }

  // 0 = normal .. 1 = nearly dead. Muffles (low-pass) and ducks the world bus, approached smoothly.
  // Cheap to call every frame; safe before init().
  setLowHealth(amount) {
    let a = +amount;
    if (!(a > 0)) a = 0;
    else if (a > 1) a = 1;
    a = Math.round(a * 100) / 100;
    if (a === this._lowHealth) return;
    this._lowHealth = a;
    this._applyLowHealth(0.3);
  }

  _applyLowHealth(tc) {
    const ctx = this.ctx;
    if (!ctx || !this.hlp) return;
    const a = this._lowHealth;
    const now = ctx.currentTime;
    const nyq = ctx.sampleRate / 2;
    const e = Math.pow(a, 1.25);
    // 0.25 -> ~10 kHz, 0.5 -> ~4.3 kHz, 0.75 -> ~1.7 kHz, 1 -> 600 Hz
    const f = a <= 0 ? nyq : Math.min(nyq, 18000 * Math.pow(600 / 18000, e));
    const fp = this.hlp.frequency, gp = this.hduck.gain;
    fp.cancelScheduledValues(now);
    gp.cancelScheduledValues(now);
    fp.setTargetAtTime(f, now, tc);
    gp.setTargetAtTime(1 - 0.35 * e, now, tc);
    if (a <= 0) {
      // land exactly back on the pass-through setting
      fp.setValueAtTime(nyq, now + tc * 7);
      gp.setValueAtTime(1, now + tc * 7);
    }
  }

  // ---- building blocks ---------------------------------------------------------------------
  // voice output: gain -> [distance low-pass] -> [pan] -> bus
  _out(pan, gain, bus, spatial) {
    const ctx = this.ctx;
    const g = ctx.createGain();
    g.gain.value = gain;
    let last = g;
    this._lastPan = null;
    if (this._lp) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = this._lp;
      lp.Q.value = -3;
      last.connect(lp);
      last = lp;
    }
    if ((pan || spatial) && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      last.connect(p);
      last = p;
      this._lastPan = p;
    }
    last.connect(bus || this.master);
    return g;
  }

  // filtered noise burst with exponential decay.
  // floor: decay only to gain * floor by `dur` and then fade out (keeps long sweeps audible to their end)
  _noise(dest, { t = 0, dur = 0.1, gain = 1, type = 'lowpass', f = 1000, f2 = null, q = 0.7, attack = 0.001, rate = 1, buf = null, floor = 0 }) {
    const ctx = this.ctx;
    const t0 = ctx.currentTime + this._dly + t;
    const src = ctx.createBufferSource();
    src.buffer = buf || this.noise;
    src.loop = true;
    src.playbackRate.value = rate;
    const flt = ctx.createBiquadFilter();
    flt.type = type;
    flt.frequency.setValueAtTime(f, t0);
    if (f2) flt.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
    flt.Q.value = q;
    const g = ctx.createGain();
    let end = t0 + dur;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + attack);
    if (floor) {
      g.gain.exponentialRampToValueAtTime(gain * floor, end);
      end += 0.015;
      g.gain.linearRampToValueAtTime(0.0001, end);
    } else g.gain.exponentialRampToValueAtTime(0.0001, end);
    src.connect(flt);
    flt.connect(g);
    g.connect(dest);
    src.start(t0, Math.random() * 1.5);
    src.stop(end + 0.02);
    return g;
  }

  _tone(dest, { t = 0, dur = 0.1, gain = 1, f = 200, f2 = null, type = 'sine', attack = 0.001, floor = 0 }) {
    const ctx = this.ctx;
    const t0 = ctx.currentTime + this._dly + t;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f, t0);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
    const g = ctx.createGain();
    let end = t0 + dur;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + attack);
    if (floor) {
      g.gain.exponentialRampToValueAtTime(gain * floor, end);
      end += 0.015;
      g.gain.linearRampToValueAtTime(0.0001, end);
    } else g.gain.exponentialRampToValueAtTime(0.0001, end);
    o.connect(g);
    g.connect(dest);
    o.start(t0);
    o.stop(end + 0.02);
  }

  // distance low-pass: nothing inside ~10 m, 9 kHz at 30 m, 4.7 kHz at 60 m, 2.6 kHz at 100 m, 1.1 kHz at 200 m
  _distLp(d) {
    const f = 20000 / (1 + Math.pow(d / 26, 1.4));
    return f < 16000 ? Math.max(500, f) : 0;
  }

  // Layered gunshot from a GUNS recipe. fp = the player's own weapon; otherwise it is heard from
  // `dist` metres: the direct crack dies off first, the blast smears, and the tail takes over.
  _gun(p, vol, pan, dist, fp) {
    const ctx = this.ctx;
    const slow = this.timeScale < 0.6;
    const rate = slow ? 0.62 : 0.95 + Math.random() * 0.1;
    const near = fp ? 1 : 1 / (1 + (dist * dist) / 900); // 1 beside you, 0.5 at 30 m, 0.2 at 60 m, 0.06 at 120 m
    const far = 1 - near;
    const len = (slow ? 2 : 1) * (1 + 0.5 * far); // slow motion and multipath both stretch the blast
    const out = this._out(pan, p.gain * vol, null, !fp && dist > 0);
    const sh = ctx.createWaveShaper();
    sh.curve = this.clip;
    sh.connect(out);
    const [cf, cd, cg] = p.crack;
    const [bf, bf2, bq, bd, bg] = p.body;
    const [lf, lf2, ld, lg] = p.low;
    const [tf, tf2, td, tg] = p.thump;
    const [sg, sf, sf2, sq, sd] = p.send;
    // muzzle crack
    if (near > 0.1) this._noise(sh, { dur: cd, gain: cg * (0.15 + 0.85 * near), type: 'highpass', f: cf, rate });
    // muzzle blast body
    this._noise(sh, { dur: bd * len, gain: bg, type: 'bandpass', f: bf * rate, f2: bf2, q: bq, rate });
    this._noise(sh, { dur: ld * len, gain: lg, type: 'lowpass', f: lf, f2: lf2, rate });
    if (p.bore) this._noise(sh, { dur: p.bore[2] * len, gain: p.bore[3], type: 'bandpass', f: p.bore[0], q: p.bore[1], rate });
    // pressure thump: felt in the chest up close, only a dull thud from over there
    this._tone(out, { dur: td * len, gain: tg * (fp ? 1 : 0.35 + 0.35 * near), f: tf * rate, f2: tf2 });
    // tail into the open-field reverb: its share grows with distance and it gets darker
    const send = ctx.createGain();
    send.gain.value = sg * vol * (fp ? 1 : Math.min(3.2, 1.3 + dist / 24));
    send.connect(this.verb);
    const dk = 0.55 + 0.45 * near;
    this._noise(send, { dur: sd * len, gain: 1.0, type: 'bandpass', f: sf * dk, f2: sf2 * dk, q: sq, rate });
    if (p.rumble) this._noise(send, { dur: 0.4 * len, gain: p.rumble, type: 'lowpass', f: 420, f2: 110, rate });
    // far away: a late, dull slap back off the terrain
    if (far > 0.3) this._noise(out, { t: 0.11 + Math.random() * 0.13, dur: 0.3 * len, gain: far, type: 'lowpass', f: 900, f2: 220, attack: 0.02 });
    return out;
  }

  // shotgun fore-end pulled back: action bars scrape, bolt hits the rear of the receiver (clack at t + 0.07)
  _pumpBack(out, t, k) {
    this._noise(out, { t, dur: 0.1, gain: 0.3, type: 'bandpass', f: 2100 * k, f2: 1200 * k, q: 1.3, attack: 0.035 });
    const c = t + 0.07;
    this._noise(out, { t: c, dur: 0.03, gain: 0.8, type: 'highpass', f: 2000 });
    this._noise(out, { t: c, dur: 0.055, gain: 0.9, type: 'bandpass', f: 2500 * k, q: 3.5 });
    this._noise(out, { t: c, dur: 0.13, gain: 0.5, type: 'bandpass', f: 4400 * k, q: 11 }); // steel ring
    // hollow magazine tube and receiver
    this._noise(out, { t: c, dur: 0.12, gain: 3.0, type: 'bandpass', f: 640 * k, q: 6 });
    this._tone(out, { t: c, dur: 0.09, gain: 0.3, f: 640 * k, f2: 590 * k, type: 'triangle' });
    this._tone(out, { t: c, dur: 0.06, gain: 0.3, f: 170, f2: 95 });
  }

  // fore-end shoved forward: scrape rising, bolt locks into the barrel (clack at t + 0.06), a bit heavier
  _pumpFwd(out, t, k) {
    this._noise(out, { t, dur: 0.09, gain: 0.3, type: 'bandpass', f: 1200 * k, f2: 2000 * k, q: 1.3, attack: 0.03 });
    const c = t + 0.06;
    this._noise(out, { t: c, dur: 0.035, gain: 1.0, type: 'highpass', f: 1800 });
    this._noise(out, { t: c, dur: 0.055, gain: 0.9, type: 'bandpass', f: 3100 * k, q: 3.5 });
    this._noise(out, { t: c, dur: 0.15, gain: 0.5, type: 'bandpass', f: 5200 * k, q: 11 });
    this._noise(out, { t: c, dur: 0.14, gain: 3.0, type: 'bandpass', f: 520 * k, q: 6 });
    this._tone(out, { t: c, dur: 0.1, gain: 0.3, f: 520 * k, f2: 480 * k, type: 'triangle' });
    this._tone(out, { t: c, dur: 0.07, gain: 0.4, f: 185, f2: 95 });
  }

  // cloth / webbing: a few overlapping swishes instead of one smooth burst
  _rustle(out, t, dur, f, f2, gain) {
    for (let i = 0; i < 3; i++) {
      const d = dur * (0.5 + Math.random() * 0.3);
      const k = 0.85 + Math.random() * 0.3;
      this._noise(out, { t: t + (i / 3) * dur * 0.55 + Math.random() * 0.02, dur: d, gain: gain * (0.6 + Math.random() * 0.5), type: 'bandpass', f: f * k, f2: f2 * k, q: 0.8, attack: d * 0.2 });
    }
  }

  // ---- public ------------------------------------------------------------------------------
  playAt(name, pos, vol = 1) {
    if (!this.ctx || !pos) return;
    const L = this.listener;
    const dx = pos.x - L.x, dy = pos.y - L.y, dz = pos.z - L.z;
    const dist = Math.hypot(dx, dy, dz);
    if (!(dist >= 0)) return;
    // right vector for yaw: (cos, 0, -sin)
    const pan = dist > 0.01 ? Math.max(-1, Math.min(1, ((dx * Math.cos(L.yaw) - dz * Math.sin(L.yaw)) / dist) * 0.85)) : 0;
    if (SELF.has(name)) {
      // the position (say, the shooter's) only gives the side it came from
      this._emit(name, vol, pan, 0, 0, 0);
      return;
    }
    const gun = GUN_AT.get(name);
    let att, dly = 0;
    if (gun) {
      // gunfire carries: plain inverse distance beyond the reference radius, and it arrives late
      name = gun;
      att = GUN_REF / Math.max(GUN_REF, dist);
      dly = Math.min(0.25, dist / (343 * Math.max(0.3, this.timeScale)));
    } else att = 1 / (1 + dist * 0.16 + dist * dist * 0.012);
    this._emit(name, vol * att, pan, dist, this._distLp(dist), dly);
  }

  // dist (optional, metres) only shapes the tone: distance low-pass and, for enemy gunfire, the crack / tail
  // balance. It does not attenuate; playAt does that.
  play(name, vol = 1, pan = 0, dist = 0) {
    this._emit(name, vol, pan, dist, dist > 0 ? this._distLp(dist) : 0, 0);
  }

  _emit(name, vol, pan, dist, lp, dly) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const al = ALIAS.get(name);
    if (al) {
      name = al[0];
      vol *= al[1];
    }
    this._lp = lp;
    this._dly = dly;
    const r = (a, b) => a + Math.random() * (b - a);
    switch (name) {
      case 'shot': {
        const out = this._out(0, 1.0 * vol);
        const sh = ctx.createWaveShaper();
        sh.curve = this.clip;
        sh.connect(out);
        const slow = this.timeScale < 0.6;
        const rate = slow ? 0.62 : r(0.95, 1.05);
        // supersonic crack
        this._noise(sh, { dur: 0.05, gain: 1.5, type: 'highpass', f: 2200, rate });
        // muzzle blast body
        this._noise(sh, { dur: slow ? 0.42 : 0.2, gain: 1.7, type: 'bandpass', f: 1100 * rate, f2: 170, q: 0.8, rate });
        this._noise(sh, { dur: slow ? 0.5 : 0.26, gain: 1.2, type: 'lowpass', f: 700, f2: 90, rate });
        // chest thump
        this._tone(out, { dur: slow ? 0.3 : 0.15, gain: 0.95, f: 125 * rate, f2: 36 });
        // action cycling
        this._noise(out, { t: 0.028, dur: 0.03, gain: 0.16, type: 'bandpass', f: 3400, q: 5 });
        this._noise(out, { t: 0.06, dur: 0.025, gain: 0.1, type: 'bandpass', f: 2500, q: 6 });
        // tail into the open-field reverb
        const send = ctx.createGain();
        send.gain.value = 0.55 * vol;
        send.connect(this.verb);
        this._noise(send, { dur: 0.22, gain: 1.0, type: 'bandpass', f: 900, f2: 240, q: 0.6, rate });
        break;
      }
      case 'dry': {
        const out = this._out(0, 0.5 * vol);
        this._noise(out, { dur: 0.018, gain: 0.5, type: 'bandpass', f: 4200, q: 4 });
        this._tone(out, { dur: 0.03, gain: 0.12, f: 1900, f2: 1500, type: 'triangle' });
        break;
      }
      case 'selector': {
        const out = this._out(0, 0.4 * vol);
        this._noise(out, { dur: 0.012, gain: 0.5, type: 'bandpass', f: 5200, q: 5 });
        this._noise(out, { t: 0.03, dur: 0.012, gain: 0.3, type: 'bandpass', f: 3800, q: 5 });
        break;
      }
      case 'reloadStart': {
        const out = this._out(0, 0.22 * vol);
        // sling / cloth rustle
        this._noise(out, { dur: 0.28, gain: 0.35, type: 'bandpass', f: 1500, f2: 700, q: 0.8, attack: 0.08 });
        break;
      }
      case 'magOut': {
        const out = this._out(-0.1, 0.6 * vol);
        this._noise(out, { dur: 0.022, gain: 0.8, type: 'bandpass', f: 2800, q: 4 });
        this._noise(out, { t: 0.02, dur: 0.11, gain: 0.3, type: 'bandpass', f: 1300, f2: 800, q: 1.4, attack: 0.02 });
        this._tone(out, { t: 0.0, dur: 0.05, gain: 0.12, f: 240, f2: 150 });
        break;
      }
      case 'magIn': {
        const out = this._out(-0.1, 0.75 * vol);
        this._noise(out, { dur: 0.09, gain: 0.25, type: 'bandpass', f: 1100, f2: 1700, q: 1.2, attack: 0.03 });
        this._noise(out, { t: 0.085, dur: 0.03, gain: 0.95, type: 'bandpass', f: 2300, q: 3 });
        this._tone(out, { t: 0.085, dur: 0.07, gain: 0.35, f: 210, f2: 120 });
        this._noise(out, { t: 0.125, dur: 0.02, gain: 0.35, type: 'highpass', f: 3500 });
        break;
      }
      case 'boltRelease': {
        const out = this._out(0, 0.8 * vol);
        this._noise(out, { dur: 0.02, gain: 0.5, type: 'bandpass', f: 3000, q: 3 });
        this._noise(out, { t: 0.035, dur: 0.045, gain: 1.1, type: 'highpass', f: 1600 });
        this._noise(out, { t: 0.035, dur: 0.16, gain: 0.35, type: 'bandpass', f: 2900, q: 9 });
        this._tone(out, { t: 0.035, dur: 0.07, gain: 0.4, f: 190, f2: 100 });
        break;
      }
      case 'casing': {
        const out = this._out(pan, 0.16 * vol);
        const f = r(3600, 5200);
        this._tone(out, { dur: r(0.06, 0.14), gain: 0.5, f, f2: f * 0.985 });
        this._tone(out, { dur: r(0.04, 0.09), gain: 0.3, f: f * 1.51 });
        this._tone(out, { dur: 0.05, gain: 0.2, f: f * 2.27 });
        this._noise(out, { dur: 0.012, gain: 0.25, type: 'highpass', f: 5000 });
        break;
      }
      case 'magDrop': {
        const out = this._out(pan, 0.5 * vol);
        this._noise(out, { dur: 0.05, gain: 0.8, type: 'bandpass', f: 950, q: 2 });
        this._tone(out, { dur: 0.06, gain: 0.3, f: 300, f2: 170 });
        this._noise(out, { t: 0.05, dur: 0.03, gain: 0.25, type: 'bandpass', f: 1700, q: 2 });
        break;
      }
      case 'flesh': {
        const out = this._out(pan, 0.95 * vol);
        this._noise(out, { dur: 0.075, gain: 1.0, type: 'lowpass', f: 950, f2: 260 });
        this._tone(out, { dur: 0.1, gain: 0.7, f: 150, f2: 62 });
        // wet component
        this._noise(out, { t: 0.012, dur: 0.06, gain: 0.45, type: 'bandpass', f: r(1500, 2300), q: 2.2 });
        this._noise(out, { t: 0.03, dur: 0.09, gain: 0.2, type: 'bandpass', f: r(600, 900), f2: 380, q: 3 });
        break;
      }
      case 'headshot': {
        const out = this._out(pan, 1.0 * vol);
        this._noise(out, { dur: 0.05, gain: 1.0, type: 'bandpass', f: 1900, q: 1.5 });
        this._tone(out, { dur: 0.09, gain: 0.7, f: 320, f2: 110, type: 'triangle' });
        this._noise(out, { t: 0.015, dur: 0.12, gain: 0.5, type: 'bandpass', f: 800, f2: 300, q: 2.5 });
        break;
      }
      case 'bodyfall': {
        const out = this._out(pan, 0.9 * vol);
        this._tone(out, { dur: 0.22, gain: 0.9, f: 82, f2: 34 });
        this._noise(out, { dur: 0.16, gain: 0.8, type: 'lowpass', f: 420, f2: 110 });
        this._noise(out, { t: 0.01, dur: 0.1, gain: 0.22, type: 'bandpass', f: 1400, q: 0.9 }); // gear rattle
        break;
      }
      case 'limb': {
        const out = this._out(pan, 0.5 * vol);
        this._tone(out, { dur: 0.1, gain: 0.5, f: 120, f2: 55 });
        this._noise(out, { dur: 0.07, gain: 0.5, type: 'lowpass', f: 600, f2: 200 });
        break;
      }
      case 'impact': {
        const out = this._out(pan, 0.7 * vol);
        this._noise(out, { dur: 0.06, gain: 1.0, type: 'bandpass', f: 2600, q: 1.2 });
        this._noise(out, { dur: 0.12, gain: 0.5, type: 'lowpass', f: 800, f2: 200 });
        if (Math.random() < 0.3) {
          const f = r(2600, 4200);
          this._tone(out, { t: 0.01, dur: r(0.2, 0.45), gain: 0.12, f, f2: f * r(0.35, 0.6), type: 'triangle' });
        }
        break;
      }
      case 'step': {
        const out = this._out(pan, 0.2 * vol);
        this._noise(out, { dur: 0.06, gain: 0.7, type: 'lowpass', f: r(500, 800), f2: 200 });
        this._noise(out, { dur: 0.016, gain: 0.25, type: 'bandpass', f: r(1800, 2600), q: 1.5 });
        break;
      }
      case 'drip': {
        const out = this._out(pan, 0.25 * vol);
        this._noise(out, { dur: 0.03, gain: 0.5, type: 'bandpass', f: r(1200, 2200), q: 3 });
        break;
      }
      case 'spurt': {
        const out = this._out(pan, 0.3 * vol);
        this._noise(out, { dur: 0.16, gain: 0.5, type: 'bandpass', f: r(1300, 1900), f2: 700, q: 1.8, attack: 0.02 });
        break;
      }

      // ---- pistol --------------------------------------------------------------------------
      case 'pistolShot': {
        const out = this._gun(GUNS.pistol, vol, 0, 0, true);
        const L = this.timeScale < 0.6 ? 2 : 1;
        // slide slams against its stop ...
        this._noise(out, { t: 0.024 * L, dur: 0.028, gain: 0.5, type: 'bandpass', f: 3900, q: 5 });
        this._noise(out, { t: 0.024 * L, dur: 0.05, gain: 0.5, type: 'bandpass', f: 6100, q: 9 });
        // ... and snaps back into battery
        this._noise(out, { t: 0.06 * L, dur: 0.03, gain: 0.45, type: 'bandpass', f: 3000, q: 5 });
        this._noise(out, { t: 0.06 * L, dur: 0.012, gain: 0.14, type: 'highpass', f: 4500 });
        this._tone(out, { t: 0.06 * L, dur: 0.035, gain: 0.07, f: 420, f2: 300 });
        break;
      }
      case 'pistolSup': {
        // suppressed: the report is a dull thump and a hiss of gas; the action is the sharp part
        const out = this._out(pan, 0.8 * vol);
        const L = this.timeScale < 0.6 ? 2 : 1;
        this._noise(out, { dur: 0.045, gain: 1.0, type: 'lowpass', f: 1700, f2: 500 });
        this._noise(out, { dur: 0.13, gain: 0.3, type: 'bandpass', f: 2800, f2: 1300, q: 0.7, attack: 0.004 });
        this._tone(out, { dur: 0.06, gain: 0.55, f: 190, f2: 75 });
        this._noise(out, { t: 0.022 * L, dur: 0.026, gain: 0.42, type: 'bandpass', f: 3900, q: 5 });
        this._noise(out, { t: 0.022 * L, dur: 0.045, gain: 0.36, type: 'bandpass', f: 6100, q: 9 });
        this._noise(out, { t: 0.058 * L, dur: 0.03, gain: 0.4, type: 'bandpass', f: 3000, q: 5 });
        this._tone(out, { t: 0.058 * L, dur: 0.035, gain: 0.07, f: 420, f2: 300 });
        break;
      }
      case 'pistolSlide': {
        const out = this._out(pan, 0.65 * vol);
        // slide stop / grip, short run forward on the spring, slam into battery
        this._noise(out, { dur: 0.016, gain: 0.45, type: 'bandpass', f: 3800, q: 4 });
        this._noise(out, { t: 0.014, dur: 0.045, gain: 0.22, type: 'bandpass', f: 2200, f2: 3300, q: 1.5, attack: 0.015 });
        this._noise(out, { t: 0.05, dur: 0.035, gain: 0.9, type: 'highpass', f: 2400 });
        this._noise(out, { t: 0.05, dur: 0.09, gain: 0.45, type: 'bandpass', f: 4100, q: 9 });
        this._noise(out, { t: 0.05, dur: 0.06, gain: 0.3, type: 'bandpass', f: 6300, q: 10 });
        this._tone(out, { t: 0.05, dur: 0.05, gain: 0.22, f: 270, f2: 150 });
        break;
      }
      case 'pistolMagOut': {
        const out = this._out(pan || -0.1, 0.5 * vol);
        this._noise(out, { dur: 0.018, gain: 0.7, type: 'bandpass', f: 3400, q: 4 });
        this._noise(out, { t: 0.015, dur: 0.08, gain: 0.25, type: 'bandpass', f: 1700, f2: 1100, q: 1.4, attack: 0.015 });
        this._tone(out, { dur: 0.04, gain: 0.08, f: 320, f2: 210 });
        break;
      }
      case 'pistolMagIn': {
        const out = this._out(pan || -0.1, 0.62 * vol);
        this._noise(out, { dur: 0.06, gain: 0.22, type: 'bandpass', f: 1500, f2: 2300, q: 1.2, attack: 0.02 });
        this._noise(out, { t: 0.058, dur: 0.025, gain: 0.85, type: 'bandpass', f: 3000, q: 3.5 });
        this._tone(out, { t: 0.058, dur: 0.05, gain: 0.25, f: 280, f2: 170 });
        this._noise(out, { t: 0.086, dur: 0.015, gain: 0.25, type: 'highpass', f: 4200 });
        break;
      }

      // ---- shotgun -------------------------------------------------------------------------
      case 'shotgunShot': {
        this._gun(GUNS.shotgun, vol, 0, 0, true);
        break;
      }
      case 'pumpBack': {
        this._pumpBack(this._out(pan, 0.8 * vol), 0, r(0.96, 1.04));
        break;
      }
      case 'pumpFwd': {
        this._pumpFwd(this._out(pan, 0.8 * vol), 0, r(0.96, 1.04));
        break;
      }
      case 'pump': {
        // the two clacks land at 0.07 s and 0.32 s
        const out = this._out(pan, 0.8 * vol);
        const k = r(0.96, 1.04);
        this._pumpBack(out, 0, k);
        this._pumpFwd(out, 0.26, k);
        break;
      }
      case 'shellInsert': {
        const out = this._out(pan, 0.55 * vol);
        const k = r(0.94, 1.07);
        // hull slides past the lifter
        this._noise(out, { dur: 0.075, gain: 0.3, type: 'bandpass', f: 950 * k, f2: 1500 * k, q: 1.0, attack: 0.03 });
        // thunk into the hollow magazine tube
        const c = 0.055;
        this._noise(out, { t: c, dur: 0.07, gain: 1.6, type: 'bandpass', f: 470 * k, q: 3.5 });
        this._tone(out, { t: c, dur: 0.05, gain: 0.2, f: 310 * k, f2: 220 * k, type: 'triangle' });
        // shell latch snaps over the rim
        this._noise(out, { t: c + 0.012, dur: 0.03, gain: 0.85, type: 'bandpass', f: 3700 * k, q: 4.5 });
        this._noise(out, { t: c + 0.012, dur: 0.01, gain: 0.3, type: 'highpass', f: 5200 });
        // magazine spring takes the load
        this._noise(out, { t: c + 0.015, dur: 0.14, gain: 1.0, type: 'bandpass', f: 2500 * k, f2: 1500 * k, q: 14, attack: 0.004 });
        break;
      }
      case 'shellDrop': {
        // one bounce of an empty plastic hull (call per bounce, like 'casing')
        const out = this._out(pan, 0.2 * vol);
        const f = r(850, 1350);
        // hollow plastic tube: low, heavily damped
        this._noise(out, { dur: 0.06, gain: 2.2, type: 'bandpass', f, q: 7 });
        this._tone(out, { dur: r(0.03, 0.055), gain: 0.45, f, f2: f * 0.9, type: 'triangle' });
        this._tone(out, { dur: 0.03, gain: 0.15, f: f * 1.62 });
        this._noise(out, { dur: 0.04, gain: 0.6, type: 'lowpass', f: 600, f2: 250 });
        // it tips over and the other end taps down
        this._noise(out, { t: r(0.04, 0.075), dur: 0.035, gain: 0.9, type: 'bandpass', f: f * 1.18, q: 6 });
        // sometimes the brass head is what lands
        if (Math.random() < 0.4) {
          this._tone(out, { dur: 0.035, gain: 0.14, f: r(2600, 3400) });
          this._noise(out, { dur: 0.008, gain: 0.15, type: 'highpass', f: 4000 });
        }
        break;
      }

      // ---- handling ------------------------------------------------------------------------
      case 'draw': {
        const out = this._out(pan, 0.3 * vol);
        this._rustle(out, 0, 0.22, 900, 2200, 0.35);
        this._noise(out, { t: 0.05, dur: 0.05, gain: 0.15, type: 'bandpass', f: 1400, q: 2 }); // gear shifting
        // retention snap letting go
        this._noise(out, { t: 0.13, dur: 0.018, gain: 0.4, type: 'bandpass', f: 2600, q: 3 });
        this._tone(out, { t: 0.13, dur: 0.03, gain: 0.08, f: 260, f2: 180 });
        break;
      }
      case 'holster': {
        const out = this._out(pan, 0.25 * vol);
        this._rustle(out, 0, 0.26, 2000, 800, 0.35);
        // weapon seats: softer, lower click with a little body
        this._noise(out, { t: 0.17, dur: 0.022, gain: 0.4, type: 'bandpass', f: 1900, q: 3 });
        this._tone(out, { t: 0.17, dur: 0.05, gain: 0.2, f: 180, f2: 110 });
        break;
      }

      // ---- gunfire from somewhere else -----------------------------------------------------
      case 'enemyShot': {
        this._gun(GUNS.rifle, vol, pan, dist, false);
        break;
      }
      case 'enemyPistol': {
        this._gun(GUNS.pistol, vol, pan, dist, false);
        break;
      }
      case 'enemyShotgun': {
        this._gun(GUNS.shotgun, vol, pan, dist, false);
        break;
      }
      case 'whiz': {
        // the round goes past: starts on one side, ends on the other
        const side = (pan ? Math.sign(pan) : Math.random() < 0.5 ? -1 : 1) * Math.max(0.5, Math.abs(pan));
        const out = this._out(side, 0.6 * vol, null, true);
        const p = this._lastPan;
        if (p) {
          const t0 = ctx.currentTime + this._dly;
          p.pan.setValueAtTime(side, t0);
          p.pan.linearRampToValueAtTime(-side * 0.8, t0 + 0.17);
        }
        // shock wave: a very short snap
        this._noise(out, { dur: 0.016, gain: 1.4, type: 'highpass', f: 3500 });
        this._noise(out, { dur: 0.035, gain: 0.7, type: 'bandpass', f: 1900, q: 0.9 });
        // doppler: a band of hiss falling fast in pitch, plus a thinner partial above it
        const f = r(5500, 7200), f2 = r(700, 1000);
        this._noise(out, { t: 0.006, dur: 0.17, gain: 1.3, type: 'bandpass', f, f2, q: 4.5, attack: 0.01, floor: 0.04 });
        this._noise(out, { t: 0.006, dur: 0.14, gain: 0.7, type: 'bandpass', f: f * 1.6, f2: f2 * 1.6, q: 7, attack: 0.01, floor: 0.04 });
        this._noise(out, { t: 0.01, dur: 0.12, gain: 0.12, type: 'highpass', f: 5000, attack: 0.02 });
        break;
      }
      case 'ricochet': {
        const out = this._out(pan, 0.6 * vol);
        const t0 = ctx.currentTime + this._dly;
        const f = r(1700, 3800), dur = r(0.35, 0.7), fall = r(0.3, 0.55);
        // strike
        this._noise(out, { dur: 0.025, gain: 0.7, type: 'bandpass', f: 3400, q: 1.2 });
        // deformed bullet tumbling away: falling whine, fluttering as it spins
        const o = ctx.createOscillator();
        o.type = 'triangle';
        o.frequency.setValueAtTime(f, t0);
        o.frequency.exponentialRampToValueAtTime(f * fall, t0 + dur);
        const lfo = ctx.createOscillator();
        lfo.frequency.setValueAtTime(r(40, 85), t0);
        lfo.frequency.exponentialRampToValueAtTime(r(18, 30), t0 + dur);
        const wob = ctx.createGain();
        wob.gain.value = r(20, 50); // cents
        lfo.connect(wob);
        wob.connect(o.detune);
        const trem = ctx.createGain();
        trem.gain.value = 0.7;
        const td = ctx.createGain();
        td.gain.value = 0.3;
        lfo.connect(td);
        td.connect(trem.gain);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(0.2, t0 + 0.012);
        g.gain.exponentialRampToValueAtTime(0.012, t0 + dur); // still there at the bottom of the fall
        g.gain.linearRampToValueAtTime(0.0001, t0 + dur + 0.02);
        o.connect(trem);
        trem.connect(g);
        g.connect(out);
        o.start(t0);
        lfo.start(t0);
        o.stop(t0 + dur + 0.04);
        lfo.stop(t0 + dur + 0.04);
        // upper partial and a breathy band riding the same fall
        this._tone(out, { t: 0.004, dur: dur * 0.7, gain: 0.07, f: f * 1.5, f2: f * 1.5 * Math.pow(fall, 0.7), attack: 0.01, floor: 0.05 });
        this._noise(out, { t: 0.004, dur, gain: 1.1, type: 'bandpass', f, f2: f * fall, q: 14, attack: 0.012, floor: 0.06 });
        break;
      }

      // ---- bullet impacts ('hitConcrete' is 'impact') --------------------------------------
      case 'hitWood': {
        const out = this._out(pan, 0.6 * vol);
        // dull knock: wood rings low and dies at once
        this._tone(out, { dur: 0.075, gain: 0.45, f: r(210, 290), f2: r(150, 180) });
        this._tone(out, { dur: 0.04, gain: 0.3, f: r(480, 640), type: 'triangle' });
        this._noise(out, { dur: 0.05, gain: 1.8, type: 'bandpass', f: r(750, 950), q: 2.5 });
        this._noise(out, { dur: 0.085, gain: 0.8, type: 'lowpass', f: 520, f2: 180 });
        this._noise(out, { dur: 0.008, gain: 0.35, type: 'highpass', f: 3000 });
        // splinters
        this._noise(out, { t: 0.006, dur: 0.18, gain: 1.3, type: 'bandpass', f: r(2600, 3600), q: 0.8, attack: 0.004, buf: this.crackle });
        break;
      }
      case 'hitMetal': {
        const out = this._out(pan, 0.34 * vol);
        const f = r(540, 880);
        // sharp clank
        this._noise(out, { dur: 0.02, gain: 1.3, type: 'highpass', f: 2600 });
        this._noise(out, { dur: 0.06, gain: 1.3, type: 'bandpass', f: r(4200, 5600), q: 3 });
        // inharmonic plate modes: each a touch detuned per hit, the upper ones die first, a slight pitch sag
        const modes = [[1, 0.26, 0.9], [1.58, 0.3, 0.75], [2.19, 0.28, 0.6], [2.92, 0.24, 0.45], [3.71, 0.2, 0.35], [5.13, 0.15, 0.25]];
        for (const [k, g, d] of modes) {
          const fk = f * k * r(0.985, 1.015);
          this._tone(out, { dur: d * r(0.8, 1.2), gain: g, f: fk * 1.012, f2: fk });
        }
        // near-degenerate partner of the fundamental: slow beating
        this._tone(out, { dur: 0.8, gain: 0.13, f: f * 1.009 });
        // hollow body under the shell
        this._tone(out, { dur: 0.12, gain: 0.25, f: f * 0.5, f2: f * 0.44 });
        break;
      }
      case 'hitSand': {
        const out = this._out(pan, 0.7 * vol);
        // soft thud: the round buries itself
        this._noise(out, { dur: 0.1, gain: 1.1, type: 'lowpass', f: r(380, 520), f2: 110 });
        this._tone(out, { dur: 0.09, gain: 0.4, f: 150, f2: 60 });
        // spray: hiss blooming just after the thud, then grit raining back down
        this._noise(out, { t: 0.004, dur: 0.24, gain: 0.16, type: 'highpass', f: 3800, attack: 0.022 });
        this._noise(out, { t: 0.03, dur: 0.3, gain: 0.6, type: 'highpass', f: 2500, attack: 0.03, buf: this.crackle });
        break;
      }

      // ---- player --------------------------------------------------------------------------
      case 'hurt': {
        // pan leans the thump toward the side the hit came from
        const out = this._out(pan * 0.6, 0.9 * vol, this.self);
        // dull body thump
        this._noise(out, { dur: 0.13, gain: 1.0, type: 'lowpass', f: 750, f2: 150 });
        this._noise(out, { dur: 0.04, gain: 0.5, type: 'bandpass', f: r(1000, 1400), q: 1.2 });
        this._tone(out, { dur: 0.2, gain: 0.85, f: 140, f2: 45 });
        // brief ring in the ears: two close tones beating
        const f = r(3900, 4700);
        this._tone(out, { t: 0.015, dur: 0.75, gain: 0.07, f, attack: 0.03 });
        this._tone(out, { t: 0.015, dur: 0.75, gain: 0.04, f: f + r(6, 14), attack: 0.03 });
        break;
      }
      case 'heartbeat': {
        const out = this._out(0, 0.4 * vol, this.self);
        // S1 "lub": longer and lower. The upper partials keep it audible on speakers with no real bass.
        this._tone(out, { dur: 0.26, gain: 0.7, f: 78, f2: 46, attack: 0.01 });
        this._tone(out, { dur: 0.16, gain: 0.5, f: 190, f2: 115, attack: 0.008 });
        this._noise(out, { dur: 0.12, gain: 1.4, type: 'lowpass', f: 340, f2: 110, attack: 0.006 });
        // S2 "dub": shorter, a little higher
        const d = 0.29;
        this._tone(out, { t: d, dur: 0.18, gain: 0.5, f: 98, f2: 58, attack: 0.008 });
        this._tone(out, { t: d, dur: 0.11, gain: 0.4, f: 235, f2: 140, attack: 0.006 });
        this._noise(out, { t: d, dur: 0.08, gain: 1.0, type: 'lowpass', f: 420, f2: 140, attack: 0.005 });
        break;
      }
      default: {
        const fn = EXTRA_SOUNDS.get(name);
        if (fn) fn(this, vol, pan, dist, r);
        break;
      }
      case 'deathHit': {
        const out = this._out(pan * 0.6, 1.0 * vol, this.self);
        const sh = ctx.createWaveShaper();
        sh.curve = this.clip;
        sh.connect(out);
        // heavy hit
        this._noise(sh, { dur: 0.3, gain: 1.2, type: 'lowpass', f: 800, f2: 90 });
        this._noise(sh, { dur: 0.05, gain: 1.0, type: 'bandpass', f: 1200, q: 1.1 });
        this._tone(out, { dur: 0.5, gain: 0.9, f: 110, f2: 30 });
        this._tone(out, { dur: 0.22, gain: 0.4, f: 240, f2: 70, type: 'triangle' });
        // the world dropping away
        this._noise(out, { t: 0.04, dur: 1.1, gain: 0.5, type: 'lowpass', f: 1400, f2: 90, attack: 0.08, floor: 0.02 });
        // ears ringing, longer
        const f = r(3300, 3900);
        this._tone(out, { t: 0.02, dur: 2.2, gain: 0.085, f, attack: 0.05 });
        this._tone(out, { t: 0.02, dur: 2.2, gain: 0.05, f: f + r(5, 11), attack: 0.05 });
        break;
      }
    }
  }
}
