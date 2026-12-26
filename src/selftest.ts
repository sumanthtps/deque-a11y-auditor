// Tests the auditor itself on a practice site with planted bugs (fixtures/practice). Every planted bug
// must be found, and the clean pages must produce no finding, so a change that makes the auditor miss
// something, or cry wolf, fails CI. Prints the catch rate and the false positives.
//
//   npm run selftest [-- --output results/selftest]
//   npm run selftest -- --electron fixtures/electron-practice   (every page inside an Electron window)
import "./env.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { scanState } from "./discover.ts";
import { serveFolder } from "./aria-at.ts";
import { messageOf } from "./files.ts";
import { electronBrowser, electronSetting } from "./electron.ts";

const folder = fileURLToPath(new URL("../fixtures/practice/", import.meta.url));

// One practice page: a planted bug with the rule groups that must catch it, or a clean page.
export interface PracticeEntry {
  page: string;
  bug?: string;
  clean?: boolean;
  expect?: string[][];
  fix?: string;
  fixVerified?: boolean;
  by?: string;
  explore?: boolean;
  submit?: boolean;
}

export interface Manifest {
  about?: string;
  pages: PracticeEntry[];
}

// What the scan found on one page.
export interface PracticeFinding {
  id: string;
  result: string;
  foundBy?: string;
  fix?: unknown;
  verified?: unknown;
}

export type Found = Record<string, { findings: PracticeFinding[]; error: string | null }>;

export type GradedPage = PracticeEntry & { raised: string[]; ok: boolean; error?: string | null; falsePositives?: string[]; missed?: string[][] };

// A page passes when each expected group has a rule that fired; a clean page passes with no findings.
export function grade(manifest: Manifest, found: Found) {
  const pages = manifest.pages.map((entry): GradedPage => {
    const rules = found[entry.page] ?? { findings: [] as PracticeFinding[], error: "not run" };
    // Any reported finding counts as a catch, a best-practice one included; clean pages only fail on fail or needs-review.
    // With by, only that tool's findings count for the planted bug.
    const raised = new Set(rules.findings.filter((finding) => entry.clean || !entry.by || finding.foundBy === entry.by).map((finding) => finding.id));
    if (entry.clean) {
      const falsePositives = rules.findings.filter((finding) => ["fail", "needs-review"].includes(finding.result)).map((finding) => finding.id);
      return { ...entry, raised: [...raised], ok: !rules.error && !falsePositives.length, falsePositives, error: rules.error };
    }
    const missed = (entry.expect ?? []).filter((group) => !group.some((rule: string) => raised.has(rule)));
    // The right fix must be suggested too, and checked on the page where the manifest asks for that.
    const fixed = !entry.fix || rules.findings.some((finding) => finding.fix === entry.fix && (!entry.fixVerified || finding.verified === true));
    if (!fixed) missed.push([`suggested fix ${entry.fix}${entry.fixVerified ? " (checked)" : ""}`]);
    return { ...entry, raised: [...raised], ok: !rules.error && !missed.length, missed, error: rules.error };
  });
  const planted = pages.filter((page) => !page.clean);
  const groups = planted.reduce((total, page) => total + (page.expect ?? []).length, 0);
  const caught = planted.reduce((total, page) => total + (page.expect ?? []).length - (page.missed?.filter((group) => !String(group[0]).startsWith("suggested fix")).length ?? (page.expect ?? []).length), 0);
  const fixes = planted.filter((page) => page.fix);
  const fixesRight = fixes.filter((page) => !page.missed?.some((group) => String(group[0]).startsWith("suggested fix"))).length;
  const falsePositives = pages.filter((page) => page.clean).reduce((total, page) => total + (page.falsePositives ?? []).length, 0);
  return { pages, groups, caught, catchRate: groups ? caught / groups : 1, falsePositives, fixes: fixes.length, fixesRight, ok: pages.every((page) => page.ok) };
}

export function gradeMarkdown(result: ReturnType<typeof grade>, label: string = process.platform) {
  const rows = result.pages.map((page) => `| ${page.page} | ${page.clean ? "clean page" : page.bug} | ${page.ok ? "yes" : "no"} | ${page.error ? `error: ${page.error}` : page.clean ? ((page.falsePositives ?? []).join(", ") || "none") : ((page.missed ?? []).map((group) => group.join(" or ")).join("; ") || "none")} | ${page.raised.join(", ") || "none"} |`);
  return [`## Auditor self-test (${label})`, "",
    `Caught ${result.caught} of ${result.groups} planted bugs (${(result.catchRate * 100).toFixed(0)}%). Right fix suggested for ${result.fixesRight} of ${result.fixes}. False positives on clean pages: ${result.falsePositives}.`, "",
    "| Page | Planted bug | Passed | Missed or false positives | Rules raised |", "|---|---|---|---|---|", ...rows].join("\n");
}

async function main() {
  const { values } = parseArgs({ options: { output: { type: "string", default: "results/selftest" }, page: { type: "string" }, "update-snapshots": { type: "boolean" }, electron: { type: "string" } } });
  // With --electron, each practice page opens inside the Electron app's window, so the catch rate shows
  // whether the checks find in an app what they find on a site.
  const electron = electronSetting(values.electron);
  const manifest: Manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
  const output = resolve(values.output);
  await mkdir(output, { recursive: true });
  const server = await serveFolder(folder);
  const browser = electron ? await electronBrowser(electron) : await chromium.launch();
  const browserName = electron ? "electron" : "chromium";
  const found: Found = {};
  const started = Date.now();
  try {
    for (const entry of manifest.pages.filter((item) => !values.page || item.page === values.page)) {
      const url = new URL(entry.page, server.url);
      const source = join(output, entry.page.replace(/\.html$/, ".json"));
      try {
        const run = await scanState(browser, { name: entry.page, actions: [] }, {
          url, target: entry.page, source, browserName, restricted: false, role: "practice", live: false, interact: true, tabLimit: 80,
          explore: entry.explore ? 80 : 0, exploreSeed: 1, submitForms: Boolean(entry.submit),
          // The saved trees are Playwright's Chromium's, and Electron's Chromium may expose a page a little differently.
          ariaBaseline: electron ? null : join(folder, "snapshots", entry.page.replace(/\.html$/, ".yml")), updateAria: values["update-snapshots"],
        });
        await writeFile(source, JSON.stringify(run, null, 2));
        // The practice pages' trees are committed, so a change to a page, or to how the browser exposes it, shows up.
        if (run.ariaTree?.created && process.env.CI) console.log(`ARIA_SNAPSHOT_BEGIN ${entry.page}\n${await readFile(join(folder, "snapshots", entry.page.replace(/\.html$/, ".yml")), "utf8")}ARIA_SNAPSHOT_END`);
        if (run.ariaTree?.changes?.length) run.errors = [...run.errors ?? [], `the accessibility tree changed: ${run.ariaTree.changes.slice(0, 6).join(" | ")}`];
        found[entry.page] = { findings: run.checks.filter((check) => check.rule).map((check) => ({ id: check.id, result: check.result, foundBy: check.foundBy, fix: check.suggestedFix?.template, verified: check.suggestedFix?.verified })), error: run.errors?.join("; ") || null };
      } catch (error) {
        found[entry.page] = { findings: [], error: messageOf(error) };
      }
      console.log(`${entry.page}: ${(found[entry.page].findings.map((finding) => `${finding.id} (${finding.result})`).join(", ")) || "no findings"}${found[entry.page].error ? ` [error: ${found[entry.page].error}]` : ""}`);
    }
  } finally {
    await browser.close();
    await server.close();
  }
  const result: ReturnType<typeof grade> & { seconds?: number } = grade(values.page ? { ...manifest, pages: manifest.pages.filter((item) => item.page === values.page) } : manifest, found);
  result.seconds = Math.round((Date.now() - started) / 1000);
  const markdown = gradeMarkdown(result, electron ? `${process.platform}, inside Electron ${browser.version()}` : process.platform);
  await writeFile(join(output, "summary.json"), JSON.stringify(result, null, 2));
  await writeFile(join(output, "summary.md"), markdown);
  if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, { flag: "a" });
  console.log(markdown);
  console.log(`SELFTEST_SUMMARY ${JSON.stringify({ platform: process.platform, ...(electron ? { electron: browser.version() } : {}), caught: result.caught, groups: result.groups, fixesRight: result.fixesRight, fixes: result.fixes, falsePositives: result.falsePositives, seconds: result.seconds })}`);
  process.exitCode = result.ok ? 0 : 1;
}

if (import.meta.main) main().catch((error) => { console.error(error.message); process.exitCode = 2; });
