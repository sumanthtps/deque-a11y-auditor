#!/usr/bin/env node
// One command for everything: `npx deque-a11y-auditor <command> [options]`.
// Each command runs its own script in a child process, so its options, output and exit code stay as documented.
import { envFile, envLines } from "./env.ts";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { messageOf } from "./files.ts";

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));
// .ts when run from src/ in this repository, .js when run from the built dist/ folder (npx, the Action).
export const scriptExtension = extname(fileURLToPath(import.meta.url));
export const scriptPath = (name: string) => here(`./${name}${scriptExtension}`);

export const commands: Record<string, { script: string; summary: string }> = {
  start: { script: "start", summary: "Start here: checks the setup, asks for what is missing, runs auto with .env, and opens the report." },
  audit: { script: "audit", summary: "Run one test case (a journey) with VoiceOver, NVDA, the virtual reader, or browser only." },
  suite: { script: "suite", summary: "Run every case in a suite file and merge the reports." },
  discover: { script: "discover", summary: "Scan one page with no test case: axe, keyboard, focus, speech rules." },
  auto: { script: "auto", summary: "Crawl a site and scan each page it finds." },
  agent: { script: "agent", summary: "Let an agent run the audit: it explores a page with the screen reader on, presses and listens, and saves results.json." },
  "reading-order": { script: "reading-order", summary: "Read a page start to end with VoiceOver or NVDA and check the order." },
  selftest: { script: "selftest", summary: "Scan the practice site, where every page has a planted bug, and grade the result." },
  report: { script: "report", summary: "Rebuild the HTML report from saved JSON evidence." },
  compare: { script: "compare", summary: "Compare two runs: findings that are new, fixed, and still open." },
  plan: { script: "plan", summary: "Draft a test case for a page." },
  auth: { script: "auth", summary: "Save a signed-in session for audits of signed-in pages." },
  "sign-in": { script: "sign-in", summary: "Sign the interviewer or candidate in from environment variables and save the session." },
  "aria-at": { script: "aria-at", summary: "Measure accuracy against the W3C ARIA-AT test results." },
  "ai-review": { script: "ai-review", summary: "Ask an AI model for a second opinion on a saved report." },
  vision: { script: "vision", summary: "Compare screenshots with what the screen reader said, with an AI model." },
  mcp: { script: "mcp-server", summary: "Start the MCP server, so an AI assistant can run audits." },
};

export function version() {
  return JSON.parse(readFileSync(here("../package.json"), "utf8")).version;
}

export function usage() {
  const width = Math.max(...Object.keys(commands).map((name) => name.length), "doctor".length);
  const rows = [...Object.entries(commands), ["doctor", { summary: "Check that Node, the browser, and the screen readers are ready." }] as const]
    .map(([name, { summary }]) => `  ${name.padEnd(width)}  ${summary}`);
  return [
    `deque-a11y-auditor ${version()}`,
    "",
    "Usage: deque-a11y-auditor <command> [options]",
    "",
    "Commands:",
    ...rows,
    "",
    "Examples:",
    "  npx deque-a11y-auditor start",
    "  npx deque-a11y-auditor discover --url https://example.com",
    "  npx deque-a11y-auditor audit --case cases/candidates.json --browser-only",
    "  npx deque-a11y-auditor doctor",
    "",
    "Each command takes the options in its guide: see README.md and docs/.",
  ].join("\n");
}

// Whether "Allow VoiceOver to be controlled with AppleScript" is on, read the way Guidepup's setup reads it:
// the VoiceOver preference and the file macOS writes when the box is ticked. Starts nothing.
export async function voiceOverScriptable() {
  const preference = await new Promise<boolean>((done) => execFile("/usr/bin/defaults", ["read", "com.apple.VoiceOver4/default", "SCREnableAppleScript"], { timeout: 5000 },
    (error, stdout) => done(!error && String(stdout).trim() === "1")));
  return preference && existsSync("/private/var/db/Accessibility/.VoiceOverAppleScriptEnabled");
}

// Whether the NVDA that Guidepup installs (npx guidepup install nvda) is there. Starts nothing.
export function nvdaInstalled() {
  try {
    const require = createRequire(import.meta.url);
    const { isNVDAInstalled } = require("@guidepup/guidepup/lib/windows/NVDA/isNVDAInstalled.js") as { isNVDAInstalled: () => boolean };
    return isNVDAInstalled();
  } catch {
    return false;
  }
}

// The .env settings a run needs together: a sign-in needs both halves, and pressing controls on a signed-in
// site needs that site named as a test site.
export function settingProblems(env: NodeJS.ProcessEnv) {
  const problems: string[] = [];
  const set = (name: string) => Boolean(env[name]?.trim());
  if (set("HR_INTERVIEWER_EMAIL") !== set("HR_INTERVIEWER_PASSWORD")) problems.push(`${set("HR_INTERVIEWER_EMAIL") ? "HR_INTERVIEWER_PASSWORD" : "HR_INTERVIEWER_EMAIL"} is not set, so auto does not sign in as the interviewer`);
  if (set("HR_INTERVIEWER_EMAIL") && set("HR_INTERVIEWER_PASSWORD") && !set("A11Y_TEST_SITE")) problems.push("A11Y_TEST_SITE is not set, so a signed-in auto run stops before it presses anything; set it to the test site's host");
  if (set("BASE_URL")) {
    try {
      const host = new URL(env.BASE_URL!).host;
      // Pressing controls on a signed-in site needs A11Y_TEST_SITE to be exactly the site's host (discover.ts).
      if (set("A11Y_TEST_SITE") && env.A11Y_TEST_SITE!.trim() !== host) problems.push(`A11Y_TEST_SITE is not the BASE_URL host (${host}), so a signed-in run there stops before it presses anything`);
    } catch {
      problems.push("BASE_URL is not a full address, such as https://staging.example.com");
    }
  } else if (!set("A11Y_PAGE")) problems.push("BASE_URL and A11Y_PAGE are not set, so auto needs the page on the command line");
  if (env.A11Y_ROLE?.trim() && !["interviewer", "candidate", "signed-out"].includes(env.A11Y_ROLE.trim())) problems.push("A11Y_ROLE must be interviewer, candidate, or signed-out");
  return problems;
}

// What `doctor` reports, one line each, without launching a browser or a screen reader. With signIn, it also
// signs in as the interviewer from .env, which opens a browser, to show that the account and selectors work.
export async function doctor({ platform = process.platform, node = process.versions.node, env = process.env, scriptable = voiceOverScriptable, nvda = nvdaInstalled,
  signIn = null as null | (() => Promise<unknown>) } = {}) {
  const lines = [];
  let ok = true;
  // import.meta.main, which every script uses to start, arrived in Node 24.2.
  const [major, minor] = node.split(".").map(Number);
  const recent = major > 24 || (major === 24 && minor >= 2);
  lines.push(`${recent ? "ok" : "missing"}: Node ${node}${recent ? "" : " (needs 24.2 or later)"}`);
  if (!recent) ok = false;
  try {
    const { chromium } = await import("playwright");
    const path = chromium.executablePath();
    const found = Boolean(path) && existsSync(path);
    lines.push(`${found ? "ok" : "missing"}: Chromium for Playwright${found ? "" : " (run: npx playwright install chromium)"}`);
    if (!found) ok = false;
    // VoiceOver runs use WebKit. Browser-only and virtual runs on a Mac don't, so its absence is only a note.
    if (platform === "darwin") {
      const { webkit } = await import("playwright");
      const webkitPath = webkit.executablePath();
      const webkitFound = Boolean(webkitPath) && existsSync(webkitPath);
      lines.push(webkitFound ? "ok: WebKit for Playwright, used with VoiceOver" : "info: VoiceOver audits need WebKit for Playwright (run: npx playwright install webkit)");
    }
  } catch (error) {
    lines.push(`missing: Playwright (${messageOf(error)})`);
    ok = false;
  }
  // A missing screen reader setup is "needed", not "missing": browser-only runs still work, so doctor still passes.
  if (platform === "darwin") {
    lines.push(await scriptable().catch(() => false)
      ? "ok: VoiceOver can be controlled with AppleScript. The first audit asks whether your terminal may control VoiceOver: click Allow"
      : "needed for VoiceOver audits: in VoiceOver Utility > General, turn on \"Allow VoiceOver to be controlled with AppleScript\", then allow the prompt to control VoiceOver (docs/01-setup.md)");
  } else if (platform === "win32") {
    lines.push(nvda()
      ? "ok: NVDA is installed for the auditor. Keep the Windows session unlocked while it runs"
      : "needed for NVDA audits: run npx --package @guidepup/setup guidepup setup, then npx --package @guidepup/setup guidepup install nvda");
  } else lines.push("info: no screen reader on this system; use --browser-only or --reader virtual");
  lines.push(...envLines().map((line, index) => `${envFile && index === 0 ? "ok" : "info"}: ${line}`));
  for (const problem of settingProblems(env)) lines.push(`check .env: ${problem}`);
  if (signIn) {
    try {
      await signIn();
      lines.push("ok: signed in as the interviewer from .env");
    } catch (error) {
      lines.push(`missing: the interviewer sign-in did not work: ${messageOf(error)}`);
      ok = false;
    }
  } else if (env.HR_INTERVIEWER_EMAIL && env.HR_INTERVIEWER_PASSWORD) lines.push("info: run doctor --sign-in to try the interviewer sign-in from .env");
  try {
    const { resolveAi } = await import("./ai-models.ts");
    const ai = await resolveAi(env);
    lines.push(ai.reason ? `info: AI checks off: ${ai.reason}` : `ok: AI checks use ${ai.label}`);
  } catch (error) {
    lines.push(`info: AI checks could not be checked (${messageOf(error)})`);
  }
  return { ok, lines };
}

export function run(name: string, args: string[], { spawnFn = spawn, exit = (code: number) => { process.exitCode = code; } }: { spawnFn?: typeof spawn; exit?: (code: number) => void } = {}) {
  const command = commands[name];
  const child = spawnFn(process.execPath, [scriptPath(command.script), ...args], { stdio: "inherit" });
  const forward = (signal: NodeJS.Signals) => child.kill(signal);
  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);
  return new Promise((resolve) => {
    child.on("error", (error) => { console.error(error.message); exit(2); resolve(2); });
    child.on("exit", (code, signal) => {
      process.off("SIGINT", forward);
      process.off("SIGTERM", forward);
      const result = code ?? (signal ? 2 : 0);
      exit(result);
      resolve(result);
    });
  });
}

async function main(argv: string[]) {
  const [name, ...args] = argv;
  if (!name || ["help", "--help", "-h"].includes(name)) {
    console.log(usage());
    return;
  }
  if (["version", "--version", "-v"].includes(name)) {
    console.log(version());
    return;
  }
  if (name === "doctor") {
    const signIn = args.includes("--sign-in") ? async () => {
      const { sessionForRole } = await import("./sign-in.ts");
      return sessionForRole("interviewer", { log: () => {} });
    } : null;
    const { ok, lines } = await doctor({ signIn });
    for (const line of lines) console.log(line);
    process.exitCode = ok ? 0 : 1;
    return;
  }
  if (!Object.hasOwn(commands, name)) {
    console.error(`Unknown command "${name}".\n\n${usage()}`);
    process.exitCode = 2;
    return;
  }
  await run(name, args);
}

if (import.meta.main) main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 2; });
