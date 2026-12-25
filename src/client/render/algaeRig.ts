import * as THREE from 'three';
import { bindNotices, clamp01, ease, syncNotices, type SampleState } from './ecologyRig.ts';

/**
 * Algae fuel station, levels 1-3 (gallery sample, not a building of the game yet): tubes, wheel, press
 * and cans. The oil in the cans follows the state, the drops are decoration.
 */
export interface AlgaeState extends SampleState {
  /** The can that is being filled, 0..1. */
  progress: number;
  /** Full cans. */
  ready: number;
  /** Seaweed left in the hopper, 0..1. */
  feed: number;
}

const NODES = ['wheel', 'stream', 'slurry', 'cake', 'crank', 'kelp'] as const;

interface AlgaeData {
  /** Per tube: x, then y and z of its lower and upper end. */
  tubes?: number[][];
  /** From a tube's axis to its front, where the bubbles show. */
  lift: number[];
  cans: number[][];
  /** Height of the tap and of the can's mouth. */
  drop: number[];
  /** Radius of the wheel. */
  wheel: number;
}

export function bindAlgaeRig(mesh: THREE.Object3D) {
  const u = mesh.userData as AlgaeData;
  if (!u.tubes) return undefined;
  const found = NODES.map(name => [name, mesh.getObjectByName(name)] as const);
  const list = (name: string, count: number) => Array.from({ length: count }, (_, i) => mesh.getObjectByName(name + i));
  const cans = u.cans.map((at, i) => ({
    y: at[1], can: mesh.getObjectByName(`can${i}`)!, oil: mesh.getObjectByName(`oil${i}`)!,
    tap: mesh.getObjectByName(`tap${i}`)!, drop: mesh.getObjectByName(`drop${i}`)!
  }));
  const bubbles = list('bubble', u.tubes.length * 2);
  const splashes = list('splash', 3);
  if (found.some(([, node]) => !node) || [...bubbles, ...splashes].some(o => !o)) return undefined;
  if (cans.some(c => !c.can || !c.oil || !c.tap || !c.drop)) return undefined;
  const nodes = Object.fromEntries(found) as Record<(typeof NODES)[number], THREE.Object3D>;
  return {
    mesh, ...nodes, cans, bubbles: bubbles as THREE.Object3D[], splashes: splashes as THREE.Object3D[],
    tubes: u.tubes, lift: u.lift, drop: u.drop, radius: u.wheel,
    slurryY: nodes.slurry.position.y, kelpY: nodes.kelp.position.y,
    notices: bindNotices(mesh), clock: 0, live: false,
    /** 0 = standing still, 1 = full speed; `flow` and `rise` are the ways covered by wheel and bubbles. */
    speed: 0, flow: 0, rise: 0,
    /** Seconds since the last can was full. */
    age: 99,
    seen: 0
  };
}
export type AlgaeRig = NonNullable<ReturnType<typeof bindAlgaeRig>>;

export function syncAlgaeRig(r: AlgaeRig, s: AlgaeState, dt: number): void {
  const step = s.built ? Math.max(0, dt) : 0;
  const ready = Math.min(r.cans.length, s.ready);
  const on = s.working && ready < r.cans.length;
  r.clock += step;
  r.age = s.built && r.live && s.ready > r.seen ? 0 : r.age + step;
  r.seen = s.ready;
  r.speed = r.live ? ease(r.speed, on ? 1 : 0, 1.6, step) : Number(on);
  r.flow += step * r.speed;
  // The algae live on while the wheel stands still, so some bubbles always climb.
  r.rise += step * (0.16 + 0.84 * r.speed);
  moveMill(r);
  moveBubbles(r);
  const t = r.clock;
  const feed = clamp01(s.feed);
  r.kelp.visible = feed > 0.02;
  r.kelp.position.y = r.kelpY - 0.09 * (1 - feed);
  r.kelp.scale.set(0.74 + 0.26 * feed, 0.35 + 0.65 * feed, 0.74 + 0.26 * feed);
  r.kelp.rotation.y = 0.05 * Math.sin(r.flow * 2.4);
  r.kelp.rotation.x = 0.015 * Math.sin(t * 1.4);
  r.cans.forEach((c, i) => {
    const level = i < ready ? 1 : i === ready ? clamp01(s.progress) : 0;
    c.oil.visible = level > 0.01;
    c.oil.scale.y = Math.max(0.01, level);
    // A can that has just been filled gives a little hop.
    const hop = i === ready - 1 && r.age < 0.8 ? Math.exp(-r.age * 6) * Math.abs(Math.sin(r.age * 13)) : 0;
    c.can.position.y = c.y + 0.06 * hop;
    c.can.rotation.z = 0.06 * hop;
    const filling = i === ready && on;
    c.tap.rotation.y = ease(c.tap.rotation.y, filling ? Math.PI / 2 : 0, 7, r.live ? step : 9);
    const u = (t * 1.5 + i * 0.3) % 1;
    const hang = Math.min(1, u / 0.45);
    const fall = Math.max(0, (u - 0.45) / 0.55);
    c.drop.visible = filling && r.speed > 0.5;
    c.drop.position.y = r.drop[0] - 0.02 * hang - (r.drop[0] - r.drop[1] - 0.02) * fall * fall;
    c.drop.scale.setScalar(0.45 + 0.75 * hang);
  });
  syncNotices(r.notices, false, s, r.clock, step, !r.live);
  r.live = true;
}

function moveMill(r: AlgaeRig): void {
  const t = r.clock;
  const w = r.flow;
  const { speed } = r;
  r.wheel.rotation.z = w * 0.85;
  r.crank.rotation.x = w * 2.4;
  const pour = clamp01(speed * 1.4 - 0.2);
  r.stream.visible = pour > 0.03;
  r.stream.scale.set(pour * (1 + 0.1 * Math.sin(t * 19)), 1, pour * (1 + 0.1 * Math.cos(t * 23)));
  r.stream.rotation.y = 0.3 * Math.sin(t * 5);
  r.slurry.position.y = r.slurryY + 0.01 * Math.sin(t * 3.4) * speed;
  r.slurry.rotation.z = 0.02 * Math.sin(t * 2.6) * speed;
  r.cake.scale.y = 0.75 + 0.25 * speed + 0.05 * Math.sin(t * 4) * speed;
  r.cake.rotation.y = -w * 0.6;
  r.splashes.forEach((splash, i) => {
    const u = (w * 1.3 + i / 3) % 1;
    const up = Math.sin(Math.PI * u);
    splash.visible = speed > 0.4;
    splash.position.set(
      r.wheel.position.x - r.radius * (0.62 - 0.16 * i) - 0.1 * u,
      r.slurryY + 0.02 + 0.2 * up,
      r.wheel.position.z + 0.1 - 0.1 * i + 0.16 * u
    );
    splash.scale.setScalar(0.5 + 0.6 * up);
  });
}

/** Two bubbles climb along the front of every tube. */
function moveBubbles(r: AlgaeRig): void {
  r.bubbles.forEach((bubble, i) => {
    const k = Math.floor(i / 2);
    const [x, y0, z0, y1, z1] = r.tubes[k];
    const u = (r.rise * (0.17 + 0.03 * (k % 3)) + (i % 2) * 0.5 + k * 0.37) % 1;
    const along = 0.07 + 0.86 * u;
    bubble.position.set(
      x + 0.035 * Math.sin(u * 17 + i * 2) + r.lift[0],
      y0 + (y1 - y0) * along + r.lift[1],
      z0 + (z1 - z0) * along + r.lift[2]
    );
    bubble.scale.setScalar((0.65 + 0.75 * u) * Math.min(1, u * 12, (1 - u) * 12));
  });
}
