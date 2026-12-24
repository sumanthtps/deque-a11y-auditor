// The automatic mode on an Electron desktop app (fixtures/electron-practice): every bug planted in the
// app's window must be found, as on a web page, and the run must say it tested an app.
// With --native on macOS or Windows: VoiceOver or NVDA reads the app's window and listens at its Tab stops.
// On Linux, Electron needs a display, so the run goes through xvfb-run when no display is set.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readJson } from "../src/files.ts";
import type { Check, Run } from "../src/types.ts";

const native = process.argv.includes("--native");
const app = fileURLToPath(new URL("../fixtures/electron-practice", import.meta.url));
const auto = fileURLToPath(new URL("../src/auto.ts", import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), "deque-electron-"));
// The bugs planted in fixtures/electron-practice/index.html, each with the rules that may catch it.
const planted: Record<string, string[]> = {
  "icon button with no name": ["button-name"],
  "switch that does not say whether it is on": ["aria-required-attr", "sr-state-not-updated"],
  "picture with no text": ["image-alt"],
  "field labelled only by its placeholder": ["label", "sr-placeholder-label"],
  "heading level that skips": ["heading-order"],
};
try {
  const output = join(temporary, "out");
  const args = [auto, "--electron", app, "--output", output, "--keep-cookies", ...(native ? ["--read-pages", "1", "--tab-stops", "20"] : ["--no-screen-reader"])];
  const display = process.platform === "linux" && !process.env.DISPLAY;
  const child = spawn(display ? "xvfb-run" : process.execPath, display ? ["-a", process.execPath, ...args] : args, {
    stdio: ["ignore", "pipe", "inherit"],
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:HR_|BASE_URL|A11Y_(?:PAGE|ROLE|OUTPUT|MAX_PAGES|READ_PAGES|SCREEN_READER))/.test(name))),
  });
  let said = "";
  child.stdout!.on("data", (chunk) => { said += chunk; process.stdout.write(chunk); });
  const [code] = await once(child, "close");
  assert.equal(code, 1, "The practice app has failures");
  assert.match(said, /Starting the Electron app "Practice settings" \(Electron \d+\.\d+\.\d+\) with an empty profile/);
  const run = await readJson<Run>(join(output, "page-1.json"));
  assert.match(String(run.browser), /^electron \d+/, "The run names Electron and its version");
  assert.equal(run.case, "Practice settings");
  const raised = new Set(run.checks.filter((check: Check) => check.rule).map((check: Check) => check.id));
  const missed = Object.entries(planted).filter(([, rules]) => !rules.some((rule) => raised.has(rule))).map(([bug]) => bug);
  assert.deepEqual(missed, [], `Every planted bug is found (raised: ${[...raised].join(", ")})`);
  assert.ok(!raised.has("kb-trap"), "Tab going round an app window is not a trap");
  assert.ok(run.checks.some((check: Check) => check.id === "sr-state-not-updated" && /alerts/.test(String(check.selector))), "The switch was pressed");
  const report = await readFile(join(output, "index.html"), "utf8");
  assert.ok(report.includes("Accessibility issues: Practice settings"), "The report is titled with the app's name");
  assert.ok(report.includes("Tested inside the Electron app"), "The report says an app was tested and what was not");
  if (native) {
    const spoken = await readJson<Run>(join(output, "spoken-1.json"));
    assert.notEqual(spoken.result, "blocked", `The screen reader read the app: ${spoken.errors.join(" ")}`);
    assert.ok((spoken.heard ?? []).length > 3, "The screen reader read several items in the app's window");
    assert.ok((spoken.tabHeard ?? []).filter(({ speech }) => speech).length >= 3, "The screen reader spoke at the app's Tab stops");
    console.log(`Heard in the app: ${(spoken.tabHeard ?? []).map(({ speech }) => speech).join(" | ")}`);
  }
  console.log(`Verified an Electron app${native ? ` with ${process.platform === "win32" ? "NVDA" : "VoiceOver"}` : ""}: ${Object.keys(planted).length} of ${Object.keys(planted).length} planted bugs found in its window.`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
