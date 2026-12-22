import assert from "node:assert/strict";
import { test } from "node:test";
import { inShard, shardMatrix } from "../src/shard.ts";
import { changedCases } from "../src/changed-cases.ts";
import { mergedResult } from "../src/merge-reports.ts";

test("shards split the cases with nothing lost or repeated", () => {
  const cases = ["a", "b", "c", "d", "e"];
  const parts = ["1/2", "2/2"].map((shard) => inShard(cases, shard));
  assert.deepEqual(parts, [["a", "c", "e"], ["b", "d"]]);
  assert.throws(() => inShard(cases, "3/2"), /1\/2/);
});

test("screen reader shards default to two per system, one reader per machine, and follow the variables", () => {
  const defaults = shardMatrix({}, { cases: 6 });
  assert.deepEqual(defaults.native.include.map(({ os, shard }) => `${os} ${shard}`), ["macos-15 1/2", "macos-15 2/2", "windows-2025 1/2", "windows-2025 2/2"]);
  assert.equal(defaults.silent.include.length, 4);
  const set = shardMatrix({ MAC_SR_SHARDS: "3", WINDOWS_SR_SHARDS: "1", SILENT_SHARDS: "2" }, { cases: 6 });
  assert.deepEqual([set.native.include.filter(({ reader }) => reader === "voiceover").length, set.native.include.filter(({ reader }) => reader === "nvda").length, set.silent.include.length], [3, 1, 2]);
  assert.equal(shardMatrix({ MAC_SR_SHARDS: "5" }, { cases: 2 }).native.include.filter(({ reader }) => reader === "voiceover").length, 2, "never more machines than cases");
});

test("a pull request audits only the cases its files touch, and anything unclear runs everything", () => {
  const suite = { cases: [{ id: "list", plan: "list.json" }, { id: "login", plan: "login.json", url: "https://example.test/" }] };
  const plans = { "cases/list.json": "{}", "cases/login.json": "{}" };
  assert.equal(changedCases(["src/audit.ts"], suite, plans), "all");
  assert.deepEqual(changedCases(["cases/login.json", "README.md"], suite, plans), ["login"]);
  assert.deepEqual(changedCases(["fixtures/candidates.html"], suite, plans), ["list"]);
  assert.equal(changedCases(["somewhere/else.txt.js"], suite, plans), "all");
  assert.deepEqual(changedCases(["docs/03-running-audits.md"], suite, plans), []);
});

test("a merged result is as bad as its worst shard", () => {
  assert.equal(mergedResult(["pass", "fail"]), "fail");
  assert.equal(mergedResult(["browser-only", "pass"]), "browser-only");
  assert.equal(mergedResult(["pass", "runner-error", "fail"]), "runner-error");
});
