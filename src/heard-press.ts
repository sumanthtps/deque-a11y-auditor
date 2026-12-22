// Presses controls with the real screen reader on and listens to what it says next. The page scan decides
// from the markup whether a press is announced (a live region, aria-expanded, a state attribute); this pass
// asks the screen reader itself. It confirms or clears the scan's "silent" findings and checks that a
// control's new state, such as expanded or pressed, is said after the press.
import { setTimeout as delay } from "node:timers/promises";
import { listen } from "./heard-tab.ts";
import { messageHeard, pressFinding } from "./heard-checks.ts";
import { anyPhrase, wordsOf } from "./speech-words.ts";
import type { Page } from "playwright";
import type { Reader } from "./types.ts";

// The scan's findings that a press can confirm, and the words that would mean the reader did announce it.
export const pressRules = {
  "sr-message-silent": { kind: "message" },
  "sr-change-silent": { kind: "message" },
  "sr-opened-silently": { kind: "words", words: ["expanded", "collapsed"] },
  "sr-state-not-updated": { kind: "words", words: ["pressed", "not pressed", "selected", "checked", "not checked", "on", "off"] },
};

// Never pressed, as in the scan: controls that could change or send data, even with requests blocked.
const unsafe = /\b(?:delete|remove|trash|discard|destroy|log ?out|sign ?out|power|unsubscribe|pay|buy|checkout|send|submit|publish|share|upload|download|save|post|confirm|accept|reject|decline|archive|cancel)\b/i;

// What the browser exposes about a control's state. Runs in the page.
export function stateOf(element: HTMLElement) {
  if (!element?.isConnected) return null;
  const tri = (value) => (value === "true" ? true : value === "false" ? false : value === "mixed" ? "mixed" : undefined);
  const native = "checked" in element && ["checkbox", "radio"].includes(element.type);
  return {
    expanded: tri(element.getAttribute("aria-expanded")), pressed: tri(element.getAttribute("aria-pressed")), selected: tri(element.getAttribute("aria-selected")),
    checked: native ? (element.indeterminate ? "mixed" : element.checked) : tri(element.getAttribute("aria-checked")),
  };
}

// Controls whose press changes a state that a screen reader should say: disclosures, toggles, switches,
// check boxes, and tabs. Runs in the page, with axe-core loaded.
export function stateControls({ limit, unsafeSource }) {
  const risky = new RegExp(unsafeSource, "i");
  window.axe.setup(document);
  try {
    const found = [];
    const seen = new Set();
    for (const element of document.querySelectorAll<HTMLElement>("[aria-expanded],[aria-pressed],[role=switch],[role=checkbox]:not(input),input[type=checkbox],[role=tab][aria-selected=false],summary")) {
      if (found.length >= limit) break;
      if (element.closest<HTMLElement>("[aria-hidden=true],[inert]") || element.matches(":disabled,[aria-disabled=true]")) continue;
      if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const box = element.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) continue;
      const focusable = element.tabIndex >= 0 || element.matches("summary,input");
      if (!focusable) continue;
      const name = window.axe.commons.text.accessibleText(element).replace(/\s+/g, " ").trim();
      if (risky.test(name)) continue;
      // The same control in each row needs one press.
      const key = `${window.axe.commons.aria.getRole(element)}|${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ selector: window.axe.utils.getSelector(element), label: name ? `"${name.slice(0, 60)}"` : `an unnamed ${element.localName}`, role: window.axe.commons.aria.getRole(element) ?? element.localName });
    }
    return found;
  } finally {
    window.axe.teardown();
  }
}

export const unsafeSource = unsafe.source;

// Presses each target once on a freshly opened page and records what the reader said. `open` opens the
// page and returns once it is ready. A target is { selector, label, role, message }.
export async function pressAndListen(page: Page, reader: Reader, targets, { open }) {
  const results = [];
  for (const target of targets) {
    await open();
    const control = page.locator(target.selector).first();
    if (!await control.count().catch(() => 0)) {
      results.push({ ...target, outcome: "not-found" });
      continue;
    }
    const before = await control.evaluate(stateOf).catch(() => null);
    const role = target.role ?? await control.evaluate((element) => element.getAttribute("role") || (element.type === "checkbox" ? "checkbox" : element.localName)).catch(() => null);
    // Opening a page can leave the keyboard in the browser's own toolbar, where a key press would go.
    await page.bringToFront();
    // Focus reaches the control with Tab through the reader, from a marker just before it: Guidepup keeps only
    // the speech of its own key presses, and what the reader says there shows that it is speaking, so silence
    // after the press means something. The marker is fixed in place, so the layout does not move.
    await control.evaluate((element) => {
      const marker = document.createElement("button");
      marker.id = "audit-press-start";
      marker.textContent = "Press check";
      marker.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647";
      element.before(marker);
    }).catch(() => {});
    await page.locator("#audit-press-start").focus({ timeout: 2000 }).catch(() => {});
    await delay(500);
    await reader.clearSpokenPhraseLog();
    await reader.press(page, "Tab", true);
    let focusSpeech = await listen(reader, { ms: 3000, quietMs: 700 });
    await page.evaluate(() => document.getElementById("audit-press-start")?.remove());
    if (!await control.evaluate((element) => element === document.activeElement || element.contains(document.activeElement)).catch(() => false)) {
      await control.focus({ timeout: 2000 }).catch(() => {});
      await listen(reader, { ms: 2500, quietMs: 700 });
      focusSpeech = "";
    }
    await delay(200);
    await reader.clearSpokenPhraseLog();
    const key = ["checkbox", "switch", "radio"].includes(role) || await control.evaluate((element) => element.type === "checkbox").catch(() => false) ? "Space" : "Enter";
    await reader.press(page, key, true);
    const speech = await listen(reader, { ms: 5000, quietMs: 1200 });
    const again = page.locator(target.selector).first();
    const after = await again.evaluate(stateOf).catch(() => null);
    const shown = target.message ? await page.evaluate((text: string) => document.body.innerText.replace(/\s+/g, " ").includes(text.replace(/\s+/g, " ").slice(0, 40)), target.message).catch(() => false) : null;
    results.push({ ...target, role, key, before, after, speech, focusSpeech, shown, outcome: "pressed" });
  }
  return results;
}

// What a press shows about a scan finding: "announced" clears it, "silent" confirms it, null leaves it.
export function confirmFinding(rule: string, result) {
  const kind = pressRules[rule]?.kind;
  if (!kind || result.outcome !== "pressed") return null;
  if (kind === "message") {
    if (result.message && messageHeard(result.speech, result.message)) return "announced";
    return result.shown && (result.speech || result.focusSpeech) ? "silent" : null;
  }
  // The control's own name can hold a state word ("Turn on alerts"), so it is left out first.
  const name = wordsOf((result.label ?? "").replace(/^"|"$/g, "")).join(" ");
  const said = name ? ` ${wordsOf(result.speech).join(" ")} `.replaceAll(` ${name} `, " ") : result.speech ?? "";
  if (anyPhrase(said, pressRules[rule].words)) return "announced";
  return result.speech || result.focusSpeech ? "silent" : null;
}

// Findings for the state controls: the new state must be in what the reader said.
export function stateFindings(results, { reader = "The screen reader" } = {}) {
  return results.flatMap((result) => {
    // With no speech before or after the press, the reader may not be speaking at all: nothing is decided.
    if (result.outcome !== "pressed" || !result.after || !(result.speech || result.focusSpeech)) return [];
    const finding = pressFinding({ speech: result.speech, role: result.role, before: result.before ?? {}, after: result.after, label: result.label }, { reader });
    return finding ? [{ ...finding, targets: [result.selector], heard: result.speech ? [result.speech] : [] }] : [];
  });
}
