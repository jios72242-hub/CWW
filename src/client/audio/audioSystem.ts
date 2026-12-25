import { BGM_DURATION_SEC, BgmPlayer } from './bgmPlayer.ts';
import { MusicLayerMixer, type MusicMood } from './musicLayers.ts';
import { VoiceLimiter, type SpatialMix } from './sfxMath.ts';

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
  private ambientFilter: BiquadFilterNode | null = null;
  private ambientSource: AudioBufferSourceNode | null = null;
  private sfxNoiseBuffer: AudioBuffer | null = null;
  private bgmPlayer: BgmPlayer | null = null;
  private muted = false;
  private underwater = false;
  /** ≤ 2 voices of one combat sound per 100 ms, so big volleys stay readable. */
  private readonly limiter = new VoiceLimiter(2, 100);
  private readonly musicMixer = new MusicLayerMixer();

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
        this.sfxNoiseBuffer = this.buildSfxNoiseBuffer();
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
    filter.frequency.value = this.underwater ? 160 : 320;
    src.connect(filter).connect(this.ambientGain);
    src.start();
    this.ambientFilter = filter;
    this.ambientSource = src;
  }

  private buildSfxNoiseBuffer(): AudioBuffer | null {
    if (!this.ctx) return null;
    try {
      const len = this.ctx.sampleRate;
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      return buf;
    } catch {
      return null;
    }
  }

  public setUnderwater(depthMeters: number): void {
    const next = depthMeters > 0.6;
    if (next === this.underwater) return;
    this.underwater = next;
    this.bgmPlayer?.setUnderwater(next);
    if (this.ctx && this.ambientFilter) {
      this.ambientFilter.frequency.setTargetAtTime(next ? 160 : 320, this.ctx.currentTime, 0.14);
    }
  }

  public playUiClick(): void {
    this.tone(540, 680, 0.05, 'sine', 0.08);
  }

  public playHookFire(): void {
    this.tone(240, 760, 0.14, 'triangle', 0.12);
    this.noiseBurst(900, 'bandpass', 0.09, 0.06, 0.03);
  }

  public playHarpoonFire(): void {
    this.tone(680, 190, 0.15, 'sawtooth', 0.13);
    this.noiseBurst(1200, 'bandpass', 0.08, 0.08, 0);
  }

  public playSplash(): void {
    this.noiseBurst(750, 'bandpass', 0.22, 0.11, 0);
    this.tone(240, 130, 0.14, 'sine', 0.07, 0.02);
  }

  public playTurboBoost(): void {
    this.tone(160, 480, 0.28, 'sawtooth', 0.11, 0);
    this.noiseBurst(520, 'lowpass', 0.32, 0.11, 0.02);
  }

  public playSonarPing(): void {
    this.tone(1180, 1180, 0.26, 'sine', 0.13, 0);
    this.tone(1760, 1760, 0.32, 'sine', 0.07, 0.14);
  }

  public playPingAlert(): void {
    this.tone(880, 1320, 0.12, 'triangle', 0.11, 0);
    this.tone(1320, 1560, 0.14, 'sine', 0.09, 0.09);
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
    this.tone(210, 340, 0.1, 'triangle', 0.12);
    this.noiseBurst(600, 'lowpass', 0.07, 0.08, 0.01);
  }

  /** Soft two-note blip for a teammate's quick phrase (`self` = own send, quieter). */
  public playChatPop(self: boolean): void {
    if (!this.limiter.allow('chat', performance.now())) return;
    const v = self ? 0.05 : 0.085;
    this.tone(880, 990, 0.06, 'sine', v);
    this.tone(1320, 1480, 0.08, 'triangle', v * 0.8, 0.055);
  }

  public playAlert(): void {
    this.tone(860, 620, 0.16, 'square', 0.11);
  }

  /**
   * Turret volley, distinct per level (docs/QOL_FEEDBACK_PLAN.md B2):
   * Lv1 catapult creak + wooden "thump", Lv2 blower air sweep + whistle, Lv3 tesla crackle + hum.
   */
  public playTurretFire(level: 1 | 2 | 3, mix: SpatialMix): void {
    if (!this.ctx || this.muted || !this.limiter.allow(`turret${level}`, performance.now())) return;
    const out = this.voiceOut(mix, 0.6);
    if (!out) return;
    if (level === 1) {
      this.tone(210, 128, 0.07, 'square', 0.03, 0, out);
      this.tone(150, 118, 0.05, 'triangle', 0.035, 0.035, out);
      this.tone(132, 44, 0.2, 'sine', 0.2, 0.05, out);
      this.noiseBurst(620, 'lowpass', 0.1, 0.07, 0.05, out);
    } else if (level === 2) {
      this.noiseSweep(480, 2800, 0.26, 0.11, 0, out);
      this.tone(1180, 2150, 0.2, 'sine', 0.045, 0.04, out);
      this.tone(160, 82, 0.13, 'triangle', 0.08, 0, out);
    } else {
      for (let i = 0; i < 4; i++) {
        this.noiseBurst(3000 + i * 950, 'highpass', 0.026, 0.085, i * 0.03 + Math.random() * 0.012, out);
      }
      this.tone(2000, 240, 0.09, 'square', 0.045, 0, out);
      this.tone(96, 114, 0.26, 'sawtooth', 0.035, 0.01, out);
    }
  }

  /** The shrimp's claw: a dry crack, then the thump of the bubble. It shuts SHRIMP_BEATS.snap after the shot was ordered. */
  public playShrimpSnap(level: 1 | 2 | 3, mix: SpatialMix): void {
    if (!this.ctx || this.muted || !this.limiter.allow('snap', performance.now())) return;
    const out = this.voiceOut(mix, 1.5);
    if (!out) return;
    const at = 0.8;
    this.noiseBurst(4200, 'highpass', 0.03, 0.16, at, out);
    this.tone(1900, 420, 0.045, 'square', 0.05, at, out);
    this.tone(150 - level * 12, 46, 0.22 + level * 0.03, 'sine', 0.2, at + 0.26, out);
    this.noiseBurst(700, 'lowpass', 0.24, 0.08, at + 0.26, out);
  }

  /** Short "啪" when a blow lands on an enemy; `heavy` adds a low knock. */
  public playHitThud(mix: SpatialMix, heavy = false): void {
    if (!this.ctx || this.muted || !this.limiter.allow('hit', performance.now())) return;
    const out = this.voiceOut(mix, 0.3);
    if (!out) return;
    this.noiseBurst(1750, 'bandpass', 0.045, 0.1, 0, out);
    this.tone(380, 190, 0.06, 'triangle', 0.07, 0, out);
    if (heavy) this.tone(120, 60, 0.12, 'sine', 0.12, 0.005, out);
  }

  /** Soft "噗" pop when an enemy goes down; `big` adds a sub boom and a second sparkle. */
  public playKillPop(mix: SpatialMix, big = false): void {
    if (!this.ctx || this.muted || !this.limiter.allow('kill', performance.now())) return;
    const out = this.voiceOut(mix, big ? 0.7 : 0.45);
    if (!out) return;
    this.tone(230, 58, 0.24, 'sine', 0.16, 0, out);
    this.noiseBurst(520, 'lowpass', 0.2, 0.09, 0, out);
    this.tone(990, 1480, 0.12, 'triangle', 0.05, 0.05, out);
    if (big) {
      this.tone(72, 30, 0.42, 'sine', 0.2, 0, out);
      this.tone(1320, 1980, 0.16, 'triangle', 0.045, 0.14, out);
    }
  }

  /**
   * Situation-driven BGM layers: crossfades the storm / siege / naval stems toward `target`
   * and fires the entrance stinger when a stem wakes up. Call once per frame.
   */
  public updateMusic(target: MusicMood, dt: number): void {
    const rose = this.musicMixer.step(target, dt);
    if (!this.bgmPlayer) return;
    this.bgmPlayer.setLayerLevels(this.musicMixer.levels, this.musicMixer.melodyDuck());
    if (rose) this.bgmPlayer.playStinger(rose);
  }

  public getMusicLevels(): Readonly<MusicMood> {
    return this.musicMixer.levels;
  }

  /** Per-voice pan + gain stage feeding the SFX bus; torn down after `lifeSec`. */
  private voiceOut(mix: SpatialMix, lifeSec: number): AudioNode | null {
    if (!this.ctx || !this.sfxGain) return null;
    try {
      const g = this.ctx.createGain();
      g.gain.value = Math.max(0, Math.min(1, mix.gain));
      let panner: StereoPannerNode | null = null;
      if (typeof this.ctx.createStereoPanner === 'function') {
        panner = this.ctx.createStereoPanner();
        panner.pan.value = Math.max(-1, Math.min(1, mix.pan));
        g.connect(panner);
        panner.connect(this.sfxGain);
      } else {
        g.connect(this.sfxGain);
      }
      window.setTimeout(() => {
        try {
          g.disconnect();
          panner?.disconnect();
        } catch {
          /* ignore */
        }
      }, Math.ceil((lifeSec + 0.4) * 1000));
      return g;
    } catch {
      return null;
    }
  }

  private noiseSweep(f1: number, f2: number, dur: number, vol: number, delay = 0, dest?: AudioNode): void {
    if (!this.ctx || !this.sfxGain || !this.sfxNoiseBuffer || this.muted) return;
    try {
      const t0 = this.ctx.currentTime + delay;
      const src = this.ctx.createBufferSource();
      src.buffer = this.sfxNoiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = 1.6;
      filter.frequency.setValueAtTime(f1, t0);
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, f2), t0 + dur);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(vol, t0 + dur * 0.35);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      src.connect(filter).connect(g).connect(dest ?? this.sfxGain);
      src.onended = () => {
        try {
          src.disconnect();
          filter.disconnect();
          g.disconnect();
        } catch {
          /* ignore */
        }
      };
      src.start(t0, Math.random() * 0.5);
      src.stop(t0 + dur + 0.02);
    } catch {
      /* ignore audio errors */
    }
  }

  private noiseBurst(
    freq: number,
    filterType: BiquadFilterType,
    dur: number,
    vol: number,
    delay = 0,
    dest?: AudioNode
  ): void {
    if (!this.ctx || !this.sfxGain || !this.sfxNoiseBuffer || this.muted) return;
    try {
      const t0 = this.ctx.currentTime + delay;
      const src = this.ctx.createBufferSource();
      src.buffer = this.sfxNoiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.setValueAtTime(freq, t0);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(vol, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      src.connect(filter).connect(g).connect(dest ?? this.sfxGain);
      src.onended = () => {
        try {
          src.disconnect();
          filter.disconnect();
          g.disconnect();
        } catch {
          /* ignore */
        }
      };
      src.start(t0);
      src.stop(t0 + dur + 0.02);
    } catch {
      /* ignore audio errors */
    }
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
    delay = 0,
    dest?: AudioNode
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
      osc.connect(g).connect(dest ?? this.sfxGain);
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
