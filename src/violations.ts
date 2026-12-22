import { mkdir, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, relative, resolve, sep } from "node:path";
import XlsxPopulate from "xlsx-populate";
import { checkpoints, impactLevels } from "./checkpoints.ts";
import { verdictOf } from "./guided.ts";
import type { Check, Guided, NavStep, Run, RunEntry } from "./types.ts";

type Link = { text: string; hyperlink: string };

export const headers = [
  "Rule ID", "Description", "Help", "Help URL", "Impact", "Manual SR", "Needs Review SR", "IGT",
  "Selector", "Summary", "Source Code", "Tags", "Found By", "Test Title", "Test URL", "Share URL",
  "Created At", "Screenshot URL", "Fixed At", "Fixed By", "Issue Type", "Comments",
];

const widths = [14, 40, 42, 40, 14, 14, 17, 10, 22, 54, 44, 29, 23, 30, 29, 23, 23, 24, 23, 20, 16, 60];
const dateFormat = 'yyyy-mm-dd hh:mm:ss "UTC"';
const rules = new Map(Object.values(checkpoints).map((rule) => [rule.id, rule]));

function webLink(value: string | null | undefined, display?: string): Link | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    return { text: display ?? value, hyperlink: url.href };
  } catch {
    return null;
  }
}

function screenshotLink(run: Run, step: NavStep | undefined, source: string, exportPath: string) {
  const image = step?.screenshot ?? step?.elementScreenshot;
  if (!image) return null;
  if (run.artifactBaseUrl) {
    const root = new URL(run.artifactBaseUrl);
    const url = new URL(image.split("/").map(encodeURIComponent).join("/"), root);
    return webLink(url.href, "Open screenshot");
  }
  const knownDirectory = dirname(resolve(source));
  const file = resolve(knownDirectory, image);
  if (!file.startsWith(knownDirectory + sep) || !file.endsWith(".png")) return null;
  const href = relative(dirname(resolve(exportPath)), file).split(sep).map(encodeURIComponent).join("/");
  return { text: "Open screenshot", hyperlink: href };
}

function display(value: unknown) {
  if (typeof value === "string") return value;
  return value == null ? "none" : JSON.stringify(value);
}

function issueSummary(check: Check) {
  if (check.summary) {
    return [check.summary, check.state && `Shown after pressing: ${(check.states ?? [check.state]).join(", ")}.`, check.pages && `Found on: ${check.pages.join(", ")}.`].filter(Boolean).join("\n");
  }
  if (check.id === checkpoints.focus.id) {
    return `Step ${check.step}, ${check.key}. Expected focus on ${check.expected}. Actual focus was ${display(check.actual)}.`;
  }
  const measured = check.announcements?.filter(Boolean).join(" / ") || "none captured";
  const message = check.id === checkpoints.status.id
    ? ` Message appeared: ${check.messageAppeared}. Focus stayed: ${check.focusStayed}.` : "";
  return `Step ${check.step}, ${check.key}. Expected ${display(check.expected)}. Announcements: ${measured}.${message}`;
}

// A person's answer to the finding's guided check, from the HTML report, kept with the fix steps.
function guidedComment(guided: Guided | null | undefined) {
  if (!guided?.answer) return null;
  const answer = ({ yes: "Yes", no: "No", "not-sure": "Not sure" } as Record<string, string>)[guided.answer] ?? guided.answer;
  const meaning = ({ problem: "a problem to fix", "no-problem": "no problem", "not-sure": "not decided" } as Record<string, string>)[verdictOf(guided.answer, guided.problemIf)];
  return [`Guided check: ${guided.question ?? ""}`.trim(), `Answer: ${answer} (${meaning})${guided.answeredAt ? `, ${guided.answeredAt.slice(0, 10)}` : ""}`, guided.note && `Note: ${guided.note}`].filter(Boolean).join("\n");
}

function fixSteps({ fix, verify, checkpoint }: Check) {
  if (!fix) return checkpoint ? `Deque checkpoint ${checkpoint}` : null;
  return [`Deque checkpoint ${checkpoint}`, "Fix", ...fix.map((step: string, index: number) => `${index + 1}. ${step}`), "Verify", ...verify ?? []].join("\n");
}

export async function writeViolations(output: string, entries: RunEntry[], options?: { buffer?: false; links?: Map<string, string> }): Promise<string>;
export async function writeViolations(output: string, entries: RunEntry[], options: { buffer: true; links?: Map<string, string> }): Promise<Buffer>;
export async function writeViolations(output: string, entries: RunEntry[], { buffer = false, links }: { buffer?: boolean; links?: Map<string, string> } = {}) {
  const path = resolve(output);
  const workbook = await XlsxPopulate.fromBlankAsync();
  const sheet = workbook.sheet(0).name("Violations").freezePanes(1, 1);
  for (const [index, width] of widths.entries()) sheet.column(index + 1).width(width);
  sheet.row(1).height(26);
  sheet.range("A1:V1").value([headers]).style({
    fontFamily: "Helvetica Neue", fontSize: 10, bold: true, fontColor: "FFFFFF", fill: "20545C",
    horizontalAlignment: "center", verticalAlignment: "center", wrapText: true,
  });
  let rowNumber = 1;

  for (const { run, source } of entries) {
    for (const check of run.checks ?? []) {
      if (!["fail", "advisory", "needs-review"].includes(check.result)) continue;
      const rule = rules.get(check.id) ?? check.rule;
      if (!rule) continue;
      const step = run.navigation?.find((entry) => entry.number === check.step);
      const created = new Date(step?.startedAt ?? run.startedAt ?? "");
      const detectedBy = check.foundBy ?? (check.id === checkpoints.focus.id || !["voiceover", "nvda"].includes(run.screenReader ?? "")
        ? "Playwright keyboard" : `${run.screenReader === "nvda" ? "NVDA" : "VoiceOver"} automation`);
      rowNumber++;
      const values: (string | number | Link | null | undefined)[] = [
        rule.id, rule.description, rule.help, webLink(rule.url), run.impact?.[rule.id] ?? rule.severity,
        "No", check.result === "needs-review" ? "Yes" : "No", null, check.selector ?? null, issueSummary(check), check.sourceCode ?? null,
        [...(rule.tags ?? []), ...(run.tags ?? []), ...(run.role ? [run.role] : [])].join(", "),
        detectedBy, run.case, webLink(run.target), webLink(run.shareUrl),
        Number.isNaN(created.valueOf()) ? null : created.valueOf() / 86400000 + 25569,
        links ? (links.has(`${source}\0${step?.number}`)
          ? { text: "Open screenshot", hyperlink: links.get(`${source}\0${step?.number}`)! } : null)
          : screenshotLink(run, step, source, output),
        null, null, check.issueType ?? "Violation", [guidedComment(check.guided), fixSteps(check)].filter(Boolean).join("\n\n") || null,
      ];
      sheet.row(rowNumber).height(64);
      sheet.range(`A${rowNumber}:V${rowNumber}`).style({
        fontFamily: "Helvetica Neue", fontSize: 10, fontColor: "17252D", verticalAlignment: "top", wrapText: true,
        ...(rowNumber % 2 === 0 ? { fill: "F2F7F7" } : {}),
      });
      for (const [index, value] of values.entries()) {
        const cell = sheet.cell(rowNumber, index + 1);
        if (typeof value === "object" && value?.hyperlink) {
          cell.value(value.text).hyperlink(value.hyperlink).style({ fontColor: "005A79", underline: true });
        } else if (value != null && typeof value !== "object") {
          cell.value(value);
        }
      }
      sheet.cell(`Q${rowNumber}`).style("numberFormat", dateFormat);
      sheet.cell(`S${rowNumber}`).style("numberFormat", dateFormat);
    }
  }
  sheet.range(`A1:V${Math.max(rowNumber, 2)}`).autoFilter();
  sheet.range(`E2:E${Math.max(rowNumber, 11)}`).dataValidation({
    type: "list", allowBlank: true, formula1: `"${impactLevels.join(",")}"`,
    showErrorMessage: true, errorTitle: "Invalid impact", error: "Select an impact from the list.",
  });

  if (buffer) return workbook.outputAsync();
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await workbook.toFileAsync(temporary);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  return path;
}
