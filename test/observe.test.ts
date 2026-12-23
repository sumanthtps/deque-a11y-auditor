import assert from "node:assert/strict";
import { test } from "node:test";
import { observe } from "../src/audit.ts";

// A fake clock: each wait moves time on instead of sleeping.
function clock() {
  let time = 0;
  return { now: () => time, wait: async (ms: number) => { time += ms; } };
}

test("listening stops once speech has started and gone quiet, instead of waiting out the timeout", async () => {
  const { now, wait } = clock();
  const log: string[][] = [[], [], ["Menu, button"], ["Menu, button"], ["Menu, button"]];
  let reads = 0;
  const result = await observe(() => log[Math.min(reads++, log.length - 1)], (phrases: string[]) => phrases.includes("Save, button"), 6000, { quietMs: 1500, now, wait });
  assert.equal(result.matches, false);
  assert.equal(result.settledEarly, true);
  assert.ok(now() < 2500, `stopped after ${now()} ms, not 6000`);
});

test("silence before any speech does not end listening early, and a match ends it at once", async () => {
  const { now, wait } = clock();
  const silent = await observe((): string[] => [], () => false, 3000, { quietMs: 500, now, wait });
  assert.equal(silent.settledEarly, false);
  assert.ok(now() >= 3000);
  const second = clock();
  let reads = 0;
  const heard = await observe(() => (reads++ > 1 ? ["Save, button"] : []), (phrases: string[]) => phrases.includes("Save, button"), 6000, { quietMs: 500, now: second.now, wait: second.wait });
  assert.equal(heard.matches, true);
  assert.ok(second.now() <= 250);
});

test("a status step keeps listening until its message is on the page, so a late announcement is heard", async () => {
  const { now, wait } = clock();
  // "Saving" is spoken at once; the message appears at 2.5 s and is announced at 3 s.
  const read = () => (now() >= 3000 ? ["Saving", "Saved your search"] : ["Saving"]);
  const result = await observe(read, (phrases: string[]) => phrases.includes("Saved your search"), 8000, { quietMs: 2000, now, wait, ready: async () => now() >= 2500 });
  assert.equal(result.matches, true, `stopped at ${now()} ms before the message was spoken`);
  const second = clock();
  const never = await observe(() => ["Saving"], () => false, 8000, { quietMs: 2000, now: second.now, wait: second.wait, ready: async () => second.now() >= 2500 });
  assert.equal(never.settledEarly, true);
  assert.ok(second.now() >= 4500 && second.now() < 5000, `waited 2 s after the message appeared, stopped at ${second.now()} ms`);
});

test("VoiceOver audits default to WebKit on macOS, and every other run to Chromium", async () => {
  const { defaultBrowser } = await import("../src/audit.ts");
  assert.equal(defaultBrowser({ platform: "darwin" }), "webkit");
  assert.equal(defaultBrowser({ platform: "darwin", browserOnly: true }), "chromium");
  assert.equal(defaultBrowser({ platform: "darwin", readerKind: "virtual" }), "chromium");
  assert.equal(defaultBrowser({ platform: "darwin", macDriver: "guidepup" }), "chromium");
  assert.equal(defaultBrowser({ platform: "win32" }), "chromium");
  assert.equal(defaultBrowser({ platform: "linux" }), "chromium");
});

test("optionTab sends Tab and Shift+Tab with Option, and leaves other keys alone", async () => {
  const { optionTab } = await import("../src/audit.ts");
  assert.equal(optionTab("Tab"), "Alt+Tab");
  assert.equal(optionTab("Shift+Tab"), "Alt+Shift+Tab");
  assert.equal(optionTab("Alt+Tab"), "Alt+Tab");
  assert.equal(optionTab("Enter"), "Enter");
  assert.equal(optionTab("ArrowDown"), "ArrowDown");
});

test("onlyHints treats silence and VoiceOver's usage hint alone as no announcement", async () => {
  const { onlyHints } = await import("../src/audit.ts");
  assert.equal(onlyHints([]), true);
  assert.equal(onlyHints(undefined), true);
  assert.equal(onlyHints(["You are currently on a button. To click this button, press Control-Option-Space."]), true);
  assert.equal(onlyHints(["Refresh results, button", "You are currently on a button."]), false);
  assert.equal(onlyHints(["Refresh results, button"]), false);
});

test("a step that heard only VoiceOver's usage hint listens again without pressing a state key twice", async () => {
  const { hintRetry } = await import("../src/audit.ts");
  // Tab: go back and press it again, or leave and come back when there is no earlier focus.
  assert.equal(hintRetry("Tab", "#name", "#email"), "key");
  assert.equal(hintRetry("Shift+Tab", "#email", "#name"), "key");
  assert.equal(hintRetry("Tab", null, "#name"), "focus");
  // Space on a checkbox that keeps focus: never pressed again (that would uncheck it), focus leaves and comes back.
  assert.equal(hintRetry("Space", "#shortlisted", "#shortlisted"), "focus");
  assert.equal(hintRetry("Enter", { frames: ["#app"], selector: "#bold" }, { frames: ["#app"], selector: "#bold" }), "focus");
  // A key that moved focus may have opened something that leaving would close: no retry.
  assert.equal(hintRetry("Enter", "#menu-button", "#menu-item-1"), null);
  assert.equal(hintRetry("", "#a", "#a"), null);
});

test("listening drops VoiceOver's usage hint, so a hint alone reads as silence", async () => {
  const { listen } = await import("../src/heard-tab.ts");
  const reader = (phrases: string[]) => ({ spokenPhraseLog: async () => phrases }) as unknown as Parameters<typeof listen>[0];
  assert.equal(await listen(reader(["You are currently on a checkbox. To select or deselect this checkbox, press Control-Option-Space."]), { ms: 300, quietMs: 100 }), "");
  assert.equal(await listen(reader(["checked Shortlisted only checkbox. You are currently on a checkbox."]), { ms: 300, quietMs: 100 }), "checked Shortlisted only checkbox.");
});
