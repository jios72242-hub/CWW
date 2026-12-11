import type { ClientHud } from './clientHud.ts';
import { HOSTILE_FISH, isHostileFishKind } from '../../shared/config/hostileFish.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol/messages.ts';
import type { ShelterFishKind, ShelterFishState } from '../../shared/types.ts';
import { uiIcon } from './comicIcons.ts';

export type FishInspectorHost = Pick<
  ClientHud,
  'audio' | 'cb' | 'closeBuildingMenu' | 'closeFishMenu' | 'fishMenuEl' | 'latestSnap'
>;

/** Display names for the wave fish that are not part of the hostile design table. */
const BASIC_FISH_INFO: Partial<Record<ShelterFishKind, { name: string; role: string }>> = {
  darter: { name: '条纹呆头鲷', role: '快速啃咬' },
  mutant: { name: '变异海鱼', role: '普通啃咬' },
  puffer: { name: '瓶盖气囊河豚', role: '冲撞破板' },
  armor: { name: '铁皮罐头吞拿', role: '重甲冲撞' },
  shark: { name: '缺鳍废钢鲨', role: '重型冲撞' },
  storm_eel: { name: '高压荧光电鳗', role: '远程电击' },
  fog_angler: { name: '废灯泡霓虹灯笼鱼', role: '突进撕咬' }
};

const ATTACK_LABEL: Record<string, string> = {
  bite: '啃咬',
  ranged: '远程吐射',
  lunge: '突进撕咬',
  ram: '冲撞',
  saw: '电锯切割',
  explode: '贴板自爆',
  acid: '酸液喷吐',
  lightning: '召唤雷云',
  waterspout: '龙卷水柱',
  frost: '霜雾冰雹'
};

const STATE_LABEL: Record<string, string> = {
  PATROL: '游弋',
  APPROACH: '逼近中',
  CHASE: '追击',
  TELEGRAPH: '蓄力中',
  ATTACK: '攻击中',
  STUNNED: '眩晕',
  DEAD: '已死亡'
};

function fishInfo(kind: ShelterFishKind): { name: string; role: string; boss: boolean } {
  if (isHostileFishKind(kind)) {
    const def = HOSTILE_FISH[kind];
    return { name: def.name, role: def.role, boss: def.boss };
  }
  const basic = BASIC_FISH_INFO[kind];
  return { name: basic?.name ?? '未知鱼群', role: basic?.role ?? '啃咬', boss: false };
}

function findFish(self: FishInspectorHost, uid: string | undefined): ShelterFishState | null {
  const snap = self.latestSnap;
  if (!snap || snap.mode !== 'SHELTER' || !uid) return null;
  return snap.shelter.defense?.fish.find((f) => f.uid === uid) ?? null;
}

function renderFishMenuHtml(fish: ShelterFishState, focused: boolean): string {
  const info = fishInfo(fish.kind);
  const pct = Math.max(0, Math.min(100, Math.round((fish.hp / Math.max(1, fish.maxHp)) * 100)));
  const state = fish.aiState ? STATE_LABEL[fish.aiState] ?? fish.aiState : '逼近中';
  const attack = ATTACK_LABEL[fish.attackKind] ?? fish.attackKind;
  const fuse =
    fish.attackKind === 'explode' && (fish.chargeSec ?? 0) > 0
      ? ` · 引信 ${(fish.chargeSec ?? 0).toFixed(1)} 秒`
      : '';
  return `
    <div class="bcm-head">
      <span class="bcm-title"><b>${info.name}</b>${info.boss ? '<span class="chip chip-danger">BOSS</span>' : ''}</span>
      <button type="button" class="bcm-close" data-fish-act="close" aria-label="关闭">${uiIcon('close', 12)}</button>
    </div>
    <div class="bcm-desc"><span class="bcm-desc-tag">定位</span>${info.role} · ${attack}</div>
    <div class="bcm-hp">
      <span>血量 ${Math.max(0, Math.ceil(fish.hp))}/${fish.maxHp}</span>
      <div class="bar-track bcm-track"><div class="bar-fill bar-hp" style="width:${pct}%"></div></div>
    </div>
    <div class="bcm-stats">状态：${state}${fuse}</div>
    ${focused ? `<div class="bcm-warn">${uiIcon('swords', 12)} 已标记集火：炮台优先锁定，伤害 +50%</div>` : ''}
    <div class="bcm-actions">
      ${focused
        ? `<button type="button" class="btn btn-sm btn-danger" data-fish-act="unfocus">${uiIcon('close', 13)} 取消集火</button>`
        : `<button type="button" class="btn btn-sm btn-primary" data-fish-act="focus">${uiIcon('swords', 14)} 标记集火</button>`}
    </div>
    <div class="bcm-foot dim">右键鱼群查看血量 · 面板随战况实时刷新</div>
  `;
}

/** True while this fish is the player-marked focus-fire target. */
function isFocus(self: FishInspectorHost, uid: string | undefined): boolean {
  const snap = self.latestSnap;
  if (!snap || snap.mode !== 'SHELTER' || !uid) return false;
  return snap.shelter.defense?.focusUid === uid;
}

/** Re-renders the open fish panel from the latest snapshot, or closes it when the fish is gone. */
export function syncFishMenu(self: FishInspectorHost): void {
  const el = self.fishMenuEl;
  if (!el || el.style.display === 'none') return;
  const fish = findFish(self, el.dataset.uid);
  if (!fish) {
    self.closeFishMenu();
    return;
  }
  const focused = isFocus(self, el.dataset.uid);
  const sig = `${Math.ceil(fish.hp)}|${fish.maxHp}|${fish.aiState ?? ''}|${(fish.chargeSec ?? 0).toFixed(1)}|${focused ? 1 : 0}`;
  if (sig === el.dataset.sig) return;
  el.dataset.sig = sig;
  el.innerHTML = renderFishMenuHtml(fish, focused);
}

export function openFishMenu(
  self: FishInspectorHost,
  uid: string,
  screenX: number,
  screenY: number
): void {
  const fish = findFish(self, uid);
  if (!fish) return;
  self.closeBuildingMenu();
  self.fishMenuEl.dataset.sig = '';
  self.fishMenuEl.dataset.uid = uid;
  self.fishMenuEl.innerHTML = renderFishMenuHtml(fish, isFocus(self, uid));
  self.fishMenuEl.style.display = 'block';
  const w = self.fishMenuEl.offsetWidth;
  const h = self.fishMenuEl.offsetHeight;
  const left = Math.max(8, Math.min(screenX + 10, window.innerWidth - w - 8));
  const top = Math.max(8, Math.min(screenY + 10, window.innerHeight - h - 8));
  self.fishMenuEl.style.left = `${left}px`;
  self.fishMenuEl.style.top = `${top}px`;
}

export function closeFishMenu(self: FishInspectorHost): boolean {
  if (!self.fishMenuEl || self.fishMenuEl.style.display === 'none') return false;
  self.fishMenuEl.style.display = 'none';
  return true;
}

export function bindFishMenuEvents(self: FishInspectorHost): void {
  self.fishMenuEl.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target.closest('[data-fish-act]') : null;
    if (!target) return;
    self.audio.playUiClick();
    const act = target.getAttribute('data-fish-act');
    const uid = self.fishMenuEl.dataset.uid;
    if ((act === 'focus' || act === 'unfocus') && uid) {
      self.cb.onSend({
        type: 'DEFENSE_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: act === 'focus' ? 'SET_FOCUS' : 'CLEAR_FOCUS',
        fishUid: uid
      });
    }
    self.closeFishMenu();
  });
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!self.fishMenuEl || self.fishMenuEl.style.display === 'none') return;
      const target = e.target instanceof Node ? e.target : null;
      if (target && self.fishMenuEl.contains(target)) return;
      self.closeFishMenu();
    },
    true
  );
}