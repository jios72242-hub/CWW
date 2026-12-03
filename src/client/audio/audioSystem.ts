import { BGM_DURATION_SEC, BgmPlayer } from './bgmPlayer.ts';

export { BGM_DURATION_SEC };

/**
 * Procedural Web Audio synthesizer for ocean ambience, 3-minute looping BGM,
 * salvage hooks, harpoon combat, storms, building, and extraction fanfare.
 */
export class AudioSystem {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private ambientGain: GainNode | null = null;
  private ambientSource: AudioBufferSourceNode | null = null;
  private bgmPlayer: BgmPlayer | null = null;
  private muted = false;

  public unlock(): void {
    if (typeof window === 'undefined') return;
    try {
      if (!this.ctx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.sfxGain = this.ctx.createGain();
        this.ambientGain = this.ctx.createGain();
        this.sfxGain.connect(this.masterGain);
        this.ambientGain.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);
        this.bgmPlayer = new BgmPlayer(this.ctx, this.masterGain);
        this.bgmPlayer.setMuted(this.muted);
        this.syncGains();
        this.startAmbientLoop();
        this.bgmPlayer.start();
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
    } catch {
      /* ignore audio errors */
    }
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    this.bgmPlayer?.setMuted(this.muted);
    this.syncGains();
    return this.muted;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public isBgmPlaying(): boolean {
    return Boolean(this.bgmPlayer?.isPlaying());
  }

  public setSuspended(hidden: boolean): void {
    if (!this.ctx) return;
    try {
      if (hidden) {
        if (this.ctx.state === 'running') {
          void this.ctx.suspend();
        }
      } else if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
    } catch {
      /* ignore audio errors */
    }
  }

  private syncGains(): void {
    if (!this.ctx || !this.masterGain || !this.sfxGain || !this.ambientGain) return;
    const now = this.ctx.currentTime;
    this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.72, now, 0.03);
    this.sfxGain.gain.setTargetAtTime(0.85, now, 0.03);
    this.ambientGain.gain.setTargetAtTime(0.14, now, 0.05);
  }

  private startAmbientLoop(): void {
    if (!this.ctx || !this.ambientGain || this.ambientSource) return;
    const sr = this.ctx.sampleRate;
    const len = sr * 2;
    const buf = this.ctx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      const swell = 0.65 + 0.35 * Math.sin((i / len) * Math.PI * 2);
      data[i] = last * 2.2 * swell;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 320;
    src.connect(filter).connect(this.ambientGain);
    src.start();
    this.ambientSource = src;
  }

  public playUiClick(): void {
    this.tone(540, 680, 0.05, 'sine', 0.08);
  }

  public playHookFire(): void {
    this.tone(260, 740, 0.12, 'triangle', 0.13);
  }

  public playHarpoonFire(): void {
    this.tone(680, 210, 0.14, 'sawtooth', 0.14);
  }

  public playCollect(): void {
    this.tone(523, 784, 0.13, 'sine', 0.12);
    this.tone(784, 1046, 0.15, 'triangle', 0.1, 0.07);
  }

  public playEatDrink(): void {
    this.tone(330, 490, 0.09, 'sine', 0.1);
    this.tone(440, 620, 0.1, 'sine', 0.09, 0.08);
  }

  public playBuild(): void {
    this.tone(240, 360, 0.09, 'triangle', 0.12);
  }

  public playAlert(): void {
    this.tone(860, 620, 0.16, 'square', 0.11);
  }

  public playStormThunder(): void {
    this.tone(115, 42, 0.45, 'sawtooth', 0.15);
  }

  public playExtractSuccess(): void {
    this.tone(523, 523, 0.12, 'triangle', 0.12, 0);
    this.tone(659, 659, 0.12, 'triangle', 0.12, 0.11);
    this.tone(784, 1046, 0.26, 'sine', 0.15, 0.22);
  }

  private tone(
    f1: number,
    f2: number,
    dur: number,
    type: OscillatorType,
    vol: number,
    delay = 0
  ): void {
    if (!this.ctx || !this.sfxGain || this.muted) return;
    try {
      const t0 = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(f1, t0);
      osc.frequency.exponentialRampToValueAtTime(Math.max(25, f2), t0 + dur);
      g.gain.setValueAtTime(vol, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      osc.connect(g).connect(this.sfxGain);
      osc.onended = () => {
        try {
          osc.disconnect();
          g.disconnect();
        } catch {
          /* ignore */
        }
      };
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch {
      /* ignore audio errors */
    }
  }

  public dispose(): void {
    if (this.bgmPlayer) {
      this.bgmPlayer.dispose();
      this.bgmPlayer = null;
    }
    if (this.ambientSource) {
      try {
        this.ambientSource.stop();
      } catch {
        // Ignore
      }
      this.ambientSource = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
