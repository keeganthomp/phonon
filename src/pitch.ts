// A reduced sample rate keeps pitch search independent of the device sample rate.
// Retain original-rate spectral information for consonants and drum transients.
export function contour(input: Float32Array, sr: number, noisy: boolean) {
  const stride = Math.max(1, Math.floor(sr / 8000)),
    rate = sr / stride;
  const signal = new Float32Array(Math.floor(input.length / stride));
  let dc = 0,
    low = 0;
  for (let i = 0, k = 0; i < signal.length; i++) {
    let sum = 0;
    for (let j = 0; j < stride; j++) sum += input[k++];
    const x = sum / stride;
    dc += 0.02 * (x - dc);
    // Smooth hiss only in the pitch detector. Keep the original edges
    // for beatbox attacks and the original recording for the model.
    low = noisy ? low + 0.4 * (x - dc - low) : x - dc;
    signal[i] = low;
  }
  const maxLag = Math.ceil(rate / 60),
    minLag = Math.floor(rate / 930);
  const scores = new Float32Array(maxLag + 2);
  const length = Math.round(rate * 0.025);
  // Adjacent sample sums give a lower bound on squared error.
  // Six samples are under a millisecond at every analysis rate.
  const width = 6,
    margin = 0.1;
  let coarse = false,
    previous = -Infinity,
    lastPeriod = 0,
    referenceEnergy = 0;
  const groups = new Float64Array(length + maxLag + 1);
  const energyAt = new Float64Array(groups.length + 1);
  // The normalized correlation is 1 - squared distance / total energy.
  // If the first ~10 ms already exceed the error budget, the remaining
  // samples cannot bring this lag back into contention.
  const screen = Math.floor(rate / 400) * 4;
  function distance(i: number, end: number, lag: number) {
    let error = 0;
    for (; i <= end - 4; i += 4) {
      const a = signal[i] - signal[i + lag],
        b = signal[i + 1] - signal[i + lag + 1],
        c = signal[i + 2] - signal[i + lag + 2],
        d = signal[i + 3] - signal[i + lag + 3];
      error += a * a + b * b + c * c + d * d;
    }
    for (; i < end; i++) {
      const x = signal[i] - signal[i + lag];
      error += x * x;
    }
    return error;
  }
  function similarity(start: number, lag: number, threshold = -2) {
    const energy = referenceEnergy + (energyAt[length + lag] - energyAt[lag]);
    if (!energy) return 0;
    if (coarse && threshold > 0) {
      let bound = 0;
      // For each block, (sum d)² / width <= sum(d²). Reject only if
      // even this bound misses the interpolation margin, with float slack.
      const limit = energy * width * (1 - threshold + margin + 1e-6);
      for (let i = width - 1; i < length; i += width) {
        const d = groups[i] - groups[i + lag];
        bound += d * d;
        if (bound > limit) return -2;
      }
    }
    const cut = start + screen;
    const first = distance(start, cut, lag);
    if (first > energy * (1 - threshold)) return -2;
    return 1 - (first + distance(cut, start + length, lag)) / energy;
  }
  return (center: number) => {
    const start = Math.round(center / stride) - ((length + maxLag) >> 1);
    if (start < 0 || start + groups.length > signal.length) return 0;
    // Adjacent pitch windows overlap by ~32 ms. Reuse their energy prefix
    // and complete block sums, restarting both after a gap in voicing.
    const shift = start - previous,
      overlap = groups.length - shift;
    previous = start;
    let sum = 0,
      k = 0;
    if (overlap >= width) {
      groups.copyWithin(0, shift);
      energyAt.copyWithin(0, shift);
      sum = groups[overlap - 1];
      k = overlap;
    } else energyAt[0] = 0;
    for (; k < groups.length; k++) {
      const x = signal[start + k];
      energyAt[k + 1] = energyAt[k] + x * x;
      sum += x;
      if (k >= width) sum -= signal[start + k - width];
      groups[k] = sum;
    }
    // Skip the extra pass on percussive frames with little energy left
    // after averaging. Their block sums are unlikely to rule out lags.
    let power = 0;
    for (let i = width - 1; i < length; i += width)
      power += groups[i] * groups[i];
    referenceEnergy = energyAt[length] - energyAt[0];
    coarse = power > referenceEnergy * width * 0.3;
    let best = 0.69,
      period = 0;
    for (let l = minLag - 1; l <= maxLag + 1; l++) {
      scores[l] = similarity(start, l, best);
      if (l <= minLag) continue;
      // A bright vowel can put its real period between samples while
      // twice that period lands on an integer. Compare interpolated
      // peak heights before choosing a period, not just at the end.
      const b = scores[l - 1];
      if (b < scores[l - 2] || b <= scores[l] || b <= best - margin) continue;
      // Recover neighbors skipped by the error budget before interpolation.
      const a = scores[l - 2] < -1 ? similarity(start, l - 2) : scores[l - 2];
      const c = scores[l] < -1 ? similarity(start, l) : scores[l];
      if (b < a || b <= c) continue;
      const delta = (0.5 * (a - c)) / (a - 2 * b + c);
      const score = b + 0.25 * (c - a) * delta;
      if (score > best) {
        period = l - 1 + delta;
        // A vowel can briefly favor the second harmonic. Near an octave
        // up, let the old period win on a smaller improvement. A real
        // octave still wins when doubling its period adds no evidence.
        const octave =
          shift < 0.03 * rate &&
          Math.abs(lastPeriod - 2 * period) < 0.15 * period;
        best = score + (octave ? 0.01 : 0.08);
        if (best >= 1) break;
      }
    }
    lastPeriod = period;
    if (!period) return 0;
    return 69 + 12 * Math.log2(rate / (period * 440));
  };
}

// Pitch at the middle of one short window, for display while recording.
export function pitchOf(window: Float32Array, sr: number) {
  return contour(window, sr, false)(window.length / 2);
}
