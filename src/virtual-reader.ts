// Guidepup's Virtual Screen Reader: predicts what a screen reader would say from the page's
// accessibility tree, in the browser, on any operating system, in seconds. It is a fast lane for every
// pull request; real VoiceOver and NVDA stay the reference, and the accuracy run measures how far the
// prediction is from what people heard.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

import type { Page } from "playwright";
import type { Reader } from "./types.ts";

const require = createRequire(import.meta.url);
let bundle: string | null = null;

// The browser build is an ES module that ends with an export list. It is turned into one assignment,
// so the page gets window.__guidepupVirtual without loading anything from the network.
async function browserBundle() {
  if (bundle) return bundle;
  const file = require.resolve("@guidepup/virtual-screen-reader/browser.js");
  const source = await readFile(file, "utf8");
  const exports = [...source.matchAll(/export\s*\{([^}]*)\}\s*;?/g)].at(-1);
  if (!exports) throw new Error("The Virtual Screen Reader browser build has no export list.");
  const names = exports[1].split(",").map((part) => part.trim()).filter(Boolean).map((part) => {
    const [local, exported = local] = part.split(/\s+as\s+/);
    return `${JSON.stringify(exported.trim())}: ${local.trim()}`;
  });
  bundle = `${source.slice(0, exports.index)}window.__guidepupVirtual = { ${names.join(", ")} };${source.slice(exports.index + exports[0].length)}`;
  return bundle;
}

export function virtualReader(): Reader {
  let page: Page | null = null;
  async function attach(target: Page) {
    page = target;
    const started = await target.evaluate(() => Boolean(window.__guidepupVirtualStarted)).catch(() => false);
    if (started) return;
    if (!await target.evaluate(() => Boolean(window.__guidepupVirtual)).catch(() => false)) {
      await target.addScriptTag({ content: await browserBundle(), type: "module" });
      await target.waitForFunction(() => Boolean(window.__guidepupVirtual), undefined, { timeout: 10_000 });
    }
    await target.evaluate(async () => {
      await window.__guidepupVirtual.virtual.start({ container: document.body, displayCursor: false });
      // Starting reads the first item; that is not speech from the step, so it is cleared.
      await window.__guidepupVirtual.virtual.clearSpokenPhraseLog();
      window.__guidepupVirtualStarted = true;
    });
  }
  return {
    name: "virtual",
    driver: "Guidepup Virtual Screen Reader",
    captureKind: "predicted speech",
    start: async () => {},
    async stop() {
      if (page && !page.isClosed()) await page.evaluate(async () => { if (window.__guidepupVirtualStarted) await window.__guidepupVirtual.virtual.stop(); }).catch(() => {});
    },
    async clearSpokenPhraseLog() {
      await page?.evaluate(async () => { if (window.__guidepupVirtualStarted) await window.__guidepupVirtual.virtual.clearSpokenPhraseLog(); }).catch(() => {});
    },
    async spokenPhraseLog() {
      return (await page?.evaluate(() => (window.__guidepupVirtualStarted ? window.__guidepupVirtual.virtual.spokenPhraseLog() : [])).catch(() => [])) ?? [];
    },
    // The key goes to the browser itself, so native controls do what a real key does (a checkbox toggles,
    // a link follows); the virtual reader follows the focus change. When focus stays put, the reader reads
    // the item again, as a real reader announces the new state of the control in focus.
    async press(target: Page, key: string) {
      await attach(target);
      const marker = await target.evaluate(() => {
        window.__virtualFocusMark = document.activeElement;
        return true;
      });
      await target.keyboard.press(key);
      await target.waitForTimeout(120);
      const stayed = marker && await target.evaluate(() => document.activeElement === window.__virtualFocusMark && document.activeElement !== document.body);
      if (stayed && !["Tab", "Shift+Tab"].includes(key)) {
        await target.evaluate(async () => {
          // The reader reads a checkbox or radio button's state from its checked attribute, and rebuilds
          // its tree only when the page mutates, but a key changes the checked property. Copy the property
          // to the attribute (which no longer drives a control once it has been used) for the control and
          // its radio group, and let a passing attribute on the body make the reader rebuild in any case.
          const active = document.activeElement as HTMLInputElement | null;
          if (active?.matches?.("input[type=checkbox],input[type=radio]")) {
            const group = active.type === "radio" && active.name
              ? [...(active.form ?? document).querySelectorAll<HTMLInputElement>("input[type=radio]")].filter((radio) => radio.name === active.name)
              : [active];
            for (const control of group) control.toggleAttribute("checked", control.checked);
          }
          document.body.setAttribute("data-virtual-reader-refresh", "");
          document.body.removeAttribute("data-virtual-reader-refresh");
          await new Promise((resolve) => setTimeout(resolve, 0));
          const reader = window.__guidepupVirtual.virtual;
          await reader.previous();
          await reader.next();
        }).catch(() => {});
      }
    },
    // A journey can start with a virtual-cursor step, or have one after a page load, so attach first.
    async virtual(command: string, target?: Page) {
      const where = target ?? page;
      if (where) await attach(where);
      return page?.evaluate((name: string) => (window.__guidepupVirtual.virtual[name] as () => Promise<void>)(), command);
    },
    // In a journey with roles, the reader follows the window brought to the front.
    async focusPage(target: Page) {
      await attach(target);
    },
    positions: false,
    async cursorNext(target?: Page) {
      const where = target ?? page;
      if (where) await attach(where);
      return page?.evaluate(() => window.__guidepupVirtual.virtual.next());
    },
  };
}
