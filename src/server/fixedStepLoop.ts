/**
 * Fixed-rate simulation loop that does not drift.
 *
 * `setInterval(step, 50)` runs a little late every time (timer lateness plus the tick's own work),
 * and those few milliseconds are lost for good: the server ended up simulating fewer than 20 ticks
 * per real second while clients predicted at a true 20Hz. This loop keeps a due time that advances
 * by exactly one step per simulated tick and sleeps until the next one, so a late wake simply runs
 * the step it owes. A long stall (GC, slow disk) is not replayed all at once: at most
 * `maxCatchUpSteps` run per wake and a backlog beyond `maxBacklogMs` is dropped.
 */
export interface FixedStepLoopOptions {
  /** Most steps run in one wake while catching up (default 4). */
  maxCatchUpSteps?: number;
  /** Backlog beyond this is dropped instead of replayed (default 250ms). */
  maxBacklogMs?: number;
  now?: () => number;
  /** Called with the dropped backlog in ms when the loop gives up catching up. */
  onOverrun?: (droppedMs: number) => void;
}

export class FixedStepLoop {
  private readonly maxCatchUpSteps: number;
  private readonly maxBacklogMs: number;
  private readonly now: () => number;
  private readonly onOverrun?: (droppedMs: number) => void;
  private readonly stepMs: number;
  private readonly onStep: () => void;
  private nextDueMs = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  // Plain fields, not parameter properties: the server runs under Node's type stripping.
  constructor(stepMs: number, onStep: () => void, options: FixedStepLoopOptions = {}) {
    this.stepMs = stepMs;
    this.onStep = onStep;
    this.maxCatchUpSteps = options.maxCatchUpSteps ?? 4;
    this.maxBacklogMs = options.maxBacklogMs ?? 250;
    this.now = options.now ?? (() => performance.now());
    this.onOverrun = options.onOverrun;
  }

  public get running(): boolean {
    return this.timer !== null;
  }

  public start(): void {
    if (this.timer) return;
    this.nextDueMs = this.now() + this.stepMs;
    this.schedule();
  }

  public stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Runs every step that is due at `nowMs` (bounded); returns how many ran. */
  public runDue(nowMs: number): number {
    let steps = 0;
    while (steps < this.maxCatchUpSteps && nowMs >= this.nextDueMs) {
      this.nextDueMs += this.stepMs;
      steps += 1;
      this.onStep();
    }
    const backlogMs = nowMs - this.nextDueMs;
    if (backlogMs > this.maxBacklogMs) {
      this.nextDueMs = nowMs + this.stepMs;
      this.onOverrun?.(backlogMs);
    }
    return steps;
  }

  private schedule(): void {
    const delay = Math.max(0, this.nextDueMs - this.now());
    this.timer = setTimeout(() => {
      if (!this.timer) return;
      this.runDue(this.now());
      if (this.timer) this.schedule();
    }, delay);
  }
}
