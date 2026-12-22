// Keeps each run's scores, so the report can show whether a page is getting better or worse.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Check, Run } from "./types.ts";

export function scoreOf(run: Run) {
  const checkpoints = run.checkpoints ?? [];
  const judged = checkpoints.filter(({ result }) => ["pass", "fail"].includes(result));
  const findings = (run.checks ?? []).filter((check: Check) => check.rule && ["fail", "needs-review"].includes(check.result));
  return {
    at: run.finishedAt ?? new Date().toISOString(),
    case: run.case, role: run.role ?? null, reader: run.screenReader ?? "browser-only", result: run.result,
    passRate: judged.length ? judged.filter(({ result }) => result === "pass").length / judged.length : null,
    findings: findings.length,
    byCheckpoint: Object.fromEntries([...Map.groupBy(findings, (check) => check.checkpoint ?? "other")].map(([id, list]) => [id, list.length])),
  };
}

// Two suite cases can share a plan, so a journey is its plan, its role, and its reader.
export const sameJourney = (entry: string) => `${entry.case}\u0000${entry.role ?? ""}\u0000${entry.reader}`;
export const historyFor = (history, run: Run) => history.filter((entry: string) => sameJourney(entry) === sameJourney({ case: run.case, role: run.role ?? null, reader: run.screenReader ?? "browser-only" }));

export async function appendHistory(file: string, runs: Run[], { keep = 200 } = {}) {
  let history = [];
  try {
    history = JSON.parse(await readFile(file, "utf8"));
  } catch {
    history = [];
  }
  history.push(...runs.map(scoreOf));
  // Keep the newest entries for each journey and reader.
  const groups = Map.groupBy(history, (entry) => sameJourney(entry));
  history = [...groups.values()].flatMap((list) => list.slice(-keep)).sort((a, b) => a.at.localeCompare(b.at));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(history, null, 1)}\n`);
  return history;
}

// A small line chart as SVG, with its numbers in a table for screen readers and print.
export function trendChart(entries, { width = 320, height = 90 } = {}) {
  const points = entries.slice(-30);
  if (points.length < 2) return "";
  const most = Math.max(1, ...points.map((entry: string) => entry.findings));
  const x = (index: number) => 30 + (index * (width - 40)) / (points.length - 1);
  const line = (value) => points.map((entry: string, index: number) => `${x(index).toFixed(1)},${value(entry).toFixed(1)}`).join(" ");
  const pass = line((entry: string) => 10 + (1 - (entry.passRate ?? 0)) * (height - 30));
  const found = line((entry: string) => 10 + (1 - entry.findings / most) * (height - 30));
  const last = points.at(-1);
  const first = points[0];
  const words = `Over ${points.length} runs, the checkpoint pass rate went from ${Math.round((first.passRate ?? 0) * 100)}% to ${Math.round((last.passRate ?? 0) * 100)}%, and findings from ${first.findings} to ${last.findings}.`;
  return `<figure class="trend"><svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${words}">
    <polyline points="${pass}" fill="none" stroke="currentColor" stroke-width="2"/>
    <polyline points="${found}" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="5 4" opacity=".7"/>
    <text x="0" y="12" font-size="10" fill="currentColor">100%</text><text x="0" y="${height - 18}" font-size="10" fill="currentColor">0%</text>
  </svg><figcaption>${words} Solid line: pass rate. Dashed line: findings.</figcaption>
  <details><summary>Trend numbers</summary><table><thead><tr><th scope="col">Run</th><th scope="col">Pass rate</th><th scope="col">Findings</th></tr></thead><tbody>${points.map((entry: string) => `<tr><td>${entry.at.slice(0, 16).replace("T", " ")}</td><td>${entry.passRate === null ? "n/a" : `${Math.round(entry.passRate * 100)}%`}</td><td>${entry.findings}</td></tr>`).join("")}</tbody></table></details></figure>`;
}
