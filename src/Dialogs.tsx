import { providerName, receivesAudio } from "./models.ts";
import { ModelPicker } from "./ModelPicker";
import { For, Show } from "solid-js";
import { I } from "./Icon";
import type { Studio } from "./studio";
import { download, wav } from "./audio";
import { speechAvailable } from "./speech";
import { command, demo } from "./score.ts";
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
    suggestions,
    send,
  } = props.studio;
  const examples = [
    "Make the bass louder",
    "Play the melody on bells",
    "Add a house beat",
    "Dark and dreamy",
    "Undo",
  ];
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
                <button
                  onclick={() => {
                    loadSession(command(p(), "clear"), "Untitled");
                  }}
                >
                  New empty session
                </button>
                <button onclick={() => pick("project")}>
                  Open .phonon file
                </button>
                <button
                  onclick={() => {
                    loadSession(demo(), "Midnight Drift");
                  }}
                >
                  Load demo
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
              <Show when={popup() === "Talk"}>
                <Show
                  when={provider()}
                  keyed
                  fallback={
                    <>
                      <p>
                        Hum, scat or beatbox. Pause to hear the result. Choose a
                        model beside the prompt for model interpretation.
                      </p>
                      <Show when={speechAvailable}>
                        <p>
                          Use “mute drums” or “undo”. Your browser may send
                          audio to its speech service.
                        </p>
                        <button
                          class="begin"
                          onclick={() => start("Talk", true)}
                        >
                          <I n="mic" /> Start Talk
                        </button>
                      </Show>
                      <button
                        classList={{ begin: !speechAvailable }}
                        onclick={() => start("Talk")}
                      >
                        Music only · on device
                      </button>
                    </>
                  }
                >
                  {(chosen) => (
                    <>
                      <p class="route">{chosen.model}</p>
                      <p>
                        Speak, hum or beatbox. Pause to hear the result. Use
                        headphones to keep the loop out of your mic.
                      </p>
                      <p>
                        {receivesAudio(chosen)
                          ? "Each finished phrase sends audio, timing and your score to " +
                            providerName(chosen) +
                            "."
                          : "This model receives measured notes, timing and your score, without audio." +
                            (speechAvailable
                              ? " For spoken edits, your browser may send audio to its speech service and share the transcript with the model."
                              : " Spoken edits are unavailable here.")}{" "}
                        API charges may apply.
                      </p>
                      <button
                        class="begin"
                        onclick={() =>
                          start(
                            "Talk",
                            !receivesAudio(chosen) && speechAvailable,
                          )
                        }
                      >
                        <I n="mic" /> Talk with {providerName(chosen)}
                      </button>
                      <button onclick={() => open("Model")}>
                        Change model or use Local
                      </button>
                    </>
                  )}
                </Show>
              </Show>
              <Show when={popup() === "Capture"}>
                <button onclick={() => open("Talk")}>
                  <I n="mic" />
                  Talk settings
                </button>
                <p>
                  Choose what to record at {p().bpm} BPM. Each take replaces one
                  track. You can undo it.
                  <Show when={provider()} keyed>
                    {(c) =>
                      " Recording or importing sends " +
                      (receivesAudio(c) ? "audio, timing" : "notes, timing") +
                      " and your score to " +
                      providerName(c) +
                      " (" +
                      c.model +
                      "). API charges may apply."
                    }
                  </Show>
                </p>
                <For each={["Hum", "Beatbox", "Bass"] as const}>
                  {(m) => (
                    <div class="choice">
                      <button onclick={() => start(m)}>
                        <I n="mic" />
                        {m} →{" "}
                        {m === "Hum" ? "Keys" : m === "Bass" ? "Bass" : "Drums"}
                      </button>
                      <button onclick={() => pick(m)}>Import</button>
                    </div>
                  )}
                </For>
              </Show>
              <Show when={popup() === "Quick start"}>
                <p>
                  Play the demo or tap Talk. Pause between phrases. Choose Auto
                  or a target track while listening. To import audio, use the
                  arrow beside Talk. Tap the model name to switch providers.
                </p>
                <For each={[...suggestions(), ...examples]}>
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
