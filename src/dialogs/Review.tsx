import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { renderWaves } from "../audio/audio.ts";
import { modelName } from "../model/catalog.ts";
import { comparisonModels } from "../model/connections.ts";
import { onDevice } from "../model/models.ts";
import { I } from "../ui/Icon.tsx";
import { partLanes, type Part } from "../score/part.ts";
import { colors } from "../art/palette.ts";
import { trackName, noteName, drumLane } from "../score/score.ts";
import type { DialogName, Studio } from "../studio/studio.ts";
import { CompareModels } from "./CompareModels.tsx";
import { Targets } from "../ui/Targets.tsx";
import { count, seconds, tempo } from "../ui/text.ts";

// Only the two isolated versions held by Review keep their previews alive.
// Object URLs still belong to the open dialog and are revoked on close.
const previews = new WeakMap<Part, Blob>();

export function Review(props: { studio: Studio }) {
  const { capture, close, open, playing, toggle, requestAudio } = props.studio;
  const clip = capture.review()!;
  const local = onDevice(clip.provider);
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
  function switchView(name: DialogName) {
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
    target() === "Beatbox" || (target() === "Auto" && lanes[0] === drumLane);
  return (
    <>
      <button
        onclick={() => preview(original)}
        class="preview"
        aria-pressed={active() === original}
      >
        <I n="mic" />
        {active() === original ? "Stop original" : "Hear original"}
        <small>{seconds(clip.take.durationMs, 1)}</small>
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
                {tempo(score().bpm)} · {count(score().bars, "bar")}
              </small>
            </button>
            <Show when={comparing() && !!clip.directModel && clip.elapsed}>
              {(ms) => (
                <div class="heard">
                  {trackName(score(), lanes[0])} · {seconds(ms())}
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
                      close();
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
                Time to first sound <small>{seconds(t().total)}</small>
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
                        {seconds(stats().p50)} · p95 {seconds(stats().p95)}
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
        <Show when={comparisonModels(props.studio.models).length}>
          <button onclick={() => switchView("Compare models")}>
            Compare models <I n="listen" />
          </button>
        </Show>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const correction = feedback();
            close();
            capture.retry(correction, target());
          }}
        >
          <Show when={!local}>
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
          </Show>
          <div
            class="examples targets"
            role="group"
            aria-label="Track for retry"
          >
            <Targets selected={target()} choose={choose} />
          </div>
          <p>
            {local
              ? "Try it on another track. This recording stays on this device. Connect a model to describe a change in words."
              : `Retry sends audio and score to ${modelName(clip.provider.model)}. Feedback can include the last result. API charges may apply.`}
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
            close();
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
          {local ? "Connect a model" : "Change model"}
          <Show when={!local && clip.elapsed}>
            {(ms) => <small>{seconds(ms())} response</small>}
          </Show>
        </button>
        <button
          onclick={() => {
            close();
            capture.discard();
          }}
        >
          Forget recording
        </button>
      </Show>
    </>
  );
}
