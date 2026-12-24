import * as THREE from 'three';
import { DAMAGE_ALERT_RATIO } from '../../shared/sim/baseAlerts.ts';
import type { PlacedBuilding } from '../../shared/types.ts';

/**
 * Eel homing beacon (levels 1-3). Three eel cells feed a copper conductor, a cable winds up the
 * tower and the lens turns at the top. It sweeps slowly at rest, throws its beam while someone is at
 * sea or at night, and answers a safe return with exactly one pulse. Models without `beaconRevision`
 * keep the older motion.
 */

/** Light sheets and the homecoming ring. Off in the smooth setting: lens, steps and bell remain. */
export const beaconFx = { beam: true };

export interface BeaconSignals {
  /** Crew members at sea right now. */
  away: number;
  /** Seconds since a safe return was settled; Infinity when none was seen. */
  homeAge: number;
  /** Progress of a return channel, 0..1. Always 0 in the live game, see `RaftEvents.charge`. */
  charge: number;
  /** 0 day .. 1 night. */
  night: number;
}

export const HOME_PULSE_SEC = 3.4;
const REST_SPIN = 0.5;
const AWAY_SPIN = 0.85;
const RING_START = 0.75;
const RING_SEC = 1.3;

/** Additive and unlit, coloured by vertices that fade to black: no texture, no volume pass. */
const beamMaterial = new THREE.MeshBasicMaterial({
  name: 'mat_beam', vertexColors: true, transparent: true, depthWrite: false, fog: false,
  side: THREE.DoubleSide,
  // Plain addition that leaves the canvas alpha alone: the gallery page shows through its canvas.
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor
});
beamMaterial.userData.sharedMat = true;
beamMaterial.userData.noOutline = true;
// Light is added after the sRGB curve, which lifts faint values into a visible edge. This bends the
// vertex fade back, so sheets and ring run out softly.
beamMaterial.customProgramCacheKey = () => 'beacon-beam-1';
beamMaterial.onBeforeCompile = (shader) => {
  shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
    outgoingLight *= pow(max(outgoingLight.r, max(outgoingLight.g, outgoingLight.b)), 1.35);
    #include <opaque_fragment>`);
};

/** Swaps the exported placeholder material of the light sheets for the shared additive one. */
export function finishBeam(mesh: THREE.Mesh): void {
  mesh.material = beamMaterial;
  mesh.renderOrder = 3;
  mesh.castShadow = mesh.receiveShadow = false;
}

export function bindBeaconRig(mesh: THREE.Object3D) {
  const node = (name: string) => mesh.getObjectByName(name);
  const list = (name: string) => {
    const out: THREE.Object3D[] = [];
    for (let n = node(name + 0); n; n = node(name + out.length)) out.push(n);
    return out;
  };
  const lens = node('lens');
  const lamp = node('pulse');
  const beam = node('beam');
  const ring = node('arc') as THREE.Mesh | undefined;
  if (mesh.userData.beaconRevision !== 1 || !lens || !lamp || !beam || !ring) return undefined;
  // The ring fades, so it needs its own colour; the building owns and disposes this material.
  const ringMat = beamMaterial.clone();
  ringMat.onBeforeCompile = beamMaterial.onBeforeCompile;
  ringMat.customProgramCacheKey = beamMaterial.customProgramCacheKey;
  ringMat.userData = { noOutline: true };
  ring.material = ringMat;
  ring.visible = false;
  return {
    lens, lamp, beam, ring, ringMat,
    bell: node('bell'),
    pennant: node('pennant'),
    sign: node('sign'),
    cells: list('cell'),
    steps: list('step'),
    eels: list('eel').map((e) => ({ node: e, y: e.position.y, yaw: e.rotation.y })),
    lampY: Number(mesh.userData.lampY),
    axisZ: Number(mesh.userData.axisZ),
    /** Light is modelled inside the tile; these stretch it to its real size. */
    ringRadius: Number(mesh.userData.haloR),
    beamReach: Number(mesh.userData.beamReach),
    clock: 0,
    spin: REST_SPIN,
    swim: 0,
    charge: 0,
    lit: 0
  };
}
export type BeaconRig = NonNullable<ReturnType<typeof bindBeaconRig>>;

const { clamp, smoothstep } = THREE.MathUtils;
const ease = (from: number, to: number, rate: number, dt: number) => from + (to - from) * (1 - Math.exp(-rate * dt));

/** 0..1..0 bump around `at` with half width `w`. */
const bump = (t: number, at: number, w: number) => Math.max(0, 1 - Math.abs(t - at) / w);

export function syncBeaconRig(r: BeaconRig, b: PlacedBuilding, s: BeaconSignals, dt: number): boolean {
  const built = b.hp > 0 && (b.constructionSec ?? 0) <= 0;
  dt = Math.max(0, dt);
  r.clock += dt;
  const t = r.clock;
  const home = built && s.homeAge < HOME_PULSE_SEC ? s.homeAge : Infinity;
  // One rise and one fall, driven by the age of the event, so it cannot repeat or get stuck.
  const pulse = home === Infinity ? 0 : smoothstep(home, 0.2, 0.8) * (1 - smoothstep(home, 1.5, HOME_PULSE_SEC));
  r.charge = ease(r.charge, built ? clamp(s.charge, 0, 1) : 0, 5, dt);
  if (r.charge < 0.002) r.charge = 0;

  const wanted = !built ? 0 : (s.away > 0 ? AWAY_SPIN : REST_SPIN) + r.charge * 3.2 + pulse * 3.4;
  r.spin = ease(r.spin, wanted, 2.6, dt);
  r.lens.rotation.y = (r.lens.rotation.y + r.spin * dt) % (Math.PI * 2);

  const dusk = smoothstep(s.night, 0.3, 0.75);
  r.lit = ease(r.lit, !built ? 0 : Math.max(s.away > 0 ? 1 : 0.62, dusk * 0.9, r.charge, pulse), 4, dt);
  r.lamp.visible = built;
  r.lamp.scale.setScalar(0.72 + r.lit * 0.34 + pulse * 0.34);
  const shine = built && beaconFx.beam ? Math.max(s.away > 0 ? 0.75 : 0, dusk, r.charge, pulse) : 0;
  r.beam.visible = shine > 0.03;
  const reach = 0.45 + 0.55 * shine + pulse * 0.25;
  r.beam.scale.set(0.7 + 0.3 * shine, 0.7 + 0.3 * shine, reach * r.beamReach);

  // Cells fill from left to right, then the steps light one after another up to the lamp.
  const n = r.steps.length;
  r.cells.forEach((cell, i) => {
    const fed = clamp(r.charge * 5 - i * 0.5, 0, 1);
    cell.visible = built;
    cell.scale.y = clamp(0.66 + 0.06 * Math.sin(t * 1.4 + i * 2.1) + 0.34 * Math.max(fed, pulse), 0.05, 1);
    cell.scale.x = cell.scale.z = 1 + 0.45 * Math.max(fed, pulse);
  });
  r.steps.forEach((step, i) => {
    const at = (i + 0.5) / n;
    const passed = smoothstep(r.charge, at * 0.9, at * 0.9 + 0.12);
    const running = r.charge > 0 ? passed * bump((t * 1.6) % 1.2, at, 0.22) : 0;
    const cue = home === Infinity ? 0 : bump(home, 0.1 + at * 0.7, 0.26);
    step.visible = built;
    step.scale.setScalar(0.62 + 0.42 * passed + 0.45 * running + 0.9 * cue);
  });

  const u = (home - RING_START) / RING_SEC;
  r.ring.visible = beaconFx.beam && u > 0 && u < 1;
  if (r.ring.visible) {
    const open = 1 - (1 - u) * (1 - u);
    r.ring.scale.set(r.ringRadius * (0.12 + 0.88 * open), 1, r.ringRadius * (0.12 + 0.88 * open));
    r.ringMat.color.setScalar((1 - u) * 0.9);
  }
  if (r.bell) {
    const rung = home === Infinity ? 0 : Math.max(0, home - 0.7);
    r.bell.rotation.z = rung > 0
      ? 0.75 * Math.sin(rung * 9.5) * Math.exp(-rung * 1.25)
      : 0.04 * Math.sin(t * 1.1 + b.gx);
  }
  if (r.pennant) {
    r.pennant.rotation.y = 0.35 + 0.22 * Math.sin(t * 0.9 + b.gz) + 0.09 * Math.sin(t * 4.7);
    r.pennant.rotation.z = 0.05 * Math.sin(t * 3.1);
  }
  if (r.sign) r.sign.visible = b.maxHp > 0 && b.hp / b.maxHp <= DAMAGE_ALERT_RATIO;
  r.swim += dt * (0.55 + r.charge * 2.4 + pulse * 2.2);
  r.eels.forEach((e, i) => {
    e.node.rotation.y = e.yaw + r.swim * (1 + i * 0.13) + i * 2.1;
    e.node.position.y = e.y + 0.022 * Math.sin(t * (0.9 + i * 0.17) + i * 2.4);
  });
  return built;
}
