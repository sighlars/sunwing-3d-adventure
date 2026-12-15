import type { GameState, SimEvent } from "./types";

const RING_LADDER_HZ = [523.25, 587.33, 659.25, 783.99, 987.77, 1174.66];

/**
 * Cinematic WebAudio Flight & Boss Audio Engine:
 * - Decodes bundled Lyria musical score (`lyria_score_b64.js`) with smooth filter dynamics
 * - Synthesizes real-time airspeed-mapped aerodynamic wind rush
 * - Plays weight-scaled procedural SFX for every gameplay event
 */
export class SunwingAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicFilter: BiquadFilterNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private musicStarted = false;
  private muted = false;
  private pitchCounter = 0;

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(next: boolean): void {
    this.muted = next;
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(next ? 0.0001 : 0.72, now, 0.04);
    }
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public unlock(): void {
    if (typeof window === "undefined") return;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      try {
        this.ctx = new AudioCtx();
      } catch {
        return;
      }

      const master = this.ctx.createGain();
      master.gain.value = this.muted ? 0.0001 : 0.72;
      master.connect(this.ctx.destination);
      this.masterGain = master;

      // Music bus
      this.musicFilter = this.ctx.createBiquadFilter();
      this.musicFilter.type = "lowpass";
      this.musicFilter.frequency.value = 1800;
      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = 0.28;
      this.musicFilter.connect(this.musicGain);
      this.musicGain.connect(master);

      // SFX bus
      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = 0.65;
      this.sfxGain.connect(master);

      // Aerodynamic continuous wind bed
      this.startWindBed();
      void this.startMusicScore();
    }

    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  private startWindBed(): void {
    if (!this.ctx || !this.sfxGain) return;
    const len = this.ctx.sampleRate * 2;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.04 * white) / 1.04;
      data[i] = last * 2.5;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;

    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = "bandpass";
    this.windFilter.frequency.value = 340;
    this.windFilter.Q.value = 1.4;

    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.001;

    src.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.sfxGain);
    src.start();
  }

  private async startMusicScore(): Promise<void> {
    if (this.musicStarted || !this.ctx || !this.musicFilter) return;
    this.musicStarted = true;
    try {
      const { decodeLyriaScoreArrayBuffer } = await import("../../audio/lyria_score_b64.js");
      const ab = await decodeLyriaScoreArrayBuffer();
      if (!ab || !this.ctx) return;
      const decoded = await this.ctx.decodeAudioData(ab.slice(0));
      const src = this.ctx.createBufferSource();
      src.buffer = decoded;
      src.loop = true;
      src.connect(this.musicFilter);
      src.start();
    } catch {
      // Score is optional; procedural synth SFX still run cleanly
    }
  }

  public updateContinuous(gameState: GameState, speed: number, phase: number): void {
    if (!this.ctx || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;

    if (this.musicFilter && this.musicGain) {
      const isPlaying = gameState === "playing";
      const targetFreq = isPlaying ? (phase === 3 ? 11000 : 7500) : gameState === "paused" ? 420 : 1900;
      const targetVol = gameState === "paused" ? 0.06 : isPlaying ? 0.30 : 0.18;
      this.musicFilter.frequency.setTargetAtTime(targetFreq, now, 0.18);
      this.musicGain.gain.setTargetAtTime(targetVol, now, 0.15);
    }

    if (this.windFilter && this.windGain) {
      if (gameState !== "playing") {
        this.windGain.gain.setTargetAtTime(0.0005, now, 0.12);
      } else {
        const norm = Math.max(0, Math.min(1, (speed - 18) / 44));
        this.windFilter.frequency.setTargetAtTime(280 + norm * 1150, now, 0.1);
        this.windGain.gain.setTargetAtTime(0.03 + norm * 0.11, now, 0.1);
      }
    }
  }

  private nextPitchJitter(): number {
    this.pitchCounter = (this.pitchCounter + 1) % 7;
    const offsets = [0.94, 1.03, 0.98, 1.06, 0.96, 1.04, 1.0];
    return offsets[this.pitchCounter];
  }

  private playTone(
    freqStart: number,
    freqEnd: number,
    duration: number,
    type: OscillatorType,
    volume: number,
    delay = 0
  ): void {
    if (!this.ctx || !this.sfxGain || this.muted || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freqStart), now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + Math.min(0.015, duration * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  public handleEvents(events: SimEvent[]): void {
    if (!this.ctx || this.muted || this.ctx.state !== "running") return;

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      switch (ev.type) {
        case "player_fire": {
          const j = this.nextPitchJitter();
          this.playTone(960 * j, 420 * j, 0.11, "triangle", 0.16);
          this.playTone(1440 * j, 820 * j, 0.08, "sine", 0.09);
          break;
        }
        case "ring_claimed": {
          const idx = Math.max(0, Math.min(RING_LADDER_HZ.length - 1, (ev.value ?? 1) - 1));
          const root = RING_LADDER_HZ[idx];
          this.playTone(root, root * 1.01, 0.35, "sine", 0.28, 0);
          this.playTone(root * 1.25, root * 1.26, 0.38, "triangle", 0.2, 0.06);
          this.playTone(root * 1.5, root * 1.52, 0.45, "sine", 0.22, 0.12);
          break;
        }
        case "barrel_roll": {
          this.playTone(260, 620, 0.22, "sine", 0.18);
          this.playTone(520, 240, 0.28, "triangle", 0.12, 0.12);
          break;
        }
        case "barrel_deflect": {
          this.playTone(880, 1760, 0.24, "sine", 0.26);
          this.playTone(1320, 1980, 0.2, "triangle", 0.16, 0.04);
          break;
        }
        case "surge_triggered": {
          this.playTone(190, 520, 0.38, "sawtooth", 0.14);
          this.playTone(392, 784, 0.42, "sine", 0.18, 0.05);
          break;
        }
        case "enemy_telegraph": {
          this.playTone(380, 740, 0.32, "sine", 0.1);
          break;
        }
        case "enemy_hit": {
          const j = this.nextPitchJitter();
          this.playTone(320 * j, 150 * j, 0.12, "square", 0.14);
          break;
        }
        case "enemy_destroyed": {
          this.playTone(220, 52, 0.34, "sawtooth", 0.28);
          this.playTone(680, 180, 0.26, "triangle", 0.18, 0.03);
          break;
        }
        case "boss_telegraph": {
          this.playTone(95, 190, 0.72, "sawtooth", 0.2);
          break;
        }
        case "boss_roar": {
          this.playTone(115, 42, 0.95, "sawtooth", 0.34);
          this.playTone(84, 36, 1.05, "square", 0.22, 0.04);
          break;
        }
        case "boss_core_destroyed": {
          this.playTone(180, 48, 0.55, "sawtooth", 0.32);
          this.playTone(587.33, 1174.66, 0.48, "triangle", 0.24, 0.06);
          this.playTone(880, 1760, 0.52, "sine", 0.22, 0.14);
          break;
        }
        case "player_hurt": {
          this.playTone(145, 46, 0.28, "sawtooth", 0.32);
          this.playTone(210, 82, 0.22, "square", 0.18);
          break;
        }
        case "phase_changed": {
          this.playTone(261.63, 261.63, 0.55, "triangle", 0.22, 0);
          this.playTone(392.0, 392.0, 0.65, "triangle", 0.22, 0.12);
          this.playTone(523.25, 523.25, 0.85, "sine", 0.26, 0.24);
          break;
        }
        case "victory": {
          const notes = [523.25, 659.25, 783.99, 987.77, 1046.5];
          notes.forEach((n, idx) => {
            this.playTone(n, n * 1.005, 0.85, "triangle", 0.22, idx * 0.1);
          });
          break;
        }
        case "defeat": {
          this.playTone(329.63, 293.66, 0.45, "triangle", 0.24, 0);
          this.playTone(261.63, 196.0, 0.65, "sawtooth", 0.2, 0.22);
          break;
        }
        default:
          break;
      }
    }
  }
}
