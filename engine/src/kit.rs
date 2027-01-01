//! The drums. Each one is a struck body and a burst of noise with its own decay.

use super::noise::Bands;
use super::oscillator::{square, wave};
use super::stereo::Stereo;
use super::voice::{Instrument::*, Voice};

impl Voice {
    // The cymbals are cut from a wide band of metal.
    pub(super) fn cut(&self) -> Option<(f32, f32)> {
        matches!(self.instrument, Hat | OpenHat).then_some((5600., 1.3))
    }

    #[inline]
    pub(super) fn drum(&mut self, t: f32, n: &Bands) -> Stereo {
        let v = self.note.velocity;
        let center = Stereo::center;
        match self.instrument {
            Kick => {
                // A fast drop onto 50 Hz. Driving the body adds the harmonics that
                // small speakers can play, and the beater lands on top.
                let p = 50. * t + 2.9 * t / (0.011 + t);
                let body = 1.75 * wave(p) + 0.3 * v * wave(2. * p) / (1. + 24. * t);
                let punch = body / (1. + body * body).sqrt();
                let beater = v * wave(190. * t + 9. * t / (0.004 + t)) / (1. + 260. * t).powi(2);
                let click = 0.8 * v * n.wires.mid / (1. + 420. * t).powi(2);
                0.76 * center(0.94 * punch + 0.26 * beater + click)
            }
            Snare => {
                // Two shell modes, a hard crack, then wires that thin out.
                let p = 184. * t + 0.5 * t / (0.004 + t);
                let shell = 0.52 * wave(p) + 0.27 * wave(1.79 * p) + 0.1 * wave(2.65 * p);
                let crack = (0.5 + 0.7 * v) / (1. + 210. * t).powi(2);
                let wires = (1. / (1. + 7.5 * t)).powi(2);
                let snap = (crack + 0.86 * wires) * n.wires
                    + (0.4 * crack + (0.3 + 0.2 * v) * wires) * n.air;
                0.8 * (center(shell / (1. + 19. * t)) + snap)
            }
            Hat | OpenHat => {
                // Six clashing squares, the way an analog drum machine builds a
                // cymbal, with only the shimmer above 6 kHz kept.
                const RATES: [f32; 6] = [411., 609., 739., 1045., 1080., 1600.];
                let metal = RATES.map(|hz| square(hz * t)).iter().sum::<f32>();
                let (level, decay) = if self.instrument == Hat {
                    (0.7, 30.)
                } else {
                    (0.42, 5.)
                };
                let tone = self
                    .filter
                    .high(center(0.15 * (t * 4000.).min(1.) * metal) + 0.55 * n.air);
                level * (1. + 0.9 / (1. + 300. * t)) / (1. + decay * t) * tone
            }
            Clap => {
                // Several near-simultaneous palms, followed by a diffuse tail.
                let burst = |start: f32| {
                    if t < start {
                        0.
                    } else {
                        1. / (1. + 230. * (t - start))
                    }
                };
                let hands = 0.8 * burst(0.) + 0.86 * burst(0.0095) + burst(0.0205);
                let tail = 0.62 / (1. + 9. * t);
                (hands + tail) * (1.25 * n.body + 0.58 * n.wires + 0.12 * n.air)
            }
            Tom => {
                let p = 92. * t + 0.75 * t / (0.016 + t);
                let body = 1.1 * wave(p) + 0.34 * wave(p * 1.58) / (1. + 12. * t);
                let stick = 0.6 / (1. + 130. * t).powi(2);
                center(0.58 * body / (1. + 0.5 * body * body).sqrt()) + stick * n.wires
            }
            _ => {
                let ring = 0.34 * wave(615. * t) + 0.24 * wave(1594. * t) + 0.12 * wave(2230. * t);
                let stick = 0.7 / (1. + 165. * t) * n.wires;
                0.86 / (1. + 39. * t) * (center(ring) + stick)
            }
        }
    }
}
