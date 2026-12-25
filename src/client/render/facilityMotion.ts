import * as THREE from 'three';
import { BUILDINGS } from '../../shared/config/buildings.ts';
import { POWER_CONFIG } from '../../shared/config/power.ts';
import { DEFAULT_LAMP_VARIETY } from '../../shared/config/lamps.ts';
import { FIRST_RUN_CONFIG } from '../../shared/config/timeAndSurvival.ts';
import type { BuildingKind, PlacedBuilding, ShelterPowerState } from '../../shared/types.ts';
import { bindBeaconRig, syncBeaconRig, type BeaconSignals } from './beaconRig.ts';
import { bindBenchRig, syncBenchRig, type BenchSignals } from './benchRig.ts';
import { bindEcologyRig } from './ecologyMotion.ts';
import { bindEelRig, syncEelRig } from './eelRig.ts';
import { bindGuardRig } from './guardMotion.ts';
import { bindJellyLamp, type LampVariety } from './jellyLamp.ts';
import { bindNetRig, syncNetRig } from './netRig.ts';
import { bindPondRig, syncPondRig } from './pondRig.ts';
import { bindPufferRig, carryPufferRig, isOxygenRackFull, syncPufferRig } from './pufferRig.ts';

export function bindBuildingAnim(kind: BuildingKind, mesh: THREE.Group, lamp?: LampVariety) {
  const swims = kind === 'fish_farm' ? mesh.children.filter(c => c.name === 'swim') : [];
  for (const fish of swims) {
    fish.userData.baseX = fish.position.x;
    fish.userData.baseZ = fish.position.z;
  }
  return {
    oxygen: kind === 'puffer_oxygen' && mesh.userData.oxygenRevision === 2 ? {
      rig: bindPufferRig(mesh),
      dial: mesh.getObjectByName('needle'),
      fins: [mesh.getObjectByName('fin_L'), mesh.getObjectByName('fin_R')],
      eyes: [mesh.getObjectByName('eye_L'), mesh.getObjectByName('eye_R')],
      tail: mesh.getObjectByName('tail'),
      plumes: ['air0','air1','air2','air3'].map(name => {
        const node = mesh.getObjectByName(name);
        return node ? { node, y: node.position.y } : undefined;
      }),
      centre: mesh.getObjectByName('pulse')?.position.y ?? 1.138,
      dialAxis: new THREE.Vector3(0,.283,.959).normalize()
    } : undefined,
    eel: kind === 'eel_generator' ? bindEelRig(mesh) : undefined,
    beacon: kind === 'respawn_beacon' ? bindBeaconRig(mesh) : undefined,
    bench: kind === 'gear_bench' ? bindBenchRig(mesh) : undefined,
    net: kind === 'fishing_net' ? bindNetRig(mesh) : undefined,
    pond: kind === 'fish_farm' ? bindPondRig(mesh) : undefined,
    lamp: kind === 'jellyfish_lamp' ? bindJellyLamp(mesh, lamp ?? DEFAULT_LAMP_VARIETY) : undefined,
    ecology: bindEcologyRig(kind, mesh),
    guard: bindGuardRig(kind, mesh),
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
/** Settled events of the raft that some machines answer to. */
export type RaftSignals = BeaconSignals & BenchSignals;
const AT_REST: RaftSignals = { away: 0, homeAge: Infinity, charge: 0, night: 0, work: null, workAge: Infinity, gauge: 1 };

export type BuildingAnim = ReturnType<typeof bindBuildingAnim>;

/** Hands the running state over when a machine swaps between its far and close-up model. */
export function carryBuildingAnim(from: BuildingAnim, to: BuildingAnim): void {
  to.phase = from.phase;
  carryPufferRig(from.oxygen?.rig, to.oxygen?.rig);
}

// Render-only. Inventory, growth and power always come from the authoritative snapshot.
// The phase stays instance-local so stopping one machine never stops its neighbours.
export function syncFacilityMotion(
  a: BuildingAnim,
  b: PlacedBuilding,
  power: Pick<ShelterPowerState, 'charge' | 'overload'> | undefined,
  time: number,
  dt: number,
  adjacentPowerMult = 1,
  /** Yaw towards the open water beside a fishing net; null when every side is taken. */
  openSideYaw: number | null = null,
  signals: RaftSignals = AT_REST
): boolean {
  if (a.beacon) return syncBeaconRig(a.beacon, b, signals, dt);
  if (a.bench) return syncBenchRig(a.bench, b, signals, dt);
  if (a.net) return syncNetRig(a.net, b, openSideYaw, dt);
  if (a.pond) return syncPondRig(a.pond, b, dt);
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
    // The eel's gauge shows the island battery even while that one machine is out of action.
    charge.visible = (built || !!a.eel) && fill > 0;
    charge.scale.x = Math.max(0.001, fill);
  }
  if (a.eel) return syncEelRig(a.eel, b, power, dt, adjacentPowerMult);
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
  if (a.oxygen && pulse) {
    const { rig } = a.oxygen;
    const period = BUILDINGS[b.kind].levels[b.level].productionIntervalSec ?? 1;
    const progress = THREE.MathUtils.clamp(b.progressSec / period,0,1);
    const inflate = rig ? syncPufferRig(rig, b, built, t, progress, dt * rate) : Math.sin(t * Math.PI - .85);
    if (rig) pulse.scale.set(1+.1*inflate,1+.12*inflate,1+.085*inflate);
    else pulse.scale.set(1+.061*inflate,1+.077*inflate,1+.052*inflate);
    pulse.position.y = a.oxygen.centre + .017*Math.sin(t*Math.PI+.96);
    pulse.rotation.set(.038*Math.sin(t*1.57),.062*Math.sin(t*1.57-.3),-.021*Math.sin(t*2.356));
    const wave = .208*Math.sin(9.425*t);
    if (a.oxygen.fins[0]) a.oxygen.fins[0].rotation.y = wave;
    if (a.oxygen.fins[1]) a.oxygen.fins[1].rotation.y = -wave;
    const blinkTime = t % 4 - 1.42;
    const eyelid = 1-.945*Math.exp(-120*blinkTime*blinkTime);
    for (const eye of a.oxygen.eyes) if (eye) eye.scale.y = eyelid;
    if (rig) {
      // Eyes and fins ride on the skin but keep their own size: only the body inflates.
      const { x, y, z } = pulse.scale;
      for (const eye of a.oxygen.eyes) eye?.scale.set(1/x,eyelid/y,1/z);
      for (const fin of a.oxygen.fins) fin?.scale.set(1/x,1/y,1/z);
      a.oxygen.tail?.scale.set(1/x,1/y,1/z);
      if (a.turbine) a.turbine.rotation.z = -rig.wheel;
    }
    if (a.oxygen.tail) a.oxygen.tail.rotation.y = .34*Math.sin(7.07*t);
    for (let i=0; i<a.oxygen.plumes.length; i++) {
      const p = a.oxygen.plumes[i];
      if (!p) continue;
      const f = (t*1.1+i*.27) % 1;
      p.node.visible = running && !(rig && isOxygenRackFull(b));
      if (rig) {
        const rise = (t*.55+i*.37) % 1;
        p.node.position.y = p.y+rise*.52;
        p.node.scale.setScalar(Math.min(1,rise*6,(1-rise)*8));
        continue;
      }
      p.node.position.y = p.y+(f-.5)*.083;
      p.node.scale.y = .968+.032*Math.sin(f*2*Math.PI);
    }
    if (!rig) a.oxygen.dial?.quaternion.setFromAxisAngle(a.oxygen.dialAxis,2.18-4.36*progress+.04*inflate);
  }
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
  // A full rack stops the walking-beam machine, so its running effects stop with it.
  return running && !(a.oxygen?.rig && isOxygenRackFull(b));
}
