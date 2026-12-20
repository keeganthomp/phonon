export type Note = [
  step: number,
  pitch: number,
  length: number,
  velocity?: number,
];
export type Score = {
  bpm: number;
  wet: number;
  style: number;
  bright: number;
  levels: number[];
  tracks: Note[][];
};
export const names = ["Keys", "Pads", "Bass", "Drums"];
export const clamp = (x: number, a: number, b: number) =>
  Math.max(a, Math.min(b, x));
const defaultLevels = [0.86, 0.68, 0.84, 0.79];
export function demo(): Score {
  const tracks: Note[][] = [[], [], [], []];
  [45, 41, 48, 43, 45, 41, 48, 43].forEach((r, b) => {
    const t = 16 * b;
    const patterns = [
      [76, 72, 69, 72, 79, 76],
      [72, 69, 64, 67, 69, 72],
      [76, 79, 72, 76, 74, 72],
      [71, 74, 67, 71, 69, 67],
    ];
    [0, 3, 6, 8, 11, 14].forEach((s, i) =>
      tracks[0].push([
        t + s,
        patterns[b % 4][i] + (b > 3 && i === 4 ? 12 : 0),
        i === 2 ? 2 : 2.8,
      ]),
    );
    tracks[1].push([t, r + 12, 15]);
    tracks[2].push(
      [t, r - 12, 5],
      [t + 6, r - 5, 1.8],
      [t + 8, r - 12, 3.5],
      [t + 13, r, 2],
    );
    [1, 3, 2, 3, 1, 3, 2, 3].forEach((id, i) =>
      tracks[3].push([t + 2 * i, id, 1]),
    );
    if (b % 2) tracks[3].push([t + 11, 1, 1], [t + 15, 3, 1]);
  });
  return {
    bpm: 96,
    wet: 0.24,
    bright: 0.72,
    style: 0,
    levels: defaultLevels.slice(),
    tracks,
  };
}
// Lanes are immutable once submitted. Only copy the arrays an edit replaces.
export function draft(p: Score): Score {
  return { ...p, tracks: p.tracks.slice(), levels: p.levels.slice() };
}
export function validate(p: any, previous?: Score): Score {
  const inRange = (v: any, a: number, b: number) =>
    Number.isFinite(v) && v >= a && v <= b;
  if (
    !p ||
    !inRange(p.bpm, 40, 220) ||
    !inRange(p.wet, 0, 1) ||
    !inRange(p.bright, 0.03, 1) ||
    ![0, 1, 2].includes(p.style) ||
    !Array.isArray(p.levels) ||
    p.levels.length !== 4 ||
    !p.levels.every((v: any) => inRange(v, 0, 1.5)) ||
    !Array.isArray(p.tracks) ||
    p.tracks.length !== 4 ||
    !p.tracks.every(
      (t: any, k: number) =>
        (previous && t === previous.tracks[k]) ||
        (Array.isArray(t) &&
          t.length <= 128 &&
          t.every(
            (a: any) =>
              Array.isArray(a) &&
              (a.length === 3 ||
                (a.length === 4 &&
                  Number.isFinite(a[3]) &&
                  a[3] > 0 &&
                  a[3] <= 1)) &&
              Number.isFinite(a[0]) &&
              a[0] >= 0 &&
              a[0] < 128 &&
              Number.isInteger(a[1]) &&
              inRange(a[1], k === 3 ? 1 : 21, k === 3 ? 3 : 108) &&
              inRange(a[2], 0.1, 128),
          ) &&
          new Set(t.map((n: any) => n[0])).size === t.length),
    )
  )
    throw Error("Invalid score. No changes applied.");
  return {
    bpm: p.bpm,
    style: p.style,
    wet: p.wet,
    bright: p.bright,
    levels: p.levels,
    tracks: p.tracks,
  };
}
export function command(p: Score, q: string) {
  const x = draft(p),
    s = q.toLowerCase();
  if (/^(reset|demo|load demo)$/.test(s)) return demo();
  if (/^(clear|new|start over)( project| everything| session)?$/.test(s))
    return { ...demo(), tracks: [[], [], [], []] };
  const bpm = s.match(/(\d+)\s*bpm|(?:tempo|bpm)\D*(\d+)/);
  if (bpm) x.bpm = +(bpm[1] || bpm[2]);
  else if (/faster|speed up|slower|slow down|double|half tempo/.test(s))
    x.bpm = clamp(
      Math.round(
        x.bpm *
          (/double/.test(s)
            ? 2
            : /half tempo/.test(s)
              ? 0.5
              : /slow/.test(s)
                ? 0.9
                : 1.1),
      ),
      40,
      220,
    );
  if (/dark|mellow|warm|lo-?fi/.test(s)) x.bright = 0.105;
  if (/bright|crisp/.test(s)) x.bright = 1;
  if (/echo|space|dream|ambient|delay/.test(s))
    x.wet = /less|remove|no /.test(s) ? 0 : 0.65;
  if (/dry/.test(s)) x.wet = 0;
  if (/synth|organ/.test(s)) x.style = 1;
  if (/bell|pluck/.test(s)) x.style = 2;
  if (/piano/.test(s)) x.style = 0;
  const targets = [
    /keys|melody|lead|piano/,
    /pad|chord/,
    /bass/,
    /drum|beat|kick|hat|snare/,
  ].map((r) => r.test(s));
  const shift = s.match(/(\d+) semitone/);
  targets.forEach((v, i) => {
    if (!v && targets.some(Boolean) && !/solo/.test(s)) return;
    if (/solo/.test(s)) x.levels[i] = v ? 1 : 0;
    else if (/unmute|bring back|restore/.test(s))
      x.levels[i] = defaultLevels[i];
    else if (/mute|remove|drop|silence|no drums/.test(s) && v) x.levels[i] = 0;
    else if (/louder|boost|more|heavy|bigger|massive/.test(s) && v)
      x.levels[i] = Math.min(1.5, x.levels[i] + 0.32);
    else if (/quieter|less|softer/.test(s) && v) x.levels[i] *= 0.6;
    if (/add|restore/.test(s) && v && !x.tracks[i].length)
      x.tracks[i] = demo().tracks[i];
    if ((shift || /octave/.test(s)) && i !== 3) {
      const delta = (/down|lower/.test(s) ? -1 : 1) * (shift ? +shift[1] : 12);
      x.tracks[i] = x.tracks[i].map(([step, pitch, ...rest]) => [
        step,
        pitch + delta,
        ...rest,
      ]);
    }
  });
  if (/four.on.the.floor|house beat/.test(s))
    x.tracks[3] = Array.from({ length: 64 }, (_, i) => [
      i * 2,
      i % 2 ? 3 : 1,
      1,
    ]);
  return validate(x, p);
}
