import "./env.ts";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import { chromium, firefox, webkit } from "playwright";
import { auditResult, checkpoints, containsPhrase, defaultCoverage, matchesControlSpeech, planSchema, summarize } from "./checkpoints.ts";
import { readJson, supportedUrl, targetUrl, writeJson } from "./files.ts";
import { writeResults } from "./results.ts";
import { roleWindows } from "./roles.ts";
import { candidateEntry, sessionForRole, signInSettings } from "./sign-in.ts";
import { createReader, readerSetup } from "./screen-readers.ts";
import { virtualReader } from "./virtual-reader.ts";
import { writeHtmlReport } from "./reporting.ts";
import { writeViolations } from "./violations.ts";
import { bannerNote, grantPermissions, mediaArguments, passCookieNotice } from "./consent.ts";
import { captureStep } from "./capture.ts";
import { redactEvidence } from "./evidence.ts";
import { finishVideo, startVideo, videoSettings } from "./video.ts";
import { focusMapRecorder } from "./focus-map.ts";
import { sequenceChecks, sequenceFindings, stepContext } from "./sequence.ts";
import { resolveAi } from "./ai-models.ts";
import { runVision } from "./vision.ts";
import { checkBaseline, driftChecks } from "./baseline.ts";
import { addSuggestedFixes } from "./fixes.ts";
import { addReasons, applyWaivers, loadWaivers } from "./verdicts.ts";
import { activeFocus, ariaEvidence, checkSemantics, hasTargetFocus, locate, stableFocus } from "./focus.ts";
import type { Browser, BrowserContext, Locator, Page } from "playwright";
import type { Check, NavStep, Plan, Reader, Run, Step, Target, Timing } from "./types.ts";
import type { ControlExpectation } from "./checkpoints.ts";
import type { Semantics } from "./focus.ts";
import type { RoleWindows } from "./roles.ts";
import type { VideoRecorder } from "./video.ts";
import type { FocusMapRecorder } from "./focus-map.ts";

// Options of `npm run audit` (see the parseArgs call at the end of this file).
export interface AuditOptions {
  case?: string;
  url?: string;
  role?: string;
  ready?: string;
  "storage-state"?: string;
  "mac-driver"?: string;
  fault?: string;
  report?: string;
  html?: string;
  xlsx?: string;
  "share-url"?: string;
  "artifact-base-url"?: string;
  browser?: string;
  "focus-ms"?: string;
  "settle-ms"?: string;
  "speech-ms"?: string;
  "status-ms"?: string;
  "ready-ms"?: string;
  "quiet-ms"?: string;
  "vision-batch"?: string;
  baseline?: string;
  reader?: string;
  waivers?: string;
  video?: string;
  "video-size"?: string;
  "browser-only"?: boolean;
  "sign-in"?: boolean;
  "private-evidence"?: boolean;
  "allow-draft"?: boolean;
  "keep-cookies"?: boolean;
  "deny-permissions"?: boolean;
  vision?: boolean;
  "no-focus-map"?: boolean;
  "update-baseline"?: boolean;
  "redact-screenshots"?: boolean;
}

// What the steps of one journey share: where focus should be, whether to stop, and the video.
interface Journey {
  focus: Target | null;
  stop: boolean;
  readerSuspect: boolean;
  video: VideoRecorder | null;
}

type CheckType = keyof typeof checkpoints;

// What a poll saw last, whether it matched, and whether it stopped early because speech went quiet.
export interface Observed<T> {
  actual: T;
  matches: boolean;
  settledEarly: boolean;
}

type SpeechOutcome = { speech: Observed<string[]>; error?: undefined } | { error: unknown; speech?: undefined };

const fixture = new URL("../fixtures/candidates.html", import.meta.url);
const defaultCase = new URL("../cases/candidates.json", import.meta.url);
const defaultTiming = { focusMs: 2200, settleMs: 280, speechMs: 6000, statusMs: 9000, readyMs: 15000, quietMs: 1500 };
const drivers: Record<string, typeof chromium> = { chromium, firefox, webkit };
const exec = promisify(execFile);
const guardedKeys = new Set(["Enter", "Space", "Escape", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"]);
const codes: Record<string, number> = { pass: 0, "browser-only": 0, fail: 1, incomplete: 2, "runner-error": 2 };

function readTiming(values: AuditOptions) {
  const timing: Timing = { ...defaultTiming };
  for (const [option, name] of Object.entries<keyof Timing>({
    "focus-ms": "focusMs", "settle-ms": "settleMs", "speech-ms": "speechMs", "status-ms": "statusMs", "ready-ms": "readyMs", "quiet-ms": "quietMs",
  })) {
    const given = values[option as keyof AuditOptions];
    if (given === undefined) continue;
    const ms = Number(given);
    if (!Number.isInteger(ms) || (ms < 25 && !(option === "quiet-ms" && ms === 0)) || ms > 120000) throw new Error(`--${option} must be 25–120000 ms${option === "quiet-ms" ? ", or 0 to wait the full time" : ""}.`);
    timing[name] = ms;
  }
  if (timing.settleMs >= timing.focusMs) throw new Error("--settle-ms must be less than --focus-ms.");
  return timing;
}

// Polls until the match, the timeout, or, with quietMs, until speech has started and then stayed quiet
// that long: the reader has finished, so waiting out the rest of the timeout would only cost time.
// ready, when given, must say yes before a quiet stop: a status step stops early only once the message is
// on the page, because the reader can speak something else (an echo, "Saving") long before the message.
export async function observe<T>(read: () => T | Promise<T>, matches: (value: T) => boolean, timeout = defaultTiming.speechMs, { quietMs = 0, now = Date.now, wait = delay, ready = null }: { quietMs?: number; now?: () => number; wait?: (ms: number) => Promise<unknown>; ready?: (() => Promise<boolean>) | null } = {}): Promise<Observed<T>> {
  const deadline = now() + timeout;
  let actual = await read();
  let last = JSON.stringify(actual);
  let changed = now();
  let readySince: number | null = null;
  while (!matches(actual) && now() < deadline) {
    await wait(125);
    actual = await read();
    const current = JSON.stringify(actual);
    if (current !== last) {
      last = current;
      changed = now();
    } else if (quietMs && sizeOf(actual) && now() - changed >= quietMs) {
      if (!ready) break;
      // Speech heard after the message appeared counts as new, so the quiet time starts again then.
      if (await ready()) {
        if (readySince === null) readySince = now();
        if (now() - Math.max(changed, readySince) >= quietMs) break;
      }
    }
  }
  return { actual, matches: matches(actual), settledEarly: !matches(actual) && now() < deadline };
}

const sizeOf = (value: unknown) => (Array.isArray(value) || typeof value === "string" ? value.length : 0);

async function watchFocus(page: Page) {
  const actual = await activeFocus(page);
  const frame = actual?.frame ?? page.mainFrame();
  return frame.evaluateHandle(() => {
    const deepFocus = () => {
      let element = document.activeElement;
      while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
      return element;
    };
    const initial = deepFocus();
    const changes: string[] = [];
    const controller = new AbortController();
    const listen = (event: Event) => changes.push((event.target as Element).id || (event.target as Element).localName);
    document.addEventListener("focusin", listen, { signal: controller.signal });
    initial?.addEventListener("focusout", listen, { signal: controller.signal });
    return {
      finish: () => ({ stayed: document.hasFocus() && initial === deepFocus() && changes.length === 0, changes }),
      stop: () => controller.abort(),
    };
  });
}

let probeIndex = 0;
export async function verifyCapture(browser: Browser, reader: Reader, timing: Pick<Timing, "speechMs">) {
  const context = await browser.newContext({ locale: "en-US" });
  try {
    const page = await context.newPage();
    const words = ["maple", "river", "orchard", "mountain", "garden", "ocean"];
    const probes = Array.from({ length: 3 }, () => `Speech capture probe ${words[probeIndex++ % words.length]}`);
    const buttons = probes.map((phrase, index) => `<button id="probe-${index}">${phrase}</button>`).join("");
    await page.setContent(`<!doctype html><html lang="en"><title>Speech check</title><button id="probe-start">Start probe</button>${buttons}</html>`);
    await page.bringToFront();
    await page.locator("#probe-start").focus();
    let sample;
    for (const [index, phrase] of probes.entries()) {
      await reader.clearSpokenPhraseLog();
      await reader.press(page, "Tab", true);
      const result = await observe(() => reader.spokenPhraseLog(),
        (phrases: string[]) => containsPhrase(phrases, phrase), Math.max(250, Math.floor(timing.speechMs / 2)));
      if (result.matches && await hasTargetFocus(page, `#probe-${index}`)) return;
      sample = result.actual;
    }
    throw new Error(`The screen reader did not announce a unique focused probe. Focus: ${await focusLabel(page)}. Sample: ${JSON.stringify(sample)}.`);
  } finally {
    await context.close();
  }
}

async function watchStatus(locator: Locator) {
  if (await locator.count() !== 1) return null;
  return locator.evaluateHandle((element) => {
    let changes = 0;
    const observer = new MutationObserver((records) => { changes += records.length; });
    observer.observe(element, { childList: true, characterData: true, subtree: true });
    return { count: () => changes + observer.takeRecords().length, stop: () => observer.disconnect() };
  });
}

// Whether the expected status message is on the page yet, in its region or anywhere when no region is named.
async function statusOnPage(page: Page, locator: Locator | null | undefined, message: string) {
  const text = await (locator && await locator.count() === 1 ? locator.innerText({ timeout: 500 }) : page.locator("body").innerText({ timeout: 500 })).catch(() => "");
  return containsPhrase([text], message);
}

async function liveMode(locator: Locator) {
  if (await locator.count() !== 1) return null;
  return locator.evaluate((element) => {
    for (let node: Element | null = element; node; node = node.parentElement ?? (node.getRootNode() as ShadowRoot).host ?? null) {
      const explicit = node.getAttribute("aria-live");
      if (explicit) return explicit;
      const role = node.getAttribute("role");
      if (role === "alert") return "assertive";
      if (role === "status" || role === "log") return "polite";
    }
    return null;
  });
}

const stepName = (step: Step) => step.key ?? step.virtual?.command ?? "capture";
function appendCheck(report: Run, step: Step, index: number, type: CheckType, result: string, evidence: Partial<Check> = {}) {
  const target = type === "status" || type === "keyboard" ? step[type]?.selector : type === "error" ? step.error?.field : step.focus;
  const selector = typeof target === "object" ? [...target.frames, target.selector].join(" → ") : target;
  report.checks.push({ id: checkpoints[type].id, step: index + 1, key: stepName(step), result, selector, ...evidence });
}

// VoiceOver's usage hints ("You are currently on a button. To click…") say nothing about the control.
export const onlyHints = (phrases: string[] | undefined) => !phrases?.length || phrases.every((phrase: string) => /^\s*You are currently (?:on|in)\b/i.test(phrase));

// How a step that heard nothing, or only VoiceOver's usage hint, listens again. After Tab, focus goes back
// and the key is pressed once more. After any other key (Space on a checkbox, Enter on a toggle) the key is
// not pressed again, because that would undo what it did: focus leaves the control and comes back, so the
// reader announces it, with its new state, once more. That is only done when focus stayed on the control,
// since a key that moved focus may have opened something that leaving would close.
export function hintRetry(key: string, priorTarget: unknown, focusTarget: unknown): "key" | "focus" | null {
  if (/^(Shift\+)?Tab$/.test(key)) return priorTarget ? "key" : "focus";
  if (key && priorTarget && JSON.stringify(priorTarget) === JSON.stringify(focusTarget)) return "focus";
  return null;
}

async function measureSpeech(reader: Reader, matcher: (phrases: string[]) => boolean, ms: number, quietMs = defaultTiming.quietMs, ready: (() => Promise<boolean>) | null = null) {
  return observe(() => reader.spokenPhraseLog(), matcher, ms, { quietMs, ready });
}

async function runStep(page: Page, reader: Reader | null, step: Step, index: number, report: Run, timing: Timing, journey: Journey) {
  const record = (type: CheckType, result: string, evidence?: Partial<Check>) => appendCheck(report, step, index, type, result, evidence);
  const key = step.key ?? "";
  if (step.virtual) {
    if (!reader?.virtual) {
      record("virtual", "blocked", { reason: "The selected reader driver does not expose virtual-cursor commands." });
      journey.focus = null;
      return;
    }
    await reader.clearSpokenPhraseLog();
    try {
      await reader.virtual(step.virtual.command, page);
    } catch (error) {
      record("virtual", "blocked", { reason: errorMessage(error) });
      journey.focus = null;
      journey.readerSuspect = true;
      return;
    }
    const { phrase } = step.virtual;
    const speech = await measureSpeech(reader, (value) => containsPhrase(value, phrase), timing.speechMs, timing.quietMs);
    record("virtual", speech.matches ? "pass" : "inconclusive", { expected: step.virtual.phrase, announcements: speech.actual });
    journey.focus = null;
    return;
  }

  const priorTarget = step.preFocus ?? journey.focus;
  if ((guardedKeys.has(key) || step.preFocus) &&
      (!priorTarget || !await stableFocus(page, priorTarget, timing))) {
    record("focus", "blocked", { reason: "Action not sent because its required starting focus could not be verified.", expected: priorTarget });
    journey.stop = true;
    return;
  }

  const needsSpeech = Boolean(step.control || step.status);
  const statusLocator = step.status && locate(page, step.status.selector);
  const previousStatus = statusLocator ? await statusLocator.allTextContents() : [];
  const statusWatch = statusLocator ? await watchStatus(statusLocator) : null;
  const focusWatch = step.status ? await watchFocus(page) : null;
  const beganWithin = step.noTrap ? await locate(page, step.noTrap.within).evaluate((element: HTMLElement) =>
    element.matches(":focus-within"), undefined, { timeout: timing.focusMs }).catch(() => false) : null;
  const status = step.status;
  const statusMatches = status ? (texts: string[]) => containsPhrase(texts, status.message) : null;
  try {
    if (reader && needsSpeech) await reader.clearSpokenPhraseLog();
    if (reader) await reader.press(page, key, needsSpeech);
    else await page.keyboard.press(key);

    const control = step.control as ControlExpectation | undefined;
    const speechMatcher = control ? (phrases: string[]) => matchesControlSpeech(phrases, control) : statusMatches;
    const speechPromise: Promise<SpeechOutcome> | null = reader && speechMatcher
      ? measureSpeech(reader, speechMatcher,
          status ? timing.statusMs : timing.speechMs, status ? Math.max(timing.quietMs, 2000 * Math.sign(timing.quietMs)) : timing.quietMs,
          status ? () => statusOnPage(page, statusLocator, status.message) : null).then((speech) => ({ speech }), (error: unknown) => ({ error }))
      : null;

    const expectedFocusReached = !step.focus || await stableFocus(page, step.focus, timing);
    if (step.focus) {
      const current = await activeFocus(page);
      record("focus", expectedFocusReached ? "pass" : "fail", { expected: step.focus,
        actual: current ? { tag: current.tag, id: current.id } : null,
        ...(!expectedFocusReached && current && {
          focusedSnapshot: await ariaEvidence(current.frame.locator(":focus").last(), timing.focusMs),
        }),
      });
      journey.focus = expectedFocusReached ? step.focus : null;
      journey.stop = !expectedFocusReached;
    }

    if (control && step.focus) {
      const focusTarget = step.focus;
      const locator = locate(page, focusTarget);
      const ax = expectedFocusReached ? await ariaEvidence(locator, timing.focusMs) : null;
      const contract = control.semantics as Semantics | undefined;
      const hasState = contract && ["checked", "disabled", "pressed", "expanded", "selected"].some((key) => key in contract);
      const semantic = expectedFocusReached && contract && (!control.state || hasState)
          && (!control.value || contract.value !== undefined)
        ? await checkSemantics(page, focusTarget, contract) : null;
      const measured = await speechPromise;
      let { speech, error } = measured ?? {};
      // Every Tab moves focus, so silence, or only VoiceOver's usage hint, means the reader's announcement
      // was missed, not that the page gave none. The step goes back to where it started and presses the key
      // once more. A journey's first Tab has no earlier focus to go back to, so focus leaves the control and
      // comes back to it instead, which makes the reader announce it again.
      let speechRetried: string | null = null;
      const retry = hintRetry(key, priorTarget, focusTarget);
      if (reader && !error && expectedFocusReached && !speech?.matches && onlyHints(speech?.actual) && retry) {
        const measureAgain = (): Promise<SpeechOutcome> => measureSpeech(reader, (phrases: string[]) => matchesControlSpeech(phrases, control), timing.speechMs, timing.quietMs)
          .then((value) => ({ speech: value }), (reason: unknown) => ({ error: reason }));
        if (retry === "key") {
          await locate(page, priorTarget!).focus({ timeout: timing.focusMs }).catch(() => {});
          if (await stableFocus(page, priorTarget!, timing)) {
            speechRetried = "key";
            await delay(timing.settleMs);
            await reader.clearSpokenPhraseLog();
            await reader.press(page, key, true);
            ({ speech, error } = await measureAgain());
            await stableFocus(page, focusTarget, timing);
          }
        } else {
          speechRetried = "focus";
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()).catch(() => {});
          await delay(timing.settleMs);
          await reader.clearSpokenPhraseLog();
          await locate(page, focusTarget).focus({ timeout: timing.focusMs }).catch(() => {});
          ({ speech, error } = await measureAgain());
          await stableFocus(page, focusTarget, timing);
        }
      }
      const finalFocus = expectedFocusReached && await hasTargetFocus(page, focusTarget);
      if (!finalFocus) {
        const focus = report.checks.find((check: Check) => check.id === checkpoints.focus.id && check.step === index + 1);
        if (focus?.result === "pass") {
          focus.result = "fail";
          focus.reason = "Focus left the expected control during speech verification.";
        }
        journey.stop = true;
      }
      const match = !finalFocus || error ? "blocked"
        : semantic === false ? "fail"
        : !reader ? "blocked"
        : semantic === null || !speech?.matches ? "inconclusive" : "pass";
      record("control", match, {
        expected: control, computedSemanticsMatch: semantic, accessibleSnapshot: ax,
        announcements: finalFocus ? speech?.actual ?? [] : [], captureDiagnostics: reader?.captureDiagnostics?.(), ...(speechRetried && { speechRetried }),
        reason: !finalFocus ? "Focus did not remain on the target."
          : error ? "Speech capture errored."
          : semantic === false ? "Computed semantics did not match the explicit contract."
          : !reader ? "Requires native speech evidence."
          : semantic === null ? "Declare the computed role, name, and any tested state or value so speech can be corroborated."
          : !speech?.matches ? "The capture did not establish the requested announcement." : undefined,
      });
      if (error) journey.readerSuspect = true;
    }

    if (status && statusLocator && statusMatches && focusWatch) {
      const message = await observe(() => statusLocator.allTextContents(), statusMatches, timing.statusMs);
      const { speech, error } = await speechPromise ?? {};
      const changed = !statusMatches(previousStatus) || Boolean(statusWatch && await statusWatch.evaluate((watch) => watch.count()));
      const visible = message.matches && await statusLocator.isVisible();
      const focus = await focusWatch.evaluate((watch) => watch.finish());
      const live = status.live && await liveMode(statusLocator);
      const contractFailed = !visible || !focus.stayed || (status.live && status.live !== live);
      const result = !expectedFocusReached || error ? "blocked" : contractFailed ? "fail"
        : !reader ? "blocked" : !changed || !speech?.matches ? "inconclusive" : "pass";
      record("status", result, {
        expected: status.message, expectedLive: status.live, actualLive: live,
        messageAppeared: visible, contentChanged: changed, messageText: message.actual, focusStayed: focus.stayed,
        focusChanges: focus.changes, announcements: speech?.actual ?? [],
        captureDiagnostics: reader?.captureDiagnostics?.(),
        ...(!changed && { reason: "The same visible message was already present and no new update was observed." }),
      });
      if (error) journey.readerSuspect = true;
    }

    if (step.keyboard) {
      const { selector, text } = step.keyboard;
      const destination = locate(page, selector);
      const outcome = await observe(async () => {
        if (await destination.count() !== 1 || !await destination.isVisible()) return null;
        return text ? destination.innerText({ timeout: timing.focusMs }) : "visible";
      }, (actual) => Boolean(actual) && (!text || Boolean(actual?.includes(text))), timing.focusMs);
      record("keyboard", journey.stop ? "blocked" : outcome.matches ? "pass" : "fail", { expected: step.keyboard, actual: outcome.actual });
    }
    if (step.visibleFocus) {
      const outline = expectedFocusReached && step.focus ? await locate(page, step.focus).evaluate((element: HTMLElement) => {
        const style = getComputedStyle(element);
        return { style: style.outlineStyle, width: parseFloat(style.outlineWidth), color: style.outlineColor };
      }, undefined, { timeout: timing.focusMs }) : null;
      const visible = outline && !["none", "hidden"].includes(outline.style)
        && !["transparent", "rgba(0, 0, 0, 0)"].includes(outline.color) && outline.width >= step.visibleFocus.minOutlineWidth;
      record("visibleFocus", !outline ? "blocked" : visible ? "pass" : "fail", { expected: step.visibleFocus, actual: outline });
    }
    if (step.noTrap) {
      const stillWithin = await locate(page, step.noTrap.within).evaluate((element: HTMLElement) =>
        element.matches(":focus-within"), undefined, { timeout: timing.focusMs }).catch(() => false);
      const visited = [beganWithin, stillWithin];
      record("noTrap", !beganWithin ? "blocked" : stillWithin || !expectedFocusReached ? "fail" : "pass", { focusWithinBeforeAndAfter: visited });
    }
    if (step.error) {
      const expectedError = step.error;
      const field = locate(page, expectedError.field);
      const error = locate(page, expectedError.message);
      const valid = await observe(async () => {
        if (await field.count() !== 1 || await error.count() !== 1 || !await error.isVisible()) return false;
        const id = await error.getAttribute("id", { timeout: timing.focusMs });
        return Boolean(id && await field.evaluate((element: HTMLElement, messageId: string) => {
          const refs = ["aria-describedby", "aria-errormessage"].flatMap((attribute) =>
            (element.getAttribute(attribute) ?? "").split(/\s+/));
          return Boolean((element.getRootNode() as Document).getElementById(messageId)) && refs.includes(messageId);
        }, id, { timeout: timing.focusMs })
          && (await error.innerText({ timeout: timing.focusMs })).includes(expectedError.text));
      }, Boolean, timing.statusMs);
      record("error", journey.stop ? "blocked" : valid.matches ? "pass" : "fail", { expected: step.error, linkedAndVisible: valid.actual });
    }
  } finally {
    for (const watch of [focusWatch, statusWatch]) {
      if (watch) {
        await (watch as typeof focusWatch & object).evaluate((value) => value.stop()).catch(() => {});
        await watch.dispose();
      }
    }
  }
}

function errorMessage(error: unknown): string {
  const cause: string = error instanceof Error && error.cause instanceof Error ? ` (${errorMessage(error.cause)})` : "";
  return `${error instanceof Error ? error.message : String(error)}${cause}`;
}

async function focusLabel(page: Page) {
  const element = await activeFocus(page);
  return element?.id ? `${element.tag}#${element.id}` : element?.tag ?? null;
}

// The element that shows the result: the failed target, or what the step acted on.
function stepElement(step: Step, failedId: string | undefined) {
  const targets = { status: step.status?.selector, keyboard: step.keyboard?.selector, error: step.error?.field };
  const failedType = (Object.keys(targets) as (keyof typeof targets)[]).find((type) => checkpoints[type].id === failedId);
  if (failedId) return (failedType && targets[failedType]) ?? step.focus;
  return targets.status ?? targets.keyboard ?? targets.error ?? step.focus;
}

async function recordStep(page: Page, reader: Reader | null, step: Step, index: number, report: Run, reportPath: string, timing: Timing, journey: Journey, map: FocusMapRecorder | null) {
  const entry: NavStep = { number: index + 1, key: stepName(step), startedAt: new Date().toISOString(), before: null, after: null };
  const started = Date.now();
  if (journey.video) {
    entry.videoAt = journey.video.now();
    await journey.video.chapter(`Step ${entry.number}: ${entry.key}`);
  }
  report.navigation.push(entry);
  try {
    entry.before = await focusLabel(page);
    await runStep(page, reader, step, index, report, timing, journey);
    entry.after = await focusLabel(page);
    entry.context = await stepContext(page);
    const checks = report.checks.filter((check: Check) => check.step === entry.number);
    entry.result = checks.some((check: Check) => check.result === "fail") ? "fail"
      : checks.some((check: Check) => check.result === "blocked") ? "blocked"
      : checks.some((check: Check) => check.result === "inconclusive") ? "inconclusive" : "pass";
    for (const check of checks.filter(({ result, selector }) => result === "fail" && selector)) {
      if (report.evidenceMode === "restricted") continue;
      try {
        const expected = check.id === checkpoints.status.id ? step.status?.selector
          : check.id === checkpoints.keyboard.id ? step.keyboard?.selector : step.focus;
        if (!expected) continue;
        const target = locate(page, expected);
        if (await target.count() === 1) {
          check.accessibleSnapshot ??= await ariaEvidence(target, timing.focusMs);
          check.sourceCode = await target.evaluate((element: HTMLElement) => {
            const attributes = ["id", "class", "role", "type", "tabindex", "disabled", "checked", "aria-label", "aria-labelledby", "aria-describedby", "aria-live", "aria-expanded", "aria-checked", "aria-selected", "aria-valuenow"];
            const clone = element.cloneNode(false) as Element;
            for (const attr of [...clone.attributes]) {
              if (!attributes.includes(attr.name)) clone.removeAttribute(attr.name);
            }
            return clone.outerHTML.slice(0, 1200);
          }, undefined, { timeout: 1500 });
        }
      } catch {
        // The element can disappear while capturing evidence.
      }
    }
  } catch (error) {
    entry.result = "runner-error";
    entry.error = errorMessage(error);
    throw error;
  } finally {
    entry.durationMs = Date.now() - started;
    const failed = report.checks.find((check: Check) => check.step === entry.number && check.result === "fail");
    const target = stepElement(step, failed?.id);
    const capture = async () => {
      await captureStep(page, entry, {
        locator: target ? locate(page, target) : null, run: report, report: reportPath,
        viewport: report.vision?.enabled || entry.result === "fail" || entry.result === "runner-error",
      });
      await map?.step(entry);
    };
    await (journey.video ? journey.video.hidden(capture) : capture());
  }
}

// A journey with roles: each step runs in its role's window, brought to the front first, and each role keeps
// where its own focus was. A capture step reads a value for a later role's address and is not a checked step.
async function runRoles(windows: RoleWindows, browser: Browser, reader: Reader | null, plan: Plan, report: Run, reportPath: string, timing: Timing) {
  const journey: Journey = { focus: null, stop: false, readerSuspect: false, video: null };
  const focusByRole: Record<string, Target | null> = {};
  let active: string | null = null;
  const captures: NonNullable<Run["captures"]> = report.captures = [];
  for (const [index, step] of (plan.steps as Step[]).entries()) {
    if (journey.stop) break;
    const window = await windows.get(step.role);
    if (step.capture) {
      await windows.capture(window, step);
      captures.push({ step: index + 1, role: step.role, name: step.capture.name });
      continue;
    }
    if (await windows.front(window)) await reader?.focusPage?.(window.page);
    if (active !== step.role) {
      if (active) focusByRole[active] = journey.focus;
      journey.focus = focusByRole[step.role ?? ""] ?? null;
      active = step.role ?? null;
    }
    await recordStep(window.page, reader, step, index, report, reportPath, timing, journey, null);
    const last = report.navigation.at(-1);
    if (last) last.role = step.role;
    for (const check of report.checks.filter((check: Check) => check.step === index + 1)) check.role = step.role;
    const uncertain = report.checks.some((check: Check) => check.step === index + 1 && check.result === "inconclusive");
    if (reader && (uncertain || journey.readerSuspect)) {
      try {
        await verifyCapture(browser, reader, timing);
        await window.page.bringToFront();
        journey.readerSuspect = false;
      } catch (error) {
        report.errors.push(`Reader recheck failed at step ${index + 1}: ${errorMessage(error)}`);
        journey.stop = true;
      }
    }
  }
}

// VoiceOver runs use Playwright's WebKit, which shares Safari's engine: on W3C ARIA-AT's human results,
// VoiceOver agreed with people on 98.9% of checks in WebKit and in Safari, and on 96.8% in Chromium,
// where Chrome adds "collapsed" to menu buttons and leaves out group names. Other runs use Chromium, and
// so does the Guidepup driver, whose own key presses would not carry Option+Tab (see optionTab).
export function defaultBrowser({ platform = process.platform, browserOnly = false, readerKind = "native", macDriver = "applescript" }: { platform?: NodeJS.Platform; browserOnly?: boolean; readerKind?: string; macDriver?: string } = {}) {
  return platform === "darwin" && !browserOnly && readerKind === "native" && macDriver === "applescript" ? "webkit" : "chromium";
}

// WebKit on macOS moves to links only with Option+Tab, as Safari does with "Press Tab to highlight
// each item" off. Plain Tab would skip every link, so Tab and Shift+Tab are sent with Option.
export const optionTab = (key: string) => (/^(Shift\+)?Tab$/.test(key) ? `Alt+${key}` : key);

function sendOptionTab(page: Page) {
  const press = page.keyboard.press.bind(page.keyboard);
  page.keyboard.press = (key: string, options?: Parameters<typeof press>[1]) => press(optionTab(key), options);
}

// Makes every page of this WebKit browser press Option+Tab for Tab.
function optionTabPages(browser: Browser) {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...args: Parameters<typeof newContext>) => {
    const context = await newContext(...args);
    context.on("page", sendOptionTab);
    return context;
  };
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...args: Parameters<typeof newPage>) => {
    const page = await newPage(...args);
    sendOptionTab(page);
    return page;
  };
}

// Playwright's WebKit runs as its own app, which macOS can leave behind other windows, and VoiceOver
// speaks only for the app in front.
async function bringWebKitToFront() {
  await exec("/usr/bin/osascript", ["-e", 'tell application "System Events" to set frontmost of (first process whose name contains "Playwright") to true'], { timeout: 10000 })
    .catch((error) => console.warn(`Could not bring Playwright WebKit to the front: ${errorMessage(error)}`));
}

export type AuditSession = ReturnType<typeof createAuditSession>;

export function createAuditSession({ browserOnly = false, macDriver = "applescript", browserName = null, readerKind = "native" }: { browserOnly?: boolean; macDriver?: string; browserName?: string | null; readerKind?: string } = {}) {
  let browser: Browser | undefined;
  let reader: Reader | null = null;
  let opening: Promise<{ browser: Browser; reader: Reader | null }> | undefined;
  const name = browserName ?? defaultBrowser({ browserOnly, readerKind, macDriver });
  const optionTabs = name === "webkit" && process.platform === "darwin" && !browserOnly && readerKind === "native";
  async function start() {
    // The virtual reader predicts speech in the page, so it needs no desktop and runs on Linux too.
    if (!browserOnly) reader = readerKind === "virtual" ? virtualReader() : await createReader(process.platform, macDriver);
    if (!Object.hasOwn(drivers, name)) throw new Error("Use chromium, firefox, or webkit for --browser.");
    browser = await drivers[name].launch({ headless: browserOnly || readerKind === "virtual", args: mediaArguments(name) });
    // The AppleScript driver presses keys through the page, so the pages carry Option+Tab for it.
    if (optionTabs) optionTabPages(browser);
    await reader?.start();
    if (optionTabs) await bringWebKitToFront();
    return { browser, reader };
  }
  return {
    open() {
      opening ??= start();
      return opening;
    },
    async close() {
      try {
        await reader?.stop();
      } finally {
        await browser?.close();
      }
    },
  };
}

export async function runAudit(values: AuditOptions, sharedSession?: AuditSession) {
  const plan = planSchema.parse(await readJson(values.case ?? defaultCase));
  if (plan.roles && values.url) throw new Error("A journey with roles opens each role's own page from its roles list; leave out --url.");
  if (plan.roles && values["sign-in"]) throw new Error("A journey with roles signs each role in from its roles list; leave out --sign-in.");
  if (values["sign-in"] && !["interviewer", "candidate"].includes(values.role ?? "")) throw new Error("--sign-in needs --role interviewer or --role candidate.");
  if (values["sign-in"] && values["storage-state"]) throw new Error("Use --sign-in or --storage-state, not both.");
  const url = (values.url ? targetUrl(values.url) : null) ?? new URL(fixture);
  // The interviewer signs in before the run, and the run then uses that saved session.
  if (values["sign-in"] && values.role === "interviewer") values = { ...values, "storage-state": await sessionForRole("interviewer") };
  const macDriver = values["mac-driver"] ?? "applescript";
  const browserName = values.browser ?? defaultBrowser({ browserOnly: values["browser-only"] ?? false, readerKind: values.reader ?? "native", macDriver });
  const timing = readTiming(values);
  if (plan.draft && !values["allow-draft"]) throw new Error("Review the AI draft against the QA case and use --allow-draft only to preview it.");
  if (!["applescript", "guidepup"].includes(macDriver)) {
    throw new Error("--mac-driver must be applescript or guidepup.");
  }
  if (values.fault) {
    if (values.url || !["focus", "control", "status"].includes(values.fault)) {
      throw new Error("--fault supports focus, control, or status on the bundled fixture.");
    }
    url.searchParams.set("fault", values.fault);
  }

  const browserOnly = values["browser-only"] ?? false;
  const readerKind = values.reader ?? "native";
  if (!["native", "virtual"].includes(readerKind)) throw new Error("--reader must be native or virtual.");
  const readerName = browserOnly ? "browser-only" : readerKind === "virtual" ? "virtual" : ({ darwin: "voiceover", win32: "nvda" } as Partial<Record<NodeJS.Platform, string>>)[process.platform];
  const reportPath = resolve(values.report ?? `results/${readerName ?? "unsupported"}.json`);
  const htmlPath = resolve(values.html ?? `${reportPath.replace(/\.json$/i, "")}.html`);
  const workbookPath = resolve(values.xlsx ?? `${reportPath.replace(/\.json$/i, "")}-violations.xlsx`);
  if (new Set([reportPath, htmlPath, workbookPath]).size !== 3) throw new Error("Choose different paths for JSON, HTML, and Excel.");
  const artifactBase = values["artifact-base-url"] ? supportedUrl(values["artifact-base-url"]) : null;
  if (artifactBase && (!artifactBase.pathname.endsWith("/") || artifactBase.search || artifactBase.hash)) {
    throw new Error("--artifact-base-url must be a directory URL with a trailing slash and no query or fragment.");
  }
  const report: Run = {
    schemaVersion: 2,
    runId: randomUUID(),
    required: plan.required ?? defaultCoverage,
    // Signed-in pages, and pages a role signed into, can show personal data, so their evidence is restricted.
    evidenceMode: values["private-evidence"] || values["storage-state"] || values["sign-in"] || plan.roles ? "restricted" : "masked",
    timing,
    draft: Boolean(plan.draft),
    startedAt: new Date().toISOString(),
    case: plan.name,
    role: values.role ?? "demo",
    tags: plan.tags ?? [],
    impact: plan.impact ?? {},
    target: plan.roles ? `roles: ${Object.keys(plan.roles).join(", ")}` : values.url ? url.origin + url.pathname : "bundled fixture",
    shareUrl: values["share-url"] ? supportedUrl(values["share-url"]).href : undefined,
    artifactBaseUrl: artifactBase?.href,
    screenReader: readerName ?? null,
    fault: values.fault ?? null,
    vision: values.vision ? { enabled: true } : undefined,
    checks: [],
    navigation: [],
    errors: [],
  };

  const session = sharedSession ?? createAuditSession({ browserOnly, macDriver, browserName, readerKind });
  const videoConfig = videoSettings(process.env, values);
  let context: BrowserContext | undefined;
  let map: FocusMapRecorder | null = null;
  let reader: Reader | null = null;
  let video: VideoRecorder | null = null;
  let windows: RoleWindows | null = null;
  try {
    let browser;
    ({ browser, reader } = await session.open());
    if (reader) {
      report.driver = reader.driver;
      report.captureKind = reader.captureKind;
      // The virtual reader has no versions or settings to record.
      if (["voiceover", "nvda"].includes(reader.name) && readerKind === "native") report.readerSetup = await readerSetup(reader.name);
      await verifyCapture(browser, reader, timing);
    }
    report.browser = `${browserName} ${browser.version()}`;
    if (plan.roles) {
      windows = roleWindows(browser, plan, { timing, report, values, log: (message: string) => console.log(message) });
      if (videoConfig.mode !== "off") report.review = [...report.review ?? [], { id: "video-off", help: "No video was recorded, because a journey with signed-in roles keeps its evidence private.", count: 1 }];
      await runRoles(windows, browser, reader, plan, report, reportPath, timing);
    } else {
      context = await browser.newContext({ locale: "en-US", storageState: values["storage-state"] });
      if (values.url && !values["deny-permissions"]) await grantPermissions(context, url.href);
      const page = await context.newPage();
      const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: timing.readyMs });
      if (response && response.status() >= 400) throw new Error(`Target returned HTTP ${response.status()}.`);
      const notice = values.url && !values["keep-cookies"] ? await passCookieNotice(page) : null;
      if (notice) report.review = [bannerNote(notice)];
      if (values["sign-in"] && values.role === "candidate") await candidateEntry(page, signInSettings(), { timeout: Math.max(timing.readyMs, 30_000) });
      if (values.ready) await page.locator(values.ready).waitFor({ state: "visible", timeout: timing.readyMs });
      map = focusMapRecorder(page, { enabled: report.evidenceMode !== "restricted" && !values["no-focus-map"], log: (message: string) => report.errors.push(message) });
      await map.start();
      // No video when evidence is private: a video shows everything the page showed.
      if (videoConfig.mode !== "off" && report.evidenceMode === "restricted") report.review = [...report.review ?? [], { id: "video-off", help: "No video was recorded, because evidence from signed-in or private pages is kept out of the report.", count: 1 }];
      else video = await startVideo(page, videoConfig, { file: `${reportPath.replace(/\.json$/i, "")}-video.webm`, redact: values["redact-screenshots"], realReader: Boolean(reader), log: (message: string) => report.errors.push(message) });
      await page.bringToFront();
      const journey: Journey = { focus: null, stop: false, readerSuspect: false, video };
      for (const [index, step] of (plan.steps as Step[]).entries()) {
        if (journey.stop) break;
        await recordStep(page, reader, step, index, report, reportPath, timing, journey, map);
        const uncertain = report.checks.some((check) => check.step === index + 1 && check.result === "inconclusive");
        if (reader && (uncertain || journey.readerSuspect)) {
          try {
            await verifyCapture(browser, reader, timing);
            await page.bringToFront();
            journey.readerSuspect = false;
          } catch (error) {
            report.errors.push(`Reader recheck failed at step ${index + 1}: ${errorMessage(error)}`);
            journey.stop = true;
          }
        }
      }
    }
  } catch (error) {
    report.errors.push(errorMessage(error));
  } finally {
    await video?.stop();
    await windows?.close();
    await context?.close().catch((error) => report.errors.push(errorMessage(error)));
    if (!sharedSession) await session.close().catch((error) => report.errors.push(errorMessage(error)));
  }
  for (const [index, step] of (plan.steps as Step[]).entries()) {
    for (const [type, { id }] of Object.entries(checkpoints) as [CheckType, { id: string }][]) {
      const alreadyRecorded = report.checks.some((check) => check.id === id && check.step === index + 1);
      if ((step as Record<string, unknown>)[type] && !alreadyRecorded) {
        appendCheck(report, step, index, type, "blocked", { reason: "Runner stopped before this check." });
      }
    }
  }
  // Steps compared with the steps before them. These findings are for review and change no verdict.
  const heard = (number: number) => report.checks.filter((check) => check.step === number).flatMap((check) => check.announcements ?? []).filter(Boolean);
  report.checks.push(...sequenceChecks(sequenceFindings(report.navigation.map((entry) => ({ ...entry, heard: reader ? heard(entry.number) : [] })))));
  try {
    await map?.save(report, reportPath);
  } catch (error) {
    report.errors.push(`Focus order map: ${errorMessage(error)}`);
  }
  if (report.vision?.enabled) {
    const ai = await resolveAi(process.env, { autoByDefault: true });
    if (ai.model) {
      console.log(`Vision check with ${ai.label}.`);
      const vision = report.vision;
      await runVision(report, reportPath, ai, { batch: Number(values["vision-batch"] ?? 4) }).catch((error: unknown) => { vision.error = errorMessage(error); });
    } else {
      report.vision.skipped = ai.reason;
      console.log(`Vision check skipped: ${ai.reason}`);
    }
  }
  addSuggestedFixes(report.checks);
  // A waived finding is kept and marked; a waiver whose date has passed counts for nothing.
  const expired = applyWaivers(report, await loadWaivers(values.waivers ?? "a11y-waivers.json"));
  for (const waiver of expired) report.review = [...report.review ?? [], { id: "waiver-expired", help: `The waiver for ${waiver.rule}${waiver.selector ? ` on ${waiver.selector}` : ""} ended on ${waiver.expires}: ${waiver.reason}`, count: 1 }];
  addReasons(report.checks);
  report.checkpoints = summarize(report.checks);
  report.result = auditResult({ errors: report.errors, checkpoints: report.checkpoints }, report.required ?? defaultCoverage, browserOnly);
  // A baseline keeps element ids and names, so none is written or read for private pages.
  if (values.baseline && report.evidenceMode === "restricted") {
    report.review = [...report.review ?? [], { id: "baseline-off", help: "No focus order baseline was kept, because evidence from signed-in or private pages stays out of saved files.", count: 1 }];
  } else if (values.baseline) {
    try {
      const baseline = await checkBaseline(report, resolve(values.baseline), { update: values["update-baseline"] });
      report.checks.push(...driftChecks(baseline.findings));
      report.baseline = { file: values.baseline, created: baseline.created, compared: baseline.compared, drifted: baseline.findings.length };
      console.log(baseline.compared ? `Baseline: ${baseline.findings.length} step${baseline.findings.length === 1 ? "" : "s"} drifted.` : baseline.created ? `Baseline saved to ${values.baseline}.` : "No baseline saved: the run recorded no focused steps.");
    } catch (error) {
      report.errors.push(`Baseline: ${errorMessage(error)}`);
    }
  }
  if (report.draft && report.result === "pass") report.result = "incomplete";
  await finishVideo(video, report, reportPath, videoConfig);
  report.coverage = `Required checkpoint scope: ${(report.required ?? defaultCoverage).join(", ")}. This result covers the authored journey.`;

  report.finishedAt = new Date().toISOString();
  if (values["redact-screenshots"]) report.screenshotsRedacted = true;
  const evidence = redactEvidence(report, report.evidenceMode === "restricted");
  await writeJson(reportPath, evidence);
  const entries = [{ run: evidence, source: reportPath }];
  await writeViolations(workbookPath, entries);
  await writeHtmlReport(htmlPath, entries, "Accessibility audit", { workbook: workbookPath, redact: values["redact-screenshots"] });
  await writeResults(reportPath.replace(/\.json$/i, "") + ".results.json", entries, { kind: "audit", title: report.case ?? "Accessibility audit", files: { report: basename(htmlPath), workbook: basename(workbookPath) } });
  console.log(`${report.result}: ${htmlPath}`);
  console.log(`JSON evidence: ${reportPath}`);
  console.log(`Excel violations: ${workbookPath}`);
  for (const { id, title, result } of report.checkpoints) console.log(`  ${id} ${title}: ${result}`);
  // What each failed or undecided check expected and heard, so a CI log explains it without the report.
  for (const check of evidence.checks.filter(({ result }) => ["fail", "inconclusive", "blocked"].includes(result)).slice(0, 10)) {
    console.log(`    step ${check.step} ${check.id}: ${check.result}: ${check.reason ?? check.summary ?? ""}${check.announcements?.length ? ` Heard: ${JSON.stringify(check.announcements.slice(0, 4))}` : ""}`);
  }
  for (const error of evidence.errors) console.error(error);
  return { code: codes[report.result ?? ""] ?? 2, report: evidence, reportPath };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: Object.fromEntries([
      ...["case", "url", "role", "ready", "storage-state", "mac-driver", "fault", "report", "html", "xlsx", "share-url", "artifact-base-url", "browser", "focus-ms", "settle-ms", "speech-ms", "status-ms", "ready-ms", "quiet-ms", "vision-batch", "baseline", "reader", "waivers", "video", "video-size"].map((key) => [key, { type: "string" }]),
      ...["browser-only", "sign-in", "private-evidence", "allow-draft", "keep-cookies", "deny-permissions", "vision", "no-focus-map", "update-baseline", "redact-screenshots"].map((key) => [key, { type: "boolean" }]),
    ]) });
    process.exitCode = (await runAudit(values as AuditOptions)).code;
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 2;
  }
}
