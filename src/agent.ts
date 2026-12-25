#!/usr/bin/env node
// npm run agent -- /page: an agent runs the audit itself. It opens a live session (agent-session.ts) with
// VoiceOver, NVDA or the virtual reader, and decides what to press and listen to next, through the same tools
// the MCP server offers an assistant (agent-tools.ts).
//
// Who decides:
//   --policy ai (the default when a model is set): a model through the AI SDK, with A11Y_AI_PROVIDER and
//     A11Y_AI_MODEL as for the other AI checks. Ollama with qwen2.5:7b is free and runs on this computer.
//   --policy claude: Claude Code (the claude command), given this auditor as an MCP server and nothing else.
//   --policy scripted: no model; a fixed explorer that listens at every Tab stop, presses one of each kind of
//     control, and checks what opens. It is what the CI uses, so the tools are tested on every change.
// Verdicts come from the scripted checks in every case; a model's own notes are advisory.
import "./env.ts";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { generateText, stepCountIs, tool } from "ai";
import { z } from "zod";
import { resolveAi } from "./ai-models.ts";
import { contextLines, loadAppContext } from "./app-context.ts";
import { scriptPath } from "./cli.ts";
import { messageOf, targetUrl, writeJson } from "./files.ts";
import { SessionClient, auditRecipe, readerKinds, sessionTools } from "./agent-tools.ts";
import type { LanguageModel } from "ai";
import type { Control, StepResult } from "./agent-session.ts";
import type { ReaderKind, SessionToolName } from "./agent-tools.ts";

// One line of the transcript: what the agent asked for, and a short form of the answer.
export interface TranscriptLine {
  at: string;
  tool: string;
  input: Record<string, unknown>;
  output: unknown;
}

export type Call = (name: SessionToolName, input?: Record<string, unknown>) => Promise<unknown>;

export function defaultReader(platform: NodeJS.Platform = process.platform): ReaderKind {
  return platform === "darwin" ? "voiceover" : platform === "win32" ? "nvda" : "virtual";
}

// Answers kept short, so a small model's context holds a whole session.
export function brief(value: unknown, size = 3000) {
  const json = JSON.stringify(value);
  return json.length > size ? `${json.slice(0, size - 20)}…(cut)"` : json;
}

const interesting = new Set(["button", "tab", "checkbox", "switch", "menuitem", "combobox", "link", "radio"]);

// The kinds of control worth pressing once each: those that open, switch or toggle something.
export function pickControls(controls: Control[], most = 8) {
  const chosen: Control[] = [];
  const kinds = new Set<string>();
  for (const control of controls) {
    if (!control.safe || !control.visible || control.states.includes("disabled")) continue;
    const opens = control.states.some((state) => ["collapsed", "expanded", "has popup", "pressed", "not pressed", "checked", "not checked"].includes(state));
    const kind = `${control.role}|${opens ? control.states.filter((state) => state !== "disabled").sort().join(",") : ""}`;
    if (!interesting.has(control.role) || (control.role === "link" && !opens)) continue;
    // Plain buttons all look alike from here, so two are pressed; any other kind once.
    const plain = control.role === "button" && !opens;
    if (plain ? chosen.filter((item) => item.role === "button" && !item.states.length).length >= 2 : kinds.has(kind)) continue;
    kinds.add(kind);
    chosen.push(control);
    if (chosen.length >= most) break;
  }
  return chosen;
}

// The fixed explorer. It takes the same tools as a model, so a run shows what each tool does.
export async function scriptedAgent(call: Call, { reader, tabStops = 25, presses = 8 }: { reader: ReaderKind; tabStops?: number; presses?: number }) {
  if (reader !== "browser-only") await call("read_page", { items: 80 });
  await call("scan_page");
  const seen = new Set<string>();
  for (let stop = 0; stop < tabStops; stop++) {
    const step = await call("press_key", { key: "Tab" }) as StepResult;
    const ref = step.focused?.ref;
    if (!ref || seen.has(ref)) break;
    seen.add(ref);
  }
  const { controls } = await call("list_controls", { limit: 200 }) as { controls: Control[] };
  for (const control of pickControls(controls, presses)) {
    const answer = await call("activate_control", { ref: control.ref }) as { pressed?: StepResult; refused?: boolean };
    if (answer.refused || !answer.pressed) continue;
    // A menu, dialog or panel that opened is listened to and scanned while it is open, then closed with Escape.
    if (answer.pressed.page.dialog || control.states.includes("collapsed") || control.states.includes("has popup")) {
      for (let stop = 0; stop < 4; stop++) await call("press_key", { key: "Tab" });
      await call("scan_page");
      await call("press_key", { key: "Escape" });
    }
  }
  return `Scripted explorer: read the page, scanned it, listened at ${seen.size} Tab stops, and pressed ${pickControls(controls, presses).length} kinds of control.`;
}

// A model chooses the steps. Start and end stay with this program, so the model cannot open another site.
export async function modelAgent(call: Call, model: LanguageModel, { url, reader, steps }: { url: string; reader: ReaderKind; steps: number }) {
  const tools = Object.fromEntries(Object.entries(sessionTools)
    .filter(([name]) => name !== "start_session" && name !== "end_session")
    .map(([name, entry]) => [name, tool({
      description: entry.description,
      inputSchema: z.object(entry.input),
      execute: async (input: Record<string, unknown>) => {
        try {
          const value = await call(name as SessionToolName, input);
          return brief(name === "screenshot" ? { file: (value as { file: string }).file } : value);
        } catch (error) {
          return brief({ error: messageOf(error) });
        }
      },
    })]));
  const { text } = await generateText({
    model,
    system: `${auditRecipe({ url, reader, steps, context: contextLines(url) })}\nThe session is already started, and this program ends it when you are done. When you have finished, answer with a short summary of what you covered and what a person should check.`,
    prompt: `The session is open on ${url} with ${reader}. Begin.`,
    tools,
    stopWhen: stepCountIs(steps),
  });
  return text;
}

// Claude Code drives the auditor's own MCP server, and may use nothing else.
export function claudeAgent({ url, reader, steps, cwd }: { url: string; reader: ReaderKind; steps: number; cwd: string }) {
  const config = JSON.stringify({ mcpServers: { auditor: { command: process.execPath, args: [scriptPath("mcp-server")], env: { A11Y_MCP_WORKSPACE: cwd } } } });
  const prompt = `${auditRecipe({ url, reader, steps, context: contextLines(url) })}\nAt the end, print the folder end_session returned on its own line.`;
  return new Promise<string>((done, fail) => {
    const child = spawn(process.env.A11Y_AI_CLI || "claude", ["-p", "--output-format", "text", "--mcp-config", config, "--strict-mcp-config", "--allowedTools", "mcp__auditor", "--disallowedTools", "Bash,Edit,Write,MultiEdit,NotebookEdit,Read,Glob,Grep,WebFetch,WebSearch,Task"], { cwd, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk; process.stdout.write(chunk); });
    child.on("error", fail);
    child.on("close", (code) => (code === 0 ? done(out) : fail(new Error(`Claude Code ended with code ${code}.`))));
    child.stdin.end(prompt);
  });
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    url: { type: "string" }, reader: { type: "string" }, policy: { type: "string" }, steps: { type: "string", default: "120" },
    output: { type: "string" }, role: { type: "string" }, ready: { type: "string" }, "masked-evidence": { type: "boolean" },
  } });
  const url = targetUrl(values.url ?? positionals[0] ?? process.env.A11Y_PAGE ?? process.env.BASE_URL ?? "");
  if (!url) throw new Error("Give a page: npm run agent -- /page (with BASE_URL in .env) or --url https://…");
  // A context file with a mistake stops here, before a browser or screen reader starts.
  const context = loadAppContext();
  if (context) console.log(`App context: ${context.app}, from ${process.env.A11Y_CONTEXT || "a11y-context.json"}.`);
  const reader = (values.reader ?? process.env.A11Y_AGENT_READER ?? defaultReader()) as ReaderKind;
  if (!readerKinds.includes(reader)) throw new Error(`--reader must be ${readerKinds.join(", ")}.`);
  const steps = Number(values.steps);
  if (!Number.isInteger(steps) || steps < 5 || steps > 500) throw new Error("--steps must be 5–500.");
  const folder = resolve(values.output ?? join("results", "agent", new Date().toISOString().replace(/[:.]/g, "-")));
  let policy = values.policy ?? process.env.A11Y_AGENT_POLICY ?? "";
  const ai = policy === "scripted" || policy === "claude" ? null : await resolveAi(process.env);
  // A command line tool answers one prompt; the AI SDK models can call the session tools themselves.
  const usable = ai?.model && !(typeof ai.model === "object" && "kind" in ai.model) ? ai : null;
  if (!policy) policy = usable ? "ai" : "scripted";
  if (policy === "ai" && !usable) {
    throw new Error(`--policy ai needs a model with tool calls through the AI SDK: set A11Y_AI_PROVIDER=ollama (free, on this computer), gemini, groq or gateway. ${ai?.reason ?? ""}`.trim());
  }
  if (!["ai", "claude", "scripted"].includes(policy)) throw new Error("--policy must be ai, claude or scripted.");

  if (policy === "claude") {
    console.log(`Claude Code is auditing ${url.href} with ${reader} through the auditor's MCP tools.`);
    await claudeAgent({ url: url.href, reader, steps, cwd: process.cwd() });
    return;
  }

  const transcript: TranscriptLine[] = [];
  const client = new SessionClient({ cwd: process.cwd(), idleMs: 30 * 60_000 });
  const call: Call = async (name, input = {}) => {
    const entry = sessionTools[name];
    const args = "args" in entry && entry.args ? entry.args(input) : input;
    const output = await client.send(entry.command, args);
    transcript.push({ at: new Date().toISOString(), tool: name, input, output: name === "screenshot" ? { file: (output as { file: string }).file } : output });
    const said = (output as { speech?: string; pressed?: { speech?: string } }).speech ?? (output as { pressed?: { speech?: string } }).pressed?.speech;
    console.log(`${name}${Object.keys(input).length ? ` ${JSON.stringify(input)}` : ""}${said ? `: "${said.slice(0, 120)}"` : ""}`);
    return output;
  };
  console.log(`An agent (${policy === "ai" ? usable!.label : "scripted explorer"}) is auditing ${url.href} with ${reader}. Keep the browser window in front while the screen reader speaks.`);
  await call("start_session", { url: url.href, reader, folder, role: values.role ?? null, ready: values.ready ?? null, maskedEvidence: Boolean(values["masked-evidence"]), maxSteps: steps + 20 });
  let summary = "";
  try {
    summary = policy === "ai"
      ? await modelAgent(call, usable!.model as LanguageModel, { url: url.href, reader, steps })
      : await scriptedAgent(call, { reader });
  } catch (error) {
    summary = `The agent stopped: ${messageOf(error)}`;
    console.error(summary);
  }
  const ended = await call("end_session", { summary: summary.slice(0, 1200) }) as { results: string; report: string; summary: { sentence: string; result: string } };
  await writeJson(join(folder, "transcript.json"), { policy, model: policy === "ai" ? usable!.label : null, url: url.href, reader, summary, steps: transcript });
  console.log(ended.summary.sentence);
  console.log(`Transcript: ${join(folder, "transcript.json")}`);
  console.log(`Results: ${ended.results}`);
  console.log(ended.report);
  process.exitCode = ended.summary.result === "blocked" ? 2 : ended.summary.result === "fail" ? 1 : 0;
}

if (import.meta.main) main().catch((error) => { console.error(messageOf(error)); process.exitCode = 2; });
