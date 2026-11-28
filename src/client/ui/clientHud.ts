import { BUILDING_ORDER, BUILDINGS, RAFT_GRID_CONFIG } from '../../shared/config/buildings.ts';
import { CRAFT_RECIPES, GEAR_REPAIR_COST, GEAR_UPGRADE_RECIPES, ITEMS } from '../../shared/config/items.ts';
import { evaluateDistanceLootBand, LOOT_BANDS } from '../../shared/config/lootTables.ts';
import { TUTORIAL_STEPS } from '../../shared/config/tutorial.ts';
import { TIME_CONFIG } from '../../shared/config/timeAndSurvival.ts';
import type { ClientMessage } from '../../shared/protocol/messages.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol/messages.ts';
import { calcStacksValue, calcStacksWeightKg, countItemInStacks } from '../../shared/sim/inventory.ts';
import { isAdjacentToRaft, isEdgeWaterTile } from '../../shared/sim/shelterSim.ts';
import type {
  AuthoritativeWorldSnapshot,
  AvatarStyleId,
  BuildingKind,
  ItemId,
  RaidResultSummary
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
  TUB_BOAT_ICON_URL,
  WEAPON_ICON_URLS
} from './comicIcons.ts';

export type DrawerKind = 'none' | 'bag' | 'build' | 'craft';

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
  onFireHookAction: () => void;
  onFireWeaponAction: () => void;
  onSelectBuildKind: (kind: BuildingKind | null) => void;
  onDisconnect: () => void;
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
  public selectedBuildKind: BuildingKind | null = null;
  public demolishMode = false;
  public selectedRaftCoord: { gx: number; gz: number } | null = null;

  private activeDrawer: DrawerKind = 'none';
  private inLobby = true;
  private chosenAvatar: AvatarStyleId = 'orange_diver';
  private chosenSlot = '1';
  private wsUrlDefault = 'ws://127.0.0.1:8787';
  private lastDrawerSig = '';
  private lastResSig = '';
  private lastWeaponLv = 0;
  private latestSnap: AuthoritativeWorldSnapshot | null = null;
  private pendingResult: RaidResultSummary | null = null;
  private toasts: Array<{ text: string; level: string; expiresAt: number }> = [];

  private lobbyEl!: HTMLElement;
  private hudWrap!: HTMLElement;
  private topHudEl!: HTMLElement;
  private resStripEl!: HTMLElement;
  private noticeEl!: HTMLElement;
  private stormBannerEl!: HTMLElement;
  private demolishBannerEl!: HTMLElement;
  private tutorialEl!: HTMLElement;
  private drawerEl!: HTMLElement;
  private controlsEl!: HTMLElement;
  private resultModalEl!: HTMLElement;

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
  private statusChipEl!: HTMLElement;
  private timerBadgeEl!: HTMLElement;
  private compassEl!: HTMLElement;
  private extractWrapEl!: HTMLElement;
  private extractFillEl!: HTMLElement;
  private joyKnob!: HTMLElement;
  private raidControlGroup!: HTMLElement;
  private shelterControlGroup!: HTMLElement;
  private weaponBtnImg!: HTMLImageElement;
  private lastModeRendered = '';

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

        <div class="lobby-actions">
          <button type="button" id="btn-play-solo" class="btn btn-warm btn-lg">
            <img src="${TUB_BOAT_ICON_URL}" alt="出海" width="28" height="28" class="comic-sprite-icon" />
            单人出海（本地权威存档）
          </button>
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
          <span id="hud-room-chip" class="chip chip-gold">房间: SOLO01</span>
          <span id="hud-timer-badge" class="timer-plaque" style="display:none">480s</span>
          <div class="header-mini-btns">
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
            <span class="vbar-lbl">${HUD_SVGS.o2} <span>氧气 <b id="o2-text">100</b></span></span>
            <div class="bar-track"><div id="o2-fill" class="bar-fill bar-o2"></div></div>
          </div>
        </div>
      </div>
      <div class="panel comic-panel compass-panel interactive" id="compass-panel" style="display:none">
        <div id="hud-compass-text" class="compass-line">回归点 ↑北 0m</div>
        <div class="extract-wrap" id="extract-wrap" style="display:none">
          <div class="extract-lbl">正在安全撤离...</div>
          <div class="bar-track"><div id="extract-fill" class="bar-fill bar-ok"></div></div>
        </div>
      </div>
    `;

    this.stormBannerEl = document.createElement('div');
    this.stormBannerEl.className = 'storm-banner';
    this.stormBannerEl.style.display = 'none';

    this.demolishBannerEl = document.createElement('div');
    this.demolishBannerEl.className = 'storm-banner demolish-banner';
    this.demolishBannerEl.style.display = 'none';
    this.demolishBannerEl.textContent = '🧹 拆除模式已开启：直接点击甲板上画红圈的设施即可拆除（100%返还建造/升级材料）';

    this.tutorialEl = document.createElement('div');
    this.tutorialEl.className = 'panel comic-panel tutorial-pill interactive';
    this.tutorialEl.style.display = 'none';

    this.noticeEl = document.createElement('div');
    this.noticeEl.className = 'notice-stack';

    this.drawerEl = document.createElement('div');
    this.drawerEl.className = 'panel comic-panel drawer-panel interactive';
    this.drawerEl.style.display = 'none';

    this.controlsEl = document.createElement('div');
    this.controlsEl.className = 'controls-bottom';
    this.controlsEl.innerHTML = `
      <div class="drawer-tabs interactive">
        <button type="button" id="btn-tab-bag" class="btn btn-sm comic-tab">${HUD_SVGS.backpack} 背包/仓库</button>
        <button type="button" id="btn-tab-build" class="btn btn-sm comic-tab">${HUD_SVGS.hammer} 扩建/建造</button>
        <button type="button" id="btn-demolish-mode" class="btn btn-sm btn-danger">🧹 拆除设施</button>
        <button type="button" id="btn-tab-craft" class="btn btn-sm comic-tab">${HUD_SVGS.wrench} 整备升级</button>
      </div>
      <div class="thumb-row">
        <div class="joy-wrap interactive">
          <div id="touch-joystick" class="joy-base">
            <div class="joy-tension-arc"></div>
            <div id="touch-joy-knob" class="joy-knob"></div>
          </div>
          <button type="button" id="btn-sprint" class="btn btn-sm rope-pill">疾跑</button>
        </div>

        <div id="shelter-actions" class="action-cluster interactive">
          <button type="button" id="btn-quick-drink" class="btn porthole-btn">
            ${HUD_SVGS.thirst}<span>喝水</span>
          </button>
          <button type="button" id="btn-quick-eat" class="btn porthole-btn">
            ${HUD_SVGS.hunger}<span>进食</span>
          </button>
          <button type="button" id="btn-collect-all" class="btn btn-ok porthole-btn">
            ${HUD_SVGS.pickup}<span>收取</span>
          </button>
          <button type="button" id="btn-start-raid" class="btn btn-warm porthole-btn action-primary">
            <img src="${TUB_BOAT_ICON_URL}" alt="出海" width="32" height="32" draggable="false" class="comic-sprite-icon" />
            <span>出海搜打撤</span>
          </button>
        </div>

        <div id="raid-actions" class="action-cluster interactive" style="display:none">
          <button type="button" id="btn-dive-down" class="btn porthole-btn">
            ${HUD_SVGS.dive}<span>下潜</span>
          </button>
          <button type="button" id="btn-dive-up" class="btn porthole-btn">
            ${HUD_SVGS.surface}<span>上浮</span>
          </button>
          <button type="button" id="btn-pickup" class="btn btn-ok porthole-btn">
            ${HUD_SVGS.pickup}<span>拾取</span>
          </button>
          <button type="button" id="btn-fire-weapon" class="btn btn-danger porthole-btn">
            <img id="weapon-btn-img" src="${WEAPON_ICON_URLS[1]}" alt="武器" width="30" height="30" draggable="false" class="comic-sprite-icon" />
            <span>开火</span>
          </button>
          <button type="button" id="btn-fire-hook" class="btn btn-primary porthole-btn action-primary">
            <img src="${HOOK_SLING_ICON_URL}" alt="抛钩" width="32" height="32" draggable="false" class="comic-sprite-icon" />
            <span>抛钩打捞</span>
          </button>
        </div>
      </div>
    `;

    this.resultModalEl = document.createElement('div');
    this.resultModalEl.className = 'modal-backdrop';
    this.resultModalEl.style.display = 'none';

    this.hudWrap.append(
      this.topHudEl,
      this.drawerEl,
      this.controlsEl,
      this.resultModalEl
    );
    this.topHudEl.append(this.stormBannerEl, this.demolishBannerEl, this.tutorialEl, this.noticeEl);
    this.root.appendChild(this.hudWrap);

    this.resStripEl = this.topHudEl.querySelector('#hud-res-strip')!;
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
    this.statusChipEl = this.topHudEl.querySelector('#hud-room-chip')!;
    this.timerBadgeEl = this.topHudEl.querySelector('#hud-timer-badge')!;
    this.compassEl = this.topHudEl.querySelector('#compass-panel')!;
    this.extractWrapEl = this.topHudEl.querySelector('#extract-wrap')!;
    this.extractFillEl = this.topHudEl.querySelector('#extract-fill')!;
    this.joyKnob = this.controlsEl.querySelector('#touch-joy-knob')!;
    this.shelterControlGroup = this.controlsEl.querySelector('#shelter-actions')!;
    this.raidControlGroup = this.controlsEl.querySelector('#raid-actions')!;
    this.weaponBtnImg = this.controlsEl.querySelector('#weapon-btn-img')!;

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

    this.lobbyEl.querySelector('#btn-play-solo')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.inLobby = false;
      this.cb.onConnectSolo(readName(), this.chosenAvatar, this.chosenSlot);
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

    this.topHudEl.querySelector('#btn-mute-audio')?.addEventListener('click', () => {
      const muted = this.audio.toggleMute();
      const el = this.topHudEl.querySelector('#btn-mute-audio');
      if (el) el.textContent = muted ? '🔇' : '🔊';
    });

    this.topHudEl.querySelector('#btn-leave-lobby')?.addEventListener('click', () => {
      this.inLobby = true;
      this.activeDrawer = 'none';
      // Never keep a build/demolish selection alive across a world transition: it used to
      // survive into the next session and turn plain deck taps into accidental builds.
      this.selectedBuildKind = null;
      this.cb.onSelectBuildKind(null);
      this.demolishMode = false;
      this.demolishBannerEl.style.display = 'none';
      this.cb.onDisconnect();
      this.lobbyEl.style.display = 'flex';
      this.hudWrap.style.display = 'none';
    });

    const syncDemolishUi = () => {
      const btn = this.controlsEl.querySelector('#btn-demolish-mode');
      btn?.classList.toggle('btn-warm', this.demolishMode);
      btn?.classList.toggle('btn-danger', !this.demolishMode);
      this.demolishBannerEl.style.display =
        this.demolishMode && this.latestSnap?.mode === 'SHELTER' ? 'block' : 'none';
    };

    const toggleDrawer = (d: DrawerKind) => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.demolishMode = false;
      syncDemolishUi();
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
    this.controlsEl.querySelector('#btn-demolish-mode')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.demolishMode = !this.demolishMode;
      if (this.demolishMode) {
        this.activeDrawer = 'none';
        this.drawerEl.style.display = 'none';
        this.selectedBuildKind = null;
        this.cb.onSelectBuildKind(null);
      }
      syncDemolishUi();
    });

    const drinkFirstAvailable = () => {
      const snap = this.latestSnap;
      if (!snap) return;
      const inStorage = snap.mode === 'SHELTER';
      const src = inStorage ? snap.shelter.storage : snap.selfInventory.backpack;
      const item: ItemId = countItemInStacks(src, 'water_pouch') > 0 ? 'water_pouch' : 'sea_greens';
      this.cb.onSend({
        type: 'USE_CONSUMABLE',
        protocolVersion: PROTOCOL_VERSION,
        itemId: item,
        fromStorage: inStorage && countItemInStacks(snap.selfInventory.backpack, item) === 0
      });
      this.audio.playEatDrink();
    };

    const eatFirstAvailable = () => {
      const snap = this.latestSnap;
      if (!snap) return;
      const inStorage = snap.mode === 'SHELTER';
      const src = inStorage ? snap.shelter.storage : snap.selfInventory.backpack;
      const order: ItemId[] = ['salted_fish', 'dried_fish', 'sea_greens', 'raw_fish'];
      const found = order.find((id) => countItemInStacks(src, id) > 0) ?? 'dried_fish';
      this.cb.onSend({
        type: 'USE_CONSUMABLE',
        protocolVersion: PROTOCOL_VERSION,
        itemId: found,
        fromStorage: inStorage && countItemInStacks(snap.selfInventory.backpack, found) === 0
      });
      this.audio.playEatDrink();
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
      this.demolishBannerEl.style.display = 'none';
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

    this.controlsEl.querySelector('#btn-fire-hook')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playHookFire();
      this.cb.onFireHookAction();
    });

    this.controlsEl.querySelector('#btn-fire-weapon')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playHarpoonFire();
      this.cb.onFireWeaponAction();
    });

    this.controlsEl.querySelector('#btn-pickup')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playCollect();
      this.cb.onSend({ type: 'PICKUP_NEARBY', protocolVersion: PROTOCOL_VERSION });
    });

    const bindHoldDive = (selector: string, val: number) => {
      const btn = this.controlsEl.querySelector(selector);
      if (!btn) return;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.touchDive = val;
      });
      const stop = () => {
        if (this.touchDive === val) this.touchDive = 0;
      };
      btn.addEventListener('pointerup', stop);
      btn.addEventListener('pointercancel', stop);
      btn.addEventListener('pointerleave', stop);
    };
    bindHoldDive('#btn-dive-down', -1);
    bindHoldDive('#btn-dive-up', 1);

    this.controlsEl.querySelector('#btn-sprint')?.addEventListener('click', () => {
      this.touchSprint = !this.touchSprint;
      this.controlsEl.querySelector('#btn-sprint')?.classList.toggle('btn-warm', this.touchSprint);
    });

    const joyBase = this.controlsEl.querySelector('#touch-joystick') as HTMLElement | null;
    if (joyBase) {
      let activePid: number | null = null;
      const updateStick = (clientX: number, clientY: number) => {
        const r = joyBase.getBoundingClientRect();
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
        activePid = e.pointerId;
        joyBase.setPointerCapture(e.pointerId);
        updateStick(e.clientX, e.clientY);
      });
      joyBase.addEventListener('pointermove', (e) => {
        if (e.pointerId !== activePid) return;
        updateStick(e.clientX, e.clientY);
      });
      const resetStick = (e: PointerEvent) => {
        if (e.pointerId !== activePid) return;
        activePid = null;
        this.touchMoveX = 0;
        this.touchMoveZ = 0;
        this.joyKnob.style.transform = 'translate(0px, 0px)';
      };
      joyBase.addEventListener('pointerup', resetStick);
      joyBase.addEventListener('pointercancel', resetStick);
    }

    this.drawerEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      this.audio.playUiClick();

      if (act === 'close-drawer') {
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
      } else if (act === 'select-build-kind') {
        const kind = btn.dataset.kind as BuildingKind;
        this.selectedBuildKind = this.selectedBuildKind === kind ? null : kind;
        this.cb.onSelectBuildKind(this.selectedBuildKind);
        this.lastDrawerSig = '';
        if (this.latestSnap) this.renderDrawer(this.latestSnap);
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
      }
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

  public isBuildDrawerOpen(): boolean {
    return this.activeDrawer === 'build';
  }

  public pushToast(text: string, level = 'info'): void {
    this.toasts.push({ text, level, expiresAt: performance.now() + 3400 });
    if (this.toasts.length > 3) this.toasts.shift();
  }

  public showRaidResult(summary: RaidResultSummary): void {
    this.pendingResult = summary;
    const isOk = summary.outcome === 'EXTRACTED';
    if (isOk) this.audio.playExtractSuccess();
    else this.audio.playAlert();

    const fmtStacks = (list: typeof summary.extractedItems) =>
      list.length === 0
        ? '<span class="dim">无</span>'
        : list
            .map(
              (s) =>
                `<span class="inline-item-pill">${renderItemIconHtml(s.itemId, 20)}${ITEMS[s.itemId]?.name ?? s.itemId}×${s.qty}</span>`
            )
            .join(' ');

    this.resultModalEl.innerHTML = `
      <div class="panel comic-panel modal-card interactive">
        <h2 style="margin:0 0 6px;color:${isOk ? '#4ade80' : '#f87171'}">
          ${isOk ? '⚓ 成功撤离回归！' : '💀 海上失事撤回'}
        </h2>
        <p class="subtitle">${summary.reason} · 历时 ${Math.round(summary.durationSec)}s</p>
        <div class="summary-block">
          <div><b>带回入库物资（估值 ${summary.totalValue}）：</b>${fmtStacks(summary.extractedItems)}</div>
          <div><b>安全箱保底物资：</b>${fmtStacks(summary.securedItems)}</div>
          <div><b>海面遗落物资：</b>${fmtStacks(summary.lostItems)}</div>
          <div><b>装备耐久损耗：</b>-${summary.durabilityLost}</div>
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
    if (this.inLobby || !snap) {
      this.lobbyEl.style.display = 'flex';
      this.hudWrap.style.display = 'none';
      return;
    }

    this.lobbyEl.style.display = 'none';
    this.hudWrap.style.display = 'block';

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

    if (this.lastWeaponLv !== snap.selfGear.weaponLevel) {
      this.lastWeaponLv = snap.selfGear.weaponLevel;
      this.weaponBtnImg.src = WEAPON_ICON_URLS[snap.selfGear.weaponLevel];
    }

    const onlineCount = snap.members.filter((m) => m.online).length;
    this.statusChipEl.textContent = `房间 ${snap.roomCode} · ${onlineCount}人`;

    if (inRaid && snap.raid) {
      this.timerBadgeEl.style.display = 'inline-flex';
      this.timerBadgeEl.textContent = `${Math.ceil(snap.raid.timeRemainingSec)}s`;

      this.o2Row.style.display = '';
      this.o2Fill.style.width = `${Math.round((v.oxygen / Math.max(1, v.maxOxygen)) * 100)}%`;
      this.o2Text.textContent = `${Math.round(v.oxygen)}`;

      this.compassEl.style.display = '';
      const ownBeacon = snap.raid.beacons.find((b) => b.teamId === snap.youTeamId);
      const bandEv = evaluateDistanceLootBand(snap.selfPos.x, snap.selfPos.z, snap.raid.beacons);
      const bandName = LOOT_BANDS[bandEv.band].name;
      const depthTxt = snap.selfPos.y < -0.6 ? `水深 ${Math.abs(snap.selfPos.y).toFixed(1)}m` : '海面';
      const meSim = snap.raid.players.find((p) => p.playerId === snap.youPlayerId);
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
        (this.compassEl.querySelector('#hud-compass-text') as HTMLElement).textContent =
          `${boatHint}回归点 ${compassArrow(dx, dz)} ${dist}m · ${bandName} · ${depthTxt}`;
      }
      if (meSim && meSim.extractionProgressSec > 0.05) {
        this.extractWrapEl.style.display = '';
        this.extractFillEl.style.width = `${Math.min(
          100,
          Math.round((meSim.extractionProgressSec / TIME_CONFIG.extractionChannelSec) * 100)
        )}%`;
      } else {
        this.extractWrapEl.style.display = 'none';
      }
    } else {
      this.timerBadgeEl.style.display = 'none';
      this.o2Row.style.display = 'none';
      this.compassEl.style.display = 'none';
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

    if (this.lastModeRendered !== snap.mode) {
      this.lastModeRendered = snap.mode;
      // Any mode transition invalidates the build/demolish interaction state.
      this.selectedBuildKind = null;
      this.cb.onSelectBuildKind(null);
      this.demolishMode = false;
      this.demolishBannerEl.style.display = 'none';
      this.shelterControlGroup.style.display = inRaid ? 'none' : 'grid';
      this.raidControlGroup.style.display = inRaid ? 'grid' : 'none';
      const tabBuild = this.controlsEl.querySelector('#btn-tab-build') as HTMLElement | null;
      const tabDemolish = this.controlsEl.querySelector('#btn-demolish-mode') as HTMLElement | null;
      const tabCraft = this.controlsEl.querySelector('#btn-tab-craft') as HTMLElement | null;
      if (tabBuild) tabBuild.style.display = inRaid ? 'none' : '';
      if (tabDemolish) tabDemolish.style.display = inRaid ? 'none' : '';
      if (tabCraft) tabCraft.style.display = inRaid ? 'none' : '';
      if (inRaid) {
        this.demolishMode = false;
        this.demolishBannerEl.style.display = 'none';
      }
      if (inRaid && (this.activeDrawer === 'build' || this.activeDrawer === 'craft')) {
        this.activeDrawer = 'none';
        this.drawerEl.style.display = 'none';
      }
    }

    if (!snap.shelter.tutorialDone && snap.shelter.tutorialStep < TUTORIAL_STEPS.length) {
      const st = TUTORIAL_STEPS[snap.shelter.tutorialStep];
      const nextText = `${st.title}：${st.hint}`;
      if (this.tutorialEl.dataset.step !== String(st.step)) {
        this.tutorialEl.dataset.step = String(st.step);
        this.tutorialEl.innerHTML = `<span>${nextText}</span><button type="button" id="btn-skip-tutorial" class="btn btn-sm">跳过</button>`;
      }
      this.tutorialEl.style.display = 'flex';
    } else {
      this.tutorialEl.style.display = 'none';
    }

    const now = performance.now();
    this.toasts = this.toasts.filter((t) => t.expiresAt > now);
    this.noticeEl.innerHTML = this.toasts
      .map((t) => `<div class="toast toast-${t.level}">${t.text}</div>`)
      .join('');

    if (this.activeDrawer !== 'none') {
      this.renderDrawer(snap);
    }
  }

  private renderDrawer(snap: AuthoritativeWorldSnapshot): void {
    if (this.activeDrawer === 'none') {
      this.drawerEl.style.display = 'none';
      return;
    }

    const sig = JSON.stringify({
      d: this.activeDrawer,
      mode: snap.mode,
      b: snap.selfInventory.backpack,
      p: snap.selfInventory.securePod,
      st: snap.shelter.storage,
      tiles: snap.shelter.tiles.length,
      bld: snap.shelter.buildings.map((x) => `${x.uid}:${x.level}:${x.readyQty}`),
      gear: snap.selfGear,
      sel: this.selectedBuildKind
    });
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

      this.drawerEl.innerHTML = `
        <div class="drawer-head">
          <b>🎒 背包 (${bw}/${snap.selfInventory.maxWeightKg}kg) & 安全箱 (${snap.selfInventory.securePod.length}/${snap.selfGear.securePodSlots})</b>
          <button type="button" class="btn btn-sm" data-act="close-drawer">✕</button>
        </div>
        <div class="drawer-sec"><b>随身背包</b>${bpRows || '<div class="dim">空背包</div>'}</div>
        <div class="drawer-sec"><b>密封安全箱（死亡保底不掉）</b>${podRows || '<div class="dim">空</div>'}</div>
        <div class="drawer-sec"><b>庇护所团队仓库（总价值 ${calcStacksValue(snap.shelter.storage)}）</b>${storageRows || '<div class="dim">仓库为空</div>'}</div>
      `;
      return;
    }

    if (this.activeDrawer === 'build') {
      let nextExpand: { gx: number; gz: number } | null = null;
      let firstFreeBuild: { gx: number; gz: number } | null = null;
      let firstEdgeFree: { gx: number; gz: number } | null = null;
      for (let gx = RAFT_GRID_CONFIG.minCoord; gx <= RAFT_GRID_CONFIG.maxCoord; gx++) {
        for (let gz = RAFT_GRID_CONFIG.minCoord; gz <= RAFT_GRID_CONFIG.maxCoord; gz++) {
          if (!nextExpand && isAdjacentToRaft(snap.shelter, gx, gz)) {
            nextExpand = { gx, gz };
          }
          const hasTile = snap.shelter.tiles.some((t) => t.gx === gx && t.gz === gz);
          const occupied = snap.shelter.buildings.some((b) => b.gx === gx && b.gz === gz);
          if (hasTile && !occupied) {
            if (!firstFreeBuild) firstFreeBuild = { gx, gz };
            if (!firstEdgeFree && isEdgeWaterTile(snap.shelter, gx, gz)) {
              firstEdgeFree = { gx, gz };
            }
          }
        }
      }
      const damagedTile = snap.shelter.tiles.find((t) => t.hp < t.maxHp);
      const unreinforcedTile = snap.shelter.tiles.find((t) => t.tier === 1);

      const buildingCards = BUILDING_ORDER.map((kind) => {
        const def = BUILDINGS[kind];
        const slot = def.requiresEdgeWater ? firstEdgeFree : firstFreeBuild;
        const costTxt = def.buildCosts.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join(' ');
        return `<div class="drawer-row">
          <div class="row-item-title">
            ${renderBuildingIconHtml(kind, 1, 40)}
            <div>
              <b>${def.name}</b> ${def.requiresEdgeWater ? '<span class="chip">需临海</span>' : ''}
              <div class="dim">${costTxt}</div>
            </div>
          </div>
          <div class="row-btns">
            <button type="button" class="btn btn-sm ${this.selectedBuildKind === kind ? 'btn-warm' : ''}" data-act="select-build-kind" data-kind="${kind}">选位</button>
            ${slot ? `<button type="button" class="btn btn-sm btn-primary" data-act="place-quick" data-kind="${kind}" data-gx="${slot.gx}" data-gz="${slot.gz}">建造</button>` : ''}
          </div>
        </div>`;
      }).join('');

      const existingRows = snap.shelter.buildings
        .map((b) => {
          const def = BUILDINGS[b.kind];
          const nextLv = b.level < 3 ? ((b.level + 1) as 2 | 3) : null;
          const upCost = nextLv
            ? def.levels[nextLv].upgradeCosts.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join(' ')
            : '已满级';
          return `<div class="drawer-row">
            <div class="row-item-title">
              ${renderBuildingIconHtml(b.kind, b.level, 38)}
              <div>
                <b>${def.name} Lv.${b.level}</b> ${b.readyQty > 0 ? `<span class="chip chip-gold">待收×${b.readyQty}</span>` : ''}
                <div class="dim">升级: ${upCost}</div>
              </div>
            </div>
            <div class="row-btns">
              ${nextLv ? `<button type="button" class="btn btn-sm btn-warm" data-act="upgrade-building" data-uid="${b.uid}">升级</button>` : ''}
              <button type="button" class="btn btn-sm btn-danger" data-act="demolish-building" data-uid="${b.uid}">拆除</button>
            </div>
          </div>`;
        })
        .join('');

      this.drawerEl.innerHTML = `
        <div class="drawer-head">
          <b>🔨 木筏扩建与设施建造 (${snap.shelter.tiles.length} 块甲板)</b>
          <button type="button" class="btn btn-sm" data-act="close-drawer">✕</button>
        </div>
        <div class="row-btns" style="margin-bottom:8px">
          ${nextExpand ? `<button type="button" id="btn-expand-one-tile" class="btn btn-sm btn-ok" data-act="expand-tile" data-gx="${nextExpand.gx}" data-gz="${nextExpand.gz}"><img src="${RAFT_TILE_ICON_URLS[1]}" width="22" height="22" class="comic-sprite-icon" /> 扩建一块木筏 (${nextExpand.gx},${nextExpand.gz})</button>` : ''}
          ${unreinforcedTile ? `<button type="button" class="btn btn-sm" data-act="reinforce-tile" data-gx="${unreinforcedTile.gx}" data-gz="${unreinforcedTile.gz}"><img src="${RAFT_TILE_ICON_URLS[2]}" width="22" height="22" class="comic-sprite-icon" /> 加固铁板</button>` : ''}
          ${damagedTile ? `<button type="button" class="btn btn-sm btn-warm" data-act="repair-tile" data-gx="${damagedTile.gx}" data-gz="${damagedTile.gz}">修补甲板</button>` : ''}
        </div>
        <div class="drawer-sec"><b>已建设施（${snap.shelter.buildings.length} · 拆除 100% 返还材料）</b>${existingRows || '<div class="dim">暂无设施</div>'}</div>
        <div class="drawer-sec"><b>建造新设施</b>${buildingCards}</div>
      `;
      return;
    }

    const g = snap.selfGear;
    const gearRows = GEAR_UPGRADE_RECIPES.map((r) => {
      const costTxt = r.costs.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join(' ');
      const iconUrl =
        r.kind === 'weapon'
          ? WEAPON_ICON_URLS[r.targetLevel]
          : r.kind === 'hook'
            ? HOOK_SLING_ICON_URL
            : '';
      const iconHtml = iconUrl
        ? `<img src="${iconUrl}" alt="${r.title}" width="36" height="36" class="comic-sprite-icon" />`
        : r.kind === 'oxygen'
          ? renderItemIconHtml('oxygen_canister', 34)
          : renderItemIconHtml('treasure_cask', 34);
      return `<div class="drawer-row">
        <div class="row-item-title">${iconHtml}<div><b>${r.title}</b><div class="dim">${costTxt}</div></div></div>
        <button type="button" class="btn btn-sm btn-warm" data-act="upgrade-gear" data-id="${r.kind}:${r.targetLevel}">升级</button>
      </div>`;
    }).join('');

    const craftRows = CRAFT_RECIPES.map((r) => {
      const costTxt = r.inputs.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join(' ');
      return `<div class="drawer-row">
        <div class="row-item-title">${renderItemIconHtml(r.output.itemId, 34)}<div><b>${r.name}</b><div class="dim">${costTxt}</div></div></div>
        <button type="button" class="btn btn-sm btn-primary" data-act="craft" data-id="${r.id}">制作</button>
      </div>`;
    }).join('');

    this.drawerEl.innerHTML = `
      <div class="drawer-head">
        <b>🛠 河豚整备工坊 (钩Lv${g.hookLevel} · 气瓶Lv${g.oxygenLevel} · 武器Lv${g.weaponLevel} · 安全箱${g.securePodSlots}格 · 耐久${g.durability}/${g.maxDurability})</b>
        <button type="button" class="btn btn-sm" data-act="close-drawer">✕</button>
      </div>
      <div style="margin-bottom:8px">
        <button type="button" class="btn btn-sm btn-ok" data-act="repair-gear">
          修复装备耐久 (${GEAR_REPAIR_COST.map((c) => `${ITEMS[c.itemId].name}×${c.qty}`).join(' ')})
        </button>
      </div>
      <div class="drawer-sec"><b>DIY 武器与潜航装备升级</b>${gearRows}</div>
      <div class="drawer-sec"><b>补给加工</b>${craftRows}</div>
    `;
  }
}
