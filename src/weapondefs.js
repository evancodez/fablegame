// Weapon definitions: pure data, no three.js. Shared by the player's weapon controller, NPC AI,
// HUD and audio. Units: metres, seconds, radians. Poses are [x, y, z, rx, ry, rz] of the gun origin
// in camera space (rotation order YXZ).

// 1 = the quiet option, 2 and 3 wake the house
export const WEAPON_ORDER = ['pistol', 'rifle', 'shotgun'];

export const WEAPONS = {
  // ---------------------------------------------------------------------------------------------
  rifle: {
    kind: 'rifle',
    slot: 1,
    name: 'KH-15 carbine',
    loudness: 90,
    label: '5.56',
    caliber: '5.56x45',
    action: 'gas', // gas | slide | pump
    magSize: 30,
    chamber: 1,
    rpm: 720,
    modes: ['auto', 'semi'],
    fireBuffer: 0, // s a trigger press is remembered while the action cycles
    lowAmmo: 6,

    // ballistics
    pellets: 1,
    energy: 1.0, // per projectile, relative to 5.56
    muzzleVelocity: 900,
    range: 300,
    spreadHip: 0.0105, // cone radius
    spreadAds: 0.0011,
    spreadMove: 0.0016, // + per m/s of movement
    spreadAir: 0.02, // + while airborne
    bloom: { hip: 0.0032, ads: 0.0011, max: 0.02, decay: 7 },
    heat: 0.05, // barrel heat per shot (smoke wisps above 0.45)
    tracer: 1, // probability per projectile

    recoil: {
      pitch: 0.24, pitchRand: 0.07, // view kick (velocity fed to the camera spring)
      yaw: 0.17, yawBias: 0.42, // (rand - bias) * yaw
      first: 1.25, // multiplier on the first shot of a burst
      adsCtl: 0.28, crouchCtl: 0.18, // recoil reduction when aiming / crouched
      climb: 0.0012, wander: 0.0016, // permanent aim drift per shot
      shake: 0.0045, shakeMax: 0.012,
      fov: 0.55, punch: 0.22, punchMax: 0.5,
      adsKick: 0.5, // viewmodel kick multiplier at full ADS
      kickZ: [1.25, 0.35], kickY: [0.12, 0.1], // viewmodel impulses: [base, random]
      kickPitch: [1.9, 0.7], kickYaw: 1.3, kickRoll: 2.6,
      springPos: [420, 27], springRot: [330, 21], // [stiffness, damping]
    },

    handling: {
      adsSpeed: 13, zoom: 1, // zoom scales the player's ADS amount (fov / sensitivity / speed)
      adsSway: 0.35, hipFade: 0.86,
      swayRot: 1, swayPos: 1, bob: 1, breathe: 1,
      swaySpring: [140, 17], swayPosSpring: [120, 15],
      lower: 0.3, raise: 0.3,
    },

    view: {
      hip: [0.079, -0.094, -0.232, 0.004, 0.042, 0.03],
      adsZ: -0.178, // ADS pose is [0, -sightHeight, adsZ, 0, 0, 0]
      sprint: [0.045, -0.125, -0.19, -0.22, 0.86, 0.34],
      reload: [0.012, -0.062, -0.205, 0.33, 0.36, -0.62],
      low: [0.1, -0.36, -0.16, -0.85, 0.35, 0.25],
    },

    reload: {
      type: 'mag',
      time: 2.3, timeEmpty: 2.85,
      out: 0.5, show: 0.92, in: 1.5, bolt: 2.05, // magazine out / new one appears / seated / bolt released
      blendIn: 0.38, blendOut: 0.48, // reload pose fade in / out
    },

    cycle: { time: 0.075, travel: 0.07, lock: 0.86 }, // bolt carrier
    eject: { casing: 'rifle', right: [2.6, 1.5], up: [1.1, 1.1], back: [0.5, 1.0] },
    flash: { scale: 1, ports: true, light: [8, 4.5], smoke: 2 }, // light: candela range at the muzzle (see Weapon.flashLight)

    sounds: {
      shot: 'shot', dry: 'dry', mode: 'selector', reloadStart: 'reloadStart',
      magOut: 'magOut', magIn: 'magIn', bolt: 'boltRelease',
      casing: 'casing', magDrop: 'magDrop', holster: 'holster', draw: 'draw',
    },

    // hints for NPC shooters
    ai: { burst: [2, 5], burstPause: [0.5, 1.2], spread: 0.03, reloadTime: 2.6, idealRange: [6, 40] },
  },

  // ---------------------------------------------------------------------------------------------
  pistol: {
    kind: 'pistol',
    slot: 2,
    name: 'KH-9 suppressed pistol',
    suppressed: true,
    loudness: 9, // metres at which people hear the shot (walls and closed doors cut it further)
    label: '9MM',
    caliber: '9x19',
    action: 'slide',
    magSize: 17,
    chamber: 1,
    rpm: 420, // mechanical ceiling for fast semi-auto fire
    modes: ['semi'],
    fireBuffer: 0.1,
    lowAmmo: 4,

    pellets: 1,
    energy: 0.55,
    muzzleVelocity: 360,
    range: 120,
    spreadHip: 0.012,
    spreadAds: 0.0026,
    spreadMove: 0.0012,
    spreadAir: 0.022,
    bloom: { hip: 0.0055, ads: 0.0024, max: 0.026, decay: 6 },
    heat: 0.03,
    tracer: 0.35,

    recoil: {
      pitch: 0.4, pitchRand: 0.1,
      yaw: 0.22, yawBias: 0.5,
      first: 1,
      adsCtl: 0.22, crouchCtl: 0.15,
      climb: 0.0018, wander: 0.0022,
      shake: 0.0038, shakeMax: 0.011,
      fov: 0.4, punch: 0.14, punchMax: 0.4,
      adsKick: 0.62,
      kickZ: [0.85, 0.25], kickY: [0.32, 0.14],
      kickPitch: [3.6, 1.0], kickYaw: 1.5, kickRoll: 2.2, // light gun: sharp muzzle flip
      springPos: [520, 27], springRot: [300, 17],
    },

    handling: {
      adsSpeed: 17, zoom: 0.55,
      adsSway: 0.45, hipFade: 0.8,
      swayRot: 1.25, swayPos: 0.8, bob: 0.85, breathe: 1.25,
      swaySpring: [190, 19], swayPosSpring: [150, 16],
      lower: 0.24, raise: 0.26,
    },

    view: {
      // the arms are life-size, so the pistol sits where real extended arms put it
      hip: [0.07, -0.105, -0.36, 0.012, 0.05, 0.02],
      adsZ: -0.41,
      sprint: [0.05, -0.15, -0.25, -0.55, 0.45, 0.2],
      reload: [0.012, -0.03, -0.265, 0.5, 0.26, -0.72],
      low: [0.07, -0.3, -0.2, -0.75, 0.1, 0.15],
    },

    reload: {
      type: 'mag',
      time: 1.55, timeEmpty: 1.95,
      out: 0.3, show: 0.58, in: 1.04, bolt: 1.5, // bolt = slide release
      blendIn: 0.26, blendOut: 0.4,
    },

    cycle: { time: 0.062, travel: 0.045, lock: 0.93 }, // slide
    eject: { casing: 'pistol', right: [1.7, 1.0], up: [1.5, 1.0], back: [0.3, 0.8] },
    flash: { scale: 0.2, ports: false, light: [0.3, 0.12], smoke: 2 }, // the can swallows the flash, not the gas

    sounds: {
      shot: 'pistolSup', dry: 'dry', mode: 'selector', reloadStart: 'reloadStart',
      magOut: 'pistolMagOut', magIn: 'pistolMagIn', bolt: 'pistolSlide',
      casing: 'casing', magDrop: 'magDrop', holster: 'holster', draw: 'draw',
    },

    ai: { burst: [1, 3], burstPause: [0.35, 0.9], spread: 0.04, reloadTime: 1.9, idealRange: [3, 20] },
  },

  // ---------------------------------------------------------------------------------------------
  shotgun: {
    kind: 'shotgun',
    slot: 3,
    name: 'KH-12 pump shotgun',
    loudness: 90,
    label: '12GA',
    caliber: '12 gauge 00 buck',
    action: 'pump',
    magSize: 7, // tube
    chamber: 1,
    rpm: 125, // one shot per pump cycle
    modes: ['pump'], // hold the trigger to fire again as soon as the action is closed
    fireBuffer: 0.2,
    lowAmmo: 2,

    pellets: 8,
    energy: 0.32, // per pellet
    muzzleVelocity: 400,
    range: 60,
    spreadHip: 0.036, // pattern cone radius (per pellet)
    spreadAds: 0.027,
    spreadMove: 0.0012, // aim error of the whole pattern
    spreadAir: 0.02,
    bloom: { hip: 0.006, ads: 0.003, max: 0.012, decay: 5 },
    heat: 0.16,
    tracer: 0.5,

    recoil: {
      pitch: 1.05, pitchRand: 0.2,
      yaw: 0.5, yawBias: 0.45,
      first: 1,
      adsCtl: 0.2, crouchCtl: 0.15,
      climb: 0.004, wander: 0.004,
      shake: 0.016, shakeMax: 0.03,
      fov: 1.6, punch: 0.42, punchMax: 0.6,
      adsKick: 0.42,
      kickZ: [2.7, 0.5], kickY: [0.5, 0.2],
      kickPitch: [4.6, 1.0], kickYaw: 2.2, kickRoll: 4.2,
      springPos: [300, 23], springRot: [230, 18],
    },

    handling: {
      adsSpeed: 10.5, zoom: 0.7,
      adsSway: 0.4, hipFade: 0.84,
      swayRot: 1.15, swayPos: 1.2, bob: 1.15, breathe: 0.9,
      swaySpring: [115, 16], swayPosSpring: [100, 14],
      lower: 0.32, raise: 0.34,
    },

    view: {
      hip: [0.084, -0.088, -0.268, 0.004, 0.04, 0.03],
      adsZ: -0.3, // the wrist of the stock (firing hand) ~9 cm ahead of the eye, as on the rifle
      sprint: [0.05, -0.125, -0.24, -0.22, 0.86, 0.34],
      reload: [0.035, -0.05, -0.27, 0.42, 0.3, -1.3],
      low: [0.1, -0.38, -0.2, -0.85, 0.35, 0.25],
    },

    reload: {
      type: 'shell',
      in: 0.34, // raise into the loading position
      shell: 0.5, // per shell
      insert: 0.3, // moment within a shell cycle the shell goes home
      rack: 0.46, // only when the chamber was empty
      out: 0.3,
    },

    // pump cycle after a shot: wait for the recoil, rack back (hull ejects at the end of the back
    // stroke), short dwell, rack forward (next shell chambers), settle. 0.45 s in total. The 'pump'
    // sound is started with the back stroke; its two clacks land about 0.07 s and 0.32 s later.
    pump: { delay: 0.09, back: 0.1, hold: 0.06, fwd: 0.16, settle: 0.04, travel: 0.095 },
    eject: { casing: 'shotgun', right: [2.1, 0.9], up: [0.7, 0.6], back: [0.2, 0.6] },
    flash: { scale: 1.35, ports: false, light: [12, 6.5], smoke: 5 },

    sounds: {
      shot: 'shotgunShot', dry: 'dry', mode: 'selector', reloadStart: 'reloadStart',
      pump: 'pump', shellInsert: 'shellInsert',
      casing: 'shellDrop', holster: 'holster', draw: 'draw',
    },

    ai: { burst: [1, 1], burstPause: [0.9, 1.6], spread: 0.02, reloadTime: 0.55, idealRange: [2, 14] },
  },
};

// Time (s) the pump action needs after a shot before the next one.
export function pumpCycleTime(def = WEAPONS.shotgun) {
  const p = def.pump;
  return p ? p.delay + p.back + p.hold + p.fwd + p.settle : 0;
}

// Text for the HUD's fire-mode line, e.g. "AUTO · 5.56".
export function modeLabel(def, mode) {
  return `${String(mode || def.modes[0]).toUpperCase()} · ${def.label}`;
}
