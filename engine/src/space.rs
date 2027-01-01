//! The two rooms: a hall on each track's reverb send, and the early
//! reflections that place the whole mix in front of the listener.

use super::delay::{flush_tail, low, pole, Line};
use super::effects::Times;
use super::oscillator::{sine, CYCLE};
use super::{Frame, LANES};

const HALL: usize = 8;

// Times fit the lines at 96 kHz and shorten above that rate.
pub(super) struct HallTimes {
    length: [f32; HALL],
    sway: f32,
    turn: u32,
    early: usize,
    feedback: [f32; HALL],
    scatter: [[usize; 2]; 2],
    damping: f32,
    rumble: f32,
}

impl HallTimes {
    pub(super) fn new(sr: f32, space: f32) -> Self {
        // Mutually detuned, so no echo pattern repeats within the tail.
        const MS: [f32; HALL] = [29.7, 36.1, 41.3, 46.9, 53.3, 60.7, 68.9, 77.9];
        // A studio plate at one end, a cathedral at the other.
        let decay = 1.7 + 3.1 * space;
        let samples = |ms: f32| (ms * sr.min(96000.) * 0.001) as usize;
        Self {
            length: MS.map(|ms| ms * sr.min(96000.) * 0.001),
            sway: 0.00022 * sr.min(96000.),
            turn: (0.37 / sr * CYCLE) as u32,
            early: samples(16. + 14. * space),
            feedback: MS.map(|ms| 0.001_f32.powf(ms * 0.001 / decay)),
            scatter: [[5.1, 1.7], [4.7, 2.1]].map(|pair| pair.map(samples)),
            damping: pole(5200., sr),
            rumble: pole(140., sr),
        }
    }
}

// Eight cross-fed lines. Each ear sums them with its own signs, so the tail
// arrives from every direction at once. The ears feed separate halves.
pub(super) struct Hall {
    lines: [Line<8192>; HALL],
    early: [Line<3072>; 2],
    phase: u32,
    damped: [f32; HALL],
    scatter: [[Line<512>; 2]; 2],
    rumble: Frame,
}

impl Hall {
    pub(super) const fn new() -> Self {
        Self {
            lines: [const { Line::new() }; HALL],
            early: [const { Line::new() }; 2],
            phase: 0,
            damped: [0.; HALL],
            scatter: [const { [const { Line::new() }; 2] }; 2],
            rumble: [0.; 2],
        }
    }

    pub(super) fn clear(&mut self) {
        self.lines.iter_mut().for_each(Line::clear);
        self.early.iter_mut().for_each(Line::clear);
        self.phase = 0;
        self.scatter.iter_mut().flatten().for_each(Line::clear);
        self.damped = [0.; HALL];
        self.rumble = [0.; 2];
    }

    pub(super) fn process(&mut self, input: Frame, times: &HallTimes) -> Frame {
        let mut sent = [0.; 2];
        for ear in 0..2 {
            // Keep the low end tight and out of the tail.
            let x = input[ear] - low(&mut self.rumble[ear], input[ear], times.rumble);
            // A short gap before the tail leaves the attack in front of it.
            let early = self.early[ear].read();
            self.early[ear].write(x, times.early);
            let x = early;
            let [first, second] = &mut self.scatter[ear];
            let [a, b] = times.scatter[ear];
            sent[ear] = second.allpass(first.allpass(x, a), b);
        }
        let mut output = [0.; 2];
        let mut sum = 0.;
        self.phase = self.phase.wrapping_add(times.turn);
        for (i, (line, damped)) in self.lines.iter().zip(&mut self.damped).enumerate() {
            // Every wall drifts a little, each at its own point in the cycle, so
            // the tail shimmers where fixed ones would ring like metal.
            let sway = sine(self.phase.wrapping_add((i as u32) << 29));
            let back = line.tap(times.length[i] + times.sway * sway);
            *damped = flush_tail(*damped + 2. * times.damping * (back - *damped));
            sum += *damped;
            output[0] += if i & 1 == 0 { *damped } else { -*damped };
            output[1] += if i & 2 == 0 { *damped } else { -*damped };
        }
        // A Householder reflection feeds every line into all the others
        // without adding or losing energy.
        let shared = sum * 2. / HALL as f32;
        for (i, line) in self.lines.iter_mut().enumerate() {
            let returned = times.feedback[i] * (self.damped[i] - shared);
            line.push(sent[i / 4] + returned);
        }
        output
    }
}

// How much of each track reaches the walls. Bass stays dry and centered. An
// echo under a held note pulls it toward one ear, so drums get the most.
const SENDS: [f32; LANES] = [0.5, 0.3, 0., 0.9, 0.5];
const WALLS: [(f32, f32); 5] = [
    (7.3, 0.23),
    (12.9, -0.2),
    (19.7, 0.17),
    (28.1, -0.13),
    (37.9, 0.1),
];

// Short echoes that reach the two ears with opposite polarity. They widen
// and deepen the mix, and cancel exactly when it plays through one speaker.
pub(super) struct Room {
    line: Line<4096>,
    lows: f32,
}

impl Room {
    pub(super) const fn new() -> Self {
        Self {
            line: Line::new(),
            lows: 0.,
        }
    }

    pub(super) fn clear(&mut self) {
        self.line.clear();
        self.lows = 0.;
    }

    pub(super) fn send(lane: usize) -> f32 {
        SENDS[lane]
    }

    // Returns the difference between the ears.
    pub(super) fn process(&mut self, sent: f32, times: &Times) -> f32 {
        self.line.push(sent - low(&mut self.lows, sent, times.wall));
        WALLS
            .iter()
            .map(|(at, gain)| gain * self.line.tap(at * times.ms))
            .sum()
    }
}
