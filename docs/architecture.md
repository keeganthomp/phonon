# Architecture

Phonon is a Solid app, a small server that talks to model providers, and a Rust synthesizer compiled to WebAssembly.

| Folder | What lives there |
| --- | --- |
| `src/score/` | The score, its limits and every pure edit: tools, MIDI, effects, parts |
| `src/band/` | The band: finding chords for a tune, writing the parts, and bringing them in on the bar |
| `src/listen/` | Measuring a recording, and following the voice live |
| `src/model/` | Prompts, requests, saved connections, model replies and checks, and on-device takes |
| `src/audio/` | The engine's worklets, playback queue and export |
| `src/studio/` | The app: session state, playback, capture, history and the main view |
| `src/editor/` | Hands-on note, mixer and tempo editing |
| `src/keyboard/` | The playable keyboard and its recorder |
| `src/dialogs/`, `ui/`, `art/`, `styles/` | Panels, shared controls and motion, the ribbon, and the stylesheet |
| `server/` | The provider API, as a hosted worker (`worker.ts`) and inside the dev server (`dev.ts`) |
| `engine/` | The Rust synthesizer and effects |
| `src-tauri/` | The experimental macOS shell |
| `scripts/`, `tests/` | Accuracy checks, and the Node tests. Rust tests sit beside the engine code. |

## From voice to loop

1. `studio/capture.ts` opens the mic. `listen/phrase.ts` decides where a phrase starts and ends, and `listen/live.ts` draws notes as they are sung.
2. `listen/listen.ts` measures the finished phrase in a worker: attacks (`attacks.ts`), pitch (`pitch.ts`) and held notes (`notes.ts`). `pulse.ts` suggests a tempo.
3. With an audio model, the server sends it the recording, the measurements and the score, and it picks the notes, beat and instrument. Without one, `model/ear.ts` does that in the browser, and `listen/drums.ts` names the mouth drums. Both answer in the same format.
4. `model/performance.ts` reads the reply. `model/shape.ts` validates a composed loop, `score/part.ts` places it in the arrangement and `score/patch.ts` validates edits.
5. `studio/studio.ts` records one undo step and plays the result. A reply that fails any check leaves the score as it was.

A model can return shorthand instead of full notes, such as only the pitches when the measured rhythm fits. `server/guide.ts` expands it into the same score format.

## The band

`band/harmony.ts` tries every key. For each half bar it scores how well each chord carries the notes sung over it, then finds the progression that fits best and moves well. `band/band.ts` writes each empty track from those chords and a groove in `patterns.ts` that suits the tempo. The same loop always gets the same band.

`band/entrance.ts` plans how it comes in. The finished score is committed at once, as one undo step, and the player gets a stand-in for the current pass with the new parts silent until their bar. The engine times the entrance, so it lands on the sample. Seeking, stopping or editing drops the stand-in and plays the score as written. `studio/band.ts` runs this and tells the ribbon when to open.

## The studio

`studio/studio.ts` connects the parts: `player.ts` (playback clock), `history.ts` (undo), `project.ts` (autosave), `importer.ts` (files), `capture.ts` (the mic and takes), `display.ts` (everything drawn each frame) and `shortcuts.ts`.

- **Editor.** `edit.ts` holds the edits as pure score functions. `gesture.ts` previews a drag live and records it as one undo step. `editor.ts` reads the pointer and moves the notes, with `camera.ts` for the view and `painter.ts` for the drawing. `stage.ts` opens it over the ribbon. `Mix.tsx` has the mixer and tempo controls.
- **Keyboard.** `instrument.ts` gives computer keys, touch and MIDI one path from press to sound. Notes go to a second copy of the engine in `audio/live-worklet.js`, so playing never changes playback or exports. `recorder.ts` lays them into the loop.
- **Motion.** `ui/motion.ts` and `dialogs/Modal.tsx` handle layout and dialog transitions. The WebGL ribbon and its Canvas fallback share geometry in `art/weave.ts`. `art/lights.ts` lights the notes of the overview as they sound. All three draw to canvases in one shared frame, so playback never restyles the page. `arrive` in `ui/motion.ts` plays the entrance once the fonts are ready.

## The engine

`engine/` renders 64 preallocated voices in an AudioWorklet and allocates nothing while it plays. Playback and export run the same code.

- `voice.rs` has the life of a note. `tones.rs` has the pitched instruments and `kit.rs` the seven drums, built from `oscillator.rs`, `filter.rs` and `noise.rs`.
- `master.rs` mixes the whole loop: room for the kick, compression, tape and the limiter. `src/score/finish.ts` has the settings of each finish and the effects it lends each track.
- `stereo.rs` splits every sound into a shared center and a difference between the ears, so the loop holds up on one speaker.
- `effects.rs` has each track's twelve effects. A track with none on skips them.
- `space.rs` has the early reflections every loop gets, and the reverb hall each track can send to.
- `src/audio/schedule.ts` sends only the changed tracks to the audio thread, and merges updates that arrive faster than it can take them.

## Adding things

**A score tool.** Write a pure function from score and command to score, with its parsing and validation beside it. Register it in `src/score/tools.ts` with its model instructions and schema. Typed and spoken requests share that registry. Return a new score that shares its unchanged tracks. Test single commands, ordered edits, a failed step and both input routes. Never run code from a model.

**A finish.** Add an entry to `src/score/finish.ts`. The picker, the model instructions and the schema follow from it. Compare it with the others at a matched loudness.

**A MIDI operation.** Add its arguments and implementation to `src/score/transform.ts`. The instructions and schema follow from that entry.

**An audio effect.** Keep the list in `src/score/effects.ts` in the same order as the Rust lane arguments. Test bypass, state reset, sample rates, block sizes and the rendering budget.
