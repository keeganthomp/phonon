//! The pitched instruments: what each one's oscillators and filter do.

use super::noise::Bands;
use super::oscillator::{bent, saw, sine, wave, CYCLE, HALF};
use super::stereo::Stereo;
use super::voice::{Instrument::*, Voice};

const QUARTER: u32 = HALF / 2;

// A curve that leaves quiet sounds alone and rounds loud ones.
fn soften(x: f32) -> f32 {
    x / (1. + x * x).sqrt()
}

impl Voice {
    // Where the filter sits at this moment of a note, as cutoff and damping.
    // It follows the key, so low notes stay round and high ones keep their edge.
    pub(super) fn contour(&self, t: f32) -> Option<(f32, f32)> {
        let bright = self.brightness;
        let key = self.key;
        Some(match self.instrument {
            Pad => {
                let [_, color] = self.pad_shape(t);
                let sway = 1. + 0.16 * sine(self.drift);
                (key * (420. + 2300. * color * color) * sway, 1.5)
            }
            Bass => {
                let pluck = 1. / (1. + 11. * t).powi(2);
                (key * (330. + 620. * bright + 2900. * bright * pluck), 1.15)
            }
            Lead => {
                let open = 0.62 + 0.38 / (1. + 7. * t);
                (key * (900. + 5200. * bright * open), 1.2)
            }
            Pluck => {
                let pick = 1. / (1. + 9. * t).powi(2);
                (key * (380. + 7800. * bright * pick), 1.05)
            }
            Brass => {
                // Pressure builds before the bell opens, then settles back.
                let bloom = (t * 13.).min(1.) * (0.66 + 0.34 / (1. + 5. * t));
                (key * (360. + 4300. * bright * bloom), 1.45)
            }
            Keys(1) => {
                let open = 0.4 + 0.6 / (1. + 5. * t);
                (key * (480. + 4200. * bright * open), 1.25)
            }
            _ => return None,
        })
    }

    // Two saws, detuned either way, one in each ear. They start apart so an
    // attack never lands as a spike.
    #[inline(always)]
    fn pair(&self, p: u32, spread: u32, width: f32) -> Stereo {
        let sway = self.drift.wrapping_mul(spread);
        let apart = QUARTER.wrapping_mul(spread).wrapping_sub(HALF / 7);
        let left = saw(p.wrapping_add(sway).wrapping_add(apart), self.step);
        let right = saw(p.wrapping_sub(sway).wrapping_sub(apart), self.step);
        Stereo {
            mid: 0.5 * (left + right),
            side: 0.5 * width * (left - right),
        }
    }

    // Keep phase and frame local in the WASM voice loop at full polyphony.
    #[inline(always)]
    pub(super) fn pitched(&mut self, t: f32, noise: &Bands) -> Stereo {
        let p = self.phase;
        let bright = self.brightness;
        let width = self.width;
        // Two copies detuned either way, a quarter cycle from the center, are
        // cos(n(p+d)) + cos(n(p-d)). They sway between the ears without
        // changing the level in either, and cancel in mono.
        let sway = |n: u32, width: f32| {
            width
                * sine(p.wrapping_mul(n).wrapping_add(QUARTER))
                * sine(self.drift.wrapping_mul(n).wrapping_add(QUARTER))
        };
        let center = Stereo::center;
        let tone = match self.instrument {
            Pad => {
                // Five analog voices over a pure root.
                let [level, _] = self.pad_shape(t);
                let saws = 0.42 * center(saw(p, self.step))
                    + 0.72 * self.pair(p, 1, 0.9 * width)
                    + 0.5 * self.pair(p, 2, width);
                let root = Stereo {
                    mid: sine(p),
                    side: sway(1, 0.6 * width),
                };
                return 0.152 * level * (0.55 * root + self.filter.low(saws));
            }
            Bass => {
                // A solid sine carries the weight. The saw above it opens with
                // each pluck and keeps the line audible on small speakers.
                let edge = center(0.62 * saw(p, self.step)) + 0.34 * self.pair(p, 1, 0.12);
                let body = self.filter.low(edge);
                let root = sine(p);
                0.32 * (t * 330.).min(1.) / (1. + 0.5 * t)
                    * Stereo {
                        mid: soften(1.05 * root + 1.5 * body.mid),
                        side: body.side,
                    }
            }
            Lead => {
                // The player leans into a held note with a little vibrato.
                let lean = (2.4 * (t - 0.22)).clamp(0., 1.);
                let bend = 0.00018 * self.hz * lean * wave(5.4 * t);
                let p = p.wrapping_add_signed((bend * CYCLE) as i32);
                let saws = 0.6 * center(saw(p, self.step))
                    + 0.62 * self.pair(p, 1, width)
                    + 0.28 * center(sine(p));
                0.31 * (t * 145.).min(1.) * self.filter.low(saws)
            }
            Pluck => {
                let saws = 0.58 * center(saw(p, self.step)) + 0.66 * self.pair(p, 1, width);
                let string = 0.5 * center(sine(p)) + self.filter.low(saws);
                0.4 * (t * 620.).min(1.) / (1. + 3.1 * t).powi(2) * string
            }
            Brass => {
                let saws = 0.7 * center(saw(p, self.step)) + 0.6 * self.pair(p, 1, 0.85 * width);
                0.42 * (t * 33.).min(1.) * self.filter.low(saws)
            }
            Keys(1) => {
                // A pulse whose width breathes, hollow then full.
                let duty = HALF - (HALF as f32 * (0.28 + 0.14 * wave(0.7 * t))) as u32;
                let pulse = |p: u32| saw(p, self.step) - saw(p.wrapping_add(duty), self.step);
                let sway = self.drift;
                let (left, right) = (pulse(p.wrapping_add(sway)), pulse(p.wrapping_sub(sway)));
                let pulses = Stereo {
                    mid: 0.5 * (left + right),
                    side: 0.5 * width * (left - right),
                };
                0.19 * (t * 360.).min(1.) / (1. + 0.7 * t) * self.filter.low(pulses)
            }
            Keys(2) => {
                // Glass: a clear strike over two partials that ring on.
                let index = bright * (1.5 / (1. + 6. * t) + 0.12);
                let modulator = sine(self.frame.wrapping_mul((self.step as f32 * 3.5) as u32));
                let chime = sine(p.wrapping_mul(4)) * self.room_above(4.) / (1. + 9. * t);
                let bell = bent(p, index * modulator) + 0.16 * bright * chime;
                0.21 * (t * 700.).min(1.) / (1. + 1.3 * t)
                    * Stereo {
                        mid: bell,
                        side: sway(1, 0.6 * width) + 0.12 * sway(3, width),
                    }
            }
            _ => {
                // An electric piano. The tine bends the tone it rings beside, so
                // a hard strike barks and a soft one stays round.
                let bark = bright * bright * (1.25 / (1. + 5. * t) + 0.3) + 0.12;
                let reed = bent(p, bark * sine(p));
                let tine = sine(p.wrapping_mul(14)) * self.room_above(14.) / (1. + 24. * t);
                let bite = sine(p.wrapping_mul(3)) * bright / (1. + 15. * t);
                let hammer = 0.8 * bright / (1. + 170. * t).powi(2) * noise.wires;
                // The cabinet moves the sound gently between its two speakers.
                let mid = reed + 0.15 * bright * tine + 0.12 * bite;
                0.265 * (t * 420.).min(1.) / (1. + 1.45 * t)
                    * (Stereo {
                        mid,
                        side: 0.14 * wave(4.6 * t) * mid
                            + sway(1, 0.5 * width)
                            + 0.3 * bright * sway(2, width),
                    } + hammer)
            }
        };
        self.note.velocity * tone
    }

    // Fade a partial out before it reaches Nyquist and folds back.
    fn room_above(&self, partial: f32) -> f32 {
        (2. - 5. / CYCLE * self.step as f32 * partial).clamp(0., 1.)
    }
}
