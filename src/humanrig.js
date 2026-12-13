// Skeleton of the procedural human: every joint is axis-aligned with character space in the T-pose
// (+X = the character's left, +Y up, +Z forward, metres), so a bone's local rotation is simply a
// rotation in its parent's frame. Bone names follow the usual humanoid convention.
import * as THREE from 'three';

const V3 = THREE.Vector3;
const DEG = Math.PI / 180;

// [name, parent, T-pose position]
const CENTER = [
  ['Hips', null, [0, 0.975, 0]],
  ['Spine', 'Hips', [0, 1.075, -0.006]],
  ['Spine1', 'Spine', [0, 1.195, -0.012]],
  ['Spine2', 'Spine1', [0, 1.315, -0.014]],
  ['Neck', 'Spine2', [0, 1.495, -0.012]],
  ['Head', 'Neck', [0, 1.585, 0.004]],
  ['HeadTop_End', 'Head', [0, 1.8, 0]],
  ['Jaw', 'Head', [0, 1.63, 0.01]],
];

const WRIST = [0.728, 1.45, -0.018];
function finger(name, base, lens, splay, drop = 0) {
  // joints laid out along +X from `base`, fanned by `splay` degrees about Y
  const c = Math.cos(splay * DEG), s = Math.sin(splay * DEG);
  const out = [];
  let d = 0;
  let parent = 'LeftHand';
  for (let i = 0; i < 4; i++) {
    out.push([`LeftHand${name}${i + 1}`, parent, [base[0] + d * c, base[1] - d * drop, base[2] - d * s]]);
    parent = `LeftHand${name}${i + 1}`;
    d += lens[i] ?? 0;
  }
  return out;
}

const LEFT = [
  ['LeftEye', 'Head', [0.0315, 1.686, 0.0705]],
  ['LeftLid', 'Head', [0.0315, 1.686, 0.0705]],
  ['LeftBrow', 'Head', [0.03, 1.708, 0.088]],
  ['LeftShoulder', 'Spine2', [0.03, 1.448, -0.012]],
  ['LeftArm', 'LeftShoulder', [0.188, 1.45, -0.018]],
  ['LeftForeArm', 'LeftArm', [0.468, 1.45, -0.018]],
  ['LeftForeArmRoll', 'LeftForeArm', [0.6, 1.45, -0.018]],
  ['LeftHand', 'LeftForeArm', WRIST],
  ['LeftHandThumb1', 'LeftHand', [0.752, 1.442, 0.006]],
  ['LeftHandThumb2', 'LeftHandThumb1', [0.784, 1.436, 0.036]],
  ['LeftHandThumb3', 'LeftHandThumb2', [0.809, 1.432, 0.057]],
  ['LeftHandThumb4', 'LeftHandThumb3', [0.83, 1.43, 0.072]],
  ...finger('Index', [0.826, 1.449, 0.012], [0.042, 0.025, 0.022], -5),
  ...finger('Middle', [0.832, 1.45, -0.012], [0.046, 0.028, 0.023], -0.5),
  ...finger('Ring', [0.826, 1.449, -0.035], [0.042, 0.026, 0.022], 4.5),
  ...finger('Pinky', [0.815, 1.447, -0.056], [0.033, 0.02, 0.02], 10),
  ['LeftUpLeg', 'Hips', [0.094, 0.925, 0]],
  ['LeftLeg', 'LeftUpLeg', [0.1, 0.5, 0.004]],
  ['LeftFoot', 'LeftLeg', [0.1, 0.088, -0.02]],
  ['LeftToeBase', 'LeftFoot', [0.1, 0.022, 0.112]],
  ['LeftToe_End', 'LeftToeBase', [0.1, 0.018, 0.195]],
];

// bind pose = relaxed A-pose (local Euler XYZ, degrees) so shoulders and fingers deform well
const BIND_ROT = {
  LeftArm: [0, 0, -40],
  LeftForeArm: [0, -14, 0],
};
for (const f of ['Index', 'Middle', 'Ring', 'Pinky']) {
  BIND_ROT[`LeftHand${f}1`] = [0, 0, -10];
  BIND_ROT[`LeftHand${f}2`] = [0, 0, -14];
  BIND_ROT[`LeftHand${f}3`] = [0, 0, -9];
}

const swap = (s) => (s && s.startsWith('Left') ? 'Right' + s.slice(4) : s);
export const mirrorName = (s) => (!s ? s : s.startsWith('Left') ? 'Right' + s.slice(4) : s.startsWith('Right') ? 'Left' + s.slice(5) : s);

function build() {
  const defs = [
    ...CENTER,
    ...LEFT,
    ...LEFT.map(([n, p, pos]) => [swap(n), swap(p), [-pos[0], pos[1], pos[2]]]),
  ];
  const names = defs.map((d) => d[0]);
  const index = new Map(names.map((n, i) => [n, i]));
  const parents = defs.map((d) => (d[1] ? index.get(d[1]) : -1));
  const tpos = new Map(defs.map((d) => [d[0], new V3(...d[2])]));
  const local = defs.map((d, i) => (parents[i] < 0 ? tpos.get(d[0]).clone() : tpos.get(d[0]).clone().sub(tpos.get(d[1]))));
  const bindQ = names.map((n) => {
    const left = n.startsWith('Right') ? 'Left' + n.slice(5) : n;
    const e = BIND_ROT[left];
    if (!e) return new THREE.Quaternion();
    const m = n.startsWith('Right') ? [e[0], -e[1], -e[2]] : e;
    return new THREE.Quaternion().setFromEuler(new THREE.Euler(m[0] * DEG, m[1] * DEG, m[2] * DEG, 'XYZ'));
  });
  const one = new V3(1, 1, 1);
  const bindWorld = [];
  for (let i = 0; i < names.length; i++) {
    const m = new THREE.Matrix4().compose(local[i], bindQ[i], one);
    if (parents[i] >= 0) m.premultiply(bindWorld[parents[i]]);
    bindWorld.push(m);
  }
  const bind = new Map(names.map((n, i) => [n, bindWorld[i]]));
  const bindPos = new Map(names.map((n, i) => [n, new V3().setFromMatrixPosition(bindWorld[i])]));
  // tail = first child (or a short extension along the parent's direction)
  const tails = new Map();
  for (let i = 0; i < names.length; i++) {
    let child = -1;
    const pref = { LeftHand: 'LeftHandMiddle1', RightHand: 'RightHandMiddle1', Head: 'HeadTop_End', Hips: 'Spine', Spine2: 'Neck', LeftForeArm: 'LeftHand', RightForeArm: 'RightHand' }[names[i]];
    if (pref) child = index.get(pref);
    else child = parents.indexOf(i);
    if (child >= 0) tails.set(names[i], bindPos.get(names[child]));
    else {
      const p = parents[i];
      const dir = bindPos.get(names[i]).clone().sub(bindPos.get(names[p])).normalize();
      tails.set(names[i], bindPos.get(names[i]).clone().addScaledVector(dir, 0.03));
    }
  }
  return {
    names, index, parents, tpos, local, bindQ, bindWorld, bind, bindPos, tails,
    boneInverses: bindWorld.map((m) => m.clone().invert()),
  };
}

export const RIG = build();

// Instantiate a live skeleton (bones start in the T-pose: all local rotations identity).
export function createSkeleton() {
  const bones = RIG.names.map((n, i) => {
    const b = new THREE.Bone();
    b.name = n;
    b.position.copy(RIG.local[i]);
    return b;
  });
  for (let i = 0; i < bones.length; i++) if (RIG.parents[i] >= 0) bones[RIG.parents[i]].add(bones[i]);
  const skeleton = new THREE.Skeleton(bones, RIG.boneInverses.map((m) => m.clone()));
  const map = new Map(bones.map((b) => [b.name, b]));
  return { bones, skeleton, map, root: bones[0] };
}

// chains used for automatic skin weights (joint blend half-widths in metres)
function sideChains(L) {
  const P = L ? 'Left' : 'Right', p = L ? 'L' : 'R';
  const c = {};
  c['arm' + p] = { bones: ['Spine2', P + 'Shoulder', P + 'Arm', P + 'ForeArm', P + 'Hand'], half: [0.05, 0.06, 0.042, 0.022], roll: { bone: P + 'ForeArmRoll', from: P + 'ForeArm' } };
  c['leg' + p] = { bones: ['Hips', P + 'UpLeg', P + 'Leg', P + 'Foot'], half: [0.065, 0.05, 0.035] };
  c['toe' + p] = { bones: [P + 'Foot', P + 'ToeBase'], half: [0.022] };
  for (const f of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) {
    c[f.toLowerCase() + p] = {
      bones: [P + 'Hand', `${P}Hand${f}1`, `${P}Hand${f}2`, `${P}Hand${f}3`],
      half: f === 'Thumb' ? [0.014, 0.009, 0.007] : [0.011, 0.007, 0.006],
    };
  }
  return c;
}
export const CHAINS = {
  torso: { bones: ['Hips', 'Spine', 'Spine1', 'Spine2'], half: [0.055, 0.055, 0.055] },
  neck: { bones: ['Spine2', 'Neck', 'Head'], half: [0.04, 0.03] },
  ...sideChains(true),
  ...sideChains(false),
};
