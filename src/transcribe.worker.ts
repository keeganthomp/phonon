import { analyze, interpret, measure } from "./listen.ts";
import { audioClip } from "./wave.ts";

self.onmessage = ({ data: { samples, sr, bpm, mode, route } }) => {
  if (route !== "local") {
    self.postMessage({
      take: {
        target: mode,
        durationMs: Math.round((samples.length * 1000) / sr),
        ...measure(samples, sr, bpm),
      },
      audio: route === "audio" ? audioClip(samples, sr) : undefined,
    });
  } else if (mode === "Auto") self.postMessage(interpret(samples, sr, bpm));
  else
    self.postMessage({
      mode,
      notes: analyze(samples, sr, bpm, mode === "Beatbox"),
      confidence: 1,
    });
};
