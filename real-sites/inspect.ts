// Test-only: facts for a hand audit of each page, independent of the auditor's own rules.
// For each address: the browser's accessibility tree (computed names and roles), images, links, form
// controls, headings, landmarks, the Tab path with whether focus is visible, and a full-page picture.
import { chromium } from "playwright";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [, , listFile, outDir] = process.argv;
const pages = JSON.parse(readFileSync(listFile, "utf8")) as { site: string; url: string }[];
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch();
for (const [index, item] of pages.entries()) {
  const name = `${item.site}-${index}`;
  const context = await browser.newContext({ locale: "en-US", viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const facts: Record<string, unknown> = { ...item };
  try {
    await page.goto(item.url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(4000);
    facts.finalUrl = page.url();
    facts.dom = await page.evaluate(() => {
      const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
      const vis = (el: Element) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
      const path = (el: Element) => { const parts: string[] = []; let e: Element | null = el; while (e && parts.length < 4) { parts.unshift(e.tagName.toLowerCase() + (e.id ? `#${e.id}` : "") + (e.classList.length ? "." + [...e.classList].slice(0, 2).join(".") : "")); e = e.parentElement; } return parts.join(" > "); };
      const ids = [...document.querySelectorAll("[id]")].map((e) => e.id);
      const dupIds = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
      return {
        title: document.title, lang: document.documentElement.getAttribute("lang"),
        viewport: document.querySelector('meta[name="viewport"]')?.getAttribute("content") ?? null,
        headings: [...document.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading]")].filter(vis).map((h) => `${h.tagName}${h.getAttribute("aria-level") ? "/" + h.getAttribute("aria-level") : ""}: ${text(h)}`),
        landmarks: [...document.querySelectorAll("main,nav,header,footer,aside,[role=main],[role=navigation],[role=banner],[role=contentinfo],[role=search],[role=complementary]")].map((e) => `${e.tagName.toLowerCase()}${e.getAttribute("role") ? "[role=" + e.getAttribute("role") + "]" : ""}${e.getAttribute("aria-label") ? ' "' + e.getAttribute("aria-label") + '"' : ""}`),
        images: [...document.querySelectorAll("img,svg,[role=img],input[type=image],area")].filter(vis).slice(0, 150).map((e) => ({ tag: e.tagName.toLowerCase(), src: (e.getAttribute("src") ?? "").split("/").pop()?.slice(0, 60), alt: e.getAttribute("alt"), role: e.getAttribute("role"), hidden: e.closest("[aria-hidden=true]") ? true : undefined, label: e.getAttribute("aria-label") ?? e.querySelector?.("title")?.textContent ?? undefined, inLink: Boolean(e.closest("a,button")), w: Math.round(e.getBoundingClientRect().width), path: path(e) })),
        dupIds: dupIds.slice(0, 30),
        positiveTabindex: [...document.querySelectorAll("[tabindex]")].filter((e) => Number(e.getAttribute("tabindex")) > 0).map(path).slice(0, 20),
        clickableNoRole: [...document.querySelectorAll("div,span")].filter((e) => vis(e) && (e as HTMLElement).onclick && !e.getAttribute("role") && !e.hasAttribute("tabindex")).map(path).slice(0, 20),
        iframes: [...document.querySelectorAll("iframe")].filter(vis).map((f) => ({ title: f.getAttribute("title"), src: (f.getAttribute("src") ?? "").slice(0, 80) })),
        autoplayMedia: [...document.querySelectorAll("video,audio")].map((m) => ({ tag: m.tagName, autoplay: (m as HTMLMediaElement).autoplay, controls: (m as HTMLMediaElement).controls, tracks: m.querySelectorAll("track").length })),
      };
    });
    // Computed names and roles from Chromium's accessibility tree.
    const cdp = await context.newCDPSession(page);
    const { nodes } = await cdp.send("Accessibility.getFullAXTree") as { nodes: any[] };
    const interesting = new Set(["link", "button", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "tab", "menuitem", "slider", "spinbutton", "image", "img", "listbox", "option", "treeitem"]);
    facts.ax = nodes.filter((n) => !n.ignored && interesting.has(n.role?.value)).slice(0, 400).map((n) => ({
      role: n.role.value, name: n.name?.value ?? "", nameFrom: n.name?.sources?.find((s: any) => s.value)?.type,
      props: Object.fromEntries((n.properties ?? []).filter((p: any) => ["expanded", "pressed", "checked", "selected", "hasPopup", "invalid", "required", "focusable"].includes(p.name)).map((p: any) => [p.name, p.value.value])),
    }));
    facts.axNoName = (facts.ax as any[]).filter((n) => !n.name && n.role !== "option").length;
    // Tab path: what gets focus, its name, and whether it looks different with focus.
    const tabs: unknown[] = [];
    await page.locator("body").click({ position: { x: 1, y: 1 } }).catch(() => {});
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return { tag: el.tagName.toLowerCase(), text: (el.getAttribute("aria-label") || el.textContent || el.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 60), outline: `${s.outlineStyle} ${s.outlineWidth}`, shadow: s.boxShadow !== "none", onScreen: r.bottom > 0 && r.right > 0 && r.width > 0, inIframe: false };
      });
      tabs.push(stop);
    }
    facts.tabs = tabs;
    await page.screenshot({ path: join(outDir, `${name}.png`), fullPage: true, timeout: 30000 }).catch(() => page.screenshot({ path: join(outDir, `${name}.png`) }));
    writeFileSync(join(outDir, `${name}.html`), await page.content());
    writeFileSync(join(outDir, `${name}.aria.yml`), await page.locator("body").ariaSnapshot().catch(() => ""));
  } catch (error) {
    facts.error = (error as Error).message;
  }
  writeFileSync(join(outDir, `${name}.json`), JSON.stringify(facts, null, 1));
  await context.close();
  console.log(`${name}: ${facts.error ?? "ok"}`);
}
await browser.close();

// Print a compact digest of every page to the log.
import { readdirSync } from "node:fs";
for (const file of readdirSync(outDir).filter((name) => name.endsWith(".json")).sort()) {
  const f = JSON.parse(readFileSync(join(outDir, file), "utf8"));
  const d = f.dom ?? {};
  console.log(`\n######## ${file} ${f.url} -> ${f.finalUrl} ${f.error ?? ""}`);
  console.log(`title="${d.title}" lang=${d.lang} viewport="${d.viewport}" dupIds=${JSON.stringify(d.dupIds)} posTabindex=${JSON.stringify(d.positiveTabindex)}`);
  console.log(`headings: ${(d.headings ?? []).slice(0, 40).join(" | ")}`);
  console.log(`landmarks: ${(d.landmarks ?? []).join(", ")}`);
  console.log(`iframes: ${JSON.stringify(d.iframes)} media: ${JSON.stringify(d.autoplayMedia)} clickableNoRole: ${JSON.stringify(d.clickableNoRole)}`);
  console.log(`images (${(d.images ?? []).length}):`);
  for (const i of d.images ?? []) console.log(`  ${i.tag} alt=${i.alt === null ? "MISSING" : JSON.stringify(i.alt)} role=${i.role} label=${JSON.stringify(i.label)} hidden=${i.hidden ?? false} inLink=${i.inLink} w=${i.w} src=${i.src} @ ${i.path}`);
  const ax = f.ax ?? [];
  console.log(`ax controls (${ax.length}), no name: ${f.axNoName}`);
  for (const n of ax) if (n.role !== "option") console.log(`  ${n.role} "${String(n.name).slice(0, 80)}" from=${n.nameFrom} ${JSON.stringify(n.props)}`);
  console.log(`tab path:`);
  for (const [k, t] of (f.tabs ?? []).entries()) console.log(`  ${k + 1}: ${t ? `${t.tag} "${t.text}" outline=${t.outline} shadow=${t.shadow} onScreen=${t.onScreen}` : "(body/none)"}`);
}
