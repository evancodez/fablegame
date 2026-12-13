// Guard voices. No recordings: each bark is a buzz through three moving formant filters, which is
// enough to tell a puzzled "hm?" from a shout across the house and to hear which room it came from.
// The words themselves are carried by the subtitle (LINES).
import { registerSound } from './audio.js';

// first three formants of the vowels used (Hz)
const V = {
  a: [730, 1090, 2440], e: [530, 1840, 2480], i: [300, 2250, 3000], o: [570, 840, 2410], u: [330, 870, 2250],
  uh: [620, 1190, 2390], m: [260, 1000, 2200],
};
const AMP = [1, 0.55, 0.2], Q = [5, 8, 9];

/**
 * One voiced syllable. f0 -> f1: pitch glide (Hz), v0 -> v1: vowel glide, dur seconds.
 * rough: 0..1 adds the tearing of a raised voice.
 */
function syl(a, out, { t = 0, dur = 0.2, f0 = 120, f1 = 110, v0 = 'uh', v1 = null, gain = 0.5, rough = 0, breath = 0.12 }) {
  const ctx = a.ctx;
  const t0 = ctx.currentTime + (a._dly || 0) + t;
  const osc = ctx.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(f0, t0);
  osc.frequency.exponentialRampToValueAtTime(Math.max(50, f1), t0 + dur);
  if (rough > 0) {
    // a second source a little off pitch: beats against the first like a strained throat
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 38 + rough * 30;
    const lg = ctx.createGain();
    lg.gain.value = f0 * 0.05 * rough;
    lfo.connect(lg);
    lg.connect(osc.frequency);
    lfo.start(t0);
    lfo.stop(t0 + dur + 0.03);
  }
  const env = ctx.createGain();
  const up = Math.min(0.035, dur * 0.25);
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.exponentialRampToValueAtTime(gain, t0 + up);
  env.gain.setValueAtTime(gain, t0 + dur * 0.6);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  const A = V[v0] || V.uh, B = V[v1 || v0] || A;
  for (let i = 0; i < 3; i++) {
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = Q[i];
    bp.frequency.setValueAtTime(A[i], t0);
    bp.frequency.linearRampToValueAtTime(B[i], t0 + dur);
    const g = ctx.createGain();
    g.gain.value = AMP[i] * 2.2;
    osc.connect(bp);
    bp.connect(g);
    g.connect(env);
  }
  env.connect(out);
  osc.start(t0);
  osc.stop(t0 + dur + 0.03);
  if (breath > 0) a._noise(out, { t, dur: dur * 0.85, gain: breath * gain, type: 'bandpass', f: 2300, q: 0.7, attack: 0.012 });
}

// three men's voices: low, middle, high
export const VOICE_PITCH = [0.84, 1, 1.2];
let done = false;
export function registerVoices() {
  if (done) return;
  done = true;
  VOICE_PITCH.forEach((k, n) => {
    // "hm?" : short, quiet, rising
    registerSound('voiceHuh' + n, (a, vol, pan, dist, r) => {
      const out = a._out(pan, 0.5 * vol);
      const p = k * r(0.95, 1.06);
      syl(a, out, { dur: 0.1, f0: 104 * p, f1: 100 * p, v0: 'm', v1: 'uh', gain: 0.3, breath: 0.05 });
      syl(a, out, { t: 0.1, dur: 0.2, f0: 106 * p, f1: 152 * p, v0: 'uh', v1: 'a', gain: 0.42 });
    });
    // a sharp challenge: "hey!"
    registerSound('voiceAlert' + n, (a, vol, pan, dist, r) => {
      const out = a._out(pan, 0.75 * vol);
      const p = k * r(0.96, 1.05);
      a._noise(out, { dur: 0.06, gain: 0.25, type: 'highpass', f: 2600, attack: 0.004 });
      syl(a, out, { t: 0.03, dur: 0.3, f0: 178 * p, f1: 132 * p, v0: 'e', v1: 'i', gain: 0.62, rough: 0.35 });
    });
    // a full shout, two beats: "con-tact!"
    registerSound('voiceShout' + n, (a, vol, pan, dist, r) => {
      const out = a._out(pan, 0.95 * vol);
      const p = k * r(0.96, 1.05);
      syl(a, out, { dur: 0.17, f0: 186 * p, f1: 200 * p, v0: 'o', v1: 'a', gain: 0.7, rough: 0.6 });
      a._noise(out, { t: 0.175, dur: 0.035, gain: 0.3, type: 'highpass', f: 3000, attack: 0.003 });
      syl(a, out, { t: 0.21, dur: 0.3, f0: 214 * p, f1: 140 * p, v0: 'a', v1: 'e', gain: 0.8, rough: 0.7 });
    });
    // "man down!" : falling, urgent
    registerSound('voiceDown' + n, (a, vol, pan, dist, r) => {
      const out = a._out(pan, 0.9 * vol);
      const p = k * r(0.96, 1.05);
      syl(a, out, { dur: 0.2, f0: 190 * p, f1: 176 * p, v0: 'a', v1: 'e', gain: 0.7, rough: 0.5 });
      syl(a, out, { t: 0.24, dur: 0.34, f0: 182 * p, f1: 118 * p, v0: 'a', v1: 'u', gain: 0.72, rough: 0.55 });
    });
    // an order in a low voice: "on me."
    registerSound('voiceCall' + n, (a, vol, pan, dist, r) => {
      const out = a._out(pan, 0.6 * vol);
      const p = k * r(0.96, 1.05);
      syl(a, out, { dur: 0.14, f0: 128 * p, f1: 124 * p, v0: 'o', v1: 'uh', gain: 0.45 });
      syl(a, out, { t: 0.17, dur: 0.2, f0: 132 * p, f1: 100 * p, v0: 'm', v1: 'i', gain: 0.45 });
    });
    // standing down: a flat, falling mutter
    registerSound('voiceClear' + n, (a, vol, pan, dist, r) => {
      const out = a._out(pan, 0.5 * vol);
      const p = k * r(0.96, 1.05);
      syl(a, out, { dur: 0.16, f0: 118 * p, f1: 110 * p, v0: 'uh', v1: 'o', gain: 0.36 });
      syl(a, out, { t: 0.2, dur: 0.26, f0: 112 * p, f1: 86 * p, v0: 'i', v1: 'uh', gain: 0.34 });
    });
    // into a handset: squelch, a clipped band of speech, squelch
    registerSound('voiceRadio' + n, (a, vol, pan, dist, r) => {
      const out = a._out(pan, 0.6 * vol);
      const p = k * r(0.96, 1.05);
      a._noise(out, { dur: 0.05, gain: 0.5, type: 'bandpass', f: 2400, q: 1.2, attack: 0.002 });
      const beats = [['a', 'o'], ['e', 'i'], ['o', 'uh'], ['i', 'e'], ['a', 'uh']];
      let t = 0.08;
      for (const [v0, v1] of beats) {
        const d = r(0.1, 0.17);
        syl(a, out, { t, dur: d, f0: r(130, 160) * p, f1: r(112, 140) * p, v0, v1, gain: 0.42, breath: 0.3 });
        t += d + r(0.015, 0.05);
      }
      a._noise(out, { t, dur: 0.07, gain: 0.5, type: 'bandpass', f: 2600, q: 1.2, attack: 0.002 });
    });
  });
  // the moment the whole site knows: a low hit under everything
  registerSound('alarmSting', (a, vol, pan, dist, r) => {
    const out = a._out(0, 0.8 * vol, a.self);
    a._tone(out, { dur: 1.5, gain: 0.5, f: 82, f2: 55, attack: 0.02 });
    a._tone(out, { dur: 1.2, gain: 0.22, f: 123.5, f2: 110, type: 'triangle', attack: 0.03 });
    a._noise(out, { dur: 1.1, gain: 0.3, type: 'lowpass', f: 900, f2: 120, attack: 0.25 });
  });
}

/** line -> [sound, loudness, what the subtitle may say] */
export const LINES = {
  huh: ['voiceHuh', 0.8, ['Hm?', 'What was that?', 'You hear that?', 'Hello?', 'Somebody there?']],
  alert: ['voiceAlert', 1, ['Hey!', "Who's there?", "Something's not right."]],
  contact: ['voiceShout', 1.25, ['Contact!', 'There he is!', 'Intruder!', "He's here!"]],
  fire: ['voiceShout', 1.25, ['Open fire!', 'Drop him!', 'Light him up!']],
  mandown: ['voiceDown', 1.2, ['Man down!', "We've got a body here!", "Someone's hit him!"]],
  radio: ['voiceRadio', 0.9, ['All posts: intruder on site.', 'Wake everybody up. Now.']],
  withme: ['voiceCall', 0.85, ['On me.', 'With me. Check it out.', 'Go and look.']],
  clear: ['voiceClear', 0.75, ['Nothing.', 'Must have been rats.', 'All quiet.', 'Clear.']],
};
