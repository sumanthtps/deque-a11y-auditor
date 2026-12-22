// The checks on what a real screen reader says: at each Tab stop, after a press, and where NVDA reads.
// In any browser: what the page exposes (focused element, toggles, text placement). With --native on
// macOS or Windows: VoiceOver or NVDA itself, on planted faults that only the speech shows, and on their
// fixes, which must stay silent.
import assert from "node:assert/strict";
import axe from "axe-core";
import { chromium } from "playwright";
import { serveFolder } from "../src/aria-at.ts";
import { focusedFacts } from "../src/heard-tab.ts";
import { stateControls, stateOf, unsafeSource } from "../src/heard-press.ts";
import { placeByText, readThrough } from "../src/reading-order.ts";

const server = await serveFolder("fixtures");
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(`${server.url}heard.html`);
  await page.evaluate(axe.source);
  await page.locator("#search").focus();
  assert.deepEqual(await page.evaluate(focusedFacts).then((facts) => ({ name: facts!.name, role: facts!.role, visible: facts!.visible })), { name: "Find", role: "button", visible: "Search" });
  await page.locator("#more").focus();
  assert.equal((await page.evaluate(focusedFacts))!.states!.expanded, false);
  await page.locator("#photo").focus();
  assert.equal((await page.evaluate(focusedFacts))!.name, "IMG_2041.jpg");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  assert.equal(await page.evaluate(focusedFacts), null, "Nothing focused gives nothing");

  // Toggles to press: the disclosure and the link with a state, never a control that could send data.
  await page.evaluate(() => document.querySelector<HTMLElement>("main")!.insertAdjacentHTML("beforeend", '<button aria-pressed="false">Delete row</button>'));
  const toggles = await page.evaluate(stateControls, { limit: 10, unsafeSource });
  assert.deepEqual(toggles.map(({ selector }) => selector), ["#bold", "#more"]);
  await page.locator("#more").click();
  assert.equal(await page.locator("#more").evaluate(stateOf).then((states) => states?.expanded), true, "The redrawn button exposes its new state");

  // NVDA gives no positions: text that one element alone holds is placed, ambiguous text is not.
  await page.setContent('<main><h2>Skin care</h2><div>Cleanse</div><div>Cleanse</div><p>Ten minutes remaining</p><a href="#x">Read the guide</a></main>');
  const places = await page.evaluate(placeByText, ["heading level 2 Skin care", "Cleanse", "Ten minutes remaining", "link Read the guide", "Not on the page"]);
  assert.deepEqual(places.map((place) => Boolean(place)), [true, false, true, true, false]);
  assert.ok(places[2]!.box!.top > places[0]!.box!.top);
  await page.close();
} finally {
  await browser.close();
}

const native = process.argv.includes("--native") && ["darwin", "win32"].includes(process.platform);
if (process.argv.includes("--native") && !native) console.log("Skipped the screen reader checks, which need macOS or Windows.");
if (native) {
  const press = () => [
    { rule: "sr-message-silent", pressedTarget: "#copy", messageText: "Link copied to your clipboard", label: '"Copy link"', ref: 0 },
  ];
  try {
    for (const good of [false, true]) {
      const url = new URL(`${server.url}heard.html${good ? "?good" : ""}`);
      const run = await readThrough({ url, target: url.href, source: `results/heard-${good ? "good" : "faulty"}.json`, limit: 40, tabStops: 20, presses: press(), stateLimit: 5 });
      const found = run.checks.filter(({ foundBy }) => /Tab stop|after a press/.test(foundBy ?? "")).map(({ id, selector }) => `${id} ${JSON.parse(selector!)[0]}`).sort();
      console.log(`${run.screenReader} on the ${good ? "fixed" : "faulty"} page: ${run.readerSetup ? JSON.stringify(run.readerSetup) : "no setup"}`);
      for (const stop of run.tabHeard ?? []) console.log(`  Tab ${stop.target}: ${stop.speech}${stop.retried ? " (pressed again)" : ""}`);
      for (const item of run.pressHeard ?? []) console.log(`  Press ${item.target}: ${item.speech}${item.verdict ? ` -> ${item.verdict}` : ""}`);
      console.log(`  Findings: ${JSON.stringify(found)}`);
      assert.notEqual(run.result, "blocked", run.errors.join(" "));
      assert.ok(run.readerSetup?.readerVersion, "The reader's version is recorded");
      const copy = run.pressHeard!.find(({ target }) => target === "#copy")!;
      if (good) {
        assert.deepEqual(found, [], "The fixed page gives no finding from what was heard");
        assert.equal(copy.verdict, "announced", "The message in a live region was announced, so the scan's guess would be dropped");
      } else {
        for (const expected of ["sr-role-in-name #submit", "sr-label-not-heard #search", "sr-developer-text #photo", "sr-change-not-heard #more"]) assert.ok(found.includes(expected), `${expected} in ${JSON.stringify(found)}`);
        const others = found.filter((item) => !["sr-role-in-name #submit", "sr-label-not-heard #search", "sr-developer-text #photo", "sr-change-not-heard #more", "sr-state-not-heard #bold"].includes(item));
        assert.deepEqual(others, [], "Nothing else on the faulty page");
        assert.equal(copy.verdict, "silent", "The message outside a live region was not announced");
      }
    }
  } finally {
    server.close();
  }
} else {
  server.close();
}
console.log("Verified the checks on what the screen reader says.");
