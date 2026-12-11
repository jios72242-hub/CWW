import type { ClientHud } from './clientHud.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol/messages.ts';
import { HOOK_SLING_ICON_URL, HUD_SVGS, TUB_BOAT_ICON_URL, WEAPON_ICON_URLS } from './comicIcons.ts';

export type MobileControlsHost = Pick<ClientHud, 'audio' | 'cachedJoyRect' | 'cb' | 'controlsEl' | 'extractHoldInput' | 'joyActivePid' | 'joyKnob' | 'joyTouchActive' | 'joyTouchId' | 'returnHoldBtn' | 'shelterStrikeBtn' | 'touchDive' | 'touchExtract' | 'touchMoveX' | 'touchMoveZ' | 'touchSprint'>;

export function controlsHtml(): string {
  return `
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
        <button type="button" id="btn-repair-all" class="btn btn-sm btn-ok" data-testid="btn-repair-all" style="display:none">🔧 一键修复</button>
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
            ${HUD_SVGS.pickup}<span id="collect-all-label">收取</span>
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
}

export function bindMobileControls(self: MobileControlsHost): void {
  self.controlsEl.querySelector('#btn-smart-salvage')?.addEventListener('click', (e) => {
    e.stopPropagation();
    self.audio.unlock();
    self.cb.onSmartSalvageAction();
  });

  self.controlsEl.querySelector('#btn-cancel-hook')?.addEventListener('click', (e) => {
    e.stopPropagation();
    self.audio.unlock();
    self.audio.playUiClick();
    self.cb.onCancelHookAction();
  });

  self.controlsEl.querySelector('#btn-fire-hook')?.addEventListener('click', () => {
    self.audio.unlock();
    self.cb.onToggleHookAction();
  });

  self.controlsEl.querySelector('#btn-fire-weapon')?.addEventListener('click', () => {
    self.audio.unlock();
    self.cb.onFireWeaponAction();
  });

  self.shelterStrikeBtn.addEventListener('click', () => {
    self.audio.unlock();
    self.audio.playUiClick();
    self.cb.onShelterStrikeAction?.();
  });

  self.controlsEl.querySelector('#btn-pickup')?.addEventListener('click', () => {
    self.audio.unlock();
    self.audio.playCollect();
    self.cb.onSend({ type: 'PICKUP_NEARBY', protocolVersion: PROTOCOL_VERSION });
  });

  const bindHoldDive = (selector: string, val: number) => {
    const btn = self.controlsEl.querySelector(selector) as HTMLElement | null;
    if (!btn) return;
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      self.touchDive = val;
      btn.classList.add('btn-warm');
    });
    const stop = () => {
      if (self.touchDive === val) self.touchDive = 0;
      btn.classList.remove('btn-warm');
    };
    btn.addEventListener('pointerup', stop);
    btn.addEventListener('pointercancel', stop);
    btn.addEventListener('pointerleave', stop);
  };
  bindHoldDive('#btn-dive-down', -1);
  bindHoldDive('#btn-dive-up', 1);

  // Single-tap return button when inside the return beacon (the keyboard equivalent is R).
  if (self.returnHoldBtn) {
    self.returnHoldBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      self.audio.unlock();
      self.audio.playUiClick();
      self.cb.onTriggerExtractAction();
    });
  }


  self.controlsEl.querySelector('#btn-sprint')?.addEventListener('click', () => {
    self.touchSprint = !self.touchSprint;
    self.controlsEl.querySelector('#btn-sprint')?.classList.toggle('btn-warm', self.touchSprint);
  });

  const joyBase = self.controlsEl.querySelector('#touch-joystick') as HTMLElement | null;
  if (joyBase) {
    window.addEventListener('resize', () => {
      self.cachedJoyRect = null;
    });
    const updateStick = (clientX: number, clientY: number) => {
      const r = self.cachedJoyRect ?? joyBase.getBoundingClientRect();
      self.cachedJoyRect = r;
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
      self.joyKnob.style.transform = `translate(${kx}px, ${ky}px)`;
      self.touchMoveX = maxR > 0 ? kx / maxR : 0;
      self.touchMoveZ = maxR > 0 ? ky / maxR : 0;
    };
    joyBase.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      self.joyActivePid = e.pointerId;
      self.cachedJoyRect = joyBase.getBoundingClientRect();
      try {
        joyBase.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic/edge-case pointers may not be capturable; input still works.
      }
      updateStick(e.clientX, e.clientY);
    });
    const resetStick = (e: PointerEvent) => {
      if (e.pointerId !== self.joyActivePid) return;
      self.joyActivePid = null;
      self.touchMoveX = 0;
      self.touchMoveZ = 0;
      self.joyKnob.style.transform = 'translate(0px, 0px)';
    };
    joyBase.addEventListener('pointerup', resetStick);
    joyBase.addEventListener('pointercancel', resetStick);
    // Track pointer globally so sliding off the ring or crossing water never drops input.
    window.addEventListener('pointermove', (e) => {
      if (e.pointerId === self.joyActivePid) updateStick(e.clientX, e.clientY);
    }, { passive: true });
    window.addEventListener('pointerup', resetStick);
    window.addEventListener('pointercancel', resetStick);

    // Touch-event fallback only when Pointer Events are not actively tracking self stick.
    const updateTouch = (t: Touch) => {
      updateStick(t.clientX, t.clientY);
    };
    joyBase.addEventListener('touchstart', (e) => {
      if (self.joyActivePid !== null) return;
      e.preventDefault();
      const t = e.changedTouches[0];
      if (!t) return;
      self.joyTouchActive = true;
      self.joyTouchId = t.identifier;
      self.cachedJoyRect = joyBase.getBoundingClientRect();
      updateTouch(t);
    }, { passive: false });
    joyBase.addEventListener('touchmove', (e) => {
      if (!self.joyTouchActive || self.joyActivePid !== null) return;
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === self.joyTouchId) {
          e.preventDefault();
          updateTouch(t);
          break;
        }
      }
    }, { passive: false });
    const endTouch = (e: TouchEvent) => {
      if (!self.joyTouchActive) return;
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier !== self.joyTouchId) continue;
        self.joyTouchActive = false;
        self.joyTouchId = -1;
        self.touchMoveX = 0;
        self.touchMoveZ = 0;
        self.joyKnob.style.transform = 'translate(0px, 0px)';
        break;
      }
    };
    window.addEventListener('touchend', endTouch);
    window.addEventListener('touchcancel', endTouch);
  }

}

export function resetInputs(self: MobileControlsHost): void {
  self.joyActivePid = null;
  self.joyTouchActive = false;
  self.joyTouchId = -1;
  self.touchMoveX = 0;
  self.touchMoveZ = 0;
  self.touchDive = 0;
  self.touchSprint = false;
  self.touchExtract = false;
  self.extractHoldInput = false;
  if (self.joyKnob) self.joyKnob.style.transform = 'translate(0px, 0px)';
  self.returnHoldBtn?.classList.remove('btn-warm');
  self.controlsEl
    ?.querySelectorAll('#btn-dive-down.btn-warm, #btn-dive-up.btn-warm, #btn-sprint.btn-warm')
    .forEach((el) => el.classList.remove('btn-warm'));
}
