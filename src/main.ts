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
import { ClientHud } from './client/ui/clientHud.ts';
import { PROTOCOL_VERSION } from './shared/protocol/messages.ts';
import { RAFT_GRID_CONFIG } from './shared/config/buildings.ts';
import { GEAR_CONFIG } from './shared/config/timeAndSurvival.ts';
import { isAdjacentToRaft } from './shared/sim/shelterSim.ts';
import type { AuthoritativeWorldSnapshot, ClientInputState, RaidResultSummary } from './shared/types.ts';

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
const renderer = new SceneRenderer(canvas);
const interpolator = new SnapshotInterpolator();

let transport: GameTransport | null = null;
let unsubscribeMsg: (() => void) | null = null;
let latestSnap: AuthoritativeWorldSnapshot | null = null;
let lastResult: RaidResultSummary | null = null;
let inputSeq = 1;
let lastPingSentAt = 0;

function focusCanvas(): void {
  if (
    document.activeElement instanceof HTMLInputElement ||
    document.activeElement instanceof HTMLTextAreaElement
  ) {
    return;
  }
  canvas.focus({ preventScroll: true });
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

  unsubscribeMsg = nextTransport.onMessage((msg) => {
    if (msg.type === 'WORLD_SNAPSHOT') {
      latestSnap = msg.snapshot;
      interpolator.pushSnapshot(msg.snapshot);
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
    onFireHookAction: () => {
      const snap = latestSnap;
      if (!snap || snap.mode !== 'SEA_RAID' || !transport) return;
      const p = interpolator.getPredictedSelfPos();
      const hookSpec = GEAR_CONFIG.hookByLevel[snap.selfGear.hookLevel];
      // Aim toward nearest uncollected loot node within hook range, else ahead
      let aimX = p.x + Math.sin(p.facingAngle) * Math.min(18, hookSpec.range * 0.7);
      let aimY = p.y;
      let aimZ = p.z + Math.cos(p.facingAngle) * Math.min(18, hookSpec.range * 0.7);
      if (snap.raid) {
        let bestD = hookSpec.range + 3;
        for (const n of snap.raid.lootNodes) {
          if (n.collected) continue;
          const d = Math.hypot(n.x - p.x, n.y - p.y, n.z - p.z);
          if (d < bestD) {
            bestD = d;
            aimX = n.x;
            aimY = n.y;
            aimZ = n.z;
          }
        }
      }
      transport.send({
        type: 'FIRE_HOOK',
        protocolVersion: PROTOCOL_VERSION,
        aimX,
        aimY,
        aimZ
      });
    },
    onFireWeaponAction: () => {
      const snap = latestSnap;
      if (!snap || snap.mode !== 'SEA_RAID' || !transport) return;
      const p = interpolator.getPredictedSelfPos();
      let aimX = p.x + Math.sin(p.facingAngle) * 20;
      let aimY = p.y;
      let aimZ = p.z + Math.cos(p.facingAngle) * 20;
      if (snap.raid) {
        let bestD = 42;
        for (const pir of snap.raid.pirates) {
          const d = Math.hypot(pir.x - p.x, pir.z - p.z);
          if (d < bestD) {
            bestD = d;
            aimX = pir.x;
            aimY = 0.5;
            aimZ = pir.z;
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
    },
    onSelectBuildKind: () => undefined,
    onDisconnect: () => {
      unsubscribeMsg?.();
      transport?.disconnect();
      transport = null;
      latestSnap = null;
    }
  },
  initialSlot,
  initialWsUrl
);

const codesDown = new Set<string>();
const keysDown = new Set<string>();

function isPressed(code: string, key: string): boolean {
  return codesDown.has(code) || keysDown.has(key);
}

window.addEventListener('resize', () => renderer.resize());
window.addEventListener('blur', () => {
  codesDown.clear();
  keysDown.clear();
});
window.addEventListener('compositionend', () => keysDown.clear());

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  const code = e.code || '';
  const k = (e.key || '').toLowerCase();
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
      transport?.send({ type: 'PICKUP_NEARBY', protocolVersion: PROTOCOL_VERSION });
      audio.playCollect();
    } else if (code === 'KeyF' || k === 'f') {
      (document.getElementById('btn-fire-weapon') as HTMLButtonElement | null)?.click();
    }
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code) codesDown.delete(e.code);
  if (e.key) keysDown.delete(e.key.toLowerCase());
});

canvas.addEventListener('pointerdown', (e) => {
  audio.unlock();
  focusCanvas();
  if (!latestSnap || !transport || e.button !== 0) return;

  if (latestSnap.mode === 'SEA_RAID') {
    const p = interpolator.getPredictedSelfPos();
    const hit = renderer.screenToSeaPoint(e.clientX, e.clientY, p.y);
    if (hit) {
      audio.playHookFire();
      transport.send({
        type: 'FIRE_HOOK',
        protocolVersion: PROTOCOL_VERSION,
        aimX: hit.x,
        aimY: p.y,
        aimZ: hit.z
      });
    }
  } else if (latestSnap.mode === 'SHELTER' && hud.demolishMode) {
    const hitBody = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.85);
    const hitDeck = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.51);
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const candidates = [hitBody, hitDeck].filter((h): h is NonNullable<typeof h> => h !== null);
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
    if (targetUid) {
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
  } else if (latestSnap.mode === 'SHELTER' && (hud.selectedBuildKind || hud.isBuildDrawerOpen())) {
    const hit = renderer.screenToSeaPoint(e.clientX, e.clientY, 0.51);
    if (hit) {
      const { gx, gz } = renderer.worldToRaftGrid(hit.x, hit.z);
      if (isAdjacentToRaft(latestSnap.shelter, gx, gz)) {
        audio.playBuild();
        transport.send({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'EXPAND_TILE',
          gx,
          gz
        });
      } else if (hud.selectedBuildKind) {
        audio.playBuild();
        transport.send({
          type: 'BUILD_ACTION',
          protocolVersion: PROTOCOL_VERSION,
          action: 'PLACE',
          gx,
          gz,
          kind: hud.selectedBuildKind
        });
      }
    }
  }
});

canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    renderer.adjustZoom(e.deltaY * 0.0008);
  },
  { passive: false }
);

let prevFrameMs = performance.now();
let netSendAccum = 0;

function buildCurrentInput(): ClientInputState {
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

  return {
    seq: inputSeq,
    moveX: Math.max(-1, Math.min(1, mx)),
    moveZ: Math.max(-1, Math.min(1, mz)),
    diveDelta: Math.max(-1, Math.min(1, diveDelta)),
    sprint,
    extractHold: false
  };
}

function frame(nowMs: number): void {
  const realDt = Math.min(0.1, Math.max(0.001, (nowMs - prevFrameMs) / 1000));
  prevFrameMs = nowMs;

  const inp = buildCurrentInput();
  interpolator.stepLocalPrediction(inp, realDt);

  netSendAccum += realDt;
  if (transport && netSendAccum >= 0.05) {
    netSendAccum = 0;
    inputSeq += 1;
    inp.seq = inputSeq;
    transport.send({
      type: 'INPUT_FRAME',
      protocolVersion: PROTOCOL_VERSION,
      input: inp
    });
  }

  transport?.stepLocal?.(realDt);

  renderer.render(
    latestSnap,
    interpolator,
    realDt,
    hud.selectedBuildKind !== null || hud.isBuildDrawerOpen(),
    hud.demolishMode
  );
  hud.update(latestSnap);
  void lastPingSentAt;

  requestAnimationFrame(frame);
}

// Diagnostic hook for Playwright E2E and live inspection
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
  get diagnostics() {
    return renderer.getDiagnostics();
  }
};

requestAnimationFrame(frame);
