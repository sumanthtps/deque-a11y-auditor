// results.json: one documented file per run, written for AI agents and other programs first. The HTML report,
// the MCP tools and the command line all read the same findings: the issues come from issueList, the list the
// HTML report shows, so a program and a person see the same issues in the same order.
// The shape is defined once, below, with zod. docs/results.schema.json is generated from it
// (npm run results-schema) and a test keeps the two in step.
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import { writeJson } from "./files.ts";
import { guidedQuestion } from "./guided.ts";
import { issueList, issueTotals, toolName } from "./issues.ts";
import { version } from "./cli.ts";
import { contextFile, loadAppContext, pageContext } from "./app-context.ts";
import type { AppContext } from "./app-context.ts";
import type { Check, NavStep, Run, RunEntry } from "./types.ts";

export const resultsFormat = "deque-a11y-auditor/results";
export const resultsVersion = 1;

const text = z.string();
const maybe = <T extends z.ZodType>(type: T) => type.nullable();
const states = z.array(text).describe("Page states the element was found in, such as \"after pressing Filters\".");

const heardAt = z.enum(["tab-stop", "press", "read-through", "step", "agent"]);

export const placeSchema = z.object({
  page: text.describe("The page or journey the place is on."),
  pages: z.array(text).describe("Every page the same element was found on, such as a shared header."),
  element: maybe(text).describe("The element as a tester would point to it: its role, its name, and the row, column or heading it sits under."),
  selector: maybe(text).describe("A CSS selector for the element, or a JSON list of selectors through frames."),
  result: text,
  foundBy: maybe(text).describe("The check that found it: axe-core, Page scan, Keyboard check, VoiceOver at a Tab stop, NVDA after a press, Agent, and so on."),
  summary: maybe(text),
  heard: z.array(text).describe("What the screen reader said at this element, when one listened."),
  screenshot: maybe(text).describe("The step's screenshot, relative to the folder that holds results.json."),
  elementScreenshot: maybe(text),
  step: maybe(z.number()).describe("The step in the run's steps list, when the place has one."),
  states,
  alsoFoundBy: z.array(z.object({ id: text, foundBy: maybe(text), result: text, summary: maybe(text) })).describe("Other checks that found the same element for the same checkpoint."),
});

export const issueSchema = z.object({
  id: text.describe("The rule id, such as label, color-contrast, sr-tab-silent or kb-skip-link. explain_rule takes it."),
  title: maybe(text),
  helpUrl: maybe(text),
  checkpoint: maybe(text).describe("The Deque checkpoint, such as 4.1.2.a."),
  result: z.enum(["fail", "needs-review", "advisory", "waived"]).or(text).describe("fail: must fix. needs-review: a person decides. advisory: best practice. Agent notes are never fail."),
  severity: maybe(text),
  count: z.number().describe("Places, counting each element of a grouped finding."),
  pages: z.array(text),
  foundBy: z.array(text),
  fix: z.array(text),
  verify: z.array(text).describe("How a person checks the fix by hand."),
  suggestedFix: maybe(z.object({ explanation: text, before: maybe(text), after: text, verified: maybe(z.boolean()) })),
  places: z.array(placeSchema),
});

export const componentSchema = z.object({
  page: text,
  target: text.describe("Selector of the control."),
  role: maybe(text),
  name: maybe(text),
  heardAt,
  key: maybe(text).describe("The key that brought the reader here, when one did."),
  speech: text.describe("Everything the screen reader said, with VoiceOver's usage hints taken out."),
  outcome: maybe(text),
  verdict: maybe(text).describe("For a press that checked a scan finding: announced (the finding was dropped) or silent (confirmed)."),
});

export const readingItemSchema = z.object({ index: z.number(), text, jump: z.boolean().describe("The reader went back up the screen here.") });

export const stepSchema = z.object({
  page: text,
  number: z.number(),
  key: text.describe("What happened at this step: a key, Activate, Focus, Scan, a finding's name, and so on."),
  result: maybe(text),
  element: maybe(text),
  heard: z.array(text),
  screenshot: maybe(text),
  at: maybe(text),
});

export const resultsSchema = z.object({
  format: z.literal(resultsFormat),
  version: z.literal(resultsVersion),
  generatedAt: text,
  tool: z.object({ name: text, version: text }),
  run: z.object({
    kind: text.describe("What wrote the file: auto, audit, discover, reading-order, agent (the AI explorer), agent-session or suite."),
    title: text,
    site: maybe(text),
    role: maybe(text),
    screenReaders: z.array(text),
    readerSetup: maybe(z.object({ os: text, reader: text, readerVersion: maybe(text) })),
    evidenceMode: maybe(text).describe("masked (typed values hidden), restricted or private (page names and text replaced)."),
    appContext: maybe(z.object({ app: text, file: text })).describe("The app context file the run read, if any (see get_app_context)."),
    startedAt: maybe(text),
    finishedAt: maybe(text),
  }),
  summary: z.object({
    result: text.describe("pass, fail or blocked for the whole run."),
    issues: z.number(),
    places: z.number(),
    byResult: z.record(text, z.number()),
    bySeverity: z.record(text, z.number()),
    pages: z.number(),
    needsPerson: z.number(),
    sentence: text.describe("One line an agent can read out."),
  }),
  pages: z.array(z.object({ name: text, target: maybe(text), purpose: maybe(text).describe("What the page is for, from the app context."), reader: maybe(text), result: maybe(text), errors: z.array(text), coverage: maybe(text), evidence: text })),
  issues: z.array(issueSchema),
  components: z.array(componentSchema).describe("What the screen reader said at each control it reached: at Tab stops, after presses, and at agent steps."),
  readingOrder: z.array(z.object({ page: text, reader: maybe(text), items: z.array(readingItemSchema) })),
  steps: z.array(stepSchema).describe("Every step of every run, in order, with what was heard and its screenshot."),
  needsPerson: z.array(z.object({ issue: text, page: text, element: maybe(text), question: text, answer: maybe(text) })).describe("Guided yes or no checks only a person can answer."),
  notes: z.array(text),
  files: z.object({ report: maybe(text), details: maybe(text), workbook: maybe(text), evidence: z.array(text), video: z.array(text) }),
});

export type Results = z.infer<typeof resultsSchema>;
export type ResultsIssue = z.infer<typeof issueSchema>;

// The JSON Schema for results.json, as docs/results.schema.json holds it.
export function resultsJsonSchema() {
  return {
    $id: "https://github.com/sumanthtps/deque-a11y-auditor/blob/main/docs/results.schema.json",
    title: "deque-a11y-auditor results",
    description: "One audit run, written for AI agents and programs first. Every run writes it as results.json beside its report.",
    ...z.toJSONSchema(resultsSchema, { target: "draft-2020-12" }),
  };
}

const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : value == null || value === "" ? [] : [String(value)]);
const textOf = (value: unknown) => (value == null ? null : String(value));
const pageOf = (run: Run) => String(run.page ?? run.case ?? run.target ?? "page");

export interface ResultsOptions {
  kind: string;
  title?: string;
  // Where results.json is written. Screenshot paths are made relative to it.
  output: string;
  site?: string | null;
  role?: string | null;
  notes?: string[];
  files?: Partial<Results["files"]>;
}

export function buildResults(entries: RunEntry[], { kind, title, output, site = null, role = null, notes = [], files = {} }: ResultsOptions): Results {
  const folder = dirname(resolve(output));
  // The run read the context when it started, so a file that cannot be read now only leaves the purposes out.
  let context: AppContext | null = null;
  try { context = loadAppContext(); } catch {}
  const purpose = (run: Run) => {
    if (!context || run.evidenceMode === "restricted" || !run.target || !/^https?:/i.test(String(run.target))) return null;
    return pageContext(String(run.target), context)?.purpose ?? null;
  };
  // A run's files sit beside its evidence JSON, which may be in another folder than results.json.
  const near = (source: string, file: unknown) => {
    if (!file || typeof file !== "string") return null;
    if (/^(?:https?|data):/i.test(file)) return file;
    const full = isAbsolute(file) ? file : join(dirname(resolve(source)), file);
    return relative(folder, full).split("\\").join("/");
  };
  const issues = issueList(entries);
  const totals = issueTotals(issues);
  const runs = entries.map(({ run }) => run);
  const steps = (entry: RunEntry) => new Map((entry.run.navigation ?? []).map((step: NavStep) => [Number(step.number), step]));
  const stepMaps = entries.map(steps);

  const shapedIssues: ResultsIssue[] = issues.map((issue) => ({
    id: issue.id,
    title: textOf(issue.rule?.help ?? issue.lead.check.summary),
    helpUrl: textOf(issue.rule?.helpUrl ?? issue.rule?.url),
    checkpoint: textOf(issue.checkpoint),
    result: issue.result,
    severity: issue.severity,
    count: issue.count,
    pages: issue.pages,
    foundBy: issue.foundBy.map((name) => toolName(name) ?? name),
    fix: list(issue.fix),
    verify: list(issue.verify),
    suggestedFix: issue.suggestedFix ? { explanation: issue.suggestedFix.explanation, before: issue.suggestedFix.before ?? null, after: issue.suggestedFix.after, verified: issue.suggestedFix.verified ?? null } : null,
    places: issue.places.map(({ check, runIndex, source, step, pages, states: seen, also }) => {
      const navigation = step ?? stepMaps[runIndex]?.get(Number(check.step));
      return {
        page: pages[0] ?? pageOf(runs[runIndex]),
        pages,
        element: textOf(check.element),
        selector: textOf(check.selector),
        result: check.result,
        foundBy: textOf(toolName(check.foundBy)),
        summary: textOf(check.reason ?? check.summary),
        heard: [...list(check.heard), ...list(check.announcements)].slice(0, 20),
        screenshot: near(source, navigation?.screenshot),
        elementScreenshot: near(source, navigation?.elementScreenshot),
        step: Number.isFinite(Number(check.step)) ? Number(check.step) : null,
        states: seen,
        alsoFoundBy: also.map((other) => ({ id: other.id, foundBy: textOf(toolName(other.foundBy)), result: other.result, summary: textOf(other.summary) })),
      };
    }),
  }));

  const components: Results["components"] = [];
  const readingOrder: Results["readingOrder"] = [];
  const allSteps: Results["steps"] = [];
  for (const { run, source } of entries) {
    const page = pageOf(run);
    for (const stop of run.tabHeard ?? []) {
      if (stop.repeatOf) continue;
      components.push({ page, target: stop.target, role: stop.role ?? null, name: stop.name ?? null, heardAt: "tab-stop", key: "Tab", speech: stop.speech ?? "", outcome: null, verdict: null });
    }
    for (const press of run.pressHeard ?? []) {
      components.push({ page, target: press.target, role: null, name: press.label?.replace(/^"|"$/g, "") ?? null, heardAt: "press", key: null, speech: press.speech ?? "", outcome: press.outcome ?? null, verdict: press.verdict ?? null });
    }
    // An agent session or a journey keeps its speech on each step.
    for (const step of run.navigation ?? []) {
      const heard = list(step.heard);
      allSteps.push({ page, number: step.number, key: String(step.key), result: step.result ?? null, element: textOf(step.element ?? step.after), heard, screenshot: near(source, step.screenshot), at: step.startedAt ?? null });
      if (heard.length && (run.agent || step.context)) {
        components.push({ page, target: String(step.target ?? step.context?.id ?? step.after ?? ""), role: step.context?.role ?? null, name: step.context?.accessibleName ?? textOf(step.element), heardAt: run.agent ? "agent" : "step", key: String(step.key), speech: heard.join(" "), outcome: null, verdict: null });
      }
    }
    if (run.heard?.length) readingOrder.push({ page, reader: run.screenReader ?? null, items: run.heard.map((item, at) => ({ index: at + 1, text: item.text, jump: Boolean(item.jump) })) });
  }

  const needsPerson: Results["needsPerson"] = [];
  for (const issue of issues) {
    for (const place of issue.places) {
      const question = guidedQuestion(place.check);
      if (question) needsPerson.push({ issue: issue.id, page: place.pages[0] ?? "", element: textOf(place.check.element), question: question.question, answer: place.check.guided?.answer ?? null });
    }
  }

  const readers = [...new Set(runs.map((run) => run.screenReader).filter((name): name is string => Boolean(name)))];
  const setup = runs.find((run) => run.readerSetup)?.readerSetup ?? null;
  const blocked = runs.some((run) => run.result === "blocked");
  const failed = issues.some((issue) => issue.result === "fail");
  const result = blocked ? "blocked" : failed ? "fail" : "pass";
  const sentence = `${runs.length} ${runs.length === 1 ? "run" : "runs"}: ${totals.results.fail ?? 0} issues to fix, ${totals.results["needs-review"] ?? 0} to check by hand, ${totals.results.advisory ?? 0} best practices`
    + `${components.length ? `; the screen reader was heard at ${components.length} controls` : ""}${needsPerson.length ? `; ${needsPerson.length} guided checks need a person` : ""}.`;

  return {
    format: resultsFormat,
    version: resultsVersion,
    generatedAt: new Date().toISOString(),
    tool: { name: "deque-a11y-auditor", version: version() },
    run: {
      kind,
      title: title ?? runs[0]?.case ?? "Accessibility audit",
      site,
      role: role ?? runs.find((run) => run.role)?.role ?? null,
      screenReaders: readers,
      readerSetup: setup ? { os: setup.os, reader: setup.reader, readerVersion: setup.readerVersion ?? null } : null,
      evidenceMode: runs.find((run) => run.evidenceMode)?.evidenceMode ?? null,
      appContext: context ? { app: context.app, file: relative(folder, contextFile()).split("\\").join("/") } : null,
      startedAt: runs.map((run) => run.startedAt).filter(Boolean).sort()[0] ?? null,
      finishedAt: runs.map((run) => run.finishedAt).filter(Boolean).sort().at(-1) ?? null,
    },
    summary: {
      result,
      issues: totals.issues,
      places: totals.places,
      byResult: totals.results,
      bySeverity: totals.severities,
      pages: new Set(runs.map(pageOf)).size,
      needsPerson: needsPerson.length,
      sentence,
    },
    pages: entries.map(({ run, source }) => ({ name: pageOf(run), target: textOf(run.target), purpose: purpose(run), reader: run.screenReader ?? null, result: run.result ?? null, errors: list(run.errors), coverage: textOf(run.coverage), evidence: relative(folder, resolve(source)).split("\\").join("/") })),
    issues: shapedIssues,
    components,
    readingOrder,
    steps: allSteps,
    needsPerson,
    notes,
    files: {
      report: files.report ?? null, details: files.details ?? null, workbook: files.workbook ?? null,
      evidence: files.evidence ?? entries.map(({ source }) => relative(folder, resolve(source)).split("\\").join("/")),
      video: files.video ?? runs.flatMap((run, at) => (run.video?.file ? [near(entries[at].source, run.video.file)!] : [])),
    },
  };
}

// Writes results.json and returns its path. Fails loudly if the shape ever drifts from the schema.
export async function writeResults(output: string, entries: RunEntry[], options: Omit<ResultsOptions, "output">) {
  const results = resultsSchema.parse(buildResults(entries, { ...options, output }));
  const path = await writeJson(output, results);
  return { path, results };
}

// Sections an agent can ask for one at a time, so a big run never floods its context.
export const sections = ["summary", "issues", "components", "readingOrder", "steps", "needsPerson", "pages", "notes", "files", "run"] as const;
export type Section = typeof sections[number];

export function sliceResults(results: Results, { section = "summary", offset = 0, limit = 25, result, page, issue }: { section?: Section; offset?: number; limit?: number; result?: string; page?: string; issue?: string } = {}) {
  const keep = <T extends { page?: string; result?: string; id?: string; issue?: string; pages?: string[] }>(items: T[]) => items.filter((item) =>
    (!result || item.result === result) && (!page || item.page === page || item.pages?.includes(page)) && (!issue || item.id === issue || item.issue === issue));
  if (section === "summary") return { run: results.run, summary: results.summary, pages: results.pages.map(({ name, result: outcome, reader }) => ({ name, result: outcome, reader })), next: "Ask for section issues, components, readingOrder, steps or needsPerson." };
  if (["run", "files", "notes"].includes(section)) return { [section]: results[section as "run" | "files" | "notes"] };
  const all = keep(results[section as "issues" | "components" | "readingOrder" | "steps" | "needsPerson" | "pages"] as { page?: string }[]);
  const items = all.slice(offset, offset + limit);
  return { section, total: all.length, offset, shown: items.length, ...(offset + items.length < all.length ? { nextOffset: offset + items.length } : {}), items };
}

// Every finding's check, for code that wants checks rather than issues.
export const checksOf = (runs: Run[]): Check[] => runs.flatMap((run) => run.checks ?? []);
