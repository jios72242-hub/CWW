import type { LampVariety } from '../../../shared/config/lamps.ts';

/** Shared render context handed to every drawer HTML generator. */
export interface DrawerRenderContext {
  buildCategory: 'deck' | 'attack' | 'defense' | 'development' | 'built';
  quickBuildAnchor: { gx: number; gz: number } | null;
  selectedCaptives: Set<string>;
  /** Variety the next jellyfish lamp will be built as. */
  lampVariety: LampVariety;
}

/**
 * Applies `html` to `container` as a per-child patch instead of a full `innerHTML` reset.
 *
 * Top-level children whose serialized markup is unchanged keep their live DOM node, so a
 * 20 Hz snapshot refresh no longer resets the drawer scroll position, drops hover/focus
 * state, or swaps a button out between `pointerdown` and `click` (which used to swallow
 * taps on mobile).
 */
export function patchDrawerHtml(container: HTMLElement, html: string): void {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const next = Array.from(tpl.content.children);
  const cur = Array.from(container.children);
  for (let i = 0; i < next.length; i++) {
    const nextEl = next[i];
    const curEl = cur[i];
    if (!curEl) {
      container.appendChild(nextEl);
      continue;
    }
    if (curEl.outerHTML === nextEl.outerHTML) continue;
    container.replaceChild(nextEl, curEl);
  }
  for (let i = next.length; i < cur.length; i++) {
    cur[i].remove();
  }
}
