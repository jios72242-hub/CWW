/**
 * Quick tactical phrases and emotes. Clients only ever send an id from this whitelist, so there is
 * no free text to moderate; the server rate-limits and relays it through the room snapshot.
 */

export interface QuickChatPhrase {
  id: string;
  icon: string;
  text: string;
  /** Emotes render as a big single glyph bubble instead of a text pill. */
  emote?: boolean;
  tone: 'ok' | 'info' | 'warn' | 'danger';
}

export const QUICK_CHAT_PHRASES: readonly QuickChatPhrase[] = [
  { id: 'ok', icon: '👌', text: '收到！', tone: 'ok' },
  { id: 'follow', icon: '🚤', text: '跟我来', tone: 'info' },
  { id: 'wait', icon: '✋', text: '等等我', tone: 'info' },
  { id: 'loot', icon: '💎', text: '这边有好货', tone: 'ok' },
  { id: 'danger', icon: '🦈', text: '小心，有怪！', tone: 'danger' },
  { id: 'help', icon: '🆘', text: '救命啊！', tone: 'danger' },
  { id: 'extract', icon: '🟢', text: '撤了撤了', tone: 'warn' },
  { id: 'thanks', icon: '🙏', text: '谢啦老铁', tone: 'ok' },
  { id: 'emo_laugh', icon: '😂', text: '哈哈哈', emote: true, tone: 'info' },
  { id: 'emo_thumb', icon: '👍', text: '点赞', emote: true, tone: 'ok' },
  { id: 'emo_shock', icon: '😱', text: '卧槽', emote: true, tone: 'warn' },
  { id: 'emo_fire', icon: '🔥', text: '燃起来了', emote: true, tone: 'warn' },
  { id: 'emo_strong', icon: '💪', text: '包在我身上', emote: true, tone: 'info' },
  { id: 'emo_cry', icon: '😭', text: '血亏', emote: true, tone: 'info' }
];

export const QUICK_CHAT_BY_ID: ReadonlyMap<string, QuickChatPhrase> = new Map(
  QUICK_CHAT_PHRASES.map((p) => [p.id, p])
);

/** How long a bubble stays above the speaker. */
export const QUICK_CHAT_TTL_SEC = 4;
/** Minimum gap between two phrases from one player (server-enforced). */
export const QUICK_CHAT_COOLDOWN_MS = 1500;

export function isQuickChatId(id: unknown): id is string {
  return typeof id === 'string' && QUICK_CHAT_BY_ID.has(id);
}
