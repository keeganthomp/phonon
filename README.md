# phonon

An eight-bar music studio you can play with your voice. Hum a melody, beatbox a rhythm, then edit the loop with a prompt. Playback runs locally. Choose Local to make music without an API key.

## Run locally

Use Node.js 24+, npm, and stable Rust with rustup on macOS or Linux.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173) in a modern desktop browser. Use headphones for microphone input.

## Make a loop

1. Press Space to hear the demo. Select the project name to start an empty session.
2. With Local selected, choose **Talk → Music only**. Hum or scat for keys, sing low for bass, or separate kick, snare and hi-hat sounds with your mouth. Pause between phrases. A performed phrase replaces the detected part from bar one. Undo restores the previous take.
3. Use **Auto** or choose a destination track. For longer rests, use the arrow beside Talk to record a take manually or import audio. Stop or Escape closes the mic.
4. Press `/` to focus the prompt. Try “112 bpm”, “mute pads”, “bass up an octave” or “play the melody on bells”. **Local** recognizes a small vocabulary. Select a model to send creative prompts, including shortcuts, to that model.
5. Export a `.phonon` project or one loop as a 48 kHz mono WAV. The browser saves the latest score locally. Undo history stays in memory.

## Models and privacy

Open the model picker beside the prompt or press **⌘K / Ctrl+K**. Choose OpenAI or Gemini, provide your own key, then select **Find models**. Pick a model to use it immediately. Switching preserves the draft and playback. Availability and costs depend on your provider account.

- **Local** runs in the browser. **Music only** keeps microphone audio on the device. Optional spoken commands use browser speech recognition, which may send audio to the browser's speech service. Select a model for freeform spoken edits.
- **OpenAI and Gemini** use the same-origin server. It checks the key with the chosen provider, then returns an encrypted session handle bound to the user and provider. The tab holds it in memory until disconnect or reload. Handles expire after eight hours. Model edits send the score and prompt. No provider key belongs in a project, URL or source file.
- **Custom** sends requests directly from the browser to a trusted OpenAI-compatible endpoint. Its optional key stays in tab memory. Use a local gateway or a limited, temporary key. The endpoint must accept browser requests.

## Talk with a model

Tap **Talk** and check the destination, then choose **Talk with Gemini** or the selected provider. Hum, beatbox, or simply describe the change you want in **Auto**. No wake word is required. Pause between ideas. Playback, undo and redo buttons still work locally.

- **Audio** sends each finished phrase as a mono 16 kHz WAV along with measured timing, pitch, strength and the score. Phonon uses this path for Gemini and GPT-6.3 Astra. **Notes** sends measurements and the score to the selected text model, including a browser transcript when enabled and available. Browser speech recognition may use an external service.
- Manual recording and audio import also use the selected model. Check the sharing notice before starting. Model requests may incur charges. Phonon saves score events, without recording audio in the project. Provider data policies apply.
- The model labels measured attacks and pitches, or returns a spoken edit. Phonon preserves the timing and accents of accepted events. A second phrase can queue while one is processing. Wait for playback when the queue is full. Cancel discards pending changes but cannot recall a clip already sent. A failed request leaves the score unchanged.

## Build and test

| Command | Result |
| --- | --- |
| `npm test` | Rebuild WASM and run Node and Rust tests, including simulated provider calls and audio stress tests |
| `npm run check` | Verify formatting, tests, TypeScript and the hosted build |
| `npm run build` | Standalone `dist/index.html` with Local and Custom options |
| `npm run site` | Combined UI and server in `build/worker/index.js` |
| `npm run desktop` | Experimental Tauri development shell on macOS with Xcode command line tools |

The local developer API accepts only same-origin loopback requests. The hosted worker requires a trusted gateway that authenticates users, strips any client-supplied `oai-authenticated-user-id` header and supplies its own stable identity. Do not expose the worker directly. Configure `PHONON_SESSION_SECRET` as a server-only secret containing 32 random bytes encoded as base64. Rotating it invalidates existing handles. Never put secrets in client build variables.

## Architecture

- `engine/` renders 64 preallocated synth voices in Rust. The WebAssembly instance runs in an AudioWorklet. `src/schedule.ts` sends only changed lanes and coalesces pending edits.
- `src/phrase.ts` tracks silence in audio samples. A worker runs pitch and percussion analysis in `src/listen.ts`. Each track supports 128 distinct event starts, including fractional steps and per-event velocity. Pitch detection assumes one voice at a time.
- `src/studio.ts` coordinates playback, capture and history. Three.js and the Canvas fallback share geometry in `src/art.ts`. Each color responds to its track's output level and rhythm.
- `server/providers.mjs` handles discovery and generation. `src/patch.ts` validates each edit before committing it to the score.

[MIT](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.txt)
