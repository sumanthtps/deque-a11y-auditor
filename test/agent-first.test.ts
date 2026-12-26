// The agent-first parts: results.json and its schema, the app context file, the agent's tools and its loop.
// None of these tests opens a browser; test/verify-agent.ts runs a whole session in one.
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MockLanguageModelV3 } from "ai/test";
import { appContextSchema, contextForAgent, contextLines, loadAppContext, neverPress, pageContext, pathPattern, skippedPage } from "../src/app-context.ts";
import { SessionClient, auditRecipe, sessionTools } from "../src/agent-tools.ts";
import { brief, defaultReader, modelAgent, pickControls, scriptedAgent } from "../src/agent.ts";
import { unsafeName } from "../src/interact.ts";
import { createServer } from "../src/mcp-server.ts";
import { buildResults, resultsJsonSchema, resultsSchema, sliceResults, writeResults } from "../src/results.ts";
import { appContextJsonSchema, contextSchemaFile, schemaFile } from "../src/results-schema.ts";
import { asRun, generated, textOf } from "./helpers.ts";
import type { Control } from "../src/agent-session.ts";
import type { Call } from "../src/agent.ts";
import type { GeneratedResult } from "./helpers.ts";

const run = asRun({
  case: "Interviews", target: "https://staging.example.com/work/interviews", screenReader: "voiceover", result: "fail", evidenceMode: "masked", role: "interviewer",
  readerSetup: { os: "macOS 15.2", reader: "voiceover", readerVersion: "10", settings: null },
  startedAt: "2026-12-24T10:00:00.000Z", finishedAt: "2026-12-24T10:05:00.000Z",
  checks: [
    { id: "button-name", result: "fail", step: 1, foundBy: "axe-core", selector: "[\".kebab\"]", checkpoint: "4.1.2.a", element: "button in row Ana", summary: "Button has no name.",
      sourceCode: "<button class=\"kebab\">", rule: { id: "button-name", help: "Buttons must have discernible text", severity: "Critical", helpUrl: "https://dequeuniversity.com/rules/axe/4.10/button-name" } },
    { id: "sr-tab-silent", result: "needs-review", step: 2, foundBy: "VoiceOver at a Tab stop", selector: "[\"#copy\"]", checkpoint: "4.1.2.a", element: "button \"Copy link\"", summary: "Silent.",
      heard: [""], rule: { id: "sr-tab-silent", help: "Said nothing at a Tab stop", severity: "Serious" } },
  ],
  navigation: [
    { number: 1, key: "Scan button-name", screenshot: "shots/1.png", result: "fail" },
    { number: 2, key: "Tab", heard: ["Copy link, button"], screenshot: "shots/2.png", context: { url: "x", focused: true, role: "button", accessibleName: "Copy link" } },
  ],
  errors: [],
  tabHeard: [{ target: "#create", role: "button", name: "Create interview", speech: "Create interview, button" }, { target: "#copy", role: "button", name: "Copy link", speech: "", repeatOf: "#create" }],
  pressHeard: [{ target: "#menu", label: "\"Actions\"", outcome: "pressed", speech: "Actions, expanded", verdict: "announced", rule: "sr-opened-silently" }],
  heard: [{ text: "Interviews, heading level 1", jump: false }, { text: "Create interview, button", jump: true }],
});

test("results.json lists each issue once, with speech, screenshots and reading order, and matches its schema", () => {
  const folder = join(tmpdir(), "a11y-results");
  const results = buildResults([{ run, source: join(folder, "page-1.json") }], { kind: "auto", output: join(folder, "results.json"), site: "https://staging.example.com" });
  resultsSchema.parse(results);
  assert.equal(results.format, "deque-a11y-auditor/results");
  assert.equal(results.summary.result, "fail");
  assert.deepEqual(results.issues.map(({ id }) => id), ["button-name", "sr-tab-silent"]);
  assert.equal(results.issues[0].places[0].screenshot, "shots/1.png", "paths are relative to results.json");
  assert.equal(results.issues[0].places[0].element, "button in row Ana");
  // A copy that was not listened to is left out; a press and a journey step both count.
  assert.deepEqual(results.components.map(({ heardAt, speech }) => [heardAt, speech]), [["tab-stop", "Create interview, button"], ["press", "Actions, expanded"], ["step", "Copy link, button"]]);
  assert.equal(results.readingOrder[0].items[1].jump, true);
  assert.equal(results.run.readerSetup?.reader, "voiceover");
  assert.equal(results.pages[0].evidence, "page-1.json");
  assert.ok(results.needsPerson.some(({ issue }) => issue === "sr-tab-silent"), "a needs-review finding has a guided question");
  assert.match(results.summary.sentence, /1 issues to fix, 1 to check by hand/);
});

test("results.json can be read a section at a time", () => {
  const results = buildResults([{ run, source: join(tmpdir(), "page-1.json") }], { kind: "auto", output: join(tmpdir(), "results.json") });
  const summary = sliceResults(results) as unknown as { summary: { issues: number }; next: string };
  assert.equal(summary.summary.issues, 2);
  const first = sliceResults(results, { section: "issues", limit: 1 }) as unknown as { total: number; shown: number; nextOffset?: number; items: { id: string }[] };
  assert.deepEqual([first.total, first.shown, first.nextOffset, first.items[0].id], [2, 1, 1, "button-name"]);
  const failing = sliceResults(results, { section: "issues", result: "needs-review" }) as unknown as { items: { id: string }[] };
  assert.deepEqual(failing.items.map(({ id }) => id), ["sr-tab-silent"]);
});

test("writeResults saves a file the schema accepts", async () => {
  const folder = await mkdtemp(join(tmpdir(), "a11y-results-"));
  const { path } = await writeResults(join(folder, "results.json"), [{ run, source: join(folder, "page-1.json") }], { kind: "audit" });
  resultsSchema.parse(JSON.parse(await readFile(path, "utf8")));
});

test("the JSON Schemas in docs match the code (npm run results-schema writes them)", async () => {
  assert.deepEqual(JSON.parse(await readFile(schemaFile, "utf8")), JSON.parse(JSON.stringify(resultsJsonSchema())));
  assert.deepEqual(JSON.parse(await readFile(contextSchemaFile, "utf8")), JSON.parse(JSON.stringify(appContextJsonSchema())));
});

test("the example app context is valid, and its pages, skips and words are found", async () => {
  const example = appContextSchema.parse(JSON.parse(await readFile(new URL("../a11y-context.example.json", import.meta.url), "utf8")));
  assert.equal(pageContext("https://staging.example.com/work/interviews/", example)?.name, "Interviews list", "a trailing slash still matches");
  assert.equal(pageContext("/interview/abc-123?x=1", example)?.name, "Candidate join page");
  assert.equal(pageContext("/work/settings", example), null);
  assert.equal(skippedPage("https://staging.example.com/work/settings/billing/plans", example), "/work/settings/billing*");
  assert.equal(skippedPage("/work/interviews", example), null);
  const avoid = new RegExp(neverPress(unsafeName, example), "i");
  assert.ok(avoid.test("End interview") && avoid.test("Archive") && avoid.test("Delete"), "the context's names join the auditor's own");
  assert.ok(!avoid.test("Copy link"));
  const told = contextForAgent("/work/interviews", example)!;
  assert.equal(told.page?.purpose.startsWith("Lists every interview"), true);
  assert.deepEqual(told.flows.map(({ name }) => name), ["Copy an invite link"]);
  const lines = contextLines("/work/interviews", example).join("\n");
  assert.match(lines, /A user must be able to: open the actions menu on a row/);
  assert.match(lines, /Never press: End interview, Delete interview, Archive/);
  assert.match(auditRecipe({ url: "/work/interviews", reader: "voiceover", context: contextLines("/work/interviews", example) }), /This page \(Interviews list\) is for/);
});

test("path patterns take * for any part and escape the rest", () => {
  assert.ok(pathPattern("/a/*/b").test("/a/x/y/b"));
  assert.ok(!pathPattern("/a.b").test("/axb"));
});

test("a context file is read from A11Y_CONTEXT, and a wrong one stops the run with the reason", async () => {
  const folder = await mkdtemp(join(tmpdir(), "a11y-context-"));
  assert.equal(loadAppContext({ cwd: folder, env: {}, fresh: true }), null, "no file, no context");
  await writeFile(join(folder, "app.json"), JSON.stringify({ app: "Shop", skip: { controls: ["Place order"] } }));
  assert.equal(loadAppContext({ cwd: folder, env: { A11Y_CONTEXT: "app.json" }, fresh: true })?.app, "Shop");
  await writeFile(join(folder, "bad.json"), JSON.stringify({ app: "Shop", pages: [{ path: "/" }] }));
  assert.throws(() => loadAppContext({ cwd: folder, env: { A11Y_CONTEXT: "bad.json" }, fresh: true }), /pages\.0\.purpose/);
  assert.throws(() => loadAppContext({ cwd: folder, env: { A11Y_CONTEXT: "missing.json" }, fresh: true }), /does not exist/);
  await writeFile(join(folder, "typo.json"), JSON.stringify({ app: "Shop", skips: {} }));
  assert.throws(() => loadAppContext({ cwd: folder, env: { A11Y_CONTEXT: "typo.json" }, fresh: true }), /does not match/, "a misspelled key is not silently ignored");
});

const control = (ref: string, role: string, states: string[] = [], safe = true): Control => ({ ref, role, name: ref, states, visible: true, safe, inDialog: false });

test("the scripted explorer presses one of each kind of control that opens, switches or toggles", () => {
  const picked = pickControls([
    control("c1", "link"), control("c2", "button", ["collapsed"]), control("c3", "button", ["collapsed"]), control("c4", "tab", ["selected"]),
    control("c5", "checkbox", ["not checked"]), control("c6", "button", [], false), control("c7", "button"), control("c8", "button"), control("c9", "button"),
  ]);
  assert.deepEqual(picked.map(({ ref }) => ref), ["c2", "c4", "c5", "c7", "c8"], "no plain link, one disclosure, never an unsafe one, at most two plain buttons");
});

test("the scripted explorer reads, scans, tabs to the end and checks what a press opens", async () => {
  const calls: string[] = [];
  let tabs = 0;
  const call: Call = async (name, input = {}) => {
    calls.push(`${name}${input.key ? `:${input.key}` : input.ref ? `:${input.ref}` : ""}`);
    if (name === "press_key") return { focused: { ref: `c${(tabs++ % 3) + 1}` }, page: { dialog: null } };
    if (name === "list_controls") return { controls: [control("c1", "button", ["collapsed"])] };
    if (name === "activate_control") return { pressed: { page: { dialog: "Actions" } } };
    return {};
  };
  await scriptedAgent(call, { reader: "virtual", tabStops: 10 });
  assert.deepEqual(calls, ["read_page", "scan_page", "press_key:Tab", "press_key:Tab", "press_key:Tab", "press_key:Tab", "list_controls", "activate_control:c1",
    "press_key:Tab", "press_key:Tab", "press_key:Tab", "press_key:Tab", "scan_page", "press_key:Escape"], "it stops when focus comes back round");
});

test("a model drives the session through the tools, and a refused tool comes back as an answer", async () => {
  let turn = 0;
  const model = new MockLanguageModelV3({
    doGenerate: async (): Promise<GeneratedResult> => {
      turn++;
      if (turn === 1) return { ...generated(""), content: [{ type: "tool-call", toolCallId: "1", toolName: "press_key", input: JSON.stringify({ key: "Tab" }) }], finishReason: { unified: "tool-calls", raw: undefined } };
      if (turn === 2) return { ...generated(""), content: [{ type: "tool-call", toolCallId: "2", toolName: "activate_control", input: JSON.stringify({ ref: "c9" }) }], finishReason: { unified: "tool-calls", raw: undefined } };
      return generated("Covered the header and the menu.");
    },
  });
  const seen: string[] = [];
  const call: Call = async (name) => {
    seen.push(name);
    if (name === "activate_control") throw new Error("It is not pressed because its name sounds like it could change or send data.");
    return { speech: "Create interview, button" };
  };
  const summary = await modelAgent(call, model, { url: "https://example.com/", reader: "virtual", steps: 10 });
  assert.equal(summary, "Covered the header and the menu.");
  assert.deepEqual(seen, ["press_key", "activate_control"]);
  const prompt = JSON.stringify(model.doGenerateCalls[2].prompt);
  assert.match(prompt, /not pressed because its name sounds like/, "the refusal reached the model");
  assert.ok(!Object.keys(model.doGenerateCalls[0].tools ?? []).includes("start_session"), "the model cannot open another page");
});

test("answers to a model are kept short, and the default reader follows the computer", () => {
  assert.ok(brief({ text: "x".repeat(10_000) }).length <= 3000);
  assert.deepEqual([defaultReader("darwin"), defaultReader("win32"), defaultReader("linux")], ["voiceover", "nvda", "virtual"]);
});

test("a session command without an open session fails at once", async () => {
  await assert.rejects(new SessionClient().send("key", { key: "Tab" }), /No session is open/);
});

test("every session tool has a description and the input the model sees", () => {
  for (const [name, entry] of Object.entries(sessionTools)) {
    assert.ok(entry.description.length > 40, name);
    assert.ok(entry.command, name);
  }
  assert.deepEqual(Object.keys(sessionTools.press_key.input), ["key"]);
});

async function connected() {
  const folder = await mkdtemp(join(tmpdir(), "a11y-mcp-agent-"));
  const server = createServer({ root: join(folder, "runs"), workspace: folder, timeoutMs: 60_000, allowLocal: false });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return { client, folder, close: async () => { await client.close(); await server.close(); } };
}

test("over MCP, start_session keeps the same limits as the other runs", async () => {
  const { client, close } = await connected();
  try {
    const local = await client.callTool({ name: "start_session", arguments: { url: "http://127.0.0.1:8080/", reader: "virtual" } });
    assert.equal(local.isError, true);
    assert.match(textOf(local), /local or private address/);
    if (process.platform !== "darwin") {
      const voiceOver = await client.callTool({ name: "start_session", arguments: { url: "https://example.com/", reader: "voiceover" } });
      assert.match(textOf(voiceOver), /VoiceOver needs macOS/);
    }
    const noSession = await client.callTool({ name: "press_key", arguments: { key: "Tab" } });
    assert.match(textOf(noSession), /No session is open/);
    const bad = await client.callTool({ name: "press_key", arguments: { key: "Delete" } });
    assert.equal(bad.isError, true, "keys outside the list are refused by the schema");
  } finally {
    await close();
  }
});

test("over MCP, get_results reads results.json by section and get_app_context reads the context file", async () => {
  const { client, folder, close } = await connected();
  try {
    await writeResults(join(folder, "run", "results.json"), [{ run, source: join(folder, "run", "page-1.json") }], { kind: "auto" });
    const summary = JSON.parse(textOf(await client.callTool({ name: "get_results", arguments: { results: join(folder, "run") } })));
    assert.equal(summary.summary.issues, 2);
    const issues = JSON.parse(textOf(await client.callTool({ name: "get_results", arguments: { results: join(folder, "run", "results.json"), section: "components", limit: 1 } })));
    assert.deepEqual([issues.total, issues.items[0].speech], [3, "Create interview, button"]);
    const outside = await client.callTool({ name: "get_results", arguments: { results: "/etc/hosts" } });
    assert.equal(outside.isError, true);
    assert.match(textOf(outside), /is outside|was not found/, "a path outside the results and project folders is refused");

    const none = JSON.parse(textOf(await client.callTool({ name: "get_app_context", arguments: {} })));
    assert.equal(none.found, false);
    await writeFile(join(folder, "a11y-context.json"), await readFile(new URL("../a11y-context.example.json", import.meta.url), "utf8"));
    const page = JSON.parse(textOf(await client.callTool({ name: "get_app_context", arguments: { url: "/work/dashboard" } })));
    assert.equal(page.page.name, "Dashboard");
    const { prompts } = await client.listPrompts();
    assert.deepEqual(prompts.map(({ name }) => name), ["audit_with_screen_reader"]);
    const prompt = await client.getPrompt({ name: "audit_with_screen_reader", arguments: { url: "/work/dashboard", reader: "virtual" } });
    assert.match(JSON.stringify(prompt.messages), /The interviewer's start page/);
  } finally {
    await close();
  }
});
