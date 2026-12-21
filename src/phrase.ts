import { decayMs, preRollMs, roomNoise } from "./noise.ts";

// The worklet sends 20 ms of PCM per message. Segment by sample count, never
// by UI timers, so a missed animation frame cannot split or truncate a take.
export class PhraseGate {
  private pre: Float32Array[] = [];
  private blocks: Float32Array[] = [];
  private size = 0;
  private quiet = 0;
  private gaps = 0;
  private longestGap = 0;
  private onset = 0;
  private priorOnset = 0;
  private shortestPair = Infinity;
  private longestPair = 0;
  // Start conservatively, then let a quiet room admit much softer humming.
  private floor = 0.0025;
  private ambient = 0;
  private voiceBeforeNoise = 0;
  private noiseSamples = 0;
  private voiced = 0;
  private readonly sr: number;
  private readonly automatic: boolean;
  constructor(sr: number, automatic: boolean) {
    this.sr = sr;
    this.automatic = automatic;
  }
  get active() {
    // Keep the Talk controls still while testing a possible noise floor.
    return this.size > 0 && (!this.noiseSamples || this.voiceBeforeNoise > 0);
  }
  private audible(block: Float32Array, rms: number) {
    // Use a lower threshold once singing starts. Bound the extra level
    // needed in louder rooms so the floor doesn't mask a quiet voice.
    const threshold = this.size
      ? Math.min(1.8 * this.floor, 1.25 * this.floor + 0.004)
      : Math.min(3.2 * this.floor, 1.4 * this.floor + 0.006);
    // Only admit quieter entrances and fading tails if the waveform repeats.
    const heard = rms > (this.size ? 0.0025 : 0.004) && rms > threshold;
    if (
      !heard &&
      rms > (this.size ? 0.001 : 0.0025) &&
      (rms > 1.1 * this.floor || (this.floor <= 0.0025 && rms > 0.0025)) &&
      !roomNoise(block, this.sr, true)
    ) {
      // A full cycle already passed the stricter noise check.
      this.noiseSamples = 0;
      return true;
    }
    if (
      (!this.size && !heard) ||
      rms <= Math.max(0.001, this.floor * 1.2) ||
      rms >= 0.025 ||
      !roomNoise(block, this.sr)
    ) {
      this.noiseSamples = 0;
      return heard;
    }
    // Treat a brief burst as a possible hi-hat. Only learn a new floor
    // after 180 ms at a consistent level, counting it toward the pause.
    if (
      !this.noiseSamples ||
      Math.abs(rms - this.ambient) > this.ambient * 0.25
    ) {
      this.ambient = rms;
      this.voiceBeforeNoise = this.voiced;
      this.noiseSamples = 0;
    }
    this.ambient += 0.2 * (rms - this.ambient);
    this.noiseSamples += block.length;
    if (this.noiseSamples < 0.18 * this.sr) return heard;
    this.floor = this.ambient;
    this.voiced = this.voiceBeforeNoise;
    this.quiet = Math.max(this.quiet, this.noiseSamples - block.length);
    this.noiseSamples = 0;
    if (!this.voiced) this.reset();
    return false;
  }
  push(block: Float32Array, rms: number, bpm: number, windowBpm = bpm) {
    // Manual recording keeps every sample until Stop.
    const audible = !this.automatic || this.audible(block, rms);
    if (!this.size && !audible) {
      this.floor += 0.04 * (rms - this.floor);
      this.pre.push(block);
      if (this.pre.length > preRollMs / 20) this.pre.shift();
      return;
    }
    if (this.pre.length) {
      this.blocks = this.pre;
      this.pre = [];
      this.size = this.blocks.reduce((n, b) => n + b.length, 0);
    }
    this.blocks.push(block);
    this.size += block.length;
    if (audible) {
      const at = this.size - block.length;
      if (!this.voiced) this.onset = at;
      else if (this.quiet >= 0.04 * this.sr) {
        // Measure pairs of intervals. Swung eighths alternate long-short
        // even when the beat itself is steady.
        if (this.gaps) {
          const pair = (at - this.priorOnset) / this.sr;
          this.shortestPair = Math.min(this.shortestPair, pair);
          this.longestPair = Math.max(this.longestPair, pair);
        }
        this.gaps++;
        this.priorOnset = this.onset;
        this.onset = at;
        this.longestGap = Math.max(this.longestGap, this.quiet / this.sr);
      }
      this.quiet = 0;
      this.voiced += block.length;
    } else this.quiet += block.length;
    if (this.size >= (1920 / windowBpm + 0.19) * this.sr) return this.finish();
    if (!audible && this.quiet >= Math.round(this.tail(bpm) * this.sr))
      return this.finish();
  }
  private tail(bpm: number) {
    // Leave a breath for spoken edits and up to a beat for sparse rhythms.
    // Once a cadence emerges, use its longest rest with timing slack.
    const steady =
      this.voiced >= 0.6 * this.sr &&
      this.voiced >= 0.72 * (this.size - this.quiet);
    const wait = steady || this.gaps >= 3 ? this.longestGap + 0.08 : 60 / bpm;
    // Leave room for a skipped pulse, regardless of the chosen instrument.
    // Four short hits can establish a beat. For longer syllables wait for
    // another attack so a pause in a spoken request doesn't split it.
    let minimum = 0.62;
    const held = (this.size - this.quiet - this.onset) / this.sr;
    const spread = this.longestPair - this.shortestPair;
    if (this.gaps >= (held < 0.16 ? 3 : 4) && spread <= 0.045) {
      // After three complete pairs use the measured variation as slack.
      const slack = this.gaps < 6 ? 0.14 : 0.06 + spread;
      minimum = Math.min(
        minimum,
        Math.max(0.3, this.longestPair + slack - held),
      );
    }
    return Math.min(0.85, Math.max(minimum, wait));
  }
  finish() {
    const length =
      this.size -
      (this.automatic
        ? Math.max(0, this.quiet - Math.round((decayMs * this.sr) / 1000))
        : 0);
    let samples: Float32Array | undefined;
    if (length > 0 && (!this.automatic || this.voiced >= 0.055 * this.sr)) {
      samples = new Float32Array(length);
      let cursor = 0;
      for (const block of this.blocks) {
        if (cursor >= length) break;
        const left = length - cursor;
        samples.set(
          left < block.length ? block.subarray(0, left) : block,
          cursor,
        );
        cursor += block.length;
      }
    }
    this.reset();
    return samples;
  }
  reset() {
    this.pre = [];
    this.noiseSamples = 0;
    this.blocks = [];
    this.size = this.voiced = this.quiet = this.gaps = this.longestGap = 0;
    this.shortestPair = Infinity;
    this.longestPair = this.priorOnset = this.onset = 0;
  }
}
