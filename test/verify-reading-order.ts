import assert from "node:assert/strict";
import axe from "axe-core";
import { chromium } from "playwright";
import { contentItems, findJumps } from "../src/order.ts";
import { readPage, readingFindings, silentItems } from "../src/reading-order.ts";
import { createReader, parseCursor } from "../src/screen-readers.ts";
import { messageOf } from "../src/files.ts";
import type { OrderItem } from "../src/order.ts";
import type { Page } from "playwright";
import type { Reader } from "../src/types.ts";

const item = (text: string, left: number, top: number, width = 100, height = 20, more: Partial<OrderItem> = {}): OrderItem => ({ text, phrase: text, box: { left, top, right: left + width, bottom: top + height }, ...more });
const jumps = (items: OrderItem[]) => findJumps(items).map(({ item: { text } }) => text);
assert.deepEqual(jumps([item("Moisturise", 800, 100), item("Exfoliate", 400, 100), item("Cleanse", 0, 100)]), ["Exfoliate", "Cleanse"]);
assert.deepEqual(jumps([item("Step two", 0, 200), item("Step one", 0, 100)]), ["Step one"]);
assert.deepEqual(jumps([item("Left top", 0, 100), item("Left bottom", 0, 400), item("Right top", 400, 100)]), [], "The next column is a normal move");
assert.deepEqual(jumps([item("Right", 400, 100, 100, 20, { rtl: true }), item("Left", 0, 100, 100, 20, { rtl: true })]), [], "Right-to-left pages read the other way");
assert.deepEqual(jumps([item("Content", 0, 300), item("Fixed bar", 0, 0, 100, 20, { pinned: true }), item("More", 0, 340)]), []);
assert.deepEqual(contentItems([item("main", 0, 0, 500, 500), item("Heading", 0, 0), item("main", 0, 0, 500, 500, { phrase: "end of main" })]).map(({ text }) => text), ["Heading"]);

assert.deepEqual(jumps([item("banner", 0, 200), item("Skip to main content link", 0, 100), item("Main Menu navigation", 0, 400), item("About button", 0, 130), item("1 of 2", 500, 130), item("Help link", 200, 130)]), [], "Announcements of structure have no place in the order");
assert.deepEqual(jumps([item("Main points", 0, 200), item("List of steps", 0, 100)]), ["List of steps"], "Text that mentions a structure is still content");
assert.deepEqual(parseCursor("Next button\u001f1,2,3,4\u001fNext button"), { text: "Next button", phrase: "Next button", app: "", box: { left: 1, top: 2, right: 3, bottom: 4 } });
assert.deepEqual(parseCursor("missing value\u001fmissing value,missing value,missing value,missing value\u001fend of list"), { text: "end of list", phrase: "end of list", app: "", box: null });
assert.deepEqual(parseCursor("\u001f\u001f"), { text: "", phrase: "", app: "", box: null });
assert.equal(parseCursor("missing value, edit text blank\u001f\u001f\u001fMacintosh HD:Applications:Google Chrome for Testing.app:").text, "edit text blank");
assert.equal(parseCursor("x\u001f\u001f\u001fMacintosh HD:Applications:Google Chrome for Testing.app:").app, "Google Chrome for Testing");
// Reading stops as soon as another app is in front.
const stray = { clearSpokenPhraseLog() {}, async cursorNext() {}, async cursorItem() { return { text: "Private window", phrase: "", app: "Notes", box: null }; } };
const blank = { evaluate: async () => {}, bringToFront: async () => {}, locator: () => ({ focus: async () => {} }) };
await assert.rejects(readPage(blank as unknown as Page, stray as unknown as Reader), (error) => /nothing it read was saved/.test(messageOf(error)) && !messageOf(error).includes("Private"));

const silent = await chromium.launch();
try {
  const page = await silent.newPage();
  await page.setContent(`<title>Silent items</title><p id="a">Start</p><p id="b">Read the <a id="policy" href="/p">policy</a> before you begin</p><p id="c">Missed warning</p>
    <div aria-hidden="true"><button id="mute">Mute</button></div><button id="inbox">Inbox <span id="badge">3</span></button><button id="blank" style="width:30px;height:30px"></button>
    <button id="save"><svg width="20" height="20"></svg>Save</button><svg id="chart" width="60" height="40"></svg><p id="d">End</p><p id="e">After the last item</p>`);
  await page.evaluate(axe.source);
  const find = (spoken: [string, string][], whole: boolean) => page.evaluate(([source, list, all]: [string, [string, string][], boolean]) => {
    window.__readElements = list.map(([id]) => document.getElementById(id));
    return new Function(`return (${source})`)()({ heard: list.map(([, text], index: number) => ({ index, text })), whole: all })
      .map(({ kind, index, hidden }: { kind: string; index: number; hidden?: boolean }) => `${kind} ${window.__readElements[index]!.id}${hidden ? " hidden" : ""}`);
  }, [silentItems.toString(), spoken, whole] as [string, [string, string][], boolean]);
  const spoken: [string, string][] = [["a", "Start"], ["b", "Read the"], ["policy", "policy link"], ["b", "before you begin"], ["inbox", "Inbox button"], ["blank", "button"], ["save", "Save button"], ["d", "End"]];
  assert.deepEqual(await find(spoken, false), ["control mute hidden", "unnamed blank", "text c", "text badge", "image chart"], "Only what was seen and not spoken is reported");
  assert.deepEqual((await find(spoken, true)).at(-2), "text e", "After a complete read-through, the rest of the page counts too");
  assert.deepEqual(await find([...spoken.filter(([id]) => !["inbox", "blank"].includes(id)), ["c", "Missed warning"], ["mute", "Mute button"], ["inbox", "Inbox 3 button"], ["blank", "Close button"], ["chart", "Results chart image"]], false), [], "Everything was announced");
  // A read-through cut short at the item limit: an item late in the code (a sticky bar or a sidebar) read early
  // must not make the unread rest of the page count as passed. MDN's heading and main text were reported this way.
  assert.deepEqual(await find([["e", "After the last item"], ["a", "Start"], ["b", "Read the"], ["policy", "policy link"]], false), [], "Only the part before the item the reader stopped at counts");
  await page.setContent('<title>Fields</title><p id="a">Start</p><div id="row">Name: <input id="name"></div><label>Email <input id="email"></label><input id="agree" type="checkbox"><p id="license">Made by <b id="us">us</b></p><p id="d">End</p>');
  await page.evaluate(axe.source);
  const fields: [string, string][] = [["a", "Start"], ["row", "Name:"], ["none", "edit text blank"], ["email", "Email edit text"], ["none", "unticked Tick box"], ["license", "Made by"], ["d", "End"]];
  assert.deepEqual(await find(fields, false), ["unnamed name", "unnamed agree", "text us"], "Fields without a position are matched by role and order");
  // A reader that cannot move past an element (VoiceOver in the W3C demo's nested layout tables) has not reached the
  // end of the page, so the text below is not reported as passed over.
  const stuckAt = async (ids: string[]) => {
    let at = 0;
    const where = async () => {
      const id = ids[Math.min(at, ids.length - 1)];
      return page.evaluate((name) => {
        const element = document.getElementById(name)!;
        const { left, top, right, bottom } = element.getBoundingClientRect();
        return { text: element.textContent!.trim(), phrase: "", app: "Google Chrome", box: { left, top, right, bottom } };
      }, id);
    };
    const fake = { clearSpokenPhraseLog: async () => {}, cursorNext: async () => { at++; }, cursorItem: where };
    return (await readPage(page, fake as unknown as Reader, { limit: 20 })).end;
  };
  const long = "This paragraph is long enough that a person reading the page would expect a screen reader to reach it. ".repeat(3);
  await page.setContent(`<title>Stuck</title><p id="p1">First</p><table><tr><td><table><tr><td id="p2">Cell the reader cannot leave</td></tr></table></td></tr></table><p>${long}</p><p>${long}</p>`);
  assert.equal(await stuckAt(["audit-reading-start", "p1", "p2"]), "stuck", "Much unread text below the last item means the reader got stuck");
  await page.setContent('<title>End</title><p id="p1">First</p><p id="p2">Last words on the page</p>');
  assert.equal(await stuckAt(["audit-reading-start", "p1", "p2"]), "end-of-page", "With nothing below, the reader reached the end");
} finally {
  await silent.close();
}

const native = process.argv.includes("--native") && ["darwin", "win32"].includes(process.platform);
if (process.argv.includes("--native") && !native) console.log("Skipped the screen reader read-through, which needs macOS or Windows.");
if (native) {
  const reader = await createReader(process.platform, "applescript");
  const positions = reader.positions !== false;
  const browser = await chromium.launch({ headless: false });
  const step = (text: string, style = "") => `<div style="${style}">${text}</div>`;
  const pages = {
    faulty: ["Moisturise", "Exfoliate", "Cleanse"].map((text) => step(text, "float:right;width:33%")).join("") + '<p style="clear:both" aria-hidden="true">Ten minutes remaining</p><div aria-hidden="true"><button>Mute</button></div><button style="width:40px;height:24px"></button><p>The end</p>',
    corrected: `<div style="display:flex">${["Cleanse", "Exfoliate", "Moisturise"].map((text) => step(text, "width:33%")).join("")}</div><p>Ten minutes remaining</p><button>Mute</button><button>Inbox <span>3</span></button><p>The end</p>`,
  };
  // VoiceOver gives positions. NVDA gives text only, so its items are placed by their words, which still finds the reversed row.
  const expected = [["sr-reading-jump", 2], ["sr-control-not-read", 1], ["sr-read-without-name", 1], ["sr-text-not-read", 1]];
  try {
    await reader.start();
    for (const [name, body] of Object.entries(pages)) {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><html lang="en"><title>Reading ${name}</title><main><h1>Skin care</h1>${body}</main></html>`);
      const { items, end } = await readPage(page, reader, { limit: 30 });
      const { findings } = await readingFindings(page, items, end, { readerName: positions ? "VoiceOver" : "NVDA", positions });
      const heard = items.map(({ text }) => text).join(" | ");
      console.log(`${reader.name} read the ${name} page: ${heard}`);
      console.log(`  findings: ${JSON.stringify(findings.map(({ rule, count, summary }) => [rule, count, summary]))}`);
      assert.equal(end, "end-of-page", heard);
      assert.match(heard, name === "faulty" ? /Moisturise.*Exfoliate.*Cleanse.*The end/ : /Cleanse.*Exfoliate.*Moisturise.*Ten minutes remaining.*The end/);
      assert.deepEqual(findings.map(({ rule, count }) => [rule, count]), name === "faulty" ? expected : [], heard);
      await page.close();
    }
  } finally {
    await reader.stop();
    await browser.close();
  }
}
console.log(`Verified reading order${native ? ` with ${process.platform === "win32" ? "NVDA" : "VoiceOver"}` : ""}.`);
