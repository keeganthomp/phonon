import { Match, Show, Switch } from "solid-js";
import { modelName } from "../model/catalog.ts";
import { I } from "../ui/Icon.tsx";
import { count } from "../ui/text.ts";
import type { Studio } from "./studio.ts";

// One line above the prompt: the next useful step on the left, the model on
// the right.
export function Routing(props: { studio: Studio }) {
  const { capture, empty, history, locked, open, refs, score } = props.studio;
  const { pendingEdit, provider, sessionLocked, travel } = props.studio;
  const { listening, review, working } = capture;
  const state = () => {
    if (capture.queued()) return "Mic paused";
    if (listening()) return "Microphone on";
    return empty() ? "" : count(score().bars, "bar");
  };
  return (
    <div class="routing">
      <Switch fallback={<span>{state()}</span>}>
        <Match when={pendingEdit()}>
          {(edit) => (
            <button class="review" onclick={() => edit().abort()}>
              <I n="close" /> Cancel edit
            </button>
          )}
        </Match>
        <Match when={working() && !listening()}>
          <button
            onclick={() => {
              capture.cancel();
              props.studio.message("Take canceled");
            }}
          >
            Cancel take
          </button>
        </Match>
        <Match when={review() && !capture.active() && !working() && !locked()}>
          <button
            class="review"
            onclick={() => {
              if (capture.automatic()) capture.finish();
              open("Review take");
            }}
          >
            <I n="back" /> {review()?.failure ? "Retry take" : "Review take"}
          </button>
        </Match>
        <Match when={empty() && !sessionLocked() && history.redo().length}>
          <button class="review" onclick={() => travel(false)}>
            <I n="redo" />{" "}
            {props.studio.redoExample() ? "Reopen example" : "Restore loop"}
          </button>
        </Match>
        <Match when={empty() && !listening() && !working()}>
          <button
            class="review example"
            disabled={locked()}
            onclick={props.studio.playExample}
          >
            <I n="play" /> Play example
          </button>
        </Match>
        <Match when={props.studio.inExample() && !sessionLocked()}>
          <button class="review" onclick={() => travel(true)}>
            <I n="close" /> Close example
          </button>
        </Match>
      </Switch>
      <button
        type="button"
        class="model"
        ref={(el) => (refs.picker = el)}
        aria-haspopup="dialog"
        aria-expanded={props.studio.popup() === "Model"}
        title={provider() ? "Select model" : "Connect a model"}
        disabled={sessionLocked()}
        onclick={() => open("Model")}
      >
        <Show when={provider()?.model || "Connect a model"} keyed>
          {(model) => <span>{modelName(model)}</span>}
        </Show>
        <I n="down" />
      </button>
    </div>
  );
}
