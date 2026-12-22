import { createHash } from "node:crypto";
import { generateJson } from "./ai-models.ts";
import type { AiModel } from "./ai-models.ts";
import { z } from "zod";
import { keys, planSchema } from "./checkpoints.ts";

export const catalogSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9-]*$/),
  z.strictObject({ selector: z.string().trim().min(1), purpose: z.string().trim().min(1) }),
).refine((catalog) => Object.keys(catalog).length > 0, "The catalog must contain a target.");

const phraseList = z.array(z.string());
const draftSchema = z.strictObject({
  name: z.string(),
  clarification: z.array(z.string()),
  steps: z.array(z.strictObject({
    key: z.enum(keys),
    focusTarget: z.string().nullable(),
    control: z.strictObject({
      name: phraseList, role: phraseList, state: phraseList, value: phraseList, reject: phraseList,
    }).nullable(),
    status: z.strictObject({ target: z.string(), message: z.string() }).nullable(),
  })),
});

export function sourceDigest(description: string) {
  return createHash("sha256").update(description).digest("hex");
}

export function approveDraft(plan: unknown, description: string) {
  const { draft, ...approved } = planSchema.parse(plan);
  if (!draft || draft.sourceSha256 !== sourceDigest(description)) throw new Error("The QA case does not match the draft's source.");
  return planSchema.parse(approved);
}

export async function draftPlan({ model, description, catalog }: { model: AiModel; description: string; catalog: unknown }) {
  const targets = catalogSchema.parse(catalog);
  if (!description.trim() || description.length > 12000) {
    throw new Error("Supply a QA case between 1 and 12,000 characters.");
  }

  const output = await generateJson({
    model,
    maxOutputTokens: 5000,
    timeoutMs: 45_000,
    schema: draftSchema,
    system: [
      "Translate a QA case to a declarative keyboard accessibility test.",
      "Use only exact keys from the supplied catalog for focusTarget and status.target.",
      "Create one step per explicit keypress. Use Tab or Shift+Tab sequences for keyboard navigation.",
      "Expected behavior must come from the QA case, never guess an outcome or detect defects.",
      "Use one or more alternative phrases per applicable control field; use empty arrays otherwise.",
      "Attach a status expectation to the action that triggers it, and expect focus to stay on the specified control when the case says so.",
      "Each step must include at least one of focusTarget, control, or status. If required information is missing, give a concise clarification and return no steps.",
    ].join(" "),
    prompt: JSON.stringify({
      qaCase: description,
      targets: Object.fromEntries(Object.entries(targets).map(([key, value]) => [key, value.purpose])),
    }),
  });

  if (output.clarification.length > 0) {
    throw new Error(`Plan needs clarification: ${output.clarification.join("; ")}`);
  }
  const selector = (name: string) => {
    if (!Object.hasOwn(targets, name)) throw new Error(`Generated plan used unknown target "${name}".`);
    return targets[name].selector;
  };
  const steps = output.steps.map(({ key, focusTarget, control, status }) => ({
    key,
    ...(focusTarget && { focus: selector(focusTarget) }),
    ...(control && { control: Object.fromEntries(Object.entries(control).filter(([, phrases]) => phrases.length > 0)) }),
    ...(status && { status: { selector: selector(status.target), message: status.message } }),
  }));
  return planSchema.parse({ name: output.name, draft: { sourceSha256: sourceDigest(description) }, steps });
}
