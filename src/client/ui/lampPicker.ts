import { LAMP_LABELS, OPEN_LAMP_VARIETIES, type LampVariety } from '../../shared/config/lamps.ts';
import { renderLampIconHtml } from './comicIcons.ts';

/**
 * One button per variety on offer, drawn as the lamp itself because they differ in shape as well as
 * colour. `attrs` tells the surrounding panel what a click means.
 */
export function renderLampPicker(current: LampVariety, attrs: string): string {
  const choices = OPEN_LAMP_VARIETIES.map(
    (v) =>
      `<button type="button" class="lamp-choice" ${attrs} data-lamp="${v}" aria-pressed="${v === current}">${renderLampIconHtml(v, 30)}<span>${LAMP_LABELS[v].name}</span></button>`
  ).join('');
  return `<div class="lamp-picker" role="group" aria-label="水母灯花色">${choices}</div>`;
}
