// The lists a screen reader user jumps through: VoiceOver's rotor and NVDA's elements list show the
// page's headings, links, form fields, and landmarks out of context. This builds the same lists from
// the accessibility tree and flags entries that make no sense on their own.
import axe from "axe-core";
import type { Page } from "playwright";
import type { Finding } from "./types.ts";

export type QuickNavLists = Awaited<ReturnType<typeof quickNavLists>>;

export async function quickNavLists(page: Page) {
  await page.evaluate(axe.source);
  return page.evaluate(() => {
    window.axe.setup(document);
    const shown = (element: HTMLElement) => element.checkVisibility({ visibilityProperty: true }) || element.matches("[role=heading]");
    const name = (element: HTMLElement) => window.axe.commons.text.accessibleText(element).replace(/\s+/g, " ").trim();
    const role = (element: HTMLElement) => window.axe.commons.aria.getRole(element);
    const exposed = (element: HTMLElement) => !element.closest<HTMLElement>("[aria-hidden=true]") && shown(element);
    const selector = (element: HTMLElement) => window.axe.utils.getSelector(element);
    const headings = [...document.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6,[role=heading]")].filter(exposed)
      .map((element) => ({ level: Number(element.getAttribute("aria-level") || element.localName.slice(1)) || 2, text: name(element), target: selector(element) }));
    const links = [...document.querySelectorAll<HTMLElement>("a[href],[role=link]")].filter(exposed)
      .map((element) => {
        const link = element as HTMLAnchorElement;
        return { text: name(element), href: link.href ? new URL(link.href, location.href).href.split("#")[0] + (link.hash || "") : null, target: selector(element) };
      });
    const fields = [...document.querySelectorAll<HTMLElement>("input:not([type=hidden],[type=submit],[type=button],[type=reset],[type=image]),select,textarea,[role=textbox],[role=combobox],[role=searchbox],[role=spinbutton],[role=slider]")]
      .filter(exposed).map((element) => ({ text: name(element), role: role(element), target: selector(element) }));
    const landmarkSelector = "main,nav,aside,header,footer,form[aria-label],form[aria-labelledby],section[aria-label],section[aria-labelledby],search,[role=main],[role=navigation],[role=complementary],[role=banner],[role=contentinfo],[role=search],[role=region],[role=form]";
    const landmarks = [...document.querySelectorAll<HTMLElement>(landmarkSelector)].filter(exposed)
      .map((element) => ({ role: role(element), text: name(element), target: selector(element) })).filter((item) => item.role && !["generic", "none", "presentation"].includes(item.role));
    window.axe.teardown();
    return { headings, links, fields, landmarks };
  });
}

const vague = /^(?:click here|here|read more|more|learn more|details|more details|link|this link|continue|go|see more|view more|find out more|info)$/i;

// Findings for the lists. Only what the other checks do not already cover: links whose text is the same,
// or says nothing, but that go to different places, so the links list cannot tell them apart.
export function quickNavFindings(lists: QuickNavLists | null | undefined): Finding[] {
  if (!lists) return [];
  const findings: Finding[] = [];
  const groups = Map.groupBy(lists.links.filter((link) => link.text && link.href), (link) => link.text.toLowerCase());
  for (const [, same] of groups) {
    const places = new Set(same.map((link) => link.href));
    if (places.size < 2) continue;
    findings.push({
      rule: "nav-ambiguous-links", foundBy: "Screen reader lists", count: same.length, targets: same.slice(0, 10).map((link) => link.target),
      summary: `${same.length} links are all called "${same[0].text}" but go to ${places.size} different places, so the links list cannot tell them apart.`,
    });
  }
  const empty = lists.links.filter((link) => !link.text || vague.test(link.text));
  const lonely = empty.filter((link) => !findings.some((finding) => finding.targets.includes(link.target)));
  if (lonely.length) {
    findings.push({
      rule: "nav-ambiguous-links", foundBy: "Screen reader lists", count: lonely.length, targets: lonely.slice(0, 10).map((link) => link.target),
      summary: `In the links list, ${lonely.slice(0, 4).map((link) => `"${link.text || "unnamed"}"`).join(", ")} ${lonely.length === 1 ? "does" : "do"} not say where ${lonely.length === 1 ? "it goes" : "they go"}.`,
    });
  }
  return findings;
}
