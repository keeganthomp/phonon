import { createSignal } from "solid-js";

export type CaptureTime = { closed: number; tail: number };
type Latency = {
  tail: number;
  preparation: number;
  request: number;
  output: number;
  total: number;
};
export type Timings = {
  reading: () => Latency | undefined;
  summary: () => { count: number; p50: number; p95: number } | undefined;
};
export type OnSound = (at: number) => void;

// One short window per studio, with no project, audio or connection data.
// Compare only Talk auditions made with the same model.
export function createLatencyMeter() {
  const recent: { model: string; total: number }[] = [];
  return function measure(
    { closed, tail }: CaptureTime,
    model: string,
    sent: number,
    answered: number,
  ) {
    const [reading, set] = createSignal<Latency>();
    function onSound(at: number) {
      if (reading() || !Number.isFinite(at) || at < answered) return;
      const total = tail + at - closed;
      recent.push({ model, total });
      if (recent.length > 50) recent.shift();
      set({
        tail,
        preparation: sent - closed,
        request: answered - sent,
        output: at - answered,
        total,
      });
    }
    function summary() {
      const values = recent
        .filter((x) => x.model === model)
        .map((x) => x.total)
        .sort((a, b) => a - b);
      const count = values.length;
      const rank = (q: number) => values[Math.ceil(q * count) - 1];
      if (count >= 5) return { count, p50: rank(0.5), p95: rank(0.95) };
    }
    return { reading, onSound, summary };
  };
}
