import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { readJson } from "../src/files.ts";
import { keyboardPass } from "../src/keyboard.ts";
import { speechRules } from "../src/speech-rules.ts";
import type { Run } from "../src/types.ts";
import { portOf } from "./helpers.ts";

const fixture = await readFile(new URL("../fixtures/keyboard.html", import.meta.url));
const server = createServer((_request, response) => response.writeHead(200, { "Content-Type": "text/html" }).end(fixture));
await once(server.listen(0, "127.0.0.1"), "listening");
const base = `http://127.0.0.1:${portOf(server)}/`;
const temporary = await mkdtemp(join(tmpdir(), "deque-keyboard-"));
async function discover(name: string, query: string, ...options: string[]) {
  const report = join(temporary, `${name}.json`);
  const child = spawn(process.execPath, ["src/discover.ts", "--url", base + query, "--report", report, "--keep-cookies", ...options], { stdio: "inherit" });
  await once(child, "close");
  return (await readJson<Run[]>(report))[0];
}
const keyboard = (run: Run) => run.checks.filter(({ id }) => id.startsWith("kb-"));
const browser = await chromium.launch();
try {
  const [bad, good, still] = await Promise.all([discover("bad", "", "--interact"), discover("good", "?good", "--interact"), discover("still", "")]);
  const found = (run: Run) => [...new Set(keyboard(run).map(({ id }) => id))].sort();
  const passive = ["kb-disabled-stop", "kb-focus-hidden", "kb-focus-order", "kb-focus-thrown", "kb-no-indicator", "kb-no-key-handler", "kb-not-reachable", "kb-shortcut", "kb-static-stop"];
  // Seeded on the practice site, which npm run selftest checks.
  const practiceSite = ["kb-reflow-order", "kb-skip-link", "kb-no-indicator-forced-colors", "kb-tooltip-focus", "kb-sr-shortcut"];
  const active = ["kb-character-shortcut", "kb-escape", "kb-first-focus", "kb-focus-escapes", "kb-focus-lost", "kb-focus-return", "kb-hover-only"];
  assert.deepEqual(found(still), passive);
  assert.deepEqual(found(bad), [...passive, ...active].sort());
  assert.deepEqual(keyboard(good).map(({ id, summary }) => `${id}: ${summary}`), [], "The corrected page must be silent");
  const reach = keyboard(bad).filter(({ id }) => id === "kb-not-reachable");
  assert.deepEqual(reach.map(({ result, selector }) => [result, selector]).sort(), [["fail", '["#unfocusable"]'], ["needs-review", '["#removed"]']]);
  assert.equal(keyboard(bad).find(({ id }) => id === "kb-no-indicator")!.selector, '["#plain"]');
  assert.equal(keyboard(bad).find(({ id }) => id === "kb-focus-thrown")!.selector, '["#thrown"]', "A link that blurs itself on focus is a focus failure, not the end of the page");

  const visit = async (query: string) => {
    const page = await browser.newPage();
    await page.goto(base + query);
    const result = await keyboardPass(page);
    await page.close();
    return result;
  };
  const [trap, covered, popup, sticky, consent] = await Promise.all(["?trap", "?covered", "?popup", "?sticky", "?consent"].map(visit));
  assert.equal(trap.end, "stuck");
  assert.ok(trap.findings.some(({ rule }) => rule === "kb-trap"));
  assert.ok(!trap.findings.some(({ rule }) => rule === "kb-not-reachable"), "An unfinished pass cannot say what was missed");
  assert.deepEqual(covered.findings.map(({ rule }) => rule), ["kb-focus-covered"]);
  assert.equal(covered.findings[0].result ?? "needs-review", "needs-review", "The site's own fixed bar over a control is a finding");
  assert.deepEqual(consent.findings.map(({ rule, result }) => `${rule} ${result}`), ["kb-focus-covered advisory"], "A consent notice left open is one note, not a fault of the page");
  assert.match(consent.findings[0].summary, /cookie or consent notice/);
  assert.ok(!sticky.findings.some(({ rule }) => rule === "kb-focus-covered"), "Links in a sticky header, and wrapped links after a smooth scroll, are not covered");
  assert.ok(popup.findings.some(({ rule }) => rule === "kb-change-on-focus"));
  assert.deepEqual(new Set([...passive, ...active, "kb-trap", "kb-focus-covered", "kb-change-on-focus", ...practiceSite]), new Set(Object.keys(speechRules).filter((rule) => rule.startsWith("kb-"))), "Every keyboard rule needs a seeded fault");
  console.log("Verified the keyboard pass, dialog rules, and focus handling.");
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
  await rm(temporary, { recursive: true, force: true });
}
