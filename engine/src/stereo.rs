//! Voices speak in mid and side: what both ears share and how they differ.
//! Summing the two ears leaves the mid, so every sound survives one speaker.

use std::ops::{Add, Mul};

// Left and right, once a sound has reached its track.
pub(super) type Frame = [f32; 2];

#[derive(Clone, Copy, Default)]
pub(super) struct Stereo {
    pub mid: f32,
    pub side: f32,
}

impl Stereo {
    pub const fn center(mid: f32) -> Self {
        Self { mid, side: 0. }
    }

    // Positive leans left.
    pub fn pan(self, position: f32) -> Self {
        Self {
            side: self.side + position * self.mid,
            ..self
        }
    }
}

impl Add for Stereo {
    type Output = Self;
    fn add(self, other: Self) -> Self {
        Self {
            mid: self.mid + other.mid,
            side: self.side + other.side,
        }
    }
}

impl Mul<Stereo> for f32 {
    type Output = Stereo;
    fn mul(self, sound: Stereo) -> Stereo {
        Stereo {
            mid: self * sound.mid,
            side: self * sound.side,
        }
    }
}
