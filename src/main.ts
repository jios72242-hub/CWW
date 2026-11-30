import './style.css';
import { AudioSystem } from './client/audio/audioSystem.ts';
import { SnapshotInterpolator } from './client/net/interpolator.ts';
import {
  getOrCreateAuthToken,
  LocalLoopbackTransport,
  WebSocketTransport,
  type GameTransport
} from './client/net/transport.ts';
import { SceneRenderer } from './client/render/sceneRenderer.ts';
import { ClientHud, type BuildSelection } from './client/ui/clientHud.ts';
import { PROTOCOL_VERSION } from './shared/protocol/messages.ts';
import { createLevel10TestSave } from './shared/save/saveMigration.ts';
import { BUILDINGS, RAFT_GRID_CONFIG } from './shared/config/buildings.ts';
import { GEAR_CONFIG, SALVAGE_CONFIG } from './shared/config/timeAndSurvival.ts';
import { WALL_DEFS, WALL_SIDE_VECTORS, isWallKind, wallCollisionCenter } from './shared/config/walls.ts';
import {
  canLinkBuildings,
  getBuildingUtilityPorts,
  isAdjacentToRaft,
  isExposedBarricadeSide,
  validateBuildingPlacement,
  validateWallPlacement,
  wallPlacementSides
} from './shared/sim/shelterSim.ts';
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
/** Latches a single-tap/single-press R or return-button extract until the next INPUT_FRAME flush. */
let pendingExtractTap = false;
/** Touch double-tap detector for the durability inspector. */
let lastDurabilityTapAt = 0;
let lastDurabilityTapX = 0;
let lastDurabilityTapY = 0;
/** Dynamic floating virtual joystick tracking on lower-left canvas touch. */
let dynamicJoyPointerId: number | null = null;
let dynamicJoyOriginX = 0;
let dynamicJoyOriginY = 0;
let dynamicJoyMoveX = 0;
let dynamicJoyMoveZ = 0;
/** Touch 1x1 placement preview state + shared rotation angle. */
type PlacementRotation = 0 | 90 | 180 | 270;
interface PendingPlacement {
  kind: BuildSelection | 'deck';
  gx: number;
  gz: number;
  rotation: PlacementRotation;
  side?: BarricadeSide;
  valid: boolean;
}
let currentPlacementRotation: PlacementRotation = 0;
let pendingPlacement: PendingPlacement | null = null;
let lastBuiltInput: ClientInputState = {
  seq: 0,
  moveX: 0,
  moveZ: 0,
  diveDelta: 0,
  sprint: false,
  extractHold: false
};

function isLocalMode(): boolean {
  return transport?.kind === 'local';
}

function clearInputs(): void {
  codesDown.clear();
  keysDown.clear();
  pendingExtractTap = false;
  hud.resetInputs();
}

function triggerExtractTap(): void {
  if (!latestSnap || latestSnap.mode !== 'SEA_RAID' || !transport || paused) return;
  pendingExtractTap = true;
  inputSeq += 1;
  const inp = buildCurrentInput();
  inp.seq = inputSeq;
  inp.extractHold = true;
  lastBuiltInput = inp;
  transport.send({
    type: 'INPUT_FRAME',
    protocolVersion: PROTOCOL_VERSION,
    input: inp
  });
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

function showRenderFailurePanel(message: string): void {
  const panel = document.createElement('div');
  panel.className = 'render-failure-overlay';
  panel.innerHTML = `
    <div class="panel comic-panel modal-card render-failure-card">
      <h2 style="margin:0 0 8px;color:#f87171">⚠ 无法初始化 3D 画面</h2>
      <p>当前浏览器未能初始化 3D 画面（WebGL）。请启用硬件加速、更新浏览器，或尝试最新版 Chrome / Edge。</p>
      <p class="dim">本阶段不会提供第二套 2D 渲染器；依赖点击画面的建造与瞄准操作已禁用。</p>
      <div class="pause-actions">
        <button type="button" id="btn-render-retry" class="btn btn-warm btn-lg">重新加载</button>
        <button type="button" id="btn-render-help" class="btn">查看操作说明</button>
      </div>
      <details class="render-failure-details">
        <summary>错误详情</summary>
        <pre>webglActive: false
${message.replace(/</g, '&lt;')}</pre>
      </details>
    </div>
  `;
  document.body.appendChild(panel);
  panel.querySelector('#btn-render-retry')?.addEventListener('click', () => window.location.reload());
  panel.querySelector('#btn-render-help')?.addEventListener('click', () => hud.openHelp());
  hud.setRenderFailureMode(true);
}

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
  unsubscribeMsg?.();
  transport?.disconnect();
  transport = nextTransport;
  paused = false;
  hud.setPaused(false);

  unsubscribeMsg = nextTransport.onMessage((msg) => {
    if (msg.type === 'WORLD_SNAPSHOT') {
      // While paused, deliberately keep the last visible snapshot. This prevents a late
      // queued snapshot from making the HUD tick/simulation appear to advance behind the
      // pause overlay. Resuming accepts the next snapshot normally.
      if (paused) return;
      latestSnap = msg.snapshot;
      interpolator.pushSnapshot(msg.snapshot);
      if (msg.snapshot.mode !== 'SEA_RAID') {
        pendingExtractTap = false;
        disarmHook(false);
      }
    } else if (msg.type === 'EVENT_NOTICE') {
      hud.pushToast(msg.text, msg.level);
      if (msg.level === 'danger') audio.playAlert();
    } else if (msg.type === 'ERROR_NOTICE') {
      hud.pushToast(msg.text, 'danger');
      audio.playAlert();
    } else if (msg.type === 'RAID_RESULT') {
      lastResult = msg.summary;
      hud.showRaidResult(msg.summary);
    }
  });

  nextTransport.connect(hello);
  requestAnimationFrame(focusCanvas);
}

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
    onCreateTestAccount: (name, avatar, slot) => {
      const token = getOrCreateAuthToken(slot);
      const room = createLevel10TestSave('SOLO01', token);
      window.localStorage.setItem('sea_comeback_save_v2', JSON.stringify(room));
      connectTransport(new LocalLoopbackTransport(), {
        authToken: token,
        playerName: name,
        avatar,
        roomCode: 'SOLO01',
        createRoom: false
      });
      hud.pushToast('🎁 已生成 Lv.10 测试号：大本营 Lv.2、资源与设施已配好', 'success');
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
      pendingPlacement = null;
      hud.showPlacementConfirmBar(false);
      if (!kind) {
        renderer?.setWallGhost(null);
        renderer?.setBuildingGhost(null);
      }
    },
    onToggleWireMode: (active) => {
      if (!active) hud.setWireSource(null);
    },
    onRotatePlacement: () => {
      if (!pendingPlacement) {
        currentPlacementRotation = (((currentPlacementRotation + 90) % 360) as PlacementRotation);
        return;
      }
      if (isWallKind(pendingPlacement.kind) && latestSnap?.mode === 'SHELTER') {
        const sides = wallPlacementSides(
          latestSnap.shelter,
          pendingPlacement.kind,
          pendingPlacement.gx,
          pendingPlacement.gz
        );
        const order: BarricadeSide[] = sides.length > 0 ? sides : ['N', 'E', 'S', 'W'];
        const curIdx = pendingPlacement.side ? order.indexOf(pendingPlacement.side) : -1;
        pendingPlacement.side = order[(curIdx + 1) % order.length];
        pendingPlacement.valid = validateWallPlacement(
          latestSnap.shelter,
          pendingPlacement.kind,
          pendingPlacement.gx,
          pendingPlacement.gz,
          pendingPlacement.side,
          { checkCosts: false }
        ).ok;
      } else if (pendingPlacement.kind === 'barricade' && latestSnap?.mode === 'SHELTER') {
        const order: BarricadeSide[] = ['N', 'E', 'S', 'W'];
        const curIdx = pendingPlacement.side ? order.indexOf(pendingPlacement.side) : -1;
        pendingPlacement.side = order[(curIdx + 1) % order.length];
        pendingPlacement.valid = isExposedBarricadeSide(
          latestSnap.shelter,
          pendingPlacement.gx,
          pendingPlacement.gz,
          pendingPlacement.side
        );
      } else {
        pendingPlacement.rotation = (((pendingPlacement.rotation + 90) % 360) as PlacementRotation);
        currentPlacementRotation = pendingPlacement.rotation;
      }
      refreshPendingPlacementPreview();
    },
    onConfirmPlacement: () => {
      if (!pendingPlacement) return;
      executeConfirmedPlacement(pendingPlacement);
    },
    onCancelPlacement: () => {
      clearPendingPlacement();
    },
    onShelterStrikeAction: () => {
      const snap = latestSnap;
      if (!snap || snap.mode !== 'SHELTER' || !transport || paused) return;
      audio.playHarpoonFire();
      transport.send({
        type: 'BUILD_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'SHELTER_STRIKE',
        gx: 0,
        gz: 0
      });
    },
    onHookDragAim: (dx, dz) => {
      const snap = latestSnap;
      if (!renderer || !snap || snap.mode !== 'SEA_RAID' || paused) return;
      const target = computeDragAimTarget(snap, dx, dz);
      if (target) {
        renderer.setSalvageTarget({
          x: target.x,
          y: target.y,
          z: target.z,
          radius: SALVAGE_CONFIG.castRadiusMeters,
          valid: true
        });
      }
    },
    onHookDragCast: (dx, dz) => {
      const snap = latestSnap;
      if (!renderer || !snap || snap.mode !== 'SEA_RAID' || !transport || paused) return;
      const me = snap.raid?.players.find((pl) => pl.playerId === snap.youPlayerId);
      if (me?.hook.active) return;
      const target = computeDragAimTarget(snap, dx, dz);
      if (!target) return;
      audio.playHookFire();
      renderer.setSalvageTarget({
        x: target.x,
        y: target.y,
        z: target.z,
        radius: SALVAGE_CONFIG.castRadiusMeters,
        valid: true
      });
      transport.send({
        type: 'FIRE_HOOK',
        protocolVersion: PROTOCOL_VERSION,
        aimX: target.x,
        aimY: target.y,
        aimZ: target.z
      });
    },
    onDisconnect: () => {
      unsubscribeMsg?.();
      transport?.disconnect();
      transport = null;
      latestSnap = null;
      paused = false;
      clearDynamicJoystick();
      clearPendingPlacement();
      hud.setWireMode(false);
      disarmHook(false);
      hud.setPaused(false);
    },
    onResumeFromPause: () => setPaused(false),
    onQualityChange: (mode) => {
      renderer?.setQuality(mode);
    },
    onBuildingInspect: (kind, level, gx, gz) => {
      renderer?.showBuildingAttackRange(kind, level, gx, gz);
    },
    onBuildingInspectEnd: () => {
      renderer?.clearBuildingAttackRange();
    },
    onSaveNow: () => {      if (!transport) return;
      if (transport.kind !== 'local') {
        hud.pushToast('联机海域由服务器自动存档，无需手动保存', 'info');
        return;
      }
      const ok = transport.saveNow?.() ?? false;
      hud.pushToast(ok ? '💾 已保存当前进度到本地存档' : '存档失败：请重试', ok ? 'success' : 'warn');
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
} else {
  renderer.setOnBaseStageUpgraded((stage) => {
    audio.playBuild();
    hud.showBaseUpgradeBanner(stage);
  });
}

const codesDown = new Set<string>();
const keysDown = new Set<string>();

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
window.addEventListener('resize', handleViewportResize);
window.addEventListener('orientationchange', () => {
  handleViewportResize();
  setTimeout(handleViewportResize, 150);
});
window.visualViewport?.addEventListener('resize', handleViewportResize);
window.addEventListener('blur', () => {
  clearInputs();
  // First-run safety: losing the window must never leave a sticky input behind.
  if (paused === false && isLocalMode() && latestSnap?.mode === 'SEA_RAID') {
    // Keep playing; only the inputs are cleared. Hidden-tab pausing is handled below.
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    clearInputs();
    if (isLocalMode() && !paused) setPaused(true);
  }
});
window.addEventListener('compositionend', () => keysDown.clear());

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  const code = e.code || '';
  const k = (e.key || '').toLowerCase();

  if (code === 'Escape' || k === 'escape') {
    e.preventDefault();
    if (hud.isHelpOpen()) {
      hud.closeHelp();
      return;
    }
    if (hud.isPaused()) {
      setPaused(false);
      return;
    }
    if (hud.closeBuildingMenu()) return;
    if (hud.selectedBuildKind || hud.deckPlacementMode) {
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
    setPaused(true);
    return;
  }
  if (hud.isOverlayOpen()) return;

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
  if (code) codesDown.add(code);
  if (k && k !== 'process' && k !== 'unidentified') keysDown.add(k);

  if (latestSnap?.mode === 'SEA_RAID') {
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
  if (e.code) codesDown.delete(e.code);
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

function clearDynamicJoystick(): void {
  dynamicJoyPointerId = null;
  dynamicJoyMoveX = 0;
  dynamicJoyMoveZ = 0;
  hud.setDynamicJoystickState(false);
}

function clearPendingPlacement(): void {
  pendingPlacement = null;
  renderer?.setWallGhost(null);
  renderer?.setBuildingGhost(null);
  hud.showPlacementConfirmBar(false);
}

function getPlacementLabel(kind: BuildSelection | 'deck'): string {
  if (kind === 'deck') return '木筏甲板';
  if (kind === 'barricade') return '木栏栅';
  if (isWallKind(kind)) return WALL_DEFS[kind].name;
  return BUILDINGS[kind]?.name ?? String(kind);
}

function refreshPendingPlacementPreview(): void {
  if (!pendingPlacement || !renderer) {
    hud.showPlacementConfirmBar(false);
    return;
  }
  const p = pendingPlacement;
  if (isWallKind(p.kind)) {
    renderer.setBuildingGhost(null);
    renderer.setWallGhost(p.kind, p.gx, p.gz, p.side ?? 'N', p.valid);
  } else {
    renderer.setWallGhost(null);
    renderer.setBuildingGhost(
      p.kind === 'barricade' ? null : p.kind,
      p.gx,
      p.gz,
      p.rotation,
      p.valid
    );
  }
  const label = getPlacementLabel(p.kind);
  const status = p.valid ? '✓ 可建造' : '✕ 位置不可用';
  const dir = p.side ? `朝向:${p.side}` : `${p.rotation}°`;
  hud.showPlacementConfirmBar(true, `${label} (${p.gx},${p.gz}) · ${dir} · ${status}`);
}

function executeConfirmedPlacement(p: PendingPlacement): void {
  if (!transport || !latestSnap || latestSnap.mode !== 'SHELTER') return;
  if (!p.valid) {
    audio.playUiClick();
    hud.pushToast('当前预览位置不可放置，请点选其他格子或点击旋转', 'warn');
    return;
  }
  audio.playBuild();
  if (p.kind === 'deck') {
    transport.send({
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'EXPAND_TILE',
      gx: p.gx,
      gz: p.gz
    });
  } else if (isWallKind(p.kind)) {
    transport.send({
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'PLACE_WALL',
      gx: p.gx,
      gz: p.gz,
      wallKind: p.kind,
      side: p.side ?? 'N'
    });
  } else if (p.kind === 'barricade') {
    transport.send({
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'PLACE_BARRICADE',
      gx: p.gx,
      gz: p.gz,
      side: p.side ?? 'N'
    });
  } else {
    transport.send({
      type: 'BUILD_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'PLACE',
      gx: p.gx,
      gz: p.gz,
      kind: p.kind,
      rotation: p.rotation
    });
  }
  clearPendingPlacement();
  if (p.kind !== 'deck') hud.cancelBuildPlacement();
}

function findConeSnappedLoot(
  snap: AuthoritativeWorldSnapshot,
  px: number,
  py: number,
  pz: number,
  dirX: number,
  dirZ: number,
  range: number
): { x: number; y: number; z: number; tooDeep: boolean } | null {
  const dirLen = Math.hypot(dirX, dirZ);
  if (dirLen < 1e-4) return null;
  const ux = dirX / dirLen;
  const uz = dirZ / dirLen;
  let bestScore = Infinity;
  let chosen: { x: number; y: number; z: number; tooDeep: boolean } | null = null;
  for (const node of snap.raid?.lootNodes ?? []) {
    if (node.collected) continue;
    const vx = node.x - px;
    const vz = node.z - pz;
    const dist = Math.hypot(vx, vz);
    if (dist > range || dist < 0.4) continue;
    const dot = (vx * ux + vz * uz) / dist;
    if (dot < 0.78) continue;
    const score = dist * (1.25 - 0.35 * dot);
    if (score < bestScore) {
      bestScore = score;
      chosen = {
        x: node.x,
        y: node.y,
        z: node.z,
        tooDeep: Math.abs(node.y - py) > SALVAGE_CONFIG.verticalToleranceMeters
      };
    }
  }
  return chosen;
}

function computeDragAimTarget(
  snap: AuthoritativeWorldSnapshot,
  dx: number,
  dz: number
): { x: number; y: number; z: number } | null {
  const p = interpolator.getInterpolatedSelfPos();
  const range = GEAR_CONFIG.hookByLevel[snap.selfGear.hookLevel].range;
  const snapped = findConeSnappedLoot(snap, p.x, p.y, p.z, dx, dz, range);
  if (snapped && !snapped.tooDeep) {
    return { x: snapped.x, y: snapped.y, z: snapped.z };
  }
  const aimDist = Math.min(range * 0.85, 16);
  return {
    x: p.x + dx * aimDist,
    y: Math.min(0, p.y),
    z: p.z + dz * aimDist
  };
}

function castSalvageAt(clientX: number, clientY: number, isTouch = false): boolean {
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
  const range = GEAR_CONFIG.hookByLevel[latestSnap.selfGear.hookLevel].range;
  // Prefer the loot icon under the cursor/finger: enlarged 72px snap radius on touch.
  let lootTarget: { x: number; y: number; z: number } | null = null;
  let lootTooDeep = false;
  let bestPx = isTouch ? 72 : 32;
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
  const seaHit = renderer.screenToSeaPoint(clientX, clientY, aimPlaneY);
  if (!lootTarget && seaHit) {
    const snapped = findConeSnappedLoot(
      latestSnap,
      p.x,
      p.y,
      p.z,
      seaHit.x - p.x,
      seaHit.z - p.z,
      range
    );
    if (snapped) {
      lootTarget = { x: snapped.x, y: snapped.y, z: snapped.z };
      lootTooDeep = snapped.tooDeep;
    }
  }
  const hit = lootTarget ?? seaHit;
  if (!hit) return false;
  if (lootTooDeep) {
    hud.pushToast('物资在深处：按住 C 下潜贴近后再抛钩。', 'warn');
    return false;
  }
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

window.addEventListener('contextmenu', (e) => {
  if (latestSnap?.mode === 'SHELTER' && e.target === canvas && !hud.isOverlayOpen() && renderer) {
    e.preventDefault();
    const hitBody = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.85);
    const hitDeck = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.51);
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    let target: string | null = null;
    let best = 1.9;
    for (const h of [hitBody, hitDeck]) {
      if (!h) continue;
      for (const b of latestSnap.shelter.buildings) {
        const d = Math.hypot(h.x - b.gx * step, h.z - b.gz * step);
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
    }
    return;
  }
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
        'button, input, textarea, select, .joy-wrap, .drawer-panel, .modal-backdrop, .action-cluster, .controls-bottom, .hook-aim-bar, #btn-smart-salvage, #btn-cancel-hook, #hud-top, .top-hud, .panel, .ship-hp-layer, .tile-hp-layer, .floating-label-layer, .notice-stack, .toast'
      )
    ) {
      return;
    }
    if (castSalvageAt(e.clientX, e.clientY, e.pointerType === 'touch')) {
      e.preventDefault();
      e.stopPropagation();
    }
  },
  true
);

let lastHookMoveMs = 0;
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
    const now = performance.now();
    if (now - lastHookMoveMs < 32) return;
    lastHookMoveMs = now;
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

/** Prevent browser pinch/gesture zoom & canvas contextmenu on mobile touch. */
window.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });
window.addEventListener('gesturechange', (e) => e.preventDefault(), { passive: false });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

/** Dynamic floating left joystick move/up/cancel tracking. */
window.addEventListener('pointermove', (e) => {
  if (dynamicJoyPointerId !== e.pointerId) return;
  const maxR = 44;
  const dx = e.clientX - dynamicJoyOriginX;
  const dy = e.clientY - dynamicJoyOriginY;
  const dist = Math.hypot(dx, dy);
  const clamped = Math.min(dist, maxR);
  const scale = dist > 0.001 ? clamped / dist : 0;
  const kx = dx * scale;
  const ky = dy * scale;
  dynamicJoyMoveX = Math.max(-1, Math.min(1, kx / maxR));
  dynamicJoyMoveZ = Math.max(-1, Math.min(1, ky / maxR));
  hud.setDynamicJoystickState(true, dynamicJoyOriginX, dynamicJoyOriginY, kx, ky);
});

const stopDynamicJoystick = (e: PointerEvent) => {
  if (dynamicJoyPointerId === e.pointerId) {
    clearDynamicJoystick();
  }
};
window.addEventListener('pointerup', stopDynamicJoystick);
window.addEventListener('pointercancel', stopDynamicJoystick);

/** Hover preview for wall, deck, and building placement modes: exact model + green/red validity. */
let lastBuildMoveMs = 0;
window.addEventListener(
  'pointermove',
  (e) => {
    if (!renderer) return;
    const snap = latestSnap;
    if (!snap || snap.mode !== 'SHELTER' || paused || hud.isOverlayOpen()) {
      renderer.setWallGhost(null);
      if (!pendingPlacement) renderer.setBuildingGhost(null);
      return;
    }
    if (pendingPlacement) return;
    const selection = hud.selectedBuildKind;
    const isDeck = hud.deckPlacementMode;
    if (!selection && !isDeck) {
      renderer.setWallGhost(null);
      renderer.setBuildingGhost(null);
      return;
    }
    const now = performance.now();
    if (now - lastBuildMoveMs < 32) return;
    lastBuildMoveMs = now;
    const target = e.target instanceof Element ? e.target : null;
    if (
      target?.closest(
        'button, input, textarea, select, .joy-wrap, .drawer-panel, .modal-backdrop, .action-cluster, .controls-bottom, .build-placement-bar, .placement-confirm-bar'
      )
    ) {
      renderer.setWallGhost(null);
      renderer.setBuildingGhost(null);
      return;
    }
    if (isDeck) {
      renderer.setWallGhost(null);
      const hit = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.24);
      if (!hit) {
        renderer.setBuildingGhost(null);
        return;
      }
      const { gx, gz } = renderer.worldToRaftGrid(hit.x, hit.z);
      const waterBlocked = (snap.shelter.walls ?? []).some(
        (w) => WALL_DEFS[w.kind]?.footprint === 'water_cell' && w.gx === gx && w.gz === gz
      );
      const valid = isAdjacentToRaft(snap.shelter, gx, gz) && !waterBlocked;
      renderer.setBuildingGhost('deck', gx, gz, 0, valid);
      return;
    }
    if (selection && isWallKind(selection)) {
      renderer.setBuildingGhost(null);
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
      return;
    }
    if (selection && selection !== 'barricade') {
      renderer.setWallGhost(null);
      const hit = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.51);
      if (!hit) {
        renderer.setBuildingGhost(null);
        return;
      }
      const { gx, gz } = renderer.worldToRaftGrid(hit.x, hit.z);
      const valid = validateBuildingPlacement(snap.shelter, selection, gx, gz, {
        checkCosts: false
      }).ok;
      renderer.setBuildingGhost(selection, gx, gz, currentPlacementRotation, valid);
    }
  },
  { passive: true }
);

canvas.addEventListener('dblclick', (e) => {
  if (!renderer || latestSnap?.mode !== 'SHELTER' || paused || hud.isOverlayOpen()) return;
  e.preventDefault();
  const shown = renderer.toggleDurabilityBars(6);
  hud.pushToast(shown ? '甲板不再显示耐久；建筑耐久请右键建筑查看' : '耐久显示已关闭', 'info');
});

canvas.addEventListener('pointerdown', (e) => {
  audio.unlock();
  focusCanvas();
  if (
    e.pointerType === 'touch' &&
    latestSnap?.mode === 'SHELTER' &&
    !paused &&
    !hud.isOverlayOpen() &&
    renderer
  ) {
    const now = performance.now();
    if (
      now - lastDurabilityTapAt < 340 &&
      Math.hypot(e.clientX - lastDurabilityTapX, e.clientY - lastDurabilityTapY) < 34
    ) {
      const shown = renderer.toggleDurabilityBars(6);
      hud.pushToast(shown ? '甲板不再显示耐久；建筑耐久请右键建筑查看' : '耐久显示已关闭', 'info');
      lastDurabilityTapAt = 0;
    } else {
      lastDurabilityTapAt = now;
      lastDurabilityTapX = e.clientX;
      lastDurabilityTapY = e.clientY;
    }
  }
  if (!latestSnap || !transport || e.button !== 0 || paused || hud.isOverlayOpen()) return;
  if (!renderer) return;

  const isTouch = e.pointerType === 'touch';
  if (
    isTouch &&
    e.clientX < window.innerWidth * 0.48 &&
    e.clientY > window.innerHeight * 0.32 &&
    !hud.selectedBuildKind &&
    !hud.deckPlacementMode &&
    !hud.demolishMode &&
    !hud.wireMode &&
    !hookArmed
  ) {
    dynamicJoyPointerId = e.pointerId;
    dynamicJoyOriginX = e.clientX;
    dynamicJoyOriginY = e.clientY;
    dynamicJoyMoveX = 0;
    dynamicJoyMoveZ = 0;
    hud.setDynamicJoystickState(true, e.clientX, e.clientY, 0, 0);
    return;
  }

  if (latestSnap.mode === 'SEA_RAID') {
    // Capture-phase handles clicks on HUD panels (click-through); a direct canvas press is
    // handled here so a normal click casts exactly one hook.
    if (hookArmed) castSalvageAt(e.clientX, e.clientY, isTouch);
    return;
  } else if (latestSnap.mode === 'SHELTER' && hud.wireMode) {
    const hitBody = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.85);
    const hitDeck = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.51);
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const candidates = [hitBody, hitDeck].filter(
      (h): h is NonNullable<typeof h> => h !== null
    );
    let picked = null as (typeof latestSnap.shelter.buildings)[number] | null;
    let bestDist = 1.9;
    for (const h of candidates) {
      for (const b of latestSnap.shelter.buildings) {
        if (b.hp <= 0) continue;
        const d = Math.hypot(h.x - b.gx * step, h.z - b.gz * step);
        if (d < bestDist) {
          bestDist = d;
          picked = b;
        }
      }
    }
    if (!picked) return;
    const ports = getBuildingUtilityPorts(picked.kind);
    if (!ports.powerSource && !ports.powerConsumer && !ports.waterSource && !ports.waterConsumer) {
      audio.playUiClick();
      hud.pushToast(`${BUILDINGS[picked.kind]?.name ?? picked.kind} 不支持水电连线`, 'warn');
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
        const d = Math.hypot(h.x - b.gx * step, h.z - b.gz * step);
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
    const waterBlocked = (latestSnap.shelter.walls ?? []).some(
      (w) => WALL_DEFS[w.kind]?.footprint === 'water_cell' && w.gx === gx && w.gz === gz
    );
    const adjacent = isAdjacentToRaft(latestSnap.shelter, gx, gz);
    if (isTouch) {
      audio.playUiClick();
      pendingPlacement = {
        kind: 'deck',
        gx,
        gz,
        rotation: 0,
        valid: adjacent && !waterBlocked
      };
      refreshPendingPlacementPreview();
      return;
    }
    if (!adjacent) {
      audio.playUiClick();
      hud.pushToast('只能贴着已有甲板的四邻水面铺设', 'warn');
      return;
    }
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
  } else if (latestSnap.mode === 'SHELTER' && hud.selectedBuildKind) {
    const selection = hud.selectedBuildKind;
    // Modular walls: click the rim (or an adjacent water cell) and the facing side auto-picks.
    if (isWallKind(selection)) {
      const water = WALL_DEFS[selection].footprint === 'water_cell';
      // Use a plane just above the water for both cases: solid walls may auto-lay a deck.
      const hit = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.24);
      if (!hit) return;
      const { gx, gz } = renderer.worldToRaftGrid(hit.x, hit.z);
      const pickedSide = pickWallSide(selection, gx, gz, hit.x, hit.z, latestSnap.shelter);
      const side = pickedSide ?? 'N';
      const check = pickedSide
        ? validateWallPlacement(latestSnap.shelter, selection, gx, gz, side, {
            checkCosts: false
          })
        : { ok: false, reason: '此处无法部署围墙' };
      if (isTouch) {
        audio.playUiClick();
        pendingPlacement = {
          kind: selection,
          gx,
          gz,
          rotation: 0,
          side,
          valid: check.ok
        };
        refreshPendingPlacementPreview();
        return;
      }
      if (!pickedSide) {
        audio.playUiClick();
        hud.pushToast(
          water
            ? '水面拒马必须紧贴甲板外缘的水面部署'
            : '请点临水甲板边缘或相邻水面；建在水面会自动铺板并消耗两种材料',
          'warn'
        );
        return;
      }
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
      if (hud.selectedBuildKind === 'barricade') {
        const step = RAFT_GRID_CONFIG.tileSizeMeters;
        const dx = hit.x - gx * step;
        const dz = hit.z - gz * step;
        const preferred = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'E' : 'W') : (dz > 0 ? 'S' : 'N');
        const sides = [preferred, 'N', 'E', 'S', 'W'] as const;
        const side = sides.find((s) => isExposedBarricadeSide(latestSnap!.shelter, gx, gz, s)) ?? 'N';
        if (isTouch) {
          audio.playUiClick();
          pendingPlacement = {
            kind: 'barricade',
            gx,
            gz,
            rotation: 0,
            side,
            valid: hasDeck && isExposedBarricadeSide(latestSnap.shelter, gx, gz, side)
          };
          refreshPendingPlacementPreview();
          return;
        }
        if (hasDeck) {
          audio.playBuild();
          transport.send({
            type: 'BUILD_ACTION',
            protocolVersion: PROTOCOL_VERSION,
            action: 'PLACE_BARRICADE',
            gx,
            gz,
            side
          });
          hud.cancelBuildPlacement();
        }
        return;
      }
      const valid = validateBuildingPlacement(
        latestSnap.shelter,
        hud.selectedBuildKind as BuildingKind,
        gx,
        gz,
        { checkCosts: false }
      ).ok;
      if (isTouch) {
        audio.playUiClick();
        pendingPlacement = {
          kind: hud.selectedBuildKind as BuildingKind,
          gx,
          gz,
          rotation: currentPlacementRotation,
          valid
        };
        refreshPendingPlacementPreview();
        return;
      }
      if (hasDeck) {
        audio.playBuild();
        transport.send({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'PLACE',
          gx,
          gz,
          kind: hud.selectedBuildKind as BuildingKind,
          rotation: currentPlacementRotation
        });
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
    renderer.adjustZoom(e.deltaY * 0.0008);
  },
  { passive: false }
);

let prevFrameMs = performance.now();
let netSendAccum = 0;

function buildCurrentInput(): ClientInputState {
  if (paused) {
    hud.extractHoldInput = false;
    clearDynamicJoystick();
    return {
      seq: inputSeq,
      moveX: 0,
      moveZ: 0,
      diveDelta: 0,
      sprint: false,
      extractHold: false
    };
  }
  let mx = hud.touchMoveX + dynamicJoyMoveX;
  let mz = hud.touchMoveZ + dynamicJoyMoveZ;
  if (isPressed('KeyW', 'w') || isPressed('ArrowUp', 'arrowup')) mz -= 1;
  if (isPressed('KeyS', 's') || isPressed('ArrowDown', 'arrowdown')) mz += 1;
  if (isPressed('KeyA', 'a') || isPressed('ArrowLeft', 'arrowleft')) mx -= 1;
  if (isPressed('KeyD', 'd') || isPressed('ArrowRight', 'arrowright')) mx += 1;

  let diveDelta = hud.touchDive;
  if (isPressed('Space', ' ')) diveDelta += 1;
  if (isPressed('KeyC', 'c')) diveDelta -= 1;

  const sprint =
    hud.touchSprint || isPressed('ShiftLeft', 'shift') || isPressed('ShiftRight', 'shift');

  const extractHold = pendingExtractTap || hud.touchExtract || isPressed('KeyR', 'r');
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

function frame(nowMs: number): void {
  const rawDt = Math.max(0.001, (nowMs - prevFrameMs) / 1000);
  const simDt = Math.min(0.1, rawDt);
  const renderDt = Math.min(0.05, rawDt);
  prevFrameMs = nowMs;

  const inp = buildCurrentInput();
  lastBuiltInput = inp;

  netSendAccum += simDt;
  if (!paused && transport && netSendAccum >= 0.05) {
    netSendAccum = Math.min(0.05, netSendAccum - 0.05);
    inputSeq += 1;
    inp.seq = inputSeq;
    lastBuiltInput = inp;
    transport.send({
      type: 'INPUT_FRAME',
      protocolVersion: PROTOCOL_VERSION,
      input: inp
    });
    pendingExtractTap = false;
  }

  transport?.stepLocal?.(simDt);
  if (!paused) interpolator.stepLocalPrediction(inp, simDt);

  if (!pendingPlacement && (!hud.selectedBuildKind || !isWallKind(hud.selectedBuildKind))) {
    renderer?.setWallGhost(null);
  }
  if (!pendingPlacement && !hud.selectedBuildKind && !hud.deckPlacementMode) {
    renderer?.setBuildingGhost(null);
  }
  renderer?.setFloatingLabelsVisible(!hud.isDrawerOpen());

  renderer?.render(
    latestSnap,
    interpolator,
    renderDt,
    hud.selectedBuildKind !== null || hud.isBuildDrawerOpen() || hud.deckPlacementMode,
    hud.demolishMode,
    hud.selectedBuildKind,
    hud.deckPlacementMode,
    hud.wireMode,
    hud.wireSourceUid
  );
  hud.update(latestSnap);

  requestAnimationFrame(frame);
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
  }
};

requestAnimationFrame(frame);
