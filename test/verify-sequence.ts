// Runs the sample journey in the browser and checks the sequence findings, the full-page focus order
// map, and the vision check (with a stand-in AI command line tool, so no model or key is needed).
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import JSZip from "jszip";
import { createAuditSession, runAudit } from "../src/audit.ts";
import { decodePng } from "../src/png.ts";
import { evidenceBundle } from "../src/bundle.ts";
import { defaultCoverage } from "../src/checkpoints.ts";
import type { Check, NavStep, Run, Step } from "../src/types.ts";

const folder = await mkdtemp(join(tmpdir(), "vision-cli-"));
const tool = join(folder, "fake-vision");
const log = join(folder, "calls.log");
// Answers like a vision model would for the sample page: the checkbox label differs when the fault is on.
await writeFile(tool, `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
if (process.argv.includes("--version")) { console.log("1.0"); process.exit(0); }
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  appendFileSync(${JSON.stringify(log)}, "call\\n");
  const listed = input.slice(input.indexOf("in this order:"));
  const steps = JSON.parse(listed.slice(listed.indexOf("["), listed.lastIndexOf("]") + 1));
  const images = listed.match(/\\.png/g) ?? [];
  if (images.length !== steps.length) throw new Error("one image per step");
  console.log(JSON.stringify({ steps: steps.map((step) => ({
    step: step.step, visibleLabel: step.element.visibleLabelFromPage,
    labelMatches: step.element.accessibleName.includes(step.element.visibleLabelFromPage),
    notAnnounced: [], orderLooksRight: step.positionCheck.startsWith("Element positions found no problem") ? true : false,
    groupingMatches: null, reason: "Read from the map.",
  })) }));
});
`);
await chmod(tool, 0o755);
process.env.A11Y_AI_PROVIDER = "cli:claude";
process.env.A11Y_AI_CLI = tool;
process.env.A11Y_AI_CACHE = join(folder, "cache");

const session = createAuditSession({ browserOnly: true });
const errors = [];
try {
  const healthy = await runAudit({ "browser-only": true, report: "results/sequence-healthy.json", vision: true }, session);
  const control = await runAudit({ "browser-only": true, fault: "control", report: "results/sequence-control.json", vision: true }, session);
  try {
    for (const { report, reportPath } of [healthy, control]) {
      assert.ok(report.navigation.every((step: NavStep) => step.context), "every step records where focus was");
      assert.ok(report.navigation.every((step: NavStep) => step.screenshot), "with vision on, every step has a viewport screenshot");
      assert.ok(report.focusMap?.length, `the report has a focus order map: ${report.errors.join("; ")}`);
      const map = decodePng(await readFile(join(dirname(reportPath), report.focusMap[0].image)));
      assert.ok(map.height >= 600, "the map is a full-page image");
      assert.ok(report.navigation.filter((step: NavStep) => step.mapBox).length >= 3, "focused steps have a place on the map");
      assert.equal(report.vision!.model, "Claude Code CLI");
      assert.equal(report.vision!.failedRequests, 0);
      assert.ok(report.vision!.steps! >= 3 && report.vision!.requests === Math.ceil(report.vision!.steps! / 4), "steps are sent in batches of four");
      const html = await readFile(reportPath.replace(/\.json$/, ".html"), "utf8");
      assert.match(html, /Focus order map/);
      const zip = await JSZip.loadAsync(await evidenceBundle([{ run: report, source: reportPath }]));
      assert.ok(zip.file(/^maps\/run-1-focus-map-1\.png$/).length, "the download holds the map");
    }
    const kinds = (report: Run) => report.checks.filter((check: Check) => check.rule).map((check: Check) => check.id);
    assert.ok(!kinds(healthy.report).includes("sequence-label-in-name"), "the healthy page has no label mismatch");
    assert.ok(!kinds(healthy.report).includes("ai-vision-label"));
    const mismatch = control.report.checks.find((check: Check) => check.id === "sequence-label-in-name");
    assert.ok(mismatch, "the fault that renames the checkbox is caught from the page");
    assert.match(mismatch.summary ?? "", /Shortlisted only.*Miscellaneous option/);
    assert.equal(mismatch.result, "needs-review");
    assert.ok(kinds(control.report).includes("ai-vision-label"), "the vision check reports it too");
    assert.ok(!kinds(healthy.report).includes("sequence-direction"), "the sample journey moves in reading order");
    assert.deepEqual(defaultCoverage.map((id) => healthy.report.checkpoints!.find((entry) => entry.id === id)!.result), ["pass", "blocked", "blocked"], "advisory findings change no verdict");
    // A second vision run on the same images is answered from the cache.
    const before = (await readFile(log, "utf8")).split("\n").filter(Boolean).length;
    const again = await runAudit({ "browser-only": true, report: "results/sequence-healthy-again.json", vision: true }, session);
    const after = (await readFile(log, "utf8")).split("\n").filter(Boolean).length;
    console.log(`Vision: first run ${healthy.report.vision!.durationMs} ms in ${healthy.report.vision!.requests} calls; repeat ${again.report.vision!.durationMs} ms with ${after - before} new calls.`);
    assert.ok(after - before < again.report.vision!.requests!, `repeat runs use the cache: ${after - before} new calls for ${again.report.vision!.requests} requests`);
  } catch (error) {
    errors.push(error);
  }
} finally {
  await session.close().catch((error) => errors.push(error));
  await rm(folder, { recursive: true, force: true });
}
if (errors.length) {
  for (const error of errors) console.error(error);
  process.exitCode = 1;
} else {
  console.log("Sequence findings, focus order map, and vision check verified.");
}
