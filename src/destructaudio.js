// Synthesised sounds for breaking things. Registered into AudioSys through registerSound, so they
// play with audio.playAt(name, pos, vol) like every other sound (distance roll-off, low-pass, pan).
import { registerSound } from './audio.js';

let done = false;
export function registerDestructionSounds() {
  if (done) return;
  done = true;

  // a scatter of short bright ticks: shards landing, grit
  const tinkles = (a, out, n, t0, spread, f0, f1, gain) => {
    for (let i = 0; i < n; i++) {
      const t = t0 + Math.pow(Math.random(), 1.6) * spread;
      const f = f0 + Math.random() * (f1 - f0);
      a._tone(out, { t, dur: 0.03 + Math.random() * 0.09, gain: gain * (0.4 + Math.random() * 0.6), f, f2: f * (0.97 + Math.random() * 0.02), type: 'sine' });
      if (Math.random() < 0.5) a._noise(out, { t, dur: 0.012, gain: gain * 1.2, type: 'highpass', f: 5000 });
    }
  };

  // glass pane / bottle shattering
  registerSound('glassBreak', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.75 * vol);
    a._noise(out, { dur: 0.05, gain: 1.6, type: 'highpass', f: 3200 });
    a._noise(out, { dur: 0.18, gain: 1.2, type: 'bandpass', f: r(4200, 5600), q: 1.1 });
    a._noise(out, { dur: 0.09, gain: 0.7, type: 'lowpass', f: 900, f2: 300 });
    a._noise(out, { t: 0.01, dur: 0.55, gain: 1.2, type: 'highpass', f: 3500, buf: a.crackle, attack: 0.01 });
    tinkles(a, out, 14, 0.02, 0.5, 3200, 7800, 0.12);
    // second wave: shards raining on the floor
    a._noise(out, { t: 0.28, dur: 0.6, gain: 0.9, type: 'bandpass', f: 5200, q: 0.9, buf: a.crackle, attack: 0.05 });
    tinkles(a, out, 12, 0.3, 0.7, 2800, 7000, 0.08);
  });
  // small glass: a bottle, a glass, a bulb
  registerSound('glassSmall', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.6 * vol);
    a._noise(out, { dur: 0.03, gain: 1.3, type: 'highpass', f: 3800 });
    a._noise(out, { dur: 0.12, gain: 0.8, type: 'bandpass', f: r(4800, 6500), q: 1.4 });
    tinkles(a, out, 7, 0.01, 0.3, 3600, 8000, 0.1);
  });
  // a pane taking a round: sharp tick and the crack running out
  registerSound('glassCrack', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.6 * vol);
    a._noise(out, { dur: 0.012, gain: 1.5, type: 'highpass', f: 4000 });
    a._tone(out, { dur: 0.05, gain: 0.25, f: r(2400, 3300), f2: r(1800, 2200), type: 'triangle' });
    a._noise(out, { t: 0.004, dur: 0.16, gain: 1.0, type: 'bandpass', f: r(5000, 6500), q: 1.5, buf: a.crackle });
    tinkles(a, out, 3, 0.03, 0.25, 4000, 8000, 0.07);
  });
  // shards dropping on a hard floor
  registerSound('glassTinkle', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.45 * vol);
    tinkles(a, out, 6, 0, 0.25, 3000, 8000, 0.1);
    a._noise(out, { dur: 0.15, gain: 0.5, type: 'highpass', f: 4500, buf: a.crackle });
  });
  // wood giving way: a split, a crunch of fibres and a knock as the piece goes
  registerSound('woodBreak', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.8 * vol);
    a._noise(out, { dur: 0.02, gain: 1.4, type: 'highpass', f: 2500 });
    a._tone(out, { dur: 0.09, gain: 0.6, f: r(160, 230), f2: r(90, 120) });
    a._noise(out, { dur: 0.14, gain: 1.6, type: 'bandpass', f: r(700, 1000), q: 1.8 });
    a._noise(out, { t: 0.005, dur: 0.32, gain: 1.6, type: 'bandpass', f: r(1800, 2600), q: 0.7, buf: a.crackle, attack: 0.01 });
    a._noise(out, { t: 0.04, dur: 0.2, gain: 0.7, type: 'lowpass', f: 400, f2: 120, attack: 0.02 });
  });
  // something heavy hitting the floor (a table top, a cabinet carcass, a body of furniture)
  registerSound('thud', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.8 * vol);
    a._tone(out, { dur: 0.22, gain: 0.8, f: r(70, 95), f2: 42 });
    a._noise(out, { dur: 0.18, gain: 1.1, type: 'lowpass', f: 380, f2: 90 });
    a._noise(out, { dur: 0.05, gain: 0.5, type: 'bandpass', f: r(800, 1200), q: 1 });
  });
  // pottery / porcelain bursting
  registerSound('ceramicBreak', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.7 * vol);
    a._noise(out, { dur: 0.025, gain: 1.5, type: 'highpass', f: 2800 });
    a._noise(out, { dur: 0.1, gain: 1.4, type: 'bandpass', f: r(2000, 2800), q: 2 });
    const f = r(1700, 2600);
    a._tone(out, { dur: 0.25, gain: 0.18, f, f2: f * 0.98 });
    a._tone(out, { dur: 0.18, gain: 0.12, f: f * 2.31 });
    a._noise(out, { t: 0.01, dur: 0.35, gain: 1.0, type: 'bandpass', f: 3800, q: 0.8, buf: a.crackle });
    tinkles(a, out, 8, 0.05, 0.4, 1800, 4200, 0.1);
  });
  // plastic shell cracking (bins, chairs, appliance housings)
  registerSound('plasticBreak', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.6 * vol);
    a._noise(out, { dur: 0.02, gain: 1.2, type: 'highpass', f: 2000 });
    a._noise(out, { dur: 0.09, gain: 1.3, type: 'bandpass', f: r(1100, 1600), q: 2.5 });
    a._tone(out, { dur: 0.06, gain: 0.3, f: r(380, 520), f2: r(250, 300), type: 'triangle' });
    a._noise(out, { t: 0.02, dur: 0.18, gain: 0.6, type: 'bandpass', f: 2500, q: 1, buf: a.crackle });
  });
  // a round into upholstery / a mattress: muffled thump and a breath of stuffing
  registerSound('hitFabric', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.7 * vol);
    a._noise(out, { dur: 0.07, gain: 1.2, type: 'lowpass', f: r(500, 700), f2: 160 });
    a._tone(out, { dur: 0.06, gain: 0.35, f: 130, f2: 70 });
    a._noise(out, { t: 0.006, dur: 0.14, gain: 0.25, type: 'bandpass', f: 2200, q: 0.6, attack: 0.02 });
  });
  registerSound('hitGlass', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.55 * vol);
    a._noise(out, { dur: 0.015, gain: 1.4, type: 'highpass', f: 3800 });
    a._tone(out, { dur: 0.12, gain: 0.2, f: r(2600, 3600), f2: r(2400, 2600) });
    a._noise(out, { dur: 0.1, gain: 0.8, type: 'bandpass', f: 6000, q: 1.2, buf: a.crackle });
  });
  registerSound('hitCeramic', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.55 * vol);
    a._noise(out, { dur: 0.02, gain: 1.3, type: 'highpass', f: 3000 });
    const f = r(1500, 2400);
    a._tone(out, { dur: 0.2, gain: 0.2, f, f2: f * 0.99 });
    a._noise(out, { dur: 0.08, gain: 0.9, type: 'bandpass', f: 2600, q: 2 });
  });
  registerSound('hitPlastic', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.55 * vol);
    a._noise(out, { dur: 0.015, gain: 1.0, type: 'highpass', f: 2400 });
    a._noise(out, { dur: 0.06, gain: 1.2, type: 'bandpass', f: r(900, 1400), q: 3 });
    a._tone(out, { dur: 0.05, gain: 0.25, f: r(300, 420), f2: 200, type: 'triangle' });
  });
  registerSound('hitCardboard', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.6 * vol);
    a._noise(out, { dur: 0.04, gain: 1.2, type: 'bandpass', f: r(500, 800), q: 1.5 });
    a._noise(out, { dur: 0.012, gain: 0.6, type: 'highpass', f: 2500 });
    a._tone(out, { dur: 0.05, gain: 0.3, f: 160, f2: 90 });
  });
  // thin sheet steel (appliance panels): a tinny bang with a short wobble
  registerSound('hitSheet', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.5 * vol);
    a._noise(out, { dur: 0.02, gain: 1.2, type: 'highpass', f: 2200 });
    const f = r(260, 420);
    for (const [k, g, d] of [[1, 0.35, 0.35], [1.71, 0.25, 0.25], [2.43, 0.18, 0.2], [3.9, 0.1, 0.12]]) a._tone(out, { dur: d, gain: g, f: f * k * 1.03, f2: f * k });
    a._noise(out, { dur: 0.12, gain: 0.6, type: 'bandpass', f: 1400, q: 1.5 });
  });
  // mains electrics shorting out: crackle, a zap and a hum dying away
  registerSound('spark', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.55 * vol);
    a._noise(out, { dur: 0.25, gain: 1.6, type: 'highpass', f: 2500, buf: a.crackle });
    a._noise(out, { dur: 0.04, gain: 1.0, type: 'bandpass', f: 4500, q: 2 });
    a._tone(out, { dur: 0.3, gain: 0.12, f: 100, type: 'sawtooth', floor: 0.2 });
    a._tone(out, { t: 0.05, dur: 0.12, gain: 0.08, f: 150, type: 'square' });
  });
  // gas escaping through a bullet hole
  registerSound('gasHiss', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.5 * vol);
    a._noise(out, { dur: 1.2, gain: 0.9, type: 'highpass', f: 2800, attack: 0.02, floor: 0.5 });
    a._noise(out, { dur: 1.2, gain: 0.5, type: 'bandpass', f: r(5000, 7000), q: 2, attack: 0.03, floor: 0.4 });
  });
  // a gas bottle going up: blast, low boom, debris
  registerSound('explosion', (a, vol, pan, dist, r) => {
    const ctx = a.ctx;
    const out = a._out(pan, 1.0 * vol);
    const sh = ctx.createWaveShaper();
    sh.curve = a.clip;
    sh.connect(out);
    a._noise(sh, { dur: 0.06, gain: 2.2, type: 'highpass', f: 1500 });
    a._noise(sh, { dur: 0.6, gain: 2.4, type: 'lowpass', f: 2200, f2: 160 });
    a._noise(sh, { dur: 1.4, gain: 1.6, type: 'lowpass', f: 420, f2: 50, floor: 0.05 });
    a._tone(out, { dur: 0.9, gain: 1.1, f: 62, f2: 24 });
    a._tone(out, { dur: 0.35, gain: 0.6, f: 120, f2: 45 });
    const send = ctx.createGain();
    send.gain.value = 1.6 * vol;
    send.connect(a.verb);
    a._noise(send, { dur: 1.6, gain: 1.0, type: 'lowpass', f: 900, f2: 120 });
    // debris raining down
    a._noise(out, { t: 0.25, dur: 1.4, gain: 0.7, type: 'bandpass', f: 2600, q: 0.6, buf: a.crackle, attack: 0.1 });
  });
  // small pieces clattering (wood bits, plastic, cardboard)
  registerSound('clatter', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.45 * vol);
    for (let i = 0; i < 4; i++) {
      const t = Math.random() * 0.2;
      a._noise(out, { t, dur: 0.03, gain: 0.8, type: 'bandpass', f: r(900, 2200), q: 2 });
      a._tone(out, { t, dur: 0.04, gain: 0.15, f: r(300, 700), type: 'triangle' });
    }
  });
  // water spraying from a broken pipe / cistern
  registerSound('water', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.4 * vol);
    a._noise(out, { dur: 1.5, gain: 0.8, type: 'bandpass', f: 1800, q: 0.5, attack: 0.05, floor: 0.4 });
    a._noise(out, { dur: 1.5, gain: 0.5, type: 'highpass', f: 4000, buf: a.crackle, attack: 0.05, floor: 0.4 });
  });
}
