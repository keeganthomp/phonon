import { measure } from "./listen.ts";
import { pitchOf } from "./pitch.ts";

export type LiveNote = { from: number; to: number; pitch: number };
export type LiveHit = { at: number; brightness: number; strength: number };
export type LivePoint = { at: number; pitch: number; level: number };

// Reread the last few seconds every 100 ms.
const tail = 2600,
  every = 5;

// A display-only reading of the phrase in progress. The full recording is
// still measured once it ends, and that measurement is what the model gets.
export class LiveTrace {
  points: LivePoint[] = [];
  notes: LiveNote[] = [];
  hits: LiveHit[] = [];
  // Phrase length so far in ms, and when its latest audio arrived.
  length = 0;
  updated = 0;
  state: "idle" | "singing" | "held" | "leaving" = "idle";
  left = 0;
  private window = new Float32Array(0);
  private recent: number[] = [];
  private audio = new Float32Array(0);
  private filled = 0;
  private blocks = 0;
  private rate = 0;

  start() {
    this.points = [];
    this.notes = [];
    this.hits = [];
    this.recent = [];
    this.length = this.filled = this.blocks = 0;
    this.state = "singing";
  }
  // Keep the finished phrase on screen while the model interprets it.
  hold() {
    if (this.state !== "singing") return;
    this.finish();
    this.state = "held";
  }
  leave(now: number) {
    if (this.state === "idle" || this.state === "leaving") return;
    this.state = "leaving";
    this.left = now;
  }
  clear() {
    this.state = "idle";
  }

  // Blocks arrive every 20 ms. Always slide the window so the first syllable
  // has context, but only draw while a phrase is open.
  push(block: Float32Array, rms: number, sr: number, now: number) {
    const size = Math.ceil(0.06 * sr);
    if (this.window.length !== size) this.window = new Float32Array(size);
    const fresh = block.length > size ? block.subarray(-size) : block;
    this.window.copyWithin(0, fresh.length);
    this.window.set(fresh, size - fresh.length);
    if (this.state !== "singing") return;
    this.rate = sr;
    const at = this.length;
    this.length += (1000 * block.length) / sr;
    this.updated = now;

    const loud = rms > 0.004;
    this.remember(block, sr);
    if (++this.blocks % every === 0) this.read(sr);

    // A median of three drops single-frame octave slips.
    this.recent.push(loud ? pitchOf(this.window, sr) : 0);
    if (this.recent.length > 3) this.recent.shift();
    const pitch = this.recent.toSorted((a, b) => a - b)[
      this.recent.length >> 1
    ];
    // The window's center and the median place this pitch 30 ms back.
    this.points.push({
      at: at - 30,
      pitch,
      level: Math.min(1, Math.sqrt(rms * 6)),
    });
  }

  private remember(block: Float32Array, sr: number) {
    const size = Math.ceil((tail * sr) / 1000);
    if (this.audio.length !== size) this.audio = new Float32Array(size);
    if (this.filled + block.length > size) {
      // Drop half at a time so most packets only append.
      const keep = Math.min(this.filled, size >> 1);
      this.audio.copyWithin(0, this.filled - keep, this.filled);
      this.filled = keep;
    }
    const fresh = block.subarray(0, size - this.filled);
    this.audio.set(fresh, this.filled);
    this.filled += fresh.length;
  }

  // Read the recent audio with the same detector as the finished take. Notes
  // older than this window are settled. Newer ones can still be revised.
  private read(sr: number) {
    const origin = this.length - (1000 * this.filled) / sr;
    // The first moments of a trimmed window can cut a note in half.
    const from = origin > 1 ? origin + 350 : 0;
    const { tones, hits } = measure(
      this.audio.subarray(0, this.filled),
      sr,
      40,
    );
    this.notes = this.notes.filter((n) => n.from < from);
    const settled = this.notes.at(-1);
    for (const [ms, pitch, , duration] of tones) {
      const at = origin + ms;
      const to = at + duration;
      if (at >= from && at >= (settled?.from ?? -99) + 60)
        this.notes.push({ from: at, to, pitch });
      // A long note can start before the window and still be sounding.
      else if (
        settled?.pitch === pitch &&
        to > settled.to &&
        at <= settled.to + 60
      )
        settled.to = to;
    }
    this.hits = this.hits.filter((h) => h.at < from);
    const last = this.hits.at(-1)?.at ?? -99;
    for (const [ms, brightness, strength] of hits)
      if (origin + ms >= from && origin + ms >= last + 60)
        this.hits.push({ at: origin + ms, brightness, strength });
  }

  // Include the last few packets once the phrase closes.
  private finish() {
    if (this.filled && this.rate) this.read(this.rate);
  }
}
