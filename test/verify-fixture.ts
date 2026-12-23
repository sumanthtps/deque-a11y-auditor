import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { borderColor } from "../src/capture.ts";
import { decodePng } from "../src/png.ts";
import { createAuditSession, runAudit } from "../src/audit.ts";
import { writeHtmlReport } from "../src/reporting.ts";
import { defaultCoverage } from "../src/checkpoints.ts";
import { writeViolations } from "../src/violations.ts";
import { messageOf } from "../src/files.ts";
import type { Run, RunEntry } from "../src/types.ts";

const browserOnly = process.argv.includes("--browser-only");
const variants = [
  { name: "healthy", fault: null, code: 0, results: browserOnly ? ["pass", "blocked", "blocked"] : ["pass", "pass", "pass"] },
  { name: "focus", fault: "focus", code: 1, results: browserOnly ? ["fail", "blocked", "blocked"] : ["fail", "pass", "pass"] },
  ...(!browserOnly ? [
    { name: "control", fault: "control", code: 1, results: ["pass", "fail", "pass"] },
    { name: "status", fault: "status", code: 1, results: ["pass", "pass", "fail"] },
  ] : []),
];

async function checkBorders({ navigation }: Run, source: string) {
  const colors = ["pass", "fail", "blocked", "observed"].map((result) => borderColor(result).join());
  for (const step of navigation) {
    assert.ok(step.elementScreenshot, `Step ${step.number} needs an element screenshot: ${step.screenshotError}`);
    const { width, height, pixels } = decodePng(await readFile(join(dirname(source), step.elementScreenshot!)));
    const counts = new Map(colors.map((color) => [color, 0]));
    for (let index = 0; index < width * height * 3; index += 3) {
      const color = pixels.subarray(index, index + 3).join();
      if (counts.has(color)) counts.set(color, counts.get(color)! + 1);
    }
    const [drawn] = [...counts].sort((a, b) => b[1] - a[1])[0];
    assert.equal(drawn, borderColor(step.result).join(), `Step ${step.number} (${step.result}) has the wrong border`);
    assert.ok(counts.get(drawn)! > 200);
  }
}

const session = createAuditSession({ browserOnly });
const errors: unknown[] = [];
const entries: RunEntry[] = [];
const prefix = browserOnly ? "browser" : "native";
try {
  for (const variant of variants) {
    try {
      const { code, report, reportPath } = await runAudit({
        "browser-only": browserOnly, fault: variant.fault ?? undefined, report: `results/${prefix}-${variant.name}.json`,
      }, session);
      entries.push({ run: report, source: reportPath });
      assert.equal(code, variant.code, `${variant.name}: unexpected runner exit`);
      assert.deepEqual(defaultCoverage.map((id) => report.checkpoints!.find((entry) => entry.id === id)!.result), variant.results, variant.name);
      if (variant.fault !== "status") await checkBorders(report, reportPath);
      if (variant.fault) assert.ok(report.navigation.some(({ screenshot }) => screenshot), `${variant.name}: missing failure screenshot`);
    } catch (error) {
      errors.push(error);
    }
  }
} finally {
  await session.close().catch((error) => errors.push(error));
}
const workbook = await writeViolations(`results/${prefix}-verification-violations.xlsx`, entries);
await writeHtmlReport(`results/${prefix}-verification.html`, entries, "Checkpoint verification", { workbook });
assert.equal(errors.length, 0, errors.map((error) => messageOf(error)).join("\n"));
