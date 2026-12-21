import { writeMidi } from "./midi.ts";
import { Tools } from "./Tools";
import { For, Show, onMount, onCleanup } from "solid-js";
import { I } from "./Icon";
import { Review } from "./Review";
import { ModelCheck } from "./ModelCheck";
import { ModelPicker } from "./ModelPicker";
import { download, wav } from "./audio";
import { providerName } from "./models.ts";
import { destinations, takes } from "./performance.ts";
import { emptyScore, hasMusic, names } from "./score.ts";
import type { Studio } from "./studio";

const examples = [
  "Write a two-bar plucked synth melody",
  "Add a short delay to Keys",
  "Add a syncopated bass line",
];

export function Dialogs(props: { studio: Studio }) {
  const {
    p,
    title,
    rename,
    popup,
    open,
    audioModel,
    save,
    loadSession,
    pick,
    wait,
    error,
    start,
    requestAudio,
    send,
  } = props.studio;
  return (
    <Show
      when={popup() === "Model"}
      fallback={
        <Show when={popup()}>
          <dialog
            class="overlay"
            aria-label={popup()}
            ref={(panel) => {
              onMount(() => panel.showModal());
              onCleanup(() => panel.close());
            }}
            oncancel={() => open("")}
            onclick={(e) => {
              if (e.target === e.currentTarget) open("");
            }}
          >
            <aside>
              <h2>
                {popup()}
                <button aria-label="Close" onclick={() => open("")}>
                  <I n="close" />
                </button>
              </h2>
              <Show
                when={popup() === "Review take" || popup() === "Compare models"}
              >
                <Show
                  when={props.studio.capture.review()}
                  fallback={
                    <p>Recording cleared. Start a new take with Talk.</p>
                  }
                >
                  <Review studio={props.studio} />
                </Show>
              </Show>
              <Show when={popup() === "Tools"}>
                <Tools studio={props.studio} />
              </Show>
              <Show when={popup() === "Project"}>
                <input
                  aria-label="Project name"
                  maxlength="40"
                  value={title()}
                  onchange={(e) => {
                    rename(e.currentTarget.value.trim() || "Untitled");
                    save();
                  }}
                />
                <button onclick={() => loadSession(emptyScore(), "Untitled")}>
                  New empty session
                </button>
                <button onclick={() => pick("project")}>
                  Open .phonon file
                </button>
                <button onclick={() => pick("midi")}>
                  Open MIDI file <small>.mid · .midi</small>
                </button>
                <p>
                  MIDI opens as a new project. Choose up to 8 bars of 4/4 at one
                  tempo. Undo restores the previous score.
                </p>
              </Show>
              <Show when={popup() === "Export"}>
                <button
                  onclick={async () => {
                    open("");
                    wait("Rendering WAV…");
                    try {
                      await wav(p(), title());
                    } catch (e) {
                      error(e);
                    } finally {
                      wait("");
                    }
                  }}
                >
                  WAV audio · 48 kHz
                </button>
                <button
                  disabled={!hasMusic(p())}
                  onclick={() => {
                    open("");
                    try {
                      download(
                        new Blob([writeMidi(p())], { type: "audio/midi" }),
                        title() + ".mid",
                      );
                    } catch (e) {
                      error(e);
                    }
                  }}
                >
                  MIDI tracks <small>.mid · 960 PPQ</small>
                </button>
                <button
                  onclick={() => {
                    download(
                      new Blob([JSON.stringify({ name: title(), score: p() })]),
                      title() + ".phonon",
                    );
                    open("");
                  }}
                >
                  Save .phonon project
                </button>
                <p>
                  MIDI includes every part, even muted tracks. Save a project to
                  keep your mix and effects.
                </p>
              </Show>
              <Show
                when={
                  (popup() === "Talk" || popup() === "Capture") && audioModel()
                }
                keyed
              >
                {(chosen) => (
                  <>
                    <p class="route">{chosen.model}</p>
                    <Show
                      when={popup() === "Talk"}
                      fallback={
                        <>
                          <p>
                            Record or import a take to replace a track and clear
                            its effects. You can undo this.{" "}
                            {providerName(chosen)} receives the audio and your
                            score. API charges may apply. You can review the
                            last take in this tab.
                          </p>
                          <button onclick={() => pick("Auto")}>
                            Import audio · Auto
                          </button>
                          <For each={takes}>
                            {(m) => (
                              <div class="choice">
                                <button onclick={() => start(m)}>
                                  <I n="mic" />
                                  {names[destinations[m]]}
                                </button>
                                <button
                                  aria-label={"Import " + m}
                                  onclick={() => pick(m)}
                                >
                                  Import
                                </button>
                              </div>
                            )}
                          </For>
                          <button onclick={() => requestAudio("Talk")}>
                            Talk settings
                          </button>
                        </>
                      }
                    >
                      <p>
                        Hum, sing or beatbox, then pause. Phonon shapes your
                        idea into a loop. Say “make that a pluck” to change the
                        sound.
                      </p>
                      <p>
                        While the mic is on, {providerName(chosen)} receives
                        each phrase and your score. API charges may apply. Next
                        time, Talk opens the mic in one tap.
                      </p>
                      <button class="begin" onclick={() => start("Talk")}>
                        <I n="mic" /> Talk with {providerName(chosen)}
                      </button>
                    </Show>
                    <button
                      onclick={() =>
                        requestAudio(
                          popup() === "Talk" ? "Talk" : "Capture",
                          true,
                        )
                      }
                    >
                      Change audio model
                    </button>
                  </>
                )}
              </Show>
              <Show
                when={popup() === "Check model" && props.studio.provider()}
                keyed
              >
                {(provider) => (
                  <ModelCheck studio={props.studio} provider={provider} />
                )}
              </Show>
              <Show when={popup() === "Quick start"}>
                <p>
                  Tap Talk, connect an audio model and hum a hook. Pause to hear
                  it play. No need to get the pitch or timing perfect.
                  Headphones keep the music out of your mic.
                </p>
                <p>
                  Say “make that a synth lead” or “add a beat”. To hear a more
                  literal version of your last recording, choose Review take.
                </p>
                <p>Takes start dry. Add effects later by naming the track.</p>
                <Show when={hasMusic(p())}>
                  <button onclick={() => open("Tools")}>
                    Browse editing tools
                  </button>
                </Show>
                <button onclick={() => requestAudio("Check model")}>
                  Check model
                </button>
                <For each={examples}>
                  {(s) => <button onclick={() => send(s, true)}>{s}</button>}
                </For>
              </Show>
            </aside>
          </dialog>
        </Show>
      }
    >
      <ModelPicker studio={props.studio} />
    </Show>
  );
}
