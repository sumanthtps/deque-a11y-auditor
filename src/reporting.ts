import { readFile } from "node:fs/promises";
import { evidenceBundle } from "./bundle.ts";
import { readScreenshot, setRedaction } from "./screenshot.ts";
import { messageOf, writeText } from "./files.ts";
import { speechCheckpoints } from "./speech-rules.ts";
import { historyFor, trendChart } from "./history.ts";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { writeFile } from "node:fs/promises";
import { shortClock, webVtt } from "./video.ts";
import { nearFile, readerEvidence, runStyles, stepperScript } from "./report-run.ts";
import { coverageMap, loadAgreement } from "./coverage-map.ts";
import { guidedQuestion, guidedSummary, verdictOf } from "./guided.ts";
import { setupLine } from "./screen-readers.ts";
import { issueList } from "./issues.ts";
import { categoryIcon, categoryOf, dashboard, dashboardCss, dropdown, filterScript, icon, resultIcon, searchField, severityIcon, issueTypeList, themeCss, viewerHtml, viewerScript, zoomable } from "./report-ui.ts";
import type { DashPanel, IssueType } from "./report-ui.ts";
import type { Page } from "playwright";
import type { Check, NavStep, Run, RunEntry, SuggestedFix } from "./types.ts";
import type { Comparison, FindingSummary } from "./compare.ts";
import type { HistoryEntry } from "./history.ts";
import type { Cue } from "./video.ts";
import type { QuickNavLists } from "./quick-nav.ts";

// Which run and which check a guided question belongs to, for the answers the page saves.
type Where = (check: Check) => { run: number; index: number | undefined };
type Steps = Map<number, NavStep>;

// One page in the overview at the top of an auto report.
export interface OverviewPage {
  name: string;
  title?: string | null;
  result?: string;
  failed: number;
  review: number;
  added?: number | null;
  gone?: number | null;
  behavior?: string[];
}

export interface Overview {
  pages: OverviewPage[];
  untested: { url: string; reason: string }[];
  notes: string[];
  compared: boolean;
}

export interface ReportOptions {
  workbook?: string | null;
  overview?: Overview | null;
  history?: HistoryEntry[];
  redact?: boolean;
  comparison?: Comparison | null;
}

type RenderedRun = Awaited<ReturnType<typeof renderRun>>;

const htmlEntities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (value: unknown) => String(value ?? "—").replace(/[&<>"']/g, (char) => htmlEntities[char]);
const json = (value: unknown) => escape(JSON.stringify(value, null, 2));

const resultNames: Record<string, string> = {
  fail: "Failed", "runner-error": "Runner error", "needs-review": "Needs review", advisory: "Best practice", blocked: "Blocked",
  inconclusive: "Inconclusive", pass: "Passed", observed: "Recorded", "manual-required": "Test by hand", "not-tested": "Not tested",
  "scan-complete": "No failures found", "browser-only": "Browser only", incomplete: "Incomplete", waived: "Waived",
};
const ranks = ["fail", "runner-error", "needs-review", "blocked", "inconclusive", "advisory", "waived", "pass", "observed"];
const severities = ["Critical", "Serious", "Moderate", "Minor"];
const rank = (list: string[], value: string | null | undefined) => (list.indexOf(value ?? "") + 1) || list.length + 1;
const resultName = (result: string | undefined) => escape(resultNames[result ?? ""] ?? result?.replaceAll("-", " ") ?? "Unknown");
const badge = (result: string | undefined) => `<span class="badge ${escape(result)}">${resultIcon(result)}<span>${resultName(result)}</span></span>`;
const list = (items: unknown[], tag = "ol") => `<${tag}>${items.map((item) => `<li>${escape(item)}</li>`).join("")}</${tag}>`;

// A button that plays the run's video from the moment a step started.
const watch = (step: NavStep | undefined) => step?.player && typeof step.videoAt === "number" && Number.isFinite(step.videoAt)
  ? ` <button type="button" class="seek" data-player="${escape(step.player)}" data-at="${(step.videoAt / 1000).toFixed(2)}">Watch at ${shortClock(step.videoAt)}<span class="sr-only">, step ${escape(step.number)}</span></button>` : "";

async function embed(source: string, path: string, alt: string) {
  const bytes = await readScreenshot(source, path);
  return `<img decoding="async" alt="${escape(alt)}" src="data:image/png;base64,${bytes.toString("base64")}">`;
}

async function elementFigure(step: NavStep | undefined, source: string) {
  const result = ({ pass: "passed", fail: "failed", observed: "recorded" } as Record<string, string>)[step?.result ?? ""] ?? step?.result?.replaceAll("-", " ");
  if (!step?.elementScreenshot) {
    const reason = step?.elementError ?? step?.screenshotError;
    return `<p class="no-image">${escape(reason ?? "No element image for this step.")}</p>`;
  }
  try {
    // A wide, flat image is unreadable in the side column, so it gets its own row.
    const bytes = await readScreenshot(source, step.elementScreenshot);
    const wide = bytes.readUInt32BE(16) > 480 && bytes.readUInt32BE(16) > bytes.readUInt32BE(20) * 4;
    return `<figure class="element${wide ? " wide" : ""}">${zoomable(await embed(source, step.elementScreenshot, `Element at step ${step.number}, ${result}`), `Element at step ${step.number}, ${result}`)}</figure>`;
  } catch (error) {
    return `<p class="no-image">Element image unavailable. ${escape(messageOf(error))}</p>`;
  }
}

async function viewport(step: NavStep | undefined, source: string) {
  if (!step?.screenshot) return "";
  try {
    return `<figure class="viewport">${zoomable(await embed(source, step.screenshot, `Browser viewport after step ${step.number}`), `Whole viewport at step ${step.number}`)}<figcaption>Whole viewport at step ${escape(step.number)}</figcaption></figure>`;
  } catch (error) {
    return `<p>Viewport image unavailable. ${escape(messageOf(error))}</p>`;
  }
}

// Selectors are stored as JSON arrays. Show them the way a person would type them.
function selectors(value: string | null | undefined): string[] {
  if (!value) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return value ? [value] : [];
  }
  return Array.isArray(parsed) ? parsed.map((entry: unknown) => (Array.isArray(entry) ? entry.join(" >>> ") : String(entry))) : [String(parsed)];
}

const axeAdvice = (check: Check) => String(check.summary ?? "").split("\n").map((line) => line.trim()).filter(Boolean);

let fixCount = 0;
function fixBlock(fix: SuggestedFix | null | undefined, about = "") {
  // Restricted evidence hides the code, so there is nothing to show or copy.
  if (!fix?.after || fix.after === "Restricted evidence") return "";
  const id = `fix-${++fixCount}`;
  // Two findings can share a rule and an element, so the fix number keeps every region name unique.
  const forWhat = about ? ` for ${about}, fix ${fixCount}` : `, fix ${fixCount}`;
  // Closed at first: the same fix often repeats for every place, and the code is long.
  return `<details class="fix"><summary>${icon("code")}Suggested fix${fix.verified === true ? " (checked: the rule passes with it)" : fix.verified === false ? " (checked: the rule still fails)" : ""}<span class="sr-only">${escape(forWhat)}</span></summary><p>${escape(fix.explanation)}</p>
    ${fix.before ? `<p class="where"><span>Now</span></p><pre tabindex="0" role="region" aria-label="Current code${escape(forWhat)}">${escape(fix.before)}</pre>` : ""}
    <p class="where"><span>Change to</span> <button type="button" class="copy" data-copy="${id}" data-about="${escape(about)}">Copy the fix<span class="sr-only">${escape(forWhat)}</span></button></p><pre id="${id}" tabindex="0" role="region" aria-label="Suggested code${escape(forWhat)}">${escape(fix.after)}</pre></details>`;
}

const answerWords: Record<string, string> = { yes: "Yes", no: "No", "not-sure": "Not sure" };
const verdictWords: Record<string, string> = { problem: "a problem to fix", "no-problem": "no problem", "not-sure": "not decided" };

// The answers as icons: a tick for the answer that means no problem, a cross for the one that means a problem, and a
// question mark for Not sure. Which of Yes and No is the tick depends on the question. Each keeps its word for
// screen readers, and a short word under the icon, so the meaning is never the icon or colour alone.
const choiceLook = (value: string, problemIf: string) => (value === "not-sure" ? "unsure" : value === problemIf ? "problem" : "ok");
const choiceOrder = (problemIf: string) => ["yes", "no", "not-sure"].sort((a, b) => ["ok", "problem", "unsure"].indexOf(choiceLook(a, problemIf)) - ["ok", "problem", "unsure"].indexOf(choiceLook(b, problemIf)));
const choiceMeaning = (value: string, problemIf: string) => ({ ok: "no problem", problem: "a problem to fix", unsure: "not decided" } as Record<string, string>)[choiceLook(value, problemIf)];
const choiceShort = (value: string, problemIf: string) => (value === "not-sure" ? "Not sure" : `${choiceLook(value, problemIf) === "ok" ? "Fine" : "Problem"} (${answerWords[value]})`);

// A guided check: a yes or no question for a finding that a person must decide, saved on the finding.
function guidedBlock(check: Check, where: ReturnType<Where> | undefined) {
  const ask = guidedQuestion(check);
  if (!ask || !where) return "";
  const { run, index } = where;
  const name = `guided-${run}-${index}`;
  const saved = check.guided?.answer ? check.guided : null;
  const said = saved?.answer ? `Answered ${answerWords[saved.answer] ?? saved.answer}${saved.answeredAt ? ` on ${saved.answeredAt.slice(0, 10)}` : ""}: ${verdictWords[verdictOf(saved.answer, saved.problemIf ?? ask.problemIf) ?? ""]}.` : "Not answered yet.";
  return `<fieldset class="guided" data-run="${run}" data-check="${index}" data-problem-if="${escape(ask.problemIf)}" data-question="${escape(ask.question)}">
    <legend>${icon("question")}Guided check: ${escape(ask.question)}</legend>
    ${ask.hint ? `<p class="quiet">${escape(ask.hint)}</p>` : ""}
    <div class="choices">${choiceOrder(ask.problemIf).map((value) => `<label class="choice ${choiceLook(value, ask.problemIf)}" title="${escape(choiceMeaning(value, ask.problemIf))}"><input type="radio" name="${name}" value="${value}"${saved?.answer === value ? " checked" : ""}>${icon(choiceLook(value, ask.problemIf) === "ok" ? "check" : choiceLook(value, ask.problemIf) === "problem" ? "cross" : "question")}<span class="sr-only">${answerWords[value]}, ${escape(choiceMeaning(value, ask.problemIf))}</span><span class="choice-word" aria-hidden="true">${escape(choiceShort(value, ask.problemIf))}</span></label>`).join("")}</div>
    <label class="note">Note (optional)<input type="text" id="${name}-note" autocomplete="off" value="${saved?.note ? escape(saved.note) : ""}"></label>
    <p class="answer quiet">${escape(said)}</p>
  </fieldset>`;
}

// What the sidebar filters on: result, severity, the rule and its kind of problem, the run and the check that found it.
const filterData = (check: Check | null, result: string | undefined, run: string) => ` data-result="${escape(result)}" data-run="${escape(run)}"${check ? ` data-severity="${escape(check.rule?.severity ?? "")}" data-kind="${escape(check.id)}" data-category="${escape(categoryOf(check))}" data-found="${escape(check.foundBy ?? "")}"` : ""}`;

async function renderInstance(check: Check, step: NavStep | undefined, source: string, shared: string[] | null, where: Where, run: string) {
  const targets = selectors(check.selector);
  const axe = check.foundBy === "axe-core";
  const [lead, ...details] = shared ? [] : axe ? axeAdvice(check) : [check.summary];
  return `<li class="instance ${escape(check.result)}"${filterData(check, check.result, run)}>
    ${await elementFigure(step, source)}
    <div class="facts">
      <p class="summary">${badge(check.result)}${check.change === "new" ? '<span class="badge new">New</span>' : ""}${check.ai ? '<span class="badge new">AI finding</span>' : ""}${lead ? ` ${escape(lead)}` : ""}${watch(step)}</p>
      ${details.length ? list(details, "ul") : ""}
      ${check.element && check.element !== "Restricted evidence" ? `<p class="where"><span>Element</span> ${escape(check.element)}</p>` : ""}
      ${targets.length ? `<p class="where"><span>${check.element && check.element !== "Restricted evidence" ? "Code" : axe && targets.length > 1 ? "Element inside frames" : targets.length > 1 ? "Elements" : "Element"}</span> ${targets.map((target) => `<code>${escape(target)}</code>`).join(" ")}</p>` : ""}
      ${check.state ? `<p class="where"><span>Shown after pressing</span> ${(check.states ?? [check.state]).map((name) => `<code>${escape(name)}</code>`).join(" ")}</p>` : ""}
      ${check.pages ? `<p class="where"><span>Found on ${check.pages.length} pages</span> ${check.pages.map((name) => `<code>${escape(name)}</code>`).join(" ")}</p>` : ""}
      ${check.frame ? `<p class="where"><span>Embedded frame</span> <code>${escape(check.frame)}</code></p>` : ""}
      ${check.waived ? `<p class="where"><span>Waived</span> ${escape(check.waived.reason)}${check.waived.owner ? ` (${escape(check.waived.owner)})` : ""}${check.waived.expires ? `, until ${escape(check.waived.expires)}` : ""}. It was ${escape(String(check.waived.was).replaceAll("-", " "))}.</p>` : ""}
      ${check.expiredWaiver ? `<p class="where"><span>Waiver ended</span> ${escape(check.expiredWaiver.reason)}, ended ${escape(check.expiredWaiver.expires)}.</p>` : ""}
      ${check.component ? `<p class="where"><span>Part of</span> ${escape(check.component)}${(check.pages?.length ?? 0) > 1 ? `, shared by ${check.pages?.length} pages: fix it once` : ""}</p>` : ""}
      ${fixBlock(check.suggestedFix, [check.id, targets[0]].filter(Boolean).join(" on "))}
      ${guidedBlock(check, where?.(check))}
      ${computedOf(check)?.role ? `<p class="where"><span>Exposed as</span> <code>${escape(computedOf(check)?.name || "no name")}, ${escape(computedOf(check)?.role)}</code> (computed by the browser, not captured speech)</p>` : ""}
      ${check.sourceCode || step?.screenshot ? `<details><summary>${icon("code")}Source${step?.screenshot ? " and whole page" : ""}, step ${escape(check.step)}</summary>${check.sourceCode ? `<pre tabindex="0" role="region" aria-label="Source at step ${escape(check.step)}">${escape(check.sourceCode)}</pre>` : ""}${await viewport(step, source)}</details>` : ""}
    </div>
  </li>`;
}

// The name and role the browser computed for the element, when a check recorded them.
const computedOf = (check: Check) => check.computed as { name?: string; role?: string } | null | undefined;

async function renderRule(checks: Check[], steps: Steps, source: string, where: Where, run: string) {
  const [first] = checks;
  const rule = first.rule ?? { id: first.id };
  // Advice that is identical for every element is shown once.
  const shared = first.foundBy === "axe-core" && checks.every((check: Check) => check.summary === first.summary) ? axeAdvice(first) : null;
  const items = await Promise.all(checks.map((check: Check) => renderInstance(check, steps.get(Number(check.step)), source, shared, where, run)));
  const ruleUrl = typeof rule.url === "string" ? rule.url : "";
  const link = /^https?:/.test(ruleUrl) ? `<a href="${escape(ruleUrl)}">${icon("book")} About this requirement<span class="sr-only">: ${escape(rule.help)}</span></a>` : "";
  return `<article class="rule">
    <header><p class="tags">${rule.severity ? `<span class="severity ${escape(rule.severity)}">${severityIcon(rule.severity)} ${escape(rule.severity)}</span>` : ""}<span>${icon("pin")} ${checks.length} ${checks.length === 1 ? "place" : "places"}</span><span>${categoryIcon(categoryOf(first))} ${escape(categoryOf(first))}</span><code>${escape(first.id)}</code>${link}</p><h4>${escape(rule.help)}</h4></header>
    ${first.fix ? `<div class="guidance"><div><h5>${icon("wrench")} How to fix</h5>${list(asList(first.fix))}</div><div><h5>${icon("speaker")} Check with a screen reader</h5>${list(asList(first.verify), "ul")}</div></div>` : ""}
    ${shared?.length ? `<div class="guidance"><div><h5>${escape(shared[0])}</h5>${list(shared.slice(1), "ul")}</div></div>` : ""}
    <ol class="instances">${items.slice(0, 3).join("")}</ol>
    ${items.length > 3 ? `<details class="more"><summary>${icon("list")}Show ${items.length - 3} more of the same</summary><ol class="instances" start="4">${items.slice(3).join("")}</ol></details>` : ""}
  </article>`;
}

// Fix and verify steps are a list in each rule, or one sentence in older evidence.
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : value == null ? [] : [value]);

function bucket<T, K>(items: T[], key: (item: T) => K): [K, T[]][] {
  const groups = new Map<K, T[]>();
  for (const item of items) groups.set(key(item), [...groups.get(key(item)) ?? [], item]);
  return [...groups];
}
const worst = (checks: Check[]) => Math.min(...checks.map((check: Check) => rank(ranks, check.result) * 10 + rank(severities, check.rule?.severity)));

// One entry of a run's table of contents.
interface ContentsItem {
  anchor: string;
  title: string;
  count: number;
  result?: string;
}

async function renderFindings(findings: Check[], steps: Steps, source: string, prefix: string, where: Where) {
  const groups = bucket(findings, (check: Check) => check.checkpoint ?? "other").sort(([, a], [, b]) => worst(a) - worst(b));
  const contents: ContentsItem[] = [];
  const sections = await Promise.all(groups.map(async ([id, checks], index) => {
    const title = id === "other" ? "Other accessibility rules" : `${id} ${speechCheckpoints[id]?.title ?? ""}`;
    const anchor = `${prefix}-group-${index + 1}`;
    const [result] = checks.map((check: Check) => check.result).sort((a, b) => rank(ranks, a) - rank(ranks, b));
    contents[index] = { anchor, title, count: checks.length, result };
    const rules = bucket(checks, (check: Check) => check.id).sort(([, a], [, b]) => worst(a) - worst(b));
    const cards = await Promise.all(rules.map(([, same]) => renderRule(same, steps, source, where, prefix)));
    return `<section class="group" id="${anchor}" aria-labelledby="${anchor}-title"><h3 id="${anchor}-title" tabindex="-1">${escape(title)}</h3>${cards.join("")}</section>`;
  }));
  return { contents, html: sections.join("\n") };
}

function plain(value: unknown): string {
  if (value == null || value === "") return "None";
  if (Array.isArray(value)) return value.length ? value.map(plain).join(" / ") : "None";
  if (typeof value === "object") return Object.entries(value).map(([key, entry]) => `${key}: ${plain(entry)}`).join("; ");
  return String(value);
}

function renderCheck(check: Check, titles: Map<string, string>) {
  const { id, result, step: _step, key: _key, ...details } = check;
  const rows = [
    ["Expected", details.expected], ["Found", details.actual], ["Heard", details.announcements?.length ? details.announcements : undefined],
    ["Message", details.messageText], ["Exposed as", details.accessibleSnapshot], ["Element", details.selector], ["Why", details.reason],
  ].filter(([, value]) => value !== undefined && value !== null);
  return `<div class="check"><p class="summary">${badge(result)}${check.change === "new" ? '<span class="badge new">New</span>' : ""} <strong>${escape(id)}</strong> ${escape(titles.get(id) ?? "")}</p>
    ${rows.length ? `<dl>${rows.map(([name, value]) => `<dt>${name}</dt><dd>${escape(plain(value))}</dd>`).join("")}</dl>` : ""}
    <details><summary>Raw evidence<span class="sr-only"> for ${escape(id)}, step ${escape(check.step)}</span></summary><pre tabindex="0" role="region" aria-label="Raw evidence for ${escape(id)}, step ${escape(check.step)}">${json(details)}</pre></details></div>`;
}

async function renderStep(step: NavStep, checks: Check[], source: string, titles: Map<string, string>, run: string) {
  const open = step.result === "fail" || step.result === "runner-error";
  return `<li class="step ${escape(step.result)}"${filterData(null, step.result, run)}>
    ${await elementFigure(step, source)}
    <div class="facts">
      <p class="summary">${badge(step.result)} <strong>Step ${escape(step.number)} · ${escape(step.key)}</strong> <span class="quiet">${escape(step.durationMs)} ms</span>${watch(step)}</p>
      <p class="where"><span>Focus</span> <code>${escape(step.before ?? "start")}</code> to <code>${escape(step.after ?? "none")}</code></p>
      ${step.error ? `<p>${escape(step.error)}</p>` : ""}
      <details ${open ? "open" : ""}><summary>${icon("list")}Checks (${checks.length})<span class="sr-only"> at step ${escape(step.number)}</span></summary>${checks.map((check: Check) => renderCheck(check, titles)).join("")}${await viewport(step, source)}</details>
    </div>
  </li>`;
}

async function renderStop(step: NavStep, check: Check | undefined, source: string, run: string) {
  return `<li class="stop observed"${filterData(null, "observed", run)}>${await elementFigure(step, source)}<p><strong>${escape(step.key)}</strong> <code>${escape(step.after ?? "")}</code></p>
    ${check?.accessibleSnapshot ? `<p class="quiet">${escape(check.accessibleSnapshot.split("\n")[0].replace(/^- /, ""))}</p>` : ""}</li>`;
}

// The summary at the top of each run: each tested checkpoint's result, and the findings by result and severity.
function scoreCards(run: Run, findings: Check[], label = "Summary") {
  const tested = (run.checkpoints ?? []).filter(({ result }) => !["not-tested", "manual-required"].includes(result));
  const byResult = ["fail", "needs-review", "advisory"].map((result): [string, number] => [result, findings.filter((check: Check) => check.result === result).length]).filter(([, count]) => count);
  const bySeverity = ["Critical", "Serious", "Moderate", "Minor"].map((level): [string, number] => [level, findings.filter((check: Check) => check.rule?.severity === level).length]).filter(([, count]) => count);
  if (!tested.length && !byResult.length) return "";
  const passed = tested.filter(({ result }) => result === "pass").length;
  return `<section class="scores" aria-label="${escape(label)}"><div class="score-main"><p class="big">${passed} of ${tested.length}</p><p>tested checkpoints passed</p></div>
    ${tested.length ? `<ul class="score-list">${tested.map(({ id, title, result }) => `<li>${badge(result)} <span>${escape(id)} ${escape(title)}</span></li>`).join("")}</ul>` : ""}
    ${byResult.length ? `<ul class="score-list">${byResult.map(([result, count]) => `<li>${badge(result)} <span>${count} ${count === 1 ? "finding" : "findings"}</span></li>`).join("")}${bySeverity.map(([level, count]) => `<li><span class="severity ${escape(level)}">${escape(level)}</span> <span>${count}</span></li>`).join("")}</ul>` : ""}</section>`;
}

// The run's video, with captions of what the reader said and a chapter for each step. The video file
// stays beside the report; captions are embedded, so they work wherever the video plays.
function videoSection(run: Run, source: string, prefix: string, outputDir: string) {
  const video = run.video;
  if (!video?.file) return "";
  const near = (file: string) => relative(outputDir, resolve(dirname(source), file)).split(sep).join("/");
  const file = near(video.file);
  const vtt = (cues: Cue[]) => `data:text/vtt;base64,${Buffer.from(webVtt(cues)).toString("base64")}`;
  const seek = (at: number) => `<button type="button" class="seek" data-player="${prefix}-player" data-at="${(at / 1000).toFixed(2)}">${shortClock(at)}</button>`;
  // A journey pairs each step with what was heard; a scan lists its phases with what was found in each.
  const moments: (Cue & { chapter?: boolean; caption?: string })[] = video.byStep === false
    ? ([...(video.chapters ?? []).map((cue) => ({ ...cue, chapter: true })), ...(video.captions ?? [])] as (Cue & { chapter?: boolean })[]).sort((a, b) => a.start - b.start || Number(b.chapter ?? false) - Number(a.chapter ?? false))
    : (video.chapters ?? []).map((cue, number) => ({ ...cue, caption: video.captions?.[number]?.text }));
  const items = moments.slice(0, 400).map((cue) => `<li${cue.chapter ? ' class="phase"' : ""}>${seek(cue.start)} <span>${cue.chapter ? `<strong>${escape(cue.text)}</strong>` : escape(cue.text)}</span>${cue.caption ? `<span class="quiet"> ${escape(cue.caption)}</span>` : ""}</li>`).join("");
  const megabytes = (video.bytes / 1048576).toFixed(1);
  return `<section class="group" id="${prefix}-video"><h3 tabindex="-1">Video of the run</h3>
    <video id="${prefix}-player" controls preload="metadata" width="${escape(video.size?.width ?? 960)}" height="${escape(video.size?.height ?? 540)}" aria-describedby="${prefix}-video-note">
      <source src="${escape(file)}" type="video/webm">
      <track kind="captions" srclang="en" label="What the screen reader said" default src="${vtt(video.captions ?? [])}">
      <track kind="chapters" srclang="en" label="Steps" src="${vtt(video.chapters ?? [])}">
      <p>This browser cannot play the video. <a href="${escape(file)}">Download the video</a>.</p>
    </video>
    <p id="${prefix}-video-note" class="quiet">${shortClock(video.lengthMs)} long, ${megabytes} MB. Captions show what the screen reader said at each step.${video.blurred ? " The page is blurred, as the screenshots are pixelated." : ""} The video is the file <code>${escape(file)}</code> beside this report: keep them together.</p>
    ${items ? `<details open><summary>What happens in the video (${moments.length})</summary><ol class="transcript">${items}</ol></details>` : ""}</section>`;
}

async function renderRun({ run, source }: RunEntry, index: number, history: HistoryEntry[] = [], outputDir = ".") {
  const prefix = `run-${index + 1}`;
  const player = run.video?.file ? `${prefix}-player` : null;
  const navigation = (run.navigation ?? []).map((step: NavStep) => (player && Number.isFinite(step.videoAt) ? { ...step, player } : step));
  const checks = run.checks ?? [];
  const steps: Steps = new Map(navigation.map((step: NavStep) => [step.number, step]));
  const titles = new Map((run.checkpoints ?? []).map(({ id, title }) => [id, title]));
  // Discovery findings carry their rule. Journey checks belong to a step.
  const findings = checks.filter((check: Check) => check.rule);
  // Findings from discovery stand for their step. Sequence and vision findings sit beside a journey step instead.
  const taken = new Set(findings.filter((check: Check) => !check.journeyStep).map((check: Check) => check.step));
  const others = navigation.filter((step: NavStep) => !taken.has(step.number));
  const stops = others.filter((step: NavStep) => step.result === "observed");
  const journey = others.filter((step: NavStep) => step.result !== "observed");
  const checksAt = (step: NavStep) => checks.filter((check: Check) => check.step === step.number && !check.rule);
  const pending = checks.filter((check: Check) => !check.rule && !steps.has(Number(check.step)));
  const trend = trendChart(historyFor(history, run));
  const lists = run.quickNav && typeof run.quickNav === "object" ? run.quickNav as QuickNavLists : null;
  const listTable = (caption: string, rows: unknown[][], headers: string[]) => rows.length ? `<details><summary>${escape(caption)} (${rows.length})</summary><table><caption>${escape(caption)}</caption><thead><tr>${headers.map((name) => `<th scope="col">${escape(name)}</th>`).join("")}</tr></thead><tbody>${rows.slice(0, 200).map((row) => `<tr>${row.map((cell) => `<td>${escape(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table></details>` : `<p>${escape(caption)}: none.</p>`;
  const quickNav = lists ? `<section class="group" id="${prefix}-lists"><h3 tabindex="-1">Screen reader lists</h3><p class="quiet">What VoiceOver's rotor and NVDA's elements list show for this page, out of context.</p>
    ${listTable("Headings", lists.headings.map((item) => [`Level ${item.level}`, item.text || "(empty)"]), ["Level", "Text"])}
    ${listTable("Links", lists.links.map((item) => [item.text || "(no name)", item.href ?? ""]), ["Name", "Goes to"])}
    ${listTable("Form fields", lists.fields.map((item) => [item.text || "(no name)", item.role]), ["Name", "Role"])}
    ${listTable("Landmarks", lists.landmarks.map((item) => [item.role, item.text || ""]), ["Role", "Name"])}</section>` : "";
  const maps = run.focusMap ?? [];
  const mapsHtml = (await Promise.all(maps.map(async (segment) => {
    const where = segment.dialog ? `with the dialog "${segment.dialog}" open` : segment.url ? `at ${segment.url}` : "";
    const steps = segment.steps.length > 1 ? `steps ${segment.steps[0]} to ${segment.steps.at(-1)}` : `step ${segment.steps[0]}`;
    try {
      return `<figure class="focus-map">${zoomable(await embed(source, segment.image, `Focus order map ${segment.segment}: ${steps}, numbered in the order focus moved`), `Focus order map ${segment.segment}, ${steps}`)}<figcaption>Map ${escape(segment.segment)}, ${escape(steps)} ${escape(where)}. Numbers show the order focus moved; red marks a move that runs against the page layout.</figcaption></figure>`;
    } catch {
      return "";
    }
  }))).join("");
  const positions = new Map(checks.map((check: Check, position): [Check, number] => [check, position]));
  const { contents, html } = await renderFindings(findings, steps, source, prefix, (check: Check) => ({ run: index, index: positions.get(check) }));
  if (trend) contents.unshift({ anchor: `${prefix}-trend`, title: "Trend", count: historyFor(history, run).length });
  const journeyHtml = (await Promise.all(journey.map((step: NavStep) => renderStep(step, checksAt(step), source, titles, prefix)))).join("");
  const stopsHtml = (await Promise.all(stops.map((step: NavStep) => renderStop(step, checksAt(step)[0], source, prefix)))).join("");
  const coverage = run.checkpoints ?? [];
  const manual = coverage.filter(({ result }) => ["manual-required", "not-tested"].includes(result)).length;
  const videoHtml = videoSection(run, source, prefix, outputDir);
  // The other windows of the run (presses, the screen reader) and the pictures taken along the way, as files beside the report.
  const clips = (run.clips ?? []).filter((clip) => nearFile(clip.file));
  const clipsHtml = clips.length ? `<section class="group" id="${prefix}-clips"><h3 tabindex="-1">More video of this run</h3><ul class="clips">${clips.map((clip) => `<li><p><strong>${escape(clip.label)}</strong> <span class="quiet small">${shortClock(clip.lengthMs)}, ${(clip.bytes / 1048576).toFixed(1)} MB</span></p><video controls preload="metadata" width="640" src="${escape(nearFile(clip.file))}"></video>${clip.chapters.length > 1 ? `<ol class="small">${clip.chapters.map((chapter) => `<li>${shortClock(chapter.start)} ${escape(chapter.text)}</li>`).join("")}</ol>` : ""}</li>`).join("")}</ul></section>` : "";
  const shots = (run.screenshots ?? []).filter((shot) => nearFile(shot.file) && shot.kind !== "reading");
  const shotsHtml = shots.length ? `<section class="group" id="${prefix}-shots"><h3 tabindex="-1">Screenshots of this run</h3><ul class="gallery">${shots.map((shot) => `<li><figure>${zoomable(`<img loading="lazy" src="${escape(nearFile(shot.file))}" alt="${escape(shot.label)}">`, shot.label)}<figcaption>${escape(shot.label)}</figcaption></figure></li>`).join("")}</ul></section>` : "";
  if (clips.length) contents.push({ anchor: `${prefix}-clips`, title: "More video", count: clips.length });
  if (shots.length) contents.push({ anchor: `${prefix}-shots`, title: "Screenshots", count: shots.length });
  if (videoHtml) contents.push({ anchor: `${prefix}-video`, title: "Video of the run", count: run.video?.chapters?.length ?? 0 });
  if (journey.length) contents.push({ anchor: `${prefix}-journey`, title: "Keyboard journey", count: journey.length });
  if (stops.length) contents.push({ anchor: `${prefix}-stops`, title: "Keyboard path", count: stops.length });
  if (maps.length) contents.push({ anchor: `${prefix}-map`, title: "Focus order map", count: maps.length });
  if (lists) contents.push({ anchor: `${prefix}-lists`, title: "Screen reader lists", count: lists.headings.length + lists.links.length + lists.fields.length + lists.landmarks.length });
  const heard = Array.isArray(run.heard) ? run.heard as { text: string; jump?: boolean }[] : [];
  if (heard.length || run.tabHeard?.length) contents.push({ anchor: `${prefix}-heard`, title: `What ${run.screenReader === "nvda" ? "NVDA" : "VoiceOver"} said`, count: heard.length + (run.tabHeard?.length ?? 0) });
  contents.push({ anchor: `${prefix}-coverage`, title: "Checkpoint coverage", count: coverage.length });
  // Runs of one journey share a title, so the landmark name carries the run number too.
  const body = `<section class="run" id="${prefix}" aria-label="${escape(run.case)}, run ${index + 1}">
    <header class="run-head"><h2 id="${prefix}-title">${escape(run.case)}</h2> ${badge(run.result)}
      <p class="meta">${[run.target, run.role, run.readerSetup ? setupLine(run.readerSetup) : run.screenReader, run.browser, run.startedAt && `${run.startedAt.slice(0, 16).replace("T", " ")} UTC`].filter(Boolean).map(escape).join(" · ")}</p>
      ${scoreCards(run, findings, `Summary of ${run.case}, run ${index + 1}`)}
      ${run.fault ? `<p>Injected fixture fault: ${escape(run.fault)}</p>` : ""}
      ${run.errors?.length ? `<div class="alert"><h3>The run had errors</h3>${list(run.errors, "ul")}</div>` : ""}
    </header>
    ${trend ? `<section class="group" id="${prefix}-trend"><h3 tabindex="-1">Trend</h3>${trend}</section>` : ""}
    ${html}
    ${videoHtml}
    ${quickNav}
    ${journey.length ? `<section class="group" id="${prefix}-journey"><h3 tabindex="-1">Keyboard journey</h3><ol class="journey">${journeyHtml}</ol></section>` : ""}
    ${stops.length ? `<section class="group" id="${prefix}-stops"><h3 tabindex="-1">Keyboard path</h3><p class="quiet">Each Tab stop in order. These are recorded, not judged.</p><ol class="stops">${stopsHtml}</ol></section>` : ""}
    ${mapsHtml ? `<section class="group" id="${prefix}-map"><h3 tabindex="-1">Focus order map</h3><p class="quiet">The whole page with every focused element framed and numbered. A new map starts when the page or an open dialog changes.${run.vision?.model ? ` The vision check (${escape(run.vision.model)}) looked at ${escape(run.vision.steps)} steps; its findings are advisory.` : run.vision?.skipped ? ` The vision check was skipped: ${escape(run.vision.skipped)}` : ""}</p>${mapsHtml}</section>` : ""}
    ${heard.length || run.tabHeard?.length || run.pressHeard?.length ? `<section class="group page-speech" id="${prefix}-heard"><h3 tabindex="-1">What ${run.screenReader === "nvda" ? "NVDA" : "VoiceOver"} said</h3><p class="quiet">Every item in the order it was spoken, numbered on the page, and what was said at each Tab stop and after each press, word for word.</p>${readerEvidence(run, { id: `${prefix}-said`, title: run.page ?? run.case ?? "the page" })}</section>` : ""}
    ${clipsHtml}
    ${shotsHtml}
    ${!findings.length && !navigation.length ? "<p>No steps were recorded.</p>" : ""}
    ${pending.length ? `<section class="group"><h3>Checks that did not run</h3>${pending.map((check: Check) => renderCheck(check, titles)).join("")}</section>` : ""}
    <section class="group" id="${prefix}-coverage"><h3 tabindex="-1">Checkpoint coverage</h3>
      ${manual ? `<p><strong>${manual} of ${coverage.length}</strong> checkpoints have no result yet. That is not a pass. They still need a person.</p>` : ""}
      ${run.coverage ? `<p>${escape(run.coverage)}</p>` : ""}
      ${coverage.length ? `<details><summary>All checkpoints (${coverage.length})</summary><table><caption>Checkpoint results</caption><thead><tr><th scope="col">Checkpoint</th><th scope="col">Result</th><th scope="col">Checks</th></tr></thead><tbody>${coverage.map(({ id, title, result, checks: total }) => `<tr><th scope="row">${escape(id)} ${escape(title)}</th><td>${badge(result)}</td><td>${escape(total)}</td></tr>`).join("")}</tbody></table></details>` : ""}
      ${run.review?.length ? `<details><summary>Other items to review (${run.review.length})</summary><ul>${run.review.map(({ id, help, count, targets }) => `<li><strong>${escape(id)}</strong> ${escape(help)} (${escape(count)})${Array.isArray(targets) && targets.length ? `<pre tabindex="0" role="region" aria-label="Details for ${escape(id)}">${json(targets)}</pre>` : ""}</li>`).join("")}</ul></details>` : ""}
    </section>
  </section>`;
  return { body, contents, prefix, findings, results: [...findings.map(({ result }) => result), ...others.map(({ result }) => result)] };
}

const styles = `
.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:1.1rem 1.3rem;box-shadow:var(--shadow)}.card>.run-head{border:0;box-shadow:none;padding:0;margin-bottom:.8rem}.card h3{font-size:1rem;margin:1rem 0 .4rem}.card :is(ul,ol){padding-left:1.3rem}.card>details{margin-top:.6rem}.run+.run{margin-top:3rem;padding-top:2rem;border-top:2px solid var(--line)}
.run-head{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:1.1rem 1.3rem;box-shadow:var(--shadow)}.run-head h2{display:inline;font-size:1.35rem;margin-right:.4rem}
.group{margin-top:2rem}.group>h3{font-size:1.15rem;margin-bottom:.7rem;padding-bottom:.35rem;border-bottom:2px solid var(--line)}.group>p{margin-bottom:.6rem;max-width:75ch}
.rule{background:var(--panel);border:1px solid var(--line);border-radius:12px;margin-bottom:1rem;overflow:hidden;box-shadow:var(--shadow)}.rule>header{padding:1rem 1.2rem .8rem}.rule h4{font-size:1.05rem;margin-top:.3rem}
.tags{display:flex;flex-wrap:wrap;gap:.3rem .9rem;align-items:center;font-size:.86rem;color:var(--muted)}
.guidance{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,20rem),1fr));gap:.8rem 2rem;background:var(--soft);padding:.9rem 1.2rem;font-size:.94rem;border-top:1px solid var(--line)}.guidance h5{font-size:.94rem;margin-bottom:.2rem;display:flex;gap:.35rem;align-items:center}.guidance h5 .icon{color:var(--accent)}.tags>span{display:inline-flex;align-items:center;gap:.25rem}.guidance :is(ol,ul){padding-left:1.2rem}
.instances,.journey,.stops{list-style:none;padding:0}.instance,.step{display:grid;grid-template-columns:minmax(0,15rem) minmax(0,1fr);gap:1.2rem;padding:1rem 1.2rem;border-top:1px solid var(--line);border-left:5px solid transparent}
.instance.fail,.step:is(.fail,.runner-error){border-left-color:var(--fail)}.instance:is(.needs-review,.advisory),.step:is(.needs-review,.blocked,.inconclusive){border-left-color:var(--warn)}.step.pass{border-left-color:var(--pass)}
.journey{background:var(--panel);border:1px solid var(--line);border-radius:12px;overflow:hidden;box-shadow:var(--shadow)}.step:first-child{border-top:0}
.element{display:flex;align-items:flex-start}.element.wide{grid-column:1/-1}.element.wide+.facts{grid-column:1/-1}.viewport{margin-top:.8rem;display:grid;gap:.3rem}.viewport .zoom img{max-height:18rem}
.focus-map{margin-top:.8rem;display:grid;gap:.3rem}.focus-map .zoom img{max-height:28rem}.focus-map figcaption{font-size:.86rem}
.facts{display:grid;gap:.45rem;align-content:start;min-width:0}.facts ul{padding-left:1.2rem;font-size:.94rem}.summary{overflow-wrap:anywhere}.where{font-size:.9rem}.where>span{color:var(--muted);margin-right:.2rem}
.where code{background:var(--soft);border-radius:4px;padding:.05rem .3rem}
.more>summary{margin:.6rem 1.2rem}
.check{padding:.7rem 0;border-bottom:1px solid var(--line)}dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:.2rem .9rem;font-size:.9rem;margin:.4rem 0}dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}
.stops{display:grid;grid-template-columns:repeat(auto-fill,minmax(13rem,1fr));gap:.8rem}.stop{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:.8rem;font-size:.9rem;overflow-wrap:anywhere;box-shadow:var(--shadow)}.stop .element{margin-bottom:.5rem}.stop .zoom img{max-height:7rem}
.heard{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:1rem 1.2rem 1rem 3.4rem;font-size:.94rem}.heard li{padding:.15rem 0;overflow-wrap:anywhere}
.alert{background:var(--fail-bg);color:var(--fail-ink);border:1px solid #f3b8bc;border-radius:10px;padding:.8rem 1rem;margin-top:.8rem}.alert h3{font-size:1rem}.alert ul{padding-left:1.2rem}
.group table{table-layout:fixed}.group details>table,.run>table,.run details>table{border:1px solid var(--line);border-radius:8px}
.scores{display:flex;flex-wrap:wrap;gap:1rem 2rem;align-items:flex-start;background:var(--soft);border-radius:10px;padding:1rem 1.2rem;margin-top:1rem}
.score-main .big{font-size:2rem;font-weight:700;line-height:1}.score-list{list-style:none;padding:0;display:grid;gap:.25rem;font-size:.92rem}
.fix{border-left:4px solid var(--pass);background:var(--soft);border-radius:8px;padding:.7rem .9rem;margin:.3rem 0}.fix p{font-size:.92rem;margin-top:.35rem}.fix:not([open]){padding:.45rem .9rem}
.copy{font-size:.82rem;padding:.2rem .6rem;margin-left:.4rem}
.guided{border:1px solid var(--line);border-left:4px solid var(--info);border-radius:8px;padding:.6rem .9rem;margin:.3rem 0;display:grid;gap:.4rem;min-width:0;background:var(--panel)}.guided legend{font-weight:650;font-size:.95rem;padding:0 .2rem}.guided legend .icon{color:var(--info);margin-right:.35rem}.guided .choices{display:flex;flex-wrap:wrap;gap:.5rem}
.choice{position:relative;display:inline-grid;justify-items:center;gap:.1rem;min-width:4.6rem;padding:.4rem .6rem;border:2px solid var(--line-strong);border-radius:10px;background:var(--panel);cursor:pointer;font-size:.78rem;color:var(--muted)}
.choice input{position:absolute;opacity:0;inset:0;margin:0;cursor:pointer}.choice .icon{width:1.5rem;height:1.5rem;stroke-width:2.6}
.choice.ok .icon{color:var(--pass)}.choice.problem .icon{color:var(--fail)}.choice.unsure .icon{color:var(--muted)}
.choice:hover{border-color:var(--accent)}.choice:has(input:focus-visible){outline:3px solid var(--accent);outline-offset:2px}
.choice:has(input:checked){border-width:3px;color:var(--ink);font-weight:700;box-shadow:inset 0 0 0 2px var(--panel)}.choice.ok:has(input:checked){background:var(--pass-bg);border-color:var(--pass)}.choice.problem:has(input:checked){background:var(--fail-bg);border-color:var(--fail)}.choice.unsure:has(input:checked){background:var(--soft);border-color:var(--ink)}.guided .note{font-size:.9rem;display:grid;gap:.2rem;max-width:32rem}.guided .note input{font:inherit;color:var(--ink);background:var(--panel);border:1px solid var(--line-strong);border-radius:6px;padding:.35rem .5rem}
video{display:block;max-width:100%;height:auto;background:#000;border-radius:8px;margin:.4rem 0}.seek{font-size:.82rem;padding:.15rem .55rem;margin-left:.4rem;font-variant-numeric:tabular-nums}
.transcript{display:grid;gap:.35rem;padding-left:0;list-style:none}.transcript li{display:flex;flex-wrap:wrap;gap:.4rem;align-items:baseline}.transcript .seek{margin-left:0}
@media(max-width:40rem){.instance,.step{grid-template-columns:minmax(0,1fr)}dl{grid-template-columns:1fr}dd{margin-bottom:.4rem}}
@media print{.rule{box-shadow:none}.instance,.step{break-inside:avoid}pre{max-height:none}}
`;

const client = `
function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], {type}));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
for (const link of document.querySelectorAll('.contents a')) link.addEventListener('click', () =>
  document.querySelector(link.hash)?.querySelector('h2, h3')?.focus({ preventScroll: true }));
document.querySelector('#export-html').addEventListener('click', () => {
  window.resetFilters?.();
  download('accessibility-report.html', '<!doctype html>' + document.documentElement.outerHTML, 'text/html');
});
document.querySelector('#export-json').addEventListener('click', () =>
  download('accessibility-evidence.json', document.querySelector('#evidence-json').textContent, 'application/json'));
const copied = document.querySelector('#copied');
for (const button of document.querySelectorAll('.copy')) button.addEventListener('click', async () => {
  const text = document.getElementById(button.dataset.copy).textContent;
  try {
    await navigator.clipboard.writeText(text);
    // A live region speaks only when its text changes, so clear it before every message.
    copied.textContent = '';
    setTimeout(() => { copied.textContent = 'Copied the fix' + (button.dataset.about ? ' for ' + button.dataset.about : '') + '.'; }, 50);
  } catch {
    copied.textContent = '';
    setTimeout(() => { copied.textContent = 'Copying is not allowed here. Select the code and copy it.'; }, 50);
  }
});
for (const button of document.querySelectorAll('.seek')) button.addEventListener('click', () => {
  const player = document.getElementById(button.dataset.player);
  if (!player) return;
  player.currentTime = Number(button.dataset.at);
  player.scrollIntoView({ block: 'nearest' });
  player.focus();
});
// Guided checks: each answer is saved on its finding in the embedded JSON, so Download JSON and Download HTML
// carry it, and in this browser's storage, so it survives a reload of the same report.
const evidenceNode = document.querySelector('#evidence-json');
const guidedSets = [...document.querySelectorAll('fieldset.guided')];
if (guidedSets.length) {
  const evidence = JSON.parse(evidenceNode.textContent);
  const storeKey = 'a11y-guided:' + evidence.map((run) => run.runId || run.case).join('|');
  const words = { yes: 'Yes', no: 'No', 'not-sure': 'Not sure' };
  const verdict = (answer, problemIf) => answer === 'not-sure' ? 'not decided' : answer === problemIf ? 'a problem to fix' : 'no problem';
  const checkOf = (set) => evidence[Number(set.dataset.run)]?.checks?.[Number(set.dataset.check)];
  const keyOf = (set) => set.dataset.run + ':' + set.dataset.check;
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem(storeKey) || '{}'); } catch {}
  const write = () => {
    evidenceNode.textContent = JSON.stringify(evidence, null, 2).split('<').join(String.fromCharCode(92) + 'u003c');
    try { localStorage.setItem(storeKey, JSON.stringify(stored)); } catch {}
  };
  const total = () => {
    const answered = guidedSets.filter((set) => checkOf(set)?.guided?.answer);
    const problems = answered.filter((set) => { const saved = checkOf(set).guided; return saved.answer === (saved.problemIf || set.dataset.problemIf); });
    return answered.length + ' of ' + guidedSets.length + ' answered, ' + problems.length + ' found a problem.';
  };
  const show = (set) => {
    const saved = checkOf(set)?.guided;
    for (const input of set.querySelectorAll('input[type=radio]')) {
      input.checked = input.value === saved?.answer;
      input.toggleAttribute('checked', input.checked);
    }
    const note = set.querySelector('input[type=text]');
    note.value = saved?.note || '';
    note.setAttribute('value', note.value);
    set.querySelector('.answer').textContent = saved?.answer ? 'Answered ' + words[saved.answer] + ' on ' + saved.answeredAt.slice(0, 10) + ': ' + verdict(saved.answer, saved.problemIf || set.dataset.problemIf) + '.' : 'Not answered yet.';
  };
  const record = (set, answer, note) => {
    const check = checkOf(set);
    if (!check) return;
    check.guided = { question: set.dataset.question, problemIf: set.dataset.problemIf, answer, note: note || undefined, answeredAt: new Date().toISOString() };
    stored[keyOf(set)] = check.guided;
  };
  // An answer saved in this browser wins over the one in the file only when it is newer.
  for (const set of guidedSets) {
    const kept = stored[keyOf(set)];
    const check = checkOf(set);
    if (check && kept?.answer && (!check.guided?.answeredAt || kept.answeredAt > check.guided.answeredAt)) check.guided = kept;
    show(set);
  }
  write();
  const totalNode = document.querySelector('#guided-total');
  const savedNode = document.querySelector('#guided-saved');
  if (totalNode) totalNode.textContent = total();
  for (const set of guidedSets) {
    const note = set.querySelector('input[type=text]');
    const save = () => {
      const chosen = set.querySelector('input[type=radio]:checked');
      if (!chosen) return;
      record(set, chosen.value, note.value.trim());
      show(set);
      write();
      if (totalNode) totalNode.textContent = total();
      if (savedNode) { savedNode.textContent = ''; setTimeout(() => { savedNode.textContent = 'Saved: ' + words[chosen.value] + '. ' + total(); }, 50); }
    };
    for (const input of set.querySelectorAll('input[type=radio]')) input.addEventListener('change', save);
    note.addEventListener('change', save);
  }
}
document.querySelector('#export-print').addEventListener('click', () => {
  const closed = [...document.querySelectorAll('details:not([open])')];
  closed.forEach(details => { details.open = true; });
  window.print();
  closed.forEach(details => { details.open = false; });
});
`;

function renderOverview({ pages, untested, notes, compared }: Overview, runs: RenderedRun[]) {
  const anchor = (name: string) => runs[pages.findIndex((page) => page.name === name)]?.prefix;
  const section = (title: string, items: string[], intro = "") => (items.length ? `<h3>${title}</h3>${intro}${list(items, "ul")}` : "");
  const behavior = pages.flatMap(({ name, behavior: changes = [] }) => changes.map((change) => `${name}: ${change}`));
  return `<section class="run card" aria-labelledby="overview-title"><header class="run-head"><h2 id="overview-title">Overview</h2>
    <p class="meta">${pages.length} pages tested. ${untested.length} pages found but not tested.</p></header>
    <table><caption>Pages tested</caption><thead><tr><th scope="col">Page</th><th scope="col">Result</th><th scope="col">Failed</th><th scope="col">To review</th>${compared ? '<th scope="col">New</th><th scope="col">No longer found</th>' : ""}</tr></thead>
    <tbody>${pages.map((page) => `<tr><th scope="row"><a href="#${anchor(page.name)}">${escape(page.name)}</a>${page.title ? ` <span class="quiet">${escape(page.title)}</span>` : ""}</th><td>${badge(page.result)}</td><td>${page.failed}</td><td>${page.review}</td>${compared ? `<td>${page.added ?? "—"}</td><td>${page.gone ?? "—"}</td>` : ""}</tr>`).join("")}</tbody></table>
    ${section("Changes since you approved the behavior", behavior, "<p>Check each one. If it is intended, approve the new behavior.</p>")}
    ${section("Notes", notes)}
    ${untested.length ? `<details><summary>Pages not tested (${untested.length})</summary>${list(untested.map(({ url, reason }) => `${url}: ${reason}`), "ul")}</details>` : ""}
  </section>`;
}

const guidedWords = ({ asked, answered, problems }: { asked: number; answered: number; problems: number }) => `${answered} of ${asked} answered, ${problems} found a problem.`;

const statusWords: Record<string, string> = {
  compared: "Compared", "not-comparable": "Not compared: a run did not finish", "only-baseline": "Only in the baseline", "only-current": "Only in this run",
};

// The comparison with an earlier run: counts for each journey, and the lists of what is new and what was fixed.
function renderComparison(comparison: Comparison) {
  const { counts, journeys } = comparison;
  const findingList = (items: FindingSummary[]) => `<ul>${items.slice(0, 300).map((item) => `<li>${badge(item.result)} <strong>${escape(item.id)}</strong> ${escape(item.summary ?? "")}${item.selector && item.selector !== "Restricted evidence" ? ` <code>${escape(selectors(item.selector).join(" "))}</code>` : ""}${item.page ? ` <span class="quiet">${escape(item.page)}</span>` : ""}${item.was ? ` <span class="quiet">(was ${escape(resultNames[item.was] ?? item.was)})</span>` : ""}</li>`).join("")}</ul>${items.length > 300 ? `<p class="quiet">And ${items.length - 300} more, in compare.json.</p>` : ""}`;
  const all = (name: "new" | "fixed" | "open") => journeys.flatMap((journey) => journey[name]);
  return `<section class="run card" id="comparison" aria-labelledby="comparison-title"><header class="run-head"><h2 id="comparison-title" tabindex="-1">Compared with the baseline</h2>
    <p class="meta">${counts.new} new, ${counts.fixed} fixed and ${counts.open} still open, across ${counts.compared} ${counts.compared === 1 ? "journey" : "journeys"} found in both runs. New findings carry a New badge below.</p></header>
    <table><caption>Findings compared with the baseline</caption><thead><tr><th scope="col">Page or journey</th><th scope="col">Reader</th><th scope="col">New</th><th scope="col">Fixed</th><th scope="col">Still open</th><th scope="col">Comparison</th></tr></thead>
    <tbody>${journeys.map((journey) => `<tr><th scope="row">${escape(journey.page)}${journey.role ? ` <span class="quiet">${escape(journey.role)}</span>` : ""}</th><td>${escape(journey.reader)}</td><td>${journey.new.length}</td><td>${journey.fixed.length}</td><td>${journey.open.length}</td><td>${escape(journey.why ?? statusWords[journey.status] ?? journey.status)}${journey.setupChanged ? ` <span class="quiet">Screen reader setup changed: ${escape(journey.setupChanged)}.</span>` : ""}</td></tr>`).join("")}</tbody></table>
    ${counts.new ? `<details><summary>New since the baseline (${counts.new})</summary>${findingList(all("new"))}</details>` : ""}
    ${counts.fixed ? `<details><summary>Fixed since the baseline (${counts.fixed})</summary>${findingList(all("fixed"))}</details>` : ""}
    ${counts.open ? `<details><summary>Still open (${counts.open})</summary>${findingList(all("open"))}</details>` : ""}
    <p class="quiet">A finding counts as the same when its rule, checkpoint and element (or its journey step) match. A page or journey is compared only when it finished in both runs.</p>
  </section>`;
}

export async function writeHtmlReport(output: string, entries: RunEntry[], title = "Accessibility audit", { workbook, overview, history = [], redact = false, comparison = null }: ReportOptions = {}) {
  // A run audited with --redact-screenshots stays redacted in every report built from it later.
  redact = Boolean(redact) || entries.some(({ run }) => run?.screenshotsRedacted);
  setRedaction(redact);
  try {
    return await writeReport(output, entries, title, { workbook, overview, history, redact, comparison });
  } finally {
    setRedaction(false);
  }
}

// What the auditor can and cannot decide, for every WCAG 2.2 A and AA criterion.
async function coverageSection() {
  const map = coverageMap(await loadAgreement());
  const names: Record<string, string> = { full: "Fully automated", partial: "Partly automated", judgment: "Needs judgment" };
  const count = (coverage: string) => map.filter((entry) => entry.coverage === coverage).length;
  return `<section class="run card" id="coverage-map" aria-labelledby="coverage-map-title"><header class="run-head"><h2 id="coverage-map-title" tabindex="-1">What this audit covers</h2>
    <p class="meta">Of the ${map.length} WCAG 2.2 A and AA criteria, ${count("full")} are fully automated, ${count("partial")} partly automated, and ${count("judgment")} need a person's judgment. A criterion with no finding here is not a pass unless it is fully automated.</p></header>
    <details><summary>All ${map.length} criteria</summary><table><caption>Coverage of WCAG 2.2 A and AA</caption><thead><tr><th scope="col">Criterion</th><th scope="col">Coverage</th><th scope="col">How</th><th scope="col">AI check</th></tr></thead>
    <tbody>${map.map((entry) => `<tr><th scope="row">${escape(entry.id)} ${escape(entry.title)} (${escape(entry.level)})</th><td>${escape(names[entry.coverage])}</td><td>${escape(entry.how)}</td><td>${entry.ai.map((check) => escape(`${check.rule}: ${check.agreement === null ? "not measured yet" : `${Math.round(check.agreement * 100)}% agreement`}, ${check.status}`)).join("<br>") || "none"}</td></tr>`).join("")}</tbody></table></details></section>`;
}

async function writeReport(output: string, entries: RunEntry[], title: string, { workbook, overview, history, redact, comparison }: ReportOptions) {
  const runs = await Promise.all(entries.map((entry, index: number) => renderRun(entry, index, history, dirname(resolve(output)))));
  const coverage = await coverageSection();
  const evidence = entries.map(({ run }) => run);
  const excel = workbook ? (await readFile(workbook)).toString("base64") : null;
  // The workbook with every screenshot is saved beside the report, not inside it: inside, it stored each
  // screenshot a second time, as base64, and made the report twice as large. The workbook alone is small.
  let bundle: string | null = null;
  if (workbook) {
    const file = join(dirname(resolve(output)), `${basename(output, ".html")}-excel-and-screenshots.zip`);
    await writeFile(file, await evidenceBundle(entries));
    bundle = basename(file);
  }
  const results = runs.flatMap((run) => run.results);
  const guided = guidedSummary(evidence);
  const kinds = [...new Set(results.filter((result): result is string => Boolean(result)))].sort((a, b) => rank(ranks, a) - rank(ranks, b));
  // The sidebar: search, dropdowns for result, severity, run and the check that found it, and the issue types.
  const findings = runs.flatMap((run) => run.findings);
  // The same count the issue report leads with, so both pages agree: one issue per problem, however many
  // checks and places found it. The rows below stay one per finding and step, as the evidence.
  const issueCount = issueList(entries).length;
  const tally = (values: string[]) => [...values.reduce((map, value) => map.set(value, (map.get(value) ?? 0) + 1), new Map<string, number>())];
  const resultOptions = kinds.map((kind): [string, string] => [kind, `${resultNames[kind] ?? kind.replaceAll("-", " ")} (${results.filter((result) => result === kind).length})`]);
  const severityOptions = tally(findings.map((check) => check.rule?.severity ?? "").filter(Boolean)).sort(([a], [b]) => rank(severities, a) - rank(severities, b)).map(([level, total]): [string, string] => [level, `${level} (${total})`]);
  const runOptions = runs.map(({ prefix }, index): [string, string] => [prefix, `${index + 1}. ${entries[index].run.page ?? entries[index].run.case}`]);
  const foundOptions = tally(findings.map((check) => check.foundBy ?? "").filter(Boolean)).map(([name, total]): [string, string] => [name, `${name} (${total})`]);
  const types = new Map<string, IssueType>();
  for (const check of findings) {
    const known = types.get(check.id);
    if (known) {
      known.count += 1;
      if (rank(ranks, check.result) < rank(ranks, known.result)) known.result = check.result;
    } else types.set(check.id, { kind: check.id, title: check.rule?.help ?? check.id, category: categoryOf(check), count: 1, result: check.result });
  }
  const compared = comparison ? '<h3>Comparison</h3><ul class="contents"><li><a href="#comparison"><span>Compared with the baseline</span> <span class="count">' + (comparison.counts.new + comparison.counts.fixed) + "</span></a></li></ul>" : "";
  const contents = compared + runs.map(({ contents: items, prefix }, index) => `${runs.length > 1 ? `<h3><a href="#${prefix}">${escape(entries[index].run.case)}</a></h3>` : ""}
    <ul class="contents">${items.map(({ anchor, title: name, count }) => `<li><a href="#${anchor}"><span>${escape(name)}</span> <span class="count">${count}</span></a></li>`).join("")}</ul>`).join("")
    + '<h3>Coverage</h3><ul class="contents"><li><a href="#coverage-map"><span>What this audit covers</span> <span class="count">55</span></a></li></ul>';
  const firstRun = entries[0]?.run;
  // The dashboard: the findings by result, severity, kind of problem, the check that found them and run.
  const byCategory = tally(findings.map((check) => categoryOf(check))).sort(([, a], [, b]) => b - a);
  const panels: DashPanel[] = findings.length ? [
    { title: "By result", icon: "pass", key: "result", rows: tally(findings.map((check) => check.result)).sort(([a], [b]) => rank(ranks, a) - rank(ranks, b)).map(([result, total]) => ({ value: result, label: resultNames[result] ?? result, count: total, tone: result, icon: resultIcon(result) })) },
    { title: "By severity", icon: "review", key: "severity", rows: severityOptions.map(([level]) => ({ value: level, label: level, count: findings.filter((check) => check.rule?.severity === level).length, tone: level, icon: severityIcon(level) })) },
    { title: "By kind of problem", icon: "tag", key: "category", rows: byCategory.map(([name, total]) => ({ value: name, label: name, count: total, icon: categoryIcon(name) })) },
    { title: "Found by", icon: "search", key: "found", rows: tally(findings.map((check) => check.foundBy ?? "").filter(Boolean)).sort(([, a], [, b]) => b - a).map(([name, total]) => ({ value: name, label: name, count: total, icon: /voiceover|nvda/i.test(name) ? icon("speaker") : "" })) },
    ...(runs.length > 1 ? [{ title: overview ? "By page" : "By run", icon: "file", key: "run", rows: runs.map(({ prefix, findings: own }, index) => ({ value: prefix, label: `${index + 1}. ${entries[index].run.page ?? entries[index].run.case}`, count: own.length })).filter((row) => row.count).slice(0, 12) }] : []),
  ] : [];
  await writeText(output, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: 'self' file:; media-src 'self' file: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${escape(title)}</title><style>${themeCss}${dashboardCss}${styles}${runStyles}.clips{list-style:none;padding:0;display:grid;gap:1rem}.clips video{max-width:100%;border-radius:8px;background:#000}</style></head>
<body><a class="skip" href="#findings">Skip to the results</a>
<header class="top"><div class="top-inner"><div><p class="eyebrow">Screen reader audit: full evidence</p><h1>${escape(title)}</h1>
<p class="meta">${escape([`${runs.length} ${runs.length === 1 ? "run" : "runs"}`, `${issueCount} ${issueCount === 1 ? "issue" : "issues"} from ${findings.length} ${findings.length === 1 ? "finding" : "findings"}`, firstRun?.startedAt && `${firstRun.startedAt.slice(0, 16).replace("T", " ")} UTC`].filter(Boolean).join(" · "))}</p>
${redact ? `<p class="quiet small">Screenshots in this report are pixelated so that page content cannot be read.</p>` : ""}</div>
<div class="actions"><button type="button" id="export-html">${icon("download")}Download HTML</button><button type="button" id="export-json">${icon("braces")}Download JSON</button>
${excel ? `<a download="violations.xlsx" href="data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${excel}">${icon("table")}Download Excel</a>` : ""}
${bundle ? `<a download href="${escape(bundle)}">${icon("image")}Download Excel and screenshots</a>` : ""}
<button type="button" id="export-print">${icon("print")}Print / Save as PDF</button></div></div>
${guided.asked ? `<p class="top-note quiet small">${guided.asked} ${guided.asked === 1 ? "finding has" : "findings have"} a guided check: a yes or no question for a person. Answers are kept in this browser and go into Download JSON and Download HTML; <code>npm run report</code> on that JSON keeps them.</p>` : ""}</header>
<div class="layout"><aside class="side" aria-label="Filters and contents">
<div class="side-box"><h2 id="filter-title">${icon("filter")} Filter results</h2>
${searchField("Search results")}
${dropdown("result", "Result", resultOptions)}
${dropdown("severity", "Severity", severityOptions)}
${dropdown("run", runs.length > 1 && overview ? "Page" : "Run", runOptions)}
${dropdown("found", "Found by", foundOptions)}
<div class="filter-foot"><p id="shown" role="status"></p><button type="button" id="clear-filters" disabled>${icon("reset")}Clear filters</button></div><p id="copied" class="sr-only" role="status"></p></div>
${issueTypeList([...types.values()], resultNames)}
${guided.asked ? `<div class="side-box"><h2 id="guided-title">${icon("question")} Guided checks</h2><p id="guided-total" class="quiet">${guidedWords(guided)}</p><p id="guided-saved" class="sr-only" role="status"></p></div>` : ""}
<nav class="side-box" aria-labelledby="contents-title"><h2 id="contents-title">${icon("list")} Contents</h2>${contents}</nav></aside>
<main id="findings" tabindex="-1">${dashboard(panels, "results", "Findings across every run. Choose a bar to show only those results below. Choose it again to show all.")}${comparison ? renderComparison(comparison) : ""}${overview ? renderOverview(overview, runs) : ""}${runs.map(({ body }) => body).join("\n")}${coverage}<p id="no-match" class="quiet" hidden>Nothing matches these filters. Clear the filters to see every result.</p></main></div>
${viewerHtml}
<script id="evidence-json" type="application/json">${JSON.stringify(evidence, null, 2).replaceAll("<", "\\u003c")}</script>
<script>${filterScript("li[data-result]", ".more, .rule, .group", "results")}${viewerScript}${client}${stepperScript}</script></body></html>\n`);
}
