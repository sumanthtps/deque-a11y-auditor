// Every WCAG 2.2 level A and AA success criterion, and how much of it this auditor checks:
//
//   full     a scripted check decides the common failures, and planted bugs or W3C test cases prove it
//   partial  scripted checks find some failures; a person (or an AI check, where there is one) judges the rest
//   judgment nothing here can decide it; a person must, helped by an AI check where one exists
//
// The auditor's rules for each criterion are listed from the rule tables, so the map cannot drift from the
// code. AI checks show their measured agreement from ai-agreement.json; only a check at or above the bar
// in judgment-thresholds.json counts as automated, the rest stay "AI-assisted, needs review".
//
//   node src/coverage-map.ts [--output docs/coverage.md]
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { speechRules } from "./speech-rules.ts";
import { judgmentKinds } from "./ai-judgment.ts";
import type { JudgmentKind } from "./ai-judgment.ts";

type Coverage = "full" | "partial" | "judgment";
type Criterion = [id: string, title: string, level: string, coverage: Coverage, how: string, axe?: string[]];
export type CoverageEntry = ReturnType<typeof coverageMap>[number];
export type Agreement = Partial<Record<string, { agreement: number; cases: number }>>;

// [criterion, title, level, status, how it is checked, extra axe-core rules not tied to a Deque checkpoint]
export const criteria: Criterion[] = [
  ["1.1.1", "Non-text Content", "A", "partial", "Missing, placeholder, and file-name alternatives, alt text that starts with \"image of\", repeats its caption, or runs far longer than an image needs, CAPTCHAs without a purpose or a way to solve them without sight, audio or video with nothing next to it that says what it is about, and charts whose values are not available as text are found; whether the text fits the image is judged.", ["image-alt", "input-image-alt", "role-img-alt", "svg-img-alt", "object-alt"]],
  ["1.2.1", "Audio-only and Video-only (Prerecorded)", "A", "judgment", "An audio player with no transcript linked or shown on the page is flagged; whether a transcript or alternative matches the media needs a person."],
  ["1.2.2", "Captions (Prerecorded)", "A", "partial", "A video without a captions track, and a captions file that cannot be loaded, is empty, or stops long before the video, are found; whether captions are accurate needs a person.", ["video-caption"]],
  ["1.2.3", "Audio Description or Media Alternative (Prerecorded)", "A", "judgment", "Needs a person to watch the video."],
  ["1.2.4", "Captions (Live)", "AA", "judgment", "Needs a person during a live stream."],
  ["1.2.5", "Audio Description (Prerecorded)", "AA", "judgment", "Needs a person to watch the video."],
  ["1.3.1", "Info and Relationships", "A", "partial", "Tables, lists, headings, groups, and text styled as headings or lists are checked; struck-through text, chat messages and replies told apart only by layout, unexplained badges and dots, and unlinked tooltips are flagged for review; other meaning carried by layout needs a person.", ["list", "listitem", "definition-list", "dlitem", "td-headers-attr", "th-has-data-cells", "p-as-heading"]],
  ["1.3.2", "Meaningful Sequence", "A", "partial", "Visual order is compared with reading order, and with what VoiceOver and NVDA read."],
  ["1.3.3", "Sensory Characteristics", "A", "judgment", "Instructions that tell people to press or choose something by its shape or place alone (\"the round button\", \"the link on the right\"), or to wait for a sound, are flagged for a person; other wordings need a person."],
  ["1.3.4", "Orientation", "AA", "partial", "A page locked to one orientation in CSS is found.", ["css-orientation-lock"]],
  ["1.3.5", "Identify Input Purpose", "AA", "partial", "Invalid autocomplete values and sign-in fields without one are found; other personal fields need a person.", ["autocomplete-valid"]],
  ["1.4.1", "Use of Color", "A", "partial", "Links told apart from text only by colour are found, and text that points to items by colour alone (\"required fields are in blue\") is flagged; other colour-only meaning needs a person.", ["link-in-text-block"]],
  ["1.4.2", "Audio Control", "A", "partial", "Audio that plays by itself is found.", ["no-autoplay-audio"]],
  ["1.4.3", "Contrast (Minimum)", "AA", "partial", "Text contrast is measured; text over images and gradients needs a person.", ["color-contrast"]],
  ["1.4.4", "Resize Text", "AA", "partial", "Zoom blocked by the viewport tag is found, and focus order is checked at 200% zoom.", ["meta-viewport"]],
  ["1.4.5", "Images of Text", "AA", "partial", "An image that is the only content of a heading or control and carries words is flagged; logos are skipped, and a person confirms the rest."],
  ["1.4.10", "Reflow", "AA", "partial", "Focus order is checked at 320 pixels wide; lost content and two-way scrolling need a person."],
  ["1.4.11", "Non-text Contrast", "AA", "partial", "An empty form field, or a custom check box or radio button, shown only by a border under 3:1 against the background around it is flagged (browser default borders, fields with text, and fields with a fill that stands out are skipped); icons, states, focus outlines, and graphics need a person."],
  ["1.4.12", "Text Spacing", "AA", "partial", "Inline styles that block text spacing are found.", ["avoid-inline-spacing"]],
  ["1.4.13", "Content on Hover or Focus", "AA", "partial", "Content shown only on hover, tooltips that do not appear on keyboard focus, and Escape that does not close content, are found."],
  ["2.1.1", "Keyboard", "A", "partial", "Tab through the page, controls with no keyboard handler, page shortcuts on keys that VoiceOver and NVDA use, the keyboard explorer, and every scripted journey."],
  ["2.1.2", "No Keyboard Trap", "A", "partial", "Tab, Shift+Tab, and Escape are tried to leave each component; planted traps on the practice site prove it."],
  ["2.1.4", "Character Key Shortcuts", "A", "partial", "Single keys pressed on the page; anything they trigger is found."],
  ["2.2.1", "Timing Adjustable", "A", "partial", "Automatic refresh, and a message that disappears sooner than A11Y_MESSAGE_SECONDS (default 5), are found; other time limits need a person.", ["meta-refresh"]],
  ["2.2.2", "Pause, Stop, Hide", "A", "partial", "Blinking and scrolling elements, and animations or self-playing carousels that run more than five seconds with no Pause control, are found; other movement needs a person.", ["blink", "marquee"]],
  ["2.3.1", "Three Flashes or Below Threshold", "A", "judgment", "Needs a person or a flash analysis tool."],
  ["2.4.1", "Bypass Blocks", "A", "full", "A skip link must really move focus and land past the menu, or a main landmark or heading must exist.", ["bypass", "region", "landmark-one-main"]],
  ["2.4.2", "Page Titled", "A", "partial", "Missing and default titles, a title that stays the same when an app changes page, and one title shared by pages with different headings, or with no headings, are found; whether a title describes the page needs a person.", ["document-title"]],
  ["2.4.3", "Focus Order", "A", "partial", "Focus order against the layout, positive tabindex, dialogs that take and return focus, single-page app changes, and focus order baselines."],
  ["2.4.4", "Link Purpose (In Context)", "A", "partial", "Vague links with no context around them are found; links with the same name and different destinations, and vague links with context, are judged."],
  ["2.4.5", "Multiple Ways", "AA", "judgment", "In an automatic audit of three or more pages with a menu, finding no search field, site map, or A to Z index on any page is flagged for a person; whether other ways exist (related links, a table of contents) needs a person to look at the whole site."],
  ["2.4.6", "Headings and Labels", "AA", "judgment", "Whether headings and labels describe their content is judged."],
  ["2.4.7", "Focus Visible", "AA", "full", "Each Tab stop is captured with and without focus, also in forced colors."],
  ["2.4.11", "Focus Not Obscured (Minimum)", "AA", "partial", "Focus covered by fixed content or left out of view is found."],
  ["2.5.1", "Pointer Gestures", "A", "judgment", "Needs a person."],
  ["2.5.2", "Pointer Cancellation", "A", "judgment", "Needs a person."],
  ["2.5.3", "Label in Name", "A", "full", "The visible label must be in the accessible name; exact-match advice for Voice Control too."],
  ["2.5.4", "Motion Actuation", "A", "judgment", "Needs a person with a device."],
  ["2.5.7", "Dragging Movements", "AA", "judgment", "Needs a person."],
  ["2.5.8", "Target Size (Minimum)", "AA", "full", "Target sizes and spacing are measured.", ["target-size"]],
  ["3.1.1", "Language of Page", "A", "full", "A missing or wrong page language is found.", ["html-has-lang", "html-lang-valid"]],
  ["3.1.2", "Language of Parts", "AA", "partial", "Passages and names in another language or script, and right-to-left text, are found; short phrases need a person.", ["valid-lang"]],
  ["3.2.1", "On Focus", "A", "full", "A change of page or context when a control gets focus is found."],
  ["3.2.2", "On Input", "A", "partial", "Each drop-down list is moved to its next option with the arrow keys; a page load or a jump of focus is found. Text fields, check boxes and leaving a form's last field need a person."],
  ["3.2.3", "Consistent Navigation", "AA", "partial", "In an automatic audit, links repeated in the header, navigation or footer that come in a different relative order on two pages are flagged (added links, missing links and the current page are allowed); search fields and other repeated components need a person to compare."],
  ["3.2.4", "Consistent Identification", "AA", "partial", "In an automatic audit, a link in the repeated header, navigation or footer, or a control with one id, named differently on different pages is flagged (names that hold each other, such as Home and Home page, agree); other components need a person to compare."],
  ["3.2.6", "Consistent Help", "A", "judgment", "Needs a person to compare pages."],
  ["3.3.1", "Error Identification", "A", "partial", "Forms are sent empty: errors must be announced, name the field, and be tied to it."],
  ["3.3.2", "Labels or Instructions", "A", "partial", "Missing labels, fields labelled only by a placeholder, unlinked hints, and unexposed required fields are found; whether a label is clear is judged.", ["label", "select-name"]],
  ["3.3.3", "Error Suggestion", "AA", "judgment", "Needs a person."],
  ["3.3.4", "Error Prevention (Legal, Financial, Data)", "AA", "judgment", "Needs a person."],
  ["3.3.7", "Redundant Entry", "A", "judgment", "Needs a person."],
  ["3.3.8", "Accessible Authentication (Minimum)", "AA", "partial", "Blocked pasting and puzzles with no other way are found."],
  ["4.1.2", "Name, Role, Value", "A", "partial", "Real VoiceOver and NVDA speech on scripted journeys, measured against W3C ARIA-AT recordings in CI, plus name, role, and state rules on every page."],
  ["4.1.3", "Status Messages", "AA", "partial", "Real speech for scripted messages, and messages, changes, and errors with no live region on every page."],
];

// Which AI judgment check helps with which criterion.
export const aiChecks: Record<string, JudgmentKind[]> = { "1.1.1": ["image"], "2.4.4": ["link"], "2.4.6": ["heading", "label"], "3.3.2": ["label"] };

const criterionOf = (checkpoint: string) => String(checkpoint).replace(/\.[a-z]$/, "");

export function coverageMap({ agreement = {}, automatedAt = 0.95 }: { agreement?: Agreement; automatedAt?: number } = {}) {
  const rules = Object.entries(speechRules).filter(([, rule]) => !rule.ai);
  return criteria.map(([id, title, level, coverage, how, axe = []]) => ({
    id, title, level, coverage, how,
    rules: rules.filter(([, rule]) => criterionOf(rule.checkpoint) === id).map(([name]) => name),
    axe,
    ai: (aiChecks[id] ?? []).map((kind) => ({
      kind, rule: judgmentKinds[kind].rule,
      agreement: agreement[kind]?.agreement ?? null, cases: agreement[kind]?.cases ?? 0,
      // Worked out from the measured numbers, never read from a stored label.
      status: (agreement[kind]?.agreement ?? 0) >= automatedAt && (agreement[kind]?.cases ?? 0) >= 8 ? "automated" : "AI-assisted, needs review",
    })),
  }));
}

export async function loadAgreement(): Promise<{ agreement: Agreement; automatedAt: number }> {
  const read = (name: string) => readFile(fileURLToPath(new URL(`../${name}`, import.meta.url)), "utf8").then(JSON.parse, () => ({}));
  const [stored, thresholds] = await Promise.all([read("ai-agreement.json"), read("judgment-thresholds.json")]);
  return { agreement: stored.agreement ?? {}, automatedAt: thresholds.automatedAt ?? 0.95 };
}

const names: Record<Coverage, string> = { full: "Fully automated", partial: "Partly automated", judgment: "Needs judgment" };

export function coverageMarkdown(map: CoverageEntry[]) {
  const count = (coverage: Coverage) => map.filter((entry) => entry.coverage === coverage).length;
  const ai = (entry: CoverageEntry) => entry.ai.map((check) => `${check.rule}: ${check.agreement === null ? "not measured yet" : `${Math.round(check.agreement * 100)}% of ${check.cases} cases`}, ${check.status}`).join("; ");
  return [
    "# What the auditor covers",
    "",
    `All ${map.length} WCAG 2.2 level A and AA success criteria. ${count("full")} are fully automated, ${count("partial")} partly automated, and ${count("judgment")} need a person's judgment. Generated by \`node src/coverage-map.ts\` from the rule tables, so it matches the code.`,
    "",
    "- **Fully automated**: a scripted check decides the common failures, and planted bugs or W3C test cases prove it.",
    "- **Partly automated**: scripted checks find some failures; a person, or an AI check where there is one, judges the rest.",
    "- **Needs judgment**: nothing here can decide it; a person must.",
    "",
    "AI checks are labeled AI findings, with their evidence and how sure the model was, and never change a verdict. Each is measured against expert verdicts on W3C ACT test cases and the practice site; only one that agrees on at least 95% of cases counts as automated.",
    "",
    "| Criterion | Level | Coverage | How | Rules | AI check |",
    "|---|---|---|---|---|---|",
    ...map.map((entry) => `| ${entry.id} ${entry.title} | ${entry.level} | ${names[entry.coverage]} | ${entry.how} | ${[...entry.rules, ...entry.axe].map((rule) => `\`${rule}\``).join(", ") || "none"} | ${ai(entry) || "none"} |`),
    "",
  ].join("\n");
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { output: { type: "string", default: "docs/coverage.md" } } });
  const map = coverageMap(await loadAgreement());
  await writeFile(values.output, coverageMarkdown(map));
  console.log(`Wrote ${values.output}: ${map.length} criteria.`);
}
