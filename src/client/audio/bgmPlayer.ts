/**
 * Seamless 3-minute (180s) procedural background soundtrack for 《海上翻身》.
 *
 * Arranged as 90 bars at 120 BPM (0.5s/beat, 2.0s/bar = 180.0s exact loop) across
 * six 30-second nautical chapters:
 *   1. 0:00-0:30  晨曦海平线  Gentle sunlit pad + warm plucked ukulele arpeggio
 *   2. 0:30-1:00  晴空木筏    Bright marimba theme + upright bass + light shaker
 *   3. 1:00-1:30  工坊号子    Lively call-and-response reed melody + steady groove
 *   4. 1:30-2:00  深海奇遇    Floating Am7/Fmaj7 glass-bell chords + sparkling arps
 *   5. 2:00-2:30  晚风归航    Warm guitar/marimba duet & lyrical sunset bridge
 *   6. 2:30-3:00  翻身再出发  Upbeat reprise settling back to Cmaj9 for seamless loop
 */

export const BGM_DURATION_SEC = 180;
export const BGM_BPM = 120;
export const BGM_BAR_SEC = 2.0;
export const BGM_TOTAL_BARS = BGM_DURATION_SEC / BGM_BAR_SEC; // 90 bars

export interface BgmSectionDef {
  name: string;
  startBar: number;
  endBar: number; // exclusive
  chords: readonly number[][]; // 4-bar or 2-bar MIDI chord cycle
  melodyPattern: readonly number[]; // 16 eighth-note offsets per 2-bar phrase (-1 = rest)
  bassPattern: readonly number[]; // 8 quarter-note degrees per 2-bar phrase
  shaker: boolean;
  reeds: boolean;
  bells: boolean;
}

export const BGM_SECTIONS: readonly BgmSectionDef[] = [
  {
    name: 'Morning Horizon',
    startBar: 0,
    endBar: 15,
    chords: [
      [60, 64, 67, 71], // Cmaj7
      [65, 69, 72, 76], // Fmaj7
      [67, 71, 74, 77], // G7
      [60, 64, 67, 74]  // Cmaj9
    ],
    melodyPattern: [12, -1, 16, -1, 19, -1, 14, 12, 16, -1, 19, 21, 19, -1, 14, -1],
    bassPattern: [0, -1, 0, 7, 0, -1, 4, -1],
    shaker: false,
    reeds: false,
    bells: false
  },
  {
    name: 'Sunny Raft Groove',
    startBar: 15,
    endBar: 30,
    chords: [
      [60, 64, 67, 72], // C
      [67, 71, 74, 79], // G
      [57, 60, 64, 69], // Am
      [65, 69, 72, 76]  // Fmaj7
    ],
    melodyPattern: [12, 16, 19, -1, 24, 21, 19, 16, 14, 16, 19, 21, 19, 16, 14, -1],
    bassPattern: [0, 7, 0, 7, 0, 7, 4, 7],
    shaker: true,
    reeds: false,
    bells: false
  },
  {
    name: 'Workshop Shanty',
    startBar: 30,
    endBar: 45,
    chords: [
      [62, 65, 69, 72], // Dm7
      [67, 71, 74, 77], // G7
      [60, 64, 67, 72], // C
      [57, 60, 64, 67]  // Am7
    ],
    melodyPattern: [14, -1, 17, 19, 21, 19, 17, 14, 16, 19, 24, -1, 21, 19, 16, 14],
    bassPattern: [0, 4, 7, 4, 0, 4, 7, 5],
    shaker: true,
    reeds: true,
    bells: false
  },
  {
    name: 'Deep Sea Wonder',
    startBar: 45,
    endBar: 60,
    chords: [
      [57, 60, 64, 67], // Am7
      [65, 69, 72, 76], // Fmaj7
      [60, 64, 67, 71], // Cmaj7
      [64, 67, 71, 74]  // Em7
    ],
    melodyPattern: [24, -1, 23, 19, -1, 21, 19, 16, 14, -1, 16, 19, 23, -1, 24, -1],
    bassPattern: [0, -1, 7, -1, 0, -1, 5, -1],
    shaker: false,
    reeds: false,
    bells: true
  },
  {
    name: 'Sunset Breeze',
    startBar: 60,
    endBar: 75,
    chords: [
      [65, 69, 72, 76], // Fmaj7
      [67, 71, 74, 79], // G6
      [64, 67, 71, 76], // Em7
      [57, 60, 64, 71]  // Am9
    ],
    melodyPattern: [16, 19, 21, -1, 24, -1, 21, 19, 16, 14, 12, -1, 14, 16, 19, -1],
    bassPattern: [0, 7, 4, 7, 0, 7, 5, 4],
    shaker: true,
    reeds: true,
    bells: true
  },
  {
    name: 'Golden Return',
    startBar: 75,
    endBar: 90,
    chords: [
      [60, 64, 67, 72], // C
      [65, 69, 72, 76], // Fmaj7
      [67, 71, 74, 77], // G7
      [60, 64, 67, 74]  // Cmaj9
    ],
    melodyPattern: [12, 16, 19, 24, 21, 19, 16, -1, 14, 17, 19, 23, 24, -1, 19, -1],
    bassPattern: [0, 7, 0, 7, 0, 4, 7, -1],
    shaker: true,
    reeds: false,
    bells: true
  }
];

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function sectionForBar(barIndex: number): BgmSectionDef {
  const b = ((barIndex % BGM_TOTAL_BARS) + BGM_TOTAL_BARS) % BGM_TOTAL_BARS;
  for (const s of BGM_SECTIONS) {
    if (b >= s.startBar && b < s.endBar) return s;
  }
  return BGM_SECTIONS[0];
}

/**
 * Lookahead Web Audio step sequencer playing a 180s seamless single-track loop.
 */
export class BgmPlayer {
  private readonly ctx: AudioContext;
  private readonly musicGain: GainNode;
  private readonly lpFilter: BiquadFilterNode;
  private timerId: number | null = null;
  private running = false;
  private muted = false;
  private targetVolume = 0.2;
  private nextStepTime = 0;
  private stepIndex = 0; // eighth notes: 4 beats * 2 = 8 per bar, 720 steps per 180s loop
  private noiseBuffer: AudioBuffer | null = null;

  constructor(ctx: AudioContext, destination: AudioNode) {
    this.ctx = ctx;
    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = 0;
    this.lpFilter = ctx.createBiquadFilter();
    this.lpFilter.type = 'lowpass';
    this.lpFilter.frequency.value = 3400;
    this.lpFilter.Q.value = 0.6;
    this.musicGain.connect(this.lpFilter);
    this.lpFilter.connect(destination);
    this.noiseBuffer = this.buildShakerNoise();
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.nextStepTime = this.ctx.currentTime + 0.08;
    this.syncGain();
    this.scheduleAhead();
    this.timerId = window.setInterval(() => this.scheduleAhead(), 100);
  }

  public stop(): void {
    this.running = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.syncGain();
  }

  public isPlaying(): boolean {
    return this.running;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.syncGain();
  }

  public setVolume(vol: number): void {
    this.targetVolume = Math.max(0, Math.min(0.6, vol));
    this.syncGain();
  }

  public setUnderwater(submerged: boolean): void {
    const now = this.ctx.currentTime;
    this.lpFilter.frequency.setTargetAtTime(submerged ? 440 : 3400, now, 0.14);
  }

  private syncGain(): void {
    const now = this.ctx.currentTime;
    const gainVal = this.running && !this.muted ? this.targetVolume : 0;
    this.musicGain.gain.setTargetAtTime(gainVal, now, 0.08);
  }

  private buildShakerNoise(): AudioBuffer | null {
    try {
      const len = Math.floor(this.ctx.sampleRate * 0.08);
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      }
      return buf;
    } catch {
      return null;
    }
  }

  private scheduleAhead(): void {
    if (!this.running || this.ctx.state === 'suspended') return;
    const stepDur = BGM_BAR_SEC / 8; // 0.25s per eighth note
    const horizon = this.ctx.currentTime + 0.28;
    while (this.nextStepTime < horizon) {
      this.scheduleStep(this.stepIndex, this.nextStepTime, stepDur);
      this.nextStepTime += stepDur;
      this.stepIndex = (this.stepIndex + 1) % (BGM_TOTAL_BARS * 8);
    }
  }

  private scheduleStep(globalStep: number, when: number, stepDur: number): void {
    if (this.muted) return;
    const bar = Math.floor(globalStep / 8);
    const beatEighth = globalStep % 8; // 0..7 inside the bar
    const phraseStep = globalStep % 16; // 0..15 across 2 bars
    const section = sectionForBar(bar);
    const chord = section.chords[bar % section.chords.length];
    const barRoot = chord[0];
    // Softly taper the final 2 bars so bar 89 glides cleanly back to bar 0.
    const loopTaper = bar >= BGM_TOTAL_BARS - 2 ? (bar === BGM_TOTAL_BARS - 1 ? 0.62 : 0.8) : 1.0;

    // 1. Warm sustained ocean pad at bar downbeats (even bars)
    if (beatEighth === 0) {
      const padVol = (bar % 2 === 0 ? 0.055 : 0.035) * loopTaper;
      for (let i = 0; i < 3; i++) {
        this.playVoice(midiToHz(chord[i]), when, 1.85, 'sine', padVol, 0.14);
      }
    }

    // 2. Ukulele / acoustic pluck arpeggio every eighth note
    const arpIdx = beatEighth % chord.length;
    const arpNote = chord[arpIdx] + (beatEighth >= 4 ? 12 : 0);
    this.playVoice(midiToHz(arpNote), when, stepDur * 1.4, 'triangle', 0.055 * loopTaper, 0.008);

    // 3. Warm upright bass
    const bassOffset = section.bassPattern[beatEighth];
    if (bassOffset >= 0) {
      const bassMidi = (barRoot % 12) + 36 + bassOffset;
      this.playVoice(midiToHz(bassMidi), when, stepDur * 1.8, 'triangle', 0.12 * loopTaper, 0.01);
    }

    // 4. Expressive marimba / reed lead melody
    const melOffset = section.melodyPattern[phraseStep];
    if (melOffset >= 0) {
      const melMidi = 60 + melOffset;
      this.playVoice(midiToHz(melMidi), when, stepDur * 1.5, 'sine', 0.11 * loopTaper, 0.005);
      // Harmonic fifth/overtone for woody marimba bite
      this.playVoice(midiToHz(melMidi + 12), when, stepDur * 0.55, 'sine', 0.03 * loopTaper, 0.003);
      if (section.reeds && phraseStep % 2 === 0) {
        this.playVoice(midiToHz(melMidi - 12), when, stepDur * 1.7, 'sawtooth', 0.022 * loopTaper, 0.03);
      }
    }

    // 5. Shimmering glass bells on Deep Sea / Golden sections
    if (section.bells && (beatEighth === 2 || beatEighth === 6)) {
      const bellMidi = chord[(beatEighth / 2) % chord.length] + 12;
      this.playVoice(midiToHz(bellMidi), when, 0.65, 'sine', 0.048 * loopTaper, 0.004);
    }

    // 6. Soft brushed ocean shaker percussion
    if (section.shaker && this.noiseBuffer && beatEighth % 2 === 1) {
      this.playShaker(when, (beatEighth === 3 || beatEighth === 7 ? 0.042 : 0.024) * loopTaper);
    }
  }

  private playVoice(
    freq: number,
    when: number,
    dur: number,
    type: OscillatorType,
    peakGain: number,
    attackSec: number
  ): void {
    try {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, when);
      g.gain.setValueAtTime(0.0001, when);
      g.gain.linearRampToValueAtTime(peakGain, when + attackSec);
      g.gain.exponentialRampToValueAtTime(0.0008, when + dur);
      osc.connect(g).connect(this.musicGain);
      osc.start(when);
      osc.stop(when + dur + 0.02);
    } catch {
      /* ignore audio context closed mid-schedule */
    }
  }

  private playShaker(when: number, gain: number): void {
    if (!this.noiseBuffer) return;
    try {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'highpass';
      bp.frequency.value = 3200;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(gain, when);
      g.gain.exponentialRampToValueAtTime(0.0008, when + 0.06);
      src.connect(bp).connect(g).connect(this.musicGain);
      src.start(when);
      src.stop(when + 0.07);
    } catch {
      /* ignore */
    }
  }

  public dispose(): void {
    this.stop();
    try {
      this.musicGain.disconnect();
      this.lpFilter.disconnect();
    } catch {
      /* ignore */
    }
  }
}
