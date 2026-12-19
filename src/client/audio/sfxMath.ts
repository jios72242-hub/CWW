/**
 * Pure helpers for positional combat SFX (docs/QOL_FEEDBACK_PLAN.md B2): distance attenuation,
 * stereo pan and a per-category voice limiter so a 12-turret volley does not stack into noise.
 */

/** Beyond this distance (metres) a positional sound is culled. */
export const SFX_MAX_DIST = 64;
/** Distance at which a sound has dropped to half volume. */
export const SFX_HALF_DIST = 14;
/** Floor so on-screen action never goes fully silent. */
const SFX_MIN_GAIN = 0.16;

export interface SpatialMix {
  gain: number;
  pan: number;
}

/**
 * Attenuation + pan for a world source heard from the listener (the camera's look point).
 * The camera looks down −Z with a slight +X offset, so world +X is "right" on screen.
 * Returns null when the source is too far away to bother playing.
 */
export function spatialMix(srcX: number, srcZ: number, listenerX: number, listenerZ: number): SpatialMix | null {
  const dx = srcX - listenerX;
  const dz = srcZ - listenerZ;
  const dist = Math.hypot(dx, dz);
  if (dist > SFX_MAX_DIST) return null;
  const falloff = 1 / (1 + (dist / SFX_HALF_DIST) * (dist / SFX_HALF_DIST));
  const gain = SFX_MIN_GAIN + (1 - SFX_MIN_GAIN) * falloff;
  const pan = Math.max(-0.85, Math.min(0.85, dx / 16));
  return { gain, pan };
}

/**
 * Allows at most `maxVoices` sounds of one category inside a sliding `windowMs` window.
 * Keeps a tiny ring of start times per category; no allocation after warm-up.
 */
export class VoiceLimiter {
  private readonly starts = new Map<string, number[]>();

  constructor(
    private readonly maxVoices = 2,
    private readonly windowMs = 100
  ) {}

  public allow(category: string, nowMs: number): boolean {
    let ring = this.starts.get(category);
    if (!ring) {
      ring = [];
      this.starts.set(category, ring);
    }
    let live = 0;
    for (let i = 0; i < ring.length; i++) if (nowMs - ring[i] < this.windowMs) live++;
    if (live >= this.maxVoices) return false;
    if (ring.length < this.maxVoices) {
      ring.push(nowMs);
    } else {
      // Replace the oldest start.
      let oldest = 0;
      for (let i = 1; i < ring.length; i++) if (ring[i] < ring[oldest]) oldest = i;
      ring[oldest] = nowMs;
    }
    return true;
  }

  public reset(): void {
    this.starts.clear();
  }
}
