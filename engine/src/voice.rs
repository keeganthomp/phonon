//! Dry instrument sources. No allocation, sample assets or effect sends here.
use super::stereo::Stereo;
use super::{sine, Event, DRUMS, PADS, TAU};

static PITCHES: [f32; 128] = include!(concat!(env!("OUT_DIR"), "/pitches.rs"));
const CYCLE: f32 = 4294967296.;
const QUARTER: u32 = 1 << 30;
// Each unison layer sits 1/300 of the pitch from center, about 6 cents.
const DETUNE: u32 = 300;

#[inline]
fn wave(cycles: f32) -> f32 {
    // Convert to Q32.32, then drop whole cycles to wrap the phase.
    sine((cycles * CYCLE) as u64 as u32)
}

// One deterministic excitation shared by the kit. Differences of one-pole
// responses isolate the body of a clap, snare wires and top of a hat.
#[derive(Clone, Copy)]
struct Source {
    state: u32,
    low: [f32; 3],
    shells: [f32; 2],
}

impl Source {
    const fn new(seed: u32) -> Self {
        Self {
            state: seed,
            low: [0.; 3],
            shells: [0.; 2],
        }
    }

    // The body, wires and air bands of one white noise.
    fn tick(&mut self, rates: [f32; 3]) -> [f32; 3] {
        self.state ^= self.state << 13;
        self.state ^= self.state >> 17;
        self.state ^= self.state << 5;
        let white = self.state as i32 as f32 / 2147483648.;
        for (x, rate) in self.low.iter_mut().zip(rates) {
            *x += rate * (white - *x);
        }
        let [low, mid, top] = self.low;
        self.shells[0] += rates[1] * (mid - low - self.shells[0]);
        self.shells[1] += rates[2] * (top - low - self.shells[1]);
        let air = top - mid + 0.35 * (white - top);
        [self.shells[0], self.shells[1], air]
    }
}

// The center everyone hears, and an unrelated source that differs by ear.
pub(super) struct Noise {
    center: Source,
    sides: Source,
}

#[derive(Default, Clone, Copy)]
pub(super) struct Bands {
    body: Stereo,
    wires: Stereo,
    air: Stereo,
}

impl Noise {
    // Zero is silence, which keeps the static engine zero-initialized.
    pub const EMPTY: Self = Self {
        center: Source::new(0),
        sides: Source::new(0),
    };

    pub const fn new() -> Self {
        Self {
            center: Source::new(5),
            sides: Source::new(0x9E37_79B9),
        }
    }

    pub fn bands(sr: f32) -> [f32; 3] {
        [450., 2250., 8100.].map(|hz| (TAU * hz) / (sr + TAU * hz))
    }

    pub fn tick(&mut self, rates: [f32; 3]) -> Bands {
        const WIDTH: f32 = 0.6;
        let center = self.center.tick(rates);
        let sides = self.sides.tick(rates);
        let [body, wires, air] = [0, 1, 2].map(|i| Stereo {
            mid: center[i],
            side: WIDTH * sides[i],
        });
        Bands { body, wires, air }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Instrument {
    Keys(u8),
    Pad,
    Bass,
    Lead,
    Pluck,
    Brass,
    Kick,
    Snare,
    Hat,
    Clap,
    OpenHat,
    Tom,
    Rim,
}
use Instrument::*;

#[derive(Clone, Copy)]
pub(super) struct Voice {
    instrument: Instrument,
    lane: u8,
    pub note: Event,
    frame: u32,
    step: u32,
    phase: u32,
    drift: u32,
    length: f32,
    release: f32,
    brightness: f32,
    width: f32,
    pan: f32,
    pad_from: [f32; 2],
}

impl Voice {
    pub const EMPTY: Self = Self {
        instrument: Keys(0),
        lane: 0,
        note: Event::EMPTY,
        frame: 0,
        step: 0,
        phase: 0,
        drift: 0,
        length: 0.,
        release: 0.,
        brightness: 0.,
        width: 0.,
        pan: 0.,
        pad_from: [0.; 2],
    };

    pub fn new(lane: usize, note: Event, sec: f32, dt: f32, style: u32, synth: u32) -> Self {
        // Drum pitches are 1-based in the score. Values are release
        // seconds and position, from -1 on the right to 1 on the left.
        const KIT: [(Instrument, f32, f32); 7] = [
            (Kick, 0.42, 0.),
            (Snare, 0.205, 0.),
            (Hat, 0.06, -0.22),
            (Clap, 0.22, 0.),
            (OpenHat, 0.46, -0.22),
            (Tom, 0.35, 0.25),
            (Rim, 0.115, 0.3),
        ];
        // Low keys sit to the left, as they do from the player's seat.
        let keyboard = ((60. - note.pitch) / 100.).clamp(-0.3, 0.3);
        let (instrument, release, pan) = match lane {
            0 => (Keys(style as u8), 0.24, keyboard),
            PADS => (Pad, 0.46, 0.),
            2 => (Bass, 0.055, 0.),
            DRUMS => KIT[(note.pitch as usize).clamp(1, KIT.len()) - 1],
            _ => match synth {
                1 => (Pluck, 0.21, keyboard),
                2 => (Brass, 0.13, 0.),
                _ => (Lead, 0.075, 0.),
            },
        };
        let drum = lane == DRUMS;
        let rate = if drum {
            0.
        } else {
            PITCHES[note.pitch as usize] * dt
        };
        Self {
            instrument,
            lane: lane as u8,
            note,
            step: (rate * CYCLE) as u32,
            length: if drum { 0. } else { note.len * sec },
            release,
            // Reduce bright partials as they approach Nyquist.
            brightness: (0.18 + 0.82 * note.velocity) * (2. - 25. * rate).clamp(0., 1.),
            // Keep the low end centered and solid. Open up above C2.
            width: ((note.pitch - 36.) / 16.).clamp(0., 1.),
            pan,
            ..Self::EMPTY
        }
    }

    pub fn lane(&self) -> usize {
        self.lane as usize
    }

    pub fn held(&self, dt: f32) -> bool {
        self.frame as f32 * dt < self.length
    }

    pub fn hold(&mut self, dt: f32, seconds: f32) {
        self.length = self.frame as f32 * dt + seconds;
    }

    // The gate follows the beat. Keep oscillator phase and release in real time.
    pub fn retime(&mut self, dt: f32, ratio: f32) {
        let t = self.frame as f32 * dt;
        if t < self.length {
            self.length = t + (self.length - t) * ratio;
        }
    }

    pub fn close_hat(&mut self, dt: f32) {
        if self.instrument == OpenHat {
            self.release_early(dt);
        }
    }

    pub fn release_early(&mut self, dt: f32) {
        let t = self.frame as f32 * dt;
        if t + 0.004 < self.length + self.release {
            let level = self.envelope(t);
            self.note.velocity *= level;
            self.pad_from[0] *= level;
            self.length = t;
            self.release = 0.004;
        }
    }

    // Start the new gate at the previous oscillator's exact phase, level
    // and harmonic balance, even during an unfinished attack or release.
    pub fn continue_pad(&mut self, previous: &Self, dt: f32) {
        let t = previous.frame as f32 * dt;
        if t < previous.length + previous.release {
            self.phase = previous.phase;
            self.drift = previous.drift;
            let [level, color] = previous.pad_shape(t);
            self.pad_from = [level * previous.envelope(t), color];
        }
    }

    fn pad_shape(&self, t: f32) -> [f32; 2] {
        let [level, color] = self.pad_from;
        let bloom = self.brightness * (0.78 + 0.22 * wave(0.39 * t));
        [
            level + (self.note.velocity - level) * (t * 11.).min(1.),
            color + (bloom - color) * (t * 5.).min(1.),
        ]
    }

    fn envelope(&self, t: f32) -> f32 {
        if t <= self.length {
            1.
        } else {
            (1. - (t - self.length) / self.release).powi(2)
        }
    }

    #[inline]
    pub fn tick(&mut self, dt: f32, noise: &Bands) -> Option<Stereo> {
        let t = self.frame as f32 * dt;
        if t >= self.length + self.release {
            return None;
        }
        let sample = if self.lane() != DRUMS {
            self.pitched(t, noise)
        } else {
            self.note.velocity * self.drum(t, dt, noise)
        };
        self.frame += 1;
        self.phase = self.phase.wrapping_add(self.step);
        self.drift = self.drift.wrapping_add(self.step / DETUNE);
        Some(self.envelope(t) * sample.pan(self.pan))
    }

    // Keep phase and frame local in the WASM voice loop at full polyphony.
    #[inline(always)]
    fn pitched(&self, t: f32, noise: &Bands) -> Stereo {
        let p = self.phase;
        // Two copies detuned either way, a quarter cycle from the center, are
        // cos(n(p+d)) + cos(n(p-d)). They sway between the ears without
        // changing the level in either, and cancel in mono.
        let layer = |n, width| Stereo {
            mid: sine(p.wrapping_mul(n)),
            side: width
                * sine(p.wrapping_mul(n).wrapping_add(QUARTER))
                * sine(self.drift.wrapping_mul(n).wrapping_add(QUARTER)),
        };
        let partial = |n| layer(n, self.width);
        let root = layer(1, 0.5 * self.width);
        let bright = self.brightness;
        let tone = match self.instrument {
            Pad => {
                // Let the overtones bloom after the fundamental.
                let [level, color] = self.pad_shape(t);
                let upper = 0.35 * partial(2) + 0.19 * partial(3) + 0.085 * partial(4);
                return 0.17 * level * (root + color * upper);
            }
            Bass => {
                // A short pluck over a round, sustained low end. The third
                // and fourth harmonics keep the line audible on small speakers.
                let pluck = 1. / (1. + 14. * t);
                let edge = |n| layer(n, 0.6);
                let body = 0.41 * layer(2, 0.) + 0.36 * layer(3, 0.) + 0.23 * edge(4);
                let top = 0.14 * edge(5) + 0.09 * edge(6);
                let tone = layer(1, 0.) + bright * ((0.7 + 0.39 * pluck) * body + pluck * top);
                0.33 * (t * 330.).min(1.) / (1. + 0.62 * t) * tone
            }
            Lead => {
                // Rounded pulse. A slowly moving even partial shifts its colour
                // without detuning the fundamental.
                let pulse = 0.17 + 0.13 * wave(0.8 * t);
                let upper = pulse * partial(2) + 0.36 * partial(3) + 0.15 * partial(5);
                let contour = 0.83 + 0.17 / (1. + 18. * t);
                0.26 * (t * 145.).min(1.) * contour * (root + bright * upper)
            }
            Pluck => {
                // The pick excites the high modes, which damp faster than the string.
                let pick = 1. / (1. + 26. * t);
                let edge = 0.4 * partial(3) + 0.25 * partial(4) + 0.16 * partial(6);
                let tone = root + bright * (0.49 * partial(2) + pick * edge);
                0.37 * (t * 540.).min(1.) / (1. + 3.6 * t).powi(2) * tone
            }
            Brass => {
                // Pressure builds before the bell opens into a bright saw spectrum.
                let pressure = (t * 33.).min(1.);
                let bloom = (t * 14.).min(1.) * (0.72 + 0.28 / (1. + 5. * t));
                let body = 0.69 * partial(2) + 0.48 * partial(3);
                let bell = 0.35 * partial(4) + 0.24 * partial(5) + 0.16 * partial(6);
                0.21 * pressure * (root + bright * bloom * (body + bloom * bell))
            }
            Keys(style) => {
                let attack = (t * 360.).min(1.);
                let bite = bright / (1. + 13. * t);
                let tone = match style {
                    1 => {
                        let upper = 0.46 * partial(2)
                            + 0.29 * partial(3)
                            + 0.18 * partial(4)
                            + 0.1 * partial(5);
                        1. / (1. + 0.6 * t) * (root + (0.6 * bright + 0.4 * bite) * upper)
                    }
                    2 => {
                        let index = 1.7 * bright / (1. + 7. * t);
                        let modulator = sine(
                            p.wrapping_mul(3)
                                .wrapping_add(self.frame.wrapping_mul(self.step / 500)),
                        );
                        let bend = (index * modulator * (CYCLE / TAU)) as i32;
                        let bell = Stereo {
                            mid: sine(p.wrapping_add_signed(bend)),
                            ..partial(1)
                        };
                        1. / (1. + 1.55 * t) * bell
                    }
                    _ => {
                        // A struck tine. Harder hits excite its upper modes
                        // and a brief hammer noise, which die away first.
                        let tine = sine(
                            p.wrapping_mul(6)
                                .wrapping_add(self.frame.wrapping_mul(self.step / 9)),
                        );
                        let strike = bite * (0.27 * partial(3) + 0.22 * Stereo::center(tine));
                        let body = 0.4 * bright / (1. + 2. * t) * partial(2);
                        let hammer = 0.91 * bright / (1. + 170. * t).powi(2) * noise.wires;
                        1. / (1. + 1.85 * t) * (root + body + strike + hammer)
                    }
                };
                0.245 * attack * tone
            }
            _ => unreachable!(),
        };
        self.note.velocity * tone
    }

    fn drum(&self, t: f32, dt: f32, n: &Bands) -> Stereo {
        let v = self.note.velocity;
        match self.instrument {
            Kick => {
                // Smooth pitch drop to 49 Hz with a separate beater transient.
                let p = 49. * t + 2.8 * t / (0.012 + t);
                let knock = v * (0.23 * wave(2. * p) + 0.21 * wave(3. * p)) / (1. + 19. * t);
                let click = 0.67 * v * n.wires.mid / (1. + 380. * t).powi(2);
                Stereo::center(0.71 * (wave(p) + knock) + click)
            }
            Snare => {
                let p = 181. * t + 0.4 * t / (0.004 + t);
                let shell = 0.35 * wave(p) + 0.17 * wave(1.71 * p) + 0.085 * wave(2.65 * p);
                let snap = (0.74 + 0.29 * v) * n.wires + 0.33 * n.air;
                Stereo::center(shell / (1. + 21. * t)) + snap
            }
            Hat | OpenHat => {
                // Inharmonic metal modes over a short burst of high noise.
                let rate = t * (0.42 / dt).min(11490.) / 11490.;
                let metal = wave(6440. * rate) * wave(1793. * rate) + 0.58 * wave(11490. * rate);
                let strike = if self.instrument == Hat { 1. } else { 0.69 };
                strike * (0.39 * n.air + Stereo::center(0.113 * metal / (1. + 14. * t)))
            }
            Clap => {
                // Several near-simultaneous palms, followed by a diffuse tail.
                let burst = |start: f32| {
                    if t < start {
                        0.
                    } else {
                        1. / (1. + 190. * (t - start))
                    }
                };
                let hands = burst(0.) + 0.82 * burst(0.011) + 0.94 * burst(0.023);
                (hands + 0.46) * (1.88 * n.body + 0.54 * n.wires)
            }
            Tom => {
                let p = 95. * t + 0.58 * t / (0.013 + t);
                let shell = 0.54 * wave(p) + 0.21 * wave(p * 1.58);
                Stereo::center(shell) + 0.46 / (1. + 130. * t).powi(2) * n.body
            }
            _ => {
                let ring = 0.34 * wave(615. * t) + 0.21 * wave(1594. * t) + 0.1 * wave(2230. * t);
                let stick = 0.63 / (1. + 165. * t) * n.wires;
                1. / (1. + 39. * t) * (Stereo::center(ring) + stick)
            }
        }
    }
}
