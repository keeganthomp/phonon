// How numbers and failures read on screen.
export const count = (n: number, noun: string) =>
  `${n} ${noun}${n === 1 ? "" : "s"}`;
export const seconds = (ms: number, digits = 2) =>
  (ms / 1000).toFixed(digits) + " s";
export const tempo = (bpm: number) => Number(bpm.toFixed(1)) + " BPM";
export const reason = (error: unknown, fallback = String(error)) =>
  (error instanceof Error && error.message) || fallback;
