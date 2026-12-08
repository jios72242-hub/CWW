import { BUILDING_CATEGORY, BUILDING_ORDER, BUILDING_SUMMARY, BUILDINGS, RAFT_GRID_CONFIG, buildingCenter } from '../../shared/config/buildings.ts';
import { formatBuildingStats } from '../../shared/config/buildingStats.ts';
import { BARRICADE_CONFIG } from '../../shared/config/barricades.ts';
import { ADJACENCY_RULES } from '../../shared/config/adjacency.ts';
import { NPC_DEFS } from '../../shared/config/npcEvents.ts';
import { HOSTILE_FISH } from '../../shared/config/hostileFish.ts';
import {
  FISH_CATALOG,
  FISH_SPECIES_ORDER,
  fishRarityColor
} from '../../shared/config/fishCatalog.ts';
import {
  buildingUnlockText,
  buildingUpgradeRequirementText,
  canUpgradeBuildingLevel,
  canUpgradeCamp,
  canUpgradeGear,
  gearUnlockText,
  campUpgradeCost,
  campUpgradeRequirement,
  isBuildingUnlocked,
  xpToNextLevel
} from '../../shared/config/progression.ts';
import { activeNpcEvent, npcOptionAffordable } from '../../shared/sim/npcEvents.ts';
import { migrateSaveData } from '../../shared/save/saveMigration.ts';
import { WALL_DEFS, WALL_ORDER, isWallKind } from '../../shared/config/walls.ts';
import { CAPTIVE_DISEASE_LABELS, CAPTIVE_SPECIALTY_LABELS } from '../../shared/config/power.ts';
import {
  captiveCapacity,
  captiveEfficiency,
  captiveExtractionFailureChance
} from '../../shared/sim/powerSystem.ts';
import { CRAFT_RECIPES, GEAR_REPAIR_COST, GEAR_UPGRADE_RECIPES, ITEMS } from '../../shared/config/items.ts';
import { evaluateDistanceLootBand, LOOT_BANDS } from '../../shared/config/lootTables.ts';
import { TUTORIAL_STEP_VIEWS } from '../../shared/config/tutorial.ts';
import { DIVING_CONFIG, FIRST_RUN_CONFIG, GEAR_CONFIG, SALVAGE_CONFIG, TIME_CONFIG, BOAT_LOAD_CONFIG, BOAT_TIER_CONFIG, boatTierConfig } from '../../shared/config/timeAndSurvival.ts';
import type { ClientMessage } from '../../shared/protocol/messages.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol/messages.ts';
import { calcBoatLoad, calcStacksValue, calcStacksWeightKg, countItemInStacks, hasRequiredItems } from '../../shared/sim/inventory.ts';
import { getBuildingUtilityPorts, getFacilityLinkBonuses, isAdjacentToRaft, isEdgeWaterTile } from '../../shared/sim/shelterSim.ts';
import type {
  AuthoritativeWorldSnapshot,
  AvatarStyleId,
  BuildingKind,
  ItemId,
  RaidPingKind,
  RaidResultSummary,
  WallKind
} from '../../shared/types.ts';
import type { AudioSystem } from '../audio/audioSystem.ts';
import {
  AVATAR_PORTRAIT_URLS,
  HERO_SCENE_URL,
  HOOK_SLING_ICON_URL,
  HUD_SVGS,
  RAFT_TILE_ICON_URLS,
  renderBuildingIconHtml,
  renderItemIconHtml,
  renderWallIconHtml,
  TUB_BOAT_ICON_URL,
  WEAPON_ICON_URLS
} from './comicIcons.ts';

export type DrawerKind = 'none' | 'bag' | 'build' | 'craft' | 'captives';
/** What the build-placement mode is currently placing: a facility, an edge barricade or a wall. */
export type BuildSelection = BuildingKind | 'barricade' | WallKind;

export interface HudCallbacks {
  onConnectSolo: (name: string, avatar: AvatarStyleId, slot: string) => void;
  onConnectWs: (
    wsUrl: string,
    name: string,
    avatar: AvatarStyleId,
    slot: string,
    createRoom: boolean,
    roomCode?: string
  ) => void;
  onSend: (msg: ClientMessage) => void;
  onToggleHookAction: () => void;
  onSmartSalvageAction: () => void;
  onCancelHookAction: () => void;
  onTriggerExtractAction: () => void;
  onFireWeaponAction: () => void;
  onSelectBuildKind: (kind: BuildSelection | null) => void;
  onDisconnect: () => void;
  onResumeFromPause: () => void;
  onExitToLobby: () => void;
  onQualityChange?: (mode: 'hd' | 'smooth') => void;
  onSaveNow?: () => void;
  onDeleteSave?: () => void;
  onImportSave?: (
    rawJson: string,
    name: string,
    avatar: AvatarStyleId,
    slot: string
  ) => { ok: boolean; error?: string };
  onBuildingInspect?: (kind: string, level: number, gx: number, gz: number) => void;
  onBuildingInspectEnd?: () => void;
  onShelterStrikeAction?: () => void;
  onToggleWireMode?: (active: boolean) => void;
  onToggleCampSleep?: () => void;
}

function compassArrow(dx: number, dz: number): string {
  const ang = Math.atan2(dx, -dz) * (180 / Math.PI);
  const dirs = ['↑北', '↗东北', '→东', '↘东南', '↓南', '↙西南', '←西', '↖西北'];
  const idx = Math.round(((ang + 360) % 360) / 45) % 8;
  return dirs[idx];
}

export class ClientHud {
  private root: HTMLElement;
  private audio: AudioSystem;
  private cb: HudCallbacks;

  public touchMoveX = 0;
  public touchMoveZ = 0;
  public touchDive = 0;
  public touchSprint = false;
  /** Touch-only "hold to return" state; the keyboard equivalent is R. */
  public touchExtract = false;
  /** Set every frame by the input layer so the HUD knows whether R/touch is held. */
  public extractHoldInput = false;
  public selectedBuildKind: BuildSelection | null = null;
  public demolishMode = false;
  public wireMode = false;
  public wireSourceUid: string | null = null;
  /** True while the point-targeted salvage hook is selected. */
  public hookArmed = false;
  public selectedRaftCoord: { gx: number; gz: number } | null = null;

  private paused = false;
  private pauseVisible = false;
  private helpVisible = false;
  private lowO2WarnStage = 0;
  private lowThirstWarnStage = 0;
  private lowHungerWarnStage = 0;
  private lastExtractProgress = 0;
  private machineHoldTimer: ReturnType<typeof setTimeout> | null = null;
  private machineHoldCleanup: (() => void) | null = null;

  private activeDrawer: DrawerKind = 'none';
  public deckPlacementMode = false;
  private quickBuildAnchor: { gx: number; gz: number } | null = null;
  private buildWorkerUid: string | null = null;
  private selectedCaptives = new Set<string>();
  private campIntroShown = false;
  private buildCategory: 'deck' | 'attack' | 'defense' | 'development' | 'built' = 'development';
  private inLobby = true;
  private chosenAvatar: AvatarStyleId = 'orange_diver';
  private chosenSlot = '1';
  private wsUrlDefault = 'ws://127.0.0.1:8787';
  private lastDrawerSig = '';
  private lastResSig = '';
  private lastPrepSig = '';
  private lastNoticeSig = '';
  private lastWeaponLv = 0;
  private latestSnap: AuthoritativeWorldSnapshot | null = null;
  private pendingResult: RaidResultSummary | null = null;
  private toasts: Array<{ text: string; level: string; expiresAt: number }> = [];

  private lobbyEl!: HTMLElement;
  private hudWrap!: HTMLElement;
  private topHudEl!: HTMLElement;
  private resStripEl!: HTMLElement;
  private noticeEl!: HTMLElement;
  private diveGaugeEl!: HTMLElement;
  private diveFillEl!: HTMLElement;
  private diveTextEl!: HTMLElement;
  private lastNoticeTop = -1;
  private lastNoticeLeft = -1;
  private lastPlacementVisible = false;
  private stormBannerEl!: HTMLElement;
  private weatherBossAlertEl!: HTMLElement;
  private captainLevelEl!: HTMLElement;
  private captainHeaderEl!: HTMLElement;
  private captainXpFillEl!: HTMLElement;
  private captainXpTextEl!: HTMLElement;
  private campLevelEl!: HTMLElement;
  private campUpgradeBtn!: HTMLButtonElement;
  private defensePanelEl!: HTMLElement;
  private defWaveEl!: HTMLElement;
  private defPhaseEl!: HTMLElement;
  private defTimerEl!: HTMLElement;
  private defFishEl!: HTMLElement;
  private defKillsEl!: HTMLElement;
  private defTurretsEl!: HTMLElement;
  private defHintEl!: HTMLElement;
  private defStartBtn!: HTMLButtonElement;
  private defPowerEl!: HTMLElement;
  private defPowerFillEl!: HTMLElement;
  private overloadBtn!: HTMLButtonElement;
  private defFireRowEl!: HTMLElement;
  private defFireTextEl!: HTMLElement;
  private extinguishBtn!: HTMLButtonElement;
  private captiveBadgeEl!: HTMLElement;
  private tabCaptivesBtn!: HTMLButtonElement;
  private boatLoadPanelEl!: HTMLElement;
  private boatTierTitleEl!: HTMLElement;
  private boatLoadTextEl!: HTMLElement;
  private boatLoadSpeedEl!: HTMLElement;
  private draftFillEl!: HTMLElement;
  private draftMarkerEl!: HTMLElement;
  private draftTrackEl!: HTMLElement;
  private jettisonBtn!: HTMLButtonElement;
  private turboBtn!: HTMLButtonElement;
  private sonarBtn!: HTMLButtonElement;
  private pingToggleBtn!: HTMLButtonElement;
  private pingPopoverEl!: HTMLElement;
  private pingPopoverOpen = false;
  private bountyBoxEl!: HTMLElement;
  private bountyHeadEl!: HTMLElement;
  private bountyBodyEl!: HTMLElement;
  private bountyExpanded = false;
  private lastBountySig = '';
  private sharkAlertEl!: HTMLElement;
  public relocatingUid: string | null = null;
  private npcEventPanelEl!: HTMLElement;
  private npcEventIconEl!: HTMLElement;
  private npcEventNameEl!: HTMLElement;
  private npcEventTitleEl!: HTMLElement;
  private npcEventTimerEl!: HTMLElement;
  private npcEventTextEl!: HTMLElement;
  private npcEventOptionsEl!: HTMLElement;
  private lastNpcEventId: string | null = null;
  private lastNpcAffordSig = '';
  private buildPlacementBarEl!: HTMLElement;
  private buildPlacementTitleEl!: HTMLElement;
  private buildPlacementCostEl!: HTMLElement;
  private buildingMenuEl!: HTMLElement;
  private upgradeTodoBtn!: HTMLButtonElement;
  private upgradeTodoPanel!: HTMLElement;
  private upgradeTodoBadge!: HTMLElement;
  private upgradeTodoOpen = false;
  private lastTodoSig = '';
  private drawerInteracting = false;
  private lastRenderedSnap: AuthoritativeWorldSnapshot | null = null;
  private lastWorkerOptionsHtml = '';
  private joyActivePid: number | null = null;
  private joyTouchActive = false;
  private joyTouchId = -1;
  private cachedJoyRect: DOMRect | null = null;
  private lastDefenseEventId = 0;
  private defenseEventInit = false;
  private demolishBannerEl!: HTMLElement;
  private wireBannerEl!: HTMLElement;
  private tutorialEl!: HTMLElement;
  private drawerEl!: HTMLElement;
  private controlsEl!: HTMLElement;
  private resultModalEl!: HTMLElement;
  private prepEl!: HTMLElement;
  private extractHintEl!: HTMLElement;
  private returnHoldBtn!: HTMLButtonElement;
  private pauseMenuEl!: HTMLElement;
  private helpEl!: HTMLElement;
  private extractLblEl!: HTMLElement;

  private hpFill!: HTMLElement;
  private hpText!: HTMLElement;
  private hungerFill!: HTMLElement;
  private hungerText!: HTMLElement;
  private thirstFill!: HTMLElement;
  private thirstText!: HTMLElement;
  private staminaFill!: HTMLElement;
  private o2Row!: HTMLElement;
  private o2Fill!: HTMLElement;
  private o2Text!: HTMLElement;
  private o2EtaEl!: HTMLElement;
  private statusChipEl!: HTMLElement;
  private timerBadgeEl!: HTMLElement;
  private compassEl!: HTMLElement;
  private compassTextEl!: HTMLElement;
  private hookAimBarEl!: HTMLElement;
  private extractWrapEl!: HTMLElement;
  private extractFillEl!: HTMLElement;
  private joyKnob!: HTMLElement;
  private raidControlGroup!: HTMLElement;
  private shelterControlGroup!: HTMLElement;
  private weaponBtnImg!: HTMLImageElement;
  private shelterStrikeBtn!: HTMLButtonElement;
  private shelterWeaponBtnImg!: HTMLImageElement;
  private campSleepBtn!: HTMLButtonElement;
  private lastModeRendered = '';
  private networkRttMs: number | null = null;

  constructor(
    root: HTMLElement,
    audio: AudioSystem,
    cb: HudCallbacks,
    initialSlot = '1',
    initialWsUrl = 'ws://127.0.0.1:8787'
  ) {
    this.root = root;
    this.audio = audio;
    this.cb = cb;
    this.chosenSlot = initialSlot;
    this.wsUrlDefault = initialWsUrl;
    this.buildStaticDom();
  }

  public setNetworkRtt(rttMs: number | null): void {
    this.networkRttMs = rttMs;
  }

  private buildStaticDom(): void {
    this.root.innerHTML = '';

    // 1. Lobby screen featuring Hero Concept Art + Character Portrait Cards
    this.lobbyEl = document.createElement('div');
    this.lobbyEl.className = 'modal-backdrop';
    this.lobbyEl.innerHTML = `
      <div class="panel comic-panel lobby-card interactive">
        <div class="hero-banner-wrap">
          <img src="${HERO_SCENE_URL}" alt="海上翻身" class="hero-banner-img" />
          <div class="hero-banner-overlay">
            <span class="chip chip-gold">海上搜打撤 · 明亮彩漫版</span>
            <h1 class="title-heading">海上翻身</h1>
          </div>
        </div>
        <p class="subtitle">探索深潜沉船遗物 · 盐水炮与电击桨防身 · 暴风雨前赶回回归点撤离</p>

        <div class="form-row">
          <label>海员代号</label>
          <input id="input-player-name" class="text-input" maxlength="14" value="拾荒船长" />
        </div>

        <div class="avatar-picker" id="avatar-picker">
          <button type="button" class="avatar-card selected" data-avatar="orange_diver">
            <img src="${AVATAR_PORTRAIT_URLS.orange_diver}" alt="原创主角" class="avatar-portrait" />
            <span>原创主角</span>
          </button>
          <button type="button" class="avatar-card" data-avatar="cyan_ranger">
            <img src="${AVATAR_PORTRAIT_URLS.cyan_ranger}" alt="机修岑姐" class="avatar-portrait" />
            <span>机修岑姐</span>
          </button>
          <button type="button" class="avatar-card" data-avatar="lime_tinker">
            <img src="${AVATAR_PORTRAIT_URLS.lime_tinker}" alt="游商阿蔚" class="avatar-portrait" />
            <span>游商阿蔚</span>
          </button>
        </div>

        <div class="form-row">
          <label>身份档位（用于多开联机与断线重连）</label>
          <div class="slot-row" id="slot-picker">
            <button type="button" class="btn btn-sm slot-btn" data-slot="1">档位 1</button>
            <button type="button" class="btn btn-sm slot-btn" data-slot="2">档位 2</button>
            <button type="button" class="btn btn-sm slot-btn" data-slot="3">档位 3</button>
          </div>
        </div>

        <div class="form-row">
          <label>画面清晰度（手机发烫/掉帧时选流畅）</label>
          <div class="quality-row">
            <button type="button" id="btn-quality-hd" class="btn btn-sm quality-btn" data-quality="hd">高清</button>
            <button type="button" id="btn-quality-smooth" class="btn btn-sm quality-btn" data-quality="smooth">流畅</button>
          </div>
        </div>

        <div id="lobby-save-info" class="lobby-save-info dim">本地存档：暂无（开始单人游戏会自动创建）</div>
        <div class="lobby-actions">
          <button type="button" id="btn-play-solo" class="btn btn-warm btn-lg">
            <img src="${TUB_BOAT_ICON_URL}" alt="出海" width="28" height="28" class="comic-sprite-icon" />
            单人出海（本地权威存档）
          </button>
          <button type="button" id="btn-export-save" class="btn">💾 导出存档</button>
          <button type="button" id="btn-import-save" class="btn">📂 导入存档</button>
          <input type="file" id="input-import-save" accept=".json,application/json" style="display:none" />
          <button type="button" id="btn-load-save" class="btn">💾 读取存档</button>
          <button type="button" id="btn-delete-save-lobby" class="btn btn-danger">🗑 删除存档</button>
        </div>

        <div class="divider-line"><span>或在线多人联机 (2~4人合作庇护所 · 云端权威服)</span></div>

        <div class="form-row">
          <input id="input-ws-url" class="text-input" value="${this.wsUrlDefault}" />
        </div>
        <div class="ws-actions">
          <button type="button" id="btn-create-room" class="btn btn-primary">创建房间（生成6位房间码）</button>
          <div class="join-group">
            <input id="input-room-code" class="text-input code-input" maxlength="6" placeholder="输入房间码" />
            <button type="button" id="btn-join-room" class="btn btn-ok">加入房间</button>
          </div>
        </div>
      </div>
    `;
    this.root.appendChild(this.lobbyEl);
    this.refreshLobbySaveSummary();

    // 2. Persistent In-Game HUD Layer (Scrap-Wood & Porthole Comic Toolkit)
    this.hudWrap = document.createElement('div');
    this.hudWrap.className = 'hud-wrap';
    this.hudWrap.style.display = 'none';

    this.topHudEl = document.createElement('div');
    this.topHudEl.className = 'hud-top';
    this.topHudEl.innerHTML = `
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
    `;

    this.stormBannerEl = document.createElement('div');
    this.stormBannerEl.className = 'storm-banner';
    this.stormBannerEl.style.display = 'none';

    this.weatherBossAlertEl = document.createElement('div');
    this.weatherBossAlertEl.className = 'weather-boss-alert';
    this.weatherBossAlertEl.dataset.testid = 'weather-boss-alert';
    this.weatherBossAlertEl.style.display = 'none';

    this.demolishBannerEl = document.createElement('div');
    this.demolishBannerEl.className = 'storm-banner demolish-banner';
    this.demolishBannerEl.style.display = 'none';
    this.demolishBannerEl.textContent = '🧹 拆除模式已开启：直接点击甲板上画红圈的设施即可拆除（90%返还建造/升级材料）';

    this.wireBannerEl = document.createElement('div');
    this.wireBannerEl.id = 'wire-mode-banner';
    this.wireBannerEl.className = 'storm-banner wire-mode-banner';
    this.wireBannerEl.style.display = 'none';
    this.wireBannerEl.textContent = '🔌 水电连线：点击第1座设施作为起点，再点第2座同属性(⚡供电 / 💧供水)设施连接/断开';

    this.tutorialEl = document.createElement('div');
    this.tutorialEl.className = 'panel comic-panel tutorial-pill interactive';
    this.tutorialEl.style.display = 'none';

    this.noticeEl = document.createElement('div');
    this.noticeEl.className = 'notice-stack';

    this.diveGaugeEl = document.createElement('div');
    this.diveGaugeEl.className = 'dive-depth-gauge';
    this.diveGaugeEl.style.display = 'none';
    this.diveGaugeEl.innerHTML = `
      <div class="dive-depth-title">水深</div>
      <div class="dive-depth-track"><div id="dive-depth-fill" class="dive-depth-fill"></div></div>
      <div id="dive-depth-text" class="dive-depth-value">0.0m</div>
    `;
    document.body.appendChild(this.diveGaugeEl);
    this.diveFillEl = this.diveGaugeEl.querySelector('#dive-depth-fill') as HTMLElement;
    this.diveTextEl = this.diveGaugeEl.querySelector('#dive-depth-text') as HTMLElement;

    this.drawerEl = document.createElement('div');
    this.drawerEl.className = 'panel comic-panel drawer-panel interactive';
    this.drawerEl.style.display = 'none';
    // Do not rebuild the drawer DOM in the middle of a tap: the 20 Hz production updates used
    // to replace the upgrade button between pointerdown and click, swallowing the action.
    this.drawerEl.addEventListener('pointerdown', () => { this.drawerInteracting = true; }, true);
    // Tapping outside an open drawer closes it. Capture phase and stopPropagation ensure the
    // same tap does not also cast a hook / place a building underneath the closing menu.
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (this.activeDrawer === 'none') return;
        const target = e.target instanceof Node ? e.target : null;
        if (!target) return;
        if (this.drawerEl.contains(target)) return;
        if (target instanceof Element && target.closest('.drawer-tabs')) return;
        e.stopPropagation();
        this.activeDrawer = 'none';
        this.drawerEl.style.display = 'none';
        this.lastDrawerSig = '';
        this.selectedBuildKind = null;
        this.cb.onSelectBuildKind(null);
      },
      true
    );
    const endDrawerInteraction = () => {
      if (!this.drawerInteracting) return;
      this.drawerInteracting = false;
      // Wait until after the click event (pointerup -> click) before refreshing the drawer,
      // otherwise the button can be replaced under the tap and the action gets swallowed.
      window.setTimeout(() => {
        if (this.drawerInteracting) return;
        if (this.latestSnap && this.activeDrawer !== 'none') {
          this.lastDrawerSig = '';
          this.renderDrawer(this.latestSnap);
        }
      }, 80);
    };
    window.addEventListener('pointerup', endDrawerInteraction);
    window.addEventListener('pointercancel', endDrawerInteraction);

    this.controlsEl = document.createElement('div');
    this.controlsEl.className = 'controls-bottom';
    this.controlsEl.innerHTML = `
      <div id="hook-aim-bar" class="hook-aim-bar interactive" style="display:none">
        <span>🎯 点海面投放</span>
        <button type="button" id="btn-smart-salvage" class="btn btn-sm btn-warm">⚡ 智能打捞</button>
        <button type="button" id="btn-cancel-hook" class="btn btn-sm btn-danger">✕ 取消</button>
      </div>
      <div class="drawer-tabs interactive">
        <button type="button" id="btn-tab-bag" class="btn btn-sm comic-tab">${HUD_SVGS.backpack} 背包/仓库</button>
        <button type="button" id="btn-upgrade-todo" class="btn btn-sm btn-warm" style="display:none">📋 升级待办 <span id="upgrade-todo-badge" class="todo-badge">0</span></button>
        <button type="button" id="btn-tab-build" class="btn btn-sm comic-tab">${HUD_SVGS.hammer} 扩建/建造</button>
        <button type="button" id="btn-demolish-mode" class="btn btn-sm btn-danger">🧹 拆除设施</button>
        <button type="button" id="btn-wire-mode" class="btn btn-sm comic-tab">🔌 水电连线</button>
        <button type="button" id="btn-tab-craft" class="btn btn-sm comic-tab">${HUD_SVGS.wrench} 整备升级</button>
        <button type="button" id="btn-tab-captives" class="btn btn-sm comic-tab" data-testid="tab-captives">⛓ 俘虏 <span id="captive-badge" class="todo-badge" style="display:none">0</span></button>
      </div>
      <div class="thumb-row">
        <div class="joy-wrap interactive">
          <div id="touch-joystick" class="joy-base">
            <div class="joy-tension-arc"></div>
            <div id="touch-joy-knob" class="joy-knob"></div>
          </div>
          <button type="button" id="btn-sprint" class="btn btn-sm porthole-btn art-btn art-accel">疾跑</button>
        </div>

        <div id="shelter-actions" class="action-cluster interactive">
          <button type="button" id="btn-camp-sleep" class="btn btn-ok porthole-btn" style="display:none" title="进入大本营休息快速恢复体力与生命 (E)">
            <span>🛏 睡觉</span>
          </button>
          <button type="button" id="btn-shelter-strike" class="btn btn-danger porthole-btn" title="点击或按 F 键驱赶来袭敌鱼">
            <img id="shelter-weapon-btn-img" src="${WEAPON_ICON_URLS[1]}" alt="驱鱼" width="28" height="28" draggable="false" class="comic-sprite-icon" />
            <span>驱鱼</span>
          </button>
          <button type="button" id="btn-quick-drink" class="btn porthole-btn">
            ${HUD_SVGS.thirst}<span>喝水</span>
          </button>
          <button type="button" id="btn-quick-eat" class="btn porthole-btn">
            ${HUD_SVGS.hunger}<span>进食</span>
          </button>
          <button type="button" id="btn-collect-all" data-testid="btn-harvest-fish" class="btn btn-ok porthole-btn art-btn art-interact2">
            ${HUD_SVGS.pickup}<span>收取</span>
          </button>
          <button type="button" id="btn-start-raid" class="btn btn-warm porthole-btn action-primary">
            <img src="${TUB_BOAT_ICON_URL}" alt="出海" width="32" height="32" draggable="false" class="comic-sprite-icon" />
            <span>出海</span>
          </button>
        </div>

        <div id="raid-actions" class="action-cluster interactive" style="display:none">
          <button type="button" id="btn-return-hold" class="btn btn-ok porthole-btn art-emergency" style="display:none">
            ${HUD_SVGS.pickup}<span>立即返航</span>
          </button>
          <button type="button" id="btn-dive-down" class="btn porthole-btn art-btn art-dive">
            ${HUD_SVGS.dive}<span>下潜</span>
          </button>
          <button type="button" id="btn-dive-up" class="btn porthole-btn art-btn art-surface">
            ${HUD_SVGS.surface}<span>上浮</span>
          </button>
          <button type="button" id="btn-pickup" class="btn btn-ok porthole-btn art-btn art-interact">
            ${HUD_SVGS.pickup}<span>拾取</span>
          </button>
          <button type="button" id="btn-fire-weapon" class="btn btn-danger porthole-btn">
            <img id="weapon-btn-img" src="${WEAPON_ICON_URLS[1]}" alt="武器" width="30" height="30" draggable="false" class="comic-sprite-icon" />
            <span>开火</span>
          </button>
          <button type="button" id="btn-fire-hook" class="btn btn-primary porthole-btn action-primary art-btn art-hook">
            <img src="${HOOK_SLING_ICON_URL}" alt="打捞钩" width="32" height="32" draggable="false" class="comic-sprite-icon" />
            <span id="fire-hook-label">打捞钩</span>
          </button>
        </div>
      </div>
    `;

    // HUD action-button art from the shared reference sheet. Set with `important` so the
    // ID-specific fallback gradients cannot override the bitmap skins.
    const artBase = import.meta.env.BASE_URL || './';
    const ART_BUTTONS: Array<[string, string]> = [
      ['#btn-dive-down', 'btn-dive.webp'],
      ['#btn-dive-up', 'btn-surface.webp'],
      ['#btn-pickup', 'btn-interact-green.webp'],
      ['#btn-collect-all', 'btn-interact-blue.webp'],
      ['#btn-fire-hook', 'btn-blueout.webp'],
      ['#btn-sprint', 'btn-accel.webp'],
      ['#btn-return-hold', 'btn-emergency.webp']
    ];
    for (const [selector, file] of ART_BUTTONS) {
      const el = this.controlsEl.querySelector(selector) as HTMLElement | null;
      if (!el) continue;
      el.style.setProperty('background-image', `url("${artBase}art/ui/${file}")`, 'important');
      el.style.setProperty('background-size', '100% 100%', 'important');
      el.style.setProperty('background-position', 'center', 'important');
      el.style.setProperty('background-repeat', 'no-repeat', 'important');
      el.style.setProperty('background-color', 'transparent', 'important');
      el.style.setProperty('border', '0', 'important');
      el.style.setProperty('box-shadow', 'none', 'important');
    }

    this.resultModalEl = document.createElement('div');    this.resultModalEl.className = 'modal-backdrop';
    this.resultModalEl.style.display = 'none';

    this.pauseMenuEl = document.createElement('div');
    this.pauseMenuEl.className = 'modal-backdrop pause-backdrop';
    this.pauseMenuEl.style.display = 'none';
    this.pauseMenuEl.innerHTML = `
      <div class="panel comic-panel modal-card interactive">
        <h2 style="margin:0 0 6px">⏸ 已暂停</h2>
        <p class="subtitle">单人模式已暂停权威模拟：出航、饥渴、氧气、生产与天气都不会前进。</p>
        <div class="pause-actions">
          <button type="button" id="btn-resume" class="btn btn-warm btn-lg">继续游戏</button>
          <button type="button" id="btn-help" class="btn">操作说明</button>
          <button type="button" id="btn-pause-mute" class="btn">声音开关</button>
          <button type="button" id="btn-exit-lobby" class="btn btn-danger">返回标题（自动保存）</button>
        </div>
      </div>
    `;

    this.helpEl = document.createElement('div');
    this.helpEl.className = 'modal-backdrop';
    this.helpEl.style.display = 'none';
    this.helpEl.innerHTML = `
      <div class="panel comic-panel modal-card interactive help-card">
        <h2 style="margin:0 0 6px">🎮 操作说明</h2>
        <div class="help-grid">
          <div><b>WASD / 方向键</b>移动或航行</div>
          <div><b>Shift</b>按住疾跑</div>
          <div><b>打捞钩</b>：点一次选中，再点海面精确投放或点「智能打捞」；再次点打捞按钮 / 点「✕ 取消」/ 右键 / Esc 可取消</div>
          <div><b>E</b>拾取附近物资</div>
          <div><b>C</b>按住下潜</div>
          <div><b>Space</b>按住上浮</div>
          <div><b>R</b>在回归点单按直接返航</div>
          <div><b>Esc</b>暂停与操作说明</div>
        </div>
        <p class="subtitle">提示：回到绿色回归点并在船上时，按 R 或点击「立即返航」按钮即可直接返航。</p>
        <button type="button" id="btn-help-close" class="btn btn-warm btn-lg" style="width:100%">知道了</button>
      </div>
    `;

    this.hudWrap.append(
      this.topHudEl,
      this.drawerEl,
      this.controlsEl,
      this.resultModalEl,
      this.pauseMenuEl,
      this.helpEl
    );
    this.buildPlacementBarEl = document.createElement('div');
    this.buildPlacementBarEl.id = 'build-placement-bar';
    this.buildPlacementBarEl.className = 'build-placement-bar';
    this.buildPlacementBarEl.style.display = 'none';
    this.buildPlacementBarEl.innerHTML = `
      <span id="build-placement-title" class="build-placement-title">🔨 选位建造</span>
      <span id="build-placement-cost" class="build-placement-cost dim"></span>
      <select id="build-worker-select" class="build-worker-select" title="谁来完成建造">
        <option value="">玩家（立即）</option>
      </select>
      <button type="button" id="btn-cancel-build-placement" class="btn btn-sm btn-warm">✕ 取消</button>
    `;
    this.topHudEl.append(this.buildPlacementBarEl);

    this.buildingMenuEl = document.createElement('div');
    this.buildingMenuEl.className = 'building-context-menu';
    this.buildingMenuEl.style.display = 'none';
    this.root.appendChild(this.buildingMenuEl);
    this.buildingMenuEl.addEventListener('click', (e) => {
      const target = e.target instanceof Element ? e.target.closest('[data-menu-act]') : null;
      if (!(target instanceof HTMLElement)) return;
      const act = target.dataset.menuAct;
      const uid = target.dataset.uid;
      if (act === 'close') {
        this.audio.playUiClick();
        this.closeBuildingMenu();
        return;
      }
      if (!uid) return;
      this.audio.unlock();
      this.audio.playBuild();
      if (act === 'upgrade') {
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'UPGRADE',
          gx: 0,
          gz: 0,
          uid
        });
      } else if (act === 'demolish') {
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'DEMOLISH',
          gx: 0,
          gz: 0,
          uid
        });
      } else if (act === 'wire') {
        const b = this.latestSnap?.shelter.buildings.find((x) => x.uid === uid);
        this.setWireMode(true);
        if (b) this.setWireSource(b.uid, BUILDINGS[b.kind]?.name);
      } else if (act === 'relocate') {
        this.demolishMode = false;
        this.syncDemolishUi();
        this.setWireMode(false);
        this.selectedBuildKind = null;
        this.deckPlacementMode = false;
        this.activeDrawer = 'none';
        this.drawerEl.style.display = 'none';
        this.cb.onSelectBuildKind(null);
        this.relocatingUid = uid;
        this.syncBuildPlacementBar();
      } else if (act === 'sleep') {
        this.cb.onToggleCampSleep?.();
      }
      this.closeBuildingMenu();
    });
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.buildingMenuEl || this.buildingMenuEl.style.display === 'none') return;
        const target = e.target instanceof Node ? e.target : null;
        if (target && this.buildingMenuEl.contains(target)) return;
        this.closeBuildingMenu();
      },
      true
    );

    this.upgradeTodoPanel = document.createElement('div');
    this.upgradeTodoPanel.className = 'panel comic-panel upgrade-todo-panel';
    this.upgradeTodoPanel.style.display = 'none';
    // Appended to body so position:fixed is viewport-relative even inside transformed HUD wrappers.
    document.body.appendChild(this.upgradeTodoPanel);
    this.topHudEl.append(
      this.stormBannerEl,
      this.weatherBossAlertEl,
      this.demolishBannerEl,
      this.wireBannerEl,
      this.tutorialEl,
      this.noticeEl
    );
    this.root.appendChild(this.hudWrap);

    this.resStripEl = this.topHudEl.querySelector('#hud-res-strip')!;
    this.defensePanelEl = this.topHudEl.querySelector('#defense-panel')!;
    this.captainLevelEl = this.topHudEl.querySelector('#captain-level')!;
    this.captainHeaderEl = this.topHudEl.querySelector('#captain-header')!;
    this.captainXpFillEl = this.topHudEl.querySelector('#captain-xp-fill')!;
    this.captainXpTextEl = this.topHudEl.querySelector('#captain-xp')!;
    this.campLevelEl = this.topHudEl.querySelector('#camp-level')!;
    this.campUpgradeBtn = this.topHudEl.querySelector('#btn-upgrade-camp')!;
    this.defWaveEl = this.topHudEl.querySelector('#def-wave')!;
    this.defPhaseEl = this.topHudEl.querySelector('#def-phase')!;
    this.defTimerEl = this.topHudEl.querySelector('#def-timer')!;
    this.defFishEl = this.topHudEl.querySelector('#def-fish')!;
    this.defKillsEl = this.topHudEl.querySelector('#def-kills')!;
    this.defTurretsEl = this.topHudEl.querySelector('#def-turrets')!;
    this.defHintEl = this.topHudEl.querySelector('#def-hint')!;
    this.defStartBtn = this.topHudEl.querySelector('#btn-defense-start')!;
    this.defPowerEl = this.topHudEl.querySelector('#def-power')!;
    this.defPowerFillEl = this.topHudEl.querySelector('#def-power-fill')!;
    this.overloadBtn = this.topHudEl.querySelector('#btn-overload')!;
    this.defFireRowEl = this.topHudEl.querySelector('#def-fire-row')!;
    this.defFireTextEl = this.topHudEl.querySelector('#def-fire-text')!;
    this.extinguishBtn = this.topHudEl.querySelector('#btn-extinguish')!;
    this.tabCaptivesBtn = this.controlsEl.querySelector('#btn-tab-captives')!;
    this.captiveBadgeEl = this.controlsEl.querySelector('#captive-badge')!;
    this.boatLoadPanelEl = this.topHudEl.querySelector('#boat-load-panel')!;
    this.boatTierTitleEl = this.topHudEl.querySelector('#boat-tier-title')!;
    this.boatLoadTextEl = this.topHudEl.querySelector('#boat-load-text')!;
    this.boatLoadSpeedEl = this.topHudEl.querySelector('#boat-load-speed')!;
    this.draftFillEl = this.topHudEl.querySelector('#draft-fill')!;
    this.draftMarkerEl = this.topHudEl.querySelector('#draft-marker')!;
    this.draftTrackEl = this.topHudEl.querySelector('#draft-track')!;
    this.jettisonBtn = this.topHudEl.querySelector('#btn-jettison')!;
    this.turboBtn = this.topHudEl.querySelector('#btn-turbo')!;
    this.sonarBtn = this.topHudEl.querySelector('#btn-sonar')!;
    this.pingToggleBtn = this.topHudEl.querySelector('#btn-ping')!;
    this.pingPopoverEl = this.topHudEl.querySelector('#ping-popover')!;
    this.bountyBoxEl = this.topHudEl.querySelector('#raid-bounty-box')!;
    this.bountyHeadEl = this.topHudEl.querySelector('#raid-bounty-head')!;
    this.bountyBodyEl = this.topHudEl.querySelector('#raid-bounty-body')!;
    this.sharkAlertEl = this.topHudEl.querySelector('#shark-alert')!;
    this.npcEventPanelEl = this.topHudEl.querySelector('#npc-event-panel')!;
    this.npcEventIconEl = this.topHudEl.querySelector('#npc-event-icon')!;
    this.npcEventNameEl = this.topHudEl.querySelector('#npc-event-name')!;
    this.npcEventTitleEl = this.topHudEl.querySelector('#npc-event-title')!;
    this.npcEventTimerEl = this.topHudEl.querySelector('#npc-event-timer')!;
    this.npcEventTextEl = this.topHudEl.querySelector('#npc-event-text')!;
    this.npcEventOptionsEl = this.topHudEl.querySelector('#npc-event-options')!;
    this.buildPlacementTitleEl = this.topHudEl.querySelector('#build-placement-title')!;
    this.buildPlacementCostEl = this.topHudEl.querySelector('#build-placement-cost')!;
    this.upgradeTodoBtn = this.controlsEl.querySelector('#btn-upgrade-todo')!;
    this.upgradeTodoBadge = this.controlsEl.querySelector('#upgrade-todo-badge')!;
    this.upgradeTodoBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.upgradeTodoOpen = !this.upgradeTodoOpen;
      this.renderUpgradeTodo();
    });
    this.upgradeTodoPanel?.addEventListener('click', (e) => {
      const target = e.target instanceof Element ? e.target.closest('[data-todo-close]') : null;
      if (!target) return;
      this.upgradeTodoOpen = false;
      this.renderUpgradeTodo();
    });
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.upgradeTodoOpen) return;
        const t = e.target instanceof Node ? e.target : null;
        if (t && (this.upgradeTodoPanel.contains(t) || this.upgradeTodoBtn.contains(t))) return;
        this.upgradeTodoOpen = false;
        this.renderUpgradeTodo();
      },
      true
    );
    this.topHudEl.querySelector('#btn-cancel-build-placement')?.addEventListener('click', () => {
      this.audio.unlock();
      this.cancelBuildPlacement();
    });
    this.topHudEl.querySelector('#build-worker-select')?.addEventListener('change', (e) => {
      const sel = e.target as HTMLSelectElement;
      this.buildWorkerUid = sel.value || null;
    });
    this.hpFill = this.topHudEl.querySelector('#hp-fill')!;
    this.hpText = this.topHudEl.querySelector('#hp-text')!;
    this.hungerFill = this.topHudEl.querySelector('#hunger-fill')!;
    this.hungerText = this.topHudEl.querySelector('#hunger-text')!;
    this.thirstFill = this.topHudEl.querySelector('#thirst-fill')!;
    this.thirstText = this.topHudEl.querySelector('#thirst-text')!;
    this.staminaFill = this.topHudEl.querySelector('#stamina-fill')!;
    this.o2Row = this.topHudEl.querySelector('#o2-row')!;
    this.o2Fill = this.topHudEl.querySelector('#o2-fill')!;
    this.o2Text = this.topHudEl.querySelector('#o2-text')!;
    this.o2EtaEl = this.topHudEl.querySelector('#o2-eta')!;
    this.statusChipEl = this.topHudEl.querySelector('#hud-room-chip')!;
    this.timerBadgeEl = this.topHudEl.querySelector('#hud-timer-badge')!;
    this.compassEl = this.topHudEl.querySelector('#compass-panel')!;
    this.compassTextEl = this.compassEl.querySelector('#hud-compass-text')!;
    this.hookAimBarEl = this.controlsEl.querySelector('#hook-aim-bar')!;
    this.extractWrapEl = this.topHudEl.querySelector('#extract-wrap')!;
    this.extractFillEl = this.topHudEl.querySelector('#extract-fill')!;
    this.extractHintEl = this.topHudEl.querySelector('#extract-hint')!;
    this.extractLblEl = this.topHudEl.querySelector('#extract-lbl')!;
    this.prepEl = this.topHudEl.querySelector('#prep-panel')!;
    this.joyKnob = this.controlsEl.querySelector('#touch-joy-knob')!;
    this.shelterControlGroup = this.controlsEl.querySelector('#shelter-actions')!;
    this.raidControlGroup = this.controlsEl.querySelector('#raid-actions')!;
    this.returnHoldBtn = this.controlsEl.querySelector('#btn-return-hold')!;
    this.weaponBtnImg = this.controlsEl.querySelector('#weapon-btn-img')!;
    this.shelterStrikeBtn = this.controlsEl.querySelector('#btn-shelter-strike')!;
    this.shelterWeaponBtnImg = this.controlsEl.querySelector('#shelter-weapon-btn-img')!;
    this.campSleepBtn = this.controlsEl.querySelector('#btn-camp-sleep')!;

    this.bindStaticEvents();
    this.highlightSelectedSlot();
  }

  private highlightSelectedSlot(): void {
    this.lobbyEl.querySelectorAll<HTMLElement>('.slot-btn').forEach((b) => {
      b.classList.toggle('btn-warm', b.dataset.slot === this.chosenSlot);
    });
  }

  private bindStaticEvents(): void {
    this.lobbyEl.querySelector('#avatar-picker')?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('.avatar-card');
      if (!btn?.dataset.avatar) return;
      this.chosenAvatar = btn.dataset.avatar as AvatarStyleId;
      this.lobbyEl.querySelectorAll('.avatar-card').forEach((c) => c.classList.remove('selected'));
      btn.classList.add('selected');
    });

    this.lobbyEl.querySelector('#slot-picker')?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('.slot-btn');
      if (!btn?.dataset.slot) return;
      this.chosenSlot = btn.dataset.slot;
      this.highlightSelectedSlot();
    });

    const readName = () =>
      (this.lobbyEl.querySelector('#input-player-name') as HTMLInputElement).value.trim() || '拾荒船长';
    const readWs = () =>
      (this.lobbyEl.querySelector('#input-ws-url') as HTMLInputElement).value.trim() || this.wsUrlDefault;
    const readCode = () =>
      (this.lobbyEl.querySelector('#input-room-code') as HTMLInputElement).value.trim().toUpperCase();

    const qualityButtons = [
      this.lobbyEl.querySelector('#btn-quality-hd') as HTMLButtonElement | null,
      this.lobbyEl.querySelector('#btn-quality-smooth') as HTMLButtonElement | null
    ];
    const applyQualityUi = (mode: 'hd' | 'smooth') => {
      qualityButtons.forEach((b) => b?.classList.toggle('btn-warm', b?.dataset.quality === mode));
    };
    const setQuality = (mode: 'hd' | 'smooth') => {
      localStorage.setItem('cww.quality', mode);
      applyQualityUi(mode);
      this.cb.onQualityChange?.(mode);
    };
    const initialQuality = localStorage.getItem('cww.quality') === 'smooth' ? 'smooth' : 'hd';
    applyQualityUi(initialQuality);
    this.cb.onQualityChange?.(initialQuality);
    qualityButtons.forEach((b) => b?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.audio.unlock();
      this.audio.playUiClick();
      const mode = b.dataset.quality === 'smooth' ? 'smooth' : 'hd';
      setQuality(mode);
    }));

    this.lobbyEl.querySelector('#btn-play-solo')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.inLobby = false;
      this.cb.onConnectSolo(readName(), this.chosenAvatar, this.chosenSlot);
    });

    this.lobbyEl.querySelector('#btn-load-save')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.inLobby = false;
      this.cb.onConnectSolo(readName(), this.chosenAvatar, this.chosenSlot);
    });

    this.lobbyEl.querySelector('#btn-export-save')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      const raw = window.localStorage.getItem('sea_comeback_save_v2');
      if (!raw) return;
      const blob = new Blob([raw], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `海上翻身-存档-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    });

    const importInput = this.lobbyEl.querySelector('#input-import-save') as HTMLInputElement | null;
    this.lobbyEl.querySelector('#btn-import-save')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      if (importInput) {
        importInput.value = '';
        importInput.click();
      }
    });
    importInput?.addEventListener('change', () => {
      const file = importInput.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const raw = typeof reader.result === 'string' ? reader.result : '';
        if (!raw) return;
        const res = this.cb.onImportSave?.(raw, readName(), this.chosenAvatar, this.chosenSlot);
        if (res?.ok) {
          this.inLobby = false;
        } else {
          const info = this.lobbyEl.querySelector('#lobby-save-info');
          if (info) info.textContent = `导入失败：${res?.error ?? '存档格式无效'}`;
        }
      };
      reader.readAsText(file, 'utf-8');
    });
    this.lobbyEl.querySelector('#btn-delete-save-lobby')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      if (!window.confirm('确定删除本地存档并重新开始吗？此操作不可撤销。')) return;
      this.cb.onDeleteSave?.();
    });

    this.lobbyEl.querySelector('#btn-create-room')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.inLobby = false;
      this.cb.onConnectWs(readWs(), readName(), this.chosenAvatar, this.chosenSlot, true);
    });

    this.lobbyEl.querySelector('#btn-join-room')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      const code = readCode();
      if (code.length < 3) {
        this.pushToast('请输入有效的房间码', 'warn');
        return;
      }
      this.inLobby = false;
      this.cb.onConnectWs(readWs(), readName(), this.chosenAvatar, this.chosenSlot, false, code);
    });

    const syncMuteButtons = (muted: boolean) => {
      const topBtn = this.topHudEl.querySelector('#btn-mute-audio');
      if (topBtn) topBtn.textContent = muted ? '🔇' : '🔊';
      const pauseBtn = this.pauseMenuEl.querySelector('#btn-pause-mute');
      if (pauseBtn) pauseBtn.textContent = muted ? '🔇 已静音' : '🔊 声音开关';
    };

    this.topHudEl.querySelector('#btn-mute-audio')?.addEventListener('click', () => {
      syncMuteButtons(this.audio.toggleMute());
    });

    this.topHudEl.querySelector('#btn-save-now')?.addEventListener('click', () => {
      this.audio.playUiClick();
      this.cb.onSaveNow?.();
    });

    this.topHudEl.querySelector('#btn-delete-save')?.addEventListener('click', () => {
      this.audio.playUiClick();
      if (!window.confirm('确定删除本地存档并重新开始吗？此操作不可撤销。')) return;
      this.cb.onDeleteSave?.();
    });

    this.campUpgradeBtn?.addEventListener('click', () => {
      this.audio.playUiClick();
      this.cb.onSend({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'UPGRADE_CAMP',
        gx: 0,
        gz: 0
      });
    });

    this.topHudEl.querySelector('#btn-leave-lobby')?.addEventListener('click', () => {
      this.returnToLobby();
    });

    this.defStartBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.cb.onSend({ type: 'DEFENSE_ACTION', protocolVersion: PROTOCOL_VERSION, action: 'START_WAVE' });
    });

    const toggleDrawer = (d: DrawerKind) => {
      this.audio.unlock();
      this.audio.playUiClick();
      if (d === 'build') {
        this.quickBuildAnchor = null;
        this.deckPlacementMode = false;
      }
      if (this.hookArmed) this.cb.onCancelHookAction();
      this.demolishMode = false;
      this.syncDemolishUi();
      if (this.wireMode) this.setWireMode(false);
      this.activeDrawer = this.activeDrawer === d ? 'none' : d;
      this.lastDrawerSig = '';
      if (this.activeDrawer !== 'build') {
        this.selectedBuildKind = null;
        this.cb.onSelectBuildKind(null);
      }
      if (this.latestSnap) this.renderDrawer(this.latestSnap);
    };

    this.controlsEl.querySelector('#btn-tab-bag')?.addEventListener('click', () => toggleDrawer('bag'));
    this.controlsEl.querySelector('#btn-tab-build')?.addEventListener('click', () => toggleDrawer('build'));
    this.controlsEl.querySelector('#btn-tab-craft')?.addEventListener('click', () => toggleDrawer('craft'));
    this.controlsEl.querySelector('#btn-tab-captives')?.addEventListener('click', () => toggleDrawer('captives'));
    this.overloadBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.cb.onSend({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'TOGGLE_OVERLOAD',
        gx: 0,
        gz: 0
      });
    });
    this.extinguishBtn?.addEventListener('click', () => {
      const fire = this.latestSnap?.shelter.power?.fires[0];
      if (!fire) return;
      this.audio.unlock();
      this.audio.playBuild();
      this.cb.onSend({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'EXTINGUISH_FIRE',
        gx: 0,
        gz: 0,
        uid: fire.uid
      });
    });
    this.jettisonBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playSplash();
      this.cb.onSend({
        type: 'RAID_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'JETTISON',
        withBots: false
      });
    });
    this.turboBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playTurboBoost();
      this.cb.onSend({
        type: 'RAID_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'TURBO_BOOST'
      });
    });
    this.sonarBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playSonarPing();
      this.cb.onSend({
        type: 'RAID_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'SONAR_PULSE'
      });
    });
    this.pingToggleBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.pingPopoverOpen = !this.pingPopoverOpen;
      this.pingPopoverEl.style.display = this.pingPopoverOpen ? 'flex' : 'none';
    });
    this.pingPopoverEl?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-ping-kind]');
      if (!btn) return;
      const pingKind = btn.dataset.pingKind as RaidPingKind;
      this.audio.unlock();
      this.audio.playPingAlert();
      this.pingPopoverOpen = false;
      this.pingPopoverEl.style.display = 'none';
      this.cb.onSend({
        type: 'RAID_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'SEND_PING',
        pingKind,
        x: this.latestSnap?.selfPos.x,
        z: this.latestSnap?.selfPos.z
      });
    });
    this.bountyHeadEl?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.bountyExpanded = !this.bountyExpanded;
      this.bountyBodyEl.style.display = this.bountyExpanded ? 'flex' : 'none';
    });
    this.npcEventOptionsEl?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act="npc-option"]');
      if (!btn || btn.disabled) return;
      const eventId = btn.dataset.event;
      const optionId = btn.dataset.option;
      if (!eventId || !optionId) return;
      this.audio.unlock();
      this.audio.playUiClick();
      this.cb.onSend({
        type: 'NPC_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        eventId,
        optionId
      });
    });
    this.controlsEl.querySelector('#btn-demolish-mode')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.demolishMode = !this.demolishMode;
      if (this.demolishMode) {
        if (this.wireMode) this.setWireMode(false);
        this.activeDrawer = 'none';
        this.drawerEl.style.display = 'none';
        this.selectedBuildKind = null;
        this.cb.onSelectBuildKind(null);
      }
      this.syncDemolishUi();
    });

    this.controlsEl.querySelector('#btn-wire-mode')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.setWireMode(!this.wireMode);
    });

    this.campSleepBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.cb.onToggleCampSleep?.();
    });

    const drinkFirstAvailable = () => {
      const snap = this.latestSnap;
      if (!snap) return;
      const inShelter = snap.mode === 'SHELTER';
      const order: ItemId[] = ['water_pouch', 'sea_greens'];
      let picked: { item: ItemId; fromStorage: boolean } | null = null;
      for (const id of order) {
        if (inShelter && countItemInStacks(snap.shelter.storage, id) > 0) {
          picked = { item: id, fromStorage: true };
          break;
        }
        if (countItemInStacks(snap.selfInventory.backpack, id) > 0 || countItemInStacks(snap.selfInventory.securePod, id) > 0) {
          picked = { item: id, fromStorage: false };
          break;
        }
      }
      const item = picked?.item ?? 'water_pouch';
      const fromStorage = picked ? picked.fromStorage : inShelter;
      this.cb.onSend({
        type: 'USE_CONSUMABLE',
        protocolVersion: PROTOCOL_VERSION,
        itemId: item,
        fromStorage
      });
      if (picked && snap.selfVitals.thirst < snap.selfVitals.maxThirst - 0.5) {
        this.audio.playEatDrink();
      }
    };

    const eatFirstAvailable = () => {
      const snap = this.latestSnap;
      if (!snap) return;
      const inShelter = snap.mode === 'SHELTER';
      const order: ItemId[] = ['salted_fish', 'dried_fish', 'sea_greens', 'raw_fish'];
      let picked: { item: ItemId; fromStorage: boolean } | null = null;
      for (const id of order) {
        if (inShelter && countItemInStacks(snap.shelter.storage, id) > 0) {
          picked = { item: id, fromStorage: true };
          break;
        }
        if (countItemInStacks(snap.selfInventory.backpack, id) > 0 || countItemInStacks(snap.selfInventory.securePod, id) > 0) {
          picked = { item: id, fromStorage: false };
          break;
        }
      }
      const item = picked?.item ?? 'dried_fish';
      const fromStorage = picked ? picked.fromStorage : inShelter;
      this.cb.onSend({
        type: 'USE_CONSUMABLE',
        protocolVersion: PROTOCOL_VERSION,
        itemId: item,
        fromStorage
      });
      if (picked && snap.selfVitals.hunger < snap.selfVitals.maxHunger - 0.5) {
        this.audio.playEatDrink();
      }
    };

    this.controlsEl.querySelector('#btn-quick-drink')?.addEventListener('click', drinkFirstAvailable);
    this.controlsEl.querySelector('#btn-quick-eat')?.addEventListener('click', eatFirstAvailable);

    this.controlsEl.querySelector('#btn-collect-all')?.addEventListener('click', () => {
      this.audio.playCollect();
      this.cb.onSend({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'COLLECT_ALL',
        gx: 0,
        gz: 0
      });
    });

    this.controlsEl.querySelector('#btn-start-raid')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.demolishMode = false;
      this.syncDemolishUi();
      this.setWireMode(false);
      this.activeDrawer = 'none';
      this.drawerEl.style.display = 'none';
      // Starting a raid must not remember a selected building kind, otherwise the player
      // returns from the sea with an invisible build mode still armed.
      this.selectedBuildKind = null;
      this.cb.onSelectBuildKind(null);
      this.cb.onSend({
        type: 'RAID_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'START_RAID',
        withBots: true
      });
    });

    this.controlsEl.querySelector('#btn-smart-salvage')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.audio.unlock();
      this.cb.onSmartSalvageAction();
    });

    this.controlsEl.querySelector('#btn-cancel-hook')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.audio.unlock();
      this.audio.playUiClick();
      this.cb.onCancelHookAction();
    });

    this.controlsEl.querySelector('#btn-fire-hook')?.addEventListener('click', () => {
      this.audio.unlock();
      this.cb.onToggleHookAction();
    });

    this.controlsEl.querySelector('#btn-fire-weapon')?.addEventListener('click', () => {
      this.audio.unlock();
      this.cb.onFireWeaponAction();
    });

    this.shelterStrikeBtn.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.cb.onShelterStrikeAction?.();
    });

    this.controlsEl.querySelector('#btn-pickup')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playCollect();
      this.cb.onSend({ type: 'PICKUP_NEARBY', protocolVersion: PROTOCOL_VERSION });
    });

    const bindHoldDive = (selector: string, val: number) => {
      const btn = this.controlsEl.querySelector(selector) as HTMLElement | null;
      if (!btn) return;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.touchDive = val;
        btn.classList.add('btn-warm');
      });
      const stop = () => {
        if (this.touchDive === val) this.touchDive = 0;
        btn.classList.remove('btn-warm');
      };
      btn.addEventListener('pointerup', stop);
      btn.addEventListener('pointercancel', stop);
      btn.addEventListener('pointerleave', stop);
    };
    bindHoldDive('#btn-dive-down', -1);
    bindHoldDive('#btn-dive-up', 1);

    // Single-tap return button when inside the return beacon (the keyboard equivalent is R).
    if (this.returnHoldBtn) {
      this.returnHoldBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.audio.unlock();
        this.audio.playUiClick();
        this.cb.onTriggerExtractAction();
      });
    }

    // Pause menu / help overlay buttons.
    this.pauseMenuEl.querySelector('#btn-resume')?.addEventListener('click', () => {
      this.audio.playUiClick();
      this.cb.onResumeFromPause();
    });
    this.pauseMenuEl.querySelector('#btn-help')?.addEventListener('click', () => {
      this.audio.playUiClick();
      this.openHelp();
    });
    this.pauseMenuEl.querySelector('#btn-pause-mute')?.addEventListener('click', () => {
      syncMuteButtons(this.audio.toggleMute());
    });
    this.pauseMenuEl.querySelector('#btn-exit-lobby')?.addEventListener('click', () => {
      this.cb.onExitToLobby();
    });
    this.helpEl.querySelector('#btn-help-close')?.addEventListener('click', () => this.closeHelp());
    this.helpEl.addEventListener('pointerdown', (e) => {
      if (e.target === this.helpEl) this.closeHelp();
    });
    this.pauseMenuEl.addEventListener('pointerdown', (e) => {
      if (e.target === this.pauseMenuEl) this.cb.onResumeFromPause();
    });

    this.controlsEl.querySelector('#btn-sprint')?.addEventListener('click', () => {
      this.touchSprint = !this.touchSprint;
      this.controlsEl.querySelector('#btn-sprint')?.classList.toggle('btn-warm', this.touchSprint);
    });

    const joyBase = this.controlsEl.querySelector('#touch-joystick') as HTMLElement | null;
    if (joyBase) {
      window.addEventListener('resize', () => {
        this.cachedJoyRect = null;
      });
      const updateStick = (clientX: number, clientY: number) => {
        const r = this.cachedJoyRect ?? joyBase.getBoundingClientRect();
        this.cachedJoyRect = r;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const maxR = r.width * 0.4;
        const dx = clientX - cx;
        const dy = clientY - cy;
        const dist = Math.hypot(dx, dy);
        const clampD = Math.min(maxR, dist);
        const ang = Math.atan2(dy, dx);
        const kx = Math.cos(ang) * clampD;
        const ky = Math.sin(ang) * clampD;
        this.joyKnob.style.transform = `translate(${kx}px, ${ky}px)`;
        this.touchMoveX = maxR > 0 ? kx / maxR : 0;
        this.touchMoveZ = maxR > 0 ? ky / maxR : 0;
      };
      joyBase.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.joyActivePid = e.pointerId;
        this.cachedJoyRect = joyBase.getBoundingClientRect();
        try {
          joyBase.setPointerCapture(e.pointerId);
        } catch {
          // Synthetic/edge-case pointers may not be capturable; input still works.
        }
        updateStick(e.clientX, e.clientY);
      });
      const resetStick = (e: PointerEvent) => {
        if (e.pointerId !== this.joyActivePid) return;
        this.joyActivePid = null;
        this.touchMoveX = 0;
        this.touchMoveZ = 0;
        this.joyKnob.style.transform = 'translate(0px, 0px)';
      };
      joyBase.addEventListener('pointerup', resetStick);
      joyBase.addEventListener('pointercancel', resetStick);
      // Track pointer globally so sliding off the ring or crossing water never drops input.
      window.addEventListener('pointermove', (e) => {
        if (e.pointerId === this.joyActivePid) updateStick(e.clientX, e.clientY);
      }, { passive: true });
      window.addEventListener('pointerup', resetStick);
      window.addEventListener('pointercancel', resetStick);

      // Touch-event fallback only when Pointer Events are not actively tracking this stick.
      const updateTouch = (t: Touch) => {
        updateStick(t.clientX, t.clientY);
      };
      joyBase.addEventListener('touchstart', (e) => {
        if (this.joyActivePid !== null) return;
        e.preventDefault();
        const t = e.changedTouches[0];
        if (!t) return;
        this.joyTouchActive = true;
        this.joyTouchId = t.identifier;
        this.cachedJoyRect = joyBase.getBoundingClientRect();
        updateTouch(t);
      }, { passive: false });
      joyBase.addEventListener('touchmove', (e) => {
        if (!this.joyTouchActive || this.joyActivePid !== null) return;
        for (const t of Array.from(e.changedTouches)) {
          if (t.identifier === this.joyTouchId) {
            e.preventDefault();
            updateTouch(t);
            break;
          }
        }
      }, { passive: false });
      const endTouch = (e: TouchEvent) => {
        if (!this.joyTouchActive) return;
        for (const t of Array.from(e.changedTouches)) {
          if (t.identifier !== this.joyTouchId) continue;
          this.joyTouchActive = false;
          this.joyTouchId = -1;
          this.touchMoveX = 0;
          this.touchMoveZ = 0;
          this.joyKnob.style.transform = 'translate(0px, 0px)';
          break;
        }
      };
      window.addEventListener('touchend', endTouch);
      window.addEventListener('touchcancel', endTouch);
    }

    this.drawerEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      this.audio.playUiClick();

      if (act === 'build-category') {
        const cat = btn.dataset.cat;
        if (
          cat === 'deck' ||
          cat === 'attack' ||
          cat === 'defense' ||
          cat === 'development' ||
          cat === 'built'
        ) {
          this.buildCategory = cat;
          this.lastDrawerSig = '';
          if (this.latestSnap) this.renderDrawer(this.latestSnap);
        }
      } else if (act === 'close-drawer') {
        this.activeDrawer = 'none';
        this.drawerEl.style.display = 'none';
        this.selectedBuildKind = null;
        this.cb.onSelectBuildKind(null);
      } else if (act === 'move-item') {
        const from = btn.dataset.from as 'backpack' | 'securePod' | 'storage';
        const to = btn.dataset.to as 'backpack' | 'securePod' | 'storage';
        const itemId = btn.dataset.item as ItemId;
        this.cb.onSend({
          type: 'MOVE_ITEM',
          protocolVersion: PROTOCOL_VERSION,
          from,
          to,
          itemId,
          qty: 1
        });
      } else if (act === 'use-item') {
        const itemId = btn.dataset.item as ItemId;
        const fromStorage = btn.dataset.storage === '1';
        this.cb.onSend({
          type: 'USE_CONSUMABLE',
          protocolVersion: PROTOCOL_VERSION,
          itemId,
          fromStorage
        });
        this.audio.playEatDrink();
      } else if (act === 'select-barricade') {
        this.selectedBuildKind = 'barricade';
        this.deckPlacementMode = false;
        this.activeDrawer = 'none';
        this.drawerEl.style.display = 'none';
        this.cb.onSelectBuildKind('barricade');
        this.syncBuildPlacementBar();
        this.audio.playUiClick();
      } else if (act === 'select-wall-kind') {
        const kind = btn.dataset.kind as WallKind;
        this.selectedBuildKind = kind;
        this.deckPlacementMode = false;
        this.activeDrawer = 'none';
        this.drawerEl.style.display = 'none';
        this.cb.onSelectBuildKind(kind);
        this.syncBuildPlacementBar();
        this.audio.playUiClick();
      } else if (act === 'toggle-captive-select') {
        const uid = btn.dataset.uid ?? '';
        if (this.selectedCaptives.has(uid)) this.selectedCaptives.delete(uid);
        else this.selectedCaptives.add(uid);
        this.lastDrawerSig = '';
        if (this.latestSnap) this.renderDrawer(this.latestSnap);
      } else if (act === 'select-all-captives') {
        this.selectedCaptives = new Set((this.latestSnap?.shelter.captives ?? []).map((c) => c.uid));
        this.lastDrawerSig = '';
        if (this.latestSnap) this.renderDrawer(this.latestSnap);
      } else if (act === 'feed-selected') {
        for (const uid of this.selectedCaptives) {
          this.cb.onSend({
            type: 'CAPTIVE_ACTION',
            protocolVersion: PROTOCOL_VERSION,
            action: 'FEED',
            captiveUid: uid
          });
        }
      } else if (act === 'feed-needy-captives') {
        const needy = (this.latestSnap?.shelter.captives ?? []).filter(
          (c) => c.morale < 65 || c.hunger > 45
        );
        for (const c of needy) {
          this.cb.onSend({
            type: 'CAPTIVE_ACTION',
            protocolVersion: PROTOCOL_VERSION,
            action: 'FEED',
            captiveUid: c.uid
          });
        }
        if (needy.length > 0) this.audio.playEatDrink();
      } else if (act === 'salvage-selected') {
        for (const uid of this.selectedCaptives) {
          this.cb.onSend({
            type: 'CAPTIVE_ACTION',
            protocolVersion: PROTOCOL_VERSION,
            action: 'ASSIGN_SALVAGE',
            captiveUid: uid
          });
        }
      } else if (act === 'abandon-selected') {
        if (!window.confirm(`确定放逐选中的 ${this.selectedCaptives.size} 名俘虏？`)) return;
        for (const uid of this.selectedCaptives) {
          this.cb.onSend({
            type: 'CAPTIVE_ACTION',
            protocolVersion: PROTOCOL_VERSION,
            action: 'ABANDON',
            captiveUid: uid
          });
        }
        this.selectedCaptives.clear();
      } else if (act === 'assign-salvage') {
        this.cb.onSend({
          type: 'CAPTIVE_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'ASSIGN_SALVAGE',
          captiveUid: btn.dataset.uid ?? ''
        });
      } else if (act === 'assign-auto-harvest') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'CAPTIVE_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'ASSIGN_AUTO_HARVEST',
          captiveUid: btn.dataset.uid ?? ''
        });
      } else if (act === 'assign-maintenance') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'CAPTIVE_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'ASSIGN_MAINTENANCE',
          captiveUid: btn.dataset.uid ?? ''
        });
      } else if (act === 'treat-captive') {
        this.cb.onSend({
          type: 'CAPTIVE_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'TREAT',
          captiveUid: btn.dataset.uid ?? ''
        });
      } else if (act === 'abandon-captive') {
        if (!window.confirm('确定把这名俘虏放逐下海？')) return;
        this.cb.onSend({
          type: 'CAPTIVE_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'ABANDON',
          captiveUid: btn.dataset.uid ?? ''
        });
      } else if (act === 'feed-captive') {
        this.audio.playEatDrink();
        this.cb.onSend({
          type: 'CAPTIVE_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'FEED',
          captiveUid: btn.dataset.uid ?? ''
        });
      } else if (act === 'assign-captive') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'CAPTIVE_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'ASSIGN',
          captiveUid: btn.dataset.uid ?? '',
          buildingUid: btn.dataset.building
        });
      } else if (act === 'unassign-captive') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'CAPTIVE_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'UNASSIGN',
          captiveUid: btn.dataset.uid ?? ''
        });
      } else if (act === 'upgrade-wall') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'UPGRADE_WALL',
          gx: 0,
          gz: 0,
          uid: btn.dataset.uid
        });
      } else if (act === 'repair-wall') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'REPAIR_WALL',
          gx: 0,
          gz: 0,
          uid: btn.dataset.uid
        });
      } else if (act === 'demolish-wall') {
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'DEMOLISH_WALL',
          gx: 0,
          gz: 0,
          uid: btn.dataset.uid
        });
      } else if (act === 'quick-build') {
        const kind = btn.dataset.kind as BuildingKind;
        const anchor = this.quickBuildAnchor;
        if (!anchor) return;
        this.audio.playBuild();
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'PLACE',
          gx: anchor.gx,
          gz: anchor.gz,
          kind,
          builderUid: this.buildWorkerUid ?? undefined
        });
        this.quickBuildAnchor = null;
        this.activeDrawer = 'none';
        this.drawerEl.style.display = 'none';
      } else if (act === 'select-build-kind') {
        const kind = btn.dataset.kind as BuildingKind;
        this.selectedBuildKind = kind;
        this.deckPlacementMode = false;
        this.activeDrawer = 'none';
        this.drawerEl.style.display = 'none';
        this.cb.onSelectBuildKind(this.selectedBuildKind);
        this.syncBuildPlacementBar();
        this.audio.playUiClick();
      } else if (act === 'start-deck-placement') {
        this.startDeckPlacement();
      } else if (act === 'expand-tile') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'EXPAND_TILE',
          gx: Number(btn.dataset.gx),
          gz: Number(btn.dataset.gz)
        });
      } else if (act === 'place-quick') {
        const kind = btn.dataset.kind as BuildingKind;
        const gx = Number(btn.dataset.gx);
        const gz = Number(btn.dataset.gz);
        this.audio.playBuild();
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'PLACE',
          gx,
          gz,
          kind
        });
      } else if (act === 'stop-machine') {
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'STOP_MACHINE',
          gx: 0,
          gz: 0,
          uid: btn.dataset.uid
        });
      } else if (act === 'upgrade-building') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'UPGRADE',
          gx: 0,
          gz: 0,
          uid: btn.dataset.uid
        });
      } else if (act === 'demolish-building') {
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'DEMOLISH',
          gx: 0,
          gz: 0,
          uid: btn.dataset.uid
        });
      } else if (act === 'reinforce-tile') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'REINFORCE_TILE',
          gx: Number(btn.dataset.gx),
          gz: Number(btn.dataset.gz)
        });
      } else if (act === 'repair-tile') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'REPAIR_TILE',
          gx: Number(btn.dataset.gx),
          gz: Number(btn.dataset.gz)
        });
      } else if (act === 'repair-all-shelter') {
        const snap = this.latestSnap;
        if (snap) {
          let sentAny = false;
          for (const t of snap.shelter.tiles) {
            if (t.hp < t.maxHp) {
              sentAny = true;
              this.cb.onSend({
                type: 'BUILD_ACTION',
                protocolVersion: PROTOCOL_VERSION,
                action: 'REPAIR_TILE',
                gx: t.gx,
                gz: t.gz
              });
            }
          }
          for (const w of snap.shelter.walls ?? []) {
            if (w.hp < w.maxHp) {
              sentAny = true;
              this.cb.onSend({
                type: 'BUILD_ACTION',
                protocolVersion: PROTOCOL_VERSION,
                action: 'REPAIR_WALL',
                gx: 0,
                gz: 0,
                uid: w.uid
              });
            }
          }
          if (sentAny) this.audio.playBuild();
        }
      } else if (act === 'craft') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'CRAFT_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'CRAFT',
          recipeId: btn.dataset.id
        });
      } else if (act === 'upgrade-gear') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'CRAFT_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'UPGRADE_GEAR',
          recipeId: btn.dataset.id
        });
      } else if (act === 'repair-gear') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'CRAFT_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'REPAIR_GEAR'
        });
      } else if (act === 'open-crate') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'CRAFT_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'OPEN_CRATE'
        });
      }
    });

    // Water purifier "hold 0.8s to start" ritual (P1-4): pointer down starts a short hold,
    // moving/releasing before the hold completes cancels without sending anything.
    this.drawerEl.addEventListener('pointerdown', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-act="start-machine"]');
      if (!btn) return;
      e.preventDefault();
      const uid = btn.dataset.uid;
      if (!uid) return;
      this.machineHoldCleanup?.();
      btn.classList.add('btn-warm');
      const cleanup = () => {
        if (this.machineHoldTimer) {
          clearTimeout(this.machineHoldTimer);
          this.machineHoldTimer = null;
        }
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        btn.removeEventListener('pointerleave', cleanup);
        btn.classList.remove('btn-warm');
        if (this.machineHoldCleanup === cleanup) this.machineHoldCleanup = null;
      };
      this.machineHoldCleanup = cleanup;
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
      btn.addEventListener('pointerleave', cleanup);
      this.machineHoldTimer = setTimeout(() => {
        this.machineHoldTimer = null;
        cleanup();
        this.audio.playBuild();
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'START_MACHINE',
          gx: 0,
          gz: 0,
          uid
        });
      }, FIRST_RUN_CONFIG.purifierStartHoldSec * 1000);
    });

    this.tutorialEl.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('#btn-skip-tutorial')) {
        this.cb.onSend({
          type: 'RAID_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'SKIP_TUTORIAL'
        });
      }
    });

    this.resultModalEl.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('#btn-result-confirm')) {
        this.pendingResult = null;
        this.resultModalEl.style.display = 'none';
        // Do NOT send RESPAWN_SHELTER here: the server has already moved the player back to
        // the shelter, and re-sending it used to reset a successful extraction's HP to 80.
      }
    });
  }

  private syncDemolishUi(): void {
    const btn = this.controlsEl?.querySelector('#btn-demolish-mode');
    btn?.classList.toggle('btn-warm', this.demolishMode);
    btn?.classList.toggle('btn-danger', !this.demolishMode);
    if (this.demolishBannerEl) {
      this.demolishBannerEl.style.display =
        this.demolishMode && this.latestSnap?.mode === 'SHELTER' ? 'block' : 'none';
    }
  }

  public setWireMode(active: boolean): void {
    this.wireMode = active;
    if (active) {
      this.demolishMode = false;
      this.syncDemolishUi();
      this.activeDrawer = 'none';
      this.drawerEl.style.display = 'none';
      this.selectedBuildKind = null;
      this.deckPlacementMode = false;
      this.relocatingUid = null;
      this.cb.onSelectBuildKind(null);
    } else {
      this.wireSourceUid = null;
    }
    const btn = this.controlsEl?.querySelector('#btn-wire-mode');
    btn?.classList.toggle('active', this.wireMode);
    this.setWireSource(this.wireSourceUid);
    this.cb.onToggleWireMode?.(this.wireMode);
  }

  public setWireSource(uid: string | null, label?: string): void {
    this.wireSourceUid = uid;
    if (this.wireBannerEl) {
      this.wireBannerEl.style.display =
        this.wireMode && this.latestSnap?.mode === 'SHELTER' ? 'block' : 'none';
      this.wireBannerEl.textContent = uid
        ? `🔌 已选中【${label ?? '设施'}】作为起点：点击另一座可配对设施完成/断开水电连接（Esc 退出）`
        : '🔌 水电连线：点击第1座设施作为起点，再点第2座同属性(⚡供电 / 💧供水)设施连接/断开（Esc 退出）';
    }
  }

  public isBuildDrawerOpen(): boolean {
    return this.activeDrawer === 'build';
  }

  /** Pauses only the local single-player simulation (multiplayer servers keep running). */
  public setPaused(paused: boolean): void {
    this.paused = paused;
    this.pauseVisible = paused;
    this.pauseMenuEl.style.display = paused ? 'flex' : 'none';
    if (paused) {
      this.machineHoldCleanup?.();
      this.resetInputs();
      this.closeHelp();
    }
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public isHelpOpen(): boolean {
    return this.helpVisible;
  }

  /** Returns to the title/lobby screen while keeping the local save (used by pause menu). */
  public returnToLobby(): void {
    this.setPaused(false);
    this.inLobby = true;
    this.activeDrawer = 'none';
    // Never keep a build/demolish selection alive across a world transition: it used to
    // survive into the next session and turn plain deck taps into accidental builds.
    this.selectedBuildKind = null;
    this.cb.onSelectBuildKind(null);
    this.demolishMode = false;
    this.syncDemolishUi();
    this.setWireMode(false);
    this.closeHelp();
    this.cb.onDisconnect();
    this.lobbyEl.style.display = 'flex';
    this.hudWrap.style.display = 'none';
    this.refreshLobbySaveSummary();
  }

  /** Reads the current local save and updates the title-screen save card. */
  public refreshLobbySaveSummary(): void {
    const info = this.lobbyEl.querySelector('#lobby-save-info');
    const loadBtn = this.lobbyEl.querySelector<HTMLButtonElement>('#btn-load-save');
    const delBtn = this.lobbyEl.querySelector<HTMLButtonElement>('#btn-delete-save-lobby');
    const exportBtn = this.lobbyEl.querySelector<HTMLButtonElement>('#btn-export-save');
    let save = null;
    try {
      const raw = window.localStorage.getItem('sea_comeback_save_v2');
      if (raw) save = migrateSaveData(JSON.parse(raw), 'SOLO01');
    } catch {
      save = null;
    }
    if (!info || !loadBtn || !delBtn) return;
    if (!save) {
      info.textContent = '本地存档：暂无（开始单人游戏会自动创建）';
      loadBtn.disabled = true;
      delBtn.disabled = true;
      if (exportBtn) exportBtn.disabled = true;
      return;
    }
    const p = save.shelter.progression;
    const when = save.savedAtMs ? new Date(save.savedAtMs).toLocaleString() : '未知时间';
    info.textContent = `本地存档：Lv.${p.level} · 大本营Lv.${p.campLevel} · ${save.shelter.tiles.length}块甲板 · ${when}`;
    loadBtn.disabled = false;
    delBtn.disabled = false;
    if (exportBtn) exportBtn.disabled = false;
  }

  /** Disables every canvas-dependent action when WebGL failed to initialise (P0-4). */
  public setRenderFailureMode(failed: boolean): void {
    for (const sel of [
      '#btn-tab-build',
      '#btn-demolish-mode',
      '#btn-fire-hook',
      '#btn-fire-weapon',
      '#btn-pickup'
    ]) {
      const el = this.root.querySelector<HTMLButtonElement>(sel);
      if (el) {
        el.disabled = failed;
        el.classList.toggle('btn-render-disabled', failed);
      }
    }
  }

  public isOverlayOpen(): boolean {
    return (
      this.paused ||
      this.pauseVisible ||
      this.helpVisible ||
      this.resultModalEl.style.display !== 'none'
    );
  }

  /** True while any bottom drawer (bag/build/craft/captives) is open. */
  public isDrawerOpen(): boolean {
    return this.activeDrawer !== 'none';
  }

  public openHelp(): void {
    this.helpVisible = true;
    this.helpEl.style.display = 'flex';
  }

  public closeHelp(): void {
    this.helpVisible = false;
    this.helpEl.style.display = 'none';
  }

  public toggleHelp(): void {
    if (this.helpVisible) this.closeHelp();
    else this.openHelp();
  }

  /** Clears every persistent input so focus loss / pause can never leave a sticky key. */
  public resetInputs(): void {
    this.joyActivePid = null;
    this.joyTouchActive = false;
    this.joyTouchId = -1;
    this.touchMoveX = 0;
    this.touchMoveZ = 0;
    this.touchDive = 0;
    this.touchSprint = false;
    this.touchExtract = false;
    this.extractHoldInput = false;
    if (this.joyKnob) this.joyKnob.style.transform = 'translate(0px, 0px)';
    this.returnHoldBtn?.classList.remove('btn-warm');
    this.controlsEl
      ?.querySelectorAll('#btn-dive-down.btn-warm, #btn-dive-up.btn-warm, #btn-sprint.btn-warm')
      .forEach((el) => el.classList.remove('btn-warm'));
  }

  /** Highlights the salvage-hook button while the point-targeting tool is selected. */
  public setHookArmed(armed: boolean): void {
    this.hookArmed = armed;
    document.body.classList.toggle('hook-aiming', armed);
    if (this.hookAimBarEl) {
      this.hookAimBarEl.style.display = armed ? 'flex' : 'none';
    }
    const btn = this.controlsEl?.querySelector('#btn-fire-hook') as HTMLButtonElement | null;
    if (btn) {
      btn.classList.toggle('hook-armed', armed);
      btn.setAttribute('aria-pressed', armed ? 'true' : 'false');
      btn.title = armed
        ? '再次点击取消打捞；也可以直接点击海面精确投放或点「智能打捞」'
        : '选择打捞钩';
    }
    const label = this.controlsEl?.querySelector('#fire-hook-label') as HTMLElement | null;
    if (label) label.textContent = armed ? '取消打捞' : '打捞钩';
  }

  public pushToast(text: string, level = 'info'): void {
    const compactLandscape = window.innerHeight <= 560 && window.innerWidth > window.innerHeight;
    const compactPortrait = window.innerWidth <= 540;
    const maxToasts = compactLandscape ? 1 : compactPortrait ? 2 : 3;
    const ttl = compactLandscape ? 2600 : 3200;
    // Deduplicate identical active toast so repeated prompts do not stack.
    const existing = this.toasts.find((t) => t.text === text);
    if (existing) {
      existing.expiresAt = performance.now() + ttl;
      return;
    }
    this.toasts.push({ text, level, expiresAt: performance.now() + ttl });
    while (this.toasts.length > maxToasts) this.toasts.shift();
  }

  public showRaidResult(summary: RaidResultSummary): void {
    this.pendingResult = summary;
    const isOk = summary.outcome === 'EXTRACTED';
    if (isOk) this.audio.playExtractSuccess();
    else this.audio.playAlert();

    const bankedQty = summary.extractedItems.reduce((n, s) => n + s.qty, 0) +
      summary.securedItems.reduce((n, s) => n + s.qty, 0);
    const fmtStacks = (list: typeof summary.extractedItems) =>
      list.length === 0
        ? '<span class="dim">无</span>'
        : list
            .map(
              (s) =>
                `<span class="inline-item-pill">${renderItemIconHtml(s.itemId, 20)}${ITEMS[s.itemId]?.name ?? s.itemId}×${s.qty}</span>`
            )
            .join(' ');

    const suggestion = (() => {
      const r = summary.reason;
      if (r.includes('脱水') || r.includes('口渴')) return '下次出航前先在庇护所喝水，口渴低于 30 时及时补水。';
      if (r.includes('饥饿')) return '出航前吃一份风干鱼，饱食低于 30 时及时进食。';
      if (r.includes('氧气') || r.includes('溺水')) return '下潜时留意氧气剩余秒数，低于 30% 就按住 Space 上浮。';
      if (r.includes('海盗')) return '海盗攻击距离约 19 米，保持距离或先升级武器再接近。';
      if (r.includes('暴风雨')) return '留意顶部暴风雨预警，提前沿罗盘返回回归点撤离。';
      return '下次出航前检查饥渴、氧气与背包空间。';
    })();

    this.resultModalEl.innerHTML = `
      <div class="panel comic-panel modal-card interactive">
        <h2 style="margin:0 0 6px;color:${isOk ? '#4ade80' : '#f87171'}">
          ${isOk ? (bankedQty > 0 ? '⚓ 成功撤离回归！' : '⚓ 安全返航（未带回物资）') : '💀 海上失事撤回'}
        </h2>
        <p class="subtitle">${summary.reason} · 历时 ${Math.round(summary.durationSec)}s</p>
        <div class="summary-block">
          ${
            isOk && bankedQty === 0
              ? '<div><b>本次未带回物资</b>：空包返航也可以安全结束，但不会推进打捞教程。</div>'
              : `<div><b>带回入库物资（估值 ${summary.totalValue}）：</b>${fmtStacks(summary.extractedItems)}</div>`
          }
          <div><b>安全箱保底物资：</b>${fmtStacks(summary.securedItems)}</div>
          <div><b>海面遗落物资：</b>${fmtStacks(summary.lostItems)}</div>
          <div><b>装备耐久损耗：</b>-${summary.durabilityLost}</div>
          ${
            summary.bountyRewards?.length
              ? `<div><b>📋 悬赏额外奖励：</b>${summary.bountyRewards
                  .map(
                    (br) =>
                      `<span class="inline-item-pill">${renderItemIconHtml(br.itemId, 20)}${ITEMS[br.itemId]?.name ?? br.itemId}×${br.qty} (+${br.xp}XP)</span>`
                  )
                  .join(' ')}</div>`
              : ''
          }
          ${isOk ? '' : `<div class="result-tip"><b>建议：</b>${suggestion}</div>`}
        </div>
        <button type="button" id="btn-result-confirm" class="btn btn-warm btn-lg" style="width:100%;margin-top:12px">
          返回庇护所整备
        </button>
      </div>
    `;
    this.resultModalEl.style.display = 'flex';
  }

  public update(snap: AuthoritativeWorldSnapshot | null): void {
    this.latestSnap = snap;
    if (snap && snap.mode !== 'SEA_RAID' && this.hookArmed) this.setHookArmed(false);
    if (this.inLobby || !snap) {
      this.lastRenderedSnap = null;
      this.lobbyEl.style.display = 'flex';
      this.hudWrap.style.display = 'none';
      return;
    }

    this.lobbyEl.style.display = 'none';
    this.hudWrap.style.display = 'block';

    // Only expire/render toasts on identical snapshot frames — avoids 60 Hz redundant DOM churn & JSON.stringify.
    if (snap === this.lastRenderedSnap) {
      if (this.toasts.length > 0) {
        this.syncToasts();
      }
      return;
    }
    this.lastRenderedSnap = snap;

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
    if (resSig !== this.lastResSig) {
      this.lastResSig = resSig;
      this.resStripEl.innerHTML = `
        <div class="wood-chip">${renderItemIconHtml('driftwood', 22)}<span>木 <b>${wood}</b></span></div>
        <div class="wood-chip">${renderItemIconHtml('polymer_scrap', 22)}<span>塑 <b>${poly}</b></span></div>
        <div class="wood-chip">${renderItemIconHtml('scrap_alloy', 22)}<span>金 <b>${alloy}</b></span></div>
        <div class="wood-chip">${renderItemIconHtml('water_pouch', 22)}<span>水 <b>${water}</b></span></div>
        <div class="wood-chip">${renderItemIconHtml('dried_fish', 22)}<span>食 <b>${food}</b></span></div>
      `;
    }

    // Live vitals meters
    const v = snap.selfVitals;
    this.hpFill.style.width = `${Math.round((v.hp / Math.max(1, v.maxHp)) * 100)}%`;
    this.hpText.textContent = `${Math.ceil(v.hp)}`;
    this.hungerFill.style.width = `${Math.round((v.hunger / Math.max(1, v.maxHunger)) * 100)}%`;
    this.hungerText.textContent = `${Math.round(v.hunger)}`;
    this.thirstFill.style.width = `${Math.round((v.thirst / Math.max(1, v.maxThirst)) * 100)}%`;
    this.thirstText.textContent = `${Math.round(v.thirst)}`;
    this.staminaFill.style.width = `${Math.round((v.stamina / Math.max(1, v.maxStamina)) * 100)}%`;

    // Captain level / XP / big-camp upgrade eligibility.
    const progression = snap.shelter.progression ?? { level: 1, xp: 0, totalXp: 0, campLevel: 1 };
    const nextXp = xpToNextLevel(progression.level);
    this.captainLevelEl.textContent = `Lv.${progression.level}`;
    this.captainHeaderEl.textContent = `Lv.${progression.level} · 营地${progression.campLevel}`;
    this.captainXpTextEl.textContent =
      nextXp > 0 ? `${progression.xp}/${nextXp}` : 'MAX';
    this.captainXpFillEl.style.width = `${nextXp > 0 ? Math.min(100, (progression.xp / nextXp) * 100) : 100}%`;
    this.campLevelEl.textContent = `大本营 Lv.${progression.campLevel}`;
    const campReq = campUpgradeRequirement(progression.campLevel);
    const campReady = canUpgradeCamp(progression);
    const hasCampCore = snap.shelter.buildings.some((b) => b.kind === 'camp_core');
    if (!hasCampCore && !this.campIntroShown) {
      this.campIntroShown = true;
      this.pushToast('开局目标：先在 4 格甲板上建造 2×2 大本营，再围绕它扩建', 'info');
    }
    const campCosts = campUpgradeCost(progression.campLevel);
    const campAffordable = campCosts.every(
      (c) => countItemInStacks(snap.shelter.storage, c.itemId) >= c.qty
    );
    const showCampReady = hasCampCore && progression.campLevel < 5 && campReady && campAffordable;
    this.campUpgradeBtn.classList.toggle('ready', showCampReady);
    if (!hasCampCore) {
      this.campUpgradeBtn.textContent = '先建造大本营';
      this.campUpgradeBtn.disabled = true;
      this.campUpgradeBtn.title = '在建造菜单放置「浮动大本营」后才能升级大本营等级';
    } else if (progression.campLevel >= 5) {
      this.campUpgradeBtn.textContent = '大本营已满级';
      this.campUpgradeBtn.disabled = true;
      this.campUpgradeBtn.title = '大本营已经升到最高等级';
    } else if (!campReady) {
      this.campUpgradeBtn.textContent = `Lv.${campReq} 解锁`;
      this.campUpgradeBtn.disabled = true;
      this.campUpgradeBtn.title = `船长等级达到 ${campReq} 后才能升级大本营`;
    } else {
      this.campUpgradeBtn.textContent = campAffordable ? '升级大本营' : '材料不足';
      this.campUpgradeBtn.disabled = !campAffordable;
      this.campUpgradeBtn.title = campCosts
        .map((c) => `${ITEMS[c.itemId].name} ${c.qty}`)
        .join(' · ');
    }

    // One-shot low-thirst / low-hunger warnings pointing at the real buttons (P1-5).
    if (v.thirst > 50) this.lowThirstWarnStage = 0;
    if (v.thirst < 30 && v.thirst >= 10 && this.lowThirstWarnStage < 1) {
      this.lowThirstWarnStage = 1;
      this.pushToast('口渴低于 30：点「喝水」或出航前先补水', 'warn');
    }
    if (v.thirst < 10 && this.lowThirstWarnStage < 2) {
      this.lowThirstWarnStage = 2;
      this.pushToast('严重口渴！立即喝水，否则会持续掉血', 'danger');
    }
    if (v.hunger > 50) this.lowHungerWarnStage = 0;
    if (v.hunger < 30 && v.hunger >= 10 && this.lowHungerWarnStage < 1) {
      this.lowHungerWarnStage = 1;
      this.pushToast('饱食低于 30：点「进食」或出航前先吃鱼', 'warn');
    }
    if (v.hunger < 10 && this.lowHungerWarnStage < 2) {
      this.lowHungerWarnStage = 2;
      this.pushToast('严重饥饿！立即进食，否则会持续掉血', 'danger');
    }

    if (this.lastWeaponLv !== snap.selfGear.weaponLevel) {
      this.lastWeaponLv = snap.selfGear.weaponLevel;
      const iconUrl = WEAPON_ICON_URLS[snap.selfGear.weaponLevel];
      this.weaponBtnImg.src = iconUrl;
      if (this.shelterWeaponBtnImg) this.shelterWeaponBtnImg.src = iconUrl;
    }

    const onlineCount = snap.members.filter((m) => m.online).length;
    this.statusChipEl.textContent =
      this.networkRttMs !== null
        ? `房间 ${snap.roomCode} · ${onlineCount}人 · ${this.networkRttMs}ms`
        : `房间 ${snap.roomCode} · ${onlineCount}人`;

    if (inRaid && snap.raid) {
      this.timerBadgeEl.style.display = 'inline-flex';
      this.timerBadgeEl.textContent = `${Math.ceil(snap.raid.timeRemainingSec)}s`;
      this.prepEl.style.display = 'none';

      this.o2Row.style.display = '';
      this.o2Fill.style.width = `${Math.round((v.oxygen / Math.max(1, v.maxOxygen)) * 100)}%`;
      this.o2Text.textContent = `${Math.round(v.oxygen)}`;
      const depthM = Math.max(0, -snap.selfPos.y);
      const gearFactor = DIVING_CONFIG.oxygenDrainReductionByLevel[snap.selfGear.oxygenLevel];
      const o2Drain = Math.max(
        0.05,
        (DIVING_CONFIG.baseOxygenDrainPerSec + depthM * DIVING_CONFIG.depthDrainPerMeterPerSec) * gearFactor
      );
      const etaSec = Math.ceil(v.oxygen / o2Drain);
      const o2Pct = (v.oxygen / Math.max(1, v.maxOxygen)) * 100;
      this.o2EtaEl.textContent = `· 约 ${etaSec}s`;
      if (o2Pct > 50) this.lowO2WarnStage = 0;
      if (o2Pct < 30 && o2Pct >= 10 && this.lowO2WarnStage < 1) {
        this.lowO2WarnStage = 1;
        this.pushToast(`氧气低于 30%（约 ${etaSec}s）：按住 Space 上浮`, 'warn');
      }
      if (o2Pct < 10 && this.lowO2WarnStage < 2) {
        this.lowO2WarnStage = 2;
        this.pushToast('氧气告急！立即上浮回到小船', 'danger');
      }

      this.compassEl.style.display = '';
      const ownBeacon = snap.raid.beacons.find((b) => b.teamId === snap.youTeamId);
      const bandEv = evaluateDistanceLootBand(snap.selfPos.x, snap.selfPos.z, snap.raid.beacons);
      const bandName = LOOT_BANDS[bandEv.band].name;
      const depthTxt = snap.selfPos.y < -0.6 ? `水深 ${Math.abs(snap.selfPos.y).toFixed(1)}m` : '海面';
      const meSim = snap.raid.players.find((p) => p.playerId === snap.youPlayerId);
      const boatLoad = calcBoatLoad(snap.selfInventory);
      const aboardBoat = meSim?.aboardBoat !== false;
      this.boatLoadPanelEl.style.display = aboardBoat ? 'block' : 'none';
      if (aboardBoat) {
        const boatCfg = boatTierConfig(snap.selfGear.boatLevel);
        const adjLoadMult = 1 - (1 - boatLoad.speedMult) * (1 - boatCfg.loadPenaltyReduction);
        this.boatTierTitleEl.textContent = `🚤 Lv.${boatCfg.level} ${boatCfg.name}`;
        this.boatLoadTextEl.textContent = `载重 ${boatLoad.loadKg.toFixed(1)}/${boatLoad.maxKg}kg`;
        this.boatLoadSpeedEl.textContent = `航速 ${Math.round(adjLoadMult * boatCfg.speedMult * 100)}%`;
        const ratioPct = Math.min(100, Math.max(0, boatLoad.ratio * 100));
        this.draftFillEl.style.width = `${ratioPct}%`;
        this.draftFillEl.classList.toggle('draft-over', boatLoad.overloaded);
        this.draftMarkerEl.style.left = `${ratioPct}%`;
        this.jettisonBtn.disabled = !snap.selfInventory.backpack.some(
          (stack) => BOAT_LOAD_CONFIG.dropCandidates.includes(stack.itemId) && stack.qty > 0
        );
        let nearestShark = Number.POSITIVE_INFINITY;
        for (const shark of snap.raid.sharks ?? []) {
          nearestShark = Math.min(
            nearestShark,
            Math.hypot(shark.x - snap.selfPos.x, shark.z - snap.selfPos.z)
          );
        }
        const sharkNear = nearestShark <= 45;
        this.sharkAlertEl.style.display = sharkNear ? 'inline' : 'none';
        this.sharkAlertEl.textContent = sharkNear
          ? `🦈 鲨鱼 ${Math.round(nearestShark)}m · 立即甩货`
          : '';
        this.jettisonBtn.classList.toggle('jettison-danger', sharkNear);
        const turboCd = Math.ceil(meSim?.boatBoostCooldownSec ?? 0);
        const turboActive = (meSim?.boatBoostSec ?? 0) > 0;
        const sonarCd = Math.ceil(meSim?.sonarCooldownSec ?? 0);
        const sonarActive = (meSim?.sonarPulseSec ?? 0) > 0;
        this.turboBtn.disabled = turboCd > 0;
        this.turboBtn.textContent = turboActive
          ? `⚡ 加速 ${Math.ceil(meSim?.boatBoostSec ?? 0)}s`
          : turboCd > 0
            ? `⚡ ${turboCd}s`
            : '⚡ 涡轮';
        this.sonarBtn.disabled = sonarCd > 0;
        this.sonarBtn.textContent = sonarActive
          ? `📡 扫描 ${Math.ceil(meSim?.sonarPulseSec ?? 0)}s`
          : sonarCd > 0
            ? `📡 ${sonarCd}s`
            : '📡 声呐';
      } else {
        this.pingPopoverOpen = false;
        this.pingPopoverEl.style.display = 'none';
      }
      const bounties = snap.raid.bounties ?? [];
      if (bounties.length > 0) {
        this.bountyBoxEl.style.display = 'block';
        const doneCount = bounties.filter((b) => b.completed).length;
        this.bountyHeadEl.textContent = `📋 悬赏 ${doneCount}/${bounties.length} ${this.bountyExpanded ? '▾' : '▸'}`;
        const bSig = bounties.map((b) => `${b.id}:${b.progress}:${b.completed ? 1 : 0}`).join('|');
        if (bSig !== this.lastBountySig) {
          this.lastBountySig = bSig;
          this.bountyBodyEl.innerHTML = bounties
            .map(
              (b) =>
                `<div class="bounty-row ${b.completed ? 'done' : ''}"><span>${b.completed ? '✓' : '•'} ${b.title}</span><b>${b.progress}/${b.target}</b></div>`
            )
            .join('');
        }
      } else {
        this.bountyBoxEl.style.display = 'none';
      }
      const boatHint =
        meSim && meSim.aboardBoat === false
          ? (() => {
              const bx = meSim.boatX ?? snap.selfPos.x;
              const bz = meSim.boatZ ?? snap.selfPos.z;
              const bdx = bx - snap.selfPos.x;
              const bdz = bz - snap.selfPos.z;
              const bd = Math.round(Math.hypot(bdx, bdz));
              return `🚤 小船 ${compassArrow(bdx, bdz)} ${bd}m(靠近登船) · `;
            })()
          : '';
      if (ownBeacon) {
        const dx = ownBeacon.x - snap.selfPos.x;
        const dz = ownBeacon.z - snap.selfPos.z;
        const dist = Math.round(Math.hypot(dx, dz));
        const hookRange = GEAR_CONFIG.hookByLevel[snap.selfGear.hookLevel].range;
        let salvageableCount = 0;
        let nearestLoot: { x: number; z: number } | null = null;
        let nearestLootDist = Number.POSITIVE_INFINITY;
        for (const n of snap.raid.lootNodes) {
          if (n.collected) continue;
          if (Math.abs(n.y - snap.selfPos.y) > SALVAGE_CONFIG.verticalToleranceMeters) continue;
          const nd = Math.hypot(n.x - snap.selfPos.x, n.z - snap.selfPos.z);
          if (nd <= hookRange) salvageableCount++;
          if (nd < nearestLootDist) {
            nearestLootDist = nd;
            nearestLoot = n;
          }
        }
        const lootHint = nearestLoot
          ? ` · 🎁 ${compassArrow(nearestLoot.x - snap.selfPos.x, nearestLoot.z - snap.selfPos.z)} ${Math.round(nearestLootDist)}m`
          : '';
        let radarHint = '';
        if (snap.raid.radarOwned) {
          const pirates = snap.raid.pirates;
          if (pirates.length === 0) {
            radarHint = ' · 📡 雷达无目标';
          } else {
            let nearest = pirates[0];
            let nearestDist = Number.POSITIVE_INFINITY;
            for (const p of pirates) {
              const pd = Math.hypot(p.x - snap.selfPos.x, p.z - snap.selfPos.z);
              if (pd < nearestDist) {
                nearestDist = pd;
                nearest = p;
              }
            }
            radarHint = ` · 📡 雷达 ${pirates.length}艘 ${compassArrow(
              nearest.x - snap.selfPos.x,
              nearest.z - snap.selfPos.z
            )} ${Math.round(nearestDist)}m`;
          }
        } else if (snap.raid.fogIntensity > 0.5) {
          radarHint = ' · ⛆ 海雾锁视野（建锅盖雷达）';
        }
        this.compassTextEl.textContent =
          `${boatHint}🏠 ${compassArrow(dx, dz)} ${dist}m${lootHint} · ${bandName}/${depthTxt} · 可打捞 ${salvageableCount}${
            this.hookArmed ? ' · 打捞中(再点按钮可取消)' : ''
          }${radarHint}`;
      }

      // Active hold-to-return extraction UI (P0-1).
      const distToBeacon = ownBeacon
        ? Math.hypot(snap.selfPos.x - ownBeacon.x, snap.selfPos.z - ownBeacon.z)
        : Number.POSITIVE_INFINITY;
      const inExtractRange =
        Boolean(ownBeacon) &&
        Boolean(meSim) &&
        distToBeacon <= (ownBeacon?.interactRadius ?? 10) &&
        meSim!.aboardBoat !== false &&
        meSim!.inWater !== true;
      if (!inExtractRange && this.touchExtract) {
        this.touchExtract = false;
        this.returnHoldBtn.classList.remove('btn-warm');
      }
      const progress = meSim?.extractionProgressSec ?? 0;
      const holding = this.extractHoldInput || this.touchExtract;
      this.returnHoldBtn.style.display = inExtractRange ? 'inline-flex' : 'none';
      if (inExtractRange) {
        this.extractHintEl.style.display = 'block';
        this.extractHintEl.textContent = holding
          ? '正在返航…'
          : '已回到回归点：按 R 或点击「立即返航」按钮直接返航';
      } else {
        this.extractHintEl.style.display = 'none';
      }
      if (progress > 0.02) {
        const channelSec = TIME_CONFIG.extractionChannelSec;
        const pct = channelSec > 0 ? Math.min(100, Math.round((progress / channelSec) * 100)) : 100;
        this.extractWrapEl.style.display = '';
        this.extractFillEl.style.width = `${pct}%`;
        this.extractLblEl.textContent =
          channelSec > 0
            ? `正在返航… 剩余 ${Math.max(0, channelSec - progress).toFixed(1)}s`
            : '正在返航…';
      } else {
        this.extractWrapEl.style.display = 'none';
      }
      this.lastExtractProgress = progress;
    } else {
      this.timerBadgeEl.style.display = 'none';
      this.o2Row.style.display = 'none';
      this.compassEl.style.display = 'none';
      this.boatLoadPanelEl.style.display = 'none';
      this.extractWrapEl.style.display = 'none';
      this.extractHintEl.style.display = 'none';
      this.returnHoldBtn.style.display = 'none';
      this.lastExtractProgress = 0;
      this.lowO2WarnStage = 0;

      // Shelter: lightweight expedition preparation panel (P1-5).
      const waterCount = countItemInStacks(snap.shelter.storage, 'water_pouch');
      const fishCount =
        countItemInStacks(snap.shelter.storage, 'salted_fish') +
        countItemInStacks(snap.shelter.storage, 'dried_fish') +
        countItemInStacks(snap.shelter.storage, 'raw_fish') +
        countItemInStacks(snap.shelter.storage, 'sea_greens');
      const warnings: string[] = [];
      if (v.thirst < 40) warnings.push('口渴较低，建议先喝水（下方「喝水」按钮）');
      if (v.hunger < 40) warnings.push('饱食较低，建议先进食（下方「进食」按钮）');
      if (waterCount === 0) warnings.push('仓库没有淡水，出海前建议先收取净水器产出');
      const prepSig = `${Math.round(v.thirst)}:${Math.round(v.hunger)}:${waterCount}:${fishCount}:${snap.shelter.tutorial?.completed ? 1 : 0}`;
      this.prepEl.style.display = 'block';
      if (prepSig !== this.lastPrepSig) {
        this.lastPrepSig = prepSig;
        this.prepEl.innerHTML = `
          <b>🧭 出航准备</b>
          <span class="prep-stat">口渴 <b>${Math.round(v.thirst)}</b></span>
          <span class="prep-stat">饱食 <b>${Math.round(v.hunger)}</b></span>
          <span class="prep-stat">水袋 <b>${waterCount}</b></span>
          <span class="prep-stat">鱼干 <b>${fishCount}</b></span>
          ${warnings.length ? `<div class="dim warn">⚠ ${warnings.join('；')}</div>` : ''}
          ${
            snap.shelter.tutorial?.completed
              ? ''
              : '<div class="dim">首局教学保护：前 180 秒饥渴消耗 ×0.65，教学出航阵亡不扣装备耐久。</div>'
          }
        `;
      }
    }

    const weather = inRaid && snap.raid ? snap.raid.weatherPhase : snap.shelter.weatherPhase;
    if (weather === 'STORM_ACTIVE') {
      this.stormBannerEl.style.display = 'block';
      this.stormBannerEl.className = 'storm-banner storm-active';
      this.stormBannerEl.textContent = inRaid
        ? '⛈ 暴风雨侵袭中！航速与打捞率下降，请立即赶回回归点撤离！'
        : '⛈ 暴风雨拍打外缘甲板！留意修补并强化防卫炮台';
    } else if (weather === 'STORM_WARNING') {
      this.stormBannerEl.style.display = 'block';
      this.stormBannerEl.className = 'storm-banner storm-warn';
      this.stormBannerEl.textContent = '⚠ 暴风雨预警！请规划返航撤离路线';
    } else {
      this.stormBannerEl.style.display = 'none';
    }
    if (inRaid && snap.raid?.trashTide && this.stormBannerEl.style.display !== 'none') {
      this.stormBannerEl.textContent += ` · 🌊 垃圾潮 ${Math.ceil(snap.raid.trashTideSec)}s`;
    }

    const hostile = !inRaid
      ? (snap.shelter.defense?.fish.find((f) => f.kind === 'frost_hail_whale') ??
        snap.shelter.defense?.fish.find(
          (f) => f.kind === 'storm_manta' || f.kind === 'vortex_swordfish'
        ))
      : undefined;
    if (hostile) {
      const name = HOSTILE_FISH[hostile.kind as keyof typeof HOSTILE_FISH]?.name ?? '气象海怪';
      const hint =
        hostile.kind === 'frost_hail_whale'
          ? '锅盖雷达破雾，集火 Boss！'
          : hostile.kind === 'storm_manta'
            ? '快插铜丝避雷针白嫖电力！'
            : '用炮台打断它的龙卷蓄力！';
      this.weatherBossAlertEl.style.display = 'block';
      this.weatherBossAlertEl.textContent = `⚠ ${name}来袭！${hint}`;
    } else {
      this.weatherBossAlertEl.style.display = 'none';
    }

    if (this.selectedBuildKind) this.syncBuildPlacementBar();
    const npcEvent = !inRaid ? activeNpcEvent(snap.shelter) : undefined;
    const npcState = snap.shelter.npcEvents;
    if (npcEvent && npcState && !this.isDrawerOpen() && !this.isOverlayOpen()) {
      const def = NPC_DEFS[npcEvent.npc];
      this.npcEventPanelEl.style.display = 'block';
      this.npcEventIconEl.textContent = def.icon;
      this.npcEventNameEl.textContent = def.name;
      this.npcEventTitleEl.textContent = def.title;
      this.npcEventTextEl.textContent = npcEvent.text;
      this.npcEventTimerEl.textContent = `${Math.ceil(npcState.activeRemainingSec)}s`;
      const affordSig = npcEvent.options
        .map((o) => (npcOptionAffordable(snap.shelter, o) ? '1' : '0'))
        .join('');
      if (this.lastNpcEventId !== npcEvent.id || this.lastNpcAffordSig !== affordSig) {
        this.lastNpcEventId = npcEvent.id;
        this.lastNpcAffordSig = affordSig;
        this.npcEventOptionsEl.innerHTML = npcEvent.options
          .map((o) => {
            const can = npcOptionAffordable(snap.shelter, o);
            const cost = o.cost?.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join(' ') ?? '';
            return `<button type="button" class="npc-option ${o.cost ? 'npc-option-trade' : ''}" data-act="npc-option" data-event="${npcEvent.id}" data-option="${o.id}" data-testid="btn-npc-option" ${can ? '' : 'disabled'}>
              <b>${o.label}</b><span>${o.hint ?? cost}</span>
            </button>`;
          })
          .join('');
      }
    } else {
      this.npcEventPanelEl.style.display = 'none';
      this.lastNpcEventId = null;
      this.lastNpcAffordSig = '';
    }
    this.updateUpgradeTodo(snap);
    if (
      this.buildingMenuEl &&
      this.buildingMenuEl.style.display !== 'none' &&
      (snap.mode !== 'SHELTER' || !snap.shelter.buildings.some((b) => b.uid === this.buildingMenuEl.dataset.uid))
    ) {
      this.closeBuildingMenu();
    }

    // ---- Post-apocalyptic tower-defense panel (fish waves + rogue swells) ----
    const def = !inRaid ? snap.shelter.defense : null;
    if (this.defensePanelEl) {
      if (!def) {
        this.defensePanelEl.style.display = 'none';
        this.defenseEventInit = false;
      } else {
        this.defensePanelEl.style.display = 'block';
        const maxEventId = def.events.reduce((m, e) => Math.max(m, e.id), 0);
        if (!this.defenseEventInit || this.lastDefenseEventId > maxEventId) {
          this.lastDefenseEventId = maxEventId;
          this.defenseEventInit = true;
        }
        for (const ev of def.events) {
          if (ev.id <= this.lastDefenseEventId) continue;
          this.lastDefenseEventId = ev.id;
          this.pushToast(ev.text, ev.level);
          if (ev.level === 'danger' || ev.level === 'warn') this.audio.playAlert();
        }

        const turretCount = snap.shelter.buildings.filter(
          (b) => b.kind === 'defense_turret' && b.hp > 0
        ).length;
        this.defWaveEl.textContent = `WAVE ${String(Math.max(1, def.wave)).padStart(2, '0')}`;
        this.defFishEl.textContent = String(def.fish.length);
        this.defKillsEl.textContent = String(def.kills);
        this.defTurretsEl.textContent = String(turretCount);
        const power = snap.shelter.power;
        const charge = Math.round(Math.max(0, Math.min(100, power?.charge ?? 0)));
        this.defPowerEl.textContent = `${charge}%`;
        this.defPowerFillEl.style.width = `${charge}%`;
        this.defPowerFillEl.classList.toggle('bar-overload', Boolean(power?.overload));
        const hasGenerator = snap.shelter.buildings.some(
          (b) => b.kind === 'pedal_generator' && b.hp > 0
        );
        const canOverload = hasGenerator && (Boolean(power?.overload) || charge >= 8);
        this.overloadBtn.disabled = !canOverload;
        this.overloadBtn.classList.toggle('overload-active', Boolean(power?.overload));
        this.overloadBtn.textContent = power?.overload
          ? '⚡ 超载中 150% · 点击关闭'
          : '⚡ 拉闸超载 150%';
        this.overloadBtn.title = hasGenerator
          ? '超载：发电/炮台 +50%，但每 5 秒会有一台设备起火'
          : '先建造脚踏发电机并充能';
        const fires = power?.fires ?? [];
        this.defFireRowEl.style.display = fires.length > 0 ? 'flex' : 'none';
        this.defFireTextEl.textContent = `🔥 ${fires.length} 处设备起火，点击抢修`;
        const captives = snap.shelter.captives ?? [];
        const cap = captiveCapacity(snap.shelter);
        this.captiveBadgeEl.style.display = captives.length > 0 ? 'inline-flex' : 'none';
        this.captiveBadgeEl.textContent = `${captives.length}/${cap}`;
        this.captiveBadgeEl.classList.toggle(
          'todo-badge-alert',
          captives.some((c) => c.morale < 20 || c.hunger > 80)
        );
        this.defStartBtn.style.display = 'none';
        this.defensePanelEl.classList.toggle('wave-active', def.phase === 'WAVE');
        this.defensePanelEl.classList.toggle('surge-warning', def.surgeWarnSec > 0);
        if (this.campSleepBtn) {
          const builtCamp = snap.shelter.buildings.find(
            (b) => b.kind === 'camp_core' && b.hp > 0 && (b.constructionSec ?? 0) <= 0
          );
          let showSleep = false;
          if (builtCamp) {
            const cPos = buildingCenter(
              builtCamp.gx,
              builtCamp.gz,
              builtCamp.kind,
              RAFT_GRID_CONFIG.tileSizeMeters
            );
            const dist = Math.hypot(snap.selfPos.x - cPos.x, snap.selfPos.z - cPos.z);
            showSleep = Boolean(snap.sleepingInCamp) || dist <= 6.2;
          }
          this.campSleepBtn.style.display = showSleep ? '' : 'none';
          this.campSleepBtn.classList.toggle('sleeping', Boolean(snap.sleepingInCamp));
          const span = this.campSleepBtn.querySelector('span');
          if (span) span.textContent = snap.sleepingInCamp ? '☀ 起床' : '🛏 睡觉';
        }
        if (this.shelterStrikeBtn) {
          this.shelterStrikeBtn.style.display = '';
          this.shelterStrikeBtn.classList.toggle('strike-active', def.fish.length > 0);
          this.shelterStrikeBtn.title =
            def.fish.length > 0
              ? '点击或按 F 键攻击附近敌鱼'
              : '点击或按 F 键驱赶来袭敌鱼（当前附近无敌鱼）';
        }
        if (def.phase === 'LOCKED') {
          this.defPhaseEl.textContent = '随机袭击待激活';
          this.defTimerEl.textContent = '完成教学';
          this.defHintEl.textContent = '完成新手教学后，鱼群会随机刷新、随机进攻；不再有固定回合。';
        } else if (def.phase === 'PREP') {
          this.defPhaseEl.textContent = '海面观察中';
          this.defTimerEl.textContent = `${Math.ceil(Math.max(0, def.prepSec))}s`;
          this.defHintEl.textContent = `鱼群随机出没 · ${turretCount === 0 ? '⚠ 当前没有防卫炮台，鱼会直接啃咬甲板！' : '炮台会自动迎击。'}`;
        } else if (def.phase === 'WAVE') {
          if (def.surgeWarnSec > 0) {
            this.defPhaseEl.textContent = `巨浪预警 ${Math.ceil(def.surgeWarnSec)}s`;
            this.defHintEl.textContent = '巨浪将拍击外圈甲板！用炮台减伤，别让甲板碎裂。';
          } else {
            this.defPhaseEl.textContent = '随机鱼群袭击';
            this.defHintEl.textContent =
              turretCount === 0
                ? '⚠ 没有炮台反击！鱼会单条随机靠近并啃咬甲板，甲板碎裂后必须重新铺板。'
                : '鱼按等级逐条刷新，频率低但不断；炮台自动射箭。甲板会碎，碎了要重铺。';
          }
          this.defTimerEl.textContent = `${def.fish.length} 条 · 下次 ${Math.ceil(Math.max(0, def.prepSec))}s`;
        } else {
          this.defPhaseEl.textContent = '海面暂静';
          this.defTimerEl.textContent = `${Math.ceil(Math.max(0, def.clearHoldSec))}s`;
          this.defHintEl.textContent = '下一群鱼会随机刷新。';
        }
      }
    }

    if (this.lastModeRendered !== snap.mode) {
      this.lastModeRendered = snap.mode;
      // Any mode transition invalidates the build/demolish interaction state.
      this.selectedBuildKind = null;
      this.cb.onSelectBuildKind(null);
      this.syncBuildPlacementBar();
      this.demolishMode = false;
      this.syncDemolishUi();
      this.shelterControlGroup.style.display = inRaid ? 'none' : 'grid';
      this.raidControlGroup.style.display = inRaid ? 'grid' : 'none';
      const tabBuild = this.controlsEl.querySelector('#btn-tab-build') as HTMLElement | null;
      const tabDemolish = this.controlsEl.querySelector('#btn-demolish-mode') as HTMLElement | null;
      const tabWire = this.controlsEl.querySelector('#btn-wire-mode') as HTMLElement | null;
      const tabCraft = this.controlsEl.querySelector('#btn-tab-craft') as HTMLElement | null;
      const tabCaptives = this.controlsEl.querySelector('#btn-tab-captives') as HTMLElement | null;
      if (tabBuild) tabBuild.style.display = inRaid ? 'none' : '';
      if (tabDemolish) tabDemolish.style.display = inRaid ? 'none' : '';
      if (tabWire) tabWire.style.display = inRaid ? 'none' : '';
      if (tabCraft) tabCraft.style.display = inRaid ? 'none' : '';
      if (tabCaptives) tabCaptives.style.display = inRaid ? 'none' : '';
      if (inRaid) {
        this.demolishMode = false;
        this.demolishBannerEl.style.display = 'none';
        this.setWireMode(false);
        if (this.campSleepBtn) this.campSleepBtn.style.display = 'none';
      }
      if (
        inRaid &&
        (this.activeDrawer === 'build' ||
          this.activeDrawer === 'craft' ||
          this.activeDrawer === 'captives')
      ) {
        this.activeDrawer = 'none';
        this.drawerEl.style.display = 'none';
      }
    }

    const tut = snap.shelter.tutorial ?? {
      step: 'AWAIT_LAUNCH',
      firstSalvageUid: null,
      completed: false,
      hidden: true,
      seenRadio: false
    };
    if (tut && !tut.completed && !tut.hidden && tut.step !== 'COMPLETE') {
      const view = TUTORIAL_STEP_VIEWS[tut.step] ?? TUTORIAL_STEP_VIEWS.AWAIT_LAUNCH;
      if (this.tutorialEl.dataset.step !== tut.step) {
        this.tutorialEl.dataset.step = tut.step;
        this.tutorialEl.innerHTML = `
          <div class="tut-copy">
            <b>${view.title}</b>
            <div class="tut-objective">${view.objective}</div>
            <div class="dim">${view.hint}</div>
          </div>
          <button type="button" id="btn-skip-tutorial" class="btn btn-sm">跳过</button>
        `;
      }
      this.tutorialEl.style.display = 'flex';
    } else {
      this.tutorialEl.style.display = 'none';
    }

    const diveDepth = snap.mode === 'SEA_RAID' ? Math.max(0, -snap.selfPos.y) : 0;
    const showDive = snap.mode === 'SEA_RAID' && diveDepth > 0.6 && (snap.selfVitals?.hp ?? 1) > 0;
    this.diveGaugeEl.style.display = showDive ? 'flex' : 'none';
    if (showDive) {
      const maxDepth = 40;
      this.diveFillEl.style.height = `${Math.min(100, (diveDepth / maxDepth) * 100).toFixed(1)}%`;
      this.diveTextEl.textContent = `${diveDepth.toFixed(1)}m`;
      this.diveGaugeEl.classList.toggle('deep', diveDepth >= 18);
    }

    this.syncToasts();

    if (this.activeDrawer !== 'none') {
      this.renderDrawer(snap);
    }
  }

  private syncToasts(): void {
    const now = performance.now();
    this.toasts = this.toasts.filter((t) => t.expiresAt > now);
    const noticeSig = this.toasts.map((t) => `${t.level}:${t.text}`).join('|');
    const sigChanged = noticeSig !== this.lastNoticeSig;
    if (sigChanged) {
      this.lastNoticeSig = noticeSig;
      this.noticeEl.innerHTML = this.toasts
        .map((t) => {
          const salvage = /打捞|钩爪|抛钩|物资/.test(t.text);
          return `<div class="toast toast-${t.level}${salvage ? ' toast-salvage' : ''}">${t.text}</div>`;
        })
        .join('');
    }
    if ((sigChanged || this.lastNoticeTop < 0) && this.toasts.length > 0) {
      const topRect = this.topHudEl.getBoundingClientRect();
      const isShortLandscape = window.innerHeight <= 560 && window.innerWidth > window.innerHeight;
      const maxNoticeTop = isShortLandscape
        ? Math.max(48, Math.round(window.innerHeight - 168))
        : Math.max(80, Math.round(window.innerHeight - 220));
      const noticeTop = Math.min(Math.round(topRect.bottom + 4), maxNoticeTop);
      const noticeLeft = Math.round(topRect.left);
      if (noticeTop !== this.lastNoticeTop) {
        this.noticeEl.style.top = `${noticeTop}px`;
        this.lastNoticeTop = noticeTop;
      }
      if (noticeLeft !== this.lastNoticeLeft) {
        this.noticeEl.style.left = `${noticeLeft}px`;
        this.lastNoticeLeft = noticeLeft;
      }
    }
  }

  /** Right-click facility panel: inspect stats, upgrade or demolish in place. */
  public openBuildingMenu(uid: string, screenX: number, screenY: number): void {
    const snap = this.latestSnap;
    if (!snap || snap.mode !== 'SHELTER') return;
    const b = snap.shelter.buildings.find((x) => x.uid === uid);
    if (!b) return;
    const def = BUILDINGS[b.kind];
    const nextLv = b.level < 3 ? ((b.level + 1) as 2 | 3) : null;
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
    if (ports.powerSource) portChips.push('<span class="bcm-port-chip power">⚡ 供电输出端</span>');
    if (ports.powerConsumer) {
      portChips.push(
        `<span class="bcm-port-chip power">${linkBonus.powered ? '⚡ 已通电 (+45%/+15%)' : '⚡ 可接电线提速'}</span>`
      );
    }
    if (ports.waterSource) portChips.push('<span class="bcm-port-chip water">💧 供水输出端</span>');
    if (ports.waterConsumer) {
      portChips.push(
        `<span class="bcm-port-chip water">${linkBonus.watered ? '💧 已接水管 (+30%)' : '💧 可接水管增效'}</span>`
      );
    }
    this.buildingMenuEl.innerHTML = `
      <div class="bcm-head"><b>${def.name} Lv.${b.level}</b><button type="button" class="bcm-close" data-menu-act="close">✕</button></div>
      <div class="bcm-desc"><span class="bcm-desc-tag">作用</span>${BUILDING_SUMMARY[b.kind]}</div>
      <div class="bcm-hp"><span>耐久 ${Math.ceil(b.hp)}/${b.maxHp}</span><div class="bar-track bcm-track"><div class="bar-fill bar-hp" style="width:${hpPct}%"></div></div></div>
      <div class="bcm-stats">${stats}</div>
      ${portChips.length ? `<div class="bcm-ports">${portChips.join('')}</div>` : ''}
      <div class="bcm-cost dim">${nextLv ? `升级材料：${costTxt}` : '已满级'}</div>
      ${!levelUnlocked && nextLv ? `<div class="bcm-warn">🔒 升级需要 ${buildingUpgradeRequirementText(nextLv)}</div>` : ''}
      ${missing.length ? `<div class="bcm-warn">还差 ${missing.map((c) => `${ITEMS[c.itemId].name}×${c.qty - countItemInStacks(ownedStacks, c.itemId)}`).join('、')}</div>` : ''}
      <div class="bcm-actions">
        ${b.kind === 'camp_core' ? `<button type="button" class="btn btn-sm btn-ok" data-menu-act="sleep" data-uid="${b.uid}">${snap.sleepingInCamp ? '☀ 起床' : '🛏 进屋睡觉'}</button>` : ''}
        ${hasUtilityPorts ? `<button type="button" class="btn btn-sm comic-tab" data-menu-act="wire" data-uid="${b.uid}">🔌 连线</button>` : ''}
        <button type="button" class="btn btn-sm btn-primary" data-menu-act="relocate" data-uid="${b.uid}" data-testid="btn-relocate" ${(b.constructionSec ?? 0) > 0 ? 'disabled' : ''}>🚚 搬迁</button>
        ${nextLv ? `<button type="button" class="btn btn-sm btn-upgrade" data-menu-act="upgrade" data-uid="${b.uid}" ${canUpgrade ? '' : 'disabled'}>${!levelUnlocked ? `Lv.${buildingUpgradeRequirementText(nextLv)}` : canUpgrade ? '⬆ 升级' : '材料不足'}</button>` : ''}
        <button type="button" class="btn btn-sm btn-danger" data-menu-act="demolish" data-uid="${b.uid}">拆除 (返90%)</button>
      </div>
      <div class="bcm-foot dim">右键选中建筑 · 拆除仅返还 90% 建造/升级材料</div>
    `;
    this.buildingMenuEl.dataset.uid = b.uid;
    this.buildingMenuEl.style.display = 'block';
    const w = this.buildingMenuEl.offsetWidth;
    const h = this.buildingMenuEl.offsetHeight;
    const left = Math.max(8, Math.min(screenX + 10, window.innerWidth - w - 8));
    const top = Math.max(8, Math.min(screenY + 10, window.innerHeight - h - 8));
    this.buildingMenuEl.style.left = `${left}px`;
    this.buildingMenuEl.style.top = `${top}px`;
    this.cb.onBuildingInspect?.(b.kind, b.level, b.gx, b.gz);
  }

  /** Right-clicked empty deck: open the construction catalogue on the development tab. */
  public openBuildFromDeck(gx: number, gz: number): void {
    this.closeBuildingMenu();
    this.activeDrawer = 'build';
    this.buildCategory = 'development';
    this.quickBuildAnchor = { gx, gz };
    this.lastDrawerSig = '';
    this.selectedBuildKind = null;
    this.deckPlacementMode = false;
    this.cb.onSelectBuildKind(null);
    if (this.latestSnap) this.renderDrawer(this.latestSnap);
    this.drawerEl.style.display = 'block';
  }

  public closeBuildingMenu(): boolean {
    if (!this.buildingMenuEl || this.buildingMenuEl.style.display === 'none') return false;
    this.buildingMenuEl.style.display = 'none';
    this.cb.onBuildingInspectEnd?.();
    return true;
  }

  private updateUpgradeTodo(snap: AuthoritativeWorldSnapshot): void {
    const inRaid = snap.mode === 'SEA_RAID' && snap.raid !== null;
    if (!inRaid) {
      this.upgradeTodoBtn.style.display = 'none';
      this.upgradeTodoOpen = false;
      this.upgradeTodoPanel.style.display = 'none';
      return;
    }
    this.upgradeTodoBtn.style.display = '';
    const ownedStacks = [...snap.shelter.storage, ...snap.selfInventory.backpack];
    const need = new Map<string, number>();
    let upgradeTargets = 0;
    for (const b of snap.shelter.buildings) {
      if (b.level >= 3) continue;
      const def = BUILDINGS[b.kind];
      const costs = def.levels[(b.level + 1) as 2 | 3].upgradeCosts;
      upgradeTargets += 1;
      for (const c of costs) need.set(c.itemId, (need.get(c.itemId) ?? 0) + c.qty);
    }
    const rows: Array<{ itemId: string; owned: number; needed: number }> = [];
    for (const [itemId, needed] of need) {
      const owned = countItemInStacks(ownedStacks, itemId as ItemId);
      if (owned < needed) rows.push({ itemId, owned, needed });
    }
    this.upgradeTodoBadge.textContent = String(rows.length);
    if (rows.length === 0) {
      this.upgradeTodoBadge.classList.add('done');
    } else {
      this.upgradeTodoBadge.classList.remove('done');
    }
    if (!this.upgradeTodoOpen) {
      this.upgradeTodoPanel.style.display = 'none';
      this.lastTodoSig = '';
      return;
    }
    const todoSig = `${rows.map((r) => `${r.itemId}:${r.owned}/${r.needed}`).join('|')}|${upgradeTargets}|${window.innerHeight}`;
    if (todoSig === this.lastTodoSig && this.upgradeTodoPanel.style.display === 'block') return;
    this.lastTodoSig = todoSig;
    const rowsHtml = rows
      .map((row) => {
        const def = ITEMS[row.itemId as ItemId];
        const pct = Math.max(0, Math.min(100, (row.owned / Math.max(1, row.needed)) * 100));
        return `<div class="todo-row">
          <span class="todo-item">${renderItemIconHtml(row.itemId as ItemId, 26)} ${def.name}</span>
          <span class="todo-count">${row.owned}/${row.needed}</span>
          <div class="bar-track todo-track"><div class="bar-fill bar-warm" style="width:${pct}%"></div></div>
        </div>`;
      })
      .join('');
    this.upgradeTodoPanel.style.position = 'fixed';
    this.upgradeTodoPanel.style.left = '8px';
    this.upgradeTodoPanel.style.right = 'auto';
    this.upgradeTodoPanel.style.bottom = 'auto';
    this.upgradeTodoPanel.style.top = `${Math.max(70, window.innerHeight - 440)}px`;
    this.upgradeTodoPanel.style.transform = 'none';
    this.upgradeTodoPanel.innerHTML = `
      <div class="todo-head"><b>📋 出海升级待办</b><button type="button" class="btn btn-sm" data-todo-close>✕</button></div>
      <div class="todo-sub">${upgradeTargets} 座设施可升级 · 材料按仓库+背包统计</div>
      ${rows.length ? rowsHtml : '<div class="todo-done">✅ 升级材料已齐，回基地即可升级</div>'}
      <div class="todo-foot dim">拆解/打捞对应物资即可补齐；红色进度为缺少部分。</div>
    `;
    this.upgradeTodoPanel.style.display = 'block';
  }

  private renderUpgradeTodo(): void {
    if (!this.latestSnap) return;
    this.updateUpgradeTodo(this.latestSnap);
  }

  public cancelBuildPlacement(): void {
    if (this.selectedBuildKind === null && !this.deckPlacementMode && !this.relocatingUid) return;
    this.selectedBuildKind = null;
    this.deckPlacementMode = false;
    this.relocatingUid = null;
    this.cb.onSelectBuildKind(null);
    this.syncBuildPlacementBar();
    this.lastDrawerSig = '';
    if (this.latestSnap && this.activeDrawer !== 'none') this.renderDrawer(this.latestSnap);
  }

  public getBuildWorkerUid(): string | null {
    return this.buildWorkerUid;
  }

  /** Starts selectable deck expansion: highlight valid water cells instead of auto-picking one. */
  public startDeckPlacement(): void {
    this.audio.unlock();
    this.audio.playUiClick();
    this.selectedBuildKind = null;
    this.relocatingUid = null;
    this.deckPlacementMode = true;
    this.activeDrawer = 'none';
    this.drawerEl.style.display = 'none';
    this.cb.onSelectBuildKind(null);
    this.syncBuildPlacementBar();
  }

  private syncBuildPlacementBar(): void {
    if (!this.buildPlacementBarEl) return;
    const prevVisible = this.lastPlacementVisible;
    this.syncBuildPlacementBarInner();
    const nextVisible = this.buildPlacementBarEl.style.display !== 'none';
    if (nextVisible !== prevVisible) {
      this.lastPlacementVisible = nextVisible;
      this.lastNoticeTop = -1;
      this.syncToasts();
    }
  }

  private syncBuildPlacementBarInner(): void {
    const snap0 = this.latestSnap;
    const workerSel = this.buildPlacementBarEl.querySelector<HTMLSelectElement>('#build-worker-select');
    if (workerSel && snap0) {
      const options = [
        '<option value="">玩家（立即）</option>',
        ...(snap0.shelter.captives ?? []).map(
          (c) =>
            `<option value="${c.uid}">${c.name}（${c.specialty ?? '无专长'}·建设）</option>`
        )
      ];
      const html = options.join('');
      if (html !== this.lastWorkerOptionsHtml) {
        this.lastWorkerOptionsHtml = html;
        workerSel.innerHTML = html;
      }
      if (this.buildWorkerUid && !(snap0.shelter.captives ?? []).some((c) => c.uid === this.buildWorkerUid)) {
        this.buildWorkerUid = null;
      }
      workerSel.value = this.buildWorkerUid ?? '';
    }
    const showWorkerSelect =
      !this.relocatingUid &&
      !this.deckPlacementMode &&
      Boolean(this.selectedBuildKind) &&
      this.selectedBuildKind !== 'barricade' &&
      !isWallKind(this.selectedBuildKind);
    if (workerSel) workerSel.style.display = showWorkerSelect ? '' : 'none';
    if (this.relocatingUid && snap0 && snap0.mode === 'SHELTER') {
      const targetB = snap0.shelter.buildings.find((x) => x.uid === this.relocatingUid);
      if (targetB) {
        this.buildPlacementTitleEl.textContent = `🚚 搬迁设施：${BUILDINGS[targetB.kind].name}`;
        this.buildPlacementCostEl.textContent = '点击绿色高亮甲板免费搬迁（保留等级、耐久与水电连线 · Esc 取消）';
        this.buildPlacementCostEl.classList.remove('warn');
        this.buildPlacementBarEl.style.display = 'flex';
        return;
      }
      this.relocatingUid = null;
    }
    if (this.deckPlacementMode && snap0 && snap0.mode === 'SHELTER') {
      const cost = RAFT_GRID_CONFIG.expandCost
        .map((c) => `${ITEMS[c.itemId].name} ${countItemInStacks(snap0.shelter.storage, c.itemId)}/${c.qty}`)
        .join(' · ');
      this.buildPlacementTitleEl.textContent = '🪵 选位扩建甲板';
      this.buildPlacementCostEl.textContent = `点击水面绿色高亮铺一块甲板 · ${cost} · 有水上设施的格子不能铺`;
      this.buildPlacementBarEl.style.display = 'flex';
      return;
    }
    const kind = this.selectedBuildKind;
    const snap = this.latestSnap;
    if (!kind || !snap || snap.mode !== 'SHELTER') {
      this.buildPlacementBarEl.style.display = 'none';
      return;
    }
    if (kind === 'barricade') {
      const missingW = BARRICADE_CONFIG.buildCosts.filter(
        (c) => countItemInStacks(snap.shelter.storage, c.itemId) < c.qty
      );
      const costW = BARRICADE_CONFIG.buildCosts
        .map((c) => `${ITEMS[c.itemId].name} ${countItemInStacks(snap.shelter.storage, c.itemId)}/${c.qty}`)
        .join(' · ');
      this.buildPlacementTitleEl.textContent = `🛡 选位装墙：${BARRICADE_CONFIG.name}`;
      this.buildPlacementCostEl.textContent = `点击临水甲板边缘绿色高亮处装墙 · ${costW}${
        missingW.length ? ' · 材料不足' : ''
      } · 不占甲板`;
      this.buildPlacementCostEl.classList.toggle('warn', missingW.length > 0);
      this.buildPlacementBarEl.style.display = 'flex';
      return;
    }
    if (isWallKind(kind)) {
      const wallDef = WALL_DEFS[kind];
      const spec = wallDef.levels[1];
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
      this.buildPlacementTitleEl.textContent = `🧱 选位建造：${wallDef.name}`;
      this.buildPlacementCostEl.textContent = `${where} · ${costW}${deckCost}${missingW.length ? ' · 材料不足' : ''}`;
      this.buildPlacementCostEl.classList.toggle('warn', missingW.length > 0);
      this.buildPlacementBarEl.style.display = 'flex';
      return;
    }
    const def = BUILDINGS[kind];
    const missing = def.buildCosts
      .map((c) => ({ c, owned: countItemInStacks(snap.shelter.storage, c.itemId) }))
      .filter((e) => e.owned < e.c.qty);
    const costTxt = def.buildCosts
      .map((c) => `${ITEMS[c.itemId].name} ${countItemInStacks(snap.shelter.storage, c.itemId)}/${c.qty}`)
      .join(' · ');
    this.buildPlacementTitleEl.textContent = `🔨 选位建造：${def.name}`;
    this.buildPlacementCostEl.textContent = `点击甲板绿色高亮处建造 · ${costTxt}${
      missing.length ? ' · 材料不足' : ''
    }${def.requiresEdgeWater ? ' · 需临海边缘' : ''}`;
    this.buildPlacementCostEl.classList.toggle('warn', missing.length > 0);
    this.buildPlacementBarEl.style.display = 'flex';
  }

  private setDrawerHtml(html: string): void {
    const prevScrollTop = this.drawerEl.scrollTop;
    this.drawerEl.innerHTML = html;
    if (prevScrollTop > 0) {
      this.drawerEl.scrollTop = prevScrollTop;
    }
  }

  private renderDrawer(snap: AuthoritativeWorldSnapshot): void {
    if (this.activeDrawer === 'none') {
      this.drawerEl.style.display = 'none';
      return;
    }
    this.drawerEl.classList.toggle('drawer-captives', this.activeDrawer === 'captives');

    if (this.drawerInteracting) return;
    const prog = snap.shelter.progression;
    let sigObj: Record<string, unknown>;
    if (this.activeDrawer === 'bag') {
      sigObj = {
        d: 'bag',
        mode: snap.mode,
        b: snap.selfInventory.backpack,
        p: snap.selfInventory.securePod,
        st: snap.shelter.storage,
        podSlots: snap.selfGear.securePodSlots,
        maxKg: snap.selfInventory.maxWeightKg
      };
    } else if (this.activeDrawer === 'build') {
      sigObj = {
        d: 'build',
        cat: this.buildCategory,
        st: snap.shelter.storage,
        tiles: snap.shelter.tiles.map((t) => `${t.gx},${t.gz}:${t.tier}:${t.hp < t.maxHp ? 1 : 0}`),
        bld: snap.shelter.buildings.map(
          (x) => `${x.uid}:${x.level}:${x.readyQty}:${x.runState ?? ''}:${Math.floor(x.progressSec)}`
        ),
        walls: (snap.shelter.walls ?? []).map((x) => `${x.uid}:${x.level}:${Math.round(x.hp)}`),
        lv: prog?.level ?? 1,
        clv: prog?.campLevel ?? 1,
        sel: this.selectedBuildKind,
        qa: this.quickBuildAnchor ? `${this.quickBuildAnchor.gx},${this.quickBuildAnchor.gz}` : ''
      };
    } else if (this.activeDrawer === 'captives') {
      sigObj = {
        d: 'captives',
        bld: snap.shelter.buildings.map((x) => `${x.uid}:${x.kind}:${x.level}:${x.hp > 0 ? 1 : 0}`),
        captives: (snap.shelter.captives ?? []).map(
          (c) =>
            `${c.uid}:${Math.round(c.morale)}:${Math.round(c.hunger)}:${Math.round(c.stamina ?? 70)}:${c.disease ?? ''}:${c.workKind ?? ''}:${c.assignmentUid ?? ''}`
        ),
        selCap: [...this.selectedCaptives].sort()
      };
    } else {
      sigObj = {
        d: 'workshop',
        st: snap.shelter.storage,
        gear: snap.selfGear,
        unlock: snap.unlockedHookLv2,
        lv: prog?.level ?? 1,
        clv: prog?.campLevel ?? 1,
        fish: snap.shelter.fishCaught ?? {}
      };
    }
    const sig = JSON.stringify(sigObj);
    if (sig === this.lastDrawerSig) return;
    this.lastDrawerSig = sig;
    this.drawerEl.style.display = 'block';

    if (this.activeDrawer === 'bag') {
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

      this.setDrawerHtml(`
        <div class="drawer-head">
          <b>🎒 背包 (${bw}/${snap.selfInventory.maxWeightKg}kg) & 安全箱 (${snap.selfInventory.securePod.length}/${snap.selfGear.securePodSlots})</b>
          <button type="button" class="btn btn-sm" data-act="close-drawer">✕</button>
        </div>
        <div class="drawer-sec"><b>随身背包</b>${bpRows || '<div class="dim">空背包</div>'}</div>
        <div class="drawer-sec"><b>密封安全箱（死亡保底不掉）</b>${podRows || '<div class="dim">空</div>'}</div>
        <div class="drawer-sec"><b>庇护所团队仓库（总价值 ${calcStacksValue(snap.shelter.storage)}）</b>${storageRows || '<div class="dim">仓库为空</div>'}</div>
      `);
      return;
    }

    if (this.activeDrawer === 'build') {
      let nextExpand: { gx: number; gz: number } | null = null;
      for (let gx = RAFT_GRID_CONFIG.minCoord; gx <= RAFT_GRID_CONFIG.maxCoord; gx++) {
        for (let gz = RAFT_GRID_CONFIG.minCoord; gz <= RAFT_GRID_CONFIG.maxCoord; gz++) {
          if (!nextExpand && isAdjacentToRaft(snap.shelter, gx, gz)) {
            nextExpand = { gx, gz };
          }
        }
      }
      const damagedTilesCount = snap.shelter.tiles.filter((t) => t.hp < t.maxHp).length;
      const damagedWallsCount = (snap.shelter.walls ?? []).filter((w) => w.hp < w.maxHp).length;
      const damagedTotal = damagedTilesCount + damagedWallsCount;
      const canUpgradeLv2 = hasRequiredItems(snap.shelter.storage, RAFT_GRID_CONFIG.reinforceCost);
      const canUpgradeLv3 = hasRequiredItems(snap.shelter.storage, RAFT_GRID_CONFIG.reinforceCostLv3);
      const upgradeableTile =
        (canUpgradeLv2 ? snap.shelter.tiles.find((t) => t.tier === 1) : undefined) ??
        (canUpgradeLv3 ? snap.shelter.tiles.find((t) => t.tier === 2) : undefined) ??
        snap.shelter.tiles.find((t) => t.tier === 1) ??
        snap.shelter.tiles.find((t) => t.tier === 2);
      const tileUpgradeAffordable = Boolean(
        upgradeableTile && (upgradeableTile.tier === 1 ? canUpgradeLv2 : canUpgradeLv3)
      );

      const buildingCards = BUILDING_ORDER.filter(
        (kind) => BUILDING_CATEGORY[kind] === this.buildCategory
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
            ${renderBuildingIconHtml(kind, 1, 40)}
            <div>
              <b>${def.name}</b> ${kind === 'camp_core' ? '<span class="chip chip-gold">占 2×2</span>' : ''} ${def.requiresEdgeWater ? '<span class="chip">需临海</span>' : ''}
              ${unlocked ? '' : `<span class="chip chip-locked">🔒 ${buildingUnlockText(kind)}</span>`}
              ${def.comboHint ? `<div class="dim combo-hint">🔗 ${def.comboHint}</div>` : ''}
              <div class="dim">${costTxt}</div>
              ${unlocked && missing.length ? `<div class="dim warn">还差 ${missing.join('、')}；出航打捞可获得</div>` : ''}
            </div>
          </div>
          <div class="row-btns">
            ${
              unlocked
                ? this.quickBuildAnchor
                  ? `<button type="button" class="btn btn-sm btn-primary" data-act="quick-build" data-kind="${kind}">⚡ 直接建造</button>`
                  : `<button type="button" class="btn btn-sm btn-primary" data-act="select-build-kind" data-kind="${kind}">🔨 选位建造</button>`
                : `<button type="button" class="btn btn-sm" disabled>🔒 未解锁</button>`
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
        const battle =
          def.footprint === 'water_cell'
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
            <button type="button" class="btn btn-sm btn-primary" data-act="select-wall-kind" data-kind="${kind}">🧱 选位建造</button>
          </div>
        </div>`;
      }).join('');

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
          const battle =
            def.footprint === 'water_cell'
              ? `减速 ${Math.round((1 - (spec.slowMult ?? 1)) * 100)}% · 接触 ${spec.contactDps ?? 0}/秒`
              : `反伤 ${Math.round(spec.reflectRatio * 100)}% + ${spec.reflectFlat}`;
          return `<div class="drawer-row">
            <div class="row-item-title">
              ${renderWallIconHtml(w.kind, 38)}
              <div>
                <b>${def.name} Lv.${w.level}</b>
                <span class="chip ${pct < 35 ? 'chip-danger' : pct < 70 ? 'chip-gold' : 'chip-ok'}">耐久 ${pct}%</span>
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
                    }>${canUpgrade ? '⬆ 升级' : '材料不足'}</button>`
                  : ''
              }
              ${
                w.hp < w.maxHp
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

      let anyUpgradeAffordable = false;
      const existingRows = snap.shelter.buildings
        .map((b) => {
          const def = BUILDINGS[b.kind];
          const nextLv = b.level < 3 ? ((b.level + 1) as 2 | 3) : null;
          const upCost = nextLv
            ? def.levels[nextLv].upgradeCosts.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join(' ')
            : '已满级';
          if (
            nextLv &&
            def.levels[nextLv].upgradeCosts.every(
              (c) => countItemInStacks(snap.shelter.storage, c.itemId) >= c.qty
            )
          ) {
            anyUpgradeAffordable = true;
          }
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
            ? `<span class="chip chip-gold">🔨 建造中 ${buildPct}%${b.builderCaptiveUid ? ' · 俘虏' : ' · 玩家'}</span>`
            : !isPurifier
              ? ''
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
              ${renderBuildingIconHtml(b.kind, b.level, 38)}
              <div>
                <b>${def.name} Lv.${b.level}</b> ${stateLabel} ${b.readyQty > 0 ? `<span class="chip chip-gold">待收×${b.readyQty}</span>` : ''}
                <div class="evo-line"><span class="level-stars">${stars}</span><span class="evo-badge">${evoBadge}</span></div>
                <div class="dim stat-line">${statsLine}</div>
                <div class="dim">升级: ${upCost}${prodTxt}</div>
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
              ${nextLv ? `<button type="button" class="btn btn-sm btn-upgrade" data-act="upgrade-building" data-uid="${b.uid}" ${canUpgradeNow ? '' : 'disabled title="材料不足"'}>${canUpgradeNow ? '⬆ 升级' : '材料不足'}</button>` : ''}
              <button type="button" class="btn btn-sm btn-danger" data-act="demolish-building" data-uid="${b.uid}">拆除(90%)</button>
            </div>
          </div>`;
        })
        .join('');

      this.setDrawerHtml(`
        <div class="drawer-head">
          <b>🔨 木筏扩建与设施建造 (${snap.shelter.tiles.length} 块甲板)</b>
          <button type="button" class="btn btn-sm" data-act="close-drawer">✕</button>
        </div>
        <div class="build-cat-tabs">
          <button type="button" class="btn btn-sm ${this.buildCategory === 'deck' ? 'btn-warm' : ''}" data-act="build-category" data-cat="deck">🪵 甲板</button>
          <button type="button" class="btn btn-sm ${this.buildCategory === 'attack' ? 'btn-warm' : ''}" data-act="build-category" data-cat="attack">⚔ 攻击</button>
          <button type="button" class="btn btn-sm ${this.buildCategory === 'defense' ? 'btn-warm' : ''}" data-act="build-category" data-cat="defense">🛡 防御</button>
          <button type="button" class="btn btn-sm ${this.buildCategory === 'development' ? 'btn-warm' : ''}" data-act="build-category" data-cat="development">🏗 发展</button>
          <button type="button" class="btn btn-sm ${this.buildCategory === 'built' ? 'btn-warm' : ''}" data-act="build-category" data-cat="built">📋 已建设施 (${snap.shelter.buildings.length + (snap.shelter.walls ?? []).length})</button>
        </div>
        ${
          this.quickBuildAnchor
            ? `<div class="build-cat-hint">🖱 已选中甲板格 (${this.quickBuildAnchor.gx},${this.quickBuildAnchor.gz})：点「⚡ 直接建造」会直接落在这里；从建造按钮打开的菜单仍是选位模式。</div>`
            : ''
        }
        ${
          this.buildCategory === 'deck'
            ? `<div class="row-btns" style="margin-bottom:8px">
                <button type="button" id="btn-expand-one-tile" class="btn btn-sm btn-ok" data-act="start-deck-placement"><img src="${RAFT_TILE_ICON_URLS[1]}" width="22" height="22" loading="lazy" decoding="async" class="comic-sprite-icon" /> 选位扩建甲板</button>
                ${
                  upgradeableTile
                    ? `<button type="button" class="btn btn-sm btn-upgrade" data-act="reinforce-tile" data-gx="${upgradeableTile.gx}" data-gz="${upgradeableTile.gz}" title="Lv${upgradeableTile.tier} ▸ Lv${upgradeableTile.tier + 1} 平台加固"><img src="${RAFT_TILE_ICON_URLS[Math.min(3, upgradeableTile.tier + 1) as 2 | 3]}" width="22" height="22" loading="lazy" decoding="async" class="comic-sprite-icon" /> 平台升级 Lv${upgradeableTile.tier + 1}</button>`
                    : ''
                }
                ${
                  damagedTotal > 0
                    ? `<button type="button" class="btn btn-sm btn-warm" data-act="repair-all-shelter">🔧 一键修补受损 (${damagedTotal})</button>`
                    : ''
                }
              </div>
              <div class="drawer-sec"><b>甲板规则</b>
                <div class="dim">甲板不再显示耐久。被鱼群/巨浪击碎后会整块消失，必须重新铺板才能在原位建造。</div>
                <div class="dim">有水上拒马/水雷等水面设施的格子不能铺甲板；先拆除水面设施。</div>
                <div class="dim">${nextExpand ? `下一块可选水面：例如 (${nextExpand.gx},${nextExpand.gz})；点击「选位扩建甲板」后再点绿色高亮。` : '当前没有可扩建的水面格。'}</div>
              </div>`
            : ''
        }
        ${
          this.buildCategory === 'built'
            ? `${
                damagedTotal > 0
                  ? `<div class="row-btns" style="margin-bottom:8px"><button type="button" class="btn btn-sm btn-warm" data-act="repair-all-shelter">🔧 一键修补受损甲板/围墙 (${damagedTotal})</button></div>`
                  : ''
              }<div class="drawer-sec"><b>已建设施（${snap.shelter.buildings.length} · 点击建筑可右键检查/升级/拆除）</b>${existingRows || '<div class="dim">暂无设施</div>'}</div>
               <div class="drawer-sec"><b>🧱 已建围墙（${(snap.shelter.walls ?? []).length} 座）</b>${wallRows || '<div class="dim">暂无围墙</div>'}</div>`
            : ''
        }
        ${
          this.buildCategory === 'defense'
            ? `<div class="drawer-sec"><b>建造围墙（4 种 1×1 模块 · 占位见卡片）</b>${wallCards}</div>
               <div class="drawer-sec"><b>简易甲板边缘护板（旧式 · 不占甲板格）</b>
                 <div class="drawer-row">
                   <div class="row-item-title">
                     ${renderItemIconHtml('scrap_alloy', 38)}
                     <div>
                       <b>🛡 ${BARRICADE_CONFIG.name}</b>
                       <div class="dim">优先承受攻击 · 不占甲板格</div>
                       <div class="dim">${BARRICADE_CONFIG.buildCosts
                         .map((c) => `${ITEMS[c.itemId].name} ${countItemInStacks(snap.shelter.storage, c.itemId)}/${c.qty}`)
                         .join(' · ')}</div>
                     </div>
                   </div>
                   <div class="row-btns">
                     <button type="button" class="btn btn-sm btn-primary" data-act="select-barricade">🛡 选位装墙</button>
                   </div>
                 </div>
               </div>`
            : ''
        }
        ${
          this.buildCategory === 'attack' || this.buildCategory === 'development'
            ? `<div class="drawer-sec"><b>${this.buildCategory === 'attack' ? '⚔ 攻击建筑' : '🏗 发展建筑'}</b>${
                buildingCards || '<div class="dim">此分类暂无可建造项目</div>'
              }</div>`
            : ''
        }
        ${
          this.buildCategory === 'development'
            ? `<div class="drawer-sec"><b>🔗 1×1 荒诞相邻组合（上下左右 4 邻域）</b>
                 ${ADJACENCY_RULES.map(
                   (r) => `<div class="dim combo-rule">【${r.name}】${r.description}</div>`
                 ).join('')}
                 <div class="dim">提示：摆放/升级设施后组合会自动检测，场景中会出现绿色浮空标签。</div>
               </div>`
            : ''
        }
      `);
      return;
    }

    if (this.activeDrawer === 'captives') {
      const captives = snap.shelter.captives ?? [];
      const capacity = captiveCapacity(snap.shelter);
      const buildings = snap.shelter.buildings;
      const pedalGens = buildings.filter((b) => b.kind === 'pedal_generator' && b.hp > 0);
      const purifiers = buildings.filter((b) => b.kind === 'water_purifier' && b.hp > 0);
      const turrets = buildings.filter((b) => b.kind === 'defense_turret' && b.hp > 0);
      const occupied = new Set(
        captives.map((c) => c.assignmentUid).filter((uid): uid is string => Boolean(uid))
      );
      const rows = captives
        .map((c) => {
          const morale = Math.round(c.morale);
          const hunger = Math.round(c.hunger);
          const stamina = Math.round(c.stamina ?? 70);
          const intelligence = Math.round(c.intelligence ?? 50);
          const health = Math.round(c.health ?? 100);
          const specialty = CAPTIVE_SPECIALTY_LABELS[c.specialty ?? 'defense'];
          const disease = c.disease ? CAPTIVE_DISEASE_LABELS[c.disease] : null;
          const assigned = c.assignmentUid
            ? buildings.find((b) => b.uid === c.assignmentUid)
            : undefined;
          const workLabel =
            c.workKind === 'salvage'
              ? '下海打捞'
              : c.workKind === 'auto_harvest'
                ? '自动巡收产物'
                : c.workKind === 'maintenance'
                  ? '基地损管维修'
                  : c.workKind === 'turret_gunner'
                    ? '驻守防御炮台'
                    : c.workKind === 'construction'
                      ? '建造中'
                      : assigned
                        ? assigned.kind === 'pedal_generator'
                          ? '蹬脚踏发电机'
                          : '手摇海水过滤器'
                        : '宿舍待命';
          const eff = Math.round(captiveEfficiency(c, c.workKind ?? undefined) * 100);
          const idlePedal = pedalGens.find((b) => !occupied.has(b.uid));
          const idlePurifier = purifiers.find((b) => !occupied.has(b.uid));
          const idleTurret = turrets.find((b) => !occupied.has(b.uid));
          const selected = this.selectedCaptives.has(c.uid);
          return `<div class="drawer-row captive-row ${selected ? 'captive-selected' : ''}">
            <div class="row-item-title">
              <label class="captive-select"><input type="checkbox" data-act="toggle-captive-select" data-uid="${c.uid}" ${selected ? 'checked' : ''}/></label>
              <div class="captive-portrait">${c.gender === 'female' ? '👩‍🦰' : '🧑‍🦱'}</div>
              <div style="flex:1">
                <b>${c.name}</b> <span class="chip">T${c.tier}</span> <span class="chip">${specialty}</span>
                <span class="chip ${eff < 60 ? 'chip-danger' : ''}">效率 ${eff}%</span>
                ${disease ? `<span class="chip chip-danger">🤒 ${disease}</span>` : ''}
                <div class="captive-stats">体力 ${stamina} · 智力 ${intelligence} · 健康 ${health}</div>
                <div class="captive-meter"><span>士气</span><div class="bar-track"><div class="bar-fill ${morale > 60 ? 'bar-ok' : morale > 25 ? 'bar-warm' : 'bar-hp'}" style="width:${morale}%"></div></div><b>${morale}</b></div>
                <div class="captive-meter"><span>饥饿</span><div class="bar-track"><div class="bar-fill ${hunger > 80 ? 'bar-hp' : hunger > 55 ? 'bar-warm' : 'bar-ok'}" style="width:${hunger}%"></div></div><b>${hunger}</b></div>
                <div class="dim">当前：${workLabel}${c.disease ? ' · 带病效率下降' : ''}${stamina < 20 ? ' · 体力不足，已自动回宿舍' : ''}</div>
              </div>
            </div>
            <div class="row-btns">
              ${idlePedal ? `<button type="button" class="btn btn-sm btn-primary" data-act="assign-captive" data-uid="${c.uid}" data-building="${idlePedal.uid}" data-testid="btn-assign-captive">🚲 发电</button>` : ''}
              ${idlePurifier ? `<button type="button" class="btn btn-sm btn-primary" data-act="assign-captive" data-uid="${c.uid}" data-building="${idlePurifier.uid}">💧 滤水</button>` : ''}
              ${idleTurret ? `<button type="button" class="btn btn-sm btn-primary" data-act="assign-captive" data-uid="${c.uid}" data-building="${idleTurret.uid}">🎯 驻炮</button>` : ''}
              <button type="button" class="btn btn-sm ${c.workKind === 'auto_harvest' ? 'btn-warm' : 'btn-ok'}" data-act="assign-auto-harvest" data-uid="${c.uid}">📦 巡收</button>
              <button type="button" class="btn btn-sm ${c.workKind === 'maintenance' ? 'btn-warm' : 'btn-ok'}" data-act="assign-maintenance" data-uid="${c.uid}">🔧 损管</button>
              <button type="button" class="btn btn-sm ${c.workKind === 'salvage' ? 'btn-warm' : 'btn-ok'}" data-act="assign-salvage" data-uid="${c.uid}">🌊 打捞</button>
              ${c.workKind ? `<button type="button" class="btn btn-sm" data-act="unassign-captive" data-uid="${c.uid}">待命</button>` : ''}
              <button type="button" class="btn btn-sm btn-ok" data-act="feed-captive" data-uid="${c.uid}" data-testid="btn-feed-captive">🐟 投喂</button>
              ${disease ? `<button type="button" class="btn btn-sm btn-warm" data-act="treat-captive" data-uid="${c.uid}">💊 治疗</button>` : ''}
              <button type="button" class="btn btn-sm btn-danger" data-act="abandon-captive" data-uid="${c.uid}">放逐</button>
            </div>
          </div>`;
        })
        .join('');
      const selectedCount = this.selectedCaptives.size;
      const needyCount = captives.filter((c) => c.morale < 65 || c.hunger > 45).length;
      this.setDrawerHtml(`
        <div class="drawer-head">
          <b>⛓ 俘虏宿舍 ${captives.length}/${capacity}</b>
          <button type="button" class="btn btn-sm" data-act="close-drawer">✕</button>
        </div>
        <div class="drawer-sec"><b>批量管理（已选 ${selectedCount}）</b>
          <div class="row-btns">
            ${needyCount > 0 ? `<button type="button" class="btn btn-sm btn-warm" data-act="feed-needy-captives">🐟 一键投喂饥饿/低士气 (${needyCount})</button>` : ''}
            <button type="button" class="btn btn-sm btn-ok" data-act="feed-selected" ${selectedCount ? '' : 'disabled'}>🐟 投喂已选</button>
            <button type="button" class="btn btn-sm" data-act="salvage-selected" ${selectedCount ? '' : 'disabled'}>🌊 派去捕捞</button>
            <button type="button" class="btn btn-sm btn-danger" data-act="abandon-selected" ${selectedCount ? '' : 'disabled'}>放逐已选</button>
            <button type="button" class="btn btn-sm" data-act="select-all-captives">全选</button>
          </div>
          <div class="dim">撤离风险：${Math.round(captiveExtractionFailureChance(snap.shelter) * 100)}%（打捞俘虏越多、疾病越多，风险越高）</div>
        </div>
        <div class="drawer-sec"><b>俘虏名册 · 每人擅长不同</b>
          ${rows || '<div class="dim">暂无俘虏。先建宿舍提高容量，再出海钩回昏迷海盗。</div>'}
        </div>
        <div class="drawer-sec"><b>宿舍与疾病</b>
          <div class="dim">· 宿舍 Lv1/2/3 容量 = 2/4/6 人；体力低于 20 自动回宿舍休息并缓慢回复士气。</div>
          <div class="dim">· 疾病：流感 / 肠胃病 / 坏血症。治疗消耗医疗凝胶×1。</div>
          <div class="dim">· 打捞会产出物资，但每轮有死亡概率；俘虏越多撤离失败概率越高。</div>
        </div>
      `);
      return;
    }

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

    this.setDrawerHtml(`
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
    `);
  }
}
