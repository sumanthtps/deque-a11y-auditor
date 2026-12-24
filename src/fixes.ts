import axe from "axe-core";
import type { Page } from "playwright";
import type { Check, SuggestedFix } from "./types.ts";

// Suggested fixes: for each finding, the change to the element's own code, filled in with what the
// auditor saw, so a developer can apply it without working it out. Fixes come from fixed templates per
// rule, so the same finding always gets the same fix. Where a fix can be checked, discovery applies it
// to the page and runs the rule again (verifyFixes), and the fix says whether the rule then passed.

// The opening tag of an element, its tag name, and its attributes.
export function startTag(html: string | null | undefined) {
  const match = /^\s*<([a-z][\w-]*)([^>]*)>/i.exec(html ?? "");
  if (!match) return null;
  const attributes: Record<string, string> = {};
  for (const [, name, , double, single, bare] of match[2].matchAll(/([^\s=\/]+)(\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) attributes[name.toLowerCase()] = decode(double ?? single ?? bare ?? "");
  const tag = match[1].toLowerCase();
  const rest = html!.slice(match[0].length);
  // The element's own content, kept as written, so a fix never drops options, images or icons.
  // Source code is cut at 600 characters, so content without its closing tag is not complete.
  const closing = new RegExp(`</${tag}\\s*>\\s*$`, "i");
  const text = decode(rest.replace(/<[^>]+>/g, "")).trim();
  return { tag, attributes, text, inner: closing.test(rest) ? rest.replace(closing, "") : null };
}

// outerHTML and axe give attribute values with entities, which buildTag would encode a second time.
const entities: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", "#39": "'", "#x27": "'" };
function decode(value: string) {
  return value.replace(/&(amp|quot|apos|lt|gt|#39|#x27);/gi, (entity, name: string) => entities[name.toLowerCase()] ?? entity);
}

const quote = (value: unknown) => String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

export function buildTag(tag: string | undefined, attributes: Record<string, string | undefined | null>, inner: string | null = null) {
  const parts = Object.entries(attributes).filter(([, value]) => value !== undefined && value !== null).map(([name, value]) => (value === "" ? name : `${name}="${quote(value)}"`));
  const open = `<${tag}${parts.length ? ` ${parts.join(" ")}` : ""}>`;
  return ["input", "img", "br", "hr", "meta", "link", "source"].includes(tag ?? "") ? open : `${open}${inner ?? ""}</${tag}>`;
}

const visibleFrom = (summary: string | null | undefined) => /visible label "([^"]+)"/i.exec(summary ?? "")?.[1] ?? /"([^"]+)" is not in what was announced/i.exec(summary ?? "")?.[1] ?? null;

// Returns { explanation, before, after, language } or null when the written guidance is the best help.
export function suggestFix(check: Check): SuggestedFix | null {
  const id = check.id ?? check.rule?.id ?? "";
  const element = startTag(check.sourceCode);
  const attributes: Record<string, string | undefined> = { ...(element?.attributes ?? {}) };
  const before = check.sourceCode ? check.sourceCode.split("\n")[0].slice(0, 600) : null;
  const tag = element?.tag;
  const inner = element?.text ?? "";
  const content = element?.inner ?? quote(inner);
  const withAttributes = (changes: Record<string, string | undefined>, text = content) => buildTag(tag, { ...attributes, ...changes }, text);

  if (["label", "select-name", "sr-read-without-name"].includes(id) && ["input", "select", "textarea"].includes(tag ?? "")) {
    const fieldId = attributes.id || attributes.name || "field-1";
    return { explanation: "Give the field a visible label tied to it with for and id. Replace the label text with what the field is for.", before, after: `<label for="${quote(fieldId)}">What this field is for</label>\n${withAttributes({ id: fieldId })}`, language: "html", template: "label-for" };
  }
  if (["button-name", "link-name", "sr-read-without-name"].includes(id) && tag) {
    return { explanation: `Give the ${tag === "a" ? "link" : "control"} a name: visible text if you can, or aria-label. Replace the words with what it does.`, before, after: withAttributes({ "aria-label": tag === "a" ? "Where this link goes" : "What this button does" }), language: "html", template: "aria-label" };
  }
  if (["image-alt", "input-image-alt", "role-img-alt"].includes(id) && tag) {
    return { explanation: "Describe the image in alt. Use alt=\"\" only if it is decorative and says nothing new.", before, after: withAttributes({ alt: "What the image shows" }), language: "html", template: "alt" };
  }
  if (["label-content-name-mismatch", "sr-label-in-name", "sequence-label-in-name", "ai-vision-label"].includes(id)) {
    const visible = visibleFrom(check.summary) ?? inner;
    if (tag && visible) {
      const label = attributes["aria-label"];
      return {
        explanation: `Start the accessible name with the visible words "${visible}", so a person who says what they see can use the control. Often removing aria-label is enough.`,
        before, after: withAttributes({ "aria-label": label && !label.toLowerCase().includes(visible.toLowerCase()) ? `${visible}${label ? `, ${label.toLowerCase()}` : ""}` : visible }), language: "html", template: "label-in-name",
      };
    }
  }
  if (["tabindex", "kb-focus-order"].includes(id) && Number(attributes.tabindex) > 0) {
    return { explanation: "Remove the positive tabindex and put the element where it belongs in the page's code order.", before, after: withAttributes({ tabindex: undefined }), language: "html", template: "tabindex" };
  }
  if (["sr-message-silent", "sr-form-message-silent", "sr-change-silent", "4.1.3.a"].includes(id)) {
    return {
      explanation: "Put a status container in the page when it loads, and write the message into it. Screen readers announce changes inside it without moving focus.",
      before, after: `<div role="status" aria-live="polite" aria-atomic="true" id="status"></div>\n<script>\n  // When the action finishes:\n  document.getElementById("status").textContent = "Search saved";\n</script>`, language: "html", template: "live-region",
    };
  }
  if (id === "kb-focus-return" || id === "kb-focus-lost") {
    return {
      explanation: "Remember the element that opened the dialog, and move focus back to it when the dialog closes.",
      before: null, after: `const opener = document.activeElement;\ndialog.showModal();\ndialog.addEventListener("close", () => opener.focus(), { once: true });`, language: "js", template: "return-focus",
    };
  }
  if (id === "kb-trap") {
    return { explanation: "Do not cancel Tab. Let Tab and Shift+Tab leave the widget, or handle arrow keys inside it and Tab out of it.", before: null, after: `widget.addEventListener("keydown", (event) => {\n  if (event.key === "Tab") return; // never preventDefault on Tab\n  // handle arrow keys here\n});`, language: "js", template: "no-trap" };
  }
  if (["kb-skip-link", "skip-link", "sr-no-bypass", "bypass"].includes(id)) {
    return { explanation: "Point the skip link at the main content, and let that element take focus.", before, after: `<a class="skip-link" href="#main">Skip to main content</a>\n…\n<main id="main" tabindex="-1">`, language: "html", template: "skip-link" };
  }
  if (["landmark-one-main", "region"].includes(id)) {
    return { explanation: "Wrap the page's main content in one main element.", before: null, after: `<main id="main">\n  <h1>Page title</h1>\n  …\n</main>`, language: "html", template: "main" };
  }
  if (["heading-order", "page-has-heading-one", "empty-heading"].includes(id)) {
    return { explanation: "Use one h1 for the page title, then h2 for sections and h3 inside them, without skipping levels. Every heading needs text.", before, after: `<h1>Jobs</h1>\n<h2>Open roles</h2>\n<h3>Engineering</h3>`, language: "html", template: "headings" };
  }
  if (["nav-ambiguous-links", "sr-link-purpose", "sr-repeated-name"].includes(id) && tag === "a") {
    return { explanation: "Keep the visible words, and add the destination for screen readers, so the links list tells the links apart.", before, after: withAttributes({}, `${element?.inner ?? quote(inner || "Read more")}<span class="visually-hidden"> about the article title</span>`), language: "html", template: "link-context" };
  }
  if (id === "kb-focus-hidden" || id === "kb-focus-covered") {
    return { explanation: "Either show the element while it has focus, or take it out of the Tab order while it is hidden.", before, after: withAttributes({ tabindex: "-1", "aria-hidden": "true" }), language: "html", template: "hidden-focus" };
  }
  if (id === "kb-reflow-order") {
    return { explanation: "Do not reverse or reorder content with CSS at narrow widths; change the order in the HTML so the screen and the Tab order agree.", before: null, after: `/* Instead of */\n@media (max-width: 700px) { .row { flex-direction: column-reverse; } }\n/* keep the visual order and the code order the same */\n@media (max-width: 700px) { .row { flex-direction: column; } }`, language: "css", template: "reflow" };
  }
  if (id === "sr-dialog-role" && tag) {
    return { explanation: "Expose the dialog as a dialog with a name, or use the dialog element with showModal().", before, after: withAttributes({ role: "dialog", "aria-modal": "true", "aria-labelledby": "dialog-title" }), language: "html", template: "dialog-role" };
  }
  return null;
}

// Rules whose fix discovery can try on the page and check again with axe.
export const checkableRules = new Set(["label", "select-name", "button-name", "link-name", "image-alt", "input-image-alt", "label-content-name-mismatch", "tabindex"]);

export function addSuggestedFixes(checks: Check[]) {
  for (const check of checks) {
    if (!check.rule || check.suggestedFix) continue;
    const fix = suggestFix(check);
    if (fix) check.suggestedFix = fix;
  }
  return checks;
}

// Applies each checkable fix to its element in the page, runs that one axe rule on it, and puts the page back.
export async function verifyFixes(page: Page, checks: Check[], { limit = 25 } = {}) {
  const candidates = checks.filter((check: Check) => check.suggestedFix?.after && check.foundBy === "axe-core" && checkableRules.has(check.id) && check.selector).slice(0, limit);
  if (!candidates.length) return;
  if (!await page.evaluate(() => Boolean(window.axe?.run))) await page.evaluate(axe.source);
  for (const check of candidates) {
    let target: string | null;
    try {
      const parsed: unknown = JSON.parse(check.selector!);
      target = Array.isArray(parsed) && parsed.length === 1 && typeof parsed[0] === "string" ? parsed[0] : null;
    } catch {
      target = null;
    }
    if (!target) continue;
    check.suggestedFix!.verified = await page.evaluate(async ({ selector, after, rule }) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element || !window.axe) return null;
      const template = document.createElement("template");
      template.innerHTML = after;
      const added = [...template.content.childNodes];
      const placeholder = document.createComment("fix");
      element.replaceWith(placeholder);
      placeholder.after(...added);
      try {
        const nodes = added.filter((node): node is Element => node.nodeType === Node.ELEMENT_NODE);
        const result = await window.axe.run({ include: nodes }, { runOnly: [rule], resultTypes: ["violations"] });
        return result.violations.length === 0;
      } catch {
        return null;
      } finally {
        for (const node of added) node.remove();
        placeholder.replaceWith(element);
      }
    }, { selector: target, after: check.suggestedFix!.after, rule: check.id }).catch(() => null);
  }
}
