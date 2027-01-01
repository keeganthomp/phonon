# MIDI and mixing in Phonon

Phonon is a five-part, 4/4 loop studio. Its useful handoff to Logic is an editable performance and a reference bounce. Export a MIDI file to move the notes, a WAV to keep the sound, and a .phonon file to keep working on the mix.

## Where the tools stand

| Workflow | In Phonon | Next gap to close |
| --- | --- | --- |
| [Standard MIDI files](https://support.apple.com/en-tm/guide/logicpro/lgcpdf6a3851/mac) | Read format 0 and 1. Write format 1 at 960 ticks per quarter with tempo, meter, named tracks, program changes, note velocities and channel 10 drums. | Variable tempo and meter, controller lanes, overlapping same-key voices, performance expression. |
| [Timing and quantization](https://support.apple.com/en-in/guide/logicpro/lgcp47452db8/10.7/mac/11.0) | Straight, triplet and swung grids. Strength interpolates each attack. Chord tones move together. Shared slots protect flams. | Reversible per-region settings, quintuplets, quantize windows, independent end quantization. |
| [Groove templates](https://support.apple.com/en-jo/guide/logicpro/lgcp3fe6a76e/mac) | Transfer timing from the strongest attack in the matching grid slot of another part. Missing slots keep their timing. | Reusable templates, extracting feel from recorded audio, independent accent and timing weights. |
| [MIDI processing](https://support.apple.com/en-ph/guide/logicpro/lgcef1c11e8f/mac) | Render note changes into the score, including seeded humanization, gate, legato, scale fitting, interval harmony and four arpeggiator directions. Undo the entire request at once. | Live reorderable MIDI effects, per-note expression and editable chord voicings. |
| [Time edits](https://support.apple.com/en-za/guide/logicpro/lgcp21e2cb21/10.7/mac/11.0) | Cut with a gap, delete and close, trim, duplicate, overwrite by copying, insert silence. Operates on interpreted notes. | Source audio clips with slip, split, fades, crossfades, stretch and take comping. |
| [Mix and sound design](https://support.apple.com/guide/logicpro/effects-overview-lgcea77399b4/10.7/mac/11.0) | Five finishes for the whole mix, with ducking under the kick, over twelve amount controls per part in a fixed stereo chain. Echoes follow the tempo. Each instrument has its own width and position. Playback and WAV rendering use the same Rust code. | Pan and width controls, user routing, band controls, automation and external plug-ins. |

## Practical limits

- Use one tempo from 40 to 220 BPM and up to eight bars. Import accepts PPQ timing, up to 1 MiB, 64 tracks and 16,384 events. Each of the five instrument lanes holds 128 notes. The engine plays up to 64 voices.
- The seven kit voices map to GM percussion. The instrument programs are approximations. Combine parts targeting the same pitched lane before importing. MIDI exports include muted parts. Mixer levels and effects stay in the project.
- Import folds sustain (CC64) into note lengths. Other control changes, aftertouch and SysEx are ignored. Flatten pitch bends before importing. Gates shorter than one tenth of a sixteenth step are raised to that minimum. Export ends a gate at the next strike of the same key or the loop boundary, whichever comes first.
- Whole-loop edits round up to complete bars. A single-part trim brings that selection to beat one and leaves the other parts in place. A held note crossing a cut is split. Ripple deletion joins the surviving halves. Drum hits follow their start times. If an edit would leave a fragment below the gate minimum, the entire edit is rejected.
- Recorded takes add no effects of their own. The finish mixes them, and Raw leaves only short early reflections. High-pass, bass and air shelves, drive, compression, bitcrushing, chorus, flanging and tremolo feed a parallel ping-pong delay and stereo hall, followed by low-pass. The time buffers support rates through 96 kHz. Above that, the time-based taps shorten.

## Checks to repeat

1. Run `npm run check`. Check failed cases, maximum block time and deadline misses alongside p99. The 128-frame deadline at 48 kHz is 2.67 ms. A local Node worklet test measures rendering, excluding capture, playback hardware and model latency.
2. Use the same input through text and spoken Auto. Verify one ordered result, preservation of unrelated parts, one undo and no partial change on a bad final command. Provider tests simulate the upstream API. Check actual model quality separately with real performances.
3. Open a five-part format 1 export in Logic as a new project. Compare the tempo, downbeat, simultaneous chords, drum channel, last note-off and trailing silence with the source. Re-export the parts and compare starts to within one tick and velocity to within one MIDI unit. This manual check on a Mac is outstanding.
4. Compare dry and processed bounces at matched perceived levels. Check transients, isolated tails, re-enabling effects, and the loop seam. Test headphones, speakers and mobile hardware. A clean waveform alone cannot certify a good mix.

## Prioritized backlog

| Priority | Work | Acceptance check |
| --- | --- | --- |
| P0 | Voice interpretation benchmarks | Record consented humming, syllables, sung lyrics, rests and beatboxing. Score pitch, onset, instrument, extra notes, time to first sound, cost per accepted take and blind listening preference by model. Keep recordings and keys out of Git. |
| P0 | Reversible note and region edits | Apply any transform to a bar range or note subset. Compare original and processed playback at the same playhead position. Restore the exact source after save and reload. |
| P0 | Audio regions | Preserve source audio locally by opt-in. Split, trim, slip and crossfade without altering the source. Test edits at nonzero crossings for discontinuities. |
| P0 | Device and interchange tests | Run the Logic round trip above, verify real browser audio deadlines on iPhone and desktop, and measure first sound separately from inference. |
| P1 | Mix control | Add pan and width, parametric EQ, adjustable dynamics, shared returns, meters and automation. Compare live and rendered stereo channels and check latency compensation. |
| P1 | Longer arrangements | Separate arrangement length from audio buffers. Support repeatable clips, tempo maps, meter changes and stem export. Verify memory stays bounded as the timeline grows. |
| P1 | MIDI performance | Retain controller and pitch-bend events, add hardware output, and test pedal retriggers, channel pressure and clock drift. |
| P2 | Extensible instruments and processing | Add sample instruments and a versioned, bypassable effect graph. Evaluate Audio Unit hosting on desktop, including plug-in isolation and missing plug-in recovery. |
