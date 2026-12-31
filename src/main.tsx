import { effectIds, processors } from "./score/effects.ts";
import { render } from "solid-js/web";
import { createMemo, For, Match, Show, Switch } from "solid-js";
import { createStudio } from "./studio/studio.ts";
import { colors } from "./art/palette.ts";
import { modelName } from "./model/catalog.ts";
import { Targets } from "./ui/Targets.tsx";
import {
  names,
  noteName,
  steps,
  hasMusic,
  pitchScale,
  trackName,
} from "./score/score.ts";
import { I } from "./ui/Icon.tsx";
import { Dialogs } from "./dialogs/Dialogs.tsx";
import { Keyboard } from "./keyboard/Keyboard.tsx";
import { glide } from "./ui/motion.ts";
import { Mute, Tempo, TrackName, Volume } from "./editor/Mix.tsx";
import "./style.css";
function App() {
  const studio = createStudio();
  const {
    p,
    title,
    playing,
    pos,
    open,
    toast,
    accent,
    q,
    write,
    undo,
    redo,
    busy,
    rec,
    loop,
    repeat,
    refs,
    provider,
    locked,
    sessionLocked,
    capture,
    travel,
    jump,
    toggle,
    send,
    finish,
    load,
    meters,
    lanes,
    suggestions,
    stage,
  } = studio;
  const { editing, editorLane } = stage;
  const { automatic, manual, opening, working, active } = capture;
  const listening = () => !!rec() || opening();
  const length = createMemo(() => steps(p()));
  // Deleting the last note keeps the editor, and the layout, where they are.
  const empty = createMemo(() => !hasMusic(p()) && editing() === undefined);
  const welcoming = createMemo(
    () => empty() && !listening() && !working() && !capture.review(),
  );
  // Everything that moves the stage and controls.
  const layout = createMemo(() =>
    editing() !== undefined
      ? "editing"
      : welcoming()
        ? "welcome"
        : empty()
          ? "empty"
          : "loop",
  );
  glide(layout, () => [refs.art, ...Array.from(refs.desk.children)]);
  const stepAt = (e: PointerEvent | MouseEvent, el: Element) => {
    const b = el.getBoundingClientRect();
    return Math.min(
      length() - 1,
      Math.max(0, Math.floor((length() * (e.clientX - b.left)) / b.width)),
    );
  };
  const columns = createMemo(() => (p().bars === 1 ? 4 : p().bars));
  const seconds = createMemo(() => Math.floor((pos() * 15) / p().bpm));
  const roll = names.map((_, lane) => {
    const notes = createMemo(() => p().tracks[lane]);
    return { notes, scale: createMemo(() => pitchScale(lane, notes())) };
  });
  const route = () => provider()?.model + " · Audio";
  const effects = names.map((_, lane) =>
    createMemo(() =>
      effectIds
        .filter((id) => p().effects[lane][id])
        .map(
          (id) =>
            processors[id].label +
            " " +
            Math.round(p().effects[lane][id]! * 100) +
            "%",
        )
        .join(" · "),
    ),
  );
  const readout = () =>
    opening()
      ? "Opening mic…"
      : capture.notice() ||
        busy() ||
        (working() ? modelName(provider()!.model) + " · Interpreting…" : "") ||
        (manual()
          ? rec() + "  ·  Tap stop to finish"
          : active()
            ? ""
            : toast() || (!listening() && capture.review()?.failure));
  const time = (n: number) =>
    [Math.floor(n / 60), Math.floor(n % 60)]
      .map((v) => String(v).padStart(2, "0"))
      .join(":");
  return (
    <main
      classList={{
        recording: !!rec(),
        running: playing(),
        empty: empty(),
        welcoming: welcoming(),
        voicing: active() || working(),
        editing: editing() !== undefined,
      }}
    >
      <header>
        <b>phonon</b>
        <button
          class="project"
          disabled={sessionLocked()}
          onclick={() => open("Project")}
        >
          <span>{title()}</span>
          <I n="down" />
        </button>
        <nav
          classList={{ pristine: empty() && !undo().length && !redo().length }}
        >
          <button
            title="Undo"
            disabled={!undo().length || locked() || active()}
            onclick={() => travel(true)}
          >
            <I n="undo" />
          </button>
          <button
            title="Redo"
            disabled={!redo().length || locked() || active()}
            onclick={() => travel(false)}
          >
            <I n="redo" />
          </button>
          <button
            class="export"
            title="Export audio, MIDI or project"
            disabled={sessionLocked()}
            onclick={() => open("Export")}
          >
            <span>Export</span>
            <I n="export" />
          </button>
        </nav>
      </header>
      <section class="stage">
        <div
          ref={(el) => {
            refs.art = el;
          }}
          class="art"
          aria-hidden="true"
        />
        <div class="status">
          <i />
          {working() && !active() && !(listening() && capture.queued())
            ? "Interpreting"
            : listening()
              ? opening()
                ? "Connecting"
                : capture.queued()
                  ? "Mic paused"
                  : active() || manual()
                    ? "Recording"
                    : "Listening"
              : playing()
                ? "Playing"
                : pos()
                  ? "Paused"
                  : "Ready"}
        </div>
        <button
          class="help prompts"
          disabled={sessionLocked()}
          title={empty() ? "Help" : "Browse editing prompts"}
          onclick={() => open(empty() ? "Quick start" : "Tools")}
        >
          {empty() ? "Quick start" : "Tools"}{" "}
          <I n={empty() ? "help" : "tools"} />
        </button>
        <Show when={editorLane() !== undefined}>
          <div class="editor" style={{ "--track": colors[editorLane()!] }}>
            <div class="tools">
              <Mute studio={studio} lane={editorLane()!} />
              <b>{trackName(p(), editorLane()!)}</b>
              <Volume studio={studio} lane={editorLane()!} />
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
                when={studio.pendingEdit()}
                fallback={
                  <button
                    title="Browse editing prompts"
                    disabled={
                      sessionLocked() || !p().tracks[editorLane()!].length
                    }
                    onclick={() => open("Tools", "", editorLane())}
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
              aria-label={
                trackName(p(), editorLane()!) +
                " notes. Arrow keys move the selected note."
              }
              ref={stage.mount}
            />
            <Show when={!p().tracks[editorLane()!].length}>
              <p class="hint">Tap anywhere to add a note</p>
            </Show>
            <span class="spoken" aria-live="polite">
              {stage.describe()}
            </span>
          </div>
        </Show>
        <div class="message" aria-live="polite">
          <Show when={readout()} keyed>
            {(text) => (
              <span
                style={{
                  color:
                    !active() && !manual() && !busy() && !working()
                      ? accent()
                      : "",
                }}
                classList={{ working: !!busy() || working() }}
              >
                {text}
              </span>
            )}
          </Show>
        </div>
      </section>
      <section
        class="desk"
        ref={(el) => {
          refs.desk = el;
        }}
      >
        <div class="welcome">
          <h1>Hum, sing or beatbox</h1>
          <p>Tap Talk and pause to hear your loop.</p>
        </div>
        <div class="transport">
          <div class="tempo">
            <Tempo studio={studio} /> <em /> 4/4
          </div>
          <div class="buttons">
            <button
              title="Rewind"
              disabled={empty() || manual() || opening()}
              onclick={() => jump()}
            >
              <I n="back" />
            </button>
            <button
              title={playing() ? "Pause" : "Play"}
              disabled={empty() || manual() || opening()}
              class="play"
              onclick={toggle}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="currentColor"
              >
                <path d="M6 3L21 12 6 21Z" />
                <path d="M5 4h5v16H5zM14 4h5v16h-5z" />
              </svg>
            </button>
            <button
              title="Loop"
              aria-pressed={loop()}
              onclick={() => repeat(!loop())}
            >
              <I n="loop" />
            </button>
          </div>
          <div class="time">
            <strong>{time(seconds())}</strong> /{" "}
            {empty() ? "00:00" : time((p().bars * 240) / p().bpm)}
          </div>
        </div>
        <div class="roll">
          <div class="labels">
            <For each={names}>
              {(_, i) => (
                <div
                  class="label"
                  style={{ "--track": colors[i()] }}
                  classList={{
                    muted: !p().levels[i()],
                    vacant: !roll[i()].notes().length,
                    open: editing() === i(),
                  }}
                >
                  <Mute studio={studio} lane={i()} />
                  <TrackName
                    studio={studio}
                    lane={i()}
                    effects={effects[i()]()}
                    meter={(el) => (meters[i()] = el)}
                  />
                </div>
              )}
            </For>
          </div>
          <div
            class="music"
            style={{ "--column": 100 / columns() + "%" }}
            ref={(el) => {
              refs.music = el;
            }}
          >
            <div
              class="ruler"
              onpointerdown={(e) => {
                if (e.button) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                jump(stepAt(e, e.currentTarget));
              }}
              onpointermove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                const step = stepAt(e, e.currentTarget);
                if (step !== Math.floor(pos())) jump(step);
              }}
            >
              {Array.from({ length: columns() }, (_, i) => (
                <span>{i + 1}</span>
              ))}
            </div>
            <For each={roll}>
              {({ notes, scale }, i) => (
                <div
                  ref={(el) => (lanes[i()] = el)}
                  style={{ "--track": colors[i()] }}
                  class="lane"
                  classList={{ muted: !p().levels[i()] }}
                  onclick={(e) => stage.edit(i(), stepAt(e, e.currentTarget))}
                >
                  <For each={notes()}>
                    {(n) => (
                      <i
                        title={noteName(i(), n[1])}
                        style={{
                          opacity: 0.42 + 0.58 * (n[3] ?? 1),
                          left: (n[0] * 100) / length() + "%",
                          width:
                            (Math.min(
                              n[2] * (i() === 3 ? 0.5 : 0.93),
                              length() - n[0],
                            ) *
                              100) /
                              length() +
                            "%",
                          top: scale()(n[1]) + "%",
                        }}
                      />
                    )}
                  </For>
                </div>
              )}
            </For>
            <Show when={editorLane() !== undefined}>
              <div
                class="window"
                style={{
                  "--track": colors[editorLane()!],
                  transform: `translateY(${editorLane()! * 100}%)`,
                }}
              >
                <i
                  ref={(el) => {
                    refs.window = el;
                  }}
                />
              </div>
            </Show>
            <div
              class="head"
              ref={(el) => {
                refs.head = el;
              }}
            />
          </div>
        </div>
        <div class="routing">
          <Switch
            fallback={
              <span>
                {capture.queued()
                  ? "Mic paused"
                  : listening()
                    ? "Microphone on"
                    : empty()
                      ? ""
                      : p().bars + (p().bars === 1 ? " bar" : " bars")}
              </span>
            }
          >
            <Match when={studio.pendingEdit()}>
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
                  studio.message("Take canceled");
                }}
              >
                Cancel take
              </button>
            </Match>
            <Match
              when={capture.review() && !active() && !working() && !locked()}
            >
              <button
                class="review"
                onclick={() => {
                  if (automatic()) finish();
                  open("Review take");
                }}
              >
                <I n="back" />{" "}
                {capture.review()?.failure ? "Retry take" : "Review take"}
              </button>
            </Match>
            <Match when={empty() && !sessionLocked() && redo().length}>
              <button class="review" onclick={() => travel(false)}>
                <I n="redo" />{" "}
                {studio.redoExample() ? "Reopen example" : "Restore loop"}
              </button>
            </Match>
            <Match when={empty() && !listening() && !working()}>
              <button
                class="review example"
                disabled={locked()}
                onclick={studio.playExample}
              >
                <I n="play" /> Play example
              </button>
            </Match>
            <Match when={studio.inExample() && !sessionLocked()}>
              <button class="review" onclick={() => travel(true)}>
                <I n="close" /> Close example
              </button>
            </Match>
          </Switch>
          <button
            type="button"
            class="model"
            ref={(el) => {
              refs.picker = el;
            }}
            aria-haspopup="dialog"
            aria-expanded={studio.popup() === "Model"}
            title="Select model"
            disabled={sessionLocked()}
            onclick={() => open("Model")}
          >
            <Show when={provider()?.model || "Choose model"} keyed>
              {(m) => <span>{modelName(m)}</span>}
            </Show>
            <I n="down" />
          </button>
        </div>
        <div class="bottom">
          <div class="mic-group">
            <button
              class="mic"
              title={listening() ? "Stop listening" : "Talk"}
              disabled={!listening() && locked()}
              onclick={() => (listening() ? finish() : studio.talk())}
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
                onclick={() => studio.requestAudio("Capture")}
              >
                <I n="down" />
              </button>
            </Show>
          </div>
          <Show when={!listening()}>
            <button
              class="hands"
              title="Play the keyboard (K)"
              aria-haspopup="dialog"
              disabled={sessionLocked()}
              onclick={studio.instrument.open}
            >
              <I n="piano" />
            </button>
          </Show>
          <Show
            when={automatic()}
            fallback={
              <form
                class="prompt"
                onsubmit={(e) => {
                  e.preventDefault();
                  send();
                }}
              >
                <input
                  ref={(el) => {
                    refs.input = el;
                  }}
                  aria-label={empty() ? "Describe a loop" : "Describe a change"}
                  value={q()}
                  onInput={(e) => write(e.currentTarget.value)}
                  placeholder={
                    !empty() ? "Describe a change…" : "Describe a loop…"
                  }
                  disabled={locked()}
                />
                <button
                  class="send"
                  title="Send"
                  disabled={!q().trim() || locked()}
                >
                  <I n="send" />
                </button>
              </form>
            }
          >
            <div class="listening">
              <div
                class="bars"
                ref={(el) => {
                  refs.bars = el;
                }}
                aria-hidden="true"
              >
                {Array.from({ length: 17 }, () => (
                  <i />
                ))}
              </div>
              <span title={route()}>
                {capture.queued()
                  ? "Queued · Mic paused"
                  : active()
                    ? "Pause to finish"
                    : working()
                      ? "Ready for next take"
                      : "Hum, speak or beatbox"}
              </span>
              <Show
                when={active()}
                fallback={
                  <button
                    title="Undo last edit"
                    disabled={!undo().length || locked()}
                    onclick={() => travel(true)}
                  >
                    <I n="undo" /> Undo
                  </button>
                }
              >
                <button
                  title="Finish this phrase and keep listening"
                  onclick={capture.sendPhrase}
                >
                  <I n="send" /> Send now
                </button>
              </Show>
            </div>
          </Show>
        </div>
        <div class="examples">
          <Show
            when={automatic()}
            fallback={
              <Show
                when={studio.retryChoice()}
                fallback={
                  <For each={suggestions()}>
                    {(s) => (
                      <button disabled={locked()} onclick={() => send(s, true)}>
                        {s}
                      </button>
                    )}
                  </For>
                }
              >
                {(choice) => (
                  <button
                    class="recover"
                    disabled={locked()}
                    onclick={() => studio.recover()}
                  >
                    <I n="redo" /> Retry take with {modelName(choice().model)}
                  </button>
                )}
              </Show>
            }
          >
            <Targets
              selected={capture.target()}
              choose={capture.setTarget}
              disabled={capture.queued() || active()}
            />
          </Show>
        </div>
      </section>
      <input
        hidden
        type="file"
        ref={(el) => {
          refs.file = el;
        }}
        onchange={load}
      />
      <Dialogs studio={studio} />
      <Keyboard studio={studio} />
    </main>
  );
}
render(App, document.getElementById("app")!);
