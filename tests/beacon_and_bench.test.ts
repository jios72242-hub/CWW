import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { bindBuildingAnim, syncFacilityMotion, type RaftSignals } from '../src/client/render/facilityMotion.ts';
import { HOME_PULSE_SEC, type BeaconRig } from '../src/client/render/beaconRig.ts';
import { strokes, WORK_SEC, type BenchRig } from '../src/client/render/benchRig.ts';
import { gearWorkBetween, RaftEvents, type GearWork } from '../src/client/render/raftEvents.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import { PROTOCOL_VERSION } from '../src/shared/protocol/messages.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { maxDurabilityForCamp } from '../src/shared/config/progression.ts';
import type { AuthoritativeWorldSnapshot, BuildingKind, ClientInputState, PlacedBuilding, PlayerGear } from '../src/shared/types.ts';

const MODELS = path.resolve(import.meta.dirname, '../public/assets/models');
const LEVELS = [1, 2, 3] as const;
const DT = 1 / 30;

interface GltfNode { name?: string; children?: number[]; mesh?: number; translation?: number[]; rotation?: number[]; scale?: number[] }
interface Gltf {
  nodes: GltfNode[];
  scenes: { nodes: number[]; extras?: Record<string, unknown> }[];
  meshes: { primitives: { indices: number; material: number; attributes: { POSITION: number } }[] }[];
  accessors: { count: number; min?: number[]; max?: number[] }[];
  materials: { name: string }[];
}

function readGltf(file: string): Gltf {
  const buf = fs.readFileSync(path.join(MODELS, file));
  return JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as Gltf;
}

/** The node tree of a shipped GLB, without decoding its meshes. */
function shipped(file: string): THREE.Group {
  const json = readGltf(file);
  const make = (i: number): THREE.Object3D => {
    const n = json.nodes[i];
    const o = n.name === 'arc' ? new THREE.Mesh() : new THREE.Object3D();
    o.name = n.name ?? '';
    if (n.translation) o.position.fromArray(n.translation);
    if (n.rotation) o.quaternion.fromArray(n.rotation);
    if (n.scale) o.scale.fromArray(n.scale);
    for (const c of n.children ?? []) o.add(make(c));
    return o;
  };
  const root = new THREE.Group();
  for (const i of json.scenes[0].nodes) root.add(make(i));
  Object.assign(root.userData, json.scenes[0].extras);
  return root;
}

function place(kind: BuildingKind, level: 1 | 2 | 3) {
  const root = shipped(`${kind}_lv${level}.glb`);
  const anim = bindBuildingAnim(kind, root);
  const b: PlacedBuilding = {
    kind, uid: 'b_1', gx: 1, gz: 0, level, hp: 100, maxHp: 100, rotation: 0, progressSec: 0, readyQty: 0, runState: 'RUNNING'
  };
  const signals: RaftSignals = { away: 0, homeAge: Infinity, charge: 0, night: 0, work: null, workAge: Infinity, gauge: 1 };
  const run = (seconds: number, each?: () => void) => {
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      signals.homeAge += DT;
      signals.workAge += DT;
      syncFacilityMotion(anim, b, undefined, 0, DT, 1, null, signals);
      each?.();
    }
  };
  return { root, anim, b, signals, run };
}

const beacon = (level: 1 | 2 | 3) => { const p = place('respawn_beacon', level); return { ...p, rig: p.anim.beacon as BeaconRig }; };
const bench = (level: 1 | 2 | 3) => { const p = place('gear_bench', level); return { ...p, rig: p.anim.bench as BenchRig }; };

describe.each(LEVELS)('homing beacon level %i', (level) => {
  it('ships three eel cells, a path of energy steps, a turning lens, a bell and a torn flag', () => {
    const { rig, root } = beacon(level);
    expect(rig).toBeDefined();
    expect(rig.cells).toHaveLength(3);
    expect(rig.eels).toHaveLength(3);
    expect(rig.steps.length).toBeGreaterThanOrEqual(4);
    expect(rig.bell && rig.pennant && rig.sign).toBeTruthy();
    for (const v of [rig.lampY, rig.axisZ, rig.ringRadius, rig.beamReach]) expect(Number.isFinite(v)).toBe(true);
    expect(root.getObjectByName('beam')?.parent?.name).toBe('lens');
  });

  it('sweeps slowly and evenly at rest, without beam or pulse by day', () => {
    const { rig, run } = beacon(level);
    run(2);
    const speeds: number[] = [];
    let last = rig.lens.rotation.y;
    run(4, () => {
      speeds.push(((rig.lens.rotation.y - last + Math.PI * 2) % (Math.PI * 2)) / DT);
      last = rig.lens.rotation.y;
      expect(rig.beam.visible).toBe(false);
      expect(rig.ring.visible).toBe(false);
    });
    expect(Math.max(...speeds) - Math.min(...speeds)).toBeLessThan(0.02);
    expect(speeds[0]).toBeLessThan(0.7);
  });

  it('throws its beam and turns a little faster while someone is at sea', () => {
    const { rig, signals, run } = beacon(level);
    run(3);
    const rest = rig.spin;
    signals.away = 1;
    run(3);
    expect(rig.spin).toBeGreaterThan(rest * 1.4);
    expect(rig.beam.visible).toBe(true);
  });

  it('plays one homecoming pulse and comes back to rest', () => {
    const { rig, signals, run } = beacon(level);
    run(1);
    signals.homeAge = 0;
    let shows = 0;
    let was = false;
    run(12, () => {
      if (rig.ring.visible && !was) shows++;
      was = rig.ring.visible;
    });
    expect(shows).toBe(1);
    expect(rig.ring.visible).toBe(false);
    expect(rig.spin).toBeCloseTo(0.5, 1);
    expect(HOME_PULSE_SEC).toBeLessThan(5);
  });

  it('raises the energy step by step with a return channel and falls back smoothly when it is cancelled', () => {
    const { rig, signals, run } = beacon(level);
    signals.charge = 0.45;
    run(3);
    const first = rig.steps[0].scale.x;
    const top = rig.steps[rig.steps.length - 1].scale.x;
    expect(first).toBeGreaterThan(top + 0.2);
    signals.charge = 0;
    let last = rig.charge;
    let drop = 0;
    run(3, () => {
      expect(rig.charge).toBeLessThanOrEqual(last);
      drop = Math.max(drop, last - rig.charge);
      last = rig.charge;
    });
    expect(drop).toBeLessThan(0.1);
    expect(rig.charge).toBe(0);
    expect(rig.ring.visible).toBe(false);
  });

  it('goes dark when it is destroyed or still under construction', () => {
    const { rig, b, signals, run } = beacon(level);
    signals.away = 1;
    signals.homeAge = 0;
    b.hp = 0;
    run(2);
    expect([rig.lamp.visible, rig.beam.visible, rig.ring.visible, rig.cells[0].visible]).toEqual([false, false, false, false]);
    b.hp = 100;
    b.constructionSec = 3;
    run(1);
    expect(rig.lamp.visible).toBe(false);
  });
});

describe.each(LEVELS)('gear workshop level %i', (level) => {
  it('ships the drum, clamp, hose and one piece for every kind of gear', () => {
    const { rig, root } = bench(level);
    expect(rig).toBeDefined();
    expect(rig.hoops).toHaveLength(5);
    expect([...rig.items.keys()].sort()).toEqual(['boat', 'hook', 'oxygen', 'pod', 'weapon']);
    expect(!!rig.hammer).toBe(level === 1);
    expect(!!rig.gun).toBe(level === 2);
    expect(rig.arms).toHaveLength(level === 3 ? 2 : 0);
    if (level === 3) for (const name of rig.items.keys()) expect(rig.jigs[name], name).toBeTypeOf('number');
    expect(root.getObjectByName('needle')).toBeDefined();
  });

  it('rests with an open, empty clamp and shows the real durability on its gauge', () => {
    const { rig, signals, run } = bench(level);
    signals.gauge = 1;
    run(3, () => {
      expect([...rig.items.values()].some((i) => i.visible)).toBe(false);
      expect(rig.sparks || rig.steam).toBe(false);
    });
    const full = rig.needle!.rotation.z;
    signals.gauge = 0.2;
    run(3);
    expect(rig.needle!.rotation.z).toBeGreaterThan(full + 2);
    expect(rig.clamp).toBeLessThan(0.01);
  });

  it.each(['repair', 'weapon', 'hook', 'oxygen', 'securePod', 'boat'] as GearWork[])(
    'clamps, inflates, works, releases and vents for %s', (work) => {
      const { rig, signals, run } = bench(level);
      run(1);
      signals.work = work;
      signals.workAge = 0;
      const seen: string[] = [];
      const mark = (name: string, on: boolean) => { if (on && !seen.includes(name)) seen.push(name); };
      let vents = 0;
      let sparks = 0;
      run(WORK_SEC + 1.5, () => {
        mark('clamp', rig.clamp > 0.8);
        mark('press', rig.press > 0.8);
        mark('work', rig.sparks);
        mark('vent', rig.steam);
        if (rig.steam) { vents++; expect(rig.clamp).toBeLessThan(0.1); }
        if (rig.sparks) sparks++;
        expect([...rig.items.values()].filter((i) => i.visible).length).toBeLessThanOrEqual(1);
      });
      expect(seen).toEqual(['clamp', 'press', 'work', 'vent']);
      expect(vents).toBe(1);
      expect(sparks).toBeGreaterThanOrEqual(strokes(work) - 1);
      expect([...rig.items.values()].some((i) => i.visible)).toBe(false);
      expect(rig.press).toBeLessThan(0.05);
    });

  it('starts over for a second click without any jump, and never keeps the old piece', () => {
    const { rig, signals, run } = bench(level);
    signals.work = 'repair';
    signals.workAge = 0;
    run(1.8);
    const before = { clamp: rig.clamp, press: rig.press, dome: rig.dome.position.y };
    signals.work = 'oxygen';
    signals.workAge = -DT;
    run(DT);
    expect(Math.abs(rig.clamp - before.clamp)).toBeLessThan(0.4);
    expect(Math.abs(rig.dome.position.y - before.dome)).toBeLessThan(0.03);
    expect([...rig.items].filter(([, i]) => i.visible).map(([n]) => n)).toEqual(['oxygen']);
    run(WORK_SEC + 1);
    expect(rig.clamp).toBeLessThan(0.05);
  });

  it('resets when the event is withdrawn or the bench is destroyed', () => {
    const { rig, b, signals, run } = bench(level);
    signals.work = 'weapon';
    signals.workAge = 0;
    run(1.5);
    signals.work = null;
    run(1.5);
    expect(rig.clamp + rig.press + rig.reach).toBeLessThan(0.05);
    signals.work = 'weapon';
    signals.workAge = 0;
    b.hp = 0;
    run(1.5);
    expect(rig.clamp + rig.press + rig.reach).toBeLessThan(0.05);
  });
});

const GEAR: PlayerGear = {
  hookLevel: 1, oxygenLevel: 1, weaponLevel: 1, securePodSlots: 1, boatLevel: 1, durability: 60, maxDurability: 100
};

describe('raft events', () => {
  function world() {
    const snap = {
      roomCode: 'AAAA', youPlayerId: 'p1', serverTimeMs: 1000, mode: 'SHELTER',
      members: [{ playerId: 'p1', online: true, mode: 'SHELTER' }, { playerId: 'p2', online: true, mode: 'SHELTER' }],
      shelter: { totalRaidsCompleted: 7, buildings: [] }, selfGear: { ...GEAR }
    } as unknown as AuthoritativeWorldSnapshot;
    const events = new RaftEvents();
    const tick = (change?: (s: AuthoritativeWorldSnapshot) => void, ms = 100) => {
      snap.serverTimeMs += ms;
      change?.(snap);
      events.observe(snap, ms / 1000);
    };
    return { snap, events, tick };
  }

  it('takes the first snapshot as the starting point, so nothing old is replayed', () => {
    const { events, tick } = world();
    tick();
    tick();
    expect(events.homeAge).toBe(Infinity);
    expect(events.work).toBeNull();
  });

  it('pulses once for a safe return of a teammate or of oneself', () => {
    const { events, tick } = world();
    tick((s) => { s.members[1].mode = 'SEA_RAID'; });
    expect(events.away).toBe(1);
    tick((s) => { s.members[1].mode = 'SHELTER'; s.shelter.totalRaidsCompleted++; });
    expect(events.away).toBe(0);
    expect(events.homeAge).toBe(0);
    tick();
    expect(events.homeAge).toBeCloseTo(0.1);
  });

  it('waits behind the raid report of the returning player, then plays once', () => {
    const { events, tick } = world();
    tick();
    tick((s) => { s.shelter.totalRaidsCompleted++; });
    events.covered = true;
    for (let i = 0; i < 80; i++) tick();
    expect(events.homeAge).toBeLessThan(0.2);
    events.covered = false;
    for (let i = 0; i < 80; i++) tick();
    expect(events.homeAge).toBeGreaterThan(HOME_PULSE_SEC);
    events.covered = true;
    tick();
    expect(events.homeAge).toBeGreaterThan(HOME_PULSE_SEC);
  });

  it('lets the bench wait behind its own panel, plays the last job once, and never holds a running one', () => {
    const { events, snap, tick } = world();
    tick();
    events.workCovered = true;
    tick((s) => { s.selfGear.durability += 20; });
    for (let i = 0; i < 50; i++) tick();
    tick((s) => { s.selfGear.weaponLevel = 2; });
    for (let i = 0; i < 50; i++) tick();
    expect(snap.selfGear.weaponLevel).toBe(2);
    expect(events.work).toBe('weapon');
    expect(events.workAge).toBeLessThan(0.2);
    events.workCovered = false;
    for (let i = 0; i < 10; i++) tick();
    expect(events.workAge).toBeGreaterThan(0.9);
    expect(events.workWaiting).toBe(false);
    events.workCovered = true;
    for (let i = 0; i < 30; i++) tick();
    expect(events.workAge).toBeGreaterThan(WORK_SEC);
  });

  it('stays quiet for an emergency evacuation, a lost raid, an offline crew member, a reconnect and another room', () => {
    const { events, tick } = world();
    tick((s) => { s.members[1].mode = 'SEA_RAID'; });
    tick((s) => { s.members[1].mode = 'SHELTER'; });
    expect(events.homeAge).toBe(Infinity);
    tick((s) => { s.members[1].mode = 'SEA_RAID'; s.members[1].online = false; });
    expect(events.away).toBe(0);
    tick((s) => { s.shelter.totalRaidsCompleted++; }, 60_000);
    expect(events.homeAge).toBe(Infinity);
    tick((s) => { s.roomCode = 'BBBB'; s.shelter.totalRaidsCompleted = 90; s.selfGear.weaponLevel = 3; });
    expect(events.homeAge).toBe(Infinity);
    expect(events.work).toBeNull();
  });

  it('reads repairs and upgrades, but not a camp upgrade, wear or a change made at sea', () => {
    const step = (change: Partial<PlayerGear>) => gearWorkBetween(GEAR, { ...GEAR, ...change });
    expect(step({ durability: 100 })).toBe('repair');
    expect(step({ weaponLevel: 2 })).toBe('weapon');
    expect(step({ hookLevel: 2 })).toBe('hook');
    expect(step({ oxygenLevel: 2 })).toBe('oxygen');
    expect(step({ securePodSlots: 2 })).toBe('securePod');
    expect(step({ boatLevel: 2 })).toBe('boat');
    expect(step({ durability: 85, maxDurability: 125 })).toBeNull();
    expect(step({ durability: 20 })).toBeNull();
    const { events, tick } = world();
    tick((s) => { s.mode = 'SEA_RAID'; });
    tick((s) => { s.mode = 'SHELTER'; s.selfGear.durability = 90; });
    expect(events.work).toBeNull();
  });

  it('notices a server that edits the same gear object in place, as the offline game does', () => {
    const { events, tick } = world();
    tick();
    tick((s) => { s.selfGear.durability += 30; });
    expect(events.work).toBe('repair');
    expect(events.workAge).toBe(0);
  });

  it('plays the work on the best bench, and on the nearest of equal ones until it is over', () => {
    const { events, tick } = world();
    const at = (uid: string, level: number, gx: number, extra = {}) =>
      ({ uid, kind: 'gear_bench', level, gx, gz: 0, hp: 100, maxHp: 100, ...extra }) as PlacedBuilding;
    tick();
    tick((s) => { s.selfGear.weaponLevel = 2; });
    const list = [at('low', 1, 0), at('a', 2, -4), at('b', 2, 4), at('broken', 3, 0, { hp: 0 }), at('raising', 3, 1, { constructionSec: 4 })];
    expect(events.benchFor(list, { x: 9, z: 0 })).toBe('b');
    tick();
    expect(events.benchFor(list, { x: -9, z: 0 })).toBe('b');
    expect(events.benchFor([at('a', 2, -4)], { x: -9, z: 0 })).toBe('a');
    expect(events.benchFor([], { x: 0, z: 0 })).toBeNull();
  });
});

describe('raft events against the real server', () => {
  /** Two crew members in one room; `home` watches through the snapshots the server really sends. */
  function crew() {
    let now = 1_700_000_000_000;
    const core = new AuthoritativeServerCore({ store: new MemorySaveStore(), nowMsFn: () => now });
    const hello = { type: 'HELLO', protocolVersion: PROTOCOL_VERSION, avatar: 'orange_diver' } as const;
    const homeId = core.handleRawPacket(null, { ...hello, authToken: 'token-home', playerName: 'home', createRoom: true })!;
    const roomCode = core.getSession(homeId)!.roomCode;
    const seaId = core.handleRawPacket(null, { ...hello, authToken: 'token-sea', playerName: 'sea', roomCode })!;
    expect(core.getRoomSave(roomCode)).toBeDefined();
    expect(core.getSession(seaId)?.roomCode).toBe(roomCode);
    const shelter = core.getRoomSave(roomCode)!.shelter;
    shelter.tutorial.completed = true;
    const events = new RaftEvents();
    const watch = (steps = 1) => {
      for (let i = 0; i < steps; i++) {
        now += 50;
        core.stepTick(0.05);
        events.observe(core.buildSnapshotForPlayer(core.getSession(homeId)!)!, 0.05);
      }
    };
    const raid = (action: 'START_RAID' | 'EMERGENCY_EVAC') =>
      core.handleRawPacket(seaId, { type: 'RAID_ACTION', protocolVersion: PROTOCOL_VERSION, action, withBots: false });
    let seq = 10;
    const extract = () => {
      const input: ClientInputState = { seq: ++seq, moveX: 0, moveZ: 0, diveDelta: 0, sprint: false, extractHold: true };
      core.handleRawPacket(seaId, { type: 'INPUT_FRAME', protocolVersion: PROTOCOL_VERSION, input });
    };
    const me = () => {
      const s = core.getSession(seaId)!;
      const p = core.getActiveRaid(s.activeRaidId!)!;
      return { sim: p.snapshot.players.find((x) => x.playerId === s.playerId)!, raid: p.snapshot };
    };
    return { core, homeId, seaId, shelter, events, watch, raid, extract, me, pass: (ms: number) => { now += ms; } };
  }

  it('sees a teammate leave, come home safely, and pulses exactly once', () => {
    const { core, seaId, shelter, events, watch, raid, extract, me } = crew();
    watch(3);
    expect(events.away).toBe(0);
    raid('START_RAID');
    watch(3);
    expect(events.away).toBe(1);
    const { sim, raid: sea } = me();
    const port = sea.beacons.find((b) => b.teamId === sim.teamId)!;
    Object.assign(sim, { x: port.x, y: 0, z: port.z, boatX: port.x, boatZ: port.z, inWater: false, aboardBoat: true });
    for (let i = 0; i < 100 && core.getSession(seaId)!.mode !== 'SHELTER'; i++) { extract(); watch(); }
    expect(core.getSession(seaId)!.mode).toBe('SHELTER');
    expect(shelter.totalRaidsCompleted).toBe(1);
    expect(events.away).toBe(0);
    expect(events.homeAge).toBeLessThan(0.2);
    watch(100);
    expect(events.homeAge).toBeGreaterThan(HOME_PULSE_SEC);
  });

  it('does not celebrate an emergency evacuation', () => {
    const { events, watch, raid } = crew();
    raid('START_RAID');
    watch(3);
    expect(events.away).toBe(1);
    raid('EMERGENCY_EVAC');
    watch(3);
    expect(events.away).toBe(0);
    expect(events.homeAge).toBe(Infinity);
  });

  it('plays a real repair, ignores a refused one, and is not fooled by a camp upgrade', () => {
    const { core, homeId, shelter, events, watch, pass } = crew();
    const gear = core.getSession(homeId)!.profile.gear;
    const send = () => { pass(1000); core.handleRawPacket(homeId, { type: 'CRAFT_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'REPAIR_GEAR' }); };
    gear.durability = 20;
    shelter.storage = [];
    watch(2);
    send();
    watch();
    expect(events.work).toBeNull();
    shelter.storage = [{ itemId: 'driftwood', qty: 5 }, { itemId: 'scrap_alloy', qty: 5 }];
    send();
    watch();
    expect(gear.durability).toBeGreaterThan(20);
    expect(events.work).toBe('repair');
    expect(events.workAge).toBe(0);
    events.reset();
    watch(2);
    const old = gear.maxDurability;
    gear.maxDurability = maxDurabilityForCamp(3);
    gear.durability += gear.maxDurability - old;
    watch();
    expect(gear.maxDurability).toBeGreaterThan(old);
    expect(events.work).toBeNull();
  });
});

describe('shipped files', () => {
  it.each(LEVELS.flatMap((l) => [[`respawn_beacon_lv${l}`, 6500, 3.2, 95], [`gear_bench_lv${l}`, 7800, 2.3, 130]] as const))(
    '%s stays inside its tile, its triangle budget and one light-free material set', (name, tris, tall, kb) => {
      const g = readGltf(`${name}.glb`);
      const root = shipped(`${name}.glb`);
      root.updateMatrixWorld(true);
      let count = 0;
      const box = new THREE.Box3();
      g.nodes.forEach((n) => {
        if (n.mesh === undefined) return;
        const o = root.getObjectByName(n.name!)!;
        for (const p of g.meshes[n.mesh].primitives) {
          count += g.accessors[p.indices].count / 3;
          const a = g.accessors[p.attributes.POSITION];
          box.union(new THREE.Box3(new THREE.Vector3().fromArray(a.min!), new THREE.Vector3().fromArray(a.max!)).applyMatrix4(o.matrixWorld));
        }
      });
      expect(count).toBeLessThanOrEqual(tris);
      expect(fs.statSync(path.join(MODELS, `${name}.glb`)).size / 1024).toBeLessThan(kb);
      for (const v of [box.min.x, box.min.z, box.max.x, box.max.z]) expect(Math.abs(v)).toBeLessThan(1.05);
      expect(box.min.y).toBeGreaterThan(-0.01);
      expect(box.max.y).toBeLessThan(tall + 1.05);
      expect(g.materials.every((m) => /^(Sea_enamel|Sea_copper|Sea_fittings|Sea_skin|mat_glass_oxygen|mat_glow_(yellow|cyan)|mat_beam)$/.test(m.name))).toBe(true);
    });
});
