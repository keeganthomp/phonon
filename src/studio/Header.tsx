import { I } from "../ui/Icon.tsx";
import type { Studio } from "./studio.ts";

export function Header(props: { studio: Studio }) {
  const { capture, empty, history, locked, open, sessionLocked } = props.studio;
  const { undo, redo } = history;
  const still = () => locked() || capture.active();
  return (
    <header>
      <b>phonon</b>
      <button
        class="project"
        disabled={sessionLocked()}
        onclick={() => open("Project")}
      >
        <span>{props.studio.title()}</span>
        <I n="down" />
      </button>
      <nav
        classList={{ pristine: empty() && !undo().length && !redo().length }}
      >
        <button
          title="Undo"
          disabled={!undo().length || still()}
          onclick={() => props.studio.travel(true)}
        >
          <I n="undo" />
        </button>
        <button
          title="Redo"
          disabled={!redo().length || still()}
          onclick={() => props.studio.travel(false)}
        >
          <I n="redo" />
        </button>
        <button
          class="export"
          title="Export audio, MIDI or project"
          disabled={sessionLocked()}
          onclick={() => open("Export")}
        >
          <span>Export</span>
          <I n="export" />
        </button>
      </nav>
    </header>
  );
}
