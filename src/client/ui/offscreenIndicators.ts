import type { AuthoritativeWorldSnapshot, AvatarStyleId, RaidPingKind } from '../../shared/types.ts';

/**
 * Edge-of-screen arrows for teammates (and their tactical pings) that are out of view at sea
 * (docs/QOL_FEEDBACK_PLAN.md C1). Each arrow sits where the ray from the screen centre towards
 * the target leaves a safe inset rectangle, points at the target, and carries the teammate's
 * colour, name and distance. Targets behind the camera are flipped so the arrow still points the
 * right way instead of jumping to the opposite edge.
 */

export interface NdcPoint {
  x: number;
  y: number;
  /** True when the point is behind the camera plane (x/y already corrected for the mirror). */
  behind: boolean;
}

export interface EdgeInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface EdgePlacement {
  onScreen: boolean;
  /** Pixel position (arrow anchor when off-screen, the target itself when on-screen). */
  x: number;
  y: number;
  /** Screen-space angle (radians, y down) from the centre towards the target. */
  angle: number;
}

export const AVATAR_COLORS: Record<AvatarStyleId, string> = {
  orange_diver: '#fb923c',
  cyan_ranger: '#22d3ee',
  lime_tinker: '#a3e635'
};

const PING_ICONS: Record<RaidPingKind, string> = {
  loot: '💎',
  danger: '🦈',
  extract: '🟢',
  help: '🆘'
};

const PING_COLORS: Record<RaidPingKind, string> = {
  loot: '#facc15',
  danger: '#f87171',
  extract: '#4ade80',
  help: '#f472b6'
};

/**
 * Places a projected point on screen or on the inset edge. Pure, so the geometry is unit
 * tested independently of three.js.
 */
export function edgePlacement(
  ndc: NdcPoint,
  width: number,
  height: number,
  insets: EdgeInsets,
  out: EdgePlacement = { onScreen: false, x: 0, y: 0, angle: 0 }
): EdgePlacement {
  const sx = (ndc.x * 0.5 + 0.5) * width;
  const sy = (-ndc.y * 0.5 + 0.5) * height;
  const minX = insets.left;
  const maxX = width - insets.right;
  const minY = insets.top;
  const maxY = height - insets.bottom;
  if (!ndc.behind && sx >= minX && sx <= maxX && sy >= minY && sy <= maxY) {
    out.onScreen = true;
    out.x = sx;
    out.y = sy;
    out.angle = 0;
    return out;
  }
  const cx = Math.min(maxX, Math.max(minX, width * 0.5));
  const cy = Math.min(maxY, Math.max(minY, height * 0.5));
  let dx = sx - cx;
  let dy = sy - cy;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
    // Dead behind the camera: park it at the bottom edge.
    dx = 0;
    dy = 1;
  }
  const tx = dx > 0 ? (maxX - cx) / dx : dx < 0 ? (minX - cx) / dx : Number.POSITIVE_INFINITY;
  const ty = dy > 0 ? (maxY - cy) / dy : dy < 0 ? (minY - cy) / dy : Number.POSITIVE_INFINITY;
  const t = Math.min(tx, ty);
  out.onScreen = false;
  out.x = cx + dx * t;
  out.y = cy + dy * t;
  out.angle = Math.atan2(dy, dx);
  return out;
}

interface ArrowSlot {
  el: HTMLElement;
  tip: HTMLElement;
  label: HTMLElement;
  x: number;
  y: number;
  angle: number;
  shown: boolean;
  lastText: string;
}

export interface OffscreenContext {
  snap: AuthoritativeWorldSnapshot;
  /** World → NDC with the behind-camera correction. */
  project: (x: number, y: number, z: number, out: NdcPoint) => void;
  /** Smoothed world position of a raid player (falls back to the snapshot). */
  playerPos: (playerId: string) => { x: number; y: number; z: number } | null;
  width: number;
  height: number;
  dt: number;
  /** Bottom edge (px) of the HUD stack along the top of the screen; arrows stay below it. */
  topClearance?: () => number;
}

const MAX_ARROWS = 10;
const CLEARANCE_REFRESH_MS = 500;
const MIN_GAP_PX = 34;

export class OffscreenIndicators {
  public readonly el: HTMLElement;
  private readonly slots = new Map<string, ArrowSlot>();
  private readonly free: ArrowSlot[] = [];
  private readonly ndc: NdcPoint = { x: 0, y: 0, behind: false };
  private readonly place: EdgePlacement = { onScreen: false, x: 0, y: 0, angle: 0 };
  private readonly seen = new Set<string>();
  private clearance = 0;
  private clearanceAtMs = -Infinity;
  /** Anchors placed this frame (x0,y0,x1,y1…) for the de-overlap pass. */
  private readonly placed: number[] = [];

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'offscreen-layer';
    this.el.setAttribute('aria-hidden', 'true');
  }

  public clear(): void {
    for (const [key, slot] of this.slots) this.release(key, slot);
  }

  public update(ctx: OffscreenContext): void {
    const { snap } = ctx;
    const raid = snap.mode === 'SEA_RAID' ? snap.raid : null;
    if (!raid) {
      if (this.slots.size > 0) this.clear();
      return;
    }
    const narrow = ctx.width < 560;
    const now = performance.now();
    if (ctx.topClearance && now - this.clearanceAtMs > CLEARANCE_REFRESH_MS) {
      this.clearanceAtMs = now;
      this.clearance = ctx.topClearance();
    }
    const insets: EdgeInsets = narrow
      ? { top: 64, right: 26, bottom: 170, left: 26 }
      : { top: 64, right: 34, bottom: 132, left: 34 };
    // Never park an arrow under the top panels (on phones they cover a third of the screen).
    insets.top = Math.min(ctx.height * 0.45, Math.max(insets.top, this.clearance + 22));
    const self = snap.selfPos;
    this.seen.clear();
    this.placed.length = 0;
    let count = 0;
    for (const pl of raid.players) {
      if (count >= MAX_ARROWS) break;
      if (pl.playerId === snap.youPlayerId || pl.teamId !== snap.youTeamId) continue;
      if (!pl.alive || pl.extracted) continue;
      const pos = ctx.playerPos(pl.playerId) ?? { x: pl.x, y: pl.y, z: pl.z };
      const dist = Math.hypot(pos.x - self.x, pos.z - self.z);
      const hurt = pl.vitals && pl.vitals.hp <= 30;
      this.show(
        `p:${pl.playerId}`,
        pos.x,
        Math.max(0.6, pos.y + 1.6),
        pos.z,
        ctx,
        insets,
        AVATAR_COLORS[pl.avatar] ?? '#e2e8f0',
        `${hurt ? '⚠ ' : ''}${pl.name} · ${Math.round(dist)}m`,
        'tm-arrow-mate'
      );
      count++;
    }
    for (const ping of raid.pings ?? []) {
      if (count >= MAX_ARROWS) break;
      if (ping.teamId !== snap.youTeamId) continue;
      const dist = Math.hypot(ping.x - self.x, ping.z - self.z);
      this.show(
        `g:${ping.uid}`,
        ping.x,
        0.8,
        ping.z,
        ctx,
        insets,
        PING_COLORS[ping.kind] ?? '#facc15',
        `${PING_ICONS[ping.kind] ?? '📍'} ${Math.round(dist)}m`,
        'tm-arrow-ping'
      );
      count++;
    }
    for (const [key, slot] of this.slots) {
      if (!this.seen.has(key)) this.release(key, slot);
    }
  }

  private show(
    key: string,
    x: number,
    y: number,
    z: number,
    ctx: OffscreenContext,
    insets: EdgeInsets,
    color: string,
    text: string,
    variant: string
  ): void {
    this.seen.add(key);
    ctx.project(x, y, z, this.ndc);
    const p = edgePlacement(this.ndc, ctx.width, ctx.height, insets, this.place);
    let slot = this.slots.get(key);
    if (p.onScreen) {
      // On screen the world label already identifies them: fade the arrow out.
      if (slot && slot.shown) {
        slot.shown = false;
        slot.el.classList.remove('tm-arrow-on');
      }
      return;
    }
    // Slide along the edge until it clears the arrows already placed this frame.
    const tx = -Math.sin(p.angle);
    const ty = Math.cos(p.angle);
    for (let tries = 0; tries < 4; tries++) {
      let hit = false;
      for (let i = 0; i < this.placed.length; i += 2) {
        if (Math.hypot(this.placed[i] - p.x, this.placed[i + 1] - p.y) < MIN_GAP_PX) {
          hit = true;
          break;
        }
      }
      if (!hit) break;
      p.x = Math.min(ctx.width - insets.right, Math.max(insets.left, p.x + tx * MIN_GAP_PX));
      p.y = Math.min(ctx.height - insets.bottom, Math.max(insets.top, p.y + ty * MIN_GAP_PX));
    }
    this.placed.push(p.x, p.y);
    if (!slot) {
      slot = this.free.pop() ?? this.createSlot();
      slot.x = p.x;
      slot.y = p.y;
      slot.angle = p.angle;
      slot.lastText = '';
      this.slots.set(key, slot);
      if (!slot.el.parentElement) this.el.append(slot.el);
    }
    // Ease the anchor along the edge so 20 Hz snapshot steps do not make it twitch.
    const k = 1 - Math.exp(-Math.max(0, ctx.dt) * 14);
    slot.x += (p.x - slot.x) * k;
    slot.y += (p.y - slot.y) * k;
    let da = p.angle - slot.angle;
    while (da > Math.PI) da -= Math.PI * 2;
    while (da < -Math.PI) da += Math.PI * 2;
    slot.angle += da * k;
    const cls = `tm-arrow ${variant} tm-arrow-on`;
    if (slot.el.className !== cls) slot.el.className = cls;
    slot.shown = true;
    slot.el.style.setProperty('--tm-color', color);
    slot.el.style.transform = `translate3d(${slot.x.toFixed(1)}px, ${slot.y.toFixed(1)}px, 0)`;
    slot.tip.style.transform = `rotate(${slot.angle.toFixed(3)}rad)`;
    if (slot.lastText !== text) {
      slot.lastText = text;
      slot.label.textContent = text;
    }
    // Keep the label on the inside of the arrow so it never runs off the screen.
    const lx = Math.cos(slot.angle);
    const ly = Math.sin(slot.angle);
    slot.label.style.transform = `translate(${(-50 - lx * 62).toFixed(0)}%, ${(-50 - ly * 150).toFixed(0)}%)`;
  }

  private createSlot(): ArrowSlot {
    const el = document.createElement('div');
    el.className = 'tm-arrow';
    const tip = document.createElement('i');
    tip.className = 'tm-arrow-tip';
    const label = document.createElement('span');
    label.className = 'tm-arrow-label';
    el.append(tip, label);
    return { el, tip, label, x: 0, y: 0, angle: 0, shown: false, lastText: '' };
  }

  private release(key: string, slot: ArrowSlot): void {
    this.slots.delete(key);
    slot.shown = false;
    slot.el.classList.remove('tm-arrow-on');
    if (this.free.length < MAX_ARROWS) this.free.push(slot);
    else slot.el.remove();
  }
}
