//! Delay lines and one-pole filters shared by the inserts and the rooms.

use std::f32::consts::PI;

// Feedback can stall at subnormal amplitudes indefinitely after a note ends.
// Below -180 dBFS nothing is audible, so let every tail reach exact silence.
const FLOOR: f32 = 1e-9;

pub(super) fn flush_tail(x: f32) -> f32 {
    if x.abs() < FLOOR {
        0.
    } else {
        x
    }
}

// Clearing invalidates history in O(1). Unwritten samples read as silence,
// even if a lane is quickly re-enabled.
pub(super) struct Line<const N: usize> {
    samples: [f32; N],
    index: usize,
    full: bool,
}

impl<const N: usize> Line<N> {
    pub(super) const fn new() -> Self {
        Self {
            samples: [0.; N],
            index: 0,
            full: false,
        }
    }

    pub(super) fn clear(&mut self) {
        self.index = 0;
        self.full = false;
    }

    // The oldest sample, about to be overwritten.
    pub(super) fn read(&self) -> f32 {
        if self.full {
            self.samples[self.index]
        } else {
            0.
        }
    }

    pub(super) fn write(&mut self, input: f32, length: usize) {
        self.samples[self.index] = flush_tail(input);
        self.index += 1;
        if self.index >= length {
            self.index = 0;
            self.full = true;
        }
    }

    pub(super) fn push(&mut self, input: f32) {
        self.write(input, N);
    }

    // The modulation lines are powers of two. Interpolate adjacent samples
    // and treat unread history as silence, even on the first wrap.
    pub(super) fn tap(&self, delay: f32) -> f32 {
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

    pub(super) fn allpass(&mut self, input: f32, length: usize) -> f32 {
        let tap = self.read();
        self.write(input + 0.5 * tap, length);
        0.75 * tap - 0.5 * input
    }
}

// Trapezoidal one-pole. The input minus its low band gives a complementary
// high band; their sum stays exactly dry at unity gain.
pub(super) fn pole(hz: f32, sr: f32) -> f32 {
    PI * hz / (sr + PI * hz)
}

pub(super) fn low(state: &mut f32, x: f32, k: f32) -> f32 {
    let v = (x - *state) * k;
    let y = *state + v;
    *state = flush_tail(y + v);
    y
}
