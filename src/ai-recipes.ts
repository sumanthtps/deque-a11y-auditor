// Optional AI checks. Each recipe sends only speech text and expectations to the model, never page
// content or credentials, and returns structured, validated answers. Nothing here turns a result into
// a pass: an AI verdict is a second opinion that a person confirms.
import { z } from "zod";
import { generateJson, mapLimit } from "./ai-models.ts";
import type { AiModel } from "./ai-models.ts";
import type { ControlExpectation } from "./checkpoints.ts";
import type { Check, Run } from "./types.ts";
import { messageOf } from "./files.ts";

const verdictSchema = z.strictObject({
  verdicts: z.array(z.strictObject({
    index: z.number().int().min(0),
    holds: z.boolean().nullable(),
    reason: z.string(),
  })),
});

const readerNames: Record<string, string> = { nvda: "NVDA", voiceover: "VoiceOver on macOS", jaws: "JAWS" };

const judgeSystem = [
  "You check screen reader announcements for accessibility testing.",
  "For each numbered assertion, decide only from the announcement text whether the assertion is true. Answer holds: true or holds: false.",
  "Accept the screen reader's usual wording for roles and states, for example 'check box' or 'tick box' for checkbox, 'unticked' for not checked, 'grouping' for group, 'selected' for a checked radio button, 'table' only for a table and not for a grid.",
  "A name, value, number, or position is conveyed only if its words or digits are actually in the announcement. Never assume anything that was not spoken.",
  "Some assertions say that something is NOT conveyed. Such an assertion holds when the thing is absent from the announcement. For example, 'Numeric value 90 is not conveyed' holds for 'Seek slider 1 minute 30 seconds'.",
  "Text cannot show a mode switch, a sound, or anything else that is not spoken words. For such an assertion answer holds: null.",
  "Answer every assertion once, with a reason of fewer than ten words.",
].join(" ");

const verdictItem = z.strictObject({ index: z.number().int().min(0), holds: z.boolean().nullable(), reason: z.string() });
const batchSchema = z.strictObject({
  results: z.array(z.strictObject({ item: z.number().int().min(0), verdicts: z.array(verdictItem) })),
});

// What the model decided about one assertion: conveyed, not conveyed, or null when text cannot tell.
export interface AssertionVerdict {
  conveyed: boolean | null;
  reason: string;
}

type Verdict = z.infer<typeof verdictItem>;

const inOrder = (assertions: string[], verdicts: Verdict[] | undefined): AssertionVerdict[] => {
  const byIndex = new Map((verdicts ?? []).map((verdict) => [verdict.index, verdict]));
  return assertions.map((_, index: number) => {
    const verdict = byIndex.get(index);
    return verdict ? { conveyed: verdict.holds ?? null, reason: verdict.reason } : { conveyed: null, reason: "The model gave no answer." };
  });
};

// Recipe 1 for many announcements in one request, which keeps within the request limits of free tiers.
// items: [{ speech: [..], assertions: [..] }]. Returns one list of verdicts for each item, in order.
export async function judgeSpeechBatch({ model, screenReader, items, timeoutMs = 90_000 }: { model: AiModel; screenReader: string; items: { speech: string | string[]; assertions: string[] }[]; timeoutMs?: number }): Promise<AssertionVerdict[][]> {
  if (!items.length) return [];
  const output = await generateJson({
    model, timeoutMs, maxOutputTokens: 6000, schema: batchSchema,
    system: `${judgeSystem} Each numbered item is a separate announcement with its own assertions. Answer every item.`,
    prompt: JSON.stringify({
      screenReader: readerNames[screenReader] ?? screenReader,
      items: items.map(({ speech, assertions }, item) => ({ item, announcement: speech, assertions: assertions.map((text: string, index: number) => ({ index, text })) })),
    }),
  });
  const byItem = new Map(output.results.map((result) => [result.item, result.verdicts]));
  return items.map(({ assertions }, item) => inOrder(assertions, byItem.get(item)));
}

// Recipe 1: decides, for each expectation such as "Role 'checkbox' is conveyed", whether the captured
// announcement conveys it. Screen readers word things differently ("check box", "tick box"), which a
// phrase list misses and a model can recognise.
export async function judgeSpeech({ model, screenReader, speech, assertions, timeoutMs = 45_000 }: { model: AiModel; screenReader: string | null | undefined; speech: string | string[]; assertions: string[]; timeoutMs?: number }): Promise<AssertionVerdict[]> {
  if (!assertions.length) return [];
  const output = await generateJson({
    model, timeoutMs, schema: verdictSchema, system: judgeSystem,
    prompt: JSON.stringify({
      screenReader: readerNames[screenReader ?? ""] ?? screenReader,
      announcement: speech,
      assertions: assertions.map((text: string, index: number) => ({ index, text })),
    }),
  });
  return inOrder(assertions, output.verdicts);
}

// Builds plain-language assertions from a control expectation in a test plan.
export function controlAssertions(expected: Partial<ControlExpectation> = {}) {
  const list: string[] = [];
  const describe = (label: string, phrases: string[] | undefined) => phrases?.length && list.push(`${label} ${phrases.map((phrase: string) => `'${phrase}'`).join(" or ")} is conveyed`);
  describe("Name", expected.name);
  describe("Role", expected.role);
  describe("State", expected.state);
  describe("Value", expected.value);
  for (const phrase of expected.reject ?? []) list.push(`'${phrase}' is not conveyed`);
  return list;
}

const reviewSchema = z.strictObject({
  meaningful: z.boolean(),
  problems: z.array(z.string()),
  suggestion: z.string(),
});

// What a good result looks like for each checkpoint, so the model judges against the same points a
// tester would. The answers stay advisory: the scripted checks decide the verdict.
export const rubrics: Record<string, string[]> = {
  "4.1.2.a": ["The name says what the control does, in words a sighted user would also recognise.", "The role matches how the control behaves (button, link, checkbox, tab).", "Any state that matters (pressed, expanded, checked, selected, disabled) is announced.", "Nothing is said twice, and no developer text (ids, class names) is read."],
  "4.1.3.a": ["The message says what happened (saved, sent, 3 results), not only that something changed.", "It is short enough to hear in full before the next key press.", "It does not move focus or repeat the whole page."],
  "2.4.6.a": ["The heading names the topic of the section below it.", "Headings at one level can be told apart out of context."],
  "2.4.6.b": ["The label says what to enter or choose.", "Required fields and formats are part of the label or its description."],
  "1.1.1.a": ["The text says where the image link goes or what it does, not what the picture shows."],
  "1.1.1.b": ["The text gives the information the image gives, in one or two sentences.", "It does not start with \"image of\"."],
  "2.4.4.a": ["The link text, with its sentence or list item, says where the link goes.", "Links to different places have different text."],
  "3.3.1.b": ["The error names the field.", "It says how to fix the problem."],
};
export const rubricFor = (checkpoint: string) => rubrics[checkpoint] ?? rubrics[String(checkpoint).replace(/\.[a-z]$/, ".a")] ?? [];

// Recipe 2: says whether an announcement makes sense to someone who cannot see the page, for
// example a name that only says "button" or repeats itself, and suggests a better one.
export async function reviewAnnouncement({ model, screenReader, speech, context = "", checkpoint = "4.1.2.a", timeoutMs = 45_000 }: { model: AiModel; screenReader: string | null | undefined; speech: string | string[]; context?: string; checkpoint?: string; timeoutMs?: number }) {
  const rubric = rubricFor(checkpoint);
  // A status message is not a control: it has no role or state to judge, only whether its words are clear.
  const message = String(checkpoint).startsWith("4.1.3");
  return generateJson({
    model, timeoutMs, maxOutputTokens: 1000, schema: reviewSchema,
    system: [
      ...(message ? [
        "You review what a screen reader announced when a status message appeared on the page, without focus moving.",
        "Judge whether a blind user would understand what happened from the announcement alone.",
        "List concrete problems such as a vague, cut off, or repeated message. Do not ask for a role or state. Leave the list empty when there are none.",
      ] : [
        "You review what a screen reader announced when keyboard focus reached a control.",
        "Judge whether a blind user could tell what the control is, what it does, and its state.",
        "List concrete problems such as a missing or vague name, a name that repeats the role, or a missing state. Leave the list empty when there are none.",
      ]),
      "Suggest a better announcement in the screen reader's style, or an empty string when none is needed.",
      ...(rubric.length ? ["Check it against each point of this rubric, and list each point it misses as a problem:", ...rubric.map((point, index: number) => `${index + 1}. ${point}`)] : []),
    ].join(" "),
    prompt: JSON.stringify({ screenReader: readerNames[screenReader ?? ""] ?? screenReader, announcement: speech, context, checkpoint }),
  });
}

// Runs both recipes on the control and status checks of an audit report that captured speech.
// Adds an aiReview to each, and leaves every result as it was.
export async function reviewReport(report: Run, { model, label, limit = 40, concurrency = 2, minIntervalMs = 0 }: { model: AiModel; label?: string; limit?: number; concurrency?: number; minIntervalMs?: number }) {
  const name = label ?? (typeof model === "string" ? model : "kind" in model ? model.label : model.modelId);
  const work: { check: Check; assertions: string[] }[] = [];
  for (const check of report.checks ?? []) {
    if (work.length >= limit || !check.announcements?.length) continue;
    const assertions = check.id === "4.1.2.a" ? controlAssertions(check.expected as Partial<ControlExpectation> | undefined)
      : check.id === "4.1.3.a" && check.expected ? [`The message '${check.expected}' is conveyed`] : [];
    if (assertions.length) work.push({ check, assertions });
  }
  let next = 0;
  // Free tiers with a rate limit get one call at a time, spaced out.
  await mapLimit(work, minIntervalMs ? 1 : concurrency, async ({ check, assertions }) => {
    const wait = next - Date.now();
    next = Math.max(Date.now(), next) + minIntervalMs * 2;
    if (wait > 0) await new Promise<void>((done) => setTimeout(done, wait));
    try {
      const speech = check.announcements ?? [];
      const verdicts = await judgeSpeech({ model, screenReader: report.screenReader, speech, assertions });
      const review = ["4.1.2.a", "4.1.3.a"].includes(check.id)
        ? await reviewAnnouncement({ model, screenReader: report.screenReader, speech, context: `Expected: ${assertions.join("; ")}`, checkpoint: check.id })
        : null;
      check.aiReview = { model: name, assertions: assertions.map((text: string, index: number) => ({ text, ...verdicts[index] })), ...(review && { announcement: review }) };
    } catch (error) {
      check.aiReview = { model: name, error: messageOf(error).slice(0, 300) };
    }
  });
  return work.length;
}
