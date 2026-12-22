import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MockLanguageModelV3 } from "ai/test";
import { type AiChoice, type CliModel, badAnswer, cliTools, extractJson, generateJson, mapLimit, resolveAi, windowsCommand } from "../src/ai-models.ts";
import { judgeSpeechBatch } from "../src/ai-recipes.ts";
import { judgeWithAi } from "../src/aria-at.ts";
import { z } from "zod";
import { generated } from "./helpers.ts";
import type { AccuracyRow } from "../src/aria-at.ts";

// Fixtures hold only the fields a test reads.
type CliRequest = Parameters<typeof cliTools.codex.build>[0];
const request = (value: Partial<CliRequest>) => value as CliRequest;
const reasonOf = (choice: AiChoice) => choice.reason ?? "";
const labelOf = (choice: AiChoice) => choice.label ?? "";
const cliOf = (choice: AiChoice) => choice.model as CliModel;

const exists = async () => true;

test("each provider needs its own key, and the AI checks stay off until a provider is chosen", async () => {
  assert.match(reasonOf(await resolveAi({}, { exists })), /No AI provider/);
  assert.match(reasonOf(await resolveAi({ A11Y_AI_PROVIDER: "gemini" }, { exists })), /GEMINI_API_KEY or GOOGLE_API_KEY/);
  const groq = await resolveAi({ A11Y_AI_PROVIDER: "groq", GROQ_API_KEY: "k" }, { exists });
  assert.equal(groq.label, "Groq llama-3.3-70b-versatile");
  assert.equal((groq.model as { modelId: string }).modelId, "llama-3.3-70b-versatile");
  assert.match(reasonOf(await resolveAi({ A11Y_AI_PROVIDER: "github" }, { exists })), /Unknown AI provider/, "GitHub Models was retired in July 2026");
  assert.equal((await resolveAi({ A11Y_AI_PROVIDER: "gemini", GEMINI_API_KEY: "k", A11Y_AI_MODEL: "gemini-2.0-flash" }, { exists })).label, "Google Gemini gemini-2.0-flash");
  assert.ok((await resolveAi({ A11Y_AI_PROVIDER: "ollama" }, { exists })).model, "Ollama needs no key");
  assert.equal((await resolveAi({ A11Y_JUDGE_MODEL: "openai/gpt-5", AI_GATEWAY_API_KEY: "k" }, { exists })).model, "openai/gpt-5", "Older gateway setups still work");
  assert.match(reasonOf(await resolveAi({ A11Y_AI_PROVIDER: "nope" }, { exists })), /Unknown AI provider/);
  assert.match(reasonOf(await resolveAi({ A11Y_AI_PROVIDER: "cli:claude" }, { exists: async () => false })), /not installed/);
  const cli = await resolveAi({ A11Y_AI_PROVIDER: "cli:codex", A11Y_AI_MODEL: "o4-mini" }, { exists });
  assert.equal(cliOf(cli).command, "codex");
  assert.deepEqual(cliTools.codex.build(request({ model: "o4-mini", prompt: "p", images: [] })).args, ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "-m", "o4-mini", "--", "-"]);
  assert.deepEqual(cliTools.codex.build(request({ model: "", prompt: "p", images: ["/a/1.png", "/a/2.png"] })).args, ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "-i", "/a/1.png,/a/2.png", "--", "-"], "Codex takes screenshots with -i, read-only");
  assert.ok(cliTools.claude.build(request({ prompt: "p", images: [] })).args.join(" ").includes("Bash,Edit,Write"), "Claude Code may not run commands or edit files");
  assert.ok(cliTools.claude.build(request({ prompt: "p", images: ["/a/1.png"], folder: "/a" })).args.includes("Read"), "Claude Code reads screenshots with its Read tool");
  assert.match(cliTools.gemini.build(request({ prompt: "p", images: ["/a/1.png"] })).input, /@\/a\/1\.png/);
  assert.equal(cli.concurrency, 2);
  assert.equal((await resolveAi({ A11Y_AI_PROVIDER: "gemini", GEMINI_API_KEY: "k", A11Y_AI_CONCURRENCY: "6" }, { exists })).concurrency, 1, "Rate-limited free tiers run one call at a time");
  assert.equal((await resolveAi({ A11Y_AI_PROVIDER: "cli:claude", A11Y_AI_CONCURRENCY: "4" }, { exists })).concurrency, 4);
});

test("a JSON answer is found inside prose or a code block", () => {
  assert.deepEqual(extractJson('Sure!\n```json\n{"a": "x}", "b": {"c": 1}}\n```\nDone.'), { a: "x}", b: { c: 1 } });
  assert.throws(() => extractJson("no json here"), /no JSON/);
  assert.deepEqual(extractJson('I used {braces} in prose. {"ok": true}'), { ok: true }, "a stray brace before the answer is skipped");
  assert.ok(badAnswer(new SyntaxError("x")) && !badAnswer(Object.assign(new Error("Unauthorized"), { statusCode: 401 })), "only bad JSON is retried");
  assert.deepEqual(windowsCommand("codex", ["exec", "-"], "win32"), { command: "codex.cmd", args: ["exec", "-"], shell: true });
  assert.deepEqual(windowsCommand("codex", ["exec"], "linux").shell, false);
  assert.throws(() => windowsCommand("ollama", ["run", "a & del x"], "win32"), /shell characters/);
});

test("a command line tool reads the prompt on standard input, and its answer is validated", async () => {
  const folder = await mkdtemp(join(tmpdir(), "ai-cli-"));
  const tool = join(folder, "fake-ai");
  await writeFile(tool, `#!/usr/bin/env node
if (process.argv.includes("--version")) { console.log("1.0"); process.exit(0); }
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const asked = input.includes("JSON Schema") && input.includes("tick box");
  console.log("Here is the answer:\\n" + JSON.stringify({ results: [{ item: 0, verdicts: [{ index: 0, holds: asked, reason: "Said tick box." }] }] }));
});
`);
  await chmod(tool, 0o755);
  try {
    const ai = await resolveAi({ A11Y_AI_PROVIDER: "cli:claude", A11Y_AI_CLI: tool });
    assert.equal(ai.label, "Claude Code CLI");
    const [verdicts] = await judgeSpeechBatch({ model: ai.model, screenReader: "voiceover", items: [{ speech: ["Lettuce, tick box"], assertions: ["Role 'checkbox' is conveyed"] }] });
    assert.deepEqual(verdicts, [{ conveyed: true, reason: "Said tick box." }]);
    await assert.rejects(generateJson({ model: ai.model, system: "s", prompt: "p", schema: z.strictObject({ other: z.string() }) }), /other|Invalid|expected/i);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a batch answer is matched to its items in order, and a missing item gets no verdict", async () => {
  const model = new MockLanguageModelV3({
    doGenerate: async () => generated(JSON.stringify({ results: [{ item: 1, verdicts: [{ index: 0, holds: false, reason: "No name." }] }] }), 1),
  });
  const results = await judgeSpeechBatch({ model, screenReader: "nvda", items: [{ speech: ["a"], assertions: ["x"] }, { speech: ["b"], assertions: ["y"] }] });
  assert.deepEqual(results.map((list) => list.map(({ conveyed }) => conveyed)), [[null], [false]]);
});

test("the accuracy run fills in AI verdicts per assertion, and leaves rows without speech alone", async () => {
  const model = new MockLanguageModelV3({
    doGenerate: async () => generated(JSON.stringify({ results: [{ item: 0, verdicts: [{ index: 0, holds: true, reason: "ok" }, { index: 1, holds: false, reason: "missing" }] }] }), 1),
  });
  const rows = [
    { captured: ["Lettuce, check box"], assertions: [{ text: "a", scored: true, fromAi: null }, { text: "b", scored: true, fromAi: null }] },
    { captured: [], assertions: [{ text: "c", scored: true, fromAi: null }] },
  ];
  assert.equal(await judgeWithAi(rows as unknown as AccuracyRow[], { model, label: "Mock", minIntervalMs: 0, concurrency: 1 }, "nvda"), 0);
  assert.deepEqual(rows.flatMap((row) => row.assertions.map(({ fromAi }) => fromAi)), [true, false, null]);
});

test("auto picks the first installed CLI, then a running Ollama, and says what to do when there is none", async () => {
  const only = (name: string) => async (command: string) => command === name;
  assert.equal(cliOf(await resolveAi({ A11Y_AI_PROVIDER: "auto" }, { exists: only("codex"), reachable: async () => true })).tool, "codex");
  assert.equal(cliOf(await resolveAi({ A11Y_AI_PROVIDER: "auto" }, { exists: only("claude") })).tool, "claude");
  assert.match(labelOf(await resolveAi({ A11Y_AI_PROVIDER: "auto" }, { exists: async () => false, reachable: async () => true })), /^Ollama/);
  assert.match(reasonOf(await resolveAi({}, { exists: async () => false, reachable: async () => false, autoByDefault: true })), /No AI tool was found/);
});

test("answers are cached by their input, and a malformed answer gets one more try", async () => {
  const folder = await mkdtemp(join(tmpdir(), "ai-cache-"));
  let calls = 0;
  const model = new MockLanguageModelV3({
    doGenerate: async () => {
      calls++;
      return generated(calls === 1 ? "not json" : JSON.stringify({ ok: true }), 1);
    },
  });
  try {
    const ask = () => generateJson({ model, system: "s", prompt: "same", schema: z.strictObject({ ok: z.boolean() }), cache: folder });
    assert.deepEqual(await ask(), { ok: true });
    assert.equal(calls, 2, "one retry after the malformed answer");
    assert.deepEqual(await ask(), { ok: true });
    assert.equal(calls, 2, "the second request came from the cache");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("mapLimit keeps the order and never runs more than the limit at once", async () => {
  let running = 0;
  let most = 0;
  const results = await mapLimit([5, 1, 3, 2], 2, async (value) => {
    most = Math.max(most, ++running);
    await new Promise((done) => setTimeout(done, value));
    running--;
    return value * 10;
  });
  assert.deepEqual(results, [50, 10, 30, 20]);
  assert.equal(most, 2);
});

test("each checkpoint the AI reviews has a rubric, and lettered checkpoints fall back to the first", async () => {
  const { rubricFor } = await import("../src/ai-recipes.ts");
  assert.ok(rubricFor("4.1.2.a").length >= 3);
  assert.deepEqual(rubricFor("1.1.1.c"), rubricFor("1.1.1.a"));
  assert.deepEqual(rubricFor("9.9.9"), []);
});
