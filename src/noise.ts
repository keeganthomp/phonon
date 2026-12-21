// Padding around an automatic mic phrase, in milliseconds.
export const preRollMs = 120,
  decayMs = 90;

// Compare at roughly 8 kHz and exit on the first strong correlation.
// Hiss lacks a repeating waveform. Mains hum has very little movement.
export function roomNoise(block: Float32Array, sr: number, fullCycle = false) {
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
    // The first difference of a sinusoid has relative power ≈ (2πfΔt)².
    // Allow for the phase of 50/60 Hz interference in a 20 ms packet.
    if (
      lag === stride &&
      2 * error <= ((2 * Math.PI * 70 * stride) / sr) ** 2 * energy
    )
      return true;
    if (error > 1.2 * energy) separated = true;
    if (separated && error <= 0.36 * energy) return false;
  }
  return true;
}
