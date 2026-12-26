import assert from "node:assert/strict";
import { test } from "node:test";
import { developerWords, expectedStates, heardFindings, messageHeard, pressFinding, timesSaid } from "../src/heard-checks.ts";
import type { HeardStep } from "../src/heard-checks.ts";
import type { PressResult } from "../src/heard-press.ts";

// A step without a role is one where the browser gave none.
const rules = (step: Partial<HeardStep>, reader?: string) => heardFindings({ role: null, ...step }, { reader }).map(({ rule }) => rule);
// A press result holds only the fields a test reads.
const asPress = (value: object) => value as PressResult;

test("times a phrase is said counts whole words only", () => {
  assert.equal(timesSaid("Submit button, button", "button"), 2);
  assert.equal(timesSaid("Buttons and buttonhole", "button"), 0);
  assert.equal(timesSaid("not checked, check box", "check box"), 1);
});

test("a name that holds its role is said twice", () => {
  assert.deepEqual(rules({ speech: "Submit button, button", name: "Submit button", role: "button" }), ["sr-role-in-name"]);
  assert.deepEqual(rules({ speech: "Home link, link", name: "Home link", role: "link" }), ["sr-role-in-name"]);
  // VoiceOver says the role once when the name holds it: nothing was said twice.
  assert.deepEqual(rules({ speech: "Submit button", name: "Submit button", role: "button" }), []);
});

test("a role or state said twice is found, but not when another role's phrase holds the word", () => {
  assert.deepEqual(rules({ speech: "Save button button", name: "Save", role: "button" }), ["sr-said-twice"]);
  assert.deepEqual(rules({ speech: "Danish Composers tab control, Maria Ahlefeldt tab selected 1 of 4", name: "Maria Ahlefeldt", role: "tab", states: { selected: true } }), []);
  assert.deepEqual(rules({ speech: "Lunch grouping, Pizza radio button checked 1 of 3", name: "Pizza", role: "radio", states: { checked: true } }), []);
  assert.deepEqual(rules({ speech: "Mute toggle button pressed", name: "Mute", role: "button", states: { pressed: true } }), []);
  assert.deepEqual(rules({ speech: "Lettuce check box checked checked", name: "Lettuce", role: "checkbox", states: { checked: true } }), ["sr-said-twice"]);
  // "not checked" holds "checked", so it is not the same word twice.
  assert.deepEqual(rules({ speech: "Lettuce check box not checked", name: "Lettuce", role: "checkbox", states: { checked: false } }), []);
});

test("the visible label and the name must be in the speech", () => {
  assert.deepEqual(rules({ speech: "Find button", name: "Find", visible: "Search", role: "button" }), ["sr-label-not-heard"]);
  assert.deepEqual(rules({ speech: "button", name: "Close dialog", role: "button" }), ["sr-name-not-heard"]);
  assert.deepEqual(rules({ speech: "Search the docs button", name: "Search the docs", visible: "Search", role: "button" }), []);
  // NVDA splits "W3C" into "W 3C"; it is still the name.
  assert.deepEqual(rules({ speech: "W 3C link", name: "W3C", visible: "W3C", role: "link" }), []);
  // NVDA speaks symbols as words (NHS, Apple and W3C pages): still the label.
  assert.deepEqual(rules({ speech: "111 dot nhs dot uk, link", name: "111.nhs.uk", visible: "111.nhs.uk", role: "link" }), []);
  assert.deepEqual(rules({ speech: "Get 3 percent Daily Cash back with Apple Card., button", name: "Get 3% Daily Cash back with Apple Card.", visible: "Get 3% Daily Cash back with Apple Card.", role: "button" }), []);
  assert.deepEqual(rules({ speech: "wai-eo-editors at w 3 dot org, link", name: "wai-eo-editors@w3.org", visible: "wai-eo-editors@w3.org", role: "link" }), []);
  assert.deepEqual(rules({ speech: "111 nhs link", name: "111.nhs.uk", visible: "111.nhs.uk", role: "link" }), ["sr-label-not-heard"], "A dropped part is still missing");
  // A long name passes when its first words were said.
  assert.deepEqual(rules({ speech: "Read the full report on screen reader accuracy in December, link", name: "Read the full report on screen reader accuracy in December 2026 and what changed", role: "link" }), []);
});

test("states the browser exposes must be heard", () => {
  assert.deepEqual(rules({ speech: "Filters button", name: "Filters", role: "button", states: { expanded: false } }), ["sr-state-not-heard"]);
  assert.deepEqual(rules({ speech: "Filters button collapsed", name: "Filters", role: "button", states: { expanded: false } }), []);
  assert.deepEqual(rules({ speech: "Email edit required invalid entry", name: "Email", role: "textbox", states: { required: true, invalid: true } }), []);
  assert.deepEqual(rules({ speech: "Wi-Fi switch on", name: "Wi-Fi", role: "switch", states: { checked: true } }), []);
  // VoiceOver says "selected" for a checked radio button.
  assert.deepEqual(rules({ speech: "Pizza, selected, radio button, 1 of 3", name: "Pizza", role: "radio", states: { checked: true } }), []);
  assert.deepEqual(expectedStates("tab", { selected: false }), [], "An unselected tab says nothing in VoiceOver");
  assert.deepEqual(expectedStates("button", { pressed: false }), [], "A toggle that is not pressed says nothing in VoiceOver");
});

test("developer text in the speech is found", () => {
  assert.equal(developerWords("icon-close.svg button"), "icon-close.svg");
  assert.equal(developerWords("icon close dot svg button"), "close dot svg");
  assert.equal(developerWords("btn_primary button"), "btn_primary");
  assert.equal(developerWords("closeModalButton button"), "closeModalButton");
  assert.equal(developerWords("unlabeled button"), "unlabeled");
  assert.equal(developerWords("Close dialog button"), null);
  assert.equal(developerWords("Sign in with Google button"), null);
  assert.deepEqual(rules({ speech: "IMG_2041.jpg link", name: "IMG_2041.jpg", role: "link" }), ["sr-developer-text"]);
});

test("VoiceOver's own unlabeled-image wording beside a named image is not developer text", () => {
  assert.deepEqual(rules({ speech: "Unlabeled image Unlabeled image W3C logo. To get missing image descriptions, open the context menu.", name: "W3C logo", role: "link" }), []);
  assert.deepEqual(rules({ speech: "unlabeled button", name: "", role: "button" }), ["sr-developer-text"]);
});

test("silence gives no speech finding, because the caller reports it as a silent stop", () => {
  assert.deepEqual(rules({ speech: "", name: "Save", role: "button" }), []);
});

test("a press must be followed by its new state", () => {
  const step = { role: "button", before: { expanded: false }, after: { expanded: true }, label: '"Filters"' };
  assert.equal(pressFinding({ ...step, speech: "expanded" }), null);
  assert.equal(pressFinding({ ...step, speech: "Filters button expanded" }), null);
  assert.match(pressFinding({ ...step, speech: "Filters button" })!.summary, /made it expanded, but The screen reader said "Filters button"/);
  assert.match(pressFinding({ ...step, speech: "" }, { reader: "NVDA" })!.summary, /NVDA said nothing/);
  assert.equal(pressFinding({ role: "button", before: { expanded: false }, after: { expanded: false }, speech: "", label: "x" }), null, "Nothing changed");
  assert.equal(pressFinding({ role: "button", before: { pressed: true }, after: { pressed: false }, speech: "Mute toggle button not pressed", label: "x" }), null);
  assert.equal(pressFinding({ role: "checkbox", before: { checked: false }, after: { checked: true }, speech: "checked", label: "x" }), null);
  assert.ok(pressFinding({ role: "checkbox", before: { checked: false }, after: { checked: true }, speech: "Lettuce check box", label: "x" }));
});

test("a message counts as heard by its first words", () => {
  assert.ok(messageHeard("Saved. Your changes are live.", "Saved. Your changes are live"));
  assert.ok(messageHeard("Report saved Undo available", "Report saved."));
  assert.ok(!messageHeard("Save button", "Report saved."));
});

test("a file name read in a reader's own spelling is developer text, not a missing name", () => {
  assert.deepEqual(rules({ speech: "link graphic IMG underline 2041 dot jpg", name: "IMG_2041.jpg", role: "link" }), ["sr-developer-text"]);
});

test("silence after a press counts only when the reader was heard speaking at the control", async () => {
  const { confirmFinding, stateFindings } = await import("../src/heard-press.ts");
  const pressed = asPress({ outcome: "pressed", message: "Link copied", shown: true, speech: "" });
  assert.equal(confirmFinding("sr-message-silent", pressed), null, "No speech at all: the reader may not be speaking");
  assert.equal(confirmFinding("sr-message-silent", asPress({ ...pressed, focusSpeech: "Copy link button" })), "silent");
  const toggle = asPress({ outcome: "pressed", selector: "#more", label: '"Show more"', role: "button", before: { expanded: false }, after: { expanded: true }, speech: "" });
  assert.deepEqual(stateFindings([toggle]), []);
  assert.deepEqual(stateFindings([asPress({ ...toggle, focusSpeech: "Show more collapsed button" })]).map(({ rule }) => rule), ["sr-change-not-heard"]);
});

test("listening once per repeat treats the same button on each row as one control, and is off unless asked for", async () => {
  const { repeatKey, repeatMode, tabFindings } = await import("../src/heard-tab.ts");
  const row = (number: number, name = "") => ({ target: `tr:nth-child(${number}) .kebab`, tag: "button", classes: "kebab", type: "button", role: "button", name, states: {}, visible: "" });
  assert.equal(repeatKey(row(1)), repeatKey(row(12)));
  assert.equal(repeatKey(row(1, "Edit interview 1")), repeatKey(row(2, "Edit interview 2")), "Numbers in the name do not make a copy different");
  assert.notEqual(repeatKey(row(1, "Edit")), repeatKey(row(1, "Delete")), "Different names are different controls");
  assert.notEqual(repeatKey(row(1)), repeatKey({ ...row(1), states: { expanded: true } }), "A different state is listened to");
  assert.equal(repeatKey({ target: "iframe", frame: true }), null);
  assert.equal(repeatMode(undefined), "each");
  assert.equal(repeatMode(" ONCE "), "once");
  assert.throws(() => repeatMode("sometimes"), /each or once/);
  // A stop that was skipped as a copy is not reported as silent.
  assert.deepEqual(tabFindings([{ ...row(2), speech: "", repeatOf: "tr:nth-child(1) .kebab" }]), []);
  assert.equal(tabFindings([{ ...row(2), speech: "" }])[0]?.rule, "sr-tab-silent");
});
