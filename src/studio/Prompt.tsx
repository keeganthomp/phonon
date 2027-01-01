import { For, Show } from "solid-js";
import { modelName } from "../model/catalog.ts";
import { onDevice } from "../model/models.ts";
import { I } from "../ui/Icon.tsx";
import { Targets } from "../ui/Targets.tsx";
import { levelBars } from "./display.ts";
import type { Studio } from "./studio.ts";
import { suggest } from "./suggestions.ts";

// Everything a hand reaches for: Talk, the keyboard and the prompt, with
// suggestions or a target track beneath them.
export function Prompt(props: { studio: Studio }) {
  const { capture, instrument, sessionLocked } = props.studio;
  const { automatic, listening } = capture;
  return (
    <>
      <div class="bottom">
        <Mic studio={props.studio} />
        <Show when={!listening()}>
          <button
            class="hands"
            title="Play the keyboard (K)"
            aria-haspopup="dialog"
            disabled={sessionLocked()}
            onclick={instrument.open}
          >
            <I n="piano" />
          </button>
        </Show>
        <Show when={automatic()} fallback={<Field studio={props.studio} />}>
          <Listening studio={props.studio} />
        </Show>
      </div>
      <div class="examples">
        <Show
          when={automatic()}
          fallback={<Suggestions studio={props.studio} />}
        >
          <Targets
            selected={capture.target()}
            choose={capture.setTarget}
            disabled={capture.queued() || capture.active()}
          />
        </Show>
      </div>
    </>
  );
}

function Mic(props: { studio: Studio }) {
  const { capture, locked, requestAudio, talk } = props.studio;
  const { finish, listening } = capture;
  return (
    <div class="mic-group">
      <button
        class="mic"
        title={listening() ? "Stop listening" : "Talk"}
        disabled={!listening() && locked()}
        onclick={() => (listening() ? finish() : talk())}
      >
        <Show when={listening()} fallback={<I n="mic" />}>
          <i />
        </Show>
        {listening() ? "Stop" : "Talk"}
      </button>
      <Show when={!listening()}>
        <button
          class="options"
          title="Capture music"
          disabled={locked()}
          onclick={() => requestAudio("Capture")}
        >
          <I n="down" />
        </button>
      </Show>
    </div>
  );
}

function Field(props: { studio: Studio }) {
  const { empty, locked, prompt, refs, send, write } = props.studio;
  return (
    <form
      class="prompt"
      onsubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <input
        ref={(el) => (refs.input = el)}
        aria-label={empty() ? "Describe a loop" : "Describe a change"}
        value={prompt()}
        onInput={(e) => write(e.currentTarget.value)}
        placeholder={empty() ? "Describe a loop…" : "Describe a change…"}
        disabled={locked()}
      />
      <button class="send" title="Send" disabled={!prompt().trim() || locked()}>
        <I n="send" />
      </button>
    </form>
  );
}

function Listening(props: { studio: Studio }) {
  const { capture, history, listener, locked, refs, travel } = props.studio;
  const { active, queued, sendPhrase, working } = capture;
  const hint = () => {
    if (queued()) return "Queued · Mic paused";
    if (active()) return "Pause to finish";
    if (working()) return "Ready for next take";
    return onDevice(listener())
      ? "Hum, sing or beatbox"
      : "Hum, speak or beatbox";
  };
  return (
    <div class="listening">
      <div class="bars" ref={(el) => (refs.bars = el)} aria-hidden="true">
        {Array.from({ length: levelBars }, () => (
          <i />
        ))}
      </div>
      <span title={modelName(listener().model) + " · Audio"}>{hint()}</span>
      <Show
        when={active()}
        fallback={
          <button
            title="Undo last edit"
            disabled={!history.undo().length || locked()}
            onclick={() => travel(true)}
          >
            <I n="undo" /> Undo
          </button>
        }
      >
        <button
          title="Finish this phrase and keep listening"
          onclick={sendPhrase}
        >
          <I n="send" /> Send now
        </button>
      </Show>
    </div>
  );
}

function Suggestions(props: { studio: Studio }) {
  const { band, locked, provider, recover, retryChoice, score, tryIdea } =
    props.studio;
  return (
    <Show
      when={retryChoice()}
      fallback={
        <>
          <Show when={band.again()}>
            <button
              class="again"
              disabled={locked() || band.waiting().length > 0}
              onclick={band.invite}
            >
              Try another band
            </button>
          </Show>
          <For each={suggest(score(), !!provider())}>
            {(idea) => (
              <button disabled={locked()} onclick={() => tryIdea(idea)}>
                {idea.text}
              </button>
            )}
          </For>
        </>
      }
    >
      {(choice) => (
        <button class="recover" disabled={locked()} onclick={() => recover()}>
          <I n="redo" /> Retry take with {modelName(choice().model)}
        </button>
      )}
    </Show>
  );
}
