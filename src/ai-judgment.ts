// AI checks for checkpoints that need judgment: whether alt text describes its image, whether a link or
// button says where it goes or what it does in its context, whether a heading describes its section, and
// whether a field's label says what to enter. A model answers with a verdict, its evidence, and how sure
// it is. Its findings are labeled AI findings and stay advisory: they never change a scripted verdict.
//
// How far each kind can be trusted is measured on a labeled set (W3C ACT test cases plus the practice
// site) by src/judgment-agreement.ts. Only kinds whose measured agreement reaches the threshold in
// judgment-thresholds.json count as automated; the rest are "AI-assisted, needs review".
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { generateJson, mapLimit } from "./ai-models.ts";
import type { AiSetup } from "./ai-models.ts";
import type { Page } from "playwright";
import { messageOf } from "./files.ts";

export type JudgmentKind = "image" | "link" | "heading" | "label";

export const judgmentKinds: Record<JudgmentKind, { rule: string; checkpoint: string; question: string; rubric: string[] }> = {
  image: {
    rule: "ai-alt-text", checkpoint: "1.1.1.b",
    question: "Does the text alternative give the information or function of the image, as it appears in its context?",
    rubric: ["It says what the image shows or does in this page, not its file name or a generic word.", "Text shown in the image is in the alternative.", "It does not describe a different image."],
  },
  link: {
    rule: "ai-link-purpose", checkpoint: "2.4.4.a",
    question: "Can someone tell where this link goes, or what this button does, from its name together with its sentence, list item, table cell, or heading?",
    rubric: ["The name and its context say where the link goes or what the control does.", "\"Click here\" or \"Read more\" alone fails unless the surrounding sentence says what.", "A name that contradicts its destination fails."],
  },
  heading: {
    rule: "ai-heading-descriptive", checkpoint: "2.4.6.a",
    question: "Does the heading describe the topic or purpose of the content that follows it?",
    rubric: ["The heading names what the section is about.", "A heading that has nothing to do with the section below, or only says \"Section\" or \"Heading\", fails."],
  },
  label: {
    rule: "ai-label-descriptive", checkpoint: "2.4.6.b",
    question: "Does the label say what to enter or choose in this field?",
    rubric: ["The label says what information goes in the field.", "A label that names something else, or only says \"Field\" or \"Input\", fails."],
  },
};

const verdictItem = z.strictObject({
  index: z.number().int().min(0),
  descriptive: z.boolean().nullable(),
  problem: z.string(),
  evidence: z.string(),
  confidence: z.number().min(0).max(1),
});
const answerSchema = z.strictObject({ items: z.array(verdictItem) });
export type JudgmentVerdict = z.infer<typeof verdictItem>;

// One thing on the page for the model to judge, with the text around it.
export interface JudgmentItem {
  kind: JudgmentKind;
  name: string;
  target: string;
  context?: string;
  heading?: string;
  href?: string;
  field?: string;
}

export interface JudgmentResult {
  item: JudgmentItem;
  verdict: JudgmentVerdict | null;
  error?: string;
}

// Runs in the page: every image, link or control, heading, and field label that a person would judge,
// with the text around it.
function collect(kinds: string[]) {
  const shown = (element: HTMLElement) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    && element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0;
  const clean = (value: string | null | undefined) => String(value ?? "").replace(/\s+/g, " ").trim();
  const name = (element: HTMLElement) => clean(window.axe.commons.text.accessibleText(element));
  const selector = (element: HTMLElement) => window.axe.utils.getSelector(element);
  const around = (element: HTMLElement) => clean((element.closest<HTMLElement>("p,li,td,th,figure,dd,blockquote,label,fieldset") ?? element.parentElement)?.innerText).slice(0, 300);
  const headingAbove = (element: HTMLElement) => {
    const all = [...document.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6,[role=heading]")].filter((heading) => heading.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING);
    return clean(all.at(-1)?.innerText).slice(0, 120);
  };
  window.axe.setup(document);
  const items: JudgmentItem[] = [];
  try {
    if (kinds.includes("image")) {
      for (const element of document.querySelectorAll<HTMLElement>("img,[role=img],svg[aria-label],input[type=image]")) {
        if (!shown(element) || element.closest<HTMLElement>("[aria-hidden=true]")) continue;
        const text = name(element);
        if (!text) continue;
        const box = element.getBoundingClientRect();
        if (box.width < 8 || box.height < 8) continue;
        items.push({ kind: "image", name: text, context: around(element), heading: headingAbove(element), target: selector(element) });
      }
    }
    if (kinds.includes("link")) {
      // 2.4.4 Link Purpose is about links; buttons are names of controls (4.1.2, 2.4.6).
      for (const element of document.querySelectorAll<HTMLElement>("a[href],[role=link]")) {
        if (!shown(element) || element.closest<HTMLElement>("[aria-hidden=true]")) continue;
        const text = name(element);
        if (!text) continue;
        items.push({ kind: "link", name: text, href: element.getAttribute("href") ?? "", context: around(element), heading: headingAbove(element), target: selector(element) });
      }
    }
    if (kinds.includes("heading")) {
      for (const element of document.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6,[role=heading]")) {
        if (!shown(element)) continue;
        const text = name(element) || clean(element.innerText);
        if (!text) continue;
        let following = "";
        for (let next = element.nextElementSibling; next && following.length < 300 && !next.matches("h1,h2,h3,h4,h5,h6,[role=heading]"); next = next.nextElementSibling) following += ` ${clean((next as HTMLElement).innerText)}`;
        if (!following.trim()) following = clean(element.parentElement?.innerText).replace(text, "").slice(0, 300);
        items.push({ kind: "heading", name: text, context: following.trim().slice(0, 300), target: selector(element) });
      }
    }
    if (kinds.includes("label")) {
      for (const element of document.querySelectorAll<HTMLElement>("input:not([type=hidden],[type=submit],[type=button],[type=image],[type=reset]),select,textarea,[role=textbox],[role=combobox],[role=listbox]")) {
        if (!shown(element)) continue;
        const text = name(element);
        if (!text) continue;
        items.push({ kind: "label", name: text, field: element.getAttribute("type") ?? element.localName, context: clean(element.closest<HTMLElement>("form,fieldset,section,main")?.innerText).slice(0, 300), target: selector(element) });
      }
    }
  } finally {
    window.axe.teardown();
  }
  return items.slice(0, 80);
}

export async function judgmentItems(page: Page, kinds: string[] = Object.keys(judgmentKinds)) {
  if (!await page.evaluate(() => Boolean(window.axe))) await page.evaluate((await import("axe-core")).default.source);
  return page.evaluate(collect, kinds);
}

const system = (kind: JudgmentKind) => [
  `You review web content for accessibility like an experienced tester. ${judgmentKinds[kind].question}`,
  "Judge each item on its own, in its context. Answer descriptive true when it is fine, false when it fails, or null when you cannot tell.",
  "Give the problem in one sentence (empty when there is none), the evidence you used (what you saw in the context or image), and how sure you are from 0 to 1.",
  `Rubric: ${judgmentKinds[kind].rubric.join(" ")}`,
].join(" ");

// Images go one per request, each with its picture; text items go several to a request.
export async function judge(items: JudgmentItem[], ai: AiSetup, { page = null, folder = null, batch = 6 }: { page?: Page | null; folder?: string | null; batch?: number } = {}) {
  const groups: JudgmentItem[][] = [];
  const images = items.filter((item) => item.kind === "image");
  for (const item of images) groups.push([item]);
  for (const kind of ["link", "heading", "label"] as const) {
    const list = items.filter((item) => item.kind === kind);
    for (let index = 0; index < list.length; index += batch) groups.push(list.slice(index, index + batch));
  }
  if (folder) await mkdir(folder, { recursive: true });
  let failed = 0;
  const answers = await mapLimit(groups, ai.concurrency ?? 1, async (group): Promise<JudgmentResult[]> => {
    const kind = group[0].kind;
    const files: string[] = [];
    if (kind === "image" && page && folder) {
      const file = join(folder, `image-${items.indexOf(group[0])}.png`);
      try {
        await page.locator(group[0].target).first().screenshot({ path: file, timeout: 5000, animations: "disabled" });
        files.push(file);
      } catch {
        // Without a picture the model judges the text alone, and says so in its evidence.
      }
    }
    const prompt = JSON.stringify({
      note: kind === "image" ? (files.length ? "The image is attached." : "The image could not be captured; judge from the text only and lower your confidence.") : undefined,
      items: group.map((item, index: number) => ({ index, ...Object.fromEntries(Object.entries(item).filter(([key]) => !["kind", "target"].includes(key))) })),
    });
    try {
      const { items: verdicts } = await generateJson({ model: ai.model, system: system(kind), prompt, schema: answerSchema, images: files, maxOutputTokens: 300 * group.length, timeoutMs: 300_000 });
      return group.map((item, index: number) => ({ item, verdict: verdicts.find((verdict) => verdict.index === index) ?? null }));
    } catch (error) {
      failed++;
      return group.map((item) => ({ item, verdict: null, error: messageOf(error).slice(0, 200) }));
    }
  });
  return { results: answers.flat(), failed, requests: groups.length };
}

// Findings for the report: only clear failures the model is fairly sure of, marked as AI findings.
export function judgmentFindings(results: JudgmentResult[], { model, minConfidence = 0.6, agreement = {} }: { model: string; minConfidence?: number; agreement?: Partial<Record<string, { agreement: number; cases: number }>> }) {
  return results.flatMap(({ item, verdict }) => (verdict?.descriptive === false && verdict.confidence >= minConfidence ? [{ item, verdict }] : [])).map(({ item, verdict }) => {
    const kind = judgmentKinds[item.kind];
    const measured = agreement[item.kind];
    return {
      rule: kind.rule, targets: [item.target], count: 1, foundBy: `AI: ${model}`,
      summary: `AI finding (${Math.round(verdict.confidence * 100)}% sure${measured ? `; this check agreed with expert verdicts on ${Math.round(measured.agreement * 100)}% of ${measured.cases} test cases` : ""}): "${item.name}" ${verdict.problem || "may not be descriptive."} Evidence: ${verdict.evidence}`,
      ai: { model, confidence: verdict.confidence, evidence: verdict.evidence, problem: verdict.problem },
    };
  });
}
