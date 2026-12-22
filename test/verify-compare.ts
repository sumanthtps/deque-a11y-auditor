// End-to-end check of run comparison and guided checks, in a real browser:
//  1. Scan the bundled page clean, then with its planted unnamed button, and compare the two runs both ways:
//     the button is new one way and fixed the other, and --fail-on-new exits 1 only when a failure is new.
//  2. Compare with a page of vague links, open compare.html, answer a guided check, and check that the answer
//     is saved in Download JSON and in this browser, and that `npm run report` on the saved JSON keeps it.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { serveFolder } from "../src/aria-at.ts";
import type { Check, Run } from "../src/types.ts";
import type { Comparison } from "../src/compare.ts";

// The fixture server runs in this process, so each command runs without blocking it.
const runFile = promisify(execFile);
const node = async (args: string[]) => {
  try {
    const { stdout } = await runFile(process.execPath, args, { maxBuffer: 20 * 1024 * 1024 });
    return { code: 0, stdout };
  } catch (error) {
    // A script that exits with a code rejects with that code and what it printed.
    const failed = error as { code?: unknown; stdout?: string; stderr?: string };
    if (typeof failed.code !== "number") throw error;
    return { code: failed.code, stdout: failed.stdout ?? "", stderr: failed.stderr ?? "" };
  }
};

const folder = resolve("results/compare-fixture");
await rm(folder, { recursive: true, force: true });
await mkdir(folder, { recursive: true });
const server = await serveFolder("fixtures");
const page = (path: string) => new URL(path, server.url).href;
const json = async <T>(file: string) => JSON.parse(await readFile(file, "utf8")) as T;

try {
  const scan = async (url: string, name: string) => {
    const result = await node(["src/discover.ts", "--url", url, "--max-tabs", "40", "--report", join(folder, `${name}.json`)]);
    assert.notEqual(result.code, 2, `the scan of ${url} finished: ${result.stderr ?? ""}`);
    return join(folder, `${name}.json`);
  };
  const clean = await scan(page("candidates.html"), "clean");
  const faulty = await scan(page("candidates.html?fault=axe"), "faulty");
  const vague = await scan(page("practice/vague-links.html"), "vague");

  // 1. New one way, fixed the other.
  const forward = await node(["src/compare.ts", "--baseline", clean, "--current", faulty, "--output", join(folder, "new"), "--fail-on-new"]);
  assert.equal(forward.code, 1, `a new failure fails the comparison with --fail-on-new: ${forward.stdout}`);
  assert.match(forward.stdout, /Compared with the baseline: \d+ new/);
  const added = await json<Comparison>(join(folder, "new", "compare.json"));
  assert.ok(added.journeys[0].new.some(({ id }) => id === "button-name"), "the planted button is new");
  assert.ok(added.counts.newFailures >= 1);
  const back = await node(["src/compare.ts", "--baseline", faulty, "--current", clean, "--output", join(folder, "fixed"), "--fail-on-new"]);
  assert.equal(back.code, 0, `nothing new fails, so the comparison passes: ${back.stdout}`);
  const fixed = await json<Comparison>(join(folder, "fixed", "compare.json"));
  assert.ok(fixed.journeys[0].fixed.some(({ id }) => id === "button-name"), "the planted button is fixed");
  const newHtml = await readFile(join(folder, "new", "compare.html"), "utf8");
  assert.match(newHtml, /<span class="badge new">New<\/span>/, "the report marks the new finding");

  // 2. Guided checks in the comparison report.
  const guided = await node(["src/compare.ts", "--baseline", clean, "--current", vague, "--output", join(folder, "guided")]);
  assert.equal(guided.code, 0, guided.stderr);
  const report = join(folder, "guided", "compare.html");
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ acceptDownloads: true });
    const tab = await context.newPage();
    await tab.goto(pathToFileURL(report).href);
    const sets = tab.locator("fieldset.guided");
    const count = await sets.count();
    assert.ok(count >= 1, "the vague links get a guided check");
    const first = sets.first();
    const question = (await first.locator("legend").textContent() ?? "").replace(/^Guided check: /, "");
    assert.match(question, /\?$/);
    await first.getByRole("radio", { name: "No", exact: true }).check();
    await first.getByRole("textbox", { name: "Note (optional)" }).fill("Three links say Read more");
    await first.getByRole("textbox", { name: "Note (optional)" }).press("Tab");
    assert.match(await tab.locator("#guided-total").textContent() ?? "", new RegExp(`^1 of ${count} answered`));
    assert.match(await first.locator(".answer").textContent() ?? "", /^Answered No on \d{4}-\d{2}-\d{2}: /);

    const [download] = await Promise.all([tab.waitForEvent("download"), tab.locator("#export-json").click()]);
    const saved = join(folder, "answered.json");
    await download.saveAs(saved);
    const runs = await json<Run[]>(saved);
    const answered = runs.flatMap((run) => run.checks).filter((check) => check.guided);
    assert.equal(answered.length, 1);
    assert.equal(answered[0].guided!.answer, "no");
    assert.equal(answered[0].guided!.note, "Three links say Read more");
    assert.equal(answered[0].guided!.question, question);

    await tab.reload();
    assert.equal(await tab.locator("fieldset.guided").first().getByRole("radio", { name: "No", exact: true }).isChecked(), true, "the answer is kept in this browser");

    // The saved JSON rebuilds a report with the answer already given.
    const rebuilt = await node(["src/report.ts", "--format", "html", "--output", join(folder, "answered.html"), "--baseline", clean, saved]);
    assert.equal(rebuilt.code, 0, rebuilt.stderr);
    const rebuiltHtml = await readFile(join(folder, "answered.html"), "utf8");
    assert.match(rebuiltHtml, /value="no" checked/);
    assert.match(rebuiltHtml, /Compared with the baseline/);
  } finally {
    await browser.close();
  }
  console.log(`Verified run comparison (a planted bug new one way and fixed the other) and guided checks saved in the report's JSON, the browser and a rebuilt report.`);
} finally {
  await server.close();
}
