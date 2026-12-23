// Measures how closely this project's automated speech capture and its phrase checks agree with
// the screen reader output that people recorded for the W3C ARIA-AT project (https://aria-at.w3.org).
// Each scenario opens an ARIA-AT test page, runs its setup, presses Tab or Shift+Tab through the real
// screen reader, and compares what was captured with what the human tester heard and judged.
import "./env.ts";
import { readdir, readFile, writeFile, appendFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { containsPhrase } from "./checkpoints.ts";
import { maximalPhrases, readerSetup, setupLine } from "./screen-readers.ts";
import { anyPhrase, hasText, roleWords, stateWords, withoutHints, wordsOf } from "./speech-words.ts";
import { heardFindings } from "./heard-checks.ts";
import type { ExposedStates, HeardFinding, HeardStep } from "./heard-checks.ts";
import type { AiSetup } from "./ai-models.ts";
import type { AddressInfo } from "node:net";
import { resolveAi } from "./ai-models.ts";
import type { Page } from "playwright";
import type { Reader, ReaderSetup } from "./types.ts";
import { codeOf, messageOf } from "./files.ts";
import type { SafariBrowser } from "./safari.ts";

export { maximalPhrases, roleWords, stateWords, withoutHints, wordsOf };

export const ariaAtEndpoint = "https://aria-at.w3.org/api/graphql";
export const atIds: Record<string, string> = { nvda: "2", voiceover: "3" };
const commandFiles: Record<string, string> = { nvda: "nvda-commands.csv", voiceover: "voiceover_macos-commands.csv" };
const keysByCommand: Record<string, string> = { tab: "Tab", "shift+tab": "Shift+Tab" };

type CsvRow = Record<string, string>;

// One Tab or Shift+Tab scenario of a local ARIA-AT test plan.
export interface Scenario {
  testId: string;
  title: string;
  setupScript: string | null;
  key: string;
  page: string;
  priorities: Record<string, number | null>;
}

export interface AriaAtPlan {
  directory: string;
  scenarios: Scenario[];
}

// Reports as ARIA-AT's GraphQL API returns them (only the fields the queries below ask for).
interface ApiScenarioResult {
  output?: string;
  untestable?: boolean;
  scenario?: { commands?: { text?: string; id?: string }[] };
  assertionResults?: { passed: boolean | null; assertion: { text: string; priority?: string | null } }[];
}

export interface ApiReport {
  id: string;
  browser?: { key?: string } | null;
  testPlanVersion?: { testPlan?: { directory?: string } };
  finalizedTestResults?: {
    test: { title: string };
    atVersion?: { name?: string } | null;
    browserVersion?: { name?: string } | null;
    scenarioResults?: ApiScenarioResult[];
  }[];
}

// What a person heard and judged for one scenario.
export interface HumanResult {
  output: string;
  reportId: string;
  browser: string | null;
  atVersion: string | null;
  browserVersion: string | null;
  assertions: { text: string; priority: string | number | null; passed: boolean | null }[];
}

export interface AccuracyAssertion {
  text: string;
  priority: string | number | null;
  scored: boolean;
  human: boolean | null;
  fromHumanOutput: boolean | null;
  fromCapture: boolean | null;
  fromAi: boolean | null;
  aiReason?: string;
}

// One scenario of an accuracy run: what the person heard, what the automation captured, and the verdicts.
export interface AccuracyRow {
  directory: string;
  testId: string;
  title: string;
  key: string;
  human: HumanResult | null;
  captured: string[];
  recall: number | null;
  assertions: AccuracyAssertion[];
  error?: string;
  retried?: boolean;
  aiError?: string;
}

export type AccuracySummary = ReturnType<typeof summarizeAccuracy>;

interface ListenTiming {
  quietMs?: number;
  maxMs?: number;
  settleMs?: number;
}

// RFC 4180 CSV with quoted fields, doubled quotes, and line breaks inside quotes.
export function parseCsv(text: string): CsvRow[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index++;
      row.push(field);
      if (row.some((value) => value !== "")) rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  row.push(field);
  if (row.some((value) => value !== "")) rows.push(row);
  const [header = [], ...body] = rows;
  return body.map((values) => Object.fromEntries(header.map((name, index) => [name.trim(), (values[index] ?? "").trim()])));
}

const readCsv = async (file: string) => parseCsv(await readFile(file, "utf8"));

const statementKey = (text: string) => wordsOf((text ?? "").split("|")[0]).join(" ");

// ARIA-AT lowers or removes an assertion for one command, written as "3:roleHeading" (may) or
// "0:listBoundary" (excluded). Returns the priority of each assertion statement for one scenario:
// 1 must, 2 should, 3 may, 0 excluded.
export function effectivePriorities(assertions: CsvRow[], testList = "", exceptions = "") {
  const parse = (list: string) => new Map((list ?? "").split(/\s+/).filter(Boolean).map((item): [string, number | null] => {
    const [, priority, id] = item.match(/^(?:(\d):)?(.+)$/) ?? [];
    return [id, priority === undefined ? null : Number(priority)];
  }));
  const fromTest = parse(testList);
  const fromCommand = parse(exceptions);
  const result: Record<string, number | null> = {};
  for (const { assertionId, priority, assertionStatement } of assertions) {
    if (!fromTest.has(assertionId) && !fromCommand.has(assertionId)) continue;
    result[statementKey(assertionStatement)] = fromCommand.get(assertionId) ?? fromTest.get(assertionId) ?? Number(priority);
  }
  return result;
}

// ARIA-AT scores only must and should assertions, so agreement counts only those.
export const scored = (scenario: Pick<Scenario, "priorities">, text: string) => {
  const priority = scenario.priorities?.[statementKey(text)];
  return priority === undefined ? true : priority === 1 || priority === 2;
};

// Reads the local ARIA-AT checkout: for each plan, the Tab and Shift+Tab scenarios and the page that runs their setup.
export async function loadPlans(root: string, at: string) {
  const base = join(root, "tests");
  const plans: AriaAtPlan[] = [];
  for (const group of ["apg", "html"]) {
    let directories: import("node:fs").Dirent[] = [];
    try {
      directories = await readdir(join(base, group), { withFileTypes: true });
    } catch (error) {
      if (codeOf(error) === "ENOENT") continue;
      throw error;
    }
    for (const entry of directories.filter((item) => item.isDirectory())) {
      const folder = join(base, group, entry.name);
      let tests: CsvRow[];
      let commands: CsvRow[];
      let references: CsvRow[];
      let assertions: CsvRow[] = [];
      try {
        [tests, commands, references] = await Promise.all([
          readCsv(join(folder, "data", "tests.csv")), readCsv(join(folder, "data", commandFiles[at])), readCsv(join(folder, "data", "references.csv")),
        ]);
        assertions = await readCsv(join(folder, "data", "assertions.csv")).catch(() => []);
      } catch (error) {
        if (codeOf(error) === "ENOENT") continue;
        throw error;
      }
      const page = references.find(({ refId }) => refId === "reference")?.value;
      if (!page) continue;
      const scenarios: Scenario[] = [];
      for (const test of tests) {
        for (const { command, assertionExceptions } of commands.filter((item) => item.testId === test.testId)) {
          const key = keysByCommand[command.trim().toLowerCase()];
          if (!key) continue;
          const priorities = effectivePriorities(assertions, test.assertions, assertionExceptions);
          // A command can be listed once for each mode. Tab behaves the same in both.
          if (scenarios.some((item) => item.testId === test.testId && item.key === key)) continue;
          const pagePath = test.setupScript ? page.replace(/\.html$/, `.${test.setupScript}.html`) : page;
          scenarios.push({ testId: test.testId, title: test.title, setupScript: test.setupScript || null, key, page: `${group}/${entry.name}/${pagePath}`, priorities });
        }
      }
      if (scenarios.length) plans.push({ directory: `${group}/${entry.name}`, scenarios });
    }
  }
  return plans;
}

// The list of final reports leaves out the results, so each chosen report is read on its own.
const listQuery = `query AccuracyReportList($atId: ID!) {
  testPlanReports(isFinal: true, atId: $atId) { id browser { key } testPlanVersion { testPlan { directory } } }
}`;
const reportQuery = `query AccuracyReport($id: ID!) {
  testPlanReport(id: $id) {
    id
    browser { key }
    testPlanVersion { testPlan { directory } }
    finalizedTestResults {
      test { title }
      atVersion { name }
      browserVersion { name }
      scenarioResults {
        output
        untestable
        scenario { commands { text } }
        assertionResults { passed assertion { text priority } }
      }
    }
  }
}`;

async function graphql(query: string, variables: Record<string, unknown>, { endpoint, fetcher }: { endpoint: string; fetcher: typeof fetch }) {
  const response = await fetcher(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(120_000),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.data || body.errors?.length) {
    throw new Error(`ARIA-AT returned HTTP ${response.status}: ${JSON.stringify(body?.errors ?? body).slice(0, 600)}`);
  }
  return body.data;
}

// One report per plan: Chrome first, then the newest (highest id).
export function chooseReports(list: ApiReport[] | null | undefined) {
  const best = new Map<string, { report: ApiReport; score: number[] }>();
  for (const report of list ?? []) {
    const directory = report.testPlanVersion?.testPlan?.directory;
    if (!directory) continue;
    const score = [report.browser?.key === "chrome" ? 1 : 0, Number(report.id) || 0];
    const current = best.get(directory);
    if (!current || score[0] > current.score[0] || (score[0] === current.score[0] && score[1] > current.score[1])) best.set(directory, { report, score });
  }
  return [...best.values()].map(({ report }) => report);
}

export async function fetchReports(at: string, { endpoint = ariaAtEndpoint, fetcher = fetch, directories = null }: { endpoint?: string; fetcher?: typeof fetch; directories?: string[] | null } = {}): Promise<ApiReport[]> {
  const { testPlanReports }: { testPlanReports: ApiReport[] } = await graphql(listQuery, { atId: atIds[at] }, { endpoint, fetcher });
  const chosen = chooseReports(testPlanReports).filter((report) => !directories || directories.includes(report.testPlanVersion?.testPlan?.directory ?? ""));
  const reports: ApiReport[] = [];
  for (const { id } of chosen) {
    const { testPlanReport } = await graphql(reportQuery, { id }, { endpoint, fetcher });
    if (testPlanReport) reports.push(testPlanReport);
  }
  return reports;
}

const commandKey = (commands: { text?: string; id?: string }[] = []) => {
  const text = commands.map((command) => command.text ?? command.id ?? "").join(" ").toLowerCase().replace(/\(.*?\)/g, "").replace(/\s+/g, " ").trim();
  return text === "tab" ? "Tab" : text === "shift+tab" ? "Shift+Tab" : null;
};

// Picks one report per plan: Chrome first, then the report with the most results, then the highest id.
export function humanResults(reports: ApiReport[] | null | undefined) {
  const best = new Map<string, { report: ApiReport; score: number[] }>();
  for (const report of reports ?? []) {
    const directory = report.testPlanVersion?.testPlan?.directory;
    if (!directory || !report.finalizedTestResults?.length) continue;
    const score = [report.browser?.key === "chrome" ? 1 : 0, report.finalizedTestResults.length, Number(report.id) || 0];
    const current = best.get(directory);
    const better = !current || (() => {
      const index = score.findIndex((value, at) => value !== current.score[at]);
      return index >= 0 && score[index] > current.score[index];
    })();
    if (better) {
      best.set(directory, { report, score });
    }
  }
  const results = new Map<string, HumanResult>();
  for (const [directory, { report }] of best) {
    for (const result of report.finalizedTestResults ?? []) {
      for (const scenario of result.scenarioResults ?? []) {
        const key = commandKey(scenario.scenario?.commands);
        if (!key || scenario.untestable || !scenario.output?.trim()) continue;
        const id = `${directory}|${result.test.title.trim().toLowerCase()}|${key}`;
        // A test can list the same command in two modes. Keep the first.
        if (results.has(id)) continue;
        results.set(id, {
          output: scenario.output.trim(), reportId: report.id, browser: report.browser?.key ?? null,
          atVersion: result.atVersion?.name ?? null, browserVersion: result.browserVersion?.name ?? null,
          assertions: (scenario.assertionResults ?? []).filter(({ passed }) => typeof passed === "boolean")
            .map(({ passed, assertion }) => ({ text: assertion.text, priority: assertion.priority ?? null, passed })),
        });
      }
    }
  }
  return results;
}

export const scenarioKey = (directory: string, scenario: Pick<Scenario, "title" | "key">) => `${directory}|${scenario.title.trim().toLowerCase()}|${scenario.key}`;

// How much of what the person heard the automation also captured, counting repeated words.
export function recall(human: string, captured: string) {
  const expected = wordsOf(withoutHints(human));
  if (!expected.length) return null;
  const pool = new Map<string, number>();
  for (const word of wordsOf(captured)) pool.set(word, (pool.get(word) ?? 0) + 1);
  let found = 0;
  for (const word of expected) {
    const left = pool.get(word) ?? 0;
    if (left > 0) {
      found++;
      pool.set(word, left - 1);
    }
  }
  return found / expected.length;
}

// A transparent stand-in for a person: decides an ARIA-AT assertion from speech text alone, the way
// this project checks control speech. Returns null when it cannot judge the assertion.
export function judgeAssertion(statement: string, spoken: string) {
  const speech = withoutHints(spoken);
  const text = statement.split("|")[0].trim();
  const negative = /\bis not conveyed\b/i.test(text);
  const quoted = [...text.matchAll(/'([^']+)'/g)].map(([, value]) => value.trim());
  const numbers = [...text.matchAll(/,\s*(\d+)\s*,/g)].map(([, value]) => value);
  const terms = quoted.length ? quoted : numbers;
  let heard: boolean | null = null;
  if (/^(?:list|group|tab list|tab panel|menu|grid|table|dialog) boundary is conveyed/i.test(text)) {
    const role = (text.match(/^(.+?) boundary/i)?.[1] ?? "").toLowerCase().replace(/\s+/g, " ");
    heard = anyPhrase(speech, roleWords[role] ?? [role]);
  } else if (!terms.length) {
    return null;
  } else if (/^(?:numeric|minimum|maximum) value\b/i.test(text)) {
    // Whether a bare number counts depends on how the person heard the rest of the value.
    return null;
  } else if (/^row number\b/i.test(text)) {
    heard = terms.every((term) => containsPhrase([speech], `row ${term}`));
  } else if (/^column number\b/i.test(text)) {
    heard = terms.every((term) => containsPhrase([speech], `column ${term}`));
  } else if (/^position\b/i.test(text)) {
    heard = terms.every((term) => containsPhrase([speech], `${term} of`));
  } else if (/^number of items\b/i.test(text)) {
    heard = terms.every((term) => containsPhrase([speech], `of ${term}`) || containsPhrase([speech], `${term} items`));
  } else if (/^(?:role|change in role)\b/i.test(text) || /\brole of\b/i.test(text)) {
    heard = terms.every((term) => anyPhrase(speech, roleWords[term.toLowerCase()] ?? [term]));
  } else if (/\bstate\b/i.test(text)) {
    heard = terms.every((term) => {
      const state = stateWords[term.toLowerCase()];
      if (!state) return containsPhrase([speech], term);
      return anyPhrase(speech, state.say) && !(state.unless && anyPhrase(speech, state.unless));
    });
  } else {
    heard = terms.every((term) => hasText(speech, term));
  }
  return negative ? !heard : heard;
}

// ARIA-AT roles and states, as the browser names them, for the checks on what a reader said.
const ariaAtRoles: Record<string, [string, boolean?]> = { button: ["button"], link: ["link"], checkbox: ["checkbox"], "check box": ["checkbox"], "radio button": ["radio"], radio: ["radio"], tab: ["tab"],
  "menu item": ["menuitem"], menuitem: ["menuitem"], switch: ["switch"], "toggle button": ["button"], combobox: ["combobox"], "combo box": ["combobox"],
  slider: ["slider"], "spin button": ["spinbutton"], spinbutton: ["spinbutton"], "menu button": ["button", true], textbox: ["textbox"], heading: ["heading"] };
const ariaAtStates: Record<string, [keyof ExposedStates, boolean | "mixed"]> = { checked: ["checked", true], "not checked": ["checked", false], unchecked: ["checked", false], "partially checked": ["checked", "mixed"], mixed: ["checked", "mixed"],
  expanded: ["expanded", true], collapsed: ["expanded", false], pressed: ["pressed", true], "not pressed": ["pressed", false], selected: ["selected", true],
  on: ["checked", true], off: ["checked", false], required: ["required", true], invalid: ["invalid", true], disabled: ["disabled", true] };

// What the person confirmed was conveyed (name, role, states), as the facts a page audit would read from
// the browser. Only assertions the person marked as passed are used, so every fact is true of the speech.
export function heardStep(human: HumanResult | null | undefined): HeardStep | null {
  const states: Record<string, boolean | "mixed"> = {};
  const step: HeardStep = { name: "", role: null, popup: false, states };
  for (const { text, passed } of human?.assertions ?? []) {
    if (passed !== true) continue;
    const statement = text.split("|")[0];
    const quoted = [...statement.matchAll(/'([^']+)'/g)].map(([, value]) => value.trim());
    if (!quoted.length) continue;
    if (/^name\b/i.test(statement)) step.name = quoted[0];
    else if (/^role\b/i.test(statement) && ariaAtRoles[quoted[0].toLowerCase()]) [step.role, step.popup = false] = ariaAtRoles[quoted[0].toLowerCase()];
    else if (/\bstate\b/i.test(statement)) for (const term of quoted) if (ariaAtStates[term.toLowerCase()]) states[ariaAtStates[term.toLowerCase()][0]] = ariaAtStates[term.toLowerCase()][1];
  }
  if (step.role === "switch" && "checked" in states === false && states.pressed !== undefined) states.checked = states.pressed;
  return step.role || step.name ? step : null;
}

// The checks on heard speech, run on ARIA-AT's examples, which are built to be correct. Every finding on
// the person's own output, or on the capture of a scenario the person confirmed, is a false alarm.
export function heardCheckSummary(rows: AccuracyRow[]) {
  type Flag = HeardFinding & { row: AccuracyRow };
  const count = (list: Flag[]) => list.reduce<Record<string, number>>((totals, { rule }) => ({ ...totals, [rule]: (totals[rule] ?? 0) + 1 }), {});
  const onHuman: Flag[] = [];
  const onCapture: Flag[] = [];
  let checked = 0;
  for (const row of rows) {
    const step = row.human && heardStep(row.human);
    if (!step) continue;
    checked++;
    for (const finding of heardFindings({ ...step, speech: row.human?.output })) onHuman.push({ ...finding, row });
    if (row.captured.length) for (const finding of heardFindings({ ...step, speech: maximalPhrases(row.captured).join(" ") })) onCapture.push({ ...finding, row });
  }
  return { checked, onHuman: onHuman.length, onCapture: onCapture.length, onHumanByRule: count(onHuman), onCaptureByRule: count(onCapture), examples: [...onHuman.map((item): [string, Flag] => ["person", item]), ...onCapture.map((item): [string, Flag] => ["capture", item])] };
}

const ratio = (part: number, whole: number) => (whole ? part / whole : null);
const percent = (value: number | null | undefined) => (value === null || value === undefined ? "n/a" : `${Math.round(value * 100)}%`);

export function summarizeAccuracy(allRows: AccuracyRow[]) {
  const unscored = allRows.reduce((sum, row) => sum + row.assertions.filter((item) => item.scored === false).length, 0);
  const rows = allRows.map((row) => ({ ...row, assertions: row.assertions.filter((item) => item.scored !== false) }));
  const measured = rows.filter((row) => row.human);
  const captured = measured.filter((row) => row.captured.length);
  const verdicts = (key: "fromHumanOutput" | "fromCapture" | "fromAi") => measured.flatMap((row) => row.assertions.filter((item) => typeof item[key] === "boolean").map((item) => item[key] === item.human));
  const agree = (key: "fromHumanOutput" | "fromCapture" | "fromAi") => ratio(verdicts(key).filter(Boolean).length, verdicts(key).length);
  const assertions = measured.flatMap((row) => row.assertions);
  const missed = measured.flatMap((row) => row.assertions.filter((item) => item.human === true && item.fromCapture === false));
  const falseAlarms = measured.flatMap((row) => row.assertions.filter((item) => item.human === false && item.fromCapture === true));
  const disagreements = measured.flatMap((row) => row.assertions.filter((item) => typeof item.fromCapture === "boolean" && item.fromCapture !== item.human));
  // A check that already disagrees with the person on their own output points at the person's verdict or
  // at the phrase check. One that agrees on their output but not on the capture points at the capture.
  const fromCaptureOnly = disagreements.filter((item) => item.fromHumanOutput === item.human).length;
  return {
    scenarios: rows.length,
    withHumanResult: measured.length,
    captured: captured.length,
    errors: rows.filter((row) => row.error).length,
    captureRate: ratio(captured.length, measured.length),
    meanRecall: ratio(measured.reduce((sum, row) => sum + (row.recall ?? 0), 0), measured.length),
    closeToHuman: ratio(measured.filter((row) => (row.recall ?? 0) >= 0.8).length, measured.length),
    assertions: assertions.length,
    ruleJudgedOnHumanOutput: verdicts("fromHumanOutput").length,
    ruleAgreementOnHumanOutput: agree("fromHumanOutput"),
    ruleJudgedOnCapture: verdicts("fromCapture").length,
    ruleAgreementOnCapture: agree("fromCapture"),
    aiJudged: verdicts("fromAi").length,
    aiAgreementOnCapture: agree("fromAi"),
    // The same assertions as the phrase checks, for a like-for-like comparison.
    aiJudgedWherePhraseJudged: measured.flatMap((row) => row.assertions.filter((item) => typeof item.fromAi === "boolean" && typeof item.fromCapture === "boolean")).length,
    aiAgreementWherePhraseJudged: ratio(measured.flatMap((row) => row.assertions.filter((item) => typeof item.fromAi === "boolean" && typeof item.fromCapture === "boolean")).filter((item) => item.fromAi === item.human).length,
      measured.flatMap((row) => row.assertions.filter((item) => typeof item.fromAi === "boolean" && typeof item.fromCapture === "boolean")).length),
    missedByCapture: missed.length,
    notScored: unscored,
    disagreementsFromCapture: fromCaptureOnly,
    disagreementsOnOwnOutput: disagreements.length - fromCaptureOnly,
    falseAlarmsOnCapture: falseAlarms.length,
    ...(() => {
      const heard = heardCheckSummary(measured);
      return { heardChecked: heard.checked, heardFlagsOnHumanOutput: heard.onHuman, heardFlagsOnCapture: heard.onCapture, heardFlagsByRule: { person: heard.onHumanByRule, capture: heard.onCaptureByRule } };
    })(),
  };
}

export function markdownReport({ at, summary, rows, meta }: { at: string; summary: AccuracySummary; rows: AccuracyRow[]; meta: AccuracyMeta }) {
  const lines = [
    `## ARIA-AT accuracy: ${at === "nvda" ? "NVDA" : "VoiceOver"}${meta.browserName ? ` with ${meta.browserName}` : ""}`,
    "",
    `Compared with human results from ${meta.reports} final ARIA-AT reports (${meta.source}). ${meta.browser}.${meta.setup ? ` Screen reader: ${setupLine(meta.setup)}.` : ""}`,
    "",
    "| Measure | Result |",
    "| --- | --- |",
    `| Scenarios with a human result | ${summary.withHumanResult} of ${summary.scenarios} |`,
    `| Speech captured | ${percent(summary.captureRate)} (${summary.captured}) |`,
    `| Words of the human output also captured, on average | ${percent(summary.meanRecall)} |`,
    `| Scenarios where the capture holds at least 80% of the human output | ${percent(summary.closeToHuman)} |`,
    `| Phrase checks that agree with the human verdict, using the human output | ${percent(summary.ruleAgreementOnHumanOutput)} of ${summary.ruleJudgedOnHumanOutput} |`,
    `| Phrase checks that agree with the human verdict, using the automated capture | ${percent(summary.ruleAgreementOnCapture)} of ${summary.ruleJudgedOnCapture} |`,
    `| AI checks that agree with the human verdict, using the automated capture | ${summary.aiJudged ? `${percent(summary.aiAgreementOnCapture)} of ${summary.aiJudged}${meta.ai ? ` (${meta.ai})` : ""}` : "not run"} |`,
    ...(summary.aiJudged ? [`| AI checks that agree with the person, on the assertions the phrase checks decided | ${percent(summary.aiAgreementWherePhraseJudged)} of ${summary.aiJudgedWherePhraseJudged} |`] : []),
    `| Conveyed according to the person, missed in the capture | ${summary.missedByCapture} |`,
    `| Not conveyed according to the person, found in the capture | ${summary.falseAlarmsOnCapture} |`,
    `| Disagreements caused by the capture (the check agrees on the person's own output) | ${summary.disagreementsFromCapture} |`,
    `| Disagreements already on the person's own output (their verdict or the phrase check) | ${summary.disagreementsOnOwnOutput} |`,
    `| Assertions left out because ARIA-AT marks them optional or excluded for that key | ${summary.notScored} |`,
    `| Scenarios that failed to run | ${summary.errors} |`,
    `| Page-audit speech checks that flag ARIA-AT's correct examples, on the person's output | ${summary.heardFlagsOnHumanOutput} of ${summary.heardChecked} scenarios |`,
    `| Page-audit speech checks that flag ARIA-AT's correct examples, on the automated capture | ${summary.heardFlagsOnCapture} of ${summary.heardChecked} scenarios |`,
    "",
    "<details><summary>Lowest agreement</summary>",
    "",
    "| Plan | Test | Key | Human output | Captured | Recall |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.filter((row) => row.human).sort((a, b) => (a.recall ?? 0) - (b.recall ?? 0)).slice(0, 25).map((row) =>
      `| ${row.directory} | ${row.title} | ${row.key} | ${withoutHints(row.human?.output ?? "").replace(/\s+/g, " ").replaceAll("|", "/").slice(0, 140)} | ${(row.error ? `error: ${row.error}` : row.captured.join(" / ")).replaceAll("|", "/").slice(0, 140)} | ${percent(row.recall)} |`),
    "",
    "</details>",
    "",
  ];
  return lines.join("\n");
}

const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };

// Serves the ARIA-AT tests folder, and nothing above it.
export async function serveFolder(folder: string, extra: Record<string, string> = {}) {
  const root = resolve(folder);
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    if (Object.hasOwn(extra, pathname)) return response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(extra[pathname]);
    try {
      const path = normalize(join(root, decodeURIComponent(pathname)));
      if (path !== root && !path.startsWith(root + sep)) return response.writeHead(403).end();
      const body = await readFile(path);
      response.writeHead(200, { "Content-Type": types[extname(path)] ?? "application/octet-stream" }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((done, fail) => server.once("error", fail).listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }) };
}

// Waits until the reader has been quiet for a moment after the last new phrase.
async function listen(reader: Reader, { quietMs = 1000, maxMs = 6000 }: ListenTiming = {}) {
  const started = Date.now();
  let heard: string[] = [];
  let changed = Date.now();
  while (Date.now() - started < maxMs) {
    await delay(150);
    const now = await reader.spokenPhraseLog();
    if (now.length !== heard.length) {
      heard = now;
      changed = Date.now();
    } else if (heard.length && Date.now() - changed >= quietMs) break;
  }
  return maximalPhrases(heard);
}

export async function runScenario(page: Page, reader: Reader, address: string, scenario: Pick<Scenario, "key">, timing: ListenTiming = {}) {
  await page.goto(address, { waitUntil: "load", timeout: 20000 });
  await page.bringToFront();
  const setup = page.locator(".button-run-test-setup");
  if (await setup.count()) await setup.click({ timeout: 5000 });
  await delay(timing.settleMs ?? 600);
  await reader.clearSpokenPhraseLog();
  // In WebKit on macOS the audit session sends Option+Tab for Tab (see optionTab in audit.ts).
  await reader.press(page, scenario.key, true);
  return listen(reader, timing);
}

// The same scenario in real Safari. The setup button runs through JavaScript, and the key goes through
// System Events, so VoiceOver hears what a person's key press would cause.
export async function runSafariScenario(safari: SafariBrowser, reader: Reader, address: string, scenario: Pick<Scenario, "key">, timing: ListenTiming = {}) {
  await safari.open(address);
  await safari.front();
  const focused = async () => (await safari.evaluate("String(document.hasFocus())")) === "true";
  // Focus can stay in Safari's toolbar, for example after a key moved out of the page. A fresh window puts it back in the page.
  if (!await focused()) {
    await safari.reopen(address);
    if (!await focused()) throw new Error("Safari kept keyboard focus outside the page, so the key would not reach it.");
  }
  await safari.evaluate("document.querySelector('.button-run-test-setup')?.click(); 'ok'");
  await delay(timing.settleMs ?? 600);
  await reader.clearSpokenPhraseLog();
  await safari.press(scenario.key);
  return listen(reader, timing);
}

// Finds which keys move to a link in this Safari, and checks that VoiceOver announces it.
async function verifySafariCapture(safari: SafariBrowser, reader: Reader, serverUrl: string) {
  const probe = new URL("__speech-probe.html", serverUrl).href;
  await safari.reopen(probe);
  // Option+Tab first: with "Press Tab to highlight each item" off it matches what people heard (see safari.ts).
  for (const modifier of ["Alt", null]) {
    safari.tabModifier = modifier;
    await safari.evaluate("document.getElementById('probe-start').focus(); 'ok'");
    await delay(400);
    await reader.clearSpokenPhraseLog();
    await safari.press("Tab");
    const heard = await listen(reader, { quietMs: 1000, maxMs: 5000 });
    const reached = (await safari.evaluate("document.activeElement && document.activeElement.id")) === "probe-link";
    if (reached && heard.some((phrase) => /speech capture probe/i.test(phrase))) {
      console.log(`Safari moves to links with ${modifier ? "Option+Tab" : "Tab"}, and VoiceOver announced the probe.`);
      if (!modifier) console.log("Warning: Safari kept \"Press Tab to highlight each item\" on, so plain Tab stands for Tab. Those runs agreed less with people (95% against 98.9%).");
      return;
    }
    console.log(`With ${modifier ? "Option+Tab" : "Tab"}, focus ${reached ? "reached" : "did not reach"} the link and VoiceOver said ${JSON.stringify(heard)}.`);
    await safari.reopen(probe);
  }
  throw new Error("Safari did not move focus to a link, or VoiceOver did not announce it.");
}

// Asks the AI judge about the captured speech, a few scenarios per request, spaced out for free tiers.
export async function judgeWithAi(rows: AccuracyRow[], ai: AiSetup, at: string, batchSize = 6) {
  const { judgeSpeechBatch } = await import("./ai-recipes.ts");
  const { mapLimit } = await import("./ai-models.ts");
  const pending = rows.filter((row) => row.captured.length && row.assertions.some((item) => item.scored !== false));
  const batches: { start: number; rows: AccuracyRow[] }[] = [];
  for (let start = 0; start < pending.length; start += batchSize) batches.push({ start, rows: pending.slice(start, start + batchSize) });
  let failures = 0;
  let next = 0;
  // Free tiers with a rate limit run one batch at a time, spaced out; others run a few at once.
  await mapLimit(batches, ai.minIntervalMs ? 1 : ai.concurrency ?? 1, async ({ start, rows: batch }) => {
    const wait = next - Date.now();
    next = Math.max(Date.now(), next) + (ai.minIntervalMs ?? 0);
    if (wait > 0) await delay(wait);
    try {
      const results = await judgeSpeechBatch({ model: ai.model, screenReader: at, timeoutMs: 300_000, items: batch.map((row) => ({ speech: row.captured, assertions: row.assertions.map(({ text }) => text) })) });
      batch.forEach((row, index: number) => row.assertions.forEach((item, slot) => { item.fromAi = results[index][slot]?.conveyed ?? null; item.aiReason = results[index][slot]?.reason; }));
    } catch (error) {
      failures++;
      for (const row of batch) row.aiError = messageOf(error).slice(0, 200);
      const failure = error as { statusCode?: number; cause?: Error; responseBody?: unknown };
      const detail = [failure.statusCode && `HTTP ${failure.statusCode}`, failure.cause?.message?.slice(0, 300), typeof failure.responseBody === "string" && `response: ${failure.responseBody.slice(0, 400)}`].filter(Boolean).join(" | ");
      console.log(`AI check failed for scenarios ${start + 1}-${start + batch.length}: ${messageOf(error).slice(0, 200)}${detail ? ` (${detail})` : ""}`);
    }
  });
  console.log(`AI checks done for ${pending.length} scenarios in ${batches.length} requests, ${failures} failed.`);
  return failures;
}

async function main() {
  const { values } = parseArgs({ options: {
    "aria-at": { type: "string" }, at: { type: "string" }, output: { type: "string", default: "results/aria-at" },
    plans: { type: "string" }, limit: { type: "string" }, reports: { type: "string" }, "save-reports": { type: "string" },
    rejudge: { type: "string" }, "ai-provider": { type: "string" }, "ai-model": { type: "string" }, "ai-batch": { type: "string", default: "6" }, browser: { type: "string", default: "chromium" }, "quiet-ms": { type: "string", default: "1000" }, "max-ms": { type: "string", default: "6000" }, thresholds: { type: "string" }, reader: { type: "string" },
  } });
  if (values.rejudge) return rejudge(values.rejudge, values);
  if (!values["aria-at"]) throw new Error("Pass --aria-at with the path of a w3c/aria-at checkout.");
  const at = values.at ?? ({ darwin: "voiceover", win32: "nvda" } as Partial<Record<NodeJS.Platform, string>>)[process.platform] ?? "";
  if (!Object.hasOwn(atIds, at)) throw new Error("Pass --at nvda or --at voiceover.");
  if (!["chromium", "safari", "webkit"].includes(values.browser)) throw new Error("--browser must be chromium, safari or webkit.");
  if (values.browser === "safari" && (process.platform !== "darwin" || at !== "voiceover")) throw new Error("--browser safari needs VoiceOver on macOS.");
  const wanted = values.plans?.split(",").map((plan) => plan.trim()).filter(Boolean);
  const limit = values.limit ? Number(values.limit) : Infinity;
  const timing = { quietMs: Number(values["quiet-ms"]), maxMs: Number(values["max-ms"]) };

  const plans = (await loadPlans(values["aria-at"], at)).filter(({ directory }) => !wanted || wanted.some((plan) => directory.endsWith(plan)));
  const reports: ApiReport[] = values.reports ? JSON.parse(await readFile(values.reports, "utf8")) : await fetchReports(at, { directories: plans.map(({ directory }) => directory) });
  if (values["save-reports"]) await writeFile(values["save-reports"], JSON.stringify(reports));
  const human = humanResults(reports);
  const commandsSeen = new Set(reports.flatMap((report) => (report.finalizedTestResults ?? []).flatMap((result) => (result.scenarioResults ?? []).map((item) => (item.scenario?.commands ?? []).map((command) => command.text).join(" + ")))));
  console.log(`ARIA-AT has ${reports.length} final ${at} reports with ${human.size} Tab or Shift+Tab results. Commands seen include: ${[...commandsSeen].slice(0, 12).join(" | ")}.`);
  console.log(`Local plans: ${plans.length}. Examples: ${plans.slice(0, 2).flatMap(({ directory, scenarios }) => scenarios.slice(0, 2).map((item) => scenarioKey(directory, item))).join(" ; ")}. Human examples: ${[...human.keys()].slice(0, 4).join(" ; ")}.`);
  const queue = plans.flatMap(({ directory, scenarios }) => scenarios.map((scenario) => ({ directory, ...scenario, human: human.get(scenarioKey(directory, scenario)) ?? null })))
    .filter((scenario): scenario is Scenario & { directory: string; human: HumanResult } => Boolean(scenario.human)).slice(0, limit);
  if (!queue.length) throw new Error(`No ARIA-AT scenario has both a local test page and a final ${at} result.`);
  console.log(`${queue.length} Tab and Shift+Tab scenarios from ${new Set(queue.map(({ directory }) => directory)).size} plans have a human ${at} result.`);

  const ai = await resolveAi({ ...process.env, ...(values["ai-provider"] && { A11Y_AI_PROVIDER: values["ai-provider"] }), ...(values["ai-model"] && { A11Y_AI_MODEL: values["ai-model"] }) });
  console.log(ai.model ? `AI checks with ${ai.label}.` : `No AI checks: ${ai.reason}`);

  const testsFolder = join(values["aria-at"], "tests");
  const server = await serveFolder(testsFolder, {
    "/__speech-probe.html": '<!doctype html><html lang="en"><title>Speech check</title><button id="probe-start">Start probe</button><a id="probe-link" href="#probe">Speech capture probe maple</a></html>',
  });
  const rows: AccuracyRow[] = [];
  let browserName = "";
  let setup: ReaderSetup | null = null;
  const flat = (text: string) => text.replace(/\s+/g, " ").trim();
  const runAll = async (runOne: (address: string, scenario: Scenario) => Promise<string[]>) => {
    for (const [index, scenario] of queue.entries()) {
      const row: AccuracyRow = { directory: scenario.directory, testId: scenario.testId, title: scenario.title, key: scenario.key, human: scenario.human, captured: [], recall: null, assertions: [] };
      try {
        row.captured = await runOne(new URL(scenario.page, server.url).href, scenario);
        // Every scenario moves focus, so silence means the reader missed the key, not that it said nothing.
        // A fresh page and one more try keeps a missed key from counting as missed speech.
        if (!row.captured.length) {
          console.log(`${index + 1}/${queue.length} heard nothing, trying once more.`);
          row.retried = true;
          row.captured = await runOne(new URL(scenario.page, server.url).href, scenario);
        }
      } catch (error) {
        row.error = messageOf(error).split("\n")[0].slice(0, 200);
      }
      const speech = row.captured.join(". ");
      row.recall = recall(scenario.human.output, speech);
      row.assertions = scenario.human.assertions.map(({ text, priority, passed }, item) => ({
        text, priority, scored: scored(scenario, text), human: passed, fromHumanOutput: judgeAssertion(text, scenario.human.output),
        // A runner error says nothing about what the reader conveys, so those rows are left unjudged.
        fromCapture: row.error ? null : judgeAssertion(text, speech), fromAi: null,
      }));
      rows.push(row);
      console.log(`${index + 1}/${queue.length} ${scenario.directory} | ${scenario.title} | ${scenario.key} | recall ${row.recall === null ? "n/a" : row.recall.toFixed(2)} | heard: ${row.error ? `error ${row.error}` : flat(row.captured.join(" / "))} | person heard: ${flat(withoutHints(scenario.human.output))}`);
    }
  };
  try {
    if (values.browser === "safari") {
      const { prepareSafari, safariBrowser } = await import("./safari.ts");
      const { createReader } = await import("./screen-readers.ts");
      await prepareSafari();
      const reader = await createReader("darwin", "applescript");
      const safari = safariBrowser();
      try {
        await reader.start();
        await safari.start();
        browserName = `Safari ${safari.version}`;
        setup = await readerSetup("voiceover");
        await verifySafariCapture(safari, reader, server.url);
        // VoiceOver speaks a group or table name as a separate, later phrase, so it waits longer for quiet.
        const safariTiming = { ...timing, quietMs: Math.max(timing.quietMs, 1800), maxMs: Math.max(timing.maxMs, 8000) };
        await runAll((address, scenario) => runSafariScenario(safari, reader, address, scenario, safariTiming));
      } finally {
        await safari.close();
        await reader.stop().catch((error) => console.error(error.message));
      }
    } else {
      const { createAuditSession, verifyCapture } = await import("./audit.ts");
      const session = createAuditSession({ browserOnly: false, browserName: values.browser, readerKind: values.reader ?? "native" });
      try {
        const { browser, reader } = await session.open();
        browserName = `${values.browser === "webkit" ? "Playwright WebKit" : "Chromium"} ${browser.version()}`;
        if (values.reader !== "virtual") setup = await readerSetup(at);
        if (!reader) throw new Error("The accuracy run needs a screen reader.");
        await verifyCapture(browser, reader, { speechMs: 6000 });
        const context = await browser.newContext({ locale: "en-US" });
        const page = await context.newPage();
        await runAll((address, scenario) => runScenario(page, reader, address, scenario, timing));
        await context.close();
      } finally {
        await session.close().catch((error) => console.error(error.message));
      }
    }
  } finally {
    await server.close();
  }

  if (ai.model) await judgeWithAi(rows, ai, at, Number(values["ai-batch"]));
  const meta = { setup, reports: new Set(queue.map(({ human: item }) => item.reportId)).size, source: ariaAtEndpoint, browser: `Run with ${browserName}; ARIA-AT ${at === "nvda" ? "NVDA results use Chrome" : "VoiceOver results mostly use Safari"}` };
  const label = values.reader === "virtual" ? `${at}-virtual` : values.browser === "chromium" ? at : `${at}-${values.browser}`;
  const summary = await finish({ at, label, rows, meta, browserName, output: values.output });
  process.exitCode = summary.captured === 0 ? 2 : 0;
  // A full run must not score below the agreed thresholds; a run limited to some plans is not compared.
  if (values.thresholds && !wanted && limit === Infinity) {
    const failures = belowThresholds(summary, JSON.parse(await readFile(values.thresholds, "utf8"))[label]);
    for (const failure of failures) console.log(`ACCURACY_GATE ${label}: ${failure}`);
    if (failures.length) process.exitCode = 1;
    else console.log(`ACCURACY_GATE ${label}: at or above every threshold.`);
  }
}

export function belowThresholds(summary: Record<string, unknown>, thresholds: Record<string, number> = {}) {
  const value = (key: string) => (typeof summary[key] === "number" ? summary[key] : null);
  return Object.entries(thresholds).filter(([key, minimum]) => value(key) === null || (value(key) ?? 0) < minimum)
    .map(([key, minimum]) => `${key} is ${value(key)?.toFixed(3) ?? "missing"}, below ${minimum}.`);
}

// Writes the JSON, the Markdown table, and the log lines for one reader.
interface AccuracyMeta {
  setup: ReaderSetup | null;
  reports: number;
  source: string;
  browser: string;
  browserName?: string;
  ai?: string | null;
}

async function finish({ at, label, rows, meta, browserName, output, ai = null }: { at: string; label: string; rows: AccuracyRow[]; meta: AccuracyMeta; browserName: string; output: string; ai?: string | null }) {
  const summary = summarizeAccuracy(rows);
  const markdown = markdownReport({ at, summary, rows, meta: { ...meta, browserName, ai } });
  await mkdir(output, { recursive: true });
  await writeFile(join(output, `${label}.json`), JSON.stringify({ at, label, browser: browserName, ai, measuredAt: new Date().toISOString(), meta, summary, rows }, null, 2));
  await writeFile(join(output, `${label}.md`), markdown);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  console.log(markdown);
  console.log(`ACCURACY_SUMMARY ${JSON.stringify({ at, browser: browserName, ai, ...summary })}`);
  for (const row of rows) {
    for (const item of row.assertions.filter((entry) => entry.scored !== false && typeof entry.fromAi === "boolean" && entry.fromAi !== entry.human)) {
      console.log(`AI_DISAGREE ${at} | ${row.directory} | ${row.title} | ${item.text} | person: ${item.human} | AI: ${item.fromAi} (${item.aiReason ?? ""}) | phrase check: ${item.fromCapture} | captured: ${row.captured.join(" / ").replace(/\s+/g, " ")}`);
    }
    for (const item of row.assertions.filter((entry) => entry.scored !== false && typeof entry.fromCapture === "boolean" && entry.fromCapture !== entry.human)) {
      console.log(`DISAGREE ${at} | ${row.directory} | ${row.title} | ${item.text} | person: ${item.human} | phrase check on their output: ${item.fromHumanOutput} | on capture: ${item.fromCapture} | AI: ${item.fromAi} | person heard: ${withoutHints(row.human?.output ?? "").replace(/\s+/g, " ")} | captured: ${row.captured.join(" / ").replace(/\s+/g, " ")}`);
    }
  }
  for (const [source, { row, rule, summary: said }] of heardCheckSummary(rows.filter((row) => row.human)).examples) {
    console.log(`HEARD_FLAG ${at} | ${source} | ${rule} | ${row.directory} | ${row.title} | ${row.key} | ${said.replace(/\s+/g, " ")}`);
  }
  return summary;
}

// Adds AI verdicts to a saved run, without a screen reader. CI runs this on Linux with Ollama.
async function rejudge(file: string, values: { "ai-provider"?: string; "ai-model"?: string; "ai-batch": string; output: string }) {
  const saved: { at: string; label?: string; browser: string; meta: AccuracyMeta; rows: AccuracyRow[] } = JSON.parse(await readFile(file, "utf8"));
  const ai = await resolveAi({ ...process.env, ...(values["ai-provider"] && { A11Y_AI_PROVIDER: values["ai-provider"] }), ...(values["ai-model"] && { A11Y_AI_MODEL: values["ai-model"] }) });
  if (!ai.model) throw new Error(`No AI checks: ${ai.reason}`);
  console.log(`AI checks with ${ai.label} on ${file}.`);
  const failures = await judgeWithAi(saved.rows, ai, saved.at, Number(values["ai-batch"]));
  const label = `${saved.label ?? saved.at}-ai`;
  await finish({ at: saved.at, label, rows: saved.rows, meta: saved.meta, browserName: saved.browser, output: values.output, ai: ai.label });
  process.exitCode = failures && failures * Number(values["ai-batch"]) >= saved.rows.length ? 2 : 0;
}

if (import.meta.main) main().catch((error) => { console.error(error.message); process.exitCode = 2; });
