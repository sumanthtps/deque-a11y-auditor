// The vision check: an AI model looks at each step's part of the focus order map and compares it with
// what was announced. It looks for a visible label that is not in the spoken name (WCAG 2.5.3), visible
// text or controls that were never announced, a focus move that looks wrong, and visible grouping that
// the announcement missed. Focus direction itself is decided from element positions; the model only
// backs that up. Every finding is advisory and none changes a verdict.
//
//   npm run vision -- results/browser-only.json [--provider auto|ollama|cli:claude|...] [--model id] [--batch 4]
import "./env.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { generateJson, mapLimit, resolveAi } from "./ai-models.ts";
import { downscale, viewAround } from "./focus-map.ts";
import { crop, decodePng, encodePng } from "./png.ts";
import { readScreenshot } from "./screenshot.ts";
import { writeHtmlReport } from "./reporting.ts";
import { writeViolations } from "./violations.ts";
import type { AiSetup } from "./ai-models.ts";
import type { Image } from "./png.ts";
import type { Check, FocusMapSegment, NavStep, Run } from "./types.ts";
import { messageOf } from "./files.ts";

// Most vision models shrink images to about this size, so views are cut to fit it and stay sharp.
const maxSide = 1024;

const visionSystem = `You check web accessibility from screenshots. Each image is part of a focus order map: every element that took keyboard focus has a blue frame and a black badge with its step number; an arrow joins each step to the next. A red frame or arrow marks a move that element positions already flagged.
For each step you are given, look at the frame with that step's number and compare it with what the screen reader said and the element's accessible name.
- visibleLabel: the text a sighted person reads as this control's label, "" if none.
- labelMatches: false if the visible label words are not inside the spoken or accessible name, true if they are, null if you cannot see a label.
- notAnnounced: visible text inside this control, or a control right next to it that clearly belongs to it, that was not said. Short phrases. [] if none.
- orderLooksRight: is moving from the previous number to this number a natural reading move for this layout? null if there is no previous number in view.
- groupingMatches: if the control sits inside a visible group (a box, a fieldset, a heading over a set of controls, a dialog), was that group's name given in the context or speech? null if there is no visible group.
- reason: under 15 words.
Only report what the image shows. Do not guess at what is outside it.`;

const stepSchema = z.strictObject({
  step: z.number().int(),
  visibleLabel: z.string(),
  labelMatches: z.boolean().nullable(),
  notAnnounced: z.array(z.string()),
  orderLooksRight: z.boolean().nullable(),
  groupingMatches: z.boolean().nullable(),
  reason: z.string(),
});
export const visionSchema = z.strictObject({ steps: z.array(stepSchema) });

const rules: Record<string, { checkpoint: string; help: string; slug: string }> = {
  label: { checkpoint: "2.5.3.a", help: "Include the visible label text in the accessible name.", slug: "label-in-name" },
  unannounced: { checkpoint: "4.1.2.a", help: "Expose visible text and controls to screen readers.", slug: "name-role-value" },
  order: { checkpoint: "2.4.3.a", help: "Focus should move through the page in reading order.", slug: "focus-order" },
  grouping: { checkpoint: "1.3.1.d", help: "Name visible groups of controls so their names are announced.", slug: "info-and-relationships" },
};

function visionCheck(kind: string, step: NavStep, summary: string, label: string): Check {
  const rule = rules[kind];
  return {
    id: `ai-vision-${kind}`, result: "advisory", step: step.number, key: step.key, journeyStep: true, checkpoint: rule.checkpoint,
    summary, foundBy: label, issueType: "Best Practice",
    rule: { id: `ai-vision-${kind}`, description: summary, help: rule.help, url: `https://www.w3.org/WAI/WCAG22/Understanding/${rule.slug}`, tags: ["ai-vision", "advisory"], severity: "Minor" },
  };
}

const heardAt = (report: Run, number: NavStep["number"]) => report.checks.filter((check: Check) => check.step === number && !check.rule).flatMap((check: Check) => check.announcements ?? []).filter(Boolean);

// Cuts one view per step: the step with its previous and next neighbours, from the focus order map.
// A step without a map gets its own viewport screenshot.
export async function stepViews(report: Run, reportPath: string, folder: string) {
  const maps = new Map<NavStep["number"], { image: Image; segment: FocusMapSegment }>();
  const views: { step: NavStep; file: string }[] = [];
  await mkdir(folder, { recursive: true });
  for (const segment of report.focusMap ?? []) {
    let image: Image;
    try {
      image = decodePng(await readScreenshot(reportPath, segment.image));
    } catch {
      continue;
    }
    for (const number of segment.steps) maps.set(number, { image, segment });
  }
  for (const step of report.navigation ?? []) {
    if (!step.context?.focused) continue;
    const found = maps.get(step.number);
    let view: Image | null = null;
    if (found) {
      const { image, segment } = found;
      const at = segment.steps.indexOf(step.number);
      const near = [segment.steps[at - 1], step.number, segment.steps[at + 1]]
        .map((number) => report.navigation.find((entry) => entry.number === number)?.mapBox).filter(Boolean);
      let box = viewAround(image, near);
      // Neighbours far apart would shrink the view too much, so fall back to the step alone.
      if (box && Math.max(box.width, box.height) > maxSide * 1.6) box = viewAround(image, [step.mapBox]);
      if (box) view = downscale(crop(image, box), maxSide);
    }
    if (!view && step.screenshot) {
      try {
        view = downscale(decodePng(await readScreenshot(reportPath, step.screenshot)), maxSide);
      } catch {
        view = null;
      }
    }
    if (!view) continue;
    const file = join(folder, `step-${step.number}.png`);
    await writeFile(file, encodePng(view));
    views.push({ step, file });
  }
  return views;
}

function describe(report: Run, step: NavStep) {
  // Only steps with a focused element get a view, so the context is set.
  const context = step.context!;
  const positions = report.checks.filter((check: Check) => check.step === step.number && check.id === "sequence-direction").map((check: Check) => check.summary);
  return {
    step: step.number,
    key: step.key,
    element: { tag: context.tag, role: context.role, accessibleName: context.accessibleName, visibleLabelFromPage: context.visibleLabel },
    heard: heardAt(report, step.number),
    context: { group: context.group?.name, dialog: context.dialog?.name, list: context.list, column: context.column },
    positionCheck: positions.length ? positions : "Element positions found no problem with this move.",
  };
}

// Adds advisory ai-vision checks to the report and a summary under report.vision.
export async function runVision(report: Run, reportPath: string, ai: AiSetup, { batch = 4, log = console.log } = {}) {
  const started = Date.now();
  const folder = join(dirname(resolve(reportPath)), `${basename(reportPath, ".json")}-screenshots`, report.runId ?? "run", "vision");
  const views = await stepViews(report, reportPath, folder);
  const batches: (typeof views)[] = [];
  for (let index = 0; index < views.length; index += batch) batches.push(views.slice(index, index + batch));
  let failed = 0;
  let requests = 0;
  let last = 0;
  const ask = async (group: typeof views) => {
    if (ai.minIntervalMs) {
      const wait = last + ai.minIntervalMs - Date.now();
      last = Math.max(Date.now(), last + ai.minIntervalMs);
      if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    }
    requests++;
    const prompt = `Steps, one image each, in this order:\n${JSON.stringify(group.map(({ step }) => describe(report, step)), null, 1)}`;
    const { steps } = await generateJson({ model: ai.model, system: visionSystem, prompt, schema: visionSchema, images: group.map(({ file }) => file), timeoutMs: 600_000, maxOutputTokens: 400 * group.length });
    return steps;
  };
  const answers = await mapLimit(batches, ai.concurrency ?? 1, async (group) => {
    try {
      return await ask(group);
    } catch (error) {
      failed++;
      log(`Vision check failed for steps ${group.map(({ step }) => step.number).join(", ")}: ${messageOf(error)}`);
      if (group.length === 1) return [];
      // Small local models often cannot answer for several images at once, but can for one, so the
      // steps of a failed batch are asked again one at a time.
      const single: z.infer<typeof stepSchema>[] = [];
      for (const view of group) {
        try {
          single.push(...await ask([view]));
        } catch (retry) {
          failed++;
          log(`Vision check failed for step ${view.step.number}: ${messageOf(retry)}`);
        }
      }
      return single;
    }
  });
  report.checks = report.checks.filter((check: Check) => !check.id?.startsWith("ai-vision-"));
  let agree = 0;
  let disagree = 0;
  for (const answer of answers.flat()) {
    const step = report.navigation.find((entry) => entry.number === answer.step);
    if (!step) continue;
    step.vision = answer;
    const flagged = report.checks.some((check: Check) => check.step === step.number && check.id === "sequence-direction");
    if (answer.orderLooksRight !== null) (answer.orderLooksRight === !flagged ? agree++ : disagree++);
    if (answer.labelMatches === false && answer.visibleLabel) {
      report.checks.push(visionCheck("label", step, `Step ${step.number}: the visible label "${answer.visibleLabel}" is not in what was announced (${answer.reason}).`, ai.label));
    }
    if (answer.notAnnounced.length) {
      report.checks.push(visionCheck("unannounced", step, `Step ${step.number}: visible but not announced: ${answer.notAnnounced.join("; ")}.`, ai.label));
    }
    if (answer.orderLooksRight === false) {
      report.checks.push(visionCheck("order", step, `Step ${step.number}: the move here looks out of order (${answer.reason}). Element positions ${flagged ? "flagged it too" : "found no problem"}.`, ai.label));
    }
    if (answer.groupingMatches === false) {
      report.checks.push(visionCheck("grouping", step, `Step ${step.number}: the control sits in a visible group whose name was not announced (${answer.reason}).`, ai.label));
    }
  }
  report.vision = {
    model: ai.label, steps: views.length, requests, failedRequests: failed, batch,
    orderAgreesWithPositions: agree, orderDisagreesWithPositions: disagree, durationMs: Date.now() - started,
  };
  log(`Vision check: ${views.length} steps in ${requests} requests, ${failed} failed, ${Math.round(report.vision.durationMs! / 1000)} s.`);
  return report.vision;
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { provider: { type: "string" }, model: { type: "string" }, batch: { type: "string" } } });
    if (!positionals.length) throw new Error("Give one or more audit JSON reports.");
    const env = { ...process.env, ...(values.provider && { A11Y_AI_PROVIDER: values.provider }), ...(values.model && { A11Y_AI_MODEL: values.model }) };
    const ai = await resolveAi(env, { autoByDefault: true });
    if (!ai.model) {
      console.log(`Vision check skipped: ${ai.reason}`);
      process.exit(0);
    }
    console.log(`Vision check with ${ai.label}.`);
    for (const file of positionals) {
      const reportPath = resolve(file);
      const report = JSON.parse(await readFile(reportPath, "utf8"));
      await runVision(report, reportPath, ai, { batch: Number(values.batch ?? 4) });
      await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
      const base = reportPath.replace(/\.json$/i, "");
      const entries = [{ run: report, source: reportPath }];
      await writeViolations(`${base}-violations.xlsx`, entries);
      await writeHtmlReport(`${base}.html`, entries, "Accessibility audit", { workbook: `${base}-violations.xlsx` });
      console.log(`Updated ${base}.html`);
    }
  } catch (error) {
    console.error(messageOf(error));
    process.exitCode = 2;
  }
}
