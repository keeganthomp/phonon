// Padding around an automatic mic phrase, in milliseconds.
export const preRollMs = 120,
  decayMs = 90;

// Hiss lacks a repeating waveform. Compare at roughly 8 kHz and exit
// on the first strong correlation. Most hums pass on the first lag,
// brighter vowels and whistles within one or two cycles.
export function diffuse(block: Float32Array, sr: number, fullCycle = false) {
  const stride = Math.max(1, Math.round(sr / 8000));
  // For a quiet entrance, a smooth edge alone is insufficient. Require
  // the waveform to swing away before correlating again.
  let separated = !fullCycle;
  for (let lag = stride; lag <= block.length / 2; lag += stride) {
    let energy = 0,
      error = 0;
    for (let i = lag; i < block.length; i += stride) {
      const a = block[i],
        b = block[i - lag],
        d = a - b;
      energy += a * a + b * b;
      error += d * d;
    }
    if (error > 1.2 * energy) separated = true;
    if (separated && error <= 0.36 * energy) return false;
  }
  return true;
}
