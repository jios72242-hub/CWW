import type { ClientHud } from './clientHud.ts';
import { canUpgradeCamp, campUpgradeCost, campUpgradeRequirement, xpToNextLevel } from '../../shared/config/progression.ts';
import { ITEMS } from '../../shared/config/items.ts';
import { countItemInStacks } from '../../shared/sim/inventory.ts';
import { planRepairAll } from '../../shared/sim/shelterOps.ts';
import type { AuthoritativeWorldSnapshot } from '../../shared/types.ts';
import { HUD_SVGS, renderItemIconHtml, WEAPON_ICON_URLS } from './comicIcons.ts';

export type HudTopBarHost = Pick<ClientHud, 'campIntroShown' | 'campLevelEl' | 'campUpgradeBtn' | 'captainHeaderEl' | 'captainLevelEl' | 'captainXpFillEl' | 'captainXpTextEl' | 'collectAllLabelEl' | 'hpFill' | 'hpText' | 'hungerFill' | 'hungerText' | 'lastNoticeLeft' | 'lastNoticeSig' | 'lastNoticeTop' | 'lastOpsSig' | 'lastResSig' | 'lastWeaponLv' | 'lowHungerWarnStage' | 'lowThirstWarnStage' | 'networkRttMs' | 'noticeEl' | 'pushToast' | 'repairAllBtn' | 'resStripEl' | 'shelterWeaponBtnImg' | 'staminaFill' | 'statusChipEl' | 'thirstFill' | 'thirstText' | 'toasts' | 'topHudEl' | 'weaponBtnImg'>;

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

function setWidth(el: HTMLElement, width: string): void {
  if (el.style.width !== width) el.style.width = width;
}

function setTitle(el: HTMLElement, title: string): void {
  if (el.title !== title) el.title = title;
}

export function compassArrow(dx: number, dz: number): string {
  const ang = Math.atan2(dx, -dz) * (180 / Math.PI);
  const dirs = ['↑北', '↗东北', '→东', '↘东南', '↓南', '↙西南', '←西', '↖西北'];
  const idx = Math.round(((ang + 360) % 360) / 45) % 8;
  return dirs[idx];
}

export function topHudHtml(): string {
  return `
      <div class="wood-res-strip interactive" id="hud-res-strip"></div>
      <div class="panel comic-panel vitals-panel interactive">
        <div class="vitals-header">
          <span id="captain-header" class="chip chip-level" style="display:none">Lv.1</span>
          <span id="hud-room-chip" class="chip chip-gold">房间: SOLO01</span>
          <span id="hud-timer-badge" class="timer-plaque" style="display:none">480s</span>
          <div class="header-mini-btns">
            <button type="button" id="btn-save-now" class="btn-icon" title="立即存档">💾</button>
            <button type="button" id="btn-delete-save" class="btn-icon btn-icon-danger" title="删除存档">🗑</button>
            <button type="button" id="btn-mute-audio" class="btn-icon" title="声音">🔊</button>
            <button type="button" id="btn-leave-lobby" class="btn-icon" title="返回大厅">⏏</button>
          </div>
        </div>
        <div class="bars-grid">
          <div class="vbar">
            <span class="vbar-lbl">${HUD_SVGS.heart} <b id="hp-text">100</b></span>
            <div class="bar-track"><div id="hp-fill" class="bar-fill bar-hp"></div></div>
          </div>
          <div class="vbar">
            <span class="vbar-lbl">${HUD_SVGS.hunger} <b id="hunger-text">100</b></span>
            <div class="bar-track"><div id="hunger-fill" class="bar-fill bar-hunger"></div></div>
          </div>
          <div class="vbar">
            <span class="vbar-lbl">${HUD_SVGS.thirst} <b id="thirst-text">100</b></span>
            <div class="bar-track"><div id="thirst-fill" class="bar-fill bar-thirst"></div></div>
          </div>
          <div class="vbar">
            <span class="vbar-lbl">${HUD_SVGS.stamina} <span>体力</span></span>
            <div class="bar-track"><div id="stamina-fill" class="bar-fill bar-stamina"></div></div>
          </div>
          <div class="vbar o2-row" id="o2-row" style="display:none">
            <span class="vbar-lbl">${HUD_SVGS.o2} <span>氧气 <b id="o2-text">100</b> <i id="o2-eta" class="dim"></i></span></span>
            <div class="bar-track"><div id="o2-fill" class="bar-fill bar-o2"></div></div>
          </div>
        </div>
        <div class="captain-progress">
          <span id="captain-level" class="captain-badge">Lv.1</span>
          <div class="xp-track"><div id="captain-xp-fill" class="xp-fill"></div></div>
          <span id="captain-xp" class="xp-text">0/89</span>
          <span id="camp-level" class="camp-badge">大本营 Lv.1</span>
          <button type="button" id="btn-upgrade-camp" class="btn btn-xs camp-upgrade-btn" data-testid="btn-upgrade-camp">升级大本营</button>
        </div>
      </div>
      <div class="panel comic-panel prep-panel interactive" id="prep-panel" style="display:none"></div>
      <div class="panel comic-panel compass-panel interactive" id="compass-panel" style="display:none">
        <div id="hud-compass-text" class="compass-line">回归点 ↑北 0m</div>
        <div id="extract-hint" class="extract-hint"></div>
        <div class="extract-wrap" id="extract-wrap" style="display:none">
          <div class="extract-lbl" id="extract-lbl">正在返航…</div>
          <div class="bar-track"><div id="extract-fill" class="bar-fill bar-ok"></div></div>
        </div>
        <button type="button" id="btn-evac" class="btn btn-xs btn-danger evac-btn" data-testid="btn-evac" title="立刻返航止损：背包物资全部丢弃，只保留安全箱">🚨 紧急撤离</button>
      </div>
      <div class="panel comic-panel defense-panel interactive" id="defense-panel" style="display:none">
        <div class="defense-top">
          <span id="def-wave" class="wave-badge">WAVE 01</span>
          <span id="def-phase" class="defense-phase">准备阶段</span>
          <span id="def-timer" class="defense-timer">55s</span>
        </div>
        <div class="defense-meta">
          <span>🐟 鱼群 <b id="def-fish">0</b></span>
          <span>☠ 击杀 <b id="def-kills">0</b></span>
          <span>🛠 炮台 <b id="def-turrets">0</b></span>
          <span>⚡ 电网 <b id="def-power">0%</b></span>
        </div>
        <div class="defense-power-row">
          <div class="bar-track power-track"><div id="def-power-fill" class="bar-fill bar-power"></div></div>
          <button type="button" id="btn-overload" class="btn btn-sm overload-btn" data-testid="btn-overload">⚡ 拉闸超载 150%</button>
        </div>
        <div class="defense-fire-row" id="def-fire-row" style="display:none">
          <span id="def-fire-text">🔥 设备起火</span>
          <button type="button" id="btn-extinguish" class="btn btn-sm btn-danger" data-testid="btn-extinguish">抢修</button>
        </div>
        <div class="defense-foot">
          <span id="def-hint" class="dim">加固外圈甲板、建造防卫炮台，准备迎击鱼群。</span>
          <button type="button" id="btn-defense-start" class="btn btn-sm btn-danger">⚔ 提前迎击</button>
        </div>
      </div>
      <div class="panel comic-panel boat-load-panel interactive" id="boat-load-panel" style="display:none">
        <div class="boat-load-head">
          <b id="boat-tier-title">🚤 Lv.1 红澡盆打捞船</b>
          <span id="boat-load-text">载重 0/28kg</span>
          <span id="boat-load-speed">航速 100%</span>
        </div>
        <div class="draft-track" id="draft-track">
          <div class="draft-zone draft-zone-green"></div>
          <div class="draft-zone draft-zone-yellow"></div>
          <div class="draft-zone draft-zone-red"></div>
          <div id="draft-fill" class="draft-fill"></div>
          <div id="draft-marker" class="draft-marker">⚓</div>
        </div>
        <div class="boat-load-foot">
          <span id="shark-alert" class="shark-alert">🦈 鲨鱼接近</span>
          <div class="boat-skill-row">
            <button type="button" id="btn-turbo" class="btn btn-sm btn-warm" data-testid="btn-turbo" title="船尾电鳗涡轮加速">⚡ 涡轮</button>
            <button type="button" id="btn-sonar" class="btn btn-sm btn-primary" data-testid="btn-sonar" title="声呐扫描水下高价值目标与地标">📡 声呐</button>
            <button type="button" id="btn-ping" class="btn btn-sm" data-testid="btn-ping" title="队友快捷战术标点">📍 标点</button>
            <button type="button" id="btn-jettison" class="btn btn-sm btn-danger" data-testid="btn-jettison">🦈 甩货引鲨</button>
          </div>
        </div>
        <div id="ping-popover" class="ping-popover" style="display:none">
          <button type="button" class="btn btn-sm btn-warm" data-ping-kind="loot">💎 大货</button>
          <button type="button" class="btn btn-sm btn-danger" data-ping-kind="danger">🦈 有怪</button>
          <button type="button" class="btn btn-sm btn-ok" data-ping-kind="extract">🟢 撤离</button>
          <button type="button" class="btn btn-sm btn-primary" data-ping-kind="help">🆘 救命</button>
        </div>
        <div id="raid-bounty-box" class="raid-bounty-box" style="display:none">
          <div id="raid-bounty-head" class="raid-bounty-head">📋 悬赏 0/2</div>
          <div id="raid-bounty-body" class="raid-bounty-body" style="display:none"></div>
        </div>
      </div>
      <div class="panel comic-panel npc-event-panel interactive" id="npc-event-panel" style="display:none">
        <div class="npc-event-head">
          <span id="npc-event-icon" class="npc-event-icon">🎣</span>
          <div class="npc-event-who">
            <b id="npc-event-name">老隋</b>
            <span id="npc-event-title">老渔民</span>
          </div>
          <span id="npc-event-timer" class="npc-event-timer">90s</span>
        </div>
        <div id="npc-event-text" class="npc-event-text"></div>
        <div id="npc-event-options" class="npc-event-options"></div>
      </div>
      <div class="panel comic-panel npc-quest-panel interactive" id="npc-quest-panel" style="display:none">
        <button type="button" id="npc-quest-head" class="npc-quest-head" data-testid="btn-npc-quest-toggle">
          <span id="npc-quest-title">📜 委托 0/12</span>
          <span id="npc-quest-badge" class="npc-quest-badge" style="display:none">可交付 0</span>
          <span id="npc-quest-caret" class="npc-quest-caret">▸</span>
        </button>
        <div id="npc-quest-list" class="npc-quest-list" style="display:none"></div>
      </div>
      <div id="sea-radar" class="sea-radar" style="display:none">
        <canvas id="sea-radar-canvas" width="132" height="132"></canvas>
        <div id="sea-radar-foot" class="sea-radar-foot"></div>
      </div>
  `;
}

export function syncTopBar(self: HudTopBarHost, snap: AuthoritativeWorldSnapshot): void {
  // Top Scrap-Wood Resource Bar (Artwork 6 layout)
  const inRaid = snap.mode === 'SEA_RAID' && snap.raid !== null;
  const srcStacks = inRaid ? snap.selfInventory.backpack : snap.shelter.storage;
  const wood = countItemInStacks(srcStacks, 'driftwood');
  const poly = countItemInStacks(srcStacks, 'polymer_scrap');
  const alloy = countItemInStacks(srcStacks, 'scrap_alloy');
  const water = countItemInStacks(srcStacks, 'water_pouch');
  const food =
    countItemInStacks(srcStacks, 'salted_fish') +
    countItemInStacks(srcStacks, 'dried_fish') +
    countItemInStacks(srcStacks, 'raw_fish') +
    countItemInStacks(srcStacks, 'sea_greens');
  const resSig = `${inRaid ? 1 : 0}:${wood}:${poly}:${alloy}:${water}:${food}`;
  if (resSig !== self.lastResSig) {
    self.lastResSig = resSig;
    self.resStripEl.innerHTML = `
      <div class="wood-chip">${renderItemIconHtml('driftwood', 22)}<span>木 <b>${wood}</b></span></div>
      <div class="wood-chip">${renderItemIconHtml('polymer_scrap', 22)}<span>塑 <b>${poly}</b></span></div>
      <div class="wood-chip">${renderItemIconHtml('scrap_alloy', 22)}<span>金 <b>${alloy}</b></span></div>
      <div class="wood-chip">${renderItemIconHtml('water_pouch', 22)}<span>水 <b>${water}</b></span></div>
      <div class="wood-chip">${renderItemIconHtml('dried_fish', 22)}<span>食 <b>${food}</b></span></div>
    `;
  }

  // Live vitals meters
  const v = snap.selfVitals;
  setWidth(self.hpFill, `${Math.round((v.hp / Math.max(1, v.maxHp)) * 100)}%`);
  setText(self.hpText, `${Math.ceil(v.hp)}`);
  setWidth(self.hungerFill, `${Math.round((v.hunger / Math.max(1, v.maxHunger)) * 100)}%`);
  setText(self.hungerText, `${Math.round(v.hunger)}`);
  setWidth(self.thirstFill, `${Math.round((v.thirst / Math.max(1, v.maxThirst)) * 100)}%`);
  setText(self.thirstText, `${Math.round(v.thirst)}`);
  setWidth(self.staminaFill, `${Math.round((v.stamina / Math.max(1, v.maxStamina)) * 100)}%`);

  // Captain level / XP / big-camp upgrade eligibility.
  const progression = snap.shelter.progression ?? { level: 1, xp: 0, totalXp: 0, campLevel: 1 };
  const nextXp = xpToNextLevel(progression.level);
  setText(self.captainLevelEl, `Lv.${progression.level}`);
  setText(self.captainHeaderEl, `Lv.${progression.level} · 营地${progression.campLevel}`);
  setText(self.captainXpTextEl, nextXp > 0 ? `${progression.xp}/${nextXp}` : 'MAX');
  setWidth(
    self.captainXpFillEl,
    `${nextXp > 0 ? Math.min(100, (progression.xp / nextXp) * 100) : 100}%`
  );
  setText(self.campLevelEl, `大本营 Lv.${progression.campLevel}`);
  const campReq = campUpgradeRequirement(progression.campLevel);
  const campReady = canUpgradeCamp(progression);
  const hasCampCore = snap.shelter.buildings.some((b) => b.kind === 'camp_core');
  if (!hasCampCore && !self.campIntroShown) {
    self.campIntroShown = true;
    self.pushToast('开局目标：先在 4 格甲板上建造 2×2 大本营，再围绕它扩建', 'info');
  }
  const campCosts = campUpgradeCost(progression.campLevel);
  const campAffordable = campCosts.every(
    (c) => countItemInStacks(snap.shelter.storage, c.itemId) >= c.qty
  );
  const showCampReady = hasCampCore && progression.campLevel < 5 && campReady && campAffordable;
  self.campUpgradeBtn.classList.toggle('ready', showCampReady);
  if (!hasCampCore) {
    setText(self.campUpgradeBtn, '先建造大本营');
    self.campUpgradeBtn.disabled = true;
    setTitle(self.campUpgradeBtn, '在建造菜单放置「浮动大本营」后才能升级大本营等级');
  } else if (progression.campLevel >= 5) {
    setText(self.campUpgradeBtn, '大本营已满级');
    self.campUpgradeBtn.disabled = true;
    setTitle(self.campUpgradeBtn, '大本营已经升到最高等级');
  } else if (!campReady) {
    setText(self.campUpgradeBtn, `Lv.${campReq} 解锁`);
    self.campUpgradeBtn.disabled = true;
    setTitle(self.campUpgradeBtn, `船长等级达到 ${campReq} 后才能升级大本营`);
  } else {
    setText(self.campUpgradeBtn, campAffordable ? '升级大本营' : '材料不足');
    self.campUpgradeBtn.disabled = !campAffordable;
    setTitle(
      self.campUpgradeBtn,
      campCosts.map((c) => `${ITEMS[c.itemId].name} ${c.qty}`).join(' · ')
    );
  }

  // One-shot low-thirst / low-hunger warnings pointing at the real buttons (P1-5).
  if (v.thirst > 50) self.lowThirstWarnStage = 0;
  if (v.thirst < 30 && v.thirst >= 10 && self.lowThirstWarnStage < 1) {
    self.lowThirstWarnStage = 1;
    self.pushToast('口渴低于 30：点「喝水」或出航前先补水', 'warn');
  }
  if (v.thirst < 10 && self.lowThirstWarnStage < 2) {
    self.lowThirstWarnStage = 2;
    self.pushToast('严重口渴！立即喝水，否则会持续掉血', 'danger');
  }
  if (v.hunger > 50) self.lowHungerWarnStage = 0;
  if (v.hunger < 30 && v.hunger >= 10 && self.lowHungerWarnStage < 1) {
    self.lowHungerWarnStage = 1;
    self.pushToast('饱食低于 30：点「进食」或出航前先吃鱼', 'warn');
  }
  if (v.hunger < 10 && self.lowHungerWarnStage < 2) {
    self.lowHungerWarnStage = 2;
    self.pushToast('严重饥饿！立即进食，否则会持续掉血', 'danger');
  }

  if (self.lastWeaponLv !== snap.selfGear.weaponLevel) {
    self.lastWeaponLv = snap.selfGear.weaponLevel;
    const iconUrl = WEAPON_ICON_URLS[snap.selfGear.weaponLevel];
    self.weaponBtnImg.src = iconUrl;
    if (self.shelterWeaponBtnImg) self.shelterWeaponBtnImg.src = iconUrl;
  }

  const onlineCount = snap.members.filter((m) => m.online).length;
  setText(
    self.statusChipEl,
    self.networkRttMs !== null
      ? `房间 ${snap.roomCode} · ${onlineCount}人 · ${self.networkRttMs}ms`
      : `房间 ${snap.roomCode} · ${onlineCount}人`
  );
}

export function syncToasts(self: HudTopBarHost): void {
  const now = performance.now();
  self.toasts = self.toasts.filter((t) => t.expiresAt > now);
  const noticeSig = self.toasts.map((t) => `${t.level}:${t.text}`).join('|');
  const sigChanged = noticeSig !== self.lastNoticeSig;
  if (sigChanged) {
    self.lastNoticeSig = noticeSig;
    self.noticeEl.innerHTML = self.toasts
      .map((t) => {
        const salvage = /打捞|钩爪|抛钩|物资/.test(t.text);
        return `<div class="toast toast-${t.level}${salvage ? ' toast-salvage' : ''}">${t.text}</div>`;
      })
      .join('');
  }
  if ((sigChanged || self.lastNoticeTop < 0) && self.toasts.length > 0) {
    const topRect = self.topHudEl.getBoundingClientRect();
    const isShortLandscape = window.innerHeight <= 560 && window.innerWidth > window.innerHeight;
    const maxNoticeTop = isShortLandscape
      ? Math.max(48, Math.round(window.innerHeight - 168))
      : Math.max(80, Math.round(window.innerHeight - 220));
    const noticeTop = Math.min(Math.round(topRect.bottom + 4), maxNoticeTop);
    const noticeLeft = Math.round(topRect.left);
    if (noticeTop !== self.lastNoticeTop) {
      self.noticeEl.style.top = `${noticeTop}px`;
      self.lastNoticeTop = noticeTop;
    }
    if (noticeLeft !== self.lastNoticeLeft) {
      self.noticeEl.style.left = `${noticeLeft}px`;
      self.lastNoticeLeft = noticeLeft;
    }
  }
}

export function syncBaseOps(self: HudTopBarHost, snap: AuthoritativeWorldSnapshot): void {
  const plan = planRepairAll(snap.shelter);
  const readyCount = snap.shelter.buildings.filter((b) => b.readyQty > 0).length;
  const costTxt = plan.cost.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join(' ');
  const sig = `${snap.mode}:${plan.total}:${plan.affordable}:${costTxt}:${readyCount}`;
  if (sig === self.lastOpsSig) return;
  self.lastOpsSig = sig;
  const showRepair = snap.mode !== 'SEA_RAID' && plan.total > 0;
  self.repairAllBtn.style.display = showRepair ? '' : 'none';
  if (showRepair) {
    self.repairAllBtn.textContent = `🔧 一键修复 ${plan.total} 处 · ${costTxt}`;
    self.repairAllBtn.title =
      plan.affordable >= plan.total
        ? `修补全部受损甲板与围墙，消耗 ${costTxt}`
        : `仓库材料只够修 ${plan.affordable} 处（共 ${plan.total} 处），先修最破损的`;
    self.repairAllBtn.classList.toggle('btn-ok', plan.affordable >= plan.total);
    self.repairAllBtn.classList.toggle('btn-warm', plan.affordable < plan.total);
  }
  self.collectAllLabelEl.textContent = readyCount > 0 ? `收取 ${readyCount}` : '收取';
}
