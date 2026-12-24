import assert from "node:assert/strict";
import { test } from "node:test";
import { pickKey, seeded } from "../src/explorer.ts";

test("the same seed replays the same keys, and another seed does not", () => {
  const keys = (seed: number) => { const random = seeded(seed); return Array.from({ length: 30 }, () => pickKey(random)); };
  assert.deepEqual(keys(7), keys(7));
  assert.notDeepEqual(keys(7), keys(8));
  const all = new Set(keys(3).concat(keys(4), keys(5)));
  assert.ok(all.has("Tab") && all.has("Enter") && all.has("Escape"), "the common keys all come up");
});

test("with something open, Escape is tried more often", () => {
  const random = seeded(1);
  const open = Array.from({ length: 400 }, () => pickKey(random, { somethingOpen: true })).filter((key) => key === "Escape").length;
  const closedRandom = seeded(1);
  const closed = Array.from({ length: 400 }, () => pickKey(closedRandom)).filter((key) => key === "Escape").length;
  assert.ok(open > closed * 2, `${open} vs ${closed}`);
});

test("every press takes the same number of random draws, whatever the page state", () => {
  let draws = 0;
  const counting = () => { draws++; return 0.3; };
  for (const state of [{}, { fresh: true }, { somethingOpen: true }, { fresh: true, somethingOpen: true }]) {
    draws = 0;
    pickKey(counting, state);
    assert.equal(draws, 3, JSON.stringify(state));
  }
});
