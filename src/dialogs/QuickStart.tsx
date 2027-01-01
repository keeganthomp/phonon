import { For, Show } from "solid-js";
import { hasMusic } from "../score/score.ts";
import type { Studio } from "../studio/studio.ts";

const examples = [
  "Write a two-bar plucked synth melody",
  "Add a short delay to Keys",
  "Add a syncopated bass line",
];

export function QuickStart(props: { studio: Studio }) {
  const { open, provider, requestAudio, score, send } = props.studio;
  return (
    <>
      <p>
        Tap Talk and hum a hook, or beatbox a beat. Pause to hear it play. No
        need to get the pitch or timing perfect. Headphones keep the music out
        of your mic.
      </p>
      <p>
        Then press Bring in the band. Phonon finds chords that fit and adds
        bass, drums and more around what you made.
      </p>
      <p>
        {provider()
          ? "Say or type “make that a synth lead” or “add a beat”."
          : "Phonon hears your takes on this device. Connect a model to ask for changes in words, like “make that a synth lead”."}{" "}
        To hear a more literal version of your last recording, choose Review
        take.
      </p>
      <p>
        Every loop is mixed for you. Switch its finish above the ribbon, or add
        effects by naming a track.
      </p>
      <Show when={hasMusic(score())}>
        <button onclick={() => open("Tools")}>Browse editing tools</button>
      </Show>
      <Show
        when={provider()}
        fallback={
          <button onclick={() => open("Model")}>Connect a model</button>
        }
      >
        <button onclick={() => requestAudio("Check model")}>Check model</button>
        <For each={examples}>
          {(text) => <button onclick={() => send(text, true)}>{text}</button>}
        </For>
      </Show>
    </>
  );
}
