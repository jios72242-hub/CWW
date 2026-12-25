import type { DrawerRenderContext } from './drawerPatch.ts';
import { BUILDING_CATEGORY, BUILDING_ORDER, BUILDINGS, RAFT_GRID_CONFIG, nextBuildingLevel } from '../../../shared/config/buildings.ts';
import { formatBuildingStats } from '../../../shared/config/buildingStats.ts';
import { BARRICADE_CONFIG } from '../../../shared/config/barricades.ts';
import { ADJACENCY_RULES, computeAdjacency } from '../../../shared/config/adjacency.ts';
import { buildingUnlockText, isBuildingUnlocked } from '../../../shared/config/progression.ts';
import { WALL_DEFS, WALL_ORDER } from '../../../shared/config/walls.ts';
import { ITEMS } from '../../../shared/config/items.ts';
import { countItemInStacks, hasRequiredItems } from '../../../shared/sim/inventory.ts';
import { isAdjacentToRaft } from '../../../shared/sim/shelterSim.ts';
import {
  listWallBatchGroups,
  planTileBatchReinforce,
  type BatchUpgradePlan
} from '../../../shared/sim/shelterOps.ts';
import type { AuthoritativeWorldSnapshot, ItemStack } from '../../../shared/types.ts';
import { RAFT_TILE_ICON_URLS, renderBuildingIconHtml, renderItemIconHtml, renderLampIconHtml, renderWallIconHtml, uiIcon } from '../comicIcons.ts';
import { renderEcologyChip, renderEcologyNote } from '../ecologyNote.ts';
import { coralStats, renderGuardChip, renderGuardNote } from '../guardNote.ts';
import { renderLampPicker } from '../lampPicker.ts';
import { DEFAULT_LAMP_VARIETY, LAMP_LABELS } from '../../../shared/config/lamps.ts';

function costText(cost: readonly ItemStack[]): string {
  return cost.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join(' ');
}

/** One "upgrade every piece of this kind at this level" row with its affordable share. */
function batchRow(params: {
  icon: string;
  title: string;
  plan: BatchUpgradePlan<unknown>;
  act: string;
  data: string;
  testId: string;
}): string {
  const { plan } = params;
  const pct = Math.round((plan.affordable / Math.max(1, plan.total)) * 100);
  const all = plan.affordable >= plan.total;
  const label =
    plan.affordable === 0
      ? '材料不足'
      : all
        ? `全部升级 ×${plan.total}`
        : `升级 ${plan.affordable}/${plan.total}`;
  const spend = plan.affordable > 0 ? `本次消耗 ${costText(plan.costAffordable)}` : `每次 ${costText(plan.costEach)}`;
  return `<div class="batch-row">
      ${params.icon}
      <div class="batch-main">
        <div class="batch-title"><b>${params.title}</b><span class="batch-count">${plan.total} 处</span></div>
        <div class="batch-meter" role="presentation"><i style="width:${pct}%"></i></div>
        <div class="dim batch-cost">${spend}${all ? '' : ' · 先升耐久最低的'}</div>
      </div>
      <button type="button" class="btn btn-sm ${all ? 'btn-upgrade' : 'btn-warm'}" data-act="${params.act}" ${params.data} data-testid="${params.testId}" ${
        plan.affordable === 0 ? 'disabled' : ''
      }>${plan.affordable === 0 ? label : `${uiIcon('arrowUp', 13)} ${label}`}</button>
    </div>`;
}

export function renderBuildDrawer(snap: AuthoritativeWorldSnapshot, ctx: DrawerRenderContext): string {
  let nextExpand: { gx: number; gz: number } | null = null;
  for (let gx = RAFT_GRID_CONFIG.minCoord; gx <= RAFT_GRID_CONFIG.maxCoord; gx++) {
    for (let gz = RAFT_GRID_CONFIG.minCoord; gz <= RAFT_GRID_CONFIG.maxCoord; gz++) {
      if (!nextExpand && isAdjacentToRaft(snap.shelter, gx, gz)) {
        nextExpand = { gx, gz };
      }
    }
  }
  const canUpgradeLv2 = hasRequiredItems(snap.shelter.storage, RAFT_GRID_CONFIG.reinforceCost);
  const canUpgradeLv3 = hasRequiredItems(snap.shelter.storage, RAFT_GRID_CONFIG.reinforceCostLv3);
  const upgradeableTile =
    (canUpgradeLv2 ? snap.shelter.tiles.find((t) => t.tier === 1) : undefined) ??
    (canUpgradeLv3 ? snap.shelter.tiles.find((t) => t.tier === 2) : undefined) ??
    snap.shelter.tiles.find((t) => t.tier === 1) ??
    snap.shelter.tiles.find((t) => t.tier === 2);

  const buildingCards = BUILDING_ORDER.filter(
    (kind) => BUILDING_CATEGORY[kind] === ctx.buildCategory
  )
    .map((kind) => {
    const def = BUILDINGS[kind];
    const progression = snap.shelter.progression ?? { level: 1, xp: 0, totalXp: 0, campLevel: 1 };
    const unlocked = isBuildingUnlocked(kind, progression);
    const costTxt = def.buildCosts
      .map((c) => {
        const owned = countItemInStacks(snap.shelter.storage, c.itemId);
        return `${ITEMS[c.itemId].name} ${owned}/${c.qty}`;
      })
      .join(' ');
    const missing = def.buildCosts
      .map((c) => ({ c, owned: countItemInStacks(snap.shelter.storage, c.itemId) }))
      .filter((entry) => entry.owned < entry.c.qty)
      .map((entry) => `${ITEMS[entry.c.itemId].name}还差 ${entry.c.qty - entry.owned}`);
    return `<div class="drawer-row ${unlocked ? '' : 'drawer-row-locked'}">
      <div class="row-item-title">
        ${kind === 'jellyfish_lamp' ? renderLampIconHtml(ctx.lampVariety, 40) : renderBuildingIconHtml(kind, 1, 40)}
        <div>
          <b>${def.name}</b> ${kind === 'camp_core' ? '<span class="chip chip-gold">占 2×2</span>' : ''} ${def.requiresEdgeWater ? '<span class="chip">需临海</span>' : ''}
          ${unlocked ? '' : `<span class="chip chip-locked">${uiIcon('lock', 12)} ${buildingUnlockText(kind)}</span>`}
          ${def.comboHint ? `<div class="dim combo-hint">${uiIcon('link', 13)} ${def.comboHint}</div>` : ''}
          <div class="dim">${costTxt}</div>
          ${kind === 'jellyfish_lamp' && unlocked ? renderLampPicker(ctx.lampVariety, 'data-act="select-lamp"') : ''}
          ${unlocked && missing.length ? `<div class="dim warn">还差 ${missing.join('、')}；出航打捞可获得</div>` : ''}
        </div>
      </div>
      <div class="row-btns">
        ${
          unlocked
            ? ctx.quickBuildAnchor
              ? `<button type="button" class="btn btn-sm btn-primary" data-act="quick-build" data-kind="${kind}">${uiIcon('bolt', 14)} 直接建造</button>`
              : `<button type="button" class="btn btn-sm btn-primary" data-act="select-build-kind" data-kind="${kind}">${uiIcon('hammer', 14)} 选位建造</button>`
            : `<button type="button" class="btn btn-sm" disabled>${uiIcon('lock', 13)} 未解锁</button>`
        }
      </div>
    </div>`;
  }).join('');

  const wallCards = WALL_ORDER.map((kind) => {
    const def = WALL_DEFS[kind];
    const spec = def.levels[1];
    const spaceChip =
      def.footprint === 'deck_full'
        ? '<span class="chip">占 1 整格</span>'
        : def.footprint === 'deck_half'
          ? '<span class="chip">占半格</span>'
          : '<span class="chip chip-ok">水面部署</span>';
    const costTxt = def.buildCosts
      .map((c) => {
        const owned = countItemInStacks(snap.shelter.storage, c.itemId);
        return `${ITEMS[c.itemId].name} ${owned}/${c.qty}`;
      })
      .join(' ');
    const missing = def.buildCosts
      .map((c) => ({ c, owned: countItemInStacks(snap.shelter.storage, c.itemId) }))
      .filter((e) => e.owned < e.c.qty)
      .map((e) => `${ITEMS[e.c.itemId].name}还差 ${e.c.qty - e.owned}`);
    const battle = def.living
      ? coralStats(spec)
      : def.footprint === 'water_cell'
        ? `减速 ${Math.round((1 - (spec.slowMult ?? 1)) * 100)}% · 接触伤害 ${spec.contactDps ?? 0}/秒 · 反伤 ${Math.round(
            spec.reflectRatio * 100
          )}%`
        : `反伤 ${Math.round(spec.reflectRatio * 100)}% + ${spec.reflectFlat} · 优先承受啃咬`;
    return `<div class="drawer-row">
      <div class="row-item-title">
        ${renderWallIconHtml(kind, 42)}
        <div>
          <b>${def.name}</b> ${spaceChip}
          <div class="dim">耐久 ${spec.maxHp} · ${battle}</div>
          <div class="dim">${costTxt}</div>
          ${missing.length ? `<div class="dim warn">还差 ${missing.join('、')}；出航打捞可获得</div>` : ''}
        </div>
      </div>
      <div class="row-btns">
        <button type="button" class="btn btn-sm btn-primary" data-act="select-wall-kind" data-kind="${kind}">${uiIcon('brick', 14)} 选位建造</button>
      </div>
    </div>`;
  }).join('');

  const wallBatchRows = listWallBatchGroups(snap.shelter)
    .map((g) =>
      batchRow({
        icon: renderWallIconHtml(g.kind, 34),
        title: `${WALL_DEFS[g.kind].name} Lv${g.fromLevel} ▸ Lv${g.fromLevel + 1}`,
        plan: g.plan,
        act: 'upgrade-walls-batch',
        data: `data-kind="${g.kind}" data-level="${g.fromLevel}"`,
        testId: `btn-batch-wall-${g.kind}-${g.fromLevel}`
      })
    )
    .join('');
  const tileBatchRows = ([1, 2] as const)
    .map((tier) => {
      const plan = planTileBatchReinforce(snap.shelter, tier);
      if (plan.total === 0) return '';
      return batchRow({
        icon: `<img src="${RAFT_TILE_ICON_URLS[(tier + 1) as 2 | 3]}" width="34" height="34" loading="lazy" decoding="async" class="comic-sprite-icon" alt="" />`,
        title: `甲板平台 Lv${tier} ▸ Lv${tier + 1}`,
        plan,
        act: 'reinforce-tiles-batch',
        data: `data-level="${tier}"`,
        testId: `btn-batch-tile-${tier}`
      });
    })
    .join('');

  const wallRows = (snap.shelter.walls ?? [])
    .map((w) => {
      const def = WALL_DEFS[w.kind];
      if (!def) return '';
      const spec = def.levels[w.level];
      const pct = Math.max(0, Math.min(100, Math.round((w.hp / Math.max(1, w.maxHp)) * 100)));
      const nextLv = w.level < 3 ? ((w.level + 1) as 2 | 3) : null;
      const upCosts = nextLv ? def.levels[nextLv].upgradeCosts : [];
      const canUpgrade =
        Boolean(nextLv) &&
        upCosts.every((c) => countItemInStacks(snap.shelter.storage, c.itemId) >= c.qty);
      const upCostTxt = nextLv
        ? upCosts
            .map((c) => `${ITEMS[c.itemId].name}×${c.qty}`)
            .join(' ')
        : '已满级';
      const canRepair =
        w.hp < w.maxHp &&
        def.repairCost.every((c) => countItemInStacks(snap.shelter.storage, c.itemId) >= c.qty);
      const repairTxt = def.repairCost
        .map((c) => `${ITEMS[c.itemId].name}×${c.qty}`)
        .join(' ');
      const stars = `${'★'.repeat(w.level)}${'☆'.repeat(3 - w.level)}`;
      const battle = def.living
        ? `${coralStats(spec)}${w.broken ? ' · <span class="warn">只剩钢架，长回三成前不挡</span>' : ''}`
        : def.footprint === 'water_cell'
          ? `减速 ${Math.round((1 - (spec.slowMult ?? 1)) * 100)}% · 接触 ${spec.contactDps ?? 0}/秒`
          : `反伤 ${Math.round(spec.reflectRatio * 100)}% + ${spec.reflectFlat}`;
      return `<div class="drawer-row">
        <div class="row-item-title">
          ${renderWallIconHtml(w.kind, 38)}
          <div>
            <b>${def.name} Lv.${w.level}</b>
            <span class="chip ${w.broken || pct < 35 ? 'chip-danger' : pct < 70 ? 'chip-gold' : 'chip-ok'}">耐久 ${pct}%</span>
            <div class="evo-line"><span class="level-stars">${stars}</span><span class="evo-badge">${w.hp.toFixed(
              0
            )}/${w.maxHp}</span></div>
            <div class="dim">${battle} · 升级: ${upCostTxt}</div>
          </div>
        </div>
        <div class="row-btns">
          ${
            nextLv
              ? `<button type="button" class="btn btn-sm btn-upgrade" data-act="upgrade-wall" data-uid="${w.uid}" ${
                  canUpgrade ? '' : 'disabled title="材料不足"'
                }>${canUpgrade ? `${uiIcon('arrowUp', 13)} 升级` : '材料不足'}</button>`
              : ''
          }
          ${
            w.hp < w.maxHp && !def.living
              ? `<button type="button" class="btn btn-sm btn-warm" data-act="repair-wall" data-uid="${w.uid}" ${
                  canRepair ? '' : 'disabled title="修补材料不足"'
                }>修补(${repairTxt})</button>`
              : ''
          }
          <button type="button" class="btn btn-sm btn-danger" data-act="demolish-wall" data-uid="${w.uid}">拆除(90%)</button>
        </div>
      </div>`;
    })
    .join('');

  const adjacency = computeAdjacency(snap.shelter.buildings);
  const existingRows = snap.shelter.buildings
    .map((b) => {
      const def = BUILDINGS[b.kind];
      const nextLv = nextBuildingLevel(b.kind, b.level);
      const oneLevel = def.maxLevel === 1;
      const lamp = b.kind === 'jellyfish_lamp' ? (b.lampVariety ?? DEFAULT_LAMP_VARIETY) : null;
      const upCost = nextLv
        ? def.levels[nextLv].upgradeCosts.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join(' ')
        : '已满级';
      const upCosts = nextLv ? def.levels[nextLv].upgradeCosts : [];
      const missingUpCosts = upCosts.filter(
        (c) => countItemInStacks(snap.shelter.storage, c.itemId) < c.qty
      );
      const canUpgradeNow = Boolean(nextLv) && missingUpCosts.length === 0;
      const statsLine = `${formatBuildingStats(b.kind, b.level)}${
        nextLv ? ` <span class="stat-arrow">▸</span> ${formatBuildingStats(b.kind, nextLv)}` : ''
      }`;
      const stars = `${'★'.repeat(b.level)}${'☆'.repeat(3 - b.level)}`;
      const evoBadge = `Lv${b.level}${nextLv ? ` ▸ Lv${nextLv}` : ' MAX'}`;
      const isPurifier = b.kind === 'water_purifier';
      const runState = b.runState ?? (isPurifier ? 'OFF' : 'RUNNING');
      const constructing = (b.constructionSec ?? 0) > 0;
      const buildPct = constructing
        ? Math.round(
            (1 - (b.constructionSec ?? 0) / Math.max(0.01, b.constructionTotalSec ?? 1)) * 100
          )
        : 100;
      const stateLabel = constructing
        ? `<span class="chip chip-gold">${uiIcon('hammer', 12)} 建造中 ${buildPct}%${b.builderCaptiveUid ? ' · 俘虏' : ' · 玩家'}</span>`
        : !isPurifier
          ? renderEcologyChip(snap.shelter, b, adjacency) || renderGuardChip(snap.shelter, b)
          : runState === 'OFF'
            ? '<span class="chip">未启动</span>'
            : runState === 'OUTPUT_FULL'
              ? '<span class="chip chip-gold">已满待取</span>'
              : runState === 'STARTING'
                ? '<span class="chip">启动中</span>'
                : '<span class="chip chip-ok">运行中</span>';
      const interval = def.levels[b.level].productionIntervalSec;
      const prodTxt =
        isPurifier && interval
          ? ` · ${Math.min(interval, Math.floor(b.progressSec))}/${interval}秒`
          : '';
      return `<div class="drawer-row">
        <div class="row-item-title">
          ${lamp ? renderLampIconHtml(lamp, 38) : renderBuildingIconHtml(b.kind, b.level, 38)}
          <div>
            <b>${def.name}${lamp ? ` · ${LAMP_LABELS[lamp].name}` : ` Lv.${b.level}`}</b> ${stateLabel} ${b.readyQty > 0 ? `<span class="chip chip-gold">待收×${b.readyQty}</span>` : ''}
            ${oneLevel ? '' : `<div class="evo-line"><span class="level-stars">${stars}</span><span class="evo-badge">${evoBadge}</span></div>`}
            <div class="dim stat-line">${statsLine}</div>
            ${constructing ? '' : renderEcologyNote(snap.shelter, b, adjacency) || renderGuardNote(snap.shelter, b)}
            ${oneLevel ? '' : `<div class="dim">升级: ${upCost}${prodTxt}</div>`}
            ${lamp ? renderLampPicker(lamp, `data-act="set-lamp" data-uid="${b.uid}"`) : ''}
            ${
              missingUpCosts.length
                ? `<div class="dim warn">升级材料还差 ${missingUpCosts
                    .map((c) => `${ITEMS[c.itemId].name}×${c.qty - countItemInStacks(snap.shelter.storage, c.itemId)}`)
                    .join('、')}</div>`
                : ''
            }
          </div>
        </div>
        <div class="row-btns">
          ${isPurifier && runState === 'OFF' ? `<button type="button" class="btn btn-sm btn-ok" data-act="start-machine" data-uid="${b.uid}">按住启动</button>` : ''}
          ${isPurifier && (runState === 'RUNNING' || runState === 'OUTPUT_FULL') ? `<button type="button" class="btn btn-sm" data-act="stop-machine" data-uid="${b.uid}">停止</button>` : ''}
          ${nextLv ? `<button type="button" class="btn btn-sm btn-upgrade" data-act="upgrade-building" data-uid="${b.uid}" ${canUpgradeNow ? '' : 'disabled title="材料不足"'}>${canUpgradeNow ? `${uiIcon('arrowUp', 13)} 升级` : '材料不足'}</button>` : ''}
          <button type="button" class="btn btn-sm btn-danger" data-act="demolish-building" data-uid="${b.uid}">拆除(90%)</button>
        </div>
      </div>`;
    })
    .join('');

  return `
    <div class="drawer-head">
      <b>${uiIcon('hammer', 18)} 木筏扩建与设施建造 (${snap.shelter.tiles.length} 块甲板)</b>
      <button type="button" class="btn btn-sm" data-act="close-drawer" aria-label="关闭">${uiIcon('close', 13)}</button>
    </div>
    <div class="build-cat-tabs">
      <button type="button" class="btn btn-sm ${ctx.buildCategory === 'deck' ? 'btn-warm' : ''}" data-act="build-category" data-cat="deck">${uiIcon('plank', 14)} 甲板</button>
      <button type="button" class="btn btn-sm ${ctx.buildCategory === 'attack' ? 'btn-warm' : ''}" data-act="build-category" data-cat="attack">${uiIcon('swords', 14)} 攻击</button>
      <button type="button" class="btn btn-sm ${ctx.buildCategory === 'defense' ? 'btn-warm' : ''}" data-act="build-category" data-cat="defense">${uiIcon('shield', 14)} 防御</button>
      <button type="button" class="btn btn-sm ${ctx.buildCategory === 'development' ? 'btn-warm' : ''}" data-act="build-category" data-cat="development">${uiIcon('crane', 14)} 发展</button>
      <button type="button" class="btn btn-sm ${ctx.buildCategory === 'built' ? 'btn-warm' : ''}" data-act="build-category" data-cat="built">${uiIcon('clipboard', 14)} 已建设施 (${snap.shelter.buildings.length + (snap.shelter.walls ?? []).length})</button>
    </div>
    ${
      ctx.quickBuildAnchor
        ? `<div class="build-cat-hint">${uiIcon('mouse', 13)} 已选中甲板格 (${ctx.quickBuildAnchor.gx},${ctx.quickBuildAnchor.gz})：点「直接建造」会直接落在这里；从建造按钮打开的菜单仍是选位模式。</div>`
        : ''
    }
    ${
      ctx.buildCategory === 'deck'
        ? `<div class="row-btns" style="margin-bottom:8px">
            <button type="button" id="btn-expand-one-tile" class="btn btn-sm btn-ok" data-act="start-deck-placement"><img src="${RAFT_TILE_ICON_URLS[1]}" width="22" height="22" loading="lazy" decoding="async" class="comic-sprite-icon" /> 选位扩建甲板</button>
            ${
              upgradeableTile
                ? `<button type="button" class="btn btn-sm btn-upgrade" data-act="reinforce-tile" data-gx="${upgradeableTile.gx}" data-gz="${upgradeableTile.gz}" title="Lv${upgradeableTile.tier} ▸ Lv${upgradeableTile.tier + 1} 平台加固"><img src="${RAFT_TILE_ICON_URLS[Math.min(3, upgradeableTile.tier + 1) as 2 | 3]}" width="22" height="22" loading="lazy" decoding="async" class="comic-sprite-icon" /> 平台升级 Lv${upgradeableTile.tier + 1}</button>`
                : ''
            }
          </div>
          ${tileBatchRows ? `<div class="drawer-sec batch-sec"><b>${uiIcon('arrowUp', 14)} 同级甲板批量加固</b>${tileBatchRows}</div>` : ''}
          <div class="drawer-sec"><b>甲板规则</b>
            <div class="dim">甲板不再显示耐久。被鱼群/巨浪击碎后会整块消失，必须重新铺板才能在原位建造。</div>
            <div class="dim">有水上拒马/水雷等水面设施的格子不能铺甲板；先拆除水面设施。</div>
            <div class="dim">${nextExpand ? `下一块可选水面：例如 (${nextExpand.gx},${nextExpand.gz})；点击「选位扩建甲板」后再点绿色高亮。` : '当前没有可扩建的水面格。'}</div>
          </div>`
        : ''
    }
    ${
      ctx.buildCategory === 'built'
        ? `<div class="drawer-sec"><b>已建设施（${snap.shelter.buildings.length} · 点击建筑可右键检查/升级/拆除）</b>${existingRows || '<div class="dim">暂无设施</div>'}</div>
           ${wallBatchRows ? `<div class="drawer-sec batch-sec"><b>${uiIcon('arrowUp', 14)} 同类围墙批量升级</b>${wallBatchRows}</div>` : ''}
           <div class="drawer-sec"><b>${uiIcon('brick', 14)} 已建围墙（${(snap.shelter.walls ?? []).length} 座）</b>${wallRows || '<div class="dim">暂无围墙</div>'}</div>`
        : ''
    }
    ${
      ctx.buildCategory === 'defense'
        ? `<div class="drawer-sec"><b>${uiIcon('shield', 14)} 防御建筑</b>${buildingCards || '<div class="dim">此分类暂无可建造项目</div>'}</div>
           ${wallBatchRows ? `<div class="drawer-sec batch-sec"><b>${uiIcon('arrowUp', 14)} 同类围墙批量升级</b>${wallBatchRows}</div>` : ''}
           <div class="drawer-sec"><b>${uiIcon('brick', 14)} 建造围墙（${WALL_ORDER.length} 种 1×1 模块 · 占位见卡片）</b>${wallCards}</div>
           <div class="drawer-sec"><b>简易甲板边缘护板（旧式 · 不占甲板格）</b>
             <div class="drawer-row">
               <div class="row-item-title">
                 ${renderItemIconHtml('scrap_alloy', 38)}
                 <div>
                   <b>${uiIcon('shield', 15)} ${BARRICADE_CONFIG.name}</b>
                   <div class="dim">优先承受攻击 · 不占甲板格</div>
                   <div class="dim">${BARRICADE_CONFIG.buildCosts
                     .map((c) => `${ITEMS[c.itemId].name} ${countItemInStacks(snap.shelter.storage, c.itemId)}/${c.qty}`)
                     .join(' · ')}</div>
                 </div>
               </div>
               <div class="row-btns">
                 <button type="button" class="btn btn-sm btn-primary" data-act="select-barricade">${uiIcon('shield', 14)} 选位装墙</button>
               </div>
             </div>
           </div>`
        : ''
    }
    ${
      ctx.buildCategory === 'attack' || ctx.buildCategory === 'development'
        ? `<div class="drawer-sec"><b>${ctx.buildCategory === 'attack' ? `${uiIcon('swords', 14)} 攻击建筑` : `${uiIcon('crane', 14)} 发展建筑`}</b>${
            buildingCards || '<div class="dim">此分类暂无可建造项目</div>'
          }</div>`
        : ''
    }
    ${
      ctx.buildCategory === 'development'
        ? `<div class="drawer-sec"><b>${uiIcon('link', 14)} 1×1 荒诞相邻组合（上下左右 4 邻域）</b>
             ${ADJACENCY_RULES.map(
               (r) => `<div class="dim combo-rule">【${r.name}】${r.description}</div>`
             ).join('')}
             <div class="dim">提示：摆放/升级设施后组合会自动检测，场景中会出现绿色浮空标签。</div>
           </div>`
        : ''
    }
  `;
}
