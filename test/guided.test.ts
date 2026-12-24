import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guidedQuestion, guidedQuestions, guidedSummary, verdictOf } from "../src/guided.ts";
import { speechRules } from "../src/speech-rules.ts";
import { writeHtmlReport } from "../src/reporting.ts";
import { writeViolations } from "../src/violations.ts";
import { asCheck, asRun, asRuns } from "./helpers.ts";

const check = (id: string, result: string, extra = {}) => asCheck({ id, result, selector: "[\"#x\"]", checkpoint: "2.4.4.a", rule: { id, help: `${id} help`, tags: [] }, step: 1, ...extra });

test("the guided questions cover captions, alt text, link context and titles", () => {
  assert.match(guidedQuestion(check("sr-captions-incomplete", "needs-review"))!.question, /captions/);
  assert.match(guidedQuestion(check("ai-alt-text", "advisory"))!.question, /text alternative/);
  assert.match(guidedQuestion(check("sr-link-purpose", "needs-review"))!.question, /where this link goes/);
  assert.match(guidedQuestion(check("sr-route-title", "needs-review"))!.question, /page title/);
});

test("only findings a person must decide get a question", () => {
  assert.equal(guidedQuestion(check("label", "fail")), null, "a failure is already decided");
  assert.equal(guidedQuestion(check("sr-link-purpose", "pass")), null);
  assert.equal(guidedQuestion(asCheck({ id: "2.4.3.a", result: "needs-review" })), null, "a journey check has no rule");
  assert.match(guidedQuestion(check("kb-trap", "needs-review"))!.question, /real problem/, "other review items get the plain question");
  assert.equal(guidedQuestion(check("region", "advisory")), null, "a best practice with no question of its own is left alone");
});

test("every question names a rule the auditor has, and says which answer is a problem", () => {
  for (const [id, ask] of Object.entries(guidedQuestions)) {
    assert.ok(speechRules[id], `${id} is an auditor rule`);
    assert.ok(["yes", "no"].includes(ask.problemIf), id);
    assert.match(ask.question, /\?$/, id);
  }
});

test("answers read as a problem, no problem, or not decided", () => {
  assert.equal(verdictOf("no", "no"), "problem");
  assert.equal(verdictOf("yes", "no"), "no-problem");
  assert.equal(verdictOf("not-sure", "no"), "not-sure");
  assert.equal(verdictOf("maybe", "no"), "not-sure");
  const runs = asRuns([{ checks: [check("sr-link-purpose", "needs-review", { guided: { answer: "no", problemIf: "no" } }), check("sr-route-title", "needs-review", { guided: { answer: "yes", problemIf: "no" } }), check("kb-trap", "needs-review"), check("label", "fail")] }]);
  assert.deepEqual(guidedSummary(runs), { asked: 3, answered: 2, problems: 1 });
});

test("the report asks each question beside its finding and keeps a saved answer, and Excel keeps it too", async () => {
  const folder = await mkdtemp(join(tmpdir(), "a11y-guided-"));
  try {
    const run = asRun({ runId: "r1", case: "Home page", result: "fail", checkpoints: [], navigation: [], checks: [
      check("sr-link-purpose", "needs-review", { guided: { question: "Q?", problemIf: "no", answer: "no", note: "Says <Read more>", answeredAt: "2026-12-20T10:00:00.000Z" } }),
      check("sr-route-title", "needs-review", { checkpoint: "2.4.2.a" }),
      check("label", "fail", { checkpoint: "4.1.2.a" }),
    ] });
    const html = join(folder, "report.html");
    await writeHtmlReport(html, [{ run, source: join(folder, "run.json") }], "Guided");
    const page = await readFile(html, "utf8");
    assert.equal(page.match(/<fieldset class="guided"/g)!.length, 2);
    assert.match(page, /<legend>(?:<svg[^>]*>.*?<\/svg>)?Guided check: Can you tell where this link goes/);
    // Each answer is an icon with its word kept for screen readers: here No is the cross, because No means a problem.
    assert.match(page, /<label class="choice problem"[^>]*><input type="radio" name="guided-0-0" value="no" checked>/);
    assert.match(page, /name="guided-0-0" value="no" checked/);
    assert.match(page, /value="Says &lt;Read more&gt;"/);
    assert.match(page, /Answered No on 2026-12-20: a problem to fix\./);
    assert.match(page, /<p id="guided-total" class="quiet">1 of 2 answered, 1 found a problem\.<\/p>/);
    const workbook = await writeViolations(join(folder, "v.xlsx"), [{ run, source: join(folder, "run.json") }], { buffer: true });
    const { default: XlsxPopulate } = await import("xlsx-populate");
    const sheet = (await XlsxPopulate.fromDataAsync(workbook)).sheet(0);
    const comments = [2, 3, 4].map((row) => String(sheet.cell(`V${row}`).value() ?? ""));
    assert.ok(comments.some((value) => /Guided check: Q\?\nAnswer: No \(a problem to fix\), 2026-12-20\nNote: Says <Read more>/.test(value)), comments.join(" | "));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
