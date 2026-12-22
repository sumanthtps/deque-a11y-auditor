import { acceptCookies } from "./consent.ts";
import { waitForQuietDom } from "./speech-scan.ts";
import type { BrowserContext } from "playwright";
import { messageOf } from "./files.ts";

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
  const first = pageAddress(url, new URL(url).origin);
  if (!first) throw new Error(`${url} is not an http or https address.`);
  const queue = [first];
  const known = new Set(queue);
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
      let links: { href: string; text: string }[];
      try {
        const response = await page.goto(address, { waitUntil: "domcontentloaded", timeout: 20000 });
        if (response && response.status() >= 400) throw new Error(`HTTP ${response.status()}`);
        if (response && !/html/i.test(response.headers()["content-type"] ?? "html")) throw new Error("Not a web page");
        if (!keepCookies) await acceptCookies(page, { limit: pages.length ? 0 : 2500 });
        if (ready) await page.locator(ready).first().waitFor({ state: "visible", timeout: 15000 });
        await waitForQuietDom(page, { quiet: 400, limit: 4000 });
        const reached = pageAddress(page.url(), new URL(first).origin);
        if (!reached) throw new Error("Leads to another site");
        if (reached !== address && known.has(reached)) throw new Error("Leads to a page that is already listed");
        known.add(reached);
        // An SVG link's href is an object whose baseVal holds the address.
        links = await page.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>("a[href]")].filter((link) => !link.hasAttribute("download"))
          .map((link) => ({ href: String((link.href as unknown as SVGAnimatedString)?.baseVal ?? link.href), text: (link.innerText || link.getAttribute("aria-label") || "").trim().slice(0, 80) })));
      } catch (error) {
        // Without its first page there is nothing to test.
        if (!pages.length) throw new Error(`The first page could not be opened. ${messageOf(error).split("\n")[0]}`);
        untested.push({ url: address, reason: messageOf(error).split("\n")[0] });
        continue;
      }
      sections.set(section, (sections.get(section) ?? 0) + 1);
      pages.push({ url: address, title: await page.title() });
      for (const { href, text } of links) {
        const next = pageAddress(href, new URL(first).origin);
        if (!next || known.has(next) || files.test(new URL(next).pathname)) continue;
        known.add(next);
        if (isUnsafeLink(next, text)) untested.push({ url: next, reason: "The link could sign out, change data, or download" });
        else queue.push(next);
      }
    }
  } finally {
    await page.close();
  }
  return { pages, untested };
}
