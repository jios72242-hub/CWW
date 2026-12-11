import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  ADJACENCY_FX_SPECS,
  animateAdjacencyFx,
  syncAdjacencyFx,
  type AdjacencyFxHost
} from '../src/client/render/adjacencyFx.ts';
import { captiveMood } from '../src/client/render/captiveActors.ts';
import { ADJACENCY_RULES, computeAdjacency } from '../src/shared/config/adjacency.ts';
import { PROTOCOL_VERSION, parseClientMessage } from '../src/shared/protocol/messages.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import { MemorySaveStore } from '../src/shared/save/saveStore.ts';
import {
  SOOTHE_COOLDOWN_SEC,
  SOOTHE_MEGAPHONE_COOLDOWN_SEC,
  SOOTHE_MEGAPHONE_MORALE_GAIN,
  SOOTHE_MORALE_GAIN,
  sootheCaptives
} from '../src/shared/sim/shelterOps.ts';
import { AuthoritativeServerCore } from '../src/server/authoritativeCore.ts';
import type { CaptiveState, PlacedBuilding, ShelterState } from '../src/shared/types.ts';

function makeCaptive(uid: string, over: Partial<CaptiveState> = {}): CaptiveState {
  return {
    uid,
    name: '俘虏' + uid,
    tier: 1,
    morale: 30,
    hunger: 40,
    assignmentUid: null,
    workKind: null,
    capturedAtSec: 0,
    ...over
  };
}

function makeBuilding(
  uid: string,
  kind: PlacedBuilding['kind'],
  gx: number,
  gz: number,
  level: 1 | 2 | 3 = 1
): PlacedBuilding {
  return { uid, kind, gx, gz, level, rotation: 0, progressSec: 0, readyQty: 0, hp: 100, maxHp: 100 };
}

function makeFxHost(): AdjacencyFxHost {
  return {
    shelterGroup: new THREE.Group(),
    adjacencyFx: new Map(),
    buildingMeshes: new Map(),
    animTime: 0,
    disposeObject3D: () => {}
  };
}

describe('P1 · 荒诞相邻组合演出 + 俘虏气泡与喊话安抚', () => {
  it('gives every adjacency rule its own visible performance', () => {
    for (const rule of ADJACENCY_RULES) {
      expect(ADJACENCY_FX_SPECS[rule.effect]).toBeDefined();
      expect(ADJACENCY_FX_SPECS[rule.effect].glow).toBeGreaterThan(0);
    }
    expect(ADJACENCY_FX_SPECS.crop_bonus.beat).toBe(true);
    expect(ADJACENCY_FX_SPECS.power.beat).toBe(true);
  });

  it('highlights the pair with a soft link and retires the combo when it ends', () => {
    const host = makeFxHost();
    const buildings = [
      makeBuilding('b_toilet', 'golden_toilet', 0, 0),
      makeBuilding('b_planter', 'crop_planter', 1, 0)
    ];
    const adj = computeAdjacency(buildings);
    expect(adj.bonuses.length).toBe(1);
    syncAdjacencyFx(host, adj.bonuses, buildings);
    expect(host.adjacencyFx.size).toBe(1);
    const actor = [...host.adjacencyFx.values()][0];
    expect(actor.group.children.length).toBe(2);
    expect(actor.from.distanceTo(actor.to)).toBeGreaterThan(0.5);
    expect(actor.link.scale.y).toBeGreaterThan(0.5);
    host.animTime = 0.4;
    animateAdjacencyFx(host);
    const linkMat = actor.link.material as THREE.MeshBasicMaterial;
    expect(linkMat.opacity).toBeGreaterThan(0);
    expect(linkMat.opacity).toBeLessThanOrEqual(ADJACENCY_FX_SPECS.crop_growth.glow);

    syncAdjacencyFx(host, [], buildings);
    expect(host.adjacencyFx.size).toBe(0);
    expect(host.shelterGroup.children.length).toBe(0);
  });

  it('makes a megaphone combo sway its receiver to the beat', () => {
    const host = makeFxHost();
    const planterMesh = new THREE.Group();
    host.buildingMeshes.set('b_planter', { mesh: planterMesh });
    const buildings = [
      makeBuilding('b_mega', 'megaphone', 0, 0),
      makeBuilding('b_planter', 'crop_planter', 0, 1)
    ];
    syncAdjacencyFx(host, computeAdjacency(buildings).bonuses, buildings);
    const actor = [...host.adjacencyFx.values()][0];
    expect(actor.beat).toBe(true);
    host.animTime = 0.06;
    animateAdjacencyFx(host);
    expect(Math.abs(planterMesh.rotation.z)).toBeGreaterThan(0.001);
    syncAdjacencyFx(host, [], buildings);
    expect(planterMesh.rotation.z).toBe(0);
  });

  it('labels a captive with its most urgent problem', () => {
    expect(captiveMood(makeCaptive('c1', { hunger: 80 }))).toBe('hungry');
    expect(captiveMood(makeCaptive('c2', { morale: 10 }))).toBe('runaway');
    expect(captiveMood(makeCaptive('c3', { disease: 'flu', morale: 10, hunger: 90 }))).toBe('sick');
    expect(captiveMood(makeCaptive('c4', { morale: 60, hunger: 20 }))).toBeNull();
  });

  it('soothes every captive once and enforces the shout cooldown', () => {
    const shelter = createInitialShelterState('SOOTHE01');
    shelter.captives.push(makeCaptive('c1', { morale: 30 }));
    shelter.captives.push(makeCaptive('c2', { morale: 95 }));
    const first = sootheCaptives(shelter);
    expect(first.ok).toBe(true);
    expect(first.soothed).toBe(2);
    expect(shelter.captives[0].morale).toBe(30 + SOOTHE_MORALE_GAIN);
    expect(shelter.captives[1].morale).toBe(100);
    const again = sootheCaptives(shelter);
    expect(again.ok).toBe(false);
    expect(again.cooldownSec).toBeGreaterThan(0);
    shelter.worldTimeSec += SOOTHE_COOLDOWN_SEC + 1;
    expect(sootheCaptives(shelter).ok).toBe(true);
  });

  it('shouts louder and more often with a megaphone on the raft', () => {
    const shelter = createInitialShelterState('SOOTHE02');
    shelter.buildings.push(makeBuilding('b_mega', 'megaphone', 3, 3));
    shelter.captives.push(makeCaptive('c1', { morale: 20 }));
    const r = sootheCaptives(shelter);
    expect(r.ok).toBe(true);
    expect(r.cooldownSec).toBe(SOOTHE_MEGAPHONE_COOLDOWN_SEC);
    expect(shelter.captives[0].morale).toBe(20 + SOOTHE_MEGAPHONE_MORALE_GAIN);
  });

  it('refuses to shout at an empty deck', () => {
    const shelter: ShelterState = createInitialShelterState('SOOTHE03');
    expect(sootheCaptives(shelter).ok).toBe(false);
  });

  it('accepts SOOTHE_ALL without a captive uid and still requires one for FEED', () => {
    const ok = parseClientMessage({
      type: 'CAPTIVE_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'SOOTHE_ALL'
    });
    expect(ok.ok).toBe(true);
    const missingUid = parseClientMessage({
      type: 'CAPTIVE_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'FEED'
    });
    expect(missingUid.ok).toBe(false);
  });

  it('settles a shout through the authoritative core', () => {
    const sent: Array<{ pid: string; text: string }> = [];
    const core = new AuthoritativeServerCore({
      store: new MemorySaveStore(),
      sender: (pid, msg) => {
        if (msg.type === 'EVENT_NOTICE') sent.push({ pid, text: msg.text });
      },
      nowMsFn: () => 1_700_000_000_000
    });
    const pid = core.handleRawPacket(null, {
      type: 'HELLO',
      protocolVersion: PROTOCOL_VERSION,
      authToken: 'tok-soothe',
      playerName: '安抚船长',
      avatar: 'orange_diver',
      createRoom: true
    })!;
    const session = core.getSession(pid)!;
    const roomSave = core.getRoomSave(session.roomCode)!;
    roomSave.shelter.captives.push(makeCaptive('c1', { morale: 20 }));
    core.handleRawPacket(pid, {
      type: 'CAPTIVE_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'SOOTHE_ALL'
    });
    expect(roomSave.shelter.captives[0].morale).toBe(20 + SOOTHE_MORALE_GAIN);
    expect(sent.some((s) => s.text.includes('喊话安抚'))).toBe(true);
  });
});
