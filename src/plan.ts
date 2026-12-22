import "./env.ts";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { messageOf, readJson, writeJson } from "./files.ts";
import { approveDraft, draftPlan } from "./planner.ts";
import { resolveAi } from "./ai-models.ts";
import { planSchema } from "./checkpoints.ts";

try {
  const { values } = parseArgs({
    options: {
      input: { type: "string" },
      catalog: { type: "string" },
      output: { type: "string" },
      model: { type: "string" },
      validate: { type: "string" },
      approve: { type: "string" },
    },
  });
  if (values.validate) {
    if (values.input || values.catalog || values.output || values.model || values.approve) {
      throw new Error("Use --validate by itself to validate a saved plan.");
    }
    const plan = planSchema.parse(await readJson(values.validate));
    console.log(`Valid plan "${plan.name}" with ${plan.steps.length} steps.`);
  } else if (values.approve) {
    if (!values.input || !values.output || values.model || values.catalog) {
      throw new Error("After checking each step against the QA case, supply --approve draft.json --input case.md --output plan.json.");
    }
    const result = approveDraft(await readJson(values.approve), await readFile(values.input, "utf8"));
    console.log(`Saved reviewed plan ${await writeJson(values.output, result)}`);
  } else {
    if (!values.input || !values.catalog || !values.output) throw new Error("Pass --input, --catalog, and --output.");
    // A11Y_PLAN_MODEL keeps working with the AI Gateway. Any provider from docs/11-accuracy-and-ai.md works too.
    const planModel = values.model ?? process.env.A11Y_PLAN_MODEL;
    const ai = await resolveAi({ ...process.env, ...(planModel && { A11Y_AI_MODEL: planModel }) });
    if (!ai.model) throw new Error(`${ai.reason} See docs/11-accuracy-and-ai.md.`);
    const plan = await draftPlan({
      model: ai.model,
      description: await readFile(values.input, "utf8"),
      catalog: await readJson(values.catalog),
    });
    console.log(`Saved ${await writeJson(values.output, plan)}`);
  }
} catch (error) {
  console.error(messageOf(error));
  process.exitCode = 2;
}
