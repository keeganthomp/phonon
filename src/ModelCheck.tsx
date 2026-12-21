import { createSignal, For, onCleanup, Show } from "solid-js";
import { sample } from "./audio";
import {
  checks,
  compare,
  reference,
  swungHum,
  type CheckLane,
} from "./model-check.ts";
import type { Provider } from "./models.ts";
import type { Studio } from "./studio";

type Result = ReturnType<typeof compare> & { elapsed: number };

export function ModelCheck(props: { studio: Studio; provider: Provider }) {
  const controller = new AbortController();
  const { signal } = controller;
  onCleanup(() => controller.abort());
  const [notice, report] = createSignal("");
  const [pending, setPending] = createSignal<CheckLane>();
  const [results, setResults] = createSignal<
    Partial<Record<CheckLane, Result | string>>
  >({});
  async function run(lane: CheckLane) {
    if (pending() !== undefined) return;
    report("");
    setPending(lane);
    let result: Result | string;
    try {
      const rate = 16000;
      const samples =
        lane === 4 ? swungHum(rate) : await sample(reference(lane), rate);
      const { score, lead, elapsed } = await props.studio.capture.check(
        samples,
        rate,
        props.provider,
        signal,
        report,
      );
      result = { ...compare(lane, score, lead), elapsed };
    } catch (e) {
      result = e instanceof Error ? e.message : "Couldn’t check this model.";
    }
    if (signal.aborted) return;
    setResults((prev) => ({ ...prev, [lane]: result }));
    setPending(undefined);
  }
  return (
    <>
      <p class="route">{props.provider.model}</p>
      <p>
        Test Talk with a two-second synthetic loop at 120 BPM. Each test sends
        one clip and a blank project. Your mic stays off. API charges may apply.
      </p>
      <For each={checks}>
        {({ lane, label }) => {
          const result = () => results()[lane];
          return (
            <>
              <button
                class="preview"
                disabled={pending() !== undefined}
                onclick={() => run(lane)}
              >
                {label}
                <small>
                  {pending() === lane
                    ? notice()
                      ? "Retrying…"
                      : "Listening…"
                    : result()
                      ? "Retest"
                      : lane === 0
                        ? "4 notes"
                        : lane === 4
                          ? "8 notes"
                          : "8 hits"}
                </small>
              </button>
              <div role="status">
                <Show when={pending() === lane && notice()}>
                  <p>{notice()}</p>
                </Show>
                <Show when={pending() !== lane && result()} keyed>
                  {(r) =>
                    typeof r === "string" ? (
                      <p>{r}</p>
                    ) : (
                      <div class="check-result">
                        <strong>
                          {r.matches}/{r.expected} matched
                          {r.extra ? " · " + r.extra + " unmatched" : ""}
                        </strong>
                        <span>{(r.elapsed / 1000).toFixed(2)} s</span>
                        <p>
                          <Show when={r.sent !== r.heard}>
                            Sent · {r.sent}
                            <br />
                          </Show>
                          {r.sound}
                          <br />
                          Lead · {r.heard}
                          <br />
                          {Number(r.bpm.toFixed(1))} BPM · {r.bars}{" "}
                          {r.bars === 1 ? "bar" : "bars"}
                        </p>
                      </div>
                    )
                  }
                </Show>
              </div>
            </>
          );
        }}
      </For>
      <p>
        Lead notes and drum hits count if they match within 80 ms. Backing parts
        are excluded.
      </p>
      <button onclick={() => props.studio.requestAudio("Check model", true)}>
        Change model
      </button>
    </>
  );
}
