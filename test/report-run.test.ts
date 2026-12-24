import assert from "node:assert/strict";
import { test } from "node:test";
import { drawReadingMap } from "../src/focus-map.ts";
import { nearFile, pagesOf, readerEvidence, speechBySelector, speechSection, videoParts, videoSection, screenshotSection } from "../src/report-run.ts";
import { screenshotSetting } from "../src/run-media.ts";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeIssueReport } from "../src/issue-report.ts";
import { issueList } from "../src/issues.ts";
import type { Run, RunEntry } from "../src/types.ts";

const run = (more: Partial<Run>): Run => ({ checks: [], navigation: [], errors: [], ...more }) as Run;

test("run screenshots are on by default and A11Y_SCREENSHOTS=off turns them off", () => {
  assert.equal(screenshotSetting({}), true);
  assert.equal(screenshotSetting({ A11Y_SCREENSHOTS: "OFF" }), false);
  assert.throws(() => screenshotSetting({ A11Y_SCREENSHOTS: "maybe" }), /on or off/);
});

test("files beside the report are linked only from inside its folder", () => {
  assert.equal(nearFile("page-1-screenshots/run/01-page.jpg"), "page-1-screenshots/run/01-page.jpg");
  for (const bad of ["../secret.png", "/etc/passwd", "javascript:alert(1)", "file:///x.png", "", null]) assert.equal(nearFile(bad), "", String(bad));
});

const scan = run({ case: "/home", tabStops: ["Save, button"], video: { file: "page-1-video.webm", captionsFile: "x.vtt", chaptersFile: "y.vtt", lengthMs: 3000, bytes: 2000, size: { width: 960, height: 540 }, fps: 10, blurred: false, captions: [{ start: 0, end: 1000, text: "Heard: Save" }], chapters: [{ start: 0, end: 3000, text: "Opening the page" }], byStep: false },
  clips: [{ kind: "presses", label: "Pressing buttons", file: "page-1-presses-video.webm", lengthMs: 2000, bytes: 1000, chapters: [] }],
  screenshots: [{ kind: "page", label: "/home: the page as it loaded", file: "page-1-screenshots/run/01-page.jpg" }, { kind: "opened", label: "/home: after pressing <Menu>", file: "../outside.jpg" }] });
const spoken = run({ case: "/home read by VoiceOver", page: "/home", screenReader: "voiceover",
  heard: [{ text: "Welcome, heading level 1", jump: false, number: 1, placed: true, box: { left: 10, top: 20, right: 200, bottom: 50 } }, { text: `A very long statement ${"word ".repeat(80)}end of statement`, jump: true, number: 2, placed: true }, { text: "Save, button", jump: false, number: 3, placed: false }],
  tabHeard: [{ target: "#save", role: "button", name: "Save", speech: "Save, button, You are currently on a button. To click this button, press Control-Option-Space." }],
  pressHeard: [{ target: "#menu", label: '"Menu"', outcome: "pressed", verdict: "silent", speech: "Menu, button" }],
  readingMap: { image: "spoken-1-screenshots/reading-order-map.png", width: 1280, height: 900, total: 3, placed: 2, reader: "VoiceOver", placedBy: "reader-boxes" },
  clips: [{ kind: "reader", label: "VoiceOver reads the page", file: "spoken-1-reader-video.webm", lengthMs: 5000, bytes: 3000, chapters: [{ start: 0, end: 2000, text: "Reads from the top" }, { start: 2000, end: 5000, text: "Tab stops" }] }] });
const entries: RunEntry[] = [{ run: scan, source: "page-1.json" }, { run: spoken, source: "spoken-1.json" }];

test("each page is paired with the screen reader's read-through of it, and its statements are found by selector", () => {
  const pages = pagesOf(entries);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].spoken?.run, spoken);
  const said = speechBySelector(entries);
  assert.equal(said.get("#save")?.[0].speech, spoken.tabHeard![0].speech, "the whole statement, not cut short");
  assert.equal(said.get("#menu")?.[0].when, "after it was pressed");
});

test("the speech section keeps every word and marks items that could not be placed", () => {
  const html = speechSection(pagesOf(entries));
  assert.match(html, /word word word word word word word word word word word word word word word word end of statement/);
  assert.match(html, /Not placed/);
  assert.match(html, /Read out of order/);
  assert.match(html, /2 of 3 items are numbered/);
  assert.match(html, /To click this button, press Control-Option-Space\./);
  const words = readerEvidence(run({ ...spoken, screenReader: "nvda", readingMap: { ...spoken.readingMap!, placedBy: "words", reader: "NVDA" } }), { id: "x", title: "/home" });
  assert.match(words, /NVDA gives no positions, so each item was put on the page by matching its words/);
  // No reader: what the browser gives a screen reader, said plainly.
  assert.match(speechSection(pagesOf([{ run: scan, source: "page-1.json" }])), /No screen reader read this page[\s\S]*Save, button/);
});

test("the whole run plays as one list: the scan, the press window, then the screen reader", () => {
  const parts = videoParts(pagesOf(entries));
  assert.deepEqual(parts.map((part) => part.file), ["page-1-video.webm", "page-1-presses-video.webm", "spoken-1-reader-video.webm"]);
  assert.match(parts[0].captions, /^data:text\/vtt;base64,/, "captions are inline: a file next to the report is blocked by the browser");
  const html = videoSection(parts);
  assert.match(html, /3 parts, 0:10 in all/);
  assert.match(html, /id="run-parts" type="application\/json"/);
  assert.match(videoSection([], { off: true }), /A11Y_VIDEO=off/);
});

test("screenshots are grouped by page and a path outside the report folder is dropped", () => {
  const html = screenshotSection(pagesOf(entries));
  assert.match(html, /1 picture:/);
  assert.doesNotMatch(html, /outside\.jpg/);
  assert.match(screenshotSection([], { off: true }), /A11Y_SCREENSHOTS=off/);
});

test("the reading map numbers each placed item without numbers covering each other", () => {
  const image = { width: 400, height: 200, pixels: Buffer.alloc(400 * 200 * 3, 255) };
  const box = (left: number, top: number) => ({ left, top, right: left + 30, bottom: top + 20 });
  drawReadingMap(image, [{ number: 1, box: box(10, 40) }, { number: 2, box: box(12, 42) }, { number: 3, box: null }, { number: 4, box: box(200, 100), jump: true }]);
  // The jump's frame is red.
  const at = (x: number, y: number) => [...image.pixels.subarray((y * 400 + x) * 3, (y * 400 + x) * 3 + 3)];
  assert.deepEqual(at(198, 110), [208, 28, 28]);
  // Something was drawn above both of the first two boxes, in different places.
  const dark = (x0: number, x1: number, y0: number, y1: number) => { let count = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (at(x, y)[0] < 60) count++; return count; };
  assert.ok(dark(0, 30, 10, 40) > 0 && dark(30, 60, 10, 42) > 0);
});

test("each read-through can be stepped through item by item, with its place on the map and a transcript to download", () => {
  const html = readerEvidence(spoken, { id: "speech-1", title: "/home" });
  const data = JSON.parse(/<script type="application\/json" class="step-data">([\s\S]*?)<\/script>/.exec(html)![1]);
  assert.equal(data.steps.length, 3);
  assert.deepEqual(data.steps[0].box, { left: 10, top: 20, right: 200, bottom: 50 });
  assert.equal(data.steps[2].box, null, "an item with no place has no frame");
  assert.match(html, /class="step-prev"[\s\S]*class="step-play"[\s\S]*class="step-next"/);
  assert.match(html, /Download what VoiceOver said \(text\)/);
  assert.match(html, /<span class="map-focus" hidden><\/span>/);
  assert.match(html, /data-rows="speech-1"/);
});

test("the issue report lists each checkpoint with its worst result and its issues, and has a table view with a CSV download", async () => {
  const folder = await mkdtemp(join(tmpdir(), "report-run-"));
  const check = { id: "button-name", rule: { id: "button-name", help: "Buttons must have discernible text", severity: "Critical" }, checkpoint: "4.1.2.a", result: "fail", selector: JSON.stringify(["#save"]), foundBy: "axe-core", summary: "No name." };
  const page = run({ ...scan, checks: [check] as never, checkpoints: [{ id: "4.1.2.a", title: "Name, Role, Value", result: "fail", checks: 1 }, { id: "2.4.3.a", title: "Focus Order", result: "manual-required", checks: 0 }, { id: "button-name", title: "axe rule", result: "fail", checks: 1 }] });
  const list: RunEntry[] = [{ run: page, source: join(folder, "page-1.json") }, { run: spoken, source: join(folder, "spoken-1.json") }];
  await writeIssueReport(join(folder, "index.html"), { title: "Issues", issues: issueList(list), entries: list });
  const html = await readFile(join(folder, "index.html"), "utf8");
  assert.match(html, /<section id="checkpoints"[\s\S]*4\.1\.2\.a Name, Role, Value[\s\S]*Failed[\s\S]*href="#issue-1"/);
  assert.match(html, /1 checkpoint that need a person|1 checkpoint that needs a person/);
  assert.doesNotMatch(html, /<th scope="row">button-name/, "only Deque checkpoints are listed");
  assert.match(html, /id="view-table"[\s\S]*id="export-csv"/);
  const rows = JSON.parse(/<script id="issue-rows" type="application\/json">([\s\S]*?)<\/script>/.exec(html)![1]);
  assert.equal(rows[0].said, `VoiceOver: ${spoken.tabHeard![0].speech}`, "the table carries the whole statement the reader said");
});
