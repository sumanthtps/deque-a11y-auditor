// Compares the same journey on NVDA and VoiceOver, step by step. The readers word things differently,
// so wording is normalized first; what is compared is whether each one conveyed the control's name,
// role, and state, and whether each announced the status message. When one does and the other does
// not, the markup is often ambiguous (a role the other reader does not map, a name from a source only
// one reader reads). Findings are advisory.
//
//   node src/compare-readers.ts results/voiceover.json results/nvda.json [--output results/compare]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { containsPhrase } from "./checkpoints.ts";
import type { Check, Run } from "./types.ts";
import { messageOf } from "./files.ts";

// What each reader conveyed for one check: name, role, state, or message, each true or false.
type Part = "name" | "role" | "state" | "value" | "message";

// A difference between the readers at one step.
export interface ReaderFinding {
  step: Check["step"];
  key: Check["key"];
  parts: Part[];
  summary: string;
}

export function conveyed(check: Check): Partial<Record<Part, boolean | null>> {
  const heard = check.announcements ?? [];
  const has = (alternatives: string[] | undefined) => (alternatives?.length ? alternatives.some((phrase: string) => containsPhrase(heard, phrase)) : null);
  if (check.id === "4.1.2.a") {
    const expected = (check.expected ?? {}) as Partial<Record<"name" | "role" | "state" | "value", string[]>>;
    return { name: has(expected.name), role: has(expected.role), state: has(expected.state), value: has(expected.value) };
  }
  if (check.id === "4.1.3.a") return { message: check.expected ? containsPhrase(heard, check.expected as string) : null };
  return {};
}

const label: Record<Part, string> = { name: "the name", role: "the role", state: "the state", value: "the value", message: "the status message" };

export function compareRuns(a: Run, b: Run) {
  const findings: ReaderFinding[] = [];
  const readerName = (run: Run) => (run.screenReader === "nvda" ? "NVDA" : run.screenReader === "voiceover" ? "VoiceOver" : run.screenReader ?? "reader");
  for (const check of a.checks ?? []) {
    if (!["4.1.2.a", "4.1.3.a"].includes(check.id) || !check.announcements?.length) continue;
    const other = (b.checks ?? []).find((item) => item.id === check.id && item.step === check.step);
    if (!other?.announcements?.length) continue;
    const [first, second] = [conveyed(check), conveyed(other)];
    const differ = (Object.keys(first) as Part[]).filter((part) => typeof first[part] === "boolean" && typeof second[part] === "boolean" && first[part] !== second[part]);
    if (!differ.length) continue;
    const said = (run: Run, item: Check) => `${readerName(run)} said "${(item.announcements ?? []).filter(Boolean).slice(0, 2).join(" / ")}"`;
    const missing = differ.map((part) => `${first[part] ? readerName(b) : readerName(a)} did not convey ${label[part]}`).join("; ");
    findings.push({
      step: check.step, key: check.key, parts: differ,
      summary: `Step ${check.step} (${check.key}): ${said(a, check)}; ${said(b, other)}. ${missing}. The markup may be ambiguous.`,
    });
  }
  return findings;
}

export function crossReaderChecks(findings: ReaderFinding[]): Check[] {
  return findings.map((finding) => ({
    id: "cross-reader-mismatch", result: "advisory", step: finding.step, key: finding.key, journeyStep: true, checkpoint: "4.1.2.a",
    summary: finding.summary, foundBy: "NVDA and VoiceOver comparison", issueType: "Best Practice",
    rule: { id: "cross-reader-mismatch", description: finding.summary, help: "Use native elements or standard ARIA so every screen reader conveys the same name, role, and state.", url: "https://www.w3.org/WAI/WCAG22/Understanding/name-role-value", tags: ["wcag412", "cross-reader"], severity: "Minor" },
  }));
}

async function loadRuns(file: string): Promise<Run[]> {
  const value = JSON.parse(await readFile(file, "utf8"));
  if (!value.runs) return [value];
  // A suite summary: read each run it lists.
  return Promise.all(value.runs.map(async (entry: { evidence: string }) => JSON.parse(await readFile(resolve(dirname(file), entry.evidence.replaceAll("\\", "/")), "utf8"))));
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { output: { type: "string", default: "results/compare" } } });
    if (positionals.length !== 2) throw new Error("Give two audit reports, or two suite.json files, of the same journeys: one from VoiceOver and one from NVDA.");
    const [left, right] = await Promise.all(positionals.map(loadRuns));
    const pairs = left.map((a): [Run, Run | undefined] => [a, right.find((b) => b.case === a.case && b.role === a.role)]).filter((pair): pair is [Run, Run] => Boolean(pair[1]));
    const results = pairs.map(([a, b]) => ({ case: a.case, role: a.role, readers: [a.screenReader, b.screenReader], findings: compareRuns(a, b) }));
    await mkdir(values.output, { recursive: true });
    await writeFile(join(values.output, "compare.json"), JSON.stringify(results, null, 2));
    const readerLabel = (name: string | null | undefined) => ({ nvda: "NVDA", voiceover: "VoiceOver", virtual: "the virtual reader" } as Record<string, string>)[name ?? ""] ?? name ?? "reader";
    const [first, second] = results[0]?.readers ?? ["nvda", "voiceover"];
    const heading = `${readerLabel(first)} and ${readerLabel(second)} compared`;
    const markdown = [`## ${heading.charAt(0).toUpperCase()}${heading.slice(1)}`, "", ...(results.length ? results.map((result) => `### ${result.case} (${result.role})\n${result.findings.length ? result.findings.map((finding) => `- ${finding.summary}`).join("\n") : "Both readers conveyed the same name, role, state, and messages at every compared step."}`) : ["No journey was run on both readers."])].join("\n");
    await writeFile(join(values.output, "compare.md"), `${markdown}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, { flag: "a" });
    console.log(markdown);
  } catch (error) {
    console.error(messageOf(error));
    process.exitCode = 2;
  }
}
