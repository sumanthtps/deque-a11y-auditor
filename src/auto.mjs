import "./env.mjs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { grantPermissions, mediaArguments } from "./consent.mjs";
import { findPages } from "./crawl.mjs";
import { exploreOptions, judgmentModels, pageSite, requireTestSite, scanState } from "./discover.mjs";
import { addSiteFindings, siteFindings } from "./site-checks.mjs";
import { evidenceMode, redactEvidence } from "./evidence.mjs";
import { envLines } from "./env.mjs";
export { evidenceMode };
import { readJson, targetUrl, writeJson } from "./files.mjs";
import { roles, sessionForRole } from "./sign-in.mjs";
import { readThrough } from "./reading-order.mjs";
import { writeHtmlReport } from "./reporting.mjs";
import { issueList } from "./issues.mjs";
import { writeIssueReport } from "./issue-report.mjs";
import { writeViolations } from "./violations.mjs";
import { loadWaivers } from "./verdicts.mjs";

// One tree baseline file per page. Pages can differ only by query string, and /a/b and /a_b read the same
// once cleaned, so a short hash of the whole path and query keeps every name apart.
export function baselineName(address) {
  const readable = (address.pathname.replace(/^\/|\/$/g, "") || "home").replace(/[^\w.-]+/g, "_").slice(0, 80);
  return `${readable}-${createHash("sha256").update(address.pathname + address.search).digest("hex").slice(0, 8)}.yml`;
}

const workers = 3;
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

// Generated numbers in ids change on every load and must not look like a new problem.
const steady = (value) => String(value ?? "").replace(/\d{3,}/g, "#");
export const findingKey = (check) => [check.id, steady(check.selector), steady(check.state)].join("|");

// A header problem appears on every page, and a dialog problem after every button that opens it. Show each once.
export function mergeRepeated(runs) {
  const seen = new Map();
  for (const run of runs) {
    const repeated = new Set();
    run.checks = run.checks.filter((check) => {
      if (!check.rule) return true;
      // The shortest selector differs from page to page, so compare the position and the markup.
      const key = [check.id, check.place ?? steady(check.selector), steady(check.sourceCode), Boolean(check.state), check.result].join("|");
      const first = seen.get(key);
      if (!first) seen.set(key, { check, run });
      // Several buttons can open the same kind of dialog.
      else if (first.run === run && check.state && check.state !== first.check.state) {
        first.check.states = [...new Set([...first.check.states ?? [first.check.state], ...check.states ?? [check.state]])];
        if (check.change) first.check.change = check.change;
        repeated.add(check.step);
        return false;
      }
      else if (first.run !== run) {
        first.check.pages ??= [first.run.case];
        if (!first.check.pages.includes(run.case)) first.check.pages.push(run.case);
        repeated.add(check.step);
        return false;
      }
      return true;
    });
    run.navigation = run.navigation.filter(({ number }) => !repeated.has(number));
  }
  for (const run of runs) for (const check of run.checks) delete check.place;
}

// Describes how two recorded lists differ, in words a person can check.
export function describeChange(label, before, after) {
  if (!before || !after || before.join("\n") === after.join("\n")) return [];
  const count = (list) => list.reduce((totals, item) => totals.set(item, (totals.get(item) ?? 0) + 1), new Map());
  const [old, current] = [count(before), count(after)];
  const extra = (one, other) => [...one].filter(([item, total]) => total > (other.get(item) ?? 0)).map(([item]) => `"${item}"`);
  const [added, removed] = [extra(current, old), extra(old, current)];
  const brief = (list) => `${list.slice(0, 5).join(", ")}${list.length > 5 ? ` and ${list.length - 5} more` : ""}`;
  if (!added.length && !removed.length) {
    const at = before.findIndex((item, index) => item !== after[index]);
    return [`${label} has a different order. Position ${at + 1} was "${before[at]}" and is now "${after[at]}".`];
  }
  return [`${label} changed.${added.length ? ` Added: ${brief(added)}.` : ""}${removed.length ? ` Missing: ${brief(removed)}.` : ""}`];
}

const load = async (file) => {
  try {
    return await readJson(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};

function wholeNumber(values, name, most) {
  const number = Number(values[name]);
  if (!Number.isInteger(number) || number < 1 || number > most) throw new Error(`--${name} must be 1–${most}.`);
  return number;
}

// Who to sign in as when the command does not say: A11Y_ROLE, or the interviewer when the interviewer's
// email and password are set. A candidate needs an interview link, so it is never chosen by itself.
// Who to sign in as when the command does not say: A11Y_ROLE, or the interviewer when the interviewer's
// email and password are set. Only for a page on the BASE_URL site, and never for a saved session, which
// must say whose it is. A candidate needs an interview link, so it is never chosen by itself.
export function defaultRole(values, env = process.env, url = null) {
  if (values["signed-out"]) return null;
  if (values.role) return values.role;
  if (values["storage-state"]) return null;
  if (url && env.BASE_URL && new URL(env.BASE_URL).host !== url.host) return null;
  if (env.A11Y_ROLE === "signed-out") return null;
  if (env.A11Y_ROLE) return env.A11Y_ROLE;
  return env.HR_INTERVIEWER_EMAIL && env.HR_INTERVIEWER_PASSWORD ? "interviewer" : null;
}

// The screen reader to listen with: VoiceOver on a Mac and NVDA on Windows unless --no-screen-reader.
export function chosenReader(values, platform = process.platform) {
  if (values.voiceover && platform !== "darwin") throw new Error("--voiceover needs a Mac.");
  if (values.nvda && platform !== "win32") throw new Error("--nvda needs Windows with NVDA installed.");
  if (values["screen-reader"] === false) return null;
  return { darwin: "VoiceOver", win32: "NVDA" }[platform] ?? null;
}

// Every setting of auto can live in .env, so the command can be just npm run auto. What the command line
// says wins. A11Y_PAGE is the page to start from, A11Y_ROLE is interviewer, candidate, or signed-out,
// A11Y_SCREEN_READER and A11Y_PRESS_CONTROLS are on or off, and A11Y_MAX_PAGES, A11Y_READ_PAGES, and
// A11Y_OUTPUT set those options.
export function applyEnvOptions(values, env = process.env) {
  values.url ??= env.A11Y_PAGE || undefined;
  values.output ??= env.A11Y_OUTPUT || "results/auto";
  values["max-pages"] ??= env.A11Y_MAX_PAGES || "20";
  values["read-pages"] ??= env.A11Y_READ_PAGES || "5";
  if (values["screen-reader"] === undefined && env.A11Y_SCREEN_READER) {
    if (!["on", "off"].includes(env.A11Y_SCREEN_READER)) throw new Error("A11Y_SCREEN_READER must be on or off.");
    if (env.A11Y_SCREEN_READER === "off") values["screen-reader"] = false;
  }
  if (values["look-only"] === undefined && env.A11Y_PRESS_CONTROLS) {
    if (!["on", "off"].includes(env.A11Y_PRESS_CONTROLS)) throw new Error("A11Y_PRESS_CONTROLS must be on or off.");
    if (env.A11Y_PRESS_CONTROLS === "off") values["look-only"] = true;
  }
  if (env.A11Y_ROLE && !["interviewer", "candidate", "signed-out"].includes(env.A11Y_ROLE)) throw new Error("A11Y_ROLE must be interviewer, candidate, or signed-out.");
  if (env.A11Y_ROLE === "signed-out" && !values.role && !values["storage-state"] && !values["sign-in"]) values["signed-out"] = true;
  return values;
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, allowNegative: true, options: {
    url: { type: "string" }, output: { type: "string" }, approve: { type: "boolean" },
    "max-pages": { type: "string" }, "per-section": { type: "string", default: "3" }, "read-pages": { type: "string" },
    "look-only": { type: "boolean" }, "submit-empty-forms": { type: "boolean" }, voiceover: { type: "boolean" }, nvda: { type: "boolean" }, "screen-reader": { type: "boolean" }, items: { type: "string", default: "200" },
    role: { type: "string" }, "signed-out": { type: "boolean" }, "storage-state": { type: "string" }, "sign-in": { type: "boolean" }, "landing-ready": { type: "string" }, "test-site": { type: "string" },
    "private-evidence": { type: "boolean" }, "masked-evidence": { type: "boolean" }, "keep-cookies": { type: "boolean" }, "deny-permissions": { type: "boolean" },
    waivers: { type: "string" },
    explore: { type: "string" }, "explore-seed": { type: "string" }, "aria-baselines": { type: "string" }, "update-aria-baselines": { type: "boolean" }, "ai-judgment": { type: "boolean" },
  } });
  if (positionals.length > 1) throw new Error(`Give one page to start from, not ${positionals.length}: ${positionals.join(" ")}`);
  values.url ??= positionals[0];
  applyEnvOptions(values);
  const waivers = await loadWaivers(values.waivers ?? "a11y-waivers.json");
  const explore = exploreOptions(values);
  const aiJudgment = values["ai-judgment"] ? await judgmentModels() : null;
  const folder = resolve(values.output);
  const [observedFile, approvedFile] = [join(folder, "observed.json"), join(folder, "approved.json")];
  if (values.approve) {
    const observed = await load(observedFile);
    if (!observed) throw new Error("There is nothing to approve yet. Run the automatic mode with --url first.");
    await writeJson(approvedFile, { ...observed, approvedAt: new Date().toISOString() });
    console.log(`Approved the behavior of ${Object.keys(observed.pages).length} pages recorded on ${observed.at}. Later runs report what differs.`);
    return;
  }
  for (const line of envLines()) console.log(line);
  const { HR_INTERVIEWER_EMAIL: email, HR_INTERVIEWER_PASSWORD: password } = process.env;
  if (Boolean(email) !== Boolean(password) && !values.role && !values["signed-out"]) console.log(`${email ? "HR_INTERVIEWER_PASSWORD" : "HR_INTERVIEWER_EMAIL"} is not set, so auto does not sign in as the interviewer.`);
  if (!values.url && process.env.BASE_URL) values.url = process.env.BASE_URL;
  if (!values.url) throw new Error("Set A11Y_PAGE (or BASE_URL) in .env to say where to start, or give the page on the command line (npm run auto -- /some/page), or pass --approve to accept the behavior that was last recorded.");
  const readerName = chosenReader(values);
  const listen = Boolean(readerName);
  const url = targetUrl(values.url);
  const [limit, perSection, items] = [wholeNumber(values, "max-pages", 200), wholeNumber(values, "per-section", 50), wholeNumber(values, "items", 2000)];
  const readPages = values["read-pages"] === "all" ? limit : wholeNumber(values, "read-pages", 200);
  if (values["sign-in"] && values["storage-state"]) throw new Error("Use --sign-in or --storage-state, not both.");
  if (values["signed-out"] && (values.role || values["sign-in"] || values["storage-state"])) throw new Error("--signed-out cannot be used with --role, --sign-in, or --storage-state.");
  values.role = defaultRole(values, process.env, url);
  if (values["sign-in"] && !values.role) throw new Error("--sign-in needs --role interviewer or --role candidate, or A11Y_ROLE in .env.");
  const signsIn = Boolean(values["storage-state"] || values.role);
  if (values["storage-state"] && !values.role) throw new Error("--storage-state needs --role, to name who the saved session belongs to.");
  values["landing-ready"] ??= process.env.A11Y_LANDING_READY || (values.role === "interviewer" ? process.env.HR_INTERVIEWER_READY : values.role === "candidate" ? process.env.HR_CANDIDATE_READY : undefined) || undefined;
  values["test-site"] ??= process.env.A11Y_TEST_SITE || undefined;
  const interact = !values["look-only"];
  // Every request that could change data is blocked while controls are pressed, but a signed-in session
  // still needs the site named as a test site, because some sites change data with a plain page load.
  // Checked before signing in, so no password is typed for a run that cannot go on.
  if (interact) requireTestSite(signsIn, values["test-site"], url.href);
  if (!values["storage-state"] && values.role) {
    if (!roles.includes(values.role)) throw new Error(`--role must be ${roles.join(" or ")} to sign in by itself, or pass --storage-state with a saved session.`);
    console.log(`Signing in as the ${values.role} (from ${values.role === "interviewer" ? "HR_INTERVIEWER_EMAIL and HR_INTERVIEWER_PASSWORD" : "HR_CANDIDATE_NAME and HR_CANDIDATE_EMAIL"}). A11Y_ROLE=signed-out in .env scans as a visitor.`);
    values["storage-state"] = await sessionForRole(values.role, { url: url.href });
  }
  const session = values["storage-state"];
  const evidence = evidenceMode(values, Boolean(session));
  const restricted = evidence === "private";
  const role = values.role ?? "signed out";
  // Restricted runs keep only a fingerprint of names and addresses, which is enough to notice a change.
  const kept = (text) => (restricted ? createHash("sha256").update(text).digest("hex").slice(0, 12) : text);
  const common = { session, ready: values["landing-ready"], role, restricted, keepCookies: values["keep-cookies"], denyPermissions: values["deny-permissions"] };
  console.log(`Starting at ${url.href}, ${session ? `signed in as the ${role}` : "signed out"}, ${interact ? "pressing controls" : "pressing nothing"}, report in ${values.output}.`);
  if (listen) console.log(`${readerName} will read ${readPages === 1 ? "the first page" : `up to ${readPages} pages`} after the scan. A11Y_SCREEN_READER=off in .env skips it.`);

  const browser = await chromium.launch({ args: values["deny-permissions"] ? [] : mediaArguments("chromium") });
  let found;
  const runs = [];
  try {
    const context = await browser.newContext({ locale: "en-US", storageState: session, acceptDownloads: false });
    if (!values["deny-permissions"]) await grantPermissions(context, url.href);
    found = await findPages(context, { url: url.href, limit, perSection, ready: values["landing-ready"], keepCookies: values["keep-cookies"] });
    await context.close();
    console.log(`Found ${found.pages.length} pages to test and ${found.untested.length} to list as untested.`);
    let next = 0;
    // Each page has its own browser context, so pages do not affect each other.
    await Promise.all(Array.from({ length: Math.min(workers, found.pages.length) }, async () => {
      while (next < found.pages.length) {
        const index = next++;
        const address = new URL(found.pages[index].url);
        const name = restricted ? `Page ${index + 1}` : address.pathname + address.search;
        runs[index] = await scanState(browser, { name, actions: [] }, {
          ...common, url: address, target: address.origin + address.pathname, source: join(folder, `page-${index + 1}.json`),
          browserName: "chromium", interact, submitForms: values["submit-empty-forms"], openStates: true, waivers,
          explore: explore.presses, exploreSeed: explore.seed,
          ariaBaseline: values["aria-baselines"] && join(values["aria-baselines"], baselineName(address)),
          updateAria: values["update-aria-baselines"], aiJudgment,
        });
        console.log(`${name}: ${runs[index].result}`);
      }
    }));
  } finally {
    await browser.close();
  }

  // A screen reader follows one window, so these run one at a time after everything else. Reading takes a
  // minute or more a page, so only the first pages found (the start page first) are read.
  const spoken = [];
  let readerProblem = null;
  if (listen) {
    for (const [index, page] of found.pages.slice(0, readPages).entries()) {
      if (runs[index].result === "blocked") continue;
      const address = new URL(page.url);
      const run = await readThrough({ ...common, url: address, target: address.origin + address.pathname, source: join(folder, `spoken-${index + 1}.json`), limit: items });
      run.case = `${runs[index].case} read by ${readerName}`;
      run.page = runs[index].case;
      spoken[index] = run;
      console.log(`${run.case}: ${run.result}`);
      // A reader that cannot start on the first page will not start on the next one either.
      if (run.result === "blocked" && !run.heard?.length) {
        readerProblem = run.errors[0] ?? `${readerName} read nothing.`;
        console.log(`${readerName} could not read the page, so the other pages are not read: ${readerProblem} Run npx deque-a11y-auditor doctor for the setup steps.`);
        break;
      }
    }
  }

  // Compare the pages with each other: one control named differently on two pages, or two pages with one title.
  const usable = runs.filter((run) => run.result !== "blocked" && pageSite(run));
  addSiteFindings(runs, siteFindings(usable.map((run) => ({ ...pageSite(run), case: run.case }))));

  const [previous, approved] = [await load(observedFile), await load(approvedFile)];
  const observed = { schemaVersion: 1, at: new Date().toISOString(), site: kept(url.origin), role, pages: {} };
  const pages = runs.map((run, index) => {
    const key = kept(`${role} ${found.pages[index].url}`);
    const findings = run.checks.filter((check) => check.rule);
    const usable = run.result !== "blocked";
    const before = usable && previous?.pages[key]?.usable ? new Set(previous.pages[key].findings) : null;
    const keys = [...new Set(findings.map((check) => kept(findingKey(check))))];
    if (before) for (const check of findings) if (!before.has(kept(findingKey(check)))) check.change = "new";
    const heard = spoken[index]?.heard?.length ? spoken[index].heard.map(({ text }) => kept(text)) : null;
    // Only a complete pass can be compared, because a partial one always looks different.
    const tabStops = ["end-of-page", "cycle"].includes(run.tabEnd) ? run.tabStops.map(kept) : null;
    observed.pages[key] = { usable, findings: keys, tabStops, heard: heard ?? previous?.pages[key]?.heard ?? null };
    const accepted = approved?.pages[key];
    return {
      name: run.case, title: restricted ? "" : found.pages[index].title, result: run.result,
      failed: findings.filter(({ result }) => result === "fail").length, review: findings.filter(({ result }) => result === "needs-review").length,
      ...(before ? { added: keys.filter((item) => !before.has(item)).length, gone: [...before].filter((item) => !keys.includes(item)).length } : {}),
      behavior: accepted && usable ? [...describeChange("Tab order", accepted.tabStops, tabStops), ...describeChange(`What ${readerName ?? "the screen reader"} says`, accepted.heard, heard)] : [],
    };
  });
  mergeRepeated(runs);

  const entries = [];
  const read = spoken.filter(Boolean);
  for (const [run, source] of [...runs.map((run, index) => [run, join(folder, `page-${index + 1}.json`)]), ...spoken.flatMap((run, index) => (run ? [[run, join(folder, `spoken-${index + 1}.json`)]] : []))]) {
    const saved = redactEvidence(run, restricted);
    if (run.page) saved.page = run.page;
    entries.push({ run: saved, source });
    await writeJson(source, saved);
  }
  const pressed = runs.reduce((total, run) => total + (run.interaction?.controls ?? 0), 0);
  const opened = runs.reduce((total, run) => total + (run.interaction?.opened ?? 0), 0);
  const alike = runs.reduce((total, run) => total + (run.interaction?.alike ?? 0), 0);
  const notes = [
    ...(interact ? [`Pressed ${pressed} controls, including clickable divs, tabs, switches, and the controls inside menus and dialogs they opened, and scanned ${opened} menus, dialogs, and panels that appeared. Controls named like Delete, Send, Sign out, or Pay were never pressed, and every request that could change data was blocked.${alike ? ` ${alike} controls that look like one already pressed (the same button on every row) were not pressed again.` : ""}`] : ["Nothing was pressed (--look-only), so content behind menus, tabs, and dialogs is untested."]),
    ...(listen ? [readerProblem ? `${readerName} could not read the pages: ${readerProblem} Run npx deque-a11y-auditor doctor for the setup steps.` : `${readerName} read ${plural(read.length, "page")}${found.pages.length > read.length ? ` of ${found.pages.length}; add --read-pages all to read every page` : ""}.`]
      : [process.platform === "darwin" || process.platform === "win32" ? "No screen reader was used (--no-screen-reader)." : "No screen reader was used: VoiceOver needs a Mac and NVDA needs Windows."]),
    ...(evidence === "private" ? ["Evidence is private: page names, text, and code are replaced with fingerprints. For readable evidence on a test account, add --masked-evidence or set A11Y_EVIDENCE=masked in .env."] : []),
    ...(approved ? [] : ["No behavior has been approved yet. Check the Tab order and announcements once, then run with --approve to be told when they change."]),
    "No issue found does not mean that a page passes. The full evidence lists the checkpoints that still need a person.",
  ];
  const workbook = await writeViolations(join(folder, "violations.xlsx"), entries);
  const details = join(folder, "details.html");
  const overview = { pages, notes, compared: Boolean(previous), untested: restricted ? found.untested.map(({ reason }) => ({ url: "An address", reason: reason.startsWith("Similar") ? "Similar to other pages" : reason })) : found.untested };
  const title = `Accessibility issues: ${restricted ? role : url.host}`;
  await writeHtmlReport(details, entries, `Full evidence: ${restricted ? role : url.host}`, { workbook, overview });
  const issues = issueList(entries);
  const report = join(folder, "index.html");
  await writeIssueReport(report, {
    title, issues, entries, overview, details: "details.html", workbook: "violations.xlsx", restricted,
    meta: [new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC", session ? `signed in as the ${role}` : "signed out", plural(found.pages.length, "page"), listen && !readerProblem ? `read by ${readerName}` : "no screen reader", `${evidence} evidence`].join(" · "),
  });
  // Saved last, so an interrupted run does not replace the earlier record.
  await writeJson(observedFile, observed);
  const total = (name) => pages.reduce((sum, page) => sum + (page[name] ?? 0), 0);
  const count = (result) => issues.filter((issue) => issue.result === result).length;
  console.log(`${plural(pages.length, "page")}. ${plural(count("fail"), "issue")} to fix and ${count("needs-review")} to check by hand, from ${total("failed") + total("review")} findings before merging repeats.${previous ? ` ${total("added")} new and ${total("gone")} no longer found.` : ""}`);
  const changes = pages.reduce((sum, page) => sum + page.behavior.length, 0);
  if (changes) console.log(`${changes} changes since the approved behavior.`);
  console.log(report);
  // A screen reader that could not read is reported in the notes; only a page that could not be scanned blocks the run.
  process.exitCode = runs.some((run) => run.result === "blocked") ? 2 : pages.some(({ result }) => result === "fail") ? 1 : 0;
}

if (import.meta.main) main().catch((error) => { console.error(error.message); process.exitCode = 2; });
