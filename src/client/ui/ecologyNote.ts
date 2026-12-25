import type { AdjacencySnapshot } from '../../shared/config/adjacency.ts';
import { buildingStockCap } from '../../shared/config/buildings.ts';
import { CRAB_BINS } from '../../shared/config/ecology.ts';
import { ITEMS } from '../../shared/config/items.ts';
import { crabBins, ecologyHalt, ECOLOGY_HALT_TEXT, isEcologyKind } from '../../shared/sim/ecologyOps.ts';
import type { PlacedBuilding, ShelterState } from '../../shared/types.ts';

/** State chip of a finished sponge filter, crab station or oyster rack; empty for anything else. */
export function renderEcologyChip(shelter: ShelterState, b: PlacedBuilding, adjacency: AdjacencySnapshot): string {
  if (!isEcologyKind(b.kind)) return '';
  const halt = ecologyHalt(shelter, b, adjacency);
  if (halt === 'full') return '<span class="chip chip-gold">已满待取</span>';
  return halt ? '<span class="chip chip-locked">未工作</span>' : '<span class="chip chip-ok">工作中</span>';
}

/** What waits for pickup, and why the building stands still if it does. */
export function renderEcologyNote(shelter: ShelterState, b: PlacedBuilding, adjacency: AdjacencySnapshot): string {
  if (!isEcologyKind(b.kind)) return '';
  const halt = ecologyHalt(shelter, b, adjacency);
  const finds = b.kind === 'crab_salvage'
    ? crabBins(b).map((n, i) => (n > 0 ? `${ITEMS[CRAB_BINS[i]].name}×${n}` : '')).filter(Boolean).join(' ')
    : '';
  const stock = `<div class="dim">待收 ${b.readyQty}/${buildingStockCap(b.kind, b.level)}${finds ? `：${finds}` : ''}</div>`;
  return halt ? `${stock}<div class="dim warn">${ECOLOGY_HALT_TEXT[b.kind][halt]}</div>` : stock;
}
