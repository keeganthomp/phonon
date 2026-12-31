import { createMemo } from "solid-js";
import { Tempo } from "../editor/Mix.tsx";
import { steps, toSeconds } from "../score/score.ts";
import { I } from "../ui/Icon.tsx";
import type { Studio } from "./studio.ts";

const clock = (seconds: number) =>
  [Math.floor(seconds / 60), Math.floor(seconds % 60)]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");

export function Transport(props: { studio: Studio }) {
  const { capture, empty, player, score, toggle } = props.studio;
  const { jump, loop, playing, position, repeat } = player;
  const elapsed = createMemo(() =>
    Math.floor(toSeconds(position(), score().bpm)),
  );
  const idle = () => empty() || capture.manual() || capture.opening();
  return (
    <div class="transport">
      <div class="tempo">
        <Tempo studio={props.studio} /> <em /> 4/4
      </div>
      <div class="buttons">
        <button title="Rewind" disabled={idle()} onclick={() => jump()}>
          <I n="back" />
        </button>
        <button
          title={playing() ? "Pause" : "Play"}
          disabled={idle()}
          class="play"
          onclick={toggle}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <path d="M6 3L21 12 6 21Z" />
            <path d="M5 4h5v16H5zM14 4h5v16h-5z" />
          </svg>
        </button>
        <button
          title="Loop"
          aria-pressed={loop()}
          onclick={() => repeat(!loop())}
        >
          <I n="loop" />
        </button>
      </div>
      <div class="time">
        <strong>{clock(elapsed())}</strong> /{" "}
        {clock(empty() ? 0 : toSeconds(steps(score()), score().bpm))}
      </div>
    </div>
  );
}
