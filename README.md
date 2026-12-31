# phonon

A model-driven music studio with one to eight bars per loop. Hum a melody, beatbox a rhythm or ask for an edit. Your model interprets each idea. A Rust synthesizer plays the resulting score in the browser.

## Run

Use Node.js 24+, npm and stable Rust with rustup on macOS or Linux.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173). Use headphones to keep playback out of the mic.

## Make music

Try **Play example** in an empty studio to hear Glint, a four-bar project with all five instruments. No model or microphone is needed. **Close example** restores the empty project. Editing the example makes it your current project.

1. Tap **Talk**. Choose Gemini or OpenAI, enter your own API key, then select **Find models**. Pick an audio model and confirm who receives each phrase. Gemini 3.5 Flash-Lite appears first when your project offers it. The next tap starts the mic directly for that connection.
2. Hum, sing, beatbox or speak, then pause. Your notes and hits appear as you make them. This is a quick preview. The model works from the full recording. **Send now** skips the wait. Leave **Auto** on or tap an instrument to pin it. When you see **Ready for next take**, you can choose another instrument and record while the model finishes the first part. Phonon applies the two in order. For long rests, use manual recording from the arrow beside Talk. That menu also has audio import and Talk settings.
3. The model hears the whole phrase and writes a loop. When the lead follows your attacks one for one, the model can reuse how hard you sang or tapped each note. It can also set individual accents. It can straighten shaky pitch, restore missed notes, merge a fragmented sustain and shape timing around the accents. In an empty session a pitched Auto take can include one quiet backing part. If the model adds several, Phonon keeps its designated lead alone. Say “just the melody” to ask for a solo. Later takes follow the project tempo and replace the selected part. If you sing over a playing loop, the part lands where you came in, to the nearest sixteenth. Otherwise it starts at bar one. Short parts repeat across longer arrangements. Each track holds up to 128 events. Pitch measurement assumes one voice at a time.
4. **Stop** closes the mic and lets submitted takes finish. **Review take** compares the recording with the isolated result. Use **Retry closer to my take** to ask the model to label the measured attacks directly. **Shape it into a loop** switches back. Both reuse the original audio and the score from before the take. If a retry fails, the last successful result stays selected. You can add a correction, choose an instrument or change models. Changing models in Review waits for a retry before sending anything. After a retry, **Hear previous** compares the last two results. **Use previous** switches back instantly without calling a model. Undo restores the previous project state. **Cancel take** discards a pending result after the mic closes.
5. New takes start with no effects on, in a small shared room. For a separate edit, try “Add a little reverb to keys” or “Remove the delay from drums”. Each track has its own high-pass, bass and air boosts, drive, compression, bitcrusher, chorus, flanger, tremolo, delay, reverb and low-pass. A fresh take resets that track’s effects. Older projects keep notes, levels and tempo but open without the old global delay and tone filter.
6. For text, tap **Start a house beat** or press **/** to type. Selecting a model sends a pending idea. **Cancel edit** or Escape discards a pending reply and returns typed text to the input. Requests already sent may still incur charges. Use **Choose model** or **⌘K / Ctrl+K** to connect first. All prompts and shortcuts use the selected model. Playback, timeline navigation, undo, redo, project files, MIDI and WAV export work independently of a provider. Use **Export** for a .phonon project, separate MIDI tracks in one .mid file or one loop of 48 kHz stereo audio.

**Play it yourself.** Tap the keyboard beside Talk or press **K**. Play with **A** to **'** on a computer keyboard, slide across the keys on a touchscreen, or tap **Connect MIDI** for a hardware keyboard with velocity and sustain pedal. MIDI needs a browser with Web MIDI. **Z** and **X** change octave. Each sound plays through its track’s own level and effects. Press **R** or **Record** to add what you play to the loop as it turns, and again to finish. In an empty project, start whenever you like: the bar you come in on becomes bar one, and the loop fits what you played. **Snap** moves each note to the nearest sixteenth and keeps its length. **Click** counts the beat while you record. One Undo removes the whole recording. No model is needed.

**Edit by hand.** Tap a track name, or a spot in its lane, to open its notes on the stage. Drag a note to move it, or drag its right end to change its length. Tap an empty spot to add one. Double-tap a note or press Delete to remove it. On drums, a tap adds or removes a hit. Notes move in whole sixteenths and keep their own offset from the grid, so a loose performance stays loose. Drag an empty spot to scroll, and pinch or Ctrl-scroll to zoom. Arrow keys move the selected note, Shift with left or right changes its length and Alt with left or right selects its neighbor. Edits play as you make them, and each drag is one Undo. No model is involved.

**Mix by hand.** The speaker beside a track mutes it. Drag a track name to set its volume, or use the slider above its notes. Drag the BPM to change tempo, or tap it to type one. Drag the bar numbers to move the playhead.

**Ask for an edit.** Select **Tools** above the stage, or beside a track’s volume while its notes are open. Pick an example under Arrange, MIDI or Effects. Each tap adds to the draft. Send it when ready, or speak the request in Talk with Auto selected. Try “Keep bars two and three, humanize the keys by 8 ms and add a little chorus to them.” The model can chain up to six region, note, MIDI and effect edits in one reply. Each step uses the result of the last. One Undo reverses the request. A failed step leaves the whole score alone.

**Bring in MIDI.** Tap the project name and choose **Open MIDI file**. Import opens a new score locally. Use format 0 or 1, up to 8 bars of 4/4 at one tempo. The instrument sounds are approximations. MIDI carries notes and timing. The project keeps effects, mute settings and levels. See the [Logic comparison, limits and backlog](docs/logic-parity.md).

**Keep a tune, change the sound.** Hum a melody, pause, then say “make that a pluck”. Phonon supplies the lead of your last take or the last unambiguous track to your model for follow-ups. The model can transfer an entire pitched part to an empty lane without changing its notes, timing or accents. Review stays available through playback commands and edits to the last take, including changes between the three dry synth sounds Lead, Pluck and Brass. Older sessions open with an empty fifth lane.

**Fix one thing.** Try “lower the third note a semitone”, “hold the last note twice as long” or “move every snare a little later”. A pitch or length edit can take effect while the note is sounding. If the changed notes have already ended, Phonon replays the loop. Correcting a take in Review updates each repetition of the performed phrase. Ordinary prompts address the full timeline.

**Quick start → Check model** (inside **Tools** when a part exists) tests the selected model without touching your project or mic. **Test edit** sends a four-note loop and asks for 100 BPM. It checks that all notes and settings survived. An audio model can also interpret a two-second synthetic swung hum, melody or beat in Auto. Each button sends a separate request. The check counts matching lead pitches or drum sounds within 80 ms of the expected attack. It shows instruments, tempo and round-trip time.

**Review take → Compare models** lets you audition the same take with connected audio models. A direct interpretation already on hand is reused. Tap **Run** beside a model to send it the recording, measurements and starting score without correction text. Tap **Hear** to replay its isolated result for free while the panel stays open. **Use** keeps that exact version without another request. It preserves the active model for future edits. **Use previous** restores the prior take. Use **Change model** in Review to connect another provider. Provider charges can apply to checks and comparisons.

**Time to first sound** in Review estimates the time from the last voiced Talk block to the first audible browser output. Expand it for the pause, analysis and queue, model round trip and playback. Opening rests count. Phonon skips imports, retries, manual takes and overdubs with audible backing. After five qualifying takes it shows median and p95 for the same model in the last 50 measurements in this tab. Hardware input delay and acoustic speaker timing require external measurement.

## Data and credentials

- The selected model receives your prompt and score. For tracks with exact whole-bar repeats, Phonon can send one cycle with its repeat interval and note count. Corrections keep the full score. Talk sends each finished phrase as a 16 kHz mono WAV with timing, pitch, strength and the score. Recording and audio import use the same path. Opening a MIDI file parses notes locally. Subsequent model requests include that score. There is room for one queued phrase during a request. If a take fails, Talk stops and discards the unsent follow-up so it cannot edit the wrong part. Canceling cannot recall audio already sent. Provider policies and charges apply.
- Audio input requires Gemini, GPT-Audio 1.5 or GPT-6.3 Astra on the hosted studio or development server. A custom OpenAI-compatible endpoint receives text directly from the browser. Only enter a temporary key for an endpoint you trust.
- The most recent take stays in tab memory for review. Forget it from the review panel. A new take, an unrelated score edit, switching models outside Review after a successful take, hiding the tab or reloading clears it. A retry sends the clip and pre-take score to the selected provider. Adding feedback sends it with the previous interpretation when available, except when switching between shaped and closer results.
- The browser saves the latest score and title. Audio and keys stay out of project files. Built-in providers use a same-origin server and an encrypted session handle bound to the user and provider. The tab keeps it in memory until reload or disconnect. Handles expire after eight hours.
- The development API accepts only same-origin loopback requests. A hosted worker needs a trusted gateway to authenticate users, strip any client-supplied `oai-authenticated-user-id` header and supply a stable identity. Do not expose the worker directly. Set `PHONON_SESSION_SECRET` server-side to 32 random bytes encoded as base64. Never put secrets in source or client build variables.

### If OpenAI rejects an edit

For Responses API models, Phonon requests JSON in the input message for both edits and recordings. If OpenAI explicitly rejects the JSON format setting before generation, Phonon can retry once without that setting on the same model and deadline. The same score validator checks both responses. Other rejections leave the project unchanged. Retry a restored draft with **Send** or a retained recording with **Retry take**. Reloading the tab clears the recording.

### If Gemini is busy

Phonon retries explicit capacity errors and short rate limits up to twice on the same model, with backoff, jitter and one client deadline. It respects the provider’s wait time. Authentication, billing and daily quota errors stop immediately. Prompts return to the input on failure. After a failed take, choosing another audio model opens Review with the same recording. **Retry take with Gemini 3.5 Flash-Lite** explicitly switches the session and resends the take using the same Gemini connection. It only appears after capacity or quota failures if that connection offers Flash-Lite. Nothing switches automatically.

The picker shows the last availability failure for each model on this connection. A successful request clears it. A busy service (503) and a usage limit (429) require different responses. Phonon shows a reset time only for an explicit daily limit. For other limits, see [the project’s rates in AI Studio](https://aistudio.google.com/rate-limit). Finish reviewing the take before leaving the tab.

## Implementation

| Folder in `src/` | What lives there |
| --- | --- |
| `score/` | The score, its limits and every pure edit: tools, MIDI, effects, parts |
| `listen/` | Measuring a recording, and following the voice live |
| `model/` | Prompts, requests, model replies and model checks |
| `audio/` | The engine's worklets, playback queue and export |
| `studio/` | The app: session state, playback, capture, history and the main view |
| `editor/` | Hands-on note, mixer and tempo editing |
| `keyboard/` | The playable keyboard and its recorder |
| `dialogs/`, `ui/`, `art/`, `styles/` | Panels, shared controls and motion, the ribbon, and the stylesheet |

- `src/studio/studio.ts` connects the parts: `player.ts` (playback clock), `history.ts` (undo), `project.ts` (autosave), `importer.ts` (files), `capture.ts` (the mic and takes), `display.ts` (everything drawn each frame) and `shortcuts.ts`.
- Add a score tool in `src/score/tools.ts`. Register a pure function from score and command to score, the model instructions and the schema. Text and Auto share this registry. Keep parsing and validation in the tool module. Return a new score with unchanged lanes shared. Test single commands, ordered edits, rollback and both input routes. Never run model-supplied code.
- For a MIDI operation, add its arguments and implementation in `src/score/transform.ts`. The registry generates the allowed operations for the populated lanes. For audio effects, keep the processor metadata in `src/score/effects.ts` in the same order as the Rust lane arguments. Cover bypass, state reset, sample rates, block sizes and the rendering budget.
- `src/listen/listen.ts` measures the signal in a worker, from attacks (`attacks.ts`), pitch (`pitch.ts`) and held notes (`notes.ts`). `src/listen/pulse.ts` suggests a pulse across rests, checks the spacing of swung pairs and accented triplets, and keeps longer takes within the eight-bar window. The model hears the full recording and chooses the notes, beat and instrument. When the rhythm fits, it can adopt the measured timing by returning just the lead pitches or drum IDs. For a connected melody, the model can ask to extend clipped syllables across short gaps while keeping the final release. For three distinct timbres, it can assign a kit sound to each group once. The server expands these choices into the same score format. A different rhythm, a spoken intro or a correction uses full notes or a targeted edit. `src/model/shape.ts` validates model-composed loops and keeps space for sustained endings. `src/model/performance.ts` reads the reply for a loop or a closer take, and `src/score/part.ts` installs it in the arrangement. `src/score/patch.ts` validates score and effect commands before playback. Gemini receives a response schema scoped to the selected target and interpretation mode. If Gemini rejects the schema before generation, the studio retries once in JSON mode on the same model within the same deadline. All replies pass local validation before playback. A failed edit leaves the score intact.
- `src/editor/edit.ts` holds hands-on edits as pure score functions. `src/editor/gesture.ts` previews a drag live and records it as one undo step. `src/editor/editor.ts` reads the pointer and moves the notes, with `camera.ts` for the view and `painter.ts` for the drawing. `src/editor/stage.ts` opens it over the ribbon, and `src/editor/Mix.tsx` has the mixer and tempo controls.
- `src/keyboard/instrument.ts` gives computer keys, touch and MIDI one path from press to sound. Notes go straight to a second copy of the engine in `src/audio/live-worklet.js`, so playing never changes playback or exports. `src/keyboard/recorder.ts` lays them into the loop.
- `engine/` renders 64 preallocated voices in a WebAssembly AudioWorklet. Keys, pads, bass, synth and seven drum voices respond to velocity. When levels settle on a dry mix, the engine bypasses the effect and gain smoothing calculations for the whole audio block. Playback and export share the same loop length, instruments and track processors. Voices write a shared center and a difference between the ears (`stereo.rs`), so bass and kick stay solid and the loop still holds up on one speaker. Short early reflections put every dry part in the same room, and each track’s reverb is its own stereo hall (`space.rs`). `src/audio/schedule.ts` coalesces updates. The WebGL ribbon and its Canvas fallback share geometry in `src/art/weave.ts`. `src/ui/motion.ts` and `src/dialogs/Modal.tsx` handle layout and dialog transitions.

| Command | Result |
| --- | --- |
| `npm test` | WASM build, Node and Rust tests with simulated provider calls |
| `npm run accuracy` | [Tempo, pitch and entrance check](docs/benchmark.md#synthetic-check) on generated takes with known answers |
| `npm run benchmark -- /path/to/vocadito` | [Singing benchmark](docs/benchmark.md) with two human annotations, offline by default |
| `npm run types` | TypeScript for the studio, then the server and scripts |
| `npm run check` | Formatting, tests, TypeScript and hosted build. Runs on every pull request |
| `npm run build` | Standalone HTML for custom text endpoints and existing projects |
| `npm run site` | Combined studio and server in `build/worker/index.js` |
| `npm run desktop` | Experimental macOS Tauri development shell |

[MIT](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.txt)
