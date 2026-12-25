import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeChange } from "../src/auto.ts";
import { chromium } from "playwright";
import { findPages, isUnsafeLink, nearness, pageAddress, sectionOf } from "../src/crawl.ts";
import { readJson, writeJson } from "../src/files.ts";
import type { Check, Run } from "../src/types.ts";
import { portOf } from "./helpers.ts";

const site = "https://example.com";
assert.equal(pageAddress(`${site}/a/?utm_source=x&b=2&a=1#top`, site), `${site}/a?a=1&b=2`);
assert.equal(pageAddress("https://other.com/", site), null);
assert.equal(pageAddress("mailto:a@example.com", site), null);
assert.equal(sectionOf(`${site}/items/1`), sectionOf(`${site}/items/2`));
assert.notEqual(sectionOf(`${site}/about`), sectionOf(`${site}/pricing`));
for (const [path, text] of [["/logout", "x"], ["/account/sign-out", "x"], ["/items?delete=1", "x"], ["/x", "Log out"], ["/x", "Sign off"], ["/sign%20out", "x"], ["/x", "Switch account"]]) assert.ok(isUnsafeLink(site + path, text), path);
assert.ok(!isUnsafeLink(`${site}/blogouters`, "Blog outers"));
// Pages near the start page are tested before the logo and home links that every page has.
assert.deepEqual([`${site}/demo/before/news.html`, `${site}/demo/before/reports/home.html`, `${site}/`, `${site}/demo/after/home.html`].map((address) => nearness(`${site}/demo/before/home.html`, address)), [1, 2, 3, 3]);
assert.deepEqual([`${site}/news/articles/1`, `${site}/sport`].map((address) => nearness(`${site}/news`, address)), [0, 3]);
assert.deepEqual(describeChange("Tab order", ["A", "B"], ["A", "B"]), []);
assert.match(describeChange("Tab order", ["A", "B"], ["B", "A"])[0], /different order.*Position 1 was "A" and is now "B"/);
assert.match(describeChange("Tab order", ["A", "B"], ["A", "C"])[0], /Added: "C"\. Missing: "B"/);

// A start page that moves to another site is followed, as www.washington.edu/accesscomputing/AU moves to
// projects.accesscomputing.uw.edu. Here localhost moves to 127.0.0.1, which is another origin.
{
  const moving = createServer((request, response) => {
    if (request.headers.host?.startsWith("localhost")) return response.writeHead(302, { location: `http://127.0.0.1:${portOf(moving)}/au/before.html` }).end();
    response.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><html lang="en"><title>AU</title><main><a href="/au/after.html">After</a></main></html>');
  });
  await once(moving.listen(0, "127.0.0.1"), "listening");
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const moved = await findPages(context, { url: `http://localhost:${portOf(moving)}/AU/before.html`, limit: 2, perSection: 4 });
    assert.equal(moved.movedTo, `http://127.0.0.1:${portOf(moving)}/au/before.html`);
    assert.deepEqual(moved.pages.map(({ url }) => new URL(url).pathname), ["/au/before.html", "/au/after.html"], "The scan tests the site the start page moved to");
    const guarded = await findPages(context, { url: `http://localhost:${portOf(moving)}/AU/before.html`, limit: 2, perSection: 4, ready: "main" }).catch((error: Error) => error.message);
    assert.match(String(guarded), /another site/, "With a ready selector, as for a signed-in scan, a move to another site is not followed");
  } finally {
    await browser.close();
    moving.close();
  }
}

let version = 1;
const requests: string[] = [];
const header = '<header><nav aria-label="Main"><a href="/">Home</a> <a href="/about">About</a> <a href="/items/1">Item 1</a> <a href="/items/2">Item 2</a> <a href="/items/3">Item 3</a> <a href="/gone">Old page</a> <a href="/guide.pdf">Guide</a> <a href="/logout">Leave</a> <a href="https://example.org/">Partner</a></nav><button class="bell"></button></header>';
const page = (title: string, body: string) => `<!doctype html><html lang="en"><title>${title}</title><body>${header}<main><h1>${title}</h1>${body}</main></body></html>`;
const home = () => page("Home", `
  <button id="open">Settings</button><button id="more" aria-expanded="false">More details</button>
  ${version === 1 ? "<button>First</button><button>Second</button>" : "<button>Second</button><button>First</button>"}
  <button id="delete">Delete account</button>
  <button class="edit">Edit name</button><button class="edit">Edit photo</button><dialog id="editor" aria-label="Editor"><button>Back</button><select id="choice"><option>One</option></select></dialog>
  <div id="extra" hidden><img src="/chart.png" width="60" height="40"${version === 1 ? "" : ' alt="Sales chart"'}></div>
  <dialog id="dialog" aria-label="Settings"><button id="close">Close</button><input id="secret-field"></dialog>
  <script>
    const $ = (id) => document.getElementById(id);
    $("open").onclick = () => $("dialog").showModal();
    for (const edit of document.querySelectorAll(".edit")) edit.onclick = () => $("editor").showModal();
    $("close").onclick = () => $("dialog").close();
    $("more").onclick = () => { $("extra").hidden = !$("extra").hidden; $("more").setAttribute("aria-expanded", String(!$("extra").hidden)); };
    $("delete").onclick = () => fetch("/delete", { method: "POST" });
  </script>`);
const server = createServer((request, response) => {
  const path = request.url!.split("?")[0];
  requests.push(`${request.method} ${path}`);
  const body = path === "/" ? home() : path === "/about" ? page("About", "<p>About this site.</p><input>") : /^\/items\/\d$/.test(path) ? page(`Item ${path.at(-1)}`, "<p>One item.</p><div><input></div>") : null;
  if (!body) return response.writeHead(404, { "Content-Type": "text/html" }).end("<title>Missing</title>");
  return response.writeHead(200, { "Content-Type": "text/html" }).end(body);
});
await once(server.listen(0, "127.0.0.1"), "listening");
const base = `http://127.0.0.1:${portOf(server)}/`;
const temporary = await mkdtemp(join(tmpdir(), "deque-auto-"));
async function auto(folder: string, ...options: string[]) {
  const child = spawn(process.execPath, ["src/auto.ts", "--output", join(temporary, folder), ...options], { stdio: "inherit" });
  const [code] = await once(child, "close");
  return code;
}
const run = (folder: string, number: number) => readJson<Run>(join(temporary, folder, `page-${number}.json`));
try {
  // No screen reader, so the test does not start VoiceOver or NVDA on a developer's Mac or PC.
  const scan = ["--url", base, "--per-section", "2", "--keep-cookies", "--no-screen-reader"];
  assert.equal(await auto("site", "--approve"), 2, "Nothing can be approved before a run");
  assert.equal(await auto("site", ...scan), 1);
  const first = await run("site", 1);
  assert.equal(first.case, "/");
  const bell = first.checks.filter(({ id, selector }) => id === "button-name" && /bell/.test(String(selector)));
  assert.deepEqual(bell.map(({ pages }) => pages), [["/", "/about", "/items/1", "/items/2"]], "A repeated problem is listed once with its pages");
  assert.ok(!(await run("site", 2)).checks.some(({ id }) => id === "button-name"));
  const fields = (await Promise.all([2, 3].map((number) => run("site", number)))).map(({ checks }) => checks.filter(({ id }) => id === "label").map(({ pages }) => pages));
  assert.deepEqual(fields, [[undefined], [["/items/1", "/items/2"]]], "Fields in different places are separate problems");
  assert.ok(!JSON.stringify(first).includes('"place"'));
  assert.ok(first.checks.some(({ id, state, selector }) => id === "label" && state === "Settings" && /secret-field/.test(String(selector))), "Content inside a dialog is scanned");
  assert.ok(first.checks.some(({ id, state }) => id === "image-alt" && state === "More details"), "Content in an opened section is scanned");
  assert.deepEqual(first.checks.filter(({ id, selector }) => id === "select-name" && /choice/.test(String(selector))).map(({ states, state }) => states ?? state), [["Edit name", "Edit photo"]],
    "One dialog opened by two buttons is one problem");
  assert.ok(first.navigation.every(({ screenshot }) => !screenshot), "Only element images are kept, so the report stays small");
  const details = await readFile(join(temporary, "site", "details.html"), "utf8");
  for (const text of ["4 pages tested", "Similar to other pages in /items/*", "HTTP 404", "The link could sign out", "Shown after pressing", "Found on 4 pages"]) assert.ok(details.includes(text), text);
  // The first report lists each issue once: the unnamed bell button in the header of all four pages is one place.
  const html = await readFile(join(temporary, "site", "index.html"), "utf8");
  for (const text of ["Accessibility issues", "Issues, worst first", "Buttons must have discernible text", "on every page tested", "Similar to other pages in /items/*", 'href="details.html#run-']) assert.ok(html.includes(text), text);
  assert.deepEqual(requests.filter((entry) => /logout|delete|pdf|items\/3/.test(entry)), [], "Unsafe links and controls are never used");

  assert.equal(await auto("site", "--approve"), 0);
  assert.equal(await auto("site", ...scan), 1);
  assert.ok(!(await readFile(join(temporary, "site", "details.html"), "utf8")).includes("Changes since you approved"), "An unchanged site reports no changes");
  assert.ok(!(await run("site", 1)).checks.some(({ change }) => change), "Nothing is new on an unchanged site");

  version = 2;
  await auto("site", ...scan);
  const changed = await readFile(join(temporary, "site", "details.html"), "utf8");
  assert.match(await readFile(join(temporary, "site", "index.html"), "utf8"), /Tab order has a different order/, "The first report shows changed behavior too");
  assert.match(changed, /\/: Tab order has a different order\. Position \d+ was &quot;First, submit&quot; and is now &quot;Second, submit&quot;/);
  assert.ok(!(await run("site", 1)).checks.some(({ id }) => id === "image-alt"));
  assert.match(changed, /<td>0<\/td><td>1<\/td><\/tr>/, "A fixed problem counts as no longer found");

  const state = await writeJson(join(temporary, "session.json"), { cookies: [], origins: [] });
  const signedIn = [...scan, "--storage-state", state, "--role", "candidate", "--landing-ready", "main", "--max-pages", "1"];
  const before = requests.length;
  assert.equal(await auto("denied", ...signedIn), 2);
  assert.equal(requests.length, before, "Without a named test site, a signed-in run does not start");
  await auto("private", ...signedIn, "--test-site", new URL(base).host);
  for (const file of ["index.html", "details.html", "observed.json", "page-1.json"]) {
    assert.ok(!/Settings|secret-field|127\.0\.0\.1/.test(await readFile(join(temporary, "private", file), "utf8")), `${file} must not hold page content`);
  }
  await access(join(temporary, "site", "violations.xlsx"));

  // A signed-in web app page whose problems show only after pressing things, run as a person would: settings in
  // a .env file in the folder the command runs from, and only the page on the command line.
  const app: string[] = [];
  const practice = createServer(async (request, response) => {
    const path = request.url!.split("?")[0];
    app.push(`${request.method} ${path}`);
    const file = path.match(/^\/hackerrank-practice\/([\w-]+\.html)$/)?.[1];
    if (request.method !== "GET" || !file) return response.writeHead(404).end();
    return response.writeHead(200, { "Content-Type": "text/html" }).end(await readFile(new URL(`../fixtures/hackerrank-practice/${file}`, import.meta.url)));
  });
  await once(practice.listen(0, "127.0.0.1"), "listening");
  try {
    const host = `127.0.0.1:${portOf(practice)}`;
    const folder = join(temporary, "app-cwd");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, ".env"), [
      `BASE_URL=http://${host}/hackerrank-practice/`, "HR_LOGIN_URL=login.html", "HR_INTERVIEWER_EMAIL=practice.interviewer@example.com",
      "HR_INTERVIEWER_PASSWORD=practice-password-not-real", `HR_INTERVIEWER_SESSION=${join(folder, "interviewer.json")}`, `A11Y_TEST_SITE=${host}`, "A11Y_EVIDENCE=masked",
      "A11Y_PAGE=interviews.html", `A11Y_OUTPUT=${join(temporary, "app")}`, "A11Y_MAX_PAGES=1", "A11Y_SCREEN_READER=off", ""].join("\n"));
    // Every setting is in .env, so the command has no page and no options but one the file does not cover.
    const child = spawn(process.execPath, [new URL("../src/auto.ts", import.meta.url).pathname, "--keep-cookies"],
      { cwd: folder, stdio: ["ignore", "pipe", "inherit"], env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:HR_|A11Y_|BASE_URL)/.test(name))) });
    let said = "";
    child.stdout!.on("data", (chunk) => { said += chunk; process.stdout.write(chunk); });
    const [code] = await once(child, "close");
    assert.match(said, /Settings from .*\.env: .*A11Y_PAGE.*HR_INTERVIEWER_PASSWORD/, "auto says which settings it read from .env");
    assert.match(said, /Starting at http:\/\/[^ ]+\/hackerrank-practice\/interviews\.html, signed in as the interviewer/);
    assert.ok(!said.includes("practice-password-not-real") && !said.includes("practice.interviewer@example.com"), "No value from .env is printed");
    assert.equal(code, 1, "The practice app has failures");
    const result = await readJson<Run>(join(temporary, "app", "page-1.json"));
    const has = (id: string, test: (check: Check) => boolean = () => true) => result.checks.some((check: Check) => check.id === id && test(check));
    assert.equal(result.role, "interviewer", "The interviewer was signed in from .env");
    assert.ok(has("image-alt", ({ state }) => state === "Past"), "The chart behind the Past tab, a div with a click handler, was found");
    assert.ok(has("sr-state-not-updated", ({ selector }) => /record/.test(String(selector))), "The switch inside the dialog was pressed");
    assert.ok(has("sr-message-silent") || has("sr-silent-status"), "Copy link, inside a row's menu, was pressed and its message checked");
    for (const target of ["status-filter", "settings-head"]) assert.ok(has("sr-opened-silently", ({ selector }) => Boolean(selector?.includes(target))), `${target} opens content without aria-expanded`);
    assert.ok(has("kb-focus-escapes"), "The modal was checked");
    assert.ok(result.interaction!.alike >= 11, "The menu button on each row was pressed once, not 12 times");
    assert.deepEqual(app.filter((entry) => !entry.startsWith("GET ")), [], "Nothing but page loads reached the site");
    assert.ok(!app.some((entry) => /delete|login\.html.*sign-out/.test(entry)), "Delete was never pressed");
    const issues = await readFile(join(temporary, "app", "index.html"), "utf8");
    // Kept for the report accessibility check (verify-report-a11y.ts). Its images are inside the file.
    await mkdir("results/auto-practice", { recursive: true });
    await writeFile("results/auto-practice/index.html", issues);
    assert.equal(issues.match(/<h4[^>]*>(?:<span class="num"[^>]*>\d+<\/span> )?<span>Buttons must have discernible text<\/span><\/h4>/g)?.length, 1, "Twelve unnamed row buttons are one issue");
    assert.match(issues, /12 places/);
    assert.match(issues, /12 places use the same markup/);
    // Elements are named as a tester sees them, and the twelve row buttons are one line of the places table.
    assert.ok(issues.includes("button with no name, row &quot;Frontend pairing 1&quot;, column &quot;Actions&quot;"), "The row button is named by its row and column");
    assert.match(issues, /12 places with the same markup: row &quot;Frontend pairing \d+&quot;, column &quot;Actions&quot;; row &quot;Frontend pairing \d+&quot;/);
    assert.ok(!issues.includes("practice-password-not-real") && !issues.includes("practice.interviewer@example.com"), "No credential reaches the report");
  } finally {
    practice.closeAllConnections();
    practice.close();
  }
  console.log("Verified the automatic mode: pages, opened content, pressing inside a web app, issues listed once, changes, approval, private runs, and settings from .env.");
} finally {
  server.closeAllConnections();
  server.close();
  await rm(temporary, { recursive: true, force: true });
}
