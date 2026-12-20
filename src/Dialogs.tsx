import { For, Show } from "solid-js";
import { I } from "./Icon";
import { ModelPicker } from "./ModelPicker";
import { download, wav } from "./audio";
import { providerName, receivesAudio } from "./models.ts";
import { destinations, type Take } from "./performance.ts";
import { emptyScore, names } from "./score.ts";
import type { Studio } from "./studio";

const examples = [
  "Write a four-bar melody on Keys",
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
    provider,
    save,
    loadSession,
    pick,
    wait,
    error,
    start,
    requestAudio,
    send,
  } = props.studio;
  const audioModel = () => {
    const chosen = provider();
    return chosen && receivesAudio(chosen) ? chosen : undefined;
  };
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
                            score. API charges may apply.
                          </p>
                          <For each={Object.keys(destinations) as Take[]}>
                            {(m) => (
                              <div class="choice">
                                <button onclick={() => start(m)}>
                                  <I n="mic" />
                                  {m} → {names[destinations[m]]}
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
                        Speak, hum or beatbox. Pause between phrases. Headphones
                        help keep the loop out of your mic.
                      </p>
                      <p>
                        Each phrase sends audio and your score to{" "}
                        {providerName(chosen)}. API charges may apply.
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
              <Show when={popup() === "Quick start"}>
                <p>
                  Connect a model to create or edit music. For Talk and imports,
                  choose an audio model. Hum or beatbox a phrase and pause. The
                  model infers your timing and key.
                </p>
                <p>Takes start dry. Add effects later by naming the track.</p>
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
