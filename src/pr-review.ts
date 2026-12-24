// Reviews a pull request's diff with several AI models and merges what they find. A finding that two or
// more models raise near the same line comes first; a finding from one model is listed for a person to
// judge. Models are given as A11Y_REVIEW_MODELS, comma-separated provider:model pairs, for example
//   ollama:qwen2.5-coder:7b,ollama:llama3.1:8b,gemini:gemini-2.5-flash,cli:claude
// It prints Markdown, and with --post it adds the findings to the pull request as one review whose
// comments sit on the lines they are about.
//
//   node src/pr-review.ts --base origin/main [--post] [--max-chunks 30]
import { execFile } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { parseArgs } from "node:util";
import { z } from "zod";
import { generateJson, mapLimit, resolveAi } from "./ai-models.ts";
import { messageOf } from "./files.ts";

const exec = promisify(execFile);

const reviewSystem = `You review one part of a pull request to a Node.js accessibility testing tool. Report only real problems a careful senior engineer would block or fix: bugs, wrong logic, unhandled errors that break a run, security problems (secrets, command injection, unsafe paths), races, and tests that do not test what they claim. Do not report style, naming, formatting, or missing comments. Do not invent problems; an empty list is a good answer.
Each finding gives the file, the line number in the new file (from the line numbers shown), a severity (high, medium, low), the problem in one sentence, and a fix in one sentence.`;

// A part of the diff: one file's lines, each with its new line number. A calibration chunk names its seeded diff.
export interface DiffChunk {
  file: string;
  lines: string[];
  diff?: string;
}

export type ReviewFinding = z.infer<typeof findingSchema>["findings"][number] & { diff?: string };

export interface MergedFinding extends ReviewFinding {
  models: string[];
  notes: string[];
}

interface SeededBug {
  diff: string;
  file: string;
  line: number;
  bug: string;
}

const findingSchema = z.strictObject({
  findings: z.array(z.strictObject({
    file: z.string(), line: z.number().int(), severity: z.enum(["high", "medium", "low"]), problem: z.string(), fix: z.string(),
  })),
});

// Splits a unified diff into chunks of added and context lines, each shown with its new-file line number.
export function diffChunks(diff: string, { maxLines = 160, include = /^(src|test|\.github)\//, } = {}) {
  const chunks: DiffChunk[] = [];
  const commentable = new Map<string, Set<number>>();
  let file: string | null = null;
  let line = 0;
  let current: DiffChunk | null = null;
  const flush = () => {
    if (current?.lines.length) chunks.push(current);
    current = null;
  };
  let inHunk = false;
  for (const text of diff.split("\n")) {
    if (text.startsWith("diff --git")) {
      flush();
      file = null;
      inHunk = false;
    } else if (!inHunk && text.startsWith("+++ ")) {
      const name = text.slice(4).replace(/^b\//, "");
      file = name !== "/dev/null" && include.test(name) ? name : null;
      if (file) commentable.set(file, new Set());
    } else if (!inHunk && (text.startsWith("--- ") || !text.startsWith("@@"))) {
      continue;
    } else if (text.startsWith("@@")) {
      inHunk = true;
      line = Number(/\+(\d+)/.exec(text)?.[1]);
      if (current && current.lines.length > maxLines * 0.8) flush();
    } else if (file && text !== "" && !text.startsWith("\\") && !text.startsWith("-")) {
      if (!current || current.file !== file || current.lines.length >= maxLines) {
        flush();
        current = { file, lines: [] };
      }
      const added = text.startsWith("+");
      current.lines.push(`${String(line).padStart(5)}${added ? " +" : "  "} ${text.slice(1)}`);
      commentable.get(file)!.add(line);
      line++;
    }
  }
  flush();
  return { chunks, commentable };
}

// Findings from different models about the same file within a few lines count as one.
export function mergeFindings(byModel: { model: string; findings: ReviewFinding[] }[], near = 4) {
  const merged: MergedFinding[] = [];
  for (const { model, findings } of byModel) {
    for (const finding of findings) {
      const same = merged.find((entry) => entry.file === finding.file && Math.abs(entry.line - finding.line) <= near && !entry.models.includes(model));
      if (same) {
        same.models.push(model);
        same.notes.push(`${model}: ${finding.problem}`);
        if (finding.severity === "high") same.severity = "high";
      } else {
        merged.push({ ...finding, models: [model], notes: [`${model}: ${finding.problem}`] });
      }
    }
  }
  const order: Record<string, number> = { high: 0, medium: 1, low: 2 };
  return merged.sort((a, b) => b.models.length - a.models.length || order[a.severity] - order[b.severity]);
}

export function reviewMarkdown(merged: MergedFinding[], judges: string[], skipped: string[]) {
  const agreed = merged.filter((entry) => entry.models.length > 1);
  const single = merged.filter((entry) => entry.models.length === 1);
  const line = (entry: MergedFinding) => `- **${entry.file}:${entry.line}** (${entry.severity}, ${entry.models.join(", ")}): ${entry.problem} Fix: ${entry.fix}`;
  return [
    `## Multi-model review`,
    `Judges: ${judges.join(", ") || "none"}.${skipped.length ? ` Skipped: ${skipped.join("; ")}.` : ""}`,
    `### Raised by two or more models (${agreed.length})`, ...(agreed.length ? agreed.map(line) : ["None."]),
    `### Raised by one model, to judge (${single.length})`, ...(single.length ? single.map(line) : ["None."]),
    "", "AI reviews are a second opinion. Check each finding against the code before acting on it.",
  ].join("\n");
}

// Runs every judge over the chunks. Returns the judges that ran, the ones skipped, and each one's findings.
async function runJudges(specs: string[], chunks: DiffChunk[], log: (line: string) => void = console.log) {
  const judges: string[] = [];
  const skipped: string[] = [];
  const byModel: { model: string; findings: ReviewFinding[] }[] = [];
  for (const spec of specs) {
    const [provider, ...rest] = spec.startsWith("cli:") ? [spec] : spec.split(":");
    const ai = await resolveAi({ ...process.env, A11Y_AI_PROVIDER: provider, A11Y_AI_MODEL: rest.join(":") });
    if (!ai.model) {
      skipped.push(`${spec} (${ai.reason})`);
      continue;
    }
    judges.push(ai.label);
    const started = Date.now();
    let failed = 0;
    const answers = await mapLimit(chunks, ai.concurrency ?? 1, async (chunk): Promise<ReviewFinding[]> => {
      try {
        const { findings } = await generateJson({ model: ai.model, system: reviewSystem, prompt: `File: ${chunk.file}\n${chunk.lines.join("\n")}`, schema: findingSchema, timeoutMs: 600_000, maxOutputTokens: 1500 });
        // Each finding keeps the seeded diff of the chunk it came from, if any.
        return findings.filter((finding) => finding.file === chunk.file).map((finding) => (chunk.diff ? { ...finding, diff: chunk.diff } : finding));
      } catch (error) {
        failed++;
        log(`${ai.label} failed on ${chunk.file}: ${messageOf(error).slice(0, 200)}`);
        return [];
      }
    });
    byModel.push({ model: ai.label, findings: answers.flat() });
    log(`${ai.label}: ${answers.flat().length} findings from ${chunks.length} chunks, ${failed} failed, ${Math.round((Date.now() - started) / 1000)} s.`);
  }
  return { judges, skipped, byModel };
}

const judgeSpecs = () => (process.env.A11Y_REVIEW_MODELS || "ollama:qwen2.5-coder:7b,ollama:llama3.1:8b").split(",").map((spec) => spec.trim()).filter(Boolean);

// The judges' own test: seeded diffs with one known bug each. A judge catches a bug when it reports a
// finding in that file within four lines of it. Prints each judge's catch rate and fails below --min-catch.
export function calibrationScore(bugs: Pick<SeededBug, "diff" | "file" | "line">[], byModel: { model: string; findings: Pick<ReviewFinding, "diff" | "file" | "line">[] }[], near = 4) {
  const caughtBy = bugs.map((bug) => byModel.filter(({ findings }) => findings.some((finding) => finding.diff === bug.diff && finding.file === bug.file && Math.abs(finding.line - bug.line) <= near)).map(({ model }) => model));
  const perModel = Object.fromEntries(byModel.map(({ model }) => [model, caughtBy.filter((models) => models.includes(model)).length / bugs.length]));
  return { bugs: bugs.length, anyJudge: caughtBy.filter((models) => models.length).length / bugs.length, twoOrMore: caughtBy.filter((models) => models.length >= 2).length / bugs.length, perModel, caughtBy };
}

async function calibrate(folder: string, minimum: number) {
  const { bugs }: { bugs: SeededBug[] } = JSON.parse(await readFile(join(folder, "expected.json"), "utf8"));
  const chunks: DiffChunk[] = [];
  for (const bug of bugs) {
    const { chunks: parts } = diffChunks(await readFile(join(folder, bug.diff), "utf8"), { include: /^src\// });
    chunks.push(...parts.map((part) => ({ ...part, diff: bug.diff })));
  }
  const { judges, skipped, byModel } = await runJudges(judgeSpecs(), chunks);
  // Findings carry the diff of the chunk that produced them, so two seeded files with the same name cannot mix.
  const score = calibrationScore(bugs, byModel);
  const lines = [`## AI reviewer calibration`, `Judges: ${judges.join(", ") || "none"}.${skipped.length ? ` Skipped: ${skipped.join("; ")}.` : ""}`,
    `Seeded bugs caught by at least one judge: ${Math.round(score.anyJudge * 100)}% of ${score.bugs}; by two or more: ${Math.round(score.twoOrMore * 100)}%.`,
    ...Object.entries(score.perModel).map(([model, rate]) => `- ${model}: ${Math.round(rate * 100)}%`),
    ...bugs.map((bug, index: number) => `- ${bug.diff}: ${score.caughtBy[index].length ? `caught by ${score.caughtBy[index].join(", ")}` : "missed"} (${bug.bug})`)];
  const markdown = lines.join("\n");
  console.log(markdown);
  console.log(`REVIEW_CALIBRATION ${JSON.stringify({ anyJudge: score.anyJudge, twoOrMore: score.twoOrMore, perModel: score.perModel })}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  if (!judges.length) {
    console.error("No AI judge could run, so the reviewers were not calibrated.");
    process.exitCode = 1;
  } else if (score.anyJudge < minimum) {
    console.error(`The judges caught ${Math.round(score.anyJudge * 100)}% of the seeded bugs, below the minimum of ${Math.round(minimum * 100)}%.`);
    process.exitCode = 1;
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    base: { type: "string", default: "origin/main" }, post: { type: "boolean" }, "max-chunks": { type: "string", default: process.env.A11Y_REVIEW_MAX_CHUNKS ?? "12" },
    calibrate: { type: "string" }, "min-catch": { type: "string", default: process.env.A11Y_REVIEW_MIN_CATCH ?? "0.6" },
  } });
  if (values.calibrate) return calibrate(values.calibrate, Number(values["min-catch"]));
  const { stdout: diff } = await exec("git", ["diff", "--unified=3", `${values.base}...HEAD`], { maxBuffer: 64 * 1024 * 1024 });
  const { chunks, commentable } = diffChunks(diff);
  // Open models on a CI machine read slowly, so the parts with the most new code go first.
  const added = (chunk: DiffChunk) => chunk.lines.filter((line: string) => line.slice(5, 7) === " +").length;
  const limited = [...chunks].sort((a, b) => added(b) - added(a)).slice(0, Number(values["max-chunks"]));
  const { judges, skipped, byModel } = await runJudges(judgeSpecs(), limited);
  const merged = mergeFindings(byModel);
  const markdown = `${reviewMarkdown(merged, judges, skipped)}${chunks.length > limited.length ? `\n\nOnly the first ${limited.length} of ${chunks.length} parts of the diff were reviewed.` : ""}`;
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  if (values.post && merged.length) await postReview(merged, commentable, markdown);
}

// One review on the pull request. Findings on lines in the diff become line comments; the rest stay in the body.
async function postReview(merged: MergedFinding[], commentable: Map<string, Set<number>>, markdown: string) {
  const { GITHUB_REPOSITORY: repo, PR_NUMBER: number, GITHUB_TOKEN: token, HEAD_SHA: sha } = process.env;
  if (!repo || !number || !token) throw new Error("Posting needs GITHUB_REPOSITORY, PR_NUMBER, and GITHUB_TOKEN.");
  const footer = "\n\n---\n_Multi-model AI review. A second opinion: check it against the code._";
  const comments = merged.filter((entry) => commentable.get(entry.file)?.has(entry.line)).slice(0, 30).map((entry) => ({
    path: entry.file, line: entry.line, side: "RIGHT",
    body: `**${entry.severity}** (${entry.models.join(", ")}): ${entry.problem}\n\nSuggested fix: ${entry.fix}${entry.notes.length > 1 ? `\n\n${entry.notes.map((note) => `- ${note}`).join("\n")}` : ""}${footer}`,
  }));
  const post = (payload: { body: string; comments?: unknown[] }) => fetch(`https://api.github.com/repos/${repo}/pulls/${number}/reviews`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json" },
    body: JSON.stringify({ commit_id: sha, event: "COMMENT", ...payload }),
  });
  let response = await post({ body: `${markdown}${footer}`, comments });
  // GitHub rejects the whole review if one line comment does not fit the diff; the findings still go in the body.
  if (response.status === 422 && comments.length) {
    console.log(`Line comments were rejected (${(await response.text()).slice(0, 200)}); posting the findings in the review body only.`);
    comments.length = 0;
    response = await post({ body: `${markdown}${footer}` });
  }
  if (!response.ok) throw new Error(`Posting the review failed: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
  console.log(`Posted a review with ${comments.length} line comments.`);
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
