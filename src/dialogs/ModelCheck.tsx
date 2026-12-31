import { createSignal, For, onCleanup, Show } from "solid-js";
import { sample } from "../audio/audio.ts";
import {
  checks,
  checkEdit,
  compare,
  reference,
  swungHum,
  type CheckLane,
} from "../model/model-check.ts";
import { receivesAudio, type Provider } from "../model/models.ts";
import type { Studio } from "../studio/studio.ts";
import { synthLane } from "../score/score.ts";
import { count, reason, seconds, tempo } from "../ui/text.ts";

type Check = "edit" | CheckLane;
type Result =
  | Awaited<ReturnType<typeof checkEdit>>
  | (ReturnType<typeof compare> & { elapsed: number });

export function ModelCheck(props: { studio: Studio; provider: Provider }) {
  const audio = receivesAudio(props.provider);
  const tests: { lane: Check; label: string; hint: string }[] = [
    { lane: "edit", label: "Test edit", hint: "120 → 100 BPM" },
    ...(audio ? checks : []),
  ];
  const controller = new AbortController();
  const { signal } = controller;
  onCleanup(() => controller.abort());
  const [notice, report] = createSignal("");
  const [pending, setPending] = createSignal<Check>();
  const [results, setResults] = createSignal<
    Partial<Record<Check, Result | string>>
  >({});
  async function run(lane: Check) {
    if (pending() !== undefined) return;
    report("");
    setPending(lane);
    let result: Result | string;
    try {
      if (lane === "edit")
        result = await checkEdit(props.provider, signal, report);
      else {
        const rate = 16000;
        const samples =
          lane === synthLane
            ? swungHum(rate)
            : await sample(reference(lane), rate);
        const { score, lead, elapsed } = await props.studio.capture.check(
          samples,
          rate,
          props.provider,
          signal,
          report,
        );
        result = { ...compare(lane, score, lead), elapsed };
      }
    } catch (e) {
      result = reason(e, "Couldn’t check this model.");
    }
    if (signal.aborted) return;
    setResults((prev) => ({ ...prev, [lane]: result }));
    setPending(undefined);
  }
  return (
    <>
      <p class="route">{props.provider.model}</p>
      <p>
        Each test sends a sample loop to this model. Your mic stays off and your
        project stays untouched. API charges may apply.
      </p>
      <For each={tests}>
        {({ lane, label, hint }) => {
          const result = () => results()[lane];
          const status = () => {
            if (pending() !== lane) return result() ? "Retest" : hint;
            if (notice()) return "Retrying…";
            return lane === "edit" ? "Editing…" : "Listening…";
          };
          return (
            <>
              <button
                class="preview"
                disabled={pending() !== undefined}
                onclick={() => run(lane)}
              >
                {label}
                <small>{status()}</small>
              </button>
              <div role="status">
                <Show when={pending() === lane && notice()}>
                  <p>{notice()}</p>
                </Show>
                <Show when={pending() !== lane && result()} keyed>
                  {(r) =>
                    typeof r === "string" ? (
                      <p>{r}</p>
                    ) : !("matches" in r) ? (
                      <div class="check-result">
                        <strong>100 BPM · Loop intact</strong>
                        <span>{seconds(r.elapsed)}</span>
                      </div>
                    ) : (
                      <div class="check-result">
                        <strong>
                          {r.matches}/{r.expected} matched
                          {r.extra ? " · " + r.extra + " unmatched" : ""}
                        </strong>
                        <span>{seconds(r.elapsed)}</span>
                        <p>
                          <Show when={r.sent !== r.heard}>
                            Sent · {r.sent}
                            <br />
                          </Show>
                          {r.sound}
                          <br />
                          Lead · {r.heard}
                          <br />
                          {tempo(r.bpm)} · {count(r.bars, "bar")}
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
        <Show
          when={audio}
          fallback="This model supports text edits only. Choose an audio model to test Talk."
        >
          Lead notes and drum hits count if they match within 80 ms. Backing
          parts are excluded.
        </Show>
      </p>
      <button onclick={() => props.studio.requestAudio("Check model", true)}>
        Change model
      </button>
    </>
  );
}
