// The keyboard explorer: presses keys in a seeded random order, as a curious person would, and after
// each key checks rules that must always hold. No AI: the same seed replays the same keys, so every
// finding comes with the keys that reproduce it.
//
//   Rules: a dialog that opens takes focus; a dialog that closes gives focus back to what opened it;
//   Escape closes an open dialog or menu; focus is not dropped on the page; focus is never invisible.
import axe from "axe-core";
import { acceptCookies } from "./consent.ts";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import type { PageFinding } from "./discover.ts";
import type { PageWatch } from "./interact.ts";

// What is focused and what is open, after a key. Elements are named by numbers kept in the page.
export interface ExplorerState {
  active: number | null;
  name: string;
  tag: string | null;
  href: string | null;
  pressable: boolean;
  invisible: boolean;
  dialogs: (number | null)[];
  expanded: (number | null)[];
  modal: boolean;
  insideDialog: boolean;
  connected?: (id: number) => boolean;
}

export interface ExploreOptions {
  url: string;
  ready?: string;
  storageState?: BrowserContextOptions["storageState"];
  presses?: number;
  seed?: number;
  record: (page: Page, finding: PageFinding) => Promise<unknown>;
  watch?: PageWatch | null;
}

const unsafe = /\b(?:delete|remove|discard|clear|reset|leave|quit|exit|submit|send|post|publish|share|save|sign|log ?(?:in|out)|pay|buy|purchase|order|book|checkout|confirm|accept|agree|approve|reject|decline|invite|call|start|join|record|subscribe|unsubscribe|download|upload|run)\b/i;

// A small seeded random number generator (mulberry32), so a run can be replayed.
export function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const weights: [string, number][] = [["Tab", 34], ["Shift+Tab", 8], ["Enter", 16], ["Space", 8], ["Escape", 12], ["ArrowDown", 8], ["ArrowUp", 5], ["ArrowRight", 5], ["ArrowLeft", 4]];

export function pickKey(random: () => number, { somethingOpen = false, fresh = false } = {}) {
  // Three draws on every press, used or not, so a timing difference in the page never shifts the
  // rest of the run: the same seed always replays the same random numbers per press.
  const [first, second, third] = [random(), random(), random()];
  // A control that has never been pressed is pressed more often, so the walk reaches new states.
  if (fresh && first < 0.5) return second < 0.75 ? "Enter" : "Space";
  // With something open, Escape is tried often, because that is where Escape bugs hide.
  if (somethingOpen && second < 0.4) return "Escape";
  const total = weights.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = third * total;
  for (const [key, weight] of weights) if ((roll -= weight) < 0) return key;
  return "Tab";
}

// Runs in the page: what is focused, and what is open.
function snapshot(): ExplorerState {
  const shown = (element: HTMLElement) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  // Read as a form control, since the checks below look at type, labels, and value where they exist.
  const active = (document.activeElement && document.activeElement !== document.body ? document.activeElement : null) as HTMLInputElement | null;
  const ids = (window.__explorerIds ??= new WeakMap());
  window.__explorerNext ??= 1;
  const idOf = (element: HTMLElement | null) => {
    if (!element) return null;
    if (!ids.has(element)) ids.set(element, window.__explorerNext!++);
    window.__explorerElements ??= new Map();
    window.__explorerElements.set(ids.get(element)!, element);
    return ids.get(element)!;
  };
  const dialogs = [...document.querySelectorAll<HTMLElement>("dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]")].filter(shown).map(idOf);
  // Only popups are expected to close on Escape (menus, listboxes, comboboxes), not accordions or
  // disclosures, and only while focus is on the control or inside what it opened.
  const popup = (element: HTMLElement) => {
    const controlled = (element.getAttribute("aria-controls") ?? "").split(/\s+/).filter(Boolean).map((id: string) => document.getElementById(id)).filter((target): target is HTMLElement => Boolean(target));
    const kind = (element.getAttribute("aria-haspopup") ?? "false") !== "false" || element.getAttribute("role") === "combobox"
      || controlled.some((target) => /^(?:menu|listbox|tree|grid|dialog)$/.test(target.getAttribute("role") ?? ""));
    const near = active && (active === element || controlled.some((target) => target.contains(active)) || element.parentElement?.contains(active));
    return kind && near;
  };
  const expanded = [...document.querySelectorAll<HTMLElement>("[aria-expanded=true]")].filter(shown).filter(popup).map(idOf);
  const modal = [...document.querySelectorAll<HTMLElement>("dialog[open],[aria-modal=true]")].filter(shown).some((element) => element.getAttribute("aria-modal") === "true" || element.matches(":modal"));
  const box = active?.getBoundingClientRect();
  const name = active ? (active.getAttribute("aria-label") || active.innerText || active.value || active.title || "").replace(/\s+/g, " ").trim().slice(0, 60) : "";
  return {
    active: idOf(active), name, tag: active?.localName ?? null,
    href: active?.matches?.("a[href]") ? active.getAttribute("href") : null,
    pressable: Boolean(active?.matches?.("button,summary,[role=button],[role=menuitem],[role=tab],[aria-haspopup],[aria-expanded],a[href^='#']")),
    // The same exemptions as the keyboard check: a visible label stands in for a hidden native
    // checkbox, radio, or file input.
    invisible: Boolean(active && (!shown(active) || box!.width < 1 || box!.height < 1)
      && !/^(?:checkbox|radio|file)$/.test(active.type ?? "")
      && ![...active.labels ?? []].some((label) => shown(label) && label.getBoundingClientRect().width > 1)),
    dialogs, expanded, modal,
    insideDialog: Boolean(active?.closest<HTMLElement>("dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]")),
    connected: (id: number) => window.__explorerElements?.get(id ?? -1)?.isConnected ?? false,
  };
}

async function state(page: Page): Promise<ExplorerState> {
  return page.evaluate(() => {
    const result = window.__explorerSnapshot();
    delete result.connected;
    return result;
  });
}

const describe = (page: Page, id: number | null) => page.evaluate((key: number | null) => {
  const element = window.__explorerElements?.get(key ?? -1);
  if (!element?.isConnected) return { targets: [] as string[], html: "", computed: null };
  window.axe.teardown?.();
  window.axe.setup(document);
  try {
    return { targets: [window.axe.utils.getSelector(element)], html: (element.cloneNode(false) as Element).outerHTML.slice(0, 1200), computed: { name: window.axe.commons.text.accessibleText(element), role: window.axe.commons.aria.getRole(element) } };
  } finally {
    window.axe.teardown();
  }
}, id);

export async function explore(browser: Browser, { url, ready, storageState, presses = 100, seed = 1, record, watch = null }: ExploreOptions) {
  const context = await browser.newContext({ locale: "en-US", storageState, serviceWorkers: "block", acceptDownloads: false });
  const findings = new Map<string, PageFinding>();
  let blocked = 0;
  try {
    const page = await context.newPage();
    await watch?.start(page);
    context.on("page", (popup) => { if (popup !== page) popup.close().catch(() => {}); });
    let armed = false;
    // Nothing leaves the page: no form posts and no navigation to other pages.
    await context.route("**/*", (route) => {
      const request = route.request();
      if (armed && (!["GET", "HEAD", "OPTIONS"].includes(request.method()) || request.isNavigationRequest())) {
        blocked++;
        return request.isNavigationRequest() ? route.fulfill({ status: 204 }) : route.abort();
      }
      return route.fallback();
    });
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
    await acceptCookies(page, {}).catch(() => null);
    if (ready) await page.locator(ready).first().waitFor({ state: "visible", timeout: 15000 });
    await page.waitForLoadState("load", { timeout: 10000 }).catch(() => {});
    await page.evaluate(axe.source);
    await page.evaluate(`window.__explorerSnapshot = ${snapshot.toString()}`);
    armed = true;
    const random = seeded(seed);
    const keys: string[] = [];
    const pressed = new Set<number>();
    let before = await state(page);
    let opener: number | null = null;
    const add = async (rule: string, id: number | null, summary: string) => {
      if (findings.has(`${rule}:${id}`)) return;
      const facts = await describe(page, id);
      const finding = { rule, summary: `${summary} ${keys.length > 12 ? `Last 12 of ${keys.length} keys` : "Keys from the start"} (seed ${seed}): ${keys.slice(-12).join(", ")}.`, count: 1, frame: page.mainFrame(), foundBy: "Keyboard explorer", ...facts, sequence: [...keys] };
      findings.set(`${rule}:${id}`, finding);
      await record?.(page, finding);
    };
    for (let press = 0; press < presses; press++) {
      const somethingOpen = before.dialogs.length > 0 || before.expanded.length > 0;
      const fresh = Boolean(before.active && before.pressable && !pressed.has(before.active));
      let key = pickKey(random, { somethingOpen, fresh });
      if (["Enter", "Space"].includes(key) && before.active) pressed.add(before.active);
      // Never activate something that could change data or leave the page.
      if (["Enter", "Space"].includes(key) && (unsafe.test(before.name) || (before.href && !before.href.startsWith("#")))) key = "Tab";
      keys.push(key);
      await page.keyboard.press(key);
      await page.waitForTimeout(key === "Tab" || key === "Shift+Tab" ? 60 : 350);
      const after = await state(page);
      const opened = after.dialogs.filter((id) => !before.dialogs.includes(id));
      const closed = before.dialogs.filter((id) => !after.dialogs.includes(id));
      if (opened.length) {
        opener = before.active;
        if (!after.insideDialog) {
          await page.waitForTimeout(500);
          if (!(await state(page)).insideDialog) await add("sr-dialog-focus", opened[0], `After pressing ${key} on "${before.name || "a control"}", a dialog opened but focus stayed outside it.`);
        }
      }
      if (closed.length && opener) {
        await page.waitForTimeout(300);
        const now = await state(page);
        const openerThere = await page.evaluate((id: number | null) => window.__explorerElements?.get(id ?? -1)?.isConnected ?? false, opener);
        if (openerThere && now.active !== opener) await add("kb-focus-return", opener, `After the dialog closed with ${key}, focus went to ${now.active ? `"${now.name || now.tag}"` : "the page"} instead of back to the control that opened it.`);
        opener = null;
      }
      if (key === "Escape" && before.dialogs.length && (before.insideDialog || before.modal) && !closed.length && after.dialogs.length) {
        await add("kb-escape", before.dialogs[0], "Escape did not close the open dialog.");
      }
      if (key === "Escape" && before.expanded.length && !before.dialogs.length) {
        const still = before.expanded.filter((id) => after.expanded.includes(id));
        if (still.length) await add("kb-escape", still[0], `Escape did not close what "${before.name || "this control"}" opened: it still says expanded.`);
      }
      if (["Enter", "Space", "Escape"].includes(key) && before.active && !after.active && !closed.length) {
        const gone = !await page.evaluate((id: number | null) => window.__explorerElements?.get(id ?? -1)?.isConnected ?? false, before.active);
        if (gone) await add("kb-focus-lost", before.active, `Pressing ${key} on "${before.name || before.tag}" removed it, and focus was lost.`);
      }
      // A skip link can fade or slide in after it receives focus, as the keyboard check allows for.
      if (after.active && after.invisible) await page.waitForTimeout(600);
      if (after.active && after.invisible && (await state(page)).invisible) await add("kb-focus-hidden", after.active, `After ${key}, focus is on "${after.name || after.tag}", which cannot be seen.`);
      before = after;
    }
    return { presses, seed, findings: [...findings.values()], blocked };
  } finally {
    await watch?.stop().catch(() => {});
    await context.close();
  }
}
