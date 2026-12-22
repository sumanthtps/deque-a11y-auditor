// Adds AI second opinions to the speech checks of saved audit reports.
// npm run ai-review -- results/nvda.json [more.json ...]
import "./env.ts";
import { parseArgs } from "node:util";
import { messageOf, readJson, writeJson } from "./files.ts";
import { reviewReport } from "./ai-recipes.ts";
import { resolveAi } from "./ai-models.ts";
import type { Check, Run } from "./types.ts";

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { model: { type: "string" }, provider: { type: "string" }, limit: { type: "string", default: "40" } } });
  if (!positionals.length) throw new Error("Pass one or more audit JSON reports. Set A11Y_AI_PROVIDER first, as in docs/11-accuracy-and-ai.md.");
  const ai = await resolveAi({ ...process.env, ...(values.provider && { A11Y_AI_PROVIDER: values.provider }), ...(values.model && { A11Y_AI_MODEL: values.model }) }, { autoByDefault: true });
  if (!ai.model) throw new Error(ai.reason);
  console.log(`AI review with ${ai.label}.`);
  for (const file of positionals) {
    const report = await readJson<Run>(file);
    const reviewed = await reviewReport(report, { model: ai.model, label: ai.label, limit: Number(values.limit), concurrency: ai.concurrency, minIntervalMs: ai.minIntervalMs });
    await writeJson(file, report);
    const disagreements = (report.checks ?? []).filter((check) => check.aiReview?.assertions?.some(({ conveyed }) => conveyed === false));
    console.log(`${file}: reviewed ${reviewed} speech checks. The AI says ${disagreements.length} miss an expected part of the announcement.`);
    for (const check of disagreements) {
      console.log(`  step ${check.step} ${check.id} (${check.result}): ${(check.aiReview?.assertions ?? []).filter(({ conveyed }) => !conveyed).map(({ text, reason }) => `${text}: ${reason}`).join("; ")}`);
    }
  }
} catch (error) {
  console.error(messageOf(error));
  process.exitCode = 2;
}
