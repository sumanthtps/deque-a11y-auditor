// Presses Tab through a page with the real screen reader on and listens at every stop. A read-through
// moves the reading cursor, where readers speak in browse mode; at a Tab stop they speak in focus mode,
// which is where states, group names, and descriptions are said. Each stop's speech is compared with the
// name, role, and states the browser exposes for the focused element (src/heard-checks.ts).
import axe from "axe-core";
import { setTimeout as delay } from "node:timers/promises";
import { observe } from "./audit.ts";
import { heardFindings } from "./heard-checks.ts";
import { maximalPhrases } from "./screen-readers.ts";
import { withoutHints } from "./speech-words.ts";
import type { Page } from "playwright";
import type { ExposedStates, HeardStep } from "./heard-checks.ts";
import type { Finding, Reader } from "./types.ts";

// What the browser exposes for the focused element: a frame, or a control with its name, role, and states.
export interface FocusedFacts extends Omit<HeardStep, "role"> {
  role?: string | null;
  frame?: boolean;
  target: string;
  tag?: string;
  classes?: string;
  type?: string;
  states?: ExposedStates;
}

// One Tab stop with what the reader said there. repeatOf: with listening once per repeat, the earlier stop
// this one copies (same markup and name apart from numbers), so the reader was not listened to here.
export type TabStep = FocusedFacts & { speech: string; retried?: boolean; repeatOf?: string };

// Two Tab stops that are copies of one control, such as the menu button on each row of a table: the same tag,
// role, classes, type and states, and the same name once numbers are taken out.
export function repeatKey(facts: FocusedFacts) {
  if (facts.frame) return null;
  const states = Object.entries(facts.states ?? {}).filter(([, value]) => value !== undefined && value !== false).map(([key]) => key).sort().join(",");
  return [facts.tag, facts.role, facts.classes ?? "", facts.type ?? "", (facts.name ?? "").replace(/\d+/g, "#").toLowerCase(), states].join("|");
}

// Listening once per repeat: "each" (the default) listens at every stop; "once" listens at the first copy of
// a repeated control and presses past the rest. Off by default because it assumes the copies sound the same.
export function repeatMode(value: string | undefined | null) {
  const mode = (value ?? "each").trim().toLowerCase();
  if (!["each", "once"].includes(mode)) throw new Error("A11Y_LISTEN_REPEATS (or --listen-repeats) must be each or once.");
  return mode as "each" | "once";
}

// What the browser exposes for the focused element. Runs in the page, with axe-core loaded.
export function focusedFacts(): FocusedFacts | null {
  let element = document.activeElement as HTMLInputElement | null;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement as HTMLInputElement;
  if (!element || element === document.body || element === document.documentElement) return null;
  if (element.localName === "iframe") return { frame: true, target: element.id ? `#${element.id}` : "iframe" };
  window.axe.setup(document);
  try {
    const { text, aria } = window.axe.commons;
    const attribute = (name: string) => element.getAttribute(name);
    const tri = (value: string | null): boolean | "mixed" | undefined => (value === "true" ? true : value === "false" ? false : value === "mixed" ? "mixed" : undefined);
    const role = aria.getRole(element) ?? element.localName;
    const native = "checked" in element && ["checkbox", "radio"].includes(element.type);
    const states = {
      expanded: tri(attribute("aria-expanded")), pressed: tri(attribute("aria-pressed")), selected: tri(attribute("aria-selected")),
      checked: native ? (element.indeterminate ? "mixed" : element.checked) : tri(attribute("aria-checked")),
      required: element.required || attribute("aria-required") === "true", invalid: attribute("aria-invalid") === "true" || attribute("aria-invalid") === "spelling" || attribute("aria-invalid") === "grammar",
      disabled: attribute("aria-disabled") === "true",
    };
    const clean = (value?: string | null) => (value ?? "").replace(/\s+/g, " ").trim();
    // The words a sighted person reads on the control: its own text, or the text of its label.
    const field = element.matches("input,select,textarea");
    // Text hidden for screen readers only (a "visually hidden" class: clipped, or a 1 pixel box) is not on screen,
    // so it is not part of what a sighted person reads. GOV.UK's search button shows only an icon this way.
    const onScreenText = (root: Element) => {
      const parts: string[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const holder = node.parentElement;
        let hidden = false;
        for (let item: Element | null = holder; item && item !== root.parentElement; item = item.parentElement) {
          const style = getComputedStyle(item);
          const box = item.getBoundingClientRect();
          if (/^rect\(0/.test(style.clip) || /^inset\((?:50|100)%/.test(style.clipPath) || (box.width <= 1 && box.height <= 1 && style.overflow === "hidden") || style.display === "none" || style.visibility === "hidden") { hidden = true; break; }
        }
        if (!hidden) parts.push(node.textContent ?? "");
      }
      return parts.join(" ");
    };
    const visible = field
      ? clean([...(element.labels ?? [])].map((label) => onScreenText(label)).join(" "))
      : ["button", "link", "tab", "menuitem", "switch", "checkbox", "radio", "option"].includes(role) ? clean(onScreenText(element)) : "";
    return {
      target: window.axe.utils.getSelector(element), tag: element.localName, classes: [...element.classList].sort().join("."), type: attribute("type") ?? "", role, name: clean(text.accessibleText(element)), states, visible: visible.slice(0, 200),
      popup: ["true", "menu", "listbox"].includes(attribute("aria-haspopup") ?? ""),
    };
  } finally {
    window.axe.teardown();
  }
}

const markerText = "Tab check starts";

// The app a reader listens to when it is not a browser: an Electron app (src/electron.ts).
const frontApps = new WeakMap<Reader, RegExp>();
export const listenToApp = (reader: Reader, pattern: RegExp) => { frontApps.set(reader, pattern); };

// VoiceOver speaks for the app in front. Speech from any other app is private and never belongs in a report.
async function browserInFront(reader: Reader) {
  if (!reader.cursorItem) return;
  const { app } = await reader.cursorItem().catch(() => ({ app: "" }));
  if (app && !(frontApps.get(reader) ?? /chrom|webkit|playwright|safari/i).test(app)) throw new Error("Another app came to the front, so the screen reader pass stopped and nothing it heard was saved. Keep the window being tested in front while the screen reader speaks.");
}

// Listens until the reader has spoken and then stayed quiet, or until the time runs out. VoiceOver's usage
// hint ("You are currently on a checkbox. To select…") says nothing about the control, so it is dropped:
// a capture of the hint alone counts as silence, which a Tab stop retries and a press leaves undecided,
// instead of reading as "the reader spoke but left the state out".
export async function listen(reader: Reader, { ms = 4000, quietMs = 900 } = {}) {
  const { actual } = await observe(() => reader.spokenPhraseLog(), () => false, ms, { quietMs });
  await browserInFront(reader);
  const phrases = maximalPhrases(actual ?? []).filter((phrase) => !phrase.toLowerCase().includes(markerText.toLowerCase()));
  return phrases.map((phrase) => withoutHints(phrase)).join(" ").replace(/\s+/g, " ").trim();
}

// Tab stops from a marker at the top of the page, until focus comes back round, leaves the page, or the limit.
export async function tabWalk(page: Page, reader: Reader, { limit = 60, repeats = "each" as "each" | "once", progress = null as ((line: string) => void) | null } = {}) {
  await page.evaluate(axe.source);
  await page.evaluate((text: string) => {
    document.getElementById("audit-tab-start")?.remove();
    const start = document.createElement("button");
    start.id = "audit-tab-start";
    start.textContent = text;
    document.body.prepend(start);
  }, markerText);
  await page.bringToFront();
  await page.locator("#audit-tab-start").focus();
  await delay(600);
  const steps: TabStep[] = [];
  const seen = new Set<string>();
  let end = "limit";
  let previous = "#audit-tab-start";
  // With repeats "once": the stop where each kind of repeated control was first heard.
  const heardAt = new Map<string, string>();
  while (steps.length < limit) {
    await reader.clearSpokenPhraseLog();
    await reader.press(page, "Tab", true);
    // Where focus went is read before listening; the log keeps everything said since the key, so nothing is lost.
    const facts = await page.evaluate(focusedFacts).catch(() => null);
    if (!facts) {
      end = "left-page";
      break;
    }
    if (facts.target === "#audit-tab-start" || seen.has(facts.target)) {
      end = "end-of-page";
      break;
    }
    seen.add(facts.target);
    const key = repeats === "once" ? repeatKey(facts) : null;
    const copyOf = key ? heardAt.get(key) : undefined;
    if (copyOf) {
      // A copy of a control already heard: wait only long enough that its speech does not run into the next stop.
      await delay(700);
      steps.push({ ...facts, speech: "", repeatOf: copyOf });
      previous = facts.target;
      if (progress && steps.length % 10 === 0) progress(`Tab stop ${steps.length} of up to ${limit}`);
      continue;
    }
    let speech = await listen(reader);
    // Every Tab moves focus, so silence usually means the reader missed the key. Go back and press it again.
    let retried = false;
    if (!speech && !facts.frame) {
      retried = true;
      await page.locator(previous).first().focus({ timeout: 2000 }).catch(() => {});
      await delay(400);
      await reader.clearSpokenPhraseLog();
      await reader.press(page, "Tab", true);
      speech = await listen(reader, { ms: 5000 });
      const again = await page.evaluate(focusedFacts).catch(() => null);
      if (again?.target !== facts.target) speech = "";
    }
    if (key && speech) heardAt.set(key, facts.target);
    steps.push({ ...facts, speech, ...(retried && { retried }) });
    previous = facts.target;
    if (progress && steps.length % 10 === 0) progress(`Tab stop ${steps.length} of up to ${limit}`);
  }
  await page.evaluate(() => document.getElementById("audit-tab-start")?.remove());
  return { steps, end };
}

// One finding per rule and control, each with what was said.
export function tabFindings(steps: TabStep[], { reader = "The screen reader" } = {}) {
  const findings: Finding[] = [];
  for (const step of steps) {
    if (step.frame || step.repeatOf) continue;
    if (!step.speech) {
      findings.push({ rule: "sr-tab-silent", targets: [step.target], summary: `Focus moved to ${step.name ? `"${step.name.slice(0, 60)}"` : `a ${step.role}`}, but ${reader} said nothing, even when Tab was pressed again.`, heard: [] });
      continue;
    }
    for (const finding of heardFindings({ ...step, role: step.role ?? null }, { reader })) findings.push({ ...finding, targets: [step.target], heard: [step.speech] });
  }
  return findings;
}
