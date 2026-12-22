import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareJourney, compareRuns, findingKey, loadRuns, sentence, writeComparison } from "../src/compare.ts";
import { settingSummary } from "../src/screen-readers.ts";
import { asRun } from "./helpers.ts";

const finding = (id: string, selector: string, result = "fail", extra = {}) => ({ id, result, selector: JSON.stringify([selector]), checkpoint: "4.1.2.a", rule: { id, help: `${id} help` }, step: 1, ...extra });
const run = (checks: object[], extra = {}) => asRun({ case: "Home page", result: "fail", screenReader: "browser-only", checks, ...extra });

test("a finding is the same when its rule and element match, even if generated ids change", () => {
  assert.equal(findingKey(finding("label", "#field-12345")), findingKey(finding("label", "#field-67890")));
  assert.notEqual(findingKey(finding("label", "#email")), findingKey(finding("label", "#phone")));
  assert.notEqual(findingKey(finding("label", "#email")), findingKey(finding("button-name", "#email")));
  // A journey check has no rule: its step and key say where it was.
  assert.notEqual(findingKey({ id: "2.4.3.a", result: "fail", step: 1, key: "Tab" }), findingKey({ id: "2.4.3.a", result: "fail", step: 2, key: "Tab" }));
});

test("compareJourney sorts findings into new, fixed and still open", () => {
  const before = run([finding("label", "#email"), finding("region", "#main", "advisory"), finding("color-contrast", "#x"), { id: "title", result: "pass" }]);
  const after = run([finding("label", "#email", "needs-review"), finding("button-name", "#go"), finding("color-contrast", "#x")]);
  const { added, fixed, open } = compareJourney(before, after);
  assert.deepEqual(added.map(({ id }) => id), ["button-name"]);
  assert.deepEqual(fixed.map(({ id }) => id), ["region"]);
  assert.deepEqual(open.map(({ check, was }) => [check.id, was]), [["label", "fail"], ["color-contrast", "fail"]]);
});

test("repeated keys, as in restricted evidence, are matched by count", () => {
  const hidden = (id: string) => finding(id, "Restricted evidence");
  const { added, fixed, open } = compareJourney(run([hidden("label"), hidden("label"), hidden("label")]), run([hidden("label")]));
  assert.equal(open.length, 1);
  assert.equal(fixed.length, 2);
  assert.equal(added.length, 0);
});

test("compareRuns compares each journey with itself, and never calls an unfinished run fixed", () => {
  const before = [
    run([finding("label", "#email")]),
    run([finding("label", "#a")], { case: "Search page" }),
    run([finding("label", "#b")], { case: "Old page" }),
    run([finding("label", "#c")], { case: "Home page", screenReader: "nvda" }),
  ];
  const after = [
    run([finding("label", "#email"), finding("button-name", "#go")]),
    run([], { case: "Search page", result: "blocked" }),
    run([finding("label", "#d")], { case: "New page" }),
    run([], { case: "Home page", screenReader: "nvda", result: "pass" }),
  ];
  const result = compareRuns(before, after);
  const byPage = Object.fromEntries(result.journeys.map((journey) => [`${journey.page} ${journey.reader}`, journey]));
  assert.equal(byPage["Home page browser-only"].status, "compared");
  assert.deepEqual(byPage["Home page browser-only"].new.map(({ id }) => id), ["button-name"]);
  assert.equal(byPage["Search page browser-only"].status, "not-comparable");
  assert.match(byPage["Search page browser-only"].why ?? "", /current run did not finish \(blocked\)/);
  assert.equal(byPage["New page browser-only"].status, "only-current");
  assert.equal(byPage["Old page browser-only"].status, "only-baseline");
  assert.equal(byPage["Home page nvda"].fixed.length, 1);
  assert.deepEqual(result.counts, { new: 1, fixed: 1, open: 1, newFailures: 1, compared: 2, notComparable: 1, onlyBaseline: 1, onlyCurrent: 1, setupChanged: 0 });
  assert.equal(after[0].checks[1].change, "new", "the new finding is marked for the report");
  assert.equal(after[0].checks[0].change, undefined);
  assert.equal(sentence(result), "1 new, 1 fixed, 1 still open across 2 journeys; 1 not compared because a run did not finish, 1 only in the baseline, 1 only in the current run.");
});

test("a run on another screen reader version or with other settings says so beside its findings", () => {
  const setup = (version: string, rate: number) => ({ reader: "NVDA", readerVersion: version, os: "Windows 10.0.26100", settings: settingSummary({ speech: { rate, symbolLevel: 100 } }, /^speech\./) });
  const before = [run([finding("label", "#a")], { screenReader: "nvda", readerSetup: setup("2026.3.2", 50) })];
  const after = [run([finding("label", "#a")], { screenReader: "nvda", readerSetup: setup("2026.4.1", 70) })];
  const result = compareRuns(before, after);
  assert.equal(result.journeys[0].setupChanged, "NVDA 2026.3.2 to 2026.4.1; settings changed: speech.rate");
  assert.equal(result.counts.setupChanged, 1);
  assert.match(sentence(result), /1 journey ran with a different screen reader version or settings/);
  assert.equal(compareRuns(before, before).journeys[0].setupChanged, undefined, "the same setup is not mentioned");
});

test("two runs with one name on one side are compared in order", () => {
  const before = [run([finding("label", "#a")]), run([finding("label", "#b")])];
  const after = [run([finding("label", "#a")]), run([])];
  const result = compareRuns(before, after);
  assert.equal(result.counts.compared, 2);
  assert.deepEqual([result.counts.open, result.counts.fixed], [1, 1]);
});

test("loadRuns reads a run, a list of runs, a suite.json and a folder", async () => {
  const folder = await mkdtemp(join(tmpdir(), "a11y-compare-"));
  try {
    await writeFile(join(folder, "one.json"), JSON.stringify(run([finding("label", "#a")])));
    await writeFile(join(folder, "many.json"), JSON.stringify([run([]), run([], { case: "Other" })]));
    await writeFile(join(folder, "observed.json"), JSON.stringify({ schemaVersion: 1, pages: {} }));
    assert.equal((await loadRuns(join(folder, "one.json"))).length, 1);
    assert.equal((await loadRuns(join(folder, "many.json"))).length, 2);
    assert.equal((await loadRuns(folder)).length, 3, "a folder reads every evidence file and skips other JSON");
    await mkdir(join(folder, "suite", "runs"), { recursive: true });
    await writeFile(join(folder, "suite", "runs", "a.json"), JSON.stringify(run([], { case: "Suite case" })));
    await writeFile(join(folder, "suite", "suite.json"), JSON.stringify({ name: "Suite", result: "pass", runs: [{ evidence: "runs\\a.json" }] }));
    assert.deepEqual((await loadRuns(join(folder, "suite"))).map(({ case: name }) => name), ["Suite case"]);
    await assert.rejects(loadRuns(join(folder, "observed.json")), /not evidence JSON/);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("writeComparison writes compare.json and a report that marks new findings", async () => {
  const folder = await mkdtemp(join(tmpdir(), "a11y-compare-"));
  try {
    await writeFile(join(folder, "before.json"), JSON.stringify(run([finding("label", "#email")])));
    await writeFile(join(folder, "after.json"), JSON.stringify(run([finding("button-name", "#go")])));
    const { comparison, json, html } = await writeComparison({ baseline: join(folder, "before.json"), current: join(folder, "after.json"), output: join(folder, "out") });
    assert.deepEqual([comparison.counts.new, comparison.counts.fixed, comparison.counts.open], [1, 1, 0]);
    assert.equal(JSON.parse(await readFile(json, "utf8")).counts.new, 1);
    const page = await readFile(html, "utf8");
    assert.match(page, /<h2 id="comparison-title" tabindex="-1">Compared with the baseline<\/h2>/);
    assert.match(page, /<span class="badge new">New<\/span>/);
    assert.match(page, /Fixed since the baseline \(1\)/);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
