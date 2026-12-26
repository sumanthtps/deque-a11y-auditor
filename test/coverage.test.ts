import assert from "node:assert/strict";
import { test } from "node:test";
import { aiChecks, coverageMap, coverageMarkdown, criteria } from "../src/coverage-map.ts";
import { speechRules } from "../src/speech-rules.ts";
import { judgmentFindings, judgmentKinds, type JudgmentResult } from "../src/ai-judgment.ts";
import { agreementByKind, automationStatus, pageVerdict } from "../src/judgment-agreement.ts";

test("the coverage map lists all 55 WCAG 2.2 A and AA criteria once, and every rule's criterion is on it", () => {
  assert.equal(criteria.length, 55);
  assert.equal(new Set(criteria.map(([id]) => id)).size, 55);
  assert.ok(criteria.every(([, , level, coverage]) => ["A", "AA"].includes(level) && ["full", "partial", "judgment"].includes(coverage)));
  const ids = new Set(criteria.map(([id]) => id));
  for (const [name, rule] of Object.entries(speechRules)) {
    if (rule.checkpoint === "pdf-ua" || rule.checkpoint === "3.1.4") continue;
    assert.ok(ids.has(rule.checkpoint.replace(/\.[a-z]$/, "")), `${name} maps to ${rule.checkpoint}, which is not on the map`);
  }
  // A fully automated criterion must have a rule or an axe-core rule behind it.
  // ...and that rule must be able to fail on its own: a rule that only asks for review leaves the decision to a person.
  for (const entry of coverageMap()) if (entry.coverage === "full") {
    assert.ok(entry.axe.length > 0 || entry.rules.some((name) => !["needs-review", "advisory"].includes(speechRules[name].result ?? "fail")), `${entry.id} is marked full, but no rule behind it can fail on its own`);
  }
  for (const kinds of Object.values(aiChecks)) for (const kind of kinds) assert.ok(judgmentKinds[kind]);
});

test("an AI check counts as automated only at the measured bar, and its status shows on the map", () => {
  const cases = [
    ...Array.from({ length: 19 }, () => ({ kind: "heading", expected: "failed", verdict: "failed" })), { kind: "heading", expected: "passed", verdict: null },
    ...Array.from({ length: 8 }, (_, index) => ({ kind: "label", expected: "passed", verdict: index < 6 ? "passed" : "failed" })),
  ] as Parameters<typeof agreementByKind>[0];
  const agreement = agreementByKind(cases);
  assert.equal(agreement.heading.agreement, 0.95);
  assert.equal(agreement.heading.unsure, 1);
  assert.equal(agreement.label.falseAlarms, 2);
  const status = automationStatus(agreement, 0.95);
  assert.deepEqual(status, { heading: "automated", label: "ai-assisted" });
  const map = coverageMap({ agreement, automatedAt: 0.95 });
  assert.deepEqual(map.find((entry) => entry.id === "2.4.6")!.ai.map(({ kind, status: shown }) => [kind, shown]), [["heading", "automated"], ["label", "AI-assisted, needs review"]]);
  assert.match(coverageMarkdown(map), /ai-heading-descriptive: 95% of 20 cases, automated/);
});

test("a page fails when the model is sure an item fails, and no answer is no verdict", () => {
  const item = (kind: string, descriptive?: boolean, confidence = 0.9) => ({ item: { kind, name: "x", target: "#x" }, verdict: descriptive === undefined ? null : { descriptive, confidence, problem: "", evidence: "" } }) as JudgmentResult;
  assert.equal(pageVerdict([item("link", true), item("link", false)], "link"), "failed");
  assert.equal(pageVerdict([item("link", true), item("link", false, 0.3)], "link"), "passed");
  assert.equal(pageVerdict([item("link", true), item("link")], "link"), null);
  assert.equal(pageVerdict([item("link", false), item("link")], "link"), "failed", "one sure failure decides even when another item has no answer");
  assert.equal(pageVerdict([item("heading", true)], "link"), null);
  const findings = judgmentFindings([item("image", false, 0.8), item("image", false, 0.4), item("image", true)], { model: "m", agreement: { image: { agreement: 0.9, cases: 10 } } });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, "ai-alt-text");
  assert.match(findings[0].summary, /^AI finding \(80% sure; this check agreed with expert verdicts on 90% of 10 test cases\)/);
});

test("docs/coverage.md is up to date with the rule tables and the measured agreement", async () => {
  const { readFile } = await import("node:fs/promises");
  const { loadAgreement } = await import("../src/coverage-map.ts");
  const committed = await readFile(new URL("../docs/coverage.md", import.meta.url), "utf8");
  assert.equal(committed, coverageMarkdown(coverageMap(await loadAgreement())), "Run node src/coverage-map.ts and commit docs/coverage.md");
});

test("the Deque checkpoint map lists all 80 checkpoints once, every rule exists, and docs/checkpoint-map.md is up to date", async () => {
  const { readFile } = await import("node:fs/promises");
  const { checkpointMap, checkpointMarkdown } = await import("../src/checkpoint-map.ts");
  const { speechRules } = await import("../src/speech-rules.ts");
  const map = checkpointMap();
  assert.equal(map.length, 80);
  assert.equal(new Set(map.map(({ id }) => id)).size, 80, "Each checkpoint is listed once");
  for (const row of map) {
    for (const rule of [...row.scripted, ...row.ai]) assert.ok(speechRules[rule] || /^[a-z][a-z0-9-]+$/.test(rule), `${row.id} names a rule: ${rule}`);
    if (row.status === "none") assert.deepEqual([...row.scripted, ...row.ai], [], `${row.id} is not covered, so it lists no rule`);
    else assert.ok(row.scripted.length + row.ai.length > 0, `${row.id} is covered, so it lists a rule`);
  }
  assert.equal(await readFile(new URL("../docs/checkpoint-map.md", import.meta.url), "utf8"), checkpointMarkdown(), "Run node src/checkpoint-map.ts and commit docs/checkpoint-map.md");
});
