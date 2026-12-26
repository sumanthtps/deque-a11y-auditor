import "./env.ts";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import axe from "axe-core";
import { chromium, firefox, webkit } from "playwright";
import { z } from "zod";
import { activeFocus, ariaEvidence } from "./focus.ts";
import { captureStep } from "./capture.ts";
import { explore } from "./explorer.ts";
import { checkAriaSnapshot } from "./aria-snapshot.ts";
import { checkPdfs } from "./pdf-check.ts";
import { checkCaptions } from "./media-check.ts";
import { judge, judgmentFindings, judgmentItems } from "./ai-judgment.ts";
import { loadAgreement } from "./coverage-map.ts";
import { resolveAi } from "./ai-models.ts";
import { finishClip, finishVideo, startClip, startVideo, videoSettings } from "./video.ts";
import { screenshotSetting, takeRunShot } from "./run-media.ts";
import { evidenceMode, redactEvidence } from "./evidence.ts";
import { messageOf, readJson, targetUrl, writeJson } from "./files.ts";
import { openPage } from "./navigate.ts";
import { sessionForRole } from "./sign-in.ts";
import { keyboardMarkup, keyboardPass, reflowPass, skipLinkCheck, startAtTop } from "./keyboard.ts";
import { quickNavFindings, quickNavLists } from "./quick-nav.ts";
import { addSuggestedFixes, verifyFixes } from "./fixes.ts";
import { addReasons, applyWaivers, loadWaivers } from "./verdicts.ts";
import { writeHtmlReport } from "./reporting.ts";
import { probeInteractions } from "./interact.ts";
import type { PageWatch } from "./interact.ts";
import { acceptCookies, bannerNote, grantPermissions, mediaArguments, passCookieNotice } from "./consent.ts";
import { checkpointForAxeRule, speechLedger, speechRule, speechRules } from "./speech-rules.ts";
import { scanSpeech, startStatusRecording, waitForQuietDom, watchStatusMessages, advertSelector } from "./speech-scan.ts";
import { writeViolations } from "./violations.ts";
import type { Browser, Frame, FrameLocator, Locator, Page } from "playwright";
import type { Check, Checkpoint, Finding, NavStep, Run, RunEntry } from "./types.ts";
import type { NodeResult, Result as AxeResult } from "axe-core";
import type { AiSetup } from "./ai-models.ts";
import type { VideoRecorder, VideoSettings } from "./video.ts";
import type { Waiver } from "./verdicts.ts";

// A finding from a page check, with the frame it was found in (and the opened state, if any).
export type PageFinding = Finding & { frame: Frame; state?: string };

type DiscoveryState = z.infer<typeof discoveryPlan>[number];

// What a page scan records for a finding: the check's fields, and where to take its screenshot.
type FindingRecord = Check & { key: string; locator: Locator | null };

export interface ScanOptions {
  url: URL;
  target: string;
  source: string;
  browserName: string;
  restricted: boolean;
  role: string;
  session?: string;
  live?: boolean;
  ready?: string;
  tabLimit?: number;
  keepCookies?: boolean;
  denyPermissions?: boolean;
  interact?: boolean;
  submitForms?: boolean;
  // No new control is pressed after this time (Date.now()); see probeInteractions.
  interactUntil?: number | null;
  openStates?: boolean;
  waivers?: Waiver[];
  video?: VideoSettings;
  // Pictures of the run: the page as it loaded and each part a press opened (run-media.ts). On by default.
  screenshots?: boolean;
  explore?: number;
  exploreSeed?: number;
  ariaBaseline?: string | null;
  updateAria?: boolean;
  aiJudgment?: { text: AiSetup; vision: AiSetup | null } | null;
}

// Runs whose findings are compared across pages need a position that does not depend on the rest of the page.
const placed = new WeakSet<Run>();
async function placeOf(locator: Locator | null) {
  if (!locator || !await locator.count().catch(() => 0)) return null;
  return locator.evaluate((element) => {
    const path: string[] = [];
    // Inside a dialog or menu, the position starts at what was opened, because its place on the page varies.
    for (let item: Element = element; item?.parentElement && !window.__opened?.includes(item as HTMLElement); item = item.parentElement) path.unshift(`${item.localName}:${[...item.parentElement.children].indexOf(item)}`);
    return path.join(">");
  }, undefined, { timeout: 1000 }).catch(() => null);
}

// The element in a tester's words, such as: button "Delete", row "Jane Doe", column "Actions". The selector
// stays in the evidence for developers; this is what a person looks for on the page.
export async function elementLabel(locator: Locator | null) {
  if (!locator || !await locator.count().catch(() => 0)) return null;
  return locator.evaluate(describeElement, undefined, { timeout: 1000 }).catch(() => null);
}

// Runs in the page, so it uses nothing from outside itself.
export function describeElement(element: Element) {
  const clean = (text: string | null | undefined, most = 40) => {
    const flat = (text ?? "").replace(/\s+/g, " ").trim();
    return flat.length > most ? `${flat.slice(0, most - 1)}…` : flat;
  };
  const byId = (ids: string | null) => (ids ?? "").split(/\s+/).map((id) => element.ownerDocument.getElementById(id)?.textContent ?? "").join(" ");
  const input = element as HTMLInputElement;
  const tag = element.localName;
  const type = (element.getAttribute("type") ?? "").toLowerCase();
  const implicit: Record<string, string> = {
    a: element.hasAttribute("href") ? "link" : "", button: "button", select: "combo box", textarea: "text field", img: "image", svg: "graphic",
    h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading", dialog: "dialog", nav: "navigation", main: "main",
    form: "form", table: "table", ul: "list", ol: "list", li: "list item", iframe: "frame", video: "video", audio: "audio", html: "page", body: "page",
  };
  const inputRoles: Record<string, string> = { checkbox: "checkbox", radio: "radio button", button: "button", submit: "button", reset: "button", image: "button", range: "slider", search: "search field", file: "file picker" };
  const ariaWords: Record<string, string> = { menuitem: "menu item", menuitemcheckbox: "menu item", menuitemradio: "menu item", textbox: "text field", combobox: "combo box", searchbox: "search field", tabpanel: "tab panel", listbox: "list box", img: "image", alertdialog: "dialog", gridcell: "cell", columnheader: "column header", rowheader: "row header" };
  const given = (element.getAttribute("role") ?? "").split(/\s+/)[0] ?? "";
  const role = (ariaWords[given] ?? given) || (tag === "input" ? inputRoles[type] ?? "text field" : implicit[tag] ?? "");
  if (role === "page") return "the page";
  const label = (tag === "input" || tag === "select" || tag === "textarea") && input.id
    ? element.ownerDocument.querySelector(`label[for="${CSS.escape(input.id)}"]`)?.textContent : element.closest("label")?.textContent;
  // Controls, links, headings and the like are named by their text. A box with no role of its own (a div) has
  // no name, so it is described by the start of what it holds instead.
  const textual = role && !["text field", "combo box", "search field", "list", "table", "form", "navigation", "main", "dialog", "region", "group"].includes(role);
  const name = clean(element.getAttribute("aria-label") || byId(element.getAttribute("aria-labelledby")) || label || element.getAttribute("alt")
    || element.getAttribute("title") || (textual ? element.textContent : "") || element.getAttribute("placeholder"));
  const holds = !name && !textual ? clean((element.querySelector("h1,h2,h3,h4,h5,h6,[role=heading],legend,label")?.textContent) || element.textContent) : "";
  const what = name ? `${role || tag} "${name}"` : holds ? `${role || tag} holding "${holds}"` : `${role || tag} with no name`;
  // Where it is: its table row and column, or else the heading it sits under.
  const where: string[] = [];
  const cell = element.closest("td,th,[role=cell],[role=gridcell]");
  const row = cell?.closest("tr,[role=row]");
  if (cell && row) {
    const cells = [...row.querySelectorAll(":scope > td, :scope > th, :scope > [role=cell], :scope > [role=gridcell], :scope > [role=rowheader]")];
    const header = row.querySelector(":scope > th[scope=row], :scope > [role=rowheader]")
      ?? cells.find((other) => other !== cell && !other.contains(element) && clean(other.textContent));
    if (header && !header.contains(element)) where.push(`row "${clean(header.textContent)}"`);
    const table = row.closest("table,[role=table],[role=grid]");
    const at = cells.indexOf(cell);
    const heads = table ? [...table.querySelectorAll("thead tr:first-child > th, [role=row]:first-child > [role=columnheader]")] : [];
    if (at >= 0 && heads[at] && clean(heads[at].textContent)) where.push(`column "${clean(heads[at].textContent)}"`);
  } else {
    const scope = element.closest("dialog,[role=dialog],[role=alertdialog],section,article,form,main") ?? element.ownerDocument.body;
    const headings = [...scope.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading]")].filter((heading) => heading !== element && !heading.contains(element)
      && (heading.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING));
    const heading = headings.at(-1);
    if (heading && clean(heading.textContent)) where.push(`under "${clean(heading.textContent)}"`);
  }
  return clean([what, ...where].join(", "), 160);
}

// The shared part of the page a finding sits in, such as the site header or a named form. A problem in a
// part that every page shares is fixed once, so the report says which part it is.
async function componentOf(locator: Locator | null) {
  if (!locator || !await locator.count().catch(() => 0)) return null;
  return locator.evaluate((element) => {
    const name = (node: Element) => (node.getAttribute("aria-label") || document.getElementById(node.getAttribute("aria-labelledby") ?? "")?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40);
    const part = element.closest<HTMLElement>("dialog,[role=dialog],[role=alertdialog]");
    if (part) return `the dialog${name(part) ? ` "${name(part)}"` : ""}`;
    const header = element.closest<HTMLElement>("header:not(main header, article header, section header),[role=banner]");
    if (header) return "the site header";
    const footer = element.closest<HTMLElement>("footer:not(main footer, article footer, section footer),[role=contentinfo]");
    if (footer) return "the site footer";
    const nav = element.closest<HTMLElement>("nav,[role=navigation]");
    if (nav) return `the navigation${name(nav) ? ` "${name(nav)}"` : ""}`;
    const aside = element.closest<HTMLElement>("aside,[role=complementary]");
    if (aside) return `the sidebar${name(aside) ? ` "${name(aside)}"` : ""}`;
    const form = element.closest<HTMLElement>("form,[role=search],search");
    if (form && (name(form) || form.id || form.matches("[role=search],search"))) return form.matches("[role=search],search") ? "the search form" : `the form "${name(form) || form.id}"`;
    return null;
  }, undefined, { timeout: 1000 }).catch(() => null);
}

// The video of each scan, so findings can be marked at the moment they were found.
const videos = new WeakMap<Run, VideoRecorder>();
const videoAt = (run: Run) => { const video = videos.get(run); return video ? { videoAt: video.now() } : {}; };

async function recordFinding(page: Page, run: Run, output: string, { key, result, locator, ...check }: FindingRecord) {
  const number = run.navigation.length + 1;
  const evidence = { number, key, startedAt: new Date().toISOString(), result, durationMs: 0, ...videoAt(run) };
  await captureStep(page, evidence, { locator, run, report: output, viewport: result === "fail" && !placed.has(run) });
  run.navigation.push(evidence);
  const [component, element] = [await componentOf(locator), await elementLabel(locator)];
  run.checks.push({ step: number, key, result, ...check, ...(component && { component }), ...(element && { element }), ...(placed.has(run) ? { place: await placeOf(locator) } : {}) });
}

export async function recordSpeech(page: Page, run: Run, output: string, finding: PageFinding) {
  const { rule, summary, targets, count, html, computed, frame } = finding;
  const { fix, verify, result: usual, checkpoint: usualCheckpoint } = speechRules[rule];
  const { result = usual, checkpoint = usualCheckpoint } = finding;
  await recordFinding(page, run, output, {
    id: rule, state: finding.state, key: `${rule.startsWith("kb-") ? "Keyboard" : "Screen reader"} ${rule}`, result, foundBy: finding.foundBy ?? "Page scan", selector: JSON.stringify(targets),
    locator: typeof targets[0] === "string" ? frame.locator(targets[0]).first() : null,
    frame: frame === page.mainFrame() ? undefined : frame.url().split(/[?#]/)[0],
    checkpoint, count, summary, sourceCode: html, computed, fix, verify, ...(finding.sequence ? { sequence: finding.sequence } : {}),
    ...(finding.pressedTarget ? { pressedTarget: finding.pressedTarget } : {}), ...(finding.messageText ? { messageText: finding.messageText } : {}), ...(finding.heard ? { heard: finding.heard } : {}),
    issueType: ({ fail: "Violation", advisory: "Best Practice", "needs-review": "Needs Review" } as Record<string, string>)[result],
    rule: speechRule(rule, checkpoint),
  });
}

async function recordAxe(page: Page, run: Run, output: string, violations: AxeResult[], state?: string) {
  for (const finding of violations) {
    const { id, description, help, helpUrl, impact, tags } = finding;
    const bestPractice = tags.includes("best-practice");
    for (const node of finding.nodes) {
      // A finding inside an advert, or on the advert's own frame, belongs to the ad network, not the site.
      const outer = typeof node.target[0] === "string" ? node.target[0] : null;
      if (outer && await page.locator(outer).first().evaluate((element, selector) => Boolean(element.closest(selector)), advertSelector, { timeout: 1000 }).catch(() => false)) continue;
      const severity = node.impact ?? impact;
      const locator = node.target.every((part) => typeof part === "string")
        ? (node.target as string[]).slice(0, -1).reduce<Page | FrameLocator>((scope, frame) => scope.frameLocator(frame), page).locator(node.target.at(-1) as string).first() : null;
      // The role and name the browser hands a screen reader, as the report shows them.
      const computed = locator ? await locator.evaluate((element: HTMLElement) => {
        try {
          window.axe.setup(document);
          return { name: window.axe.commons.text.accessibleText(element), role: window.axe.commons.aria.getRole(element) };
        } catch {
          return undefined;
        } finally {
          window.axe.teardown();
        }
      }, undefined, { timeout: 1000 }).catch(() => undefined) : undefined;
      await recordFinding(page, run, output, {
        id, state, key: `Scan ${id}`, result: bestPractice ? "advisory" : "fail", foundBy: "axe-core", selector: JSON.stringify(node.target),
        locator, computed,
        checkpoint: checkpointForAxeRule(id),
        issueType: bestPractice ? "Best Practice" : "Violation",
        summary: node.failureSummary ?? help, sourceCode: node.html?.slice(0, 1500),
        rule: { id, description, help, url: helpUrl, tags, severity: severity ? severity[0].toUpperCase() + severity.slice(1) : null },
      });
    }
  }
}

// Scans only what a menu, dialog, tab, or section just revealed. The page around it has its own scan.
async function scanOpened(page: Page, run: Run, output: string, state: string) {
  const speech = await scanSpeech(page);
  await page.evaluate(axe.source);
  const violations = await page.evaluate(() => window.axe.run({ include: window.__opened.filter((element) => element.isConnected) }, { resultTypes: ["violations"], frameWaitTime: 3000 }).then((result) => result.violations));
  const inside = await page.evaluate((targets) => targets.map((target) => {
    const element = typeof target === "string" ? document.querySelector<HTMLElement>(target) : null;
    return Boolean(element) && window.__opened.some((root) => root.contains(element));
  }), speech.findings.map(({ targets, frame }) => (frame === page.mainFrame() ? targets[0] : null)));
  await recordAxe(page, run, output, violations, state);
  for (const finding of speech.findings.filter((_finding, index) => inside[index])) await recordSpeech(page, run, output, { ...finding, state });
}

// What each page's scan listed for the checks that compare pages (site-checks.ts). Kept out of the saved report.
const sites = new WeakMap();
export const pageSite = (run: Run) => sites.get(run) ?? null;

async function scanPage(page: Page, run: Run, output: string) {
  // Inspect speech first: axe.run and screenshots can scroll or change the page.
  const speech = await scanSpeech(page);
  if (speech.site) sites.set(run, { ...speech.site, url: page.url() });
  await page.evaluate(axe.source);
  // Frames from other sites (adverts, video players) are not scanned, so axe-core is not loaded in them; a short
  // wait keeps axe-core from waiting a minute for an answer from each.
  const results = await page.evaluate(() => window.axe.run(document, {
    resultTypes: ["violations", "incomplete", "passes", "inapplicable"], frameWaitTime: 3000,
  }));
  results.incomplete = results.incomplete.filter(({ id }) => id !== "frame-tested");
  if (speech.outside) review(run).push({ id: "third-party-frames", help: `${speech.outside} ${speech.outside === 1 ? "frame comes" : "frames come"} from other sites, such as adverts or embedded players, so what is inside ${speech.outside === 1 ? "it was" : "them was"} not tested. Each frame element on the page is still checked for a title.`, count: speech.outside });
  const advisories = results.violations.filter(({ tags }) => tags.includes("best-practice")).length;
  const count = (result: string) => speech.findings.filter((finding) => finding.result === result).length;
  run.coverage = `Axe-core ${results.testEngine.version} found ${results.violations.length - advisories} failing rules, ${advisories} best-practice advisories, and ${results.incomplete.length} rules requiring review in this state. The page scan added ${count("fail")} failures, ${count("advisory")} advisories, and ${count("needs-review")} items for a person to confirm. The navigation trace shows browser keyboard focus and accessible labels. Real screen reader announcements require a separate native run.`;
  if (speech.failed) run.errors.push(`The page scan (the speech rules, which need no screen reader) did not run on this page. ${speech.skipped[0]}`);
  if (speech.skipped.length) review(run).push({ id: "screen-reader-scan", help: `Some frames could not be inspected. ${speech.skipped.join(" ")}`, count: speech.skipped.length });
  if (speech.inventory.length) {
    review(run).push({ id: "text-alternatives", help: "Compare each text with its image or frame. Only a person can tell whether it matches.", count: speech.inventory.length, targets: speech.inventory });
  }
  review(run).push(...results.incomplete.map(({ id, help, helpUrl, nodes }) => ({
    id, help, helpUrl, count: nodes.length,
    targets: nodes.map(({ target, any, all, none }) => ({ target, reasons: [...any, ...all, ...none].map(({ message }) => message) })),
  })));
  await recordAxe(page, run, output, results.violations);
  for (const finding of speech.findings) await recordSpeech(page, run, output, finding);
  run.checkpoints = results.violations.map(({ id, help, nodes, tags }) =>
    ({ id, title: help, checks: nodes.length, result: tags.includes("best-practice") ? "advisory" : "fail" }));
  return speech.failed ? "blocked" : undefined;
}

async function trace(page: Page, run: Run, output: string, limit: number, activation?: DiscoveryState["actions"][number]) {
  const visited = new Set<string>();
  const frameIds = new Map<Frame, number>();
  const focusId = ({ path, frame }: { path: string; frame: Frame }) => {
    if (!frameIds.has(frame)) frameIds.set(frame, frameIds.size);
    return `${frameIds.get(frame)}:${path}`;
  };
  const initial = await activeFocus(page);
  if (initial?.tag !== "body" && initial) visited.add(focusId(initial));
  const target = activation ? page.getByRole(activation.role, { name: activation.name, exact: true }) : null;
  let exit = "limit";
  for (let index = 0; index < limit; index++) {
    const startedAt = new Date();
    await page.keyboard.press("Tab");
    const active = await activeFocus(page);
    if (!active || active.tag === "body" || active.tag === "html") {
      exit = "left-document";
      break;
    }
    const key = focusId(active);
    if (visited.has(key)) {
      exit = "repeated-focus";
      break;
    }
    visited.add(key);
    const focused = active.frame.locator(":focus").last();
    const snapshot = await ariaEvidence(focused, 1000);
    const number = run.navigation.length + 1;
    const entry: NavStep = {
      number, key: "Tab", result: "observed", startedAt: startedAt.toISOString(), ...videoAt(run),
      after: `${active.tag}${active.id ? `#${active.id}` : ""}`, durationMs: Date.now() - startedAt.valueOf(),
    };
    await captureStep(page, entry, { locator: focused, run, report: output });
    run.navigation.push(entry);
    run.checks.push({ id: "keyboard-trace", step: number, result: "observed", key: "Tab", accessibleSnapshot: snapshot });
    if (target && activation && await target.and(page.locator(":focus")).count()) {
      await page.keyboard.press("Enter");
      run.navigation.push({ number: number + 1, key: `Enter on ${activation.name}`, result: "observed", durationMs: 0 });
      return true;
    }
  }
  run.traceEnd = exit;
  const reasons: Record<string, string> = {
    limit: `The traversal reached its ${limit}-Tab limit. Remaining stops are untested.`,
    "repeated-focus": "Tab returned to an earlier focus stop. Check whether this is an intended modal cycle or a keyboard trap.",
  };
  if (reasons[exit]) {
    review(run).push({ id: "keyboard-trace", help: reasons[exit], count: 1 });
  }
  return !activation;
}

// The run's list of notes for review, which every page scan has.
const review = (run: Run) => (run.review ??= []);
const addCoverage = (run: Run, text: string) => { run.coverage = `${run.coverage ?? ""}${text}`; };

export function runRecord(name: string, target: string, browser: Browser, browserName: string, restricted: boolean, role: string): Run & { checkpoints: Checkpoint[] } {
  return {
    schemaVersion: 2, runId: randomUUID(), evidenceMode: restricted ? "restricted" : "masked", review: [], startedAt: new Date().toISOString(), case: name, screenReader: "browser-only",
    role, target, browser: `${browserName} ${browser.version()}`, checks: [], navigation: [], checkpoints: [], errors: [],
  };
}

const discoveryPlan = z.array(z.strictObject({
  name: z.string().min(1),
  ready: z.string().min(1).optional(),
  actions: z.array(z.strictObject({ role: z.enum(["button", "link", "menuitem", "tab"]), name: z.string().min(1), ready: z.string().min(1).optional() })).max(10),
})).min(1).max(25);

// A click in a signed-in session can change real data, so the person must name the site as a test site.
export function requireTestSite(session: string | boolean | undefined, testSite: string | undefined, address: string | undefined) {
  if (!session || (testSite && address && testSite === new URL(address).host)) return;
  throw new Error(`With a signed-in session, pressing controls can change real data. Use a test account on a test site, and name that site with --test-site, or once in .env as A11Y_TEST_SITE=${address ? new URL(address).host : "staging.example.com"}.`);
}

// Scans one page in one state. The caller saves the result.
export async function scanState(browser: Browser, state: DiscoveryState, { url, target, source, browserName, restricted, role, session, live = true, ready, tabLimit = 120,
  keepCookies = false, denyPermissions = false, interact = false, submitForms = false, interactUntil = null, openStates = false, waivers = [], video: videoConfig = videoSettings(), screenshots = screenshotSetting(), explore: presses = 0, exploreSeed = 1, ariaBaseline = null, updateAria = false, aiJudgment = null }: ScanOptions) {
  const run = runRecord(state.name, target, browser, browserName, restricted, role);
  if (openStates) placed.add(run);
  const context = await browser.newContext({ locale: "en-US", storageState: session });
  const permissions = live && !denyPermissions ? await grantPermissions(context, url.href) : [];
  const page = await context.newPage();
  // No step titles are drawn on a scan's video, so screenshots taken along the way stay clean.
  const video = restricted ? null : await startVideo(page, { ...videoConfig, overlays: "off" }, { file: source.replace(/\.json$/i, "-video.webm"), log: (message: string) => run.errors.push(message) });
  if (video) videos.set(run, video);
  // The press window and the keyboard explorer have windows of their own, so each gets its own video.
  const clips: { recorder: VideoRecorder; kind: "presses" | "explorer"; label: string }[] = [];
  const watchWindow = (kind: "presses" | "explorer", label: string): PageWatch | null => (restricted || !video ? null : {
    async start(other: Page) {
      const recorder = await startClip(other, videoConfig, { file: source.replace(/\.json$/i, `-${kind}-video.webm`), log: (message: string) => run.errors.push(message) });
      if (recorder) {
        recorder.phase(label);
        clips.push({ recorder, kind, label });
      }
    },
    async stop() {
      await Promise.all(clips.filter((clip) => clip.kind === kind).map((clip) => clip.recorder.stop()));
    },
  });
  // Pictures of what each press opened, up to this many a page.
  let openedShots = 0;
  try {
    video?.phase("Opening the page");
    await watchStatusMessages(page);
    const response = await openPage(page, url.href);
    if (response && response.status() >= 400) {
      throw new Error(`The target returned HTTP ${response.status()}. The application state was unavailable to automation.`);
    }
    // The notice can cover the page, so it goes before the readiness check.
    const accepts = live && !keepCookies;
    let notice = accepts ? await passCookieNotice(page) : null;
    if (ready) await page.locator(ready).first().waitFor({ state: "visible", timeout: 15000 });
    // With no ready selector, a signed-in scan at least checks that it was not sent to a sign-in form. A page
    // that shows a password field where it was asked for (a change-password page) is not a sign-in form.
    else if (session) {
      await page.waitForLoadState("load", { timeout: 15000 }).catch(() => {});
      const moved = new URL(page.url()).pathname !== url.pathname;
      if (moved && await page.locator("input[type=password]").filter({ visible: true }).count()) {
        throw new Error("The page sent the scan to a sign-in form, so the saved session did not sign in. Sign in again (delete the saved session in .auth/), or set --landing-ready to an element that only signed-in users see.");
      }
    }
    if (state.actions.length) await startStatusRecording(page);
    for (const action of state.actions) {
      if (!await trace(page, run, source, tabLimit, action)) throw new Error(`Could not reach "${action.name}" with Tab.`);
      if (action.ready) await page.locator(action.ready).first().waitFor({ state: "visible", timeout: 10000 });
    }
    if (state.ready) await page.locator(state.ready).first().waitFor({ state: "visible", timeout: 10000 });
    // Late styles and scripts change what is exposed. A page that never finishes loading is scanned as it is.
    await page.waitForLoadState("load", { timeout: 15000 }).catch(() => {});
    if (!await waitForQuietDom(page)) {
      review(run).push({ id: "page-still-changing", help: "The page was still changing when it was scanned. Content that appeared later is untested.", count: 1 });
    }
    if (accepts && !notice) notice = await acceptCookies(page, { limit: 0 });
    if (notice) review(run).push(bannerNote(notice));
    // The accessibility tree as saved on an earlier run; a change is listed for review.
    if (ariaBaseline && !restricted) {
      const tree = await checkAriaSnapshot(page, ariaBaseline, { update: updateAria }).catch((error: unknown) => ({ error }));
      run.ariaTree = "error" in tree ? { error: messageOf(tree.error) } : { file: ariaBaseline, created: tree.created, updated: tree.updated, changes: tree.changes.slice(0, 60) };
      if ("changes" in tree && tree.changes.length) review(run).push({ id: "aria-tree-changed", help: `The accessibility tree changed since it was saved in ${ariaBaseline}: ${tree.changes.length} lines differ. Check each change; run with --update-aria-baseline to accept them.`, count: tree.changes.length, targets: tree.changes.slice(0, 60) });
    }
    if (screenshots) await takeRunShot(page, run, source, { kind: "page", label: `${state.name}: the page as it loaded` });
    video?.phase("Checking the page's markup");
    const untested = await scanPage(page, run, source);
    const pdfs = await checkPdfs(page).catch((error: unknown) => ({ findings: [], note: ` Linked PDFs could not be checked: ${messageOf(error)}` }));
    for (const finding of pdfs.findings) await recordSpeech(page, run, source, { ...finding, frame: page.mainFrame() });
    addCoverage(run, pdfs.note);
    for (const finding of await checkCaptions(page).catch(() => [])) await recordSpeech(page, run, source, { ...finding, frame: page.mainFrame() });
    video?.phase("Tabbing through the page");
    await trace(page, run, source, tabLimit);
    if (!state.actions.length) {
      for (const finding of await keyboardMarkup(page)) await recordSpeech(page, run, source, finding);
      video?.phase("Keyboard checks: order, focus, traps");
      const pass = await keyboardPass(page, { limit: Math.max(tabLimit, 400) });
      for (const finding of pass.findings) await recordSpeech(page, run, source, finding);
      if (pass.end !== "page-changed") {
        video?.phase("Skip link");
        for (const finding of await skipLinkCheck(page).catch(() => [])) await recordSpeech(page, run, source, finding);
        video?.phase("Zoom to 200% and a 320 pixel wide screen");
        for (const finding of await reflowPass(page, pass.stops).catch(() => [])) await recordSpeech(page, run, source, finding);
        const lists = await quickNavLists(page).catch(() => null);
        run.quickNav = lists;
        for (const finding of quickNavFindings(lists)) await recordSpeech(page, run, source, { ...finding, frame: page.mainFrame() });
      }
      run.tabStops = pass.stops.map(({ text, kind }) => `${text || "unnamed"}, ${kind}`);
      run.tabEnd = pass.end;
      addCoverage(run, ` The keyboard check stopped at ${pass.stops.length} controls.`);
      if (!["end-of-page", "cycle"].includes(pass.end)) {
        review(run).push({ id: "keyboard-check", count: 1, help: pass.end === "page-changed" ? `Moving focus past "${pass.moved}" loaded another page, so the rest was not checked.` : "Tab did not reach the end of the page, so missed controls are not reported." });
      }
      if (pass.end === "page-changed") {
        await openPage(page, url.href, "load");
      }
      await startAtTop(page);
    }
    if (interact && !state.actions.length) {
      video?.phase("Pressing controls (in a separate window, with a video of its own)");
      const tried = await probeInteractions(browser, {
        url: url.href, ready, submitForms, storageState: session, until: interactUntil,
        keepCookies, denyPermissions, watch: watchWindow("presses", "Pressing buttons, tabs, menus and what they open"),
        scanOpened: openStates ? async (probe: Page, name: string) => {
          clips.find((clip) => clip.kind === "presses")?.recorder.phase(`Opened by pressing "${name}"`);
          await scanOpened(probe, run, source, name);
          if (screenshots && openedShots++ < 40) await takeRunShot(probe, run, source, { kind: "opened", label: `${state.name}: after pressing "${name}"`, fullPage: false });
        } : null,
        record: (probe: Page, finding: PageFinding) => recordSpeech(probe, run, source, finding),
      });
      for (const names of tried.openers) for (const check of run.checks) if (check.state === names[0]) check.states = names;
      run.interaction = { controls: tried.controls, opened: tried.opened, inside: tried.inner, alike: tried.alike, untried: tried.untried, blocked: tried.blocked };
      addCoverage(run, ` The interaction check opened ${tried.menus} menus, activated ${tried.controls} controls${tried.inner ? ` (${tried.inner} of them inside menus, dialogs, and panels that others opened)` : ""}, and submitted ${tried.forms} empty forms.${tried.typed ? ` It typed an entry into ${tried.typed} field${tried.typed === 1 ? "" : "s"} and pressed Enter, as a person adds an item, so what the entry brings was tested too.` : ""}${openStates ? ` It scanned ${tried.opened} opened parts of the page.` : ""}${tried.alike ? ` It skipped ${tried.alike} controls that look like one it pressed, such as the same button on every row.` : ""} It blocked ${tried.blocked} outgoing requests.${tried.outOfTime ? " It stopped pressing new controls when the time set aside for presses ran out, so the page's other checks could finish; the rest are counted as untested." : ""}`);
      if (tried.untried || tried.failed) review(run).push({ id: "interaction-check", help: "Some controls could not be activated or exceeded the limit. They are untested.", count: tried.untried + tried.failed });
    }
    // AI checks for judgment checkpoints: advisory AI findings with evidence and confidence.
    if (aiJudgment && !restricted) {
      video?.phase("AI checks: alt text, link purpose, headings, labels");
      const items = await judgmentItems(page).catch(() => []);
      const text = items.filter((item) => item.kind !== "image");
      // A text model cannot see a picture, so alt text is only judged when a vision model is set.
      const pictures = aiJudgment.vision ? items.filter((item) => item.kind === "image") : [];
      const folder = source.replace(/\.json$/i, "-ai");
      const { agreement = {} } = await loadAgreement();
      const findings = [
        ...judgmentFindings((await judge(text, aiJudgment.text, { page })).results, { model: aiJudgment.text.label, agreement }),
        ...(aiJudgment.vision ? judgmentFindings((await judge(pictures, aiJudgment.vision, { page, folder })).results, { model: aiJudgment.vision.label, agreement }) : []),
      ];
      for (const finding of findings) {
        await recordSpeech(page, run, source, { ...finding, frame: page.mainFrame() });
        const check = run.checks.at(-1);
        if (check) check.ai = finding.ai;
      }
      addCoverage(run, ` AI checks judged ${text.length + pictures.length} images, links, headings, and labels; their findings are advisory.${aiJudgment.vision ? "" : " Alt text was not judged, because no vision model is set (A11Y_VISION_MODEL)."}`);
    }
    if (presses && !state.actions.length) {
      video?.phase("Keyboard explorer (in a separate window, with a video of its own)");
      const explored = await explore(browser, { url: url.href, ready, storageState: session, presses, seed: exploreSeed, watch: watchWindow("explorer", `Pressing ${presses} random keys`),
        record: (probe: Page, finding: PageFinding) => recordSpeech(probe, run, source, finding) });
      addCoverage(run, ` The keyboard explorer pressed ${explored.presses} keys (seed ${explored.seed}) and blocked ${explored.blocked} outgoing requests.`);
    }
    if (permissions.length) addCoverage(run, ` The page was allowed to use ${permissions.join(", ")}${browserName === "chromium" ? ", with a simulated camera and microphone" : ""}.`);
    addSuggestedFixes(run.checks);
    await verifyFixes(page, run.checks).catch(() => {});
    for (const waiver of applyWaivers(run, waivers)) review(run).push({ id: "waiver-expired", help: `The waiver for ${waiver.rule} ended on ${waiver.expires}: ${waiver.reason}`, count: 1 });
    addReasons(run.checks);
    run.checkpoints.push(...speechLedger(run.checks, untested));
    addCoverage(run, ` Keyboard traversal ended at ${run.traceEnd}.`);
    run.result = run.checks.some(({ result }) => result === "fail") ? "fail" : run.errors.length ? "blocked" : "scan-complete";
  } catch (error) {
    run.result = "blocked";
    run.errors.push(messageOf(error).replaceAll(url.href, target));
    run.coverage = "No results are claimed for the unavailable portion of this state. Authentication, model responses, and scripted application states outside this scan remain untested.";
  } finally {
    await finishVideo(video, run, source, videoConfig).catch((error: unknown) => run.errors.push(`Video: ${messageOf(error)}`));
    for (const clip of clips) await finishClip(clip.recorder, run, source, videoConfig, { kind: clip.kind, label: clip.label }).catch((error: unknown) => run.errors.push(`Video: ${messageOf(error)}`));
    await context.close();
    run.finishedAt = new Date().toISOString();
  }
  return run;
}

// The models for the AI checks: A11Y_AI_PROVIDER and A11Y_AI_MODEL, and A11Y_VISION_MODEL for images.
export async function judgmentModels(env: NodeJS.ProcessEnv = process.env): Promise<{ text: AiSetup; vision: AiSetup | null }> {
  const text = await resolveAi(env, { autoByDefault: true });
  if (!text.model) throw new Error(`--ai-judgment needs an AI model: ${text.reason}`);
  const vision = env.A11Y_VISION_MODEL ? await resolveAi({ ...env, A11Y_AI_MODEL: env.A11Y_VISION_MODEL }, { autoByDefault: true }) : null;
  return { text, vision: vision?.model ? vision : null };
}

// --explore N presses N random keys after the scan; the same --explore-seed replays the same keys.
export function exploreOptions(values: { explore?: string; "explore-seed"?: string }) {
  const presses = Number(values.explore ?? 0);
  const seed = Number(values["explore-seed"] ?? 1);
  if (!Number.isInteger(presses) || presses < 0 || presses > 2000) throw new Error("--explore must be 0 to 2000 key presses.");
  if (!Number.isInteger(seed) || seed < 0) throw new Error("--explore-seed must be a whole number.");
  return { presses, seed };
}

async function main() {
  const { values } = parseArgs({ options: {
    url: { type: "string" }, button: { type: "string" }, ready: { type: "string" }, "landing-ready": { type: "string" }, report: { type: "string" },
    "fixture-fault": { type: "boolean" }, headed: { type: "boolean" },
    browser: { type: "string", default: "chromium" }, "max-tabs": { type: "string", default: "120" }, states: { type: "string" },
    "private-evidence": { type: "boolean" }, "masked-evidence": { type: "boolean" },
    "keep-cookies": { type: "boolean" }, "deny-permissions": { type: "boolean" },
    interact: { type: "boolean" }, "submit-empty-forms": { type: "boolean" },
    "storage-state": { type: "string" }, role: { type: "string" }, "test-site": { type: "string" }, waivers: { type: "string" },
    explore: { type: "string" }, "explore-seed": { type: "string" }, "aria-baseline": { type: "string" }, "update-aria-baseline": { type: "boolean" },
    "ai-judgment": { type: "boolean" }, "sign-in": { type: "boolean" },
  } });
  // With BASE_URL set, the site root is the page to scan when no --url is given.
  if (!values.url && !values["fixture-fault"] && process.env.BASE_URL) values.url = process.env.BASE_URL;
  if (!values.url && !values["fixture-fault"]) throw new Error("Pass --url (or set BASE_URL) or --fixture-fault.");
  if (values["sign-in"] && values["storage-state"]) throw new Error("Use --sign-in or --storage-state, not both.");
  if (values["sign-in"]) values["storage-state"] = await sessionForRole(values.role ?? "", { url: values.url });
  const session = values["storage-state"];
  if (session && (!values.url || !values["landing-ready"] || !values.role)) {
    throw new Error("--storage-state and --sign-in need --url, --role, and a --landing-ready selector that exists only when signed in.");
  }
  if (values["submit-empty-forms"] && !values.interact) throw new Error("--submit-empty-forms needs --interact.");
  values["test-site"] ??= process.env.A11Y_TEST_SITE || undefined;
  if (values.interact) requireTestSite(session, values["test-site"], values.url);
  // Signed-in pages can show personal data, so readable evidence is an explicit choice.
  const restricted = evidenceMode(values, Boolean(session)) === "private";
  const role = values.role ?? "signed out";
  const url = (values.url ? targetUrl(values.url) : null) ?? new URL("../fixtures/candidates.html?fault=axe", import.meta.url);
  const target = values.url ? url.origin + url.pathname : "bundled fixture";
  const output = resolve(values.report ?? "results/discovery.json");
  const prefix = output.replace(/\.json$/i, "");
  const entries: RunEntry[] = [];
  const engines: Record<string, typeof chromium> = { chromium, firefox, webkit };
  if (!Object.hasOwn(engines, values.browser)) throw new Error("Use chromium, firefox, or webkit for --browser.");
  const tabLimit = Number(values["max-tabs"]);
  if (!Number.isInteger(tabLimit) || tabLimit < 1 || tabLimit > 1000) throw new Error("--max-tabs must be 1–1000.");
  const states: DiscoveryState[] = values.states ? discoveryPlan.parse(await readJson(values.states)) : [
    { name: "Landing page", actions: [] },
    ...(values.button ? [{ name: `After activating ${values.button}`, actions: [{ role: "button" as const, name: values.button, ready: values.ready }] }] : []),
  ];
  const browser = await engines[values.browser].launch({ headless: !values.headed, args: values["deny-permissions"] ? [] : mediaArguments(values.browser) });
  try {
    for (const state of states) {
      const source: string = `${prefix}-${entries.length + 1}.json`;
      const run = await scanState(browser, state, {
        url, target, source, browserName: values.browser, restricted, role, session, live: Boolean(values.url), ready: values["landing-ready"], tabLimit,
        keepCookies: values["keep-cookies"], denyPermissions: values["deny-permissions"], interact: values.interact, submitForms: values["submit-empty-forms"],
        waivers: await loadWaivers(values.waivers ?? "a11y-waivers.json"),
        explore: exploreOptions(values).presses, exploreSeed: exploreOptions(values).seed,
        ariaBaseline: values["aria-baseline"] && (states.length > 1 ? values["aria-baseline"].replace(/(\.ya?ml)?$/i, `-${entries.length + 1}.yml`) : values["aria-baseline"]),
        updateAria: values["update-aria-baseline"], aiJudgment: values["ai-judgment"] ? await judgmentModels() : null,
      });
      const saved = redactEvidence(run, restricted);
      entries.push({ run: saved, source });
      await writeJson(source, saved);
    }
  } finally {
    await browser.close();
  }
  const html = `${prefix}.html`;
  await writeJson(output, entries.map(({ run }) => run));
  const workbook = await writeViolations(`${prefix}-violations.xlsx`, entries);
  await writeHtmlReport(html, entries, session ? `Accessibility discovery: ${role}` : "Signed-out accessibility discovery", { workbook });
  for (const { run } of entries) console.log(`${run.case}: ${run.result}${run.errors.length ? `. ${run.errors.join(" ")}` : ""}`);
  console.log(html);
  process.exitCode = entries.some(({ run }) => run.result === "blocked") ? 2
    : entries.some(({ run }) => run.result === "fail") ? 1 : 0;
}

if (import.meta.main) main().catch((error) => { console.error(error.message); process.exitCode = 2; });
