// furnishDepot(depot, props, { seed, destruction }): everything loose in the Depot.
//
// Pallet loads on the racking (the lower two beam levels and the floor slots dynamic, the top level
// fixed), stacks of pallets, crates and drums in the staging strip and the loading bay, a workbench
// and gas bottles under the mezzanine, the supervisor's desk, office furniture with monitors and
// chairs, filing cabinets and shelving in the records room, server cabinets, the break room's
// kitchen and table, the washroom's fixtures, the reception desk, the gatehouse desk, the fuel
// store's bottles and red (explosive) drums, glazing in every window (breakable panes).
//
// Returns { items: [{prop, kind, room}], lamps: [{prop, light, room}], panes: [prop], frames: [prop], stats }.
// stats: { items, dynamic, overlaps: [..], blocked: [..], ms }. Nothing is placed by trial: every
// position below is chosen against the depot's plan (door swings, the stair foot, patrol lines,
// spawns), and the overlap check at the end reports any two footprints that intersect.
import * as THREE from 'three';
import { mulberry32 } from './proptex.js';
import { Kit, rr, pick } from './geomkit.js';
import { FURNITURE, buildWindowFrame, buildPane } from './furniture.js';
import { BUILDERS } from './props.js';
import { maskObject } from './depottex.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeMaterial } from './props.js';

const DEG = Math.PI / 180;

// ---- blueprints of our own -------------------------------------------------------------------------
function kitBlueprint(k, o) {
  const { mesh, colliders } = k.build({ marks: o.marks || null });
  return {
    kind: o.kind, material: o.material || 'wood', surfaceType: o.surface || 'wood', mesh, colliders,
    hx: o.hx, hz: o.hz, height: o.h, radius: 0, dynamic: !!o.dynamic, mass: o.mass || 10,
    friction: o.friction ?? 0.7, restitution: 0.03, linDamp: 0.15, angDamp: 0.8,
    penetrable: (o.pen || 0) > 0, pen: o.pen || 0, castShadow: true, receiveShadow: true,
    data: { furn: { kind: o.kind, top: o.h }, breakable: o.brk || null },
  };
}

// a pallet with a wrapped block of cartons (or sacks / tins); local x along the 1.2 m side
function buildPalletLoad(rng, o = {}) {
  const k = new Kit(rng);
  const W = 1.2, D = 1.0, PH = 0.144;
  const wood = k.m('veneer', 0xb89a6e, { key: 'pallet', rough: 0.9 });
  // deck boards, stringer blocks, bottom boards
  for (let i = 0; i < 7; i++) k.box(wood, 0, PH - 0.011, -D / 2 + 0.05 + (i * (D - 0.1)) / 6, W, 0.022, 0.1, { r: 0 });
  for (const x of [-W / 2 + 0.05, 0, W / 2 - 0.05]) for (const z of [-D / 2 + 0.05, 0, D / 2 - 0.05]) k.box(wood, x, 0.061, z, 0.1, 0.078, 0.1, { r: 0 });
  for (const z of [-D / 2 + 0.05, 0, D / 2 - 0.05]) k.box(wood, 0, 0.011, z, W, 0.022, 0.1, { r: 0 });
  const type = o.type || pick(rng, ['cartons', 'cartons', 'cartons', 'sacks', 'tins']);
  const H = o.h || rr(rng, 0.55, 1.1);
  let mass = 22;
  if (type === 'cartons') {
    const cb = k.m('cardboard', pick(rng, [0xffffff, 0xf0e0d0, 0xe8d8c0]));
    const nx = pick(rng, [2, 3]), nz = 2, ny = Math.max(1, Math.round(H / 0.32));
    const bw = (W - 0.04) / nx, bd = (D - 0.04) / nz, bh = H / ny;
    for (let y = 0; y < ny; y++) {
      for (let i = 0; i < nx; i++) {
        for (let j = 0; j < nz; j++) {
          if (y === ny - 1 && rng() < 0.12) continue;
          k.box(cb, -W / 2 + 0.02 + bw * (i + 0.5), PH + bh * (y + 0.5), -D / 2 + 0.02 + bd * (j + 0.5), bw - 0.006, bh - 0.004, bd - 0.006, { r: 0.004, seg: 1 });
        }
      }
    }
    mass += W * D * H * 140;
  } else if (type === 'sacks') {
    const sk = k.m('fabric', pick(rng, [0xcfc2a0, 0xe0dccc, 0x9a8a62]), { key: 'sack' });
    const ny = Math.max(2, Math.round(H / 0.16));
    for (let y = 0; y < ny; y++) {
      const along = y % 2 === 0;
      for (let i = 0; i < 2; i++) {
        const a = -0.27 + i * 0.54;
        if (along) k.box(sk, 0, PH + 0.16 * (y + 0.5), a * 0.9, W - 0.08, 0.15, 0.46, { r: 0.035, seg: 2 });
        else k.box(sk, a, PH + 0.16 * (y + 0.5), 0, 0.56, 0.15, D - 0.08, { r: 0.035, seg: 2 });
      }
    }
    mass += 50 * ny;
  } else {
    const tin = k.m('enamel', pick(rng, [0x7a2a1e, 0x2a5a8a, 0x2f5f3a, 0xd8d0b8]), { key: 'tin' });
    const r = 0.13, n = 2;
    const ny = Math.max(1, Math.round(H / 0.36));
    for (let y = 0; y < ny; y++) for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) k.cyl(tin, -0.45 + i * 0.3, PH + 0.01 + y * 0.36, -0.3 + j * 0.3, r, 0.34, { segs: 10 });
    void n;
    mass += 12 * 12 * ny;
  }
  const top = type === 'tins' ? PH + 0.01 + Math.max(1, Math.round(H / 0.36)) * 0.36 : type === 'sacks' ? PH + 0.16 * Math.max(2, Math.round(H / 0.16)) : PH + H;
  k.cbox(0, PH / 2, 0, W / 2, PH / 2, D / 2);
  k.cbox(0, PH + (top - PH) / 2, 0, W / 2 - 0.02, (top - PH) / 2, D / 2 - 0.02);
  return kitBlueprint(k, {
    kind: 'palletLoad', material: 'wood', surface: type === 'tins' ? 'metal' : 'wood', hx: W / 2, hz: D / 2, h: top, dynamic: o.dynamic !== false, mass, pen: type === 'tins' ? 0.4 : 0.85,
    marks: type === 'tins' ? 'sheet' : type === 'sacks' ? 'fabric' : 'cardboard',
  });
}

// a 19-inch server cabinet with blinking status lights; front +Z
function buildServerRack(rng) {
  const k = new Kit(rng);
  const W = 0.6, D = 1.0, H = 2.0;
  const body = k.m('blackmetal', 0x1c1e22);
  const mesh = k.m('blackmetal', 0x2a2d33, { key: 'perf', rough: 0.7 });
  k.box(body, 0, H / 2, 0, W, H, D, { r: 0.006 });
  k.box(mesh, 0, H / 2, D / 2 + 0.004, W - 0.06, H - 0.12, 0.01, { r: 0 });
  const led = k.m('screen', 0x2bd66a, { key: 'led' });
  const amb = k.m('screen', 0xffb02a, { key: 'led2' });
  for (let u = 0; u < 14; u++) {
    const y = 0.2 + u * 0.12;
    if (rng() < 0.75) k.box(rng() < 0.8 ? led : amb, -W / 2 + 0.1 + rng() * 0.3, y, D / 2 + 0.011, 0.012, 0.008, 0.004, { r: 0 });
  }
  k.cbox(0, H / 2, 0, W / 2, H / 2, D / 2);
  return kitBlueprint(k, { kind: 'serverRack', material: 'metal', surface: 'metal', hx: W / 2, hz: D / 2, h: H, dynamic: false, mass: 250, pen: 0.3, marks: 'sheet', brk: { material: 'metal', hp: 1e9, electric: { screen: true } } });
}

// a reception / gatehouse counter: L x 0.7 x 1.05 with a raised front lip; front (public side) -Z
function buildCounter(rng, o = {}) {
  const k = new Kit(rng);
  const L = o.w || 2.2, D = 0.7, H = 1.05;
  const ven = k.m('veneer', pick(rng, [0x8a6a48, 0xb8a080, 0x6a5040]));
  const top = k.m('plastic', 0xd8d4cc, { key: 'counter', rough: 0.5 });
  k.box(ven, 0, 0.375, 0.05, L, 0.75, D - 0.1, { r: 0.004 });
  k.box(top, 0, 0.76, 0.05, L + 0.02, 0.025, D - 0.08, { r: 0.004 });
  k.box(ven, 0, H / 2, -D / 2 + 0.04, L, H, 0.06, { r: 0.004 });
  k.box(top, 0, H + 0.012, -D / 2 + 0.06, L + 0.04, 0.025, 0.16, { r: 0.004 });
  k.cbox(0, H / 2, 0, L / 2, H / 2, D / 2);
  return kitBlueprint(k, { kind: 'counter', material: 'wood', surface: 'wood', hx: L / 2, hz: D / 2, h: H + 0.025, dynamic: false, mass: 120, pen: 0.55, marks: 'veneer', brk: { material: 'wood', hp: 1e9 } });
}

// the yard props come as parts: merge them into one mesh (as furnish.js does)
function partsToMesh(bp, rng) {
  if (bp.mesh || !bp.parts) return bp;
  const geos = [], mats = [];
  for (const part of bp.parts) {
    if (part.geometry) {
      geos.push(part.geometry);
      mats.push(part.material || makeMaterial(part.mat, { tint: part.tint, grime: part.grime, rng }));
      continue;
    }
    if (!part.gb.count) continue;
    geos.push(part.gb.geometry());
    mats.push(makeMaterial(part.mat, { tint: part.tint, grime: part.grime, rng }));
  }
  const g = geos.length === 1 ? geos[0] : mergeGeometries(geos, true);
  g.computeBoundingBox();
  bp.mesh = new THREE.Mesh(g, mats.length === 1 ? mats[0] : mats);
  delete bp.parts;
  return bp;
}

const OWN = { palletLoad: buildPalletLoad, serverRack: buildServerRack, counter: buildCounter };

// =============================================================================================
export function furnishDepot(depot, props, { seed = 1, destruction = null } = {}) {
  const t0 = performance.now();
  const rng = mulberry32((Math.imul(seed | 0, 0x9e3779b1) ^ 0x51f0d0e7) >>> 0);
  const out = { items: [], lamps: [], panes: [], frames: [], stats: null };
  const placed = []; // footprints for the overlap check: { x, z, c, s, hx, hz, y0, y1, kind }

  const make = (kind, opts = {}) => {
    const sub = mulberry32((rng() * 0x7fffffff) | 0);
    const f = OWN[kind] || FURNITURE[kind] || BUILDERS[kind];
    if (!f) throw new Error('furnishDepot: unknown kind ' + kind);
    return partsToMesh(f(sub, opts), sub);
  };
  /** place one thing: x, z, yaw (deg, furniture front +Z turned by yaw), y = base height */
  const put = (kind, room, x, z, yaw = 0, y = 0, opts = {}, extra = {}) => {
    const bp = typeof kind === 'string' ? make(kind, opts) : kind;
    const name = typeof kind === 'string' ? kind : bp.kind;
    if (extra.fixed) bp.dynamic = false;
    if (extra.breakable !== undefined) bp.data = { ...(bp.data || {}), breakable: extra.breakable };
    if (extra.data) bp.data = { ...(bp.data || {}), ...extra.data };
    const small = Math.max(bp.hx, bp.hz) < 0.2 && (bp.height || 1) < 0.4;
    if (small) bp.castShadow = false;
    const prop = props.add(bp, { x, z, yaw, y });
    maskObject(prop.mesh);
    if (prop.dynamic && (bp.mass < 6 || Math.min(bp.hx, bp.hz) < 0.08)) prop.body.enableCcd(true);
    out.items.push({ prop, kind: name, room });
    const a = yaw * DEG;
    if (!extra.onTop) placed.push({ x, z, c: bp.radius ? 1 : Math.cos(a), s: bp.radius ? 0 : Math.sin(a), hx: bp.radius || bp.hx, hz: bp.radius || bp.hz, y0: y, y1: y + (bp.height || 1), kind: name, room });
    return { prop, bp };
  };
  const surf = (r) => r && r.bp && r.bp.data && r.bp.data.furn ? r.bp.data.furn.top : r ? r.bp.height : 0;
  // something on top of another (desk top, crate): local offset (dx, dz) in the host's frame
  const onTop = (host, kind, room, dx, dz, yaw = 0, opts = {}) => {
    const p = host.prop.home ? host.prop.home.pos : host.prop.mesh.position;
    const hy = host.prop.home ? host.prop.home.yaw ?? 0 : 0;
    void hy;
    const a = host.yaw * DEG, c = Math.cos(a), s = Math.sin(a);
    const x = p.x + dx * c + dz * s, z = p.z - dx * s + dz * c;
    return put(kind, room, x, z, host.yaw + yaw, host.y + surf(host) + 0.002, opts, { onTop: true });
  };
  const at = (kind, room, x, z, yaw = 0, y = 0, opts = {}, extra = {}) => {
    const r = put(kind, room, x, z, yaw, y, opts, extra);
    r.yaw = yaw;
    r.y = y;
    return r;
  };
  const chance = (p) => rng() < p;
  // cardboard boxes along the shelves of a shelving unit (front +Z, shelves at data.furn.shelves)
  const shelfBoxes = (sh, room, p) => {
    const ys = (sh.bp.data.furn && sh.bp.data.furn.shelves) || [];
    const W = sh.bp.hx * 2;
    for (const y of ys) {
      let u = -W / 2 + 0.04;
      while (u < W / 2 - 0.3) {
        const w = rr(rng, 0.26, 0.42);
        if (u + w > W / 2 - 0.04) break;
        if (chance(p)) {
          const a = sh.yaw * DEG, c = Math.cos(a), s = Math.sin(a);
          const dx = u + w / 2, dz = 0;
          const pos = sh.prop.home.pos;
          put('cardboardBox', room, pos.x + dx * c + dz * s, pos.z - dx * s + dz * c, sh.yaw + rr(rng, -4, 4), y + 0.014, { w, d: 0.3, h: rr(rng, 0.18, 0.3) }, { onTop: true });
        }
        u += w + 0.03;
      }
    }
  };

  // ---- racking ------------------------------------------------------------------------------------
  for (const bay of depot.rackBays || []) {
    // bay frame: local x along the beams = world -z; two pallet slots at +-0.68 along the bay
    for (let li = 0; li < bay.levels.length; li++) {
      const y = bay.levels[li];
      const top = li === bay.levels.length - 1;
      const pFill = li === 0 ? 0.55 : top ? 0.45 : 0.7;
      for (const s of [-0.68, 0.68]) {
        if (!chance(pFill)) continue;
        const room = depot.roomAt(bay.x, bay.z + s).id;
        const maxH = li === 0 ? 1.25 : top ? 1.0 : 1.2;
        // pallets go in short side first: the 1.0 m side along the beams, 1.2 m across... the rack is
        // 1.1 deep, so they sit the other way round: 1.2 along the bay (two slots of 1.36 m)
        at('palletLoad', room, bay.x, bay.z + s, 90, y + 0.001, { h: rr(rng, 0.45, maxH - 0.16), dynamic: !top }, top ? { fixed: true } : {});
      }
    }
  }

  // ---- hall: staging strip and loading bay -----------------------------------------------------------
  at('pallets', 'racks', -19.9, -2.0, 3, 0, { count: 6 + Math.floor(rng() * 4) });
  at('pallets', 'racks', -19.95, -3.55, -4, 0, { count: 3 + Math.floor(rng() * 3) });
  {
    const c = at('crate', 'racks', -8.9, -2.3, 6, 0, { size: 'L' });
    if (chance(0.7)) onTop(c, 'crate', 'racks', 0.05, 0.0, -8, { size: 'M' });
  }
  at('crate', 'racks', -6.95, -2.0, -12, 0, { size: 'M' });
  at('palletLoad', 'racks', -16.8, -4.0, 0, 0, { h: 0.9 });
  // bay
  {
    const c = at('crate', 'bay', -1.45, -3.2, 14, 0, { size: 'L' });
    if (chance(0.6)) onTop(c, 'crate', 'bay', 0, 0, 30, { size: 'S' });
  }
  at('crate', 'bay', -0.6, -1.95, -6, 0, { size: 'M' });
  at('palletLoad', 'bay', -2.2, -6.2, 90, 0, { h: 1.0 });
  at('palletLoad', 'bay', -0.7, -6.3, 92, 0, { h: 0.6, type: 'sacks' });
  for (const [x, z] of [[-2.3, -9.4], [-1.65, -9.65]]) at('drum', 'bay', x, z, rng() * 360, 0, { color: 0x2a5a8a });
  // under the mezzanine: shelving with boxes, a workbench, a tool chest, gas bottles
  for (const x of [0.75, 2.05]) {
    shelfBoxes(at('shelving', 'bay', x, -18.45, 0, 0, { w: 1.2 }), 'bay', 0.8);
  }
  at('workbench', 'bay', 4.27, -15.3, -90, 0, { w: 1.8 });
  at('toolChest', 'bay', 3.55, -18.4, 0, 0);
  at('gasBottle', 'bay', 4.45, -13.45, 0, 0, { big: true });
  at('gasBottle', 'bay', 4.42, -13.85, 0, 0, { big: false });
  at('cardboardBox', 'bay', 0.0, -15.0, 20, 0, { w: 0.5, d: 0.4, h: 0.4 });
  // the mezzanine deck: a few loads stored up there, the supervisor's office
  const ym = depot.levels[1];
  at('palletLoad', 'mezz', 0.2, -17.6, 0, ym, { h: 0.8 });
  at('palletLoad', 'mezz', 0.25, -15.9, 0, ym, { h: 0.5 });
  {
    const d = at('desk', 'supoffice', 3.1, -18.15, 0, ym, { w: 1.4 });
    onTop(d, 'monitor', 'supoffice', 0.1, -0.12, 0);
    onTop(d, 'keyboard', 'supoffice', 0.1, 0.15, 0);
    if (chance(0.7)) onTop(d, 'mug', 'supoffice', -0.5, 0.1, rng() * 360);
    at('officeChair', 'supoffice', 3.2, -17.3, 160, ym);
    at('filingCabinet', 'supoffice', 4.4, -15.6, -90, ym, { n: 3 });
  }

  // ---- offices ---------------------------------------------------------------------------------------
  // records room
  for (const [i, z] of [-18.35, -17.86, -17.37, -16.88].entries()) at('filingCabinet', 'records', 5.37, z, 90, 0, { n: i % 2 ? 4 : 3 });
  for (const z of [-17.9, -16.55]) shelfBoxes(at('shelving', 'records', 8.68, z, -90, 0, { w: 1.2 }), 'records', 0.75);
  {
    const t = at('diningTable', 'records', 6.9, -16.4, 90, 0, { w: 1.5, d: 0.85 });
    onTop(t, 'cardboardBox', 'records', -0.3, 0, 10, { w: 0.45, d: 0.35, h: 0.3, full: false });
    at('cardboardBox', 'records', 6.0, -14.1, -15, 0, { w: 0.55, d: 0.4, h: 0.35 });
  }
  // server room
  for (const x of [9.5, 10.12, 10.74]) at('serverRack', 'server', x, -18.2, 0, 0);
  {
    const d = at('desk', 'server', 11.98, -15.8, -90, 0, { w: 1.3 });
    onTop(d, 'monitor', 'server', 0, -0.12, 0);
    onTop(d, 'keyboard', 'server', 0, 0.15, 0);
    at('officeChair', 'server', 11.15, -15.8, 80, 0);
  }
  // manager
  {
    const d = at('desk', 'manager', 14.6, -16.0, 180, 0, { w: 1.6 });
    onTop(d, 'monitor', 'manager', 0.25, -0.12, 0);
    onTop(d, 'keyboard', 'manager', 0.25, 0.15, 0);
    onTop(d, 'tableLamp', 'manager', -0.6, -0.1, 0);
    at('officeChair', 'manager', 14.5, -16.85, 10, 0);
    at('sofa', 'manager', 16.24, -14.85, -90, 0, { seats: 2 });
    at('filingCabinet', 'manager', 12.85, -18.35, 0, 0, { n: 4 });
    at('safe', 'manager', 13.45, -18.45, 0, 0);
  }
  // break room
  {
    const t = at('diningTable', 'breakroom', 7.0, -7.7, 0, 0, { w: 1.6, d: 0.85 });
    for (const [dx, dz, yy] of [[-0.45, -0.75, 0], [0.45, -0.75, 0], [-0.45, 0.75, 180], [0.45, 0.75, 180]]) if (chance(0.85)) at('chair', 'breakroom', 7.0 + dx, -7.7 + dz, yy + rr(rng, -14, 14), 0);
    if (chance(0.8)) onTop(t, 'mug', 'breakroom', -0.3, 0.1, rng() * 360);
    if (chance(0.5)) onTop(t, 'bottle', 'breakroom', 0.4, -0.1, 0);
    const k = at('kitchenRun', 'breakroom', 9.2, -9.4, -90, 0, { n: 4 });
    onTop(k, 'microwave', 'breakroom', 0.5, -0.05, 0);
    onTop(k, 'kettle', 'breakroom', -0.4, 0.0, 30);
    at('fridge', 'breakroom', 9.2, -6.0, -90, 0, { h: 1.7 });
    at('bin', 'breakroom', 5.3, -10.95, 0, 0);
  }
  // washroom: two cubicle-less toilets on the east wall, basins on the west
  at('toilet', 'washroom', 11.56, -10.6, -90, 0);
  at('toilet', 'washroom', 11.56, -9.6, -90, 0);
  at('basin', 'washroom', 9.95, -8.0, 90, 0);
  at('basin', 'washroom', 9.95, -7.2, 90, 0);
  // reception: counter facing the front door, chairs, a plant-less waiting corner
  {
    const c = at('counter', 'reception', 14.6, -9.55, 180, 0, { w: 2.2 });
    void c;
    at('officeChair', 'reception', 14.4, -10.4, 0, 0);
    const d = at('desk', 'reception', 16.33, -9.0, -90, 0, { w: 1.3 });
    onTop(d, 'monitor', 'reception', 0, -0.12, 0);
    for (const x of [12.6, 13.15]) at('chair', 'reception', x, -5.7, 180, 0);
    at('coffeeTable', 'reception', 12.9, -6.6, 0, 0, { w: 0.9, d: 0.5 });
  }
  // gatehouse
  {
    const d = at('desk', 'gatehouse', 11.0, 20.6, 90, 0, { w: 1.3 });
    onTop(d, 'monitor', 'gatehouse', 0.0, -0.12, 0);
    if (chance(0.7)) onTop(d, 'mug', 'gatehouse', 0.45, 0.1, 0);
    at('officeChair', 'gatehouse', 11.85, 20.7, -100, 0);
    at('filingCabinet', 'gatehouse', 13.6, 19.95, -90, 0, { n: 3 });
  }

  // ---- yard ------------------------------------------------------------------------------------------
  // fuel store: gas bottles and red drums (explosive)
  const boom = (power, radius) => ({ material: 'metal', hp: 1e9, knock: 1e9, explosive: { power, radius, fuse: [0.6, 2.2] } });
  const fs = depot.fuelStore;
  if (fs) {
    for (let i = 0; i < 5; i++) at('gasBottle', 'northyard', fs.x0 + 0.25 + i * 0.4, fs.z0 + 0.2, 0, 0, { big: true });
    for (let i = 0; i < 3; i++) at('drum', 'northyard', fs.x1 - 0.35 - i * 0.62, fs.z0 + 0.35, rng() * 360, 0, { color: 0xa82418 }, { breakable: boom(1.3, 6.5) });
    at('drum', 'northyard', fs.x1 - 0.35, fs.z0 + 1.0, rng() * 360, 0, { color: 0xa82418 }, { breakable: boom(1.3, 6.5) });
  }
  // a few more drums and pallets around the yard as cover
  at('drum', 'frontyard', -12.2, 3.1, rng() * 360, 0, { color: 0xa82418 }, { breakable: boom(1.1, 6) });
  at('drum', 'frontyard', -12.85, 3.55, rng() * 360, 0, {});
  at('pallets', 'frontyard', -15.0, 1.4, 12, 0, { count: 5 });
  at('crate', 'frontyard', 5.8, 3.2, -10, 0, { size: 'L' });
  at('crate', 'frontyard', 7.2, 3.6, 25, 0, { size: 'M' });
  at('pallets', 'eastyard', 23.3, -2.4, 0, 0, { count: 7 });
  at('crate', 'eastyard', 18.0, -18.0, 10, 0, { size: 'L' });
  at('wheelieBin', 'apron', 16.3, -3.6, 180, 0);
  at('wheelieBin', 'apron', 15.62, -3.62, 177, 0);
  at('sandbags', 'frontyard', 7.8, 21.5, 90, 0, {});
  at('tyre', 'westyard', -23.2, -16.6, 0, 0, {});
  at('palletLoad', 'westyard', -22.9, -9.3, 0, 0, { h: 0.7 });

  // ---- glazing ----------------------------------------------------------------------------------------
  for (const w of depot.windows) {
    const h = w.head - w.sill;
    if (!(w.width > 0.2 && h > 0.2)) continue;
    // frame and panes sit 6 cm into the opening from the room's face of the wall
    const x = w.x - w.nx * (w.depth / 2 - 0.06), z = w.z - w.nz * (w.depth / 2 - 0.06);
    const yaw = Math.atan2(-w.nx, -w.nz);
    const y0 = w.y + w.sill;
    const fr = buildWindowFrame(mulberry32((rng() * 1e9) | 0), w.width, h);
    const fp = props.add(fr, { x, z, yaw: yaw / DEG, y: y0 });
    maskObject(fp.mesh);
    out.frames.push(fp);
    const f = 0.055;
    const panes = w.width > 1.0 ? [[-(f / 2 + (w.width - 3 * f) / 4), (w.width - 3 * f) / 2], [f / 2 + (w.width - 3 * f) / 4, (w.width - 3 * f) / 2]] : [[0, w.width - 2 * f]];
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (const [dx, pw] of panes) {
      const pb = buildPane(mulberry32((rng() * 1e9) | 0), pw + 0.012, h - 2 * f + 0.012);
      const p = props.add(pb, { x: x + c * dx, z: z - s * dx, yaw: yaw / DEG, y: y0 + f - 0.006 });
      maskObject(p.mesh);
      out.panes.push(p);
    }
  }

  // ---- lamps of furniture (the manager's desk lamp): a small masked light -------------------------------
  for (const it of out.items) {
    const L = it.prop.data && it.prop.data.furn && it.prop.data.furn.light;
    if (!L) continue;
    const light = new THREE.PointLight(0xffc98a, 0.9, 5, 1.3);
    light.castShadow = false;
    if (destruction) destruction.attachLight(it.prop, light, new THREE.Vector3(L[0], L[1], L[2]));
    else {
      light.position.set(L[0], L[1], L[2]);
      it.prop.mesh.add(light);
    }
    out.lamps.push({ prop: it.prop, light, room: it.room });
  }

  props.settle();

  // ---- overlap check (footprints in plan, height ranges) -----------------------------------------------
  const overlaps = [];
  const sep = (a, b) => {
    // OBB separating axis test in plan
    const axes = [[a.c, -a.s], [a.s, a.c], [b.c, -b.s], [b.s, b.c]];
    const dx = b.x - a.x, dz = b.z - a.z;
    for (const [ax, az] of axes) {
      const ra = a.hx * Math.abs(a.c * ax - a.s * az) + a.hz * Math.abs(a.s * ax + a.c * az);
      const rb = b.hx * Math.abs(b.c * ax - b.s * az) + b.hz * Math.abs(b.s * ax + b.c * az);
      if (Math.abs(dx * ax + dz * az) > ra + rb - 0.005) return true;
    }
    return false;
  };
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i], b = placed[j];
      if (a.y1 <= b.y0 + 0.01 || b.y1 <= a.y0 + 0.01) continue;
      if (!sep(a, b)) overlaps.push(`${a.kind}@${a.x.toFixed(2)},${a.z.toFixed(2)} x ${b.kind}@${b.x.toFixed(2)},${b.z.toFixed(2)}`);
    }
  }
  // against the depot's own fixed props (walls, racks, columns, stair): footprints from props
  const blocked = [];
  const fixed = props.footprints().filter((f) => f.prop && !f.prop.dynamic && f.prop.data && f.prop.data.depot && f.prop.data.depot !== 'rack' && f.prop.data.depot !== 'light' && f.prop.data.depot !== 'ceiling' && f.prop.data.depot !== 'floor');
  for (const a of placed) {
    for (const f of fixed) {
      if (!(f.base < a.y1 - 0.01 && f.height > a.y0 + 0.01)) continue;
      const b = { x: f.x, z: f.z, c: Math.cos(f.yaw), s: Math.sin(f.yaw), hx: f.radius > 0 ? f.radius : f.hx, hz: f.radius > 0 ? f.radius : f.hz };
      if (!sep(a, b)) blocked.push(`${a.kind}@${a.x.toFixed(2)},${a.z.toFixed(2)} in ${f.prop.kind}`);
    }
  }
  out.stats = {
    items: out.items.length, dynamic: out.items.filter((i) => i.prop.dynamic).length, panes: out.panes.length, overlaps, blocked,
    ms: Math.round(performance.now() - t0),
  };
  return out;
}
