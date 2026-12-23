// The report a person reads first: each issue once, worst first, with where it is, what a screen reader gets,
// how to fix it, and every place it was found. The full evidence (each page's steps, video, Tab path, raw
// checks) stays in the detailed report beside it.
import { readScreenshot } from "./screenshot.ts";
import { writeText } from "./files.ts";
import { issueTotals } from "./issues.ts";
import type { Issue, Place } from "./issues.ts";
import type { Overview } from "./reporting.ts";
import type { Check, RunEntry } from "./types.ts";
import { speechCheckpoints } from "./speech-rules.ts";
import { categoryIcon, categoryOf, dashboard, dashboardCss, dropdown, filterScript, icon, resultIcon, searchField, severityIcon, issueTypeList, themeCss, viewerHtml, viewerScript, zoomable } from "./report-ui.ts";
import type { DashPanel, IssueType } from "./report-ui.ts";

const htmlEntities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (char) => htmlEntities[char]);
const hidden = (value: unknown) => value == null || value === "" || value === "Restricted evidence";
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export const resultWords: Record<string, string> = { fail: "Must fix", "needs-review": "Check by hand", advisory: "Best practice", waived: "Waived" };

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

// What a screen reader actually said at the element, when a reader run heard it.
function heardWords(check: Check): string[] {
  const value = check.heard ?? check.announcements;
  const words = (Array.isArray(value) ? value : value == null ? [] : [value]).map((item) => (typeof item === "string" ? item : item && typeof item === "object" && "text" in item ? String((item as { text: unknown }).text) : "")).filter((item) => item && !hidden(item));
  return [...new Set(words)].slice(0, 6);
}

const checkpointName = (id: string | null | undefined) => (id ? `${id} ${speechCheckpoints[id]?.title ?? ""}`.trim() : "");

// "button "Save, close", row "Jane", column "Actions"": what it is, then where. A name may hold a comma, so
// the split is at the first place word.
export function elementParts(text: string) {
  const at = text.search(/, (?=(?:row|column|under) ")/);
  return at < 0 ? { what: text, where: "" } : { what: text.slice(0, at), where: text.slice(at + 2) };
}

// The element in a tester's words when the scan described it, with the selector small beneath for developers.
function elementCell(check: Check) {
  const where = selector(check.selector);
  const plain = hidden(check.element) ? "" : String(check.element);
  const code = where ? `<code${plain ? ' class="quiet small"' : ""}>${escape(where)}</code>` : "";
  return plain ? `${escape(plain)}${code ? `<br>${code}` : ""}` : code || "—";
}

// One row per group of places that share markup: twelve rows of one menu button are one line, with the rows
// they are in named, and each place's own selector folded inside it.
async function groupRow(group: Issue["groups"][number], index: number, title: string) {
  const [first] = group.places;
  const { check } = first;
  const where = selector(check.selector);
  const label = hidden(check.element) ? "" : String(check.element);
  const shot = index < 24 ? await image(first, `Place ${index + 1} of ${title}${label || where ? `, ${label || where}` : ""}`) : "";
  const pages = [...new Set(group.places.flatMap((place) => place.pages))];
  const states = [...new Set(group.places.flatMap((place) => place.states))];
  const many = group.places.length > 1;
  // "button with no name, row "A", column "Actions"" for each place: the part after the element's own name differs.
  const rows = many ? group.places.map(({ check: other }) => (hidden(other.element) ? selector(other.selector) : elementParts(String(other.element)).where)).filter(Boolean) : [];
  const element = many
    ? `${label ? escape(elementParts(label).what) : where ? `<code>${escape(where)}</code>` : "—"}<br><span class="quiet small">${group.count} places with the same markup${rows.length ? `: ${escape(rows.slice(0, 4).join("; "))}${rows.length > 4 ? `; and ${rows.length - 4} more` : ""}` : ""}</span>
      <details class="each"><summary class="small">Each place</summary><ol class="small">${group.places.map(({ check: other }) => `<li>${elementCell(other)}</li>`).join("")}</ol></details>`
    : elementCell(check);
  return `<tr><td>${index + 1}</td><td>${shot ? zoomable(shot, `Place ${index + 1}: ${label || where || title}`, "mini") : '<span class="quiet">No picture</span>'}</td><td>${element}${check.component && !hidden(check.component) ? `<br><span class="quiet">in ${escape(check.component)}</span>` : ""}</td>
    <td>${pages.map(escape).join("<br>")}</td><td>${states.length ? states.map(escape).join("<br>") : "—"}</td></tr>`;
}

async function issueCard(issue: Issue, index: number, { pages, details, restricted }: { pages: number; details: string | null; restricted: boolean }) {
  const { lead } = issue;
  const { check } = lead;
  const title = issue.rule?.help ?? issue.id;
  const where = selector(check.selector);
  const shot = await image(lead, `The element with this issue: ${hidden(check.element) ? where || "its place on the page" : check.element}`);
  const said = exposed(check);
  const heard = heardWords(check);
  const summary = firstLine(check.summary);
  const also = lead.also.filter((other) => !hidden(other.summary));
  const pageWords = issue.pages.length === pages ? (pages > 1 ? "on every page tested" : "") : `on ${plural(issue.pages.length, "page")}`;
  const looksAlike = issue.groups.filter((group) => group.count > 1);
  const aiOpinion = issue.ai as { problem?: boolean; confidence?: number; evidence?: string } | null;
  const ai = aiOpinion ? `${aiOpinion.problem === false ? "No problem" : "Problem"}${Number.isFinite(aiOpinion.confidence) ? `, ${Math.round(aiOpinion.confidence! * 100)}% sure` : ""}${aiOpinion.evidence ? `: ${aiOpinion.evidence}` : ""}` : "";
  const review = issue.aiReview?.assertions?.length ? issue.aiReview.assertions.map(({ text, conveyed, reason }) => `${conveyed === false ? "Not conveyed" : "Conveyed"}: ${text}${reason ? ` (${reason})` : ""}`).join(" ") : "";
  const fixCode = issue.suggestedFix;
  const run = lead.runIndex + 1;
  const number = index + 1;
  const category = issueCategory(issue);
  const facts: [string, string][] = [
    ...(where || !hidden(check.element) ? [["Element", elementCell(check)] as [string, string]] : []),
    ...(lead.states.length ? [["Shown after pressing", lead.states.map((name) => `<code>${escape(name)}</code>`).join(" ")] as [string, string]] : []),
    ...(issue.checkpoint ? [["Checkpoint", escape(checkpointName(issue.checkpoint))] as [string, string]] : []),
    ["Found by", escape(issue.foundBy.join(", ") || "the scan")],
    ...also.map((other): [string, string] => [`${other.foundBy ?? "Another check"} also found`, escape(firstLine(other.summary))]),
    ...(ai ? [["AI check", escape(ai)] as [string, string]] : []),
    ...(review ? [["AI second opinion", escape(review)] as [string, string]] : []),
  ];
  const places = [];
  for (const [at, group] of issue.groups.slice(0, 200).entries()) places.push(await groupRow(group, at, title));
  return `<article class="issue ${escape(issue.result)}" id="issue-${number}" data-result="${escape(issue.result)}" data-severity="${escape(issue.severity ?? "")}" data-pages="${escape(issue.pages.join("|"))}" data-found="${escape(issue.foundBy.join("|"))}" data-kind="${escape(issue.id)}" data-category="${escape(category)}" aria-labelledby="issue-${number}-title">
  <header class="issue-head">
    <p class="tags"><span class="badge ${escape(issue.result)}">${resultIcon(issue.result)}<span>${escape(resultWords[issue.result] ?? issue.result)}</span></span>${issue.severity ? `<span class="sev ${escape(issue.severity)}">${severityIcon(issue.severity)} ${escape(issue.severity)}</span>` : ""}
      <span>${icon("pin")} ${plural(issue.count, "place")}${pageWords ? ` ${escape(pageWords)}` : ""}</span><span>${categoryIcon(category)} ${escape(category)}</span></p>
    <h3 id="issue-${number}-title"><span class="num" aria-hidden="true">${number}</span> ${escape(title)}</h3>
  </header>
  <div class="issue-body${shot ? "" : " no-shot"}">
    ${shot ? `<figure class="shot">${zoomable(shot, `${title}${where ? `: ${where}` : ""}`)}<figcaption class="small">The element, outlined in red</figcaption></figure>` : ""}
    <div class="facts">
      ${summary ? `<p class="lead">${escape(summary)}</p>` : ""}
      ${heard.length ? `<p class="speech">${icon("speaker")}<span class="label">Heard</span> ${heard.map((words) => `<q>${escape(words)}</q>`).join(" ")}</p>` : ""}
      ${said ? `<p class="speech">${icon("speaker")}<span class="label">A screen reader gets</span> <code>${escape(said)}</code></p>` : ""}
      ${looksAlike.length ? `<p class="note">${looksAlike.map((group) => `${group.count} places use the same markup`).join(", ")}, so one fix in the shared component covers them.</p>` : ""}
      <dl class="facts-list">${facts.map(([name, value]) => `<dt>${escape(name)}</dt><dd>${value}</dd>`).join("")}</dl>
      ${issue.fix?.length ? `<details class="fix"><summary>${icon("wrench")}How to fix<span class="sr-only">: ${escape(title)}</span></summary><ol>${issue.fix.map((step) => `<li>${escape(step)}</li>`).join("")}</ol>${issue.verify?.length ? `<p class="label">Then check with a screen reader</p><ul>${issue.verify.map((step) => `<li>${escape(step)}</li>`).join("")}</ul>` : ""}</details>` : ""}
      ${fixCode && !restricted ? `<details class="fix"><summary>${icon("code")}Suggested code change${fixCode.verified === true ? " (checked: the rule passes with it)" : ""}<span class="sr-only">: ${escape(title)}</span></summary><p>${escape(fixCode.explanation)}</p>${fixCode.before ? `<p class="label">Now</p><pre tabindex="0" role="region" aria-label="Current code, issue ${number}">${escape(fixCode.before)}</pre>` : ""}<p class="label">Change to</p><pre tabindex="0" role="region" aria-label="Suggested code, issue ${number}">${escape(fixCode.after)}</pre></details>` : ""}
      <p class="links small">${issue.rule?.url ? `<a href="${escape(issue.rule.url)}">${icon("book")} About this rule<span class="sr-only">: ${escape(title)}</span></a>` : ""}${details ? `<a href="${escape(details)}#run-${run}">${icon("file")} Full evidence<span class="sr-only"> for ${escape(title)}</span></a>` : ""}</p>
    </div>
  </div>
  <details class="places"><summary>${icon("pin")}${issue.places.length === 1 ? "Where it is" : `All ${plural(issue.places.length, "place")}`}<span class="sr-only"> for ${escape(title)}</span></summary>
    <div class="table-wrap"><table><caption class="sr-only">Places of issue ${number}, ${escape(title)}</caption><thead><tr><th scope="col">#</th><th scope="col">Picture</th><th scope="col">Element</th><th scope="col">Page</th><th scope="col">Shown after pressing</th></tr></thead>
    <tbody>${places.join("")}</tbody></table></div>${issue.groups.length > 200 ? `<p class="quiet">And ${issue.groups.length - 200} more in the evidence.</p>` : ""}</details>
</article>`;
}

// The kind of problem an issue is, for the sidebar: a reader that heard it puts it with what screen readers said.
const issueCategory = (issue: Issue) => categoryOf({ id: issue.id, checkpoint: issue.checkpoint, foundBy: issue.foundBy.find((tool) => /voiceover|nvda/i.test(tool)) ?? issue.foundBy[0] });

const styles = `
.issue{background:var(--panel);border:1px solid var(--line);border-left:6px solid var(--line-strong);border-radius:12px;margin-bottom:1rem;box-shadow:var(--shadow);scroll-margin-top:1rem}
.issue.fail{border-left-color:var(--fail)}.issue:is(.needs-review,.advisory){border-left-color:var(--warn)}.issue.waived{border-left-style:dashed}
.issue-head{padding:1rem 1.2rem .3rem}.issue h3{font-size:1.1rem;line-height:1.35;margin-top:.45rem;display:flex;gap:.6rem;align-items:baseline}
.num{flex:none;display:inline-grid;place-items:center;min-width:1.7rem;height:1.7rem;border-radius:50%;background:var(--soft);color:var(--muted);font-size:.82rem;font-weight:700}
.tags{display:flex;flex-wrap:wrap;gap:.35rem .8rem;align-items:center;font-size:.86rem;color:var(--muted)}.tags>span{display:inline-flex;align-items:center;gap:.25rem}.speech>.icon{color:var(--info-ink);margin-top:.2rem}.links a{display:inline-flex;align-items:center;gap:.3rem}
.issue-body{display:grid;grid-template-columns:minmax(0,15rem) minmax(0,1fr);gap:1.3rem;padding:.6rem 1.2rem 1rem}.issue-body.no-shot{grid-template-columns:minmax(0,1fr)}
.shot{display:grid;gap:.3rem;align-content:start}
.facts{display:grid;gap:.6rem;align-content:start;min-width:0}.lead{font-size:1rem}.note{color:var(--muted);font-size:.92rem}
.facts-list{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:.3rem 1rem;font-size:.9rem}.facts-list dt{color:var(--muted)}.facts-list dd{margin:0;overflow-wrap:anywhere}
.facts-list code,.places code{background:var(--soft);border-radius:4px;padding:.05rem .3rem}
.fix{background:var(--soft);border-radius:10px;padding:.55rem .9rem}.fix[open]{padding-bottom:.8rem}.fix ol,.fix ul{padding-left:1.3rem;margin-top:.3rem}.fix p{margin-top:.4rem}
.links{display:flex;flex-wrap:wrap;gap:1rem}
.places{border-top:1px solid var(--line);padding:.7rem 1.2rem}.table-wrap{overflow-x:auto}.places table{margin-top:.5rem}
.each{margin-top:.3rem}.each ol{padding-left:1.2rem}.zoom.mini{width:6.5rem}.zoom.mini img{max-height:4.5rem}
main>section+section{margin-top:2.2rem}main>section>h2{font-size:1.25rem;margin-bottom:.8rem}
.summary-note{color:var(--muted);margin-top:.9rem;max-width:80ch}.alert{background:var(--fail-bg);color:var(--fail-ink);border:1px solid #f3b8bc;border-radius:10px;padding:.8rem 1rem;margin-top:.9rem}
.empty{background:var(--pass-bg);color:var(--pass-ink);border:1px solid #a9dcb9;border-radius:12px;padding:1rem 1.2rem}
.notes{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:1rem 1.2rem 1rem 2.4rem;display:grid;gap:.4rem}
.pages-table{border:1px solid var(--line);border-radius:12px;overflow:hidden;box-shadow:var(--shadow)}.pages-table table{margin:0}
@media(max-width:44rem){.issue-body{grid-template-columns:minmax(0,1fr)}.facts-list{grid-template-columns:minmax(0,1fr)}.facts-list dd{margin-bottom:.3rem}}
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
  const pagesTable = overview?.pages?.length ? `<section id="pages" aria-labelledby="pages-title"><h2 id="pages-title" tabindex="-1">Pages</h2>
    <div class="pages-table"><table><caption class="sr-only">Issues on each page</caption><thead><tr><th scope="col">Page</th><th scope="col">Must fix</th><th scope="col">Check by hand</th>${overview.compared ? '<th scope="col">New</th><th scope="col">No longer found</th>' : ""}<th scope="col">Notes</th></tr></thead>
    <tbody>${overview.pages.map((page) => `<tr><th scope="row">${escape(page.name)}${page.title ? `<br><span class="quiet">${escape(page.title)}</span>` : ""}</th><td>${onPage(page.name, "fail")}</td><td>${onPage(page.name, "needs-review")}</td>${overview.compared ? `<td>${page.added ?? "—"}</td><td>${page.gone ?? "—"}</td>` : ""}<td>${page.result === "blocked" ? "Could not be fully tested. See the evidence." : escape([...(page.behavior ?? [])].join(" ")) || "—"}</td></tr>`).join("")}</tbody></table></div>
    ${overview.untested?.length ? `<details><summary>${plural(overview.untested.length, "page")} found but not tested</summary><ul>${overview.untested.map(({ url, reason }) => `<li>${escape(url)}: ${escape(reason)}</li>`).join("")}</ul></details>` : ""}</section>` : "";
  // The sidebar: dropdowns for result, severity, page and the check that found it, and the issue types by kind.
  const count = (values: string[]) => [...values.reduce((map, value) => map.set(value, (map.get(value) ?? 0) + 1), new Map<string, number>())];
  const severityOptions = ["Critical", "Serious", "Moderate", "Minor"].filter((level) => totals.severities[level]).map((level): [string, string] => [level, `${level} (${totals.severities[level]})`]);
  const pageOptions = count(issues.flatMap((issue) => issue.pages)).map(([name, total]): [string, string] => [name, `${name} (${total})`]);
  const foundOptions = count(issues.flatMap((issue) => issue.foundBy)).map(([name, total]): [string, string] => [name, `${name} (${total})`]);
  const typeOf = new Map<string, IssueType>();
  for (const issue of issues) {
    const known = typeOf.get(issue.id);
    if (known) known.count += 1;
    else typeOf.set(issue.id, { kind: issue.id, title: issue.rule?.help ?? issue.id, category: issueCategory(issue), count: 1, result: issue.result });
  }
  const filters = issues.length ? `<div class="side-box"><h2 id="filter-title">${icon("filter")} Filter issues</h2>
    ${searchField("Search issues")}
    ${dropdown("result", "Result", kinds.map((kind): [string, string] => [kind, `${resultWords[kind]} (${totals.results[kind]})`]))}
    ${dropdown("severity", "Severity", severityOptions)}
    ${dropdown("pages", "Page", pageOptions)}
    ${dropdown("found", "Found by", foundOptions)}
    <div class="filter-foot"><p id="shown" role="status"></p><button type="button" id="clear-filters" disabled>${icon("reset")}Clear filters</button></div></div>
    ${issueTypeList([...typeOf.values()], resultWords)}` : "";
  // The dashboard charts, from the same counts as the dropdowns.
  const byCategory = count(issues.map(issueCategory));
  const panels: DashPanel[] = [
    { title: "By result", icon: "pass", key: "result", rows: kinds.map((kind) => ({ value: kind, label: resultWords[kind], count: totals.results[kind], tone: kind, icon: resultIcon(kind) })) },
    { title: "By severity", icon: "review", key: "severity", rows: ["Critical", "Serious", "Moderate", "Minor"].filter((level) => totals.severities[level]).map((level) => ({ value: level, label: level, count: totals.severities[level], tone: level, icon: severityIcon(level) })) },
    { title: "By kind of problem", icon: "tag", key: "category", rows: byCategory.sort(([, a], [, b]) => b - a).map(([name, total]) => ({ value: name, label: name, count: total, icon: categoryIcon(name) })) },
    { title: "Found by", icon: "search", key: "found", rows: count(issues.flatMap((issue) => issue.foundBy)).sort(([, a], [, b]) => b - a).map(([name, total]) => ({ value: name, label: name, count: total, icon: /voiceover|nvda/i.test(name) ? icon("speaker") : "" })) },
    ...(pageOptions.length > 1 ? [{ title: "By page", icon: "file", key: "pages", rows: count(issues.flatMap((issue) => issue.pages)).sort(([, a], [, b]) => b - a).slice(0, 12).map(([name, total]) => ({ value: name, label: name, count: total })) }] : []),
  ];
  const contents = [["summary-title", "Summary"], ...(issues.length ? [["dash-title", "Charts"]] : []), ["issues-title", "Issues", totals.issues], ...(pagesTable ? [["pages-title", "Pages", pages]] : []), ...(overview?.notes?.length ? [["notes-title", "Notes", overview.notes.length]] : [])] as [string, string, number?][];
  await writeText(output, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${escape(title)}</title><style>${themeCss}${dashboardCss}${styles}</style></head>
<body><a class="skip" href="#issues-title">Skip to the issues</a>
<header class="top"><div class="top-inner"><div><p class="eyebrow">Screen reader audit</p><h1>${escape(title)}</h1>${meta ? `<p class="meta">${escape(meta)}</p>` : ""}</div>
<p class="actions">${details ? `<a class="primary" href="${escape(details)}">${icon("file")}Full evidence: steps, video, Tab path</a>` : ""}${workbook ? `<a href="${escape(workbook)}" download>${icon("table")}Excel</a>` : ""}<button type="button" id="export-print">${icon("print")}Print / Save as PDF</button></p></div></header>
<div class="layout">
<aside class="side" aria-label="Filters and issue types">${filters}
<nav class="side-box" aria-labelledby="contents-title"><h2 id="contents-title">${icon("list")} On this page</h2><ul class="contents">${contents.map(([id, name, total]) => `<li><a href="#${id}"><span>${escape(name)}</span>${total === undefined ? "" : ` <span class="count">${total}</span>`}</a></li>`).join("")}</ul></nav></aside>
<main id="main">
<section aria-labelledby="summary-title"><h2 id="summary-title" class="sr-only">Summary</h2>
<ul class="stats">
  <li class="fail">${resultIcon("fail")}<strong>${totals.results.fail}</strong> <span>${totals.results.fail === 1 ? "issue" : "issues"} to fix</span></li>
  <li class="needs-review">${resultIcon("needs-review")}<strong>${totals.results["needs-review"]}</strong> <span>to check by hand</span></li>
  <li class="advisory">${resultIcon("advisory")}<strong>${totals.results.advisory}</strong> <span>best ${totals.results.advisory === 1 ? "practice" : "practices"}</span></li>
  <li>${icon("file")}<strong>${pages}</strong> <span>${pages === 1 ? "page" : "pages"} tested</span></li>
</ul>
<p class="summary-note">${escape(`${plural(totals.issues, "issue")} at ${plural(totals.places, "place")}, from ${plural(raw, "finding")}: an element found by several checks, or one component on several pages or rows, is listed once.${ran ? ` ${ran}` : ""}`)}</p>
${blocked.length ? `<p class="alert"><strong>${plural(blocked.length, "run")} could not finish.</strong> ${escape(blocked.map(({ run }) => `${run.page ?? run.case}: ${(run.errors ?? [])[0] ?? "blocked"}`).join(" "))}</p>` : ""}</section>
${dashboard(panels, "issues")}
<section aria-labelledby="issues-title"><h2 id="issues-title" tabindex="-1">${icon("list")} Issues, worst first</h2>
${issues.length ? `${cards.join("\n")}<p id="no-match" class="empty" hidden>No issue matches these filters. Clear the filters to see all issues.</p>` : `<p class="empty">No issues were found. That is not a pass: many checkpoints still need a person. See the full evidence for what was tested.</p>`}
</section>
${pagesTable}
${overview?.notes?.length ? `<section aria-labelledby="notes-title"><h2 id="notes-title" tabindex="-1">Notes</h2><ul class="notes">${overview.notes.map((note) => `<li>${escape(note)}</li>`).join("")}</ul></section>` : ""}
</main></div>
${viewerHtml}
<script>${issues.length ? filterScript(".issue", ".no-boxes", "issues") : ""}${viewerScript}
document.querySelector('#export-print').addEventListener('click', () => {
  const closed = [...document.querySelectorAll('details:not([open])')];
  closed.forEach((item) => { item.open = true; });
  window.print();
  closed.forEach((item) => { item.open = false; });
});</script></body></html>\n`);
}
