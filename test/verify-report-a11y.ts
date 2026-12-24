// The report must itself be accessible, because people share it with anyone. Opens reports made by the
// earlier verification steps and fails on any axe-core violation or a keyboard problem the auditor finds.
import assert from "node:assert/strict";
import { access, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import axe from "axe-core";
import { chromium } from "playwright";
import { keyboardPass } from "../src/keyboard.ts";

const reports = ["results/sequence-control.html", "results/browser-verification.html", "results/discovery-fixture.html", "results/video-browser-all.html", "results/compare-fixture/guided/compare.html", "results/auto-practice/index.html"];
// The slide decks in docs/slides are checked with axe-core too; their keyboard use is the deck's own buttons.
const decks = ["docs/slides/demo.html", "docs/slides/deep-dive.html"];
const browser = await chromium.launch();
const problems = [];
try {
  for (const report of reports) {
    try {
      await access(report);
    } catch {
      problems.push(`${report} was not made by the earlier steps.`);
      continue;
    }
    for (const scheme of ["light", "dark"] as const) {
      const page = await browser.newPage({ colorScheme: scheme, viewport: { width: 1280, height: 900 } });
      await page.goto(pathToFileURL(resolve(report)).href);
      await page.evaluate(axe.source);
      const { violations } = await page.evaluate(() => window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] }));
      for (const violation of violations) problems.push(`${report} (${scheme}): ${violation.id} on ${violation.nodes.length} elements, first ${violation.nodes[0]?.target.join(" ")}`);
      if (scheme === "light") {
        const pass = await keyboardPass(page, { limit: 300 });
        for (const finding of pass.findings.filter((item) => ["kb-trap", "kb-focus-hidden", "kb-no-indicator", "kb-focus-order"].includes(item.rule) && item.result !== "needs-review")) {
          problems.push(`${report}: ${finding.rule}: ${finding.summary}`);
        }
      }
      await page.close();
    }
  }
  for (const deck of decks) {
    for (const scheme of ["light", "dark"] as const) {
      const page = await browser.newPage({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });
      await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
      await page.goto(pathToFileURL(resolve(deck)).href);
      await page.evaluate(axe.source);
      const { violations } = await page.evaluate(() => window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] }));
      for (const violation of violations) problems.push(`${deck} (${scheme}): ${violation.id} on ${violation.nodes.length} elements, first ${violation.nodes[0]?.target.join(" ")}`);
      // A picture of every slide of the demo deck, in the browser job's artifact, so a person can look at it.
      if (deck.endsWith("demo.html")) {
        const slides = await page.locator(".slide").count();
        await mkdir(resolve("results/slides"), { recursive: true });
        for (let index = 0; index < slides; index += 1) {
          if (index > 0) await page.locator("#next").click();
          await page.waitForTimeout(300);
          await page.screenshot({ path: resolve(`results/slides/demo-${scheme}-${String(index + 1).padStart(2, "0")}.png`) });
        }
      }
      await page.close();
    }
  }
} finally {
  await browser.close();
}
assert.deepEqual(problems, [], `The report has accessibility problems:\n${problems.join("\n")}`);
console.log(`Checked ${reports.length} reports and ${decks.length} slide decks in light and dark mode: no axe-core violations and no keyboard problems.`);
