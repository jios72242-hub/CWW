import type { ClientHud } from './clientHud.ts';
import { normalizeRoomCode } from '../../shared/protocol/messages.ts';
import { migrateSaveData } from '../../shared/save/saveMigration.ts';
import type { AvatarStyleId } from '../../shared/types.ts';
import { AVATAR_PORTRAIT_URLS, HERO_SCENE_URL, TUB_BOAT_ICON_URL } from './comicIcons.ts';
import { hapticsSupported, isHapticsEnabled, setHapticsEnabled, vibrate } from './haptics.ts';

export type LobbyViewHost = Pick<ClientHud, 'audio' | 'cb' | 'chosenAvatar' | 'chosenSlot' | 'highlightSelectedSlot' | 'inLobby' | 'lobbyEl' | 'pushToast' | 'qualityDiagAtMs' | 'refreshLobbySaveSummary' | 'root' | 'wsUrlDefault'>;

export function buildLobbyDom(self: LobbyViewHost): void {
  self.lobbyEl = document.createElement('div');
  self.lobbyEl.className = 'modal-backdrop';
  self.lobbyEl.innerHTML = `
    <div class="panel comic-panel lobby-card interactive">
      <div class="hero-banner-wrap">
        <img src="${HERO_SCENE_URL}" alt="海上翻身" class="hero-banner-img" />
        <div class="hero-banner-overlay">
          <span class="chip chip-gold">海上搜打撤 · 海上工坊版</span>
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
          <button type="button" id="btn-quality-auto" class="btn btn-sm quality-btn">自动调节</button>
        </div>
        <div id="quality-diag" class="dim quality-diag"></div>
      </div>

      <div class="form-row">
        <label>触觉反馈（钩爪命中 / 开火 / 撞击 / 升级完成时短震）</label>
        <div class="quality-row">
          <button type="button" id="btn-haptics" class="btn btn-sm quality-btn">震动反馈</button>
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
        <input id="input-ws-url" class="text-input" value="${self.wsUrlDefault}" />
      </div>
      <div class="ws-actions">
        <button type="button" id="btn-create-room" class="btn btn-primary">创建房间（生成6位房间码）</button>
        <div class="join-group">
          <input id="input-room-code" class="text-input code-input" maxlength="10" placeholder="输入房间码" autocapitalize="characters" autocomplete="off" />
          <button type="button" id="btn-join-room" class="btn btn-ok">加入房间</button>
        </div>
      </div>
      <p id="lobby-net-msg" class="lobby-net-msg" role="status" aria-live="polite" hidden></p>
    </div>
  `;
  self.root.appendChild(self.lobbyEl);
  self.refreshLobbySaveSummary();
}

export function bindLobbyEvents(self: LobbyViewHost): void {
  self.lobbyEl.querySelector('#avatar-picker')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('.avatar-card');
    if (!btn?.dataset.avatar) return;
    self.chosenAvatar = btn.dataset.avatar as AvatarStyleId;
    self.lobbyEl.querySelectorAll('.avatar-card').forEach((c) => c.classList.remove('selected'));
    btn.classList.add('selected');
  });

  self.lobbyEl.querySelector('#slot-picker')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('.slot-btn');
    if (!btn?.dataset.slot) return;
    self.chosenSlot = btn.dataset.slot;
    self.highlightSelectedSlot();
  });

  const readName = () =>
    (self.lobbyEl.querySelector('#input-player-name') as HTMLInputElement).value.trim() || '拾荒船长';
  const readWs = () =>
    (self.lobbyEl.querySelector('#input-ws-url') as HTMLInputElement).value.trim() || self.wsUrlDefault;
  const readCode = () =>
    (self.lobbyEl.querySelector('#input-room-code') as HTMLInputElement).value;

  const qualityButtons = [
    self.lobbyEl.querySelector('#btn-quality-hd') as HTMLButtonElement | null,
    self.lobbyEl.querySelector('#btn-quality-smooth') as HTMLButtonElement | null
  ];
  const applyQualityUi = (mode: 'hd' | 'smooth') => {
    qualityButtons.forEach((b) => b?.classList.toggle('btn-warm', b?.dataset.quality === mode));
  };
  const setQuality = (mode: 'hd' | 'smooth') => {
    localStorage.setItem('cww.quality', mode);
    applyQualityUi(mode);
    self.cb.onQualityChange?.(mode);
  };
  const initialQuality = localStorage.getItem('cww.quality') === 'smooth' ? 'smooth' : 'hd';
  applyQualityUi(initialQuality);
  self.cb.onQualityChange?.(initialQuality);
  qualityButtons.forEach((b) => b?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    self.audio.unlock();
    self.audio.playUiClick();
    const mode = b.dataset.quality === 'smooth' ? 'smooth' : 'hd';
    setQuality(mode);
  }));

  const autoBtn = self.lobbyEl.querySelector('#btn-quality-auto') as HTMLButtonElement | null;
  let autoEnabled = localStorage.getItem('cww.qualityAuto') !== '0';
  const applyAutoUi = () => autoBtn?.classList.toggle('btn-warm', autoEnabled);
  const setAuto = (enabled: boolean) => {
    autoEnabled = enabled;
    localStorage.setItem('cww.qualityAuto', enabled ? '1' : '0');
    applyAutoUi();
    self.cb.onAutoQualityChange?.(enabled);
  };
  applyAutoUi();
  self.cb.onAutoQualityChange?.(autoEnabled);

  const hapticsBtn = self.lobbyEl.querySelector('#btn-haptics') as HTMLButtonElement | null;
  if (hapticsBtn) {
    if (!hapticsSupported()) {
      hapticsBtn.style.display = 'none';
    } else {
      const applyHapticsUi = () => hapticsBtn.classList.toggle('btn-warm', isHapticsEnabled());
      applyHapticsUi();
      hapticsBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        self.audio.unlock();
        const next = !isHapticsEnabled();
        setHapticsEnabled(next);
        applyHapticsUi();
        if (next) vibrate('tap');
        self.audio.playUiClick();
      });
    }
  }

  autoBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    self.audio.unlock();
    self.audio.playUiClick();
    setAuto(!autoEnabled);
  });

  self.lobbyEl.querySelector('#btn-play-solo')?.addEventListener('click', () => {
    self.audio.unlock();
    self.audio.playUiClick();
    self.inLobby = false;
    self.cb.onConnectSolo(readName(), self.chosenAvatar, self.chosenSlot);
  });

  self.lobbyEl.querySelector('#btn-load-save')?.addEventListener('click', () => {
    self.audio.unlock();
    self.audio.playUiClick();
    self.inLobby = false;
    self.cb.onConnectSolo(readName(), self.chosenAvatar, self.chosenSlot);
  });

  self.lobbyEl.querySelector('#btn-export-save')?.addEventListener('click', () => {
    self.audio.unlock();
    self.audio.playUiClick();
    const raw = window.localStorage.getItem('sea_comeback_save_v2');
    if (!raw) return;
    const blob = new Blob([raw], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `海上翻身-存档-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  });

  const importInput = self.lobbyEl.querySelector('#input-import-save') as HTMLInputElement | null;
  self.lobbyEl.querySelector('#btn-import-save')?.addEventListener('click', () => {
    self.audio.unlock();
    self.audio.playUiClick();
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
      const res = self.cb.onImportSave?.(raw, readName(), self.chosenAvatar, self.chosenSlot);
      if (res?.ok) {
        self.inLobby = false;
      } else {
        const info = self.lobbyEl.querySelector('#lobby-save-info');
        if (info) info.textContent = `导入失败：${res?.error ?? '存档格式无效'}`;
      }
    };
    reader.readAsText(file, 'utf-8');
  });
  self.lobbyEl.querySelector('#btn-delete-save-lobby')?.addEventListener('click', () => {
    self.audio.unlock();
    self.audio.playUiClick();
    if (!window.confirm('确定删除本地存档并重新开始吗？此操作不可撤销。')) return;
    self.cb.onDeleteSave?.();
  });

  self.lobbyEl.querySelector('#btn-create-room')?.addEventListener('click', () => {
    self.audio.unlock();
    self.audio.playUiClick();
    showLobbyMessage(self, null);
    self.inLobby = false;
    self.cb.onConnectWs(readWs(), readName(), self.chosenAvatar, self.chosenSlot, true);
  });

  self.lobbyEl.querySelector('#btn-join-room')?.addEventListener('click', () => {
    self.audio.unlock();
    self.audio.playUiClick();
    const code = normalizeRoomCode(readCode());
    if (!code) {
      showLobbyMessage(self, '房间码只能是 3–8 位字母或数字', 'warn');
      return;
    }
    showLobbyMessage(self, null);
    self.inLobby = false;
    self.cb.onConnectWs(readWs(), readName(), self.chosenAvatar, self.chosenSlot, false, code);
  });

}

/**
 * One status line under the multiplayer buttons. Toasts live in the in-game HUD, which is hidden
 * on this screen, so refusals (unknown room, room full, server busy) are shown here instead.
 */
export function showLobbyMessage(
  self: Pick<LobbyViewHost, 'lobbyEl'>,
  text: string | null,
  level: 'info' | 'warn' | 'danger' = 'danger'
): void {
  const el = self.lobbyEl?.querySelector<HTMLElement>('#lobby-net-msg');
  if (!el) return;
  el.hidden = !text;
  el.textContent = text ?? '';
  el.dataset.level = level;
}

export function highlightSelectedSlot(self: LobbyViewHost): void {
  self.lobbyEl.querySelectorAll<HTMLElement>('.slot-btn').forEach((b) => {
    b.classList.toggle('btn-warm', b.dataset.slot === self.chosenSlot);
  });
}

export function refreshLobbySaveSummary(self: LobbyViewHost): void {
  const info = self.lobbyEl.querySelector('#lobby-save-info');
  const loadBtn = self.lobbyEl.querySelector<HTMLButtonElement>('#btn-load-save');
  const delBtn = self.lobbyEl.querySelector<HTMLButtonElement>('#btn-delete-save-lobby');
  const exportBtn = self.lobbyEl.querySelector<HTMLButtonElement>('#btn-export-save');
  let save = null;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem('sea_comeback_save_v2');
    if (raw) save = migrateSaveData(JSON.parse(raw), 'SOLO01');
  } catch {
    save = null;
  }
  if (!info || !loadBtn || !delBtn) return;
  if (!save) {
    info.textContent = raw
      ? '本地存档：已损坏，无法读取（可先导出原文件；开始单人游戏会另存备份并新开一局）'
      : '本地存档：暂无（开始单人游戏会自动创建）';
    loadBtn.disabled = true;
    delBtn.disabled = !raw;
    if (exportBtn) exportBtn.disabled = !raw;
    return;
  }
  const p = save.shelter.progression;
  const when = save.savedAtMs ? new Date(save.savedAtMs).toLocaleString() : '未知时间';
  info.textContent = `本地存档：Lv.${p.level} · 大本营Lv.${p.campLevel} · ${save.shelter.tiles.length}块甲板 · ${when}`;
  loadBtn.disabled = false;
  delBtn.disabled = false;
  if (exportBtn) exportBtn.disabled = false;
}

export function setRenderFailureMode(self: LobbyViewHost, failed: boolean): void {
  for (const sel of [
    '#btn-tab-build',
    '#btn-demolish-mode',
    '#btn-fire-hook',
    '#btn-fire-weapon',
    '#btn-pickup'
  ]) {
    const el = self.root.querySelector<HTMLButtonElement>(sel);
    if (el) {
      el.disabled = failed;
      el.classList.toggle('btn-render-disabled', failed);
    }
  }
}

export function refreshQualityDiagnostics(self: LobbyViewHost): void {
  const now = performance.now();
  if (now - self.qualityDiagAtMs < 1000) return;
  self.qualityDiagAtMs = now;
  const el = self.lobbyEl.querySelector('#quality-diag');
  if (!el) return;
  const stats = self.cb.getQualityStats?.();
  el.textContent = stats
    ? `当前渲染倍率 ${stats.pixelRatio.toFixed(2)}×（上限 ${stats.targetPixelRatio.toFixed(2)}×）· ${Math.round(stats.fps)} FPS`
    : '';
}
