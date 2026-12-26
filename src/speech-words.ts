// The words screen readers use for roles and states, and how speech is compared word by word. Shared by
// the ARIA-AT accuracy measure and the checks on what a reader said during a page audit.
import { containsPhrase } from "./checkpoints.ts";

// VoiceOver adds usage hints, such as "You are currently on a button. To click this button, press
// Control-Option-Space." Testers often recorded them, but they are not part of the announcement.
export const withoutHints = (text: string) => (text ?? "").replace(/You are currently (?:on|in)\b[\s\S]*$/i, "").trim();

// Speech words, ignoring punctuation, case, and the replacement character some testers pasted.
// Readers say the same thing in different spellings: NVDA reads "W3C" as "W 3C" and the initials
// "J.P.E." as "J dot P dot E". Both forms become the same words before they are compared.
export function wordsOf(text: string) {
  const raw = (text ?? "").normalize("NFKC").toLowerCase().replace(/[\uFFFC\uFFFD]/g, " ").match(/[\p{L}\p{N}]+/gu) ?? [];
  const words: string[] = [];
  for (let index = 0; index < raw.length; index++) {
    const word = raw[index];
    const single = (value: string | undefined) => /^\p{L}$/u.test(value ?? "");
    if (word === "dot" && single(raw[index - 1]) && single(raw[index + 1])) continue;
    if (single(word) && /^\p{N}/u.test(raw[index + 1] ?? "")) {
      words.push(word + raw[++index]);
      continue;
    }
    words.push(word);
  }
  return words;
}

export const roleWords: Record<string, string[]> = {
  checkbox: ["check box", "checkbox", "tick box"], "radio button": ["radio button"], radio: ["radio button"],
  "radio group": ["radio group", "grouping", "group"], radiogroup: ["radio group", "grouping", "group"],
  button: ["button"], "menu button": ["menu button", "pop up button", "popup button", "button"], link: ["link"],
  menu: ["menu"], "menu item": ["menu item"], menuitem: ["menu item"], menubar: ["menu bar"], "menu bar": ["menu bar"],
  tab: ["tab"], "tab list": ["tab control", "tab list", "tab group"], tablist: ["tab control", "tab list", "tab group"], "tab panel": ["property page", "tab panel"],
  slider: ["slider"], switch: ["switch", "toggle button"], "toggle button": ["toggle button", "button"],
  combobox: ["combo box", "combobox", "pop up button"], "combo box": ["combo box", "combobox", "pop up button"],
  listbox: ["list box", "list"], "list box": ["list box", "list"], dialog: ["dialog"], heading: ["heading"],
  group: ["grouping", "group"], textbox: ["edit", "text field", "edit text"], "spin button": ["spin button", "stepper"],
  spinbutton: ["spin button", "stepper"], grid: ["grid"], table: ["table"], "column header": ["column header", "column"],
  "row header": ["row header", "row"], meter: ["meter", "level indicator", "progress"], region: ["region"], navigation: ["navigation"],
  main: ["main"], banner: ["banner"], complementary: ["complementary"], form: ["form"], alert: ["alert"], list: ["list"],
};
export const stateWords: Record<string, { say: string[]; unless?: string[] }> = {
  "not checked": { say: ["not checked", "unchecked", "unticked"] },
  unchecked: { say: ["not checked", "unchecked", "unticked"] },
  // VoiceOver says "selected" for a checked radio button.
  checked: { say: ["checked", "ticked", "selected"], unless: ["not checked", "unchecked", "unticked", "half checked", "partially checked", "not selected"] },
  "partially checked": { say: ["half checked", "partially checked", "mixed"] }, mixed: { say: ["half checked", "partially checked", "mixed"] },
  "not pressed": { say: ["not pressed"] }, pressed: { say: ["pressed", "selected"], unless: ["not pressed"] },
  expanded: { say: ["expanded"] }, collapsed: { say: ["collapsed"] },
  "not selected": { say: ["not selected"] }, selected: { say: ["selected"], unless: ["not selected"] },
  on: { say: ["on", "checked", "pressed"], unless: ["off", "not checked", "not pressed"] }, off: { say: ["off", "not checked", "not pressed", "unchecked"] },
  disabled: { say: ["disabled", "unavailable", "dimmed"] }, required: { say: ["required"] }, invalid: { say: ["invalid"] },
};

export const anyPhrase = (speech: string, list: string[]) => list.some((phrase: string) => containsPhrase([speech], phrase));
// NVDA can split a word such as "W3C" into "W 3C", so names also match with the spaces left out.
export const squash = (value: string) => wordsOf(value).join("");
// How a screen reader speaks symbols inside text: NVDA reads "111.nhs.uk" as "111 dot nhs dot uk", "3%" as
// "3 percent" and "editors@w3.org" as "editors at w 3 dot org".
const spokenSymbols = (text: string) => (text ?? "").replace(/(?<=[\p{L}\p{N}])\.(?=[\p{L}\p{N}])/gu, " dot ").replace(/%/g, " percent ")
  .replace(/@/g, " at ").replace(/&/g, " and ").replace(/\+/g, " plus ");
export const hasText = (speech: string, term: string) => containsPhrase([speech], term) || ` ${wordsOf(speech).join(" ")} `.includes(` ${wordsOf(term).join(" ")} `)
  || (squash(term).length > 3 && (squash(speech).includes(squash(term)) || squash(speech).includes(squash(spokenSymbols(term)))));

