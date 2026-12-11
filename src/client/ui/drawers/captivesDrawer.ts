import type { DrawerRenderContext } from './drawerPatch.ts';
import { CAPTIVE_DISEASE_LABELS, CAPTIVE_SPECIALTY_LABELS } from '../../../shared/config/power.ts';
import { captiveCapacity, captiveEfficiency, captiveExtractionFailureChance } from '../../../shared/sim/powerSystem.ts';
import { planFeedAll } from '../../../shared/sim/shelterOps.ts';
import type { AuthoritativeWorldSnapshot } from '../../../shared/types.ts';

export function renderCaptivesDrawer(snap: AuthoritativeWorldSnapshot, ctx: DrawerRenderContext): string {
  const captives = snap.shelter.captives ?? [];
  const capacity = captiveCapacity(snap.shelter);
  const autoDispatch = snap.shelter.autoDispatch !== false;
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
          ? c.autoSalvage
            ? '自发下海打捞'
            : '下海打捞'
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
                    : c.standby
                      ? '宿舍休息（手动待命）'
                      : '宿舍休息';
      const eff = Math.round(captiveEfficiency(c, c.workKind ?? undefined) * 100);
      const idlePedal = pedalGens.find((b) => !occupied.has(b.uid));
      const idlePurifier = purifiers.find((b) => !occupied.has(b.uid));
      const idleTurret = turrets.find((b) => !occupied.has(b.uid));
      const selected = ctx.selectedCaptives.has(c.uid);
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
          ${c.workKind ? `<button type="button" class="btn btn-sm" data-act="unassign-captive" data-uid="${c.uid}">待命</button>` : c.standby ? `<button type="button" class="btn btn-sm btn-warm" data-act="release-standby" data-uid="${c.uid}">解除待命</button>` : ''}
          <button type="button" class="btn btn-sm btn-ok" data-act="feed-captive" data-uid="${c.uid}" data-testid="btn-feed-captive">🐟 投喂</button>
          ${disease ? `<button type="button" class="btn btn-sm btn-warm" data-act="treat-captive" data-uid="${c.uid}">💊 治疗</button>` : ''}
          <button type="button" class="btn btn-sm btn-danger" data-act="abandon-captive" data-uid="${c.uid}">放逐</button>
        </div>
      </div>`;
    })
    .join('');
  const selectedCount = ctx.selectedCaptives.size;
  const feedPlan = planFeedAll(snap.shelter);
  const feedAllLabel =
    feedPlan.uids.length > 0 ? `🐟 一键投喂 ${feedPlan.uids.length}` : '🐟 一键投喂';
  const feedAllTitle =
    feedPlan.uids.length === 0
      ? '没有饥饿或低士气的俘虏'
      : `投喂 ${feedPlan.uids.length} 名饥饿/低士气俘虏 · 仓库可喂食物 ${feedPlan.foodAvailable} 份`;
  const sootheWait = Math.max(
    0,
    Math.ceil((snap.shelter.sootheReadyAtSec ?? 0) - snap.shelter.worldTimeSec)
  );
  const sootheLabel = sootheWait > 0 ? `📢 喊话冷却 ${sootheWait}s` : '📢 喊话安抚';
  const sootheDisabled = sootheWait > 0 || captives.length === 0;
  return `
    <div class="drawer-head">
      <b>⛓ 俘虏宿舍 ${captives.length}/${capacity}</b>
      <button type="button" class="btn btn-sm btn-ok" data-act="feed-all" data-testid="btn-feed-all" title="${feedAllTitle}" ${feedPlan.feedable > 0 ? '' : 'disabled'}>${feedAllLabel}</button>
      <button type="button" class="btn btn-sm btn-warm" data-act="soothe-all" data-testid="btn-soothe-all" title="对全体俘虏喊话：士气回升，有冷却" ${sootheDisabled ? 'disabled' : ''}>${sootheLabel}</button>
      <button type="button" class="btn btn-sm ${autoDispatch ? 'btn-ok' : ''}" data-act="toggle-auto-dispatch" data-testid="btn-auto-dispatch" title="开启后空闲俘虏会自己下海打捞；关闭后回宿舍休息">🤖 自动派工：${autoDispatch ? '开' : '关'}</button>
      <button type="button" class="btn btn-sm" data-act="close-drawer">✕</button>
    </div>
    <div class="drawer-sec"><b>批量管理（已选 ${selectedCount}）</b>
      <div class="row-btns">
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
      <div class="dim">· 打捞会产出物资，但每轮有死亡概率；俘虏越多撤离失败概率越高。自发打捞的落水概率更低。</div>
      <div class="dim">· 自动派工开启时，空闲且体力/饥饿/健康达标的俘虏会自己下海打捞，其余在宿舍旁休息；点「待命」可让某人留在宿舍。</div>
    </div>
  `;
}
