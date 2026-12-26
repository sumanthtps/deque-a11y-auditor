// All 80 checkpoints in the Deque axe Auditor Checkpoint Guidelines (79 with their own section, and 2.5.7.a,
// which the guidelines name for WCAG 2.2 audits), and what this auditor checks for each:
//
//   full      a scripted check decides the common failures, and planted bugs or W3C test cases prove it
//   partial   scripted checks find some failures; a person (helped by an AI check, where there is one) judges the rest
//   judgment  the auditor only points a person at candidates; the person decides
//   none      nothing here checks it yet
//
// The rules for each checkpoint come from the rule tables (speech-rules.ts), so the map cannot drift from the
// code; each row adds the axe-core rules and related page-scan rules that bear on it.
//
//   node src/checkpoint-map.ts [--output docs/checkpoint-map.md]
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { axeCheckpoints, speechRules } from "./speech-rules.ts";

export type CheckpointStatus = "full" | "partial" | "judgment" | "none";
type Row = [id: string, title: string, page: number | null, status: CheckpointStatus, person: string, related: string[]];

// Rules whose checkpoint is a bare WCAG criterion with one Deque checkpoint.
const aliases: Record<string, string> = { "1.2.2": "1.2.2.a", "1.3.5": "1.3.5.a", "1.4.5": "1.4.5.a", "1.4.13": "1.4.13.a", "2.2.1": "2.2.1.a", "2.2.2": "2.2.2.a", "3.2.4": "3.2.4.a" };

// [checkpoint, title, page in the guidelines, status, what a person still decides, related rules]
export const checkpoints: Row[] = [
  ["1.1.1.a", "Alternative Text (Active Images)", 6, "partial", "Whether the text says where the link or button goes.", ["link-name", "button-name", "sr-placeholder-alt"]],
  ["1.1.1.b", "Alternative Text (Informative Images)", 9, "partial", "Whether the text fits the image (an AI check helps).", []],
  ["1.1.1.c", "Alternative Text (Complex Images)", 12, "partial", "Whether a chart or diagram has a full description nearby.", ["sr-chart-data"]],
  ["1.1.1.d", "Alternative Text (Decorative Images)", 15, "partial", "Whether an image is really decorative.", []],
  ["1.1.1.e", "Alternative Text (CSS Images)", 17, "judgment", "Whether a background image carries meaning.", []],
  ["1.1.1.f", "Alternative Text (Input Type Images)", 18, "partial", "Whether the text says what the image button does.", []],
  ["1.1.1.g", "Alternative Text (Captcha)", 19, "judgment", "Whether the text says what the CAPTCHA is for, and whether the other option works.", []],
  ["1.1.1.h", "Alternative Text (Audio or Video)", 21, "partial", "Whether the text next to a player really names the clip.", []],
  ["1.2.1.a", "Text Transcript (Prerecorded Audio Only)", 23, "partial", "Whether the transcript is complete and matches the audio.", []],
  ["1.2.1.b", "Text or Audio Description (Prerecorded Video Only - No Dialogue)", 24, "none", "Whether a text or audio description matches the silent video.", []],
  ["1.2.2.a", "Captions (Prerecorded)", 26, "partial", "Whether the captions are accurate and in sync.", ["video-caption"]],
  ["1.2.3.a", "Text or Audio Description (Prerecorded Video - with Dialogue)", 28, "none", "Whether a description or text alternative matches the video.", []],
  ["1.2.4.a", "Captions (Live)", 30, "none", "Whether a live stream has captions.", []],
  ["1.2.5.a", "Audio Descriptions (Prerecorded)", 31, "none", "Whether the video has audio description.", []],
  ["1.3.1.a", "Semantics", 33, "partial", "Other meaning carried only by layout or styling.", []],
  ["1.3.1.b", "Data Tables", 35, "partial", "Whether complex tables tie each cell to the right headers.", []],
  ["1.3.1.c", "Programmatic Labels", 38, "partial", "Whether each label is tied to the right field.", ["label", "select-name", "sr-placeholder-label"]],
  ["1.3.1.d", "Group Related Form Elements", 39, "partial", "Whether a group name is clear.", []],
  ["1.3.1.e", "Headings", 41, "partial", "Whether heading levels match the structure.", []],
  ["1.3.1.f", "Lists", 44, "partial", "Other content that looks like a list.", []],
  ["1.3.2.a", "Reading Order", 46, "partial", "Whether the reading order makes sense where the layout is complex.", []],
  ["1.3.3.a", "Visual Cues", 49, "judgment", "Whether the instructions also name the control, and other wordings.", []],
  ["1.3.3.b", "Sound Cues", 50, "judgment", "Whether something on screen goes with the sound, and other wordings.", ["sr-sensory-only"]],
  ["1.3.4.a", "Device Orientation", 51, "partial", "A page locked to one orientation by a script.", ["css-orientation-lock"]],
  ["1.3.5.a", "Identify Input Purpose", 53, "partial", "Personal fields without the right autocomplete value, other than sign-in fields.", ["autocomplete-valid"]],
  ["1.4.1.a", "Color as Information", 54, "judgment", "Whether colour alone carries meaning anywhere else.", []],
  ["1.4.1.b", "Link Color Contrast", 56, "partial", "Links that axe-core cannot measure, such as over images.", ["link-in-text-block"]],
  ["1.4.2.a", "Audio Control", 58, "partial", "Whether audio that plays can be paused or muted.", ["no-autoplay-audio"]],
  ["1.4.3.a", "Color Contrast (regular text)", 59, "partial", "Text over images and gradients.", ["color-contrast"]],
  ["1.4.3.b", "Color Contrast (large text)", 61, "partial", "Large text over images and gradients.", ["color-contrast"]],
  ["1.4.4.a", "Resize (200%)", 64, "partial", "Whether text can be read at 200% zoom without loss.", ["meta-viewport"]],
  ["1.4.5.a", "Images of Text", 66, "judgment", "Whether a picture of words could be real text.", []],
  ["1.4.10.a", "Reflow", 68, "partial", "Lost content and two-way scrolling at 320 pixels wide.", ["kb-reflow-order"]],
  ["1.4.11.a", "Non-Text Contrast - Active User Interface Components", 70, "partial", "Borders drawn with shadows or images, icon-only controls, and sliders.", []],
  ["1.4.11.b", "Non-Text Contrast - States of User Interface Components", 73, "none", "Contrast of focus, checked and selected states.", []],
  ["1.4.11.c", "Non-Text Contrast - Graphical Objects", 76, "none", "Contrast of chart lines and other graphics.", []],
  ["1.4.12.a", "Text Spacing", 78, "partial", "Text that is cut off when spacing grows.", ["avoid-inline-spacing"]],
  ["1.4.13.a", "Content on Hover or Focus", 80, "partial", "Whether hover content can be dismissed and kept open.", ["kb-hover-only", "kb-escape"]],
  ["2.1.1.a", "Keyboard Navigation", 82, "partial", "Actions that need a mouse gesture or drag.", []],
  ["2.1.1.b", "Shortcut Keys", 85, "partial", "Whether shortcut keys are documented and can be changed.", []],
  ["2.1.2.a", "Keyboard Trap", 86, "partial", "Traps that the scripted keys do not reach.", []],
  ["2.1.4.a", "Character Key Shortcuts", 87, "partial", "Shortcuts on keys the check does not press.", []],
  ["2.2.1.a", "Timing Adjustable", 89, "partial", "Other time limits, such as session timeouts.", ["meta-refresh"]],
  ["2.2.2.a", "Pause, Stop, or Hide Content", 91, "partial", "Other moving or blinking content.", ["blink", "marquee"]],
  ["2.2.2.b", "Automatically Updating Content", 92, "partial", "Content that updates itself without moving, such as a ticker.", ["sr-moving-no-pause"]],
  ["2.3.1.a", "Flashing Content", 93, "none", "Content that flashes more than three times a second.", []],
  ["2.4.1.a", "Skip Navigation, Headings or Landmarks", 95, "partial", "Other ways to bypass repeated content.", []],
  ["2.4.1.b", "Titles on Frames", 98, "partial", "Whether a frame title says what the frame holds.", ["frame-title"]],
  ["2.4.2.a", "Titles on Pages", 99, "partial", "Whether a title describes its page.", []],
  ["2.4.3.a", "Focus Order", 101, "partial", "Whether the focus order makes sense in complex layouts.", []],
  ["2.4.4.a", "Link Purpose (In Context)", 103, "partial", "Whether a link with context says where it goes (an AI check helps).", []],
  ["2.4.5.a", "Multiple Ways", 106, "judgment", "Whether related links, a table of contents, or other ways lead to each page.", []],
  ["2.4.6.a", "Descriptive Headings", 107, "judgment", "Whether headings describe their sections (an AI check helps).", []],
  ["2.4.6.b", "Descriptive Labels", 108, "judgment", "Whether labels describe their fields (an AI check helps).", []],
  ["2.4.7.a", "Focus Visible", 110, "full", "Nothing in the common cases.", []],
  ["2.5.1.a", "Pointer Gestures", 112, "none", "Actions that need a path or multi-point gesture.", []],
  ["2.5.2.a", "Pointer Cancellation", 114, "none", "Whether an action fires on the up event and can be cancelled.", []],
  ["2.5.3.a", "Label in Name", 115, "full", "Nothing in the common cases.", []],
  ["2.5.4.a", "Motion Actuation", 117, "none", "Actions started by moving the device.", []],
  ["3.1.1.a", "Default Page Language", 119, "full", "Nothing in the common cases.", []],
  ["3.1.2.a", "Language of Parts", 120, "partial", "Short phrases in another language.", []],
  ["3.2.1.a", "Context Changes (on Focus)", 121, "full", "Nothing in the common cases.", []],
  ["3.2.2.a", "Context Changes (on Input)", 122, "partial", "Text fields, check boxes and leaving a field.", []],
  ["3.2.3.a", "Consistent Navigation Patterns", 124, "partial", "Search fields and other repeated components, and pages the crawl did not reach.", []],
  ["3.2.4.a", "Consistent Identification", 125, "partial", "Other components with one job, such as icons.", []],
  ["3.3.1.b", "Errors Identification", 126, "partial", "Errors that appear only after real input.", []],
  ["3.3.2.a", "Visible Labels", 128, "partial", "Whether each field has a visible label that stays.", ["label"]],
  ["3.3.2.b", "Missing Instructions", 130, "judgment", "Whether formats and limits are explained.", []],
  ["3.3.2.c", "Required Form Fields", 132, "partial", "Whether required fields are marked visibly.", []],
  ["3.3.3.a", "Error Suggestion", 134, "none", "Whether an error message suggests a fix.", []],
  ["3.3.4.a", "Error Prevention (Legal, Financial, Data)", 136, "none", "Whether legal, money or data steps can be checked and undone.", []],
  ["4.1.1.a", "Complete Start and End Tags", 138, "none", "Obsolete in WCAG 2.2: browsers repair markup.", []],
  ["4.1.1.b", "Nested According to Specification", 140, "none", "Obsolete in WCAG 2.2: browsers repair markup.", []],
  ["4.1.1.c", "Duplicate Attributes", 141, "none", "Obsolete in WCAG 2.2: browsers repair markup.", []],
  ["4.1.1.d", "Unique IDs", 142, "none", "Obsolete in WCAG 2.2: duplicate ids that matter are caught by the name rules.", []],
  ["4.1.2.a", "Name, Role, Value", 143, "partial", "Names and states that are right but unclear.", []],
  ["4.1.2.b", "Custom Controls", 145, "partial", "Custom widgets whose keyboard pattern differs from ARIA practice.", []],
  ["4.1.2.c", "Compatibility", 147, "partial", "Readers and browsers other than VoiceOver and NVDA in Chrome and Safari.", ["sr-name-not-heard", "sr-state-not-heard", "sr-change-not-heard", "sr-control-not-read"]],
  ["4.1.3.a", "Status Messages", 148, "partial", "Messages that only appear after real input.", []],
  ["2.5.7.a", "Dragging Movements", null, "none", "Actions that need dragging.", []],
];

export function checkpointMap() {
  return checkpoints.map(([id, title, page, status, person, related]) => {
    const own = Object.entries(speechRules).filter(([, rule]) => (aliases[rule.checkpoint] ?? rule.checkpoint) === id).map(([rule]) => rule);
    const rules = [...new Set([...own, ...(axeCheckpoints[id] ?? []), ...related])];
    const ai = rules.filter((rule) => speechRules[rule]?.ai);
    return { id, title, page, status, person, scripted: rules.filter((rule) => !ai.includes(rule)), ai };
  });
}

// Checks the auditor makes beyond the 80 checkpoints (WCAG 2.2 additions, AAA, PDF/UA).
export const beyond = () => Object.entries(speechRules).filter(([, rule]) => !checkpoints.some(([id]) => id === (aliases[rule.checkpoint] ?? rule.checkpoint)))
  .map(([rule, { checkpoint }]) => ({ rule, checkpoint }));

const labels: Record<CheckpointStatus, string> = { full: "Fully automated", partial: "Partly automated", judgment: "Needs judgment (candidates flagged)", none: "Not covered yet" };

export function checkpointMarkdown(map = checkpointMap()) {
  const count = (status: CheckpointStatus) => map.filter((row) => row.status === status).length;
  const code = (list: string[]) => list.map((rule) => `\`${rule}\``).join(", ") || "none";
  const lines = [
    "# Deque checkpoint map",
    "",
    "Every checkpoint in the Deque axe Auditor Checkpoint Guidelines, and what the auditor checks for it. Generated by `node src/checkpoint-map.ts`; do not edit by hand.",
    "",
    `Of ${map.length} checkpoints: ${count("full")} fully automated, ${count("partial")} partly automated, ${count("judgment")} where the auditor flags candidates for a person, and ${count("none")} not covered yet.`,
    "",
    "| Checkpoint | Status | Scripted checks | AI check | A person still decides |",
    "|---|---|---|---|---|",
    ...map.map((row) => `| ${row.id} ${row.title}${row.page ? ` (p. ${row.page})` : ""} | ${labels[row.status]} | ${code(row.scripted)} | ${code(row.ai)} | ${row.person} |`),
    "",
    "## Checks beyond the 80 checkpoints",
    "",
    ...[...Map.groupBy(beyond(), ({ checkpoint }) => checkpoint)].map(([checkpoint, list]) => `- ${checkpoint}: ${code(list.map(({ rule }) => rule))}`),
    "",
  ];
  return lines.join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { output: { type: "string", default: "docs/checkpoint-map.md" } } });
  await writeFile(values.output!, checkpointMarkdown());
  const map = checkpointMap();
  console.log(`Wrote ${values.output}: ${map.length} checkpoints, ${map.filter((row) => row.status !== "none").length} checked at least in part.`);
}
