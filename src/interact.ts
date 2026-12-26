import axe from "axe-core";
import { acceptCookies, grantPermissions } from "./consent.ts";
import { advertSelector, waitForQuietDom, watchStatusMessages } from "./speech-scan.ts";
import type { Browser, BrowserContextOptions, ElementHandle, Page } from "playwright";
import type { PageFinding } from "./discover.ts";
import { openPage } from "./navigate.ts";

// Records one finding: its rule, the element it is about, and a summary.
type Report = (rule: string, element: ElementHandle | null, summary: string, options?: Partial<PageFinding>) => Promise<unknown>;

// Controls whose names suggest a lasting effect or consent are never activated.
const unsafeName = "\\b(?:delete|remove|discard|clear|reset|end|leave|quit|exit|finish|submit|send|post|publish|share|save|sign|log ?(?:in|out)|pay|buy|purchase|order|book|checkout|confirm|accept|agree|allow|ok|okay|approve|reject|decline|invite|call|start|join|record|subscribe|unsubscribe|continue|next|download|upload|run)\\b";
const triggerLimit = 60;
// Controls inside what a press opened (a row's menu, a dialog) are pressed too, up to these limits.
const innerLimit = 8;
const innerTotal = 40;
// A message that disappears sooner than this is reported (A11Y_MESSAGE_SECONDS, default 5).
export const messageSeconds = (env = process.env) => {
  const value = Number(env.A11Y_MESSAGE_SECONDS ?? 5);
  if (!Number.isFinite(value) || value < 1 || value > 60) throw new Error("A11Y_MESSAGE_SECONDS must be a number of seconds from 1 to 60.");
  return value;
};

// Serialized into the page, so helpers stay inside. Returns the elements of one kind in DOM order.
// For "triggers": every control a person could press, including tabs, switches, comboboxes, and the clickable
// divs and spans of web apps (a pointer cursor with a click handler), which hide most of an app's content.
// Controls that look alike (the same kind, classes, place, and name apart from numbers, such as one menu
// button on each row of a table) do the same thing, so only the first of each is pressed. With within, only
// controls inside what was just opened count.
export interface CandidateOptions {
  kind: string;
  unsafe: string;
  wide: boolean;
  within?: boolean;
  raw?: boolean;
}

function candidates({ kind, unsafe, wide, within = false, raw = false }: CandidateOptions) {
  // Read as form controls, since the checks below look at type, disabled, form, and value where they exist.
  type Control = HTMLInputElement;
  const visible = (element: Element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    && element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0;
  const all = (selector: string, root: ParentNode = document) => [...root.querySelectorAll<Control>(selector)];
  if (kind === "menus") {
    return all("li").flatMap((item) => {
      const trigger = [...item.children].find((child) => child.matches("a,button,[role=button],[role=menuitem]"));
      const menu = item.querySelector<HTMLElement>("ul,ol,[role=menu]");
      return trigger && visible(trigger) && menu && !visible(menu) && menu.querySelector<HTMLElement>("a,button,[role=menuitem]") ? [trigger] : [];
    });
  }
  if (kind === "forms") {
    return all("form").filter((form) => visible(form) && form.querySelector<HTMLElement>("input:not([type=hidden],[type=submit],[type=button]),select,textarea"))
      .flatMap((form) => all("button,input[type=submit],input[type=image]", form).filter((control) =>
        ["submit", "image"].includes(control.type) && visible(control) && !control.disabled).slice(0, 1));
  }
  const avoid = new RegExp(unsafe, "i");
  const reactClick = (element: HTMLElement) => Object.keys(element).some((key) => /^__react(?:Props|EventHandlers)\$/.test(key)
    && typeof (element as unknown as Record<string, { onClick?: unknown } | undefined>)[key]?.onClick === "function");
  const handled = (element: HTMLElement) => window.__speechRecorder?.clickable(element) || typeof element.onclick === "function" || reactClick(element);
  const controls = "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=switch],[role=checkbox],[role=menuitem],[role=combobox],[role=option]";
  const widgets = wide ? ",[role=tab],[role=switch],[role=combobox],[role=menuitem],[aria-haspopup]:not([aria-haspopup=false]),[aria-expanded],summary" : "";
  const chosen = all(`button,[role=button],a[href]${widgets}`);
  if (wide) {
    // Web app controls with no role: a click handler, or a pointer cursor that its parent does not share.
    const pointer = (element: HTMLElement | null) => Boolean(element) && getComputedStyle(element!).cursor === "pointer";
    for (const element of all("body *")) {
      if (!(element instanceof HTMLElement) || element.matches(controls) || element.closest<HTMLElement>(`${controls},label`) || element.querySelector<HTMLElement>(controls)) continue;
      if (!handled(element) && (!pointer(element) || pointer(element.parentElement))) continue;
      const box = element.getBoundingClientRect();
      if (box.width * box.height > innerWidth * innerHeight * 0.5 || chosen.some((other) => other.contains(element))) continue;
      chosen.push(element);
    }
    chosen.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  }
  const inside = (element: HTMLElement) => !within || (window.__opened ?? []).some((root) => root.contains(element));
  const usable = chosen.filter((element) => {
    if (!inside(element) || !visible(element) || element.disabled || element.getAttribute("aria-disabled") === "true") return false;
    if (element.form && ["submit", "reset", "image"].includes(element.type)) return false;
    const inPage = /^(?:#|javascript:.*)?$/i.test(element.getAttribute("href")?.trim() ?? "");
    if (element.matches("a") && !handled(element) && !inPage) return false;
    const name = `${element.getAttribute("aria-label") ?? ""} ${element.textContent} ${element.title} ${element.value ?? ""}`;
    if (avoid.test(name)) return false;
    // An icon with no words (a trash can, a sign-out arrow) says what it does only in its classes, id, or test
    // id, or in those of the icon inside it, so those must not name a lasting change either.
    if (!name.trim()) {
      const hints = [element, ...element.querySelectorAll<HTMLElement>("*")].slice(0, 8).flatMap((item) => [item.id, item.getAttribute("class"), item.getAttribute("data-testid"), item.getAttribute("data-test-id"), item.getAttribute("data-icon"), item.getAttribute("href")])
        .filter(Boolean).join(" ").replace(/[-_]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
      if (/\b(?:delete|remove|trash|bin|discard|destroy|log ?out|sign ?out|power|unsubscribe|pay|buy|checkout|send|submit|publish|share|upload|download)\b/i.test(hints)) return false;
    }
    return true;
  });
  if (!wide || raw) return usable;
  const words = (element: HTMLElement) => `${element.getAttribute("aria-label") ?? ""} ${element.innerText ?? ""}`.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 40);
  const classes = (element: HTMLElement) => [...element.classList].filter((name) => !/\d|^(?:is-)?(?:active|selected|open|current|focus\w*|hover\w*)$/i.test(name)).sort().join(".");
  // An icon-only control is told apart by its title, its label's id, what it controls, its test id, and its icon.
  const icon = (element: HTMLElement) => [...element.querySelectorAll<HTMLElement>("*")].slice(0, 4).map((item) => `${item.localName}.${classes(item)}${item.getAttribute("data-icon") ?? ""}${item.getAttribute("href") ?? ""}`).join(" ");
  const extra = (element: HTMLElement) => ["title", "aria-labelledby", "aria-controls", "data-testid", "data-test-id"].map((name) => (element.getAttribute(name) ?? "").replace(/\d+/g, "#")).join(",");
  const signature = (element: HTMLElement) => [element.localName, element.getAttribute("role") ?? "", classes(element), element.parentElement?.localName ?? "", classes(element.parentElement ?? element), words(element), extra(element), words(element) ? "" : icon(element)].join("|");
  const seen = new Set<string>();
  return usable.filter((element) => {
    const key = signature(element);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Tabs and sections are pressed only when what they reveal is scanned.
const pick = async (page: Page, kind: string, index: number, wide = false, within = false) => {
  const handle = await page.evaluateHandle(([source, options, at]: [string, CandidateOptions, number]) =>
    (new Function(`return (${source})`)() as typeof candidates)(options)[at] ?? null, [candidates.toString(), { kind, unsafe: unsafeName, wide, within }, index] as [string, CandidateOptions, number]);
  return handle.asElement() as ElementHandle<HTMLElement> | null;
};
const count = (page: Page, kind: string, wide = false, within = false, raw = false) => page.evaluate(([source, options]: [string, CandidateOptions]) =>
  (new Function(`return (${source})`)() as typeof candidates)(options).length, [candidates.toString(), { kind, unsafe: unsafeName, wide, within, raw }] as [string, CandidateOptions]);

function remember() {
  window.__visibleList = [...document.querySelectorAll<HTMLElement>("body *")].filter((element) =>
    element.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
  window.__visibleBefore = new WeakSet(window.__visibleList);
  window.__speechRecorder?.start();
  window.__speechRecorder?.reset?.();
}

// Waits for something to open and describes it. Resolves as soon as it appears.
async function findOverlay() {
  const visible = (element: HTMLElement) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const covers = (element: HTMLElement) => {
    const box = element.getBoundingClientRect();
    return box.width >= innerWidth * 0.9 && box.height >= innerHeight * 0.9;
  };
  const look = () => {
    const fresh = [...document.querySelectorAll<HTMLElement>("body *")].filter((element) => visible(element) && !window.__visibleBefore.has(element));
    const dialog = fresh.find((element) => element.matches("dialog,[role=dialog],[role=alertdialog]"));
    const floating = fresh.filter((element) => ["fixed", "absolute"].includes(getComputedStyle(element).position));
    const mask = floating.some(covers);
    // A name such as "lightbox" suggests a dialog even without a backdrop, so a person confirms it.
    const called = fresh.find((element) => [...element.classList, element.id].some((token) => /(?:^|[-_])(?:modal|dialog|lightbox|popup)(?:$|[-_])/i.test(token))
      && !covers(element) && element.innerText?.trim().length > 2);
    const panel = dialog ?? floating.find((element) => !covers(element) && element.innerText?.trim().length > 2
      && element.offsetWidth * element.offsetHeight > 5000 && element.querySelector<HTMLElement>("a,button,input,select,textarea,[role=menuitem],[role=option]")) ?? called;
    if (!panel) return null;
    const several = panel.querySelectorAll<HTMLElement>("a,button,[role=menuitem],[role=option],[role=menuitemradio]").length > 1;
    if (!dialog && !mask && !called && !several) return null;
    // A dialog role alone does not make a dialog modal: one that is not :modal, has no aria-modal and no backdrop
    // (Able Player's transcript window) leaves the page usable, so focus may leave it. An alert dialog is modal.
    const modalDialog = dialog && (dialog.matches(":modal,[aria-modal=true],[role=alertdialog]") || mask);
    return { panel, modal: Boolean(modalDialog || mask || (!dialog && called)), certain: Boolean(dialog || mask), hasRole: Boolean(dialog ?? panel.querySelector<HTMLElement>("[role=dialog],[role=alertdialog],dialog")) };
  };
  const end = performance.now() + 700;
  let found = look();
  while (!found && performance.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    found = look();
  }
  if (!found) return null;
  // Dialogs often move focus after an opening animation.
  const limit = performance.now() + 1000;
  const inside = () => found.panel.contains(document.activeElement);
  while (found.modal && !inside() && performance.now() < limit) await new Promise((resolve) => setTimeout(resolve, 50));
  return { ...found, focused: inside() };
}

// Keeps the outermost elements that became visible, and returns a name for them.
function markOpened(element: HTMLElement | null) {
  const visible = (item: Element) => item.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const fresh = element ? [element] : [...document.querySelectorAll<HTMLElement>("body *")].filter((item) => visible(item) && !window.__visibleBefore.has(item));
  const all = new Set(fresh);
  window.__opened = fresh.filter((item) => !all.has(item.parentElement!) && !item.closest<HTMLElement>("svg")
    && (item.innerText?.trim() || item.querySelector<HTMLElement>("img,button,a,input,select,textarea")));
  return window.__opened.map((item) => `${item.localName}#${item.id}.${item.className}:${(item.innerText ?? "").trim().slice(0, 40)}`).join("|");
}

// Reads what an empty submission showed, and whether anyone would hear it.
// After an empty form is sent: each field with an error shown next to it must be marked invalid, and the
// error must be linked to it, or a screen reader moving through the fields never hears which one is wrong.
function readFieldErrors(button: HTMLElement) {
  const form = (button as HTMLButtonElement).form ?? button.closest<HTMLFormElement>("form");
  if (!form) return [];
  const visible = (element: HTMLElement) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const errorWords = /\b(?:required|invalid|enter|must|error|please|missing|incorrect|too (?:short|long)|not valid)\b/i;
  const changed = window.__speechRecorder?.changes() ?? [];
  const found: { field: HTMLInputElement; text: string; linked: boolean; marked: boolean }[] = [];
  const selector = "input:not([type=hidden],[type=submit],[type=button],[type=image],[type=reset]),select,textarea";
  const fieldsIn = (element: Element | null) => element?.querySelectorAll(selector).length ?? 0;
  for (const field of form.querySelectorAll<HTMLInputElement>(selector)) {
    if (!visible(field)) continue;
    // The error that belongs to this field: inside the field's own wrapper, or, when fields share one
    // wrapper, between this field and the next one. A grouped radio or checkbox uses its fieldset.
    const group = /^(?:radio|checkbox)$/.test(field.type) ? field.closest<HTMLElement>("fieldset") : null;
    let candidates: Element[];
    if (group) candidates = [...group.querySelectorAll<HTMLElement>("*")];
    else if (fieldsIn(field.parentElement) > 1) {
      candidates = [];
      for (let next = field.nextElementSibling; next && !next.matches(selector) && !next.querySelector<HTMLElement>(selector); next = next.nextElementSibling) candidates.push(next, ...next.querySelectorAll<HTMLElement>("*"));
    } else {
      let box = field.parentElement!;
      for (let depth = 0; depth < 3 && box.parentElement && box.parentElement !== form && fieldsIn(box.parentElement) === 1; depth++) box = box.parentElement;
      candidates = [...box.querySelectorAll<HTMLElement>("*")];
    }
    const message = (candidates as HTMLElement[]).find((element) => element !== field && !element.contains(field) && !element.matches("label,legend") && visible(element)
      && (!window.__visibleBefore.has(element) || changed.includes(element)) && errorWords.test(element.innerText ?? "") && element.innerText.trim().length < 200);
    if (!message) continue;
    const owners = group ? [field, group] : [field];
    const refs = owners.flatMap((owner) => `${owner.getAttribute("aria-describedby") ?? ""} ${owner.getAttribute("aria-errormessage") ?? ""}`.split(/\s+/)).filter(Boolean).map((id) => document.getElementById(id));
    const linked = refs.some((target) => target && (target === message || target.contains(message) || message.contains(target)));
    const marked = owners.some((owner) => owner.getAttribute("aria-invalid") === "true");
    if (!linked || !marked) found.push({ field, text: message.innerText.replace(/\s+/g, " ").trim().slice(0, 100), linked, marked });
  }
  return found;
}

// What a control says about its own state, and how it looks, so a change of look with no change of state shows.
function controlState(element: HTMLElement) {
  return {
    aria: ["aria-pressed", "aria-checked", "aria-expanded", "aria-selected", "aria-current"].map((name) => element.getAttribute(name)).join("|"),
    classes: [...element.classList],
    connected: element.isConnected,
  };
}

async function readSubmission(button: HTMLElement) {
  const visible = (element: HTMLElement) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const ownText = (element: HTMLElement) => [...element.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && (child as Text).data.trim());
  const live = "[aria-live]:not([aria-live=off]),[role=status],[role=alert],[role=log]";
  const look = () => [...new Set([
    ...[...document.querySelectorAll<HTMLElement>("body *")].filter((element) => visible(element) && !window.__visibleBefore.has(element) && ownText(element)),
    ...window.__speechRecorder.changes().filter(visible),
  ])].filter((element) => !button.contains(element) && !element.contains(button) && element.innerText?.trim().length > 2 && element.innerText.length < 600);
  const end = performance.now() + 1500;
  let messages = look();
  while (!messages.length && performance.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    messages = look();
  }
  const active = document.activeElement;
  const form = (button as HTMLButtonElement).form!;
  const focusMoved = active !== button && active !== document.body;
  const message = messages.filter((element) => !messages.some((other) => other !== element && other.contains(element)))[0];
  if (!message) return null;
  const words = messages.map((element) => element.innerText).join(" ").replace(/\s+/g, " ").trim();
  const fields = ([...form.elements] as HTMLInputElement[]).filter((field) => field.matches("input:not([type=hidden],[type=submit],[type=button]),select,textarea"));
  // Words found in almost any instruction do not identify a field.
  const generic = new Set(["please", "enter", "your", "form", "field", "fields", "below", "with", "this", "that", "have", "from", "correct", "error", "errors", "required"]);
  const named = fields.some((field) => {
    const labels = [...field.labels ?? []].map((label) => label.textContent).join(" ");
    const around = labels || field.getAttribute("aria-label") || field.placeholder || field.parentElement?.innerText || field.name;
    return (around.toLowerCase().match(/\p{L}{4,}/gu) ?? []).some((word: string) => !generic.has(word) && words.toLowerCase().includes(word));
  });
  const marked = fields.some((field) => field.getAttribute("aria-invalid") === "true");
  return {
    message, text: words.slice(0, 160), focusMoved, announced: messages.some((element) => element.closest<HTMLElement>(live) || element.querySelector<HTMLElement>(live)),
    looksLikeError: /error|invalid|required|missing|correct|please|must|cannot|can't/i.test(words), identified: named || marked,
  };
}

// Reads a short change to text that was already on screen, such as a count going from 2 to 3, that is
// not in a live region and so is not announced.
async function readChange(trigger: HTMLElement) {
  const live = "[aria-live]:not([aria-live=off]),[role=status],[role=alert],[role=log],[role=timer],[role=progressbar],[role=meter]";
  await new Promise((resolve) => setTimeout(resolve, 400));
  const changed = (window.__speechRecorder?.changes() ?? []).filter((element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    && window.__visibleBefore.has(element) && !trigger.contains(element) && !element.contains(trigger) && !element.closest<HTMLElement>(live) && !element.querySelector<HTMLElement>(live)
    && !element.contains(document.activeElement) && !element.closest<HTMLElement>("input,textarea,select,[contenteditable],[role=textbox]")
    && element.innerText?.trim().length >= 1 && element.innerText.trim().length <= 60);
  const outermost = changed.filter((element) => !changed.some((other) => other !== element && other.contains(element)))[0];
  return outermost ? { element: outermost, text: outermost.innerText.replace(/\s+/g, " ").trim() } : null;
}

// Reads a short message that a control showed, such as a toast, and whether anyone would hear it.
async function readMessage(trigger: HTMLElement) {
  const visible = (element: HTMLElement) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const ownText = (element: HTMLElement) => [...element.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && (child as Text).data.trim());
  const live = "[aria-live]:not([aria-live=off]),[role=status],[role=alert],[role=log]";
  const look = () => [...new Set([
    ...[...document.querySelectorAll<HTMLElement>("body *")].filter((element) => visible(element) && !window.__visibleBefore.has(element) && ownText(element)),
    ...(window.__speechRecorder?.changes() ?? []).filter(visible),
  ])].filter((element) => !trigger.contains(element) && !element.contains(trigger) && element.innerText?.trim().length > 2 && element.innerText.length < 200
    && !element.closest<HTMLElement>("a,button,input,select,textarea,label,[role=link],[role=button],[role=menuitem],[role=option],[role=tab],[role=menu],[role=listbox],ul,ol,nav")
    && !element.querySelector<HTMLElement>("a,button,input,select,textarea"));
  // A control that says it opens something (a menu, a disclosure) is not showing a message.
  if (trigger.hasAttribute("aria-expanded") || trigger.hasAttribute("aria-controls") || trigger.hasAttribute("aria-haspopup")) return null;
  const end = performance.now() + 1200;
  let messages = look();
  while (!messages.length && performance.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    messages = look();
  }
  const message = messages.filter((element) => !messages.some((other) => other !== element && other.contains(element)))[0];
  if (!message) return null;
  const active = document.activeElement;
  return {
    message, seenAt: performance.now(), text: message.innerText.replace(/\s+/g, " ").trim().slice(0, 120),
    announced: Boolean(message.closest<HTMLElement>(live) || message.querySelector<HTMLElement>(live)), focusMoved: message.contains(active),
  };
}

const focusable = "a[href],button:not(:disabled),input:not([type=hidden],:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex^='-'])";

// Dialog rules: focus stays inside, Escape closes, and focus goes back to the trigger.
async function checkDialog(page: Page, panel: ElementHandle, trigger: ElementHandle, opener: string, report: Report) {
  const where = () => panel.evaluate((element: HTMLElement) => {
    const active = document.activeElement;
    return element.contains(active) ? "inside" : !active || active === document.body ? "browser" : "outside";
  });
  const start = await panel.evaluate((element: HTMLElement, selector: string) => {
    const first = [...element.querySelectorAll<HTMLElement>(selector)].find((item) => item.checkVisibility({ visibilityProperty: true }));
    return { total: element.querySelectorAll<HTMLElement>(selector).length, first: !first || document.activeElement === first, inside: element.contains(document.activeElement) };
  }, focusable);
  if (start.inside && !start.first) await report("kb-first-focus", panel, `${opener} opens a dialog, but focus skips its first control.`);
  if (!start.inside) await panel.evaluate((element: HTMLElement, selector: string) => element.querySelector<HTMLElement>(selector)?.focus(), focusable);
  for (let press = 0; press < Math.min(start.total + 2, 30); press++) {
    await page.keyboard.press("Tab");
    // Going through the browser's own buttons is how a native dialog behaves.
    if (await where() === "outside") {
      await report("kb-focus-escapes", panel, `Tab moves from the dialog opened by ${opener} to the page behind it.`);
      await panel.evaluate((element: HTMLElement, selector: string) => element.querySelector<HTMLElement>(selector)?.focus(), focusable);
      break;
    }
  }
  if (await where() !== "inside") await panel.evaluate((element: HTMLElement, selector: string) => element.querySelector<HTMLElement>(selector)?.focus(), focusable);
  const closed = () => panel.evaluate(async (element: HTMLElement) => {
    const end = performance.now() + 800;
    while (element.isConnected && element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
      if (performance.now() > end) return false;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    return true;
  });
  await page.keyboard.press("Escape");
  let how = "Escape";
  if (!await closed()) {
    await report("kb-escape", panel, `Escape does not close the dialog opened by ${opener}.`);
    const close = (await panel.evaluateHandle((element: HTMLElement) => [...element.querySelectorAll<HTMLElement>("button,[role=button]")].find((item) =>
      /^(?:close(?: dialog| window)?|cancel|dismiss|x|×|✕)$/i.test((item.getAttribute("aria-label") || item.innerText || item.title).trim())) ?? null)).asElement();
    if (!close) return;
    await close.click({ timeout: 1500 }).catch(() => {});
    if (!await closed()) return;
    how = "its close button";
  }
  const returned = await trigger.evaluate(async (element: HTMLElement) => {
    if (!element.isConnected || !element.checkVisibility()) return true;
    for (const end = performance.now() + 700; performance.now() < end;) {
      if (element.contains(document.activeElement)) return true;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    return false;
  });
  if (!returned) await report("kb-focus-return", trigger, `After the dialog closes with ${how}, focus does not return to ${opener}.`);
}

// Finds rows that reveal a control on hover, and checks that focus reveals it too.
async function checkHoverRows(page: Page, report: Report) {
  const rows = await page.evaluateHandle(() => {
    const seen = new Set<string>();
    return [...document.querySelectorAll<HTMLElement>("tr,li,[role=row],[class*=row i],[class*=card i]")].filter((row) => {
      const box = row.getBoundingClientRect();
      const key = `${row.localName} ${row.className}`;
      if (box.width < 40 || box.height < 12 || box.height > 400 || seen.has(key) || !row.checkVisibility()) return false;
      seen.add(key);
      return true;
    }).slice(0, 12);
  });
  const visible = `(item) => item.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && item.getBoundingClientRect().width > 1`;
  let checked = 0;
  for (const row of (await rows.getProperties()).values()) {
    const element = row.asElement();
    if (!element) continue;
    await page.mouse.move(0, 0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await element.evaluate((node: HTMLElement, source: string) => {
      const shown = new Function(`return ${source}`)();
      window.__rowBefore = new Set([...node.querySelectorAll<HTMLElement>("a,button,[role=button]")].filter(shown));
    }, visible);
    if (!await element.hover({ timeout: 1000 }).then(() => true, () => false)) continue;
    const revealed = await element.evaluateHandle(async (node: HTMLElement, source: string) => {
      const shown = new Function(`return ${source}`)();
      const end = performance.now() + 350;
      let found: HTMLElement | undefined;
      do {
        found = [...node.querySelectorAll<HTMLElement>("a,button,[role=button]")].find((item) => shown(item) && !window.__rowBefore.has(item));
        if (!found) await new Promise((resolve) => setTimeout(resolve, 40));
      } while (!found && performance.now() < end);
      return found ?? null;
    }, visible);
    checked++;
    const control = revealed.asElement();
    if (!control) continue;
    const described = await control.evaluate((item) => (item.getAttribute("aria-label") || item.innerText || item.title || "a control").trim());
    await page.mouse.move(0, 0);
    const works = await element.evaluate(async (node: HTMLElement, source: string) => {
      const shown = new Function(`return ${source}`)();
      const later = () => new Promise((resolve) => setTimeout(resolve, 250));
      await later();
      const name = window.__rowBefore;
      const appeared = () => [...node.querySelectorAll<HTMLElement>("a,button,[role=button]")].find((item) => shown(item) && !name.has(item) && item.tabIndex >= 0);
      for (const target of [...node.querySelectorAll<HTMLElement>("a[href],button,[tabindex]"), node]) {
        if (target.tabIndex < 0) continue;
        target.focus();
        if (document.activeElement !== target) continue;
        await later();
        if (appeared()) return true;
      }
      return false;
    }, visible);
    if (!works) await report("kb-hover-only", element, `"${described}" appears when the mouse is over this row, but not when the row has keyboard focus.`);
  }
  return checked;
}

// Tooltips: one shown on mouse hover must also show on keyboard focus (WCAG 1.4.13), and be linked to its
// control so a screen reader reads it there.
async function checkTooltips(page: Page, report: Report) {
  const triggers = await page.evaluateHandle(() => [...document.querySelectorAll<HTMLElement>("[data-tooltip],[data-tippy-content],[data-bs-toggle=tooltip],[data-toggle=tooltip],[data-tip],[class*=tooltip i]:not([role=tooltip]),[aria-describedby]")]
    .filter((element) => element.checkVisibility() && element.getBoundingClientRect().width > 0 && !element.closest<HTMLElement>("[role=tooltip]"))
    .slice(0, 10));
  const visible = "(item) => item.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && item.getBoundingClientRect().width > 1";
  let checked = 0;
  for (const handle of (await triggers.getProperties()).values()) {
    const trigger = handle.asElement();
    if (!trigger) continue;
    await page.mouse.move(0, 0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.evaluate((source: string) => {
      const shown = new Function(`return ${source}`)();
      window.__tipBefore = new Set([...document.querySelectorAll<HTMLElement>("body *")].filter(shown));
    }, visible);
    const find = () => trigger.evaluateHandle(async (node: HTMLElement, source: string) => {
      const shown = new Function(`return ${source}`)();
      const end = performance.now() + 600;
      do {
        const tip = [...document.querySelectorAll<HTMLElement>("[role=tooltip],[class*=tooltip i],[class*=tippy i],[class*=popover i]")]
          .find((item) => shown(item) && !window.__tipBefore.has(item) && !node.contains(item) && !item.contains(node) && item.innerText.trim());
        if (tip) return tip;
        await new Promise((resolve) => setTimeout(resolve, 50));
      } while (performance.now() < end);
      return null;
    }, visible);
    if (!await trigger.hover({ timeout: 1000 }).then(() => true, () => false)) continue;
    const onHover = (await find()).asElement();
    if (!onHover) continue;
    checked++;
    const text = (await onHover.evaluate((item) => item.innerText.replace(/\s+/g, " ").trim())).slice(0, 80);
    const label = await trigger.evaluate((node: HTMLElement) => (node.getAttribute("aria-label") || node.innerText || node.title || "a control").replace(/\s+/g, " ").trim().slice(0, 60));
    await page.mouse.move(0, 0);
    await onHover.evaluate(async (item) => {
      for (const end = performance.now() + 800; performance.now() < end && item.isConnected && item.checkVisibility();) await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await page.evaluate((source: string) => {
      const shown = new Function(`return ${source}`)();
      window.__tipBefore = new Set([...document.querySelectorAll<HTMLElement>("body *")].filter(shown));
    }, visible);
    const focused = await trigger.evaluate((node: HTMLElement) => {
      // The trigger, or the first focusable element inside it, as Tab would reach it.
      const target = node.tabIndex >= 0 ? node : node.querySelector<HTMLElement>("a[href],button,input,select,textarea,[tabindex]:not([tabindex^='-'])");
      target?.focus();
      return Boolean(target) && document.activeElement === target;
    });
    const onFocus = focused ? (await find()).asElement() : null;
    if (!onFocus) {
      await report("kb-tooltip-focus", trigger, focused
        ? `The tooltip "${text}" appears when the mouse is over "${label}", but not when it has keyboard focus.`
        : `The tooltip "${text}" appears when the mouse is over "${label}", which cannot take keyboard focus.`);
    }
    const tip = onFocus ?? onHover;
    const linked = await trigger.evaluate((node: HTMLElement, item: HTMLElement) => {
      const target = node.tabIndex >= 0 ? node : node.querySelector<HTMLElement>("a[href],button,input,select,textarea,[tabindex]:not([tabindex^='-'])") ?? node;
      const ids = `${target.getAttribute("aria-describedby") ?? ""} ${target.getAttribute("aria-labelledby") ?? ""}`.split(/\s+/).filter(Boolean);
      const said = `${target.getAttribute("aria-label") ?? ""} ${target.title ?? ""}`.toLowerCase();
      return ids.some((id) => { const referenced = document.getElementById(id); return referenced && (referenced === item || referenced.contains(item) || item.contains(referenced)); })
        || (item.innerText.trim() && said.includes(item.innerText.trim().toLowerCase()));
    }, tip).catch(() => true);
    if (!linked) await report("sr-tooltip-not-linked", trigger, `The tooltip "${text}" on "${label}" is not referenced by aria-describedby, so a screen reader does not read it with the control.`);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  }
  return checked;
}

interface Described {
  targets: (string | string[])[];
  html: string;
  computed: { name: string; role: string | null };
}
const describe = (element: ElementHandle | null): Promise<Described> => {
  if (!element) return Promise.reject(new Error("No element to describe."));
  return element.evaluate((node: HTMLElement) => {
  const clone = node.cloneNode(false) as HTMLElement;
  clone.removeAttribute("value");
  const html = clone.outerHTML.slice(0, 1200);
  // A control that removed itself (a menu item that closes its menu) is no longer in the tree axe reads.
  const fallback = () => {
    const path: string[] = [];
    for (let item: HTMLElement | null = node; item && item.nodeType === 1 && path.length < 4; item = item.parentElement) {
      path.unshift(item.id ? `#${CSS.escape(item.id)}` : `${item.localName}${item.classList.length ? `.${[...item.classList].map((name) => CSS.escape(name)).join(".")}` : ""}`);
      if (item.id) break;
    }
    return { targets: [path.join(" > ")], html, computed: { name: (node.getAttribute("aria-label") || node.innerText || "").replace(/\s+/g, " ").trim().slice(0, 120), role: node.getAttribute("role") || node.localName } };
  };
  if (!node.isConnected) return fallback();
  try {
    window.axe.teardown();
    window.axe.setup(document);
    return { targets: [window.axe.utils.getSelector(node)], html, computed: { name: window.axe.commons.text.accessibleText(node), role: window.axe.commons.aria.getRole(node) } };
  } catch {
    return fallback();
  } finally {
    window.axe.teardown();
  }
  });
};

// Runs in its own context. Once armed, nothing the page tries to send or open leaves the browser.
export interface ProbeOptions {
  url: string;
  ready?: string | null;
  submitForms?: boolean;
  record: (page: Page, finding: PageFinding) => Promise<unknown>;
  scanOpened?: ((page: Page, name: string) => Promise<unknown>) | null;
  storageState?: BrowserContextOptions["storageState"];
  keepCookies?: boolean;
  denyPermissions?: boolean;
  // Records the press window (a video of it): started when its page opens, stopped before it closes.
  watch?: PageWatch | null;
  // A time (Date.now()) after which no new control is pressed, so a page where every press reloads slowly still
  // finishes its other checks inside the page's time limit. Controls left are counted as untried.
  until?: number | null;
}

export interface PageWatch {
  start(page: Page): Promise<void>;
  stop(): Promise<void>;
}

export async function probeInteractions(browser: Browser, { url, ready, submitForms, record, scanOpened = null, storageState, keepCookies = false, denyPermissions = false, watch = null, until = null }: ProbeOptions) {
  const context = await browser.newContext({ locale: "en-US", storageState, serviceWorkers: "block", acceptDownloads: false });
  const stats = { menus: 0, controls: 0, forms: 0, blocked: 0, untried: 0, failed: 0, opened: 0, inner: 0, alike: 0, typed: 0, outOfTime: false };
  const late = () => until !== null && Date.now() > until && (stats.outOfTime = true);
  let openers: string[][] = [];
  let armed = false;
  let firstVisit = true;
  // Page loads the page tried while controls were pressed or settings changed (blocked, so it stays in place).
  let navigations = 0;
  try {
    if (!denyPermissions) await grantPermissions(context, url);
    const page = await context.newPage();
    await watch?.start(page);
    context.on("page", (popup) => { if (popup !== page) popup.close().catch(() => {}); });
    await context.route("**/*", (route) => {
      const request = route.request();
      if (armed && (!["GET", "HEAD", "OPTIONS"].includes(request.method()) || request.isNavigationRequest())) {
        stats.blocked++;
        // A request for a new window has no frame yet, and asking for it throws.
        if (request.isNavigationRequest()) {
          try {
            if (request.frame() === page.mainFrame()) navigations++;
          } catch { /* a new window, which is closed at once */ }
        }
        // An aborted navigation replaces the page with a browser error. An empty 204 response leaves it in place.
        return request.isNavigationRequest() ? route.fulfill({ status: 204 }) : route.abort();
      }
      return route.fallback();
    });
    await context.routeWebSocket(/.*/, (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message: string | Buffer) => { if (armed) stats.blocked++; else server.send(message); });
    });
    await watchStatusMessages(page);
    const open = async () => {
      armed = false;
      await openPage(page, url);
      // The choice is remembered, so later visits need only a quick look.
      if (!keepCookies) await acceptCookies(page, firstVisit ? {} : { limit: 0 });
      firstVisit = false;
      if (ready) await page.locator(ready).first().waitFor({ state: "visible", timeout: 15000 });
      await page.waitForLoadState("load", { timeout: 10000 }).catch(() => {});
      await waitForQuietDom(page, { quiet: 400, limit: 4000 });
      await page.evaluate(axe.source);
      armed = true;
    };
    const report: Report = async (rule, element, summary, options = {}) => {
      if (element && await element.evaluate((node, selector) => node instanceof Element && Boolean(node.closest(selector)), advertSelector).catch(() => false)) return;
      return record(page, { rule, summary, count: 1, frame: page.mainFrame(), ...await describe(element), ...options } as PageFinding);
    };
    // The control a press finding came from, and the message it showed, so the screen reader pass can press it
    // again and listen (src/heard-press.ts). Only controls on the page itself, not inside a frame or an opened panel.
    const pressedBy = async (trigger: ElementHandle, message: string | null = null) => {
      const [selector] = (await describe(trigger).catch(() => ({ targets: [] as Described["targets"] }))).targets ?? [];
      return typeof selector === "string" ? { pressedTarget: selector, ...(message ? { messageText: message } : {}) } : {};
    };

    const wide = Boolean(scanOpened);
    const scanned = new Map<string, string[]>();
    // Content can load after it opens, so wait for it and then look again.
    const examine = async (name: string, element: ElementHandle | null = null) => {
      if (!scanOpened) return false;
      let revealed = await page.evaluate(markOpened, element as ElementHandle<HTMLElement> | null);
      if (!revealed) return false;
      await waitForQuietDom(page, { quiet: 250, limit: 2000 });
      revealed = await page.evaluate(markOpened, element as ElementHandle<HTMLElement> | null) || revealed;
      // The same content needs one scan, but every button that shows it is worth knowing.
      if (scanned.has(revealed)) {
        const names = scanned.get(revealed)!;
        if (!names.includes(name)) names.push(name);
        return true;
      }
      scanned.set(revealed, [name]);
      stats.opened++;
      await scanOpened(page, name);
      return true;
    };
    await open();
    // In an app where typing is the main action, such as a to-do list, the page has little to press until something
    // is added. One entry is typed into a field that sends nothing to a server (no form with an address or a submit
    // button, and never a search, sign-in, contact or payment field), and Enter is pressed. Writes stay blocked, as for
    // every press. What the entry brings (done, edit, delete) is scanned, and later visits see it if the app keeps it.
    const entry = await page.evaluateHandle(() => {
      const visible = (element: HTMLElement) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
      const personal = /search|query|\bq\b|e-?mail|user|login|log in|sign in|password|card|phone|\btel\b|zip|post(?:al)? ?code|address|\bname\b|\bcode\b|otp|coupon|promo/i;
      return [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input:not([type]),input[type=text],textarea")].find((field) => {
        const form = field.form;
        const sends = form && ((form.getAttribute("action") ?? "").replace(/^#.*/, "") !== "" || form.querySelector("button:not([type=button]):not([type=reset]),input[type=submit],input[type=image]"));
        return visible(field) && !field.disabled && !field.readOnly && !field.value && !sends && !field.closest("[role=search],form[role=search]")
          && !personal.test(`${field.name} ${field.id} ${field.getAttribute("placeholder") ?? ""} ${field.getAttribute("aria-label") ?? ""} ${field.getAttribute("autocomplete") ?? ""}`);
      }) ?? null;
    }).then((handle) => handle.asElement() as ElementHandle<HTMLInputElement> | null);
    if (entry) {
      const text = "Item added by the accessibility check";
      await page.evaluate(remember);
      await entry.focus().catch(() => {});
      await page.keyboard.type(text);
      await page.keyboard.press("Enter");
      await waitForQuietDom(page, { quiet: 300, limit: 2000 });
      const added = await page.evaluate((words) => [...document.querySelectorAll<HTMLElement>("body *")].some((element) => !window.__visibleBefore.has(element)
        && element.checkVisibility() && element.innerText?.includes(words)), text);
      if (added) {
        stats.typed++;
        await examine("typing an entry and pressing Enter");
      }
    }
    await open();
    const menus = await count(page, "menus");
    const silent = [];
    for (let index = 0; index < menus; index++) {
      if (late()) break;
      // An open menu changes which ones count as closed, so move away first.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.mouse.move(0, 0);
      const trigger = await pick(page, "menus", index);
      if (!trigger) continue;
      stats.menus++;
      const opened = async () => trigger.evaluate(async (element: HTMLElement) => {
        const menu = element.parentElement?.querySelector<HTMLElement>("ul,ol,[role=menu]");
        if (!menu) return false;
        const end = performance.now() + 500;
        while (!menu.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
          if (performance.now() > end) return false;
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
        return true;
      });
      await trigger.focus();
      let shown = await opened();
      if (!shown) {
        await trigger.hover({ timeout: 1500 }).catch(() => {});
        shown = await opened();
      }
      if (shown && !await trigger.evaluate((element: HTMLElement) => element.hasAttribute("aria-expanded"))) silent.push(await describe(trigger));
      if (shown) {
        const name = await trigger.evaluate((element: HTMLElement) => (element.getAttribute("aria-label") || element.innerText || "a menu").replace(/\s+/g, " ").trim().slice(0, 60));
        await examine(name, await trigger.evaluateHandle((element: HTMLElement) => element.parentElement?.querySelector<HTMLElement>("ul,ol,[role=menu]") ?? null).then((handle) => handle.asElement()));
      }
    }
    if (silent.length) {
      const trigger = page.locator(silent[0].targets[0] as string).first();
      await trigger.focus();
      await record(page, {
        rule: "sr-opened-silently", frame: page.mainFrame(), ...silent[0], targets: silent.flatMap(({ targets }) => targets), count: silent.length,
        summary: `${silent.length} menu${silent.length === 1 ? "" : "s"} opened on focus or hover, but the trigger has no aria-expanded.`,
      });
    }

    await open();
    await checkHoverRows(page, report);
    await open();
    await checkTooltips(page, report);
    await open();
    for (const key of ["j", "k", "s", "/", "?", "n"]) {
      await page.evaluate(remember);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const before = page.url();
      await page.keyboard.press(key);
      const reaction = await page.evaluate(async () => {
        for (const end = performance.now() + 200; performance.now() < end;) {
          const active = document.activeElement;
          if (active && active !== document.body) return `moved focus to ${active.localName}${active.id ? `#${active.id}` : ""}`;
          if ([...document.querySelectorAll<HTMLElement>("dialog,[role=dialog]")].some((item) => item.checkVisibility() && !window.__visibleBefore.has(item))) return "opened a dialog";
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        return null;
      });
      if (reaction || page.url() !== before) {
        await report("kb-character-shortcut", await page.$("body"), `Pressing "${key}" on the page ${reaction ?? "changed the address"}.`);
        await open();
      }
    }
    // Keys screen readers keep for themselves: VoiceOver uses Control+Option (Control+Alt) with most keys, and
    // NVDA uses Control+Alt with the arrows to move through tables. A page shortcut on them cannot be reached.
    const readerKeys = { "Control+Alt+a": "VoiceOver's read all (VO+A)", "Control+Alt+u": "VoiceOver's rotor (VO+U)", "Control+Alt+h": "VoiceOver's help (VO+H)",
      "Control+Alt+Space": "VoiceOver's activate (VO+Space)", "Control+Alt+ArrowRight": "VoiceOver's next item and NVDA's next table column", "Control+Alt+ArrowDown": "NVDA's next table row" };
    for (const [key, used] of Object.entries(readerKeys)) {
      await page.evaluate(remember);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const before = page.url();
      await page.keyboard.press(key);
      const reaction = await page.evaluate(async () => {
        for (const end = performance.now() + 200; performance.now() < end;) {
          const active = document.activeElement;
          if (active && active !== document.body) return `moved focus to ${active.localName}${active.id ? `#${active.id}` : ""}`;
          if ([...document.querySelectorAll<HTMLElement>("dialog,[role=dialog]")].some((item) => item.checkVisibility() && !window.__visibleBefore.has(item))) return "opened a dialog";
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        return null;
      });
      if (reaction || page.url() !== before) {
        await report("kb-sr-shortcut", await page.$("body"), `Pressing ${key.replaceAll("Alt", "Alt (Option)")} on the page ${reaction ?? "changed the address"}. That is ${used}, so screen reader users cannot reach this shortcut.`);
        await open();
      }
    }
    const total = await count(page, "triggers", wide);
    stats.untried = Math.max(0, total - triggerLimit);
    if (wide) stats.alike = Math.max(0, await count(page, "triggers", wide, false, true) - total);
    const reported = new Set<string>();
    const dialogs = new Set<string>();
    // Presses one control and checks what follows. reach() returns the control on a freshly opened page,
    // pressing whatever must be open first. Returns how many controls the press revealed, for a second level.
    const press = async (reach: () => Promise<ElementHandle<HTMLElement> | null>, parentName: string | null = null) => {
      const trigger = await reach();
      if (!trigger) return 0;
      const before = page.url();
      const titleBefore = await page.title();
      await page.evaluate(remember);
      const own = await trigger.evaluate((element: HTMLElement) => {
        const name = (element.getAttribute("aria-label") || element.innerText || element.title || "").replace(/\s+/g, " ").trim().slice(0, 60);
        return name ? `"${name}"` : `an unnamed ${element.localName}${element.classList.length ? ` (.${[...element.classList].join(".")})` : ""}`;
      });
      const label = parentName ? `${own} in what ${parentName} opened` : own;
      const look = await trigger.evaluate(controlState);
      try {
        await trigger.click({ timeout: 1500 });
        stats.controls++;
        if (parentName) stats.inner++;
      } catch {
        stats.failed++;
        return 0;
      }
      const overlay = await page.evaluateHandle(findOverlay);
      const state = await overlay.evaluate((found) => found && { modal: found.modal, certain: found.certain, hasRole: found.hasRole, focused: found.focused });
      // A control with aria-expanded, and no popup type of dialog, opens a disclosure or menu, even when the page
      // dims behind it (Apple's shopping bag), so the dialog rules do not apply.
      if (state?.modal && !state.hasRole && await trigger.evaluate((element: HTMLElement) => element.hasAttribute("aria-expanded") && !/^dialog$/i.test(element.getAttribute("aria-haspopup") ?? ""))) {
        state.modal = false;
      }
      // Scan before the dialog checks, because those close it again.
      const bare = (text: string) => text.replace(/^"(.*)"$/, "$1");
      const revealed = page.url() === before && await examine(parentName ? `${bare(own)}, inside ${bare(parentName)}` : bare(own));
      const inner = wide && !parentName && revealed ? await count(page, "triggers", wide, true) : 0;
      if (state) {
        const panel = (await overlay.getProperty("panel")).asElement();
        const { targets: [selector], computed } = await describe(trigger);
        const opener = `"${computed.name || selector}"`;
        const seen = JSON.stringify((await describe(panel)).targets);
        const options: Partial<PageFinding> = state.certain ? {} : { result: "needs-review" };
        if (!reported.has(seen)) {
          reported.add(seen);
          // A link with a real address that opens a dialog in place acts as a button (UW demo: "click here").
          if (state.modal && page.url() === before && await trigger.evaluate((element: HTMLElement) => element.matches("a[href]") && !/^(?:#|javascript:)/i.test((element.getAttribute("href") ?? "").trim()))) {
            await report("sr-link-as-button", trigger, `${opener} is a link to another address, but pressing it opens a dialog on this page, so a screen reader announces a link where it acts as a button.`, { result: "needs-review" });
          }
          if (state.modal && !state.hasRole) await report("sr-dialog-role", panel, `${opener} opens a dialog that is exposed without a dialog role.`, options);
          if (state.modal && !state.focused) await report("sr-dialog-focus", panel, `${opener} opens a dialog, but focus stays outside it.`, options);
        }
        if (state.modal && state.certain && !dialogs.has(seen)) {
          dialogs.add(seen);
          if (panel) await checkDialog(page, panel, trigger, opener, report);
        }
        // A dialog role says what opened, so only a plain panel needs aria-expanded.
        if (!state.modal && !state.hasRole && !await trigger.evaluate((element: HTMLElement) => element.hasAttribute("aria-expanded"))) {
          await report("sr-opened-silently", trigger, `${opener} opens a panel, but has no aria-expanded.`, await pressedBy(trigger));
        }
      }
      // A toggle that changes how it looks must change its state too, or a screen reader user cannot tell.
      if (!state && page.url() === before) {
        const after = await trigger.evaluate(controlState).catch(() => null);
        const toggled = /^(?:is-)?(?:active|selected|checked|pressed|toggled|on|current|open|liked|starred|favou?rited|following|subscribed)$/i;
        const flipped = after?.connected && after.aria === look.aria
          && [...after.classes.filter((name: string) => !look.classes.includes(name)), ...look.classes.filter((name: string) => !after.classes.includes(name))].find((name) => toggled.test(name));
        if (flipped) await report("sr-state-not-updated", trigger, `Pressing ${label} toggles the class "${flipped}", but no ARIA state such as aria-pressed changes, so a screen reader does not say it is now on or off.`, await pressedBy(trigger));
      }
      // A single-page app that changes the address must move focus to the new content, or announce it.
      const moved = page.url() !== before && page.url().split("#")[0] !== before.split("#")[0];
      if (!state && moved && await page.evaluate(() => Boolean(window.__visibleBefore))) {
        const landed = await page.evaluate(async () => {
          await new Promise((resolve) => setTimeout(resolve, 500));
          const active = document.activeElement;
          const onContent = active && active !== document.body && (active.matches("h1,h2,[role=heading],main,[role=main]") || active.closest<HTMLElement>("main,[role=main]") === active || (active as HTMLElement).tabIndex === -1);
          const live = "[aria-live]:not([aria-live=off]),[role=status],[role=alert]";
          const told = (window.__speechRecorder?.changes() ?? []).some((element) => element.closest<HTMLElement>(live));
          // Some frameworks (Next.js) announce the new page from a live region inside a shadow root,
          // which the recorder cannot see, so a filled live region there counts as announced.
          const roots: ShadowRoot[] = [];
          const walk = (root: ParentNode) => { for (const element of root.querySelectorAll<HTMLElement>("*")) if (element.shadowRoot) { roots.push(element.shadowRoot); walk(element.shadowRoot); } };
          walk(document);
          const shadowTold = roots.some((root) => [...root.querySelectorAll<HTMLElement>(live)].some((region) => region.textContent?.trim()));
          return onContent || told || shadowTold;
        });
        if (!landed) await report("sr-route-focus", trigger, `${label} changed the page to ${new URL(page.url()).pathname} without loading a new page, but focus did not move to the new content and nothing was announced.`);
        // Frameworks set the new title after rendering, sometimes after loading data, so wait up to 1.5 seconds for it.
        const titleAfter = await page.evaluate(async (previous) => {
          for (const end = performance.now() + 1500; performance.now() < end && document.title === previous;) await new Promise((resolve) => setTimeout(resolve, 100));
          return document.title;
        }, titleBefore);
        if (titleAfter === titleBefore) await report("sr-route-title", trigger, `${label} changed the page to ${new URL(page.url()).pathname} without loading a new page, but the title stayed ${JSON.stringify(titleBefore)}.`);
      }
      // A message such as a toast must reach a screen reader too: a live region, or focus moved to it.
      // Revealed content only rules this out when it is a panel with controls, not a toast.
      const panelShown = revealed && await page.evaluate(() => (window.__opened ?? []).some((item) =>
        item.matches("a,button,input,select,textarea,[role=menuitem],[role=option]") || item.querySelector<HTMLElement>("a,button,input,select,textarea,[role=menuitem],[role=option]")));
      // What a press showed in place: a panel (a section, a custom dropdown, a menu) or content that replaced
      // other content (a tab). Neither is a message.
      const shown = revealed ? await page.evaluate((element) => {
        const visible = (item: Element) => item.checkVisibility({ visibilityProperty: true, opacityProperty: true });
        const replaced = (window.__visibleList ?? []).some((item) => item.isConnected && !visible(item) && !element.contains(item) && item.innerText?.trim());
        const opened = window.__opened ?? [];
        const leaves = opened.reduce((total, item) => total + (item.children.length ? [...item.querySelectorAll<HTMLElement>("*")].filter((child) => !child.children.length && child.innerText?.trim()).length : 1), 0);
        const panel = leaves >= 2 || opened.some((item) => item.matches("a,button,input,select,textarea,[role]") || item.querySelector<HTMLElement>("a,button,input,select,textarea,[role]"));
        return { panel, replaced };
      }, trigger).catch(() => ({ panel: false, replaced: false })) : { panel: false, replaced: false };
      // Content shown in place must say it is open: aria-expanded on what opened it. Tabs are left to their own rules.
      if (!state && shown.panel && !shown.replaced && page.url() === before && await trigger.evaluate((element: HTMLElement) => element.isConnected
        && !element.hasAttribute("aria-expanded") && !element.matches("[role=tab],[role=option],[role=menuitem],[role=radio],summary")).catch(() => false)) {
        await report("sr-opened-silently", trigger, `${label} shows more content, but has no aria-expanded, so a screen reader does not say that it opened.`, await pressedBy(trigger));
      }
      if (!state && !panelShown && !shown.panel && !shown.replaced && page.url() === before) {
        const shown = await page.evaluateHandle(readMessage, trigger);
        const note = await shown.evaluate((found) => found && { text: found.text, announced: found.announced, focusMoved: found.focusMoved });
        if (note && !note.announced && !note.focusMoved) {
          await report("sr-message-silent", (await shown.getProperty("message")).asElement(), `${label} shows "${note.text}", but it is not in a live region, so a screen reader does not announce it.`, await pressedBy(trigger, note.text));
        }
        if (note && !note.focusMoved) {
          // How long the message stays. People who read slowly, or use a magnifier, need time to find it.
          const seconds = await shown.evaluate(async (message, limit: number) => {
            const found = message!;
            const start = found.seenAt;
            // A live region usually stays in the page and is only emptied, so the message is gone once its text is.
            const gone = () => !found.message.isConnected || !found.message.checkVisibility({ visibilityProperty: true, opacityProperty: true })
              || !found.message.innerText.replace(/\s+/g, " ").includes(found.text.slice(0, 40));
            while (performance.now() - start < limit * 1000) {
              if (gone()) return (performance.now() - start) / 1000;
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            return null;
          }, messageSeconds());
          if (seconds !== null) await report("sr-message-brief", trigger, `${label} shows "${note.text}", which disappears after about ${Math.max(1, Math.round(seconds))} seconds.`);
        } else if (!note) {
          const changed = await page.evaluateHandle(readChange, trigger);
          const facts = await changed.evaluate((found) => found && { text: found.text });
          if (facts) await report("sr-change-silent", (await changed.getProperty("element")).asElement(), `After ${label}, the text on screen changed to "${facts.text}", but it is not in a live region, so a screen reader does not say so.`, await pressedBy(trigger, facts.text));
        }
      }
      // A control that removes itself must hand focus on.
      const lost = !state && page.url() === before && await trigger.evaluate((element: HTMLElement) =>
        (!element.isConnected || !element.checkVisibility()) && (!document.activeElement || document.activeElement === document.body));
      // A mouse click can lose focus where the keyboard does not, so only a repeat from the keyboard counts.
      let confirmed = false;
      if (lost) {
        await open();
        const again = await reach();
        if (again) {
          await again.focus();
          await page.keyboard.press("Enter");
          confirmed = await again.evaluate(async (element: HTMLElement) => {
            for (const end = performance.now() + 1200; performance.now() < end;) {
              await new Promise((resolve) => setTimeout(resolve, 50));
              if (document.activeElement && document.activeElement !== document.body && document.activeElement !== element) return false;
            }
            return (!element.isConnected || !element.checkVisibility()) && (!document.activeElement || document.activeElement === document.body);
          });
        }
      }
      if (confirmed) {
        const body = await page.$("body");
        await report("kb-focus-lost", body, `${label} disappears when activated, and focus is lost.`);
      }
      if (state || lost || revealed || page.url() !== before) await open();
      return inner;
    };
    let tries = 0;
    for (let index = 0; index < Math.min(total, triggerLimit); index++) {
      if (late()) {
        stats.untried += Math.min(total, triggerLimit) - index;
        break;
      }
      const top = () => pick(page, "triggers", index, wide);
      const opened = await press(top);
      if (!opened) continue;
      // Controls inside a menu, dialog, or panel that this control opened, such as Copy link in a row's menu.
      const name = await top().then((element) => element?.evaluate((node: HTMLElement) => {
        const words = (node.getAttribute("aria-label") || node.innerText || node.title || "").replace(/\s+/g, " ").trim().slice(0, 60);
        return words ? `"${words}"` : `an unnamed ${node.localName}`;
      }));
      for (let inner = 0; inner < Math.min(opened, innerLimit) && tries < innerTotal && !late(); inner++) {
        tries++;
        await press(async () => {
          await open();
          const parent = await top();
          if (!parent) return null;
          await page.evaluate(remember);
          if (!await parent.click({ timeout: 1500 }).then(() => true, () => false)) return null;
          await page.evaluate(async () => { for (const end = performance.now() + 500; performance.now() < end;) await new Promise((resolve) => setTimeout(resolve, 50)); });
          await page.evaluate(markOpened, null as ElementHandle<HTMLElement> | null);
          return pick(page, "triggers", inner, wide, true);
        }, name);
      }
      await open();
    }

    if (submitForms) {
      const forms = await count(page, "forms");
      for (let index = 0; index < forms; index++) {
        if (late()) {
          stats.untried += forms - index;
          break;
        }
        await open();
        const button = await pick(page, "forms", index);
        if (!button) continue;
        const blocked = stats.blocked;
        await page.evaluate(remember);
        try {
          await button.click({ timeout: 1500 });
          stats.forms++;
        } catch {
          stats.failed++;
          continue;
        }
        const outcome = await page.evaluateHandle(readSubmission, button);
        const state = await outcome.evaluate((found) => found && { ...found, message: undefined });
        if (!state) continue;
        const message = (await outcome.getProperty("message")).asElement();
        // A blocked request can cause an error message of its own, so a person must confirm it.
        const options: Partial<PageFinding> = stats.blocked > blocked ? { result: "needs-review" } : {};
        if (!state.announced && !state.focusMoved) {
          await report("sr-form-message-silent", message, `Submitting the empty form shows "${state.text}" with no live region, and focus does not move.`, options);
        }
        if (state.looksLikeError && !state.identified) {
          await report("sr-error-not-identified", message, `The message "${state.text}" does not name a field, and no field is marked invalid.`, options);
        }
        const errors = await page.evaluateHandle(readFieldErrors, button);
        for (const property of (await errors.getProperties()).values()) {
          const facts = await property.evaluate(({ text, linked, marked }) => ({ text, linked, marked }));
          const missing = [!facts.marked && "marked invalid (aria-invalid)", !facts.linked && "linked to its error (aria-describedby or aria-errormessage)"].filter(Boolean).join(" or ");
          await report("sr-error-not-associated", (await property.getProperty("field")).asElement(), `The field shows "${facts.text}" next to it, but is not ${missing}, so a screen reader moving to the field does not hear the error.`, options);
        }
      }
    }
    // 3.2.2.a: changing a setting must not change the context. With the keyboard only, as the guideline says, move
    // each drop-down list to its next option and watch whether the page tries to load another page.
    const selects = await page.evaluate(() => [...document.querySelectorAll<HTMLSelectElement>("select")]
      .filter((select) => !select.disabled && !select.multiple && select.options.length > 1 && select.getClientRects().length && getComputedStyle(select).visibility !== "hidden").length).catch(() => 0);
    for (let index = 0; index < Math.min(selects, 10); index++) {
      if (late()) break;
      await open();
      const select = (await page.$$("select")).length > index ? await page.evaluateHandle((at) => [...document.querySelectorAll<HTMLSelectElement>("select")]
        .filter((item) => !item.disabled && !item.multiple && item.options.length > 1 && item.getClientRects().length && getComputedStyle(item).visibility !== "hidden")[at] ?? null, index) : null;
      const element = select?.asElement() as ElementHandle<HTMLSelectElement> | null | undefined;
      if (!element) continue;
      const before = navigations;
      const urlBefore = page.url();
      await element.focus().catch(() => {});
      await page.keyboard.press("ArrowDown").catch(() => {});
      await page.waitForTimeout(600);
      const left = await page.evaluate((item) => document.activeElement !== item && document.activeElement !== document.body, element).catch(() => false);
      if (navigations > before || page.url() !== urlBefore || left) {
        const warned = await element.evaluate((item) => /\b(?:go(?:es)? to|opens?|navigat|jump|takes you|redirect)\w*/i.test(`${item.labels?.[0]?.innerText ?? ""} ${item.getAttribute("aria-describedby") ? document.getElementById(item.getAttribute("aria-describedby")!)?.innerText ?? "" : ""} ${item.title}`));
        const what = navigations > before || page.url() !== urlBefore ? "the page tried to load another page" : "focus moved away";
        await report("sr-change-on-input", element, `Choosing the next option in this drop-down list with the arrow keys made a change of context: ${what}. Keyboard users cannot browse the options without leaving.${warned ? " A label or description mentions it; check that the warning is visible before the list." : ""}`, warned ? { result: "needs-review" } : {});
      }
    }
    openers = [...scanned.values()].filter((names) => names.length > 1);
  } finally {
    await watch?.stop().catch(() => {});
    await context.close();
  }
  return { ...stats, openers };
}
