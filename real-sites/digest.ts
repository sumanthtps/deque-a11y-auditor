// Test-only: prints, for each site's auto report, the issue list the report shows (one line each), and
// what the screen reader said, so the results can be compared by hand with the live pages.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { issueList } from "../src/issues.ts";

const root = process.argv[2];
const clip = (text: unknown, n = 140) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, n);
for (const site of readdirSync(root).filter((name) => existsSync(join(root, name, "run.log")))) {
  const folder = join(root, site);
  const files = readdirSync(folder).filter((name) => /^(page|spoken)-\d+\.json$/.test(name)).sort();
  const entries = files.map((name) => ({ run: JSON.parse(readFileSync(join(folder, name), "utf8")), source: join(folder, name) }));
  console.log(`\n######## ${site}: ${files.length} runs`);
  for (const { run, source } of entries) {
    const checks = run.checks ?? [];
    console.log(`-- ${source.split("/").pop()} ${clip(run.page ?? run.case, 80)} result=${run.result} checks=${checks.length} errors=${clip((run.errors ?? []).join(" | "), 200)}`);
    const fails = Map.groupBy(checks.filter((check: any) => check.result === "fail"), (check: any) => check.id);
    if (fails.size) console.log(`   fails: ${[...fails].map(([id, list]) => `${id}(${list.length})`).join(" ")}`);
    const reviews = Map.groupBy(checks.filter((check: any) => check.result === "needs-review" && /^sr-|^kb-/.test(check.id)), (check: any) => check.id);
    if (reviews.size) console.log(`   review: ${[...reviews].map(([id, list]) => `${id}(${list.length})`).join(" ")}`);
    if (run.heard) console.log(`   heard ${run.heard.length}: ${run.heard.slice(0, 25).map((h: any) => clip(h.text, 70)).join(" ‖ ")}`);
    if (run.tabHeard) console.log(`   tabHeard ${run.tabHeard.length}: ${run.tabHeard.slice(0, 20).map((h: any) => `[${clip(h.expected?.role ?? h.role, 12)} ${clip(h.expected?.name ?? h.name, 30)}] ${clip(h.speech ?? h.text, 70)}`).join(" ‖ ")}`);
    if (run.pressHeard) console.log(`   pressHeard ${run.pressHeard.length}: ${run.pressHeard.slice(0, 10).map((h: any) => `${h.rule}:${h.verdict}:${clip(h.speech, 60)}`).join(" ‖ ")}`);
  }
  const issues = issueList(entries as any);
  console.log(`== ${issues.length} issues`);
  for (const issue of issues) {
    const c = issue.lead.check as any;
    console.log(`[${issue.result}|${issue.severity ?? "-"}] ${c.id} x${issue.count} by ${issue.foundBy.join("+")} | ${clip(c.summary ?? c.help, 150)} | at ${clip(c.selector, 90)} | ${clip(c.sourceCode, 110)}`);
  }
}
