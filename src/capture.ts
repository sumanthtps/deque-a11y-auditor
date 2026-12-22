import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { screenshotMasks, screenshotStyle } from "./evidence.ts";
import { crop, decodePng, drawFrame, encodePng } from "./png.ts";
import type { Rect, Rgb } from "./png.ts";
import type { NavStep, Run } from "./types.ts";
import type { Locator, Page } from "playwright";
import { messageOf } from "./files.ts";

const green: Rgb = [22, 135, 62];
const red: Rgb = [208, 28, 28];
const amber: Rgb = [214, 137, 0];
const blue: Rgb = [37, 99, 190];
const thickness = 4;
const gap = 3;
const context = 28;

// Green is only for a verified pass. Unverified results never share its color.
export function borderColor(result: string | undefined) {
  if (result === "pass") return green;
  if (result === "fail" || result === "runner-error") return red;
  return result === "observed" ? blue : amber;
}

function surround(box: Rect, margin: number, width: number, height: number): Rect | null {
  const x = Math.max(0, Math.floor(box.x - margin));
  const y = Math.max(0, Math.floor(box.y - margin));
  const right = Math.min(width, Math.ceil(box.x + box.width + margin));
  const bottom = Math.min(height, Math.ceil(box.y + box.height + margin));
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

async function elementBox(page: Page, locator: Locator | null | undefined) {
  if (!locator || !await locator.count()) return null;
  const read = () => locator.first().boundingBox({ timeout: 1500 }).catch(() => null);
  const view = page.viewportSize() ?? { width: Infinity, height: Infinity };
  const inside = (box: Rect | null) => box && box.y >= 0 && box.x >= 0 && box.y + box.height <= view.height && box.x + box.width <= view.width;
  let box = await read();
  if (box && !inside(box)) {
    await locator.first().scrollIntoViewIfNeeded({ timeout: 2500 }).catch(() => {});
    box = await read();
  }
  return box?.width && box.height ? box : null;
}

// Adds the paths to the step. One image supplies both views, so they show the same moment.
export async function captureStep(page: Page, entry: NavStep, { locator, run, report, viewport = false }: { locator: Locator | null | undefined; run: Run; report: string; viewport?: boolean }) {
  if (run.evidenceMode === "restricted") {
    entry.screenshotError = "Screenshots disabled in restricted evidence mode.";
    return;
  }
  try {
    const box = await elementBox(page, locator);
    if (!box && !viewport) {
      entry.screenshotError = "The step has no visible element.";
      return;
    }
    if (!box) entry.elementError = "The element is not visible, so it has no outline.";
    const image = decodePng(await page.screenshot({
      timeout: 5000, scale: "css", mask: screenshotMasks(page), maskColor: "#9aa5ab", style: screenshotStyle,
    }));
    const frame = box && surround(box, gap + thickness, image.width, image.height);
    if (frame) drawFrame(image, frame, borderColor(entry.result), thickness);
    const folder = `${basename(report, ".json")}-screenshots/${run.runId}`;
    await mkdir(join(dirname(report), folder), { recursive: true });
    if (frame) {
      const file = `${folder}/step-${entry.number}-element.png`;
      await writeFile(join(dirname(report), file), encodePng(crop(image, surround(frame, context, image.width, image.height) ?? frame)));
      entry.elementScreenshot = file;
    }
    if (viewport) {
      const file = `${folder}/step-${entry.number}.png`;
      await writeFile(join(dirname(report), file), encodePng(image));
      entry.screenshot = file;
    }
  } catch (error) {
    entry.screenshotError = messageOf(error);
  }
}
