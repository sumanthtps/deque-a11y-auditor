import type { Check, Run } from "./types.ts";
// Guided checks: short yes or no questions for the findings that a script cannot decide, such as whether
// captions match the speech, whether alt text fits the image, whether a link makes sense in its sentence,
// or whether a page title names the page. The HTML report shows each question next to its finding, and the
// answer is saved on the finding in the report's JSON (`guided`), so a later `npm run report` keeps it.
// An answer is a person's judgment: it is recorded beside the scripted result and never changes it.

// problemIf says which answer means the finding is a real problem.
export interface GuidedQuestion {
  question: string;
  problemIf: "yes" | "no";
  hint: string | null;
}

const ask = (question: string, problemIf: "yes" | "no", hint: string | null = null): GuidedQuestion => ({ question, problemIf, hint });

const captions = ask("Do the captions cover all the speech in the video, and match what is said?", "no",
  "Play the video with captions on, from start to end. Check names, numbers and who is speaking.");
const altText = ask("Does the text alternative describe what the image shows or does, in this place?", "no",
  "Read the alt text without looking at the image, then look. A decorative image should have empty alt text.");
const decorative = ask("Is the image only decoration, so screen readers should skip it?", "yes",
  "If it adds nothing that the text around it does not say, it is decoration and should be hidden.");
const meaningfulImage = ask("Does the image carry information that is not in the text around it?", "yes",
  "Information in a background image or a skipped image needs a text alternative.");
const imageOfText = ask("Does the image show words that could be real text (not a logo)?", "yes",
  "Real text can be resized, translated and read aloud. Logos and photos of real objects are allowed.");
const chart = ask("Can a screen reader user get the chart's data, from a table, a summary or a text alternative?", "no");
const linkPurpose = ask("Can you tell where this link goes, or what this control does, from its name and the sentence around it?", "no",
  "Read only the link and its sentence or list item. 'Read more' on its own is not enough without context.");
const linksList = ask("In the screen reader's links list, can these links be told apart by name alone?", "no",
  "Open the links list (VoiceOver rotor, NVDA Insert+F7). Links that go to different places need different names.");
const pageTitle = ask("Does the page title say which page or step this is, and differ from other pages?", "no",
  "Check the browser tab or the first thing the screen reader says when the page loads.");
const heading = ask("Does this heading describe the section under it?", "no");
const label = ask("Does the label say what to enter or choose?", "no");
const sameName = ask("Do the controls that share this name do the same thing?", "no",
  "Controls with one name should do one thing; otherwise add context, such as the item they belong to.");

export const guidedQuestions: Record<string, GuidedQuestion> = {
  "sr-captions-incomplete": captions,
  "ai-alt-text": altText,
  "sr-alt-redundant": altText,
  "sr-alt-long": altText,
  "sr-redundant-image-name": altText,
  "sr-decorative-alt": decorative,
  "sr-exposed-svg": decorative,
  "sr-css-image": meaningfulImage,
  "sr-image-not-read": meaningfulImage,
  "sr-image-of-text": imageOfText,
  "sr-chart-data": chart,
  "sr-link-purpose": linkPurpose,
  "ai-link-purpose": linkPurpose,
  "sr-vague-name": linkPurpose,
  "nav-ambiguous-links": linksList,
  "sr-route-title": pageTitle,
  "sr-repeated-title": pageTitle,
  "ai-heading-descriptive": heading,
  "sr-repeated-heading": heading,
  "sr-long-heading": ask("Is this text really a heading for the content under it?", "no"),
  "sr-visual-heading": ask("Is this text a heading for the content under it?", "yes", "If it is, it should be marked up as a heading."),
  "ai-label-descriptive": label,
  "sr-placeholder-label": label,
  "sr-repeated-name": sameName,
  "sr-inconsistent-name": ask("Do these names on different pages lead to the same thing?", "yes", "One thing should keep one name across pages."),
  "sr-strikethrough": ask("Does the strike-through carry meaning, such as an old price or a removed item?", "yes"),
  "sr-layout-relation": ask("Does the layout alone show who wrote a message or what a reply answers?", "yes"),
  "sr-moving-no-pause": ask("Does content move, blink or scroll for more than five seconds with no way to pause it?", "yes"),
  "sr-silent-indicator": ask("Does the badge or coloured dot carry information that a screen reader does not say?", "yes"),
  "sr-language-page": ask("Is the page's main text in the language the page declares?", "no"),
  "sr-language-part": ask("Is this text in another language than the page?", "yes", "If it is, mark it with a lang attribute."),
  "sr-language-name": ask("Is this name in another language than the page?", "yes", "If it is, mark it with a lang attribute."),
  "sr-css-text": ask("Does the text added with CSS carry meaning?", "yes"),
};

// Any other finding left for a person gets one plain question.
const general = ask("Is this a real problem for screen reader or keyboard users?", "yes");

// The question for a finding, or null when it needs none: only findings that a person must decide get one.
export function guidedQuestion(check: Check): GuidedQuestion | null {
  if (!check?.rule || !["needs-review", "advisory", "inconclusive"].includes(check.result)) return null;
  const id = check.id ?? check.rule.id;
  return guidedQuestions[id] ?? (check.result === "advisory" ? null : general);
}

export const answers = ["yes", "no", "not-sure"];

// A saved answer reads as a problem, no problem, or not decided.
export function verdictOf(answer: string, problemIf: string | undefined) {
  if (!answers.includes(answer) || answer === "not-sure") return "not-sure";
  return answer === problemIf ? "problem" : "no-problem";
}

// What the guided checks of some runs came to, for the report's summary and the MCP answer.
export function guidedSummary(runs: Run[]) {
  let asked = 0;
  let answered = 0;
  let problems = 0;
  for (const run of runs) {
    for (const check of run.checks ?? []) {
      if (!guidedQuestion(check)) continue;
      asked += 1;
      if (!check.guided?.answer) continue;
      answered += 1;
      if (verdictOf(check.guided.answer, check.guided.problemIf ?? guidedQuestion(check)!.problemIf) === "problem") problems += 1;
    }
  }
  return { asked, answered, problems };
}
