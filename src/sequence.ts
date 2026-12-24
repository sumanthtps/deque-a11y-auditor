// Compares each step with the ones before it: does focus move in the visual direction a reader expects,
// does the name a person sees match the name that is spoken, and is the group, list, dialog, or table a
// control belongs to announced when focus enters it. All of it comes from element positions and the DOM,
// so it is repeatable. The findings are for a person to review; they never change a checkpoint verdict.
import { findJumps } from "./order.ts";
import type { BrowserContext, Page } from "playwright";
import type { Check, NavStep, StepContext } from "./types.ts";

// A step in a journey that the sequence checks flag for review.
export interface SequenceFinding {
  kind: keyof typeof sequenceRules;
  step: NavStep["number"];
  key: NavStep["key"];
  summary: string;
  html?: string;
  from?: NavStep["number"];
}

const understanding = (slug: string) => `https://www.w3.org/WAI/WCAG22/Understanding/${slug}`;

const squash = (value: unknown) => String(value ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// Runs in the page. Describes the focused element and what it sits inside.
export function readContext(): StepContext {
  // Read as a form control, since labels are read where they exist.
  let element = document.activeElement as HTMLInputElement | null;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement as HTMLInputElement;
  if (!element || element === document.body || element === document.documentElement) {
    const modalOpen = [...document.querySelectorAll<HTMLElement>("dialog[open], [role=dialog][aria-modal=true], [role=alertdialog][aria-modal=true]")]
      .some((node) => (node.matches(":modal") || node.getAttribute("aria-modal") === "true") && node.getClientRects().length);
    return { url: location.href.split("#")[0], focused: false, modalOpen };
  }
  const focused = element;
  const text = (node: Element | null | undefined) => ((node as HTMLElement | null | undefined)?.innerText ?? node?.textContent ?? "").replace(/\s+/g, " ").trim();
  const byIds = (ids: string | null) => (ids ?? "").split(/\s+/).filter(Boolean).map((id: string) => text((focused.getRootNode() as Document | ShadowRoot).getElementById?.(id) ?? document.getElementById(id))).join(" ").trim();
  const nameOf = (node: Element | null | undefined) => node && (node.getAttribute("aria-label") || byIds(node.getAttribute("aria-labelledby")) || "");
  const rect = element.getBoundingClientRect();
  let pinned = false;
  for (let node: HTMLElement | null = element; node && node !== document.documentElement; node = node.parentElement) {
    const position = getComputedStyle(node).position;
    if (position === "fixed" || position === "sticky") {
      pinned = true;
      break;
    }
  }
  const style = getComputedStyle(element);
  const labels = [...(element.labels ?? [])].map(text).filter(Boolean);
  const own = ["INPUT", "SELECT", "TEXTAREA"].includes(element.tagName) ? "" : text(element);
  const visibleLabel = (labels.join(" ") || own || element.getAttribute("placeholder") || "").slice(0, 200);
  const accessibleName = (nameOf(element) || visibleLabel || element.getAttribute("title") || element.getAttribute("alt") || "").slice(0, 200);
  const dialog = element.closest<HTMLElement>("dialog[open], [role=dialog], [role=alertdialog]");
  const openModals = [...document.querySelectorAll<HTMLElement>("dialog[open], [role=dialog][aria-modal=true], [role=alertdialog][aria-modal=true]")]
    .filter((node) => node.matches(":modal") || node.getAttribute("aria-modal") === "true")
    .filter((node) => node.getClientRects().length && getComputedStyle(node).visibility !== "hidden");
  const fieldset = element.closest<HTMLElement>("fieldset");
  const group = element.closest<HTMLElement>("[role=group], [role=radiogroup], [role=toolbar], [role=tablist], [role=menu], [role=menubar], [role=listbox]");
  const groupName = (fieldset && text(fieldset.querySelector<HTMLElement>(":scope > legend"))) || nameOf(group) || "";
  const item = element.closest<HTMLElement>("li, [role=listitem], [role=option], [role=menuitem], [role=tab], [role=treeitem]");
  const list = item?.parentElement?.closest<HTMLElement>("ul, ol, [role=list], [role=listbox], [role=menu], [role=tablist], [role=tree]");
  const siblings = list ? [...list.querySelectorAll<HTMLElement>(":scope > li, :scope > [role=listitem], :scope > [role=option], :scope > [role=menuitem], :scope > [role=tab], :scope > [role=treeitem]")] : [];
  const cell = element.closest<HTMLElement>("td, th, [role=gridcell], [role=cell]");
  let columnHeader = "";
  if (cell) {
    const table = cell.closest<HTMLElement>("table, [role=grid], [role=table]");
    const index = [...cell.parentElement?.children ?? []].indexOf(cell);
    const header = table?.querySelector<HTMLElement>("thead tr, [role=row]")?.children[index];
    if (header && header !== cell) columnHeader = text(header).slice(0, 120);
  }
  return {
    url: location.href.split("#")[0],
    focused: true,
    tag: element.tagName.toLowerCase(),
    id: element.id || undefined,
    html: element.outerHTML.slice(0, 600),
    role: element.getAttribute("role") || undefined,
    visibleLabel,
    accessibleName,
    box: { left: rect.left + (pinned ? 0 : scrollX), top: rect.top + (pinned ? 0 : scrollY), right: rect.right + (pinned ? 0 : scrollX), bottom: rect.bottom + (pinned ? 0 : scrollY) },
    viewport: { width: innerWidth, height: innerHeight, scrollX, scrollY },
    pinned,
    rtl: style.direction === "rtl",
    hidden: !rect.width || !rect.height || style.visibility === "hidden" || Number(style.opacity) === 0,
    dialog: dialog ? { name: nameOf(dialog) || text(dialog.querySelector<HTMLElement>("h1, h2, h3")).slice(0, 120) } : null,
    modalOpen: openModals.length > 0,
    insideModal: openModals.some((node) => node.contains(element)),
    group: groupName ? { name: groupName.slice(0, 120) } : null,
    list: list && item && siblings.includes(item) ? { position: siblings.indexOf(item) + 1, count: siblings.length } : null,
    column: columnHeader || null,
  };
}

export async function stepContext(page: Page) {
  try {
    return await page.evaluate(readContext);
  } catch {
    return null;
  }
}

// The map segment a step belongs to: a new page or an opened or closed dialog starts a new one.
export const segmentKey = (context: StepContext | null | undefined) => context ? `${context.url}\u0000${context.dialog?.name ?? ""}\u0000${Boolean(context.modalOpen)}` : null;

const label = (context: StepContext | null | undefined) => context?.accessibleName || context?.visibleLabel || context?.tag || "element";

// steps: [{ number, key, context, heard: [phrases] }] in order. Returns findings for review.
export function sequenceFindings(steps: NavStep[]) {
  const findings: SequenceFinding[] = [];
  const add = (kind: SequenceFinding["kind"], step: NavStep, summary: string, extra: Partial<SequenceFinding> = {}) => findings.push({ kind, step: step.number, key: step.key, summary, html: step.context?.html, ...extra });

  // Direction: within one page and dialog, each Tab should move forward in reading order; Shift+Tab backward.
  const runs: { key: string; steps: NavStep[] }[] = [];
  steps.forEach((step: NavStep, index: number) => {
    const tabbing = step.key === "Tab" || step.key === "Shift+Tab";
    const previous = runs.at(-1);
    // A run is unbroken Tab presses (or Shift+Tab presses) on one page: any other key in between ends it.
    const fits = previous && tabbing && previous.key === step.key && previous.steps.at(-1) === steps[index - 1]
      && segmentKey(previous.steps.at(-1)!.context) === segmentKey(step.context) && previous.steps.at(-1)!.role === step.role;
    if (fits) previous.steps.push(step);
    else if (tabbing && step.context?.focused) runs.push({ key: step.key!, steps: [step] });
  });
  // The step before a run is where focus started.
  for (const run of runs) {
    const index = steps.indexOf(run.steps[0]);
    const before = steps[index - 1];
    // Pressing Enter or Space can move where the next Tab starts (a skip link, Back to top), so only a
    // Tab, Shift+Tab, or arrow key step counts as the place focus started from.
    const trusted = before && /^(?:Shift\+)?Tab$|^Arrow/.test(before.key ?? "");
    if (trusted && before.role === run.steps[0].role && before.context?.focused && segmentKey(before.context) === segmentKey(run.steps[0].context)) run.steps.unshift(before);
    const ordered = run.key === "Shift+Tab" ? [...run.steps].reverse() : run.steps;
    const items = ordered.filter((step: NavStep) => step.context?.focused && !step.context.hidden).map((step: NavStep) => ({
      text: label(step.context) || "x", phrase: label(step.context), box: step.context!.box, pinned: step.context!.pinned, rtl: step.context!.rtl, step,
    }));
    for (const { previous, item, above } of findJumps(items)) {
      const [from, to] = run.key === "Shift+Tab" ? [item, previous] : [previous, item];
      add("direction", to.step, `${run.key} moved focus from "${from.phrase}" to "${to.phrase}", which sits ${run.key === "Shift+Tab" ? (above ? "below" : "after") : (above ? "above" : "before")} it on the page.`, { from: from.step.number });
    }
  }

  steps.forEach((step: NavStep, index: number) => {
    const context = step.context;
    const previous = steps[index - 1]?.context;
    if (!context?.focused) return;
    // A person who sees one label should be able to say it to reach the control (WCAG 2.5.3).
    if (context.visibleLabel && context.accessibleName && squash(context.visibleLabel).length >= 3 && !squash(context.accessibleName).includes(squash(context.visibleLabel))) {
      add("label-in-name", step, `The visible label "${context.visibleLabel}" is not part of the accessible name "${context.accessibleName}".`);
    }
    if (context.hidden) add("hidden-focus", step, `Focus landed on ${label(context)}, which has no visible size or is transparent.`);
    if (previous?.modalOpen && context.modalOpen && !context.insideModal) {
      add("left-dialog", step, `Focus moved to "${label(context)}" outside the open dialog.`);
    }
    if (!step.heard?.length) return;
    const heard = squash(step.heard.join(" "));
    const entered = (name: string | null | undefined, before: string | null | undefined): name is string => Boolean(name) && squash(name) !== squash(before ?? "");
    if (context.group && entered(context.group.name, previous?.group?.name) && !heard.includes(squash(context.group.name))) {
      add("group-not-announced", step, `Focus entered the group "${context.group.name}", but the group name was not heard.`);
    }
    if (context.dialog && entered(context.dialog.name, previous?.dialog?.name) && !heard.includes(squash(context.dialog.name))) {
      add("dialog-not-announced", step, `Focus entered the dialog "${context.dialog.name}", but its name was not heard.`);
    }
    if (context.list && !previous?.list && !heard.includes(String(context.list.count))) {
      add("list-not-announced", step, `Focus entered a list of ${context.list.count} items, but no item count was heard.`);
    }
    if (entered(context.column, previous?.column) && !heard.includes(squash(context.column))) {
      add("column-not-announced", step, `Focus moved into the "${context.column}" column, but the column header was not heard.`);
    }
  });
  return findings;
}

export const sequenceRules = {
  direction: { checkpoint: "2.4.3.a", help: "Focus should move forward through the page in reading order.", wcag: "wcag243", url: understanding("focus-order") },
  "label-in-name": { checkpoint: "2.5.3.a", help: "Include the visible label text in the accessible name.", wcag: "wcag253", url: understanding("label-in-name") },
  "hidden-focus": { checkpoint: "2.4.7.a", help: "Focus should land only on elements a person can see.", wcag: "wcag247", url: understanding("focus-visible") },
  "left-dialog": { checkpoint: "2.4.3.a", help: "Keep focus inside an open modal dialog until it closes.", wcag: "wcag243", url: understanding("focus-order") },
  "group-not-announced": { checkpoint: "1.3.1.d", help: "Name the group so its name is announced when focus enters it.", wcag: "wcag131", url: understanding("info-and-relationships") },
  "dialog-not-announced": { checkpoint: "4.1.2.a", help: "Give the dialog an accessible name.", wcag: "wcag412", url: understanding("name-role-value") },
  "list-not-announced": { checkpoint: "1.3.1.f", help: "Use list markup so the item count is announced.", wcag: "wcag131", url: understanding("info-and-relationships") },
  "column-not-announced": { checkpoint: "1.3.1.b", help: "Mark up table headers so they are announced with each cell.", wcag: "wcag131", url: understanding("info-and-relationships") },
};

// Report entries for the findings. They carry a rule so the HTML and Excel reports list them.
export function sequenceChecks(findings: SequenceFinding[], foundBy = "Sequence check"): Check[] {
  return findings.map((finding) => {
    const rule = sequenceRules[finding.kind];
    return {
      id: `sequence-${finding.kind}`, result: "needs-review", step: finding.step, key: finding.key, journeyStep: true,
      checkpoint: rule.checkpoint, summary: finding.summary, foundBy, issueType: "Needs Review", ...(finding.html ? { sourceCode: finding.html } : {}),
      rule: { id: `sequence-${finding.kind}`, description: finding.summary, help: rule.help, url: rule.url, tags: [rule.wcag, "sequence"], severity: "Moderate" },
    };
  });
}
