//! Periodic sources. Phases are whole cycles in Q0.32, so they wrap for free.

pub(super) const CYCLE: f32 = 4294967296.;
pub(super) const HALF: u32 = 1 << 31;

// A Q0.32 cycle uses 12 bits for the table and 20 for interpolation.
// Precompute each slope per phase unit so every partial needs just
// two adjacent loads, a multiply and an add in the render loop.
const SEGMENT: u32 = 1 << 20;
static SINE: [[f32; 2]; 4096] = {
    let table: [f32; 4097] = include!(concat!(env!("OUT_DIR"), "/sine.rs"));
    let mut segments = [[0.; 2]; 4096];
    let mut i = 0;
    while i < segments.len() {
        segments[i] = [table[i], (table[i + 1] - table[i]) / SEGMENT as f32];
        i += 1;
    }
    segments
};

#[inline(always)]
pub(super) fn sine(phase: u32) -> f32 {
    let [value, slope] = SINE[(phase / SEGMENT) as usize];
    value + slope * (phase % SEGMENT) as f32
}

// A sine bent by another signal, in radians.
#[inline(always)]
pub(super) fn bent(phase: u32, radians: f32) -> f32 {
    sine(phase.wrapping_add_signed((radians * (CYCLE / super::TAU)) as i32))
}

#[inline]
pub(super) fn wave(cycles: f32) -> f32 {
    // Convert to Q32.32, then drop whole cycles to wrap the phase.
    sine((cycles * CYCLE) as u64 as u32)
}

// A naive square. Only for metal, where a high-pass hides its aliases.
#[inline]
pub(super) fn square(cycles: f32) -> f32 {
    if (cycles * CYCLE) as u64 as u32 & HALF == 0 {
        1.
    } else {
        -1.
    }
}

// A sawtooth from zero. Its jump is rounded over the two samples around it,
// which keeps the harmonics but folds far less of them back as noise.
#[inline(always)]
pub(super) fn saw(phase: u32, step: u32) -> f32 {
    let phase = phase.wrapping_add(HALF);
    let x = 2. / CYCLE * phase as f32 - 1.;
    if phase < step {
        let t = phase as f32 / step as f32 - 1.;
        x + t * t
    } else if phase > step.wrapping_neg() {
        let t = phase.wrapping_neg() as f32 / step as f32 - 1.;
        x - t * t
    } else {
        x
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    #[test]
    fn sine_accuracy() {
        for p in (0..u32::MAX).step_by(65537) {
            assert!((sine(p) - ((p as f64) * TAU / 4294967296.).sin() as f32).abs() < 0.000001);
        }
    }

    #[test]
    fn a_rounded_saw_folds_back_less_than_a_plain_one() {
        // 3 kHz at 48 kHz. Every alias of an off-grid pitch lands between harmonics.
        let (n, cycles) = (4096, 257);
        let step = ((cycles as f64 / n as f64) * 4294967296.) as u32;
        let alias = |f: &dyn Fn(u32) -> f32| -> f64 {
            (1..cycles)
                .map(|bin| {
                    let (mut re, mut im) = (0., 0.);
                    for i in 0..n {
                        let x = f(step.wrapping_mul(i)) as f64;
                        let turn = TAU * (bin * i % n) as f64 / n as f64;
                        re += x * turn.cos();
                        im += x * turn.sin();
                    }
                    re * re + im * im
                })
                .sum()
        };
        let plain = alias(&|p| 2. / CYCLE * p.wrapping_add(HALF) as f32 - 1.);
        assert!(alias(&|p| saw(p, step)) < 0.05 * plain);
    }
}
