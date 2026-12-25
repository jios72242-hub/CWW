import { BUILDINGS, RAFT_GRID_CONFIG, buildingCenter, nextBuildingLevel } from '../../shared/config/buildings.ts';
import { DEFAULT_LAMP_VARIETY, isOpenLampVariety, type LampVariety } from '../../shared/config/lamps.ts';
import {
  NPC_DEFS,
  NPC_QUESTLINES,
  NPC_QUEST_ORDER
} from '../../shared/config/npcEvents.ts';
import { HOSTILE_FISH } from '../../shared/config/hostileFish.ts';
import {
  activeNpcEvent,
  npcOptionAffordable,
  npcQuestEventId,
  npcQuestStepIndex,
  openNpcQuests
} from '../../shared/sim/npcEvents.ts';
import { captiveCapacity } from '../../shared/sim/powerSystem.ts';
import { ITEMS } from '../../shared/config/items.ts';
import { evaluateDistanceLootBand, LOOT_BANDS } from '../../shared/config/lootTables.ts';
import { TUTORIAL_STEP_VIEWS } from '../../shared/config/tutorial.ts';
import { isLivingWall } from '../../shared/config/walls.ts';
import { DIVING_CONFIG, FIRST_RUN_CONFIG, GEAR_CONFIG, SALVAGE_CONFIG, TIME_CONFIG, BOAT_LOAD_CONFIG, boatTierConfig } from '../../shared/config/timeAndSurvival.ts';
import type { ClientMessage } from '../../shared/protocol/messages.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol/messages.ts';
import { calcBoatLoad, countItemInStacks } from '../../shared/sim/inventory.ts';
import type {
  AuthoritativeWorldSnapshot,
  AvatarStyleId,
  BuildingKind,
  ItemId,
  NpcId,
  RaidPingKind,
  RaidResultSummary,
  WallKind
} from '../../shared/types.ts';
import type { AudioSystem } from '../audio/audioSystem.ts';
import { renderItemIconHtml } from './comicIcons.ts';
import { HUD_ART_BUTTON_SKINS, preloadInGameArt } from './artPreload.ts';
import { buildRadarFrame, SeaRadar } from './seaRadar.ts';
import { buildRaidReport } from '../../shared/sim/raidReport.ts';
import { BaseAlertBar, type BaseAlertAction } from './baseAlertBar.ts';
import { OffscreenIndicators, type NdcPoint } from './offscreenIndicators.ts';
import { QuickChatUi } from './quickChat.ts';
import { NetStatusPill } from './netStatus.ts';
import type { TransportStatus } from '../net/transport.ts';

import * as lobbyView from './lobbyView.ts';
import * as hudTopBar from './hudTopBar.ts';
import * as mobileControls from './mobileControls.ts';
import * as buildingInspector from './buildingInspector.ts';
import * as fishInspector from './fishInspector.ts';
import { patchDrawerHtml, type DrawerRenderContext } from './drawers/drawerPatch.ts';
import { renderBagDrawer } from './drawers/bagDrawer.ts';
import { renderBuildDrawer } from './drawers/buildDrawer.ts';
import { renderCaptivesDrawer } from './drawers/captivesDrawer.ts';
import { renderWorkshopDrawer } from './drawers/workshopDrawer.ts';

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
  /** Enables/disables dynamic resolution (HD mode steps the pixel ratio down when frames drop). */
  onAutoQualityChange?: (enabled: boolean) => void;
  getQualityStats?: () => {
    pixelRatio: number;
    targetPixelRatio: number;
    fps: number;
    auto: boolean;
    quality: 'hd' | 'smooth';
  } | null;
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
  onVisitLodge?: () => void;
  /** Alert bar: glide the shelter camera onto a facility / tile / wall. */
  onFocusAlert?: (x: number, z: number, color: number) => void;
  /** Alert bar closed: hand the camera back to the captain. */
  onReleaseAlertFocus?: () => void;
}


export class ClientHud {
  public root: HTMLElement;
  public audio: AudioSystem;
  public cb: HudCallbacks;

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

  private paused = false;
  private pauseVisible = false;
  private helpVisible = false;
  private lowO2WarnStage = 0;
  public lowThirstWarnStage = 0;
  public lowHungerWarnStage = 0;
  private machineHoldTimer: ReturnType<typeof setTimeout> | null = null;
  private machineHoldCleanup: (() => void) | null = null;

  public activeDrawer: DrawerKind = 'none';
  public deckPlacementMode = false;
  public quickBuildAnchor: { gx: number; gz: number } | null = null;
  public buildWorkerUid: string | null = null;
  /** Variety the next jellyfish lamp is built as. */
  public lampVariety: LampVariety = DEFAULT_LAMP_VARIETY;
  private selectedCaptives = new Set<string>();
  public campIntroShown = false;
  public buildCategory: 'deck' | 'attack' | 'defense' | 'development' | 'built' = 'development';
  public inLobby = true;
  public qualityDiagAtMs = 0;
  public chosenAvatar: AvatarStyleId = 'orange_diver';
  public chosenSlot = '1';
  public wsUrlDefault = 'ws://127.0.0.1:8787';
  public lastDrawerSig = '';
  public lastResSig = '';
  private lastPrepSig = '';
  public lastNoticeSig = '';
  public lastWeaponLv = 0;
  public latestSnap: AuthoritativeWorldSnapshot | null = null;
  public toasts: Array<{ text: string; level: string; expiresAt: number }> = [];

  public lobbyEl!: HTMLElement;
  private hudWrap!: HTMLElement;
  public topHudEl!: HTMLElement;
  public resStripEl!: HTMLElement;
  public noticeEl!: HTMLElement;
  private diveGaugeEl!: HTMLElement;
  private diveFillEl!: HTMLElement;
  private diveTextEl!: HTMLElement;
  public lastNoticeTop = -1;
  public lastNoticeLeft = -1;
  public lastPlacementVisible = false;
  private stormBannerEl!: HTMLElement;
  private weatherBossAlertEl!: HTMLElement;
  public captainLevelEl!: HTMLElement;
  public captainHeaderEl!: HTMLElement;
  public captainXpFillEl!: HTMLElement;
  public captainXpTextEl!: HTMLElement;
  public campLevelEl!: HTMLElement;
  public campUpgradeBtn!: HTMLButtonElement;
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
  private radarEl!: HTMLElement;
  private radarCanvas!: HTMLCanvasElement;
  private radarFootEl!: HTMLElement;
  private seaRadar: SeaRadar | null = null;
  private lastRadarDrawMs = 0;
  public repairAllBtn!: HTMLButtonElement;
  public collectAllLabelEl!: HTMLElement;
  public lastOpsSig = '';
  private lastOpsAtMs = 0;
  private boatLoadPanelEl!: HTMLElement;
  private boatTierTitleEl!: HTMLElement;
  private boatLoadTextEl!: HTMLElement;
  private boatLoadSpeedEl!: HTMLElement;
  private draftFillEl!: HTMLElement;
  private draftMarkerEl!: HTMLElement;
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
  private lastNpcEventTopKey = '';
  private npcQuestPanelEl!: HTMLElement;
  private npcQuestHeadEl!: HTMLElement;
  private npcQuestTitleEl!: HTMLElement;
  private npcQuestBadgeEl!: HTMLElement;
  private npcQuestCaretEl!: HTMLElement;
  private npcQuestListEl!: HTMLElement;
  private lastNpcQuestSig = '';
  private lastNpcQuestClaimable = 0;
  private npcQuestExpanded = false;
  public buildPlacementBarEl!: HTMLElement;
  public buildPlacementTitleEl!: HTMLElement;
  public buildPlacementCostEl!: HTMLElement;
  private buildPlacementUtilityEl!: HTMLElement;
  private lastUtilityHint = '';
  public buildingMenuEl!: HTMLElement;
  public fishMenuEl!: HTMLElement;
  private upgradeTodoBtn!: HTMLButtonElement;
  private upgradeTodoPanel!: HTMLElement;
  private upgradeTodoBadge!: HTMLElement;
  private upgradeTodoOpen = false;
  private lastTodoSig = '';
  private drawerInteracting = false;
  private lastRenderedSnap: AuthoritativeWorldSnapshot | null = null;
  public lastWorkerOptionsHtml = '';
  public joyActivePid: number | null = null;
  public joyTouchActive = false;
  public joyTouchId = -1;
  public cachedJoyRect: DOMRect | null = null;
  private lastDefenseEventId = 0;
  private defenseEventInit = false;
  public demolishBannerEl!: HTMLElement;
  public wireBannerEl!: HTMLElement;
  private tutorialEl!: HTMLElement;
  public drawerEl!: HTMLElement;
  public controlsEl!: HTMLElement;
  private resultModalEl!: HTMLElement;
  private evacModalEl!: HTMLElement;
  private evacBtn!: HTMLButtonElement;
  private prepEl!: HTMLElement;
  private extractHintEl!: HTMLElement;
  public returnHoldBtn!: HTMLButtonElement;
  private pauseMenuEl!: HTMLElement;
  private helpEl!: HTMLElement;
  private extractLblEl!: HTMLElement;

  public hpFill!: HTMLElement;
  public hpText!: HTMLElement;
  public hungerFill!: HTMLElement;
  public hungerText!: HTMLElement;
  public thirstFill!: HTMLElement;
  public thirstText!: HTMLElement;
  public staminaFill!: HTMLElement;
  private o2Row!: HTMLElement;
  private o2Fill!: HTMLElement;
  private o2Text!: HTMLElement;
  private o2EtaEl!: HTMLElement;
  public statusChipEl!: HTMLElement;
  private timerBadgeEl!: HTMLElement;
  private compassEl!: HTMLElement;
  private compassTextEl!: HTMLElement;
  private hookAimBarEl!: HTMLElement;
  private extractWrapEl!: HTMLElement;
  private extractFillEl!: HTMLElement;
  public joyKnob!: HTMLElement;
  private raidControlGroup!: HTMLElement;
  private shelterControlGroup!: HTMLElement;
  public weaponBtnImg!: HTMLImageElement;
  public shelterStrikeBtn!: HTMLButtonElement;
  public shelterWeaponBtnImg!: HTMLImageElement;
  private campSleepBtn!: HTMLButtonElement;
  private lastModeRendered = '';
  public networkRttMs: number | null = null;
  public baseAlertBar!: BaseAlertBar;
  private offscreen!: OffscreenIndicators;
  public quickChat!: QuickChatUi;
  private netPill!: NetStatusPill;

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
    // The lobby is on screen now: use its idle time to warm the in-game HUD art.
    preloadInGameArt();
  }

  public setNetworkRtt(rttMs: number | null): void {
    this.networkRttMs = rttMs;
  }

  private buildStaticDom(): void {
    this.root.innerHTML = '';

    // 1. Lobby screen featuring Hero Concept Art + Character Portrait Cards
    lobbyView.buildLobbyDom(this);

    // 2. Persistent In-Game HUD Layer (Scrap-Wood & Porthole Comic Toolkit)
    this.hudWrap = document.createElement('div');
    this.hudWrap.className = 'hud-wrap';
    this.hudWrap.style.display = 'none';

    this.topHudEl = document.createElement('div');
    this.topHudEl.className = 'hud-top';
    this.topHudEl.innerHTML = hudTopBar.topHudHtml();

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
    this.controlsEl.innerHTML = mobileControls.controlsHtml();

    // HUD action-button art from the shared reference sheet. Set with `important` so the
    // ID-specific fallback gradients cannot override the bitmap skins.
    const artBase = import.meta.env.BASE_URL || './';
    for (const [selector, file] of HUD_ART_BUTTON_SKINS) {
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

    this.evacModalEl = document.createElement('div');
    this.evacModalEl.className = 'modal-backdrop';
    this.evacModalEl.style.display = 'none';
    this.evacModalEl.innerHTML = `
      <div class="panel comic-panel modal-card interactive">
        <h2 style="margin:0 0 6px;color:#f87171">🚨 紧急撤离？</h2>
        <p class="subtitle">立刻返航止损：<b>背包里的物资会全部丢进海里</b>，只有安全箱里的物资能带回庇护所。此操作无法撤销。</p>
        <div class="evac-actions">
          <button type="button" id="btn-evac-confirm" class="btn btn-danger btn-lg" data-testid="btn-evac-confirm">确认撤离（丢弃背包）</button>
          <button type="button" id="btn-evac-cancel" class="btn btn-lg" data-testid="btn-evac-cancel">再撑一下</button>
        </div>
      </div>
    `;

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
      this.evacModalEl,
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
      <span id="build-placement-utility" class="build-placement-utility" style="display:none"></span>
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
    buildingInspector.bindBuildingMenuEvents(this);

    this.fishMenuEl = document.createElement('div');
    this.fishMenuEl.className = 'building-context-menu fish-context-menu';
    this.fishMenuEl.style.display = 'none';
    this.root.appendChild(this.fishMenuEl);
    fishInspector.bindFishMenuEvents(this);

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
    this.baseAlertBar = new BaseAlertBar({
      onFocus: (t, color) => this.cb.onFocusAlert?.(t.x, t.z, color),
      onRelease: () => this.cb.onReleaseAlertFocus?.(),
      onAction: (action) => this.runAlertAction(action),
      playClick: () => {
        this.audio.unlock();
        this.audio.playUiClick();
      }
    });
    this.hudWrap.append(this.baseAlertBar.el);
    this.offscreen = new OffscreenIndicators();
    this.quickChat = new QuickChatUi({
      send: (phraseId) => {
        this.audio.unlock();
        this.audio.playChatPop(true);
        this.cb.onSend({ type: 'QUICK_CHAT', protocolVersion: PROTOCOL_VERSION, phraseId });
      },
      playClick: () => {
        this.audio.unlock();
        this.audio.playUiClick();
      },
      playPop: () => this.audio.playChatPop(false)
    });
    this.netPill = new NetStatusPill();
    // Bubbles + arrows sit under the panels; the chat wheel and the pill above them.
    this.hudWrap.prepend(this.offscreen.el, this.quickChat.bubblesEl);
    this.hudWrap.append(this.quickChat.buttonEl);
    // Body level: the ship HP labels are a body-level fixed layer that would paint over
    // anything inside the HUD wrapper.
    document.body.append(this.quickChat.popoverEl, this.netPill.el);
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
    this.captiveBadgeEl = this.controlsEl.querySelector('#captive-badge')!;
    this.boatLoadPanelEl = this.topHudEl.querySelector('#boat-load-panel')!;
    this.boatTierTitleEl = this.topHudEl.querySelector('#boat-tier-title')!;
    this.boatLoadTextEl = this.topHudEl.querySelector('#boat-load-text')!;
    this.boatLoadSpeedEl = this.topHudEl.querySelector('#boat-load-speed')!;
    this.draftFillEl = this.topHudEl.querySelector('#draft-fill')!;
    this.draftMarkerEl = this.topHudEl.querySelector('#draft-marker')!;
    this.jettisonBtn = this.topHudEl.querySelector('#btn-jettison')!;
    this.evacBtn = this.topHudEl.querySelector('#btn-evac')!;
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
    this.npcQuestPanelEl = this.topHudEl.querySelector('#npc-quest-panel')!;
    this.npcQuestHeadEl = this.topHudEl.querySelector('#npc-quest-head')!;
    this.npcQuestTitleEl = this.topHudEl.querySelector('#npc-quest-title')!;
    this.npcQuestBadgeEl = this.topHudEl.querySelector('#npc-quest-badge')!;
    this.npcQuestCaretEl = this.topHudEl.querySelector('#npc-quest-caret')!;
    this.npcQuestListEl = this.topHudEl.querySelector('#npc-quest-list')!;
    this.radarEl = this.topHudEl.querySelector('#sea-radar')!;
    this.radarCanvas = this.topHudEl.querySelector('#sea-radar-canvas')!;
    this.radarFootEl = this.topHudEl.querySelector('#sea-radar-foot')!;
    this.seaRadar = new SeaRadar(this.radarCanvas);
    this.repairAllBtn = this.controlsEl.querySelector('#btn-repair-all')!;
    this.collectAllLabelEl = this.controlsEl.querySelector('#collect-all-label')!;
    this.buildPlacementTitleEl = this.topHudEl.querySelector('#build-placement-title')!;
    this.buildPlacementCostEl = this.topHudEl.querySelector('#build-placement-cost')!;
    this.buildPlacementUtilityEl = this.topHudEl.querySelector('#build-placement-utility')!;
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

  public highlightSelectedSlot(): void {
    lobbyView.highlightSelectedSlot(this);
  }

  private bindStaticEvents(): void {
    lobbyView.bindLobbyEvents(this);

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
    this.evacBtn?.addEventListener('click', () => {
      if (!this.latestSnap || this.latestSnap.mode !== 'SEA_RAID') return;
      this.audio.unlock();
      this.audio.playAlert();
      this.evacModalEl.style.display = 'flex';
    });
    this.evacModalEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      if (target.closest('#btn-evac-confirm')) {
        this.evacModalEl.style.display = 'none';
        this.cb.onSend({
          type: 'RAID_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'EMERGENCY_EVAC'
        });
      } else if (target.closest('#btn-evac-cancel')) {
        this.evacModalEl.style.display = 'none';
      }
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
    this.npcQuestHeadEl?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.npcQuestExpanded = !this.npcQuestExpanded;
      this.lastNpcQuestSig = '';
    });
    this.npcQuestListEl?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act="npc-quest-claim"]');
      if (!btn || btn.disabled) return;
      const npcId = btn.dataset.npc as NpcId | undefined;
      if (!npcId || !NPC_QUESTLINES[npcId]) return;
      this.audio.unlock();
      this.audio.playUiClick();
      this.cb.onSend({
        type: 'NPC_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        eventId: npcQuestEventId(npcId),
        optionId: 'claim'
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

    this.repairAllBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playBuild();
      // One authoritative message repairs every affordable tile and wall (no packet storm).
      this.cb.onSend({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'REPAIR_ALL',
        gx: 0,
        gz: 0
      });
    });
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

    mobileControls.bindMobileControls(this);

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
      } else if (act === 'feed-all') {
        this.audio.playEatDrink();
        this.cb.onSend({
          type: 'CAPTIVE_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'FEED_ALL'
        });
      } else if (act === 'soothe-all') {
        this.audio.playPingAlert();
        this.cb.onSend({
          type: 'CAPTIVE_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'SOOTHE_ALL'
        });
      } else if (act === 'feed-selected') {
        for (const uid of this.selectedCaptives) {
          this.cb.onSend({
            type: 'CAPTIVE_ACTION',
            protocolVersion: PROTOCOL_VERSION,
            action: 'FEED',
            captiveUid: uid
          });
        }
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
      } else if (act === 'release-standby') {
        this.audio.playBuild();
        this.cb.onSend({
          type: 'CAPTIVE_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'RELEASE_STANDBY',
          captiveUid: btn.dataset.uid ?? ''
        });
      } else if (act === 'toggle-auto-dispatch') {
        this.audio.playUiClick();
        this.cb.onSend({
          type: 'CAPTIVE_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'SET_AUTO_DISPATCH',
          enabled: !(this.latestSnap?.shelter.autoDispatch !== false)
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
      } else if (act === 'upgrade-walls-batch') {
        const kind = btn.dataset.kind as WallKind;
        const level = Number(btn.dataset.level) === 2 ? 2 : 1;
        this.audio.playBuild();
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'UPGRADE_WALLS_BATCH',
          gx: 0,
          gz: 0,
          wallKind: kind,
          fromLevel: level
        });
      } else if (act === 'reinforce-tiles-batch') {
        const level = Number(btn.dataset.level) === 2 ? 2 : 1;
        this.audio.playBuild();
        this.cb.onSend({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'REINFORCE_TILES_BATCH',
          gx: 0,
          gz: 0,
          fromLevel: level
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
          lampVariety: kind === 'jellyfish_lamp' ? this.lampVariety : undefined,
          builderUid: this.buildWorkerUid ?? undefined
        });
        this.quickBuildAnchor = null;
        this.activeDrawer = 'none';
        this.drawerEl.style.display = 'none';
      } else if (act === 'select-lamp') {
        if (!isOpenLampVariety(btn.dataset.lamp)) return;
        this.lampVariety = btn.dataset.lamp;
        this.audio.playUiClick();
        this.lastDrawerSig = '';
        if (this.latestSnap) this.renderDrawer(this.latestSnap);
      } else if (act === 'set-lamp') {
        if (!isOpenLampVariety(btn.dataset.lamp) || btn.getAttribute('aria-pressed') === 'true') return;
        this.sendLamp(btn.dataset.uid ?? '', btn.dataset.lamp);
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
        this.resultModalEl.style.display = 'none';
        // Do NOT send RESPAWN_SHELTER here: the server has already moved the player back to
        // the shelter, and re-sending it used to reset a successful extraction's HP to 80.
      }
    });
  }

  public syncDemolishUi(): void {
    buildingInspector.syncDemolishUi(this);
  }

  public setWireMode(active: boolean): void {
    buildingInspector.setWireMode(this, active);
  }

  public setWireSource(uid: string | null, label?: string): void {
    buildingInspector.setWireSource(this, uid, label);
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

  /** Status line on the lobby screen (toasts are part of the in-game HUD and hidden there). */
  public showLobbyMessage(text: string | null, level: 'info' | 'warn' | 'danger' = 'danger'): void {
    lobbyView.showLobbyMessage(this, text, level);
  }

  /** Returns to the title/lobby screen while keeping the local save (used by pause menu). */
  public returnToLobby(): void {
    this.quickChat.clear();
    this.offscreen.clear();
    this.netPill.reset();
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
    lobbyView.refreshLobbySaveSummary(this);
  }

  /** Disables every canvas-dependent action when WebGL failed to initialise (P0-4). */
  public setRenderFailureMode(failed: boolean): void {
    lobbyView.setRenderFailureMode(this, failed);
  }

  public isOverlayOpen(): boolean {
    return (
      this.paused ||
      this.pauseVisible ||
      this.helpVisible ||
      this.resultModalEl.style.display !== 'none' ||
      this.evacModalEl.style.display !== 'none'
    );
  }

  /** NPC questline panel: one row per unfinished questline; claimable steps light up. */
  private syncNpcQuestPanel(snap: AuthoritativeWorldSnapshot, npcEventVisible: boolean): void {
    const rows =
      snap.mode !== 'SEA_RAID' &&
      snap.shelter.tutorial?.completed &&
      !this.isDrawerOpen() &&
      !this.isOverlayOpen()
        ? openNpcQuests(snap.shelter)
        : [];
    if (rows.length === 0) {
      this.npcQuestPanelEl.style.display = 'none';
      this.lastNpcQuestSig = '';
      this.lastNpcQuestClaimable = 0;
      return;
    }
    this.npcQuestPanelEl.style.display = 'block';
    if (npcEventVisible && window.innerWidth > 540) {
      const topKey = `${this.lastNpcEventId ?? ''}|${window.innerWidth}`;
      if (topKey !== this.lastNpcEventTopKey) {
        this.lastNpcEventTopKey = topKey;
        const bottom = this.npcEventPanelEl.getBoundingClientRect().bottom;
        this.npcQuestPanelEl.style.top = `${Math.round(bottom + 8)}px`;
      }
    } else if (this.lastNpcEventTopKey !== '') {
      this.lastNpcEventTopKey = '';
      this.npcQuestPanelEl.style.top = '';
    }
    const claimable = rows.filter((r) => r.affordable).length;
    if (claimable > this.lastNpcQuestClaimable) this.npcQuestExpanded = true;
    this.lastNpcQuestClaimable = claimable;
    const total = NPC_QUEST_ORDER.reduce((n, id) => n + NPC_QUESTLINES[id].length, 0);
    const done = NPC_QUEST_ORDER.reduce((n, id) => n + npcQuestStepIndex(snap.shelter, id), 0);
    const sig = `${this.npcQuestExpanded ? 1 : 0}|${rows
      .map((r) => `${r.npc}:${r.stepIndex}:${r.affordable ? 1 : 0}`)
      .join(',')}`;
    if (sig === this.lastNpcQuestSig) return;
    this.lastNpcQuestSig = sig;
    this.npcQuestTitleEl.textContent = `📜 委托 ${done}/${total}`;
    this.npcQuestBadgeEl.style.display = claimable > 0 ? 'inline-block' : 'none';
    this.npcQuestBadgeEl.textContent = `可交付 ${claimable}`;
    this.npcQuestCaretEl.textContent = this.npcQuestExpanded ? '▾' : '▸';
    this.npcQuestListEl.style.display = this.npcQuestExpanded ? 'flex' : 'none';
    this.npcQuestListEl.innerHTML = rows
      .map((r) => {
        const def = NPC_DEFS[r.npc];
        const cost = (r.step.cost ?? [])
          .map((c) => `${ITEMS[c.itemId].name}×${c.qty}`)
          .join(' + ');
        const need = r.step.needsBuilding;
        const building = need
          ? `建成${BUILDINGS[need.kind].name}${need.level && need.level > 1 ? ` Lv.${need.level}` : ''}`
          : '';
        const req = [cost, building].filter(Boolean).join(' + ');
        const reward = [
          ...(r.step.rewardItems ?? []).map((i) => `${ITEMS[i.itemId].name}×${i.qty}`),
          `${r.step.rewardXp} XP`
        ].join(' + ');
        return `<div class="npc-quest-row${r.affordable ? ' ready' : ''}">
          <span class="npc-quest-icon">${def.icon}</span>
          <div class="npc-quest-main">
            <b>${def.name} · 第 ${r.stepIndex + 1}/${r.total} 步「${r.step.title}」</b>
            <span>${r.step.text}</span>
            <span class="npc-quest-req">需要：${req} → 奖励：${reward}</span>
          </div>
          <button type="button" class="btn btn-xs${r.affordable ? ' btn-ok' : ''}" data-act="npc-quest-claim" data-npc="${r.npc}" data-testid="btn-npc-quest-claim"${r.affordable ? '' : ' disabled'}>交付</button>
        </div>`;
      })
      .join('');
  }

  /** True while any bottom drawer (bag/build/craft/captives) is open. */
  public isDrawerOpen(): boolean {
    return this.activeDrawer !== 'none';
  }

  /** On a phone an open drawer hides the raft; on a wide screen the raft stays in view beside it. */
  public isDrawerCoveringRaft(): boolean {
    return this.isDrawerOpen() && this.drawerEl.offsetWidth > window.innerWidth * 0.6;
  }

  public openHelp(): void {
    this.helpVisible = true;
    this.helpEl.style.display = 'flex';
  }

  public closeHelp(): void {
    this.helpVisible = false;
    this.helpEl.style.display = 'none';
  }

  /** Clears every persistent input so focus loss / pause can never leave a sticky key. */
  public resetInputs(): void {
    mobileControls.resetInputs(this);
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
    this.evacModalEl.style.display = 'none';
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

    const report = buildRaidReport({
      outcome: summary.outcome,
      emergency: summary.emergency,
      bankedValue: summary.totalValue,
      lostValue: summary.lostValue ?? 0,
      piratesKilled: summary.kills?.pirates ?? 0,
      sharksKilled: summary.kills?.sharks ?? 0,
      salvageQty: summary.salvageQty ?? 0,
      bountyCount: summary.bountyRewards?.length ?? 0,
      durationSec: summary.durationSec
    });
    const rating = summary.rating ?? report.rating;
    const netValue = summary.netValue ?? report.netValue;
    const score = summary.score ?? report.score;
    const killTotal = (summary.kills?.pirates ?? 0) + (summary.kills?.sharks ?? 0);
    const salvageQty = summary.salvageQty ?? 0;
    const highlights = summary.highlights ?? report.highlights;

    this.resultModalEl.innerHTML = `
      <div class="panel comic-panel modal-card interactive">
        <h2 style="margin:0 0 6px;color:${isOk ? '#4ade80' : '#f87171'}">
          ${
            isOk
              ? summary.emergency
                ? '🚨 紧急撤离成功'
                : bankedQty > 0
                  ? '⚓ 成功撤离回归！'
                  : '⚓ 安全返航（未带回物资）'
              : '💀 海上失事撤回'
          }
        </h2>
        <p class="subtitle">${summary.reason} · 历时 ${Math.round(summary.durationSec)}s</p>
        <div class="raid-report">
          <div class="raid-report-grade grade-${rating}">${rating}</div>
          <div class="raid-report-stats">
            <div><span>净收益</span><b class="${netValue >= 0 ? 'pos' : 'neg'}">${netValue >= 0 ? '+' : ''}${netValue}</b></div>
            <div><span>击杀</span><b>${killTotal}</b></div>
            <div><span>打捞</span><b>${salvageQty}</b></div>
            <div><span>评分</span><b>${score}</b></div>
          </div>
        </div>
        ${
          highlights.length > 0
            ? `<div class="raid-report-highlights">${highlights
                .map((h) => `<span class="raid-report-chip">${h}</span>`)
                .join('')}</div>`
            : ''
        }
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

  /** Live render-resolution readout for the lobby, refreshed at most once per second. */
  private refreshQualityDiagnostics(): void {
    lobbyView.refreshQualityDiagnostics(this);
  }

  public update(snap: AuthoritativeWorldSnapshot | null): void {
    this.latestSnap = snap;
    if (snap && snap.mode !== 'SEA_RAID' && this.hookArmed) this.setHookArmed(false);
    if (this.inLobby || !snap) {
      this.lastRenderedSnap = null;
      this.baseAlertBar.hide();
      this.quickChat.syncSnapshot(null);
      this.offscreen.clear();
      this.lobbyEl.style.display = 'flex';
      this.hudWrap.style.display = 'none';
      this.refreshQualityDiagnostics();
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

    const inRaid = snap.mode === 'SEA_RAID' && snap.raid !== null;
    const v = snap.selfVitals;
    hudTopBar.syncTopBar(this, snap);

    if (inRaid && snap.raid) {
      this.timerBadgeEl.style.display = 'inline-flex';
      this.timerBadgeEl.textContent = `${Math.ceil(snap.raid.timeRemainingSec)}s`;
      this.prepEl.style.display = 'none';

      // Mini radar: 20 Hz is plenty for bearings, and it keeps the canvas fill off the hot path.
      const radarNow = performance.now();
      if (radarNow - this.lastRadarDrawMs >= 45) {
        this.lastRadarDrawMs = radarNow;
        const frame = buildRadarFrame(snap);
        if (frame) {
          this.radarEl.style.display = 'flex';
          this.seaRadar?.draw(frame, radarNow);
          const foot = frame.radarOwned
            ? '📡 锅盖雷达 · 海盗可见'
            : frame.fog > 0.5
              ? '⛆ 海雾 · 未建锅盖雷达'
              : '未建锅盖雷达 · 仅标点/信标';
          if (this.radarFootEl.textContent !== foot) this.radarFootEl.textContent = foot;
        }
      }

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
              return `🚤 小船 ${hudTopBar.compassArrow(bdx, bdz)} ${bd}m(靠近登船) · `;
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
          ? ` · 🎁 ${hudTopBar.compassArrow(nearestLoot.x - snap.selfPos.x, nearestLoot.z - snap.selfPos.z)} ${Math.round(nearestLootDist)}m`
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
            radarHint = ` · 📡 雷达 ${pirates.length}艘 ${hudTopBar.compassArrow(
              nearest.x - snap.selfPos.x,
              nearest.z - snap.selfPos.z
            )} ${Math.round(nearestDist)}m`;
          }
        } else if (snap.raid.fogIntensity > 0.5) {
          radarHint = ' · ⛆ 海雾锁视野（建锅盖雷达）';
        }
        this.compassTextEl.textContent =
          `${boatHint}🏠 ${hudTopBar.compassArrow(dx, dz)} ${dist}m${lootHint} · ${bandName}/${depthTxt} · 可打捞 ${salvageableCount}${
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
    } else {
      this.timerBadgeEl.style.display = 'none';
      this.o2Row.style.display = 'none';
      this.compassEl.style.display = 'none';
      this.boatLoadPanelEl.style.display = 'none';
      this.extractWrapEl.style.display = 'none';
      this.extractHintEl.style.display = 'none';
      this.returnHoldBtn.style.display = 'none';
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
    this.syncNpcQuestPanel(snap, this.npcEventPanelEl.style.display !== 'none');
    this.updateUpgradeTodo(snap);
    if (
      this.buildingMenuEl &&
      this.buildingMenuEl.style.display !== 'none' &&
      (snap.mode !== 'SHELTER' || !snap.shelter.buildings.some((b) => b.uid === this.buildingMenuEl.dataset.uid))
    ) {
      this.closeBuildingMenu();
    }
    fishInspector.syncFishMenu(this);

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

    if (!inRaid) this.radarEl.style.display = 'none';
    // Base anomaly strip (self-throttled to 4 Hz); the outage card holds the camera while the
    // player is re-wiring that consumer.
    this.baseAlertBar.setHold(this.wireMode && this.wireSourceUid !== null);
    this.baseAlertBar.update(snap);
    this.quickChat.syncSnapshot(snap);
    // One-click base maintenance estimate: throttled, the plan walks every tile and wall.
    const opsNow = performance.now();
    if (opsNow - this.lastOpsAtMs >= 400) {
      this.lastOpsAtMs = opsNow;
      this.syncBaseOps(snap);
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

  /**
   * Frame-rate world overlays: teammate edge arrows at sea and the quick-chat bubbles. Called by
   * the main loop after the 3D frame so the projections match what is on screen.
   */
  public syncWorldOverlays(ctx: {
    project: (x: number, y: number, z: number, out: NdcPoint) => void;
    playerPos: (playerId: string) => { x: number; y: number; z: number } | null;
    width: number;
    height: number;
    dt: number;
  }): void {
    this.netPill.update();
    const snap = this.latestSnap;
    if (this.inLobby || !snap) return;
    this.offscreen.update({
      snap,
      project: ctx.project,
      playerPos: ctx.playerPos,
      width: ctx.width,
      height: ctx.height,
      dt: ctx.dt,
      topClearance: this.measureTopClearance
    });
    this.quickChat.syncOverlay({
      snap,
      project: ctx.project,
      speakerPos: (playerId) => {
        const p = ctx.playerPos(playerId);
        if (p) return { x: p.x, y: Math.max(p.y, 0) + 2.45, z: p.z };
        const m = snap.members.find((it) => it.playerId === playerId);
        if (m && snap.mode === 'SHELTER' && m.mode === 'SHELTER') return { x: m.shelterX, y: 2.6, z: m.shelterZ };
        return null;
      },
      width: ctx.width,
      height: ctx.height
    });
  }

  /**
   * Bottom of the contiguous run of wide panels at the top of the screen (vitals, compass,
   * boat load…). Narrow side widgets such as the radar do not count.
   */
  private readonly measureTopClearance = (): number => {
    const w = window.innerWidth;
    const rects: DOMRect[] = [];
    for (const el of Array.from(this.topHudEl.children) as HTMLElement[]) {
      if (el.offsetParent === null) continue;
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.width >= w * 0.55) rects.push(r);
    }
    rects.sort((a, b) => a.top - b.top);
    let bottom = 0;
    for (const r of rects) {
      if (r.top > bottom + 16) break;
      bottom = Math.max(bottom, r.bottom);
    }
    return bottom;
  };

  /** Multiplayer connection health for the reconnect pill. */
  public setNetStatus(status: TransportStatus): void {
    this.netPill.setStatus(status);
  }

  /** T / 1–8 / Esc for the quick-chat wheel. Returns true when the key was consumed. */
  public handleQuickChatKey(code: string, key: string): boolean {
    if (this.inLobby || this.isOverlayOpen()) return false;
    return this.quickChat.handleKey(code, key);
  }

  /** Water/power reach summary for the hovered placement cell ('' hides the line). */
  public setPlacementUtilityHint(text: string): void {
    if (text === this.lastUtilityHint) return;
    this.lastUtilityHint = text;
    this.buildPlacementUtilityEl.textContent = text;
    this.buildPlacementUtilityEl.style.display = text ? '' : 'none';
  }

  /** Closes the alert focus card (Esc / movement). Returns whether one was open. */
  public closeAlertFocus(): boolean {
    return this.baseAlertBar.close();
  }

  private runAlertAction(action: BaseAlertAction): void {
    this.audio.unlock();
    if (action.kind === 'extinguish') {
      this.audio.playBuild();
      this.cb.onSend({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'EXTINGUISH_FIRE',
        gx: 0,
        gz: 0,
        uid: action.uid
      });
    } else if (action.kind === 'repair-tile') {
      this.audio.playBuild();
      this.cb.onSend({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'REPAIR_TILE',
        gx: action.gx,
        gz: action.gz
      });
    } else if (action.kind === 'repair-wall') {
      this.audio.playBuild();
      this.cb.onSend({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'REPAIR_WALL',
        gx: 0,
        gz: 0,
        uid: action.uid
      });
    } else if (action.kind === 'rewire') {
      this.audio.playUiClick();
      // The cut-off consumer becomes the first endpoint; the next tap on a live generator
      // re-links it. The card stays up (and holds the camera) until the outage clears.
      this.setWireMode(true);
      this.setWireSource(action.uid, action.label);
    } else if (action.kind === 'maintain') {
      this.audio.playUiClick();
      this.baseAlertBar.close();
      if (this.activeDrawer !== 'captives') {
        (this.controlsEl.querySelector('#btn-tab-captives') as HTMLButtonElement | null)?.click();
      }
    }
  }

  /** One-click repair estimate and ready-output count for the shelter action buttons (P3-8). */
  private syncBaseOps(snap: AuthoritativeWorldSnapshot): void {
    hudTopBar.syncBaseOps(this, snap);
  }

  public syncToasts(): void {
    hudTopBar.syncToasts(this);
  }

  /** Right-click facility panel: inspect stats, upgrade or demolish in place. */
  /** Free change of variety; the server answers with the same notice for every panel. */
  public sendLamp(uid: string, lampVariety: LampVariety): void {
    this.audio.playUiClick();
    this.cb.onSend({
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'SET_LAMP',
      gx: 0,
      gz: 0,
      uid,
      lampVariety
    });
  }

  public openBuildingMenu(uid: string, screenX: number, screenY: number): void {
    this.closeFishMenu();
    buildingInspector.openBuildingMenu(this, uid, screenX, screenY);
  }

  /** Right-click fish panel: live health, role and what the fish is doing right now. */
  public openFishMenu(uid: string, screenX: number, screenY: number): void {
    fishInspector.openFishMenu(this, uid, screenX, screenY);
  }

  /** Right-clicked empty deck: open the construction catalogue on the development tab. */
  public openBuildFromDeck(gx: number, gz: number): void {
    buildingInspector.openBuildFromDeck(this, gx, gz);
  }

  public closeBuildingMenu(): boolean {
    return buildingInspector.closeBuildingMenu(this);
  }

  public closeFishMenu(): boolean {
    return fishInspector.closeFishMenu(this);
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
      const nextLv = nextBuildingLevel(b.kind, b.level);
      if (!nextLv) continue;
      const def = BUILDINGS[b.kind];
      const costs = def.levels[nextLv].upgradeCosts;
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
    buildingInspector.cancelBuildPlacement(this);
  }

  public getBuildWorkerUid(): string | null {
    return buildingInspector.getBuildWorkerUid(this);
  }

  /** Starts selectable deck expansion: highlight valid water cells instead of auto-picking one. */
  public startDeckPlacement(): void {
    buildingInspector.startDeckPlacement(this);
  }

  public syncBuildPlacementBar(): void {
    buildingInspector.syncBuildPlacementBar(this);
  }

  public syncBuildPlacementBarInner(): void {
    buildingInspector.syncBuildPlacementBarInner(this);
  }

  public renderDrawer(snap: AuthoritativeWorldSnapshot): void {
    if (this.activeDrawer === 'none') {
      this.drawerEl.style.display = 'none';
      return;
    }
    this.drawerEl.classList.toggle('drawer-captives', this.activeDrawer === 'captives');

    if (this.drawerInteracting) return;
    const sig = JSON.stringify({
      d: this.activeDrawer,
      cat: this.buildCategory,
      mode: snap.mode,
      b: snap.selfInventory.backpack,
      p: snap.selfInventory.securePod,
      st: snap.shelter.storage,
      tiles: snap.shelter.tiles.reduce((n, t) => n + t.tier * 1000 + 1, 0),
      bld: snap.shelter.buildings.map(
        (x) => `${x.uid}:${x.level}:${x.readyQty}:${x.runState ?? ''}:${x.lampVariety ?? ''}:${x.repairTargets?.join() ?? ''}:${x.gx},${x.gz}:${(x.constructionSec ?? 0) > 0 ? 1 : 0}`
      ),
      // Coral grows all the time: only redraw the list for a step one can read.
      walls: (snap.shelter.walls ?? []).map(
        (x) => `${x.uid}:${x.level}:${x.broken ? 'x' : ''}${isLivingWall(x.kind) ? Math.floor((x.hp / x.maxHp) * 20) : Math.round(x.hp)}`
      ),
      captives: (snap.shelter.captives ?? []).map(
        (c) => `${c.uid}:${Math.round(c.morale)}:${Math.round(c.hunger)}:${c.workKind ?? ''}:${c.assignmentUid ?? ''}`
      ),
      power: `${Math.round(snap.shelter.power?.charge ?? 0)}:${
        snap.shelter.power?.overload ? 1 : 0
      }:${snap.shelter.power?.fires.length ?? 0}`,
      gear: snap.selfGear,
      unlock: snap.unlockedHookLv2,
      sel: this.selectedBuildKind,
      lamp: this.lampVariety
    });
    if (sig === this.lastDrawerSig) return;
    this.lastDrawerSig = sig;
    this.drawerEl.style.display = 'block';

    const ctx: DrawerRenderContext = {
      buildCategory: this.buildCategory,
      quickBuildAnchor: this.quickBuildAnchor,
      selectedCaptives: this.selectedCaptives,
      lampVariety: this.lampVariety
    };
    const html =
      this.activeDrawer === 'bag'
        ? renderBagDrawer(snap, ctx)
        : this.activeDrawer === 'build'
          ? renderBuildDrawer(snap, ctx)
          : this.activeDrawer === 'captives'
            ? renderCaptivesDrawer(snap, ctx)
            : renderWorkshopDrawer(snap, ctx);
    // Per-row patch instead of a full innerHTML reset: keeps the scroll position and never
    // swaps a button out between pointerdown and click.
    patchDrawerHtml(this.drawerEl, html);
  }
}
