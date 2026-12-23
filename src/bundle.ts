import JSZip from "jszip";
import { readScreenshot } from "./screenshot.ts";
import { writeViolations } from "./violations.ts";
import type { RunEntry } from "./types.ts";

export async function evidenceBundle(entries: RunEntry[]) {
  const zip = new JSZip();
  const links = new Map();
  for (const [index, { run, source }] of entries.entries()) {
    for (const step of run.navigation ?? []) {
      const image = step.screenshot ?? step.elementScreenshot;
      if (!image || !Number.isSafeInteger(step.number)) continue;
      const filename = `screenshots/run-${index + 1}-step-${step.number}.png`;
      try {
        zip.file(filename, await readScreenshot(source, image));
        links.set(`${source}\0${step.number}`, filename);
      } catch {
        // The workbook omits any screenshot that could not be included.
      }
    }
  }
  for (const [index, { run, source }] of entries.entries()) {
    for (const segment of run.focusMap ?? []) {
      try {
        zip.file(`maps/run-${index + 1}-focus-map-${segment.segment}.png`, await readScreenshot(source, segment.image));
      } catch {
        // A missing map leaves the rest of the bundle intact.
      }
    }
  }
  zip.file("violations.xlsx", await writeViolations("violations.xlsx", entries, { buffer: true, links }));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
