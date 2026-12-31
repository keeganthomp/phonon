# Accuracy

Three commands measure how well Phonon hears. `npm run accuracy` needs [no recordings](#synthetic-check). `npm run benchmark` uses real singing, and `npm run beatbox` uses [real beatboxing](#beatboxing-without-a-model).

## Singing benchmark

Download [Vocadito](https://zenodo.org/records/5578807) and extract it outside the repository. Point the script at the folder that contains `Audio` and `Annotations`. This runs offline, even if provider keys are set.

```sh
npm run benchmark -- /path/to/vocadito
```

The runner takes the first eight seconds of files `vocadito_1.wav` through `vocadito_40.wav` in numeric order. This fits eight bars at Phonon’s maximum tempo. It expects the original mono 44.1 kHz PCM16 files and both sets of note CSVs under `Annotations/Notes`. Use `--limit N` for the first N clips.

## Compare selected models

**This sends audio to providers and can incur charges.** Only use recordings you have permission to share. Supply `OPENAI_API_KEY` or `GEMINI_API_KEY` through the environment. Keep keys and recordings out of Git and shell history. Select each model explicitly. A remote run requires `--send` and a limit from 1 to 40.

```sh
npm run benchmark -- /path/to/vocadito --send --limit 2 \
  --model gpt-6.3-astra --model gpt-audio-1.5 --model gemini-3.5-flash-lite
```

This example runs six sequential interpretations. You can also select `--model gemini-helium`. Each selected provider receives the same eight-second WAV, measurements, empty project and Auto instructions for each clip. The script uses Phonon’s provider adapters and score validation. Human annotations stay local. The adapter may resend once if a provider rejects its JSON format setting before generation. Provider errors stop the run. The script writes aggregate JSON to stdout and saves no files.

## Read the results

- `absolute` compares local measurements against the recording clock. `aligned` shifts the first onset of each sequence to zero so a loop can omit leading silence. Compare models with `aligned.local`. There is no tempo fitting or transposition.
- `A1` and `A2` are independent human annotations. Each event matches at most once within ±50 ms. `onsetF1` checks timing. `noteF1` also requires the same nearest MIDI pitch. Both pool counts across clips and use twice the matches divided by expected plus predicted events. `extra` and `missed` use the stricter match.
- Only the validated lead is scored. `leads` counts chosen instruments. Drum hits can match attacks only. Empty or rejected musical results contribute zero matches and count toward `empty`.
- `annotators` scores A2 against A1 the same way, on the recording clock. Trained musicians only agree on about 71% of these notes, so a score near that is close to the ceiling for this data.
- `p50Ms` and `p95Ms` measure local analysis or the model request through score interpretation. Audio encoding, playback and device latency are excluded.

Record the revision, clip limit and model IDs alongside comparisons. A strict transcription score can penalize deliberate rhythm repairs. This corpus covers solo singing. Mix quality, first audible sound, actual cost and listener preference need separate checks.

## Local regression check

Absolute timing on all 40 excerpts, comparing the detector at `468b958` with the note decoder that replaced its pitch-change thresholds. Both runs used the same script and WAVs.

| Reference |         Note F1 |        Onset F1 |     Extra |    Missed |
| --------- | --------------: | --------------: | --------: | --------: |
| A1        | 70.21% → 70.81% | 81.53% → 83.47% | 218 → 185 | 303 → 313 |
| A2        | 66.05% → 70.03% | 78.34% → 82.53% | 300 → 240 | 247 → 230 |

The earlier detector was tuned on these excerpts, so they flatter it. The complete recordings are a fairer test. The decoder was tuned on the 22 recordings by odd-numbered singers, then frozen and scored once on the 18 by even-numbered singers.

| Complete recordings |     Note F1, A1 |     Note F1, A2 | A2 against A1 |
| ------------------- | --------------: | --------------: | ------------: |
| Tuning singers      | 70.35% → 73.92% | 67.22% → 72.34% |        74.54% |
| Held-out singers    | 68.79% → 72.24% | 62.99% → 66.37% |        67.41% |

Resampling the 14 held-out singers puts the average gain between 1.4 and 4.9 points. On their recordings, notes that neither annotator marked fell from 19.4% to 13.6%, and the detector found 87.3% of the notes both annotators agree on, up from 84.9%. These figures measure local detection, not model quality.

## Talk boundaries

Replaying the 40 complete recordings in 20 ms blocks at 44.1 kHz through the old and new Talk gates produced the same 57 phrases, sample for sample. The simulation used a fresh gate per recording, 96 BPM, the empty project's eight-bar limit at 40 BPM, and one second of silence after the last sample. Three phrases closed 100 ms earlier. The remaining 54 closed at the same time. This check covers segmentation only. Provider delays and device buffering are excluded.

## Synthetic check

`npm run accuracy` generates takes with known answers and scores the local hints that Phonon sends with a recording. It needs no recordings, keys or network, and `npm test` holds the scores in place.

| Check                                                 | At `8543b5f` |       Now |
| ----------------------------------------------------- | -----------: | --------: |
| Quarter notes, 66–168 BPM, read at an unrelated tempo |    18 of 156 |  0 of 156 |
| Same takes read at the exact tempo                    |    79 of 156 | 93 of 156 |
| Drift reading, notes right, in tune                   |         100% |      100% |
| Drift reading, notes right, 30 cents sharp            |        87.5% |     96.7% |
| Drift reading, notes right, random 25 cent wobble     |        96.0% |     96.0% |
| Drift reading, notes right, sliding a semitone flat   |        50.6% |      100% |
| Entrances over a loop placed on the right beat        |       2 of 8 |    8 of 8 |

The remaining tempo misses are half or double time, which keep the rhythm intact. The entrance check feeds in the playhead position directly. These are simple generated voices and say nothing about model quality or device latency.

### Drift on real singing

The model always gets the nearest key of each tone. When a take fits a moving tuning clearly better, it also gets a drift-corrected reading to choose from. Real singing doesn't support using that reading on its own. Over the 40 Vocadito excerpts, measured with the detector at `468b958`, it changed 14 takes:

| Reading         | Note F1, A1 | Note F1, A2 | Notes in the best-fitting major scale |
| --------------- | ----------: | ----------: | ------------------------------------: |
| Nearest key     |      70.21% |      66.05% |                                 80.3% |
| Drift-corrected |      60.49% |      57.36% |                                 81.2% |

Note F1 favors the nearest key by design, because its reference rounds the annotated frequency the same way. The scale fit rose on 7 takes and fell on 2, which is too few to settle it. Neither measure knows which notes the singer intended.

## Beatboxing without a model

When no audio model is connected, `src/listen/drums.ts` names each mouth drum on the device. It weighs the level of 16 bands at six moments around each attack, how the hit differs from the rest of the take, and the hits on either side. It can also decide that an attack is only the tail of the sound before it, such as the vowel in “ka”, and leave it out.

The weights are fitted to the [Amateur Vocal Percussion dataset](https://zenodo.org/records/5036529) (CC BY 4.0): 28 people with little or no beatboxing experience, all recorded on a laptop mic. Each beat is also heard through a thin mic, a dull mic and a noisy room. Download and extract the dataset outside the repository, then:

```sh
npm run beatbox -- /path/to/AVP_Dataset
npm run beatbox -- /path/to/AVP_Dataset --fit
```

The first command scores the current weights. They have heard all 28 people, so that only guards against regressions. `--fit` splits the people into seven groups, scores each with weights fitted to the other six, then writes weights fitted to everyone. It takes about two minutes.

This compares the detector with the one before it. Both were fitted to the 14 odd-numbered people and scored on beats by the other 14. **Named** is the share of sounds that got the right name. **In the loop** is an F1 score that also counts extra drums as mistakes.

| Beats by 14 other people |     Named | In the loop |
| ------------------------ | --------: | ----------: |
| Set sounds               | 73% → 87% |   58% → 87% |
| Their own sounds         | 71% → 76% |   65% → 76% |
| All beats                | 72% → 81% |   61% → 81% |

All 14 improved. Resampling them puts the average gain in the loop between 14 and 27 points. With `--fit`, the same score over all 28 is 90% for set sounds and 72% for their own.

These people also helped choose the design, so expect a little less from new voices. Other real mics are untested. Most of the remaining mistakes are snares and hats that people make with nearly the same sound. A connected model hears the recording itself and can use the rhythm to decide.

In Auto, the device takes 11% of six-second beatbox clips for a tune, and none of 79 clips from the 40 Vocadito singing recordings for a beat. Pin **Drums** to rule that out.
