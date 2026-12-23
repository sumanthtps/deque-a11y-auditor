import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { grade, gradeMarkdown, type Found, type Manifest } from "../src/selftest.ts";

// Results hold only the fields grading reads.
const found = (value: object) => value as Found;

const manifest = JSON.parse(await readFile(new URL("../fixtures/practice/manifest.json", import.meta.url), "utf8")) as Manifest;

test("every practice page exists and every planted bug names the rules that may catch it", async () => {
  for (const entry of manifest.pages) {
    const html = await readFile(new URL(`../fixtures/practice/${entry.page}`, import.meta.url), "utf8");
    assert.match(html, /<html lang="en">/, entry.page);
    if (!entry.clean) assert.ok(entry.expect?.length && entry.expect.every((group) => group.length), entry.page);
  }
  assert.ok(manifest.pages.filter((entry) => entry.clean).length >= 2, "clean pages guard against false positives");
});

test("a missed bug or a finding on a clean page fails the self-test", () => {
  const small = { pages: [{ page: "a.html", bug: "x", expect: [["r1", "r2"], ["r3"]] }, { page: "c.html", clean: true }] };
  const good = grade(small, found({ "a.html": { findings: [{ id: "r2", result: "fail" }, { id: "r3", result: "needs-review" }] }, "c.html": { findings: [{ id: "x", result: "advisory" }] } }));
  assert.equal(good.ok, true);
  assert.equal(good.catchRate, 1);
  const bad = grade(small, found({ "a.html": { findings: [{ id: "r2", result: "fail" }] }, "c.html": { findings: [{ id: "x", result: "fail" }] } }));
  assert.equal(bad.ok, false);
  assert.equal(bad.caught, 1);
  assert.equal(bad.falsePositives, 1);
  assert.match(gradeMarkdown(bad, "linux"), /Caught 1 of 2 planted bugs \(50%\)/);
  const unfixed = grade({ pages: [{ page: "a.html", bug: "x", expect: [["r1"]], fix: "label-for", fixVerified: true }] }, found({ "a.html": { findings: [{ id: "r1", result: "fail", fix: "label-for", verified: false }] } }));
  assert.equal(unfixed.ok, false, "an unchecked fix fails where the manifest asks for a checked one");
  assert.equal(unfixed.caught, 1);
  assert.equal(unfixed.fixesRight, 0);
});
