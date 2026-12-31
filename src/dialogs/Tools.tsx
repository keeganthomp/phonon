import { createSignal, For, Show } from "solid-js";
import { effectIds, processors } from "../score/effects.ts";
import { colors } from "../art/palette.ts";
import {
  names,
  trackName,
  activeLanes,
  barSteps,
  drumLane,
  maxBars,
} from "../score/score.ts";
import type { Studio } from "../studio/studio.ts";

const tabs = ["Arrange", "MIDI", "Effects"] as const;
type Suggestion = [label: string, text: string, amount?: number];

export function Tools({ studio }: { studio: Studio }) {
  const { close, focus, open, prompt, refs, write } = studio;
  const score = studio.score();
  const parts = activeLanes(score);
  const [lane, select] = createSignal(
    studio.toolLane() ?? focus(score) ?? parts[0],
  );
  const [tab, choose] = createSignal<(typeof tabs)[number]>("MIDI");
  const choices = (): Suggestion[] => {
    const i = lane(),
      name = names[i];
    const items: Suggestion[] = [];
    if (tab() === "Effects") {
      const rack = score.effects[i];
      for (const id of effectIds) {
        const amount = rack[id];
        const { label, suggested } = processors[id];
        items.push([
          label,
          amount
            ? `Remove ${label.toLowerCase()} from ${name}`
            : `Add ${suggested}% ${label.toLowerCase()} to ${name}`,
          amount,
        ]);
      }
    } else if (tab() === "Arrange") {
      const bars = score.bars;
      const onset = Math.min(...score.tracks[i].map((n) => n[0]));
      const first = 1 + Math.floor(onset / barSteps);
      const beat = 1 + Math.floor((onset % barSteps) / 4);
      items.push([
        "Cut a beat",
        `Cut beat ${beat} of bar ${first} on ${name}, leaving a gap`,
      ]);
      if (bars > 1) {
        const other = first === 1 ? 2 : 1;
        items.push(
          ["Copy a bar", `Copy bar ${first} of ${name} over bar ${other}`],
          ["Trim loop", `Trim the whole loop to just bar ${first}`],
          [
            "Close gap",
            `Delete bar ${bars} across all tracks and close the gap`,
          ],
        );
      }
      if (bars < maxBars)
        items.push(
          ["Duplicate bar", `Duplicate bar ${first} across all tracks`],
          ["Insert silence", "Insert a blank bar before bar 1 on every track"],
        );
      items.push(["Reverse", `Reverse the note order and timing on ${name}`]);
    } else {
      items.push(
        ["Tighten", `Quantize ${name} 70% to sixteenths`],
        ["Swing", `Give ${name} 56% sixteenth-note swing`],
        ["Humanize", `Humanize ${name} by 8 ms with 5% velocity variation`],
        ["Softer touch", `Reduce note velocities on ${name} by 15%`],
      );
      const source =
        parts.find((x) => x === drumLane && i !== drumLane) ??
        parts.find((x) => x !== i);
      if (source !== undefined)
        items.push([
          "Match groove",
          `Match ${name} 80% to the groove of ${names[source]}`,
        ]);
      if (i !== drumLane)
        items.push(
          ["Legato", `Connect the notes on ${name} legato`],
          ["Shorten", `Shorten the notes on ${name} by 30%`],
          ["Arpeggiate", `Arpeggiate ${name} upwards in eighth notes`],
          ["Transpose", `Transpose ${name} up two semitones`],
          [
            "Harmonize",
            `Add a harmony a perfect fifth above ${name} on the same track`,
          ],
          [
            "Fit to scale",
            `Infer the key from this loop and fit ${name} to its scale, preserving the melody`,
          ],
        );
    }
    return items;
  };
  function draft(text: string) {
    write(
      prompt().trim()
        ? prompt().trimEnd().replace(/[.]$/, "") + ". " + text
        : text,
    );
    close();
    refs.input.focus();
    refs.input.setSelectionRange(prompt().length, prompt().length);
  }
  return (
    <>
      <div
        class="vendors"
        role="group"
        aria-label="Tools"
        style={{ "--tab": tabs.indexOf(tab()), "--tabs": tabs.length }}
      >
        <For each={tabs}>
          {(t) => (
            <button aria-pressed={t === tab()} onclick={() => choose(t)}>
              {t}
            </button>
          )}
        </For>
      </div>
      <div class="examples targets parts" role="group" aria-label="Track">
        <For each={parts}>
          {(i) => (
            <button
              class="target"
              style={{ "--track": colors[i] }}
              aria-pressed={i === lane()}
              onclick={() => select(i)}
            >
              {trackName(score, i)}
            </button>
          )}
        </For>
      </div>
      <p>Pick a prompt. Edit it before sending or say it in Talk.</p>
      <div class="tool-grid" style={{ "--track": colors[lane()] }}>
        <For each={choices()}>
          {([label, text, amount]) => (
            <button title={text} onclick={() => draft(text)}>
              {label}
              <Show when={amount}>
                <small>{Math.round(amount! * 100)}%</small>
              </Show>
            </button>
          )}
        </For>
      </div>
      <div class="tool-footer">
        <button onclick={() => open("Quick start")}>Quick start</button>
        <Show
          when={
            tab() === "Effects" &&
            effectIds.some((id) => score.effects[lane()][id])
          }
        >
          <button
            onclick={() => draft(`Remove all effects from ${names[lane()]}`)}
          >
            Clear effects
          </button>
        </Show>
      </div>
    </>
  );
}
