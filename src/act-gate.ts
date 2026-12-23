// Checks the auditor's own rules against W3C's ACT rules test cases: each ACT rule publishes pages that
// must pass and pages that must fail. Every page is scanned the way discovery scans a site, and the
// result is counted as a catch, a miss, or a false alarm. CI fails when a rule drops below its threshold.
//
//   node src/act-gate.ts --act ../wcag-act-rules/content-assets/wcag-act-rules [--thresholds act-thresholds.json]
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { scanState } from "./discover.ts";
import { messageOf } from "./files.ts";

// ACT rule, what it checks, and the auditor's rules that cover it.
export const actMap: Record<string, { name: string; rules: string[]; interact?: boolean }> = {
  "2ee8b8": { name: "Visible label is part of accessible name", rules: ["sr-label-in-name"] },
  b20e66: { name: "Links with identical accessible names have equivalent purpose", rules: ["nav-ambiguous-links", "sr-repeated-name"] },
  "80af7b": { name: "Focusable element has no keyboard trap", rules: ["kb-trap"] },
  a1b64e: { name: "Focusable element has no keyboard trap via standard navigation", rules: ["kb-trap"] },
  ye5d6e: { name: "Document has an instrument to move focus to non-repeated content", rules: ["kb-skip-link", "sr-no-bypass"] },
  oj04fd: { name: "Element in sequential focus order has visible focus", rules: ["kb-no-indicator"] },
  ffbc54: { name: "No keyboard shortcut uses only printable characters", rules: ["kb-character-shortcut"], interact: true },
};

// tp, fn, fp, tn per rule, from [{ ruleId, expected, flagged }].
export interface ActResult {
  ruleId: string;
  testcase?: string;
  expected: string;
  flagged: boolean;
  raised?: string[];
  error?: string | null;
}

export interface ActScore {
  tp: number;
  fn: number;
  fp: number;
  tn: number;
  recall?: number | null;
  falseAlarmRate?: number | null;
}

export function actScores(results: ActResult[]) {
  const scores: Record<string, ActScore> = {};
  for (const { ruleId, expected, flagged } of results) {
    const score = (scores[ruleId] ??= { tp: 0, fn: 0, fp: 0, tn: 0 });
    if (expected === "failed") flagged ? score.tp++ : score.fn++;
    else flagged ? score.fp++ : score.tn++;
  }
  for (const score of Object.values(scores)) {
    score.recall = score.tp + score.fn ? score.tp / (score.tp + score.fn) : null;
    score.falseAlarmRate = score.fp + score.tn ? score.fp / (score.fp + score.tn) : null;
  }
  return scores;
}

export function actGate(scores: Record<string, ActScore>, thresholds: Record<string, { minRecall?: number; maxFalseAlarms?: number }> = {}) {
  const failures: string[] = [];
  for (const [ruleId, limit] of Object.entries(thresholds)) {
    const score = scores[ruleId];
    if (!score) continue;
    if (typeof limit.minRecall === "number" && (score.recall ?? 0) < limit.minRecall) failures.push(`${ruleId}: caught ${Math.round((score.recall ?? 0) * 100)}% of failing examples, below ${Math.round(limit.minRecall * 100)}%.`);
    if (typeof limit.maxFalseAlarms === "number" && score.fp > limit.maxFalseAlarms) failures.push(`${ruleId}: ${score.fp} false alarms on passing examples, more than ${limit.maxFalseAlarms}.`);
  }
  return failures;
}

const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".mp3": "audio/mpeg", ".mp4": "video/mp4", ".webm": "video/webm", ".vtt": "text/vtt" };

// Serves the test cases at the paths they use, /WAI/content-assets/wcag-act-rules/...
export async function serveAct(folder: string) {
  const root = resolve(folder);
  const prefix = "/WAI/content-assets/wcag-act-rules/";
  const server = createServer(async (request, response) => {
    let pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    if (pathname.startsWith(prefix)) pathname = `/${pathname.slice(prefix.length)}`;
    const path = normalize(join(root, pathname));
    if (path !== root && !path.startsWith(root + sep)) return response.writeHead(403).end();
    try {
      response.writeHead(200, { "Content-Type": types[extname(path)] ?? "application/octet-stream" }).end(await readFile(path));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((done, fail) => server.once("error", fail).listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${prefix}`, close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }) };
}

// One entry of testcases.json in w3c/wcag-act-rules.
interface ActTestcase {
  ruleId: string;
  testcaseTitle: string;
  relativePath: string;
  expected: string;
  approved?: boolean;
}

async function main() {
  const { values } = parseArgs({ options: { act: { type: "string" }, thresholds: { type: "string" }, output: { type: "string", default: "results/act" }, rule: { type: "string" } } });
  if (!values.act) throw new Error("Pass --act with the path of content-assets/wcag-act-rules from a w3c/wcag-act-rules checkout.");
  const { testcases }: { testcases: ActTestcase[] } = JSON.parse(await readFile(join(values.act, "testcases.json"), "utf8"));
  const wanted = testcases.filter((testcase) => actMap[testcase.ruleId] && testcase.approved !== false && (!values.rule || testcase.ruleId === values.rule));
  const server = await serveAct(values.act);
  const browser = await chromium.launch();
  const results: ActResult[] = [];
  const output = resolve(values.output);
  await mkdir(output, { recursive: true });
  try {
    for (const [index, testcase] of wanted.entries()) {
      const { rules, interact = false } = actMap[testcase.ruleId];
      const url = new URL(testcase.relativePath, server.url);
      let flagged = false;
      let raised: string[] = [];
      let error: string | null = null;
      try {
        const run = await scanState(browser, { name: testcase.testcaseTitle, actions: [] }, {
          url, target: testcase.relativePath, source: join(output, `${testcase.ruleId}-${index}.json`), browserName: "chromium",
          restricted: false, role: "act", live: false, interact, tabLimit: 60,
        });
        raised = [...new Set(run.checks.filter((check) => check.rule).map((check) => check.id))];
        flagged = raised.some((id) => rules.includes(id));
        if (run.errors.length) error = run.errors.join("; ");
      } catch (caught) {
        error = messageOf(caught);
      }
      results.push({ ruleId: testcase.ruleId, testcase: testcase.testcaseTitle, expected: testcase.expected, flagged, raised, error });
      console.log(`${index + 1}/${wanted.length} ${testcase.ruleId} ${testcase.testcaseTitle} (${testcase.expected}): ${flagged ? "flagged" : "not flagged"}${error ? ` [error: ${error.slice(0, 120)}]` : ""}`);
    }
  } finally {
    await browser.close();
    await server.close();
  }
  const scores = actScores(results);
  const lines = ["## W3C ACT test cases", "", "| ACT rule | Auditor rules | Failing examples caught | False alarms on passing or inapplicable |", "|---|---|---|---|",
    ...Object.entries(scores).map(([ruleId, score]) => `| ${ruleId} ${actMap[ruleId].name} | ${actMap[ruleId].rules.join(", ")} | ${score.tp} of ${score.tp + score.fn} | ${score.fp} of ${score.fp + score.tn} |`),
    "", ...results.filter((result) => (result.expected === "failed") !== result.flagged).map((result) => `- ${result.expected === "failed" ? "Missed" : "False alarm"}: ${result.ruleId} ${result.testcase}${result.error ? ` (error: ${result.error.slice(0, 100)})` : ""}`)];
  const markdown = lines.join("\n");
  await writeFile(join(output, "act.json"), JSON.stringify({ scores, results }, null, 2));
  await writeFile(join(output, "act.md"), `${markdown}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, { flag: "a" });
  console.log(markdown);
  console.log(`ACT_SUMMARY ${JSON.stringify(scores)}`);
  if (values.thresholds && !values.rule) {
    const failures = actGate(scores, JSON.parse(await readFile(values.thresholds, "utf8")).rules);
    for (const failure of failures) console.log(`ACT_GATE ${failure}`);
    if (failures.length) process.exitCode = 1;
  }
}

if (import.meta.main) main().catch((error) => { console.error(error.message); process.exitCode = 2; });
