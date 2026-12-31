import { emptyScore } from "../score/score.ts";
import type { Studio } from "../studio/studio.ts";

export function Project(props: { studio: Studio }) {
  const { loadSession, pick, rename, save, title } = props.studio;
  return (
    <>
      <input
        aria-label="Project name"
        maxlength="40"
        value={title()}
        onchange={(e) => {
          rename(e.currentTarget.value.trim() || "Untitled");
          save();
        }}
      />
      <button onclick={() => loadSession(emptyScore(), "Untitled")}>
        New empty session
      </button>
      <button onclick={() => pick("project")}>Open .phonon file</button>
      <button onclick={() => pick("midi")}>
        Open MIDI file <small>.mid · .midi</small>
      </button>
      <p>
        MIDI opens as a new project. Choose up to 8 bars of 4/4 at one tempo.
        Undo restores the previous score.
      </p>
    </>
  );
}
