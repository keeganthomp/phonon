import { render } from "solid-js/web";
import { For, Show } from "solid-js";
import { createStudio } from "./studio";
import { colors } from "./palette";
import { destinations } from "./performance.ts";
import { receivesAudio } from "./models.ts";
import { names } from "./score.ts";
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
    start,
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
  const { automatic, manual, opening, working, active, words, speech } =
    capture;
  const listening = () => !!rec() || opening();
  const route = () => {
    const chosen = provider();
    if (!chosen) return "On device";
    return chosen.model + (receivesAudio(chosen) ? " · Audio" : " · Notes");
  };
  const processing = () => working() && !!provider();
  const readout = () =>
    opening()
      ? "Opening mic…"
      : busy() ||
        (processing() ? provider()!.model + " · Interpreting…" : "") ||
        (manual()
          ? rec() + "  ·  Tap stop to finish"
          : working()
            ? ""
            : words() || (active() ? "" : toast()));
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
            disabled={!undo().length || locked()}
            onclick={() => travel(true)}
          >
            <I n="undo" />
          </button>
          <button
            title="Redo"
            disabled={!redo().length || locked()}
            onclick={() => travel(false)}
          >
            <I n="redo" />
          </button>
          <button
            class="export"
            title="Export audio or project"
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
          {working() && !listening()
            ? "Interpreting"
            : listening()
              ? opening()
                ? "Connecting"
                : capture.queued()
                  ? "Phrase queued"
                  : active() || manual()
                    ? "Recording"
                    : "Listening"
              : playing()
                ? "Playing"
                : pos()
                  ? "Paused"
                  : "Ready"}
        </div>
        <button class="help" title="Help" onclick={() => open("Quick start")}>
          Quick start <I n="help" />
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
                classList={{ working: !!busy() || processing() }}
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
              disabled={manual() || opening()}
              onclick={() => jump()}
            >
              <I n="back" />
            </button>
            <button
              title={playing() ? "Pause" : "Play"}
              disabled={manual() || opening()}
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
            {time(1920 / p().bpm)}
          </div>
        </div>
        <div class="roll">
          <div class="labels">
            <For each={names}>
              {(name, i) => (
                <div
                  style={{ "--track": colors[i()] }}
                  classList={{ muted: !p().levels[i()] }}
                >
                  <small>0{i() + 1}</small>
                  {i() === 0 ? ["Keys", "Synth", "Bells"][p().style] : name}
                  <i ref={(el) => (meters[i()] = el)} />
                </div>
              )}
            </For>
          </div>
          <div
            class="music"
            ref={(el) => {
              refs.music = el;
            }}
            onclick={(e) => {
              const b = e.currentTarget.getBoundingClientRect();
              jump(
                Math.min(
                  127,
                  Math.max(
                    0,
                    Math.floor((128 * (e.clientX - b.left)) / b.width),
                  ),
                ),
              );
            }}
          >
            <div class="ruler">
              {Array.from({ length: 8 }, (_, i) => (
                <span>{i + 1}</span>
              ))}
            </div>
            <For each={names}>
              {(_, i) => (
                <div
                  ref={(el) => (lanes[i()] = el)}
                  style={{ "--track": colors[i()] }}
                  class="lane"
                  classList={{ muted: !p().levels[i()] }}
                >
                  <For each={p().tracks[i()]}>
                    {(n) => (
                      <i
                        style={{
                          opacity: 0.42 + 0.58 * (n[3] ?? 1),
                          left: (n[0] * 100) / 128 + "%",
                          width:
                            (Math.min(
                              n[2] * (i() === 3 ? 0.5 : 0.93),
                              128 - n[0],
                            ) *
                              100) /
                              128 +
                            "%",
                          top:
                            (i() === 3
                              ? 81 - n[1] * 20
                              : 71 -
                                ((n[1] - [67, 53, 29][i()] + 120) % 24) * 2.5) +
                            "%",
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
        <div class="bottom">
          <div class="mic-group">
            <button
              class="mic"
              title={
                listening()
                  ? processing()
                    ? "Cancel pending take"
                    : "Stop listening"
                  : "Talk"
              }
              disabled={!listening() && locked()}
              onclick={() =>
                listening()
                  ? finish()
                  : provider() || studio.talkPreference() === undefined
                    ? open("Talk")
                    : start("Talk", studio.talkPreference())
              }
            >
              <Show when={listening()} fallback={<I n="mic" />}>
                <i />
              </Show>
              {listening() ? (processing() ? "Cancel" : "Stop") : "Talk"}
            </button>
            <Show when={!listening()}>
              <button
                class="options"
                title="Capture music"
                disabled={locked()}
                onclick={() => open("Capture")}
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
                  placeholder={rec() ? "Listening…" : "Describe a change…"}
                  disabled={locked()}
                />
                <button
                  type="button"
                  class="model"
                  ref={(el) => {
                    refs.picker = el;
                  }}
                  aria-haspopup="dialog"
                  aria-expanded={studio.popup() === "Model"}
                  title="Select model"
                  disabled={locked()}
                  onclick={() => open("Model")}
                >
                  <Show when={provider()?.model || "Local"} keyed>
                    {(m) => <span>{m}</span>}
                  </Show>
                  <I n="down" />
                </button>
                <button
                  class="send"
                  title="Send"
                  disabled={!q().trim() || !!busy()}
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
                  ? "Queued · Wait for playback"
                  : active()
                    ? "Pause to finish"
                    : provider()
                      ? route()
                      : speech()
                        ? "Speak, hum or beatbox"
                        : "Hum, scat or beatbox"}
              </span>
              <button
                title="Undo last edit"
                disabled={!undo().length || locked()}
                onclick={() => travel(true)}
              >
                <I n="undo" />
                Undo
              </button>
            </div>
          </Show>
        </div>
        <div class="examples">
          <Show
            when={automatic()}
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
            <For each={["Auto", "Hum", "Bass", "Beatbox"] as const}>
              {(m) => {
                const lane = m === "Auto" ? -1 : destinations[m];
                return (
                  <button
                    class="target"
                    style={{
                      "--track":
                        m === "Auto" ? "var(--paper)" : colors[destinations[m]],
                    }}
                    aria-pressed={capture.target() === m}
                    disabled={working() || active()}
                    onclick={() => capture.setTarget(m)}
                  >
                    {m === "Auto" ? "Auto" : names[lane]}
                  </button>
                );
              }}
            </For>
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
