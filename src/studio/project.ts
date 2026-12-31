import { readScore, type Score } from "../score/score.ts";

type Saved = { score: Score; name: string; faders?: unknown };

export function readSaved(): Saved | undefined {
  try {
    const { score, name, faders } = JSON.parse(localStorage.phonon);
    return { score: readScore(score), name: String(name), faders };
  } catch {
    return undefined;
  }
}

// Writes the project shortly after the last change, or at once on the way out.
export function createAutosave(read: () => Saved, failed: () => void) {
  let timer = 0;
  function flush() {
    if (!timer) return;
    clearTimeout(timer);
    timer = 0;
    try {
      localStorage.phonon = JSON.stringify(read());
    } catch {
      failed();
    }
  }
  function save() {
    clearTimeout(timer);
    timer = window.setTimeout(flush, 120);
  }
  return { save, flush };
}
