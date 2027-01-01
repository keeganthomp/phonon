import { Show } from "solid-js";
import { colors } from "../art/palette.ts";
import { Mute, Volume } from "../editor/Mix.tsx";
import { modelName } from "../model/catalog.ts";
import { onDevice } from "../model/models.ts";
import { trackName } from "../score/score.ts";
import { I } from "../ui/Icon.tsx";
import { Finishes } from "./Finishes.tsx";
import type { Studio } from "./studio.ts";

export function Stage(props: { studio: Studio }) {
  const { empty, open, refs, sessionLocked, stage } = props.studio;
  return (
    <section class="stage">
      <div ref={(el) => (refs.art = el)} class="art" aria-hidden="true" />
      <Status studio={props.studio} />
      <button
        class="help prompts"
        disabled={sessionLocked()}
        title={empty() ? "Help" : "Browse editing prompts"}
        onclick={() => open(empty() ? "Quick start" : "Tools")}
      >
        {empty() ? "Quick start" : "Tools"} <I n={empty() ? "help" : "tools"} />
      </button>
      <Finishes studio={props.studio} />
      <Show when={stage.editorLane() !== undefined}>
        <Editor studio={props.studio} lane={stage.editorLane()!} />
      </Show>
      <Message studio={props.studio} />
    </section>
  );
}

function Status(props: { studio: Studio }) {
  const { capture, player } = props.studio;
  const { active, listening, manual, opening, queued, working } = capture;
  const status = () => {
    if (working() && !active() && !(listening() && queued()))
      return "Interpreting";
    if (opening()) return "Connecting";
    if (listening()) {
      if (queued()) return "Mic paused";
      return active() || manual() ? "Recording" : "Listening";
    }
    if (player.playing()) return "Playing";
    return player.position() ? "Paused" : "Ready";
  };
  return (
    <div class="status">
      <i />
      {status()}
    </div>
  );
}

// The open track's notes, with its mix above them.
function Editor(props: { studio: Studio; lane: number }) {
  const { open, pendingEdit, score, sessionLocked, stage } = props.studio;
  const name = () => trackName(score(), props.lane);
  const bare = () => !score().tracks[props.lane].length;
  return (
    <div class="editor" style={{ "--track": colors[props.lane] }}>
      <div class="tools">
        <Mute studio={props.studio} lane={props.lane} />
        <b>{name()}</b>
        <Volume studio={props.studio} lane={props.lane} />
        <span class="gap" />
        <button
          class="trash"
          classList={{ away: !stage.chosen() }}
          title="Delete note"
          disabled={!stage.chosen() || sessionLocked()}
          onclick={stage.remove}
        >
          <I n="trash" />
        </button>
        <Show
          when={pendingEdit()}
          fallback={
            <button
              title="Browse editing prompts"
              disabled={sessionLocked() || bare()}
              onclick={() => open("Tools", "", props.lane)}
            >
              <I n="tools" /> <span>Tools</span>
            </button>
          }
        >
          {(edit) => (
            <button onclick={() => edit().abort()}>Cancel edit</button>
          )}
        </Show>
        <button class="done" onclick={stage.close}>
          Done
        </button>
      </div>
      <div
        class="notes"
        role="group"
        aria-label={name() + " notes. Arrow keys move the selected note."}
        ref={stage.mount}
      />
      <Show when={bare()}>
        <p class="hint">Tap anywhere to add a note</p>
      </Show>
      <span class="spoken" aria-live="polite">
        {stage.describe()}
      </span>
    </div>
  );
}

function Message(props: { studio: Studio }) {
  const { accent, busy, capture, listener, toast } = props.studio;
  const { active, listening, manual, working } = capture;
  const text = () => {
    if (capture.opening()) return "Opening mic…";
    if (capture.notice() || busy()) return capture.notice() || busy();
    // This device answers too fast to announce.
    if (working() && !onDevice(listener()))
      return modelName(listener().model) + " · Interpreting…";
    if (manual()) return capture.mode() + "  ·  Tap stop to finish";
    if (active()) return "";
    return toast() || (!listening() && capture.review()?.failure);
  };
  const waiting = () => !!busy() || working();
  return (
    <div class="message" aria-live="polite">
      <Show when={text()} keyed>
        {(text) => (
          <span
            style={{
              color: active() || manual() || waiting() ? "" : accent(),
            }}
            classList={{ working: waiting() }}
          >
            {text}
          </span>
        )}
      </Show>
    </div>
  );
}
