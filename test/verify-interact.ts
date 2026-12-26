import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { captureStep } from "../src/capture.ts";
import { readJson } from "../src/files.ts";
import { decodePng } from "../src/png.ts";
import { portOf } from "./helpers.ts";
import type { Check, NavStep, Run } from "../src/types.ts";

const fixture = await readFile(new URL("../fixtures/interact.html", import.meta.url));
const todo = await readFile(new URL("../fixtures/todo.html", import.meta.url));
const received: string[] = [];
const server = createServer((request, response) => {
  if (request.url !== "/favicon.ico") received.push(`${request.method} ${request.url!.split("?")[0]}`);
  response.writeHead(200, { "Content-Type": "text/html" }).end(request.url!.startsWith("/todo") ? todo : fixture);
});
await once(server.listen(0, "127.0.0.1"), "listening");
const temporary = await mkdtemp(join(tmpdir(), "deque-interact-"));
const base = `http://127.0.0.1:${portOf(server)}/`;

async function discover(name: string, query: string, ...options: string[]) {
  const report = join(temporary, `${name}.json`);
  const child = spawn(process.execPath, ["src/discover.ts", "--url", base + query, "--report", report, ...options], { stdio: "inherit" });
  const [code] = (await once(child, "close")) as [number];
  return { code, run: code === 2 ? null : (await readJson<Run[]>(report))[0] };
}
type Discovered = Awaited<ReturnType<typeof discover>>;
const mine = ({ run }: Discovered) => run!.checks.filter(({ id }) => id.startsWith("sr-"));
const rules = (result: Discovered) => mine(result).map(({ id }) => id).sort();

try {
  const full = ["--interact", "--submit-empty-forms"];
  const [bad, good, still, native, refused, unpaired] = await Promise.all([
    discover("bad", "", ...full), discover("good", "?good", ...full), discover("still", ""), discover("native", "?native", ...full),
    discover("refused", "", "--interact", "--storage-state", "x.json", "--role", "candidate", "--landing-ready", "body"),
    discover("unpaired", "", "--submit-empty-forms"),
  ]);
  const fixed = ["sr-abbreviation", "sr-decorative-alt", "sr-link-as-button"];
  const interactive = ["sr-change-on-input", "sr-dialog-focus", "sr-dialog-role", "sr-error-not-identified", "sr-form-message-silent", "sr-opened-silently"];
  assert.deepEqual(rules(bad), [...fixed, ...interactive, "sr-link-as-button"].sort());
  assert.match(mine(bad).find(({ id, result }) => id === "sr-link-as-button" && result === "needs-review")!.summary!, /opens a dialog on this page/, "A link that opens a dialog in place acts as a button");
  assert.deepEqual(rules(still), fixed, "Nothing is activated without --interact");
  assert.deepEqual(mine(good).map(({ id, summary }) => `${id}: ${summary}`), [], "The corrected page must be silent");
  assert.equal(mine(bad).find(({ id }) => id === "sr-opened-silently")!.count, 2);
  // A finding that names only the advert is dropped; one that also names the page's own links is kept.
  const places = (check: { selector?: string | null }) => JSON.parse(check.selector ?? "[]").flat().map(String) as string[];
  assert.ok(mine(bad).every((check) => places(check).some((place) => !place.includes("ad-container"))), "Nothing found only inside an advert is reported");
  assert.equal(mine(bad).find(({ id }) => id === "sr-dialog-focus")!.checkpoint, "2.4.3.a");
  assert.equal(mine(bad).find(({ id }) => id === "sr-change-on-input")!.checkpoint, "3.2.2.a", "A drop-down list that loads a page on the arrow key fails 3.2.2.a");
  assert.ok(native.run!.coverage!.includes("submitted 1 empty forms"));
  assert.equal(refused.code, 2);
  assert.equal(unpaired.code, 2);
  assert.deepEqual([...new Set(received)].filter((request) => request !== "GET /todo"), ["GET /"], "No submission, navigation, or other write may reach the server");

  // A to-do app has nothing to press until an item is typed in; the entry's unnamed delete button is then found.
  const { probeInteractions } = await import("../src/interact.ts");
  const todoRun = async (query: string, until: number | null = null) => {
    const browser = await chromium.launch();
    const unnamed: string[] = [];
    try {
      const stats = await probeInteractions(browser, {
        url: base + query, ready: null, submitForms: false, record: async () => {}, until,
        scanOpened: async (probe) => {
          const found = await probe.evaluate(() => window.axe.run({ include: window.__opened }, { runOnly: ["button-name"] }).then((result) => result.violations.flatMap(({ nodes }) => nodes.map(({ html }) => html))));
          unnamed.push(...found);
        },
      });
      return { stats, unnamed };
    } finally {
      await browser.close();
    }
  };
  const [todoBad, todoGood] = [await todoRun("todo"), await todoRun("todo?good")];
  assert.equal(todoBad.stats.typed, 1, "One entry is typed into the to-do field");
  assert.ok(todoBad.unnamed.some((html) => html.includes("destroy")), "The delete button the entry brings has no name");
  assert.equal(todoGood.stats.typed, 1);
  assert.deepEqual(todoGood.unnamed, [], "A named delete button is not reported");
  // Once the time set aside for presses has run out, no new control is pressed and the rest count as untried.
  const outOfTime = await todoRun("", Date.now());
  assert.equal(outOfTime.stats.outOfTime, true);
  assert.equal(outOfTime.stats.controls, 0, "No control is pressed after the time for presses");
  assert.ok(outOfTime.stats.untried > 0, "The controls left are counted as untried");

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<title>Fields</title><style>body{margin:0}input{position:absolute;left:40px;top:40px;width:200px;height:30px;border:0;font:20px monospace;color:#000}
      button{position:absolute;left:200px;top:42px;width:30px;height:26px;border:0;background:#0a0}</style><input value="private words"><button></button>`);
    const entry = { number: 1, result: "pass" } as NavStep;
    await captureStep(page, entry, { locator: page.locator("input"), run: { runId: "mask" } as Run, report: join(temporary, "mask.json") });
    const { width, height, pixels } = decodePng(await readFile(join(temporary, entry.elementScreenshot!)));
    let dark = 0, icon = 0;
    for (let index = 0; index < width * height * 3; index += 3) {
      const [red, green, blue] = pixels.subarray(index, index + 3);
      if (red < 90 && green < 90 && blue < 90) dark++;
      if (red === 0 && green === 170 && blue === 0) icon++;
    }
    assert.equal(dark, 0, "Typed text must not appear in a screenshot");
    assert.ok(icon > 500, "A button on top of a field must stay visible");
    assert.equal(await page.locator("input").evaluate((element) => getComputedStyle(element).color), "rgb(0, 0, 0)", "The page keeps its own style");

    // sr-no-bypass needs a page with several links and no structure.
    const { scanSpeech } = await import("../src/speech-scan.ts");
    const links = "<a href='/x'>One</a><a href='/y'>Two</a><a href='/z'>Three</a><a href='/v'>Four</a><a href='/w'>Five</a>";
    // A skip link that lands before the menu, with no heading or main region after it, skips nothing (W3C demo).
    for (const [body, expected] of [[links, 1], [`<a href="#content">Skip</a>${links}`, 0], [`${links}<main>Text</main>`, 0], [`${links}<h1>Title</h1>`, 0],
      [`<a href="#page">Skip</a><h1>Demo</h1><div id="page">${links}<p>News of the day</p></div>`, 1], [`<a href="#main">Skip</a>${links}<main id="main"><h1>News</h1></main>`, 0]] as const) {
      await page.setContent(`<html lang="en"><title>Bypass check</title><body>${body}</body></html>`);
      assert.equal((await scanSpeech(page)).findings.filter(({ rule }) => rule === "sr-no-bypass").length, expected);
    }
  } finally {
    await browser.close();
  }
  console.log("Verified interaction checks, blocked side effects, and private screenshots.");
} finally {
  server.closeAllConnections();
  server.close();
  await rm(temporary, { recursive: true, force: true });
}
