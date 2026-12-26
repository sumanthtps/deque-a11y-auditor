// Checks on what a real screen reader said at one stop: a Tab stop, or the moment after a press. Both
// LambdaTest and BrowserStack run checks like these on every step of their screen reader reports (a role
// or state said twice, the visible label missing from the speech, speech that is not meaningful). Here
// they compare the speech with what the browser exposes for the focused element, so each finding says
// what the reader said and what it should have said.
import { anyPhrase, hasText, roleWords, stateWords, withoutHints, wordsOf } from "./speech-words.ts";

// The states the browser exposes for an element (accessible properties), true, false or "mixed".
export interface ExposedStates {
  checked?: boolean | "mixed";
  expanded?: boolean | "mixed";
  pressed?: boolean | "mixed";
  selected?: boolean | "mixed";
  required?: boolean;
  invalid?: boolean;
  disabled?: boolean;
}

// What the browser exposes for the focused element, with what the reader said there.
export interface HeardStep {
  speech?: string;
  name?: string;
  visible?: string;
  role: string | null;
  popup?: boolean;
  states?: ExposedStates;
}

export interface HeardFinding {
  rule: string;
  summary: string;
  states?: string[];
}

// The browser's role, as axe-core names it, to the words that VoiceOver and NVDA use for it.
const roleKey: Record<string, string> = { button: "button", link: "link", checkbox: "checkbox", radio: "radio", switch: "switch", tab: "tab", menuitem: "menuitem",
  combobox: "combobox", textbox: "textbox", searchbox: "textbox", slider: "slider", spinbutton: "spinbutton", heading: "heading" };
export const spokenRole = (role: string | null, { popup = false }: { popup?: boolean } = {}) => (role === "button" && popup ? "menu button" : roleKey[role ?? ""] ?? null);

// Times a phrase is said, as whole words.
export function timesSaid(speech: string, phrase: string) {
  const words = wordsOf(speech);
  const target = wordsOf(phrase);
  if (!target.length) return 0;
  let count = 0;
  for (let index = 0; index + target.length <= words.length; index++) {
    if (target.every((word, offset) => words[index + offset] === word)) {
      count++;
      index += target.length - 1;
    }
  }
  return count;
}

// Removes the longer phrases of other roles that contain this role's word, so "tab control" does not count
// as the word "tab", and "radio button" does not count as "button".
function withoutOtherRoles(speech: string, own: string[]) {
  const ownPhrases = new Set(own);
  const longer = [...new Set(Object.values(roleWords).flat())].filter((phrase) => !ownPhrases.has(phrase)
    && own.some((word: string) => wordsOf(phrase).length > wordsOf(word).length && timesSaid(phrase, word) > 0));
  let text = ` ${wordsOf(speech).join(" ")} `;
  for (const phrase of longer.sort((a, b) => b.length - a.length)) text = text.replaceAll(` ${wordsOf(phrase).join(" ")} `, " ");
  return text;
}

// The states to listen for, from what the browser exposes. Only states both readers say when focus lands
// are listed: VoiceOver says nothing for an unselected tab or a toggle that is not pressed, so those are left out.
export function expectedStates(role: string | null, states: ExposedStates = {}) {
  const list: string[] = [];
  if (states.expanded === true) list.push("expanded");
  if (states.expanded === false) list.push("collapsed");
  if (role === "switch") {
    if (states.checked === true) list.push("on");
  } else if (["checkbox", "radio", "menuitemcheckbox", "menuitemradio"].includes(role ?? "")) {
    if (states.checked === "mixed") list.push("partially checked");
    else if (states.checked === true) list.push("checked");
    else if (states.checked === false && role === "checkbox") list.push("not checked");
  }
  if (states.pressed === true) list.push("pressed");
  if (states.selected === true && ["tab", "option", "row", "gridcell", "treeitem"].includes(role ?? "")) list.push("selected");
  if (states.required) list.push("required");
  if (states.invalid) list.push("invalid");
  if (states.disabled) list.push("disabled");
  return list;
}

// Guidepup's virtual reader says "not expanded" where VoiceOver and NVDA say "collapsed".
const alsoSaid: Record<string, string[]> = { collapsed: ["not expanded"] };
const stateHeard = (speech: string, state: string) => {
  const { say, unless = [] } = stateWords[state];
  return anyPhrase(speech, [...say, ...(alsoSaid[state] ?? [])]) && !anyPhrase(speech, unless);
};

// File names, class names, and other developer text that reached the speech.
const developerText = [
  /\b[\w-]+(?:\.|\s+dot\s+)(?:png|jpe?g|gif|svg|webp|ico|bmp)\b/i,
  /\b(?:icon|ico|img|btn|svg|fa|glyph|sprite)[-_][a-z0-9][\w-]*/i,
  /\b[a-z0-9]+(?:_[a-z0-9]+)+\b/i,
  /\b[a-z]+(?:[A-Z][a-z0-9]+){2,}\b/,
  /\bunlabell?ed\b/i,
  /\b(?:undefined|NaN)\b|\[object Object\]|\bobject Object\b/,
];
export function developerWords(speech: string) {
  for (const pattern of developerText) {
    const match = (speech ?? "").match(pattern);
    if (match) return match[0];
  }
  return null;
}

const short = (text: string, size = 120) => {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  return clean.length > size ? `${clean.slice(0, size - 1)}…` : clean;
};
const firstWords = (text: string, count = 8) => (text ?? "").replace(/\s+/g, " ").trim().split(" ").slice(0, count).join(" ");
const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text ?? "");

// Returns the findings for one stop. `step` holds the speech and what the browser exposes:
// { speech, name, role, states, visible, popup }. `reader` names the screen reader for the summaries.
export function heardFindings(step: HeardStep, { reader = "The screen reader" } = {}): HeardFinding[] {
  const speech = withoutHints(step.speech ?? "");
  const findings: HeardFinding[] = [];
  if (!hasWords(speech)) return findings;
  const said = `${reader} said "${short(speech)}"`;
  const name = (step.name ?? "").replace(/\s+/g, " ").trim();
  const visible = (step.visible ?? "").replace(/\s+/g, " ").trim();
  const spoken = spokenRole(step.role, step);
  const own = spoken ? roleWords[spoken] : [];

  // The name holds the role's own word, so the reader says it twice: "Submit button, button".
  const roleInName = own.find((word: string) => timesSaid(name, word) > 0);
  const roleTimes = Math.max(0, ...own.map((word: string) => timesSaid(withoutOtherRoles(speech, own), word)));
  if (roleInName && timesSaid(speech, roleInName) >= 2) {
    findings.push({ rule: "sr-role-in-name", summary: `The name "${short(name, 60)}" already says "${roleInName}", so ${said}.` });
  } else if (spoken && roleTimes >= 2 && !own.some((word: string) => timesSaid(`${name} ${visible}`, word) > 0)) {
    findings.push({ rule: "sr-said-twice", summary: `${said}, with the role "${own[0]}" twice.` });
  }
  // A state said twice, such as "checked, checked", comes from two elements that each expose it.
  for (const state of expectedStates(step.role, step.states)) {
    const word = stateWords[state].say.find((phrase: string) => timesSaid(speech, phrase) > 0);
    if (!word) continue;
    const longer = Object.values(stateWords).flatMap(({ say }) => say).filter((phrase) => phrase !== word && timesSaid(phrase, word) > 0);
    const extra = longer.reduce((total, phrase) => total + timesSaid(speech, phrase), 0);
    if (timesSaid(speech, word) - extra >= 2 && timesSaid(`${name} ${visible}`, word) === 0) findings.push({ rule: "sr-said-twice", summary: `${said}, with the state "${word}" twice.` });
  }

  // What a sighted person reads on the control must be in the speech, or a voice command and a
  // conversation about the page do not match what a screen reader user hears.
  const label = visible.length <= 80 && hasWords(visible) && wordsOf(visible).join("").length >= 2 ? visible : "";
  if (label && !hasText(speech, label)) {
    findings.push({ rule: "sr-label-not-heard", summary: `"${short(label, 60)}" is shown on the control, but ${said}.` });
  } else if (hasWords(name) && name.length <= 150 && !developerWords(name) && !hasText(speech, name) && !hasText(speech, firstWords(name))) {
    findings.push({ rule: "sr-name-not-heard", summary: `The browser names it "${short(name, 60)}", but ${said}.` });
  }
  const missing = expectedStates(step.role, step.states).filter((state) => !stateHeard(speech, state));
  if (missing.length) findings.push({ rule: "sr-state-not-heard", summary: `It is ${missing.join(" and ")}, but ${said}.`, states: missing });

  // VoiceOver adds "Unlabeled image ... To get missing image descriptions, open the context menu" in its own words,
  // even next to an image the browser names. That is the reader talking, not the page, when a name exists.
  const code = developerWords(speech.replace(/to get missing image descriptions,? open the context menu\.?/gi, ""));
  const readerOwn = Boolean(code && /^unlabell?ed$/i.test(code) && hasWords(name));
  if (code && !readerOwn && !hasText(visible, code)) findings.push({ rule: "sr-developer-text", summary: `${said}, which includes "${code}".` });
  return findings;
}

// After a press: the state the browser now exposes must be in what the reader said, or a person cannot
// tell whether the press worked. `before` and `after` are the exposed states; returns null when nothing changed.
export function pressFinding({ speech, role, before = {}, after = {}, label }: { speech?: string; role: string | null; before?: ExposedStates; after?: ExposedStates; label: string }, { reader = "The screen reader" } = {}): HeardFinding | null {
  const was = new Set(expectedStates(role, before));
  const now = expectedStates(role, after).filter((state) => !was.has(state) && !["required", "invalid", "disabled"].includes(state));
  // A toggle that is no longer pressed or selected says so in words neither reader uses for a focused control.
  if (before.pressed === true && after.pressed === false) now.push("not pressed");
  if (!now.length) return null;
  const text = withoutHints(speech ?? "");
  const heard = now.filter((state) => stateHeard(text, state));
  if (heard.length) return null;
  return {
    rule: "sr-change-not-heard",
    summary: hasWords(text)
      ? `Pressing ${label} made it ${now.join(" and ")}, but ${reader} said "${short(text)}".`
      : `Pressing ${label} made it ${now.join(" and ")}, but ${reader} said nothing.`,
  };
}

// Whether the reader announced a message that appeared after a press: its first words, as whole words.
export function messageHeard(speech: string, message: string) {
  const words = wordsOf(message).slice(0, 6).join(" ");
  return Boolean(words) && hasText(withoutHints(speech ?? ""), words);
}
