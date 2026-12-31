export const waveRate = 16000;
const maxSeconds = 52;

function header(length: number, sampleRate: number, channels = 1) {
  const frameBytes = channels * 2;
  const bytes = new Uint8Array(44);
  const d = new DataView(bytes.buffer);
  const write = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i);
  };
  write(0, "RIFF");
  d.setUint32(4, 36 + length * frameBytes, true);
  write(8, "WAVEfmt ");
  d.setUint32(16, 16, true);
  d.setUint16(20, 1, true); // PCM
  d.setUint16(22, channels, true);
  d.setUint32(24, sampleRate, true);
  d.setUint32(28, sampleRate * frameBytes, true);
  d.setUint16(32, frameBytes, true);
  d.setUint16(34, 16, true);
  write(36, "data");
  d.setUint32(40, length * frameBytes, true);
  return bytes;
}

// Channels are interleaved, one 16-bit sample each per frame.
export function pcmWave(length: number, sampleRate: number, channels = 1) {
  const bytes = new Uint8Array(44 + length * channels * 2);
  bytes.set(header(length, sampleRate, channels));
  return new DataView(bytes.buffer);
}

// Windowed sinc centered at the original sample time. Reuse filter phases
// across the clip (one at 48 kHz, 160 at 44.1 kHz) without delaying attacks.
function resampler(samples: Float32Array, stride: number) {
  const radius = Math.ceil(8 * Math.max(1, stride));
  const cutoff = (0.875 * Math.PI) / Math.max(1, stride);
  const phaseCount = 160;
  const phases: Float32Array[] = [];
  function kernel(phase: number) {
    const taps = new Float32Array(2 * radius);
    let sum = 0;
    for (let j = 0; j < taps.length; j++) {
      const x = j - radius + 1 - phase / phaseCount;
      const window = 1 + Math.cos((Math.PI * x) / radius);
      taps[j] = window * (x ? Math.sin(cutoff * x) / x : cutoff);
      sum += taps[j];
    }
    for (let j = 0; j < taps.length; j++) taps[j] /= sum;
    return taps;
  }
  return (i: number) => {
    const time = Math.round(i * stride * phaseCount);
    const phase = time % phaseCount;
    const start = (time - phase) / phaseCount - radius + 1;
    const taps = (phases[phase] ??= kernel(phase));
    const end = Math.min(taps.length, samples.length - start);
    let value = 0;
    for (let j = Math.max(0, -start); j < end; j++)
      value += taps[j] * samples[start + j];
    return value;
  };
}

export function audioClip(samples: Float32Array, sr: number): string {
  if (
    !(sr >= 8000 && sr <= 384000) ||
    !samples.length ||
    samples.length > maxSeconds * sr
  )
    throw Error("Invalid audio clip.");
  const stride = sr / waveRate;
  const length = Math.max(1, Math.round(samples.length / stride));
  const d = pcmWave(length, waveRate);
  const sample =
    sr === waveRate ? (i: number) => samples[i] : resampler(samples, stride);
  for (let i = 0; i < length; i++)
    d.setInt16(
      44 + i * 2,
      Math.round(Math.max(-1, Math.min(1, sample(i))) * 32767),
      true,
    );

  const bytes = new Uint8Array(d.buffer);
  if ("toBase64" in bytes && typeof bytes.toBase64 === "function")
    return bytes.toBase64();
  let raw = "";
  for (let i = 0; i < bytes.length; i += 16384)
    raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(raw);
}

// Read back the samples of a clip made above.
export function readClip(audio: string) {
  const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
  const d = new DataView(bytes.buffer);
  return Float32Array.from(
    { length: Math.max(0, (bytes.length - 44) >> 1) },
    (_, i) => d.getInt16(44 + 2 * i, true) / 32768,
  );
}

// Validate the payload without allocating its decoded audio on the server.
export function validAudio(audio: unknown, durationMs: number): boolean {
  if (
    typeof audio !== "string" ||
    !Number.isFinite(durationMs) ||
    !(durationMs > 0 && durationMs <= maxSeconds * 1000) ||
    audio.length < 64 ||
    audio.length % 4 !== 0
  )
    return false;
  const pad = audio.endsWith("==") ? 2 : audio.endsWith("=") ? 1 : 0;
  const length = ((audio.length / 4) * 3 - pad - 44) / 2;
  if (
    !Number.isInteger(length) ||
    length > waveRate * maxSeconds ||
    Math.abs((length * 1000) / waveRate - durationMs) > 1 ||
    /[^a-zA-Z0-9+/]/.test(audio.slice(0, audio.length - pad))
  )
    return false;
  const tail = audio.slice(-4);
  if (btoa(atob(tail)) !== tail) return false;
  const prefix = atob(audio.slice(0, 60));
  return header(length, waveRate).every((v, i) => v === prefix.charCodeAt(i));
}
