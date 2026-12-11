import type { AuthoritativeWorldSnapshot, RaidPingKind } from '../../shared/types.ts';

/**
 * Compact circular mini radar for sea raids (P3-8).
 *
 * North-up and player-centred, matching the compass text already in the HUD (north = -z) and the
 * fixed three-quarter camera, so a blip on the radar is on the same side as the thing on screen.
 * `buildRadarFrame` is pure and unit-tested; `SeaRadar` only paints it on a 2D canvas.
 */

export const RADAR_RANGE_M = 140;
export const RADAR_SIZE_PX = 132;

export type RadarBlipKind = 'beacon' | 'poi' | 'mate' | 'ping' | 'shark' | 'pirate';

export interface RadarBlip {
  kind: RadarBlipKind;
  /** World-space offset from the player: +x is east, +z is south. */
  dx: number;
  dz: number;
  dist: number;
  /** True when the target is beyond the radar range and pinned to the rim (direction only). */
  clamped: boolean;
  color: string;
  tag: string;
}

export interface RadarFrame {
  range: number;
  selfX: number;
  selfZ: number;
  /** Heading in radians; forward = (sin, cos) in (x, z), same as the 3D actors. */
  facing: number;
  blips: RadarBlip[];
  mapHalfSize: number;
  radarOwned: boolean;
  fog: number;
}

const PING_COLORS: Record<RaidPingKind, string> = {
  loot: '#fde047',
  danger: '#f87171',
  extract: '#4ade80',
  help: '#f472b6'
};

/**
 * Collects everything the mini radar should show from one authoritative snapshot.
 * Sharks are "nearby only" (never pinned to the rim); pirates need the team's 旧锅盖雷达.
 */
export function buildRadarFrame(
  snap: AuthoritativeWorldSnapshot,
  range = RADAR_RANGE_M
): RadarFrame | null {
  const raid = snap.raid;
  if (snap.mode !== 'SEA_RAID' || !raid) return null;
  const selfX = snap.selfPos.x;
  const selfZ = snap.selfPos.z;
  const blips: RadarBlip[] = [];
  const push = (
    kind: RadarBlipKind,
    x: number,
    z: number,
    color: string,
    tag: string,
    pinToRim = true
  ): void => {
    const dx = x - selfX;
    const dz = z - selfZ;
    const dist = Math.hypot(dx, dz);
    const clamped = dist > range;
    if (clamped && !pinToRim) return;
    blips.push({ kind, dx, dz, dist, clamped, color, tag });
  };

  const ownBeacon = raid.beacons.find((b) => b.teamId === snap.youTeamId);
  if (ownBeacon) push('beacon', ownBeacon.x, ownBeacon.z, '#4ade80', '归航');
  for (const poi of raid.pois ?? []) {
    if (poi.looted) continue;
    push('poi', poi.x, poi.z, '#fbbf24', poi.name);
  }
  const mateIds = new Set(
    snap.members
      .filter((m) => m.teamId === snap.youTeamId && m.playerId !== snap.youPlayerId)
      .map((m) => m.playerId)
  );
  for (const pl of raid.players) {
    if (!mateIds.has(pl.playerId)) continue;
    push('mate', pl.x, pl.z, '#38bdf8', pl.playerId);
  }
  for (const ping of raid.pings ?? []) {
    if (ping.teamId !== snap.youTeamId) continue;
    push('ping', ping.x, ping.z, PING_COLORS[ping.kind] ?? '#fde047', ping.label);
  }
  for (const shark of raid.sharks ?? []) push('shark', shark.x, shark.z, '#ef4444', '', false);
  if (raid.radarOwned) {
    for (const pirate of raid.pirates) push('pirate', pirate.x, pirate.z, '#c084fc', '');
  }

  return {
    range,
    selfX,
    selfZ,
    facing: snap.selfPos.facingAngle,
    blips,
    mapHalfSize: raid.mapHalfSize,
    radarOwned: raid.radarOwned,
    fog: raid.fogIntensity
  };
}

/** Maps a world offset to radar pixels (centre = origin). Far targets land on the rim circle. */
export function radarPoint(
  dx: number,
  dz: number,
  range: number,
  radiusPx: number
): { x: number; y: number; clamped: boolean } {
  const dist = Math.hypot(dx, dz);
  if (dist <= range || dist === 0) {
    return { x: (dx / range) * radiusPx, y: (dz / range) * radiusPx, clamped: false };
  }
  const k = radiusPx / dist;
  return { x: dx * k, y: dz * k, clamped: true };
}

const TAU = Math.PI * 2;
const DRAW_ORDER: Record<RadarBlipKind, number> = {
  shark: 0,
  pirate: 1,
  poi: 2,
  mate: 3,
  ping: 4,
  beacon: 5
};

export class SeaRadar {
  private ctx: CanvasRenderingContext2D | null;
  private dpr = 1;

  constructor(
    private canvas: HTMLCanvasElement,
    private size = RADAR_SIZE_PX
  ) {
    this.ctx = canvas.getContext('2d');
    this.resize();
  }

  /** Matches the backing store to the device pixel ratio (capped at 2x to stay cheap). */
  public resize(dpr?: number): void {
    const ratio =
      dpr ?? (typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1);
    this.dpr = Math.max(1, Math.min(2, ratio));
    const px = Math.round(this.size * this.dpr);
    if (this.canvas.width !== px || this.canvas.height !== px) {
      this.canvas.width = px;
      this.canvas.height = px;
    }
  }

  public draw(frame: RadarFrame, nowMs: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const size = this.size;
    const c = size / 2;
    const r = c - 6;
    const k = r / frame.range;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    ctx.save();
    ctx.beginPath();
    ctx.arc(c, c, r, 0, TAU);
    ctx.closePath();
    const bg = ctx.createRadialGradient(c, c, r * 0.1, c, c, r);
    bg.addColorStop(0, 'rgba(8, 47, 73, 0.84)');
    bg.addColorStop(1, 'rgba(3, 22, 34, 0.92)');
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.clip();

    // Range rings and the north-south / east-west cross.
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.26)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(c, c, r * 0.5, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(c - r, c);
    ctx.lineTo(c + r, c);
    ctx.moveTo(c, c - r);
    ctx.lineTo(c, c + r);
    ctx.stroke();

    // Sea-map boundary, so the player can see how much room is left before the edge.
    if (frame.mapHalfSize > 0) {
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.5)';
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(
        c + (-frame.mapHalfSize - frame.selfX) * k,
        c + (-frame.mapHalfSize - frame.selfZ) * k,
        frame.mapHalfSize * 2 * k,
        frame.mapHalfSize * 2 * k
      );
      ctx.setLineDash([]);
    }

    // Slow sweep: purely cosmetic, but it reads as "live radar" at a glance.
    const sweep = (nowMs / 1000) * 1.5;
    ctx.beginPath();
    ctx.moveTo(c, c);
    ctx.arc(c, c, r, sweep - 0.42, sweep);
    ctx.closePath();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(c, c);
    ctx.lineTo(c + Math.cos(sweep) * r, c + Math.sin(sweep) * r);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const sorted = [...frame.blips].sort((a, b) => DRAW_ORDER[a.kind] - DRAW_ORDER[b.kind]);
    for (const blip of sorted) {
      const p = radarPoint(blip.dx, blip.dz, frame.range, r);
      const x = c + p.x;
      const y = c + p.y;
      const scale = p.clamped ? 0.8 : 1;
      ctx.globalAlpha = p.clamped ? 0.85 : 1;
      ctx.fillStyle = blip.color;
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.25;
      switch (blip.kind) {
        case 'beacon':
          ctx.beginPath();
          ctx.arc(x, y, 5 * scale, 0, TAU);
          ctx.fill();
          ctx.stroke();
          break;
        case 'poi': {
          const h = 3.5 * scale;
          ctx.fillRect(x - h, y - h, h * 2, h * 2);
          ctx.strokeRect(x - h, y - h, h * 2, h * 2);
          break;
        }
        case 'mate':
          ctx.beginPath();
          ctx.arc(x, y, 4 * scale, 0, TAU);
          ctx.fill();
          ctx.stroke();
          break;
        case 'ping': {
          const h = 5.5 * scale;
          ctx.beginPath();
          ctx.moveTo(x, y - h);
          ctx.lineTo(x + h, y);
          ctx.lineTo(x, y + h);
          ctx.lineTo(x - h, y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          break;
        }
        case 'shark': {
          const h = 5 * scale;
          ctx.beginPath();
          ctx.moveTo(x, y - h);
          ctx.lineTo(x + h, y + h * 0.8);
          ctx.lineTo(x - h, y + h * 0.8);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          break;
        }
        case 'pirate':
          ctx.beginPath();
          ctx.arc(x, y, 4.5 * scale, 0, TAU);
          ctx.fill();
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(x, y, 7 * scale, 0, TAU);
          ctx.strokeStyle = 'rgba(192, 132, 252, 0.55)';
          ctx.lineWidth = 1;
          ctx.stroke();
          break;
      }
      if (p.clamped) {
        // Rim arrow: the target is outside the range, this is only its bearing.
        const out = Math.atan2(p.y, p.x);
        const ax = c + Math.cos(out) * (r - 1);
        const ay = c + Math.sin(out) * (r - 1);
        ctx.beginPath();
        ctx.moveTo(ax + Math.cos(out) * 5, ay + Math.sin(out) * 5);
        ctx.lineTo(ax + Math.cos(out + 2.2) * 5, ay + Math.sin(out + 2.2) * 5);
        ctx.lineTo(ax + Math.cos(out - 2.2) * 5, ay + Math.sin(out - 2.2) * 5);
        ctx.closePath();
        ctx.fillStyle = blip.color;
        ctx.fill();
      }
      if (blip.kind === 'beacon') {
        ctx.globalAlpha = 1;
        ctx.font = 'bold 9px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#e0f2fe';
        const inward = p.clamped ? -12 : 11;
        const out = Math.atan2(p.y, p.x);
        ctx.fillText(`${Math.round(blip.dist)}m`, x + Math.cos(out) * inward, y + Math.sin(out) * inward);
      }
    }
    ctx.globalAlpha = 1;

    // Own heading arrow. forward = (sin f, cos f) in (x, z); canvas +y is south.
    ctx.save();
    ctx.translate(c, c);
    ctx.rotate(Math.PI - frame.facing);
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5, 6);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.5;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(c, c, r, 0, TAU);
    ctx.strokeStyle = frame.radarOwned ? '#38bdf8' : '#94a3b8';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e0f2fe';
    ctx.fillText('北', c, c - r + 10);
  }
}
