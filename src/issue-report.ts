// The report a person reads first: each issue once, worst first, with where it is, what a screen reader gets,
// how to fix it, and every place it was found. The full evidence (each page's steps, video, Tab path, raw
// checks) stays in the detailed report beside it.
import { readScreenshot } from "./screenshot.ts";
import { writeText } from "./files.ts";
import { issueTotals } from "./issues.ts";
import type { Issue, Place } from "./issues.ts";
import type { Overview } from "./reporting.ts";
import type { Check, RunEntry } from "./types.ts";

const htmlEntities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (char) => htmlEntities[char]);
const hidden = (value: unknown) => value == null || value === "" || value === "Restricted evidence";
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export const resultWords: Record<string, string> = { fail: "Must fix", "needs-review": "Check by hand", advisory: "Best practice", waived: "Waived" };
const resultHelp: Record<string, string> = {
  fail: "A rule failed. Fix these first.",
  "needs-review": "The auditor found a likely problem that a person must confirm, usually with a screen reader.",
  advisory: "Not a WCAG failure, but worth fixing.",
  waived: "Accepted for now in the waiver file.",
};

function selector(value: string | null | undefined) {
  if (hidden(value)) return "";
  try {
    const parsed: unknown = JSON.parse(value!);
    return (Array.isArray(parsed) ? parsed : [parsed]).map((entry: unknown) => (Array.isArray(entry) ? entry.join(" >>> ") : String(entry))).join(", ");
  } catch {
    return String(value);
  }
}

async function image(place: Place, alt: string) {
  const path = place.step?.elementScreenshot;
  if (!path) return "";
  try {
    const bytes = await readScreenshot(place.source, path);
    return `<img decoding="async" src="data:image/png;base64,${bytes.toString("base64")}" alt="${escape(alt)}">`;
  } catch {
    return "";
  }
}

// What the browser hands a screen reader for the element: its role and name.
function exposed(check: Check) {
  const { name, role } = (check.computed ?? {}) as { name?: string; role?: string };
  if (hidden(role) || !role) return "";
  return name ? `${role}, "${name}"` : `${role}, with no name`;
}

// axe-core lists every way a rule could pass ("Fix any of the following: ..."); the first says enough.
const firstLine = (text: string | null | undefined) => {
  if (hidden(text)) return "";
  const lines = String(text).split("\n").map((line) => line.trim()).filter(Boolean);
  return /^Fix (?:any|all) of the following:?$/i.test(lines[0] ?? "") ? `${lines[1] ?? ""}${lines.length > 2 ? "." : ""}`.replace(/\.\.$/, ".") : lines.join(" ");
};

function placeRow(place: Place, index: number) {
  const { check } = place;
  const where = selector(check.selector);
  return `<tr><td>${index + 1}</td><td>${where ? `<code>${escape(where)}</code>` : "—"}${check.component && !hidden(check.component) ? `<br><span class="quiet">in ${escape(check.component)}</span>` : ""}</td>
    <td>${place.pages.map(escape).join("<br>")}</td><td>${place.states.length ? place.states.map(escape).join("<br>") : "—"}</td></tr>`;
}

async function issueCard(issue: Issue, index: number, { pages, details, restricted }: { pages: number; details: string | null; restricted: boolean }) {
  const { lead } = issue;
  const { check } = lead;
  const title = issue.rule?.help ?? issue.id;
  const shot = await image(lead, `The element with this issue, at ${selector(check.selector) || "its place on the page"}`);
  const said = exposed(check);
  const summary = firstLine(check.summary);
  const also = lead.also.filter((other) => !hidden(other.summary));
  const pageWords = issue.pages.length === pages ? (pages > 1 ? "on every page tested" : "") : `on ${plural(issue.pages.length, "page")}`;
  const looksAlike = issue.groups.filter((group) => group.count > 1);
  const aiOpinion = issue.ai as { problem?: boolean; confidence?: number; evidence?: string } | null;
  const ai = aiOpinion ? `${aiOpinion.problem === false ? "No problem" : "Problem"}${Number.isFinite(aiOpinion.confidence) ? `, ${Math.round(aiOpinion.confidence! * 100)}% sure` : ""}${aiOpinion.evidence ? `: ${aiOpinion.evidence}` : ""}` : "";
  const review = issue.aiReview?.assertions?.length ? issue.aiReview.assertions.map(({ text, conveyed, reason }) => `${conveyed === false ? "Not conveyed" : "Conveyed"}: ${text}${reason ? ` (${reason})` : ""}`).join(" ") : "";
  const fixCode = issue.suggestedFix;
  const run = lead.runIndex + 1;
  return `<article class="issue" id="issue-${index + 1}" data-result="${escape(issue.result)}" aria-labelledby="issue-${index + 1}-title">
  <header>
    <p class="tags">${issue.severity ? `<span class="sev ${escape(issue.severity)}">${escape(issue.severity)}</span>` : ""}<span class="badge ${escape(issue.result)}">${escape(resultWords[issue.result] ?? issue.result)}</span>
      <span>${plural(issue.count, "place")}${pageWords ? ` ${escape(pageWords)}` : ""}</span>${issue.checkpoint ? `<span>Checkpoint ${escape(issue.checkpoint)}</span>` : ""}</p>
    <h3 id="issue-${index + 1}-title">${escape(title)}</h3>
  </header>
  <div class="body">
    ${shot ? `<figure class="shot">${shot}</figure>` : ""}
    <div class="facts">
      ${summary ? `<p>${escape(summary)}</p>` : ""}
      ${looksAlike.length ? `<p class="note">${looksAlike.map((group) => `${group.count} places use the same markup`).join(", ")}, so one fix in the shared component covers them.</p>` : ""}
      ${lead.states.length ? `<p><span class="label">Shown after pressing</span> ${lead.states.map((name) => `<code>${escape(name)}</code>`).join(" ")}</p>` : ""}
      ${said ? `<p><span class="label">A screen reader gets</span> <code>${escape(said)}</code></p>` : ""}
      ${also.length ? `<ul class="also">${also.map((other) => `<li><span class="label">${escape(other.foundBy ?? "Another check")} also found</span> ${escape(firstLine(other.summary))}</li>`).join("")}</ul>` : ""}
      ${ai ? `<p><span class="label">AI check</span> ${escape(ai)}</p>` : ""}
      ${review ? `<p><span class="label">AI second opinion</span> ${escape(review)}</p>` : ""}
      <p class="quiet">Found by ${escape(issue.foundBy.join(", ") || "the scan")}.${issue.rule?.url ? ` <a href="${escape(issue.rule.url)}">About this rule<span class="sr-only">: ${escape(title)}</span></a>.` : ""}${details ? ` <a href="${escape(details)}#run-${run}">Evidence<span class="sr-only"> for ${escape(title)}</span></a>.` : ""}</p>
      ${issue.fix?.length ? `<details class="fix"><summary>How to fix</summary><ol>${issue.fix.map((step) => `<li>${escape(step)}</li>`).join("")}</ol>${issue.verify?.length ? `<p class="label">Then check with a screen reader</p><ul>${issue.verify.map((step) => `<li>${escape(step)}</li>`).join("")}</ul>` : ""}</details>` : ""}
      ${fixCode && !restricted ? `<details class="fix"><summary>Suggested code change${fixCode.verified === true ? " (checked: the rule passes with it)" : ""}</summary><p>${escape(fixCode.explanation)}</p>${fixCode.before ? `<p class="label">Now</p><pre tabindex="0">${escape(fixCode.before)}</pre>` : ""}<p class="label">Change to</p><pre tabindex="0">${escape(fixCode.after)}</pre></details>` : ""}
    </div>
  </div>
  <details class="places"><summary>${issue.places.length === 1 ? "Where" : `All ${plural(issue.places.length, "place")}`}<span class="sr-only"> for ${escape(title)}</span></summary>
    <table><thead><tr><th scope="col">#</th><th scope="col">Element</th><th scope="col">Page</th><th scope="col">Shown after pressing</th></tr></thead>
    <tbody>${issue.places.slice(0, 200).map(placeRow).join("")}</tbody></table>${issue.places.length > 200 ? `<p class="quiet">And ${issue.places.length - 200} more in the evidence.</p>` : ""}</details>
</article>`;
}

const styles = `
:root{color-scheme:light dark;--page:#f5f7f9;--panel:#fff;--ink:#16222a;--muted:#55636d;--line:#d6dee4;--accent:#0b5d8f;--soft:#eef2f5;
--fail:#b4161b;--fail-bg:#fde9ea;--warn:#8a5a00;--warn-bg:#fdf1d8;--info:#1f4f99;--info-bg:#e6eefb;--ok:#13703a;--ok-bg:#e3f4e9}
@media(prefers-color-scheme:dark){:root{--page:#0e161c;--panel:#17222a;--ink:#eef3f6;--muted:#a7b6c0;--line:#33434e;--accent:#86c8f0;--soft:#21303a;
--fail:#ffb3b6;--fail-bg:#45191c;--warn:#ffd88f;--warn-bg:#3c2d0c;--info:#bcd4ff;--info-bg:#1a2e4d;--ok:#a8e6bf;--ok-bg:#133420}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
h1,h2,h3,p,ul,ol,figure{margin:0}a{color:var(--accent)}code,pre{font-family:ui-monospace,monospace;font-size:.85rem}code{overflow-wrap:anywhere}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}[hidden]{display:none!important}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.skip{position:absolute;left:1rem;top:-5rem;background:var(--panel);padding:.5rem 1rem}.skip:focus{top:1rem}
.wrap{max-width:68rem;margin:auto;padding:0 clamp(1rem,4vw,2rem)}
.top{background:var(--panel);border-bottom:1px solid var(--line);padding:1.5rem 0}.top h1{font-size:1.6rem;line-height:1.25}.meta{color:var(--muted);margin-top:.3rem}
.totals{display:grid;grid-template-columns:repeat(auto-fit,minmax(11rem,1fr));gap:.8rem;margin-top:1.2rem;padding:0;list-style:none}
.totals li{background:var(--soft);border-radius:10px;padding:.8rem 1rem;border-left:6px solid var(--line)}.totals strong{display:block;font-size:2rem;line-height:1.1}
.totals .fail{border-left-color:var(--fail)}.totals .needs-review{border-left-color:var(--warn)}.totals .advisory{border-left-color:var(--info)}
.ran{margin-top:1rem;color:var(--muted);max-width:80ch}.links{display:flex;flex-wrap:wrap;gap:.5rem;margin-top:1rem}
.links a,button{font:inherit;font-size:.92rem;color:var(--ink);background:var(--soft);border:1px solid var(--line);border-radius:6px;padding:.4rem .8rem;text-decoration:none;cursor:pointer}
.controls{display:flex;flex-wrap:wrap;gap:.5rem;align-items:end;margin:1.5rem 0 1rem}.controls [aria-pressed=true]{background:var(--info-bg);color:var(--info);border-color:var(--info);font-weight:650}
.controls label{display:grid;font-size:.9rem;gap:.2rem;margin-left:auto}.controls input{font:inherit;padding:.35rem .6rem;border:1px solid var(--muted);border-radius:6px;background:var(--panel);color:var(--ink);min-width:15rem}
h2{font-size:1.25rem;margin:2rem 0 .8rem}.issue{background:var(--panel);border:1px solid var(--line);border-radius:12px;margin-bottom:1rem;overflow:hidden}
.issue>header{padding:1rem 1.2rem .4rem}.issue h3{font-size:1.1rem;margin-top:.35rem}.tags{display:flex;flex-wrap:wrap;gap:.35rem .8rem;align-items:center;font-size:.88rem;color:var(--muted)}
.sev{font-weight:700;color:var(--ink)}.sev.Critical,.sev.Serious{color:var(--fail)}
.badge{font-size:.82rem;font-weight:650;border-radius:4px;padding:.05rem .5rem;background:var(--soft)}.badge.fail{background:var(--fail-bg);color:var(--fail)}.badge.needs-review{background:var(--warn-bg);color:var(--warn)}.badge.advisory{background:var(--info-bg);color:var(--info)}
.body{display:grid;grid-template-columns:minmax(0,14rem) minmax(0,1fr);gap:1.2rem;padding:.6rem 1.2rem 1rem}.body:not(:has(.shot)){grid-template-columns:1fr}
.shot img{display:block;max-width:100%;max-height:11rem;border:1px solid var(--line);border-radius:4px;background:#fff}
.facts{display:grid;gap:.5rem;align-content:start;min-width:0}.label{font-weight:650;margin-right:.3rem}.quiet,.note{color:var(--muted);font-size:.92rem}.note{font-style:italic}
.also{list-style:none;padding:0;display:grid;gap:.3rem;font-size:.95rem}
details>summary{cursor:pointer;color:var(--accent);font-size:.95rem}.fix{background:var(--soft);border-radius:8px;padding:.5rem .8rem}.fix ol,.fix ul{padding-left:1.3rem}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:.6rem;margin:.3rem 0;max-height:18rem;overflow:auto}
.places{border-top:1px solid var(--line);padding:.6rem 1.2rem}table{width:100%;border-collapse:collapse;font-size:.9rem;margin-top:.5rem;background:var(--panel)}
th,td{text-align:left;vertical-align:top;border-bottom:1px solid var(--line);padding:.4rem .5rem;overflow-wrap:anywhere}caption{text-align:left;font-weight:650;padding:.4rem 0}
.empty{background:var(--ok-bg);color:var(--ok);border-radius:10px;padding:1rem 1.2rem}
section{margin-bottom:2rem}main{padding-bottom:4rem}
@media(max-width:40rem){.body{grid-template-columns:1fr}.controls label{margin-left:0}}
@media print{.controls,.links,.skip{display:none}details{display:block}}
`;

const client = `
const issues = [...document.querySelectorAll('.issue')];
const buttons = [...document.querySelectorAll('[data-show]')];
const search = document.querySelector('#search');
const status = document.querySelector('#shown');
let chosen = 'all';
function apply() {
  const words = search.value.trim().toLowerCase();
  let shown = 0;
  for (const issue of issues) {
    const match = (chosen === 'all' || issue.dataset.result === chosen) && (!words || issue.textContent.toLowerCase().includes(words));
    issue.hidden = !match;
    if (match) shown++;
  }
  status.textContent = shown + ' of ' + issues.length + ' issues shown';
}
for (const button of buttons) button.addEventListener('click', () => {
  chosen = button.dataset.show;
  for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
  apply();
});
search.addEventListener('input', apply);
`;

// entries: the runs as the detailed report takes them. issues: issueList(entries). overview: the pages table.
export interface IssueReportOptions {
  title: string;
  issues: Issue[];
  entries: RunEntry[];
  overview?: Overview | null;
  details?: string | null;
  workbook?: string | null;
  ran?: string;
  meta?: string;
  restricted?: boolean;
}

export async function writeIssueReport(output: string, { title, issues, entries, overview = null, details = null, workbook = null, ran = "", meta = "", restricted = false }: IssueReportOptions) {
  const totals = issueTotals(issues);
  const raw = entries.reduce((total, { run }) => total + (run.checks ?? []).filter((check: Check) => check.rule).length, 0);
  const pages = overview?.pages?.length ?? new Set(entries.map(({ run }) => run.page ?? run.case)).size;
  const cards: string[] = [];
  for (const [index, issue] of issues.entries()) cards.push(await issueCard(issue, index, { pages, details, restricted }));
  const kinds = ["fail", "needs-review", "advisory", "waived"].filter((kind) => totals.results[kind]);
  const blocked = entries.filter(({ run }) => run.result === "blocked");
  const onPage = (name: string, result: string) => issues.filter((issue) => issue.result === result && issue.pages.includes(name)).length;
  const pagesTable = overview?.pages?.length ? `<section aria-labelledby="pages-title"><h2 id="pages-title">Pages</h2>
    <table><thead><tr><th scope="col">Page</th><th scope="col">Must fix</th><th scope="col">Check by hand</th>${overview.compared ? '<th scope="col">New</th><th scope="col">No longer found</th>' : ""}<th scope="col">Notes</th></tr></thead>
    <tbody>${overview.pages.map((page) => `<tr><th scope="row">${escape(page.name)}${page.title ? `<br><span class="quiet">${escape(page.title)}</span>` : ""}</th><td>${onPage(page.name, "fail")}</td><td>${onPage(page.name, "needs-review")}</td>${overview.compared ? `<td>${page.added ?? "—"}</td><td>${page.gone ?? "—"}</td>` : ""}<td>${page.result === "blocked" ? "Could not be fully tested. See the evidence." : escape([...(page.behavior ?? [])].join(" ")) || "—"}</td></tr>`).join("")}</tbody></table>
    ${overview.untested?.length ? `<details><summary>${plural(overview.untested.length, "page")} found but not tested</summary><ul>${overview.untested.map(({ url, reason }) => `<li>${escape(url)}: ${escape(reason)}</li>`).join("")}</ul></details>` : ""}</section>` : "";
  await writeText(output, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${escape(title)}</title><style>${styles}</style></head>
<body><a class="skip" href="#issues-title">Skip to the issues</a>
<header class="top"><div class="wrap"><h1>${escape(title)}</h1>${meta ? `<p class="meta">${escape(meta)}</p>` : ""}
<ul class="totals">
  <li class="fail"><strong>${totals.results.fail}</strong> ${totals.results.fail === 1 ? "issue" : "issues"} to fix</li>
  <li class="needs-review"><strong>${totals.results["needs-review"]}</strong> to check by hand</li>
  <li class="advisory"><strong>${totals.results.advisory}</strong> best ${totals.results.advisory === 1 ? "practice" : "practices"}</li>
  <li><strong>${pages}</strong> ${pages === 1 ? "page" : "pages"} tested</li>
</ul>
<p class="ran">${escape(`${raw} findings were merged into ${plural(totals.issues, "issue")} at ${plural(totals.places, "place")}: the same element found by several checks, or the same component on several pages or rows, is listed once.${ran ? ` ${ran}` : ""}`)}</p>
${blocked.length ? `<p class="ran"><strong>${plural(blocked.length, "run")} could not finish.</strong> ${escape(blocked.map(({ run }) => `${run.page ?? run.case}: ${(run.errors ?? [])[0] ?? "blocked"}`).join(" "))}</p>` : ""}
<p class="links">${details ? `<a href="${escape(details)}">Full evidence: steps, video, Tab path</a>` : ""}${workbook ? `<a href="${escape(workbook)}" download>Excel</a>` : ""}</p></div></header>
<main class="wrap">
<section aria-labelledby="issues-title"><h2 id="issues-title" tabindex="-1">Issues, worst first</h2>
${issues.length ? `<div class="controls" role="group" aria-label="Show"><button type="button" data-show="all" aria-pressed="true">All ${totals.issues}</button>${kinds.map((kind) => `<button type="button" data-show="${kind}" aria-pressed="false" title="${escape(resultHelp[kind])}">${escape(resultWords[kind])} ${totals.results[kind]}</button>`).join("")}
<label>Search issues<input id="search" type="search" autocomplete="off"></label></div><p id="shown" class="sr-only" role="status"></p>
${cards.join("\n")}` : `<p class="empty">No issues were found. That is not a pass: many checkpoints still need a person. See the full evidence for what was tested.</p><input id="search" type="hidden"><p id="shown" hidden></p>`}
</section>
${pagesTable}
${overview?.notes?.length ? `<section aria-labelledby="notes-title"><h2 id="notes-title">Notes</h2><ul>${overview.notes.map((note) => `<li>${escape(note)}</li>`).join("")}</ul></section>` : ""}
</main>
<script>${issues.length ? client : ""}</script></body></html>\n`);
}
