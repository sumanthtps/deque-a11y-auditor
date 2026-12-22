// Checks that compare the pages of one automatic audit with each other: the same link or control named
// differently on different pages (WCAG 3.2.4), and different pages sharing one title (WCAG 2.4.2).
// Each page gives what speech-scan.ts listed: { case, url, title, heading, links: [{ name, href }], controls: [{ key, name }] }.
import { speechRule, speechRules } from "./speech-rules.ts";
import type { Page } from "playwright";
import type { Run } from "./types.ts";

// Counts and dates change from page to page without changing what a control is.
const normal = (name) => name.toLowerCase().replace(/\d+/g, "#").replace(/[^\p{L}\p{N}#]+/gu, " ").trim();
const pathOf = (address) => {
  try {
    const url = new URL(address);
    return url.origin + url.pathname.replace(/\/$/, "");
  } catch {
    return address;
  }
};
const quote = (value) => `"${value.length > 60 ? `${value.slice(0, 60)}…` : value}"`;

export function siteFindings(pages: Page[]) {
  const findings = [];
  // Links to one destination: each page has its own set of names. Two pages with no name in common disagree.
  const names = (list, keyOf) => {
    const byKey = new Map();
    for (const page of pages) {
      for (const item of list(page) ?? []) {
        const key = keyOf(item);
        if (!key) continue;
        if (!byKey.has(key)) byKey.set(key, new Map());
        const perPage = byKey.get(key);
        if (!perPage.has(page.case)) perPage.set(page.case, new Map());
        perPage.get(page.case).set(normal(item.name), item.name);
      }
    }
    return byKey;
  };
  const compare = (byKey, describe) => {
    for (const [key, perPage] of byKey) {
      const entries = [...perPage];
      for (let first = 0; first < entries.length; first++) {
        const clash = entries.slice(first + 1).find(([, other]) => ![...other.keys()].some((name) => entries[first][1].has(name)));
        if (!clash) continue;
        const [pageA, namesA] = entries[first];
        const [pageB, namesB] = clash;
        findings.push({
          rule: "sr-inconsistent-name", page: pageB, pages: [pageA, pageB],
          summary: `${describe(key)} is named ${quote([...namesA.values()][0])} on ${pageA}, but ${quote([...namesB.values()][0])} on ${pageB}.`,
        });
        break;
      }
    }
  };
  compare(names((page: Page) => page.links, (link) => link.href && !/^(?:javascript:|#)/i.test(link.href) && pathOf(link.href)), (key: string) => `A link to ${key.replace(/^https?:\/\/[^/]+/, "") || "/"}`);
  compare(names((page: Page) => page.controls, (control) => control.key), (key: string) => `The control ${key}`);

  // One title on several addresses, while their main headings differ.
  const byTitle = Map.groupBy(pages.filter((page: Page) => page.title), (page) => page.title.toLowerCase());
  for (const group of byTitle.values()) {
    const distinct = [...new Map(group.map((page) => [pathOf(page.url), page])).values()];
    const headings = new Set(distinct.map((page) => normal(page.heading ?? "")));
    if (distinct.length > 1 && headings.size > 1) {
      findings.push({
        rule: "sr-repeated-title", page: distinct[1].case, pages: distinct.map((page) => page.case),
        summary: `${distinct.length} pages share the title ${quote(group[0].title)}, but their main headings differ: ${distinct.slice(0, 4).map((page) => quote(page.heading || "none")).join(", ")}.`,
      });
    }
  }
  return findings;
}

// Adds each finding to the run of the page it names, as a check with no screenshot, since the pages are closed.
export function addSiteFindings(runs: Run[], findings) {
  for (const finding of findings) {
    const run = runs.find((item) => item.case === finding.page);
    if (!run) continue;
    const { fix, verify, result, checkpoint } = speechRules[finding.rule];
    const number = run.navigation.length + 1;
    const key = `Screen reader ${finding.rule}`;
    run.navigation.push({ number, key, startedAt: new Date().toISOString(), result, durationMs: 0 });
    run.checks.push({
      step: number, key, result, id: finding.rule, foundBy: "Comparing pages", selector: "[]", checkpoint, count: finding.pages.length,
      summary: finding.summary, pages: finding.pages, place: `site ${finding.summary}`, fix, verify, issueType: result === "fail" ? "Violation" : "Needs Review", rule: speechRule(finding.rule, checkpoint),
    });
    if (result === "fail" && run.result !== "blocked") run.result = "fail";
  }
}
