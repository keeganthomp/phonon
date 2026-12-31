import { For, Show } from "solid-js";
import { providerName, type Provider } from "../model/models.ts";
import { destinations, takes } from "../model/take.ts";
import { names } from "../score/score.ts";
import type { Studio } from "../studio/studio.ts";
import { I } from "../ui/Icon.tsx";

// What a recording sends, and where, before the mic opens.
export function Capture(props: {
  studio: Studio;
  model: Provider;
  talk: boolean;
}) {
  const { pick, requestAudio, start } = props.studio;
  const provider = () => providerName(props.model);
  return (
    <>
      <p class="route">{props.model.model}</p>
      <Show
        when={props.talk}
        fallback={
          <>
            <p>
              Record or import a take to replace a track and clear its effects.
              You can undo this. {provider()} receives the audio and your score.
              API charges may apply. You can review the last take in this tab.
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
          Say “make that a pluck” to change the sound.
        </p>
        <p>
          While the mic is on, {provider()} receives each phrase and your score.
          API charges may apply. Next time, Talk opens the mic in one tap.
        </p>
        <button class="begin" onclick={() => start("Talk")}>
          <I n="mic" /> Talk with {provider()}
        </button>
      </Show>
      <button
        onclick={() => requestAudio(props.talk ? "Talk" : "Capture", true)}
      >
        Change audio model
      </button>
    </>
  );
}
