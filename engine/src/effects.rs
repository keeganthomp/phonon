//! Fixed-memory track inserts and parallel ambience sends.

use super::{sine, TAU};
use std::f32::consts::PI;

pub(super) type Knobs = [f32; 12];
pub(super) const DRY: Knobs = [0.; 12];

// Feedback can stall at subnormal amplitudes indefinitely after a note ends.
fn flush_tail(x: f32) -> f32 {
    if x.abs() < f32::MIN_POSITIVE {
        0.
    } else {
        x
    }
}

// Clearing invalidates history in O(1). Unwritten samples read as silence,
// even if a lane is quickly re-enabled.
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
        self.write(input + feedback * tap, length);
        tap
    }

    fn write(&mut self, input: f32, length: usize) {
        self.samples[self.index] = flush_tail(input);
        self.index += 1;
        if self.index >= length {
            self.index = 0;
            self.full = true;
        }
    }

    fn push(&mut self, input: f32) {
        self.write(input, N);
    }

    // The modulation lines are powers of two. Interpolate adjacent samples
    // and treat unread history as silence, even on the first wrap.
    fn tap(&self, delay: f32) -> f32 {
        debug_assert!(N.is_power_of_two() && delay >= 1. && delay < (N - 1) as f32);
        let read = |lag| {
            if self.full || self.index >= lag {
                self.samples[self.index.wrapping_sub(lag) & (N - 1)]
            } else {
                0.
            }
        };
        let lag = delay as usize;
        let a = read(lag);
        a + (delay - lag as f32) * (read(lag + 1) - a)
    }

    fn allpass(&mut self, input: f32, length: usize) -> f32 {
        0.75 * self.tick(input, length, 0.5) - 0.5 * input
    }
}

// Fixed capacity at 96 kHz, with shorter times above that rate.
pub(super) struct Times {
    sr: f32,
    ms: f32,
    bass: f32,
    air: f32,
    attack: f32,
    release: f32,
    delay: usize,
    comb: [usize; 3],
    scatter: [usize; 2],
}

impl Times {
    pub(super) fn new(sr: f32) -> Self {
        let samples = |ms: f32| (ms * sr.min(96000.) * 0.001) as usize;
        Self {
            sr,
            ms: sr.min(96000.) * 0.001,
            bass: pole(150., sr),
            air: pole(6000., sr),
            attack: 1. / (1. + sr * 0.008),
            release: 1. / (1. + sr * 0.110),
            delay: samples(250.),
            comb: [23.3, 29.7, 37.1].map(samples),
            scatter: [5.1, 1.7].map(samples),
        }
    }
}

// Trapezoidal one-pole. The input minus its low band gives a complementary
// high band; their sum stays exactly dry at unity gain.
fn pole(hz: f32, sr: f32) -> f32 {
    PI * hz / (sr + PI * hz)
}

fn low(state: &mut f32, x: f32, k: f32) -> f32 {
    let v = (x - *state) * k;
    let y = *state + v;
    *state = flush_tail(y + v);
    y
}

pub(super) struct Effects {
    knobs: Knobs,
    target: Knobs,
    ramp: u32,
    active: bool,
    highpass: f32,
    bass: f32,
    air: f32,
    previous: f32,
    envelope: f32,
    chorus: Line<2048>,
    flanger: Line<512>,
    low: f32,
    echo: Line<24000>,
    comb: [Line<3600>; 3],
    scatter: [Line<512>; 2],
}

impl Effects {
    pub(super) const fn new() -> Self {
        Self {
            knobs: DRY,
            target: DRY,
            ramp: 0,
            active: false,
            highpass: 0.,
            bass: 0.,
            air: 0.,
            previous: 0.,
            envelope: 0.,
            chorus: Line::new(),
            flanger: Line::new(),
            low: 0.,
            echo: Line::new(),
            comb: [const { Line::new() }; 3],
            scatter: [const { Line::new() }; 2],
        }
    }

    pub(super) fn active(&self) -> bool {
        self.active
    }

    pub(super) fn clear(&mut self) {
        self.reset_bypassed(DRY);
        self.knobs = self.target;
        self.ramp = 0;
        self.active = self.target != DRY;
    }

    // Clear history before re-enabling a send, even if bypass and re-enable
    // arrived in the same audio quantum. Keep unrelated tails intact.
    fn reset_bypassed(&mut self, settings: Knobs) {
        let [delay, reverb, filter, highpass, bass, air, drive, compressor, chorus, flanger, ..] =
            settings;
        if delay == 0. {
            self.echo.clear();
        }
        if reverb == 0. {
            for line in &mut self.comb {
                line.clear();
            }
            for line in &mut self.scatter {
                line.clear();
            }
        }
        if filter == 0. {
            self.low = 0.;
        }
        if highpass == 0. {
            self.highpass = 0.;
        }
        if bass == 0. {
            self.bass = 0.;
        }
        if air == 0. {
            self.air = 0.;
        }
        if drive == 0. {
            self.previous = 0.;
        }
        if compressor == 0. {
            self.envelope = 0.;
        }
        if chorus == 0. {
            self.chorus.clear();
        }
        if flanger == 0. {
            self.flanger.clear();
        }
    }

    pub(super) fn set(&mut self, target: Knobs, ramp: u32) {
        if ramp != 0 && target == self.target {
            return;
        }
        self.reset_bypassed(self.target);
        self.target = target;
        self.ramp = ramp;
        if ramp == 0 {
            self.knobs = target;
        }
        self.active = target != DRY || self.knobs != DRY;
    }

    // Smooth live edits without changing a static mix or delaying a note.
    fn advance(&mut self) {
        if self.ramp == 1 {
            self.knobs = self.target;
            self.active = self.target != DRY;
        } else {
            let step = 1. / self.ramp as f32;
            for (x, y) in self.knobs.iter_mut().zip(self.target) {
                *x += (y - *x) * step;
            }
        }
        self.ramp -= 1;
    }

    pub(super) fn process(&mut self, mut x: f32, times: &Times, clock: f64) -> f32 {
        if !self.active {
            return x;
        }
        if self.ramp > 0 {
            self.advance();
        }
        let [delay, reverb, filter, highpass, bass, air, drive, compressor, chorus, flanger, tremolo, crush] =
            self.knobs;
        if highpass > 0. {
            let k = pole(20. + 1480. * highpass.powi(2), times.sr);
            x -= (highpass * 8.).min(1.) * low(&mut self.highpass, x, k);
        }
        if bass > 0. {
            x += bass * low(&mut self.bass, x, times.bass);
        }
        if air > 0. {
            x += air * (x - low(&mut self.air, x, times.air));
        }

        if drive > 0. {
            // Integrate x/sqrt(1+g²x²) between adjacent samples to reduce
            // aliasing. Rationalizing the difference avoids a 0/0 at DC.
            let g = 14. * drive;
            let norm = |v: f32| (1. + (g * v).powi(2)).sqrt();
            let saturated = norm(0.15) * (x + self.previous) / (norm(x) + norm(self.previous));
            self.previous = x;
            x += drive * (saturated - x);
        }
        if compressor > 0. {
            // RMS detector, soft knee near -19 dBFS and a 4:1 asymptote.
            // The control blends parallel compression with gentle makeup.
            let power = x * x;
            let k = if power > self.envelope {
                times.attack
            } else {
                times.release
            };
            self.envelope = flush_tail(self.envelope + (power - self.envelope) * k);
            let half = (1. / (1. + 80. * self.envelope)).sqrt();
            let gain = (half * half.sqrt()).sqrt();
            x *= 1. + compressor * (1.35 * gain - 1.);
        }
        if crush > 0. {
            let quantum = 1. / 2048. + crush.powi(3) / 16.;
            x += crush * ((x / quantum).round() * quantum - x);
        }

        if chorus > 0. || flanger > 0. || tremolo > 0. {
            // The clock counts sixteenths. A bar is one Q0.32 revolution.
            // Tempo changes and seeks therefore track the transport exactly.
            let phase = (clock * 268435456.) as u64 as u32;
            if chorus > 0. {
                let sway = sine(phase);
                let a = self.chorus.tap(times.ms * (13. + 2.6 * sway));
                let b = self.chorus.tap(times.ms * (18. - 2.1 * sway));
                self.chorus.push(x);
                x += 0.48 * chorus * (0.5 * (a + b) - x);
            }
            if flanger > 0. {
                let sweep = sine(phase.wrapping_add(1 << 30));
                let wet = self.flanger.tap(times.ms * (2.7 + 2.35 * sweep));
                self.flanger.push(x + 0.52 * flanger * wet);
                x += 0.4 * flanger * (wet - x);
            }
            if tremolo > 0. {
                let pulse = sine((phase << 3).wrapping_add(1 << 30));
                x *= 1. - 0.5 * tremolo * (1. - pulse);
            }
        }

        // Two independent sends followed by the original low-pass.
        let mut output = x;
        if delay > 0. {
            output += 0.65 * delay * self.echo.tick(x, times.delay, 0.35);
        }
        if reverb > 0. {
            let room = self.comb[0].tick(x, times.comb[0], 0.69)
                + self.comb[1].tick(x, times.comb[1], 0.62)
                + self.comb[2].tick(x, times.comb[2], 0.55);
            let scattered = self.scatter[0].allpass(room, times.scatter[0]);
            output += 0.22 * reverb * self.scatter[1].allpass(scattered, times.scatter[1]);
        }
        if filter > 0. {
            let alpha = 1. / (1. + filter.powi(3) * times.sr / (TAU * 180.));
            self.low = flush_tail(self.low + (output - self.low) * alpha);
            output = self.low;
        }
        output
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solo(slot: usize) -> Knobs {
        let mut knobs = DRY;
        knobs[slot] = 1.;
        knobs
    }

    #[test]
    fn equalizers_isolate_the_intended_bands_at_each_rate() {
        for sr in [44100., 48000., 96000.] {
            let times = Times::new(sr);
            let gain = |slot, hz: f32| {
                let mut fx = Effects::new();
                fx.set(solo(slot), 0);
                let n = sr as usize / 10;
                let mut power = 0.;
                for i in 0..2 * n {
                    let x = (TAU * hz * i as f32 / sr).sin();
                    let y = fx.process(x, &times, 0.);
                    if i >= n {
                        power += y * y;
                    }
                }
                (2. * power / n as f32).sqrt()
            };
            // High-pass removes rumble. Shelves leave the opposite band alone.
            assert!(gain(3, 40.) < 0.04 && gain(3, 12000.) > 0.99);
            assert!(gain(4, 40.) > 1.9 && gain(4, 12000.) < 1.01);
            assert!(gain(5, 40.) < 1.01 && gain(5, 12000.) > 1.8);
        }
    }

    #[test]
    fn drive_matches_nominal_level_and_compressor_recovers_after_peaks() {
        let times = Times::new(48000.);
        let mut fx = Effects::new();
        fx.set(solo(6), 0);
        for level in [-0.15, 0.15] {
            fx.process(level, &times, 0.);
            assert!((fx.process(level, &times, 0.) - level).abs() < 1e-6);
        }
        assert!(fx.process(1., &times, 0.) < 0.2);
        fx.set(solo(7), 0);
        let quiet = fx.process(0.02, &times, 0.);
        let onset = fx.process(0.7, &times, 0.);
        for _ in 0..4800 {
            fx.process(0.7, &times, 0.);
        }
        assert!(quiet > 0.02 && fx.process(0.7, &times, 0.) < onset / 2.);
        assert!(fx.process(0.02, &times, 0.) < quiet / 2.);
        for _ in 0..48000 {
            fx.process(0., &times, 0.);
        }
        assert!(fx.process(0.02, &times, 0.) > 0.99 * quiet);
    }

    #[test]
    fn modulation_follows_transport_and_fractional_delay_times() {
        let mut fx = Effects::new();
        let times = Times::new(48000.);
        fx.set(solo(10), 0);
        for step in 0..128 {
            let gain = fx.process(1., &times, step as f64);
            assert!((gain - (1 - step % 2) as f32).abs() < 1e-6);
        }
        for sr in [44100., 48000., 96000.] {
            let times = Times::new(sr);
            for (slot, ms, gain) in [(8, 13., 0.24), (9, 5.05, 0.4)] {
                fx.clear();
                fx.set(solo(slot), 0);
                fx.process(1., &times, 0.);
                let lag = ms * times.ms;
                for _ in 1..lag as usize {
                    assert_eq!(fx.process(0., &times, 0.), 0.);
                }
                let a = fx.process(0., &times, 0.);
                let b = fx.process(0., &times, 0.);
                assert!((a + b - gain).abs() < 1e-5);
                assert!((b / gain - lag.fract()).abs() < 1e-4);
            }
        }
    }

    #[test]
    fn live_edits_crossfade_from_crushed_to_modulated() {
        let times = Times::new(48000.);
        let mut fx = Effects::new();
        fx.set(solo(11), 0);
        assert_eq!(fx.process(0.11, &times, 0.), fx.process(0.13, &times, 0.));
        let mut last = 1.;
        for _ in 0..288 {
            // Repeated updates from other lanes must not restart this ramp.
            fx.set(solo(10), 288);
            let y = fx.process(1., &times, 1.);
            assert!((y - last).abs() < 0.05);
            last = y;
        }
        assert!(last < 1e-6);
    }

    #[test]
    fn stacked_effects_stay_finite_and_bypass_cannot_replay_old_samples() {
        let mut fx = Effects::new();
        for rate in [8000., 44100., 96000., 192000.] {
            let times = Times::new(rate);
            let wet = [1.; DRY.len()];
            fx.set(wet, 0);
            for i in 0..30000 {
                let y = fx.process((i as f32).sin(), &times, i as f64 * 8. / rate as f64);
                assert!(y.is_finite());
            }
            fx.set(DRY, 288);
            for _ in 0..288 {
                fx.process(0., &times, 0.);
            }
            assert!(!fx.active());
            assert_eq!(fx.process(-0.13, &times, 0.), -0.13);
            fx.set(wet, 0);
            for _ in 0..30000 {
                assert_eq!(fx.process(0., &times, 0.), 0.);
            }
        }
    }
}
