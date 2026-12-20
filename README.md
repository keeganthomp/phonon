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

1. Tap **Start a house beat** or send a prompt. Selecting a model sends your pending idea and the first music plays automatically. To connect without sending anything, use **Choose model** or **⌘K / Ctrl+K**. Choose Gemini or OpenAI, enter your own key, then select **Find models**. **Audio** models accept sound and text. **Text** models accept prompts only.
2. Press **Talk**, check the destination, then start the mic. Without an audio model, Talk opens the compatible model list first. Use **Auto** for speech and music, or select Keys, Pads, Bass, Drums or Synth to constrain the take. Pause between ideas or tap **Send now** to submit a phrase and keep listening. The arrow beside Talk opens manual recording and audio import, including automatic instrument selection for files.
3. The model estimates tempo, subdivision, swing and intended pitches from the audio, measurements and existing score. The first performance can set tempo and loop length. A one-bar phrase plays again at the next downbeat. Later performances fit the project tempo. A performance replaces its target part from bar one, retaining measured accents. A lane holds up to 128 events, including chords and simultaneous drum hits. For a repeating loop the model can return a single pattern and its repeat interval. Pitch measurement assumes one voice at a time.
4. **Stop** closes the mic and lets submitted takes finish. **Review take** lets you compare the recording with the isolated result before it repeats. Pick a target, type a correction or choose **Change model**. Nothing is sent to a new model until you press **Try again**. Undo returns to the previous version. A separate **Cancel take** button discards a pending result after the mic closes.
5. New takes start dry. For a separate edit, try “Add a little reverb to keys” or “Remove the delay from drums”. Reverb, delay and low-pass filtering apply per track. A fresh take resets that track’s effects. Older projects keep notes, levels and tempo but open without the old global delay and tone filter.
6. Press **/** to type a prompt. All prompts and shortcuts use the selected model. Playback, timeline navigation, undo, redo, project files and WAV export work independently of a provider. Use **Export** for a .phonon project or one loop of 48 kHz mono audio.

**Keep a tune, change the sound.** Hum a melody, pause, then say “make that a pluck”. Phonon supplies the last unambiguous track to your model for follow-ups. The model can transfer an entire pitched part to an empty lane without changing its notes, timing or accents. Synth has three dry sounds, Lead, Pluck and Brass. Older sessions open with an empty fifth lane.

**Fix one thing.** Try “lower the third note a semitone”, “hold the last note twice as long” or “move every snare a little later”. The model can adjust specific events without rewriting the track. Correcting a take in Review updates each repetition of the performed phrase. Ordinary prompts address the full timeline.

**Quick start → Check model** sends a two-second test melody or drum pattern through the selected audio model in Auto mode. Each button makes a separate request. Only the synthetic clip, its measurements and a blank score are sent. The result compares the instrument, pitch or drum sound and attack time within 80 ms, and shows the loop length, tempo and round-trip time. Use **Review take** to compare a real recording with the music you got back. Provider charges may apply.

## Data and credentials

- The selected model receives your prompt and score. Talk sends each finished phrase as a 16 kHz mono WAV with timing, pitch, strength and the score. Recording and import use the same path. There is room for one queued phrase during a request. If a take fails, Talk stops and discards the unsent follow-up so it cannot edit the wrong part. Canceling cannot recall audio already sent. Provider policies and charges apply.
- Audio input requires Gemini or GPT-6.3 Astra on the hosted studio or development server. A custom OpenAI-compatible endpoint receives text directly from the browser. Only enter a temporary key for an endpoint you trust.
- The most recent take stays in tab memory for review. Forget it from the review panel. A new take, another score edit, switching models outside Review, hiding the tab or reloading clears it. A retry sends the clip and pre-take score to the selected provider. Adding a correction also sends your feedback and the previous interpretation when available.
- The browser saves the latest score and title. Audio and keys stay out of project files. Built-in providers use a same-origin server and an encrypted session handle bound to the user and provider. The tab keeps it in memory until reload or disconnect. Handles expire after eight hours.
- The development API accepts only same-origin loopback requests. A hosted worker needs a trusted gateway to authenticate users, strip any client-supplied `oai-authenticated-user-id` header and supply a stable identity. Do not expose the worker directly. Set `PHONON_SESSION_SECRET` server-side to 32 random bytes encoded as base64. Never put secrets in source or client build variables.

### If Gemini is busy

Phonon retries explicit capacity errors and short rate limits up to twice on the same model, with backoff, jitter and one client deadline. It respects the provider’s wait time. Authentication, billing and daily quota errors stop immediately. Prompts return to the input on failure. Use **Retry take** for audio before switching tabs. Provider responses never trigger an automatic model switch.

## Implementation

- `src/listen.ts` measures the signal in a worker. `src/performance.ts` applies model-selected timing and pitches. `src/patch.ts` validates score and effect commands before playback. Gemini receives a response schema scoped to the selected target and measured event counts. If Gemini rejects the schema before generation, the studio retries once in JSON mode on the same model within the same deadline. All replies pass local validation before playback. A failed edit leaves the score intact.
- `engine/` renders 64 preallocated voices in a WebAssembly AudioWorklet. Keys, pads, bass, synth and seven drum voices respond to velocity. Playback and export share the same loop length, instruments and track processors. `src/schedule.ts` coalesces updates. Three.js and the Canvas fallback share geometry in `src/art.ts`.

| Command | Result |
| --- | --- |
| `npm test` | WASM build, Node and Rust tests with simulated provider calls |
| `npm run check` | Formatting, tests, TypeScript and hosted build |
| `npm run build` | Standalone HTML for custom text endpoints and existing projects |
| `npm run site` | Combined studio and server in `build/worker/index.js` |
| `npm run desktop` | Experimental macOS Tauri development shell |

[MIT](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.txt)
