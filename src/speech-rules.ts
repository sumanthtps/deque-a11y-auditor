import type { Check, RuleInfo } from "./types.ts";

// A checkpoint of the Deque checklist (page in its guide), or a WCAG criterion outside it (extra).
export interface SpeechCheckpoint {
  title: string;
  slug: string;
  page?: number;
  at?: string;
  extra?: boolean;
  listed?: boolean;
  level?: string;
}

// One of the auditor's own rules: its checkpoint, usual result, and the advice the report shows.
export interface SpeechRule {
  checkpoint: string;
  result: string;
  severity: string;
  help: string;
  fix: string[];
  verify: string[];
  ai?: boolean;
}
// Page numbers refer to the axe Auditor Checkpoint Guidelines (October 2023).
const understanding = (slug: string) => `https://www.w3.org/WAI/WCAG22/Understanding/${slug}`;

// `at` says whether the guideline requires a screen reader for the checkpoint.
export const speechCheckpoints: Record<string, SpeechCheckpoint> = {
  "1.1.1.a": { title: "Alternative Text (Active Images)", page: 6, slug: "non-text-content", at: "optional" },
  "1.1.1.b": { title: "Alternative Text (Informative Images)", page: 9, slug: "non-text-content", at: "optional" },
  "1.1.1.d": { title: "Alternative Text (Decorative Images)", page: 15, slug: "non-text-content", at: "optional" },
  "1.1.1.e": { title: "Alternative Text (CSS Images)", page: 17, slug: "non-text-content", at: "optional" },
  "1.1.1.f": { title: "Alternative Text (Input Type Images)", page: 18, slug: "non-text-content", at: "optional" },
  "1.1.1.g": { title: "Alternative Text (Captcha)", page: 19, slug: "non-text-content", at: "optional" },
  "1.1.1.h": { title: "Alternative Text (Audio or Video)", page: 21, slug: "non-text-content", at: "optional" },
  "1.2.1.a": { title: "Text Transcript (Prerecorded Audio Only)", page: 23, slug: "audio-only-and-video-only-prerecorded", at: "optional" },
  "1.3.1.a": { title: "Semantics", page: 33, slug: "info-and-relationships", at: "required" },
  "1.3.1.b": { title: "Data Tables", page: 35, slug: "info-and-relationships", at: "optional" },
  "1.3.1.d": { title: "Group Related Form Elements", page: 39, slug: "info-and-relationships", at: "optional" },
  "1.3.1.e": { title: "Headings", page: 41, slug: "info-and-relationships", at: "optional" },
  "1.3.1.f": { title: "Lists", page: 44, slug: "info-and-relationships", at: "optional" },
  "1.3.2.a": { title: "Reading Order", page: 46, slug: "meaningful-sequence", at: "required for dynamic content" },
  "2.1.1.a": { title: "Keyboard Navigation", page: 82, slug: "keyboard", at: "optional" },
  "2.1.1.b": { title: "Shortcut Keys", page: 85, slug: "keyboard", at: "optional" },
  "2.1.2.a": { title: "Keyboard Trap", page: 86, slug: "no-keyboard-trap", at: "optional" },
  "2.1.4.a": { title: "Character Key Shortcuts", page: 87, slug: "character-key-shortcuts", at: "optional" },
  "2.4.1.a": { title: "Skip Navigation, Headings or Landmarks", page: 95, slug: "bypass-blocks", at: "optional" },
  "2.4.2.a": { title: "Titles on Pages", page: 99, slug: "page-titled", at: "optional" },
  "2.4.3.a": { title: "Focus Order", page: 101, slug: "focus-order", at: "optional" },
  "2.4.4.a": { title: "Link Purpose (In Context)", page: 103, slug: "link-purpose-in-context", at: "optional" },
  "2.4.6.a": { title: "Descriptive Headings", page: 107, slug: "headings-and-labels", at: "optional" },
  "2.4.6.b": { title: "Descriptive Labels", page: 108, slug: "headings-and-labels", at: "optional" },
  "2.4.7.a": { title: "Focus Visible", page: 110, slug: "focus-visible", at: "optional" },
  "2.4.11": { title: "Focus Not Obscured (Minimum)", slug: "focus-not-obscured-minimum", extra: true, level: "AA, added in WCAG 2.2" },
  "2.5.3.a": { title: "Label in Name", page: 115, slug: "label-in-name", at: "not applicable (compare name with visible text)" },
  "3.1.1.a": { title: "Default Page Language", page: 119, slug: "language-of-page", at: "optional" },
  "3.1.2.a": { title: "Language of Parts", page: 120, slug: "language-of-parts", at: "optional" },
  "3.2.1.a": { title: "Context Changes (on Focus)", page: 121, slug: "on-focus", at: "optional" },
  "3.2.2.a": { title: "Context Changes (on Input)", page: 122, slug: "on-input", at: "not applicable (test with the screen reader off)" },
  "2.4.5.a": { title: "Multiple Ways", page: 106, slug: "multiple-ways", at: "optional" },
  "3.2.3.a": { title: "Consistent Navigation Patterns", page: 124, slug: "consistent-navigation", at: "optional" },
  "pdf-ua": { title: "Linked PDF documents (PDF/UA)", slug: "info-and-relationships", extra: true, level: "PDF/UA-1, checked by veraPDF" },
  "3.3.8": { title: "Accessible Authentication (Minimum)", slug: "accessible-authentication-minimum", extra: true, level: "AA, added in WCAG 2.2" },
  "1.3.5": { title: "Identify Input Purpose", page: 53, slug: "identify-input-purpose", extra: true, listed: true, level: "AA" },
  "3.3.1.b": { title: "Errors Identification", page: 126, slug: "error-identification", at: "optional" },
  "3.3.2.b": { title: "Missing Instructions", page: 130, slug: "labels-or-instructions", at: "optional" },
  "3.3.2.c": { title: "Required Form Fields", page: 132, slug: "labels-or-instructions", at: "optional" },
  // Level AAA. Useful to report, but not part of the Deque checklist.
  "3.1.4": { title: "Abbreviations", slug: "abbreviations", extra: true, level: "AAA" },
  "4.1.2.a": { title: "Name, Role, Value", page: 143, slug: "name-role-value", at: "required" },
  "4.1.2.b": { title: "Custom Controls", page: 145, slug: "name-role-value", at: "required" },
  "4.1.3.a": { title: "Status Messages", page: 148, slug: "status-messages", at: "required" },
  // Checkpoints added for the team's KT sessions, with their pages in the axe Auditor Checkpoint Guidelines.
  "1.2.2": { title: "Captions (Prerecorded)", page: 26, slug: "captions-prerecorded", extra: true, listed: true, level: "A" },
  "1.3.3.a": { title: "Visual Cues", page: 49, slug: "sensory-characteristics", extra: true, listed: true, level: "A" },
  "1.3.3.b": { title: "Sound Cues", page: 50, slug: "sensory-characteristics", extra: true, listed: true, level: "A" },
  "1.4.1.a": { title: "Color as Information", page: 54, slug: "use-of-color", extra: true, listed: true, level: "A" },
  "1.4.11.a": { title: "Non-Text Contrast - Active User Interface Components", page: 70, slug: "non-text-contrast", extra: true, listed: true, level: "AA" },
  "1.4.5": { title: "Images of Text", page: 66, slug: "images-of-text", extra: true, listed: true, level: "AA" },
  "1.4.13": { title: "Content on Hover or Focus", page: 80, slug: "content-on-hover-or-focus", extra: true, listed: true, level: "AA" },
  "2.2.1": { title: "Timing Adjustable", page: 89, slug: "timing-adjustable", extra: true, listed: true, level: "A" },
  "2.2.2": { title: "Pause, Stop, Hide", page: 91, slug: "pause-stop-hide", extra: true, listed: true, level: "A" },
  "3.2.4": { title: "Consistent Identification", page: 125, slug: "consistent-identification", extra: true, listed: true, level: "AA" },
  "3.3.2.a": { title: "Visible Labels", page: 128, slug: "labels-or-instructions", extra: true, listed: true, level: "A" },
};

export const axeCheckpoints: Record<string, string[]> = {
  "1.1.1.b": ["image-alt", "svg-img-alt", "role-img-alt", "object-alt"],
  "1.1.1.f": ["input-image-alt"],
  "1.3.1.b": ["td-headers-attr", "th-has-data-cells", "scope-attr-valid", "td-has-header", "table-fake-caption", "empty-table-header"],
  "1.3.1.e": ["heading-order", "empty-heading", "page-has-heading-one", "p-as-heading"],
  "1.3.1.f": ["list", "listitem", "definition-list", "dlitem"],
  "2.4.1.a": ["bypass", "region", "landmark-one-main", "skip-link"],
  "2.4.2.a": ["document-title"],
  "3.1.1.a": ["html-has-lang", "html-lang-valid", "html-xml-lang-mismatch"],
  "3.1.2.a": ["valid-lang"],
  "4.1.2.a": ["button-name", "link-name", "label", "select-name", "input-button-name", "frame-title", "aria-command-name",
    "aria-input-field-name", "aria-toggle-field-name", "aria-hidden-focus", "nested-interactive", "summary-name"],
  "4.1.2.b": ["aria-allowed-attr", "aria-required-attr", "aria-required-children", "aria-required-parent", "aria-roles",
    "aria-valid-attr", "aria-valid-attr-value", "aria-dialog-name", "aria-tooltip-name", "aria-meter-name", "aria-progressbar-name"],
};
const byAxeRule = new Map(Object.entries(axeCheckpoints).flatMap(([id, rules]) => rules.map((rule): [string, string] => [rule, id])));
export const checkpointForAxeRule = (rule: string) => byAxeRule.get(rule);

// result: "fail" is reserved for a contradiction the page proves by itself.
export const speechRules: Record<string, SpeechRule> = {
  "sr-label-in-name": {
    checkpoint: "2.5.3.a", result: "fail", severity: "Serious", help: "The accessible name must contain the visible label.",
    fix: ["Remove the aria-label or aria-labelledby that replaces the visible text.", "If extra context is needed, start the name with the exact visible text and add the context after it."],
    verify: ["Say \"click\" and the visible label in Voice Control or Dragon. The control is activated.", "A screen reader may still speak the label as a description, so speech alone does not prove a pass."],
  },
  "sr-symbol-name": {
    checkpoint: "4.1.2.a", result: "fail", severity: "Serious", help: "The accessible name has no words.",
    fix: ["Give the control a name that states its purpose, for example aria-label=\"Choose departure date\".", "If the name comes from an image, correct the alt text instead."],
    verify: ["Focus the control. Its purpose is announced, not punctuation or only its role."],
  },
  "sr-decorative-alt": {
    checkpoint: "1.1.1.d", result: "needs-review", severity: "Minor", help: "A decorative image is announced.",
    fix: ["If the image only separates or decorates content, set alt=\"\", or draw it with CSS."],
    verify: ["Read past the image with the virtual cursor. Nothing is announced."],
  },
  "sr-css-image": {
    checkpoint: "1.1.1.e", result: "needs-review", severity: "Serious", help: "A background image may carry meaning.",
    fix: ["Put the meaning in text, for example a visually hidden \"Warning:\" before the message.", "If the image only decorates the text, no change is needed."],
    verify: ["Read the message. Its type, such as warning or error, is announced."],
  },
  "sr-css-text": {
    checkpoint: "1.3.1.a", result: "needs-review", severity: "Moderate", help: "Text is added with CSS.",
    fix: ["Move meaningful text from the ::before or ::after rule into the HTML.", "If the text is decorative, hide it with the alternative text syntax: content: \"text\" / \"\"."],
    verify: ["Read the passage in NVDA and VoiceOver. Both announce the full sentence."],
  },
  "sr-vague-name": {
    checkpoint: "2.4.6.b", result: "needs-review", severity: "Serious", help: "The control name does not say what it does.",
    fix: ["Name the action, for example \"Submit application\" instead of \"Click\"."],
    verify: ["Focus the control without looking at the page. Its purpose is clear."],
  },
  "sr-group-unnamed": {
    checkpoint: "1.3.1.d", result: "advisory", severity: "Moderate", help: "A fieldset has no name.",
    fix: ["Add a legend with the question or topic as the first child of the fieldset.", "If the fields do not need a group, remove the fieldset."],
    verify: ["Press Tab into the group. Its name is announced with the first field."],
  },
  "sr-hint-not-linked": {
    checkpoint: "3.3.2.b", result: "advisory", severity: "Moderate", help: "A hint is not linked to its field.",
    fix: ["Give the hint an id and reference it from the field with aria-describedby."],
    verify: ["Focus the field. The hint is announced after its name."],
  },
  "sr-language-page": {
    checkpoint: "3.1.1.a", result: "needs-review", severity: "Serious", help: "The page text does not match the declared language.",
    fix: ["Set the lang attribute of the html element to the main language of the text."],
    verify: ["Read the page. The screen reader uses the pronunciation of that language."],
  },
  "sr-no-bypass": {
    checkpoint: "2.4.1.a", result: "needs-review", severity: "Moderate", help: "There is no way to skip repeated content.",
    fix: ["Wrap the main content in a main element and start it with a heading.", "Add a \"Skip to main content\" link as the first focusable element."],
    verify: ["Press D or H in NVDA, or use the VoiceOver rotor. One command reaches the main content."],
  },
  "sr-link-as-button": {
    checkpoint: "4.1.2.a", result: "advisory", severity: "Moderate", help: "A link with no destination is used as a button.",
    fix: ["Use a button element for an action on the same page. Keep links for navigation."],
    verify: ["Focus the control. It is announced as a button."],
  },
  "sr-abbreviation": {
    checkpoint: "3.1.4", result: "advisory", severity: "Minor", help: "Table headers use unexplained abbreviations.",
    fix: ["Write the full word, or use an abbr element with a title, or explain the short forms in text next to the table."],
    verify: ["Read the header cells. Each one can be understood by ear."],
  },
  "sr-opened-silently": {
    checkpoint: "4.1.2.a", result: "needs-review", severity: "Serious", help: "Content opens without its trigger exposing a state.",
    fix: ["Set aria-expanded=\"false\" on the trigger and change it to \"true\" while the content is open.", "If the trigger does not navigate, use a button that opens on activation, not on focus."],
    verify: ["Open and close the content. Expanded and collapsed are announced."],
  },
  "sr-dialog-role": {
    checkpoint: "4.1.2.b", result: "fail", severity: "Serious", help: "A dialog opens without a dialog role.",
    fix: ["Use a native dialog element with showModal(), or add role=\"dialog\" and aria-modal=\"true\".", "Name it with aria-labelledby that points to its heading."],
    verify: ["Open the dialog. Its name and the word dialog are announced."],
  },
  "sr-dialog-focus": {
    checkpoint: "2.4.3.a", result: "fail", severity: "Serious", help: "Focus does not move into an opened dialog.",
    fix: ["Move focus to the dialog or its first control when it opens. showModal() does this.", "Keep focus inside while it is open, and return it to the trigger when it closes."],
    verify: ["Open the dialog from the keyboard. The next announcement comes from inside it."],
  },
  "sr-form-message-silent": {
    checkpoint: "4.1.3.a", result: "fail", severity: "Serious", help: "A form message is not announced.",
    fix: ["Keep an empty role=\"alert\" container in the page and write the message into it.", "Or move focus to the first invalid field, or to an error summary."],
    verify: ["Submit the empty form. The message is announced without searching for it."],
  },
  "sr-change-silent": {
    checkpoint: "4.1.3.a", result: "needs-review", severity: "Moderate", help: "Text on screen changes after an action, but the change is not announced.",
    fix: ["If the change matters, such as a count or a total, put that text in an element with role=\"status\" from the start.", "If it does not matter to the task, no change is needed."],
    verify: ["Do the action with a screen reader on. The new count or total is announced."],
  },
  "sr-message-silent": {
    checkpoint: "4.1.3.a", result: "needs-review", severity: "Serious", help: "A message appears on screen but is not announced.",
    fix: ["Put the message in a container with role=\"status\" (or role=\"alert\" for errors) that is in the page before the message is written.", "Or move focus to the message if the person must act on it."],
    verify: ["Activate the control with a screen reader on. The message is announced without moving to it."],
  },
  "sr-error-not-identified": {
    checkpoint: "3.3.1.b", result: "needs-review", severity: "Serious", help: "The error does not say which field is wrong.",
    fix: ["Name each field in error and say what is wrong, for example \"Email is required\".", "Set aria-invalid=\"true\" on the field and link the message with aria-describedby."],
    verify: ["Submit the empty form. The announcement identifies a field and its problem."],
  },
  "sr-nested-title": {
    checkpoint: "4.1.2.a", result: "needs-review", severity: "Serious", help: "The control is named only by a title inside it.",
    fix: ["Move the name to the control itself with aria-label, or add visually hidden text inside it."],
    verify: ["Focus the control. Its purpose is announced, not part of its address."],
  },
  "kb-not-reachable": {
    checkpoint: "2.1.1.a", result: "fail", severity: "Critical", help: "A control cannot be reached with Tab.",
    fix: ["Use a native button or link, or add tabindex=\"0\" with Enter and Space handling.", "Remove tabindex=\"-1\" unless arrow keys move focus to the control."],
    verify: ["Press Tab from the address bar to the end of the page. Focus stops on the control and Enter activates it."],
  },
  "kb-no-key-handler": {
    checkpoint: "2.1.1.a", result: "needs-review", severity: "Critical", help: "A custom control may ignore the keyboard.",
    fix: ["Use a native button, which handles Enter and Space itself.", "Otherwise handle Enter and Space in a keydown listener."],
    verify: ["Focus the control and press Enter, then Space. Both activate a button. Only Enter activates a link."],
  },
  "kb-hover-only": {
    checkpoint: "2.1.1.a", result: "needs-review", severity: "Critical", help: "A control appears only on mouse hover.",
    fix: ["Show the control when its row has focus, for example with :focus-within, and keep it in the Tab order."],
    verify: ["Press Tab to the row. The control appears, takes focus, and opens with Enter."],
  },
  "kb-escape": {
    checkpoint: "2.1.1.a", result: "needs-review", severity: "Moderate", help: "Escape does not close the dialog.",
    fix: ["Close the dialog on Escape from any element inside it. A native dialog opened with showModal() does this."],
    verify: ["Press Escape with focus on each control in the dialog. It closes every time."],
  },
  "kb-shortcut": {
    checkpoint: "2.1.1.b", result: "needs-review", severity: "Moderate", help: "Custom shortcuts may conflict with other keys.",
    fix: ["Remove access keys, or choose combinations that browsers and screen readers do not use."],
    verify: ["Try each shortcut with NVDA and VoiceOver running. The shortcut and the screen reader both keep working."],
  },
  "kb-trap": {
    checkpoint: "2.1.2.a", result: "needs-review", severity: "Critical", help: "Focus may be trapped.",
    fix: ["Let Tab and Shift+Tab leave the component.", "If an editor needs Tab, offer another key and describe it next to the editor."],
    verify: ["Try Tab, Shift+Tab, arrows, Escape, and Enter. At least one standard or documented key leaves the component."],
  },
  "kb-character-shortcut": {
    checkpoint: "2.1.4.a", result: "needs-review", severity: "Serious", help: "A single key triggers an action.",
    fix: ["Let people turn the shortcut off or change it, or require a modifier key, or limit it to the focused component."],
    verify: ["Press the key with focus on the page. Nothing happens, or a setting turns it off."],
  },
  "kb-focus-return": {
    checkpoint: "2.4.3.a", result: "fail", severity: "Serious", help: "Focus does not return after the dialog closes.",
    fix: ["Store the element that opened the dialog and focus it when the dialog closes.", "If it no longer exists, focus the next logical control."],
    verify: ["Close the dialog with Escape and with its close button. Focus is on the control that opened it."],
  },
  "kb-focus-escapes": {
    checkpoint: "2.4.3.a", result: "fail", severity: "Critical", help: "Tab leaves an open modal dialog.",
    fix: ["Open the dialog with showModal(), or make the page behind it inert while it is open."],
    verify: ["Press Tab and Shift+Tab through the whole dialog. Focus never reaches the dimmed page."],
  },
  "kb-focus-lost": {
    checkpoint: "2.4.3.a", result: "fail", severity: "Serious", help: "Focus is lost after an action.",
    fix: ["When a control disappears, move focus to the next logical control or to the updated content."],
    verify: ["Repeat the action. document.activeElement is a control near the change, not the body."],
  },
  "kb-first-focus": {
    checkpoint: "2.4.3.a", result: "advisory", severity: "Minor", help: "Focus does not start on the first control of the dialog.",
    fix: ["Focus the first interactive element, often the close button.", "The ARIA practices also allow the least destructive button, such as Cancel, or the heading of a long dialog."],
    verify: ["Open the dialog. Focus starts where people expect to begin."],
  },
  "kb-focus-order": {
    checkpoint: "2.4.3.a", result: "needs-review", severity: "Serious", help: "Tab moves against the order on screen.",
    fix: ["Put the controls in the HTML in the order they are used, and remove positive tabindex values."],
    verify: ["Press Tab through the controls. The order is logical and matches what is shown."],
  },
  "kb-static-stop": {
    checkpoint: "2.4.3.a", result: "advisory", severity: "Minor", help: "Focus stops on text that is not interactive.",
    fix: ["Remove tabindex=\"0\" from static content. Screen readers read it without focus."],
    verify: ["Press Tab past the content. Focus goes to the next control."],
  },
  "kb-no-indicator": {
    checkpoint: "2.4.7.a", result: "fail", severity: "Serious", help: "Keyboard focus is not visible.",
    fix: ["Restore the outline, or add a :focus-visible style with a contrast of at least 3:1 against its surroundings."],
    verify: ["Press Tab to the control. A clear change shows where focus is."],
  },
  "nav-ambiguous-links": {
    checkpoint: "2.4.4.a", result: "needs-review", severity: "Serious", help: "Links cannot be told apart in the screen reader's links list.",
    fix: ["Write link text that names the destination, such as \"Read more about the office opening\".", "Or add the context with aria-label or aria-describedby that includes the visible text."],
    verify: ["Open VoiceOver's rotor (Control+Option+U) or NVDA's elements list (Insert+F7) on links. Each link says where it goes."],
  },
  "kb-no-indicator-forced-colors": {
    checkpoint: "2.4.7.a", result: "needs-review", severity: "Serious", help: "The focus indicator disappears in Windows high contrast mode.",
    fix: ["Draw focus with an outline, such as outline: 3px solid; a transparent outline (outline: 3px solid transparent) still shows in high contrast mode.", "Do not rely on box-shadow or background color alone for focus."],
    verify: ["Turn on a Windows contrast theme, or emulate forced colors in the browser's developer tools, and press Tab. Focus is visible."],
  },
  "kb-skip-link": {
    checkpoint: "2.4.1.a", result: "fail", severity: "Moderate", help: "The skip link does not move focus to the main content.",
    fix: ["Point the link at an element that exists, such as <main id=\"main\" tabindex=\"-1\">.", "Make sure no script cancels the link's default action."],
    verify: ["Press Tab once, then Enter on the skip link, then Tab. Focus lands in the main content."],
  },
  "kb-reflow-order": {
    checkpoint: "2.4.3.a", result: "needs-review", severity: "Serious", help: "At a narrow width or 200% zoom, focus order no longer follows the screen.",
    fix: ["Avoid CSS that reorders content visually (order, row-reverse, column-reverse, grid placement) in narrow layouts; change the DOM order instead."],
    verify: ["Zoom to 200%, or make the window 320 pixels wide, and press Tab through the area. Focus follows what is on screen."],
  },
  "kb-focus-hidden": {
    checkpoint: "2.4.7.a", result: "needs-review", severity: "Serious", help: "Focus lands on something invisible.",
    fix: ["Show the element while it has focus, or take it out of the Tab order while it is hidden."],
    verify: ["Press Tab through the area. Every stop can be seen."],
  },
  "kb-focus-thrown": {
    checkpoint: "2.4.7.a", result: "fail", severity: "Serious", help: "A control removes keyboard focus as soon as it receives it.",
    fix: ["Remove onfocus=\"blur()\" and any script that calls blur() or moves focus away when the control gets focus.", "Style the focus instead of hiding it, for example with :focus-visible."],
    verify: ["Press Tab to the control. Focus stays on it, a visible indicator shows, and the next Tab moves to the next control."],
  },
  "kb-focus-covered": {
    checkpoint: "2.4.11", result: "needs-review", severity: "Serious", help: "The focused element is covered or out of view.",
    fix: ["Scroll the focused element into view, and use scroll-padding to keep it clear of sticky headers and banners."],
    verify: ["Press Tab and Shift+Tab through the page at 100% and 200% zoom. Part of every focused element stays visible."],
  },
  "sr-change-on-input": {
    checkpoint: "3.2.2.a", result: "fail", severity: "Serious", help: "Changing a setting changes the context without warning.",
    fix: ["Let people choose an option first, then act with a separate Go button.", "If the change must happen at once, say so in visible text before the control."],
    verify: ["With the screen reader off, Tab to the drop-down list and press the arrow keys. The page stays where it is until you press a button."],
  },
  "kb-change-on-focus": {
    checkpoint: "3.2.1.a", result: "fail", severity: "Serious", help: "Moving focus changes the page.",
    fix: ["Start navigation, submission, or new windows only when the control is activated."],
    verify: ["Press Tab through the page without activating anything. No window opens and the page stays the same."],
  },
  "kb-disabled-stop": {
    checkpoint: "4.1.2.a", result: "needs-review", severity: "Moderate", help: "A disabled control takes focus.",
    fix: ["Use the disabled attribute, which also removes the control from the Tab order.", "If people should find it, keep it focusable and set aria-disabled=\"true\"."],
    verify: ["Press Tab to the control. It is skipped, or announced as dimmed or unavailable."],
  },
  "sr-placeholder-alt": {
    checkpoint: "1.1.1.b", result: "fail", severity: "Serious", help: "Alternative text must serve the purpose of the image.",
    fix: ["Replace the placeholder with text that serves the same purpose as the image.", "Use alt=\"\" if the image is decorative."],
    verify: ["Move to the image with G in NVDA or VO+Command+G. The announcement conveys its purpose."],
  },
  "sr-default-title": {
    checkpoint: "2.4.2.a", result: "fail", severity: "Moderate", help: "The page title must describe the page.",
    fix: ["Set a title that names the view and the product, and update it on client-side route changes."],
    verify: ["Reload the page. The first announcement identifies the view."],
  },
  "sr-redundant-image-name": {
    checkpoint: "1.1.1.a", result: "advisory", severity: "Minor", help: "Image text should not repeat the text of its control.",
    fix: ["Set alt=\"\" on the image, or aria-hidden=\"true\" on an inline SVG."],
    verify: ["Focus the control. The repeated word is announced once."],
  },
  "sr-exposed-svg": {
    checkpoint: "1.1.1.d", result: "needs-review", severity: "Minor", help: "An unnamed SVG is exposed to assistive technology.",
    fix: ["If it is decorative, add aria-hidden=\"true\".", "If it carries meaning, add role=\"img\" and an aria-label."],
    verify: ["Read past the icon with the virtual cursor. Decorative icons are silent and meaningful icons are named."],
  },
  "sr-clickable-no-role": {
    checkpoint: "4.1.2.a", result: "needs-review", severity: "Critical", help: "Content that looks clickable has no control role.",
    fix: ["Use a native button for an action or a link for navigation.", "If a native element is impossible, add the role, tabindex=\"0\", and Enter and Space handling."],
    verify: ["Press Tab to the control. Its name and role are announced, and Enter activates it."],
  },
  "sr-state-not-exposed": {
    checkpoint: "4.1.2.a", result: "needs-review", severity: "Serious", help: "A state in the styling has no programmatic equivalent.",
    fix: ["Expose the state with aria-pressed, aria-selected, aria-expanded, aria-checked, or aria-current, whichever matches the control.", "Update the attribute in the same render as the visual state."],
    verify: ["Activate the control. The new state is announced, and is repeated when you return to it."],
  },
  "sr-popup-state": {
    checkpoint: "4.1.2.a", result: "needs-review", severity: "Serious", help: "A popup trigger does not expose whether it is open.",
    fix: ["Set aria-expanded=\"false\" on the trigger and change it to \"true\" while the popup is open."],
    verify: ["Open and close the popup. Collapsed and expanded are announced."],
  },
  "sr-tabs-no-selection": {
    checkpoint: "4.1.2.b", result: "needs-review", severity: "Serious", help: "A tab list does not expose which tab is selected.",
    fix: ["Set aria-selected=\"true\" on the active tab and \"false\" on the others."],
    verify: ["Move through the tabs. Only the active tab is announced as selected."],
  },
  "sr-dialog-not-modal": {
    checkpoint: "1.3.2.a", result: "needs-review", severity: "Serious", help: "Content behind an open dialog can still be read.",
    fix: ["If the dialog is modal, open a native dialog with showModal(), or add aria-modal=\"true\" and make the background inert.", "No change is needed if users can interact with the page behind it."],
    verify: ["Open the dialog and read with the virtual cursor. Reading stays inside it until it closes."],
  },
  "sr-reading-order": {
    checkpoint: "1.3.2.a", result: "needs-review", severity: "Serious", help: "Content is read in a different order than it is shown.",
    fix: ["Put the elements in the HTML in the order people should read them, then position them with CSS.", "Avoid float: right, flex-direction: row-reverse or column-reverse, and order for content whose sequence matters."],
    verify: ["Read the passage with the virtual cursor. The order makes sense without seeing the page.", "A different order is a failure only if it changes the meaning."],
  },
  "sr-reading-jump": {
    checkpoint: "1.3.2.a", result: "needs-review", severity: "Serious", help: "The screen reader jumped backward on the page.",
    fix: ["Move the element in the HTML to the place where it is shown.", "No change is needed if both parts make sense in either order."],
    verify: ["Repeat the read-through. The spoken order keeps the meaning of the page."],
  },
  "sr-text-not-read": {
    checkpoint: "1.3.2.a", result: "needs-review", severity: "Serious", help: "The screen reader passed visible text without reading it.",
    fix: ["Remove aria-hidden or role=\"presentation\" from meaningful text.", "If the text repeats something already announced, no change is needed."],
    verify: ["Repeat the read-through. The information is announced once."],
  },
  "sr-control-not-read": {
    checkpoint: "4.1.2.a", result: "needs-review", severity: "Critical", help: "The screen reader skipped a visible control.",
    fix: ["Remove aria-hidden or role=\"presentation\" from the control and its containers.", "Use a native button, link, or field, so that it is exposed."],
    verify: ["Read through the area with the virtual cursor. The control is announced with its name and role."],
  },
  "sr-read-without-name": {
    checkpoint: "4.1.2.a", result: "fail", severity: "Critical", help: "The screen reader announced a control without a name.",
    fix: ["Add visible text, a label, or an aria-label that says what the control does."],
    verify: ["Move to the control. Its purpose is announced, not only its role."],
  },
  // From what VoiceOver or NVDA said at each Tab stop and after each press (src/heard-tab.ts, src/heard-press.ts).
  "sr-tab-silent": {
    checkpoint: "4.1.2.a", result: "needs-review", severity: "Serious", help: "The screen reader said nothing when focus moved to a control.",
    fix: ["Give the control a name, a role, and a place in the accessibility tree: use a native element, and remove aria-hidden from it and its containers."],
    verify: ["Press Tab to the control with the screen reader on. Its name and role are announced."],
  },
  "sr-name-not-heard": {
    checkpoint: "4.1.2.a", result: "needs-review", severity: "Serious", help: "The screen reader did not say the name that the browser exposes.",
    fix: ["Check that the name is on the element that takes focus, not on a container or a hidden copy.", "Remove a role, title, or description that a reader says in place of the name."],
    verify: ["Press Tab to the control with the screen reader on. Its name is announced."],
  },
  "sr-label-not-heard": {
    checkpoint: "2.5.3.a", result: "needs-review", severity: "Serious", help: "The visible label was not in what the screen reader said.",
    fix: ["Make the accessible name start with the visible text.", "Remove an aria-label that replaces the visible text."],
    verify: ["Press Tab to the control with the screen reader on. The words shown on it are announced."],
  },
  "sr-state-not-heard": {
    checkpoint: "4.1.2.a", result: "needs-review", severity: "Serious", help: "The screen reader did not say a state that the browser exposes.",
    fix: ["Put the state (aria-expanded, aria-pressed, aria-checked, aria-selected) on the element that takes focus.", "Use the role that the state belongs to, such as a checkbox for aria-checked."],
    verify: ["Press Tab to the control with the screen reader on. Its state, such as expanded or checked, is announced."],
  },
  "sr-role-in-name": {
    checkpoint: "4.1.2.a", result: "advisory", severity: "Minor", help: "The name repeats the role, so the screen reader says it twice.",
    fix: ["Take the role word out of the name: \"Submit\", not \"Submit button\". The screen reader adds the role itself."],
    verify: ["Press Tab to the control with the screen reader on. The role is announced once."],
  },
  "sr-said-twice": {
    checkpoint: "4.1.2.a", result: "needs-review", severity: "Moderate", help: "The screen reader said the same role or state twice.",
    fix: ["Expose the role and state on one element: remove the copy on a wrapper or a child, such as aria-checked on both a label and its checkbox."],
    verify: ["Press Tab to the control with the screen reader on. Each role and state is announced once."],
  },
  "sr-developer-text": {
    checkpoint: "4.1.2.a", result: "needs-review", severity: "Serious", help: "The screen reader read a file name or code instead of words.",
    fix: ["Give the control or image a name in words that says what it is or does.", "Mark a decorative image with alt=\"\" so that its file name is not read."],
    verify: ["Move to the item with the screen reader on. It is announced in plain words."],
  },
  "sr-change-not-heard": {
    checkpoint: "4.1.2.a", result: "needs-review", severity: "Serious", help: "After a press, the screen reader did not say the control's new state.",
    fix: ["Keep focus on the pressed control, and change its state attribute (aria-expanded, aria-pressed, aria-checked) instead of replacing the element.", "If the control is replaced, move focus to the new one, which then announces its state."],
    verify: ["Press the control with the screen reader on. Its new state, such as expanded or pressed, is announced."],
  },
  "sr-image-not-read": {
    checkpoint: "1.1.1.b", result: "needs-review", severity: "Moderate", help: "The screen reader skipped a visible image.",
    fix: ["If the image tells people something, give it alternative text with the same information.", "If it is decorative, no change is needed."],
    verify: ["Read past the image. Meaningful images are announced, and decorative images are silent."],
  },
  "sr-hidden-visible-text": {
    checkpoint: "1.3.2.a", result: "needs-review", severity: "Serious", help: "Visible text is hidden from screen readers.",
    fix: ["Remove aria-hidden from the meaningful text, or provide the same information in exposed text."],
    verify: ["Read the region with the virtual cursor. The information is announced once."],
  },
  "sr-repeated-name": {
    checkpoint: "2.4.6.b", result: "needs-review", severity: "Serious", help: "Several controls share the same name.",
    fix: ["If they act on different items, add the item to each name, for example \"Delete Priya Shah\", or reference it with aria-labelledby."],
    verify: ["Press Tab through the controls without looking. Each target is identifiable from its announcement."],
  },
  "sr-link-purpose": {
    checkpoint: "2.4.4.a", result: "needs-review", severity: "Serious", help: "The link purpose may be unclear.",
    fix: ["Write link text that names the destination.", "If the visible text must stay short, add context with aria-describedby or visually hidden text."],
    verify: ["Read the link with its own sentence, list item, or table cell. The destination is clear."],
  },
  "sr-ungrouped-options": {
    checkpoint: "1.3.1.d", result: "needs-review", severity: "Serious", help: "Related options have no named group.",
    fix: ["Wrap the options in a fieldset with a legend, or use role=\"radiogroup\" or role=\"group\" with aria-labelledby."],
    verify: ["Press Tab into the options. The question is announced with the first option."],
  },
  "sr-table-headers": {
    checkpoint: "1.3.1.b", result: "needs-review", severity: "Serious", help: "Cells styled as headers are not header cells.",
    fix: ["Use th for each header cell. Add scope=\"col\" or scope=\"row\" when the table has both.", "If the table is only for layout, add role=\"presentation\"."],
    verify: ["Press T in NVDA, then move between cells with Ctrl+Alt+arrow keys. The header is announced when the column changes."],
  },
  "sr-visual-heading": {
    checkpoint: "1.3.1.e", result: "needs-review", severity: "Moderate", help: "Text styled like a heading is not a heading.",
    fix: ["If it introduces the content below it, use h1 to h6 at the level that matches the hierarchy."],
    verify: ["Press H in NVDA or VO+Command+H. Navigation stops on the text with the right level."],
  },
  "sr-long-heading": {
    checkpoint: "1.3.1.e", result: "needs-review", severity: "Moderate", help: "A paragraph may be marked up as a heading.",
    fix: ["If the text does not introduce the content below it, use a paragraph and style it with CSS."],
    verify: ["Open the list of headings. Each entry is a short title for its section."],
  },
  "sr-repeated-heading": {
    checkpoint: "2.4.6.a", result: "needs-review", severity: "Moderate", help: "Several headings have the same name.",
    fix: ["If the sections differ, give each heading a distinct name.", "If they are copies, such as carousel clones, hide the copies with aria-hidden=\"true\" and make them inert."],
    verify: ["Open the list of headings. Each section appears once and can be told apart."],
  },
  "sr-heading-name": {
    checkpoint: "2.4.6.a", result: "needs-review", severity: "Moderate", help: "The heading name differs from its visible text.",
    fix: ["Remove the aria-label from the heading so its visible text is announced."],
    verify: ["Move to the heading. The announcement matches the visible text."],
  },
  "sr-visual-list": {
    checkpoint: "1.3.1.f", result: "needs-review", severity: "Moderate", help: "Text with bullet characters is not a list.",
    fix: ["Use ul or ol with li, and remove the typed bullet characters."],
    verify: ["Read the first item. The list and its item count are announced."],
  },
  "sr-voice-control-name": {
    checkpoint: "2.5.3.a", result: "advisory", severity: "Minor", help: "The name does not start with the visible label.",
    fix: ["Make the accessible name the same words as the visible label, or start it with them and add context after.", "Usually this means removing the aria-label and letting the visible text name the control."],
    verify: ["On a Mac, turn on Voice Control and say \"click\" and the visible label. The control is activated.", "On an iPhone or iPad, say \"tap\" and the visible label."],
  },
  "sr-language-name": {
    checkpoint: "3.1.2.a", result: "needs-review", severity: "Moderate", help: "A name in another language is not marked.",
    fix: ["Put the text in a visible element with a lang attribute, or put lang on the control.", "Or name the control in the page's language."],
    verify: ["Move to the control with a screen reader. The name is spoken with the right language's voice."],
  },
  "sr-direction": {
    checkpoint: "1.3.2.a", result: "needs-review", severity: "Moderate", help: "Right-to-left text is laid out left to right.",
    fix: ["Add dir=\"rtl\" (with the matching lang) to the element, or dir=\"auto\" for text people enter."],
    verify: ["Read the text with a screen reader and look at it. Numbers and punctuation sit where a reader of that language expects."],
  },
  "sr-paste-blocked": {
    checkpoint: "3.3.8", result: "fail", severity: "Serious", help: "Pasting into a sign-in field is blocked.",
    fix: ["Remove the paste handler that cancels the event, and any onpaste=\"return false\"."],
    verify: ["Copy a password or a code and paste it into the field. It appears, and a password manager can fill it."],
  },
  "sr-autocomplete-missing": {
    checkpoint: "1.3.5", result: "advisory", severity: "Moderate", help: "A sign-in field does not say what it is for.",
    fix: ["Add autocomplete=\"username\" (or \"email\") to the user name field, \"current-password\" or \"new-password\" to password fields, and \"one-time-code\" to code fields."],
    verify: ["Open the page with a password manager. It offers to fill the fields."],
  },
  "sr-cognitive-test": {
    checkpoint: "3.3.8", result: "needs-review", severity: "Serious", help: "A puzzle or copying test has no other way past it.",
    fix: ["Offer another way that needs no puzzle, such as a code sent by email, a passkey, or an audio and visual pair of tests with help available.", "Object recognition, or recognising content the person gave the site, is allowed."],
    verify: ["Find a way to continue without solving a puzzle, doing arithmetic, or copying characters."],
  },
  // AI findings: advisory, with the model's evidence and confidence. See src/ai-judgment.ts.
  "ai-alt-text": {
    checkpoint: "1.1.1.b", result: "advisory", severity: "Serious", ai: true, help: "AI finding: the text alternative may not fit the image.",
    fix: ["Write alt text that gives the image's information or function in this page, including any text shown in the image."],
    verify: ["Read the alt text without the image. It gives what a sighted reader gets from the picture."],
  },
  "ai-link-purpose": {
    checkpoint: "2.4.4.a", result: "advisory", severity: "Moderate", ai: true, help: "AI finding: the link or button may not say where it goes or what it does.",
    fix: ["Name the destination or action in the link or button text, or in the sentence around a link."],
    verify: ["Read the name with its sentence or list item. It says where the link goes or what the button does."],
  },
  "ai-heading-descriptive": {
    checkpoint: "2.4.6.a", result: "advisory", severity: "Moderate", ai: true, help: "AI finding: the heading may not describe its section.",
    fix: ["Make the heading name what the section below it is about."],
    verify: ["Read only the headings, as in a screen reader's headings list. Each says what its section holds."],
  },
  "ai-label-descriptive": {
    checkpoint: "2.4.6.b", result: "advisory", severity: "Moderate", ai: true, help: "AI finding: the label may not say what to enter.",
    fix: ["Make the label say what information goes in the field, with any format it needs."],
    verify: ["Read the label alone. It says what to type or choose."],
  },
  "pdf-not-accessible": {
    checkpoint: "pdf-ua", result: "needs-review", severity: "Serious", help: "A linked PDF fails PDF/UA checks.",
    fix: ["Export the PDF as tagged from its source (Word, InDesign) with headings, alternative text, and the document language set, or offer the same content as a web page."],
    verify: ["Open the PDF with a screen reader. Headings, reading order, images, and tables are announced as in the source document."],
  },
  "sr-error-not-associated": {
    checkpoint: "3.3.1.b", result: "needs-review", severity: "Serious", help: "A field's error is not tied to the field.",
    fix: ["When the form shows an error, set aria-invalid=\"true\" on the field and point aria-describedby (or aria-errormessage) at the error's id.", "Clear both when the field is fixed."],
    verify: ["Send the form empty, then Tab to the field with a screen reader. It says invalid and reads the error."],
  },
  "sr-state-not-updated": {
    checkpoint: "4.1.2.a", result: "needs-review", severity: "Serious", help: "A toggle changes its look but not its state.",
    fix: ["Use aria-pressed on a toggle button (or a checkbox or switch role with aria-checked), and update it when the look changes."],
    verify: ["Press the control with a screen reader running. It says pressed or not pressed, on or off."],
  },
  "sr-route-focus": {
    checkpoint: "2.4.3.a", result: "needs-review", severity: "Serious", help: "New content after a page change in the app gets no focus.",
    fix: ["After the app shows the new page, move focus to its h1 (with tabindex=\"-1\") and update document.title.", "Or announce the new page's title in a live region."],
    verify: ["Follow the link with a screen reader. It reads the new page's heading, and Tab continues from there."],
  },
  "sr-language-part": {
    checkpoint: "3.1.2.a", result: "needs-review", severity: "Moderate", help: "Text in another language is not marked.",
    fix: ["Add the matching lang attribute to the element, for example lang=\"ja\".", "Proper names and technical terms are exempt."],
    verify: ["Read the passage. The screen reader switches to that language's pronunciation."],
  },
  "sr-error-not-linked": {
    checkpoint: "3.3.1.b", result: "advisory", severity: "Moderate", help: "An invalid field is not linked to its error message.",
    fix: ["Give the message an id and reference it from the field with aria-describedby.", "Check that the visible text names the field and the problem. Missing text is a failure, while a missing link is a best practice."],
    verify: ["Focus the invalid field. Its name, invalid state, and error message are announced."],
  },
  "sr-required-state": {
    checkpoint: "3.3.2.c", result: "advisory", severity: "Moderate", help: "A field marked with an asterisk does not expose its required state.",
    fix: ["Add the required attribute or aria-required=\"true\"."],
    verify: ["Focus the field. Required is announced."],
  },
  "sr-silent-status": {
    checkpoint: "4.1.3.a", result: "needs-review", severity: "Serious", help: "A status message appeared outside a live region.",
    fix: ["Render an empty role=\"status\" container on page load, or role=\"alert\" for urgent errors.", "Write the message into that container after the action, without moving focus."],
    verify: ["Repeat the action with the screen reader on. The message is announced and focus does not move."],
  },
  "sr-late-live-region": {
    checkpoint: "4.1.3.a", result: "needs-review", severity: "Moderate", help: "A live region was added with its message already inside.",
    fix: ["Keep the live region in the page from load and change only its text."],
    verify: ["Repeat the action several times in NVDA and VoiceOver. The message is announced every time."],
  },
  // Added for the screen reader topics of the team's KT sessions.
  "sr-placeholder-label": {
    checkpoint: "3.3.2.a", result: "needs-review", severity: "Moderate", help: "A field is labelled only by its placeholder.",
    fix: ["Add a visible label that stays when someone types, with <label for> or aria-labelledby.", "Keep the placeholder for an example value, not for the field's name."],
    verify: ["Type in the field. Its label is still on screen, and the screen reader announces it when the field gets focus."],
  },
  "sr-strikethrough": {
    checkpoint: "1.3.1.a", result: "needs-review", severity: "Moderate", help: "Struck-through text is marked only by its styling.",
    fix: ["Use <del> or <s> for removed text, and say so in words, for example visually hidden text \"was\" before an old price."],
    verify: ["Read the text with a screen reader. It is clear which value is removed or out of date."],
  },
  "sr-layout-relation": {
    checkpoint: "1.3.1.a", result: "needs-review", severity: "Serious", help: "Who wrote a message, or what a reply answers, is shown only by layout.",
    fix: ["Start each chat message with its sender, visibly or in visually hidden text, such as \"Priya:\".", "Nest replies in lists or articles under the comment they answer, or say \"Reply to Priya\" in text."],
    verify: ["Read the messages with a screen reader. Each one says who wrote it, or which comment it answers."],
  },
  "sr-image-of-text": {
    checkpoint: "1.4.5", result: "needs-review", severity: "Moderate", help: "An image may show text that could be real text.",
    fix: ["Use real text styled with CSS.", "Logos, and text that must look a certain way, are allowed. They still need alt text with the same words."],
    verify: ["Select the words with the mouse, or zoom to 200%. Real text can be selected and stays sharp."],
  },
  "sr-moving-no-pause": {
    checkpoint: "2.2.2", result: "needs-review", severity: "Serious", help: "Content moves for more than five seconds with no way to pause it.",
    fix: ["Add a Pause button (and Play) next to the moving content, reachable by keyboard and named, for example \"Pause news ticker\".", "Or stop the movement after five seconds."],
    verify: ["Tab to the pause control and press Enter. The movement stops, and the screen reader announces the button's new state."],
  },
  "sr-silent-indicator": {
    checkpoint: "1.3.1.a", result: "needs-review", severity: "Moderate", help: "A badge or coloured dot may not be conveyed to screen readers.",
    fix: ["Put what the dot or count means into the control's name, value, or description, for example \"Help, 1 unread notification\" or \"Filters, 2 applied\"."],
    verify: ["Focus the control with a screen reader. What the dot or the number means is announced."],
  },
  "sr-tooltip-not-linked": {
    checkpoint: "1.3.1.a", result: "needs-review", severity: "Moderate", help: "A tooltip is not linked to the control it describes.",
    fix: ["Give the tooltip role=\"tooltip\" and an id, and reference it from the control with aria-describedby."],
    verify: ["Focus the control with a screen reader. The tooltip text is read after its name."],
  },
  "kb-tooltip-focus": {
    checkpoint: "1.4.13", result: "needs-review", severity: "Serious", help: "A tooltip appears on mouse hover but not on keyboard focus.",
    fix: ["Make the trigger focusable (a button, or tabindex=\"0\"), and show the tooltip on :focus as well as on hover."],
    verify: ["Press Tab to the trigger. The tooltip appears, stays while focus is there, and Escape closes it."],
  },
  "kb-sr-shortcut": {
    checkpoint: "2.1.1.b", result: "needs-review", severity: "Serious", help: "A page shortcut uses keys that screen readers use.",
    fix: ["Choose another combination. VoiceOver uses Control+Option with most keys, and NVDA uses Control+Alt with the arrow keys to move through tables."],
    verify: ["Turn on VoiceOver and NVDA and press the shortcut. The page's action still runs, and the screen reader command still works."],
  },
  "sr-chart-data": {
    checkpoint: "1.1.1.b", result: "needs-review", severity: "Serious", help: "A chart's data may not reach screen readers.",
    fix: ["Give the chart a name that says what it shows, and the data in text or a table next to it.", "For Highcharts, turn on its accessibility module."],
    verify: ["Move to the chart with a screen reader. Its title and its values can be read."],
  },
  "sr-alt-redundant": {
    checkpoint: "1.1.1.b", result: "advisory", severity: "Minor", help: "The alternative text repeats words the screen reader already says.",
    fix: ["Drop \"image of\" or \"picture of\": the screen reader already says it is an image.", "If a caption next to the image says the same, use alt=\"\" or describe something the caption does not."],
    verify: ["Read the image with a screen reader. Nothing is said twice."],
  },
  "sr-captcha": {
    checkpoint: "1.1.1.g", result: "needs-review", severity: "Serious", help: "A CAPTCHA needs a text that says what it is for, and a way to solve it without sight.",
    fix: ["Give the CAPTCHA a short text alternative that says what it is for, such as \"Security check: type the words shown\", not the answer.", "Offer another way to pass it, such as an audio CAPTCHA, or a check that needs no picture."],
    verify: ["Move to the CAPTCHA with a screen reader. Its purpose is announced, and an audio or other option can be reached and used."],
  },
  "sr-no-transcript": {
    checkpoint: "1.2.1.a", result: "needs-review", severity: "Serious", help: "Recorded audio has no transcript.",
    fix: ["Publish a transcript of the audio and link it next to the player, such as \"Read the transcript\"."],
    verify: ["Find the transcript next to the player. It gives all the speech and the important sounds."],
  },
  "sr-media-unnamed": {
    checkpoint: "1.1.1.h", result: "needs-review", severity: "Moderate", help: "A video or audio clip has nothing that says what it is about.",
    fix: ["Put a heading, caption, or sentence next to the player that names the clip, or give the element an aria-label."],
    verify: ["Before playing it, read the area around the player with a screen reader. The topic of the clip is clear."],
  },
  "sr-control-boundary": {
    checkpoint: "1.4.11.a", result: "needs-review", severity: "Serious", help: "A form field is shown only by a border that is too faint to see.",
    fix: ["Give the field's border at least 3:1 contrast with the background around it, for example #767676 on white.", "Or give the field a fill that stands out from the page at 3:1."],
    verify: ["Measure the border colour against the background next to it. The ratio is at least 3:1, or the field has another edge that is."],
  },
  "sr-sensory-only": {
    checkpoint: "1.3.3.a", result: "needs-review", severity: "Serious", help: "Instructions point to a control by its shape, place, or a sound alone.",
    fix: ["Name the control in the instructions as well, such as \"press the round Start button\" or \"choose Next, on the right\".", "For a sound, also show a message or change on screen."],
    verify: ["Follow the instructions with a screen reader and with the sound off. Each control or moment they refer to can be found."],
  },
  "sr-colour-only": {
    checkpoint: "1.4.1.a", result: "needs-review", severity: "Serious", help: "Text points to items by their colour alone.",
    fix: ["Mark the items another way too, such as an asterisk or the word \"required\" in each label, and say so in the instructions.", "For required fields, also set the required attribute so a screen reader announces it."],
    verify: ["Read the form with a screen reader and in grayscale. Each item the text refers to can be found without seeing colour."],
  },
  "sr-alt-long": {
    checkpoint: "1.1.1.b", result: "needs-review", severity: "Moderate", help: "The alternative text is very long, so a screen reader reads all of it each time.",
    fix: ["Keep the alternative text to what the image is for, in a short phrase. A logo needs only the name of the site or company.", "Put a long description in the page text, or in a description that aria-describedby points to."],
    verify: ["Move to the image with a screen reader. What it says is short and gives the image's purpose."],
  },
  "sr-link-no-context": {
    checkpoint: "2.4.4.a", result: "fail", severity: "Serious", help: "A vague link has no context that explains where it goes.",
    fix: ["Write link text that names the destination, such as \"Read more about the office opening\".", "Or put the link in a sentence, list item, or table cell that explains it, or reference that text with aria-describedby."],
    verify: ["Read the link with its sentence, list item, or table cell. The destination is clear."],
  },
  "sr-message-brief": {
    checkpoint: "2.2.1", result: "needs-review", severity: "Serious", help: "A message disappears before people can read it.",
    fix: ["Keep the message until it is closed, or until the person moves on.", "Also put it in a live region (role=\"status\") so screen readers announce it."],
    verify: ["Do the action with a screen reader on, and wait. The message is announced and stays long enough to read."],
  },
  "sr-route-title": {
    checkpoint: "2.4.2.a", result: "needs-review", severity: "Moderate", help: "The page title did not change with the app's page.",
    fix: ["Set document.title on each route change, naming the view first, for example \"Scorecards - Interviews | Acme\"."],
    verify: ["Follow the link with a screen reader. The new title is read, and the browser tab shows it."],
  },
  "sr-repeated-title": {
    checkpoint: "2.4.2.a", result: "needs-review", severity: "Moderate", help: "Different pages share one title.",
    fix: ["Give each page a title that names its own view, for example \"Scorecards - Interviews | Acme\"."],
    verify: ["Open each page. The browser tab, and the first thing the screen reader reads, names that page."],
  },
  "sr-inconsistent-name": {
    checkpoint: "3.2.4", result: "needs-review", severity: "Minor", help: "The same link or control has different names on different pages.",
    fix: ["Use one name for a control that does the same thing on every page."],
    verify: ["Compare the control on each page with a screen reader. It is announced the same way."],
  },
  "sr-one-way": {
    checkpoint: "2.4.5.a", result: "needs-review", severity: "Moderate", help: "The menu may be the only way to find a page.",
    fix: ["Add a second way to reach pages, such as a search field, a site map, or an A to Z index, linked from every page."],
    verify: ["From any page, find another page both through the menu and another way, such as search or the site map."],
  },
  "sr-inconsistent-navigation": {
    checkpoint: "3.2.3.a", result: "needs-review", severity: "Moderate", help: "Repeated navigation links come in a different order on different pages.",
    fix: ["Keep the links in the header, menu and footer in the same order on every page. Links can be added or left out, but the ones that repeat keep their order."],
    verify: ["Open two pages and move through the menu with Tab or the screen reader's links list. The repeated links come in the same order."],
  },
  "sr-captions-incomplete": {
    checkpoint: "1.2.2", result: "needs-review", severity: "Serious", help: "The captions file may be missing, empty, or cover only part of the video.",
    fix: ["Provide a captions file that covers all of the speech and the important sounds."],
    verify: ["Play the video with captions on. They cover the whole video, in time with the speech. Whether they are accurate still needs a person."],
  },
};

export function speechRule(id: string, checkpoint = speechRules[id].checkpoint): RuleInfo {
  const { help, severity } = speechRules[id];
  const { title, slug, page, level, listed } = speechCheckpoints[checkpoint];
  return {
    id, description: `${checkpoint} ${title}. ${page ? `Guideline page ${page}` : listed ? `WCAG Level ${level}` : `WCAG Level ${level}, outside the Deque checklist`}.`, help, url: understanding(slug), severity,
    tags: ["screen-reader", checkpoint, `wcag${checkpoint.split(".").slice(0, 3).join("")}`, ...(speechRules[id].ai ? ["ai-finding"] : [])],
  };
}

// A checkpoint without a finding stays "manual-required": silence is not a pass.
export function speechLedger(checks: Check[], untested = "manual-required") {
  return Object.entries(speechCheckpoints).filter(([, { extra }]) => !extra).map(([id, { title, at }]) => {
    const found = checks.filter(({ checkpoint }) => checkpoint === id);
    const result = ["fail", "needs-review"].find((value) => found.some((check: Check) => check.result === value)) ?? untested;
    return { id, title: `${title}. Screen reader ${at}.`, result, checks: found.length };
  });
}
