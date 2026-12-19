import { RAFT_GRID_CONFIG } from '../../shared/config/buildings.ts';
import { ITEMS } from '../../shared/config/items.ts';
import { WALL_DEFS } from '../../shared/config/walls.ts';
import {
  BASE_ALERT_META,
  BASE_ALERT_ORDER,
  collectBaseAlerts,
  type BaseAlertKind,
  type BaseAlertSummary,
  type BaseAlertTarget
} from '../../shared/sim/baseAlerts.ts';
import { countItemInStacks } from '../../shared/sim/inventory.ts';
import type { AuthoritativeWorldSnapshot, ItemStack } from '../../shared/types.ts';

/** Pulse-ring tint per alert kind (matches the chip colours). */
export const BASE_ALERT_COLORS: Record<BaseAlertKind, number> = {
  fire: 0xf97316,
  outage: 0xfacc15,
  stalled: 0x7dd3fc,
  damaged: 0xf87171
};

/** Release the camera after this long without touching the alert bar. */
export const ALERT_FOCUS_IDLE_MS = 6000;
const REFRESH_MS = 250;
const RESOLVED_HOLD_MS = 900;

export type BaseAlertAction =
  | { kind: 'extinguish'; uid: string }
  | { kind: 'repair-tile'; gx: number; gz: number }
  | { kind: 'repair-wall'; uid: string }
  | { kind: 'rewire'; uid: string; label: string }
  | { kind: 'maintain' };

export interface BaseAlertBarCallbacks {
  onFocus: (target: BaseAlertTarget, color: number) => void;
  onRelease: () => void;
  onAction: (action: BaseAlertAction) => void;
  playClick: () => void;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;'
  );
}

function costLabel(cost: readonly ItemStack[]): string {
  return cost.map((c) => `${ITEMS[c.itemId]?.name ?? c.itemId}×${c.qty}`).join(' ');
}

function affordable(storage: readonly ItemStack[], cost: readonly ItemStack[]): boolean {
  return cost.every((c) => countItemInStacks(storage, c.itemId) >= c.qty);
}

interface CardAction {
  html: string;
  action: BaseAlertAction | null;
  disabled: boolean;
  tone: string;
  hint: string;
}

/**
 * Top-right anomaly strip for big bases: one chip per alert kind (🔥 / ⚡ / ❄ / 🛠) with a live
 * count. Tapping a chip glides the camera to the most urgent target of that kind (tap again to
 * cycle) and opens a small card with the fitting one-tap fix. Movement, Esc, ✕ or 6 s of
 * inactivity hand the camera back to the captain.
 */
export class BaseAlertBar {
  public readonly el: HTMLElement;
  private readonly chipsEl: HTMLElement;
  private readonly cardEl: HTMLElement;
  private readonly chipEls = new Map<BaseAlertKind, { btn: HTMLButtonElement; count: HTMLElement }>();
  private summary: BaseAlertSummary | null = null;
  private lastCounts: Record<BaseAlertKind, number> = { fire: 0, outage: 0, stalled: 0, damaged: 0 };
  private lastRefreshMs = 0;
  private lastSig = '';
  private lastCardSig = '';
  private focusKey: string | null = null;
  private focusKind: BaseAlertKind | null = null;
  private focusTarget: BaseAlertTarget | null = null;
  private resolvedAtMs = 0;
  private lastTouchMs = 0;
  private hoverCard = false;
  private hold = false;
  private storage: readonly ItemStack[] = [];
  private visible = false;

  constructor(private readonly cb: BaseAlertBarCallbacks) {
    this.el = document.createElement('div');
    this.el.className = 'base-alert-bar';
    this.el.dataset.testid = 'base-alert-bar';
    this.el.style.display = 'none';
    this.chipsEl = document.createElement('div');
    this.chipsEl.className = 'ba-chips interactive';
    this.cardEl = document.createElement('div');
    this.cardEl.className = 'ba-card panel comic-panel interactive';
    this.cardEl.style.display = 'none';
    this.el.append(this.chipsEl, this.cardEl);

    for (const kind of BASE_ALERT_ORDER) {
      const meta = BASE_ALERT_META[kind];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ba-chip ba-${kind}`;
      btn.dataset.kind = kind;
      btn.dataset.testid = `alert-chip-${kind}`;
      btn.title = `${meta.label}：点击镜头定位，再点切到下一处`;
      btn.innerHTML = `<span class="ba-ico">${meta.icon}</span><span class="ba-lbl">${meta.label}</span><b class="ba-count">0</b>`;
      btn.style.display = 'none';
      this.chipsEl.append(btn);
      this.chipEls.set(kind, { btn, count: btn.querySelector('.ba-count') as HTMLElement });
    }

    this.chipsEl.addEventListener('click', (e) => {
      const btn = (e.target as Element | null)?.closest('.ba-chip') as HTMLElement | null;
      const kind = btn?.dataset.kind as BaseAlertKind | undefined;
      if (!kind) return;
      this.cb.playClick();
      this.cycle(kind);
    });
    this.cardEl.addEventListener('click', (e) => {
      const el = (e.target as Element | null)?.closest('button') as HTMLButtonElement | null;
      if (!el) return;
      this.touch();
      if (el.classList.contains('ba-close')) {
        this.cb.playClick();
        this.close();
      } else if (el.classList.contains('ba-next') && this.focusKind) {
        this.cb.playClick();
        this.cycle(this.focusKind);
      } else if (el.classList.contains('ba-act') && !el.disabled) {
        const action = this.cardAction(this.focusTarget)?.action;
        if (action) this.cb.onAction(action);
      }
    });
    this.cardEl.addEventListener('pointerenter', () => { this.hoverCard = true; });
    this.cardEl.addEventListener('pointerleave', () => {
      this.hoverCard = false;
      this.touch();
    });
  }

  /** True while the camera is parked on an alert target. */
  public get focused(): boolean {
    return this.focusKey !== null;
  }

  /** Closes the card and hands the camera back. Returns whether anything was open. */
  public close(): boolean {
    const was = this.focusKey !== null;
    this.focusKey = null;
    this.focusKind = null;
    this.focusTarget = null;
    this.resolvedAtMs = 0;
    this.lastCardSig = '';
    this.cardEl.style.display = 'none';
    this.syncChipActive();
    if (was) this.cb.onRelease();
    return was;
  }

  /** Keeps the focus from timing out (e.g. while re-wiring the focused consumer). */
  public setHold(hold: boolean): void {
    if (this.hold && !hold) this.touch();
    this.hold = hold;
  }

  public hide(): void {
    if (this.focusKey) this.close();
    if (this.visible) {
      this.visible = false;
      this.el.style.display = 'none';
    }
  }

  public update(snap: AuthoritativeWorldSnapshot, nowMs = performance.now()): void {
    if (snap.mode !== 'SHELTER') {
      this.hide();
      return;
    }
    this.storage = snap.shelter.storage;
    if (nowMs - this.lastRefreshMs >= REFRESH_MS) {
      this.lastRefreshMs = nowMs;
      this.summary = collectBaseAlerts(snap.shelter);
      if (this.summary.sig !== this.lastSig) {
        this.lastSig = this.summary.sig;
        this.syncChips();
      }
      this.syncFocus(nowMs);
    }
    if (this.focusKey && !this.hoverCard && !this.hold && nowMs - this.lastTouchMs > ALERT_FOCUS_IDLE_MS) {
      this.close();
    }
    const show = (this.summary?.total ?? 0) > 0 || this.focusKey !== null;
    if (show !== this.visible) {
      this.visible = show;
      this.el.style.display = show ? 'flex' : 'none';
    }
  }

  private touch(): void {
    this.lastTouchMs = performance.now();
  }

  private cycle(kind: BaseAlertKind): void {
    const list = this.summary?.byKind[kind] ?? [];
    if (list.length === 0) return;
    let next = list[0];
    if (this.focusKind === kind && this.focusKey) {
      const idx = list.findIndex((t) => t.key === this.focusKey);
      next = list[(idx + 1) % list.length] ?? list[0];
    }
    this.focusTo(next);
  }

  private focusTo(target: BaseAlertTarget): void {
    this.focusKey = target.key;
    this.focusKind = target.kind;
    this.focusTarget = target;
    this.resolvedAtMs = 0;
    this.lastCardSig = '';
    this.touch();
    this.cb.onFocus(target, BASE_ALERT_COLORS[target.kind]);
    this.syncChipActive();
    this.renderCard();
  }

  private syncChips(): void {
    if (!this.summary) return;
    for (const kind of BASE_ALERT_ORDER) {
      const chip = this.chipEls.get(kind);
      if (!chip) continue;
      const n = this.summary.byKind[kind].length;
      chip.btn.style.display = n > 0 ? '' : 'none';
      const text = n > 99 ? '99+' : String(n);
      if (chip.count.textContent !== text) chip.count.textContent = text;
      if (n > this.lastCounts[kind]) {
        // Re-trigger the pop animation for a fresh alert of this kind.
        chip.btn.classList.remove('ba-pop');
        void chip.btn.offsetWidth;
        chip.btn.classList.add('ba-pop');
      }
      this.lastCounts[kind] = n;
    }
  }

  private syncChipActive(): void {
    for (const [kind, chip] of this.chipEls) {
      chip.btn.classList.toggle('ba-active', this.focusKind === kind && this.focusKey !== null);
    }
  }

  private syncFocus(nowMs: number): void {
    if (!this.focusKey || !this.focusKind || !this.summary) return;
    const list = this.summary.byKind[this.focusKind];
    const live = list.find((t) => t.key === this.focusKey);
    if (live) {
      this.focusTarget = live;
      this.resolvedAtMs = 0;
      this.renderCard();
      return;
    }
    // The focused alert went away (fixed, rebuilt or destroyed): flash a confirmation, then
    // move to the next one of the same kind or hand the camera back.
    if (this.resolvedAtMs === 0) {
      this.resolvedAtMs = nowMs;
      this.renderCard(true);
      return;
    }
    if (nowMs - this.resolvedAtMs < RESOLVED_HOLD_MS) return;
    if (list.length > 0) this.focusTo(list[0]);
    else this.close();
  }

  private cardAction(t: BaseAlertTarget | null): CardAction | null {
    if (!t) return null;
    if (t.kind === 'fire' && t.uid) {
      return { html: '🧯 抢修灭火', action: { kind: 'extinguish', uid: t.uid }, disabled: false, tone: 'btn-danger', hint: '灭火后设施回复少量耐久' };
    }
    if (t.kind === 'outage' && t.uid) {
      return { html: '🔌 重新接电', action: { kind: 'rewire', uid: t.uid, label: t.label }, disabled: false, tone: 'btn-upgrade', hint: '进入连线模式，再点一座发电设施' };
    }
    if (t.kind === 'stalled') {
      return { html: '', action: null, disabled: true, tone: '', hint: '停机会自动恢复；靠近的炮台先清掉冰鱼 / 酸鱼' };
    }
    if (t.target === 'tile') {
      const cost = RAFT_GRID_CONFIG.repairCost;
      const ok = affordable(this.storage, cost);
      return { html: `🪵 修补 <small>${costLabel(cost)}</small>`, action: { kind: 'repair-tile', gx: t.gx, gz: t.gz }, disabled: !ok, tone: ok ? 'btn-warm' : '', hint: ok ? '' : '材料不足' };
    }
    if (t.target === 'wall' && t.uid) {
      const cost = t.wallKind ? WALL_DEFS[t.wallKind].repairCost : [];
      const ok = affordable(this.storage, cost);
      return { html: `🧱 修补 <small>${costLabel(cost)}</small>`, action: { kind: 'repair-wall', uid: t.uid }, disabled: !ok, tone: ok ? 'btn-warm' : '', hint: ok ? '' : '材料不足' };
    }
    return { html: '👷 派俘虏维护', action: { kind: 'maintain' }, disabled: false, tone: 'btn-warm', hint: '设施耐久靠俘虏「维护」工作恢复' };
  }

  private renderCard(resolved = false): void {
    const t = this.focusTarget;
    if (!t || !this.focusKind) {
      this.cardEl.style.display = 'none';
      return;
    }
    const list = this.summary?.byKind[this.focusKind] ?? [];
    const idx = list.findIndex((it) => it.key === t.key);
    const meta = BASE_ALERT_META[t.kind];
    const act = resolved ? null : this.cardAction(t);
    const sig = [resolved ? 1 : 0, t.key, t.detail, Math.round(t.ratio * 20), idx, list.length, act?.disabled ? 1 : 0].join('|');
    if (sig === this.lastCardSig) return;
    this.lastCardSig = sig;
    const pct = Math.round(t.ratio * 100);
    const hpTone = pct <= 25 ? 'low' : pct <= 50 ? 'mid' : 'ok';
    const pos = idx >= 0 ? `${idx + 1}/${list.length}` : '';
    const actionHtml = resolved
      ? '<span class="ba-resolved">✅ 已处理</span>'
      : act?.html
        ? `<button type="button" class="btn btn-sm ${act.tone} ba-act" data-testid="alert-card-action" ${act.disabled ? 'disabled' : ''}>${act.html}</button>`
        : '';
    const nextHtml = list.length > 1 && !resolved ? '<button type="button" class="btn btn-sm ba-next" data-testid="alert-card-next">下一个 ›</button>' : '';
    this.cardEl.dataset.kind = t.kind;
    this.cardEl.classList.toggle('ba-card-resolved', resolved);
    this.cardEl.innerHTML = `
      <div class="ba-card-head">
        <span class="ba-card-ico">${meta.icon}</span>
        <b class="ba-card-title">${escapeHtml(t.label)}</b>
        ${pos ? `<span class="ba-card-idx">${pos}</span>` : ''}
        <button type="button" class="ba-close" title="关闭（Esc）" aria-label="关闭">✕</button>
      </div>
      <div class="ba-card-detail">${escapeHtml(t.detail)}</div>
      <div class="ba-card-hp ba-hp-${hpTone}"><i style="width:${pct}%"></i></div>
      <div class="ba-card-actions">${actionHtml}${nextHtml}</div>
      ${act?.hint && !resolved ? `<div class="ba-card-hint">${escapeHtml(act.hint)}</div>` : ''}
    `;
    this.cardEl.style.display = 'block';
  }
}
