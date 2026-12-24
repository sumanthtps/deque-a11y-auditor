// Joins the suite reports from several CI shards into one HTML report, Excel workbook, and suite.json.
//   node src/merge-reports.ts --output results/merged shard-a/suite.json shard-b/suite.json
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { basename } from "node:path";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { messageOf, writeJson } from "./files.ts";
import { writeHtmlReport } from "./reporting.ts";
import { writeViolations } from "./violations.ts";
import { appendHistory } from "./history.ts";

const order = ["runner-error", "fail", "incomplete", "browser-only", "pass"];

export function mergedResult(results: string[]) {
  return order.find((result) => results.includes(result)) ?? "pass";
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { output: { type: "string", default: "results/merged" }, name: { type: "string" }, history: { type: "string" } } });
    if (!positionals.length) throw new Error("Give the suite.json files to merge.");
    const entries = [];
    const runs = [];
    const results = [];
    for (const file of positionals) {
      const summary = JSON.parse(await readFile(file, "utf8"));
      results.push(summary.result);
      for (const run of summary.runs) {
        // Reports written on Windows use backslashes.
        const source = resolve(dirname(file), run.evidence.replaceAll("\\", "/"));
        const report = JSON.parse(await readFile(source, "utf8"));
        // Videos are copied in beside the merged report, so the uploaded folder plays them.
        if (report.video?.file) {
          try {
            const folder = resolve(values.output, "videos");
            await mkdir(folder, { recursive: true });
            for (const key of ["file", "captionsFile", "chaptersFile"]) {
              if (!report.video[key]) continue;
              const from = resolve(dirname(source), report.video[key].replaceAll("\\", "/"));
              const to = join(folder, `${entries.length + 1}-${basename(from)}`);
              await copyFile(from, to);
              report.video[key] = relative(dirname(source), to).split(sep).join("/");
            }
          } catch (error) {
            console.error(`Video for ${report.case} not copied: ${messageOf(error)}`);
            delete report.video;
          }
        }
        entries.push({ source, run: report });
        runs.push({ ...run, evidence: relative(resolve(values.output), source).split(sep).join("/") });
      }
    }
    const result = mergedResult(results);
    const name = values.name ?? `Audit across ${positionals.length} machines`;
    await writeJson(join(values.output, "suite.json"), { name, result, runs });
    const workbook = await writeViolations(join(values.output, "violations.xlsx"), entries);
    const history = values.history ? await appendHistory(resolve(values.history), entries.map(({ run }) => run)) : [];
    await writeHtmlReport(join(values.output, "index.html"), entries, name, { workbook, history });
    console.log(`Merged ${entries.length} runs from ${positionals.length} shards: ${result}. Open ${join(values.output, "index.html")}.`);
  } catch (error) {
    console.error(messageOf(error));
    process.exitCode = 2;
  }
}
