#!/usr/bin/env node
// One command for everything: `npx deque-a11y-auditor <command> [options]`.
// Each command runs its own script in a child process, so its options, output and exit code stay as documented.
import { envFile } from "./env.ts";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { messageOf } from "./files.ts";

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));
// .ts when run from src/ in this repository, .js when run from the built dist/ folder (npx, the Action).
export const scriptExtension = extname(fileURLToPath(import.meta.url));
export const scriptPath = (name: string) => here(`./${name}${scriptExtension}`);

export const commands: Record<string, { script: string; summary: string }> = {
  audit: { script: "audit", summary: "Run one test case (a journey) with VoiceOver, NVDA, the virtual reader, or browser only." },
  suite: { script: "suite", summary: "Run every case in a suite file and merge the reports." },
  discover: { script: "discover", summary: "Scan one page with no test case: axe, keyboard, focus, speech rules." },
  auto: { script: "auto", summary: "Crawl a site and scan each page it finds." },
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
    "  npx deque-a11y-auditor discover --url https://example.com",
    "  npx deque-a11y-auditor audit --case cases/candidates.json --browser-only",
    "  npx deque-a11y-auditor doctor",
    "",
    "Each command takes the options in its guide: see README.md and docs/.",
  ].join("\n");
}

// What `doctor` reports, one line each, without launching a browser or a screen reader.
export async function doctor({ platform = process.platform, node = process.versions.node, env = process.env } = {}) {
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
  const setup = ({
    darwin: "info: VoiceOver audits need a one-time setup: in VoiceOver Utility > General, turn on \"Allow VoiceOver to be controlled with AppleScript\", then allow the prompt to control VoiceOver (docs/01-setup.md)",
    win32: "info: NVDA audits need a one-time setup (run: npx --package @guidepup/setup guidepup setup, then npx --package @guidepup/setup guidepup install nvda)",
  } as Partial<Record<NodeJS.Platform, string>>)[platform];
  lines.push(setup ?? "info: no screen reader on this system; use --browser-only or --reader virtual");
  lines.push(envFile ? `ok: settings read from ${envFile}` : "info: no .env file in this folder; settings come from the shell only (see .env.example)");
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
    const { ok, lines } = await doctor();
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
