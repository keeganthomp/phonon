import { For } from "solid-js";
import { colors } from "./palette";
import { destinations, takes, type Target } from "./performance.ts";
import { names } from "./score.ts";

export function Targets(props: {
  selected: Target;
  disabled?: boolean;
  choose: (target: Target) => void;
}) {
  return (
    <For each={["Auto", ...takes] as const}>
      {(m) => (
        <button
          type="button"
          class="target"
          style={{
            "--track": m === "Auto" ? "var(--paper)" : colors[destinations[m]],
          }}
          aria-pressed={props.selected === m}
          disabled={props.disabled}
          onclick={() => props.choose(m)}
        >
          {m === "Auto" ? "Auto" : names[destinations[m]]}
        </button>
      )}
    </For>
  );
}
