// End-to-end check of the agent-first parts, the way an assistant uses them: start the MCP server over stdio,
// run a live session on the practice pages, and let the scripted explorer drive it through the MCP tools
// (read, scan, Tab, press, listen, screenshot, note), then read the results back with get_results. It also
// checks the limits: a control named Delete or Submit is refused, a request that changes data is blocked, and
// a page the app context skips is not opened. Then npm run agent runs the same loop from the command line.
// With --native the sessions use this computer's screen reader (VoiceOver or NVDA); otherwise the virtual one.
// The transcripts are saved in results/agent-demo/.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { serveFolder } from "../src/aria-at.ts";
import { scriptedAgent } from "../src/agent.ts";
import { resultsSchema } from "../src/results.ts";
import { textOf } from "./helpers.ts";
import type { Control } from "../src/agent-session.ts";
import type { Call } from "../src/agent.ts";
import type { Results } from "../src/results.ts";

const native = process.argv.includes("--native") && ["darwin", "win32"].includes(process.platform);
const reader = native ? (process.platform === "darwin" ? "voiceover" : "nvda") : "virtual";
const demo = join(process.cwd(), "results", "agent-demo");
await rm(demo, { recursive: true, force: true });
await mkdir(demo, { recursive: true });
const workspace = await mkdtemp(join(process.cwd(), ".agent-test-"));
await cp(new URL("../a11y-context.example.json", import.meta.url), join(workspace, "a11y-context.json"));
// The practice pages stand in for the app: the context names one of them and says to skip another.
const context = JSON.parse(await readFile(join(workspace, "a11y-context.json"), "utf8"));
context.pages.unshift({ path: "/heard.html", name: "Practice controls", purpose: "A page of buttons, a toggle, a disclosure and a copy button.", tasks: ["open Show more", "copy the link"], expect: ["Show more says expanded after the press"] });
context.skip.pages.push("/keyboard.html");
await writeFile(join(workspace, "a11y-context.json"), JSON.stringify(context, null, 2));

const server = await serveFolder(fileURLToPath(new URL("../fixtures/", import.meta.url)));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL("../src/cli.ts", import.meta.url)), "mcp"],
  env: { ...process.env, A11Y_MCP_WORKSPACE: workspace, A11Y_MCP_ALLOW_LOCAL: "1", A11Y_CONTEXT: join(workspace, "a11y-context.json") },
  stderr: "inherit",
});
const client = new Client({ name: "verify-agent", version: "1.0.0" });
const transcript: { tool: string; input: Record<string, unknown>; output: unknown }[] = [];
const raw = async (name: string, input: Record<string, unknown> = {}) => {
  const result = await client.callTool({ name, arguments: input }, undefined, { timeout: 900_000 });
  const body = textOf(result);
  const output = body.startsWith("{") ? JSON.parse(body) : body;
  transcript.push({ tool: name, input, output: result.isError ? { error: body } : output });
  return { result, body, output };
};
const call: Call = async (name, input = {}) => {
  const { result, body, output } = await raw(name, input);
  assert.notEqual(result.isError, true, `${name} failed: ${body}`);
  return output;
};

try {
  await client.connect(transport);
  const page = new URL("heard.html", server.url).href;

  // 1. A whole session on the practice controls, driven through MCP by the scripted explorer.
  const started = await call("start_session", { url: page, reader }) as { reader: string; controls: number; appContext: { app: string; page?: { name: string } } };
  assert.equal(started.reader, reader);
  assert.ok(started.controls >= 6, `the page's controls are listed: ${started.controls}`);
  assert.equal(started.appContext.page?.name, "Practice controls", "the session hands the agent the page's entry from the app context");
  const busy = await raw("audit_page", { url: page });
  assert.match(busy.body, /live agent session is open/, "no other run starts while the session holds the screen reader");
  const { controls } = await call("list_controls", { filter: "Submit" }) as { controls: Control[] };
  assert.equal(controls[0]?.safe, false, "a control named Submit is marked unsafe");
  const refused = await call("activate_control", { ref: controls[0].ref }) as { refused?: boolean; reason?: string };
  assert.equal(refused.refused, true, "and it is never pressed");
  const shot = await client.callTool({ name: "screenshot", arguments: {} });
  assert.ok((shot.content as { type: string }[]).some(({ type }) => type === "image"), "a screenshot comes back as an image the agent can see");
  await scriptedAgent(call, { reader, tabStops: 12, presses: 5 });
  await call("note_finding", { summary: "The copy button's confirmation is shown but may not be read; a person should listen.", result: "needs-review" });
  const ended = await call("end_session", { summary: "Read, scanned, listened at each Tab stop and pressed one of each kind of control." }) as { results: string; folder: string };
  const results = resultsSchema.parse(JSON.parse(await readFile(ended.results, "utf8"))) as Results;
  assert.equal(results.run.kind, "agent-session");
  assert.equal(results.run.appContext?.app, "HackerRank for Work");
  assert.ok(results.components.length >= 5, `speech is kept for each control the agent reached: ${results.components.length}`);
  assert.ok(results.components.some(({ speech }) => speech), "the reader said something at those controls");
  assert.ok(results.steps.length >= 10);
  assert.ok(results.issues.some(({ foundBy }) => foundBy.includes("Agent")), "the agent's note is an issue");
  assert.ok(results.issues.filter(({ foundBy }) => foundBy.includes("Agent")).every(({ result }) => result !== "fail"), "and never a failure");
  assert.ok(results.issues.some(({ foundBy }) => foundBy.includes("axe-core") || foundBy.includes("Page scan")), "the scripted scan ran inside the session");
  if (native) {
    const heard = results.issues.filter(({ id }) => id.startsWith("sr-")).map(({ id }) => id);
    console.log(`${reader} speech findings: ${JSON.stringify(heard)}`);
    assert.ok(heard.length >= 1, "the real reader's speech was checked at agent steps");
  }
  const read = await raw("get_results", { results: ended.folder, section: "components", limit: 5 });
  assert.equal((read.output as { total: number }).total, results.components.length);
  await writeFile(join(demo, `mcp-session-${reader}.json`), JSON.stringify({ reader, page, transcript }, null, 2));
  // The transcript in the log too, one line a step, so a CI run shows what the agent did and heard.
  for (const { tool, input, output } of transcript) {
    const answer = (output ?? {}) as { speech?: string; pressed?: { speech?: string; checks?: { rule: string }[] }; checks?: { rule: string }[]; refused?: boolean; reason?: string; error?: string; items?: number; fail?: number; needsReview?: number };
    const speech = answer.speech ?? answer.pressed?.speech;
    const checks = [...answer.checks ?? [], ...answer.pressed?.checks ?? []].map(({ rule }) => rule);
    const extra = answer.refused ? ` REFUSED: ${answer.reason}` : answer.error ? ` ERROR: ${answer.error.slice(0, 120)}` : tool === "read_page" ? ` read ${answer.items} items` : tool === "scan_page" ? ` ${answer.fail} fail, ${answer.needsReview} to check` : "";
    console.log(`AGENT ${tool}${Object.keys(input).length ? ` ${JSON.stringify(input)}` : ""}${speech !== undefined ? ` -> "${speech.slice(0, 140)}"` : ""}${checks.length ? ` [${checks.join(", ")}]` : ""}${extra}`);
  }
  await cp(ended.folder, join(demo, `mcp-session-${reader}`), { recursive: true });
  console.log(`MCP session: ${results.summary.sentence}`);

  // 2. The limits: a request that changes data is blocked, and Delete is refused.
  transcript.length = 0;
  await call("start_session", { url: new URL("interact.html", server.url).href, reader: "browser-only" });
  const listed = await call("list_controls", {}) as { controls: Control[] };
  const danger = listed.controls.find(({ name }) => name === "Delete account")!;
  assert.equal(danger.safe, false);
  assert.equal((await call("activate_control", { ref: danger.ref }) as { refused?: boolean }).refused, true);
  const ping = listed.controls.find(({ name }) => name === "Refresh list")!;
  await call("activate_control", { ref: ping.ref });
  const limits = await call("end_session", {}) as { results: string };
  const notes = (JSON.parse(await readFile(limits.results, "utf8")) as Results).notes.join(" ");
  assert.match(notes, /requests that could change data.*were blocked/, "the POST from Refresh list was blocked");

  // 3. A page the app context says to skip is not opened.
  const skipped = await raw("start_session", { url: new URL("keyboard.html", server.url).href, reader: "browser-only" });
  assert.equal(skipped.result.isError, true);
  assert.match(skipped.body, /app context says to skip/);
} finally {
  await client.close().catch(() => {});
}

// 4. npm run agent: the same loop from the command line, with its transcript.
// Run without blocking: the practice pages are served from this process, so it must keep answering.
const cli = await new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../src/agent.ts", import.meta.url)), new URL("heard.html", server.url).href, "--policy", "scripted", "--reader", reader, "--output", join(demo, `cli-${reader}`)], {
    env: { ...process.env, A11Y_CONTEXT: join(workspace, "a11y-context.json") },
  });
  let [stdout, stderr] = ["", ""];
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const timer = setTimeout(() => child.kill(), 900_000);
  child.on("error", (error) => { clearTimeout(timer); done({ status: null, stdout, stderr: `${stderr}\n${error.message}` }); });
  child.on("close", (status) => { clearTimeout(timer); done({ status, stdout, stderr }); });
});
console.log(cli.stdout.split("\n").slice(-8).join("\n"));
assert.ok([0, 1].includes(cli.status ?? 2), `npm run agent finished: ${cli.stderr}`);
const transcriptFile = JSON.parse(await readFile(join(demo, `cli-${reader}`, "transcript.json"), "utf8"));
assert.ok(transcriptFile.steps.length >= 10);
resultsSchema.parse(JSON.parse(await readFile(join(demo, `cli-${reader}`, "results.json"), "utf8")));

await server.close();
await rm(workspace, { recursive: true, force: true });
console.log(`Agent checks passed with ${reader}. Transcripts are in ${demo}.`);
