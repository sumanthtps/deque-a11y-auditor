// Saves the order focus moved through a page once, and flags a later run whose order drifted: another
// element took focus at a step, or the focused element moved far on the page. Deterministic, and for
// review: a redesign changes the order on purpose, and then the baseline is updated.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Check, NavStep, Run } from "./types.ts";

export type FocusSignature = ReturnType<typeof focusSignature>;
type SignatureStep = FocusSignature["steps"][number];

export interface DriftFinding {
  step: number;
  key: string;
  kind: "element" | "moved" | "missing";
  summary: string;
}

const far = 160;

export function focusSignature(report: Run) {
  return {
    case: report.case,
    savedAt: new Date().toISOString(),
    steps: (report.navigation ?? []).flatMap((step: NavStep) => (step.context?.focused ? [{ step, context: step.context }] : [])).map(({ step, context }) => ({
      number: step.number, key: step.key, element: step.after, name: context.accessibleName,
      box: context.box && { left: Math.round(context.box.left), top: Math.round(context.box.top) },
    })),
  };
}

export function baselineDrift(baseline: Pick<FocusSignature, "steps">, current: Pick<FocusSignature, "steps">) {
  const findings: DriftFinding[] = [];
  const before = new Map(baseline.steps.map((step: SignatureStep) => [step.number, step]));
  for (const step of current.steps) {
    const old = before.get(step.number);
    if (!old || old.key !== step.key) continue;
    if (old.element !== step.element || (old.name ?? "") !== (step.name ?? "")) {
      findings.push({ step: step.number, key: step.key, kind: "element", summary: `Step ${step.number} (${step.key}) now focuses "${step.name || step.element}" where the baseline focused "${old.name || old.element}".` });
    } else if (old.box && step.box && Math.hypot(old.box.left - step.box.left, old.box.top - step.box.top) > far) {
      findings.push({ step: step.number, key: step.key, kind: "moved", summary: `Step ${step.number} (${step.key}) focuses the same "${step.name || step.element}", but it moved ${Math.round(Math.hypot(old.box.left - step.box.left, old.box.top - step.box.top))} pixels on the page since the baseline.` });
    }
  }
  const missing = baseline.steps.filter((step: SignatureStep) => !current.steps.some((now) => now.number === step.number));
  if (missing.length) findings.push({ step: missing[0].number, key: missing[0].key, kind: "missing", summary: `${missing.length} step${missing.length === 1 ? "" : "s"} that took focus in the baseline did not this time, starting at step ${missing[0].number}.` });
  return findings;
}

export function driftChecks(findings: DriftFinding[]): Check[] {
  return findings.map((finding) => ({
    id: "baseline-order-drift", result: "needs-review", step: finding.step, key: finding.key, journeyStep: true, checkpoint: "2.4.3.a",
    summary: finding.summary, foundBy: "Baseline comparison", issueType: "Needs Review",
    rule: { id: "baseline-order-drift", description: finding.summary, help: "Focus order changed since the saved baseline. If the change is intended, update the baseline.", url: "https://www.w3.org/WAI/WCAG22/Understanding/focus-order", tags: ["wcag243", "baseline"], severity: "Moderate" },
  }));
}

// Compares with the baseline file if there is one, and writes it if there is none (or when asked to update).
export async function checkBaseline(report: Run, file: string, { update = false } = {}) {
  const current = focusSignature(report);
  let saved: FocusSignature | null = null;
  try {
    saved = JSON.parse(await readFile(file, "utf8"));
  } catch {
    saved = null;
  }
  const findings = saved ? baselineDrift(saved, current) : [];
  const usable = report.result !== "runner-error" && current.steps.length;
  if ((!saved || update) && usable) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify(current, null, 2)}\n`);
  }
  return { created: !saved && Boolean(usable), compared: Boolean(saved), findings };
}
