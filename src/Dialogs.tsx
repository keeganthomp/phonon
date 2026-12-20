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
                <p>
                  Hum or scat for keys, go low for bass, or beatbox for drums.
                  Pause and phonon plays it back. Each phrase replaces one
                  track. Headphones work best.
                </p>
                <Show
                  when={speechAvailable}
                  fallback={
                    <p>
                      Spoken edits are unavailable in this browser. Music
                      detection works on this device.
                    </p>
                  }
                >
                  <p>
                    Say “mute drums” or “undo”. Your browser may send mic audio
                    to its speech service.
                    {provider()
                      ? " Say “phonon” first to send an edit to your selected model."
                      : ""}
                  </p>
                  <button class="begin" onclick={() => start("Talk", true)}>
                    <I n="mic" />
                    Start Talk
                  </button>
                </Show>
                <button
                  classList={{ begin: !speechAvailable }}
                  onclick={() => start("Talk")}
                >
                  Music only · on device
                </button>
              </Show>
              <Show when={popup() === "Capture"}>
                <button onclick={() => open("Talk")}>
                  <I n="mic" />
                  Talk settings
                </button>
                <p>
                  Choose what to record at {p().bpm} BPM. Each take replaces one
                  track. You can undo it.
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
