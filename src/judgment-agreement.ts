// Measures how often each AI judgment check agrees with expert verdicts, on W3C ACT test cases for the
// same questions and on the labeled pages in fixtures/judgment. A page counts as failed when the model
// is fairly sure that any item of that kind fails; no answer counts as a disagreement.
//
//   node src/judgment-agreement.ts --act act-rules/content-assets/wcag-act-rules [--output results/judgment]
//     [--gate ai-agreement.json] [--provider ollama] [--model qwen2.5:7b] [--vision-model qwen2.5vl:3b]
//
// --gate fails the run when a kind that ai-agreement.json lists as automated falls below the bar in
// judgment-thresholds.json. Measured numbers are printed as JUDGMENT_SUMMARY for committing there.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { resolveAi } from "./ai-models.ts";
import { judge, judgmentItems } from "./ai-judgment.ts";
import { serveAct } from "./act-gate.ts";
import { serveFolder } from "./aria-at.ts";
import type { AiSetup } from "./ai-models.ts";
import type { JudgmentKind, JudgmentResult } from "./ai-judgment.ts";

type Verdict = "passed" | "failed" | null;

// One page measured: where it came from, what experts say, and what the AI said.
interface JudgedCase {
  source: string;
  name: string;
  kind: JudgmentKind;
  expected: string;
  url: string;
  verdict?: Verdict;
}

export interface KindScore {
  cases: number;
  agreed: number;
  unsure: number;
  missed: number;
  falseAlarms: number;
  agreement: number;
}
import { messageOf } from "./files.ts";

// The ACT rules that ask the same question as each check.
export const actJudgment: Record<string, JudgmentKind> = { qt1vmo: "image", "5effbb": "link", b49b2e: "heading", cc0f0a: "label" };

export function pageVerdict(results: JudgmentResult[], kind: string, minConfidence = 0.6): Verdict {
  const mine = results.filter(({ item }) => item.kind === kind);
  if (!mine.length) return null;
  // A page fails when any item confidently fails; it is unknown only when nothing fails and some are unsure.
  if (mine.some(({ verdict }) => verdict?.descriptive === false && verdict.confidence >= minConfidence)) return "failed";
  return mine.some(({ verdict }) => !verdict || verdict.descriptive === null) ? null : "passed";
}

export function agreementByKind(cases: Pick<JudgedCase, "kind" | "expected" | "verdict">[]) {
  const kinds: Record<string, KindScore> = {};
  for (const entry of cases) {
    const score = kinds[entry.kind] ??= { cases: 0, agreed: 0, unsure: 0, missed: 0, falseAlarms: 0, agreement: 0 };
    score.cases++;
    if (entry.verdict === entry.expected) score.agreed++;
    else if (entry.verdict === null) score.unsure++;
    else if (entry.expected === "failed") score.missed++;
    else score.falseAlarms++;
  }
  for (const score of Object.values(kinds)) score.agreement = score.cases ? score.agreed / score.cases : 0;
  return kinds;
}

// A kind counts as automated only while its measured agreement stays at or above the bar.
export function automationStatus(agreement: Record<string, KindScore>, threshold: number) {
  return Object.fromEntries(Object.entries(agreement).map(([kind, score]) => [kind, score.agreement >= threshold && score.cases >= 8 ? "automated" : "ai-assisted"]));
}

async function main() {
  const { values } = parseArgs({ options: {
    act: { type: "string" }, output: { type: "string", default: "results/judgment" }, gate: { type: "string" },
    provider: { type: "string" }, model: { type: "string" }, "vision-model": { type: "string" },
  } });
  const env = { ...process.env, ...(values.provider && { A11Y_AI_PROVIDER: values.provider }), ...(values.model && { A11Y_AI_MODEL: values.model }) };
  const text = await resolveAi(env, { autoByDefault: true });
  if (!text.model) throw new Error(`No AI model is available: ${text.reason}`);
  // A text model cannot see pictures, so image cases are measured only with a vision model.
  const vision = values["vision-model"] ? await resolveAi({ ...env, A11Y_AI_MODEL: values["vision-model"] }, { autoByDefault: true }) : null;
  const thresholds = JSON.parse(await readFile(fileURLToPath(new URL("../judgment-thresholds.json", import.meta.url)), "utf8"));
  const output = resolve(values.output);
  await mkdir(output, { recursive: true });

  const pages: JudgedCase[] = [];
  const own = fileURLToPath(new URL("../fixtures/judgment/", import.meta.url));
  const manifest: { pages: { page: string; kind: JudgmentKind; expected: string }[] } = JSON.parse(await readFile(join(own, "manifest.json"), "utf8"));
  const ownServer = await serveFolder(own);
  for (const entry of manifest.pages.filter((page) => vision || page.kind !== "image")) pages.push({ source: "practice", name: entry.page, kind: entry.kind, expected: entry.expected, url: new URL(entry.page, ownServer.url).href });
  let actServer: Awaited<ReturnType<typeof serveAct>> | null = null;
  if (values.act) {
    actServer = await serveAct(values.act);
    const { testcases }: { testcases: { ruleId: string; testcaseTitle: string; expected: string; relativePath: string; approved?: boolean }[] } = JSON.parse(await readFile(join(values.act, "testcases.json"), "utf8"));
    for (const testcase of testcases.filter((item) => actJudgment[item.ruleId] && (vision || actJudgment[item.ruleId] !== "image") && item.expected !== "inapplicable" && item.approved !== false)) {
      pages.push({ source: `ACT ${testcase.ruleId}`, name: testcase.testcaseTitle, kind: actJudgment[testcase.ruleId], expected: testcase.expected, url: new URL(testcase.relativePath, actServer.url).href });
    }
  }

  const browser = await chromium.launch();
  const cases: JudgedCase[] = [];
  try {
    for (const [index, entry] of pages.entries()) {
      const page = await browser.newPage();
      let verdict: Verdict = null;
      let note = "";
      try {
        await page.goto(entry.url, { waitUntil: "load", timeout: 20000 });
        const items = await judgmentItems(page, [entry.kind]);
        if (!items.length) note = "no item found";
        else {
          const ai = entry.kind === "image" ? vision : text;
          // Without a vision model, image pages were left out above, so ai is set here.
          const { results } = await judge(items, ai as AiSetup, { page, folder: join(output, "images", String(index)) });
          verdict = pageVerdict(results, entry.kind, thresholds.minConfidence);
          note = results.map(({ item, verdict: answer, error }) => `"${item.name}": ${error ? `error ${error}` : answer ? `${answer.descriptive} (${answer.confidence}) ${answer.problem}` : "no answer"}`).join("; ").slice(0, 300);
        }
      } catch (error) {
        note = `error: ${messageOf(error).slice(0, 200)}`;
      } finally {
        await page.close();
      }
      cases.push({ ...entry, verdict });
      console.log(`${index + 1}/${pages.length} ${entry.source} ${entry.kind} ${entry.name}: expected ${entry.expected}, AI ${verdict ?? "unsure"}. ${note}`);
    }
  } finally {
    await browser.close();
    await ownServer.close();
    await actServer?.close();
  }

  const agreement = agreementByKind(cases);
  const status = automationStatus(agreement, thresholds.automatedAt);
  const models = { text: text.label, vision: vision?.label ?? null };
  const lines = ["## AI judgment checks against expert verdicts", "", `Models: ${models.text} for text, ${models.vision ? `${models.vision} for images` : "no vision model, so images were not measured"}. A check counts as automated at ${Math.round(thresholds.automatedAt * 100)}% agreement or more, on at least 8 cases.`, "",
    "| Check | Cases | Agreed | Missed failures | False alarms | No answer | Status |", "|---|---|---|---|---|---|---|",
    ...Object.entries(agreement).map(([kind, score]) => `| ${kind} | ${score.cases} | ${Math.round(score.agreement * 100)}% | ${score.missed} | ${score.falseAlarms} | ${score.unsure} | ${status[kind] === "automated" ? "automated" : "AI-assisted, needs review"} |`)];
  const markdown = lines.join("\n");
  await writeFile(join(output, "agreement.json"), JSON.stringify({ models, measured: new Date().toISOString().slice(0, 10), agreement, status, cases }, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, { flag: "a" });
  console.log(markdown);
  console.log(`JUDGMENT_SUMMARY ${JSON.stringify({ models, agreement: Object.fromEntries(Object.entries(agreement).map(([kind, score]) => [kind, { cases: score.cases, agreement: Number(score.agreement.toFixed(3)) }])), status })}`);
  if (values.gate) {
    const committed = JSON.parse(await readFile(values.gate, "utf8"));
    const dropped = Object.entries(committed.status ?? {}).filter(([kind, was]) => was === "automated" && status[kind] !== "automated");
    for (const [kind] of dropped) console.log(`JUDGMENT_GATE ${kind} fell below ${Math.round(thresholds.automatedAt * 100)}% agreement, so it is no longer automated.`);
    if (dropped.length) process.exitCode = 1;
  }
}

if (import.meta.main) main().catch((error) => { console.error(error.message); process.exitCode = 2; });
