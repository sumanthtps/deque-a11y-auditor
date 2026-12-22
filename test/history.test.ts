import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appendHistory, scoreOf, trendChart } from "../src/history.ts";
import { compareRuns } from "../src/compare-readers.ts";
import { writeHtmlReport } from "../src/reporting.ts";
import type { HistoryEntry } from "../src/history.ts";
import { asCheck, asRun } from "./helpers.ts";

const run = (passes: number, findings: number, at: string) => asRun({
  case: "List", screenReader: "nvda", result: "pass", finishedAt: at,
  checkpoints: [{ id: "2.4.3.a", result: passes > 0 ? "pass" : "fail" }, { id: "4.1.2.a", result: passes > 1 ? "pass" : "fail" }],
  checks: Array.from({ length: findings }, (_, index) => ({ id: `r${index}`, rule: {}, result: "needs-review", checkpoint: "1.3.1.a" })),
});

test("each run's scores are kept and drawn as a trend with its numbers in a table", async () => {
  const folder = await mkdtemp(join(tmpdir(), "history-"));
  try {
    assert.deepEqual(scoreOf(run(1, 2, "2026-12-01T00:00:00Z")), { at: "2026-12-01T00:00:00Z", case: "List", role: null, reader: "nvda", result: "pass", passRate: 0.5, findings: 2, byCheckpoint: { "1.3.1.a": 2 } });
    await appendHistory(join(folder, "h.json"), [run(0, 5, "2026-12-01T00:00:00Z")]);
    const history = await appendHistory(join(folder, "h.json"), [run(2, 1, "2026-12-02T00:00:00Z")]);
    assert.equal(history.length, 2);
    const chart = trendChart(history);
    assert.match(chart, /role="img"/);
    assert.match(chart, /went from 0% to 100%, and findings from 5 to 1/);
    assert.match(chart, /<table>/);
    const html = join(folder, "r.html");
    await writeHtmlReport(html, [{ run: { ...run(2, 1, "2026-12-02T00:00:00Z"), navigation: [], quickNav: { headings: [{ level: 1, text: "Jobs" }], links: [{ text: "Read more", href: "/a" }], fields: [], landmarks: [{ role: "main", text: "" }] } }, source: join(folder, "r.json") }], "Report", { history });
    const text = await (await import("node:fs/promises")).readFile(html, "utf8");
    assert.match(text, /Trend/);
    assert.match(text, /Screen reader lists/);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a step where one reader conveys the role and the other does not is reported", () => {
  const check = (announcements: string[]) => asCheck({ id: "4.1.2.a", step: 3, key: "Tab", expected: { name: ["Shortlisted only"], role: ["checkbox", "check box"] }, announcements });
  const findings = compareRuns(
    asRun({ screenReader: "voiceover", checks: [check(["Shortlisted only, unchecked, check box"])] }),
    asRun({ screenReader: "nvda", checks: [check(["Shortlisted only  clickable"])] }),
  );
  assert.equal(findings.length, 1);
  assert.deepEqual(findings[0].parts, ["role"]);
  assert.match(findings[0].summary, /NVDA did not convey the role/);
  assert.deepEqual(compareRuns(asRun({ checks: [check(["Shortlisted only check box"])] }), asRun({ checks: [check(["check box Shortlisted only"])] })), []);
});

test("two suite cases that share a plan keep separate trends", async () => {
  const { historyFor } = await import("../src/history.ts");
  const history = [
    { case: "Candidates", role: "interviewer", reader: "nvda", at: "1" },
    { case: "Candidates", role: "candidate", reader: "nvda", at: "2" },
    { case: "Candidates", role: "candidate", reader: "voiceover", at: "3" },
  ] as HistoryEntry[];
  assert.deepEqual(historyFor(history, asRun({ case: "Candidates", role: "candidate", screenReader: "nvda" })).map(({ at }) => at), ["2"]);
});
