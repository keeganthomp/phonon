//! Fixed-memory stereo inserts and parallel ambience sends for one track.

use super::delay::{flush_tail, low, pole, Line};
use super::oscillator::sine;
use super::space::{Hall, HallTimes};
use super::{Frame, TAU};

pub(super) type Knobs = [f32; 12];
pub(super) const DRY: Knobs = [0.; 12];

// Fixed capacity at 96 kHz, with shorter times above that rate.
pub(super) struct Times {
    sr: f32,
    pub(super) ms: f32,
    bass: f32,
    air: f32,
    pub(super) wall: f32,
    attack: f32,
    release: f32,
    pub(super) grip: f32,
    pub(super) let_go: f32,
    pub(super) glide: f32,
    echo: f32,
    echo_dark: f32,
    echo_thin: f32,
    hall: HallTimes,
}

impl Times {
    pub(super) fn new(sr: f32, step_seconds: f32, space: f32) -> Self {
        Self {
            sr,
            ms: sr.min(96000.) * 0.001,
            bass: pole(150., sr),
            air: pole(6000., sr),
            wall: pole(520., sr),
            attack: 1. / (1. + sr * 0.008),
            release: 1. / (1. + sr * 0.110),
            grip: 1. / (1. + sr * 0.014),
            let_go: 1. / (1. + sr * 0.18),
            glide: 1. / (1. + sr * 0.03),
            echo: echo_seconds(step_seconds) * sr.min(96000.),
            echo_dark: pole(3800., sr),
            echo_thin: pole(220., sr),
            hall: HallTimes::new(sr, space),
        }
    }
}

// Echoes land on the beat: a dotted eighth, or the longest simpler division
// that fits half a second.
fn echo_seconds(step: f32) -> f32 {
    [3., 2., 1.5]
        .map(|steps| steps * step)
        .into_iter()
        .find(|seconds| *seconds <= 0.5)
        .unwrap_or(step)
        .min(0.5)
}

// Integrate x/sqrt(1+g²x²) between adjacent samples to reduce aliasing.
// Rationalizing the difference avoids a 0/0 at DC. A nominal level of 0.15
// passes unchanged.
pub(super) fn saturate(frame: Frame, previous: &mut Frame, g: f32, amount: f32) -> Frame {
    let norm = |v: f32| (1. + (g * v).powi(2)).sqrt();
    let nominal = norm(0.15);
    let mut output = frame;
    for (x, previous) in output.iter_mut().zip(previous) {
        let saturated = nominal * (*x + *previous) / (norm(*x) + norm(*previous));
        *previous = *x;
        *x += amount * (saturated - *x);
    }
    output
}

pub(super) struct Effects {
    knobs: Knobs,
    target: Knobs,
    ramp: u32,
    active: bool,
    highpass: Frame,
    bass: Frame,
    air: Frame,
    previous: Frame,
    envelope: f32,
    chorus: [Line<2048>; 2],
    flanger: [Line<512>; 2],
    low: Frame,
    echo: [Line<65536>; 2],
    echo_time: f32,
    echo_dark: Frame,
    echo_thin: Frame,
    hall: Hall,
}

impl Effects {
    pub(super) const fn new() -> Self {
        Self {
            knobs: DRY,
            target: DRY,
            ramp: 0,
            active: false,
            highpass: [0.; 2],
            bass: [0.; 2],
            air: [0.; 2],
            previous: [0.; 2],
            envelope: 0.,
            chorus: [const { Line::new() }; 2],
            flanger: [const { Line::new() }; 2],
            low: [0.; 2],
            echo: [const { Line::new() }; 2],
            echo_time: 0.,
            echo_dark: [0.; 2],
            echo_thin: [0.; 2],
            hall: Hall::new(),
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
            self.echo.iter_mut().for_each(Line::clear);
            self.echo_time = 0.;
            self.echo_dark = [0.; 2];
            self.echo_thin = [0.; 2];
        }
        if reverb == 0. {
            self.hall.clear();
        }
        if filter == 0. {
            self.low = [0.; 2];
        }
        if highpass == 0. {
            self.highpass = [0.; 2];
        }
        if bass == 0. {
            self.bass = [0.; 2];
        }
        if air == 0. {
            self.air = [0.; 2];
        }
        if drive == 0. {
            self.previous = [0.; 2];
        }
        if compressor == 0. {
            self.envelope = 0.;
        }
        if chorus == 0. {
            self.chorus.iter_mut().for_each(Line::clear);
        }
        if flanger == 0. {
            self.flanger.iter_mut().for_each(Line::clear);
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

    pub(super) fn process(&mut self, mut frame: Frame, times: &Times, clock: f64) -> Frame {
        if !self.active {
            return frame;
        }
        if self.ramp > 0 {
            self.advance();
        }
        let [delay, reverb, filter, highpass, bass, air, drive, compressor, chorus, flanger, tremolo, crush] =
            self.knobs;
        if highpass > 0. {
            let k = pole(20. + 1480. * highpass.powi(2), times.sr);
            for (x, state) in frame.iter_mut().zip(&mut self.highpass) {
                *x -= (highpass * 8.).min(1.) * low(state, *x, k);
            }
        }
        if bass > 0. {
            for (x, state) in frame.iter_mut().zip(&mut self.bass) {
                *x += bass * low(state, *x, times.bass);
            }
        }
        if air > 0. {
            for (x, state) in frame.iter_mut().zip(&mut self.air) {
                *x += air * (*x - low(state, *x, times.air));
            }
        }

        if drive > 0. {
            frame = saturate(frame, &mut self.previous, 14. * drive, drive);
        }
        if compressor > 0. {
            // RMS detector, soft knee near -19 dBFS and a 4:1 asymptote.
            // The control blends parallel compression with gentle makeup.
            // Both ears share one gain so the image never leans.
            let power = 0.5 * (frame[0] * frame[0] + frame[1] * frame[1]);
            let k = if power > self.envelope {
                times.attack
            } else {
                times.release
            };
            self.envelope = flush_tail(self.envelope + (power - self.envelope) * k);
            let half = (1. / (1. + 80. * self.envelope)).sqrt();
            let gain = (half * half.sqrt()).sqrt();
            frame = frame.map(|x| x * (1. + compressor * (1.35 * gain - 1.)));
        }
        if crush > 0. {
            let quantum = 1. / 2048. + crush.powi(3) / 16.;
            frame = frame.map(|x| x + crush * ((x / quantum).round() * quantum - x));
        }

        if chorus > 0. || flanger > 0. || tremolo > 0. {
            // The clock counts sixteenths. A bar is one Q0.32 revolution.
            // Tempo changes and seeks therefore track the transport exactly.
            let phase = (clock * 268435456.) as u64 as u32;
            if chorus > 0. {
                // One moving copy per ear, swaying in opposite directions.
                let sway = sine(phase);
                let delays = [13. + 2.6 * sway, 18. - 2.1 * sway];
                for ((x, line), ms) in frame.iter_mut().zip(&mut self.chorus).zip(delays) {
                    let wet = line.tap(times.ms * ms);
                    line.push(*x);
                    *x += 0.48 * chorus * (wet - *x);
                }
            }
            if flanger > 0. {
                let sweep = sine(phase.wrapping_add(1 << 30));
                for ((x, line), turn) in frame.iter_mut().zip(&mut self.flanger).zip([1., -1.]) {
                    let wet = line.tap(times.ms * (2.7 + 2.35 * turn * sweep));
                    line.push(*x + 0.52 * flanger * wet);
                    *x += 0.4 * flanger * (wet - *x);
                }
            }
            if tremolo > 0. {
                let pulse = sine((phase << 3).wrapping_add(1 << 30));
                frame = frame.map(|x| x * (1. - 0.5 * tremolo * (1. - pulse)));
            }
        }

        // Two independent sends followed by the original low-pass.
        let mut output = frame;
        if delay > 0. {
            // Glide to a new tempo like a tape head, without a click.
            let apart = times.echo - self.echo_time;
            if self.echo_time == 0. || apart.abs() < 0.01 {
                self.echo_time = times.echo;
            } else {
                self.echo_time += apart * times.glide;
            }
            // The echo enters on the left and bounces between the ears. Each
            // bounce loses some top and bottom, so repeats sink behind the part.
            let taps = [0, 1].map(|ear| {
                let tap = self.echo[ear].tap(self.echo_time);
                let warm = low(&mut self.echo_dark[ear], tap, times.echo_dark);
                warm - low(&mut self.echo_thin[ear], warm, times.echo_thin)
            });
            self.echo[0].push(0.5 * (frame[0] + frame[1]) + 0.42 * taps[1]);
            self.echo[1].push(0.85 * taps[0]);
            for (ear, x) in output.iter_mut().enumerate() {
                *x += delay * (0.7 * taps[ear] + 0.25 * taps[1 - ear]);
            }
        }
        if reverb > 0. {
            let tail = self.hall.process(frame, &times.hall);
            for (x, wet) in output.iter_mut().zip(tail) {
                *x += 0.3 * reverb * wet;
            }
        }
        if filter > 0. {
            let alpha = 1. / (1. + filter.powi(3) * times.sr / (TAU * 180.));
            for (x, state) in output.iter_mut().zip(&mut self.low) {
                *state = flush_tail(*state + (*x - *state) * alpha);
                *x = *state;
            }
        }
        output
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // A sixteenth at 120 BPM.
    const STEP: f32 = 0.125;

    // Feed both ears the same signal and listen on the left.
    fn left(fx: &mut Effects, x: f32, times: &Times, clock: f64) -> f32 {
        fx.process([x; 2], times, clock)[0]
    }

    fn solo(slot: usize) -> Knobs {
        let mut knobs = DRY;
        knobs[slot] = 1.;
        knobs
    }

    #[test]
    fn equalizers_isolate_the_intended_bands_at_each_rate() {
        for sr in [44100., 48000., 96000.] {
            let times = Times::new(sr, STEP, 0.);
            let gain = |slot, hz: f32| {
                let mut fx = Effects::new();
                fx.set(solo(slot), 0);
                let n = sr as usize / 10;
                let mut power = 0.;
                for i in 0..2 * n {
                    let x = (TAU * hz * i as f32 / sr).sin();
                    let y = left(&mut fx, x, &times, 0.);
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
        let times = Times::new(48000., STEP, 0.);
        let mut fx = Effects::new();
        fx.set(solo(6), 0);
        for level in [-0.15, 0.15] {
            left(&mut fx, level, &times, 0.);
            assert!((left(&mut fx, level, &times, 0.) - level).abs() < 1e-6);
        }
        assert!(left(&mut fx, 1., &times, 0.) < 0.2);
        fx.set(solo(7), 0);
        let quiet = left(&mut fx, 0.02, &times, 0.);
        let onset = left(&mut fx, 0.7, &times, 0.);
        for _ in 0..4800 {
            left(&mut fx, 0.7, &times, 0.);
        }
        assert!(quiet > 0.02 && left(&mut fx, 0.7, &times, 0.) < onset / 2.);
        assert!(left(&mut fx, 0.02, &times, 0.) < quiet / 2.);
        for _ in 0..48000 {
            left(&mut fx, 0., &times, 0.);
        }
        assert!(left(&mut fx, 0.02, &times, 0.) > 0.99 * quiet);
    }

    #[test]
    fn modulation_follows_transport_and_fractional_delay_times() {
        let mut fx = Effects::new();
        let times = Times::new(48000., STEP, 0.);
        fx.set(solo(10), 0);
        for step in 0..128 {
            let gain = left(&mut fx, 1., &times, step as f64);
            assert!((gain - (1 - step % 2) as f32).abs() < 1e-6);
        }
        for sr in [44100., 48000., 96000.] {
            let times = Times::new(sr, STEP, 0.);
            for (slot, ms, gain) in [(8, 13., 0.48), (9, 5.05, 0.4)] {
                fx.clear();
                fx.set(solo(slot), 0);
                left(&mut fx, 1., &times, 0.);
                let lag = ms * times.ms;
                for _ in 1..lag as usize {
                    assert_eq!(left(&mut fx, 0., &times, 0.), 0.);
                }
                let a = left(&mut fx, 0., &times, 0.);
                let b = left(&mut fx, 0., &times, 0.);
                assert!((a + b - gain).abs() < 1e-5);
                assert!((b / gain - lag.fract()).abs() < 1e-4);
            }
        }
    }

    #[test]
    fn live_edits_crossfade_from_crushed_to_modulated() {
        let times = Times::new(48000., STEP, 0.);
        let mut fx = Effects::new();
        fx.set(solo(11), 0);
        assert_eq!(
            left(&mut fx, 0.11, &times, 0.),
            left(&mut fx, 0.13, &times, 0.)
        );
        let mut last = 1.;
        for _ in 0..288 {
            // Repeated updates from other lanes must not restart this ramp.
            fx.set(solo(10), 288);
            let y = left(&mut fx, 1., &times, 1.);
            assert!((y - last).abs() < 0.05);
            last = y;
        }
        assert!(last < 1e-6);
    }

    #[test]
    fn stacked_effects_stay_finite_and_bypass_cannot_replay_old_samples() {
        let mut fx = Effects::new();
        for rate in [8000., 44100., 96000., 192000.] {
            let times = Times::new(rate, STEP, 0.);
            let wet = [1.; DRY.len()];
            fx.set(wet, 0);
            for i in 0..30000 {
                let y = left(
                    &mut fx,
                    (i as f32).sin(),
                    &times,
                    i as f64 * 8. / rate as f64,
                );
                assert!(y.is_finite());
            }
            fx.set(DRY, 288);
            for _ in 0..288 {
                left(&mut fx, 0., &times, 0.);
            }
            assert!(!fx.active());
            assert_eq!(left(&mut fx, -0.13, &times, 0.), -0.13);
            fx.set(wet, 0);
            for _ in 0..30000 {
                assert_eq!(left(&mut fx, 0., &times, 0.), 0.);
            }
        }
    }
}
