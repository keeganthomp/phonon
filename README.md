# phonon

Hum a melody, beatbox a rhythm, play the keys or ask for an edit. Phonon turns it into a loop of one to eight bars, played by a Rust synthesizer in your browser.

## Run it locally

You need macOS or Linux (on Windows, use WSL) with:

- [Node.js](https://nodejs.org) 24 or later
- [Rust](https://rustup.rs) stable, installed with rustup

```sh
git clone https://github.com/keeganthomp/phonon.git
cd phonon
rustup target add wasm32-unknown-unknown
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173). There is no `.env` file to fill in and no database to set up.

### Make a sound

1. Press **Play example** to hear a finished four-bar loop, or **K** to play the keyboard yourself.
2. Press **Talk**, allow the microphone and hum. Pause, and your take becomes a loop. Wear headphones to keep playback out of the mic.

None of that needs a key. To ask for changes in words, press **Connect a model** and paste a [Gemini](https://aistudio.google.com/apikey) or [OpenAI](https://platform.openai.com/api-keys) key. The provider may charge you.

The [guide](docs/guide.md) covers everything else.

### If something goes wrong

| Message                                       | Fix                                                                                                                                                  |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| ``can't find crate for `std` ``               | Run `rustup target add wasm32-unknown-unknown`. If Rust came from Homebrew or a system package, install it with [rustup](https://rustup.rs) instead. |
| `Port 5173 is already in use`                 | Stop the other process. Phonon only runs on 5173.                                                                                                    |
| `Mic unavailable`                             | Allow the microphone for `localhost` in the browser's site settings.                                                                                 |
| `Open the private studio to use cloud models` | Use `localhost:5173` on the computer running Phonon. The dev server refuses model requests from any other address or device.                         |

## Commands

| Command                         | What it does                                                                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                   | Builds the engine and starts the app. Changes in `src/` reload. After a change in `engine/`, run `npm run engine` and reload. |
| `npm run check`                 | Everything CI checks except the dependency audit: formatting, tests, types and the hosted build                               |
| `npm test`                      | Builds the engine, then runs the Node and Rust tests. Provider calls are simulated, so no key is needed.                      |
| `npm run types`                 | Type checks the app, the server and the scripts                                                                               |
| `npm run build`                 | Builds the app without a server as one file, `dist/index.html`                                                                |
| `npm run site`                  | Builds the app and its server as one worker, `build/worker/index.js`                                                          |
| `npm run accuracy`              | Scores note detection on [generated takes](docs/benchmark.md#synthetic-check)                                                 |
| `npm run benchmark -- <folder>` | Scores note detection on [real singing](docs/benchmark.md)                                                                    |
| `npm run beatbox -- <folder>`   | Scores drum names on [real beatboxing](docs/benchmark.md#beatboxing-without-a-model)                                          |
| `npm run desktop`               | Opens an experimental macOS app. It also needs Xcode's command line tools.                                                    |

To format your changes, run `npx prettier --write src server tests scripts` and `cargo fmt --manifest-path engine/Cargo.toml`.

## Docs

- [Guide](docs/guide.md): every feature and shortcut
- [Models and privacy](docs/models-and-privacy.md): what is sent where, keys, provider errors and hosting
- [Architecture](docs/architecture.md): how the code fits together and where to add things
- [Accuracy](docs/benchmark.md): how well Phonon hears notes, and how to measure it
- [MIDI and mixing](docs/logic-parity.md): limits, a comparison with Logic and the backlog

[MIT](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.txt)
