#!/usr/bin/env node
// A live audit session that an AI agent drives one step at a time: the browser and the screen reader stay
// open between steps, and the agent decides what to focus, press, read and scan next. It runs in its own child
// process, started by the MCP server (agent-tools.ts) or by npm run agent (agent.ts), and takes its commands
// over the process channel, so nothing it prints can reach the MCP messages.
//
// The agent decides where to go; the scripted checks decide what is wrong. Every step's speech is checked by
// the same rules as the Tab pass and the press pass (heard-checks.ts), and the agent's own notes are saved as
// advisory or needs-review, never as failures. Controls named like Delete, Submit, Send, Sign in or Pay are never
// pressed, requests that could change data are blocked, and pages on other sites are not opened.
import "./env.ts";
import axe from "axe-core";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createAuditSession } from "./audit.ts";
import { captureStep } from "./capture.ts";
import { bannerNote, grantPermissions, passCookieNotice } from "./consent.ts";
import { recordSpeech, runRecord, scanPage } from "./discover.ts";
import { evidenceMode, redactEvidence, screenshotMasks, screenshotStyle } from "./evidence.ts";
import { messageOf, writeJson } from "./files.ts";
import { heardFindings, pressFinding } from "./heard-checks.ts";
import { stateOf } from "./heard-press.ts";
import { focusedFacts, listen } from "./heard-tab.ts";
import { unsafeName } from "./interact.ts";
import { readPage, readingFindings } from "./reading-order.ts";
import { writeHtmlReport } from "./reporting.ts";
import { writeResults } from "./results.ts";
import { contextForAgent, loadAppContext, neverPress, skippedPage } from "./app-context.ts";
import { isUnsafeLink, pageAddress } from "./crawl.ts";
import { agentKeys, readerKinds } from "./agent-tools.ts";
import type { ReaderKind } from "./agent-tools.ts";
import { readerSetup } from "./screen-readers.ts";
import { sessionForRole } from "./sign-in.ts";
import { speechRules } from "./speech-rules.ts";
import { waitForQuietDom, watchStatusMessages } from "./speech-scan.ts";
import { writeViolations } from "./violations.ts";
import type { Browser, BrowserContext, Page } from "playwright";
import type { FocusedFacts } from "./heard-tab.ts";
import type { PageFinding } from "./discover.ts";
import type { Check, Finding, NavStep, Reader, Run } from "./types.ts";

const activating = new Set(["Enter", "Space"]);
// The auditor's never-press words, with those the app context adds.
const avoid = () => neverPress(unsafeName);

export interface StartOptions {
  url: string;
  reader: ReaderKind;
  folder: string;
  role?: string | null;
  ready?: string | null;
  maskedEvidence?: boolean;
  maxSteps?: number;
}

// A control as the agent sees it: a short ref to use in later commands, and what the browser exposes.
export interface Control {
  ref: string;
  role: string;
  name: string;
  states: string[];
  visible: boolean;
  safe: boolean;
  why?: string;
  inDialog: boolean;
}

interface RawControl extends Omit<Control, "ref"> {
  selector: string;
}

// The page's controls, in document order. Runs in the page, with axe-core loaded.
export function pageControls({ unsafeSource, limit }: { unsafeSource: string; limit: number }): RawControl[] {
  const risky = new RegExp(unsafeSource, "i");
  const query = "a[href],button,input:not([type=hidden]),select,textarea,summary,[tabindex]:not([tabindex='-1']),[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=radio],[role=combobox],[role=textbox],[role=slider],[role=spinbutton],[role=treeitem],[onclick],[contenteditable=true]";
  window.axe.setup(document);
  try {
    const found: RawControl[] = [];
    const seen = new Set<Element>();
    for (const element of document.querySelectorAll<HTMLElement>(query)) {
      if (found.length >= limit) break;
      if (seen.has(element) || element.closest("[aria-hidden=true],[inert]") || element.id?.startsWith("audit-")) continue;
      seen.add(element);
      const visible = element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && element.getBoundingClientRect().width > 1;
      const role = window.axe.commons.aria.getRole(element) ?? element.localName;
      const name = window.axe.commons.text.accessibleText(element).replace(/\s+/g, " ").trim().slice(0, 120);
      const attribute = (key: string) => element.getAttribute(key);
      const input = element as HTMLInputElement;
      const states = [
        ...(attribute("aria-expanded") ? [attribute("aria-expanded") === "true" ? "expanded" : "collapsed"] : []),
        ...(attribute("aria-pressed") ? [attribute("aria-pressed") === "true" ? "pressed" : "not pressed"] : []),
        ...(attribute("aria-selected") === "true" ? ["selected"] : []),
        ...((input.type === "checkbox" || input.type === "radio") ? [input.checked ? "checked" : "not checked"] : attribute("aria-checked") ? [attribute("aria-checked") === "true" ? "checked" : "not checked"] : []),
        ...(element.matches(":disabled,[aria-disabled=true]") ? ["disabled"] : []),
        ...(attribute("aria-invalid") === "true" ? ["invalid"] : []),
        ...(attribute("aria-haspopup") && attribute("aria-haspopup") !== "false" ? ["has popup"] : []),
      ];
      let why = "";
      if (risky.test(name) || risky.test(element.innerText ?? "")) why = "its name sounds like it could change or send data";
      else if (element.matches("[type=submit],[type=reset],[type=image]") || (element.localName === "button" && !attribute("type") && element.closest("form"))) why = "it submits a form";
      else if (element.matches("a[download],[type=file]")) why = "it downloads or uploads a file";
      else if (element.localName === "a" && (element as HTMLAnchorElement).href && new URL((element as HTMLAnchorElement).href, location.href).origin !== location.origin) why = "it leads to another site";
      found.push({
        selector: window.axe.utils.getSelector(element), role, name, states, visible, safe: !why, ...(why ? { why } : {}),
        inDialog: Boolean(element.closest("dialog[open],[role=dialog],[role=alertdialog]")),
      });
    }
    return found;
  } finally {
    window.axe.teardown();
  }
}

// The page's links, in document order, with the part of the page each is in. Runs in the page.
export function pageLinks(limit: number) {
  const found: { href: string; text: string; region: string; download: boolean; visible: boolean }[] = [];
  for (const link of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    if (found.length >= limit) break;
    if (link.closest("[aria-hidden=true],[inert]")) continue;
    const region = link.closest("main,[role=main]") ? "main" : link.closest("nav,[role=navigation]") ? "navigation" : link.closest("header,[role=banner]") ? "header" : link.closest("footer,[role=contentinfo]") ? "footer" : "page";
    const text = (link.innerText || link.getAttribute("aria-label") || link.title || "").replace(/\s+/g, " ").trim().slice(0, 80);
    found.push({ href: link.href, text, region, download: link.hasAttribute("download"), visible: link.checkVisibility() });
  }
  return found;
}

// Why the agent may not type into a field, or "" when it may: only plain text and search fields, never a password,
// a sign-in field or personal details such as a name, email, phone number, address, card or code. Runs in the page.
export function typingRefusal(selector: string) {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) return "The field is no longer on the page.";
  const input = element as HTMLInputElement;
  const type = (input.getAttribute("type") || "text").toLowerCase();
  const role = element.getAttribute("role") ?? "";
  const field = (element.localName === "input" && ["text", "search", ""].includes(type)) || element.localName === "textarea"
    || element.isContentEditable || ["textbox", "searchbox", "combobox"].includes(role);
  if (!field) return "Only text and search fields are typed into.";
  if (element.matches(":disabled,[readonly],[aria-readonly=true],[aria-disabled=true]")) return "The field is disabled or read-only.";
  const labels = [...(input.labels ?? [])].map((label) => label.innerText).join(" ");
  const words = [element.getAttribute("name"), element.id, element.getAttribute("placeholder"), element.getAttribute("aria-label"), element.getAttribute("autocomplete"), labels].join(" ");
  if (/pass|e-?mail|phone|mobile|tel\b|user|login|log-?in|sign|account|name|address|street|city|zip|post(al)?code|card|cvv|cvc|iban|ssn|birth|otp|one-time|verification|code\b|captcha|coupon|promo|amount|price/i.test(words)) {
    return "The field looks like it takes a password, a sign-in, personal details or a code, so nothing is typed.";
  }
  return "";
}

// What the reader said at one step, with the scripted verdicts on it.
export interface StepResult {
  step: number;
  key: string;
  speech: string;
  focused: { ref: string | null; role: string | null; name: string | null; states: string[] } | null;
  checks: { rule: string; result: string; summary: string }[];
  page: { url: string; title: string; dialog: string | null };
  note?: string;
}

const statesOf = (facts: FocusedFacts | null) => Object.entries(facts?.states ?? {}).flatMap(([key, value]) => {
  if (value === undefined || value === false) return key === "checked" && value === false ? ["not checked"] : [];
  return [value === "mixed" ? `${key} mixed` : key];
});

export class AgentSession {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private reader: Reader | null = null;
  private close: (() => Promise<void>) | null = null;
  private run!: Run & { agent: true };
  private refs = new Map<string, string>();
  private bySelector = new Map<string, string>();
  private origin = "";
  private startUrl = "";
  private opening = false;
  private ready: string | null = null;
  private appContext: ReturnType<typeof loadAppContext> = null;
  private label = "browser-only";
  private steps = 0;
  private maxSteps = 300;
  private blocked = 0;
  private shots = 0;
  private signedIn = false;
  private testSite = false;
  folder = "";
  source = "";
  ended = false;

  get readerName() {
    return this.reader?.name ?? "browser-only";
  }

  async start({ url, reader: kind, folder, role = null, ready = null, maskedEvidence = false, maxSteps = 300 }: StartOptions) {
    if (!readerKinds.includes(kind)) throw new Error(`reader must be ${readerKinds.join(", ")}.`);
    if (kind === "voiceover" && process.platform !== "darwin") throw new Error("VoiceOver needs macOS. Use virtual or browser-only here.");
    if (kind === "nvda" && process.platform !== "win32") throw new Error("NVDA needs Windows. Use virtual or browser-only here.");
    let address = new URL(url);
    const context = loadAppContext();
    if (skippedPage(address.href, context)) throw new Error(`The app context says to skip ${address.pathname}, so the session does not open it.`);
    this.origin = address.origin;
    this.folder = resolve(folder);
    this.source = join(this.folder, "agent-session.json");
    this.maxSteps = maxSteps;
    await mkdir(this.folder, { recursive: true });
    const storageState = role ? await sessionForRole(role, { url: address.href, log: () => {} }) : undefined;
    this.signedIn = Boolean(storageState);
    // In a signed-in session, pressing controls can change real data, so the site must be named as a test site.
    this.testSite = !this.signedIn || process.env.A11Y_TEST_SITE === address.host;
    const restricted = evidenceMode({ "masked-evidence": maskedEvidence }, this.signedIn) === "private";
    const session = createAuditSession({ browserOnly: kind === "browser-only", readerKind: kind === "virtual" ? "virtual" : "native" });
    const opened = await session.open();
    this.close = () => session.close();
    this.browser = opened.browser;
    this.reader = opened.reader;
    this.label = kind === "voiceover" ? "VoiceOver" : kind === "nvda" ? "NVDA" : kind === "virtual" ? "The virtual screen reader" : "browser-only";
    this.run = {
      ...runRecord("Agent session", address.origin + address.pathname, this.browser, this.browser.browserType().name(), restricted, role ?? "signed out"),
      agent: true, screenReader: this.readerName, driver: this.reader?.driver ?? null, captureKind: this.reader?.captureKind ?? null,
      readerSetup: this.reader && kind !== "virtual" ? await readerSetup(this.reader.name).catch(() => null) : null,
    };
    this.context = await this.browser.newContext({ locale: "en-US", storageState });
    // A start page that moves to another site (www.washington.edu/accesscomputing/AU to
    // projects.accesscomputing.uw.edu) is followed when no sign-in is involved, as the automatic mode does.
    if (!storageState) {
      const moved = await this.context.request.get(address.href, { timeout: 20_000, maxRedirects: 10 }).then((response) => new URL(response.url())).catch(() => null);
      if (moved && moved.origin !== address.origin && ["http:", "https:"].includes(moved.protocol) && !skippedPage(moved.href, context)) {
        this.run.review!.push({ id: "start-page-moved", help: `The start page moved to ${moved.origin}, so the session tests that site.`, count: 1 });
        address = moved;
        this.origin = moved.origin;
        this.run.target = moved.origin + moved.pathname;
      }
    }
    await grantPermissions(this.context, address.href);
    // Every request that could change data is blocked, and so is any page on another site.
    await this.context.route("**/*", (route) => {
      const request = route.request();
      let main = false;
      try { main = request.frame() === this.page?.mainFrame(); } catch {}
      const other = request.isNavigationRequest() && main && (new URL(request.url()).origin !== this.origin || Boolean(skippedPage(request.url(), context)));
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method()) || other) {
        this.blocked++;
        return request.isNavigationRequest() ? route.fulfill({ status: 204 }) : route.abort();
      }
      return route.fallback();
    });
    // A popup a press opens is closed; the session's own tab, opened in open(), is not.
    this.context.on("page", (popup) => { if (!this.opening && popup !== this.page) popup.close().catch(() => {}); });
    this.startUrl = address.href;
    this.ready = ready;
    this.appContext = context;
    await this.open(address.href);
    const controls = await this.controls({ limit: 1000 });
    return {
      reader: this.readerName,
      site: this.run.evidenceMode === "restricted" ? null : this.origin,
      page: await this.where(),
      appContext: contextForAgent(address.href, context),
      controls: controls.total,
      signedIn: this.signedIn,
      evidence: this.run.evidenceMode,
      limits: `At most ${this.maxSteps} steps. Controls marked safe: false are never pressed. Requests that change data, pages on other sites and pages the app context skips are blocked.${this.signedIn && !this.testSite ? " This is a signed-in session on a site not named in A11Y_TEST_SITE, so nothing is pressed; Tab, arrows, reading and scans still work." : ""}`,
    };
  }

  // Opens an address in the session's tab, or a new tab when the old one closed or crashed. A slow page gets one
  // more try with longer to load, the way the automatic mode does.
  private async open(href: string) {
    if (!this.page || this.page.isClosed()) {
      this.opening = true;
      try {
        this.page = await this.context!.newPage();
      } finally {
        this.opening = false;
      }
      await watchStatusMessages(this.page);
    }
    const page = this.page;
    let response = null;
    try {
      response = await page.goto(href, { waitUntil: "domcontentloaded", timeout: 30_000 });
    } catch (error) {
      if (!/timeout/i.test(messageOf(error))) throw error;
      response = await page.goto(href, { waitUntil: "domcontentloaded", timeout: 45_000 });
    }
    if (response && response.status() >= 400) throw new Error(`The page returned HTTP ${response.status()}.`);
    const notice = await passCookieNotice(page);
    if (notice && !this.run.review!.some((item) => item.id === bannerNote(notice).id)) this.run.review!.push(bannerNote(notice));
    if (this.ready) await page.locator(this.ready).first().waitFor({ state: "visible", timeout: 15_000 });
    await page.waitForLoadState("load", { timeout: 15_000 }).catch(() => {});
    await waitForQuietDom(page);
    await this.reader?.focusPage?.(page);
    await page.bringToFront();
  }

  // Back to the start page as it first loaded: after a press that moved to another page, left a menu or dialog
  // that would not close, or a tab that crashed. A path on the same site may be given instead.
  async reset({ path }: { path?: string } = {}) {
    if (!this.context || this.ended) throw new Error("No session is open. Start one with start_session.");
    const target = path ? new URL(path, this.startUrl) : new URL(this.startUrl);
    if (target.origin !== this.origin) throw new Error("reset_page only opens pages on the session's own site.");
    if (skippedPage(target.href, this.appContext)) throw new Error(`The app context says to skip ${target.pathname}.`);
    this.count();
    if (this.page && !this.page.isClosed()) await this.page.keyboard.press("Escape").catch(() => {});
    await this.open(target.href);
    this.run.navigation.push({ number: this.run.navigation.length + 1, key: "Open the page again", startedAt: new Date().toISOString(), result: "observed", heard: [] });
    return { page: await this.where(), controls: (await this.controls({ limit: 1 })).total };
  }

  // Links to other pages on the same site that are safe to open: no sign-out, delete or download, nothing the app
  // context skips. Each gets a ref such as l3 for the explorer to choose from.
  async links({ limit = 150 }: { limit?: number } = {}) {
    const page = this.need();
    const raw = await page.evaluate(pageLinks, 2000).catch(() => []);
    const seen = new Set<string>();
    const here = pageAddress(page.url(), this.origin);
    const links: { ref: string; url: string; text: string; region: string }[] = [];
    for (const link of raw) {
      const address = pageAddress(link.href, this.origin);
      if (!address || address === here || seen.has(address) || link.download) continue;
      if (isUnsafeLink(address, link.text) || skippedPage(address, this.appContext) || /\.(?:pdf|zip|gz|dmg|exe|msi|docx?|xlsx?|pptx?|csv|png|jpe?g|gif|svg|webp|mp[34]|mov|webm|xml|json|rss|txt|ics)$/i.test(new URL(address).pathname)) continue;
      seen.add(address);
      const url = new URL(address);
      links.push({ ref: `l${links.length + 1}`, url: url.pathname + url.search, text: this.run.evidenceMode === "restricted" ? "" : link.text, region: link.visible ? link.region : `${link.region}, hidden` });
      if (links.length >= Math.min(limit, 500)) break;
    }
    return { total: links.length, links };
  }

  // Types a few words into a text or search field and listens: suggestions, a live count, an error. Nothing is
  // sent: Enter in a text field is refused, and requests that could change data are blocked anyway.
  async type({ ref, text }: { ref: string; text: string }) {
    const page = this.need();
    const selector = this.selector(ref);
    if (!this.testSite) return { refused: true, ref, reason: "This is a signed-in session on a site not named in A11Y_TEST_SITE, so nothing is typed." };
    const words = String(text ?? "").trim();
    if (!/^[\p{L}\p{N} .,'?!-]{1,60}$/u.test(words)) return { refused: true, ref, reason: "Type 1 to 60 letters, digits, spaces or simple punctuation." };
    const why = await page.evaluate(typingRefusal, selector).catch((error) => messageOf(error));
    if (why) return { refused: true, ref, reason: why };
    const focused = await this.focus({ ref });
    const facts = await this.facts();
    const control = page.locator(selector).first();
    if (!await control.evaluate((element) => element === document.activeElement || element.contains(document.activeElement)).catch(() => false)) {
      return { ...focused, refused: true, reason: "Focus did not reach the field, so nothing was typed." };
    }
    this.count();
    await this.reader?.clearSpokenPhraseLog();
    await page.keyboard.type(words, { delay: 40 });
    await waitForQuietDom(page, { quiet: 500, limit: 4000 }).catch(() => {});
    const speech = await this.hear(4000);
    return { focused, typed: await this.record(`Type "${words}"`, speech, facts, []) };
  }

  // Saves the evidence so far, so a page that crashes or runs out of time later still has its findings.
  async checkpoint() {
    this.need();
    const saved = redactEvidence({ ...this.run, finishedAt: new Date().toISOString(), result: this.run.checks.some((check) => check.result === "fail") ? "fail" : "scan-complete" }, this.run.evidenceMode === "restricted");
    await writeJson(this.source, saved);
    return { evidence: this.source, steps: this.run.navigation.length, checks: this.run.checks.length };
  }

  private need() {
    if (!this.page || this.ended) throw new Error("No session is open. Start one with start_session.");
    if (this.page.isClosed()) throw new Error("The page closed or crashed. Open it again with reset_page.");
    return this.page;
  }

  private count() {
    if (++this.steps > this.maxSteps) throw new Error(`This session reached its limit of ${this.maxSteps} steps. End it with end_session to save the results.`);
  }

  private async where() {
    const page = this.need();
    const dialog = await page.evaluate(() => {
      const open = document.querySelector<HTMLElement>("dialog[open],[role=dialog]:not([hidden]),[role=alertdialog]:not([hidden])");
      return open ? (open.getAttribute("aria-label") || open.querySelector("h1,h2,h3")?.textContent || "a dialog").trim().slice(0, 80) : null;
    }).catch(() => null);
    const address = new URL(page.url());
    return { url: this.run.evidenceMode === "restricted" ? "A page on the site" : address.pathname + address.search, title: this.run.evidenceMode === "restricted" ? "" : await page.title().catch(() => ""), dialog };
  }

  private refFor(selector: string) {
    let ref = this.bySelector.get(selector);
    if (!ref) {
      ref = `c${this.bySelector.size + 1}`;
      this.bySelector.set(selector, ref);
      this.refs.set(ref, selector);
    }
    return ref;
  }

  private selector(ref: string) {
    const selector = this.refs.get(ref);
    if (!selector) throw new Error(`No control ${ref}. Call list_controls for the current refs.`);
    return selector;
  }

  async controls({ filter = "", limit = 60, offset = 0, visibleOnly = true }: { filter?: string; limit?: number; offset?: number; visibleOnly?: boolean } = {}) {
    const page = this.need();
    if (!await page.evaluate(() => Boolean(window.axe?.commons)).catch(() => false)) await page.evaluate(axe.source);
    const raw = await page.evaluate(pageControls, { unsafeSource: avoid(), limit: 1500 });
    const words = filter.toLowerCase();
    const all: Control[] = raw.filter((item) => (!visibleOnly || item.visible) && (!words || `${item.role} ${item.name}`.toLowerCase().includes(words)))
      .map(({ selector, ...item }) => ({ ref: this.refFor(selector), ...item, ...(this.run.evidenceMode === "restricted" ? { name: item.name ? "A control" : "" } : {}) }));
    return { total: all.length, offset, controls: all.slice(offset, offset + limit), ...(offset + limit < all.length ? { nextOffset: offset + limit } : {}) };
  }

  // Saves the step in the run, with a screenshot of the focused element, and checks what was heard.
  private async record(key: string, speech: string, facts: FocusedFacts | null, findings: Finding[], note?: string): Promise<StepResult> {
    const page = this.need();
    const ref = facts?.target && !facts.frame ? this.refFor(facts.target) : null;
    const element = facts && !facts.frame ? `${facts.role ?? "element"}${facts.name ? ` "${facts.name.slice(0, 60)}"` : ""}` : null;
    const entry: NavStep = { number: this.run.navigation.length + 1, key, startedAt: new Date().toISOString(), result: findings.length ? "observed" : "pass", durationMs: 0,
      heard: speech ? [speech] : [], element, after: element, target: facts?.target ?? null, context: facts ? { url: page.url(), focused: true, role: facts.role ?? undefined, accessibleName: facts.name ?? undefined } : null };
    const locator = facts?.target && !facts.frame ? page.locator(facts.target).first() : null;
    await captureStep(page, entry, { locator, run: this.run, report: this.source }).catch(() => {});
    this.run.navigation.push(entry);
    const checks: StepResult["checks"] = [];
    for (const finding of findings) {
      const html = locator ? await locator.evaluate((node) => (node.cloneNode(false) as Element).outerHTML.slice(0, 1200), undefined, { timeout: 1000 }).catch(() => "") : "";
      const full: PageFinding = { ...finding, count: 1, frame: page.mainFrame(), html, foundBy: finding.foundBy ?? `${this.label} at an agent step` };
      await recordSpeech(page, this.run, this.source, full);
      const saved = this.run.checks.at(-1)!;
      saved.journeyStep = entry.number;
      checks.push({ rule: finding.rule, result: saved.result, summary: finding.summary });
    }
    return { step: entry.number, key, speech, focused: facts && !facts.frame ? { ref, role: facts.role ?? null, name: facts.name ?? null, states: statesOf(facts) } : null, checks, page: await this.where(), ...(note ? { note } : {}) };
  }

  private async hear(ms = 4000) {
    return this.reader ? listen(this.reader, { ms }) : "";
  }

  private async facts() {
    const page = this.need();
    if (!await page.evaluate(() => Boolean(window.axe?.commons)).catch(() => false)) await page.evaluate(axe.source);
    return page.evaluate(focusedFacts).catch(() => null);
  }

  // Why a press on the focused element is refused, or null when it is safe.
  private async refusal(selector: string | null, name = "") {
    if (!this.testSite) return "This is a signed-in session on a site not named in A11Y_TEST_SITE, so nothing is pressed.";
    if (new RegExp(avoid(), "i").test(name)) return "It is not pressed because its name sounds like it could change or send data.";
    const page = this.need();
    if (!selector) return null;
    const verdict = await page.evaluate(pageControls, { unsafeSource: avoid(), limit: 1500 }).then((list) => list.find((item) => item.selector === selector)).catch(() => undefined);
    return verdict && !verdict.safe ? `It is not pressed because ${verdict.why}.` : null;
  }

  async key({ key }: { key: string }) {
    const page = this.need();
    if (!(agentKeys as readonly string[]).includes(key)) throw new Error(`Press one of ${agentKeys.join(", ")}.`);
    this.count();
    if (activating.has(key)) {
      const current = await this.facts();
      const field = key === "Enter" && await page.evaluate(() => {
        const element = document.activeElement as HTMLInputElement | null;
        if (!element) return false;
        const search = element.type === "search" || element.getAttribute("role") === "searchbox" || /search/i.test(`${element.name} ${element.id} ${element.getAttribute("aria-label") ?? ""} ${element.placeholder ?? ""}`);
        const text = (element.localName === "input" && !["checkbox", "radio", "button", "submit", "reset", "image", "file", "range", "color"].includes(element.type)) || element.localName === "textarea" || element.isContentEditable;
        return text && !search;
      }).catch(() => false);
      const why = field ? "Enter in a text field would send the form, so it is not pressed." : await this.refusal(current?.target ?? null, current?.name ?? "");
      if (why) return { refused: true, key, reason: why, focused: current ? { ref: current.target ? this.refFor(current.target) : null, role: current.role ?? null, name: current.name ?? null } : null };
    }
    const before = activating.has(key) ? await this.facts() : null;
    const beforeStates = before?.target ? await page.locator(before.target).first().evaluate(stateOf).catch(() => null) : null;
    await this.reader?.clearSpokenPhraseLog();
    if (this.reader) await this.reader.press(page, key, true);
    else await page.keyboard.press(key === "Space" ? " " : key);
    const facts = await this.facts();
    const speech = await this.hear(activating.has(key) ? 5000 : 4000);
    const findings: Finding[] = [];
    if (this.reader && (key === "Tab" || key === "Shift+Tab") && facts && !facts.frame) {
      if (!speech) findings.push({ rule: "sr-tab-silent", targets: [facts.target], summary: `Focus moved to ${facts.name ? `"${facts.name.slice(0, 60)}"` : `a ${facts.role}`}, but ${this.label} said nothing.`, heard: [] });
      else for (const finding of heardFindings({ ...facts, role: facts.role ?? null, speech }, { reader: this.label })) findings.push({ ...finding, targets: [facts.target], heard: [speech] });
    }
    if (this.reader && before?.target && beforeStates && (speech || facts)) {
      const after = await page.locator(before.target).first().evaluate(stateOf).catch(() => null);
      const finding = after && speech ? pressFinding({ speech, role: before.role ?? null, before: beforeStates, after, label: before.name ? `"${before.name.slice(0, 60)}"` : `the ${before.role}` }, { reader: this.label }) : null;
      if (finding) findings.push({ ...finding, targets: [before.target], heard: [speech] });
    }
    if (activating.has(key)) await waitForQuietDom(page, { quiet: 400, limit: 4000 }).catch(() => {});
    return this.record(key, speech, facts, findings);
  }

  // Moves focus to a control the way a user would reach it: with Tab from just before it, so the reader
  // speaks there in focus mode.
  async focus({ ref }: { ref: string }) {
    const page = this.need();
    const selector = this.selector(ref);
    this.count();
    const control = page.locator(selector).first();
    if (!await control.count().catch(() => 0)) throw new Error(`Control ${ref} is no longer on the page. Call list_controls again.`);
    // An earlier Tab can leave the keyboard in the browser's own toolbar, where the next key would go.
    await page.bringToFront();
    await control.evaluate((element) => {
      const marker = document.createElement("button");
      marker.id = "audit-agent-start";
      marker.textContent = "Agent step";
      marker.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647";
      element.before(marker);
    }).catch(() => {});
    await page.locator("#audit-agent-start").focus({ timeout: 2000 }).catch(() => {});
    await delay(400);
    await this.reader?.clearSpokenPhraseLog();
    if (this.reader) await this.reader.press(page, "Tab", true);
    else await page.keyboard.press("Tab");
    let facts = await this.facts();
    let speech = await this.hear();
    await page.evaluate(() => document.getElementById("audit-agent-start")?.remove()).catch(() => {});
    let note: string | undefined;
    if (facts?.target !== selector && !await control.evaluate((element) => element === document.activeElement || element.contains(document.activeElement)).catch(() => false)) {
      // Tab could not reach it: it is not in the Tab order. Focus it directly so the step can go on.
      await control.focus({ timeout: 2000 }).catch(() => {});
      facts = await this.facts();
      speech = await this.hear(3000);
      note = "Tab from just before this control did not reach it, so it was focused directly. A keyboard user may not reach it.";
    }
    const findings: Finding[] = [];
    if (this.reader && facts && !facts.frame && !note) {
      if (!speech) findings.push({ rule: "sr-tab-silent", targets: [facts.target], summary: `Focus moved to ${facts.name ? `"${facts.name.slice(0, 60)}"` : `a ${facts.role}`}, but ${this.label} said nothing.`, heard: [] });
      else for (const finding of heardFindings({ ...facts, role: facts.role ?? null, speech }, { reader: this.label })) findings.push({ ...finding, targets: [facts.target], heard: [speech] });
    }
    return this.record(`Focus ${ref}`, speech, facts, findings, note);
  }

  // Focuses a control and presses it with the key its role takes, then listens to what follows.
  async activate({ ref }: { ref: string }) {
    this.need();
    const selector = this.selector(ref);
    const why = await this.refusal(selector);
    if (why) return { refused: true, ref, reason: why };
    const focused = await this.focus({ ref });
    const facts = await this.facts();
    if (facts?.target !== selector) return { ...focused, refused: true, reason: "Focus did not reach the control, so it was not pressed." };
    const role = facts.role ?? "";
    const key = ["checkbox", "switch", "radio", "menuitemcheckbox", "menuitemradio"].includes(role) || facts.type === "checkbox" ? "Space" : "Enter";
    const pressed = await this.key({ key });
    return { focused, pressed };
  }

  async hearNow({ ms = 3000 }: { ms?: number } = {}) {
    this.need();
    const speech = await this.hear(Math.min(Math.max(ms, 500), 15_000));
    return { speech, page: await this.where() };
  }

  // Reads the page from the top with the reader's reading cursor and checks the order against the layout.
  async read({ items = 120 }: { items?: number } = {}) {
    const page = this.need();
    if (!this.reader) throw new Error("A read-through needs a screen reader. Start the session with voiceover, nvda or virtual.");
    if (!this.reader.cursorNext) throw new Error(`${this.label} cannot move a reading cursor here.`);
    this.count();
    const { items: heard, end } = await readPage(page, this.reader, { limit: Math.min(Math.max(items, 5), 500) });
    const { findings, jumps } = await readingFindings(page, heard, end, { readerName: this.label, positions: this.reader.positions !== false });
    const jumped = new Set(jumps.map(({ item }) => item));
    this.run.heard = [...this.run.heard ?? [], ...heard.filter(({ text }) => text).map((item) => ({ text: item.text.slice(0, 200), jump: jumped.has(item) }))];
    for (const finding of findings) await recordSpeech(page, this.run, this.source, { ...finding, foundBy: finding.foundBy ?? this.label });
    const entry: NavStep = { number: this.run.navigation.length + 1, key: "Read the page", startedAt: new Date().toISOString(), result: "observed", heard: heard.slice(0, 40).map(({ text }) => text) };
    this.run.navigation.push(entry);
    return {
      step: entry.number, items: heard.length, end, backwardJumps: jumps.length,
      heard: heard.slice(0, 80).map(({ text }, index) => `${index + 1}. ${text}${jumped.has(heard[index]) ? " (jumped back up the screen)" : ""}`),
      checks: findings.map((finding) => ({ rule: finding.rule, result: finding.result ?? speechRules[finding.rule]?.result ?? "needs-review", summary: finding.summary })),
    };
  }

  // The scripted page scan on the page as it is now (after menus or dialogs the agent opened): axe-core and the speech rules.
  async scan() {
    const page = this.need();
    this.count();
    const before = this.run.checks.length;
    const coverage = this.run.coverage;
    await scanPage(page, this.run, this.source);
    const state = (await this.where()).dialog ? `with ${(await this.where()).dialog} open` : undefined;
    const added = this.run.checks.slice(before);
    for (const check of added) if (state) check.state ??= state;
    this.run.coverage = coverage ? `${coverage} ${this.run.coverage}` : this.run.coverage;
    const count = (result: string) => added.filter((check) => check.result === result).length;
    return {
      fail: count("fail"), needsReview: count("needs-review"), advisory: count("advisory"),
      findings: added.slice(0, 30).map((check) => ({ rule: check.id, result: check.result, element: check.element ?? null, summary: String(check.summary ?? "").slice(0, 240) })),
      ...(added.length > 30 ? { more: added.length - 30 } : {}),
    };
  }

  async screenshot({ ref }: { ref?: string } = {}) {
    const page = this.need();
    if (this.run.evidenceMode === "restricted") return { file: null, note: "Screenshots are off for private evidence." };
    const file = join(this.folder, `agent-shot-${++this.shots}.png`);
    const options = { timeout: 5000, mask: screenshotMasks(page), maskColor: "#9aa5ab", style: screenshotStyle };
    const image = ref ? await page.locator(this.selector(ref)).first().screenshot(options) : await page.screenshot(options);
    await writeFile(file, image);
    this.run.navigation.push({ number: this.run.navigation.length + 1, key: `Screenshot${ref ? ` of ${ref}` : ""}`, startedAt: new Date().toISOString(), result: "observed", screenshot: `agent-shot-${this.shots}.png` });
    return { file, base64: image.toString("base64") };
  }

  // The agent's own finding. It is saved as advisory or needs-review, never as a failure: only scripted checks fail.
  async note({ ref, summary, result = "needs-review", rule, heard }: { ref?: string; summary: string; result?: "needs-review" | "advisory"; rule?: string; heard?: string }) {
    const page = this.need();
    const selector = ref ? this.selector(ref) : null;
    const known = rule && speechRules[rule] ? speechRules[rule] : null;
    const id = known ? rule! : "agent-note";
    const locator = selector ? page.locator(selector).first() : null;
    const entry: NavStep = { number: this.run.navigation.length + 1, key: "Agent note", startedAt: new Date().toISOString(), result: "observed", heard: heard ? [heard] : [] };
    await captureStep(page, entry, { locator, run: this.run, report: this.source }).catch(() => {});
    this.run.navigation.push(entry);
    const check: Check = {
      id, step: entry.number, key: "Agent note", result: result === "advisory" ? "advisory" : "needs-review", foundBy: "Agent", selector: selector ? JSON.stringify([selector]) : null,
      summary: summary.slice(0, 600), heard: heard ? [heard.slice(0, 400)] : [], checkpoint: known?.checkpoint ?? null,
      issueType: result === "advisory" ? "Best Practice" : "Needs Review",
      rule: { id, help: known?.help ?? "An AI agent's observation during the session. A person decides whether it is a problem.", severity: null },
      ...(known ? { fix: known.fix ?? null, verify: known.verify ?? null } : {}),
    };
    this.run.checks.push(check);
    return { saved: true, rule: id, result: check.result, step: entry.number };
  }

  async end({ summary }: { summary?: string } = {}) {
    if (this.ended) throw new Error("The session has already ended.");
    this.need();
    this.ended = true;
    try {
      await this.reader?.stop();
    } catch (error) {
      this.run.errors.push(messageOf(error));
    }
    if (this.blocked) this.run.review!.push({ id: "requests-blocked", help: `${this.blocked} requests that could change data, or pages on other sites, were blocked during the agent session.`, count: this.blocked });
    if (summary) this.run.review!.push({ id: "agent-summary", help: `The agent's summary: ${summary.slice(0, 1200)}`, count: 1 });
    this.run.coverage = `An AI agent drove ${this.label} for ${this.run.navigation.length} steps. ${this.run.coverage ?? ""} Verdicts come from the scripted checks; the agent's own notes are advisory.`.trim();
    this.run.result = this.run.checks.some((check) => check.result === "fail") ? "fail" : this.run.errors.length && !this.run.navigation.length ? "blocked" : "scan-complete";
    this.run.finishedAt = new Date().toISOString();
    const restricted = this.run.evidenceMode === "restricted";
    const saved = redactEvidence(this.run, restricted);
    await writeJson(this.source, saved);
    const entries = [{ run: saved, source: this.source }];
    const workbook = await writeViolations(join(this.folder, "agent-session-violations.xlsx"), entries);
    const html = join(this.folder, "agent-session.html");
    await writeHtmlReport(html, entries, `Agent session: ${restricted ? this.run.role : new URL(this.origin).host}`, { workbook });
    const { path, results } = await writeResults(join(this.folder, "results.json"), entries, {
      kind: "agent-session", title: "Agent session", site: restricted ? null : this.origin, role: this.run.role,
      notes: (this.run.review ?? []).map(({ help }) => help), files: { report: "agent-session.html", workbook: "agent-session-violations.xlsx" },
    });
    await this.close?.().catch(() => {});
    return { results: path, report: html, evidence: this.source, folder: this.folder, summary: results.summary };
  }

  async shutdown() {
    if (!this.ended && this.page) await this.end().catch(() => {});
    await this.close?.().catch(() => {});
  }
}

// Commands the session takes, by name. Every command answers with a value or an error message.
export type Command = "start" | "controls" | "key" | "focus" | "activate" | "listen" | "read" | "scan" | "screenshot" | "note" | "end" | "links" | "type" | "reset" | "checkpoint";

export async function handle(session: AgentSession, command: Command, args: Record<string, unknown>) {
  switch (command) {
    case "start": return session.start(args as unknown as StartOptions);
    case "controls": return session.controls(args);
    case "key": return session.key(args as { key: string });
    case "focus": return session.focus(args as { ref: string });
    case "activate": return session.activate(args as { ref: string });
    case "listen": return session.hearNow(args);
    case "read": return session.read(args);
    case "scan": return session.scan();
    case "screenshot": return session.screenshot(args);
    case "note": return session.note(args as { summary: string });
    case "end": return session.end(args);
    case "links": return session.links(args);
    case "type": return session.type(args as { ref: string; text: string });
    case "reset": return session.reset(args);
    case "checkpoint": return session.checkpoint();
    default: throw new Error(`Unknown command ${String(command)}.`);
  }
}

// In the child process: one command at a time, in the order they arrive.
if (import.meta.main && process.send) {
  const session = new AgentSession();
  let chain: Promise<unknown> = Promise.resolve();
  process.on("message", (message: { id: number; command: Command; args: Record<string, unknown> }) => {
    chain = chain.then(async () => {
      try {
        const value = await handle(session, message.command, message.args ?? {});
        process.send!({ id: message.id, ok: true, value });
        if (message.command === "end") setTimeout(() => process.exit(0), 200);
      } catch (error) {
        process.send!({ id: message.id, ok: false, error: messageOf(error) });
      }
    });
  });
  const stop = () => { session.shutdown().finally(() => process.exit(0)); };
  process.on("disconnect", stop);
  process.on("SIGTERM", stop);
}
