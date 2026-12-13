// The Depot: a walled freight depot at night, built out of props. Original design.
//
//   const depot = new Depot({ gfx, physics, RAPIER, props, surfaceFx });
//   depot.build(seed);                 // structure, doors, lamps, yard fixtures (loose things: furnishDepot)
//   depot.update(dt, camera.position); // doors, roller doors, flicker, indoor / ambient factor
//
// A steel-framed warehouse hall (pallet racking in long aisles, a staging strip, a mezzanine deck
// with a supervisor's office reached by one steel stair), an office block bolted onto its east side
// (corridor, records, server room, manager, break room, washroom, reception), a yard of shipping
// containers (two open and walkable), a box truck at the dock, a gatehouse, a fuel store, floodlight
// poles, block walls on three sides and a chain-link fence with a sliding gate on the fourth.
//
// Everything a bullet can hit is a prop: wall pieces of at most 3.4 m (the hall's walls as a solid
// block dado under penetrable sheet cladding, office partitions penetrable plasterboard), lintels,
// sills, ceilings, the mezzanine deck, stair, balustrades, door leaves on revolute joints, roller
// door curtains, racks, light fittings. Ground floors, roofs and painted lines are plain meshes.
//
// What the game reads (all filled in by build(); the same fields as house.js plus levels):
//   depot.bounds, depot.footprint, depot.playerStart { x, z, yaw }
//   depot.levels [0, 3.0]; floorAt(x, z, y) height; hasFloor(level, x, z); levelOf(y)
//   depot.stairs [{ id, lower, upper, pts, width, rect }]
//   depot.rooms / doors / windows / lights / enemySpawns (see the contract)
//   depot.roomAt(x, z, y), daylightAt(x, z, y), surfaceAt(x, z, y) ('concrete' | 'carpet' | ...)
//   depot.indoor, depot.ambient (update), depot.env = { preset: 'night' }, depot.group, setRoofVisible
//   depot.selfCheck() -> [problems]
//
// Lamps are PointLights without shadows; the depot's own materials (and every prop furnishDepot
// adds) mask each lamp to the room boxes it may light (depottex.js), so no lamp shines through a
// wall. Lamp lenses glow by emissive alone, independent of light.visible.
//
// Plan (north = -Z at the top, the player arrives from the south). Wall centre lines in metres:
//
//   -24.5                                                                                   24.5
//  -24.5 +=========================================================================================+
//        | north yard          [ fuel cage ]   (tank)                  (flood)                    |
//  -18.9 |   +---------------+-----D----------+------mezz-----+---------+--------+---------+       |
//        |   | racks: 4 runs of pallet racking  |  deck 3.0 m  | records | server | manager |  east  |
//        |   |  A ||  B  ||  C  ||  D  |        |  [sup.office]|         |        |         |  yard  |
//  -13.0 |   |  .   aisles N-S   .     |  bay   |  stair v     +--D------+--D-----+--D------+ (cont.)|
//        |   D  ----- cross aisle -----|        |              D  corridor                   D       |
//  -11.4 |   |  .                .     |        |  ^stair      +--D------+--D-----+--=------+        |
//        |   |                         |        |              D break   | wash   |reception|        |
//   -5.1 |   |  staging       forklift |        |              +---------+--------+----D----+        |
//   -1.1 |   +------[ROLLER A]---[ROLLER B]---D-+  office apron                                     |
//        |          (bollards)    [truck]                                                          |
//        |  [cont x2]        [open cont]          (flood)                [open cont]              |
//        |  [cont]                        [cont]                                                   |
//        |  [cont]                                          gate     [gatehouse]                  |
//   24.5 +~~~~~~~~ chain-link fence ~~~~~~~~~~~~~~~~~~~~~~~~[      ]~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~+
import * as THREE from 'three';
import { mulberry32 } from './proptex.js';
import { depotMaterials, setLampMask, clearLampMasks, LAMP_DECAY, setDepotTextureAnisotropy, maskObject } from './depottex.js';
import {
  DMB, lin, mulc, WHITE, buildLeaf, buildFitting, buildRackBay, RACK, buildStair, buildBalustrade, buildContainerPiece, BOX,
  buildTruck, buildForklift, buildPole, buildFence,
} from './depotparts.js';
import { BUILDERS } from './props.js';

const DEG = Math.PI / 180;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// ---- dimensions ----------------------------------------------------------------------------------
export const DEPOT_LOT = 24.5; // perimeter wall / fence centre line
const MAX_PIECE = 3.4;
const DADO = 1.2; // solid block dado of the hall walls; sheet cladding above
const EAVE = 6.5, RIDGE = 7.6, RIDGE_Z = -10.0;
const HALL = { x0: -21.0, x1: 5.0, z0: -19.0, z1: -1.0 }; // outer faces
const OFFICE = { x0: 5.0, x1: 17.0, z0: -19.0, z1: -5.0 };
const GATEHOUSE = { x0: 10.4, x1: 14.1, z0: 19.4, z1: 23.1 };
const OFFICE_CEIL = 2.8, OFFICE_H = 3.6, OFFICE_ROOF = 3.35;
const GH_CEIL = 2.45, GH_H = 2.75;
const MEZZ = { x0: -0.6, x1: 4.75, z0: -18.75, z1: -10.6, y: 3.0, t: 0.25 };
const SUP = { x0: 1.26, x1: 4.75, z0: -18.75, z1: -14.86, ceil: 5.5 };
// the stair: from the bay floor north up to the south edge of the deck
const STAIR = { x0: 1.6, x1: 2.9, z0: -10.6, z1: -6.6, n: 17 };
STAIR.rise = MEZZ.y / STAIR.n;
STAIR.going = (STAIR.z1 - STAIR.z0) / (STAIR.n - 1);
const LIN = 0.04; // door lining
const HEAD = 2.1;
const LIGHT_DROP = 0.0;
// door motors [stiffness, damping] per unit of the leaf's inertia (as the house)
const DOOR_DRIVE = [22, 9.4], DOOR_LATCH = [30, 10], DOOR_HOLD = [3, 3.5];
const DOOR_ANGDAMP = 1.1;
// motors stall rather than crush: torque cap (N m) = ~55 N at the handle edge; leaf speed cap (rad/s)
const DOOR_FORCE_AT_HANDLE = 55, DOOR_MAX_W = 2.6;
// roller curtain: stops (and reverses a little) when anything dynamic or a character is under it
const ROLLER_SPEED = 0.25;

// ---- colours (sRGB hex) ----------------------------------------------------------------------------
const C = {
  dado: 0x5d6b63, liner: 0xc7cbcc, cladOut: 0x445261, blockOut: 0x9d9a92, render: 0xcfc8b6, perim: 0xb6b2a8,
  plaster: 0xe2e0d8, plasterB: 0xd8d4c4, plasterS: 0xb8c0c4, plasterW: 0xe8ece8, plasterM: 0xc9c2ae,
  skirting: 0x2a2a2a, frame: 0x3a3f45, door: 0x6e7f8e, fireDoor: 0xa8572c,
};

// ---- rooms -------------------------------------------------------------------------------------------
// interior rectangles; fin = wall finish of the room's faces; sky = sky light share indoors
const ROOM_DEFS = [
  { id: 'supoffice', name: 'Supervisor office', type: 'office', level: 1, x0: SUP.x0, x1: SUP.x1, z0: SUP.z0, z1: SUP.z1, floor: 'carpet', fin: 'office', tint: C.plasterB, sky: 0.08, ceil: SUP.ceil },
  { id: 'mezz', name: 'Mezzanine', type: 'mezzanine', level: 1, x0: MEZZ.x0, x1: MEZZ.x1, z0: MEZZ.z0, z1: MEZZ.z1, floor: 'metal', fin: 'office', tint: 0xd9d9d2, sky: 0.1 },
  { id: 'racks', name: 'Warehouse racking', type: 'warehouse', level: 0, x0: -20.75, x1: -3.3, z0: -18.75, z1: -1.25, floor: 'concrete', fin: 'hall', sky: 0.1 },
  { id: 'bay', name: 'Loading bay', type: 'warehouse', level: 0, x0: -3.3, x1: 4.75, z0: -18.75, z1: -1.25, floor: 'concrete', fin: 'hall', sky: 0.12 },
  { id: 'records', name: 'Records room', type: 'records', level: 0, x0: 5.0, x1: 8.94, z0: -18.75, z1: -13.06, floor: 'carpet', fin: 'office', tint: C.plasterM, sky: 0.12 },
  { id: 'server', name: 'Server room', type: 'server', level: 0, x0: 9.06, x1: 12.34, z0: -18.75, z1: -13.06, floor: 'vinyl', fin: 'office', tint: C.plasterS, sky: 0.04 },
  { id: 'manager', name: "Manager's office", type: 'office', level: 0, x0: 12.46, x1: 16.75, z0: -18.75, z1: -13.06, floor: 'carpet', fin: 'office', tint: C.plasterB, sky: 0.16 },
  { id: 'corridor', name: 'Corridor', type: 'corridor', level: 0, x0: 5.0, x1: 16.75, z0: -12.94, z1: -11.46, floor: 'vinyl', fin: 'office', tint: C.plaster, sky: 0.06 },
  { id: 'breakroom', name: 'Break room', type: 'breakroom', level: 0, x0: 5.0, x1: 9.54, z0: -11.34, z1: -5.25, floor: 'vinyl', fin: 'office', tint: C.plasterB, sky: 0.16 },
  { id: 'washroom', name: 'Washroom', type: 'washroom', level: 0, x0: 9.66, x1: 11.94, z0: -11.34, z1: -5.25, floor: 'vinyl', fin: 'office', tint: C.plasterW, sky: 0.08 },
  { id: 'reception', name: 'Reception', type: 'reception', level: 0, x0: 12.06, x1: 16.75, z0: -11.34, z1: -5.25, floor: 'vinyl', fin: 'office', tint: C.plaster, sky: 0.18 },
  { id: 'gatehouse', name: 'Gatehouse', type: 'gatehouse', level: 0, x0: 10.5, x1: 14.0, z0: 19.5, z1: 23.0, floor: 'vinyl', fin: 'office', tint: C.plasterB, sky: 0.2 },
];
const YARD_DEFS = [
  { id: 'frontyard', name: 'Front yard', x0: -DEPOT_LOT, x1: DEPOT_LOT, z0: -1.0, z1: DEPOT_LOT },
  { id: 'apron', name: 'Office apron', x0: 5.0, x1: 17.0, z0: -5.0, z1: -1.0 },
  { id: 'eastyard', name: 'East yard', x0: 17.0, x1: DEPOT_LOT, z0: -19.0, z1: -1.0 },
  { id: 'westyard', name: 'West alley', x0: -DEPOT_LOT, x1: -21.0, z0: -19.0, z1: -1.0 },
  { id: 'northyard', name: 'North yard', x0: -DEPOT_LOT, x1: DEPOT_LOT, z0: -DEPOT_LOT, z1: -19.0 },
];

// ---- walls ---------------------------------------------------------------------------------------------
// axis 'x': runs along x at z = c; axis 'z': along z at x = c. type: hall | fire | ext | part | perim
// y0: base height (mezzanine walls stand on the deck)
const WALL_DEFS = [
  { id: 'hN', axis: 'x', c: -18.875, a: -20.875, b: 4.875, t: 0.25, h: EAVE, type: 'hall' },
  { id: 'hS', axis: 'x', c: -1.125, a: -20.875, b: 4.875, t: 0.25, h: EAVE, type: 'hall' },
  { id: 'hW', axis: 'z', c: -20.875, a: -18.875, b: -1.125, t: 0.25, h: EAVE, type: 'hall' },
  { id: 'hE', axis: 'z', c: 4.875, a: -18.875, b: -1.125, t: 0.25, h: EAVE, type: 'fire' },
  { id: 'oN', axis: 'x', c: -18.875, a: 4.875, b: 16.875, t: 0.25, h: OFFICE_H, type: 'ext', u0: 5.0 },
  { id: 'oS', axis: 'x', c: -5.125, a: 4.875, b: 16.875, t: 0.25, h: OFFICE_H, type: 'ext' },
  { id: 'oE', axis: 'z', c: 16.875, a: -18.875, b: -5.125, t: 0.25, h: OFFICE_H, type: 'ext' },
  { id: 'cN', axis: 'x', c: -13.0, a: 4.875, b: 16.875, t: 0.12, h: OFFICE_CEIL, type: 'part' },
  { id: 'cS', axis: 'x', c: -11.4, a: 4.875, b: 16.875, t: 0.12, h: OFFICE_CEIL, type: 'part' },
  { id: 'p1', axis: 'z', c: 9.0, a: -18.875, b: -13.0, t: 0.12, h: OFFICE_CEIL, type: 'part' },
  { id: 'p2', axis: 'z', c: 12.4, a: -18.875, b: -13.0, t: 0.12, h: OFFICE_CEIL, type: 'part' },
  { id: 'p3', axis: 'z', c: 9.6, a: -11.4, b: -5.125, t: 0.12, h: OFFICE_CEIL, type: 'part' },
  { id: 'p4', axis: 'z', c: 12.0, a: -11.4, b: -5.125, t: 0.12, h: OFFICE_CEIL, type: 'part' },
  // supervisor's office on the mezzanine deck
  { id: 'mS', axis: 'x', c: -14.8, a: 1.2, b: 4.875, t: 0.12, h: SUP.ceil - MEZZ.y, y0: MEZZ.y, level: 1, type: 'part' },
  { id: 'mW', axis: 'z', c: 1.2, a: -18.875, b: -14.8, t: 0.12, h: SUP.ceil - MEZZ.y, y0: MEZZ.y, level: 1, type: 'part' },
  // gatehouse
  { id: 'gN', axis: 'x', c: 19.4, a: 10.4, b: 14.1, t: 0.2, h: GH_H, type: 'ext' },
  { id: 'gS', axis: 'x', c: 23.1, a: 10.4, b: 14.1, t: 0.2, h: GH_H, type: 'ext' },
  { id: 'gW', axis: 'z', c: 10.4, a: 19.4, b: 23.1, t: 0.2, h: GH_H, type: 'ext' },
  { id: 'gE', axis: 'z', c: 14.1, a: 19.4, b: 23.1, t: 0.2, h: GH_H, type: 'ext' },
  // perimeter
  { id: 'pN', axis: 'x', c: -DEPOT_LOT, a: -DEPOT_LOT, b: DEPOT_LOT, t: 0.24, h: 2.6, type: 'perim', maxPiece: 4.9 },
  { id: 'pW', axis: 'z', c: -DEPOT_LOT, a: -DEPOT_LOT, b: DEPOT_LOT, t: 0.24, h: 2.6, type: 'perim', maxPiece: 4.9 },
  { id: 'pE', axis: 'z', c: DEPOT_LOT, a: -DEPOT_LOT, b: DEPOT_LOT, t: 0.24, h: 2.6, type: 'perim', maxPiece: 4.9 },
];

// ---- doors, doorways, roller doors, windows ---------------------------------------------------------
// at = centre along the wall; w = structural opening. Hinged doors sit on the 0.5 m lattice.
// hinge: -1 / +1 the jamb at the lower / higher coordinate; swing: side of the wall (-1 / +1) the
// leaf opens into by default. start: 'closed' | 'open' | 'ajar' | '?'
const OPEN_DEFS = [
  // hall
  { id: 'rollerA', wall: 'hS', at: -11.0, w: 4.0, kind: 'garage', head: 4.6, start: '?' },
  { id: 'rollerB', wall: 'hS', at: -4.6, w: 4.0, kind: 'garage', head: 4.6, start: 'open' },
  { id: 'hall-front', wall: 'hS', at: 1.25, w: 1.2, kind: 'door', ext: true, hinge: -1, swing: 1, start: 'closed', style: 'steel', tint: C.door },
  { id: 'hall-west', wall: 'hW', at: -11.5, w: 1.2, kind: 'door', ext: true, hinge: 1, swing: -1, start: '?', style: 'steel', tint: C.door },
  { id: 'hall-north', wall: 'hN', at: -6.75, w: 1.2, kind: 'door', ext: true, hinge: -1, swing: -1, start: 'closed', style: 'steel', tint: C.door },
  { id: 'fire-corridor', wall: 'hE', at: -12.25, w: 1.2, kind: 'door', hinge: -1, swing: 1, start: 'closed', style: 'fire', tint: C.fireDoor },
  { id: 'hall-break', wall: 'hE', at: -8.25, w: 1.2, kind: 'door', hinge: 1, swing: -1, start: '?', style: 'fire', tint: C.fireDoor },
  // office
  { id: 'corridor-east', wall: 'oE', at: -12.25, w: 1.2, kind: 'door', ext: true, hinge: -1, swing: 1, start: 'closed', style: 'steel', tint: C.door },
  { id: 'front', wall: 'oS', at: 14.75, w: 1.2, kind: 'door', ext: true, hinge: 1, swing: -1, start: 'closed', style: 'fire', tint: 0x2f4f62 },
  { id: 'records', wall: 'cN', at: 7.25, w: 1.2, kind: 'door', hinge: -1, swing: -1, start: '?', style: 'office' },
  { id: 'server', wall: 'cN', at: 10.75, w: 1.2, kind: 'door', hinge: 1, swing: -1, start: 'closed', style: 'steel', tint: 0x8a9096 },
  { id: 'manager', wall: 'cN', at: 14.25, w: 1.2, kind: 'door', hinge: -1, swing: -1, start: '?', style: 'office' },
  { id: 'breakroom', wall: 'cS', at: 7.25, w: 1.2, kind: 'door', hinge: 1, swing: 1, start: 'open', style: 'office' },
  { id: 'washroom', wall: 'cS', at: 10.75, w: 1.2, kind: 'door', hinge: -1, swing: 1, start: 'closed', style: 'office' },
  { id: 'reception', wall: 'cS', at: 14.5, w: 1.8, kind: 'open', head: 2.3 },
  // supervisor's office (an open doorway; nothing hinged up there)
  { id: 'sup', wall: 'mS', at: 3.9, w: 1.1, kind: 'open', head: 2.1 },
  // gatehouse
  { id: 'gatehouse', wall: 'gW', at: 22.25, w: 1.2, kind: 'door', ext: true, hinge: 1, swing: 1, start: '?', style: 'office' },
  // windows
  { id: 'w-records', wall: 'oN', at: 7.0, w: 1.4, kind: 'window', sill: 1.0 },
  { id: 'w-manager-n', wall: 'oN', at: 14.6, w: 1.6, kind: 'window', sill: 1.0 },
  { id: 'w-manager-e', wall: 'oE', at: -16.0, w: 1.4, kind: 'window', sill: 1.0 },
  { id: 'w-reception-e', wall: 'oE', at: -8.25, w: 1.6, kind: 'window', sill: 1.0 },
  { id: 'w-reception-s', wall: 'oS', at: 13.1, w: 1.4, kind: 'window', sill: 1.0 },
  { id: 'w-break', wall: 'oS', at: 7.3, w: 1.8, kind: 'window', sill: 1.0 },
  { id: 'w-wash', wall: 'oS', at: 10.8, w: 0.6, kind: 'window', sill: 1.6 },
  { id: 'w-sup-s', wall: 'mS', at: 2.3, w: 1.6, kind: 'window', sill: 1.0 },
  { id: 'w-sup-w', wall: 'mW', at: -16.8, w: 2.6, kind: 'window', sill: 1.0 },
  { id: 'w-gh-w', wall: 'gW', at: 20.4, w: 1.1, kind: 'window', sill: 1.0 },
  { id: 'w-gh-s', wall: 'gS', at: 12.25, w: 1.4, kind: 'window', sill: 1.0 },
  { id: 'w-gh-n', wall: 'gN', at: 12.25, w: 1.4, kind: 'window', sill: 1.0 },
];

// ---- lamps -------------------------------------------------------------------------------------------------
// y = mounting height (fittings hang below it); colour sRGB; I candela; dist cut-off (m)
const SODIUM = 0xffb768, METAL = 0xdfe6ff, TUBE = 0xeef2ff, WARM = 0xffd7a6;
const LIGHT_DEFS = [
  { id: 'l-h1', room: 'racks', type: 'highbay', x: -18.05, y: 6.6, z: -15.0, color: SODIUM, I: 70, dist: 15, on: true, mask: 'hall' },
  { id: 'l-h2', room: 'racks', type: 'highbay', x: -12.75, y: 6.6, z: -11.5, color: SODIUM, I: 70, dist: 15, on: true, mask: 'hall' },
  { id: 'l-h3', room: 'racks', type: 'highbay', x: -7.45, y: 6.6, z: -6.0, color: SODIUM, I: 70, dist: 15, on: true, mask: 'hall', flicker: true },
  { id: 'l-h4', room: 'racks', type: 'highbay', x: -15.4, y: 6.6, z: -3.0, color: SODIUM, I: 60, dist: 14, on: true, mask: 'hall' },
  { id: 'l-h5', room: 'racks', type: 'highbay', x: -7.45, y: 6.6, z: -16.0, color: SODIUM, I: 70, dist: 15, on: false, mask: 'hall' },
  { id: 'l-h6', room: 'bay', type: 'highbay', x: -1.6, y: 6.6, z: -4.2, color: METAL, I: 60, dist: 14, on: true, mask: 'hall' },
  { id: 'l-h7', room: 'mezz', type: 'highbay', x: 1.0, y: 7.1, z: -12.6, color: METAL, I: 45, dist: 12, on: true, mask: 'hall' },
  { id: 'l-under', room: 'bay', type: 'tube', x: 1.6, y: MEZZ.y - MEZZ.t, z: -14.6, color: TUBE, I: 9, dist: 7, on: true, mask: 'under', yaw: 90 },
  { id: 'l-sup', room: 'supoffice', type: 'panel', x: 3.0, y: SUP.ceil, z: -16.8, color: TUBE, I: 9, dist: 6.5, on: true },
  { id: 'l-corr', room: 'corridor', type: 'panel', x: 9.2, y: OFFICE_CEIL, z: -12.2, color: TUBE, I: 8, dist: 9, on: true },
  { id: 'l-records', room: 'records', type: 'panel', x: 7.0, y: OFFICE_CEIL, z: -15.9, color: TUBE, I: 9, dist: 7, on: true, flicker: true },
  { id: 'l-server', room: 'server', type: 'panel', x: 10.7, y: OFFICE_CEIL, z: -15.9, color: 0xa9c4ff, I: 4, dist: 6, on: true },
  { id: 'l-manager', room: 'manager', type: 'panel', x: 14.6, y: OFFICE_CEIL, z: -15.9, color: WARM, I: 9, dist: 7, on: '?' },
  { id: 'l-break', room: 'breakroom', type: 'panel', x: 7.3, y: OFFICE_CEIL, z: -8.3, color: TUBE, I: 9, dist: 7, on: true },
  { id: 'l-wash', room: 'washroom', type: 'panel', x: 10.8, y: OFFICE_CEIL, z: -8.3, color: TUBE, I: 7, dist: 6, on: false },
  { id: 'l-recep', room: 'reception', type: 'panel', x: 14.4, y: OFFICE_CEIL, z: -8.3, color: WARM, I: 9, dist: 7, on: true },
  { id: 'l-gate', room: 'gatehouse', type: 'tube', x: 12.25, y: GH_CEIL, z: 21.25, color: TUBE, I: 8, dist: 6, on: true },
  { id: 'l-f1', room: 'frontyard', type: 'flood', x: -14.0, y: 8.0, z: 5.5, color: SODIUM, I: 140, dist: 22, on: true, pole: true, mask: 'out', aim: 180 },
  { id: 'l-f2', room: 'frontyard', type: 'flood', x: 7.0, y: 8.0, z: 9.0, color: SODIUM, I: 140, dist: 22, on: true, pole: true, mask: 'out', aim: 0 },
  { id: 'l-f3', room: 'eastyard', type: 'flood', x: 23.4, y: 8.0, z: -10.0, color: SODIUM, I: 120, dist: 20, on: '?', pole: true, mask: 'out', aim: 90 },
  { id: 'l-f4', room: 'northyard', type: 'flood', x: -3.0, y: 8.0, z: -23.6, color: SODIUM, I: 100, dist: 18, on: true, pole: true, mask: 'out', aim: 0 },
  { id: 'l-pA', room: 'frontyard', type: 'bulkhead', x: -11.0, y: 5.1, z: -1.0, nz: 1, color: WARM, I: 9, dist: 9, on: true, mask: 'out' },
  { id: 'l-pF', room: 'apron', type: 'bulkhead', x: 14.75, y: 2.6, z: -5.0, nz: 1, color: WARM, I: 7, dist: 8, on: true, mask: 'out' },
  { id: 'l-pN', room: 'northyard', type: 'bulkhead', x: -6.75, y: 2.6, z: -19.0, nz: -1, color: WARM, I: 7, dist: 8, on: '?', mask: 'out' },
];

// ---- the opposition ----------------------------------------------------------------------------------
// yaw in degrees, character convention (0 looks along +Z, 90 along +X)
const SPAWN_DEFS = [
  { room: 'gatehouse', x: 12.6, z: 21.6, yaw: 200, post: 'idle', weapon: 'pistol' },
  { room: 'frontyard', x: 4.0, z: 14.5, yaw: 270, post: 'patrol', patrol: [{ x: 4.0, z: 14.5 }, { x: -12.0, z: 14.8 }, { x: -12.5, z: 4.0 }, { x: 3.5, z: 4.5 }] },
  { room: 'frontyard', x: -1.5, z: 2.6, yaw: 150, post: 'guard' },
  { room: 'eastyard', x: 19.0, z: -3.0, yaw: 0, post: 'patrol', patrol: [{ x: 19.0, z: -3.0 }, { x: 18.6, z: -21.5 }, { x: 4.0, z: -21.8 }, { x: 18.6, z: -21.5 }] },
  { room: 'northyard', x: -16.0, z: -21.7, yaw: 90, post: 'guard' },
  { room: 'westyard', x: -22.7, z: -13.6, yaw: 10, post: 'idle' },
  { room: 'racks', x: -12.75, z: -15.5, yaw: 0, post: 'patrol', patrol: [{ x: -12.75, z: -17.5 }, { x: -12.75, z: -11.5 }, { x: -18.05, z: -11.5 }, { x: -18.05, z: -3.2 }, { x: -7.45, z: -3.2 }, { x: -7.45, z: -11.5 }] },
  { room: 'racks', x: -18.05, z: -17.0, yaw: 0, post: 'idle' },
  { room: 'racks', x: -10.4, z: -3.6, yaw: 150, post: 'guard', weapon: 'shotgun' },
  { room: 'bay', x: -1.2, z: -8.2, yaw: 160, post: 'guard' },
  { room: 'bay', x: 2.9, z: -16.9, yaw: 250, post: 'idle' },
  { room: 'mezz', x: -0.05, z: -13.2, y: MEZZ.y, yaw: 200, post: 'guard' },
  { room: 'supoffice', x: 2.0, z: -16.2, y: MEZZ.y, yaw: 120, post: 'idle', weapon: 'pistol' },
  { room: 'corridor', x: 6.0, z: -12.2, yaw: 90, post: 'patrol', patrol: [{ x: 5.8, z: -12.2 }, { x: 16.0, z: -12.2 }] },
  { room: 'server', x: 9.7, z: -15.2, yaw: 90, post: 'guard' },
  { room: 'manager', x: 15.3, z: -17.9, yaw: 330, post: 'idle', weapon: 'pistol' },
  { room: 'breakroom', x: 6.3, z: -9.8, yaw: 110, post: 'idle' },
  { room: 'reception', x: 15.6, z: -7.2, yaw: 200, post: 'guard', weapon: 'shotgun' },
];

// ---- fixtures in the yard (fixed props) ------------------------------------------------------------------
// containers: x, z centre, yaw deg (long side along x at 0); stack: closed ones on top; open: walkable
const CONTAINERS = [
  { x: -17.6, z: 9.0, yaw: 0, tint: 0x2f5d7c, stack: [0x8a3a22] },
  { x: -17.6, z: 12.7, yaw: 0, tint: 0x9b8a3a },
  { x: -8.2, z: 11.6, yaw: 0, tint: 0x7a2a1e, open: true },
  { x: -0.9, z: 16.4, yaw: 90, tint: 0x3d6a43 },
  { x: -19.0, z: 19.9, yaw: 0, tint: 0x5a5f63, stack: [0x2f5d7c] },
  { x: 21.2, z: -15.6, yaw: 90, tint: 0x8a3a22, stack: [0x3d6a43] },
  { x: 21.2, z: -6.6, yaw: 90, tint: 0x2f5d7c },
  { x: 17.8, z: 12.0, yaw: 180, tint: 0x6b6f2e, open: true },
];
const BOLLARDS = [[-13.4, -0.55], [-8.6, -0.55], [-7.0, -0.55], [-2.2, -0.55], [0.4, -0.55], [2.1, -0.55], [13.9, -4.55], [15.6, -4.55]];

// wall-local (u along the wall, y up, d across it) -> world
const wp = (w, u, y, d) => (w.axis === 'x' ? [u, y, w.c + d] : [w.c + d, y, u]);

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
}
const side = (s) => (s > 0 ? 'D' : 'd');

// finishes: bands up the face of a wall
const FIN = {
  hallIn: { bands: [{ y0: 0, y1: DADO, mat: 'blockPaint', col: lin(C.dado) }, { y0: DADO, y1: 99, mat: 'cladding', col: lin(C.liner) }], reveal: 'paintSteel', rcol: lin(0x3a4046) },
  fireHall: { bands: [{ y0: 0, y1: DADO, mat: 'blockPaint', col: lin(C.dado) }, { y0: DADO, y1: 99, mat: 'blockPaint', col: lin(0xb9bdb8) }], reveal: 'blockPaint', rcol: lin(0xb9bdb8) },
  hallOut: { outdoor: true, bands: [{ y0: 0, y1: DADO, mat: 'block', col: lin(C.blockOut) }, { y0: DADO, y1: 99, mat: 'cladding', col: lin(C.cladOut) }], reveal: 'paintSteel', rcol: lin(0x2e3338) },
  extOut: { outdoor: true, bands: [{ y0: 0, y1: 0.35, mat: 'blockPaint', col: lin(0x6c6a64) }, { y0: 0.35, y1: 99, mat: 'blockPaint', col: lin(C.render) }], reveal: 'blockPaint', rcol: lin(C.render) },
  perim: { outdoor: true, bands: [{ y0: 0, y1: 99, mat: 'block', col: lin(C.perim) }], reveal: 'block', rcol: lin(C.perim) },
  fireOffice: { bands: [{ y0: 0, y1: OFFICE_ROOF, mat: 'plaster', col: lin(C.plaster) }, { y0: OFFICE_ROOF, y1: 99, mat: 'cladding', col: lin(C.cladOut) }], skirting: true, reveal: 'plaster', rcol: lin(C.plaster) },
};
const officeFin = (tint) => ({ bands: [{ y0: 0, y1: 99, mat: 'plaster', col: lin(tint) }], skirting: true, reveal: 'plaster', rcol: lin(tint) });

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

export class Depot {
  constructor({ gfx, physics, RAPIER, props, surfaceFx }) {
    this.gfx = gfx;
    this.physics = physics;
    this.world = physics.world;
    this.R = RAPIER || physics.R;
    this.props = props;
    this.surfaceFx = surfaceFx || null;
    this.group = new THREE.Group();
    this.group.name = 'depot';
    gfx.scene.add(this.group);
    this.roofGroup = new THREE.Group();
    this.roofGroup.name = 'depot-roof';
    this.group.add(this.roofGroup);
    this.bounds = { x0: -DEPOT_LOT, z0: -DEPOT_LOT, x1: DEPOT_LOT, z1: DEPOT_LOT };
    this.footprint = { x0: HALL.x0, z0: HALL.z0, x1: OFFICE.x1, z1: HALL.z1 }; // the main building's outer faces
    this.buildings = [HALL, OFFICE, GATEHOUSE];
    this.ceilingHeight = OFFICE_CEIL;
    this.playerStart = { x: -22.6, z: 22.9, yaw: 0 };
    this.levels = [0, MEZZ.y];
    this.stairs = [];
    this.rooms = [];
    this.doors = [];
    this.windows = [];
    this.lights = [];
    this.enemySpawns = [];
    this.env = { preset: 'night' };
    this.indoor = 0;
    this.ambient = 1;
    this.roofVisible = true;
    this.buildMs = 0;
    this._own = [];
    this._bodies = [];
    this._time = 0;
    this._rollers = [];
  }

  // =============================================================================================
  // build
  // =============================================================================================
  build(seed = 1) {
    const t0 = performance.now();
    this._clear();
    this.seed = seed;
    this.rng = mulberry32(Math.imul(seed | 0, 0x9e3779b1) ^ 0x4d3a2b1c);
    this.M = depotMaterials();
    const caps = this.gfx.renderer && this.gfx.renderer.capabilities;
    if (caps) setDepotTextureAnisotropy(Math.min(8, caps.getMaxAnisotropy()));
    this._rects = []; // full-height wall pieces in plan (door swing limits, flood fill)
    this._details = new DMB(this.M); // small static things that are not props
    this._makeRooms();
    this._makeWalls();
    this._makeFloors();
    this._makeCeilings();
    this._makeMezzanine();
    this._makeDoors();
    this._makeRoofs();
    this._makeRacks();
    this._makeYard();
    this._makeLights();
    this._link();
    this._bakeDaylight();
    const det = this._details.mesh();
    if (det) {
      det.castShadow = true;
      det.receiveShadow = true;
      det.name = 'depot-details';
      det.updateMatrix();
      det.matrixAutoUpdate = false;
      this.group.add(det);
    }
    this.enemySpawns = SPAWN_DEFS.map((s) => {
      const y = s.y ?? 0;
      return { ...s, y, level: this.levelOf(y), patrol: s.patrol ? s.patrol.map((p) => ({ ...p, y })) : undefined };
    });
    this.props.settle();
    this.setRoofVisible(this.roofVisible);
    this.buildMs = performance.now() - t0;
    return this;
  }

  _add(bp, place) {
    // the depot's own materials are already lamp-masked; meshes get their marks style
    const p = this.props.add(bp, place);
    maskObject(p.mesh);
    this._own.push(p);
    return p;
  }
  // a prop from a DMB (one mesh, marks style from the first material unless given)
  _addMB(mb, o, place) {
    const mesh = mb.mesh();
    if (!mesh) return null;
    mesh.position.set(0, 0, 0);
    if (o.marks) mesh.userData.marks = o.marks;
    else {
      const m0 = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      mesh.userData.marks = m0.userData.marks;
    }
    return this._add({ ...o, mesh }, place);
  }

  _clear() {
    const live = new Set(this.props.props);
    for (const p of this._own) if (!p.removed && live.has(p)) this.props.remove(p);
    this._own.length = 0;
    for (const b of this._bodies) {
      try {
        this.world.removeRigidBody(b);
      } catch (e) {
        void e;
      }
    }
    this._bodies.length = 0;
    const drop = (g) => {
      for (const o of [...g.children]) {
        if (o === this.roofGroup) continue;
        g.remove(o);
        if (o.isLight && o.dispose) o.dispose();
        if (o.geometry) o.geometry.dispose();
      }
    };
    drop(this.roofGroup);
    drop(this.group);
    clearLampMasks();
    this.rooms = [];
    this.doors = [];
    this.windows = [];
    this.lights = [];
    this.enemySpawns = [];
    this.stairs = [];
    this._rollers = [];
  }

  // ---- rooms -----------------------------------------------------------------------------------
  _makeRooms() {
    this._roomById = new Map();
    for (const d of ROOM_DEFS) {
      const y = this.levels[d.level];
      const r = {
        id: d.id, name: d.name, type: d.type, level: d.level, y, x0: d.x0, x1: d.x1, z0: d.z0, z1: d.z1,
        cx: (d.x0 + d.x1) / 2, cz: (d.z0 + d.z1) / 2, outdoor: false, doors: [], windows: [], neighbors: [], lit: false, floor: d.floor,
        sky: d.sky, ceil: d.ceil ?? (d.fin === 'office' ? OFFICE_CEIL : EAVE),
        fin: d.fin === 'hall' ? FIN.hallIn : officeFin(d.tint || C.plaster),
      };
      if (d.id === 'gatehouse') r.ceil = GH_CEIL;
      this.rooms.push(r);
      this._roomById.set(r.id, r);
    }
    for (const d of YARD_DEFS) {
      const r = {
        id: d.id, name: d.name, type: 'yard', level: 0, y: 0, x0: d.x0, x1: d.x1, z0: d.z0, z1: d.z1, cx: (d.x0 + d.x1) / 2, cz: (d.z0 + d.z1) / 2,
        outdoor: true, doors: [], windows: [], neighbors: [], lit: false, floor: 'asphalt', sky: 1,
      };
      this.rooms.push(r);
      this._roomById.set(r.id, r);
    }
  }

  _roomExact(x, z, level) {
    for (const r of this.rooms) if (r.level === level && x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) return r;
    return null;
  }

  /** The room at a floor position (y = feet height); inside a wall or a doorway the nearest room of that storey. */
  roomAt(x, z, y = 0) {
    let level = this.levelOf(y);
    if (level > 0 && !this.hasFloor(level, x, z)) level = 0;
    const r = this._roomExact(x, z, level);
    if (r) return r;
    if (x < -DEPOT_LOT - 0.3 || x > DEPOT_LOT + 0.3 || z < -DEPOT_LOT - 0.3 || z > DEPOT_LOT + 0.3) return null;
    let best = null, bd = 0.45;
    for (const q of this.rooms) {
      if (q.level !== level) continue;
      const dx = Math.max(q.x0 - x, 0, x - q.x1), dz = Math.max(q.z0 - z, 0, z - q.z1);
      const d = Math.hypot(dx, dz);
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
    return best;
  }

  // ---- levels ------------------------------------------------------------------------------------
  /** Height of the walkable surface under feet at about height y (see the contract). */
  floorAt(x, z, y = 0) {
    let best = 0;
    const lim = y + 0.55;
    // the mezzanine deck
    if (MEZZ.y <= lim && x >= MEZZ.x0 && x <= MEZZ.x1 && z >= MEZZ.z0 && z <= MEZZ.z1) best = MEZZ.y;
    // the stair: a ramp through the tread noses
    const st = this._stairRamp(x, z);
    if (st !== null && st <= lim && st > best) best = st;
    // the floors of the open containers
    if (this._plats) for (const p of this._plats) if (p.y <= lim && p.y > best && this._inPlat(p, x, z)) best = p.y;
    return best;
  }
  _stairRamp(x, z) {
    if (x < STAIR.x0 - 0.02 || x > STAIR.x1 + 0.02) return null;
    const s = STAIR.z1 - z; // distance north of the bottom nose line
    if (s < -STAIR.going || s > STAIR.z1 - STAIR.z0 + 0.001) return null;
    return clamp((STAIR.rise * (s + STAIR.going)) / STAIR.going, 0, MEZZ.y);
  }
  _inPlat(p, x, z) {
    const dx = x - p.x, dz = z - p.z;
    const a = dx * p.c - dz * p.s, b = dx * p.s + dz * p.c; // into the platform's own frame
    return Math.abs(a) <= p.hx && Math.abs(b) <= p.hz;
  }
  /** Is there walkable floor of storey `level` at (x, z)? */
  hasFloor(level, x, z) {
    if (level <= 0) return x >= -DEPOT_LOT && x <= DEPOT_LOT && z >= -DEPOT_LOT && z <= DEPOT_LOT;
    if (level === 1) return x >= MEZZ.x0 && x <= MEZZ.x1 && z >= MEZZ.z0 && z <= MEZZ.z1;
    return false;
  }
  /** Index of the storey whose floor is nearest below y + 0.6. */
  levelOf(y) {
    let k = 0;
    for (let i = 0; i < this.levels.length; i++) if (this.levels[i] <= (y ?? 0) + 0.6) k = i;
    return k;
  }
  /** Surface type under that spot, for bullet impacts on the floor: 'concrete' | 'carpet' | 'tile' | 'metal' | 'asphalt' */
  surfaceAt(x, z, y = 0) {
    const r = this.roomAt(x, z, y);
    if (!r) return 'concrete';
    if (r.outdoor) {
      if (this._inAprons(x, z)) return 'concrete';
      return 'asphalt';
    }
    return r.floor === 'vinyl' ? 'tile' : r.floor;
  }
  _inAprons(x, z) {
    for (const a of this._aprons || []) if (x >= a.x0 && x <= a.x1 && z >= a.z0 && z <= a.z1) return true;
    return false;
  }

  // ---- walls -----------------------------------------------------------------------------------
  _makeWalls() {
    const walls = WALL_DEFS.map((w) => ({ ...w, y0: w.y0 || 0, level: w.level || 0, openings: [], splits: [] }));
    const byId = new Map(walls.map((w) => [w.id, w]));
    this._walls = walls;
    this._wallById = byId;
    this._ops = [];
    for (const d of OPEN_DEFS) {
      const w = byId.get(d.wall);
      const op = { ...d, wallRef: w, head: d.head || HEAD, sill: d.sill || 0 };
      if (d.kind === 'window') op.head = d.head || 2.1;
      const p = wp(w, d.at, 0, 0);
      op.x = p[0];
      op.z = p[2];
      w.openings.push(op);
      this._ops.push(op);
      // the rooms on either side (low / high coordinate across the wall)
      const lo = wp(w, d.at, 0, -(w.t / 2 + 0.3)), hi = wp(w, d.at, 0, w.t / 2 + 0.3);
      const yy = w.y0 + 0.1;
      op.roomLo = this.roomAt(lo[0], lo[2], yy);
      op.roomHi = this.roomAt(hi[0], hi[2], yy);
    }
    const EPS = 0.02;
    const sameStack = (p, w) => p.level === w.level || p.y0 + p.h > w.y0 + 0.1;
    const trim = (w, u, dir) => {
      for (const p of walls) {
        if (p === w || p.axis === w.axis || Math.abs(p.c - u) > EPS || !sameStack(p, w)) continue;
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
      if (w.u0 !== undefined && WALL_DEFS.find((d) => d.id === w.id).u0 !== undefined) {
        w.u0 = WALL_DEFS.find((d) => d.id === w.id).u0;
        w.end0 = 'hidden';
      }
      for (const p of walls) {
        if (p.axis === w.axis || !sameStack(p, w)) continue;
        if ((Math.abs(p.a - w.c) < EPS || Math.abs(p.b - w.c) < EPS) && p.c > w.a + EPS && p.c < w.b - EPS) w.splits.push(p.c);
      }
      w.splits.sort((a, b) => a - b);
    }
    for (const w of walls) this._emitWall(w);
  }

  _finish(w, u, s) {
    // explicit finishes by wall type, else the room on that side
    if (w.type === 'perim') return FIN.perim;
    const p = wp(w, u, 0, s * (w.t / 2 + 0.25));
    const r = this.roomAt(p[0], p[2], w.y0 + 0.1);
    if (w.type === 'fire') return r && r.fin === FIN.hallIn ? FIN.fireHall : FIN.fireOffice;
    if (!r || r.outdoor) return w.type === 'hall' ? FIN.hallOut : FIN.extOut;
    return r.fin;
  }

  _emitWall(w) {
    const ops = w.openings.sort((a, b) => a.at - b.at);
    let cur = w.u0, prev = { type: w.end0 };
    for (const op of ops) {
      const a = op.at - op.w / 2, b = op.at + op.w / 2;
      if (a < cur - 1e-6) console.warn('depot: openings overlap on wall', w.id, op.id);
      this._emitSolid(w, cur, a, prev, { type: 'op', op });
      this._emitOpening(w, op, a, b);
      cur = b;
      prev = { type: 'op', op };
    }
    this._emitSolid(w, cur, w.u1, prev, { type: w.end1 });
  }

  _emitSolid(w, a, b, e0, e1) {
    if (b - a < 0.03) return;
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

  // vertical layers a wall is made of: [y0, y1, solid?]
  _layers(w) {
    if (w.type === 'hall') return [{ y0: 0, y1: DADO, solid: true }, { y0: DADO, y1: w.h, solid: false, clad: true }];
    return [{ y0: 0, y1: w.h, solid: w.type !== 'part' }];
  }
  _liningOf(e) {
    return e.type === 'op' && e.op.kind === 'door' ? LIN : 0;
  }

  // one piece of solid wall: a prop per layer
  _emitPiece(w, u0, u1, e0, e1, yLo = 0, yHi = Infinity) {
    const ht = w.t / 2;
    const um = (u0 + u1) / 2;
    const fP = this._finish(w, um, 1), fN = this._finish(w, um, -1);
    const c0 = u0 - this._liningOf(e0), c1 = u1 + this._liningOf(e1);
    for (const L of this._layers(w)) {
      const y0 = Math.max(L.y0, yLo), y1 = Math.min(L.y1, yHi, w.h);
      if (y1 - y0 < 0.02) continue;
      const o = wp(w, (c0 + c1) / 2, 0, 0);
      const mb = new DMB(this.M, o[0], w.y0 + y0, o[2]);
      const we = new WE(mb, w);
      const Y = (y) => w.y0 + y;
      for (const [fin, s] of [[fP, 1], [fN, -1]]) {
        const d = s * ht;
        for (const b of fin.bands) {
          const a = Math.max(b.y0, y0), c = Math.min(b.y1, y1);
          if (c - a < 1e-4) continue;
          we.box(b.mat, u0, u1, Y(a), Y(c), d, d, b.col, side(s));
        }
        if (fin.skirting && y0 < 0.1) we.box('rubber', u0, u1, Y(0), Y(0.1), d, d + s * 0.012, lin(C.skirting), side(s) + 'Y');
        if (fin.outdoor && w.type === 'hall' && y1 > DADO - 0.01 && y0 < DADO + 0.01 && L.solid) {
          // flashing over the dado where the cladding starts
          we.box('paintSteel', u0, u1, Y(DADO - 0.02), Y(DADO + 0.04), d, d + s * 0.05, lin(0x30363c), side(s) + 'yY');
        }
      }
      // top (wall heads are seen from the mezzanine, over partitions, along the perimeter)
      const topMat = w.type === 'perim' ? 'concrete' : fP.reveal || 'plaster';
      if (w.type === 'perim' && y1 >= w.h - 1e-3) {
        we.box('concrete', u0, u1, Y(y1), Y(y1 + 0.07), -ht - 0.035, ht + 0.035, [0.82, 0.81, 0.78], 'yYdD');
      } else we.box(topMat, u0, u1, Y(y1), Y(y1), -ht, ht, fP.rcol || WHITE, 'Y');
      if (y0 > 0.001) we.box(topMat, u0, u1, Y(y0), Y(y0), -ht, ht, fP.rcol || WHITE, 'y');
      // ends: reveals / door linings at openings, caps at free ends
      this._emitEnd(we, w, u0, -1, e0, fP, Y(y0), Y(y1));
      this._emitEnd(we, w, u1, 1, e1, fP, Y(y0), Y(y1));
      if (w.type === 'perim' && y1 >= w.h - 1e-3 && (e0.type === 'cap' || e0.type === 'joint')) {
        // a pier at the start of every perimeter piece
        const pw = 0.42, ph = w.h + 0.12, pu = e0.type === 'cap' ? u0 + pw / 2 : u0;
        we.box('block', pu - pw / 2, pu + pw / 2, Y(0), Y(ph), -pw / 2, pw / 2, lin(C.perim), 'uUdD');
        we.box('concrete', pu - pw / 2 - 0.03, pu + pw / 2 + 0.03, Y(ph), Y(ph + 0.07), -pw / 2 - 0.03, pw / 2 + 0.03, [0.82, 0.81, 0.78], 'uUdDyY');
      }
      const L2 = c1 - c0;
      const boxc = (hu, hy, hd, pu, py, pd) => ({ s: 'box', h: w.axis === 'x' ? [hu, hy, hd] : [hd, hy, hu], p: w.axis === 'x' ? [pu, py, pd] : [pd, py, pu] });
      // the collider stops at the wall's own end: the steel door lining in front of it is drawn but
      // not solid, so a leaf turning about its hinge (at the lining face) never grinds into the jamb
      const cu = (u0 + u1) / 2 - (c0 + c1) / 2;
      const colliders = [boxc((u1 - u0) / 2, (y1 - y0) / 2, ht, cu, (y1 - y0) / 2, 0)];
      const outdoor = fP.outdoor || fN.outdoor;
      const surface = L.clad ? 'metal' : w.type === 'part' ? 'plaster' : 'concrete';
      const prop = this._addMB(
        mb,
        {
          kind: 'wall', material: L.clad ? 'metal' : 'concrete', surfaceType: surface, colliders, castShadow: true,
          hx: w.axis === 'x' ? L2 / 2 : ht, hz: w.axis === 'x' ? ht : L2 / 2, height: y1 - y0,
          penetrable: !L.solid, pen: L.clad ? 0.72 : L.solid ? 0 : 0.6,
          marks: L.clad ? 'sheet' : w.type === 'part' ? 'plaster' : 'concrete',
          data: { depot: 'wall', wall: w.id, layer: L.clad ? 'cladding' : 'solid', outdoor },
        },
        { x: o[0], z: o[2], y: w.y0 + y0 }
      );
      if (y0 < 0.5) {
        const r = w.axis === 'x' ? { x0: c0, x1: c1, z0: w.c - ht, z1: w.c + ht } : { x0: w.c - ht, x1: w.c + ht, z0: c0, z1: c1 };
        r.wall = w;
        r.level = w.level;
        r.y0 = w.y0;
        r.h = w.h;
        this._rects.push(r);
      }
      if (e0.type === 'op' && y0 === 0) e0.op.jambHi = prop;
      if (e1.type === 'op' && y0 === 0) e1.op.jambLo = prop;
    }
  }

  _emitEnd(we, w, u, dir, e, fP, y0, y1) {
    const ht = w.t / 2;
    if (e.type === 'hidden' || e.type === 'joint' || e.type === 'reveal') return;
    if (e.type === 'cap') {
      we.box(fP.reveal || 'plaster', u, u, y0, y1, -ht, ht, fP.rcol || WHITE, dir > 0 ? 'U' : 'u');
      return;
    }
    const op = e.op;
    const yTop = Math.min(y1, w.y0 + (op.kind === 'window' ? op.head : op.head));
    if (op.kind === 'door') {
      // steel frame lining the opening: the reveal of the lining and a stop
      const ul = u + dir * LIN; // the lining's face in the opening
      const col = lin(C.frame);
      we.box('paintSteel', Math.min(u, ul), Math.max(u, ul), y0, Math.min(y1, w.y0 + op.head), -ht - 0.01, ht + 0.01, col, (dir > 0 ? 'U' : 'u') + 'dD');
      if (y1 > w.y0 + op.head) we.box(fP.reveal || 'plaster', u, u, w.y0 + op.head, y1, -ht, ht, fP.rcol || WHITE, dir > 0 ? 'U' : 'u');
      return;
    }
    if (op.kind === 'garage') {
      // steel guide channel
      we.box('paintSteel', u, u, y0, yTop, -ht, ht, lin(0x2e3338), dir > 0 ? 'U' : 'u');
      if (y1 > yTop) we.box(fP.reveal || 'plaster', u, u, yTop, y1, -ht, ht, fP.rcol || WHITE, dir > 0 ? 'U' : 'u');
      return;
    }
    we.box(fP.reveal || 'plaster', u, u, y0, y1, -ht, ht, fP.rcol || WHITE, dir > 0 ? 'U' : 'u');
  }

  // lintel above / sill below an opening
  _emitOpening(w, op, a, b) {
    const ht = w.t / 2;
    const L = op.kind === 'door' ? LIN : 0;
    const a2 = a + L, b2 = b - L;
    // lintel: the wall's layers from the head up
    if (op.head < w.h - 0.02) this._emitPieceSpan(w, a, b, op.head, w.h, op, 'lintel');
    if (op.kind === 'window' && op.sill > 0.02) this._emitPieceSpan(w, a, b, 0, op.sill, op, 'sill');
    if (op.kind === 'door') {
      // head of the steel frame
      const mb = this._details;
      const we = new WE(mb, w);
      we.box('paintSteel', a, b, w.y0 + op.head - L, w.y0 + op.head, -ht - 0.01, ht + 0.01, lin(C.frame), 'ydD');
    }
    if (op.kind === 'garage') {
      // roller shutter drum hood on the inside face, guides down both sides
      const inside = this._insideSign(w, op);
      const we = new WE(this._details, w);
      const d0 = inside * ht, d1 = inside * (ht + 0.55);
      we.box('paintSteel', a - 0.15, b + 0.15, w.y0 + op.head, w.y0 + op.head + 0.6, d0, d1, lin(0x6b7076), 'uUyY' + (inside > 0 ? 'D' : 'd'));
      for (const u of [a - 0.04, b + 0.04]) we.box('paintSteel', u - 0.06, u + 0.06, w.y0, w.y0 + op.head, d0, d0 + inside * 0.12, lin(0x4a4f55), 'uUD' + 'd');
      // hazard paint on the jambs outside
      const out = -inside;
      for (const u of [a, b]) we.box('hazard', u - (u === a ? 0.25 : 0), u + (u === b ? 0.25 : 0), w.y0, w.y0 + 1.2, out * ht, out * (ht + 0.004), WHITE, out > 0 ? 'D' : 'd');
    }
    void a2;
    void b2;
  }
  _insideSign(w, op) {
    // +1 when the indoor side is the high coordinate across the wall
    const hiIn = op.roomHi && !op.roomHi.outdoor, loIn = op.roomLo && !op.roomLo.outdoor;
    return hiIn && !loIn ? 1 : -1;
  }
  _emitPieceSpan(w, a, b, yLo, yHi, op, what) {
    // a lintel or sill: same construction as the wall, between the opening's edges
    const E = { type: 'reveal' };
    this._emitPiece(w, a, b, E, E, yLo, yHi);
    // window boards / sill nosing
    if (what === 'sill') {
      const we = new WE(this._details, w);
      const ht = w.t / 2;
      we.box('trim', a - 0.03, b + 0.03, w.y0 + yHi, w.y0 + yHi + 0.025, -ht - 0.03, ht + 0.03, lin(0xdedbd2));
    }
    void op;
  }

  // ---- floors (plain meshes) --------------------------------------------------------------------
  _floorMesh(mat, rects, col, y = 0.004) {
    const mb = new DMB(this.M);
    for (const r of rects) mb.quad(mat, [r.x0, y, r.z0], [r.x1, y, r.z0], [r.x1, y, r.z1], [r.x0, y, r.z1], [0, 1, 0], col);
    const m = mb.mesh();
    m.receiveShadow = true;
    m.castShadow = false;
    m.name = 'depot-floor:' + mat;
    m.updateMatrix();
    m.matrixAutoUpdate = false;
    this.group.add(m);
    return m;
  }
  _makeFloors() {
    // hall slab
    this._floorMesh('slab', [{ x0: HALL.x0 + 0.1, x1: HALL.x1 - 0.1, z0: HALL.z0 + 0.1, z1: HALL.z1 - 0.1 }], [0.92, 0.92, 0.9]);
    // office floors by room
    const by = { vinyl: [], carpet: [] };
    for (const r of this.rooms) {
      if (r.outdoor || r.level !== 0 || r.type === 'warehouse') continue;
      by[r.floor === 'carpet' ? 'carpet' : 'vinyl'].push({ x0: r.x0 - 0.07, x1: r.x1 + 0.07, z0: r.z0 - 0.07, z1: r.z1 + 0.07, id: r.id });
    }
    this._floorMesh('carpet', by.carpet, lin(0x4f5a66));
    const vin = by.vinyl.filter((r) => r.id !== 'server' && r.id !== 'washroom');
    this._floorMesh('vinyl', vin, lin(0xb8b2a2));
    this._floorMesh('vinyl', by.vinyl.filter((r) => r.id === 'server'), lin(0x8e9496));
    this._floorMesh('vinyl', by.vinyl.filter((r) => r.id === 'washroom'), lin(0xd6d8d2));
    // yard: concrete aprons in front of the hall, the office and the fuel store; asphalt elsewhere
    this._aprons = [
      { x0: -21.2, x1: 5.0, z0: -1.0, z1: 5.0 },
      { x0: 5.0, x1: 17.2, z0: -5.0, z1: -1.0 },
      { x0: 5.5, x1: 15.0, z0: -24.38, z1: -19.0 },
    ];
    this._floorMesh('concrete', this._aprons, [0.78, 0.77, 0.74]);
    let yard = [{ x0: -60, x1: 60, z0: -60, z1: 60 }];
    for (const cut of [...this._aprons, HALL, OFFICE, GATEHOUSE]) {
      const next = [];
      for (const r of yard) next.push(...subRect(r, cut));
      yard = next;
    }
    this._floorMesh('asphalt', yard, [0.95, 0.95, 0.95], 0.003);
    // gatehouse floor
    this._floorMesh('vinyl', [{ x0: GATEHOUSE.x0 + 0.1, x1: GATEHOUSE.x1 - 0.1, z0: GATEHOUSE.z0 + 0.1, z1: GATEHOUSE.z1 - 0.1 }], lin(0x9a948a));
    // painted lines
    const L = new DMB(this.M);
    const yel = lin(0xd8a91c), wht = lin(0xd8d8d0);
    const line = (x0, z0, x1, z1, col, y = 0.007) => L.quad('linePaint', [x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], [0, 1, 0], col);
    // walkway edges along the racks and the staging strip
    for (const [x0, x1] of [[-19.55, -16.55], [-14.25, -11.25], [-8.95, -5.95]]) {
      for (const x of [x0 + 0.08, x1 - 0.18]) line(x, -18.3, x + 0.1, -4.7, yel);
    }
    line(-20.6, -4.55, -3.4, -4.45, yel);
    // staging bays in front of the roller doors
    for (const xc of [-11.0, -4.6]) {
      line(xc - 2.0, -4.3, xc - 1.9, -1.5, wht);
      line(xc + 1.9, -4.3, xc + 2.0, -1.5, wht);
    }
    // forklift route arrows: hatched keep-clear box at the stair foot
    for (let k = 0; k < 6; k++) line(1.6 + k * 0.22, -6.5, 1.7 + k * 0.22, -5.6, yel);
    // yard: bay lines, gate lane, keep clear
    for (let k = 0; k < 7; k++) line(-20.5 + k * 3.2, 4.8, -20.4 + k * 3.2, 9.6, wht, 0.006);
    for (const x of [2.6, 9.4]) line(x, 17.5, x + 0.12, 24.3, wht, 0.006);
    for (let k = 0; k < 9; k++) line(3.0 + k * 0.75, 22.3, 3.35 + k * 0.75, 22.45, yel, 0.006);
    // dock edge stripes
    for (const xc of [-11.0, -4.6]) line(xc - 2.0, -0.95, xc + 2.0, -0.75, yel, 0.006);
    const lm = L.mesh();
    lm.receiveShadow = true;
    lm.name = 'depot-lines';
    lm.updateMatrix();
    lm.matrixAutoUpdate = false;
    this.group.add(lm);
  }

  // ---- ceilings (props) of the office block, gatehouse and supervisor office ------------------------
  _makeCeilings() {
    this._ceilings = [];
    for (const r of this.rooms) {
      if (r.outdoor || r.type === 'warehouse' || r.type === 'mezzanine') continue;
      const y = r.id === 'supoffice' ? SUP.ceil : r.id === 'gatehouse' ? GH_CEIL : OFFICE_CEIL;
      // extend under the partitions' tops (the room rectangles end at the wall faces)
      const e = 0.06;
      const x0 = r.x0 - e, x1 = r.x1 + e, z0 = r.z0 - e, z1 = r.z1 + e;
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      const mb = new DMB(this.M, cx, y, cz);
      mb.box('ceiling', x0, y, z0, x1, y + 0.03, z1, r.id === 'server' ? lin(0xd8dade) : WHITE, 'y');
      mb.box('dark', x0, y + 0.03, z0, x1, y + 0.03, z1, [0.2, 0.2, 0.2], 'Y');
      const p = this._addMB(
        mb,
        {
          kind: 'ceiling', material: 'wood', surfaceType: 'plaster', colliders: [{ s: 'box', h: [(x1 - x0) / 2, 0.015, (z1 - z0) / 2], p: [0, 0.015, 0] }],
          hx: (x1 - x0) / 2, hz: (z1 - z0) / 2, height: 0.03, castShadow: true, penetrable: true, pen: 0.9, marks: 'plaster',
          data: { depot: 'ceiling', room: r.id },
        },
        { x: cx, z: cz, y }
      );
      this._ceilings.push(p);
    }
  }

  // ---- mezzanine deck, columns, stair, balustrades, the supervisor office's roof is its ceiling --------
  _makeMezzanine() {
    const M = MEZZ;
    const grey = lin(0x45494e), yel = lin(0xd8b020);
    // deck: chequer plate on joists, edge beams painted yellow
    const cx = (M.x0 + M.x1) / 2, cz = (M.z0 + M.z1) / 2, yb = M.y - M.t;
    const mb = new DMB(this.M, cx, yb, cz);
    mb.box('chequer', M.x0, M.y - 0.01, M.z0, M.x1, M.y, M.z1, [0.8, 0.8, 0.8], 'Y');
    mb.box('paintSteel', M.x0, yb + 0.2, M.z0, M.x1, M.y - 0.01, M.z1, grey, 'y');
    for (let x = M.x0 + 0.6; x < M.x1 - 0.2; x += 1.2) mb.box('paintSteel', x - 0.05, yb, M.z0, x + 0.05, yb + 0.2, M.z1, grey, 'xXy');
    mb.box('paintSteel', M.x0, yb, M.z0, M.x0 + 0.15, M.y, M.z1, yel, 'xyY');
    mb.box('paintSteel', M.x0, yb, M.z1 - 0.15, M.x1, M.y, M.z1, yel, 'Zy');
    this._deck = this._addMB(
      mb,
      {
        kind: 'deck', material: 'metal', surfaceType: 'metal', colliders: [{ s: 'box', h: [(M.x1 - M.x0) / 2, M.t / 2, (M.z1 - M.z0) / 2], p: [0, M.t / 2, 0] }],
        hx: (M.x1 - M.x0) / 2, hz: (M.z1 - M.z0) / 2, height: M.t, penetrable: true, pen: 0.35, marks: 'metal', data: { depot: 'floor', level: 1, floor: true },
      },
      { x: cx, z: cz, y: yb }
    );
    // columns (square hollow section on base plates)
    for (const z of [-10.75, -14.7, -18.6]) {
      const c = new DMB(this.M, M.x0 + 0.12, 0, z);
      c.cbox('paintSteel', M.x0 + 0.12, yb / 2, z, 0.2, yb, 0.2, yel);
      c.cbox('galv', M.x0 + 0.12, 0.01, z, 0.36, 0.02, 0.36, [0.6, 0.6, 0.6]);
      this._addMB(c, { kind: 'column', material: 'metal', surfaceType: 'metal', colliders: [{ s: 'box', h: [0.1, yb / 2, 0.1], p: [0, yb / 2, 0] }], hx: 0.18, hz: 0.18, height: yb, penetrable: false, marks: 'metal', data: { depot: 'column' } }, { x: M.x0 + 0.12, z });
    }
    // the stair
    const S = STAIR, sw = S.x1 - S.x0;
    const st = buildStair(this.M, { width: sw, n: S.n, rise: S.rise, going: S.going });
    const scx = (S.x0 + S.x1) / 2;
    // local: rising toward -z from the nose line at z = 0; moved so its origin is the middle of the rect
    {
      const half = (S.z1 - S.z0) / 2;
      const mesh = st.mb.mesh(new THREE.Matrix4().makeTranslation(0, 0, half));
      mesh.position.set(0, 0, 0);
      mesh.userData.marks = 'metal';
      const cols = st.colliders.map((c) => (c.s === 'hull' ? { ...c, pts: c.pts.map((v, i) => (i % 3 === 2 ? v + half : v)) } : { ...c, p: [c.p[0], c.p[1], c.p[2] + half] }));
      this._add(
        {
          kind: 'stair', material: 'metal', surfaceType: 'metal', mesh, colliders: cols, hx: sw / 2, hz: half + 0.13, height: M.y,
          penetrable: true, pen: 0.8, data: { depot: 'stair', walk: true },
        },
        { x: scx, z: S.z1 - half, y: 0 }
      );
    }
    // stair balustrades on both sides, rising with the stair from one going in front of the first nose
    for (const s of [-1, 1]) {
      const x = s < 0 ? S.x0 + 0.03 : S.x1 - 0.03;
      const run = S.z1 - S.z0 + S.going;
      const b = buildBalustrade(this.M, { L: run, rise: M.y, h: 1.0, posts: 1.4, infill: true });
      const mesh = b.mb.mesh(new THREE.Matrix4().makeTranslation(-run / 2, 0, 0));
      mesh.position.set(0, 0, 0);
      mesh.userData.marks = 'metal';
      const cols = b.colliders.map((c) => ({ ...c, pts: c.pts.map((v, i) => (i % 3 === 0 ? v - run / 2 : v)) }));
      // local +x (along the run, rising) -> world -z: yaw 90
      this._add(
        {
          kind: 'balustrade', material: 'metal', surfaceType: 'metal', mesh, colliders: cols, hx: run / 2, hz: 0.04, height: M.y + 1.05,
          penetrable: true, pen: 0.95, seeThrough: true, data: { depot: 'balustrade', stair: true },
        },
        { x, z: S.z1 + S.going - run / 2, y: 0, yaw: 90 }
      );
    }
    // deck edge balustrades: west edge, south edge either side of the stair head
    const runs = [
      { x0: M.x0 + 0.04, z0: M.z0, x1: M.x0 + 0.04, z1: M.z1 },
      { x0: M.x0, z0: M.z1 - 0.04, x1: S.x0, z1: M.z1 - 0.04 },
      { x0: S.x1, z0: M.z1 - 0.04, x1: M.x1, z1: M.z1 - 0.04 },
    ];
    for (const r of runs) this._balustradeRun(r, M.y);
    // under-stair closure at the deck edge (no one walks in under the flight from the north)
    {
      const z = S.z0 - 0.05, h = M.y - M.t - 0.02;
      const c = new DMB(this.M, scx, 0, z);
      c.box('chain', S.x0, 0.02, z - 0.01, S.x1, h, z + 0.01, [0.8, 0.8, 0.8], 'zZ');
      c.box('paintSteel', S.x0, 0, z - 0.03, S.x0 + 0.05, h, z + 0.03, yel);
      c.box('paintSteel', S.x1 - 0.05, 0, z - 0.03, S.x1, h, z + 0.03, yel);
      c.box('paintSteel', S.x0, h - 0.05, z - 0.03, S.x1, h, z + 0.03, yel);
      this._addMB(c, { kind: 'cage', material: 'metal', surfaceType: 'metal', colliders: [{ s: 'box', h: [sw / 2, h / 2, 0.03], p: [0, h / 2, 0] }], hx: sw / 2, hz: 0.04, height: h, penetrable: true, pen: 0.95, seeThrough: true, marks: 'metal', data: { depot: 'cage' } }, { x: scx, z });
    }
    this.stairs = [
      {
        id: 'mezz-stair', lower: 0, upper: 1, width: S.x1 - S.x0 - 0.1,
        pts: [
          { x: scx, z: S.z1 + 0.6, y: 0 },
          { x: scx, z: S.z1 + S.going, y: 0 },
          { x: scx, z: S.z0, y: M.y },
          { x: scx, z: S.z0 - 0.6, y: M.y },
        ],
        rect: { x0: S.x0, z0: S.z0, x1: S.x1, z1: S.z1 },
      },
    ];
  }
  // a straight balustrade from (x0, z0) to (x1, z1) at deck height y, its footprint centred on the run
  _balustradeRun(r, y) {
    const L = Math.hypot(r.x1 - r.x0, r.z1 - r.z0);
    if (L < 0.2) return null;
    const b = buildBalustrade(this.M, { L, h: 1.1, posts: 1.5 });
    // move the geometry so x runs -L/2 .. L/2 around the origin
    const m = new THREE.Matrix4().makeTranslation(-L / 2, 0, 0);
    const mesh = b.mb.mesh(m);
    mesh.position.set(0, 0, 0);
    mesh.userData.marks = 'metal';
    const cols = b.colliders.map((c) => ({ ...c, pts: c.pts.map((v, i) => (i % 3 === 0 ? v - L / 2 : v)) }));
    const yaw = Math.atan2(-(r.z1 - r.z0), r.x1 - r.x0) / DEG;
    return this._add(
      {
        kind: 'balustrade', material: 'metal', surfaceType: 'metal', mesh, colliders: cols, hx: L / 2, hz: 0.04, height: 1.1,
        penetrable: true, pen: 0.95, seeThrough: true, data: { depot: 'balustrade' },
      },
      { x: (r.x0 + r.x1) / 2, z: (r.z0 + r.z1) / 2, y, yaw }
    );
  }

  // ---- doors ------------------------------------------------------------------------------------------
  _swingLimit(op, hingeU, lw, sign) {
    const w = op.wallRef;
    const hp = wp(w, hingeU, 0, 0);
    const dir0 = w.axis === 'x' ? [-op.hinge, 0] : [0, -op.hinge];
    let ok = 0;
    for (let deg = 4; deg <= 100; deg += 4) {
      const a = sign * deg * DEG, c = Math.cos(a), s = Math.sin(a);
      const dx = dir0[0] * c + dir0[1] * s, dz = -dir0[0] * s + dir0[1] * c;
      let hit = false;
      for (let k = 3; k <= 10 && !hit; k++) {
        const px = hp[0] + (dx * lw * k) / 10, pz = hp[2] + (dz * lw * k) / 10;
        for (const r of this._rects) {
          if (r.wall === w || r.level !== w.level) continue;
          if (px > r.x0 - 0.05 && px < r.x1 + 0.05 && pz > r.z0 - 0.05 && pz < r.z1 + 0.05) {
            hit = true;
            break;
          }
        }
        // the stair and the mezzanine columns are in the way too
        if (px > STAIR.x0 - 0.05 && px < STAIR.x1 + 0.05 && pz > STAIR.z0 - 0.05 && pz < STAIR.z1 + 0.3) hit = true;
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
      const nx = w.axis === 'x' ? 0 : 1, nz = w.axis === 'x' ? 1 : 0;
      const L = op.kind === 'door' ? LIN : 0;
      const door = {
        id: op.id, x: op.x, y: w.y0, z: op.z, level: w.level, nx, nz, width: op.w - 2 * L, height: op.head - L,
        roomA: op.roomLo ? op.roomLo.id : null, roomB: op.roomHi ? op.roomHi.id : null,
        kind: op.kind, leaf: null, openAmount: 1, broken: false, exterior: !!(op.ext || op.kind === 'garage'), wall: w.id, axis: w.axis,
        mode: 'open',
        isOpen() {
          return this.openAmount > 0.5;
        },
        setOpen() {},
        toggle() {},
      };
      this.doors.push(door);
      op.door = door;
      if (op.kind === 'garage') {
        this._rollerDoor(op, door);
        continue;
      }
      if (op.kind !== 'door') continue;

      // ---- the leaf
      const clear = op.w - 2 * L;
      const lw = clear - 0.008, lt = 0.045, lh = op.head - L - 0.012;
      const leaf = buildLeaf(this.M, { w: lw, h: lh, t: lt, y0: 0.008, style: op.style || 'office', tint: op.tint ? lin(op.tint) : lin(0xe9e7de), hinge: op.hinge });
      const rot = w.axis === 'x' ? null : new THREE.Matrix4().makeRotationY(-Math.PI / 2);
      const hingeU = op.at + op.hinge * (lw / 2 + 0.003);
      const hp = wp(w, hingeU, 0, 0);
      const ax = w.axis === 'x' ? 1 : -1;
      const yawToSide = (s) => s * op.hinge * ax;
      const limPos = this._swingLimit(op, hingeU, lw, 1), limNeg = this._swingLimit(op, hingeU, lw, -1);
      const openAngle = (sg) => Math.min(sg > 0 ? limPos : limNeg, 96 * DEG) - 0.02;
      let start = op.start;
      if (start === '?') start = this.rng() < 0.4 ? 'closed' : this.rng() < 0.5 ? 'ajar' : 'open';
      const sg0 = yawToSide(op.swing);
      const a0 = start === 'closed' ? 0 : start === 'open' ? sg0 * openAngle(sg0) : sg0 * Math.min(openAngle(sg0), (14 + this.rng() * 26) * DEG);
      const vx = op.x - hp[0], vz = op.z - hp[2];
      const c = Math.cos(a0), s = Math.sin(a0);
      const pos = new THREE.Vector3(hp[0] + vx * c + vz * s, w.y0, hp[2] - vx * s + vz * c);
      const quat = new THREE.Quaternion().setFromAxisAngle(Y, a0);
      const hw = (lw - 0.035) / 2, hh = lh / 2 - 0.015, cxo = -op.hinge * 0.0125;
      const xw = w.axis === 'x';
      const mass = op.ext ? 40 : 26;
      Object.assign(door, {
        angle: a0, target: a0, mode: a0 === 0 ? 'latched' : 'hold', limPos, limNeg, hinge: { x: hp[0], z: hp[2] }, hingeSide: op.hinge, start,
        dir0: w.axis === 'x' ? [-op.hinge, 0] : [0, -op.hinge], leafWidth: lw,
      });
      const mesh = leaf.mesh(rot);
      mesh.position.set(0, 0, 0);
      mesh.userData.marks = op.style === 'steel' ? 'sheet' : 'veneer';
      const prop = this._add(
        {
          kind: 'door', material: op.style === 'steel' ? 'metal' : 'wood', surfaceType: op.style === 'steel' ? 'metal' : 'wood', mesh,
          colliders: [{ s: 'box', h: xw ? [hw, hh, lt / 2] : [lt / 2, hh, hw], p: xw ? [cxo, 0.008 + lh / 2, 0] : [0, 0.008 + lh / 2, cxo] }],
          hx: xw ? lw / 2 : lt / 2, hz: xw ? lt / 2 : lw / 2, height: lh + 0.008,
          dynamic: true, mass, penetrable: true, pen: op.style === 'steel' ? 0.6 : 0.55, friction: 0.35, linDamp: 0.1, angDamp: DOOR_ANGDAMP,
          data: {
            depot: 'door', door,
            breakable: {
              material: op.style === 'steel' ? 'metal' : 'wood', hp: op.style === 'steel' ? 1e9 : op.ext ? 260 : 200,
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
      // hinge: a revolute joint to a fixed anchor at the hinge line
      const anchor = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(hp[0], w.y0, hp[2]));
      this._bodies.push(anchor);
      const a1 = { x: 0, y: 1.0, z: 0 };
      const hl = op.hinge * (lw / 2 + 0.003);
      const a2 = xw ? { x: hl, y: 1.0, z: 0 } : { x: 0, y: 1.0, z: hl };
      const joint = world.createImpulseJoint(R.JointData.revolute(a1, a2, { x: 0, y: 1, z: 0 }), anchor, prop.body, true);
      joint.setContactsEnabled(false);
      joint.setLimits(-limNeg, limPos);
      joint.configureMotorModel(R.MotorModel.ForceBased);
      const inertia = (mass * lw * lw) / 3;
      const maxTorque = DOOR_FORCE_AT_HANDLE * lw;
      if (joint.setMotorMaxForce) joint.setMotorMaxForce(maxTorque);
      door.maxTorque = maxTorque;
      door.joint = joint;
      door._motor = null;
      door._settle = 0;
      const setMotor = (target, k, cdamp) => {
        const key = target.toFixed(3) + '|' + k;
        if (door._motor === key) return;
        door._motor = key;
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
            const sd = (awayFrom.x - this.x) * this.nx + (awayFrom.z - this.z) * this.nz;
            sg = yawToSide(sd > 0 ? -1 : 1);
          }
          if (openAngle(sg) < 40 * DEG) sg = -sg;
          tgt = sg * openAngle(sg);
        }
        this.target = tgt;
        this.mode = 'drive';
        this._settle = 0;
        this._stuck = 0;
        this._lastAng = undefined;
        this.stalled = false;
        setMotor(tgt, DOOR_DRIVE[0], DOOR_DRIVE[1]);
        leafP.body.wakeUp();
      };
      door.toggle = function (awayFrom) {
        this.setOpen(!this.isOpen(), awayFrom);
      };
      if (a0 === 0) setMotor(0, DOOR_LATCH[0], DOOR_LATCH[1]);
      else setMotor(a0, DOOR_HOLD[0], DOOR_HOLD[1]);
      door.openAmount = clamp(Math.abs(a0) / openAngle(Math.sign(a0) || 1), 0, 1);
    }
    // the yards flow into one another around the buildings
    const yard = (id, a, b, x, z, nx, nz, width) =>
      this.doors.push({
        id, x, y: 0, z, level: 0, nx, nz, width, height: 99, roomA: a, roomB: b, kind: 'open', leaf: null, openAmount: 1, broken: false, exterior: true, outdoor: true, mode: 'open',
        isOpen: () => true, setOpen() {}, toggle() {},
      });
    yard('west-front', 'westyard', 'frontyard', -22.75, -1.0, 0, 1, 3.5);
    yard('west-north', 'northyard', 'westyard', -22.75, -19.0, 0, 1, 3.5);
    yard('east-front', 'eastyard', 'frontyard', 20.75, -1.0, 0, 1, 7.5);
    yard('east-north', 'northyard', 'eastyard', 20.75, -19.0, 0, 1, 7.5);
    yard('apron-front', 'apron', 'frontyard', 11.0, -1.0, 0, 1, 12.0);
    yard('apron-east', 'apron', 'eastyard', 17.0, -3.0, 1, 0, 4.0);
    // the hall's two halves and the mezzanine stair
    this.doors.push({
      id: 'racks-bay', x: -3.3, y: 0, z: -10, level: 0, nx: 1, nz: 0, width: 17.5, height: EAVE, roomA: 'racks', roomB: 'bay', kind: 'open', leaf: null, openAmount: 1,
      broken: false, exterior: false, outdoor: false, mode: 'open', isOpen: () => true, setOpen() {}, toggle() {},
    });
  }

  // roller shutter: a fixed prop (sheet steel curtain) that rolls up into its drum
  _rollerDoor(op, door) {
    const w = op.wallRef;
    const inside = this._insideSign(w, op);
    const a = op.at - op.w / 2 + 0.02, b = op.at + op.w / 2 - 0.02;
    const d = inside * (w.t / 2 + 0.06);
    const H = op.head;
    let state = op.start;
    if (state === '?') state = ['half', 'closed', 'open'][Math.floor(this.rng() * 3)];
    // curtain geometry: full height, local origin at the bottom middle; scaled in y as it rolls
    const mb = new DMB(this.M, 0, 0, 0);
    const lw = b - a;
    const xw = w.axis === 'x';
    if (xw) {
      mb.box('slats', -lw / 2, 0, -0.02, lw / 2, 1, 0.02, lin(0x8c949a), 'zZ');
      mb.box('paintSteel', -lw / 2, 0, -0.035, lw / 2, 0.06, 0.035, lin(0x2a2e33), 'xXyYzZ');
    } else {
      mb.box('slats', -0.02, 0, -lw / 2, 0.02, 1, lw / 2, lin(0x8c949a), 'xX');
      mb.box('paintSteel', -0.035, 0, -lw / 2, 0.035, 0.06, lw / 2, lin(0x2a2e33), 'xXyYzZ');
    }
    const mesh = mb.mesh();
    mesh.position.set(0, 0, 0);
    mesh.userData.marks = 'sheet';
    const p = wp(w, op.at, 0, d);
    const frac0 = state === 'closed' ? 1 : state === 'half' ? (H - 1.05) / H : 0;
    const len = Math.max(0.06, H * frac0);
    const prop = this._add(
      {
        kind: 'roller', material: 'metal', surfaceType: 'metal', mesh,
        colliders: [{ s: 'box', h: xw ? [lw / 2, len / 2, 0.03] : [0.03, len / 2, lw / 2], p: [0, len / 2, 0] }],
        hx: xw ? lw / 2 : 0.03, hz: xw ? 0.03 : lw / 2, height: len, penetrable: true, pen: 0.7, data: { depot: 'roller', door },
      },
      { x: p[0], z: p[2], y: H - len }
    );
    // (scale.y = curtain length; the mesh is built 1 m tall)
    prop.mesh.scale.y = len;
    prop.mesh.matrixAutoUpdate = true;
    const rd = { op, door, prop, H, lw, xw, frac: frac0, target: frac0, x: p[0], z: p[2] };
    this._rollers.push(rd);
    door.leaf = null;
    door.roller = rd;
    door.state = state;
    door.openAmount = 1 - frac0;
    door.mode = state;
    door.isOpen = function () {
      return rd.frac < 0.25;
    };
    door.setOpen = (open) => {
      rd.target = open ? 0 : 1;
      door.mode = 'drive';
    };
    door.toggle = () => door.setOpen(!door.isOpen());
    this._setCurtain(rd, frac0, true);
  }
  _setCurtain(rd, frac, init = false) {
    rd.frac = frac;
    const len = Math.max(0.06, rd.H * frac);
    const p = rd.prop;
    if (p.removed) return;
    const y = rd.H - len;
    p.home.pos.set(rd.x, y, rd.z);
    p.mesh.position.copy(p.home.pos);
    p.mesh.scale.y = len;
    p.mesh.updateMatrix();
    p.height = len;
    p._fpDirty = true;
    p.body.setTranslation({ x: rd.x, y, z: rd.z }, true);
    const col = p.colliders[0];
    if (col && col.setHalfExtents) {
      col.setHalfExtents(rd.xw ? { x: rd.lw / 2, y: len / 2, z: 0.03 } : { x: 0.03, y: len / 2, z: rd.lw / 2 });
      if (col.setTranslationWrtParent) col.setTranslationWrtParent({ x: 0, y: len / 2, z: 0 });
    }
    rd.door.openAmount = 1 - frac;
    void init;
  }

  // anything other than fixed geometry (props, ragdolls) or a character in the slot below the curtain's bottom rail
  _curtainBlocked(rd, yBottom) {
    const R = this.R;
    const yb = Math.max(0.02, yBottom);
    const hy = Math.max(0.05, (rd.H * (1 - rd.frac)) - yb) / 2 + 0.03;
    const cy = yb + hy - 0.03;
    const he = rd.xw ? { x: rd.lw / 2, y: hy, z: 0.12 } : { x: 0.12, y: hy, z: rd.lw / 2 };
    let hit = false;
    try {
      const shape = new R.Cuboid(he.x, he.y, he.z);
      this.world.intersectionsWithShape({ x: rd.x, y: cy, z: rd.z }, { x: 0, y: 0, z: 0, w: 1 }, shape, () => {
        hit = true;
        return false;
      }, R.QueryFilterFlags.EXCLUDE_FIXED);
    } catch (e) {
      void e;
    }
    // characters are not rigid bodies: the game may hand in a test (x, z, radius) -> bool
    if (!hit && this.isOccupied) {
      const n = Math.ceil(rd.lw / 0.4);
      for (let i = 0; i <= n && !hit; i++) {
        const u = -rd.lw / 2 + (rd.lw * i) / n;
        hit = this.isOccupied(rd.xw ? rd.x + u : rd.x, rd.xw ? rd.z : rd.z + u, 0.35);
      }
    }
    return hit;
  }

  // ---- roofs (plain meshes), trusses, gables ---------------------------------------------------------
  _makeRoofs() {
    const mb = new DMB(this.M);
    const out = lin(0x3b434c), under = lin(0xaeb3b6), steel = lin(0x59606a);
    const x0 = HALL.x0 - 0.25, x1 = HALL.x1 + 0.25;
    const slope = (z) => EAVE + (RIDGE - EAVE) * (1 - Math.abs(z - RIDGE_Z) / (RIDGE_Z - HALL.z0));
    // two pitches: top (cladding outside) and underside (liner)
    for (const [za, zb] of [[HALL.z0 - 0.3, RIDGE_Z], [RIDGE_Z, HALL.z1 + 0.3]]) {
      const ya = slope(clamp(za, HALL.z0, HALL.z1)) + (za < HALL.z0 || za > HALL.z1 ? -0.03 : 0), yb = slope(clamp(zb, HALL.z0, HALL.z1));
      const n = new THREE.Vector3(0, zb - za, -(yb - ya)).normalize();
      if (n.y < 0) n.multiplyScalar(-1);
      mb.quad('cladding', [x0, ya + 0.12, za], [x1, ya + 0.12, za], [x1, yb + 0.12, zb], [x0, yb + 0.12, zb], [0, n.y, n.z], out, { swap: true });
      mb.quad('cladding', [x0, ya, za], [x1, ya, za], [x1, yb, zb], [x0, yb, zb], [0, -n.y, -n.z], under, { swap: true });
    }
    // rafters at the portal frames, purlins between
    for (const x of [-20.6, -14.2, -7.8, -1.4, 4.6]) {
      for (const [za, zb] of [[HALL.z0 + 0.2, RIDGE_Z], [RIDGE_Z, HALL.z1 - 0.2]]) {
        const ya = slope(za) - 0.25, yb = slope(zb) - 0.25;
        const p0 = [x, ya, za], p1 = [x, yb, zb];
        mb.cyl('paintSteel', p0, p1, 0.11, 0.11, 4, steel, '');
      }
    }
    for (let z = HALL.z0 + 0.8; z < HALL.z1 - 0.5; z += 1.6) {
      const y = slope(z) - 0.08;
      mb.box('paintSteel', HALL.x0 + 0.25, y - 0.1, z - 0.03, HALL.x1 - 0.25, y, z + 0.03, steel, 'yzZ');
    }
    // gables above the eaves (W and E walls)
    for (const [x, s] of [[HALL.x0, -1], [HALL.x1, 1]]) {
      for (const xx of [x, x - s * 0.25]) {
        const nX = xx === x ? s : -s;
        mb.tri(xx === x ? 'cladding' : 'cladding', [xx, EAVE, HALL.z0], [xx, EAVE, HALL.z1], [xx, RIDGE + 0.1, RIDGE_Z], [nX, 0, 0], xx === x ? out : under);
      }
    }
    // portal columns inside the hall along the eaves walls (the visible steel frame)
    const cols = new DMB(this.M);
    for (const x of [-14.2, -7.8, -1.4]) {
      for (const z of [HALL.z0 + 0.4, HALL.z1 - 0.4]) {
        const c = new DMB(this.M, x, 0, z);
        c.ibeam('paintSteel', 'y', x, EAVE / 2, z, EAVE, 0.3, 0.3, steel);
        c.cbox('galv', x, 0.01, z, 0.45, 0.02, 0.45, [0.6, 0.6, 0.6]);
        this._addMB(c, { kind: 'column', material: 'metal', surfaceType: 'metal', colliders: [{ s: 'box', h: [0.15, EAVE / 2, 0.15], p: [0, EAVE / 2, 0] }], hx: 0.15, hz: 0.15, height: EAVE, penetrable: false, marks: 'metal', data: { depot: 'column' } }, { x, z });
      }
    }
    void cols;
    // office flat roof + parapet coping, gatehouse roof
    for (const B of [OFFICE, GATEHOUSE]) {
      const yr = B === OFFICE ? OFFICE_ROOF : GH_H - 0.25;
      mb.box('concrete', B.x0 + 0.1, yr, B.z0 + 0.1, B.x1 - 0.1, yr + 0.05, B.z1 - 0.1, [0.4, 0.4, 0.42], 'yY');
    }
    // eave gutters
    for (const z of [HALL.z0 - 0.3, HALL.z1 + 0.3]) mb.box('paintSteel', HALL.x0 - 0.25, EAVE - 0.1, z - 0.08, HALL.x1 + 0.25, EAVE + 0.06, z + 0.08, lin(0x2c3034));
    const m = mb.mesh();
    m.castShadow = true;
    m.receiveShadow = true;
    m.name = 'depot-roof';
    m.updateMatrix();
    m.matrixAutoUpdate = false;
    this.roofGroup.add(m);
    this._roofY = slope;
  }

  // ---- pallet racking -------------------------------------------------------------------------------
  _makeRacks() {
    // runs along z; each run: x0..x1 frame line(s), bays of RACK.pitch from z0
    this.rackBays = [];
    const fronts = [
      { x: -20.1, d: 1, single: true }, // A against the west wall, faces +x
      { x: -15.95, d: -1 }, { x: -14.85, d: 1 }, // B back to back
      { x: -10.65, d: -1 }, { x: -9.55, d: 1 }, // C
      { x: -5.35, d: -1 }, { x: -4.25, d: 1 }, // D
    ];
    const runs = [-18.35, -10.25]; // north ends of the two runs
    for (const f of fronts) {
      for (const z0 of runs) {
        for (let k = 0; k < 2; k++) {
          const zc = z0 + RACK.pitch * (k + 0.5);
          const { mb, colliders } = buildRackBay(this.M, { len: RACK.pitch, first: k === 0, last: true });
          // local x along the beams -> world z (yaw 90)
          const mesh = mb.mesh();
          mesh.position.set(0, 0, 0);
          mesh.userData.marks = 'metal';
          const prop = this._add(
            {
              kind: 'rack', material: 'metal', surfaceType: 'metal', mesh, colliders, hx: RACK.pitch / 2, hz: RACK.depth / 2, height: RACK.top,
              penetrable: true, pen: 0.92, seeThrough: false, data: { depot: 'rack' },
            },
            { x: f.x, z: zc, yaw: 90 }
          );
          // shelves for the furnisher: world rects of each beam level (and the floor under the bay)
          this.rackBays.push({ prop, x: f.x, z: zc, face: f.d, levels: [0, ...RACK.levels], len: RACK.pitch - RACK.upright * 2 - 0.04, depth: RACK.depth - 0.08 });
        }
      }
    }
  }

  // ---- yard: perimeter fence and gate, containers, truck, forklift, poles, bollards, fuel store ---------
  _makeYard() {
    const M = this.M;
    this._plats = [];
    // south fence with a sliding gate
    const fence = (xa, xb) => {
      const n = Math.max(1, Math.ceil((xb - xa) / 3.0));
      for (let k = 0; k < n; k++) {
        const a = xa + ((xb - xa) * k) / n, b = xa + ((xb - xa) * (k + 1)) / n;
        const f = buildFence(M, { L: b - a });
        const m = f.mb.mesh(new THREE.Matrix4().makeTranslation(-(b - a) / 2, 0, 0));
        m.position.set(0, 0, 0);
        m.userData.marks = 'metal';
        const cols = f.colliders.map((c) => ({ ...c, p: [c.p[0] - (b - a) / 2, c.p[1], c.p[2]] }));
        this._add(
          { kind: 'fence', material: 'metal', surfaceType: 'metal', mesh: m, colliders: cols, hx: (b - a) / 2, hz: 0.04, height: 2.6, penetrable: true, pen: 0.97, seeThrough: true, castShadow: true, data: { depot: 'fence' } },
          { x: (a + b) / 2, z: DEPOT_LOT, yaw: 180 }
        );
      }
    };
    fence(-DEPOT_LOT + 0.12, 2.5);
    fence(9.5, DEPOT_LOT - 0.12);
    {
      const open = this.rng() < 0.75;
      const L = 7.1, f = buildFence(M, { L, gate: true, h: 2.2 });
      const m = f.mb.mesh(new THREE.Matrix4().makeTranslation(-L / 2, 0, 0));
      m.position.set(0, 0, 0);
      m.userData.marks = 'metal';
      const cx = open ? -1.2 : 6.0;
      this._add(
        { kind: 'gate', material: 'metal', surfaceType: 'metal', mesh: m, colliders: f.colliders.map((c) => ({ ...c, h: [L / 2, 1.1, 0.03], p: [0, 1.1, 0] })), hx: L / 2, hz: 0.04, height: 2.2, penetrable: true, pen: 0.97, seeThrough: true, data: { depot: 'gate' } },
        { x: cx, z: DEPOT_LOT - 0.3, yaw: 180 }
      );
      this.gateOpen = open;
    }
    // containers
    for (const c of CONTAINERS) {
      if (c.open) this._openContainer(c);
      else {
        const p = this._container(c.x, 0, c.z, c.yaw, c.tint);
        let y = BOX.H;
        for (const t of c.stack || []) {
          this._container(c.x, y, c.z, c.yaw + (this.rng() - 0.5) * 2, t);
          y += BOX.H;
        }
        void p;
      }
    }
    // box truck backed up to roller door B
    {
      const t = buildTruck(M, {});
      const yaw = -90;
      const tx = -4.6, tz = 0.25 + t.L / 2;
      const boxLen = t.bx1 - t.bx0;
      for (const [k, mb] of Object.entries(t.parts)) {
        const isBox = k === 'box';
        const cxl = isBox ? (t.bx0 + t.bx1) / 2 : (t.cx0 + t.cx1 + 0.1) / 2;
        const m = mb.mesh(new THREE.Matrix4().makeTranslation(-cxl, 0, 0));
        m.position.set(0, 0, 0);
        m.userData.marks = 'sheet';
        const len = isBox ? boxLen : t.cx1 + 0.1 - t.cx0;
        this._add(
          {
            kind: isBox ? 'truckBox' : 'truckCab', material: 'metal', surfaceType: 'metal', mesh: m,
            colliders: isBox
              ? [{ s: 'box', h: [boxLen / 2, (t.y1 - 1.05) / 2, t.W / 2], p: [0, (t.y1 + 1.05) / 2, 0] }, { s: 'box', h: [boxLen / 2, 0.5, 0.55], p: [0, 0.55, 0] }, { s: 'box', h: [0.3, 0.5, t.W / 2 - 0.02], p: [-boxLen / 2 + 1.8, 0.5, 0] }]
              : [{ s: 'box', h: [len / 2, 0.75, t.W / 2 - 0.05], p: [0, 1.0, 0] }, { s: 'box', h: [0.6, 0.5, t.W / 2 - 0.05], p: [-len / 2 + 0.6, 2.25, 0] }, { s: 'box', h: [len / 2, 0.25, t.W / 2 - 0.05], p: [0, 0.5, 0] }],
            hx: len / 2, hz: t.W / 2 + (isBox ? 0 : 0.3), height: isBox ? t.y1 : 2.75, penetrable: isBox, pen: isBox ? 0.55 : 0, data: { depot: 'truck' },
          },
          { x: tx, z: tz + cxl, yaw }
        );
      }
      this.truck = { x: tx, z: tz };
    }
    // forklift in the staging strip inside roller door A
    {
      const f = buildForklift(M, {});
      const m = f.mb.mesh(new THREE.Matrix4().makeTranslation(-f.cx, 0, 0));
      m.position.set(0, 0, 0);
      m.userData.marks = 'sheet';
      this._add(
        {
          kind: 'forklift', material: 'metal', surfaceType: 'metal', mesh: m, colliders: f.colliders.map((c) => ({ ...c, p: [c.p[0] - f.cx, c.p[1], c.p[2]] })),
          hx: f.hx, hz: f.hz, height: 2.2, penetrable: false, data: { depot: 'forklift' },
        },
        { x: -14.3, z: -2.05, yaw: 180 }
      );
    }
    // bollards
    for (const [x, z] of BOLLARDS) {
      const b = new DMB(M, x, 0, z);
      b.cyl('paintSteel', [x, 0, z], [x, 1.1, z], 0.085, 0.085, 12, lin(0xd8b020));
      b.cyl('paintSteel', [x, 1.1, z], [x, 1.16, z], 0.085, 0.03, 12, lin(0xd8b020), 'b');
      for (const y of [0.85, 0.95]) b.cyl('dark', [x, y, z], [x, y + 0.04, z], 0.087, 0.087, 12, [0.05, 0.05, 0.05], '');
      this._addMB(b, { kind: 'bollard', material: 'metal', surfaceType: 'metal', colliders: [{ s: 'cyl', hh: 0.58, r: 0.085, p: [0, 0.58, 0] }], hx: 0.085, hz: 0.085, radius: 0.085, height: 1.16, penetrable: false, marks: 'metal', data: { depot: 'bollard' } }, { x, z });
    }
    // fuel store: a mesh cage with a roof against the north wall, a diesel tank on cradles
    this._fuelCage();
    {
      const x = 2.0, z = -22.6, Lt = 3.6, r = 0.85;
      const t = new DMB(M, x, 0, z);
      t.cyl('paintSteel', [x - Lt / 2, 1.05, z], [x + Lt / 2, 1.05, z], r, r, 22, lin(0x2c5a3a));
      for (const dx of [-1.1, 1.1]) t.box('concrete', x + dx - 0.2, 0, z - 0.7, x + dx + 0.2, 0.45, z + 0.7, [0.75, 0.75, 0.72]);
      t.cyl('galv', [x + 1.2, 1.85, z], [x + 1.2, 2.05, z], 0.12, 0.12, 10, [0.6, 0.6, 0.6]);
      this._addMB(t, { kind: 'tank', material: 'metal', surfaceType: 'metal', colliders: [{ s: 'box', h: [Lt / 2, r * 0.95, r * 0.95], p: [0, 1.05, 0] }, { s: 'box', h: [1.3, 0.22, 0.7], p: [0, 0.22, 0] }], hx: Lt / 2, hz: r, height: 1.9, penetrable: false, marks: 'sheet', data: { depot: 'tank' } }, { x, z });
    }
    // skip in the west alley
    {
      const x = -22.75, z = -6.0;
      const s = new DMB(M, x, 0, z);
      const y = lin(0xc8901a);
      s.box('paintSteel', x - 0.85, 0.1, z - 1.6, x + 0.85, 1.35, z + 1.6, y, 'xXyzZ');
      s.box('paintSteel', x - 0.8, 1.3, z - 1.55, x + 0.8, 1.32, z + 1.55, [0.12, 0.1, 0.08], 'Y');
      for (const dz of [-1.3, 1.3]) s.box('paintSteel', x - 0.9, 0, z + dz - 0.08, x + 0.9, 0.12, z + dz + 0.08, [0.1, 0.1, 0.1]);
      this._addMB(s, { kind: 'skip', material: 'metal', surfaceType: 'metal', colliders: [{ s: 'box', h: [0.85, 0.675, 1.6], p: [0, 0.675, 0] }], hx: 0.9, hz: 1.6, height: 1.35, penetrable: true, pen: 0.3, marks: 'sheet', data: { depot: 'skip' } }, { x, z });
    }
    // jersey barriers by the gate lane
    for (const [x, z, yaw] of [[1.4, 19.5, 90], [10.6, 16.0, 90]]) {
      const p = this.props.spawn('jersey', { x, z, yaw, seed: (this.rng() * 1e9) | 0 });
      maskObject(p.mesh);
      this._own.push(p);
    }
  }
  _container(x, y, z, yaw, tint) {
    const bp = BUILDERS.container(mulberry32((this.rng() * 1e9) | 0), {});
    if (bp.parts && bp.parts[0]) bp.parts[0].tint = tint;
    return this._add({ ...bp, data: { depot: 'container' } }, { x, y, z, yaw });
  }
  _openContainer(c) {
    const yaw = c.yaw * DEG, cs = Math.cos(yaw), sn = Math.sin(yaw);
    for (const which of ['side+', 'side-', 'end', 'roof', 'floor']) {
      const pc = buildContainerPiece(this.M, which, { tint: c.tint });
      const mesh = pc.mb.mesh();
      mesh.position.set(0, 0, 0);
      mesh.userData.marks = 'sheet';
      const [ox, oy, oz] = pc.off;
      // local (ox, oz) -> world, three.js yaw: x' = x cos + z sin, z' = -x sin + z cos
      const wx = c.x + ox * cs + oz * sn, wz = c.z - ox * sn + oz * cs;
      this._add(
        {
          kind: 'container:' + which, material: 'metal', surfaceType: 'metal', mesh, colliders: pc.colliders, hx: pc.hx, hz: pc.hz, height: pc.height,
          penetrable: which !== 'floor', pen: which === 'roof' ? 0.6 : 0.62, data: { depot: 'container', open: true },
        },
        { x: wx, z: wz, y: oy, yaw: c.yaw }
      );
    }
    this._plats.push({ x: c.x, z: c.z, c: cs, s: sn, hx: BOX.L / 2 - 0.05, hz: BOX.W / 2 - 0.12, y: BOX.floor, container: c });
  }
  _fuelCage() {
    const M = this.M;
    const x0 = 8.0, x1 = 13.0, z0 = -24.3, z1 = -21.0, h = 2.4;
    const panel = (ax, az, bx, bz) => {
      const L = Math.hypot(bx - ax, bz - az);
      const f = buildFence(M, { L, h });
      const m = f.mb.mesh(new THREE.Matrix4().makeTranslation(-L / 2, 0, 0));
      m.position.set(0, 0, 0);
      m.userData.marks = 'metal';
      const yaw = Math.atan2(-(bz - az), bx - ax) / DEG;
      this._add(
        { kind: 'cage', material: 'metal', surfaceType: 'metal', mesh: m, colliders: [{ s: 'box', h: [L / 2, h / 2, 0.02], p: [0, h / 2, 0] }], hx: L / 2, hz: 0.04, height: h + 0.5, penetrable: true, pen: 0.97, seeThrough: true, data: { depot: 'cage' } },
        { x: (ax + bx) / 2, z: (az + bz) / 2, yaw }
      );
    };
    panel(x0, z1, x0, z0 + 0.12);
    panel(x1, z0 + 0.12, x1, z1);
    panel(x0, z1, x0 + 1.6, z1); // front, with the gate gap open
    panel(x0 + 3.0, z1, x1, z1);
    // roof sheet and warning sign
    const r = new DMB(M);
    r.box('cladding', x0 - 0.1, h + 0.25, z0, x1 + 0.1, h + 0.3, z1 + 0.2, lin(0x5a6068), 'yY');
    r.box('hazard', x0 + 1.7, 1.6, z1 - 0.01, x0 + 2.9, 2.0, z1, WHITE, 'Z');
    const m = r.mesh();
    m.castShadow = true;
    m.updateMatrix();
    m.matrixAutoUpdate = false;
    this.group.add(m);
    this.fuelStore = { x0: x0 + 0.15, x1: x1 - 0.15, z0: z0 + 0.25, z1: z1 - 0.15 };
  }

  // ---- lamps ------------------------------------------------------------------------------------------
  _maskFor(d, room) {
    const e = 0.06;
    if (d.mask === 'hall') {
      const y1 = 12;
      return [
        { x0: -20.75 - e, z0: -18.75 - e, x1: MEZZ.x0, z1: -1.25 + e, y0: -1, y1 },
        { x0: MEZZ.x0 - 0.02, z0: MEZZ.z1, x1: 4.75 + e, z1: -1.25 + e, y0: -1, y1 },
        { x0: MEZZ.x0 - 0.02, z0: -18.75 - e, x1: 4.75 + e, z1: MEZZ.z1 + 0.02, y0: MEZZ.y - MEZZ.t, y1 },
      ];
    }
    if (d.mask === 'under') return [{ x0: MEZZ.x0 - 0.4, z0: -18.75 - e, x1: 4.75 + e, z1: MEZZ.z1 + 0.8, y0: -1, y1: MEZZ.y - MEZZ.t + 0.01 }];
    if (d.mask === 'out') {
      // everything but the covered volumes nearest the lamp (interiors; the open containers' insides)
      const cands = [
        { x0: HALL.x0 + 0.24, z0: HALL.z0 + 0.24, x1: HALL.x1 - 0.24, z1: HALL.z1 - 0.24, y0: -1, y1: 20, exclude: true },
        { x0: OFFICE.x0 - 0.01, z0: OFFICE.z0 + 0.24, x1: OFFICE.x1 - 0.24, z1: OFFICE.z1 - 0.24, y0: -1, y1: OFFICE_ROOF, exclude: true },
        { x0: GATEHOUSE.x0 + 0.19, z0: GATEHOUSE.z0 + 0.19, x1: GATEHOUSE.x1 - 0.19, z1: GATEHOUSE.z1 - 0.19, y0: -1, y1: GH_H - 0.25, exclude: true },
      ];
      for (const c of CONTAINERS) {
        if (!c.open) continue;
        const along = Math.abs(Math.cos(c.yaw * DEG)) > 0.5;
        const hx = along ? BOX.L / 2 - 0.1 : BOX.W / 2 - 0.1, hz = along ? BOX.W / 2 - 0.1 : BOX.L / 2 - 0.1;
        cands.push({ x0: c.x - hx, z0: c.z - hz, x1: c.x + hx, z1: c.z + hz, y0: -1, y1: BOX.H - 0.08, exclude: true });
      }
      const dist = (b) => Math.hypot(Math.max(b.x0 - d.x, 0, d.x - b.x1), Math.max(b.z0 - d.z, 0, d.z - b.z1));
      return cands.filter((b) => dist(b) < d.dist).sort((a, b) => dist(a) - dist(b)).slice(0, 3);
    }
    // a room: its interior plus the faces of its own walls
    return [{ x0: room.x0 - e, z0: room.z0 - e, x1: room.x1 + e, z1: room.z1 + e, y0: room.y - 0.2, y1: (room.ceil ?? OFFICE_CEIL) + 0.1 }];
  }
  _makeLights() {
    let code = 0;
    for (const d of LIGHT_DEFS) {
      const room = this._roomById.get(d.room);
      const fit = buildFitting(this.M, d.type);
      const color = new THREE.Color(d.color);
      const on = d.on === '?' ? this.rng() < 0.6 : !!d.on;
      code++;
      const I = d.I;
      const light = new THREE.PointLight(color, on ? I : 0, d.dist, LAMP_DECAY + code * 1e-4);
      light.castShadow = false;
      light.name = 'depot-light:' + d.id;
      // orientation: wall lights face their normal, floods aim along `aim` (deg, 0 = +z)
      let yaw = 0;
      if (d.type === 'bulkhead') yaw = d.nz < 0 ? 180 : 0;
      else if (d.type === 'flood') yaw = d.aim || 0;
      else if (d.yaw) yaw = d.yaw;
      const ya = yaw * DEG, cs = Math.cos(ya), sn = Math.sin(ya);
      const lz = fit.lightZ || 0;
      if (d.type === 'flood') {
        // light out in front of the head, low: the pool falls where the head points
        light.position.set(d.x + sn * 2.5, d.y - 1.8, d.z + cs * 2.5);
      } else light.position.set(d.x + sn * lz, d.y + fit.lightY, d.z + cs * lz);
      this.group.add(light);
      // lens material: drawn by its glow while lit, never next to a white-hot surface of its own
      const glow = d.type === 'highbay' ? 1.6 : d.type === 'flood' ? 2.2 : d.type === 'panel' ? 1.15 : 1.3;
      const base = new THREE.Color(0xf2f2ee), lit = base.clone().multiplyScalar(0.05);
      const lensMat = new THREE.MeshStandardMaterial({ color: on ? lit : base, emissive: color.clone(), emissiveIntensity: on ? glow : 0, roughness: 0.4, metalness: 0 });
      lensMat.name = 'depot:lens';
      lensMat.userData.depotLights = true; // (a lens is lit by its own glow; nothing to mask)
      // one prop: housing + lens
      const housing = fit.body.mesh(), lens = fit.lens.mesh();
      const geos = [], mats = [];
      for (const m of [housing, lens]) {
        if (!m) continue;
        geos.push(m.geometry);
      }
      const merged = housing && lens ? mergeTwo(housing, lens, lensMat) : null;
      const mesh = merged || new THREE.Mesh(lens.geometry, lensMat);
      void mats;
      void geos;
      mesh.userData.marks = 'glass';
      const col = fit.collider;
      const rec = {
        id: d.id, room: d.room, level: room ? room.level : 0, light, prop: null, on, broken: false, intensity: I, flicker: !!d.flicker, type: d.type, x: d.x, y: d.y, z: d.z, code,
        setOn(b) {
          if (this.broken) b = false;
          this.on = !!b;
          light.intensity = b ? this.intensity : 0;
          lensMat.emissiveIntensity = b ? glow : 0;
          lensMat.color.copy(b ? lit : base);
          if (room && !room.outdoor) room.lit = this.on;
        },
      };
      rec._mat = lensMat;
      rec._glow = glow;
      const height = -fit.top + 0.02;
      // geometry hangs from 0 down to fit.top: lift it so the prop's local y runs 0..height
      mesh.geometry.translate(0, -fit.top, 0);
      const pcol = { ...col, p: [col.p[0], col.p[1] - fit.top, col.p[2]] };
      rec.prop = this._add(
        {
          kind: 'light', material: 'metal', surfaceType: 'glass', mesh, colliders: [pcol],
          hx: fit.hx, hz: fit.hz, height, radius: fit.radius || 0, castShadow: false, receiveShadow: false, penetrable: true, pen: 0.95, noMarks: true,
          data: {
            depot: 'light', light: rec,
            breakable: {
              material: 'glass', hp: 1,
              onBreak: () => {
                rec.broken = true;
                rec.setOn(false);
              },
            },
          },
        },
        { x: d.x, z: d.z, y: d.y + fit.top, yaw }
      );
      // pole under a floodlight
      if (d.pole) {
        const p = buildPole(this.M, { h: d.y });
        const pm = p.mb.mesh();
        pm.position.set(0, 0, 0);
        pm.userData.marks = 'metal';
        this._add({ kind: 'pole', material: 'metal', surfaceType: 'metal', mesh: pm, colliders: p.colliders, hx: 0.3, hz: 0.3, height: d.y, penetrable: false, data: { depot: 'pole' } }, { x: d.x - sn * 0.05, z: d.z - cs * 0.3, yaw });
      }
      // mask: which boxes the lamp may light
      const cone = d.type === 'highbay' ? [Math.cos(78 * DEG), Math.cos(45 * DEG)] : d.type === 'flood' ? [Math.cos(85 * DEG), Math.cos(50 * DEG)] : null;
      setLampMask(code, this._maskFor(d, room), cone);
      if (room && !room.outdoor) room.lit = room.lit || on;
      this.lights.push(rec);
    }
  }

  // ---- room graph --------------------------------------------------------------------------------
  _link() {
    const join = (a, b) => {
      if (!a || !b || a === b) return;
      if (!a.neighbors.includes(b.id)) a.neighbors.push(b.id);
      if (!b.neighbors.includes(a.id)) b.neighbors.push(a.id);
    };
    for (const d of this.doors) {
      const a = this._roomById.get(d.roomA), b = this._roomById.get(d.roomB);
      if (a) a.doors.push(d.id);
      if (b) b.doors.push(d.id);
      join(a, b);
    }
    // the stair joins the bay to the mezzanine; the supervisor office opens off the deck
    join(this._roomById.get('bay'), this._roomById.get('mezz'));
    for (const op of this._ops) {
      if (op.kind !== 'window') continue;
      const w = op.wallRef;
      const inLo = op.roomLo && !op.roomLo.outdoor, inHi = op.roomHi && !op.roomHi.outdoor;
      // the room the window belongs to: the indoor one (both indoor: the higher coordinate side)
      const big = (r) => r.type === 'mezzanine' || r.type === 'warehouse';
      const sIn = inHi && inLo ? (big(op.roomHi) ? -1 : 1) : inHi ? 1 : inLo ? -1 : 1;
      const inRoom = sIn > 0 ? op.roomHi : op.roomLo, outRoom = sIn > 0 ? op.roomLo : op.roomHi;
      const out = -sIn;
      const rec = {
        id: op.id, x: op.x, y: w.y0, z: op.z, level: w.level, nx: w.axis === 'x' ? 0 : out, nz: w.axis === 'x' ? out : 0, width: op.w, sill: op.sill, head: op.head,
        room: inRoom ? inRoom.id : null, outside: outRoom ? outRoom.id : null, depth: w.t, frame: 0.05, frameDepth: 0.07, glassBottom: op.sill + 0.016, mullions: [], axis: w.axis,
      };
      this.windows.push(rec);
      if (inRoom) inRoom.windows.push(rec.id);
      if (outRoom) outRoom.windows.push(rec.id);
    }
  }

  // ---- sky light: a coarse map, 0.5 m cells, per storey --------------------------------------------------
  // 1 outdoors; indoors the room's share plus light from the openings to the outside nearby.
  _bakeDaylight() {
    const cs = 0.5, N = Math.round((DEPOT_LOT * 2 + 2) / cs), X0 = -DEPOT_LOT - 1;
    const sky = { cs, N, X0, val: [new Float32Array(N * N), new Float32Array(N * N)] };
    const holes = [];
    for (const op of this._ops) {
      const lo = op.roomLo, hi = op.roomHi;
      if (!lo || !hi || lo.outdoor === hi.outdoor) continue;
      const room = lo.outdoor ? hi : lo;
      const k = op.kind === 'window' ? 0.45 : op.kind === 'garage' ? 0.9 : 0.35;
      holes.push({ x: op.x, z: op.z, room: room.id, k, w: op.w, op });
    }
    for (let lv = 0; lv < 2; lv++) {
      const V = sky.val[lv];
      for (let j = 0; j < N; j++) {
        for (let i = 0; i < N; i++) {
          const x = X0 + (i + 0.5) * cs, z = X0 + (j + 0.5) * cs;
          const r = this._roomExact(x, z, lv) || (lv === 0 ? null : this._roomExact(x, z, 0));
          if (!r || r.outdoor) {
            V[j * N + i] = 1;
            continue;
          }
          let v = r.sky ?? 0.1;
          for (const h of holes) {
            if (h.room !== r.id) continue;
            let k = h.k;
            if (h.op.kind === 'garage' && h.op.door && h.op.door.roller) k *= 1 - h.op.door.roller.frac;
            const d = Math.hypot(x - h.x, z - h.z);
            v += k * Math.exp(-d / (1.2 + h.w * 0.8));
          }
          V[j * N + i] = clamp(v, 0, 1);
        }
      }
    }
    this._sky = sky;
  }
  /** 0..1 sky light reaching that spot (1 outdoors). */
  daylightAt(x, z, y = 0) {
    const s = this._sky;
    if (!s) return 1;
    const lv = Math.min(1, this.levelOf(y));
    const fx = clamp((x - s.X0) / s.cs - 0.5, 0, s.N - 1.001), fz = clamp((z - s.X0) / s.cs - 0.5, 0, s.N - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
    const v = s.val[lv], N = s.N;
    const a = v[j * N + i] + (v[j * N + i + 1] - v[j * N + i]) * tx;
    const b = v[(j + 1) * N + i] + (v[(j + 1) * N + i + 1] - v[(j + 1) * N + i]) * tx;
    return a + (b - a) * tz;
  }
  /** 0 outside .. 1 under a roof (not smoothed) */
  coveredAt(x, z, y = 0) {
    for (const B of this.buildings) {
      const top = B === HALL ? this._roofY(clamp(z, HALL.z0, HALL.z1)) : B === OFFICE ? OFFICE_ROOF : GH_H - 0.25;
      if (y > top) continue;
      const d = Math.min(x - B.x0, B.x1 - x, z - B.z0, B.z1 - z);
      if (d > -0.2) return sstep(-0.2, 0.6, d);
    }
    for (const p of this._plats || []) if (this._inPlat({ ...p, hx: p.hx + 0.1, hz: p.hz + 0.1 }, x, z) && y < BOX.H) return 0.8;
    return 0;
  }

  // =============================================================================================
  // runtime
  // =============================================================================================
  setRoofVisible(v) {
    this.roofVisible = !!v;
    this.roofGroup.visible = this.roofVisible;
    for (const p of this._ceilings || []) if (!p.removed && p.mesh) p.mesh.visible = this.roofVisible;
  }

  update(dt, cameraPos) {
    this._time += dt;
    if (cameraPos) {
      const tIn = this.coveredAt(cameraPos.x, cameraPos.z, cameraPos.y);
      this.indoor += (tIn - this.indoor) * (1 - Math.exp(-dt * 5));
      const amb = 1 + (this.daylightAt(cameraPos.x, cameraPos.z, cameraPos.y - 1.6) - 1) * tIn;
      this.ambient += (clamp(amb, 0.04, 1) - this.ambient) * (1 - Math.exp(-dt * 3.5));
    }
    // ---- hinged doors (as the house)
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
      const av = body.angvel();
      let wv = Math.abs(av.y);
      if (wv > DOOR_MAX_W) {
        // never faster than a hand would swing it (a shove from a blast still moves it, just not like a bat)
        const k = DOOR_MAX_W / wv;
        body.setAngvel({ x: av.x * k, y: av.y * k, z: av.z * k }, true);
        const lv = body.linvel();
        body.setLinvel({ x: lv.x * k, y: lv.y * k, z: lv.z * k }, true);
        wv = DOOR_MAX_W;
      }
      // stall: driving but not getting anywhere (a body, a chair, the player in the way) -> give up and hold
      if (d.mode === 'drive') {
        if (d._lastAng === undefined || Math.abs(ang - d._lastAng) > 0.02) {
          d._lastAng = ang;
          d._stuck = 0;
        } else d._stuck = (d._stuck || 0) + dt;
        if (d._stuck > 0.45 && Math.abs(err) > 0.1) {
          d.mode = 'hold';
          d.target = ang;
          d.stalled = true;
        }
      } else d._lastAng = undefined;
      if (d.mode === 'drive') {
        d._settle += dt;
        if ((Math.abs(err) < 0.05 && wv < 0.25) || d._settle > 3) {
          d.mode = d.target === 0 ? 'latched' : 'hold';
          if (d.target !== 0) d.target = ang;
        }
      } else if (d.mode === 'latched') {
        if (Math.abs(err) > 0.15) d.mode = 'hold';
      }
      if (d.mode === 'hold') {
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
    // ---- roller doors: 0.25 of the height per second
    for (const rd of this._rollers) {
      if (rd.prop.removed || Math.abs(rd.target - rd.frac) < 1e-4) continue;
      const step = Math.sign(rd.target - rd.frac) * Math.min(Math.abs(rd.target - rd.frac), dt * ROLLER_SPEED);
      if (step > 0 && this._curtainBlocked(rd, rd.H * (1 - rd.frac - step) - 0.04)) {
        // something under the bottom rail: stop, back off 10 cm, stay there
        rd.target = Math.max(0, rd.frac - 0.1 / rd.H);
        rd.door.stalled = true;
        continue;
      }
      this._setCurtain(rd, rd.frac + step);
      if (Math.abs(rd.target - rd.frac) < 1e-4) {
        rd.door.mode = rd.frac < 0.01 ? 'open' : rd.frac > 0.99 ? 'closed' : 'half';
        rd.door.state = rd.door.mode;
        this.props.version++; // nav / cover caches rebuild once the curtain has stopped
      }
    }
    // ---- failing tubes
    for (const l of this.lights) {
      if (!l.flicker || !l.on || l.broken) continue;
      const t = this._time + l.code * 1.7;
      const n = Math.sin(t * 29.7) * Math.sin(t * 11.3 + 1.7) + Math.sin(t * 2.3) * 0.7;
      const k = n > 1.15 ? 0.2 : n < -1.3 ? 0.55 : 1;
      l.light.intensity = l.intensity * k;
      l._mat.emissiveIntensity = l._glow * k;
    }
  }

  // =============================================================================================
  // self check (after settle + a few seconds of simulation; see depotviewer.js / the contract)
  // =============================================================================================
  /**
   * Numeric checks. opts.home: Map prop -> {x, y, z} recorded right after settle (to measure drift).
   * Returns a list of problems (strings); empty = all good.
   */
  selfCheck(opts = {}) {
    const out = [];
    const props = this.props;
    // ---- dynamic props at rest, inside the lot, above the floor
    for (const p of props.props) {
      if (!p.dynamic || p.removed) continue;
      if (p.data && p.data.door) continue;
      const b = p.body, v = b.linvel(), t = b.translation();
      const sp = Math.hypot(v.x, v.y, v.z);
      if (sp > 0.2) out.push(`moving: ${p.kind} at ${t.x.toFixed(2)},${t.y.toFixed(2)},${t.z.toFixed(2)} speed ${sp.toFixed(2)}`);
      if (t.y < -0.05) out.push(`below floor: ${p.kind} at ${t.x.toFixed(2)},${t.y.toFixed(2)},${t.z.toFixed(2)}`);
      if (Math.abs(t.x) > DEPOT_LOT + 0.5 || Math.abs(t.z) > DEPOT_LOT + 0.5) out.push(`left the lot: ${p.kind}`);
      const h = opts.home && opts.home.get(p);
      if (h) {
        const d = Math.hypot(t.x - h.x, t.y - h.y, t.z - h.z);
        if (d > 0.08) out.push(`drifted ${d.toFixed(2)} m: ${p.kind} from ${h.x.toFixed(2)},${h.y.toFixed(2)},${h.z.toFixed(2)}`);
        if (h.room && this.roomAt(t.x, t.z, t.y) && this.roomAt(t.x, t.z, t.y).id !== h.room) out.push(`changed room: ${p.kind} ${h.room} -> ${this.roomAt(t.x, t.z, t.y).id}`);
      }
    }
    // ---- free floor grid per storey (footprints filtered by height, like the characters)
    const grid = this._freeGrid();
    const free = (lv, x, z) => grid.free(lv, x, z);
    // spawns / patrol points on free floor inside their room
    for (const s of this.enemySpawns) {
      const r = this.roomAt(s.x, s.z, s.y);
      if (!r || r.id !== s.room) out.push(`spawn not in its room: ${s.room} at ${s.x},${s.z} (got ${r && r.id})`);
      if (!free(s.level, s.x, s.z)) out.push(`spawn blocked: ${s.room} at ${s.x},${s.z}`);
      for (const p of s.patrol || []) if (!free(s.level, p.x, p.z)) out.push(`patrol point blocked: ${s.room} at ${p.x},${p.z}`);
      if (Math.abs(this.floorAt(s.x, s.z, s.y) - s.y) > 0.05) out.push(`spawn y off the floor: ${s.room} ${s.y} vs ${this.floorAt(s.x, s.z, s.y)}`);
    }
    if (!free(0, this.playerStart.x, this.playerStart.z)) out.push('player start blocked');
    // reachability: flood fill both storeys from the player start, crossing at the stair
    const seen = grid.flood(this.playerStart.x, this.playerStart.z, this.stairs);
    for (const r of this.rooms) {
      // some free cell of the room must be reached
      let any = false, anyFree = false;
      for (let x = r.x0 + 0.2; x < r.x1 && !any; x += 0.25) {
        for (let z = r.z0 + 0.2; z < r.z1 && !any; z += 0.25) {
          if (!free(r.level, x, z)) continue;
          anyFree = true;
          if (seen(r.level, x, z)) any = true;
        }
      }
      if (!anyFree) out.push(`room has no free floor: ${r.id}`);
      else if (!any) out.push(`room unreachable: ${r.id}`);
    }
    for (const s of this.enemySpawns) if (!seen(s.level, s.x, s.z)) out.push(`spawn unreachable: ${s.room} at ${s.x},${s.z}`);
    // ---- floorAt / stairs consistency
    for (const st of this.stairs) {
      const a = st.pts[0], b = st.pts[st.pts.length - 1];
      if (Math.abs(this.floorAt(a.x, a.z, a.y) - this.levels[st.lower]) > 0.01) out.push(`stair ${st.id}: bottom not on the lower floor`);
      if (Math.abs(this.floorAt(b.x, b.z, b.y) - this.levels[st.upper]) > 0.01) out.push(`stair ${st.id}: top not on the upper floor`);
      // walking up the centre line, the floor never jumps more than a riser
      let prev = 0;
      for (let k = 0; k <= 60; k++) {
        const t = k / 60, i = Math.min(st.pts.length - 2, Math.floor(t * (st.pts.length - 1)));
        const f = t * (st.pts.length - 1) - i;
        const p = st.pts[i], q = st.pts[i + 1];
        const x = p.x + (q.x - p.x) * f, z = p.z + (q.z - p.z) * f;
        const y = this.floorAt(x, z, prev);
        if (y - prev > 0.3 || prev - y > 0.3) out.push(`stair ${st.id}: floor jumps ${prev.toFixed(2)} -> ${y.toFixed(2)} at ${x.toFixed(2)},${z.toFixed(2)}`);
        prev = y;
      }
      if (st.width < 1.15) out.push(`stair ${st.id}: too narrow`);
      for (const p of [a, b]) {
        const r = st.rect;
        const dOut = Math.max(r.x0 - p.x, p.x - r.x1, r.z0 - p.z, p.z - r.z1);
        if (dOut < 0.45) out.push(`stair ${st.id}: end point within 0.45 of its rect`);
      }
    }
    // under the deck: ground floor stays 0
    if (this.floorAt(2, -14, 0) !== 0) out.push('floorAt under the mezzanine is not 0');
    if (this.floorAt(2, -14, 3) !== MEZZ.y) out.push('floorAt on the mezzanine is not the deck');
    return out;
  }

  // free-floor grid (0.25 m) per storey: a cell is blocked when a footprint that blocks a person standing
  // on that storey (occupies [y + 0.45, y + 1.6]) is within 0.3 m; walk props are ignored
  _freeGrid() {
    const cell = 0.25, half = DEPOT_LOT + 0.5, N = Math.ceil((half * 2) / cell);
    const fps = this.props.footprints();
    const R = 0.3;
    const grids = this.levels.map((ly) => {
      const g = new Uint8Array(N * N);
      for (const f of fps) {
        const p = f.prop;
        if (p && p.data && (p.data.walk || p.data.door)) continue;
        if (!(f.base < ly + 1.6 && f.height > ly + 0.45)) continue;
        const c = Math.cos(f.yaw), s = Math.sin(f.yaw);
        const reach = (f.radius > 0 ? f.radius : Math.hypot(f.hx, f.hz)) + R + cell;
        const i0 = Math.max(0, Math.floor((f.x - reach + half) / cell)), i1 = Math.min(N - 1, Math.floor((f.x + reach + half) / cell));
        const j0 = Math.max(0, Math.floor((f.z - reach + half) / cell)), j1 = Math.min(N - 1, Math.floor((f.z + reach + half) / cell));
        for (let j = j0; j <= j1; j++) {
          for (let i = i0; i <= i1; i++) {
            const x = -half + (i + 0.5) * cell, z = -half + (j + 0.5) * cell;
            let d;
            const dx = x - f.x, dz = z - f.z;
            if (f.radius > 0) d = Math.hypot(dx, dz) - f.radius;
            else {
              const a = dx * c - dz * s, b = dx * s + dz * c;
              const qa = Math.abs(a) - f.hx, qb = Math.abs(b) - f.hz;
              d = qa <= 0 && qb <= 0 ? Math.max(qa, qb) : Math.hypot(Math.max(qa, 0), Math.max(qb, 0));
            }
            if (d < R) g[j * N + i] = 1;
          }
        }
      }
      return g;
    });
    // upper storeys: only where there is floor; the stair rect is not free floor on either storey
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const x = -half + (i + 0.5) * cell, z = -half + (j + 0.5) * cell;
        for (let lv = 1; lv < this.levels.length; lv++) if (!this.hasFloor(lv, x, z)) grids[lv][j * N + i] = 1;
        for (const st of this.stairs) {
          const r = st.rect;
          if (x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1) for (const g of grids) g[j * N + i] = 1;
        }
        if (Math.abs(x) > DEPOT_LOT - 0.15 || Math.abs(z) > DEPOT_LOT - 0.15) for (const g of grids) g[j * N + i] = 1;
      }
    }
    const idx = (x, z) => {
      const i = Math.floor((x + half) / cell), j = Math.floor((z + half) / cell);
      if (i < 0 || j < 0 || i >= N || j >= N) return -1;
      return j * N + i;
    };
    const api = {
      N, cell, half, grids,
      free: (lv, x, z) => {
        const k = idx(x, z);
        return k >= 0 && !grids[lv][k];
      },
      flood: (sx, sz, stairs) => {
        const seen = grids.map(() => new Uint8Array(N * N));
        const q = [];
        const push = (lv, k) => {
          if (k < 0 || seen[lv][k] || grids[lv][k]) return;
          seen[lv][k] = 1;
          q.push(lv, k);
        };
        push(0, idx(sx, sz));
        let guard = 0;
        while (q.length && guard++ < 1e7) {
          const k = q.pop(), lv = q.pop();
          const i = k % N, j = (k - i) / N;
          if (i > 0) push(lv, k - 1);
          if (i < N - 1) push(lv, k + 1);
          if (j > 0) push(lv, k - N);
          if (j < N - 1) push(lv, k + N);
          // the stair links its two ends
          for (const st of stairs) {
            const a = st.pts[0], b = st.pts[st.pts.length - 1];
            const ka = idx(a.x, a.z), kb = idx(b.x, b.z);
            if (lv === st.lower && k === ka) push(st.upper, kb);
            if (lv === st.upper && k === kb) push(st.lower, ka);
          }
        }
        return (lv, x, z) => {
          const k = idx(x, z);
          return k >= 0 && !!seen[lv][k];
        };
      },
    };
    return api;
  }
}

// one mesh from a housing mesh (its own materials) and a lens geometry (lens material)
function mergeTwo(housing, lens, lensMat) {
  const hm = Array.isArray(housing.material) ? housing.material : [housing.material];
  const hg = housing.geometry, lg = lens.geometry;
  const names = ['position', 'normal', 'uv', 'color'];
  const out = new THREE.BufferGeometry();
  const nv = hg.attributes.position.count + lg.attributes.position.count;
  for (const n of names) {
    const a = hg.attributes[n], b = lg.attributes[n];
    const arr = new Float32Array(nv * a.itemSize);
    arr.set(a.array, 0);
    arr.set(b.array, a.array.length);
    out.setAttribute(n, new THREE.BufferAttribute(arr, a.itemSize));
  }
  const hi = hg.index.array, li = lg.index.array;
  const idx = new Uint32Array(hi.length + li.length);
  idx.set(hi, 0);
  const off = hg.attributes.position.count;
  for (let i = 0; i < li.length; i++) idx[hi.length + i] = li[i] + off;
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  const groups = hg.groups.length ? hg.groups.map((g) => ({ ...g })) : [{ start: 0, count: hi.length, materialIndex: 0 }];
  out.clearGroups();
  for (const g of groups) out.addGroup(g.start, g.count, g.materialIndex);
  out.addGroup(hi.length, li.length, hm.length);
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return new THREE.Mesh(out, [...hm, lensMat]);
}

// =============================================================================================
// night lighting for the depot (the game's gfx is set up for a late afternoon). Returns the numbers
// it applied and a restore() to put the day back. preset: 'night' | 'dusk'
// =============================================================================================
export const DEPOT_NIGHT = {
  night: {
    moonColor: [0.62, 0.72, 1.0], moonIntensity: 0.45, moonElevation: 50, moonAzimuth: -35,
    skyGain: 0.007, hemiSky: [0.2, 0.26, 0.4], hemiGround: [0.045, 0.045, 0.05], hemiIntensity: 0.2,
    envIntensity: 0.06, fogColor: [0.03, 0.036, 0.05], fogDensity: 0.016, exposure: 1.05,
  },
  dusk: {
    moonColor: [1.0, 0.62, 0.42], moonIntensity: 0.9, moonElevation: 4, moonAzimuth: 70,
    skyGain: 0.09, hemiSky: [0.35, 0.38, 0.55], hemiGround: [0.08, 0.07, 0.06], hemiIntensity: 0.32,
    envIntensity: 0.2, fogColor: [0.12, 0.1, 0.11], fogDensity: 0.013, exposure: 0.95,
  },
};
export function applyDepotNight(gfx, preset = 'night') {
  const P = DEPOT_NIGHT[preset] || DEPOT_NIGHT.night;
  const sun = gfx.sun, hemi = gfx.hemi, sc = gfx.scene;
  const u = gfx.sky && gfx.sky.material.uniforms;
  const prev = {
    sunColor: sun.color.clone(), sunI: sun.intensity, sunDir: gfx.sunDir.clone(), hemiC: hemi.color.clone(), hemiG: hemi.groundColor.clone(), hemiI: hemi.intensity,
    env: sc.environmentIntensity, fogC: sc.fog.color.clone(), fogD: sc.fog.density, exposure: gfx.exposure, gain: u && u.uGain ? u.uGain.value : null,
    haze: u && u.uHaze ? u.uHaze.value.clone() : null, sunPos: u ? u.sunPosition.value.clone() : null,
  };
  sun.color.setRGB(...P.moonColor);
  sun.intensity = P.moonIntensity;
  const phi = THREE.MathUtils.degToRad(90 - P.moonElevation), theta = THREE.MathUtils.degToRad(180 - P.moonAzimuth);
  gfx.sunDir.setFromSphericalCoords(1, phi, theta);
  if (u) {
    u.sunPosition.value.copy(gfx.sunDir);
    if (u.uGain) u.uGain.value = P.skyGain;
    if (u.uHaze) u.uHaze.value.setRGB(...P.fogColor); // (the haze is mixed in after the gain)
    if (u.showSunDisc) u.showSunDisc.value = 0;
  }
  hemi.color.setRGB(...P.hemiSky);
  hemi.groundColor.setRGB(...P.hemiGround);
  hemi.intensity = P.hemiIntensity;
  sc.environmentIntensity = P.envIntensity;
  sc.fog.color.setRGB(...P.fogColor);
  sc.fog.density = P.fogDensity;
  if (gfx.fogColor) gfx.fogColor.setRGB(...P.fogColor);
  gfx.exposure = P.exposure;
  return {
    preset, applied: P,
    restore() {
      sun.color.copy(prev.sunColor);
      sun.intensity = prev.sunI;
      gfx.sunDir.copy(prev.sunDir);
      hemi.color.copy(prev.hemiC);
      hemi.groundColor.copy(prev.hemiG);
      hemi.intensity = prev.hemiI;
      sc.environmentIntensity = prev.env;
      sc.fog.color.copy(prev.fogC);
      sc.fog.density = prev.fogD;
      gfx.exposure = prev.exposure;
      if (u) {
        if (prev.gain !== null) u.uGain.value = prev.gain;
        if (prev.haze) u.uHaze.value.copy(prev.haze);
        if (prev.sunPos) u.sunPosition.value.copy(prev.sunPos);
        if (u.showSunDisc) u.showSunDisc.value = 1;
      }
    },
  };
}
