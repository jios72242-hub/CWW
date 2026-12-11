import type { DamageNumberKind } from './damageFeedback.ts';

interface Slot {
  el: HTMLDivElement;
  active: boolean;
  x: number;
  y: number;
  z: number;
  rise: number;
  life: number;
}

const LIFE_SEC = 0.9;
const RISE_SPEED = 1.3;

/**
 * Fixed pool of projected damage numbers. Elements are created once and reused, so a busy fight
 * never touches the DOM beyond a transform / opacity write per active number.
 */
export class DamageNumberPool {
  private readonly slots: Slot[] = [];

  constructor(layer: HTMLElement, capacity = 24) {
    for (let i = 0; i < capacity; i++) {
      const el = document.createElement('div');
      el.className = 'dmg-number';
      el.style.display = 'none';
      layer.appendChild(el);
      this.slots.push({ el, active: false, x: 0, y: 0, z: 0, rise: 0, life: 0 });
    }
  }

  public spawn(x: number, y: number, z: number, amount: number, kind: DamageNumberKind): void {
    if (this.slots.length === 0) return;
    let slot = this.slots.find((s) => !s.active);
    if (!slot) {
      // Pool exhausted: recycle the number that is closest to expiring.
      slot = this.slots[0];
      for (const s of this.slots) if (s.life < slot.life) slot = s;
    }
    slot.active = true;
    slot.x = x;
    slot.y = y;
    slot.z = z;
    slot.rise = 0;
    slot.life = LIFE_SEC;
    slot.el.textContent = String(Math.max(1, Math.round(amount)));
    slot.el.className = `dmg-number dmg-${kind}`;
    slot.el.style.display = 'none';
  }

  public update(
    dt: number,
    project: (x: number, y: number, z: number) => { x: number; y: number } | null
  ): void {
    for (const slot of this.slots) {
      if (!slot.active) continue;
      slot.life -= dt;
      if (slot.life <= 0) {
        slot.active = false;
        slot.el.style.display = 'none';
        continue;
      }
      slot.rise += dt * RISE_SPEED;
      const screen = project(slot.x, slot.y + slot.rise, slot.z);
      if (!screen) {
        slot.el.style.display = 'none';
        continue;
      }
      slot.el.style.display = 'block';
      slot.el.style.transform = `translate(${screen.x.toFixed(1)}px, ${screen.y.toFixed(1)}px) translate(-50%, -50%)`;
      slot.el.style.opacity = Math.min(1, slot.life / 0.3).toFixed(2);
    }
  }

  public clear(): void {
    for (const slot of this.slots) {
      slot.active = false;
      slot.el.style.display = 'none';
    }
  }
}
