import { download, wav } from "../audio/audio.ts";
import { writeMidi } from "../score/midi.ts";
import { hasMusic } from "../score/score.ts";
import type { Studio } from "../studio/studio.ts";

export function Export(props: { studio: Studio }) {
  const { close, error, score, title, wait } = props.studio;
  async function saveWav() {
    close();
    wait("Rendering WAV…");
    try {
      await wav(score(), title());
    } catch (e) {
      error(e);
    } finally {
      wait("");
    }
  }
  function saveMidi() {
    close();
    try {
      const file = new Blob([writeMidi(score())], { type: "audio/midi" });
      download(file, title() + ".mid");
    } catch (e) {
      error(e);
    }
  }
  function saveProject() {
    const project = JSON.stringify({ name: title(), score: score() });
    download(new Blob([project]), title() + ".phonon");
    close();
  }
  return (
    <>
      <button onclick={saveWav}>WAV audio · 48 kHz</button>
      <button disabled={!hasMusic(score())} onclick={saveMidi}>
        MIDI tracks <small>.mid · 960 PPQ</small>
      </button>
      <button onclick={saveProject}>Save .phonon project</button>
      <p>
        MIDI includes every part, even muted tracks. Save a project to keep your
        mix and effects.
      </p>
    </>
  );
}
