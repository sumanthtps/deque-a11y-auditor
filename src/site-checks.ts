// Checks that compare the pages of one automatic audit with each other: the same link or control named
// differently on different pages (WCAG 3.2.4), repeated navigation in a different order (WCAG 3.2.3), and
// different pages sharing one title (WCAG 2.4.2).
// Each page gives what speech-scan.ts listed: { case, url, title, heading, links: [{ name, href }], controls: [{ key, name }] }.
import { speechRule, speechRules } from "./speech-rules.ts";
import type { Run } from "./types.ts";

// What the speech scan listed for one page (speech-scan.ts collect), with the page's name.
export interface SitePage {
  case?: string | null;
  url?: string;
  title?: string;
  heading?: string;
  links?: { name: string; href: string; shared?: boolean; menu?: boolean; inPage?: boolean }[];
  controls?: { key: string; name: string }[];
  search?: boolean;
}

export interface SiteFinding {
  rule: string;
  page: string;
  pages: string[];
  summary: string;
}

// Counts and dates change from page to page without changing what a control is.
// A count also changes one word to many ("1 language", "27 languages"), so a plural s is dropped too.
const normal = (name: string) => name.toLowerCase().replace(/\d+/g, "#").replace(/[^\p{L}\p{N}#]+/gu, " ").trim().replace(/(\p{L}{3,})s\b/gu, "$1");
const pathOf = (address: string) => {
  try {
    const url = new URL(address);
    return url.origin + url.pathname.replace(/\/$/, "");
  } catch {
    return address;
  }
};
const quote = (value: string) => `"${value.length > 60 ? `${value.slice(0, 60)}…` : value}"`;

export function siteFindings(pages: SitePage[]) {
  const findings: SiteFinding[] = [];
  // Links to one destination: each page has its own set of names. Two pages with no name in common disagree.
  type Named = { name: string };
  // For each key, each page's names: the normalized name to the name as shown.
  type ByKey = Map<string, Map<string, Map<string, string>>>;
  const names = <T extends Named>(list: (page: SitePage) => T[] | undefined, keyOf: (item: T) => string | false | undefined): ByKey => {
    const byKey: ByKey = new Map();
    for (const page of pages) {
      for (const item of list(page) ?? []) {
        const key = keyOf(item);
        if (!key) continue;
        if (!byKey.has(key)) byKey.set(key, new Map());
        const perPage = byKey.get(key)!;
        const name = page.case ?? "";
        if (!perPage.has(name)) perPage.set(name, new Map());
        perPage.get(name)!.set(normal(item.name), item.name);
      }
    }
    return byKey;
  };
  const compare = (byKey: ByKey, describe: (key: string) => string) => {
    for (const [key, perPage] of byKey) {
      const entries = [...perPage];
      for (let first = 0; first < entries.length; first++) {
        // Names agree when they match, or when one holds the other as whole words ("W3C" and "W3C logo",
        // "Home" and "Home page"): consistent identification does not ask for identical words.
        const agree = (a: string, b: string) => a === b || ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `);
        const clash = entries.slice(first + 1).find(([, other]) => ![...other.keys()].some((name) => [...entries[first][1].keys()].some((mine) => agree(mine, name))));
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
  // 3.2.4.a asks that a component with one job is named the same wherever it repeats, such as the navigation and
  // footer. Links in the content name what they point to in their own sentence, and links to a place on the same
  // page (a skip link) go nowhere else, so neither is compared.
  compare(names((page) => page.links, (link) => link.href && link.shared !== false && !link.inPage && !/^(?:javascript:|#)/i.test(link.href) && pathOf(link.href)), (key: string) => `A link to ${key.replace(/^https?:\/\/[^/]+/, "") || "/"}`);
  compare(names((page) => page.controls, (control) => control.key), (key: string) => `The control ${key}`);

  // 3.2.3.a: links repeated in the site's navigation come in the same relative order on every page.
  // Each page's navigation links are taken in order. Two pages are compared only on the
  // destinations both have, leaving out each page's own address, since a menu often shows the current page as
  // plain text and its footer then holds the first link to it. A clash needs three shared destinations, so a
  // short pair of links that swaps places does not count.
  // Only links inside a navigation region (nav, role=navigation) count, since a footer's legal links and notes can
  // change with the page. A destination linked more than once on a page (a breadcrumb and the footer) is left out
  // of that page's order, since which of its places counts is unclear.
  const sequence = (page: SitePage) => {
    const own = pathOf(page.url ?? "");
    const keys = (page.links ?? []).filter((item) => item.shared !== false && item.menu !== false && !item.inPage && item.href && !/^(?:javascript:|#|mailto:|tel:)/i.test(item.href))
      .map((item) => pathOf(item.href)).filter((key) => key !== own);
    return keys.filter((key) => keys.indexOf(key) === keys.lastIndexOf(key));
  };
  const orders = pages.map((page) => ({ page, order: sequence(page) }));
  const nameOf = (page: SitePage, key: string) => page.links?.find((item) => item.href && pathOf(item.href) === key)?.name ?? key;
  clashes: for (let first = 0; first < orders.length; first++) {
    for (const second of orders.slice(first + 1)) {
      const a = orders[first];
      const ownA = pathOf(a.page.url ?? ""), ownB = pathOf(second.page.url ?? "");
      const common = a.order.filter((key) => second.order.includes(key) && key !== ownA && key !== ownB);
      if (common.length < 3) continue;
      const inB = second.order.filter((key) => common.includes(key));
      const at = common.findIndex((key, index) => key !== inB[index]);
      if (at < 0) continue;
      const moved = inB[at];
      findings.push({
        rule: "sr-inconsistent-navigation", page: second.page.case ?? "", pages: [a.page.case ?? "", second.page.case ?? ""],
        summary: `The repeated links come in a different order: ${quote(nameOf(a.page, common[at]))} comes before ${quote(nameOf(a.page, moved))} on ${a.page.case}, but after it on ${second.page.case}.`,
      });
      break clashes;
    }
  }

  // 2.4.5.a: a page can be found more than one way, such as the menu plus a search field, a site map or an A to Z
  // index. Checked only when at least three pages were visited and each has a menu, since a single page or a
  // short app has nothing to find.
  const menus = pages.filter((page) => (page.links ?? []).filter((item) => item.shared !== false && !item.inPage).length >= 5);
  const otherWay = (page: SitePage) => page.search || (page.links ?? []).some((item) => /\b(?:site ?map|a ?(?:to|-|–) ?z|index of)\b/i.test(`${item.name} ${item.href}`));
  if (pages.length >= 3 && menus.length === pages.length && !pages.some(otherWay)) {
    findings.push({
      rule: "sr-one-way", page: pages[0].case ?? "", pages: pages.map((page) => page.case ?? ""),
      summary: `No search field, site map, or A to Z index was found on any of the ${pages.length} pages visited, so the menu may be the only way to find a page.`,
    });
  }

  // One title on several addresses, while their main headings differ.
  const byTitle = Map.groupBy(pages.filter((page) => page.title), (page) => page.title!.toLowerCase());
  for (const group of byTitle.values()) {
    const distinct = [...new Map(group.map((page) => [pathOf(page.url ?? ""), page])).values()];
    const headings = new Set(distinct.map((page) => normal(page.heading ?? "")));
    // With no headings at all, nothing else tells the pages apart, as on the W3C demo ("Welcome to CityLights!").
    const unheaded = [...headings].every((heading) => !heading);
    if (distinct.length > 1 && (headings.size > 1 || unheaded)) {
      findings.push({
        rule: "sr-repeated-title", page: distinct[1].case ?? "", pages: distinct.map((page) => page.case ?? ""),
        summary: unheaded
          ? `${distinct.length} different pages share the title ${quote(group[0].title ?? "")}, and none has a heading that tells them apart.`
          : `${distinct.length} pages share the title ${quote(group[0].title ?? "")}, but their main headings differ: ${distinct.slice(0, 4).map((page) => quote(page.heading || "none")).join(", ")}.`,
      });
    }
  }
  return findings;
}

// Adds each finding to the run of the page it names, as a check with no screenshot, since the pages are closed.
export function addSiteFindings(runs: Run[], findings: SiteFinding[]) {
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
