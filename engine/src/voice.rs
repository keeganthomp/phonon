//! The life of one note: attack, gate, release and how it hands over to the
//! next. `tones.rs` and `kit.rs` say what it sounds like.

use super::filter::Filter;
use super::noise::Bands;
use super::oscillator::CYCLE;
use super::stereo::Stereo;
use super::{Event, DRUMS, PADS};

static PITCHES: [f32; 128] = include!(concat!(env!("OUT_DIR"), "/pitches.rs"));
// Each unison layer sits 1/300 of the pitch from center, about 6 cents.
const DETUNE: u32 = 300;
// Filters move in steps this long, far too short to hear.
const CONTROL: u32 = 16;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Instrument {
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
    pub(super) instrument: Instrument,
    lane: u8,
    pub note: Event,
    pub(super) frame: u32,
    pub(super) step: u32,
    pub(super) phase: u32,
    pub(super) drift: u32,
    length: f32,
    release: f32,
    pub(super) brightness: f32,
    pub(super) width: f32,
    // Pitch in Hz, and how far it opens the filter.
    pub(super) hz: f32,
    pub(super) key: f32,
    pub(super) filter: Filter,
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
        hz: 0.,
        key: 0.,
        filter: Filter::EMPTY,
        pan: 0.,
        pad_from: [0.; 2],
    };

    pub fn new(lane: usize, note: Event, sec: f32, dt: f32, style: u32, synth: u32) -> Self {
        // Drum pitches are 1-based in the score. Values are release
        // seconds and position, from -1 on the right to 1 on the left.
        const KIT: [(Instrument, f32, f32); 7] = [
            (Kick, 0.46, 0.),
            (Snare, 0.27, 0.),
            (Hat, 0.085, -0.22),
            (Clap, 0.26, 0.),
            (OpenHat, 0.52, -0.22),
            (Tom, 0.42, 0.25),
            (Rim, 0.115, 0.3),
        ];
        // Low keys sit to the left, as they do from the player's seat.
        let keyboard = ((60. - note.pitch) / 140.).clamp(-0.2, 0.2);
        let (instrument, release, pan) = match lane {
            0 => (
                Keys(style as u8),
                if style == 2 { 0.7 } else { 0.28 },
                keyboard,
            ),
            PADS => (Pad, 0.62, 0.),
            2 => (Bass, 0.07, 0.),
            DRUMS => KIT[(note.pitch as usize).clamp(1, KIT.len()) - 1],
            _ => match synth {
                1 => (Pluck, 0.21, keyboard),
                2 => (Brass, 0.13, 0.),
                _ => (Lead, 0.12, 0.),
            },
        };
        let drum = lane == DRUMS;
        let hz = if drum {
            0.
        } else {
            PITCHES[note.pitch as usize]
        };
        Self {
            instrument,
            lane: lane as u8,
            note,
            step: (hz * dt * CYCLE) as u32,
            hz,
            // Middle C plays the cutoffs as written. Each octave adds half of one.
            key: (hz / 261.63).sqrt(),
            length: if drum { 0. } else { note.len * sec },
            release,
            brightness: 0.18 + 0.82 * note.velocity,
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
            self.filter = previous.filter;
            let [level, color] = previous.pad_shape(t);
            self.pad_from = [level * previous.envelope(t), color];
        }
    }

    pub(super) fn pad_shape(&self, t: f32) -> [f32; 2] {
        let [level, color] = self.pad_from;
        [
            level + (self.note.velocity - level) * (t * 11.).min(1.),
            color + (self.brightness - color) * (t * 5.).min(1.),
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
        let drum = self.lane() == DRUMS;
        if self.frame.is_multiple_of(CONTROL) {
            let setting = if drum { self.cut() } else { self.contour(t) };
            if let Some((hz, damping)) = setting {
                self.filter.tune(hz, damping, dt);
            }
        }
        let sample = if drum {
            self.note.velocity * self.drum(t, noise)
        } else {
            self.pitched(t, noise)
        };
        self.frame += 1;
        self.phase = self.phase.wrapping_add(self.step);
        self.drift = self.drift.wrapping_add(self.step / DETUNE);
        Some(self.envelope(t) * sample.pan(self.pan))
    }
}
