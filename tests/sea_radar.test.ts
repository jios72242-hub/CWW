import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION } from '../src/shared/protocol/messages.ts';
import {
  buildRadarFrame,
  RADAR_RANGE_M,
  radarPoint,
  SeaRadar
} from '../src/client/ui/seaRadar.ts';
import type { AuthoritativeWorldSnapshot } from '../src/shared/types.ts';

function raidSnapshot(over: Record<string, unknown> = {}) {
  const snap = {
    protocolVersion: PROTOCOL_VERSION,
    serverTimeMs: 1,
    tick: 1,
    roomCode: 'RADAR1',
    youPlayerId: 'p1',
    youTeamId: 't1',
    mode: 'SEA_RAID',
    lastAckInputSeq: 0,
    members: [
      { playerId: 'p1', name: '我', teamId: 't1', online: true },
      { playerId: 'p2', name: '队友', teamId: 't1', online: true },
      { playerId: 'p3', name: '路人', teamId: 't2', online: true }
    ],
    shelter: {},
    selfGear: {},
    unlockedHookLv2: false,
    selfVitals: {},
    selfInventory: {},
    selfPos: { x: 0, y: 0, z: 0, vx: 0, vz: 0, facingAngle: 0 },
    raid: {
      raidId: 'r1',
      mapHalfSize: 300,
      fogIntensity: 0,
      radarOwned: false,
      beacons: [
        { teamId: 't1', x: 30, z: -40, color: '#4ade80', interactRadius: 10 },
        { teamId: 't2', x: 10, z: 10, color: '#f87171', interactRadius: 10 }
      ],
      players: [
        { playerId: 'p1', x: 0, z: 0 },
        { playerId: 'p2', x: -20, z: 15 },
        { playerId: 'p3', x: 5, z: 5 }
      ],
      pirates: [{ uid: 'pir1', x: 60, z: 0, name: '黑鳍' }],
      sharks: [
        { uid: 'sh1', x: 25, z: 25 },
        { uid: 'sh2', x: 400, z: 0 }
      ],
      pois: [
        { uid: 'poi1', x: 0, z: -80, name: '沉没便利店', looted: false },
        { uid: 'poi2', x: 0, z: 80, name: '货驳', looted: true }
      ],
      pings: [
        { uid: 'ping1', playerId: 'p2', teamId: 't1', kind: 'danger', label: '有怪', x: -60, z: 0 },
        { uid: 'ping2', playerId: 'p3', teamId: 't2', kind: 'loot', label: '大货', x: 60, z: 60 }
      ],
      ...over
    }
  } as unknown as AuthoritativeWorldSnapshot;
  return snap;
}

function stubCanvas() {
  const calls: string[] = [];
  const props: Record<string, unknown> = {};
  const ctx = new Proxy(props, {
    get(_t, prop: string) {
      if (prop === 'createRadialGradient' || prop === 'createLinearGradient') {
        return () => ({ addColorStop: () => {} });
      }
      if (prop in props) return props[prop];
      return (..._args: unknown[]) => {
        calls.push(prop);
      };
    },
    set(_t, prop: string, value: unknown) {
      props[prop] = value;
      return true;
    }
  });
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ctx
  };
  return { canvas: canvas as unknown as HTMLCanvasElement, calls };
}

describe('Sea raid mini radar (P3-8)', () => {
  it('only builds a frame while sailing', () => {
    const snap = raidSnapshot();
    expect(buildRadarFrame(snap)).not.toBeNull();
    snap.mode = 'SHELTER';
    expect(buildRadarFrame(snap)).toBeNull();
    snap.mode = 'SEA_RAID';
    snap.raid = null;
    expect(buildRadarFrame(snap)).toBeNull();
  });

  it('shows the own beacon, team mates, own pings, unlooted POIs and nearby sharks', () => {
    const frame = buildRadarFrame(raidSnapshot())!;
    const kinds = frame.blips.map((b) => b.kind);
    expect(kinds).toContain('beacon');
    expect(kinds).toContain('mate');
    expect(kinds).toContain('ping');
    expect(kinds).toContain('poi');
    expect(kinds).toContain('shark');
    // The other team's beacon / mate / ping never leak onto our radar.
    expect(frame.blips.filter((b) => b.kind === 'beacon')).toHaveLength(1);
    expect(frame.blips.filter((b) => b.kind === 'mate')).toHaveLength(1);
    expect(frame.blips.filter((b) => b.kind === 'ping')).toHaveLength(1);
    expect(frame.blips.find((b) => b.kind === 'poi')!.tag).toBe('沉没便利店');
    // Sharks are "nearby only": the far one is dropped instead of being pinned to the rim.
    expect(frame.blips.filter((b) => b.kind === 'shark')).toHaveLength(1);
    expect(frame.blips.find((b) => b.kind === 'shark')!.dist).toBeLessThan(RADAR_RANGE_M);
  });

  it('hides pirates until the team owns the 旧锅盖雷达', () => {
    const without = buildRadarFrame(raidSnapshot())!;
    expect(without.blips.some((b) => b.kind === 'pirate')).toBe(false);
    const withRadar = buildRadarFrame(raidSnapshot({ radarOwned: true }))!;
    const pirate = withRadar.blips.find((b) => b.kind === 'pirate')!;
    expect(pirate).toBeDefined();
    expect(pirate.dist).toBe(60);
    // A far pirate is still reported as a bearing on the rim.
    const far = buildRadarFrame(
      raidSnapshot({
        radarOwned: true,
        pirates: [{ uid: 'pir2', x: 0, z: -500, name: '铁锈' }]
      })
    )!;
    expect(far.blips.find((b) => b.kind === 'pirate')!.clamped).toBe(true);
  });

  it('pins out-of-range targets to the rim and keeps north up', () => {
    const up = radarPoint(0, -RADAR_RANGE_M, RADAR_RANGE_M, 60);
    expect(up).toEqual({ x: 0, y: -60, clamped: false });
    const east = radarPoint(RADAR_RANGE_M, 0, RADAR_RANGE_M, 60);
    expect(east).toEqual({ x: 60, y: 0, clamped: false });
    const far = radarPoint(300, 400, RADAR_RANGE_M, 60);
    expect(far.clamped).toBe(true);
    expect(Math.hypot(far.x, far.y)).toBeCloseTo(60, 5);
    // The far beacon in a real frame is clamped, the near one is not.
    const frame = buildRadarFrame(
      raidSnapshot({ beacons: [{ teamId: 't1', x: 0, z: -400, color: '#4ade80', interactRadius: 10 }] })
    )!;
    expect(frame.blips.find((b) => b.kind === 'beacon')!.clamped).toBe(true);
  });

  it('paints a frame without throwing on a 2D canvas', () => {
    const { canvas, calls } = stubCanvas();
    const radar = new SeaRadar(canvas);
    expect(canvas.width).toBe(132);
    const frame = buildRadarFrame(raidSnapshot({ radarOwned: true }))!;
    expect(() => radar.draw(frame, 1234)).not.toThrow();
    expect(calls).toContain('clearRect');
    expect(calls).toContain('arc');
    expect(calls).toContain('fillText');
    radar.resize(3);
    // Capped at 2x so a 3x phone does not quadruple the fill cost.
    expect(canvas.width).toBe(264);
  });
});
