import type { Check, NavStep, RunEntry } from "./types.ts";

// One finding where it was found: the check, its run, and the pages it covers.
export interface Place {
  check: Check;
  runIndex: number;
  source: string;
  step: NavStep | undefined;
  pages: string[];
  markup?: string | null;
  also: { id: string; foundBy?: string; result: string; summary?: string | null; ai?: unknown }[];
  states: string[];
}

// One problem: every place that breaks one rule.
export interface Issue {
  id: string;
  rule: Check["rule"];
  checkpoint: Check["checkpoint"];
  fix: Check["fix"];
  verify: Check["verify"];
  places: Place[];
  pages: string[];
  foundBy: string[];
  result: string;
  severity: string | null;
  count: number;
  groups: { places: Place[]; count: number }[];
  suggestedFix: Check["suggestedFix"];
  ai: unknown;
  aiReview: Check["aiReview"];
  lead: Place;
}
// Turns the findings of every page and reader run into issues: each problem once, with every place it was found.
//   1. One element found by several checks (axe-core, the page scan, VoiceOver or NVDA, an AI check) for
//      the same checkpoint is one place. The other checks' words stay with it as "Also found".
//   2. The same element (same selector, same markup apart from generated numbers) on several pages, such as the
//      site header, is one place on those pages.
//   3. Places that break the same rule are one issue. Places whose markup is the same apart from ids, numbers,
//      and text (one icon button on each of 12 rows) are counted together, because one fix covers them.

const steady = (value: unknown) => String(value ?? "").replace(/\d{3,}/g, "#");
const results = ["fail", "needs-review", "advisory", "waived"];
const severities = ["Critical", "Serious", "Moderate", "Minor"];
const rank = (list: string[], value: string | null | undefined) => {
  const at = list.indexOf(value ?? "");
  return at < 0 ? list.length : at;
};
const tools: Record<string, number> = { "axe-core": 0, "Page scan": 1, "Keyboard check": 2 };
// The speech rules read the page's code; no screen reader runs. Reports saved before the name changed called
// them "Screen reader scan", which read as if VoiceOver or NVDA had heard the problem.
export const toolName = (name: string | null | undefined) => (name === "Screen reader scan" ? "Page scan" : name);
const hidden = (value: unknown) => value == null || value === "Restricted evidence";

// Markup with the parts that differ between copies of one component taken out: ids and references, addresses,
// data attributes, inline styles, numbers, and text.
export function markupPattern(html: string | null | undefined) {
  if (hidden(html)) return "";
  return String(html)
    .replace(/\s(?:id|for|href|src|srcset|style|name|value|title|alt|placeholder|aria-(?:labelledby|describedby|controls|owns|activedescendant|label)|data-[\w-]+)="[^"]*"/gi, "")
    .replace(/>[^<]*</g, "><")
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .slice(0, 300);
}

// The places a finding covers: a grouped finding (12 SVG elements) counts each element.
const placesIn = (check: Check) => Math.max(1, Number(check.count) || 1);

function better(a: { check: Check }, b: { check: Check }) {
  return rank(results, a.check.result) - rank(results, b.check.result)
    || (tools[a.check.foundBy ?? ""] ?? 3) - (tools[b.check.foundBy ?? ""] ?? 3)
    || rank(severities, a.check.rule?.severity) - rank(severities, b.check.rule?.severity);
}

// entries: [{ run, source }] as the HTML report takes them. A reader run names its page in run.page.
export function issueList(entries: RunEntry[]): Issue[] {
  const found: Omit<Place, "also" | "states">[] = [];
  for (const [runIndex, { run, source }] of entries.entries()) {
    const steps = new Map((run.navigation ?? []).map((step: NavStep) => [Number(step.number), step]));
    const page = run.page ?? run.case;
    for (const check of run.checks ?? []) {
      if (!check.rule) continue;
      const named = check.foundBy === "Screen reader scan" ? { ...check, foundBy: "Page scan" } : check;
      found.push({ check: named, runIndex, source, step: steps.get(Number(check.step)), pages: check.pages?.length ? check.pages : [page ?? ""] });
    }
  }
  // 1 and 2: one element, one checkpoint.
  const elements = new Map<string, Place>();
  for (const item of found) {
    const { check } = item;
    // On one page, one selector is one element, whatever each check copied of its markup. Across pages, the
    // markup must match too, with only generated numbers ignored: two pages can use one selector for different
    // elements, such as main > img for two different pictures.
    const page = item.pages[0];
    const where = hidden(check.selector) ? `run ${item.runIndex} step ${check.step}` : `${steady(check.selector)} ${check.frame ?? ""}`;
    const key = `${check.checkpoint ?? check.id}|${where}|${hidden(check.selector) ? "" : page}`;
    item.markup = hidden(check.sourceCode) ? null : steady(check.sourceCode);
    const place = elements.get(key);
    if (!place) {
      elements.set(key, { ...item, also: [], pages: [...item.pages], states: [...new Set(check.states ?? (check.state ? [check.state] : []))] });
      continue;
    }
    for (const name of item.pages) if (!place.pages.includes(name)) place.pages.push(name);
    for (const state of check.states ?? (check.state ? [check.state] : [])) if (!place.states.includes(state)) place.states.push(state);
    // The best check leads; the other one's words stay with the place.
    const leads = better(item, place) < 0;
    const other: { check: Check } = leads ? { check: place.check } : item;
    if (leads) Object.assign(place, { check: item.check, runIndex: item.runIndex, source: item.source, step: item.step });
    if (other.check.id !== place.check.id && !place.also.some((known) => known.id === other.check.id)) {
      place.also.push({ id: other.check.id, foundBy: other.check.foundBy, result: other.check.result, summary: other.check.summary, ai: other.check.ai });
    }
  }
  // 2: the same element, by selector and markup, on other pages.
  const shared = new Map<string, Place>();
  for (const place of [...elements.values()]) {
    if (!place.markup) continue;
    const key = `${place.check.checkpoint ?? place.check.id}|${steady(place.check.selector)}|${place.check.frame ?? ""}|${place.markup}`;
    const first = shared.get(key);
    if (!first) {
      shared.set(key, place);
      continue;
    }
    for (const name of place.pages) if (!first.pages.includes(name)) first.pages.push(name);
    for (const state of place.states) if (!first.states.includes(state)) first.states.push(state);
    for (const other of place.also) if (!first.also.some((known) => known.id === other.id)) first.also.push(other);
    if (place.check.id !== first.check.id && !first.also.some((known) => known.id === place.check.id)) {
      first.also.push({ id: place.check.id, foundBy: place.check.foundBy, result: place.check.result, summary: place.check.summary, ai: place.check.ai });
    }
    for (const [key2, value] of elements) if (value === place) elements.delete(key2);
  }
  // 3: one rule, one issue.
  type Gathering = Pick<Issue, "id" | "rule" | "checkpoint" | "fix" | "verify" | "places" | "pages" | "foundBy"> & { patterns: Map<string, Place[]> };
  const issues = new Map<string, Gathering>();
  for (const place of elements.values()) {
    const { check } = place;
    const issue: Gathering = issues.get(check.id) ?? {
      id: check.id, rule: check.rule, checkpoint: check.checkpoint, fix: check.fix, verify: check.verify, places: [], pages: [], foundBy: [], patterns: new Map(),
    };
    issues.set(check.id, issue);
    issue.places.push(place);
    for (const name of place.pages) if (!issue.pages.includes(name)) issue.pages.push(name);
    for (const tool of [check.foundBy, ...place.also.map(({ foundBy }) => foundBy)]) if (tool && !issue.foundBy.includes(tool)) issue.foundBy.push(tool);
    const pattern = markupPattern(check.sourceCode) || `${check.id} ${issue.places.length}`;
    issue.patterns.set(pattern, [...issue.patterns.get(pattern) ?? [], place]);
  }
  return [...issues.values()].map((issue) => {
    issue.places.sort(better);
    const [lead] = issue.places;
    const result = lead.check.result;
    const severity = issue.places.map(({ check }) => check.rule?.severity).filter((value): value is string => Boolean(value)).sort((a, b) => rank(severities, a) - rank(severities, b))[0] ?? null;
    const count = issue.places.reduce((total, { check }) => total + placesIn(check), 0);
    // Groups of places that look alike, biggest first.
    const groups = [...issue.patterns.values()].map((places) => ({ places, count: places.reduce((total, { check }) => total + placesIn(check), 0) })).sort((a, b) => b.count - a.count);
    const fix = issue.places.map(({ check }) => check.suggestedFix).find((suggested) => suggested?.after && suggested.after !== "Restricted evidence") ?? null;
    const ai = issue.places.flatMap(({ check, also }) => [check.ai, ...also.map((other) => other.ai)]).filter(Boolean)[0] ?? null;
    const review = issue.places.flatMap(({ check }) => check.aiReview ? [check.aiReview] : [])[0] ?? null;
    const { patterns: _patterns, ...rest } = issue;
    return { ...rest, result, severity, count, groups, suggestedFix: fix, ai, aiReview: review, lead };
  }).sort((a, b) => rank(results, a.result) - rank(results, b.result) || rank(severities, a.severity) - rank(severities, b.severity) || b.count - a.count);
}

// Totals for the summary at the top of the report.
export function issueTotals(issues: Issue[]) {
  const by = (key: "result" | "severity", values: string[]) => Object.fromEntries(values.map((value) => [value, issues.filter((issue) => issue[key] === value).length]));
  return {
    issues: issues.length,
    places: issues.reduce((total, issue) => total + issue.count, 0),
    results: by("result", results),
    severities: by("severity", severities),
  };
}
