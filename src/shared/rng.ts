/**
 * Deterministic PRNG (Mulberry32) shared across simulation & room generation.
 */
export class SeededRng {
  private state: number;

  constructor(seed: number) {
    this.state = (seed >>> 0) || 1;
  }

  public next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  public range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  public int(min: number, maxInclusive: number): number {
    return Math.floor(this.range(min, maxInclusive + 0.999999));
  }

  public pickWeighted<T extends { weight: number }>(items: readonly T[]): T {
    let total = 0;
    for (const item of items) {
      total += Math.max(0, item.weight);
    }
    if (total <= 0) return items[0];
    let r = this.next() * total;
    for (const item of items) {
      r -= Math.max(0, item.weight);
      if (r <= 0) return item;
    }
    return items[items.length - 1];
  }
}

export function deriveSeed(baseSeed: number, salt: string): number {
  let h = baseSeed >>> 0;
  for (let i = 0; i < salt.length; i++) {
    h ^= salt.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateRoomCode(seedInput: number): string {
  const rng = new SeededRng(seedInput);
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += ROOM_CHARS[rng.int(0, ROOM_CHARS.length - 1)];
  }
  return out;
}
