import type { TransportStatus } from '../net/transport.ts';

/**
 * Flicker-free reconnect indicator (docs/QOL_FEEDBACK_PLAN.md C3).
 *  - A blip shorter than 0.7 s never shows anything.
 *  - Once shown it stays at least 1.2 s, with the attempt number, the retry countdown and how
 *    many actions are queued to send.
 *  - Recovery flips it to "已重新连接" for 1.4 s, then it fades out. Only opacity animates, so
 *    nothing else on the HUD shifts.
 */

export const PILL_SHOW_DELAY_MS = 700;
export const PILL_MIN_VISIBLE_MS = 1200;
export const PILL_OK_HOLD_MS = 1400;

export interface PillView {
  visible: boolean;
  tone: 'warn' | 'ok';
  text: string;
}

export class ReconnectPillModel {
  private status: TransportStatus | null = null;
  private downSinceMs: number | null = null;
  private shownAtMs: number | null = null;
  private recoveredAtMs: number | null = null;
  private readonly view: PillView = { visible: false, tone: 'warn', text: '' };

  public setStatus(status: TransportStatus, nowMs: number): void {
    this.status = status;
    const down = status.everConnected && (status.state === 'reconnecting' || status.state === 'connecting');
    if (status.state === 'offline') {
      this.downSinceMs = null;
      this.shownAtMs = null;
      this.recoveredAtMs = null;
      return;
    }
    if (down) {
      if (this.downSinceMs === null) this.downSinceMs = nowMs;
      this.recoveredAtMs = null;
      return;
    }
    if (status.state === 'online') {
      if (this.shownAtMs !== null) {
        if (this.recoveredAtMs === null) this.recoveredAtMs = nowMs;
      } else {
        // Recovered before the pill ever appeared: nothing to show.
        this.downSinceMs = null;
      }
    }
  }

  public getView(nowMs: number): PillView {
    const v = this.view;
    if (this.recoveredAtMs !== null && this.shownAtMs !== null) {
      const until = Math.max(this.recoveredAtMs + PILL_OK_HOLD_MS, this.shownAtMs + PILL_MIN_VISIBLE_MS);
      if (nowMs < until) {
        v.visible = true;
        v.tone = 'ok';
        v.text = '✅ 已重新连接';
        return v;
      }
      this.downSinceMs = null;
      this.shownAtMs = null;
      this.recoveredAtMs = null;
    }
    if (this.downSinceMs !== null && this.status) {
      if (this.shownAtMs === null && nowMs - this.downSinceMs < PILL_SHOW_DELAY_MS) {
        v.visible = false;
        return v;
      }
      if (this.shownAtMs === null) this.shownAtMs = nowMs;
      const s = this.status;
      let text = s.attempt > 0 ? `📡 连接中断 · 正在重连（第 ${s.attempt} 次）` : '📡 连接中断 · 正在重连';
      if (s.nextRetryAtMs !== null) {
        const secs = Math.max(0, (s.nextRetryAtMs - nowMs) / 1000);
        if (secs >= 0.15) text += ` · ${secs.toFixed(1)}s`;
      }
      if (s.queued > 0) text += ` · ${s.queued} 个操作待发送`;
      v.visible = true;
      v.tone = 'warn';
      v.text = text;
      return v;
    }
    v.visible = false;
    return v;
  }
}

/** DOM side of the pill: one fixed element, opacity-only transitions. */
export class NetStatusPill {
  public readonly el: HTMLElement;
  private readonly textEl: HTMLElement;
  private readonly model = new ReconnectPillModel();
  private lastText = '';
  private lastTone = '';
  private lastVisible = false;

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'net-pill';
    this.el.dataset.testid = 'net-status-pill';
    this.el.setAttribute('role', 'status');
    this.el.innerHTML = '<i class="net-pill-dot"></i><span class="net-pill-text"></span>';
    this.textEl = this.el.querySelector('.net-pill-text') as HTMLElement;
  }

  public setStatus(status: TransportStatus): void {
    this.model.setStatus(status, performance.now());
  }

  public update(nowMs = performance.now()): void {
    const v = this.model.getView(nowMs);
    if (v.visible !== this.lastVisible) {
      this.lastVisible = v.visible;
      this.el.classList.toggle('net-pill-on', v.visible);
    }
    if (!v.visible) return;
    if (v.tone !== this.lastTone) {
      this.lastTone = v.tone;
      this.el.classList.toggle('net-pill-ok', v.tone === 'ok');
    }
    if (v.text !== this.lastText) {
      this.lastText = v.text;
      this.textEl.textContent = v.text;
    }
  }

  public reset(): void {
    this.model.setStatus({ state: 'offline', attempt: 0, nextRetryAtMs: null, queued: 0, everConnected: false }, performance.now());
    this.update();
  }
}
