import { analyze, interpret } from "./listen.ts";
self.onmessage = ({ data: { samples, sr, bpm, mode } }) => {
  if (mode === "Auto") self.postMessage(interpret(samples, sr, bpm));
  else
    self.postMessage({
      mode,
      notes: analyze(samples, sr, bpm, mode === "Beatbox"),
      confidence: 1,
    });
};
