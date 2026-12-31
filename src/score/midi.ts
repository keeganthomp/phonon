import {
  emptyScore,
  hasMusic,
  names,
  byTime,
  drumLane,
  maxEvents,
  minLength,
  steps,
  synthLane,
  trackName,
  validate,
  type Note,
  type Score,
} from "./score.ts";

export const maxMidiBytes = 1 << 20;
const ppq = 960;
const drumChannel = 9;
const tooMany = () =>
  Error(`Use up to ${maxEvents} MIDI notes per instrument.`);

// Zero-based General MIDI programs, in the same variant order as the score.
const programs = [[0, 4, 10], [89], [38], [], [80, 45, 62]];
const percussion = [36, 38, 42, 39, 46, 45, 37];
const kit = new Map(percussion.map((key, i) => [key, i + 1]));
for (const [key, id] of [
  [35, 1],
  [40, 2],
  [44, 3],
  [41, 6],
  [43, 6],
])
  kit.set(key, id);
// The kit sound for a General MIDI drum key.
export const kitSound = (key: number) => kit.get(key);

function delta(out: number[], value: number, more = false) {
  if (value >= 128) delta(out, value >> 7, true);
  out.push((value & 127) | (more ? 128 : 0));
}

// A type-1 file starts with a conductor track. Each part has its own channel
// and ends on the same bar line, including trailing rests.
export function writeMidi(score: Score): Uint8Array<ArrayBuffer> {
  score = validate(score);
  if (!hasMusic(score)) throw Error("Add notes before exporting MIDI.");
  const parts = score.tracks.filter((t) => t.length).length;
  const text = new TextEncoder();
  const file = [
    ...text.encode("MThd"),
    0,
    0,
    0,
    6,
    0,
    1,
    0,
    parts + 1,
    ppq >> 8,
    ppq & 255,
  ];
  const end = (steps(score) * ppq) / 4;
  function append(track: number[], tick = 0) {
    delta(track, end - tick);
    track.push(0xff, 0x2f, 0);
    // At most 128 notes, so the track length fits in two bytes.
    file.push(
      ...text.encode("MTrk"),
      0,
      0,
      track.length >> 8,
      track.length & 255,
      ...track,
    );
  }
  const us = Math.round(60_000_000 / score.bpm);
  const tempo = [0, 0xff, 0x51, 3, us >> 16, (us >> 8) & 255, us & 255];
  const meter = [0, 0xff, 0x58, 4, 4, 2, 24, 8];
  append([...tempo, ...meter]);
  for (const [lane, notes] of score.tracks.entries()) {
    if (!notes.length) continue;
    const name = text.encode(trackName(score, lane));
    const track = [0, 0xff, 3, name.length, ...name];
    const channel = lane === drumLane ? drumChannel : lane;
    const variant =
      lane === 0 ? score.style : lane === synthLane ? score.synth : 0;
    if (lane !== drumLane)
      track.push(0, 0xc0 | channel, programs[lane][variant]);

    // Like the engine, a new strike ends the previous gate on the same key.
    // Resolve this backwards so a stale note-off can't silence a new note.
    const events: number[][] = [];
    const next = new Map<number, number>();
    for (const [at, pitch, length, velocity = 1] of notes.toSorted(
      (a, b) => b[0] - a[0],
    )) {
      const key = lane === drumLane ? percussion[pitch - 1] : pitch;
      const start = Math.min(end - 1, Math.round((at * ppq) / 4));
      const stop = Math.min(
        next.get(key) ?? end,
        Math.round(((at + length) * ppq) / 4),
      );
      if (stop <= start)
        throw Error("Separate repeated notes by at least one MIDI tick.");
      next.set(key, start);
      events.push(
        [start, 0x90 | channel, key, Math.max(1, Math.round(velocity * 127))],
        [stop, 0x80 | channel, key, 0],
      );
    }
    let tick = 0;
    // Equal ticks sort note-offs before note-ons, preserving chord order.
    for (const [at, status, pitch, value] of events.sort(
      (a, b) => a[0] - b[0] || a[1] - b[1],
    )) {
      delta(track, at - tick);
      track.push(status, pitch, value);
      tick = at;
    }
    append(track, tick);
  }
  return new Uint8Array(file);
}

function invalid(): never {
  throw Error("Incomplete or malformed MIDI. Try exporting the file again.");
}

// Limit every read to the enclosing chunk. No allocation uses file lengths.
class Reader {
  offset = 0;
  bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }
  take(n: number) {
    const start = this.offset;
    this.offset += n;
    if (this.offset > this.bytes.length) invalid();
    return this.bytes.subarray(start, this.offset);
  }
  byte() {
    if (this.offset >= this.bytes.length) invalid();
    return this.bytes[this.offset++];
  }
  number(bytes: number) {
    let n = 0;
    while (bytes--) n = 256 * n + this.byte();
    return n;
  }
  chunk(id: string) {
    for (const c of id) if (this.byte() !== c.charCodeAt(0)) invalid();
    return new Reader(this.take(this.number(4)));
  }
  variable(): number {
    let n = 0;
    for (let i = 0; i < 4; i++) {
      const b = this.byte();
      n = n * 128 + (b & 127);
      if (b < 128) return n;
    }
    invalid();
  }
  data() {
    const n = this.byte();
    if (n >= 128) invalid();
    return n;
  }
}

// A MIDI track can carry multiple channels. Each has independent sustain,
// program and key state. Keep integer ticks until all gates are resolved.
class Part {
  notes: Note[] = [];
  program?: number;
  down = new Map<number, Note>();
  ringing = new Map<number, Note>();
  pedal = false;

  release(tick: number) {
    for (const note of this.ringing.values()) note[2] = tick - note[0];
    this.ringing.clear();
  }

  message(kind: number, key: number, value: number, tick: number) {
    if (kind === 0xc) {
      if (this.notes.length && key !== (this.program ?? 0))
        throw Error("Use one MIDI program per channel in each track.");
      this.program = key;
    } else if (kind === 0xb && key === 64) {
      this.pedal = value >= 64;
      if (!this.pedal) this.release(tick);
    } else if (kind === 9 && value) {
      if (this.down.has(key))
        throw Error("Remove overlapping MIDI notes of the same pitch.");
      if (this.notes.length >= maxEvents) throw tooMany();
      const tail = this.ringing.get(key);
      if (tail) {
        tail[2] = tick - tail[0];
        this.ringing.delete(key);
      }
      const note: Note = [tick, key, 0, value / 127];
      this.down.set(key, note);
      this.notes.push(note);
    } else if (kind === 8 || kind === 9) {
      const note = this.down.get(key);
      if (!note) invalid();
      this.down.delete(key);
      if (this.pedal) this.ringing.set(key, note);
      else note[2] = tick - note[0];
    } else if (kind === 0xe && (key !== 0 || value !== 64))
      throw Error("Flatten pitch bends before opening this MIDI loop.");
  }

  append(score: Score, lane: number, tick: number, division: number) {
    if (this.down.size) invalid();
    this.release(tick);
    const notes = score.tracks[lane];
    if (notes.length && lane !== drumLane)
      throw Error(
        `Merge the ${names[lane]} parts into one MIDI track and channel.`,
      );
    if (notes.length + this.notes.length > maxEvents) throw tooMany();
    const variant = programs[lane].indexOf(this.program ?? 0);
    if (lane === 0) score.style = Math.max(0, variant);
    if (lane === synthLane) score.synth = Math.max(0, variant);
    for (const note of this.notes) {
      note[0] = (note[0] * 4) / division;
      note[2] = Math.max(minLength, (note[2] * 4) / division);
      if (lane === drumLane) {
        const id = kitSound(note[1]);
        if (!id) throw Error(`Drum key ${note[1]} isn't in Phonon's kit.`);
        note[1] = id;
      }
      notes.push(note);
    }
  }
}

// Recover timbres from track names when a DAW strips program changes.
function namedProgram(title: string) {
  if (/\bpulse\b/i.test(title)) return programs[0][1];
  if (/\bbells?\b/i.test(title)) return programs[0][2];
  if (/\bpluck\b/i.test(title)) return programs[synthLane][1];
  if (/\bbrass\b/i.test(title)) return programs[synthLane][2];
}

// Program families take priority over arbitrary track names.
function destination(
  channel: number,
  program: number | undefined,
  title: string,
) {
  if (channel === drumChannel) return drumLane;
  if (program === undefined) {
    if (/\b(drums?|kit|percussion)\b/i.test(title)) return drumLane;
    if (/\b(bass|sub)\b/i.test(title)) return 2;
    if (/\b(pads?|strings?)\b/i.test(title)) return 1;
    if (/\b(lead|synth)\b/i.test(title)) return synthLane;
    return 0;
  }
  if (program >= 112)
    throw Error("Use a melodic MIDI program or channel 10 drums.");
  if (program >= 32 && program < 40) return 2;
  if (program === 45) return synthLane;
  if ((program >= 40 && program < 56) || (program >= 88 && program < 96))
    return 1;
  return program >= 56 ? synthLane : 0;
}

export function readMidi(bytes: Uint8Array): Score {
  if (bytes.length > maxMidiBytes)
    throw Error("Choose a MIDI file under 1 MB.");
  const file = new Reader(bytes);
  const header = file.chunk("MThd");
  const format = header.number(2),
    count = header.number(2),
    division = header.number(2);
  if (format > 1 || !division || division >= 0x8000)
    throw Error("Export MIDI format 0 or 1 with ticks per quarter note.");
  if (!count || (format === 0 && count !== 1)) invalid();
  if (count > 64) throw Error("Export only the MIDI parts you want to open.");
  const score = emptyScore();
  let tempo: number | undefined;
  let end = 0,
    events = 0;
  for (let i = 0; i < count; i++) {
    const track = file.chunk("MTrk");
    const parts = new Map<number, Part>();
    let title = "",
      tick = 0,
      running = 0;
    while (true) {
      if (++events > 16384) throw Error("Simplify the MIDI automation first.");
      tick += track.variable();
      if (tick > 32 * division)
        throw Error("Choose a MIDI loop of up to eight bars.");
      let status = track.byte();
      if (status < 128) {
        if (!running) invalid();
        status = running;
        track.offset--;
      } else running = status < 0xf0 ? status : 0;

      if (status === 0xff) {
        const type = track.data();
        const data = track.take(track.variable());
        if (type === 0x2f) {
          if (data.length || track.offset !== track.bytes.length) invalid();
          end = Math.max(end, tick);
          break;
        }
        if (type === 0x51) {
          if (data.length !== 3) invalid();
          const us = new Reader(data).number(3);
          if (!us) invalid();
          if ((tempo !== undefined || tick > 0) && us !== (tempo ?? 500000))
            throw Error("Export the loop at one tempo.");
          tempo = us;
        }
        if (type === 0x58) {
          if (data.length !== 4) invalid();
          if (data[0] !== 4 || data[1] !== 2)
            throw Error("Choose a MIDI loop in 4/4.");
        }
        if (type === 3) title = new TextDecoder().decode(data.subarray(0, 128));
        continue;
      }
      if (status === 0xf0 || status === 0xf7) {
        track.take(track.variable());
        continue;
      }
      if (status >= 0xf0) invalid();
      const channel = status & 15;
      const kind = status >> 4;
      const key = track.data();
      const value = kind === 0xc || kind === 0xd ? 0 : track.data();
      let part = parts.get(channel);
      if (!part) {
        part = new Part();
        parts.set(channel, part);
      }
      part.message(kind, key, value, tick);
    }
    for (const [channel, part] of parts) {
      if (!part.notes.length) continue;
      part.program ??= namedProgram(title);
      const lane = destination(channel, part.program, title);
      part.append(score, lane, tick, division);
    }
  }
  if (file.offset !== bytes.length) invalid();
  if (!hasMusic(score)) throw Error("This MIDI file has no notes.");
  score.bpm = Math.round(60_000_000_000 / (tempo ?? 500000)) / 1000;
  if (score.bpm < 40 || score.bpm > 220)
    throw Error("Use a MIDI tempo between 40 and 220 BPM.");
  score.bars = Math.max(1, Math.ceil(end / (division * 4)));
  score.tracks[drumLane].sort(byTime);
  return validate(score);
}
