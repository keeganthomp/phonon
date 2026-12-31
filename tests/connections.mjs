import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createRoot } from "solid-js/dist/solid.js";

const hooks = registerHooks({
  resolve: (id, context, next) =>
    next(id === "solid-js" ? "solid-js/dist/solid.js" : id, context),
});
const { createModels } = await import("../src/model/connections.ts");
hooks.deregister();

const hour = 3600000;
const link = (change) => ({
  vendor: "gemini",
  models: ["gemini-helium"],
  ticket: "sealed",
  expires: Date.now() + hour,
  ...change,
});

// Each call is a fresh page over the same storage.
const page = () => createRoot(() => createModels());
function storage() {
  const items = {};
  Object.defineProperty(items, "removeItem", {
    value: (key) => delete items[key],
  });
  globalThis.localStorage = items;
  return items;
}

test("a reload keeps the connection, the chosen model and Talk's consent", () => {
  storage();
  const models = page();
  models.save(link());
  models.choose({ ...link(), model: "gemini-helium" });
  models.consent("gemini");
  const next = page();
  assert.equal(next.active().model, "gemini-helium");
  assert.equal(next.active().ticket, "sealed");
  assert.ok(next.consented("gemini"));
  next.disconnect("gemini");
  assert.equal(page().active(), undefined);
  assert.deepEqual(Object.keys(localStorage), []);
});

test("expired, damaged and keyed connections never come back", () => {
  const items = storage();
  const models = page();
  models.save(link({ expires: Date.now() - 1 }));
  models.choose({ ...link(), model: "gemini-helium" });
  assert.equal(page().active(), undefined);
  assert.equal(page().cloud("gemini"), undefined);

  const local = { url: "http://localhost:11434/v1", model: "a", key: "" };
  const keyed = { url: "https://models.test/v1", model: "b", key: "secret" };
  models.add(local);
  models.add(keyed);
  models.choose(keyed);
  assert.ok(!JSON.stringify(items).includes("secret"));
  assert.deepEqual(page().custom(), [local]);
  assert.equal(page().active(), undefined);

  for (const bad of ["{", "null", '{"links":[{"vendor":"x"}],"custom":3}']) {
    items["phonon.models"] = bad;
    assert.equal(page().active(), undefined);
    assert.deepEqual(page().custom(), []);
  }
});
