import { effectIds, processors } from "./effects.ts";
import { render } from "solid-js/web";
import { createMemo, For, Show } from "solid-js";
import { createStudio } from "./studio";
import { colors } from "./palette";
import { modelName } from "./catalog.ts";
import { Targets } from "./Targets";
import {
  names,
  steps,
  hasMusic,
  noteName,
  pitchScale,
  trackName,
} from "./score.ts";
import { I } from "./Icon";
import { Dialogs } from "./Dialogs";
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
  } = studio;
  const { automatic, manual, opening, working, active } = capture;
  const listening = () => !!rec() || opening();
  const length = () => steps(p());
  const empty = () => !hasMusic(p());
  const columns = () => (p().bars === 1 ? 4 : p().bars);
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
        (working() ? provider()!.model + " · Interpreting…" : "") ||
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
    <main classList={{ recording: !!rec(), running: playing() }}>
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
        <nav>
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
                  : empty()
                    ? "Tap Talk to start"
                    : "Ready"}
        </div>
        <button
          class="help"
          disabled={sessionLocked()}
          title={empty() ? "Help" : "Browse editing prompts"}
          onclick={() => open(empty() ? "Quick start" : "Tools")}
        >
          {empty() ? "Quick start" : "Tools"}{" "}
          <I n={empty() ? "help" : "tools"} />
        </button>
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
      <section class="desk">
        <div class="transport">
          <div class="tempo">
            <strong>{p().bpm}</strong> BPM <em /> 4/4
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
            <strong>{time((pos() * 15) / p().bpm)}</strong> /{" "}
            {empty() ? "00:00" : time((p().bars * 240) / p().bpm)}
          </div>
        </div>
        <div class="roll">
          <div class="labels">
            <For each={names}>
              {(_, i) => (
                <div
                  style={{ "--track": colors[i()] }}
                  classList={{ muted: !p().levels[i()] }}
                >
                  <small
                    classList={{ fx: !!effects[i()]() }}
                    title={effects[i()]() || "Dry"}
                  >
                    {effects[i()]() ? "FX" : "0" + (i() + 1)}
                  </small>
                  {trackName(p(), i())}
                  <i ref={(el) => (meters[i()] = el)} />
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
            onclick={(e) => {
              if (empty()) return;
              const b = e.currentTarget.getBoundingClientRect();
              jump(
                Math.min(
                  length() - 1,
                  Math.max(
                    0,
                    Math.floor((length() * (e.clientX - b.left)) / b.width),
                  ),
                ),
              );
            }}
          >
            <div class="ruler">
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
            <div
              class="head"
              ref={(el) => {
                refs.head = el;
              }}
            />
          </div>
        </div>
        <div class="routing">
          <Show
            when={capture.review() && !active() && !working() && !locked()}
            fallback={
              <Show
                when={working() && !listening()}
                fallback={
                  <span>
                    {capture.queued()
                      ? "Mic paused"
                      : listening()
                        ? "Microphone on"
                        : empty()
                          ? "Hum, sing or beatbox"
                          : p().bars + (p().bars === 1 ? " bar" : " bars")}
                  </span>
                }
              >
                <button
                  onclick={() => {
                    capture.cancel();
                    studio.message("Take canceled");
                  }}
                >
                  Cancel take
                </button>
              </Show>
            }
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
          </Show>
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
                  aria-label="Describe a change"
                  value={q()}
                  onInput={(e) => write(e.currentTarget.value)}
                  placeholder={
                    !empty() ? "Describe a change…" : "Describe your idea…"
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
    </main>
  );
}
render(App, document.getElementById("app")!);
