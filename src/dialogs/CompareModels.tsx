import { createSignal, For, onCleanup, Show } from "solid-js";
import { renderWaves } from "../audio/audio.ts";
import { modelName } from "../model/catalog.ts";
import { I } from "../ui/Icon.tsx";
import { comparisonModels } from "../model/connections.ts";
import { providerName, type Provider } from "../model/models.ts";
import { partLanes } from "../score/part.ts";
import { trackName } from "../score/score.ts";
import type { Studio } from "../studio/studio.ts";
import { reason, seconds, tempo } from "../ui/text.ts";

type Preview = { url: string; description: string; use: () => boolean };

export function CompareModels(props: {
  studio: Studio;
  active: string;
  preview: (url: string) => void;
}) {
  const { capture, models } = props.studio;
  const clip = capture.review()!;
  const choices = comparisonModels(models).filter(
    (p) => p.model !== clip.directModel,
  );
  const [pending, setPending] = createSignal("");
  const [notice, report] = createSignal("");
  const controller = new AbortController();
  const { signal } = controller;
  onCleanup(() => controller.abort());

  async function run(provider: Provider, save: (v: Preview) => void) {
    if (pending()) return;
    setPending(provider.model);
    report("");
    try {
      const { score, elapsed, use } = await capture.compare(
        provider,
        signal,
        report,
      );
      const description =
        partLanes(score)
          .map((i) => trackName(score, i))
          .join(" + ") +
        " · " +
        tempo(score.bpm) +
        " · " +
        seconds(elapsed);
      await renderWaves(
        [score],
        (blob) => {
          if (!signal.aborted)
            save({ url: URL.createObjectURL(blob), use, description });
        },
        signal,
      );
      report("");
    } catch (e) {
      if (!signal.aborted) report(reason(e, "Couldn’t compare this take."));
    } finally {
      setPending("");
    }
  }

  return (
    <>
      <p>
        Run sends this take and starting score to one model. API charges may
        apply. Tap Use to keep that version. Your model stays selected.
      </p>
      <For each={choices}>
        {(p) => {
          const [result, save] = createSignal<Preview>();
          onCleanup(() => {
            const saved = result();
            if (saved) URL.revokeObjectURL(saved.url);
          });
          const listening = () => props.active === result()?.url;
          return (
            <div class="choice comparison">
              <button
                class="preview"
                aria-pressed={result() ? listening() : undefined}
                disabled={!result() && !!pending()}
                onclick={() => {
                  const saved = result();
                  if (saved) props.preview(saved.url);
                  else void run(p, save);
                }}
              >
                <I n={result() ? "listen" : "send"} />
                <span>
                  {modelName(p.model)}
                  <small>
                    {result()?.description ?? providerName(p) + " · Audio"}
                  </small>
                </span>
                <small>
                  {result()
                    ? listening()
                      ? "Stop"
                      : "Hear"
                    : pending() === p.model
                      ? "Running…"
                      : "Run"}
                </small>
              </button>
              <Show when={result()}>
                {(r) => (
                  <button
                    aria-label={"Use " + modelName(p.model) + " take"}
                    disabled={!!pending()}
                    onclick={() => {
                      if (r().use()) props.studio.close();
                      else report("The project changed. Record a new take.");
                    }}
                  >
                    Use
                  </button>
                )}
              </Show>
            </div>
          );
        }}
      </For>
      <Show when={notice()}>
        <p role="status">{notice()}</p>
      </Show>
      <Show
        when={
          !models.cloud("openai") || !models.cloud("gemini") || !choices.length
        }
      >
        <p>
          Use Change model in Review to connect another provider. Your recording
          stays in this tab.
        </p>
      </Show>
    </>
  );
}
