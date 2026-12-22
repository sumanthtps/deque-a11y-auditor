import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { runAudit } from "../src/audit.ts";
import { writeJson } from "../src/files.ts";
import type { Page } from "playwright";
import type { Check, Reader, Step } from "../src/types.ts";
import { portOf } from "./helpers.ts";

const html = (body: string) => `<!doctype html><html lang="en"><title>Accuracy fixture</title>${body}</html>`;
const routes: Record<string, string> = {
  "/focus": html(`<button autofocus id="first">Start</button><button id="transient">Transient</button>
    <button id="danger">Unintended activation</button><p id="effect" hidden>Activated</p>
    <script>
      transient.addEventListener("focus", () => setTimeout(() => danger.focus(), 60));
      danger.addEventListener("click", () => effect.hidden = false);
    </script>`),
  "/frame": html(`<button autofocus>Start</button><iframe title="Fixture" id="outer" src="/shadow"></iframe>`),
  "/shadow": html(`<div id="host"></div><script>host.attachShadow({mode:"open"}).innerHTML='<button id="shadow">Shadow button</button>'</script>`),
  "/speech": html(`<button autofocus id="button">Save</button><p id="status" role="status">Report saved.</p>
    <script>button.addEventListener("click", () => statusNode().replaceChildren("Report saved."));
    function statusNode(){return document.querySelector('#status')}</script>`),
  "/widget": html(`<style>:focus-visible{outline:3px solid blue}</style>
    <button autofocus id="open">Open</button><dialog id="modal"><button id="close">Close</button></dialog>
    <input id="email" aria-describedby="error" aria-invalid="true"><p id="error">Enter a work email.</p>
    <script>openControl().addEventListener("click",()=>modal.showModal()); closeControl().addEventListener("click",()=>modal.close());
    function openControl(){return document.querySelector('#open')} function closeControl(){return document.querySelector('#close')}</script>`),
};
const server = createServer((request, response) => {
  const path = request.url ?? "";
  if (!Object.hasOwn(routes, path)) response.writeHead(404).end();
  else response.writeHead(200, { "Content-Type": "text/html" }).end(routes[path]);
});
await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
const temporary = await mkdtemp(join(tmpdir(), "deque-accuracy-"));
const browser = await chromium.launch();
const address = `http://127.0.0.1:${portOf(server)}`;

// A reader that only logs what the test says it heard.
function simulatedReader({ brokenAfterProbe = false } = {}): Reader {
  let speech: string[] = [];
  let probes = 0;
  return {
    name: "simulated",
    driver: "simulated test source",
    async start() {},
    async stop() {},
    captureKind: "simulated events",
    async clearSpokenPhraseLog() { speech = []; },
    async spokenPhraseLog() { return speech; },
    async press(page: Page, key: string) {
      await page.keyboard.press(key);
      if (await page.title() === "Speech check") {
        if (++probes > 1 && brokenAfterProbe) return;
        speech = [await page.locator(":focus").innerText()];
      } else if (!brokenAfterProbe) speech = ["Report saved."];
      else speech = ["Report unrelated to this control."];
    },
  };
}

async function run(name: string, route: string, steps: Step[], reader: Reader | null = null) {
  const plan = { name, steps };
  const saved = await writeJson(join(temporary, `${name}.json`), plan);
  const settings = {
    case: saved, url: address + route, report: join(temporary, `${name}-out.json`),
    "browser-only": !reader, "focus-ms": "600", "settle-ms": "180", "speech-ms": "650", "status-ms": "650",
  };
  return (await runAudit(settings, { open: async () => ({ browser, reader }), close: async () => {} })).report;
}

try {
  const unsafe = await run("transient", "/focus", [
    { key: "Tab", focus: "#transient" },
    { key: "Enter", focus: "#danger", keyboard: { selector: "#effect" } },
  ]);
  assert.equal(unsafe.result, "fail");
  assert.equal(unsafe.navigation.length, 1, "A transiently focused target must not trigger the next Enter");
  assert.ok(unsafe.checks.some((check: Check) => check.step === 2 && check.result === "blocked"));

  const scoped = await run("scoped", "/frame", [{ key: "Tab", focus: { frames: ["#outer"], selector: "#shadow" } }]);
  assert.equal(scoped.checks[0].result, "pass");

  const repeated = await run("repeat", "/speech", [
    { key: "Enter", preFocus: "#button", focus: "#button", status: { selector: "#status", message: "Report saved.", live: "polite" } },
    { key: "Enter", focus: "#button", status: { selector: "#status", message: "Report saved.", live: "polite" } },
  ], simulatedReader());
  assert.equal(repeated.result, "incomplete", "Status and focus without control coverage should not pass");
  assert.deepEqual(repeated.checks.filter(({ id }) => id === "4.1.3.a").map(({ result }) => result), ["pass", "pass"]);

  const interrupted = await run("interruption", "/speech", [
    { key: "Enter", preFocus: "#button", focus: "#button", control: {
      name: ["Save"], role: ["button"], semantics: { role: "button", name: "Save" },
    } },
    { key: "Tab", focus: "#button" },
  ], simulatedReader({ brokenAfterProbe: true }));
  assert.equal(interrupted.result, "runner-error");
  assert.equal(interrupted.navigation.length, 1);
  assert.ok(interrupted.checks.every(({ result }) => result !== "fail"), "Reader loss must not create a product failure");

  const widget = await run("widget", "/widget", [
    { key: "Enter", preFocus: "#open", focus: "#close", keyboard: { selector: "#modal" }, visibleFocus: { minOutlineWidth: 2 } },
    { key: "Escape", focus: "#open", noTrap: { within: "#modal" } },
    { key: "Tab", focus: "#email", error: { field: "#email", message: "#error", text: "Enter a work email." } },
  ]);
  for (const id of ["2.1.1.a", "2.4.7.a", "2.1.2.a", "3.3.1.b"]) {
    assert.equal(widget.checkpoints!.find((check) => check.id === id)!.result, "pass");
  }
  console.log("Verified stable focus, guarded actions, nested focus, repeat announcements, reader interruption, and scoped keyboard checks.");
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(temporary, { recursive: true, force: true });
}
