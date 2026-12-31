// How a sound's power spreads over pitch, in bands spaced the way ears hear.
export function spectrum(size: number, bands: number, rate: number) {
  const window = Float64Array.from(
    { length: size },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / size),
  );
  const bits = Math.log2(size);
  const reversed = Uint32Array.from({ length: size }, (_, i) => {
    let to = 0;
    for (let bit = 0; bit < bits; bit++)
      to |= ((i >> bit) & 1) << (bits - 1 - bit);
    return to;
  });
  const cos = window.map((_, i) => Math.cos((2 * Math.PI * i) / size)),
    sin = window.map((_, i) => -Math.sin((2 * Math.PI * i) / size));
  const real = new Float64Array(size),
    imaginary = new Float64Array(size);

  // The edges of overlapping triangles, evenly spaced on the mel scale.
  const top = Math.log1p(rate / 2 / 700);
  const edges = Array.from(
    { length: bands + 2 },
    (_, i) => (700 * Math.expm1((i * top) / (bands + 1)) * size) / rate,
  );

  // An in-place radix-2 transform of the windowed samples.
  function transform(samples: Float32Array, from: number) {
    for (let i = 0; i < size; i++) {
      real[reversed[i]] = window[i] * (samples[from + i] ?? 0);
      imaginary[i] = 0;
    }
    for (let half = 1; half < size; half *= 2)
      for (let start = 0; start < size; start += 2 * half)
        for (let i = start, k = 0; k < half; i++, k++) {
          const turn = (k * size) / (2 * half),
            j = i + half;
          const re = real[j] * cos[turn] - imaginary[j] * sin[turn],
            im = real[j] * sin[turn] + imaginary[j] * cos[turn];
          real[j] = real[i] - re;
          imaginary[j] = imaginary[i] - im;
          real[i] += re;
          imaginary[i] += im;
        }
  }

  return (samples: Float32Array, from: number) => {
    transform(samples, from);
    return Array.from({ length: bands }, (_, band) => {
      const [low, center, high] = edges.slice(band, band + 3);
      let sum = 0;
      for (let k = Math.ceil(low); k < high; k++)
        sum +=
          (real[k] ** 2 + imaginary[k] ** 2) *
          (k < center
            ? (k - low) / (center - low)
            : (high - k) / (high - center));
      return sum;
    });
  };
}
