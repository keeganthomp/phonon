import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pcmWave } from "../src/listen/wave.ts";

const rate = 16000;
const run = (...args) =>
  execFileSync(process.execPath, ["scripts/beatbox.ts", ...args], {
    encoding: "utf8",
    stdio: "pipe",
  });

test("labeled beatboxing is matched to its recording and scored", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "phonon-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const person = join(dir, "Personal", "Participant_1");
  mkdirSync(person, { recursive: true });
  const wav = pcmWave(2 * rate, rate);
  const thumps = [0.25, 0.75, 1.25];
  for (const at of thumps)
    for (let i = 0; i < 0.1 * rate; i++)
      wav.setInt16(
        44 + 2 * (at * rate + i),
        20000 * Math.exp(-i / 400) * Math.sin((2 * Math.PI * 80 * i) / rate),
        true,
      );
  writeFileSync(join(person, "P1_Improvisation.wav"), wav);
  // The last row has no name, as in some of the real files.
  writeFileSync(
    join(person, "P1_Improvisation.csv"),
    thumps.map((at) => at + ",kd").join("\n") + "\n1.8,\n",
  );
  assert.match(run(dir), /Personal, beats\W+3\W+100\.0%\W+100\.0%/);
  assert.throws(() => run(), /Usage/);
});
