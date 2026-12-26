// Test-only: runs `auto` on each public site in sites.json, one after another, with a time limit,
// and writes results/real-sites/summary.json with time, exit code, and the end of the log for each.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [, , label, limitMinutes, ...extra] = process.argv;
const sites = JSON.parse(readFileSync("real-sites/sites.json", "utf8")) as { key: string; kind: string; url: string; args?: string[] }[];
const only = process.env.SITES ? process.env.SITES.split(",") : null;
const root = join("results", "real-sites", label);
mkdirSync(root, { recursive: true });
const summary: unknown[] = [];
for (const site of sites.filter((s) => !only || only.includes(s.key))) {
  const output = join(root, site.key);
  const args = ["src/auto.ts", site.url, "--output", output, ...extra, ...(site.args ?? [])];
  const started = Date.now();
  let log = "";
  const code = await new Promise<number | string>((done) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    const keep = (chunk: Buffer) => { const text = chunk.toString(); process.stdout.write(`[${site.key}] ${text}`); log += text; };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => { log += "\n[real-sites] time limit reached, stopped\n"; child.kill("SIGKILL"); }, Number(limitMinutes) * 60000);
    child.on("close", (exit, signal) => { clearTimeout(timer); done(exit ?? signal ?? "unknown"); });
  });
  const seconds = Math.round((Date.now() - started) / 1000);
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, "run.log"), log);
  summary.push({ ...site, seconds, code, tail: log.split("\n").slice(-25).join("\n") });
  writeFileSync(join(root, "summary.json"), JSON.stringify(summary, null, 2));
  console.log(`== ${site.key}: ${seconds}s, exit ${code}`);
}
