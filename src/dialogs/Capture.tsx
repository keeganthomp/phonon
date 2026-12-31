import { For, Show } from "solid-js";
import { onDevice, providerName, type Listener } from "../model/models.ts";
import { modelName } from "../model/catalog.ts";
import { destinations, takes } from "../model/take.ts";
import { names } from "../score/score.ts";
import type { Studio } from "../studio/studio.ts";
import { I } from "../ui/Icon.tsx";

// What a recording sends, and where, before the mic opens.
export function Capture(props: {
  studio: Studio;
  listener: Listener;
  talk: boolean;
}) {
  const { pick, requestAudio, start } = props.studio;
  const { listener } = props;
  const local = onDevice(listener);
  const provider = local ? "this device" : providerName(listener);
  return (
    <>
      <p class="route">{modelName(listener.model)}</p>
      <Show
        when={props.talk}
        fallback={
          <>
            <p>
              Record or import a take to replace a track and clear its effects.
              You can undo this.{" "}
              {local
                ? "The recording never leaves this device."
                : `${provider} receives the audio and your score. API charges may apply.`}{" "}
              You can review the last take in this tab.
            </p>
            <button onclick={() => pick("Auto")}>Import audio · Auto</button>
            <For each={takes}>
              {(take) => (
                <div class="choice">
                  <button onclick={() => start(take)}>
                    <I n="mic" />
                    {names[destinations[take]]}
                  </button>
                  <button
                    aria-label={"Import " + take}
                    onclick={() => pick(take)}
                  >
                    Import
                  </button>
                </div>
              )}
            </For>
            <button onclick={() => requestAudio("Talk")}>Talk settings</button>
          </>
        }
      >
        <p>
          Hum, sing or beatbox, then pause. Phonon shapes your idea into a loop.
          {!local && " Say “make that a pluck” to change the sound."}
        </p>
        <p>
          {local
            ? "Your voice never leaves this device. Connect an audio model to speak your edits and have it shape each take."
            : `While the mic is on, ${provider} receives each phrase and your score. API charges may apply. Next time, Talk opens the mic in one tap.`}
        </p>
        <button class="begin" onclick={() => start("Talk")}>
          <I n="mic" /> {local ? "Talk" : "Talk with " + provider}
        </button>
      </Show>
      <button
        onclick={() => requestAudio(props.talk ? "Talk" : "Capture", true)}
      >
        {local ? "Connect an audio model" : "Change audio model"}
      </button>
    </>
  );
}
