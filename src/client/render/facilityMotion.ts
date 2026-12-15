import * as THREE from 'three';
import { BUILDINGS } from '../../shared/config/buildings.ts';
import { POWER_CONFIG } from '../../shared/config/power.ts';
import { FIRST_RUN_CONFIG } from '../../shared/config/timeAndSurvival.ts';
import type { BuildingKind, PlacedBuilding, ShelterPowerState } from '../../shared/types.ts';

export function bindBuildingAnim(kind: BuildingKind, mesh: THREE.Group) {
  const swims = kind === 'fish_farm' ? mesh.children.filter(c => c.name === 'swim') : [];
  for (const fish of swims) {
    fish.userData.baseX = fish.position.x;
    fish.userData.baseZ = fish.position.z;
  }
  return {
    spin: mesh.getObjectByName('spinner'),
    pulse: mesh.getObjectByName('pulse'),
    jaw: mesh.getObjectByName('jaw'),
    sway: mesh.getObjectByName('sway'),
    arc: mesh.getObjectByName('arc'),
    turbine: mesh.getObjectByName('turbine'),
    radar: mesh.getObjectByName('radar'),
    pedalWheel: mesh.getObjectByName('pedalWheel'),
    pedalWheelR: mesh.getObjectByName('pedalWheelR'),
    rider: mesh.getObjectByName('rider'),
    throwArm: mesh.getObjectByName('throwArm'),
    throwStone: mesh.getObjectByName('throwStone'),
    growth: mesh.getObjectByName('growth'),
    flow: mesh.getObjectByName('flow'),
    shoreNet: mesh.getObjectByName('shoreNet'),
    base: kind === 'defense_turret' ? mesh.getObjectByName('fittings') : undefined,
    stock: mesh.getObjectByName('stock'),
    charge: mesh.getObjectByName('charge'),
    phase: 0,
    swims
  };
}
export type BuildingAnim = ReturnType<typeof bindBuildingAnim>;

// Render-only. Inventory, growth and power always come from the authoritative snapshot.
// The phase stays instance-local so stopping one machine never stops its neighbours.
export function syncFacilityMotion(
  a: BuildingAnim,
  b: PlacedBuilding,
  power: Pick<ShelterPowerState, 'charge' | 'overload'> | undefined,
  time: number,
  dt: number,
  adjacentPowerMult = 1
): boolean {
  const { stock, charge, growth, flow, spin, pulse, sway, arc, radar, rider, jaw } = a;
  const built = b.hp > 0 && (b.constructionSec ?? 0) <= 0;
  const running = built && (b.kind !== 'water_purifier' ||
    (b.runState === 'RUNNING' && (b.frozenSec ?? 0) <= 0));
  const generator = b.kind === 'pedal_generator' || b.kind === 'eel_generator';
  const rate = generator ? adjacentPowerMult * (power?.overload ? POWER_CONFIG.overloadGeneratorMult : 1) : 1;
  if (running) a.phase += Math.max(0, dt) * rate;
  const t = a.phase;
  if (stock) {
    stock.visible = built && b.readyQty > 0;
    if (b.kind === 'water_purifier' || b.kind === 'sea_purifier') {
      const capacity = b.kind === 'water_purifier' ? FIRST_RUN_CONFIG.purifierMaxStored : 10;
      stock.scale.y = THREE.MathUtils.clamp(b.readyQty / capacity, 0.01, 1);
    } else if (b.kind === 'fishing_net') {
      stock.scale.y = Math.min(1, 0.52 + b.readyQty * 0.12);
    }
  }
  if (growth) {
    const period = BUILDINGS[b.kind].levels[b.level].productionIntervalSec ?? 1;
    const mature = b.readyQty > 0 ? 1 : THREE.MathUtils.clamp(b.progressSec / period, 0, 1);
    growth.visible = built;
    growth.scale.y = 0.08 + mature * 0.92;
    if (b.kind === 'crop_planter') {
      growth.rotation.z = Math.sin(time * 1.3 + b.gx * 0.7 + b.gz * 0.6) * 0.045;
    }
  }
  if (charge) {
    const fill = THREE.MathUtils.clamp((power?.charge ?? 0) / POWER_CONFIG.maxCharge, 0, 1);
    charge.visible = built && fill > 0;
    charge.scale.x = Math.max(0.001, fill);
  }
  if (flow) {
    flow.visible = running;
    flow.scale.y = 0.96 + Math.sin(t * 9) * 0.04;
  }
  if (spin) spin.rotation.y = t * 4.5;
  if (pulse) {
    pulse.scale.setScalar(1 + Math.sin(t * 4.5) * 0.095);
    if (b.kind === 'water_purifier') pulse.visible = running;
  }
  if (jaw) jaw.rotation.x = Number(jaw.userData.baseRx ?? 0) + Math.sin(t * 2.1) * 0.12;
  if (sway) sway.rotation.z = Math.sin(time * 1.3 + b.gx * 0.7 + b.gz * 0.6) * 0.03;
  if (arc) {
    arc.visible = running;
    arc.rotation.y = t * 1.8;
    arc.scale.setScalar(0.85 + Math.abs(Math.sin(t * 11)) * 0.35);
  }
  if (a.turbine) a.turbine.rotation.z = -t * 4.6;
  if (radar) radar.rotation.y = t * 1.45;
  const wheelAngle = -t * (rider ? 7 : 1.4);
  if (a.pedalWheel) a.pedalWheel.rotation.z = wheelAngle;
  if (a.pedalWheelR) a.pedalWheelR.rotation.z = wheelAngle;
  if (rider) {
    rider.position.y = Math.sin(t * 7 + b.gx) * 0.015;
    rider.rotation.z = Math.sin(t * 3.5) * 0.02;
  }
  for (const fish of a.swims) {
    const phase = fish.userData.phase ?? 0;
    fish.visible = built;
    fish.position.x = fish.userData.baseX + Math.sin(t * 0.82 + phase) * 0.084;
    fish.position.z = fish.userData.baseZ + Math.cos(t * 0.64 + phase) * 0.085;
    fish.rotation.y = Math.sin(t * 1.1 + phase) * 0.41;
  }
  return running;
}
