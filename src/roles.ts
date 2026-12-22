// Journeys with roles: one browser window per role (an interviewer and a candidate, say), each with its own
// signed-in session. Steps say which role they run in; the active window is brought to the front before
// each step, because VoiceOver and NVDA only read the window in front. A capture step reads a value from one
// role's page, such as the interview link, and a later role's address uses it as {name}.
import { targetUrl } from "./files.ts";
import { locate } from "./focus.ts";
import { bannerNote, grantPermissions, passCookieNotice } from "./consent.ts";
import { candidateEntry, interviewerSession, signInSettings } from "./sign-in.ts";
import type { Browser, Page } from "playwright";
import type { Step } from "./types.ts";

// Puts captured values into an address. A value that is missing is an error, never an empty string.
export function fillAddress(template, captured) {
  return template.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (_, name) => {
    if (!Object.hasOwn(captured, name)) throw new Error(`{${name}} has not been captured yet.`);
    return captured[name];
  });
}

// The value a capture step reads: an address for href and src (made absolute), a field's value, the
// element's text, or any other attribute.
export async function readCapture(page: Page, { selector, attribute = "text" }, timeout = 15_000) {
  const locator = locate(page, selector);
  await locator.waitFor({ state: "attached", timeout });
  const value = await locator.evaluate((element: HTMLElement, wanted) => {
    if (wanted === "text") return element.innerText;
    if (wanted === "value") return element.value;
    if ((wanted === "href" || wanted === "src") && element[wanted]) return element[wanted];
    return element.getAttribute(wanted);
  }, attribute);
  if (typeof value !== "string" || !value.trim()) throw new Error(`The capture found no ${attribute} on ${typeof selector === "string" ? selector : selector.selector}.`);
  return value.trim();
}

export function roleWindows(browser: Browser, plan, { env = process.env, timing, report, values = {}, log = () => {} }) {
  const settings = signInSettings(env);
  const open = new Map();
  const captured = {};
  let front = null;

  async function openRole(name) {
    const spec = plan.roles[name];
    const storageState = spec.signIn === "interviewer" ? await interviewerSession(browser, settings, { timeout: Math.max(timing.readyMs, 30_000), log }) : undefined;
    const context = await browser.newContext({ locale: "en-US", storageState });
    const page = await context.newPage();
    const window = { name, context, page };
    open.set(name, window);
    // A candidate role started from CANDIDATE_URL skips the interviewer's link.
    const template = spec.signIn === "candidate" && settings.candidateUrl ? settings.candidateUrl : spec.url;
    const url = targetUrl(fillAddress(template, captured), env);
    if (!values["deny-permissions"]) await grantPermissions(context, url.href);
    const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: timing.readyMs });
    if (response && response.status() >= 400) throw new Error(`The ${name} page returned HTTP ${response.status()}.`);
    const notice = values["keep-cookies"] ? null : await passCookieNotice(page);
    if (notice) report.review = [...report.review ?? [], bannerNote(notice)];
    if (spec.signIn === "candidate") {
      await candidateEntry(page, settings, { timeout: Math.max(timing.readyMs, 30_000) });
      log("Candidate: entered the name and email.");
    }
    if (spec.ready) await page.locator(spec.ready).first().waitFor({ state: "visible", timeout: timing.readyMs });
    report.roles = [...report.roles ?? [], { name, signIn: spec.signIn ?? null, target: url.origin + url.pathname }];
    return window;
  }

  return {
    captured,
    async get(name) {
      return open.get(name) ?? await openRole(name);
    },
    // Brings a role's window to the front. Returns true when the front window changed.
    async front(window) {
      if (front === window) return false;
      await window.page.bringToFront();
      front = window;
      return true;
    },
    async capture(window, step: Step) {
      captured[step.capture.name] = await readCapture(window.page, step.capture, timing.readyMs);
    },
    async close() {
      for (const { context } of open.values()) await context.close().catch(() => {});
    },
  };
}
