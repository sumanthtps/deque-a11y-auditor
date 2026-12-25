// Screenshots of the whole run, beside the report: each page as it loaded and each part of it that a press
// opened (a menu, a dialog, a panel). With the video (video.ts) they show what the run saw. On by default:
//
//   A11Y_SCREENSHOTS  on (default) or off. Off keeps only the screenshots of each finding's element.
//
// They follow the evidence setting: typed text and private fields are hidden, and private evidence
// (A11Y_EVIDENCE=private) takes none, because a picture of a page shows its content.
import { mkdir } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import type { Page } from "playwright";
import { screenshotMasks, screenshotStyle } from "./evidence.ts";
import { messageOf } from "./files.ts";
import type { Run, RunScreenshot } from "./types.ts";

export function screenshotSetting(env: NodeJS.ProcessEnv = process.env) {
  const value = (env.A11Y_SCREENSHOTS || "on").trim().toLowerCase();
  if (!["on", "off"].includes(value)) throw new Error(`A11Y_SCREENSHOTS must be on or off; got "${value}".`);
  return value === "on";
}

// The folder a run's own pictures go in, beside its JSON: page-1.json keeps them in page-1-screenshots/run/.
export const runShotFolder = (reportPath: string) => join(dirname(reportPath), `${basename(reportPath, ".json")}-screenshots`, "run");

// Very long pages are cut at this height, so one picture stays a few hundred kilobytes.
const tallest = 9000;

// Takes one picture and lists it on the run. JPEG keeps a full page small; a failure is noted, never fatal.
export async function takeRunShot(page: Page, run: Run, reportPath: string, { kind, label, fullPage = true }: { kind: RunScreenshot["kind"]; label: string; fullPage?: boolean }) {
  if (run.evidenceMode === "restricted") return null;
  const folder = runShotFolder(reportPath);
  const number = (run.screenshots?.length ?? 0) + 1;
  const file = join(folder, `${String(number).padStart(2, "0")}-${kind}.jpg`);
  try {
    await mkdir(folder, { recursive: true });
    const size = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight, view: innerWidth }));
    const height = Math.min(size.height, tallest);
    await page.screenshot({
      path: file, type: "jpeg", quality: 70, scale: "css", timeout: 15_000, animations: "disabled", fullPage,
      ...(fullPage && size.height > tallest ? { clip: { x: 0, y: 0, width: Math.max(size.view, Math.min(size.width, 2400)), height } } : {}),
      mask: screenshotMasks(page), maskColor: "#9aa5ab", style: screenshotStyle,
    });
    const shot: RunScreenshot = { kind, label: `${label}${fullPage && size.height > tallest ? ` (the first ${tallest} pixels of a ${size.height} pixel page)` : ""}`, file: relative(dirname(reportPath), file).split(sep).join("/") };
    (run.screenshots ??= []).push(shot);
    return shot;
  } catch (error) {
    // Noted for review, not as an error: a missing picture does not make the page untested.
    (run.review ??= []).push({ id: "screenshot-failed", help: `The screenshot "${label}" could not be taken: ${messageOf(error)}`, count: 1 });
    return null;
  }
}
