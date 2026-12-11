import type { DrawerRenderContext } from './drawerPatch.ts';
import { ITEMS } from '../../../shared/config/items.ts';
import { calcStacksValue, calcStacksWeightKg } from '../../../shared/sim/inventory.ts';
import type { AuthoritativeWorldSnapshot } from '../../../shared/types.ts';
import { renderItemIconHtml } from '../comicIcons.ts';

export function renderBagDrawer(snap: AuthoritativeWorldSnapshot, ctx: DrawerRenderContext): string {
  const bw = calcStacksWeightKg(snap.selfInventory.backpack);
  const inShelter = snap.mode === 'SHELTER';
  const bpRows = snap.selfInventory.backpack
    .map((s) => {
      const def = ITEMS[s.itemId];
      const canUse =
        def.restoreHp || def.restoreHunger || def.restoreThirst || def.restoreOxygen;
      return `<div class="drawer-row">
        <div class="row-item-title">${renderItemIconHtml(s.itemId, 34)}<div><b>${def.name}×${s.qty}</b><div class="dim">${(def.weightKg * s.qty).toFixed(1)}kg</div></div></div>
        <div class="row-btns">
          ${canUse ? `<button type="button" class="btn btn-sm btn-ok" data-act="use-item" data-item="${s.itemId}" data-storage="0">使用</button>` : ''}
          ${snap.selfGear.securePodSlots > 0 ? `<button type="button" class="btn btn-sm" data-act="move-item" data-from="backpack" data-to="securePod" data-item="${s.itemId}">入安全箱</button>` : ''}
          ${inShelter ? `<button type="button" class="btn btn-sm btn-primary" data-act="move-item" data-from="backpack" data-to="storage" data-item="${s.itemId}">存仓库</button>` : ''}
        </div>
      </div>`;
    })
    .join('');

  const podRows = snap.selfInventory.securePod
    .map((s) => {
      const def = ITEMS[s.itemId];
      return `<div class="drawer-row">
        <div class="row-item-title">${renderItemIconHtml(s.itemId, 32)}<span>🔒 ${def.name}×${s.qty}</span></div>
        <button type="button" class="btn btn-sm" data-act="move-item" data-from="securePod" data-to="backpack" data-item="${s.itemId}">取出</button>
      </div>`;
    })
    .join('');

  const storageRows = snap.shelter.storage
    .map((s) => {
      const def = ITEMS[s.itemId];
      const canUse =
        def.restoreHp || def.restoreHunger || def.restoreThirst || def.restoreOxygen;
      return `<div class="drawer-row">
        <div class="row-item-title">${renderItemIconHtml(s.itemId, 34)}<span><b>${def.name}</b>×${s.qty}</span></div>
        <div class="row-btns">
          ${inShelter && canUse ? `<button type="button" class="btn btn-sm btn-ok" data-act="use-item" data-item="${s.itemId}" data-storage="1">使用</button>` : ''}
          ${inShelter ? `<button type="button" class="btn btn-sm btn-primary" data-act="move-item" data-from="storage" data-to="backpack" data-item="${s.itemId}">带出海</button>` : ''}
        </div>
      </div>`;
    })
    .join('');

  return `
    <div class="drawer-head">
      <b>🎒 背包 (${bw}/${snap.selfInventory.maxWeightKg}kg) & 安全箱 (${snap.selfInventory.securePod.length}/${snap.selfGear.securePodSlots})</b>
      <button type="button" class="btn btn-sm" data-act="close-drawer">✕</button>
    </div>
    <div class="drawer-sec"><b>随身背包</b>${bpRows || '<div class="dim">空背包</div>'}</div>
    <div class="drawer-sec"><b>密封安全箱（死亡保底不掉）</b>${podRows || '<div class="dim">空</div>'}</div>
    <div class="drawer-sec"><b>庇护所团队仓库（总价值 ${calcStacksValue(snap.shelter.storage)}）</b>${storageRows || '<div class="dim">仓库为空</div>'}</div>
  `;
}
