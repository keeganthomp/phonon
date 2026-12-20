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
  private shortest = Infinity;
  private longest = 0;
  // Start conservatively, then let a quiet room admit much softer humming.
  private floor = 0.0025;
  private voiced = 0;
  private readonly sr: number;
  private readonly automatic: boolean;
  constructor(sr: number, automatic: boolean) {
    this.sr = sr;
    this.automatic = automatic;
  }
  get active() {
    return this.size > 0;
  }
  push(
    block: Float32Array,
    rms: number,
    bpm: number,
    windowBpm = bpm,
    focused = false,
  ) {
    const audible =
      rms >
      Math.max(
        this.active ? 0.0025 : 0.004,
        this.floor * (this.active ? 1.8 : 3.2),
      );
    if (this.automatic && !this.active && !audible) {
      this.floor += 0.04 * (rms - this.floor);
      this.pre.push(block);
      if (this.pre.length > 6) this.pre.shift();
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
        this.gaps++;
        const interval = (at - this.onset) / this.sr;
        this.onset = at;
        this.shortest = Math.min(this.shortest, interval);
        this.longest = Math.max(this.longest, interval);
        this.longestGap = Math.max(this.longestGap, this.quiet / this.sr);
      }
      this.quiet = 0;
      this.voiced += block.length;
    } else this.quiet += block.length;
    if (this.size >= (1920 / windowBpm + 0.19) * this.sr) return this.finish();
    if (
      this.automatic &&
      !audible &&
      this.quiet >= Math.round(this.tail(bpm, focused) * this.sr)
    )
      return this.finish();
  }
  private tail(bpm: number, focused: boolean) {
    // Leave a breath for spoken edits and up to a beat for sparse rhythms.
    // Once a cadence emerges, use its longest rest with timing slack.
    const steady =
      this.voiced >= 0.6 * this.sr &&
      this.voiced >= 0.72 * (this.size - this.quiet);
    const wait = steady || this.gaps >= 3 ? this.longestGap + 0.08 : 60 / bpm;
    // Count two pulses from the last attack. A held note has already used
    // part of that time. A short one still needs room for a skipped beat.
    let minimum = 0.62;
    if (focused && this.gaps >= 3) minimum = 0.4;
    else if (this.gaps >= 5 && this.longest - this.shortest <= 0.045) {
      const held = (this.size - this.quiet - this.onset) / this.sr;
      minimum = Math.min(
        minimum,
        Math.max(0.4, 2 * this.longest + 0.06 - held),
      );
    }
    return Math.min(0.85, Math.max(minimum, wait));
  }
  finish() {
    const length =
      this.size -
      (this.automatic
        ? Math.max(0, this.quiet - Math.round(0.09 * this.sr))
        : 0);
    let samples: Float32Array | undefined;
    if (length > 0 && (!this.automatic || this.voiced >= 0.055 * this.sr)) {
      samples = new Float32Array(length);
      let cursor = 0;
      for (const block of this.blocks) {
        if (cursor >= length) break;
        samples.set(block.subarray(0, length - cursor), cursor);
        cursor += block.length;
      }
    }
    this.reset();
    return samples;
  }
  reset() {
    this.pre = [];
    this.blocks = [];
    this.size = this.voiced = this.quiet = this.gaps = this.longestGap = 0;
    this.shortest = Infinity;
    this.longest = this.onset = 0;
  }
}
