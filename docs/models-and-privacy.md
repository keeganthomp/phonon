# Models and privacy

Phonon works without a model. Connecting one lets you ask for changes in words, and an audio model also listens to your takes. You bring your own API key, and the provider bills you.

| Provider | Typed requests | Recordings |
| --- | --- | --- |
| Gemini | Yes | Every Gemini model in the list |
| OpenAI | Yes | GPT-Audio 1.5 and GPT-6.3 Astra |
| Custom, with an OpenAI-compatible URL | Yes | No |

## What gets sent

- **No model connected:** nothing. Your browser turns takes into loops itself. It does the same when the selected model only reads text.
- **A typed request:** your text and the score.
- **A take, with an audio model:** the recording as 16 kHz mono WAV, its measured timing, pitch and strength, and the score. Talk sends each phrase when you pause. Imported audio goes the same way.
- **A retry in Review:** the same recording, with the score from before the take. A written correction also sends the last result.

Gemini and OpenAI requests go through Phonon's own server, which passes them to the provider and stores nothing. With `npm run dev`, that server runs on your computer. Custom endpoints are called straight from the browser, so only use one you trust, with a temporary key. Canceling can't recall what was already sent.

MIDI and project files are read in the browser. If you later ask a model for an edit, the score goes with it.

## What gets kept

| What | Where | Until |
| --- | --- | --- |
| Your latest score and its title | Browser storage | You replace it or clear site data |
| Your last recording | Memory in this tab | See [Review a take](guide.md#review-a-take) |
| Your Gemini or OpenAI connection | Browser storage, as a ticket only the server can decrypt | Eight hours, or **Disconnect** |
| A custom endpoint | Browser storage, only if it has no key | You forget it |

Your API key is never written to browser storage or project files. While a connection lasts, anyone using the same browser profile and signed in to the same studio can use it. Restarting the dev server ends its connections. When a connection ends, your last take stays in Review and you can retry it without a model.

## When a provider fails

A failed request leaves your project as it was. Your text returns to the input, and a failed take stays in Review for a retry. If a take fails, a second phrase waiting behind it is not sent, so it can't change the wrong part.

- **Gemini is busy or rate limited.** Phonon retries up to twice with the same model, and waits as long as Gemini asks if that is three seconds or less. If it still fails, or the model is out of quota, and your key also offers Gemini 3.5 Flash-Lite, a button lets you resend the take with it. Nothing switches by itself.
- **A usage limit (429).** Retrying won't help with billing, daily or zero-quota limits. Check your [Gemini limits](https://aistudio.google.com/rate-limit) or your OpenAI billing page. The model list shows the last limit each model hit.
- **A rejected JSON setting.** If a provider turns down the reply format before generating anything, Phonon resends once without it.

Every reply passes the same score checks before it plays.

## Hosting it

`npm run site` writes the app and its server to `build/worker/index.js`, a worker with a standard `fetch` handler.

1. Set `PHONON_SESSION_SECRET` on the server to 32 random bytes in base64, for example from `openssl rand -base64 32`. Never put it in source or in client build variables.
2. Put the worker behind a gateway that signs users in. The gateway must remove any `oai-authenticated-user-id` header a client sends, then set it to a stable ID for that user. Tickets are tied to it.

Don't expose the worker directly. It trusts that header.

`npm run build` makes a single HTML file with no server. Talk still works there, but the only models it can use are custom endpoints.
