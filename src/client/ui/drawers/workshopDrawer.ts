import type { DrawerRenderContext } from './drawerPatch.ts';
import { FISH_CATALOG, FISH_SPECIES_ORDER, fishRarityColor } from '../../../shared/config/fishCatalog.ts';
import { canUpgradeGear, gearUnlockText } from '../../../shared/config/progression.ts';
import { CRAFT_RECIPES, GEAR_REPAIR_COST, GEAR_UPGRADE_RECIPES, ITEMS } from '../../../shared/config/items.ts';
import { BOAT_TIER_CONFIG, boatTierConfig } from '../../../shared/config/timeAndSurvival.ts';
import { countItemInStacks } from '../../../shared/sim/inventory.ts';
import type { AuthoritativeWorldSnapshot } from '../../../shared/types.ts';
import { HOOK_SLING_ICON_URL, renderItemIconHtml, TUB_BOAT_ICON_URL, WEAPON_ICON_URLS } from '../comicIcons.ts';

export function renderWorkshopDrawer(snap: AuthoritativeWorldSnapshot, ctx: DrawerRenderContext): string {
const g = snap.selfGear;
const crateQty = countItemInStacks(snap.shelter.storage, 'sealed_crate');
const fishCaught = snap.shelter.fishCaught ?? {};
const fishCodexRows = FISH_SPECIES_ORDER.map((id) => {
  const fish = FISH_CATALOG[id];
  const count = fishCaught[id] ?? 0;
  const hint =
    id === 'bulb_angler'
      ? '河豚造氧机相邻 35%'
      : id === 'golden_koi_king'
        ? '黄金马桶相邻 5%'
        : id === 'volt_eel'
          ? '雷暴 25%'
          : id === 'scrap_shark'
            ? '外海威胁'
            : '养鱼区常规';
  return `<div class="fish-codex-item ${count > 0 ? 'caught' : ''}">
    <span class="fish-codex-dot" style="background:${fishRarityColor(fish.rarity)}"></span>
    <div><b>${fish.name}</b><div class="dim">${hint} · 已收获 ${count}</div></div>
    <span class="fish-codex-price">${fish.basePrice}</span>
  </div>`;
}).join('');
const progression = snap.shelter.progression ?? { level: 1, xp: 0, totalXp: 0, campLevel: 1 };
const boatLv = (g.boatLevel ?? 1) as 1 | 2 | 3 | 4;
const activeBoatCfg = boatTierConfig(boatLv);
const shipyardStepsHtml = ([1, 2, 3, 4] as const)
  .map((lv) => {
    const spec = BOAT_TIER_CONFIG[lv];
    const stateCls = lv < boatLv ? 'owned' : lv === boatLv ? 'active' : '';
    return `<div class="shipyard-step ${stateCls}">
      <div class="shipyard-step-lv">Lv.${lv}</div>
      <b>${spec.subtitle}</b>
      <span>耐久${spec.maxHullHp} · +${spec.loadBonusKg}kg</span>
    </div>`;
  })
  .join('');
const boatUpgradeRows = GEAR_UPGRADE_RECIPES.filter((r) => r.kind === 'boat')
  .map((r) => {
    const levelLocked = !canUpgradeGear(progression, 'boat', r.targetLevel);
    const costTxt = r.costs.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join(' ');
    const alreadyOwned = boatLv >= r.targetLevel;
    const needsPrevTier = r.targetLevel > boatLv + 1;
    const disabled = alreadyOwned || needsPrevTier || levelLocked;
    const btnText = levelLocked
      ? `🔒 ${gearUnlockText('boat', r.targetLevel)}`
      : alreadyOwned
        ? '✓ 已改装'
        : needsPrevTier
          ? `需先 Lv${r.targetLevel - 1}`
          : '⚓ 改装升级';
    const spec = BOAT_TIER_CONFIG[r.targetLevel as 1 | 2 | 3 | 4];
    return `<div class="drawer-row">
      <div class="row-item-title"><img src="${TUB_BOAT_ICON_URL}" alt="${r.title}" width="36" height="36" class="comic-sprite-icon" /><div><b>Lv.${r.targetLevel} ${spec.name}</b><div class="dim">${spec.perkSummary}</div><div class="dim">${costTxt}</div>${
        levelLocked ? `<div class="dim warn">🔒 船长 ${gearUnlockText('boat', r.targetLevel)}</div>` : ''
      }</div></div>
      <button type="button" class="btn btn-sm btn-upgrade" data-act="upgrade-gear" data-id="boat:${r.targetLevel}" ${disabled ? 'disabled' : ''}>${btnText}</button>
    </div>`;
  })
  .join('');

const gearRows = GEAR_UPGRADE_RECIPES.filter((r) => r.kind !== 'boat').map((r) => {
  const levelLocked = !canUpgradeGear(progression, r.kind, r.targetLevel);
  const costTxt = r.costs.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join(' ');
  const iconUrl =
    r.kind === 'weapon'
      ? WEAPON_ICON_URLS[Math.min(3, r.targetLevel) as 1 | 2 | 3]
      : r.kind === 'hook'
        ? HOOK_SLING_ICON_URL
        : '';
  const iconHtml = iconUrl
    ? `<img src="${iconUrl}" alt="${r.title}" width="36" height="36" class="comic-sprite-icon" />`
    : r.kind === 'oxygen'
      ? renderItemIconHtml('oxygen_canister', 34)
      : renderItemIconHtml('treasure_cask', 34);
  const hookLocked = r.kind === 'hook' && r.targetLevel === 2 && !snap.unlockedHookLv2;
  const currentLv =
    r.kind === 'hook'
      ? g.hookLevel
      : r.kind === 'oxygen'
        ? g.oxygenLevel
        : r.kind === 'weapon'
          ? g.weaponLevel
          : Math.max(1, g.securePodSlots);
  const alreadyOwned = currentLv >= r.targetLevel;
  const needsPrevTier = r.kind !== 'securePod' && r.targetLevel > currentLv + 1;
  const disabled = hookLocked || alreadyOwned || needsPrevTier || levelLocked;
  const btnText = levelLocked
    ? `🔒 ${gearUnlockText(r.kind, r.targetLevel)}`
    : alreadyOwned
      ? '✓ 已升级'
      : hookLocked
        ? '未解锁'
        : needsPrevTier
          ? `需先 Lv${r.targetLevel - 1}`
          : '⬆ 升级';
  const gearLevel = r.targetLevel - 1;
  const gearStars = `${'★'.repeat(gearLevel)}${'☆'.repeat(3 - gearLevel)}`;
  return `<div class="drawer-row">
    <div class="row-item-title">${iconHtml}<div><b>${r.title}</b><div class="evo-line"><span class="level-stars">${gearStars}</span><span class="evo-badge">Lv${gearLevel} ▸ Lv${r.targetLevel}</span></div><div class="dim">${costTxt}</div>${
      hookLocked
        ? '<div class="dim warn">🔒 需要先让净水器产出并收取一份淡水</div>'
        : levelLocked
          ? `<div class="dim warn">🔒 船长 ${gearUnlockText(r.kind, r.targetLevel)}</div>`
          : ''
    }</div></div>
    <button type="button" class="btn btn-sm btn-upgrade" data-act="upgrade-gear" data-id="${r.kind}:${r.targetLevel}" ${disabled ? 'disabled' : ''}>${btnText}</button>
  </div>`;
}).join('');

const craftRows = CRAFT_RECIPES.map((r) => {
  const costTxt = r.inputs.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join(' ');
  return `<div class="drawer-row">
    <div class="row-item-title">${renderItemIconHtml(r.output.itemId, 34)}<div><b>${r.name}</b><div class="dim">${costTxt}</div></div></div>
    <button type="button" class="btn btn-sm btn-primary" data-act="craft" data-id="${r.id}">制作</button>
  </div>`;
}).join('');

return `
  <div class="drawer-head">
    <b>🛠 河豚整备工坊 (船Lv${g.boatLevel ?? 1} · 钩Lv${g.hookLevel} · 气瓶Lv${g.oxygenLevel} · 武器Lv${g.weaponLevel} · 安全箱${g.securePodSlots}格 · 耐久${g.durability}/${g.maxDurability})</b>
    <button type="button" class="btn btn-sm" data-act="close-drawer">✕</button>
  </div>
  <div style="margin-bottom:8px">
    <button type="button" class="btn btn-sm btn-ok" data-act="repair-gear">
      修复装备耐久 (${GEAR_REPAIR_COST.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join(' ')})
    </button>
  </div>
  <div class="drawer-sec">
    <b>📦 拆未鉴定密封箱</b>
    <div class="drawer-row">
      <div class="row-item-title">${renderItemIconHtml('sealed_crate', 34)}<div><b>未鉴定密封箱 ×${crateQty}</b><div class="dim">60% 稀有材料 · 25% 意外惊喜 · 15% 红螃蟹夹人整蛊</div></div></div>
      <button type="button" class="btn btn-sm btn-warm" data-act="open-crate" data-testid="btn-open-crate" ${crateQty > 0 ? '' : 'disabled'}>拆箱</button>
    </div>
  </div>
  <div class="drawer-sec">
    <b>🐟 鱼类图鉴（${FISH_SPECIES_ORDER.filter((id) => (fishCaught[id] ?? 0) > 0).length}/8）</b>
    <div class="fish-codex">${fishCodexRows}</div>
  </div>
  <div class="drawer-sec">
    <b>⚓ 船坞船艇改装路线（当前 Lv.${boatLv} ${activeBoatCfg.name}）</b>
    <div class="dim" style="margin-bottom:4px">耐久 ${activeBoatCfg.maxHullHp} · 承伤分摊 ${Math.round(activeBoatCfg.hullDamageShare * 100)}% · 航速 ×${activeBoatCfg.speedMult.toFixed(2)} · 声呐 ${activeBoatCfg.sonarRadius}m · ${activeBoatCfg.perkSummary}</div>
    <div class="shipyard-track">${shipyardStepsHtml}</div>
    ${boatUpgradeRows}
  </div>
  <div class="drawer-sec"><b>DIY 武器与潜航装备升级</b>${gearRows}</div>
  <div class="drawer-sec"><b>补给加工</b>${craftRows}</div>
`;
}
