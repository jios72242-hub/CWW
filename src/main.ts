import './style.css';
import './client/lodge/tools.css';
import { bindShelterDrag } from './client/render/shelterCamera.ts';
import { AudioSystem } from './client/audio/audioSystem.ts';
import { emptyMood, musicMoodFromSnapshot } from './client/audio/musicLayers.ts';
import { spatialMix } from './client/audio/sfxMath.ts';
import { CombatEventTracker, type CombatEvent } from './client/net/combatEvents.ts';
import { SnapshotInterpolator } from './client/net/interpolator.ts';
import { registerAssetServiceWorker } from './client/net/swRegister.ts';
import {
  getOrCreateAuthToken,
  LocalLoopbackTransport,
  purgeLegacyLevel10TestSave,
  WebSocketTransport,
  type GameTransport
} from './client/net/transport.ts';
import { SceneRenderer } from './client/render/sceneRenderer.ts';
import { ClientHud } from './client/ui/clientHud.ts';
import { vibrate } from './client/ui/haptics.ts';
import { HELLO_REJECTION_CODES, PROTOCOL_VERSION } from './shared/protocol/messages.ts';
import { migrateSaveData } from './shared/save/saveMigration.ts';
import { RAFT_GRID_CONFIG, BUILDINGS, buildingCenter } from './shared/config/buildings.ts';
import { GEAR_CONFIG, SALVAGE_CONFIG } from './shared/config/timeAndSurvival.ts';
import { WALL_DEFS, WALL_SIDE_VECTORS, isWallKind, wallCollisionCenter } from './shared/config/walls.ts';
import {
  canLinkBuildings,
  getBuildingUtilityPorts,
  isAdjacentToRaft,
  isExposedBarricadeSide,
  validateWallPlacement,
  wallPlacementSides
} from './shared/sim/shelterSim.ts';
import { shelterStrikeCooldownMs } from './shared/sim/shelterDefense.ts';
import { selectSmartSalvageTarget } from './shared/sim/smartSalvage.ts';
import type {
  AuthoritativeWorldSnapshot,
  BarricadeSide,
  BuildingKind,
  ClientInputState,
  PlaytestSnapshot,
  RaidResultSummary,
  ShelterState,
  WallKind
} from './shared/types.ts';

registerAssetServiceWorker();

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const uiRoot = document.getElementById('ui-root') as HTMLElement;

const PRODUCTION_WS_URL = 'wss://ws-server-production-b8afa6f6.up.railway.app';
const urlParams = new URLSearchParams(window.location.search);
const initialSlot = urlParams.get('slot') || '1';
const rawHost = window.location.hostname || '127.0.0.1';
const isLocalNetwork =
  window.location.protocol !== 'https:' &&
  (rawHost === 'localhost' ||
    rawHost === '127.0.0.1' ||
    rawHost.startsWith('10.') ||
    rawHost.startsWith('192.168.') ||
    rawHost.startsWith('172.'));
const initialWsUrl =
  urlParams.get('ws') || (isLocalNetwork ? `ws://${rawHost}:8787` : PRODUCTION_WS_URL);

const audio = new AudioSystem();
const interpolator = new SnapshotInterpolator();

// ---- WebGL bootstrap: a failure must be visible instead of a fake playable UI (P0-4) ----
let renderer: SceneRenderer | null = null;
let lastRenderError: string | null = null;
try {
  const forcedFailure = import.meta.env.DEV && urlParams.get('forceWebglFail') === '1';
  if (forcedFailure) throw new Error('Injected WebGL failure (dev-only test hook)');
  renderer = new SceneRenderer(canvas);
  let contextBannerEl: HTMLDivElement | null = null;
  renderer.onContextStateChange = (lost) => {
    if (lost) {
      const saved = isLocalMode() ? (transport?.saveNow?.() ?? false) : true;
      if (!contextBannerEl) {
        contextBannerEl = document.createElement('div');
        contextBannerEl.id = 'webgl-context-banner';
        contextBannerEl.className = 'webgl-context-banner';
        document.body.appendChild(contextBannerEl);
      }
      contextBannerEl.textContent = saved ? '画面正在恢复，进度已自动保存…' : '画面正在恢复…';
      contextBannerEl.style.display = 'block';
    } else if (contextBannerEl) {
      contextBannerEl.style.display = 'none';
    }
  };
} catch (err) {
  lastRenderError = err instanceof Error ? err.message : String(err);
  renderer = null;
}

let transport: GameTransport | null = null;
let unsubscribeMsg: (() => void) | null = null;
let latestSnap: AuthoritativeWorldSnapshot | null = null;
let lastResult: RaidResultSummary | null = null;
let inputSeq = 1;
let paused = false;
/** True while the salvage hook tool is selected: the next left-click on the sea casts it. */
let hookArmed = false;
/** Latches a single-tap/single-press R or return-button extract across at least one server tick. */
let extractLatchUntilMs = 0;
let lastBuiltInput: ClientInputState = {
  seq: 0,
  moveX: 0,
  moveZ: 0,
  diveDelta: 0,
  sprint: false,
  extractHold: false
};
let lastSentInput: ClientInputState | null = null;
let smoothedRttMs: number | null = null;

/** Facts of the previous snapshot, used to fire one-shot haptic cues. */
const hapticTrack = {
  latchedNodeUid: null as string | null,
  ramCooldownSec: 0,
  buildingLevels: new Map<string, number>(),
  campLevel: 0,
  weaponLevel: 0,
  hookLevel: 0
};

function resetHapticTracking(): void {
  hapticTrack.latchedNodeUid = null;
  hapticTrack.ramCooldownSec = 0;
  hapticTrack.buildingLevels.clear();
  hapticTrack.campLevel = 0;
  hapticTrack.weaponLevel = 0;
  hapticTrack.hookLevel = 0;
}

/** Hook hit, boat ram and "upgrade complete" are only visible as snapshot transitions. */
function trackHapticEvents(snap: AuthoritativeWorldSnapshot): void {
  const me = snap.raid?.players.find((pl) => pl.playerId === snap.youPlayerId) ?? null;

  const latched = me?.hook.latchedNodeUid ?? null;
  if (latched && latched !== hapticTrack.latchedNodeUid) vibrate('hit');
  hapticTrack.latchedNodeUid = latched;

  // The hull cooldown is reset to 0.6s the moment a ram connects.
  const ramCooldown = me?.boatRamCooldownSec ?? 0;
  if (ramCooldown > 0.3 && hapticTrack.ramCooldownSec <= 0.05) vibrate('crash');
  hapticTrack.ramCooldownSec = ramCooldown;

  const campLevel = snap.shelter.progression?.campLevel ?? 0;
  if (campLevel > hapticTrack.campLevel) vibrate('upgrade');
  hapticTrack.campLevel = campLevel;
  if (snap.selfGear.weaponLevel > hapticTrack.weaponLevel) vibrate('upgrade');
  hapticTrack.weaponLevel = snap.selfGear.weaponLevel;
  if (snap.selfGear.hookLevel > hapticTrack.hookLevel) vibrate('upgrade');
  hapticTrack.hookLevel = snap.selfGear.hookLevel;

  if (snap.mode !== 'SEA_RAID') {
    for (const b of snap.shelter.buildings) {
      const prev = hapticTrack.buildingLevels.get(b.uid);
      if (prev !== undefined && b.level > prev) vibrate('upgrade');
      hapticTrack.buildingLevels.set(b.uid, b.level);
    }
  }
}

function isLocalMode(): boolean {
  return transport?.kind === 'local';
}

function clearInputs(): void {
  codesDown.clear();
  keysDown.clear();
  extractLatchUntilMs = 0;
  hud.resetInputs();
}

function flushInputFrame(inp: ClientInputState, nowMs = performance.now()): void {
  if (!transport) return;
  inputSeq += 1;
  inp.seq = inputSeq;
  lastBuiltInput = inp;
  lastSentInput = { ...inp };
  interpolator.recordSentInput(inp, nowMs);
  transport.send({
    type: 'INPUT_FRAME',
    protocolVersion: PROTOCOL_VERSION,
    input: inp
  });
  netSendAccum = 0;
}

function triggerExtractTap(): void {
  if (!latestSnap || latestSnap.mode !== 'SEA_RAID' || !transport || paused) return;
  extractLatchUntilMs = performance.now() + 450;
  const inp = buildCurrentInput();
  inp.extractHold = true;
  flushInputFrame(inp);
}

function disarmHook(notify = false): void {
  if (!hookArmed) return;
  hookArmed = false;
  hud.setHookArmed(false);
  renderer?.setSalvageTarget(null);
  if (notify) hud.pushToast('已取消打捞模式', 'info');
}

function setPaused(next: boolean): void {
  if (next) disarmHook(false);
  if (next && transport && transport.kind !== 'local') {
    // Multiplayer must never pause the authoritative server: only drop local input.
    clearInputs();
    hud.pushToast('联机海域不会暂停：已清空本地输入', 'warn');
    return;
  }
  paused = next;
  transport?.setPaused?.(next);
  hud.setPaused(next);
  if (next) clearInputs();
}

function showRenderFailurePanel(message: string, kind: 'webgl' | 'runtime' = 'webgl'): void {
  const panel = document.createElement('div');
  panel.className = 'render-failure-overlay';
  const intro =
    kind === 'webgl'
      ? `<h2 style="margin:0 0 8px;color:#f87171">⚠ 无法初始化 3D 画面</h2>
      <p>当前浏览器未能初始化 3D 画面（WebGL）。请启用硬件加速、更新浏览器，或尝试最新版 Chrome / Edge。</p>
      <p class="dim">本阶段不会提供第二套 2D 渲染器；依赖点击画面的建造与瞄准操作已禁用。</p>`
      : `<h2 style="margin:0 0 8px;color:#f87171">⚠ 游戏画面出错了</h2>
      <p>画面连续出错，已停止响应点击。${isLocalMode() ? '单机进度已自动保存，' : ''}请重新加载页面。</p>
      <p class="dim">如果反复出现，请展开「错误详情」截图发给开发者。</p>`;
  panel.innerHTML = `
    <div class="panel comic-panel modal-card render-failure-card">
      ${intro}
      <div class="pause-actions">
        <button type="button" id="btn-render-retry" class="btn btn-warm btn-lg">重新加载</button>
        <button type="button" id="btn-render-help" class="btn">查看操作说明</button>
      </div>
      <details class="render-failure-details">
        <summary>错误详情</summary>
        <pre>${kind === 'webgl' ? 'webglActive: false\n' : ''}${message.replace(/</g, '&lt;')}</pre>
      </details>
    </div>
  `;
  document.body.appendChild(panel);
  panel.querySelector('#btn-render-retry')?.addEventListener('click', () => window.location.reload());
  panel.querySelector('#btn-render-help')?.addEventListener('click', () => hud.openHelp());
  hud.setRenderFailureMode(true);
}

const overlayProject = (x: number, y: number, z: number, out: { x: number; y: number; behind: boolean }): void => {
  renderer?.projectNdc(x, y, z, out);
};
const overlayPlayerPos = (playerId: string): { x: number; y: number; z: number } | null =>
  renderer?.getPlayerAnchor(playerId) ?? null;
let unsubscribeStatus: (() => void) | null = null;

/** Snapshot-diffed turret volleys / hits / kills for the audio-visual feedback layer. */
const combatEvents = new CombatEventTracker();
const musicMood = emptyMood();
const combatCounts = { turret_fire: 0, shrimp_snap: 0, hit: 0, kill: 0 };

function playCombatSfx(events: readonly CombatEvent[], snap: AuthoritativeWorldSnapshot): void {
  // Hear the fight from where the camera looks (the alert focus can park it away from the captain).
  const listenerX = renderer?.cameraLook.x ?? snap.selfPos.x;
  const listenerZ = renderer?.cameraLook.z ?? snap.selfPos.z;
  for (const ev of events) {
    combatCounts[ev.type]++;
    const mix = spatialMix(ev.x, ev.z, listenerX, listenerZ);
    if (!mix) continue;
    if (ev.type === 'turret_fire') audio.playTurretFire(ev.level ?? 1, mix);
    else if (ev.type === 'shrimp_snap') audio.playShrimpSnap(ev.level ?? 1, mix);
    else if (ev.type === 'hit') audio.playHitThud(mix, (ev.amount ?? 0) >= 25);
    else audio.playKillPop(mix, Boolean(ev.big));
  }
}

/** Manual strikes at the base follow the weapon's cooldown (the server enforces the same one). */
let nextStrikeAtMs = 0;

/** The player confirmed deleting the save: the reload that follows must not ask again. */
let deletingSave = false;

function connectTransport(
  nextTransport: GameTransport,
  hello: {
    authToken: string;
    playerName: string;
    avatar: 'orange_diver' | 'cyan_ranger' | 'lime_tinker';
    roomCode?: string;
    createRoom?: boolean;
  }
): void {
  leaveLodge();
  unsubscribeMsg?.();
  transport?.disconnect();
  transport = nextTransport;
  paused = false;
  interpolator.reset();
  lastSentInput = null;
  smoothedRttMs = null;
  hud.setNetworkRtt(null);
  hud.setPaused(false);

  resetHapticTracking();
  combatEvents.reset();
  unsubscribeStatus?.();
  unsubscribeStatus = nextTransport.onStatus?.((status) => hud.setNetStatus(status)) ?? null;
  unsubscribeMsg = nextTransport.onMessage((msg) => {
    if (msg.type === 'WORLD_SNAPSHOT') {
      // While paused, deliberately keep the last visible snapshot. This prevents a late
      // queued snapshot from making the HUD tick/simulation appear to advance behind the
      // pause overlay. Resuming accepts the next snapshot normally.
      if (paused) return;
      latestSnap = msg.snapshot;
      if (visiting() && !builtLodge()) leaveLodge();
      trackHapticEvents(msg.snapshot);
      interpolator.pushSnapshot(msg.snapshot);
      const combat = combatEvents.ingest(msg.snapshot);
      if (combat.length > 0) {
        renderer?.applyCombatEvents(combat);
        playCombatSfx(combat, msg.snapshot);
      }
      if (msg.snapshot.mode !== 'SEA_RAID') {
        extractLatchUntilMs = 0;
        disarmHook(false);
      }
    } else if (msg.type === 'EVENT_NOTICE') {
      hud.pushToast(msg.text, msg.level);
      if (msg.level === 'danger') audio.playAlert();
    } else if (msg.type === 'ERROR_NOTICE') {
      audio.playAlert();
      if (HELLO_REJECTION_CODES.has(msg.code)) {
        // The server refused to seat us (unknown room, full, busy): leave the dangling
        // connection instead of retrying forever, and say why on the lobby screen.
        hud.returnToLobby();
        hud.showLobbyMessage(msg.text);
        return;
      }
      // Still on the lobby screen (e.g. the server cannot be reached): toasts are not visible there.
      if (!latestSnap) hud.showLobbyMessage(msg.text, 'warn');
      hud.pushToast(msg.text, 'danger');
    } else if (msg.type === 'RAID_RESULT') {
      lastResult = msg.summary;
      hud.showRaidResult(msg.summary);
    } else if (msg.type === 'PONG' && nextTransport.kind === 'ws') {
      const sample = Math.max(1, Math.min(9999, Math.round(Date.now() - msg.clientTimeMs)));
      smoothedRttMs =
        smoothedRttMs === null ? sample : Math.round(smoothedRttMs * 0.65 + sample * 0.35);
      hud.setNetworkRtt(smoothedRttMs);
    }
  });

  nextTransport.connect(hello);
  requestAnimationFrame(focusCanvas);
}

purgeLegacyLevel10TestSave();

const hud = new ClientHud(
  uiRoot,
  audio,
  {
    onConnectSolo: (name, avatar, slot) => {
      const token = getOrCreateAuthToken(slot);
      connectTransport(new LocalLoopbackTransport(), {
        authToken: token,
        playerName: name,
        avatar,
        roomCode: 'SOLO01',
        createRoom: false
      });
    },
    onImportSave: (rawJson, name, avatar, slot) => {
      try {
        const parsed = JSON.parse(rawJson);
        const room = migrateSaveData(parsed, 'SOLO01');
        if (!room) return { ok: false, error: '存档格式无效，请选择正确的海上翻身 JSON 存档文件' };
        const token = getOrCreateAuthToken(slot);
        room.roomCode = 'SOLO01';
        room.shelter.roomCode = 'SOLO01';
        // Rebind the saved captain profile (gear, vitals, inventory) to this browser slot's token.
        if (!room.profiles[token]) {
          const firstProfile = Object.values(room.profiles)[0];
          if (firstProfile) {
            room.profiles[token] = {
              ...firstProfile,
              authToken: token,
              name: name || firstProfile.name,
              avatar
            };
          }
        }
        window.localStorage.setItem('sea_comeback_save_v2', JSON.stringify(room));
        connectTransport(new LocalLoopbackTransport(), {
          authToken: token,
          playerName: name || room.profiles[token]?.name || '船长',
          avatar,
          roomCode: 'SOLO01',
          createRoom: false
        });
        const lv = room.shelter.progression?.level ?? 1;
        const campLv = room.shelter.progression?.campLevel ?? 1;
        hud.pushToast(`📂 已导入存档：船长 Lv.${lv} · 大本营 Lv.${campLv}`, 'success');
        return { ok: true };
      } catch {
        return { ok: false, error: '无法解析 JSON 文件，请检查存档是否损坏' };
      }
    },
    onConnectWs: (wsUrl, name, avatar, slot, createRoom, roomCode) => {
      const token = getOrCreateAuthToken(slot);
      connectTransport(new WebSocketTransport(wsUrl), {
        authToken: token,
        playerName: name,
        avatar,
        roomCode,
        createRoom
      });
    },
    onSend: (msg) => transport?.send(msg),
    onToggleHookAction: () => {
      const snap = latestSnap;
      if (!snap || snap.mode !== 'SEA_RAID' || !transport || paused) return;
      if (hookArmed) {
        disarmHook(true);
        return;
      }
      hookArmed = true;
      hud.setHookArmed(true);
      hud.pushToast('已开启打捞：点海面精确投放，或点「智能打捞」自动瞄准；再点「取消打捞」/右键/Esc 可取消', 'info');
    },
    onSmartSalvageAction: () => {
      const snap = latestSnap;
      if (!snap || snap.mode !== 'SEA_RAID' || !transport || paused) return;
      castSmartSalvage();
    },
    onCancelHookAction: () => disarmHook(true),
    onTriggerExtractAction: () => triggerExtractTap(),
    onFireWeaponAction: () => {
      const snap = latestSnap;
      if (!snap || snap.mode !== 'SEA_RAID' || !transport || paused) return;
      disarmHook(false);
      const me = snap.raid?.players.find((pl) => pl.playerId === snap.youPlayerId);
      if (!me || (me.alive && !me.extracted && me.attackCooldownSec <= 0)) {
        audio.playHarpoonFire();
        vibrate('fire');
      }
      const p = interpolator.getPredictedSelfPos();
      let aimX = p.x + Math.sin(p.facingAngle) * 20;
      let aimY = p.y;
      let aimZ = p.z + Math.cos(p.facingAngle) * 20;
      if (snap.raid) {
        const weaponRange = GEAR_CONFIG.weaponByLevel[snap.selfGear.weaponLevel].range;
        let bestD = weaponRange;
        for (const pir of snap.raid.pirates) {
          if (pir.aiState === 'STUNNED') continue;
          const d = Math.hypot(pir.x - p.x, pir.z - p.z);
          if (d < bestD) {
            bestD = d;
            aimX = pir.x;
            aimY = 0.5;
            aimZ = pir.z;
          }
        }
        for (const shark of snap.raid.sharks ?? []) {
          const d = Math.hypot(shark.x - p.x, shark.z - p.z);
          if (d < bestD) {
            bestD = d;
            aimX = shark.x;
            aimY = 0.25;
            aimZ = shark.z;
          }
        }
      }
      transport.send({
        type: 'FIRE_WEAPON',
        protocolVersion: PROTOCOL_VERSION,
        aimX,
        aimY,
        aimZ,
        clientShotTimeMs: Date.now()
      });
      // Local muzzle feedback only (projectile/hit FX are driven by authoritative snapshots).
      renderer?.playWeaponFireFx(
        p.x,
        p.y,
        p.z,
        p.facingAngle,
        snap.selfGear.weaponLevel
      );
    },
    onSelectBuildKind: (kind) => {
      if (!kind) renderer?.setWallGhost(null);
    },
    onDisconnect: () => {
      leaveLodge();
      unsubscribeMsg?.();
      transport?.disconnect();
      transport = null;
      latestSnap = null;
      resetHapticTracking();
      paused = false;
      hud.setWireMode(false);
      disarmHook(false);
      hud.setPaused(false);
    },
    onToggleWireMode: (active) => {
      if (!active) hud.setWireSource(null);
    },
    onFocusAlert: (x, z, color) => {
      renderer?.focusCameraOn(x, z, color);
    },
    onReleaseAlertFocus: () => {
      renderer?.releaseCameraFocus();
    },
    onVisitLodge: () => void visitLodge(),
    onToggleCampSleep: () => {
      const snap = latestSnap;
      if (!snap || snap.mode !== 'SHELTER' || !transport || paused) return;
      audio.playUiClick();
      transport.send({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: snap.sleepingInCamp ? 'WAKE_CAMP' : 'SLEEP_CAMP',
        gx: 0,
        gz: 0
      });
    },
    onResumeFromPause: () => setPaused(false),
    onQualityChange: (mode) => {
      renderer?.setQuality(mode);
    },
    onAutoQualityChange: (enabled) => {
      renderer?.setAutoQuality(enabled);
    },
    getQualityStats: () => renderer?.getQualityStats() ?? null,
    onBuildingInspect: (kind, level, gx, gz) => {
      renderer?.showBuildingAttackRange(kind, level, gx, gz);
    },
    onBuildingInspectEnd: () => {
      renderer?.clearBuildingAttackRange();
    },
    onShelterStrikeAction: () => {
      const snap = latestSnap;
      if (!snap || snap.mode !== 'SHELTER' || !transport || paused) return;
      const strikeNowMs = performance.now();
      if (strikeNowMs < nextStrikeAtMs) return;
      nextStrikeAtMs = strikeNowMs + shelterStrikeCooldownMs(snap.selfGear.weaponLevel);
      audio.playHarpoonFire();
      vibrate('fire');
      transport.send({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'SHELTER_STRIKE',
        gx: 0,
        gz: 0
      });
    },
    onSaveNow: () => {      if (!transport) return;
      if (transport.kind !== 'local') {
        hud.pushToast('联机海域由服务器自动存档，无需手动保存', 'info');
        return;
      }
      const ok = transport.saveNow?.() ?? false;
      hud.pushToast(
        ok ? '💾 已保存当前进度到本地存档' : '存档失败：浏览器存储已满或被禁用，进度没有保存',
        ok ? 'success' : 'danger'
      );
    },
    onDeleteSave: () => {
      if (!transport) {
        window.localStorage.removeItem('sea_comeback_save_v2');
        window.localStorage.removeItem('sea_comeback_save_v1');
        hud.refreshLobbySaveSummary();
        hud.pushToast('🗑 本地存档已删除', 'warn');
        return;
      }
      if (transport.kind !== 'local') {
        hud.pushToast('联机存档请在联机大厅处理，本地删档仅影响单机存档', 'warn');
        return;
      }
      transport.deleteSave?.();
      deletingSave = true;
      hud.pushToast('🗑 本地存档已删除，正在开始新的一局…', 'warn');
      window.setTimeout(() => window.location.reload(), 700);
    },
    onExitToLobby: () => {
      hud.returnToLobby();
    }
  },
  initialSlot,
  initialWsUrl
);

if (!renderer) {
  showRenderFailurePanel(lastRenderError ?? 'unknown WebGL error');
}

const codesDown = new Set<string>();
const keysDown = new Set<string>();
/** Keys held when the window lost focus: swallow OS key-repeat until keyup. */
const blurHeldCodes = new Set<string>();

function isPressed(code: string, key: string): boolean {
  return codesDown.has(code) || keysDown.has(key);
}

function focusCanvas(): void {
  if (
    document.activeElement instanceof HTMLInputElement ||
    document.activeElement instanceof HTMLTextAreaElement
  ) {
    return;
  }
  canvas.focus({ preventScroll: true });
}

function handleViewportResize(): void {
  renderer?.resize();
}
let orientationResizeTimer: ReturnType<typeof setTimeout> | null = null;
window.addEventListener('resize', handleViewportResize);
window.addEventListener('orientationchange', () => {
  handleViewportResize();
  if (orientationResizeTimer !== null) clearTimeout(orientationResizeTimer);
  orientationResizeTimer = setTimeout(() => {
    orientationResizeTimer = null;
    handleViewportResize();
  }, 150);
});
window.visualViewport?.addEventListener('resize', handleViewportResize);
window.addEventListener('pagehide', () => {
  // Closing or reloading the tab leaves the world. Solo play follows the online rule for a dropped
  // connection: the save is written now, and at sea the backpack is lost as if the captain had
  // died, so a reload is no free way home.
  if (isLocalMode()) transport?.disconnect();
  audio.dispose();
});
window.addEventListener('pageshow', (e) => {
  // Restored from the back/forward cache: the session and the audio above are gone for good.
  if (e.persisted) window.location.reload();
});
window.addEventListener('beforeunload', (e) => {
  // One stray F5 at sea costs the whole backpack, so let the browser ask first.
  if (deletingSave || latestSnap?.mode !== 'SEA_RAID') return;
  if (latestSnap.selfInventory.backpack.length > 0) e.preventDefault();
});
window.addEventListener('blur', () => {
  for (const code of codesDown) blurHeldCodes.add(code);
  clearInputs();
  // First-run safety: losing the window must never leave a sticky input behind.
  if (paused === false && isLocalMode() && latestSnap?.mode === 'SEA_RAID') {
    // Keep playing; only the inputs are cleared. Hidden-tab pausing is handled below.
  }
});
document.addEventListener('visibilitychange', () => {
  const hidden = document.visibilityState === 'hidden';
  audio.setSuspended(hidden);
  if (hidden) {
    clearInputs();
    if (isLocalMode() && !paused && !visiting() && !hud.isOverlayOpen()) setPaused(true);
    // Mobile browsers may discard a background tab without another event: save on the way out.
    if (isLocalMode()) transport?.saveNow?.();
  }
});
window.addEventListener('compositionend', () => keysDown.clear());

// A walk-through consumes local input only. The authoritative save and protocol are unchanged.
const viewTools = document.createElement('div');
viewTools.id='shelter-camera-tools';
viewTools.hidden=true;
viewTools.innerHTML = `<button type="button" id="btn-lodge" title="参观大本营 (G) · 左键环视，按住右键平移，滚轮缩放">
<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 11 12 3l10 8M5 10v11h14V10M10 21v-7h4v7"/></svg><span>大本营</span></button>
<button type="button" id="btn-camera-reset" title="复位镜头 (Home)" hidden>复位</button>`;
uiRoot.append(viewTools);
const tourBtn = viewTools.querySelector<HTMLButtonElement>('#btn-lodge')!;
const resetBtn = viewTools.querySelector<HTMLButtonElement>('#btn-camera-reset')!;
let loadingLodge=false;
function visiting():boolean { return renderer?.lodge?.active ?? false; }
function builtLodge():boolean {
  return latestSnap?.mode==='SHELTER' && latestSnap.shelter.buildings.some(
    b=>b.kind==='camp_core' && b.hp>0 && (b.constructionSec??0)<=0
  );
}
function hasTool():boolean {
  return !!(hud.wireMode || hud.demolishMode || hud.deckPlacementMode || hud.relocatingUid || hud.selectedBuildKind);
}
function resetView():void {
  renderer?.shelterCamera.reset();
  resetBtn.hidden=true;
  hud.closeAlertFocus();
}
function leaveLodge():void {
  if(!visiting()) return;
  renderer?.lodge?.close();
  if(isLocalMode()) transport?.setPaused?.(paused);
  clearInputs();
  focusCanvas();
}
async function visitLodge():Promise<void>{
  if(!renderer || !transport || paused || visiting() || loadingLodge || hud.isOverlayOpen()) return;
  if(!builtLodge()){
    hud.pushToast('先建好大本营，就能进屋布置房间', 'info');
    return;
  }
  if(hasTool()){
    hud.pushToast('请先完成或取消当前操作，再参观大本营','info');
    return;
  }
  const session=transport;
  loadingLodge=true;
  tourBtn.disabled=true;
  tourBtn.querySelector('span')!.textContent='载入中';
  hud.closeBuildingMenu(); hud.closeFishMenu(); hud.closeAlertFocus();
  audio.playUiClick();
  try{
    const lodge = await renderer.prepareLodge(() => import('./client/lodge/visit.mjs'), leaveLodge);
    if(session!==transport || paused || !latestSnap || !builtLodge() || hud.isOverlayOpen() || hasTool())return;
    const site=renderer.lodgeSite(latestSnap.shelter);
    if(!site) return;
    shelterDrag.reset();
    clearInputs();
    flushInputFrame(buildCurrentInput());
    const scope = isLocalMode() ? 'solo' : 'online.'+latestSnap.roomCode+'.'+latestSnap.youPlayerId;
    lodge.open(site,scope,!isLocalMode());
    if(isLocalMode())session.setPaused?.(true);
  }catch(err){
    leaveLodge();
    console.error('[CWW] Lodge unavailable',err);
    hud.pushToast('大本营资源没有载入，请检查网络后重试','warn');
  }finally{
    loadingLodge=false;
    tourBtn.disabled=false;
    tourBtn.querySelector('span')!.textContent='大本营';
  }
}
tourBtn.addEventListener('click',()=>void visitLodge());
resetBtn.addEventListener('click',resetView);
function syncViewTools():void {
  const visible=latestSnap?.mode==='SHELTER' && !hud.isOverlayOpen() && !hud.isDrawerOpen() && !hasTool();
  tourBtn.hidden=!builtLodge();
  viewTools.hidden=!visible || (tourBtn.hidden && resetBtn.hidden);
}
const shelterDrag=bindShelterDrag(canvas,{
  available:()=>Boolean(renderer && !paused && !visiting() && latestSnap?.mode==='SHELTER' && !hud.isOverlayOpen()),
  canOrbit:()=>!hasTool(),
  drag(pan,dx,dy){
    if(!renderer)return;
    if(hud.baseAlertBar.focused) hud.closeAlertFocus();
    if(pan) renderer.shelterCamera.pan(dx,dy,canvas.clientHeight,renderer.camera.fov);
    else renderer.shelterCamera.orbit(dx,dy);
    resetBtn.hidden=false;
  },
  tap(event){
    if(!renderer || !latestSnap || !builtLodge())return;
    const uid=renderer.pickFacility(event.clientX,event.clientY);
    if(latestSnap.shelter.buildings.some(b=>b.uid===uid && b.kind==='camp_core'))void visitLodge();
  },
  menu: inspectShelter
});

window.addEventListener('keydown', (e) => {
  if (visiting()) return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  const code = e.code || '';
  const k = (e.key || '').toLowerCase();

  if (code === 'Escape' || k === 'escape') {
    e.preventDefault();
    if (hud.quickChat.isOpen) {
      hud.quickChat.setOpen(false);
      return;
    }
    if (hud.isHelpOpen()) {
      hud.closeHelp();
      return;
    }
    if (hud.isPaused()) {
      setPaused(false);
      return;
    }
    if (hud.closeFishMenu()) return;
    if (hud.closeBuildingMenu()) return;
    if (hud.closeAlertFocus()) return;
    if (hud.selectedBuildKind || hud.deckPlacementMode || hud.relocatingUid) {
      hud.cancelBuildPlacement();
      return;
    }
    if (hud.wireMode) {
      hud.setWireMode(false);
      return;
    }
    if (hookArmed && latestSnap?.mode === 'SEA_RAID') {
      disarmHook(true);
      return;
    }
    if (transport && transport.kind !== 'local') {
      clearInputs();
      hud.pushToast('联机海域不会暂停：已清空本地输入', 'warn');
      hud.openHelp();
      return;
    }
    if (!transport || !latestSnap) return;
    setPaused(true);
    return;
  }
  if (hud.isOverlayOpen()) return;
  if (!e.repeat && hud.handleQuickChatKey(code, k)) {
    e.preventDefault();
    return;
  }

  if (
    code === 'KeyW' ||
    code === 'KeyA' ||
    code === 'KeyS' ||
    code === 'KeyD' ||
    code === 'ArrowUp' ||
    code === 'ArrowDown' ||
    code === 'ArrowLeft' ||
    code === 'ArrowRight' ||
    code === 'Space'
  ) {
    e.preventDefault();
  }
  if (blurHeldCodes.has(code)) {
    // Synthetic/blurred focus can still deliver OS key-repeat for a key held during blur.
    // Ignore those repeats until the matching keyup so movement cannot stick.
    e.preventDefault();
    return;
  }
  if (code) codesDown.add(code);
  if (k && k !== 'process' && k !== 'unidentified') keysDown.add(k);

  if (latestSnap?.mode === 'SHELTER') {
    if (code === 'KeyG' || k === 'g') {
      if (!e.repeat) void visitLodge();
      return;
    }
    if (code === 'Home') {
      e.preventDefault();
      resetView();
      return;
    }
    if (code === 'KeyF' || k === 'f') {
      if (e.repeat) return;
      (document.getElementById('btn-shelter-strike') as HTMLButtonElement | null)?.click();
    } else if (code === 'KeyE' || k === 'e') {
      if (e.repeat) return;
      const campBtn = document.getElementById('btn-camp-sleep') as HTMLButtonElement | null;
      if (campBtn && campBtn.style.display !== 'none') {
        campBtn.click();
      }
    }
  } else if (latestSnap?.mode === 'SEA_RAID') {
    if (code === 'KeyE' || k === 'e') {
      if (e.repeat) return;
      transport?.send({ type: 'PICKUP_NEARBY', protocolVersion: PROTOCOL_VERSION });
      audio.playCollect();
    } else if (code === 'KeyF' || k === 'f') {
      if (e.repeat) return;
      (document.getElementById('btn-fire-weapon') as HTMLButtonElement | null)?.click();
    } else if (code === 'KeyR' || k === 'r') {
      if (e.repeat) return;
      triggerExtractTap();
    }
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code) {
    codesDown.delete(e.code);
    blurHeldCodes.delete(e.code);
  }
  if (e.key) keysDown.delete(e.key.toLowerCase());
});

function castSmartSalvage(): boolean {
  if (!latestSnap || latestSnap.mode !== 'SEA_RAID' || !transport || paused || !latestSnap.raid) return false;
  const p = interpolator.getPredictedSelfPos();
  const range = GEAR_CONFIG.hookByLevel[latestSnap.selfGear.hookLevel].range;
  const target = selectSmartSalvageTarget(
    latestSnap.raid.lootNodes,
    p,
    range,
    SALVAGE_CONFIG.castRadiusMeters,
    SALVAGE_CONFIG.verticalToleranceMeters
  );
  if (!target) {
    const deepNearby = latestSnap.raid.lootNodes.some(
      (n) => !n.collected && Math.hypot(n.x - p.x, n.z - p.z) <= range && Math.abs(n.y - p.y) > SALVAGE_CONFIG.verticalToleranceMeters
    );
    hud.pushToast(deepNearby ? '附近只有深海物资：按住 C 下潜贴近后再智能打捞' : `射程 ${range}m 内没有物资，请继续航行`, 'warn');
    return false;
  }
  audio.playHookFire();
  renderer?.setSalvageTarget({
    x: target.x,
    y: target.y,
    z: target.z,
    radius: SALVAGE_CONFIG.castRadiusMeters,
    valid: true
  });
  transport.send({ type: 'FIRE_HOOK', protocolVersion: PROTOCOL_VERSION, aimX: target.x, aimY: target.y, aimZ: target.z });
  // Throw once, then leave aiming mode: keeping the tool armed made the next click throw
  // another hook and left the bottom aim bar covering the action buttons ("sticky" hook).
  disarmHook(false);
  return true;
}

function castSalvageAt(clientX: number, clientY: number): boolean {
  if (
    !renderer ||
    !latestSnap ||
    latestSnap.mode !== 'SEA_RAID' ||
    !hookArmed ||
    paused ||
    hud.isOverlayOpen()
  ) {
    return false;
  }
  const p = interpolator.getInterpolatedSelfPos();
  const me = latestSnap!.raid?.players.find((pl) => pl.playerId === latestSnap!.youPlayerId);
  // One hook in flight at a time; keep the tool armed but ignore clicks until it returns.
  if (me?.hook.active) return false;
  const aimPlaneY = Math.min(0, p.y);
  // Prefer the loot icon under the cursor: clicking a floating icon must target that exact
  // item (and its depth), not the sea plane further away — this was why moving casts missed.
  let lootTarget: { x: number; y: number; z: number } | null = null;
  let lootTooDeep = false;
  let bestPx = 30;
  for (const node of latestSnap.raid?.lootNodes ?? []) {
    if (node.collected) continue;
    const screen = renderer.worldToScreen(node.x, node.y, node.z);
    if (!screen) continue;
    const d = Math.hypot(screen.x - clientX, screen.y - clientY);
    if (d >= bestPx) continue;
    bestPx = d;
    lootTarget = { x: node.x, y: node.y, z: node.z };
    lootTooDeep = Math.abs(node.y - p.y) > SALVAGE_CONFIG.verticalToleranceMeters;
  }
  const hit = lootTarget ?? renderer.screenToSeaPoint(clientX, clientY, aimPlaneY);
  if (!hit) return false;
  if (lootTooDeep) {
    hud.pushToast('物资在深处：按住 C 下潜贴近后再抛钩。', 'warn');
    return false;
  }
  const range = GEAR_CONFIG.hookByLevel[latestSnap.selfGear.hookLevel].range;
  const valid = Math.hypot(hit.x - p.x, hit.z - p.z) <= range;
  if (!valid) {
    renderer.setSalvageTarget({
      x: hit.x,
      y: hit.y,
      z: hit.z,
      radius: SALVAGE_CONFIG.castRadiusMeters,
      valid: false
    });
    hud.pushToast(`落点 ${Math.hypot(hit.x - p.x, hit.z - p.z).toFixed(0)}m，超出当前钩爪射程 ${Math.round(range)}m`, 'warn');
    return false;
  }
  audio.playHookFire();
  renderer.setSalvageTarget({
    x: hit.x,
    y: hit.y,
    z: hit.z,
    radius: SALVAGE_CONFIG.castRadiusMeters,
    valid: true
  });
  transport?.send({
    type: 'FIRE_HOOK',
    protocolVersion: PROTOCOL_VERSION,
    aimX: hit.x,
    aimY: hit.y,
    aimZ: hit.z
  });
  // Stay in fishing mode until the player toggles the hook button off, so repeated sea
  // clicks can keep casting without re-selecting the tool.
  return true;
}

function inspectShelter(e:MouseEvent): void {
  if (latestSnap?.mode === 'SHELTER' && e.target === canvas && !hud.isOverlayOpen() && renderer) {
    e.preventDefault();
    const hitBody = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.85);
    const hitDeck = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.51);
    const hitFish = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.42);
    // Fish swim around the raft, so a right-click on one reports its health before the
    // building / empty-deck menus get a chance to claim the click.
    let fishTarget: string | null = null;
    let fishDist = Number.POSITIVE_INFINITY;
    for (const h of [hitFish, hitBody]) {
      if (!h) continue;
      for (const f of latestSnap.shelter.defense?.fish ?? []) {
        const d = Math.hypot(h.x - f.x, h.z - f.z) - (f.collisionRadius ?? 0.6);
        if (d < fishDist) {
          fishDist = d;
          fishTarget = f.uid;
        }
      }
    }
    if (fishTarget && fishDist < 0.55) {
      audio.playUiClick();
      hud.openFishMenu(fishTarget, e.clientX, e.clientY);
      return;
    }
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    let target = renderer.pickFacility(e.clientX, e.clientY);
    let best = target ? 0 : 1.9;
    for (const h of [hitBody, hitDeck]) {
      if (!h) continue;
      for (const b of latestSnap.shelter.buildings) {
        const bc = buildingCenter(b.gx, b.gz, b.kind, step);
        const d = Math.hypot(h.x - bc.x, h.z - bc.z);
        if (d < best) {
          best = d;
          target = b.uid;
        }
      }
    }
    if (target) {
      const burning = latestSnap.shelter.power?.fires.some((f) => f.uid === target);
      if (burning) {
        audio.playBuild();
        transport?.send({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'EXTINGUISH_FIRE',
          gx: 0,
          gz: 0,
          uid: target
        });
      } else {
        audio.playUiClick();
        hud.openBuildingMenu(target, e.clientX, e.clientY);
      }
    } else {
      const deckHit = hitDeck;
      if (deckHit) {
        const cell = renderer.worldToRaftGrid(deckHit.x, deckHit.z);
        if (latestSnap.shelter.tiles.some((t) => t.gx === cell.gx && t.gz === cell.gz)) {
          audio.playUiClick();
          hud.openBuildFromDeck(cell.gx, cell.gz);
          return;
        }
      }
      hud.closeBuildingMenu();
      hud.closeFishMenu();
    }
    return;
  }
}
window.addEventListener('contextmenu', (e) => {
  if (hookArmed && latestSnap?.mode === 'SEA_RAID') {
    e.preventDefault();
    disarmHook(true);
  }
});

// While the hook tool is selected, clicking anywhere that is not an actual UI control casts
// the hook. This matters because loot straight ahead projects under the translucent HUD panels;
// requiring a click through them would make the mechanic unusable on a phone.
window.addEventListener(
  'pointerdown',
  (e) => {
    if (!hookArmed || !latestSnap || latestSnap.mode !== 'SEA_RAID' || e.button !== 0) return;
    // A direct canvas press is handled by the canvas pointerdown listener below; casting here
    // as well used to fire two hooks (one hit + one empty miss) for every normal click.
    if (e.target === canvas) return;
    const target = e.target instanceof Element ? e.target : null;
    if (
      target?.closest(
        'button, input, textarea, select, .joy-wrap, .drawer-panel, .modal-backdrop, .action-cluster, .controls-bottom, .hook-aim-bar, #btn-smart-salvage, #btn-cancel-hook, .hud-top, .panel, .ship-hp-layer, .floating-label-layer, .notice-stack, .toast'
      )
    ) {
      return;
    }
    if (castSalvageAt(e.clientX, e.clientY)) {
      e.preventDefault();
      e.stopPropagation();
    }
  },
  true
);

window.addEventListener(
  'pointermove',
  (e) => {
    if (
      !renderer ||
      !latestSnap ||
      latestSnap.mode !== 'SEA_RAID' ||
      !hookArmed ||
      paused ||
      hud.isOverlayOpen()
    ) {
      return;
    }
    const eventTarget = e.target instanceof Element ? e.target : null;
    if (
      eventTarget?.closest(
        'button, input, textarea, select, .joy-wrap, .drawer-panel, .modal-backdrop, .action-cluster, .controls-bottom, .hook-aim-bar, #btn-smart-salvage, #btn-cancel-hook'
      )
    ) {
      return;
    }
    const p = interpolator.getInterpolatedSelfPos();
    const aimPlaneY = Math.min(0, p.y);
    const hit = renderer.screenToSeaPoint(e.clientX, e.clientY, aimPlaneY);
    if (!hit) {
      renderer.setSalvageTarget(null);
      return;
    }
    const dist = Math.hypot(hit.x - p.x, hit.z - p.z);
    const range = GEAR_CONFIG.hookByLevel[latestSnap.selfGear.hookLevel].range;
    renderer.setSalvageTarget({
      x: hit.x,
      y: aimPlaneY,
      z: hit.z,
      radius: SALVAGE_CONFIG.castRadiusMeters,
      valid: dist <= range
    });
  },
  true
);

/**
 * Chooses which way a modular wall should face from the clicked point. Deck walls face the nearest
 * exposed rim; floating obstacles face back at the deck neighbour closest to the click.
 */
function pickWallSide(
  kind: WallKind,
  gx: number,
  gz: number,
  hitX: number,
  hitZ: number,
  shelter: ShelterState
): BarricadeSide | null {
  const validSides = wallPlacementSides(shelter, kind, gx, gz);
  if (validSides.length === 0) return null;
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const cx = gx * step;
  const cz = gz * step;
  if (WALL_DEFS[kind].footprint === 'water_cell') {
    let best = validSides[0];
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const side of validSides) {
      const v = WALL_SIDE_VECTORS[side];
      const score = -Math.hypot(cx + v.dx * step - hitX, cz + v.dz * step - hitZ);
      if (score > bestScore) {
        bestScore = score;
        best = side;
      }
    }
    return best;
  }
  let dx = hitX - cx;
  let dz = hitZ - cz;
  const len = Math.hypot(dx, dz);
  if (len > 1e-4) {
    dx /= len;
    dz /= len;
  } else {
    dz = 1;
  }
  let best = validSides[0];
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const side of validSides) {
    const v = WALL_SIDE_VECTORS[side];
    const score = dx * v.dx + dz * v.dz;
    if (score > bestScore) {
      bestScore = score;
      best = side;
    }
  }
  return best;
}

/** Hover preview for the wall placement mode: exact model, real side, green/red validity. */
window.addEventListener(
  'pointermove',
  (e) => {
    if (!renderer) return;
    const snap = latestSnap;
    if (!snap || snap.mode !== 'SHELTER' || paused || hud.isOverlayOpen()) {
      renderer.setWallGhost(null);
      return;
    }
    const selection = hud.selectedBuildKind;
    const target = e.target instanceof Element ? e.target : null;
    const overUi = Boolean(
      target?.closest(
        'button, input, textarea, select, .joy-wrap, .drawer-panel, .modal-backdrop, .action-cluster, .controls-bottom, .build-placement-bar'
      )
    );
    if (!selection || !isWallKind(selection)) {
      renderer.setWallGhost(null);
      // Facility placement / relocation: feed the hovered deck cell to the adjacency preview.
      const placingFacility = Boolean(selection) && selection !== 'barricade';
      if (placingFacility || hud.relocatingUid) {
        const deckHit = overUi ? null : renderer.screenToSeaPoint(e.clientX, e.clientY, 0.51);
        if (deckHit) {
          const cell = renderer.worldToRaftGrid(deckHit.x, deckHit.z);
          renderer.setAdjacencyHover(cell.gx, cell.gz);
        } else {
          renderer.setAdjacencyHover(null, null);
        }
      } else {
        renderer.setAdjacencyHover(null, null);
      }
      return;
    }
    if (overUi) {
      renderer.setWallGhost(null);
      return;
    }
    const water = WALL_DEFS[selection].footprint === 'water_cell';
    const hit = renderer.screenToSeaPoint(e.clientX, e.clientY, water ? 0.12 : 0.51);
    if (!hit) {
      renderer.setWallGhost(null);
      return;
    }
    const { gx, gz } = renderer.worldToRaftGrid(hit.x, hit.z);
    const side = pickWallSide(selection, gx, gz, hit.x, hit.z, snap.shelter);
    if (!side) {
      renderer.setWallGhost(null);
      return;
    }
    const valid = validateWallPlacement(snap.shelter, selection, gx, gz, side, {
      checkCosts: false
    }).ok;
    renderer.setWallGhost(selection, gx, gz, side, valid);
  },
  { passive: true }
);

canvas.addEventListener('pointerdown', (e) => {
  audio.unlock();
  focusCanvas();
  if (!latestSnap || !transport || e.button !== 0 || paused || hud.isOverlayOpen()) return;
  if (!renderer) return;

  if (latestSnap.mode === 'SEA_RAID') {
    // Capture-phase handles clicks on HUD panels (click-through); a direct canvas press is
    // handled here so a normal click casts exactly one hook.
    if (hookArmed) castSalvageAt(e.clientX, e.clientY);
    return;
  } else if (latestSnap.mode === 'SHELTER' && hud.wireMode) {
    const hitBody = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.85);
    const hitDeck = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.51);
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const candidates = [hitBody, hitDeck].filter(
      (h): h is NonNullable<typeof h> => h !== null
    );
    let picked = null as (typeof latestSnap.shelter.buildings)[number] | null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const h of candidates) {
      for (const b of latestSnap.shelter.buildings) {
        if (b.hp <= 0) continue;
        const bc = buildingCenter(b.gx, b.gz, b.kind, step);
        const maxPickRadius = b.kind === 'camp_core' ? 3.2 : 2.1;
        const d = Math.hypot(h.x - bc.x, h.z - bc.z);
        if (d <= maxPickRadius && d < bestDist) {
          bestDist = d;
          picked = b;
        }
      }
    }
    if (!picked) return;
    const ports = getBuildingUtilityPorts(picked.kind);
    if (!ports.powerSource && !ports.powerConsumer && !ports.waterSource && !ports.waterConsumer) {
      audio.playUiClick();
      hud.pushToast(`${BUILDINGS[picked.kind]?.name ?? picked.kind} 暂不支持水电连线`, 'warn');
      return;
    }
    if (!hud.wireSourceUid) {
      audio.playUiClick();
      hud.setWireSource(picked.uid, BUILDINGS[picked.kind]?.name);
      return;
    }
    if (hud.wireSourceUid === picked.uid) {
      audio.playUiClick();
      hud.setWireSource(null);
      return;
    }
    const check = canLinkBuildings(latestSnap.shelter, hud.wireSourceUid, picked.uid);
    if (!check.ok || !check.kind) {
      audio.playUiClick();
      hud.pushToast(check.reason ?? '两个设施水电端口不匹配，无法连线', 'warn');
      return;
    }
    audio.playBuild();
    transport.send({
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'TOGGLE_LINK',
      uid: hud.wireSourceUid,
      targetUid: picked.uid,
      linkKind: check.kind,
      gx: 0,
      gz: 0
    });
    hud.setWireSource(null);
    return;
  } else if (latestSnap.mode === 'SHELTER' && hud.demolishMode) {    const hitBody = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.85);
    const hitDeck = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.51);
    const hitWater = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.12);
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const candidates = [hitBody, hitDeck, hitWater].filter(
      (h): h is NonNullable<typeof h> => h !== null
    );
    let targetUid: string | null = null;
    let bestDist = 1.6;
    for (const h of candidates) {
      for (const b of latestSnap.shelter.buildings) {
        const bc = buildingCenter(b.gx, b.gz, b.kind, step);
        const d = Math.hypot(h.x - bc.x, h.z - bc.z);
        if (d < bestDist) {
          bestDist = d;
          targetUid = b.uid;
        }
      }
    }
    // Walls may sit on the outer half of a cell or float on the water, so test their solid centre.
    let wallUid: string | null = null;
    let bestWallDist = 1.9;
    for (const h of candidates) {
      for (const w of latestSnap.shelter.walls ?? []) {
        const box = wallCollisionCenter(w.kind, w.side, w.gx, w.gz, step);
        const d = Math.hypot(h.x - box.x, h.z - box.z);
        if (d < bestWallDist) {
          bestWallDist = d;
          wallUid = w.uid;
        }
      }
    }
    if (wallUid && bestWallDist <= bestDist) {
      audio.playUiClick();
      transport.send({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'DEMOLISH_WALL',
        gx: 0,
        gz: 0,
        uid: wallUid
      });
    } else if (targetUid) {
      audio.playBuild();
      transport.send({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'DEMOLISH',
        gx: 0,
        gz: 0,
        uid: targetUid
      });
    }
  } else if (latestSnap.mode === 'SHELTER' && hud.deckPlacementMode) {
    const hit = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.24);
    if (!hit) return;
    const { gx, gz } = renderer.worldToRaftGrid(hit.x, hit.z);
    if (!isAdjacentToRaft(latestSnap.shelter, gx, gz)) {
      audio.playUiClick();
      hud.pushToast('只能贴着已有甲板的四邻水面铺设', 'warn');
      return;
    }
    const waterBlocked = (latestSnap.shelter.walls ?? []).some(
      (w) => WALL_DEFS[w.kind]?.footprint === 'water_cell' && w.gx === gx && w.gz === gz
    );
    if (waterBlocked) {
      audio.playUiClick();
      hud.pushToast('该水面有水上防御设施，先拆除才能铺甲板', 'warn');
      return;
    }
    audio.playBuild();
    transport.send({
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'EXPAND_TILE',
      gx,
      gz
    });
    // Stay in deck placement mode: keep tapping green cells until the player cancels.
  } else if (latestSnap.mode === 'SHELTER' && hud.relocatingUid) {
    const hit = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.51);
    if (!hit) return;
    const { gx, gz } = renderer.worldToRaftGrid(hit.x, hit.z);
    if (latestSnap.shelter.tiles.some((t) => t.gx === gx && t.gz === gz)) {
      audio.playBuild();
      transport.send({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'RELOCATE',
        gx,
        gz,
        uid: hud.relocatingUid
      });
      hud.cancelBuildPlacement();
    }
  } else if (latestSnap.mode === 'SHELTER' && hud.selectedBuildKind) {
    const selection = hud.selectedBuildKind;
    // Modular walls: click the rim (or an adjacent water cell) and the facing side auto-picks.
    if (isWallKind(selection)) {
      const water = WALL_DEFS[selection].footprint === 'water_cell';
      // Use a plane just above the water for both cases: solid walls may auto-lay a deck.
      const hit = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.24);
      if (!hit) return;
      const { gx, gz } = renderer.worldToRaftGrid(hit.x, hit.z);
      const side = pickWallSide(selection, gx, gz, hit.x, hit.z, latestSnap.shelter);
      if (!side) {
        audio.playUiClick();
        hud.pushToast(
          water
            ? `${WALL_DEFS[selection].name}必须紧贴甲板外缘的水面部署`
            : '请点临水甲板边缘或相邻水面；建在水面会自动铺板并消耗两种材料',
          'warn'
        );
        return;
      }
      const check = validateWallPlacement(latestSnap.shelter, selection, gx, gz, side, {
        checkCosts: false
      });
      if (!check.ok) {
        audio.playUiClick();
        hud.pushToast(check.reason ?? '此处无法部署围墙', 'warn');
        return;
      }
      audio.playBuild();
      transport.send({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'PLACE_WALL',
        gx,
        gz,
        wallKind: selection,
        side
      });
      hud.cancelBuildPlacement();
      return;
    }
    // Placement mode: the player explicitly picks a deck tile from the green highlights.
    const hit = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.51);
    if (hit) {
      const { gx, gz } = renderer.worldToRaftGrid(hit.x, hit.z);
      const hasDeck = latestSnap.shelter.tiles.some((t) => t.gx === gx && t.gz === gz);
      if (hasDeck) {
        audio.playBuild();
        if (hud.selectedBuildKind === 'barricade') {
          const step = RAFT_GRID_CONFIG.tileSizeMeters;
          const dx = hit.x - gx * step;
          const dz = hit.z - gz * step;
          const preferred = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'E' : 'W') : (dz > 0 ? 'S' : 'N');
          const sides = [preferred, 'N', 'E', 'S', 'W'] as const;
          const side = sides.find((side) => isExposedBarricadeSide(latestSnap!.shelter, gx, gz, side)) ?? 'N';
          transport.send({
            type: 'BUILD_ACTION',
            protocolVersion: PROTOCOL_VERSION,
            action: 'PLACE_BARRICADE',
            gx,
            gz,
            side
          });
        } else {
          transport.send({
            type: 'BUILD_ACTION',
            protocolVersion: PROTOCOL_VERSION,
            action: 'PLACE',
            gx,
            gz,
            kind: hud.selectedBuildKind as BuildingKind,
            lampVariety: hud.selectedBuildKind === 'jellyfish_lamp' ? hud.lampVariety : undefined,
            builderUid: hud.getBuildWorkerUid() ?? undefined
          });
        }
        hud.cancelBuildPlacement();
      }
    }
  }
});

canvas.addEventListener(
  'wheel',
  (e) => {
    if (!renderer) return;
    e.preventDefault();
    if (latestSnap?.mode === 'SHELTER') {
      renderer.shelterCamera.dolly(e.deltaY * 0.001);
      resetBtn.hidden = false;
    } else {
      renderer.adjustZoom(e.deltaY * 0.0008);
    }
  },
  { passive: false }
);

let prevFrameMs = performance.now();
let netSendAccum = 0;
let lastHudSnapRef: AuthoritativeWorldSnapshot | null | undefined = undefined;
let lastHudUpdateMs = 0;

function buildCurrentInput(): ClientInputState {
  if (paused || visiting() || shelterDrag.dragging) {
    hud.extractHoldInput = false;
    return {
      seq: inputSeq,
      moveX: 0,
      moveZ: 0,
      diveDelta: 0,
      sprint: false,
      extractHold: false
    };
  }
  let mx = hud.touchMoveX;
  let mz = hud.touchMoveZ;
  if (isPressed('KeyW', 'w') || isPressed('ArrowUp', 'arrowup')) mz -= 1;
  if (isPressed('KeyS', 's') || isPressed('ArrowDown', 'arrowdown')) mz += 1;
  if (isPressed('KeyA', 'a') || isPressed('ArrowLeft', 'arrowleft')) mx -= 1;
  if (isPressed('KeyD', 'd') || isPressed('ArrowRight', 'arrowright')) mx += 1;

  let diveDelta = hud.touchDive;
  if (isPressed('Space', ' ')) diveDelta += 1;
  if (isPressed('KeyC', 'c')) diveDelta -= 1;

  const sprint =
    hud.touchSprint || isPressed('ShiftLeft', 'shift') || isPressed('ShiftRight', 'shift');

  const extractHold =
    performance.now() < extractLatchUntilMs || hud.touchExtract || isPressed('KeyR', 'r');
  hud.extractHoldInput = extractHold;

  return {
    seq: inputSeq,
    moveX: Math.max(-1, Math.min(1, mx)),
    moveZ: Math.max(-1, Math.min(1, mz)),
    diveDelta: Math.max(-1, Math.min(1, diveDelta)),
    sprint,
    extractHold
  };
}

/** Consecutive frames that threw; reset by the first good frame. */
let frameErrorStreak = 0;
let frameFailurePanelShown = false;

/** Frames that keep throwing this long (about 2 s at 60 fps) bring up the failure panel. */
const FRAME_ERROR_PANEL_STREAK = 120;

function frame(nowMs: number): void {
  // Book the next frame first: one exception used to stop the loop for good (frozen screen,
  // no input, no saves) with nothing on screen to say why.
  requestAnimationFrame(frame);
  try {
    runFrame(nowMs);
    frameErrorStreak = 0;
  } catch (err) {
    frameErrorStreak += 1;
    if (frameErrorStreak <= 3 || frameErrorStreak % 600 === 0) {
      console.error(`[sea-comeback] Frame failed (streak ${frameErrorStreak}):`, err);
    }
    if (frameErrorStreak >= FRAME_ERROR_PANEL_STREAK && !frameFailurePanelShown) {
      frameFailurePanelShown = true;
      if (isLocalMode()) transport?.saveNow?.();
      showRenderFailurePanel(err instanceof Error ? err.stack ?? err.message : String(err), 'runtime');
    }
  }
}

function runFrame(nowMs: number): void {
  const realDt = Math.min(0.1, Math.max(0.001, (nowMs - prevFrameMs) / 1000));
  prevFrameMs = nowMs;

  const inp = buildCurrentInput();
  lastBuiltInput = inp;
  // Steering the captain hands the camera back from an alert focus.
  if (hud.baseAlertBar.focused && Math.abs(inp.moveX) + Math.abs(inp.moveZ) > 0.15) {
    hud.closeAlertFocus();
  }
  const frozen = paused || (isLocalMode() && visiting());
  if (!frozen) interpolator.stepLocalPrediction(inp, realDt);

  netSendAccum += realDt;
  const inputChanged =
    !lastSentInput ||
    Math.abs(inp.moveX - lastSentInput.moveX) > 0.04 ||
    Math.abs(inp.moveZ - lastSentInput.moveZ) > 0.04 ||
    Math.abs(inp.diveDelta - lastSentInput.diveDelta) > 0.04 ||
    inp.sprint !== lastSentInput.sprint ||
    inp.extractHold !== lastSentInput.extractHold;
  if (!frozen && transport && (netSendAccum >= 0.05 || (inputChanged && netSendAccum >= 0.016))) {
    flushInputFrame(inp, nowMs);
  }

  transport?.stepLocal?.(realDt);

  if (!hud.selectedBuildKind || !isWallKind(hud.selectedBuildKind)) {
    renderer?.setWallGhost(null);
  }
  renderer?.setFloatingLabelsVisible(!hud.isDrawerOpen());

  if (renderer) {
    const events = renderer.raftEvents;
    events.covered = hud.isOverlayOpen();
    events.workCovered = events.workWaiting && (events.covered || hud.isDrawerCoveringRaft());
  }
  renderer?.render(
    latestSnap,
    interpolator,
    realDt,
    hud.selectedBuildKind !== null || hud.isBuildDrawerOpen() || hud.deckPlacementMode || hud.relocatingUid !== null,
    hud.demolishMode,
    hud.selectedBuildKind,
    hud.deckPlacementMode,
    hud.wireMode,
    hud.wireSourceUid,
    hud.relocatingUid
  );
  hud.setPlacementUtilityHint(renderer?.utilityReachHint ?? '');
  if (renderer) {
    const view = renderer.getViewSize();
    hud.syncWorldOverlays({
      project: overlayProject,
      playerPos: overlayPlayerPos,
      width: view.width,
      height: view.height,
      dt: realDt
    });
  }
  audio.updateMusic(musicMoodFromSnapshot(paused ? null : latestSnap, musicMood), realDt);
  const predPos = interpolator.getPredictedSelfPos();
  audio.setUnderwater(latestSnap?.mode === 'SEA_RAID' ? Math.max(0, -predPos.y) : 0);
  // Decouple HUD DOM reconciliation from 60Hz render frames: run immediately on every
  // new authoritative snapshot (20Hz) or at least every 100ms (10Hz floor for local UI timers).
  if (latestSnap !== lastHudSnapRef || nowMs - lastHudUpdateMs >= 100) {
    lastHudSnapRef = latestSnap;
    lastHudUpdateMs = nowMs;
    hud.update(latestSnap);
    syncViewTools();
  }
}

function buildPlaytestSnapshot(): PlaytestSnapshot {
  const w = latestSnap;
  const me = w?.raid?.players.find((p) => p.playerId === w.youPlayerId);
  const ownBeacon = w?.raid?.beacons.find((b) => b.teamId === w.youTeamId);
  const inRange = Boolean(
    w &&
      ownBeacon &&
      me &&
      me.aboardBoat !== false &&
      me.inWater !== true &&
      Math.hypot(w.selfPos.x - ownBeacon.x, w.selfPos.z - ownBeacon.z) <= ownBeacon.interactRadius
  );
  return {
    mode: w?.mode ?? 'LOBBY',
    tick: w?.raid?.tick ?? w?.tick ?? 0,
    seed: w?.raid?.seed ?? null,
    paused,
    player: w
      ? {
          x: me?.x ?? w.selfPos.x,
          y: me?.y ?? w.selfPos.y,
          z: me?.z ?? w.selfPos.z,
          aboardBoat: me?.aboardBoat !== false,
          inWater: Boolean(me?.inWater),
          hp: w.selfVitals.hp,
          thirst: w.selfVitals.thirst,
          hunger: w.selfVitals.hunger,
          oxygen: w.selfVitals.oxygen
        }
      : null,
    input: {
      moveX: lastBuiltInput.moveX,
      moveZ: lastBuiltInput.moveZ,
      diveDelta: lastBuiltInput.diveDelta,
      extractHold: lastBuiltInput.extractHold
    },
    extraction: {
      inRange,
      progressSec: me?.extractionProgressSec ?? 0,
      resolved: Boolean(me?.extractionResolved)
    },
    tutorial: {
      step: w?.shelter.tutorial?.step ?? 'AWAIT_LAUNCH',
      firstSalvageUid: w?.shelter.tutorial?.firstSalvageUid ?? null,
      completed: Boolean(w?.shelter.tutorial?.completed),
      hidden: Boolean(w?.shelter.tutorial?.hidden)
    },
    hook: {
      active: Boolean(me?.hook.active),
      returning: Boolean(me?.hook.returning),
      targetUid: me?.hook.targetUid ?? null,
      latchedNodeUid: me?.hook.latchedNodeUid ?? null
    },
    inventory: w?.selfInventory.backpack ?? [],
    storage: w?.shelter.storage ?? [],
    buildings: (w?.shelter.buildings ?? []).map((b) => ({
      uid: b.uid,
      kind: b.kind,
      state: b.runState ?? (b.kind === 'water_purifier' ? 'OFF' : 'RUNNING'),
      progressSec: b.progressSec,
      readyQty: b.readyQty
    })),
    diagnostics: {
      webglActive: Boolean(renderer),
      drawCalls: renderer?.getDiagnostics().drawCalls ?? 0,
      lastRenderError,
      camera: renderer?.getDiagnostics().camera
    }
  };
}

// Diagnostic hook for Playwright E2E and live inspection (read-only projections only).
(window as unknown as Record<string, unknown>).__GAME__ = {
  get connected() {
    return latestSnap !== null;
  },
  get mode() {
    return latestSnap?.mode ?? 'LOBBY';
  },
  get roomCode() {
    return latestSnap?.roomCode ?? null;
  },
  get playerId() {
    return latestSnap?.youPlayerId ?? null;
  },
  get pos() {
    return latestSnap ? { ...latestSnap.selfPos } : null;
  },
  get vitals() {
    return latestSnap ? { ...latestSnap.selfVitals } : null;
  },
  get gear() {
    return latestSnap ? { ...latestSnap.selfGear } : null;
  },
  projectWorld(gx: number, gz: number) {
    return renderer?.projectWorld(gx * RAFT_GRID_CONFIG.tileSizeMeters, 0.8, gz * RAFT_GRID_CONFIG.tileSizeMeters) ?? null;
  },
  get shelter() {
    return latestSnap?.shelter ?? null;
  },
  get raid() {
    return latestSnap?.raid ?? null;
  },
  get members() {
    return latestSnap?.members ?? [];
  },
  get lastResult() {
    return lastResult;
  },
  get unlockedHookLv2() {
    return latestSnap?.unlockedHookLv2 ?? false;
  },
  get paused() {
    return paused;
  },
  get hookArmed() {
    return hookArmed;
  },
  get selectedBuildKind() {
    return hud.selectedBuildKind;
  },
  get tileSize() {
    return RAFT_GRID_CONFIG.tileSizeMeters;
  },
  get cameraTarget() {
    return interpolator.getInterpolatedSelfPos();
  },
  get predictedSelf() {
    return interpolator.getPredictedSelfPos();
  },
  project(x: number, y: number, z: number) {
    return renderer?.worldToScreen(x, y, z) ?? null;
  },
  get snapshot() {
    return buildPlaytestSnapshot();
  },
  get diagnostics() {
    return {
      ...(renderer?.getDiagnostics() ?? { webglActive: false, drawCalls: 0 }),
      lastRenderError
    };
  },
  /** QoL feedback layer: combat events seen, live hit reactions, BGM stem levels. */
  get feedback() {
    return {
      combat: { ...combatCounts },
      hitReacts: renderer?.hitReact.activeCount ?? 0,
      lodgeView: renderer?.lodge?.active ? renderer.lodge.place : null,
      music: { ...audio.getMusicLevels() },
      cameraFocused: renderer?.isCameraFocused() ?? false
    };
  }
};

requestAnimationFrame(frame);
