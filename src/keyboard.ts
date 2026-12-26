import axe from "axe-core";
import { findJumps } from "./order.ts";
import type { Jump } from "./order.ts";
import { decodePng } from "./png.ts";
import type { Page } from "playwright";
import type { PageFinding } from "./discover.ts";
import type { Box, Finding } from "./types.ts";

// One Tab stop, as the page describes it the first time focus reaches it.
export interface KeyboardStop {
  index: number;
  seen?: false;
  text: string;
  kind: string;
  look: string;
  hidden: boolean;
  offscreen: boolean;
  covered: boolean;
  // What covers it, as a short description of the fixed or sticky element, such as header.site-top.
  coveredBy?: string | null;
  // The cover is a cookie or consent notice that stayed open, not part of the page's own design.
  consentCover?: boolean;
  pinned: boolean;
  frame: boolean;
  static: boolean;
  field: boolean;
  looksDisabled: "announced" | "silent" | null;
  rtl: boolean;
  box: Box;
  // The element took focus and its own script took focus away again at once (onfocus="blur()").
  thrown?: boolean;
}

// Focus came back to a stop already seen.
export interface SeenStop {
  index: number;
  seen: true;
  frame: boolean;
}

// A control that Tab never reached.
export interface MissedStop {
  index: number;
  text: string;
  tag?: string;
  removed: boolean;
  impossible: boolean;
}

// What the page checks pass on: a finding still to be recorded, with the frame it was found in.
type KeyboardFinding = PageFinding;

// The keyboard pass: Tab from the top of the page to the end, and look at every stop.
const controls = "a[href],button,input:not([type=hidden]),select,textarea,summary,[contenteditable=true],[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=combobox],[role=textbox],[role=slider],[role=spinbutton]";

// Chromium keeps the place of a removed element as the starting point, so the next Tab enters at the top.
export const startAtTop = (page: Page) => page.evaluate(() => {
  const start = document.createElement("span");
  start.tabIndex = -1;
  document.body.prepend(start);
  start.focus({ preventScroll: true });
  start.remove();
  window.scrollTo(0, 0);
});

function install() {
  const look = (element: HTMLElement) => {
    const read = (target: Element, pseudo?: string) => {
      const style = getComputedStyle(target, pseudo);
      return [style.outlineStyle, style.outlineWidth, style.outlineColor, style.boxShadow, style.borderTopColor, style.borderBottomColor, style.borderTopWidth, style.borderBottomWidth,
        style.backgroundColor, style.backgroundImage, style.color, style.textDecorationLine, style.transform, style.opacity, pseudo ? style.content : ""].join();
    };
    return [element, element.parentElement, element.parentElement?.parentElement].filter((item) => item instanceof Element)
      .map((item, index) => (index ? read(item) : [read(item), read(item, "::before"), read(item, "::after")].join("|"))).join("#");
  };
  const shown = (element: HTMLElement) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const textOf = (element: HTMLElement) => (element.getAttribute("aria-label") || (element as HTMLInputElement).labels?.[0]?.innerText || element.innerText || element.title || element.getAttribute("placeholder") || "").replace(/\s+/g, " ").trim().slice(0, 60);
  // Frames and native players hold several Tab stops of their own.
  const inner = (element: HTMLElement) => ["iframe", "video", "audio", "object", "embed"].includes(element.localName);
  const reactClick = (element: HTMLElement) => Object.keys(element).some((key) => /^__react(?:Props|EventHandlers)\$/.test(key)
    && typeof (element as unknown as Record<string, { onClick?: unknown } | undefined>)[key]?.onClick === "function");
  // Read as form controls, since the checks below look at type, labels, href, name, and form where they exist.
  type Control = HTMLInputElement & { href?: string };
  const stops: Control[] = [];
  // The last element that took focus, so a page that takes focus away at once can be told from the end of the page.
  let lastIn: Control | null = null;
  document.addEventListener("focus", (event) => { lastIn = (event.composedPath()[0] as Control | undefined) ?? null; }, true);
  window.__keyboard = {
    stops, look, textOf,
    async stop(selector: string): Promise<KeyboardStop | SeenStop | null> {
      let element = document.activeElement as Control | null;
      while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement as Control;
      if (!element || element === document.body || element === document.documentElement) {
        // Focus is on nothing, but Tab did move it to a control first: that control's own script took it away.
        const lost = lastIn;
        lastIn = null;
        if (!lost || !lost.isConnected || lost === document.body || stops.includes(lost) || !lost.matches?.(selector)) return null;
        stops.push(lost);
        const rect = lost.getBoundingClientRect();
        return {
          index: stops.length - 1, text: textOf(lost), kind: lost.getAttribute("role") || (lost.localName === "a" ? "link" : lost.type || lost.localName), look: look(lost),
          hidden: false, offscreen: false, covered: false, pinned: false, frame: false, static: false, field: false, looksDisabled: null, rtl: false, thrown: true,
          box: { left: rect.left + scrollX, top: rect.top + scrollY, right: rect.right + scrollX, bottom: rect.bottom + scrollY },
        };
      }
      lastIn = null;
      const known = stops.indexOf(element);
      if (known >= 0) return { index: known, seen: true, frame: inner(element) };
      const box = () => element!.getBoundingClientRect();
      const inside = () => box().bottom > 0 && box().right > 0 && box().top < innerHeight && box().left < innerWidth;
      // Smooth scrolling needs a moment to bring the element into view.
      for (const end = performance.now() + 600; !inside() && performance.now() < end;) await new Promise((resolve) => setTimeout(resolve, 40));
      const proxy = [...element.labels ?? []].some((label) => shown(label) && label.getBoundingClientRect().width > 1);
      const invisible = () => (!shown(element) || box().width <= 1 || box().height <= 1) && !proxy && !/^(?:checkbox|radio|file)$/.test(element.type ?? "");
      // A skip link can fade or slide in after it receives focus.
      for (const end = performance.now() + 600; invisible() && performance.now() < end;) await new Promise((resolve) => setTimeout(resolve, 40));
      const hidden = invisible();
      // Scrolling into view can still be moving, which would put every sample point on other content. Wait
      // until the box stays put for two frames (at most 800 ms) before looking at what is on top of it.
      const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      for (let still = 0, last = box().top, end = performance.now() + 800; still < 2 && performance.now() < end;) {
        await frame();
        const now = box().top;
        still = Math.abs(now - last) < 0.5 ? still + 1 : 0;
        last = now;
      }
      const { left, top, right, bottom, width, height } = box();
      let cover: Element | null = null;
      if (!hidden && inside()) {
        const root = element.getRootNode() as Document | ShadowRoot;
        const related = (item: Element) => item === element || element.contains(item) || item.contains(element) || [...element.labels ?? []].some((label) => label.contains(item));
        // Fixed or sticky content covers the element only if it is not the same bar the element sits in.
        const pinnedCover = (item: Element) => {
          for (let at: Element | null = item; at; at = at.parentElement) {
            if (["fixed", "sticky"].includes(getComputedStyle(at).position)) return at.contains(element) ? null : at;
          }
          return null;
        };
        const points = [0.1, 0.5, 0.9].flatMap((x) => [0.2, 0.5, 0.8].map((y) => [left + width * x, top + height * y]))
          .filter(([x, y]) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight);
        const tops = points.map(([x, y]) => root.elementFromPoint(x, y)).filter((item): item is Element => Boolean(item));
        // "Fully covered" means every point that can be seen lands on one fixed or sticky layer, none on the element.
        const covers = tops.map((item) => (related(item) ? null : pinnedCover(item)));
        if (tops.length >= 3 && covers.every(Boolean)) cover = covers[0];
      }
      let pinned = false;
      for (let item: Element | null = element; item instanceof Element; item = item.parentElement) if (["fixed", "sticky"].includes(getComputedStyle(item).position)) pinned = true;
      const role = element.getAttribute("role");
      const scrolls = element.scrollHeight > element.clientHeight + 1 || element.scrollWidth > element.clientWidth + 1;
      stops.push(element);
      return {
        index: stops.length - 1, text: textOf(element), kind: element.getAttribute("role") || (element.localName === "a" ? "link" : element.type || element.localName), look: look(element), hidden, offscreen: !hidden && !inside(), covered: Boolean(cover), coveredBy: cover ? `${cover.localName}${cover.id ? `#${cover.id}` : ""}${[...cover.classList].slice(0, 2).map((name) => `.${name}`).join("")}` : null,
        consentCover: Boolean(cover && (/consent|cookie|gdpr|sp_message|onetrust|didomi|truste|usercentrics|qc-cmp|cybot|\bcmp/i.test(`${cover.id} ${cover.getAttribute("class") ?? ""}`)
          || [...cover.querySelectorAll("iframe")].some((frame) => /consent|privacy-mgmt|sourcepoint|onetrust|didomi|trustarc|cookie|\bcmp/i.test(`${frame.getAttribute("src") ?? ""} ${frame.id} ${frame.title}`)))), pinned,
        frame: inner(element),
        static: !element.matches(selector) && !role && !element.title && !scrolls && !inner(element) && !window.__speechRecorder?.clickable(element) && !reactClick(element)
          && !element.querySelector<HTMLElement>("[title]") && !element.closest<HTMLElement>("[contenteditable]"),
        field: element.matches("input:not([type=checkbox],[type=radio],[type=button],[type=submit],[type=range],[type=file],[type=image]),textarea,[contenteditable]"),
        looksDisabled: element.getAttribute("aria-disabled") === "true" ? "announced" : [...element.classList].some((name) => /^(?:is-)?disabled$/i.test(name)) ? "silent" : null,
        rtl: getComputedStyle(element).direction === "rtl",
        box: { left: left + scrollX, top: top + scrollY, right: right + scrollX, bottom: bottom + scrollY },
      };
    },
    looks: () => stops.map((element) => (element.isConnected ? look(element) : null)),
    // Controls inside a menu, tab list, or radio group share one Tab stop, so the group counts as reached.
    // keep: false looks without recording, for the trap probe, so the final list still has every miss.
    missed(selector: string, keep = true) {
      const groups = "[role=menu],[role=menubar],[role=tablist],[role=radiogroup],[role=listbox],[role=tree],[role=grid],[role=treegrid],[role=toolbar]";
      const reached = (element: HTMLElement) => stops.some((stop) => stop === element || stop.contains(element) || element.contains(stop));
      const addresses = new Set(stops.map((stop) => stop.href).filter(Boolean));
      const modal = [...document.querySelectorAll<HTMLElement>("dialog:modal,[aria-modal=true]")].find(shown);
      const clipped = (element: HTMLElement) => {
        const box = element.getBoundingClientRect();
        for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
          const area = parent.getBoundingClientRect();
          if (/hidden|clip/.test(getComputedStyle(parent).overflow) && (box.right <= area.left || box.left >= area.right || box.bottom <= area.top || box.top >= area.bottom)) return true;
        }
        return box.right + scrollX <= 0 || box.bottom + scrollY <= 0;
      };
      return [...document.querySelectorAll<Control>(selector)].filter((element) => {
        const { width, height } = element.getBoundingClientRect();
        // A positive tabindex comes before the starting point of this pass. Axe reports it separately.
        if (element.tabIndex > 0) return false;
        if (!shown(element) || width < 2 || height < 2 || element.matches(":disabled,[aria-disabled=true]") || element.closest<HTMLElement>("[inert],[aria-hidden=true]")) return false;
        if (modal && !modal.contains(element)) return false;
        if (reached(element) || clipped(element) || (element.href && addresses.has(element.href))) return false;
        const group = element.closest<HTMLElement>(groups);
        if (group && (stops.some((stop) => group.contains(stop)) || group.getAttribute("aria-activedescendant"))) return false;
        // Suggestions belong to the field that controls them, where arrow keys select them.
        for (let item: HTMLElement | null = element; item && item !== document.body; item = item.parentElement) {
          if (item.id && document.querySelector<HTMLElement>(`[aria-controls~="${CSS.escape(item.id)}"][role=combobox],[aria-owns~="${CSS.escape(item.id)}"],input[aria-controls~="${CSS.escape(item.id)}"]`)) return false;
        }
        if (element.type === "radio" && stops.some((stop) => stop.type === "radio" && stop.name === element.name && stop.form === element.form)) return false;
        return !element.parentElement?.closest(selector);
      }).map((element): MissedStop => {
        if (!keep) return { index: -1, text: textOf(element), removed: element.hasAttribute("tabindex") && element.tabIndex < 0, impossible: element.tabIndex < 0 && !element.hasAttribute("tabindex") };
        stops.push(element);
        return { index: stops.length - 1, text: textOf(element), tag: `${element.localName} ${element.className}`, removed: element.hasAttribute("tabindex") && element.tabIndex < 0, impossible: element.tabIndex < 0 && !element.hasAttribute("tabindex") };
      });
    },
  };
}

const describe = (page: Page, indexes: number[]) => page.evaluate((list) => {
  window.axe.teardown();
  window.axe.setup(document);
  const elements = list.map((index: number) => window.__keyboard.stops[index]).filter((element: HTMLElement) => element?.isConnected && window.axe.utils.getNodeFromTree(element));
  const result = {
    targets: elements.slice(0, 10).map((element: HTMLElement) => window.axe.utils.getSelector(element)),
    html: (elements[0]?.cloneNode(false) as Element | undefined)?.outerHTML.replace(/ value="[^"]*"/, "").slice(0, 1200) ?? "",
    computed: elements[0] ? { name: window.axe.commons.text.accessibleText(elements[0]), role: window.axe.commons.aria.getRole(elements[0]) } : null,
  };
  window.axe.teardown();
  return result;
}, indexes);

// Some designs draw focus where styles cannot show it, so the pixels decide.
async function changesOnFocus(page: Page, index: number) {
  const shot = async (focused: boolean) => {
    const clip = await page.evaluate(([at, on]: [number, boolean]) => {
      const element = window.__keyboard.stops[at];
      if (on) element.focus();
      else element.blur();
      const { left, top, width, height } = element.getBoundingClientRect();
      const x = Math.max(0, left - 10);
      const y = Math.max(0, top - 10);
      return { x, y, width: Math.min(innerWidth, left + width + 10) - x, height: Math.min(innerHeight, top + height + 10) - y };
    }, [index, focused] as [number, boolean]);
    if (clip.width < 1 || clip.height < 1) return null;
    return decodePng(await page.screenshot({ clip, scale: "css", animations: "disabled", timeout: 5000 })).pixels;
  };
  const [on, off] = [await shot(true), await shot(false)];
  return !on || !off || !on.equals(off);
}

// Forced colors replace colours, backgrounds, and shadows with the user's own, and Chromium only
// emulates the media query, not that painting. So compare the focus styles that survive it: outlines,
// border widths and styles, underlines, size, weight, and generated content. The page's own
// forced-colors CSS applies, because the media query is emulated.
async function survivesForcedColors(page: Page, index: number) {
  return page.evaluate((at) => {
    const element = window.__keyboard.stops[at];
    const read = () => {
      const style = getComputedStyle(element);
      const outline = style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 ? `${style.outlineStyle} ${style.outlineWidth} ${style.outlineOffset}` : "none";
      const border = (name: string) => style.getPropertyValue(name);
      const parts = ["top", "right", "bottom", "left"].map((side) => (border(`border-${side}-style`) === "none" ? "0" : `${border(`border-${side}-style`)} ${border(`border-${side}-width`)}`));
      const pseudo = ["::before", "::after"].map((name) => {
        const part = getComputedStyle(element, name);
        return [part.content, part.outlineStyle, part.outlineWidth, part.borderTopStyle, part.borderTopWidth, part.borderBottomStyle, part.borderBottomWidth].join(" ");
      }).join(" ");
      const { width, height } = element.getBoundingClientRect();
      return [outline, ...parts, style.textDecorationLine, style.fontWeight, style.transform, `${Math.round(width)}x${Math.round(height)}`, pseudo, style.visibility, style.opacity, style.display].join("|");
    };
    // A control shown only while its group has focus (visibility: hidden until :focus-within) refuses
    // focus from a blurred page. Tab reached it from the stop before, so read it from there.
    const before = window.__keyboard.stops[at - 1];
    (document.activeElement as HTMLElement | null)?.blur();
    element.focus();
    const direct = document.activeElement === element;
    element.blur();
    if (!direct) before?.focus();
    const off = read();
    element.focus();
    if (document.activeElement !== element) return true;
    const on = read();
    element.blur();
    return on !== off;
  }, index);
}

// wraps: the page is a desktop app's window, where Tab goes from the last control back to the first, with no
// browser address bar to leave to. A window with one control then keeps focus on it, which is not a trap.
export async function keyboardPass(page: Page, { limit = 400, wraps = false } = {}) {
  await page.evaluate(install);
  await page.evaluate(axe.source);
  const address = page.url();
  let opened = 0;
  const popup = () => { opened++; };
  page.context().on("page", popup);
  await startAtTop(page);
  const stops: KeyboardStop[] = [];
  const findings: KeyboardFinding[] = [];
  const add = async (rule: string, indexes: number[], summary: string, options: Partial<KeyboardFinding> = {}) => findings.push({
    rule, summary, count: indexes.length, frame: page.mainFrame(), foundBy: "Keyboard check", ...await describe(page, indexes), ...options,
  });
  let end = "limit";
  let last: KeyboardStop | null = null;
  let still = 0;
  // A page that has just loaded starts Tab at the lowest positive tabindex. Focusing an element at the top
  // of the page, as startAtTop does, would skip those, so start there the way a fresh page would.
  const positive = await page.evaluate(() => {
    const ranked = [...document.querySelectorAll<HTMLElement>("[tabindex]")].filter((element) => element.tabIndex > 0 && element.checkVisibility())
      .sort((a, b) => a.tabIndex - b.tabIndex);
    ranked[0]?.focus();
    return Boolean(ranked[0]);
  });
  for (let press = 0; press < limit; press++) {
    if (press > 0 || !positive) await page.keyboard.press("Tab");
    if (page.url().split("#")[0] !== address.split("#")[0]) return { findings, stops, end: "page-changed", moved: last?.text ?? "the page" };
    const stop = await page.evaluate((selector: string) => window.__keyboard.stop(selector), controls);
    if (opened) {
      await add("kb-change-on-focus", [stop?.index ?? last?.index ?? 0], `Moving focus to "${(stop && !stop.seen ? stop.text : undefined) ?? last?.text}" opened a new window.`);
      opened = 0;
    }
    if (!stop) {
      end = "end-of-page";
      break;
    }
    if (stop.seen) {
      // Focus can take many steps inside a frame while the frame stays the same.
      if (stop.frame && still++ < 80) continue;
      if (last?.index !== stop.index) {
        // Coming back to the first stop is the end of the page. Coming back to a later stop means Tab
        // goes round a few controls and never reaches the rest: a trap, if Shift+Tab and Escape do not help.
        const first = stops[0];
        // Coming back to the first stop while visible controls were never reached is a loop too.
        const unreached = stop.index === first?.index
          ? (await page.evaluate((selector: string) => window.__keyboard.missed(selector, false), controls)).filter((item) => !item.impossible && !item.removed).length : 0;
        if (first && (stop.index !== first.index || unreached) && !stop.frame) {
          const loop = stops.slice(stops.findIndex((item) => item.index === stop.index));
          const leaves = async (keys: string[]) => {
            for (const key of keys) await page.keyboard.press(key);
            const now = (await page.evaluate((selector: string) => window.__keyboard.stop(selector), controls))?.index;
            return !loop.some((item) => item.index === now);
          };
          if (!await leaves(["Escape", "Tab"]) && !await leaves(["Shift+Tab", "Shift+Tab", "Shift+Tab"])) {
            await add("kb-trap", loop.map(({ index }) => index), `Tab goes round ${loop.slice(0, 4).map(({ text }) => `"${text || "unnamed"}"`).join(", ")} and never reaches the rest of the page, and Shift+Tab and Escape do not get out.`);
            end = "stuck";
            break;
          }
        }
        end = "cycle";
        break;
      }
      if (wraps && stops.length === 1 && !stop.frame
        && !(await page.evaluate((selector: string) => window.__keyboard.missed(selector, false), controls)).filter((item) => !item.impossible && !item.removed).length) {
        end = "cycle";
        break;
      }
      const leaves = async (keys: string[]) => {
        for (const key of keys) await page.keyboard.press(key);
        return (await page.evaluate((selector: string) => window.__keyboard.stop(selector), controls))?.index !== stop.index;
      };
      if (stop.frame || (!await leaves(["Escape", "Tab"]) && !await leaves(["Shift+Tab"]) && !await leaves(["Alt+Tab"]) && !await leaves(["Control+m", "Tab"]))) {
        await add("kb-trap", [stop.index], `Focus stayed on "${last?.text || "this element"}" after Tab, Shift+Tab, and Escape.`);
      }
      end = "stuck";
      break;
    }
    still = 0;
    stops.push(stop);
    last = stop;
  }
  page.context().off("page", popup);

  const each = async (rule: string, matches: (stop: KeyboardStop) => unknown, summary: (found: KeyboardStop[], names: string) => string, options?: Partial<KeyboardFinding>) => {
    const found = stops.filter(matches);
    if (found.length) await add(rule, found.map(({ index }) => index), summary(found, found.slice(0, 4).map(({ text }) => `"${text || "unnamed"}"`).join(", ")), options);
  };
  await each("kb-focus-thrown", (stop) => stop.thrown, (found, names) => `${names} ${found.length === 1 ? "takes" : "take"} focus and ${found.length === 1 ? "its" : "their"} own script removes it at once, so nothing on screen shows where focus is.`);
  await each("kb-focus-hidden", (stop) => stop.hidden, (found, names) => `${found.length} stop${found.length === 1 ? " is" : "s are"} invisible while focused: ${names}.`);
  // A cookie notice that the scan could not close covers everything behind it. That says nothing about the page itself,
  // so those stops are counted once, as a note to close the notice and test again.
  await each("kb-focus-covered", (stop) => stop.covered && stop.consentCover, (found) => `A cookie or consent notice that stayed open (${found[0].coveredBy}) covered ${found.length} focused ${found.length === 1 ? "control" : "controls"}. Close the notice, then check focus again.`, { result: "advisory" });
  await each("kb-focus-covered", (stop) => stop.offscreen || (stop.covered && !stop.consentCover), (found, names) => `${names} received focus but ${found.some((stop) => stop.covered) ? `was fully covered by fixed content${found.find((stop) => stop.coveredBy)?.coveredBy ? ` (${found.find((stop) => stop.coveredBy)!.coveredBy})` : ""}` : "stayed outside the visible area"}.`);
  await each("kb-disabled-stop", (stop) => stop.looksDisabled === "silent", (_found, names) => `${names} looks disabled and takes focus, but is not announced as disabled.`);
  await each("kb-disabled-stop", (stop) => stop.looksDisabled === "announced", (_found, names) => `${names} is disabled but still takes focus. It is announced as disabled, so this is a best practice, not a WCAG failure.`, { result: "advisory" });
  await each("kb-static-stop", (stop) => stop.static, (_found, names) => `${names} takes focus, but is not interactive.`);

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const rest = await page.evaluate(() => window.__keyboard.looks());
  const plain = stops.filter((stop) => !stop.thrown && !stop.frame && !stop.hidden && !stop.offscreen && !stop.covered && rest[stop.index] === stop.look).slice(0, 25);
  const silent: KeyboardStop[] = [];
  for (const stop of plain) if (!await changesOnFocus(page, stop.index).catch(() => true)) silent.push(stop);
  for (const [field, result] of [[false, undefined], [true, "needs-review"]] as const) {
    const found = silent.filter((stop) => stop.field === field);
    if (found.length) {
      await add("kb-no-indicator", found.map(({ index }) => index), `Nothing changes on screen when ${found.slice(0, 4).map(({ text }) => `"${text || "unnamed"}"`).join(", ")} receives focus${field ? ", apart from the text cursor" : ""}.`, result ? { result } : {});
    }
  }

  // Windows high contrast (forced colors) removes box shadows and background colors, so a focus style
  // made only of those disappears. Look again at controls that do show focus normally.
  // Every visible stop that shows focus counts, also one whose style changed on focus (which "plain" leaves out).
  const shown = stops.filter((stop) => !stop.thrown && !stop.frame && !stop.hidden && !stop.offscreen && !stop.covered && !silent.includes(stop)).slice(0, 12);
  if (shown.length) {
    await page.emulateMedia({ forcedColors: "active" });
    try {
      const lost: KeyboardStop[] = [];
      for (const stop of shown) if (!await survivesForcedColors(page, stop.index).catch(() => true)) lost.push(stop);
      if (lost.length) {
        await add("kb-no-indicator-forced-colors", lost.map(({ index }) => index), `In Windows high contrast mode, nothing changes on screen when ${lost.slice(0, 4).map(({ text }) => `"${text || "unnamed"}"`).join(", ")} receives focus.`);
      }
    } finally {
      await page.emulateMedia({ forcedColors: "none" });
    }
  }

  const jumps = findJumps(stops.filter((stop) => !stop.hidden && !stop.frame && stop.text));
  for (let index = 0; index < jumps.length; index++) {
    const run = [jumps[index]];
    while (jumps[index + 1]?.previous === run.at(-1)!.item) run.push(jumps[++index]);
    if (run.length < 2) continue;
    const order = [run[0].previous, ...run.map(({ item }) => item)];
    await add("kb-focus-order", order.map((item) => item.index), `Focus moves ${order.slice(0, 6).map(({ text }) => `"${text}"`).join(", then ")}, against the order on screen.`);
  }

  // Only a pass that saw the whole page can say what was missed.
  if (end === "end-of-page" || end === "cycle") {
    const missed = await page.evaluate((selector: string) => window.__keyboard.missed(selector), controls);
    const reasons: [(item: MissedStop) => boolean, string, Partial<KeyboardFinding>][] = [
      [(item) => item.impossible, "cannot take focus at all, because the element has a role but no tabindex", {}],
      [(item) => !item.impossible, "was never reached with Tab", { result: "needs-review" }],
    ];
    for (const [matches, reason, options] of reasons) {
      const groups = Map.groupBy(missed.filter(matches), ({ tag }) => tag);
      for (const group of groups.values()) {
        const names = group.slice(0, 4).map(({ text }) => `"${text || "unnamed"}"`).join(", ");
        await add("kb-not-reachable", group.map(({ index }) => index), `${names}${group.length > 4 ? ` and ${group.length - 4} more` : ""} ${reason}${group.some((item) => item.removed) ? ". It has tabindex=\"-1\". Check whether arrow keys reach it" : ""}.`, options);
      }
    }
  }
  return { findings, stops: stops.map(({ index, text, kind, box }) => ({ index, text, kind, box })), end };
}

// Reads the code for keyboard problems that need no key press.
export async function keyboardMarkup(page: Page) {
  await page.evaluate(axe.source);
  const found = await page.evaluate(() => {
    const shown = (element: HTMLElement) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    const keys = [...document.querySelectorAll<HTMLElement>("[accesskey]")].filter(shown);
    const handler = (element: HTMLElement, names: string[]) => Object.keys(element).some((key) => /^__react(?:Props|EventHandlers)\$/.test(key)
      && names.some((name) => typeof (element as unknown as Record<string, Record<string, unknown> | undefined>)[key]?.[name] === "function"));
    // A key handler on a surrounding widget usually serves the controls inside it.
    const typedNear = (element: HTMLElement) => {
      for (let item: HTMLElement | null = element; item && item !== document.body; item = item.parentElement) if (window.__speechRecorder?.typed(item)) return true;
      return false;
    };
    const mute = [...document.querySelectorAll<HTMLElement>("[role=button],[role=link],[role=checkbox],[role=switch]")].filter((element) => shown(element) && element.tabIndex >= 0
      && !element.matches("a[href],button,input,summary") && (window.__speechRecorder?.clickable(element) || element.onclick || handler(element, ["onClick"]))
      && !typedNear(element) && !element.onkeydown && !element.onkeyup && !element.onkeypress && !handler(element, ["onKeyDown", "onKeyUp", "onKeyPress"]));
    window.axe.teardown();
    window.axe.setup(document);
    const facts = (elements: HTMLElement[]) => ({ targets: elements.slice(0, 10).map((element: HTMLElement) => window.axe.utils.getSelector(element)), html: (elements[0].cloneNode(false) as Element).outerHTML.slice(0, 1200), count: elements.length,
      computed: { name: window.axe.commons.text.accessibleText(elements[0]), role: window.axe.commons.aria.getRole(elements[0]) } });
    const result: Finding[] = [];
    // In Chrome and Safari on a Mac an access key is Control+Option plus the key: VoiceOver's own modifier.
    // In Chrome and Edge on Windows it is Alt plus the key, and Alt+D, Alt+E, and Alt+F belong to the browser.
    const letters = keys.map((element) => element.accessKey).slice(0, 8);
    const browserKeys = letters.filter((key) => /^[def]$/i.test(key));
    if (keys.length) result.push({ rule: "kb-shortcut", summary: `The page defines access keys: ${letters.join(", ")}. On a Mac they are Control+Option plus the key, which VoiceOver uses for its own commands (${letters.map((key) => `VO+${key.toUpperCase()}`).join(", ")}), so VoiceOver users cannot use them.${browserKeys.length ? ` On Windows, Alt+${browserKeys.map((key) => key.toUpperCase()).join(", Alt+")} also belong to the browser.` : ""} Check them with NVDA and VoiceOver running.`, ...facts(keys) });
    if (mute.length) result.push({ rule: "kb-no-key-handler", summary: `${mute.length} custom control${mute.length === 1 ? " has" : "s have"} a click handler but no key handler. Press Enter and Space to check.`, ...facts(mute) });
    window.axe.teardown();
    return result;
  });
  return found.map((finding) => ({ ...finding, frame: page.mainFrame(), foundBy: "Keyboard check" }));
}

// A skip link must move focus: after activating it, the next Tab lands in or after its target.
export async function skipLinkCheck(page: Page) {
  await page.evaluate(axe.source);
  await startAtTop(page);
  const links = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("a[href^='#']")]
    .filter((link) => (link.getAttribute("href") ?? "").length > 1 && /\b(?:skip|jump|go)\b.*\b(?:content|main|navigation|nav)\b|\bmain content\b/i.test(link.innerText || link.getAttribute("aria-label") || ""))
    .slice(0, 3).map((link) => ({ href: link.getAttribute("href") ?? "", text: (link.innerText || link.getAttribute("aria-label") || "").trim().slice(0, 60) })));
  const findings: KeyboardFinding[] = [];
  for (const { href, text } of links) {
    const facts = await page.evaluate((value: string) => {
      window.axe.setup?.(document);
      const link = [...document.querySelectorAll<HTMLElement>("a[href^='#']")].find((item) => item.getAttribute("href") === value);
      const target = document.getElementById(decodeURIComponent(value.slice(1))) ?? document.getElementsByName(decodeURIComponent(value.slice(1)))[0];
      const result = { exists: Boolean(target), targets: link ? [window.axe.utils.getSelector(link)] : [], html: (link?.cloneNode(false) as Element | undefined)?.outerHTML.slice(0, 600) ?? "" };
      window.axe.teardown?.();
      return result;
    }, href);
    let moved = false;
    if (facts.exists) {
      await startAtTop(page);
      await page.locator(`a[href="${href.replaceAll('"', '\\"')}"]`).first().focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      const landed = (value: string) => {
        const target = document.getElementById(decodeURIComponent(value.slice(1))) ?? document.getElementsByName(decodeURIComponent(value.slice(1)))[0];
        const active = document.activeElement;
        if (!target || !active || active === document.body) return false;
        return target === active || target.contains(active) || Boolean(target.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING);
      };
      // A target that takes focus itself passes at once; otherwise the next Tab must land after it.
      // When nothing focusable follows the target, that Tab leaves the page, so the target is checked first.
      moved = await page.evaluate(landed, href);
      if (!moved) {
        await page.keyboard.press("Tab");
        moved = await page.evaluate(landed, href);
      }
    }
    if (!moved) {
      findings.push({
        rule: "kb-skip-link", frame: page.mainFrame(), foundBy: "Keyboard check", count: 1, targets: facts.targets, html: facts.html,
        summary: facts.exists ? `"${text}" does not move focus: the next Tab after it does not land in ${href}.` : `"${text}" points to ${href}, which is not on the page.`,
      });
    }
  }
  await startAtTop(page);
  return findings;
}

// At 200% zoom (640 CSS pixels wide) and at 320 pixels (WCAG reflow), the layout can change so that
// Tab no longer follows what is on screen. Reports orders that run against the layout only at the
// narrow width, so a problem already found at full width is not reported twice.
export async function reflowPass(page: Page, wideStops: Pick<KeyboardStop, "index" | "text" | "kind" | "box">[], { widths = [640, 320], limit = 60 } = {}) {
  const original = page.viewportSize();
  const key = (jump: Jump) => `${jump.previous.text}\u0000${jump.item.text}`;
  const wide = new Set(findJumps(wideStops.filter((stop) => stop.text && stop.box)).map(key));
  const findings: KeyboardFinding[] = [];
  try {
    for (const width of widths) {
      await page.setViewportSize({ width, height: original?.height ?? 800 });
      await page.waitForTimeout(150);
      await page.evaluate(install);
      await startAtTop(page);
      const stops: KeyboardStop[] = [];
      for (let press = 0; press < limit; press++) {
        await page.keyboard.press("Tab");
        const stop = await page.evaluate((selector: string) => window.__keyboard.stop(selector), controls);
        if (!stop || stop.seen) break;
        stops.push(stop);
      }
      const jumps = findJumps(stops.filter((stop) => !stop.hidden && !stop.frame && stop.text)).filter((jump) => !wide.has(key(jump)));
      if (jumps.length) {
        const order = [jumps[0].previous, ...jumps.map(({ item }) => item)].slice(0, 6);
        findings.push({
          rule: "kb-reflow-order", foundBy: "Keyboard check", frame: page.mainFrame(), count: jumps.length,
          ...await describe(page, order.map((item) => item.index)),
          summary: `At ${width} pixels wide${width === 640 ? " (200% zoom)" : ""}, focus moves ${order.map(({ text }) => `"${text}"`).join(", then ")}, against the order on screen.`,
        });
        break;
      }
    }
  } finally {
    if (original) await page.setViewportSize(original);
    await startAtTop(page);
  }
  return findings;
}
