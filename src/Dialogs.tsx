import { For, Show } from "solid-js";
import { I } from "./Icon";
import { Review } from "./Review";
import { ModelCheck } from "./ModelCheck";
import { ModelPicker } from "./ModelPicker";
import { download, wav } from "./audio";
import { providerName } from "./models.ts";
import { destinations, takes } from "./performance.ts";
import { emptyScore, names } from "./score.ts";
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
          <div
            class="overlay"
            onclick={(e) => {
              if (e.target === e.currentTarget) open("");
            }}
          >
            <aside role="dialog" aria-label={popup()} aria-modal="true">
              <h2>
                {popup()}
                <button aria-label="Close" onclick={() => open("")}>
                  <I n="close" />
                </button>
              </h2>
              <Show when={popup() === "Review take"}>
                <Show
                  when={props.studio.capture.review()}
                  fallback={
                    <p>Recording cleared. Start a new take with Talk.</p>
                  }
                >
                  <Review studio={props.studio} />
                </Show>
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
                        Hum, sing or beatbox, then pause. Auto picks the track.
                        Say “make that a pluck” to change the sound. Headphones
                        help keep playback out of your mic.
                      </p>
                      <p>
                        Each phrase sends audio and your score to{" "}
                        {providerName(chosen)}. API charges may apply. The last
                        recording stays in this tab for review.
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
              <Show when={popup() === "Check model" && audioModel()} keyed>
                {(provider) => (
                  <ModelCheck studio={props.studio} provider={provider} />
                )}
              </Show>
              <Show when={popup() === "Quick start"}>
                <p>
                  Connect a model to create or edit music. For Talk and imports,
                  choose an audio model. Sing a phrase and pause. Auto picks the
                  instrument and timing. Try “make that a synth lead” to keep
                  the notes and change the sound.
                </p>
                <p>Takes start dry. Add effects later by naming the track.</p>
                <button onclick={() => requestAudio("Check model")}>
                  Check model
                </button>
                <For each={examples}>
                  {(s) => <button onclick={() => send(s, true)}>{s}</button>}
                </For>
              </Show>
            </aside>
          </div>
        </Show>
      }
    >
      <ModelPicker studio={props.studio} />
    </Show>
  );
}
