import "./env.ts";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { messageOf, readJson, writeJson } from "./files.ts";
import { writeHtmlReport } from "./reporting.ts";
import { writeViolations } from "./violations.ts";
import { compareRuns, loadRuns, sentence } from "./compare.ts";
import type { Run } from "./types.ts";

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      format: { type: "string", default: "html" },
      output: { type: "string" },
      title: { type: "string", default: "Accessibility audit" },
      "redact-screenshots": { type: "boolean" },
      baseline: { type: "string" },
    },
  });
  if (!positionals.length || !["html", "json", "xlsx"].includes(values.format)) {
    throw new Error("Usage: npm run report -- [--format html|json|xlsx] [--output path] [--baseline earlier-run.json] run.json [another-run.json]");
  }
  // A file holds one run, or a list of runs: the HTML report's Download JSON, `discover`, and --format json write lists.
  const entries = (await Promise.all(positionals.map(async (source) => {
    const json = await readJson<Run | Run[]>(source);
    const runs = Array.isArray(json) ? json : [json];
    if (!runs.length || !runs.every((run) => Array.isArray(run?.checks))) throw new Error(`Expected audit evidence in ${source}.`);
    return runs.map((run) => {
      if (run.result === "pass" && run.schemaVersion !== 2) {
        run.result = "incomplete";
        run.coverage = "This historical pass predates required-checkpoint and evidence validation. Rerun it before using the result for sign-off.";
      }
      return { run, source };
    });
  }))).flat();
  // With a baseline, new findings are marked and the HTML report opens with what is new, fixed and still open.
  const comparison = values.baseline ? compareRuns(await loadRuns(values.baseline), entries.map(({ run }) => run)) : null;
  if (comparison) console.log(`Compared with the baseline: ${sentence(comparison)}`);
  const output = values.output ?? `results/export.${values.format}`;
  if (values.format === "html") {
    const workbook = await writeViolations(`${output.replace(/\.html$/i, "")}-violations.xlsx`, entries);
    await writeHtmlReport(output, entries, values.title, { workbook, redact: values["redact-screenshots"], comparison });
  } else if (values.format === "xlsx") await writeViolations(output, entries);
  else await writeJson(output, entries.map(({ run }) => run));
  console.log(resolve(output));
} catch (error) {
  console.error(messageOf(error));
  process.exitCode = 2;
}
