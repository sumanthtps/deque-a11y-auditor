import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { auditResult, containsPhrase, defaultCoverage, matchesControlSpeech, planSchema, summarize } from "../src/checkpoints.ts";

test("the bundled case validates and unsupported keys are rejected", async () => {
  const plan = JSON.parse(await readFile(new URL("../cases/candidates.json", import.meta.url), "utf8"));
  assert.equal(planSchema.safeParse(plan).success, true);
  plan.steps[0].key = "Arbitrary command";
  assert.equal(planSchema.safeParse(plan).success, false);
});

test("control check accepts alternate wording and rejects a nearly matching wrong state", () => {
  const expected = {
    name: ["Shortlisted only"],
    role: ["checkbox", "check box"],
    state: ["checked"],
    reject: ["not checked", "unchecked"],
  };
  assert.equal(matchesControlSpeech(["Check box, Shortlisted only", "checked"], expected), false);
  assert.equal(matchesControlSpeech(["Check box, Shortlisted only, checked"], expected), true);
  // A whole batch kept beside its parts must not join two announcements into one match.
  assert.equal(matchesControlSpeech(["Check box, Shortlisted only", "checked", "Check box, Shortlisted only. checked"], expected), false);
  assert.equal(containsPhrase(["result", "saved"], "result saved"), false);
  assert.equal(matchesControlSpeech(["Shortlisted only, checkbox, not checked"], expected), false);
  assert.equal(matchesControlSpeech(["Miscellaneous option, checkbox, checked"], expected), false);
});

test("status speech must contain the relevant message", () => {
  assert.equal(containsPhrase(["Candidate results updated."], "Candidate results updated"), true);
  assert.equal(containsPhrase(["Refresh results, button"], "Candidate results updated"), false);
});

test("an unresolved check prevents an aggregate pass", () => {
  const checks = [{ id: "2.4.3.a", result: "pass" }, { id: "2.4.3.a", result: "blocked" }];
  const coverage = summarize(checks);
  assert.equal(coverage.find(({ id }) => id === "2.4.3.a")!.result, "blocked");
  assert.equal(auditResult({ errors: [], checkpoints: summarize([
    { id: "2.4.3.a", result: "pass" }, { id: "4.1.2.a", result: "pass" },
  ]) }, defaultCoverage, false), "incomplete");
  assert.equal(auditResult({ errors: [], checkpoints: coverage }, defaultCoverage, false), "incomplete");
});
