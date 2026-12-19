import {
  QUICK_CHAT_BY_ID,
  QUICK_CHAT_COOLDOWN_MS,
  QUICK_CHAT_PHRASES,
  QUICK_CHAT_TTL_SEC
} from '../../shared/config/quickChat.ts';
import type { AuthoritativeWorldSnapshot, RoomMemberInfo } from '../../shared/types.ts';
import type { NdcPoint } from './offscreenIndicators.ts';

/**
 * Quick tactical phrases + emotes (docs/QOL_FEEDBACK_PLAN.md C2): a 💬 button (or T) opens a
 * small wheel, 1–8 send a phrase, and every room member's latest phrase floats above their head
 * for 4 s. Only whitelisted ids travel; the server rate-limits and relays them in `members[]`.
 */

export interface QuickChatStart {
  playerId: string;
  phraseId: string;
  /** Seconds the phrase has already been up when this client first saw it. */
  ageSec: number;
}

/** Turns the per-member `quickChat.seq` counters into "new bubble" events. Pure. */
export class QuickChatBubbleTracker {
  private readonly seqByPlayer = new Map<string, number>();
  private readonly out: QuickChatStart[] = [];

  public ingest(members: readonly RoomMemberInfo[]): readonly QuickChatStart[] {
    this.out.length = 0;
    for (const m of members) {
      const chat = m.quickChat;
      if (!chat) continue;
      if (this.seqByPlayer.get(m.playerId) === chat.seq) continue;
      this.seqByPlayer.set(m.playerId, chat.seq);
      if (chat.ageSec >= QUICK_CHAT_TTL_SEC || !QUICK_CHAT_BY_ID.has(chat.phraseId)) continue;
      this.out.push({ playerId: m.playerId, phraseId: chat.phraseId, ageSec: Math.max(0, chat.ageSec) });
    }
    return this.out;
  }

  public reset(): void {
    this.seqByPlayer.clear();
  }
}

export interface QuickChatCallbacks {
  send: (phraseId: string) => void;
  playClick: () => void;
  playPop: () => void;
}

interface Bubble {
  el: HTMLElement;
  bornMs: number;
  lifeMs: number;
  lastText: string;
}

export interface QuickChatOverlayContext {
  snap: AuthoritativeWorldSnapshot;
  project: (x: number, y: number, z: number, out: NdcPoint) => void;
  /** Head-height anchor of a speaker in world space, or null when unknown. */
  speakerPos: (playerId: string) => { x: number; y: number; z: number } | null;
  width: number;
  height: number;
}

const PHRASE_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8'];

export class QuickChatUi {
  public readonly buttonEl: HTMLButtonElement;
  public readonly popoverEl: HTMLElement;
  public readonly bubblesEl: HTMLElement;
  private readonly tracker = new QuickChatBubbleTracker();
  private readonly bubbles = new Map<string, Bubble>();
  private readonly ndc: NdcPoint = { x: 0, y: 0, behind: false };
  private open = false;
  private available = false;
  private cooldownUntilMs = 0;
  private youPlayerId: string | null = null;

  constructor(private readonly cb: QuickChatCallbacks) {
    this.buttonEl = document.createElement('button');
    this.buttonEl.type = 'button';
    this.buttonEl.className = 'qc-btn interactive';
    this.buttonEl.dataset.testid = 'btn-quick-chat';
    this.buttonEl.title = '快捷短语 / 表情（T）';
    this.buttonEl.innerHTML = '<span class="qc-btn-ico">💬</span><i class="qc-cd"></i>';
    this.buttonEl.style.display = 'none';

    this.popoverEl = document.createElement('div');
    this.popoverEl.className = 'qc-popover panel comic-panel interactive';
    this.popoverEl.dataset.testid = 'quick-chat-popover';
    this.popoverEl.style.display = 'none';
    const phrases = QUICK_CHAT_PHRASES.filter((p) => !p.emote);
    const emotes = QUICK_CHAT_PHRASES.filter((p) => p.emote);
    this.popoverEl.innerHTML = `
      <div class="qc-head"><b>快捷短语</b><span class="dim">数字键 1-8 · T 关闭</span></div>
      <div class="qc-grid">
        ${phrases
          .map(
            (p, i) =>
              `<button type="button" class="qc-phrase qc-${p.tone}" data-qc="${p.id}" data-testid="qc-${p.id}"><kbd>${PHRASE_KEYS[i] ?? ''}</kbd><span class="qc-ico">${p.icon}</span><span class="qc-text">${p.text}</span></button>`
          )
          .join('')}
      </div>
      <div class="qc-emotes">
        ${emotes
          .map((p) => `<button type="button" class="qc-emote" data-qc="${p.id}" data-testid="qc-${p.id}" title="${p.text}">${p.icon}</button>`)
          .join('')}
      </div>
    `;

    this.bubblesEl = document.createElement('div');
    this.bubblesEl.className = 'qc-bubbles';
    this.bubblesEl.setAttribute('aria-live', 'polite');

    this.buttonEl.addEventListener('click', () => {
      this.cb.playClick();
      this.setOpen(!this.open);
    });
    this.popoverEl.addEventListener('click', (e) => {
      const btn = (e.target as Element | null)?.closest<HTMLButtonElement>('[data-qc]');
      if (!btn || btn.disabled) return;
      this.sendPhrase(btn.dataset.qc ?? '');
    });
  }

  public get isOpen(): boolean {
    return this.open;
  }

  public setOpen(open: boolean): void {
    const next = open && this.available;
    if (next === this.open) return;
    this.open = next;
    this.popoverEl.style.display = next ? 'block' : 'none';
    this.buttonEl.classList.toggle('qc-btn-open', next);
  }

  /** Keyboard: T toggles; while open 1–8 send, Esc closes. Returns true when consumed. */
  public handleKey(code: string, key: string): boolean {
    if (!this.available) return false;
    if (code === 'KeyT' || key === 't') {
      this.cb.playClick();
      this.setOpen(!this.open);
      return true;
    }
    if (!this.open) return false;
    if (code === 'Escape' || key === 'escape') {
      this.setOpen(false);
      return true;
    }
    const idx = PHRASE_KEYS.indexOf(key);
    if (idx >= 0) {
      const phrase = QUICK_CHAT_PHRASES.filter((p) => !p.emote)[idx];
      if (phrase) this.sendPhrase(phrase.id);
      return true;
    }
    return false;
  }

  private sendPhrase(id: string): void {
    if (!QUICK_CHAT_BY_ID.has(id)) return;
    const now = performance.now();
    if (now < this.cooldownUntilMs) return;
    this.cooldownUntilMs = now + QUICK_CHAT_COOLDOWN_MS;
    this.cb.send(id);
    this.setOpen(false);
    // Restart the cooldown sweep on the button.
    this.buttonEl.classList.remove('qc-cooling');
    void this.buttonEl.offsetWidth;
    this.buttonEl.classList.add('qc-cooling');
  }

  /** Snapshot-rate update: availability (≥ 2 people online) and new bubbles. */
  public syncSnapshot(snap: AuthoritativeWorldSnapshot | null): void {
    const online = snap ? snap.members.filter((m) => m.online).length : 0;
    const available = online >= 2;
    if (available !== this.available) {
      this.available = available;
      this.buttonEl.style.display = available ? '' : 'none';
      if (!available) this.setOpen(false);
    }
    if (!snap) return;
    this.youPlayerId = snap.youPlayerId;
    const starts = this.tracker.ingest(snap.members);
    for (const s of starts) this.spawnBubble(s);
  }

  private spawnBubble(s: QuickChatStart): void {
    const phrase = QUICK_CHAT_BY_ID.get(s.phraseId);
    if (!phrase) return;
    let b = this.bubbles.get(s.playerId);
    if (!b) {
      const el = document.createElement('div');
      el.className = 'qc-bubble';
      this.bubblesEl.append(el);
      b = { el, bornMs: 0, lifeMs: 0, lastText: '' };
      this.bubbles.set(s.playerId, b);
    }
    const lifeMs = Math.max(600, (QUICK_CHAT_TTL_SEC - s.ageSec) * 1000);
    b.bornMs = performance.now();
    b.lifeMs = lifeMs;
    const html = phrase.emote
      ? `<div class="qc-b-body"><span class="qc-b-emote">${phrase.icon}</span></div>`
      : `<div class="qc-b-body"><span class="qc-b-ico">${phrase.icon}</span><span class="qc-b-text">${phrase.text}</span></div>`;
    b.el.className = `qc-bubble qc-b-${phrase.tone}${phrase.emote ? ' qc-b-emoji' : ''}${s.playerId === this.youPlayerId ? ' qc-b-self' : ''}`;
    b.el.innerHTML = html;
    // Re-trigger the pop-in animation for a repeated phrase.
    b.el.classList.remove('qc-b-pop');
    void b.el.offsetWidth;
    b.el.classList.add('qc-b-pop');
    if (s.playerId !== this.youPlayerId) this.cb.playPop();
  }

  /** Frame-rate update: keeps bubbles pinned above the speakers' heads. */
  public syncOverlay(ctx: QuickChatOverlayContext): void {
    if (this.bubbles.size === 0) return;
    const now = performance.now();
    for (const [playerId, b] of this.bubbles) {
      const age = now - b.bornMs;
      if (age >= b.lifeMs) {
        b.el.remove();
        this.bubbles.delete(playerId);
        continue;
      }
      const pos = ctx.speakerPos(playerId);
      if (!pos) {
        b.el.style.opacity = '0';
        continue;
      }
      ctx.project(pos.x, pos.y, pos.z, this.ndc);
      const sx = (this.ndc.x * 0.5 + 0.5) * ctx.width;
      const sy = (-this.ndc.y * 0.5 + 0.5) * ctx.height;
      const visible = !this.ndc.behind && sx > -40 && sx < ctx.width + 40 && sy > -40 && sy < ctx.height + 40;
      const fade = Math.min(1, (b.lifeMs - age) / 380);
      b.el.style.opacity = visible ? fade.toFixed(2) : '0';
      if (visible) b.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`;
    }
  }

  public clear(): void {
    for (const b of this.bubbles.values()) b.el.remove();
    this.bubbles.clear();
    this.tracker.reset();
    this.setOpen(false);
  }
}
