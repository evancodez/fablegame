// Footsteps by floor. What is underfoot decides how far a step carries (see STEP.floor in aisense.js),
// so it has to be heard: carpet is a soft thud, boards knock, tile clicks, gravel crunches, a steel
// stair rings.
import { registerSound } from './audio.js';

export const STEP_SOUND = {
  wood: 'stepWood', carpet: 'stepCarpet', tile: 'stepTile', concrete: 'stepConcrete', grass: 'stepGrass',
  gravel: 'stepGravel', metal: 'stepMetal', dirt: 'stepGrass', sand: 'stepGrass', asphalt: 'stepConcrete',
  stone: 'stepConcrete', paving: 'stepConcrete', lino: 'stepTile', vinyl: 'stepTile', rug: 'stepCarpet',
};

let done = false;
export function registerFootsteps() {
  if (done) return;
  done = true;
  // boards: a heel knock with a little hollow under it
  registerSound('stepWood', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.22 * vol);
    a._noise(out, { dur: 0.05, gain: 0.8, type: 'lowpass', f: r(520, 760), f2: 180 });
    a._tone(out, { dur: 0.07, gain: 0.3, f: r(150, 190), f2: 95, type: 'triangle' });
    a._noise(out, { dur: 0.012, gain: 0.3, type: 'bandpass', f: r(1700, 2400), q: 1.6 });
  });
  // carpet: almost nothing but the weight coming down
  registerSound('stepCarpet', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.15 * vol);
    a._noise(out, { dur: 0.07, gain: 0.7, type: 'lowpass', f: r(260, 360), f2: 110, attack: 0.006 });
    a._noise(out, { dur: 0.05, gain: 0.12, type: 'bandpass', f: r(2600, 3400), q: 0.6, attack: 0.01 });
  });
  // tile: hard and bright
  registerSound('stepTile', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.2 * vol);
    a._noise(out, { dur: 0.022, gain: 0.9, type: 'bandpass', f: r(2100, 2900), q: 1.4 });
    a._noise(out, { dur: 0.045, gain: 0.6, type: 'lowpass', f: r(700, 950), f2: 260 });
    a._tone(out, { dur: 0.03, gain: 0.12, f: r(1250, 1500), type: 'triangle' });
  });
  // concrete: a dry scuff and a dull knock
  registerSound('stepConcrete', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.2 * vol);
    a._noise(out, { dur: 0.055, gain: 0.75, type: 'lowpass', f: r(560, 820), f2: 210 });
    a._noise(out, { dur: 0.03, gain: 0.3, type: 'bandpass', f: r(1500, 2300), q: 0.9, attack: 0.004 });
  });
  // grass: a soft brush, no knock at all
  registerSound('stepGrass', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.17 * vol);
    a._noise(out, { dur: 0.1, gain: 0.5, type: 'bandpass', f: r(2400, 3600), q: 0.5, attack: 0.02 });
    a._noise(out, { dur: 0.07, gain: 0.45, type: 'lowpass', f: r(240, 340), f2: 120, attack: 0.008 });
  });
  // gravel: stones grinding under the sole, the loudest thing a foot can do
  registerSound('stepGravel', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.26 * vol);
    for (let i = 0; i < 4; i++) a._noise(out, { t: i * r(0.014, 0.024), dur: r(0.025, 0.05), gain: r(0.45, 0.8), type: 'bandpass', f: r(1800, 4600), q: r(0.8, 2) });
    a._noise(out, { dur: 0.09, gain: 0.5, type: 'lowpass', f: r(500, 700), f2: 200 });
  });
  // steel treads and plate: a knock with a ring that hangs on
  registerSound('stepMetal', (a, vol, pan, dist, r) => {
    const out = a._out(pan, 0.2 * vol);
    a._noise(out, { dur: 0.03, gain: 0.8, type: 'bandpass', f: r(1300, 1900), q: 1.2 });
    const f = r(380, 470);
    a._tone(out, { dur: 0.22, gain: 0.16, f, f2: f * 0.985, type: 'triangle' });
    a._tone(out, { dur: 0.14, gain: 0.08, f: f * 2.76, type: 'sine' });
    a._noise(out, { dur: 0.05, gain: 0.5, type: 'lowpass', f: 600, f2: 200 });
  });
}
