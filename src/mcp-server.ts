#!/usr/bin/env node
// MCP server: lets an AI assistant (Claude Code, Claude Desktop, Cursor, Codex and others) run the auditor.
// Every audit runs in its own child process with the same scripts as the command line, so results match.
// The verdicts still come from the scripted checks; the assistant only starts runs and reads results.
import "./env.ts";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { messageOf, targetUrl } from "./files.ts";
import { sentence, writeComparison } from "./compare.ts";
import { guidedQuestion, guidedSummary } from "./guided.ts";
import { checkpointForAxeRule, speechCheckpoints, speechRules } from "./speech-rules.ts";
import { scriptPath, version } from "./cli.ts";
import { SessionClient, auditRecipe, readerKinds, sessionTools } from "./agent-tools.ts";
import { sections, sliceResults } from "./results.ts";
import { contextFile, contextForAgent, contextLines, loadAppContext } from "./app-context.ts";
import type { Results, Section } from "./results.ts";
import type { ChildProcess } from "node:child_process";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { CallToolResult, ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import type { Check, Run } from "./types.ts";

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;

// What a run's child process left: its exit code and the end of its output.
export interface RunResult {
  code: number;
  output: string;
}

export interface RunOptions {
  timeoutMs: number;
  cwd?: string;
  spawnFn?: typeof spawn;
  signal?: AbortSignal | null;
  graceMs?: number;
  onTick?: ((seconds: number) => unknown) | null;
  tickMs?: number;
  platform?: NodeJS.Platform;
}

const findingResults = new Set(["fail", "needs-review", "advisory", "inconclusive", "blocked"]);
const readersHere: Partial<Record<NodeJS.Platform, string[]>> = { darwin: ["voiceover"], win32: ["nvda"] };

// The working folder is where case files are read from. A server started from the root or the home folder,
// as some assistants do, gets no working folder unless A11Y_MCP_WORKSPACE names one, so it cannot read the whole disk.
export function settings(env = process.env, cwd = process.cwd(), { home = homedir(), temp = tmpdir() } = {}) {
  const timeoutMs = Number(env.A11Y_MCP_TIMEOUT_MS ?? 15 * 60_000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 10_000 || timeoutMs > 4 * 60 * 60_000) throw new Error("A11Y_MCP_TIMEOUT_MS must be 10000 to 14400000 ms.");
  const tooWide = (folder: string) => folder === parse(folder).root || folder === resolve(home);
  let workspace: string | null = null;
  if (env.A11Y_MCP_WORKSPACE) {
    workspace = resolve(cwd, env.A11Y_MCP_WORKSPACE);
    if (tooWide(workspace)) throw new Error("A11Y_MCP_WORKSPACE must be a project folder, not the root or the home folder.");
  } else if (!tooWide(resolve(cwd))) {
    workspace = resolve(cwd);
  }
  const root = env.A11Y_MCP_RESULTS ? resolve(workspace ?? cwd, env.A11Y_MCP_RESULTS) : workspace ? join(workspace, "results", "mcp") : join(temp, "deque-a11y-auditor-mcp");
  return { root, workspace, timeoutMs, allowLocal: env.A11Y_MCP_ALLOW_LOCAL === "1" };
}

// An IPv4 address as four numbers, from dotted text or from the last 32 bits of an IPv6 address.
function ipv4Parts(host: string) {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return host.split(".").map(Number);
  // The URL parser writes [::ffff:127.0.0.1] as ::ffff:7f00:1 and [::127.0.0.1] as ::7f00:1.
  const tail = host.match(/^::(?:ffff:(?:0:)?)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!tail) return null;
  const [high, low] = [parseInt(tail[1], 16), parseInt(tail[2], 16)];
  return [high >> 8, high & 255, low >> 8, low & 255];
}

export function privateHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".home.arpa")) return true;
  const v4 = ipv4Parts(host);
  if (v4) {
    const [a, b] = v4;
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (host.includes(":")) {
    if (/^[0:]*$/.test(host) || /^[0:]*1$/.test(host)) return true;
    const first = parseInt(host.split(":")[0] || "0", 16);
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
  }
  return false;
}

// Only http and https pages; local and private addresses need A11Y_MCP_ALLOW_LOCAL=1, because an assistant can be steered by what it reads.
// A public name that resolves to a private address is not caught here. With BASE_URL set, a path such as /work/dashboard is enough.
export function checkUrl(value: string, { allowLocal = false, env = process.env }: { allowLocal?: boolean; env?: NodeJS.ProcessEnv } = {}) {
  const url = targetUrl(value, env);
  if (privateHost(url.hostname) && !allowLocal) throw new Error(`${url.host} is a local or private address. Set A11Y_MCP_ALLOW_LOCAL=1 for the MCP server to audit it.`);
  return url;
}

const real = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
};

// A path the assistant names must stay inside the allowed folders after links are followed.
export function insideFolder(file: string, folders: (string | null | undefined)[], base = folders.at(-1) ?? process.cwd()) {
  let full: string;
  try {
    full = realpathSync.native(resolve(base, file));
  } catch {
    throw new Error(`${file} was not found.`);
  }
  const ok = folders.filter((folder): folder is string => Boolean(folder)).some((folder) => {
    const rest = relative(real(folder), full);
    return rest && !rest.startsWith(`..${sep}`) && rest !== ".." && !isAbsolute(rest);
  });
  if (!ok) throw new Error(`${file} is outside ${folders.filter(Boolean).join(" and ")}.`);
  return full;
}

// Signing in through MCP uses the same environment variables as the command line, and only those: no tool
// takes a credential, and nothing the server returns holds one.
export const signInRoles = ["interviewer", "candidate"];
const needs: Record<string, string[]> = {
  interviewer: ["HR_INTERVIEWER_EMAIL", "HR_INTERVIEWER_PASSWORD"],
  candidate: ["HR_CANDIDATE_NAME", "HR_CANDIDATE_EMAIL"],
};
const secretNames = [...needs.interviewer, ...needs.candidate];

export function missingFor(role: string, env = process.env) {
  return (needs[role] ?? []).filter((name) => !env[name]);
}

// What is set for each role, by name only. Values are never read out, apart from the two addresses, which are not secret.
export function signInStatus(env = process.env, cwd = process.cwd()) {
  const session = resolve(cwd, env.HR_INTERVIEWER_SESSION || ".auth/interviewer.json");
  const set = (names: string[]) => Object.fromEntries(names.map((name) => [name, Boolean(env[name])]));
  const interviewerMissing = missingFor("interviewer", env);
  const candidateMissing = missingFor("candidate", env);
  return {
    baseUrl: env.BASE_URL || null,
    loginUrl: env.HR_LOGIN_URL || "/work/login",
    interviewer: { ready: !interviewerMissing.length && Boolean(env.BASE_URL || /^https?:/i.test(env.HR_LOGIN_URL ?? "")), set: set(needs.interviewer), missing: interviewerMissing, savedSession: existsSync(session) ? session : null },
    candidate: { ready: !candidateMissing.length, set: { ...set(needs.candidate), CANDIDATE_URL: Boolean(env.CANDIDATE_URL) }, missing: candidateMissing },
    note: "Set these in the environment the assistant starts the server with (its MCP settings), never in a tool call. Values are never shown.",
  };
}

// A last guard: if a credential ever reached a run's output, it is replaced before the assistant sees it.
export function hideSecrets(text: string, env = process.env) {
  let out = String(text ?? "");
  for (const name of secretNames) {
    const value = env[name];
    if (!value || value.length < 3) continue;
    // Also the form the value takes inside a JSON string, where quotes and backslashes are escaped.
    for (const form of new Set([value, JSON.stringify(value).slice(1, -1)])) out = out.split(form).join(`[${name}]`);
  }
  return out;
}

export function runFolder(root: string, tool: string, now = new Date()) {
  return join(root, `${now.toISOString().replace(/[:.]/g, "-")}-${tool}`);
}

// One child at a time: two screen reader runs at once would mix their speech.
let queue: Promise<unknown> = Promise.resolve();
export function exclusive<T>(task: () => T | Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => {});
  return next;
}

// Stops a child and everything it started; on Windows that takes taskkill, which also ends the browser and NVDA's helper.
export function stopTree(child: ChildProcess, { platform = process.platform, run = spawnSync }: { platform?: NodeJS.Platform; run?: typeof spawnSync } = {}) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (platform === "win32" && child.pid) run("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill("SIGTERM");
}

export function runScript(name: string, args: string[], { timeoutMs, cwd = process.cwd(), spawnFn = spawn, signal = null, graceMs = 10_000, onTick = null, tickMs = 20_000, platform = process.platform }: RunOptions): Promise<RunResult> {
  return new Promise((resolvePromise) => {
    if (signal?.aborted) return resolvePromise({ code: 2, output: "Cancelled before it started." });
    // The child's output goes to us, never to stdout: stdout carries the MCP messages.
    const child = spawnFn(process.execPath, [scriptPath(name), ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let settled = false;
    const keep = (chunk: unknown) => { output = (output + chunk).slice(-20_000); };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const timers: ReturnType<typeof setTimeout>[] = [];
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      for (const timer of timers) clearTimeout(timer);
      if (ticker) clearInterval(ticker);
      signal?.removeEventListener("abort", cancel);
      resolvePromise({ code, output });
    };
    // A child that ignores the first stop is killed, and the call ends either way, so later runs never wait on it.
    const stop = (why: string) => {
      keep(`\n${why}`);
      stopTree(child, { platform });
      timers.push(setTimeout(() => {
        try { child.kill("SIGKILL"); } catch {}
        timers.push(setTimeout(() => finish(2), 2_000));
      }, graceMs));
    };
    const cancel = () => stop("Cancelled by the assistant.");
    signal?.addEventListener("abort", cancel, { once: true });
    timers.push(setTimeout(() => stop(`Stopped after ${Math.round(timeoutMs / 1000)} seconds.`), timeoutMs));
    const started = Date.now();
    const ticker = onTick ? setInterval(() => onTick(Math.round((Date.now() - started) / 1000)), tickMs) : null;
    child.on("error", (error) => { keep(`\n${error.message}`); finish(2); });
    child.on("close", (code, killed) => finish(code ?? (killed ? 2 : 0)));
  });
}

const shorten = (text: string | null | undefined, size = 400) => (text && text.length > size ? `${text.slice(0, size - 1)}…` : text ?? null);

export function findingsOf(json: Run | Run[], { results = [...findingResults], limit = 50 }: { results?: string[]; limit?: number } = {}) {
  const runs = Array.isArray(json) ? json : [json];
  const wanted = new Set<string>(results);
  const all = runs.flatMap((run) => (run.checks ?? []).filter((check: Check) => wanted.has(check.result)).map((check: Check) => ({
    page: run.case ?? null,
    id: check.id ?? check.rule?.id ?? null,
    result: check.result,
    severity: check.rule?.severity ?? check.severity ?? null,
    checkpoint: check.checkpoint ?? null,
    selector: shorten(check.selector, 200),
    summary: shorten(check.reason ?? check.summary ?? check.rule?.help),
    fix: check.suggestedFix ? { explanation: check.suggestedFix.explanation, after: shorten(check.suggestedFix.after, 600), verified: check.suggestedFix.verified ?? null } : null,
    step: check.step ?? null,
    ...(guidedQuestion(check) ? { guided: { question: guidedQuestion(check)!.question, answer: check.guided?.answer ?? null, note: check.guided?.note ?? null } } : {}),
  })));
  return { total: all.length, shown: Math.min(all.length, limit), findings: all.slice(0, limit) };
}

export function summaryOf(json: Run | Run[]) {
  const runs = Array.isArray(json) ? json : [json];
  const count = (result: string) => runs.reduce((sum, run) => sum + (run.checks ?? []).filter((check: Check) => check.result === result).length, 0);
  return {
    pages: runs.map((run) => ({ page: run.case, result: run.result, errors: (run.errors ?? []).slice(0, 5) })),
    counts: { fail: count("fail"), needsReview: count("needs-review"), advisory: count("advisory"), inconclusive: count("inconclusive"), pass: count("pass") },
    checkpoints: runs.flatMap((run) => (run.checkpoints ?? []).filter(({ result }) => result && result !== "pass").map(({ id, title, result }) => ({ id, title, result }))).slice(0, 40),
    guidedChecks: guidedSummary(runs),
  };
}

let axeRules: ReturnType<typeof import("axe-core").getRules> | null = null;
async function axeRule(id: string) {
  axeRules ??= (await import("axe-core")).default.getRules();
  return axeRules.find((rule) => rule.ruleId === id);
}

export async function explain(id: string) {
  const own = speechRules[id];
  if (own) {
    const checkpoint = speechCheckpoints[own.checkpoint];
    return { id, source: "auditor rule", checkpoint: own.checkpoint, title: checkpoint?.title ?? null, severity: own.severity ?? null, usualResult: own.result,
      help: own.help, fix: own.fix ?? [], verify: own.verify ?? [], understanding: checkpoint?.slug ? `https://www.w3.org/WAI/WCAG22/Understanding/${checkpoint.slug}` : null };
  }
  const axe = await axeRule(id);
  if (axe) {
    const checkpoint = checkpointForAxeRule(id);
    return { id, source: "axe-core rule", checkpoint: checkpoint ?? null, title: checkpoint ? speechCheckpoints[checkpoint]?.title ?? null : null,
      help: axe.help, description: axe.description, moreInfo: axe.helpUrl, tags: axe.tags };
  }
  return null;
}

const text = (value: unknown): CallToolResult => ({ content: [{ type: "text", text: hideSecrets(typeof value === "string" ? value : JSON.stringify(value, null, 2)) }] });
const failure = (message: string): CallToolResult => ({ isError: true, content: [{ type: "text", text: hideSecrets(message) }] });

async function readReport(file: string): Promise<Run | Run[]> {
  return JSON.parse(await readFile(file, "utf8"));
}

async function finished(tool: string, folder: string, report: string, { code, output }: RunResult) {
  let json: Run | Run[];
  try {
    json = await readReport(report);
  } catch {
    return failure(`The ${tool} run ended with code ${code} and wrote no report.\n\n${hideSecrets(output).slice(-3000)}`);
  }
  const results = [report.replace(/\.json$/i, ".results.json"), join(folder, "results.json")].find((file) => existsSync(file));
  return text({
    exitCode: code,
    meaning: code === 0 ? "no failures" : code === 1 ? "failures found" : "the run could not finish; see log",
    ...(results ? { results, next: "Read the results with get_results, a section at a time." } : {}),
    report: report.replace(/\.json$/i, ".html"),
    evidence: report,
    folder,
    ...summaryOf(json),
    topFindings: findingsOf(json, { limit: 15 }).findings,
    log: hideSecrets(output).split("\n").slice(-25).join("\n"),
  });
}

export function createServer(options = settings()) {
  const server = new McpServer({ name: "deque-a11y-auditor", version: version() }, {
    instructions: "Accessibility audits for web pages with VoiceOver, NVDA, a virtual screen reader, or browser-only checks. "
      + "Read get_app_context first: the team's description of the app, its pages, flows and what to skip. "
      + "Each audit writes results.json, the agent-first results; read it with get_results a section at a time. "
      + "To audit a page yourself, step by step, use the live session tools: start_session, list_controls, press_key, focus_control, activate_control, listen, read_page, scan_page, screenshot, note_finding, end_session (the audit_with_screen_reader prompt has the loop). "
      + "For a whole run in one call use audit_page for a page, run_test_case for an authored journey, then list_findings and explain_rule. "
      + "compare_runs shows what is new, fixed and still open between two runs. "
      + "For signed-in pages, give role (interviewer or candidate): the server signs in with credentials from its own environment variables; check sign_in_status first. Never ask the user for a password. "
      + "Verdicts come from scripted checks; AI findings are advisory and marked as such. Findings with a guided check need a person's yes or no answer in the HTML report.",
  });
  const folders = [options.root, options.workspace].filter(Boolean);
  const base = options.workspace ?? options.root;
  // Assistants that asked for progress hear about long runs, so they do not give up on them.
  const progress = (extra: Extra | undefined, label: string) => {
    const token = extra?._meta?.progressToken;
    if (token === undefined) return null;
    let count = 0;
    return (seconds: number) => extra!.sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: ++count, message: `${label}: ${seconds} seconds so far` } }).catch(() => {});
  };
  // One live agent session at a time. It holds the same lock as the other runs for as long as it is open,
  // because two screen reader runs at once would mix their speech.
  const agent = new SessionClient({ cwd: base, idleMs: Number(process.env.A11Y_AGENT_IDLE_MS) || 10 * 60_000 });
  let release: (() => void) | null = null;
  agent.onExit = () => { release?.(); release = null; };
  const holdLock = () => new Promise<void>((acquired) => { exclusive(() => new Promise<void>((done) => { release = done; acquired(); })); });
  const runFor = (extra: Extra | undefined, label: string, name: string, args: string[]): Promise<RunResult> => (agent.open
    ? Promise.resolve({ code: 2, output: "A live agent session is open. End it with end_session before starting another run." })
    : exclusive(() => runScript(name, args, { timeoutMs: options.timeoutMs, cwd: base, signal: extra?.signal, onTick: progress(extra, label) })));

  // Sign-in inputs shared by the tools that open a page. No input takes a credential.
  const roleInput = z.enum(["interviewer", "candidate"]).optional().describe("Sign in first as this role, with the credentials in the server's environment variables (see sign_in_status). For candidate, the page is the interview link.");
  const landingReady = z.string().min(1).max(300).optional().describe("With role: a CSS selector that exists only when signed in, so a run on an ended session is reported as blocked, not as results.");
  const maskedEvidence = z.boolean().optional().describe("With role: keep screenshots, selectors and page text in the report, with typed values masked. Only for a test account (default: restricted evidence).");
  const signInArgs = (role: string | undefined, ready: string | undefined, masked: boolean | undefined): { args: string[]; error?: undefined } | { args?: undefined; error: string } => {
    if (!role) return { args: [] };
    const missing = missingFor(role);
    if (missing.length) return { error: `Signing in as the ${role} needs ${missing.join(" and ")} in the environment the MCP server starts with. Set them in the assistant's MCP settings for this server, not in a tool call.` };
    if (!ready) return { error: "Give landing_ready with role: a selector that exists only when signed in." };
    return { args: [`--role=${role}`, "--sign-in", `--landing-ready=${ready}`, ...(masked ? ["--masked-evidence"] : [])] };
  };
  // The run tools can sign in and submit a form, so they are not marked read-only.
  const runTool = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };

  server.registerTool("audit_page", {
    title: "Audit a page",
    description: "Scan one web page with no test case: axe-core rules, keyboard and focus checks, and the speech rules. Takes about a minute. Returns counts, top findings, and the HTML report path.",
    inputSchema: {
      url: z.string().describe("The page, an http or https address."),
      button: z.string().optional().describe("Also scan the page after pressing the button with this accessible name."),
      max_tabs: z.number().int().min(1).max(1000).optional().describe("Most Tab presses on the page (default 120)."),
      explore: z.number().int().min(0).max(2000).optional().describe("Random key presses after the scan, to find dialogs that trap or lose focus (default 0)."),
      role: roleInput,
      landing_ready: landingReady,
      masked_evidence: maskedEvidence,
    },
    annotations: runTool,
  }, async ({ url, button, max_tabs: maxTabs, explore, role, landing_ready: ready, masked_evidence: masked }, extra) => {
    let address: URL;
    try { address = checkUrl(url, options); } catch (error) { return failure(messageOf(error)); }
    const signIn = signInArgs(role, ready, masked);
    if (signIn.error !== undefined) return failure(signIn.error);
    const folder = runFolder(options.root, "audit-page");
    await mkdir(folder, { recursive: true });
    const report = join(folder, "discovery.json");
    // Values go after "=", so one that starts with a dash is never read as an option.
    const args = [`--url=${address.href}`, `--report=${report}`, ...(button ? [`--button=${button}`] : []), ...(maxTabs ? [`--max-tabs=${maxTabs}`] : []), ...(explore ? [`--explore=${explore}`] : []), ...signIn.args];
    return finished("audit_page", folder, report, await runFor(extra, "Scanning the page", "discover", args));
  });

  server.registerTool("run_test_case", {
    title: "Run a test case",
    description: "Run an authored test case (a JSON journey of key presses and expected speech). reader picks who listens: browser-only (any computer), virtual (a simulated reader, any computer), voiceover (macOS) or nvda (Windows). A real reader takes over this computer's speech and keyboard while it runs. A case with a roles list signs each role in by itself from the server's environment variables; for a one-role case on a signed-in page, give role.",
    inputSchema: {
      case_file: z.string().describe("Path to the case JSON, for example cases/candidates.json."),
      reader: z.enum(["browser-only", "virtual", "voiceover", "nvda"]).default("browser-only"),
      url: z.string().optional().describe("Run the case against this page instead of the one in the case file."),
      video: z.enum(["off", "failures", "all"]).optional().describe("Record a video of the run (default off)."),
      role: z.enum(["interviewer", "candidate"]).optional().describe("Sign in first as this role, with the credentials in the server's environment variables (see sign_in_status). For candidate, url is the interview link. Not for a case with a roles list."),
      ready: z.string().min(1).max(300).optional().describe("A CSS selector to wait for before the first step."),
    },
    annotations: runTool,
  }, async ({ case_file: caseFile, reader, url, video, role, ready }, extra) => {
    let file: string;
    let address: URL | undefined;
    try {
      if (!options.workspace) throw new Error("This server has no working folder, so it reads no case files. Start it from the project folder, or set A11Y_MCP_WORKSPACE.");
      file = insideFolder(caseFile, folders, base);
      if (!/\.json$/i.test(file)) throw new Error("The case file must be a .json file.");
      let plan: { roles?: Record<string, { signIn?: string } | null> } | null = null;
      try { plan = JSON.parse(await readFile(file, "utf8")); } catch { throw new Error("The case file is not valid JSON."); }
      if (plan?.roles) {
        if (role) throw new Error("This case has a roles list, which signs each role in by itself; leave out role.");
        if (url) throw new Error("This case has a roles list, which gives each role's page; leave out url.");
        const missing = [...new Set(Object.values(plan.roles).flatMap((entry) => (entry?.signIn ? missingFor(entry.signIn) : [])))];
        if (missing.length) throw new Error(`This case signs roles in, which needs ${missing.join(", ")} in the environment the MCP server starts with. Set them in the assistant's MCP settings for this server, not in a tool call.`);
      }
      if (role) {
        const missing = missingFor(role);
        if (missing.length) throw new Error(`Signing in as the ${role} needs ${missing.join(" and ")} in the environment the MCP server starts with. Set them in the assistant's MCP settings for this server, not in a tool call.`);
        if (role === "candidate" && !url) throw new Error("Give url, the candidate's interview link.");
      }
      if (url) address = checkUrl(url, options);
      if (["voiceover", "nvda"].includes(reader) && !(readersHere[process.platform] ?? []).includes(reader)) {
        throw new Error(`${reader === "voiceover" ? "VoiceOver needs macOS" : "NVDA needs Windows"}. On this computer use browser-only or virtual${readersHere[process.platform] ? `, or ${readersHere[process.platform]![0]}` : ""}.`);
      }
    } catch (error) {
      return failure(messageOf(error));
    }
    const folder = runFolder(options.root, "test-case");
    await mkdir(folder, { recursive: true });
    const report = join(folder, "audit.json");
    const args = [`--case=${file}`, `--report=${report}`, `--html=${join(folder, "audit.html")}`, `--xlsx=${join(folder, "audit.xlsx")}`,
      ...(reader === "browser-only" ? ["--browser-only"] : reader === "virtual" ? ["--reader=virtual"] : []),
      ...(address ? [`--url=${address.href}`] : []), ...(video ? [`--video=${video}`] : []),
      ...(role ? [`--role=${role}`, "--sign-in"] : []), ...(ready ? [`--ready=${ready}`] : [])];
    return finished("run_test_case", folder, report, await runFor(extra, "Running the test case", "audit", args));
  });

  server.registerTool("reading_order", {
    title: "Read a page with the screen reader",
    description: "Read a page from start to end with VoiceOver (macOS) or NVDA (Windows) and check that the reading order follows the screen. Takes over this computer's speech while it runs.",
    inputSchema: {
      url: z.string(),
      items: z.number().int().min(1).max(2000).optional().describe("Most items to read (default 200)."),
      role: roleInput,
      landing_ready: landingReady,
      masked_evidence: maskedEvidence,
    },
    annotations: runTool,
  }, async ({ url, items, role, landing_ready: ready, masked_evidence: masked }, extra) => {
    if (!readersHere[process.platform]) return failure("The read-through needs VoiceOver on macOS or NVDA on Windows. Use audit_page here instead.");
    let address: URL;
    try { address = checkUrl(url, options); } catch (error) { return failure(messageOf(error)); }
    const signIn = signInArgs(role, ready, masked);
    if (signIn.error !== undefined) return failure(signIn.error);
    const folder = runFolder(options.root, "reading-order");
    await mkdir(folder, { recursive: true });
    const report = join(folder, "reading-order.json");
    return finished("reading_order", folder, report, await runFor(extra, "Reading the page", "reading-order", [`--url=${address.href}`, `--report=${report}`, ...(items ? [`--items=${items}`] : []), ...signIn.args]));
  });

  server.registerTool("list_findings", {
    title: "List findings",
    description: "List the findings in a saved report (the evidence JSON a run returned). Filter by result.",
    inputSchema: {
      report: z.string().describe("Path to the evidence JSON, as a run returned it."),
      results: z.array(z.enum(["fail", "needs-review", "advisory", "inconclusive", "blocked", "pass"])).optional().describe("Which results to list (default: everything but pass)."),
      limit: z.number().int().min(1).max(500).optional(),
    },
    annotations: { readOnlyHint: true },
  }, async ({ report, results, limit }) => {
    try {
      const file = insideFolder(report, folders, base);
      if (!/\.json$/i.test(file)) throw new Error("Give the evidence .json file.");
      return text(findingsOf(await readReport(file), { results, limit }));
    } catch (error) {
      return failure(messageOf(error));
    }
  });

  server.registerTool("explain_rule", {
    title: "Explain a rule",
    description: "Explain a finding's rule id (an axe-core rule such as label, or an auditor rule such as kb-skip-link): what it means, the Deque checkpoint, how to fix it and how to check the fix by hand.",
    inputSchema: { rule: z.string().min(1).max(80) },
    annotations: { readOnlyHint: true },
  }, async ({ rule }) => {
    const found = await explain(rule.trim());
    return found ? text(found) : failure(`No rule called "${rule}". Rule ids look like label, color-contrast, or kb-skip-link.`);
  });

  server.registerTool("list_runs", {
    title: "List recent runs",
    description: "List the runs this server saved, newest first, with each run's evidence files.",
    inputSchema: { limit: z.number().int().min(1).max(100).optional() },
    annotations: { readOnlyHint: true },
  }, async ({ limit = 20 }) => {
    const names = await readdir(options.root).catch(() => [] as string[]);
    const runs: { folder: string; evidence: string[] }[] = [];
    for (const name of names.sort().reverse().slice(0, limit)) {
      const files = await readdir(join(options.root, name)).catch(() => [] as string[]);
      runs.push({ folder: join(options.root, name), evidence: files.filter((file) => /^[a-z-]+\.json$/.test(file)).map((file) => join(options.root, name, file)) });
    }
    return text({ root: options.root, runs });
  });

  server.registerTool("compare_runs", {
    title: "Compare two runs",
    description: "Compare an earlier run (the baseline) with a later one: which findings are new, which were fixed, and which are still open. Takes the evidence JSON files, suite.json files or run folders that earlier runs returned. Writes compare.json and compare.html, the later run's report with new findings marked.",
    inputSchema: {
      baseline: z.string().describe("The earlier run: an evidence .json, a suite.json, or a run folder."),
      current: z.string().describe("The later run, in the same form."),
      limit: z.number().int().min(1).max(200).optional().describe("Most new and fixed findings to list (default 20 each)."),
    },
    annotations: { readOnlyHint: true },
  }, async ({ baseline, current, limit = 20 }) => {
    try {
      const [before, after] = [insideFolder(baseline, folders, base), insideFolder(current, folders, base)];
      const folder = runFolder(options.root, "compare");
      const { comparison, json, html } = await writeComparison({ baseline: before, current: after, output: folder });
      const all = (name: "new" | "fixed") => comparison.journeys.flatMap((journey) => journey[name]);
      return text({
        meaning: sentence(comparison),
        counts: comparison.counts,
        report: html, evidence: json, folder,
        journeys: comparison.journeys.map(({ page, role, reader, status, why, new: added, fixed, open }) => ({ page, role, reader, status, ...(why ? { why } : {}), new: added.length, fixed: fixed.length, open: open.length })).slice(0, 50),
        new: all("new").slice(0, limit),
        fixed: all("fixed").slice(0, limit),
      });
    } catch (error) {
      return failure(messageOf(error));
    }
  });

  server.registerTool("sign_in_status", {
    title: "Check sign-in settings",
    description: "Show whether the server can sign in as the interviewer or the candidate: which of the required environment variables are set (names only, never values), BASE_URL, and whether a saved interviewer session exists.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => text(signInStatus(process.env, base)));

  server.registerTool("selftest", {
    title: "Run the self-test",
    description: "Scan the bundled practice site, where every page has one planted bug, and report how many were caught. Shows whether the auditor works on this computer.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async (_args, extra) => {
    const folder = runFolder(options.root, "selftest");
    await mkdir(folder, { recursive: true });
    const { code, output } = await runFor(extra, "Running the self-test", "selftest", [`--output=${folder}`]);
    try {
      return text({ exitCode: code, folder, ...JSON.parse(await readFile(join(folder, "summary.json"), "utf8")) });
    } catch {
      return failure(`The self-test ended with code ${code}.\n\n${output.slice(-3000)}`);
    }
  });

  const contextLinesFor = (url: string) => {
    try { return contextLines(url, loadAppContext({ cwd: base, fresh: true })); } catch (error) { return [`The app context file could not be read: ${messageOf(error)}`]; }
  };

  // The live session tools, for an agent that runs the audit itself.
  const maxSteps = Number(process.env.A11Y_AGENT_MAX_STEPS) || 300;
  // One loop registers every session tool, so each handler takes the input as a plain record.
  const register = server.registerTool.bind(server) as unknown as (name: string, config: { title: string; description: string; inputSchema: Record<string, z.ZodType>; annotations: Record<string, boolean> },
    handler: (input: Record<string, unknown>) => Promise<CallToolResult>) => void;
  for (const [name, tool] of Object.entries(sessionTools)) {
    register(name, {
      title: tool.title, description: tool.description, inputSchema: tool.input,
      annotations: name === "listen" || name === "list_controls" || name === "list_links" || name === "screenshot" ? { readOnlyHint: true } : runTool,
    }, async (input: Record<string, unknown>) => {
      try {
        if (name === "start_session") {
          const { url, reader, role, ready, masked_evidence: masked } = input as { url: string; reader: typeof readerKinds[number]; role?: string; ready?: string; masked_evidence?: boolean };
          const address = checkUrl(url, options);
          if (["voiceover", "nvda"].includes(reader) && !(readersHere[process.platform] ?? []).includes(reader)) {
            throw new Error(`${reader === "voiceover" ? "VoiceOver needs macOS" : "NVDA needs Windows"}. On this computer use virtual or browser-only${readersHere[process.platform] ? `, or ${readersHere[process.platform]![0]}` : ""}.`);
          }
          if (role) {
            const missing = missingFor(role);
            if (missing.length) throw new Error(`Signing in as the ${role} needs ${missing.join(" and ")} in the environment the MCP server starts with. Set them in the assistant's MCP settings for this server, not in a tool call.`);
          }
          if (agent.open) throw new Error("A session is already open. End it with end_session first.");
          await holdLock();
          const folder = runFolder(options.root, "agent-session");
          try {
            const started = await agent.send("start", { url: address.href, reader, folder, role: role ?? null, ready: ready ?? null, maskedEvidence: Boolean(masked), maxSteps });
            return text({ folder, ...started as object, next: "Call list_controls, then press_key Tab to start listening." });
          } catch (error) {
            agent.kill();
            throw error;
          }
        }
        const args = "args" in tool && tool.args ? tool.args(input) : input;
        const value = await agent.send(tool.command, args);
        if (name === "screenshot") {
          const { file, base64, note } = value as { file: string | null; base64?: string; note?: string };
          return { content: [{ type: "text" as const, text: hideSecrets(JSON.stringify({ file, ...(note ? { note } : {}) })) }, ...(base64 ? [{ type: "image" as const, data: base64, mimeType: "image/png" }] : [])] };
        }
        if (name === "end_session") return text({ ...value as object, next: "Read the results with get_results: section summary, then issues, components and needsPerson." });
        return text(value);
      } catch (error) {
        return failure(messageOf(error));
      }
    });
  }

  server.registerTool("get_results", {
    title: "Read results.json",
    description: `Read a run's results.json, the agent-first results every run writes, one section at a time: ${sections.join(", ")}. Lists are paged (offset, limit) and can be filtered by result, page or issue id. Give the results.json path or the run folder a tool returned.`,
    inputSchema: {
      results: z.string().describe("Path to results.json, or the run folder."),
      section: z.enum(sections).optional().describe("Default summary."),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      result: z.enum(["fail", "needs-review", "advisory", "waived"]).optional().describe("Only issues or places with this result."),
      page: z.string().max(300).optional(),
      issue: z.string().max(80).optional().describe("Only this issue id (for issues and needsPerson)."),
    },
    annotations: { readOnlyHint: true },
  }, async ({ results, section, offset, limit, result, page, issue }) => {
    try {
      let file = insideFolder(results, folders, base);
      if (!/\.json$/i.test(file)) {
        const names = await readdir(file).catch(() => [] as string[]);
        const name = names.includes("results.json") ? "results.json" : names.find((entry) => entry.endsWith(".results.json"));
        if (!name) throw new Error(`No results.json in ${results}.`);
        file = insideFolder(join(file, name), folders, base);
      }
      const json = await readReport(file) as unknown as Results;
      if ((json as { format?: string }).format !== "deque-a11y-auditor/results") throw new Error("That file is not a results.json. Give the results path a run returned.");
      return text(sliceResults(json, { section: section as Section | undefined, offset, limit, result, page, issue }));
    } catch (error) {
      return failure(messageOf(error));
    }
  });

  server.registerTool("get_app_context", {
    title: "Read the app context",
    description: "What the team wrote about the app under test, in a11y-context.json (or the file A11Y_CONTEXT names): what the app and each page are for, the roles, the flows that matter, words the app uses, and the pages and controls never to open or press. Give url to get the part for one page. Read it before you plan an audit.",
    inputSchema: { url: z.string().max(2000).optional().describe("A page address or path, to get that page's entry and the flows that start there.") },
    annotations: { readOnlyHint: true },
  }, async ({ url }) => {
    try {
      const context = loadAppContext({ cwd: base, fresh: true });
      if (!context) return text({ file: contextFile(process.env, base), found: false, note: "There is no app context file. Copy a11y-context.example.json to a11y-context.json and fill it in." });
      return text({ file: contextFile(process.env, base), found: true, ...(url ? contextForAgent(url, context) : context) });
    } catch (error) {
      return failure(messageOf(error));
    }
  });

  server.registerPrompt("audit_with_screen_reader", {
    title: "Audit a page with a screen reader, step by step",
    description: "The loop for running an audit yourself with the live session tools: listen at every Tab stop, press each kind of control, check what opens, and save the results.",
    argsSchema: { url: z.string().describe("The page to audit."), reader: z.string().optional().describe("voiceover, nvda, virtual or browser-only. Default: the reader of this computer, or virtual.") },
  }, ({ url, reader }) => ({
    messages: [{ role: "user", content: { type: "text", text: auditRecipe({ url, reader: reader || (readersHere[process.platform]?.[0] ?? "virtual"), context: contextLinesFor(url) }) } }],
  }));

  return server;
}

async function main() {
  const options = settings();
  await mkdir(options.root, { recursive: true });
  const server = createServer(options);
  await server.connect(new StdioServerTransport());
  console.error(`deque-a11y-auditor MCP server ${version()} ready; runs are saved in ${options.root}${options.workspace ? `; case files are read from ${options.workspace}` : "; no working folder, so no case files are read"}`);
}

if (import.meta.main) main().catch((error) => { console.error(error.message); process.exitCode = 2; });
