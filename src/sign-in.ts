// Signs in the two HackerRank roles before an audit, from environment variables only:
//   interviewer  the email page (#input-email, then the submit button "Next"), then the password page
//                (#input-password, then submit). The session is saved to .auth/interviewer.json and reused
//                while it still works, so the password is typed only when the session has ended.
//   candidate    the interview link's page: a name field, an email field, and a submit button.
// Nothing here writes a credential to a report, a log, or a video: the sign-in runs in a browser context of
// its own that is never recorded, and errors name the environment variable, never its value.
// For two-step codes or single sign-on, sign in by hand with `npm run auth` instead.
//
// Usage: npm run sign-in -- --role interviewer [--output .auth/interviewer.json] [--headed]
//        npm run sign-in -- --role candidate --url <interview link> [--output .auth/candidate.json]
import "./env.ts";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { targetUrl, writeJson } from "./files.ts";
import type { Browser, BrowserContext, Locator, Page } from "playwright";

export type SignInSettings = ReturnType<typeof signInSettings>;
type Log = (message: string) => void;

export const roles = ["interviewer", "candidate"];

const defaults = {
  loginUrl: "/work/login",
  emailField: "#input-email",
  passwordField: "#input-password",
  submit: "button[type=submit]",
  candidateName: "input[autocomplete=name], input[name*=name i]:not([type=email]):not([name*=mail i]), input[id*=name i]:not([type=email]):not([id*=mail i])",
  candidateEmail: "input[type=email], input[autocomplete=email], input[name*=mail i], input[id*=mail i]",
  candidateSubmit: "button[type=submit], input[type=submit]",
};

// Everything the sign-in needs, read from the environment. Values are checked only when a role needs them.
export function signInSettings(env: NodeJS.ProcessEnv = process.env) {
  return {
    env,
    loginUrl: env.HR_LOGIN_URL || defaults.loginUrl,
    interviewerReady: env.HR_INTERVIEWER_READY || null,
    candidateUrl: env.CANDIDATE_URL || null,
    interviewerSessionFile: env.HR_INTERVIEWER_SESSION || ".auth/interviewer.json",
    candidateReady: env.HR_CANDIDATE_READY || null,
    selectors: {
      emailField: env.HR_EMAIL_SELECTOR || defaults.emailField,
      passwordField: env.HR_PASSWORD_SELECTOR || defaults.passwordField,
      submit: env.HR_SUBMIT_SELECTOR || defaults.submit,
      candidateName: env.HR_CANDIDATE_NAME_SELECTOR || defaults.candidateName,
      candidateEmail: env.HR_CANDIDATE_EMAIL_SELECTOR || defaults.candidateEmail,
      candidateSubmit: env.HR_CANDIDATE_SUBMIT_SELECTOR || defaults.candidateSubmit,
    },
  };
}

function secret(env: NodeJS.ProcessEnv, name: string) {
  const value = env[name];
  if (!value) throw new Error(`Set ${name} to sign in. Keep it in your shell, a git-ignored .env file, or an Actions secret, never in a file you commit.`);
  return value;
}

// The first visible element that a selector, then each fallback, finds.
async function visible(page: Page, selectors: (string | Locator)[], timeout: number) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const selector of selectors) {
      const locator = typeof selector === "string" ? page.locator(selector) : selector;
      const count = await locator.count().catch(() => 0);
      for (let index = 0; index < count; index += 1) {
        const candidate = locator.nth(index);
        if (await candidate.isVisible().catch(() => false)) return candidate;
      }
    }
    await page.waitForTimeout(150);
  }
  return null;
}

// The submit button of the form that holds the field, or the first visible one on the page.
async function submitFor(page: Page, field: Locator, selector: string, timeout: number) {
  const inForm = field.locator("xpath=ancestor::form[1]").locator(selector);
  return await visible(page, [inForm, selector], timeout);
}

// True when the interviewer is signed in: the ready selector is visible, or, without one, the email and
// password fields are gone from the sign-in page.
async function interviewerSignedIn(page: Page, settings: SignInSettings, timeout: number) {
  if (settings.interviewerReady) {
    return Boolean(await visible(page, [settings.interviewerReady], timeout));
  }
  // A signed-in visitor is usually sent on from the sign-in page, so let that happen before looking.
  await page.waitForLoadState("networkidle", { timeout: Math.min(timeout, 8000) }).catch(() => {});
  const field = await visible(page, [settings.selectors.emailField, settings.selectors.passwordField], Math.min(timeout, 3000));
  return !field;
}

export async function interviewerSignIn(context: BrowserContext, settings: SignInSettings, { timeout = 30_000 } = {}) {
  const email = secret(settings.env, "HR_INTERVIEWER_EMAIL");
  const password = secret(settings.env, "HR_INTERVIEWER_PASSWORD");
  const page = await context.newPage();
  try {
    await page.goto(loginAddress(settings), { waitUntil: "domcontentloaded", timeout });
    const emailField = await visible(page, [settings.selectors.emailField], timeout);
    if (!emailField) throw new Error(`The sign-in page has no visible email field (${settings.selectors.emailField}). Check HR_LOGIN_URL and HR_EMAIL_SELECTOR.`);
    await emailField.fill(email);
    const next = await submitFor(page, emailField, settings.selectors.submit, 5000);
    if (!next) throw new Error(`No submit button (${settings.selectors.submit}) next to the email field.`);
    await next.click();
    const passwordField = await visible(page, [settings.selectors.passwordField], timeout);
    if (!passwordField) throw new Error(`The password field (${settings.selectors.passwordField}) did not appear after the email step. The account may use single sign-on: sign in with npm run auth instead.`);
    await passwordField.fill(password);
    const submit = await submitFor(page, passwordField, settings.selectors.submit, 5000);
    if (!submit) throw new Error(`No submit button (${settings.selectors.submit}) next to the password field.`);
    await submit.click();
    // Signed in once the password field has gone, or the ready selector shows.
    const done = settings.interviewerReady
      ? await visible(page, [settings.interviewerReady], timeout)
      : await page.locator(settings.selectors.passwordField).first().waitFor({ state: "hidden", timeout }).then(() => true, () => false);
    if (!done) throw new Error("The interviewer sign-in did not finish: the password page is still showing. Check the email and password, or, for a two-step code, sign in with npm run auth.");
    await page.waitForLoadState("load", { timeout }).catch(() => {});
  } finally {
    await page.close().catch(() => {});
  }
}

// Fills the candidate's name and email on the interview link's page and submits. Nothing more.
export async function candidateEntry(page: Page, settings: SignInSettings, { timeout = 30_000 } = {}) {
  const name = secret(settings.env, "HR_CANDIDATE_NAME");
  const email = secret(settings.env, "HR_CANDIDATE_EMAIL");
  const emailField = await visible(page, [settings.selectors.candidateEmail, page.getByLabel(/e-?mail/i)], timeout);
  if (!emailField) throw new Error(`The candidate page has no visible email field. Set HR_CANDIDATE_EMAIL_SELECTOR.`);
  const nameField = await visible(page, [settings.selectors.candidateName, page.getByLabel(/name/i)], 3000);
  if (!nameField) throw new Error(`The candidate page has no visible name field. Set HR_CANDIDATE_NAME_SELECTOR.`);
  await nameField.fill(name);
  await emailField.fill(email);
  const submit = await submitFor(page, emailField, settings.selectors.candidateSubmit, 5000);
  if (!submit) throw new Error(`No submit button (${settings.selectors.candidateSubmit}) on the candidate page. Set HR_CANDIDATE_SUBMIT_SELECTOR.`);
  await submit.click();
  const done = settings.candidateReady
    ? await visible(page, [settings.candidateReady], timeout)
    : await emailField.waitFor({ state: "hidden", timeout }).then(() => true, () => false);
  if (!done) throw new Error("The candidate page still shows the name and email form after submitting. Check HR_CANDIDATE_NAME and HR_CANDIDATE_EMAIL, or set HR_CANDIDATE_READY.");
  await page.waitForLoadState("load", { timeout }).catch(() => {});
}

const exists = (file: string) => access(file).then(() => true, () => false);
// HR_LOGIN_URL always has a value (a default path), so the address is never empty.
const loginAddress = (settings: SignInSettings) => (targetUrl(settings.loginUrl, settings.env) as URL).href;

// A saved interviewer session that still works, or a new one. Returns the session file.
export async function interviewerSession(browser: Browser, settings: SignInSettings, { file = settings.interviewerSessionFile, timeout = 30_000, log = () => {} }: { file?: string; timeout?: number; log?: Log } = {}) {
  const path = resolve(file);
  if (await exists(path)) {
    const context = await browser.newContext({ locale: "en-US", storageState: path });
    try {
      const page = await context.newPage();
      await page.goto(loginAddress(settings), { waitUntil: "domcontentloaded", timeout });
      if (await interviewerSignedIn(page, settings, Math.min(timeout, 10_000))) {
        log("Interviewer: the saved session still works.");
        return path;
      }
    } catch {
      // A session that cannot load the page is treated as ended.
    } finally {
      await context.close().catch(() => {});
    }
    log("Interviewer: the saved session has ended, signing in again.");
  }
  const context = await browser.newContext({ locale: "en-US" });
  try {
    await interviewerSignIn(context, settings, { timeout });
    await writeJson(path, await context.storageState({ indexedDB: true }), 0o600);
  } finally {
    await context.close().catch(() => {});
  }
  log("Interviewer: signed in and saved the session.");
  return path;
}

// Enters the candidate on the interview link's page and saves that session, for page scans.
export async function candidateSession(browser: Browser, settings: SignInSettings, { url, file = ".auth/candidate.json", timeout = 30_000, log = () => {} }: { url?: string; file?: string; timeout?: number; log?: Log } = {}) {
  const address = targetUrl(url ?? settings.candidateUrl, settings.env);
  if (!address) throw new Error("Give the candidate's interview link with --url or CANDIDATE_URL.");
  const path = resolve(file);
  const context = await browser.newContext({ locale: "en-US" });
  try {
    const page = await context.newPage();
    await page.goto(address.href, { waitUntil: "domcontentloaded", timeout });
    await candidateEntry(page, settings, { timeout });
    await writeJson(path, await context.storageState({ indexedDB: true }), 0o600);
  } finally {
    await context.close().catch(() => {});
  }
  log("Candidate: entered the name and email and saved the session.");
  return path;
}

// For the page scans and single-role audits: --sign-in with --role interviewer or candidate.
export async function sessionForRole(role: string, { url, env = process.env, headed = false, log = console.log }: { url?: string; env?: NodeJS.ProcessEnv; headed?: boolean; log?: Log } = {}) {
  if (!roles.includes(role)) throw new Error(`--sign-in needs --role interviewer or --role candidate.`);
  const settings = signInSettings(env);
  const browser = await chromium.launch({ headless: !headed });
  try {
    return role === "interviewer"
      ? await interviewerSession(browser, settings, { log })
      : await candidateSession(browser, settings, { url, log });
  } finally {
    await browser.close();
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    role: { type: "string" }, output: { type: "string" }, url: { type: "string" }, headed: { type: "boolean" },
  } });
  if (!roles.includes(values.role ?? "")) throw new Error("Pass --role interviewer or --role candidate.");
  const settings = signInSettings();
  const browser = await chromium.launch({ headless: !values.headed });
  try {
    const file = values.output ?? `.auth/candidate.json`;
    const path = values.role === "interviewer"
      ? await interviewerSession(browser, settings, { file: values.output ?? settings.interviewerSessionFile, log: console.log })
      : await candidateSession(browser, settings, { url: values.url, file, log: console.log });
    console.log(`Saved the ${values.role} session to ${path}. Keep it out of Git (.auth/ is ignored).`);
  } finally {
    await browser.close();
  }
}

if (import.meta.main) main().catch((error) => { console.error(error.message); process.exitCode = 2; });
