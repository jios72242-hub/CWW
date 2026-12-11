const STORAGE_KEY = 'cww.haptics';

const PATTERNS = {
  tap: 12,
  hit: 25,
  fire: 18,
  crash: [30, 40, 60],
  upgrade: [15, 40, 15, 40, 30]
} as const;

export type HapticPattern = keyof typeof PATTERNS;

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readStored(): boolean | null {
  const raw = storage()?.getItem(STORAGE_KEY);
  return raw === null || raw === undefined ? null : raw === '1';
}

let enabled = readStored() ?? true;

export function hapticsSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
}

export function isHapticsEnabled(): boolean {
  return enabled;
}

export function setHapticsEnabled(next: boolean): void {
  enabled = next;
  try {
    storage()?.setItem(STORAGE_KEY, next ? '1' : '0');
  } catch {
    // Storage can be unavailable (private mode); the preference then lasts for this session.
  }
}

/** Short vibration cue; silently does nothing when unsupported, disabled or blocked. */
export function vibrate(pattern: HapticPattern): void {
  if (!enabled || !hapticsSupported()) return;
  try {
    navigator.vibrate(PATTERNS[pattern] as number | number[]);
  } catch {
    // Some browsers reject the call unless the page had a user gesture.
  }
}
