import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import axe from "axe-core";
import JSZip from "jszip";
import XlsxPopulate from "xlsx-populate";
import { scanSpeech } from "../src/speech-scan.ts";
import { headers } from "../src/violations.ts";
import type { Page } from "playwright";

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ acceptDownloads: true });
  await page.goto(new URL("../results/browser-focus.html", import.meta.url).href);
  assert.equal(await page.getByText("Step 7 · Tab", { exact: true }).count(), 1);
  const image = page.getByRole("img", { name: "Browser viewport after step 7" });
  await image.waitFor({ state: "visible" });
  assert.ok(await image.evaluate((element: HTMLImageElement) => element.naturalWidth) > 0, "The report contains an embedded failure screenshot");
  assert.ok(await page.getByRole("button", { name: /^Element at step 5, passed/ }).isVisible(), "Passed steps show their element without expanding");
  assert.ok(await page.getByRole("button", { name: /^Element at step 7, failed/ }).isVisible());

  // The report must meet the rules it reports on.
  const findings = async (target: Page) => {
    await target.evaluate(axe.source);
    const { violations } = await target.evaluate(() => window.axe.run(document));
    const { findings: speech, skipped } = await scanSpeech(target);
    assert.deepEqual(skipped, []);
    return [...violations.map(({ id, nodes }) => `${id} ${nodes[0].html.slice(0, 120)}`),
      ...speech.filter(({ result }) => result === "fail").map(({ rule, summary }) => `${rule} ${summary}`)];
  };
  for (const [report, colorScheme, width] of [["browser-focus", "light", 1280], ["discovery-fixture", "light", 1280], ["discovery-fixture", "dark", 375]] as [string, "light" | "dark", number][]) {
    // The export script and its styles need the page's own policy lifted only for this injected test code.
    const context = await browser.newContext({ colorScheme, viewport: { width, height: 900 }, bypassCSP: true });
    const tested = await context.newPage();
    await tested.goto(new URL(`../results/${report}.html`, import.meta.url).href);
    await tested.locator("details").evaluateAll((all: HTMLDetailsElement[]) => all.forEach((item) => { item.open = true; }));
    assert.deepEqual(await findings(tested), [], `${report} ${colorScheme}`);
    assert.ok(await tested.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${report} must fit ${width}px`);
    await context.close();
  }

  assert.equal(await page.locator(".summary", { hasText: "—" }).count(), 0, "A result without a message shows no placeholder");
  const visible = () => page.locator("li[data-result]:visible").count();
  const everything = await visible();
  const result = page.getByLabel("Result", { exact: true });
  await result.selectOption("fail");
  assert.equal(await visible(), 1);
  assert.equal(await page.locator("#shown").innerText(), `Showing 1 of ${everything} results`);
  assert.equal(await page.getByRole("button", { name: "Clear filters" }).isEnabled(), true);
  await result.selectOption("");
  assert.equal(await visible(), everything);
  // Screenshots open full size in a dialog, and Escape returns to the screenshot that opened it.
  const thumbnail = page.getByRole("button", { name: /^Element at step 7, failed\W+open full size$/ });
  await thumbnail.click();
  const viewer = page.getByRole("dialog", { name: "Element at step 7, failed" });
  await viewer.waitFor({ state: "visible" });
  assert.ok(await viewer.getByRole("img", { name: "Element at step 7, failed" }).evaluate((element: HTMLImageElement) => element.naturalWidth > 0));
  await page.keyboard.press("Escape");
  await viewer.waitFor({ state: "hidden" });
  assert.equal(await thumbnail.evaluate((element) => element === document.activeElement), true, "Focus returns to the screenshot");
  await page.getByLabel("Search results").fill("no such text");
  assert.equal(await visible(), 0);
  await page.getByLabel("Search results").fill("");
  assert.equal(await visible(), everything);

  // The dashboard's bars filter the list: a kind of problem here, on the discovery report.
  const dashboardPage = await browser.newPage();
  await dashboardPage.goto(new URL("../results/discovery-fixture.html", import.meta.url).href);
  // The charts are folded so the report opens on the results; opening them shows the bars.
  await dashboardPage.locator(".dash-fold > summary").click();
  const bar = dashboardPage.locator('button[data-set^="category:"]').first();
  const before = await dashboardPage.locator("#shown").innerText();
  await bar.click();
  assert.equal(await bar.getAttribute("aria-pressed"), "true");
  assert.notEqual(await dashboardPage.locator("#shown").innerText(), before, "A dashboard bar filters the results");
  await bar.click();
  assert.equal(await dashboardPage.locator("#shown").innerText(), before, "Pressing the bar again shows everything");
  await dashboardPage.close();

  const [json] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download JSON" }).click(),
  ]);
  const evidence = JSON.parse(await readFile(await json.path(), "utf8"));
  assert.equal(evidence[0].navigation[6].after, "body");
  assert.equal(evidence[0].navigation[6].result, "fail");

  const [html] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download HTML" }).click(),
  ]);
  const exported = await readFile(await html.path(), "utf8");
  assert.match(exported, /data:image\/png;base64,/);
  assert.match(exported, /Step 7/);

  const [excel] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Download Excel", exact: true }).click(),
  ]);
  const workbook = await XlsxPopulate.fromFileAsync(await excel.path());
  const sheet = workbook.sheet("Violations");
  assert.deepEqual(sheet.range("A1:V1").value()[0], headers);
  assert.equal(sheet.cell("A2").value(), "2.4.3.a");
  assert.equal(sheet.cell("F2").value(), "No");
  assert.equal(sheet.cell("G2").value(), "No");
  assert.equal(sheet.cell("I2").value(), "#details");
  assert.match(String(sheet.cell("K2").value()), /tabindex="-1"/);
  assert.match(sheet.cell("D2").hyperlink() ?? "", /dequeuniversity\.com/);
  assert.match(sheet.cell("R2").hyperlink() ?? "", /step-7\.png$/);
  assert.equal(sheet.cell("A3").value(), undefined);
  assert.equal(typeof sheet.cell("Q2").value(), "number");
  const [bundle] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Download Excel and screenshots", exact: true }).click(),
  ]);
  const zip = await JSZip.loadAsync(await readFile(await bundle.path()));
  const bundledWorkbook = await XlsxPopulate.fromDataAsync(await zip.file("violations.xlsx")!.async("nodebuffer"));
  const imageLink = bundledWorkbook.sheet("Violations").cell("R2").hyperlink();
  assert.ok(zip.file(imageLink ?? ""), "The archived workbook must have its linked PNG beside it");
  console.log("Verified the navigation timeline, embedded PNG, and portable Excel screenshot bundle.");
} finally {
  await browser.close();
}
