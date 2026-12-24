#!/usr/bin/env node
// Compares two runs: which findings are new, which were fixed, and which are still open.
// A run is the evidence JSON a command saved (one run or a list of runs), a suite.json, or a folder of them,
// such as the folder `auto` writes. Each journey (its case, role and reader) is compared only with itself,
// and only when it finished on both sides, so a page that failed to load never looks fixed.
//
// Usage: npm run compare -- --baseline results/last-week --current results/today [--output results/compare] [--fail-on-new]
import "./env.ts";
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { writeJson } from "./files.ts";
import { setupChange } from "./screen-readers.ts";
import type { Check, Run, RunEntry } from "./types.ts";

export type FindingSummary = ReturnType<typeof describe> & { was?: string };

// One journey (a case, role and reader) in the comparison.
export interface JourneyComparison {
  page: string | null;
  role: string | null;
  reader: string;
  result: string | null;
  baselineResult?: string | null;
  status: "compared" | "not-comparable" | "only-baseline" | "only-current";
  why?: string;
  setupChanged?: string;
  new: FindingSummary[];
  fixed: FindingSummary[];
  open: FindingSummary[];
}

export type Comparison = ReturnType<typeof compareRuns> & { baseline?: string; current?: string; at?: string };

// What a person would act on: the results the Excel workbook lists, plus what could not be decided.
export const comparedResults = ["fail", "needs-review", "advisory", "inconclusive"];
// A journey that did not finish has no trustworthy list of findings.
const unfinished = new Set(["blocked", "runner-error"]);

// Generated numbers in ids change on every load and must not look like a new problem.
const steady = (value: unknown) => String(value ?? "").replace(/\d{3,}/g, "#");

export const journeyOf = (run: Run) => `${run.case ?? ""}\u0000${run.role ?? ""}\u0000${run.screenReader ?? "browser-only"}`;

// The same problem on the same element, in the same state or at the same step of a journey.
export function findingKey(check: Check) {
  const where = check.rule ? [steady(check.selector), steady(check.state)] : [check.step ?? "", check.key ?? "", steady(check.expected)];
  return [check.id ?? check.rule?.id ?? "", check.checkpoint ?? "", ...where].join("|");
}

const shorten = (text: string | null | undefined, size = 300) => (typeof text === "string" && text.length > size ? `${text.slice(0, size - 1)}…` : text ?? null);

export function describe(check: Check, run: Run) {
  return {
    page: run.case ?? null,
    id: check.id ?? check.rule?.id ?? null,
    result: check.result,
    severity: check.rule?.severity ?? check.severity ?? null,
    checkpoint: check.checkpoint ?? null,
    selector: shorten(check.selector, 200),
    summary: shorten(check.rule?.help ?? check.reason ?? check.summary),
    step: check.step ?? null,
  };
}

// Pairs the findings of one journey. Keys can repeat (restricted evidence hides selectors), so each key is
// matched by count: the first matches are still open, extra ones on the current side are new, extra ones on
// the baseline side were fixed.
export function compareJourney(before: Run, after: Run) {
  const wanted = (run: Run) => (run.checks ?? []).filter((check) => comparedResults.includes(check.result));
  const old = Map.groupBy(wanted(before), findingKey);
  const now = Map.groupBy(wanted(after), findingKey);
  const added: Check[] = [];
  const fixed: Check[] = [];
  const open: { check: Check; was: string }[] = [];
  for (const [key, checks] of now) {
    const earlier = old.get(key) ?? [];
    checks.forEach((check, index) => {
      if (index < earlier.length) open.push({ check, was: earlier[index].result });
      else added.push(check);
    });
  }
  for (const [key, checks] of old) fixed.push(...checks.slice((now.get(key) ?? []).length));
  return { added, fixed, open };
}

// Two runs with one name on the same side (two states of one page, say) are told apart by their order.
function byJourney(runs: Run[]) {
  const seen = new Map<string, number>();
  return new Map(runs.map((run): [string, Run] => {
    const key = journeyOf(run);
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return [count > 1 ? `${key}\u0000${count}` : key, run];
  }));
}

export function compareRuns(baselineRuns: Run[], currentRuns: Run[]) {
  const before = byJourney(baselineRuns);
  const after = byJourney(currentRuns);
  const journeys: JourneyComparison[] = [];
  for (const [key, run] of after) {
    const old = before.get(key);
    const base = { page: run.case ?? null, role: run.role ?? null, reader: run.screenReader ?? "browser-only", result: run.result ?? null };
    if (!old) {
      journeys.push({ ...base, status: "only-current", new: [], fixed: [], open: [] });
      continue;
    }
    const stopped = unfinished.has(run.result ?? "");
    if (stopped || unfinished.has(old.result ?? "")) {
      journeys.push({ ...base, baselineResult: old.result ?? null, status: "not-comparable", why: `${stopped ? "The current" : "The baseline"} run did not finish (${stopped ? run.result : old.result}).`, new: [], fixed: [], open: [] });
      continue;
    }
    const { added, fixed, open } = compareJourney(old, run);
    // The report marks new findings; a mark left by an earlier comparison, or by auto, would mislead.
    for (const check of run.checks ?? []) if (check.change === "new") delete check.change;
    for (const check of added) check.change = "new";
    // Speech depends on the reader's version and settings, so a changed setup is said beside the findings.
    const setup = setupChange(old.readerSetup, run.readerSetup);
    journeys.push({
      ...base, baselineResult: old.result ?? null, status: "compared", ...(setup && { setupChanged: setup }),
      new: added.map((check) => describe(check, run)),
      fixed: fixed.map((check) => describe(check, old)),
      open: open.map(({ check, was }) => ({ ...describe(check, run), ...(was !== check.result && { was }) })),
    });
  }
  for (const [key, run] of before) {
    if (!after.has(key)) journeys.push({ page: run.case ?? null, role: run.role ?? null, reader: run.screenReader ?? "browser-only", result: null, baselineResult: run.result ?? null, status: "only-baseline", new: [], fixed: [], open: [] });
  }
  const total = (name: "new" | "fixed" | "open") => journeys.reduce((sum, journey) => sum + journey[name].length, 0);
  const newFailures = journeys.reduce((sum, journey) => sum + journey.new.filter(({ result }) => result === "fail").length, 0);
  return {
    schemaVersion: 1,
    counts: {
      new: total("new"), fixed: total("fixed"), open: total("open"), newFailures,
      compared: journeys.filter(({ status }) => status === "compared").length,
      notComparable: journeys.filter(({ status }) => status === "not-comparable").length,
      onlyBaseline: journeys.filter(({ status }) => status === "only-baseline").length,
      onlyCurrent: journeys.filter(({ status }) => status === "only-current").length,
      setupChanged: journeys.filter(({ setupChanged }) => setupChanged).length,
    },
    journeys,
  };
}

// A run file, a list of runs, a suite.json (with each run's evidence beside it), or a folder of these.
// Each run comes with the file it was read from, so its report still finds the screenshots saved beside it.
export async function loadEntries(path: string): Promise<RunEntry[]> {
  const full = resolve(path);
  if ((await stat(full)).isDirectory()) {
    const names = (await readdir(full)).filter((name) => name.endsWith(".json")).sort();
    // A suite folder holds suite.json and, inside the runs, the same evidence again: read suite.json alone.
    if (names.includes("suite.json")) return loadEntries(join(full, "suite.json"));
    const entries: RunEntry[] = [];
    for (const name of names) {
      try {
        entries.push(...await loadEntries(join(full, name)));
      } catch {
        // Other JSON files in the folder, such as an observed-behavior record, are not runs.
      }
    }
    if (!entries.length) throw new Error(`${path} holds no evidence JSON.`);
    return entries;
  }
  const json = JSON.parse(await readFile(full, "utf8"));
  if (Array.isArray(json) && json.length && json.every((run) => Array.isArray(run?.checks))) return json.map((run: Run) => ({ run, source: full }));
  if (Array.isArray(json?.checks)) return [{ run: json, source: full }];
  if (Array.isArray(json?.runs) && json.runs.length && json.runs.every((run: { evidence?: unknown }) => typeof run?.evidence === "string")) {
    return (await Promise.all(json.runs.map((run: { evidence: string }) => loadEntries(resolve(dirname(full), run.evidence.replaceAll("\\", "/")))))).flat();
  }
  throw new Error(`${path} is not evidence JSON from the auditor.`);
}

export const loadRuns = async (path: string) => (await loadEntries(path)).map(({ run }) => run);

// One line for the terminal and for the MCP answer.
export function sentence({ counts }: Pick<Comparison, "counts">) {
  const parts = [`${counts.new} new`, `${counts.fixed} fixed`, `${counts.open} still open`];
  const skipped = [
    counts.notComparable && `${counts.notComparable} not compared because a run did not finish`,
    counts.onlyBaseline && `${counts.onlyBaseline} only in the baseline`,
    counts.onlyCurrent && `${counts.onlyCurrent} only in the current run`,
  ].filter(Boolean);
  const setup = counts.setupChanged ? ` ${counts.setupChanged} ${counts.setupChanged === 1 ? "journey ran" : "journeys ran"} with a different screen reader version or settings, so some of their speech can differ for that reason.` : "";
  return `${parts.join(", ")} across ${counts.compared} ${counts.compared === 1 ? "journey" : "journeys"}${skipped.length ? `; ${skipped.join(", ")}` : ""}.${setup}`;
}

// Compares two saved runs and writes compare.json and compare.html (the current run's report, with new
// findings marked and the comparison on top) into the output folder.
export async function writeComparison({ baseline, current, output = "results/compare", title }: { baseline: string; current: string; output?: string; title?: string }) {
  const [before, after] = await Promise.all([loadEntries(baseline), loadEntries(current)]);
  const comparison: Comparison = { ...compareRuns(before.map(({ run }) => run), after.map(({ run }) => run)), baseline: resolve(baseline), current: resolve(current), at: new Date().toISOString() };
  const folder = resolve(output);
  await writeJson(join(folder, "compare.json"), comparison);
  const { writeHtmlReport } = await import("./reporting.ts");
  await writeHtmlReport(join(folder, "compare.html"), after, title ?? "Compared with the baseline", { comparison });
  return { comparison, json: join(folder, "compare.json"), html: join(folder, "compare.html") };
}

async function main() {
  const { values } = parseArgs({ options: {
    baseline: { type: "string" }, current: { type: "string" }, output: { type: "string" }, title: { type: "string" }, "fail-on-new": { type: "boolean" },
  } });
  if (!values.baseline || !values.current) throw new Error("Usage: npm run compare -- --baseline <earlier run> --current <later run> [--output results/compare] [--fail-on-new]");
  const { comparison, html } = await writeComparison({ baseline: values.baseline, current: values.current, output: values.output, title: values.title });
  console.log(`Compared with the baseline: ${sentence(comparison)}`);
  console.log(html);
  process.exitCode = values["fail-on-new"] && comparison.counts.newFailures > 0 ? 1 : 0;
}

if (import.meta.main) main().catch((error) => { console.error(error.message); process.exitCode = 2; });
