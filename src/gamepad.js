/**
 * gamepad.js: gamepad input for the shooter, with first-class PS5 DualSense support.
 *
 * Input always comes from the standard Gamepad API (DualSense, DualShock 4, Xbox and any
 * pad with the "standard" mapping). Output has two paths:
 *
 *   1. gamepad.vibrationActuator.playEffect('dual-rumble')  - every browser that offers it.
 *   2. WebHID output reports to a DualSense                  - Chromium desktop browsers.
 *      Adds adaptive triggers, lightbar, player LEDs and HID rumble. The first connection
 *      needs a user gesture (connectHID()); the browser remembers the permission, so later
 *      sessions and re-plugs reopen the pad silently. Over USB this always works. Over
 *      Bluetooth it is only used when that cannot disturb Gamepad API input, unless
 *      `hidBluetooth` says otherwise (see the "Bluetooth safety gate" in _openHID).
 *
 * Everything degrades silently: no pad, no WebHID (Safari / Firefox), permission denied,
 * or the pad unplugged mid-game simply turn the corresponding calls into no-ops.
 *
 *   const pad = new GamepadInput();
 *   connectButton.onclick = () => pad.connectHID();          // optional, needs a click
 *   pad.setTrigger('R', { mode: 'weapon', start: 2, end: 5, strength: 8 });
 *   // every frame
 *   pad.update(dt);
 *   if (pad.state.r2Pressed) { fire(); pad.rumble(0.3, 0.8, 90); pad.kick('R', 70, 8); }
 *
 * No dependencies and no DOM beyond the two window gamepad events (plus the connect /
 * disconnect events of navigator.hid, which is how an unplugged HID device is noticed).
 */

// ─────────────────────────────────────────────────────────────────────────────
// Input tuning
// ─────────────────────────────────────────────────────────────────────────────

const MOVE_DEADZONE = 0.12; // radial, left stick
const LOOK_DEADZONE = 0.1; // radial, right stick
const STICK_FULL = 0.98; // deflection treated as 100 % (worn sticks rarely reach 1.0)
const LOOK_EXPONENT = 1.8; // response curve: out = in^1.8, so small deflections aim finely
const TRIGGER_PRESS = 0.45; // r2Pressed / l2Pressed fire when the trigger rises past this
const TRIGGER_RELEASE = 0.3; // ...and re-arm once it falls back below this (hysteresis)
const ACTIVE_WINDOW_MS = 4000; // `active` stays true this long after the last real input
const ACTIVITY_STICK = 0.25; // raw stick deflection that counts as "the player is using it"
const ACTIVITY_TRIGGER = 0.1;
const MAX_RUMBLE_MS = 5000; // Chrome caps dual-rumble at 5 s; keep both paths consistent

export const BUTTON_KEYS = Object.freeze([
  'cross', 'circle', 'square', 'triangle',
  'l1', 'r1', 'l3', 'r3',
  'dpadUp', 'dpadDown', 'dpadLeft', 'dpadRight',
  'options', 'create', 'touchpad', 'ps',
]);

// W3C "standard" gamepad mapping. Triggers are buttons 6 (L2) and 7 (R2), read as analog.
const STANDARD_INDEX = {
  cross: 0, circle: 1, square: 2, triangle: 3,
  l1: 4, r1: 5, create: 8, options: 9, l3: 10, r3: 11,
  dpadUp: 12, dpadDown: 13, dpadLeft: 14, dpadRight: 15,
  ps: 16, touchpad: 17,
};

// Raw HID order of a DualSense / DualShock 4 that the browser did NOT remap
// (mapping !== 'standard'). Same table Chromium's MapperDualSense remaps from:
// axes 0/1 = left stick, 2/5 = right stick, 3 = L2, 4 = R2 (-1 released .. +1 pressed),
// axis 9 = d-pad hat. The d-pad is decoded separately, see readRawSony().
const RAW_SONY_INDEX = {
  square: 0, cross: 1, circle: 2, triangle: 3,
  l1: 4, r1: 5, create: 8, options: 9, l3: 10, r3: 11,
  ps: 12, touchpad: 13,
};

const noop = () => {};
const nowMs = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

function clamp01(v) {
  return v > 0 ? (v < 1 ? v : 1) : 0; // NaN -> 0
}

/** Round to an integer inside [lo, hi]; anything that is not a finite number becomes `fallback`. */
function clampInt(v, lo, hi, fallback) {
  let n = Math.round(Number(v));
  if (!Number.isFinite(n)) n = fallback;
  return n < lo ? lo : n > hi ? hi : n;
}

function makeButtonMap() {
  const map = {};
  for (const key of BUTTON_KEYS) map[key] = false;
  return map;
}

function axisValue(axes, i) {
  const v = axes[i];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function buttonDown(button) {
  return !!button && (button.pressed === true || button.value > 0.5);
}

function buttonValue(button) {
  if (!button) return 0;
  return button.value > 0 ? button.value : button.pressed ? 1 : 0;
}

function anyButtonDown(pad) {
  const buttons = pad.buttons;
  for (let i = 0; i < buttons.length; i++) if (buttonDown(buttons[i])) return true;
  return false;
}

/**
 * Radial deadzone + response curve. The magnitude is rescaled so the output starts at 0 on
 * the edge of the deadzone and reaches 1 at STICK_FULL; the direction is preserved, so
 * diagonals are not distorted the way per-axis deadzones distort them.
 */
function shapeStick(x, y, deadzone, exponent, out) {
  const mag = Math.hypot(x, y);
  if (!(mag > deadzone)) {
    out.x = 0;
    out.y = 0;
    return;
  }
  let m = (mag - deadzone) / (STICK_FULL - deadzone);
  if (m > 1) m = 1;
  if (exponent !== 1) m = Math.pow(m, exponent);
  const k = m / mag;
  out.x = x * k;
  out.y = y * k;
}

function detectKind(id) {
  const s = String(id || '').toLowerCase();
  // Chrome: "... (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)", Firefox: "054c-0ce6-...",
  // Safari: "DualSense Wireless Controller Extended Gamepad".
  const sony = s.includes('054c');
  if (s.includes('dualsense') || (sony && /0ce6|0df2/.test(s))) return 'dualsense';
  if (s.includes('dualshock') || (sony && /05c4|09cc/.test(s))) return 'dualshock4';
  if (/xbox|xinput|045e/.test(s)) return 'xbox';
  return 'generic';
}

function describePad(id, kind) {
  const raw = String(id || '');
  if (kind === 'dualsense') return /0df2|edge/i.test(raw) ? 'DualSense Edge' : 'DualSense';
  if (kind === 'dualshock4') return 'DualShock 4';
  const cleaned = raw
    .replace(/\s*\([^)]*\)\s*$/, '') // Chrome's "(STANDARD GAMEPAD Vendor: .. Product: ..)"
    .replace(/^[0-9a-f]{1,4}-[0-9a-f]{1,4}-/i, '') // Firefox's "vvvv-pppp-" prefix
    .trim();
  if (kind === 'xbox') return /xbox/i.test(cleaned) ? cleaned : 'Xbox Controller';
  return cleaned || 'Gamepad';
}

function readStandard(pad, raw) {
  const a = pad.axes;
  const b = pad.buttons;
  raw.lx = axisValue(a, 0);
  raw.ly = axisValue(a, 1);
  raw.rx = axisValue(a, 2);
  raw.ry = axisValue(a, 3);
  raw.l2 = buttonValue(b[6]);
  raw.r2 = buttonValue(b[7]);
  for (let i = 0; i < BUTTON_KEYS.length; i++) {
    const key = BUTTON_KEYS[i];
    raw.held[key] = buttonDown(b[STANDARD_INDEX[key]]);
  }
}

/**
 * BEST-EFFORT remap for a DualSense / DualShock 4 exposed with mapping !== 'standard'.
 * It assumes the raw HID usage order (what Windows and macOS hand to the browser, see
 * RAW_SONY_INDEX). Other raw layouts exist (e.g. Linux evdev orders axes and buttons
 * differently) and are not handled; current Chrome, Firefox and Safari all remap these pads
 * to 'standard', so this path is rarely taken and has not been tested on hardware.
 */
function readRawSony(pad, raw, trust) {
  const a = pad.axes;
  const b = pad.buttons;
  raw.lx = axisValue(a, 0);
  raw.ly = axisValue(a, 1);
  raw.rx = axisValue(a, 2);
  raw.ry = axisValue(a, 5);

  // Trigger axes rest at -1. Some browsers report 0 for an axis that has not moved yet,
  // which would read as a half-pulled trigger, so an axis is only trusted once it has been
  // seen at rest. Until then fall back to the digital L2 / R2 buttons (6 / 7).
  const l = axisValue(a, 3);
  const r = axisValue(a, 4);
  if (l < -0.9) trust.l = true;
  if (r < -0.9) trust.r = true;
  raw.l2 = trust.l ? (l + 1) / 2 : buttonValue(b[6]);
  raw.r2 = trust.r ? (r + 1) / 2 : buttonValue(b[7]);

  for (let i = 0; i < BUTTON_KEYS.length; i++) {
    const key = BUTTON_KEYS[i];
    const index = RAW_SONY_INDEX[key];
    raw.held[key] = index === undefined ? false : buttonDown(b[index]);
  }

  // Hat switch on one axis: -1 = up, then clockwise in steps of 2/7 up to +1 = up-left.
  // Released is a value outside [-1, 1] (or exactly 0 before the first report).
  const hat = a.length > 9 ? a[9] : 2;
  let dir = -1;
  if (typeof hat === 'number' && hat >= -1.01 && hat <= 1.01 && Math.abs(hat) > 0.05) {
    dir = Math.round((hat + 1) * 3.5) & 7; // 0 = up, 2 = right, 4 = down, 6 = left
  }
  raw.held.dpadUp = dir === 7 || dir === 0 || dir === 1;
  raw.held.dpadRight = dir >= 1 && dir <= 3;
  raw.held.dpadDown = dir >= 3 && dir <= 5;
  raw.held.dpadLeft = dir >= 5 && dir <= 7;
}

// ─────────────────────────────────────────────────────────────────────────────
// DualSense HID output
//
// Layout cross-checked against the Linux kernel driver (drivers/hid/hid-playstation.c),
// SDL (SDL_hidapi_ps5.c), nowrep/dualsensectl, the nondebug/dualsense WebHID explorer and
// Nielk1's "DualSense trigger effect factory" gist.
//
// Both transports carry the same 47-byte "common" block; only the framing differs. WebHID
// takes the report id as a separate argument, so `data` starts AFTER the id byte.
//
//   USB        sendReport(0x02, data)   data = common[47]
//   Bluetooth  sendReport(0x31, data)   data = seq_tag, tag, common[47], zero[24], crc32[4]
//                                              (77 bytes)
//       seq_tag  sequence number 0..15 in the high nibble (+1 per report), low nibble 0
//       tag      0x10
//       crc32    standard CRC-32 over the bytes 0xA2, 0x31, data[0..72], little-endian.
//                0xA2 is the Bluetooth HIDP header (DATA | OUTPUT) that precedes the report
//                on the air; it is not transmitted by us but is part of the checksum.
//
//   common block
//     0   valid_flag0   bit0 rumble, legacy mode     bit1 use the motors (not audio haptics)
//                       bit2 right trigger effect    bit3 left trigger effect
//     1   valid_flag1   bit2 lightbar colour         bit4 player LEDs
//     2   motor_right   weak / high-frequency motor, 0..255
//     3   motor_left    strong / low-frequency motor, 0..255
//    10   right trigger effect: mode byte + 10 parameter bytes
//    21   left trigger effect:  mode byte + 10 parameter bytes
//    38   valid_flag2   bit1 lightbar setup          bit2 rumble, "v2" mode (newer firmware)
//    41   lightbar_setup   0x02 = fade out the power-on / Bluetooth animation
//    43   player_leds   bits 0..4 = the five LEDs, bit5 = switch instantly instead of fading
//    44   lightbar red, 45 green, 46 blue
//
// A field is only applied by the controller when its valid-flag bit is set.
// ─────────────────────────────────────────────────────────────────────────────

const SONY_VENDOR_ID = 0x054c;
const DUALSENSE_PRODUCT_ID = 0x0ce6;
const DUALSENSE_EDGE_PRODUCT_ID = 0x0df2;
const DUALSENSE_HID_FILTERS = [
  { vendorId: SONY_VENDOR_ID, productId: DUALSENSE_PRODUCT_ID },
  { vendorId: SONY_VENDOR_ID, productId: DUALSENSE_EDGE_PRODUCT_ID },
];

const REPORT_ID_USB = 0x02;
const REPORT_ID_BT = 0x31;
const USB_PAYLOAD_SIZE = 47; // size declared by the USB report descriptor for report 0x02
const USB_PAYLOAD_MAX = 63;
const BT_PAYLOAD_SIZE = 77; // 78-byte report minus the id byte
const BT_COMMON_OFFSET = 2; // after seq_tag and tag
const BT_TAG = 0x10;
const BT_CRC_PREFIX = Uint8Array.of(0xa2, REPORT_ID_BT);

const C_VALID_FLAG0 = 0;
const C_VALID_FLAG1 = 1;
const C_MOTOR_RIGHT = 2;
const C_MOTOR_LEFT = 3;
const C_TRIGGER_RIGHT = 10;
const C_TRIGGER_LEFT = 21;
const C_VALID_FLAG2 = 38;
const C_LIGHTBAR_SETUP = 41;
const C_PLAYER_LEDS = 43;
const C_LIGHTBAR_RED = 44;

const FLAG0_COMPATIBLE_VIBRATION = 0x01;
const FLAG0_HAPTICS_SELECT = 0x02;
const FLAG0_RIGHT_TRIGGER = 0x04;
const FLAG0_LEFT_TRIGGER = 0x08;
const FLAG1_LIGHTBAR = 0x04;
const FLAG1_PLAYER_LEDS = 0x10;
const FLAG2_LIGHTBAR_SETUP = 0x02;
const FLAG2_COMPATIBLE_VIBRATION2 = 0x04;
const LIGHTBAR_SETUP_LIGHT_OUT = 0x02;

const TRIGGER_EFFECT_SIZE = 11; // mode + 10 parameters
const TRIGGER_MODE_OFF = 0x05;
const TRIGGER_MODE_FEEDBACK = 0x21;
const TRIGGER_MODE_WEAPON = 0x25;
const TRIGGER_MODE_VIBRATION = 0x26;

const FEATURE_REPORT_FIRMWARE = 0x20;
// SDL switches to the "v2" rumble flag from update version 0x0224, the Linux driver from
// 2.21. The legacy flag keeps working on every firmware, so the later threshold is safe.
const RUMBLE_V2_MIN_UPDATE_VERSION = 0x0224;

const HID_MIN_INTERVAL_MS = 1000 / 60; // at most one output report per frame
const HID_MAX_FAILURES = 3; // consecutive failed sends before the device is dropped
const HID_SEND_TIMEOUT_MS = 500; // a send still pending after this no longer blocks the next
const INPUT_SNIFF_MS = 1000; // how long to wait for one live input report while connecting
const KICK_DEFAULT_MS = 80;
const KICK_DEFAULT_HZ = 40;
const KICK_MAX_MS = 1000;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/**
 * Standard CRC-32 (IEEE 802.3, reflected, init and final XOR 0xFFFFFFFF), returned as an
 * unsigned 32-bit number. Pass the result of a previous call as `previous` to continue a
 * checksum over several buffers: crc32(b, crc32(a)) === crc32(a followed by b).
 */
export function crc32(bytes, previous = 0) {
  let c = ~previous;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

/**
 * Shared packing of the 'feedback' and 'vibration' effects. The trigger travel is split
 * into 10 zones (0 = released .. 9 = fully pulled); the effect is active from `start` to
 * the end of the travel.
 *   bytes 1..2  active zones, one bit per zone (16-bit little-endian)
 *   bytes 3..6  3 bits per zone holding (value - 1), zone 0 in the lowest bits
 *               (30 bits used, little-endian)
 */
function packZones(bytes, mode, start, value) {
  let active = 0;
  let strengths = 0;
  for (let zone = start; zone < 10; zone++) {
    active |= 1 << zone;
    strengths |= (value - 1) << (3 * zone); // at most bit 29, stays a positive int32
  }
  bytes[0] = mode;
  bytes[1] = active & 0xff;
  bytes[2] = (active >>> 8) & 0xff;
  bytes[3] = strengths & 0xff;
  bytes[4] = (strengths >>> 8) & 0xff;
  bytes[5] = (strengths >>> 16) & 0xff;
  bytes[6] = (strengths >>> 24) & 0xff;
}

/**
 * Encode a trigger effect into the 11 bytes (mode + 10 parameters) of the output report.
 * Out-of-range values are clamped; a strength / amplitude / frequency of 0, a missing
 * effect or an unknown mode all encode as "off".
 *
 *   { mode: 'off' }
 *       05 00 00 00 00 00 00 00 00 00 00
 *   { mode: 'feedback', start: 0..9, strength: 0..8 }     constant resistance from `start`
 *       21 zz zz ss ss ss ss 00 00 00 00
 *   { mode: 'weapon', start: 2..7, end: start+1..8, strength: 0..8 }
 *       resistance from `start` that snaps free at `end`, like a trigger break
 *       25 zz zz (strength-1) 00 00 00 00 00 00 00     zz zz = (1 << start) | (1 << end)
 *   { mode: 'vibration', start: 0..9, amplitude: 0..8, frequency: 1..255 Hz }
 *       26 zz zz aa aa aa aa 00 00 ff 00                  ff = frequency in Hz
 */
export function encodeTriggerEffect(effect) {
  const bytes = new Uint8Array(TRIGGER_EFFECT_SIZE);
  bytes[0] = TRIGGER_MODE_OFF;
  if (!effect) return bytes;

  if (effect.mode === 'feedback') {
    const start = clampInt(effect.start, 0, 9, 0);
    const strength = clampInt(effect.strength, 0, 8, 0);
    if (strength > 0) packZones(bytes, TRIGGER_MODE_FEEDBACK, start, strength);
  } else if (effect.mode === 'weapon') {
    const start = clampInt(effect.start, 2, 7, 2);
    const end = clampInt(effect.end, start + 1, 8, start + 1);
    const strength = clampInt(effect.strength, 0, 8, 0);
    if (strength > 0) {
      const zones = (1 << start) | (1 << end);
      bytes[0] = TRIGGER_MODE_WEAPON;
      bytes[1] = zones & 0xff;
      bytes[2] = (zones >>> 8) & 0xff;
      bytes[3] = strength - 1;
    }
  } else if (effect.mode === 'vibration') {
    const start = clampInt(effect.start, 0, 9, 0);
    const amplitude = clampInt(effect.amplitude, 0, 8, 0);
    const frequency = clampInt(effect.frequency, 0, 255, 0);
    if (amplitude > 0 && frequency > 0) {
      packZones(bytes, TRIGGER_MODE_VIBRATION, start, amplitude);
      bytes[9] = frequency;
    }
  }
  return bytes;
}

/**
 * Build the payload for device.sendReport(id, payload); the id is 0x02 for 'usb' and 0x31
 * for 'bluetooth'. Pure function, see the layout table above.
 *
 * out = {
 *   motorLeft, motorRight   0..255 (left = strong motor, right = weak motor)
 *   rumbleV2                use the newer-firmware rumble flag
 *   triggerL, triggerR      11 bytes each, from encodeTriggerEffect()
 *   lightbar                [r, g, b] or null to leave the lightbar alone
 *   playerLeds              bit mask or null to leave the LEDs alone
 *   lightbarSetupOnly       true: send ONLY the "fade out the startup animation" command
 * }
 */
export function buildDualSenseReport(transport, out, seq = 0, usbSize = USB_PAYLOAD_SIZE) {
  const bt = transport === 'bluetooth';
  const data = new Uint8Array(bt ? BT_PAYLOAD_SIZE : Math.max(USB_PAYLOAD_SIZE, usbSize | 0));
  const o = bt ? BT_COMMON_OFFSET : 0; // where the common block starts inside `data`
  if (bt) {
    data[0] = (seq & 0x0f) << 4;
    data[1] = BT_TAG;
  }

  if (out.lightbarSetupOnly) {
    data[o + C_VALID_FLAG2] = FLAG2_LIGHTBAR_SETUP;
    data[o + C_LIGHTBAR_SETUP] = LIGHTBAR_SETUP_LIGHT_OUT;
  } else {
    // Every report is a full snapshot: motors and both triggers are always flagged valid,
    // LEDs only once the game has set them.
    let flag0 = FLAG0_HAPTICS_SELECT | FLAG0_RIGHT_TRIGGER | FLAG0_LEFT_TRIGGER;
    let flag1 = 0;
    let flag2 = 0;

    // Like SDL: legacy-mode magnitudes are halved so the pad matches the strength of other
    // controllers; v2 values are sent as they are.
    const shift = out.rumbleV2 ? 0 : 1;
    if (out.rumbleV2) flag2 |= FLAG2_COMPATIBLE_VIBRATION2;
    else flag0 |= FLAG0_COMPATIBLE_VIBRATION;
    data[o + C_MOTOR_RIGHT] = out.motorRight >> shift;
    data[o + C_MOTOR_LEFT] = out.motorLeft >> shift;

    data.set(out.triggerR, o + C_TRIGGER_RIGHT);
    data.set(out.triggerL, o + C_TRIGGER_LEFT);

    if (out.lightbar) {
      flag1 |= FLAG1_LIGHTBAR;
      data[o + C_LIGHTBAR_RED] = out.lightbar[0];
      data[o + C_LIGHTBAR_RED + 1] = out.lightbar[1];
      data[o + C_LIGHTBAR_RED + 2] = out.lightbar[2];
    }
    if (out.playerLeds !== null && out.playerLeds !== undefined) {
      flag1 |= FLAG1_PLAYER_LEDS;
      data[o + C_PLAYER_LEDS] = out.playerLeds;
    }

    data[o + C_VALID_FLAG0] = flag0;
    data[o + C_VALID_FLAG1] = flag1;
    data[o + C_VALID_FLAG2] = flag2;
  }

  if (bt) {
    const end = BT_PAYLOAD_SIZE - 4;
    const crc = crc32(data.subarray(0, end), crc32(BT_CRC_PREFIX));
    data[end] = crc & 0xff;
    data[end + 1] = (crc >>> 8) & 0xff;
    data[end + 2] = (crc >>> 16) & 0xff;
    data[end + 3] = (crc >>> 24) & 0xff;
  }
  return data;
}

function isDualSenseDevice(device) {
  return (
    !!device &&
    device.vendorId === SONY_VENDOR_ID &&
    (device.productId === DUALSENSE_PRODUCT_ID || device.productId === DUALSENSE_EDGE_PRODUCT_ID)
  );
}

function pickDualSense(devices) {
  if (!devices) return null;
  for (const device of devices) if (isDualSenseDevice(device)) return device;
  return null;
}

function reportBits(report) {
  let bits = 0;
  for (const item of report.items || []) bits += (item.reportSize || 0) * (item.reportCount || 0);
  return bits;
}

/**
 * USB or Bluetooth? The two transports expose different report descriptors, which WebHID
 * parses into device.collections:
 *   - USB declares a single output report, 0x02 (47 bytes), and a 63-byte input report.
 *   - Bluetooth declares output reports 0x31..0x39 and a 77-byte input report 0x31.
 * So: output report 0x31 present -> Bluetooth; otherwise output report 0x02 -> USB. If the
 * output reports are missing from the parsed descriptor, fall back to the largest input
 * report (504 bits = USB, 616 bits = Bluetooth; the check the nondebug/dualsense explorer
 * uses). Returns null when neither test is conclusive.
 */
function detectTransport(device) {
  let hasOutput02 = false;
  let hasOutput31 = false;
  let maxInputBits = 0;
  for (const collection of device.collections || []) {
    for (const report of collection.outputReports || []) {
      if (report.reportId === REPORT_ID_BT) hasOutput31 = true;
      if (report.reportId === REPORT_ID_USB) hasOutput02 = true;
    }
    for (const report of collection.inputReports || []) {
      maxInputBits = Math.max(maxInputBits, reportBits(report));
    }
  }
  if (hasOutput31) return 'bluetooth';
  if (hasOutput02) return 'usb';
  if (maxInputBits === 616) return 'bluetooth';
  if (maxInputBits === 504) return 'usb';
  return null;
}

/**
 * Resolve with { id, length } of the next live input report, or null after `timeoutMs`.
 * Only the report id and size are looked at (never the contents):
 *   USB        report 0x01, 63 payload bytes
 *   Bluetooth  report 0x31, 77 bytes ("full" mode), or a short report 0x01 (9 bytes) while
 *              the pad is still in the "simple" mode it starts in
 */
function nextInputReport(device, timeoutMs) {
  return new Promise((resolve) => {
    let timer = null;
    const finish = (result) => {
      clearTimeout(timer);
      device.removeEventListener('inputreport', onReport);
      resolve(result);
    };
    const onReport = (event) => {
      finish({ id: event.reportId, length: event.data ? event.data.byteLength : 0 });
    };
    device.addEventListener('inputreport', onReport);
    timer = setTimeout(() => finish(null), timeoutMs);
  });
}

/** Payload size for USB report 0x02: what the descriptor declares, never below 47. */
function usbPayloadSize(device) {
  for (const collection of device.collections || []) {
    for (const report of collection.outputReports || []) {
      if (report.reportId !== REPORT_ID_USB) continue;
      const bytes = reportBits(report) >> 3;
      return Math.min(USB_PAYLOAD_MAX, Math.max(USB_PAYLOAD_SIZE, bytes));
    }
  }
  return USB_PAYLOAD_SIZE;
}

/**
 * "Update version" from the firmware info feature report (0x20); decides which rumble flag
 * the firmware expects. Linux and SDL read it as a little-endian u16 at byte 44 of the
 * report counted WITH its id byte. Chrome returns the id as byte 0 of the DataView; a
 * DataView without the id (63 bytes) is handled too. Returns 0 when unknown.
 */
async function readUpdateVersion(device) {
  try {
    const view = await device.receiveFeatureReport(FEATURE_REPORT_FIRMWARE);
    if (view.byteLength >= 64 && view.getUint8(0) === FEATURE_REPORT_FIRMWARE) {
      return view.getUint16(44, true);
    }
    if (view.byteLength === 63) return view.getUint16(43, true);
  } catch (e) {
    // Not readable: the caller falls back to the legacy rumble flag.
  }
  return 0;
}

function closeQuietly(device) {
  try {
    const closing = device.close();
    if (closing && closing.catch) closing.catch(noop);
  } catch (e) {
    // already gone
  }
}

function bytesEqual(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function normalizeSide(side) {
  const c = typeof side === 'string' ? side.charAt(0).toUpperCase() : '';
  return c === 'L' || c === 'R' ? c : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// GamepadInput
// ─────────────────────────────────────────────────────────────────────────────

export class GamepadInput {
  /**
   * @param {object} [options]
   * @param {boolean} [options.autoConnectHID=true] Silently reopen a DualSense the user has
   *   already granted through connectHID() in an earlier session (no prompt is shown).
   * @param {'auto'|boolean} [options.hidBluetooth='auto'] HID output over Bluetooth:
   *   'auto' = only when it cannot disturb Gamepad API input (see _openHID), true = always,
   *   false = never. USB is always used.
   */
  constructor(options = {}) {
    this.connected = false;
    this.kind = null; // 'dualsense' | 'dualshock4' | 'xbox' | 'generic' | null
    this.name = ''; // human readable, '' while no pad is connected
    this.active = false; // meaningful input within the last few seconds
    this.lastInputTime = -Infinity; // performance.now() of the last meaningful input

    this.hidSupported = typeof navigator !== 'undefined' && 'hid' in navigator && !!navigator.hid;
    this.hidConnected = false;
    this.hidTransport = null; // 'usb' | 'bluetooth' | null
    this.hidBluetooth = options.hidBluetooth === undefined ? 'auto' : options.hidBluetooth;
    // Why the last HID connection attempt did not succeed, for UI hints:
    // 'unsupported' (no WebHID) | 'cancelled' (no pad chosen) | 'bluetooth' (pad left
    // untouched by the Bluetooth safety gate: use USB) | 'failed' | null
    this.hidError = null;

    // Thresholds for r2Pressed / l2Pressed; adjust to sit behind a 'weapon' effect's break.
    this.triggerPressThreshold = TRIGGER_PRESS;
    this.triggerReleaseThreshold = TRIGGER_RELEASE;

    this.state = {
      moveX: 0, moveY: 0, // left stick, moveY > 0 = forward
      lookX: 0, lookY: 0, // right stick after the response curve, lookY > 0 = look up
      l2: 0, r2: 0, // analog triggers 0..1
      buttons: makeButtonMap(), // held
      pressed: makeButtonMap(), // went down this frame
      released: makeButtonMap(), // went up this frame
      l2Pressed: false, r2Pressed: false, // trigger crossed the press threshold this frame
      l2Released: false, r2Released: false,
      l2Held: false, r2Held: false, // digital trigger state with hysteresis
    };

    // Input internals.
    this._index = -1;
    this._padId = '';
    this._pad = null; // latest Gamepad snapshot (used for vibrationActuator)
    this._isSony = false;
    this._freshPad = false; // first frame after a pad was adopted: no edge events
    this._padDown = []; // per pad slot: was any button down last frame
    this._raw = { lx: 0, ly: 0, rx: 0, ry: 0, l2: 0, r2: 0, held: makeButtonMap() };
    this._rawTrust = { l: false, r: false };
    this._stick = { x: 0, y: 0 };

    // Desired output state. Kept even while no HID device is open, so effects set early
    // (or before a re-plug) are applied as soon as the device is available.
    this._out = {
      motorLeft: 0,
      motorRight: 0,
      rumbleV2: false,
      triggerL: encodeTriggerEffect(null), // what is on the wire: base effect or a kick
      triggerR: encodeTriggerEffect(null),
      lightbar: null,
      playerLeds: null,
    };
    this._triggerBase = { L: encodeTriggerEffect(null), R: encodeTriggerEffect(null) };
    this._kickUntil = { L: 0, R: 0 };
    this._rumbleUntil = 0;

    // HID internals.
    this._hid = null;
    this._hidOpening = null; // promise while a device is being opened
    this._hidWanted = options.autoConnectHID !== false;
    this._usbSize = USB_PAYLOAD_SIZE;
    this._seq = 0;
    this._dirty = false;
    this._sending = false;
    this._lastSendAt = -Infinity;
    this._hidFailures = 0;
    this._lightbarSetupPending = false;
    this._timer = null;
    this._disposed = false;

    this._onTimer = this._onTimer.bind(this);
    this._onGamepadConnected = (event) => {
      if (event.gamepad && detectKind(event.gamepad.id) === 'dualsense') this._autoConnectHID();
    };
    this._onGamepadDisconnected = (event) => {
      if (event.gamepad && event.gamepad.index === this._index) this._clearPad();
    };
    this._onHidConnect = (event) => {
      if (isDualSenseDevice(event.device)) this._autoConnectHID();
    };
    this._onHidDisconnect = (event) => {
      if (event.device === this._hid) this._dropHID();
    };

    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('gamepadconnected', this._onGamepadConnected);
      window.addEventListener('gamepaddisconnected', this._onGamepadDisconnected);
    }
    if (this.hidSupported) {
      try {
        navigator.hid.addEventListener('connect', this._onHidConnect);
        navigator.hid.addEventListener('disconnect', this._onHidDisconnect);
      } catch (e) {
        // WebHID blocked by a permissions policy: stay on the Gamepad API paths.
      }
      this._autoConnectHID();
    }
  }

  // ── Input ────────────────────────────────────────────────────────────────

  /**
   * Poll the pad; call once per frame before reading `state`.
   * @param {number} [dt] Frame time in seconds. Accepted for symmetry with the game's other
   *   systems; timing in here uses performance.now().
   */
  update(dt) {
    const pad = this._disposed ? null : this._pickPad();
    if (!pad) {
      this._clearPad();
      return;
    }
    if (pad.index !== this._index || pad.id !== this._padId) this._adoptPad(pad);
    this._pad = pad;

    const raw = this._raw;
    if (pad.mapping !== 'standard' && this._isSony) readRawSony(pad, raw, this._rawTrust);
    else readStandard(pad, raw); // non-standard pads of other brands: assume the standard order

    const s = this.state;
    const stick = this._stick;
    shapeStick(raw.lx, -raw.ly, MOVE_DEADZONE, 1, stick); // Gamepad API: stick up is negative
    s.moveX = stick.x;
    s.moveY = stick.y;
    shapeStick(raw.rx, -raw.ry, LOOK_DEADZONE, LOOK_EXPONENT, stick);
    s.lookX = stick.x;
    s.lookY = stick.y;
    s.l2 = clamp01(raw.l2);
    s.r2 = clamp01(raw.r2);

    // A button already held when the pad shows up (browsers reveal a pad on its first
    // button press) must not count as a press in the game.
    const edges = !this._freshPad;
    this._freshPad = false;

    let anyHeld = false;
    for (let i = 0; i < BUTTON_KEYS.length; i++) {
      const key = BUTTON_KEYS[i];
      const was = s.buttons[key];
      const is = raw.held[key];
      s.pressed[key] = edges && is && !was;
      s.released[key] = edges && !is && was;
      s.buttons[key] = is;
      if (is) anyHeld = true;
    }

    const press = this.triggerPressThreshold;
    const release = Math.min(this.triggerReleaseThreshold, press);
    const l2Held = s.l2Held ? s.l2 > release : s.l2 >= press;
    const r2Held = s.r2Held ? s.r2 > release : s.r2 >= press;
    s.l2Pressed = edges && l2Held && !s.l2Held;
    s.l2Released = edges && !l2Held && s.l2Held;
    s.l2Held = l2Held;
    s.r2Pressed = edges && r2Held && !s.r2Held;
    s.r2Released = edges && !r2Held && s.r2Held;
    s.r2Held = r2Held;

    const now = nowMs();
    if (
      anyHeld ||
      s.l2 > ACTIVITY_TRIGGER ||
      s.r2 > ACTIVITY_TRIGGER ||
      Math.hypot(raw.lx, raw.ly) > ACTIVITY_STICK ||
      Math.hypot(raw.rx, raw.ry) > ACTIVITY_STICK
    ) {
      this.lastInputTime = now;
    }
    this.active = now - this.lastInputTime < ACTIVE_WINDOW_MS;
  }

  /**
   * Choose the pad to read. The current pad is kept; a different pad takes over the moment
   * one of its buttons goes down ("last device used wins"), which also keeps a phantom
   * device in slot 0 from hiding the real controller.
   */
  _pickPad() {
    let pads = null;
    try {
      pads =
        typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function'
          ? navigator.getGamepads()
          : null;
    } catch (e) {
      pads = null; // blocked by a permissions policy
    }
    if (!pads) return null;

    const down = this._padDown;
    let current = null;
    let first = null;
    let woke = null;
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (!pad || pad.connected === false) {
        down[i] = false;
        continue;
      }
      const isDown = anyButtonDown(pad);
      if (isDown && !down[i] && pad.index !== this._index && !woke) woke = pad;
      down[i] = isDown;
      if (!first) first = pad;
      if (pad.index === this._index) current = pad;
    }
    return woke || current || first;
  }

  _adoptPad(pad) {
    this._resetState();
    this._index = pad.index;
    this._padId = pad.id;
    this.kind = detectKind(pad.id);
    this.name = describePad(pad.id, this.kind);
    this._isSony = this.kind === 'dualsense' || this.kind === 'dualshock4';
    this._rawTrust.l = false;
    this._rawTrust.r = false;
    this._freshPad = true;
    this.connected = true;
  }

  /** No pad (any more): everything returns to neutral. No `released` events are emitted. */
  _clearPad() {
    if (this.connected) this._resetState();
    this.connected = false;
    this.active = false;
    this.kind = null;
    this.name = '';
    this._index = -1;
    this._padId = '';
    this._pad = null;
  }

  _resetState() {
    const s = this.state;
    s.moveX = s.moveY = s.lookX = s.lookY = s.l2 = s.r2 = 0;
    s.l2Pressed = s.r2Pressed = s.l2Released = s.r2Released = s.l2Held = s.r2Held = false;
    for (let i = 0; i < BUTTON_KEYS.length; i++) {
      const key = BUTTON_KEYS[i];
      s.buttons[key] = s.pressed[key] = s.released[key] = false;
    }
  }

  // ── Output ───────────────────────────────────────────────────────────────

  /**
   * Rumble for `ms` milliseconds. `weak` drives the small high-frequency motor, `strong`
   * the heavy low-frequency one, both 0..1. A new call replaces the one in progress;
   * rumble(0, 0, 0) stops it.
   */
  rumble(weak, strong, ms = 100) {
    weak = clamp01(Number(weak));
    strong = clamp01(Number(strong));
    ms = Math.min(MAX_RUMBLE_MS, Math.max(0, Number(ms) || 0));

    if (this._hidOutputActive()) {
      const left = ms > 0 ? Math.round(strong * 255) : 0;
      const right = ms > 0 ? Math.round(weak * 255) : 0;
      this._rumbleUntil = left || right ? nowMs() + ms : 0;
      if (left !== this._out.motorLeft || right !== this._out.motorRight) {
        this._out.motorLeft = left;
        this._out.motorRight = right;
        this._dirty = true;
      }
      this._schedule(); // also (re)arms the timeout that zeroes the motors
      return;
    }

    const pad = this._pad;
    if (!pad) return;
    try {
      const actuator = pad.vibrationActuator;
      if (actuator && typeof actuator.playEffect === 'function') {
        let result;
        if (ms > 0 && (weak > 0 || strong > 0)) {
          result = actuator.playEffect('dual-rumble', {
            startDelay: 0,
            duration: ms,
            weakMagnitude: weak,
            strongMagnitude: strong,
          });
        } else if (typeof actuator.reset === 'function') {
          result = actuator.reset();
        }
        if (result && result.catch) result.catch(noop);
      } else if (pad.hapticActuators && pad.hapticActuators[0] && pad.hapticActuators[0].pulse) {
        // Older Firefox: a single-motor pulse.
        const result = pad.hapticActuators[0].pulse(Math.max(weak, strong), ms);
        if (result && result.catch) result.catch(noop);
      }
    } catch (e) {
      // No usable actuator: rumble is a no-op.
    }
  }

  /**
   * Ask for WebHID access to a DualSense. MUST be called from a user gesture (click / key
   * press) the first time; resolves true once output reports can be sent, false otherwise.
   * Never throws.
   */
  async connectHID() {
    if (this._disposed) return false;
    if (!this.hidSupported) {
      this.hidError = 'unsupported';
      return false;
    }
    this._hidWanted = true;
    try {
      if (this._hidOpening) await this._hidOpening;
      if (this.hidConnected) return true;
      // A pad granted in an earlier session needs no prompt. The awaits before
      // requestDevice() are fine: the gesture's transient activation lasts a few seconds.
      let device = pickDualSense(await navigator.hid.getDevices());
      if (!device) {
        device = pickDualSense(await navigator.hid.requestDevice({ filters: DUALSENSE_HID_FILTERS }));
      }
      if (this._disposed) return false;
      if (!device) {
        this.hidError = 'cancelled'; // chooser dismissed or no DualSense attached
        return false;
      }
      if (this._hidOpening) await this._hidOpening; // an automatic reconnect got there first
      if (this.hidConnected) return true;
      return await this._openDeduped(device);
    } catch (e) {
      this.hidError = 'failed'; // no user gesture, blocked by policy, ...
      return false;
    }
  }

  /** Release the triggers, stop HID rumble and close the device; also stops auto-reconnect. */
  disconnectHID() {
    this._hidWanted = false;
    this._releaseHID();
  }

  /**
   * Adaptive trigger effect for side 'L' or 'R' (see encodeTriggerEffect for the effects).
   * The effect is remembered and applied whenever a DualSense is open over WebHID.
   */
  setTrigger(side, effect) {
    const s = normalizeSide(side);
    if (!s) return;
    const bytes = encodeTriggerEffect(effect);
    this._triggerBase[s] = bytes;
    if (!this._kickUntil[s]) this._setWireTrigger(s, bytes); // a running kick restores it later
  }

  /** Lightbar colour, components 0..255. */
  setLightbar(r, g, b) {
    const rgb = [clampInt(r, 0, 255, 0), clampInt(g, 0, 255, 0), clampInt(b, 0, 255, 0)];
    const old = this._out.lightbar;
    if (old && old[0] === rgb[0] && old[1] === rgb[1] && old[2] === rgb[2]) return;
    this._out.lightbar = rgb;
    this._markDirty();
  }

  /** Player LEDs under the touchpad: bits 0..4 = left to right; bit 5 = no fade. */
  setPlayerLeds(mask) {
    const value = clampInt(mask, 0, 0x3f, 0) & 0x3f;
    if (this._out.playerLeds === value) return;
    this._out.playerLeds = value;
    this._markDirty();
  }

  /**
   * Short trigger "kick": vibrate one trigger for `ms`, then restore the effect set with
   * setTrigger(). No-op without WebHID.
   * @param {'L'|'R'} side
   * @param {number} [ms=80]
   * @param {number} [strength=8] 0..8
   * @param {number} [frequency=40] Hz
   */
  kick(side, ms = KICK_DEFAULT_MS, strength = 8, frequency = KICK_DEFAULT_HZ) {
    const s = normalizeSide(side);
    if (!s || !this._hidOutputActive()) return;
    const amplitude = clampInt(strength, 0, 8, 8);
    const duration = Math.min(KICK_MAX_MS, Number(ms) || 0);
    if (amplitude === 0 || duration <= 0) return;
    const hz = clampInt(frequency, 1, 255, KICK_DEFAULT_HZ);
    this._kickUntil[s] = nowMs() + duration;
    this._setWireTrigger(s, encodeTriggerEffect({ mode: 'vibration', start: 0, amplitude, frequency: hz }));
    this._schedule(); // arm the timeout that restores the base effect
  }

  /** Remove listeners, stop outputs and close the HID device. The object is dead afterwards. */
  dispose() {
    if (this._disposed) return;
    this.rumble(0, 0, 0);
    this._disposed = true;
    if (typeof window !== 'undefined' && window.removeEventListener) {
      window.removeEventListener('gamepadconnected', this._onGamepadConnected);
      window.removeEventListener('gamepaddisconnected', this._onGamepadDisconnected);
    }
    if (this.hidSupported) {
      try {
        navigator.hid.removeEventListener('connect', this._onHidConnect);
        navigator.hid.removeEventListener('disconnect', this._onHidDisconnect);
      } catch (e) {
        // nothing to remove
      }
    }
    this._releaseHID();
    this._clearPad();
  }

  // ── HID plumbing ─────────────────────────────────────────────────────────

  /** HID output is used when a DualSense is open and the pad in use is not a different brand. */
  _hidOutputActive() {
    return this.hidConnected && (this.kind === 'dualsense' || this.kind === null);
  }

  /** Reopen an already-granted DualSense without a prompt (getDevices needs no gesture). */
  _autoConnectHID() {
    if (!this.hidSupported || this._disposed || !this._hidWanted) return;
    if (this.hidConnected || this._hidOpening) return;
    try {
      navigator.hid
        .getDevices()
        .then((devices) => {
          const device = pickDualSense(devices);
          if (!device || this._disposed || !this._hidWanted) return undefined;
          if (this.hidConnected || this._hidOpening) return undefined;
          return this._openDeduped(device);
        })
        .catch(noop);
    } catch (e) {
      // WebHID unavailable in this context
    }
  }

  _openDeduped(device) {
    const opening = this._openHID(device).catch(() => {
      this.hidError = 'failed'; // device.open() rejected: busy, unplugged, ...
      return false;
    });
    this._hidOpening = opening;
    opening.then(() => {
      if (this._hidOpening === opening) this._hidOpening = null;
    });
    return opening;
  }

  async _openHID(device) {
    if (!device.opened) await device.open();
    let reason = 'failed';
    try {
      let transport = detectTransport(device);

      // One live input report settles what the descriptor leaves open: the transport when
      // the descriptor was inconclusive, and the report mode of a Bluetooth pad.
      let live = null;
      const wantMode = this.hidBluetooth !== true && this.hidBluetooth !== false; // 'auto'
      if (!transport || (transport === 'bluetooth' && wantMode)) {
        live = await nextInputReport(device, INPUT_SNIFF_MS);
      }
      if (!transport && live) {
        transport = live.id === REPORT_ID_BT || live.length < 63 ? 'bluetooth' : 'usb';
      }
      if (!transport) throw new Error('unknown DualSense transport');

      // Bluetooth safety gate. A Bluetooth DualSense starts in a "simple" mode where input
      // arrives as report 0x01, the only input report whose sticks and buttons the HID
      // descriptor describes, and therefore the one a descriptor-driven Gamepad API
      // backend decodes (Chromium has no DualSense-specific parser). Talking to the pad
      // (reading feature reports and, as far as is known, sending output report 0x31)
      // switches it to its full mode: input moves to the vendor-defined report 0x31 and
      // such a backend stops seeing input. This module reads input from the Gamepad API
      // only, so by default ('auto') it never flips the pad itself: Bluetooth is used only
      // when the pad ALREADY sends report 0x31 (the OS driver or another program switched
      // it), where our reports cannot change anything. hidBluetooth = true skips the
      // check, false refuses Bluetooth. USB has a single input report and is unaffected.
      if (transport === 'bluetooth') {
        const alreadyFull = !!live && live.id === REPORT_ID_BT;
        if (this.hidBluetooth === false || (this.hidBluetooth !== true && !alreadyFull)) {
          reason = 'bluetooth';
          throw new Error('Bluetooth DualSense left untouched');
        }
      }

      const updateVersion = await readUpdateVersion(device);
      if (this._disposed || !this._hidWanted) {
        reason = null; // dispose() or disconnectHID() while opening: not an error
        throw new Error('cancelled');
      }

      this.hidError = null;
      this._hid = device;
      this.hidTransport = transport;
      this._usbSize = usbPayloadSize(device);
      // The Edge always uses the v2 rumble flag; the original pad from a 2021 firmware on.
      // Unknown firmware (0) falls back to the legacy flag, which every firmware accepts.
      this._out.rumbleV2 =
        device.productId === DUALSENSE_EDGE_PRODUCT_ID || updateVersion >= RUMBLE_V2_MIN_UPDATE_VERSION;
      this._seq = 0;
      this._sending = false;
      this._hidFailures = 0;
      this._lastSendAt = -Infinity;
      this._lightbarSetupPending = true;
      this.hidConnected = true;
      this._markDirty(); // push the complete desired state (clears stale trigger effects too)
      return true;
    } catch (e) {
      this.hidError = reason;
      closeQuietly(device);
      return false;
    }
  }

  /** Forget the HID device (unplugged, failed, or released). Desired effects are kept. */
  _dropHID() {
    const device = this._hid;
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    this._hid = null;
    this.hidConnected = false;
    this.hidTransport = null;
    this._sending = false;
    // Transient outputs do not survive a reconnect; the base trigger effects and LEDs do.
    this._rumbleUntil = 0;
    this._out.motorLeft = 0;
    this._out.motorRight = 0;
    this._kickUntil.L = 0;
    this._kickUntil.R = 0;
    this._out.triggerL = this._triggerBase.L;
    this._out.triggerR = this._triggerBase.R;
    return device;
  }

  /** Best effort: leave the pad with free triggers and silent motors, then close it. */
  _releaseHID() {
    const transport = this.hidTransport;
    const seq = this._seq;
    const usbSize = this._usbSize;
    const rumbleV2 = this._out.rumbleV2;
    const device = this._dropHID();
    if (!device) return;
    let sent = null;
    try {
      const off = encodeTriggerEffect(null);
      const data = buildDualSenseReport(
        transport,
        { motorLeft: 0, motorRight: 0, rumbleV2, triggerL: off, triggerR: off, lightbar: null, playerLeds: null },
        seq,
        usbSize,
      );
      sent = device.sendReport(transport === 'bluetooth' ? REPORT_ID_BT : REPORT_ID_USB, data);
    } catch (e) {
      sent = null;
    }
    Promise.resolve(sent)
      .catch(noop)
      .then(() => closeQuietly(device));
  }

  _setWireTrigger(side, bytes) {
    const key = side === 'L' ? 'triggerL' : 'triggerR';
    if (bytesEqual(this._out[key], bytes)) return;
    this._out[key] = bytes;
    this._markDirty();
  }

  _markDirty() {
    this._dirty = true;
    this._schedule();
  }

  /**
   * Output reports are coalesced: setters only change the desired state and mark it dirty.
   * One timer wakes up for whichever comes first: the next free send slot (when dirty), the
   * end of the current rumble, or the end of a trigger kick.
   */
  _schedule() {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (!this._hid) return;
    let at = Infinity;
    if (this._sending) {
      // The send's completion calls _schedule() again; this is only a watchdog for a send
      // that never settles (e.g. a Bluetooth pad that walked out of range).
      at = this._lastSendAt + HID_SEND_TIMEOUT_MS;
    } else {
      if (this._dirty) at = this._lastSendAt + HID_MIN_INTERVAL_MS;
      if (this._rumbleUntil) at = Math.min(at, this._rumbleUntil);
      if (this._kickUntil.L) at = Math.min(at, this._kickUntil.L);
      if (this._kickUntil.R) at = Math.min(at, this._kickUntil.R);
    }
    if (at === Infinity) return;
    this._timer = setTimeout(this._onTimer, Math.max(0, at - nowMs()));
  }

  _onTimer() {
    this._timer = null;
    const now = nowMs();

    // Timers may fire a hair early; 1 ms of slack avoids a pointless second wake-up.
    if (this._sending && now >= this._lastSendAt + HID_SEND_TIMEOUT_MS - 1) this._sending = false;

    if (this._rumbleUntil && now >= this._rumbleUntil - 1) {
      this._rumbleUntil = 0;
      if (this._out.motorLeft || this._out.motorRight) {
        this._out.motorLeft = 0;
        this._out.motorRight = 0;
        this._dirty = true;
      }
    }
    this._endKick('L', now);
    this._endKick('R', now);

    if (this._dirty && this._hid && !this._sending && now - this._lastSendAt >= HID_MIN_INTERVAL_MS - 1) {
      this._send(now);
    }
    this._schedule();
  }

  /** A finished kick puts the effect from setTrigger() back on the wire. */
  _endKick(side, now) {
    if (!this._kickUntil[side] || now < this._kickUntil[side] - 1) return;
    this._kickUntil[side] = 0;
    const key = side === 'L' ? 'triggerL' : 'triggerR';
    if (bytesEqual(this._out[key], this._triggerBase[side])) return;
    this._out[key] = this._triggerBase[side];
    this._dirty = true;
  }

  _send(now) {
    const device = this._hid;
    const transport = this.hidTransport;
    let data;
    if (this._lightbarSetupPending && this._out.lightbar) {
      // Like the Linux driver: before the first colour, one stand-alone report fades out
      // the power-on / Bluetooth animation, which otherwise overrides the lightbar. The
      // state stays dirty, so the real snapshot follows in the next send slot.
      this._lightbarSetupPending = false;
      data = buildDualSenseReport(transport, { lightbarSetupOnly: true }, this._seq, this._usbSize);
    } else {
      this._dirty = false;
      data = buildDualSenseReport(transport, this._out, this._seq, this._usbSize);
    }
    this._seq = (this._seq + 1) & 0x0f;
    this._lastSendAt = now;
    this._sending = true;

    let sent;
    try {
      sent = device.sendReport(transport === 'bluetooth' ? REPORT_ID_BT : REPORT_ID_USB, data);
    } catch (e) {
      sent = Promise.reject(e);
    }
    Promise.resolve(sent).then(
      () => {
        if (this._hid !== device) return; // dropped or replaced while the report was in flight
        this._hidFailures = 0;
        this._sending = false;
        this._schedule();
      },
      () => {
        if (this._hid !== device) return;
        this._sending = false;
        if (++this._hidFailures >= HID_MAX_FAILURES || device.opened === false) {
          // Unplugged or powered off: fall back to the Gamepad API paths.
          this._dropHID();
          closeQuietly(device);
          return;
        }
        this._dirty = true; // retry in the next slot
        this._schedule();
      },
    );
  }
}
