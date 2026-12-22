import { z } from "zod";
import type { Check, Checkpoint } from "./types.ts";

export const checkpoints = {
  focus: { id: "2.4.3.a", title: "Focus Order", description: "Keyboard focus follows an order that preserves meaning and operation.", help: "Keep tab order logical and move focus to the appropriate target after an interaction.", url: "https://media.dequeuniversity.com/public/en/docs/deque_web_accessibility_checklist.pdf#page=13", severity: "Serious", tags: ["wcag2a", "wcag243", "keyboard"] },
  control: { id: "4.1.2.a", title: "Name, Role, Value", description: "Assistive technology can determine the control's name, role, state, and value.", help: "Use native semantics and supply the correct programmatic label, state, and value.", url: "https://media.dequeuniversity.com/public/en/docs/deque_web_accessibility_checklist.pdf#page=33", severity: "Serious", tags: ["wcag2a", "wcag412", "screen-reader"] },
  keyboard: { id: "2.1.1.a", title: "Keyboard", description: "Tested functionality can be operated with the keyboard.", help: "Provide an equivalent keyboard interaction.", url: "https://media.dequeuniversity.com/public/en/docs/deque_web_accessibility_checklist.pdf#page=24", severity: "Serious", tags: ["wcag211", "keyboard"] },
  visibleFocus: { id: "2.4.7.a", title: "Visible Focus", description: "Tested keyboard focus has its specified visible indicator.", help: "Make the keyboard focus indicator visible.", url: "https://media.dequeuniversity.com/public/en/docs/deque_web_accessibility_checklist.pdf#page=24", severity: "Serious", tags: ["wcag247", "keyboard"] },
  noTrap: { id: "2.1.2.a", title: "No Keyboard Trap", description: "The tested keyboard exit moves focus out of the component.", help: "Provide a keyboard way to leave the component.", url: "https://media.dequeuniversity.com/public/en/docs/deque_web_accessibility_checklist.pdf#page=24", severity: "Serious", tags: ["wcag212", "keyboard"] },
  error: { id: "3.3.1.b", title: "Error Identification", description: "The tested input error is visible and associated with its field.", help: "Identify the field with an error and associate a useful correction message.", url: "https://media.dequeuniversity.com/public/en/docs/deque_web_accessibility_checklist.pdf", severity: "Serious", tags: ["wcag331"] },
  virtual: { id: "virtual-navigation", title: "Screen Reader Navigation", description: "The tested screen-reader navigation command announces the intended item.", help: "Expose headings and landmarks with meaningful names.", url: "https://www.guidepup.dev/docs/screen-reader-testing/testing-navigation", severity: "Moderate", tags: ["screen-reader"] },
  status: { id: "4.1.3.a", title: "Status Messages", description: "Assistive technology can announce a status message without moving keyboard focus to it.", help: "Expose status changes with an appropriate live region or status role.", url: "https://dequeuniversity.com/resources/wcag2.1/4.1.3-status-changes", severity: "Moderate", tags: ["wcag21aa", "wcag413", "screen-reader"] },
};

const text = z.string().trim().min(1);
export const target = z.union([text, z.strictObject({ selector: text, frames: z.array(text).min(1).max(6) })]);
const phrases = z.array(text).min(1);
export const keys = ["Tab", "Shift+Tab", "Enter", "Space", "Escape", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"];
export const impactLevels = ["Critical", "Serious", "Moderate", "Minor"];
export const defaultCoverage = [checkpoints.focus.id, checkpoints.control.id, checkpoints.status.id];
const checkpointIds = z.enum(Object.values(checkpoints).map(({ id }) => id));
const semantics = z.strictObject({
  role: z.enum(["button", "checkbox", "combobox", "heading", "link", "listbox", "menuitem", "option", "radio", "slider", "spinbutton", "switch", "tab", "textbox"]),
  name: text,
  checked: z.boolean().optional(),
  disabled: z.boolean().optional(),
  pressed: z.boolean().optional(),
  expanded: z.boolean().optional(),
  selected: z.boolean().optional(),
  value: z.union([z.string(), z.number()]).optional(),
});
const control = z.strictObject({
  name: phrases.optional(),
  role: phrases.optional(),
  state: phrases.optional(),
  value: phrases.optional(),
  reject: phrases.optional(),
  semantics: semantics.optional(),
}).refine(({ name, role, state, value }) => name || role || state || value, {
  message: "A control check needs a name, role, state, or value expectation.",
});
// What a step expects the screen reader to say about a control.
export type ControlExpectation = z.infer<typeof control>;

// In a journey with roles, each step names the role whose window it runs in.
const roleName = z.string().regex(/^[a-z][a-z0-9-]*$/, "Role names use lowercase letters, digits, and dashes.");
const keyboardStep = z.strictObject({
  role: roleName.optional(),
  key: z.enum(keys),
  focus: target.optional(),
  preFocus: target.optional(),
  control: control.optional(),
  status: z.strictObject({ selector: target, message: text, live: z.enum(["polite", "assertive"]).optional() }).optional(),
  keyboard: z.strictObject({ selector: target, text: text.optional() }).optional(),
  visibleFocus: z.strictObject({ minOutlineWidth: z.number().positive().max(20) }).optional(),
  noTrap: z.strictObject({ within: target }).optional(),
  error: z.strictObject({ field: target, message: target, text }).optional(),
}).refine(({ focus, status, keyboard, noTrap, error }) => focus || status || keyboard || noTrap || error, {
  message: "A step needs a post-action check.",
}).refine(({ focus, control, visibleFocus, noTrap }) => !(control || visibleFocus || noTrap) || focus, {
  message: "Control, visible-focus, and keyboard-exit checks require a focus target.",
}).refine(({ control, status }) => !(control && status), {
  message: "Use separate steps for control speech and status speech.",
});
const virtualStep = z.strictObject({
  role: roleName.optional(),
  virtual: z.strictObject({ command: z.enum(["nextHeading", "nextLandmark", "next", "previous"]), phrase: text }),
});

// Reads a value from one role's page, such as the interview link, for a later role's address: {name}.
const captureStep = z.strictObject({
  role: roleName.optional(),
  capture: z.strictObject({
    name: z.string().regex(/^[A-Za-z][A-Za-z0-9]*$/, "Capture names use letters and digits."),
    selector: target,
    attribute: text.default("text"),
  }),
});
// One browser window per role. url is a full address, a path from BASE_URL, or {name} of a captured value.
// signIn runs that HackerRank role's sign-in before the role's first step.
const roleSpec = z.strictObject({
  url: text,
  ready: text.optional(),
  signIn: z.enum(["interviewer", "candidate"]).optional(),
});

export const planSchema = z.strictObject({
  name: text,
  tags: z.array(text).optional(),
  draft: z.strictObject({ sourceSha256: z.string().regex(/^[0-9a-f]{64}$/) }).optional(),
  required: z.array(checkpointIds).min(1).optional(),
  impact: z.partialRecord(checkpointIds, z.enum(impactLevels)).optional(),
  roles: z.record(roleName, roleSpec).optional(),
  steps: z.array(z.union([keyboardStep, virtualStep, captureStep])).min(1).max(100),
}).superRefine((plan, context) => {
  const names = Object.keys(plan.roles ?? {});
  if (plan.roles && !names.length) context.addIssue({ code: "custom", path: ["roles"], message: "List at least one role." });
  for (const [index, step] of plan.steps.entries()) {
    if (plan.roles && !step.role) context.addIssue({ code: "custom", path: ["steps", index, "role"], message: "In a journey with roles, every step names its role." });
    if (step.role && !names.includes(step.role)) context.addIssue({ code: "custom", path: ["steps", index, "role"], message: `"${step.role}" is not one of the roles.` });
    if ("capture" in step && !plan.roles) context.addIssue({ code: "custom", path: ["steps", index, "capture"], message: "A capture step needs roles." });
  }
  // A role's address may use only values captured before that role's first step.
  for (const name of names) {
    const first = plan.steps.findIndex((step) => step.role === name);
    if (first < 0) continue;
    const before = new Set(plan.steps.slice(0, first).flatMap((step) => ("capture" in step ? [step.capture.name] : [])));
    for (const [, used] of (plan.roles?.[name]?.url ?? "").matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)) {
      if (!before.has(used)) context.addIssue({ code: "custom", path: ["roles", name, "url"], message: `{${used}} is not captured before the first ${name} step.` });
    }
  }
});

function words(text: string) {
  return ` ${text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
}

export function containsPhrase(utterances: string[], phrase: string) {
  const expected = words(phrase).trim();
  return Boolean(expected) && utterances.some((utterance: string) => words(utterance).includes(` ${expected} `));
}

// A reader can report one batch of announcements both whole and in parts. A control's name, role, and
// state must come from one announcement, so a whole batch whose parts are all listed is left out here.
export function withoutBatches(utterances: string[]) {
  const listed = new Set(utterances.map((utterance: string) => utterance.trim()));
  return utterances.filter((utterance: string) => {
    const parts = utterance.split(/\.\s+/u).map((part: string) => part.trim()).filter(Boolean);
    return parts.length < 2 || !parts.every((part: string) => listed.has(part));
  });
}

export function matchesControlSpeech(utterances: string[], { reject = [], semantics: _semantics, ...expected }: ControlExpectation) {
  return withoutBatches(utterances).some((utterance: string) => Object.values(expected).every((alternatives) =>
    (alternatives ?? []).some((phrase: string) => containsPhrase([utterance], phrase)),
  ) && reject.every((phrase) => !containsPhrase([utterance], phrase)));
}

export function summarize(checks: Check[]): Checkpoint[] {
  return Object.values(checkpoints).map(({ id, title }) => {
    const results = checks.filter((check: Check) => check.id === id);
    let result = "not-tested";
    if (results.some((check: Check) => check.result === "fail")) result = "fail";
    else if (results.some((check: Check) => check.result === "blocked")) result = "blocked";
    else if (results.some((check: Check) => check.result === "inconclusive")) result = "inconclusive";
    else if (results.length > 0) result = "pass";
    return { id, title, result, checks: results.length };
  });
}

export function auditResult({ errors, checkpoints }: { errors: unknown[]; checkpoints: Checkpoint[] }, required: string[], browserOnly: boolean) {
  if (errors.length) return "runner-error";
  if (checkpoints.some(({ result }) => result === "fail")) return "fail";
  if (browserOnly) return "browser-only";
  return required.every((id: string) => checkpoints.some((check) => check.id === id && check.result === "pass"))
    ? "pass" : "incomplete";
}
