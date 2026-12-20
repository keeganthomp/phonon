// The worklet sends 20 ms of PCM per message. Segment by sample count, never
// by UI timers, so a missed animation frame cannot split or truncate a take.
type SpeechState = "model" | "off" | "waiting" | "partial" | "command";
export class PhraseGate {
  private pre: Float32Array[] = [];
  private blocks: Float32Array[] = [];
  private size = 0;
  private quiet = 0;
  private gaps = 0;
  private longestGap = 0;
  private floor = 0.0015;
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
    speech: SpeechState = "off",
  ) {
    const audible =
      rms >
      Math.max(
        this.active ? 0.004 : 0.008,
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
      if (this.quiet >= 0.04 * this.sr) {
        this.gaps++;
        this.longestGap = Math.max(this.longestGap, this.quiet / this.sr);
      }
      this.quiet = 0;
      this.voiced += block.length;
    } else this.quiet += block.length;
    if (this.size >= (1920 / bpm + 0.19) * this.sr) return this.finish();
    if (
      this.automatic &&
      this.quiet >= Math.round(this.tail(bpm, speech) * this.sr)
    )
      return this.finish();
  }
  private tail(bpm: number, speech: SpeechState) {
    if (speech === "command") return 0.06;
    if (speech === "partial") return 1;
    // A model hears speech as well as music. A short breath isn't a new request.
    const minimum = speech === "model" ? 0.62 : speech === "waiting" ? 0.44 : 0;
    // Keep room for a beat until the performer establishes a cadence.
    // Once established, allow the longest observed rest plus timing slack.
    const steady =
      this.voiced >= 0.6 * this.sr &&
      this.voiced >= 0.72 * (this.size - this.quiet);
    if (!steady && this.gaps < 3)
      return Math.min(0.85, Math.max(minimum, 0.42, 60 / bpm));
    const grid = Math.min(0.34, 15 / bpm);
    return Math.min(
      0.85,
      Math.max(minimum, steady ? 0.16 : 0.22, grid, this.longestGap + 0.08),
    );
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
  }
}
