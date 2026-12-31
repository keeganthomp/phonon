import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { frameCount, renderWave } from "../src/audio/render.ts";
import { emptyScore } from "../src/score/score.ts";
import { audioClip, pcmWave, validAudio } from "../src/listen/wave.ts";

test("PCM output declares its channels as 16-bit little-endian data at the export rate", () => {
  const d = pcmWave(960, 48000);
  assert.equal(d.byteLength, 44 + 1920);
  assert.equal(d.getUint32(4, true), d.byteLength - 8);
  assert.equal(d.getUint16(22, true), 1);
  assert.equal(d.getUint32(24, true), 48000);
  assert.equal(d.getUint32(28, true), 96000);
  assert.equal(d.getUint16(34, true), 16);
  assert.equal(d.getUint32(40, true), 1920);
  const stereo = pcmWave(960, 48000, 2);
  assert.equal(stereo.byteLength, 44 + 3840);
  assert.equal(stereo.getUint16(22, true), 2);
  assert.equal(stereo.getUint32(28, true), 192000);
  assert.equal(stereo.getUint16(32, true), 4);
  assert.equal(stereo.getUint32(40, true), 3840);
});

test("review WAVs preserve partial blocks and isolate consecutive takes", async () => {
  const mod = new WebAssembly.Module(readFileSync("src/audio/core.wasm"));
  const score = { ...emptyScore(), bpm: 119.9, bars: 1 };
  score.tracks[1] = [[0, 60, 16]];
  const wav = renderWave(mod, score);
  const pcm = new Int16Array(await wav.arrayBuffer(), 44);
  assert.equal(wav.type, "audio/wav");
  assert.equal(pcm.length, 2 * frameCount(score, 48000));
  assert.ok(pcm.subarray(-480).some((sample) => sample !== 0));
  for (const last of pcm.subarray(-2)) assert.ok(Math.abs(last) <= 32767 / 480);

  score.tracks[1] = [];
  const next = renderWave(mod, score);
  assert.ok(new Int16Array(await next.arrayBuffer(), 44).every((s) => !s));
});

test("resampling preserves timing and pitch and rejects aliases above Nyquist", () => {
  for (const sr of [44100, 48000, 96000]) {
    const samples = Float32Array.from({ length: sr / 10 }, (_, i) => {
      const t = (2 * Math.PI * i) / sr;
      return 0.5 * Math.sin(440 * t) + 0.3 * Math.sin(12000 * t);
    });
    const audio = audioClip(samples, sr);
    assert.ok(validAudio(audio, 100));
    const bytes = Buffer.from(audio, "base64");
    assert.equal(bytes.readUInt32LE(24), 16000);
    assert.equal(bytes.length, 44 + 1600 * 2);
    for (let i = 10; i < 1590; i++) {
      const expected = 0.5 * Math.sin((2 * Math.PI * i * 440) / 16000);
      assert.ok(
        Math.abs(bytes.readInt16LE(44 + i * 2) / 32767 - expected) < 0.005,
      );
    }
  }
});

test("rejects corrupt, non-canonical, mismatched and oversized voice payloads", () => {
  const audio = audioClip(new Float32Array(16000), 16000);
  assert.ok(validAudio(audio, 1001));
  for (const duration of [0, NaN, 998, 1002, 52001, "1000"])
    assert.equal(validAudio(audio, duration), false);
  for (const bad of [
    null,
    {},
    "",
    audio.slice(1),
    audio.slice(0, 100) + "\n" + audio.slice(101),
    audio.slice(0, -3) + "B==",
    audio.replace("UklG", "AAAA"),
  ])
    assert.equal(validAudio(bad, 1000), false);
  for (const field of [4, 20, 22, 24, 34, 36, 40]) {
    const bytes = Buffer.from(audio, "base64");
    bytes[field] ^= 1;
    assert.equal(validAudio(bytes.toString("base64"), 1000), false);
  }
  assert.throws(() => audioClip(new Float32Array(52 * 16000 + 1), 16000));
});
