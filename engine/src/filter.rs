//! One resonant low-pass and one high-pass per voice, over both mid and side.

use super::delay::flush_tail;
use super::stereo::Stereo;
use std::f32::consts::PI;

// Two integrators of a trapezoidal state-variable section. It stays stable
// while its cutoff sweeps, unlike a direct-form filter.
#[derive(Clone, Copy)]
struct Section([f32; 2]);

#[derive(Clone, Copy)]
pub(super) struct Filter {
    damping: f32,
    gains: [f32; 3],
    mid: [Section; 2],
    side: [Section; 2],
}

impl Section {
    // Returns the low and band outputs.
    #[inline(always)]
    fn tick(&mut self, x: f32, [a, b, c]: [f32; 3]) -> [f32; 2] {
        let [first, second] = self.0;
        let rest = x - second;
        let band = a * first + b * rest;
        let low = second + b * first + c * rest;
        self.0 = [flush_tail(2. * band - first), flush_tail(2. * low - second)];
        [low, band]
    }
}

impl Filter {
    pub(super) const EMPTY: Self = Self {
        damping: 0.,
        gains: [0.; 3],
        mid: [Section([0.; 2]); 2],
        side: [Section([0.; 2]); 2],
    };

    // Damping 2 has no resonance. Below 1 the cutoff starts to sing.
    pub(super) fn tune(&mut self, hz: f32, damping: f32, dt: f32) {
        let g = (PI * (hz * dt).min(0.45)).tan();
        let a = 1. / (1. + g * (g + damping));
        self.damping = damping;
        self.gains = [a, g * a, g * g * a];
    }

    // Four poles, like the ladder in a classic synthesizer.
    #[inline(always)]
    pub(super) fn low(&mut self, x: Stereo) -> Stereo {
        let run = |sections: &mut [Section; 2], x| {
            let [first, second] = sections;
            second.tick(first.tick(x, self.gains)[0], self.gains)[0]
        };
        Stereo {
            mid: run(&mut self.mid, x.mid),
            side: run(&mut self.side, x.side),
        }
    }

    #[inline(always)]
    pub(super) fn high(&mut self, x: Stereo) -> Stereo {
        let run = |sections: &mut [Section; 2], mut x| {
            for section in sections {
                let [low, band] = section.tick(x, self.gains);
                x -= self.damping * band + low;
            }
            x
        };
        Stereo {
            mid: run(&mut self.mid, x.mid),
            side: run(&mut self.side, x.side),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::TAU;

    fn gain(pass: fn(&mut Filter, Stereo) -> Stereo, hz: f32, sr: f32) -> f32 {
        let mut filter = Filter::EMPTY;
        filter.tune(1000., 1.4, 1. / sr);
        let n = sr as usize / 10;
        let power: f32 = (0..2 * n)
            .map(|i| {
                pass(
                    &mut filter,
                    Stereo::center((TAU * hz * i as f32 / sr).sin()),
                )
                .mid
            })
            .skip(n)
            .map(|y| y * y)
            .sum();
        (2. * power / n as f32).sqrt()
    }

    #[test]
    fn passes_one_side_of_the_cutoff_at_every_rate() {
        for sr in [44100., 48000., 96000., 192000.] {
            assert!((gain(Filter::low, 100., sr) - 1.).abs() < 0.02);
            assert!(gain(Filter::low, 8000., sr) < 0.001);
            assert!((gain(Filter::high, 10000., sr) - 1.).abs() < 0.02);
            assert!(gain(Filter::high, 125., sr) < 0.001);
        }
    }
}
