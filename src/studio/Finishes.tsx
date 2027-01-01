import { For } from "solid-js";
import { finishes } from "../score/finish.ts";
import type { Studio } from "./studio.ts";

// How the whole loop is mixed. One tap changes it while it plays.
export function Finishes(props: { studio: Studio }) {
  const { empty, finish, score, sessionLocked } = props.studio;
  return (
    <div
      class="finishes"
      role="group"
      aria-label="Finish"
      inert={empty()}
      style={{ "--finish": score().finish, "--finishes": finishes.length }}
    >
      <For each={finishes}>
        {({ name, detail }, i) => (
          <button
            title={detail}
            aria-pressed={score().finish === i()}
            disabled={sessionLocked()}
            onclick={() => finish(i())}
          >
            {name}
          </button>
        )}
      </For>
    </div>
  );
}
