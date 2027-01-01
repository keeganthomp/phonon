//! What happens to the whole mix: the kick makes room for itself, a
//! compressor holds the parts together, and tape rounds off the peaks.

use super::delay::flush_tail;
use super::effects::{saturate, Times};
use super::{Frame, LANES};

// One complete setting, sent by schedule.ts in this order.
#[repr(C)]
#[derive(Clone, Copy, PartialEq)]
pub struct Finish {
    pub duck: f32,
    pub glue: f32,
    pub tape: f32,
    pub space: f32,
    pub lift: f32,
}

impl Finish {
    // Nothing added. Lift is measured from unity, so this is all zeros.
    pub const RAW: Self = Self {
        duck: 0.,
        glue: 0.,
        tape: 0.,
        space: 0.,
        lift: 0.,
    };

    fn approach(&mut self, target: Self, k: f32) {
        let knobs = [
            (&mut self.duck, target.duck),
            (&mut self.glue, target.glue),
            (&mut self.tape, target.tape),
            (&mut self.lift, target.lift),
        ];
        for (x, y) in knobs {
            *x += (y - *x) * k;
            if (y - *x).abs() < 1e-4 {
                *x = y;
            }
        }
        self.space = target.space;
    }
}

// How far each track steps aside for a kick. The low end moves the most.
const YIELDS: [f32; LANES] = [0.45, 0.9, 1., 0., 0.4];

pub(super) struct Master {
    finish: Finish,
    target: Finish,
    hit: f32,
    age: f32,
    dip: f32,
    envelope: f32,
    previous: Frame,
}

impl Master {
    pub(super) const fn new() -> Self {
        Self {
            finish: Finish::RAW,
            target: Finish::RAW,
            hit: 0.,
            age: 0.,
            dip: 0.,
            envelope: 0.,
            previous: [0.; 2],
        }
    }

    pub(super) fn clear(&mut self) {
        *self = Self {
            target: self.target,
            finish: self.target,
            ..Self::new()
        };
    }

    pub(super) fn set(&mut self, finish: Finish) {
        self.target = finish;
    }

    pub(super) fn space(&self) -> f32 {
        self.target.space
    }

    pub(super) fn kick(&mut self, velocity: f32) {
        self.hit = velocity;
        self.age = 0.;
    }

    // How deep the dip is on this sample. It opens in a few milliseconds and
    // recovers over most of a beat, so it reads as groove, not as a gap.
    pub(super) fn dip(&mut self, dt: f32, step_seconds: f32) -> f32 {
        if self.hit == 0. && self.dip == 0. {
            return 0.;
        }
        let left = (1. - self.age / (2.6 * step_seconds)).max(0.);
        let goal = self.hit * left * left * (3. - 2. * left);
        self.age += dt;
        if left == 0. {
            self.hit = 0.;
        }
        self.dip = flush_tail(self.dip + (goal - self.dip) * (dt / 0.003).min(1.));
        self.dip
    }

    pub(super) fn yields(&self, lane: usize) -> f32 {
        self.finish.duck * YIELDS[lane]
    }

    pub(super) fn process(&mut self, mut frame: Frame, times: &Times) -> Frame {
        if self.finish != self.target {
            self.finish.approach(self.target, times.glide);
        }
        let Finish {
            glue, tape, lift, ..
        } = self.finish;
        if glue > 0. {
            // Slow enough to breathe with the beat. Both ears share the gain.
            let power = 0.5 * (frame[0] * frame[0] + frame[1] * frame[1]);
            let k = if power > self.envelope {
                times.grip
            } else {
                times.let_go
            };
            self.envelope = flush_tail(self.envelope + (power - self.envelope) * k);
            let gain = (1. / (1. + 40. * self.envelope)).sqrt().sqrt();
            frame = frame.map(|x| x * (1. + glue * (1.3 * gain - 1.)));
        }
        frame = frame.map(|x| x * (1. + lift));
        if tape > 0. {
            frame = saturate(frame, &mut self.previous, 2.2, tape);
        }
        frame.map(limit)
    }
}

// Exact up to a loud level, then a smooth knee that never reaches full scale.
// live-worklet.js applies the same curve to what the player adds.
const KNEE: f32 = 0.7;
pub(super) fn limit(x: f32) -> f32 {
    let over = x.abs() - KNEE;
    if over > 0. {
        (KNEE + over / (1. + over / (1. - KNEE))).copysign(x)
    } else {
        x
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DT: f32 = 1. / 48000.;

    #[test]
    fn the_limit_is_exact_when_quiet_and_never_clips() {
        for x in [0., 0.3, -0.7] {
            assert_eq!(limit(x), x);
        }
        assert!(limit(0.701) < 0.701 && limit(0.701) > 0.7);
        for x in [1., -4., 1e6] {
            assert!(limit(x).abs() <= 1. && limit(x) * x > 0.);
        }
    }

    #[test]
    fn a_kick_makes_room_without_a_click_and_lets_go() {
        let mut master = Master::new();
        assert_eq!(master.dip(DT, 0.125), 0.);
        master.kick(1.);
        let (mut last, mut deepest) = (0., 0_f32);
        for i in 0..48000 {
            if i == 9600 {
                master.kick(1.);
            }
            let dip = master.dip(DT, 0.125);
            assert!((dip - last).abs() < 0.01);
            deepest = deepest.max(dip);
            last = dip;
        }
        assert!(deepest > 0.85 && last == 0.);
    }
}
