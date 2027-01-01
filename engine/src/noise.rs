//! One deterministic noise, split into the bands that drums and hammers use.

use super::stereo::Stereo;
use super::TAU;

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
    pub(super) body: Stereo,
    pub(super) wires: Stereo,
    pub(super) air: Stereo,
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
