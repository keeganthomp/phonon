import WorkerClass from "../listen/transcribe.worker.ts?worker&inline";
import type { Target } from "../model/take.ts";
import type { Prepared } from "./review.ts";

export const readError = () => Error("Can't read that take. Try again.");

// Measures recordings off the main thread. One worker serves a whole listening
// session. One-shot imports also use this path.
export function createAnalyzer(listening: () => boolean) {
  let worker: Worker | undefined;
  function close() {
    worker?.terminate();
    worker = undefined;
  }
  // A module can fail to load while the mic is idle. Never keep a failed
  // worker around for the next phrase, which would wait for it forever.
  function warm() {
    if (worker) return worker;
    try {
      const idle = new WorkerClass();
      idle.onerror = () => {
        if (worker === idle) close();
      };
      worker = idle;
      return idle;
    } catch {
      throw readError();
    }
  }
  function prepare(
    samples: Float32Array,
    sr: number,
    bpm: number,
    mode: Target,
    signal: AbortSignal,
  ) {
    const w = warm();
    const idle = w.onerror;
    return new Promise<Prepared>((resolve, reject) => {
      signal.onabort = () => reject(signal.reason);
      w.onmessage = ({ data }: MessageEvent<Prepared>) => {
        data.take.shape = true;
        resolve(data);
      };
      w.onerror = w.onmessageerror = () => {
        if (worker === w) close();
        reject(readError());
      };
      w.postMessage({ samples, sr, bpm, mode }, [samples.buffer]);
    }).finally(() => {
      signal.onabort = w.onmessage = w.onmessageerror = null;
      w.onerror = idle;
      if (!listening() && worker === w) close();
    });
  }
  return {
    warm,
    prepare,
    close,
    // Loaded, with nothing to measure.
    idle: () => !!worker && !worker.onmessage,
  };
}
