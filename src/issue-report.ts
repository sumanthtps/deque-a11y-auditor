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
import { nearFile, pagesOf, playlistScript, readerName, runStyles, screenshotSection, speechBySelector, speechSection, stepperScript, videoParts, videoSection } from "./report-run.ts";
import { shortClock } from "./video.ts";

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
  // Many selectors (one element found at several places) fold after the first, so the card stays short.
  const all = where.split(", ");
  const shown = all.length > 2 ? `${all[0]}` : where;
  const code = where ? `<code${plain ? ' class="quiet small"' : ""}>${escape(shown)}</code>${all.length > 2 ? `<details class="each"><summary class="small">All ${all.length} selectors</summary><ol class="small">${all.map((item) => `<li><code>${escape(item)}</code></li>`).join("")}</ol></details>` : ""}` : "";
  return plain ? `${escape(plain)}${code ? `<br>${code}` : ""}` : code || "—";
}

// One row per group of places that share markup: twelve rows of one menu button are one line, with the rows
// they are in named, and each place's own selector folded inside it.
async function groupRow(group: Issue["groups"][number], index: number, title: string, spoken: ReturnType<typeof speechBySelector> | null = null) {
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
    <td>${pages.map(escape).join("<br>")}</td><td>${states.length ? states.map(escape).join("<br>") : "—"}</td>${spoken ? `<td class="statement">${escape(statementAt(group.places.map(({ check: other }) => other), spoken)) || '<span class="quiet">Not heard</span>'}</td>` : ""}</tr>`;
}

// The first thing a reader said at any of these elements, whole, for the list of places.
function selectorsOf(checks: Check[]) {
  return checks.flatMap((check) => { try { const list: unknown = JSON.parse(check.selector ?? "[]"); return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : []; } catch { return []; } });
}
function statementAt(checks: Check[], spoken: ReturnType<typeof speechBySelector>) {
  for (const target of selectorsOf(checks)) { const said = spoken.get(target); if (said?.length) return `${said[0].reader}: ${said[0].speech}`; }
  return "";
}

async function issueCard(issue: Issue, index: number, { pages, details, restricted, spoken }: { pages: number; details: string | null; restricted: boolean; spoken: ReturnType<typeof speechBySelector> }) {
  const { lead } = issue;
  const { check } = lead;
  const title = issue.rule?.help ?? issue.id;
  const where = selector(check.selector);
  const shot = await image(lead, `The element with this issue: ${hidden(check.element) ? where || "its place on the page" : check.element}`);
  const said = exposed(check);
  const heard = heardWords(check);
  // What a real screen reader said at this element, whole: at its Tab stop or after it was pressed, at any of its places.
  const selectors = selectorsOf(issue.places.map(({ check: other }) => other));
  const statements = [...new Map(selectors.flatMap((target) => spoken.get(target) ?? []).map((item) => [`${item.when}|${item.speech}`, item])).values()].slice(0, 4);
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
  // Where the problem is, then how it was found. Everything stays on the card; only the fix and the list of
  // places are folded.
  const whereFacts: [string, string][] = [
    ...(where || !hidden(check.element) ? [["Element", elementCell(check)] as [string, string]] : []),
    ...(issue.pages.length && issue.pages.some((name) => !hidden(name)) ? [[issue.pages.length === 1 ? "Page" : "Pages", issue.pages.map((name) => escape(name)).join("<br>")] as [string, string]] : []),
    ...(lead.states.length ? [["Shown after pressing", lead.states.map((name) => `<code>${escape(name)}</code>`).join(" ")] as [string, string]] : []),
  ];
  const evidence: [string, string][] = [
    ["Found by", escape(issue.foundBy.join(", ") || "the scan")],
    ...(issue.checkpoint ? [["Checkpoint", escape(checkpointName(issue.checkpoint))] as [string, string]] : []),
    ...also.map((other): [string, string] => [`${other.foundBy ?? "Another check"} also found`, escape(firstLine(other.summary))]),
    ...(ai ? [["AI check", escape(ai)] as [string, string]] : []),
    ...(review ? [["AI second opinion", escape(review)] as [string, string]] : []),
  ];
  const factList = (label: string, items: [string, string][]) => (items.length ? `<section class="fact-group" aria-label="${escape(label)}, issue ${number}"><h5>${escape(label)}</h5><dl class="facts-list">${items.map(([name, value]) => `<dt>${escape(name)}</dt><dd>${value}</dd>`).join("")}</dl></section>` : "");
  const places = [];
  const anyHeard = issue.places.some(({ check: other }) => selectorsOf([other]).some((target) => spoken.has(target)));
  for (const [at, group] of issue.groups.slice(0, 200).entries()) places.push(await groupRow(group, at, title, anyHeard ? spoken : null));
  return `<article class="issue ${escape(issue.result)}" id="issue-${number}" data-result="${escape(issue.result)}" data-severity="${escape(issue.severity ?? "")}" data-pages="${escape(issue.pages.join("|"))}" data-found="${escape(issue.foundBy.join("|"))}" data-kind="${escape(issue.id)}" data-category="${escape(category)}" aria-labelledby="issue-${number}-title">
  <header class="issue-head">
    <h4 id="issue-${number}-title"><span class="num" aria-hidden="true">${number}</span> <span>${escape(title)}</span></h4>
    <p class="tags"><span class="badge ${escape(issue.result)}">${resultIcon(issue.result)}<span>${escape(resultWords[issue.result] ?? issue.result)}</span></span>${issue.severity ? `<span class="sev ${escape(issue.severity)}">${severityIcon(issue.severity)} ${escape(issue.severity)}</span>` : ""}
      <span>${icon("pin")} ${plural(issue.count, "place")}${pageWords ? ` ${escape(pageWords)}` : ""}</span><span>${categoryIcon(category)} ${escape(category)}</span>${issue.checkpoint ? `<span>${icon("book")} ${escape(issue.checkpoint)}</span>` : ""}</p>
  </header>
  <div class="issue-body${shot ? "" : " no-shot"}">
    ${shot ? `<figure class="shot">${zoomable(shot, `${title}${where ? `: ${where}` : ""}`)}<figcaption class="small">The element, outlined in red. Select to enlarge.</figcaption></figure>` : ""}
    <div class="facts">
      ${summary ? `<p class="lead">${escape(summary)}</p>` : ""}
      ${statements.map((item) => `<p class="said">${icon("speaker")}<span><span class="label">${escape(item.reader)} said ${escape(item.when)}</span><br><q>${escape(item.speech)}</q></span></p>`).join("")}
      ${heard.length && !statements.length ? `<p class="speech heard">${icon("speaker")}<span class="label">Heard</span> ${heard.map((words) => `<q>${escape(words)}</q>`).join(" ")}</p>` : ""}
      ${said ? `<p class="speech">${icon("speaker")}<span class="label">Name and role given to screen readers</span> <code>${escape(said)}</code></p>` : ""}
      ${looksAlike.length ? `<p class="note">${icon("info")} ${looksAlike.map((group) => `${group.count} places use the same markup`).join(", ")}, so one fix in the shared component covers them.</p>` : ""}
      <div class="fact-groups">${factList("Where", whereFacts)}${factList("How it was found", evidence)}</div>
      <div class="fix-row">
      ${issue.fix?.length ? `<details class="fix"><summary>${icon("wrench")}How to fix<span class="sr-only">: ${escape(title)}</span></summary><ol>${issue.fix.map((step) => `<li>${escape(step)}</li>`).join("")}</ol>${issue.verify?.length ? `<p class="label">Then check with a screen reader</p><ul>${issue.verify.map((step) => `<li>${escape(step)}</li>`).join("")}</ul>` : ""}</details>` : ""}
      ${fixCode && !restricted ? `<details class="fix"><summary>${icon("code")}Suggested code change${fixCode.verified === true ? " (checked: the rule passes with it)" : ""}<span class="sr-only">: ${escape(title)}</span></summary><p>${escape(fixCode.explanation)}</p>${fixCode.before ? `<p class="label">Now</p><pre tabindex="0" role="region" aria-label="Current code, issue ${number}">${escape(fixCode.before)}</pre>` : ""}<p class="label">Change to</p><pre tabindex="0" role="region" aria-label="Suggested code, issue ${number}">${escape(fixCode.after)}</pre></details>` : ""}
      </div>
      <p class="links small">${issue.rule?.url ? `<a href="${escape(issue.rule.url)}">${icon("book")} About this rule<span class="sr-only">: ${escape(title)}</span></a>` : ""}${details ? `<a href="${escape(details)}#run-${run}">${icon("file")} Full evidence: steps, video, Tab path<span class="sr-only"> for ${escape(title)}</span></a>` : ""}</p>
    </div>
  </div>
  <details class="places"><summary>${icon("pin")}${issue.places.length === 1 ? "Where it is" : `All ${plural(issue.places.length, "place")}`}<span class="sr-only"> for ${escape(title)}</span></summary>
    <div class="table-wrap"><table><caption class="sr-only">Places of issue ${number}, ${escape(title)}</caption><thead><tr><th scope="col">#</th><th scope="col">Picture</th><th scope="col">Element</th><th scope="col">Page</th><th scope="col">Shown after pressing</th>${anyHeard ? '<th scope="col">What the screen reader said</th>' : ""}</tr></thead>
    <tbody>${places.join("")}</tbody></table></div>${issue.groups.length > 200 ? `<p class="quiet">And ${issue.groups.length - 200} more in the evidence.</p>` : ""}</details>
</article>`;
}

// The kind of problem an issue is, for the sidebar: a reader that heard it puts it with what screen readers said.
const issueCategory = (issue: Issue) => categoryOf({ id: issue.id, checkpoint: issue.checkpoint, foundBy: issue.foundBy.find((tool) => /voiceover|nvda/i.test(tool)) ?? issue.foundBy[0] });

const styles = `
.issue{background:var(--panel);border:1px solid var(--line);border-left:5px solid var(--line-strong);border-radius:12px;margin-bottom:1.1rem;box-shadow:var(--shadow);scroll-margin-top:1rem}
.issue.fail{border-left-color:var(--fail)}.issue:is(.needs-review,.advisory){border-left-color:var(--warn)}.issue.waived{border-left-style:dashed}
.issue-head{padding:1.05rem 1.3rem .2rem}.issue h4{font-size:1.2rem;line-height:1.35;display:flex;gap:.65rem;align-items:baseline}
.num{flex:none;display:inline-grid;place-items:center;min-width:1.75rem;height:1.75rem;border-radius:50%;background:var(--soft);color:var(--ink);font-size:.82rem;font-weight:700}
.tags{display:flex;flex-wrap:wrap;gap:.35rem .9rem;align-items:center;font-size:.86rem;color:var(--muted);margin:.45rem 0 0 2.4rem}.tags>span{display:inline-flex;align-items:center;gap:.25rem}.speech>.icon{color:var(--info-ink);margin-top:.2rem}.links a{display:inline-flex;align-items:center;gap:.3rem}
.issue-body{display:grid;grid-template-columns:minmax(0,16rem) minmax(0,1fr);gap:1.4rem;padding:.8rem 1.3rem 1.1rem}.issue-body.no-shot{grid-template-columns:minmax(0,1fr)}
.shot{display:grid;gap:.3rem;align-content:start}
.facts{display:grid;gap:.75rem;align-content:start;min-width:0}.lead{font-size:1.02rem;font-weight:500}.note{color:var(--muted);font-size:.92rem;display:flex;gap:.4rem;align-items:flex-start}.note .icon{margin-top:.25rem;color:var(--info)}
.speech.heard{background:var(--pass-bg);border-color:#a9dcb9}.speech.heard .label,.speech.heard>.icon{color:var(--pass-ink)}
.fact-groups{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr));gap:.8rem}
.fact-group{border:1px solid var(--line);border-radius:10px;padding:.6rem .8rem;background:#fbfcfd}.fact-group h5{font-size:.78rem;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin-bottom:.35rem}
.facts-list{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:.3rem .9rem;font-size:.9rem}.facts-list dt{color:var(--muted)}.facts-list dd{margin:0;overflow-wrap:anywhere}
.facts-list code,.places code{background:var(--soft);border-radius:4px;padding:.05rem .3rem}
.fix-row{display:grid;gap:.5rem}.fix{background:var(--soft);border-radius:10px;padding:.55rem .9rem}.fix[open]{padding-bottom:.8rem}.fix ol,.fix ul{padding-left:1.3rem;margin-top:.3rem}.fix p{margin-top:.4rem}
.links{display:flex;flex-wrap:wrap;gap:1rem}
.places{border-top:1px solid var(--line);padding:.7rem 1.3rem}.table-wrap{overflow-x:auto}.places table{margin-top:.5rem}.each{margin-top:.3rem}.each ol{padding-left:1.2rem}
.zoom.mini{width:6.5rem}.zoom.mini img{max-height:4.5rem}
main>section+section{margin-top:2rem}main>section>h2{font-size:1.3rem;margin-bottom:.8rem;display:flex;align-items:center;gap:.45rem}main>section>h2 .icon{color:var(--accent)}
.summary-note{color:var(--muted);margin-top:.8rem;max-width:80ch;font-size:.92rem}.alert{background:var(--fail-bg);color:var(--fail-ink);border:1px solid #f3b8bc;border-radius:10px;padding:.8rem 1rem;margin-top:.9rem}
.start{background:var(--panel);border:1px solid #b5cdf3;border-top:4px solid var(--accent);border-radius:12px;padding:1.1rem 1.3rem 1rem;box-shadow:var(--shadow)}
.start>h2{font-size:1.15rem!important;margin-bottom:.5rem!important}.start-lead{font-size:1.05rem}.steps{color:var(--muted);margin:.6rem 0 .2rem;padding-left:1.2rem;display:grid;gap:.15rem}
.index{margin-top:.6rem}.issue-index{display:grid;gap:.15rem;margin-top:.4rem}.issue-index a{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:.7rem;align-items:center;padding:.4rem .5rem;border-radius:8px}
.issue-index .num{min-width:1.5rem;height:1.5rem;font-size:.75rem}.index-title{overflow-wrap:anywhere}.index-meta{color:var(--muted);font-size:.84rem;display:inline-flex;align-items:center;gap:.35rem;white-space:nowrap}.index-meta .dot{margin-top:0}
.issue-group+.issue-group{margin-top:1.8rem}.group-title{font-size:1.05rem;display:flex;align-items:center;gap:.5rem}.group-note{margin:.2rem 0 .8rem}
.empty{background:var(--pass-bg);color:var(--pass-ink);border:1px solid #a9dcb9;border-radius:12px;padding:1rem 1.2rem}
.notes{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:1rem 1.2rem 1rem 2.4rem;display:grid;gap:.4rem}
.pages-table{border:1px solid var(--line);border-radius:12px;overflow:hidden;box-shadow:var(--shadow)}.pages-table table{margin:0}
@media(max-width:44rem){.issue-body{grid-template-columns:minmax(0,1fr)}.facts-list{grid-template-columns:minmax(0,1fr)}.facts-list dd{margin-bottom:.3rem}.tags{margin-left:0}.issue-index a{grid-template-columns:auto minmax(0,1fr)}.index-meta{grid-column:2;white-space:normal}}
@media print{.index{display:none}}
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
  // The ZIP of the Excel file and every screenshot, beside the report.
  bundle?: string | null;
  // What the run kept: A11Y_VIDEO (all, failures or off) and A11Y_SCREENSHOTS (on or off), for the notes.
  media?: { video: string; screenshots: boolean } | null;
}

export async function writeIssueReport(output: string, { title, issues, entries, overview = null, details = null, workbook = null, ran = "", meta = "", restricted = false, bundle = null, media = null }: IssueReportOptions) {
  const runPages = pagesOf(entries);
  const spoken = speechBySelector(entries);
  const totals = issueTotals(issues);
  const raw = entries.reduce((total, { run }) => total + (run.checks ?? []).filter((check: Check) => check.rule).length, 0);
  const pages = overview?.pages?.length ?? new Set(entries.map(({ run }) => run.page ?? run.case)).size;
  const cards: string[] = [];
  for (const [index, issue] of issues.entries()) cards.push(await issueCard(issue, index, { pages, details, restricted, spoken }));
  // The cards under a heading for each result, worst first, each heading saying what to do with them.
  const groupWords: Record<string, string> = {
    fail: "Confirmed problems. Fix these first, worst first.",
    "needs-review": "A script cannot decide these. Open each one and confirm it with a screen reader or by looking.",
    advisory: "Not failures of a checkpoint, but they make the page harder to use.",
    waived: "Accepted on purpose, with the reason and owner on each one.",
  };
  const grouped = ["fail", "needs-review", "advisory", "waived"].map((result) => {
    const inside = issues.map((issue, index) => [issue, index] as const).filter(([issue]) => issue.result === result);
    if (!inside.length) return "";
    return `<section class="issue-group" aria-labelledby="group-${escape(result)}"><h3 class="group-title" id="group-${escape(result)}"><span class="badge ${escape(result)}">${resultIcon(result)}<span>${escape(resultWords[result] ?? result)}</span></span> ${plural(inside.length, "issue")}</h3><p class="quiet small group-note">${escape(groupWords[result] ?? "")}</p>${inside.map(([, index]) => cards[index]).join("\n")}</section>`;
  }).join("\n");
  // Every issue in one list at the top: a way in for someone who opens the report cold. Each row jumps to its card.
  const first = issues[0];
  const startHere = issues.length ? `<section class="start" aria-labelledby="start-title"><h2 id="start-title">${icon("pin")} Start here</h2>
    <p class="start-lead">${first.result === "fail"
      ? `Begin with <a href="#issue-1">issue 1, ${escape(first.rule?.help ?? first.id)}</a>: ${escape([first.severity, plural(first.count, "place")].filter(Boolean).join(", "))}${first.groups.some((group) => group.count > 1) ? ", one fix in a shared component" : ""}.`
      : `Nothing failed outright. Open each issue below and confirm it by hand, starting with <a href="#issue-1">issue 1</a>.`}</p>
    <ol class="steps small"><li><strong>Must fix</strong> issues are confirmed. <strong>Check by hand</strong> issues need a person: a script cannot decide them.</li><li>Each card says what is wrong, what a screen reader heard or gets, where the element is, and how it was found. <strong>How to fix</strong> opens under it.</li><li><strong>Full evidence</strong> has every step, the video and the Tab path. The filters on the left narrow the list.</li></ol>
    <details class="index" open><summary>${icon("list")} All ${plural(issues.length, "issue")} at a glance</summary>
    <ul class="contents issue-index">${issues.map((issue, index) => `<li><a href="#issue-${index + 1}"><span class="num" aria-hidden="true">${index + 1}</span><span class="index-title">${escape(issue.rule?.help ?? issue.id)}</span><span class="index-meta"><span class="dot ${escape(issue.result)}" aria-hidden="true"></span>${escape(resultWords[issue.result] ?? issue.result)}${issue.severity ? `, ${escape(issue.severity)}` : ""}, ${plural(issue.count, "place")}</span></a></li>`).join("")}</ul></details></section>` : "";
  const kinds = ["fail", "needs-review", "advisory", "waived"].filter((kind) => totals.results[kind]);
  const blocked = entries.filter(({ run }) => run.result === "blocked");
  const onPage = (name: string, result: string) => issues.filter((issue) => issue.result === result && issue.pages.includes(name)).length;
  const shotOf = (name: string) => runPages.find((page) => page.name === name)?.scan.run.screenshots?.find((shot) => shot.kind === "page");
  const readOf = (name: string) => runPages.find((page) => page.name === name)?.spoken?.run;
  const pagesTable = overview?.pages?.length ? `<section id="pages" aria-labelledby="pages-title"><h2 id="pages-title" tabindex="-1">${icon("file")} Pages tested</h2>
    <p class="section-note">Each page the run tested, with how many issues are on it. The picture is the page as it loaded.</p>
    <div class="pages-table"><table><caption class="sr-only">Issues on each page</caption><thead><tr><th scope="col">Page</th><th scope="col">Picture</th><th scope="col">Must fix</th><th scope="col">Check by hand</th>${overview.compared ? '<th scope="col">New</th><th scope="col">No longer found</th>' : ""}<th scope="col">Screen reader</th><th scope="col">Notes</th></tr></thead>
    <tbody>${overview.pages.map((page, index) => {
      const shot = shotOf(page.name);
      const reader = readOf(page.name);
      return `<tr id="page-${index + 1}"><th scope="row">${escape(page.name)}${page.title ? `<br><span class="quiet">${escape(page.title)}</span>` : ""}${details ? `<br><a class="small" href="${escape(details)}#run-${index + 1}">Full evidence<span class="sr-only"> for ${escape(page.name)}</span></a>` : ""}</th>
      <td>${shot && nearFile(shot.file) ? zoomable(`<img loading="lazy" src="${escape(nearFile(shot.file))}" alt="${escape(shot.label)}">`, shot.label, "mini") : '<span class="quiet">None</span>'}</td>
      <td>${onPage(page.name, "fail")}</td><td>${onPage(page.name, "needs-review")}</td>${overview.compared ? `<td>${page.added ?? "—"}</td><td>${page.gone ?? "—"}</td>` : ""}
      <td>${reader ? `<a href="#speech-${index + 1}">${escape(readerName(reader))}: ${reader.heard?.length ?? 0} items, ${reader.tabHeard?.length ?? 0} Tab stops</a>` : '<span class="quiet">Not read</span>'}</td>
      <td>${page.result === "blocked" ? "Could not be fully tested. See the evidence." : escape([...(page.behavior ?? [])].join(" ")) || "—"}</td></tr>`;
    }).join("")}</tbody></table></div>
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
  const filters = issues.length ? `<div class="filter-body">
    ${searchField("Search issues")}
    ${dropdown("result", "Result", kinds.map((kind): [string, string] => [kind, `${resultWords[kind]} (${totals.results[kind]})`]))}
    ${dropdown("severity", "Severity", severityOptions)}
    ${dropdown("pages", "Page", pageOptions)}
    ${dropdown("found", "Found by", foundOptions)}
    <div class="filter-foot"><p id="shown" role="status"></p><button type="button" id="clear-filters" disabled>${icon("reset")}Clear filters</button></div></div>` : "";
  const typesBox = issues.length ? issueTypeList([...typeOf.values()], resultWords) : "";
  // The dashboard charts, from the same counts as the dropdowns.
  const byCategory = count(issues.map(issueCategory));
  const panels: DashPanel[] = [
    { title: "By result", icon: "pass", key: "result", rows: kinds.map((kind) => ({ value: kind, label: resultWords[kind], count: totals.results[kind], tone: kind, icon: resultIcon(kind) })) },
    { title: "By severity", icon: "review", key: "severity", rows: ["Critical", "Serious", "Moderate", "Minor"].filter((level) => totals.severities[level]).map((level) => ({ value: level, label: level, count: totals.severities[level], tone: level, icon: severityIcon(level) })) },
    { title: "By kind of problem", icon: "tag", key: "category", rows: byCategory.sort(([, a], [, b]) => b - a).map(([name, total]) => ({ value: name, label: name, count: total, icon: categoryIcon(name) })) },
    { title: "Found by", icon: "search", key: "found", rows: count(issues.flatMap((issue) => issue.foundBy)).sort(([, a], [, b]) => b - a).map(([name, total]) => ({ value: name, label: name, count: total, icon: /voiceover|nvda/i.test(name) ? icon("speaker") : "" })) },
    ...(pageOptions.length > 1 ? [{ title: "By page", icon: "file", key: "pages", rows: count(issues.flatMap((issue) => issue.pages)).sort(([, a], [, b]) => b - a).slice(0, 12).map(([name, total]) => ({ value: name, label: name, count: total })) }] : []),
  ];
  const parts = videoParts(runPages);
  const shots = runPages.reduce((sum, page) => sum + (page.scan.run.screenshots?.length ?? 0) + (page.spoken?.run.screenshots?.length ?? 0), 0);
  const readers = runPages.filter((page) => page.spoken);
  const videoOff = media?.video === "off";
  // The facts of the run in one place, so nobody has to hunt through the notes for them.
  const facts: [string, string][] = [
    ["Screen reader", readers.length ? `<a href="#speech">${escape(readerName(readers[0].spoken!.run))} read ${plural(readers.length, "page")}</a>` : "None on this run"],
    ["Video", parts.length ? `<a href="#video">${plural(parts.length, "part")}, ${shortClock(parts.reduce((sum, part) => sum + part.lengthMs, 0))}</a>` : videoOff ? "Off (A11Y_VIDEO=off)" : "None kept"],
    ["Screenshots", shots ? `<a href="#screenshots">${plural(shots, "picture")} of the run</a>` : media && !media.screenshots ? "Off (A11Y_SCREENSHOTS=off)" : "None kept"],
    ...(details ? [["Every step", `<a href="${escape(details)}">Full evidence</a>: each check, the Tab path, the focus map`] as [string, string]] : []),
    ...(overview?.compared ? [["Since the last run", `${overview.pages.reduce((sum, page) => sum + (page.added ?? 0), 0)} findings new, ${overview.pages.reduce((sum, page) => sum + (page.gone ?? 0), 0)} no longer found`] as [string, string]] : []),
  ];
  // The checkpoints, as BrowserStack's conformance summary lists WCAG criteria: each Deque checkpoint with its worst
  // result across the pages, the issues under it, and the pages it was found on. A checkpoint no check failed still
  // needs a person: silence is not a pass.
  const pointWords: Record<string, string> = { fail: "Failed", "needs-review": "Check by hand", "manual-required": "Needs a person" };
  const pointRank = ["fail", "needs-review", "manual-required"];
  const points = new Map<string, { id: string; title: string; result: string; pages: Set<string> }>();
  for (const { run } of entries) for (const point of run.checkpoints ?? []) {
    if (!speechCheckpoints[point.id]) continue;
    const known = points.get(point.id) ?? { id: point.id, title: speechCheckpoints[point.id].title, result: "manual-required", pages: new Set<string>() };
    const result = pointRank.includes(point.result) ? point.result : "manual-required";
    if (pointRank.indexOf(result) < pointRank.indexOf(known.result)) known.result = result;
    if (result !== "manual-required") known.pages.add(String(run.page ?? run.case ?? ""));
    points.set(point.id, known);
  }
  const byNumber = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
  const pointList = [...points.values()].sort((a, b) => pointRank.indexOf(a.result) - pointRank.indexOf(b.result) || byNumber(a.id, b.id));
  const pointTotals = Object.fromEntries(pointRank.map((result) => [result, pointList.filter((point) => point.result === result).length]));
  const issuesAt = (id: string) => issues.map((issue, index) => [issue, index + 1] as const).filter(([issue]) => issue.checkpoint === id);
  const pointRow = (point: (typeof pointList)[number]) => `<tr><th scope="row">${escape(point.id)} ${escape(point.title)}</th><td><span class="badge ${escape(point.result)}">${resultIcon(point.result === "manual-required" ? "blocked" : point.result)}<span>${escape(pointWords[point.result])}</span></span></td>
    <td>${issuesAt(point.id).map(([issue, number]) => `<a href="#issue-${number}">${number}<span class="sr-only">: ${escape(issue.rule?.help ?? issue.id)}</span></a>`).join(", ") || "—"}</td><td>${[...point.pages].filter(Boolean).map(escape).join("<br>") || "—"}</td></tr>`;
  const pointHead = `<thead><tr><th scope="col">Checkpoint</th><th scope="col">Result</th><th scope="col">Issues</th><th scope="col">Found on</th></tr></thead>`;
  const found = pointList.filter((point) => point.result !== "manual-required");
  const open = pointList.filter((point) => point.result === "manual-required");
  const checkpointsHtml = pointList.length ? `<section id="checkpoints" aria-labelledby="checkpoints-title"><h2 id="checkpoints-title" tabindex="-1">${icon("book")} Checkpoints</h2>
    <p class="section-note">Each Deque checkpoint with its worst result across the pages: ${pointTotals.fail} failed, ${pointTotals["needs-review"]} to check by hand, and ${pointTotals["manual-required"]} that no check found a problem with. Those still need a person, because no problem found is not a pass.</p>
    ${found.length ? `<div class="pages-table"><table><caption class="sr-only">Checkpoints with a problem found</caption>${pointHead}<tbody>${found.map(pointRow).join("")}</tbody></table></div>` : ""}
    ${open.length ? `<details class="open-points"><summary>${plural(open.length, "checkpoint")} that ${open.length === 1 ? "needs" : "need"} a person</summary><div class="pages-table"><table><caption class="sr-only">Checkpoints that need a person</caption>${pointHead}<tbody>${open.map(pointRow).join("")}</tbody></table></div></details>` : ""}</section>` : "";
  // The issues as one table, as BrowserStack's table view, and the shown ones as a CSV file.
  const tableRows = issues.map((issue, index) => {
    const said = statementAt(issue.places.map(({ check: other }) => other), spoken);
    return { number: index + 1, title: issue.rule?.help ?? issue.id, result: resultWords[issue.result] ?? issue.result, severity: issue.severity ?? "", places: issue.count, pages: issue.pages.join("; "), checkpoint: issue.checkpoint ? checkpointName(issue.checkpoint) : "", found: issue.foundBy.join(", "), said };
  });
  const issueTable = issues.length ? `<div class="issue-table" hidden><div class="table-wrap" tabindex="0" role="region" aria-label="Every issue in one table"><table><caption class="sr-only">Every issue in one table</caption><thead><tr><th scope="col">#</th><th scope="col">Issue</th><th scope="col">Result</th><th scope="col">Severity</th><th scope="col">Places</th><th scope="col">Pages</th><th scope="col">Checkpoint</th><th scope="col">Found by</th><th scope="col">What the screen reader said</th></tr></thead>
    <tbody>${tableRows.map((row) => `<tr data-issue="${row.number}"><td>${row.number}</td><td><a href="#issue-${row.number}" class="to-card">${escape(row.title)}</a></td><td>${escape(row.result)}</td><td>${escape(row.severity) || "—"}</td><td>${row.places}</td><td>${escape(row.pages) || "—"}</td><td>${escape(row.checkpoint) || "—"}</td><td>${escape(row.found)}</td><td class="statement">${escape(row.said) || "—"}</td></tr>`).join("")}</tbody></table></div></div>
    <script id="issue-rows" type="application/json">${JSON.stringify(tableRows).replaceAll("<", "\\u003c")}</script>` : "";
  const viewSwitch = issues.length ? `<div class="view-switch" role="group" aria-label="Show the issues as"><button type="button" id="view-cards" aria-pressed="true">${icon("list")}Cards</button><button type="button" id="view-table" aria-pressed="false">${icon("table")}Table</button><button type="button" id="export-csv">${icon("download")}Download shown issues (CSV)</button></div>` : "";
  const overviewHtml = `<section id="overview" aria-labelledby="overview-title"><h2 id="overview-title" tabindex="-1">${icon("info")} Overview</h2>
<ul class="stats">
  <li class="fail">${resultIcon("fail")}<strong>${totals.results.fail}</strong> <span>${totals.results.fail === 1 ? "issue" : "issues"} to fix</span></li>
  <li class="needs-review">${resultIcon("needs-review")}<strong>${totals.results["needs-review"]}</strong> <span>to check by hand</span></li>
  <li class="advisory">${resultIcon("advisory")}<strong>${totals.results.advisory}</strong> <span>best ${totals.results.advisory === 1 ? "practice" : "practices"}</span></li>
  <li>${icon("file")}<strong>${pages}</strong> <span>${pages === 1 ? "page" : "pages"} tested</span></li>
</ul>
<p class="summary-note">${escape(`${plural(totals.issues, "issue")} at ${plural(totals.places, "place")}, from ${plural(raw, "finding")}: an element found by several checks, or one component on several pages or rows, is listed once.${ran ? ` ${ran}` : ""}`)}</p>
${blocked.length ? `<p class="alert"><strong>${plural(blocked.length, "run")} could not finish.</strong> ${escape(blocked.map(({ run }) => `${run.page ?? run.case}: ${(run.errors ?? [])[0] ?? "blocked"}`).join(" "))}</p>` : ""}
<dl class="run-facts">${facts.map(([name, value]) => `<div><dt>${escape(name)}</dt><dd>${value}</dd></div>`).join("")}</dl>
${dashboard(panels, "issues")}</section>`;
  // The panel: every section of the report with its count, the issues by result, and each page under what the reader said.
  const resultLinks = ["fail", "needs-review", "advisory", "waived"].filter((kind) => totals.results[kind]).map((kind) => `<li><a href="#group-${kind}"><span><span class="dot ${kind}" aria-hidden="true"></span>${escape(resultWords[kind])}</span><span class="count">${totals.results[kind]}</span></a></li>`).join("");
  const pageLinks = runPages.length > 1 || readers.length ? runPages.map((page) => `<li><a href="#speech-${page.number}"><span>${escape(page.name)}</span>${page.spoken ? `<span class="count">${page.spoken.run.heard?.length ?? 0}</span>` : ""}</a></li>`).join("") : "";
  const sections: [string, string, string, string | number | null, string][] = [
    ["overview", "Overview", "info", null, ""],
    ...(issues.length ? [["start-title", "Start here", "pin", null, ""] as [string, string, string, null, string]] : []),
    ["issues-title", "Issues", "list", totals.issues, resultLinks ? `<ul class="sub">${resultLinks}</ul>` : ""],
    ...(pointList.length ? [["checkpoints", "Checkpoints", "book", found.length, ""] as [string, string, string, number, string]] : []),
    ...(pagesTable ? [["pages", "Pages tested", "file", pages, ""] as [string, string, string, number, string]] : []),
    ["speech", "What the screen reader said", "speaker", readers.length ? readers.reduce((sum, page) => sum + (page.spoken!.run.heard?.length ?? 0), 0) : null, pageLinks ? `<ul class="sub">${pageLinks}</ul>` : ""],
    ["video", "Video of the whole run", "video", parts.length || null, ""],
    ["screenshots", "Screenshots of the run", "image", shots || null, ""],
    ...(overview?.notes?.length ? [["notes", "Notes and settings", "book", overview.notes.length, ""] as [string, string, string, number, string]] : []),
  ];
  const panel = `<nav class="side-box sections" aria-labelledby="sections-title"><h2 id="sections-title">${icon("list")} Report sections</h2>
    <ul class="contents">${sections.map(([id, name, symbol, total, sub]) => `<li><a href="#${id}" data-section="${id}">${icon(symbol)}<span class="section-name">${escape(name)}</span>${total === null ? "" : `<span class="count">${total}</span>`}</a>${sub}</li>`).join("")}</ul>
    <h3>Files beside this report</h3><ul class="contents files">${details ? `<li><a href="${escape(details)}">${icon("file")}<span class="section-name">Full evidence: every step</span></a></li>` : ""}${workbook ? `<li><a href="${escape(workbook)}" download>${icon("table")}<span class="section-name">Excel</span></a></li>` : ""}${bundle ? `<li><a href="${escape(bundle)}" download>${icon("download")}<span class="section-name">Excel and screenshots (ZIP)</span></a></li>` : ""}</ul></nav>`;
  const filterPanel = filters ? `<details class="side-box filter-panel" open><summary><h2 id="filter-title">${icon("filter")} Filter issues</h2></summary>${filters}</details>` : "";
  await writeText(output, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: 'self' file:; media-src 'self' file: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${escape(title)}</title><style>${themeCss}${dashboardCss}${styles}${runStyles}${panelCss}</style></head>
<body><a class="skip" href="#issues-title">Skip to the issues</a>
<header class="top"><div class="top-inner"><div><p class="eyebrow">Screen reader audit</p><h1>${escape(title)}</h1>${meta ? `<p class="meta">${escape(meta)}</p>` : ""}</div>
<p class="actions">${details ? `<a class="primary" href="${escape(details)}">${icon("file")}Full evidence: every step</a>` : ""}${workbook ? `<a href="${escape(workbook)}" download>${icon("table")}Excel</a>` : ""}<button type="button" id="export-print">${icon("print")}Print / Save as PDF</button></p></div></header>
<div class="layout">
<aside class="side" aria-label="Report sections and filters">${panel}${filterPanel}${typesBox}</aside>
<main id="main">
${overviewHtml}
${startHere}
<section id="issues" aria-labelledby="issues-title"><h2 id="issues-title" tabindex="-1">${icon("list")} Issues, worst first</h2>
${viewSwitch}${issueTable}
${issues.length ? `${grouped}<p id="no-match" class="empty" hidden>No issue matches these filters. Clear the filters to see all issues.</p>` : `<p class="empty">No issues were found. That is not a pass: many checkpoints still need a person. See the full evidence for what was tested.</p>`}
</section>
${checkpointsHtml}
${pagesTable}
${speechSection(runPages)}
${videoSection(parts, { off: videoOff })}
${screenshotSection(runPages, { off: Boolean(media && !media.screenshots) })}
${overview?.notes?.length ? `<section id="notes" aria-labelledby="notes-title"><h2 id="notes-title" tabindex="-1">${icon("book")} Notes and settings</h2><ul class="notes">${overview.notes.map((note) => `<li>${escape(note)}</li>`).join("")}</ul></section>` : ""}
</main></div>
${viewerHtml}
<script>${issues.length ? filterScript(".issue", ".issue-group", "issues") : ""}${viewerScript}${playlistScript}${stepperScript}${sectionScript}${tableScript}
document.querySelector('#export-print').addEventListener('click', () => {
  const closed = [...document.querySelectorAll('details:not([open])')];
  closed.forEach((item) => { item.open = true; });
  for (const image of document.querySelectorAll('img[loading=lazy]')) image.loading = 'eager';
  window.print();
  closed.forEach((item) => { item.open = false; });
});</script></body></html>\n`);
}

// The panel marks the section in view, so a reader always knows where they are in a long report.
const sectionScript = `
(() => {
  const links = [...document.querySelectorAll('.sections a[data-section]')];
  const sections = links.map((link) => [link, document.getElementById(link.dataset.section)?.closest('main > section') ?? document.getElementById(link.dataset.section)]).filter(([, section]) => section);
  let waiting = false;
  function mark() {
    waiting = false;
    let current = sections[0];
    for (const entry of sections) if (entry[1].getBoundingClientRect().top <= 140) current = entry;
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) current = sections.at(-1);
    for (const [link] of sections) { if (link === current?.[0]) link.setAttribute('aria-current', 'true'); else link.removeAttribute('aria-current'); }
  }
  addEventListener('scroll', () => { if (!waiting) { waiting = true; requestAnimationFrame(mark); } }, { passive: true });
  mark();
})();
`;

// Cards or one table; the table and the CSV follow the filters, row for card.
const tableScript = `
(() => {
  const table = document.querySelector('.issue-table');
  if (!table) return;
  const cards = document.querySelector('#issues');
  const groups = [...cards.querySelectorAll('.issue-group')];
  const cardsButton = document.querySelector('#view-cards');
  const tableButton = document.querySelector('#view-table');
  const rows = JSON.parse(document.querySelector('#issue-rows').textContent);
  const shown = () => rows.filter((row) => !document.querySelector('#issue-' + row.number)?.hidden);
  function sync() {
    const visible = new Set(shown().map((row) => String(row.number)));
    for (const row of table.querySelectorAll('tr[data-issue]')) row.hidden = !visible.has(row.dataset.issue);
  }
  function view(asTable) {
    table.hidden = !asTable;
    for (const group of groups) group.classList.toggle('as-table', asTable);
    cardsButton.setAttribute('aria-pressed', String(!asTable));
    tableButton.setAttribute('aria-pressed', String(asTable));
    sync();
  }
  cardsButton.addEventListener('click', () => view(false));
  tableButton.addEventListener('click', () => view(true));
  for (const link of table.querySelectorAll('.to-card')) link.addEventListener('click', () => view(false));
  for (const type of ['input', 'change', 'click']) document.addEventListener(type, () => setTimeout(sync));
  document.querySelector('#export-csv').addEventListener('click', () => {
    const cell = (value) => '"' + String(value ?? '').replace(/"/g, '""') + '"';
    const head = ['Number', 'Issue', 'Result', 'Severity', 'Places', 'Pages', 'Checkpoint', 'Found by', 'What the screen reader said'];
    const lines = [head.map(cell).join(','), ...shown().map((row) => [row.number, row.title, row.result, row.severity, row.places, row.pages, row.checkpoint, row.found, row.said].map(cell).join(','))];
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(['\\ufeff' + lines.join('\\r\\n') + '\\r\\n'], { type: 'text/csv' }));
    link.download = 'issues.csv';
    document.body.append(link);
    link.click();
    link.remove();
  });
})();
`;

const panelCss = `
.view-switch{display:flex;flex-wrap:wrap;gap:.5rem;margin:-.2rem 0 1rem}.view-switch button[aria-pressed=true]{background:var(--accent-bg);border-color:var(--accent);color:var(--info-ink);font-weight:650}
.issue-group.as-table{display:none}.issue-table th,.issue-table td:nth-child(-n+5){white-space:nowrap;overflow-wrap:normal}.issue-table td:nth-child(2){white-space:normal;min-width:13rem}.issue-table td:nth-child(6),.issue-table td:nth-child(7){min-width:9rem}.issue-table td.statement{min-width:20rem}.issue-table{margin-bottom:1.2rem;border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow);background:var(--panel)}.issue-table table{margin:0}
.open-points{margin-top:.8rem}
.sections .contents a{align-items:center;justify-content:flex-start;gap:.5rem}.sections .contents a .icon{color:var(--muted)}.section-name{flex:1;min-width:0}
.sections .contents a[aria-current=true]{background:var(--accent-bg);color:var(--info-ink);font-weight:650;box-shadow:inset 3px 0 0 var(--accent)}.sections .contents a[aria-current=true] .icon{color:var(--accent)}
.sections .sub{list-style:none;padding:0 0 .2rem 1.6rem;font-size:.84rem}.sections .sub a{padding:.15rem .5rem;color:var(--muted)}.sections .sub .dot{display:inline-block;margin:0 .4rem 0 0;vertical-align:.05em}
.sections .files a{color:var(--accent)}
.filter-panel>summary{width:100%}.filter-panel>summary h2{display:inline;font-size:.95rem}.filter-panel[open]>summary{margin-bottom:.6rem}main>section{scroll-margin-top:1rem}
.run-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(13rem,1fr));gap:.6rem;margin:1rem 0}.run-facts>div{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:.55rem .8rem}
.run-facts dt{font-size:.76rem;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);font-weight:650}.run-facts dd{margin:0;font-size:.92rem;overflow-wrap:anywhere}
`;
