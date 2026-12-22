// Picks the suite cases a pull request can affect, so a pull request audits only those and the nightly
// run audits everything. A change to the auditor itself, its packages, or CI, or anything it cannot map,
// runs every case: when in doubt, test more.
//
//   node src/changed-cases.ts --base origin/main [--config cases/suite.json]   prints cases=a,b or cases=all
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename, dirname, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { parseArgs } from "node:util";

const exec = promisify(execFile);

// files: changed paths from the repository root. suite: the suite config. plans: plan file text by path.
// The parts of a suite file (cases/suite.json) that decide which cases a change touches.
export interface SuiteCases {
  cases: { id: string; plan: string; url?: string; storageState?: string }[];
}

export function changedCases(files: string[], suite: SuiteCases, plans: Record<string, string>, { configPath = "cases/suite.json" } = {}): "all" | string[] {
  const all = suite.cases.map(({ id }) => id);
  const everything = /^(?:src|test)\/|^package(?:-lock)?\.json$|^tsconfig(?:\.[\w-]+)?\.json$|^\.github\//;
  if (!files.length || files.some((file: string) => everything.test(file) || file === configPath)) return "all";
  const picked = new Set<string>();
  for (const file of files) {
    if (/\.(?:md|txt)$/i.test(file) || file.startsWith("docs/")) continue;
    let mapped = false;
    for (const entry of suite.cases) {
      const plan = resolve(dirname(configPath), entry.plan);
      const planText = plans[relative(process.cwd(), plan)] ?? plans[plan] ?? "";
      const touches = resolve(file) === plan || (entry.storageState && resolve(file) === resolve(dirname(configPath), entry.storageState))
        || (file.startsWith("fixtures/") && (!entry.url || planText.includes(basename(file))));
      if (touches) {
        picked.add(entry.id);
        mapped = true;
      }
    }
    if (!mapped && !file.startsWith("fixtures/practice/")) return "all";
  }
  return picked.size === all.length ? "all" : [...picked];
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { base: { type: "string", default: "origin/main" }, config: { type: "string", default: "cases/suite.json" } } });
  const { stdout } = await exec("git", ["diff", "--name-only", `${values.base}...HEAD`]);
  const files = stdout.split("\n").map((line) => line.trim()).filter(Boolean);
  const suite: SuiteCases = JSON.parse(await readFile(values.config, "utf8"));
  const plans: Record<string, string> = {};
  for (const entry of suite.cases) {
    const path = relative(process.cwd(), resolve(dirname(values.config), entry.plan));
    plans[path] = await readFile(path, "utf8").catch(() => "");
  }
  const picked = changedCases(files, suite, plans, { configPath: values.config });
  console.log(`cases=${picked === "all" ? "all" : picked.join(",") || "none"}`);
  console.log(`count=${picked === "all" ? suite.cases.length : picked.length}`);
}
