import { skippedPage } from "./app-context.ts";
import { acceptCookies } from "./consent.ts";
import { waitForQuietDom } from "./speech-scan.ts";
import type { BrowserContext } from "playwright";
import { messageOf } from "./files.ts";
import { openPage } from "./navigate.ts";

// Following these could sign out, change data, or start a download.
const unsafe = /(?:^|[^a-z])(?:(?:log|sign)(?:[\s_-]|%20)?(?:out|off)|delete|remove|destroy|unsubscribe|cancel|deactivate|revoke|reset|download|export|impersonate|switch(?:[\s_-]|%20)?account)(?:[^a-z]|$)/i;
const files = /\.(?:pdf|zip|gz|dmg|exe|msi|docx?|xlsx?|pptx?|csv|png|jpe?g|gif|svg|webp|ico|mp[34]|mov|webm|wav|xml|json|rss|atom|txt|css|js|mjs|ics)$/i;
const tracking = /^(?:utm_.*|gclid|fbclid|mc_[a-z]+|ref|source)$/i;

export function pageAddress(href: string, origin: string) {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.origin !== origin || !["http:", "https:"].includes(url.protocol)) return null;
  url.hash = "";
  for (const name of [...url.searchParams.keys()]) if (tracking.test(name)) url.searchParams.delete(name);
  url.searchParams.sort();
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.href;
}

// Pages in one section usually share a layout, such as /items/1 and /items/2.
export function sectionOf(address: string) {
  const url = new URL(address);
  const parts = url.pathname.split("/").filter(Boolean);
  const query = [...url.searchParams.keys()].sort().join("&");
  return `${parts.length > 1 ? `/${parts.slice(0, -1).join("/")}/*` : `/${parts.join("/")}`}${query ? `?${query}` : ""}`;
}

// 0: under the start page (/news/... from /news), 1: in the start page's folder (/demo/news.html from
// /demo/home.html), 2: anywhere else on the site.
export function nearness(start: string, address: string) {
  const [from, to] = [new URL(start).pathname, new URL(address).pathname];
  const below = from.endsWith("/") ? from : `${from}/`;
  if (to.startsWith(below) && to !== from) return 0;
  const folder = from.replace(/[^/]*$/, "");
  if (folder.length <= 1 || !to.startsWith(folder)) return 3;
  // A page beside the start page comes before one in a folder below it: on the W3C before-and-after demo, the
  // demo's own pages sit beside home.html, and the report and annotated copies sit in folders below.
  return to.slice(folder.length).includes("/") ? 2 : 1;
}

export const isUnsafeLink = (address: string, text: string) => unsafe.test(new URL(address).pathname + new URL(address).search) || unsafe.test(text);

// Finds pages by following links in the order they appear, so the same site gives the same list.
export interface FoundPage {
  url: string;
  title: string;
}

export interface UntestedPage {
  url: string;
  reason: string;
}

export interface FindOptions {
  url: string;
  limit: number;
  perSection: number;
  ready?: string;
  keepCookies?: boolean;
}

export async function findPages(context: BrowserContext, { url, limit, perSection, ready, keepCookies }: FindOptions) {
  let first = pageAddress(url, new URL(url).origin);
  if (!first) throw new Error(`${url} is not an http or https address.`);
  // Where the start page sent the scan when it moved to another site, as www.washington.edu/accesscomputing/AU
  // moves to projects.accesscomputing.uw.edu.
  let movedTo: string | undefined;
  const queue = [first];
  const known = new Set(queue);
  // How near each found address is to the start page, and whether its link was in the page's content (lower first).
  const rank = new Map<string, number>([[first, 0]]);
  const pages: FoundPage[] = [];
  const untested: UntestedPage[] = [];
  const sections = new Map<string, number>();
  const page = await context.newPage();
  try {
    while (queue.length) {
      const address = queue.shift()!;
      if (pages.length >= limit) {
        untested.push({ url: address, reason: "Page limit reached" });
        continue;
      }
      const section = sectionOf(address);
      if ((sections.get(section) ?? 0) >= perSection) {
        untested.push({ url: address, reason: `Similar to other pages in ${section}` });
        continue;
      }
      let links: { href: string; text: string; chrome?: boolean }[];
      try {
        const response = await openPage(page, address);
        if (response && response.status() >= 400) throw new Error(`HTTP ${response.status()}`);
        if (response && !/html/i.test(response.headers()["content-type"] ?? "html")) throw new Error("Not a web page");
        if (!keepCookies) await acceptCookies(page, { limit: pages.length ? 0 : 2500 });
        if (ready) await page.locator(ready).first().waitFor({ state: "visible", timeout: 15000 });
        await waitForQuietDom(page, { quiet: 400, limit: 4000 });
        let reached = pageAddress(page.url(), new URL(first).origin);
        // The start page itself may move to another site. With no ready selector there is no sign-in to protect,
        // so the scan follows it and tests that site instead.
        if (!reached && !pages.length && address === first && !ready) {
          reached = pageAddress(page.url(), new URL(page.url()).origin);
          if (reached) {
            first = movedTo = reached;
            rank.set(reached, 0);
          }
        }
        if (!reached) throw new Error("Leads to another site");
        if (reached !== address && reached !== movedTo && known.has(reached)) throw new Error("Leads to a page that is already listed");
        known.add(reached);
        // An SVG link's href is an object whose baseVal holds the address.
        links = await page.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>("a[href]")].filter((link) => !link.hasAttribute("download"))
          .map((link) => ({ href: String((link.href as unknown as SVGAnimatedString)?.baseVal ?? link.href), text: (link.innerText || link.getAttribute("aria-label") || "").trim().slice(0, 80),
            chrome: Boolean(link.closest("header,nav,footer,aside,[role=banner],[role=navigation],[role=contentinfo],[role=complementary]")) })));
      } catch (error) {
        // Without its first page there is nothing to test.
        if (!pages.length) throw new Error(`The first page could not be opened. ${messageOf(error).split("\n")[0]}`);
        untested.push({ url: address, reason: messageOf(error).split("\n")[0] });
        continue;
      }
      sections.set(section, (sections.get(section) ?? 0) + 1);
      pages.push({ url: !pages.length && movedTo ? movedTo : address, title: await page.title() });
      for (const { href, text, chrome } of links) {
        const next = pageAddress(href, new URL(first).origin);
        if (!next || known.has(next) || files.test(new URL(next).pathname)) continue;
        known.add(next);
        if (isUnsafeLink(next, text)) untested.push({ url: next, reason: "The link could sign out, change data, or download" });
        else if (skippedPage(next)) untested.push({ url: next, reason: "The app context says to skip it" });
        else queue.push(next);
        rank.set(next, nearness(first, next) * 2 + (chrome ? 1 : 0));
      }
      // Pages near the start page come first, and links in the page's content before links in the header,
      // navigation and footer: otherwise the logo, home and sign-in links that every page starts with use up
      // the page limit, and the pages next to the one asked for are never tested.
      queue.sort((a, b) => (rank.get(a) ?? 9) - (rank.get(b) ?? 9));
    }
  } finally {
    await page.close();
  }
  return { pages, untested, movedTo };
}
