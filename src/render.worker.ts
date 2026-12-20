import { renderWave } from "./render.ts";
import type { Score } from "./score.ts";

type Render = { core: WebAssembly.Module; score: Score };
self.onmessage = ({ data }: MessageEvent<Render>) => {
  self.postMessage(renderWave(data.core, data.score));
};
self.onmessageerror = () => {
  throw Error("Couldn’t load the audio engine.");
};
