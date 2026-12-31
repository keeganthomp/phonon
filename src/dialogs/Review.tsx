import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { renderWaves } from "../audio/audio.ts";
import { modelName } from "../model/catalog.ts";
import { I } from "../ui/Icon.tsx";
import { partLanes, type Part } from "../score/part.ts";
import { colors } from "../art/palette.ts";
import { trackName, noteName } from "../score/score.ts";
import type { Studio } from "../studio/studio.ts";
import { CompareModels } from "./CompareModels.tsx";
import { Targets } from "../ui/Targets.tsx";

// Only the two isolated versions held by Review keep their previews alive.
// Object URLs still belong to the open dialog and are revoked on close.
const previews = new WeakMap<Part, Blob>();

export function Review(props: { studio: Studio }) {
  const { capture, open, playing, toggle, requestAudio } = props.studio;
  const clip = capture.review()!;
  const part = clip.result;
  const lanes = part ? partLanes(part) : [];
  const [target, choose] = createSignal(
    clip.attempt?.target ?? clip.take.target,
  );
  const failedSwitch =
    clip.attempt?.shape !== undefined && clip.attempt.shape !== clip.take.shape;

  const [active, select] = createSignal("");
  const [error, report] = createSignal("");
  const original = "data:audio/wav;base64," + clip.audio;
  const audio = new Audio();
  const comparing = () => props.studio.popup() === "Compare models";
  const [feedback, write] = createSignal(clip.correction ?? "");
  function switchView(name: string) {
    audio.pause();
    select("");
    report("");
    open(name);
  }
  const controller = new AbortController();
  const { signal } = controller;
  audio.onended = () => select("");
  const [result, setResult] = createSignal("");
  const [previous, setPrevious] = createSignal("");
  if (part) {
    const show = (score: Part, blob: Blob) =>
      (score === part ? setResult : setPrevious)(URL.createObjectURL(blob));
    const pending: Part[] = [];
    for (const score of [part, clip.previous?.result]) {
      if (!score) continue;
      const saved = previews.get(score);
      if (saved) show(score, saved);
      else pending.push(score);
    }
    if (pending.length)
      renderWaves(
        pending,
        (blob, i) => {
          previews.set(pending[i], blob);
          if (!signal.aborted) show(pending[i], blob);
        },
        signal,
      ).catch(() => {
        if (!signal.aborted) report("Couldn’t render this preview.");
      });
  }
  // Go quiet as soon as the panel starts to close.
  createEffect(() => props.studio.popup() || audio.pause());
  onCleanup(() => {
    controller.abort();
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    if (result()) URL.revokeObjectURL(result());
    if (previous()) URL.revokeObjectURL(previous());
  });
  async function preview(url: string) {
    audio.pause();
    if (active() === url) return select("");
    select(url);
    if (playing()) await toggle();
    if (signal.aborted || active() !== url) return;
    try {
      audio.src = url;
      await audio.play();
    } catch {
      if (!signal.aborted && active() === url) {
        select("");
        report("Can’t play this preview.");
      }
    }
  }
  const drums = () =>
    target() === "Beatbox" || (target() === "Auto" && lanes[0] === 3);
  return (
    <>
      <button
        onclick={() => preview(original)}
        class="preview"
        aria-pressed={active() === original}
      >
        <I n="mic" />
        {active() === original ? "Stop original" : "Hear original"}
        <small>{(clip.take.durationMs / 1000).toFixed(1)} s</small>
      </button>
      <Show when={part}>
        {(score) => (
          <>
            <button
              onclick={() => preview(result())}
              class="preview"
              disabled={!result()}
              aria-pressed={!!result() && active() === result()}
            >
              <I n="listen" />
              <span>
                {result() && active() === result()
                  ? "Stop result"
                  : comparing() && clip.directModel
                    ? modelName(clip.directModel)
                    : "Hear result"}
              </span>
              <small>
                {Number(score().bpm.toFixed(1))} BPM · {score().bars}{" "}
                {score().bars === 1 ? "bar" : "bars"}
              </small>
            </button>
            <Show when={comparing() && !!clip.directModel && clip.elapsed}>
              {(ms) => (
                <div class="heard">
                  {trackName(score(), lanes[0])} · {(ms() / 1000).toFixed(2)} s
                </div>
              )}
            </Show>
            <Show when={!comparing()}>
              <Show when={clip.previous}>
                <div class="choice">
                  <button
                    class="preview"
                    disabled={!previous()}
                    aria-pressed={!!previous() && active() === previous()}
                    onclick={() => preview(previous())}
                  >
                    <I n="undo" />
                    {previous() && active() === previous()
                      ? "Stop previous"
                      : "Hear previous"}
                  </button>
                  <button
                    onclick={() => {
                      open("");
                      capture.usePrevious();
                    }}
                  >
                    Use previous
                  </button>
                </div>
              </Show>
              <For each={lanes}>
                {(i) => {
                  const notes = score().tracks[i];
                  return (
                    <div class="heard">
                      <span style={{ color: colors[i] }}>
                        {trackName(score(), i)}
                      </span>
                      {notes
                        .slice(0, 8)
                        .map(([, pitch]) => noteName(i, pitch))
                        .join(" · ")}
                      {notes.length > 8 && " …"}
                    </div>
                  );
                }}
              </For>
            </Show>
          </>
        )}
      </Show>
      <Show when={error()}>
        <p role="alert">{error()}</p>
      </Show>
      <Show when={comparing()}>
        <CompareModels
          studio={props.studio}
          active={active()}
          preview={preview}
        />
        <button onclick={() => switchView("Review take")}>
          <I n="back" />
          Back to review
        </button>
      </Show>
      <Show when={!comparing()}>
        <Show when={clip.timing?.reading()}>
          {(t) => (
            <details class="latency">
              <summary>
                Time to first sound{" "}
                <small>{(t().total / 1000).toFixed(2)} s</small>
              </summary>
              <div class="check-result">
                Pause<span>{Math.round(t().tail)} ms</span>
                Analysis and queue<span>{Math.round(t().preparation)} ms</span>
                Model round trip<span>{Math.round(t().request)} ms</span>
                Playback<span>{Math.round(t().output)} ms</span>
                <p>
                  Estimated from the last voiced mic block to browser output,
                  including any opening rest.
                  <Show when={clip.timing?.summary()}>
                    {(stats) => (
                      <>
                        {" "}
                        Last {stats().count} takes on this model · p50{" "}
                        {(stats().p50 / 1000).toFixed(2)} s · p95{" "}
                        {(stats().p95 / 1000).toFixed(2)} s
                      </>
                    )}
                  </Show>
                </p>
              </div>
            </details>
          )}
        </Show>
        <Show when={clip.failure}>
          <p role="alert">
            {clip.failure}{" "}
            {failedSwitch && "Your last result is still selected. "}
            Your recording is here until you leave this tab.
            {clip.skipped && " The next phrase wasn’t sent."}
          </p>
          <Show when={props.studio.retryChoice()}>
            {(choice) => (
              <button
                class="begin"
                onclick={() => props.studio.recover(feedback(), target())}
              >
                Retry with {modelName(choice().model)}
              </button>
            )}
          </Show>
        </Show>
        <button onclick={() => switchView("Compare models")}>
          Compare models <I n="listen" />
        </button>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const correction = feedback();
            open("");
            capture.retry(correction, target());
          }}
        >
          <label for="feedback">
            {clip.failure ? "Add a note (optional)" : "What should change?"}
          </label>
          <input
            id="feedback"
            onInput={(e) => write(e.currentTarget.value)}
            value={feedback()}
            maxlength="500"
            placeholder={
              drums()
                ? "The second hit was a snare"
                : "Hold the last note longer"
            }
          />
          <div
            class="examples targets"
            role="group"
            aria-label="Track for retry"
          >
            <Targets selected={target()} choose={choose} />
          </div>
          <p>
            Retry sends audio and score to {modelName(clip.provider.model)}.
            Feedback can include the last result. API charges may apply.
          </p>
          <button classList={{ begin: !props.studio.retryChoice() }}>
            {failedSwitch
              ? "Revise this result"
              : clip.failure
                ? "Retry with " + modelName(clip.provider.model)
                : "Try again"}
          </button>
        </form>
        <button
          onclick={() => {
            open("");
            capture.retry(feedback(), target(), !clip.take.shape);
          }}
        >
          {clip.take.shape ? "Retry closer to my take" : "Shape it into a loop"}
          <I n="back" />
        </button>
        <button
          onclick={() => {
            capture.feedback(feedback(), target());
            requestAudio("Review take", true);
          }}
        >
          Change model
          <Show when={clip.elapsed}>
            {(ms) => <small>{(ms() / 1000).toFixed(2)} s response</small>}
          </Show>
        </button>
        <button
          onclick={() => {
            open("");
            capture.discard();
          }}
        >
          Forget recording
        </button>
      </Show>
    </>
  );
}
