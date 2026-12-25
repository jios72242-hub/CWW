import type { ClientHud } from './clientHud.ts';
import { BUILDING_SUMMARY, BUILDINGS, RAFT_GRID_CONFIG, nextBuildingLevel } from '../../shared/config/buildings.ts';
import { formatBuildingStats } from '../../shared/config/buildingStats.ts';
import { computeAdjacency } from '../../shared/config/adjacency.ts';
import { BARRICADE_CONFIG } from '../../shared/config/barricades.ts';
import { buildingUpgradeRequirementText, canUpgradeBuildingLevel } from '../../shared/config/progression.ts';
import { WALL_DEFS, isWallKind } from '../../shared/config/walls.ts';
import { ITEMS } from '../../shared/config/items.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol/messages.ts';
import { countItemInStacks } from '../../shared/sim/inventory.ts';
import { getBuildingUtilityPorts, getFacilityLinkBonuses } from '../../shared/sim/shelterSim.ts';
import { renderBuildingIconHtml, renderLampIconHtml, uiIcon } from './comicIcons.ts';
import { renderEcologyNote } from './ecologyNote.ts';
import { renderGuardNote } from './guardNote.ts';
import { renderLampPicker } from './lampPicker.ts';
import { DEFAULT_LAMP_VARIETY, LAMP_LABELS, isOpenLampVariety, type LampVariety } from '../../shared/config/lamps.ts';

export type BuildingInspectorHost = Pick<ClientHud, 'activeDrawer' | 'audio' | 'buildCategory' | 'buildPlacementBarEl' | 'buildPlacementCostEl' | 'buildPlacementTitleEl' | 'buildWorkerUid' | 'buildingMenuEl' | 'cb' | 'closeBuildingMenu' | 'controlsEl' | 'deckPlacementMode' | 'lampVariety' | 'sendLamp' | 'demolishBannerEl' | 'demolishMode' | 'drawerEl' | 'lastDrawerSig' | 'lastNoticeTop' | 'lastPlacementVisible' | 'lastWorkerOptionsHtml' | 'latestSnap' | 'quickBuildAnchor' | 'relocatingUid' | 'renderDrawer' | 'selectedBuildKind' | 'setWireMode' | 'setWireSource' | 'syncBuildPlacementBar' | 'syncBuildPlacementBarInner' | 'syncDemolishUi' | 'syncToasts' | 'wireBannerEl' | 'wireMode' | 'wireSourceUid'>;

function lampTitle(variety: LampVariety): string {
  return `${renderLampIconHtml(variety, 30)}<b>${BUILDINGS.jellyfish_lamp.name} · ${LAMP_LABELS[variety].name}</b>`;
}

export function bindBuildingMenuEvents(self: BuildingInspectorHost): void {
  self.buildingMenuEl.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target.closest('[data-menu-act]') : null;
    if (!(target instanceof HTMLElement)) return;
    const act = target.dataset.menuAct;
    const uid = target.dataset.uid;
    if (act === 'close') {
      self.audio.playUiClick();
      self.closeBuildingMenu();
      return;
    }
    if (!uid) return;
    self.audio.unlock();
    if (act === 'lamp') {
      // Stays open, so the varieties can be tried one after the other.
      const variety = target.dataset.lamp;
      if (!isOpenLampVariety(variety) || target.getAttribute('aria-pressed') === 'true') return;
      self.sendLamp(uid, variety);
      for (const el of self.buildingMenuEl.querySelectorAll('[data-lamp]')) el.setAttribute('aria-pressed', String(el === target));
      const title = self.buildingMenuEl.querySelector('.bcm-title');
      if (title) title.innerHTML = lampTitle(variety);
      return;
    }
    self.audio.playBuild();
    if (act === 'upgrade') {
      self.cb.onSend({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'UPGRADE',
        gx: 0,
        gz: 0,
        uid
      });
    } else if (act === 'demolish') {
      self.cb.onSend({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'DEMOLISH',
        gx: 0,
        gz: 0,
        uid
      });
    } else if (act === 'wire') {
      const b = self.latestSnap?.shelter.buildings.find((x) => x.uid === uid);
      self.setWireMode(true);
      if (b) self.setWireSource(b.uid, BUILDINGS[b.kind]?.name);
    } else if (act === 'relocate') {
      self.demolishMode = false;
      self.syncDemolishUi();
      self.setWireMode(false);
      self.selectedBuildKind = null;
      self.deckPlacementMode = false;
      self.activeDrawer = 'none';
      self.drawerEl.style.display = 'none';
      self.cb.onSelectBuildKind(null);
      self.relocatingUid = uid;
      self.syncBuildPlacementBar();
    } else if (act === 'visit') {
      self.cb.onVisitLodge?.();
    } else if (act === 'sleep') {
      self.cb.onToggleCampSleep?.();
    }
    self.closeBuildingMenu();
  });
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!self.buildingMenuEl || self.buildingMenuEl.style.display === 'none') return;
      const target = e.target instanceof Node ? e.target : null;
      if (target && self.buildingMenuEl.contains(target)) return;
      self.closeBuildingMenu();
    },
    true
  );

}

export function openBuildingMenu(self: BuildingInspectorHost, uid: string, screenX: number, screenY: number): void {
  const snap = self.latestSnap;
  if (!snap || snap.mode !== 'SHELTER') return;
  const b = snap.shelter.buildings.find((x) => x.uid === uid);
  if (!b) return;
  const def = BUILDINGS[b.kind];
  const nextLv = nextBuildingLevel(b.kind, b.level);
  const lamp = b.kind === 'jellyfish_lamp' ? (b.lampVariety ?? DEFAULT_LAMP_VARIETY) : null;
  const ownedStacks = [...snap.shelter.storage, ...snap.selfInventory.backpack];
  const upCosts = nextLv ? def.levels[nextLv].upgradeCosts : [];
  const missing = upCosts.filter((c) => countItemInStacks(ownedStacks, c.itemId) < c.qty);
  const progression = snap.shelter.progression ?? { level: 1, xp: 0, totalXp: 0, campLevel: 1 };
  const levelUnlocked = !nextLv || canUpgradeBuildingLevel(progression, nextLv);
  const canUpgrade = Boolean(nextLv) && missing.length === 0 && levelUnlocked;
  const costTxt = upCosts
    .map((c) => `${ITEMS[c.itemId].name}${countItemInStacks(ownedStacks, c.itemId)}/${c.qty}`)
    .join(' · ');
  const stats = `${formatBuildingStats(b.kind, b.level)}${
    nextLv ? ` <span class="stat-arrow">▸</span> ${formatBuildingStats(b.kind, nextLv)}` : ''
  }`;
  const hpPct = Math.max(0, Math.min(100, Math.round((b.hp / Math.max(1, b.maxHp)) * 100)));
  const ports = getBuildingUtilityPorts(b.kind);
  const hasUtilityPorts =
    ports.powerSource || ports.powerConsumer || ports.waterSource || ports.waterConsumer;
  const linkBonus = getFacilityLinkBonuses(snap.shelter, b.uid);
  const portChips: string[] = [];
  if (ports.powerSource) portChips.push(`<span class="bcm-port-chip power">${uiIcon('bolt', 12)} 供电输出端</span>`);
  if (ports.powerConsumer) {
    portChips.push(
      `<span class="bcm-port-chip power">${uiIcon('bolt', 12)} ${linkBonus.powered ? '已通电 (+45%/+15%)' : '可接电线提速'}</span>`
    );
  }
  if (ports.waterSource) portChips.push(`<span class="bcm-port-chip water">${uiIcon('drop', 12)} 供水输出端</span>`);
  if (ports.waterConsumer) {
    portChips.push(
      `<span class="bcm-port-chip water">${uiIcon('drop', 12)} ${linkBonus.watered ? '已接水管 (+30%)' : '可接水管增效'}</span>`
    );
  }
  self.buildingMenuEl.innerHTML = `
    <div class="bcm-head"><span class="bcm-title">${lamp ? lampTitle(lamp) : `${renderBuildingIconHtml(b.kind, b.level, 30)}<b>${def.name} Lv.${b.level}</b>`}</span><button type="button" class="bcm-close" data-menu-act="close" aria-label="关闭">${uiIcon('close', 12)}</button></div>
    <div class="bcm-desc"><span class="bcm-desc-tag">作用</span>${BUILDING_SUMMARY[b.kind]}</div>
    <div class="bcm-hp"><span>耐久 ${Math.ceil(b.hp)}/${b.maxHp}</span><div class="bar-track bcm-track"><div class="bar-fill bar-hp" style="width:${hpPct}%"></div></div></div>
    <div class="bcm-stats">${stats}</div>
    ${(b.constructionSec ?? 0) > 0 ? '' : renderEcologyNote(snap.shelter, b, computeAdjacency(snap.shelter.buildings)) || renderGuardNote(snap.shelter, b)}
    ${portChips.length ? `<div class="bcm-ports">${portChips.join('')}</div>` : ''}
    ${lamp ? `<div class="bcm-cost dim">花色随时免费更换</div>${renderLampPicker(lamp, `data-menu-act="lamp" data-uid="${b.uid}"`)}` : `<div class="bcm-cost dim">${nextLv ? `升级材料：${costTxt}` : '已满级'}</div>`}
    ${!levelUnlocked && nextLv ? `<div class="bcm-warn">${uiIcon('lock', 12)} 升级需要 ${buildingUpgradeRequirementText(nextLv)}</div>` : ''}
    ${missing.length ? `<div class="bcm-warn">还差 ${missing.map((c) => `${ITEMS[c.itemId].name}×${c.qty - countItemInStacks(ownedStacks, c.itemId)}`).join('、')}</div>` : ''}
    <div class="bcm-actions">
      ${b.kind === 'camp_core' && b.hp > 0 && (b.constructionSec ?? 0) <= 0 ? '<button type="button" class="btn btn-sm btn-primary" data-menu-act="visit" data-uid="camp">参观大本营</button>' : ''}
      ${b.kind === 'camp_core' ? `<button type="button" class="btn btn-sm btn-ok" data-menu-act="sleep" data-uid="${b.uid}">${snap.sleepingInCamp ? `${uiIcon('sun', 14)} 起床` : `${uiIcon('bed', 14)} 进屋睡觉`}</button>` : ''}
      ${hasUtilityPorts ? `<button type="button" class="btn btn-sm comic-tab" data-menu-act="wire" data-uid="${b.uid}">${uiIcon('plug', 14)} 连线</button>` : ''}
      <button type="button" class="btn btn-sm btn-primary" data-menu-act="relocate" data-uid="${b.uid}" data-testid="btn-relocate" ${(b.constructionSec ?? 0) > 0 ? 'disabled' : ''}>${uiIcon('truck', 14)} 搬迁</button>
      ${nextLv ? `<button type="button" class="btn btn-sm btn-upgrade" data-menu-act="upgrade" data-uid="${b.uid}" ${canUpgrade ? '' : 'disabled'}>${!levelUnlocked ? `Lv.${buildingUpgradeRequirementText(nextLv)}` : canUpgrade ? `${uiIcon('arrowUp', 13)} 升级` : '材料不足'}</button>` : ''}
      <button type="button" class="btn btn-sm btn-danger" data-menu-act="demolish" data-uid="${b.uid}">拆除 (返90%)</button>
    </div>
    <div class="bcm-foot dim">右键选中建筑 · 拆除仅返还 90% 建造/升级材料</div>
  `;
  self.buildingMenuEl.dataset.uid = b.uid;
  self.buildingMenuEl.style.display = 'block';
  const w = self.buildingMenuEl.offsetWidth;
  const h = self.buildingMenuEl.offsetHeight;
  const left = Math.max(8, Math.min(screenX + 10, window.innerWidth - w - 8));
  const top = Math.max(8, Math.min(screenY + 10, window.innerHeight - h - 8));
  self.buildingMenuEl.style.left = `${left}px`;
  self.buildingMenuEl.style.top = `${top}px`;
  self.cb.onBuildingInspect?.(b.kind, b.level, b.gx, b.gz);
}

export function closeBuildingMenu(self: BuildingInspectorHost): boolean {
  if (!self.buildingMenuEl || self.buildingMenuEl.style.display === 'none') return false;
  self.buildingMenuEl.style.display = 'none';
  self.cb.onBuildingInspectEnd?.();
  return true;
}

export function openBuildFromDeck(self: BuildingInspectorHost, gx: number, gz: number): void {
  self.closeBuildingMenu();
  self.activeDrawer = 'build';
  self.buildCategory = 'development';
  self.quickBuildAnchor = { gx, gz };
  self.lastDrawerSig = '';
  self.selectedBuildKind = null;
  self.deckPlacementMode = false;
  self.cb.onSelectBuildKind(null);
  if (self.latestSnap) self.renderDrawer(self.latestSnap);
  self.drawerEl.style.display = 'block';
}

export function syncBuildPlacementBar(self: BuildingInspectorHost): void {
  if (!self.buildPlacementBarEl) return;
  const prevVisible = self.lastPlacementVisible;
  self.syncBuildPlacementBarInner();
  const nextVisible = self.buildPlacementBarEl.style.display !== 'none';
  if (nextVisible !== prevVisible) {
    self.lastPlacementVisible = nextVisible;
    self.lastNoticeTop = -1;
    self.syncToasts();
  }
}

export function syncBuildPlacementBarInner(self: BuildingInspectorHost): void {
  const snap0 = self.latestSnap;
  const workerSel = self.buildPlacementBarEl.querySelector<HTMLSelectElement>('#build-worker-select');
  if (workerSel && snap0) {
    const options = [
      '<option value="">玩家（立即）</option>',
      ...(snap0.shelter.captives ?? []).map(
        (c) =>
          `<option value="${c.uid}">${c.name}（${c.specialty ?? '无专长'}·建设）</option>`
      )
    ];
    const html = options.join('');
    if (html !== self.lastWorkerOptionsHtml) {
      self.lastWorkerOptionsHtml = html;
      workerSel.innerHTML = html;
    }
    if (self.buildWorkerUid && !(snap0.shelter.captives ?? []).some((c) => c.uid === self.buildWorkerUid)) {
      self.buildWorkerUid = null;
    }
    workerSel.value = self.buildWorkerUid ?? '';
  }
  const showWorkerSelect =
    !self.relocatingUid &&
    !self.deckPlacementMode &&
    Boolean(self.selectedBuildKind) &&
    self.selectedBuildKind !== 'barricade' &&
    !isWallKind(self.selectedBuildKind);
  if (workerSel) workerSel.style.display = showWorkerSelect ? '' : 'none';
  if (self.relocatingUid && snap0 && snap0.mode === 'SHELTER') {
    const targetB = snap0.shelter.buildings.find((x) => x.uid === self.relocatingUid);
    if (targetB) {
      self.buildPlacementTitleEl.innerHTML = `${uiIcon('truck', 15)} 搬迁设施：${BUILDINGS[targetB.kind].name}`;
      self.buildPlacementCostEl.textContent = '点击绿色高亮甲板免费搬迁（保留等级、耐久与水电连线 · Esc 取消）';
      self.buildPlacementCostEl.classList.remove('warn');
      self.buildPlacementBarEl.style.display = 'flex';
      return;
    }
    self.relocatingUid = null;
  }
  if (self.deckPlacementMode && snap0 && snap0.mode === 'SHELTER') {
    const cost = RAFT_GRID_CONFIG.expandCost
      .map((c) => `${ITEMS[c.itemId].name} ${countItemInStacks(snap0.shelter.storage, c.itemId)}/${c.qty}`)
      .join(' · ');
    self.buildPlacementTitleEl.innerHTML = `${uiIcon('plank', 15)} 选位扩建甲板`;
    self.buildPlacementCostEl.textContent = `点击水面绿色高亮铺一块甲板 · ${cost} · 有水上设施的格子不能铺`;
    self.buildPlacementBarEl.style.display = 'flex';
    return;
  }
  const kind = self.selectedBuildKind;
  const snap = self.latestSnap;
  if (!kind || !snap || snap.mode !== 'SHELTER') {
    self.buildPlacementBarEl.style.display = 'none';
    return;
  }
  if (kind === 'barricade') {
    const missingW = BARRICADE_CONFIG.buildCosts.filter(
      (c) => countItemInStacks(snap.shelter.storage, c.itemId) < c.qty
    );
    const costW = BARRICADE_CONFIG.buildCosts
      .map((c) => `${ITEMS[c.itemId].name} ${countItemInStacks(snap.shelter.storage, c.itemId)}/${c.qty}`)
      .join(' · ');
    self.buildPlacementTitleEl.innerHTML = `${uiIcon('shield', 15)} 选位装墙：${BARRICADE_CONFIG.name}`;
    self.buildPlacementCostEl.textContent = `点击临水甲板边缘绿色高亮处装墙 · ${costW}${
      missingW.length ? ' · 材料不足' : ''
    } · 不占甲板`;
    self.buildPlacementCostEl.classList.toggle('warn', missingW.length > 0);
    self.buildPlacementBarEl.style.display = 'flex';
    return;
  }
  if (isWallKind(kind)) {
    const wallDef = WALL_DEFS[kind];
    const missingW = wallDef.buildCosts.filter(
      (c) => countItemInStacks(snap.shelter.storage, c.itemId) < c.qty
    );
    const costW = wallDef.buildCosts
      .map((c) => `${ITEMS[c.itemId].name} ${countItemInStacks(snap.shelter.storage, c.itemId)}/${c.qty}`)
      .join(' · ');
    const where =
      wallDef.footprint === 'water_cell'
        ? '点外侧水面高亮浮装'
        : '点边缘/相邻水面高亮(自动铺板)';
    const deckCost =
      wallDef.footprint === 'water_cell'
        ? ''
        : ` +铺板 ${RAFT_GRID_CONFIG.expandCost
            .map((c) => `${ITEMS[c.itemId].name}×${c.qty}`)
            .join('+')}`;
    self.buildPlacementTitleEl.innerHTML = `${uiIcon('brick', 15)} 选位建造：${wallDef.name}`;
    self.buildPlacementCostEl.textContent = `${where} · ${costW}${deckCost}${missingW.length ? ' · 材料不足' : ''}`;
    self.buildPlacementCostEl.classList.toggle('warn', missingW.length > 0);
    self.buildPlacementBarEl.style.display = 'flex';
    return;
  }
  const def = BUILDINGS[kind];
  const missing = def.buildCosts
    .map((c) => ({ c, owned: countItemInStacks(snap.shelter.storage, c.itemId) }))
    .filter((e) => e.owned < e.c.qty);
  const costTxt = def.buildCosts
    .map((c) => `${ITEMS[c.itemId].name} ${countItemInStacks(snap.shelter.storage, c.itemId)}/${c.qty}`)
    .join(' · ');
  self.buildPlacementTitleEl.innerHTML = `${uiIcon('hammer', 15)} 选位建造：${def.name}${kind === 'jellyfish_lamp' ? ` · ${LAMP_LABELS[self.lampVariety].name}` : ''}`;
  self.buildPlacementCostEl.textContent = `点击甲板绿色高亮处建造 · ${costTxt}${
    missing.length ? ' · 材料不足' : ''
  }${def.requiresEdgeWater ? ' · 需临海边缘' : ''}`;
  self.buildPlacementCostEl.classList.toggle('warn', missing.length > 0);
  self.buildPlacementBarEl.style.display = 'flex';
}

export function cancelBuildPlacement(self: BuildingInspectorHost): void {
  if (self.selectedBuildKind === null && !self.deckPlacementMode && !self.relocatingUid) return;
  self.selectedBuildKind = null;
  self.deckPlacementMode = false;
  self.relocatingUid = null;
  self.cb.onSelectBuildKind(null);
  self.syncBuildPlacementBar();
  self.lastDrawerSig = '';
  if (self.latestSnap && self.activeDrawer !== 'none') self.renderDrawer(self.latestSnap);
}

export function startDeckPlacement(self: BuildingInspectorHost): void {
  self.audio.unlock();
  self.audio.playUiClick();
  self.selectedBuildKind = null;
  self.relocatingUid = null;
  self.deckPlacementMode = true;
  self.activeDrawer = 'none';
  self.drawerEl.style.display = 'none';
  self.cb.onSelectBuildKind(null);
  self.syncBuildPlacementBar();
}

export function getBuildWorkerUid(self: BuildingInspectorHost): string | null {
  return self.buildWorkerUid;
}

export function setWireMode(self: BuildingInspectorHost, active: boolean): void {
  self.wireMode = active;
  if (active) {
    self.demolishMode = false;
    self.syncDemolishUi();
    self.activeDrawer = 'none';
    self.drawerEl.style.display = 'none';
    self.selectedBuildKind = null;
    self.deckPlacementMode = false;
    self.relocatingUid = null;
    self.cb.onSelectBuildKind(null);
  } else {
    self.wireSourceUid = null;
  }
  const btn = self.controlsEl?.querySelector('#btn-wire-mode');
  btn?.classList.toggle('active', self.wireMode);
  self.setWireSource(self.wireSourceUid);
  self.cb.onToggleWireMode?.(self.wireMode);
}

export function setWireSource(self: BuildingInspectorHost, uid: string | null, label?: string): void {
  self.wireSourceUid = uid;
  if (self.wireBannerEl) {
    self.wireBannerEl.style.display =
      self.wireMode && self.latestSnap?.mode === 'SHELTER' ? 'block' : 'none';
    self.wireBannerEl.innerHTML = uid
      ? `${uiIcon('plug', 14)} 已选中【${label ?? '设施'}】作为起点：点击另一座可配对设施完成/断开水电连接（Esc 退出）`
      : `${uiIcon('plug', 14)} 水电连线：点击第1座设施作为起点，再点第2座同属性（供电 / 供水）设施连接/断开（Esc 退出）`;
  }
}

export function syncDemolishUi(self: BuildingInspectorHost): void {
  const btn = self.controlsEl?.querySelector('#btn-demolish-mode');
  btn?.classList.toggle('btn-warm', self.demolishMode);
  btn?.classList.toggle('btn-danger', !self.demolishMode);
  if (self.demolishBannerEl) {
    self.demolishBannerEl.style.display =
      self.demolishMode && self.latestSnap?.mode === 'SHELTER' ? 'block' : 'none';
  }
}
