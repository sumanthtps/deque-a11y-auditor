#!/usr/bin/env node
// The one command to begin with: `npm start`. It checks what a run needs, asks for what is missing, says what
// will happen, runs the automatic mode with the settings in .env, and opens the report.
//
//   1. Node and the browser. A missing browser is installed after a yes.
//   2. .env. With none, it is made from .env.example, and the site's address is asked for.
//   3. A signed-in run on a site not named as a test site asks before it names it (pressing controls changes data).
//   4. The screen reader: VoiceOver's AppleScript setting on a Mac, NVDA on Windows. Without it, the run can go on
//      without a screen reader after a yes.
//   5. Who explores: the AI explorer (npm run agent) when an AI model is found, which is the main way; otherwise,
//      or with A11Y_EXPLORER=scripted, the scripted automatic mode (npm run auto), unchanged. If the AI explorer
//      cannot finish, the scripted automatic mode runs instead.
//   6. What happens next, then the run, then the report opens.
//
// With no terminal to ask in (CI, a pipe), nothing is asked: it says what is missing and stops.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { nvdaInstalled, scriptPath, settingProblems, voiceOverScriptable } from "./cli.ts";
import { envReport } from "./env.ts";

const repo = fileURLToPath(new URL("..", import.meta.url));

// Sets KEY=value in the text of a .env file: replaces the key's line, or adds one at the end. A value with a
// space, # or quote is put in double quotes, because Node's .env reader cuts an unquoted value at #.
export function setEnvValue(text: string, key: string, value: string) {
  const quoted = /[\s#"'`]/.test(value) ? `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : value;
  const line = `${key}=${quoted}`;
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=.*$`, "m");
  if (pattern.test(text)) return text.replace(pattern, line);
  return `${text}${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`;
}

// The site address a person typed, made into a full address: "staging.example.com" becomes https://staging.example.com.
export function siteAddress(typed: string) {
  const value = typed.trim();
  if (!value) return null;
  try {
    // A computer on your own network is usually plain http; any other site, https.
    const local = /^(?:localhost|127\.|10\.|192\.168\.|\[?::1\]?)/i.test(value);
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `${local ? "http" : "https"}://${value}`);
    return ["http:", "https:"].includes(url.protocol) ? url.origin + (url.pathname === "/" ? "" : url.pathname) : null;
  } catch {
    return null;
  }
}

// What the run will do, in order, from the settings. Printed before it starts, so nothing comes as a surprise.
export function plan(env: NodeJS.ProcessEnv, { reader }: { reader: string | null }) {
  const on = (name: string) => (env[name] ?? "on").trim().toLowerCase() !== "off";
  const role = env.A11Y_ROLE?.trim() || (env.HR_INTERVIEWER_EMAIL && env.HR_INTERVIEWER_PASSWORD ? "interviewer" : "signed-out");
  const start = env.A11Y_PAGE?.trim() || "/";
  const pages = env.A11Y_MAX_PAGES?.trim() || "20";
  const read = env.A11Y_READ_PAGES?.trim() || "5";
  const output = env.A11Y_OUTPUT?.trim() || "results/auto";
  const steps = [
    role === "signed-out" ? "Open the site signed out (no test account in .env)." : `Sign in as the ${role} with the account in .env.`,
    `Start at ${start} on ${env.BASE_URL ?? "the site"} and find up to ${pages} ${pages === "1" ? "page" : "pages"}.`,
    on("A11Y_PRESS_CONTROLS") ? "Check each page, and press its buttons, tabs and menus to find problems that only show after a click. Delete, Send and Sign out are never pressed." : "Check each page without pressing anything.",
    reader && on("A11Y_SCREEN_READER")
      ? `${reader} reads the first ${read === "all" ? "pages" : `${read} ${read === "1" ? "page" : "pages"}`} out loud, presses Tab through them and listens. This takes a few minutes a page: leave the keyboard and mouse alone until it says it is done.`
      : "No screen reader this time: the speech checks come from the page's code only.",
    `${(env.A11Y_VIDEO ?? "all").trim().toLowerCase() === "off" ? "No video (A11Y_VIDEO=off)" : "Record a video of the whole run"} and ${(env.A11Y_SCREENSHOTS ?? "on").trim().toLowerCase() === "off" ? "no screenshots of the run (A11Y_SCREENSHOTS=off)" : "take screenshots of each page and of what each press opens"}.`,
    `Write the report to ${output}/index.html and open it.`,
  ];
  return steps.map((step, index) => `  ${index + 1}. ${step}`);
}

// What the AI explorer will do, in order, for the same settings.
export function aiPlan(env: NodeJS.ProcessEnv, { reader, model }: { reader: string | null; model: string }) {
  const role = env.A11Y_ROLE?.trim() || (env.HR_INTERVIEWER_EMAIL && env.HR_INTERVIEWER_PASSWORD ? "interviewer" : "signed-out");
  const start = env.A11Y_PAGE?.trim() || "/";
  const pages = env.A11Y_AGENT_PAGES?.trim() || "5";
  const output = env.A11Y_OUTPUT?.trim() || "results/auto";
  const steps = [
    role === "signed-out" ? "Open the site signed out (no test account in .env)." : `Sign in as the ${role} with the account in .env.`,
    `Start at ${start} on ${env.BASE_URL ?? "the site"}. The AI explorer (${model}) chooses what to try on each page and which pages to visit, up to ${pages} ${pages === "1" ? "page" : "pages"} (A11Y_AGENT_PAGES), ${env.A11Y_PAGE_MINUTES?.trim() || "10"} minutes a page.`,
    "It opens menus, dialogs, tabs and widgets, types sample words into search and other plain fields, and the scripted picks press one of each kind of control it leaves. Delete, Send, Sign out and Pay are never pressed, nothing is sent, and passwords and personal fields are never typed into.",
    reader ? `${reader} listens at every step and reads each page in reading order. Leave the keyboard and mouse alone until it says it is done.` : "No screen reader this time: the speech checks come from the page's code only.",
    `Write the report to ${output}/index.html and open it. If the AI explorer cannot finish, the scripted automatic mode runs instead (A11Y_EXPLORER=scripted uses it from the start).`,
  ];
  return steps.map((step, index) => `  ${index + 1}. ${step}`);
}

async function ask(question: string, fallback = "") {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await prompt.question(question)).trim() || fallback;
  } finally {
    prompt.close();
  }
}
const yes = (answer: string) => /^y(es)?$/i.test(answer.trim());

function openReport(file: string) {
  const [command, args] = process.platform === "darwin" ? ["open", [file]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", file]] : ["xdg-open", [file]];
  spawn(command, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

async function main() {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const stop = (lines: string[]) => {
    for (const line of lines) console.log(line);
    process.exitCode = 2;
  };
  // Keys that only the .env file set (env.ts loaded it when this command started). The run reads the file again
  // itself, so they are not passed on as if the shell had set them; only this run's own choices are.
  const fromFileOnly = new Set((envReport()?.keys ?? []).filter((key) => !envReport()?.shell.includes(key)));
  const overrides: Record<string, string> = {};
  console.log("Deque accessibility auditor: checking what the run needs.\n");

  // 1. The browser the scan and the screen reader pass use.
  const { chromium } = await import("playwright");
  if (!existsSync(chromium.executablePath())) {
    console.log("The browser the auditor drives (Chromium for Playwright) is not installed.");
    if (!interactive || !yes(await ask("Install it now with: npx playwright install chromium? [Y/n] ", "y"))) return stop(["Install it with: npx playwright install chromium", "Then run npm start again."]);
    const installed = spawnSync(process.platform === "win32" ? "npx.cmd" : "npx", ["playwright", "install", "chromium"], { stdio: "inherit", cwd: repo, shell: process.platform === "win32" });
    if (installed.status !== 0) return stop(["The browser did not install. Run npx playwright install chromium and read its message."]);
  }

  // 2. The settings file.
  const envPath = resolve(process.env.A11Y_ENV_FILE || ".env");
  if (!existsSync(envPath)) {
    copyFileSync(resolve(repo, ".env.example"), envPath);
    console.log(`Made ${envPath} from .env.example. Your settings go there. Keep it out of git: this repository's .gitignore already does.`);
  }
  let text = readFileSync(envPath, "utf8");
  const save = (key: string, value: string) => {
    text = setEnvValue(text, key, value);
    writeFileSync(envPath, text);
    process.env[key] = value;
    fromFileOnly.add(key);
  };
  // The file as it is now, under the shell's values, which win as everywhere else.
  const fromFile = (await import("node:util")).parseEnv(text) as Record<string, string>;
  for (const [key, value] of Object.entries(fromFile)) {
    if (Object.hasOwn(process.env, key) && !fromFileOnly.has(key)) continue;
    process.env[key] = value;
    fromFileOnly.add(key);
  }
  const placeholder = (value: string | undefined) => !value || /(^|\.)example\.com$/i.test(value.replace(/^https?:\/\//, "").split("/")[0]);

  if (placeholder(process.env.BASE_URL)) {
    if (!interactive) return stop([`Set BASE_URL in ${envPath} to the site to test, such as https://staging.yoursite.com, then run npm start again.`]);
    let address: string | null = null;
    while (!address) {
      address = siteAddress(await ask("Which site should be tested? Its address, such as staging.yoursite.com: "));
      if (!address) console.log("That is not a web address. Type it like staging.yoursite.com or https://staging.yoursite.com.");
    }
    save("BASE_URL", address);
    const page = await ask("Which page should the run start from? A path such as /work/interviews, or Enter for the home page: ", "/");
    save("A11Y_PAGE", page);
    console.log(`Saved BASE_URL and A11Y_PAGE in ${envPath}.`);
    if (!process.env.HR_INTERVIEWER_EMAIL) console.log(`To test signed-in pages, put a test account in ${envPath} (HR_INTERVIEWER_EMAIL and HR_INTERVIEWER_PASSWORD). This run is signed out.`);
  }

  // 3. Pressing controls while signed in can change data, so the site must be named as a test site, after a yes.
  const host = new URL(process.env.BASE_URL!).host;
  const signsIn = (process.env.A11Y_ROLE?.trim() || (process.env.HR_INTERVIEWER_EMAIL && process.env.HR_INTERVIEWER_PASSWORD ? "interviewer" : "signed-out")) !== "signed-out";
  const pressing = (process.env.A11Y_PRESS_CONTROLS ?? "on").trim().toLowerCase() !== "off";
  if (signsIn && pressing && process.env.A11Y_TEST_SITE?.trim() !== host) {
    console.log(`\nThe run signs in and presses buttons on ${host}. Pressing can change real data, so the auditor does it only on a site you name as a test site.`);
    if (interactive && yes(await ask(`Is ${host} a test site with a test account, where that is safe? [y/N] `))) save("A11Y_TEST_SITE", host);
    else {
      console.log("Then this run checks the pages without pressing anything (A11Y_PRESS_CONTROLS=off for this run).");
      process.env.A11Y_PRESS_CONTROLS = overrides.A11Y_PRESS_CONTROLS = "off";
    }
  }

  // Settings that do not work together, such as an email with no password.
  for (const problem of settingProblems(process.env).filter((line) => !/A11Y_TEST_SITE/.test(line))) console.log(`Note: ${problem}.`);

  // 4. The screen reader.
  let reader: string | null = process.platform === "darwin" ? "VoiceOver" : process.platform === "win32" ? "NVDA" : null;
  if ((process.env.A11Y_SCREEN_READER ?? "on").trim().toLowerCase() === "off") reader = null;
  else if (reader) {
    const ready = reader === "VoiceOver" ? await voiceOverScriptable() : nvdaInstalled();
    if (!ready) {
      console.log(reader === "VoiceOver"
        ? "\nVoiceOver is not set up for the auditor yet. Once: open VoiceOver Utility (Command-Space, type VoiceOver Utility), and in General turn on \"Allow VoiceOver to be controlled with AppleScript\". The first run then asks whether your terminal may control VoiceOver: click Allow."
        : "\nNVDA is not set up for the auditor yet. Once, run: npx guidepup setup, then npx guidepup install nvda");
      if (!interactive) return stop(["Set it up, then run npm start again, or set A11Y_SCREEN_READER=off in .env to run without it."]);
      // The check reads the setting the way Guidepup's setup does; if it is wrong about this computer, n tries anyway.
      if (yes(await ask(`Run without a screen reader this time? Answer n to try ${reader} anyway. [Y/n] `, "y"))) {
        process.env.A11Y_SCREEN_READER = overrides.A11Y_SCREEN_READER = "off";
        reader = null;
      }
    }
  } else console.log("No screen reader on this computer (VoiceOver needs a Mac, NVDA needs Windows), so the speech checks come from the page's code.");

  // 5. Who explores: the AI explorer when a model is found, otherwise the scripted automatic mode.
  let model: string | null = null;
  if ((process.env.A11Y_EXPLORER ?? "ai").trim().toLowerCase() !== "scripted") {
    const { resolveAi } = await import("./ai-models.ts");
    const choice = await resolveAi(process.env, { autoByDefault: true });
    if (choice.model) model = choice.label;
    else console.log(`\nNo AI model was found for the AI explorer, so the scripted automatic mode runs. ${choice.reason}`);
  }
  // With VoiceOver, the AI explorer's live session uses Playwright's WebKit, which VoiceOver reads with Option-Tab.
  if (model && reader === "VoiceOver") {
    const { webkit } = await import("playwright");
    if (!existsSync(webkit.executablePath())) {
      console.log("\nThe AI explorer listens with VoiceOver in Playwright's WebKit, which is not installed.");
      const install = interactive && yes(await ask("Install it now with: npx playwright install webkit? [Y/n] ", "y"))
        && spawnSync(process.platform === "win32" ? "npx.cmd" : "npx", ["playwright", "install", "webkit"], { stdio: "inherit", cwd: repo, shell: process.platform === "win32" }).status === 0;
      if (!install) {
        console.log("Then the scripted automatic mode runs this time. Install WebKit with npx playwright install webkit to use the AI explorer.");
        model = null;
      }
    }
  }

  // 6. What happens next, then the run.
  console.log("\nWhat happens next:");
  for (const line of model ? aiPlan(process.env, { reader, model }) : plan(process.env, { reader })) console.log(line);
  console.log("");
  const output = process.env.A11Y_OUTPUT?.trim() || "results/auto";
  const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !fromFileOnly.has(key) || key in overrides));
  const runScript = async (args: string[]) => {
    const run = spawn(process.execPath, args, { stdio: "inherit", env: { ...childEnv, ...overrides } });
    const forward = (signal: NodeJS.Signals) => run.kill(signal);
    process.on("SIGINT", forward);
    const [exit] = await new Promise<[number | null]>((done) => run.on("exit", (value) => done([value])));
    process.off("SIGINT", forward);
    return exit;
  };
  const report = resolve(output, "index.html");
  // A report from an earlier run does not count as this run's.
  const began = Date.now();
  const fresh = () => existsSync(report) && statSync(report).mtimeMs >= began - 1000;
  let code: number | null = null;
  if (model) {
    const role = process.env.A11Y_ROLE?.trim() || (process.env.HR_INTERVIEWER_EMAIL && process.env.HR_INTERVIEWER_PASSWORD ? "interviewer" : "");
    const kind = !reader ? "browser-only" : reader === "VoiceOver" ? "voiceover" : "nvda";
    code = await runScript([scriptPath("agent"), "--output", output, "--reader", kind, ...(role ? ["--role", role] : [])]);
    if (code === 2 || !fresh()) {
      console.log("\nThe AI explorer could not finish, so the scripted automatic mode runs now.");
      code = null;
    }
  }
  code ??= await runScript([scriptPath("auto"), ...process.argv.slice(2)]);
  if (fresh() && code !== 2) {
    console.log(`\nDone. The report is ${report}${code === 1 ? ": it lists the issues found, worst first" : ""}.`);
    if (interactive && (process.env.A11Y_OPEN_REPORT ?? "on").trim().toLowerCase() !== "off") openReport(report);
  } else console.log("\nThe run could not finish. The message above says why; npm run cli -- doctor checks the setup.");
  process.exitCode = code ?? 2;
}

if (import.meta.main) main().catch((error) => { console.error(error.message); process.exitCode = 2; });
