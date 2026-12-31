//! Allocation-free synthesis for a fixed-size score and one audio context.

mod effects;
mod voice;

use effects::{Effects, Knobs, Times, DRY};

use std::f32::consts::TAU;
use voice::{Bands, Noise, Voice};

// A Q0.32 cycle uses 12 bits for the table and 20 for interpolation.
// Precompute each slope per phase unit so every partial needs just
// two adjacent loads, a multiply and an add in the render loop.
const SEGMENT: u32 = 1 << 20;
static SINE: [[f32; 2]; 4096] = {
    let table: [f32; 4097] = include!(concat!(env!("OUT_DIR"), "/sine.rs"));
    let mut segments = [[0.; 2]; 4096];
    let mut i = 0;
    while i < segments.len() {
        segments[i] = [table[i], (table[i + 1] - table[i]) / SEGMENT as f32];
        i += 1;
    }
    segments
};

#[inline(always)]
fn sine(phase: u32) -> f32 {
    let [value, slope] = SINE[(phase / SEGMENT) as usize];
    value + slope * (phase % SEGMENT) as f32
}

// Packed by schedule.ts. Zero pitch marks padding at the end of a lane.
#[repr(C)]
#[derive(Clone, Copy, PartialEq)]
struct Event {
    start: f32,
    pitch: f32,
    len: f32,
    velocity: f32,
}

impl Event {
    const EMPTY: Self = Self {
        start: 0.,
        pitch: 0.,
        len: 0.,
        velocity: 0.,
    };

    fn same_attack(&self, note: Self) -> bool {
        self.start == note.start && self.pitch == note.pitch && self.velocity == note.velocity
    }

    fn time(&self) -> f64 {
        if self.pitch == 0. {
            f64::INFINITY
        } else {
            self.start as f64
        }
    }
}

const PADS: usize = 1;
const DRUMS: usize = 3;
const LANES: usize = 5;
const QUANTUM: usize = 128;
type Lane = [Event; 128];
type Grid = [Lane; LANES];

pub struct Engine {
    grid: Grid,
    sounded: Grid,
    voices: [Voice; 64],
    active: u64,
    next: usize,
    clock: f64,
    seek_step: f64,
    edited: u8,
    steps: f64,
    dt: f32,
    step_seconds: f32,
    style: u32,
    synth: u32,
    noise: Noise,
    effects: [Effects; LANES],
    peaks: [f32; LANES],
    gains: [f32; LANES],
    targets: [f32; LANES],
    mix_ready: bool,
    pub out: [f32; 4096],
}

impl Default for Engine {
    fn default() -> Self {
        Self::new()
    }
}

impl Engine {
    pub const fn new() -> Self {
        Self {
            grid: [[Event::EMPTY; 128]; LANES],
            sounded: [[Event::EMPTY; 128]; LANES],
            voices: [Voice::EMPTY; 64],
            active: 0,
            next: 0,
            clock: 0.,
            seek_step: 0.,
            edited: 0,
            steps: 0.,
            dt: 0.,
            step_seconds: 0.,
            style: 0,
            synth: 0,
            noise: Noise::new(0),
            effects: [const { Effects::new() }; LANES],
            peaks: [0.; LANES],
            gains: [0.; LANES],
            targets: [0.; LANES],
            mix_ready: false,
            out: [0.; 4096],
        }
    }

    // Keep the static engine zero-initialized so WASM never embeds the
    // delay lines in its data segment. An unset length means eight bars.
    fn loop_steps(&self) -> f64 {
        if self.steps == 0. {
            128.
        } else {
            self.steps
        }
    }

    fn seek(&mut self, pos: f64) {
        self.active = 0;
        self.sounded.fill([Event::EMPTY; 128]);
        for effects in &mut self.effects {
            effects.clear();
        }
        self.next = 0;
        self.mix_ready = false;
        self.clock = if (0.0..self.loop_steps()).contains(&pos) {
            pos
        } else {
            0.
        };
        self.seek_step = self.clock;
        self.edited = 0;
    }

    pub fn bars(&mut self, count: u32) {
        self.steps = 16. * count.clamp(1, 8) as f64;
        if self.clock >= self.steps {
            self.seek(0.);
        }
    }

    // Latch the sound on each note-on so a patch change cannot click mid-note.
    pub fn synth(&mut self, value: u32) {
        self.synth = value;
    }

    pub fn lane(
        &mut self,
        index: usize,
        level: f32,
        delay: f32,
        reverb: f32,
        filter: f32,
        replaced: bool,
    ) {
        let mut knobs = DRY;
        knobs[..3].copy_from_slice(&[delay, reverb, filter]);
        self.configure(index, level, knobs, replaced);
    }

    // Shared inserts cannot subtract a deleted sound. Match every attack
    // that has fed the rack, including tails across wraps. The grid is sorted
    // by start, but simultaneous notes can move or repeat within their chord.
    fn retain_rack(&mut self, lane: usize) -> bool {
        let notes = &self.grid[lane];
        let mut kept = [Event::EMPTY; 128];
        let mut start = 0;
        for attack in self.sounded[lane].iter().filter(|e| e.pitch != 0.) {
            while start < notes.len() && notes[start].time() < attack.time() {
                start += 1;
            }
            let Some(i) = (start..notes.len())
                .take_while(|&i| notes[i].start == attack.start)
                .find(|&i| kept[i].pitch == 0. && notes[i].same_attack(*attack))
            else {
                self.sounded[lane].fill(Event::EMPTY);
                return false;
            };
            kept[i] = notes[i];
        }
        self.sounded[lane] = kept;
        true
    }

    // Switching a rack on mid-note also feeds it attacks that began dry.
    fn start_rack(&mut self, lane: usize) {
        let sounded = &mut self.sounded[lane];
        sounded.fill(Event::EMPTY);
        let mut mask = self.active;
        while mask != 0 {
            let voice = &self.voices[mask.trailing_zeros() as usize];
            mask &= mask - 1;
            if voice.lane() != lane {
                continue;
            }
            if let Some(i) = (0..sounded.len())
                .find(|&i| sounded[i].pitch == 0. && self.grid[lane][i].same_attack(voice.note))
            {
                sounded[i] = voice.note;
            }
        }
    }

    fn configure(&mut self, index: usize, level: f32, knobs: Knobs, replaced: bool) {
        let mut smooth = self.mix_ready;
        if replaced && self.mix_ready {
            self.edited |= 1 << index;
            if self.effects[index].active() && !self.retain_rack(index) {
                self.effects[index].clear();
                smooth = false;
            }
        }
        self.targets[index] = level;
        let wet = if level == 0. { DRY } else { knobs };
        let ramp = if smooth { (0.006 / self.dt) as u32 } else { 0 };
        if wet != DRY && !self.effects[index].active() {
            self.start_rack(index);
        }
        self.effects[index].set(wet, ramp);
    }

    // Once per edited lane, after the new tempo and timbre are available.
    // Keep unchanged voices and resize live gates without a second attack.
    fn reconcile(&mut self, lane: usize, cursor: usize) {
        let mut kept = [false; 128];
        let steps = self.loop_steps();
        let mut mask = self.active;
        while mask != 0 {
            let voice = &mut self.voices[mask.trailing_zeros() as usize];
            mask &= mask - 1;
            if voice.lane() != lane {
                continue;
            }
            if let Some(i) = self.grid[lane]
                .iter()
                .position(|e| e.same_attack(voice.note))
            {
                let note = self.grid[lane][i];
                if self.effects[lane].active() {
                    self.sounded[lane][i] = note;
                }
                if voice.note == note {
                    kept[i] |= voice.held(self.dt);
                    continue;
                }
                // A live attack ahead of the cursor belongs to the previous loop.
                let elapsed = self.clock - note.time() + if i >= cursor { steps } else { 0. };
                let left = note.len as f64 - elapsed;
                if lane != DRUMS && left > 0. && voice.held(self.dt) {
                    voice.note = note;
                    voice.hold(self.dt, left as f32 * self.step_seconds);
                    kept[i] = true;
                    continue;
                }
            }
            voice.release_early(self.dt);
        }
        if lane == DRUMS {
            return;
        }
        // A later strike supersedes an earlier one on the same key, even
        // when the later note has ended. Never replay a pre-seek attack.
        let mut seen = [false; 128];
        for i in (0..cursor).rev() {
            let note = self.grid[lane][i];
            if note.time() < self.seek_step {
                break;
            }
            if std::mem::replace(&mut seen[note.pitch as usize], true) || kept[i] {
                continue;
            }
            // Accumulated clock error at note-off can leave a fraction
            // of a sample. A new attack here would replay the release.
            let left = (note.time() + note.len as f64 - self.clock) as f32 * self.step_seconds;
            if left >= self.dt {
                let slot = self.trigger(lane, i);
                self.voices[slot].hold(self.dt, left);
            }
        }
    }

    fn trigger_before(&mut self, end: f64, cursors: &mut [usize; LANES]) -> f64 {
        let mut next = f64::INFINITY;
        for (lane, cursor) in cursors.iter_mut().enumerate() {
            while let Some(&event) = self.grid[lane].get(*cursor) {
                if event.time() >= end {
                    next = next.min(event.time());
                    break;
                }
                self.trigger(lane, *cursor);
                *cursor += 1;
            }
        }
        next
    }

    fn trigger(&mut self, lane: usize, index: usize) -> usize {
        let event = self.grid[lane][index];
        if self.effects[lane].active() {
            self.sounded[lane][index] = event;
        }
        self.strike(lane, event)
    }

    // Start one note now, from the score or from a player's hands.
    fn strike(&mut self, lane: usize, event: Event) -> usize {
        let mut incoming = Voice::new(
            lane,
            event,
            self.step_seconds,
            self.dt,
            self.style,
            self.synth,
        );
        let closed_hat = lane == DRUMS && event.pitch == 3.;
        // Two oscillators on the same key can cancel the next attack.
        // Taper struck notes, but let pads swell from their current sound.
        if closed_hat || lane != DRUMS {
            let mut mask = self.active;
            while mask != 0 {
                let slot = mask.trailing_zeros() as usize;
                mask &= mask - 1;
                let voice = &mut self.voices[slot];
                if closed_hat {
                    voice.close_hat(self.dt);
                } else if voice.lane() == lane && voice.note.pitch == event.pitch {
                    if lane == PADS {
                        incoming.continue_pad(voice, self.dt);
                        *voice = incoming;
                        return slot;
                    }
                    voice.release_early(self.dt);
                }
            }
        }
        // A long pad can outlive hundreds of hats. Steal only at full capacity.
        if self.active & (1 << self.next) != 0 && self.active != u64::MAX {
            self.next = self.active.trailing_ones() as usize;
        }
        let slot = self.next;
        self.voices[slot] = incoming;
        self.active |= 1 << slot;
        self.next = (slot + 1) % self.voices.len();
        slot
    }

    // Let a played key go. The note keeps its natural release.
    pub fn lift(&mut self, lane: usize, pitch: f32) {
        let mut mask = self.active;
        while mask != 0 {
            let voice = &mut self.voices[mask.trailing_zeros() as usize];
            mask &= mask - 1;
            if voice.lane() == lane && voice.note.pitch == pitch && voice.held(self.dt) {
                voice.hold(self.dt, 0.);
            }
        }
    }

    // Scan active slots once per span between attacks. Retain slot order
    // for bit-identical sums and use the same noise sample in every voice.
    fn mix_voices(&mut self, levels: &mut [[f32; QUANTUM]; LANES], start: usize, noise: &[Bands]) {
        let mut mask = self.active;
        while mask != 0 {
            let slot = mask.trailing_zeros() as usize;
            mask &= mask - 1;
            let mut voice = self.voices[slot];
            let channel = &mut levels[voice.lane()][start..];
            for (level, n) in channel.iter_mut().zip(noise) {
                if let Some(sample) = voice.tick(self.dt, n) {
                    *level += sample;
                } else {
                    self.active &= !(1_u64 << slot);
                    break;
                }
            }
            self.voices[slot] = voice;
        }
    }

    // Process one lane at a time so dry lanes can bypass the rack even
    // when a neighboring instrument is fading or running effects.
    fn mix_lanes(
        &mut self,
        levels: &[[f32; QUANTUM]; LANES],
        clocks: &[f64],
        offset: usize,
        times: &Times,
    ) {
        let slew = 150. * self.dt;
        let out = &mut self.out[offset..offset + clocks.len()];
        out.fill(0.);
        for (k, channel) in levels.iter().enumerate() {
            let mut gain = self.gains[k];
            let target = self.targets[k];
            let effects = &mut self.effects[k];
            let process = effects.active() || target != gain;
            if !process && gain == 0. {
                continue;
            }
            let mut peak = self.peaks[k];
            for ((x, &sample), &at) in out.iter_mut().zip(channel).zip(clocks) {
                let value = if process {
                    let delta = target - gain;
                    if delta != 0. {
                        gain += delta.abs().min(slew).copysign(delta);
                    }
                    effects.process(sample, times, at)
                } else {
                    sample
                } * gain;
                if value.abs() > peak {
                    peak = value.abs();
                }
                *x += value;
            }
            self.gains[k] = gain;
            self.peaks[k] = peak;
        }
        for x in out {
            let mix = *x;
            // A smooth knee keeps stacked accents inside the export range.
            let level = mix / (1. + 0.42 * mix.abs());
            let over = level.abs() - 0.8;
            *x = if over > 0. {
                (0.8 + over / (1. + 5. * over)).copysign(level)
            } else {
                level
            };
        }
    }

    pub fn render(&mut self, n: usize, sr: f32, bpm: f32, style: u32) {
        self.peaks = [0.; LANES];
        if !self.mix_ready {
            self.noise = Noise::new(5);
            self.gains = self.targets;
            self.mix_ready = true;
        }
        let dt = 1. / sr;
        self.dt = dt;
        self.style = style;
        let sec = 15. / bpm;
        if sec != self.step_seconds {
            let mut mask = self.active;
            while mask != 0 {
                let slot = mask.trailing_zeros() as usize;
                mask &= mask - 1;
                self.voices[slot].retime(dt, sec / self.step_seconds);
            }
            self.step_seconds = sec;
        }
        let phase_step = bpm as f64 / (15. * sr as f64);
        let steps = self.loop_steps();
        let times = Times::new(sr);
        let bands = Noise::bands(sr);
        // Resync once per block so seeks and lane patches need no cursor updates.
        // Each sample consumes [clock, end), including either side of a loop wrap.
        let mut cursors = self
            .grid
            .each_ref()
            .map(|lane| lane.partition_point(|event| event.time() < self.clock));
        while self.edited != 0 {
            let lane = self.edited.trailing_zeros() as usize;
            self.edited &= self.edited - 1;
            self.reconcile(lane, cursors[lane]);
        }
        let mut next = self.clock;
        let mut noise = [Bands::default(); QUANTUM];
        let mut clocks = [0.; QUANTUM];
        for offset in (0..n).step_by(QUANTUM) {
            let len = (n - offset).min(QUANTUM);
            let mut levels = [[0.; QUANTUM]; LANES];
            let mut start = 0;
            for i in 0..len {
                clocks[i] = self.clock;
                self.clock += phase_step;
                let wrap = self.clock >= steps - 1e-8;
                if next < self.clock || wrap {
                    // Finish the previous span before an attack can steal a voice.
                    if i > start {
                        self.mix_voices(&mut levels, start, &noise[start..i]);
                    }
                    start = i;
                    next = self.trigger_before(self.clock.min(steps), &mut cursors);
                    if wrap {
                        self.clock -= steps;
                        self.seek_step = 0.;
                        if self.clock.abs() < 1e-8 {
                            self.clock = 0.;
                        }
                        cursors.fill(0);
                        next = self.trigger_before(self.clock, &mut cursors);
                    }
                }
                noise[i] = self.noise.tick(bands);
            }
            self.mix_voices(&mut levels, start, &noise[start..len]);
            self.mix_lanes(&levels, &clocks[..len], offset, &times);
        }
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;

    // Each wasm instance belongs to exactly one AudioWorklet or export renderer.
    // Calls are synchronous, and the host never accesses the buffers during render.
    static mut E: Engine = Engine::new();

    #[no_mangle]
    pub unsafe extern "C" fn peaks() -> *mut f32 {
        std::ptr::addr_of_mut!(E.peaks).cast()
    }

    #[no_mangle]
    pub unsafe extern "C" fn synth(value: u32) {
        let e = &mut *std::ptr::addr_of_mut!(E);
        e.synth(value);
    }

    #[no_mangle]
    pub unsafe extern "C" fn lane(
        index: usize,
        level: f32,
        delay: f32,
        reverb: f32,
        filter: f32,
        replaced: bool,
        highpass: f32,
        bass: f32,
        air: f32,
        drive: f32,
        compressor: f32,
        chorus: f32,
        flanger: f32,
        tremolo: f32,
        crush: f32,
    ) {
        let e = &mut *std::ptr::addr_of_mut!(E);
        // Missing trailing arguments from older worklets arrive as NaN.
        let knobs = [
            delay, reverb, filter, highpass, bass, air, drive, compressor, chorus, flanger,
            tremolo, crush,
        ]
        .map(|x| if x.is_finite() { x.clamp(0., 1.) } else { 0. });
        e.configure(index, level, knobs, replaced);
    }

    // Play outside the grid. Infinite steps sustain until the key lifts.
    // Render at least one block first so the engine knows its sample rate.
    #[no_mangle]
    pub unsafe extern "C" fn strike(lane: usize, pitch: u32, velocity: f32, steps: f32) {
        let e = &mut *std::ptr::addr_of_mut!(E);
        e.strike(
            lane.min(LANES - 1),
            Event {
                start: 0.,
                pitch: pitch.min(127) as f32,
                len: steps,
                velocity: velocity.clamp(0., 1.),
            },
        );
    }

    #[no_mangle]
    pub unsafe extern "C" fn lift(lane: usize, pitch: u32) {
        let e = &mut *std::ptr::addr_of_mut!(E);
        e.lift(lane, pitch as f32);
    }

    #[no_mangle]
    pub unsafe extern "C" fn grid() -> *mut f32 {
        std::ptr::addr_of_mut!(E.grid).cast()
    }

    #[no_mangle]
    pub extern "C" fn grid_len() -> usize {
        std::mem::size_of::<Grid>() / std::mem::size_of::<f32>()
    }

    #[no_mangle]
    pub unsafe extern "C" fn seek(pos: f64) {
        let e = &mut *std::ptr::addr_of_mut!(E);
        e.seek(pos);
    }

    #[no_mangle]
    pub unsafe extern "C" fn bars(count: u32) {
        let e = &mut *std::ptr::addr_of_mut!(E);
        e.bars(count);
    }

    // One-shot playback consumes whole frames only. A partial frame at
    // the loop boundary could otherwise trigger the next downbeat.
    #[no_mangle]
    pub unsafe extern "C" fn remaining(sr: f32, bpm: f32) -> usize {
        let e = &*std::ptr::addr_of!(E);
        ((e.loop_steps() - e.clock + 1e-8) * 15. * sr as f64 / bpm as f64) as usize
    }

    #[no_mangle]
    pub unsafe extern "C" fn render(n: usize, sr: f32, bpm: f32, style: u32) -> f64 {
        let e = &mut *std::ptr::addr_of_mut!(E);
        e.render(n, sr, bpm, style);
        e.clock
    }

    #[no_mangle]
    pub unsafe extern "C" fn output() -> *mut f32 {
        std::ptr::addr_of_mut!(E.out).cast()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sine_accuracy() {
        for p in (0..u32::MAX).step_by(65537) {
            assert!(
                (sine(p) - ((p as f64) * std::f64::consts::TAU / 4294967296.).sin() as f32).abs()
                    < 0.000001
            );
        }
    }

    #[test]
    fn synth_and_keys_have_independent_sounds_and_meters() {
        let mut e = Engine::new();
        let mut play = |lane: usize, keys, synth| {
            e.seek(0.);
            e.synth(synth);
            e.grid[lane][0] = Event {
                start: 0.,
                pitch: 69.,
                len: 8.,
                velocity: 0.9,
            };
            e.lane(lane, 1., 0., 0., 0., false);
            e.render(4096, 48000., 96., keys);
            e.grid[lane][0] = Event::EMPTY;
            for (i, peak) in e.peaks.iter().enumerate() {
                assert_eq!(*peak > 0., i == lane);
            }
            e.out
        };
        let lead = play(4, 0, 0);
        let pluck = play(4, 0, 1);
        let brass = play(4, 0, 2);
        assert_eq!(lead, play(4, 2, 0));
        assert_eq!(lead, play(4, 0, 99));
        assert_eq!(play(0, 1, 0), play(0, 1, 2));
        assert_ne!(play(0, 0, 0), play(0, 1, 0));
        let energy = |x: &[f32]| x.iter().map(|v| v * v).sum::<f32>();
        // Pluck strikes hard, brass swells in, lead holds its level.
        let ratio = |x: &[f32]| energy(&x[..1024]) / energy(&x[3072..]);
        assert!(ratio(&pluck) > 1.5);
        assert!(ratio(&brass) < 0.3);
        assert!((0.6..1.2).contains(&ratio(&lead)));
    }

    #[test]
    fn a_played_key_sustains_until_it_lifts() {
        let mut e = Engine::new();
        for lane in 0..LANES {
            e.lane(lane, 1., 0., 0., 0., false);
        }
        let peak = |e: &mut Engine, blocks: usize| {
            (0..blocks).fold(0_f32, |_, _| {
                e.render(128, 48000., 96., 0);
                e.out[..128].iter().fold(0., |top, x| top.max(x.abs()))
            })
        };
        assert_eq!(peak(&mut e, 1), 0.);
        let key = Event {
            start: 0.,
            pitch: 60.,
            len: f32::INFINITY,
            velocity: 0.8,
        };
        for lane in [PADS, 4] {
            e.strike(lane, key);
            assert!(peak(&mut e, 1) > 0., "sounds in its first block");
            // Longer than the loop, and through a tempo change.
            assert!(peak(&mut e, 8000) > 0.05);
            e.render(128, 48000., 140., 0);
            assert!(peak(&mut e, 10) > 0.05);
            e.lift(lane, 61.);
            assert!(peak(&mut e, 200) > 0.05, "only its own key lets go");
            e.lift(lane, 60.);
            assert_eq!(peak(&mut e, 200), 0.);
        }
    }

    #[test]
    fn stress() {
        let mut e = Engine::new();
        for (lane, (pitch, len)) in
            e.grid
                .iter_mut()
                .zip([(69., 3.), (50., 8.), (40., 2.), (1., 1.), (72., 3.)])
        {
            for (i, event) in lane.iter_mut().enumerate() {
                *event = Event {
                    start: i as f32,
                    pitch,
                    len,
                    velocity: 1.,
                };
            }
        }
        for i in 0..LANES {
            e.lane(i, 1., 0.5, 0.4, 0.3, false);
        }
        let mut times = Vec::new();
        for _ in 0..6400 {
            let now = std::time::Instant::now();
            e.render(128, 48000., 160., 2);
            times.push(now.elapsed());
            assert!(e.out[..128].iter().all(|v| v.is_finite()));
        }
        times.sort();
        println!("128 frame native p99 {:?}", times[6336]);
        assert!((e.clock - 54.04444).abs() < 0.01);
    }
}
