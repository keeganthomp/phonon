import { For, Show } from "solid-js";
import { hasMusic } from "../score/score.ts";
import type { Studio } from "../studio/studio.ts";

const examples = [
  "Write a two-bar plucked synth melody",
  "Add a short delay to Keys",
  "Add a syncopated bass line",
];

export function QuickStart(props: { studio: Studio }) {
  const { open, requestAudio, score, send } = props.studio;
  return (
    <>
      <p>
        Tap Talk, connect an audio model and hum a hook. Pause to hear it play.
        No need to get the pitch or timing perfect. Headphones keep the music
        out of your mic.
      </p>
      <p>
        Say “make that a synth lead” or “add a beat”. To hear a more literal
        version of your last recording, choose Review take.
      </p>
      <p>Takes start dry. Add effects later by naming the track.</p>
      <Show when={hasMusic(score())}>
        <button onclick={() => open("Tools")}>Browse editing tools</button>
      </Show>
      <button onclick={() => requestAudio("Check model")}>Check model</button>
      <For each={examples}>
        {(text) => <button onclick={() => send(text, true)}>{text}</button>}
      </For>
    </>
  );
}
