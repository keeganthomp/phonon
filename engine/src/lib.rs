//! Allocation-free synthesis for a fixed-size score and one audio context.

use std::f32::consts::TAU;

static SINE: [f32; 4097] = include!(concat!(env!("OUT_DIR"), "/sine.rs"));

// Cycles are in Q0.32. Wrapping add handles phase rollover.
#[inline(always)]
fn sine(phase: u32) -> f32 {
    let i = (phase >> 20) as usize;
    let f = (phase & 0xfffff) as f32 / 1048576.;
    SINE[i] + (SINE[i + 1] - SINE[i]) * f
}

// Packed by schedule.ts. Zero pitch marks padding at the end of a lane.
#[repr(C)]
#[derive(Clone, Copy)]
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

type Grid = [[Event; 128]; 4];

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
        self.samples[self.index] = input + feedback * tap;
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

    // Two independent sends feed a post-mix low-pass. Disabled sends never
    // write history, so enabling an effect cannot replay a previous phrase.
    fn process(&mut self, dry: f32, times: &Times, sr: f32) -> f32 {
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
        if self.filter > 0. {
            let alpha = 1. / (1. + self.filter.powi(3) * sr / (TAU * 180.));
            self.low += (output - self.low) * alpha;
            output = self.low;
        }
        output
    }
}

#[derive(Clone, Copy)]
struct Voice {
    velocity: f32,
    id: usize,
    age: f32,
    step: u32,
    len: f32,
    tail: f32,
    phase: u32,
}

pub struct Engine {
    grid: Grid,
    voices: [Voice; 64],
    active: u64,
    next: usize,
    clock: f64,
    noise: u32,
    effects: [Effects; 4],
    previous: f32,
    peaks: [f32; 4],
    gains: [f32; 4],
    targets: [f32; 4],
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
            grid: [[Event::EMPTY; 128]; 4],
            voices: [Voice {
                velocity: 0.,
                id: 0,
                age: 0.,
                step: 0,
                len: 0.,
                tail: 0.,
                phase: 0,
            }; 64],
            active: 0,
            next: 0,
            clock: 0.,
            noise: 0,
            effects: [const { Effects::new() }; 4],
            previous: 0.,
            peaks: [0.; 4],
            gains: [0.; 4],
            targets: [0.; 4],
            mix_ready: false,
            out: [0.; 4096],
        }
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
            let mut mask = self.active;
            while mask != 0 {
                let slot = mask.trailing_zeros() as usize;
                mask &= mask - 1;
                if self.voices[slot].id.min(3) == index {
                    self.active &= !(1 << slot);
                }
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

    fn trigger_before(&mut self, end: f64, cursors: &mut [usize; 4], sec: f32, dt: f32) -> f64 {
        let mut next = f64::INFINITY;
        for (lane, cursor) in cursors.iter_mut().enumerate() {
            while let Some(&event) = self.grid[lane].get(*cursor) {
                if event.time() >= end {
                    next = next.min(event.time());
                    break;
                }
                self.trigger(lane, event, sec, dt);
                *cursor += 1;
            }
        }
        next
    }

    fn trigger(&mut self, lane: usize, event: Event, sec: f32, dt: f32) {
        let note = event.pitch;
        let id = if lane == 3 { 3 + note as usize } else { lane };
        let delta = 440. * 2f32.powf((note - 69.) / 12.) * dt * 4294967296.;
        self.voices[self.next] = Voice {
            velocity: event.velocity,
            id,
            age: 0.,
            step: delta as u32,
            len: if lane < 3 { event.len * sec } else { 0. },
            tail: match id {
                0 => 0.38,
                1 => 0.55,
                2 => 0.052,
                4 => 0.31,
                5 => 0.15,
                _ => 0.06,
            },
            phase: 0,
        };
        self.active |= 1 << self.next;
        self.next = (self.next + 1) % self.voices.len();
    }

    pub fn render(&mut self, n: usize, sr: f32, bpm: f32, style: u32) {
        self.peaks = [0.; 4];
        if !self.mix_ready {
            self.noise = 5;
            self.gains = self.targets;
            self.mix_ready = true;
        }
        let dt = 1. / sr;
        let sec = 15. / bpm;
        let phase_step = bpm as f64 / (15. * sr as f64);
        let times = Times::new(sr);
        // Resync once per block so seeks and lane patches need no cursor updates.
        // Each sample consumes [clock, end), including either side of a loop wrap.
        let mut cursors = self
            .grid
            .each_ref()
            .map(|lane| lane.partition_point(|event| event.time() < self.clock));
        let mut next = self.clock;
        for i in 0..n {
            self.clock += phase_step;
            if next < self.clock {
                next = self.trigger_before(self.clock, &mut cursors, sec, dt);
            }
            if self.clock >= 128. {
                self.clock -= 128.;
                cursors.fill(0);
                next = self.trigger_before(self.clock, &mut cursors, sec, dt);
            }
            self.noise ^= self.noise << 13;
            self.noise ^= self.noise >> 17;
            self.noise ^= self.noise << 5;
            let noise = self.noise as i32 as f32 / 2147483648.;
            let high = noise - self.previous;
            self.previous = noise;
            let mut lanes = [0f32; 4];
            // Iterate active slots in mix order. Silence costs no voice scans.
            let mut mask = self.active;
            while mask != 0 {
                let slot = mask.trailing_zeros() as usize;
                mask &= mask - 1;
                let v = &mut self.voices[slot];
                let t = v.age;
                let p = v.phase;
                let tail = v.tail;
                let end = v.len;
                if t > end + tail {
                    self.active &= !(1_u64 << slot);
                    continue;
                }
                let release = if t <= end {
                    1.
                } else {
                    (1. - (t - end) / tail).powi(2)
                };
                let sample = match v.id {
                    0 => {
                        let tone = match style {
                            1 => {
                                sine(p)
                                    + 0.36 * sine(p.wrapping_mul(2))
                                    + 0.19 * sine(p.wrapping_mul(3))
                            }
                            2 => sine(p.wrapping_add_signed(
                                (1503843606. * sine(p.wrapping_mul(2)) / (1. + t * 9.)) as i32,
                            )),
                            _ => {
                                sine(p)
                                    + 0.28 * sine(p.wrapping_mul(2))
                                    + 0.12 * sine(p.wrapping_mul(4)) / (1. + 30. * t)
                            }
                        };
                        0.23 * tone * (t * 220.).min(1.)
                            / (1. + t * if style == 1 { 0.6 } else { 3.6 })
                    }
                    1 => 0.16 * sine(p) * (t * 5.).min(1.),
                    2 => 0.29 * (sine(p) + 0.22 * sine(p.wrapping_mul(2))) * (t * 140.).min(1.),
                    4 => 0.64 * (TAU * (47. * t + 2.4 * (1. - (-58. * t).exp()))).sin(),
                    5 => 0.32 * noise + 0.17 * (TAU * 183. * t).sin(),
                    _ => 0.14 * high,
                };
                lanes[v.id.min(3)] += sample * release * v.velocity;
                v.age += dt;
                v.phase = p.wrapping_add(v.step);
            }
            let mut mix = 0.;
            for (k, level) in lanes.iter().enumerate() {
                let delta = self.targets[k] - self.gains[k];
                self.gains[k] += delta.clamp(-150. * dt, 150. * dt);
                let value = self.effects[k].process(*level, &times, sr) * self.gains[k];
                self.peaks[k] = self.peaks[k].max(value.abs());
                mix += value;
            }
            self.out[i] = mix / (1. + 0.42 * mix.abs());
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
        // Keep the resident score, reset only the state of synthesis.
        e.active = 0;
        for effects in &mut e.effects {
            effects.clear();
        }
        e.next = 0;
        e.previous = 0.;
        e.mix_ready = false;
        e.clock = pos;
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
    fn stress() {
        let mut e = Engine::new();
        for (lane, (pitch, len)) in
            e.grid
                .iter_mut()
                .zip([(69., 3.), (50., 8.), (40., 2.), (1., 1.)])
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
        for i in 0..4 {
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
