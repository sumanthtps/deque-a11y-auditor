// Test-only: runs the AI explorer (npm run agent) or the scripted automatic mode (npm run auto) on each public
// site in sites.json, one after another, with a time limit, and writes results/agent-real-sites/<label>/summary.json.
//   node agent-real-sites/run.ts <label> <explorer: ai|scripted> <reader> <minutes> <shard>/<shards>
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [, , label, explorer, reader, limitMinutes, shard = "1/1"] = process.argv;
const [part, parts] = shard.split("/").map(Number);
const sites = (JSON.parse(readFileSync("agent-real-sites/sites.json", "utf8")) as { key: string; kind: string; url: string }[])
  .filter((_site, index) => index % parts === part - 1);
const root = join("results", "agent-real-sites", label);
mkdirSync(root, { recursive: true });
const summary: unknown[] = [];
for (const site of sites) {
  const output = join(root, site.key);
  const args = explorer === "ai"
    ? ["src/agent.ts", site.url, "--policy", "ai", "--reader", reader, "--output", output, "--pages", "3"]
    : ["src/auto.ts", site.url, "--output", output, "--max-pages", "3", ...(reader === "virtual" || reader === "browser-only" ? [] : ["--read-pages", "2"])];
  const started = Date.now();
  let log = "";
  const code = await new Promise<number | string>((done) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    const keep = (chunk: Buffer) => { const text = chunk.toString(); process.stdout.write(`[${site.key}] ${text}`); log += text; };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => { log += "\n[agent-real-sites] time limit reached, stopped\n"; child.kill("SIGKILL"); }, Number(limitMinutes) * 60000);
    child.on("close", (exit, signal) => { clearTimeout(timer); done(exit ?? signal ?? "unknown"); });
  });
  const seconds = Math.round((Date.now() - started) / 1000);
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, "run.log"), log);
  summary.push({ ...site, explorer, seconds, code });
  writeFileSync(join(root, "summary.json"), JSON.stringify(summary, null, 2));
  console.log(`== ${site.key}: ${seconds}s, exit ${code}`);
}
