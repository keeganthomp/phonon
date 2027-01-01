import { readFileSync } from "node:fs";
import vm from "node:vm";
import { schedule } from "../src/audio/schedule.ts";
import { rawFinish } from "../src/score/finish.ts";
import { emptyScore } from "../src/score/score.ts";

// Early reflections ring this long after the last voice stops.
export const roomTail = (rate = 48000) => Math.ceil(rate * 0.055);

// The engine on its own, with no finish over it.
export const rawScore = () => ({ ...emptyScore(), finish: rawFinish });

export function demo() {
  const score = emptyScore();
  const { tracks } = score;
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
  return score;
}

export function worklet(onMeter = () => {}, onUpdate, sampleRate = 48000) {
  let Processor;
  const wasm = new WebAssembly.Module(readFileSync("src/audio/core.wasm"));
  const port = {
    postMessage(data) {
      if (data === true) queue.acknowledge();
      else if (typeof data === "number") queue.sounded(data * 1000);
      else onMeter(data);
    },
  };
  const queue = schedule((data) => {
    onUpdate?.(data);
    port.onmessage({ data });
  });
  const scope = {
    currentFrame: 0,
    registerProcessor: (name, cls) => {
      if (name === "music") Processor = cls;
    },
    AudioWorkletProcessor: class {
      port = port;
    },
    sampleRate,
  };
  vm.runInNewContext(readFileSync("src/audio/worklet.js", "utf8"), scope);
  const node = new Processor({ processorOptions: { mod: wasm } });
  return { node, port, queue, sampleRate, scope };
}
