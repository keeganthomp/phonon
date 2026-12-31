import { measure } from "./listen.ts";
import { audioClip } from "./wave.ts";

self.onmessage = ({ data: { samples, sr, bpm, mode } }) => {
  self.postMessage({
    take: {
      target: mode,
      durationMs: Math.round((samples.length * 1000) / sr),
      ...measure(samples, sr, bpm),
    },
    audio: audioClip(samples, sr),
  });
};
