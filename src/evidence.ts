const privateText = /[\w.!#$%&'*+/=?^_\x60{|}~-]+@[\w.-]+\.[A-Za-z]{2,}|(?:\bBearer\s+[\w.-]+)|(?:\b(?:password|token|secret|api[_-]?key|session[_-]?id)\s*[:=]\s*["']?[\w./+=-]{4,})/gi;
const privateFields = new Set([
  "announcements", "accessibleSnapshot", "focusedSnapshot", "messageText", "sourceCode", "expected", "actual",
  "selector", "focusChanges", "before", "after", "summary", "target", "shareUrl", "targets",
  "computed", "frame", "heard", "state", "states", "tabStops", "reason", "errors", "error", "screenshotError", "coverage",
  "context", "description", "vision", "mapBox", "quickNav", "component", "explanation", "pressedTarget", "tabHeard", "pressHeard",
]);

export function redactEvidence(value, restricted = false) {
  if (Array.isArray(value)) return value.map((entry) => redactEvidence(entry, restricted));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => {
      if (restricted && privateFields.has(key)) {
        if (entry == null) return [];
        return [[key, Array.isArray(entry) ? [] : "Restricted evidence"]];
      }
      return [[key, redactEvidence(entry, restricted)]];
    }));
  }
  return typeof value === "string" ? value.replace(privateText, "[redacted]") : value;
}

export function screenshotMasks(page) {
  const sensitive = "[contenteditable], [data-private], [data-sensitive]";
  return page.frames().map((frame) => frame.locator(sensitive));
}

// Hides what is typed without covering a button or icon that sits on top of the field.
const fields = "input:not([type=checkbox],[type=radio],[type=button],[type=submit],[type=reset],[type=image]), textarea";
export const screenshotStyle = `:is(${fields}) { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; transition: none !important; }`;

// --private-evidence or A11Y_EVIDENCE=private keeps only fingerprints; --masked-evidence or A11Y_EVIDENCE=masked
// keeps readable evidence with typed text, emails, and tokens hidden. Signed-in runs are private unless told.
export function evidenceMode(values, signedIn, env = process.env) {
  const wanted = values["private-evidence"] ? "private" : values["masked-evidence"] ? "masked" : env.A11Y_EVIDENCE || null;
  if (wanted && !["private", "masked"].includes(wanted)) throw new Error("A11Y_EVIDENCE must be private or masked.");
  return wanted ?? (signedIn ? "private" : "masked");
}
