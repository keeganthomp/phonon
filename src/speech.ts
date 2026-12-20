// Web Speech is optional. Only start it after the user chooses spoken edits.
type SpeechEvent = {
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
  resultIndex: number;
};
type Recognizer = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: (e: SpeechEvent) => void;
  onerror: (e: { error: string }) => void;
  onend: () => void;
  start: (track: MediaStreamTrack) => void;
  abort: () => void;
};
type SpeechWindow = typeof globalThis & {
  SpeechRecognition?: new () => Recognizer;
  webkitSpeechRecognition?: new () => Recognizer;
};
const host = globalThis as SpeechWindow;
const BrowserSpeech = host.SpeechRecognition ?? host.webkitSpeechRecognition;
export const speechAvailable = !!BrowserSpeech;

export function speechInput(
  track: MediaStreamTrack,
  heard: (text: string, final: boolean) => void,
  unavailable: () => void,
) {
  if (!BrowserSpeech) {
    unavailable();
    return;
  }
  const recognition = new BrowserSpeech();
  let live = true,
    restart = 0,
    failures = 0;
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = "en-US";
  function close() {
    live = false;
    clearTimeout(restart);
    try {
      recognition.abort();
    } catch {}
  }
  function fail() {
    if (live) {
      close();
      unavailable();
    }
  }
  function start() {
    if (!live) return;
    try {
      recognition.start(track);
    } catch {
      fail();
    }
  }
  recognition.onresult = (e) => {
    if (!live) return;
    failures = 0;
    let text = "",
      final = true;
    for (let i = e.resultIndex; i < e.results.length; i++) {
      text += " " + e.results[i][0].transcript;
      final = final && e.results[i].isFinal;
    }
    if (text.trim()) heard(text.trim(), final);
  };
  recognition.onerror = (e) => {
    if (e.error !== "no-speech") fail();
  };
  recognition.onend = () => {
    if (!live) return;
    if (++failures > 3) {
      fail();
      return;
    }
    restart = window.setTimeout(start, 240);
  };
  start();
  return close;
}

const singles = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const tens = [
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
];
function normalizeTempo(s: string) {
  const words = s.replace(/-/g, " ").split(" ");
  let number = 0,
    found = false;

  for (const w of words) {
    const digit = singles.indexOf(w),
      ten = tens.indexOf(w);
    if (digit >= 0 || ten >= 0) {
      found = true;
      if (number === 1 || number === 2)
        number *= digit >= 0 && digit <= 9 ? 10 : 100;
      else if (number >= 10 && number < 20 && digit >= 0 && digit < 10)
        number *= 10;
      number += digit >= 0 ? digit : 10 * (ten + 2);
    } else if (w === "hundred" && found) number *= 100;
  }
  return found ? number + " bpm" : s;
}
export type Spoken = {
  kind: "transport" | "edit" | "agent" | "ignore";
  text: string;
};
export function spokenIntent(raw: string): Spoken {
  let text = raw
    .toLowerCase()
    .replace(/[.,!?]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^please /, "")
    .replace(/ please$/, "")
    .replace(/\bb\s*p\s*m\b|beats per minute/g, "bpm")
    .replace(/\bbase\b/g, "bass")
    .replace(/\bun mute\b/g, "unmute");
  if (/^(?:phonon|phone on) .+/.test(text))
    return { kind: "agent", text: text.replace(/^(?:phonon|phone on) /, "") };
  if (
    /^(play|pause|stop|resume|rewind|play it back|undo|redo|stop listening)$/.test(
      text,
    )
  )
    return { kind: "transport", text };
  if (/\b(?:bpm|tempo)\b/.test(text)) text = normalizeTempo(text);
  if (
    /\b(mute|unmute|solo|restore|bring back|quieter|louder|softer|faster|slower|speed up|slow down|bpm|tempo|octave|semitones?|echo|dry|delay|dreamy|dark|bright|more space|less space|house beat|bells|synth|piano|add|double|half tempo)\b/.test(
      text,
    ) &&
    !/\b(?:do not|don't|never)\b/.test(text)
  )
    return { kind: "edit", text };
  return { kind: "ignore", text };
}
