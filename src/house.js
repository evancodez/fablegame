// The house: a large single-storey brick bungalow on a walled lot, built out of props.
//
//   const house = new House({ gfx, physics, RAPIER, props, surfaceFx });
//   house.build(seed);                 // walls, lintels, sills, ceilings, door leaves, lights, yard
//   house.update(dt, camera.position); // door motors, indoor / ambient factor, flickering lamps
//
// Everything a bullet can hit is a prop (see props.js): wall pieces of at most 3.4 m (one mesh
// each: both faces, reveals, skirting, architraves, window frames), lintels, window sill walls,
// ceilings, door leaves on revolute joints, light fittings. Floors, the roof, gutters and the
// like are plain meshes in house.group.
//
// What the game reads (all filled in by build()):
//   house.bounds { x0, z0, x1, z1 }     the lot (inside of the perimeter wall is 0.12 m less)
//   house.footprint                     the building's outer faces
//   house.playerStart { x, z, yaw }
//   house.rooms    [{ id, name, type, x0, z0, x1, z1, cx, cz, outdoor, doors, windows, neighbors, lit, floor }]
//   house.doors    [{ id, x, z, nx, nz, width, height, roomA, roomB, kind: 'door' | 'open' | 'garage', leaf,
//                     openAmount, isOpen(), setOpen(open, awayFrom?), toggle(awayFrom?), broken, exterior,
//                     outdoor (the four joins between the yards) }]
//   house.windows  [{ id, x, z, nx, nz, width, sill, head, room, outside, depth, frame, frameDepth, glassBottom, mullions }]
//   house.lights   [{ id, room, light, prop, on, setOn(bool), broken }]
//   house.enemySpawns [{ room, x, z, yaw, post, patrol? }]
//   house.roomAt(x, z), house.floorAt(x, z), house.daylightAt(x, z)
//   house.indoor   0 outside .. 1 inside, smoothed          (update(dt, cameraPos))
//   house.ambient  sky light reaching the camera, smoothed: 1 outdoors, about 0.1 .. 0.6 indoors.
//                  Multiply scene.environmentIntensity and the hemisphere light by it so that things
//                  that are not part of the house (people, furniture, the gun) sit in the room's light.
//                  The house's own materials do this per fragment from a baked daylight map and undo
//                  whatever the scene's ambient was scaled by, so they are right either way.
//   house.ambientScale  1; scales the sky light on the house's own surfaces, to taste
//
// Lamps are point lights without shadows; house materials mask each of them with a plan of what it
// can see (walls and door leaves block, redone as doors move), so they do not shine through walls
// on the house itself. Other materials still receive them unmasked.
//
// Plan (north = -Z at the top, the player arrives from the south). Wall centre lines in metres:
//
//        -14.85     -8.6        -2.0              6.0  7.9          14.85
//  -11.85 +----------+-----------+-----------------+----+-------------+
//         | storage  |           |                 |    |    bed2     |
//   -7.3  |          |  kitchen  =     dining      | b  +------+------+
//   -6.5  +---  -----+           |                 | e  | bath1| bath2|
//         | utility  |           |                 | d  +------+------+ -4.5
//   -4.25 |          +---  ------+-----====--------+ h  |             |
//         |          =            hall             = a  =    bed3     |
//   -2.25 |          +--  ----+----====----+--  ---+ l  |             |
//   -1.0  +------  --+        |            |       | l  +-------------+ 0.2
//         |          | study  =   entry    =       =    =             |
//         |  garage  |        |            | living|    |   master    |
//    5.85 +--[    ]--+--------+---[  ]-----+-------+----+-------------+
//                -8.6       -4.8         -1.0
import * as THREE from 'three';
import { mulberry32 } from './proptex.js';
import { houseMaterials, houseUniforms, setHouseTextureAnisotropy } from './housetex.js';
import { MB, WHITE, lin, mulc, buildLeaf, buildFitting } from './houseparts.js';

const DEG = Math.PI / 180;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// ---- dimensions ----------------------------------------------------------------------------------
const CEIL = 2.7; // finished ceiling height
const CEIL_T = 0.12;
const T_EXT = 0.3, T_INT = 0.14;
const HEAD = 2.1, SILL = 0.9;
const LIN = 0.03, LIN_EXT = 0.05, LIN_GAR = 0.04; // door lining thickness
const ARCH_W = 0.07, ARCH_T = 0.016; // architrave
const SKIRT_H = 0.11, SKIRT_T = 0.016;
const FRAME_W = 0.05, FRAME_D = 0.07; // window frame section
const MAX_PIECE = 3.4;
// house outer faces
const HX0 = -15, HX1 = 15, HZ0 = -12, HZ1 = 6;
const LOT = 23; // perimeter wall centre line
const LIGHT_GAIN = 0.5, LIGHT_DECAY = 1.2, LIGHT_DROP = 0.6;
const LAMP_T = 160, LAMP_HALF = 10; // lamp visibility tile: cells across, half its width in metres
// door motors [stiffness, damping] per unit of the leaf's inertia (1/s^2, 1/s):
// being opened or closed (critically damped, about a second), held shut by the latch, hanging free
const DOOR_DRIVE = [22, 9.4], DOOR_LATCH = [30, 10], DOOR_HOLD = [3, 3.5];
const DOOR_ANGDAMP = 1.1;

const TRIM = lin(0xecebe3);
const STONE = lin(0xaaa69c);
const CEIL_COL = lin(0xf1eee6);

// ---- rooms -----------------------------------------------------------------------------------------
// b = [west, east, north, south] wall centre lines; ext = which of those are exterior walls
const ROOM_DEFS = [
  { id: 'garage', name: 'Garage', type: 'garage', b: [-14.85, -8.6, -1.0, 5.85], ext: 'WS', floor: 'concrete', ftint: 0xd8d6d0, wall: { kind: 'block', tint: 0xc6c4bb }, skirting: false },
  { id: 'utility', name: 'Utility room', type: 'utility', b: [-14.85, -8.6, -6.5, -1.0], ext: 'W', floor: 'tile', ftint: 0x9a9f9d, wall: { kind: 'tile', tint: 0xdfe3df, h: 1.2, above: 0xd3d5cc } },
  { id: 'storage', name: 'Storage', type: 'storage', b: [-14.85, -8.6, -11.85, -6.5], ext: 'WN', floor: 'concrete', ftint: 0xcfcbc2, wall: { kind: 'paint', tint: 0xb4aea0 }, skirting: false },
  { id: 'kitchen', name: 'Kitchen', type: 'kitchen', b: [-8.6, -2.0, -11.85, -4.25], ext: 'N', floor: 'tile', ftint: 0xb9a68d, wall: { kind: 'tile', tint: 0xe9e3d2, h: 1.5, above: 0xe2d6a6 } },
  { id: 'dining', name: 'Dining room', type: 'dining', b: [-2.0, 6.0, -11.85, -4.25], ext: 'N', floor: 'wood', wall: { kind: 'paint', tint: 0xc4a089 } },
  { id: 'hall', name: 'Hall', type: 'corridor', b: [-8.6, 6.0, -4.25, -2.25], ext: '', floor: 'wood', wall: { kind: 'paint', tint: 0xd8d1bf } },
  { id: 'study', name: 'Study', type: 'office', b: [-8.6, -4.8, -2.25, 5.85], ext: 'S', floor: 'wood', ftint: 0xb59a7c, wall: { kind: 'paper', tint: 0x93a08c } },
  { id: 'entry', name: 'Entry hall', type: 'entry', b: [-4.8, -1.0, -2.25, 5.85], ext: 'S', floor: 'wood', wall: { kind: 'paint', tint: 0xe2d9c6 } },
  { id: 'living', name: 'Living room', type: 'living', b: [-1.0, 6.0, -2.25, 5.85], ext: 'S', floor: 'wood', wall: { kind: 'paper', tint: 0xcfd1b6 } },
  { id: 'bedhall', name: 'Bedroom corridor', type: 'corridor', b: [6.0, 7.9, -11.85, 5.85], ext: 'NS', floor: 'wood', wall: { kind: 'paint', tint: 0xd5cfc0 } },
  { id: 'bed2', name: 'Bedroom 2', type: 'bedroom', b: [7.9, 14.85, -11.85, -7.3], ext: 'NE', floor: 'carpet', ftint: 0xbcab8f, wall: { kind: 'paint', tint: 0xa7bac8 } },
  { id: 'bath1', name: 'Bathroom', type: 'bathroom', b: [7.9, 11.3, -7.3, -4.5], ext: '', floor: 'tile', ftint: 0x5f666a, wall: { kind: 'tile', tint: 0xeeeeea, h: 99 } },
  { id: 'bath2', name: 'Shower room', type: 'bathroom', b: [11.3, 14.85, -7.3, -4.5], ext: 'E', floor: 'tile', ftint: 0xd6d2c6, wall: { kind: 'tile', tint: 0xcadcd0, h: 2.1, above: 0xe6e6dd } },
  { id: 'bed3', name: 'Bedroom 3', type: 'bedroom', b: [7.9, 14.85, -4.5, 0.2], ext: 'E', floor: 'carpet', ftint: 0x8d9097, wall: { kind: 'paint', tint: 0xcab3b5 } },
  { id: 'master', name: 'Master bedroom', type: 'bedroom', b: [7.9, 14.85, 0.2, 5.85], ext: 'ES', floor: 'carpet', ftint: 0xa59683, wall: { kind: 'paper', tint: 0xd8cbb5 } },
];
const YARD_DEFS = [
  { id: 'frontyard', name: 'Front yard', x0: -LOT, x1: LOT, z0: HZ1, z1: LOT },
  { id: 'backyard', name: 'Back yard', x0: -LOT, x1: LOT, z0: -LOT, z1: HZ0 },
  { id: 'westyard', name: 'West side', x0: -LOT, x1: HX0, z0: HZ0, z1: HZ1 },
  { id: 'eastyard', name: 'East side', x0: HX1, x1: LOT, z0: HZ0, z1: HZ1 },
];
// hard surfaces outdoors (must not overlap one another); everything else in the lot is grass
const PATCHES = [
  { x0: -5.4, x1: -0.1, z0: 6, z1: 8.5, mat: 'f_paving', type: 'concrete' }, // porch
  { x0: -3.55, x1: -1.95, z0: 8.5, z1: LOT, mat: 'f_paving', type: 'concrete' }, // front path
  { x0: -14.4, x1: -9.1, z0: 6, z1: LOT, mat: 'f_gravel', type: 'gravel' }, // drive
  { x0: -16.5, x1: -15, z0: -5.4, z1: 6, mat: 'f_paving', type: 'concrete' }, // side path to the back door
  { x0: -16.5, x1: -14.4, z0: 6, z1: 7.5, mat: 'f_paving', type: 'concrete' },
  { x0: -9.2, x1: 7.4, z0: -16.2, z1: -12, mat: 'f_paving', type: 'concrete' }, // patio
  { x0: 15, x1: 16.6, z0: 3.2, z1: 5.3, mat: 'f_paving', type: 'concrete' }, // step outside the master bedroom
];

// ---- walls -----------------------------------------------------------------------------------------
// axis 'x': runs along x at z = c; axis 'z': runs along z at x = c. a..b along the axis, at the
// centre lines of the walls it meets (ends are trimmed / extended automatically).
const WALL_DEFS = [
  { id: 'S', axis: 'x', c: 5.85, a: -14.85, b: 14.85, t: T_EXT, ext: true },
  { id: 'N', axis: 'x', c: -11.85, a: -14.85, b: 14.85, t: T_EXT, ext: true },
  { id: 'W', axis: 'z', c: -14.85, a: -11.85, b: 5.85, t: T_EXT, ext: true },
  { id: 'E', axis: 'z', c: 14.85, a: -11.85, b: 5.85, t: T_EXT, ext: true },
  { id: 'A', axis: 'z', c: -8.6, a: -11.85, b: 5.85, t: T_INT },
  { id: 'B', axis: 'x', c: -6.5, a: -14.85, b: -8.6, t: T_INT },
  { id: 'C', axis: 'x', c: -1.0, a: -14.85, b: -8.6, t: T_INT },
  { id: 'Hn', axis: 'x', c: -4.25, a: -8.6, b: 6.0, t: T_INT },
  { id: 'Hs', axis: 'x', c: -2.25, a: -8.6, b: 6.0, t: T_INT },
  { id: 'F', axis: 'z', c: 6.0, a: -11.85, b: 5.85, t: T_INT },
  { id: 'G', axis: 'z', c: 7.9, a: -11.85, b: 5.85, t: T_INT },
  { id: 'K', axis: 'z', c: -2.0, a: -11.85, b: -4.25, t: T_INT },
  { id: 'L', axis: 'z', c: -4.8, a: -2.25, b: 5.85, t: T_INT },
  { id: 'M', axis: 'z', c: -1.0, a: -2.25, b: 5.85, t: T_INT },
  { id: 'P', axis: 'x', c: -7.3, a: 7.9, b: 14.85, t: T_INT },
  { id: 'Q', axis: 'x', c: -4.5, a: 7.9, b: 14.85, t: T_INT },
  { id: 'R', axis: 'z', c: 11.3, a: -7.3, b: -4.5, t: T_INT },
  { id: 'T', axis: 'x', c: 0.2, a: 7.9, b: 14.85, t: T_INT },
];

// ---- doors and doorways ----------------------------------------------------------------------------
// at = centre along the wall; w = structural opening width. Hinged doors sit on the 0.5 m
// navigation lattice (centres at x.25 / x.75) so a 1.14 m clear opening always holds a free cell.
// hinge: -1 / +1 = the jamb at the lower / higher coordinate; swing: -1 / +1 = the side of the
// wall (lower / higher coordinate across it) the leaf opens into by default.
// start: 'closed' | 'open' | 'ajar' | '?' (seeded).
const DOOR_DEFS = [
  { id: 'front', wall: 'S', at: -2.75, w: 1.32, kind: 'door', ext: true, hinge: -1, swing: -1, start: 'closed', style: 'panel6', tint: 0x2f4a3c, plate: true },
  { id: 'garagedoor', wall: 'S', at: -11.75, w: 2.9, kind: 'garage', head: 2.25 },
  { id: 'back', wall: 'W', at: -3.75, w: 1.32, kind: 'door', ext: true, hinge: -1, swing: 1, start: 'ajar', style: 'panel2', tint: 0x6d6f66 },
  { id: 'patio', wall: 'N', at: 2.25, w: 1.32, kind: 'door', ext: true, hinge: -1, swing: 1, start: 'open', style: 'panel4', tint: 0xe6e4da },
  { id: 'garden', wall: 'E', at: 4.25, w: 1.32, kind: 'door', ext: true, hinge: 1, swing: -1, start: 'closed', style: 'panel4', tint: 0xe6e4da },
  { id: 'garage-utility', wall: 'C', at: -10.25, w: 1.2, kind: 'door', hinge: 1, swing: -1, start: 'closed', style: 'flush', tint: 0xd9d6cb },
  { id: 'utility-storage', wall: 'B', at: -12.25, w: 1.2, kind: 'door', hinge: -1, swing: -1, start: 'ajar', style: 'flush', tint: 0xd9d6cb },
  { id: 'storage-kitchen', wall: 'A', at: -9.25, w: 1.2, kind: 'door', hinge: -1, swing: -1, start: 'open', style: 'panel4' },
  { id: 'utility-hall', wall: 'A', at: -3.25, w: 1.2, kind: 'door', hinge: 1, swing: -1, start: '?', style: 'panel4' },
  { id: 'kitchen-hall', wall: 'Hn', at: -5.75, w: 1.2, kind: 'door', hinge: -1, swing: -1, start: 'open', style: 'panel4' },
  { id: 'dining-hall', wall: 'Hn', at: 1.75, w: 2.2, kind: 'open', head: 2.25 },
  { id: 'study-hall', wall: 'Hs', at: -7.25, w: 1.2, kind: 'door', hinge: -1, swing: 1, start: 'closed', style: 'panel4' },
  { id: 'entry-hall', wall: 'Hs', at: -2.9, w: 2.6, kind: 'open', head: 2.25 },
  { id: 'living-hall', wall: 'Hs', at: 3.75, w: 1.2, kind: 'door', hinge: 1, swing: 1, start: 'ajar', style: 'panel4' },
  { id: 'study-entry', wall: 'L', at: 2.25, w: 1.2, kind: 'door', hinge: 1, swing: -1, start: '?', style: 'panel4' },
  { id: 'entry-living', wall: 'M', at: 1.75, w: 2.4, kind: 'open', head: 2.25 },
  { id: 'living-bedhall', wall: 'F', at: 2.75, w: 1.2, kind: 'door', hinge: -1, swing: -1, start: 'closed', style: 'panel4' },
  { id: 'kitchen-dining', wall: 'K', at: -8.0, w: 2.8, kind: 'open', head: 2.25 },
  { id: 'hall-bedhall', wall: 'F', at: -3.25, w: 1.86, kind: 'open', head: 2.25 },
  { id: 'bed2', wall: 'G', at: -9.75, w: 1.2, kind: 'door', hinge: -1, swing: 1, start: 'ajar', style: 'panel4' },
  { id: 'bath1', wall: 'G', at: -5.75, w: 1.2, kind: 'door', hinge: 1, swing: 1, start: 'closed', style: 'panel4' },
  { id: 'bed3', wall: 'G', at: -3.25, w: 1.2, kind: 'door', hinge: -1, swing: 1, start: 'open', style: 'panel4' },
  { id: 'master', wall: 'G', at: 3.25, w: 1.2, kind: 'door', hinge: -1, swing: 1, start: '?', style: 'panel4' },
  { id: 'bed2-bath2', wall: 'P', at: 13.25, w: 1.2, kind: 'door', hinge: 1, swing: -1, start: 'open', style: 'panel4' },
  { id: 'bath2-bed3', wall: 'Q', at: 12.75, w: 1.2, kind: 'door', hinge: 1, swing: 1, start: 'closed', style: 'panel4' },
];
const WINDOW_DEFS = [
  { id: 'w-study', wall: 'S', at: -6.7, w: 1.6, rad: true },
  { id: 'w-entry', wall: 'S', at: -1.6, w: 0.5 },
  { id: 'w-living-a', wall: 'S', at: 0.9, w: 1.8, rad: true },
  { id: 'w-living-b', wall: 'S', at: 4.1, w: 1.8, rad: true },
  { id: 'w-bedhall-s', wall: 'S', at: 6.95, w: 1.0 },
  { id: 'w-master-s', wall: 'S', at: 11.3, w: 1.8, rad: true },
  { id: 'w-storage-n', wall: 'N', at: -11.75, w: 1.0 },
  { id: 'w-kitchen', wall: 'N', at: -5.3, w: 2.0 },
  { id: 'w-dining-a', wall: 'N', at: -0.3, w: 1.6, rad: true },
  { id: 'w-dining-b', wall: 'N', at: 4.5, w: 1.6, rad: true },
  { id: 'w-bedhall-n', wall: 'N', at: 6.95, w: 1.0 },
  { id: 'w-bed2-n', wall: 'N', at: 11.3, w: 1.8, rad: true },
  { id: 'w-bed2-e', wall: 'E', at: -9.5, w: 1.4 },
  { id: 'w-bath2', wall: 'E', at: -5.9, w: 0.8 },
  { id: 'w-bed3', wall: 'E', at: -2.2, w: 1.8, rad: true },
  { id: 'w-master-e', wall: 'E', at: 1.9, w: 1.4, rad: true },
  { id: 'w-garage', wall: 'W', at: 2.5, w: 1.2 },
  { id: 'w-utility', wall: 'W', at: -5.6, w: 0.8 },
  { id: 'w-storage-w', wall: 'W', at: -9.0, w: 0.8 },
];

// ---- lights ------------------------------------------------------------------------------------------
// one fitting per room at most; colour in sRGB hex, intensity in candela, dist = cut-off (m)
const LIGHT_DEFS = [
  { id: 'l-garage', room: 'garage', type: 'tube', x: -11.75, z: 2.4, color: 0xdde8ff, I: 16, dist: 8.5, on: true, yaw: 90 },
  { id: 'l-utility', room: 'utility', type: 'tube', x: -11.7, z: -3.75, color: 0xe6eeff, I: 12, dist: 7, on: true },
  { id: 'l-storage', room: 'storage', type: 'bulb', x: -11.7, z: -9.1, color: 0xffc98a, I: 6, dist: 6.5, on: true, flicker: true },
  { id: 'l-kitchen', room: 'kitchen', type: 'tube', x: -5.3, z: -8.0, color: 0xf2f1e6, I: 18, dist: 8.5, on: true, yaw: 90 },
  { id: 'l-dining', room: 'dining', type: 'pendant', x: 2.0, z: -8.0, color: 0xffd49a, I: 16, dist: 8.5, on: true, shade: 0xe7d6b8 },
  { id: 'l-hall', room: 'hall', type: 'dome', x: -1.3, z: -3.25, color: 0xffe2b8, I: 12, dist: 9, on: true },
  { id: 'l-study', room: 'study', type: 'pendant', x: -6.7, z: 1.8, color: 0xffd49a, I: 12, dist: 7.5, on: false, shade: 0x6f8a70 },
  { id: 'l-entry', room: 'entry', type: 'pendant', x: -2.9, z: 1.8, color: 0xffd8a4, I: 13, dist: 7.5, on: true, shade: 0xe9dcc4 },
  { id: 'l-living', room: 'living', type: 'pendant', x: 2.5, z: 1.8, color: 0xffcf94, I: 20, dist: 9, on: true, shade: 0xd9c9a8 },
  { id: 'l-bedhall', room: 'bedhall', type: 'dome', x: 6.95, z: -3.25, color: 0xffe2b8, I: 12, dist: 9.5, on: true },
  { id: 'l-bed2', room: 'bed2', type: 'pendant', x: 11.4, z: -9.6, color: 0xffd9a8, I: 13, dist: 7.5, on: true, shade: 0xb9c9d6 },
  { id: 'l-bath1', room: 'bath1', type: 'dome', x: 9.6, z: -5.9, color: 0xeef3ff, I: 9, dist: 5.5, on: true },
  { id: 'l-bath2', room: 'bath2', type: 'dome', x: 13.0, z: -5.9, color: 0xeef3ff, I: 9, dist: 5.5, on: false },
  { id: 'l-bed3', room: 'bed3', type: 'pendant', x: 11.4, z: -2.15, color: 0xffd9a8, I: 13, dist: 7.5, on: false, shade: 0xd6b9bd },
  { id: 'l-master', room: 'master', type: 'pendant', x: 11.4, z: 2.95, color: 0xffcf94, I: 15, dist: 8, on: true, shade: 0xd9c9a8 },
  { id: 'l-porch', room: 'frontyard', type: 'bulkhead', x: -2.75, z: 7.2, y: 2.46, color: 0xffd9a0, I: 8, dist: 7, on: true },
];

// ---- where the opposition might stand ---------------------------------------------------------------
// yaw 0 looks down -Z, positive turns left (towards -X)
const SPAWN_DEFS = [
  { room: 'entry', x: -3.9, z: -0.6, yaw: 180, post: 'guard' },
  { room: 'living', x: 3.0, z: -0.9, yaw: 135, post: 'guard' },
  { room: 'living', x: 2.5, z: 4.4, yaw: 60, post: 'idle' },
  { room: 'hall', x: -6.2, z: -3.25, yaw: -90, post: 'patrol', patrol: [{ x: -7.6, z: -3.25 }, { x: 4.9, z: -3.25 }] },
  { room: 'kitchen', x: -6.6, z: -9.3, yaw: 200, post: 'idle' },
  { room: 'kitchen', x: -3.4, z: -5.6, yaw: 160, post: 'guard' },
  { room: 'dining', x: 3.9, z: -6.4, yaw: 60, post: 'idle' },
  { room: 'dining', x: 0.2, z: -10.2, yaw: -110, post: 'guard' },
  { room: 'utility', x: -10.9, z: -2.6, yaw: 80, post: 'guard' },
  { room: 'garage', x: -10.0, z: 0.9, yaw: 160, post: 'guard' },
  { room: 'storage', x: -12.6, z: -9.8, yaw: -130, post: 'idle' },
  { room: 'study', x: -6.9, z: 0.4, yaw: 200, post: 'idle' },
  { room: 'bedhall', x: 6.95, z: -8.8, yaw: 180, post: 'patrol', patrol: [{ x: 6.95, z: -10.4 }, { x: 6.95, z: 4.6 }] },
  { room: 'bed2', x: 12.4, z: -10.3, yaw: 110, post: 'idle' },
  { room: 'bath1', x: 9.9, z: -6.5, yaw: 120, post: 'idle' },
  { room: 'bed3', x: 12.6, z: -1.2, yaw: 75, post: 'guard' },
  { room: 'master', x: 12.3, z: 1.6, yaw: 120, post: 'guard' },
  { room: 'backyard', x: -2.0, z: -15.0, yaw: 90, post: 'patrol', patrol: [{ x: -11.0, z: -15.2 }, { x: 9.5, z: -15.2 }, { x: 9.5, z: -19.5 }, { x: -11.0, z: -19.5 }] },
  { room: 'westyard', x: -18.6, z: -7.5, yaw: 180, post: 'guard' },
];

// wall-local (u along the wall, y up, d across it) -> world
const wp = (w, u, y, d) => (w.axis === 'x' ? [u, y, w.c + d] : [w.c + d, y, u]);

// emits boxes and faces given in a wall's own frame
class WE {
  constructor(mb, w) {
    this.mb = mb;
    this.ax = w.axis === 'x';
    this.c = w.c;
  }
  p(u, y, d) {
    return this.ax ? [u, y, this.c + d] : [this.c + d, y, u];
  }
  n(nu, ny, nd) {
    return this.ax ? [nu, ny, nd] : [nd, ny, nu];
  }
  // faces: 'u' 'U' the ends, 'y' 'Y' bottom / top, 'd' 'D' the two sides (lower case = min)
  box(mat, u0, u1, y0, y1, d0, d1, col, faces = 'uUyYdD') {
    if (u1 < u0) [u0, u1] = [u1, u0];
    if (y1 < y0) [y0, y1] = [y1, y0];
    if (d1 < d0) [d0, d1] = [d1, d0];
    const mb = this.mb;
    for (const f of faces) {
      if (f === 'd') mb.quad(mat, this.p(u0, y0, d0), this.p(u1, y0, d0), this.p(u1, y1, d0), this.p(u0, y1, d0), this.n(0, 0, -1), col);
      else if (f === 'D') mb.quad(mat, this.p(u0, y0, d1), this.p(u1, y0, d1), this.p(u1, y1, d1), this.p(u0, y1, d1), this.n(0, 0, 1), col);
      else if (f === 'u') mb.quad(mat, this.p(u0, y0, d0), this.p(u0, y0, d1), this.p(u0, y1, d1), this.p(u0, y1, d0), this.n(-1, 0, 0), col);
      else if (f === 'U') mb.quad(mat, this.p(u1, y0, d0), this.p(u1, y0, d1), this.p(u1, y1, d1), this.p(u1, y1, d0), this.n(1, 0, 0), col);
      else if (f === 'y') mb.quad(mat, this.p(u0, y0, d0), this.p(u1, y0, d0), this.p(u1, y0, d1), this.p(u0, y0, d1), this.n(0, -1, 0), col);
      else if (f === 'Y') mb.quad(mat, this.p(u0, y1, d0), this.p(u1, y1, d0), this.p(u1, y1, d1), this.p(u0, y1, d1), this.n(0, 1, 0), col);
    }
  }
  quad(mat, a, b, c, d, n, col) {
    this.mb.quad(mat, this.p(...a), this.p(...b), this.p(...c), this.p(...d), this.n(...n), col);
  }
}
const side = (s) => (s > 0 ? 'D' : 'd');

function finishOf(def) {
  const f = def.wall;
  const sk = def.skirting === false ? null : TRIM;
  if (f.kind === 'paint') return { bands: [{ y0: 0, y1: 99, mat: 'plaster', col: lin(f.tint) }], skirting: sk, reveal: lin(f.tint), plates: true };
  if (f.kind === 'paper') return { bands: [{ y0: 0, y1: 99, mat: 'paper', col: lin(f.tint) }], skirting: sk, reveal: mulc(lin(f.tint), 0.92), plates: true };
  if (f.kind === 'tile') {
    const bands = [{ y0: 0, y1: f.h, mat: 'tile', col: lin(f.tint) }];
    if (f.h < CEIL) bands.push({ y0: f.h, y1: 99, mat: 'plaster', col: lin(f.above) });
    return { bands, skirting: null, reveal: lin(f.above || f.tint), plates: true };
  }
  return { bands: [{ y0: 0, y1: 99, mat: 'brickPaint', col: lin(f.tint) }], skirting: null, reveal: lin(f.tint), plates: true };
}
const FIN_OUT = { outdoor: true, bands: [{ y0: 0, y1: 99, mat: 'brick', col: WHITE }], skirting: null, plinth: true, reveal: WHITE };
const FIN_GARDEN = { outdoor: true, bands: [{ y0: 0, y1: 99, mat: 'brick', col: WHITE }], skirting: null, reveal: WHITE };

function sideBands(we, w, u0, u1, yLo, yHi, fin, s) {
  const d = (s * w.t) / 2;
  for (const b of fin.bands) {
    const a = Math.max(b.y0, yLo), c = Math.min(b.y1, yHi);
    if (c - a < 1e-4) continue;
    we.box(b.mat, u0, u1, a, c, d, d, b.col, side(s));
  }
}
const liningOf = (e) => (e.type !== 'op' ? 0 : e.op.kind === 'door' ? (e.op.ext ? LIN_EXT : LIN) : e.op.kind === 'garage' ? LIN_GAR : 0);

// rectangle a minus rectangle b -> up to four rectangles
function subRect(a, b) {
  if (b.x0 >= a.x1 || b.x1 <= a.x0 || b.z0 >= a.z1 || b.z1 <= a.z0) return [a];
  const out = [];
  if (b.z0 > a.z0) out.push({ x0: a.x0, x1: a.x1, z0: a.z0, z1: b.z0 });
  if (b.z1 < a.z1) out.push({ x0: a.x0, x1: a.x1, z0: b.z1, z1: a.z1 });
  const z0 = Math.max(a.z0, b.z0), z1 = Math.min(a.z1, b.z1);
  if (b.x0 > a.x0) out.push({ x0: a.x0, x1: b.x0, z0, z1 });
  if (b.x1 < a.x1) out.push({ x0: b.x1, x1: a.x1, z0, z1 });
  return out;
}

export class House {
  constructor({ gfx, physics, RAPIER, props, surfaceFx }) {
    this.gfx = gfx;
    this.physics = physics;
    this.world = physics.world;
    this.R = RAPIER || physics.R;
    this.props = props;
    this.surfaceFx = surfaceFx || null;
    this.group = new THREE.Group();
    this.group.name = 'house';
    gfx.scene.add(this.group);
    this.roofGroup = new THREE.Group();
    this.roofGroup.name = 'house-roof';
    this.group.add(this.roofGroup);
    this.bounds = { x0: -LOT, z0: -LOT, x1: LOT, z1: LOT };
    this.footprint = { x0: HX0, z0: HZ0, x1: HX1, z1: HZ1 }; // outer faces of the building
    this.ceilingHeight = CEIL;
    this.playerStart = { x: 1.25, z: 20.5, yaw: 0 };
    this.rooms = [];
    this.doors = [];
    this.windows = [];
    this.lights = [];
    this.enemySpawns = [];
    this.indoor = 0; // 0 outside ... 1 inside, smoothed
    this.ambient = 1; // sky light reaching the camera, smoothed: multiply ambient / environment light by this
    this.ambientScale = 1; // taste: scales the sky light on the house's own surfaces (walls, floors, ceilings)
    this.roofVisible = true;
    this.buildMs = 0;
    this._own = [];
    this._time = 0;
    // what "full" ambient light is, to undo whatever the game does to it for the camera's sake
    this._hemi = gfx.scene.children.find((o) => o.isHemisphereLight) || null;
    this._baseHemi = this._hemi ? this._hemi.intensity : 1;
    this._baseEnv = gfx.scene.environmentIntensity ?? 1;
    this._sky = null;
  }

  // =============================================================================================
  // build
  // =============================================================================================
  build(seed = 1, { dressing = true } = {}) {
    const t0 = performance.now();
    this._clear();
    this.seed = seed;
    this.rng = mulberry32(Math.imul(seed | 0, 0x9e3779b1) ^ 0x1f123bb5);
    this.M = houseMaterials();
    const caps = this.gfx.renderer && this.gfx.renderer.capabilities;
    if (caps) setHouseTextureAnisotropy(Math.min(8, caps.getMaxAnisotropy()));
    this._rects = []; // full-height wall pieces in plan (daylight, door swing limits)
    this._shadow = []; // boxes [x0, y0, z0, x1, y1, z1] that cast the structure's shadows
    this._ceilings = [];
    this._details = new MB(this.M); // small things that are not props
    this._makeRooms();
    this._makeWalls();
    this._makeCeilings();
    this._makeFloors();
    this._makeDoors();
    this._makeYard();
    this._makeBuiltIns();
    if (dressing) this._dressYard();
    this._makeRoof();
    this._makeLights();
    this._makeOccupancy();
    this._bakeDaylight();
    this._bakeLamps();
    this._link();
    this._makeShadowProxy();
    const det = this._details.mesh();
    if (det) {
      det.castShadow = true;
      det.receiveShadow = true;
      det.name = 'house-details';
      this.group.add(det);
    }
    this.enemySpawns = SPAWN_DEFS.map((s) => ({ ...s, yaw: s.yaw * DEG, patrol: s.patrol ? s.patrol.map((p) => ({ ...p })) : undefined }));
    this.props.settle();
    this.setRoofVisible(this.roofVisible);
    this.buildMs = performance.now() - t0;
    return this;
  }

  _add(bp, place) {
    const p = this.props.add(bp, place);
    this._own.push(p);
    return p;
  }

  _clear() {
    // props (a props.clear() by the caller has already taken them out of the world)
    const live = new Set(this.props.props);
    for (const p of this._own) if (!p.removed && live.has(p)) this.props.remove(p);
    this._own.length = 0;
    const drop = (g) => {
      for (const o of [...g.children]) {
        if (o === this.roofGroup) continue;
        g.remove(o);
        if (o.isLight) o.dispose && o.dispose();
        if (o.geometry) o.geometry.dispose();
      }
    };
    drop(this.roofGroup);
    drop(this.group);
    this.rooms = [];
    this.doors = [];
    this.windows = [];
    this.lights = [];
    this.enemySpawns = [];
  }

  // ---- rooms -----------------------------------------------------------------------------------
  _makeRooms() {
    this._roomById = new Map();
    for (const d of ROOM_DEFS) {
      const [w, e, n, s] = d.b;
      const r = {
        id: d.id, name: d.name, type: d.type,
        x0: w + (d.ext.includes('W') ? T_EXT : T_INT) / 2, x1: e - (d.ext.includes('E') ? T_EXT : T_INT) / 2,
        z0: n + (d.ext.includes('N') ? T_EXT : T_INT) / 2, z1: s - (d.ext.includes('S') ? T_EXT : T_INT) / 2,
        outdoor: false, doors: [], windows: [], neighbors: [], lit: false, floor: d.floor,
        def: d, fin: finishOf(d),
      };
      r.cx = (r.x0 + r.x1) / 2;
      r.cz = (r.z0 + r.z1) / 2;
      this.rooms.push(r);
      this._roomById.set(r.id, r);
    }
    for (const d of YARD_DEFS) {
      const r = { id: d.id, name: d.name, type: 'yard', x0: d.x0, x1: d.x1, z0: d.z0, z1: d.z1, outdoor: true, doors: [], windows: [], neighbors: [], lit: true, floor: 'grass' };
      r.cx = (r.x0 + r.x1) / 2;
      r.cz = (r.z0 + r.z1) / 2;
      this.rooms.push(r);
      this._roomById.set(r.id, r);
    }
  }

  _roomExact(x, z) {
    for (const r of this.rooms) if (x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) return r;
    return null;
  }

  /** The room at a floor position; inside a wall or a doorway it is the nearest room. null outside the lot. */
  roomAt(x, z) {
    const r = this._roomExact(x, z);
    if (r) return r;
    if (x < -LOT || x > LOT || z < -LOT || z > LOT) return null;
    let best = null, bd = 0.4;
    for (const q of this.rooms) {
      const dx = Math.max(q.x0 - x, 0, x - q.x1), dz = Math.max(q.z0 - z, 0, z - q.z1);
      const d = Math.hypot(dx, dz);
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
    return best;
  }

  /** 'wood' | 'tile' | 'carpet' | 'concrete' | 'grass' | 'gravel' */
  floorAt(x, z) {
    if (x > HX0 && x < HX1 && z > HZ0 && z < HZ1) {
      const r = this.roomAt(x, z);
      return r && !r.outdoor ? r.floor : 'wood';
    }
    for (const p of PATCHES) if (x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1) return p.type;
    if (x < -LOT || x > LOT || z < -LOT || z > LOT) return 'concrete';
    return 'grass';
  }

  _finish(w, u, s) {
    if (w.finish) return w.finish;
    const p = wp(w, u, 0, s * (w.t / 2 + 0.12));
    const r = this.roomAt(p[0], p[2]);
    return !r || r.outdoor ? FIN_OUT : r.fin;
  }

  // ---- walls -----------------------------------------------------------------------------------
  _makeWalls() {
    const walls = WALL_DEFS.map((w) => ({ ...w, openings: [], splits: [] }));
    const byId = new Map(walls.map((w) => [w.id, w]));
    this._ops = [];
    for (const d of DOOR_DEFS) {
      const w = byId.get(d.wall);
      const op = { ...d, wallRef: w, head: d.head || HEAD, jambLo: null, jambHi: null };
      w.openings.push(op);
      this._ops.push(op);
    }
    for (const d of WINDOW_DEFS) {
      const w = byId.get(d.wall);
      const op = { ...d, kind: 'window', wallRef: w, head: d.head || HEAD, sill: d.sill || SILL };
      w.openings.push(op);
      this._ops.push(op);
    }
    // junctions: where a wall runs into another it stops at its face; at a corner the x wall runs through
    const EPS = 0.02;
    const trim = (w, u, dir) => {
      for (const p of walls) {
        if (p.axis === w.axis || Math.abs(p.c - u) > EPS) continue;
        if (w.c < p.a - EPS || w.c > p.b + EPS) continue;
        const through = w.c > p.a + EPS && w.c < p.b - EPS;
        if (through || w.axis === 'z') return [p.c - (dir * p.t) / 2, 'hidden'];
        return [p.c + (dir * p.t) / 2, 'cap'];
      }
      return [u, 'cap'];
    };
    for (const w of walls) {
      [w.u0, w.end0] = trim(w, w.a, -1);
      [w.u1, w.end1] = trim(w, w.b, 1);
      for (const p of walls) {
        if (p.axis === w.axis) continue;
        if ((Math.abs(p.a - w.c) < EPS || Math.abs(p.b - w.c) < EPS) && p.c > w.a + EPS && p.c < w.b - EPS) w.splits.push(p.c);
      }
      w.splits.sort((a, b) => a - b);
    }
    this._walls = walls;
    for (const w of walls) this._emitWall(w);
  }

  _emitWall(w) {
    const ops = w.openings.sort((a, b) => a.at - b.at);
    let cur = w.u0, prev = { type: w.end0 };
    for (const op of ops) {
      const a = op.at - op.w / 2, b = op.at + op.w / 2;
      if (a < cur - 1e-6) console.warn('house: openings overlap on wall', w.id, op.id);
      this._emitSolid(w, cur, a, prev, { type: 'op', op });
      this._emitOpening(w, op, a, b);
      cur = b;
      prev = { type: 'op', op };
    }
    this._emitSolid(w, cur, w.u1, prev, { type: w.end1 });
  }

  _emitSolid(w, a, b, e0, e1) {
    if (b - a < 0.03) {
      if (b - a > 1e-4 || e0.type === 'op' || e1.type === 'op') console.warn('house: no room for a jamb on wall', w.id, a, b);
      return;
    }
    // cut where another wall meets this one (the finish changes there) and into pieces of at most MAX_PIECE
    const cuts = [a];
    for (const s of w.splits) if (s > a + 0.12 && s < b - 0.12) cuts.push(s);
    cuts.push(b);
    const J = { type: 'joint' };
    for (let i = 0; i < cuts.length - 1; i++) {
      const p = cuts[i], q = cuts[i + 1];
      const n = Math.max(1, Math.ceil((q - p) / (w.maxPiece || MAX_PIECE) - 1e-6));
      for (let k = 0; k < n; k++) {
        const u0 = p + ((q - p) * k) / n, u1 = p + ((q - p) * (k + 1)) / n;
        this._emitPiece(w, u0, u1, i === 0 && k === 0 ? e0 : J, i === cuts.length - 2 && k === n - 1 ? e1 : J);
      }
    }
  }

  _emitPiece(w, u0, u1, e0, e1) {
    const ht = w.t / 2, top = w.h || CEIL;
    const um = (u0 + u1) / 2;
    const fP = this._finish(w, um, 1), fN = this._finish(w, um, -1);
    const c0 = u0 - liningOf(e0), c1 = u1 + liningOf(e1);
    const o = wp(w, (c0 + c1) / 2, 0, 0);
    const mb = new MB(this.M, o[0], 0, o[2]);
    const we = new WE(mb, w);
    for (const [fin, s] of [[fP, 1], [fN, -1]]) {
      sideBands(we, w, u0, u1, 0, top, fin, s);
      const d = s * ht;
      if (fin.skirting) {
        const f = d + s * SKIRT_T;
        we.box('trim', u0, u1, 0, SKIRT_H - 0.014, d, f, fin.skirting, side(s) + 'uU');
        const k = 1 / Math.hypot(0.014, 0.012);
        we.quad('trim', [u0, SKIRT_H - 0.014, f], [u1, SKIRT_H - 0.014, f], [u1, SKIRT_H, d + s * 0.004], [u0, SKIRT_H, d + s * 0.004], [0, 0.012 * k, s * 0.014 * k], fin.skirting);
        we.box('trim', u0, u1, SKIRT_H, SKIRT_H, d, d + s * 0.004, fin.skirting, 'Y');
      }
      if (fin.plinth) {
        // two projecting courses of darker brick at the foot of the wall
        const pc = [0.5, 0.5, 0.56];
        we.box('brick', u0, u1, 0, 0.15, d, d + s * 0.022, pc, side(s) + 'uU');
        const k = 1 / Math.hypot(0.022, 0.03);
        we.quad('brick', [u0, 0.15, d + s * 0.022], [u1, 0.15, d + s * 0.022], [u1, 0.18, d], [u0, 0.18, d], [0, 0.022 * k, s * 0.03 * k], pc);
      }
    }
    this._emitEnd(we, w, u0, -1, e0, fP, fN, top);
    this._emitEnd(we, w, u1, 1, e1, fP, fN, top);
    const colliders = [];
    const L = c1 - c0;
    const boxc = (hu, hy, hd, pu, py, pd) => ({ s: 'box', h: w.axis === 'x' ? [hu, hy, hd] : [hd, hy, hu], p: w.axis === 'x' ? [pu, py, pd] : [pd, py, pu] });
    colliders.push(boxc(L / 2, top / 2, ht, 0, top / 2, 0));
    this._sbox(w, c0, c1, 0, top, -ht, ht);
    if (w.free) {
      // garden wall: brick on top under a concrete coping, a pier at the start of every piece
      const cc = [0.86, 0.85, 0.82];
      we.box('concrete', u0, u1, top, top + 0.06, -ht - 0.035, ht + 0.035, cc, 'yYdD' + (e0.type === 'cap' ? 'u' : '') + (e1.type === 'cap' ? 'U' : ''));
      const pier = (u) => {
        const pw = w.pier || 0.36, ph = top + (w.pierUp ?? 0.1);
        we.box('brick', u - pw / 2, u + pw / 2, 0, ph, -pw / 2, pw / 2, WHITE, 'uUdD');
        we.box('concrete', u - pw / 2 - 0.03, u + pw / 2 + 0.03, ph, ph + 0.07, -pw / 2 - 0.03, pw / 2 + 0.03, cc, 'uUdDyY');
        colliders.push(boxc(pw / 2, ph / 2, pw / 2, u - (c0 + c1) / 2, ph / 2, 0));
        this._sbox(w, u - pw / 2, u + pw / 2, 0, ph + 0.07, -pw / 2, pw / 2);
      };
      if (w.piers !== false) {
        const pw = w.pier || 0.36;
        if (e0.type === 'cap') pier(u0 + pw / 2 - 0.02);
        else if (w.piers !== 'ends') pier(u0);
        if (e1.type === 'cap') pier(u1 - pw / 2 + 0.02);
      }
    }
    // light switch by the latch side of a door, sockets here and there
    this._plates(we, w, u0, u1, e0, e1, fP, fN);
    const prop = this._add(
      {
        kind: 'wall', material: 'concrete', surfaceType: w.ext || w.free ? 'brick' : 'plaster', parts: mb.blueprintParts(), colliders, castShadow: false,
        hx: w.axis === 'x' ? L / 2 : ht, hz: w.axis === 'x' ? ht : L / 2, height: top,
        penetrable: !(w.ext || w.free), pen: w.ext || w.free ? 0 : 0.6, data: { house: 'wall', wall: w.id },
      },
      { x: o[0], z: o[2] }
    );
    const r = w.axis === 'x' ? { x0: c0, x1: c1, z0: w.c - ht, z1: w.c + ht } : { x0: w.c - ht, x1: w.c + ht, z0: c0, z1: c1 };
    r.wall = w;
    r.h = top;
    this._rects.push(r);
    if (e0.type === 'op') e0.op.jambHi = prop; // this piece stands on the high side of that opening
    if (e1.type === 'op') e1.op.jambLo = prop;
    return prop;
  }

  // one end of a wall piece at u; dir = +1 when the end faces +u
  _emitEnd(we, w, u, dir, e, fP, fN, top) {
    if (e.type === 'joint' || e.type === 'hidden') return;
    const ht = w.t / 2;
    const face = dir > 0 ? 'U' : 'u';
    if (e.type === 'cap') {
      const p = wp(w, u + dir * 0.12, 0, 0);
      const r = w.finish ? null : this._roomExact(p[0], p[2]);
      const fin = w.finish || (!r || r.outdoor ? FIN_OUT : r.fin);
      for (const b of fin.bands) {
        const a = Math.max(b.y0, 0), c = Math.min(b.y1, top);
        if (c - a > 1e-4) we.box(b.mat, u, u, a, c, -ht, ht, b.col, face);
      }
      return;
    }
    const op = e.op;
    if (op.kind === 'door' || op.kind === 'garage') {
      const L = liningOf(e), uc = u + dir * L;
      const col = op.kind === 'garage' ? [0.5, 0.5, 0.5] : TRIM;
      we.box('trim', u, uc, 0, op.head, -ht - 0.003, ht + 0.003, col, face + 'dD');
      if (op.kind === 'door') {
        for (const s of [1, -1]) we.box('trim', uc - dir * ARCH_W, uc, 0, op.head - L + ARCH_W, s * ht, s * (ht + ARCH_T), col, 'uUY' + side(s));
      }
    } else if (op.kind === 'open') {
      we.box('plaster', u, u, 0, op.head, -ht, ht, (fP.outdoor ? fN : fP).reveal, face);
    } else if (op.kind === 'window') {
      for (const s of [1, -1]) {
        const fin = s > 0 ? fP : fN;
        if (fin.outdoor) we.box('brick', u, u, op.sill, op.head, (s * FRAME_D) / 2, s * ht, WHITE, face);
        else we.box('plaster', u, u, op.sill, op.head, (s * FRAME_D) / 2, s * ht, fin.reveal, face);
      }
    }
  }

  // switch plates and sockets moulded into a wall piece
  _plates(we, w, u0, u1, e0, e1, fP, fN) {
    const ht = w.t / 2;
    const pc = [0.9, 0.9, 0.86];
    const plate = (u, y, s, pw, ph) => {
      const d = s * ht;
      we.box('trim', u - pw / 2, u + pw / 2, y - ph / 2, y + ph / 2, d, d + s * 0.009, pc, 'uUyY' + side(s));
    };
    const rocker = (u, y, s) => {
      const d = s * (ht + 0.009);
      we.box('trim', u - 0.012, u + 0.012, y - 0.02, y + 0.02, d, d + s * 0.004, [0.97, 0.97, 0.94], 'uUyY' + side(s));
    };
    for (const [e, u, dir] of [[e0, u0, 1], [e1, u1, -1]]) {
      if (e.type !== 'op' || e.op.kind !== 'door') continue;
      // the latch side is the jamb away from the hinge: e0 is the high jamb of the opening
      const high = e === e0;
      if ((e.op.hinge > 0) === high) continue;
      if (u1 - u0 < 0.3) continue;
      for (const [fin, s] of [[fP, 1], [fN, -1]]) {
        if (fin.outdoor || !fin.plates) continue;
        const pu = u + dir * 0.19;
        plate(pu, 1.2, s, 0.086, 0.086);
        rocker(pu, 1.2, s);
      }
    }
    if (w.free || u1 - u0 < 1.1) return;
    for (const [fin, s] of [[fP, 1], [fN, -1]]) {
      if (fin.outdoor || !fin.plates || this.rng() > 0.4) continue;
      const pu = u0 + 0.35 + this.rng() * (u1 - u0 - 0.7);
      plate(pu, 0.32, s, 0.146, 0.086);
      const d = s * (ht + 0.009);
      for (const o of [-0.036, 0.036]) we.box('trim', pu + o - 0.011, pu + o + 0.011, 0.305, 0.327, d, d + s * 0.003, [0.97, 0.97, 0.94], 'uUyY' + side(s));
    }
  }

  _emitOpening(w, op, a, b) {
    const fP = this._finish(w, op.at, 1), fN = this._finish(w, op.at, -1);
    op.fP = fP;
    op.fN = fN;
    const c = wp(w, op.at, 0, 0);
    op.x = c[0];
    op.z = c[2];
    // rooms on the low / high side across the wall
    const pa = wp(w, op.at, 0, -(w.t / 2 + 0.2)), pb = wp(w, op.at, 0, w.t / 2 + 0.2);
    op.roomLo = this._roomExact(pa[0], pa[2]);
    op.roomHi = this._roomExact(pb[0], pb[2]);
    if (op.kind === 'window') this._emitSill(w, op, a, b, fP, fN);
    this._emitLintel(w, op, a, b, fP, fN);
  }

  _emitLintel(w, op, a, b, fP, fN) {
    const ht = w.t / 2, y0 = op.head, top = CEIL;
    const o = wp(w, op.at, 0, 0);
    const mb = new MB(this.M, o[0], y0, o[2]);
    const we = new WE(mb, w);
    for (const [fin, s] of [[fP, 1], [fN, -1]]) {
      if (fin.outdoor && op.kind !== 'open') {
        // concrete lintel showing in the brickwork
        we.box('trim', a, b, y0, y0 + 0.15, s * ht, s * ht, STONE, side(s));
        sideBands(we, w, a, b, y0 + 0.15, top, fin, s);
      } else sideBands(we, w, a, b, y0, top, fin, s);
    }
    if (op.kind === 'door' || op.kind === 'garage') {
      const L = op.kind === 'garage' ? LIN_GAR : op.ext ? LIN_EXT : LIN;
      const col = op.kind === 'garage' ? [0.5, 0.5, 0.5] : TRIM;
      we.box('trim', a + L, b - L, y0 - L, y0, -ht - 0.003, ht + 0.003, col, 'ydD');
      if (op.kind === 'door') for (const s of [1, -1]) we.box('trim', a + L, b - L, y0 - L, y0 - L + ARCH_W, s * ht, s * (ht + ARCH_T), col, 'yY' + side(s));
    } else if (op.kind === 'open') {
      we.box('plaster', a, b, y0, y0, -ht, ht, (fP.outdoor ? fN : fP).reveal, 'y');
    } else {
      for (const s of [1, -1]) {
        const fin = s > 0 ? fP : fN;
        if (fin.outdoor) we.box('trim', a, b, y0, y0, (s * FRAME_D) / 2, s * ht, STONE, 'y');
        else we.box('plaster', a, b, y0, y0, (s * FRAME_D) / 2, s * ht, fin.reveal, 'y');
      }
    }
    const hy = (top - y0) / 2, L2 = (b - a) / 2;
    this._sbox(w, a, b, y0 - (op.kind === 'door' ? (op.ext ? LIN_EXT : LIN) : 0), top, -ht, ht);
    this._add(
      {
        kind: 'lintel', material: 'concrete', surfaceType: w.ext ? 'brick' : 'plaster', parts: mb.blueprintParts(), castShadow: false,
        colliders: [{ s: 'box', h: w.axis === 'x' ? [L2, hy, ht] : [ht, hy, L2], p: [0, hy, 0] }],
        hx: w.axis === 'x' ? L2 : ht, hz: w.axis === 'x' ? ht : L2, height: top - y0,
        penetrable: !w.ext, pen: w.ext ? 0 : 0.6, data: { house: 'lintel', wall: w.id, opening: op.id },
      },
      { x: o[0], z: o[2], y: y0 }
    );
  }

  // the wall under a window, with the frame, the sills and (inside) a radiator
  _emitSill(w, op, a, b, fP, fN) {
    const ht = w.t / 2, sill = op.sill, head = op.head;
    const o = wp(w, op.at, 0, 0);
    const mb = new MB(this.M, o[0], 0, o[2]);
    const we = new WE(mb, w);
    const sIn = fP.outdoor ? -1 : 1; // which side is indoors
    const fin = sIn > 0 ? fP : fN, fout = sIn > 0 ? fN : fP;
    op.sIn = sIn;
    for (const [f, s] of [[fP, 1], [fN, -1]]) {
      sideBands(we, w, a, b, 0, sill, f, s);
      const d = s * ht;
      if (f.skirting) {
        const ff = d + s * SKIRT_T;
        we.box('trim', a, b, 0, SKIRT_H - 0.014, d, ff, f.skirting, side(s));
        const k = 1 / Math.hypot(0.014, 0.012);
        we.quad('trim', [a, SKIRT_H - 0.014, ff], [b, SKIRT_H - 0.014, ff], [b, SKIRT_H, d + s * 0.004], [a, SKIRT_H, d + s * 0.004], [0, 0.012 * k, s * 0.014 * k], f.skirting);
      }
      if (f.plinth) {
        const pc = [0.5, 0.5, 0.56];
        we.box('brick', a, b, 0, 0.15, d, d + s * 0.022, pc, side(s));
        const k = 1 / Math.hypot(0.022, 0.03);
        we.quad('brick', [a, 0.15, d + s * 0.022], [b, 0.15, d + s * 0.022], [b, 0.18, d], [a, 0.18, d], [0, 0.022 * k, s * 0.03 * k], pc);
      }
    }
    const fd = FRAME_D / 2;
    // window board inside (with horns), sloping stone sill outside
    we.box('trim', a - 0.035, b + 0.035, sill - 0.006, sill + 0.022, sIn * fd, sIn * (ht + 0.04), TRIM, 'uUyY' + side(sIn));
    {
      const so = -sIn, d0 = so * fd, d1 = so * (ht + 0.05);
      const k = 1 / Math.hypot(0.03, ht + 0.05 - fd);
      we.quad('trim', [a, sill + 0.016, d0], [b, sill + 0.016, d0], [b, sill - 0.014, d1], [a, sill - 0.014, d1], [0, (ht + 0.05 - fd) * k, so * 0.03 * k], STONE);
      we.box('trim', a, b, sill - 0.06, sill - 0.014, so * ht, d1, STONE, 'uUy' + side(so));
    }
    // frame: four bars around the opening, a mullion in wide windows; the glass goes in the wall's centre plane
    const fc = [0.93, 0.93, 0.9];
    const yb = sill + 0.016, yt = head;
    we.box('trim', a, b, yb, yb + FRAME_W, -fd, fd, fc, 'YdD');
    we.box('trim', a, b, yt - FRAME_W, yt, -fd, fd, fc, 'ydD');
    we.box('trim', a, a + FRAME_W, yb + FRAME_W, yt - FRAME_W, -fd, fd, fc, 'UdD');
    we.box('trim', b - FRAME_W, b, yb + FRAME_W, yt - FRAME_W, -fd, fd, fc, 'udD');
    op.mullions = [];
    if (op.w >= 1.55) {
      we.box('trim', op.at - FRAME_W / 2, op.at + FRAME_W / 2, yb + FRAME_W, yt - FRAME_W, -fd, fd, fc, 'uUdD');
      op.mullions.push(0);
    }
    // radiator under the window
    if (op.rad && !fin.outdoor) {
      const rw = Math.min(op.w - 0.25, 1.3) / 2, d0 = sIn * (ht + 0.03), d1 = sIn * (ht + 0.085), rc = [0.9, 0.9, 0.87];
      we.box('trim', op.at - rw, op.at + rw, 0.17, 0.75, d0, d1, rc, 'uUyY' + side(sIn));
      // pressed seams
      for (let k = 1; k < Math.round(rw * 2 / 0.1); k++) {
        const u = op.at - rw + k * ((rw * 2) / Math.round(rw * 2 / 0.1));
        we.box('trim', u - 0.004, u + 0.004, 0.2, 0.72, d1, d1 + sIn * 0.004, mulc(rc, 0.8), side(sIn));
      }
      // valve and pipe tails into the floor
      for (const e of [-1, 1]) we.mb.cyl('metal', we.p(op.at + e * (rw + 0.03), 0, (d0 + d1) / 2), we.p(op.at + e * (rw + 0.03), 0.22, (d0 + d1) / 2), 0.008, 0.008, 6, [0.7, 0.45, 0.3], 'b');
    }
    const L2 = (b - a) / 2;
    this._sbox(w, a, b, 0, sill, -ht, ht);
    // the frame's bars throw their lines across the sun patches
    this._sbox(w, a, b, yb, yb + FRAME_W, -fd, fd);
    this._sbox(w, a, b, yt - FRAME_W, yt, -fd, fd);
    this._sbox(w, a, a + FRAME_W, yb, yt, -fd, fd);
    this._sbox(w, b - FRAME_W, b, yb, yt, -fd, fd);
    if (op.mullions.length) this._sbox(w, op.at - FRAME_W / 2, op.at + FRAME_W / 2, yb, yt, -fd, fd);
    this._add(
      {
        kind: 'sill', material: 'concrete', surfaceType: w.ext ? 'brick' : 'plaster', parts: mb.blueprintParts(), castShadow: false,
        colliders: [{ s: 'box', h: w.axis === 'x' ? [L2, sill / 2, ht] : [ht, sill / 2, L2], p: [0, sill / 2, 0] }],
        hx: w.axis === 'x' ? L2 : ht, hz: w.axis === 'x' ? ht : L2, height: sill,
        penetrable: !w.ext, pen: w.ext ? 0 : 0.6, data: { house: 'sill', wall: w.id, opening: op.id },
      },
      { x: o[0], z: o[2] }
    );
  }

  _sbox(w, u0, u1, y0, y1, d0, d1) {
    if (w.axis === 'x') this._shadow.push([u0, y0, w.c + d0, u1, y1, w.c + d1]);
    else this._shadow.push([w.c + d0, y0, u0, w.c + d1, y1, u1]);
  }

  // Walls, lintels and sills do not cast shadows themselves (that would be some six hundred draw
  // calls into the shadow map every frame): one invisible mesh of plain boxes does it for all of them.
  _makeShadowProxy() {
    const n = this._shadow.length;
    const pos = new Float32Array(n * 24 * 3), idx = new Uint32Array(n * 36);
    const F = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]; // -x +x -y +y -z +z, wound outwards
    let v = 0, q = 0;
    for (const b of this._shadow) {
      const c = [];
      for (let i = 0; i < 8; i++) c.push([b[i & 4 ? 3 : 0], b[i & 2 ? 4 : 1], b[i & 1 ? 5 : 2]]);
      for (const f of F) {
        for (const k of f) {
          pos[v * 3] = c[k][0];
          pos[v * 3 + 1] = c[k][1];
          pos[v * 3 + 2] = c[k][2];
          v++;
        }
        idx.set([v - 4, v - 3, v - 2, v - 4, v - 2, v - 1], q);
        q += 6;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    // front faces into the shadow map (the default is back faces): with the sun on the outside of a
    // wall, the skirting and sockets on its inside are then a wall's thickness behind the caster and
    // not a hair's breadth, which the shadow bias would swallow
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, shadowSide: THREE.FrontSide }));
    m.castShadow = true;
    m.receiveShadow = false;
    m.frustumCulled = false;
    m.name = 'house-shadow-proxy';
    m.matrixAutoUpdate = false;
    // drawn first in every frame: the moment to match the house's own ambient light to the scene's
    m.renderOrder = -1000;
    m.onBeforeRender = () => this._syncAmbient();
    this.group.add(m);
    this._shadowProxy = m;
  }

  // ---- ceilings --------------------------------------------------------------------------------
  _makeCeilings() {
    const nx = 6, nz = 4;
    const dx = (HX1 - HX0) / nx, dz = (HZ1 - HZ0) / nz;
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < nz; j++) {
        const x0 = HX0 + i * dx, z0 = HZ0 + j * dz;
        const cx = x0 + dx / 2, cz = z0 + dz / 2;
        const mb = new MB(this.M, cx, CEIL, cz);
        mb.box('ceiling', x0, CEIL, z0, x0 + dx, CEIL + CEIL_T, z0 + dz, CEIL_COL, 'yY' + (i === 0 ? 'x' : '') + (i === nx - 1 ? 'X' : '') + (j === 0 ? 'z' : '') + (j === nz - 1 ? 'Z' : ''));
        const p = this._add(
          {
            kind: 'ceiling', material: 'concrete', surfaceType: 'plaster', parts: mb.blueprintParts(), castShadow: false,
            colliders: [{ s: 'box', h: [dx / 2, CEIL_T / 2, dz / 2], p: [0, CEIL_T / 2, 0] }],
            hx: dx / 2, hz: dz / 2, height: CEIL_T, penetrable: false, pen: 0, data: { house: 'ceiling' },
          },
          { x: cx, z: cz, y: CEIL }
        );
        this._ceilings.push(p);
      }
    }
  }

  // ---- floors (visual only: the physics floor is the slab at y = 0) -----------------------------
  _floorMesh(mat, rects, col, swap) {
    const mb = new MB(this.M);
    for (const r of rects) mb.quad(mat, [r.x0, 0, r.z0], [r.x1, 0, r.z0], [r.x1, 0, r.z1], [r.x0, 0, r.z1], [0, 1, 0], col, { swap });
    const m = mb.mesh();
    m.receiveShadow = true;
    m.castShadow = false;
    m.name = 'house-floor:' + mat;
    m.renderOrder = -1;
    this.group.add(m);
    return m;
  }

  _makeFloors() {
    const FM = { wood: 'f_boards', tile: 'f_tile', carpet: 'f_carpet', concrete: 'f_concrete' };
    for (const r of this.rooms) {
      if (r.outdoor) continue;
      const [w, e, n, s] = r.def.b;
      const col = r.def.ftint ? lin(r.def.ftint) : WHITE;
      // boards run the long way of the room
      const swap = r.floor === 'wood' && s - n > e - w;
      r.floorMesh = this._floorMesh(FM[r.floor], [{ x0: w, x1: e, z0: n, z1: s }], col, swap);
    }
    // outdoors: the hard patches, then grass over whatever is left of the lot around the house
    for (const p of PATCHES) this._floorMesh(p.mat, [p], WHITE, false);
    let grass = [{ x0: -LOT, x1: LOT, z0: -LOT, z1: LOT }];
    const cut = [{ x0: -14.85, x1: 14.85, z0: -11.85, z1: 5.85 }, ...PATCHES];
    for (const c of cut) grass = grass.flatMap((g) => subRect(g, c));
    this._floorMesh('f_grass', grass, WHITE, false);
    // metal threshold strips in the doorways
    const D = this._details;
    for (const op of this._ops) {
      if (op.kind === 'window') continue;
      const w = op.wallRef, we = new WE(D, w);
      const a = op.at - op.w / 2, b = op.at + op.w / 2;
      const hw = op.kind === 'open' ? 0.035 : op.ext || op.kind === 'garage' ? w.t / 2 + 0.02 : 0.045;
      const col = op.ext || op.kind === 'garage' ? [0.5, 0.5, 0.48] : [0.62, 0.52, 0.34];
      we.box('metal', a, b, 0.0, 0.006, -hw, hw, col, 'YdD');
    }
  }

  // ---- doors -----------------------------------------------------------------------------------
  _swingLimit(op, hingeU, lw, sign) {
    // largest opening angle (rad, <= 100 deg) at which the leaf stays clear of the other walls
    const w = op.wallRef;
    const hp = wp(w, hingeU, 0, 0);
    // closed leaf direction in the plan (from the hinge to the latch edge)
    const dir0 = w.axis === 'x' ? [-op.hinge, 0] : [0, -op.hinge];
    let ok = 0;
    for (let deg = 4; deg <= 100; deg += 4) {
      const a = sign * deg * DEG, c = Math.cos(a), s = Math.sin(a);
      // rotation about +Y by a: x' = x c + z s, z' = -x s + z c
      const dx = dir0[0] * c + dir0[1] * s, dz = -dir0[0] * s + dir0[1] * c;
      let hit = false;
      for (let k = 3; k <= 10 && !hit; k++) {
        const px = hp[0] + (dx * lw * k) / 10, pz = hp[2] + (dz * lw * k) / 10;
        for (const r of this._rects) {
          if (r.wall === w) continue;
          if (px > r.x0 - 0.05 && px < r.x1 + 0.05 && pz > r.z0 - 0.05 && pz < r.z1 + 0.05) {
            hit = true;
            break;
          }
        }
      }
      if (hit) break;
      ok = deg;
    }
    return Math.max(10, ok - 2) * DEG;
  }

  _makeDoors() {
    const R = this.R, world = this.world;
    const Y = new THREE.Vector3(0, 1, 0);
    for (const op of this._ops) {
      if (op.kind === 'window') continue;
      const w = op.wallRef;
      const nx = w.axis === 'x' ? 0 : 1, nz = w.axis === 'x' ? 1 : 0; // from the low side to the high side
      const L = op.kind === 'door' ? (op.ext ? LIN_EXT : LIN) : op.kind === 'garage' ? LIN_GAR : 0;
      const door = {
        id: op.id, x: op.x, z: op.z, nx, nz, width: op.w - 2 * L, height: op.head - L,
        roomA: op.roomLo ? op.roomLo.id : null, roomB: op.roomHi ? op.roomHi.id : null,
        kind: op.kind, leaf: null, openAmount: 1, broken: false, exterior: !!(op.ext || op.kind === 'garage'), wall: w.id, axis: w.axis,
        isOpen() {
          return this.openAmount > 0.5;
        },
        setOpen() {},
        toggle() {},
      };
      this.doors.push(door);
      op.door = door;
      if (op.kind === 'garage') this._garageDoor(op);
      if (op.kind !== 'door') continue;

      // ---- the leaf
      const clear = op.w - 2 * L;
      const lw = clear - 0.008, lt = op.ext ? 0.046 : 0.04, lh = op.head - L - 0.012;
      const tint = op.tint ? lin(op.tint) : lin(0xe9e7de);
      const leaf = buildLeaf(this.M, { w: lw, h: lh, t: lt, y0: 0.008, style: op.style || 'panel4', tint, hinge: op.hinge, plate: !!op.plate, metal: op.ext ? [0.75, 0.6, 0.3] : [0.66, 0.65, 0.62] });
      const rot = w.axis === 'x' ? null : new THREE.Matrix4().makeRotationY(-Math.PI / 2); // canonical x -> world z
      const hingeU = op.at + op.hinge * (lw / 2 + 0.003);
      const hp = wp(w, hingeU, 0, 0);
      // default swing: yaw sign that carries the latch edge to the `swing` side of the wall
      const ax = w.axis === 'x' ? 1 : -1;
      const yawToSide = (s) => s * op.hinge * ax;
      const limPos = this._swingLimit(op, hingeU, lw, 1), limNeg = this._swingLimit(op, hingeU, lw, -1);
      const openAngle = (sg) => Math.min(sg > 0 ? limPos : limNeg, 96 * DEG) - 0.02;
      let start = op.start;
      if (start === '?') start = this.rng() < 0.4 ? 'closed' : this.rng() < 0.5 ? 'ajar' : 'open';
      else if (!op.ext && this.rng() < 0.18) start = start === 'closed' ? 'ajar' : start === 'ajar' ? 'closed' : 'open';
      const sg0 = yawToSide(op.swing);
      const a0 = start === 'closed' ? 0 : start === 'open' ? sg0 * openAngle(sg0) : sg0 * Math.min(openAngle(sg0), (14 + this.rng() * 26) * DEG);
      // pose: rotate the closed leaf (centred in the opening) about the hinge
      const vx = op.x - hp[0], vz = op.z - hp[2];
      const c = Math.cos(a0), s = Math.sin(a0);
      const pos = new THREE.Vector3(hp[0] + vx * c + vz * s, 0, hp[2] - vx * s + vz * c);
      const quat = new THREE.Quaternion().setFromAxisAngle(Y, a0);
      const hw = (lw - 0.035) / 2, hh = lh / 2 - 0.015, cxo = -op.hinge * 0.0125;
      const xw = w.axis === 'x';
      const mass = op.ext ? 38 : 24;
      Object.assign(door, {
        leaf: null, angle: a0, target: a0, mode: a0 === 0 ? 'latched' : 'hold', limPos, limNeg, hinge: { x: hp[0], z: hp[2] }, hingeSide: op.hinge, start,
        dir0: w.axis === 'x' ? [-op.hinge, 0] : [0, -op.hinge], leafWidth: lw, _litAngle: a0,
      });
      const prop = this._add(
        {
          kind: 'door', material: 'wood', surfaceType: 'wood', parts: leaf.blueprintParts(rot),
          colliders: [{ s: 'box', h: xw ? [hw, hh, lt / 2] : [lt / 2, hh, hw], p: xw ? [cxo, 0.008 + lh / 2, 0] : [0, 0.008 + lh / 2, cxo] }],
          hx: xw ? lw / 2 : lt / 2, hz: xw ? lt / 2 : lw / 2, height: lh + 0.008,
          dynamic: true, mass, penetrable: true, pen: 0.55, friction: 0.35, linDamp: 0.1, angDamp: DOOR_ANGDAMP,
          data: {
            house: 'door', door,
            breakable: {
              material: 'wood', hp: op.ext ? 260 : 200,
              onBreak: () => {
                door.broken = true;
                door.leaf = null;
                door.openAmount = 1;
              },
            },
          },
        },
        { pos, quat }
      );
      door.leaf = prop;
      // ---- the hinge: a revolute joint to the wall piece on the hinge side
      const jamb = op.hinge < 0 ? op.jambLo : op.jambHi;
      let anchorBody = jamb ? jamb.body : null;
      let a1;
      if (anchorBody) {
        const jp = jamb.home.pos;
        a1 = { x: hp[0] - jp.x, y: 1.0, z: hp[2] - jp.z };
      } else {
        anchorBody = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(hp[0], 0, hp[2]));
        a1 = { x: 0, y: 1.0, z: 0 };
      }
      const hl = op.hinge * (lw / 2 + 0.003);
      const a2 = xw ? { x: hl, y: 1.0, z: 0 } : { x: 0, y: 1.0, z: hl };
      const joint = world.createImpulseJoint(R.JointData.revolute(a1, a2, { x: 0, y: 1, z: 0 }), anchorBody, prop.body, true);
      joint.setContactsEnabled(false);
      joint.setLimits(-limNeg, limPos);
      joint.configureMotorModel(R.MotorModel.ForceBased);
      const inertia = (mass * lw * lw) / 3; // of the leaf about its hinge
      door.joint = joint;
      door._motor = null;
      door._settle = 0;
      const house = this;
      const setMotor = (target, k, cdamp) => {
        const key = target.toFixed(3) + '|' + k;
        if (door._motor === key) return;
        door._motor = key;
        // torque = inertia * (k * error - c * speed); the body's own angular damping does part of c
        joint.configureMotorPosition(target, k * inertia, Math.max(0, cdamp - DOOR_ANGDAMP) * inertia);
      };
      door._setMotor = setMotor;
      door.openAngle = openAngle;
      door.yawToSide = yawToSide;
      door.defaultSign = sg0;
      door.setOpen = function (open, awayFrom) {
        const leafP = this.leaf;
        if (!leafP || leafP.removed) return;
        let tgt = 0;
        if (open) {
          let sg = Math.abs(this.angle) > 0.12 ? Math.sign(this.angle) : this.defaultSign;
          if (awayFrom && Math.abs(this.angle) <= 0.12) {
            const sd = (awayFrom.x - this.x) * this.nx + (awayFrom.z - this.z) * this.nz; // > 0: the opener stands on the roomB side
            sg = yawToSide(sd > 0 ? -1 : 1);
          }
          if (openAngle(sg) < 40 * DEG) sg = -sg; // no room to swing that way
          tgt = sg * openAngle(sg);
        }
        this.target = tgt;
        this.mode = 'drive';
        this._settle = 0;
        setMotor(tgt, DOOR_DRIVE[0], DOOR_DRIVE[1]);
        leafP.body.wakeUp();
        house._wake = true;
      };
      door.toggle = function (awayFrom) {
        this.setOpen(!this.isOpen(), awayFrom);
      };
      if (a0 === 0) setMotor(0, DOOR_LATCH[0], DOOR_LATCH[1]);
      else setMotor(a0, DOOR_HOLD[0], DOOR_HOLD[1]);
      door.openAmount = clamp(Math.abs(a0) / openAngle(Math.sign(a0) || 1), 0, 1);
    }
    // the yards flow into one another around the corners of the house
    const yard = (id, a, b, x, z, nx, nz, width) =>
      this.doors.push({
        id, x, z, nx, nz, width, height: 99, roomA: a, roomB: b, kind: 'open', leaf: null, openAmount: 1, broken: false, exterior: true, outdoor: true,
        isOpen: () => true, setOpen() {}, toggle() {},
      });
    yard('front-west', 'westyard', 'frontyard', (-LOT + HX0) / 2, HZ1, 0, 1, HX0 + LOT);
    yard('front-east', 'eastyard', 'frontyard', (LOT + HX1) / 2, HZ1, 0, 1, LOT - HX1);
    yard('back-west', 'backyard', 'westyard', (-LOT + HX0) / 2, HZ0, 0, 1, HX0 + LOT);
    yard('back-east', 'backyard', 'eastyard', (LOT + HX1) / 2, HZ0, 0, 1, LOT - HX1);
  }

  // the up-and-over garage door, stowed open under the ceiling on its tracks
  _garageDoor(op) {
    const w = op.wallRef;
    const inside = op.fP.outdoor ? -1 : 1; // direction (in z for the south wall) into the garage
    const a = op.at - op.w / 2 + LIN_GAR, b = op.at + op.w / 2 - LIN_GAR;
    const zf = w.c + inside * (w.t / 2 + 0.06);
    const depth = 2.15, y0 = 2.3;
    const mb = new MB(this.M, op.at, y0, zf + (inside * depth) / 2);
    const pc = [0.78, 0.78, 0.74];
    const n = 4;
    for (let k = 0; k < n; k++) {
      const z0 = zf + (inside * depth * k) / n + inside * 0.006, z1 = zf + (inside * depth * (k + 1)) / n - inside * 0.006;
      mb.box('metal', a + 0.02, y0, z0, b - 0.02, y0 + 0.04, z1, pc);
      // pressed ribs on the face that shows from below
      for (const f of [0.33, 0.66]) mb.box('metal', a + 0.06, y0 - 0.006, z0 + (z1 - z0) * f - 0.012, b - 0.06, y0, z0 + (z1 - z0) * f + 0.012, mulc(pc, 0.85), 'xXyzZ');
    }
    // tracks
    for (const x of [a - 0.01, b + 0.01]) {
      mb.box('metal', x - 0.02, y0 - 0.03, zf, x + 0.02, y0 + 0.05, zf + inside * (depth + 0.1), [0.45, 0.45, 0.44]);
      this._details.box('metal', x - 0.02, 0, zf - inside * 0.04, x + 0.02, y0, zf, [0.45, 0.45, 0.44], 'xXzZ');
    }
    this._add(
      {
        kind: 'garagedoor', material: 'metal', surfaceType: 'metal', parts: mb.blueprintParts(),
        colliders: [{ s: 'box', h: [(b - a) / 2, 0.03, depth / 2], p: [0, 0.02, 0] }],
        hx: (b - a) / 2, hz: depth / 2, height: 0.06, penetrable: true, pen: 0.7, data: { house: 'garagedoor' },
      },
      { x: op.at, z: zf + (inside * depth) / 2, y: y0 }
    );
  }

  // ---- yard: perimeter wall, gate, garden wall, porch ---------------------------------------------
  _freeWall(def) {
    const w = { t: 0.24, h: 2.3, free: true, finish: FIN_GARDEN, splits: [], maxPiece: 5.8, ...def };
    const J = { type: 'joint' };
    const segs = def.segs || [[def.a, def.b]];
    for (const [a, b] of segs) {
      const n = Math.max(1, Math.ceil((b - a) / w.maxPiece - 1e-6));
      for (let k = 0; k < n; k++) {
        const u0 = a + ((b - a) * k) / n, u1 = a + ((b - a) * (k + 1)) / n;
        this._emitPiece(w, u0, u1, k === 0 ? { type: 'cap' } : J, k === n - 1 ? { type: 'cap' } : J);
      }
    }
  }

  _makeYard() {
    const M = this.M;
    // perimeter: the north and south walls run corner to corner, east and west fit between them
    const gx = -11.75, gw = 3.7; // vehicle gate in the south wall, on the drive
    this._freeWall({ id: 'pN', axis: 'x', c: -LOT, a: -LOT - 0.12, b: LOT + 0.12 });
    this._freeWall({ id: 'pS', axis: 'x', c: LOT, segs: [[-LOT - 0.12, gx - gw / 2], [gx + gw / 2, LOT + 0.12]], pier: 0.46, pierUp: 0.3 });
    this._freeWall({ id: 'pW', axis: 'z', c: -LOT, a: -LOT + 0.12, b: LOT - 0.12, piers: false });
    this._freeWall({ id: 'pE', axis: 'z', c: LOT, a: -LOT + 0.12, b: LOT - 0.12, piers: false });
    // the gate: two sheet-steel leaves, shut
    {
      const mb = new MB(M, gx, 0, LOT);
      const gc = lin(0x2b3a34), fc = mulc(gc, 0.7);
      for (const s of [-1, 1]) {
        const x0 = gx + (s < 0 ? -gw / 2 + 0.02 : 0.01), x1 = gx + (s < 0 ? -0.01 : gw / 2 - 0.02);
        mb.box('metal', x0, 0.06, LOT - 0.012, x1, 2.05, LOT + 0.012, gc);
        // frame and braces on the inside face
        for (const [a, b, c, d] of [[x0, 0.06, x1, 0.14], [x0, 1.97, x1, 2.05], [x0, 0.06, x0 + 0.07, 2.05], [x1 - 0.07, 0.06, x1, 2.05], [x0, 1.0, x1, 1.07]]) {
          mb.box('metal', a, b, LOT - 0.045, c, d, LOT - 0.012, fc, 'xXyYz');
        }
      }
      this._add(
        {
          kind: 'gate', material: 'metal', surfaceType: 'metal', parts: mb.blueprintParts(),
          colliders: [{ s: 'box', h: [gw / 2 - 0.02, 1.0, 0.03], p: [0, 1.05, -0.01] }],
          hx: gw / 2, hz: 0.04, height: 2.05, penetrable: true, pen: 0.5, data: { house: 'gate' },
        },
        { x: gx, z: LOT }
      );
    }
    // low front garden wall: cover on the approach, a gap with taller piers where the path goes through
    this._freeWall({ id: 'gF', axis: 'x', c: 13.6, h: 1.0, t: 0.22, segs: [[-8.9, -3.75], [-1.75, LOT - 0.12]], maxPiece: 3.5, pier: 0.34, pierUp: 0.28, piers: 'ends' });
    // a short return wall beside the drive
    this._freeWall({ id: 'gD', axis: 'z', c: -8.9, h: 1.0, t: 0.22, segs: [[13.71, 17.2]], maxPiece: 3.5, piers: false });
    // back garden: a low wall around the patio corner
    this._freeWall({ id: 'gB', axis: 'x', c: -16.3, h: 0.85, t: 0.22, segs: [[1.2, 7.5]], maxPiece: 3.2, piers: false });
    this._freeWall({ id: 'gB2', axis: 'z', c: 7.5, h: 0.85, t: 0.22, segs: [[-16.19, -13.6]], maxPiece: 3.2, piers: false });

    // ---- porch: two posts and a canopy over the front door
    const px0 = -5.4, px1 = -0.1, pz1 = 8.5, py = 2.5;
    for (const x of [px0 + 0.2, px1 - 0.2]) {
      const mb = new MB(M, x, 0, pz1 - 0.2);
      const pc = lin(0xe4e2d8);
      mb.box('trim', x - 0.065, 0, pz1 - 0.265, x + 0.065, py, pz1 - 0.135, pc, 'xXzZ');
      mb.box('concrete', x - 0.1, 0, pz1 - 0.3, x + 0.1, 0.12, pz1 - 0.1, [0.8, 0.8, 0.78], 'xXzZY');
      this._add(
        {
          kind: 'post', material: 'wood', surfaceType: 'wood', parts: mb.blueprintParts(),
          colliders: [{ s: 'box', h: [0.065, py / 2, 0.065], p: [0, py / 2, 0] }],
          hx: 0.065, hz: 0.065, height: py, penetrable: true, pen: 0.5, data: { house: 'post' },
        },
        { x, z: pz1 - 0.2 }
      );
    }
    {
      const mb = new MB(M);
      const pc = lin(0xe4e2d8);
      // beams, boarded soffit, lead-grey top with a fall to the front
      mb.box('trim', px0, py, HZ1, px1, py + 0.16, pz1, pc, 'xXyZ');
      mb.quad('concrete', [px0 - 0.04, py + 0.2, HZ1], [px1 + 0.04, py + 0.2, HZ1], [px1 + 0.04, py + 0.16, pz1 + 0.05], [px0 - 0.04, py + 0.16, pz1 + 0.05], [0, 1, 0.02], [0.42, 0.44, 0.47]);
      const m = mb.mesh();
      m.castShadow = m.receiveShadow = true;
      m.name = 'house-porch';
      this.roofGroup.add(m);
    }
    // house number by the front door
    this._numberPlate(-3.62, 1.55, HZ1 + 0.012);
  }

  _numberPlate(x, y, z) {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 96;
    const g = c.getContext('2d');
    g.fillStyle = '#1b1d1c';
    g.fillRect(0, 0, 128, 96);
    g.strokeStyle = '#b8b29a';
    g.lineWidth = 3;
    g.strokeRect(5, 5, 118, 86);
    g.fillStyle = '#e4dfcc';
    g.font = 'bold 62px Georgia, serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('47', 64, 52);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.15), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, metalness: 0.1 }));
    m.position.set(x, y, z);
    m.name = 'house-number';
    this.group.add(m);
  }

  // ---- built-in bits: chimney breast, vents, hatch, fuse box, tap -----------------------------------
  _makeBuiltIns() {
    const M = this.M, D = this._details;
    const wall = (id) => this._walls.find((w) => w.id === id);
    // chimney breast with a blocked-up fireplace, in the living room under the stack
    {
      const room = this._roomById.get('living'), fin = room.fin, b = fin.bands[0];
      const x0 = 0.45, x1 = 1.75, z0 = room.z0, z1 = room.z0 + 0.36, top = CEIL;
      const fx0 = 0.72, fx1 = 1.48, fy = 0.86, fd = 0.22; // the opening
      const mb = new MB(M, (x0 + x1) / 2, 0, (z0 + z1) / 2);
      mb.box(b.mat, x0, 0, z0, x1, top, z1, b.col, 'xX');
      // front, around the opening
      mb.quad(b.mat, [x0, 0, z1], [fx0, 0, z1], [fx0, top, z1], [x0, top, z1], [0, 0, 1], b.col);
      mb.quad(b.mat, [fx1, 0, z1], [x1, 0, z1], [x1, top, z1], [fx1, top, z1], [0, 0, 1], b.col);
      mb.quad(b.mat, [fx0, fy, z1], [fx1, fy, z1], [fx1, top, z1], [fx0, top, z1], [0, 0, 1], b.col);
      // the recess: sooty brick, a cast iron plate across the back
      const soot = [0.16, 0.14, 0.13];
      const zb = z1 - fd;
      mb.quad('brickPaint', [fx0, 0, zb], [fx0, 0, z1], [fx0, fy, z1], [fx0, fy, zb], [1, 0, 0], soot);
      mb.quad('brickPaint', [fx1, 0, zb], [fx1, 0, z1], [fx1, fy, z1], [fx1, fy, zb], [-1, 0, 0], soot);
      mb.quad('brickPaint', [fx0, fy, zb], [fx1, fy, zb], [fx1, fy, z1], [fx0, fy, z1], [0, -1, 0], soot);
      mb.quad('brickPaint', [fx0, 0, zb], [fx1, 0, zb], [fx1, fy, zb], [fx0, fy, zb], [0, 0, 1], soot);
      mb.box('metal', fx0 + 0.06, 0.02, z1 - fd + 0.004, fx1 - 0.06, fy - 0.1, z1 - fd + 0.012, [0.08, 0.08, 0.085], 'xXyYZ');
      // timber surround and mantel shelf
      const tc = lin(0xe6e2d6);
      mb.box('trim', fx0 - 0.11, 0, z1, fx0, fy + 0.11, z1 + 0.035, tc, 'xXZ');
      mb.box('trim', fx1, 0, z1, fx1 + 0.11, fy + 0.11, z1 + 0.035, tc, 'xXZ');
      mb.box('trim', fx0, fy, z1, fx1, fy + 0.11, z1 + 0.035, tc, 'yZ');
      mb.box('trim', fx0 - 0.17, fy + 0.11, z1, fx1 + 0.17, fy + 0.15, z1 + 0.14, tc, 'xXyYZ');
      if (fin.skirting) {
        mb.box('trim', x0, 0, z1, fx0 - 0.11, SKIRT_H, z1 + SKIRT_T, fin.skirting, 'xYZ');
        mb.box('trim', fx1 + 0.11, 0, z1, x1, SKIRT_H, z1 + SKIRT_T, fin.skirting, 'XYZ');
        mb.box('trim', x0 - SKIRT_T, 0, z0, x0, SKIRT_H, z1 + SKIRT_T, fin.skirting, 'xYZ');
        mb.box('trim', x1, 0, z0, x1 + SKIRT_T, SKIRT_H, z1 + SKIRT_T, fin.skirting, 'XYZ');
      }
      this._add(
        {
          kind: 'chimneybreast', material: 'concrete', surfaceType: 'plaster', parts: mb.blueprintParts(), castShadow: false,
          colliders: [
            { s: 'box', h: [(fx0 - x0) / 2, top / 2, (z1 - z0) / 2], p: [(x0 + fx0) / 2 - (x0 + x1) / 2, top / 2, 0] },
            { s: 'box', h: [(x1 - fx1) / 2, top / 2, (z1 - z0) / 2], p: [(fx1 + x1) / 2 - (x0 + x1) / 2, top / 2, 0] },
            { s: 'box', h: [(fx1 - fx0) / 2, (top - fy) / 2, (z1 - z0) / 2], p: [0, (top + fy) / 2, 0] },
            { s: 'box', h: [(fx1 - fx0) / 2, fy / 2, (z1 - z0 - fd) / 2], p: [0, fy / 2, -fd / 2] },
          ],
          hx: (x1 - x0) / 2, hz: (z1 - z0) / 2, height: top, penetrable: false, pen: 0, data: { house: 'chimneybreast' },
        },
        { x: (x0 + x1) / 2, z: (z0 + z1) / 2 }
      );
      this._shadow.push([x0, 0, z0, x1, top, z1]);
      const r = { x0, x1, z0, z1, wall: { free: false }, h: top };
      this._rects.push(r);
    }
    // air bricks low in the outside walls
    const terra = [0.2, 0.09, 0.06];
    for (const [id, s, us] of [['S', 1, [-13.9, -8.0, 2.5, 8.9, 13.5]], ['N', -1, [-13.5, -8.0, -3.0, 6.9, 13.6]], ['W', -1, [-10.8, -7.4, -1.6, 4.6]], ['E', 1, [-11.0, -7.6, -0.4]]]) {
      const w = wall(id), we = new WE(D, w), ht = w.t / 2;
      for (const u of us) {
        we.box('trim', u - 0.108, u + 0.108, 0.225, 0.29, s * ht, s * (ht + 0.005), terra, 'uUyY' + side(s));
        for (let k = 0; k < 6; k++) we.box('metal', u - 0.095 + k * 0.034, u - 0.075 + k * 0.034, 0.235, 0.28, s * (ht + 0.005), s * (ht + 0.006), [0.02, 0.02, 0.02], side(s));
      }
    }
    const grille = (we, u, y, s, ht, wdt = 0.2, hgt = 0.2, col = [0.88, 0.88, 0.85]) => {
      we.box('plastic', u - wdt / 2, u + wdt / 2, y, y + hgt, s * ht, s * (ht + 0.012), col, 'uUyY' + side(s));
      const n = Math.round(hgt / 0.028);
      for (let k = 1; k < n; k++) we.box('plastic', u - wdt / 2 + 0.015, u + wdt / 2 - 0.015, y + (k * hgt) / n - 0.004, y + (k * hgt) / n + 0.004, s * (ht + 0.012), s * (ht + 0.013), mulc(col, 0.35), side(s));
    };
    {
      // shower room extractor (inside and out), kitchen extractor outlet, boiler flue, outside tap
      const e = wall('E'), we = new WE(D, e);
      grille(we, -6.95, 2.2, -1, e.t / 2);
      grille(we, -6.95, 2.2, 1, e.t / 2, 0.2, 0.2, [0.75, 0.74, 0.7]);
      const n = wall('N'), wn = new WE(D, n);
      grille(wn, -7.3, 2.15, -1, n.t / 2, 0.24, 0.24, [0.75, 0.74, 0.7]);
      const w = wall('W'), x = w.c - w.t / 2;
      D.cyl('metal', [x, 2.05, -2.0], [x - 0.16, 2.05, -2.0], 0.055, 0.055, 12, [0.85, 0.85, 0.83], 'b');
      D.cyl('metal', [x - 0.16, 2.05, -2.0], [x - 0.2, 2.05, -2.0], 0.07, 0.07, 12, [0.8, 0.8, 0.78], 'ab');
      D.cyl('metal', [x - 0.03, 0, -1.55], [x - 0.03, 0.55, -1.55], 0.009, 0.009, 6, [0.72, 0.45, 0.3], '');
      D.cyl('metal', [x, 0.55, -1.55], [x - 0.075, 0.55, -1.55], 0.012, 0.012, 6, [0.78, 0.66, 0.36], 'b');
      D.cyl('metal', [x - 0.06, 0.55, -1.55], [x - 0.06, 0.6, -1.55], 0.006, 0.006, 6, [0.78, 0.66, 0.36], 'b');
      D.box('metal', x - 0.085, 0.598, -1.575, x - 0.035, 0.606, -1.525, [0.6, 0.1, 0.08]);
    }
    {
      // fuse box in the garage, bell push by the front door
      const c = wall('C'), we = new WE(D, c), ht = c.t / 2;
      we.box('plastic', -13.0, -12.62, 1.42, 1.7, ht, ht + 0.095, [0.86, 0.86, 0.84], 'uUyYD');
      we.box('plastic', -12.97, -12.65, 1.47, 1.62, ht + 0.095, ht + 0.1, [0.35, 0.37, 0.4], 'D');
      we.box('plastic', -12.84, -12.8, 1.7, CEIL, ht, ht + 0.03, [0.9, 0.9, 0.88], 'uUD');
      const s = wall('S'), ws = new WE(D, s), hs = s.t / 2;
      ws.box('plastic', -3.585, -3.555, 1.2, 1.275, hs, hs + 0.014, [0.9, 0.9, 0.88], 'uUyYD');
      ws.box('metal', -3.578, -3.562, 1.215, 1.235, hs + 0.014, hs + 0.018, [0.8, 0.7, 0.4], 'uUyYD');
    }
    {
      // loft hatch in the bedroom corridor's ceiling, extractor in the windowless bathroom's
      const hx = 6.95, hz = 0.9, a = 0.34, tc = lin(0xe9e7de);
      D.box('trim', hx - a, CEIL - 0.014, hz - a, hx + a, CEIL, hz + a, tc, 'xXyzZ');
      D.box('trim', hx - a + 0.045, CEIL - 0.02, hz - a + 0.045, hx + a - 0.045, CEIL - 0.014, hz + a - 0.045, mulc(tc, 0.96), 'xXyzZ');
      const bx = 9.0, bz = -6.75;
      D.box('plastic', bx - 0.11, CEIL - 0.02, bz - 0.11, bx + 0.11, CEIL, bz + 0.11, [0.9, 0.9, 0.88], 'xXyzZ');
      for (let k = 0; k < 5; k++) D.box('plastic', bx - 0.085, CEIL - 0.022, bz - 0.08 + k * 0.035, bx + 0.085, CEIL - 0.02, bz - 0.062 + k * 0.035, [0.3, 0.3, 0.3], 'y');
    }
  }

  // a few loose things from the prop library in the yards (physical, shootable; cover on the way in)
  _dressYard() {
    const P = this.props, own = this._own, rng = this.rng;
    const put = (kind, x, z, yaw = 0, opts = {}) => {
      try {
        own.push(P.spawn(kind, { x, z, yaw, opts, seed: Math.floor(rng() * 0x7fffffff) }));
      } catch (e) {
        console.warn('house: could not place', kind, e.message);
      }
    };
    put('drum', -13.75, 6.75, 20, { color: 0x1c4a8c }); // water butt under the downpipe
    put('pallets', -8.2, 9.7, 12, { count: 3 });
    put('crate', -7.3, 11.0, -20, { size: 'M' });
    put('pallets', 4.6, 16.6, 78, { count: 4 }); // between the start and the front wall
    put('crate', 6.15, 16.2, 8, { size: 'L' });
    put('drum', -8.55, -12.7, 0, { color: 0x4a5a30 });
    put('crate', -6.4, -13.0, 5, { size: 'L' });
    put('pallets', 5.7, -13.3, 95, { count: 2 });
    put('tyre', 16.4, -8.6, 0);
    put('drum', -17.6, -8.6, 0, { color: 0x25282b });
  }

  // ---- roof (visual only) ------------------------------------------------------------------------
  _makeRoof() {
    const M = this.M, mb = new MB(M);
    const ov = 0.55, ye = 2.8, pitch = 17.5 * DEG;
    const x0 = HX0 - ov, x1 = HX1 + ov, z0 = HZ0 - ov, z1 = HZ1 + ov;
    const half = (z1 - z0) / 2, rise = half * Math.tan(pitch), yr = ye + rise;
    const zc = (z0 + z1) / 2, rx0 = x0 + half, rx1 = x1 - half;
    const g = mb.gb('roof');
    const tile = M.roof.userData.tile;
    const slopeLen = half / Math.cos(pitch);
    // each face: eave corners e0 -> e1 (left to right seen from outside), ridge points r1, r0; u along the eave, v up the slope
    const faceQ = (e0, e1, r1, r0, n, eaveLen, inset) => {
      const v = (p, u, vv) => g.v(p[0], p[1], p[2], n[0], n[1], n[2], u / tile[0], vv / tile[1], WHITE);
      const a = v(e0, 0, 0), b = v(e1, eaveLen, 0);
      if (r0 === r1) {
        const c = v(r0, eaveLen / 2, slopeLen);
        g.triN(a, b, c);
      } else {
        const c = v(r1, eaveLen - inset, slopeLen), d = v(r0, inset, slopeLen);
        g.quadN(a, b, c, d);
      }
    };
    const ny = Math.cos(pitch), nh = Math.sin(pitch);
    const SW = [x0, ye, z1], SE = [x1, ye, z1], NE = [x1, ye, z0], NW = [x0, ye, z0], RW = [rx0, yr, zc], RE = [rx1, yr, zc];
    faceQ(SW, SE, RE, RW, [0, ny, nh], x1 - x0, half);
    faceQ(NE, NW, RW, RE, [0, ny, -nh], x1 - x0, half);
    faceQ(SE, NE, RE, RE, [nh, ny, 0], z1 - z0, half);
    faceQ(NW, SW, RW, RW, [-nh, ny, 0], z1 - z0, half);
    // ridge and hip cappings
    const cap = (p, q) => mb.cyl('roof', p, q, 0.09, 0.09, 6, [0.8, 0.74, 0.7], 'ab');
    cap([rx0, yr + 0.02, zc], [rx1, yr + 0.02, zc]);
    for (const [e, r] of [[SW, RW], [NW, RW], [SE, RE], [NE, RE]]) cap([e[0], e[1] + 0.02, e[2]], [r[0], r[1] + 0.02, r[2]]);
    // fascia, soffit, gutters
    const fc = lin(0xe3e1d6), ys = 2.6;
    mb.box('trim', x0, ys, z0, x1, ye + 0.02, z0 + 0.025, fc, 'zZ');
    mb.box('trim', x0, ys, z1 - 0.025, x1, ye + 0.02, z1, fc, 'zZ');
    mb.box('trim', x0, ys, z0, x0 + 0.025, ye + 0.02, z1, fc, 'xX');
    mb.box('trim', x1 - 0.025, ys, z0, x1, ye + 0.02, z1, fc, 'xX');
    const sc = lin(0xdcdacf);
    mb.box('trim', x0, ys, z0, x1, ys, HZ0, sc, 'y');
    mb.box('trim', x0, ys, HZ1, x1, ys, z1, sc, 'y');
    mb.box('trim', x0, ys, HZ0, HX0, ys, HZ1, sc, 'y');
    mb.box('trim', HX1, ys, HZ0, x1, ys, HZ1, sc, 'y');
    const gc = [0.09, 0.09, 0.09];
    const gt = ye - 0.03, gb2 = ye - 0.11;
    mb.box('plastic', x0 - 0.1, gb2, z1, x1 + 0.1, gt, z1 + 0.1, gc, 'xXyYZ');
    mb.box('plastic', x0 - 0.1, gb2, z0 - 0.1, x1 + 0.1, gt, z0, gc, 'xXyYz');
    mb.box('plastic', x0 - 0.1, gb2, z0, x0, gt, z1, gc, 'xyY');
    mb.box('plastic', x1, gb2, z0, x1 + 0.1, gt, z1, gc, 'XyY');
    // downpipes: from the gutter back to the wall and down to a shoe
    const pipe = (x, z, dx, dz) => {
      const wx = x - dx * (ov + 0.01), wz = z - dz * (ov + 0.01); // at the wall face
      mb.cyl('plastic', [x + dx * 0.05, gb2, z + dz * 0.05], [x + dx * 0.05, gb2 - 0.12, z + dz * 0.05], 0.034, 0.034, 8, gc, '');
      mb.cyl('plastic', [x + dx * 0.05, gb2 - 0.1, z + dz * 0.05], [wx + dx * 0.045, gb2 - 0.42, wz + dz * 0.045], 0.034, 0.034, 8, gc, '');
      mb.cyl('plastic', [wx + dx * 0.045, gb2 - 0.4, wz + dz * 0.045], [wx + dx * 0.045, 0.12, wz + dz * 0.045], 0.034, 0.034, 8, gc, '');
      mb.cyl('plastic', [wx + dx * 0.045, 0.14, wz + dz * 0.045], [wx + dx * 0.13, 0.04, wz + dz * 0.13], 0.034, 0.034, 8, gc, 'b');
      for (const yy of [0.6, 1.5, 2.2]) mb.box('plastic', wx + dx * 0.045 - 0.045, yy, wz + dz * 0.045 - 0.045, wx + dx * 0.045 + 0.045, yy + 0.03, wz + dz * 0.045 + 0.045, gc);
    };
    pipe(-14.2, z1, 0, 1);
    pipe(8.4, z1, 0, 1);
    pipe(-8.2, z0, 0, -1);
    pipe(13.6, z0, 0, -1);
    pipe(x0, -6.9, -1, 0);
    pipe(x1, 0.5, 1, 0);
    // chimney stack over the living room / hall wall
    {
      const cx0 = 0.5, cx1 = 1.7, cz0 = -2.85, cz1 = -2.05, yb = yr - 1.0, ytp = yr + 0.75;
      mb.box('brick', cx0, yb, cz0, cx1, ytp, cz1, WHITE, 'xXzZ');
      mb.box('concrete', cx0 - 0.06, ytp, cz0 - 0.06, cx1 + 0.06, ytp + 0.09, cz1 + 0.06, [0.8, 0.8, 0.78]);
      for (const px of [0.82, 1.38]) mb.cyl('roof', [px, ytp + 0.09, -2.45], [px, ytp + 0.42, -2.45], 0.12, 0.1, 10, [0.9, 0.62, 0.5], 'b');
      // television aerial strapped to the stack
      const ac = [0.6, 0.6, 0.6], ax = cx1 + 0.02, az = -2.3, at = ytp + 1.5;
      mb.cyl('metal', [ax, ytp - 0.5, az], [ax, at, az], 0.014, 0.014, 6, ac, 'b');
      mb.cyl('metal', [ax, at - 0.08, az - 0.1], [ax, at - 0.08, az + 0.95], 0.008, 0.008, 5, ac, 'ab');
      for (let k = 0; k < 7; k++) mb.cyl('metal', [ax - 0.16 + k * 0.012, at - 0.08, az + 0.05 + k * 0.14], [ax + 0.16 - k * 0.012, at - 0.08, az + 0.05 + k * 0.14], 0.004, 0.004, 4, ac, '');
    }
    const m = mb.mesh();
    m.castShadow = true;
    m.receiveShadow = true;
    m.name = 'house-roof-mesh';
    this.roofGroup.add(m);
  }

  // ---- lights ------------------------------------------------------------------------------------
  _makeLights() {
    for (const d of LIGHT_DEFS) {
      const room = this._roomById.get(d.room);
      const fit = buildFitting(this.M, d.type, {});
      const y = d.y ?? CEIL;
      const yaw = (d.yaw || 0) * DEG;
      const base = fit.base.mesh();
      if (base) {
        base.position.set(d.x, y, d.z);
        base.rotation.y = yaw;
        base.updateMatrix();
        base.castShadow = false;
        base.receiveShadow = true;
        base.name = 'house-fitting';
        this.group.add(base);
      }
      const color = new THREE.Color(d.color);
      // The light sits well below its fitting and falls off more gently than the inverse square:
      // a point light a hand's width from the ceiling burns a white hole in it.
      const I = d.I * LIGHT_GAIN;
      // the decay also tells the house shader which tile of the lamp visibility atlas is this lamp's
      const light = new THREE.PointLight(color, d.on ? I : 0, d.dist, LIGHT_DECAY + (this.lights.length + 1) * 1e-4);
      light.position.set(d.x, y + Math.min(fit.lightY - 0.1, -LIGHT_DROP), d.z);
      light.castShadow = false;
      light.name = 'house-light:' + d.id;
      this.group.add(light);
      // the breakable glass / shade
      const geo = fit.glass.parts.get('glass').geometry();
      geo.translate(0, -fit.top, 0);
      const shade = d.shade ? new THREE.Color(d.shade) : new THREE.Color(0xf4f2ea);
      const glow = d.type === 'pendant' ? 0.85 : d.type === 'tube' ? 1.9 : 1.6;
      // While lit the shade shows by its glow alone: its own lamp sits a hand's width away and would
      // otherwise light it far past white (a ball of bloom in the middle of the room).
      const litShade = shade.clone().multiplyScalar(0.06);
      const mat = new THREE.MeshStandardMaterial({
        color: d.on ? litShade : shade, emissive: d.type === 'pendant' ? shade.clone().multiply(color) : color.clone(), emissiveIntensity: d.on ? glow : 0,
        roughness: d.type === 'pendant' ? 0.9 : 0.25, metalness: 0,
      });
      const mesh = new THREE.Mesh(geo, mat);
      const col = { ...fit.collider, p: [fit.collider.p[0], fit.collider.p[1] - fit.top, fit.collider.p[2]] };
      const rec = {
        id: d.id, room: d.room, light, prop: null, on: !!d.on, broken: false, intensity: I, flicker: !!d.flicker, type: d.type, x: d.x, z: d.z,
        setOn(b) {
          if (this.broken) b = false;
          this.on = !!b;
          light.intensity = b ? this.intensity : 0;
          mat.emissiveIntensity = b ? glow : 0;
          mat.color.copy(b ? litShade : shade);
          if (room && !room.outdoor) room.lit = this.on;
        },
      };
      const ext = col.s === 'box' ? [col.h[0], col.h[2]] : [col.r, col.r];
      rec.prop = this._add(
        {
          kind: 'light', material: 'metal', surfaceType: 'glass', mesh, colliders: [col],
          hx: ext[0], hz: ext[1], height: -fit.top, radius: col.s === 'cyl' ? col.r : 0,
          noMarks: true, castShadow: false, receiveShadow: false, penetrable: true, pen: 0.95, seeThrough: false,
          data: {
            house: 'light', light: rec,
            breakable: {
              material: 'glass', hp: 1,
              onBreak: () => {
                rec.broken = true;
                rec.setOn(false);
              },
            },
          },
        },
        { x: d.x, z: d.z, y: y + fit.top, yaw: d.yaw || 0 }
      );
      rec._mat = mat;
      rec._glow = glow;
      if (room && !room.outdoor) room.lit = rec.on;
      this.lights.push(rec);
    }
  }

  // ---- plan of what blocks light ------------------------------------------------------------------
  // 5 cm cells over the house: `stat` the walls, `cur` the walls and the door leaves as they stand,
  // `coarse` 20 cm cells flagged where anything is within 20 cm (lets rays stride across open floor)
  _makeOccupancy() {
    const fs = 0.05, X0 = HX0 - 0.6, Z0 = HZ0 - 0.6;
    const FW = Math.round((HX1 - HX0 + 1.2) / fs), FD = Math.round((HZ1 - HZ0 + 1.2) / fs);
    const CW = FW >> 2, CD = FD >> 2;
    const O = (this._occ = { fs, X0, Z0, FW, FD, CW, CD, stat: new Uint8Array(FW * FD), cur: new Uint8Array(FW * FD), cstat: new Uint8Array(CW * CD), coarse: new Uint8Array(CW * CD) });
    for (const r of this._rects) if (!r.wall.free) this._occFill(O.stat, r.x0, r.z0, r.x1, r.z1);
    for (let j = 0; j < FD; j++) {
      for (let i = 0; i < FW; i++) {
        if (!O.stat[j * FW + i]) continue;
        const c0 = Math.max(0, (i - 4) >> 2), c1 = Math.min(CW - 1, (i + 4) >> 2), d0 = Math.max(0, (j - 4) >> 2), d1 = Math.min(CD - 1, (j + 4) >> 2);
        for (let d = d0; d <= d1; d++) for (let c = c0; c <= c1; c++) O.cstat[d * CW + c] = 1;
      }
    }
    this._occDoors();
  }

  _occFill(occ, x0, z0, x1, z1) {
    const O = this._occ, fs = O.fs;
    const i0 = Math.max(0, Math.floor((x0 - O.X0) / fs)), i1 = Math.min(O.FW - 1, Math.ceil((x1 - O.X0) / fs) - 1);
    const j0 = Math.max(0, Math.floor((z0 - O.Z0) / fs)), j1 = Math.min(O.FD - 1, Math.ceil((z1 - O.Z0) / fs) - 1);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) occ[j * O.FW + i] = 1;
  }

  // walls plus every door leaf at its present angle
  _occDoors() {
    const O = this._occ, { FW, FD, CW, CD, cur, coarse } = O;
    cur.set(O.stat);
    coarse.set(O.cstat);
    for (const d of this.doors) {
      if (d.kind !== 'door' || d.broken || !d.leaf || d.leaf.removed) continue;
      const c = Math.cos(d.angle), s = Math.sin(d.angle);
      const dx = d.dir0[0] * c + d.dir0[1] * s, dz = -d.dir0[0] * s + d.dir0[1] * c;
      for (let t = 0.02; t <= d.leafWidth; t += 0.025) {
        const i = Math.floor((d.hinge.x + dx * t - O.X0) * 20), j = Math.floor((d.hinge.z + dz * t - O.Z0) * 20);
        if (i < 1 || j < 1 || i >= FW - 1 || j >= FD - 1) continue;
        cur[j * FW + i] = cur[j * FW + i + 1] = cur[(j + 1) * FW + i] = cur[(j + 1) * FW + i + 1] = 1;
        const c0 = Math.max(0, (i - 4) >> 2), c1 = Math.min(CW - 1, (i + 5) >> 2), d0 = Math.max(0, (j - 4) >> 2), d1 = Math.min(CD - 1, (j + 5) >> 2);
        for (let q = d0; q <= d1; q++) for (let p = c0; p <= c1; p++) coarse[q * CW + p] = 1;
      }
      d._litAngle = d.angle;
    }
  }

  // is the straight line (in plan) from (x, z) to (lx, lz) clear of walls and door leaves?
  _clearLine(x, z, lx, lz) {
    const O = this._occ, { X0, Z0, FW, FD, CW, cur, coarse } = O;
    let dx = lx - x, dz = lz - z;
    const d = Math.hypot(dx, dz);
    if (d < 0.1) return true;
    dx /= d;
    dz /= d;
    let t = 0.03;
    while (t < d) {
      const i = Math.floor((x + dx * t - X0) * 20), j = Math.floor((z + dz * t - Z0) * 20);
      if (i < 0 || j < 0 || i >= FW || j >= FD || !coarse[(j >> 2) * CW + (i >> 2)]) t += 0.2;
      else if (cur[j * FW + i]) return false;
      else t += 0.05;
    }
    return true;
  }

  // ---- lamps: what each can see ------------------------------------------------------------------
  // Point lights have no shadows here, so on their own they would shine through every wall. Each
  // lamp gets a tile of a small atlas instead: a plan, centred on the lamp, of the cells it can see
  // (walls and door leaves block). House materials look their fragment up in it (housetex.js).
  // Tiles are redone, a few cells at a time, as doors move.
  _bakeLamps() {
    const T = LAMP_T, n = this.lights.length, per = Math.max(1, Math.ceil(Math.sqrt(n)));
    if (this._lamp && this._lamp.tex) this._lamp.tex.dispose();
    const data = new Uint8Array(per * T * per * T);
    const tex = new THREE.DataTexture(data, per * T, per * T, THREE.RedFormat, THREE.UnsignedByteType);
    tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    this._lamp = { T, per, data, tex, raw: new Uint8Array(n * T * T), jobs: [] };
    for (let i = 0; i < n; i++) this._bakeLamp(i, null);
    tex.needsUpdate = true;
    houseUniforms.uHLMap.value = tex;
    houseUniforms.uHLight.value.set(LIGHT_DECAY, LAMP_HALF, per, 0.5 / T);
  }

  // door = null: the whole tile; else only the cells whose line to the lamp passes the door's swing
  _bakeLamp(li, door) {
    const Lm = this._lamp, T = Lm.T, cs = (2 * LAMP_HALF) / T;
    const L = this.lights[li], lx = L.x, lz = L.z, R = L.light.distance + 0.3;
    const raw = Lm.raw.subarray(li * T * T, (li + 1) * T * T);
    const O = this._occ;
    let ux = 0, uz = 0, tan = 0, dmin = 0, wedge = false;
    if (door) {
      const hx = door.hinge.x - lx, hz = door.hinge.z - lz, D = Math.hypot(hx, hz), r = door.leafWidth + 0.2;
      if (D - r > R) return false;
      if (D > r + 0.3) {
        wedge = true;
        ux = hx / D;
        uz = hz / D;
        tan = r / Math.sqrt(D * D - r * r);
        dmin = D - r;
      }
    }
    for (let j = 0; j < T; j++) {
      const z = lz - LAMP_HALF + (j + 0.5) * cs, cz = z - lz;
      for (let i = 0; i < T; i++) {
        const x = lx - LAMP_HALF + (i + 0.5) * cs, cx = x - lx;
        const d2 = cx * cx + cz * cz;
        if (wedge) {
          const al = cx * ux + cz * uz;
          if (al < dmin - 0.2 || Math.abs(cx * uz - cz * ux) > al * tan + 0.15) continue;
        }
        let v = 0;
        if (d2 <= R * R) {
          const fi = Math.floor((x - O.X0) * 20), fj = Math.floor((z - O.Z0) * 20);
          if (fi >= 0 && fj >= 0 && fi < O.FW && fj < O.FD && O.stat[fj * O.FW + fi]) v = 2;
          else v = this._clearLine(x, z, lx, lz) ? 1 : 0;
        }
        raw[j * T + i] = v;
      }
    }
    // into the atlas, softened a little; cells inside walls stay dark
    const per = Lm.per, AW = per * T, ox = (li % per) * T, oz = Math.floor(li / per) * T, data = Lm.data;
    for (let j = 0; j < T; j++) {
      for (let i = 0; i < T; i++) {
        const c = raw[j * T + i];
        let out = 0;
        if (c !== 2) {
          let sum = c * 2, cnt = 2;
          for (let dj = -1; dj <= 1; dj++) {
            const jj = j + dj;
            if (jj < 0 || jj >= T) continue;
            for (let di = -1; di <= 1; di++) {
              const ii = i + di;
              if ((!di && !dj) || ii < 0 || ii >= T) continue;
              const q = raw[jj * T + ii];
              if (q !== 2) {
                sum += q;
                cnt++;
              }
            }
          }
          out = Math.round((255 * sum) / cnt);
        }
        data[(oz + j) * AW + ox + i] = out;
      }
    }
    Lm.tex.needsUpdate = true;
    return true;
  }

  // a door has moved: redo the lamps that can reach it, a little per frame
  _lampsUpdate() {
    const Lm = this._lamp;
    if (!Lm) return;
    let moved = false;
    for (const d of this.doors) {
      if (d.kind !== 'door') continue;
      const gone = d.broken || !d.leaf || d.leaf.removed;
      if (gone ? d._litAngle === null : Math.abs(d.angle - d._litAngle) < 0.12 && !(d._litAngle !== d.angle && d.leaf.body.isSleeping())) continue;
      d._litAngle = gone ? null : d.angle;
      moved = true;
      for (let li = 0; li < this.lights.length; li++) {
        const L = this.lights[li];
        if (Math.hypot(L.x - d.hinge.x, L.z - d.hinge.z) - d.leafWidth > L.light.distance + 0.5) continue;
        if (!Lm.jobs.some((j) => j.li === li && j.door === d)) Lm.jobs.push({ li, door: d });
      }
    }
    if (moved) this._occDoors();
    const t0 = performance.now();
    while (Lm.jobs.length && performance.now() - t0 < 1.5) {
      const j = Lm.jobs.shift();
      this._bakeLamp(j.li, j.door);
    }
  }

  // ---- daylight ----------------------------------------------------------------------------------
  // A top-down map of how much sky light reaches each spot indoors: from every window (and the
  // open garage door) to every cell, blocked by the walls, plus a share of what the room as a
  // whole receives. House materials sample it per fragment; house.ambient is its value at the camera.
  _bakeDaylight() {
    const cs = 0.25, mg = 2;
    const X0 = HX0 - mg * cs, Z0 = HZ0 - mg * cs;
    const W = Math.round((HX1 - HX0) / cs) + 2 * mg, D = Math.round((HZ1 - HZ0) / cs) + 2 * mg;
    // the walls, and the doors that start shut (they keep the light out)
    const O = this._occ, FW = O.FW, FD = O.FD, fs = O.fs;
    const occ = new Uint8Array(O.stat);
    for (const op of this._ops) {
      if (op.kind !== 'door' || !op.door || op.door.start !== 'closed') continue;
      const w = op.wallRef, a = op.at - op.w / 2, b = op.at + op.w / 2;
      if (w.axis === 'x') this._occFill(occ, a, w.c - 0.03, b, w.c + 0.03);
      else this._occFill(occ, w.c - 0.03, a, w.c + 0.03, b);
    }
    const blocked = (x, z) => {
      const i = Math.floor((x - O.X0) / fs), j = Math.floor((z - O.Z0) / fs);
      return i >= 0 && j >= 0 && i < FW && j < FD && occ[j * FW + i] === 1;
    };
    // sources of sky light
    const srcs = [];
    for (const op of this._ops) {
      if (op.kind !== 'window' && op.kind !== 'garage') continue;
      const w = op.wallRef;
      const out = op.fP.outdoor ? 1 : -1;
      const h = op.kind === 'window' ? op.head - op.sill : op.head;
      for (let k = 0; k < 3; k++) {
        const u = op.at + op.w * ((k + 0.5) / 3 - 0.5);
        const p = wp(w, u, 0, 0);
        srcs.push({ x: p[0], z: p[2], nx: w.axis === 'x' ? 0 : out, nz: w.axis === 'x' ? out : 0, area: (op.w * h) / 3 });
      }
    }
    const cls = new Uint8Array(W * D); // 0 outside, 1 indoors, 2 wall
    const roomOf = new Int16Array(W * D).fill(-1);
    const direct = new Float32Array(W * D);
    const interior = this.rooms.filter((r) => !r.outdoor);
    for (let j = 0; j < D; j++) {
      for (let i = 0; i < W; i++) {
        const x = X0 + (i + 0.5) * cs, z = Z0 + (j + 0.5) * cs, c = j * W + i;
        if (x < HX0 || x > HX1 || z < HZ0 || z > HZ1) continue;
        if (blocked(x, z)) {
          cls[c] = 2;
          continue;
        }
        cls[c] = 1;
        for (let k = 0; k < interior.length; k++) {
          const r = interior[k];
          if (x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) {
            roomOf[c] = k;
            break;
          }
        }
        let f = 0;
        for (const s of srcs) {
          const dx = s.x - x, dz = s.z - z;
          const r2 = dx * dx + dz * dz;
          if (r2 > 144) continue;
          const r = Math.sqrt(r2);
          const cw = (dx * s.nx + dz * s.nz) / (r || 1);
          if (cw < 0.06) continue;
          // march to the opening
          const n = Math.ceil(r / 0.045);
          let vis = true;
          for (let q = 1; q < n; q++) {
            if (blocked(x + (dx * q) / n, z + (dz * q) / n)) {
              vis = false;
              break;
            }
          }
          if (vis) f += (s.area * cw) / (Math.PI * (r2 + 0.7));
        }
        direct[c] = f;
      }
    }
    // light bounced around each room; rooms the sun shines into get more of it
    const sum = new Float32Array(interior.length), cnt = new Float32Array(interior.length), sunny = new Float32Array(interior.length);
    const sd = this.gfx.sunDir || { x: 0.866, z: -0.35 };
    for (const op of this._ops) {
      if (op.kind !== 'window') continue;
      const out = op.fP.outdoor ? 1 : -1, w = op.wallRef;
      const facing = w.axis === 'x' ? out * sd.z : out * sd.x;
      const room = out > 0 ? op.roomLo : op.roomHi, k = interior.indexOf(room);
      if (facing > 0 && k >= 0) sunny[k] += (op.w * (op.head - op.sill) * facing) / ((room.x1 - room.x0) * (room.z1 - room.z0));
    }
    for (let c = 0; c < W * D; c++) {
      if (roomOf[c] >= 0) {
        sum[roomOf[c]] += direct[c];
        cnt[roomOf[c]]++;
      }
    }
    let val = new Float32Array(W * D);
    for (let c = 0; c < W * D; c++) {
      if (cls[c] === 0) val[c] = 1;
      else if (cls[c] === 1) {
        const k = roomOf[c];
        const bounce = k >= 0 && cnt[k] ? (sum[k] / cnt[k]) * 0.55 : 0;
        val[c] = 0.8 * (1 - Math.exp(-4.5 * (direct[c] + bounce + (k >= 0 ? sunny[k] : 0))));
      }
    }
    // soften (indoor cells only, never across a wall)
    for (let pass = 0; pass < 3; pass++) {
      const nv = new Float32Array(val);
      for (let j = 1; j < D - 1; j++) {
        for (let i = 1; i < W - 1; i++) {
          const c = j * W + i;
          if (cls[c] !== 1) continue;
          let s = val[c] * 2, n = 2;
          for (const o of [-1, 1, -W, W]) {
            if (cls[c + o] === 1) {
              s += val[c + o];
              n++;
            }
          }
          nv[c] = s / n;
        }
      }
      val = nv;
    }
    // cells inside walls take the darkest indoor neighbour (a soft contact shadow, never a leak)
    const out = new Float32Array(val);
    for (let j = 0; j < D; j++) {
      for (let i = 0; i < W; i++) {
        const c = j * W + i;
        if (cls[c] !== 2) continue;
        let m = 2;
        for (let dj = -2; dj <= 2; dj++) {
          for (let di = -2; di <= 2; di++) {
            const ii = i + di, jj = j + dj;
            if (ii < 0 || jj < 0 || ii >= W || jj >= D) continue;
            if (cls[jj * W + ii] === 1 && val[jj * W + ii] < m) m = val[jj * W + ii];
          }
        }
        out[c] = m > 1.5 ? 1 : m;
      }
    }
    const AMB_MIN = 0.07;
    const data = new Uint8Array(W * D);
    for (let c = 0; c < W * D; c++) {
      out[c] = cls[c] === 0 ? 1 : AMB_MIN + (1 - AMB_MIN) * out[c];
      data[c] = Math.round(out[c] * 255);
    }
    if (this._sky && this._sky.tex) this._sky.tex.dispose();
    const tex = new THREE.DataTexture(data, W, D, THREE.RedFormat, THREE.UnsignedByteType);
    tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    this._sky = { tex, val: out, W, D, X0, Z0, cs };
    houseUniforms.uHSky.value = tex;
    houseUniforms.uHSkyRect.value.set(X0, Z0, 1 / (W * cs), 1 / (D * cs));
    houseUniforms.uHAmb.value.z = CEIL + 0.05;
  }

  /** Sky light reaching a floor position: 1 outdoors, down to 0.05 in a windowless room. */
  daylightAt(x, z) {
    const s = this._sky;
    if (!s) return 1;
    const fx = clamp((x - s.X0) / s.cs - 0.5, 0, s.W - 1.001), fz = clamp((z - s.Z0) / s.cs - 0.5, 0, s.D - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
    const v = s.val, W = s.W;
    const a = v[j * W + i] + (v[j * W + i + 1] - v[j * W + i]) * tx;
    const b = v[(j + 1) * W + i] + (v[(j + 1) * W + i + 1] - v[(j + 1) * W + i]) * tx;
    return a + (b - a) * tz;
  }

  // ---- room graph --------------------------------------------------------------------------------
  _link() {
    for (const d of this.doors) {
      const a = this._roomById.get(d.roomA), b = this._roomById.get(d.roomB);
      if (a) a.doors.push(d.id);
      if (b) b.doors.push(d.id);
      if (a && b) {
        if (!a.neighbors.includes(b.id)) a.neighbors.push(b.id);
        if (!b.neighbors.includes(a.id)) b.neighbors.push(a.id);
      }
    }
    for (const op of this._ops) {
      if (op.kind !== 'window') continue;
      const w = op.wallRef;
      const inRoom = op.sIn > 0 ? op.roomHi : op.roomLo, outRoom = op.sIn > 0 ? op.roomLo : op.roomHi;
      const out = -op.sIn;
      const rec = {
        id: op.id, x: op.x, z: op.z, nx: w.axis === 'x' ? 0 : out, nz: w.axis === 'x' ? out : 0, width: op.w, sill: op.sill, head: op.head,
        room: inRoom ? inRoom.id : null, outside: outRoom ? outRoom.id : null,
        depth: w.t, frame: FRAME_W, frameDepth: FRAME_D, glassBottom: op.sill + 0.016, mullions: op.mullions || [],
      };
      this.windows.push(rec);
      if (inRoom) inRoom.windows.push(rec.id);
      if (outRoom) outRoom.windows.push(rec.id);
    }
  }

  // =============================================================================================
  // runtime
  // =============================================================================================
  // House materials take their sky light from the baked daylight map, whatever the game has done
  // to the scene's ambient light for the benefit of everything else (dimming it indoors by
  // house.ambient, say): this undoes that dimming for them.
  _syncAmbient() {
    const scene = this.gfx.scene;
    const ge = (scene.environmentIntensity ?? 1) / (this._baseEnv || 1);
    const gh = this._hemi ? this._hemi.intensity / (this._baseHemi || 1) : ge;
    houseUniforms.uHAmb.value.x = this.ambientScale / Math.max(0.02, (ge + gh) / 2);
  }

  setRoofVisible(v) {
    this.roofVisible = !!v;
    this.roofGroup.visible = this.roofVisible;
    for (const p of this._ceilings) if (!p.removed && p.mesh) p.mesh.visible = this.roofVisible;
  }

  update(dt, cameraPos) {
    this._time += dt;
    // ---- indoor factor and the sky light at the camera
    if (cameraPos) {
      const x = cameraPos.x, z = cameraPos.z;
      const d = Math.min(x - HX0, HX1 - x, z - HZ0, HZ1 - z); // > 0 inside the building
      const under = cameraPos.y < CEIL + 0.3 ? 1 : 0;
      const tIn = sstep(-0.2, 0.7, d) * under;
      this.indoor += (tIn - this.indoor) * (1 - Math.exp(-dt * 5));
      const amb = 1 + (this.daylightAt(x, z) - 1) * tIn;
      this.ambient += (amb - this.ambient) * (1 - Math.exp(-dt * 3.5));
    }
    this._syncAmbient();

    // ---- doors
    for (const d of this.doors) {
      if (d.kind !== 'door' || d.broken) continue;
      const leaf = d.leaf;
      if (!leaf || leaf.removed) {
        d.leaf = null;
        d.broken = true;
        d.openAmount = 1;
        continue;
      }
      const body = leaf.body;
      if (body.isSleeping() && d.mode !== 'drive') continue;
      const q = body.rotation();
      let ang = 2 * Math.atan2(q.y, q.w);
      if (ang > Math.PI) ang -= 2 * Math.PI;
      else if (ang < -Math.PI) ang += 2 * Math.PI;
      d.angle = ang;
      d.openAmount = clamp(Math.abs(ang) / d.openAngle(Math.sign(ang) || 1), 0, 1);
      const err = ang - d.target;
      const wv = Math.abs(body.angvel().y);
      if (d.mode === 'drive') {
        d._settle += dt;
        if ((Math.abs(err) < 0.05 && wv < 0.25) || d._settle > 3) {
          d.mode = d.target === 0 ? 'latched' : 'hold';
          if (d.target !== 0) d.target = ang;
        }
      } else if (d.mode === 'latched') {
        // a hard enough shove springs the latch
        if (Math.abs(err) > 0.15) d.mode = 'hold';
      }
      if (d.mode === 'hold') {
        // an unlatched door stays roughly where it is pushed to
        if (Math.abs(err) > 0.1) d.target = ang - Math.sign(err) * 0.1;
        if (Math.abs(ang) < 0.035 && wv < 0.15) {
          d.mode = 'latched';
          d.target = 0;
        }
      }
      if (d.mode === 'drive') d._setMotor(d.target, DOOR_DRIVE[0], DOOR_DRIVE[1]);
      else if (d.mode === 'latched') d._setMotor(0, DOOR_LATCH[0], DOOR_LATCH[1]);
      else d._setMotor(d.target, DOOR_HOLD[0], DOOR_HOLD[1]);
    }

    this._lampsUpdate();

    // ---- a failing bulb
    for (const l of this.lights) {
      if (!l.flicker || !l.on || l.broken) continue;
      const t = this._time;
      const n = Math.sin(t * 31.7) * Math.sin(t * 12.3 + 1.7) + Math.sin(t * 3.1) * 0.6;
      const k = n > 1.05 ? 0.15 : n < -1.2 ? 0.45 : 1;
      l.light.intensity = l.intensity * k;
      l._mat.emissiveIntensity = l._glow * k;
    }
  }
}
