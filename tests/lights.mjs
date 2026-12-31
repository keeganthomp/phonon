import assert from "node:assert/strict";
import test from "node:test";
import { emptyScore } from "../src/score/score.ts";
import { createLights } from "../src/art/lights.ts";

// A canvas that only counts the shapes painted on it.
function stage() {
  let painted = 0;
  const canvas = {
    getContext: () => ({
      clearRect: () => (painted = 0),
      beginPath() {},
      roundRect() {},
      fill: () => painted++,
      setTransform() {},
    }),
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    remove() {},
  };
  globalThis.document = { createElement: () => canvas };
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  const box = { left: 0, top: 0, width: 9, height: 3 };
  const score = emptyScore();
  score.tracks[0] = [[2, 60, 2]];
  score.levels[0] = 1;
  const rows = score.tracks.map((notes) => ({
    children: notes.map(() => ({ getBoundingClientRect: () => box })),
  }));
  const lights = createLights({ append() {} });
  return {
    score,
    draw: (now, at) => {
      lights.draw(now, score, rows, at);
      return painted > 0;
    },
  };
}

test("a note lights while it sounds, then fades out", () => {
  const { draw } = stage();
  assert.equal(draw(0, 1), false);
  assert.equal(draw(100, 2), true);
  assert.equal(draw(200, 3.9), true);
  assert.equal(draw(300, 4), true);
  assert.equal(draw(900, 5), false);
});

test("stopping lets lit notes fade, and muted tracks stay dark", () => {
  const { draw, score } = stage();
  assert.equal(draw(100, 2), true);
  assert.equal(draw(200, undefined), true);
  assert.equal(draw(900, undefined), false);
  score.levels[0] = 0;
  assert.equal(draw(1000, 2), false);
});
