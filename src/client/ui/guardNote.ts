import { BUILDINGS } from '../../shared/config/buildings.ts';
import type { WallLevelSpec } from '../../shared/config/walls.ts';
import { WALL_DEFS } from '../../shared/config/walls.ts';
import { GUARD_HALT_TEXT, guardHalt, isGuardKind } from '../../shared/sim/guardOps.ts';
import type { PlacedBuilding, ShelterState } from '../../shared/types.ts';

/** What a coral wall does, in the build menu and in the list of standing walls. */
export function coralStats(spec: WallLevelSpec): string {
  return `挡大浪 ${Math.round((spec.waveShare ?? 0) * 100)}% · 先挨鱼咬 · 每分钟自己长回 ${spec.regrowPerMin ?? 0}`;
}

/** Name of the thing an otter is mending. */
export function repairName(shelter: ShelterState, key: string): string {
  const id = key.slice(2);
  if (key[0] === 'b') {
    const b = shelter.buildings.find((x) => x.uid === id);
    return b ? BUILDINGS[b.kind].name : '设施';
  }
  if (key[0] === 'w') {
    const w = shelter.walls?.find((x) => x.uid === id);
    return w ? WALL_DEFS[w.kind].name : '围墙';
  }
  return '甲板';
}

/** State chip of a finished otter station or shrimp cannon; empty for anything else. */
export function renderGuardChip(shelter: ShelterState, b: PlacedBuilding): string {
  if (!isGuardKind(b.kind)) return '';
  const halt = guardHalt(shelter, b);
  if (halt === 'nothing_broken') return '<span class="chip">待命</span>';
  if (halt === 'no_wood') return '<span class="chip chip-locked">缺木料</span>';
  if (halt) return '<span class="chip chip-locked">未工作</span>';
  return `<span class="chip chip-ok">${b.kind === 'otter_repair' ? '修理中' : '警戒中'}</span>`;
}

/** What it is busy with, or why it stands still. */
export function renderGuardNote(shelter: ShelterState, b: PlacedBuilding): string {
  if (!isGuardKind(b.kind)) return '';
  const halt = guardHalt(shelter, b);
  if (halt) return `<div class="dim ${halt === 'nothing_broken' ? '' : 'warn'}">${GUARD_HALT_TEXT[halt]}</div>`;
  if (b.kind === 'snap_cannon') return '<div class="dim">盯着附近的鱼，先打正要炸的河豚</div>';
  const names = (b.repairTargets ?? []).flatMap((key) => (key ? [repairName(shelter, key)] : []));
  return `<div class="dim">正在修：${names.join('、')}</div>`;
}
