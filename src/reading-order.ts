import "./env.ts";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import axe from "axe-core";
import { chromium } from "playwright";
import { electronBrowser, electronSetting, electronStart, frontAppPattern } from "./electron.ts";
import type { ElectronSetting } from "./electron.ts";
import { acceptCookies, bannerNote, grantPermissions, mediaArguments, passCookieNotice } from "./consent.ts";
import { recordSpeech, runRecord } from "./discover.ts";
import { evidenceMode, redactEvidence } from "./evidence.ts";
import { messageOf, targetUrl, writeJson } from "./files.ts";
import { sessionForRole } from "./sign-in.ts";
import { findJumps } from "./order.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { drawReadingMap, takeOverview } from "./focus-map.ts";
import { encodePng } from "./png.ts";
import { screenshotSetting } from "./run-media.ts";
import { finishClip, startClip, videoSettings } from "./video.ts";
import type { VideoRecorder, VideoSettings } from "./video.ts";
import { writeHtmlReport } from "./reporting.ts";
import { writeResults } from "./results.ts";
import { neverPress } from "./app-context.ts";
import { createReader, maximalPhrases, readerSetup } from "./screen-readers.ts";
import { listenToApp, repeatMode, tabFindings, tabWalk } from "./heard-tab.ts";
import { confirmFinding, pressAndListen, stateControls, stateFindings, unsafeSource } from "./heard-press.ts";
import { speechLedger } from "./speech-rules.ts";
import { waitForQuietDom } from "./speech-scan.ts";
import { writeViolations } from "./violations.ts";
import type { Page } from "playwright";
import type { PageFinding } from "./discover.ts";
import type { PressResult, PressTarget } from "./heard-press.ts";
import type { TabStep } from "./heard-tab.ts";
import type { Box, CursorItem, Finding, Reader, ReadingMap, ReviewNote, Run } from "./types.ts";

// Where a reader's item is on the page: the element it was on, numbered in window.__readElements.
interface ItemPlace {
  index: number | null;
  pinned?: boolean;
  rtl?: boolean;
  box: Box | null;
}

// One item the reader read, with where it is when the reader gives positions.
export type ReadItem = ItemPlace & { text: string; phrase: string };

// Something visible that the reader never announced.
interface SilentItem {
  kind: string;
  index: number;
  label: string;
  hidden: boolean;
  named?: boolean;
}

// Finds the element VoiceOver is on, with a position that does not change when the page scrolls.
function locateItem({ left, top, right, bottom }: Box): ItemPlace {
  const element = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
  let [x, y] = [window.scrollX, window.scrollY];
  let pinned = false;
  for (let parent: Element | null = element; parent && parent !== document.body && parent !== document.documentElement; parent = parent.parentElement) {
    if (parent !== element) {
      x += parent.scrollLeft;
      y += parent.scrollTop;
    }
    if (["fixed", "sticky"].includes(getComputedStyle(parent).position) && parent.scrollHeight <= parent.clientHeight + 1) pinned = true;
  }
  window.__readElements ??= [];
  return {
    index: element ? window.__readElements.push(element as HTMLElement) - 1 : null, pinned, rtl: Boolean(element) && getComputedStyle(element!).direction === "rtl",
    box: { left: left + x, top: top + y, right: right + x, bottom: bottom + y },
  };
}

// The app whose window is read, when it is not the browser: an Electron app (src/electron.ts).
const frontApps = new WeakMap<Page, RegExp>();

// VoiceOver follows the app in front. Text from any other app is private and never belongs in a report.
function inBrowser(item: CursorItem, page: Page) {
  if (item.app && !(frontApps.get(page) ?? /chrom|webkit|playwright|safari/i).test(item.app)) throw new Error("Another app came to the front, so the read-through stopped and nothing it read was saved. Keep the window being read in front while VoiceOver speaks.");
  return item;
}

// Everything a sighted person sees in the part that was read, but that VoiceOver never announced.
// `heard` holds the spoken text of each item with the number of its element.
export function silentItems({ heard, whole, positions = true }: { heard: { index: number | null; text: string }[]; whole: boolean; positions?: boolean }) {
  // A reader without positions never located an element, so the list may not exist yet.
  window.__readElements ??= [];
  const squashText = (value?: string | null) => (value ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const clean = (value?: string | null) => (value ?? "").replace(/\s+/g, " ").trim();
  const controls = "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=combobox],[role=textbox],[role=slider]";
  window.axe.teardown();
  window.axe.setup(document);
  const { text, dom } = window.axe.commons;
  const known = (element: HTMLElement) => window.axe.utils.getNodeFromTree(element);
  const exposed = (element: HTMLElement) => Boolean(known(element)) && dom.isVisibleToScreenReaders(element);
  const read = heard.map(({ index, text: said }) => ({ element: window.__readElements[index ?? -1], said: squashText(said), raw: said }))
    .filter((item): item is { element: HTMLElement; said: string; raw: string } => Boolean(item.element?.isConnected));
  const spoken = heard.map(({ text: said }) => squashText(said)).join("|");
  const ordered = read.map(({ element }) => element).sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  const result: SilentItem[] = [];
  // A read-through that stopped early covers the page from the top to the item it stopped at. The end is the
  // last item in the order it was read, not the item furthest down the code: a sticky header or a sidebar that
  // sits late in the code can be read early, and would otherwise make the whole page count as read. The block the
  // reader stopped inside was only read in part, so it does not count either.
  const last = read.at(-1)?.element;
  const covered = (element: HTMLElement) => {
    if (whole) return true;
    if (ordered.length < 2 || !last) return false;
    return Boolean(ordered[0].compareDocumentPosition(element) & (Node.DOCUMENT_POSITION_FOLLOWING | Node.DOCUMENT_POSITION_CONTAINED_BY)
      && (last === element || (last.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING && !element.contains(last))));
  };
  const seen = (element: HTMLElement) => {
    const box = element.getBoundingClientRect();
    if (box.width < 4 || box.height < 4 || !element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    for (let item: HTMLElement | null = element; item && item !== document.body; item = item.parentElement) {
      const style = getComputedStyle(item);
      const area = item.getBoundingClientRect();
      if (/^rect\(0/.test(style.clip) || /^inset\((?:50|100)%/.test(style.clipPath)) return false;
      if (item !== element && /hidden|clip/.test(style.overflow) && (box.right <= area.left || box.left >= area.right || box.bottom <= area.top || box.top >= area.bottom)) return false;
    }
    return box.right + scrollX > 0 && box.bottom + scrollY > 0;
  };
  // VoiceOver gives no position for some form fields. Match those by role and by their place in the order.
  const spokenRole: Record<string, RegExp> = { textbox: /edit text|text field|search/i, searchbox: /search|edit text|text field/i, checkbox: /tick ?box|check ?box/i, radio: /radio/i, combobox: /pop-?up|combo|edit text/i,
    listbox: /pop-?up|list ?box/i, button: /button/i, link: /link/i, switch: /switch/i, slider: /slider/i, spinbutton: /stepper|edit text/i };
  const placed = new Map<HTMLElement, { element: HTMLElement; said: string; raw: string }>();
  const onControl = (element: HTMLElement | null | undefined) => element?.isConnected && Boolean(element.closest<HTMLElement>(controls));
  for (let at = 0; at < heard.length; at++) {
    if (onControl(window.__readElements[heard[at].index ?? -1])) continue;
    const near = (step: number) => {
      for (let index = at + step; heard[index]; index += step) if (window.__readElements[heard[index].index ?? -1]?.isConnected) return window.__readElements[heard[index].index ?? -1];
      return null;
    };
    const [before, after] = [near(-1), near(1)];
    const match = [...document.querySelectorAll<HTMLElement>(controls)].find((element) => !placed.has(element) && exposed(element)
      && !read.some(({ element: item }) => item === element || element.contains(item))
      && spokenRole[window.axe.commons.aria.getRole(element) ?? ""]?.test(heard[at].text)
      && (!before || before.contains(element) || before.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)
      && (!after || after.contains(element) || after.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING));
    if (match) placed.set(match, { element: match, said: squashText(heard[at].text), raw: heard[at].text });
  }
  const visits = (element: HTMLElement) => placed.has(element) ? [placed.get(element)!] : read.filter(({ element: item }) => item === element || element.contains(item));
  const add = (kind: string, element: HTMLElement, label: string, more = {}) => {
    window.__readElements.push(element);
    result.push({ kind, index: window.__readElements.length - 1, label: clean(label).slice(0, 60), hidden: !exposed(element), ...more });
  };

  const silent: HTMLElement[] = [];
  for (const element of document.querySelectorAll<HTMLElement>(controls)) {
    if (!seen(element) || !covered(element) || element.parentElement?.closest(controls) || element.closest<HTMLElement>("[inert]")) continue;
    const name = known(element) ? clean(text.accessibleText(element)) : "";
    const label = name || clean(element.innerText) || element.title || element.getAttribute("placeholder") || "unnamed";
    const reached = visits(element);
    if (reached.length) {
      const words = reached.map(({ raw }) => raw).join(" ").replace(/\b(?:button|link|image|unlabelled|edit|text|blank|tick|box|unticked|ticked|menu|pop-?up|collapsed|expanded|group|to get missing image descriptions, open the context menu)\b/gi, "");
      if (!name && !squashText(words) && element.localName !== "select") add("unnamed", element, reached[0].raw);
    } else if (!exposed(element) || !(squashText(name).length > 2 && spoken.includes(squashText(name)))) {
      silent.push(element);
      add("control", element, label);
    }
  }

  for (const element of document.querySelectorAll<HTMLElement>("body *")) {
    if (element.closest<HTMLElement>("script,style,noscript,template,select,option,svg,[contenteditable],textarea") || silent.some((item) => item.contains(element))) continue;
    if (!seen(element) || !covered(element)) continue;
    // Links split a sentence into parts that are spoken one by one.
    const parts = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => squashText((node as Text).data)).filter(Boolean);
    const missed = parts.some((part) => {
      if (part.length > 2) return !spoken.includes(part);
      // A short word inside a longer sentence is not a badge.
      if (squashText(element.innerText) !== part) return false;
      // A badge such as "3" must be spoken with the item it belongs to, not just somewhere on the page.
      const near = (element.closest<HTMLElement>(controls) ?? element.parentElement)!;
      // The badge counts as spoken when its control was read with it, such as "Inbox 3 button". A reader
      // without positions cannot show more, and with positions the item's place can land on a neighbor.
      if (spoken.includes(squashText(near.innerText))) return false;
      if (!positions) return true;
      return !read.some(({ element: item, raw }) => (item === element || near.contains(item) || item.contains(element))
        && (raw.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).some((word: string) => word === part || (part.length > 1 && word.includes(part))));
    });
    if (missed) add("text", element, element.innerText);
  }

  for (const element of document.querySelectorAll<HTMLElement>("img,svg,[role=img],canvas")) {
    const box = element.getBoundingClientRect();
    if (element.parentElement?.closest<HTMLElement>("svg,[role=img]") || box.width < 16 || box.height < 16 || !seen(element) || !covered(element) || silent.some((item) => item.contains(element))) continue;
    const name = known(element) ? clean(text.accessibleText(element)) : "";
    const owner = element.closest<HTMLElement>(controls);
    // The control around an icon already says what the icon means.
    // The page already says that this small picture is decorative.
    if (!name && (box.width < 40 || box.height < 40) && (element.getAttribute("alt") === "" || element.closest<HTMLElement>("[aria-hidden=true],[role=presentation],[role=none]"))) continue;
    if (visits(element).length || (name && spoken.includes(squashText(name))) || (owner && known(owner) && squashText(text.accessibleText(owner)))) continue;
    add("image", element, name || element.getAttribute("src")?.split(/[?#]/)[0].split("/").pop() || "unnamed graphic", { named: Boolean(name) });
  }
  window.axe.teardown();
  return result;
}

// Puts VoiceOver on a known button at the top, and returns the offset between the screen and the page.
export async function startReading(page: Page, reader: Reader) {
  await page.evaluate(() => {
    const start = document.createElement("button");
    start.id = "audit-reading-start";
    start.textContent = "Reading check starts";
    document.body.prepend(start);
  });
  await page.bringToFront();
  await reader.clearSpokenPhraseLog();
  const started = async () => /reading check starts/i.test((await reader.cursorItem!()).text);
  for (let attempt = 0; attempt < 3 && !await started(); attempt++) {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.locator("#audit-reading-start").focus();
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && !await started()) await delay(80);
  }
  const current = inBrowser(await reader.cursorItem!(), page);
  if (!/reading check starts/i.test(current.text) || !current.box) throw new Error("VoiceOver did not reach the start of the page. Keep the browser window in front and leave the keyboard alone.");
  // The known position of this button gives the offset between the screen and the page.
  const origin = await page.locator("#audit-reading-start").evaluate((element) => {
    const { left, top } = element.getBoundingClientRect();
    return { left, top };
  });
  return { current, offset: { x: current.box.left - origin.left, y: current.box.top - origin.top } };
}

// Finds the element a reader without positions was reading, from the words it said, so its reading order
// can be compared with the layout too. Only text that one element alone holds is placed: an ambiguous match
// stays unplaced, because a wrong place would report a jump that is not there. Runs in the page.
export function placeByText(texts: string[]): ((ItemPlace & { index: number }) | null)[] {
  const squash = (value?: string | null) => (value ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  // Words NVDA adds around content: roles, states, list sizes, and landmark names.
  const said = /\b(?:heading\s+level\s+\d|heading|level\s+\d|clickable|visited|link|button|edit|check\s*box|radio\s+button|toggle\s+button|menu\s+button|list\s+with\s+\d+\s+items?|out\s+of\s+list|list|graphic|image|banner\s+landmark|main\s+landmark|navigation\s+landmark|complementary\s+landmark|content\s*info\s+landmark|landmark|region|not\s+checked|checked|expanded|collapsed|selected|unavailable|required|blank|table|row\s+\d+|column\s+\d+|\d+\s+of\s+\d+)\b/gi;
  const visible = (element: HTMLElement) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && element.getBoundingClientRect().width > 0;
  const own = (element: Element) => squash(element.matches("img,[role=img]") ? element.getAttribute("alt") ?? element.getAttribute("aria-label") : (element as HTMLElement).innerText);
  const elements = [...document.body.querySelectorAll<HTMLElement>("*")].filter((element) => !element.closest<HTMLElement>("script,style,noscript,template") && visible(element));
  const byText = new Map<string, HTMLElement[]>();
  for (const element of elements) {
    const key = own(element);
    if (key.length < 4) continue;
    if ([...element.children].some((child) => own(child) === key)) continue;
    byText.set(key, [...(byText.get(key) ?? []), element]);
  }
  window.__readElements ??= [];
  return texts.map((text: string) => {
    const key = squash(text.replace(said, " "));
    const found = byText.get(key);
    if (!found || found.length !== 1) return null;
    const element = found[0];
    const { left, top, right, bottom } = element.getBoundingClientRect();
    let [x, y] = [window.scrollX, window.scrollY];
    let pinned = false;
    for (let parent: HTMLElement | null = element; parent && parent !== document.body && parent !== document.documentElement; parent = parent.parentElement) {
      if (parent !== element) {
        x += parent.scrollLeft;
        y += parent.scrollTop;
      }
      if (["fixed", "sticky"].includes(getComputedStyle(parent).position) && parent.scrollHeight <= parent.clientHeight + 1) pinned = true;
    }
    return { index: window.__readElements.push(element) - 1, pinned, rtl: getComputedStyle(element).direction === "rtl", box: { left: left + x, top: top + y, right: right + x, bottom: bottom + y } };
  });
}

// Reads a page with a reader that gives no positions, such as NVDA through Guidepup. A visible
// button at the end marks the end of the page, because NVDA says nothing more at the bottom.
async function readPageByText(page: Page, reader: Reader, { limit }: { limit: number }) {
  await page.evaluate(() => {
    for (const [id, text, where] of [["audit-reading-start", "Reading check starts", "prepend"], ["audit-reading-before", "Reading check", "prepend"], ["audit-reading-end", "Reading check ends", "append"]] as const) {
      const marker = document.createElement("button");
      marker.id = id;
      marker.textContent = text;
      document.body[where](marker);
    }
  });
  await page.bringToFront();
  // Guidepup records only the speech of its own commands. From the button before it, its Tab lands on the
  // start marker, NVDA announces it, and the browse cursor follows focus there.
  const heard = async (pattern: RegExp) => (await reader.spokenPhraseLog()).some((phrase: string) => pattern.test(phrase));
  let started = false;
  const sample: string[] = [];
  for (let attempt = 0; attempt < 3 && !started; attempt++) {
    await page.locator("#audit-reading-before").focus();
    await delay(300);
    await reader.clearSpokenPhraseLog();
    await reader.press(page, "Tab", true);
    const wait = Date.now() + 2500;
    while (Date.now() < wait && !(started = await heard(/reading check starts/i))) await delay(100);
    started &&= await page.evaluate(() => document.activeElement?.id === "audit-reading-start");
    sample.push(...maximalPhrases(await reader.spokenPhraseLog()));
  }
  if (!started) throw new Error(`The screen reader did not reach the start of the page. Keep the browser window in front and leave the keyboard alone. It said: ${JSON.stringify(sample.slice(0, 8).map((phrase) => phrase.slice(0, 80)))}.`);
  const items: ReadItem[] = [];
  let end = "limit";
  let quiet = 0;
  while (items.length < limit) {
    await reader.clearSpokenPhraseLog();
    await reader.cursorNext!(page);
    let said: string[] = [];
    const wait = Date.now() + 2000;
    while (!said.length && Date.now() < wait) {
      said = maximalPhrases(await reader.spokenPhraseLog());
      if (!said.length) await delay(100);
    }
    if (!said.length) {
      if (++quiet >= 3) {
        end = "silent";
        break;
      }
      continue;
    }
    quiet = 0;
    const text = said.join(" ");
    if (/reading check ends/i.test(text)) {
      end = "end-of-page";
      break;
    }
    items.push({ text, phrase: "", box: null, index: null });
  }
  await page.evaluate(() => document.querySelectorAll<HTMLElement>("#audit-reading-before, #audit-reading-start, #audit-reading-end").forEach((marker) => marker.remove()));
  const places: (ItemPlace | null)[] = await page.evaluate(placeByText, items.map(({ text }) => text)).catch(() => []);
  places.forEach((place, index: number) => { if (place) Object.assign(items[index], place); });
  return { items, end, placed: places.filter(Boolean).length };
}

export async function readPage(page: Page, reader: Reader, { limit = 200 } = {}): Promise<{ items: ReadItem[]; end: string; placed?: number }> {
  if (reader.positions === false) return readPageByText(page, reader, { limit });
  const start = await startReading(page, reader);
  const { offset } = start;
  let { current } = start;
  const items: ReadItem[] = [];
  const key = ({ text, box }: CursorItem) => `${text}|${box && Object.values(box)}`;
  let end = "limit";
  while (items.length < limit) {
    await reader.cursorNext!();
    let next = inBrowser(await reader.cursorItem!(), page);
    const deadline = Date.now() + 1800;
    while (key(next) === key(current) && Date.now() < deadline) {
      await delay(50);
      next = inBrowser(await reader.cursorItem!(), page);
    }
    if (key(next) === key(current)) {
      // The cursor also stops moving when the reader cannot get past an element, such as a nested layout table.
      // With much visible text still below the last item read, that is not the end of the page, and what lies
      // below was never offered to the reader, so it is not reported as passed over.
      const lastIndex = items.findLast(({ index }) => index !== null)?.index ?? null;
      const rest = lastIndex === null ? 0 : await page.evaluate((index) => {
        const element = window.__readElements?.[index];
        if (!element?.isConnected) return 0;
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let length = 0;
        for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
          if (element.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING && !element.contains(node) && node.parentElement?.checkVisibility()) length += node.data.trim().length;
        }
        return length;
      }, lastIndex).catch(() => 0);
      end = rest > 200 ? "stuck" : "end-of-page";
      break;
    }
    current = next;
    const box = next.box && { left: next.box.left - offset.x, right: next.box.right - offset.x, top: next.box.top - offset.y, bottom: next.box.bottom - offset.y };
    const size = page.viewportSize();
    if (box && (box.bottom < 0 || box.top > (size?.height ?? Infinity)) && !/\S/.test(next.text)) continue;
    items.push({ text: next.text, phrase: next.phrase, ...(box ? await page.evaluate(locateItem, box) : { box: null, index: null }) });
  }
  await page.evaluate(() => document.querySelector<HTMLElement>("#audit-reading-start")?.remove());
  return { items, end };
}

export async function readingFindings(page: Page, items: ReadItem[], end: string, { readerName = "VoiceOver", positions = true } = {}) {
  await page.evaluate(axe.source);
  const describe = (indexes: (number | null)[]) => page.evaluate((list) => {
    window.axe.teardown();
    window.axe.setup(document);
    const elements = list.map((index) => window.__readElements?.[index ?? -1]).filter((element): element is HTMLElement => Boolean(element?.isConnected));
    const result = { targets: elements.map((element) => window.axe.utils.getSelector(element)), html: (elements[0]?.cloneNode(false) as Element | undefined)?.outerHTML.slice(0, 1200) ?? "" };
    window.axe.teardown();
    return result;
  }, indexes);
  const jumps = findJumps(items);
  const findings: PageFinding[] = [];
  // Neighboring jumps belong to one layout, such as a row shown in reverse.
  for (let index = 0; index < jumps.length; index++) {
    const run = [jumps[index]];
    while (jumps[index + 1]?.previous === run.at(-1)!.item) run.push(jumps[++index]);
    const read = [run[0].previous, ...run.map(({ item }) => item)];
    findings.push({
      // One swapped pair is a best practice issue. A longer reversed run can change the meaning.
      rule: "sr-reading-jump", result: run.length > 1 ? "needs-review" : "advisory", count: run.length, frame: page.mainFrame(), ...await describe(read.map((item) => item.index).filter((value) => value !== null)),
      summary: `${readerName} read ${read.slice(0, 6).map(({ text }) => `"${text.slice(0, 50)}"`).join(", then ")}. Each item is shown ${run[0].above ? "above" : "before"} the one read just before it.`,
    });
  }
  type SilentInput = Parameters<typeof silentItems>[0];
  const silent: SilentItem[] = await page.evaluate(([source, input]: [string, SilentInput]) => (new Function(`return (${source})`)() as typeof silentItems)(input),
    [silentItems.toString(), { heard: items.map(({ text, phrase, index }) => ({ index, text: `${text} ${phrase}`.replace(/You are currently on[\s\S]*$/i, "") })), whole: end === "end-of-page", positions }] as [string, SilentInput]);
  const names = (list: SilentItem[]) => list.slice(0, 6).map(({ label }) => `"${label}"`).join(", ");
  const add = async (rule: string, list: SilentItem[], summary: string, options: Partial<PageFinding> = {}) => findings.push({
    rule, summary, count: list.length, frame: page.mainFrame(), ...await describe(list.slice(0, 10).map(({ index }) => index)), ...options,
  });
  const ofKind = (kind: string) => silent.filter((item) => item.kind === kind);
  // Each control is a separate task for someone, so each gets its own entry and picture.
  for (const item of ofKind("control").slice(0, 20)) {
    await add("sr-control-not-read", [item], `"${item.label}" is visible, but ${readerName} never announced it${item.hidden ? ", and the page hides it from screen readers" : ""}.`, item.hidden ? { result: "fail" } : {});
  }
  for (const item of ofKind("unnamed").slice(0, 20)) await add("sr-read-without-name", [item], `${readerName} said only "${item.label}".`);
  const texts = ofKind("text");
  if (texts.length) await add("sr-text-not-read", texts, `${readerName} passed ${texts.length} visible text${texts.length === 1 ? "" : "s"}: ${names(texts)}.`);
  for (const [named, reason] of [[true, "although they have alternative text"], [false, "because they have no alternative text. Check that they are decorative"]]) {
    const images = ofKind("image").filter((item) => item.named === named);
    if (images.length) await add("sr-image-not-read", images, `${readerName} passed ${images.length} visible image${images.length === 1 ? "" : "s"}, ${reason}: ${names(images)}.`);
  }
  return { findings, jumps };
}

export const readerLabel = (platform = process.platform) => (platform === "win32" ? "NVDA" : "VoiceOver");

// Lets VoiceOver on macOS or NVDA on Windows read one page, then press Tab through it and press its
// toggles while listening. The caller saves the result.
// tabStops: the most Tab stops to listen to (0 skips the Tab pass). presses: the scan's findings that a
// press can confirm, each { rule, pressedTarget, messageText, label, ref }. stateLimit: the most toggles,
// disclosures, check boxes, and tabs to press and listen to (0 skips them).
export interface ReadThroughOptions {
  url: URL;
  target: string;
  source: string;
  limit?: number;
  session?: string;
  restricted?: boolean;
  ready?: string;
  role?: string;
  keepCookies?: boolean;
  denyPermissions?: boolean;
  tabStops?: number;
  presses?: { rule: string; pressedTarget: string; messageText?: string | null; label?: string; ref?: unknown }[];
  stateLimit?: number;
  // "once" listens at the first of a repeated control's copies only (A11Y_LISTEN_REPEATS); "each" at every stop.
  repeats?: "each" | "once";
  // Called with a short line as each part of the pass starts, so a long run shows where it is.
  progress?: ((line: string) => void) | null;
  // A video of the reader's window (A11Y_VIDEO) and the numbered reading map (A11Y_SCREENSHOTS). Both on by default.
  video?: VideoSettings | null;
  screenshots?: boolean;
  // Read an Electron app's window in place of a browser tab.
  electron?: ElectronSetting | null;
}

// The full page with each item the reader read framed and numbered in the order it was read. A red frame is a
// jump back up the page. Items with no place (no box from VoiceOver, or words NVDA said that match nothing on the
// page) are listed in the report as not placed.
export async function saveReadingMap(page: Page, run: Run, source: string, items: { box: Box | null; jump?: boolean }[], { reader, placedBy }: { reader: string; placedBy: ReadingMap["placedBy"] }) {
  if (run.evidenceMode === "restricted") return null;
  const image = await takeOverview(page);
  const points = items.map((item, index) => ({ number: index + 1, box: item.box, jump: Boolean(item.jump) }));
  drawReadingMap(image, points);
  const folder = join(dirname(source), `${basename(source, ".json")}-screenshots`);
  await mkdir(folder, { recursive: true });
  const file = join(folder, "reading-order-map.png");
  await writeFile(file, encodePng(image));
  const near = relative(dirname(source), file).split(sep).join("/");
  const placed = points.filter((point) => point.box).length;
  run.readingMap = { image: near, width: image.width, height: image.height, total: items.length, placed, reader, placedBy };
  (run.screenshots ??= []).push({ kind: "reading", label: `The order ${reader} read the page: ${placed} of ${items.length} items numbered on the page`, file: near, width: image.width, height: image.height });
  return run.readingMap;
}

export async function readThrough({ url, target, source, limit = 200, session, restricted = false, ready, role = "signed out", keepCookies = false, denyPermissions = false,
  tabStops = 0, presses = [], stateLimit = 0, repeats = "each", progress = null, video = videoSettings(), screenshots = screenshotSetting(), electron = null }: ReadThroughOptions) {
  const reader = await createReader(process.platform, "applescript");
  const label = readerLabel();
  const browser = electron ? await electronBrowser(electron) : await chromium.launch({ headless: false, args: denyPermissions ? [] : mediaArguments("chromium") });
  const run: Run & { checkpoints: unknown[]; review: ReviewNote[] } = {
    ...runRecord(`${label} read-through`, target, browser, electron ? "electron" : "chromium", restricted, role), review: [], screenReader: reader.name, driver: reader.driver, heard: [], readerSetup: await readerSetup(reader.name),
  };
  let clip: VideoRecorder | null = null;
  try {
    await reader.start();
    const context = await browser.newContext({ locale: "en-US", storageState: session });
    if (!denyPermissions) await grantPermissions(context, url.href);
    // While controls are pressed, every request that could change data is blocked, as in the page scan.
    let armed = false;
    let blocked = 0;
    await context.route("**/*", (route) => {
      const request = route.request();
      if (armed && (!["GET", "HEAD", "OPTIONS"].includes(request.method()) || request.isNavigationRequest())) {
        blocked++;
        return request.isNavigationRequest() ? route.fulfill({ status: 204 }) : route.abort();
      }
      return route.fallback();
    });
    const page = await context.newPage();
    if (electron) {
      frontApps.set(page, frontAppPattern(electron));
      listenToApp(reader, frontAppPattern(electron));
    }
    // The reader's window is recorded too, with no titles drawn on it, so the reader never hears them.
    if (!restricted) clip = await startClip(page, video, { file: source.replace(/\.json$/i, "-reader-video.webm"), realReader: true, log: (message: string) => run.errors.push(message) });
    context.on("page", (popup) => { if (popup !== page) popup.close().catch(() => {}); });
    let firstVisit = true;
    const open = async () => {
      armed = false;
      const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 30000 });
      if (response && response.status() >= 400) throw new Error(`The target returned HTTP ${response.status()}.`);
      const notice = keepCookies ? null : firstVisit ? await passCookieNotice(page) : await acceptCookies(page, { limit: 0 });
      if (notice && firstVisit) run.review.push(bannerNote(notice));
      firstVisit = false;
      if (ready) await page.locator(ready).first().waitFor({ state: "visible", timeout: 15000 });
      await page.waitForLoadState("load", { timeout: 15000 }).catch(() => {});
      await waitForQuietDom(page);
    };
    await open();
    progress?.(`reading the page, up to ${limit} items`);
    clip?.phase(`${label} reads the page from the top`);
    const { items, end, placed = null } = await readPage(page, reader, { limit });
    // Decided on the page that was read, because the reader's items point at its elements.
    const { findings, jumps } = await readingFindings(page, items, end, { readerName: label, positions: reader.positions !== false });
    // The Tab pass and the presses each start from a freshly opened page.
    let tab: { steps: TabStep[]; end: string } | null = null;
    if (tabStops > 0) {
      await open();
      progress?.(`listening at up to ${tabStops} Tab stops`);
      clip?.phase(`${label} listens at each Tab stop`);
      tab = await tabWalk(page, reader, { limit: tabStops, repeats, progress: progress && ((line) => progress(line)) });
    }
    let pressed: PressResult[] = [];
    if (presses.length || stateLimit > 0) {
      await open();
      await page.evaluate(axe.source);
      const toggles: PressTarget[] = stateLimit > 0 ? await page.evaluate(stateControls, { limit: stateLimit, unsafeSource: neverPress(unsafeSource) }).catch(() => []) : [];
      const wanted = new Set(presses.map(({ pressedTarget }) => pressedTarget));
      const targets: PressTarget[] = [
        ...presses.map((item) => ({ selector: item.pressedTarget, label: item.label ?? `"${item.pressedTarget}"`, message: item.messageText ?? null, rule: item.rule, ref: item.ref })),
        ...toggles.filter(({ selector }) => !wanted.has(selector)),
      ];
      if (targets.length) progress?.(`pressing ${targets.length} ${targets.length === 1 ? "control" : "controls"} and listening`);
      clip?.phase(`${label} listens after each press`);
      pressed = await pressAndListen(page, reader, targets, { open: async () => { await open(); armed = true; } });
      armed = false;
    }
    // Stop speaking before screenshots scroll the page.
    await reader.stop();
    await clip?.stop();
    if (tab || pressed.length) await open();
    const jumped = new Set(jumps.map(({ item }) => item));
    // Every word the reader said for each item, as it said it: the report shows the whole statement.
    const spokenItems = items.filter(({ text }) => text);
    run.heard = spokenItems.map((item, index) => ({ text: item.text, jump: jumped.has(item), number: index + 1, placed: Boolean(item.box), ...(item.box && !restricted ? { box: { left: Math.round(item.box.left), top: Math.round(item.box.top), right: Math.round(item.box.right), bottom: Math.round(item.box.bottom) } } : {}) }));
    if (screenshots && spokenItems.length) {
      progress?.("saving the reading order map");
      await saveReadingMap(page, run, source, spokenItems.map((item) => ({ box: item.box, jump: jumped.has(item) })), { reader: label, placedBy: reader.positions === false ? "words" : "reader-boxes" })
        .catch((error: unknown) => run.review.push({ id: "screenshot-failed", help: `The reading order map could not be saved: ${messageOf(error)}`, count: 1 }));
    }
    // A control the reader announced at a Tab stop was announced, even if the read-through passed it.
    const squash = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    const tabSpeech = (tab?.steps ?? []).map(({ speech }) => squash(speech ?? "")).join("|");
    const heardAtTab = (finding: PageFinding) => {
      const name = finding.rule === "sr-control-not-read" && /^"(.+?)" is visible/.exec(String(finding.summary ?? ""))?.[1];
      return Boolean(name && squash(name).length > 2 && tabSpeech.includes(squash(name)));
    };
    const cleared = findings.filter(heardAtTab).length;
    if (cleared) run.review.push({ id: "heard-at-tab-stop", help: `${cleared} ${cleared === 1 ? "control that the read-through passed was" : "controls that the read-through passed were"} announced at a Tab stop, so ${cleared === 1 ? "it is" : "they are"} not reported.`, count: cleared });
    for (const finding of findings.filter((item) => !heardAtTab(item))) await recordSpeech(page, run, source, { ...finding, foundBy: finding.foundBy ?? label });
    const listed = async (finding: Finding): Promise<PageFinding> => ({ ...finding, count: 1, frame: page.mainFrame(),
      html: await page.locator(String(finding.targets[0])).first().evaluate((element) => (element.cloneNode(false) as Element).outerHTML.slice(0, 1200), undefined, { timeout: 1000 }).catch(() => "") });
    if (tab) {
      run.tabHeard = tab.steps.map(({ target: where, role: kind, name, speech, retried, repeatOf }) => ({ target: where, role: kind, name: name ?? "", speech, ...(retried ? { retried } : {}), ...(repeatOf ? { repeatOf } : {}) }));
      for (const finding of tabFindings(tab.steps, { reader: label })) await recordSpeech(page, run, source, { ...await listed(finding), foundBy: `${label} at a Tab stop` });
    }
    if (pressed.length) {
      run.pressHeard = pressed.map((item) => ({ target: item.selector, label: item.label, ...(item.rule ? { rule: item.rule, ref: item.ref, verdict: confirmFinding(item.rule, item) } : {}), outcome: item.outcome, speech: item.speech ?? "" }));
      for (const finding of stateFindings(pressed.filter(({ rule }) => !rule), { reader: label })) await recordSpeech(page, run, source, { ...await listed(finding), foundBy: `${label} after a press` });
      if (blocked) run.review.push({ id: "requests-blocked", help: `${blocked} requests that could change data were blocked while ${label} pressed controls.`, count: blocked });
    }
    const stopped = ({ limit: `the ${limit}-item limit, so the rest of the page is untested`, silent: "a point where it stopped speaking, so the rest of the page may be untested", "end-of-page": "the end of the page", stuck: "a place it could not move past, so the rest of the page is untested" } as Record<string, string>)[end];
    const order = reader.positions === false
      ? `${label} gives no positions, so ${placed ?? 0} of ${items.length} items were matched to the page by their words, and those were compared with the layout: ${jumps.length} backward jumps.`
      : `It found ${jumps.length} backward jumps.`;
    const tabEnds: Record<string, string> = { "end-of-page": "every stop on the page", "left-page": "until focus left the page", limit: `the ${tabStops}-stop limit` };
    const copies = tab ? tab.steps.filter((step) => step.repeatOf).length : 0;
    const tabLine = tab ? ` Then ${label} listened at ${tab.steps.length - copies} Tab stops (${tabEnds[tab.end]}).` : "";
    // Said wherever stops were skipped, because those copies were assumed to sound like the first one.
    if (copies) run.review.push({ id: "listened-once-per-repeat", help: `Listening once per repeat is on (A11Y_LISTEN_REPEATS=once): ${copies} Tab ${copies === 1 ? "stop was a copy" : "stops were copies"} of a control already heard, such as the same button on each row, and ${label} was not listened to there. Turn it off to listen at every stop.`, count: copies });
    const copyLine = copies ? ` ${copies} more Tab ${copies === 1 ? "stop was a copy" : "stops were copies"} of a control already heard and ${copies === 1 ? "was" : "were"} not listened to (A11Y_LISTEN_REPEATS=once).` : "";
    const pressLine = pressed.length ? ` It pressed ${pressed.filter(({ outcome }) => outcome === "pressed").length} controls and listened to what followed.` : "";
    run.coverage = `${label} read ${items.length} items and stopped at ${stopped}. ${order}${tabLine}${copyLine}${pressLine} A person must decide whether the spoken order keeps the meaning.`;
    run.checkpoints = speechLedger(run.checks);
    run.result = items.length > 1 ? "scan-complete" : "blocked";
    if (items.length <= 1) run.errors.push(`${label} read no content.`);
  } catch (error) {
    run.result = "blocked";
    run.errors.push(messageOf(error).replaceAll(url.href, target));
  } finally {
    await reader.stop().catch((error) => run.errors.push(error.message));
    await clip?.stop().catch(() => {});
    await finishClip(clip, run, source, video, { kind: "reader", label: `${label} reads the page, listens at Tab stops and after presses` }).catch((error: unknown) => run.errors.push(`Video: ${messageOf(error)}`));
    await browser.close();
  }
  run.finishedAt = new Date().toISOString();
  return run;
}

async function main() {
  const { values } = parseArgs({ options: {
    url: { type: "string" }, report: { type: "string", default: "results/reading-order.json" }, items: { type: "string", default: "200" },
    "tab-stops": { type: "string", default: "60" }, "press-toggles": { type: "string", default: "0" },
    "landing-ready": { type: "string" }, "storage-state": { type: "string" }, role: { type: "string" }, "sign-in": { type: "boolean" },
    "private-evidence": { type: "boolean" }, "masked-evidence": { type: "boolean" }, "keep-cookies": { type: "boolean" }, "deny-permissions": { type: "boolean" },
    "listen-repeats": { type: "string" }, electron: { type: "string" },
  } });
  // An Electron app is read from its first window: the window's own address stands in for the page.
  const electron = electronSetting(values.electron);
  if (electron && (values.url || values["sign-in"] || values["storage-state"])) throw new Error("--electron reads the app's own first window signed out, so it takes no --url, --sign-in, or --storage-state.");
  if (electron) values.url = (await electronStart(electron)).url;
  if (!values.url && process.env.BASE_URL) values.url = process.env.BASE_URL;
  if (!values.url) throw new Error("Pass --url, or set BASE_URL, or --electron with the app's folder.");
  const repeats = repeatMode(values["listen-repeats"] ?? process.env.A11Y_LISTEN_REPEATS);
  if (!["darwin", "win32"].includes(process.platform)) throw new Error("The read-through needs VoiceOver on macOS or NVDA on Windows.");
  const limit = Number(values.items);
  if (!Number.isInteger(limit) || limit < 1 || limit > 2000) throw new Error("--items must be 1–2000.");
  const [tabStops, stateLimit] = [Number(values["tab-stops"]), Number(values["press-toggles"])];
  if (!Number.isInteger(tabStops) || tabStops < 0 || tabStops > 300) throw new Error("--tab-stops must be 0–300.");
  if (!Number.isInteger(stateLimit) || stateLimit < 0 || stateLimit > 50) throw new Error("--press-toggles must be 0–50.");
  const url = electron ? new URL(values.url) : targetUrl(values.url);
  if (values["sign-in"] && values["storage-state"]) throw new Error("Use --sign-in or --storage-state, not both.");
  if (values["sign-in"]) values["storage-state"] = await sessionForRole(values.role ?? "", { url: url.href });
  const session = values["storage-state"];
  if (session && (!values["landing-ready"] || !values.role)) throw new Error("--storage-state and --sign-in need --role and a --landing-ready selector that exists only when signed in.");
  const source = resolve(values.report);
  const restricted = evidenceMode(values, Boolean(session)) === "private";
  const run = await readThrough({
    url, target: url.origin + url.pathname, source, limit, session, restricted, ready: values["landing-ready"], role: values.role,
    keepCookies: values["keep-cookies"], denyPermissions: values["deny-permissions"], tabStops, stateLimit, repeats,
    progress: (line) => console.log(`${readerLabel()}: ${line}`), electron,
  });
  const saved = redactEvidence(run, restricted);
  await writeJson(source, saved);
  const prefix = source.replace(/\.json$/i, "");
  const entries = [{ run: saved, source }];
  const workbook = await writeViolations(`${prefix}-violations.xlsx`, entries);
  await writeHtmlReport(`${prefix}.html`, entries, `${readerLabel()} reading order`, { workbook });
  await writeResults(`${prefix}.results.json`, entries, { kind: "reading-order", title: `${readerLabel()} reading order`, role: values.role ?? null, files: { report: basename(`${prefix}.html`), workbook: basename(workbook) } });
  console.log(`${saved.result}. ${saved.errors.join(" ") || saved.coverage}`);
  console.log(`${dirname(source)}/${prefix.split("/").at(-1)}.html`);
  process.exitCode = saved.result === "blocked" ? 2 : 0;
}

if (import.meta.main) main().catch((error) => { console.error(error.message); process.exitCode = 2; });
