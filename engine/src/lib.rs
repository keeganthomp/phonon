//! Allocation-free synthesis for a fixed-size score and one audio context.

mod voice;

use std::f32::consts::TAU;
use voice::{Noise, Voice};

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
type Grid = [[Event; 128]; LANES];

// Feedback can stall at subnormal amplitudes indefinitely after a note ends.
fn flush_tail(x: f32) -> f32 {
    if x.abs() < f32::MIN_POSITIVE {
        0.
    } else {
        x
    }
}

// Clearing invalidates history in O(1). Reads stay silent until every
// location has been overwritten, even if a lane is quickly re-enabled.
struct Line<const N: usize> {
    samples: [f32; N],
    index: usize,
    full: bool,
}

impl<const N: usize> Line<N> {
    const fn new() -> Self {
        Self {
            samples: [0.; N],
            index: 0,
            full: false,
        }
    }

    fn clear(&mut self) {
        self.index = 0;
        self.full = false;
    }

    fn tick(&mut self, input: f32, length: usize, feedback: f32) -> f32 {
        let tap = if self.full {
            self.samples[self.index]
        } else {
            0.
        };
        self.samples[self.index] = flush_tail(input + feedback * tap);
        self.index += 1;
        if self.index >= length {
            self.index = 0;
            self.full = true;
        }
        tap
    }

    fn allpass(&mut self, input: f32, length: usize) -> f32 {
        0.75 * self.tick(input, length, 0.5) - 0.5 * input
    }
}

// Fixed capacity at 96 kHz, with shorter times above that rate.
struct Times {
    delay: usize,
    comb: [usize; 3],
    scatter: [usize; 2],
}

impl Times {
    fn new(sr: f32) -> Self {
        let samples = |ms: f32| (ms * sr.min(96000.) * 0.001) as usize;
        Self {
            delay: samples(250.),
            comb: [23.3, 29.7, 37.1].map(samples),
            scatter: [5.1, 1.7].map(samples),
        }
    }
}

struct Effects {
    delay: f32,
    reverb: f32,
    filter: f32,
    low: f32,
    echo: Line<24000>,
    comb: [Line<3600>; 3],
    scatter: [Line<512>; 2],
}

impl Effects {
    const fn new() -> Self {
        Self {
            delay: 0.,
            reverb: 0.,
            filter: 0.,
            low: 0.,
            echo: Line::new(),
            comb: [const { Line::new() }; 3],
            scatter: [const { Line::new() }; 2],
        }
    }

    fn clear_room(&mut self) {
        for line in &mut self.comb {
            line.clear();
        }
        for line in &mut self.scatter {
            line.clear();
        }
    }

    fn clear(&mut self) {
        self.echo.clear();
        self.clear_room();
        self.low = 0.;
    }

    fn set(&mut self, delay: f32, reverb: f32, filter: f32) {
        if delay == 0. {
            self.echo.clear();
        }
        if reverb == 0. {
            self.clear_room();
        }
        if filter == 0. {
            self.low = 0.;
        }
        self.delay = delay;
        self.reverb = reverb;
        self.filter = filter;
    }

    fn low_pass(&self, sr: f32) -> f32 {
        let f = self.filter;
        if f > 0. {
            1. / (1. + f.powi(3) * sr / (TAU * 180.))
        } else {
            0.
        }
    }

    // Two independent sends feed a post-mix low-pass. Disabled sends never
    // write history, so enabling an effect cannot replay a previous phrase.
    fn process(&mut self, dry: f32, times: &Times, alpha: f32) -> f32 {
        let mut output = dry;
        if self.delay > 0. {
            output += 0.65 * self.delay * self.echo.tick(dry, times.delay, 0.35);
        }
        if self.reverb > 0. {
            // Three feedback combs followed by two all-pass diffusers.
            let room = self.comb[0].tick(dry, times.comb[0], 0.69)
                + self.comb[1].tick(dry, times.comb[1], 0.62)
                + self.comb[2].tick(dry, times.comb[2], 0.55);
            let scattered = self.scatter[0].allpass(room, times.scatter[0]);
            output += 0.22 * self.reverb * self.scatter[1].allpass(scattered, times.scatter[1]);
        }
        if alpha > 0. {
            self.low = flush_tail(self.low + (output - self.low) * alpha);
            output = self.low;
        }
        output
    }
}

pub struct Engine {
    grid: Grid,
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
        if replaced {
            if self.mix_ready {
                self.edited |= 1 << index;
            }
            self.effects[index].clear();
        }
        self.targets[index] = level;
        if level == 0. {
            self.effects[index].set(0., 0., 0.);
        } else {
            self.effects[index].set(delay, reverb, filter);
        }
    }

    // Once per edited lane, after the new tempo and timbre are available.
    // Keep unchanged voices and resize live gates without a second attack.
    fn reconcile(&mut self, lane: usize, cursor: usize) {
        let mut kept = [false; 128];
        let mut mask = self.active;
        while mask != 0 {
            let voice = &mut self.voices[mask.trailing_zeros() as usize];
            mask &= mask - 1;
            if voice.lane() != lane {
                continue;
            }
            if let Some(i) = self.grid[lane].iter().position(|e| {
                e.start == voice.note.start
                    && e.pitch == voice.note.pitch
                    && e.velocity == voice.note.velocity
            }) {
                let note = self.grid[lane][i];
                if voice.note == note {
                    kept[i] |= voice.held(self.dt);
                    continue;
                }
                let left = note.time() + note.len as f64 - self.clock;
                if lane != DRUMS && i < cursor && left > 0. && voice.held(self.dt) {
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
                let slot = self.trigger(lane, note);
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
                self.trigger(lane, event);
                *cursor += 1;
            }
        }
        next
    }

    fn trigger(&mut self, lane: usize, event: Event) -> usize {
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
        let slew = 150. * dt;
        // Only UI edits can change targets and sends, between render calls.
        let needs_processing = self.gains != self.targets
            || self
                .effects
                .iter()
                .any(|fx| fx.delay > 0. || fx.reverb > 0. || fx.filter > 0.);
        let filters = self.effects.each_ref().map(|fx| fx.low_pass(sr));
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
        for i in 0..n {
            self.clock += phase_step;
            if next < self.clock {
                next = self.trigger_before(self.clock.min(steps), &mut cursors);
            }
            // Snap only sub-sample accumulation error at the bar line.
            if self.clock >= steps - 1e-8 {
                self.clock -= steps;
                self.seek_step = 0.;
                if self.clock.abs() < 1e-8 {
                    self.clock = 0.;
                }
                cursors.fill(0);
                next = self.trigger_before(self.clock, &mut cursors);
            }
            let noise = self.noise.tick(bands);
            let mut lanes = [0f32; LANES];
            // Iterate active slots in mix order. Silence costs no voice scans.
            let mut mask = self.active;
            while mask != 0 {
                let slot = mask.trailing_zeros() as usize;
                mask &= mask - 1;
                let v = &mut self.voices[slot];
                if let Some(sample) = v.tick(dt, &noise) {
                    lanes[v.lane()] += sample;
                } else {
                    self.active &= !(1_u64 << slot);
                }
            }

            if needs_processing {
                for (k, level) in lanes.iter_mut().enumerate() {
                    let delta = self.targets[k] - self.gains[k];
                    if delta != 0. {
                        self.gains[k] += delta.abs().min(slew).copysign(delta);
                    }
                    *level = self.effects[k].process(*level, &times, filters[k]);
                }
            }
            let mut mix = 0.;
            for (k, level) in lanes.iter().enumerate() {
                let value = *level * self.gains[k];
                self.peaks[k] = self.peaks[k].max(value.abs());
                mix += value;
            }
            // A smooth knee keeps stacked accents inside the export range.
            let level = mix / (1. + 0.42 * mix.abs());
            let over = level.abs() - 0.8;
            self.out[i] = if over > 0. {
                (0.8 + over / (1. + 5. * over)).copysign(level)
            } else {
                level
            };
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
    ) {
        let e = &mut *std::ptr::addr_of_mut!(E);
        e.lane(index, level, delay, reverb, filter, replaced);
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
