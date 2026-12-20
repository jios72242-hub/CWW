import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CameraFocus, CAMERA_FOCUS_ZOOM } from '../src/client/render/cameraFocus.ts';
import { HIT_KNOCK_SEC, HitFlashMaterials, HitReactState, type HitReactSample } from '../src/client/render/hitReact.ts';
import { CombatEventTracker } from '../src/client/net/combatEvents.ts';
import { MusicLayerMixer, emptyMood, musicMoodFromSnapshot } from '../src/client/audio/musicLayers.ts';
import { SFX_MAX_DIST, VoiceLimiter, spatialMix } from '../src/client/audio/sfxMath.ts';
import { edgePlacement } from '../src/client/ui/offscreenIndicators.ts';
import { QuickChatBubbleTracker } from '../src/client/ui/quickChat.ts';
import { PILL_MIN_VISIBLE_MS, PILL_OK_HOLD_MS, PILL_SHOW_DELAY_MS, ReconnectPillModel } from '../src/client/ui/netStatus.ts';
import type { TransportStatus } from '../src/client/net/transport.ts';
import { QUICK_CHAT_COOLDOWN_MS, QUICK_CHAT_PHRASES, QUICK_CHAT_TTL_SEC } from '../src/shared/config/quickChat.ts';
import { getWallSpec } from '../src/shared/config/walls.ts';
import { PROTOCOL_VERSION, parseClientMessage, type ServerMessage } from '../src/shared/protocol/messages.ts';
import { applyShelterHot, splitShelterForWire, type ShelterHotWire } from '../src/shared/protocol/snapshotWire.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import { collectBaseAlerts, findPowerOutages, nextAlertTarget } from '../src/shared/sim/baseAlerts.ts';
import {
  listWallBatchGroups,
  planTileBatchReinforce,
  planWallBatchUpgrade,
  reinforceTilesBatch,
  upgradeWallsBatch
} from '../src/shared/sim/shelterOps.ts';
import { describeUtilityReach, planUtilityReach } from '../src/shared/sim/utilityReach.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import type {
  AuthoritativeWorldSnapshot,
  BuildingKind,
  PlacedBuilding,
  RaftWallState,
  ShelterState
} from '../src/shared/types.ts';

// --------------------------------------------------------------------------------------------
// Fixtures
// --------------------------------------------------------------------------------------------

function building(uid: string, kind: BuildingKind, gx: number, gz: number, over: Partial<PlacedBuilding> = {}): PlacedBuilding {
  return { uid, kind, gx, gz, level: 1, rotation: 0, progressSec: 0, readyQty: 0, hp: 100, maxHp: 100, ...over };
}

function wall(uid: string, gx: number, level: 1 | 2 | 3, hp = 100): RaftWallState {
  return { uid, kind: 'scrap_seawall', gx, gz: -3, side: 'N', level, hp, maxHp: 100 };
}

function bareShelter(): ShelterState {
  const sh = createInitialShelterState('QOLTST', false);
  sh.buildings = [];
  sh.links = [];
  sh.walls = [];
  sh.power.fires = [];
  for (const t of sh.tiles) {
    t.hp = t.maxHp;
  }
  return sh;
}

function stock(sh: ShelterState, qty: number): void {
  const ids = new Set<string>();
  for (const w of ['scrap_seawall'] as const) {
    for (const lv of [2, 3] as const) for (const c of getWallSpec(w, lv).upgradeCosts) ids.add(c.itemId);
  }
  sh.storage = [...ids].map((itemId) => ({ itemId: itemId as never, qty }));
}

// --------------------------------------------------------------------------------------------
// A · Base operations
// --------------------------------------------------------------------------------------------

describe('A1 · base alerts', () => {
  it('reports fire, outage, stalled and damaged pieces with stable keys and focus points', () => {
    const sh = bareShelter();
    sh.buildings.push(
      building('gen', 'pedal_generator', 0, 0, { hp: 0 }),
      building('tur', 'defense_turret', 2, 0),
      building('pur', 'water_purifier', -2, 0, { frozenSec: 12 }),
      building('farm', 'fish_farm', 0, 2, { hp: 30 })
    );
    sh.links!.push({ id: 'l1', kind: 'power', fromUid: 'gen', toUid: 'tur' });
    sh.power.fires.push({ uid: 'tur', ageSec: 1 });
    const a = collectBaseAlerts(sh);
    expect(a.byKind.fire.map((t) => t.uid)).toEqual(['tur']);
    expect(a.byKind.outage.map((t) => t.uid)).toEqual(['tur']);
    expect(a.byKind.stalled.map((t) => t.uid)).toEqual(['pur']);
    expect(a.byKind.damaged.some((t) => t.uid === 'farm')).toBe(true);
    for (const t of a.byKind.fire) {
      expect(t.key).toBe('b:tur');
      expect(Number.isFinite(t.x) && Number.isFinite(t.z)).toBe(true);
    }
    expect(findPowerOutages(sh).map((b) => b.uid)).toEqual(['tur']);
  });

  it('never flags a consumer that was simply never wired', () => {
    const sh = bareShelter();
    sh.buildings.push(building('tur', 'defense_turret', 2, 0));
    expect(collectBaseAlerts(sh).byKind.outage).toHaveLength(0);
    expect(collectBaseAlerts(sh).total).toBe(0);
  });

  it('cycles targets and survives the list changing underneath', () => {
    const sh = bareShelter();
    sh.walls!.push(wall('w1', 0, 1, 20), wall('w2', 1, 1, 40));
    const list = collectBaseAlerts(sh).byKind.damaged;
    expect(list.map((t) => t.key)).toEqual(['w:w1', 'w:w2']);
    expect(list[0].wallKind).toBe('scrap_seawall');
    expect(nextAlertTarget(list, null)?.index).toBe(0);
    expect(nextAlertTarget(list, 'w:w1')?.target.key).toBe('w:w2');
    expect(nextAlertTarget(list, 'w:w2')?.target.key).toBe('w:w1');
    expect(nextAlertTarget(list, 'w:gone')?.index).toBe(0);
    expect(nextAlertTarget([], 'w:w1')).toBeNull();
  });

  it('changes its signature only when something the HUD shows changes', () => {
    const sh = bareShelter();
    sh.walls!.push(wall('w1', 0, 1, 20));
    const s1 = collectBaseAlerts(sh).sig;
    sh.walls![0].hp = 21;
    expect(collectBaseAlerts(sh).sig).toBe(s1);
    sh.walls![0].hp = 55;
    expect(collectBaseAlerts(sh).sig).not.toBe(s1);
  });
});

describe('A2 · batch wall / deck upgrades', () => {
  it('plans most-damaged first and only spends what storage can fund', () => {
    const sh = bareShelter();
    sh.walls!.push(wall('a', 0, 1, 90), wall('b', 1, 1, 10), wall('c', 2, 2, 50), wall('d', 3, 1, 50));
    const cost = getWallSpec('scrap_seawall', 2).upgradeCosts;
    sh.storage = cost.map((c) => ({ itemId: c.itemId, qty: c.qty * 2 }));
    const plan = planWallBatchUpgrade(sh, 'scrap_seawall', 1);
    expect(plan.targets.map((w) => w.uid)).toEqual(['b', 'd', 'a']);
    expect(plan.total).toBe(3);
    expect(plan.affordable).toBe(2);

    const r = upgradeWallsBatch(sh, 'scrap_seawall', 1);
    expect(r).toMatchObject({ ok: true, upgraded: 2, skipped: 1 });
    expect(sh.walls!.find((w) => w.uid === 'b')!.level).toBe(2);
    expect(sh.walls!.find((w) => w.uid === 'd')!.level).toBe(2);
    expect(sh.walls!.find((w) => w.uid === 'a')!.level).toBe(1);
    for (const c of cost) {
      expect(sh.storage.find((s) => s.itemId === c.itemId)?.qty ?? 0).toBe(0);
    }
  });

  it('groups by kind and level, and reports a clear reason when nothing qualifies', () => {
    const sh = bareShelter();
    sh.walls!.push(wall('a', 0, 1), wall('c', 2, 2), wall('e', 4, 3));
    expect(listWallBatchGroups(sh).map((g) => `${g.kind}@${g.fromLevel}`)).toEqual([
      'scrap_seawall@1',
      'scrap_seawall@2'
    ]);
    sh.storage = [];
    const r = upgradeWallsBatch(sh, 'scrap_seawall', 1);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('材料不足');
    expect(upgradeWallsBatch(sh, 'barrel_wall', 1).reason).toContain('没有');
  });

  it('reinforces deck tiles of one tier in a single pass', () => {
    const sh = bareShelter();
    stock(sh, 0);
    sh.storage = [];
    const plan = planTileBatchReinforce(sh, 1);
    expect(plan.total).toBe(sh.tiles.filter((t) => t.tier === 1).length);
    expect(plan.affordable).toBe(0);
    expect(reinforceTilesBatch(sh, 1).ok).toBe(false);
  });

  it('accepts the batch actions over the wire', () => {
    const upgrade = parseClientMessage({
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'UPGRADE_WALLS_BATCH',
      wallKind: 'scrap_seawall',
      fromLevel: 2
    });
    expect(upgrade.ok).toBe(true);
    const reinforce = parseClientMessage({
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'REINFORCE_TILES_BATCH',
      fromLevel: 1
    });
    expect(reinforce.ok).toBe(true);
  });
});

describe('A3 · water / power reach preview', () => {
  it('finds nearby sources for a consumer and marks full ports', () => {
    const sh = bareShelter();
    sh.buildings.push(
      building('gen', 'pedal_generator', 0, 0),
      building('pur', 'water_purifier', 2, 0),
      building('far', 'pedal_generator', 40, 40)
    );
    const plan = planUtilityReach(sh, 'crop_planter', 0, 2);
    const power = plan.links.filter((l) => l.kind === 'power');
    const water = plan.links.filter((l) => l.kind === 'water');
    expect(power[0].uid).toBe('gen');
    expect(power[0].direction).toBe('in');
    expect(water.map((l) => l.uid)).toEqual(['pur']);
    expect(plan.power).toBeGreaterThanOrEqual(1);
    expect(plan.water).toBe(1);
    expect(describeUtilityReach('crop_planter', plan)).toMatch(/⚡ 可接电源 \d+ · 💧 可接水源 1/);

    // Fill the generator's port: it is still drawn, but as "full".
    for (let i = 0; i < 4; i++) {
      sh.buildings.push(building(`c${i}`, 'defense_turret', -4 - i, 0));
      sh.links!.push({ id: `p${i}`, kind: 'power', fromUid: 'gen', toUid: `c${i}` });
    }
    const full = planUtilityReach(sh, 'crop_planter', 0, 2).links.find((l) => l.uid === 'gen');
    expect(full?.full).toBe(true);
  });

  it('lists existing cables that follow a relocated building', () => {
    const sh = bareShelter();
    sh.buildings.push(building('gen', 'pedal_generator', 0, 0), building('tur', 'defense_turret', 2, 0));
    sh.links!.push({ id: 'l1', kind: 'power', fromUid: 'gen', toUid: 'tur' });
    const plan = planUtilityReach(sh, 'defense_turret', 4, 0, { ignoreUid: 'tur' });
    const gen = plan.links.find((l) => l.uid === 'gen');
    expect(gen?.existing).toBe(true);
    expect(describeUtilityReach('defense_turret', plan, true)).toContain('随迁');
  });

  it('stays silent for buildings without utility ports', () => {
    const sh = bareShelter();
    const plan = planUtilityReach(sh, 'scrap_barricade' as BuildingKind, 0, 0);
    expect(plan.links).toHaveLength(0);
  });
});

// --------------------------------------------------------------------------------------------
// B · Combat feedback & music
// --------------------------------------------------------------------------------------------

function shelterSnap(over: {
  fish?: Array<{ uid: string; hp: number; maxHp: number; x: number; z: number }>;
  shots?: Array<Record<string, unknown>>;
  kills?: number;
  weather?: string;
}): AuthoritativeWorldSnapshot {
  return {
    mode: 'SHELTER',
    selfPos: { x: 0, y: 0, z: 0, vx: 0, vz: 0, facingAngle: 0 },
    shelter: {
      weatherPhase: over.weather ?? 'CALM',
      defense: { fish: over.fish ?? [], shots: over.shots ?? [], kills: over.kills ?? 0 }
    },
    members: []
  } as unknown as AuthoritativeWorldSnapshot;
}

describe('B1 · combat events from snapshot diffs', () => {
  it('primes on the first snapshot, then reports volleys, hits and kills', () => {
    const t = new CombatEventTracker();
    const fish = { uid: 'f1', hp: 100, maxHp: 200, x: 5, z: 5 };
    expect(t.ingest(shelterSnap({ fish: [fish], shots: [{ id: 1, fromUid: 'b1', fromX: 0, fromZ: 0 }] }))).toHaveLength(0);

    const ev = [
      ...t.ingest(
        shelterSnap({
          fish: [{ ...fish, hp: 70 }],
          shots: [
            { id: 1, fromUid: 'b1', fromX: 0, fromZ: 0 },
            { id: 2, fromUid: 'b2', level: 3, fromX: 2, fromZ: 1, targetUid: 'f1' },
            { id: 3, fromX: 0, fromZ: 0 },
            { id: 4, hostile: true, fromX: 9, fromZ: 9 }
          ]
        })
      )
    ];
    expect(ev.filter((e) => e.type === 'turret_fire')).toEqual([{ type: 'turret_fire', x: 2, z: 1, level: 3 }]);
    const hit = ev.find((e) => e.type === 'hit')!;
    expect(hit).toMatchObject({ targetKey: 'fish:f1', fromX: 2, fromZ: 1, amount: 30 });

    const kill = [...t.ingest(shelterSnap({ fish: [], kills: 1 }))];
    expect(kill).toEqual([expect.objectContaining({ type: 'kill', targetKey: 'fish:f1', big: true })]);
  });

  it('does not invent kills for fish that simply left, nor re-emit for the same snapshot', () => {
    const t = new CombatEventTracker();
    const s0 = shelterSnap({ fish: [{ uid: 'f1', hp: 50, maxHp: 50, x: 0, z: 0 }] });
    t.ingest(s0);
    expect(t.ingest(s0)).toHaveLength(0);
    expect(t.ingest(shelterSnap({ fish: [], kills: 0 }))).toHaveLength(0);
  });
});

describe('B1 · hit reactions', () => {
  it('flashes, shoves away from the shooter and settles back to rest', () => {
    const r = new HitReactState();
    const s: HitReactSample = { flash: 0, offX: 0, offZ: 0, punch: 0 };
    r.hit('fish:a', 10, 0, 0, 0, 1);
    r.step(0.03);
    expect(r.sample('fish:a', s)).toBe(true);
    expect(s.flash).toBeGreaterThan(0.5);
    expect(s.offX).toBeGreaterThan(0);
    expect(Math.abs(s.offZ)).toBeLessThan(1e-6);
    // step() clamps each frame to 0.1 s, so a hitch cannot skip the whole reaction.
    for (let t = 0; t < HIT_KNOCK_SEC; t += 0.05) r.step(0.05);
    expect(r.sample('fish:a', s)).toBe(false);
    expect(s).toEqual({ flash: 0, offX: 0, offZ: 0, punch: 0 });
    expect(r.activeCount).toBe(0);
  });

  it('swaps to one shared white material and restores the originals', () => {
    const flash = new HitFlashMaterials();
    const root = new THREE.Group();
    const own = new THREE.MeshStandardMaterial();
    const label = new THREE.MeshBasicMaterial();
    const body = new THREE.Mesh(new THREE.BoxGeometry(), own);
    const tag = new THREE.Mesh(new THREE.BoxGeometry(), label);
    tag.userData.noHitFlash = true;
    root.add(body, tag);
    flash.set(root, true);
    expect(body.material).toBe(flash.material);
    expect(tag.material).toBe(label);
    flash.set(root, false);
    expect(body.material).toBe(own);

    const scene = new THREE.Scene();
    scene.add(root);
    flash.set(root, true);
    root.removeFromParent();
    flash.sweepDetached();
    expect(body.material).toBe(own);
    expect(flash.material.userData.sharedMat).toBe(true);
  });
});

describe('B2 · spatial SFX helpers', () => {
  it('fades with distance, pans by side and drops far sounds', () => {
    const near = spatialMix(0, 0, 0, 0)!;
    const right = spatialMix(10, 0, 0, 0)!;
    const left = spatialMix(-10, 0, 0, 0)!;
    expect(near.gain).toBeGreaterThan(right.gain);
    expect(right.pan).toBeGreaterThan(0);
    expect(left.pan).toBeLessThan(0);
    expect(spatialMix(SFX_MAX_DIST + 5, 0, 0, 0)).toBeNull();
  });

  it('limits voices per category inside the window', () => {
    const v = new VoiceLimiter(2, 100);
    expect(v.allow('turret', 0)).toBe(true);
    expect(v.allow('turret', 10)).toBe(true);
    expect(v.allow('turret', 20)).toBe(false);
    expect(v.allow('hit', 20)).toBe(true);
    expect(v.allow('turret', 130)).toBe(true);
  });
});

describe('B3 · dynamic music layers', () => {
  it('derives siege and storm moods from the shelter', () => {
    const calm = musicMoodFromSnapshot(shelterSnap({}));
    expect(calm).toEqual(emptyMood());
    const siege = musicMoodFromSnapshot(
      shelterSnap({ weather: 'STORM_ACTIVE', fish: [{ uid: 'f', hp: 1, maxHp: 1, x: 0, z: 0 }] })
    );
    expect(siege.siege).toBeGreaterThan(0.4);
    expect(siege.storm).toBeGreaterThan(0.8);
    expect(musicMoodFromSnapshot(null)).toEqual(emptyMood());
  });

  it('crossfades over ~1.2 s, ducks the melody and fires one stinger per rise', () => {
    const m = new MusicLayerMixer();
    const want = { storm: 0, siege: 1, naval: 0 };
    expect(m.step(want, 0.1)).toBe('siege');
    expect(m.step(want, 0.1)).toBeNull();
    for (let i = 0; i < 12; i++) m.step(want, 0.1);
    expect(m.levels.siege).toBe(1);
    expect(m.melodyDuck()).toBeCloseTo(0.55, 5);
    m.step(emptyMood(), 0.6);
    expect(m.levels.siege).toBeCloseTo(0.5, 5);
  });
});

// --------------------------------------------------------------------------------------------
// A1 camera · C · Multiplayer readability
// --------------------------------------------------------------------------------------------

describe('A1 · camera focus blend', () => {
  it('glides to the alert, pulses once it arrives and hands back control', () => {
    const f = new CameraFocus();
    const follow = { x: 0, y: 0, z: 0 };
    const out = { x: 0, y: 0, z: 0 };
    f.focusOn(10, -6, 0xff0000);
    expect(f.active).toBe(true);
    let pulses = 0;
    // 1 s: the arrival pulse only (the next one is due ~1.15 s later).
    for (let i = 0; i < 60; i++) {
      f.apply(follow, 1 / 60, out);
      if (f.consumePulse(1 / 60)) pulses++;
    }
    expect(f.weight).toBe(1);
    expect(f.zoomMul).toBeCloseTo(CAMERA_FOCUS_ZOOM, 5);
    expect(out.x).toBeCloseTo(10, 0);
    expect(out.z).toBeCloseTo(-6, 0);
    expect(pulses).toBe(1);
    f.release();
    for (let i = 0; i < 40; i++) f.apply(follow, 1 / 60, out);
    expect(f.weight).toBe(0);
    expect(out).toEqual({ x: 0, y: 0, z: 0 });
  });
});

describe('C1 · edge arrows', () => {
  const insets = { top: 60, right: 30, bottom: 120, left: 30 };
  it('keeps on-screen targets in place', () => {
    const p = edgePlacement({ x: 0, y: 0, behind: false }, 800, 600, insets);
    expect(p).toMatchObject({ onScreen: true, x: 400, y: 300 });
  });

  it('clamps off-screen targets to the inset edge and points at them', () => {
    const right = edgePlacement({ x: 3, y: 0, behind: false }, 800, 600, insets);
    expect(right.onScreen).toBe(false);
    expect(right.x).toBeCloseTo(770, 5);
    expect(right.angle).toBeCloseTo(0, 5);
    const up = edgePlacement({ x: 0, y: 4, behind: false }, 800, 600, insets);
    expect(up.y).toBeCloseTo(60, 5);
    expect(up.angle).toBeCloseTo(-Math.PI / 2, 5);
  });

  it('treats targets behind the camera as off-screen even if they project inside', () => {
    const p = edgePlacement({ x: 0.1, y: -0.2, behind: true }, 800, 600, insets);
    expect(p.onScreen).toBe(false);
    expect(p.y).toBeGreaterThan(300);
  });
});

describe('C2 · quick chat', () => {
  function boot() {
    let now = 1_700_000_000_000;
    const sent: Array<{ pid: string; msg: ServerMessage }> = [];
    const core = new AuthoritativeServerCore({
      store: new MemorySaveStore(),
      sender: (pid, msg) => sent.push({ pid, msg }),
      nowMsFn: () => now
    });
    const a = core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: 'qc-a',
      playerName: '甲',
      avatar: 'orange_diver',
      createRoom: true
    })!;
    const room = core.getSession(a)!.roomCode;
    const b = core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: 'qc-b',
      playerName: '乙',
      avatar: 'cyan_ranger',
      roomCode: room
    })!;
    return { core, sent, a, b, advance: (ms: number) => (now += ms) };
  }

  const latestMembers = (sent: Array<{ pid: string; msg: ServerMessage }>, pid: string) => {
    for (let i = sent.length - 1; i >= 0; i--) {
      const m = sent[i];
      if (m.pid === pid && m.msg.type === 'WORLD_SNAPSHOT') return m.msg.snapshot.members;
    }
    return [];
  };

  it('only accepts whitelisted phrase ids', () => {
    expect(parseClientMessage({ type: 'QUICK_CHAT', protocolVersion: PROTOCOL_VERSION, phraseId: 'ok' }).ok).toBe(true);
    expect(parseClientMessage({ type: 'QUICK_CHAT', protocolVersion: PROTOCOL_VERSION, phraseId: '<b>hi</b>' }).ok).toBe(false);
    expect(new Set(QUICK_CHAT_PHRASES.map((p) => p.id)).size).toBe(QUICK_CHAT_PHRASES.length);
    expect(QUICK_CHAT_PHRASES.filter((p) => !p.emote).length).toBe(8);
  });

  it('relays a phrase to teammates, rate-limits spam and expires the bubble', () => {
    const { core, sent, a, b, advance } = boot();
    core.handleRawPacket(a, { type: 'QUICK_CHAT', protocolVersion: PROTOCOL_VERSION, phraseId: 'danger' });
    let speaker = latestMembers(sent, b).find((m) => m.playerId === a)!;
    expect(speaker.quickChat).toMatchObject({ phraseId: 'danger', seq: 1 });

    advance(QUICK_CHAT_COOLDOWN_MS / 2);
    core.handleRawPacket(a, { type: 'QUICK_CHAT', protocolVersion: PROTOCOL_VERSION, phraseId: 'ok' });
    speaker = latestMembers(sent, b).find((m) => m.playerId === a)!;
    expect(speaker.quickChat?.seq).toBe(1);

    advance(QUICK_CHAT_COOLDOWN_MS);
    core.handleRawPacket(a, { type: 'QUICK_CHAT', protocolVersion: PROTOCOL_VERSION, phraseId: 'ok' });
    speaker = latestMembers(sent, b).find((m) => m.playerId === a)!;
    expect(speaker.quickChat).toMatchObject({ phraseId: 'ok', seq: 2 });

    advance(QUICK_CHAT_TTL_SEC * 1000 + 50);
    core.stepTick();
    const snap = core.buildSnapshotForPlayer(core.getSession(b)!)!;
    expect(snap.members.find((m) => m.playerId === a)!.quickChat).toBeUndefined();
  });

  it('turns seq bumps into one bubble each, skipping stale or unknown phrases', () => {
    const t = new QuickChatBubbleTracker();
    const member = (seq: number, phraseId = 'ok', ageSec = 0) =>
      ({ playerId: 'p1', quickChat: { phraseId, seq, ageSec } }) as never;
    expect(t.ingest([member(1)])).toHaveLength(1);
    expect(t.ingest([member(1)])).toHaveLength(0);
    expect(t.ingest([member(2, 'nope')])).toHaveLength(0);
    expect(t.ingest([member(3, 'ok', QUICK_CHAT_TTL_SEC)])).toHaveLength(0);
    expect([...t.ingest([member(4, 'emo_laugh', 1.2)])]).toEqual([{ playerId: 'p1', phraseId: 'emo_laugh', ageSec: 1.2 }]);
  });
});

describe('C3 · reconnect pill', () => {
  const st = (over: Partial<TransportStatus>): TransportStatus => ({
    state: 'online',
    attempt: 0,
    nextRetryAtMs: null,
    queued: 0,
    everConnected: true,
    ...over
  });

  it('ignores blips shorter than the show delay', () => {
    const m = new ReconnectPillModel();
    m.setStatus(st({}), 0);
    m.setStatus(st({ state: 'reconnecting', attempt: 1, nextRetryAtMs: 600 }), 100);
    expect(m.getView(100 + PILL_SHOW_DELAY_MS - 50).visible).toBe(false);
    m.setStatus(st({}), 100 + PILL_SHOW_DELAY_MS - 20);
    expect(m.getView(100 + PILL_SHOW_DELAY_MS + 10).visible).toBe(false);
  });

  it('shows attempt, countdown and queue, then holds the recovered state', () => {
    const m = new ReconnectPillModel();
    m.setStatus(st({ state: 'reconnecting', attempt: 2, nextRetryAtMs: 2000, queued: 3 }), 0);
    const v = m.getView(1000);
    expect(v.visible).toBe(true);
    expect(v.tone).toBe('warn');
    expect(v.text).toContain('第 2 次');
    expect(v.text).toContain('1.0s');
    expect(v.text).toContain('3 个操作');
    m.setStatus(st({}), 1100);
    expect(m.getView(1200)).toMatchObject({ visible: true, tone: 'ok' });
    // Shown at 1000: min visible is satisfied, the ok hold decides.
    expect(m.getView(1100 + PILL_OK_HOLD_MS - 10).visible).toBe(true);
    expect(m.getView(1100 + Math.max(PILL_OK_HOLD_MS, PILL_MIN_VISIBLE_MS) + 10).visible).toBe(false);
  });

  it('never shows during the very first connect or after leaving', () => {
    const m = new ReconnectPillModel();
    m.setStatus(st({ state: 'connecting', everConnected: false }), 0);
    expect(m.getView(5000).visible).toBe(false);
    m.setStatus(st({ state: 'reconnecting', attempt: 1 }), 6000);
    m.setStatus(st({ state: 'offline', everConnected: false }), 6100);
    expect(m.getView(9000).visible).toBe(false);
  });
});

describe('WS shelter clock (multiplayer black-screen regression)', () => {
  it('round-trips the clocks the structural payload strips', () => {
    const sh = createInitialShelterState('CLOCK1');
    sh.worldTimeSec = 5613.4;
    sh.weatherTimerSec = 41.25;
    sh.defense.surgeWarnSec = 3.5;
    const { struct, hot } = splitShelterForWire(sh);
    const wire = JSON.parse(JSON.stringify(struct)) as ShelterState;
    expect(wire.worldTimeSec).toBeUndefined();
    expect(wire.defense).toBeUndefined();
    applyShelterHot(wire, JSON.parse(JSON.stringify(hot)) as ShelterHotWire);
    expect(wire.worldTimeSec).toBe(5613.4);
    expect(wire.weatherTimerSec).toBe(41.25);
    expect(wire.defense.surgeWarnSec).toBe(3.5);
    expect(wire.power.nextFireSec).toBe(sh.power.nextFireSec);
    expect(wire.npcEvents.nextEventSec).toBe(sh.npcEvents.nextEventSec);
  });
});
