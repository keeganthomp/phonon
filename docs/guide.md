# Guide

[Talk](#talk) · [Bring in the band](#bring-in-the-band) · [Review a take](#review-a-take) · [Play it yourself](#play-it-yourself) · [Edit by hand](#edit-by-hand) · [Ask for an edit](#ask-for-an-edit) · [Files](#files) · [Shortcuts](#shortcuts) · [Check and compare models](#check-and-compare-models)

A project is one loop of up to eight bars in 4/4, with five tracks: Keys, Pads, Bass, Drums and Synth. Each track holds up to 128 notes. The browser saves your latest project as you work.

**Play example** opens Glint, a four-bar loop that uses every track. **Close example** brings your empty project back. If you edit the example, it becomes your project.

## Talk

1. Press **Talk** and hum, sing or beatbox, one voice at a time. Your notes appear as you make them. This is a rough preview.
2. Pause, or press **Send now**. The take becomes a loop on one track, already mixed. An earlier part on that track is replaced.
3. Keep going. When you see **Ready for next take**, you can record the next part while the last one is still being worked out. They are added in order.
4. Press **Stop** to close the mic. Takes already submitted still finish.

**Where parts land.** The first take sets the tempo. Later takes follow it. If you sing over a playing loop, your part lands where you came in, to the nearest sixteenth. Otherwise it starts at bar one. A short part repeats to fill a longer loop.

**Choosing the track.** Leave **Auto** on, or tap a track under the mic to pin it.

**Without an audio model**, Phonon measures the take in your browser and writes the loop itself. A hum goes to the first free track of Keys, Synth and Pads, or to Bass if it is low. Mouth drums become kick, snare and hat. It still [mixes some snares and hats up](benchmark.md#beatboxing-without-a-model). It doesn't understand words.

**With an audio model**, the model hears the whole recording. It can fix shaky pitch and timing, fill in missed notes, choose the sound and follow spoken directions such as “make that a pluck”. The first time you press Talk, Phonon says who receives each phrase. The first take in an empty project can also get one quiet backing part. Say “just the melody” to leave it out.

**Long rests.** A pause ends a phrase, so record music with long silences from the menu beside Talk. That records until you press Stop. The same menu imports an audio file, up to its first 52 seconds.

## Bring in the band

Once your loop has a part, press **Bring in the band** in its empty tracks, or **B**. Phonon works out the key and chords of your tune and writes the missing parts: chords, bass, drums and a synth line that stays out of the tune's way. A drum fill leads in, and the band enters on the next bar without stopping the loop. This closes the mic.

- It runs in your browser, with or without a model.
- Your own parts keep every note. A loop of one or two bars repeats to fill four, so the chords have room to move.
- **Try another band** keeps your parts and changes the groove, and sometimes the chords.
- One Undo takes the band away again. Every part it adds is an ordinary track to edit, mute or replace.

The chord names above the loop come from the notes, so they follow your edits.

## Review a take

**Review take** plays your recording next to the result.

- **Try again** repeats the take. You can pick another track first or, with an audio model, write a correction.
- **Retry closer to my take** follows your notes literally. **Shape it into a loop** switches back.
- **Hear previous** and **Use previous** go back to the result before a retry.
- **Forget recording** deletes the recording.

Every retry starts from your original recording and the score as it was before the take. The recording is kept only in this tab. It is cleared by a new take, an unrelated edit, switching models outside Review, hiding the tab or a reload. **Cancel take** drops a result that is still on its way.

**Time to first sound** estimates the wait from your last sung note to the first sound of the result. After five takes with the same model, it adds the median and 95th percentile. It can't measure delays in your microphone or speakers.

## Play it yourself

Press **K** or the piano button beside Talk.

- **Play** with the computer keys, touch or a MIDI keyboard. **Connect MIDI** appears in browsers that support Web MIDI. Velocity and the sustain pedal work.
- **Record** adds what you play to the loop as it turns. In an empty project, start whenever you like. The bar you come in on becomes bar one, and the loop fits what you played.
- **Snap** moves each note to the nearest sixteenth and keeps its length. **Click** counts the beat while you record. It starts on when the loop has no drums.
- One Undo removes the whole recording.

## Edit by hand

Tap a track name, or a spot in its lane, to open its notes.

| To | Do this |
| --- | --- |
| Move a note | Drag it |
| Change its length | Drag its right end |
| Add a note | Tap an empty spot |
| Delete a note | Double-tap it, or select it and press Delete |
| Add or remove a drum hit | Tap |
| Scroll and zoom | Drag an empty spot. Pinch or Ctrl-scroll to zoom. |

Notes move in whole sixteenths and keep their own offset from the grid, so a loose performance stays loose. Each drag is one Undo.

**Mix.** The speaker beside a track mutes it. Drag a track name to set its volume, or use the slider above its open notes. Drag the BPM to change the tempo, or tap it to type one. Drag the bar numbers to move the playhead.

## Ask for an edit

Press **Connect a model**, paste a Gemini or OpenAI key and press **Connect**. Phonon picks a model for you. Press its name to choose another. Then type a request or say it in Talk with Auto on. Speaking needs an audio model.

For example:

- “Start a house beat”
- “Lower the third note a semitone”
- “Move every snare a little later”
- “Make that a pluck”
- “Keep bars two and three, humanize the keys by 8 ms and add a little chorus to them”

The suggestions under the prompt work with one tap. Without a model, they stick to edits Phonon can make itself, such as **Start a house beat** or **Double the loop**.

**Tools** has more examples under Arrange, MIDI and Effects. Each tap adds to your draft. Send it when it's ready.

One request can chain up to six region, note, MIDI and effect edits. They run in order, and one Undo reverses them all. If one fails, nothing changes. **Cancel edit** or Escape drops a request and puts your text back.

**Finish.** The names above the ribbon mix the whole loop. Tap one while it plays:

| Finish | Sound |
| --- | --- |
| Studio | Polished and balanced. Every loop starts here. |
| Dream | Long halls and soft echoes |
| Tape | Warm, worn and close |
| Club | Loud and deep, and the other parts dip under each kick |
| Raw | The instruments alone |

A finish keeps your notes, levels and effects, and one Undo takes it back. With a model you can also ask, as in “make it dreamy”.

Each track also has twelve effects of its own, on top of the finish: high-pass, bass boost, air boost, drive, compression, bitcrusher, chorus, flanger, tremolo, delay, reverb and low-pass.

## Files

**Export** saves:

- a `.phonon` project, with your mix and effects
- a MIDI file, with one track for each part
- a WAV of one loop, in 48 kHz stereo

Tap the project name to rename it, start a new one, or open a `.phonon` or MIDI file. MIDI files can be format 0 or 1, up to eight bars of 4/4 at one tempo. The [MIDI and mixing notes](logic-parity.md#practical-limits) list the other limits.

Files never need a model.

## Shortcuts

| Key | Action |
| --- | --- |
| Space | Play or pause. While recording, stop. |
| K | Open the keyboard |
| B | Bring in the band, or try another |
| / | Type a request |
| ⌘K or Ctrl+K | Choose a model |
| ⌘Z or Ctrl+Z | Undo. Add Shift to redo. |
| Escape | Close, or cancel what's running |

With a track's notes open:

| Key | Action |
| --- | --- |
| Arrows | Move the selected note |
| Shift+↑ or ↓ | Move it an octave |
| Shift+← or → | Change its length |
| Alt+← or → | Select the note before or after it |
| Delete | Remove it |

In the keyboard:

| Key | Action |
| --- | --- |
| A to ' | Play notes. W, E, T, Y, U, O and P are the black keys. |
| A to J | Play drums |
| Z and X | Octave down and up |
| R | Record, or finish |
| Space | Play or pause. While recording, finish. |

Letter positions follow a US keyboard.

## Check and compare models

Once a model is connected, **Quick start → Check model** tries it without touching your project or mic. Once your project has notes, find Quick start inside **Tools**. **Test edit** asks for a tempo change and checks that nothing else moved. With an audio model, the other tests send a two-second hum, melody or beat, and count the notes that come back within 80 ms of where they should be.

**Review take → Compare models** plays one take through each audio model on the providers you've connected. **Run** sends the recording, **Hear** replays the result and **Use** keeps it. Your selected model doesn't change.

Each test and each run is a separate request, and the provider may charge for it.
