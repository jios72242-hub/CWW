/**
 * Render resolution that follows the device.
 *
 * A low frame rate alone does not say that the GPU is overloaded: loading stutters, and a phone in
 * battery saver is held at 30 fps whatever it draws. So hitches are left out of the measurement,
 * and lowering the resolution is treated as a trial: if it does not raise the frame rate, the
 * sharp picture comes back and that frame rate is accepted as normal for this device.
 */

const FLOOR = 0.85;
const STEP = 0.25;
/** Below this the picture is made cheaper, from this on it may get sharper again. */
const LOW_FPS = 48;
const HIGH_FPS = 57;
/** One-second windows ignored after a scene change, while models and shaders arrive. */
const SETTLE_WINDOWS = 3;
const CLIMB_WINDOWS = 6;
const CLIMB_WINDOWS_MAX = 96;
/** A frame this many times longer than the usual one is a hitch, not a slow GPU. */
const HITCH = 2.5;

/** Sharpest HD resolution: 2x on phones. Large screens stay near 1.5x, at about 4 million pixels. */
export function hdPixelRatio(devicePixelRatio: number, width: number, height: number): number {
  const affordable = Math.sqrt(4_000_000 / Math.max(1, width * height));
  return Math.min(devicePixelRatio || 1, 2, Math.max(1.5, affordable));
}

interface Look {
  ratio: number;
  lowDetail: boolean;
}

export class AdaptiveQuality implements Look {
  /** Pixel ratio to draw with, and the sharpest one allowed. */
  public ratio = 1;
  public target = 1;
  public lowDetail = false;
  /** Frames per second of the last full window, hitches included. */
  public fps = 60;

  private readonly frames = new Float32Array(256);
  private count = 0;
  private windowMs = 0;
  private skip = SETTLE_WINDOWS;
  private lowWindows = 0;
  private highWindows = 0;
  private climbWindows = CLIMB_WINDOWS;
  /** Frame rate this device keeps to whatever it draws; 0 when unknown. */
  private heldFps = 0;
  /** The running trial: where it started, at what frame rate, and that before its last step. */
  private trial: (Look & { fps: number; before: number; over: boolean }) | null = null;
  /** Look before the last step up, until that step has proven itself. */
  private climbedFrom: Look | null = null;

  /** Starts over at full sharpness. */
  public reset(target: number): void {
    this.target = target;
    this.ratio = target;
    this.lowDetail = false;
    this.heldFps = 0;
    this.settle();
  }

  /** The canvas changed size: keeps what was learnt, only the limit moves. */
  public retarget(target: number): void {
    this.ratio = this.ratio === this.target ? target : Math.min(this.ratio, target);
    this.target = target;
  }

  /** A new scene is loading: do not judge the device by it. */
  public settle(): void {
    this.count = 0;
    this.windowMs = 0;
    this.skip = SETTLE_WINDOWS;
    this.lowWindows = 0;
    this.highWindows = 0;
    this.climbWindows = CLIMB_WINDOWS;
    this.trial = null;
    this.climbedFrom = null;
  }

  /** Feeds the time since the previous frame. True when `ratio` or `lowDetail` changed. */
  public frame(ms: number, adapt: boolean): boolean {
    // A long pause is a tab in the background, not a slow frame.
    if (ms > 2500) {
      this.settle();
      return false;
    }
    const sample = Math.min(ms, 500);
    if (this.count < this.frames.length) this.frames[this.count++] = sample;
    this.windowMs += sample;
    if (this.windowMs < 1000) return false;

    const steady = this.closeWindow();
    if (!adapt) return false;
    if (this.skip > 0) {
      this.skip -= 1;
      return false;
    }
    const { ratio, lowDetail } = this;
    this.judge(steady);
    return ratio !== this.ratio || lowDetail !== this.lowDetail;
  }

  /** Frame rate of the finished window without its hitches. */
  private closeWindow(): number {
    const sorted = this.frames.subarray(0, this.count).sort();
    this.fps = (this.count * 1000) / this.windowMs;
    const limit = sorted[this.count >> 1] * HITCH;
    let kept = 0;
    let ms = 0;
    for (; kept < sorted.length && sorted[kept] <= limit; kept++) ms += sorted[kept];
    this.count = 0;
    this.windowMs = 0;
    return (kept * 1000) / Math.max(1, ms);
  }

  private judge(fps: number): void {
    const low = this.heldFps ? Math.min(LOW_FPS, this.heldFps * 0.85) : LOW_FPS;
    const high = this.heldFps ? Math.min(HIGH_FPS, this.heldFps * 0.95) : HIGH_FPS;
    if (fps < low) {
      this.highWindows = 0;
      this.lowWindows += 1;
      if (this.climbedFrom) {
        // The last step up was one too many. Wait longer before the next try.
        this.show(this.climbedFrom);
        this.climbedFrom = null;
        this.climbWindows = Math.min(CLIMB_WINDOWS_MAX, this.climbWindows * 2);
      } else if (this.trial || this.lowWindows >= 2) {
        this.stepDown(fps);
      }
      return;
    }
    this.lowWindows = 0;
    this.trial = null;
    this.climbedFrom = null;
    this.highWindows = fps >= high ? this.highWindows + 1 : 0;
    if (this.highWindows < this.climbWindows) return;
    this.highWindows = 0;
    // Back at full speed: whatever held the frame rate is gone.
    if (fps >= HIGH_FPS) this.heldFps = 0;
    this.stepUp();
  }

  private stepUp(): void {
    if (!this.lowDetail && this.ratio >= this.target) return;
    this.climbedFrom = { ratio: this.ratio, lowDetail: this.lowDetail };
    this.show(
      this.lowDetail
        ? { ratio: this.ratio, lowDetail: false }
        : { ratio: Math.min(this.target, this.ratio + STEP), lowDetail: false }
    );
  }

  private stepDown(fps: number): void {
    const floor = Math.min(FLOOR, this.target);
    const atFloor = this.ratio <= floor;
    if (!this.trial) {
      if (atFloor && this.lowDetail) return;
      this.trial = { ratio: this.ratio, lowDetail: this.lowDetail, fps, before: fps, over: false };
      this.show(atFloor ? { ratio: floor, lowDetail: true } : { ratio: this.cheaper(fps, floor), lowDetail: this.lowDetail });
      return;
    }
    const trial = this.trial;
    if (trial.over) return;
    if (atFloor && this.lowDetail) {
      trial.over = true;
      if (fps < trial.fps * 1.15) {
        // Drawing far less changed nothing, so the picture was never the problem.
        this.heldFps = trial.fps;
        this.show(trial);
      } else if (fps < trial.before * 1.08) {
        // It helped up to a point where something else holds the frame rate: climb back to there.
        this.heldFps = fps;
      }
      return;
    }
    if (atFloor) {
      this.show({ ratio: floor, lowDetail: true });
    } else if (fps < trial.fps * 1.05) {
      // No gain so far: settle the question with one full drop instead of a slow slide.
      this.show({ ratio: floor, lowDetail: true });
    } else {
      trial.before = fps;
      this.show({ ratio: this.cheaper(fps, floor), lowDetail: this.lowDetail });
    }
  }

  /** The cost of a frame grows with the square of the ratio, so a very slow device drops at once. */
  private cheaper(fps: number, floor: number): number {
    const enough = Math.floor(this.ratio * Math.sqrt(fps / HIGH_FPS) * 20) / 20;
    return Math.max(floor, Math.min(this.ratio - STEP, enough));
  }

  private show(look: Look): void {
    this.ratio = Math.min(look.ratio, this.target);
    this.lowDetail = look.lowDetail;
    // The first window with a new buffer size is not representative.
    this.skip = 1;
  }
}
